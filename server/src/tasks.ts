import { randomBytes, randomUUID } from 'node:crypto';
import type { AgentStore, Agent, Choice } from './agents.ts';
import { afterCommit, transaction, type Database } from './database.ts';
import type { EventLog } from './events.ts';
import { MAIN_AGENT } from './mentions.ts';
import type { MessageStore } from './messages.ts';

export type Plan = { what: string; why: string; risks: string; doneWhen: string; size: string; /** Tasks that should follow this one. */ later?: string[] | undefined };
/** reviewer: must agree before the PR opens. Without a model or effort, it gets those of the main agent. */
export type TeamMember = Partial<Choice> & { name: string; job: string; reviewer: boolean };
export type Prompt = { job: string; files: string; workWith: string; doneWhen: string };
export type PromptVersion = Prompt & { version: number; author: 'main' | 'owner' };
export type TaskState =
  | 'planning' | 'plan-ready' | 'writing-prompts' | 'prompts-ready' | 'working' | 'in-review' | 'merged' | 'cancelled';
export type Task = {
  id: string; project: string; title: string; state: TaskState;
  plan: Plan | null; /** Counts proposals, so that only the plan the owner saw can be approved. */ planVersion: number;
  proposedTeam: TeamMember[]; maxAgents: number;
};
/** From the owner's approval until the PR opens. */
export const BEING_BUILT: readonly TaskState[] = ['writing-prompts', 'prompts-ready', 'working'];
export type AgentRequest = TeamMember & { prompt: Prompt };

type Parts = {
  events: EventLog;
  agents: AgentStore;
  messages: MessageStore;
  /** Throws if Claude Code doesn't offer this model or effort. */
  checkChoice?: (choice: Choice) => void;
  /** Tells the runner that an agent has something to read. */
  wake: (agent: string) => void;
};

/** Readable, unique, and safe in paths and branch names. */
export function newId(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-+|-+$/g, '') || 'work';
  return `${slug}-${randomBytes(3).toString('hex')}`;
}

export const mainAgentOf = (project: string) => `${project}/${MAIN_AGENT}`;

const promptText = (prompt: Prompt, plan: Plan) => `Your job: ${prompt.job}
Your files: ${prompt.files}
Work with: ${prompt.workWith}
Done when: ${prompt.doneWhen}

The plan the owner approved:
What: ${plan.what}
Why: ${plan.why}
Risks: ${plan.risks}
Done when: ${plan.doneWhen}`;

/** Takes one task from the owner's request to a working team. */
export class TaskEngine {
  readonly #db: Database;
  readonly #parts: Parts;
  constructor(db: Database, parts: Parts) { this.#db = db; this.#parts = parts; }

  get(id: string): Task {
    const row = this.#db.prepare(
      `SELECT id, project, title, state, plan, plan_version AS planVersion, proposed_team AS proposedTeam, max_agents AS maxAgents FROM tasks WHERE id = ?`,
    ).get(id) as (Omit<Task, 'plan' | 'proposedTeam'> & { plan: string | null; proposedTeam: string }) | undefined;
    if (!row) throw new Error(`There is no task ${id}`);
    return { ...row, plan: row.plan === null ? null : JSON.parse(row.plan), proposedTeam: JSON.parse(row.proposedTeam) };
  }

  /** False once the owner has deleted it. Work that was still running for it then has nowhere to go. */
  has(id: string): boolean { return this.#db.prepare('SELECT 1 FROM tasks WHERE id = ?').get(id) !== undefined; }

  /** Removes the task with its chat, its agents, and all that they did. Its agents must be stopped first. */
  delete(id: string): void {
    transaction(this.#db, () => {
      for (const statement of ALL_OF_A_TASK) this.#db.prepare(statement).run(id);
      this.#parts.events.publish('tasks', {});
    });
  }

  all(): Task[] {
    return this.#db.prepare('SELECT id FROM tasks ORDER BY rowid').all().map((row) => this.get(row.id as string));
  }

