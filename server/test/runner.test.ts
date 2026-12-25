import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { AgentStore, type Agent, type Choice } from '../src/agents.ts';
import { openDatabase, type Database } from '../src/database.ts';
import { EventLog } from '../src/events.ts';
import { MessageStore } from '../src/messages.ts';
import { AgentRunner, type AgentSession, type SessionEvent } from '../src/runner.ts';

/** Stands in for a real Claude Code session. Tests decide what "Claude" does. */
class FakeSession implements AgentSession {
  received: string[] = [];
  urgent: string[] = [];
  carriedOn = 0;
  closed = false;
  finishClosing: Promise<void> = Promise.resolve();
  readonly agent: Agent;
  readonly emit: (event: SessionEvent) => void;
  constructor(agent: Agent, emit: (event: SessionEvent) => void) { this.agent = agent; this.emit = emit; }
  send(message: { id: string }, now: boolean) { this.received.push(message.id); if (now) this.urgent.push(message.id); }
  carryOn() { this.carriedOn++; }
  chosen: (string | null)[][] = [];
  refuses = false;
  async use({ model, effort }: Choice) { if (this.refuses) throw new Error('Model not found'); this.chosen.push([model, effort]); }
  async close() { this.closed = true; await this.finishClosing; }
  readAll() { for (const id of this.received) this.emit({ type: 'read', messageId: id }); }
  endTurn(text = '') { this.emit({ type: 'turn-ended', text }); }
}

let dir: string;
let db: Database;
let agents: AgentStore;
let messages: MessageStore;
let runner: AgentRunner;
let sessions: FakeSession[];
let inSessionFile: Set<string>;
let dockerIsDown: boolean;
let order: string[];
let learned: unknown[];

function open(limit = 5) {
  db = openDatabase(join(dir, 'app.sqlite'));
  agents = new AgentStore(db, new EventLog(db));
  messages = new MessageStore(db, new EventLog(db));
  sessions = [];
  runner = new AgentRunner({
    agents, messages, limit, learn: (agent, event) => { learned.push([agent, event.type]); },
    endLeftovers: async (project) => { order.push(`ended everything in ${project}`); },
    startSession: (agent, emit) => { const s = new FakeSession(agent, emit); sessions.push(s); return s; },
    wasReceived: async (_agent, messageId) => {
      order.push(`looked for ${messageId}`);
      if (dockerIsDown) throw new Error('Docker is not available');
      return inSessionFile.has(messageId);
    },
  });
}
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'runner-')); inSessionFile = new Set(); dockerIsDown = false; order = []; learned = []; open(); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const addAgent = (name: string) =>
  agents.create({ id: name, project: 'p1', task: 'task-1', name, job: '', reviewer: false });
const send = (id: string, to: string, from = 'owner') => {
  messages.save({ id, chat: 'task-1', from, to, text: `text ${id}` });
  runner.wake(to);
};
const stateOf = (id: string) => messages.inChat('task-1').find((m) => m.id === id)?.state;

test('a message starts the agent, and is read only when the agent confirms it', () => {
  addAgent('qa');
  send('m1', 'qa');
  expect(sessions[0]?.received).toEqual(['m1']);
  expect(agents.get('qa').state).toBe('working');
  expect(stateOf('m1')).toBe('waiting');
  sessions[0]!.readAll();
  expect(stateOf('m1')).toBe('read');
});

test('a busy agent gets new messages in the same session', () => {
  addAgent('qa');
  send('m1', 'qa');
  send('m2', 'qa');
  expect(sessions).toHaveLength(1);
  expect(sessions[0]!.received).toEqual(['m1', 'm2']);
});

test('an agent is idle after its turn, but not while a message is unread', () => {
  addAgent('qa');
  send('m1', 'qa');
  sessions[0]!.readAll();
  send('m2', 'qa');
  sessions[0]!.endTurn();
  expect(agents.get('qa').state).toBe('working');
  sessions[0]!.readAll();
  sessions[0]!.endTurn();
  expect(agents.get('qa').state).toBe('idle');
});

