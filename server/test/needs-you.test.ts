import { expect, test } from 'vitest';
import type { Agent } from '../src/agents.ts';
import { needsYou, type NeedsYouInput } from '../src/needs-you.ts';

const now = new Date('2026-01-01T12:00:00Z');
const agent = (name: string, more: Partial<Agent> = {}): Agent => ({
  id: `csv/${name}`, project: 'p1', task: 'csv', name, job: '', reviewer: false, state: 'idle', midWork: false, problem: null, sessionId: null, tokensRead: 0, tokensWritten: 0, cost: 0, model: null, effort: null, modelUsed: null, contextUsed: 0, contextMax: 0, ...more,
});
const task = (state: string) => ({ id: 'csv', project: 'p1', title: 'CSV', state, plan: null, planVersion: 0, proposedTeam: [], maxAgents: 2, agentRequests: [], toStart: [] }) as NeedsYouInput['tasks'][number];
const nothing: NeedsYouInput = { tasks: [], agents: [], blockers: [], attention: [], pullRequests: [], usageLimit: undefined, blockedMinutes: 10 };
const kinds = (input: Partial<NeedsYouInput>) => needsYou({ ...nothing, ...input }, now).map((n) => n.kind);
const blocker = (by: string, minutes: number) => ({ task: 'csv', blocked: 'csv/qa', by, reason: 'r', since: new Date(now.getTime() - minutes * 60_000).toISOString() });

test('nothing is listed when nothing waits for the owner', () => {
  expect(kinds({ tasks: [task('working'), task('planning'), task('merged')], agents: [agent('qa')] })).toEqual([]);
});
test('a plan or prompts that are ready wait for the owner', () => {
  expect(kinds({ tasks: [task('plan-ready')] })).toEqual(['plan-ready']);
  expect(kinds({ tasks: [{ ...task('prompts-ready'), toStart: ['qa'] }] })).toEqual(['prompts-ready']);
});
test('an agent the main agent wants beyond the maximum waits for the owner', () => {
  expect(kinds({ tasks: [{ ...task('working'), agentRequests: [{ name: 'docs' }] } as NeedsYouInput['tasks'][number]] })).toEqual(['agent-request']);
});
test('a PR waits until the owner has seen its latest commit', () => {
  const pr = { task: 'csv', number: 14, commit: 'b', seenCommit: null };
  expect(kinds({ tasks: [task('in-review')], pullRequests: [pr] })).toEqual(['pull-request']);
  expect(kinds({ tasks: [task('in-review')], pullRequests: [{ ...pr, seenCommit: 'a' }] })).toEqual(['pull-request']);
  expect(kinds({ tasks: [task('in-review')], pullRequests: [{ ...pr, seenCommit: 'b' }] })).toEqual([]);
});
test('a failed agent is listed, a stopped one is not', () => {
  expect(kinds({ agents: [agent('qa', { state: 'failed', problem: 'x' }), agent('docs', { state: 'stopped' })] })).toEqual(['agent-failed']);
});
test('an agent blocked by another is listed after ten minutes, and one waiting for the owner at once', () => {
  expect(kinds({ blockers: [blocker('csv/backend', 9)] })).toEqual([]);
  expect(kinds({ blockers: [blocker('csv/backend', 10)] })).toEqual(['blocked']);
  expect(kinds({ blockers: [blocker('owner', 0)] })).toEqual(['blocked']);
});
test('the usage limit is listed once, not once per paused agent', () => {
  expect(kinds({ usageLimit: { resetsAt: undefined }, agents: [agent('qa', { state: 'paused' }), agent('docs', { state: 'paused' })] })).toEqual(['usage-limit']);
});

test('agents that were left out when the others started still wait for the owner', () => {
  expect(kinds({ tasks: [{ ...task('working'), toStart: ['qa'] }] })).toEqual(['prompts-ready']);
});
