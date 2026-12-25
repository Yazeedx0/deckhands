import { randomUUID } from 'node:crypto';
import type { Agent, AgentStore, Choice } from './agents.ts';
import type { Learned } from './claude-info.ts';
import type { Message, MessageStore } from './messages.ts';

export type SessionEvent =
  | { type: 'started'; sessionId: string }
  | { type: 'read'; messageId: string }
  | { type: 'turn-ended'; text: string }
  /** What the session used in total so far. The cost is in dollars at API prices. */
  | { type: 'used'; read: number; written: number; cost?: number }
  /** The exact model that answers. */
  | { type: 'model'; model: string }
  | Learned
  | { type: 'usage-limit'; resetsAt: number | undefined }
  | { type: 'problem'; reason: string; canRetry: boolean }
  | { type: 'closed'; reason: string };

/** One running Claude Code session. */
export interface AgentSession {
  /** Hands over a message. `now` interrupts the current step to read it. */
  send(message: Message, now: boolean): void;
  /** Asks an agent that was cut off to continue its work. */
  carryOn(): void;
  /** Changes model and effort from the next step on. Rejects if Claude Code refuses. */
  use(choice: Choice): Promise<void>;
  /** Resolves once the process is gone. Never rejects. */
  close(): Promise<void>;
}

export type StartSession = (agent: Agent, emit: (event: SessionEvent) => void) => AgentSession;

type Live = { id: string; session: AgentSession; busy: boolean };

type Parts = {
  agents: AgentStore;
  messages: MessageStore;
  startSession: StartSession;
  /** Ends agents of this project that an earlier run of the app left behind. */
  endLeftovers: (project: string) => Promise<void>;
  /** Whether Claude Code's own record of the session has this message. */
  wasReceived: (agent: Agent, messageId: string) => Promise<boolean>;
  /** Takes what a session tells about Claude Code itself. */
  learn: (agent: string, event: Learned) => void;
  /** How many sessions may be open at once. */
  limit: number;
};

/** Decides which agents run, and gets every message to its agent exactly once. */
export class AgentRunner {
  /** Set while Claude's usage limit is reached. Claude doesn't always say when it ends. */
  usageLimit: { resetsAt: number | undefined } | undefined;
  readonly #parts: Parts;
  #isShutDown = false;
  #isOnHold = false;
  readonly #live = new Map<string, Live>();
  /** Old processes that are still shutting down. They still use memory and their session. */
  readonly #ending = new Map<string, Promise<void>>();
  readonly #queue = new Set<string>();
  readonly #retried = new Set<string>();
  /** Messages from the owner that each agent has read but not answered. */
  readonly #unanswered = new Map<string, Message[]>();

