import { expect, test } from 'vitest';
import { parsePatch } from '../src/patch.ts';

const patch = `diff --git a/export.ts b/export.ts
index 111..222 100644
--- a/export.ts
+++ b/export.ts
@@ -1,3 +1,4 @@ export function run() {
 one
-two
+TWO
+-- not a header
 three
@@ -10 +11,0 @@
-gone
\\ No newline at end of file
`;

test('a patch becomes lines with their old and new numbers', () => {
  const { hunks } = parsePatch(patch);
  expect(hunks.map((h) => h.context)).toEqual(['export function run() {', '']);
  expect(hunks[0]!.lines).toEqual([
    { kind: 'same', old: 1, new: 1, text: 'one' },
    { kind: 'removed', old: 2, new: null, text: 'two' },
    { kind: 'added', old: null, new: 2, text: 'TWO' },
    { kind: 'added', old: null, new: 3, text: '-- not a header' },
    { kind: 'same', old: 3, new: 4, text: 'three' },
  ]);
  expect(hunks[1]!.lines).toEqual([{ kind: 'removed', old: 10, new: null, text: 'gone' }]);
});
test('lines that look like file headers are still content', () => {
  const { hunks } = parsePatch('--- a/x.sql\n+++ b/x.sql\n@@ -1,2 +1,1 @@\n--- old comment\n keep\n');
  expect(hunks[0]!.lines.map((l) => l.text)).toEqual(['-- old comment', 'keep']);
});
test('a file without text, such as an image, says so', () => {
  expect(parsePatch('diff --git a/a.png b/a.png\nBinary files a/a.png and b/a.png differ\n')).toEqual({ hunks: [], isBinary: true });
});
test('no change gives nothing', () => { expect(parsePatch('')).toEqual({ hunks: [], isBinary: false }); });
