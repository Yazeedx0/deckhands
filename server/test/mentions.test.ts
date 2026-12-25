import { expect, test } from 'vitest';
import { recipientsOf } from '../src/mentions.ts';

const team = ['main', 'backend', 'qa'];

test('a mention goes to that agent', () => {
  expect(recipientsOf('@qa how did you find that?', team)).toEqual({ to: ['qa'], unknown: [] });
});

test('no mention goes to the main agent', () => {
  expect(recipientsOf('Please make it faster', team)).toEqual({ to: ['main'], unknown: [] });
});

test('several mentions go to each agent once', () => {
  expect(recipientsOf('@backend and @QA, talk. @qa first', team)).toEqual({ to: ['backend', 'qa'], unknown: [] });
});

test('an email address is not a mention', () => {
  expect(recipientsOf('send it to me@qa.com', team)).toEqual({ to: ['main'], unknown: [] });
});

test('a mention of nobody on the team is reported, not sent to someone else', () => {
  expect(recipientsOf('@designer any ideas?', team)).toEqual({ to: [], unknown: ['designer'] });
});

test('code, package names, and paths are not mentions', () => {
  const everyone = { to: ['main'], unknown: [] };
  expect(recipientsOf('Please add @types/node', team)).toEqual(everyone);
  expect(recipientsOf('Use `@media print` here', team)).toEqual(everyone);
  expect(recipientsOf('```css\n@media print {}\n```', team)).toEqual(everyone);
  expect(recipientsOf('About src/app/@modal/page.tsx:3', team)).toEqual(everyone);
  expect(recipientsOf('@qa look at `@media print` in src/@modal/page.tsx', team)).toEqual({ to: ['qa'], unknown: [] });
});
