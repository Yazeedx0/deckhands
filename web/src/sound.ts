import type { Message } from '../../server/src/messages.ts';

const KEY = 'sound';
/** Several messages that arrive together make one sound. */
const PAUSE_MS = 1_500;
/** Older messages are only caught up on, after the connection was lost. */
const JUST_NOW_MS = 5_000;

let audio: AudioContext | undefined;
let last = 0;

export const isSoundOn = () => localStorage.getItem(KEY) !== 'off';
export function setSound(on: boolean): void {
  localStorage.setItem(KEY, on ? 'on' : 'off');
  if (on) void unlock().then(chime);
}

/** The same message is announced again once it is read. */
export const isNewForOwner = ({ to, state, createdAt }: Pick<Message, 'to' | 'state' | 'createdAt'>, now: number) =>
  to === 'owner' && state === 'waiting' && now - Date.parse(createdAt) < JUST_NOW_MS;

export function soundFor(message: Message): void {
  const now = Date.now();
  if (!isNewForOwner(message, now) || !isSoundOn() || now - last < PAUSE_MS) return;
  last = now;
  chime();
}

/** Browsers allow sound only after the first click or key on the page. */
async function unlock(): Promise<void> {
  audio ??= new AudioContext();
  if (audio.state !== 'running') await audio.resume();
}
export function allowSound(): void {
  for (const event of ['pointerdown', 'keydown']) window.addEventListener(event, () => void unlock().catch(() => {}), { once: true });
}

/** Two soft notes, made here, so there is no sound file to load. */
function chime(): void {
  if (audio?.state !== 'running') return;
  for (const [note, start] of [[659.25, 0], [987.77, 0.11]] as const) {
    const at = audio.currentTime + start;
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    tone.frequency.value = note;
    volume.gain.setValueAtTime(0, at);
    volume.gain.linearRampToValueAtTime(0.12, at + 0.012);
    volume.gain.exponentialRampToValueAtTime(0.0001, at + 0.5);
    tone.connect(volume).connect(audio.destination);
    tone.start(at);
    tone.stop(at + 0.55);
  }
}
