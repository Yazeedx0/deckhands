export type Line = { kind: 'same' | 'added' | 'removed'; old: number | null; new: number | null; text: string };
export type Hunk = { context: string; lines: Line[] };
export type Patch = { hunks: Hunk[]; isBinary: boolean };

/** Reads Git's patch for one file. */
export function parsePatch(patch: string): Patch {
  const hunks: Hunk[] = [];
  let [oldLeft, newLeft, oldAt, newAt] = [0, 0, 0, 0];
  for (const line of patch.split('\n')) {
    // Inside a hunk the counts decide, because content can look like a header.
    if (oldLeft <= 0 && newLeft <= 0) {
      const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(line);
      if (!header) continue;
      oldAt = Number(header[1]); oldLeft = Number(header[2] ?? 1);
      newAt = Number(header[3]); newLeft = Number(header[4] ?? 1);
      hunks.push({ context: header[5]!, lines: [] });
      continue;
    }
    const { lines } = hunks.at(-1)!;
    const text = line.slice(1);
    if (line[0] === '\\') continue;
    if (line[0] === '+') { lines.push({ kind: 'added', old: null, new: newAt++, text }); newLeft--; }
    else if (line[0] === '-') { lines.push({ kind: 'removed', old: oldAt++, new: null, text }); oldLeft--; }
    else { lines.push({ kind: 'same', old: oldAt++, new: newAt++, text }); oldLeft--; newLeft--; }
  }
  return { hunks, isBinary: hunks.length === 0 && /^(Binary files |GIT binary patch)/m.test(patch) };
}
