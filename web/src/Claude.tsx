import { useEffect, useState } from 'react';
import { EFFORTS, type Agent, type Choice, type Effort } from '../../server/src/agents.ts';
import type { Workspace } from '../../server/src/workspace.ts';
import { get, post } from './api.ts';
import { Button, clock, Confirm, Glyph, Problem, useAction, useNow } from './bits.tsx';
import { useAppState } from './live.ts';
import { withModel } from './own-commands.ts';
import { Link } from './route.tsx';
import { choiceName, dollars, EFFORT_WORDS, limitOf, modelName, modelOf, short, type Level } from './usage.ts';

const SELECT = 'h-8 min-w-0 rounded-control border border-line-strong bg-ground px-2 text-small disabled:opacity-50';
const capital = (word: string) => word[0]!.toUpperCase() + word.slice(1);

/** Model and effort. With `inherit`, both can also be left as they are for main. */
export function ChoiceFields({ value, onChange, of, inherit, disabled = false }: {
  value: Partial<Choice>; onChange: (value: Partial<Choice>) => void; of?: string; inherit?: Choice; disabled?: boolean;
}) {
  const { models } = useAppState();
  const isSame = value.model === undefined && inherit !== undefined;
  const model = isSame ? inherit.model : value.model ?? null;
  const known = modelOf(model, models);
  const efforts = known?.efforts ?? EFFORTS;
  const isSameEffort = isSame && value.effort === undefined;
  const label = (what: string) => (of ? `${what} of ${of}` : what);
  if (models.length === 0) return <p className="text-small text-soft">The models show up here once Claude Code has started for the first time.</p>;
  return (
    <div className="flex flex-wrap gap-2">
      <select aria-label={label('Model')} disabled={disabled} className={`${SELECT} grow basis-36`} value={isSame ? 'same' : model ?? 'default'}
        onChange={({ target }) => onChange(target.value === 'same' ? {} : withModel(value, target.value, models))}>
        {inherit && <option value="same">Same as main, {choiceName({ model: inherit.model, effort: null }, models)}</option>}
        {models.map((m) => <option key={m.value} value={m.value}>{m.value === 'default' ? `Default, ${modelName(m.id)}` : modelName(m.id)}</option>)}
        {!known && model !== null && <option value={model}>{model}, no longer offered</option>}
      </select>
      <select aria-label={label('Effort')} disabled={disabled || efforts.length === 0} className={`${SELECT} grow basis-32`} value={isSameEffort ? 'same' : value.effort ?? 'default'}
        onChange={({ target }) => {
          const { effort: _, ...rest } = value;
          onChange(target.value === 'same' ? rest : { ...rest, effort: target.value === 'default' ? null : target.value as Effort });
        }}>
        {isSame && <option value="same">Same as main{inherit.effort ? `, ${EFFORT_WORDS[inherit.effort]}` : ''}</option>}
        <option value="default">Default effort</option>
        {efforts.map((effort) => <option key={effort} value={effort}>{capital(EFFORT_WORDS[effort])} effort</option>)}
      </select>
    </div>
  );
}

const FILL: Record<Level, string> = { fine: 'bg-soft', close: 'bg-wait', full: 'bg-fault' };
export function Meter({ name, percent, level = 'fine' }: { name: string; percent: number | null; level?: Level }) {
  return (
    <span role="meter" aria-label={name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? 0} aria-valuetext={percent === null ? 'Not known yet' : `${percent}%`} className="block h-1.5 overflow-hidden rounded-tag bg-raised">
      <span className={`block h-full rounded-tag ${FILL[level]}`} style={{ width: percent ? `max(0.375rem, ${percent}%)` : 0 }} />
    </span>
  );
}

