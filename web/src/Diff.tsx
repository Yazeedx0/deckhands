import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { get, post } from './api.ts';
import { Button, Problem, useAction } from './bits.tsx';
import { useDraft } from './drafts.ts';
import { parsePatch } from './patch.ts';

const LIMIT = 1_500;
const LOOK = { same: '', added: 'bg-up-tint', removed: 'bg-fault-tint' };

/** One file's change. Choosing a line number opens a question to the agent that wrote the file. */
export function Diff({ task, file, from, to, author, line: target }: { task: string; file: string; from: string; to: string; author: string; line: number | null }) {
  const [patch, setPatch] = useState<string>();
  const [asking, setAsking] = useState<number>();
  const [all, setAll] = useState(false);
  const { problem, run } = useAction();
  useEffect(() => {
    setPatch(undefined);
    void run(() => get<{ patch: string }>(`tasks/${task}/patch?${new URLSearchParams({ file, from, to })}`).then((answer) => setPatch(answer.patch)));
  }, [task, file, from, to]);
  const targetRow = useRef<HTMLTableRowElement>(null);
  // Once for each link that is followed, not with every update.
  useEffect(() => { if (target !== null && patch !== undefined) targetRow.current?.scrollIntoView({ block: 'center' }); }, [target, patch === undefined]);
  const { hunks, isBinary } = useMemo(() => parsePatch(patch ?? ''), [patch]);
  const count = hunks.reduce((sum, h) => sum + h.lines.length, 0);
  let left = all ? Infinity : LIMIT;
  const firstNumber = hunks.flatMap((h) => h.lines).find((l) => l.new !== null)?.new;
  /** One stop for the Tab key, and arrows from line to line. */
  const move = (event: KeyboardEvent<HTMLTableElement>) => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (!step || !(event.target instanceof HTMLButtonElement) || !event.target.dataset.line) return;
    event.preventDefault();
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-line]')];
    buttons[buttons.indexOf(event.target) + step]?.focus();
  };

  if (problem) return <Problem>{problem}</Problem>;
  if (patch === undefined) return <p className="p-3 text-small text-soft">Loading…</p>;
  if (isBinary) return <p className="p-3 text-small text-soft">This file has no text to compare, such as a picture.</p>;
  if (hunks.length === 0) return <p className="p-3 text-small text-soft">Only the file itself changed, such as its name or permissions.</p>;
  return (
    <div className="overflow-x-auto">
      <table onKeyDown={move} className="type-code w-full border-collapse">
        <tbody>
          {hunks.map((hunk, h) => {
            const lines = hunk.lines.slice(0, Math.max(0, left));
            left -= lines.length;
            if (lines.length === 0) return null;
            return [
              h > 0 || hunk.context ? <tr key={`h${h}`}><td colSpan={3} className="border-y border-line bg-surface px-3 py-0.5 text-soft">{hunk.context || '…'}</td></tr> : null,
              ...lines.map((line, i) => {
                const number = line.new ?? line.old!;
                const isTarget = target !== null && line.new === target;
                return [
                  <tr key={`${h}-${i}`} className={`${LOOK[line.kind]} ${isTarget ? 'outline outline-fg' : ''}`} ref={isTarget ? targetRow : undefined}>
                    <td className="w-px p-0 align-top select-none">
                      {line.kind === 'removed'
                        ? <span className="block px-2 text-right text-link">{number}</span>
                        : <button type="button" data-line={number} tabIndex={number === firstNumber ? 0 : -1} aria-label={`Ask about line ${number}`} title="Ask about this line" onClick={() => setAsking(asking === number ? undefined : number)} className="block w-full px-2 text-right text-link hover:bg-fg hover:text-ground">{number}</button>}
                    </td>
                    <td className={`w-px px-1 align-top select-none ${line.kind === 'added' ? 'text-up' : line.kind === 'removed' ? 'text-fault' : ''}`}>{line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' '}</td>
                    <td className="pr-3 whitespace-pre">{line.text || ' '}</td>
                  </tr>,
                  asking === number && line.kind !== 'removed' ? <tr key={`ask-${h}-${i}`}><td colSpan={3} className="border-y border-line-strong bg-surface p-3"><Ask task={task} place={`${file}:${number}`} author={author} onClose={() => setAsking(undefined)} /></td></tr> : null,
                ];
              }),
            ];
          })}
        </tbody>
      </table>
      {!all && count > LIMIT && <div className="border-t border-line p-3"><Button onClick={() => setAll(true)}>Show all {count.toLocaleString()} lines</Button></div>}
    </div>
  );
}

function Ask({ task, place, author, onClose }: { task: string; place: string; author: string; onClose: () => void }) {
  const [text = '', setText] = useDraft<string>(`ask ${task} ${place}`);
  const [sent, setSent] = useState(false);
  const [id] = useState(() => crypto.randomUUID());
  const { busy, problem, run } = useAction();
  if (sent) return <p className="flex items-center gap-3 font-sans text-small">Sent to {author}. The answer comes in the chat. <Button onClick={onClose}>Close</Button></p>;
  return (
    <form className="grid max-w-[40rem] gap-2 font-sans" onSubmit={(e) => { e.preventDefault(); void run(() => post(`chats/${task}/messages`, { id, text: `@${author} About \`${place}\` in the PR: ${text}`, now: false })).then((ok) => { if (ok) { setText(undefined); setSent(true); } }); }}>
      <label className="grid gap-1.5 text-small"><span className="font-medium">Ask {author} about this line, or say what to fix</span>
        <textarea rows={2} autoFocus value={text} onChange={(e) => setText(e.target.value)} className="w-full rounded-control border border-line-strong bg-ground px-3 py-2 text-small" /></label>
      <Problem>{problem}</Problem>
      <div className="flex gap-2"><Button type="submit" look="primary" disabled={busy || !text.trim()}>Send to {author}</Button><Button onClick={onClose}>Close</Button></div>
    </form>
  );
}
