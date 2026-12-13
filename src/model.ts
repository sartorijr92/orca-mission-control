// Builds the board from what Orca reports. Pure: no IO, so every status rule is testable.
import {
  STATUS_RANK,
  type Board,
  type BotRow,
  type ChatRow,
  type ProjectGroup,
  type Status,
  type WorkerSummary
} from './protocol'

export type RawBot = { id: string; name: string; agent?: string | null; paused?: boolean }

/** A row of `orca bot chats --all`. */
export type RawChat = {
  id: string
  title?: string | null
  lastActivityAt?: number | null
  lastSaid?: string | null
  lastAsked?: string | null
  home?: boolean
  closed?: boolean
}

/** A row of `orca agent list`: one per open pane (chat or terminal agent). */
export type RawAgent = {
  orcaSessionId?: string | null
  kind?: string
  agent?: string | null
  state?: string | null
  worktreeId?: string | null
  workspace?: string | null
  repo?: string | null
  title?: string | null
  lastAssistantMessage?: string | null
  updatedAt?: number | null
  paneKey?: string | null
}

/** A row of the host's `workspace.list`. */
export type RawWorkspace = {
  id: string
  kind: string
  name: string
  project?: string | null
  projectId?: string | null
  path: string
  status?: { state: string; unread: boolean; lastActivityAt: number | null }
}

/** A supervised worker, joined with its Dispatch record. */
export type RawWorker = {
  dispatchId: string
  state?: string | null
  liveness?: string | null
  agent?: string | null
  /** The chat that started it (`creator_orca_session_id`). */
  creatorChatId?: string | null
  /** The worker's own agent (`assignee_orca_session_id`). */
  assigneeSessionId?: string | null
  completedAt?: number | null
}

export type RawItem = { botName: string; chatId: string | null; number: number }

export type RawSession = {
  sessionId: string
  agent?: string
  workspaceId: string | null
  title: string
  totalTokens: number
  running: boolean
  updatedAt: number
  /** The LLM its transcript last named, when the worker could read it. */
  model?: string | null
}

/** The last outcome an `agent.status.changed` event reported for a session, when it failed. */
export type Outcome = { outcome: string; at: number }

export type BoardInputs = {
  now: number
  doneWindowMs: number
  bots: RawBot[]
  chatsByBot: Record<string, RawChat[]>
  agents: RawAgent[]
  workspaces: RawWorkspace[]
  workers: RawWorker[]
  items: RawItem[]
  sessions: RawSession[] | null
  outcomes: Record<string, Outcome>
  errors: string[]
}

const SETTLED = new Set(['succeeded', 'failed', 'stopped', 'cancelled', 'canceled', 'abandoned'])
const RECENT_LIMIT = 5

export function rank(status: Status): number {
  return STATUS_RANK[status]
}

export function topStatus(statuses: Status[]): Status {
  return statuses.reduce<Status>((best, s) => (rank(s) > rank(best) ? s : best), 'idle')
}

/** `agent list` names a worktree `<repoId>::<path>`, a folder `folder:<id>`. */
export function workspaceKeyOf(worktreeId: string | null | undefined): { path?: string; id?: string } {
  if (!worktreeId) return {}
  if (worktreeId.startsWith('folder:')) return { id: worktreeId }
  const at = worktreeId.indexOf('::')
  return at >= 0 ? { path: worktreeId.slice(at + 2) } : { id: worktreeId }
}

function clean(text: string | null | undefined, max = 240): string | null {
  const t = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!t) return null
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

function needsYouState(state: string | null | undefined): boolean {
  return state === 'blocked' || state === 'waiting'
}

function workerLive(w: RawWorker): boolean {
  return w.liveness === 'live' && !SETTLED.has(String(w.state ?? ''))
}

type Ctx = {
  inputs: BoardInputs
  agentBySession: Map<string, RawAgent>
  workspaceById: Map<string, RawWorkspace>
  workspaceByPath: Map<string, RawWorkspace>
  workersByChat: Map<string, RawWorker[]>
  workerBySession: Map<string, RawWorker>
  botByChat: Map<string, RawBot>
}

