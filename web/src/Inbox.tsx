import { useState } from 'react';
import { post } from './api.ts';
import { Button, clock, dayOf } from './bits.tsx';
import { nameOf } from './conversation.ts';
import { AgentCreature } from './Creature.tsx';
import { DeleteMessage } from './Delete.tsx';
import { useAppState, useList } from './live.ts';
import { Link } from './route.tsx';
import { isSoundOn, setSound } from './sound.ts';

const NONE: never[] = [];

/** Every message sent to the owner, from all chats, newest first. */
export function Inbox() {
  const state = useAppState();
  const [sound, setSoundShown] = useState(isSoundOn);
  const loaded = useList('inboxes', 'owner');
  const messages = loaded ?? NONE;
  const place = (chat: string) => state.tasks.find((t) => t.id === chat)?.title ?? state.projects.find((p) => p.id === chat)?.name ?? '';
  const unread = messages.filter((m) => m.state === 'waiting');
  const read = () => void post('inbox/read', { ids: unread.map((m) => m.id) }).catch(() => {});
  const shown = messages.toReversed();
  return (
    <div className="mx-auto w-full max-w-[52rem] px-4 py-6 md:px-6">
      <header className="flex flex-wrap items-center gap-3 pb-4">
        <h1 className="type-display mr-auto text-stage">Inbox</h1>
        <label className="flex items-center gap-2 text-small"><input type="checkbox" className="size-4 accent-fg" checked={sound} onChange={(e) => { setSound(e.target.checked); setSoundShown(e.target.checked); }} />Sound for new messages</label>
        {unread.length > 0 && <Button onClick={read}>Mark all as read</Button>}
      </header>
      {!loaded && <p className="text-soft">Loading…</p>}
      {loaded?.length === 0 && <p className="max-w-prose text-soft">Messages that agents send to you show up here, from every chat.</p>}
      <ul>
        {shown.map((m, i) => (
          <li key={m.id}>
            {(i === 0 || dayOf(m.createdAt) !== dayOf(shown[i - 1]!.createdAt)) && <p className="mt-5 border-b border-line pb-1.5 text-small text-soft first:mt-0">{dayOf(m.createdAt)}</p>}
            <div className="group relative border-b border-line">
            <Link to={`/chats/${m.chat}?message=${encodeURIComponent(m.id)}`}
              className={`flex gap-3 border-l-2 py-3 pr-10 pl-3 hover:bg-surface ${m.state === 'waiting' ? 'border-l-you' : 'border-l-transparent'}`}>
              <span className="size-7 shrink-0"><AgentCreature id={m.from} size={28} /></span>
              <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="flex flex-wrap items-baseline gap-x-2 text-small">
                <span className={m.state === 'waiting' ? 'type-name text-body' : 'text-body'}>{nameOf(m.from)}</span>
                <span className="min-w-0 truncate text-soft">{place(m.chat)}</span>
                {m.state === 'waiting' && <span className="font-medium text-you">New</span>}
                <time dateTime={m.createdAt} className="ml-auto text-tag text-soft">{clock(m.createdAt)}</time>
              </span>
              <span className={`line-clamp-2 text-small break-words ${m.state === 'waiting' ? '' : 'text-soft'}`}>{m.text}</span>
              </span>
            </Link>
            <DeleteMessage ids={[m.id]} from={m.from} to={[{ id: 'owner', state: m.state }]} label={`Delete message from ${nameOf(m.from)}`} className="absolute top-2 right-1 opacity-0 group-hover:opacity-100" />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
