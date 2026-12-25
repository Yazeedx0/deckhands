import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { Agent, Effort } from '../src/agents.ts';
import type { Learned } from '../src/claude-info.ts';
import { openDatabase, type Database } from '../src/database.ts';
import type { AgentSession, SessionEvent } from '../src/runner.ts';
import { Workspace, type SessionParts } from '../src/workspace.ts';

type Fake = AgentSession & { agent: Agent; received: string[]; commands: string[]; chosen?: (string | null)[]; closed: boolean; emit: (e: SessionEvent) => void };
let dir: string;
let db: Database;
let workspace: Workspace;
let sessions: Fake[];
let given: SessionParts;
let made: string[];
let secrets: Map<string, string>;
let project: string;
let outside: { remote: string; onFolder: { commit: string; conflicts: boolean; merged: boolean; blocked?: string }; failDelete?: boolean; containerStarts: number; hasCode: boolean; failCopy: boolean; copying: Promise<void> | undefined; token: string | undefined; renewed?: string; renewals: number; log: string[]; offers?: Learned };

const open = () => {
  db = openDatabase(join(dir, 'app.sqlite'));
  sessions = [];
  workspace = new Workspace({
    db,
    secrets: { get: (n) => secrets.get(n), set: (n, v) => { secrets.set(n, v); }, claudeToken: () => outside.token, renewClaudeLogin: async () => { outside.renewals++; if (outside.renewed) outside.token = outside.renewed; } },
    containers: { ensure: async () => { outside.containerStarts++; } },
    repositories: {
      connect: async (_p, remote) => { outside.log.push(`connect ${remote}`); },
      add: async (_p, remote) => { outside.log.push(remote.startsWith('/hub/') ? 'add from folder' : 'add'); await outside.copying; if (outside.failCopy) throw new Error('no network'); }, hasCode: async () => outside.hasCode,
      putBack: async (_p, tasks) => { outside.log.push(`put back ${tasks.length}`); outside.hasCode = true; }, open: async () => {}, refresh: async () => { outside.log.push('refresh'); }, takeOut: async () => outside.onFolder.commit || undefined,
      workingCopy: async (_p, task, agent) => { made.push(`${task}/${agent}`); return ''; },
      deleteTask: async (_p, task) => { if (outside.failDelete) throw new Error('Docker is not running'); outside.log.push(`delete ${task}`); },
      push: async (_p, _t, options) => { outside.log.push(`push, allowed ${options?.allowed ?? 'nothing'}`); return outside.onFolder.commit ? { result: 'pushed', commit: outside.onFolder.commit } : { result: 'nothing' }; }, bringIn: async () => {}, defaultBranch: () => 'main',
      defaultCommit: async () => 'c', mergeBase: async () => 'c', authors: async () => ({}), pathOf: () => dir,
    },
    github: { stateOf: async () => 'open', open: async () => ({ number: 1, url: 'u' }), read: async () => { throw new Error('offline'); }, whoAmI: async () => 'yaz', approvalsNeeded: async () => 1 },
    localHub: {
      remoteOf: (id) => `/hub/${id}`, take: async () => { outside.log.push('take'); return { notes: ['.env stays out'] }; },
      stateOf: async () => (outside.onFolder.merged ? 'merged' : 'open'), conflicts: async () => outside.onFolder.conflicts,
      forget: async (_p, task) => { outside.log.push(`forget ${task}`); },
      put: async (_p, path, task, commit) => {
        if (outside.onFolder.blocked) throw new Error(outside.onFolder.blocked);
        if (outside.onFolder.conflicts) return { result: 'conflicts', files: ['a.ts'] };
        outside.log.push(`put ${commit} of ${task} in ${path}`); outside.onFolder.merged = true;
        return { result: 'done' };
      },
    },
    inspect: async () => ({ remote: outside.remote, notes: outside.remote ? ['2 commits are not on GitHub yet'] : [] }),
    makeChecks: () => async () => [],
    makeSessions: (parts) => {
      given = parts;
      return { ...(outside.offers && { offers: async () => outside.offers }), endLeftovers: async () => {}, wasReceived: async () => false, start: (agent, emit) => {
        const fake: Fake = { agent, emit, received: [], closed: false, send(m) { this.received.push(m.text); if (m.command) this.commands.push(m.command); }, carryOn() {}, commands: [], async use({ model, effort }) { this.chosen = [model, effort]; }, async close() { this.closed = true; } };
        sessions.push(fake);
        return fake;
      } };
    },
    settings: { maxOpenAgents: 5, circleLimit: 10, maxTries: 3, blockedMinutes: 10 },
  });
};
const running = (name: string) => expect.poll(() => sessions.find((s) => s.agent.name === name && !s.closed)).toBeTruthy()
  .then(() => sessions.findLast((s) => s.agent.name === name)!);
