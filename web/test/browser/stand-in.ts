// The real app, with scripted agents in place of Claude, Docker, and GitHub. Only for tests.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { Effort } from '../../../server/src/agents.ts';
import type { Learned } from '../../../server/src/claude-info.ts';
import { openDatabase } from '../../../server/src/database.ts';
import type { CheckResult } from '../../../server/src/delivery.ts';
import type { PullRequestOnGitHub } from '../../../server/src/github.ts';
import { createWebServer } from '../../../server/src/http.ts';
import type { SessionEvent } from '../../../server/src/runner.ts';
import { Workspace, type SessionParts } from '../../../server/src/workspace.ts';

const ALL: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const OFFERS: Learned = {
  type: 'offers',
  models: [
    { value: 'default', id: 'claude-sonnet-5-6', name: 'Default (recommended)', description: 'Sonnet 5.6 · Most efficient for simpler tasks', efforts: ALL },
    { value: 'sonnet', id: 'claude-sonnet-5-6', name: 'Sonnet', description: 'Sonnet 5.6 · Most efficient for simpler tasks', efforts: ALL },
    { value: 'opus', id: 'claude-opus-5-6', name: 'Opus', description: 'Opus 5.6 · For complex work and everyday tasks', efforts: ALL },
    { value: 'haiku', id: 'claude-haiku-5-5', name: 'Haiku', description: 'Haiku 5.5 · Fastest for quick answers', efforts: [] },
  ],
  commands: [
    ['compact', '<what to keep>', 'Free up context by summarizing the conversation so far'], ['context', '', 'Show current context usage'], ['usage', '', 'Show session cost and plan usage'],
    ['code-review', '[low|medium|high]', 'Review the current diff for bugs'], ['init', '', 'Initialize a new CLAUDE.md file with codebase documentation'], ['loop', '[interval] [prompt]', 'Run a prompt on an interval'], ['security-review', '', 'Complete a security review of the pending changes'],
  ].map(([name, hint, description]) => ({ name: name!, hint: hint!, description: description! })),
};
const KEY = 'test-key-test-key-test-key-test-key';

const BASE: Record<string, string> = {
  'package.json': '{ "scripts": { "test": "vitest run", "lint": "eslint ." } }\n',
  'src/report/query.ts': 'export const rows = async () => [] as { day: string; total: number }[];\n',
  'src/report/page.tsx': 'import { rows } from "./query";\nexport const Page = () => rows();\n',
  'src/server/routes.ts': 'export const routes = ["/report"];\n',
  'src/old-export.ts': 'export const old = 1;\n',
};
const CHANGE: Record<string, string | null> = {
  'src/report/export.ts': `import { rows } from "./query";\n\n/** Turns the report into CSV. */\nexport async function exportCsv(): Promise<string> {\n  const data = await rows();\n  const lines = data.map((row) => [row.day, row.total].map(quote).join(","));\n  return ["day,total", ...lines].join("\\n");\n}\n\nconst quote = (value: unknown) => \`"\${String(value).replaceAll('"', '""')}"\`;\n`,
  'src/report/ExportButton.tsx': 'import { exportCsv } from "./export";\nexport const ExportButton = () => <button onClick={() => exportCsv()}>Export</button>;\n',
  'src/report/page.tsx': 'import { rows } from "./query";\nimport { ExportButton } from "./ExportButton";\nexport const Page = () => [rows(), ExportButton()];\n',
  'src/server/routes.ts': 'import { exportCsv } from "../report/export";\nexport const routes = ["/report", "/report.csv"];\nexport const csv = exportCsv;\n',
  'src/server/auth/permissions.ts': 'export const mayExport = (role: string) => role !== "guest";\n',
  'src/old-export.ts': null,
  'test/export.test.ts': 'import { exportCsv } from "../src/report/export";\ntest("empty", async () => { expect(await exportCsv()).toBe("day,total"); });\n',
};

