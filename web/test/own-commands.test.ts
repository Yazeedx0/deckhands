import { expect, test } from 'vitest';
import type { Model } from '../../server/src/claude-info.ts';
import { choiceFrom, completions } from '../src/own-commands.ts';

const model = (value: string, id: string, efforts: Model['efforts'] = ['low', 'high']): Model => ({ value, id, name: value, description: '', efforts });
const MODELS = [model('default', 'claude-sonnet-5-6'), model('opus', 'claude-opus-5-6', ['low', 'high', 'max']), model('haiku', 'claude-haiku-5-5', [])];
const COMMANDS = [{ name: 'code-review', hint: '[level]', description: 'Review the change' }, { name: 'compact', hint: '', description: 'Shorten' }, { name: 'context', hint: '', description: 'Show' }];
const list = (before: string) => completions(before, COMMANDS, MODELS).map((o) => o.label);

test('typing / offers the commands, with the most used first', () => {
  expect(list('/').slice(0, 5)).toEqual(['/model', '/effort', '/compact', '/context', '/clear']);
  expect(list('@qa /co')).toEqual(['/compact', '/context', '/code-review']);
  expect(list('/review')).toEqual(['/code-review']);
});

test('nothing is offered in the middle of ordinary text', () => {
  for (const text of ['see /co', 'src/co', '/api/co', '/compact keep', '']) expect([text, list(text)]).toEqual([text, []]);
});

test('/model and /effort offer their values', () => {
  expect(list('/model ')).toEqual(['default', 'opus', 'haiku']);
  expect(list('@qa /model o')).toEqual(['opus']);
  expect(list('/effort h')).toEqual(['high']);
  expect(completions('@qa /model o', COMMANDS, MODELS)[0]).toMatchObject({ start: 11, insert: 'opus' });
});

test('a choice typed as a command changes only what it names, and an effort that the new model lacks is dropped', () => {
  const now = { model: null, effort: 'high' as const };
  expect(choiceFrom('/model opus', now, MODELS)).toEqual({ model: 'opus', effort: 'high' });
  expect(choiceFrom('/model Opus 5.6', now, MODELS)).toEqual({ model: 'opus', effort: 'high' });
  expect(choiceFrom('/model haiku', now, MODELS)).toEqual({ model: 'haiku', effort: null });
  expect(choiceFrom('/model default', { model: 'opus', effort: null }, MODELS)).toEqual({ model: null, effort: null });
  expect(choiceFrom('/effort max', { model: 'opus', effort: null }, MODELS)).toEqual({ model: 'opus', effort: 'max' });
  expect(choiceFrom('/effort default', now, MODELS)).toEqual({ model: null, effort: null });
  expect(() => choiceFrom('/model gpt', now, MODELS)).toThrow(/default, opus, haiku/);
  expect(() => choiceFrom('/effort extreme', now, MODELS)).toThrow(/low, medium, high/);
});
