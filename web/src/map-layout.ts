import type { Change, ChangedFile } from '../../server/src/change-map.ts';

export type Box = { path: string; x: number; y: number; width: number; height: number; /** Missing for a file that didn't change. */ file?: ChangedFile };
export type MapLine = { from: string; to: string; path: string };
export type MapLayout = { boxes: Box[]; lines: MapLine[]; width: number; height: number };

const WIDEST = 184;
const NARROWEST = 124;
const BETWEEN_COLUMNS = 46;
const BETWEEN_ROWS = 14;
const EDGE = 8;
const LOOSE_COLUMNS = 4;
/** Room for a line that passes through a column. */
const LANE = 6;

const heightOf = (file: ChangedFile | undefined) => (file ? Math.round(44 + Math.min(36, Math.sqrt(file.added + file.removed) * 1.6)) : 34);

type Step = { from: string; to: string };
type Point = [x: number, y: number];

/** Places files so that each is to the left of what it uses. available: the width to fit into, if possible. */
export function layOut({ files, links, surroundings }: Change, available = Infinity): MapLayout {
  const changed = new Map(files.map((file) => [file.path, file]));
  const paths = [...changed.keys(), ...surroundings];
  const known = new Set(paths);
  const used = links.filter(({ from, to }) => from !== to && known.has(from) && known.has(to));
  const linked = new Set(used.flatMap(({ from, to }) => [from, to]));

  const { columns, routes } = arrange(paths.filter((path) => linked.has(path)), used);
  const count = Math.max(1, columns.length);
  const width = Math.max(NARROWEST, Math.min(WIDEST, Math.floor((available - 2 * EDGE - (count - 1) * BETWEEN_COLUMNS) / count)));
  const size = (id: string) => (known.has(id) ? heightOf(changed.get(id)) : LANE);
  const heights = columns.map((column) => column.reduce((sum, id) => sum + size(id) + BETWEEN_ROWS, -BETWEEN_ROWS));
  const graphHeight = Math.max(0, ...heights);

  /** Every place in the graph, including the lanes for lines that pass by. */
  const spots = new Map<string, { x: number; y: number; height: number }>();
  columns.forEach((column, i) => {
    let y = EDGE + (graphHeight - heights[i]!) / 2;
    for (const id of column) {
      spots.set(id, { x: EDGE + i * (width + BETWEEN_COLUMNS), y, height: size(id) });
      y += size(id) + BETWEEN_ROWS;
    }
  });
  const box = (path: string, x: number, y: number): Box => {
    const file = changed.get(path);
    return { path, x, y, width, height: heightOf(file), ...(file && { file }) };
  };
  const boxes = [...spots].filter(([id]) => known.has(id)).map(([path, { x, y }]) => box(path, x, y));

  // Files with no connection sit in rows below the graph.
  const loose = paths.filter((path) => !linked.has(path));
  const perRow = Math.max(1, Math.min(LOOSE_COLUMNS, Math.floor((available - 2 * EDGE + BETWEEN_ROWS) / (width + BETWEEN_ROWS))));
  let y = EDGE + (graphHeight > 0 ? graphHeight + 2 * BETWEEN_ROWS : 0);
  for (let i = 0; i < loose.length; i += perRow) {
    const row = loose.slice(i, i + perRow).map((path, column) => box(path, EDGE + column * (width + BETWEEN_ROWS), y));
    boxes.push(...row);
    y += Math.max(...row.map((b) => b.height)) + BETWEEN_ROWS;
  }

  return {
    boxes, lines: used.map((link, i) => ({ ...link, path: draw(routes[i]!, spots, width, spots.get(link.from)!.x < spots.get(link.to)!.x) })),
    width: Math.max(0, ...boxes.map((b) => b.x + b.width)) + EDGE,
    height: Math.max(0, ...boxes.map((b) => b.y + b.height)) + EDGE,
  };
}

