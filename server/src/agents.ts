import { transaction, type Database } from './database.ts';
import type { EventLog } from './events.ts';

export type AgentState = 'not-started' | 'idle' | 'working' | 'paused' | 'stopped' | 'failed';
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
/** How much Claude thinks before it acts. */
export type Effort = (typeof EFFORTS)[number];
/** What the owner chose. null leaves it to Claude Code. */
export type Choice = { model: string | null; effort: Effort | null };
export type NewAgent = Partial<Choice> & {
  id: string; project: string; task: string | null;
  name: string; job: string; reviewer: boolean;
};
export type Agent = NewAgent & Choice & {
  state: AgentState; /** Its last turn never finished, so it has something to continue. */ midWork: boolean;
  problem: string | null; sessionId: string | null;
  /** The exact model that answered last. */ modelUsed: string | null;
  tokensRead: number; tokensWritten: number; /** In dollars, at the prices of the API. A plan doesn't bill it. */ cost: number;
  /** How much of its memory is full, in tokens. */ contextUsed: number; contextMax: number;
};

const columns = `id, project, task, name, job, reviewer, state, mid_work AS midWork, problem, session_id AS sessionId, tokens_read AS tokensRead, tokens_written AS tokensWritten,
  cost, model, effort, model_used AS modelUsed, context_used AS contextUsed, context_max AS contextMax`;
const toAgent = (row: Record<string, unknown>) =>
  ({ ...row, reviewer: row.reviewer === 1, midWork: row.midWork === 1 }) as unknown as Agent;

export type Used = { read: number; written: number; cost: number };

export class AgentStore {
  readonly #db: Database;
  readonly #events: EventLog;
  constructor(db: Database, events: EventLog) { this.#db = db; this.#events = events; }

  create({ id, project, task, name, job, reviewer, model = null, effort = null }: NewAgent): Agent {
    return this.#change(id, () => this.#db.prepare(
      'INSERT INTO agents (id, project, task, name, job, reviewer, model, effort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(id, project, task, name, job, reviewer ? 1 : 0, model, effort, new Date().toISOString()));
  }

  get(id: string): Agent {
    const row = this.#db.prepare(`SELECT ${columns} FROM agents WHERE id = ?`).get(id);
    if (!row) throw new Error(`There is no agent ${id}`);
    return toAgent(row);
  }

  all(): Agent[] {
    return this.#db.prepare(`SELECT ${columns} FROM agents ORDER BY rowid`).all().map(toAgent);
  }

  /** A number that no other agent has, and that stays the same when others are deleted. */
  slotOf(id: string): number { return Number(this.#db.prepare('SELECT rowid AS slot FROM agents WHERE id = ?').get(id)?.slot); }

  /** The team of a task, without the main agent. */
  inTask(task: string): Agent[] {
    return this.#db.prepare(`SELECT ${columns} FROM agents WHERE task = ? ORDER BY rowid`).all(task).map(toAgent);
  }

  setState(id: string, state: AgentState): void {
    this.#change(id, () => this.#db.prepare(
      `UPDATE agents SET state = ?1, problem = NULL, mid_work = CASE ?1 WHEN 'working' THEN 1 WHEN 'idle' THEN 0 ELSE mid_work END
       WHERE id = ?2`,
    ).run(state, id));
  }

  fail(id: string, problem: string): void {
    this.#change(id, () => this.#db.prepare(`UPDATE agents SET state = 'failed', problem = ? WHERE id = ?`).run(problem, id));
  }

  setReviewer(id: string, reviewer: boolean): void {
    this.#change(id, () => this.#db.prepare('UPDATE agents SET reviewer = ? WHERE id = ?').run(reviewer ? 1 : 0, id));
  }

  setChoice(id: string, { model, effort }: Choice): void {
    this.#change(id, () => this.#db.prepare('UPDATE agents SET model = ?, effort = ? WHERE id = ?').run(model, effort, id));
  }

  setModelUsed(id: string, model: string): void {
    this.#change(id, () => this.#db.prepare('UPDATE agents SET model_used = ? WHERE id = ?').run(model, id));
  }

  setContext(id: string, used: number, max: number): void {
    const now = this.get(id);
    if (now.contextUsed === used && now.contextMax === max) return;
    this.#change(id, () => this.#db.prepare('UPDATE agents SET context_used = ?, context_max = ? WHERE id = ?').run(used, max, id));
  }

  /** Takes what the session has used in total. A new session starts again from zero, and one that broke may report nothing. */
  setUsed(id: string, total: Used): void {
    if (total.read === 0 && total.written === 0) return;
    this.#change(id, () => {
      const counted = JSON.parse(this.#db.prepare('SELECT counted FROM agents WHERE id = ?').get(id)!.counted as string) as Used;
      const isNew = total.read < counted.read || total.written < counted.written;
      const added = (key: keyof Used) => (isNew ? total[key] : Math.max(0, total[key] - counted[key]));
      this.#db.prepare('UPDATE agents SET tokens_read = tokens_read + ?, tokens_written = tokens_written + ?, cost = cost + ?, counted = ? WHERE id = ?')
        .run(added('read'), added('written'), added('cost'), JSON.stringify(total), id);
    });
  }

  setSession(id: string, sessionId: string): void {
    this.#change(id, () => this.#db.prepare('UPDATE agents SET session_id = ? WHERE id = ?').run(sessionId, id));
  }

  /** Its next session starts without any memory. */
  forgetSession(id: string): void {
    this.#change(id, () => this.#db.prepare('UPDATE agents SET session_id = NULL, context_used = 0, counted = ? WHERE id = ?').run(JSON.stringify({ read: 0, written: 0, cost: 0 }), id));
  }

  #change(id: string, save: () => unknown): Agent {
    return transaction(this.#db, () => {
      save();
      const agent = this.get(id);
      this.#events.publish('agent', agent);
      return agent;
    });
  }
}
