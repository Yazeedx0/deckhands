import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';

/** Try to renew this long before the end. If Claude Code thinks it is too early, the next start tries again. */
const ALMOST_OVER_MS = 4 * 60_000;

/**
 * The login that Claude Code on this Mac keeps for one of its folders. Only the short-lived
 * part is ever used. The part that can renew it never leaves the Keychain, and Claude Code
 * does the renewing, because it would be signed out if someone else did.
 */
export class ClaudeLogin {
  readonly #folder: string;
  readonly #security: string;
  readonly #claude: string;
  #renewing: Promise<void> | undefined;

  constructor({ folder, security = 'security', claude = 'claude' }: { folder: string; security?: string; claude?: string }) {
    this.#folder = folder;
    this.#security = security;
    this.#claude = claude;
  }

  token(): string | undefined { return this.#read()?.token; }

  /** Several agents that start together share one renewal. */
  renewIfNeeded(): Promise<void> {
    this.#renewing ??= this.#renew().finally(() => { this.#renewing = undefined; });
    return this.#renewing;
  }

  async #renew(): Promise<void> {
    const endsWithin = (ms: number) => { const login = this.#read(); return login !== undefined && login.endsAt - Date.now() < ms; };
    if (!endsWithin(ALMOST_OVER_MS)) return;
    await this.#useOnce();
    if (endsWithin(0)) throw new Error(`The Claude login in ${this.#folder} has ended and could not be renewed. Open Claude Code with that folder once, sign in if it asks, and then resume the agents`);
  }

  /** The smallest possible question, only so that Claude Code renews its login. */
  #useOnce(): Promise<void> {
    // Another login in the environment would be used instead of this one.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(ANTHROPIC|CLAUDE)/i.test(name)));
    return new Promise((resolve) => {
      const child = spawn(this.#claude, ['-p', 'Reply with OK', '--model', 'haiku', '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence'],
        { cwd: tmpdir(), env: { ...env, CLAUDE_CONFIG_DIR: this.#folder }, stdio: 'ignore', timeout: 60_000 });
      child.on('error', () => resolve());
      child.on('close', () => resolve());
    });
  }

  #read(): { token: string; endsAt: number } | undefined {
    const service = `Claude Code-credentials-${createHash('sha256').update(this.#folder).digest('hex').slice(0, 8)}`;
    const { status, stdout } = spawnSync(this.#security, ['find-generic-password', '-s', service, '-w'], { encoding: 'utf8' });
    if (status !== 0) return undefined;
    try {
      const { accessToken, expiresAt } = JSON.parse(stdout).claudeAiOauth;
      return typeof accessToken === 'string' && typeof expiresAt === 'number' ? { token: accessToken, endsAt: expiresAt } : undefined;
    } catch { return undefined; }
  }
}
