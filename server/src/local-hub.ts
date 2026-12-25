import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { git, GitError, gitList, gitOutput } from './git.ts';

/** Agents can't use what was installed on this Mac, and don't need what the Mac keeps for itself. */
const USELESS = ['.DS_Store', 'node_modules/', '.venv/', 'venv/', '__pycache__/'];
const SECRET = ['.env', '.env.*', '!.env.example', '!.env.sample', '!.env.template', '*.pem', '*.key', '*.p12', '*.pfx', 'id_rsa', 'id_ed25519'];
const looksSecret = (path: string) => /(^|\/)(\.env(\.(?!example$|sample$|template$)[^/]*)?|[^/]*\.(pem|key|p12|pfx)|id_rsa|id_ed25519)$/.test(path);
const APP = ['-c', 'user.name=Agents Platform', '-c', 'user.email=app@agents.invalid'];

export type PutResult = { result: 'done' } | { result: 'conflicts'; files: string[] };

/**
 * Takes GitHub's place for a project that isn't there. It keeps the owner's folder as
 * commits, which agents start from, and writes finished work back into the folder.
 *
 * In the folder it only changes files, and only in `put`, when the owner asks for it.
 * The folder's own Git, if there is any, is only read.
 */
export class LocalHub {
  readonly #folder: string;
  readonly #maxBytes: number;
  readonly #turns = new Map<string, Promise<unknown>>();
  constructor({ folder, maxBytes = 1_000_000_000 }: { folder: string; maxBytes?: number }) { this.#folder = folder; this.#maxBytes = maxBytes; }

  /** What the app's own copy uses as its "origin". */
  remoteOf(project: string): string {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(project)) throw new Error(`"${project}" is not a valid project name`);
    return join(this.#folder, `${project}-folder.git`);
  }

  /** Makes a new version if the folder has changed. The notes are for the owner. */
  take(project: string, path: string): Promise<{ notes: string[] }> { return this.#inTurn(project, () => this.#take(project, path)); }

  /** Writes a task's work into the folder. If anything is in the way, nothing is written at all. */
  put(project: string, path: string, task: string, commit: string, title: string): Promise<PutResult> {
    return this.#inTurn(project, async () => {
      const hub = this.remoteOf(project);
      if (await git(['-C', hub, 'rev-parse', '--verify', `refs/heads/agents/${task}`]) !== commit) throw new Error('There are newer commits. Look at them first');
      if (await this.#contains(hub, commit)) return { result: 'done' };
      await this.#take(project, path);
      const merged = await this.#merge(hub, commit);
      if ('files' in merged) return { result: 'conflicts', files: merged.files };

      const patch = await gitOutput(['-C', hub, 'diff', '--binary', '--full-index', '--no-renames', '--no-ext-diff', '--no-textconv', 'main', merged.tree]);
      if (patch.length > 0) {
        await git(['--git-dir', hub, '--work-tree', path, 'apply', '--whitespace=nowarn', '-'], { cwd: path, input: patch }).catch((error: GitError) => {
          const inTheWay = [...error.stderr.matchAll(/^error: (.+): already exists in working directory$/gm)].map((match) => match[1]!);
          throw new Error(inTheWay.length > 0 ? `Nothing was changed, because these files are already in your folder and agents never saw them: ${some(inTheWay)}. Move them away, or ask main to leave them out`
            : `Nothing was changed: ${error.stderr.trim() || error.message}`);
        });
      }
      const version = await git([...APP, '-C', hub, 'commit-tree', merged.tree, '-p', 'main', '-p', commit, '-m', `Merge "${title}"`]);
      await git(['-C', hub, 'update-ref', 'refs/heads/main', version]);
      return { result: 'done' };
    });
  }

  /** Deletes a task's branch. Work that is not in the folder yet is gone then. */
  forget(project: string, task: string): Promise<void> {
    return this.#inTurn(project, async () => { await git(['-C', this.remoteOf(project), 'update-ref', '-d', `refs/heads/agents/${task}`]); });
  }

  async stateOf(project: string, commit: string): Promise<'open' | 'merged'> { return await this.#contains(this.remoteOf(project), commit) ? 'merged' : 'open'; }

  /** Whether the work and the folder, as last taken, changed the same places. */
  async conflicts(project: string, commit: string): Promise<boolean> { return 'files' in await this.#merge(this.remoteOf(project), commit); }

  async #take(project: string, path: string): Promise<{ notes: string[] }> {
    const hub = this.remoteOf(project);
    if (!existsSync(join(hub, 'HEAD'))) await git(['init', '--quiet', '--bare', '--initial-branch=main', '--template=', hub]);
    // The folder's own Git has settings and an index that belong to the owner. This uses ours, with the folder's files.
    const here = ['--git-dir', hub, '--work-tree', path, '-c', 'core.autocrlf=false', '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false'];
    const inFolder = { cwd: path };
    const isGit = existsSync(join(path, '.git'));
    const owner = ['-C', path, '-c', 'core.fsmonitor=false'];

    const ownExcludes = isGit ? await git([...owner, 'rev-parse', '--path-format=absolute', '--git-path', 'info/exclude']).then((file) => readFile(file, 'utf8')).catch(() => '') : '';
    await mkdir(join(hub, 'info'), { recursive: true });
    await writeFile(join(hub, 'info/exclude'), [...USELESS, ...SECRET, ownExcludes].join('\n'));

    const added = await gitList([...here, 'ls-files', '-z', '--others', '--exclude-standard'], inFolder);
    // Git shows a project inside the folder as one entry, and could only save a pointer to it.
    const inner = added.filter((file) => file.endsWith('/')).map((file) => file.slice(0, -1));
    await this.#checkSize(path, added.filter((file) => !file.endsWith('/')));
    await git([...here, 'add', '--all', '--', '.', ...inner.map((file) => `:(exclude,literal)${file}`)], inFolder);

    // What the owner put in Git belongs to the project, even if it looks like something to leave out.
    const tracked = new Set(isGit ? (await gitList([...owner, 'ls-files', '-z'])).filter((file) => !inner.some((folder) => file === folder || file.startsWith(`${folder}/`))) : []);
    const taken = new Set(await gitList([...here, 'ls-files', '-z'], inFolder));
    const missing = [...tracked].filter((file) => !taken.has(file) && existsSync(join(path, file)));
    const listed = (files: string[]) => ({ cwd: path, input: files.join('\0') });
    const fromList = ['--pathspec-from-file=-', '--pathspec-file-nul'];
    if (missing.length > 0) await git(['--literal-pathspecs', ...here, 'add', '--force', ...fromList], listed(missing));
    const ignoredNow = (await gitList([...here, 'ls-files', '-z', '--cached', '--ignored', '--exclude-standard'], inFolder)).filter((file) => !tracked.has(file));
    if (ignoredNow.length > 0) await git(['--literal-pathspecs', ...here, 'rm', '--quiet', '--cached', ...fromList], listed(ignoredNow));

    const tree = await git([...here, 'write-tree'], inFolder);
    await this.#save(hub, tree, isGit ? path : undefined);

    const leftOut = await gitList([...here, 'ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'], inFolder);
    const secret = leftOut.filter(looksSecret).sort();
    return { notes: [
      ...(secret.length > 0 ? [`These files look like secrets, so agents don't get them: ${some(secret)}. You can give agents test values below`] : []),
      ...(inner.length > 0 ? [`These folders are Git projects of their own, so agents don't get them: ${some(inner.sort())}. Open one by running "agents" in it`] : []),
    ] };
  }

  /** Adds a version with these files, connected to the owner's own commits if there are any. */
  async #save(hub: string, tree: string, repository: string | undefined): Promise<void> {
    const commitAt = (name: string) => git(['-C', hub, 'rev-parse', '--verify', '--quiet', `${name}^{commit}`]).catch(() => undefined);
    // Fails if the owner has no commits yet.
    if (repository) await git(['-C', hub, 'fetch', '--quiet', '--no-tags', repository, '+HEAD:refs/owner/head']).catch(() => {});
    const [last, own] = await Promise.all([commitAt('refs/heads/main'), commitAt('refs/owner/head')]);
    const has = (commit: string) => git(['-C', hub, 'rev-parse', `${commit}^{tree}`]).then((its) => its === tree);
    const isNew = own !== undefined && (last === undefined || !await this.#contains(hub, own));
    if (last && !isNew && await has(last)) return;
    const next = !last && own && await has(own) ? own
      : await git([...APP, '-C', hub, 'commit-tree', tree, ...[last, ...(isNew ? [own] : [])].flatMap((parent) => (parent ? ['-p', parent] : [])), '-m', 'The files in the folder']);
    await git(['-C', hub, 'update-ref', 'refs/heads/main', next]);
  }

  async #checkSize(path: string, files: string[]): Promise<void> {
    const sizes = new Map<string, number>();
    let total = 0;
    for (const file of files) {
      const size = await lstat(join(path, file)).then((at) => at.size, () => 0);
      total += size;
      sizes.set(file, size);
    }
    if (total <= this.#maxBytes) return;
    const biggest = [...sizes].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([file]) => file);
    throw new Error(`This folder is too big to copy for the agents (${(total / 1e9).toFixed(1)} GB in ${files.length.toLocaleString('en-US')} files). The biggest are ${biggest.join(', ')}. List what agents don't need in a .gitignore file, and try again`);
  }

  async #merge(hub: string, commit: string): Promise<{ tree: string } | { files: string[] }> {
    try { return { tree: (await gitList(['-C', hub, 'merge-tree', '--write-tree', '--no-messages', '--name-only', '-z', 'main', commit]))[0]! }; }
    catch (error) {
      if (!(error instanceof GitError) || error.code !== 1) throw error;
      return { files: error.stdout.toString('utf8').split('\0').filter(Boolean).slice(1) };
    }
  }

  #contains(hub: string, commit: string): Promise<boolean> { return git(['-C', hub, 'merge-base', '--is-ancestor', commit, 'refs/heads/main']).then(() => true, () => false); }

  /** One job at a time per project. */
  #inTurn<T>(project: string, work: () => Promise<T>): Promise<T> {
    const turn = (this.#turns.get(project) ?? Promise.resolve()).then(work, work);
    this.#turns.set(project, turn.catch(() => { /* The caller hears about it. */ }));
    return turn;
  }
}

const some = (files: string[]) => (files.length > 5 ? `${files.slice(0, 5).join(', ')}, and ${files.length - 5} more` : files.join(', '));
