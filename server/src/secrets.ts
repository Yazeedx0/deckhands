import { spawnSync } from 'node:child_process';
import type { ClaudeLogin } from './claude-login.ts';

export interface SecretStore {
  get(name: string): string | undefined;
  set(name: string, value: string): void;
  /** From the folder in the settings, or else saved by the owner after running `claude setup-token`. */
  claudeToken(): string | undefined;
  /** Call before an agent starts. A login from a folder only lasts some hours. */
  renewClaudeLogin(): Promise<void>;
}

export function withoutSecrets(text: string, secrets: readonly string[]): string {
  return secrets.reduce((result, secret) => result.replaceAll(secret, '[secret]'), text);
}

const ENCODED = 'b64:';

/** Keeps secrets in the Mac's Keychain. */
export class Keychain implements SecretStore {
  readonly #command: string;
  readonly #login: ClaudeLogin | undefined;
  constructor(command = 'security', login?: ClaudeLogin) { this.#command = command; this.#login = login; }

  get(name: string): string | undefined {
    const saved = this.#read(service(name), 'agents-platform');
    return saved?.startsWith(ENCODED) ? Buffer.from(saved.slice(ENCODED.length), 'base64').toString('utf8') : saved;
  }

  set(name: string, value: string): void {
    // Encoded, because the Keychain tool changes text that has line breaks or accents.
    const hex = Buffer.from(ENCODED + Buffer.from(value, 'utf8').toString('base64')).toString('hex');
    // Sent as input, because command lines can be read by other programs.
    const { status, stderr } = spawnSync(this.#command, ['-i'], {
      input: `add-generic-password -U -s "${service(name)}" -a "agents-platform" -X ${hex}\n`, encoding: 'utf8',
    });
    if (status !== 0) throw new Error(`The Keychain could not save it: ${stderr}`);
  }

  claudeToken(): string | undefined { return this.#login?.token() ?? this.#read('agents-platform-claude', 'claude'); }

  async renewClaudeLogin(): Promise<void> { await this.#login?.renewIfNeeded(); }

  #read(serviceName: string, account: string): string | undefined {
    const { status, stdout } = spawnSync(this.#command, ['find-generic-password', '-s', serviceName, '-a', account, '-w'], { encoding: 'utf8' });
    return status === 0 ? stdout.trim() || undefined : undefined;
  }
}

function service(name: string): string {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`"${name}" is not a valid secret name`);
  return `agents-platform-${name}`;
}