function summarizeWorkers(ctx: Ctx, chatId: string): WorkerSummary {
  const out: WorkerSummary = { running: 0, needsYou: 0, failed: 0 }
  const { now, doneWindowMs } = ctx.inputs
  let anyLive = false
  for (const w of ctx.workersByChat.get(chatId) ?? []) {
    if (workerLive(w)) {
      anyLive = true
      const own = w.assigneeSessionId ? ctx.agentBySession.get(w.assigneeSessionId) : undefined
      if (needsYouState(own?.state)) out.needsYou++
      else if (!own || own.state === 'working') out.running++
      // A live worker whose turn is over waits on its coordinator: it counts as neither.
    } else if (w.state === 'failed' && w.completedAt && now - w.completedAt < doneWindowMs) {
      out.failed++
    }
  }
  // A failure is history once newer work is running.
  if (anyLive && out.running + out.needsYou > 0) out.failed = 0
  return out
}

/** One status for a pane-backed session, its workers and items folded in. */
function decide(
  ctx: Ctx,
  sessionId: string,
  agent: RawAgent | undefined,
  updatedAt: number | null,
  workers: WorkerSummary,
  items: number,
  extraDone = false
): { status: Status; why: string } {
  const state = agent?.state ?? null
  const { now, doneWindowMs, outcomes } = ctx.inputs
  if (needsYouState(state)) return { status: 'needs-you', why: 'Waiting for your answer' }
  if (workers.needsYou > 0) return { status: 'needs-you', why: `${workers.needsYou} worker waiting for you` }
  if (items > 0) return { status: 'needs-you', why: `${items} item${items > 1 ? 's' : ''} need you` }
  if (state === 'working') return { status: 'working', why: 'Replying now' }
  if (workers.running > 0) {
    return { status: 'working', why: `${workers.running} worker${workers.running > 1 ? 's' : ''} running` }
  }
  const outcome = outcomes[sessionId]
  if (outcome && outcome.outcome === 'failure' && (updatedAt === null || outcome.at >= updatedAt - 5_000)) {
    return { status: 'failed', why: 'Last turn failed' }
  }
  if (workers.failed > 0) return { status: 'failed', why: `${workers.failed} worker failed` }
  if (state === 'done' && (extraDone || (updatedAt !== null && now - updatedAt < doneWindowMs))) {
    return { status: 'done', why: extraDone ? 'Finished, unread' : 'Finished recently' }
  }
  return { status: 'idle', why: agent ? 'Idle' : 'No open pane' }
}

function sessionFor(ctx: Ctx, workspaceId: string | undefined, title: string): RawSession | null {
  const sessions = ctx.inputs.sessions
  if (!sessions || !workspaceId) return null
  let best: RawSession | null = null
  for (const s of sessions) {
    if (s.workspaceId !== workspaceId || s.title !== title) continue
    if (!best || Number(s.running) > Number(best.running) || (s.running === best.running && s.updatedAt > best.updatedAt)) {
      best = s
    }
  }
  return best
}

function maxTime(...values: Array<number | null | undefined>): number | null {
  const known = values.filter((v): v is number => typeof v === 'number' && v > 0)
  return known.length ? Math.max(...known) : null
}

function byAttention<T extends { status: Status }>(time: (x: T) => number | null, first?: (x: T) => boolean) {
  return (a: T, b: T) =>
    rank(b.status) - rank(a.status) ||
    (first ? Number(first(b)) - Number(first(a)) : 0) ||
    (time(b) ?? 0) - (time(a) ?? 0)
}

