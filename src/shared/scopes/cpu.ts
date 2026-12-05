/**
 * The scopes computed on the CPU from RGBA bytes: the reference the GPU engine (gl.ts) must agree with.
 * Same sample grid, same nearest-pixel sampling, same bins. Used by the unit tests and by the e2e
 * cross-check in scripted runs (window.__ezyScopes.cpu), never per frame in the app.
 */
import { chroma, LEVELS, levelBin, luma, PARADE_COLS, sampleGrid, VEC_BINS, VECTOR_EXTENT, WAVE_COLS, type Rect01 } from './math';

export interface Accum {
  cols: number;
  rows: number;
  /** WAVE_COLS × LEVELS, index level * WAVE_COLS + column. */
  wave: Float32Array;
  /** (3 × PARADE_COLS) × LEVELS, index level * 3·PARADE_COLS + channel·PARADE_COLS + column. */
  parade: Float32Array;
  /** VEC_BINS², index y * VEC_BINS + x (y up = +Cr). */
  vec: Float32Array;
  /** LEVELS × 4 (R, G, B, Y counts), index level * 4 + channel. */
  hist: Float32Array;
  samples: number;
}

export interface AccumOptions {
  /** Analysed region of the picture (fractions from the top left). */
  rect: Rect01;
  /** Vectorscope zoom (1, 2, 4). */
  zoom: number;
  /** Override the sample grid (default: sampleGrid of the region's pixels). */
  cols?: number;
  rows?: number;
}

/** The pixel a sample (i, j) of a cols × rows grid over `rect` reads, in a w × h picture. */
export function samplePixel(i: number, j: number, cols: number, rows: number, rect: Rect01, w: number, h: number): { x: number; y: number } {
  const u = rect.x + ((i + 0.5) / cols) * rect.w;
  const v = rect.y + ((j + 0.5) / rows) * rect.h;
  return { x: Math.min(w - 1, Math.max(0, Math.floor(u * w))), y: Math.min(h - 1, Math.max(0, Math.floor(v * h))) };
}

/** Vectorscope bin of a Cb / Cr point at a zoom, or −1 off the scope. */
export function vecBin(cb: number, cr: number, zoom: number): number {
  const e = VECTOR_EXTENT / Math.max(1, zoom);
  const nx = cb / e;
  const ny = cr / e;
  if (nx < -1 || nx >= 1 || ny < -1 || ny >= 1) return -1;
  const x = Math.floor(((nx + 1) / 2) * VEC_BINS);
  const y = Math.floor(((ny + 1) / 2) * VEC_BINS);
  return y * VEC_BINS + x;
}

/** Centre of a vectorscope bin as Cb / Cr. */
export function vecBinCentre(bin: number, zoom: number): { cb: number; cr: number } {
  const e = VECTOR_EXTENT / Math.max(1, zoom);
  const x = bin % VEC_BINS;
  const y = Math.floor(bin / VEC_BINS);
  return { cb: (((x + 0.5) / VEC_BINS) * 2 - 1) * e, cr: (((y + 0.5) / VEC_BINS) * 2 - 1) * e };
}

