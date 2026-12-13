// Mission Control panel: draws the worker's board, keeps it live, and handles filters, folding and keys.
import type { Board, BotAvatar, BotRow, ChatRow, ProjectGroup, Status } from '../src/protocol'
import { STATUSES } from '../src/protocol'
import {
  STATUS_LABEL,
  botSummary,
  countStatuses,
  densityOf,
  flatRows,
  initials,
  withDensity,
  type Density,
  formatTokens,
  mergePrefs,
  passes,
  timeAgo,
  toggleFilter,
  type Fields,
  type Prefs
} from '../src/view'

declare const orca: any

const POLL_MS = 3000
const STALE_MS = 12_000
const PREFS_KEY = 'mission-control.prefs.v1'

const $ = (id: string) => document.getElementById(id) as HTMLElement
const list = $('list')

let prefs: Prefs = loadPrefs()
let board: Board | null = null
let lastOkAt = 0
let focusKey: string | null = null
let settingsOpen = false
/** Accordions opened while compact; compact itself starts with everything folded. */
let compactOpen: Record<string, boolean> = {}
/** Bot pictures by bot name, read once per bot (Comfortable). */
let avatars: Record<string, BotAvatar> = {}
let avatarsAsked = new Set<string>()
/** The chat whose close is waiting for a confirm. */
let closing: ChatRow | null = null

// ------------------------------------------------------------------------------------------------
// Prefs

function loadPrefs(): Prefs {
  try {
    return mergePrefs(JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null'))
  } catch {
    return mergePrefs(null)
  }
}

function savePrefs(next: Prefs): void {
  const reload =
    next.doneWindowMin !== prefs.doneWindowMin ||
    next.fields.tokens !== prefs.fields.tokens ||
    next.fields.model !== prefs.fields.model
  prefs = next
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
  } catch {
    // A page without storage still works; choices last until it closes.
  }
  render()
  if (reload) void refresh()
}

// ------------------------------------------------------------------------------------------------
// Data

let pending = false
async function refresh(force = false): Promise<void> {
  if (pending && !force) return
  pending = true
  try {
    const next = await orca.plugin.request(
      'board.get',
      { doneWindowMin: prefs.doneWindowMin, tokens: prefs.fields.tokens, model: prefs.fields.model, force },
      { timeoutMs: 20_000 }
    )
    accept(next as Board)
  } catch (e: any) {
    showErrors([`Board: ${e?.message ?? e}`])
  } finally {
    pending = false
  }
}

function accept(next: Board): void {
  board = next
  lastOkAt = Date.now()
  const pulse = $('pulse')
  pulse.classList.remove('tick')
  void pulse.offsetWidth
  pulse.classList.add('tick')
  tickClock()
  render()
  void loadAvatars()
}

/** Pictures for bots not asked yet; only while Comfortable shows them. */
async function loadAvatars(): Promise<void> {
  if (!board || !prefs.comfortable || prefs.compact) return
  const names = board.bots.map((b) => b.name).filter((n) => !avatarsAsked.has(n))
  if (!names.length) return
  names.forEach((n) => avatarsAsked.add(n))
  try {
    const got = (await orca.plugin.request('avatars.get', { names }, { timeoutMs: 20_000 })) as Record<string, BotAvatar>
    avatars = { ...avatars, ...got }
    render()
  } catch {
    names.forEach((n) => avatarsAsked.delete(n))
  }
}

orca.plugin.on('board.changed', (next: Board) => accept(next))
orca.on?.('theme', ({ colorScheme }: { colorScheme: string }) => {
  document.documentElement.classList.toggle('light', colorScheme === 'light')
})
setInterval(() => void refresh(), POLL_MS)
setInterval(tickClock, 1000)
void refresh()

function tickClock(): void {
  const age = lastOkAt ? Date.now() - lastOkAt : Infinity
  $('pulse').classList.toggle('stale', age > STALE_MS)
  $('pulse').title = age > STALE_MS ? 'Not updated recently' : 'Live'
  $('updated').textContent = lastOkAt ? (age < 5000 ? 'live' : `${Math.round(age / 1000)}s`) : '…'
}

// ------------------------------------------------------------------------------------------------
// Drawing

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

