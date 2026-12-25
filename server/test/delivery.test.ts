import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { AgentStore } from '../src/agents.ts';
import { AttentionList } from '../src/attention.ts';
import { openDatabase, type Database } from '../src/database.ts';
import { Delivery, type CheckResult, type OpenPullRequest } from '../src/delivery.ts';
import { EventLog } from '../src/events.ts';
import { MessageStore } from '../src/messages.ts';
import type { PushOptions, PushResult } from '../src/repositories.ts';
import { TaskEngine } from '../src/tasks.ts';

const A = 'a'.repeat(40); const B = 'b'.repeat(40);
const passing: CheckResult[] = [{ command: 'pnpm test', ok: true, output: '', knownBefore: false }];
const failing: CheckResult[] = [{ command: 'pnpm test', ok: false, output: '1 failed: empty list', knownBefore: false }];
const description = { title: 'Export to CSV', summary: 'Adds a download', readFirst: [{ file: 'export.ts', reason: 'new core logic' }] };

let dir: string;
let db: Database;
let agents: AgentStore;
let messages: MessageStore;
let attention: AttentionList;
let tasks: TaskEngine;
let delivery: Delivery;
let task: string;
// The outside world, as each test sets it up.
let head: string | undefined;
let checks: CheckResult[];
let pushResult: PushResult | undefined;
let pushes: PushOptions[];
let opened: OpenPullRequest[];
let broughtIn: number;
let githubDown: boolean;
let duringChecks: () => void;
let onGitHub: 'open' | 'closed' | 'merged';
let open: () => Delivery;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'delivery-'));
  db = openDatabase(join(dir, 'app.sqlite'));
  const events = new EventLog(db);
  agents = new AgentStore(db, events);
  messages = new MessageStore(db, events);
  attention = new AttentionList(db, events);
  tasks = new TaskEngine(db, { events, agents, messages, wake: () => {} });
  head = A; checks = passing; pushResult = undefined; pushes = []; opened = []; broughtIn = 0; githubDown = false; duringChecks = () => {}; onGitHub = 'open';
  open = () => new Delivery(db, {
    events, agents, attention, tasks, maxTries: 3,
    repositories: {
      takeOut: async () => head,
      push: async (_project, _task, options = {}) => { pushes.push(options); return pushResult ?? { result: 'pushed', commit: head! }; },
      bringIn: async () => { broughtIn++; },
      defaultBranch: () => 'main',
    },
    runChecks: async () => { const results = checks; duringChecks(); return results; },
    github: { stateOf: async () => onGitHub, open: async (_project, pr) => {
      if (githubDown) throw new Error('could not resolve host: github.com');
      opened.push(pr);
      return { number: 14, url: 'https://github.com/o/r/pull/14' };
    } },
  });
  delivery = open();
  agents.create({ id: 'p1/main', project: 'p1', task: null, name: 'main', job: 'Lead', reviewer: false });
  task = tasks.start('p1', 'CSV', 'Add an export').id;
  tasks.proposePlan(task, { what: 'Export', why: 'Asked', risks: 'None', doneWhen: 'Tests', size: 'small' }, []);
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const team = (reviewer: boolean) => tasks.approvePlan(task, { maxAgents: 1, team: [{ name: 'qa', job: 'Test', reviewer }] });
const submit = async () => { const said = await delivery.submit(task, description); await delivery.settled(task); return said; };
const addCommits = async () => { await delivery.addCommits(task); await delivery.settled(task); };
const lastToMain = () => messages.inbox('p1/main')[0]?.text ?? '';
const agree = (commit: string) => delivery.review(`${task}/qa`, commit, true, 'Works');
const disagree = (commit: string) => delivery.review(`${task}/qa`, commit, false, 'Empty list crashes');

test('passing checks and an agreeing reviewer open the PR', async () => {
  team(true);
  await agree(A);
  await submit();
  expect(opened).toMatchObject([{ branch: `agents/${task}`, base: 'main', title: 'Export to CSV' }]);
  expect(tasks.get(task).state).toBe('in-review');
  expect(delivery.pullRequest(task)).toMatchObject({ number: 14, commit: A, openedWithFailures: false });
  expect(lastToMain()).toContain('https://github.com/o/r/pull/14');
});

test('without commits there is nothing to submit', async () => {
  team(false);
  head = undefined;
  await submit();
  expect(lastToMain()).toMatch(/no commits/i);
  expect(pushes).toEqual([]);
});

test('the PR waits for every agent that must agree, on this exact commit', async () => {
  team(true);
  await agree(B);
  await submit();
  expect(opened).toEqual([]);
  expect(lastToMain()).toMatch(/qa/);
  await agree(A);
  await submit();
  expect(opened).toHaveLength(1);
});

