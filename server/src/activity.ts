import { transaction, type Database } from './database.ts';
import type { EventLog } from './events.ts';
import { withoutSecrets } from './secrets.ts';

export type ActivityKind = 'read' | 'edit' | 'command' | 'test' | 'commit' | 'web' | 'other'
  /** What the agent wrote while it worked, and changes to its memory. */
  | 'note' | 'context';
export type Activity = {
  id: number; agent: string; kind: ActivityKind; title: string; input: string; output: string | null;
  state: 'running' | 'ok' | 'failed' | 'cut-off'; startedAt: string; endedAt: string | null;
};
export type ActivitySink = Pick<ActivityLog, 'start' | 'finish' | 'note'>;

const MAX_LENGTH = 20_000;
const columns = 'id, agent, kind, title, input, output, state, started_at AS startedAt, ended_at AS endedAt';

/** What agents did: every command, edit, and test run. Kept apart from the chat. */
export class ActivityLog {
  readonly #db: Database;
  readonly #events: EventLog;
  readonly #secrets: readonly string[];
  /** Secrets are removed wherever they appear word for word. The list may grow later. */
  constructor(db: Database, events: EventLog, secrets: readonly string[]) {
    this.#db = db; this.#events = events; this.#secrets = secrets;
  }

  start(agent: string, step: string, kind: ActivityKind, title: string, input: string): void {
    transaction(this.#db, () => {
      const { changes } = this.#db.prepare(
        `INSERT INTO activity (agent, step, kind, title, input, started_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (agent, step) DO NOTHING`,
      ).run(agent, step, kind, this.#clean(title), this.#clean(input), new Date().toISOString());
      if (changes) this.#announce(agent, step);
    });
  }

  /** Something that has no result to wait for. */
  note(agent: string, step: string, kind: ActivityKind, title: string, text: string): void {
    transaction(this.#db, () => { this.start(agent, step, kind, title, text); this.finish(agent, step, true, ''); });
  }

  /** Does nothing for steps that were never listed, such as chat messages. */
  finish(agent: string, step: string, ok: boolean, output: string): void {
    transaction(this.#db, () => {
      const { changes } = this.#db.prepare(
        `UPDATE activity SET state = ?, output = ?, ended_at = ? WHERE agent = ? AND step = ? AND state = 'running'`,
      ).run(ok ? 'ok' : 'failed', this.#clean(output), new Date().toISOString(), agent, step);
      if (changes) this.#announce(agent, step);
    });
  }

  /** Call when the app starts: nothing from before is still running. */
  markCutOff(): void {
    transaction(this.#db, () => {
      const cut = this.#db.prepare(`UPDATE activity SET state = 'cut-off' WHERE state = 'running' RETURNING agent, step`).all();
      for (const { agent, step } of cut) this.#announce(agent as string, step as string);
    });
  }

  /** Newest first. */
  of(agent: string, limit = 200): Activity[] {
    return this.#db.prepare(`SELECT ${columns} FROM activity WHERE agent = ? ORDER BY id DESC LIMIT ?`).all(agent, limit) as Activity[];
  }

  /**
   * Agents whose newest step is still going on. An older step that never got a result, because its
   * session was closed, doesn't count.
   */
  inStep(): string[] {
    return this.#db.prepare(
      `SELECT a.id FROM agents a JOIN activity s ON s.id = (SELECT max(id) FROM activity WHERE agent = a.id) WHERE a.state = 'working' AND s.state = 'running'`,
    ).all().map((row) => row.id as string);
  }

  /** Removes what an agent wrote for itself in exactly these words. Returns the numbers of those entries. */
  deleteNotes(agent: string, text: string): number[] {
    return transaction(this.#db, () => {
      const ids = this.#db.prepare(`DELETE FROM activity WHERE agent = ? AND kind = 'note' AND input = ? RETURNING id`).all(agent, this.#clean(text)).map((row) => row.id as number);
      for (const id of ids) this.#events.forget('activity', id);
      return ids;
    });
  }

  /** When one of these agents last made a commit that worked. */
  lastCommit(agents: string[]): string | undefined {
    const row = this.#db.prepare(
      `SELECT max(ended_at) AS at FROM activity WHERE kind = 'commit' AND state = 'ok' AND agent IN (${agents.map(() => '?').join(', ')})`,
    ).get(...agents);
    return (row?.at as string | null) ?? undefined;
  }

  #announce(agent: string, step: string): void {
    this.#events.publish('activity', this.#db.prepare(`SELECT ${columns} FROM activity WHERE agent = ? AND step = ?`).get(agent, step));
  }

  #clean(text: string): string {
    const safe = withoutSecrets(text, this.#secrets);
    if (safe.length <= MAX_LENGTH) return safe;
    return `${safe.slice(0, MAX_LENGTH)}\n[${(safe.length - MAX_LENGTH).toLocaleString('en-US')} more characters]`;
  }
}
