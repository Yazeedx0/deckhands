import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { suggestCommands } from '../src/suggest-commands.ts';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'suggest-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
const write = (files: Record<string, string>) => { for (const [f, t] of Object.entries(files)) writeFileSync(join(dir, f), t); };

test('a JavaScript project gets its own scripts, with its own package manager', async () => {
  write({ 'pnpm-lock.yaml': '', 'package.json': JSON.stringify({ scripts: { dev: 'x', test: 'vitest run', lint: 'x', typecheck: 'x', build: 'x' } }) });
  expect(await suggestCommands(dir)).toEqual({ setup: ['pnpm install --frozen-lockfile'], checks: ['pnpm run lint', 'pnpm run typecheck', 'pnpm run test'] });
});
test('the placeholder test script from npm init is not suggested', async () => {
  write({ 'package-lock.json': '', 'package.json': JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }) });
  expect(await suggestCommands(dir)).toEqual({ setup: ['npm ci'], checks: [] });
});
test('a Python project gets a virtual environment and pytest', async () => {
  write({ 'requirements.txt': 'pytest\n' });
  expect(await suggestCommands(dir)).toEqual({ setup: ['python3 -m venv .venv', '.venv/bin/pip install -r requirements.txt'], checks: ['.venv/bin/python -m pytest'] });
});
test('an unknown project gets nothing, instead of a wrong guess', async () => {
  expect(await suggestCommands(dir)).toEqual({ setup: [], checks: [] });
});
test('a broken package.json doesn’t keep the project from being opened', async () => {
  write({ 'package.json': '{ "scripts": ' });
  expect(await suggestCommands(dir)).toEqual({ setup: ['npm install'], checks: [] });
});