function botRow(ctx: Ctx, bot: RawBot): BotRow {
  const chats = ctx.inputs.chatsByBot[bot.name] ?? []
  const items = new Map<string, number>()
  const homeId = chats.find((c) => c.home)?.id ?? null
  for (const it of ctx.inputs.items) {
    if (it.botName !== bot.name) continue
    const id = it.chatId ?? homeId
    if (id) items.set(id, (items.get(id) ?? 0) + 1)
  }
  const open: ChatRow[] = []
  const closed: ChatRow[] = []
  for (const chat of chats) {
    const agent = ctx.agentBySession.get(chat.id)
    const workers = summarizeWorkers(ctx, chat.id)
    const itemCount = items.get(chat.id) ?? 0
    const updatedAt = maxTime(agent?.updatedAt, chat.lastActivityAt)
    const { status, why } = decide(ctx, chat.id, agent, updatedAt, workers, itemCount)
    const title = chat.home ? 'Home' : clean(chat.title, 120) || 'New chat'
    const folderId = workspaceKeyOf(agent?.worktreeId).id
    const session = sessionFor(ctx, folderId, title)
    const row: ChatRow = {
      id: chat.id,
      kind: 'bot-chat',
      title,
      status,
      why,
      updatedAt,
      model: session?.model ?? bot.agent ?? agent?.agent ?? null,
      tokens: session ? session.totalTokens : null,
      preview: clean(chat.lastSaid ?? agent?.lastAssistantMessage ?? chat.lastAsked),
      workspace: bot.name,
      project: null,
      home: !!chat.home,
      workers,
      itemsNeedYou: itemCount,
      via: null,
      close: null,
      open: { kind: 'bot-chat', bot: bot.name, chatId: chat.id }
    }
    // Open: Orca has a pane for it, or something it started still needs watching.
    const active = workers.running + workers.needsYou + itemCount > 0
    if (agent || active) open.push(row)
    else closed.push({ ...row, status: 'idle', why: chat.closed ? 'Closed' : 'No open pane' })
  }
  // Panes Orca lists in the bot's home that `bot chats` has not named yet (a chat started a moment ago).
  for (const [session, owner] of ctx.botByChat) {
    if (owner.id !== bot.id || chats.some((c) => c.id === session)) continue
    const agent = ctx.agentBySession.get(session)
    if (!agent) continue
    const workers = summarizeWorkers(ctx, session)
    const updatedAt = maxTime(agent.updatedAt)
    const { status, why } = decide(ctx, session, agent, updatedAt, workers, 0)
    open.push({
      id: session,
      kind: 'bot-chat',
      title: 'New chat',
      status,
      why,
      updatedAt,
      model: bot.agent ?? agent.agent ?? null,
      tokens: null,
      preview: clean(agent.lastAssistantMessage),
      workspace: bot.name,
      project: null,
      home: false,
      workers,
      itemsNeedYou: 0,
      via: null,
      close: null,
      open: { kind: 'bot-chat', bot: bot.name, chatId: session }
    })
  }
  open.sort(byAttention((c) => c.updatedAt, (c) => c.home))
  closed.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  return {
    id: bot.id,
    name: bot.name,
    paused: !!bot.paused,
    status: topStatus(open.map((c) => c.status)),
    chats: open,
    recent: closed.slice(0, RECENT_LIMIT),
    lastActivityAt: maxTime(...open.map((c) => c.updatedAt), ...chats.map((c) => c.lastActivityAt))
  }
}

/** Worker records name `agent/model` (`claude/claude-opus-5-5`); the model is the part after the slash. */
export function modelOfWorker(agent: string | null | undefined): string | null {
  if (!agent) return null
  const at = agent.indexOf('/')
  return at >= 0 ? agent.slice(at + 1) || null : null
}

function agentRow(ctx: Ctx, agent: RawAgent): ChatRow {
  const id = String(agent.orcaSessionId ?? agent.paneKey ?? '')
  const key = workspaceKeyOf(agent.worktreeId)
  const ws = key.id ? ctx.workspaceById.get(key.id) : key.path ? ctx.workspaceByPath.get(key.path) : undefined
  const worker = ctx.workerBySession.get(id)
  const viaBot = worker?.creatorChatId ? ctx.botByChat.get(worker.creatorChatId) : undefined
  const updatedAt = maxTime(agent.updatedAt)
  const unread = !!ws?.status?.unread && ws.status.state === 'done'
  const workers = summarizeWorkers(ctx, id)
  const { status, why } = decide(ctx, id, agent, updatedAt, workers, 0, unread)
  const title = clean(agent.title, 160) || clean(ws?.name) || 'Agent'
  const session = sessionFor(ctx, ws?.id, String(agent.title ?? ''))
  const worktreePath = key.path ?? ws?.path ?? null
  // Only a terminal agent's pane can be closed from outside Orca's window (`orca terminal close`).
  const closable = agent.kind === 'terminal' && !!agent.paneKey && !!worktreePath
  return {
    id,
    kind: 'agent',
    title,
    status,
    why,
    updatedAt,
    model: session?.model ?? modelOfWorker(worker?.agent) ?? agent.agent ?? null,
    tokens: session ? session.totalTokens : null,
    preview: clean(agent.lastAssistantMessage),
    workspace: ws?.name ?? agent.workspace ?? null,
    project: ws?.project ?? agent.repo ?? (ws?.kind === 'folder' ? 'Folders' : null),
    home: false,
    workers,
    itemsNeedYou: 0,
    via: viaBot?.name ?? null,
    close: closable ? { kind: 'terminal', worktreePath: worktreePath!, paneKey: String(agent.paneKey) } : null,
    open: ws ? { kind: 'workspace', workspaceId: ws.id } : null
  }
}

