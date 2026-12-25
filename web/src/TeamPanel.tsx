import { useEffect, useMemo, useState } from 'react';
import type { Agent } from '../../server/src/agents.ts';
import type { Blocker } from '../../server/src/blockers.ts';
import type { Message } from '../../server/src/messages.ts';
import { post } from './api.ts';
import { Button, Field, lasting, Problem, StateMark, StateShape, useAction, useNow, wordOf } from './bits.tsx';
import { ChoiceForAll } from './Claude.tsx';
import { compose } from './compose.ts';
import { nameOf, shownState } from './conversation.ts';
import { AgentCreature } from './Creature.tsx';
import { PlanText } from './Decisions.tsx';
import { useAppState, useLive } from './live.ts';
import { go, withQuery } from './route.tsx';
import { choiceName } from './usage.ts';
import { wireUp } from './wire.ts';

const openAgent = (name: string) => go(withQuery({ agent: name }));

export function TeamPanel({ chat }: { chat: string }) {
  const state = useAppState();
  const now = useNow();
  const task = state.tasks.find((t) => t.id === chat);
  const main = state.agents.find((a) => a.id === `${task?.project ?? chat}/main`)!;
  const team = state.agents.filter((a) => a.task === chat);
  const blockers = state.blockers.filter((b) => b.task === chat);
  return (
    <div className="grid content-start gap-5 p-4">
      <TeamMap chat={chat} main={main} team={team} blockers={blockers} />

      {blockers.length > 0 && (
        <section aria-label="Blocked" className="grid gap-2">
          <h2 className="type-name text-small">Blocked</h2>
          {blockers.map((b) => (
            <div key={`${b.blocked} ${b.by}`} className="grid gap-1.5 rounded-control border border-fault px-3 py-2.5 text-small">
              <div className="flex items-center gap-2.5"><AgentCreature id={b.blocked} size={28} mood={b.by === 'owner' ? 'asking' : 'blocked'} />
              <p className="min-w-0"><strong className="font-semibold">{nameOf(b.blocked)}</strong> is waiting for <strong className="font-semibold">{b.by === 'owner' ? 'you' : nameOf(b.by)}</strong> <span className="text-soft">{lasting(b.since, now)}</span></p></div>
              <p className="break-words text-soft">{b.reason}</p>
              <div><Button onClick={() => compose(chat, `@${nameOf(b.by === 'owner' ? b.blocked : b.by)} `)}>Write to {nameOf(b.by === 'owner' ? b.blocked : b.by)}</Button></div>
            </div>
          ))}
        </section>
      )}

      <section aria-label="Team" className="grid gap-1">
        <div className="flex items-baseline justify-between"><h2 className="type-name text-small">Team</h2>{task && task.maxAgents > 0 && <span className="text-tag text-soft">{team.filter((a) => a.state !== 'stopped').length} of at most {task.maxAgents}</span>}</div>
        <ul className="-mx-2">
          {[main, ...team].map((agent) => (
            <li key={agent.id}>
              <button type="button" onClick={() => openAgent(agent.name)} className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 rounded-control px-2 py-2 text-left hover:bg-raised">
                <AgentCreature id={agent.id} size={32} className="row-span-2" />
                <span className="type-name truncate text-small">{agent.name}{agent.reviewer && <span className="ml-2 font-normal text-soft">must agree</span>}</span>
                <StateMark state={shownState(agent, blockers)} />
                <span className="truncate text-tag text-soft">{agent.job}</span>
                <span className="text-right text-tag text-soft">{choiceName({ model: agent.model, effort: null }, state.models)}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          {task?.plan && ['writing-prompts', 'prompts-ready', 'working', 'in-review'].includes(task.state) && <AddAgent task={task.id} />}
          {team.length > 0 && state.models.length > 0 && <ChoiceForAll agents={[main, ...team]} main={main} />}
        </div>
      </section>

      {task?.plan && task.state !== 'plan-ready' && (
        <details className="border-t border-line pt-4"><summary className="type-name text-small">The approved plan</summary><div className="mt-3"><PlanText plan={task.plan} /></div></details>
      )}
    </div>
  );
}

function AddAgent({ task }: { task: string }) {
  const [text, setText] = useState<string>();
  const { busy, problem, run } = useAction();
  if (text === undefined) return <Button onClick={() => setText('')}>Add an agent</Button>;
  return (
    <form className="mt-1 grid w-full gap-3 rounded-control border border-line p-3" onSubmit={(e) => { e.preventDefault(); void run(() => post(`tasks/${task}/agents`, { description: text })).then((ok) => { if (ok) setText(undefined); }); }}>
      <Field label="What should it do?" hint="Main gives it a name, writes its prompt, and starts it. The maximum goes up by one." lines={3} value={text} onChange={setText} autoFocus />
      <Problem>{problem}</Problem>
      <div className="flex justify-end gap-2"><Button onClick={() => setText(undefined)}>Don’t add</Button><Button type="submit" look="primary" disabled={busy || !text.trim()}>Ask main to add it</Button></div>
    </form>
  );
}

/** The team as devices on one cable. Real messages travel along it, and it breaks where someone is blocked. */
function TeamMap({ chat, main, team, blockers }: { chat: string; main: Agent; team: Agent[]; blockers: Blocker[] }) {
  const wire = useMemo(() => wireUp(team.map((a) => a.id)), [team.map((a) => a.id).join()]);
  const traveling = useTraveling(chat);
  const spot = (id: string) => (id === main.id || id === 'app' ? 'main' : id);
  const path = traveling && wire.between(spot(traveling.from), spot(traveling.to));
  const { middle, places } = wire;
  const end = Math.max(...[...places.values()].map((p) => p.y + p.height / 2));
  const summary = blockers.length > 0 ? blockers.map((b) => `${nameOf(b.blocked)} is blocked by ${nameOf(b.by)}`).join('. ') : 'Nobody is blocked';
  return (
    <figure className="relative mx-auto" style={{ width: wire.width, height: wire.height }}>
      <figcaption className="sr-only">Team map. {summary}.</figcaption>
      <svg viewBox={`0 0 ${wire.width} ${wire.height}`} className="absolute inset-0" fill="none" aria-hidden="true">
        <g stroke="var(--color-link)" strokeWidth="1.500">
          <path d={`M${middle} 16V${end}`} />
          {team.map((a) => { const p = places.get(a.id)!; const y = p.y + p.height / 2; return <path key={a.id} d={`M${p.x < middle ? p.x + p.width : p.x} ${y}H${middle}`} strokeDasharray={a.state === 'not-started' || a.state === 'stopped' ? '3 4' : undefined} />; })}
        </g>
        {team.map((a) => <circle key={a.id} cx={middle} cy={places.get(a.id)!.y + places.get(a.id)!.height / 2} r="2.500" fill="var(--color-link)" />)}
        {blockers.map((b) => { const d = wire.between(spot(b.by), spot(b.blocked)); return d && <path key={`${b.by} ${b.blocked}`} d={d} stroke="var(--color-fault)" strokeWidth="2" strokeDasharray="5 5" />; })}
        {blockers.map((b) => {
          // The cut sits next to the agent that can't continue.
          const p = places.get(spot(b.blocked));
          if (!p) return null;
          const [x, y] = spot(b.blocked) === 'main' ? [middle, p.y + p.height + 13] : [p.x < middle ? p.x + p.width + 14 : p.x - 14, p.y + p.height / 2];
          return <g key={`cut ${b.by} ${b.blocked}`} transform={`translate(${x} ${y})`}><circle r="8" fill="var(--color-ground)" stroke="var(--color-fault)" strokeWidth="1.500" /><path d="M-3 -3L3 3M3 -3L-3 3" stroke="var(--color-fault)" strokeWidth="2" /></g>;
        })}
        {path && <path key={traveling.id} d={path} pathLength="1" className="travel" stroke={traveling.from === 'owner' || traveling.to === 'owner' ? 'var(--color-you)' : 'var(--color-fg)'} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />}
      </svg>
      <span className="absolute grid place-items-center rounded-control border border-you bg-ground text-small font-medium" style={box(places.get('owner')!)}>You</span>
      {[main, ...team].map((agent) => {
        const shown = shownState(agent, blockers);
        const name = <span className="type-name min-w-0 truncate text-small leading-4">{agent.name}</span>;
        const word = <span className="flex items-center gap-1 truncate text-tag text-soft"><StateShape state={shown} />{wordOf(shown)}</span>;
        return (
          <button key={agent.id} type="button" onClick={() => openAgent(agent.name)} title={`${agent.name}: ${agent.job}`} style={box(places.get(spot(agent.id))!)}
            className={`absolute rounded-control border bg-surface text-left ${agent === main ? 'flex items-center gap-2 px-2.5' : 'grid content-center gap-0.5 px-2'} hover:bg-raised ${shown === 'blocked' || shown === 'failed' ? 'border-fault' : shown === 'waiting-for-you' ? 'border-wait' : shown === 'not-started' || shown === 'stopped' ? 'border-dashed border-line-strong' : 'border-line-strong'}`}>
            {agent === main
              ? <><AgentCreature id={agent.id} size={44} live /><span className="grid min-w-0">{name}{word}</span></>
              : <><span className="flex min-w-0 items-center gap-1.5"><AgentCreature id={agent.id} size={32} live />{name}</span>{word}</>}
          </button>
        );
      })}
    </figure>
  );
}

const box = ({ x, y, width, height }: { x: number; y: number; width: number; height: number }) => ({ left: x, top: y, width, height });

/** The message that was just sent in this chat, for as long as it is on its way. */
function useTraveling(chat: string): Message | undefined {
  const newest = useLive((s) => s.traveling);
  const [shown, setShown] = useState<Message>();
  useEffect(() => {
    // Only what arrives while we look: opening a chat doesn't replay anything.
    if (!newest || newest.chat !== chat || Date.now() - Date.parse(newest.createdAt) > 3_000) return;
    setShown(newest);
    const timer = setTimeout(() => setShown(undefined), 900);
    return () => clearTimeout(timer);
  }, [newest?.id, chat]);
  return shown?.chat === chat ? shown : undefined;
}
