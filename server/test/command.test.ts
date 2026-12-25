// The command as the owner types it, in a real process. Docker, GitHub, the Keychain, and the browser are stand-ins.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { Workspace } from '../src/workspace.ts';

let dir: string;
let running: ChildProcess[];
let command: string;

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'command-')));
  running = [];
  for (const folder of ['bin', 'app', 'shop/src', 'blog', 'notes']) mkdirSync(join(dir, folder), { recursive: true });
  const fake = (name: string, script: string) => { writeFileSync(join(dir, 'bin', name), `#!/bin/bash\n${script}\n`); chmodSync(join(dir, 'bin', name), 0o755); };
  fake('open', `echo "$1" >> ${join(dir, 'opened')}`);
  fake('docker', 'echo "no Docker in this test" >&2; exit 1');
  fake('security', 'exit 44');
  fake('gh', `echo '[]'`);
  // Installed the way the readme says: a link in a folder of commands.
  command = join(dir, 'bin/agents');
  symlinkSync(fileURLToPath(new URL('../../bin/agents.js', import.meta.url)), command);
  for (const name of ['shop', 'blog', 'notes']) execFileSync('git', ['init', '-q', join(dir, name)]);
  for (const name of ['shop', 'blog']) execFileSync('git', ['-C', join(dir, name), 'remote', 'add', 'origin', `git@github.com:yaz/${name}.git`]);
  const port = await new Promise<number>((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const free = (s.address() as AddressInfo).port; s.close(() => resolve(free)); }); });
  writeFileSync(join(dir, 'app/settings.json'), JSON.stringify({ port }));
});
afterEach(async () => {
  await Promise.all(running.filter((p) => p.exitCode === null && p.signalCode === null).map((p) => end(p, 'SIGKILL')));
  rmSync(dir, { recursive: true, force: true });
});

const end = (process: ChildProcess, signal: NodeJS.Signals) => new Promise<number | null>((resolve) => { process.on('exit', resolve); process.kill(signal); });
/** Types the command in a folder. */
function run(folder: string, ...args: string[]) {
  const child = spawn(command, args, { cwd: join(dir, folder), env: { ...process.env, AGENTS_PLATFORM_FOLDER: join(dir, 'app'), PATH: `${join(dir, 'bin')}:${process.env.PATH}` } });
  running.push(child);
  const it = { child, said: '', code: new Promise<number | null>((resolve) => { child.on('exit', resolve); }) };
  for (const out of [child.stdout, child.stderr]) out.on('data', (chunk) => { it.said += chunk; });
  return it;
}
const opened = () => (existsSync(join(dir, 'opened')) ? readFileSync(join(dir, 'opened'), 'utf8').trim().split('\n') : []);
const untilOpened = (times: number) => expect.poll(() => opened().length, { timeout: 15_000 }).toBe(times);
const stateAt = async (link: string) => {
  const { origin, searchParams } = new URL(link);
  const response = await fetch(`${origin}/api/state`, { headers: { cookie: `agents_platform=${searchParams.get('key')}` } });
  return await response.json() as ReturnType<Workspace['state']>;
};
const projectsAt = async (link: string) => (await stateAt(link)).projects.map((p) => p.path);

test('in a project’s folder, it opens the page of that project only', async () => {
  const shop = run('shop/src');
  await untilOpened(1);
  expect(await projectsAt(opened()[0]!)).toEqual([join(dir, 'shop')]);
  await expect.poll(() => shop.said).toContain(opened()[0]);

  const blog = run('blog');
  await untilOpened(2);
  expect(new URL(opened()[1]!).port).not.toBe(new URL(opened()[0]!).port);
  expect(await projectsAt(opened()[1]!)).toEqual([join(dir, 'blog')]);

  // Closing one leaves the other alone.
  expect(await end(shop.child, 'SIGINT')).toBe(0);
  expect(await projectsAt(opened()[1]!)).toEqual([join(dir, 'blog')]);
  expect(blog.child.exitCode).toBe(null);
}, 40_000);

test('a new project waits for Docker instead of failing, and its commands are suggested', async () => {
  writeFileSync(join(dir, 'shop/package.json'), '{ "scripts": { "test": "vitest run" } }');
  const shop = run('shop');
  await untilOpened(1);
  await expect.poll(() => shop.said, { timeout: 10_000 }).toContain('no Docker in this test');
  const { projects, problem } = await stateAt(opened()[0]!);
  expect(projects[0]).toMatchObject({ name: 'shop', state: 'preparing', setup: ['npm install'], checks: ['npm run test'] });
  expect(problem).toContain('no Docker in this test');
}, 40_000);

test('a second time in the same project, it only opens the page again', async () => {
  run('shop');
  await untilOpened(1);
  const again = run('shop/src');
  expect(await again.code).toBe(0);
  expect(again.said).toContain('already open');
  expect(opened()[1]).toBe(opened()[0]);
}, 40_000);

test('after closing the terminal or a crash, it starts again at the same address, with the same project', async () => {
  for (const signal of ['SIGHUP', 'SIGKILL'] as const) {
    const before = opened().length;
    const shop = run('shop');
    await untilOpened(before + 1);
    // A closed terminal is an ordinary way to stop, so the agents get time to close.
    expect(await end(shop.child, signal)).toBe(signal === 'SIGHUP' ? 0 : null);
  }
  run('shop');
  await untilOpened(3);
  expect(new Set(opened()).size).toBe(1);
  expect(await projectsAt(opened()[2]!)).toEqual([join(dir, 'shop')]);
}, 40_000);

test('a project that is not on GitHub opens like any other, also without Git', async () => {
  mkdirSync(join(dir, 'plain'));
  for (const [i, folder] of ['notes', 'plain'].entries()) {
    run(folder);
    await untilOpened(i + 1);
    const { projects } = await stateAt(opened()[i]!);
    expect(projects).toMatchObject([{ name: folder, path: join(dir, folder), repository: '', state: 'preparing' }]);
  }
  expect(existsSync(join(dir, 'plain/.git'))).toBe(false);
}, 40_000);

test('where it can’t work, it says why and what to do, and leaves nothing behind', async () => {
  const nowhere = run('.', 'missing');
  expect(await nowhere.code).toBe(1);
  expect(nowhere.said).toContain('There is no folder');
  const everything = run('.', '/');
  expect(await everything.code).toBe(1);
  expect(everything.said).toContain('too much for one project');
  for (const { said } of [nowhere, everything]) { expect(said).toContain('agents'); expect(said).not.toMatch(/\n\s+at /); }
  const help = run('.', '--help');
  expect(await help.code).toBe(0);
  expect(help.said).toContain('agents');
  expect(opened()).toEqual([]);
  expect(readdirSync(join(dir, 'app'))).toEqual(['settings.json']);
}, 40_000);

test('it uses the next free address if another program has its own', async () => {
  const { port } = JSON.parse(readFileSync(join(dir, 'app/settings.json'), 'utf8')) as { port: number };
  const other = createServer().listen(port, '127.0.0.1');
  try {
    run('shop');
    await untilOpened(1);
    expect(Number(new URL(opened()[0]!).port)).toBeGreaterThan(port);
  } finally { other.close(); }
}, 40_000);
