import { useEffect, useState, type ReactNode } from 'react';
import type { NeedsYou } from '../../server/src/needs-you.ts';
import type { Prompt, TeamMember } from '../../server/src/tasks.ts';
import { post } from './api.ts';
import { Button, Card, Field, lasting, plural, Problem, useAction, useNow } from './bits.tsx';
import { castOf } from './characters.ts';
import { ChoiceFields } from './Claude.tsx';
import { compose } from './compose.ts';
import { nameOf } from './conversation.ts';
import { AgentCreature, Creature } from './Creature.tsx';
import { draftOf, setDraft, useDraft } from './drafts.ts';
import { useAppState, type TaskView, useIsLocal } from './live.ts';
import { go } from './route.tsx';
import { choiceName } from './usage.ts';

/** What waits for the owner in this chat, at the end of the conversation. */
export function Decisions({ chat }: { chat: string }) {
  const state = useAppState();
  const task = state.tasks.find((t) => t.id === chat);
  const items = state.needsYou.filter((n) => n.task === chat || (n.task === null && n.agent === `${chat}/main`));
  const team = state.agents.filter((a) => a.task === chat);
  const cards = [
    task?.state === 'plan-ready' && <PlanCard key={`plan ${task.planVersion}`} task={task} />,
    task?.state === 'writing-prompts' && <p key="writing" className="text-small text-soft">Main is writing the prompts: {team.filter((a) => task.prompts[a.name]).length} of {team.length} done.</p>,
    task && task.toStart.length > 0 && <PromptCards key="prompts" task={task} />,
    ...items.map((item, i) => <Decision key={`${item.kind}-${item.agent ?? ''}-${i}`} item={item} chat={chat} />),
    task && (task.state === 'in-review' || task.state === 'merged') && <LaterTasks key="later" task={task} />,
  ].filter(Boolean);
  return cards.length > 0 ? <div data-decisions className="mt-6 grid max-w-[52rem] grid-cols-[minmax(0,1fr)] gap-4">{cards}</div> : null;
}

/** Only what was chosen. The rest stays the same as main. */
const choiceOf = ({ model, effort }: Partial<TeamMember>) => ({ ...(model !== undefined && { model }), ...(effort !== undefined && { effort }) });

type TeamDraft = { version: number; team: TeamMember[]; maximum: string };

