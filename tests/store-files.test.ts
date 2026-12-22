import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CameraStore } from '../src/main/store/cameras';
import { MappingStore } from '../src/main/store/mappings';
import { PresetStore } from '../src/main/store/presets';
import { SettingsStore } from '../src/main/store/settings';
import { localDate } from '../src/shared/dates';
import type { CameraInput } from '../src/shared/types';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ezy-stores-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const input: CameraInput = { name: 'Left', host: '127.0.0.1', viscaPort: 52381, videoSource: 'demo', videoUrl: '' };
/** Opens a store on `file` and changes something, so it writes. */
const STORES: Record<string, (file: string) => void> = {
  'cameras.json': (f) => void new CameraStore(f).add(input),
  'settings.json': (f) => void new SettingsStore(f).set({ updates: { autoCheck: false } }),
  'mappings.json': (f) => void new MappingStore(f).save([]),
  'presets.json': (f) => void new PresetStore(f).add({ cameraId: 'c', name: 'P', panDeg: 0, tiltDeg: 0, zoomRatio: 1 }),
};

describe.each(Object.keys(STORES))('%s', (name) => {
  it('a file that cannot be read is kept beside the new one, not lost', () => {
    const file = path.join(dir, name);
    const damaged = '{ "version": 1, "cameras": [ { "id": "a", "na';
    fs.writeFileSync(file, damaged);
    STORES[name](file);
    const kept = fs.readdirSync(dir).filter((f) => f !== name);
    expect(kept.length).toBe(1);
    expect(kept[0]).toContain('unreadable');
    expect(fs.readFileSync(path.join(dir, kept[0]), 'utf8')).toBe(damaged);
    expect(() => JSON.parse(fs.readFileSync(file, 'utf8'))).not.toThrow();
  });

  it('is replaced in one go: a crash while writing leaves the old file whole', () => {
    const file = path.join(dir, name);
    STORES[name](file);
    const before = fs.readFileSync(file, 'utf8');
    const write = fs.writeFileSync;
    vi.spyOn(fs, 'writeFileSync').mockImplementation(((f: string, data: string) => {
      write(f, data.slice(0, 10)); // the power goes ten characters in
      throw new Error('crash');
    }) as typeof fs.writeFileSync);
    expect(() => STORES[name](file)).toThrow('crash');
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  it('a first start leaves no "unreadable" copy behind', () => {
    STORES[name](path.join(dir, name));
    expect(fs.readdirSync(dir)).toEqual([name]);
  });
});

describe('CameraStore', () => {
  it('handing out a camera does not hand out the stored one', () => {
    const store = new CameraStore(path.join(dir, 'cameras.json'));
    const cam = store.add(input);
    store.list()[0].name = 'changed';
    cam.name = 'changed';
    expect(store.get(cam.id)?.name).toBe('Left');
  });
});

describe('importing presets', () => {
  it('skips rows that are not presets and takes the rest', () => {
    const store = new PresetStore(path.join(dir, 'presets.json'));
    const good = { name: 'Podium', panDeg: 1, tiltDeg: 2, zoomRatio: 3 };
    expect(store.import([good, null, 'x', 7, { name: 'half' }, { ...good, name: 'Drums' }], 'cam')).toBe(2);
    expect(store.list('cam').map((p) => p.name)).toEqual(['Podium', 'Drums']);
  });
});

describe('the date in suggested file names', () => {
  it('is the date on the wall, not the UTC one', () => {
    const lateEvening = new Date(2026, 11, 21, 23, 30);
    const earlyMorning = new Date(2026, 0, 5, 0, 30);
    expect([localDate(lateEvening), localDate(earlyMorning)]).toEqual(['2026-12-21', '2026-01-05']);
  });
});
