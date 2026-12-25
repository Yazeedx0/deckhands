import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';

const settings = z.strictObject({
  port: z.number().int().min(1024).max(65535).default(4747),
  /** How many agents may work at the same time. Each needs about 1 GB. */
  maxOpenAgents: z.number().int().min(1).max(20).default(5),
  /** Memory for one project's container. */
  containerMemory: z.string().regex(/^\d+[mg]$/).default('6g'),
  /** Messages two agents may exchange without a commit before you are asked. */
  circleLimit: z.number().int().min(2).default(10),
  /** Failed tries before you are asked. */
  maxTries: z.number().int().min(1).default(3),
  /** Minutes an agent may wait for another before you are asked. */
  blockedMinutes: z.number().min(0).default(10),
  /** Use the login that Claude Code keeps for this folder, such as ~/.claude-work. Without it, a saved token is needed. */
  claudeFolder: z.string().transform((path) => (path.startsWith('~/') ? join(homedir(), path.slice(2)) : path))
    .refine(isAbsolute, 'write the whole path, or start with ~/').transform((path) => resolve(path)).optional(),
});
export type Settings = z.infer<typeof settings>;

/** Reads settings.json. Everything in it is optional, and so is the file. */
export function readSettings(path: string): Settings {
  let text = '{}';
  try { text = readFileSync(path, 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const result = settings.safeParse(JSON.parse(text));
  if (!result.success) throw new Error(`${path} has a mistake: ${result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  return result.data;
}