test('a paused agent holds its messages until it is resumed', async () => {
  addAgent('qa');
  send('m1', 'qa');
  sessions[0]!.readAll();
  await runner.pause('qa');
  send('m2', 'qa');
  expect(sessions.flatMap((s) => s.received)).toEqual(['m1']);
  expect(agents.get('qa').state).toBe('paused');
  runner.resume('qa');
  expect(sessions.flatMap((s) => s.received)).toEqual(['m1', 'm2']);
});

test('an agent paused in the middle of its work continues when resumed', async () => {
  addAgent('qa');
  send('m1', 'qa');
  sessions[0]!.emit({ type: 'started', sessionId: 's-1' });
  sessions[0]!.readAll();
  await runner.pause('qa');
  runner.resume('qa');
  expect(agents.get('qa').state).toBe('working');
  expect(sessions.at(-1)!.agent.sessionId).toBe('s-1');
  expect(sessions.at(-1)!.carriedOn).toBe(1);
});

test('an agent resumed while its old process is still ending is not started twice', async () => {
  addAgent('qa');
  send('m1', 'qa');
  let finish = () => {};
  sessions[0]!.finishClosing = new Promise((resolve) => { finish = resolve; });
  const paused = runner.pause('qa');
  runner.resume('qa');
  expect(sessions).toHaveLength(1);
  finish();
  await paused;
  expect(sessions).toHaveLength(2);
});

test('an urgent message asks the agent to read it immediately', () => {
  addAgent('qa');
  send('m1', 'qa');
  messages.save({ id: 'm2', chat: 'task-1', from: 'owner', to: 'qa', text: 'Stop, wrong file' });
  runner.wake('qa', true);
  expect(sessions[0]!.urgent).toEqual(['m2']);
});

test('closing the app ends every session, starts none, and forgets nothing', async () => {
  db.close();
  open(1);
  addAgent('backend');
  addAgent('qa');
  send('m1', 'backend');
  send('m2', 'qa');
  await runner.shutDown();
  expect(sessions.map((s) => s.closed)).toEqual([true]);
  send('m3', 'qa');
  expect(sessions).toHaveLength(1);
  expect(agents.get('backend').state).toBe('working');
});

test('if Docker goes away, the agent says so, and its messages are sorted out when it is resumed', async () => {
  addAgent('qa');
  send('m1', 'qa');
  send('m2', 'qa');
  dockerIsDown = true;
  sessions[0]!.emit({ type: 'closed', reason: 'connection lost' });
  await expect.poll(() => agents.get('qa').state).toBe('failed');
  expect(agents.get('qa').problem).toBe('Docker is not available');
  dockerIsDown = false;
  inSessionFile.add('m1');
  runner.resume('qa');
  await expect.poll(() => sessions.length).toBe(2);
  expect(sessions[1]!.received).toEqual(['m2']);
});

test('a stopped agent never starts again', async () => {
  addAgent('qa');
  send('m1', 'qa');
  await runner.stop('qa');
  expect(sessions[0]!.closed).toBe(true);
  send('m2', 'qa');
  runner.resume('qa');
  expect(sessions).toHaveLength(1);
  expect(agents.get('qa').state).toBe('stopped');
});

test('no more agents are open than the limit, and the next starts when one is idle', async () => {
  db.close();
  open(1);
  addAgent('backend');
  addAgent('qa');
  send('m1', 'backend');
  send('m2', 'qa');
  expect(sessions.map((s) => s.agent.id)).toEqual(['backend']);
  sessions[0]!.emit({ type: 'started', sessionId: 's-backend' });
  sessions[0]!.readAll();
  sessions[0]!.endTurn();
  await expect.poll(() => sessions.map((s) => s.agent.id)).toEqual(['backend', 'qa']);
  expect(sessions[0]!.closed).toBe(true);
});

