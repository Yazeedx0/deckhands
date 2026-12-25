import type { Agent } from '../../server/src/agents.ts';
import type { Blocker } from '../../server/src/blockers.ts';
import type { Message } from '../../server/src/messages.ts';

export type Entry = {
  key: string; /** Of every copy. */ ids: string[]; from: string; text: string; at: string; seq: number;
  to: { id: string; state: Message['state'] }[];
  /** Same sender and receiver as the entry above, shortly after it. */
  continues: boolean;
  isBlocker: boolean;
};
export type ShownState = Agent['state'] | 'blocked' | 'waiting-for-you';

const SOON = 5 * 60_000;

/** What the chat shows for the saved messages, which come in order. */
export function entriesOf(messages: Message[]): Entry[] {
  const entries: Entry[] = [];
  for (const { id, from, to, text, state, createdAt: at, seq } of messages) {
    // One message to several agents is saved once for each, as "<id>/<agent>".
    const key = from === 'owner' && id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : id;
    const last = entries.at(-1);
    if (last?.key === key) { last.to.push({ id: to, state }); last.ids.push(id); continue; }
    const isBlocker = id.startsWith('blocked:');
    const continues = last !== undefined && last.isBlocker === isBlocker && last.from === from && last.to.length === 1 && last.to[0]!.id === to
      && Date.parse(at) - Date.parse(last.at) < SOON;
    entries.push({ key, ids: [id], from, text, at, seq, to: [{ id: to, state }], continues, isBlocker });
  }
  return entries;
}

/** Adds newer versions of messages, or new ones, and keeps the order. */
export function mergeById<T extends { id: string | number; seq?: number }>(older: T[], newer: T[]): T[] {
  const all = new Map([...older, ...newer].map((item) => [item.id, item]));
  return [...all.values()].sort((a, b) => (a.seq ?? Number(a.id)) - (b.seq ?? Number(b.id)));
}

export function shownState({ id, state }: Pick<Agent, 'id' | 'state'>, blockers: Blocker[]): ShownState {
  if (state !== 'idle' && state !== 'working') return state;
  const waitsFor = blockers.filter((b) => b.blocked === id);
  if (waitsFor.length === 0) return state;
  return waitsFor.some((b) => b.by === 'owner') ? 'waiting-for-you' : 'blocked';
}

/** "csv/backend" is shown as "backend". */
export function nameOf(id: string): string {
  if (id === 'owner') return 'You';
  if (id === 'app') return 'The app';
  return id.split('/').at(-1)!;
}
