import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type { SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk';
import { ActivityLog, type ActivitySink } from './activity.ts';
import { AgentStore, type Agent, type Choice } from './agents.ts';
import { AttentionList } from './attention.ts';
import { BlockerStore } from './blockers.ts';
import { filePatch, mapAsMermaid, readChange, readingOrder, type Change } from './change-map.ts';
import type { ProjectCommands } from './checks.ts';
import { ClaudeInfo, type Learned } from './claude-info.ts';
import { ALWAYS_THERE, commandIn, offered, refusalOf } from './commands.ts';
import type { Containers } from './containers.ts';
import { transaction, type Database } from './database.ts';
import { Delivery, type CheckResult, type PullRequest } from './delivery.ts';
import { environmentFor } from './environment.ts';
import { EventLog } from './events.ts';
import { repositoryFrom, type GitHub } from './github.ts';
import { instructionsFor, workingCopyPath } from './instructions.ts';
import type { LocalHub } from './local-hub.ts';
import { MAIN_AGENT, recipientsOf } from './mentions.ts';
import { MessageStore, type Message } from './messages.ts';
import { needsYou } from './needs-you.ts';
import { startWhenReady } from './prepared-session.ts';
import { isLocal, ProjectStore, type Project } from './projects.ts';
import type { Repositories } from './repositories.ts';
import { AgentRunner, type StartSession } from './runner.ts';
import { withoutSecrets, type SecretStore } from './secrets.ts';
import { suggestCommands } from './suggest-commands.ts';
import { BEING_BUILT, mainAgentOf, newId, TaskEngine, type Task } from './tasks.ts';
import { AgentTools } from './tools.ts';
import { PullRequestWatcher } from './watcher.ts';

export type SessionParts = {
  token: () => string | undefined;
  tools: (agent: Agent) => SdkMcpToolDefinition<any>[];
  instructions: (agent: Agent) => string;
  environment: (agent: Agent) => Record<string, string>;
  activity: ActivitySink;
  workingCopyOf: (agent: Agent) => string;
};
export type Sessions = { start: StartSession; endLeftovers: (project: string) => Promise<void>; wasReceived: (agent: Agent, messageId: string) => Promise<boolean>; /** Which models and commands there are. */ offers?: (agent: Agent) => Promise<Learned | undefined> };
type CheckParts = { commandsOf: (project: string) => ProjectCommands; defaultCommitOf: (project: string) => Promise<string> };

export type WorkspaceParts = {
  db: Database;
  secrets: SecretStore;
  containers: Pick<Containers, 'ensure'>;
  repositories: Pick<Repositories, 'add' | 'connect' | 'open' | 'hasCode' | 'putBack' | 'refresh' | 'workingCopy' | 'takeOut' | 'push' | 'bringIn' | 'deleteTask' | 'defaultBranch' | 'defaultCommit' | 'mergeBase' | 'authors' | 'pathOf'>;
  github: Pick<GitHub, 'open' | 'read' | 'stateOf' | 'whoAmI' | 'approvalsNeeded'>;
  /** Used in place of GitHub for a project that isn't there. */
  localHub: Pick<LocalHub, 'remoteOf' | 'take' | 'put' | 'stateOf' | 'conflicts' | 'forget'>;
  /** Reads the owner's folder. */
  inspect: (path: string) => Promise<{ remote: string; notes: string[] }>;
  makeChecks: (parts: CheckParts) => (project: string, task: string, commit: string) => Promise<CheckResult[]>;
  makeSessions: (parts: SessionParts) => Sessions;
  settings: { maxOpenAgents: number; circleLimit: number; maxTries: number; blockedMinutes: number; retryAfterMs?: number[] };
};

const IN_THE_WAY: readonly Task['state'][] = ['planning', 'plan-ready', ...BEING_BUILT];
const isPrompt = (message: Message) => message.id.startsWith('start:');
const isOver = (task: Task) => task.state === 'merged' || task.state === 'cancelled';

/** The whole app without its web server: everything the owner can see and do. */
export class Workspace {
  readonly events: EventLog;
  readonly messages: MessageStore;
  readonly tasks: TaskEngine;
  readonly activity: ActivityLog;
  readonly delivery: Delivery;
  readonly watcher: PullRequestWatcher;
  readonly #parts: WorkspaceParts;
  readonly #projects: ProjectStore;
  readonly #agents: AgentStore;
  readonly #blockers: BlockerStore;
  readonly #attention: AttentionList;
  readonly #runner: AgentRunner;
  readonly #claude: ClaudeInfo;
  readonly #sessions: Sessions;
  readonly #preparing = new Map<string, Promise<void>>();
  readonly #checkingCode = new Map<string, Promise<void>>();
  readonly #changes = new Map<string, Promise<Change>>();
  /** Never replaced, only refilled: the logs keep a reference to it. */
  readonly #secretValues: string[] = [];
  /** Agents that started with an older one still have it. */
  readonly #claudeTokens = new Set<string>();
  #whoAmI: Promise<string> | undefined;
  /** Why agents can't run at the moment, such as Docker not running. */
  #problem: string | undefined;
  #afterProblem: (() => void)[] = [];

  constructor(parts: WorkspaceParts) {
    this.#parts = parts;
    const { db, secrets, repositories, github, localHub, settings } = parts;
    const events = this.events = new EventLog(db);
    const clean = (text: string) => withoutSecrets(text, this.#secretValues);
    this.#projects = new ProjectStore(db, events);
    const agents = this.#agents = new AgentStore(db, events);
    const messages = this.messages = new MessageStore(db, events, clean);
    const blockers = this.#blockers = new BlockerStore(db, events);
    const attention = this.#attention = new AttentionList(db, events);
    const activity = this.activity = new ActivityLog(db, events, this.#secretValues);
    const claude = this.#claude = new ClaudeInfo(db, events);
    const wake = (agent: string) => this.#runner.wake(agent);
    const tasks = this.tasks = new TaskEngine(db, { events, agents, messages, wake, checkChoice: (choice) => this.#checkChoice(choice) });
    const repositoryOf = (project: string) => this.#projects.get(project).repository;
    const isOnlyLocal = (project: string) => isLocal(this.#projects.get(project));
    const delivery = this.delivery = new Delivery(db, {
      events, agents, attention, tasks,
      repositories: {
        takeOut: (...args) => repositories.takeOut(...args), bringIn: (...args) => repositories.bringIn(...args), defaultBranch: (project) => repositories.defaultBranch(project),
        // Files that make GitHub run something do nothing where there is no GitHub.
        push: (project, task, options) => repositories.push(project, task, isOnlyLocal(project) ? { ...options, allowed: options?.commit } : options),
      },
      maxTries: settings.maxTries, ...(settings.retryAfterMs && { retryAfterMs: settings.retryAfterMs }),
      runChecks: parts.makeChecks({
        commandsOf: (project) => ({ ...this.#projects.get(project), env: this.projectValues(project) }),
        defaultCommitOf: (project) => repositories.defaultCommit(project),
      }),
      github: {
        open: async (project, pullRequest) => (isOnlyLocal(project) ? { number: Math.max(0, ...this.#pullRequestsOf(project).map((p) => p.number)) + 1, url: '' } : github.open(repositoryOf(project), pullRequest)),
        stateOf: (project, number) => (isOnlyLocal(project) ? localHub.stateOf(project, this.#commitOf(project, number)) : github.stateOf(repositoryOf(project), number)),
      },
      // The PR is more important than its picture.
      describeChange: (project, commit) => this.#changeSinceMain(project, commit).then(mapAsMermaid, () => ''),
    });
    const tools = new AgentTools({
      db, agents, messages, blockers, attention, activity, tasks, delivery, wake,
      pause: (agent) => this.#runner.pause(agent), circleLimit: settings.circleLimit,
    });
    const sessions = this.#sessions = parts.makeSessions({
      // It can be saved while the app runs, and must not show up in logs from then on.
      activity, token: () => { this.#collectSecrets(); return secrets.claudeToken(); }, tools: (agent) => tools.for(agent),
      instructions: (agent) => instructionsFor(agent, this.#projects.get(agent.project), repositories.defaultBranch(agent.project)) + this.#reminderFor(agent),
      environment: (agent) => this.#environmentOf(agent),
      workingCopyOf: (agent) => (agent.task === null ? '/workspace/repo' : workingCopyPath(agent.task, agent.name)),
    });
    this.#runner = new AgentRunner({
      agents, messages, limit: settings.maxOpenAgents, learn: (agent, event) => claude.learn(agent, event), wasReceived: sessions.wasReceived, endLeftovers: sessions.endLeftovers,
      startSession: (agent, emit) => startWhenReady(this.#prepare(agent), () => sessions.start(agents.get(agent.id), emit), emit),
    });
    this.watcher = new PullRequestWatcher(db, {
      events, agents, tasks, delivery,
      repositories: { bringIn: (...args) => repositories.bringIn(...args), defaultBranch: (project) => repositories.defaultBranch(project), refresh: (project) => this.#refresh(project) },
      read: async (project, number) => {
        if (!isOnlyLocal(project)) return github.read(repositoryOf(project), number);
        const commit = this.#commitOf(project, number);
        const state = await localHub.stateOf(project, commit);
        return { state, commit, conflicts: state === 'open' && await localHub.conflicts(project, commit), checks: [], comments: [] };
      },
      owner: async (project) => {
        if (isOnlyLocal(project)) return '';
        this.#whoAmI ??= github.whoAmI().catch((error) => { this.#whoAmI = undefined; throw error; });
        return this.#whoAmI;
      },
      stop: (agent) => this.#runner.stop(agent),
    });
    this.#collectSecrets();
  }

  /** Call once when the app starts, and again if it fails because Docker isn't running. */
  async recover(): Promise<void> {
    try {
      for (const project of this.#projects.all()) if (project.state === 'ready') await this.#parts.repositories.open(project.id);
      await this.#runner.recover();
      this.activity.markCutOff();
      this.reportProblem(undefined);
      for (const project of this.#projects.all()) if (project.state === 'preparing' && !this.#preparing.has(project.id)) this.prepareProject(project.id);
      this.delivery.continueAfterRestart();
      for (const { task, project } of this.#parts.db.prepare('SELECT task, project FROM deleted_code').all()) void this.#deleteCode(project as string, task as string);
      const ready = this.#projects.all().find((project) => project.state === 'ready');
      if (ready) this.#learnOffers(ready.id);
    } catch (error) {
      this.reportProblem(error instanceof Error ? error.message : String(error));
      throw error;
    }
  }

  /** Shows the owner why no agent can run, or that they can again. */
  reportProblem(problem: string | undefined): void {
    if (problem === this.#problem) return;
    this.#problem = problem;
    this.#runner.hold(problem !== undefined);
    if (!problem) for (const go of this.#afterProblem.splice(0)) go();
    this.events.publish('tick', {});
  }

  /** Call before the app closes. */
  shutDown(): Promise<void> {
    this.delivery.shutDown();
    return this.#runner.shutDown();
  }

  async addProject(path: string): Promise<{ project: Project }> {
    const { remote, notes } = await this.#parts.inspect(path);
    const commands = await suggestCommands(path);
    const name = basename(path);
    const id = newId(name);
    const project = transaction(this.#parts.db, () => {
      this.#projects.create({ id, name, path, remote, repository: remote && repositoryFrom(remote) });
      this.#projects.setCommands(id, commands);
      const created = this.#projects.addNotes(id, notes);
      this.#agents.create({ id: mainAgentOf(id), project: id, task: null, name: MAIN_AGENT, job: 'Plans with you and leads the other agents', reviewer: false });
      return created;
    });
    this.prepareProject(id);
    return { project };
  }

  /** Makes the container and copies the code into it. Can be tried again after a failure. */
  prepareProject(id: string): void {
    const project = this.#projects.setState(id, 'preparing');
    this.#preparing.set(id, (async () => {
      try {
        if (this.#problem) await new Promise<void>((resolve) => { this.#afterProblem.push(resolve); });
        await this.#parts.containers.ensure(id);
        if (isLocal(project)) await this.#takeFolder(project);
        await this.#parts.repositories.add(id, isLocal(project) ? this.#parts.localHub.remoteOf(id) : project.remote);
        await this.#noteApprovals(id);
        this.#projects.setState(id, 'ready');
        this.#learnOffers(id);
      } catch (error) {
        this.#projects.setState(id, 'failed', error instanceof Error ? error.message : String(error));
      }
    })());
  }

  async #noteApprovals(id: string): Promise<void> {
    const project = this.#projects.get(id);
    if (isLocal(project)) return;
    const others = await this.#parts.github.approvalsNeeded(project.repository, this.#parts.repositories.defaultBranch(id)).catch(() => 0);
    if (others > 0) this.#projects.addNotes(id, [`GitHub asks for ${others} approval${others > 1 ? 's' : ''} from someone else before you can merge`]);
  }

  async #takeFolder({ id, path }: Project): Promise<void> { this.#projects.addNotes(id, (await this.#parts.localHub.take(id, path)).notes); }

  /** Brings in what is new on GitHub or in the owner's folder. */
  async #refresh(id: string): Promise<void> {
    const project = this.#projects.get(id);
    if (isLocal(project) && !await this.#moveToGitHub(project)) await this.#takeFolder(project);
    await this.#parts.repositories.refresh(id);
  }

  /** The owner may have put the project on GitHub since. An open PR in the app is finished in the app first. */
  async #moveToGitHub({ id, path }: Project): Promise<boolean> {
    if (this.tasks.all().some((task) => task.project === id && !isOver(task))) return false;
    const { remote, notes } = await this.#parts.inspect(path);
    if (!remote) return false;
    // It may still be empty there, or can't be reached.
    try { await this.#parts.repositories.connect(id, remote); } catch { return false; }
    this.#projects.moveToGitHub(id, remote, repositoryFrom(remote));
    this.#projects.addNotes(id, notes);
    await this.#noteApprovals(id);
    return true;
  }

  #pullRequestsOf(project: string): PullRequest[] { return this.tasks.all().filter((task) => task.project === project).flatMap((task) => this.delivery.pullRequest(task.id) ?? []); }

  #commitOf(project: string, number: number): string {
    const found = this.#pullRequestsOf(project).find((pullRequest) => pullRequest.number === number);
    if (!found) throw new Error(`There is no PR #${number}`);
    return found.commit;
  }

  async ready(project: string): Promise<void> { await this.#preparing.get(project); }

  setCommands(project: string, commands: { setup: string[]; checks: string[] }): Project { return this.#projects.setCommands(project, commands); }

  projectValues(project: string): Record<string, string> { return JSON.parse(this.#parts.secrets.get(`${project}-values`) ?? '{}'); }

  setProjectValues(project: string, values: Record<string, string>): void {
    this.#projects.get(project);
    for (const name of Object.keys(values)) if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`"${name}" can't be used as a name`);
    this.#parts.secrets.set(`${project}-values`, JSON.stringify(values));
    this.#collectSecrets();
  }

  /** Sends to everyone mentioned, or to nobody if one of them can't be reached. */
  sendFromOwner({ id, chat, text, now }: { id: string; chat: string; text: string; now: boolean }): void {
    const isProjectChat = this.#projects.all().some((project) => project.id === chat);
    const project = isProjectChat ? chat : this.tasks.get(chat).project;
    if (this.#projects.get(project).state !== 'ready') throw new Error('The project is not ready yet');
    const team = new Map([[MAIN_AGENT, this.#agents.get(mainAgentOf(project))], ...(isProjectChat ? [] : this.#agents.inTask(chat)).map((a) => [a.name, a] as const)]);
    const command = commandIn(text, [...this.#claude.commandsOf([...team.values()].map((a) => a.id)).map((c) => c.name), ...ALWAYS_THERE]);
    const refusal = command && refusalOf(command.name);
    if (refusal) throw new Error(refusal);
    // What follows a command is for the command, even if it names an agent.
    const { to, unknown } = recipientsOf(command ? command.for : text, [...team.keys()]);
    if (unknown.length > 0) throw new Error(`There is no agent called ${unknown.join(' or ')} in this chat`);
    for (const name of to) {
      const { state } = team.get(name)!;
      if (state === 'not-started' && name !== MAIN_AGENT) throw new Error(`${name} has not started yet`);
      if (state === 'stopped') throw new Error(`${name} was stopped`);
    }
    transaction(this.#parts.db, () => {
      for (const name of to) this.messages.save({ id: `${id}/${name}`, chat, from: 'owner', to: team.get(name)!.id, text, command: command?.text ?? null });
    });
    // The owner has settled what they were arguing about, so both may go on.
    const circling = this.#attention.open().find((a) => a.kind === 'going-in-circles' && a.about === chat)?.details.agents as string[] | undefined;
    const isSettled = circling?.some((agent) => to.some((name) => team.get(name)!.id === agent));
    if (isSettled && !this.#problem && !this.#runner.usageLimit) for (const agent of circling!) this.resume(agent);
    for (const name of to) this.#runner.wake(team.get(name)!.id, now);
  }

  async startTask(project: string, request: string): Promise<Task> {
    const checkFree = () => {
      if (this.#problem) throw new Error(this.#problem);
      if (this.#projects.get(project).state !== 'ready') throw new Error('The project is not ready yet');
      const current = this.tasks.all().find((task) => task.project === project && IN_THE_WAY.includes(task.state));
      if (current) throw new Error(`"${current.title}" is still being built. Finish or cancel it first`);
    };
    checkFree();
    const title = request.trim().split('\n')[0]!.slice(0, 80);
    if (!title) throw new Error('Say what you want to build');
    const id = newId(title);
    await this.#withCode(project);
    // Without a connection, the task starts from the code we already have.
    await this.#refresh(project).catch((error) => { if (isLocal(this.#projects.get(project))) throw error; });
    await this.#parts.repositories.workingCopy(project, id, MAIN_AGENT);
    checkFree(); // Another one may have started while we waited.
    return this.tasks.start(project, title, request, id);
  }

  async cancelTask(id: string): Promise<void> {
    if (isOver(this.tasks.get(id))) return;
    this.tasks.moveTo(id, 'cancelled');
    await Promise.all(this.#agents.inTask(id).map((agent) => this.#runner.stop(agent.id)));
    this.tasks.tellMain(id, 'The owner cancelled this task. Stop working on it.');
  }

  /**
   * The owner wants this commit, and no other, in their folder. This is what merging
   * on GitHub is for other projects, so only the owner's own request leads here.
   */
  async putIntoFolder(id: string, commit: string): Promise<void> {
    const task = this.tasks.get(id);
    const project = this.#projects.get(task.project);
    if (!isLocal(project)) throw new Error('This project is on GitHub. Merge it there');
    const pullRequest = this.delivery.pullRequest(id);
    if (!pullRequest) throw new Error('There is no PR for this task yet');
    if (isOver(task)) throw new Error(task.state === 'merged' ? 'This is already in your folder' : 'This task was cancelled');
    if (commit !== pullRequest.commit) throw new Error('There are newer commits. Look at them first');
    const put = await this.#parts.localHub.put(project.id, project.path, id, commit, task.title);
    // This sees that the work arrived and finishes the task, or tells main about the conflict.
    await this.watcher.check();
    if (put.result === 'conflicts') throw new Error(`Nothing was changed, because your folder has other changes in the same places: ${put.files.join(', ')}. Main was asked to combine both`);
  }

  /** Removes a task with its chat, its agents, and their files. A PR on GitHub stays as it is. */
  async deleteTask(id: string): Promise<void> {
    const task = this.tasks.get(id);
    if (!isOver(task)) this.tasks.moveTo(id, 'cancelled'); // Whatever still runs for it sees that it isn't wanted.
    await Promise.all(this.#agents.inTask(id).map((agent) => this.#runner.stop(agent.id)));
    if (!this.tasks.has(id)) return; // Deleted from another window at the same time.
    transaction(this.#parts.db, () => {
      this.tasks.delete(id);
      this.#runner.forgetChat(id);
      this.#parts.db.prepare('INSERT INTO deleted_code (task, project) VALUES (?, ?)').run(id, task.project);
      if (!isOver(task)) this.tasks.tell(task.project, mainAgentOf(task.project), `The owner deleted the task "${task.title}", with its chat, its plan, and all of its working copies. Stop working on it.`);
    });
    // A check that still runs uses the code. The owner doesn't have to wait for that.
    void this.delivery.settled(id).then(() => this.#deleteCode(task.project, id));
  }

  /** Without Docker, this has to wait for the next start. */
  async #deleteCode(project: string, task: string): Promise<void> {
    try {
      await this.#parts.repositories.deleteTask(project, task);
      if (isLocal(this.#projects.get(project))) await this.#parts.localHub.forget(project, task);
      this.#parts.db.prepare('DELETE FROM deleted_code WHERE task = ?').run(task);
    } catch { /* It is still in the list. */ }
  }

  /** Removes messages from every chat and inbox. An agent that has read one still remembers it. */
  deleteMessages(ids: string[]): void {
    transaction(this.#parts.db, () => {
      for (const id of ids) {
        const message = this.messages.get(id);
        if (message && isPrompt(message) && message.state === 'waiting') throw new Error(`${this.#agents.get(message.to).name} has not read its prompt yet. Stop it first if it should not start`);
      }
      const deleted = this.messages.delete(ids);
      // An answer that came from the agent's final words is in its session too.
      const activity = deleted.flatMap((message) => (message.from.includes('/') ? this.activity.deleteNotes(message.from, message.text) : []));
      if (deleted.length > 0) this.events.publish('deleted', { messages: deleted.map((message) => message.id), activity });
    });
  }

  /** Removes all messages of a chat, except those that an agent still has to read. */
  deleteChatMessages(chat: string): void {
    if (!this.#projects.all().some((project) => project.id === chat)) this.tasks.get(chat);
    this.deleteMessages(this.messages.inChat(chat).filter((message) => message.state !== 'waiting' || message.to === 'owner').map((message) => message.id));
  }

  pause(agent: string): Promise<void> { return this.#runner.pause(agent); }

  /** The owner changes the model, the effort, or both for these agents, from their next step on. */
  async use(ids: string[], change: Partial<Choice>): Promise<void> {
    const chosen = ids.map((id): [string, Choice] => {
      const now = this.#agents.get(id);
      if (now.state === 'stopped') throw new Error(`${now.name} was stopped`);
      const model = change.model === undefined ? now.model : change.model === 'default' ? null : change.model;
      const canKeep = now.effort !== null && (this.#modelOf(model)?.efforts.includes(now.effort) ?? true);
      const choice = { model, effort: change.effort === undefined ? (canKeep ? now.effort : null) : change.effort };
      this.#checkChoice(choice);
      return [id, choice];
    });
    await Promise.all(chosen.map(([id, choice]) => this.#runner.use(id, choice)));
  }

  /** Empties an agent's memory. Its commits, messages, and prompt stay. */
  async clear(agent: string): Promise<void> {
    const { state, name } = this.#agents.get(agent);
    if (state === 'stopped') throw new Error(`${name} was stopped`);
    await this.#runner.clear(agent);
    this.activity.note(agent, randomUUID(), 'context', 'Memory cleared by you', '');
  }

  commandsIn(chat: string) {
    const project = this.#projects.all().some((p) => p.id === chat) ? chat : this.tasks.get(chat).project;
    return offered(this.#claude.commandsOf([mainAgentOf(project), ...this.#agents.inTask(chat).map((agent) => agent.id)]));
  }

  /** What fills the agent's memory, and the tools connected to it. */
  agentDetails(agent: string) { return { context: this.#claude.contextOf(agent), tools: this.#claude.toolsOf(agent) }; }

  #modelOf(model: string | null) { return this.#claude.models().find((m) => m.value === (model ?? 'default')); }

  #checkChoice({ model, effort }: Choice): void {
    const known = this.#modelOf(model);
    if (model !== null && !known) throw new Error(`Claude Code does not offer the model ${model}`);
    if (effort !== null && known && !known.efforts.includes(effort)) throw new Error(`${known.name} does not have the effort ${effort}`);
  }

  /** Lets the owner choose a model before any agent has run. Agents tell us again each time they start. */
  #learnOffers(project: string): void {
    if (!this.#sessions.offers || this.#claude.models().length > 0) return;
    const main = this.#agents.get(mainAgentOf(project));
    void (async () => {
      await this.#parts.secrets.renewClaudeLogin();
      await this.#parts.containers.ensure(project);
      const offers = await this.#sessions.offers!(main);
      if (offers) this.#claude.learn(main.id, offers);
    })().catch(() => { /* The first agent that starts will tell us. */ });
  }

  /** Stops an agent for good, and makes sure that nobody keeps waiting for it. */
  async stop(agent: string): Promise<void> {
    await this.#runner.stop(agent);
    const { task, name, project } = this.#agents.get(agent);
    if (!task) return;
    transaction(this.#parts.db, () => {
      const waiting = this.#blockers.forget(task, agent).filter((id) => id !== mainAgentOf(project));
      for (const id of waiting) this.tasks.tell(task, id, `The owner stopped ${name}, so don't wait for it any longer. Ask main who takes over.`);
      this.tasks.tellMain(task, `The owner stopped ${name}. Go on without it, and give its open work to someone else if it is still needed.`);
      if (!this.#blockers.loop(task)) this.#attention.clear('blocked-loop', task);
    });
  }

  resume(agent: string): void {
    if (this.#problem) throw new Error(this.#problem);
    const { task } = this.#agents.get(agent);
    if (task) this.#attention.clear('going-in-circles', task);
    this.#runner.resume(agent);
  }

  resumeAll(): void { for (const agent of this.#agents.all()) if (agent.state === 'paused') this.resume(agent.id); }

  /** The owner decides that a missing reviewer's opinion isn't needed. */
  setReviewer(agent: string, reviewer: boolean): void {
    const { task, name, state } = this.#agents.get(agent);
    if (!task) throw new Error('The main agent does not review');
    transaction(this.#parts.db, () => {
      this.#agents.setReviewer(agent, reviewer);
      this.#attention.clear('reviewer-missing', task);
      // Its instructions are from before, so it needs to hear how this works.
      if (reviewer && state !== 'not-started' && state !== 'stopped') this.tasks.tell(task, agent, `The owner wants your agreement before the PR opens. Main will give you the exact commit to review. Check it out in your copy, judge it by the approved plan, try the unusual cases, and call record_review with that commit.`);
      this.tasks.tellMain(task, reviewer ? `The owner decided that ${name} must agree before the PR opens.`
        : `The owner decided that ${name} no longer has to agree. If you were only waiting for that, deliver again.`);
    });
  }

  /** The owner lets the team continue after too many failed tries. */
  keepTrying(task: string): void {
    transaction(this.#parts.db, () => {
      this.delivery.keepTrying(task);
      this.tasks.tellMain(task, 'The owner says: try again. Look at what failed, have it fixed, and deliver again.');
    });
  }

  state() {
    const tasks = this.tasks.all().map((task) => ({
      ...task, agentRequests: this.tasks.agentRequests(task.id), toStart: this.tasks.toStart(task.id), checksRunning: this.delivery.isRunning(task.id),
      prompts: Object.fromEntries(this.#agents.inTask(task.id).map((a) => [a.name, this.tasks.promptVersions(task.id, a.name).at(-1)])),
    }));
    const active = new Set(tasks.filter((task) => !isOver(task)).map((task) => task.id));
    const projects = this.#projects.all();
    const agents = this.#agents.all();
    const blockers = [...active, ...projects.map((p) => p.id)].flatMap((chat) => this.#blockers.open(chat));
    const pullRequests = tasks.flatMap((task) => this.delivery.pullRequest(task.id) ?? []);
    const { usageLimit } = this.#runner;
    return {
      lastEvent: this.events.last(), projects, tasks, agents, blockers, pullRequests, usageLimit,
      unread: this.messages.unread('owner'),
      /** Agents that are running a command, editing, or reading at this moment. */
      inStep: this.activity.inStep(),
      problem: this.#problem,
      models: this.#claude.models(), limits: this.#claude.limits() ?? null,
      hasClaudeLogin: this.#parts.secrets.claudeToken() !== undefined,
      needsYou: needsYou({
        tasks, blockers, pullRequests, usageLimit, blockedMinutes: this.#parts.settings.blockedMinutes,
        agents: agents.filter((a) => a.task === null || active.has(a.task)),
        attention: this.#attention.open().filter((a) => active.has(a.about)),
      }, new Date()),
    };
  }

  /** Everything the owner needs to review a PR quickly. */
  async pullRequestPage(task: string) {
    const pullRequest = this.delivery.pullRequest(task);
    if (!pullRequest) throw new Error('There is no PR for this task yet');
    const { repositories } = this.#parts;
    const { project } = this.tasks.get(task);
    const { commit, seenCommit, description } = pullRequest;
    const base = await repositories.mergeBase(project, commit);
    const change = await this.#change(project, base, commit);
    return {
      pullRequest, base, change, order: readingOrder(change, description.readFirst),
      sinceSeen: seenCommit && seenCommit !== commit ? await this.#change(project, seenCommit, commit) : null,
      authors: await repositories.authors(project, base, commit),
      checks: this.delivery.checksOf(task, commit) ?? [], reviews: this.delivery.reviewsOf(task),
      github: this.watcher.latest(task) ?? null, waitingComments: this.watcher.waitingComments(task),
    };
  }

  /** One file's change between two commits. */
  async patch(task: string, file: string, from: string, to: string): Promise<string> {
    if (!this.delivery.pullRequest(task)) throw new Error('There is no PR for this task yet');
    return filePatch(this.#parts.repositories.pathOf(this.tasks.get(task).project), from, to, file);
  }

  async #changeSinceMain(project: string, commit: string): Promise<Change> {
    return this.#change(project, await this.#parts.repositories.mergeBase(project, commit), commit);
  }

  /** Commits never change, so each comparison is only worked out once. */
  #change(project: string, from: string, to: string): Promise<Change> {
    const key = `${project} ${from} ${to}`;
    const known = this.#changes.get(key);
    if (known) return known;
    const change = readChange(this.#parts.repositories.pathOf(project), from, to);
    this.#changes.set(key, change);
    change.catch(() => { this.#changes.delete(key); });
    return change;
  }

  /** Starts the project's container, and puts the code back if its volume was deleted in Docker. */
  #withCode(project: string): Promise<void> {
    const checking = this.#checkingCode.get(project) ?? this.#checkCode(project).finally(() => { this.#checkingCode.delete(project); });
    this.#checkingCode.set(project, checking);
    return checking;
  }

  async #checkCode(project: string): Promise<void> {
    const { containers, repositories, db } = this.#parts;
    await containers.ensure(project);
    if (await repositories.hasCode(project)) return;
    const open = this.tasks.all().filter((task) => task.project === project && !isOver(task));
    await repositories.putBack(project, open.map((task) => task.id));
    transaction(db, () => {
      // What they remembered was in the same volume.
      for (const agent of this.#agents.all()) if (agent.project === project) this.#agents.forgetSession(agent.id);
      this.#projects.addNotes(project, ["The agents' files were deleted from Docker, so the code was copied again. Work that had not been checked yet is lost, and agents don't remember earlier conversations"]);
      for (const { id } of open) this.tasks.tellMain(id, "All of the agents' files were deleted from Docker, and nobody remembers what came before. Your branch is back as it was when the app last checked it, or empty if it never did. Use task_info, look at what is missing, tell the owner, and have it done again.");
    });
  }

  /** For an agent whose memory is gone, although it was already at work. */
  #reminderFor(agent: Agent): string {
    if (agent.sessionId !== null || !this.messages.hasRead(agent.id)) return '';
    const prompt = agent.task === null ? undefined : this.tasks.promptReadBy(agent.id);
    return `\n\nYou have worked on this before, but your memory of it is gone. Use task_info to see where things are before you go on.${prompt ? ` This was your prompt:\n\n${prompt}` : ''}`;
  }

  async #prepare(agent: Agent): Promise<void> {
    const { repositories, secrets } = this.#parts;
    await secrets.renewClaudeLogin();
    await this.#withCode(agent.project);
    // The owner may have worked in the folder since. Agents of a task keep what their task started from.
    if (agent.task === null && isLocal(this.#projects.get(agent.project))) await this.#refresh(agent.project).catch(() => {});
    // The owner may have deleted a task while we waited.
    if (agent.task !== null) return void (this.tasks.has(agent.task) && await repositories.workingCopy(agent.project, agent.task, agent.name));
    for (const task of this.tasks.all()) {
      if (task.project === agent.project && !isOver(task) && this.tasks.has(task.id)) await repositories.workingCopy(agent.project, task.id, MAIN_AGENT);
    }
  }

  #environmentOf(agent: Agent): Record<string, string> {
    const slot = this.#agents.slotOf(agent.id);
    // Another Claude login would be used instead of the owner's, so agents don't get one.
    const values = Object.entries(this.projectValues(agent.project)).filter(([name]) => !/^(ANTHROPIC|CLAUDE)_/i.test(name));
    return { ...Object.fromEntries(values), ...environmentFor(slot, `${agent.name}_${slot}`) };
  }

  #collectSecrets(): void {
    const token = this.#parts.secrets.claudeToken();
    if (token) this.#claudeTokens.add(token);
    const all = [...this.#claudeTokens, ...this.#projects.all().flatMap((project) => Object.values(this.projectValues(project.id)))];
    // Very short values, such as "1" or "test", would blank out ordinary text.
    this.#secretValues.splice(0, Infinity, ...all.filter((value) => value.length >= 8));
  }
}