test('an agent that ends unexpectedly is resumed once, then marked as failed', async () => {
  addAgent('qa');
  send('m1', 'qa');
  sessions[0]!.emit({ type: 'started', sessionId: 's-1' });
  sessions[0]!.readAll();
  sessions[0]!.emit({ type: 'closed', reason: 'crashed' });
  await expect.poll(() => sessions.length).toBe(2);
  expect(sessions[1]!.agent.sessionId).toBe('s-1');
  sessions[1]!.emit({ type: 'closed', reason: 'crashed again' });
  await expect.poll(() => agents.get('qa').state).toBe('failed');
  expect(sessions).toHaveLength(2);
});

test('after an app restart, agents are paused and nothing starts by itself', async () => {
  addAgent('qa');
  send('m1', 'qa');
  db.close();
  open();
  await runner.recover();
  expect(agents.get('qa').state).toBe('paused');
  expect(sessions).toEqual([]);
});

test('after an app restart, an agent with nothing to do stays idle and can be messaged', async () => {
  addAgent('qa');
  send('m1', 'qa');
  sessions[0]!.readAll();
  sessions[0]!.endTurn();
  db.close();
  open();
  await runner.recover();
  expect(agents.get('qa').state).toBe('idle');
  send('m2', 'qa');
  expect(sessions[0]!.received).toEqual(['m2']);
});

test('after a restart, a message the agent already has is not sent twice', async () => {
  addAgent('qa');
  send('m1', 'qa');
  send('m2', 'qa');
  inSessionFile.add('m1');
  db.close();
  open();
  await runner.recover();
  expect(stateOf('m1')).toBe('read');
  runner.resume('qa');
  expect(sessions[0]!.received).toEqual(['m2']);
});

test('if the agent does not answer the owner, its final words are posted as the reply', () => {
  addAgent('qa');
  send('m1', 'qa');
  sessions[0]!.readAll();
  sessions[0]!.endTurn('I exported a project with no rows.');
  expect(messages.inbox('owner')).toMatchObject([
    { from: 'qa', chat: 'task-1', text: 'I exported a project with no rows.' },
  ]);
});

test('if the agent answered the owner itself, nothing extra is posted', () => {
  addAgent('qa');
  send('m1', 'qa');
  sessions[0]!.readAll();
  messages.save({ id: 'r1', chat: 'task-1', from: 'qa', to: 'owner', text: 'Here you go' });
  sessions[0]!.endTurn('Done.');
  expect(messages.inbox('owner').map((m) => m.id)).toEqual(['r1']);
});

test('the owner still gets an answer when the agent was paused in between', async () => {
  addAgent('qa');
  send('m1', 'qa');
  sessions[0]!.readAll();
  await runner.pause('qa');
  runner.resume('qa');
  sessions[1]!.endTurn('Here is what I found.');
  expect(messages.inbox('owner')).toMatchObject([{ from: 'qa', text: 'Here is what I found.' }]);
});

test('final words are not posted when only another agent wrote', () => {
  addAgent('qa');
  send('m1', 'qa', 'backend');
  sessions[0]!.readAll();
  sessions[0]!.endTurn('Tested it.');
  expect(messages.inbox('owner')).toEqual([]);
});

test('a usage limit pauses every agent and remembers when it ends', async () => {
  addAgent('backend');
  addAgent('qa');
  send('m1', 'backend');
  send('m2', 'qa');
  sessions[0]!.emit({ type: 'usage-limit', resetsAt: 1_800_000_000 });
  expect(agents.all().map((a) => a.state)).toEqual(['paused', 'paused']);
  expect(runner.usageLimit).toEqual({ resetsAt: 1_800_000_000 });
});

test('a problem that can not be retried fails the agent at once and says why', async () => {
  addAgent('qa');
  send('m1', 'qa');
  sessions[0]!.emit({ type: 'problem', reason: 'The Claude login is missing', canRetry: false });
  await expect.poll(() => agents.get('qa').state).toBe('failed');
  expect(agents.get('qa').problem).toBe('The Claude login is missing');
  expect(sessions).toHaveLength(1);
  expect(sessions[0]!.closed).toBe(true);
});

