// Runs the real Claude Code in real containers. Needs Docker, but no Claude login:
// everything here happens before or without a model answer.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Agent } from '../../src/agents.ts';
import { ClaudeSessions } from '../../src/claude-session.ts';
import { Containers } from '../../src/containers.ts';
import type { Message } from '../../src/messages.ts';
import type { SessionEvent } from '../../src/runner.ts';

const project = `test-${randomUUID().slice(0, 8)}`;
const containers = new Containers({ memory: '1500m' });
const agent: Agent = {
  id: 'task-1/qa', project, task: 'task-1', name: 'qa', job: 'Test it', reviewer: true,
  state: 'not-started', midWork: false, problem: null, sessionId: null, tokensRead: 0, tokensWritten: 0, cost: 0,
  model: null, effort: null, modelUsed: null, contextUsed: 0, contextMax: 0,
};
const message = (id: string): Message =>
  ({ id, seq: 1, chat: 'task-1', from: 'owner', to: agent.id, text: 'hello', command: null, state: 'waiting', createdAt: '' });
const sessions = new ClaudeSessions({
  containers, token: () => undefined, tools: () => [], instructions: () => 'You are QA.',
  activity: { start: () => {}, finish: () => {}, note: () => {} }, workingCopyOf: () => '/workspace/repo', environment: () => ({ PORT: '20020' }),
});
const claudeProcesses = async () =>
  (await containers.run(project, ['bash', '-c', 'pgrep -c claude || true'])).output.trim();

beforeAll(async () => { await containers.ensure(project); }, 30_000);
afterAll(async () => { await containers.remove(project); }, 30_000);

test('a container has no access to the Mac’s files, Docker, or GitHub login', async () => {
  const { output } = await containers.run(project, ['bash', '-c',
    'ls /Users 2>&1; ls /var/run/docker.sock 2>&1; ls ~/.ssh ~/.config/gh 2>&1; whoami']);
  expect(output.match(/No such file/g)).toHaveLength(4);
  expect(output.trim().endsWith('node')).toBe(true);
});

test('a session reads our message, records it, survives a restart, and leaves nothing running', async () => {
  const events: SessionEvent[] = [];
  const session = sessions.start(agent, (event) => events.push(event));
  // Not a UUID, like the first message every agent gets.
  session.send(message('start:task-1/qa'), false);
  await expect.poll(() => events, { timeout: 25_000 }).toContainEqual({ type: 'read', messageId: 'start:task-1/qa' });
  const started = events.find((e) => e.type === 'started');
  // No login is configured, so this must surface as a problem and never as a reply.
  await expect.poll(() => events.map((e) => e.type), { timeout: 25_000 }).toContain('problem');
  expect(events.map((e) => e.type)).not.toContain('turn-ended');

  // Something the agent started in the background and forgot about.
  await containers.run(project, ['bash', '-c',
    "mark=$(tr '\\0' '\\n' < /proc/$(pgrep -o claude)/environ | grep ^AGENTS_PLATFORM_SESSION=); env $mark setsid sleep 299 >/dev/null 2>&1 &"]);
  const forgotten = async () => (await containers.run(project, ['bash', '-c', "pgrep -fc '^sleep 299' || true"])).output.trim();
  expect(await forgotten()).toBe('1');

  await session.close();
  expect(await forgotten()).toBe('0');
  expect(await claudeProcesses()).toBe('0');

  await containers.restart(project);
  const resumed: Agent = { ...agent, sessionId: started!.sessionId };
  expect(await sessions.wasReceived(resumed, 'start:task-1/qa')).toBe(true);
  expect(await sessions.wasReceived(resumed, 'never-sent')).toBe(false);
}, 60_000);
