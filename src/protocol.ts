// What the worker hands the panel. Plain JSON, shared by both sides.

export type Status = 'working' | 'needs-you' | 'failed' | 'done' | 'idle'

export const STATUSES: readonly Status[] = ['working', 'needs-you', 'done', 'idle', 'failed']

/** Higher wins when several things are true at once (a chat replying while its worker asks you). */
export const STATUS_RANK: Record<Status, number> = {
  'needs-you': 5,
  working: 4,
  failed: 3,
  done: 2,
  idle: 1
}

export type WorkerSummary = {
  running: number
  needsYou: number
  failed: number
}

export type ChatRow = {
  /** Orca session id of the chat (bot chats) or agent (workspace agents). */
  id: string
  kind: 'bot-chat' | 'agent'
  title: string
  status: Status
  /** One short phrase on why the status is what it is, for the tooltip. */
  why: string
  updatedAt: number | null
  /** Agent kind, or `agent/model` when Orca names the model (workers). */
  model: string | null
  tokens: number | null
  preview: string | null
  /** Workspace the chat lives in (worktree name, or the bot's name). */
  workspace: string | null
  project: string | null
  home: boolean
  workers: WorkerSummary
  itemsNeedYou: number
  /** Bot that started this agent as a worker, when it is one. */
  via: string | null
  /** How the panel can close it, or null when Orca offers no way (chats). */
  close: { kind: 'terminal'; worktreePath: string; paneKey: string } | null
  /** What a click does. */
  open:
    | { kind: 'bot-chat'; bot: string; chatId: string }
    | { kind: 'workspace'; workspaceId: string }
    | null
}

export type BotRow = {
  id: string
  name: string
  paused: boolean
  status: Status
  /** Open chats: a pane exists in Orca, or something is still running for it. */
  chats: ChatRow[]
  /** Up to 5 most recent chats with no open pane, newest first, to reopen. */
  recent: ChatRow[]
  lastActivityAt: number | null
}

export type ProjectGroup = {
  id: string
  name: string
  status: Status
  chats: ChatRow[]
  lastActivityAt: number | null
}

export type Board = {
  at: number
  bots: BotRow[]
  projects: ProjectGroup[]
  /** Sources that failed this round; the rest of the board is still current. */
  errors: string[]
}

/** A bot's picture: its uploaded image, or its mascot drawn on its color. */
export type BotAvatar = { src: string | null; color: string | null }

export type CloseRequest = NonNullable<ChatRow['close']>

export type BoardRequest = {
  /** Finished within this many minutes reads as Done, then Idle. */
  doneWindowMin?: number
  /** Read token counts from Agent Session History (only when the field is shown). */
  tokens?: boolean
  /** Read each chat's model from its transcript (only when the field is shown). */
  model?: boolean
  /** Skip caches and read everything again. */
  force?: boolean
}

export type OpenRequest = NonNullable<ChatRow['open']>

export type OpenResult = { ok: true } | { ok: false; error: string }
