// The user's own bot chat sounds: audio files in <dataDir>/sounds, so every device can pick one.
import { mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { ROUTES, SOUND_MAX, SOUND_TYPES } from '../../shared/api.ts';
import { HttpError, requireUser } from '../api/router.ts';
import type { Context } from '../context.ts';
import type { ShubModule } from '../module.ts';

const typeOf = (name: string): string | undefined => SOUND_TYPES[extname(name).slice(1).toLowerCase()];

/** A plain file name with an audio extension: no folders, no dot files, no control characters. */
function soundName(name: string): string {
  if (
    !/^[^./\\\p{Cc}][^/\\\p{Cc}]{0,99}$/u.test(name) ||
    !Object.hasOwn(SOUND_TYPES, extname(name).slice(1).toLowerCase())
  ) {
    throw new HttpError(400, `not a sound file name (${Object.keys(SOUND_TYPES).join(', ')})`);
  }
  return name;
}

/** The first bytes of mp3, aac, wav, ogg/opus, flac, m4a and webm: a renamed other file is refused. */
function isAudio(data: Buffer): boolean {
  const at = (start: number, text: string) => data.toString('latin1', start, start + text.length) === text;
  return (
    at(0, 'ID3') ||
    (data[0] === 0xff && (data[1] & 0xe0) === 0xe0) ||
    (at(0, 'RIFF') && at(8, 'WAVE')) ||
    at(0, 'OggS') ||
    at(0, 'fLaC') ||
    at(4, 'ftyp') ||
    at(0, '\x1a\x45\xdf\xa3')
  );
}

export function listSounds(dir: string): string[] {
  mkdirSync(dir, { recursive: true });
  return readdirSync(dir)
    .filter((name) => !name.startsWith('.') && typeOf(name))
    .sort((a, b) => a.localeCompare(b));
}

export function saveSound(dir: string, name: string, data: Buffer): void {
  const file = join(dir, soundName(name));
  if (data.length > SOUND_MAX) throw new HttpError(413, 'a sound has at most 2 MB');
  if (!isAudio(data)) throw new HttpError(415, 'not an audio file');
  mkdirSync(dir, { recursive: true });
  try {
    writeFileSync(file, data, { flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    throw new HttpError(409, `there is already a sound called ${name}`);
  }
}

/** Runs `read` or `remove` on a stored sound; a missing one is a 404. */
function existing<T>(dir: string, name: string, action: (file: string) => T): T {
  const file = join(dir, soundName(name));
  try {
    return action(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    throw new HttpError(404, 'no such sound');
  }
}

export const deleteSound = (dir: string, name: string): void => existing(dir, name, unlinkSync);

export function create(ctx: Context): { module: ShubModule } {
  const dir = join(ctx.paths.dataDir, 'sounds');
  return {
    module: {
      name: 'sounds',
      routes(router) {
        router.add(ROUTES.sounds, (req) => {
          requireUser(req.caller);
          return listSounds(dir);
        });
        router.add(ROUTES.soundUpload, async (req) => {
          requireUser(req.caller);
          const name = decodeURIComponent(String(req.raw.headers['x-filename'] ?? ''));
          saveSound(dir, name, await req.body(SOUND_MAX));
          return { ok: true };
        });
        router.add(ROUTES.soundFile, (req, res) => {
          requireUser(req.caller);
          const data = existing(dir, req.params.name, (file) => readFileSync(file));
          res.writeHead(200, { 'content-type': typeOf(req.params.name), 'cache-control': 'no-store' });
          res.end(data);
        });
        router.add(ROUTES.soundDelete, (req) => {
          requireUser(req.caller);
          deleteSound(dir, req.params.name);
          return { ok: true };
        });
      },
    },
  };
}
