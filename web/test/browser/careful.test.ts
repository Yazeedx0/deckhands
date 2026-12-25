// Nothing the owner types may be lost, nothing unseen may count as seen, and nothing may leave them stuck.
import { expect, test } from 'vitest';
import { useApp } from './harness.ts';
import { PLAN, PROMPT, TEAM } from './stand-in.ts';

const at = useApp();
const { button, log, see, write, message, openSettings, startTask, promptsReady, teamAtWork, openPullRequest } = at;
const say = (text: string, from = 'qa') => at.app.as(from).use('send_message', { to: 'owner', text });
const unread = () => Object.values(at.app.workspace.state().unread).reduce((a, b) => a + b, 0);
const isOnScreen = (text: string) => at.page.getByText(text, { exact: true }).last().evaluate((el) => {
  const [box, view] = [el.getBoundingClientRect(), el.closest('[role=log]')!.getBoundingClientRect()];
  return box.top >= view.top && box.bottom <= view.bottom;
});
const promptOf = (name: string) => at.page.getByRole('region', { name: `${name}'s prompt` });

test('after starting only one agent, the others can still be started', async () => {
  const task = await promptsReady();
  await button('Start only backend').click();
  await at.page.getByRole('button', { name: /^backend.*Working/ }).first().waitFor();
  await at.page.getByRole('region', { name: 'Needs you' }).getByText('Prompts to check and start').waitFor();
  await button('Start all 2').click();
  await expect.poll(() => at.app.workspace.state().agents.filter((a) => a.task === task).map((a) => a.state)).toEqual(['working', 'working', 'working']);
  await at.page.getByRole('region', { name: 'Needs you' }).waitFor({ state: 'detached' });
});

test('only messages that were on screen count as read', async () => {
  await teamAtWork();
  await at.page.getByRole('link', { name: /Inbox/ }).click();
  for (let i = 1; i <= 25; i++) await say(`Finding number ${i}.\n\nWith some details below it.`);
  await at.page.getByRole('link', { name: /Finding number 1\./ }).click();
  await log().getByText('Finding number 1.', { exact: true }).waitFor();
  await expect.poll(unread).toBeLessThan(25);
  await at.page.waitForTimeout(300);
  expect(unread()).toBeGreaterThan(10);
  expect(at.app.workspace.messages.inbox('owner')[0]!.state).toBe('waiting');
  // The button leads to the newest ones, and works with a mouse.
  await button(/new$/).click();
  await expect.poll(() => isOnScreen('Finding number 25.')).toBe(true);
  await expect.poll(() => at.app.workspace.messages.inbox('owner')[0]!.state).toBe('read');
});

test('after opening a message from the inbox, the chat follows new messages again', async () => {
  await teamAtWork();
  await at.page.getByRole('link', { name: /Inbox/ }).click();
  await say('The first');
  await at.page.getByRole('link', { name: /The first/ }).click();
  await log().getByText('The first').waitFor();
  for (let i = 1; i <= 12; i++) await say(`Update ${i}\n\nMore\n\nand more`);
  await expect.poll(() => isOnScreen('Update 12')).toBe(true);
});

test('a prompt that is still being edited is saved before its agent starts', async () => {
  const task = await promptsReady();
  await promptOf('backend').getByRole('button', { name: 'Edit' }).click();
  await promptOf('backend').getByLabel('Your files').fill('Only the export folder');
  await button('Save changes and start all 3').click();
  await expect.poll(() => at.app.workspace.tasks.promptVersions(task, 'backend').at(-1)?.files).toBe('Only the export folder');
  await expect.poll(() => at.app.workspace.messages.inChat(task).some((m) => m.to === `${task}/backend` && m.text.includes('Only the export folder'))).toBe(true);
});

test('unfinished work on a plan, a prompt, or a request is still there after looking elsewhere', async () => {
  await openSettings();
  await at.page.getByRole('link', { name: 'New task' }).click();
  await at.page.getByLabel('Your request').fill('Export the report, but');
  await at.page.getByRole('link', { name: /Inbox/ }).click();
  await at.page.goBack();
  expect(await at.page.getByLabel('Your request').inputValue()).toBe('Export the report, but');
  const task = await startTask();
  await at.app.as('main').use('propose_plan_and_team', { task, plan: PLAN, team: TEAM });
  await button('Remove frontend').click();
  await at.page.getByRole('link', { name: 'Activity' }).click();
  await at.page.getByRole('link', { name: 'Chat', exact: true }).click();
  await see('Team of 2');
});