  start(project: string, title: string, request: string, id = newId(title)): Task {
    return this.#change(id, () => {
      this.#db.prepare(`INSERT INTO tasks (id, project, title, state, created_at) VALUES (?, ?, ?, 'planning', ?)`)
        .run(id, project, title, new Date().toISOString());
      this.#tellMain(id, request, 'owner');
    });
  }

  /** From the main agent. Can be repeated until the owner approves. */
  proposePlan(id: string, plan: Plan, team: TeamMember[]): Task {
    this.#expect(id, ['planning', 'plan-ready'], 'The plan is already approved');
    checkTeam(team);
    return this.#change(id, () => {
      this.#db.prepare(`UPDATE tasks SET state = 'plan-ready', plan = ?, plan_version = plan_version + 1, proposed_team = ? WHERE id = ?`)
        .run(JSON.stringify(plan), JSON.stringify(team), id);
    });
  }

  /** From the owner, with the team as they edited it. */
  approvePlan(id: string, { team, maxAgents, version }: { team: TeamMember[]; maxAgents: number; version?: number }): Task {
    const task = this.#expect(id, ['plan-ready'], 'There is no plan waiting for approval');
    if (version !== undefined && version !== task.planVersion) throw new Error('Main changed the plan a moment ago. Look at the new one before you approve it');
    const members = checkTeam(team);
    for (const member of members) this.#parts.checkChoice?.(this.#choiceFor(task.project, member));
    if (maxAgents < members.length) throw new Error(`The maximum (${maxAgents}) is smaller than the team (${members.length})`);
    return this.#change(id, () => {
      this.#db.prepare('UPDATE tasks SET max_agents = ? WHERE id = ?').run(maxAgents, id);
      for (const member of members) this.#create(task, member);
      if (members.length === 0) {
        this.#setState(id, 'working');
        this.#tellMain(id, 'The owner approved the plan without a team. Do the work yourself.');
      } else {
        this.#setState(id, 'writing-prompts');
        this.#tellMain(id, `The owner approved the plan. Write a prompt for each of these agents:\n${
          members.map((m) => `- ${m.name}: ${m.job}${m.reviewer ? ' (must agree before the PR)' : ''}`).join('\n')}`);
      }
    });
  }

  /** From the main agent. */
  writePrompt(id: string, name: string, prompt: Prompt): void {
    this.#expect(id, ['writing-prompts', 'prompts-ready'], 'Prompts can only be written after the plan is approved and before agents start');
    this.#savePrompt(id, name, prompt, 'main');
  }

  /** From the owner. */
  editPrompt(id: string, name: string, prompt: Prompt): void { this.#savePrompt(id, name, prompt, 'owner'); }

  promptVersions(id: string, name: string): PromptVersion[] {
    return this.#db.prepare('SELECT version, author, prompt FROM prompts WHERE agent = ? ORDER BY version')
      .all(`${id}/${name}`)
      .map((row) => ({ version: row.version, author: row.author, ...JSON.parse(row.prompt as string) })) as PromptVersion[];
  }

  /** Agents whose prompt is ready and who wait for the owner to start them. */
  toStart(id: string): string[] {
    if (!CAN_START.includes(this.get(id).state)) return [];
    return this.#parts.agents.inTask(id)
      .filter((agent) => agent.state !== 'stopped' && !this.#wasStarted(agent) && this.promptVersions(id, agent.name).length > 0)
      .map((agent) => agent.name);
  }

  /** Starts the named agents, or everyone who is ready. Agents already started are left alone. */
  startAgents(id: string, names?: string[]): void {
    const task = this.#expect(id, CAN_START, 'The prompts are not ready yet');
    this.#change(id, () => {
      for (const name of this.toStart(id)) {
        if (names && !names.includes(name)) continue;
        const agent = `${id}/${name}`;
        this.#send(id, mainAgentOf(task.project), agent, promptText(this.promptVersions(id, name).at(-1)!, task.plan!), startId(agent));
      }
      if (task.state === 'prompts-ready') this.#setState(id, 'working');
    });
  }

  /** From the main agent. Starts right away if the owner's maximum allows it. */
  createAgent(id: string, member: TeamMember, prompt: Prompt): 'started' | 'waiting-for-owner' {
    const task = this.#expect(id, ['writing-prompts', 'prompts-ready', 'working', 'in-review'], 'Agents can only be added after the plan is approved');
    const [checked] = checkTeam([member]) as [TeamMember];
    const team = this.#parts.agents.inTask(id);
    if (team.some((agent) => agent.name === checked.name)) throw new Error(`The name ${checked.name} is already used in this team`);
    const hasRoom = team.filter((agent) => agent.state !== 'stopped').length < task.maxAgents;
    this.#change(id, () => {
      if (hasRoom) return this.#createAndStart(task, checked, prompt);
      this.#db.prepare('INSERT INTO agent_requests (task, name, member, prompt) VALUES (?, ?, ?, ?)')
        .run(id, checked.name, JSON.stringify(checked), JSON.stringify(prompt));
    });
    return hasRoom ? 'started' : 'waiting-for-owner';
  }

  /** Agents the main agent wants beyond the maximum. */
  agentRequests(id: string): AgentRequest[] {
    return this.#db.prepare('SELECT member, prompt FROM agent_requests WHERE task = ? AND answer IS NULL ORDER BY rowid')
      .all(id)
      .map((row) => ({ ...JSON.parse(row.member as string), prompt: JSON.parse(row.prompt as string) }));
  }

  answerAgentRequest(id: string, name: string, yes: boolean): void {
    const request = this.agentRequests(id).find((r) => r.name === name);
    if (!request) throw new Error(`There is no open request for ${name}`);
    const { prompt, ...member } = request;
    this.#change(id, () => {
      this.#db.prepare('UPDATE agent_requests SET answer = ? WHERE task = ? AND name = ? AND answer IS NULL').run(yes ? 'yes' : 'no', id, name);
      if (!yes) return this.#tellMain(id, `The owner said no to adding ${name}. Continue with the current team.`);
      this.#raiseMaximum(id);
      this.#createAndStart(this.get(id), member, prompt);
      this.#tellMain(id, `The owner said yes to ${name}. It has started.`);
    });
  }

  /** From the owner: the main agent decides the details and writes the prompt. */
  askForAgent(id: string, description: string): void {
    this.#expect(id, ['writing-prompts', 'prompts-ready', 'working', 'in-review'], 'Agents can only be added after the plan is approved');
    this.#change(id, () => {
      this.#raiseMaximum(id);
      this.#tellMain(id, `The owner wants one more agent. Create it now: ${description}`);
    });
  }

  /** A message from the app itself to the main agent. */
  tellMain(id: string, text: string): void { transaction(this.#db, () => this.#tellMain(id, text)); }

  /** A message from the app itself to any agent. */
  tell(id: string, agent: string, text: string): void { transaction(this.#db, () => this.#send(id, 'app', agent, text)); }

  /** What an agent was asked to do, if it has read it. */
  promptReadBy(agent: string): string | undefined {
    const first = this.#parts.messages.get(startId(agent));
    if (first?.state !== 'read') return undefined;
    // The owner may have deleted that message from the chat.
    const prompt = this.promptVersions(first.chat, agent.slice(first.chat.length + 1)).at(-1);
    return first.text || (prompt && promptText(prompt, this.get(first.chat).plan!));
  }

  moveTo(id: string, state: 'in-review' | 'merged' | 'cancelled'): void { this.#change(id, () => this.#setState(id, state)); }

  #createAndStart(task: Task, member: TeamMember, prompt: Prompt): void {
    const agent = this.#create(task, member);
    this.#addVersion(agent.id, prompt, 'main');
    this.#send(task.id, mainAgentOf(task.project), agent.id, promptText(prompt, task.plan!), startId(agent.id));
  }

  /** What the owner left open is as it is for main. Another model may not have main's effort. */
  #choiceFor(project: string, { model, effort }: TeamMember): Choice {
    const main = this.#parts.agents.all().find((agent) => agent.id === mainAgentOf(project));
    return { model: (model === undefined ? main?.model : model) ?? null, effort: (effort === undefined && model === undefined ? main?.effort : effort) ?? null };
  }

  #create(task: Task, member: TeamMember): Agent {
    const { name, job, reviewer } = member;
    return this.#parts.agents.create({
      id: `${task.id}/${name}`, project: task.project, task: task.id, name, job, reviewer, ...this.#choiceFor(task.project, member),
    });
  }

  #savePrompt(id: string, name: string, prompt: Prompt, author: 'main' | 'owner'): void {
    const agent = this.#parts.agents.inTask(id).find((a) => a.name === name);
    if (!agent) throw new Error(`There is no agent ${name} in this task`);
    if (this.#wasStarted(agent)) throw new Error(`${name} has already started. Send it a message instead`);
    this.#change(id, () => {
      this.#addVersion(agent.id, prompt, author);
      const ready = this.#parts.agents.inTask(id).every((a) => this.promptVersions(id, a.name).length > 0);
      if (ready && this.get(id).state === 'writing-prompts') this.#setState(id, 'prompts-ready');
    });
  }

  #addVersion(agent: string, prompt: Prompt, author: 'main' | 'owner'): void {
    this.#db.prepare(
      `INSERT INTO prompts (agent, version, author, prompt, at)
       SELECT ?1, ifnull(max(version), 0) + 1, ?2, ?3, ?4 FROM prompts WHERE agent = ?1`,
    ).run(agent, author, JSON.stringify(prompt), new Date().toISOString());
  }

  #wasStarted(agent: Agent): boolean { return this.#parts.messages.get(startId(agent.id)) !== undefined; }

  #raiseMaximum(id: string): void { this.#db.prepare('UPDATE tasks SET max_agents = max_agents + 1 WHERE id = ?').run(id); }

  #setState(id: string, state: TaskState): void { this.#db.prepare('UPDATE tasks SET state = ? WHERE id = ?').run(state, id); }

  #tellMain(id: string, text: string, from = 'app'): void {
    this.#send(id, from, mainAgentOf(this.get(id).project), text);
  }

  #send(chat: string, from: string, to: string, text: string, id: string = randomUUID()): void {
    this.#parts.messages.save({ id, chat, from, to, text });
    afterCommit(this.#db, () => this.#parts.wake(to));
  }

  #expect(id: string, states: TaskState[], problem: string): Task {
    const task = this.get(id);
    if (!states.includes(task.state)) throw new Error(problem);
    return task;
  }

  #change(id: string, save: () => void): Task {
    return transaction(this.#db, () => {
      save();
      const task = this.get(id);
      this.#parts.events.publish('task', { ...task, agentRequests: this.agentRequests(id) });
      return task;
    });
  }
}

const OF_ITS_AGENTS = 'agent IN (SELECT id FROM agents WHERE task = ?1)';
/** Children first. */
const ALL_OF_A_TASK = [
  ...['agent_requests', 'deliveries', 'check_runs', 'reviews', 'pull_requests', 'handled_on_github', 'blockers'].map((table) => `DELETE FROM ${table} WHERE task = ?1`),
  `DELETE FROM prompts WHERE ${OF_ITS_AGENTS}`,
  `DELETE FROM activity WHERE ${OF_ITS_AGENTS}`,
  `DELETE FROM claude_info WHERE substr(about, instr(about, ' ') + 1) IN (SELECT id FROM agents WHERE task = ?1)`,
  'DELETE FROM messages WHERE chat = ?1',
  'DELETE FROM attention WHERE about = ?1',
  'DELETE FROM agents WHERE task = ?1',
  'DELETE FROM tasks WHERE id = ?1',
  // IDs end in random letters, so this only finds events about this task.
  'DELETE FROM events WHERE instr(data, ?1) > 0',
];

const CAN_START: TaskState[] = ['prompts-ready', 'working', 'in-review'];

/** The first message an agent gets has a fixed ID, so an agent can't be started twice. */
const startId = (agent: string) => `start:${agent}`;

/** Names are typed after an @ and used in branch names, so they are kept simple. */
function checkTeam(team: TeamMember[]): TeamMember[] {
  const members = team.map((member) => ({ ...member, name: member.name.trim().toLowerCase().replace(/\s+/g, '-') }));
  for (const { name } of members) {
    if (!/^[a-z][a-z0-9-]{0,30}$/.test(name)) throw new Error(`"${name}" can't be used as an agent name: use letters, numbers, and dashes`);
    if (['main', 'owner', 'app'].includes(name)) throw new Error(`The name ${name} is reserved`);
    if (members.filter((m) => m.name === name).length > 1) throw new Error(`Two agents have the name ${name}`);
  }
  return members;
}
