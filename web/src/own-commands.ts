import { EFFORTS, type Choice, type Effort } from '../../server/src/agents.ts';
import type { Model } from '../../server/src/claude-info.ts';
import type { Command } from '../../server/src/commands.ts';
import { EFFORT_WORDS, modelName, modelOf } from './usage.ts';

/** The app does these itself, so that they are saved and shown everywhere. */
export const OWN: Command[] = [
  { name: 'model', hint: '[model]', description: 'Choose the model' },
  { name: 'effort', hint: '[level]', description: 'Choose how much it thinks before it acts' },
  { name: 'clear', hint: '', description: 'Empty its memory and start fresh' },
];
const FIRST = ['model', 'effort', 'compact', 'context', 'clear', 'usage'];
const place = (name: string) => (FIRST.includes(name) ? FIRST.indexOf(name) : FIRST.length);

/** start: where the inserted text goes. */
export type Completion = { start: number; insert: string; label: string; detail: string; /** The ID of the agent it names. */ agent?: string };

/** What can follow the text before the cursor, if that is a command. */
export function completions(before: string, commands: Command[], models: Model[]): Completion[] {
  const value = /^\s*(?:@[\w-]+\s+)*\/(model|effort)\s+(\S*)$/i.exec(before);
  if (value) {
    const typed = value[2]!.toLowerCase();
    const values = value[1] === 'model'
      ? models.map((m) => ({ insert: m.value, detail: [modelName(m.id), m.description.split(' · ')[1]].filter(Boolean).join(', ') }))
      : EFFORTS.map((effort) => ({ insert: effort as string, detail: EFFORT_WORDS[effort] === effort ? '' : EFFORT_WORDS[effort] }));
    return values.filter((v) => v.insert.startsWith(typed)).map((v) => ({ ...v, label: v.insert, start: before.length - value[2]!.length }));
  }
  const match = /^\s*(?:@[\w-]+\s+)*\/([\w:.-]*)$/.exec(before);
  if (!match) return [];
  const typed = match[1]!.toLowerCase();
  const all = [...OWN, ...commands].sort((a, b) => place(a.name) - place(b.name) || a.name.localeCompare(b.name));
  return [...all.filter((c) => c.name.startsWith(typed)), ...all.filter((c) => !c.name.startsWith(typed) && c.name.includes(typed))]
    .map((c) => ({ start: before.length - typed.length, insert: c.name, label: `/${c.name}`, detail: c.description }));
}

/** "/model opus" for an agent that has this choice now. Throws with what is possible instead. */
export function choiceFrom(command: string, now: Choice, models: Model[]): Choice {
  const [, name, rest] = /^\/(\w+)\s*([\s\S]*)$/.exec(command)!;
  const wanted = rest!.trim().toLowerCase();
  if (name === 'effort') {
    if (wanted === 'default') return { ...now, effort: null };
    if (!EFFORTS.includes(wanted as Effort)) throw new Error(`There is no effort ${wanted}. Choose ${EFFORTS.join(', ')}, or default`);
    return { ...now, effort: wanted as Effort };
  }
  const found = models.find((m) => [m.value, m.id, modelName(m.id)].some((n) => n.toLowerCase() === wanted));
  if (!found) throw new Error(`There is no model ${wanted}. Choose ${models.map((m) => m.value).join(', ')}`);
  return withModel(now, found.value, models);
}

/** The new model may not have the effort that was chosen for the old one. */
export function withModel(now: Partial<Choice>, value: string, models: Model[]): Choice {
  const model = value === 'default' ? null : value;
  const effort = now.effort ?? null;
  return { model, effort: effort && modelOf(model, models)?.efforts.includes(effort) ? effort : null };
}