const plan = { what: 'x', why: 'x', risks: 'x', doneWhen: 'x', size: 'x' };
const prompt = { job: 'Build', files: 'a', workWith: 'qa', doneWhen: 'done' };
/** A task with a team that has been started. */
const teamAtWork = async () => {
  const { id } = await workspace.startTask(project, 'Add a CSV export');
  workspace.tasks.proposePlan(id, plan, []);
  workspace.tasks.approvePlan(id, { maxAgents: 2, team: [{ name: 'backend', job: 'Build', reviewer: false }, { name: 'qa', job: 'Test', reviewer: true }] });
  for (const name of ['backend', 'qa']) workspace.tasks.writePrompt(id, name, prompt);
  workspace.tasks.startAgents(id);
  await running('backend'); await running('qa');
  return id;
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'workspace-'));
  secrets = new Map(); made = [];
  outside = { remote: 'git@github.com:yaz/shop.git', onFolder: { commit: '', conflicts: false, merged: false }, containerStarts: 0, hasCode: true, failCopy: false, token: 'token-123456', renewals: 0, log: [], copying: undefined };
  open();
  project = (await workspace.addProject('/Users/yaz/shop')).project.id;
  await workspace.ready(project);
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

test('adding a project gives it a main agent, and tells the owner about unpushed work', async () => {
  const added = await workspace.addProject('/Users/yaz/shop two');
  await workspace.ready(added.project.id);
  expect(workspace.state().projects.find((p) => p.id === added.project.id)?.notes).toEqual([
    '2 commits are not on GitHub yet', 'GitHub asks for 1 approval from someone else before you can merge',
  ]);
  expect(workspace.state().projects.find((p) => p.id === added.project.id)).toMatchObject({ name: 'shop two', repository: 'yaz/shop', state: 'ready' });
  expect(workspace.state().agents.map((a) => a.id)).toContain(`${added.project.id}/main`);
});

test('a message without a mention goes to the main agent, in the project’s own chat', async () => {
  workspace.sendFromOwner({ id: 'o1', chat: project, text: 'What does this project do?', now: false });
  expect((await running('main')).received).toEqual(['What does this project do?']);
});

test('a mention goes to that agent, and its answer comes back to the owner', async () => {
  const task = await teamAtWork();
  workspace.sendFromOwner({ id: 'o1', chat: task, text: '@qa how did you find that?', now: false });
  const qa = await running('qa');
  expect(qa.received.at(-1)).toBe('@qa how did you find that?');
  qa.emit({ type: 'read', messageId: 'start:' + qa.agent.id });
  qa.emit({ type: 'read', messageId: 'o1/qa' });
  qa.emit({ type: 'turn-ended', text: 'I exported an empty project.' });
  expect(workspace.state().unread).toEqual({ [task]: 1 });
});

test('one message to two agents reaches both', async () => {
  const task = await teamAtWork();
  workspace.sendFromOwner({ id: 'o1', chat: task, text: '@backend @qa please agree on a name', now: false });
  for (const name of ['backend', 'qa']) expect((await running(name)).received.at(-1)).toContain('agree on a name');
});

test('a mention of someone who isn’t there is refused before anything is sent', async () => {
  const task = await teamAtWork();
  expect(() => workspace.sendFromOwner({ id: 'o1', chat: task, text: '@qa and @designer hi', now: false })).toThrow(/designer/);
  expect(workspace.messages.inChat(task).filter((m) => m.from === 'owner' && m.text.includes('designer'))).toEqual([]);
});

test('an agent that has not started can not be woken by a message', async () => {
  const { id } = await workspace.startTask(project, 'Add an export');
  workspace.tasks.proposePlan(id, plan, []);
  workspace.tasks.approvePlan(id, { maxAgents: 1, team: [{ name: 'qa', job: 'Test', reviewer: true }] });
  expect(() => workspace.sendFromOwner({ id: 'o1', chat: id, text: '@qa hi', now: false })).toThrow(/not started/);
});

test('each agent gets its own copy of the code before it starts', async () => {
  const task = await teamAtWork();
  expect(made).toEqual(expect.arrayContaining([`${task}/main`, `${task}/backend`, `${task}/qa`]));
});

