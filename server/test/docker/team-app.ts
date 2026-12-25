// The whole app as the owner starts it, with real containers, real Git, and the real Claude Code.
// Only Claude's answers, GitHub, and the Keychain are stand-ins.
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect } from 'vitest';
import { Containers } from '../../src/containers.ts';
import type { Message } from '../../src/messages.ts';
import type { Workspace } from '../../src/workspace.ts';
import { startPretendModel, type Conversation, type Next } from './pretend-model.ts';

type State = ReturnType<Workspace['state']>;

/** A small team that does its work the way the real one is told to. */
function next({ system, heard, used }: Conversation): Next {
  const did = (tool: string) => used.filter((u) => u.tool === `mcp__team__${tool}` || u.tool === tool).length;
  const team = (tool: string, input: Record<string, unknown>): Next => ({ tool: `mcp__team__${tool}`, input });
  const prompt = { job: 'Write greeting.txt', files: 'greeting.txt', workWith: 'main', doneWhen: 'It says hello' };
  if (system.includes('You are \\"main\\"')) {
    const chat = /in chat (add-a-greeting-\w+)/.exec(heard)?.[1];
    if (!chat) return 'Hello, I am main.';
    const mine = `/workspace/agents/${chat}/main`;
    if (!did('propose_plan_and_team')) return team('propose_plan_and_team', {
      task: chat, plan: { what: 'A greeting', why: 'Asked for', risks: 'None', doneWhen: 'It says hello', size: '1 line' },
      team: [{ name: 'backend', job: 'Writes it', reviewer: false }, { name: 'qa', job: 'Tests it', reviewer: true }],
    });
    if (heard.includes('Write a prompt for each') && did('write_agent_prompt') < 2) return team('write_agent_prompt', { task: chat, name: did('write_agent_prompt') ? 'qa' : 'backend', prompt });
    if (heard.includes('The greeting is committed') && !did('Bash')) return { tool: 'Bash', input: { command: `cd ${mine} && git merge -q work/${chat}/backend && echo "combined $(git rev-parse HEAD)"`, description: 'Combine' } };
    const commit = /combined ([0-9a-f]{40})/.exec(heard)?.[1];
    if (commit && !did('send_message')) return team('send_message', { chat, to: 'qa', text: `Please review ${commit}` });
    if (heard.includes('qa agrees with') && !did('submit_for_pr')) return team('submit_for_pr', { task: chat, title: 'Add a greeting', summary: 'Adds greeting.txt', readFirst: [{ file: 'greeting.txt', reason: 'All of it' }] });
    return 'Waiting for the others.';
  }
  if (system.includes('You are \\"backend\\"')) {
    if (!did('Bash')) return { tool: 'Bash', input: { command: 'echo hello > greeting.txt; git add -A; git commit -qm "Add a greeting"; sleep 20', description: 'Write it' } };
    return did('send_message') ? 'Done.' : team('send_message', { to: 'main', text: 'The greeting is committed' });
  }
  const commit = /Please review ([0-9a-f]{40})/.exec(heard)?.[1];
  return commit && !did('record_review') ? team('record_review', { commit, agreed: true, notes: 'It says hello' }) : 'Ready.';
}

