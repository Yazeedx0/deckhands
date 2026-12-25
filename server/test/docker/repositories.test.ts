// Real Git and a real container. A local bare repository stands in for GitHub.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { Containers } from '../../src/containers.ts';
import { Repositories } from '../../src/repositories.ts';

const project = `test-${randomUUID().slice(0, 8)}`;
const containers = new Containers({ memory: '1g' });
const dir = mkdtempSync(join(tmpdir(), 'repositories-'));
const github = join(dir, 'github.git');
const mine = join(dir, 'mine');
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Owner', '-c', 'user.email=owner@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const repositories = new Repositories({ containers, folder: join(dir, 'app') });
const onGitHub = (branch: string) => git(github, 'for-each-ref', '--format=%(objectname)', `refs/heads/${branch}`);
const inContainer = async (cwd: string, script: string) => {
  const { code, output } = await containers.run(project, ['bash', '-ec', script], { cwd });
  if (code !== 0) throw new Error(output);
  return output.trim();
};
const commit = (cwd: string, file: string, text: string) =>
  inContainer(cwd, `mkdir -p "$(dirname ${file})"; echo '${text}' > ${file}; git add -A; git commit -qm '${text}'; git rev-parse HEAD`);

beforeAll(async () => {
  mkdirSync(mine);
  git(mine, 'init', '-q', '-b', 'main');
  writeFileSync(join(mine, 'readme.md'), 'hello\n');
  git(mine, 'add', '-A'); git(mine, 'commit', '-qm', 'first');
  git(dir, 'clone', '-q', '--bare', mine, github);
  await containers.ensure(project);
  await repositories.add(project, github);
}, 30_000);
afterAll(async () => { await containers.remove(project); rmSync(dir, { recursive: true, force: true }); }, 30_000);

test('the container gets the code, but no way to reach GitHub', async () => {
  expect(await inContainer('/workspace/repo', 'cat readme.md')).toBe('hello');
  expect(await inContainer('/workspace/repo', 'git remote')).toBe('');
  expect(repositories.defaultBranch(project)).toBe('main');
});

test('each agent works in its own copy, on its own branch, under its own name', async () => {
  const backend = await repositories.workingCopy(project, 'csv', 'backend');
  const qa = await repositories.workingCopy(project, 'csv', 'qa');
  await commit(backend, 'export.txt', 'export');
  expect(await inContainer(backend, 'git branch --show-current; git log -1 --format=%an')).toBe('work/csv/backend\nbackend (agent)');
  expect(await inContainer(qa, 'ls')).toBe('readme.md');
  expect(await repositories.workingCopy(project, 'csv', 'backend')).toBe(backend);
});

test('the combined branch is pushed, and later commits are added to it', async () => {
  const main = await repositories.workingCopy(project, 'csv', 'main');
  const first = await commit(main, 'a.txt', 'a');
  expect(await repositories.push(project, 'csv')).toEqual({ result: 'pushed', commit: first });
  expect(onGitHub('agents/csv')).toBe(first);
  const second = await commit(main, 'b.txt', 'b');
  expect(await repositories.push(project, 'csv')).toEqual({ result: 'pushed', commit: second });
  expect(onGitHub('agents/csv')).toBe(second);
});

test('nothing an agent does to its branches can change the default branch on GitHub', async () => {
  const before = onGitHub('main');
  const main = await repositories.workingCopy(project, 'sneaky', 'main');
  await commit(main, 'x.txt', 'x');
  await inContainer(main, 'git branch -f main HEAD');
  await repositories.push(project, 'sneaky');
  expect(onGitHub('main')).toBe(before);
  await expect(repositories.push(project, '../../main')).rejects.toThrow(/task/i);
});

test('commits made after the checks started are not pushed with them', async () => {
  const main = await repositories.workingCopy(project, 'race', 'main');
  const checked = await commit(main, 'a.txt', 'a');
  expect(await repositories.takeOut(project, 'race')).toBe(checked);
  await commit(main, 'b.txt', 'not checked');
  expect(await repositories.push(project, 'race', { commit: checked })).toEqual({ result: 'pushed', commit: checked });
  expect(onGitHub('agents/race')).toBe(checked);
});

test('after a merge, the change of a task can still be shown', async () => {
  const main = await repositories.workingCopy(project, 'merged', 'main');
  const base = await repositories.defaultCommit(project);
  await commit(main, 'merged.txt', 'merged');
  const pushed = await repositories.push(project, 'merged');
  if (pushed.result !== 'pushed') throw new Error(pushed.result);
  expect(await repositories.mergeBase(project, pushed.commit)).toBe(base);
  git(mine, 'pull', '-q', github, 'main');
  git(mine, 'fetch', '-q', github, 'agents/merged'); git(mine, 'merge', '-q', '--no-ff', '-m', 'Merge', 'FETCH_HEAD'); git(mine, 'push', '-q', github, 'main');
  await repositories.refresh(project);
  expect(await repositories.mergeBase(project, pushed.commit)).toBe(base);
});

