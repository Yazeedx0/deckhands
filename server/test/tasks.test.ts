import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { AgentStore } from '../src/agents.ts';
import { openDatabase, type Database } from '../src/database.ts';
import { EventLog } from '../src/events.ts';
import { MessageStore } from '../src/messages.ts';
import { TaskEngine, type TeamMember } from '../src/tasks.ts';

let dir: string;
let db: Database;
let agents: AgentStore;
let messages: MessageStore;
let tasks: TaskEngine;
let woken: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tasks-'));
  db = openDatabase(join(dir, 'app.sqlite'));
  const events = new EventLog(db);
  agents = new AgentStore(db, events);
  messages = new MessageStore(db, events);
  woken = [];
  tasks = new TaskEngine(db, { events, agents, messages, wake: (id) => woken.push(id) });
  agents.create({ id: 'p1/main', project: 'p1', task: null, name: 'main', job: 'Lead', reviewer: false });
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const plan = { what: 'Add a CSV export', why: 'Reuses the report query', risks: 'Large exports', doneWhen: 'Tests pass', size: 'about 250 lines' };
const backend: TeamMember = { name: 'Backend', job: 'Build the export', reviewer: false };
const qa: TeamMember = { name: 'QA', job: 'Test it', reviewer: true };
const prompt = { job: 'Build steps 1 and 2', files: 'export.ts', workWith: 'QA', doneWhen: 'QA agrees' };

const start = () => tasks.start('p1', 'Export to CSV', 'I want to download reports as CSV').id;
const proposed = () => { const id = start(); tasks.proposePlan(id, plan, [backend, qa]); return id; };
const approved = (team = [backend, qa], maxAgents = team.length) => {
  const id = proposed();
  tasks.approvePlan(id, { team, maxAgents });
  return id;
};
const names = (task: string) => agents.inTask(task).map((a) => a.name);
const lastTo = (agent: string) => messages.inbox(agent)[0]?.text ?? '';

test('starting a task gives the main agent the owner’s own words', () => {
  const id = start();
  expect(messages.inbox('p1/main')).toMatchObject([{ chat: id, from: 'owner', text: 'I want to download reports as CSV' }]);
  expect(woken).toEqual(['p1/main']);
});

test('a proposed team is only a proposal: no agent exists until the owner approves', () => {
  const id = proposed();
  expect(tasks.get(id)).toMatchObject({ state: 'plan-ready', plan, proposedTeam: [backend, qa] });
  expect(names(id)).toEqual([]);
});

test('approval creates the team the owner chose, and starts none of them', () => {
  const docs: TeamMember = { name: 'Docs', job: 'Write the guide', reviewer: false };
  const id = approved([backend, docs]);
  expect(agents.inTask(id)).toMatchObject([
    { name: 'backend', state: 'not-started' }, { name: 'docs', job: 'Write the guide', state: 'not-started' },
  ]);
  expect(woken.filter((a) => a !== 'p1/main')).toEqual([]);
});

test('after approval the main agent is asked to write a prompt for each agent', () => {
  approved();
  expect(lastTo('p1/main')).toMatch(/backend[\s\S]*qa/);
});

test('approving twice does nothing the second time', () => {
  const id = approved();
  expect(() => tasks.approvePlan(id, { team: [backend, qa], maxAgents: 2 })).toThrow(/plan/i);
  expect(names(id)).toEqual(['backend', 'qa']);
});

test('prompts are ready for the owner only when every agent has one', () => {
  const id = approved();
  tasks.writePrompt(id, 'backend', prompt);
  expect(tasks.get(id).state).toBe('writing-prompts');
  tasks.writePrompt(id, 'qa', prompt);
  expect(tasks.get(id).state).toBe('prompts-ready');
  expect(woken.filter((a) => a !== 'p1/main')).toEqual([]);
});

test('starting an agent sends it its four-part prompt and the approved plan', () => {
  const id = approved([backend]);
  tasks.writePrompt(id, 'backend', prompt);
  tasks.startAgents(id);
  const text = lastTo(`${id}/backend`);
  for (const part of [...Object.values(prompt), plan.what, plan.risks]) expect(text).toContain(part);
  expect(woken).toContain(`${id}/backend`);
  expect(tasks.get(id).state).toBe('working');
});

test('the owner’s edit is what the agent gets, and the first version is kept', () => {
  const id = approved([backend]);
  tasks.writePrompt(id, 'backend', prompt);
  tasks.editPrompt(id, 'backend', { ...prompt, files: 'only export.ts and its test' });
  tasks.startAgents(id);
  expect(lastTo(`${id}/backend`)).toContain('only export.ts and its test');
  expect(tasks.promptVersions(id, 'backend').map((v) => [v.author, v.files])).toEqual([
    ['main', 'export.ts'], ['owner', 'only export.ts and its test'],
  ]);
});

