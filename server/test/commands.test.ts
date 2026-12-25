import { expect, test } from 'vitest';
import { commandIn, offered, refusalOf } from '../src/commands.ts';

const KNOWN = ['compact', 'context', 'review:deep', 'loop', 'model'];
test.each([
  ['/compact', '/compact'],
  ['@qa /compact keep the API', '/compact keep the API'],
  ['@qa @backend  /review:deep src', '/review:deep src'],
  ['  /compact first line\nsecond line', '/compact first line\nsecond line'],
])('%j is a command', (text, command) => { expect(commandIn(text, KNOWN)?.text).toBe(command); });

test.each(['/api/users returns 500', '/unknown thing', 'please run /compact', '@qa look at /compact', '/', '/compact/x'])('%j is an ordinary message', (text) => {
  expect(commandIn(text, KNOWN)).toBeUndefined();
});

test('commands that need a terminal, cost extra, or start agents behind the owner’s back are refused with a reason, and not offered', () => {
  expect(refusalOf('loop')).toMatch(/\/loop/);
  expect(refusalOf('fast')).toMatch(/costs extra/);
  expect(refusalOf('compact')).toBeUndefined();
  expect(offered([{ name: 'compact', hint: '', description: 'x' }, { name: 'loop', hint: '', description: 'x' }, { name: '__remote', hint: '', description: 'x' }]).map((c) => c.name)).toEqual(['compact']);
});
