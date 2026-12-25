import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ChangedFile } from '../../server/src/change-map.ts';
import type { Workspace } from '../../server/src/workspace.ts';
import { get, post } from './api.ts';
import { Button, Confirm, Glyph, plural, Problem, Tag, useAction } from './bits.tsx';
import { ChangeMap, Size, STATUS } from './ChangeMap.tsx';
import { nameOf } from './conversation.ts';
import { AgentCreature } from './Creature.tsx';
import { Diff } from './Diff.tsx';
import { useAppState, useLive } from './live.ts';
import { go, withQuery } from './route.tsx';

type Page = Awaited<ReturnType<Workspace['pullRequestPage']>>;

/** Answers three questions: what is this, is it safe, and where do I look? */
export function PullRequestView({ task, file, line, sinceSeen }: { task: string; file: string | null; line: number | null; sinceSeen: boolean }) {
  const [page, setPage] = useState<Page>();
  /** A newer version, which waits until the owner has finished with this one. */
  const [newer, setNewer] = useState<Page>();
  const [missing, setMissing] = useState<string>();
  const changes = useLive((s) => s.pullRequestChanges[task]);
  const loads = useLive((s) => s.loads);
  const shown = useRef<string>(undefined);
  shown.current = page?.pullRequest.commit;
  useEffect(() => {
    let isCurrent = true;
    get<Page>(`tasks/${task}/pull-request`).then((p) => {
      if (!isCurrent) return;
      const isNew = shown.current !== undefined && shown.current !== p.pullRequest.commit;
      // Checks, reviews, and comments are shown right away. New code is only announced.
      if (isNew) setNewer(p); else { setPage(p); setNewer(undefined); }
      setMissing(undefined);
    }, (error: Error) => { if (isCurrent) setMissing(error.message); });
    return () => { isCurrent = false; };
  }, [task, changes, loads]);
  if (!page) return <div className="flex-1 p-6 text-soft">{missing ?? 'Reading the change…'}</div>;
  const paths = page.change.files.concat(page.sinceSeen?.files ?? []).map((f) => f.path);
  // Agents often name only the end of a path.
  const matches = file ? [...new Set(paths.filter((path) => path === file || path.endsWith(`/${file}`)))] : [];
  const exact = matches.find((path) => path === file) ?? (matches.length === 1 ? matches[0]! : null);
  return <Loaded key={page.pullRequest.commit} page={page} task={task} file={exact} line={line} sinceSeen={sinceSeen && page.sinceSeen !== null}
    {...(newer && { onShowNewest: () => { setPage(newer); setNewer(undefined); } })} />;
}

