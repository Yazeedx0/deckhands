import type { Choice, Effort } from '../../server/src/agents.ts';
import type { LimitWindow, Model } from '../../server/src/claude-info.ts';
import { clock } from './bits.tsx';

/** "claude-opus-5-6" is shown as "Opus 5.6". */
export function modelName(id: string): string {
  const [, family, big, small] = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(id) ?? [];
  return family ? `${family[0]!.toUpperCase()}${family.slice(1)} ${big}${small ? `.${small}` : ''}` : id;
}

export const EFFORT_WORDS: Record<Effort, string> = { low: 'low', medium: 'medium', high: 'high', xhigh: 'extra high', max: 'maximum' };

/** The row of the list that a choice means. null is Claude Code's own default. */
export const modelOf = (model: string | null, models: Model[]) => models.find((m) => m.value === (model ?? 'default'));
export function choiceName({ model, effort }: Choice, models: Model[]): string {
  const known = modelOf(model, models);
  const name = known ? modelName(known.id) : model ?? 'Default model';
  return effort ? `${name}, ${EFFORT_WORDS[effort]} effort` : name;
}

export function short(tokens: number): string {
  const round = (value: number, unit: string) => `${value.toFixed(1).replace(/\.0$/, '')}${unit}`;
  if (tokens < 1_000) return String(tokens);
  return tokens < 999_500 ? `${Math.round(tokens / 1_000)}k` : round(tokens / 1_000_000, 'M');
}
export const dollars = (cost: number) => (cost > 0 && cost < 0.01 ? 'under $0.01' : `$${cost.toFixed(2)}`);

const WINDOWS: Record<string, string> = { five_hour: '5 hours', seven_day: 'Week', seven_day_opus: 'Week, only Opus', seven_day_sonnet: 'Week, only Sonnet' };
export type Level = 'fine' | 'close' | 'full';
export type ShownLimit = { name: string; percent: number | null; level: Level; resets: string };

export function limitOf({ name, used, resetsAt }: LimitWindow, now: number): ShownLimit {
  const shown = WINDOWS[name] ?? name.replaceAll('_', ' ');
  const at = resetsAt * 1000;
  if (at <= now) return { name: shown, percent: null, level: 'fine', resets: 'Started again. The next answer brings the new number' };
  const day = new Date(at);
  const isToday = day.toDateString() === new Date(now).toDateString();
  const date = at - now < 6 * 86_400_000 ? day.toLocaleDateString(undefined, { weekday: 'long' }) : day.toLocaleDateString(undefined, { day: 'numeric', month: 'long' });
  return {
    name: shown, percent: Math.min(100, Math.round(used * 100)), level: used >= 1 ? 'full' : used >= 0.8 ? 'close' : 'fine',
    resets: `Starts again ${isToday ? '' : `on ${date} `}at ${clock(at)}`,
  };
}
