// Mission Control's worker: reads what Orca knows about bots and agents, builds the board, and answers
// the panel. It never types into a terminal or changes an agent; the only action is showing a chat.
import type { OrcaWorkerApi } from 'orca/worker'
import { orcaJson } from './cli'
import { botAvatar, claudeSessionModel } from './local-files'
import {
  buildBoard,
  type Outcome,
  type RawAgent,
  type RawBot,
  type RawChat,
  type RawItem,
  type RawSession,
  type RawWorker,
  type RawWorkspace
} from './model'
import type { Board, BoardRequest, CloseRequest, OpenRequest, OpenResult } from './protocol'

const BOTS_TTL = 30_000
const CHATS_TTL = 15_000
const ITEMS_TTL = 20_000
const SESSIONS_TTL = 30_000
const BOARD_TTL = 1_000
const PANEL_IDLE_MS = 60_000

type Cached<T> = { at: number; value: T }

function fresh<T>(entry: Cached<T> | undefined, ttl: number, now: number): boolean {
  return !!entry && now - entry.at < ttl
}

/** sqlite datetime ("2026-12-13 12:01:22", UTC) or ISO, to epoch ms. */
export function parseTime(value: unknown): number | null {
  if (typeof value === 'number') return value
  if (typeof value !== 'string' || !value) return null
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(' ', 'T')}Z`
  const t = Date.parse(iso)
  return Number.isFinite(t) ? t : null
}

export default function activate(orca: OrcaWorkerApi): void {
  let bots: Cached<RawBot[]> | undefined
  const chats = new Map<string, Cached<RawChat[]>>()
  const items = new Map<string, Cached<RawItem[]>>()
  let sessions: Cached<RawSession[]> | undefined
  /** Dispatch records by `dispatchId:state`: who started it and which agent runs it. */
  const dispatches = new Map<string, { creator: string | null; assignee: string | null; completedAt: number | null }>()
  const outcomes: Record<string, Outcome> = {}
  let board: Cached<Board> | undefined
  let inflight: Promise<Board> | null = null
  let lastRequest: BoardRequest = {}
  let panelSeenAt = 0
  let pushTimer: ReturnType<typeof setTimeout> | null = null

  async function readBots(now: number, errors: string[]): Promise<RawBot[]> {
    if (bots && fresh(bots, BOTS_TTL, now)) return bots.value
    try {
      const r = await orcaJson<{ bots: any[] }>(['bot', 'list'])
      const value = (r.bots ?? []).map((b) => ({ id: b.id, name: b.name, agent: b.agent ?? null, paused: !!b.paused }))
      bots = { at: now, value }
      return value
    } catch (e) {
      errors.push((e as Error).message)
      return bots?.value ?? []
    }
  }

  async function readChats(bot: RawBot, now: number, errors: string[], force: boolean): Promise<RawChat[]> {
    const entry = chats.get(bot.name)
    if (entry && !force && fresh(entry, CHATS_TTL, now)) return entry.value
    try {
      const r = await orcaJson<{ chats: RawChat[] }>(['bot', 'chats', '--bot', bot.name, '--all'])
      const value = r.chats ?? []
      chats.set(bot.name, { at: now, value })
      return value
    } catch (e) {
      errors.push((e as Error).message)
      return entry?.value ?? []
    }
  }

  async function readItems(bot: RawBot, now: number): Promise<RawItem[]> {
    const entry = items.get(bot.name)
    if (entry && fresh(entry, ITEMS_TTL, now)) return entry.value
    try {
      const r = await orcaJson<{ items: any[] }>(['bot', 'item', 'list', '--bot', bot.name, '--status', 'needs_you', '--limit', '100'])
      const value = (r.items ?? []).map((it) => ({ botName: bot.name, chatId: it.chat?.id ?? null, number: Number(it.number) }))
      items.set(bot.name, { at: now, value })
      return value
    } catch {
      // Items are an extra signal; a bot without them still shows.
      return entry?.value ?? []
    }
  }

  async function readWorkers(errors: string[]): Promise<RawWorker[]> {
    let rows: any[] = []
    try {
      const [active, recent] = await Promise.all([
        orcaJson<{ workers: any[] }>(['orchestration', 'worker-list', '--terminal-state', 'active', '--limit', '100']),
        orcaJson<{ workers: any[] }>(['orchestration', 'worker-list', '--limit', '30'])
      ])
      const seen = new Set<string>()
      for (const w of [...(active.workers ?? []), ...(recent.workers ?? [])]) {
        if (!w?.dispatchId || seen.has(w.dispatchId)) continue
        seen.add(w.dispatchId)
        rows.push(w)
      }
    } catch (e) {
      errors.push((e as Error).message)
      return []
    }
    rows = rows.filter((w) => w.liveness === 'live' || w.state === 'failed')
    return Promise.all(
      rows.map(async (w): Promise<RawWorker> => {
        const key = `${w.dispatchId}:${w.state}`
        let record = dispatches.get(key)
        if (!record && w.taskId) {
          try {
            const r = await orcaJson<{ dispatch: any }>(['orchestration', 'dispatch-show', '--task', String(w.taskId)])
            const d = r.dispatch ?? {}
            record = {
              creator: d.creator_orca_session_id ?? null,
              assignee: d.assignee_orca_session_id ?? null,
              completedAt: parseTime(d.completed_at)
            }
            dispatches.set(key, record)
          } catch {
            record = { creator: null, assignee: null, completedAt: null }
          }
        }
        return {
          dispatchId: w.dispatchId,
          state: w.state ?? null,
          liveness: w.liveness ?? null,
          agent: w.agent ?? null,
          creatorChatId: record?.creator ?? null,
          assigneeSessionId: record?.assignee ?? null,
          completedAt: record?.completedAt ?? null
        }
      })
    )
  }

  async function readSessions(now: number, errors: string[]): Promise<RawSession[] | null> {
    if (sessions && fresh(sessions, SESSIONS_TTL, now)) return sessions.value
    try {
      const r = await orca.host.call('agent.listSessions', { limit: 200 })
      sessions = { at: now, value: r.sessions as RawSession[] }
      return sessions.value
    } catch (e) {
      errors.push(`tokens: ${(e as Error).message}`)
      return sessions?.value ?? null
    }
  }

  async function build(req: BoardRequest): Promise<Board> {
    const now = Date.now()
    const errors: string[] = []
    const force = !!req.force
    if (force) {
      bots = undefined
      items.clear()
    }
    const [botList, agentsR, workspacesR, workers, sessionList] = await Promise.all([
      readBots(now, errors),
      orcaJson<{ agents: RawAgent[] }>(['agent', 'list']).catch((e: Error) => {
        errors.push(e.message)
        return { agents: [] as RawAgent[] }
      }),
      orca.host.call('workspace.list', { includeStatus: true }).catch((e: Error) => {
        errors.push(`workspaces: ${e.message}`)
        return { workspaces: [] as RawWorkspace[] }
      }),
      readWorkers(errors),
      req.tokens || req.model ? readSessions(now, errors) : Promise.resolve(null)
    ])
    // The real model, from each session's transcript (Claude Code only): only the running ones and
    // the newest, so a big history costs nothing.
    const withModels =
      req.model && sessionList
        ? sessionList.map((s, i) =>
            s.agent === 'claude' && (s.running || i < 200) ? { ...s, model: claudeSessionModel(s.sessionId) } : s
          )
        : sessionList
    const agents = agentsR.agents ?? []

    // A pane in a bot's home whose chat the cache has not seen: read that bot's chats again now.
    const known = new Set<string>()
    for (const c of chats.values()) for (const chat of c.value) known.add(chat.id)
    const staleBots = new Set<string>()
    for (const a of agents) {
      if (a.orcaSessionId && a.worktreeId?.startsWith('folder:') && !known.has(a.orcaSessionId) && a.workspace) {
        staleBots.add(a.workspace)
      }
    }

    const chatsByBot: Record<string, RawChat[]> = {}
    const itemRows: RawItem[] = []
    await Promise.all(
      botList.map(async (bot) => {
        const [c, i] = await Promise.all([
          readChats(bot, now, errors, force || staleBots.has(bot.name)),
          readItems(bot, now)
        ])
        chatsByBot[bot.name] = c
        itemRows.push(...i)
      })
    )

    return buildBoard({
      now,
      doneWindowMs: Math.max(1, req.doneWindowMin ?? 30) * 60_000,
      bots: botList,
      chatsByBot,
      agents,
      workspaces: (workspacesR.workspaces ?? []) as RawWorkspace[],
      workers,
      items: itemRows,
      sessions: withModels,
      outcomes,
      errors
    })
  }

  function getBoard(req: BoardRequest): Promise<Board> {
    const now = Date.now()
    if (board && !req.force && fresh(board, BOARD_TTL, now) && sameRequest(req, lastRequest)) {
      return Promise.resolve(board.value)
    }
    lastRequest = { doneWindowMin: req.doneWindowMin, tokens: req.tokens, model: req.model }
    inflight ??= build(req)
      .then((value) => {
        board = { at: Date.now(), value }
        return value
      })
      .finally(() => {
        inflight = null
      })
    return inflight
  }

  // Something changed in Orca: rebuild soon and push it to open panels.
  function schedulePush(): void {
    if (Date.now() - panelSeenAt > PANEL_IDLE_MS || pushTimer) return
    pushTimer = setTimeout(() => {
      pushTimer = null
      board = undefined
      getBoard(lastRequest).then(
        (value) => orca.panels.post('board.changed', value as any),
        (e: Error) => orca.log(`push failed: ${e.message}`)
      )
    }, 250)
  }

  orca.events.on('agent.status.changed', (event) => {
    const id = sessionIdOfPane(event.paneKey)
    const outcome = event.mainAgent?.outcome
    if (id) {
      if (event.state === 'done' && outcome === 'failure') outcomes[id] = { outcome, at: event.receivedAt }
      else if (event.state === 'working') delete outcomes[id]
    }
    schedulePush()
  })
  orca.events.on('workspace.created', () => schedulePush())
  orca.events.on('workspace.removed', () => schedulePush())

  orca.panels.handle('board.get', (input) => {
    panelSeenAt = Date.now()
    return getBoard((input ?? {}) as BoardRequest) as any
  })

  orca.panels.handle('avatars.get', async (input) => {
    const names = Array.isArray((input as any)?.names) ? ((input as any).names as unknown[]).map(String).slice(0, 64) : []
    const out: Record<string, unknown> = {}
    for (const name of names) out[name] = await botAvatar(name)
    return out as any
  })

  // Closing is offered only for terminal agents: `orca terminal close` stops one pane by its handle.
  // Orca has no command or plugin method that closes a chat tab.
  orca.panels.handle('chat.close', async (input): Promise<OpenResult> => {
    const req = (input ?? {}) as CloseRequest
    if (req.kind !== 'terminal' || !req.worktreePath || !req.paneKey) return { ok: false, error: 'This chat cannot be closed from a plugin.' }
    try {
      const list = await orcaJson<{ terminals: any[] }>(['terminal', 'list', '--worktree', `path:${req.worktreePath}`])
      const term = (list.terminals ?? []).find((t) => `${t.tabId}:${t.leafId}` === req.paneKey)
      if (!term?.handle) return { ok: false, error: 'That terminal is not running any more.' }
      await orcaJson(['terminal', 'close', '--terminal', String(term.handle)])
      board = undefined
      schedulePush()
      return { ok: true }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  })

  orca.panels.handle('chat.open', async (input): Promise<OpenResult> => {
    const req = (input ?? {}) as OpenRequest
    try {
      if (req.kind === 'bot-chat') {
        if (!/^[0-9a-f-]{8,}$/i.test(req.chatId) || !req.bot) return { ok: false, error: 'bad chat' }
        await orcaJson(['bot', 'chats', 'open', '--chat', req.chatId, '--bot', req.bot, '--focus'])
        chats.delete(req.bot)
        return { ok: true }
      }
      if (req.kind === 'workspace') {
        await orca.host.call('workspace.open', { workspaceId: req.workspaceId })
        return { ok: true }
      }
      return { ok: false, error: 'nothing to open' }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  })
}

function sameRequest(a: BoardRequest, b: BoardRequest): boolean {
  return (a.doneWindowMin ?? 30) === (b.doneWindowMin ?? 30) && !!a.tokens === !!b.tokens && !!a.model === !!b.model
}

/** `structured-agent-session-<orcaSessionId>:<pane>` → the session id. */
export function sessionIdOfPane(paneKey: string | undefined): string | null {
  const m = /structured-agent-session-([0-9a-f-]{36})/i.exec(paneKey ?? '')
  return m ? m[1].toLowerCase() : null
}
