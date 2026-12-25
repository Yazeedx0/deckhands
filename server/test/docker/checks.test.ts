import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { Checks } from '../../src/checks.ts';
import { Containers } from '../../src/containers.ts';

const project = `test-${randomUUID().slice(0, 8)}`;
const containers = new Containers({ memory: '1g' });
const run = async (script: string) => {
  const { code, output } = await containers.run(project, ['bash', '-ec', script], { cwd: '/workspace/repo' });
  if (code !== 0) throw new Error(output);
  return output.trim();
};
const commit = (script: string) => run(`${script}; git add -A; git commit -qm x --allow-empty; git rev-parse HEAD`);
let base: string;
let commands: { setup: string[]; checks: string[]; env: Record<string, string> };
const checks = new Checks({ containers, commandsOf: () => commands, defaultCommitOf: async () => base });

beforeAll(async () => {
  await containers.ensure(project);
  await run('git init -q -b main; git config user.name T; git config user.email t@example.invalid');
  base = await commit('echo ok > state; echo bad > lint');
}, 30_000);
afterAll(async () => { await containers.remove(project); }, 30_000);

test('checks run on the exact commit, in a clean copy, after the setup', async () => {
  commands = { setup: ['echo ready > installed'], checks: ['test "$(cat state)" = ok', 'cat installed'], env: {} };
  const good = await commit('true');
  await run('echo broken > state; echo leftover > dirt');
  expect(await checks.run(project, 'csv', good)).toEqual([
    { command: 'test "$(cat state)" = ok', ok: true, output: '', knownBefore: false },
    { command: 'cat installed', ok: true, output: 'ready\n', knownBefore: false },
  ]);
  await run('git checkout -q state; rm dirt');
});

test('a check that already fails on the default branch is marked as known', async () => {
  commands = { setup: [], checks: ['test "$(cat state)" = ok', 'test "$(cat lint)" = ok'], env: {} };
  const broken = await commit('echo broken > state');
  expect(await checks.run(project, 'csv', broken)).toMatchObject([{ ok: false, knownBefore: false }, { ok: false, knownBefore: true }]);
});

test('for a check that failed before too, both outputs are kept, so new problems can be seen', async () => {
  commands = { setup: [], checks: ['cat state; false'], env: {} };
  const worse = await commit('echo worse > state');
  expect(await checks.run(project, 'csv', worse)).toEqual([{ command: 'cat state; false', ok: false, knownBefore: true, output: 'worse\n', before: 'ok\n' }]);
});

test('nothing that a check started keeps running after it', async () => {
  commands = { setup: [], checks: ['setsid sleep 298 >/dev/null 2>&1 & true'], env: {} };
  await checks.run(project, 'csv', base);
  expect((await containers.run(project, ['bash', '-c', "pgrep -fc '^sleep 298' || true"])).output.trim()).toBe('0');
});

test('a setup that fails is reported, and the checks are not run', async () => {
  commands = { setup: ['echo no such package; exit 1'], checks: ['true'], env: {} };
  expect(await checks.run(project, 'csv', base)).toMatchObject([{ command: 'echo no such package; exit 1', ok: false, output: 'no such package\n' }]);
});

test('checks get the project’s values and ports of their own', async () => {
  commands = { setup: [], checks: ['echo "$GREETING $PORT $DATABASE_NAME"'], env: { GREETING: 'hello' } };
  expect((await checks.run(project, 'csv', base))[0]!.output).toBe('hello 20000 agents_checks\n');
});

test('a check that never ends is stopped and counts as failed', async () => {
  const quick = new Checks({ containers, commandsOf: () => ({ setup: [], checks: ['echo started; sleep 297'], env: {} }), defaultCommitOf: async () => base, timeoutSeconds: 1 });
  const [result] = await quick.run(project, 'csv', base);
  expect(result).toMatchObject({ ok: false, output: expect.stringMatching(/started[\s\S]*stopped after 1 second/) });
  expect(await run("pgrep -fc '^sleep 297' || true")).toBe('0');
});
