import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Change, ChangedFile } from '../../server/src/change-map.ts';
import { Glyph } from './bits.tsx';
import { layOut } from './map-layout.ts';

export const STATUS: Record<ChangedFile['status'], { word: string; border: string; text: string }> = {
  new: { word: 'New', border: 'border-up', text: 'text-up' },
  changed: { word: 'Changed', border: 'border-you', text: 'text-you' },
  deleted: { word: 'Deleted', border: 'border-fault border-dashed', text: 'text-fault' },
};
const baseOf = (path: string) => path.split('/').at(-1)!;
const folderOf = (path: string) => path.split('/').slice(0, -1).join('/');

export function Size({ added, removed }: Pick<ChangedFile, 'added' | 'removed'>) {
  return <span className="whitespace-nowrap tabular-nums"><span className="text-up">+{added.toLocaleString()}</span> <span className="text-fault">−{removed.toLocaleString()}</span></span>;
}

/** The changed files and what they connect to, read from the code itself. */
export function ChangeMap({ change, selected, onSelect }: { change: Change; selected: string | null; onSelect: (path: string) => void }) {
  const frame = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(0);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setAvailable(Math.floor(entry!.contentRect.width)));
    setAvailable(frame.current!.clientWidth - 24);
    observer.observe(frame.current!);
    return () => observer.disconnect();
  }, []);
  const map = useMemo(() => layOut(change, available || Infinity), [change, available]);
  const [pointed, setPointed] = useState<string>();
  const focus = pointed ?? selected;
  const near = new Set(focus ? map.lines.filter((l) => l.from === focus || l.to === focus).flatMap((l) => [l.from, l.to]) : []);
  const has = (status: ChangedFile['status']) => change.files.some((f) => f.status === status);
  const legend = (['new', 'changed', 'deleted'] as const).filter(has);
  return (
    <section aria-label="Map of the change" className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pb-3 text-small text-soft">
        <h2 className="type-name mr-auto text-body text-fg">Map</h2>
        {legend.map((status) => <span key={status} className="inline-flex items-center gap-1.5"><span className={`h-3.5 w-5 rounded-tag border-[1.5px] ${STATUS[status].border}`} />{STATUS[status].word}</span>)}
        {change.surroundings.length > 0 && <span className="inline-flex items-center gap-1.5"><span className="h-3.5 w-5 rounded-tag border border-dashed border-line-strong" />Not changed</span>}
        {map.lines.length > 0 && <span className="inline-flex items-center gap-1.5"><svg viewBox="0 0 22 8" className="h-2 w-5.5" aria-hidden="true"><path d="M0 4H16" stroke="var(--color-link)" strokeWidth="1.500" /><path d="M15 0.500L21 4L15 7.500Z" fill="var(--color-link)" /></svg>Uses</span>}
      </div>
      <div ref={frame} className="overflow-x-auto rounded-window border border-line bg-surface p-3">
        <div className="relative mx-auto" style={{ width: map.width, height: map.height }}>
          <svg viewBox={`0 0 ${map.width} ${map.height}`} className="absolute inset-0" fill="none" aria-hidden="true">
            <defs>
              <marker id="tip" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0.500L8 4L0 7.500Z" fill="var(--color-link)" /></marker>
              <marker id="tip-lit" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0.500L8 4L0 7.500Z" fill="var(--color-fg)" /></marker>
            </defs>
            {map.lines.map((line) => {
              const lit = focus === line.from || focus === line.to;
              return <path key={`${line.from} ${line.to}`} d={line.path} stroke={lit ? 'var(--color-fg)' : 'var(--color-link)'} strokeWidth={lit ? 2 : 1.25} strokeOpacity={focus && !lit ? 0.4 : 1} markerEnd={`url(#${lit ? 'tip-lit' : 'tip'})`} />;
            })}
          </svg>
          {map.boxes.map(({ path, file, x, y, width, height }) => {
            const place = { left: x, top: y, width, height };
            const point = { onMouseEnter: () => setPointed(path), onMouseLeave: () => setPointed(undefined) };
            if (!file) return <div key={path} title={`${path}, not changed`} style={place} {...point} className={`absolute grid content-center rounded-control border border-dashed bg-surface px-2.5 text-small text-soft ${near.has(path) ? 'border-fg' : 'border-line-strong'}`}><span className="truncate">{baseOf(path)}</span></div>;
            const { word, border, text } = STATUS[file.status];
            return (
              <button key={path} type="button" style={place} {...point} onClick={() => onSelect(path)} aria-pressed={selected === path}
                title={`${path}\n${word}, +${file.added} −${file.removed}${file.risks.length ? `\nTake care: ${file.risks.join(', ')}` : ''}`}
                className={`absolute grid content-center rounded-control border-[1.5px] bg-ground px-2.5 text-left hover:bg-raised aria-pressed:bg-raised aria-pressed:shadow-[inset_0_2px_0_var(--color-fg)] ${border}`}>
                <span className="flex items-center gap-1.5"><span className="type-name min-w-0 truncate text-small">{baseOf(path)}</span>{file.risks.length > 0 && <span className="ml-auto text-wait"><Glyph name="alert" className="size-3.5!" /><span className="sr-only">Take care: {file.risks.join(', ')}</span></span>}</span>
                <span className="flex gap-2 text-tag"><span className={text}>{word}</span><Size {...file} /></span>
                {height >= 64 && folderOf(path) && <span className="truncate text-tag text-soft">{folderOf(path)}</span>}
              </button>
            );
          })}
        </div>
      </div>
      {change.hidden ? <p className="pt-2 text-small text-soft">{change.hidden} more unchanged files are connected to this change and not drawn.</p> : null}
    </section>
  );
}
