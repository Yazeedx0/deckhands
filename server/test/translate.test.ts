import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { ActivityLog } from '../src/activity.ts';
import { openDatabase, type Database } from '../src/database.ts';
import { EventLog } from '../src/events.ts';
import type { SessionEvent } from '../src/runner.ts';
import { Translator } from '../src/translate.ts';

let dir: string;
let db: Database;
let activity: ActivityLog;
let events: EventLog;
let translator: Translator;
let emitted: SessionEvent[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'translate-'));
  db = openDatabase(join(dir, 'app.sqlite'));
  events = new EventLog(db);
  activity = new ActivityLog(db, events, ['s3cret-value']);
  emitted = [];
  translator = new Translator({
    agent: 'task-1/qa', workingCopy: '/workspace/agents/task-1/qa', activity,
    emit: (event) => emitted.push(event),
    messageIdOf: (uuid) => (uuid === 'uuid-1' ? 'm1' : undefined),
  });
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

// Only the fields the translator reads. The shapes come from the SDK's types.
const say = (message: object) => translator.take(message as SDKMessage);
const uses = (name: string, input: object, id = 't1') =>
  say({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id, name, input }] } });
const returns = (content: unknown, is_error = false, id = 't1') =>
  say({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] } });
const only = () => activity.of('task-1/qa')[0];

test('the session ID is reported when Claude Code starts', () => {
  say({ type: 'system', subtype: 'init', session_id: 's-1' });
  expect(emitted).toEqual([{ type: 'started', sessionId: 's-1' }]);
});

test('a message counts as read when Claude Code repeats its ID', () => {
  say({ type: 'user', isReplay: true, uuid: 'uuid-1', message: { role: 'user', content: 'hi' } });
  expect(emitted).toEqual([{ type: 'read', messageId: 'm1' }]);
});

test.each([
  ['Bash', { command: 'ls -la' }, 'command', 'ls -la'],
  ['Bash', { command: 'pnpm test --run' }, 'test', 'pnpm test --run'],
  ['Bash', { command: 'git commit -m "Add export"' }, 'commit', 'git commit -m "Add export"'],
  ['Read', { file_path: '/workspace/agents/task-1/qa/src/export.ts' }, 'read', 'src/export.ts'],
  ['Edit', { file_path: '/workspace/agents/task-1/qa/src/export.ts' }, 'edit', 'src/export.ts'],
  ['Write', { file_path: '/etc/hosts' }, 'edit', '/etc/hosts'],
  ['Grep', { pattern: 'exportCsv' }, 'read', 'exportCsv'],
  ['WebFetch', { url: 'https://example.com' }, 'web', 'https://example.com'],
])('%s %j is shown as %s', (tool, input, kind, title) => {
  uses(tool, input);
  expect(only()).toMatchObject({ kind, title, state: 'running' });
});

test('a finished step keeps its output', () => {
  uses('Bash', { command: 'ls' });
  returns([{ type: 'text', text: 'export.ts' }]);
  expect(only()).toMatchObject({ state: 'ok', output: 'export.ts' });
});

test('a failed step is shown as failed', () => {
  uses('Bash', { command: 'pnpm test' });
  returns('Exit code 1\n1 failed', true);
  expect(only()).toMatchObject({ state: 'failed', output: 'Exit code 1\n1 failed' });
});

test('a step that was cut off by closing the app is not shown as running forever', () => {
  uses('Bash', { command: 'sleep 100' });
  const before = events.last();
  activity.markCutOff();
  expect(only()).toMatchObject({ state: 'cut-off' });
  expect(events.after(before)).toMatchObject([{ kind: 'activity', data: { state: 'cut-off' } }]);
});

test('chat tools are not listed as activity, because they are already in the chat', () => {
  uses('mcp__team__send_message', { to: 'owner', text: 'hi' });
  returns('sent');
  expect(activity.of('task-1/qa')).toEqual([]);
});

test('secrets are removed from what is saved', () => {
  uses('Bash', { command: 'curl -H s3cret-value' });
  returns('token: s3cret-value');
  expect(JSON.stringify(only())).not.toContain('s3cret-value');
});

test('very long output is cut, and says so', () => {
  uses('Bash', { command: 'cat big' });
  returns('x'.repeat(100_000));
  expect(only()!.output!.length).toBeLessThan(21_000);
  expect(only()!.output).toMatch(/80,?000 more characters/);
});

test('the end of a turn carries the agent’s final words', () => {
  say({ type: 'result', subtype: 'success', is_error: false, result: 'All done.' });
  expect(emitted).toEqual([{ type: 'turn-ended', text: 'All done.' }]);
});