/** How much of the owner's Claude plan is used, as Claude last reported it. */
export function PlanLimits() {
  const { limits } = useAppState();
  const now = useNow();
  if (!limits) return <p className="text-tag text-soft">Your plan’s limits show up after the next answer from Claude.</p>;
  return (
    <ul className="grid gap-3">
      {limits.windows.map((window) => {
        const { name, percent, level, resets } = limitOf(window, now);
        return (
          <li key={window.name} className="grid gap-1.5">
            <span className="flex items-baseline justify-between text-small"><span>{name}</span><span className="font-medium">{percent === null ? '' : `${percent}%`}</span></span>
            <Meter name={name} percent={percent} level={level} />
            <span className="flex flex-wrap items-center gap-x-2 text-tag text-soft">
              {level !== 'fine' && <span className={`inline-flex items-center gap-1 font-medium ${level === 'full' ? 'text-fault' : 'text-wait'}`}><Glyph name="alert" />{level === 'full' ? 'Full' : 'Almost full'}</span>}
              <span>{resets}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
export const measuredAt = (at: string) => `Claude reported this at ${clock(at)}, with its last answer.`;

type Details = ReturnType<Workspace['agentDetails']>;

/** Everything about one agent's Claude Code session that the terminal would show. */
export function ClaudeControls({ agent, chat }: { agent: Agent; chat: string }) {
  const { models } = useAppState();
  const { busy, problem, run } = useAction();
  const [clearing, setClearing] = useState(false);
  const [details, setDetails] = useState<Details>();
  useEffect(() => { get<Details>(`agents/details?agent=${encodeURIComponent(agent.id)}`).then(setDetails, () => {}); }, [agent.id, agent.contextUsed]);
  const isOver = agent.state === 'stopped';
  const takesCommands = agent.state === 'idle' || agent.state === 'working';
  const percent = agent.contextMax > 0 ? Math.round((agent.contextUsed / agent.contextMax) * 100) : 0;
  const answered = agent.modelUsed && modelName(agent.modelUsed);
  return (
    <section aria-label="Claude" className="grid gap-4 border-t border-line pt-4">
      <div className="grid gap-1.5">
        <h3 className="type-name text-small">Model and effort</h3>
        <ChoiceFields value={agent} disabled={busy || isOver} onChange={({ model = null, effort = null }) => void run(() => post('agents/use', {
          // Only what changed: the other one may have changed a moment ago, and isn't on this screen yet.
          agents: [agent.id], ...(model !== agent.model && { model }), ...(effort !== agent.effort && { effort }),
        }))} />
        {answered && <p className="text-tag text-soft">{answered} answered last{answered !== choiceName({ model: agent.model, effort: null }, models) && !isOver && '. The new choice counts from the next step on'}</p>}
        <Problem>{problem}</Problem>
      </div>

      <div className="grid gap-1.5">
        <h3 className="type-name text-small">Memory</h3>
        {agent.contextUsed > 0 ? (
          <>
            <Meter name={`Memory of ${agent.name}`} percent={percent} />
            <p className="flex justify-between text-tag text-soft"><span>{short(agent.contextUsed)} of {short(agent.contextMax)} tokens</span><span>{percent}%</span></p>
            {details && details.context.length > 0 && (
              <details className="text-small"><summary className="text-soft hover:text-fg">What fills it</summary>
                <dl className="mt-1.5 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1">
                  {details.context.toSorted((a, b) => b.tokens - a.tokens).map((part) => <div key={part.name} className="contents"><dt className="text-soft">{part.name}</dt><dd className="text-right tabular-nums">{short(part.tokens)}</dd></div>)}
                </dl>
              </details>
            )}
          </>
        ) : <p className="text-small text-soft">Empty</p>}
        {!isOver && (
          <div className="mt-1 flex flex-wrap gap-2">
            <Button disabled={busy || !takesCommands || agent.contextUsed === 0} title="Shortens the conversation to a summary" onClick={() => void run(() => post(`chats/${chat}/messages`, { id: crypto.randomUUID(), text: agent.task ? `@${agent.name} /compact` : '/compact', now: false }))}>Compact</Button>
            <Button disabled={!agent.sessionId && agent.contextUsed === 0} onClick={() => setClearing(true)}>Clear memory</Button>
          </div>
        )}
      </div>

      <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-y-1.5 text-small break-words">
        <dt className="text-soft">Used</dt><dd>{short(agent.tokensRead)} tokens read, {short(agent.tokensWritten)} written{agent.cost > 0 && <span className="text-soft">, worth {dollars(agent.cost)}</span>}</dd>
        {details && details.tools.length > 0 && <><dt className="text-soft">Connected</dt><dd>{details.tools.map(({ name, status }) => <span key={name} className="block">{name} <span className={status === 'failed' ? 'text-fault' : 'text-soft'}>{STATUS[status] ?? status}</span></span>)}</dd></>}
      </dl>
      {clearing && <ClearMemory agents={[agent]} onClose={() => setClearing(false)} />}
    </section>
  );
}
const STATUS: Record<string, string> = { connected: 'works', failed: 'could not connect', 'needs-auth': 'needs a login', pending: 'is connecting', disabled: 'is turned off' };

export function ClearMemory({ agents, onClose }: { agents: Agent[]; onClose: () => void }) {
  const names = agents.map((a) => a.name).join(' and ');
  return (
    <Confirm title={`Clear the memory of ${names}?`} action={`Clear memory of ${names}`} onClose={onClose} onConfirm={async () => { for (const agent of agents) await post('agents/clear', { agent: agent.id }); }}>
      The conversation with Claude starts again from nothing. Files, commits, and the messages in this app stay{agents.some((a) => a.task) ? ', and the agent gets its prompt again' : ''}.
    </Confirm>
  );
}

/** The same choice for everyone in a team, and for agents that main adds later. */
export function ChoiceForAll({ agents, main }: { agents: Agent[]; main: Agent }) {
  const [choice, setChoice] = useState<Partial<Choice>>({ model: main.model, effort: main.effort });
  const { busy, problem, run } = useAction();
  const [isOpen, setOpen] = useState(false);
  const use = () => void run(() => post('agents/use', { agents: agents.filter((a) => a.state !== 'stopped').map((a) => a.id), model: choice.model ?? null, effort: choice.effort ?? null })).then((ok) => { if (ok) setOpen(false); });
  if (!isOpen) return <Button onClick={() => { setChoice({ model: main.model, effort: main.effort }); setOpen(true); }}>Model for everyone</Button>;
  return (
    <div className="grid w-full gap-3 rounded-control border border-line p-3">
      <ChoiceFields value={choice} onChange={setChoice} of="everyone" />
      <p className="text-small text-soft">Also counts for agents that main adds later.</p>
      <Problem>{problem}</Problem>
      <div className="flex justify-end gap-2"><Button onClick={() => setOpen(false)}>Go back</Button><Button look="primary" disabled={busy} onClick={use}>Use for everyone</Button></div>
    </div>
  );
}

export function SidebarUsage({ isHere }: { isHere: boolean }) {
  return (
    <section aria-label="Claude usage" className="grid gap-2.5 px-2.5 text-small">
      <Link to="/usage" aria-current={isHere ? 'page' : undefined} className="type-name -mx-2.5 rounded-control px-2.5 py-1.5 hover:bg-raised aria-[current=page]:bg-raised">Claude usage</Link>
      <PlanLimits />
    </section>
  );
}