test('agents can be started one at a time, and none is started twice', () => {
  const id = approved();
  tasks.writePrompt(id, 'backend', prompt);
  tasks.writePrompt(id, 'qa', prompt);
  tasks.startAgents(id, ['backend']);
  tasks.startAgents(id);
  expect(messages.inbox(`${id}/backend`)).toHaveLength(1);
  expect(messages.inbox(`${id}/qa`)).toHaveLength(1);
});

test('the main agent creates and starts agents by itself up to the owner’s maximum', () => {
  const id = approved([backend], 2);
  expect(tasks.createAgent(id, qa, prompt)).toBe('started');
  expect(names(id)).toEqual(['backend', 'qa']);
  expect(woken).toContain(`${id}/qa`);
});

test('beyond the maximum, the main agent has to wait for the owner', () => {
  const id = approved([backend], 1);
  expect(tasks.createAgent(id, qa, prompt)).toBe('waiting-for-owner');
  expect(names(id)).toEqual(['backend']);
  expect(tasks.agentRequests(id)).toMatchObject([{ name: 'qa' }]);
  tasks.answerAgentRequest(id, 'qa', true);
  expect(names(id)).toEqual(['backend', 'qa']);
  expect(woken).toContain(`${id}/qa`);
  expect(tasks.agentRequests(id)).toEqual([]);
});

test('when the owner says no to an agent, it is not created and the main agent is told', () => {
  const id = approved([backend], 1);
  tasks.createAgent(id, qa, prompt);
  tasks.answerAgentRequest(id, 'qa', false);
  expect(names(id)).toEqual(['backend']);
  expect(lastTo('p1/main')).toMatch(/qa/);
});

test('a stopped agent makes room for another', () => {
  const id = approved([backend], 1);
  agents.setState(`${id}/backend`, 'stopped');
  expect(tasks.createAgent(id, qa, prompt)).toBe('started');
});

test('the owner can ask for another agent at any time, which raises the maximum', () => {
  const id = approved([backend], 1);
  tasks.askForAgent(id, 'Someone to check security');
  expect(tasks.get(id).maxAgents).toBe(2);
  expect(lastTo('p1/main')).toContain('Someone to check security');
  expect(tasks.createAgent(id, { ...qa, name: 'security' }, prompt)).toBe('started');
});

test('with no team, the main agent is told to do the work itself', () => {
  const id = approved([]);
  expect(tasks.get(id).state).toBe('working');
  expect(lastTo('p1/main')).toMatch(/yourself/);
});

test.each([['Main'], ['owner'], [''], ['../x']])('an agent can not be called %j', (name) => {
  const id = proposed();
  expect(() => tasks.approvePlan(id, { team: [{ ...backend, name }], maxAgents: 1 })).toThrow(/name/i);
  expect(tasks.get(id).state).toBe('plan-ready');
});

test('two agents in a team can not share a name', () => {
  const id = proposed();
  expect(() => tasks.approvePlan(id, { team: [backend, { ...qa, name: 'backend' }], maxAgents: 2 })).toThrow(/name/i);
  expect(names(id)).toEqual([]);
});

test('the maximum can not be smaller than the team', () => {
  const id = proposed();
  expect(() => tasks.approvePlan(id, { team: [backend, qa], maxAgents: 1 })).toThrow(/maximum/i);
});

test('a plan can only be approved in the version the owner saw', () => {
  const { id } = tasks.start('p1', 'CSV', 'Add a CSV export');
  const seen = tasks.proposePlan(id, plan, [backend]).planVersion;
  const changed = tasks.proposePlan(id, { ...plan, what: 'Something else' }, [backend]).planVersion;
  expect(() => tasks.approvePlan(id, { team: [backend], maxAgents: 1, version: seen })).toThrow(/Main changed the plan/);
  expect(tasks.get(id).state).toBe('plan-ready');
  tasks.approvePlan(id, { team: [backend], maxAgents: 1, version: changed });
  expect(tasks.get(id).state).toBe('writing-prompts');
});

test('agents that were not started with the others can be started later, even after the PR opened', () => {
  const id = approved([backend, qa], 2);
  expect(tasks.toStart(id)).toEqual([]);
  for (const name of ['backend', 'qa']) tasks.writePrompt(id, name, prompt);
  expect(tasks.toStart(id)).toEqual(['backend', 'qa']);
  tasks.startAgents(id, ['backend']);
  expect(tasks.toStart(id)).toEqual(['qa']);
  tasks.moveTo(id, 'in-review');
  tasks.startAgents(id, ['qa']);
  expect(tasks.toStart(id)).toEqual([]);
  expect(tasks.get(id).state).toBe('in-review');
});

test('an agent that was stopped before it started is not started with the rest', () => {
  const id = approved([backend, qa], 2);
  for (const name of ['backend', 'qa']) tasks.writePrompt(id, name, prompt);
  agents.setState(`${id}/qa`, 'stopped');
  expect(tasks.toStart(id)).toEqual(['backend']);
  tasks.startAgents(id);
  expect(messages.inbox(`${id}/qa`)).toEqual([]);
});