/**
 * Columns of files, and for each link the places it goes through, from left to right.
 * A link over several columns gets its own lane in between, so it never looks connected to a file it only passes.
 */
function arrange(paths: string[], links: Step[]): { columns: string[][]; routes: string[][] } {
  const uses = Map.groupBy(links, (link) => link.from);
  const usedBy = Map.groupBy(links, (link) => link.to);
  const open = new Set<string>();
  const done = new Set<string>();
  const order: string[] = [];
  const forward: Step[] = [];
  const visit = (path: string) => {
    if (open.has(path) || done.has(path)) return;
    open.add(path);
    for (const link of uses.get(path) ?? []) {
      if (open.has(link.to)) continue; // This one closes a circle, so it will point back to the left.
      forward.push(link);
      visit(link.to);
    }
    open.delete(path);
    done.add(path);
    order.unshift(path);
  };
  // Starting from files nobody uses keeps the flow from left to right.
  for (const path of paths.toSorted((a, b) => (usedBy.get(a)?.length ?? 0) - (usedBy.get(b)?.length ?? 0))) visit(path);

  const depth = new Map<string, number>();
  for (const path of order) depth.set(path, Math.max(0, ...forward.filter((l) => l.to === path).map((l) => (depth.get(l.from) ?? 0) + 1)));
  const columns: string[][] = [];
  const add = (id: string, column: number) => { const list = (columns[column] ??= []); if (!list.includes(id)) list.push(id); };
  for (const path of order) add(path, depth.get(path)!);

  const routes = links.map(({ from, to }) => {
    const isForward = depth.get(from)! < depth.get(to)!;
    const [left, right] = isForward ? [from, to] : [to, from];
    const route = [left];
    for (let column = depth.get(left)! + 1; column < depth.get(right)!; column++) {
      // Lines to the same file share a lane, because they end in the same place.
      const lane = isForward ? `\0${column} ${to}` : `\0${column} ${from} ${to}`;
      add(lane, column);
      route.push(lane);
    }
    return [...route, right];
  });

  // Moving each file next to its neighbors removes most crossings.
  const near = new Map<string, string[]>();
  for (const route of routes) for (let i = 1; i < route.length; i++) {
    const [a, b] = [route[i - 1]!, route[i]!];
    near.set(a, [...(near.get(a) ?? []), b]); near.set(b, [...(near.get(b) ?? []), a]);
  }
  for (let round = 0; round < 4; round++) {
    const place = new Map(columns.flatMap((column) => column.map((id, i) => [id, (i + 0.5) / column.length] as const)));
    for (const column of columns) {
      const wish = new Map(column.map((id) => {
        const neighbors = near.get(id) ?? [];
        return [id, neighbors.length ? neighbors.reduce((sum, n) => sum + place.get(n)!, 0) / neighbors.length : place.get(id)!];
      }));
      column.sort((a, b) => wish.get(a)! - wish.get(b)!);
      column.forEach((id, i) => place.set(id, (i + 0.5) / column.length));
    }
  }
  return { columns, routes };
}

/** Straight through each lane, and curved only between columns. */
function draw(route: string[], spots: Map<string, { x: number; y: number; height: number }>, width: number, toTheRight: boolean): string {
  const points: Point[] = route.flatMap((id, i): Point[] => {
    const { x, y, height } = spots.get(id)!;
    const middle = y + height / 2;
    return [...(i > 0 ? [[x, middle] as Point] : []), ...(i < route.length - 1 ? [[x + width, middle] as Point] : [])];
  });
  if (!toTheRight) points.reverse();
  return points.map(([x, y], i) => {
    if (i === 0) return `M${x} ${y}`;
    const [beforeX, beforeY] = points[i - 1]!;
    if (i % 2 === 0) return `L${x} ${y}`;
    const middle = (beforeX + x) / 2;
    return `C${middle} ${beforeY} ${middle} ${y} ${x} ${y}`;
  }).join(' ');
}
