import type { SDKAssistantMessageError, SDKMessage, SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import type { ActivityKind, ActivitySink } from './activity.ts';
import { limitsFrom } from './claude-info.ts';
import type { SessionEvent } from './runner.ts';

type Parts = {
  agent: string;
  workingCopy: string;
  activity: ActivitySink;
  emit: (event: SessionEvent) => void;
  /** Our message ID for an ID that Claude Code reports. */
  messageIdOf: (uuid: string) => string | undefined;
};

const NEEDS_OWNER: Partial<Record<SDKAssistantMessageError, string>> = {
  authentication_failed: 'The Claude login is missing or no longer valid',
  oauth_org_not_allowed: 'This Claude login is not allowed by its organization',
  account_on_hold: 'The Claude account is on hold',
  verification_required: 'The Claude account needs verification',
  billing_error: 'There is a billing problem with the Claude account',
  model_not_found: 'The chosen Claude model is not available',
};

/** Turns what Claude Code reports into the few things the app cares about. */
export class Translator {
  readonly #parts: Parts;
  #sessionId: string | undefined;
  #error: SDKAssistantMessageError | undefined;
  #limited = false;
  #interrupting = false;
  #model: string | undefined;
  #tools: string | undefined;
  /** What /compact did, because Claude Code gives no other answer to it. */
  #compacted = '';
  constructor(parts: Parts) { this.#parts = parts; }

  /** We are about to cut the current step short, so an interrupted turn is not a problem. */
  expectInterruption(): void { this.#interrupting = true; }

  take(message: SDKMessage): void {
    const { agent, activity, emit, messageIdOf } = this.#parts;
    switch (message.type) {
      case 'system':
        if (message.subtype === 'compact_boundary') {
          const { trigger, pre_tokens, post_tokens } = message.compact_metadata;
          const effect = post_tokens === undefined ? '' : `: ${thousands(pre_tokens)} tokens became ${thousands(post_tokens)}`;
          if (trigger === 'manual') this.#compacted = `Compacted${effect}`;
          return activity.note(agent, message.uuid, 'context', `Compacted${trigger === 'auto' ? ' by itself' : ''}${effect}`, '');
        }
        if (message.subtype !== 'init') return;
        this.#connected(message.mcp_servers);
        if (message.session_id === this.#sessionId) return;
        this.#sessionId = message.session_id;
        return emit({ type: 'started', sessionId: message.session_id });
      case 'rate_limit_event': {
        const windows = limitsFrom(message.rate_limit_info);
        if (windows.length > 0) emit({ type: 'limits', windows });
        if (message.rate_limit_info.status === 'rejected') this.#reachedLimit(message.rate_limit_info.resetsAt);
        return;
      }
      case 'assistant': {
        if (message.error) this.#error = message.error;
        // Claude Code writes some answers itself, such as the output of /context.
        const isClaude = !message.error && message.message.model !== '<synthetic>';
        if (isClaude && message.message.model && message.parent_tool_use_id === null && message.message.model !== this.#model) emit({ type: 'model', model: this.#model = message.message.model });
        for (const [i, block] of message.message.content.entries()) {
          if (block.type === 'text' && isClaude && block.text.trim()) activity.note(agent, `${message.uuid} ${i}`, 'note', block.text.trim().split('\n')[0]!, block.text.trim());
          if (block.type !== 'tool_use' || block.name.startsWith('mcp__team__')) continue;
          const { kind, title } = describe(block.name, block.input as Record<string, unknown>, this.#parts.workingCopy);
          activity.start(agent, block.id, kind, title, JSON.stringify(block.input));
        }
        return;
      }
      case 'user': {
        if ('isReplay' in message && message.isReplay) {
          const messageId = message.uuid && messageIdOf(message.uuid);
          if (messageId) emit({ type: 'read', messageId });
          return;
        }
        const { content } = message.message;
        if (typeof content === 'string') return;
        for (const block of content) {
          if (block.type === 'tool_result') activity.finish(agent, block.tool_use_id, !block.is_error, textOf(block.content));
        }
        return;
      }
      case 'result': return this.#ended(message);
    }
  }

  #ended(result: SDKResultMessage): void {
    const error = this.#error; const limited = this.#limited; const interrupting = this.#interrupting;
    const compacted = this.#compacted;
    this.#error = undefined; this.#limited = false; this.#interrupting = false; this.#compacted = '';
    const { emit } = this.#parts;
    const used = Object.values(result.modelUsage ?? {});
    if (used.length > 0) emit({
      type: 'used',
      read: used.reduce((sum, u) => sum + u.inputTokens + u.cacheReadInputTokens + u.cacheCreationInputTokens, 0),
      written: used.reduce((sum, u) => sum + u.outputTokens, 0),
      cost: used.reduce((sum, u) => sum + (u.costUSD ?? 0), 0),
    });
    if (limited) return;
    if (error === 'rate_limit') return emit({ type: 'usage-limit', resetsAt: undefined });
    if (!result.is_error && !error) return emit({ type: 'turn-ended', text: (result.subtype === 'success' && result.result) || compacted });
    if (interrupting && result.subtype === 'error_during_execution') return emit({ type: 'turn-ended', text: '' });
    const forOwner = error && NEEDS_OWNER[error];
    const details = result.subtype === 'success' ? result.result : result.errors.join('\n');
    emit({ type: 'problem', reason: forOwner ?? (details || 'Claude Code stopped with an error'), canRetry: !forOwner || error === 'authentication_failed' }); // It may only have run out while the agent worked.
  }

  #connected(servers: { name: string; status: string }[] | undefined): void {
    if (!servers) return;
    const others = servers.filter(({ name }) => name !== 'team').map(({ name, status }) => ({ name, status }));
    if (JSON.stringify(others) === this.#tools) return;
    this.#tools = JSON.stringify(others);
    this.#parts.emit({ type: 'tools', servers: others });
  }

  #reachedLimit(resetsAt: number | undefined): void {
    if (this.#limited) return;
    this.#limited = true;
    this.#parts.emit({ type: 'usage-limit', resetsAt });
  }
}

const thousands = (tokens: number) => (tokens < 1000 ? String(tokens) : `${Math.round(tokens / 1000)}k`);

const TEST_COMMAND = /\b(test|tests|vitest|jest|pytest|playwright|mocha|rspec)\b/;

function describe(tool: string, input: Record<string, unknown>, workingCopy: string): { kind: ActivityKind; title: string } {
  const text = (key: string) => (typeof input[key] === 'string' ? input[key] : '');
  const file = (path: string) => (path.startsWith(`${workingCopy}/`) ? path.slice(workingCopy.length + 1) : path);
  switch (tool) {
    case 'Bash': {
      const command = text('command');
      const kind = /\bgit\s+(-\S+\s+)*commit\b/.test(command) ? 'commit' : TEST_COMMAND.test(command) ? 'test' : 'command';
      return { kind, title: command };
    }
    case 'Read': return { kind: 'read', title: file(text('file_path')) };
    case 'Grep': case 'Glob': return { kind: 'read', title: text('pattern') };
    case 'Edit': case 'Write': return { kind: 'edit', title: file(text('file_path')) };
    case 'NotebookEdit': return { kind: 'edit', title: file(text('notebook_path')) };
    case 'WebFetch': return { kind: 'web', title: text('url') };
    case 'WebSearch': return { kind: 'web', title: text('query') };
    default: return { kind: 'other', title: tool };
  }
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((block) => (block?.type === 'text' ? block.text : `[${block?.type ?? 'unknown'}]`)).join('\n');
}
