// Model, effort, commands, and memory with the real Claude Code, and a pretend model instead of a login.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Agent } from '../../src/agents.ts';
import { ClaudeSessions } from '../../src/claude-session.ts';
import { Containers } from '../../src/containers.ts';
import type { Message } from '../../src/messages.ts';
import type { SessionEvent } from '../../src/runner.ts';
import { startPretendModel, type Conversation } from './pretend-model.ts';

const project = `test-${randomUUID().slice(0, 8)}`;
const containers = new Containers({ memory: '1500m' });
let model: Awaited<ReturnType<typeof startPretendModel>>;
const asked: Conversation[] = [];
const notes: string[] = [];
const agent: Agent = {
  id: 'task-1/qa', project, task: 'task-1', name: 'qa', job: 'Test it', reviewer: true, state: 'not-started', midWork: false, problem: null, sessionId: null,
  tokensRead: 0, tokensWritten: 0, cost: 0, model: 'opus', effort: 'low', modelUsed: null, contextUsed: 0, contextMax: 0,
};
const sessions = new ClaudeSessions({
  containers, token: () => undefined, tools: () => [], instructions: () => 'You are QA.',
  activity: { start: () => {}, finish: () => {}, note: (_agent, _step, _kind, title) => { notes.push(title); } }, workingCopyOf: () => '/workspace', environment: () => model.environment,
});
const message = (id: string, text: string, command: string | null = null): Message => ({ id, seq: 1, chat: 'task-1', from: 'owner', to: agent.id, text, command, state: 'waiting', createdAt: '' });

beforeAll(async () => {
  model = await startPretendModel((conversation) => { asked.push(conversation); return 'Finished.'; });
  await containers.ensure(project);
}, 30_000);
afterAll(async () => { model.stop(); await containers.remove(project); }, 30_000);

test('model and effort count from the start, can change while the agent runs, and commands really run', async () => {
  const events: SessionEvent[] = [];
  const last = <T extends SessionEvent['type']>(type: T) => events.findLast((e): e is Extract<SessionEvent, { type: T }> => e.type === type);
  const ends = () => events.filter((e) => e.type === 'turn-ended').length;
  const session = sessions.start(agent, (event) => events.push(event));
  const turn = async (m: Message) => {
    const before = ends();
    session.send(m, false);
    await expect.poll(ends, { timeout: 25_000 }).toBe(before + 1);
    expect(events).toContainEqual({ type: 'read', messageId: m.id });
    return last('turn-ended')!.text;
  };

  await turn(message('m1', 'hello'));
  expect(asked.at(-1)).toMatchObject({ model: expect.stringContaining('opus'), effort: 'low' });
  expect(last('model')!.model).toContain('opus');
  expect(last('offers')!.models.map((m) => m.value)).toContain('opus');
  expect(last('offers')!.commands.map((c) => c.name)).toContain('compact');
  await expect.poll(() => last('context')?.used, { timeout: 5_000 }).toBeGreaterThan(0);

  await session.use({ model: 'haiku', effort: 'high' });
  await turn(message('m2', 'hello again'));
  expect(asked.at(-1)).toMatchObject({ model: expect.stringContaining('haiku'), effort: 'high' });
  await expect(session.use({ model: 'no-such-model', effort: null })).rejects.toThrow();

  // The command is not sent to Claude: Claude Code answers it itself.
  const before = asked.length;
  expect(await turn(message('c1', '@qa /context', '/context'))).toContain('Context Usage');
  expect(asked).toHaveLength(before);
  expect(await turn(message('c2', '@qa /compact', '/compact'))).toMatch(/^Compacted/);
  expect(notes).toContainEqual(expect.stringMatching(/^Compacted/));
  await turn(message('m3', 'still there?'));

  const { sessionId } = last('started')!;
  await session.close();
  for (const id of ['m1', 'c1', 'c2', 'm3']) expect([id, await sessions.wasReceived({ ...agent, sessionId }, id)]).toEqual([id, true]);
  expect(await sessions.wasReceived({ ...agent, sessionId }, 'never-sent')).toBe(false);
}, 90_000);

test('the choices can be read without asking Claude anything', async () => {
  const before = asked.length;
  const offers = await sessions.offers({ ...agent, model: null, effort: null });
  expect(offers).toMatchObject({ type: 'offers', models: expect.arrayContaining([expect.objectContaining({ value: 'default' })]) });
  expect(asked).toHaveLength(before);
  expect((await containers.run(project, ['bash', '-c', 'pgrep -c claude || true'])).output.trim()).toBe('0');
}, 40_000);
