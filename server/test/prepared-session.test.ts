import { expect, test } from 'vitest';
import type { Message } from '../src/messages.ts';
import { startWhenReady } from '../src/prepared-session.ts';
import type { AgentSession, SessionEvent } from '../src/runner.ts';

const message = (id: string) => ({ id }) as Message;
function setup() {
  const log: string[] = []; const events: SessionEvent[] = [];
  let ready = () => {}; let fail = (_: Error) => {};
  const preparing = new Promise<void>((resolve, reject) => { ready = resolve; fail = reject; });
  const real: AgentSession = { send: (m, now) => log.push(`send ${m.id} ${now}`), carryOn: () => log.push('carry on'), use: async ({ model }) => { log.push(`use ${model}`); }, close: async () => { log.push('close'); } };
  const session = startWhenReady(preparing, () => { log.push('start'); return real; }, (e) => events.push(e));
  return { log, events, ready, fail, session };
}

test('messages sent before the agent is ready reach it afterwards, in order', async () => {
  const { log, ready, session } = setup();
  session.carryOn();
  session.send(message('m1'), false);
  session.send(message('m2'), true);
  expect(log).toEqual([]);
  ready();
  await expect.poll(() => log).toEqual(['start', 'carry on', 'send m1 false', 'send m2 true']);
  session.send(message('m3'), false);
  expect(log.at(-1)).toBe('send m3 false');
});

test('a new model reaches a running agent, and one that is not ready yet doesn’t wait for it', async () => {
  const { log, ready, session } = setup();
  await session.use({ model: 'opus', effort: null });
  ready();
  await expect.poll(() => log).toEqual(['start']);
  await session.use({ model: 'haiku', effort: null });
  expect(log).toEqual(['start', 'use haiku']);
});

test('an agent closed before it was ready is never started', async () => {
  const { log, ready, session } = setup();
  const closing = session.close();
  ready();
  await closing;
  expect(log).toEqual([]);
});

test('if the preparation fails, that is the agent’s problem to report', async () => {
  const { events, fail, session } = setup();
  fail(new Error('Docker is not available'));
  await expect.poll(() => events).toEqual([{ type: 'problem', reason: 'Docker is not available', canRetry: true }]);
  await session.close();
});
