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
const open = () => { db = openDatabase(join(dir, 'app.sqlite')); messages = new MessageStore(db, new EventLog(db)); };

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'messages-')); open(); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const hello = { id: 'm1', chat: 'task-1', from: 'owner', to: 'qa', text: 'How did you find that?' };

test('a new message is saved as waiting', () => {
  messages.save(hello);
  expect(messages.inChat('task-1')).toMatchObject([{ ...hello, state: 'waiting' }]);
});

test('handing a message to an agent does not mark it as read', () => {
  messages.save(hello);
  messages.markHandedOver('m1');
  expect(messages.inChat('task-1')[0]?.state).toBe('waiting');
});

test('a message is read once the agent confirms it', () => {
  messages.save(hello);
  messages.markHandedOver('m1');
  expect(messages.confirmRead('m1')).toBe(true);
  expect(messages.inChat('task-1')[0]?.state).toBe('read');
});

test('saving the same message ID twice keeps one message', () => {
  messages.save(hello);
  messages.save(hello);
  expect(messages.inChat('task-1')).toHaveLength(1);
});

test('reusing an ID for a different message is refused', () => {
  messages.save(hello);
  expect(() => messages.save({ ...hello, text: 'Something else' })).toThrow(/m1/);
});

test('messages to one agent are delivered in the order they were saved', () => {
  messages.save(hello);
  messages.save({ ...hello, id: 'm2', to: 'backend' });
  messages.save({ ...hello, id: 'm3', text: 'And another' });
  expect(messages.toDeliver('qa').map((m) => m.id)).toEqual(['m1', 'm3']);
});

test('a handed-over message is not delivered again while the app is running', () => {
  messages.save(hello);
  messages.markHandedOver('m1');
  expect(messages.toDeliver('qa')).toEqual([]);
});

test('after a restart, handed-over messages without confirmation need checking', () => {
  messages.save(hello);
  messages.save({ ...hello, id: 'm2' });
  messages.markHandedOver('m1');
  messages.markHandedOver('m2');
  messages.confirmRead('m1');
  db.close();
  open();
  expect(messages.unconfirmed('qa').map((m) => m.id)).toEqual(['m2']);
});

test('an unconfirmed message the agent never received is delivered again', () => {
  messages.save(hello);
  messages.markHandedOver('m1');
  messages.returnToQueue('m1');
  expect(messages.toDeliver('qa').map((m) => m.id)).toEqual(['m1']);
});

test('a read message can not go back to the queue', () => {
  messages.save(hello);
  messages.confirmRead('m1');
  messages.returnToQueue('m1');
  expect(messages.toDeliver('qa')).toEqual([]);
});

test('a deleted message is gone everywhere, also from the events, and its ID still can’t be used again', () => {
  messages.save(hello);
  messages.save({ ...hello, id: 'm2', text: 'Something else' });
  messages.confirmRead('m1');
  expect(messages.delete(['m1', 'unknown']).map((m) => m.text)).toEqual(['How did you find that?']);
  expect(messages.delete(['m1'])).toEqual([]);
  expect([messages.inChat('task-1'), messages.inbox('qa')].map((list) => list.map((m) => m.id))).toEqual([['m2'], ['m2']]);
  for (const table of ['messages', 'events']) expect(JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all())).not.toContain('How did you');
  expect(JSON.stringify(db.prepare('SELECT * FROM events').all())).toContain('Something else');
  expect(() => messages.save(hello)).toThrow('already used');
  // The agent has read something, even if nobody can see what.
  expect(messages.hasRead('qa')).toBe(true);
});

test('a message that is deleted in time never reaches the agent, and no longer counts as unread', () => {
  messages.save(hello);
  messages.save({ ...hello, id: 'm2', to: 'owner', from: 'qa' });
  messages.delete(['m1', 'm2']);
  expect([messages.toDeliver('qa'), messages.unconfirmed('qa'), messages.unread('owner')]).toEqual([[], [], {}]);
});

test('a deleted message that the agent is just getting stays gone, but is still waited for', () => {
  messages.save(hello);
  messages.markHandedOver('m1');
  messages.delete(['m1']);
  expect(messages.unconfirmed('qa')).toHaveLength(1);
  const before = db.prepare('SELECT count(*) AS n FROM events').get()!.n;
  expect(messages.confirmRead('m1')).toBe(true);
  expect(db.prepare('SELECT count(*) AS n FROM events').get()!.n).toBe(before);
  messages.save({ ...hello, id: 'm3' });
  messages.markHandedOver('m3');
  messages.delete(['m3']);
  messages.returnToQueue('m3');
  expect(messages.toDeliver('qa')).toEqual([]);
});
