import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { transaction, type Database } from './database.ts';
import type { EventLog } from './events.ts';
import { repositoryFrom } from './github.ts';

export type Project = {
  id: string; name: string; path: string; /** Both are empty for a project that is not on GitHub. */ remote: string; repository: string;
  setup: string[]; checks: string[]; /** What the owner should know. */ notes: string[]; state: 'preparing' | 'ready' | 'failed'; problem: string | null;
};

export const isLocal = (project: Pick<Project, 'repository'>) => project.repository === '';

const columns = 'id, name, path, remote, repository, setup, checks, notes, state, problem';
const toProject = (row: Record<string, unknown>) =>
  ({ ...row, setup: JSON.parse(row.setup as string), checks: JSON.parse(row.checks as string), notes: JSON.parse(row.notes as string) }) as Project;

export class ProjectStore {
  readonly #db: Database;
  readonly #events: EventLog;
  constructor(db: Database, events: EventLog) { this.#db = db; this.#events = events; }

  create({ id, name, path, remote, repository }: Pick<Project, 'id' | 'name' | 'path' | 'remote' | 'repository'>): Project {
    return this.#change(id, () => this.#db.prepare('INSERT INTO projects (id, name, path, remote, repository, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, name, path, remote, repository, new Date().toISOString()));
  }

  get(id: string): Project {
    const row = this.#db.prepare(`SELECT ${columns} FROM projects WHERE id = ?`).get(id);
    if (!row) throw new Error(`There is no project ${id}`);
    return toProject(row);
  }

  all(): Project[] { return this.#db.prepare(`SELECT ${columns} FROM projects ORDER BY rowid`).all().map(toProject); }

  setState(id: string, state: Project['state'], problem: string | null = null): Project {
    return this.#change(id, () => this.#db.prepare('UPDATE projects SET state = ?, problem = ? WHERE id = ?').run(state, problem, id));
  }

  /** The owner put the project on GitHub. */
  moveToGitHub(id: string, remote: string, repository: string): Project {
    return this.#change(id, () => this.#db.prepare('UPDATE projects SET remote = ?, repository = ? WHERE id = ?').run(remote, repository, id));
  }

  /** A note that starts like an older one, up to the colon, takes its place. */
  addNotes(id: string, notes: string[]): Project {
    const now = this.get(id);
    const startOf = (note: string) => note.split(':')[0];
    const all = [...now.notes.filter((old) => !notes.some((note) => startOf(note) === startOf(old))), ...new Set(notes)];
    if (notes.every((note) => now.notes.includes(note))) return now;
    return this.#change(id, () => this.#db.prepare('UPDATE projects SET notes = ? WHERE id = ?').run(JSON.stringify(all), id));
  }

  setCommands(id: string, { setup, checks }: { setup: string[]; checks: string[] }): Project {
    return this.#change(id, () => this.#db.prepare('UPDATE projects SET setup = ?, checks = ? WHERE id = ?').run(JSON.stringify(setup), JSON.stringify(checks), id));
  }

  #change(id: string, save: () => unknown): Project {
    return transaction(this.#db, () => {
      save();
      const project = this.get(id);
      this.#events.publish('project', project);
      return project;
    });
  }
}

const execute = promisify(execFile);

/** Looks at the owner's own folder, without changing it. Without a project on GitHub, the remote is empty. */
export async function inspectFolder(path: string): Promise<{ remote: string; notes: string[] }> {
  const git = async (...args: string[]) => (await execute('git', ['-C', path, ...args], { timeout: 30_000 })).stdout.trim();
  const remote = await git('remote', 'get-url', 'origin').then((url) => { repositoryFrom(url); return url; }).catch(() => '');
  if (!remote) return { remote, notes: [] };
  const [changes, commits] = await Promise.all([git('status', '--porcelain'), git('log', '--branches', '--not', '--remotes', '--oneline')]);
  const count = (text: string) => text.split('\n').filter(Boolean).length;
  const notes: string[] = [];
  if (changes) notes.push(`${count(changes)} changed file(s) are not committed, so agents won't have those changes`);
  if (commits) notes.push(`${count(commits)} commit(s) are not on GitHub yet, so agents won't have them`);
  return { remote, notes };
}