test('agents get ports of their own and the project’s values, but never another Claude login', async () => {
  workspace.setProjectValues(project, { API_URL: 'http://test', ANTHROPIC_API_KEY: 'sk-other', CLAUDE_CODE_OAUTH_TOKEN: 'x' });
  await teamAtWork();
  const [backend, qa] = ['backend', 'qa'].map((n) => given.environment(sessions.find((s) => s.agent.name === n)!.agent));
  expect(backend).toMatchObject({ API_URL: 'http://test' });
  expect(backend!.PORT).not.toBe(qa!.PORT);
  expect(Object.keys(backend!).filter((k) => /ANTHROPIC|CLAUDE/.test(k))).toEqual([]);
});

test('secrets never reach the saved chat, wherever they come from', async () => {
  workspace.setProjectValues(project, { DB_PASSWORD: 'hunter2-long' });
  workspace.sendFromOwner({ id: 'o1', chat: project, text: 'The password is hunter2-long and token-123456', now: false });
  expect(workspace.messages.inChat(project)[0]!.text).toBe('The password is [secret] and [secret]');
});

test('a second task waits until the first has a PR', async () => {
  await workspace.startTask(project, 'First');
  await expect(workspace.startTask(project, 'Second')).rejects.toThrow(/First/);
});

test('cancelling a task stops its agents, and another task can start', async () => {
  const task = await teamAtWork();
  await workspace.cancelTask(task);
  expect(workspace.state().agents.filter((a) => a.task === task).map((a) => a.state)).toEqual(['stopped', 'stopped']);
  await workspace.startTask(project, 'Next');
});

test('after a restart nothing runs until the owner resumes everyone, and nothing is lost', async () => {
  const task = await teamAtWork();
  const before = workspace.messages.inChat(task).map((m) => m.id);
  db.close();
  open();
  await workspace.recover();
  expect(sessions).toEqual([]);
  expect(workspace.messages.inChat(task).map((m) => m.id)).toEqual(before);
  expect(workspace.state().agents.filter((a) => a.task === task).map((a) => a.state)).toEqual(['paused', 'paused']);
  workspace.resumeAll();
  await running('backend'); await running('qa');
});

test('instructions tell each agent who it is, where it works, and how to talk', async () => {
  const task = await teamAtWork();
  const text = given.instructions(sessions.find((s) => s.agent.name === 'backend')!.agent);
  for (const part of ['backend', `/workspace/agents/${task}/backend`, `work/${task}/backend`, 'send_message', 'report_blocked']) expect(text).toContain(part);
  const main = given.instructions(workspace.state().agents.find((a) => a.name === 'main')!);
  for (const part of ['propose_plan_and_team', 'write_agent_prompt', 'create_agent', 'submit_for_pr']) expect(main).toContain(part);
});

test('when the owner decides something the main agent waits for, it is told', async () => {
  const task = await teamAtWork();
  const last = () => workspace.messages.inChat(task).at(-1)!;
  workspace.keepTrying(task);
  expect(last()).toMatchObject({ from: 'app', to: `${project}/main`, text: expect.stringMatching(/try again/) });
  workspace.setReviewer(`${task}/qa`, false);
  expect(last()).toMatchObject({ from: 'app', to: `${project}/main`, text: expect.stringMatching(/qa no longer has to agree/) });
  workspace.setReviewer(`${task}/qa`, true);
  expect(last().text).toMatch(/qa must agree/);
});

test('agents that were paused for going in circles continue when the owner writes to one of them', async () => {
  const task = await teamAtWork();
  const say = (from: string, to: string, text: string) => {
    const agent = workspace.state().agents.find((a) => a.id === `${task}/${from}`)!;
    return given.tools(agent).find((t) => t.name === 'send_message')!.handler({ to, text }, {});
  };
  for (let i = 0; i < 5; i++) { await say('qa', 'backend', `no ${i}`); await say('backend', 'qa', `yes ${i}`); }
  const states = () => workspace.state().agents.filter((a) => a.task === task).map((a) => a.state);
  await expect.poll(states).toEqual(['paused', 'paused']);
  expect(workspace.state().needsYou.map((n) => n.kind)).toEqual(['going-in-circles']);
  workspace.sendFromOwner({ id: 'o1', chat: task, text: '@qa use the first version', now: false });
  await expect.poll(states).toEqual(['working', 'working']);
  expect(workspace.state().needsYou).toEqual([]);
  await expect.poll(() => sessions.findLast((s) => s.agent.name === 'qa')!.received).toContain('@qa use the first version');
});

test('writing to an agent the owner paused does not resume it', async () => {
  const task = await teamAtWork();
  await workspace.pause(`${task}/qa`);
  workspace.sendFromOwner({ id: 'o1', chat: task, text: '@qa for later', now: false });
  expect(workspace.state().agents.find((a) => a.id === `${task}/qa`)!.state).toBe('paused');
});

