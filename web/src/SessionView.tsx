import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Agent } from '../../server/src/agents.ts';
import type { Message } from '../../server/src/messages.ts';
import { ActivityStep } from './ActivityView.tsx';
import { Folded, OwnText, Prose } from './Chat.tsx';
import { clock, Glyph, StateMark } from './bits.tsx';
import { Composer } from './Composer.tsx';
import { nameOf, shownState } from './conversation.ts';
import { AgentCreature } from './Creature.tsx';
import { useAppState, useList } from './live.ts';
import { linesOf } from './session-lines.ts';
import { choiceName, limitOf, modelName, short } from './usage.ts';

const NONE: never[] = [];

/** One agent's Claude Code session, the way a terminal shows it. */
export function SessionView({ chat, agent, team }: { chat: string; agent: Agent; team: Agent[] }) {
  const steps = useList('activity', agent.id);
  const inbox = useList('inboxes', agent.id);
  const messages = useList('chats', chat);
  const lines = useMemo(() => linesOf(agent.id, steps ?? NONE, inbox ?? NONE, messages ?? NONE), [agent.id, steps, inbox, messages]);
  const log = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(true);
  const follows = useRef(true);
  const toEnd = () => { log.current!.scrollTop = log.current!.scrollHeight; };
  // Follows the work for someone who is at the end, and leaves everyone else where they are.
  useLayoutEffect(() => { if (follows.current) toEnd(); }, [lines]);
  const look = () => { const el = log.current!; follows.current = el.scrollHeight - el.clientHeight - el.scrollTop < 60; setAtEnd(follows.current); };
  const isLoaded = steps && inbox && messages;
  return (
    <>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={log} role="log" aria-label={`Session of ${agent.name}`} tabIndex={0} onScroll={look} className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 md:px-6">
          {!isLoaded && <p className="text-soft">Loading…</p>}
          {isLoaded && lines.length === 0 && <p className="max-w-prose text-soft">{agent.name} has not started yet. What it writes and does will show up here.</p>}
          {isLoaded && (steps.length >= 200) && <p className="py-2 text-small text-soft">Older steps are left out.</p>}
          {lines.map((line) => (line.kind === 'message' ? <Said key={line.key} message={line.message} agent={agent.id} />
            : line.step.kind === 'note' ? <div key={line.key} className="max-w-[52rem] py-2"><Folded text={line.step.input}><Prose text={line.step.input} /></Folded></div>
              : line.step.kind === 'context' ? <p key={line.key} className="my-2 border-y border-line py-1.5 text-small text-soft">{line.step.title}</p>
                : <ActivityStep key={line.key} item={line.step} />))}
        </div>
        {!atEnd && <button type="button" onClick={toEnd} className="absolute bottom-3 left-1/2 z-10 flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-control border border-line-strong bg-raised px-3 text-small font-medium hover:bg-line"><Glyph name="down" />Newest</button>}
      </div>
      <StatusLine agent={agent} />
      {agent.state === 'stopped' || (agent.state === 'not-started' && agent.task) ? null : <Composer key={agent.id} chat={chat} team={team} to={agent.name} />}
    </>
  );
}

function Said({ message, agent }: { message: Message; agent: string }) {
  const isOwn = message.from === agent;
  const isYours = message.from === 'owner' || message.to === 'owner';
  return (
    <article aria-label={`${nameOf(message.from)} to ${nameOf(message.to)}`} className={`my-2 max-w-[52rem] rounded-r-control border-l-2 bg-surface px-3 py-2 ${isYours ? 'border-you' : 'border-line-strong'}`}>
      <p className="flex items-baseline gap-2 text-small"><span className="font-medium">{isOwn ? `To ${message.to === 'owner' ? 'you' : nameOf(message.to)}` : nameOf(message.from)}</span><time dateTime={message.createdAt} className="text-tag text-soft">{clock(message.createdAt)}</time>{message.state === 'waiting' && !isOwn && <span className="text-tag text-soft">not read yet</span>}</p>
      <Folded text={message.text}>{message.from === 'owner' ? <p className="break-words whitespace-pre-wrap"><OwnText text={message.text} /></p> : <Prose text={message.text} />}</Folded>
    </article>
  );
}

function StatusLine({ agent }: { agent: Agent }) {
  const { models, limits, blockers } = useAppState();
  const first = limits?.windows[0] && limitOf(limits.windows[0], Date.now());
  const chosen = choiceName(agent, models);
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-line px-4 py-2 text-tag text-soft md:px-6">
      <span className="flex items-center gap-2"><AgentCreature id={agent.id} size={24} live /><StateMark state={shownState(agent, blockers)} /></span>
      <span>{agent.modelUsed && !chosen.startsWith(modelName(agent.modelUsed)) ? `${modelName(agent.modelUsed)}, then ${chosen}` : chosen}</span>
      {agent.contextMax > 0 && <span>Memory {short(agent.contextUsed)} of {short(agent.contextMax)}</span>}
      <span>{short(agent.tokensWritten)} tokens written</span>
      {first && first.percent !== null && <span className="max-sm:hidden">{first.name} limit {first.percent}%</span>}
    </div>
  );
}
