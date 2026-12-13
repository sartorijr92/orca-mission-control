// Read-only calls to the local `orca` CLI, for what the plugin host API does not offer (bots, their
// chats, chat ids of open panes, supervised workers). Arguments go as an array, never a shell line.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'

const APP_CLI = '/Applications/Orca.app/Contents/Resources/bin/orca'
const CLI = existsSync(APP_CLI) ? APP_CLI : 'orca'

// Identity variables would make the CLI answer as some chat ("your own chats"); drop them.
function cliEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (/^ORCA_(AGENT|SESSION|TERMINAL|DISPATCH|TASK|WORKER|PANE|ORCHESTRATION)/.test(k)) continue
    env[k] = v
  }
  env.PATH = `${env.PATH ?? ''}:/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin`
  return env
}

const ENV = cliEnv()

/** Only these commands run. All read, except opening a chat tab and closing a terminal the person confirmed. */
const ALLOWED = new Set([
  'bot list',
  'bot chats',
  'bot item',
  'agent list',
  'orchestration worker-list',
  'orchestration dispatch-show',
  'terminal list',
  'terminal close'
])

let inflight = 0
const queue: Array<() => void> = []
const MAX_PARALLEL = 6

async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (inflight >= MAX_PARALLEL) await new Promise<void>((resolve) => queue.push(resolve))
  inflight++
  try {
    return await fn()
  } finally {
    inflight--
    queue.shift()?.()
  }
}

/** Runs `orca <args> --json` and resolves with its `result`. */
export function orcaJson<T = any>(args: string[], timeoutMs = 15_000): Promise<T> {
  const name = args.slice(0, 2).join(' ')
  const opening = args[0] === 'bot' && args[1] === 'chats' && args[2] === 'open'
  if (!ALLOWED.has(name) && !opening) return Promise.reject(new Error(`refused: orca ${name}`))
  return slot(
    () =>
      new Promise<T>((resolve, reject) => {
        execFile(
          CLI,
          [...args, '--json'],
          { env: ENV, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, cwd: ENV.HOME || '/' },
          (error, stdout) => {
            let parsed: any
            try {
              parsed = JSON.parse(String(stdout))
            } catch {
              reject(new Error(`orca ${name}: ${error?.message?.split('\n')[0] ?? 'unreadable output'}`))
              return
            }
            if (parsed?.ok === false) {
              reject(new Error(`orca ${name}: ${parsed.error?.message ?? 'failed'}`))
              return
            }
            resolve((parsed?.result ?? parsed) as T)
          }
        )
      })
  )
}
