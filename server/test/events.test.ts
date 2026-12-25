import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openDatabase, transaction, type Database } from '../src/database.ts';
import { EventLog, type AppEvent } from '../src/events.ts';

let dir: string;
let db: Database;
let events: EventLog;
const open = () => { db = openDatabase(join(dir, 'app.sqlite')); events = new EventLog(db); };

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'events-')); open(); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

test('a reconnecting screen gets exactly what it missed, in order', () => {
  events.publish('message', { id: 'm1' });
  const seen = events.publish('message', { id: 'm2' });
  events.publish('message', { id: 'm3' });
  events.publish('blocker', { blocked: 'qa' });
  expect(events.after(seen.seq).map((e) => [e.kind, e.data])).toEqual([
    ['message', { id: 'm3' }],
    ['blocker', { blocked: 'qa' }],
  ]);
});

test('numbers keep going up after a restart', () => {
  const before = events.publish('message', {});
  db.close();
  open();
  expect(events.publish('message', {}).seq).toBeGreaterThan(before.seq);
});

test('listeners hear new events live, until they leave', () => {
  const heard: AppEvent[] = [];
  const leave = events.listen((event) => heard.push(event));
  events.publish('message', { id: 'm1' });
  leave();
  events.publish('message', { id: 'm2' });
  expect(heard.map((e) => e.data)).toEqual([{ id: 'm1' }]);
});

test('one broken listener does not stop the others or the sender', () => {
  const heard: AppEvent[] = [];
  events.listen(() => { throw new Error('closed socket'); });
  events.listen((event) => heard.push(event));
  events.publish('message', { id: 'm1' });
  expect(heard).toHaveLength(1);
});

test('events from work that was rolled back are never announced', () => {
  const heard: AppEvent[] = [];
  events.listen((event) => heard.push(event));
  expect(() => transaction(db, () => {
    events.publish('message', { id: 'm1' });
    throw new Error('stop');
  })).toThrow('stop');
  expect(heard).toEqual([]);
  expect(events.after(0)).toEqual([]);
});

test('work inside other work is saved or undone together with it', () => {
  expect(() => transaction(db, () => {
    transaction(db, () => events.publish('message', { id: 'm1' }));
    throw new Error('stop');
  })).toThrow('stop');
  expect(events.after(0)).toEqual([]);
});

test('events from work that was saved are announced once it is saved', () => {
  const heard: AppEvent[] = [];
  events.listen((event) => heard.push(event));
  transaction(db, () => {
    events.publish('message', { id: 'm1' });
    expect(heard).toEqual([]);
  });
  expect(heard).toHaveLength(1);
});