test('a later disagreement replaces an earlier agreement', async () => {
  team(true);
  await agree(A);
  await disagree(A);
  await submit();
  expect(opened).toEqual([]);
});

test('failing checks go to the main agent with their output, and nothing is pushed', async () => {
  team(false);
  checks = failing;
  await submit();
  expect(lastToMain()).toContain('1 failed: empty list');
  expect(pushes).toEqual([]);
  expect(attention.open()).toEqual([]);
});

test('problems the project already had do not block the PR, but are kept in its results', async () => {
  team(false);
  checks = [{ ...failing[0]!, knownBefore: true }];
  await submit();
  expect(opened).toHaveLength(1);
  expect(delivery.checksOf(task, A)).toMatchObject([{ ok: false, knownBefore: true }]);
  expect(delivery.pullRequest(task)?.openedWithFailures).toBe(false);
});

test('after three failed tries it stops and asks the owner', async () => {
  team(false);
  checks = failing;
  for (let i = 0; i < 3; i++) await submit();
  expect(attention.open()).toMatchObject([{ kind: 'checks-failing', about: task }]);
  await expect(submit()).rejects.toThrow(/owner/);
});

test('a reviewer who disagrees three times in a row also goes to the owner', async () => {
  team(true);
  for (let i = 0; i < 3; i++) await disagree(A);
  expect(attention.open()).toMatchObject([{ kind: 'checks-failing', about: task }]);
});

test('success in between starts the count again', async () => {
  team(false);
  checks = failing;
  await submit(); await submit();
  checks = passing;
  await submit();
  checks = failing;
  await addCommits(); await addCommits();
  expect(attention.open()).toEqual([]);
});

test('the owner can let the agents keep trying', async () => {
  team(false);
  checks = failing;
  for (let i = 0; i < 3; i++) await submit();
  delivery.keepTrying(task);
  expect(attention.open()).toEqual([]);
  checks = passing;
  await submit();
  expect(opened).toHaveLength(1);
});

test('the owner can open the PR anyway, and it stays marked', async () => {
  team(false);
  checks = failing;
  for (let i = 0; i < 3; i++) await submit();
  await delivery.openAnyway(task);
  await delivery.settled(task);
  expect(opened).toHaveLength(1);
  expect(opened[0]!.body).toMatch(/opened with failures/i);
  expect(delivery.pullRequest(task)?.openedWithFailures).toBe(true);
  expect(attention.open()).toEqual([]);
});

test('later commits are checked and added to the same PR, without a new review', async () => {
  team(true);
  await agree(A);
  await submit();
  head = B;
  await addCommits();
  expect(opened).toHaveLength(1);
  expect(pushes).toHaveLength(2);
  expect(delivery.pullRequest(task)?.commit).toBe(B);
  expect(delivery.reviewsOf(task)).toMatchObject([{ agent: `${task}/qa`, commit: A, agreed: true, isCurrent: false }]);
});

test('later commits that fail the checks are not pushed', async () => {
  team(false);
  await submit();
  head = B; checks = failing;
  await addCommits();
  expect(pushes).toHaveLength(1);
  expect(delivery.pullRequest(task)?.commit).toBe(A);
});

test('what is pushed is exactly what was checked, even if agents commit meanwhile', async () => {
  team(false);
  duringChecks = () => { head = B; };
  await submit();
  expect(pushes).toEqual([{ commit: A }]);
});

test('changes to GitHub’s automation files wait for the owner’s yes to that commit', async () => {
  team(false);
  pushResult = { result: 'needs-owner', commit: A, files: ['.github/workflows/ci.yml'] };
  await submit();
  expect(attention.open()).toMatchObject([{ kind: 'automation-files', about: task, details: { commit: A } }]);
  expect(opened).toEqual([]);
  pushResult = undefined;
  await delivery.allowAutomationFiles(task, A);
  await delivery.settled(task);
  expect(pushes.at(-1)).toEqual({ commit: A, allowed: A });
  expect(opened).toHaveLength(1);
  expect(attention.open()).toEqual([]);
});

test('when the owner has pushed to the PR, the agents get those commits to combine', async () => {
  team(false);
  await submit();
  pushResult = { result: 'moved' };
  await addCommits();
  expect(broughtIn).toBe(1);
  expect(lastToMain()).toContain(`github/agents/${task}`);
});

test('a second submit while one is running is refused', async () => {
  team(false);
  await delivery.submit(task, description);
  await expect(delivery.submit(task, description)).rejects.toThrow(/already/);
  await delivery.settled(task);
  expect(opened).toHaveLength(1);
});

