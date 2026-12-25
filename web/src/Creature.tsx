import { useState, type CSSProperties } from 'react';
import type { Agent } from '../../server/src/agents.ts';
import { castOf, POSES, type Persona, type Pose, type Role } from './characters.ts';
import { nameOf, shownState } from './conversation.ts';
import { useAppState, useLive } from './live.ts';
import { moodOf, POSE_OF, type Mood } from './mood.ts';

/**
 * The characters are drawn in 3D once, by web/art/render.ts, and shown as pictures. So they need no
 * WebGL here, look the same everywhere, and dozens of them cost next to nothing.
 */
const SHEETS = import.meta.glob<string>('./characters/*.webp', { eager: true, query: '?url', import: 'default' });
/** Up to this size, the small sheet is sharp on a Retina display. */
const SMALL = 48;
/** Without its own drawing, a character borrows the helper's, so nobody is ever invisible. */
const sheetOf = (role: Role, size: number) => { const find = (who: Role) => SHEETS[`./characters/${who}${size <= SMALL ? '-small' : ''}.webp`]; const sheet = find(role) ?? find('helper'); return sheet ? `url("${sheet}")` : 'none'; };
/** How far the color turns for a second and third agent with the same character. The other way first would make a second backend look like main. */
const TINTS = [0, -38, 38, 76];
const tintOf = (tint: number) => (tint === 0 ? 'none' : `hue-rotate(${TINTS[tint] ?? tint * 53}deg)`);
const placeOf = (pose: Pose) => `${(POSES.indexOf(pose) / (POSES.length - 1)) * 100}% 0`;

/** One character. The words next to it say the same, so screen readers skip it. */
export function Creature({ role, tint = 0, size, mood = 'idle', live = false, seed = role, className = '' }: {
  role: Role; tint?: number; size: number; mood?: Mood; /** Whether it moves. Pictures of the past stay still. */ live?: boolean;
  /** Different for each agent, so they don't move together. */ seed?: string; className?: string;
}) {
  const pose = POSE_OF[mood];
  // The picture before this one fades out under it.
  const [shown, setShown] = useState<{ mood: Mood; last?: Pose }>({ mood });
  if (shown.mood !== mood) setShown({ mood, last: POSE_OF[shown.mood] });
  const last = live && shown.last !== pose ? shown.last : undefined;
  const style = { '--size': `${size}px`, '--sheet': sheetOf(role, size), '--tint': tintOf(tint), '--poses': POSES.length, '--phase': `${-(phaseOf(seed) % 5_000)}ms` } as CSSProperties;
  return (
    <span aria-hidden="true" data-role={role} data-mood={mood} data-live={live || undefined} style={style} className={`creature ${className}`}>
      <span key={mood} className="creature-body">
        {last && <i key={`last ${last}`} className="creature-last" style={{ backgroundPosition: placeOf(last) }} />}
        <i key={pose} className={last ? 'creature-next' : undefined} style={{ backgroundPosition: placeOf(pose) }} />
        {live && pose === 'rest' && <i className="creature-blink" style={{ backgroundPosition: placeOf('blink') }} />}
      </span>
    </span>
  );
}

/** The character of an agent, by its ID. live shows what the agent is doing right now. Nothing for the owner and the app. */
export function AgentCreature({ id, live = false, mood, ...rest }: { id: string; size: number; live?: boolean; mood?: Mood; className?: string }) {
  const { agents, blockers } = useAppState();
  const isInStep = useLive((s) => s.inStep[id] !== undefined);
  const moment = useLive((s) => s.moments[id]);
  if (id === 'owner' || id === 'app') return null;
  const agent = agents.find((a) => a.id === id);
  const now = mood ?? (live && agent ? moodOf(shownState(agent, blockers), isInStep, moment) : 'idle');
  return <Creature {...personaOf(id, agents)} seed={id} live={live} mood={now} {...rest} />;
}

/** Everyone's persona, worked out once for each new list of agents. */
const casts = new WeakMap<Agent[], Map<string, Persona>>();
function personaOf(id: string, agents: Agent[]): Persona {
  let cast = casts.get(agents);
  if (!cast) {
    const personas = castOf(agents);
    casts.set(agents, cast = new Map(agents.map((agent, i) => [agent.id, personas[i]!])));
  }
  // An agent that was deleted is still named in old messages.
  return cast.get(id) ?? castOf([{ name: nameOf(id) }])[0]!;
}

function phaseOf(seed: string): number {
  let sum = 0;
  for (const letter of seed) sum = (sum * 31 + letter.codePointAt(0)!) % 100_003;
  return sum;
}
