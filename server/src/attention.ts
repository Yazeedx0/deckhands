import { transaction, type Database } from './database.ts';
import type { EventLog } from './events.ts';

export type AttentionKind = 'going-in-circles' | 'blocked-loop' | 'checks-failing' | 'automation-files' | 'reviewer-missing';
export type Attention = { kind: AttentionKind; about: string; details: Record<string, unknown>; since: string };

/** Things that wait for the owner and can't be read off a task, agent, or blocker. */
export class AttentionList {
  readonly #db: Database;
  readonly #events: EventLog;
  constructor(db: Database, events: EventLog) { this.#db = db; this.#events = events; }

  raise(kind: AttentionKind, about: string, details: Record<string, unknown> = {}): void {
    this.#change(() => this.#db.prepare(
      `INSERT INTO attention (kind, about, details, since) VALUES (?, ?, ?, ?)
       ON CONFLICT (kind, about) WHERE cleared_at IS NULL DO UPDATE SET details = excluded.details`,
    ).run(kind, about, JSON.stringify(details), new Date().toISOString()).changes);
  }

  clear(kind: AttentionKind, about: string): void {
    this.#change(() => this.#db.prepare(
      'UPDATE attention SET cleared_at = ? WHERE kind = ? AND about = ? AND cleared_at IS NULL',
    ).run(new Date().toISOString(), kind, about).changes);
  }

  open(): Attention[] {
    return this.#db.prepare('SELECT kind, about, details, since FROM attention WHERE cleared_at IS NULL ORDER BY since, rowid')
      .all().map((row) => ({ ...row, details: JSON.parse(row.details as string) })) as Attention[];
  }

  lastCleared(kind: AttentionKind, about: string): string | undefined {
    const row = this.#db.prepare('SELECT max(cleared_at) AS at FROM attention WHERE kind = ? AND about = ?').get(kind, about);
    return (row?.at as string | null) ?? undefined;
  }

  #change(save: () => number | bigint): void {
    transaction(this.#db, () => { if (save()) this.#events.publish('attention', this.open()); });
  }
}
