import { expect, test } from 'vitest';
import type { Activity } from '../../server/src/activity.ts';
import type { Message } from '../../server/src/messages.ts';
import { linesOf } from '../src/session-lines.ts';

const at = (second: number) => `2026-01-01T10:00:0${second}.000Z`;
const message = (id: string, from: string, to: string, second: number, text = id): Message => ({ id, seq: second, chat: 't', from, to, text, command: null, state: 'read', createdAt: at(second) });
const step = (id: number, kind: Activity['kind'], text: string, second: number): Activity => ({ id, agent: 't/qa', kind, title: text, input: text, output: '', state: 'ok', startedAt: at(second), endedAt: at(second) });

test('messages and steps are in the order they happened, and other agents’ messages are left out', () => {
  const lines = linesOf('t/qa', [step(1, 'test', 'npm test', 2)], [message('hello', 'owner', 't/qa', 1)], [message('hello', 'owner', 't/qa', 1), message('found it', 't/qa', 't/backend', 3), message('other', 't/backend', 'owner', 2)]);
  expect(lines.map((l) => (l.kind === 'message' ? l.message.text : l.step.title))).toEqual(['hello', 'npm test', 'found it']);
});

test('last words that became the answer are shown once', () => {
  const lines = linesOf('t/qa', [step(1, 'note', 'All done.', 2), step(2, 'note', 'Looking.', 1)], [], [message('a', 't/qa', 'owner', 3, 'All done.')]);
  expect(lines.map((l) => l.kind)).toEqual(['step', 'message']);
});

test('in the same moment, an agent is told something, then does it, then says so', () => {
  const lines = linesOf('t/qa', [step(1, 'test', 'npm test', 1)], [message('test it', 'owner', 't/qa', 1)], [message('it fails', 't/qa', 'owner', 1)]);
  expect(lines.map((l) => (l.kind === 'message' ? l.message.text : l.step.title))).toEqual(['test it', 'npm test', 'it fails']);
});