const ICONS = {
  group: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M2 3.5h12M4.5 7h9.5M4.5 10.5h9.5M2 14h12"/></svg>',
  flat: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M2 3.5h12M2 7h12M2 10.5h12M2 14h12"/></svg>',
  compact: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M2 5h12M2 11h12"/></svg>',
  collapse: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M4 6l4-3.5L12 6M4 10l4 3.5 4-3.5"/></svg>',
  expand: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M4 3.5L8 7l4-3.5M4 12.5L8 9l4 3.5"/></svg>',
  settings: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="8" cy="8" r="2"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"/></svg>'
}

function isOpen(key: string, fallback: boolean): boolean {
  if (prefs.compact) return compactOpen[key] ?? false
  return prefs.open[key] ?? fallback
}

function setOpen(key: string, value: boolean): void {
  if (prefs.compact) {
    compactOpen = { ...compactOpen, [key]: value }
    render()
  } else savePrefs({ ...prefs, open: { ...prefs.open, [key]: value } })
}

const attention = (s: Status) => s === 'needs-you' || s === 'working'

function render(): void {
  renderHeader()
  if (!board) {
    list.innerHTML = '<div class="empty">Reading Orca…</div>'
    return
  }
  showErrors(board.errors)
  const html = prefs.grouped ? renderGrouped(board) : renderFlat(board)
  document.body.dataset.density = densityOf(prefs)
  list.innerHTML = html || '<div class="empty">Nothing matches these filters.</div>'
  restoreFocus()
}

function renderHeader(): void {
  const counts = board ? countStatuses(board) : null
  $('chips').innerHTML = STATUSES.map((s, i) => {
    const n = counts ? counts[s] : 0
    const on = prefs.filters.includes(s)
    return `<button class="chip${on ? ' on' : ''}${n ? '' : ' zero'}" data-s="${s}" data-act="filter" aria-pressed="${on}" title="Show only ${STATUS_LABEL[s]} (${i + 1})"><span class="dot" data-s="${s}"></span>${STATUS_LABEL[s]}<span class="n">${counts ? n : '–'}</span></button>`
  }).join('')
  const group = $('btn-group')
  group.innerHTML = prefs.grouped ? ICONS.group : ICONS.flat
  group.classList.toggle('on', !prefs.grouped)
  group.title = prefs.grouped ? 'Grouped by bot and project · switch to flat list (G)' : 'Flat list · switch to grouped (G)'
  $('btn-compact').innerHTML = ICONS.compact
  $('btn-compact').classList.toggle('on', prefs.compact)
  $('btn-compact').title = prefs.compact ? 'Compact on (C) · D cycles density' : 'Compact: one line per bot and project (C)'
  const anyOpen = !!board && openKeys(board).some((k) => isOpen(k.key, k.fallback))
  $('btn-collapse').innerHTML = anyOpen ? ICONS.collapse : ICONS.expand
  $('btn-collapse').title = anyOpen ? 'Collapse all' : 'Expand all'
  $('btn-settings').innerHTML = ICONS.settings
  $('btn-settings').classList.toggle('on', settingsOpen)
  renderSettings()
}

function renderSettings(): void {
  const el = $('settings')
  el.hidden = !settingsOpen
  if (!settingsOpen) return
  const f = prefs.fields
  const box = (key: keyof Fields, label: string) =>
    `<label><input type="checkbox" data-field="${key}"${f[key] ? ' checked' : ''}/> ${label}</label>`
  const density = densityOf(prefs)
  const radio = (d: Density, label: string) =>
    `<label><input type="radio" name="density" data-density="${d}"${density === d ? ' checked' : ''}/> ${label}</label>`
  el.innerHTML = `
    <h4>Density</h4>
    <div class="wide seg">${radio('compact', 'Compact')}${radio('default', 'Default')}${radio('comfortable', 'Comfortable')}</div>
    <h4>Row fields</h4>
    <label class="fixed"><input type="checkbox" checked disabled/> Title</label>
    <label class="fixed"><input type="checkbox" checked disabled/> Status</label>
    ${box('updated', 'Updated at')}
    ${box('model', 'Model')}
    ${box('tokens', 'Token usage')}
    ${box('preview', 'Last reply')}
    ${box('workspace', 'Project / workspace')}
    <label class="wide">Done for <input type="number" min="1" max="1440" id="done-window" value="${prefs.doneWindowMin}"/> min after a turn ends, then Idle</label>`
}

