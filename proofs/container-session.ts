// Throwaway proofs from section 8 of the design. Not product code.
//   1. Tools provided by this process work when Claude Code runs in a container.
//   2. A message sent mid-work is read after the current step, confirmed by ID.
//   3. A session resumes with its memory after the container restarts.
//   4. The owner's Claude login works in the container through the SDK, and brings
//      nothing else from their account, such as connected mail or files.
// Without a login only the connection half of proof 1 can run.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  createSdkMcpServer, query, tool,
  type Options, type SDKMessage, type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { ClaudeLogin } from '../server/src/claude-login.ts';
import { Keychain } from '../server/src/secrets.ts';
import { readSettings } from '../server/src/settings.ts';

const IMAGE = 'agents-platform/agent:2.1.358';
const CONTAINERS = ['agents-platform-proof-chat', 'agents-platform-proof-resume'] as const;
type Container = (typeof CONTAINERS)[number];
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();

// The same login as the app.
const { claudeFolder } = readSettings(join(process.env.AGENTS_PLATFORM_FOLDER ?? join(homedir(), 'Library/Application Support/Agents Platform'), 'settings.json'));
const keychain = new Keychain('security', claudeFolder ? new ClaudeLogin({ folder: claudeFolder }) : undefined);
await keychain.renewClaudeLogin();
const token = keychain.claudeToken();

