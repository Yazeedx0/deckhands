/** A command of Claude Code, such as /compact. The hint says what can follow it. */
export type Command = { name: string; hint: string; description: string };

/** Part of every Claude Code, so they work before an agent has told us what it has. */
export const ALWAYS_THERE = ['compact', 'context', 'usage'];

const TERMINAL = 'only works in a terminal';
const OUTSIDE = 'starts agents or schedules that this app could not show or stop';
const SETTINGS = 'changes settings that this app takes care of';
const EXTRA = 'costs extra on top of your plan';
const REFUSED: Record<string, string> = {
  model: 'is set in the agent’s panel', effort: 'is set in the agent’s panel', clear: 'is in the agent’s panel',
  loop: OUTSIDE, schedule: OUTSIDE, agents: OUTSIDE, 'list-agents': OUTSIDE, batch: OUTSIDE, 'workflow-launch-exec': OUTSIDE,
  config: SETTINGS, 'update-config': SETTINGS, 'auto-mode-setup': SETTINGS, 'fewer-permission-prompts': SETTINGS, import: SETTINGS,
  color: TERMINAL, focus: TERMINAL, doctor: TERMINAL, heapdump: TERMINAL, rename: TERMINAL, 'reload-plugins': TERMINAL, 'plugin-authoring': TERMINAL, insights: TERMINAL,
  fast: EXTRA, ultrareview: EXTRA,
};

/** Why the owner can't use a command here, or nothing if they can. */
export function refusalOf(name: string): string | undefined {
  const reason = REFUSED[name];
  return reason && `/${name} ${reason}. If you meant it as text, start your message with another word`;
}

export const offered = (commands: Command[]) => commands.filter(({ name }) => !name.startsWith('__') && !REFUSED[name]);

/** The command in an owner's message: first in the text, or right after the agents it is for. */
export function commandIn(text: string, known: string[]): { name: string; text: string; for: string } | undefined {
  const match = /^\s*((?:@[\w-]+\s+)*)\/([\w:.-]+)(?=\s|$)([\s\S]*)$/.exec(text);
  if (!match || !known.includes(match[2]!)) return undefined;
  return { name: match[2]!, text: `/${match[2]}${match[3]}`.trimEnd(), for: match[1]! };
}
