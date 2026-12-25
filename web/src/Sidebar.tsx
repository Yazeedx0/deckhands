import type { NeedsYou } from '../../server/src/needs-you.ts';
import { post } from './api.ts';
import { Button, clock, Glyph, lasting, Problem, taskWord, useAction, useNow } from './bits.tsx';
import { SidebarUsage } from './Claude.tsx';
import { nameOf } from './conversation.ts';
import { AgentCreature } from './Creature.tsx';
import { useAppState, type AppState } from './live.ts';
import { Link } from './route.tsx';

const row = 'flex min-h-9 items-center gap-2 rounded-control px-2.5 py-1.5 text-small hover:bg-raised aria-[current=page]:bg-raised';

export function Sidebar({ here }: { here: string[] }) {
  const state = useAppState();
  const unread = Object.values(state.unread).reduce((sum, count) => sum + count, 0);
  const paused = state.agents.filter((a) => a.state === 'paused');
  const { busy, problem, run } = useAction();
  return (
    <nav aria-label="Project and inbox" className="flex h-full flex-col gap-5 overflow-y-auto bg-ground p-3">
      <Link to="/" className="type-name flex h-9 items-center gap-2 px-2 text-[1.0625rem]">
        <svg viewBox="0 0 24 24" className="size-6" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 4V21M12 11.500H6M12 17.500H18" /><g fill="currentColor" stroke="none"><circle cx="12" cy="4" r="2.600" /><circle cx="5" cy="11.500" r="2.200" /><circle cx="19" cy="17.500" r="2.200" /></g></svg>
        Deckhands
      </Link>

      {state.needsYou.length > 0 && (
        <section aria-label="Needs you" className="rounded-window border border-line-strong bg-surface p-1.5">
          <h2 className="type-name flex items-center gap-2 px-2 pt-1 pb-1.5 text-small"><svg viewBox="0 0 12 12" className="size-3 text-wait" aria-hidden="true"><path d="M6 0.800L11.200 6L6 11.200L0.800 6Z" fill="currentColor" /></svg>Needs you<span className="ml-auto text-soft">{state.needsYou.length}</span></h2>
          <ul>{state.needsYou.map((item, i) => <li key={i}><NeedsYouRow item={item} state={state} /></li>)}</ul>
        </section>
      )}

      {paused.length > 0 && (
        <div className="grid gap-2 px-2.5 text-small">
          <p className="text-soft">{paused.length === 1 ? '1 agent is paused.' : `${paused.length} agents are paused.`}</p>
          <Button disabled={busy} onClick={() => void run(() => post('agents/resume-all'))}>{paused.length === 1 ? 'Resume it' : 'Resume all'}</Button>
          <Problem>{problem}</Problem>
        </div>
      )}

      <Link to="/inbox" aria-current={here[0] === 'inbox' ? 'page' : undefined} className={row}>
        Inbox{unread > 0 && <Count number={unread} />}
      </Link>

      {state.projects.map((project) => {
        const tasks = state.tasks.filter((t) => t.project === project.id).toReversed();
        const current = (id: string) => (here[0] === 'chats' && here[1] === id ? 'page' as const : undefined);
        return (
          <section key={project.id} aria-label={project.name} className="grid grid-cols-[minmax(0,1fr)] gap-0.5">
            <div className="flex items-center gap-1 pr-1 pl-2.5">
              <h2 className="type-name min-w-0 flex-1 truncate text-small">{project.name}</h2>
              <Link to={`/projects/${project.id}/settings`} className="rounded-tag px-1.5 py-1 text-tag text-soft hover:bg-raised hover:text-fg">Settings</Link>
            </div>
            <Link to={`/chats/${project.id}`} aria-current={current(project.id)} className={row}>Main chat{state.unread[project.id] && <Count number={state.unread[project.id]!} />}</Link>
            {tasks.map((task) => (
              <Link key={task.id} to={`/chats/${task.id}`} aria-current={current(task.id)} className={row}>
                <span className={`min-w-0 flex-1 truncate ${task.state === 'merged' || task.state === 'cancelled' ? 'text-soft' : ''}`}>{task.title}</span>
                {state.unread[task.id] ? <Count number={state.unread[task.id]!} /> : <span className="text-tag text-soft">{taskWord(task.state)}</span>}
              </Link>
            ))}
            <Link to={`/projects/${project.id}/new-task`} aria-current={here[0] === 'projects' && here[1] === project.id && here[2] === 'new-task' ? 'page' : undefined} className={`${row} text-soft hover:text-fg`}><Glyph name="plus" />New task</Link>
          </section>
        );
      })}
      <div className="mt-auto border-t border-line pt-3 pb-1"><SidebarUsage isHere={here[0] === 'usage'} /></div>
    </nav>
  );
}

function Count({ number }: { number: number }) {
  return <span className="ml-auto rounded-tag bg-you-tint px-1.5 text-tag font-medium text-you" aria-label={`${number} unread`}>{number}</span>;
}

function NeedsYouRow({ item, state }: { item: NeedsYou; state: AppState }) {
  const now = useNow();
  const task = state.tasks.find((t) => t.id === item.task);
  const place = task?.title ?? state.projects.find((p) => p.id === item.task)?.name ?? 'All agents';
  const agentProject = state.agents.find((a) => a.id === item.agent)?.project;
  const chat = item.task ?? agentProject;
  const to = item.kind === 'pull-request' ? `/chats/${item.task}/pr` : chat ? `/chats/${chat}` : '/';
  return (
    <Link to={to} className="flex items-center gap-2 rounded-control px-2 py-1.5 text-small hover:bg-raised">
      <span className="grid min-w-0 flex-1">
        <span>{describe(item, now)}</span>
        <span className="truncate text-tag text-soft">{place}</span>
      </span>
      {item.agent && <AgentCreature id={item.agent} size={24} mood={item.kind === 'agent-failed' ? 'worried' : item.details?.by === 'owner' ? 'asking' : 'blocked'} />}
    </Link>
  );
}

function describe({ kind, agent, details = {} }: NeedsYou, now: number): string {
  const who = agent ? nameOf(agent) : '';
  switch (kind) {
    case 'plan-ready': return 'A plan to approve';
    case 'prompts-ready': return 'Prompts to check and start';
    case 'agent-request': return `Main wants to add ${details.name as string}`;
    case 'pull-request': return `PR #${details.number as number} to review`;
    case 'agent-failed': return `${who} stopped with a problem`;
    case 'blocked': return details.by === 'owner' ? `${who} is waiting for you` : `${who} has waited ${lasting(details.since as string, now)} for ${nameOf(details.by as string)}`;
    case 'going-in-circles': return 'Two agents are going in circles';
    case 'blocked-loop': return 'Agents are waiting for each other';
    case 'checks-failing': return 'The work keeps failing its checks';
    case 'automation-files': return 'A change to GitHub’s automation';
    case 'reviewer-missing': return 'A reviewer is missing';
    case 'usage-limit': return details.resetsAt ? `Claude’s usage limit, until ${clock((details.resetsAt as number) * 1000)}` : 'Claude’s usage limit is reached';
  }
}
