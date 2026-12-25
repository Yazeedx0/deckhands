import { execFile } from 'node:child_process';

type Options = { cwd?: string; input?: string | Buffer };

/** Runs Git on this Mac, without hooks, and without ever asking for anything. */
export function gitOutput(args: string[], { cwd, input }: Options = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'protocol.ext.allow=never', ...args], {
      ...(cwd && { cwd }), encoding: 'buffer', maxBuffer: 256 * 1024 * 1024, timeout: 10 * 60_000,
      // Fail instead of waiting for a password that nobody can type.
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -oBatchMode=yes' },
    }, (error, stdout, stderr) => (error ? reject(new GitError(error.message, error.code, stdout, stderr.toString('utf8'))) : resolve(stdout)));
    child.stdin?.on('error', () => { /* Reported by its exit code. */ });
    child.stdin?.end(input);
  });
}

export class GitError extends Error {
  readonly code: unknown;
  readonly stdout: Buffer;
  readonly stderr: string;
  constructor(message: string, code: unknown, stdout: Buffer, stderr: string) { super(message); this.code = code; this.stdout = stdout; this.stderr = stderr; }
}

export async function git(args: string[], options?: Options): Promise<string> { return (await gitOutput(args, options)).toString('utf8').trim(); }

/** For commands with -z, which list file names exactly as they are. */
export async function gitList(args: string[], options?: Options): Promise<string[]> { return (await gitOutput(args, options)).toString('utf8').split('\0').filter(Boolean); }
