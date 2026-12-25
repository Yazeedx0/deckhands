import { expect, test } from 'vitest';
import { castOf, POSES, roleOf } from '../src/characters.ts';
import { celebrating, momentIn, moodOf, POSE_OF } from '../src/mood.ts';

const NOW = Date.parse('2026-12-25T12:00:00Z');
const at = (secondsAgo: number) => new Date(NOW - secondsAgo * 1000).toISOString();

test('an agent looks like its role, and its name counts more than its job', () => {
  expect(roleOf({ name: 'main', job: 'Plans with you', task: null })).toBe('orchestrator');
  expect(roleOf({ name: 'backend', job: 'Builds the export button', task: 't' })).toBe('backend');
  expect(roleOf({ name: 'frontend', job: 'Calls the API', task: 't' })).toBe('frontend');
  expect(roleOf({ name: 'qa', job: 'Tests the server', task: 't' })).toBe('qa');
  expect(roleOf({ name: 'infra', task: 't' })).toBe('devops');
  expect(roleOf({ name: 'product-manager', task: 't' })).toBe('product');
  expect(roleOf({ name: 'sam', job: 'Builds the web page', task: 't' })).toBe('frontend');
});
test('a second agent of a role looks like the first', () => {
  for (const name of ['qa2', 'qa-2', 'qa_2']) expect(roleOf({ name, task: 't' })).toBe('qa');
});
test('words only count as whole words', () => {
  expect(roleOf({ name: 'builder', job: 'Decides on special circuits', task: 't' })).toBeUndefined();
});
test('every agent gets a persona, and no two in a team look the same', () => {
  const names = ['backend', 'backend-2', 'sam', 'kim', 'docs', 'auth', 'analytics', 'robin', 'alex', 'max', 'qa', 'qa2'];
  const cast = castOf(names.map((name) => ({ name, task: 't' })));
  expect(cast).toHaveLength(names.length);
  expect(new Set(cast.map(({ role, tint }) => `${role} ${tint}`)).size).toBe(names.length);
  expect(cast[1]).toEqual({ role: 'backend', tint: 1 });
  expect(cast.slice(4, 7).map((p) => p.role)).toEqual(['writer', 'security', 'data']);
});
test('an agent keeps its persona when others join, and other teams don’t matter', () => {
  const team = [{ name: 'sam', task: 't' }, { name: 'qa', task: 't' }];
  expect(castOf([...team, { name: 'kim', task: 't' }, { name: 'qa2', task: 't' }]).slice(0, 2)).toEqual(castOf(team));
  expect(castOf([{ name: 'qa', task: 'other' }, ...team]).slice(1)).toEqual(castOf(team));
});
test('every state has its own mood', () => {
  expect(moodOf('idle', false)).toBe('idle');
  expect(moodOf('working', false)).toBe('thinking');
  expect(moodOf('working', true)).toBe('working');
  expect(moodOf('blocked', false)).toBe('blocked');
  expect(moodOf('waiting-for-you', false)).toBe('asking');
  expect(moodOf('failed', false)).toBe('worried');
  expect(moodOf('paused', true)).toBe('resting');
  expect(moodOf('not-started', false)).toBe('resting');
  expect(moodOf('stopped', false)).toBe('gone');
});
test('a moment shows over the state, but never hides that an agent failed or is paused', () => {
  expect(moodOf('working', true, { mood: 'happy' })).toBe('happy');
  expect(moodOf('blocked', false, { mood: 'talking' })).toBe('talking');
  expect(moodOf('failed', false, { mood: 'happy' })).toBe('worried');
  expect(moodOf('paused', false, { mood: 'talking' })).toBe('resting');
  // Merging a task stops its team, and they may still be glad about it.
  expect(moodOf('stopped', false, { mood: 'happy' })).toBe('happy');
});
test('agents react when they write, commit, or a test fails', () => {
  const message = { from: 't/qa', state: 'waiting', createdAt: at(1) };
  const step = { agent: 't/qa', kind: 'commit', state: 'ok', endedAt: at(1) };
  expect(momentIn('message', message, NOW)).toEqual({ agent: 't/qa', mood: 'talking' });
  expect(momentIn('activity', step, NOW)).toEqual({ agent: 't/qa', mood: 'happy' });
  expect(momentIn('activity', { ...step, kind: 'test', state: 'failed' }, NOW)).toEqual({ agent: 't/qa', mood: 'worried' });
});
test('nobody reacts to old events, to a message being read, or to a search that finds nothing', () => {
  const message = { from: 't/qa', state: 'waiting', createdAt: at(1) };
  expect(momentIn('message', { ...message, createdAt: at(60) }, NOW)).toBeUndefined();
  expect(momentIn('message', { ...message, state: 'read' }, NOW)).toBeUndefined();
  expect(momentIn('message', { ...message, from: 'owner' }, NOW)).toBeUndefined();
  expect(momentIn('activity', { agent: 'a', kind: 'command', state: 'failed', endedAt: at(1) }, NOW)).toBeUndefined();
  expect(momentIn('activity', { agent: 'a', kind: 'commit', state: 'running', endedAt: null }, NOW)).toBeUndefined();
});
test('the team of a task is happy when its PR opens and when it is merged, once', () => {
  const agents = [{ id: 'p/main', task: null }, { id: 't/qa', task: 't' }, { id: 'other/qa', task: 'other' }];
  const working = { tasks: [{ id: 't', project: 'p', state: 'working' as const }], pullRequests: [], agents };
  const opened = { ...working, tasks: [{ ...working.tasks[0]!, state: 'in-review' as const }], pullRequests: [{ task: 't' }] };
  const merged = { ...opened, tasks: [{ ...working.tasks[0]!, state: 'merged' as const }] };
  expect(celebrating(working, opened)).toEqual(['p/main', 't/qa']);
  expect(celebrating(opened, opened)).toEqual([]);
  expect(celebrating(opened, merged)).toEqual(['p/main', 't/qa']);
  expect(celebrating({ ...working, tasks: [] }, merged)).toEqual([]);
});
test('every mood has a picture', () => { for (const pose of Object.values(POSE_OF)) expect(POSES).toContain(pose); });
