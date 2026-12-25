// Real Git and real folders, because this reads and writes the owner's own files.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { LocalHub } from '../src/local-hub.ts';

let dir: string;
let shop: string;
let hub: LocalHub;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Owner', '-c', 'user.email=owner@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const write = (path: string, text: string | Buffer) => { mkdirSync(dirname(join(shop, path)), { recursive: true }); writeFileSync(join(shop, path), text); };
const read = (path: string) => readFileSync(join(shop, path), 'utf8');
const take = () => hub.take('shop-1', shop);
const inHub = (...args: string[]) => git(hub.remoteOf('shop-1'), ...args);
const filesInHub = (at = 'main') => inHub('ls-tree', '-r', '--name-only', at).split('\n').filter(Boolean);
const commitsInHub = () => Number(inHub('rev-list', '--count', '--first-parent', 'main'));

/** An agent's branch, made the way it arrives: pushed from a copy of what the hub has. */
let copies = 0;
const work = (change: (copy: string) => void, task = 'csv') => {
  const copy = join(dir, `copy-${copies++}`);
  git(dir, 'clone', '-q', hub.remoteOf('shop-1'), copy);
  change(copy);
  git(copy, 'add', '-A', '-f'); git(copy, 'commit', '-qm', 'work'); git(copy, 'push', '-q', 'origin', `HEAD:refs/heads/agents/${task}`);
  return git(copy, 'rev-parse', 'HEAD');
};
const put = (commit: string, task = 'csv') => hub.put('shop-1', shop, task, commit, 'Add an export');

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'local-hub-')));
  shop = join(dir, 'shop');
  mkdirSync(shop);
  hub = new LocalHub({ folder: join(dir, 'app') });
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

test('a folder without Git is taken as it is, and stays as it is', async () => {
  write('src/export.ts', 'export {}\n');
  write('readme.md', 'A shop\n');
  await take();
  expect(filesInHub()).toEqual(['readme.md', 'src/export.ts']);
  expect(readdirSync(shop).sort()).toEqual(['readme.md', 'src']);
});

test('an empty folder works too, so a project can start from nothing', async () => {
  await take();
  expect([commitsInHub(), filesInHub()]).toEqual([1, []]);
  expect(await put(work((copy) => writeFileSync(join(copy, 'first.txt'), 'hello\n')))).toEqual({ result: 'done' });
  expect(read('first.txt')).toBe('hello\n');
});

test('a Git project without commits is taken with its files, but without what it ignores', async () => {
  git(shop, 'init', '-q', '-b', 'main');
  write('.gitignore', 'data/\n');
  write('app.py', 'print()\n');
  write('data/big.csv', '1\n');
  await take();
  expect(filesInHub()).toEqual(['.gitignore', 'app.py']);
  expect(git(shop, 'status', '--porcelain')).toBe('?? .gitignore\n?? app.py');
});

test('commits come along with their history, together with changes that are not committed', async () => {
  git(shop, 'init', '-q', '-b', 'trunk');
  write('a.txt', 'one\n');
  git(shop, 'add', '-A'); git(shop, 'commit', '-qm', 'First step');
  await take();
  // Nothing to add to the owner's own commit.
  expect(inHub('rev-parse', 'main')).toBe(git(shop, 'rev-parse', 'HEAD'));

  write('a.txt', 'two\n');
  write('b.txt', 'staged\n');
  git(shop, 'add', 'b.txt');
  const before = [git(shop, 'status', '--porcelain'), git(shop, 'rev-parse', 'HEAD'), git(shop, 'for-each-ref')];
  const index = statSync(join(shop, '.git/index')).mtimeMs;
  await take();
  expect(statSync(join(shop, '.git/index')).mtimeMs).toBe(index);
  expect([inHub('show', 'main:a.txt'), inHub('show', 'main:b.txt')]).toEqual(['two', 'staged']);
  expect(inHub('log', '--format=%s', 'main')).toContain('First step');
  expect([git(shop, 'status', '--porcelain'), git(shop, 'rev-parse', 'HEAD'), git(shop, 'for-each-ref')]).toEqual(before);

  // Committing the same files changes nothing for agents, but the history stays connected.
  git(shop, 'commit', '-qam', 'Second step');
  await take();
  expect(inHub('log', '--format=%s', 'main')).toContain('Second step');
  expect(inHub('diff', '--name-only', 'main^1', 'main')).toBe('');
});