test('a new plan never replaces the owner’s changes without saying so, and an old one can’t be approved', async () => {
  await openSettings();
  const task = await startTask();
  await at.app.as('main').use('propose_plan_and_team', { task, plan: PLAN, team: TEAM });
  await button('Remove frontend').click();
  await at.app.as('main').use('propose_plan_and_team', { task, plan: { ...PLAN, what: 'Something else' }, team: TEAM });
  await see('Something else');
  await see('Main sent a new plan while you were changing the last one.');
  await button('Use my team again').click();
  await see('Team of 2');
  // The screen is a moment behind: what it shows is not what would be approved.
  await at.page.route('**/api/state', (route) => route.abort());
  await at.app.as('main').use('propose_plan_and_team', { task, plan: { ...PLAN, what: 'Something unseen' }, team: TEAM });
  await button('Approve plan and team').click();
  await at.page.getByRole('alert').getByText(/Main changed the plan/).waitFor();
  expect(at.app.workspace.state().tasks[0]!.state).toBe('plan-ready');
  at.forgiveNetworkErrors();
});

test('a commit that arrives while the owner reads is announced, and is not marked as looked at', async () => {
  const task = await teamAtWork();
  await openPullRequest(task);
  const first = at.app.world.head;
  await at.page.getByRole('link', { name: 'PR #14', exact: true }).click();
  const file = at.page.getByRole('region', { name: 'src/report/export.ts' });
  await file.getByRole('button', { name: 'Ask about line 4' }).click();
  await file.getByLabel(/Ask backend/).fill('Why is this async?');
  at.app.world.head = at.app.commit({ 'src/report/export.ts': 'export const exportCsv = () => "";\n' });
  await at.app.as('main').use('add_commits_to_pr', { task });
  await see('New commits arrived while you were reading.');
  expect(await file.getByLabel(/Ask backend/).inputValue()).toBe('Why is this async?');
  await button('Mark as looked at').click();
  await expect.poll(() => at.app.workspace.state().pullRequests[0]!.seenCommit).toBe(first);
  await button('Show the newest version').click();
  await button('New since you last looked (1 file)').click();
  await see('+export const exportCsv');
});

test('a link to a line scrolls there once, and not again with every update', async () => {
  const task = await teamAtWork();
  await openPullRequest(task);
  await at.page.goto(`${at.app.url}/chats/${task}/pr?file=routes.ts&line=2`);
  const row = at.page.getByRole('region', { name: 'src/server/routes.ts' }).getByRole('button', { name: 'Ask about line 2' });
  await row.waitFor();
  const scroller = at.page.getByRole('region', { name: 'Map of the change' }).locator('xpath=ancestor::*[contains(@class,"overflow-y-auto")][1]');
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await at.page.waitForTimeout(300);
  await scroller.evaluate((el) => { el.scrollTop = 0; });
  at.app.as('qa').emit({ type: 'used', read: 1000, written: 10 });
  await at.page.waitForTimeout(400);
  expect(await scroller.evaluate((el) => el.scrollTop)).toBe(0);
});

test('a message that arrives above a long card is seen, and does not move a field that is being filled in', async () => {
  await promptsReady();
  await at.app.as('main').use('send_message', { chat: at.page.url().split('/').at(-1), to: 'owner', text: 'One question first' });
  await expect.poll(() => isOnScreen('One question first')).toBe(true);
  await expect.poll(unread).toBe(0);
  await promptOf('qa').getByRole('button', { name: 'Edit' }).click();
  const field = promptOf('qa').getByLabel('Done when');
  await field.click();
  const before = (await field.boundingBox())!.y;
  await at.app.as('main').use('send_message', { chat: at.page.url().split('/').at(-1), to: 'owner', text: 'And another' });
  await log().getByText('And another').waitFor();
  await at.page.waitForTimeout(200);
  expect(Math.abs((await field.boundingBox())!.y - before)).toBeLessThan(120);
  await field.pressSequentially('!');
  expect(await field.inputValue()).toContain('!');
});

test('"Write to" keeps what was already typed, and leads to the message field from anywhere', async () => {
  await teamAtWork();
  await at.app.as('frontend').use('report_blocked', { by: 'backend', reason: 'No address yet' });
  await message().fill('please hurry');
  await button('Write to backend').click();
  expect(await message().inputValue()).toBe('@backend please hurry');
  await at.page.getByRole('link', { name: 'Activity' }).click();
  await button('Write to backend').click();
  await expect.poll(() => message().evaluate((el) => el === document.activeElement)).toBe(true);
  expect(await message().inputValue()).toBe('@backend please hurry');
  await at.page.setViewportSize({ width: 390, height: 844 });
  await button('Team').click();
  await button('Write to backend').click();
  await expect.poll(() => at.page.getByRole('complementary', { name: 'Team' }).isVisible()).toBe(false);
});

test('agents that go in circles continue when the owner tells them what to do', async () => {
  await teamAtWork();
  for (let i = 0; i < 5; i++) {
    await at.app.as('qa').use('send_message', { to: 'backend', text: `No ${i}` });
    await at.app.as('backend').use('send_message', { to: 'qa', text: `Yes ${i}` });
  }
  await see('Two agents are going in circles');
  await write('@qa @backend use the first version');
  await at.page.getByRole('article', { name: 'You to qa, backend' }).getByText('Read by qa, backend').waitFor();
  await at.page.getByRole('heading', { name: 'Two agents are going in circles' }).waitFor({ state: 'detached' });
});

