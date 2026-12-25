// What Claude Code shows in a terminal: models, effort, usage, memory, commands, and the session itself.
import { expect, test } from 'vitest';
import { useApp } from './harness.ts';
import { PLAN, TEAM } from './stand-in.ts';

const at = useApp();
const { button, log, see, message, write, openSettings, startTask, teamAtWork } = at;
const agentOf = (name: string) => at.app.workspace.state().agents.findLast((a) => a.name === name)!;
const open = async (name: string) => { await at.page.getByRole('complementary', { name: 'Team' }).getByRole('button', { name: new RegExp(`^${name}`) }).first().click(); };

test('model and effort of a running agent can be changed, and the panel shows what really answers', async () => {
  await teamAtWork();
  await open('qa');
  await at.page.getByLabel('Model', { exact: true }).selectOption('opus');
  await expect.poll(() => agentOf('qa').model).toBe('opus');
  await at.page.getByLabel('Effort', { exact: true }).selectOption('max');
  await expect.poll(() => at.app.world.used.at(-1)).toEqual({ agent: agentOf('qa').id, model: 'opus', effort: 'max' });
  at.app.as('qa').emit({ type: 'model', model: 'claude-opus-5-6' });
  await see('Opus 5.6 answered last');
  // Haiku has no effort in this test, so the old one can't stay.
  await at.page.getByLabel('Model', { exact: true }).selectOption('haiku');
  await expect.poll(() => agentOf('qa').effort).toBeNull();
  expect(await at.page.getByLabel('Effort', { exact: true }).isDisabled()).toBe(true);
});

