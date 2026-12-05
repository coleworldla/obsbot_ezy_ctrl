import { describe, expect, it } from 'vitest';
import { camBAfterSelect, DEFAULT_SCOPES, parseScopes, resolveSlots, SCOPES_STORAGE_KEY, ScopesStore, type ScopesStorage } from '../src/shared/scopes/settings';

/** A localStorage stand-in. */
function memory(initial?: string): ScopesStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  if (initial !== undefined) data.set(SCOPES_STORAGE_KEY, initial);
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

describe('scopes settings', () => {
  it('missing or broken storage gives the defaults', () => {
    expect(parseScopes(null)).toEqual(DEFAULT_SCOPES);
    expect(parseScopes('{not json')).toEqual(DEFAULT_SCOPES);
    expect(parseScopes('42')).toEqual(DEFAULT_SCOPES);
  });

  it('keeps good values and drops bad ones', () => {
    const s = parseScopes(
      JSON.stringify({
        mode: 'compare',
        camB: 7,
        compareView: 'wipe',
        overlay: 'false',
        zebra: 12,
        shown: { waveform: false, parade: 'yes' },
        brightness: 99,
        zoom: 3,
        split: 0.3,
        spots: { cam_1: { x: 0.2, y: 1.7 }, cam_2: { x: 'a' }, cam_3: null },
      }),
    );
    expect(s.mode).toBe('compare');
    expect(s.camB).toBeNull();
    expect(s.compareView).toBe('wipe');
    expect(s.overlay).toBe('false');
    expect(s.zebra).toBe(50);
    expect(s.shown).toEqual({ waveform: false, parade: true, vectorscope: true, histogram: true });
    expect(s.brightness).toBe(4);
    expect(s.zoom).toBe(1);
    expect(s.split).toBe(0.3);
    expect(s.spots).toEqual({ cam_1: { x: 0.2, y: 1 } });
    expect(parseScopes(JSON.stringify({ camB: 'cam_2' })).camB).toBe('cam_2');
  });

  it('parsing never hands out the shared defaults to be changed', () => {
    parseScopes(null).shown.waveform = false;
    parseScopes(null).spots.x = { x: 0, y: 0 };
    expect(DEFAULT_SCOPES.shown.waveform).toBe(true);
    expect(DEFAULT_SCOPES.spots).toEqual({});
  });

  describe('the store', () => {
    it('clamps values, toggles scopes and sets spots', () => {
      const s = new ScopesStore(memory());
      s.set({ zebra: 140, brightness: 0.01, split: -1 });
      expect(s.get()).toMatchObject({ zebra: 100, brightness: 0.25, split: 0 });
      s.toggleScope('histogram');
      expect(s.get().shown.histogram).toBe(false);
      s.setSpot('cam_1', { x: 2, y: 0.5 });
      expect(s.get().spots['cam_1']).toEqual({ x: 1, y: 0.5 });
      s.setSpot('cam_1', null);
      expect(s.get().spots['cam_1']).toBeUndefined();
    });

    it('remembers every change for the next run', () => {
      const store = memory();
      const s = new ScopesStore(store);
      s.set({ mode: 'compare', camB: 'cam_2', overlay: 'zebra' });
      s.toggleScope('parade');
      const again = new ScopesStore(store).get();
      expect(again).toMatchObject({ mode: 'compare', camB: 'cam_2', overlay: 'zebra' });
      expect(again.shown.parade).toBe(false);
    });

    it('starts from what was stored, and from the defaults when that is broken', () => {
      expect(new ScopesStore(memory(JSON.stringify({ mode: 'compare', zoom: 4 }))).get()).toMatchObject({ mode: 'compare', zoom: 4 });
      expect(new ScopesStore(memory('}{')).get()).toEqual(DEFAULT_SCOPES);
      expect(new ScopesStore().get()).toEqual(DEFAULT_SCOPES);
    });

    it('works for the session when storage refuses to read or write', () => {
      const broken: ScopesStorage = {
        getItem: () => {
          throw new Error('denied');
        },
        setItem: () => {
          throw new Error('full');
        },
      };
      const s = new ScopesStore(broken);
      expect(s.get()).toEqual(DEFAULT_SCOPES);
      s.set({ mode: 'compare' });
      expect(s.get().mode).toBe('compare');
    });

    it('tells its listeners about each change, with a new settings object every time', () => {
      const s = new ScopesStore(memory());
      const seen: string[] = [];
      const before = s.get();
      const off = s.subscribe(() => seen.push(s.get().mode));
      s.set({ mode: 'compare' });
      expect(s.get()).not.toBe(before);
      off();
      s.set({ mode: 'single' });
      expect(seen).toEqual(['compare']);
    });
  });
});

describe('cameras A and B', () => {
  const cams = [
    { id: 'c1', scopable: true },
    { id: 'c2', scopable: false },
    { id: 'c3', scopable: true },
  ];

  it('A is the camera on stage; B defaults to the first other camera the scopes can read', () => {
    expect(resolveSlots(cams, 'c1', null)).toEqual({ a: 'c1', b: 'c3' });
    expect(resolveSlots(cams, 'c3', null)).toEqual({ a: 'c3', b: 'c1' });
  });

  it('keeps the stored B while it exists and is not A', () => {
    expect(resolveSlots(cams, 'c1', 'c2')).toEqual({ a: 'c1', b: 'c2' });
    expect(resolveSlots(cams, 'c1', 'c1')).toEqual({ a: 'c1', b: 'c3' });
    expect(resolveSlots(cams, 'c1', 'gone')).toEqual({ a: 'c1', b: 'c3' });
  });

  it('falls back to any other camera, and to none with a single camera', () => {
    expect(
      resolveSlots(
        [
          { id: 'c1', scopable: true },
          { id: 'c2', scopable: false },
        ],
        'c1',
        null,
      ),
    ).toEqual({ a: 'c1', b: 'c2' });
    expect(resolveSlots([{ id: 'c1', scopable: true }], 'c1', null)).toEqual({ a: 'c1', b: null });
    expect(resolveSlots([], null, 'c9')).toEqual({ a: null, b: null });
    expect(resolveSlots(cams, 'removed', null).a).toBeNull();
  });

  it('putting B on stage swaps A and B', () => {
    expect(camBAfterSelect('c1', 'c3', 'c3')).toBe('c1');
    // any other camera on stage leaves B alone
    expect(camBAfterSelect('c1', 'c2', 'c3')).toBe('c3');
    expect(camBAfterSelect('c1', 'c1', 'c3')).toBe('c3');
    expect(camBAfterSelect(null, 'c3', 'c3')).toBeNull();
    expect(camBAfterSelect('c1', null, 'c3')).toBe('c3');
  });
});
