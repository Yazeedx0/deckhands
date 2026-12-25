import { useEffect, useRef, useState } from 'react';
import type { PromptVersion } from '../../server/src/tasks.ts';
import { ActivityList, isStep } from './ActivityView.tsx';
import { get, post } from './api.ts';
import { Button, clock, Confirm, lasting, Problem, StateMark, useAction, useNow } from './bits.tsx';
import { ClaudeControls } from './Claude.tsx';
import { compose } from './compose.ts';
import { nameOf, shownState } from './conversation.ts';
import { AgentCreature } from './Creature.tsx';
import { PromptText } from './Decisions.tsx';
import { useAppState, useList } from './live.ts';
import { go, Link, withQuery } from './route.tsx';

const NONE: never[] = [];

export function AgentPanel({ chat, name }: { chat: string; name: string }) {
  const state = useAppState();
  const now = useNow();
  const task = state.tasks.find((t) => t.id === chat);
  const agent = state.agents.find((a) => a.name === name && (a.task === chat || (a.task === null && a.project === (task?.project ?? chat))));
  const { busy, problem, run } = useAction();
  const [stopping, setStopping] = useState(false);
  const [prompts, setPrompts] = useState<PromptVersion[]>([]);
  const version = agent?.task ? task?.prompts[agent.name]?.version : undefined;
  useEffect(() => { if (version) get<PromptVersion[]>(`tasks/${chat}/prompts/${name}`).then(setPrompts, () => {}); }, [chat, name, version]);
  const loadedInbox = useList('inboxes', agent?.id);
  const inbox = loadedInbox ?? NONE;
  const activity = useList('activity', agent?.id);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { title.current?.focus({ preventScroll: true }); }, []);

  const back = <Link to={withQuery({ agent: null })} className="text-small text-soft underline-offset-2 hover:text-fg hover:underline">Back to the team</Link>;
  if (!agent) return <div className="grid gap-3 p-4">{back}<p className="text-small">There is no {name} in this chat.</p></div>;

  const blockers = state.blockers.filter((b) => b.task === chat || b.task === agent.project);
  const act = (what: string) => void run(() => post(`agents/${what}`, { agent: agent.id }));
  const waiting = inbox.filter((m) => m.state === 'waiting').length;
  const prompt = prompts.at(-1);
  const canPause = agent.state === 'working' || agent.state === 'idle';
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] content-start gap-5 p-4">
      <div className="grid gap-3">
        {back}
        <div className="flex items-center gap-4">
          <AgentCreature id={agent.id} size={88} live />
          <div className="grid min-w-0 flex-1 gap-1">
            <h2 ref={title} tabIndex={-1} className="type-name text-title break-words outline-none">{agent.name}</h2><StateMark state={shownState(agent, blockers)} />
            <p className="text-small break-words text-soft">{agent.job}</p>
          </div>
        </div>
        {blockers.filter((b) => b.blocked === agent.id || b.by === agent.id).map((b) => (
          <p key={b.blocked + b.by} className="rounded-control border border-fault px-3 py-2 text-small">{b.blocked === agent.id ? <>Waiting for {b.by === 'owner' ? 'you' : nameOf(b.by)}</> : <>Blocks {nameOf(b.blocked)}</>}, {lasting(b.since, now)}: {b.reason}</p>
        ))}
        {agent.problem && <Problem>{agent.problem}</Problem>}
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => compose(chat, `@${agent.name} `)}>Write to {agent.name}</Button>
          <Button onClick={() => go(`/chats/${chat}/activity?of=${agent.name}&agent=${agent.name}`)}>Open session</Button>
          {canPause && <Button disabled={busy} onClick={() => act('pause')}>Pause</Button>}
          {(agent.state === 'paused' || agent.state === 'failed') && <Button look="primary" disabled={busy} onClick={() => act('resume')}>{agent.state === 'paused' ? 'Resume' : 'Try again'}</Button>}
          {agent.task && agent.state !== 'stopped' && agent.state !== 'not-started' && <Button onClick={() => setStopping(true)}>Stop</Button>}
        </div>
        <Problem>{problem}</Problem>
        {stopping && <Confirm title={`Stop ${agent.name}?`} action={`Stop ${agent.name}`} onClose={() => setStopping(false)} onConfirm={() => post('agents/stop', { agent: agent.id })}>It ends for this task and can’t be started again. Its commits and messages are kept. To only hold it for a while, use Pause.</Confirm>}
      </div>

      <ClaudeControls agent={agent} chat={chat} />

      <dl className="grid grid-cols-[6rem_1fr] gap-y-1.5 border-t border-line pt-4 text-small">
        <dt className="text-soft">Branch</dt><dd className="type-code break-all">{agent.task ? `work/${agent.task}/${agent.name}` : task ? `agents/${task.id}` : 'None, reads the project'}</dd>
        {agent.task && <><dt className="text-soft">Before the PR</dt><dd><label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-fg" checked={agent.reviewer} disabled={busy} onChange={(e) => void run(() => post('agents/reviewer', { agent: agent.id, reviewer: e.target.checked }))} />Must agree</label></dd></>}
      </dl>

      {prompt && (
        <details className="border-t border-line pt-4"><summary className="type-name text-small">Prompt <span className="font-normal text-soft">{prompt.author === 'owner' ? 'edited by you' : 'written by main'}{prompts.length > 1 && `, version ${prompt.version}`}</span></summary><div className="mt-3"><PromptText prompt={prompt} /></div></details>
      )}

      <details open className="border-t border-line pt-4">
        <summary className="type-name text-small">Inbox <span className="font-normal text-soft">{!loadedInbox ? 'Loading…' : waiting > 0 ? `${waiting} not read yet` : 'all read'}</span></summary>
        <ul className="mt-2 grid">
          {inbox.toReversed().slice(0, 30).map((m) => (
            <li key={m.id} className="border-t border-line first:border-t-0"><Link to={`/chats/${m.chat}?message=${encodeURIComponent(m.from === 'owner' ? m.id.slice(0, m.id.lastIndexOf('/')) : m.id)}`} className="grid gap-0.5 py-2 text-small hover:bg-raised">
              <span className="flex justify-between gap-2"><span className="font-medium">{nameOf(m.from)}</span><span className={`text-tag ${m.state === 'failed' ? 'text-fault' : m.state === 'waiting' ? 'text-fg' : 'text-soft'}`}>{m.state === 'waiting' ? 'Waiting' : m.state === 'read' ? 'Read' : 'Not delivered'}, {clock(m.createdAt)}</span></span>
              <span className="line-clamp-2 break-words text-soft">{m.text}</span></Link></li>
          ))}
          {loadedInbox?.length === 0 && <li className="py-2 text-small text-soft">Nothing was sent to {agent.name} yet.</li>}
        </ul>
      </details>

      <section aria-label="Latest activity" className="border-t border-line pt-4">
        <div className="flex items-baseline justify-between"><h3 className="type-name text-small">Latest activity</h3>{task && <button type="button" onClick={() => go(`/chats/${chat}/activity?of=${agent.name}`)} className="text-small text-soft underline-offset-2 hover:text-fg hover:underline">See all</button>}</div>
        {activity ? <ActivityList items={activity.filter(isStep).toReversed().slice(0, 8)} /> : <p className="py-2 text-small text-soft">Loading…</p>}
      </section>
    </div>
  );
}