function showErrors(errors: string[]): void {
  const el = $('errors')
  el.hidden = errors.length === 0
  el.textContent = errors.length ? `⚠ ${errors.slice(0, 3).join(' · ')}` : ''
}

function openKeys(b: Board): Array<{ key: string; fallback: boolean }> {
  return [
    { key: 'section:bots', fallback: true },
    { key: 'section:agents', fallback: true },
    ...b.bots.filter((x) => x.chats.length > 1).map((x) => ({ key: `bot:${x.id}`, fallback: attention(x.status) })),
    ...b.projects.map((p) => ({ key: `project:${p.name}`, fallback: true }))
  ]
}

function renderGrouped(b: Board): string {
  const filtering = prefs.filters.length > 0
  const out: string[] = []

  const bots = b.bots
    .map((bot) => ({ bot, chats: bot.chats.filter((c) => passes(prefs, c.status)) }))
    .filter(({ chats }) => !filtering || chats.length > 0)
  const botChats = b.bots.reduce((n, x) => n + x.chats.length, 0)
  out.push(section('bots', 'Bots', `${b.bots.length} bots · ${botChats} open`))
  if (isOpen('section:bots', true)) {
    for (const { bot, chats } of bots) out.push(cards() ? botCard(bot, chats, filtering) : renderBot(bot, chats, filtering))
    if (!bots.length) out.push('<div class="empty">No bots match.</div>')
  }

  const projects = b.projects
    .map((p) => ({ p, chats: p.chats.filter((c) => passes(prefs, c.status)) }))
    .filter(({ chats }) => chats.length > 0)
  const agentCount = b.projects.reduce((n, p) => n + p.chats.length, 0)
  out.push(section('agents', 'Agents', `${b.projects.length} projects · ${agentCount} open`))
  if (isOpen('section:agents', true)) {
    for (const { p, chats } of projects) out.push(cards() ? projectCard(p, chats) : renderProject(p, chats))
    if (!projects.length) out.push(`<div class="empty">${filtering ? 'No agents match.' : 'No open agent chats.'}</div>`)
  }
  return out.join('')
}

const cards = () => prefs.comfortable && !prefs.compact

function avatarHtml(name: string, picture: BotAvatar | null): string {
  const color = picture?.color ? ` style="background:${esc(picture.color)}"` : ''
  const inner = picture?.src ? `<img src="${esc(picture.src)}" alt="">` : `<span>${esc(initials(name))}</span>`
  return `<span class="avatar${picture?.src ? ' pic' : ''}"${color} aria-hidden="true">${inner}</span>`
}

function cardHead(opts: {
  key: string
  act: 'toggle' | 'open' | ''
  id?: string
  name: string
  paused?: boolean
  status: Status
  summary: string
  at: number | null
  picture: BotAvatar | null
  open?: boolean
  tail?: string
}): string {
  const attrs = opts.act ? ` data-act="${opts.act}"` : ''
  const chev =
    opts.act === 'toggle' ? `<span class="chev${opts.open ? ' open' : ''}">▶</span>` : ''
  return (
    `<div class="row card-head" role="treeitem"${opts.act === 'toggle' ? ` aria-expanded="${!!opts.open}"` : ''} data-key="${esc(opts.key)}"${attrs}${opts.id ? ` data-id="${esc(opts.id)}"` : ''} data-s="${opts.status}" tabindex="-1">` +
    avatarHtml(opts.name, opts.picture) +
    `<span class="body"><span class="line1"><span class="name${opts.paused ? ' paused' : ''}">${esc(opts.name)}</span>` +
    `<span class="spacer"></span><span class="dot" data-s="${opts.status}"></span><span class="state" data-s="${opts.status}">${STATUS_LABEL[opts.status]}</span>` +
    `${prefs.fields.updated ? `<span class="when">${timeAgo(opts.at, Date.now())}</span>` : ''}</span>` +
    `<span class="line2"><span class="sum">${esc(opts.summary)}</span>${opts.tail ?? ''}${chev}</span></span></div>`
  )
}

