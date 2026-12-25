import type { Effort } from './agents.ts';
import type { Command } from './commands.ts';
import { transaction, type Database } from './database.ts';
import type { EventLog } from './events.ts';

/** value: what Claude Code is told, such as "opus". id: the exact model behind it. */
export type Model = { value: string; id: string; name: string; description: string; efforts: Effort[] };
/** One of the plan's limits. used goes from 0 to 1. resetsAt is in seconds. */
export type LimitWindow = { name: string; used: number; resetsAt: number };
export type Limits = { windows: LimitWindow[]; at: string };
export type ContextPart = { name: string; tokens: number };
export type ConnectedTool = { name: string; status: string };
export type Learned =
  | { type: 'offers'; models: Model[]; commands: Command[] }
  | { type: 'limits'; windows: LimitWindow[] }
  | { type: 'context'; used: number; max: number; parts: ContextPart[] }
  | { type: 'tools'; servers: ConnectedTool[] };

/** What Claude Code told us about itself. Kept, so the owner can look without starting an agent. */
export class ClaudeInfo {
  readonly #db: Database;
  readonly #events: EventLog;
  constructor(db: Database, events: EventLog) { this.#db = db; this.#events = events; }

  learn(agent: string, event: Learned): void {
    switch (event.type) {
      case 'offers': return transaction(this.#db, () => { this.#save('models', event.models); this.#save(`commands ${agent}`, event.commands); });
      case 'context': return this.#save(`context ${agent}`, event.parts);
      case 'tools': return this.#save(`tools ${agent}`, event.servers);
      case 'limits': {
        const known = new Map((this.limits()?.windows ?? []).map((window) => [window.name, window]));
        for (const window of event.windows) known.set(window.name, window);
        return this.#save('limits', [...known.values()]);
      }
    }
  }

  models(): Model[] { return this.#read<Model[]>('models')?.data ?? []; }

  limits(): Limits | undefined {
    const saved = this.#read<LimitWindow[]>('limits');
    return saved && { windows: saved.data, at: saved.at };
  }

  contextOf(agent: string): ContextPart[] { return this.#read<ContextPart[]>(`context ${agent}`)?.data ?? []; }
  toolsOf(agent: string): ConnectedTool[] { return this.#read<ConnectedTool[]>(`tools ${agent}`)?.data ?? []; }

  /** What these agents can do, or what others can if none of these has run yet. */
  commandsOf(agents: string[]): Command[] {
    const own = agents.flatMap((agent) => this.#read<Command[]>(`commands ${agent}`)?.data ?? []);
    const all = own.length > 0 ? own : this.#db.prepare(`SELECT data FROM claude_info WHERE about LIKE 'commands %'`).all().flatMap((row) => JSON.parse(row.data as string) as Command[]);
    return [...new Map(all.map((command) => [command.name, command])).values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  #read<T>(about: string): { data: T; at: string } | undefined {
    const row = this.#db.prepare('SELECT data, at FROM claude_info WHERE about = ?').get(about) as { data: string; at: string } | undefined;
    return row && { data: JSON.parse(row.data) as T, at: row.at };
  }

  #save(about: string, value: unknown): void {
    transaction(this.#db, () => {
      const data = JSON.stringify(value);
      const isSame = (this.#db.prepare('SELECT data FROM claude_info WHERE about = ?').get(about)?.data) === data;
      this.#db.prepare('INSERT INTO claude_info (about, data, at) VALUES (?1, ?2, ?3) ON CONFLICT (about) DO UPDATE SET data = ?2, at = ?3').run(about, data, new Date().toISOString());
      if (!isSame) this.#events.publish('claude', { about });
    });
  }
}

/** Reads plan limits as Claude Code reports them. They aren't part of its documented types, so anything else is left out. */
export function limitsFrom(info: unknown): LimitWindow[] {
  if (typeof info !== 'object' || info === null) return [];
  const { unifiedWindows, rateLimitType, utilization, resetsAt } = info as Record<string, unknown>;
  const window = (name: unknown, used: unknown, resets: unknown): LimitWindow[] =>
    (typeof name === 'string' && typeof used === 'number' && typeof resets === 'number' ? [{ name, used, resetsAt: resets }] : []);
  const all = typeof unifiedWindows === 'object' && unifiedWindows !== null ? Object.entries(unifiedWindows) : [];
  const found = all.flatMap(([name, value]) => window(name, value?.utilization, value?.resetsAt));
  return found.length > 0 ? found : window(rateLimitType, utilization, resetsAt);
}
