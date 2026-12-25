import { expect, test } from 'vitest';
import { useApp } from './harness.ts';

const at = useApp();
const notes = () => at.page.evaluate(() => (window as unknown as { notes: number }).notes);
const listen = () => at.page.evaluate(() => {
  const counted = window as unknown as { notes: number };
  counted.notes = 0;
  const { start } = OscillatorNode.prototype;
  OscillatorNode.prototype.start = function (when) { counted.notes++; start.call(this, when); };
});

test('a message to the owner makes one sound, and messages between agents make none', async () => {
  await at.teamAtWork();
  await listen();
  await at.app.as('qa').use('send_message', { to: 'backend', text: 'Is it ready to test?' });
  await at.see('Is it ready to test?');
  expect(await notes()).toBe(0);
  await at.app.as('qa').use('send_message', { to: 'owner', text: 'Should guests export too?' });
  await expect.poll(notes).toBe(2);
  // Reading it announces it again.
  await at.page.waitForTimeout(1_700);
  expect(await notes()).toBe(2);
});

test('the sound can be turned off in the inbox, and stays off', async () => {
  await at.teamAtWork();
  await at.page.getByRole('link', { name: /^Inbox/ }).click();
  await at.page.getByLabel('Sound for new messages').uncheck();
  await at.page.reload();
  const box = at.page.getByLabel('Sound for new messages');
  await box.waitFor();
  expect(await box.isChecked()).toBe(false);
  await at.page.getByRole('heading', { name: 'Inbox' }).click();
  await listen();
  await at.app.as('qa').use('send_message', { to: 'owner', text: 'Should guests export too?' });
  await at.see('Should guests export too?');
  expect(await notes()).toBe(0);
  await box.check();
  await expect.poll(notes).toBe(2);
});