/** Comfortable: one card per bot, with its picture; chats listed inside. */
function botCard(bot: BotRow, chats: ChatRow[], filtering: boolean): string {
  const picture = avatars[bot.name] ?? null
  const moreOn = !filtering && !!prefs.more[bot.id] && bot.recent.length > 0
  const moreBtn =
    !filtering && bot.recent.length
      ? `<button class="more" data-act="more" data-bot="${esc(bot.id)}">${moreOn ? '▾ Hide recent' : `▸ More · ${bot.recent.length} recent`}</button>`
      : ''
  const recentRows = moreOn ? bot.recent.map((c) => chatRow(c, 'recent', bot.name)).join('') : ''
  let head: string
  let body = ''
  if (bot.chats.length <= 1) {
    const chat = chats[0] ?? bot.chats[0]
    head = cardHead({
      key: chat ? `chat:${chat.id}` : `bot:${bot.id}`,
      act: chat ? 'open' : '',
      id: chat?.id,
      name: bot.name,
      paused: bot.paused,
      status: chat?.status ?? 'idle',
      summary: chat ? chat.title : 'no open chats',
      at: chat?.updatedAt ?? bot.lastActivityAt,
      picture,
      tail: chat ? closeButton(chat) : ''
    })
    if (chat) body = cardExtras(chat)
  } else {
    const key = `bot:${bot.id}`
    const open = isOpen(key, true)
    head = cardHead({ key, act: 'toggle', name: bot.name, paused: bot.paused, status: bot.status, summary: botSummary(bot.chats), at: bot.lastActivityAt, picture, open })
    if (!open) return `<div class="card" data-s="${bot.status}">${head}</div>`
    body = chats.map((c) => chatRow(c, 'child', bot.name)).join('')
  }
  return `<div class="card" data-s="${bot.status}">${head}${body}${moreBtn}${recentRows}</div>`
}

function projectCard(p: ProjectGroup, chats: ChatRow[]): string {
  const key = `project:${p.name}`
  const open = isOpen(key, true)
  const head = cardHead({ key, act: 'toggle', name: p.name, status: p.status, summary: botSummary(p.chats), at: p.lastActivityAt, picture: null, open })
  return `<div class="card project" data-s="${p.status}">${head}${open ? chats.map((c) => chatRow(c, 'child', p.name)).join('') : ''}</div>`
}

/** A one-chat card's chat details (workers, fields), under its head. */
function cardExtras(c: ChatRow): string {
  const parts = extrasOf(c, 'single')
  const preview = prefs.fields.preview && c.preview ? `<span class="preview">${esc(c.preview)}</span>` : ''
  return parts.length || preview ? `<div class="card-extra"><span class="line2">${parts.join('')}</span>${preview}</div>` : ''
}

function closeButton(c: ChatRow): string {
  if (!c.close || prefs.compact) return ''
  return `<button class="x" data-act="close" data-id="${esc(c.id)}" title="Close this terminal agent (X)" aria-label="Close ${esc(c.title)}">×</button>`
}

function section(id: string, label: string, meta: string): string {
  const key = `section:${id}`
  const open = isOpen(key, true)
  return `<button class="section row-like" data-key="${key}" data-act="toggle" aria-expanded="${open}"><span class="chev${open ? ' open' : ''}">▶</span>${label}<span class="meta">${esc(meta)}</span></button>`
}

