import { useEffect, useState, type ReactNode } from 'react';
import type { Project } from '../../server/src/projects.ts';
import { get, post } from './api.ts';
import { Button, Field, Glyph, Problem, useAction } from './bits.tsx';
import { AgentCreature } from './Creature.tsx';
import { useDraft } from './drafts.ts';
import { useAppState, type TaskView } from './live.ts';
import { go } from './route.tsx';

const Page = ({ title, creature, children }: { title: string; creature?: ReactNode; children: ReactNode }) => (
  <div className="mx-auto grid w-full max-w-[42rem] content-start gap-6 px-4 py-6 md:px-6"><div className="flex items-center gap-4">{creature}<h1 className="type-display min-w-0 text-stage">{title}</h1></div>{children}</div>
);

const lines = (text: string) => text.split('\n').map((l) => l.trim()).filter(Boolean);

export function ProjectSettings({ id }: { id: string }) {
  const project = useAppState().projects.find((p) => p.id === id);
  const retry = useAction();
  if (!project) return <Page title="No such project">{null}</Page>;
  return (
    <Page title={project.name}>
      <div className="grid gap-3 text-small">
        <p className="text-soft">{project.repository ? `${project.repository}, copied from ${project.path}` : `Not on GitHub. Agents get a copy of the files in ${project.path}, also of those you have not committed. Finished work goes back there when you say so.`}</p>
        {project.state === 'preparing' && <p className="flex items-center gap-2 rounded-control border border-dashed border-line-strong px-3 py-2">Making the container and copying the code. This can take a few minutes the first time.</p>}
        {project.state === 'ready' && <p className="flex items-center gap-2"><Glyph name="check" className="text-up" />Ready for agents</p>}
        {project.state === 'failed' && <div className="grid gap-2"><Problem>{project.problem}</Problem><div><Button look="primary" disabled={retry.busy} onClick={() => void retry.run(() => post(`projects/${id}/prepare`))}>Try again</Button></div><Problem>{retry.problem}</Problem></div>}
        {project.notes.length > 0 && <ul className="grid gap-1.5">{project.notes.map((note) => <li key={note} className="flex items-start gap-2"><Glyph name="alert" className="mt-0.5 size-3.5! text-wait" />{note}</li>)}</ul>}
      </div>
      <Commands key={JSON.stringify([project.setup, project.checks])} project={project} />
      <Values id={id} />
    </Page>
  );
}

function Commands({ project }: { project: Project }) {
  const [setup, setSetup] = useState(project.setup.join('\n'));
  const [checks, setChecks] = useState(project.checks.join('\n'));
  const { busy, problem, run } = useAction();
  const isChanged = JSON.stringify([lines(setup), lines(checks)]) !== JSON.stringify([project.setup, project.checks]);
  return (
    <form className="grid gap-4 border-t border-line pt-5" onSubmit={(e) => { e.preventDefault(); void run(() => post(`projects/${project.id}/commands`, { setup: lines(setup), checks: lines(checks) })); }}>
      <div><h2 className="type-name text-lead">Commands</h2><p className="text-small text-soft">These were suggested from the project’s files. Check that they are right, one on each line.</p></div>
      <Field label="Set up a fresh copy" hint="For example, installing packages. If tests need a database, start it here too." lines={3} code value={setup} onChange={setSetup} />
      <Field label="Check the work" hint="All of these must pass before a PR opens." lines={3} code value={checks} onChange={setChecks} />
      {lines(checks).length === 0 && <p className="flex items-center gap-2 text-small"><Glyph name="alert" className="size-3.5! text-wait" />Without checks, PRs open without being tested by the app.</p>}
      <Problem>{problem}</Problem>
      <div className="flex items-center gap-3"><Button type="submit" look="primary" disabled={busy || !isChanged}>Save commands</Button>{!isChanged && <span className="text-small text-soft">Saved</span>}</div>
    </form>
  );
}

function Values({ id }: { id: string }) {
  const [names, setNames] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const { busy, problem, run } = useAction();
  const load = () => get<string[]>(`projects/${id}/values`).then(setNames);
  useEffect(() => { void load().catch(() => {}); }, [id]);
  const change = (changes: Record<string, string | null>) => run(async () => { await post(`projects/${id}/values`, changes); await load(); });
  return (
    <section aria-label="Values" className="grid gap-4 border-t border-line pt-5">
      <div><h2 className="type-name text-lead">Environment values</h2><p className="text-small text-soft">Values the project needs to run, kept in your Mac’s Keychain. Agents can read them, so use test keys and never production ones.</p></div>
      {names.length > 0 && <ul className="grid">{names.map((n) => <li key={n} className="flex items-center gap-3 border-t border-line py-2 first:border-t-0"><span className="type-code mr-auto">{n}</span><Button disabled={busy} aria-label={`Remove ${n}`} onClick={() => void change({ [n]: null })}>Remove</Button></li>)}</ul>}
      <form className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]" onSubmit={(e) => { e.preventDefault(); void change({ [name.trim()]: value }).then((ok) => { if (ok) { setName(''); setValue(''); } }); }}>
        <Field label="Name" code placeholder="API_URL" value={name} onChange={setName} />
        <Field label="Value" type="password" value={value} onChange={setValue} />
        <Button type="submit" disabled={busy || !name.trim() || !value} className="h-9.5!">Add value</Button>
      </form>
      <Problem>{problem}</Problem>
    </section>
  );
}

export function NewTask({ project: id }: { project: string }) {
  const { projects, tasks } = useAppState();
  const [request = '', setRequest] = useDraft<string>(`task ${id}`);
  const { busy, problem, run } = useAction();
  const project = projects.find((p) => p.id === id);
  if (!project) return <Page title="No such project">{null}</Page>;
  const current = tasks.find((t) => t.project === id && !['in-review', 'merged', 'cancelled'].includes(t.state));
  if (current) return <Page title="New task"><p>“{current.title}” is still being built. Its PR has to open, or the task has to be cancelled, before the next one starts.</p><div><Button look="primary" onClick={() => go(`/chats/${current.id}`)}>Go to that task</Button></div></Page>;
  return (
    <Page title={`What should we build in ${project.name}?`} creature={<AgentCreature id={`${id}/main`} size={56} live />}>
      <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { const task = await post<TaskView>(`projects/${id}/tasks`, { request }); setRequest(undefined); go(`/chats/${task.id}`); }); }}>
        <Field label="Your request" hint="Main reads the project, may ask you something, and then suggests a plan and a team. Nothing is built before you approve." lines={6} placeholder="Add a button that exports the report as CSV" value={request} onChange={setRequest} autoFocus />
        {project.state !== 'ready' && <p className="text-small text-soft">{project.state === 'preparing' ? 'The project is still being prepared.' : 'The project could not be prepared. Look at its settings.'}</p>}
        <Problem>{problem}</Problem>
        <div><Button type="submit" look="primary" disabled={busy || !request.trim() || project.state !== 'ready'}>{busy ? 'Starting…' : 'Start the task'}</Button></div>
      </form>
    </Page>
  );
}
