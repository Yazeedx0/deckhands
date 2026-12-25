import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Message } from '../../server/src/messages.ts';
import { post } from './api.ts';
import { clock, dayOf, Glyph } from './bits.tsx';
import { Composer } from './Composer.tsx';
import { entriesOf, nameOf, type Entry } from './conversation.ts';
import { AgentCreature } from './Creature.tsx';
import { Decisions } from './Decisions.tsx';
import { DeleteMessage } from './Delete.tsx';
import { useAppState, useList } from './live.ts';
import { Link } from './route.tsx';

const NONE: never[] = [];

export function Chat({ chat, target }: { chat: string; target: string | null }) {
  const state = useAppState();
  const messages = useList('chats', chat);
  const entries = useMemo(() => entriesOf(messages ?? NONE), [messages]);
  const task = state.tasks.find((t) => t.id === chat);
  const project = state.projects.find((p) => p.id === (task?.project ?? chat))!;
  const team = state.agents.filter((a) => a.id === `${project.id}/main` || (task && a.task === task.id));
  const hasPullRequest = state.pullRequests.some((p) => p.task === chat);
  const unread = state.unread[chat] ?? 0;
  const waitingHere = state.needsYou.filter((n) => n.task === chat).map((n) => n.kind + (n.agent ?? '')).join();
  const { list, content, atNewest, toNewest, look } = useReading(chat, messages ?? NONE, target, `${waitingHere} ${task?.state}`);

  const isOver = task?.state === 'merged' || task?.state === 'cancelled';
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={list} role="log" aria-label="Messages" tabIndex={0} onScroll={look} className="relative min-h-0 flex-1 overflow-y-auto px-4 md:px-6">
          <div ref={content} className="pt-4 pb-6">
            {!messages && <p className="text-soft">Loading…</p>}
            {messages && entries.length === 0 && <p className="max-w-prose text-soft">{task ? 'Main is reading your request.' : `Ask main anything about ${project.name}. To build something, start a new task.`}</p>}
            {entries.map((entry, i) => (
              <Fragment key={entry.key}>
                {dayOf(entry.at) !== (i > 0 ? dayOf(entries[i - 1]!.at) : '') && <p className="mt-6 mb-1 border-b border-line pb-1.5 text-small text-soft first:mt-0">{dayOf(entry.at)}</p>}
                <MessageEntry entry={entry} chat={chat} hasPullRequest={hasPullRequest} isTarget={target === entry.key} />
              </Fragment>
            ))}
            <Decisions chat={chat} />
          </div>
        </div>
        {!atNewest && <button type="button" onClick={toNewest} className="absolute bottom-3 left-1/2 z-10 flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-control border border-line-strong bg-raised px-3 text-small font-medium hover:bg-line"><Glyph name="down" />{unread > 0 ? `${unread} new` : 'Newest'}</button>}
      </div>
      {isOver
        ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line px-4 py-4 md:px-6">
            {task.state === 'merged' && <span className="flex flex-wrap gap-1">{team.map((a) => <AgentCreature key={a.id} id={a.id} size={32} mood="happy" />)}</span>}
            <p className="text-small text-soft">This task is {task.state}. Its history is kept here until you delete it.</p>
          </div>
        )
        : <Composer key={chat} chat={chat} team={team} />}
    </div>
  );
}

/**
 * Follows new messages for someone who is at the newest ones, and leaves everyone else where they are.
 * A message counts as read once it was on screen.
 */