function renderBot(bot: BotRow, chats: ChatRow[], filtering: boolean): string {
  const moreKey = bot.id
  const moreOn = !filtering && !prefs.compact && !!prefs.more[moreKey] && bot.recent.length > 0
  const moreBtn = (indentClass: string) =>
    !filtering && !prefs.compact && bot.recent.length
      ? `<button class="more ${indentClass}" data-act="more" data-bot="${esc(bot.id)}">${moreOn ? '▾ Hide recent' : `▸ More · ${bot.recent.length} recent`}</button>`
      : ''
  const recentRows = moreOn ? bot.recent.map((c) => chatRow(c, 'recent', bot.name)).join('') : ''

  // One open chat (or none): a single line, bot and chat together.
  if (bot.chats.length <= 1) {
    const chat = chats[0] ?? bot.chats[0]
    if (!chat) {
      return (
        `<div class="row" data-key="bot:${esc(bot.id)}" data-s="idle" title="No open chats" tabindex="-1">` +
        `<span class="chev none">▶</span><span class="dot" data-s="idle"></span>` +
        `<span class="body"><span class="line1"><span class="name${bot.paused ? ' paused' : ''}">${esc(bot.name)}</span><span class="ttl sub">no open chats</span>` +
        `${prefs.fields.updated ? `<span class="when">${timeAgo(bot.lastActivityAt, Date.now())}</span>` : ''}</span></span></div>` +
        moreBtn('') +
        recentRows
      )
    }
    const inline =
      !filtering && !prefs.compact && bot.recent.length
        ? `<button class="more-inline${moreOn ? ' on' : ''}" data-act="more" data-bot="${esc(bot.id)}" title="${moreOn ? 'Hide' : 'Show'} ${bot.recent.length} recent closed chats">+${bot.recent.length}</button>`
        : ''
    return chatRow(chat, 'single', bot.name, bot, inline) + recentRows
  }

  const key = `bot:${bot.id}`
  const open = isOpen(key, attention(bot.status))
  const header =
    `<div class="row" role="treeitem" aria-expanded="${open}" data-key="${esc(key)}" data-act="toggle" data-s="${bot.status}" tabindex="-1">` +
    `<span class="chev${open ? ' open' : ''}">▶</span><span class="dot" data-s="${bot.status}"></span>` +
    `<span class="body"><span class="line1"><span class="name${bot.paused ? ' paused' : ''}">${esc(bot.name)}</span>` +
    `<span class="ttl sub">${esc(botSummary(bot.chats))}</span>` +
    `${prefs.fields.updated ? `<span class="when">${timeAgo(bot.lastActivityAt, Date.now())}</span>` : ''}</span></span></div>`
  if (!open) return header
  return header + chats.map((c) => chatRow(c, 'child', bot.name)).join('') + moreBtn('') + recentRows
}

function renderProject(p: ProjectGroup, chats: ChatRow[]): string {
  const key = `project:${p.name}`
  const open = isOpen(key, true)
  const header =
    `<div class="row" role="treeitem" aria-expanded="${open}" data-key="${esc(key)}" data-act="toggle" data-s="${p.status}" tabindex="-1">` +
    `<span class="chev${open ? ' open' : ''}">▶</span><span class="dot" data-s="${p.status}"></span>` +
    `<span class="body"><span class="line1"><span class="name">${esc(p.name)}</span>` +
    `<span class="ttl sub">${esc(botSummary(p.chats))}</span>` +
    `${prefs.fields.updated ? `<span class="when">${timeAgo(p.lastActivityAt, Date.now())}</span>` : ''}</span></span></div>`
  if (!open) return header
  return header + chats.map((c) => chatRow(c, 'child', p.name)).join('')
}

function renderFlat(b: Board): string {
  return flatRows(b, prefs)
    .map(({ row, owner }) => chatRow(row, 'flat', owner))
    .join('')
}

function chatRow(
  c: ChatRow,
  mode: 'single' | 'child' | 'recent' | 'flat',
  owner: string,
  bot?: BotRow,
  tail = ''
): string {
  const f = prefs.fields
  const now = Date.now()
  const key = `chat:${c.id}`
  const cls = mode === 'child' ? ' child' : mode === 'recent' ? ' recent' : ''
  const state =
    mode === 'recent'
      ? '<span class="state">reopen</span>'
      : `<span class="state" data-s="${c.status}">${STATUS_LABEL[c.status]}</span>`
  const lead =
    mode === 'single'
      ? `<span class="name${bot?.paused ? ' paused' : ''}">${esc(owner)}</span>`
      : mode === 'flat'
        ? `<span class="tag">${esc(owner)}</span>`
        : ''
  const extras = extrasOf(c, mode)
  const line2 = extras.length && !prefs.compact ? `<span class="line2">${extras.join('')}</span>` : ''
  const preview = f.preview && !prefs.compact && c.preview ? `<span class="preview">${esc(c.preview)}</span>` : ''
  const tip = `${c.title} — ${c.why}${c.updatedAt ? ` · ${new Date(c.updatedAt).toLocaleString()}` : ''}`
  return (
    `<div class="row${cls}" role="treeitem" data-key="${esc(key)}" data-act="open" data-id="${esc(c.id)}" data-s="${mode === 'recent' ? 'idle' : c.status}" title="${esc(tip)}" tabindex="-1">` +
    `${mode === 'single' ? '<span class="chev none">▶</span>' : ''}<span class="dot" data-s="${mode === 'recent' ? 'idle' : c.status}"></span>` +
    `<span class="body"><span class="line1">${lead}<span class="ttl${mode === 'single' ? ' sub' : ''}">${esc(c.title)}</span>${state}${tail}${mode === 'recent' ? '' : closeButton(c)}` +
    `${f.updated ? `<span class="when">${timeAgo(c.updatedAt, now)}</span>` : ''}</span>${line2}${preview}</span></div>`
  )
}

