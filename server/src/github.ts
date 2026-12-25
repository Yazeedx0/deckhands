import { spawn } from 'node:child_process';
import type { OpenPullRequest } from './delivery.ts';

export type GitHubCheck = { name: string; state: 'running' | 'passed' | 'failed'; url: string };
export type GitHubComment = { id: string; author: string; text: string; file?: string; line?: number };
export type PullRequestOnGitHub = { state: 'open' | 'closed' | 'merged'; commit: string; /** With the default branch. */ conflicts: boolean; checks: GitHubCheck[]; comments: GitHubComment[] };

/** "owner/name" for a Git remote on GitHub. */
export function repositoryFrom(remote: string): string {
  const match = /^(?:git@github\.com:|https:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(remote.trim());
  if (!match) throw new Error('The project needs a remote on GitHub');
  return match[1]!;
}

/** Opens and reads PRs with the owner's `gh` login. The owner merges on GitHub, so nothing here can. */
export class GitHub {
  readonly #command: string;
  constructor(command = 'gh') { this.#command = command; }

  async open(repository: string, { branch, base, title, body }: OpenPullRequest): Promise<{ number: number; url: string }> {
    try {
      const said = await this.#run(['pr', 'create', '--repo', repository, '--head', branch, '--base', base, `--title=${title}`, '--body-file', '-'], body);
      const url = said.trim().split('\n').at(-1)!;
      const number = Number(/\/pull\/(\d+)$/.exec(url)?.[1]);
      if (!number) throw new Error(`GitHub gave an unexpected answer: ${said.trim()}`);
      return { number, url };
    } catch (error) {
      // An earlier attempt got this far before something else went wrong.
      if (!/already exists/.test(String(error))) throw error;
      return JSON.parse(await this.#run(['pr', 'view', branch, '--repo', repository, '--json', 'number,url']));
    }
  }

  /** Asked right before pushing, because the owner may have merged a moment ago. */
  async stateOf(repository: string, number: number): Promise<PullRequestOnGitHub['state']> {
    const { state } = JSON.parse(await this.#run(['pr', 'view', String(number), '--repo', repository, '--json', 'state'])) as { state: string };
    return state.toLowerCase() as PullRequestOnGitHub['state'];
  }

  async read(repository: string, number: number): Promise<PullRequestOnGitHub> {
    const list = async (path: string) => (JSON.parse(await this.#run(['api', '--paginate', '--slurp', `repos/${repository}/${path}`])) as unknown[]).flat() as RawComment[];
    // First on its own: if GitHub can't be reached, the other calls would only fail too.
    const view: RawView = JSON.parse(await this.#run(['pr', 'view', String(number), '--repo', repository, '--json', 'state,headRefOid,mergeable,statusCheckRollup']));
    const [lines, general, reviews] = await Promise.all([
      list(`pulls/${number}/comments`), list(`issues/${number}/comments`), list(`pulls/${number}/reviews`),
    ]);
    const comment = (kind: string) => (raw: RawComment): GitHubComment => ({
      id: `${kind}-${raw.id}`, author: raw.user?.login ?? 'unknown', text: raw.body,
      ...(raw.path && { file: raw.path }), ...(raw.line && { line: raw.line }),
    });
    return {
      state: view.state.toLowerCase() as PullRequestOnGitHub['state'],
      commit: view.headRefOid, conflicts: view.mergeable === 'CONFLICTING',
      checks: (view.statusCheckRollup ?? []).map(toCheck),
      // Approving without a comment gives a review with no text.
      comments: [...lines.map(comment('line')), ...general.map(comment('comment')), ...reviews.map(comment('review'))].filter((c) => c.text),
    };
  }

  /** How many other people must approve a PR before the owner can merge it, as far as this login can see. */
  async approvalsNeeded(repository: string, branch: string): Promise<number> {
    const list = async (path: string) => (JSON.parse(await this.#run(['api', '--paginate', '--slurp', `repos/${repository}/${path}`])) as unknown[]).flat() as
      { type?: string; parameters?: { required_approving_review_count?: number }; required_approving_review_count?: number }[];
    const [rules, protection] = await Promise.all([
      list(`rules/branches/${branch}`).catch(() => []),
      // Answers "not found" for a branch without protection.
      list(`branches/${branch}/protection/required_pull_request_reviews`).catch(() => []),
    ]);
    const counts = [...rules.map((r) => (r.type === 'pull_request' ? r.parameters?.required_approving_review_count : 0)), ...protection.map((p) => p.required_approving_review_count)];
    return Math.max(0, ...counts.map((count) => count ?? 0));
  }

  /** The owner's name on GitHub. */
  async whoAmI(): Promise<string> { return (await this.#run(['api', 'user', '--jq', '.login'])).trim(); }

  #run(args: string[], input = ''): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.#command, args, { timeout: 60_000, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } });
      let said = ''; let problem = '';
      child.stdout.on('data', (chunk) => { said += chunk; });
      child.stderr.on('data', (chunk) => { problem += chunk; });
      child.on('error', (error) => reject(new Error(`The GitHub command line tool can't be used: ${error.message}`)));
      child.on('close', (code) => (code === 0 ? resolve(said) : reject(new Error(`GitHub: ${problem.trim() || `ended with code ${code}`}`))));
      child.stdin.on('error', () => { /* Reported by its exit code. */ });
      child.stdin.end(input);
    });
  }
}

type RawComment = { id: number; user: { login: string } | null; body: string; path?: string; line?: number | null };
type RawCheck =
  | { __typename: 'CheckRun'; name: string; status: string; conclusion: string; detailsUrl: string }
  | { __typename: 'StatusContext'; context: string; state: string; targetUrl: string };
type RawView = { state: string; headRefOid: string; mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'; statusCheckRollup: RawCheck[] | null };

function toCheck(raw: RawCheck): GitHubCheck {
  if (raw.__typename === 'StatusContext') {
    return { name: raw.context, url: raw.targetUrl, state: raw.state === 'SUCCESS' ? 'passed' : /PENDING|EXPECTED/.test(raw.state) ? 'running' : 'failed' };
  }
  const state = raw.status !== 'COMPLETED' ? 'running' : /^(SUCCESS|NEUTRAL|SKIPPED)$/.test(raw.conclusion) ? 'passed' : 'failed';
  return { name: raw.name, url: raw.detailsUrl, state };
}
