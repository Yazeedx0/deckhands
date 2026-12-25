import { useEffect, useState, type ReactNode } from 'react';
import { ActivityView } from './ActivityView.tsx';
import { AgentPanel } from './AgentPanel.tsx';
import { post } from './api.ts';
import { Button, clock, Confirm, Glyph, Menu, Tag, TaskTag } from './bits.tsx';
import { Chat } from './Chat.tsx';
import { DeleteMessages, DeleteTask } from './Delete.tsx';
import { Inbox } from './Inbox.tsx';
import { live, useAppState, useIsLocal, useLive } from './live.ts';
import { NewTask, ProjectSettings } from './Projects.tsx';
import { PullRequestView } from './PullRequest.tsx';
import { go, Link, useRoute } from './route.tsx';
import { Sidebar } from './Sidebar.tsx';
import { allowSound } from './sound.ts';
import { TeamPanel } from './TeamPanel.tsx';
import { UsagePage } from './UsagePage.tsx';

export function App() {
  const connection = useLive((s) => s.connection);
  const isLoaded = useLive((s) => s.state !== undefined);
  useEffect(() => { allowSound(); void live.start(); }, []);
  if (connection === 'signed-out') return <Notice title="Open it from the terminal">This browser isn’t signed in. Run <Code>agents</Code> in the folder of your project.</Notice>;
  if (!isLoaded) return connection === 'lost' ? <Notice title="This project isn’t open">Run <Code>agents</Code> in its folder. This page connects by itself.</Notice> : null;
  return <Shell />;
}

function Shell() {
  const state = useAppState();
  const project = state.projects[0]!;
  const connection = useLive((s) => s.connection);
  const { parts, query } = useRoute();
  const [menu, setMenu] = useState(false);
  const address = parts.join('/');
  useEffect(() => setMenu(false), [address]);
  const unread = Object.values(state.unread).reduce((sum, n) => sum + n, 0);
  useEffect(() => { document.title = `${unread + state.needsYou.length > 0 ? `(${unread + state.needsYou.length}) ` : ''}${project.name}`; }, [unread, state.needsYou.length, project.name]);

  // While a new project is being prepared, there is time to check its commands.
  const showsSettings = parts.length === 0 && project.state !== 'ready';
  useEffect(() => { if (showsSettings) go(`/projects/${project.id}/settings`, true); }, [showsSettings, project.id]);
  const newest = state.tasks.findLast((t) => t.state !== 'merged' && t.state !== 'cancelled') ?? project;
  const here = parts.length > 0 ? parts : ['chats', newest.id];
  return (
    <div className="flex h-dvh flex-col">
      <Notices isLost={connection === 'lost'} />
      <div className="relative grid min-h-0 flex-1 md:grid-cols-[16.5rem_minmax(0,1fr)]">
        <div className="flex h-12 items-center gap-3 border-b border-line px-3 md:hidden">
          <Button aria-expanded={menu} onClick={() => setMenu(!menu)}><Glyph name="menu" />Menu</Button>
          {state.needsYou.length > 0 && <Tag look="wait">{state.needsYou.length} for you</Tag>}
          {unread > 0 && <Tag look="you">{unread} unread</Tag>}
        </div>
        <div className={`min-h-0 border-line md:border-r ${menu ? 'absolute inset-x-0 top-12 bottom-0 z-20' : 'max-md:hidden'}`}><Sidebar here={here} /></div>
        <main className="flex min-h-0 min-w-0 flex-col overflow-y-auto max-md:h-[calc(100dvh-3rem)]"><Place here={here} query={query} /></main>
      </div>
    </div>
  );
}

function Place({ here, query }: { here: string[]; query: URLSearchParams }) {
  const [kind, id, view] = here;
  if (kind === 'inbox') return <Inbox />;
  if (kind === 'usage') return <UsagePage />;
  if (kind === 'projects' && id && view === 'settings') return <ProjectSettings key={id} id={id} />;
  if (kind === 'projects' && id && view === 'new-task') return <NewTask key={id} project={id} />;
  if (kind === 'chats' && id) return <ChatPlace key={id} chat={id} view={view} query={query} />;
  return <Notice title="There is nothing here"><Link to="/" className="underline">Go to the newest chat</Link></Notice>;
}

