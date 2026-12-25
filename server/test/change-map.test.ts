import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { filePatch, mapAsMermaid, readChange, readingOrder, type Change } from '../src/change-map.ts';

let dir: string;
let base: string;
let head: string;
let change: Change;
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd: dir, encoding: 'utf8' }).trim();
const write = (files: Record<string, string>) => {
  for (const [file, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), text); }
};
const save = (message: string) => { git('add', '-A'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };
const file = (path: string) => change.files.find((f) => f.path === path);
const links = () => change.links.map((l) => `${l.from} -> ${l.to}`);

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'change-'));
  git('init', '-q', '-b', 'main');
  write({
    'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }',
    'package.json': '{ "name": "x", "scripts": { "test": "a" }, "dependencies": { "a": "1" } }\n',
    'src/query.ts': 'export const query = 1;\n',
    'src/page.ts': "import { query } from './query';\nimport { auth } from '@/auth/login';\n",
    'src/routes.ts': "import './page';\n",
    'src/unrelated.ts': 'export {};\n',
    'src/auth/login.ts': 'export const auth = 1;\n',
    'src/old.ts': 'export const old = 1;\nexport const more = 2;\nexport const most = 3;\n',
    'py/app/models.py': 'class A: pass\n',
    'py/app/views.py': 'from app.models import A\nfrom . import models\n',
    'pnpm-lock.yaml': 'a: 1\n',
  });
  base = save('base');
  write({
    'src/export.ts': "import { query } from './query';\nexport const toCsv = () => query;\n",
    'src/page.ts': "import { query } from './query';\nimport { auth } from '@/auth/login';\nimport { toCsv } from './export';\nconst later = () => import('./auth/login.js');\n",
    'src/auth/login.ts': 'export const auth = 2;\n',
    'test/export.test.ts': "import { toCsv } from '../src/export';\n",
    'package.json': '{ "name": "x", "scripts": { "test": "a" }, "dependencies": { "a": "1", "csv": "2" } }\n',
    'db/migrations/002_exports.sql': 'ALTER TABLE a ADD b;\n',
    'py/app/models.py': 'class A: pass\nclass B: pass\n',
    'pnpm-lock.yaml': 'a: 1\ncsv: 2\n',
  });
  rmSync(join(dir, 'src/old.ts'));
  head = save('change');
  change = await readChange(dir, base, head);
}, 20_000);
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

test('every changed file is listed with what happened to it and how much', () => {
  expect(file('src/export.ts')).toMatchObject({ status: 'new', added: 2, removed: 0 });
  expect(file('src/page.ts')).toMatchObject({ status: 'changed', added: 2, removed: 0 });
  expect(file('src/old.ts')).toMatchObject({ status: 'deleted', added: 0, removed: 3 });
  expect(change.files).toHaveLength(9);
});

test('links follow the imports between changed files, including path aliases and late imports', () => {
  expect(links()).toEqual(expect.arrayContaining([
    'src/page.ts -> src/export.ts', 'src/page.ts -> src/auth/login.ts', 'test/export.test.ts -> src/export.ts',
  ]));
  expect(links().filter((l) => l === 'src/page.ts -> src/auth/login.ts')).toHaveLength(1);
});

test('unchanged files next to the change are shown as its surroundings, and others are not', () => {
  expect(change.surroundings).toEqual(['py/app/views.py', 'src/query.ts', 'src/routes.ts']);
  expect(links()).toEqual(expect.arrayContaining(['src/export.ts -> src/query.ts', 'src/routes.ts -> src/page.ts', 'py/app/views.py -> py/app/models.py']));
});

test('risk marks follow fixed rules', () => {
  expect(file('src/auth/login.ts')?.risks).toEqual(['login and permissions']);
  expect(file('db/migrations/002_exports.sql')?.risks).toEqual(['database']);
  expect(file('src/old.ts')?.risks).toEqual(['deletion']);
  expect(file('package.json')?.risks).toEqual(['dependencies']);
  expect(file('src/export.ts')?.risks).toEqual([]);
});

test('the reading order uses the suggestion, folds away tests and lock files, and never leaves a file out', () => {
  const order = readingOrder(change, [
    { file: 'src/export.ts', reason: 'new core logic' }, { file: 'src/made-up.ts', reason: 'does not exist' }, { file: 'src/page.ts', reason: 'uses it' },
  ]);
  expect(order.first).toEqual([{ file: 'src/export.ts', reason: 'new core logic' }, { file: 'src/page.ts', reason: 'uses it' }]);
  expect(order.skim).toEqual(['pnpm-lock.yaml', 'test/export.test.ts']);
  const all = [...order.first.map((f) => f.file), ...order.then, ...order.skim];
  expect(all.toSorted()).toEqual(change.files.map((f) => f.path).toSorted());
});

test('risky files come before other files that nobody pointed at', () => {
  const order = readingOrder(change, []);
  expect(order.then.indexOf('src/auth/login.ts')).toBeLessThan(order.then.indexOf('src/export.ts'));
});

test('one file’s patch can be read on its own', async () => {
  const patch = await filePatch(dir, base, head, 'src/auth/login.ts');
  expect(patch).toContain('-export const auth = 1;\n+export const auth = 2;');
  expect(patch).not.toContain('toCsv');
});

test('the map for GitHub names files safely', () => {
  const mermaid = mapAsMermaid({
    files: [{ path: 'src/a"]-->x.ts', status: 'new', added: 1, removed: 0, group: 'code', risks: [] }],
    links: [], surroundings: [],
  });
  expect(mermaid).toMatch(/^```mermaid\ngraph LR\n/);
  expect(mermaid).not.toContain('"]-->x');
});
