/**
 * Ports and a database name of its own for each agent, so copies of the project
 * that run side by side in one container don't collide. Slot 0 is for the checks.
 */
export function environmentFor(slot: number, name: string): Record<string, string> {
  const first = 20_000 + (slot % 2_000) * 20;
  return { PORT: String(first), PORT_RANGE: `${first}-${first + 19}`, DATABASE_NAME: `agents_${name.replace(/[^a-z0-9]+/g, '_')}` };
}