function ChatPlace({ chat, view, query }: { chat: string; view: string | undefined; query: URLSearchParams }) {
  const state = useAppState();
  const [cancelling, setCancelling] = useState(false);
  const [team, setTeam] = useState(false);
  const [deleting, setDeleting] = useState<'messages' | 'task'>();
  const isLocal = useIsLocal(chat);
  const agent = query.get('agent');
  useEffect(() => { if (agent) setTeam(true); }, [agent]);
  // On a small screen the team covers the message field.
  useEffect(() => { const close = () => setTeam(false); window.addEventListener('compose', close); return () => window.removeEventListener('compose', close); }, []);
  const task = state.tasks.find((t) => t.id === chat);
  const project = state.projects.find((p) => p.id === (task?.project ?? chat));
  if (!project) return <Notice title="There is no such chat"><Link to="/" className="underline">Go to the newest chat</Link></Notice>;
  const pullRequest = state.pullRequests.find((p) => p.task === chat);
  const canCancel = task && task.state !== 'merged' && task.state !== 'cancelled';
  const tab = (to: string, name: string, isHere: boolean) => (
    <Link to={to} aria-current={isHere ? 'page' : undefined} className="inline-flex h-11 items-center px-3.5 text-small font-medium text-soft hover:text-fg aria-[current=page]:text-fg aria-[current=page]:shadow-[inset_0_-2px_0_var(--color-fg)]">{name}</Link>
  );
  const isPullRequest = view === 'pr';
  const showsTeam = !isPullRequest;
  return (
    <div className={`grid min-h-0 flex-1 ${showsTeam ? 'lg:grid-cols-[minmax(0,1fr)_21.5rem]' : ''}`}>
      <div className="flex min-h-0 min-w-0 flex-col">
        <header className="border-b border-line px-4 md:px-6">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-3">
            <h1 className="type-name min-w-0 truncate text-title">{task?.title ?? project.name}</h1>
            {task && <TaskTag state={task.state} />}
            {task?.checksRunning && <Tag look="open">Checks running</Tag>}
            <div className="ml-auto flex gap-2">
              {canCancel && <Button onClick={() => setCancelling(true)}>Cancel task</Button>}
              {showsTeam && <Button className="lg:hidden" aria-expanded={team} onClick={() => setTeam(!team)}>{team ? 'Hide team' : 'Team'}</Button>}
              <Menu label="More" items={[{ name: 'Delete all messages', onChoose: () => setDeleting('messages') }, ...(task ? [{ name: 'Delete task', onChoose: () => setDeleting('task') }] : [])]} />
            </div>
          </div>
          <nav aria-label="Views" className="-mx-3.5 flex">
            {tab(`/chats/${chat}`, 'Chat', view === undefined)}
            {tab(`/chats/${chat}/activity`, 'Activity', view === 'activity')}
            {pullRequest && tab(`/chats/${chat}/pr`, `PR #${pullRequest.number}`, isPullRequest)}
          </nav>
        </header>
        {view === 'activity' ? <ActivityView chat={chat} only={query.get('of')} />
          : isPullRequest ? <PullRequestView task={chat} file={query.get('file')} line={Number(query.get('line')) || null} sinceSeen={query.get('since') === 'seen'} />
            : <Chat chat={chat} target={query.get('message')} />}
      </div>
      {showsTeam && (
        <aside aria-label="Team" className={`min-h-0 overflow-y-auto border-line bg-ground lg:border-l ${team ? 'max-lg:absolute max-lg:inset-x-0 max-lg:top-24 max-lg:bottom-0 max-lg:z-10 max-lg:border-t md:max-lg:left-[16.5rem]' : 'max-lg:hidden'}`}>
          {agent ? <AgentPanel key={agent} chat={chat} name={agent} /> : <TeamPanel chat={chat} />}
        </aside>
      )}
      {deleting === 'messages' && <DeleteMessages chat={chat} onClose={() => setDeleting(undefined)} />}
      {deleting === 'task' && task && <DeleteTask task={task} onClose={() => setDeleting(undefined)} />}
      {cancelling && task && (
        <Confirm title={`Cancel “${task.title}”?`} action="Cancel task" onClose={() => setCancelling(false)} onConfirm={() => post(`tasks/${chat}/cancel`)}>
          Its agents stop for good. The chat and their commits are kept{pullRequest && !isLocal ? `, and PR #${pullRequest.number} stays open on GitHub` : ''}.
        </Confirm>
      )}
    </div>
  );
}

/** Things that keep every agent from working. */
function Notices({ isLost }: { isLost: boolean }) {
  const { problem, hasClaudeLogin, usageLimit } = useAppState();
  const strip = (content: ReactNode) => <div role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-raised px-4 py-2 text-small">{content}</div>;
  return (
    <>
      {isLost && strip(<><Glyph name="cross" className="text-fault" />The connection to the app is lost. It reconnects by itself once the app runs again.</>)}
      {problem && strip(<><Glyph name="alert" className="size-3.5! text-wait" /><span className="font-medium">Agents can’t run yet.</span><span className="text-soft">{problem}</span></>)}
      {!hasClaudeLogin && strip(<><Glyph name="alert" className="size-3.5! text-wait" /><span className="font-medium">Agents need a Claude login.</span><span>In a terminal, run <Code>claude setup-token</Code> and copy the token. Then run <Code>security add-generic-password -U -s agents-platform-claude -a claude -w</Code> and paste it there.</span></>)}
      {usageLimit && strip(<><Glyph name="pause" className="text-wait" /><span className="font-medium">Claude’s usage limit is reached, so agents are paused.</span><span className="text-soft">{usageLimit.resetsAt ? `It resets at ${clock(usageLimit.resetsAt * 1000)}. Then` : 'Claude didn’t say when it ends. Wait a few minutes, then'} choose “Resume all”.</span></>)}
    </>
  );
}

const Code = ({ children }: { children: ReactNode }) => <code className="type-code rounded-tag bg-ground px-1.5 py-0.5 break-all">{children}</code>;

function Notice({ title, children }: { title: string; children: ReactNode }) {
  return <div className="m-auto grid max-w-md gap-2 p-6"><h1 className="type-display text-stage">{title}</h1><p className="text-soft">{children}</p></div>;
}
