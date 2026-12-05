/**
 * The Scopes page's settings, remembered between runs (a missing or broken store just starts from the
 * defaults): single or compare, which camera is B, the picture overlay, the scopes shown, trace brightness,
 * vectorscope zoom, wipe position and each camera's spot meter. Camera A is always the camera on stage.
 */
import { VECTOR_ZOOMS, ZEBRA_DEFAULT, ZEBRA_MAX, ZEBRA_MIN, type PictureOverlay, type ScopeKind, type VectorZoom } from './math';

export type ScopesMode = 'single' | 'compare';
export type CompareView = 'side' | 'wipe';

export const SCOPE_KINDS: readonly ScopeKind[] = ['waveform', 'parade', 'vectorscope', 'histogram'];
export const SCOPE_LABELS: Record<ScopeKind, string> = { waveform: 'Waveform', parade: 'RGB parade', vectorscope: 'Vectorscope', histogram: 'Histogram' };

export interface Spot {
  x: number;
  y: number;
}

export interface ScopesSettings {
  mode: ScopesMode;
  /** The camera compared with the one on stage. */
  camB: string | null;
  compareView: CompareView;
  overlay: PictureOverlay;
  /** Zebra level, % luma. */
  zebra: number;
  shown: Record<ScopeKind, boolean>;
  /** Trace brightness, 0.25 … 4 (1 = default). */
  brightness: number;
  zoom: VectorZoom;
  /** Wipe position 0…1. */
  split: number;
  /** Spot meter per camera (fractions of its picture). */
  spots: Record<string, Spot>;
}

export const SCOPES_STORAGE_KEY = 'ezy.scopes.v1';

export const DEFAULT_SCOPES: ScopesSettings = {
  mode: 'single',
  camB: null,
  compareView: 'side',
  overlay: 'off',
  zebra: ZEBRA_DEFAULT,
  shown: { waveform: true, parade: true, vectorscope: true, histogram: true },
  brightness: 1,
  zoom: 1,
  split: 0.5,
  spots: {},
};

const clamp = (v: unknown, lo: number, hi: number, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const fresh = (): ScopesSettings => ({ ...DEFAULT_SCOPES, shown: { ...DEFAULT_SCOPES.shown }, spots: {} });

/** Settings from storage, every field checked (unknown values fall back to the defaults). */
export function parseScopes(raw: string | null): ScopesSettings {
  const d = DEFAULT_SCOPES;
  if (!raw) return fresh();
  let v: Partial<Record<keyof ScopesSettings, unknown>>;
  try {
    v = JSON.parse(raw) as typeof v;
  } catch {
    return fresh();
  }
  if (!v || typeof v !== 'object') return fresh();
  const shown = { ...d.shown };
  if (v.shown && typeof v.shown === 'object') for (const k of Object.keys(shown) as ScopeKind[]) if (typeof (v.shown as Record<string, unknown>)[k] === 'boolean') shown[k] = (v.shown as Record<ScopeKind, boolean>)[k];
  const spots: Record<string, Spot> = {};
  if (v.spots && typeof v.spots === 'object') {
    for (const [id, s] of Object.entries(v.spots as Record<string, unknown>)) {
      if (!s || typeof s !== 'object') continue;
      const { x, y } = s as { x?: unknown; y?: unknown };
      if (typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)) spots[id] = { x: clamp(x, 0, 1, 0.5), y: clamp(y, 0, 1, 0.5) };
    }
  }
  return {
    mode: v.mode === 'compare' ? 'compare' : 'single',
    camB: str(v.camB),
    compareView: v.compareView === 'wipe' ? 'wipe' : 'side',
    overlay: v.overlay === 'zebra' || v.overlay === 'false' ? v.overlay : 'off',
    zebra: Math.round(clamp(v.zebra, ZEBRA_MIN, ZEBRA_MAX, d.zebra)),
    shown,
    brightness: clamp(v.brightness, 0.25, 4, d.brightness),
    zoom: (VECTOR_ZOOMS as readonly number[]).includes(v.zoom as number) ? (v.zoom as VectorZoom) : d.zoom,
    split: clamp(v.split, 0, 1, d.split),
    spots,
  };
}

/** Where the settings are kept between runs (the window's localStorage; a stand-in for tests). */
export interface ScopesStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The settings with their changes, saved on every change; views subscribe. */
export class ScopesStore {
  private state: ScopesSettings;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly storage?: ScopesStorage) {
    let raw: string | null = null;
    try {
      raw = storage?.getItem(SCOPES_STORAGE_KEY) ?? null;
    } catch {
      // storage unavailable: start from the defaults
    }
    this.state = parseScopes(raw);
  }

  get = (): ScopesSettings => this.state;

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  };

  set(patch: Partial<Omit<ScopesSettings, 'spots' | 'shown'>>): void {
    const p = { ...patch };
    if (p.zebra !== undefined) p.zebra = Math.round(clamp(p.zebra, ZEBRA_MIN, ZEBRA_MAX, ZEBRA_DEFAULT));
    if (p.brightness !== undefined) p.brightness = clamp(p.brightness, 0.25, 4, 1);
    if (p.split !== undefined) p.split = clamp(p.split, 0, 1, 0.5);
    this.commit(p);
  }

  toggleScope(kind: ScopeKind): void {
    this.commit({ shown: { ...this.state.shown, [kind]: !this.state.shown[kind] } });
  }

  setSpot(cameraId: string, spot: Spot | null): void {
    const spots = { ...this.state.spots };
    if (spot) spots[cameraId] = { x: clamp(spot.x, 0, 1, 0.5), y: clamp(spot.y, 0, 1, 0.5) };
    else delete spots[cameraId];
    this.commit({ spots });
  }

  private commit(patch: Partial<ScopesSettings>): void {
    this.state = { ...this.state, ...patch };
    try {
      this.storage?.setItem(SCOPES_STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // storage unavailable: settings last for this session
    }
    for (const cb of [...this.listeners]) cb();
  }
}

/**
 * Cameras A and B. A is the camera on stage; B is the stored one while it exists and is not A, else the
 * first other camera the scopes can read (else any other camera).
 */
export function resolveSlots(cameras: readonly { id: string; scopable: boolean }[], selectedId: string | null, camB: string | null): { a: string | null; b: string | null } {
  const a = selectedId && cameras.some((c) => c.id === selectedId) ? selectedId : null;
  const others = cameras.filter((c) => c.id !== a);
  const b = camB && others.some((c) => c.id === camB) ? camB : ((others.find((c) => c.scopable) ?? others[0])?.id ?? null);
  return { a, b };
}

/** B after the stage changed from `prevA` to `nextA`: putting B on stage swaps the two, anything else leaves B alone. */
export function camBAfterSelect(prevA: string | null, nextA: string | null, camB: string | null): string | null {
  return nextA !== null && nextA === camB && prevA !== nextA ? prevA : camB;
}