function extrasOf(c: ChatRow, mode: 'single' | 'child' | 'recent' | 'flat'): string[] {
  const f = prefs.fields
  const extras: string[] = []
  if (c.workers.running) extras.push(`<span title="Workers this chat started that are running">⇢ ${c.workers.running} running</span>`)
  if (c.workers.needsYou) extras.push(`<span title="Workers waiting for you">⇢ ${c.workers.needsYou} need you</span>`)
  if (c.workers.failed) extras.push(`<span title="Workers that failed recently">⇢ ${c.workers.failed} failed</span>`)
  if (c.itemsNeedYou) extras.push(`<span>${c.itemsNeedYou} item${c.itemsNeedYou > 1 ? 's' : ''}</span>`)
  if (c.via) extras.push(`<span title="Started as a worker by this bot">via ${esc(c.via)}</span>`)
  if (!prefs.compact) {
    if (f.workspace && (c.project || c.workspace) && mode !== 'single') {
      extras.push(`<span>${esc([c.project, c.workspace].filter(Boolean).join(' / '))}</span>`)
    }
    if (f.model && c.model) extras.push(`<span>${esc(c.model)}</span>`)
    if (f.tokens && c.tokens !== null) extras.push(`<span title="${c.tokens.toLocaleString()} tokens">${formatTokens(c.tokens)} tok</span>`)
  }
  return extras
}

// ------------------------------------------------------------------------------------------------
// Actions

function findChat(id: string): ChatRow | undefined {
  if (!board) return undefined
  for (const b of board.bots) {
    const hit = b.chats.find((c) => c.id === id) ?? b.recent.find((c) => c.id === id)
    if (hit) return hit
  }
  for (const p of board.projects) {
    const hit = p.chats.find((c) => c.id === id)
    if (hit) return hit
  }
  return undefined
}

async function openChat(id: string): Promise<void> {
  const chat = findChat(id)
  if (!chat?.open) {
    showErrors([`Orca gives no way to open “${chat?.title ?? id}”.`])
    return
  }
  try {
    const r = await orca.plugin.request('chat.open', chat.open, { timeoutMs: 15_000 })
    if (!r?.ok) showErrors([`Open failed: ${r?.error ?? 'unknown'}`])
    else void refresh(true)
  } catch (e: any) {
    showErrors([`Open failed: ${e?.message ?? e}`])
  }
}

// Closing: a confirm inside the panel (a plugin frame has no native dialog), then the worker closes it.
function askClose(id: string): void {
  const chat = findChat(id)
  if (!chat?.close) return
  closing = chat
  const modal = $('modal')
  modal.innerHTML =
    `<div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dlg-t" aria-describedby="dlg-d">` +
    `<div class="dlg-title" id="dlg-t">Close “${esc(chat.title)}”?</div>` +
    `<div class="dlg-body" id="dlg-d">This closes its terminal in ${esc(chat.workspace ?? 'its workspace')} and stops the agent running there. Its history stays in Orca.</div>` +
    `<div class="dlg-actions"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" data-dlg="confirm">Close</button></div></div>`
  modal.hidden = false
  ;(modal.querySelector('[data-dlg="cancel"]') as HTMLElement).focus()
}

function dismissClose(): void {
  closing = null
  $('modal').hidden = true
  restoreFocus()
}

