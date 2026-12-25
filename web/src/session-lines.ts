import type { Activity } from '../../server/src/activity.ts';
import type { Message } from '../../server/src/messages.ts';

export type Line = { key: string; at: string } & ({ kind: 'message'; message: Message } | { kind: 'step'; step: Activity });

/** One agent's work in order: what it was told, what it wrote and did, and what it told others. */
export function linesOf(agent: string, steps: Activity[], inbox: Message[], chat: Message[]): Line[] {
  const said = chat.filter((message) => message.from === agent);
  // Its last words may have been sent on as its answer. They are shown once.
  const answers = new Set(said.map((message) => message.text.trim()));
  const toLine = (message: Message): Line => ({ kind: 'message', key: `m ${message.id}`, at: message.createdAt, message });
  // In this order, because sorting keeps it for things that happened in the same moment.
  return [
    ...inbox.map(toLine),
    ...steps.filter((step) => step.kind !== 'note' || !answers.has(step.input.trim())).map((step): Line => ({ kind: 'step', key: `s ${step.id}`, at: step.startedAt, step })),
    ...said.map(toLine),
  ].sort((a, b) => a.at.localeCompare(b.at));
}
