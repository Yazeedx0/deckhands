// The real Claude Code in a real container, with a pretend model instead of a login:
// what it remembers of our messages, and what is left when the app dies.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Agent } from '../../src/agents.ts';
import { ClaudeSessions } from '../../src/claude-session.ts';
import { Containers } from '../../src/containers.ts';
import type { Message } from '../../src/messages.ts';
import type { SessionEvent } from '../../src/runner.ts';
import { startPretendModel } from './pretend-model.ts';

const project = `test-${randomUUID().slice(0, 8)}`;
const containers = new Containers({ memory: '1500m' });
let model: Awaited<ReturnType<typeof startPretendModel>>;
const agent: Agent = {
  id: 'task-1/qa', project, task: 'task-1', name: 'qa', job: 'Test it', reviewer: true,
  state: 'not-started', midWork: false, problem: null, sessionId: null, tokensRead: 0, tokensWritten: 0, cost: 0,
  model: null, effort: null, modelUsed: null, contextUsed: 0, contextMax: 0,
};
/** Each one is like a separate run of the app. */
const app = () => new ClaudeSessions({
  containers, token: () => undefined, tools: () => [], instructions: () => 'You are QA.',
  activity: { start: () => {}, finish: () => {}, note: () => {} }, workingCopyOf: () => '/workspace', environment: () => model.environment,
});
const message = (id: string): Message => ({ id, seq: 1, chat: 'task-1', from: 'owner', to: agent.id, text: `text of ${id}`, command: null, state: 'waiting', createdAt: '' });
const claudes = async () => (await containers.run(project, ['bash', '-c', 'pgrep -c claude || true'])).output.trim();

let turns = 0;

beforeAll(async () => {
  model = await startPretendModel(({ used }) => { turns++; return used.length < 2 ? { tool: 'Bash', input: { command: 'sleep 2', description: 'work' } } : 'Finished.'; });
  await containers.ensure(project);
}, 30_000);
afterAll(async () => { model.stop(); await containers.remove(project); }, 30_000);

test('after a crash, we know exactly which messages the agent has read, and its old process is ended', async () => {
  const events: SessionEvent[] = [];
  const read = () => events.flatMap((e) => (e.type === 'read' ? [e.messageId] : []));
  const session = app().start(agent, (event) => events.push(event));
  for (const id of ['one', 'two', 'three']) session.send(message(id), false);
  await expect.poll(() => turns, { timeout: 25_000 }).toBeGreaterThan(0);
  // Two more while it is in the middle of a step.
  for (const id of ['four', 'five']) session.send(message(id), false);
  await expect.poll(() => read().toSorted(), { timeout: 25_000 }).toEqual(['five', 'four', 'one', 'three', 'two']);

  // The app is gone here. The next one has never heard of this session.
  const next = app();
  expect(await claudes()).not.toBe('0');
  await next.endLeftovers(project);
  expect(await claudes()).toBe('0');
  const sessionId = events.flatMap((e) => (e.type === 'started' ? [e.sessionId] : []))[0]!;
  for (const id of ['one', 'two', 'three', 'four', 'five']) expect([id, await next.wasReceived({ ...agent, sessionId }, id)]).toEqual([id, true]);
  expect(await next.wasReceived({ ...agent, sessionId }, 'never-sent')).toBe(false);
  // Its record can be gone, for example because the volume was deleted.
  expect(await next.wasReceived({ ...agent, sessionId: randomUUID() }, 'one')).toBe(false);
}, 60_000);

test('ending leftovers is no problem when there are none, or no container', async () => {
  await app().endLeftovers(project);
  await app().endLeftovers('test-does-not-exist');
});
