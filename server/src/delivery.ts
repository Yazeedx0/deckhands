import type { AgentStore } from './agents.ts';
import type { AttentionList } from './attention.ts';
import { transaction, type Database } from './database.ts';
import type { EventLog } from './events.ts';
import { pullRequestBranch, type PushOptions, type Repositories } from './repositories.ts';
import { BEING_BUILT, type TaskEngine } from './tasks.ts';
import type { DeliveryTools, PullRequestDescription } from './tools.ts';

/**
 * knownBefore: the default branch fails the same check, so it doesn't stop the PR. It also can't
 * show new problems, so `before` keeps what it says there, to compare.
 */
export type CheckResult = { command: string; ok: boolean; output: string; knownBefore: boolean; before?: string };
export type Review = { agent: string; commit: string; agreed: boolean; notes: string; at: string; isCurrent: boolean };
export type OpenPullRequest = { branch: string; base: string; title: string; body: string };
export type PullRequest = {
  task: string; number: number; url: string; description: PullRequestDescription;
  commit: string; openedWithFailures: boolean; seenCommit: string | null; openedAt: string;
};

type Parts = {
  events: EventLog;
  agents: AgentStore;
  attention: AttentionList;
  tasks: TaskEngine;
  repositories: Pick<Repositories, 'takeOut' | 'push' | 'bringIn' | 'defaultBranch'>;
  runChecks: (project: string, task: string, commit: string) => Promise<CheckResult[]>;
  github: {
    open: (project: string, pullRequest: OpenPullRequest) => Promise<{ number: number; url: string }>;
    stateOf: (project: string, number: number) => Promise<'open' | 'closed' | 'merged'>;
  };
  /** Extra text for the PR description, such as the map of the change. */
  describeChange?: (project: string, commit: string) => Promise<string>;
  maxTries: number;
  /** Waits between attempts when GitHub or Docker can't be reached. */
  retryAfterMs?: number[];
};

type DeliveryRow = { description: string | null; tries: number; forced: string | null };

/** The app is closing. The delivery continues after the next start. */
class Interrupted extends Error {}

const passes = (results: CheckResult[]) => results.every((r) => r.ok || r.knownBefore);

/** Takes finished work through checks and reviews to a PR. It has no way to merge. */
export class Delivery implements DeliveryTools {
  readonly #db: Database;
  readonly #parts: Parts;
  readonly #running = new Map<string, Promise<void>>();
  #isShutDown = false;
  constructor(db: Database, parts: Parts) { this.#db = db; this.#parts = parts; }

  async submit(task: string, description: PullRequestDescription): Promise<string> {
    if (this.pullRequest(task)) throw new Error('The PR is already open. Use add_commits_to_pr');
    this.#checkMayRun(task);
    this.#save(task, 'description', JSON.stringify(description));
    this.#run(task);
    return 'The checks are running. End your turn: you will get a message with the result.';
  }

  async addCommits(task: string): Promise<string> {
    if (!this.pullRequest(task)) throw new Error('There is no PR yet. Use submit_for_pr');
    this.#checkMayRun(task);
    this.#run(task);
    return 'The checks are running. End your turn: you will get a message with the result.';
  }

  async review(agent: string, commit: string, agreed: boolean, notes: string): Promise<string> {
    const { task, name, reviewer } = this.#parts.agents.get(agent);
    if (task === null || !reviewer) throw new Error('You were not asked to review. Tell main what you found instead');
    transaction(this.#db, () => {
      this.#db.prepare('INSERT INTO reviews (task, agent, commit_id, agreed, notes, at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(task, agent, commit, agreed ? 1 : 0, notes, new Date().toISOString());
      this.#parts.tasks.tellMain(task, `${name} ${agreed ? 'agrees with' : 'found problems in'} commit ${commit}: ${notes}`);
      if (!agreed) this.#countFailure(task, `${name} disagreed: ${notes}`);
      this.#announce(task);
    });
    return agreed ? 'Recorded that you agree.' : 'Recorded. Tell the agent who has to fix it.';
  }