test('a problem that can be retried resumes the agent once, then fails it', async () => {
  addAgent('qa');
  send('m1', 'qa');
  sessions[0]!.emit({ type: 'problem', reason: 'Connection lost', canRetry: true });
  await expect.poll(() => sessions.length).toBe(2);
  sessions[1]!.emit({ type: 'problem', reason: 'Connection lost', canRetry: true });
  await expect.poll(() => agents.get('qa').state).toBe('failed');
  expect(sessions).toHaveLength(2);
});

test('resuming a failed agent clears its problem', async () => {
  addAgent('qa');
  send('m1', 'qa');
  sessions[0]!.emit({ type: 'problem', reason: 'The Claude login is missing', canRetry: false });
  await expect.poll(() => sessions[0]!.closed).toBe(true);
  runner.resume('qa');
  await expect.poll(() => agents.get('qa').state).toBe('working');
  expect(agents.get('qa').problem).toBeNull();
});

test('an agent’s token use is kept, and a session that lost count doesn’t lower it', () => {
  addAgent('qa');
  send('m1', 'qa');
  sessions[0]!.emit({ type: 'used', read: 500, written: 40 });
  sessions[0]!.emit({ type: 'used', read: 0, written: 0 });
  expect(agents.get('qa')).toMatchObject({ tokensRead: 500, tokensWritten: 40 });
});

test('a limit without an end time is remembered too, until someone resumes', async () => {
  addAgent('qa');
  send('m1', 'qa');
  expect(runner.usageLimit).toBeUndefined();
  sessions[0]!.emit({ type: 'usage-limit', resetsAt: undefined });
  expect(runner.usageLimit).toEqual({ resetsAt: undefined });
  runner.resume('qa');
  expect(runner.usageLimit).toBeUndefined();
});

test('after a crash, old agents are ended before anything else happens', async () => {
  addAgent('qa');
  addAgent('backend');
  send('m1', 'qa');
  db.close();
  open();
  await runner.recover();
  expect(order).toEqual(['ended everything in p1', 'looked for m1']);
});

test('what the owner writes while Docker is still starting is delivered as soon as it runs', async () => {
  addAgent('qa');
  addAgent('backend');
  send('m1', 'backend');
  db.close();
  open();
  runner.hold(true);
  send('m2', 'qa');
  expect(sessions).toEqual([]);
  await runner.recover();
  expect(sessions).toEqual([]);
  runner.hold(false);
  expect(sessions.map((s) => [s.agent.id, s.received])).toEqual([['qa', ['m2']]]);
  expect(agents.get('backend').state).toBe('paused');
});

test('a new model and effort apply to a running agent right away, and to the next start', async () => {
  addAgent('qa');
  await runner.use('qa', { model: 'opus', effort: 'high' });
  expect(agents.get('qa')).toMatchObject({ model: 'opus', effort: 'high' });
  send('m1', 'qa');
  expect(sessions[0]!.agent).toMatchObject({ model: 'opus', effort: 'high' });
  await runner.use('qa', { model: 'haiku', effort: null });
  expect([sessions[0]!.chosen, agents.get('qa').model]).toEqual([[['haiku', null]], 'haiku']);
});

test('a model that Claude Code refuses is not saved', async () => {
  addAgent('qa'); send('m1', 'qa');
  sessions[0]!.refuses = true;
  await expect(runner.use('qa', { model: 'opus', effort: null })).rejects.toThrow(/not found/);
  expect(agents.get('qa').model).toBeNull();
});

