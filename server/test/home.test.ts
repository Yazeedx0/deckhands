import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { migrations, openDatabase, type Database } from '../src/database.ts';
import { bringOver, claim, homeOf, portFor, projectRoot } from '../src/home.ts';

let dir: string;
beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'home-'))); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
const makeFolder = (...parts: string[]) => { const path = join(dir, ...parts); mkdirSync(path, { recursive: true }); return path; };

test('the project is the whole Git project, from any folder inside it', async () => {
  const shop = makeFolder('Shop');
  execFileSync('git', ['init', '-q', shop]);
  makeFolder('Shop', 'src', 'deep');
  for (const from of [shop, join(shop, 'src/deep')]) expect(await projectRoot(from)).toBe(shop);
  // A Mac finds the folder by either name, and it must stay one project.
  if (existsSync(join(dir, 'shop'))) expect(await projectRoot(join(dir, 'shop'))).toBe(shop);
  await expect(projectRoot(join(dir, 'missing'))).rejects.toThrow('There is no folder');
});

test('a folder without Git is a project of its own, but not the home folder or anything around it', async () => {
  const notes = makeFolder('notes');
  expect(await projectRoot(notes)).toBe(notes);
  await expect(projectRoot(join(dir, 'notes'), notes)).rejects.toThrow('too much for one project');
  await expect(projectRoot(dir, notes)).rejects.toThrow('too much for one project');
  expect(await projectRoot(makeFolder('notes', 'shop'), notes)).toBe(join(notes, 'shop'));
});

test('projects with the same name don’t share a home', () => {
  const [one, two] = [homeOf(dir, '/a/shop'), homeOf(dir, '/b/shop')];
  expect(one).not.toBe(two);
  expect(homeOf(dir, '/a/shop')).toBe(one);
  expect(one).toMatch(/\/projects\/shop-[0-9a-f]{8}$/);
});

test('each project keeps its own port, so a bookmark never shows another project', () => {
  const [a, b, c] = ['a', 'b', 'c'].map((name) => makeFolder('projects', name)) as [string, string, string];
  expect(portFor(dir, a, 4747)).toBe(4747);
  writeFileSync(join(a, 'port'), '4747');
  expect(portFor(dir, b, 4747)).toBe(4748);
  writeFileSync(join(b, 'port'), '4748');
  expect([portFor(dir, a, 4747), portFor(dir, b, 4747), portFor(dir, c, 4747)]).toEqual([4747, 4748, 4749]);
});

test('a project is open only once: others learn where, or take over when it closes', async () => {
  const home = makeFolder('projects', 'shop');
  const first = await claim(home);
  if (!first || !('release' in first)) throw new Error('The first one gets it');
  expect(await claim(home, 50)).toBeUndefined();
  first.isOpenAt(4750);
  expect(await claim(home, 50)).toEqual({ port: 4750 });
  setTimeout(() => first.release(), 100);
  first.isClosing();
  const next = await claim(home, 5_000);
  expect(next && 'release' in next).toBe(true);
  if (next && 'release' in next) next.release();
});

