import { useEffect, useSyncExternalStore } from 'react';
import type { Activity } from '../../server/src/activity.ts';
import type { Agent } from '../../server/src/agents.ts';
import type { AppEvent } from '../../server/src/events.ts';
import type { Message } from '../../server/src/messages.ts';
import type { Workspace } from '../../server/src/workspace.ts';
import { get, SignedOut } from './api.ts';
import { mergeById } from './conversation.ts';
import { celebrating, momentIn, MOMENT_MS, type Moment } from './mood.ts';
import { soundFor } from './sound.ts';

export type AppState = ReturnType<Workspace['state']>;
export type TaskView = AppState['tasks'][number];
export type Snapshot = {
  state: AppState | undefined;
  connection: 'connecting' | 'live' | 'lost' | 'signed-out';
  /** Loaded when first looked at, and kept up to date from then on. Missing while loading. */
  chats: Record<string, Message[]>;
  inboxes: Record<string, Message[]>;
  activity: Record<string, Activity[]>;
  /** The newest message that was just sent, to show it on the wire. */
  traveling: Message | undefined;
  /** Agents that are in the middle of a step, such as a command or an edit. */
  inStep: Record<string, number | true>;
  /** What an agent just did, for as long as its character reacts to it. */
  moments: Record<string, Moment>;
  /** Counts how often everything was loaded from the start. */
  loads: number;
  /** Counts lists that failed to load, so that they are asked for again. */
  failures: number;
  /** Counts changes to each task's PR, so an open PR page knows when to look again. */
  pullRequestChanges: Record<string, number>;
};

type ListKind = 'chats' | 'inboxes' | 'activity';

/** One copy of everything the screen shows. Only the server's events change it. */
class Live {
  #now: Snapshot = { state: undefined, connection: 'connecting', chats: {}, inboxes: {}, activity: {}, traveling: undefined, inStep: {}, moments: {}, loads: 0, failures: 0, pullRequestChanges: {} };
  readonly #listeners = new Set<() => void>();
  #source: EventSource | undefined;
  #refreshing: Promise<void> | undefined;
  #refreshAgain = false;
  /** Updates that arrive while their list is still loading. */
  readonly #early = new Map<string, unknown[]>();
  /** IDs of messages and steps that were deleted. A list that is still loading may have them. */
  readonly #gone = new Set<string | number>();

