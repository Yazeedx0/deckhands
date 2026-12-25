export type Place = { x: number; y: number; width: number; height: number };
export type Wire = {
  width: number; height: number; middle: number;
  places: Map<string, Place>;
  /** The way a message takes. */
  between: (from: string, to: string) => string | undefined;
};

const WIDTH = 304;
const MIDDLE = WIDTH / 2;
/** Main leads, so it has more room. */
const MAIN = { width: 172, height: 56 };
const NODE = { width: 124, height: 62 };
const STEP = 74;
const TOP = 130;

/** The team as devices on one cable: you, then main, then the agents on both sides. */
export function wireUp(agents: string[]): Wire {
  const places = new Map<string, Place>([
    ['owner', { x: MIDDLE - 30, y: 2, width: 60, height: 28 }],
    ['main', { x: MIDDLE - MAIN.width / 2, y: 46, ...MAIN }],
    ...agents.map((id, i): [string, Place] => [id, { x: i % 2 === 0 ? 2 : WIDTH - 2 - NODE.width, y: TOP + Math.floor(i / 2) * STEP, ...NODE }]),
  ]);
  const center = (place: Place) => place.y + place.height / 2;
  /** Where a device touches the cable, and the point on the cable beside it. */
  const plug = (id: string) => {
    const place = places.get(id);
    if (!place) return undefined;
    const y = center(place);
    if (id === 'owner' || id === 'main') return [`${MIDDLE} ${y}`];
    return [`${place.x < MIDDLE ? place.x + place.width : place.x} ${y}`, `${MIDDLE} ${y}`];
  };
  const rows = Math.ceil(agents.length / 2);
  return {
    width: WIDTH, middle: MIDDLE, places, height: rows === 0 ? 104 : TOP + (rows - 1) * STEP + NODE.height + 2,
    between: (from, to) => {
      const [start, end] = [plug(from), plug(to)];
      return start && end && `M${[...start, ...end.toReversed()].join(' L')}`;
    },
  };
}
