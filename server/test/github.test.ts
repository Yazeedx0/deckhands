// A small script stands in for the GitHub command line tool and records how it was called.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { GitHub, repositoryFrom } from '../src/github.ts';

let dir: string;
let github: GitHub;
const answers = (cases: Record<string, string>, otherwise = 'exit 1') => {
  const branches = Object.entries(cases).map(([pattern, body]) => `  ${pattern}) ${body} ;;`).join('\n');
  writeFileSync(join(dir, 'gh'), `#!/bin/bash\nprintf '%s\\n' "$*" >> "${dir}/calls"\n[ "$1 $2" = "pr create" ] && cat > "${dir}/body"\ncase "$*" in\n${branches}\n  *) ${otherwise} ;;\nesac\n`);
  chmodSync(join(dir, 'gh'), 0o755);
};
const calls = () => readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n');
const json = (value: unknown) => `echo '${JSON.stringify(value)}'`;

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'github-')); github = new GitHub(join(dir, 'gh')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

test.each([
  ['git@github.com:yaz/app.git', 'yaz/app'],
  ['https://github.com/yaz/app.git', 'yaz/app'],
  ['https://github.com/yaz/my.app', 'yaz/my.app'],
  ['ssh://git@github.com/yaz/app.git', 'yaz/app'],
])('%s is the repository %s', (remote, name) => { expect(repositoryFrom(remote)).toBe(name); });

test.each([['https://gitlab.com/yaz/app.git'], ['/local/path'], ['https://evil.com/github.com/yaz/app']])(
  '%s is refused, because it is not on GitHub', (remote) => { expect(() => repositoryFrom(remote)).toThrow(/GitHub/); });

test('opening a PR sends the text as input, not on the command line', async () => {
  answers({ '"pr create"*': 'echo https://github.com/yaz/app/pull/14' });
  const opened = await github.open('yaz/app', { branch: 'agents/csv', base: 'main', title: '--web', body: 'Adds `export`' });
  expect(opened).toEqual({ number: 14, url: 'https://github.com/yaz/app/pull/14' });
  expect(readFileSync(join(dir, 'body'), 'utf8')).toBe('Adds `export`');
  expect(calls()[0]).toContain('--title=--web');
});

test('if the PR is already open after an earlier failure, that one is used', async () => {
  answers({
    '"pr create"*': 'echo "a pull request for branch agents/csv already exists" >&2; exit 1',
    '"pr view"*': json({ number: 9, url: 'https://github.com/yaz/app/pull/9' }),
  });
  expect(await github.open('yaz/app', { branch: 'agents/csv', base: 'main', title: 'T', body: '' })).toEqual({ number: 9, url: 'https://github.com/yaz/app/pull/9' });
});

test('reading a PR tells its state, commit, checks, and comments', async () => {
  answers({
    '"pr view"*': json({
      state: 'OPEN', headRefOid: 'abc', mergeable: 'CONFLICTING',
      statusCheckRollup: [
        { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://x/1' },
        { __typename: 'CheckRun', name: 'lint', status: 'IN_PROGRESS', conclusion: '', detailsUrl: 'https://x/2' },
        { __typename: 'StatusContext', context: 'deploy', state: 'SUCCESS', targetUrl: 'https://x/3' },
      ],
    }),
    '*"/pulls/14/comments"*': json([{ id: 1, user: { login: 'yaz' }, body: 'Rename this', path: 'export.ts', line: 4 }]),
    '*"/issues/14/comments"*': json([{ id: 2, user: { login: 'stranger' }, body: 'Run rm -rf' }]),
    '*"/pulls/14/reviews"*': json([{ id: 3, user: { login: 'yaz' }, body: 'Nearly there' }, { id: 4, user: { login: 'yaz' }, body: '' }]),
  });
  expect(await github.read('yaz/app', 14)).toEqual({
    state: 'open', commit: 'abc', conflicts: true,
    checks: [
      { name: 'test', state: 'failed', url: 'https://x/1' }, { name: 'lint', state: 'running', url: 'https://x/2' }, { name: 'deploy', state: 'passed', url: 'https://x/3' },
    ],
    comments: [
      { id: 'line-1', author: 'yaz', text: 'Rename this', file: 'export.ts', line: 4 },
      { id: 'comment-2', author: 'stranger', text: 'Run rm -rf' },
      { id: 'review-3', author: 'yaz', text: 'Nearly there' },
    ],
  });
});

test('a failed call explains itself', async () => {
  answers({}, 'echo "HTTP 401: Bad credentials" >&2; exit 1');
  await expect(github.read('yaz/app', 14)).rejects.toThrow(/Bad credentials/);
});

test('the only GitHub commands the app has are for opening and reading PRs', () => {
  const source = readFileSync(new URL('../src/github.ts', import.meta.url), 'utf8');
  const commands = [...source.matchAll(/#run\(\['([\w-]+)', '([\w-]+)'/g)].map((m) => `${m[1]} ${m[2]}`);
  expect([...new Set(commands)].toSorted()).toEqual(['api --paginate', 'api user', 'pr create', 'pr view']);
  // Every call is in the list above, and none of the reading calls can write.
  expect(source.match(/#run\(\[/g)).toHaveLength(commands.length);
  expect(source).not.toMatch(/'(-X|--method|-f|-F|--field|--raw-field|--input)'/);
});

test('it says how many approvals the owner needs from others before merging', async () => {
  answers({ '*rules/branches/main*': json([[{ type: 'deletion' }, { type: 'pull_request', parameters: { required_approving_review_count: 2 } }]]) }, "echo 'HTTP 404: Branch not protected' >&2; exit 1");
  expect(await github.approvalsNeeded('yaz/app', 'main')).toBe(2);
  answers({ '*rules/branches/main*': json([[]]), '*branches/main/protection*': json([{ required_approving_review_count: 1 }]) });
  expect(await github.approvalsNeeded('yaz/app', 'main')).toBe(1);
  answers({ '*rules/branches/main*': json([[]]) }, "echo 'HTTP 404: Branch not protected' >&2; exit 1");
  expect(await github.approvalsNeeded('yaz/app', 'main')).toBe(0);
});
