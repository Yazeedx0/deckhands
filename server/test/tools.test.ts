import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { z } from 'zod';
import { ActivityLog } from '../src/activity.ts';
import { AgentStore } from '../src/agents.ts';
import { AttentionList } from '../src/attention.ts';
import { BlockerStore } from '../src/blockers.ts';
import { openDatabase, type Database } from '../src/database.ts';
import { EventLog } from '../src/events.ts';
import { MessageStore } from '../src/messages.ts';
import { TaskEngine } from '../src/tasks.ts';
import { AgentTools, type DeliveryTools } from '../src/tools.ts';

let dir: string;
let db: Database;
let agents: AgentStore;
let messages: MessageStore;
let blockers: BlockerStore;
let attention: AttentionList;
let activity: ActivityLog;
let tasks: TaskEngine;
let tools: AgentTools;
let task: string;
let woken: string[];
let paused: string[];
let delivered: unknown[][];

const plan = { what: 'Export', why: 'Asked', risks: 'None', doneWhen: 'Tests pass', size: 'small' };
const prompt = { job: 'Build it', files: 'export.ts', workWith: 'qa', doneWhen: 'QA agrees' };
const call = async (agent: string, name: string, input: Record<string, unknown>) => {
  const tool = tools.for(agents.get(agent)).find((t) => t.name === name);
  if (!tool) throw new Error(`${agent} has no tool ${name}`);
  // As the SDK does it: what the tool didn't ask for never arrives.
  const result = await tool.handler(z.object(tool.inputSchema).parse(input), {});
  const [block] = result.content;
  return { failed: result.isError === true, text: block?.type === 'text' ? block.text : '' };
};
const has = (agent: string, name: string) => tools.for(agents.get(agent)).some((t) => t.name === name);
const id = (name: string) => `${task}/${name}`;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tools-'));
  db = openDatabase(join(dir, 'app.sqlite'));
  const events = new EventLog(db);
  agents = new AgentStore(db, events);
  messages = new MessageStore(db, events);
  blockers = new BlockerStore(db, events);
  attention = new AttentionList(db, events);
  activity = new ActivityLog(db, events, []);
  woken = []; paused = []; delivered = [];
  const wake = (agent: string) => { woken.push(agent); };
  tasks = new TaskEngine(db, { events, agents, messages, wake });
  const note = (what: string) => async (...args: unknown[]) => { delivered.push([what, ...args]); return `${what} ok`; };
  const delivery: DeliveryTools = { submit: note('submit'), addCommits: note('addCommits'), review: note('review') };
  tools = new AgentTools({
    db, agents, messages, blockers, attention, activity, tasks, delivery, wake,
    pause: async (agent) => { paused.push(agent); }, circleLimit: 4,
  });
  agents.create({ id: 'p1/main', project: 'p1', task: null, name: 'main', job: 'Lead', reviewer: false });
  task = tasks.start('p1', 'CSV', 'Add an export').id;
  tasks.proposePlan(task, plan, []);
  tasks.approvePlan(task, { maxAgents: 3, team: [
    { name: 'backend', job: 'Build', reviewer: false }, { name: 'qa', job: 'Test', reviewer: true },
  ] });
  woken = [];
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

test('a message to a teammate is saved under the real sender and delivered', async () => {
  await call(id('backend'), 'send_message', { to: 'qa', text: 'Ready to test' });
  expect(messages.inbox(id('qa'))).toMatchObject([{ chat: task, from: id('backend'), text: 'Ready to test' }]);
  expect(woken).toEqual([id('qa')]);
});

test('an agent can answer the owner', async () => {
  await call(id('qa'), 'send_message', { to: 'owner', text: 'I exported an empty project' });
  expect(messages.inbox('owner')).toMatchObject([{ from: id('qa'), text: 'I exported an empty project' }]);
  expect(woken).toEqual([]);
});

test('a message to nobody fails, and says who can be reached', async () => {
  const result = await call(id('backend'), 'send_message', { to: 'designer', text: 'hi' });
  expect(result.failed).toBe(true);
  expect(result.text).toMatch(/owner.*main.*qa/);
});

test('the main agent says which chat it means, and can answer in the project’s own chat', async () => {
  await call('p1/main', 'send_message', { chat: task, to: 'backend', text: 'Start with the query' });
  await call('p1/main', 'send_message', { chat: 'p1', to: 'owner', text: 'Hello' });
  expect(messages.inbox(id('backend'))[0]).toMatchObject({ chat: task, from: 'p1/main' });
  expect(messages.inbox('owner')[0]).toMatchObject({ chat: 'p1' });
});

test('the main agent can not reach into another project', async () => {
  agents.create({ id: 'p2/main', project: 'p2', task: null, name: 'main', job: 'Lead', reviewer: false });
  const result = await call('p2/main', 'send_message', { chat: task, to: 'backend', text: 'hi' });
  expect(result.failed).toBe(true);
  expect(messages.inbox(id('backend'))).toEqual([]);
});

