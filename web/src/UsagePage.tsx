import type { Agent } from '../../server/src/agents.ts';
import { measuredAt, PlanLimits } from './Claude.tsx';
import { useAppState } from './live.ts';
import { Link } from './route.tsx';
import { choiceName, dollars, modelName, short } from './usage.ts';

const sum = (agents: Agent[], key: 'tokensRead' | 'tokensWritten' | 'cost') => agents.reduce((total, agent) => total + agent[key], 0);

/** The owner's plan, and which agent used how much of it. */
export function UsagePage() {
  const { limits, agents, tasks, projects } = useAppState();
  const groups = [
    ...tasks.toReversed().map((task) => ({ id: task.id, title: task.title, team: agents.filter((a) => a.task === task.id) })),
    ...projects.map((project) => ({ id: project.id, title: project.name, team: agents.filter((a) => a.task === null && a.project === project.id) })),
  ].map((group) => ({ ...group, team: group.team.filter((a) => a.tokensRead + a.tokensWritten > 0) })).filter((group) => group.team.length > 0);
  const all = groups.flatMap((group) => group.team);
  const most = Math.max(...all.map((a) => a.cost), 0);
  const cell = 'py-2 pl-3 text-right tabular-nums align-top';
  return (
    <div className="mx-auto w-full max-w-[52rem] px-4 py-6 md:px-6">
      <h1 className="type-display text-stage">Claude usage</h1>
      <section aria-label="Your plan" className="mt-5 grid gap-4 rounded-window border border-line-strong bg-surface p-4 sm:max-w-[30rem]">
        <h2 className="type-name text-lead">Your plan</h2>
        <PlanLimits />
        {limits && <p className="text-small text-soft">{measuredAt(limits.at)} Claude in other places counts too, so it can be more by now.</p>}
      </section>

      <h2 className="type-name mt-8 text-lead">By agent</h2>
      {all.length === 0 ? <p className="mt-2 text-soft">No agent has answered yet.</p> : (
        <>
          <p className="mt-1 max-w-prose text-small text-soft">Worth is what the same work costs at the prices of Claude’s API. Your plan doesn’t bill it. Older work that was done before the app counted it is missing there.</p>
          <table className="mt-3 w-full border-collapse text-small">
            <thead><tr className="border-b border-line-strong text-soft"><th className="py-2 text-left font-medium">Agent</th><th className={`${cell} font-medium`}>Read</th><th className={`${cell} font-medium`}>Written</th><th className={`${cell} font-medium`}>Worth</th><th className="w-32 pl-4 max-sm:hidden"><span className="sr-only">Compared</span></th></tr></thead>
            {groups.map(({ id, title, team }) => (
              <tbody key={id}>
                <tr><th colSpan={5} scope="rowgroup" className="pt-5 pb-1 text-left"><Link to={`/chats/${id}`} className="type-name text-body underline-offset-2 hover:underline">{title}</Link></th></tr>
                {team.toSorted((a, b) => b.cost - a.cost || b.tokensRead - a.tokensRead).map((agent) => (
                  <tr key={agent.id} className="border-t border-line">
                    <th scope="row" className="min-w-0 py-2 text-left font-normal"><Link to={`/chats/${id}?agent=${agent.name}`} className="font-medium underline-offset-2 hover:underline">{agent.name}</Link><Model agent={agent} /></th>
                    <td className={cell}>{short(agent.tokensRead)}</td><td className={cell}>{short(agent.tokensWritten)}</td><td className={cell}>{agent.cost > 0 ? dollars(agent.cost) : ''}</td>
                    <td className="pl-4 align-top max-sm:hidden"><span aria-hidden="true" className="mt-4 block h-1.5 rounded-tag bg-soft" style={{ width: most > 0 ? `${(agent.cost / most) * 100}%` : 0 }} /></td>
                  </tr>
                ))}
              </tbody>
            ))}
            <tfoot><tr className="type-name border-t border-line-strong"><th scope="row" className="py-2 text-left">All together</th><td className={cell}>{short(sum(all, 'tokensRead'))}</td><td className={cell}>{short(sum(all, 'tokensWritten'))}</td><td className={cell}>{dollars(sum(all, 'cost'))}</td><td className="max-sm:hidden" /></tr></tfoot>
          </table>
        </>
      )}
    </div>
  );
}

function Model({ agent }: { agent: Agent }) {
  const { models } = useAppState();
  return <span className="block text-tag text-soft">{agent.modelUsed ? modelName(agent.modelUsed) : choiceName(agent, models)}</span>;
}
