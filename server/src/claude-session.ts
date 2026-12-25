import { spawn } from 'node:child_process';
import { createHash, randomUUID, type UUID } from 'node:crypto';
import { once } from 'node:events';
import { createSdkMcpServer, query, type SDKUserMessage, type SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk';
import type { ActivitySink } from './activity.ts';
import type { Agent } from './agents.ts';
import type { Learned } from './claude-info.ts';
import { MARK, type Containers } from './containers.ts';
import type { AgentSession, SessionEvent } from './runner.ts';
import { Translator } from './translate.ts';

type Parts = {
  containers: Containers;
  /** The owner's Claude login, if there is one. */
  token: () => string | undefined;
  // The SDK types each tool by its own inputs, so a mixed list needs `any`.
  tools: (agent: Agent) => SdkMcpToolDefinition<any>[];
  instructions: (agent: Agent) => string;
  activity: ActivitySink;
  workingCopyOf: (agent: Agent) => string;
  /** Ports, database name, and the project's own values. */
  environment: (agent: Agent) => Record<string, string>;
};

// The owner decides which agents exist and talks to them in the app, so Claude
// Code's own ways to start agents, message them, or ask questions are turned off.
const TURNED_OFF = [
  'Agent', 'Task', 'Workflow', 'SendMessage', 'ListAgents', 'TeamCreate', 'TeamDelete', 'SendUserMessage',
  'AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode', 'EnterWorktree', 'ExitWorktree',
  'CronCreate', 'ScheduleWakeup', 'RemoteTrigger', 'PushNotification',
];

/** How often a working agent is asked how full its memory is. */
const CONTEXT_EVERY = 10_000;

const CARRY_ON = 'You were paused or cut off. Check the state of your files, then continue where you stopped.';

/** Starts real Claude Code sessions inside the project's container. */
export class ClaudeSessions {
  readonly #parts: Parts;
  constructor(parts: Parts) { this.#parts = parts; }

  start(agent: Agent, emit: (event: SessionEvent) => void): AgentSession {
    const { containers, token, tools, instructions, activity, workingCopyOf, environment } = this.#parts;
    const inbox = new Inbox();
    const sentIds = new Map<string, string>();
    const workingCopy = workingCopyOf(agent);
    const translator = new Translator({ agent: agent.id, workingCopy, activity, emit, messageIdOf: (uuid) => sentIds.get(uuid) });
    // Every process this session starts inherits the mark, so we can find them all later.
    const mark = randomUUID();
    let exited: Promise<unknown> = Promise.resolve();
    let lastError = '';

    const session = query({
      prompt: inbox,
      options: {
        cwd: workingCopy,
        pathToClaudeCodeExecutable: 'claude',
        permissionMode: 'bypassPermissions',
        allowDangerouslySkipPermissions: true,
        settingSources: ['project'],
        settings: { cleanupPeriodDays: 3650 },
        settingsDelivery: 'initialize',
        systemPrompt: { type: 'preset', preset: 'claude_code', append: instructions(agent) },
        disallowedTools: TURNED_OFF,
        extraArgs: { 'replay-user-messages': null },
        mcpServers: { team: createSdkMcpServer({ name: 'team', version: '1.0.0', tools: tools(agent), alwaysLoad: true }) },
        ...(agent.sessionId && { resume: agent.sessionId }),
        ...(agent.model && { model: agent.model }),
        ...(agent.effort && { effort: agent.effort }),
        spawnClaudeCodeProcess: ({ args, cwd, env, signal }) => {
          // Without the switch, agents could get what is connected to the owner's Claude account, such as mail.
          const passed: Record<string, string> = { ...environment(agent), [MARK]: mark, ENABLE_CLAUDEAI_MCP_SERVERS: 'false' };
          for (const name of ['CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_AGENT_SDK_VERSION']) if (env[name]) passed[name] = env[name];
          const saved = token();
          if (saved) passed.CLAUDE_CODE_OAUTH_TOKEN = saved;
          const child = spawn('docker', [...containers.execArgs(agent.project, cwd, Object.keys(passed)), 'claude', ...args],
            { env: { ...process.env, ...passed }, stdio: ['pipe', 'pipe', 'pipe'], signal });
          child.stderr.on('data', (chunk) => { lastError = `${lastError}${chunk}`.slice(-2_000); });
          exited = once(child, 'exit').catch(() => { /* It never started, so it has ended. */ });
          return child;
        },
      },
    });

    let lookedAt = Date.now();
    // Both only inform the owner, so the agent works on without them.
    const lookAtContext = () => {
      lookedAt = Date.now();
      session.getContextUsage({ detail: 'summary' }).then(({ totalTokens, maxTokens, categories }) => emit({
        type: 'context', used: totalTokens, max: maxTokens,
        parts: categories.filter((part) => part.kind === 'used').map(({ name, tokens }) => ({ name, tokens })),
      })).catch(() => {});
    };
    Promise.all([session.supportedModels(), session.supportedCommands()]).then(([models, commands]) => emit({
      type: 'offers',
      models: models.map((m) => ({ value: m.value, id: m.resolvedModel ?? m.value, name: m.displayName, description: m.description, efforts: m.supportedEffortLevels ?? [] })),
      commands: commands.map(({ name, argumentHint, description }) => ({ name, hint: argumentHint, description })),
    })).catch(() => {});

    void (async () => {
      let reason = 'Claude Code ended unexpectedly';
      try {
        for await (const message of session) {
          translator.take(message);
          if (message.type === 'result' || (message.type === 'assistant' && Date.now() - lookedAt > CONTEXT_EVERY)) lookAtContext();
        }
      }
      catch (error) { reason = error instanceof Error ? error.message : String(error); }
      emit({ type: 'closed', reason: lastError.trim() || reason });
    })();

    return {
      send: (message, now) => {
        const uuid = uuidOf(message.id);
        sentIds.set(uuid, message.id);
        // A command only works as it is, and at the end of a turn.
        if (message.command) return inbox.push(uuid, message.command, 'next');
        if (now) translator.expectInterruption();
        inbox.push(uuid, `Message from ${message.from.split('/').at(-1)} in chat ${message.chat}:\n\n${message.text}`, now ? 'now' : 'next');
      },
      carryOn: () => inbox.push(randomUUID(), CARRY_ON, 'next'),
      use: async ({ model, effort }) => {
        await session.setModel(model ?? undefined);
        await session.applyFlagSettings({ effortLevel: effort });
      },
      close: async () => {
        inbox.close();
        session.close();
        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 4_000).unref())]);
        await containers.endMarked(agent.project, mark).catch(() => { /* Docker is gone, or tried its best. */ });
      },
    };
  }

  /** Asks Claude Code which models and commands it has. Nothing is sent to Claude, so this uses nothing of the plan. */
  async offers(agent: Agent): Promise<Learned | undefined> {
    let session: AgentSession | undefined;
    try {
      return await new Promise((resolve) => {
        setTimeout(() => resolve(undefined), 60_000).unref();
        session = this.start({ ...agent, sessionId: null }, (event) => {
          if (event.type === 'offers') resolve(event);
          else if (event.type === 'closed' || event.type === 'problem') resolve(undefined);
        });
      });
    } finally { await session?.close(); }
  }

  /** Ends agents that an earlier run of the app left behind when it crashed. */
  endLeftovers(project: string): Promise<void> { return this.#parts.containers.endMarked(project); }

  /** Looks in Claude Code's own record of the session. */
  async wasReceived(agent: Agent, messageId: string): Promise<boolean> {
    if (!agent.sessionId) return false;
    await this.#parts.containers.ensure(agent.project);
    const { code } = await this.#parts.containers.run(agent.project,
      ['bash', '-c', WAS_RECEIVED, 'was-received', agent.sessionId, uuidOf(messageId)]);
    return code === 0;
  }
}

