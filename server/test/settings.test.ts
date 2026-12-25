import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { readSettings } from '../src/settings.ts';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'settings-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
const read = (settings: object) => { writeFileSync(join(dir, 'settings.json'), JSON.stringify(settings)); return readSettings(join(dir, 'settings.json')); };

test('without a file, the defaults count, and no Claude login is looked for', () => {
  expect(readSettings(join(dir, 'nothing.json'))).toMatchObject({ port: 4747, maxOpenAgents: 5 });
  expect(readSettings(join(dir, 'nothing.json')).claudeFolder).toBeUndefined();
});
test('the folder of a Claude login can be written the way the owner says it', () => {
  expect(read({ claudeFolder: '~/.claude-work' }).claudeFolder).toBe(join(homedir(), '.claude-work'));
  expect(read({ claudeFolder: '/Users/yaz/.claude-work/' }).claudeFolder).toBe('/Users/yaz/.claude-work');
  expect(() => read({ claudeFolder: 'claude-work' })).toThrow(/claudeFolder/);
});
