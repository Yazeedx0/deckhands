import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { AttentionList } from '../src/attention.ts';
import { openDatabase, type Database } from '../src/database.ts';
import { EventLog, type AppEvent } from '../src/events.ts';

let dir: string;
let db: Database;
let attention: AttentionList;
let heard: AppEvent[];
const open = () => {
  db = openDatabase(join(dir, 'app.sqlite'));
  const events = new EventLog(db);
  heard = [];
  events.listen((event) => heard.push(event));
  attention = new AttentionList(db, events);
};

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'attention-')); open(); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

test('something that needs the owner stays listed until it is dealt with, also after a restart', () => {
  attention.raise('checks-failing', 'csv', { tries: 3 });
  db.close();
  open();
  expect(attention.open()).toMatchObject([{ kind: 'checks-failing', about: 'csv', details: { tries: 3 } }]);
  attention.clear('checks-failing', 'csv');
  expect(attention.open()).toEqual([]);
});

test('raising the same thing again updates it instead of listing it twice', () => {
  attention.raise('checks-failing', 'csv', { tries: 3 });
  attention.raise('checks-failing', 'csv', { tries: 4 });
  expect(attention.open()).toMatchObject([{ details: { tries: 4 } }]);
});

test('clearing something that is not listed announces nothing', () => {
  attention.clear('checks-failing', 'csv');
  expect(heard).toEqual([]);
});
