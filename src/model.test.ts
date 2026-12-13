import { assert, test } from 'orca/testing'
import { buildBoard, modelOfWorker, type BoardInputs, type RawAgent, type RawChat } from './model'
import { parseTime, sessionIdOfPane } from './worker'

const NOW = 1_800_000_000_000
const MIN = 60_000

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const KOBE_FOLDER = 'folder:kobe'
const QA_FOLDER = 'folder:qa'

function chat(n: number, extra: Partial<RawChat> = {}): RawChat {
  return { id: id(n), title: `Chat ${n}`, lastActivityAt: NOW - n * 60 * MIN, closed: false, ...extra }
}

function pane(n: number, folder: string, extra: Partial<RawAgent> = {}): RawAgent {
  return {
    orcaSessionId: id(n),
    kind: 'chat',
    agent: 'claude',
    state: 'done',
    worktreeId: folder,
    workspace: folder === KOBE_FOLDER ? 'Kobe' : 'QA',
    title: 'x',
    updatedAt: NOW - 3 * 60 * MIN,
    ...extra
  }
}

function inputs(over: Partial<BoardInputs> = {}): BoardInputs {
  return {
    now: NOW,
    doneWindowMs: 30 * MIN,
    bots: [
      { id: 'b-kobe', name: 'Kobe', agent: 'claude' },
      { id: 'b-qa', name: 'QA', agent: 'claude' }
    ],
    chatsByBot: {
      Kobe: [chat(1, { home: true, title: 'Home' }), ...Array.from({ length: 9 }, (_, i) => chat(i + 2))],
      QA: [chat(20, { home: true }), chat(21)]
    },
    agents: [pane(1, KOBE_FOLDER), pane(3, KOBE_FOLDER), pane(20, QA_FOLDER), pane(21, QA_FOLDER)],
    workspaces: [
      { id: KOBE_FOLDER, kind: 'folder', name: 'Kobe', path: '/x/kobe' },
      { id: QA_FOLDER, kind: 'folder', name: 'QA', path: '/x/qa' },
      { id: 'identity:wt', kind: 'worktree', name: 'Retest 2157', project: 'kodus-ai', path: '/w/lumpfish' }
    ],
    workers: [],
    items: [],
    sessions: null,
    outcomes: {},
    errors: [],
    ...over
  }
}

const bot = (b: ReturnType<typeof buildBoard>, name: string) => b.bots.find((x) => x.name === name)!

test('a bot lists only chats with an open pane; the rest go to recent, at most 5', () => {
  const kobe = bot(buildBoard(inputs()), 'Kobe')
  assert.deepEqual(
    kobe.chats.map((c) => c.id),
    [id(1), id(3)]
  )
  assert.equal(kobe.recent.length, 5)
  assert.equal(kobe.recent[0].id, id(2), 'newest closed first')
  assert.ok(kobe.recent.every((c) => c.status === 'idle'))
})

test('a done chat whose worker is running reads Working, not Done', () => {
  const b = buildBoard(
    inputs({
      agents: [
        ...inputs().agents.slice(0, 3),
        pane(21, QA_FOLDER, { state: 'done', updatedAt: NOW - 2 * MIN }),
        { orcaSessionId: id(99), kind: 'chat', state: 'working', worktreeId: 'repo::/w/lumpfish', title: 'Retest', updatedAt: NOW }
      ],
      workers: [{ dispatchId: 'd1', state: 'ready', liveness: 'live', creatorChatId: id(21), assigneeSessionId: id(99) }]
    })
  )
  const qa = bot(b, 'QA')
  const c = qa.chats.find((x) => x.id === id(21))!
  assert.equal(c.status, 'working')
  assert.equal(c.workers.running, 1)
  assert.equal(qa.status, 'working')
  // The worker itself shows under its project, tagged with the bot that started it.
  const agent = b.projects.find((p) => p.name === 'kodus-ai')!.chats[0]
  assert.equal(agent.via, 'QA')
  assert.equal(agent.status, 'working')
})

