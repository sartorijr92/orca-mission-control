// The few Node APIs the worker uses, so type-checking needs no @types/node install.
declare namespace NodeJS {
  type ProcessEnv = Record<string, string | undefined>
}
declare const process: { env: NodeJS.ProcessEnv }
declare module 'node:fs' {
  export function existsSync(path: string): boolean
}
declare module 'node:child_process' {
  export function execFile(
    file: string,
    args: string[],
    options: { env?: NodeJS.ProcessEnv; timeout?: number; maxBuffer?: number; cwd?: string },
    callback: (error: (Error & { code?: unknown }) | null, stdout: string, stderr: string) => void
  ): unknown
}
