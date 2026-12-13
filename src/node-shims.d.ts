// The few Node APIs the worker uses, so type-checking needs no @types/node install.
declare namespace NodeJS {
  type ProcessEnv = Record<string, string | undefined>
}
declare const process: { env: NodeJS.ProcessEnv }
declare module 'node:fs' {
  export function existsSync(path: string): boolean
  export function readdirSync(path: string): string[]
  export function readFileSync(path: string, encoding: 'utf8'): string
  export function readFileSync(path: string): { toString(encoding: 'base64'): string }
  export function statSync(path: string): { size: number; mtimeMs: number }
  export function openSync(path: string, flags: string): number
  export function readSync(fd: number, buffer: Uint8Array, offset: number, length: number, position: number): number
  export function closeSync(fd: number): void
  export function mkdtempSync(prefix: string): string
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void
}
declare module 'node:path' {
  export function join(...parts: string[]): string
}
declare module 'node:os' {
  export function tmpdir(): string
}
declare module 'node:child_process' {
  export function execFile(
    file: string,
    args: string[],
    options: { env?: NodeJS.ProcessEnv; timeout?: number; maxBuffer?: number; cwd?: string },
    callback: (error: (Error & { code?: unknown }) | null, stdout: string, stderr: string) => void
  ): unknown
}