test('a worker waiting for a person makes its chat Needs you', () => {
  const b = buildBoard(
    inputs({
      agents: [...inputs().agents, { orcaSessionId: id(99), state: 'blocked', worktreeId: 'r::/w/lumpfish' }],
      workers: [{ dispatchId: 'd1', state: 'ready', liveness: 'live', creatorChatId: id(21), assigneeSessionId: id(99) }]
    })
  )
  assert.equal(bot(b, 'QA').chats[0].status, 'needs-you')
  assert.equal(bot(b, 'QA').chats[0].id, id(21), 'needs-you sorts first')
})

test('a live worker whose turn is over counts as neither running nor waiting', () => {
  const b = buildBoard(
    inputs({
      agents: [...inputs().agents, { orcaSessionId: id(99), state: 'done', worktreeId: 'r::/w/lumpfish' }],
      workers: [{ dispatchId: 'd1', state: 'ready', liveness: 'live', creatorChatId: id(21), assigneeSessionId: id(99) }]
    })
  )
  const c = bot(b, 'QA').chats.find((x) => x.id === id(21))!
  assert.equal(c.workers.running, 0)
  assert.equal(c.status, 'idle')
})

test('blocked and waiting both read Needs you, above a running worker', () => {
  for (const state of ['blocked', 'waiting']) {
    const b = buildBoard(
      inputs({
        agents: [pane(20, QA_FOLDER), pane(21, QA_FOLDER, { state })],
        workers: [{ dispatchId: 'd1', state: 'ready', liveness: 'live', creatorChatId: id(21) }]
      })
    )
    assert.equal(bot(b, 'QA').chats.find((x) => x.id === id(21))!.status, 'needs-you', state)
  }
})

test('Done lasts for the window after the turn ends, then Idle', () => {
  const recent = buildBoard(inputs({ agents: [pane(20, QA_FOLDER, { updatedAt: NOW - 5 * MIN })] }))
  assert.equal(bot(recent, 'QA').chats[0].status, 'done')
  const old = buildBoard(inputs({ agents: [pane(20, QA_FOLDER, { updatedAt: NOW - 45 * MIN })] }))
  assert.equal(bot(old, 'QA').chats[0].status, 'idle')
})

test('a failed turn reads Failed; a recent failed worker too, an old one does not', () => {
  const failed = buildBoard(
    inputs({
      agents: [pane(20, QA_FOLDER, { updatedAt: NOW - 60 * MIN })],
      outcomes: { [id(20)]: { outcome: 'failure', at: NOW - 60 * MIN } }
    })
  )
  assert.equal(bot(failed, 'QA').chats[0].status, 'failed')
  const worker = (completedAt: number) =>
    bot(
      buildBoard(
        inputs({
          agents: [pane(20, QA_FOLDER, { updatedAt: NOW - 60 * MIN })],
          workers: [{ dispatchId: 'd', state: 'failed', liveness: 'exited', creatorChatId: id(20), completedAt }]
        })
      ),
      'QA'
    ).chats[0].status
  assert.equal(worker(NOW - 5 * MIN), 'failed')
  assert.equal(worker(NOW - 90 * MIN), 'idle')
})

test('a chat with no pane but a running worker stays open', () => {
  const b = buildBoard(
    inputs({
      workers: [{ dispatchId: 'd1', state: 'ready', liveness: 'live', creatorChatId: id(5) }]
    })
  )
  const kobe = bot(b, 'Kobe')
  assert.ok(kobe.chats.some((c) => c.id === id(5) && c.status === 'working'))
  assert.ok(!kobe.recent.some((c) => c.id === id(5)))
})

test('a new pane in a bot home that bot chats has not listed yet stays under the bot', () => {
  const b = buildBoard(inputs({ agents: [...inputs().agents, pane(77, KOBE_FOLDER, { state: 'working' })] }))
  const row = bot(b, 'Kobe').chats.find((c) => c.id === id(77))
  assert.ok(row)
  assert.equal(row!.status, 'working')
  assert.ok(!b.projects.some((p) => p.chats.some((c) => c.id === id(77))))
})

test('items needing you count on their chat, or on Home when they name none', () => {
  const b = buildBoard(inputs({ items: [{ botName: 'Kobe', chatId: null, number: 4 }] }))
  const home = bot(b, 'Kobe').chats.find((c) => c.home)!
  assert.equal(home.status, 'needs-you')
  assert.equal(home.itemsNeedYou, 1)
})

