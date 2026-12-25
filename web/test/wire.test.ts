import { expect, test } from 'vitest';
import { wireUp } from '../src/wire.ts';

test('every agent hangs on the same wire, alternating sides', () => {
  const wire = wireUp(['a', 'b', 'c']);
  expect(wire.places.get('a')!.x).toBeLessThan(wire.places.get('b')!.x);
  expect(wire.places.get('a')!.y).toBe(wire.places.get('b')!.y);
  expect(wire.places.get('c')!.y).toBeGreaterThan(wire.places.get('a')!.y);
});
test('a message travels along the wire, from its sender to its receiver', () => {
  const wire = wireUp(['a', 'b', 'c']);
  const path = wire.between('a', 'c')!;
  const [a, c] = [wire.places.get('a')!, wire.places.get('c')!];
  expect(path.startsWith(`M${a.x + a.width} ${a.y + a.height / 2}`)).toBe(true);
  expect(path.endsWith(`L${c.x + c.width} ${c.y + c.height / 2}`)).toBe(true);
});
test('you and main sit on the wire itself', () => {
  const wire = wireUp(['a']);
  expect(wire.between('owner', 'main')).toMatch(/^M\S+ \S+ L\S+ \S+$/);
  expect(wire.between('main', 'a')).toBeDefined();
});
test('an agent that isn’t on the map has no path', () => { expect(wireUp(['a']).between('a', 'gone')).toBeUndefined(); });
