import { transaction, type Database } from './database.ts';
import type { EventLog } from './events.ts';

export type NewBlocker = { task: string; blocked: string; by: string; reason: string };
export type Blocker = NewBlocker & { since: string };

/** Who can't continue, and who they are waiting for. */
export class BlockerStore {
  readonly #db: Database;
  readonly #events: EventLog;
  constructor(db: Database, events: EventLog) { this.#db = db; this.#events = events; }

  report({ task, blocked, by, reason }: NewBlocker): void {
    if (blocked === by) throw new Error(`${blocked} can't be blocked by itself`);
    this.#change(task, () => this.#db.prepare(
      `INSERT INTO blockers (task, blocked, by, reason, since) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (task, blocked, by) WHERE resolved_at IS NULL DO UPDATE SET reason = excluded.reason`,
    ).run(task, blocked, by, reason, new Date().toISOString()));
  }

  resolve(task: string, blocked: string, by: string): boolean {
    return this.#change(task, () => this.#db.prepare(
      'UPDATE blockers SET resolved_at = ? WHERE task = ? AND blocked = ? AND by = ? AND resolved_at IS NULL',
    ).run(new Date().toISOString(), task, blocked, by).changes === 1);
  }

  /** Someone left the team. Returns who was waiting for them. */
  forget(task: string, agent: string): string[] {
    const open = this.open(task).filter((b) => b.blocked === agent || b.by === agent);
    for (const { blocked, by } of open) this.resolve(task, blocked, by);
    return open.filter((b) => b.by === agent).map((b) => b.blocked);
  }

  #change<T>(task: string, save: () => T): T {
    return transaction(this.#db, () => {
      const result = save();
      this.#events.publish('blockers', { task, open: this.open(task) });
      return result;
    });
  }

  open(task: string): Blocker[] {
    return this.#db.prepare(
      'SELECT task, blocked, by, reason, since FROM blockers WHERE task = ? AND resolved_at IS NULL ORDER BY since, rowid',
    ).all(task).map((row) => ({ ...row })) as Blocker[];
  }

  /** Agents that are all waiting on each other, so none can continue. */
  loop(task: string): string[] | undefined {
    const waitsFor = new Map<string, string[]>();
    for (const { blocked, by } of this.open(task)) waitsFor.set(blocked, [...(waitsFor.get(blocked) ?? []), by]);
    const cleared = new Set<string>();
    const follow = (agent: string, path: string[]): string[] | undefined => {
      const seenAt = path.indexOf(agent);
      if (seenAt >= 0) return path.slice(seenAt);
      if (cleared.has(agent)) return undefined;
      for (const next of waitsFor.get(agent) ?? []) {
        const found = follow(next, [...path, agent]);
        if (found) return found;
      }
      cleared.add(agent);
      return undefined;
    };
    for (const agent of waitsFor.keys()) {
      const found = follow(agent, []);
      if (found) return found;
    }
    return undefined;
  }
}
