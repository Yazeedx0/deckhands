import { useEffect, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode } from 'react';
import type { TaskState } from '../../server/src/tasks.ts';
import type { ShownState } from './conversation.ts';

const BUTTON = {
  primary: 'bg-fg text-ground hover:bg-soft disabled:hover:bg-fg',
  quiet: 'border border-line-strong bg-surface hover:bg-raised disabled:hover:bg-surface',
  danger: 'border border-fault bg-surface text-fault hover:bg-fault-tint',
};
export function Button({ look = 'quiet', className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { look?: keyof typeof BUTTON }) {
  return <button type="button" className={`inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-control px-3 text-small font-medium whitespace-nowrap ${BUTTON[look]} ${className}`} {...rest} />;
}

/** Runs one of the owner's actions, and keeps what went wrong next to the button that caused it. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setProblem(undefined);
    try { await action(); return true; }
    catch (error) { setProblem(error instanceof Error ? error.message : String(error)); return false; }
    finally { setBusy(false); }
  };
  return { busy, problem, run, clear: () => setProblem(undefined) };
}

export function Problem({ children, className = '' }: { children: ReactNode; className?: string }) {
  if (!children) return null;
  return <p role="alert" className={`flex items-start gap-2 rounded-control border border-fault bg-fault-tint px-3 py-2 text-small ${className}`}><Glyph name="cross" className="mt-1 text-fault" />{children}</p>;
}

const GLYPHS = {
  check: 'M2.5 6.5L5 9L9.5 3.5', cross: 'M3 3L9 9M9 3L3 9', dash: 'M3 6H9', pause: 'M4 2.5V9.5M8 2.5V9.5',
  alert: 'M6 1.5L11 10.5H1ZM6 5V7.5', plus: 'M6 2V10M2 6H10', menu: 'M1.5 3H10.5M1.5 6H10.5M1.5 9H10.5', down: 'M2.5 4.5L6 8L9.5 4.5', out: 'M4 2.5H9.5V8M9.5 2.5L3 9',
  more: 'M1.5 6H3.1M5.2 6H6.8M8.9 6H10.5', bin: 'M1.8 3.3H10.2M4.4 3.300V1.700H7.600V3.300M2.900 3.300L3.400 10.300H8.600L9.100 3.300',
} as const;
export function Glyph({ name, className = '' }: { name: keyof typeof GLYPHS; className?: string }) {
  return <svg viewBox="0 0 12 12" className={`size-3 shrink-0 ${className}`} fill="none" stroke="currentColor" strokeWidth={name === 'alert' || name === 'bin' ? 1.3 : 2} strokeLinejoin="round" aria-hidden="true"><path d={GLYPHS[name]} /></svg>;
}

const STATES: Record<ShownState, { word: string; color: string }> = {
  'not-started': { word: 'Not started', color: 'text-soft' },
  idle: { word: 'Idle', color: 'text-soft' },
  working: { word: 'Working', color: 'text-up' },
  blocked: { word: 'Blocked', color: 'text-fault' },
  'waiting-for-you': { word: 'Waiting for you', color: 'text-wait' },
  paused: { word: 'Paused', color: 'text-soft' },
  stopped: { word: 'Stopped', color: 'text-soft' },
  failed: { word: 'Failed', color: 'text-fault' },
};
export const wordOf = (state: ShownState) => STATES[state].word;

/** Each state has its own shape, so it never depends on color alone. */
export function StateShape({ state }: { state: ShownState }) {
  const { color } = STATES[state];
  return (
    <svg viewBox="0 0 12 12" className={`size-3 shrink-0 ${color}`} fill="none" stroke="currentColor" strokeWidth="1.800" aria-hidden="true">
      {state === 'working' && <circle cx="6" cy="6" r="4.500" fill="currentColor" stroke="none" />}
      {state === 'idle' && <circle cx="6" cy="6" r="3.800" />}
      {state === 'not-started' && <circle cx="6" cy="6" r="4.200" strokeDasharray="2.200 2.200" />}
      {state === 'blocked' && <path d="M0.500 6H3.500M8.500 6H11.500M4.500 2.500V9.500M7.500 2.500V9.500" />}
      {state === 'waiting-for-you' && <path d="M6 1.200L10.800 6L6 10.800L1.200 6Z" fill="currentColor" stroke="none" />}
      {state === 'paused' && <path d="M4 2.500V9.500M8 2.500V9.500" strokeWidth="2.200" />}
      {state === 'stopped' && <rect x="2.500" y="2.500" width="7" height="7" fill="currentColor" stroke="none" />}
      {state === 'failed' && <path d="M2.500 2.500L9.500 9.500M9.500 2.500L2.500 9.500" strokeWidth="2.200" />}
    </svg>
  );
}
export function StateMark({ state, className = '' }: { state: ShownState; className?: string }) {
  return <span className={`inline-flex items-center gap-1.5 text-small whitespace-nowrap ${state === 'idle' || state === 'not-started' || state === 'stopped' || state === 'paused' ? 'text-soft' : 'text-fg'} ${className}`}><StateShape state={state} />{STATES[state].word}</span>;
}

const TAGS = {
  up: 'border-transparent bg-up-tint text-up', fault: 'border-transparent bg-fault text-ground', wait: 'border-transparent bg-wait-tint text-wait',
  you: 'border-transparent bg-you-tint text-you', open: 'border-dashed border-line-strong text-fg', plain: 'border-line text-soft',
};
export function Tag({ look = 'plain', glyph, children }: { look?: keyof typeof TAGS; glyph?: keyof typeof GLYPHS; children: ReactNode }) {
  return <span className={`inline-flex h-6 shrink-0 items-center gap-1.5 rounded-tag border px-2 text-tag font-medium whitespace-nowrap ${TAGS[look]}`}>{glyph && <Glyph name={glyph} />}{children}</span>;
}

const TASKS: Record<TaskState, { word: string; look: keyof typeof TAGS; glyph?: keyof typeof GLYPHS }> = {
  planning: { word: 'Planning', look: 'open' }, 'plan-ready': { word: 'Plan ready', look: 'wait' },
  'writing-prompts': { word: 'Writing prompts', look: 'open' }, 'prompts-ready': { word: 'Prompts ready', look: 'wait' },
  working: { word: 'Building', look: 'open' }, 'in-review': { word: 'PR open', look: 'you' },
  merged: { word: 'Merged', look: 'up', glyph: 'check' }, cancelled: { word: 'Cancelled', look: 'plain', glyph: 'cross' },
};
export const taskWord = (state: TaskState) => TASKS[state].word;
export function TaskTag({ state }: { state: TaskState }) {
  const { word, look, glyph } = TASKS[state];
  return <Tag look={look} {...(glyph && { glyph })}>{word}</Tag>;
}

const FIELD = 'w-full rounded-control border border-line-strong bg-ground px-3 py-2 text-small placeholder:text-link';
export function Field({ label, hint, value, onChange, lines = 1, code = false, ...rest }: {
  label: string; hint?: string; value: string; onChange: (value: string) => void; lines?: number; code?: boolean; placeholder?: string; autoFocus?: boolean; type?: string;
}) {
  const shared = { value, className: `${FIELD} ${code ? 'type-code' : ''}`, ...rest };
  return (
    <label className="grid gap-1.5">
      <span className="text-small font-medium">{label}</span>
      {lines > 1 ? <textarea rows={lines} {...shared} onChange={(e) => onChange(e.target.value)} /> : <input {...shared} onChange={(e) => onChange(e.target.value)} />}
      {hint && <span className="text-small text-soft">{hint}</span>}
    </label>
  );
}

/** Something in the chat that waits for the owner. */
export function Card({ title, tag, children, actions }: { title: string; tag?: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  return (
    <section aria-label={title} className="overflow-clip rounded-window border border-line-strong bg-surface">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pt-3.5 pb-1"><h2 className="type-name text-lead">{title}</h2>{tag}</header>
      <div className="grid gap-3 px-4 pt-1 pb-4">{children}</div>
      {actions && <footer className="sticky bottom-0 flex flex-wrap items-center justify-end gap-2 border-t border-line bg-surface px-4 py-3">{actions}</footer>}
    </section>
  );
}

/** Things that are done rarely, behind one button. */
export function Menu({ label, items }: { label: string; items: { name: string; onChoose: () => void }[] }) {
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (open) list.current?.querySelector('button')?.focus(); }, [open]);
  const move = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { setOpen(false); button.current?.focus(); }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const all = [...list.current!.querySelectorAll('button')];
    all[(all.indexOf(document.activeElement as HTMLButtonElement) + step + all.length) % all.length]!.focus();
  };
  return (
    <div className="relative" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <button ref={button} type="button" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onMouseDown={(e) => { if (open) e.preventDefault(); }} onClick={() => setOpen(!open)}
        className="grid size-8 place-items-center rounded-control border border-line-strong bg-surface hover:bg-raised aria-expanded:bg-raised"><Glyph name="more" /></button>
      {open && (
        <div ref={list} role="menu" aria-label={label} onKeyDown={move} className="absolute top-full right-0 z-20 mt-1 grid min-w-48 rounded-control border border-line-strong bg-raised p-1">
          {items.map(({ name, onChoose }) => <button key={name} type="button" role="menuitem" onClick={() => { setOpen(false); onChoose(); }} className="rounded-tag px-2.5 py-1.5 text-left text-small whitespace-nowrap hover:bg-line focus-visible:bg-line">{name}</button>)}
        </div>
      )}
    </div>
  );
}