export function accumulate(rgba: ArrayLike<number>, w: number, h: number, opts: AccumOptions): Accum {
  const grid = sampleGrid(opts.rect.w * w, opts.rect.h * h);
  const cols = opts.cols ?? grid.cols;
  const rows = opts.rows ?? grid.rows;
  const wave = new Float32Array(WAVE_COLS * LEVELS);
  const parade = new Float32Array(3 * PARADE_COLS * LEVELS);
  const vec = new Float32Array(VEC_BINS * VEC_BINS);
  const hist = new Float32Array(LEVELS * 4);
  const pw = 3 * PARADE_COLS;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const p = samplePixel(i, j, cols, rows, opts.rect, w, h);
      const o = (p.y * w + p.x) * 4;
      const r = (rgba[o] ?? 0) / 255;
      const g = (rgba[o + 1] ?? 0) / 255;
      const b = (rgba[o + 2] ?? 0) / 255;
      const y = luma(r, g, b);
      const yl = levelBin(y);
      const wc = Math.floor(((i + 0.5) / cols) * WAVE_COLS);
      wave[yl * WAVE_COLS + wc]! += 1;
      const pc = Math.floor(((i + 0.5) / cols) * PARADE_COLS);
      const lr = levelBin(r);
      const lg = levelBin(g);
      const lb = levelBin(b);
      parade[lr * pw + pc]! += 1;
      parade[lg * pw + PARADE_COLS + pc]! += 1;
      parade[lb * pw + 2 * PARADE_COLS + pc]! += 1;
      hist[lr * 4]! += 1;
      hist[lg * 4 + 1]! += 1;
      hist[lb * 4 + 2]! += 1;
      hist[yl * 4 + 3]! += 1;
      const c = chroma(r, g, b);
      const vb = vecBin(c.cb, c.cr, opts.zoom);
      if (vb >= 0) vec[vb]! += 1;
    }
  }
  return { cols, rows, wave, parade, vec, hist, samples: cols * rows };
}

/**
 * The histogram the GPU engine derives from its waveform and parade (column sums), scaled so a flat
 * histogram reads 1 per level: what gl.ts reads back.
 */
export function histFromTraces(a: Pick<Accum, 'wave' | 'parade'>): Float32Array {
  const out = new Float32Array(LEVELS * 4);
  const pw = 3 * PARADE_COLS;
  let total = 0;
  for (let l = 0; l < LEVELS; l++) {
    let y = 0;
    for (let c = 0; c < WAVE_COLS; c++) y += a.wave[l * WAVE_COLS + c] ?? 0;
    const ch = [0, 0, 0];
    for (let k = 0; k < 3; k++) for (let c = 0; c < PARADE_COLS; c++) ch[k]! += a.parade[l * pw + k * PARADE_COLS + c] ?? 0;
    out[l * 4] = ch[0]!;
    out[l * 4 + 1] = ch[1]!;
    out[l * 4 + 2] = ch[2]!;
    out[l * 4 + 3] = y;
    total += y;
  }
  if (total > 0) for (let i = 0; i < out.length; i++) out[i] = (out[i]! / total) * LEVELS;
  return out;
}

export interface VecPeak {
  cb: number;
  cr: number;
  /** Share of the samples in this bin and its 8 neighbours. */
  share: number;
}

/**
 * The strongest separate clusters of a vectorscope accumulation (for tests: where colour bars land). A
 * cluster is a bin with its 3 × 3 neighbourhood; neighbours of a found peak (within `apart` bins) are skipped.
 */
export function vecPeaks(vec: ArrayLike<number>, zoom: number, count: number, apart = 12): VecPeak[] {
  let total = 0;
  for (let i = 0; i < vec.length; i++) total += vec[i] ?? 0;
  if (!(total > 0)) return [];
  const scored: { bin: number; s: number }[] = [];
  for (let y = 1; y < VEC_BINS - 1; y++) {
    for (let x = 1; x < VEC_BINS - 1; x++) {
      const v = vec[y * VEC_BINS + x] ?? 0;
      if (v <= 0) continue;
      let s = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += vec[(y + dy) * VEC_BINS + x + dx] ?? 0;
      scored.push({ bin: y * VEC_BINS + x, s });
    }
  }
  scored.sort((a, b) => b.s - a.s);
  const out: { bin: number; s: number }[] = [];
  for (const c of scored) {
    if (out.length >= count) break;
    const cx = c.bin % VEC_BINS;
    const cy = Math.floor(c.bin / VEC_BINS);
    if (out.some((o) => Math.abs((o.bin % VEC_BINS) - cx) <= apart && Math.abs(Math.floor(o.bin / VEC_BINS) - cy) <= apart)) continue;
    out.push(c);
  }
  return out.map((o) => ({ ...vecBinCentre(o.bin, zoom), share: o.s / total }));
}