test('a problem that stops all agents is announced when it appears and when it is gone', async () => {
  const before = workspace.events.last();
  workspace.reportProblem('Docker is not running.');
  workspace.reportProblem('Docker is not running.');
  expect(workspace.state().problem).toBe('Docker is not running.');
  expect(workspace.events.after(before)).toHaveLength(1);
  await workspace.recover();
  expect(workspace.state().problem).toBeUndefined();
  expect(workspace.events.after(before)).toHaveLength(2);
});

const agentOf = (id: string) => workspace.state().agents.find((a) => a.id === id)!;

test('a new task starts the container first, because it is off after the Mac restarts', async () => {
  outside.containerStarts = 0;
  await workspace.startTask(project, 'Add an export');
  expect(outside.containerStarts).toBeGreaterThan(0);
});

test('a project that was still being prepared when the app closed is prepared again', async () => {
  outside.copying = new Promise(() => {});
  const { id } = (await workspace.addProject('/Users/yaz/second')).project;
  expect(workspace.state().projects.at(-1)!.state).toBe('preparing');
  outside.copying = undefined;
  db.close();
  open();
  await workspace.recover();
  await workspace.ready(id);
  expect(workspace.state().projects.at(-1)).toMatchObject({ id, state: 'ready' });
});

test('a project added while Docker is still starting waits, and then gets ready by itself', async () => {
  workspace.reportProblem('Getting Docker ready');
  outside.log = [];
  const { id } = (await workspace.addProject('/Users/yaz/second')).project;
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  expect([outside.log, workspace.state().projects.at(-1)!.state]).toEqual([[], 'preparing']);
  await expect(workspace.startTask(project, 'Too early')).rejects.toThrow(/Getting Docker ready/);
  await workspace.recover();
  await workspace.ready(id);
  expect(workspace.state().projects.at(-1)!.state).toBe('ready');
});

test('when Docker lost a project’s files, they are put back, the owner is told, and agents start fresh knowing their job', async () => {
  const task = await teamAtWork();
  const qa = await running('qa');
  qa.emit({ type: 'started', sessionId: 's-old' });
  qa.emit({ type: 'read', messageId: `start:${task}/qa` });
  await workspace.pause(`${task}/qa`);
  outside.hasCode = false; outside.log = [];
  workspace.resume(`${task}/qa`);
  await expect.poll(() => sessions.filter((s) => s.agent.name === 'qa')).toHaveLength(2);
  const fresh = sessions.findLast((s) => s.agent.name === 'qa')!.agent;
  expect([outside.log, fresh.sessionId]).toEqual([['put back 1'], null]);
  expect(given.instructions(fresh)).toContain('Your job: Build');
  expect(workspace.state().projects[0]!.notes.join()).toMatch(/deleted from Docker/);
  expect(workspace.messages.inChat(task).at(-1)).toMatchObject({ from: 'app', to: `${project}/main`, text: expect.stringMatching(/deleted from Docker/) });
});

test('main is told that its memory is gone, also when no task is open, but a new main is not', async () => {
  workspace.sendFromOwner({ id: 'o1', chat: project, text: 'What does this project do?', now: false });
  const main = await running('main');
  expect(given.instructions(agentOf(main.agent.id))).not.toMatch(/memory of it is gone/);
  main.emit({ type: 'started', sessionId: 's-old' });
  main.emit({ type: 'read', messageId: 'o1/main' });
  expect(given.instructions(agentOf(main.agent.id))).not.toMatch(/memory of it is gone/);
  await workspace.pause(main.agent.id);
  outside.hasCode = false;
  workspace.resume(main.agent.id);
  await expect.poll(() => sessions.filter((s) => s.agent.name === 'main')).toHaveLength(2);
  expect(given.instructions(sessions.findLast((s) => s.agent.name === 'main')!.agent)).toMatch(/memory of it is gone.*task_info/);
});

test('an agent that remembers its work is not told its job again', async () => {
  const task = await teamAtWork();
  const qa = await running('qa');
  qa.emit({ type: 'started', sessionId: 's-1' });
  qa.emit({ type: 'read', messageId: `start:${task}/qa` });
  expect(given.instructions(agentOf(`${task}/qa`))).not.toContain('Your job: Build');
});

test('the state says which agents are in the middle of a step', async () => {
  const task = await teamAtWork();
  const qa = `${task}/qa`;
  given.activity.start(qa, 's1', 'command', 'npm test', '{}');
  expect(workspace.state().inStep).toEqual([qa]);
  given.activity.finish(qa, 's1', true, 'ok');
  expect(workspace.state().inStep).toEqual([]);
  given.activity.start(qa, 's2', 'command', 'npm test', '{}');
  await workspace.pause(qa);
  expect(workspace.state().inStep).toEqual([]);
});

