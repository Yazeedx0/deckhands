import { expect, test } from 'vitest';
import { dollars, limitOf, modelName, short } from '../src/usage.ts';

test.each([['claude-opus-5-6', 'Opus 5.6'], ['claude-sonnet-5', 'Sonnet 5'], ['claude-haiku-4-5-20251001', 'Haiku 4.5'], ['claude-opus-5-6[1m]', 'Opus 5.6'], ['something-else', 'something-else']])('%s is shown as %s', (id, name) => {
  expect(modelName(id)).toBe(name);
});

test('numbers are short enough to compare at a glance', () => {
  expect([short(950), short(15_458), short(999_999), short(1_000_000), short(1_250_000)]).toEqual(['950', '15k', '1M', '1M', '1.3M']);
  expect([dollars(0), dollars(0.004), dollars(1.239)]).toEqual(['$0.00', 'under $0.01', '$1.24']);
});

test('a limit says how full it is and when it starts again', () => {
  const now = new Date(2026, 0, 5, 14, 0).getTime();
  const at = (...time: [number, number, number]) => new Date(2026, 0, ...time).getTime() / 1000;
  expect(limitOf({ name: 'five_hour', used: 0.444, resetsAt: at(5, 17, 0) }, now)).toMatchObject({ name: '5 hours', percent: 44, level: 'fine', resets: expect.stringMatching(/^Starts again at 0?5:00|^Starts again at 17:00/) });
  expect(limitOf({ name: 'seven_day', used: 0.86, resetsAt: at(8, 9, 0) }, now)).toMatchObject({ name: 'Week', percent: 86, level: 'close', resets: expect.stringMatching(/^Starts again on Thursday/) });
  expect(limitOf({ name: 'seven_day', used: 1.2, resetsAt: at(8, 9, 0) }, now)).toMatchObject({ percent: 100, level: 'full' });
});

test('after a limit has started again, the old number is not shown as if it still counted', () => {
  expect(limitOf({ name: 'five_hour', used: 0.9, resetsAt: 1_000 }, 2_000_000)).toMatchObject({ percent: null, level: 'fine', resets: 'Started again. The next answer brings the new number' });
});
