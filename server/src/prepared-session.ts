import type { AgentSession, SessionEvent } from './runner.ts';

/**
 * A session that can be used right away, while its container and working copy are
 * still being made. What it is given in the meantime is passed on afterwards.
 */
export function startWhenReady(preparing: Promise<void>, start: () => AgentSession, emit: (event: SessionEvent) => void): AgentSession {
  let real: AgentSession | undefined;
  let closed = false;
  const waiting: ((session: AgentSession) => void)[] = [];
  const pass = (action: (session: AgentSession) => void) => { if (real) action(real); else waiting.push(action); };
  const started = preparing.then(() => {
    if (closed) return;
    real = start();
    for (const action of waiting.splice(0)) action(real);
  }).catch((error) => emit({ type: 'problem', reason: error instanceof Error ? error.message : String(error), canRetry: true }));
  return {
    send: (message, now) => pass((session) => session.send(message, now)),
    carryOn: () => pass((session) => session.carryOn()),
    // One that has not started yet starts with what is saved, which is already the new choice.
    use: async (choice) => { await real?.use(choice); },
    close: async () => { closed = true; await started; await real?.close(); },
  };
}