test('a login problem is never shown as the agent’s reply, and is tried once more with a renewed login', () => {
  say({ type: 'assistant', parent_tool_use_id: null, error: 'authentication_failed', message: { content: [{ type: 'text', text: 'Please run /login' }] } });
  say({ type: 'result', subtype: 'success', is_error: true, result: 'Please run /login' });
  expect(emitted).toEqual([{ type: 'problem', reason: expect.stringMatching(/Claude login/), canRetry: true }]);
});

test('a temporary problem can be tried again', () => {
  say({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Connection lost'] });
  expect(emitted).toEqual([{ type: 'problem', reason: 'Connection lost', canRetry: true }]);
});

test('reaching the usage limit is reported once, with its end time', () => {
  say({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', resetsAt: 5 } });
  say({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1_800_000_000 } });
  say({ type: 'assistant', parent_tool_use_id: null, error: 'rate_limit', message: { content: [] } });
  say({ type: 'result', subtype: 'success', is_error: true, result: 'Limit reached' });
  expect(emitted).toEqual([{ type: 'usage-limit', resetsAt: 1_800_000_000 }]);
});

test('token use is the running total Claude Code reports, over all models', () => {
  const usage = (inputTokens: number, outputTokens: number) => ({ inputTokens, outputTokens, cacheReadInputTokens: 100, cacheCreationInputTokens: 10, costUSD: 0.25 });
  say({ type: 'result', subtype: 'success', is_error: false, result: 'ok', modelUsage: { big: usage(5, 7), small: usage(1, 2) } });
  expect(emitted).toEqual([{ type: 'used', read: 226, written: 9, cost: 0.5 }, { type: 'turn-ended', text: 'ok' }]);
});

test('what an agent says while it works is kept in its activity, but not the words of a command or a problem', () => {
  const says = (text: string, more: object = {}, model = 'claude-opus-5-6') => say({ type: 'assistant', uuid: `u-${text}`, parent_tool_use_id: null, message: { id: 'msg', model, content: [{ type: 'text', text }] }, ...more });
  says('I will look at the export first.\nThen test it.');
  says('Context Usage', {}, '<synthetic>');
  says('Please run /login', { error: 'authentication_failed' });
  expect(activity.of('task-1/qa')).toMatchObject([{ kind: 'note', title: 'I will look at the export first.', input: 'I will look at the export first.\nThen test it.', state: 'ok' }]);
});

test('the model that really answers is reported once', () => {
  const answer = (model: string) => say({ type: 'assistant', uuid: 'u', parent_tool_use_id: null, message: { model, content: [] } });
  answer('claude-opus-5-6'); answer('claude-opus-5-6'); answer('<synthetic>'); answer('claude-haiku-5-5');
  expect(emitted).toEqual([{ type: 'model', model: 'claude-opus-5-6' }, { type: 'model', model: 'claude-haiku-5-5' }]);
});

test('compacting shows up in the activity with its effect', () => {
  say({ type: 'system', subtype: 'compact_boundary', uuid: 'c1', compact_metadata: { trigger: 'auto', pre_tokens: 158_870, post_tokens: 3_208 } });
  expect(activity.of('task-1/qa')).toMatchObject([{ kind: 'context', title: 'Compacted by itself: 159k tokens became 3k', state: 'ok' }]);
});

test('plan limits are reported with every answer that has them', () => {
  say({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.44, resetsAt: 10 } } } });
  expect(emitted).toEqual([{ type: 'limits', windows: [{ name: 'five_hour', used: 0.44, resetsAt: 10 }] }]);
});

test('a session that was cleared inside Claude Code continues under its new ID', () => {
  say({ type: 'system', subtype: 'init', session_id: 's-1' });
  say({ type: 'system', subtype: 'init', session_id: 's-2' });
  expect(emitted).toEqual([{ type: 'started', sessionId: 's-1' }, { type: 'started', sessionId: 's-2' }]);
});

test('the owner hears what /compact did, because Claude Code answers it with nothing', () => {
  say({ type: 'system', subtype: 'compact_boundary', uuid: 'c1', compact_metadata: { trigger: 'manual', pre_tokens: 20_000, post_tokens: 900 } });
  say({ type: 'result', subtype: 'success', is_error: false, result: '' });
  say({ type: 'result', subtype: 'success', is_error: false, result: '' });
  expect(emitted).toEqual([{ type: 'turn-ended', text: 'Compacted: 20k tokens became 900' }, { type: 'turn-ended', text: '' }]);
});

test('connected tools are reported when they change, without the app’s own', () => {
  const init = (status: string) => say({ type: 'system', subtype: 'init', session_id: 's-1', mcp_servers: [{ name: 'team', status: 'connected' }, { name: 'figma', status }] });
  init('pending'); init('connected'); init('connected');
  expect(emitted.filter((e) => e.type === 'tools')).toEqual([{ type: 'tools', servers: [{ name: 'figma', status: 'pending' }] }, { type: 'tools', servers: [{ name: 'figma', status: 'connected' }] }]);
});