test('what a session reports about its model and context is kept with the agent, and the rest is passed on', () => {
  addAgent('qa'); send('m1', 'qa');
  sessions[0]!.emit({ type: 'model', model: 'claude-opus-5-6' });
  sessions[0]!.emit({ type: 'context', used: 15_000, max: 200_000, parts: [] });
  sessions[0]!.emit({ type: 'limits', windows: [] });
  expect(agents.get('qa')).toMatchObject({ modelUsed: 'claude-opus-5-6', contextUsed: 15_000, contextMax: 200_000 });
  expect(learned).toEqual([['qa', 'context'], ['qa', 'limits']]);
});

test('an agent that is cleared starts again without its old memory, and gets what it had not read', async () => {
  addAgent('qa'); send('m1', 'qa');
  sessions[0]!.emit({ type: 'started', sessionId: 's-1' });
  sessions[0]!.readAll();
  send('m2', 'qa');
  sessions[0]!.emit({ type: 'context', used: 15_000, max: 200_000, parts: [] });
  await runner.clear('qa');
  await expect.poll(() => sessions.length).toBe(2);
  expect(sessions[0]!.closed).toBe(true);
  expect([sessions[1]!.agent.sessionId, sessions[1]!.received, sessions[1]!.carriedOn, agents.get('qa').contextUsed]).toEqual([null, ['m2'], 1, 0]);
});

test('clearing an idle or paused agent starts nothing by itself', async () => {
  addAgent('qa'); send('m1', 'qa'); sessions[0]!.emit({ type: 'started', sessionId: 's-1' }); sessions[0]!.readAll(); sessions[0]!.endTurn();
  await runner.clear('qa');
  expect([sessions.length, agents.get('qa').sessionId, agents.get('qa').state]).toEqual([1, null, 'idle']);
  await runner.pause('qa');
  await runner.clear('qa');
  expect([sessions.length, agents.get('qa').state]).toEqual([1, 'paused']);
});

test('what a cleared agent uses from then on is added to what it used before', async () => {
  addAgent('qa'); send('m1', 'qa');
  sessions[0]!.emit({ type: 'used', read: 500, written: 40, cost: 0.5 });
  sessions[0]!.emit({ type: 'used', read: 700, written: 50, cost: 0.75 });
  await runner.clear('qa');
  send('m2', 'qa');
  sessions.at(-1)!.emit({ type: 'used', read: 100, written: 10, cost: 0.25 });
  sessions.at(-1)!.emit({ type: 'used', read: 150, written: 12, cost: 0.5 });
  expect(agents.get('qa')).toMatchObject({ tokensRead: 850, tokensWritten: 62, cost: 1.25 });
});

test('use adds up when a session starts counting again, and an empty report in between changes nothing', () => {
  addAgent('qa'); send('m1', 'qa');
  const used = (read: number, written: number) => { sessions[0]!.emit({ type: 'used', read, written }); return agents.get('qa').tokensRead; };
  expect([used(500, 40), used(0, 0), used(600, 50), used(100, 5), used(130, 6)]).toEqual([500, 500, 600, 700, 730]);
});

test('stopping an agent that is just being paused waits until its process is gone', async () => {
  addAgent('qa');
  send('m1', 'qa');
  let isGone = false;
  sessions[0]!.finishClosing = new Promise((resolve) => { setTimeout(() => { isGone = true; resolve(); }, 30); });
  void runner.pause('qa');
  await runner.stop('qa');
  expect(isGone).toBe(true);
});

test('the answer to a question from a deleted chat is not posted', () => {
  addAgent('qa');
  send('m1', 'qa');
  sessions[0]!.readAll();
  runner.forgetChat('task-1');
  sessions[0]!.endTurn('It works');
  expect(messages.inbox('owner')).toEqual([]);
});

test('an answer that the owner deleted right away is not posted again', () => {
  addAgent('qa');
  send('m1', 'qa');
  sessions[0]!.readAll();
  messages.save({ id: 'answer', chat: 'task-1', from: 'qa', to: 'owner', text: 'It works' });
  messages.delete(['answer']);
  sessions[0]!.endTurn('I answered');
  expect(messages.inbox('owner')).toEqual([]);
});