function useReading(chat: string, messages: Message[], target: string | null, waitingHere: string) {
  const list = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [atNewest, setAtNewest] = useState(true);
  const follows = useRef(true);
  const jumped = useRef<string>(undefined);
  const sent = useRef(new Set<string>());
  const unread = useRef<Message[]>([]);
  unread.current = messages.filter((m) => m.to === 'owner' && m.state === 'waiting');

  /** Where the newest things are: the end, or if a long card is there, its start with the last message above it. */
  const newest = () => {
    const el = list.current!;
    const end = el.scrollHeight - el.clientHeight;
    const cards = el.querySelector<HTMLElement>('[data-decisions]');
    if (!cards) return end;
    const last = [...el.querySelectorAll<HTMLElement>('article')].at(-1);
    return Math.max(0, Math.min(end, cards.offsetTop - Math.min((last?.offsetHeight ?? 0) + 40, el.clientHeight * 0.4)));
  };
  const look = () => {
    const el = list.current;
    if (!el) return;
    follows.current = el.scrollTop > newest() - 60;
    setAtNewest(follows.current);
    if (document.visibilityState !== 'visible') return;
    const view = el.getBoundingClientRect();
    const seen = unread.current.filter((m) => {
      if (sent.current.has(m.id)) return false;
      const box = document.getElementById(`message-${m.id}`)?.getBoundingClientRect();
      return box !== undefined && Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top) >= Math.min(box.height, 48);
    }).map((m) => m.id);
    if (seen.length === 0) return;
    for (const id of seen) sent.current.add(id);
    void post('inbox/read', { ids: seen }).catch(() => { for (const id of seen) sent.current.delete(id); });
  };
  const toNewest = () => { list.current!.scrollTop = newest(); look(); };

  useLayoutEffect(() => {
    if (messages.length === 0) return;
    if (target && jumped.current !== target) {
      const el = document.getElementById(`message-${target}`);
      if (el) { jumped.current = target; el.scrollIntoView({ block: 'center' }); return look(); }
    }
    // Nothing moves while the owner is filling something in there.
    const isEditing = list.current!.contains(document.activeElement) && document.activeElement!.matches('input, textarea');
    if (follows.current && !isEditing) toNewest(); else look();
  }, [messages, target, waitingHere]);
  useEffect(() => {
    // Also when the window changes size, or text above gets longer.
    const observer = new ResizeObserver(look);
    observer.observe(list.current!);
    observer.observe(content.current!);
    document.addEventListener('visibilitychange', look);
    return () => { observer.disconnect(); document.removeEventListener('visibilitychange', look); };
  }, [chat]);
  return { list, content, atNewest, toNewest, look };
}

const LONG = 1_400;

function MessageEntry({ entry, chat, hasPullRequest, isTarget }: { entry: Entry; chat: string; hasPullRequest: boolean; isTarget: boolean }) {
  const { ids, from, to, text, at, continues, isBlocker } = entry;
  const isMine = from === 'owner';
  const forMe = to.some((t) => t.id === 'owner');
  const edge = isBlocker ? 'border-fault' : isMine || forMe ? 'border-you' : from === 'app' ? 'border-dashed border-line-strong' : 'border-transparent';
  return (
    <article id={`message-${entry.key}`} aria-label={`${nameOf(from)} to ${to.map((t) => nameOf(t.id)).join(', ')}`}
      className={`group relative -mx-2 max-w-[52rem] border-l-2 pr-10 pl-12 ${continues ? 'mt-1 py-1' : 'mt-3 py-1.5'} ${edge} ${isMine ? 'rounded-r-control bg-surface' : ''} ${isTarget ? 'arrived outline outline-line-strong' : ''}`}>
      {!continues && (
        <header className="flex flex-wrap items-baseline gap-x-2 text-small">
          <AgentCreature id={from} size={28} className="absolute! top-1.5 left-2.5" />
          <span className="type-name text-body">{nameOf(from)}</span>
          <span className="text-soft">to {to.map((t) => nameOf(t.id)).join(', ')}</span>
          {isBlocker && <span className="font-medium text-fault">Blocked</span>}
          <time dateTime={at} className="text-tag text-soft">{clock(at)}</time>
        </header>
      )}
      <Folded text={text}>
        {isMine ? <p className="break-words whitespace-pre-wrap"><OwnText text={text} {...(hasPullRequest && { pullRequestOf: chat })} /></p> : <Prose text={text} {...(hasPullRequest && { pullRequestOf: chat })} />}
      </Folded>
      <Delivery to={to} />
      <DeleteMessage ids={ids} from={from} to={to} className="absolute top-1 right-1 opacity-0 group-hover:opacity-100" />
    </article>
  );
}

