/** Reading and writing the app's JSON files so that neither a crash nor a damaged file costs the user their setup. */
import fs from 'node:fs';
import path from 'node:path';
import { localStamp } from '../../shared/dates';
import { errMsg, logger } from '../log';

/** Pause without giving up the turn (a save must be on disk when it returns). */
const pause = (ms: number) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Write through a temporary file, so the old file stays whole until the new one is complete. */
export function writeFileAtomic(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text, { flush: true });
  for (let tries = 1; ; tries++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (e) {
      // Windows refuses while a virus scanner or a sync client has the old file open; it lets go in a moment.
      if (tries >= 10 || !['EPERM', 'EACCES', 'EBUSY'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
      pause(20);
    }
  }
}

/**
 * Parse a store's file. Null when there is none yet, or when it is damaged (not JSON, or `ok` says it is something
 * else): the store then starts empty and will write over the file, so a copy is put beside it first.
 */
export function readJsonFile<T>(file: string, ok: (data: Partial<T>) => boolean): Partial<T> | null {
  let why: string;
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as Partial<T> | null; // Notepad may have put a byte order mark in front
    if (data && typeof data === 'object' && ok(data)) return data;
    why = 'unexpected contents';
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    why = errMsg(e);
  }
  const { dir, name, ext } = path.parse(file);
  const copy = path.join(dir, `${name} unreadable ${localStamp()}${ext}`);
  try {
    fs.copyFileSync(file, copy);
    logger.error('app', `${file} could not be read (${why}); starting without it. The file was kept as ${copy}`);
  } catch (e) {
    logger.error('app', `${file} could not be read (${why}), and not copied either (${errMsg(e)})`);
  }
  return null;
}