/** local: a project that is not on GitHub. */
export async function startApp({ local = false } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'browser-test-'));
  const code = join(folder, 'shop');
  const git = (...args: string[]) => execFileSync('git', ['-C', code, '-c', 'user.name=backend (agent)', '-c', 'user.email=agent@localhost', ...args], { encoding: 'utf8' }).trim();
  const commit = (files: Record<string, string | null>) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(code, path)), { recursive: true });
      if (text === null) rmSync(join(code, path)); else writeFileSync(join(code, path), text);
    }
    git('add', '-A'); git('commit', '-qm', 'change');
    return git('rev-parse', 'HEAD');
  };
  mkdirSync(code); git('init', '-q', '-b', 'main');
  const base = commit(BASE);

  const world = {
    head: base, checks: [{ command: 'npm run test', ok: true, output: '12 passed', knownBefore: false }] as CheckResult[],
    github: { state: 'open', commit: '', conflicts: false, checks: [], comments: [] } as PullRequestOnGitHub,
    /** Whether agents take messages in as soon as they get them. */
    reads: true,
    /** What was handed to agents. */
    sent: [] as { text: string; now: boolean; command: string | null }[],
    /** Models and efforts that running agents were switched to. */
    used: [] as { agent: string; model: string | null; effort: string | null }[],
    refusesModels: false,
    /** The owner's folder, for a project that is not on GitHub. */
    folder: { conflicts: false, has: [] as string[] },
  };
  let session: SessionParts;
  const live = new Map<string, (event: SessionEvent) => void>();
  const secrets = new Map<string, string>();
  const db = openDatabase(join(folder, 'app.sqlite'));
  const workspace = new Workspace({
    db, settings: { maxOpenAgents: 5, circleLimit: 10, maxTries: 3, blockedMinutes: 10 },
    secrets: { get: (n) => secrets.get(n), set: (n, v) => { secrets.set(n, v); }, claudeToken: () => 'stand-in-token', renewClaudeLogin: async () => {} },
    containers: { ensure: async () => {} },
    repositories: {
      add: async () => {}, connect: async () => {}, deleteTask: async () => {}, hasCode: async () => true, putBack: async () => {}, open: async () => {}, refresh: async () => {}, workingCopy: async () => '', takeOut: async () => world.head,
      push: async () => ({ result: 'pushed', commit: world.head }), bringIn: async () => {}, defaultBranch: () => 'main', defaultCommit: async () => base, mergeBase: async () => base,
      authors: async () => Object.fromEntries(Object.keys(CHANGE).map((path) => [path, 'backend (agent)'])), pathOf: () => code,
    },
    github: { stateOf: async () => world.github.state, open: async () => ({ number: 14, url: 'https://github.com/yaz/shop/pull/14' }), read: async () => ({ ...world.github, commit: world.head }), whoAmI: async () => 'yaz', approvalsNeeded: async () => 0 },
    localHub: {
      remoteOf: () => '', take: async () => ({ notes: ["These files look like secrets, so agents don't get them: .env. You can give agents test values below"] }), forget: async () => {},
      stateOf: async (_project, commit) => (world.folder.has.includes(commit) ? 'merged' : 'open'), conflicts: async () => world.folder.conflicts,
      put: async (_project, _path, _task, commit) => { if (world.folder.conflicts) return { result: 'conflicts', files: ['src/server/routes.ts'] }; world.folder.has.push(commit); return { result: 'done' }; },
    },
    inspect: async () => (local ? { remote: '', notes: [] } : { remote: 'git@github.com:yaz/shop.git', notes: ["2 commits are not on GitHub yet, so agents won't have them"] }),
    makeChecks: () => async () => world.checks,
    makeSessions: (parts) => {
      session = parts;
      return { endLeftovers: async () => {}, wasReceived: async () => false, offers: async () => OFFERS, start: (agent, emit) => {
        live.set(agent.id, emit);
        return {
          send: (message, now) => { world.sent.push({ text: message.text, now, command: message.command }); if (world.reads) setTimeout(() => { if (live.get(agent.id) === emit) emit({ type: 'read', messageId: message.id }); }, 30); },
          carryOn: () => {}, use: async (choice) => { if (world.refusesModels) throw new Error('Model not found'); world.used.push({ agent: agent.id, ...choice }); }, close: async () => { live.delete(agent.id); },
        };
      } };
    },
  });
  const { project } = await workspace.addProject(code);
  await workspace.ready(project.id);
  const server = createWebServer(workspace, { key: KEY, webFolder: fileURLToPath(new URL('../../dist', import.meta.url)) });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  /** Acts as one agent, through the same tools the real one gets. */
  const as = (name: string) => {
    const agent = workspace.state().agents.findLast((a) => a.name === name)!;
    return {
      use: async (toolName: string, input: Record<string, unknown>) => {
        const tool = session.tools(agent).find((t) => t.name === toolName)!;
        const result = await tool.handler(z.object(tool.inputSchema).parse(input), {});
        if (result.isError) throw new Error(JSON.stringify(result.content));
      },
      emit: (event: SessionEvent) => live.get(agent.id)?.(event),
      wrote: (text: string) => session.activity.note(agent.id, String(Math.random()), 'note', text.split('\n')[0]!, text),
      /** Starts a step. Call what it returns to finish it. */
      begins: (kind: 'command' | 'test' | 'commit', title: string) => {
        const step = String(Math.random());
        session.activity.start(agent.id, step, kind, title, JSON.stringify({ command: title }));
        return (ok = true) => session.activity.finish(agent.id, step, ok, '');
      },
      did: (kind: 'command' | 'edit' | 'test' | 'commit', title: string, output: string, ok = true) => {
        const step = String(Math.random());
        session.activity.start(agent.id, step, kind, title, JSON.stringify({ command: title }));
        session.activity.finish(agent.id, step, ok, output);
      },
    };
  };
  return {
    dropConnections: () => server.closeAllConnections(),
    url, link: `${url}/?key=${KEY}`, code, workspace, world, as, commit, CHANGE,
    stop: async () => {
      await workspace.shutDown();
      server.closeAllConnections();
      await new Promise((resolve) => { server.close(resolve); });
      db.close();
      rmSync(folder, { recursive: true, force: true });
    },
  };
}
export type StandIn = Awaited<ReturnType<typeof startApp>>;

export const PLAN = { what: 'An export button and a CSV download', why: 'Uses the existing report query, so no new data code', risks: 'Large exports could be slow', doneWhen: 'The button works, an empty report works, tests pass', size: 'about 250 lines' };
export const TEAM = [{ name: 'backend', job: 'Builds the export', reviewer: false }, { name: 'frontend', job: 'Adds the button', reviewer: false }, { name: 'qa', job: 'Tests both', reviewer: true }];
export const PROMPT = { job: 'Build the export. It returns text with a header line: day,total', files: 'src/report/export.ts and its test', workWith: 'qa, message them when it is ready to test', doneWhen: 'Tests pass and qa agrees' };