/** onGitHub: without it, the project is a new folder without any commits. */
export function useTeamApp({ onGitHub }: { onGitHub: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), 'whole-app-'));
  const github = join(dir, 'github.git');
  const code = join(dir, 'shop');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Owner', '-c', 'user.email=owner@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  let model: Awaited<ReturnType<typeof startPretendModel>>;
  let port: number;
  let app: ChildProcess | undefined;
  let said = '';
  let project = '';
  let task = '';

  const api = async <T>(path: string, body?: unknown): Promise<T> => {
    const key = readFileSync(join(dir, 'app/key'), 'utf8');
    const response = await fetch(`http://127.0.0.1:${port}/api/${path}`, {
      headers: { cookie: `agents_platform=${key}`, 'content-type': 'application/json' }, ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }),
    });
    const answer = await response.json() as T & { error?: string };
    if (!response.ok) throw new Error(`${path}: ${answer.error}`);
    return answer;
  };
  const state = () => api<State>('state');
  const until = (what: () => Promise<unknown>, seconds = 60) => expect.poll(async () => { try { return await what(); } catch { return undefined; } }, { timeout: seconds * 1_000, interval: 300 });
  const agents = async () => Object.fromEntries((await state()).agents.map((a) => [a.name, a.state]));
  const chat = () => api<Message[]>(`chats/${task}/messages`);

  const start = async () => {
    said = '';
    app = spawn(process.execPath, [fileURLToPath(new URL('../../../bin/agents.js', import.meta.url))], {
      cwd: code, env: { ...process.env, AGENTS_PLATFORM_FOLDER: join(dir, 'app'), PATH: `${join(dir, 'bin')}:${process.env.PATH}`, GIT_SSH_COMMAND: join(dir, 'bin/ssh-to-github') },
    });
    for (const out of [app.stdout!, app.stderr!]) out.on('data', (chunk) => { said += chunk; });
    await expect.poll(() => said, { timeout: 15_000 }).toContain('is open in your browser');
    await until(async () => (await state()).problem ?? 'none').toBe('none');
  };
  const end = (signal: NodeJS.Signals) => new Promise<number | null>((resolve) => { app!.on('exit', resolve); app!.kill(signal); });

  beforeAll(async () => {
    model = await startPretendModel(next);
    port = await new Promise((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port: free } = s.address() as AddressInfo; s.close(() => resolve(free)); }); });
    for (const folder of ['bin', 'app', 'shop']) mkdirSync(join(dir, folder));
    const command = (name: string, script: string) => { writeFileSync(join(dir, 'bin', name), `#!/bin/bash\n${script}\n`); chmodSync(join(dir, 'bin', name), 0o755); };
    const docker = execFileSync('which', ['docker'], { encoding: 'utf8' }).trim();
    const model_ = Object.entries(model.environment).map(([name, value]) => `-e ${name}=${value}`).join(' ');
    command('docker', `if [ "$1" = exec ]; then shift; exec ${docker} exec ${model_} "$@"; else exec ${docker} "$@"; fi`);
    command('security', 'exit 44');
    command('open', 'exit 0');
    command('ssh-to-github', `for last; do :; done; exec \${last%% *} ${github}`);
    command('gh', `echo "$*" >> ${join(dir, 'gh.log')}
  case "$*" in
    "pr create"*) cat > ${join(dir, 'pr-body')}; echo https://github.com/yaz/shop/pull/1;;
    "pr view"*) echo "{\\"state\\":\\"OPEN\\",\\"headRefOid\\":\\"$(git -C ${github} for-each-ref --format='%(objectname)' refs/heads/agents)\\",\\"mergeable\\":\\"MERGEABLE\\",\\"statusCheckRollup\\":[]}";;
    "api user"*) echo yaz;;
    *) echo '[]';;
  esac`);
    writeFileSync(join(dir, 'app/settings.json'), JSON.stringify({ port, containerMemory: '3g' }));
    git(code, 'init', '-q', '-b', 'main');
    writeFileSync(join(code, 'readme.md'), 'A shop\n');
    if (onGitHub) { git(code, 'add', '-A'); git(code, 'commit', '-qm', 'first'); }
    if (onGitHub) {
      git(dir, 'clone', '-q', '--bare', code, github);
      git(code, 'remote', 'add', 'origin', 'git@github.com:yaz/shop.git');
    }
  }, 30_000);
  afterAll(async () => {
    if (app && app.exitCode === null && app.signalCode === null) await end('SIGKILL');
    model.stop();
    if (project) await new Containers({ memory: '1g' }).remove(project);
    rmSync(dir, { recursive: true, force: true });
  }, 30_000);

  /** From a request to the plan, the prompts, and a team that works. */
  const begin = async () => {
    await start();
    project = (await state()).projects[0]!.id;
    await until(async () => (await state()).projects[0]!.state).toBe('ready');
    await api(`projects/${project}/commands`, { setup: [], checks: ['grep -q hello greeting.txt'] });
    task = (await api<{ id: string }>(`projects/${project}/tasks`, { request: 'Add a greeting' })).id;
    await until(async () => (await state()).tasks[0]!.state).toBe('plan-ready');
    const { proposedTeam, planVersion } = (await state()).tasks[0]!;
    await api(`tasks/${task}/approve`, { team: proposedTeam, maxAgents: 2, version: planVersion });
    await until(async () => (await state()).tasks[0]!.toStart).toEqual(['backend', 'qa']);
    await api(`tasks/${task}/start`, {});
  };
  return { dir, github, code, git, api, state, until, agents, chat, start, end, begin, get project() { return project; }, get task() { return task; } };
}
