import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { BlockerStore } from '../src/blockers.ts';
import { openDatabase, type Database } from '../src/database.ts';
import { EventLog } from '../src/events.ts';

let dir: string;
let db: Database;
let blockers: BlockerStore;
const open = () => { db = openDatabase(join(dir, 'app.sqlite')); blockers = new BlockerStore(db, new EventLog(db)); };

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'blockers-')); open(); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const report = (blocked: string, by: string, reason = 'Need the export address') =>
  blockers.report({ task: 'task-1', blocked, by, reason });

test('shows who is blocked, by whom, why, and since when', () => {
  report('frontend', 'backend');
  expect(blockers.open('task-1')).toEqual([
    { task: 'task-1', blocked: 'frontend', by: 'backend', reason: 'Need the export address', since: expect.any(String) },
  ]);
});

test('open blockers are still there after a restart', () => {
  report('frontend', 'backend');
  db.close();
  open();
  expect(blockers.open('task-1')).toHaveLength(1);
});

test('a resolved blocker is no longer open', () => {
  report('frontend', 'backend');
  expect(blockers.resolve('task-1', 'frontend', 'backend')).toBe(true);
  expect(blockers.open('task-1')).toEqual([]);
});

test('reporting the same blocker again updates the reason and keeps the start time', () => {
  report('frontend', 'backend');
  const since = blockers.open('task-1')[0]?.since;
  report('frontend', 'backend', 'Still need it');
  expect(blockers.open('task-1')).toMatchObject([{ reason: 'Still need it', since }]);
});

test('an agent can not be blocked by itself', () => {
  expect(() => report('qa', 'qa')).toThrow(/itself/);
});

test('agents waiting on each other are found as a loop', () => {
  report('frontend', 'backend');
  report('backend', 'qa');
  report('qa', 'frontend');
  expect(blockers.loop('task-1')?.toSorted()).toEqual(['backend', 'frontend', 'qa']);
});

test('a chain that ends is not a loop', () => {
  report('frontend', 'backend');
  report('backend', 'owner');
  expect(blockers.loop('task-1')).toBeUndefined();
});

test('a loop does not include an agent that only waits on it', () => {
  report('frontend', 'backend');
  report('backend', 'qa');
  report('qa', 'backend');
  expect(blockers.loop('task-1')?.toSorted()).toEqual(['backend', 'qa']);
});