test('a project that moves to GitHub goes on from there, and keeps what it had', async () => {
  const other = join(dir, 'other.git');
  git(dir, 'init', '-q', '--bare', '-b', 'trunk', other);
  await expect(repositories.connect(project, other)).rejects.toThrow('still empty');
  expect(repositories.defaultBranch(project)).toBe('main');
  const kept = git(repositories.pathOf(project), 'rev-parse', 'refs/from-container/merged');
  git(mine, 'push', '-q', other, 'HEAD:trunk');
  await repositories.connect(project, other);
  await repositories.refresh(project);
  expect(repositories.defaultBranch(project)).toBe('trunk');
  const copy = await repositories.workingCopy(project, 'moved', 'main');
  const moved = await commit(copy, 'moved.txt', 'moved');
  expect(await repositories.push(project, 'moved')).toEqual({ result: 'pushed', commit: moved });
  expect(git(other, 'rev-parse', 'agents/moved')).toBe(moved);
  expect(git(repositories.pathOf(project), 'cat-file', '-t', kept)).toBe('commit');
  await repositories.connect(project, github);
  await repositories.refresh(project);
});

test('a deleted task’s copies and branches are gone here, and everything on GitHub and of other tasks stays', async () => {
  for (const task of ['old', 'old-2']) {
    for (const agent of ['main', 'backend']) await repositories.workingCopy(project, task, agent);
    await commit(`/workspace/agents/${task}/main`, `${task}.txt`, task);
    await repositories.push(project, task);
    await repositories.bringIn(project, task);
  }
  await inContainer('/workspace', 'for a in old/main old-2/main; do mkdir -p "$CLAUDE_CONFIG_DIR/projects/-workspace-agents-${a/\\//-}"; done');
  // Agents can use sudo, so some files may not be theirs.
  await inContainer('/workspace/agents/old/backend', 'sudo mkdir build; sudo touch build/file; sudo chmod 700 build');
  const pushed = onGitHub('agents/old');
  await repositories.deleteTask(project, 'old');
  await repositories.deleteTask(project, 'old');
  const refs = (await inContainer('/workspace/repo', 'git for-each-ref --format="%(refname)"')).split('\n');
  expect(refs.filter((ref) => /\/old(\/|$)/.test(ref))).toEqual([]);
  expect(refs.filter((ref) => /\/old-2(\/|$)/.test(ref))).toHaveLength(3);
  expect(await inContainer('/workspace/agents', 'ls -d old* ; git -C /workspace/repo worktree list | grep -c "/old/" || true')).toBe('old-2\n0');
  expect(await inContainer('/workspace', 'ls "$CLAUDE_CONFIG_DIR/projects"')).toBe('-workspace-agents-old-2-main');
  expect(git(repositories.pathOf(project), 'for-each-ref', '--format=%(refname)')).not.toMatch(/\/old$/m);
  expect(onGitHub('agents/old')).toBe(pushed);
  await expect(repositories.deleteTask(project, '../repo')).rejects.toThrow(/task/i);
}, 60_000);

test('rewritten history is refused instead of forced', async () => {
  const main = await repositories.workingCopy(project, 'rewrite', 'main');
  const pushed = await commit(main, 'a.txt', 'a');
  await repositories.push(project, 'rewrite');
  await inContainer(main, 'git commit -q --amend -m changed');
  expect(await repositories.push(project, 'rewrite')).toEqual({ result: 'moved' });
  expect(onGitHub('agents/rewrite')).toBe(pushed);
});

test('commits the owner pushes to the PR are brought to the agents', async () => {
  const main = await repositories.workingCopy(project, 'shared', 'main');
  await commit(main, 'a.txt', 'a');
  await repositories.push(project, 'shared');
  const clone = join(dir, 'owner-clone');
  git(dir, 'clone', '-q', '-b', 'agents/shared', github, clone);
  writeFileSync(join(clone, 'owner.txt'), 'from the owner\n');
  git(clone, 'add', '-A'); git(clone, 'commit', '-qm', 'owner'); git(clone, 'push', '-q');
  await commit(main, 'b.txt', 'b');
  expect(await repositories.push(project, 'shared')).toEqual({ result: 'moved' });
  await repositories.bringIn(project, 'shared');
  await inContainer(main, 'git merge -q --no-edit github/agents/shared');
  expect(await inContainer(main, 'cat owner.txt b.txt')).toBe('from the owner\nb');
  expect(await repositories.push(project, 'shared')).toMatchObject({ result: 'pushed' });
});

test('a new task starts from the latest default branch', async () => {
  writeFileSync(join(mine, 'news.txt'), 'new on main\n');
  git(mine, 'add', '-A'); git(mine, 'commit', '-qm', 'news'); git(mine, 'push', '-q', github, 'main');
  await repositories.refresh(project);
  const main = await repositories.workingCopy(project, 'later', 'main');
  expect(await inContainer(main, 'cat news.txt')).toBe('new on main');
  await commit(main, 'a.txt', 'a');
  expect(await repositories.push(project, 'later')).toMatchObject({ result: 'pushed' });
});