class Inbox implements AsyncIterable<SDKUserMessage> {
  #items: SDKUserMessage[] = []; #wake?: () => void; #closed = false;
  push(text: string) {
    const uuid = randomUUID();
    this.#items.push({ type: 'user', uuid, parent_tool_use_id: null, message: { role: 'user', content: text } });
    this.#wake?.();
    return uuid;
  }
  close() { this.#closed = true; this.#wake?.(); }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      while (this.#items.length) yield this.#items.shift()!;
      if (this.#closed) return;
      await new Promise<void>((r) => { this.#wake = r; });
    }
  }
}

const sent: string[] = [];
const options = (container: Container, extra: Partial<Options> = {}): Options => ({
  cwd: '/workspace/repo',
  pathToClaudeCodeExecutable: 'claude',
  permissionMode: 'bypassPermissions',
  allowDangerouslySkipPermissions: true,
  settingSources: ['project'],
  disallowedTools: ['Agent', 'Task', 'SendMessage'],
  extraArgs: { 'replay-user-messages': null },
  mcpServers: {
    team: createSdkMcpServer({ name: 'team', version: '0.0.0', tools: [
      tool('send_message', 'Send a chat message to another agent or the owner.',
        { to: z.string(), text: z.string() },
        async ({ to, text }) => {
          sent.push(`${to}: ${text}`);
          return { content: [{ type: 'text', text: 'sent' }] };
        }),
    ] }),
  },
  spawnClaudeCodeProcess: ({ args, cwd, env, signal }) => {
    // "-e NAME" with no value keeps the token out of the process list.
    const names = ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_AGENT_SDK_VERSION'];
    const pass = ['ENABLE_CLAUDEAI_MCP_SERVERS', ...names.filter((n) => n === 'CLAUDE_CODE_OAUTH_TOKEN' ? token : env[n])];
    return spawn('docker',
      ['exec', '-i', '-w', cwd ?? '/workspace', ...pass.flatMap((n) => ['-e', n]), container, 'claude', ...args],
      { stdio: ['pipe', 'pipe', 'inherit'], signal,
        env: { ...process.env, ...env, CLAUDE_CODE_OAUTH_TOKEN: token, ENABLE_CLAUDEAI_MCP_SERVERS: 'false' } });
  },
  ...extra,
});

const results: [string, boolean, string][] = [];
const record = (name: string, ok: boolean, detail = '') => {
  results.push([name, ok, detail]);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

async function connectionOnly(container: Container) {
  const inbox = new Inbox();
  const q = query({ prompt: inbox, options: options(container) });
  // Our tools connect about a second after Claude Code starts, so wait for them.
  const giveUp = Date.now() + 15_000;
  let team;
  do {
    team = (await q.mcpServerStatus()).find((s) => s.name === 'team');
    if (team?.status === 'connected') break;
    await new Promise((r) => setTimeout(r, 250));
  } while (Date.now() < giveUp);
  record('1a. our tools connect from inside the container', team?.status === 'connected', JSON.stringify(team?.status));
  inbox.close(); q.close();
}

async function messagesMidWork(container: Container) {
  const inbox = new Inbox();
  const q = query({ prompt: inbox, options: options(container) });
  inbox.push('Use Bash to run "sleep 4", then use Bash to run "sleep 1", then call send_message to "owner" with the text "first job done".');
  let servers = ''; let late: string | undefined; let lateRead = -1; let firstResult = -1; let n = 0; let error = '';
  for await (const m of q as AsyncIterable<SDKMessage>) {
    n++;
    if (m.type === 'system' && m.subtype === 'init') servers = m.mcp_servers.map((s) => s.name).join(', ');
    if (m.type === 'assistant' && !late && m.message.content.some((c) => c.type === 'tool_use' && c.name === 'Bash')) {
      late = inbox.push('Also call send_message to "owner" with the text "saw your message".');
    }
    if (m.type === 'user' && late && m.uuid === late && lateRead < 0) lateRead = n;
    if (m.type === 'result') {
      if (firstResult < 0) firstResult = n;
      if (m.is_error) { error = m.subtype; break; }
      if (sent.some((s) => s.includes('saw your message'))) break;
    }
  }
  record('4. login works in the container', !error && sent.length > 0, error);
  record('4b. nothing else from the account is connected', servers === 'team', servers);
  record('1b. an agent called our tool', sent.some((s) => s.includes('first job done')), sent.join(' | '));
  record('2a. mid-work message confirmed by its ID', lateRead > 0);
  record('2b. it was read before the turn ended', lateRead > 0 && lateRead < firstResult, `event ${lateRead}, turn ended at ${firstResult}`);
  inbox.close(); q.close();
}

async function resumeAfterRestart(container: Container) {
  const secret = `blue-${Math.floor(Math.random() * 1e6)}`;
  const ask = async (text: string, extra: Partial<Options> = {}) => {
    const inbox = new Inbox();
    const q = query({ prompt: inbox, options: options(container, extra) });
    inbox.push(text);
    try {
      for await (const m of q as AsyncIterable<SDKMessage>) {
        if (m.type === 'result') return { session: m.session_id, text: m.subtype === 'success' ? m.result : m.subtype };
      }
      return { session: '', text: 'session ended without a result' };
    } finally { inbox.close(); q.close(); }
  };
  const first = await ask(`Remember this word: ${secret}. Reply with only "ok".`);
  docker('restart', '-t', '1', container);
  const second = await ask('What word did I ask you to remember? Reply with only that word.', { resume: first.session });
  record('3. memory survives a container restart', second.text.includes(secret), second.text.slice(0, 80));
}

const deadline = setTimeout(() => { console.error('Timed out after 2 minutes'); cleanup(); process.exit(1); }, 120_000);
function cleanup() {
  for (const c of CONTAINERS) try { docker('rm', '-f', '-v', c); } catch { /* already gone */ }
}
cleanup();
for (const c of CONTAINERS) docker('run', '-d', '--name', c, '--memory', '2g', IMAGE);
try {
  const [chat, resume] = CONTAINERS;
  await Promise.all([
    connectionOnly(chat),
    ...(token ? [messagesMidWork(chat), resumeAfterRestart(resume)] : []),
  ]);
  if (!token) console.log('SKIP  1b, 2, 3, 4: no Claude login yet');
} finally { clearTimeout(deadline); cleanup(); }
process.exit(results.every(([, ok]) => ok) ? 0 : 1);