  readonly subscribe = (listener: () => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  readonly snapshot = () => this.#now;

  async start(): Promise<void> {
    this.#source?.close();
    try {
      const state = await get<AppState>('state');
      // Lists are loaded again by whoever shows them, because we may have missed something.
      this.#early.clear();
      this.#set({ state, chats: {}, inboxes: {}, activity: {}, inStep: Object.fromEntries(state.inStep.map((id) => [id, true])), loads: this.#now.loads + 1 });
      const source = this.#source = new EventSource(`/api/events?after=${state.lastEvent}`);
      source.onopen = () => {
        // A request for the state may have failed while the connection was down.
        if (this.#now.connection === 'lost') this.refresh();
        this.#set({ connection: 'live' });
      };
      source.onmessage = ({ data }) => this.#take(JSON.parse(data as string) as AppEvent);
      source.addEventListener('reload', () => void this.start());
      source.onerror = () => {
        this.#set({ connection: 'lost' });
        // The browser tries again by itself, unless the server refused.
        if (source.readyState === EventSource.CLOSED) setTimeout(() => void this.start(), 2_000);
      };
    } catch (error) {
      const signedOut = error instanceof SignedOut;
      this.#set({ connection: signedOut ? 'signed-out' : 'lost' });
      if (!signedOut) setTimeout(() => void this.start(), 2_000);
    }
  }

  open(kind: ListKind, key: string): void {
    const name = `${kind} ${key}`;
    if (this.#now[kind][key] || this.#early.has(name)) return;
    const early: unknown[] = [];
    this.#early.set(name, early);
    const id = encodeURIComponent(key);
    const path = { chats: `chats/${id}/messages`, inboxes: `inbox?of=${id}`, activity: `activity?agent=${id}` }[kind];
    get<never[]>(path).then(
      (loaded) => { if (this.#early.get(name) === early) { this.#early.delete(name); this.#put(kind, key, mergeById(loaded, early as never[])); } },
      // Tried again after a moment, by whoever still shows it.
      () => setTimeout(() => { if (this.#early.get(name) === early) { this.#early.delete(name); this.#set({ failures: this.#now.failures + 1 }); } }, 2_000),
    );
  }

  #take({ kind, data }: AppEvent): void {
    const moment = momentIn(kind, data, Date.now());
    if (moment) this.#react([moment.agent], moment.mood);
    if (kind === 'activity') {
      const { agent, id, state } = data as Activity;
      const { inStep } = this.#now;
      // Several steps can run at once. The newest one says what the agent is at.
      if (state === 'running') this.#set({ inStep: { ...inStep, [agent]: id } });
      else if (inStep[agent] === id || inStep[agent] === true) this.#leaveStep(agent);
      return this.#add('activity', agent, data);
    }
    // A step that was cut off never says that it ended.
    if (kind === 'agent' && (data as Agent).state !== 'working') this.#leaveStep((data as Agent).id);
    if (kind === 'message') {
      const message = data as Message;
      this.#add('chats', message.chat, message);
      this.#add('inboxes', message.to, message);
      if (message.state === 'waiting') this.#set({ traveling: message });
      soundFor(message);
    }
    if (kind === 'deleted') {
      const { messages, activity } = data as { messages: string[]; activity: number[] };
      for (const id of [...messages, ...activity]) this.#gone.add(id);
      for (const list of ['chats', 'inboxes', 'activity'] as const) for (const [key, items] of Object.entries(this.#now[list])) this.#put(list, key, items);
      if (this.#now.traveling && this.#gone.has(this.#now.traveling.id)) this.#set({ traveling: undefined });
    }
    if (kind === 'pull-request') {
      const { task } = data as { task: string };
      const { pullRequestChanges } = this.#now;
      this.#set({ pullRequestChanges: { ...pullRequestChanges, [task]: (pullRequestChanges[task] ?? 0) + 1 } });
    }
    this.refresh();
  }

  #add(kind: ListKind, key: string, item: unknown): void {
    const list = this.#now[kind][key];
    if (list) this.#put(kind, key, mergeById(list as never[], [item as never]));
    else this.#early.get(`${kind} ${key}`)?.push(item);
  }

  #leaveStep(agent: string): void {
    const { [agent]: step, ...inStep } = this.#now.inStep;
    if (step !== undefined) this.#set({ inStep });
  }

  /** Lets characters react for a moment. A newer reaction replaces an older one. */
  #react(agents: string[], mood: Moment['mood']): void {
    if (agents.length === 0) return;
    const moment: Moment = { mood };
    this.#set({ moments: { ...this.#now.moments, ...Object.fromEntries(agents.map((id) => [id, moment])) } });
    setTimeout(() => this.#set({ moments: Object.fromEntries(Object.entries(this.#now.moments).filter(([, now]) => now !== moment)) }), MOMENT_MS[mood]);
  }

  /** Many events often arrive together, so at most one request runs and one more waits. */
  refresh(): void {
    if (this.#refreshing) { this.#refreshAgain = true; return; }
    this.#refreshing = get<AppState>('state').then((state) => {
      const before = this.#now.state;
      this.#set({ state });
      if (before) this.#react(celebrating(before, state), 'happy');
    }, () => {}).finally(() => {
      this.#refreshing = undefined;
      if (this.#refreshAgain) { this.#refreshAgain = false; this.refresh(); }
    });
  }

  #put(kind: ListKind, key: string, list: unknown[]): void {
    this.#set({ [kind]: { ...this.#now[kind], [key]: (list as { id: string | number }[]).filter((item) => !this.#gone.has(item.id)) } });
  }
  #set(change: Partial<Snapshot>): void {
    this.#now = { ...this.#now, ...change };
    for (const listener of this.#listeners) listener();
  }
}

export const live = new Live();

/** pick must return part of the snapshot itself, not a new object. */
export const useLive = <T>(pick: (snapshot: Snapshot) => T): T => useSyncExternalStore(live.subscribe, () => pick(live.snapshot()));

/** The state, for everything shown after it has loaded. */
export const useAppState = () => useLive((s) => s.state)!;

/** Whether the project of this task or chat is not on GitHub, so its work goes into the owner's folder. */
export function useIsLocal(chat: string): boolean {
  const { projects, tasks } = useAppState();
  const project = tasks.find((t) => t.id === chat)?.project ?? chat;
  return projects.find((p) => p.id === project)?.repository === '';
}

/** One of the lists, which is loaded as soon as something shows it. Undefined while loading. */
export function useList<K extends ListKind>(kind: K, key: string | undefined): Snapshot[K][string] | undefined {
  const list = useLive((s) => (key === undefined ? undefined : s[kind][key])) as Snapshot[K][string] | undefined;
  const failures = useLive((s) => s.failures);
  useEffect(() => { if (key !== undefined && !list) live.open(kind, key); }, [kind, key, list === undefined, failures]);
  return list;
}