test('only real changes make a new version, and what is deleted or ignored later is gone', async () => {
  write('keep.txt', 'a\n'); write('old.txt', 'b\n'); write('notes.txt', 'c\n');
  await take();
  await take();
  expect(commitsInHub()).toBe(1);
  rmSync(join(shop, 'old.txt'));
  write('.gitignore', 'notes.txt\n');
  await take();
  expect([commitsInHub(), filesInHub()]).toEqual([2, ['.gitignore', 'keep.txt']]);
});

test('secrets and installed packages stay out, and the owner hears which secrets', async () => {
  write('app.py', '1\n');
  for (const path of ['backend/.env', '.env.local', 'fireworks.key', 'node_modules/x/index.js', 'node_modules/x/test.pem', '.venv/lib/cacert.pem', '.DS_Store']) write(path, 'secret\n');
  write('.env.example', 'KEY=\n');
  const { notes } = await take();
  expect(filesInHub()).toEqual(['.env.example', 'app.py']);
  expect(notes).toEqual(['These files look like secrets, so agents don\'t get them: .env.local, backend/.env, fireworks.key. You can give agents test values below']);
});

test('files that the owner put in Git are never left out', async () => {
  git(shop, 'init', '-q');
  write('.gitignore', 'build/\n');
  write('build/logo.svg', '<svg/>\n'); write('.env.test', 'A=1\n');
  git(shop, 'add', '-Af'); git(shop, 'commit', '-qm', 'first');
  const { notes } = await take();
  expect(filesInHub()).toEqual(['.env.test', '.gitignore', 'build/logo.svg']);
  expect(notes).toEqual([]);
});

test('Git projects inside the folder are left out, and the owner hears which', async () => {
  write('app.py', '1\n');
  for (const name of ['landing', 'empty']) { write(`${name}/index.html`, 'x\n'); git(join(shop, name), 'init', '-q'); }
  git(join(shop, 'landing'), 'add', '-A'); git(join(shop, 'landing'), 'commit', '-qm', 'first');
  const { notes } = await take();
  expect(filesInHub()).toEqual(['app.py']);
  expect(notes).toEqual(['These folders are Git projects of their own, so agents don\'t get them: empty, landing. Open one by running "agents" in it']);
});

test('a folder that is far too big is refused before anything is copied', async () => {
  hub = new LocalHub({ folder: join(dir, 'app'), maxBytes: 1_000 });
  write('video.mp4', Buffer.alloc(2_000));
  write('a.txt', 'a\n');
  await expect(take()).rejects.toThrow(/too big.*video\.mp4.*\.gitignore/s);
  write('.gitignore', '*.mp4\n');
  await take();
  expect(filesInHub()).toEqual(['.gitignore', 'a.txt']);
});

test('finished work is written into the folder, and nothing else about it changes', async () => {
  git(shop, 'init', '-q', '-b', 'main');
  write('a.txt', 'one\ntwo\n'); write('old.txt', 'x\n'); write('logo.png', Buffer.from([0, 1, 2, 255]));
  git(shop, 'add', '-A'); git(shop, 'commit', '-qm', 'first');
  await take();
  const head = git(shop, 'rev-parse', 'HEAD');
  const commit = work((copy) => {
    writeFileSync(join(copy, 'a.txt'), 'one\ntwo\nthree\n');
    rmSync(join(copy, 'old.txt'));
    writeFileSync(join(copy, 'logo.png'), Buffer.from([0, 9, 9, 255]));
    mkdirSync(join(copy, 'bin')); writeFileSync(join(copy, 'bin/run'), '#!/bin/sh\n'); chmodSync(join(copy, 'bin/run'), 0o755);
  });
  expect(await hub.stateOf('shop-1', commit)).toBe('open');
  expect(await put(commit)).toEqual({ result: 'done' });
  expect([read('a.txt'), existsSync(join(shop, 'old.txt')), [...readFileSync(join(shop, 'logo.png'))], statSync(join(shop, 'bin/run')).mode & 0o111]).toEqual(['one\ntwo\nthree\n', false, [0, 9, 9, 255], 0o111]);
  expect([git(shop, 'rev-parse', 'HEAD'), git(shop, 'branch', '--list', '--format=%(refname:short)')]).toEqual([head, 'main']);
  expect(git(shop, 'status', '--porcelain').split('\n').map((l) => l.trim())).toEqual(['M a.txt', 'M logo.png', 'D old.txt', '?? bin/']);

  expect(await hub.stateOf('shop-1', commit)).toBe('merged');
  const before = inHub('rev-parse', 'main');
  await take();
  expect(inHub('rev-parse', 'main')).toBe(before);
  // A second click changes nothing.
  expect(await put(commit)).toEqual({ result: 'done' });
  expect(read('a.txt')).toBe('one\ntwo\nthree\n');
});

