import { assert, test } from 'orca/testing'
import type { Board, ChatRow, Status } from './protocol'
import { botSummary, countStatuses, densityOf, initials, withDensity, flatRows, formatTokens, mergePrefs, passes, timeAgo, toggleFilter } from './view'

function row(id: string, status: Status, updatedAt = 0): ChatRow {
  return {
    id,
    kind: 'bot-chat',
    title: id,
    status,
    why: '',
    updatedAt,
    model: null,
    tokens: null,
    preview: null,
    workspace: null,
    project: null,
    home: false,
    workers: { running: 0, needsYou: 0, failed: 0 },
    itemsNeedYou: 0,
    via: null,
    close: null,
    open: null
  }
}

const board: Board = {
  at: 0,
  errors: [],
  bots: [
    { id: 'a', name: 'A', paused: false, status: 'working', chats: [row('a1', 'working', 5), row('a2', 'needs-you', 1), row('a3', 'idle')], recent: [row('a9', 'idle')], lastActivityAt: 5 }
  ],
  projects: [{ id: 'p', name: 'p', status: 'done', chats: [row('p1', 'done', 9)], lastActivityAt: 9 }]
}

test('chips count every open row once; recent chats do not count', () => {
  assert.deepEqual(countStatuses(board), { working: 1, 'needs-you': 1, done: 1, idle: 1, failed: 0 })
})

test('filters toggle and combine; none means all', () => {
  let prefs = mergePrefs(null)
  assert.ok(passes(prefs, 'idle'))
  prefs = toggleFilter(prefs, 'working')
  prefs = toggleFilter(prefs, 'needs-you')
  assert.ok(passes(prefs, 'working') && passes(prefs, 'needs-you') && !passes(prefs, 'idle'))
  assert.deepEqual(
    flatRows(board, prefs).map((r) => r.row.id),
    ['a2', 'a1']
  )
  prefs = toggleFilter(prefs, 'working')
  assert.deepEqual(prefs.filters, ['needs-you'])
})

test('bot header summary reads like the spec', () => {
  assert.equal(botSummary(board.bots[0].chats), '3 chats · 1 needs you · 1 working')
  assert.equal(botSummary([row('x', 'idle')]), '1 chat')
})

test('saved prefs merge over defaults and drop bad values', () => {
  const p = mergePrefs({ filters: ['working', 'nope'], fields: { model: true }, doneWindowMin: -3 })
  assert.deepEqual(p.filters, ['working'])
  assert.equal(p.fields.model, true)
  assert.equal(p.fields.updated, true, 'updated stays on by default')
  assert.equal(p.fields.tokens, false)
  assert.equal(p.doneWindowMin, 30)
})

test('times and tokens format short', () => {
  assert.equal(timeAgo(1000, 1000 + 10_000), 'now')
  assert.equal(timeAgo(0, 1), '')
  assert.equal(timeAgo(1, 1 + 5 * 60_000), '5m')
  assert.equal(timeAgo(1, 1 + 3 * 3_600_000), '3h')
  assert.equal(formatTokens(1234), '1.2k')
  assert.equal(formatTokens(15_593_534), '16M')
  assert.equal(formatTokens(null), '')
})

test('density is one of three, and compact wins', () => {
  let p = mergePrefs(null)
  assert.equal(densityOf(p), 'default')
  p = withDensity(p, 'comfortable')
  assert.equal(densityOf(p), 'comfortable')
  p = withDensity(p, 'compact')
  assert.equal(densityOf(p), 'compact')
  assert.equal(p.comfortable, false)
})

test('initials for pictureless cards', () => {
  assert.equal(initials('Happy Feet'), 'HF')
  assert.equal(initials('kodus-ai'), 'KA')
  assert.equal(initials('QA'), 'QA')
  assert.equal(initials('🌟'), '?')
})
