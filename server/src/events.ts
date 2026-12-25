import { afterCommit, type Database } from './database.ts';

export type AppEvent = { seq: number; kind: string; data: unknown; at: string };

/** Numbered events, saved first and then announced, so a screen can always catch up. */
export class EventLog {
  readonly #db: Database;
  readonly #listeners = new Set<(event: AppEvent) => void>();
  constructor(db: Database) { this.#db = db; }

  publish(kind: string, data: unknown): AppEvent {
    const at = new Date().toISOString();
    const { lastInsertRowid } = this.#db.prepare('INSERT INTO events (kind, data, at) VALUES (?, ?, ?)')
      .run(kind, JSON.stringify(data), at);
    const event = { seq: Number(lastInsertRowid), kind, data, at };
    afterCommit(this.#db, () => this.#announce(event));
    return event;
  }

  after(seq: number): AppEvent[] {
    const rows = this.#db.prepare('SELECT seq, kind, data, at FROM events WHERE seq > ? ORDER BY seq').all(seq);
    return rows.map((row) => ({ ...row, data: JSON.parse(row.data as string) })) as AppEvent[];
  }

  /** The number of the newest event. */
  last(): number { return Number(this.#db.prepare('SELECT ifnull(max(seq), 0) AS seq FROM events').get()!.seq); }

  /** Old events are only needed by a screen that was away for very long, and it can simply reload. */
  prune(keep: number): void { this.#db.prepare('DELETE FROM events WHERE seq <= ?').run(this.last() - keep); }

  /** Takes out all events about one item, because its text was deleted. */
  forget(kind: string, id: string | number): void {
    this.#db.prepare(`DELETE FROM events WHERE kind = ? AND json_extract(data, '$.id') = ?`).run(kind, id);
  }

  listen(listener: (event: AppEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  #announce(event: AppEvent): void {
    for (const listener of this.#listeners) {
      // The event is already saved, so a listener that fails can catch up later.
      try { listener(event); } catch { /* see above */ }
    }
  }
}