test('a blocked agent is listed, and the blocking agent and main agent are told why', async () => {
  await call(id('qa'), 'report_blocked', { by: 'backend', reason: 'The export has no address yet' });
  expect(blockers.open(task)).toMatchObject([{ blocked: id('qa'), by: id('backend') }]);
  expect(messages.inbox(id('backend'))[0]?.text).toContain('The export has no address yet');
  expect(messages.inbox('p1/main')[0]?.text).toContain('The export has no address yet');
  await call(id('qa'), 'resolve_blocked', { by: 'backend' });
  expect(blockers.open(task)).toEqual([]);
});

test('an agent waiting for the owner is listed under what needs the owner', async () => {
  await call(id('qa'), 'report_blocked', { by: 'owner', reason: 'Which date format?' });
  expect(messages.inbox('owner')[0]?.text).toContain('Which date format?');
  expect(blockers.open(task)).toMatchObject([{ blocked: id('qa'), by: 'owner' }]);
});

test('agents blocking each other in a loop go to the owner at once', async () => {
  await call(id('qa'), 'report_blocked', { by: 'backend', reason: 'Need the address' });
  expect(attention.open()).toEqual([]);
  await call(id('backend'), 'report_blocked', { by: 'qa', reason: 'Need the test data' });
  expect(attention.open()).toMatchObject([{ kind: 'blocked-loop', about: task }]);
  await call(id('backend'), 'resolve_blocked', { by: 'qa' });
  expect(attention.open()).toEqual([]);
});

const chatter = async (count: number) => {
  for (let i = 0; i < count; i++) await call(id(i % 2 ? 'qa' : 'backend'), 'send_message', { to: i % 2 ? 'backend' : 'qa', text: `message ${i}` });
};

test('two agents going around in circles are paused, and nothing they wrote is lost', async () => {
  await chatter(4);
  expect(paused.toSorted()).toEqual([id('backend'), id('qa')]);
  expect(attention.open()).toMatchObject([{ kind: 'going-in-circles', about: task }]);
  expect(messages.inChat(task).filter((m) => m.text.startsWith('message'))).toHaveLength(4);
});

test('a word from the owner lets two agents continue their conversation', async () => {
  await chatter(3);
  messages.save({ id: 'o1', chat: task, from: 'owner', to: id('qa'), text: 'Keep going' });
  await chatter(3);
  expect(paused).toEqual([]);
});

test('after the owner resumes them, two agents get a fresh count', async () => {
  await chatter(4);
  paused = [];
  attention.clear('going-in-circles', task);
  await new Promise((resolve) => setTimeout(resolve, 5));
  await chatter(3);
  expect(paused).toEqual([]);
  await chatter(1);
  expect(paused).toHaveLength(2);
});

test('a new commit counts as progress', async () => {
  await chatter(3);
  activity.start(id('backend'), 't1', 'commit', 'git commit', '');
  activity.finish(id('backend'), 't1', true, '');
  await chatter(3);
  expect(paused).toEqual([]);
});

test('only the main agent can plan, write prompts, create agents, and open a PR', () => {
  for (const name of ['propose_plan_and_team', 'write_agent_prompt', 'create_agent', 'submit_for_pr', 'add_commits_to_pr']) {
    expect([name, has('p1/main', name), has(id('backend'), name)]).toEqual([name, true, false]);
  }
});

test('every teammate can record a review, because the owner can ask for one at any time', () => {
  expect([has(id('qa'), 'record_review'), has(id('backend'), 'record_review'), has('p1/main', 'record_review')]).toEqual([true, true, false]);
});

test('the main agent creates an agent by itself while there is room, and waits when there is not', async () => {
  const first = await call('p1/main', 'create_agent', { task, name: 'docs', job: 'Write the guide', reviewer: false, prompt });
  expect(first.text).toMatch(/started/);
  const second = await call('p1/main', 'create_agent', { task, name: 'security', job: 'Check it', reviewer: true, prompt });
  expect(second.text).toMatch(/owner/);
  expect(agents.inTask(task).map((a) => a.name)).toEqual(['backend', 'qa', 'docs']);
});

test('a refused step comes back as an explanation the agent can act on', async () => {
  const result = await call('p1/main', 'propose_plan_and_team', { task, plan, team: [] });
  expect(result).toEqual({ failed: true, text: 'The plan is already approved' });
});

test('a blocked message can be told apart from ordinary ones', async () => {
  await call(id('qa'), 'report_blocked', { by: 'backend', reason: 'No address yet' });
  await call(id('qa'), 'send_message', { to: 'backend', text: 'By the way' });
  expect(messages.inbox(id('backend')).slice(0, 2).map((m) => m.id.startsWith('blocked:'))).toEqual([false, true]);
});

test('a plan can name the tasks that should come after it', async () => {
  const next = tasks.start('p1', 'Big one', 'Rebuild reports').id;
  await call('p1/main', 'propose_plan_and_team', { task: next, plan: { ...plan, later: ['Charts', 'Emails'] }, team: [] });
  expect(tasks.get(next).plan?.later).toEqual(['Charts', 'Emails']);
});