async function confirmClose(): Promise<void> {
  const chat = closing
  if (!chat?.close) return dismissClose()
  const btn = $('modal').querySelector('[data-dlg="confirm"]') as HTMLButtonElement | null
  if (btn) {
    btn.disabled = true
    btn.textContent = 'Closing…'
  }
  try {
    const r = await orca.plugin.request('chat.close', chat.close, { timeoutMs: 20_000 })
    dismissClose()
    if (!r?.ok) showErrors([`Close failed: ${r?.error ?? 'unknown'}`])
    else void refresh(true)
  } catch (e: any) {
    dismissClose()
    showErrors([`Close failed: ${e?.message ?? e}`])
  }
}

$('modal').addEventListener('click', (event) => {
  const el = event.target as HTMLElement
  const which = (el.closest('[data-dlg]') as HTMLElement | null)?.dataset.dlg
  if (which === 'confirm') void confirmClose()
  else if (which === 'cancel' || el === $('modal')) dismissClose()
})

function toggleKey(key: string): void {
  const fallback = board ? (openKeys(board).find((k) => k.key === key)?.fallback ?? true) : true
  setOpen(key, !isOpen(key, fallback))
}

list.addEventListener('click', (event) => {
  const el = (event.target as HTMLElement).closest('[data-act]') as HTMLElement | null
  if (!el) return
  const key = el.dataset.key
  if (key) focusKey = key
  if (el.dataset.act === 'close' && el.dataset.id) {
    event.stopPropagation()
    askClose(el.dataset.id)
  } else if (el.dataset.act === 'toggle' && key) toggleKey(key)
  else if (el.dataset.act === 'open' && el.dataset.id) void openChat(el.dataset.id)
  else if (el.dataset.act === 'more' && el.dataset.bot) {
    savePrefs({ ...prefs, more: { ...prefs.more, [el.dataset.bot]: !prefs.more[el.dataset.bot] } })
  }
})

$('chips').addEventListener('click', (event) => {
  const el = (event.target as HTMLElement).closest('[data-s]') as HTMLElement | null
  if (el) savePrefs(toggleFilter(prefs, el.dataset.s as Status))
})
$('btn-group').addEventListener('click', () => savePrefs({ ...prefs, grouped: !prefs.grouped }))
$('btn-compact').addEventListener('click', () => {
  compactOpen = {}
  savePrefs(withDensity(prefs, prefs.compact ? 'default' : 'compact'))
})
$('btn-collapse').addEventListener('click', () => {
  if (!board) return
  const keys = openKeys(board).filter((k) => !k.key.startsWith('section:'))
  const anyOpen = keys.some((k) => isOpen(k.key, k.fallback))
  if (prefs.compact) {
    compactOpen = Object.fromEntries(keys.map((k) => [k.key, !anyOpen]))
    render()
  } else savePrefs({ ...prefs, open: { ...prefs.open, ...Object.fromEntries(keys.map((k) => [k.key, !anyOpen])) } })
})
$('btn-settings').addEventListener('click', () => {
  settingsOpen = !settingsOpen
  renderHeader()
})
$('settings').addEventListener('change', (event) => {
  const el = event.target as HTMLInputElement
  if (el.dataset.density) {
    compactOpen = {}
    savePrefs(withDensity(prefs, el.dataset.density as Density))
    void loadAvatars()
  } else if (el.dataset.field) {
    savePrefs({ ...prefs, fields: { ...prefs.fields, [el.dataset.field]: el.checked } })
  } else if (el.id === 'done-window') {
    const n = Math.round(Number(el.value))
    if (n >= 1 && n <= 1440) savePrefs({ ...prefs, doneWindowMin: n })
  }
})

// ------------------------------------------------------------------------------------------------
// Keyboard

function rows(): HTMLElement[] {
  return [...list.querySelectorAll<HTMLElement>('[data-key]')]
}

function restoreFocus(): void {
  if (!focusKey) return
  const el = rows().find((r) => r.dataset.key === focusKey)
  for (const r of list.querySelectorAll('.focus')) r.classList.remove('focus')
  if (el) {
    el.classList.add('focus')
    if (document.activeElement === document.body || list.contains(document.activeElement)) el.focus({ preventScroll: true })
  }
}

