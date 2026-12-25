import { expect, test } from 'vitest';
import { useApp } from './harness.ts';

const at = useApp();
const { button, log, see, write, teamAtWork, openPullRequest } = at;
const gone = (text: string) => expect.poll(() => at.page.getByText(text).count()).toBe(0);
const dialog = () => at.page.getByRole('dialog');
const more = async (name: string) => { await button('More').click(); await at.page.getByRole('menuitem', { name }).click(); };
/** Points at a message, which shows its button, and presses it. */
const deleteMessage = async (text: string) => {
  const message = log().getByRole('article').filter({ hasText: text });
  await message.hover();
  await message.getByRole('button', { name: 'Delete message' }).click();
};

test('a message can be deleted, and is gone from every open screen', async () => {
  const task = await teamAtWork();
  await app().as('backend').use('send_message', { to: 'owner', text: 'The key is abc' });
  await app().as('backend').use('send_message', { to: 'owner', text: 'The export works' });
  await log().getByText('The key is abc').waitFor();
  const other = await at.page.context().newPage();
  await other.goto(`${at.app.url}/inbox`);
  await other.getByText('The key is abc').waitFor();

  await deleteMessage('The key is abc');
  await dialog().getByText('for good').waitFor();
  await dialog().getByRole('button', { name: 'Go back' }).click();
  await see('The key is abc');
  await deleteMessage('The key is abc');
  await dialog().getByRole('button', { name: 'Delete message' }).click();
  await gone('The key is abc');
  await expect.poll(() => other.getByText('The key is abc').count()).toBe(0);
  await see('The export works');
  await at.page.reload();
  await see('The export works');
  await gone('The key is abc');

  // Also straight from the inbox.
  await other.getByRole('button', { name: /Delete message from backend/ }).click();
  await other.getByRole('dialog').getByRole('button', { name: 'Delete message' }).click();
  await gone('The export works');
  expect(at.app.workspace.messages.inChat(task).some((m) => m.to === 'owner')).toBe(false);
});

test('the owner hears what deleting a message can’t undo, and what it still can', async () => {
  await teamAtWork();
  await write('@backend @qa use the old address');
  await see('Read by backend, qa');
  await deleteMessage('use the old address');
  await dialog().getByText('backend and qa have read it and still remember it').waitFor();
  await dialog().getByRole('button', { name: 'Delete message' }).click();
  // Both copies are gone, not only one of them.
  await gone('use the old address');

  at.app.world.reads = false;
  await write('@backend never mind');
  await deleteMessage('never mind');
  await dialog().getByText('backend has not read it yet, so it never will').waitFor();
  await dialog().getByRole('button', { name: 'Delete message' }).click();
  await gone('never mind');
});

test('all messages of a chat can be deleted at once, also in the project’s own chat', async () => {
  await at.page.getByRole('heading', { level: 1, name: 'shop' }).waitFor();
  await write('Hello main');
  await see('Read by main');
  await more('Delete all messages');
  await dialog().getByRole('button', { name: 'Delete all messages' }).click();
  await gone('Hello main');
  await see('Ask main anything');
  // There is no task here that could be deleted.
  await button('More').click();
  expect(await at.page.getByRole('menuitem', { name: 'Delete task' }).count()).toBe(0);
  await at.page.keyboard.press('Escape');
  expect(await at.page.getByRole('menu').count()).toBe(0);
});

test('a task can be deleted while its agents work, and the owner lands in the project’s chat', async () => {
  const task = await teamAtWork();
  await openPullRequest(task);
  const other = await at.page.context().newPage();
  await other.goto(`${at.app.url}/chats/${task}`);
  await other.getByRole('heading', { level: 1, name: 'Export the report to CSV' }).waitFor();
  await more('Delete task');
  await dialog().getByText('PR #14 stays open on GitHub').waitFor();
  await dialog().getByRole('button', { name: 'Delete task' }).click();
  await at.page.getByRole('heading', { level: 1, name: 'shop' }).waitFor();
  expect(await at.page.getByRole('navigation', { name: 'Project and inbox' }).getByText('Export the report to CSV').count()).toBe(0);
  await other.getByText('There is no such chat').waitFor();
  expect(at.app.workspace.state().tasks).toEqual([]);
  // Main hears of it where the owner can see that.
  await log().getByText('The owner deleted the task').waitFor();
});

test('a finished task can be deleted too, and on a phone everything is in reach', async () => {
  const task = await teamAtWork();
  await at.app.workspace.cancelTask(task);
  await at.page.setViewportSize({ width: 375, height: 800 });
  await see('This task is cancelled');
  const width = await at.page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(375);
  await more('Delete task');
  await dialog().getByRole('button', { name: 'Delete task' }).click();
  await at.page.getByRole('heading', { level: 1, name: 'shop' }).waitFor();
});

test('without a mouse, the button on a message is always there', async () => {
  await write('Hello main');
  const context = await at.page.context().browser()!.newContext({ viewport: { width: 375, height: 800 }, hasTouch: true, isMobile: true });
  const phone = await context.newPage();
  await phone.goto(at.app.link);
  const message = phone.getByRole('article').filter({ hasText: 'Hello main' });
  expect(await message.getByRole('button', { name: 'Delete message' }).evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
  await message.getByRole('button', { name: 'Delete message' }).tap();
  await phone.getByRole('dialog').getByRole('button', { name: 'Delete message' }).tap();
  await gone('Hello main');
  await context.close();
});

function app() { return at.app; }