function PlanCard({ task }: { task: TaskView }) {
  const { agents, models } = useAppState();
  const main = agents.find((a) => a.id === `${task.project}/main`)!;
  const [draft, setDraft] = useDraft<TeamDraft>(`plan ${task.id}`);
  const isMine = draft?.version === task.planVersion;
  const { team, maximum } = isMine ? draft : { team: task.proposedTeam, maximum: String(task.proposedTeam.length) };
  const edit = (part: Partial<TeamDraft>) => setDraft({ version: task.planVersion, team, maximum, ...part });
  const setTeam = (next: TeamMember[]) => edit({ team: next });
  const [editing, setEditing] = useState<number>();
  const { busy, problem, run } = useAction();
  const plan = task.plan!;
  const cast = castOf(team);
  const change = (i: number, part: Partial<TeamMember>) => setTeam(team.map((m, j) => (i === j ? { ...m, ...part } : m)));
  const resize = (next: TeamMember[]) => {
    // The maximum follows the team, unless the owner chose a higher one.
    edit({ team: next, ...((Number(maximum) === team.length || Number(maximum) < next.length) && { maximum: String(next.length) }) });
  };
  return (
    <Card title={task.title} tag={<span className="text-small text-soft">Plan to approve</span>} actions={<>
      <Button onClick={() => compose(task.id, 'Please change the plan: ')}>Ask for changes</Button>
      <Button look="primary" disabled={busy} onClick={() => void run(() => post(`tasks/${task.id}/approve`, { team, maxAgents: Number(maximum), version: task.planVersion })).then((ok) => { if (ok) setDraft(undefined); })}>Approve plan and team</Button>
    </>}>
      {draft && !isMine && (
        <div className="flex flex-wrap items-center gap-2 rounded-control border border-wait px-3 py-2 text-small">
          <p className="mr-auto">Main sent a new plan while you were changing the last one. This is the new one.</p>
          <Button onClick={() => setDraft(undefined)}>Keep the new team</Button><Button onClick={() => setDraft({ ...draft, version: task.planVersion })}>Use my team again</Button>
        </div>
      )}
      <PlanText plan={plan} />
      <h3 className="type-name mt-2">{team.length === 0 ? 'No team. Main does the work itself' : `Team of ${team.length}`}</h3>
      <ul className="grid gap-px overflow-hidden rounded-control border border-line bg-line">
        {team.map((member, i) => (
          <li key={i} className="flex flex-wrap items-center gap-x-4 gap-y-2 bg-surface px-3 py-2">
            <Creature {...cast[i]!} size={32} seed={member.name} className={editing === i ? 'self-start' : ''} />
            {editing === i ? (
              <div className="grid min-w-0 flex-1 basis-4/5 gap-3 py-1">
                <Field label="Name" hint="Used after an @, such as backend" value={member.name} onChange={(name) => change(i, { name })} autoFocus />
                <Field label="Job" lines={2} value={member.job} onChange={(job) => change(i, { job })} />
                <div className="grid gap-1.5"><span className="text-small font-medium">Model and effort</span>
                  <ChoiceFields value={member} inherit={main} of={member.name || 'the new agent'} onChange={(choice) => setTeam(team.map((m, j) => (i === j ? { name: m.name, job: m.job, reviewer: m.reviewer, ...choiceOf(choice) } : m)))} /></div>
              </div>
            ) : <p className="min-w-0 flex-1 basis-48 text-small"><span className="type-name text-body">{member.name || 'New agent'}</span> <span className="text-soft">{member.job}</span>{models.length > 0 && <span className="block text-tag text-soft">{choiceName({ model: member.model === undefined ? main.model : member.model, effort: (member.effort === undefined && member.model === undefined ? main.effort : member.effort) ?? null }, models)}</span>}</p>}
            <div className="flex grow flex-wrap items-center justify-end gap-2 sm:grow-0">
              <label className="mr-2 flex grow items-center gap-2 text-small"><input type="checkbox" className="size-4 accent-fg" checked={member.reviewer} onChange={(e) => change(i, { reviewer: e.target.checked })} />Must agree before the PR</label>
              <Button aria-label={`${editing === i ? 'Finish editing' : 'Edit'} ${member.name}`} onClick={() => setEditing(editing === i ? undefined : i)}>{editing === i ? 'Done' : 'Edit'}</Button>
              <Button aria-label={`Remove ${member.name}`} onClick={() => { resize(team.filter((_, j) => j !== i)); setEditing(undefined); }}>Remove</Button>
            </div>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => { resize([...team, { name: '', job: '', reviewer: false }]); setEditing(team.length); }}>Add an agent</Button>
        <label className="ml-auto flex items-center gap-2 text-small">Maximum agents
          <input type="number" min={team.length} max={20} value={maximum} onChange={(e) => edit({ maximum: e.target.value })} className="h-8 w-16 rounded-control border border-line-strong bg-ground px-2 text-small" />
        </label>
      </div>
      <p className="text-small text-soft">Main can add agents by itself up to this number. Beyond it, you are asked.</p>
      <Problem>{problem}</Problem>
    </Card>
  );
}

export function PlanText({ plan }: { plan: NonNullable<TaskView['plan']> }) {
  const parts = [['What', plan.what], ['Why', plan.why], ['Risks', plan.risks], ['Done when', plan.doneWhen], ['Size', plan.size], ...(plan.later?.length ? [['Later', plan.later.join('\n')]] : [])];
  return <dl className="grid gap-x-4 gap-y-2 text-small sm:grid-cols-[5.5rem_1fr]">{parts.map(([name, text]) => <div key={name} className="contents"><dt className="text-soft max-sm:-mb-1.5">{name}</dt><dd className="whitespace-pre-wrap">{text}</dd></div>)}</dl>;
}

const PARTS: { key: keyof Prompt; label: string }[] = [
  { key: 'job', label: 'Your job' }, { key: 'files', label: 'Your files' }, { key: 'workWith', label: 'Work with' }, { key: 'doneWhen', label: 'Done when' },
];
export function PromptText({ prompt }: { prompt: Prompt }) {
  return <dl className="grid gap-x-4 gap-y-2 text-small sm:grid-cols-[5.5rem_1fr]">{PARTS.map(({ key, label }) => <div key={key} className="contents"><dt className="text-soft max-sm:-mb-1.5">{label}</dt><dd className="break-words whitespace-pre-wrap">{prompt[key]}</dd></div>)}</dl>;
}

const promptDraft = (task: string, name: string) => `prompt ${task}/${name}`;
const savePrompt = async (task: string, name: string) => {
  const draft = draftOf<Prompt>(promptDraft(task, name));
  if (!draft) return;
  await post(`tasks/${task}/prompts/${name}`, draft);
  setDraft(promptDraft(task, name), undefined);
};

function PromptCards({ task }: { task: TaskView }) {
  const { busy, problem, run } = useAction();
  const names = task.toStart;
  const [edited, setEdited] = useState<Record<string, boolean>>({});
  const isEdited = (which: string[]) => which.some((name) => edited[name]);
  // What is on screen is what the agents get.
  const start = (which: string[]) => void run(async () => {
    for (const name of which) await savePrompt(task.id, name);
    await post(`tasks/${task.id}/start`, { names: which });
  });
  const label = (text: string, which: string[]) => (isEdited(which) ? `Save changes and ${text[0]!.toLowerCase()}${text.slice(1)}` : text);
  return (
    <Card title="Check the prompts" tag={<span className="text-small text-soft">Written by main from the approved plan</span>}
      actions={<Button look="primary" disabled={busy} onClick={() => start(names)}>{label(names.length === 1 ? `Start ${names[0]!}` : `Start all ${names.length}`, names)}</Button>}>
      {names.map((name) => (
        <PromptEditor key={name} task={task.id} name={name} prompt={task.prompts[name]!} onEditing={(is) => setEdited((now) => ({ ...now, [name]: is }))}
          {...(names.length > 1 && { startLabel: label(`Start only ${name}`, [name]), onStart: () => start([name]) })} />
      ))}
      <Problem>{problem}</Problem>
    </Card>
  );
}

function PromptEditor({ task, name, prompt, onEditing, startLabel, onStart }: { task: string; name: string; prompt: Prompt & { version: number; author: string }; onEditing: (isEditing: boolean) => void; startLabel?: string; onStart?: () => void }) {
  const [draft, change] = useDraft<Prompt>(promptDraft(task, name));
  const { busy, problem, run } = useAction();
  const { job, files, workWith, doneWhen } = prompt;
  useEffect(() => onEditing(draft !== undefined), [draft !== undefined]);
  return (
    <section aria-label={`${name}'s prompt`} className="grid gap-3 rounded-control border border-line p-3">
      <header className="flex flex-wrap items-center gap-2">
        <AgentCreature id={`${task}/${name}`} size={32} />
        <h3 className="type-name mr-auto">{name}{prompt.author === 'owner' && <span className="ml-2 text-small font-normal text-soft">Edited by you</span>}</h3>
        {draft
          ? <><Button onClick={() => change(undefined)}>Don’t change</Button><Button disabled={busy} onClick={() => void run(() => savePrompt(task, name))}>Save prompt</Button></>
          : <Button onClick={() => change({ job, files, workWith, doneWhen })}>Edit</Button>}
        {onStart && <Button onClick={onStart}>{startLabel}</Button>}
      </header>
      {draft ? PARTS.map(({ key, label }) => <Field key={key} label={label} lines={key === 'job' ? 5 : 2} value={draft[key]} onChange={(value) => change({ ...draft, [key]: value })} />) : <PromptText prompt={prompt} />}
      <Problem>{problem}</Problem>
    </section>
  );
}

function Decision({ item: { kind, agent, details = {} }, chat }: { item: NeedsYou; chat: string }) {
  const { busy, problem, run } = useAction();
  const now = useNow();
  const { agents } = useAppState();
  const isLocal = useIsLocal(chat);
  const button = (text: string, action: () => Promise<unknown>, look: 'primary' | 'quiet' = 'quiet') => <Button key={text} look={look} disabled={busy} onClick={() => void run(action)}>{text}</Button>;
  const write = (to: string[]) => <Button key="write" onClick={() => compose(chat, `${to.map((id) => `@${nameOf(id)}`).join(' ')} `)}>Write to {to.map(nameOf).join(' and ')}</Button>;
  const card = (title: string, text: ReactNode, actions: ReactNode, creature?: ReactNode) => <Card title={title} actions={actions}><div className="flex items-start gap-3">{creature}<div className="min-w-0 flex-1 text-small">{text}</div></div><Problem>{problem}</Problem></Card>;
  const who = agent ? nameOf(agent) : '';

  switch (kind) {
    case 'agent-request': return <AgentRequest chat={chat} name={details.name as string} />;
    case 'pull-request':
      return card(`PR #${details.number as number} is ready for you`, `The checks ran. Look at what changed, then ${isLocal ? 'put it in your folder' : 'merge it on GitHub'}.`, <Button look="primary" onClick={() => go(`/chats/${chat}/pr`)}>Review the PR</Button>);
    case 'agent-failed':
      return card(`${who} stopped with a problem`, <p className="break-words whitespace-pre-wrap">{details.problem as string}</p>, button('Try again', () => post('agents/resume', { agent }), 'primary'), <AgentCreature id={agent!} size={40} mood="worried" />);
    case 'blocked': {
      const by = details.by as string;
      return card(by === 'owner' ? `${who} needs you to continue` : `${who} has waited ${lasting(details.since as string, now)} for ${nameOf(by)}`, details.reason as string, write([by === 'owner' ? agent! : by]),
        <AgentCreature id={agent!} size={40} mood={by === 'owner' ? 'asking' : 'blocked'} />);
    }
    case 'going-in-circles': {
      const both = details.agents as string[];
      return card('Two agents are going in circles', `${both.map(nameOf).join(' and ')} have sent each other many messages without a commit, so they are paused. They continue as soon as you write to them, or you can let them go on as they are.`,
        <>{write(both)}{button('Let them continue', () => Promise.all(both.map((id) => post('agents/resume', { agent: id }))), 'primary')}</>);
    }
    case 'blocked-loop': {
      const loop = details.agents as string[];
      return card('Agents are waiting for each other', `${loop.map(nameOf).join(', ')} each wait for the next one, so none can continue. Tell them who goes first.`, write(loop));
    }
    case 'checks-failing':
      return card('The work keeps failing', <><p>It failed {plural(details.tries as number, 'time')} in a row. The last reason:</p><p className="type-code mt-2 break-words whitespace-pre-wrap">{details.reason as string}</p></>,
        <>{button('Open the PR anyway', () => post(`tasks/${chat}/open-anyway`))}{button('Let them try again', () => post(`tasks/${chat}/keep-trying`), 'primary')}</>);
    case 'automation-files':
      return card('This changes GitHub’s automation', <><p>These files decide what GitHub runs for this project. Allow them only if you expected this change.</p><ul className="type-code mt-2">{(details.files as string[]).map((f) => <li key={f}>{f}</li>)}</ul></>,
        button('Allow these changes', () => post(`tasks/${chat}/allow-automation-files`, { commit: details.commit }), 'primary'));
    case 'reviewer-missing': {
      const names = details.agents as string[];
      const missing = agents.filter((a) => a.task === chat && names.includes(a.name));
      return card('A reviewer is missing', `${names.join(', ')} must agree before the PR opens, but isn’t running.`,
        <>{missing.some((a) => a.state === 'failed') && button('Start again', () => Promise.all(missing.filter((a) => a.state === 'failed').map((a) => post('agents/resume', { agent: a.id }))))}
          {button(`Continue without ${names.join(', ')}`, () => Promise.all(missing.map((a) => post('agents/reviewer', { agent: a.id, reviewer: false }))), 'primary')}</>);
    }
    default: return null; // The plan and prompts have their own cards, and the usage limit is shown above everything.
  }
}

function AgentRequest({ chat, name }: { chat: string; name: string }) {
  const { tasks, agents } = useAppState();
  const { busy, problem, run } = useAction();
  const request = tasks.find((t) => t.id === chat)?.agentRequests.find((r) => r.name === name);
  if (!request) return null;
  // The one it will have once it joins.
  const persona = castOf([...agents.filter((a) => a.task === chat), { ...request, task: chat }]).at(-1)!;
  const answer = (yes: boolean) => void run(() => post(`tasks/${chat}/agent-requests/${name}`, { yes }));
  return (
    <Card title={`Add ${name} to the team?`} tag={<span className="text-small text-soft">Main asks, because the team is at your maximum</span>}
      actions={<><Button disabled={busy} onClick={() => answer(false)}>Don’t add</Button><Button look="primary" disabled={busy} onClick={() => answer(true)}>Add and start {name}</Button></>}>
      <div className="flex items-center gap-3"><Creature {...persona} size={40} seed={name} /><p className="min-w-0 flex-1 text-small">{request.job}{request.reviewer && ' Must agree before the PR.'}</p></div>
      <PromptText prompt={request.prompt} />
      <Problem>{problem}</Problem>
    </Card>
  );
}

function LaterTasks({ task }: { task: TaskView }) {
  const { tasks } = useAppState();
  const { busy, problem, run } = useAction();
  const later = (task.plan?.later ?? []).filter((request) => !tasks.some((t) => t.project === task.project && t.title === request.trim().split('\n')[0]!.slice(0, 80)));
  if (later.length === 0) return null;
  return (
    <Card title="Next from the same plan">
      <ul className="grid gap-2">
        {later.map((request) => (
          <li key={request} className="flex flex-wrap items-center gap-3 text-small"><span className="min-w-0 flex-1">{request}</span>
            <Button disabled={busy} onClick={() => void run(async () => go(`/chats/${(await post<TaskView>(`projects/${task.project}/tasks`, { request })).id}`))}>Start this task</Button></li>
        ))}
      </ul>
      <Problem>{problem}</Problem>
    </Card>
  );
}