test('two quick changes both count, even if the screen is slow to follow', async () => {
  await teamAtWork();
  await open('qa');
  await at.page.route('**/api/state', async (route) => { await new Promise((resolve) => { setTimeout(resolve, 1_000); }); await route.continue().catch(() => {}); });
  await at.page.getByLabel('Model', { exact: true }).selectOption('opus');
  await expect.poll(() => agentOf('qa').model).toBe('opus');
  await at.page.getByLabel('Effort', { exact: true }).selectOption('high');
  await expect.poll(() => agentOf('qa').effort).toBe('high');
  expect(agentOf('qa').model).toBe('opus');
  await at.page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('a refused model is explained, and the old one stays', async () => {
  await teamAtWork();
  await open('qa');
  at.app.world.refusesModels = true;
  await at.page.getByLabel('Model', { exact: true }).selectOption('opus');
  await see('Model not found');
  expect(await at.page.getByLabel('Model', { exact: true }).inputValue()).toBe('default');
});

test('each member of a planned team can get its own model before the plan is approved', async () => {
  await openSettings();
  const task = await startTask();
  await at.app.as('main').use('propose_plan_and_team', { task, plan: PLAN, team: TEAM });
  await see('Team of 3');
  await button('Edit qa').click();
  await at.page.getByLabel('Model of qa').selectOption('opus');
  await at.page.getByLabel('Effort of qa').selectOption('high');
  await button('Finish editing qa').click();
  await at.page.getByRole('listitem').filter({ hasText: 'Tests both' }).getByText('Opus 5.6, high effort').waitFor();
  await button('Approve plan and team').click();
  await see('Main is writing the prompts');
  expect(at.app.workspace.state().agents.filter((a) => a.task === task).map((a) => [a.name, a.model, a.effort])).toEqual([['backend', null, null], ['frontend', null, null], ['qa', 'opus', 'high']]);
});

test('plan limits are always in view, and the usage page shows who used what', async () => {
  await teamAtWork();
  const sidebar = at.page.getByRole('navigation', { name: 'Project and inbox' });
  const inAnHour = Date.now() / 1000 + 3600;
  at.app.as('qa').emit({ type: 'limits', windows: [{ name: 'five_hour', used: 0.44, resetsAt: inAnHour }, { name: 'seven_day', used: 0.91, resetsAt: inAnHour + 3 * 86_400 }] });
  await sidebar.getByRole('meter', { name: '5 hours' }).waitFor();
  expect(await sidebar.getByRole('meter', { name: '5 hours' }).getAttribute('aria-valuenow')).toBe('44');
  await sidebar.getByText('91%').waitFor();
  await sidebar.getByText('Almost full').waitFor();

  at.app.as('qa').emit({ type: 'used', read: 1_200_000, written: 8_000, cost: 1.5 });
  at.app.as('backend').emit({ type: 'used', read: 400_000, written: 2_000, cost: 0.25 });
  await sidebar.getByRole('link', { name: /Claude usage/ }).click();
  await at.page.waitForURL(/\/usage$/);
  const row = at.page.getByRole('row').filter({ hasText: /^qa/ });
  expect(await row.innerText()).toMatch(/1\.2M[\s\S]*8k[\s\S]*\$1\.50/);
  await at.page.getByRole('row').filter({ hasText: 'All together' }).getByText('$1.75').waitFor();
});

test('the owner sees how full an agent’s memory is and with what, and can compact or clear it', async () => {
  const task = await teamAtWork();
  await open('qa');
  at.app.as('qa').emit({ type: 'context', used: 160_000, max: 200_000, parts: [{ name: 'Messages', tokens: 148_000 }, { name: 'System tools', tokens: 12_000 }] });
  await at.page.getByRole('meter', { name: 'Memory of qa' }).waitFor();
  await see('160k of 200k tokens');
  await at.page.getByText('What fills it').click();
  await see('148k');
  await button('Compact').click();
  await at.page.getByRole('article', { name: 'You to qa' }).getByText('/compact').waitFor();
  expect(at.app.world.sent.at(-1)).toMatchObject({ command: '/compact' });

  await button('Clear memory').click();
  await button('Clear memory of qa').click();
  await expect.poll(() => agentOf('qa').contextUsed).toBe(0);
  expect(at.app.workspace.activity.of(`${task}/qa`)[0]).toMatchObject({ title: 'Memory cleared by you' });
});

test('typing / offers the commands, and the chosen one runs in that agent', async () => {
  await teamAtWork();
  await message().pressSequentially('@qa /cont');
  await at.page.getByRole('option', { name: /\/context/ }).waitFor();
  await at.page.keyboard.press('Enter');
  expect(await message().inputValue()).toBe('@qa /context ');
  await see('Runs /context in qa');
  await at.page.keyboard.press('Enter');
  await expect.poll(() => at.app.world.sent.at(-1)).toMatchObject({ command: '/context' });
  await at.page.getByRole('article', { name: 'You to qa' }).getByText('Read by qa').waitFor();
  at.app.as('qa').emit({ type: 'turn-ended', text: '**16k** of 1M tokens' });
  await at.page.getByRole('article', { name: 'qa to You' }).getByText('of 1M tokens').waitFor();
  // Typed in full, one Enter is enough.
  await message().pressSequentially('/context');
  await at.page.keyboard.press('Enter');
  await at.page.getByRole('article', { name: 'You to main' }).getByText('/context').waitFor();
});

test('/model and /clear work from the message field', async () => {
  await teamAtWork();
  await message().pressSequentially('@qa /model op');
  await at.page.getByRole('option', { name: /^opus/ }).waitFor();
  await at.page.keyboard.press('Enter');
  await at.page.keyboard.press('Enter');
  await see('qa now uses Opus 5.6');
  expect(agentOf('qa').model).toBe('opus');
  expect(await message().inputValue()).toBe('');
  await write('@qa /model gpt');
  await see('There is no model gpt');
  await write('@qa /clear');
  await button('Clear memory of qa').click();
  await expect.poll(() => at.app.workspace.activity.of(agentOf('qa').id)[0]?.title).toBe('Memory cleared by you');
  await at.page.getByRole('dialog').waitFor({ state: 'detached' });
  await write('/loop 5m');
  await see('starts agents or schedules');
});

test('an agent’s session reads like a terminal: its words, its steps, and its messages in order', async () => {
  await teamAtWork();
  const qa = at.app.as('qa');
  qa.wrote('I will try an **empty** report first.');
  qa.did('test', 'npm run test', '1 failed: empty report', false);
  await qa.use('send_message', { to: 'backend', text: 'It crashes on an empty report' });
  await open('qa');
  await button('Open session').click();
  const session = at.page.getByRole('log', { name: 'Session of qa' });
  await session.getByText('It crashes on an empty report').waitFor();
  const text = await session.innerText();
  const places = ['Build the export', 'I will try an', 'npm run test', 'It crashes on'].map((part) => text.indexOf(part));
  expect(places).toEqual([...places].sort((a, b) => a - b));
  expect(places[0]).toBeGreaterThanOrEqual(0);
  // New things show up at the end, and stay in view.
  for (let i = 0; i < 30; i++) qa.wrote(`Step ${i}`);
  await session.getByText('Step 29').waitFor();
  await expect.poll(async () => session.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(5);

  // What is written here goes to this agent.
  await message().fill('stop and explain');
  await see('To qa');
  await at.page.keyboard.press('Enter');
  await session.getByText('stop and explain').waitFor();
  expect(at.app.workspace.messages.inbox(agentOf('qa').id)[0]).toMatchObject({ text: '@qa stop and explain' });
  await expect.poll(() => at.app.workspace.messages.inbox(agentOf('qa').id)[0]!.state).toBe('read');
});

test('long commands and names don’t push anything out of the agent panel', async () => {
  await teamAtWork();
  at.app.as('qa').did('command', `echo ${'long '.repeat(60)}`, 'ok');
  at.app.as('qa').emit({ type: 'tools', servers: [{ name: 'a-connected-tool-with-a-very-long-name-that-goes-on', status: 'connected' }] });
  await open('qa');
  await at.page.getByText('echo long').first().waitFor();
  expect(await at.page.getByRole('complementary', { name: 'Team' }).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});

test('the new screens also work on a phone, without sideways scrolling', async () => {
  const task = await teamAtWork();
  at.app.as('qa').emit({ type: 'limits', windows: [{ name: 'five_hour', used: 0.44, resetsAt: Date.now() / 1000 + 3600 }] });
  at.app.as('qa').emit({ type: 'used', read: 1_200_000, written: 8_000, cost: 1.5 });
  at.app.as('qa').did('command', `echo ${'long '.repeat(60)}`, 'ok');
  await at.page.setViewportSize({ width: 390, height: 844 });
  for (const place of ['/usage', `/chats/${task}/activity?of=qa`, `/chats/${task}?agent=qa`]) {
    await at.page.goto(`${at.app.url}${place}`);
    await at.page.getByRole('button', { name: 'Menu' }).waitFor();
    await at.page.waitForTimeout(200);
    expect([place, await at.page.evaluate(() => document.documentElement.scrollWidth)]).toEqual([place, 390]);
  }
  expect(await log().count()).toBeLessThanOrEqual(1);
});
