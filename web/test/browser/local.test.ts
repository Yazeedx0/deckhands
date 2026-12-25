// A project that is not on GitHub.
import { expect, test } from 'vitest';
import { useApp } from './harness.ts';

const at = useApp({ local: true });
const { button, see, openSettings, teamAtWork, openPullRequest } = at;
const dialog = () => at.page.getByRole('dialog');

test('the settings say where agents get the files from, and nothing asks for GitHub', async () => {
  await openSettings();
  await see('Not on GitHub');
  await see(at.app.code);
  await see('These files look like secrets');
});

test('the owner reads the change in the app and puts it into the folder with one button', async () => {
  const task = await teamAtWork();
  await openPullRequest(task);
  await see('PR #1 is ready for you');
  expect(await at.page.getByRole('log').innerText()).not.toMatch(/GitHub/);
  await button('Review the PR').click();
  await at.page.getByRole('heading', { name: 'Export the report to CSV', level: 2 }).waitFor();
  expect(await at.page.locator('main').innerText()).not.toMatch(/GitHub/);

  await button('Put it in my folder').click();
  await dialog().getByText(at.app.code).waitFor();
  await dialog().getByRole('button', { name: 'Put it in my folder' }).click();
  await at.page.getByText('In your folder', { exact: true }).waitFor();
  expect(at.app.world.folder.has).toEqual([at.app.world.head]);
  expect(at.app.workspace.tasks.get(task).state).toBe('merged');
  await expect.poll(() => button('Put it in my folder').count()).toBe(0);
});

test('if the folder changed in the same places, the owner reads what happens next', async () => {
  const task = await teamAtWork();
  await openPullRequest(task);
  at.app.world.folder.conflicts = true;
  await at.page.goto(`${at.app.url}/chats/${task}/pr`);
  await button('Put it in my folder').click();
  await dialog().getByRole('button', { name: 'Put it in my folder' }).click();
  await dialog().getByText('Nothing was changed').waitFor();
  await dialog().getByText('src/server/routes.ts').waitFor();
  expect(at.app.workspace.tasks.get(task).state).toBe('in-review');
});

test('deleting a task says that its work is gone, because nobody else has it', async () => {
  const task = await teamAtWork();
  await openPullRequest(task);
  await button('More').click();
  await at.page.getByRole('menuitem', { name: 'Delete task' }).click();
  await dialog().getByText('PR #1 is not in your folder, so its code is gone too').waitFor();
});