test('a Claude login that is saved while the app runs is hidden in logs from then on', async () => {
  outside.token = 'a-new-token-987';
  await teamAtWork();
  given.token();
  given.activity.start(`${project}/main`, 's1', 'command', 'env', 'CLAUDE_CODE_OAUTH_TOKEN=a-new-token-987');
  expect(workspace.activity.of(`${project}/main`)[0]!.input).toBe('CLAUDE_CODE_OAUTH_TOKEN=[secret]');
});

test('the Claude login is renewed before an agent starts, and the old one stays hidden in logs', async () => {
  outside.renewed = 'renewed-token-1';
  workspace.sendFromOwner({ id: 'o1', chat: project, text: 'Hello', now: false });
  await running('main');
  expect(outside.renewals).toBe(1);
  expect(given.token()).toBe('renewed-token-1');
  given.activity.start(`${project}/main`, 's1', 'command', 'env', 'A=token-123456 B=renewed-token-1');
  expect(workspace.activity.of(`${project}/main`)[0]!.input).toBe('A=[secret] B=[secret]');
});

test('when the owner stops an agent, nobody keeps waiting for it', async () => {
  const task = await teamAtWork();
  const use = (name: string, tool: string, input: Record<string, unknown>) => given.tools(agentOf(`${task}/${name}`)).find((t) => t.name === tool)!.handler(input, {});
  await use('qa', 'report_blocked', { by: 'backend', reason: 'No export yet' });
  await use('backend', 'report_blocked', { by: 'qa', reason: 'No test data' });
  expect(workspace.state().needsYou.map((n) => n.kind)).toEqual(['blocked-loop']);
  await workspace.stop(`${task}/backend`);
  expect([workspace.state().blockers, workspace.state().needsYou]).toEqual([[], []]);
  const told = workspace.messages.inChat(task).filter((m) => m.from === 'app' && m.text.includes('The owner stopped backend')).map((m) => m.to);
  expect(told.toSorted()).toEqual([`${task}/qa`, `${project}/main`].toSorted());
});

test('an agent that must agree from now on is told so itself', async () => {
  const task = await teamAtWork();
  workspace.setReviewer(`${task}/backend`, true);
  expect(workspace.messages.inbox(`${task}/backend`)[0]).toMatchObject({ from: 'app', text: expect.stringMatching(/record_review/) });
});

test('checks that were running when the app closed run again after the next start', async () => {
  const task = await teamAtWork();
  db.prepare('INSERT INTO deliveries (task, running) VALUES (?, 1)').run(task);
  db.close();
  open();
  await workspace.recover();
  await workspace.delivery.settled(task);
  expect(workspace.messages.inChat(task).at(-1)!.text).toMatch(/no commits/);
});

const MODELS = [
  { value: 'default', id: 'claude-sonnet-5-6', name: 'Sonnet 5.6', description: '', efforts: ['low', 'high'] as Effort[] },
  { value: 'opus', id: 'claude-opus-5-6', name: 'Opus 5.6', description: '', efforts: ['low', 'high', 'max'] as Effort[] },
];
/** Main has run, so the app knows what Claude Code offers. */
const known = async () => {
  workspace.sendFromOwner({ id: 'hello', chat: project, text: 'Hello', now: false });
  const main = await running('main');
  main.emit({ type: 'offers', models: MODELS, commands: ['compact', 'context', 'loop'].map((name) => ({ name, hint: '', description: '' })) });
  return main;
};

test('the owner chooses model and effort, and only from what exists', async () => {
  const main = await known();
  await workspace.use([main.agent.id], { model: 'opus', effort: 'max' });
  expect([main.chosen, agentOf(main.agent.id).model, agentOf(main.agent.id).effort]).toEqual([['opus', 'max'], 'opus', 'max']);
  await expect(workspace.use([main.agent.id], { model: 'gpt', effort: null })).rejects.toThrow(/gpt/);
  await expect(workspace.use([main.agent.id], { model: null, effort: 'max' })).rejects.toThrow(/max/);
  expect(workspace.state().models).toEqual(MODELS);
});

test('new agents get main’s model and effort, unless the owner chose something else for them', async () => {
  const main = await known();
  await workspace.use([main.agent.id], { model: 'opus', effort: 'high' });
  const { id } = await workspace.startTask(project, 'Add a CSV export');
  workspace.tasks.proposePlan(id, plan, []);
  workspace.tasks.approvePlan(id, { maxAgents: 3, team: [{ name: 'backend', job: 'Build', reviewer: false }, { name: 'qa', job: 'Test', reviewer: true, model: null, effort: 'low' }] });
  expect(workspace.state().agents.filter((a) => a.task === id).map((a) => [a.name, a.model, a.effort])).toEqual([['backend', 'opus', 'high'], ['qa', null, 'low']]);
});

