// A project that is not on GitHub, from a folder without any commits to finished work in it.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { Containers } from '../../src/containers.ts';
import type { Message } from '../../src/messages.ts';
import type { Workspace } from '../../src/workspace.ts';
import { useTeamApp } from './team-app.ts';

const app = useTeamApp({ onGitHub: false });
const { dir, code, git, api, state, until, chat, start, end } = app;
const inContainer = async (script: string) => (await new Containers({ memory: '1g' }).run(app.project, ['bash', '-c', script])).output.trim();

test('from files that were never committed to finished work in the owner’s folder', async () => {
  writeFileSync(join(code, '.env'), 'KEY=real-secret\n');
  await app.begin();
  const { project, task } = app;
  expect((await state()).projects[0]).toMatchObject({ repository: '', notes: [expect.stringContaining('.env')] });
  expect(await inContainer('cat /workspace/repo/readme.md; grep -rl real-secret /workspace || echo no secret')).toBe('A shop\nno secret');

  await until(async () => (await state()).tasks[0]!.state, 90).toBe('in-review');
  const page = () => api<Awaited<ReturnType<Workspace['pullRequestPage']>>>(`tasks/${task}/pull-request`);
  const { pullRequest, change, checks } = await page();
  expect([pullRequest.number, change.files.map((f) => f.path), checks.map((c) => c.ok)]).toEqual([1, ['greeting.txt'], [true]]);
  expect(existsSync(join(code, 'greeting.txt'))).toBe(false);

  writeFileSync(join(code, 'readme.md'), 'A better shop\n');
  await expect(api(`tasks/${task}/put-into-folder`, { commit: 'f'.repeat(40) })).rejects.toThrow('newer');
  await api(`tasks/${task}/put-into-folder`, { commit: pullRequest.commit });
  expect([readFileSync(join(code, 'greeting.txt'), 'utf8'), readFileSync(join(code, 'readme.md'), 'utf8'), readFileSync(join(code, '.env'), 'utf8')]).toEqual(['hello\n', 'A better shop\n', 'KEY=real-secret\n']);
  expect(git(code, 'status', '--porcelain')).toBe('?? .env\n?? greeting.txt\n?? readme.md');
  expect((await state()).tasks[0]!.state).toBe('merged');
  // What was reviewed can still be read.
  expect((await page()).change.files.map((f) => f.path)).toEqual(['greeting.txt']);
  // Main sees the folder as it is now.
  expect(await inContainer('cd /workspace/repo; git show github/main:readme.md; git show github/main:greeting.txt')).toBe('A better shop\nhello');
  expect(existsSync(join(dir, 'gh.log'))).toBe(false);
  expect(readdirSync(join(dir, 'app/repositories')).sort()).toEqual([`${project}-folder.git`, `${project}.git`]);
}, 200_000);

test('a deleted message and a deleted task are gone everywhere, also after a restart', async () => {
  const { project, task } = app;
  const said = (await chat()).find((m) => m.text === 'The greeting is committed')!;
  await api('messages/delete', { ids: [said.id] });
  expect((await chat()).some((m) => m.id === said.id)).toBe(false);

  expect(await inContainer(`ls /workspace/agents/${task}; ls $CLAUDE_CONFIG_DIR/projects | grep -c ${task}`)).toMatch(/^backend\nmain\nqa\n[1-9]/);
  await api(`tasks/${task}/delete`, {});
  expect((await state()).tasks).toEqual([]);
  const left = `ls /workspace/agents; ls $CLAUDE_CONFIG_DIR/projects | grep ${task}; git -C /workspace/repo for-each-ref | grep ${task}; echo end`;
  await until(() => inContainer(left)).toBe('end');
  for (const copy of [`${project}-folder.git`, `${project}.git`]) expect(git(join(dir, 'app/repositories', copy), 'for-each-ref')).not.toContain(task);
  expect(readFileSync(join(code, 'greeting.txt'), 'utf8')).toBe('hello\n');

  expect(await end('SIGINT')).toBe(0);
  await start();
  expect([(await state()).tasks, (await state()).agents.map((a) => a.name)]).toEqual([[], ['main']]);
  await api(`chats/${project}/messages`, { id: 'hello', text: 'Who are you?', now: false });
  await until(async () => (await api<Message[]>(`chats/${project}/messages`)).filter((m) => m.to === 'owner').length).toBeGreaterThan(0);
}, 120_000);
