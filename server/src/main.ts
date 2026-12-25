import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Checks } from './checks.ts';
import { ClaudeLogin } from './claude-login.ts';
import { ClaudeSessions } from './claude-session.ts';
import { Containers } from './containers.ts';
import { openDatabase } from './database.ts';
import { GitHub } from './github.ts';
import { bringOver, claim, ensureScreen, homeOf, portFor, projectRoot } from './home.ts';
import { createWebServer } from './http.ts';
import { LocalHub } from './local-hub.ts';
import { inspectFolder } from './projects.ts';
import { Repositories } from './repositories.ts';
import { Keychain } from './secrets.ts';
import { readSettings } from './settings.ts';
import { Workspace } from './workspace.ts';

const HELP = `
  agents            Opens the project of this folder in your browser
  agents <folder>   Opens the project of another folder

  Its agents work while the command runs. Ctrl+C closes it.
`;
const root = fileURLToPath(new URL('../..', import.meta.url));
const appFolder = process.env.AGENTS_PLATFORM_FOLDER ?? join(homedir(), 'Library/Application Support/Agents Platform');

// The terminal may be closed first, and then nobody can read what we say.
for (const out of [process.stdout, process.stderr]) out.on('error', () => {});
await main(process.argv.slice(2)).catch((error) => {
  console.error(`\n  ${error instanceof Error ? error.message : String(error)}.\n`);
  process.exit(1);
});

async function main(given: string[]): Promise<void> {
  if (given.some((word) => word.startsWith('-')) || given.length > 1) return console.log(HELP);
  const project = await projectRoot(resolve(given[0] ?? '.')).catch((error: Error) => { throw new Error(`${error.message}. Go to the folder of your project, and run "agents" there`); });
  const home = homeOf(appFolder, project);

  const place = await claim(home);
  if (!place) throw new Error(`${basename(project)} is just opening or closing in another terminal. Try again in a moment`);
  if ('port' in place) {
    const link = linkTo(place.port);
    console.log(`\n  ${basename(project)} is already open: ${link}\n`);
    return openInBrowser(link);
  }

  const settings = readSettings(join(appFolder, 'settings.json'));
  const webFolder = await ensureScreen(root);
  const database = join(home, 'app.sqlite');
  if (!existsSync(database)) bringOver(join(appFolder, 'app.sqlite'), database, project);
  const db = openDatabase(database);
  const containers = new Containers({ memory: settings.containerMemory });
  const workspace = new Workspace({
    db, containers, settings: { ...settings, retryAfterMs: [30_000, 120_000, 600_000] },
    secrets: new Keychain('security', settings.claudeFolder ? new ClaudeLogin({ folder: settings.claudeFolder }) : undefined), github: new GitHub(), inspect: inspectFolder,
    repositories: new Repositories({ containers, folder: join(appFolder, 'repositories') }), localHub: new LocalHub({ folder: join(appFolder, 'repositories') }),
    makeChecks: (parts) => { const checks = new Checks({ containers, ...parts }); return (...args) => checks.run(...args); },
    makeSessions: (parts) => { const sessions = new ClaudeSessions({ containers, ...parts }); return { start: (...args) => sessions.start(...args), endLeftovers: (id) => sessions.endLeftovers(id), wasReceived: (...args) => sessions.wasReceived(...args), offers: (agent) => sessions.offers(agent) }; },
  });
  workspace.events.prune(20_000);
  // Until Docker is ready, everything that needs it waits.
  workspace.reportProblem('Getting Docker ready for the agents. The first time takes a few minutes.');
  if (workspace.state().projects.length === 0) await workspace.addProject(project);

  const server = createWebServer(workspace, { key: readOrMakeKey(), webFolder });
  const port = await listen(server, portFor(appFolder, home, settings.port));

  let closing = false;
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => {
      if (closing) process.exit(1);
      closing = true;
      place.isClosing();
      console.log('\nClosing the agents\' sessions. Press Ctrl+C again to skip this.');
      void workspace.shutDown().finally(() => { server.closeAllConnections(); db.close(); place.release(); process.exit(0); });
    });
  }

  place.isOpenAt(port);
  const link = linkTo(port);
  console.log(`\n  ${basename(project)} is open in your browser: ${link}\n\n  Its agents work while this runs. Press Ctrl+C to close it.\n`);
  openInBrowser(link);

  // Some things only become urgent with time, such as an agent that stays blocked.
  let listed = '';
  setInterval(() => {
    const now = JSON.stringify(workspace.state().needsYou.map((n) => [n.kind, n.task, n.agent]));
    if (now !== listed) workspace.events.publish('tick', {});
    listed = now;
  }, 30_000);
  void prepare(workspace, containers);
}

/** Another program may have the port, and then the next one is as good. */
async function listen(server: Server, first: number): Promise<number> {
  for (let port = first; ; port++) {
    const isOurs = await new Promise<boolean>((done, fail) => {
      server.once('error', (error: NodeJS.ErrnoException) => { if (error.code === 'EADDRINUSE' && port < first + 100) done(false); else fail(error); });
      server.listen(port, '127.0.0.1', () => { server.removeAllListeners('error'); done(true); });
    });
    if (isOurs) return port;
    server.removeAllListeners('listening');
  }
}

function linkTo(port: number): string { return `http://127.0.0.1:${port}/?key=${readOrMakeKey()}`; }

/** The link is also in the terminal, so it doesn't matter if this fails. */
function openInBrowser(link: string): void { execFile('open', [link], () => {}); }

async function prepare(workspace: Workspace, containers: Containers): Promise<void> {
  for (let said = ''; ;) {
    try {
      await containers.ensureImage(join(root, 'docker/agent'));
      await workspace.recover();
      break;
    } catch (error) {
      const problem = error instanceof Error ? error.message : String(error);
      if (problem !== said) console.error(`Agents can't run yet: ${problem}\nTrying again every 10 seconds.`);
      said = problem;
      workspace.reportProblem(`${problem} The app tries again every 10 seconds.`);
      await new Promise((resolve) => { setTimeout(resolve, 10_000); });
    }
  }
  void watchPullRequests(workspace);
}

async function watchPullRequests(workspace: Workspace): Promise<void> {
  for (;;) {
    await workspace.watcher.check();
    await new Promise((resolve) => { setTimeout(resolve, 60_000); });
  }
}

/** One key for all projects, because a browser can't tell two ports of this Mac apart. */
function readOrMakeKey(): string {
  const path = join(appFolder, 'key');
  try { writeFileSync(path, randomBytes(32).toString('base64url'), { mode: 0o600, flag: 'wx' }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  return readFileSync(path, 'utf8').trim();
}
