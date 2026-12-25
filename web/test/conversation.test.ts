import { expect, test } from 'vitest';
import type { Message } from '../../server/src/messages.ts';
import { entriesOf, mergeById, shownState } from '../src/conversation.ts';

let seq = 0;
const message = (id: string, more: Partial<Message> = {}): Message => ({
  id, seq: ++seq, chat: 'csv', from: 'csv/backend', to: 'csv/qa', text: 'hi', command: null, state: 'read', createdAt: '2026-01-01T10:00:00.000Z', ...more,
});

test('one message to several agents is shown once, with the state for each', () => {
  const [entry, ...rest] = entriesOf([
    message('o1/qa', { from: 'owner', to: 'csv/qa', state: 'waiting' }),
    message('o1/backend', { from: 'owner', to: 'csv/backend' }),
  ]);
  expect(rest).toEqual([]);
  expect(entry!.to).toEqual([{ id: 'csv/qa', state: 'waiting' }, { id: 'csv/backend', state: 'read' }]);
  expect(entry!.ids).toEqual(['o1/qa', 'o1/backend']);
});

test('two messages that only look alike stay separate', () => {
  expect(entriesOf([message('o1/qa', { from: 'owner' }), message('o2/qa', { from: 'owner' })])).toHaveLength(2);
  expect(entriesOf([message('blocked:1'), message('blocked:2')])).toHaveLength(2);
});

test('names are repeated only when the sender, receiver, or time changes', () => {
  const entries = entriesOf([
    message('a'), message('b'), message('c', { to: 'owner' }),
    message('d', { to: 'owner', createdAt: '2026-01-01T10:20:00.000Z' }),
  ]);
  expect(entries.map((e) => e.continues)).toEqual([false, true, false, false]);
});

test('a blocked message is marked', () => {
  expect(entriesOf([message('blocked:1'), message('a')]).map((e) => e.isBlocker)).toEqual([true, false]);
});

test('live updates and loaded history become one list, in order, and the live version wins', () => {
  const live = [message('b', { seq: 2, state: 'read' }), message('c', { seq: 3 })];
  const loaded = [message('a', { seq: 1 }), message('b', { seq: 2, state: 'waiting' })];
  const merged = mergeById(loaded, live);
  expect(merged.map((m) => `${m.id} ${m.state}`)).toEqual(['a read', 'b read', 'c read']);
});

test('an agent that waits for someone is shown as blocked, or as waiting for the owner', () => {
  const agent = { id: 'csv/qa', state: 'idle' as const };
  const by = (id: string) => [{ task: 'csv', blocked: 'csv/qa', by: id, reason: '', since: '' }];
  expect(shownState(agent, [])).toBe('idle');
  expect(shownState(agent, by('csv/backend'))).toBe('blocked');
  expect(shownState(agent, by('owner'))).toBe('waiting-for-you');
  expect(shownState({ ...agent, state: 'paused' }, by('owner'))).toBe('paused');
  expect(shownState({ ...agent, id: 'csv/backend' }, by('owner'))).toBe('idle');
});

test('a blocked message always shows who sent it, so its mark is never hidden', () => {
  expect(entriesOf([message('a'), message('blocked:1'), message('b')]).map((e) => e.continues)).toEqual([false, false, false]);
});