test('a reviewer that stopped is not skipped: the owner decides', async () => {
  team(true);
  agents.setState(`${task}/qa`, 'stopped');
  await submit();
  expect(opened).toEqual([]);
  expect(attention.open()).toMatchObject([{ kind: 'reviewer-missing', about: task, details: { agents: ['qa'] } }]);
});

test('a problem with GitHub is not counted as a failed try, and can be tried again', async () => {
  team(false);
  githubDown = true;
  for (let i = 0; i < 4; i++) await submit();
  expect(lastToMain()).toMatch(/github/i);
  expect(attention.open()).toEqual([]);
  githubDown = false;
  await submit();
  expect(opened).toHaveLength(1);
});

test('the owner can see that checks are running', async () => {
  team(false);
  const seen: boolean[] = [];
  duringChecks = () => { seen.push(delivery.isRunning(task)); };
  await delivery.submit(task, description);
  expect(delivery.isRunning(task)).toBe(true);
  await delivery.settled(task);
  expect([...seen, delivery.isRunning(task)]).toEqual([true, false]);
});

test('only the commit the owner looked at counts as seen, not one that arrived meanwhile', async () => {
  team(false);
  await delivery.submit(task, description);
  await delivery.settled(task);
  head = B;
  await delivery.addCommits(task);
  await delivery.settled(task);
  delivery.markSeen(task, A);
  expect(delivery.pullRequest(task)).toMatchObject({ commit: B, seenCommit: A });
  expect(() => delivery.markSeen(task, 'c'.repeat(40))).toThrow(/commit/);
});

test('nothing is delivered before the owner has approved the plan', async () => {
  await expect(delivery.submit(task, description)).rejects.toThrow(/approve/);
  expect(opened).toEqual([]);
});

test('a task that is cancelled while its checks run gets no PR, and stays cancelled', async () => {
  team(false);
  duringChecks = () => tasks.moveTo(task, 'cancelled');
  await submit();
  expect([pushes, opened, tasks.get(task).state]).toEqual([[], [], 'cancelled']);
  await expect(delivery.openAnyway(task)).rejects.toThrow(/cancelled/);
});

test('commits that are ready after the owner merged are not pushed, and main is told', async () => {
  team(false);
  await submit();
  head = B;
  onGitHub = 'merged';
  await addCommits();
  expect(pushes).toHaveLength(1);
  expect(lastToMain()).toMatch(/already merged/);
  expect(delivery.pullRequest(task)?.commit).toBe(A);
});

test('a delivery that was cut off by closing the app continues after the next start', async () => {
  team(false);
  duringChecks = () => delivery.shutDown();
  checks = failing; // Ctrl+C reaches the checks too, so what they say now means nothing.
  await submit();
  expect([opened, delivery.checksOf(task, A), attention.open()]).toEqual([[], undefined, []]);
  duringChecks = () => {}; checks = passing;
  delivery = open();
  delivery.continueAfterRestart();
  expect(delivery.isRunning(task)).toBe(true);
  await delivery.settled(task);
  expect(opened).toHaveLength(1);
  delivery = open();
  delivery.continueAfterRestart();
  expect(delivery.isRunning(task)).toBe(false);
});

test('the owner’s yes to automation files is remembered when the app restarts in between', async () => {
  team(false);
  duringChecks = () => delivery.shutDown();
  await delivery.allowAutomationFiles(task, A);
  await delivery.settled(task);
  duringChecks = () => {};
  delivery = open();
  delivery.continueAfterRestart();
  await delivery.settled(task);
  expect(pushes).toEqual([{ commit: A, allowed: A }]);
});

test('the owner can open the PR anyway even if main never described it', async () => {
  team(true);
  for (let i = 0; i < 3; i++) await disagree(A);
  await delivery.openAnyway(task);
  await delivery.settled(task);
  expect(opened).toMatchObject([{ title: 'CSV', body: expect.stringContaining('Export') }]);
});

test('main is asked to look at checks that can’t show new problems, because they failed before', async () => {
  team(false);
  checks = [{ ...failing[0]!, knownBefore: true, before: 'an old failure' }];
  await submit();
  expect(lastToMain()).toMatch(/pnpm test.*also fails without this change/s);
});

test('only someone who was asked to review can record a review', async () => {
  team(false);
  await expect(agree(A)).rejects.toThrow(/not asked/);
});

test('a task that is deleted while its checks run ends quietly, and nothing of it comes back', async () => {
  team(false);
  duringChecks = () => { tasks.delete(task); };
  await submit();
  expect(opened).toEqual([]);
  expect([tasks.has(task), delivery.isRunning(task)]).toEqual([false, false]);
  for (const table of ['deliveries', 'check_runs', 'messages', 'events']) expect([table, JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all()).includes(task)]).toEqual([table, false]);
});