/** What the older app kept: all projects in one database. */
function fillOld(db: Database): void {
  const at = '2026-12-25T00:00:00.000Z';
  for (const [p, path] of [['shop-1', join(dir, 'shop')], ['blog-2', join(dir, 'blog')]] as const) {
    const t = `${p}-task`;
    db.exec(`
      INSERT INTO projects (id, name, path, remote, repository, state, created_at) VALUES ('${p}', '${p}', '${path}', 'r', 'yaz/${p}', 'ready', '${at}');
      INSERT INTO agents (id, project, task, name, job, session_id, tokens_read, created_at) VALUES ('${p}/main', '${p}', NULL, 'main', 'leads', 'session-${p}', 700, '${at}'), ('${t}/qa', '${p}', '${t}', 'qa', 'tests', NULL, 0, '${at}');
      INSERT INTO tasks (id, project, title, state, created_at) VALUES ('${t}', '${p}', 'T', 'working', '${at}');
      INSERT INTO prompts VALUES ('${t}/qa', 1, 'main', '{}', '${at}');
      INSERT INTO agent_requests VALUES ('${t}', 'x', '{}', '{}', NULL);
      INSERT INTO messages (id, chat, sender, recipient, text, created_at) VALUES ('${p}-a', '${p}', 'owner', '${p}/main', 'in the project', '${at}'), ('${p}-b', '${t}', 'owner', '${t}/qa', 'in the task', '${at}');
      INSERT INTO blockers VALUES ('${t}', '${t}/qa', '${p}/main', 'why', '${at}', NULL), ('${p}', '${p}/main', 'owner', 'why', '${at}', NULL);
      INSERT INTO activity (agent, step, kind, title, input, started_at) VALUES ('${t}/qa', '1', 'test', 'x', '', '${at}');
      INSERT INTO attention VALUES ('checks-failing', '${t}', '{}', '${at}', NULL);
      INSERT INTO deliveries (task) VALUES ('${t}');
      INSERT INTO check_runs (task, commit_id, results, at) VALUES ('${t}', 'c', '[]', '${at}');
      INSERT INTO reviews (task, agent, commit_id, agreed, notes, at) VALUES ('${t}', '${t}/qa', 'c', 1, '', '${at}');
      INSERT INTO pull_requests (task, number, url, description, commit_id, with_failures, opened_at) VALUES ('${t}', 1, 'u', '{}', 'c', 0, '${at}');
      INSERT INTO handled_on_github VALUES ('${t}', 'comment');
      INSERT INTO events (kind, data, at) VALUES ('message', '{"about":"${p}"}', '${at}');`);
  }
}
const countAll = (db: Database) => Object.fromEntries((db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as { name: string }[])
  .map(({ name }) => [name, Number(db.prepare(`SELECT count(*) AS n FROM ${name}`).get()!.n)]));

test('a project from the older app brings everything of its own, and nothing of the others', () => {
  const [oldPath, home] = [join(dir, 'app.sqlite'), makeFolder('projects', 'shop')];
  makeFolder('shop'); makeFolder('blog');
  const old = openDatabase(oldPath);
  fillOld(old);
  old.exec(`INSERT INTO claude_info VALUES ('models', '[]', 'x'), ('limits', '{}', 'x'), ('context shop-1/main', '[]', 'x'), ('context blog-2/main', '[]', 'x')`);
  const before = countAll(old);
  old.close();

  expect(bringOver(oldPath, join(home, 'app.sqlite'), join(dir, 'shop'))).toBe(true);
  const db = openDatabase(join(home, 'app.sqlite'));
  expect(countAll(db)).toEqual({ ...Object.fromEntries(Object.entries(before).map(([name, n]) => [name, n / 2])), claude_info: 3, events: 0 });
  // Nothing in it may still speak of the other project.
  for (const name of Object.keys(before)) expect([name, JSON.stringify(db.prepare(`SELECT * FROM ${name}`).all())]).toEqual([name, expect.not.stringContaining('blog')]);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  expect(db.prepare(`SELECT session_id, tokens_read FROM agents WHERE name = 'main'`).get()).toEqual({ session_id: 'session-shop-1', tokens_read: 700 });
  db.close();
  const after = openDatabase(oldPath);
  expect(countAll(after)).toEqual(before);
  after.close();
});

test('a database from before the last updates can be brought over too', () => {
  const [oldPath, target] = [join(dir, 'app.sqlite'), join(makeFolder('projects', 'shop'), 'app.sqlite')];
  makeFolder('shop'); makeFolder('blog');
  const old = new DatabaseSync(oldPath);
  old.exec('PRAGMA journal_mode = WAL');
  for (const migration of migrations.slice(0, 9)) old.exec(migration);
  old.exec('PRAGMA user_version = 9');
  fillOld(old);
  old.close();
  expect(bringOver(oldPath, target, join(dir, 'shop'))).toBe(true);
  const db = openDatabase(target);
  expect(db.prepare('SELECT id FROM projects').all()).toEqual([{ id: 'shop-1' }]);
  db.close();
});

test('nothing is brought over for a project the older app didn’t have, or while that app still runs', () => {
  const [oldPath, target] = [join(dir, 'app.sqlite'), join(makeFolder('projects', 'x'), 'app.sqlite')];
  expect(bringOver(oldPath, target, join(dir, 'shop'))).toBe(false);
  expect(existsSync(oldPath)).toBe(false);
  makeFolder('shop'); makeFolder('blog');
  const running = openDatabase(oldPath);
  fillOld(running);
  expect(() => bringOver(oldPath, target, join(dir, 'shop'))).toThrow('older version of the app');
  running.close();
  expect(bringOver(oldPath, target, makeFolder('new'))).toBe(false);
  expect(existsSync(target)).toBe(false);
});
