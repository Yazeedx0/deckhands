import { useEffect, useMemo } from 'react';
import type { Activity, ActivityKind } from '../../server/src/activity.ts';
import { clock, Glyph } from './bits.tsx';
import { AgentCreature } from './Creature.tsx';
import { live, useAppState, useLive } from './live.ts';
import { SessionView } from './SessionView.tsx';
import { go, withQuery } from './route.tsx';

const WORDS: Record<ActivityKind, string> = { read: 'Read', edit: 'Edited', command: 'Ran', test: 'Tested', commit: 'Committed', web: 'Looked up', other: 'Used', note: 'Wrote', context: 'Memory' };

/** What agents do between messages: commands, edits, and tests. For one agent, its whole session. */
export function ActivityView({ chat, only }: { chat: string; only: string | null }) {
  const state = useAppState();
  const task = state.tasks.find((t) => t.id === chat);
  const agents = state.agents.filter((a) => a.id === `${task?.project ?? chat}/main` || a.task === chat);
  const activity = useLive((s) => s.activity);
  const failures = useLive((s) => s.failures);
  const ids = agents.map((a) => a.id).join();
  useEffect(() => { for (const id of ids.split(',')) live.open('activity', id); }, [ids, activity, failures]);
  const one = agents.find((a) => a.name === only);
  const items = useMemo(() => agents.flatMap((a) => (activity[a.id] ?? []).map((item) => ({ ...item, name: a.name })))
    .filter(isStep).sort((a, b) => b.id - a.id).slice(0, 400), [activity, ids]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div role="group" aria-label="Show activity of" className="flex flex-wrap gap-y-2 px-4 py-4 md:px-6">
        {[null, ...agents].map((agent) => (
          <button key={agent?.id ?? ''} type="button" aria-pressed={only === (agent?.name ?? null)} onClick={() => go(withQuery({ of: agent?.name ?? null }), true)}
            className="-ml-px inline-flex h-8 items-center gap-1.5 border border-line-strong bg-surface px-3 text-small font-medium first:ml-0 first:rounded-l-control last:rounded-r-control hover:bg-raised aria-pressed:bg-fg aria-pressed:text-ground">{agent && <AgentCreature id={agent.id} size={20} className="-ml-1" />}{agent?.name ?? 'Everyone'}</button>
        ))}
      </div>
      {one ? <SessionView key={one.id} chat={chat} agent={one} team={agents} /> : <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 md:px-6"><ActivityList items={items} /></div>}
    </div>
  );
}

/** Notes belong to a session. On their own they say little. */
export const isStep = (item: Activity) => item.kind !== 'note';

export function ActivityList({ items }: { items: (Activity & { name?: string })[] }) {
  if (items.length === 0) return <p className="py-2 text-small text-soft">Nothing yet. Commands, edits, and tests show up here as they happen.</p>;
  return (
    <ul>
      {items.map((item) => (
        <li key={item.id} className="border-t border-line first:border-t-0"><ActivityStep item={item} /></li>
      ))}
    </ul>
  );
}

export function ActivityStep({ item }: { item: Activity & { name?: string } }) {
  return (
    <details>
      <summary className="flex items-center gap-3 py-2 text-small hover:bg-surface">
        <Outcome state={item.state} />
        {item.name && <span className="flex w-26 shrink-0 items-center gap-1.5"><AgentCreature id={item.agent} size={20} /><span className="type-name truncate">{item.name}</span></span>}
        <span className="w-16 shrink-0 text-soft max-sm:hidden">{WORDS[item.kind]}</span>
        <span className="type-code min-w-0 flex-1 truncate">{item.title.split('\n')[0]}</span>
        <time dateTime={item.startedAt} className="text-tag text-soft">{clock(item.startedAt)}</time>
      </summary>
      <div className="mb-3 grid gap-2">
        <pre className="type-code max-h-80 overflow-auto rounded-control border border-line bg-ground p-3 break-words whitespace-pre-wrap">{readable(item)}</pre>
        {item.output !== null && <pre className="type-code max-h-96 overflow-auto rounded-control border border-line bg-ground p-3 break-words whitespace-pre-wrap text-soft">{item.output || 'No output'}</pre>}
      </div>
    </details>
  );
}

function Outcome({ state }: { state: Activity['state'] }) {
  const word = { running: 'Running', ok: 'Worked', failed: 'Failed', 'cut-off': 'Cut off' }[state];
  return (
    <span title={word} className={`shrink-0 ${state === 'ok' ? 'text-up' : state === 'failed' ? 'text-fault' : 'text-soft'}`}>
      {state === 'running' ? <svg viewBox="0 0 12 12" className="size-3" fill="none" stroke="currentColor" strokeWidth="1.800" strokeDasharray="2.200 2.200" aria-hidden="true"><circle cx="6" cy="6" r="4.200" /></svg> : <Glyph name={state === 'ok' ? 'check' : state === 'failed' ? 'cross' : 'dash'} />}
      <span className="sr-only">{word}</span>
    </span>
  );
}

function readable({ kind, title, input }: Activity): string {
  if (kind !== 'edit' && kind !== 'other') return title;
  try { return JSON.stringify(JSON.parse(input), null, 2).replaceAll('\\n', '\n'); } catch { return input; }
}