/** Long texts start folded. */
export function Folded({ text, children }: { text: string; children: ReactNode }) {
  const isLong = text.length > LONG || text.split('\n').length > 24;
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className={isLong && !open ? 'max-h-60 overflow-hidden mask-b-from-60%' : ''}>{children}</div>
      {isLong && <button type="button" onClick={() => setOpen(!open)} className="mt-1 text-small font-medium underline underline-offset-2">{open ? 'Show less' : 'Show all'}</button>}
    </>
  );
}

/** Whether the agents have really taken the message in. Read is the normal case, so it is only said for the owner's own messages. */
function Delivery({ to }: { to: Entry['to'] }) {
  const agents = to.filter((t) => t.id !== 'owner');
  const said = (['waiting', 'failed', 'read'] as const).flatMap((state) => {
    const names = agents.filter((t) => t.state === state).map((t) => nameOf(t.id));
    return names.length ? [{ state, names: names.join(', ') }] : [];
  });
  return (
    <p className="flex flex-wrap gap-x-3 text-tag text-soft">
      {said.map(({ state, names }) => (
        <span key={state} className={`inline-flex items-center gap-1 ${state === 'failed' ? 'text-fault' : ''}`}>
          {state === 'waiting' ? <svg viewBox="0 0 12 12" className="size-2.5" fill="none" stroke="currentColor" strokeWidth="1.800" strokeDasharray="2.200 2.200" aria-hidden="true"><circle cx="6" cy="6" r="4.500" /></svg> : <Glyph name={state === 'read' ? 'check' : 'cross'} className="size-2.5!" />}
          {state === 'waiting' ? `Waiting for ${names} to read it` : state === 'read' ? `Read by ${names}` : `Not delivered to ${names}`}
        </span>
      ))}
    </p>
  );
}

/** The owner's text as typed, with mentions and places in the code marked. */
export function OwnText({ text, pullRequestOf }: { text: string; pullRequestOf?: string }) {
  return text.split(/((?<![\w.@-])@[a-z][\w-]*|`[^`\n]+`)/i).map((part, i) => {
    if (i % 2 === 0) return part;
    if (part.startsWith('@')) return <strong key={i} className="font-semibold text-you">{part}</strong>;
    return <span key={i} className="prose"><CodeText text={part.slice(1, -1)} {...(pullRequestOf && { pullRequestOf })} /></span>;
  });
}

/** Code in a sentence. A place such as export.ts:12 leads to that line of the PR. */
function CodeText({ text, pullRequestOf }: { text: string; pullRequestOf?: string }) {
  const place = /^([\w./@()[\]-]+):(\d+)$/.exec(text);
  if (!place || !pullRequestOf) return <code>{text}</code>;
  return <Link to={`/chats/${pullRequestOf}/pr?${new URLSearchParams({ file: place[1]!, line: place[2]! })}`}><code>{text}</code></Link>;
}

/** Text from an agent. Nothing in it can load or run anything. */
export function Prose({ text, pullRequestOf }: { text: string; pullRequestOf?: string }) {
  return (
    <div className="prose break-words">
      <Markdown remarkPlugins={[remarkGfm]} components={{
        a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
        img: ({ src, alt }) => <a href={typeof src === 'string' ? src : undefined} target="_blank" rel="noreferrer">{alt || 'Picture'}</a>,
        code: ({ children, className }) => (typeof children === 'string' && !className ? <CodeText text={children} {...(pullRequestOf && { pullRequestOf })} /> : <code className={className}>{children}</code>),
      }}>{text}</Markdown>
    </div>
  );
}
