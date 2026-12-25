import { expect, test } from 'vitest';
import { useApp } from './harness.ts';

const at = useApp();
/** The character on the team map, which shows what the agent is doing now. */
const onMap = (name: string) => at.page.locator('figure').getByRole('button', { name: new RegExp(`^${name}`) }).locator('.creature');
const shows = (name: string, mood: string) => expect.poll(() => onMap(name).getAttribute('data-mood'), { timeout: 5_000 }).toBe(mood);

test('a character shows what its agent is really doing', async () => {
  const task = await at.teamAtWork();
  await shows('qa', 'thinking');
  const finish = at.app.as('qa').begins('command', 'npm run dev');
  await shows('qa', 'working');
  finish();
  await shows('qa', 'thinking');
  at.app.as('qa').begins('commit', 'git commit')();
  await shows('qa', 'happy');
  await shows('qa', 'thinking');
  at.app.as('qa').begins('test', 'npm test')(false);
  await shows('qa', 'worried');
  await at.app.as('frontend').use('report_blocked', { by: 'backend', reason: 'I need the address' });
  await shows('frontend', 'talking');
  await shows('frontend', 'blocked');
  await at.app.as('backend').use('report_blocked', { by: 'owner', reason: 'Which format?' });
  await shows('backend', 'asking');
  await at.app.workspace.pause(`${task}/qa`);
  await shows('qa', 'resting');
}, 40_000);

test('a step that already runs is known to a page that opens later', async () => {
  await at.teamAtWork();
  at.app.as('backend').begins('command', 'npm run build');
  await at.page.reload();
  await shows('backend', 'working');
});

test('each role has its own picture, and the browser can show it', async () => {
  await at.teamAtWork();
  const roles = await Promise.all(['main', 'backend', 'frontend', 'qa'].map((name) => onMap(name).getAttribute('data-role')));
  expect(roles).toEqual(['orchestrator', 'backend', 'frontend', 'qa']);
  const widths = await at.page.locator('figure .creature-body > i:last-child').evaluateAll((all) => Promise.all(all.map(async (el) => {
    const picture = new Image();
    picture.src = /url\("(.+?)"\)/.exec(getComputedStyle(el).backgroundImage)![1]!;
    await picture.decode();
    return picture.naturalWidth;
  })));
  expect(widths).toEqual([960, 960, 960, 960]);
});

test('without motion, only the picture changes', async () => {
  await at.page.emulateMedia({ reducedMotion: 'reduce' });
  await at.teamAtWork();
  await shows('qa', 'thinking');
  at.app.as('qa').begins('command', 'npm run dev');
  await shows('qa', 'working');
  expect(await onMap('qa').evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
  await expect.poll(() => onMap('qa').locator('.creature-last').evaluate((el) => getComputedStyle(el).opacity)).toBe('0');
});

test('the words next to a character say everything, so it is hidden from screen readers', async () => {
  await at.teamAtWork();
  expect(await at.page.locator('.creature:not([aria-hidden=true])').count()).toBe(0);
});
