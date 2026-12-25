import { spawn } from 'node:child_process';
import type { Readable } from 'node:stream';

/** Must match the Claude Code version that the pinned Agent SDK is built for. */
export const CLAUDE_CODE_VERSION = '2.1.358';
export const IMAGE = `agents-platform/agent:${CLAUDE_CODE_VERSION}`;

/** output: everything printed, in order. stdout: the exact bytes, for files. */
export type RunResult = { code: number | null; output: string; stdout: Buffer };
type RunOptions = { cwd?: string; env?: Record<string, string>; input?: string | Readable; timeoutMs?: number };

/** One container per project. Its volume keeps the code, tools, and Claude's own records. */
export class Containers {
  readonly #memory: string;
  constructor({ memory }: { memory: string }) { this.#memory = memory; }

  /** Builds the agents' image the first time, which takes a few minutes. */
  async ensureImage(folder: string): Promise<void> {
    if ((await docker(['image', 'inspect', IMAGE])).code === 0) return;
    await must(['build', '-q', '-t', IMAGE, folder], 30 * 60_000);
  }

  nameOf(project: string): string {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(project)) throw new Error(`"${project}" can't be used as a project ID`);
    return `agents-platform-${project}`;
  }

  /** Creates or starts the project's container if it isn't running. */
  async ensure(project: string): Promise<void> {
    const name = this.nameOf(project);
    const { code, output } = await docker(['container', 'inspect', '-f', '{{.State.Running}}', name]);
    if (code === 0 && output.trim() === 'true') return;
    if (code === 0) return void await must(['start', name]);
    if (!/no such (container|object)/i.test(output)) throw new Error(`Docker is not available: ${output.trim()}`);
    // Only the volume is mounted: no home folder, no Docker socket, no logins.
    await must(['run', '-d', '--name', name, '--label', 'agents-platform=1',
      '--memory', this.#memory, '--pids-limit', '4096', '-v', `${name}:/workspace`, IMAGE]);
  }

  async restart(project: string): Promise<void> { await must(['restart', '-t', '2', this.nameOf(project)]); }

  /** Deletes the container and everything in its volume. */
  async remove(project: string): Promise<void> {
    await docker(['rm', '-f', this.nameOf(project)]);
    await docker(['volume', 'rm', '-f', this.nameOf(project)]);
  }

  /** Runs a command as the agents' user. Arguments are passed as they are, never through a shell. */
  run(project: string, command: string[], { cwd, env = {}, ...rest }: RunOptions = {}): Promise<RunResult> {
    return docker([...this.execArgs(project, cwd, Object.keys(env)), ...command], { env, ...rest });
  }

  /**
   * Ends every process that carries a mark, also ones that were forgotten in the background.
   * Ending "docker exec", or the whole app, does not end what runs inside. Without a mark, it
   * ends all that the app ever started there.
   */
  async endMarked(project: string, mark = '.*'): Promise<void> {
    const { code, output } = await this.run(project, ['bash', '-c', END_MARKED, 'end-marked', `${MARK}=${mark}`]);
    if (code !== 0 && !/is not running|no such container/i.test(output)) throw new Error(`Old processes could not be ended: ${output.trim() || 'they are still running'}`);
  }

  /** Values are passed through the environment, so they never show up in the process list. */
  execArgs(project: string, cwd = '/workspace', envNames: string[] = []): string[] {
    return ['exec', '-i', '-w', cwd, ...envNames.flatMap((name) => ['-e', name]), this.nameOf(project)];
  }
}

/** Every process the app starts for agents or checks has this in its environment, and so does all that it starts itself. */
export const MARK = 'AGENTS_PLATFORM_SESSION';

const END_MARKED = `
marked() { grep -lzx "$1" /proc/[0-9]*/environ 2>/dev/null | cut -d/ -f3; }
for attempt in $(seq 1 25); do
  pids=$(marked "$1")
  [ -z "$pids" ] && exit 0
  if [ "$attempt" -le 10 ]; then kill -TERM $pids 2>/dev/null; else kill -KILL $pids 2>/dev/null; fi
  sleep 0.2
done
exit 1`;

async function must(args: string[], timeoutMs?: number): Promise<string> {
  const { code, output } = await docker(args, timeoutMs ? { timeoutMs } : {});
  if (code !== 0) throw new Error(`docker ${args[0]} failed: ${output.trim()}`);
  return output;
}

function docker(args: string[], { env = {}, input, timeoutMs = 120_000 }: Omit<RunOptions, 'cwd'> = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, { env: { ...process.env, ...env }, timeout: timeoutMs });
    const chunks: Buffer[] = [];
    const stdout: Buffer[] = [];
    child.stdout.on('data', (chunk) => { chunks.push(chunk); stdout.push(chunk); });
    child.stderr.on('data', (chunk) => chunks.push(chunk));
    child.on('error', (error) => reject(new Error(`Docker is not available: ${error.message}`)));
    child.on('close', (code) => resolve({ code, output: Buffer.concat(chunks).toString('utf8'), stdout: Buffer.concat(stdout) }));
    child.stdin.on('error', () => { /* The command ended without reading its input. */ });
    if (input === undefined || typeof input === 'string') child.stdin.end(input);
    else input.pipe(child.stdin);
  });
}
