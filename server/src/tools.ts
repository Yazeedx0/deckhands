import { randomUUID } from 'node:crypto';
import { tool, type SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { ActivityLog } from './activity.ts';
import type { Agent, AgentStore } from './agents.ts';
import type { AttentionList } from './attention.ts';
import type { BlockerStore } from './blockers.ts';
import { afterCommit, transaction, type Database } from './database.ts';
import { MAIN_AGENT } from './mentions.ts';
import type { MessageStore } from './messages.ts';
import { mainAgentOf, type TaskEngine } from './tasks.ts';

export type PullRequestDescription = { title: string; summary: string; readFirst: { file: string; reason: string }[] };

/** Each answer is told to the agent that asked. */
export interface DeliveryTools {
  submit(task: string, description: PullRequestDescription): Promise<string>;
  addCommits(task: string): Promise<string>;
  review(agent: string, commit: string, agreed: boolean, notes: string): Promise<string>;
}

type Parts = {
  db: Database;
  agents: AgentStore;
  messages: MessageStore;
  blockers: BlockerStore;
  attention: AttentionList;
  activity: ActivityLog;
  tasks: TaskEngine;
  delivery: DeliveryTools;
  wake: (agent: string) => void;
  pause: (agent: string) => Promise<void>;
  /** How many messages two agents may exchange without a commit or a word from the owner. */
  circleLimit: number;
};

const plan = z.object({
  what: z.string().describe('What will be built'),
  why: z.string().describe('Why this approach, and what else was considered'),
  risks: z.string().describe('What could go wrong'),
  doneWhen: z.string().describe('How the owner can tell it is finished'),
  size: z.string().describe('Expected size, such as "about 250 lines". Suggest splitting work over 400 lines'),
  later: z.array(z.string()).optional().describe('If you split the work: the tasks that should follow this one, each as a short request'),
});
const member = {
  name: z.string().describe('Short name used after an @, such as backend'),
  job: z.string().describe('What this agent does'),
  reviewer: z.boolean().describe('Whether it must agree before the PR opens'),
};
const prompt = z.object({
  job: z.string().describe('Its part of the plan, precise enough to work from alone, with any contract it shares with others'),
  files: z.string().describe('The files it owns'),
  workWith: z.string().describe('Who it works with, and when to message them'),
  doneWhen: z.string().describe('How it knows it is finished'),
});
const taskId = z.string().describe('The task, as given in "chat" of the messages about it');

/** What agents can do in the app. Each set is tied to one agent, so none can act as another. */
export class AgentTools {
  readonly #parts: Parts;
  constructor(parts: Parts) { this.#parts = parts; }

  // The SDK types each tool by its own inputs, so a mixed list needs `any`.
  for(agent: Agent): SdkMcpToolDefinition<any>[] {
    if (agent.task === null) return [...this.#everyone(agent, { chat: taskId }), ...this.#mainOnly(agent)];
    // Tools can't be added to a running session, and the owner can ask for a review at any time.
    return [...this.#everyone(agent, {}), this.#review(agent)];
  }

  /** The main agent works on several tasks, so it names the chat. Others only have their own. */
  #everyone(agent: Agent, extra: { chat?: typeof taskId }): SdkMcpToolDefinition<any>[] {
    const chatOf = (input: { chat?: string | undefined }) => this.#chat(agent, input.chat);
    return [
      tool('send_message', 'Send a chat message to a teammate or the owner. The owner sees every message. Use it to answer the owner, hand over work, and ask or report something. Write only what the reader needs.',
        { ...extra, to: z.string().describe('"owner", "main", or a teammate\'s name'), text: z.string().min(1) },
        (input) => answer(() => {
          const chat = chatOf(input);
          const to = this.#find(agent, chat, input.to);
          this.#send(chat, agent.id, to, input.text);
          return this.#stopCircles(chat, agent.id, to)
            ? 'Sent. You two have exchanged many messages without a commit, so the owner was asked to step in. Stop here.'
            : 'Sent.';
        })),
      tool('report_blocked', 'Tell everyone that you can\'t continue because of someone else. They get your reason as a message. Do other work if you can, or end your turn. You will get a message when it is solved.',
        { ...extra, by: z.string().describe('Who you are waiting for: "owner", "main", or a teammate\'s name'), reason: z.string().min(1).describe('What you need from them') },
        (input) => answer(() => {
          const chat = chatOf(input);
          const by = this.#find(agent, chat, input.by);
          const main = mainAgentOf(agent.project);
          transaction(this.#parts.db, () => {
            this.#parts.blockers.report({ task: chat, blocked: agent.id, by, reason: input.reason });
            this.#send(chat, agent.id, by, `I'm blocked and need you: ${input.reason}`, 'blocked:');
            if (by !== main && agent.id !== main) this.#send(chat, agent.id, main, `I'm blocked by ${nameOf(by)}: ${input.reason}`, 'blocked:');
            this.#checkLoop(chat);
          });
          return 'Reported.';
        })),
      tool('resolve_blocked', 'Say that you can continue after report_blocked.',
        { ...extra, by: z.string().describe('Who you were waiting for') },
        (input) => answer(() => {
          const chat = chatOf(input);
          const by = this.#find(agent, chat, input.by);
          if (!this.#parts.blockers.resolve(chat, agent.id, by)) throw new Error(`You were not blocked by ${input.by}`);
          this.#checkLoop(chat);
          return 'Cleared.';
        })),
      tool('task_info', 'See the plan, the team, who is blocked, and the latest messages.', { ...extra },
        (input) => answer(() => this.#describe(agent, chatOf(input)))),
    ];
  }

  #mainOnly(agent: Agent): SdkMcpToolDefinition<any>[] {
    const { tasks, delivery } = this.#parts;
    const own = (id: string) => this.#chat(agent, id);
    return [
      tool('propose_plan_and_team', 'Show the owner your plan and suggested team. Nothing starts until the owner approves. Call it again to change the proposal. Suggest as few agents as the work needs.',
        { task: taskId, plan, team: z.array(z.object(member)) },
        (input) => answer(() => { tasks.proposePlan(own(input.task), input.plan, input.team); return 'The owner sees your plan. End your turn and wait for the answer.'; })),
      tool('write_agent_prompt', 'Write the prompt for one agent of the approved team. The owner can edit it before the agent starts.',
        { task: taskId, name: member.name, prompt },
        (input) => answer(() => { tasks.writePrompt(own(input.task), input.name, input.prompt); return 'Saved.'; })),
      tool('create_agent', 'Create one more agent and start it. This works right away up to the maximum the owner set. Beyond that, the owner is asked.',
        { task: taskId, ...member, prompt },
        (input) => answer(() => {
          const { task, prompt: text, ...rest } = input;
          return tasks.createAgent(own(task), rest, text) === 'started'
            ? `${rest.name} has started.`
            : 'The team is at the owner\'s maximum, so the owner was asked. Continue without this agent until you hear back.';
        })),
      tool('submit_for_pr', 'Call when the team\'s work is combined and committed on your branch for this task. The app runs the checks and opens the PR. You get a message with the result.',
        {
          task: taskId, title: z.string(), summary: z.string().describe('At most three short lines: what changed and why'),
          readFirst: z.array(z.object({ file: z.string(), reason: z.string().describe('A few words') }))
            .describe('The files that matter most, in the order that makes the change easiest to understand'),
        },
        (input) => answer(() => { const { task, ...description } = input; return delivery.submit(own(task), description); })),
      tool('add_commits_to_pr', 'Add the new commits on your branch to the open PR. The app runs the checks first. You get a message with the result.',
        { task: taskId }, (input) => answer(() => delivery.addCommits(own(input.task)))),
    ];
  }

  #review(agent: Agent): SdkMcpToolDefinition<any> {
    return tool('record_review', 'Record your review of one exact commit of the combined branch. Only for agents that must agree before the PR opens.',
      { commit: z.string().regex(/^[0-9a-f]{40}$/, 'Use the full commit ID'), agreed: z.boolean(), notes: z.string().describe('What you tested and what you found') },
      (input) => answer(() => this.#parts.delivery.review(agent.id, input.commit, input.agreed, input.notes)));
  }

  /** The chat an agent means, if it is one of its own. */
  #chat(agent: Agent, chat: string | undefined): string {
    if (agent.task !== null) return agent.task;
    if (chat === agent.project) return chat;
    if (!chat || this.#parts.tasks.get(chat).project !== agent.project) throw new Error(`${chat} is not a task in this project`);
    return chat;
  }

  #find(agent: Agent, chat: string, name: string): string {
    const team = chat === agent.project ? [] : this.#parts.agents.inTask(chat).filter((a) => a.state !== 'stopped');
    const people = new Map([['owner', 'owner'], [MAIN_AGENT, mainAgentOf(agent.project)], ...team.map((a) => [a.name, a.id] as const)]);
    people.delete(agent.name);
    const found = people.get(name.trim().replace(/^@/, '').toLowerCase());
    if (!found) throw new Error(`There is no ${name} here. You can reach: ${[...people.keys()].join(', ')}`);
    return found;
  }

  /** mark: the start of the message's ID, for messages the screen shows differently. */
  #send(chat: string, from: string, to: string, text: string, mark = ''): void {
    this.#parts.messages.save({ id: mark + randomUUID(), chat, from, to, text });
    if (to !== 'owner') afterCommit(this.#parts.db, () => this.#parts.wake(to));
  }

  #checkLoop(chat: string): void {
    const loop = this.#parts.blockers.loop(chat);
    if (loop) this.#parts.attention.raise('blocked-loop', chat, { agents: loop });
    else this.#parts.attention.clear('blocked-loop', chat);
  }

  /** Two agents that only talk are not getting anywhere. Pauses them and asks the owner. */
  #stopCircles(chat: string, a: string, b: string): boolean {
    if (b === 'owner') return false;
    const { messages, activity, attention, pause, circleLimit } = this.#parts;
    const all = messages.inChat(chat);
    // Messages are compared by their order, because several can share a millisecond.
    const lastWord = all.findLast((m) => m.from === 'owner')?.seq ?? 0;
    const progress = [
      activity.lastCommit([a, b]),
      attention.lastCleared('going-in-circles', chat),
    ].reduce<string>((latest, at) => (at && at > latest ? at : latest), '');
    const between = all.filter((m) => m.seq > lastWord && m.createdAt > progress && ((m.from === a && m.to === b) || (m.from === b && m.to === a)));
    if (between.length < circleLimit) return false;
    attention.raise('going-in-circles', chat, { agents: [a, b] });
    void pause(a);
    void pause(b);
    return true;
  }

  #describe(agent: Agent, chat: string): string {
    const { agents, blockers, messages, tasks } = this.#parts;
    const recent = messages.inChat(chat).slice(-20).map((m) => `${nameOf(m.from)} to ${nameOf(m.to)}: ${m.text}`);
    if (chat === agent.project) return `Latest messages:\n${recent.join('\n')}`;
    const task = tasks.get(chat);
    return [
      `Task: ${task.title} (${task.state})`,
      `Plan: ${task.plan ? JSON.stringify(task.plan) : 'none yet'}`,
      `Team (at most ${task.maxAgents}): ${agents.inTask(chat).map((a) => `${a.name} (${a.job}, ${a.state}${a.reviewer ? ', must agree' : ''})`).join('; ') || 'none'}`,
      `Blocked: ${blockers.open(chat).map((b) => `${nameOf(b.blocked)} by ${nameOf(b.by)}: ${b.reason}`).join('; ') || 'nobody'}`,
      `Latest messages:\n${recent.join('\n')}`,
    ].join('\n\n');
  }
}

const nameOf = (id: string) => id.split('/').at(-1)!;

/** Problems go back to the agent as text, so it can correct itself. */
async function answer(work: () => string | Promise<string>) {
  try { return { content: [{ type: 'text' as const, text: await work() }] }; }
  catch (error) { return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }] }; }
}