  /** The owner's answers when agents are stuck. */
  keepTrying(task: string): void { this.#succeeded(task); }

  async openAnyway(task: string): Promise<void> {
    this.#checkIsWanted(task);
    const commit = await this.#parts.repositories.takeOut(this.#projectOf(task), task);
    if (!commit) throw new Error('There are no commits yet');
    this.#save(task, 'forced', commit);
    this.#succeeded(task);
    this.#run(task);
  }

  async allowAutomationFiles(task: string, commit: string): Promise<void> {
    this.#checkIsWanted(task);
    this.#parts.attention.clear('automation-files', task);
    this.#run(task, commit);
  }

  /** The owner has looked at the PR up to this commit. Newer ones may have arrived since. */
  markSeen(task: string, commit: string): void {
    if (commit !== this.pullRequest(task)?.commit && !this.checksOf(task, commit)) throw new Error('This commit was never part of the PR');
    transaction(this.#db, () => {
      this.#db.prepare('UPDATE pull_requests SET seen_commit = ? WHERE task = ?').run(commit, task);
      this.#announce(task);
    });
  }

  pullRequest(task: string): PullRequest | undefined {
    const row = this.#db.prepare(
      `SELECT task, number, url, description, commit_id AS "commit", with_failures AS openedWithFailures,
              seen_commit AS seenCommit, opened_at AS openedAt FROM pull_requests WHERE task = ?`,
    ).get(task);
    if (!row) return undefined;
    return { ...row, description: JSON.parse(row.description as string), openedWithFailures: row.openedWithFailures === 1 } as PullRequest;
  }

  /** The latest results for one commit. */
  checksOf(task: string, commit: string): CheckResult[] | undefined {
    const row = this.#db.prepare('SELECT results FROM check_runs WHERE task = ? AND commit_id = ? ORDER BY id DESC LIMIT 1').get(task, commit);
    return row && JSON.parse(row.results as string);
  }

  /** The latest review of each reviewer. */
  reviewsOf(task: string): Review[] {
    const current = this.pullRequest(task)?.commit;
    return this.#db.prepare(
      `SELECT agent, commit_id AS "commit", agreed, notes, at FROM reviews
       WHERE id IN (SELECT max(id) FROM reviews WHERE task = ? GROUP BY agent) ORDER BY agent`,
    ).all(task).map((row) => ({ ...row, agreed: row.agreed === 1, isCurrent: row.commit === current })) as Review[];
  }

  /** Call before the app closes. What is still running then continues after the next start. */
  shutDown(): void { this.#isShutDown = true; }

  /** Call once when the app starts. */
  continueAfterRestart(): void {
    for (const { task, allowed } of this.#db.prepare('SELECT task, allowed FROM deliveries WHERE running = 1').all()) {
      if (this.#isWanted(task as string)) this.#run(task as string, (allowed as string | null) ?? undefined);
      else this.#setRunning(task as string, false);
    }
  }

  isRunning(task: string): boolean { return this.#running.has(task); }

  /** Resolves when the task's current delivery is over. */
  async settled(task: string): Promise<void> { await this.#running.get(task); }

  #run(task: string, allowed?: string): void {
    if (this.#running.has(task)) throw new Error('A delivery is already running for this task');
    this.#setRunning(task, true, allowed);
    const work = this.#deliverWithRetries(task, allowed)
      .catch((error) => { if (!(error instanceof Interrupted) && this.#parts.tasks.has(task)) this.#parts.tasks.tellMain(task,
        `The work could not be delivered because of a problem outside your work (GitHub or Docker): ${error instanceof Error ? error.message : error}. It was not counted as a failed try. Tell the owner, and submit again when they say so.`); })
      .finally(() => {
        this.#running.delete(task);
        if (this.#isShutDown || !this.#parts.tasks.has(task)) return;
        this.#setRunning(task, false);
        this.#announce(task);
      });
    this.#running.set(task, work);
    this.#announce(task);
  }

  async #deliverWithRetries(task: string, allowed: string | undefined): Promise<void> {
    for (const wait of this.#parts.retryAfterMs ?? []) {
      try { return await this.#deliver(task, allowed); }
      catch (error) {
        if (error instanceof Interrupted || !this.#parts.tasks.has(task)) throw error;
        await new Promise((resolve) => { setTimeout(resolve, wait).unref(); });
      }
    }
    return this.#deliver(task, allowed);
  }

  async #deliver(task: string, allowed: string | undefined): Promise<void> {
    const { repositories, tasks, attention, github } = this.#parts;
    const project = this.#projectOf(task);
    if (!this.#isWanted(task)) return;
    const commit = await repositories.takeOut(project, task);
    if (!commit) return tasks.tellMain(task, `There are no commits on ${pullRequestBranch(task)} yet. Combine the team's work there first.`);

    const forced = this.#row(task).forced === commit;
    if (!forced && !(await this.#isGoodEnough(project, task, commit))) return;

    // Checks take a while. The owner may have cancelled or merged in the meantime.
    const existing = this.pullRequest(task);
    const state = existing ? await github.stateOf(project, existing.number) : 'open';
    if (state !== 'open') return tasks.tellMain(task, `The owner already ${state} the PR, so the new commits (${commit}) are not in it. Tell the owner what is missing. It needs a new task.`);
    if (!this.#isWanted(task)) return;
    const options: PushOptions = { commit, ...(allowed && { allowed }) };
    const pushed = await repositories.push(project, task, options);
    switch (pushed.result) {
      case 'nothing': return;
      case 'moved':
        await repositories.bringIn(project, task);
        return tasks.tellMain(task, `The PR has commits from someone else. Combine them with "git merge github/${pullRequestBranch(task)}", then deliver again.`);
      case 'needs-owner':
        attention.raise('automation-files', task, { commit: pushed.commit, files: pushed.files });
        return tasks.tellMain(task, `This changes GitHub's automation (${pushed.files.join(', ')}), so the owner has to allow it first. Wait.`);
      case 'pushed': return this.#finish(project, task, pushed.commit, forced);
    }
  }

  async #finish(project: string, task: string, commit: string, withFailures: boolean): Promise<void> {
    const { github, repositories, tasks, describeChange } = this.#parts;
    const existing = this.pullRequest(task);
    const { title, plan } = tasks.get(task);
    const described = this.#row(task).description;
    // The owner can open a PR that main never got to describe.
    const description: PullRequestDescription = described ? JSON.parse(described) : { title, summary: plan?.what ?? '', readFirst: [] };
    let opened: { number: number; url: string } | undefined;
    if (!existing) {
      if (!this.#isWanted(task)) return;
      const map = await describeChange?.(project, commit);
      opened = await github.open(project, {
        branch: pullRequestBranch(task), base: repositories.defaultBranch(project), title: description.title,
        body: bodyOf(description, commit, this.checksOf(task, commit) ?? [], withFailures, map),
      });
    }
    transaction(this.#db, () => {
      const isWanted = this.#isWanted(task);
      if (opened) {
        this.#db.prepare('INSERT INTO pull_requests (task, number, url, description, commit_id, with_failures, opened_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(task, opened.number, opened.url, JSON.stringify(description), commit, withFailures ? 1 : 0, new Date().toISOString());
        if (isWanted) tasks.moveTo(task, 'in-review');
        tasks.tellMain(task, `The PR is open${opened.url ? `: ${opened.url}` : ' in the app'}. The owner reviews and merges it. Tell the owner in one or two sentences what is ready, then wait.${this.#unclearChecks(task, commit)}`);
      } else {
        this.#db.prepare('UPDATE pull_requests SET commit_id = ?, with_failures = ? WHERE task = ?').run(commit, withFailures ? 1 : 0, task);
        tasks.tellMain(task, `The new commits are in the PR (${commit}).${this.#unclearChecks(task, commit)}`);
      }
      this.#succeeded(task);
      this.#announce(task);
    });
  }

  async #isGoodEnough(project: string, task: string, commit: string): Promise<boolean> {
    const { runChecks, tasks } = this.#parts;
    if (!this.pullRequest(task) && !this.#reviewersAgree(task, commit)) return false;
    // The same commit gives the same answer, so a pass is not repeated.
    const earlier = this.checksOf(task, commit);
    if (earlier && passes(earlier)) return true;
    const results = await runChecks(project, task, commit);
    // Closing the app can end the checks too, and then they say nothing about the work.
    if (this.#isShutDown) throw new Interrupted();
    transaction(this.#db, () => {
      this.#db.prepare('INSERT INTO check_runs (task, commit_id, results, at) VALUES (?, ?, ?, ?)')
        .run(task, commit, JSON.stringify(results), new Date().toISOString());
      this.#announce(task);
      if (passes(results)) return;
      const failed = results.filter((r) => !r.ok && !r.knownBefore);
      tasks.tellMain(task, `The checks failed on ${commit}. Have it fixed, then deliver again.\n\n${
        failed.map((r) => `$ ${r.command}\n${r.output.slice(-6_000)}`).join('\n\n')}`);
      this.#countFailure(task, `Failed: ${failed.map((r) => r.command).join(', ')}`);
    });
    return passes(results);
  }

  /** For main: checks that failed before this change too can hide new problems. */
  #unclearChecks(task: string, commit: string): string {
    const unclear = (this.checksOf(task, commit) ?? []).filter((r) => !r.ok && r.knownBefore).map((r) => r.command);
    if (unclear.length === 0) return '';
    return `\n\nOne thing to look at first: "${unclear.join('", "')}" fails, and also fails without this change. So the app can't tell whether this change made it worse. Compare the output on your branch with the default branch, and tell the owner what you find.`;
  }

  #reviewersAgree(task: string, commit: string): boolean {
    const { agents, attention, tasks } = this.#parts;
    const reviewers = agents.inTask(task).filter((agent) => agent.reviewer);
    const agreed = new Set(this.reviewsOf(task).filter((r) => r.agreed && r.commit === commit).map((r) => r.agent));
    const waiting = reviewers.filter((agent) => !agreed.has(agent.id));
    const gone = waiting.filter((agent) => agent.state === 'stopped' || agent.state === 'failed');
    if (gone.length > 0) {
      attention.raise('reviewer-missing', task, { agents: gone.map((agent) => agent.name) });
      tasks.tellMain(task, `${gone.map((agent) => agent.name).join(', ')} must agree but isn't running. The owner decides what to do. Wait.`);
      return false;
    }
    attention.clear('reviewer-missing', task);
    if (waiting.length === 0) return true;
    tasks.tellMain(task, `The PR can open once these agents have agreed to commit ${commit}: ${waiting.map((agent) => agent.name).join(', ')}. Ask them to review it, then submit again.`);
    return false;
  }

  #countFailure(task: string, reason: string): void {
    this.#db.prepare('INSERT INTO deliveries (task, tries) VALUES (?, 1) ON CONFLICT (task) DO UPDATE SET tries = tries + 1').run(task);
    const { tries } = this.#row(task);
    if (tries < this.#parts.maxTries) return;
    this.#parts.attention.raise('checks-failing', task, { tries, reason });
    this.#parts.tasks.tellMain(task, `That was failed try ${tries}, so the owner was asked what to do. Stop and wait for them.`);
  }

  #succeeded(task: string): void {
    this.#db.prepare('UPDATE deliveries SET tries = 0 WHERE task = ?').run(task);
    this.#parts.attention.clear('checks-failing', task);
  }

  /** Whether the owner still wants this work on GitHub. */
  #isWanted(task: string): boolean {
    const { state } = this.#parts.tasks.get(task);
    return this.pullRequest(task) ? state === 'in-review' : BEING_BUILT.includes(state);
  }

  #checkIsWanted(task: string): void {
    if (this.#isWanted(task)) return;
    const { state } = this.#parts.tasks.get(task);
    throw new Error(state === 'merged' || state === 'cancelled' ? `This task is ${state}` : 'The owner has to approve the plan first');
  }

  #setRunning(task: string, isRunning: boolean, allowed?: string): void {
    this.#db.prepare('INSERT INTO deliveries (task, running, allowed) VALUES (?1, ?2, ?3) ON CONFLICT (task) DO UPDATE SET running = ?2, allowed = ?3')
      .run(task, isRunning ? 1 : 0, allowed ?? null);
  }

  #checkMayRun(task: string): void {
    this.#checkIsWanted(task);
    if (this.#running.has(task)) throw new Error('A delivery is already running for this task');
    if (this.#parts.attention.open().some((a) => a.kind === 'checks-failing' && a.about === task)) {
      throw new Error('This failed too often. Wait until the owner has answered');
    }
  }

  #projectOf(task: string): string { return this.#parts.tasks.get(task).project; }

  #row(task: string): DeliveryRow {
    const row = this.#db.prepare('SELECT description, tries, forced FROM deliveries WHERE task = ?').get(task);
    return (row as DeliveryRow | undefined) ?? { description: null, tries: 0, forced: null };
  }

  #save(task: string, column: 'description' | 'forced', value: string): void {
    this.#db.prepare(`INSERT INTO deliveries (task, ${column}) VALUES (?1, ?2) ON CONFLICT (task) DO UPDATE SET ${column} = ?2`).run(task, value);
  }

  #announce(task: string): void { this.#parts.events.publish('pull-request', { task }); }
}

function bodyOf(description: PullRequestDescription, commit: string, checks: CheckResult[], withFailures: boolean, map: string | undefined): string {
  return [
    withFailures && '> **Opened with failures.** The owner chose to open this before every check and review had passed.',
    description.summary,
    map,
    description.readFirst.length > 0 && `**Read these first**\n${description.readFirst.map((f, i) => `${i + 1}. \`${f.file}\`: ${f.reason}`).join('\n')}`,
    checks.length > 0 && `**Checks on ${commit.slice(0, 7)}**\n${checks.map((c) => `- ${c.ok ? 'Passed' : c.knownBefore ? 'Failed, also without this change' : 'Failed'}: \`${c.command}\``).join('\n')}`,
  ].filter(Boolean).join('\n\n');
}