/**
 * Claude Code keeps the ID of a message in different places: on its own, together with others
 * that came at the same time, or attached when it came in the middle of a step. Records about
 * its queue don't count, because a message there has not been read yet.
 */
const WAS_RECEIVED = `
file=$(find "$CLAUDE_CONFIG_DIR/projects" -name "$1.jsonl" -print -quit)
[ -n "$file" ] && grep -F "\\"$2\\"" "$file" | grep -qE '"type":"(user|attachment)"'`;

/** Claude Code only accepts UUIDs, so other IDs get a UUID that is always the same for that ID. */
function uuidOf(id: string): UUID {
  if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return id as UUID;
  const hex = createHash('sha256').update(id).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}` as UUID;
}

/** Messages for a session, handed over one by one for as long as it is open. */
class Inbox implements AsyncIterable<SDKUserMessage> {
  readonly #waiting: SDKUserMessage[] = [];
  #wake: (() => void) | undefined;
  #closed = false;

  push(uuid: UUID, text: string, priority: 'now' | 'next'): void {
    this.#waiting.push({ type: 'user', uuid, priority, parent_tool_use_id: null, message: { role: 'user', content: text } });
    this.#wake?.();
  }

  close(): void { this.#closed = true; this.#wake?.(); }

  async *[Symbol.asyncIterator](): AsyncGenerator<SDKUserMessage> {
    while (!this.#closed) {
      const next = this.#waiting.shift();
      if (next) yield next;
      else await new Promise<void>((resolve) => { this.#wake = resolve; });
    }
  }
}
