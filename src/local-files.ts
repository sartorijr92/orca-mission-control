// Things only files on this machine hold: a chat's model (its transcript) and a bot's picture.
// Read-only; nothing here writes outside the system temp folder.
import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync, openSync, readSync, closeSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { BotAvatar } from './protocol'

const HOME = process.env.HOME ?? ''
const CLAUDE_PROJECTS = join(HOME, '.claude', 'projects')
const BOTS_DIR = join(HOME, '.orca', 'bots')
const APP_ASSETS = '/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/renderer/assets'
const TAIL_BYTES = 256 * 1024

// ------------------------------------------------------------------------------------------------
// Models from Claude Code transcripts

const pathBySession = new Map<string, { path: string | null; at: number }>()
const modelByPath = new Map<string, { mtime: number; model: string | null }>()
let projectDirs: { at: number; dirs: string[] } | null = null

function claudeProjectDirs(): string[] {
  const now = Date.now()
  if (projectDirs && now - projectDirs.at < 60_000) return projectDirs.dirs
  let dirs: string[] = []
  try {
    dirs = readdirSync(CLAUDE_PROJECTS)
  } catch {
    dirs = []
  }
  projectDirs = { at: now, dirs }
  return dirs
}

/** The last model a transcript's text names, as `"model":"claude-…"`. Pure, for tests. */
export function lastModelIn(text: string): string | null {
  let found: string | null = null
  const re = /"model"\s*:\s*"((?:claude|gpt|o\d|gemini|codex)[^"]{0,80})"/g
  for (let m = re.exec(text); m; m = re.exec(text)) found = m[1]
  return found && found !== '<synthetic>' ? found : null
}

function readTail(path: string, bytes: number): string {
  const size = statSync(path).size
  const fd = openSync(path, 'r')
  try {
    const length = Math.min(size, bytes)
    const buf = new Uint8Array(length)
    readSync(fd, buf, 0, length, size - length)
    return new TextDecoder().decode(buf)
  } finally {
    closeSync(fd)
  }
}

/** The model a Claude Code session last ran on, from its transcript; null for other agents or unknown. */
export function claudeSessionModel(sessionId: string): string | null {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return null
  const known = pathBySession.get(sessionId)
  let path = known?.path ?? null
  // A transcript not found yet may appear soon (a new chat); look again after a minute.
  if (!known || (!known.path && Date.now() - known.at > 60_000)) {
    path = null
    for (const dir of claudeProjectDirs()) {
      const candidate = join(CLAUDE_PROJECTS, dir, `${sessionId}.jsonl`)
      if (existsSync(candidate)) {
        path = candidate
        break
      }
    }
    pathBySession.set(sessionId, { path, at: Date.now() })
  }
  if (!path) return null
  try {
    const mtime = statSync(path).mtimeMs
    const cached = modelByPath.get(path)
    if (cached && cached.mtime === mtime) return cached.model
    const model = lastModelIn(readTail(path, TAIL_BYTES))
    modelByPath.set(path, { mtime, model })
    return model
  } catch {
    return null
  }
}

// ------------------------------------------------------------------------------------------------
// Bot pictures

const avatarCache = new Map<string, { key: string; value: BotAvatar }>()

type BotFile = { name?: string; avatar?: string | null; avatarColor?: string | null; avatarRevision?: number | null }

function botFolder(name: string): { dir: string; file: BotFile } | null {
  let entries: string[] = []
  try {
    entries = readdirSync(BOTS_DIR)
  } catch {
    return null
  }
  for (const entry of entries) {
    const dir = join(BOTS_DIR, entry)
    try {
      const file = JSON.parse(readFileSync(join(dir, 'bot.json'), 'utf8')) as BotFile
      if (file.name === name) return { dir, file }
    } catch {
      // not a bot folder
    }
  }
  return null
}

/** `M1-Rn-rG_Np.webp`: the mascot's transparent render, as Orca's mobile app draws it on the bot's color. */
export function mascotFileFor(id: string, files: readonly string[]): string | null {
  if (!/^[A-Z]\d$/.test(id)) return null
  return files.find((f) => f.startsWith(`${id}-`) && f.endsWith('.webp') && !f.startsWith(`${id}-rim-`)) ?? null
}

let assetList: string[] | null = null

function shrinkPng(path: string): Promise<string> {
  // macOS `sips` makes a small copy; elsewhere the full picture is sent.
  return new Promise((resolve) => {
    let dir = ''
    try {
      dir = mkdtempSync(join(tmpdir(), 'mission-control-'))
    } catch {
      resolve(readFileSync(path).toString('base64'))
      return
    }
    const out = join(dir, 'a.png')
    execFile('/usr/bin/sips', ['-Z', '96', path, '--out', out], { timeout: 5000 }, (error) => {
      let data: string
      try {
        data = readFileSync(error ? path : out).toString('base64')
      } catch {
        data = readFileSync(path).toString('base64')
      }
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        // temp folder; the OS clears it
      }
      resolve(data)
    })
  })
}

export async function botAvatar(name: string): Promise<BotAvatar> {
  const bot = botFolder(name)
  if (!bot) return { src: null, color: null }
  const { dir, file } = bot
  const avatar = String(file.avatar ?? '')
  const key = `${avatar}:${file.avatarRevision ?? ''}`
  const cached = avatarCache.get(name)
  if (cached && cached.key === key) return cached.value
  let value: BotAvatar = { src: null, color: file.avatarColor ?? null }
  try {
    const png = join(dir, 'avatar.png')
    if (avatar.startsWith('upload:') && existsSync(png)) {
      value = { src: `data:image/png;base64,${await shrinkPng(png)}`, color: null }
    } else if (avatar.startsWith('mascot:')) {
      assetList ??= existsSync(APP_ASSETS) ? readdirSync(APP_ASSETS) : []
      const webp = mascotFileFor(avatar.slice('mascot:'.length), assetList)
      if (webp) {
        value = {
          src: `data:image/webp;base64,${readFileSync(join(APP_ASSETS, webp)).toString('base64')}`,
          color: file.avatarColor ?? null
        }
      }
    }
  } catch {
    // no picture; the panel draws the initial
  }
  avatarCache.set(name, { key, value })
  return value
}
