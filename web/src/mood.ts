import type { Activity } from '../../server/src/activity.ts';
import type { Agent } from '../../server/src/agents.ts';
import type { Message } from '../../server/src/messages.ts';
import type { PullRequest } from '../../server/src/delivery.ts';
import type { Task } from '../../server/src/tasks.ts';
import type { Pose } from './characters.ts';
import type { ShownState } from './conversation.ts';

export type Mood = 'idle' | 'thinking' | 'working' | 'talking' | 'resting' | 'happy' | 'worried' | 'asking' | 'blocked' | 'gone';

/** The picture for each mood. How it moves is in styles.css. */
export const POSE_OF: Record<Mood, Pose> = {
  idle: 'rest', thinking: 'think', working: 'focus', talking: 'talk', resting: 'sleep', happy: 'happy', worried: 'worried', asking: 'ask', blocked: 'stuck', gone: 'sleep',
};

/** Something an agent just did. Its character reacts, and then shows its state again. */
export type Moment = { mood: 'talking' | 'happy' | 'worried' };
export const MOMENT_MS: Record<Moment['mood'], number> = { talking: 2_200, happy: 2_400, worried: 2_600 };

/** Between two steps Claude is thinking about the next one, and during a step the agent works. */
export function moodOf(shown: ShownState, isInStep: boolean, moment?: Moment): Mood {
  switch (shown) {
    case 'stopped': return moment?.mood === 'happy' ? 'happy' : 'gone';
    case 'failed': return 'worried';
    case 'paused': case 'not-started': return 'resting';
  }
  if (moment) return moment.mood;
  switch (shown) {
    case 'waiting-for-you': return 'asking';
    case 'blocked': return 'blocked';
    case 'working': return isInStep ? 'working' : 'thinking';
    case 'idle': return 'idle';
  }
}

/** Older events are only caught up on, and nobody reacts to those. */
const JUST_NOW_MS = 5_000;

export function momentIn(kind: string, data: unknown, now: number): (Moment & { agent: string }) | undefined {
  const isNew = (at: string | null) => at !== null && now - Date.parse(at) < JUST_NOW_MS;
  if (kind === 'message') {
    const { from, state, createdAt } = data as Message;
    // The same message is announced again once it is read.
    return state === 'waiting' && from !== 'owner' && from !== 'app' && isNew(createdAt) ? { agent: from, mood: 'talking' } : undefined;
  }
  if (kind === 'activity') {
    const { agent, kind: step, state, endedAt } = data as Activity;
    if (!isNew(endedAt)) return undefined;
    // Other steps fail all the time, such as a search that finds nothing.
    if (state === 'failed' && (step === 'test' || step === 'commit')) return { agent, mood: 'worried' };
    if (state === 'ok' && step === 'commit') return { agent, mood: 'happy' };
  }
  return undefined;
}

type Shown = { tasks: Pick<Task, 'id' | 'project' | 'state'>[]; pullRequests: Pick<PullRequest, 'task'>[]; agents: Pick<Agent, 'id' | 'task'>[] };

/** Everyone who worked on a task whose PR just opened, or that was just merged. */
export function celebrating(before: Shown, after: Shown): string[] {
  const reached = after.tasks.filter((task) => {
    const old = before.tasks.find((t) => t.id === task.id);
    if (!old) return false;
    const isOpened = after.pullRequests.some((pr) => pr.task === task.id) && !before.pullRequests.some((pr) => pr.task === task.id);
    return isOpened || (task.state === 'merged' && old.state !== 'merged');
  });
  return reached.flatMap((task) => [`${task.project}/main`, ...after.agents.filter((agent) => agent.task === task.id).map((agent) => agent.id)]);
}