export function Confirm({ title, children, action, look = 'danger', onConfirm, onClose }: { title: string; children: ReactNode; action: string; look?: 'danger' | 'primary'; onConfirm: () => Promise<unknown>; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { busy, problem, run } = useAction();
  useEffect(() => { dialog.current?.showModal(); }, []);
  return (
    <dialog ref={dialog} onClose={onClose} aria-label={title} className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-window border border-line-strong bg-surface p-5 text-fg backdrop:bg-ground/80">
      <h2 className="type-name text-lead">{title}</h2>
      <div className="mt-2 text-small text-soft">{children}</div>
      <Problem className="mt-3">{problem}</Problem>
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={() => dialog.current?.close()}>Go back</Button>
        <Button look={look} disabled={busy} onClick={() => void run(onConfirm).then((ok) => { if (ok) dialog.current?.close(); })}>{action}</Button>
      </div>
    </dialog>
  );
}

/** The current time, for texts such as "12 min". */
export function useNow(every = 20_000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), every); return () => clearInterval(timer); }, [every]);
  return now;
}
export function lasting(since: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(since)) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min`;
  return minutes < 48 * 60 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 1440)} days`;
}
export const clock = (at: string | number) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
export function dayOf(at: string): string {
  const day = (time: number) => new Date(time).toDateString();
  if (day(Date.parse(at)) === day(Date.now())) return 'Today';
  if (day(Date.parse(at)) === day(Date.now() - 86_400_000)) return 'Yesterday';
  return new Date(at).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}
export const plural = (count: number, word: string) => `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;