function Loaded({ page, task, file, line, sinceSeen, onShowNewest }: { page: Page; task: string; file: string | null; line: number | null; sinceSeen: boolean; onShowNewest?: () => void }) {
  const { agents, pullRequests, projects, tasks } = useAppState();
  const { project: projectId, state } = tasks.find((t) => t.id === task) ?? {};
  const project = projects.find((p) => p.id === projectId);
  const isLocal = project?.repository === '';
  const isInReview = state === 'in-review';
  const [putting, setPutting] = useState(false);
  const lastSeen = pullRequests.find((p) => p.task === task)?.seenCommit;
  const { pullRequest, order, authors, checks, reviews, github, waitingComments } = page;
  const { commit, seenCommit, description, number, url } = pullRequest;
  const { busy, problem, run } = useAction();
  const change = sinceSeen ? page.sinceSeen! : page.change;
  const files = new Map(change.files.map((f) => [f.path, f]));
  const inView = (path: string) => files.has(path);
  const first = order.first.filter((f) => inView(f.file));
  const then = order.then.filter(inView);
  const skim = order.skim.filter(inView);
  // A file can be undone since the last look, and then it is only part of that comparison.
  const others = change.files.map((f) => f.path).filter((path) => ![...order.first.map((f) => f.file), ...order.then, ...order.skim].includes(path));
  const added = change.files.reduce((sum, f) => sum + f.added, 0);
  const removed = change.files.reduce((sum, f) => sum + f.removed, 0);

  const [open, setOpen] = useState<Set<string>>(() => new Set(order.first.slice(0, 3).map((f) => f.file)));
  const show = (path: string) => { setOpen((now) => new Set(now).add(path)); go(withQuery({ file: path, line: null }), true); goTo(path); };
  const arrivedAt = useRef<string>(undefined);
  useEffect(() => {
    if (!file || arrivedAt.current === file) return;
    arrivedAt.current = file;
    setOpen((now) => new Set(now).add(file));
    goTo(file);
  }, [file]);

  /** Who to ask about a file: its last author, if that agent is still around. */
  const authorOf = (path: string) => {
    const name = authors[path]?.replace(/ \(agent\)$/, '');
    return agents.some((a) => a.task === task && a.name === name && a.state !== 'stopped' && a.state !== 'not-started') ? name! : 'main';
  };
  const row = (path: string, reason?: string, place?: number) => {
    const f = files.get(path)!;
    return (
      <li key={path}>
        <button type="button" onClick={() => show(path)} aria-pressed={file === path} className="grid w-full grid-cols-[1.25rem_minmax(0,1fr)_auto] gap-x-2 rounded-control px-2 py-1.5 text-left text-small hover:bg-raised aria-pressed:bg-raised">
          <span className="text-soft">{place}</span><span className="truncate font-medium" title={path}>{path}</span><Size {...f} />
          {(reason || f.risks.length > 0) && <span className="col-start-2 col-end-4 flex flex-wrap gap-x-3 text-soft">{reason}<Risks risks={f.risks} /></span>}
        </button>
      </li>
    );
  };
  const diff = (path: string) => {
    const f = files.get(path)!;
    const isOpen = open.has(path);
    return (
      <section key={path} id={`file-${path}`} aria-label={path} className="scroll-mt-3 overflow-hidden rounded-window border border-line">
        <h3>
          <button type="button" aria-expanded={isOpen} onClick={() => setOpen((now) => { const next = new Set(now); if (!next.delete(path)) next.add(path); return next; })} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 bg-surface px-3 py-2.5 text-left text-small hover:bg-raised">
            <Glyph name="down" className={isOpen ? '' : '-rotate-90'} /><span className="min-w-0 font-medium break-all">{path}</span><span className={STATUS[f.status].text}>{STATUS[f.status].word}</span><Size {...f} />
            <Risks risks={f.risks} /><span className="ml-auto text-soft">by {authors[path]?.replace(/ \(agent\)$/, '') ?? 'someone'}</span>
          </button>
        </h3>
        {isOpen && <div className="border-t border-line"><Diff task={task} file={path} from={sinceSeen ? seenCommit! : page.base} to={commit} author={authorOf(path)} line={file === path ? line : null} /></div>}
      </section>
    );
  };

  const isOpenOnGitHub = !github || github.state === 'open';
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="grid gap-6 px-4 py-5 md:px-6">
        <header className="grid gap-3">
          <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
            <div className="min-w-0 flex-1 basis-80"><h2 className="type-display text-stage">{description.title}</h2><p className="mt-2 max-w-prose whitespace-pre-line">{description.summary}</p></div>
            <div className="flex flex-wrap items-center gap-2">
              {isOpenOnGitHub && (lastSeen === commit
                ? <span className="inline-flex items-center gap-1.5 text-small text-soft"><Glyph name="check" />You looked at this version</span>
                : <Button disabled={busy} onClick={() => void run(() => post(`tasks/${task}/seen`, { commit }))}>Mark as looked at</Button>)}
              {isLocal ? isOpenOnGitHub && isInReview && <Button look="primary" onClick={() => setPutting(true)}>Put it in my folder</Button> : <a href={url} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-2 rounded-control bg-fg px-3 text-small font-medium text-ground hover:bg-soft">Open PR #{number} on GitHub<Glyph name="out" /></a>}
            </div>
          </div>
          <Problem>{problem}</Problem>
          {putting && (
            <Confirm title={`Put PR #${number} in your folder?`} action="Put it in my folder" look="primary" onClose={() => setPutting(false)} onConfirm={() => post(`tasks/${task}/put-into-folder`, { commit })}>
              This changes the files in <span className="break-all text-fg">{project?.path}</span>. Your own changes there stay. The app commits nothing, so you can look at everything first.
            </Confirm>
          )}
          {onShowNewest && <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-control border border-you px-3 py-2 text-small"><p className="mr-auto">New commits arrived while you were reading. You still see the version before them.</p><Button onClick={onShowNewest}>Show the newest version</Button></div>}
          {pullRequest.openedWithFailures && <p className="flex items-center gap-2 rounded-control border border-fault bg-fault-tint px-3 py-2 text-small"><Glyph name="alert" className="size-3.5! text-fault" />You chose to open this PR although it didn’t pass everything.</p>}
          <Facts>
            <span className="text-small">{plural(change.files.length, 'file')} <Size added={added} removed={removed} /></span>
            {checks.length === 0 ? <Tag look="open">No checks ran</Tag>
              : checks.every((c) => c.ok) ? <Tag look="up" glyph="check">Checks passed</Tag>
                : checks.every((c) => c.ok || c.knownBefore) ? <Tag look="wait" glyph="alert">Checks also fail without this change</Tag> : <Tag look="fault" glyph="cross">Checks failed</Tag>}
            {reviews.map((r) => <span key={r.agent} className="inline-flex items-center gap-1.5"><AgentCreature id={r.agent} size={24} mood={r.agreed ? 'happy' : 'worried'} /><Tag look={!r.agreed ? 'fault' : r.isCurrent ? 'up' : 'open'} {...((!r.agreed || r.isCurrent) && { glyph: r.agreed ? 'check' as const : 'cross' as const })}>{nameOf(r.agent)} {!r.agreed ? 'found problems' : r.isCurrent ? 'agreed' : 'agreed on an earlier version'}</Tag></span>)}
            {reviews.some((r) => !r.isCurrent) && isOpenOnGitHub && <AskAgain task={task} commit={commit} names={reviews.filter((r) => !r.isCurrent).map((r) => nameOf(r.agent))} />}
            {isLocal ? <FolderTag github={github} /> : <GitHubTag github={github} />}
          </Facts>
          {(checks.length > 0 || reviews.length > 0) && (
            <details className="text-small"><summary className="w-fit text-soft hover:text-fg">What was checked</summary>
              <ul className="mt-2 grid gap-2">
                {checks.map((c) => <li key={c.command}><details><summary className="flex w-fit items-center gap-2"><Glyph name={c.ok ? 'check' : 'cross'} className={c.ok ? 'text-up' : 'text-fault'} /><span className="type-code">{c.command}</span>{c.knownBefore && <span className="text-soft">also fails without this change, so compare both outputs</span>}</summary>
                  {c.before === undefined ? <Output text={c.output} /> : <div className="grid gap-3 md:grid-cols-2"><div><h3 className="mt-2 font-medium">With this change</h3><Output text={c.output} /></div><div><h3 className="mt-2 font-medium">Without it</h3><Output text={c.before} /></div></div>}
                </details></li>)}
                {reviews.map((r) => <li key={r.agent} className="max-w-prose"><span className="font-medium">{nameOf(r.agent)}:</span> {r.notes}</li>)}
              </ul>
            </details>
          )}
        </header>

        {waitingComments.length > 0 && (
          <section aria-label="Comments from other people" className="grid gap-2 rounded-window border border-line-strong p-4">
            <h2 className="type-name">Comments from other people</h2>
            <p className="text-small text-soft">Agents haven’t seen these. Forward one only if you want them to act on it.</p>
            {waitingComments.map((c) => (
              <div key={c.id} className="flex flex-wrap items-start gap-3 border-t border-line pt-3 text-small"><p className="min-w-0 flex-1 basis-60 break-words whitespace-pre-wrap"><span className="font-medium">{c.author}</span>{c.file && <span className="type-code text-soft"> {c.file}{c.line && `:${c.line}`}</span>}<br />{c.text}</p>
                <Button disabled={busy} onClick={() => void run(() => post(`tasks/${task}/forward-comment`, { comment: c.id }))}>Forward to main</Button></div>
            ))}
          </section>
        )}

        {page.sinceSeen && (
          <div role="group" aria-label="Which changes" className="flex">
            {[false, true].map((since) => (
              <button key={String(since)} type="button" aria-pressed={sinceSeen === since} onClick={() => go(withQuery({ since: since ? 'seen' : null, file: null, line: null }), true)}
                className="-ml-px h-9 border border-line-strong bg-surface px-3.5 text-small font-medium first:ml-0 first:rounded-l-control last:rounded-r-control hover:bg-raised aria-pressed:bg-fg aria-pressed:text-ground">
                {since ? `New since you last looked (${plural(page.sinceSeen!.files.length, 'file')})` : 'All changes'}
              </button>
            ))}
          </div>
        )}

        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
          <ChangeMap change={change} selected={file} onSelect={show} />
          <section aria-label="Reading order" className="grid content-start gap-3">
            {first.length > 0 && <div><h2 className="type-name pb-1">Read these first</h2><ol className="-mx-2">{first.map((f, i) => row(f.file, f.reason, i + 1))}</ol></div>}
            {then.length + others.length > 0 && <div><h2 className="type-name pb-1">{first.length > 0 ? 'Then' : 'Files'}</h2><ul className="-mx-2">{[...then, ...others].map((path) => row(path))}</ul></div>}
            {skim.length > 0 && <details><summary className="type-name">Skim <span className="text-small font-normal text-soft">{plural(skim.length, 'test or generated file')}</span></summary><ul className="-mx-2 pt-1">{skim.map((path) => row(path))}</ul></details>}
          </section>
        </div>

        <section aria-label="The code" className="grid gap-3">
          <div className="flex flex-wrap items-baseline gap-x-3"><h2 className="type-name">The code</h2><p className="text-small text-soft">In reading order. Choose a line number to ask about it or request a fix.</p></div>
          {[...first.map((f) => f.file), ...then, ...others, ...skim].map(diff)}
        </section>
      </div>
    </div>
  );
}

/** Scrolls to a file and moves the keyboard there. */
const goTo = (path: string) => requestAnimationFrame(() => {
  const section = document.getElementById(`file-${path}`);
  section?.scrollIntoView({ block: 'start' });
  section?.querySelector('button')?.focus({ preventScroll: true });
});

const Output = ({ text }: { text: string }) => <pre className="type-code mt-2 max-h-72 overflow-auto rounded-control border border-line bg-ground p-3 whitespace-pre-wrap">{text || 'No output'}</pre>;

const Facts = ({ children }: { children: ReactNode }) => <div className="flex flex-wrap items-center gap-2">{children}</div>;

function Risks({ risks }: { risks: ChangedFile['risks'] }) {
  if (risks.length === 0) return null;
  return <span className="inline-flex items-center gap-1.5 text-wait"><Glyph name="alert" className="size-3.5!" />{risks.join(', ')}</span>;
}

/** For a project that is not on GitHub, the owner's folder takes its place. */
function FolderTag({ github }: { github: Page['github'] }) {
  if (github?.state === 'merged') return <Tag look="up" glyph="check">In your folder</Tag>;
  return github?.conflicts ? <Tag look="wait" glyph="alert">Conflicts with your folder</Tag> : null;
}

function GitHubTag({ github }: { github: Page['github'] }) {
  if (!github) return <Tag look="open">GitHub not checked yet</Tag>;
  if (github.state !== 'open') return <Tag look={github.state === 'merged' ? 'up' : 'plain'} glyph={github.state === 'merged' ? 'check' : 'cross'}>{github.state === 'merged' ? 'Merged' : 'Closed'}</Tag>;
  const { checks, conflicts } = github;
  if (conflicts) return <Tag look="wait" glyph="alert">Conflicts with other work</Tag>;
  if (checks.length === 0) return <Tag>No GitHub checks</Tag>;
  if (checks.some((c) => c.state === 'failed')) return <Tag look="fault" glyph="cross">GitHub checks failed</Tag>;
  return checks.every((c) => c.state === 'passed') ? <Tag look="up" glyph="check">GitHub checks passed</Tag> : <Tag look="open">GitHub checks running</Tag>;
}

function AskAgain({ task, commit, names }: { task: string; commit: string; names: string[] }) {
  const { busy, problem, run } = useAction();
  const [asked, setAsked] = useState(false);
  const [id] = useState(() => crypto.randomUUID());
  if (asked) return <span className="text-small text-soft">Asked for a new review</span>;
  const text = `${names.map((n) => `@${n}`).join(' ')} Please review the newest version of the PR, commit ${commit}, and record it.`;
  return <><Button disabled={busy} onClick={() => void run(() => post(`chats/${task}/messages`, { id, text, now: false })).then((ok) => { if (ok) setAsked(true); })}>Ask for a new review</Button><Problem>{problem}</Problem></>;
}