function moveFocus(el: HTMLElement | undefined): void {
  if (!el) return
  focusKey = el.dataset.key ?? null
  restoreFocus()
  el.scrollIntoView({ block: 'nearest' })
}

/** Next chat that needs you, after the focused one, opening its bot or project if it is folded. */
function jumpNeedsYou(step: 1 | -1): void {
  if (!board) return
  const targets: Array<{ id: string; parent: string | null }> = []
  for (const b of board.bots) {
    for (const c of b.chats) if (c.status === 'needs-you') targets.push({ id: c.id, parent: b.chats.length > 1 ? `bot:${b.id}` : null })
  }
  for (const p of board.projects) {
    for (const c of p.chats) if (c.status === 'needs-you') targets.push({ id: c.id, parent: `project:${p.name}` })
  }
  if (!targets.length) {
    showErrors(['Nothing needs you right now.'])
    setTimeout(() => showErrors(board?.errors ?? []), 1500)
    return
  }
  const current = targets.findIndex((t) => `chat:${t.id}` === focusKey)
  const next = targets[(current + step + targets.length) % targets.length]
  let changed = false
  const section = board.bots.some((b) => b.chats.some((c) => c.id === next.id)) ? 'section:bots' : 'section:agents'
  if (!isOpen(section, true)) {
    setOpen(section, true)
    changed = true
  }
  if (next.parent && !isOpen(next.parent, true)) {
    setOpen(next.parent, true)
    changed = true
  }
  if (prefs.filters.length && !prefs.filters.includes('needs-you')) {
    savePrefs({ ...prefs, filters: [...prefs.filters, 'needs-you'] })
    changed = true
  }
  if (!prefs.grouped || changed) render()
  moveFocus(rows().find((r) => r.dataset.key === `chat:${next.id}`))
}

document.addEventListener('keydown', (event) => {
  const target = event.target as HTMLElement
  if (target.tagName === 'INPUT' || event.metaKey || event.ctrlKey || event.altKey) return
  if (closing) {
    if (event.key === 'Escape') dismissClose()
    else if (event.key === 'Enter' && target.dataset.dlg !== 'cancel') void confirmClose()
    else return
    event.preventDefault()
    return
  }
  const all = rows()
  const at = all.findIndex((r) => r.dataset.key === focusKey)
  const current = at >= 0 ? all[at] : undefined
  const key = event.key
  if (key === 'n' || key === 'N') jumpNeedsYou(event.shiftKey ? -1 : 1)
  else if (key === 'j' || key === 'ArrowDown') moveFocus(all[Math.min(all.length - 1, at + 1)] ?? all[0])
  else if (key === 'k' || key === 'ArrowUp') moveFocus(all[Math.max(0, at - 1)] ?? all[0])
  else if ((key === 'Enter' || key === ' ') && current) {
    if (current.dataset.act === 'open' && current.dataset.id) void openChat(current.dataset.id)
    else if (current.dataset.act === 'toggle' && current.dataset.key) toggleKey(current.dataset.key)
  } else if ((key === 'ArrowRight' || key === 'ArrowLeft' || key === 'l' || key === 'h') && current?.dataset.act === 'toggle') {
    setOpen(current.dataset.key!, key === 'ArrowRight' || key === 'l')
  } else if (key === 'c') {
    compactOpen = {}
    savePrefs(withDensity(prefs, prefs.compact ? 'default' : 'compact'))
  } else if (key === 'd') {
    const order: Density[] = ['compact', 'default', 'comfortable']
    compactOpen = {}
    savePrefs(withDensity(prefs, order[(order.indexOf(densityOf(prefs)) + 1) % order.length]))
    void loadAvatars()
  } else if ((key === 'x' || key === 'Delete') && current?.dataset.id) askClose(current.dataset.id)
  else if (key === 'g') savePrefs({ ...prefs, grouped: !prefs.grouped })
  else if (key === 'r') void refresh(true)
  else if (key === 'Escape') {
    if (settingsOpen) {
      settingsOpen = false
      renderHeader()
    } else savePrefs({ ...prefs, filters: [] })
  } else if (/^[1-5]$/.test(key)) savePrefs(toggleFilter(prefs, STATUSES[Number(key) - 1]))
  else return
  event.preventDefault()
})

render()