export function buildBoard(inputs: BoardInputs): Board {
  const agentBySession = new Map<string, RawAgent>()
  for (const a of inputs.agents) if (a.orcaSessionId) agentBySession.set(a.orcaSessionId, a)

  const workspaceById = new Map(inputs.workspaces.map((w) => [w.id, w]))
  const workspaceByPath = new Map(inputs.workspaces.filter((w) => w.path).map((w) => [w.path, w]))

  const workersByChat = new Map<string, RawWorker[]>()
  const workerBySession = new Map<string, RawWorker>()
  for (const w of inputs.workers) {
    if (w.creatorChatId) workersByChat.set(w.creatorChatId, [...(workersByChat.get(w.creatorChatId) ?? []), w])
    // Newest first: the first record for a session is its current one.
    if (w.assigneeSessionId && !workerBySession.has(w.assigneeSessionId)) workerBySession.set(w.assigneeSessionId, w)
  }

  // Which bot each chat is: by `bot chats`, then by the bot's home folder for panes it has not named yet.
  const botByChat = new Map<string, RawBot>()
  const botByFolder = new Map<string, RawBot>()
  for (const bot of inputs.bots) {
    for (const chat of inputs.chatsByBot[bot.name] ?? []) {
      botByChat.set(chat.id, bot)
      const folder = workspaceKeyOf(agentBySession.get(chat.id)?.worktreeId).id
      if (folder) botByFolder.set(folder, bot)
    }
  }
  for (const ws of inputs.workspaces) {
    if (ws.kind !== 'folder' || botByFolder.has(ws.id)) continue
    const bot = inputs.bots.find((b) => b.name === ws.name)
    if (bot) botByFolder.set(ws.id, bot)
  }
  for (const a of inputs.agents) {
    const folder = workspaceKeyOf(a.worktreeId).id
    if (a.orcaSessionId && folder && !botByChat.has(a.orcaSessionId)) {
      const bot = botByFolder.get(folder)
      if (bot) botByChat.set(a.orcaSessionId, bot)
    }
  }

  const ctx: Ctx = { inputs, agentBySession, workspaceById, workspaceByPath, workersByChat, workerBySession, botByChat }

  const bots = inputs.bots.map((b) => botRow(ctx, b)).sort(byAttention((b) => b.lastActivityAt))

  const groups = new Map<string, ProjectGroup>()
  for (const a of inputs.agents) {
    if (!a.orcaSessionId && !a.paneKey) continue
    if (a.orcaSessionId && botByChat.has(a.orcaSessionId)) continue
    const row = agentRow(ctx, a)
    const name = row.project ?? row.workspace ?? 'Other'
    const group = groups.get(name) ?? { id: name, name, status: 'idle' as Status, chats: [], lastActivityAt: null }
    group.chats.push(row)
    groups.set(name, group)
  }
  const projects = [...groups.values()].map((g) => {
    g.chats.sort(byAttention((c) => c.updatedAt))
    g.status = topStatus(g.chats.map((c) => c.status))
    g.lastActivityAt = maxTime(...g.chats.map((c) => c.updatedAt))
    return g
  })
  projects.sort(byAttention((g) => g.lastActivityAt))

  return { at: inputs.now, bots, projects, errors: inputs.errors }
}
