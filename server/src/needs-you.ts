import type { Agent } from './agents.ts';
import type { Attention, AttentionKind } from './attention.ts';
import type { Blocker } from './blockers.ts';
import type { PullRequest } from './delivery.ts';
import type { AgentRequest, Task } from './tasks.ts';

export type NeedsYouInput = {
  tasks: (Task & { agentRequests: AgentRequest[]; /** Agents that can be started now. */ toStart: string[] })[];
  agents: Agent[];
  blockers: Blocker[];
  attention: Attention[];
  pullRequests: Pick<PullRequest, 'task' | 'number' | 'commit' | 'seenCommit'>[];
  usageLimit: { resetsAt: number | undefined } | undefined;
  /** How long an agent may wait for another before the owner hears about it. */
  blockedMinutes: number;
};
export type NeedsYou = {
  kind: AttentionKind | 'plan-ready' | 'prompts-ready' | 'agent-request' | 'pull-request' | 'agent-failed' | 'blocked' | 'usage-limit';
  task: string | null;
  agent?: string;
  details?: Record<string, unknown>;
};

/** Everything that waits for the owner, worked out from the state each time. */
export function needsYou(input: NeedsYouInput, now: Date): NeedsYou[] {
  const longAgo = new Date(now.getTime() - input.blockedMinutes * 60_000).toISOString();
  const reviewing = new Set(input.tasks.filter((t) => t.state === 'in-review').map((t) => t.id));
  return [
    ...(input.usageLimit ? [{ kind: 'usage-limit' as const, task: null, details: input.usageLimit }] : []),
    ...input.tasks.flatMap((task): NeedsYou[] => [
      ...(task.state === 'plan-ready' ? [{ kind: 'plan-ready' as const, task: task.id }] : []),
      ...(task.toStart.length > 0 ? [{ kind: 'prompts-ready' as const, task: task.id }] : []),
      ...task.agentRequests.map((r) => ({ kind: 'agent-request' as const, task: task.id, details: { name: r.name } })),
    ]),
    ...input.pullRequests.filter((pr) => reviewing.has(pr.task) && pr.commit !== pr.seenCommit)
      .map((pr) => ({ kind: 'pull-request' as const, task: pr.task, details: { number: pr.number } })),
    ...input.attention.map((a) => ({ kind: a.kind, task: a.about, details: a.details })),
    ...input.agents.filter((a) => a.state === 'failed').map((a) => ({ kind: 'agent-failed' as const, task: a.task, agent: a.id, details: { problem: a.problem } })),
    ...input.blockers.filter((b) => b.by === 'owner' || b.since <= longAgo)
      .map((b) => ({ kind: 'blocked' as const, task: b.task, agent: b.blocked, details: { by: b.by, reason: b.reason, since: b.since } })),
  ];
}