test('agents group by project, and an unread finished workspace reads Done', () => {
  const b = buildBoard(
    inputs({
      agents: [{ orcaSessionId: id(50), state: 'done', worktreeId: 'r::/w/lumpfish', title: 'Fix', updatedAt: NOW - 5 * 60 * MIN }],
      workspaces: [
        { id: 'identity:wt', kind: 'worktree', name: 'Retest 2157', project: 'kodus-ai', path: '/w/lumpfish', status: { state: 'done', unread: true, lastActivityAt: null } }
      ]
    })
  )
  const p = b.projects[0]
  assert.equal(p.name, 'kodus-ai')
  assert.equal(p.chats[0].status, 'done')
  assert.deepEqual(p.chats[0].open, { kind: 'workspace', workspaceId: 'identity:wt' })
})

test('bots sort by attention, then by last activity', () => {
  const b = buildBoard(inputs({ agents: [...inputs().agents.slice(0, 2), pane(20, QA_FOLDER, { state: 'working' })] }))
  assert.deepEqual(
    b.bots.map((x) => x.name),
    ['QA', 'Kobe']
  )
})

test('tokens come from the matching session, the running one first', () => {
  const b = buildBoard(
    inputs({
      sessions: [
        { sessionId: 's1', workspaceId: QA_FOLDER, title: 'Home', totalTokens: 10, running: false, updatedAt: NOW },
        { sessionId: 's2', workspaceId: QA_FOLDER, title: 'Home', totalTokens: 99, running: true, updatedAt: NOW - MIN }
      ]
    })
  )
  assert.equal(bot(b, 'QA').chats.find((c) => c.home)!.tokens, 99)
})

test('pane keys and dispatch times parse', () => {
  assert.equal(sessionIdOfPane(`structured-agent-session-${id(3)}:abc`), id(3))
  assert.equal(sessionIdOfPane('pty-1'), null)
  assert.equal(parseTime('2026-12-13 12:01:22'), Date.UTC(2026, 11, 13, 12, 1, 22))
  assert.equal(parseTime(null), null)
})

test('only terminal agents carry a close; chats never do', () => {
  const b = buildBoard(
    inputs({
      agents: [
        ...inputs().agents,
        { orcaSessionId: 't1', kind: 'terminal', state: 'done', worktreeId: 'r::/w/lumpfish', title: 'MASTER', paneKey: 'tab:leaf' },
        { orcaSessionId: id(60), kind: 'chat', state: 'done', worktreeId: 'r::/w/lumpfish', title: 'Chat', paneKey: 'structured-agent-session-x' }
      ]
    })
  )
  const rows = b.projects[0].chats
  assert.deepEqual(rows.find((c) => c.title === 'MASTER')!.close, { kind: 'terminal', worktreePath: '/w/lumpfish', paneKey: 'tab:leaf' })
  assert.equal(rows.find((c) => c.title === 'Chat')!.close, null)
  assert.ok(b.bots.every((x) => x.chats.every((c) => c.close === null)))
})

test('the model comes from the session transcript, else the worker record, else the agent kind', () => {
  const withSession = buildBoard(
    inputs({
      sessions: [{ sessionId: 's', workspaceId: QA_FOLDER, title: 'Home', totalTokens: 1, running: true, updatedAt: NOW, model: 'claude-haiku-5-5' }]
    })
  )
  assert.equal(bot(withSession, 'QA').chats.find((c) => c.home)!.model, 'claude-haiku-5-5')
  assert.equal(bot(withSession, 'Kobe').chats[0].model, 'claude')
  const worker = buildBoard(
    inputs({
      agents: [{ orcaSessionId: id(99), state: 'working', worktreeId: 'r::/w/lumpfish', agent: 'claude' }],
      workers: [{ dispatchId: 'd', state: 'ready', liveness: 'live', agent: 'claude/claude-opus-5-5', assigneeSessionId: id(99) }]
    })
  )
  assert.equal(worker.projects[0].chats[0].model, 'claude-opus-5-5')
  assert.equal(modelOfWorker('codex'), null)
})
