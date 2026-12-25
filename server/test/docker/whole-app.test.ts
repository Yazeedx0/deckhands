// A project on GitHub, from the owner's request to a PR.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { Containers } from '../../src/containers.ts';
import type { Message } from '../../src/messages.ts';
import type { Workspace } from '../../src/workspace.ts';
import { useTeamApp } from './team-app.ts';

const app = useTeamApp({ onGitHub: true });
const { dir, github, git, api, state, until, agents, chat, start, end } = app;

test('from a request to a PR, through a crash in the middle', async () => {
  await app.begin();
  const { project, task } = app;

  // The app dies while backend is in the middle of a step.
  await until(async () => (await api<{ state: string }[]>(`activity?agent=${encodeURIComponent(`${task}/backend`)}`))[0]?.state).toBe('running');
  await until(async () => (await agents()).qa).toBe('idle');
  await end('SIGKILL');
  const claudes = async () => (await new Containers({ memory: '1g' }).run(project, ['bash', '-c', 'pgrep -c claude || true'])).output.trim();
  expect(await claudes()).not.toBe('0');
  await start();
  expect(await claudes()).toBe('0');
  expect(await agents()).toMatchObject({ backend: 'paused', qa: 'idle' });
  await api('agents/resume-all', {});

  await until(async () => (await state()).tasks[0]!.state, 90).toBe('in-review');
  const { pullRequest, change, checks, reviews } = await api<Awaited<ReturnType<Workspace['pullRequestPage']>>>(`tasks/${task}/pull-request`);
  expect(git(github, 'rev-parse', `refs/heads/agents/${task}`)).toBe(pullRequest.commit);
  expect(git(github, 'show', `${pullRequest.commit}:greeting.txt`)).toBe('hello');
  expect([change.files.map((f) => f.path), checks.map((c) => c.ok), reviews.map((r) => r.agreed)]).toEqual([['greeting.txt'], [true], [true]]);
  expect(readFileSync(join(dir, 'gh.log'), 'utf8')).not.toContain('merge');

  // Nothing was lost, and nothing arrived twice.
  const texts = (await chat()).map((m) => m.text);
  for (const text of ['Add a greeting', 'The greeting is committed']) expect([text, texts.filter((t) => t === text).length]).toEqual([text, 1]);
  await until(async () => (await chat()).filter((m) => m.to !== 'owner' && m.state !== 'read').map((m) => m.text)).toEqual([]);
}, 200_000);

test('the owner can write to main in the project’s own chat, and gets an answer', async () => {
  const { project } = app;
  await api(`chats/${project}/messages`, { id: 'hello', text: 'Who are you?', now: false });
  await until(async () => (await api<Message[]>(`chats/${project}/messages`)).filter((m) => m.to === 'owner').length).toBeGreaterThan(0);
}, 70_000);

test('it still works after Docker lost the files, and closes cleanly', async () => {
  const { project, task } = app;
  const containers = new Containers({ memory: '1g' });
  await containers.remove(project);
  await api(`chats/${project}/messages`, { id: 'again', text: 'Still there?', now: false });
  await until(async () => (await state()).projects[0]!.notes.join()).toMatch(/deleted from Docker/);
  await until(async () => (await api<Message[]>(`chats/${project}/messages`)).filter((m) => m.to === 'owner').length).toBeGreaterThan(1);
  const branch = await containers.run(project, ['git', '-C', `/workspace/agents/${task}/main`, 'show', 'HEAD:greeting.txt']);
  expect(branch.output).toBe('hello\n');
  expect(await end('SIGTERM')).toBe(0);
}, 90_000);
