import { MARK, type Containers } from './containers.ts';
import type { CheckResult } from './delivery.ts';
import { environmentFor } from './environment.ts';

export type ProjectCommands = { setup: string[]; checks: string[]; env: Record<string, string> };

type Parts = {
  containers: Containers;
  commandsOf: (project: string) => ProjectCommands;
  /** The commit of the default branch that tasks start from. */
  defaultCommitOf: (project: string) => Promise<string>;
  timeoutSeconds?: number;
};

/** Runs a project's own checks on one exact commit, in a clean copy that no agent works in. */
export class Checks {
  readonly #parts: Parts;
  /** What checks say on the default branch, so each is only tried once per commit. */
  readonly #known = new Map<string, { ok: boolean; output: string }>();
  constructor(parts: Parts) { this.#parts = parts; }

  async run(project: string, task: string, commit: string): Promise<CheckResult[]> {
    const { checks } = this.#parts.commandsOf(project);
    const results = await this.#inCleanCopy(project, task, commit, checks);
    const failed = results.filter((r) => !r.ok && checks.includes(r.command)).map((r) => r.command);
    const before = await this.#failingBefore(project, task, failed);
    return results.map((r) => ({ ...r, knownBefore: before.has(r.command), ...(before.has(r.command) && { before: before.get(r.command)! }) }));
  }

  /** The commands that fail on the default branch too, with what they say there. */
  async #failingBefore(project: string, task: string, commands: string[]): Promise<Map<string, string>> {
    if (commands.length === 0) return new Map();
    const commit = await this.#parts.defaultCommitOf(project);
    const key = (command: string) => [project, commit, command].join('\0');
    const unknown = commands.filter((command) => !this.#known.has(key(command)));
    if (unknown.length > 0) {
      const before = await this.#inCleanCopy(project, `${task}-before`, commit, unknown);
      for (const { command, ok, output } of before) if (unknown.includes(command)) this.#known.set(key(command), { ok, output });
    }
    return new Map(commands.flatMap((command) => {
      const before = this.#known.get(key(command));
      return before && !before.ok ? [[command, before.output] as const] : [];
    }));
  }

  /** Stops at the first setup command that fails, because the checks would say nothing. */
  async #inCleanCopy(project: string, name: string, commit: string, checks: string[]): Promise<Omit<CheckResult, 'knownBefore'>[]> {
    const { containers, commandsOf } = this.#parts;
    const { setup, env } = commandsOf(project);
    const copy = `/workspace/checks/${name}`;
    const clear = 'cd /workspace/repo; git worktree remove --force "$1" 2>/dev/null || true; rm -rf "$1"; git worktree prune';
    await containers.ensure(project);
    const made = await containers.run(project, ['bash', '-euc', `${clear}; git worktree add -q --detach "$1" "$2"`, 'checks', copy, commit]);
    if (made.code !== 0) throw new Error(`A clean copy could not be made: ${made.output.trim()}`);
    try {
      for (const command of setup) {
        const result = await this.#command(project, copy, command, { ...env, [MARK]: `checks-${name}` });
        if (!result.ok) return [result];
      }
      const results = [];
      for (const command of checks) results.push(await this.#command(project, copy, command, { ...env, [MARK]: `checks-${name}` }));
      return results;
    } finally {
      // A check may leave a server running.
      await containers.endMarked(project, `checks-${name}`);
      await containers.run(project, ['bash', '-euc', clear, 'checks', copy]);
    }
  }

  async #command(project: string, cwd: string, command: string, env: Record<string, string>) {
    const seconds = this.#parts.timeoutSeconds ?? 15 * 60;
    const { code, output } = await this.#parts.containers.run(project,
      // The commands are the owner's own, and are meant to be read by a shell.
      ['timeout', '--kill-after=5', String(seconds), 'bash', '-c', command],
      { cwd, env: { CI: '1', ...env, ...environmentFor(0, 'checks') }, timeoutMs: (seconds + 60) * 1_000 });
    const tooLong = code === 124 || code === 137;
    return { command, ok: code === 0, output: tooLong ? `${output}\n[stopped after ${seconds} second${seconds === 1 ? '' : 's'}]` : output };
  }
}
