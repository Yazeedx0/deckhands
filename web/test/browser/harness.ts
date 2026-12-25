import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, expect } from 'vitest';
import { PLAN, PROMPT, startApp, TEAM, type StandIn } from './stand-in.ts';

/** A fresh app and browser window for each test, and the steps most tests share. */
export function useApp(options?: Parameters<typeof startApp>[0]) {
  let browser: Browser;
  let app: StandIn;
  let page: Page;
  /** Errors the browser reported. Any left at the end fails the test. */
  let problems: string[] = [];

  beforeAll(async () => { browser = await chromium.launch(); });
  afterAll(async () => { await browser.close(); });
  beforeEach(async () => {
    app = await startApp(options);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    problems = [];
    page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('409')) problems.push(m.text()); });
    page.on('pageerror', (e) => problems.push(String(e)));
    await page.goto(app.link);
  });
  afterEach(async () => {
    await page.context().close();
    await app.stop();
    expect(problems).toEqual([]);
  });

  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
  const see = (text: string | RegExp) => page.getByText(text).first().waitFor();
  const message = () => page.getByRole('combobox', { name: 'Message' });
  const openSettings = async () => {
    await page.getByRole('link', { name: 'Settings' }).click();
    await see('Ready for agents');
  };
  const startTask = async (request = 'Export the report to CSV') => {
    await page.getByRole('link', { name: 'New task' }).click();
    await page.getByLabel('Your request').fill(request);
    await button('Start the task').click();
    await page.waitForURL(/\/chats\/export/);
    return page.url().split('/').at(-1)!;
  };
  /** Prompts are written and wait for the owner. */
  const promptsReady = async () => {
    await openSettings();
    const task = await startTask();
    app.workspace.tasks.proposePlan(task, PLAN, TEAM);
    app.workspace.tasks.approvePlan(task, { team: TEAM, maxAgents: 3 });
    for (const { name } of TEAM) app.workspace.tasks.writePrompt(task, name, PROMPT);
    await see('Check the prompts');
    return task;
  };
  /** Up to a team that works. Tests about the steps before it do them by hand. */
  const teamAtWork = async () => {
    const task = await promptsReady();
    app.workspace.tasks.startAgents(task);
    await page.getByRole('button', { name: /^qa.*Working/ }).first().waitFor();
    return task;
  };
  const openPullRequest = async (task: string) => {
    app.world.head = app.commit(app.CHANGE);
    await app.as('qa').use('record_review', { commit: app.world.head, agreed: true, notes: 'Exported an empty and a full report' });
    await app.as('main').use('submit_for_pr', { task, title: 'Export the report to CSV', summary: 'Adds a CSV download to the report.\nReuses the report query.', readFirst: [{ file: 'src/report/export.ts', reason: 'New core logic' }, { file: 'src/server/routes.ts', reason: 'New public address' }] });
    await page.getByRole('link', { name: /^PR #\d+$/ }).waitFor();
  };
  return {
    get app() { return app; }, get page() { return page; },
    button, see, message, openSettings, startTask, promptsReady, teamAtWork, openPullRequest,
    log: () => page.getByRole('log'),
    write: async (text: string) => { await message().fill(text); await button('Send').click(); },
    /** For tests that break the network on purpose. */
    forgiveNetworkErrors: () => { problems = problems.filter((p) => !/ERR_|Failed to load|network/i.test(p)); },
  };
}