  constructor(parts: Parts) { this.#parts = parts; }

  /** Call after saving a message for an agent. */
  wake(id: string, now = false): void {
    if (this.#isShutDown) return;
    const agent = this.#parts.agents.get(id);
    if (agent.state === 'paused' || agent.state === 'stopped' || agent.state === 'failed') return;
    const live = this.#live.get(id);
    if (live) return this.#deliver(live, now);
    if (!agent.midWork && this.#parts.messages.toDeliver(id).length === 0) return;
    this.#queue.add(id);
    this.#fill();
  }

  async pause(id: string): Promise<void> {
    const { state } = this.#parts.agents.get(id);
    if (state === 'stopped' || state === 'failed') return;
    await this.#end(id, 'paused');
  }

  /** Resolves once no process of this agent is left. */
  async stop(id: string): Promise<void> {
    await this.#end(id, 'stopped');
    await this.#ending.get(id);
  }

  /** Nobody waits for answers in this chat any more. */
  forgetChat(chat: string): void {
    for (const [agent, asked] of this.#unanswered) this.#unanswered.set(agent, asked.filter((message) => message.chat !== chat));
  }

  async use(id: string, choice: Choice): Promise<void> {
    const { agents } = this.#parts;
    const { model, effort } = agents.get(id);
    // Saved first, so that a session that is just starting has it too.
    agents.setChoice(id, choice);
    try { await this.#live.get(id)?.session.use(choice); }
    catch (error) { agents.setChoice(id, { model, effort }); throw error; }
  }

  /** Empties the agent's memory. If it was at work, it goes on in a new session. */
  async clear(id: string): Promise<void> {
    const { agents } = this.#parts;
    while (this.#ending.has(id)) await this.#ending.get(id);
    const live = this.#live.get(id);
    if (live) await this.#close(live, () => agents.forgetSession(id));
    else agents.forgetSession(id);
    const { state, problem } = agents.get(id);
    if (live && state === 'failed') throw new Error(problem ?? 'Its memory could not be cleared');
    this.wake(id);
  }

  resume(id: string): void {
    const agent = this.#parts.agents.get(id);
    if (agent.state !== 'paused' && agent.state !== 'failed') return;
    this.usageLimit = undefined;
    this.#retried.delete(id);
    this.#parts.agents.setState(id, agent.midWork ? 'working' : 'idle');
    if (this.#parts.messages.unconfirmed(id).length === 0) return this.wake(id);
    // Docker went away before we could find out whether the agent got these.
    void this.#checkUnconfirmed(id).then(() => this.wake(id), (error) => this.#parts.agents.fail(id, reasonOf(error)));
  }

  /** While on hold, for example because Docker is still starting, messages wait and nothing starts. */
  hold(isOnHold: boolean): void {
    this.#isOnHold = isOnHold;
    this.#fill();
  }

  /** Ends every session because the app is closing. Agents keep their state for the next start. */
  async shutDown(): Promise<void> {
    this.#isShutDown = true;
    this.#queue.clear();
    for (const live of [...this.#live.values()]) void this.#close(live);
    await Promise.all(this.#ending.values());
  }

  /** Call once when the app starts. Nothing that was running starts by itself. */
  async recover(): Promise<void> {
    const { agents, messages, endLeftovers } = this.#parts;
    const known = agents.all().filter((agent) => agent.state !== 'stopped');
    // Paused before anything else, so that nothing can start while we look.
    for (const { id, state } of known) {
      const waiting = messages.toDeliver(id).length + messages.unconfirmed(id).length > 0;
      // Someone the owner wrote to since the app started may go on as soon as Docker runs.
      const isAwaited = this.#queue.has(id) && state !== 'working';
      if (state === 'working' || (state !== 'failed' && waiting && !isAwaited)) {
        this.#queue.delete(id);
        agents.setState(id, 'paused');
      }
    }
    // After a crash, agents keep working without us. They must be gone before anyone looks at what they read.
    for (const project of new Set(agents.all().map((agent) => agent.project))) await endLeftovers(project);
    for (const { id } of known) await this.#checkUnconfirmed(id);
  }

  async #end(id: string, state: 'paused' | 'stopped' | 'failed'): Promise<void> {
    this.#parts.agents.setState(id, state);
    this.#queue.delete(id);
    const live = this.#live.get(id);
    if (live) await this.#close(live);
  }

  /** Starts queued agents while there is room, and closes idle ones to make room. */
  #fill(): void {
    if (this.#isShutDown || this.#isOnHold) return;
    for (const id of [...this.#queue]) {
      if (this.#live.size + this.#ending.size >= this.#parts.limit) break;
      if (this.#ending.has(id)) continue;
      this.#queue.delete(id);
      this.#start(id);
    }
    const stillNeeded = this.#queue.size - this.#ending.size;
    if (stillNeeded <= 0) return;
    const idle = [...this.#live.values()].filter((live) => !live.busy);
    for (const live of idle.slice(0, stillNeeded)) void this.#close(live);
  }

  #start(id: string): void {
    const { agents, startSession } = this.#parts;
    const agent = agents.get(id);
    let live: Live | undefined;
    const session = startSession(agent, (event) => {
      // Ignore anything a session says after we have let go of it.
      if (live && this.#live.get(id) === live) this.#on(live, event);
    });
    live = { id, session, busy: true };
    this.#live.set(id, live);
    agents.setState(id, 'working');
    // Its memory may be gone while it was at work, so what it has read counts too.
    if (agent.midWork && (agent.sessionId || this.#parts.messages.hasRead(id))) session.carryOn();
    this.#deliver(live, false);
  }

  #deliver(live: Live, now: boolean): void {
    const { agents, messages } = this.#parts;
    for (const message of messages.toDeliver(live.id)) {
      // Marked first: after a crash we check with Claude Code instead of guessing.
      messages.markHandedOver(message.id);
      live.session.send(message, now);
      live.busy = true;
      agents.setState(live.id, 'working');
    }
  }

  #on(live: Live, event: SessionEvent): void {
    const { agents, messages } = this.#parts;
    switch (event.type) {
      case 'started': return agents.setSession(live.id, event.sessionId);
      case 'read': {
        if (!messages.confirmRead(event.messageId)) return;
        const message = messages.get(event.messageId);
        if (message?.from === 'owner') this.#unanswered.set(live.id, [...(this.#unanswered.get(live.id) ?? []), message]);
        return;
      }
      case 'turn-ended': {
        this.#retried.delete(live.id);
        this.#answerOwner(live, event.text);
        if (messages.unconfirmed(live.id).length > 0) return; // It is about to read these.
        live.busy = false;
        agents.setState(live.id, 'idle');
        return this.#fill();
      }
      case 'used': return agents.setUsed(live.id, { read: event.read, written: event.written, cost: event.cost ?? 0 });
      case 'model': return agents.setModelUsed(live.id, event.model);
      case 'context': agents.setContext(live.id, event.used, event.max); return this.#parts.learn(live.id, event);
      case 'offers': case 'limits': case 'tools': return this.#parts.learn(live.id, event);
      case 'usage-limit': {
        this.usageLimit = { resetsAt: event.resetsAt };
        for (const id of [...this.#live.keys(), ...this.#queue]) void this.pause(id);
        return;
      }
      case 'problem': return void this.#trouble(live, event.reason, event.canRetry);
      case 'closed': return void this.#trouble(live, event.reason, true);
    }
  }

  /** The owner always gets an answer: the agent's message, or else its own final words. */
  #answerOwner(live: Live, text: string): void {
    const { messages } = this.#parts;
    const chats = Map.groupBy(this.#unanswered.get(live.id) ?? [], (message) => message.chat);
    this.#unanswered.delete(live.id);
    for (const [chat, asked] of chats) {
      if (!messages.hasAnswered(live.id, asked.at(-1)!) && text.trim()) messages.save({ id: randomUUID(), chat, from: live.id, to: 'owner', text: text.trim() });
    }
  }

  /** The session broke or ended without us asking. Try once more, then give up and tell the owner. */
  async #trouble(live: Live, reason: string, canRetry: boolean): Promise<void> {
    const giveUp = !canRetry || this.#retried.has(live.id);
    // An idle agent has nothing to retry. It starts again with its next message.
    if (live.busy && giveUp) this.#parts.agents.fail(live.id, reason);
    else if (live.busy) this.#retried.add(live.id);
    await this.#close(live);
    if (live.busy && !giveUp) this.wake(live.id);
  }

  /** Never rejects: a problem is shown on the agent instead. `last` runs before the agent can start again. */
  #close(live: Live, last?: () => void): Promise<void> {
    this.#live.delete(live.id);
    const ending = live.session.close()
      .then(() => this.#checkUnconfirmed(live.id))
      .then(last)
      .catch((error) => { if (this.#parts.agents.get(live.id).state !== 'stopped') this.#parts.agents.fail(live.id, reasonOf(error)); })
      .finally(() => { this.#ending.delete(live.id); this.#fill(); });
    this.#ending.set(live.id, ending);
    return ending;
  }

  /** Messages we handed over without hearing back: did the agent get them or not? */
  async #checkUnconfirmed(id: string): Promise<void> {
    const { agents, messages, wasReceived } = this.#parts;
    for (const message of messages.unconfirmed(id)) {
      if (await wasReceived(agents.get(id), message.id)) messages.confirmRead(message.id);
      else messages.returnToQueue(message.id);
    }
  }
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
