import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { openDatabase, transaction } from './database.ts';

const execute = promisify(execFile);

/** The Git project that this folder belongs to, or else the folder itself, always written the same way. */
export async function projectRoot(folder: string, home = homedir()): Promise<string> {
  if (!existsSync(folder)) throw new Error(`There is no folder ${folder}`);
  // Agents get a copy of the project, and that must never be everything the owner has.
  const holdsHome = (path: string) => `${realpathSync.native(home)}/`.startsWith(path === '/' ? path : `${path}/`);
  const here = realpathSync.native(folder);
  if (holdsHome(here)) throw new Error(`${folder} is too much for one project`);
  const whole = await execute('git', ['-C', here, 'rev-parse', '--show-toplevel']).then(({ stdout }) => realpathSync.native(stdout.trim()), () => here);
  return holdsHome(whole) ? here : whole;
}

/** Where the app keeps what belongs to one project: its chats, its port, and whether it is open. */
export function homeOf(appFolder: string, project: string): string {
  const name = basename(project).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
  return join(appFolder, 'projects', `${name}-${createHash('sha256').update(project).digest('hex').slice(0, 8)}`);
}

const readPort = (path: string): number | undefined => {
  try { return Number(readFileSync(path, 'utf8')) || undefined; } catch { return undefined; }
};

/** The project's own port, or the first one from here on that no other project has. */
export function portFor(appFolder: string, home: string, first: number): number {
  const own = readPort(join(home, 'port'));
  if (own) return own;
  const projects = join(appFolder, 'projects');
  const taken = new Set((existsSync(projects) ? readdirSync(projects) : []).map((name) => readPort(join(projects, name, 'port'))));
  let port = first;
  while (taken.has(port)) port++;
  return port;
}

export type Claim = { isOpenAt: (port: number) => void; isClosing: () => void; release: () => void };

/**
 * Makes sure that a project is open only once, because two apps would both command its agents.
 * If it is already open, this says where. While it opens or closes, this waits, and gives up after a while.
 */
export async function claim(home: string, waitMs = 20_000): Promise<Claim | { port: number } | undefined> {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const openAt = join(home, 'open');
  for (const stop = Date.now() + waitMs; ;) {
    // The system lets go of this lock however the app ends, also after a crash.
    const lock = new DatabaseSync(join(home, 'lock.sqlite'), { timeout: 0 });
    try {
      lock.exec('BEGIN EXCLUSIVE');
      const isClosing = () => rmSync(openAt, { force: true });
      isClosing(); // It is still there after a crash.
      return {
        isOpenAt: (port) => { writeFileSync(join(home, 'port'), String(port)); writeFileSync(openAt, String(port)); },
        isClosing, release: () => { isClosing(); lock.close(); },
      };
    } catch (error) {
      lock.close();
      if ((error as { errcode?: number }).errcode !== 5) throw error; // 5: someone else has the lock.
    }
    const port = readPort(openAt);
    if (port) return { port };
    if (Date.now() > stop) return undefined;
    await new Promise((resolve) => { setTimeout(resolve, 100); });
  }
}

/** What belongs to other projects, children first. */
const OTHERS = [
  ...['agent_requests', 'deliveries', 'check_runs', 'reviews', 'pull_requests', 'handled_on_github'].map((table) => `DELETE FROM ${table} WHERE task NOT IN (SELECT id FROM tasks WHERE project = ?1)`),
  'DELETE FROM prompts WHERE agent NOT IN (SELECT id FROM agents WHERE project = ?1)',
  'DELETE FROM activity WHERE agent NOT IN (SELECT id FROM agents WHERE project = ?1)',
  "DELETE FROM claude_info WHERE instr(about, ' ') > 0 AND substr(about, instr(about, ' ') + 1) NOT IN (SELECT id FROM agents WHERE project = ?1)",
  ...[['messages', 'chat'], ['blockers', 'task'], ['attention', 'about']].map(([table, chat]) => `DELETE FROM ${table} WHERE ${chat} <> ?1 AND ${chat} NOT IN (SELECT id FROM tasks WHERE project = ?1)`),
  'DELETE FROM agents WHERE project <> ?1',
  'DELETE FROM tasks WHERE project <> ?1',
  'DELETE FROM projects WHERE id <> ?1',
];

/**
 * An older version kept all projects in one database. This copies one of them into its own,
 * and leaves the old one as it is. Says whether there was something to bring over.
 */
export function bringOver(oldPath: string, path: string, project: string): boolean {
  if (!existsSync(oldPath)) return false;
  const old = new DatabaseSync(oldPath, { timeout: 0 });
  const unfinished = `${path}.unfinished`;
  try {
    const samePlace = (saved: string) => { try { return realpathSync.native(saved) === project; } catch { return saved === project; } };
    const hasProjects = old.prepare(`SELECT 1 FROM sqlite_master WHERE name = 'projects'`).get();
    const found = hasProjects && (old.prepare('SELECT id, path FROM projects ORDER BY rowid').all() as { id: string; path: string }[]).findLast((p) => samePlace(p.path));
    if (!found) return false;
    // This only works if nobody else has it open. Its content stays the same.
    try { old.exec('PRAGMA journal_mode = DELETE'); }
    catch { throw new Error('An older version of the app is still running, with all projects in it. Close it with Ctrl+C in its terminal, and try again'); }
    rmSync(unfinished, { force: true });
    old.prepare('VACUUM INTO ?').run(unfinished);
    const db = openDatabase(unfinished);
    transaction(db, () => {
      for (const others of OTHERS) db.prepare(others).run(found.id);
      // They are about all projects, and only matter to screens that were open.
      db.exec('DELETE FROM events');
    });
    db.exec('VACUUM');
    db.close();
    renameSync(unfinished, path);
    return true;
  } finally { old.close(); }
}

/** The page, built again only if its source changed. */
export async function ensureScreen(root: string): Promise<string> {
  const web = join(root, 'web');
  const page = join(web, 'dist/index.html');
  const changed = (path: string): number => {
    const at = statSync(path);
    return at.isDirectory() ? Math.max(at.mtimeMs, ...readdirSync(path).map((name) => changed(join(path, name)))) : at.mtimeMs;
  };
  const newest = Math.max(...['src', 'public', 'index.html', 'vite.config.ts', 'package.json'].map((name) => changed(join(web, name))));
  if (!existsSync(page) || statSync(page).mtimeMs < newest) {
    await execute(process.execPath, [join(web, 'node_modules/vite/bin/vite.js'), 'build'], { cwd: web })
      .catch((error: { stderr?: string; message: string }) => { throw new Error(`The page could not be built. Run "pnpm install" in ${root} and try again.\n${error.stderr || error.message}`); });
  }
  return dirname(page);
}
