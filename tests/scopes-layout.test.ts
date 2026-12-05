import { describe, expect, it } from 'vitest';
import { containRect, levelY, packRgba, plotRect, traceGains } from '../src/shared/scopes/layout';

describe('scope layout', () => {
  it('the vectorscope is a centred square', () => {
    const r = plotRect('vectorscope', 400, 300, 1);
    expect(r.w).toBe(r.h);
    expect(r.x + r.w / 2).toBeCloseTo(200);
    expect(r.y + r.h / 2).toBeCloseTo(150);
  });

  it('waveform and parade leave room for the level labels', () => {
    const r = plotRect('waveform', 400, 200, 2);
    expect(r.x).toBe(48);
    expect(r.x + r.w).toBeLessThan(400);
    expect(plotRect('histogram', 400, 200, 1).y + plotRect('histogram', 400, 200, 1).h).toBeLessThan(200 - 10);
    expect(plotRect('waveform', 10, 5, 2).w).toBe(0);
  });

  it('levels sit on the bin centres the trace uses', () => {
    const plot = { x: 0, y: 0, w: 100, h: 256 };
    expect(levelY(plot, 0)).toBeCloseTo(255.5);
    expect(levelY(plot, 1)).toBeCloseTo(0.5);
    expect(levelY(plot, 0.5)).toBeCloseTo(256 - (127.5 + 0.5));
  });

  it('trace gains scale with the samples per bin', () => {
    const big = traceGains(512, 288, 1);
    const small = traceGains(256, 144, 1);
    expect(small.wave).toBeCloseTo(big.wave * 2);
    expect(small.vec).toBeCloseTo(big.vec * 4);
    // a flat field (every sample of a column in one bin) saturates the waveform
    expect(1 - Math.exp(-288 * big.wave)).toBeGreaterThan(0.99);
    expect(traceGains(512, 288, 2).wave).toBeCloseTo(big.wave * 2);
  });

  it('a picture is fitted whole into its box, centred', () => {
    // 16:9 into a square box: full width, bars above and below
    expect(containRect(1920, 1080, 400, 400)).toEqual({ x: 0, y: 87.5, w: 400, h: 225 });
    // portrait into a wide box: full height, bars left and right
    const p = containRect(1080, 1920, 800, 400);
    expect(p.h).toBe(400);
    expect(p.x + p.w / 2).toBeCloseTo(400);
    // nothing to fit yet (no frame, or a box that has not been laid out)
    expect(containRect(0, 1080, 400, 400)).toEqual({ x: 0, y: 0, w: 0, h: 0 });
    expect(containRect(1920, 1080, 0, 400)).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });
});

describe('NDI frames for the scopes', () => {
  const frame = (width: number, height: number, stride: number): Uint8Array => {
    const d = new Uint8Array(stride * height).fill(99); // 99 = padding that must never be read as picture
    for (let y = 0; y < height; y++) for (let x = 0; x < width * 4; x++) d[y * stride + x] = y * 10 + (x % 4);
    return d;
  };

  it('a frame without row padding is used as it is', () => {
    const d = frame(3, 2, 12);
    expect(packRgba(d, 3, 2, 12)).toBe(d);
  });

  it('row padding is dropped', () => {
    const out = packRgba(frame(3, 2, 16), 3, 2, 16);
    expect(out).toHaveLength(3 * 2 * 4);
    expect([...out]).toEqual([0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 10, 11, 12, 13, 10, 11, 12, 13, 10, 11, 12, 13]);
  });

  it('a buffer longer than the picture is cut to the picture', () => {
    const d = new Uint8Array(3 * 2 * 4 + 8);
    expect(packRgba(d, 3, 2, 12)).toHaveLength(24);
  });

  it('a frame that does not hold its picture gives nothing to analyse', () => {
    expect(packRgba(new Uint8Array(10), 3, 2, 12)).toHaveLength(0);
    expect(packRgba(new Uint8Array(24), 3, 2, 8)).toHaveLength(0); // stride narrower than a row
    expect(packRgba(new Uint8Array(0), 0, 0, 0)).toHaveLength(0);
  });
});
