import { useState } from 'react';
import type { Message } from '../../server/src/messages.ts';
import type { Task } from '../../server/src/tasks.ts';
import { post } from './api.ts';
import { Confirm, Glyph } from './bits.tsx';
import { nameOf } from './conversation.ts';
import { useAppState, useIsLocal } from './live.ts';
import { go } from './route.tsx';

const listed = (names: string[]) => new Intl.ListFormat('en', { type: 'conjunction' }).format(names);

/** What an agent has in its memory can't be taken back, so the owner hears about that first. */
function remembers(from: string, to: { id: string; state: Message['state'] }[]): string {
  const agents = to.filter((t) => t.id !== 'owner');
  const read = agents.filter((t) => t.state === 'read').map((t) => nameOf(t.id));
  const waiting = agents.filter((t) => t.state === 'waiting').map((t) => nameOf(t.id));
  return [
    from !== 'owner' && from !== 'app' && `${nameOf(from)} wrote it and still remembers it.`,
    read.length > 0 && `${listed(read)} ${read.length > 1 ? 'have read it and still remember it' : 'has read it and still remembers it'}.`,
    waiting.length > 0 && `${listed(waiting)} ${waiting.length > 1 ? 'have not read it yet, so they never will' : 'has not read it yet, so it never will'}.`,
  ].filter(Boolean).join(' ');
}

/** ids: every copy of the message, because one to several agents is saved once for each. */
export function DeleteMessage({ ids, from, to, label = 'Delete message', className = '' }: { ids: string[]; from: string; to: { id: string; state: Message['state'] }[]; label?: string; className?: string }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <button type="button" aria-label={label} title="Delete message" onClick={() => setAsking(true)}
        className={`grid size-7 place-items-center rounded-control text-soft hover:bg-raised hover:text-fault focus-visible:opacity-100 pointer-coarse:opacity-100 ${className}`}><Glyph name="bin" className="size-3.5!" /></button>
      {asking && (
        <Confirm title="Delete this message?" action="Delete message" onClose={() => setAsking(false)} onConfirm={() => post('messages/delete', { ids })}>
          It disappears from the chat and the inbox for good. {remembers(from, to)}
        </Confirm>
      )}
    </>
  );
}

export function DeleteMessages({ chat, onClose }: { chat: string; onClose: () => void }) {
  return (
    <Confirm title="Delete all messages of this chat?" action="Delete all messages" onClose={onClose} onConfirm={() => post(`chats/${chat}/delete-messages`)}>
      They disappear from the chat and the inbox for good. Messages that an agent still has to read stay, so the work goes on. Agents still remember what they have read. To change that, clear their memory.
    </Confirm>
  );
}

export function DeleteTask({ task, onClose }: { task: Task; onClose: () => void }) {
  const isLocal = useIsLocal(task.id);
  const pullRequest = useAppState().pullRequests.find((p) => p.task === task.id);
  const isActive = task.state !== 'merged' && task.state !== 'cancelled';
  const code = !pullRequest ? 'Code that they have written for it is gone too.'
    : !isLocal ? `PR #${pullRequest.number} stays ${task.state === 'in-review' ? 'open ' : ''}on GitHub.`
      : task.state === 'merged' ? 'What you put in your folder stays there.' : `PR #${pullRequest.number} is not in your folder, so its code is gone too.`;
  return (
    <Confirm title={`Delete “${task.title}”?`} action="Delete task" onClose={onClose} onConfirm={async () => { await post(`tasks/${task.id}/delete`); go(`/chats/${task.project}`, true); }}>
      {isActive && 'Its agents stop. '}Its chat, its plan, and its agents with their files are deleted for good. {code}
    </Confirm>
  );
}
