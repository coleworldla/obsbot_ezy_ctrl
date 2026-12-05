/**
 * Where things go (pure): the plot area of each scope inside its canvas, the height of a level on it, how
 * bright a trace is drawn per count, and how a picture fits its box.
 */
import { LEVELS, PARADE_COLS, WAVE_COLS, type Rect01, type ScopeKind } from './math';

/** Where the trace goes inside a w × h canvas (device px): room for the level labels. */
export function plotRect(kind: ScopeKind, w: number, h: number, dpr: number): Rect01 {
  const m = 6 * dpr;
  if (kind === 'vectorscope') {
    const s = Math.max(0, Math.min(w, h) - 2 * m);
    return { x: (w - s) / 2, y: (h - s) / 2, w: s, h: s };
  }
  if (kind === 'histogram') {
    const bottom = 14 * dpr;
    return { x: m, y: m, w: Math.max(0, w - 2 * m), h: Math.max(0, h - m - bottom) };
  }
  const left = 24 * dpr;
  return { x: left, y: m, w: Math.max(0, w - left - m), h: Math.max(0, h - 2 * m) };
}

/** Height (px from the plot top) of a level 0…100 % on a waveform / parade plot: bin centres, as the trace. */
export function levelY(plot: Rect01, frac: number): number {
  const bin = frac * (LEVELS - 1);
  return plot.y + plot.h * (1 - (bin + 0.5) / LEVELS);
}

/** Trace brightness per count, so a smooth picture reads clearly and a flat field saturates. */
export function traceGains(cols: number, rows: number, brightness: number): { wave: number; parade: number; vec: number } {
  const b = Math.max(0.05, brightness);
  return {
    wave: (b * 40) / Math.max(1, rows * Math.max(1, cols / WAVE_COLS)),
    parade: (b * 40) / Math.max(1, rows * Math.max(1, cols / PARADE_COLS)),
    vec: (b * 3000) / Math.max(1, cols * rows),
  };
}

/** Contain-fit a w × h picture into a box (centred). */
export function containRect(srcW: number, srcH: number, boxW: number, boxH: number): Rect01 {
  if (!(srcW > 0) || !(srcH > 0) || !(boxW > 0) || !(boxH > 0)) return { x: 0, y: 0, w: 0, h: 0 };
  const s = Math.min(boxW / srcW, boxH / srcH);
  const w = srcW * s;
  const h = srcH * s;
  return { x: (boxW - w) / 2, y: (boxH - h) / 2, w, h };
}

/**
 * RGBA bytes of a frame, one row after the other with nothing between them. NDI hands rows over with a
 * stride that may be wider than the picture; the scopes read a picture without that padding.
 */
export function packRgba(data: Uint8Array, width: number, height: number, stride: number): Uint8Array {
  const row = width * 4;
  if (!(width > 0) || !(height > 0) || stride < row || data.length < stride * (height - 1) + row) return new Uint8Array(0);
  if (stride === row) return data.length === row * height ? data : data.subarray(0, row * height);
  const out = new Uint8Array(row * height);
  for (let y = 0; y < height; y++) out.set(data.subarray(y * stride, y * stride + row), y * row);
  return out;
}