test('a command reaches the agent as a command, and its answer comes back to the owner', async () => {
  const main = await known();
  main.emit({ type: 'read', messageId: 'hello/main' }); main.emit({ type: 'turn-ended', text: 'Hi' });
  workspace.sendFromOwner({ id: 'o1', chat: project, text: '/context', now: false });
  expect(main.commands).toEqual(['/context']);
  main.emit({ type: 'read', messageId: 'o1/main' }); main.emit({ type: 'turn-ended', text: '16k of 1m' });
  expect(workspace.messages.inChat(project).at(-1)).toMatchObject({ from: main.agent.id, to: 'owner', text: '16k of 1m' });
  expect(() => workspace.sendFromOwner({ id: 'o2', chat: project, text: '/loop 5m', now: false })).toThrow(/loop/);
  workspace.sendFromOwner({ id: 'o3', chat: project, text: '/api/users is slow', now: false });
  expect(main.commands).toHaveLength(1);
});

test('only the owner’s messages can be commands', async () => {
  const main = await known();
  await given.tools(main.agent).find((t) => t.name === 'send_message')!.handler({ chat: project, to: 'owner', text: '/compact' }, {});
  expect(workspace.messages.inChat(project).at(-1)).toMatchObject({ text: '/compact', command: null });
});

test('a cleared agent is told its job again', async () => {
  const task = await teamAtWork();
  const qa = await running('qa');
  qa.emit({ type: 'started', sessionId: 's-1' });
  qa.emit({ type: 'read', messageId: `start:${task}/qa` });
  await workspace.clear(`${task}/qa`);
  await expect.poll(() => sessions.filter((s) => s.agent.name === 'qa')).toHaveLength(2);
  expect(given.instructions(sessions.findLast((s) => s.agent.name === 'qa')!.agent)).toContain('Your job: Build');
});

test('models can be chosen before any agent has run', async () => {
  outside.offers = { type: 'offers', models: MODELS, commands: [] };
  open();
  await workspace.recover();
  await expect.poll(() => workspace.state().models).toEqual(MODELS);
  expect(sessions).toHaveLength(0);
});

test('a command goes only to the agents before it, whoever it mentions after that', async () => {
  const task = await teamAtWork();
  workspace.sendFromOwner({ id: 'o1', chat: task, text: '@qa /compact keep what @backend said', now: false });
  expect(workspace.messages.inChat(task).filter((m) => m.command)).toMatchObject([{ to: `${task}/qa`, command: '/compact keep what @backend said' }]);
});

test('choosing only an effort for a new agent keeps main’s model, and an impossible pair is refused before anyone is created', async () => {
  const main = await known();
  await workspace.use([main.agent.id], { model: 'opus', effort: 'high' });
  const { id } = await workspace.startTask(project, 'Add a CSV export');
  workspace.tasks.proposePlan(id, plan, []);
  const approve = (more: object) => workspace.tasks.approvePlan(id, { maxAgents: 1, team: [{ name: 'qa', job: 'Test', reviewer: true, ...more }] });
  expect(() => approve({ model: null, effort: 'max' })).toThrow(/max/);
  approve({ effort: 'max' });
  expect(workspace.state().agents.at(-1)).toMatchObject({ name: 'qa', model: 'opus', effort: 'max' });
});

test('a change of only the model or only the effort leaves the other as it is, unless the new model lacks it', async () => {
  const main = await known();
  await workspace.use([main.agent.id], { model: 'opus' });
  await workspace.use([main.agent.id], { effort: 'max' });
  expect(agentOf(main.agent.id)).toMatchObject({ model: 'opus', effort: 'max' });
  await workspace.use([main.agent.id], { model: 'default' });
  expect(agentOf(main.agent.id)).toMatchObject({ model: null, effort: null });
});

