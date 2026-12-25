import type { Agent } from '../../server/src/agents.ts';

/** Every picture in a character's sheet, from left to right. web/art/render.ts draws them in this order. */
export const POSES = ['rest', 'blink', 'think', 'focus', 'talk', 'sleep', 'happy', 'worried', 'ask', 'stuck'] as const;
export type Pose = (typeof POSES)[number];

/** The drawing counts on this order, so new ones go to the end. */
export const ROLES = ['orchestrator', 'backend', 'frontend', 'qa', 'product', 'devops', 'helper', 'writer', 'security', 'data', 'sprout', 'cloud', 'berry'] as const;
export type Role = (typeof ROLES)[number];

/** For agents whose work fits no role below. Each of them in a team gets another one. */
const FREE = ['helper', 'sprout', 'cloud', 'berry'] as const satisfies Role[];

/** Words in an agent's name or job that mean a role. The first that fits wins, so narrow ones come before broad ones. */
const WORDS: [Role, RegExp][] = [
  ['qa', /\b(qa|quality|test(s|er|ers|ing)?|review(s|er|ers|ing)?|verif(y|ies|ier)|audit(s|or)?)\b/i],
  ['security', /\b(security|auth|privacy|secrets?|permissions?|encryption)\b/i],
  ['devops', /\b(dev-?ops|ops|infra(structure)?|deploy(s|er|ment|ments)?|ci|cd|docker|release(s|r)?|pipelines?|platform|sre|monitoring)\b/i],
  ['writer', /\b(docs?|documentation|writer|copywriter|readme|changelog|guides?|translat(or|ion|ions|es))\b/i],
  ['product', /\b(pm|product|manager|planner|roadmap|requirements?|specs?|research(er|es)?)\b/i],
  ['data', /\b(data|analyst|analytics|statistics|ml|machine-learning|etl)\b/i],
  ['frontend', /\b(front-?end|ui|ux|web|client|css|styles?|design(s|er)?|pages?|buttons?|screens?|components?)\b/i],
  ['backend', /\b(back-?end|api|server|db|database|sql|queries|query|migrations?|schema|storage|worker)\b/i],
];

type Known = { name: string; job?: string; task?: Agent['task'] };

/** The role an agent has. Its name says more than its job. Undefined if it fits none. */
export function roleOf({ name, job = '', task }: Known): Role | undefined {
  if (task === null || name === 'main') return 'orchestrator';
  // A second one is often called qa2 or qa_2.
  for (const text of [name.replace(/\d+$/, '').replaceAll('_', '-'), job]) {
    const found = WORDS.find(([, words]) => words.test(text));
    if (found) return found[0];
  }
  return undefined;
}

/** Who an agent looks like. tint: 0 for the first one with this character in its team, then 1, 2, and so on. */
export type Persona = { role: Role; tint: number };

/**
 * Gives every agent a persona, so that no two in a team look the same. It only depends on who came
 * before, so an agent keeps its persona when others join.
 */
export function castOf(agents: Known[]): Persona[] {
  const teams = new Map<unknown, Map<Role, number>>();
  return agents.map((agent) => {
    const used = teams.get(agent.task) ?? new Map<Role, number>();
    teams.set(agent.task, used);
    const times = (role: Role) => used.get(role) ?? 0;
    const role = roleOf(agent) ?? FREE.reduce((least, next) => (times(next) < times(least) ? next : least));
    const tint = times(role);
    used.set(role, tint + 1);
    return { role, tint };
  });
}
