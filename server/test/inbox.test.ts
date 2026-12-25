import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openDatabase, type Database } from '../src/database.ts';
import { EventLog } from '../src/events.ts';
import { MessageStore } from '../src/messages.ts';

let dir: string;
let db: Database;
let messages: MessageStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'inbox-'));
  db = openDatabase(join(dir, 'app.sqlite'));
  messages = new MessageStore(db, new EventLog(db));
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const send = (id: string, to: string, chat = 'task-1') => messages.save({ id, chat, from: 'backend', to, text: `text ${id}` });

test('an inbox holds only what was sent to that person, newest first, from every chat', () => {
  send('m1', 'owner', 'task-1');
  send('m2', 'qa', 'task-1');
  send('m3', 'owner', 'task-2');
  expect(messages.inbox('owner').map((m) => m.id)).toEqual(['m3', 'm1']);
});

test('unread counts are per chat', () => {
  send('m1', 'owner', 'task-1');
  send('m2', 'owner', 'task-1');
  send('m3', 'owner', 'task-2');
  send('m4', 'qa', 'task-2');
  expect(messages.unread('owner')).toEqual({ 'task-1': 2, 'task-2': 1 });
});

test('only the messages that were seen are read, also when an older one was not', () => {
  send('m1', 'owner');
  send('m2', 'owner');
  messages.markRead('owner', ['m2']);
  expect(messages.inbox('owner').map((m) => [m.id, m.state])).toEqual([['m2', 'read'], ['m1', 'waiting']]);
});

test('nobody can mark someone else’s messages as read', () => {
  send('m1', 'qa');
  messages.markRead('owner', ['m1']);
  expect(messages.inbox('qa')[0]?.state).toBe('waiting');
});

test('every message that becomes read is announced once', () => {
  send('m1', 'owner');
  const events = new EventLog(db);
  const before = events.last();
  messages.markRead('owner', ['m1', 'm1', 'unknown']);
  messages.markRead('owner', ['m1']);
  expect(events.after(before)).toMatchObject([{ kind: 'message', data: { id: 'm1', state: 'read' } }]);
});