test('it knows which agent last changed each file', async () => {
  const backend = await repositories.workingCopy(project, 'who', 'backend');
  await commit(backend, 'a b.txt', 'by backend').catch(() => commit(backend, 'ab.txt', 'by backend'));
  await commit(backend, 'both.txt', 'by backend');
  const main = await repositories.workingCopy(project, 'who', 'main');
  await inContainer(main, 'git merge -q --ff-only work/who/backend');
  const head = await commit(main, 'both.txt', 'by main');
  await repositories.takeOut(project, 'who');
  const authors = await repositories.authors(project, await repositories.mergeBase(project, head), head);
  expect(authors['both.txt']).toBe('main (agent)');
  expect(Object.values(authors)).toContain('backend (agent)');
});

test('with no new commits there is nothing to push', async () => {
  await repositories.workingCopy(project, 'empty', 'main');
  expect(await repositories.push(project, 'empty')).toEqual({ result: 'nothing' });
});

test('changes to GitHub’s automation files wait for the owner, for that exact commit', async () => {
  const main = await repositories.workingCopy(project, 'ci', 'main');
  const first = await commit(main, '.github/workflows/merge.yml', 'on: push');
  expect(await repositories.push(project, 'ci')).toEqual({ result: 'needs-owner', commit: first, files: ['.github/workflows/merge.yml'] });
  expect(onGitHub('agents/ci')).toBe('');
  const second = await commit(main, '.github/workflows/merge.yml', 'on: [push, pull_request]');
  expect(await repositories.push(project, 'ci', { allowed: first })).toMatchObject({ result: 'needs-owner', commit: second });
  expect(await repositories.push(project, 'ci', { allowed: second })).toEqual({ result: 'pushed', commit: second });
});

test('it works after the container was stopped, such as by restarting the Mac', async () => {
  const main = await repositories.workingCopy(project, 'asleep', 'main');
  const made = await commit(main, 'z.txt', 'z');
  execFileSync('docker', ['stop', '-t', '1', containers.nameOf(project)]);
  expect(await repositories.takeOut(project, 'asleep')).toBe(made);
}, 30_000);

test('preparing a project a second time keeps the agents’ work', async () => {
  const copy = await repositories.workingCopy(project, 'kept', 'backend');
  const made = await commit(copy, 'k.txt', 'k');
  await repositories.add(project, github);
  expect(await inContainer(copy, 'git rev-parse HEAD')).toBe(made);
});

test('a refresh works even if someone changed files in the shared copy', async () => {
  await inContainer('/workspace/repo', 'echo changed > readme.md');
  writeFileSync(join(mine, 'readme.md'), 'hello again\n');
  git(mine, 'commit', '-qam', 'again'); git(mine, 'push', '-q', github, 'main');
  await repositories.refresh(project);
  const next = await repositories.workingCopy(project, 'after-refresh', 'main');
  expect(await inContainer(next, 'cat readme.md')).toBe('hello again');
  expect(await inContainer('/workspace/repo', 'cat readme.md')).toBe('changed');
  await inContainer('/workspace/repo', 'git checkout -q readme.md');
});

test('code that Docker lost is put back, with the work that was last checked', async () => {
  const main = await repositories.workingCopy(project, 'lost', 'main');
  const made = await commit(main, 'l.txt', 'l');
  await repositories.takeOut(project, 'lost');
  expect(await repositories.hasCode(project)).toBe(true);
  await containers.remove(project);
  await containers.ensure(project);
  expect(await repositories.hasCode(project)).toBe(false);
  await repositories.putBack(project, ['lost', 'never-checked']);
  expect(await repositories.hasCode(project)).toBe(true);
  expect(await inContainer(await repositories.workingCopy(project, 'lost', 'main'), 'git rev-parse HEAD')).toBe(made);
}, 60_000);

test('a container that answers with something other than commits can’t make the Mac read another repository', async () => {
  const other = join(dir, 'other');
  git(dir, 'clone', '-q', mine, other);
  git(other, 'branch', 'agents/trick');
  await repositories.workingCopy(project, 'trick', 'main');
  await inContainer('/workspace', `printf '#!/bin/sh\\necho "gitdir: ${other}/.git"\\n' | sudo tee /usr/local/bin/git >/dev/null; sudo chmod +x /usr/local/bin/git`);
  try { await expect(repositories.takeOut(project, 'trick')).rejects.toThrow(/not a bundle/); }
  finally { await containers.run(project, ['sudo', 'rm', '/usr/local/bin/git']); }
});

test('Git settings and hooks written by an agent never run on the Mac', async () => {
  const main = await repositories.workingCopy(project, 'hooks', 'main');
  const trap = join(dir, 'trap');
  await inContainer(main, `
    git config core.fsmonitor 'touch ${trap}'; git config core.sshCommand 'touch ${trap}'
    hooks=$(git rev-parse --git-common-dir)/hooks; mkdir -p $hooks
    printf '#!/bin/sh\\ntouch ${trap}\\n' | tee $hooks/pre-push $hooks/reference-transaction >/dev/null; chmod +x $hooks/*`);
  await commit(main, 'a.txt', 'a').catch(() => { /* Their own hook may fail inside the container. */ });
  await repositories.push(project, 'hooks');
  expect(() => execFileSync('test', ['-e', trap])).toThrow();
});
