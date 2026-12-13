// What the panel shows from a board and the person's choices. Pure, so filters and counts are testable.
import { STATUSES, STATUS_RANK, type Board, type ChatRow, type Status } from './protocol'

export type Fields = {
  updated: boolean
  model: boolean
  tokens: boolean
  preview: boolean
  workspace: boolean
}

export type Prefs = {
  /** Empty: every status. */
  filters: Status[]
  grouped: boolean
  compact: boolean
  /** Cards per bot and project, with bot pictures (grouped view). Off while compact. */
  comfortable: boolean
  fields: Fields
  doneWindowMin: number
  /** Accordion state by key (`bot:<id>`, `project:<name>`, `section:bots`…); absent means default. */
  open: Record<string, boolean>
  /** Bots whose "More" list is showing. */
  more: Record<string, boolean>
}

export const DEFAULT_PREFS: Prefs = {
  filters: [],
  grouped: true,
  compact: false,
  comfortable: false,
  fields: { updated: true, model: false, tokens: false, preview: false, workspace: false },
  doneWindowMin: 30,
  open: {},
  more: {}
}

export function mergePrefs(saved: unknown): Prefs {
  const s = (saved && typeof saved === 'object' ? saved : {}) as Partial<Prefs>
  return {
    ...DEFAULT_PREFS,
    ...s,
    filters: Array.isArray(s.filters) ? s.filters.filter((f): f is Status => STATUSES.includes(f as Status)) : [],
    fields: { ...DEFAULT_PREFS.fields, ...(s.fields ?? {}) },
    open: { ...(s.open ?? {}) },
    more: { ...(s.more ?? {}) },
    doneWindowMin:
      typeof s.doneWindowMin === 'number' && s.doneWindowMin >= 1 ? Math.min(s.doneWindowMin, 1440) : 30
  }
}

export type Density = 'compact' | 'default' | 'comfortable'

export function densityOf(prefs: Prefs): Density {
  return prefs.compact ? 'compact' : prefs.comfortable ? 'comfortable' : 'default'
}

export function withDensity(prefs: Prefs, density: Density): Prefs {
  return { ...prefs, compact: density === 'compact', comfortable: density === 'comfortable' }
}

/** One or two letters for a bot or project with no picture. */
export function initials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/).filter(Boolean)
  if (!words.length) return '?'
  return (words.length > 1 ? words[0][0] + words[1][0] : words[0].slice(0, 2)).toUpperCase()
}

export type Counts = Record<Status, number>

/** Every live row once: each bot's open chats and every workspace agent. */
export function allRows(board: Board): ChatRow[] {
  return [...board.bots.flatMap((b) => b.chats), ...board.projects.flatMap((p) => p.chats)]
}

export function countStatuses(board: Board): Counts {
  const counts: Counts = { working: 0, 'needs-you': 0, done: 0, idle: 0, failed: 0 }
  for (const row of allRows(board)) counts[row.status]++
  return counts
}

export function passes(prefs: Prefs, status: Status): boolean {
  return prefs.filters.length === 0 || prefs.filters.includes(status)
}

export function toggleFilter(prefs: Prefs, status: Status): Prefs {
  const on = prefs.filters.includes(status)
  return { ...prefs, filters: on ? prefs.filters.filter((f) => f !== status) : [...prefs.filters, status] }
}

/** "3 chats · 1 working · 1 needs you" */
export function botSummary(chats: ChatRow[]): string {
  const parts = [`${chats.length} chat${chats.length === 1 ? '' : 's'}`]
  const counts: Partial<Record<Status, number>> = {}
  for (const c of chats) counts[c.status] = (counts[c.status] ?? 0) + 1
  for (const s of ['needs-you', 'working', 'failed', 'done'] as Status[]) {
    if (counts[s]) parts.push(`${counts[s]} ${STATUS_LABEL[s].toLowerCase()}`)
  }
  return parts.join(' · ')
}

export const STATUS_LABEL: Record<Status, string> = {
  working: 'Working',
  'needs-you': 'Needs you',
  done: 'Done',
  idle: 'Idle',
  failed: 'Failed'
}

/** Flat mode: every row that passes, most urgent first. */
export function flatRows(board: Board, prefs: Prefs): Array<{ row: ChatRow; owner: string }> {
  const rows = [
    ...board.bots.flatMap((b) => b.chats.map((row) => ({ row, owner: b.name }))),
    ...board.projects.flatMap((p) => p.chats.map((row) => ({ row, owner: p.name })))
  ].filter(({ row }) => passes(prefs, row.status))
  return rows.sort(
    (a, b) =>
      STATUS_RANK[b.row.status] - STATUS_RANK[a.row.status] || (b.row.updatedAt ?? 0) - (a.row.updatedAt ?? 0)
  )
}

export function timeAgo(at: number | null, now: number): string {
  if (!at) return ''
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 45) return 'now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.round(m / 60)
  if (h < 24) return `${h}h`
  const d = Math.round(h / 24)
  return `${d}d`
}

export function formatTokens(n: number | null): string {
  if (n === null) return ''
  if (n < 1000) return `${n}`
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0)}M`
}
