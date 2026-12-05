/**
 * Runs this window's scopes outside React, like the video players: one requestAnimationFrame pass when a
 * watched camera got a new frame (or a setting / a view's size changed) analyses each new frame once on the
 * GPU (gl.ts) and redraws the views that show it. A few times a second it reads back the histogram and the
 * spot meters for the numbers under the scopes (useScopeStats). Frames arrive no faster than the views asked
 * for (25–30 fps), and a frame that has not changed is never analysed twice.
 *
 * window.__ezyScopes: read-only diagnostics and the CPU cross-check for scripted runs.
 */
import { accumulate, vecPeaks, type VecPeak } from '../../../shared/scopes/cpu';
import { containRect, plotRect } from '../../../shared/scopes/layout';
import { chroma, FULL, histStats, spotReading, type PictureStats, type ScopeKind, type SpotReading } from '../../../shared/scopes/math';
import type { ScopesSettings } from '../../../shared/scopes/settings';
import type { FrameSource } from './frames';
import { GlScopes, TINT_A_CSS, TINT_B_CSS, type FrameLike } from './gl';
import { drawGraticule, drawPictureMarks, type Marker } from './graticule';

export type ViewKind = ScopeKind | 'picture';

export interface ViewSpec {
  kind: ViewKind;
  /** One camera, or two (a wipe picture / overlaid scopes: A then B). */
  keys: readonly string[];
}

export interface KeyStats {
  at: number;
  stats: PictureStats;
  spot: SpotReading | null;
  grid: { cols: number; rows: number } | null;
}

export interface RuntimeHost {
  settings(): ScopesSettings;
  onSettings(cb: () => void): () => void;
}

/** Numbers under the scopes are read back this often, ms. */
export const STATS_MS = 250;
/** Spot marker colour on a one-camera scope. */
export const SPOT_CSS = '#ffd34d';

interface View {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D | null;
  spec: ViewSpec;
  drawn: string;
  ro: ResizeObserver | null;
}

interface Watched {
  refs: number;
  off: () => void;
  version: number;
  w: number;
  h: number;
  lastRead: number;
}

const dpr = (): number => Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);

export class ScopesRuntime {
  private engine: GlScopes | null = null;
  private failure: string | null = null;
  private retryAt = 0;
  private readonly views = new Set<View>();
  private readonly watched = new Map<string, Watched>();
  private readonly stats = new Map<string, KeyStats>();
  private readonly statListeners = new Set<() => void>();
  private readonly stateListeners = new Set<() => void>();
  private settingsVersion = 0;
  private raf: number | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private offSettings: (() => void) | null = null;
  /** Diagnostics. */
  passMs = 0;
  passes = 0;
  resizes = 0;

  constructor(
    private readonly client: FrameSource,
    private readonly host: RuntimeHost,
  ) {}

  // ─── views ────────────────────────────────────────────────────────────────

