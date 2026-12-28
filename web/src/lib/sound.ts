// Messenger-like sound for bot chats: a new `Bot.unread` (a finished reply or a heartbeat report) rings once. The
// built-in sounds are made here with WebAudio, uploaded ones come from the server; the settings are per device.
import type { Bot } from '../../../shared/api.ts';
import { store, stored, storedJson } from './stored.ts';

/** `notes`: [Hz, start s, length s]. */
export const SOUNDS = [
  {
    id: 'pop',
    label: 'Pop',
    notes: [
      [520, 0, 0.09],
      [780, 0.06, 0.1],
    ],
  },
  {
    id: 'chime',
    label: 'Chime',
    notes: [
      [880, 0, 0.35],
      [1319, 0.12, 0.45],
    ],
  },
  {
    id: 'knock',
    label: 'Knock',
    notes: [
      [190, 0, 0.08],
      [170, 0.14, 0.08],
    ],
  },
] as const;

export interface SoundSettings {
  on: boolean;
  /** `file:<name>` is an uploaded one. */
  sound: (typeof SOUNDS)[number]['id'] | `file:${string}`;
  /** 0 to 1. */
  volume: number;
}

const SETTINGS = 'shub.sound';

export const soundSettings = (): SoundSettings => ({
  on: true,
  sound: 'pop',
  volume: 0.25,
  ...(storedJson(SETTINGS) as Partial<SoundSettings> | null),
});
export const saveSoundSettings = (s: SoundSettings) => store(SETTINGS, JSON.stringify(s));

export interface News {
  slug: string;
  at: string;
}

/** The bots with something unread that `heard` did not have. A bot seen for the first time is history: with an empty
 *  `heard` (first load, reconnect) nothing is news. */
export function newsIn(heard: Map<string, string>, bots: Pick<Bot, 'slug' | 'unread'>[]): News[] {
  const news: News[] = [];
  for (const { slug, unread } of bots) {
    const before = heard.get(slug);
    // Read in the meantime: what was heard stays, so the same message cannot ring again.
    if (before !== undefined && !unread) continue;
    if (before !== undefined && unread !== before) news.push({ slug, at: unread! });
    heard.set(slug, unread ?? '');
  }
  return news;
}

/** True when no window of this browser rang for all of it yet; from now on it counts as rung. */
export function claim(news: News[]): boolean {
  let fresh = false;
  for (const { slug, at } of news) {
    const key = `shub.sound.rang.${slug}`;
    if (stored(key) === at) continue;
    store(key, at);
    fresh = true;
  }
  return fresh;
}

let audio: AudioContext | undefined;

/** Browsers allow sound only after a click or key: called from one, it opens (or wakes) the audio output. */
export function unlockSound(): void {
  try {
    audio ??= new AudioContext();
    if (audio.state !== 'running') void audio.resume().catch(() => {});
  } catch {
    // no audio here
  }
}

/** Fetches an uploaded sound by name. */
export type LoadSound = (name: string) => Promise<Blob>;

export async function playSound({ sound, volume }: SoundSettings, load: LoadSound): Promise<void> {
  if (!audio || volume <= 0) return;
  if (sound.startsWith('file:')) {
    try {
      const data = await (await load(sound.slice('file:'.length))).arrayBuffer();
      const source = audio.createBufferSource();
      const gain = audio.createGain();
      source.buffer = await audio.decodeAudioData(data);
      gain.gain.value = volume;
      source.connect(gain).connect(audio.destination);
      source.start();
      // A notification, not a player: a long file is cut off.
      source.stop(audio.currentTime + 10);
      return;
    } catch {
      // Gone, out of reach or not playable here: the first built-in one rings instead.
    }
  }
  const notes = (SOUNDS.find((s) => s.id === sound) ?? SOUNDS[0]).notes;
  for (const [hz, start, length] of notes) {
    const at = audio.currentTime + start;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(volume * 0.5, at + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
    osc.frequency.value = hz;
    osc.connect(gain).connect(audio.destination);
    osc.start(at);
    osc.stop(at + length);
  }
}

/** Rings once for `news`, however many windows are open. A window that may not play yet leaves it to the others. */
export function ring(news: News[], load: LoadSound): void {
  const settings = soundSettings();
  if (!news.length || !settings.on || audio?.state !== 'running') return;
  const once = async () => {
    if (!claim(news)) return;
    void playSound(settings, load);
    // Held a moment, so the next window reads what was just stored.
    await new Promise((r) => setTimeout(r, 100));
  };
  // Web locks need a secure context (https or localhost).
  void (navigator.locks ? navigator.locks.request('shub-sound', once) : once());
}
