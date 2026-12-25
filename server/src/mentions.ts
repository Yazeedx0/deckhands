export const MAIN_AGENT = 'main';

/** Who an owner's message is for. With no mention, it is for the main agent. */
export function recipientsOf(text: string, team: string[]): { to: string[]; unknown: string[] } {
  const withoutCode = text.replace(/```[\s\S]*?```|`[^`\n]*`/g, ' ');
  // Email addresses, paths, and package names such as @types/node don't count.
  const names = [...withoutCode.matchAll(/(?<![\w.@/-])@([a-z][\w-]*)(?![\w-]|\/\w)/gi)].map((match) => match[1]!.toLowerCase());
  const mentioned = [...new Set(names)];
  if (mentioned.length === 0) return { to: [MAIN_AGENT], unknown: [] };
  return {
    to: mentioned.filter((name) => team.includes(name)),
    unknown: mentioned.filter((name) => !team.includes(name)),
  };
}