test('what the owner changed meanwhile is kept, and if both changed the same place, nothing is written', async () => {
  write('a.txt', 'one\n\n\n\n\ntwo\n'); write('b.txt', 'b\n');
  await take();
  const commit = work((copy) => { writeFileSync(join(copy, 'a.txt'), 'ONE\n\n\n\n\ntwo\n'); writeFileSync(join(copy, 'new.txt'), 'new\n'); });
  write('a.txt', 'one\n\n\n\n\nTWO\n');
  expect(await hub.conflicts('shop-1', commit)).toBe(false);
  expect(await put(commit)).toEqual({ result: 'done' });
  expect([read('a.txt'), read('new.txt')]).toEqual(['ONE\n\n\n\n\nTWO\n', 'new\n']);

  const second = work((copy) => { writeFileSync(join(copy, 'b.txt'), 'from the agent\n'); writeFileSync(join(copy, 'c.txt'), 'c\n'); }, 'second');
  write('b.txt', 'from the owner\n');
  expect(await put(second, 'second')).toEqual({ result: 'conflicts', files: ['b.txt'] });
  expect([read('b.txt'), existsSync(join(shop, 'c.txt'))]).toEqual(['from the owner\n', false]);
  expect([await hub.conflicts('shop-1', second), await hub.stateOf('shop-1', second)]).toEqual([true, 'open']);
});

test('a file that agents never saw is not overwritten', async () => {
  write('.gitignore', '.env\n'); write('.env', 'REAL=secret\n'); write('a.txt', 'a\n');
  await take();
  const commit = work((copy) => { writeFileSync(join(copy, '.env'), 'REAL=fake\n'); writeFileSync(join(copy, 'a.txt'), 'changed\n'); });
  await expect(put(commit)).rejects.toThrow(/\.env/);
  expect([read('.env'), read('a.txt')]).toEqual(['REAL=secret\n', 'a\n']);
  expect(await hub.stateOf('shop-1', commit)).toBe('open');
});

test('work can’t be written outside the folder, and only the exact commit of its branch is taken', async () => {
  const outside = join(dir, 'outside');
  mkdirSync(outside);
  symlinkSync(outside, join(shop, 'link'));
  write('a.txt', 'a\n');
  await take();
  const commit = work((copy) => { rmSync(join(copy, 'link')); mkdirSync(join(copy, 'link')); writeFileSync(join(copy, 'link/evil.txt'), 'x\n'); });
  await put(commit).catch(() => {});
  expect(readdirSync(outside)).toEqual([]);
  const other = work((copy) => writeFileSync(join(copy, 'b.txt'), 'b\n'), 'other');
  await expect(put(other, 'csv')).rejects.toThrow('newer');
  expect(existsSync(join(shop, 'b.txt'))).toBe(false);
});

test('the branch of a deleted task is gone, and others stay', async () => {
  write('a.txt', 'a\n');
  await take();
  work((copy) => writeFileSync(join(copy, 'b.txt'), 'b\n'), 'one');
  work((copy) => writeFileSync(join(copy, 'c.txt'), 'c\n'), 'one-more');
  await hub.forget('shop-1', 'one');
  await hub.forget('shop-1', 'one');
  expect(inHub('for-each-ref', '--format=%(refname:short)')).toBe('agents/one-more\nmain');
});
