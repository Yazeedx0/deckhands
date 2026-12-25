import type { AgentStore } from './agents.ts';
import { transaction, type Database } from './database.ts';
import type { Delivery } from './delivery.ts';
import type { EventLog } from './events.ts';
import type { GitHubComment, PullRequestOnGitHub } from './github.ts';
import { pullRequestBranch, type Repositories } from './repositories.ts';
import type { TaskEngine } from './tasks.ts';

type Parts = {
  events: EventLog;
  agents: AgentStore;
  tasks: TaskEngine;
  delivery: Delivery;
  repositories: Pick<Repositories, 'bringIn' | 'refresh' | 'defaultBranch'>;
  read: (project: string, number: number) => Promise<PullRequestOnGitHub>;
  /** The owner's GitHub name. */
  owner: (project: string) => Promise<string>;
  stop: (agent: string) => Promise<void>;
};

/** Follows open PRs on GitHub: comments, checks, new commits, and the owner's merge. */
export class PullRequestWatcher {
  readonly #db: Database;
  readonly #parts: Parts;
  constructor(db: Database, parts: Parts) { this.#db = db; this.#parts = parts; }

  /** Looks at every open PR once. A PR that can't be read now is looked at next time. */
  async check(): Promise<void> {
    const open = this.#parts.tasks.all().filter((task) => task.state === 'in-review');
    // Agents need the newest default branch to solve conflicts, and the page to show only what the PR changes.
    await Promise.allSettled([...new Set(open.map((task) => task.project))].map((project) => this.#parts.repositories.refresh(project)));
    await Promise.allSettled(open.map((task) => this.#checkOne(task.id, task.project)));
  }

  /** What GitHub said last. */
  latest(task: string): PullRequestOnGitHub | undefined {
    const row = this.#db.prepare('SELECT github FROM pull_requests WHERE task = ?').get(task);
    return row?.github ? JSON.parse(row.github as string) : undefined;
  }

  /** Comments from other people, which agents have not seen. */
  waitingComments(task: string): GitHubComment[] {
    return (this.latest(task)?.comments ?? []).filter((comment) => !this.#isHandled(task, comment.id));
  }

  forward(task: string, id: string): void {
    const comment = this.waitingComments(task).find((c) => c.id === id);
    if (!comment) throw new Error('This comment was already forwarded');
    transaction(this.#db, () => {
      this.#handle(task, id);
      this.#parts.tasks.tellMain(task, `The owner forwards a comment that ${comment.author} left on the PR:\n${quote(comment)}`);
      this.#parts.events.publish('pull-request', { task });
    });
  }

  async #checkOne(task: string, project: string): Promise<void> {
    const { tasks, delivery, repositories, read, owner, stop, agents, events } = this.#parts;
    const pullRequest = delivery.pullRequest(task);
    if (!pullRequest) return;
    const [now, me] = await Promise.all([read(project, pullRequest.number), owner(project)]);

    const newCommits = now.state === 'open' && now.commit !== pullRequest.commit && !this.#isHandled(task, `commit-${now.commit}`)
      // Our own push may have finished after we read the PR.
      && now.commit !== delivery.pullRequest(task)?.commit;
    if (newCommits) await repositories.bringIn(project, task);
    if (!tasks.has(task)) return; // The owner deleted it while we waited for GitHub.

    transaction(this.#db, () => {
      const before = JSON.stringify(this.latest(task));
      this.#db.prepare('UPDATE pull_requests SET github = ? WHERE task = ?').run(JSON.stringify(now), task);
      if (before !== JSON.stringify(now)) events.publish('pull-request', { task });
      if (now.state !== 'open') return tasks.moveTo(task, now.state === 'merged' ? 'merged' : 'cancelled');

      if (newCommits) {
        this.#handle(task, `commit-${now.commit}`);
        tasks.tellMain(task, `Someone else added commits to the PR. Combine them with "git merge github/${pullRequestBranch(task)}" before you add more.`);
      }
      if (now.conflicts && !this.#isHandled(task, `conflict-${now.commit}`)) {
        this.#handle(task, `conflict-${now.commit}`);
        const branch = repositories.defaultBranch(project);
        tasks.tellMain(task, `The PR conflicts with other work that is now on ${branch}. Combine them with "git merge github/${branch}", solve the conflicts, have it tested, and call add_commits_to_pr.`);
      }
      const mine = now.comments.filter((c) => c.author === me && !this.#isHandled(task, c.id));
      if (mine.length > 0) {
        for (const comment of mine) this.#handle(task, comment.id);
        tasks.tellMain(task, `The owner commented on the PR. Have it taken care of:\n${mine.map(quote).join('\n')}`);
      }
      const failed = now.checks.filter((c) => c.state === 'failed' && !this.#isHandled(task, `check-${now.commit}-${c.name}`));
      if (failed.length > 0) {
        for (const check of failed) this.#handle(task, `check-${now.commit}-${check.name}`);
        tasks.tellMain(task, `These checks failed on GitHub for ${now.commit}:\n${failed.map((c) => `- ${c.name}: ${c.url}`).join('\n')}`);
      }
    });
    if (now.state !== 'open') await Promise.all(agents.inTask(task).map((agent) => stop(agent.id)));
  }

  #isHandled(task: string, item: string): boolean {
    return this.#db.prepare('SELECT 1 FROM handled_on_github WHERE task = ? AND item = ?').get(task, item) !== undefined;
  }

  #handle(task: string, item: string): void {
    this.#db.prepare('INSERT INTO handled_on_github (task, item) VALUES (?, ?) ON CONFLICT DO NOTHING').run(task, item);
  }
}

const quote = ({ file, line, text }: GitHubComment) => `- ${file ? `${file}${line ? `:${line}` : ''}: ` : ''}${text}`;