  addView(canvas: HTMLCanvasElement, spec: ViewSpec): { set(spec: ViewSpec): void; dispose(): void } {
    const v: View = { canvas, ctx: canvas.getContext('2d', { alpha: false }), spec, drawn: '', ro: null };
    this.views.add(v);
    if (!this.offSettings)
      this.offSettings = this.host.onSettings(() => {
        this.settingsVersion++;
        this.schedule();
      });
    for (const k of spec.keys) this.watch(k);
    v.ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => this.resize(v)) : null;
    v.ro?.observe(canvas);
    this.resize(v);
    this.schedule();
    return {
      set: (next) => {
        const same = next.kind === v.spec.kind && next.keys.length === v.spec.keys.length && next.keys.every((k, i) => k === v.spec.keys[i]);
        if (same) return;
        for (const k of next.keys) this.watch(k);
        for (const k of v.spec.keys) this.unwatch(k);
        v.spec = { kind: next.kind, keys: [...next.keys] };
        v.drawn = '';
        this.schedule();
      },
      dispose: () => {
        if (!this.views.delete(v)) return;
        v.ro?.disconnect();
        for (const k of v.spec.keys) this.unwatch(k);
        if (!this.views.size) this.idle();
      },
    };
  }

  private resize(v: View): void {
    const r = dpr();
    const w = Math.max(1, Math.round(v.canvas.clientWidth * r));
    const h = Math.max(1, Math.round(v.canvas.clientHeight * r));
    if (v.canvas.width !== w || v.canvas.height !== h) {
      v.canvas.width = w;
      v.canvas.height = h;
      v.drawn = '';
      this.resizes++;
      // Resizing empties the canvas. Draw it again now, from what is already analysed, before the window
      // paints: waiting for the next pass would show the scope black for one frame at every change of size.
      const eng = this.engine;
      if (eng && !eng.lost) {
        try {
          this.drawView(v, eng, this.host.settings());
        } catch {
          v.drawn = ''; // the next pass draws it, and reports what is wrong
        }
      }
      this.schedule();
    }
  }

  private watch(key: string): void {
    const w = this.watched.get(key);
    if (w) {
      w.refs++;
      return;
    }
    const off = this.client.onFrame(key, () => this.schedule());
    this.watched.set(key, { refs: 1, off, version: 0, w: 0, h: 0, lastRead: 0 });
  }

  private unwatch(key: string): void {
    const w = this.watched.get(key);
    if (!w) return;
    if (--w.refs > 0) return;
    w.off();
    this.watched.delete(key);
    this.engine?.release(key);
    if (this.stats.delete(key)) this.emitStats();
  }

  /** No views left: free the GPU. */
  private idle(): void {
    if (this.raf !== null) cancelAnimationFrame(this.raf);
    this.raf = null;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.offSettings?.();
    this.offSettings = null;
    this.engine?.dispose();
    this.engine = null;
    this.emitState();
  }

  /** One pass after `ms` (one timer at a time). */
  private later(ms: number): void {
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.schedule();
    }, ms);
  }

  private schedule(): void {
    if (this.raf !== null || !this.views.size) return;
    this.raf = requestAnimationFrame(() => this.tick());
  }

  // ─── the pass ─────────────────────────────────────────────────────────────

  private ensureEngine(): GlScopes | null {
    if (this.engine && !this.engine.lost) return this.engine;
    if (this.engine?.lost) {
      this.engine = null;
      this.failure = 'The graphics driver reset the scopes; restarting them…';
      this.retryAt = performance.now() + 1000;
      for (const v of this.views) v.drawn = '';
      this.emitState();
    }
    if (performance.now() < this.retryAt) return null;
    const e = GlScopes.create();
    if ('error' in e) {
      this.failure = e.error;
      this.retryAt = performance.now() + 5000;
      this.emitState();
      return null;
    }
    this.engine = e;
    this.failure = null;
    this.emitState();
    return e;
  }

  private tick(): void {
    this.raf = null;
    const t0 = performance.now();
    const eng = this.ensureEngine();
    if (!eng) {
      // Try again later (a lost context, or no WebGL 2 at all: the views say why).
      this.later(1000);
      return;
    }
    const s = this.host.settings();
    try {
      for (const [key, w] of this.watched) {
        const f = this.client.latest(key);
        if (!f) continue;
        if (eng.analyse(key, f, { rect: FULL, zoom: s.zoom })) {
          w.version++;
          w.w = f.width;
          w.h = f.height;
        }
      }
      for (const v of this.views) this.drawView(v, eng, s);
      this.readBack(eng, s, t0);
    } catch (err) {
      // A shader or driver failure: say so instead of throwing every frame.
      this.failure = `Scopes stopped: ${err instanceof Error ? err.message : String(err)}`;
      this.engine?.dispose();
      this.engine = null;
      this.retryAt = performance.now() + 5000;
      this.emitState();
    }
    this.passes++;
    const ms = performance.now() - t0;
    this.passMs = this.passMs === 0 ? ms : this.passMs * 0.9 + ms * 0.1;
  }

  private drawView(v: View, eng: GlScopes, s: ScopesSettings): void {
    const ctx = v.ctx;
    if (!ctx) return;
    const stamp = `${this.settingsVersion}|${v.canvas.width}x${v.canvas.height}|${v.spec.keys.map((k) => `${k}:${this.watched.get(k)?.version ?? 0}`).join(',')}|${v.spec.kind === 'picture' ? '' : v.spec.keys.map((k) => this.spotStamp(k)).join(',')}`;
    if (stamp === v.drawn) return;
    v.drawn = stamp;
    const r = dpr();
    if (v.spec.kind === 'picture') {
      const W = v.canvas.width;
      const H = v.canvas.height;
      const two = v.spec.keys.length > 1;
      const rects = v.spec.keys.map((k) => {
        const w = this.watched.get(k);
        const c = w && w.w > 0 ? containRect(w.w, w.h, W, H) : { x: 0, y: 0, w: 0, h: 0 };
        return { x: c.x / W, y: c.y / H, w: c.w / W, h: c.h / H };
      });
      eng.drawPicture(v.spec.keys, ctx, { overlay: s.overlay, zebra: s.zebra / 100, split: two ? s.split : 1, rects });
      drawPictureMarks(
        ctx,
        r,
        v.spec.keys.map((k, i) => ({
          rect: rects[i]!,
          analysed: null,
          spot: s.spots[k] ?? null,
          colour: two ? (i === 0 ? TINT_A_CSS : TINT_B_CSS) : SPOT_CSS,
          ...(two ? { clip: (i === 0 ? [0, s.split] : [s.split, 1]) as [number, number] } : {}),
        })),
        two ? s.split : null,
      );
      return;
    }
    const plot = plotRect(v.spec.kind, v.canvas.width, v.canvas.height, r);
    eng.drawScope(v.spec.kind, v.spec.keys, ctx, plot, { brightness: s.brightness, zoom: s.zoom });
    const markers: Marker[] = [];
    v.spec.keys.forEach((k, i) => {
      const sp = this.stats.get(k)?.spot;
      if (!sp) return;
      const c = chroma(sp.r, sp.g, sp.b);
      markers.push({ colour: v.spec.keys.length > 1 ? (i === 0 ? TINT_A_CSS : TINT_B_CSS) : SPOT_CSS, y: sp.yPct / 100, cb: c.cb, cr: c.cr });
    });
    drawGraticule(ctx, v.spec.kind, plot, r, s.zoom, markers);
  }

  private spotStamp(k: string): string {
    const sp = this.stats.get(k)?.spot;
    return sp ? `${sp.r.toFixed(3)},${sp.g.toFixed(3)},${sp.b.toFixed(3)}` : '-';
  }

  private readBack(eng: GlScopes, s: ScopesSettings, now: number): void {
    let changed = false;
    for (const [key, w] of this.watched) {
      if (now - w.lastRead < STATS_MS || !eng.has(key)) continue;
      w.lastRead = now;
      const hist = eng.readHistogram(key);
      if (!hist) continue;
      const at = s.spots[key];
      const px = at ? eng.readSpot(key, at) : null;
      this.stats.set(key, { at: Date.now(), stats: histStats(hist), spot: px ? spotReading(px[0], px[1], px[2]) : null, grid: eng.grid(key) });
      changed = true;
    }
    if (changed) {
      this.emitStats();
      // Spot markers on the scopes follow the new readings.
      this.schedule();
    }
    // Keep reading while something is watched, even when frames stop (the numbers then hold).
    if (this.watched.size && this.views.size) this.later(STATS_MS);
  }

  // ─── state for React ──────────────────────────────────────────────────────

  getStats(key: string): KeyStats | null {
    return this.stats.get(key) ?? null;
  }

  onStats(cb: () => void): () => void {
    this.statListeners.add(cb);
    return () => this.statListeners.delete(cb);
  }

  private emitStats(): void {
    for (const cb of [...this.statListeners]) cb();
  }

  /** Why the scopes cannot run (no WebGL 2…), or null. */
  getFailure(): string | null {
    return this.failure;
  }

  onState(cb: () => void): () => void {
    this.stateListeners.add(cb);
    return () => this.stateListeners.delete(cb);
  }

  private emitState(): void {
    for (const cb of [...this.stateListeners]) cb();
  }

  // ─── e2e / diagnostics ────────────────────────────────────────────────────

  diagnostics(): { engine: boolean; failure: string | null; views: number; watched: string[]; analyses: number; draws: number; passMs: number; passes: number; resizes: number } {
    return {
      engine: !!this.engine,
      failure: this.failure,
      views: this.views.size,
      watched: [...this.watched.keys()],
      analyses: this.engine?.analyses ?? 0,
      draws: this.engine?.draws ?? 0,
      passMs: this.passMs,
      passes: this.passes,
      resizes: this.resizes,
    };
  }

  gpuVecPeaks(key: string, count: number): VecPeak[] | null {
    const v = this.engine?.readVectorscope(key);
    return v ? vecPeaks(v, this.host.settings().zoom, count) : null;
  }

  gpuHistogram(key: string): number[] | null {
    const h = this.engine?.readHistogram(key);
    return h ? [...h] : null;
  }

  /** The same analysis of the latest frame on the CPU (cpu.ts), for the e2e cross-check. */
  cpuReference(key: string, count = 8): { stats: PictureStats; peaks: VecPeak[]; grid: { cols: number; rows: number } } | null {
    const f: FrameLike | null = this.client.latest(key);
    if (!f) return null;
    let px: ArrayLike<number>;
    let w: number;
    let h: number;
    if (f.image) {
      const i = f.image;
      w = Math.max(1, Math.round(i.sw));
      h = Math.max(1, Math.round(i.sh));
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(i.el, i.sx, i.sy, i.sw, i.sh, 0, 0, w, h);
      px = ctx.getImageData(0, 0, w, h).data;
    } else {
      px = f.data;
      w = f.width;
      h = f.height;
    }
    const zoom = this.host.settings().zoom;
    const a = accumulate(px, w, h, { rect: FULL, zoom });
    return { stats: histStats(a.hist), peaks: vecPeaks(a.vec, zoom, count), grid: { cols: a.cols, rows: a.rows } };
  }
}
