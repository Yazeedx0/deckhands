import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Containers } from './containers.ts';
import { git } from './git.ts';

const LONG = 10 * 60_000;

export type PushResult =
  | { result: 'pushed'; commit: string }
  | { result: 'nothing' }
  /** GitHub has commits that this branch doesn't. Never solved by force. */
  | { result: 'moved' }
  | { result: 'needs-owner'; commit: string; files: string[] };

export type PushOptions = { commit?: string | undefined; allowed?: string | undefined };

export const pullRequestBranch = (task: string) => `agents/${checkName(task, 'task')}`;

/**
 * Moves code between GitHub, this Mac, and the containers.
 *
 * Agents can write anything into their repository, including settings and hooks
 * that run commands. So Git on the Mac only ever works in our own clean copy, and
 * commits travel in and out of containers as bundle files.
 */
export class Repositories {
  readonly #containers: Containers;
  readonly #folder: string;
  readonly #turns = new Map<string, Promise<unknown>>();
  readonly #defaults = new Map<string, string>();
  constructor({ containers, folder }: { containers: Containers; folder: string }) {
    this.#containers = containers; this.#folder = folder;
  }

  /** Copies a project from GitHub and puts it in the project's container. */
  add(project: string, remote: string): Promise<void> {
    return this.#inTurn(project, async () => {
      await mkdir(this.#folder, { recursive: true });
      await rm(this.pathOf(project), { recursive: true, force: true });
      await git(['clone', '--quiet', '--bare', '--', remote, this.pathOf(project)]);
      await this.open(project);
      await this.#git(project, 'rev-parse', '--verify', 'HEAD').catch(() => { throw new Error('The project on GitHub is still empty. Push your first commit, and try again'); });
      await this.#copyIn(project);
    });
  }

  /** From now on, this remote is where the project comes from. What we already have is kept. */
  connect(project: string, remote: string): Promise<void> {
    return this.#inTurn(project, async () => {
      const branch = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(await git(['ls-remote', '--symref', '--', remote, 'HEAD']))?.[1];
      if (!branch) throw new Error('The project on GitHub is still empty');
      await this.#git(project, 'fetch', '--quiet', '--no-tags', remote, `+refs/heads/${branch}:refs/heads/${branch}`);
      await this.#git(project, 'remote', 'set-url', 'origin', remote);
      await this.#git(project, 'symbolic-ref', 'HEAD', `refs/heads/${branch}`);
      await this.open(project);
      // The branch can have another name there, even if its commits are the same.
      await this.#updateIn(project, branch, []);
    });
  }

  /** Whether the container still has the code. Its volume can be deleted in Docker. */
  async hasCode(project: string): Promise<boolean> {
    return (await this.#containers.run(project, ['test', '-e', '/workspace/repo/.git'])).code === 0;
  }

  /** Copies the code in again, with the last work of these tasks that we have ourselves. */
  putBack(project: string, tasks: string[]): Promise<void> {
    return this.#inTurn(project, async () => {
      await this.#copyIn(project);
      for (const task of tasks) {
        const ref = `refs/from-container/${checkName(task, 'task')}`;
        const isKept = await this.#git(project, 'rev-list', '-1', ref, `^${IN_CONTAINER}`).catch(() => '');
        if (isKept) await this.#putIn(project, [ref, `^${IN_CONTAINER}`], 'cd /workspace/repo; git fetch -q "$bundle" "+$1:refs/heads/$2"', [ref, pullRequestBranch(task)]);
      }
    });
  }

  /** Never touches a copy that is already there, because agents may have work in it. */
  async #copyIn(project: string): Promise<void> {
    const branch = this.defaultBranch(project);
    await this.#putIn(project, [`refs/heads/${branch}`], `
      if [ -e /workspace/repo/.git ]; then
        cd /workspace/repo
        git fetch -q "$bundle" "+refs/heads/$1:refs/remotes/github/$1"
        exit 0
      fi
      new=/workspace/repo.new
      rm -rf "$new"
      git clone -q -b "$1" "$bundle" "$new"
      git -C "$new" remote remove origin
      git -C "$new" config extensions.worktreeConfig true
      git -C "$new" update-ref "refs/remotes/github/$1" HEAD
      git -C "$new" checkout -q --detach
      mv -T "$new" /workspace/repo`, [branch]);
    await this.#git(project, 'update-ref', IN_CONTAINER, `refs/heads/${branch}`);
  }

  /** Call for every known project when the app starts. */
  async open(project: string): Promise<void> {
    this.#defaults.set(project, await this.#git(project, 'symbolic-ref', '--short', 'HEAD'));
  }

  /** Our clean copy. Safe to read from. */
  pathOf(project: string): string { return join(this.#folder, `${checkName(project, 'project')}.git`); }

  defaultBranch(project: string): string {
    const branch = this.#defaults.get(project);
    if (!branch) throw new Error(`The repository of ${project} is not open`);
    return branch;
  }

  /** The default-branch commit that new tasks start from. */
  defaultCommit(project: string): Promise<string> { return this.#git(project, 'rev-parse', IN_CONTAINER); }

  /** Where a task's work left the default branch, also after it was merged. */
  async mergeBase(project: string, commit: string): Promise<string> {
    const main = `refs/heads/${this.defaultBranch(project)}`;
    const merge = (await this.#git(project, 'rev-list', '--first-parent', '--ancestry-path', '--merges', '--reverse', `${commit}..${main}`)).split('\n')[0];
    return this.#git(project, 'merge-base', merge ? `${merge}^1` : main, commit);
  }

  /** Who last changed each file, by the name on the commit. */
  async authors(project: string, base: string, commit: string): Promise<Record<string, string>> {
    const log = await this.#git(project, 'log', '--format=%x01%an', '--name-only', '--no-renames', '-z', `${base}..${commit}`);
    const authors: Record<string, string> = {};
    for (const entry of log.split('\u0001').filter(Boolean)) {
      const [author, ...files] = entry.split(/[\0\n]+/).filter(Boolean);
      for (const file of files) authors[file] ??= author!;
    }
    return authors;
  }

  /** Brings in what is new on the default branch, for the next task and for PRs that conflict with it. */
  refresh(project: string): Promise<void> {
    return this.#inTurn(project, async () => {
      const branch = this.defaultBranch(project);
      const ref = `refs/heads/${branch}`;
      await this.#git(project, 'fetch', '--quiet', '--no-tags', 'origin', `+${ref}:${ref}`);
      if (await this.#git(project, 'rev-parse', ref) === await this.#git(project, 'rev-parse', IN_CONTAINER)) return;
      await this.#updateIn(project, branch, [`^${IN_CONTAINER}`]);
    });
  }

  /** Gives the container the newest default branch. */
  async #updateIn(project: string, branch: string, without: string[]): Promise<void> {
    const ref = `refs/heads/${branch}`;
    await this.#putIn(project, [ref, ...without], `
      cd /workspace/repo
      git fetch -q "$bundle" "+refs/heads/$1:refs/remotes/github/$1"
      # Files that were changed here stay as they are. Tasks don't start from them.
      git checkout -q --detach "refs/remotes/github/$1" 2>/dev/null || true`, [branch]);
    await this.#git(project, 'update-ref', IN_CONTAINER, ref);
  }

  /** The agent's own folder and branch. The main agent's is the branch of the PR. */
  async workingCopy(project: string, task: string, agent: string): Promise<string> {
    const branch = agent === 'main' ? pullRequestBranch(task) : `work/${checkName(task, 'task')}/${checkName(agent, 'agent')}`;
    const path = `/workspace/agents/${task}/${agent}`;
    return this.#inTurn(project, async () => {
      await this.#inContainer(project, `
        [ -e "$1/.git" ] && exit 0
        cd /workspace/repo
        if git show-ref -q --verify "refs/heads/$2"; then git worktree add -q "$1" "$2"
        else git worktree add -q -b "$2" "$1" "refs/remotes/github/$3"; fi
        git -C "$1" config --worktree user.name "$4 (agent)"
        git -C "$1" config --worktree user.email "$4@agents.invalid"`, [path, branch, this.defaultBranch(project), agent]);
      return path;
    });
  }

  /** Brings the task's branch out of the container, without sending it anywhere. */
  async takeOut(project: string, task: string): Promise<string | undefined> {
    const branch = pullRequestBranch(task);
    return this.#inTurn(project, () => this.#takeOut(project, task, branch));
  }

  /**
   * Adds the task's new commits to its branch on GitHub. This can only ever
   * touch `agents/...` branches, and never rewrites them.
   *
   * commit: push exactly this one, from an earlier takeOut. Agents may have added
   * more since, and those have not been checked.
   */
  async push(project: string, task: string, { commit: exact, allowed }: PushOptions = {}): Promise<PushResult> {
    const branch = pullRequestBranch(task);
    return this.#inTurn(project, async (): Promise<PushResult> => {
      if (exact && !/^[0-9a-f]{40}$/.test(exact)) throw new Error(`"${exact}" is not a commit`);
      const commit = exact ?? await this.#takeOut(project, task, branch);
      if (!commit) return { result: 'nothing' };
      const onGitHub = (await this.#git(project, 'ls-remote', 'origin', `refs/heads/${branch}`)).split('\t')[0];
      if (onGitHub && !(await this.#contains(project, commit, onGitHub))) return { result: 'moved' };

      const files = await this.#automationChanges(project, commit, onGitHub);
      if (files.length > 0 && allowed !== commit) return { result: 'needs-owner', commit, files };

      try {
        await this.#git(project, 'push', '--quiet', 'origin', `${commit}:refs/heads/${branch}`);
      } catch (error) {
        if (/\[(remote )?rejected\]|non-fast-forward|fetch first/.test(String(error))) return { result: 'moved' };
        throw error;
      }
      return { result: 'pushed', commit };
    });
  }

  /** Gives agents the commits that are on GitHub's side of the PR, as `github/agents/<task>`. */
  async bringIn(project: string, task: string): Promise<void> {
    const branch = pullRequestBranch(task);
    return this.#inTurn(project, async () => {
      const ref = `refs/github/${task}`;
      await this.#git(project, 'fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${branch}:${ref}`);
      await this.#putIn(project, [ref, `^${IN_CONTAINER}`],
        'cd /workspace/repo; git fetch -q "$bundle" "+$1:refs/remotes/github/$2"', [ref, branch]);
    });
  }

  /** Deletes a task's working copies, its branches here and in the container, and what its agents remember. GitHub is not touched. */
  async deleteTask(project: string, task: string): Promise<void> {
    const branch = pullRequestBranch(task);
    return this.#inTurn(project, async () => {
      await this.#inContainer(project, `
        for copy in "/workspace/agents/$1"/*; do
          rm -rf "$CLAUDE_CONFIG_DIR/projects/-workspace-agents-$1-$(basename "$copy")"
        done
        # Agents can use sudo, so some of these files may belong to root.
        sudo rm -rf "/workspace/agents/$1"
        [ -e /workspace/repo/.git ] || exit 0
        cd /workspace/repo
        # Whatever agents set up to run with Git must not keep this from working.
        git() { command git -c core.hooksPath=/dev/null "$@"; }
        git worktree prune
        git for-each-ref --format='%(refname)' "refs/heads/work/$1" "refs/heads/$2" "refs/remotes/github/$2" | while read -r ref; do git update-ref -d "$ref"; done`, [task, branch]);
      for (const ref of [`refs/from-container/${task}`, `refs/github/${task}`]) await this.#git(project, 'update-ref', '-d', ref);
    });
  }

  async #takeOut(project: string, task: string, branch: string): Promise<string | undefined> {
    const base = await this.#git(project, 'rev-parse', IN_CONTAINER);
    await this.#containers.ensure(project);
    const { code, output, stdout } = await this.#containers.run(project,
      ['git', '-C', '/workspace/repo', 'bundle', 'create', '--quiet', '-', `refs/heads/${branch}`, `^${base}`], { timeoutMs: LONG });
    if (code !== 0) {
      if (/empty bundle/i.test(output)) return undefined;
      throw new Error(`The work of ${task} could not be read: ${output.trim()}`);
    }
    // Git would follow other kinds of files, such as one that points to a folder on this Mac.
    if (!/^# v[23] git bundle\n/.test(stdout.subarray(0, 32).toString('latin1'))) throw new Error(`The work of ${task} could not be read: this is not a bundle of commits`);
    return withFile(async (file) => {
      await writeFile(file, stdout);
      const ref = `refs/from-container/${task}`;
      await this.#git(project, '-c', 'fetch.fsckObjects=true', 'fetch', '--quiet', '--no-tags', file, `+refs/heads/${branch}:${ref}`);
      return this.#git(project, 'rev-parse', ref);
    });
  }

  async #contains(project: string, commit: string, older: string): Promise<boolean> {
    // Fails when the older commit isn't in our copy at all, which also means "no".
    return this.#git(project, 'merge-base', '--is-ancestor', older, commit).then(() => true, () => false);
  }

  /** Files that make GitHub run commands, if they are not what the default branch already has. */
  async #automationChanges(project: string, commit: string, onGitHub: string | undefined): Promise<string[]> {
    const main = `refs/heads/${this.defaultBranch(project)}`;
    const since = onGitHub || await this.#git(project, 'merge-base', main, commit);
    const changed = await this.#git(project, 'diff', '--name-only', '--no-renames', '-z', since, commit, '--', '.github/workflows', '.github/actions');
    const version = (at: string, file: string) => this.#git(project, 'rev-parse', '--verify', '--quiet', `${at}:${file}`).catch(() => 'none');
    const files: string[] = [];
    for (const file of changed.split('\0').filter(Boolean)) {
      if (await version(commit, file) !== await version(main, file)) files.push(file);
    }
    return files;
  }

  /** Packs commits on the Mac and unpacks them in the container. The script finds them in $bundle. */
  #putIn(project: string, revisions: string[], script: string, args: string[]): Promise<void> {
    return withFile(async (file) => {
      await this.#git(project, 'bundle', 'create', '--quiet', file, ...revisions);
      await this.#inContainer(project, `
        bundle=$(mktemp); trap 'rm -f "$bundle"' EXIT
        cat > "$bundle"
        ${script}`, args, createReadStream(file));
    });
  }

  async #inContainer(project: string, script: string, args: string[], input?: ReturnType<typeof createReadStream>): Promise<void> {
    await this.#containers.ensure(project);
    const { code, output } = await this.#containers.run(project, ['bash', '-euc', script, 'repositories', ...args], { timeoutMs: LONG, ...(input && { input }) });
    if (code !== 0) throw new Error(`Git failed in the container: ${output.trim()}`);
  }

  #git(project: string, ...args: string[]): Promise<string> { return git(['-C', this.pathOf(project), ...args]); }

  /** One Git job at a time per project. */
  #inTurn<T>(project: string, work: () => Promise<T>): Promise<T> {
    const turn = (this.#turns.get(project) ?? Promise.resolve()).then(work, work);
    this.#turns.set(project, turn.catch(() => { /* The caller hears about it. */ }));
    return turn;
  }
}

/** The newest default-branch commit that the container has. */
const IN_CONTAINER = 'refs/in-container/default';

async function withFile<T>(work: (file: string) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), 'agents-platform-'));
  try { return await work(join(folder, 'bundle')); }
  finally { await rm(folder, { recursive: true, force: true }); }
}

/** Names end up in paths and branch names. */
function checkName(name: string, what: string): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error(`"${name}" is not a valid ${what} name`);
  return name;
}
