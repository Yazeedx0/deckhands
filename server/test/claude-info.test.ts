import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { AgentStore } from '../src/agents.ts';
import { ClaudeInfo, limitsFrom, type Model } from '../src/claude-info.ts';
import { migrations, openDatabase, type Database } from '../src/database.ts';
import { EventLog } from '../src/events.ts';
import { MessageStore } from '../src/messages.ts';

let dir: string; let db: Database; let events: EventLog; let info: ClaudeInfo;
const opus: Model = { value: 'opus', id: 'claude-opus-5-6', name: 'Opus 5.6', description: 'For complex work', efforts: ['low', 'high'] };
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'info-')); db = openDatabase(join(dir, 'app.sqlite')); events = new EventLog(db); info = new ClaudeInfo(db, events); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

test('what Claude Code offers is remembered after a restart, and the same answer is not announced again', () => {
  info.learn('t/qa', { type: 'offers', models: [opus], commands: [{ name: 'compact', hint: '', description: 'x' }] });
  const seen = events.last();
  info.learn('t/qa', { type: 'offers', models: [opus], commands: [{ name: 'compact', hint: '', description: 'x' }] });
  expect(events.last()).toBe(seen);
  const later = new ClaudeInfo(db, events);
  expect([later.models(), later.commandsOf(['t/qa']).map((c) => c.name)]).toEqual([[opus], ['compact']]);
});

test('an agent that never ran is offered what the others have', () => {
  info.learn('p/main', { type: 'offers', models: [opus], commands: [{ name: 'compact', hint: '', description: 'x' }] });
  expect(info.commandsOf(['t/new']).map((c) => c.name)).toEqual(['compact']);
});

test('the newest plan limits are kept, with the time they were measured', () => {
  expect(info.limits()).toBeUndefined();
  info.learn('t/qa', { type: 'limits', windows: [{ name: 'five_hour', used: 0.44, resetsAt: 1_800_000_000 }] });
  expect(info.limits()).toEqual({ windows: [{ name: 'five_hour', used: 0.44, resetsAt: 1_800_000_000 }], at: expect.stringMatching(/^20/) });
});

test('news about one limit keeps the others', () => {
  info.learn('t/qa', { type: 'limits', windows: [{ name: 'five_hour', used: 0.4, resetsAt: 10 }, { name: 'seven_day', used: 0.2, resetsAt: 20 }] });
  info.learn('t/qa', { type: 'limits', windows: [{ name: 'five_hour', used: 0.5, resetsAt: 10 }] });
  expect(info.limits()!.windows.map((w) => [w.name, w.used]).sort()).toEqual([['five_hour', 0.5], ['seven_day', 0.2]]);
});

test('limits are read from what Claude Code reports, and anything unexpected is left out', () => {
  expect(limitsFrom({ status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.44, resetsAt: 10 }, seven_day: { utilization: 0.4, resetsAt: 20 }, odd: 'x' } })).toEqual([{ name: 'five_hour', used: 0.44, resetsAt: 10 }, { name: 'seven_day', used: 0.4, resetsAt: 20 }]);
  expect(limitsFrom({ status: 'allowed_warning', rateLimitType: 'seven_day', utilization: 0.9, resetsAt: 5 })).toEqual([{ name: 'seven_day', used: 0.9, resetsAt: 5 }]);
  for (const nothing of [{ status: 'allowed' }, null, 'x']) expect(limitsFrom(nothing)).toEqual([]);
});

test('an app folder from before keeps everything when it is opened by this version', () => {
  const path = join(dir, 'old.sqlite');
  const old = new DatabaseSync(path);
  for (const step of migrations.slice(0, 9)) old.exec(step);
  old.exec(`PRAGMA user_version = 9;
    INSERT INTO agents (id, project, task, name, job, state, session_id, tokens_read, created_at) VALUES ('t/qa', 'p', 't', 'qa', 'Tests', 'idle', 's-1', 12, '2026-01-01');
    INSERT INTO messages (id, chat, sender, recipient, text, state, created_at) VALUES ('m1', 't', 'owner', 't/qa', 'hello', 'read', '2026-01-01');`);
  old.close();
  const now = openDatabase(path);
  expect(new AgentStore(now, new EventLog(now)).get('t/qa')).toMatchObject({ sessionId: 's-1', tokensRead: 12, model: null, effort: null, modelUsed: null, contextUsed: 0 });
  expect(new MessageStore(now, new EventLog(now)).inChat('t')).toMatchObject([{ text: 'hello', state: 'read', command: null }]);
  now.close();
});