test('text with an @ that is not an agent can be sent', async () => {
  await teamAtWork();
  await write('Please add @types/node and `@media print`');
  await at.page.getByRole('article', { name: 'You to main' }).getByText('Please add').waitFor();
  await message().fill('@media print');
  await see('There is no media in this chat.');
  await see('put it in `backticks`');
});

test('a problem that stops all agents is shown, and disappears by itself', async () => {
  await openSettings();
  at.app.workspace.reportProblem('Docker is not running.');
  await see('Docker is not running.');
  at.app.workspace.reportProblem(undefined);
  await at.page.getByText('Docker is not running.').waitFor({ state: 'detached' });
});

test('lists load again after a failure, without flooding the app with requests', async () => {
  await teamAtWork();
  let requests = 0;
  await at.page.route('**/api/{inbox,activity}**', (route) => { requests++; return route.abort(); });
  await at.page.getByRole('button', { name: /^qa/ }).first().click();
  await see('Loading');
  await at.page.waitForTimeout(500);
  expect(requests).toBeLessThan(6);
  await at.page.unroute('**/api/{inbox,activity}**');
  await see('all read');
  at.forgiveNetworkErrors();
});

test('choosing a file or an agent moves the keyboard there too', async () => {
  const task = await teamAtWork();
  await at.page.getByRole('button', { name: /^qa/ }).first().click();
  await expect.poll(() => at.page.evaluate(() => document.activeElement?.textContent)).toBe('qa');
  await openPullRequest(task);
  await at.page.getByRole('link', { name: 'PR #14', exact: true }).click();
  await at.page.getByRole('region', { name: 'Reading order' }).getByRole('button', { name: /routes\.ts/ }).click();
  await expect.poll(() => at.page.evaluate(() => document.activeElement?.closest('section')?.getAttribute('aria-label'))).toBe('src/server/routes.ts');
  await at.page.keyboard.press('Tab');
  await at.page.keyboard.press('ArrowDown');
  expect(await at.page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Ask about line 2');
});

test('the connection is not called lost while the page is only just opening', async () => {
  await openSettings();
  await at.page.addInitScript(() => {
    new MutationObserver(() => { if (document.body?.innerText.includes('connection to the app is lost')) (window as { sawLost?: boolean }).sawLost = true; }).observe(document, { childList: true, subtree: true });
  });
  await at.page.reload();
  await see('Commands');
  expect(await at.page.evaluate(() => (window as { sawLost?: boolean }).sawLost ?? false)).toBe(false);
});

test('what the owner has to press is in view, however long the card is', async () => {
  const inView = async (name: string) => {
    await button(name).waitFor();
    return button(name).evaluate((el) => {
      const [box, view] = [el.getBoundingClientRect(), el.closest('[role=log]')!.getBoundingClientRect()];
      return box.top >= view.top && box.bottom <= view.bottom && document.elementFromPoint(box.left + 5, box.top + 5) === el;
    });
  };
  await openSettings();
  const task = await startTask();
  await at.app.as('main').use('propose_plan_and_team', { task, plan: { ...PLAN, why: `${PLAN.why}. `.repeat(12) }, team: TEAM });
  await expect.poll(() => inView('Approve plan and team')).toBe(true);
  await button('Approve plan and team').click();
  for (const { name } of TEAM) await at.app.as('main').use('write_agent_prompt', { task, name, prompt: PROMPT });
  await expect.poll(() => inView('Start all 3')).toBe(true);
});

test('a check that also fails without the change is not called harmless, and both outputs can be compared', async () => {
  const task = await teamAtWork();
  at.app.world.checks = [{ command: 'npm run test', ok: false, output: '2 failed: old, export', knownBefore: true, before: '1 failed: old' }];
  await openPullRequest(task);
  await at.page.getByRole('link', { name: 'PR #14', exact: true }).click();
  await see('Checks also fail without this change');
  await at.page.getByText('What was checked').click();
  await at.page.getByText('npm run test').click();
  for (const text of ['With this change', '2 failed: old, export', 'Without it', '1 failed: old']) await at.page.getByText(text, { exact: true }).waitFor();
});

test('a PR that conflicts with other work says so', async () => {
  const task = await teamAtWork();
  await openPullRequest(task);
  await at.page.getByRole('link', { name: 'PR #14', exact: true }).click();
  await see('Checks passed');
  at.app.world.github = { ...at.app.world.github, conflicts: true };
  await at.app.workspace.watcher.check();
  await see('Conflicts with other work');
});

test('when Claude’s limit is reached, the owner sees until when, or that it is not known', async () => {
  await teamAtWork();
  const at3 = new Date(); at3.setHours(15, 0, 0, 0);
  at.app.as('backend').emit({ type: 'usage-limit', resetsAt: at3.getTime() / 1000 });
  await see(/It resets at (0?3:00 PM|15:00)/);
  await button('Resume all').first().click();
  await expect.poll(() => at.page.getByText('usage limit is reached').count()).toBe(0);
  at.app.as('backend').emit({ type: 'usage-limit', resetsAt: undefined });
  await see(/didn’t say when it ends/);
});