const everything = () => JSON.stringify((db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map(({ name }) => db.prepare(`SELECT * FROM "${name}"`).all()));

test('a deleted task leaves nothing behind: no chat, no agents, no code, and main knows', async () => {
  const id = await teamAtWork();
  const [backend, main] = [await running('backend'), await running('main')];
  given.activity.note(`${id}/backend`, 's1', 'note', 'Working', 'Working on the export');
  workspace.sendFromOwner({ id: 'q', chat: id, text: 'How is it going?', now: false });
  main.emit({ type: 'read', messageId: 'q/main' });
  await workspace.deleteTask(id);

  expect(backend.closed).toBe(true);
  expect(workspace.state().tasks).toEqual([]);
  expect(workspace.state().agents.map((a) => a.name)).toEqual(['main']);
  await expect.poll(() => outside.log).toContain(`delete ${id}`);
  await expect.poll(everything).not.toContain(id);
  expect(everything()).not.toMatch(/Working on the export|How is it going/);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  expect(main.received.at(-1)).toContain('The owner deleted the task "Add a CSV export"');

  // An answer that is still on its way has nowhere to go, and another task can start.
  main.emit({ type: 'turn-ended', text: 'It is going well' });
  expect(everything()).not.toContain('going well');
  await workspace.startTask(project, 'Another one');
});

test('deleting a finished task doesn’t bother main', async () => {
  const id = await teamAtWork();
  await workspace.cancelTask(id);
  const before = workspace.messages.inChat(project).length;
  await workspace.deleteTask(id);
  expect(workspace.messages.inChat(project)).toHaveLength(before);
  await expect(workspace.deleteTask(id)).rejects.toThrow('There is no task');
});

test('code that can’t be deleted now is deleted after the next start', async () => {
  const id = await teamAtWork();
  outside.failDelete = true;
  await workspace.deleteTask(id);
  expect(workspace.state().tasks).toEqual([]);
  await workspace.shutDown(); db.close();
  outside.failDelete = false;
  open();
  await workspace.recover();
  await expect.poll(() => outside.log.filter((l) => l === `delete ${id}`)).toHaveLength(1);
  await expect.poll(everything).not.toContain(id);
});

test('the owner deletes messages, also all of a chat, and an agent’s own copy of its answer goes too', async () => {
  workspace.sendFromOwner({ id: 'a', chat: project, text: 'Hello', now: false });
  const main = await running('main');
  main.emit({ type: 'read', messageId: 'a/main' });
  given.activity.note(`${project}/main`, 's1', 'note', 'Hi', 'Hi there');
  given.activity.note(`${project}/main`, 's2', 'note', 'Other', 'Something else');
  main.emit({ type: 'turn-ended', text: 'Hi there' });
  const answer = workspace.messages.inChat(project).at(-1)!;
  const heard: unknown[] = [];
  workspace.events.listen((e) => { if (e.kind === 'deleted') heard.push(e.data); });
  const note = workspace.activity.of(`${project}/main`).find((a) => a.input === 'Hi there')!;
  workspace.deleteMessages([answer.id]);
  expect(heard).toEqual([{ messages: [answer.id], activity: [note.id] }]);
  expect(workspace.messages.inChat(project).map((m) => m.text)).toEqual(['Hello']);
  expect(workspace.activity.of(`${project}/main`).map((a) => a.input)).toEqual(['Something else']);
  workspace.deleteChatMessages(project);
  expect(workspace.messages.inChat(project)).toEqual([]);
  expect(everything()).not.toMatch(/Hello|Hi there/);
});

test('an agent whose prompt was deleted from the chat can’t be started twice, and still gets it after its memory is cleared', async () => {
  const id = await teamAtWork();
  const backend = await running('backend');
  backend.emit({ type: 'read', messageId: `start:${id}/backend` });
  workspace.deleteChatMessages(id);
  expect(workspace.tasks.toStart(id)).toEqual([]);
  db.exec(`UPDATE agents SET session_id = NULL`);
  expect(given.instructions(workspace.state().agents.find((a) => a.name === 'backend')!)).toContain('Your job: Build');
});

test('deleting a chat’s messages leaves what agents still have to read, and a prompt can’t be taken away before it is read', async () => {
  const id = await teamAtWork();
  await running('backend');
  const prompt = workspace.messages.inChat(id).find((m) => m.id === `start:${id}/backend`)!;
  expect(() => workspace.deleteMessages([prompt.id])).toThrow('backend has not read its prompt yet');
  workspace.deleteChatMessages(id);
  const left = workspace.messages.inChat(id);
  expect(left.map((m) => m.id)).toContain(prompt.id);
  expect(left.every((m) => m.state === 'waiting' && m.to !== 'owner')).toBe(true);
  expect(() => workspace.deleteChatMessages('nowhere')).toThrow('There is no');
});

test('deleting a task leaves every other agent its own ports', async () => {
  const first = await teamAtWork();
  await workspace.cancelTask(first);
  const second = await teamAtWork();
  const portsOf = () => workspace.state().agents.filter((a) => a.task === second).map((a) => given.environment(a).PORT);
  const before = portsOf();
  await workspace.deleteTask(first);
  expect(portsOf()).toEqual(before);
});

const C = 'c'.repeat(40);
/** A project that is not on GitHub, with a task whose PR is open. */
const localReview = async () => {
  outside.remote = '';
  project = (await workspace.addProject('/code/notes')).project.id;
  await workspace.ready(project);
  outside.log.length = 0;
  const id = await teamAtWork();
  workspace.setReviewer(`${id}/qa`, false);
  outside.onFolder.commit = C;
  await workspace.delivery.submit(id, { title: 'Export', summary: 'S', readFirst: [] });
  await workspace.delivery.settled(id);
  return id;
};

test('a project that is not on GitHub is copied from its folder, and the owner hears what stays out', async () => {
  outside.remote = '';
  outside.log.length = 0;
  const { project: notes } = await workspace.addProject('/code/notes');
  await workspace.ready(notes.id);
  expect(outside.log).toEqual(['take', 'add from folder']);
  expect(workspace.state().projects.at(-1)).toMatchObject({ name: 'notes', repository: '', state: 'ready', notes: ['.env stays out'] });
  outside.log.length = 0;
  await workspace.startTask(notes.id, 'Add a CSV export');
  // Tasks start from the folder as it is now.
  expect(outside.log.slice(0, 2)).toEqual(['take', 'refresh']);
  await running('main');
  expect(given.instructions(sessions.at(-1)!.agent)).toContain('not on GitHub');
});

test('without GitHub, the owner reads the PR in the app and puts exactly that commit into the folder', async () => {
  const id = await localReview();
  expect(workspace.state().pullRequests).toMatchObject([{ task: id, number: 1, url: '', commit: C }]);
  expect(outside.log).toContain(`push, allowed ${C}`);
  expect(workspace.messages.inChat(id).at(-1)!.text).not.toMatch(/GitHub|undefined|: \./);
  await expect(workspace.putIntoFolder(id, 'd'.repeat(40))).rejects.toThrow('newer');
  expect(outside.log.some((l) => l.startsWith('put'))).toBe(false);

  await workspace.putIntoFolder(id, C);
  expect(outside.log).toContain(`put ${C} of ${id} in /code/notes`);
  expect(workspace.tasks.get(id).state).toBe('merged');
  expect(workspace.state().agents.filter((a) => a.task === id).every((a) => a.state === 'stopped')).toBe(true);
  await expect(workspace.putIntoFolder(id, C)).rejects.toThrow('already');
  // Its next task is number 2, not 1 again.
  const second = await teamAtWork();
  workspace.setReviewer(`${second}/qa`, false);
  await workspace.delivery.submit(second, { title: 'B', summary: 'S', readFirst: [] });
  await workspace.delivery.settled(second);
  expect(workspace.delivery.pullRequest(second)?.number).toBe(2);
});

test('if the folder changed in the same places, main is asked once to combine both, and nothing is merged', async () => {
  const id = await localReview();
  outside.onFolder.conflicts = true;
  for (let i = 0; i < 2; i++) await expect(workspace.putIntoFolder(id, C)).rejects.toThrow(/a\.ts.*main/i);
  expect(workspace.messages.inChat(id).filter((m) => m.text.includes('conflicts'))).toHaveLength(1);
  expect(workspace.tasks.get(id).state).toBe('in-review');
});

test('deleting a task that is not on GitHub also deletes its branch, because nobody else has it', async () => {
  const id = await localReview();
  await workspace.deleteTask(id);
  await expect.poll(() => outside.log).toContain(`forget ${id}`);
  await expect.poll(everything).not.toContain(id);
});

test('work that reached the folder right before a crash counts as merged after the next start', async () => {
  const id = await localReview();
  outside.onFolder.merged = true;
  await workspace.watcher.check();
  expect(workspace.tasks.get(id).state).toBe('merged');
});

test('a project on GitHub is never written into the folder', async () => {
  const id = await teamAtWork();
  workspace.setReviewer(`${id}/qa`, false);
  outside.onFolder.commit = C;
  await workspace.delivery.submit(id, { title: 'Export', summary: 'S', readFirst: [] });
  await workspace.delivery.settled(id);
  await expect(workspace.putIntoFolder(id, C)).rejects.toThrow('Merge it there');
  expect(outside.log).toContain('push, allowed nothing');
});

test('once the project is on GitHub, new tasks go there, but not while a PR is still open in the app', async () => {
  const id = await localReview();
  outside.remote = 'git@github.com:yaz/notes.git';
  await workspace.watcher.check();
  expect(workspace.state().projects.at(-1)!.repository).toBe('');
  await workspace.putIntoFolder(id, C);
  await workspace.startTask(project, 'Another one');
  expect(outside.log).toContain('connect git@github.com:yaz/notes.git');
  expect(workspace.state().projects.at(-1)).toMatchObject({ repository: 'yaz/notes', remote: 'git@github.com:yaz/notes.git' });
});
