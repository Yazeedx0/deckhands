import { expect, test } from 'vitest';
import type { Change, ChangedFile } from '../../server/src/change-map.ts';
import { layOut } from '../src/map-layout.ts';

const file = (path: string, added = 10): ChangedFile => ({ path, status: 'changed', added, removed: 0, group: 'code', risks: [] });
const change = (files: ChangedFile[], links: [string, string][] = [], surroundings: string[] = []): Change =>
  ({ files, surroundings, links: links.map(([from, to]) => ({ from, to })) });
const at = (map: ReturnType<typeof layOut>, path: string) => map.boxes.find((b) => b.path === path)!;

test('a file is drawn to the left of what it uses', () => {
  const map = layOut(change([file('page'), file('button'), file('export')], [['page', 'button'], ['button', 'export'], ['page', 'export']]));
  expect(at(map, 'page').x).toBeLessThan(at(map, 'button').x);
  expect(at(map, 'button').x).toBeLessThan(at(map, 'export').x);
});
test('files that use each other still get a place', () => {
  const map = layOut(change([file('a'), file('b')], [['a', 'b'], ['b', 'a']]));
  expect(map.boxes).toHaveLength(2);
  expect(map.lines).toHaveLength(2);
  for (const n of [map.width, map.height, ...map.boxes.flatMap((b) => [b.x, b.y])]) expect(Number.isFinite(n)).toBe(true);
});
test('boxes never overlap, and all fit in the drawing', () => {
  const names = Array.from({ length: 40 }, (_, i) => `f${i}`);
  const map = layOut(change(names.map((n, i) => file(n, i * 50)), names.slice(1).map((n, i) => [`f${Math.floor(i / 3)}`, n])));
  for (const a of map.boxes) {
    expect(a.x >= 0 && a.y >= 0 && a.x + a.width <= map.width && a.y + a.height <= map.height).toBe(true);
    for (const b of map.boxes) if (a !== b) expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y).toBe(true);
  }
});
test('the more a file changed, the taller its box, within limits', () => {
  const map = layOut(change([file('small', 1), file('big', 400), file('huge', 90_000)]));
  expect(at(map, 'small').height).toBeLessThan(at(map, 'big').height);
  expect(at(map, 'huge').height).toBeLessThanOrEqual(80);
});
test('files with no connection are kept apart from the graph, and nothing is left out', () => {
  const map = layOut(change([file('a'), file('b'), file('alone')], [['a', 'b']], ['old']));
  expect(map.boxes.map((b) => b.path).toSorted()).toEqual(['a', 'alone', 'b', 'old']);
  expect(at(map, 'alone').y).toBeGreaterThan(Math.max(at(map, 'a').y, at(map, 'b').y));
  expect(at(map, 'old').file).toBeUndefined();
});

/** Points along a drawn line. */
function along(path: string): { x: number; y: number }[] {
  const points: { x: number; y: number }[] = [];
  let at = { x: 0, y: 0 };
  for (const [, command, numbers] of path.matchAll(/([MLC])([^MLC]*)/g)) {
    const n = numbers!.trim().split(/[\s,]+/).map(Number);
    if (command === 'C') {
      for (let step = 0; step <= 20; step++) {
        const t = step / 20;
        const mix = (a: number, b: number, c: number, d: number) => (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t ** 2 * c + t ** 3 * d;
        points.push({ x: mix(at.x, n[0]!, n[2]!, n[4]!), y: mix(at.y, n[1]!, n[3]!, n[5]!) });
      }
    } else if (command === 'L') for (let step = 0; step <= 20; step++) points.push({ x: at.x + (n[0]! - at.x) * (step / 20), y: at.y + (n[1]! - at.y) * (step / 20) });
    at = { x: n.at(-2)!, y: n.at(-1)! };
  }
  return points;
}

test('a line never passes behind a file it has nothing to do with', () => {
  const names = ['page', 'button', 'export', 'query', 'routes', 'test', 'x', 'y'];
  const links: [string, string][] = [['page', 'button'], ['page', 'query'], ['button', 'export'], ['export', 'query'], ['routes', 'export'], ['test', 'export'], ['test', 'query'], ['x', 'y'], ['query', 'page'], ['y', 'query']];
  const map = layOut(change(names.map((n) => file(n)), links));
  for (const line of map.lines) {
    const others = map.boxes.filter((b) => b.path !== line.from && b.path !== line.to);
    const hit = others.find((b) => along(line.path).some((p) => p.x > b.x + 1 && p.x < b.x + b.width - 1 && p.y > b.y + 1 && p.y < b.y + b.height - 1));
    expect([line.from, line.to, hit?.path]).toEqual([line.from, line.to, undefined]);
  }
});
test('a line starts at the file that uses, and ends at the one it uses', () => {
  const map = layOut(change([file('a'), file('b'), file('c')], [['a', 'b'], ['b', 'c'], ['a', 'c'], ['c', 'a']]));
  const touches = (b: { x: number; y: number; width: number; height: number }, p: { x: number; y: number }) => (p.x === b.x || p.x === b.x + b.width) && p.y > b.y && p.y < b.y + b.height;
  for (const line of map.lines) {
    const points = along(line.path);
    expect([touches(at(map, line.from), points[0]!), touches(at(map, line.to), points.at(-1)!)]).toEqual([true, true]);
  }
});
test('the map gets narrower to fit, as long as names stay readable', () => {
  const chain = change(['a', 'b', 'c', 'd'].map((n) => file(n)), [['a', 'b'], ['b', 'c'], ['c', 'd']]);
  expect(layOut(chain, 690).width).toBeLessThanOrEqual(690);
  expect(Math.min(...layOut(chain, 200).boxes.map((b) => b.width))).toBeGreaterThanOrEqual(120);
});
