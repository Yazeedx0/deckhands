import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { ClaudeLogin } from '../src/claude-login.ts';
import { Keychain } from '../src/secrets.ts';

// Stand-ins for macOS's `security` and for Claude Code on the Mac, so tests never touch a real login.
let dir: string;
let login: ClaudeLogin;
const folder = '/Users/yaz/.claude-work';
const service = `Claude Code-credentials-${createHash('sha256').update(folder).digest('hex').slice(0, 8)}`;
const entry = (accessToken: string, minutes: number) => JSON.stringify({ mcpOAuth: { mail: 'other-secret' }, claudeAiOauth: { accessToken, refreshToken: 'never-leaves', expiresAt: Date.now() + minutes * 60_000 } });
const save = (text: string) => writeFileSync(join(dir, 'login'), text);
const command = (name: string, script: string) => { writeFileSync(join(dir, name), `#!/bin/bash\n${script}\n`); chmodSync(join(dir, name), 0o755); };
/** What Claude Code leaves behind after it was used. */
const claudeRenews = (text: string) => { writeFileSync(join(dir, 'renewed'), text); command('claude', `env > "${dir}/environment"; echo x >> "${dir}/runs"; sleep 0.1; cp "${dir}/renewed" "${dir}/login"`); };
const runs = () => (existsSync(join(dir, 'runs')) ? readFileSync(join(dir, 'runs'), 'utf8').trim().split('\n').length : 0);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'claude-login-'));
  command('security', `case "$*" in
  *"-s ${service} "*) [ -f "${dir}/login" ] && cat "${dir}/login" || exit 44;;
  *"-s agents-platform-claude "*) [ -f "${dir}/token" ] && cat "${dir}/token" || exit 44;;
  *) echo "asked for $*" >> "${dir}/others"; exit 44;;
esac`);
  claudeRenews(entry('second', 480));
  login = new ClaudeLogin({ folder, security: join(dir, 'security'), claude: join(dir, 'claude') });
});
afterEach(() => { expect(existsSync(join(dir, 'others'))).toBe(false); rmSync(dir, { recursive: true, force: true }); });

test('only the short-lived part of the login of exactly this folder is used', () => {
  save(entry('first', 60));
  expect(login.token()).toBe('first');
});

test('a folder without a login, or with something unreadable, has none', () => {
  expect(login.token()).toBeUndefined();
  for (const text of ['not json', '{}', '{"claudeAiOauth":{}}']) { save(text); expect(login.token()).toBeUndefined(); }
});

test('a login that is still good is left alone', async () => {
  save(entry('first', 60));
  await login.renewIfNeeded();
  expect([login.token(), runs()]).toEqual(['first', 0]);
});

test('a login that is about to end is renewed by Claude Code on this Mac, once for all agents', async () => {
  save(entry('first', 1));
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 'another-login'; process.env.ANTHROPIC_API_KEY = 'another-key';
  try { await Promise.all([login.renewIfNeeded(), login.renewIfNeeded(), login.renewIfNeeded()]); }
  finally { delete process.env.CLAUDE_CODE_OAUTH_TOKEN; delete process.env.ANTHROPIC_API_KEY; }
  expect([login.token(), runs()]).toEqual(['second', 1]);
  const environment = readFileSync(join(dir, 'environment'), 'utf8');
  expect(environment).toContain(`CLAUDE_CONFIG_DIR=${folder}\n`);
  expect(environment).not.toMatch(/another-/);
});

test('a login that can’t be renewed says what to do, without showing any of it', async () => {
  save(entry('first', -5));
  claudeRenews(entry('first', -5));
  const problem = await login.renewIfNeeded().then(() => 'none', (error: Error) => error.message);
  expect(problem).toMatch(/\.claude-work.*Open Claude Code/s);
  expect(problem).not.toMatch(/first|never-leaves/);
});

test('a login that was not renewed yet, but still works for a moment, stops nobody', async () => {
  save(entry('first', 2));
  claudeRenews(entry('first', 2));
  await login.renewIfNeeded();
  expect([login.token(), runs()]).toEqual(['first', 1]);
});

test('without a login in the folder, the token the owner saved is used', async () => {
  const keychain = new Keychain(join(dir, 'security'), login);
  writeFileSync(join(dir, 'token'), 'saved-token');
  await keychain.renewClaudeLogin();
  expect([keychain.claudeToken(), runs()]).toEqual(['saved-token', 0]);
  save(entry('first', 60));
  expect(keychain.claudeToken()).toBe('first');
});
