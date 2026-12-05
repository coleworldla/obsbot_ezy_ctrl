import { describe, expect, it } from 'vitest';
import { accumulate, histFromTraces, samplePixel, vecBin, vecBinCentre, vecPeaks } from '../src/shared/scopes/cpu';
import { BAR_TARGETS, FULL, histStats, LEVELS, PARADE_COLS, VEC_BINS, WAVE_COLS } from '../src/shared/scopes/math';

/** w × h RGBA of vertical bars (left to right). */
function bars(w: number, h: number, colours: readonly (readonly [number, number, number])[]): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c = colours[Math.min(colours.length - 1, Math.floor((x / w) * colours.length))]!;
      const o = (y * w + x) * 4;
      out[o] = c[0];
      out[o + 1] = c[1];
      out[o + 2] = c[2];
      out[o + 3] = 255;
    }
  return out;
}

const BARS_75: readonly (readonly [number, number, number])[] = [
  [191, 191, 191],
  [191, 191, 0],
  [0, 191, 191],
  [0, 191, 0],
  [191, 0, 191],
  [191, 0, 0],
  [0, 0, 191],
  [16, 16, 16],
];

describe('CPU scopes reference', () => {
  it('samples pixel centres of the region', () => {
    expect(samplePixel(0, 0, 4, 2, FULL, 8, 4)).toEqual({ x: 1, y: 1 });
    expect(samplePixel(3, 1, 4, 2, FULL, 8, 4)).toEqual({ x: 7, y: 3 });
    expect(samplePixel(0, 0, 2, 2, { x: 0.5, y: 0.5, w: 0.5, h: 0.5 }, 8, 8)).toEqual({ x: 5, y: 5 });
  });

  it('a flat grey picture is one line on the waveform, a dot in the vectorscope centre', () => {
    const px = bars(64, 36, [[128, 128, 128]]);
    const a = accumulate(px, 64, 36, { rect: FULL, zoom: 1 });
    expect(a.samples).toBe(64 * 36);
    let onLevel = 0;
    for (let c = 0; c < WAVE_COLS; c++) onLevel += a.wave[128 * WAVE_COLS + c]!;
    expect(onLevel).toBe(a.samples);
    const centre = vecBin(0, 0, 1);
    expect(a.vec[centre]).toBe(a.samples);
    const s = histStats(a.hist);
    expect(s.mean.y).toBeCloseTo(128 / 255, 6);
    expect(s.mean.r).toBeCloseTo(128 / 255, 6);
  });

  it('the parade puts each channel in its own third', () => {
    const px = bars(30, 10, [[255, 0, 0]]);
    const a = accumulate(px, 30, 10, { rect: FULL, zoom: 1 });
    const pw = 3 * PARADE_COLS;
    const sumAt = (level: number, ch: number) => {
      let s = 0;
      for (let c = 0; c < PARADE_COLS; c++) s += a.parade[level * pw + ch * PARADE_COLS + c]!;
      return s;
    };
    expect(sumAt(255, 0)).toBe(300);
    expect(sumAt(0, 1)).toBe(300);
    expect(sumAt(0, 2)).toBe(300);
  });

  it('75 % bars land on the 75 % targets', () => {
    const px = bars(320, 90, BARS_75);
    const a = accumulate(px, 320, 90, { rect: FULL, zoom: 1 });
    const peaks = vecPeaks(a.vec, 1, 7);
    expect(peaks).toHaveLength(7);
    for (const t of BAR_TARGETS) {
      const near = peaks.find((p) => Math.hypot(p.cb - t.at75.cb, p.cr - t.at75.cr) < 0.01);
      expect(near, `peak at the 75 % ${t.name} target`).toBeTruthy();
    }
    // the white and black bars both sit in the centre
    expect(peaks.some((p) => Math.hypot(p.cb, p.cr) < 0.005)).toBe(true);
  });

  it('zoom magnifies the centre and drops what falls off the scope', () => {
    const px = bars(100, 10, [
      [130, 128, 126],
      [255, 0, 0],
    ]);
    const z1 = accumulate(px, 100, 10, { rect: FULL, zoom: 1 });
    const z4 = accumulate(px, 100, 10, { rect: FULL, zoom: 4 });
    const total = (v: Float32Array) => v.reduce((s, x) => s + x, 0);
    expect(total(z1.vec)).toBe(1000);
    expect(total(z4.vec)).toBe(500);
    const near = vecPeaks(z4.vec, 4, 1)[0]!;
    expect(Math.hypot(near.cb, near.cr)).toBeLessThan(0.02);
  });

  it('the region limits what is analysed (a multiview cell trim)', () => {
    // red border, grey inside
    const w = 100;
    const h = 100;
    const px = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const edge = x < 5 || y < 5 || x >= 95 || y >= 95;
        const o = (y * w + x) * 4;
        px.set(edge ? [255, 0, 0, 255] : [100, 100, 100, 255], o);
      }
    const all = histStats(accumulate(px, w, h, { rect: FULL, zoom: 1 }).hist);
    const inner = histStats(accumulate(px, w, h, { rect: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 }, zoom: 1 }).hist);
    expect(all.mean.r).toBeGreaterThan(inner.mean.r);
    expect(inner.mean.r).toBeCloseTo(100 / 255, 6);
    expect(inner.mean.g).toBeCloseTo(100 / 255, 6);
  });

  it('the GPU-style histogram (column sums of the traces) matches the direct one', () => {
    const px = bars(200, 50, BARS_75);
    const a = accumulate(px, 200, 50, { rect: FULL, zoom: 1 });
    const h = histFromTraces(a);
    for (let l = 0; l < LEVELS; l++) for (let c = 0; c < 4; c++) expect(h[l * 4 + c]).toBeCloseTo((a.hist[l * 4 + c]! / a.samples) * LEVELS, 4);
    const s1 = histStats(h);
    const s2 = histStats(a.hist);
    expect(s1.mean.y).toBeCloseTo(s2.mean.y, 6);
  });

  it('vectorscope bins round-trip to their centres', () => {
    for (const [cb, cr] of [
      [0.1, -0.2],
      [-0.3, 0.25],
      [0, 0],
    ] as const) {
      const c = vecBinCentre(vecBin(cb, cr, 1), 1);
      expect(Math.abs(c.cb - cb)).toBeLessThanOrEqual(0.62 / VEC_BINS + 1e-9);
      expect(Math.abs(c.cr - cr)).toBeLessThanOrEqual(0.62 / VEC_BINS + 1e-9);
    }
    expect(vecBin(0.7, 0, 1)).toBe(-1);
  });
});
