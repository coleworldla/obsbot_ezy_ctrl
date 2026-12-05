import { describe, expect, it } from 'vitest';
import {
  angleDiff,
  BAR_TARGETS,
  chroma,
  FALSE_COLOUR,
  falseColourAt,
  histStats,
  levelBin,
  luma,
  matchHints,
  sampleGrid,
  signedPct,
  SKIN_TONE_DEG,
  sourceQuality,
  spotReading,
  vectorGraticule,
  vectorPolar,
  vectorPos,
  VECTOR_EXTENT,
  ycbcrToRgb,
  type PictureStats,
} from '../src/shared/scopes/math';

describe('Rec. 709 maths', () => {
  it('luma weights sum to 1 and white is 100 %', () => {
    expect(luma(1, 1, 1)).toBeCloseTo(1, 12);
    expect(luma(0, 0, 0)).toBe(0);
    expect(luma(1, 0, 0)).toBeCloseTo(0.2126, 6);
    expect(luma(0, 1, 0)).toBeCloseTo(0.7152, 6);
  });

  it('greys have no colour difference; primaries reach ±0.5', () => {
    for (const v of [0, 0.18, 0.5, 1]) {
      const c = chroma(v, v, v);
      expect(c.cb).toBeCloseTo(0, 12);
      expect(c.cr).toBeCloseTo(0, 12);
    }
    expect(chroma(1, 0, 0).cr).toBeCloseTo(0.5, 6);
    expect(chroma(0, 0, 1).cb).toBeCloseTo(0.5, 6);
    expect(chroma(0, 1, 1).cr).toBeCloseTo(-0.5, 6);
    expect(chroma(1, 1, 0).cb).toBeCloseTo(-0.5, 6);
  });

  it('YCbCr round-trips', () => {
    for (const rgb of [
      [0.2, 0.5, 0.9],
      [1, 0, 0],
      [0.75, 0.75, 0],
    ] as const) {
      const y = luma(rgb[0], rgb[1], rgb[2]);
      const c = chroma(rgb[0], rgb[1], rgb[2]);
      const back = ycbcrToRgb(y, c.cb, c.cr);
      back.forEach((v, i) => expect(v).toBeCloseTo(rgb[i]!, 10));
    }
  });

  it('places the bars where a Rec. 709 vectorscope does', () => {
    const angle = (n: string) => vectorPolar(BAR_TARGETS.find((t) => t.name === n)!.at100.cb, BAR_TARGETS.find((t) => t.name === n)!.at100.cr).angleDeg;
    expect(angle('R')).toBeCloseTo(102.9, 0);
    expect(angle('B')).toBeCloseTo(354.8, 0);
    expect(angle('Yl')).toBeCloseTo(174.8, 0);
    expect(angle('Cy')).toBeCloseTo(282.9, 0);
    // the skin line sits between red and yellow
    expect(SKIN_TONE_DEG).toBeGreaterThan(angle('R'));
    expect(SKIN_TONE_DEG).toBeLessThan(angle('Yl'));
    for (const t of BAR_TARGETS) {
      expect(Math.hypot(t.at75.cb, t.at75.cr)).toBeCloseTo(Math.hypot(t.at100.cb, t.at100.cr) * 0.75, 10);
      // every 100 % target fits inside the scope at zoom 1
      expect(Math.hypot(t.at100.cb, t.at100.cr)).toBeLessThan(VECTOR_EXTENT);
    }
  });

  it('maps chroma to scope positions by zoom', () => {
    expect(vectorPos(VECTOR_EXTENT, 0, 1)).toEqual({ x: 1, y: 0 });
    expect(vectorPos(VECTOR_EXTENT / 4, 0, 4).x).toBeCloseTo(1, 10);
    const g = vectorGraticule(1);
    expect(g.targets).toHaveLength(6);
    expect(g.rings.at(-1)).toBeCloseTo(0.5 / VECTOR_EXTENT, 10);
    expect(Math.atan2(g.skin.y, g.skin.x) * (180 / Math.PI)).toBeCloseTo(SKIN_TONE_DEG, 6);
  });

  it('level bins round to the nearest 8-bit code', () => {
    expect(levelBin(0)).toBe(0);
    expect(levelBin(1)).toBe(255);
    expect(levelBin(191 / 255)).toBe(191);
    expect(levelBin(-1)).toBe(0);
    expect(levelBin(2)).toBe(255);
  });

  it('angle differences wrap', () => {
    expect(angleDiff(350, 10)).toBeCloseTo(20);
    expect(angleDiff(10, 350)).toBeCloseTo(-20);
    expect(angleDiff(100, 280)).toBeCloseTo(180);
  });
});

describe('false colour and zebra', () => {
  it('bands do not overlap and cover the clip', () => {
    for (let i = 1; i < FALSE_COLOUR.length; i++) expect(FALSE_COLOUR[i]!.from).toBeGreaterThanOrEqual(FALSE_COLOUR[i - 1]!.to);
    expect(falseColourAt(100)?.label).toBe('White clip');
    expect(falseColourAt(0)?.label).toBe('Crushed black');
    expect(falseColourAt(40)?.label).toBe('18 % grey');
    expect(falseColourAt(70)).toBeNull();
  });
});

describe('what is analysed', () => {
  it('subsamples big pictures, never upsamples small ones', () => {
    expect(sampleGrid(1920, 1080)).toEqual({ cols: 512, rows: 288 });
    expect(sampleGrid(320, 180)).toEqual({ cols: 320, rows: 180 });
    expect(sampleGrid(0, 100)).toEqual({ cols: 0, rows: 0 });
  });

  it('says which pictures the scopes can read and how far each can be trusted', () => {
    expect(sourceQuality(undefined)).toMatchObject({ kind: 'none', scopable: false });
    expect(sourceQuality(null).kind).toBe('none');
    // NDI comes in as the low-bandwidth proxy unless the source asks for the full stream
    const proxy = sourceQuality({ videoSource: 'ndi', videoUrl: '' });
    expect(proxy).toMatchObject({ kind: 'ndi-proxy', scopable: true, exact: false, label: 'NDI proxy' });
    expect(proxy.note).toContain('good for matching, not for exact levels');
    expect(sourceQuality({ videoSource: 'ndi', videoUrl: 'TAIL 2 (cam)?bandwidth=high' })).toMatchObject({ kind: 'ndi', exact: true, note: null });
    expect(sourceQuality({ videoSource: 'rtsp', videoUrl: 'rtsp://<ip address>:8554/live' })).toMatchObject({ kind: 'stream', scopable: true, label: 'RTSP', note: null });
    expect(sourceQuality({ videoSource: 'srt', videoUrl: '' })).toMatchObject({ kind: 'stream', scopable: true, label: 'SRT' });
    expect(sourceQuality({ videoSource: 'webcam', videoUrl: 'device' })).toMatchObject({ kind: 'webcam', scopable: true });
    expect(sourceQuality({ videoSource: 'demo', videoUrl: '' })).toMatchObject({ kind: 'demo', scopable: true });
    // the camera's own web page is drawn by a webview: no pixels reach the app
    const web = sourceQuality({ videoSource: 'webui', videoUrl: '' });
    expect(web).toMatchObject({ kind: 'webui', scopable: false });
    expect(web.note).toContain('cannot read');
  });
});

describe('readouts', () => {
  const hist = (fill: (level: number, ch: number) => number): Float32Array => {
    const h = new Float32Array(256 * 4);
    for (let l = 0; l < 256; l++) for (let c = 0; c < 4; c++) h[l * 4 + c] = fill(l, c);
    return h;
  };

  it('means and clipping from a histogram', () => {
    // half the samples at 0, half at 255 in every channel
    const s = histStats(hist((l) => (l === 0 || l === 255 ? 10 : 0)));
    expect(s.mean.y).toBeCloseTo(0.5, 6);
    expect(s.clipLow.r).toBeCloseTo(0.5, 6);
    expect(s.clipHigh.b).toBeCloseTo(0.5, 6);
    expect(s.total).toBe(20);
    const mid = histStats(hist((l, c) => (l === (c === 0 ? 200 : 100) ? 1 : 0)));
    expect(mid.mean.r).toBeCloseTo(200 / 255, 6);
    expect(mid.mean.g).toBeCloseTo(100 / 255, 6);
    expect(mid.clipHigh.r).toBe(0);
    expect(histStats(new Float32Array(1024)).total).toBe(0);
  });

  it('spot readings', () => {
    const grey = spotReading(0.5, 0.5, 0.5);
    expect(grey.yPct).toBeCloseTo(50, 6);
    expect(grey.chromaPct).toBeCloseTo(0, 6);
    const red = spotReading(1, 0, 0);
    expect(red.hueDeg).toBeCloseTo(102.9, 0);
    expect(red.chromaPct).toBeGreaterThan(100);
  });

  it('signed differences in points', () => {
    expect(signedPct(0.031)).toBe('+3.1');
    expect(signedPct(-0.004)).toBe('−0.4');
    expect(signedPct(0)).toBe('0.0');
  });

  it('match hints name warmth, tint and brightness differences', () => {
    const stats = (r: number, g: number, b: number, y: number): PictureStats => ({
      mean: { r, g, b, y },
      clipLow: { r: 0, g: 0, b: 0, y: 0 },
      clipHigh: { r: 0, g: 0, b: 0, y: 0 },
      total: 1,
    });
    const a = stats(0.5, 0.5, 0.5, 0.5);
    expect(matchHints(a, a, 'CAM 1', 'CAM 3')).toEqual([]);
    const warm = matchHints(a, stats(0.56, 0.5, 0.46, 0.5), 'CAM 1', 'CAM 3');
    expect(warm[0]?.text).toBe('CAM 3 is warmer than CAM 1 (R−B +10.0 points)');
    const darker = matchHints(a, stats(0.4, 0.4, 0.4, 0.4), 'CAM 1', 'CAM 3');
    expect(darker.map((h) => h.text)).toContain('CAM 3 is darker than CAM 1 (luma −10.0 points)');
    const green = matchHints(a, stats(0.48, 0.56, 0.48, 0.5), 'A', 'B');
    expect(green.some((h) => h.text.startsWith('B is greener than A'))).toBe(true);
    // each hint says what kind of difference it is, so a view can keep them in fixed places
    expect(warm[0]?.kind).toBe('warmth');
    expect(darker.find((h) => h.text.includes('darker'))?.kind).toBe('luma');
    expect(green.find((h) => h.text.includes('greener'))?.kind).toBe('tint');
    expect(matchHints(a, { ...a, total: 0 }, 'A', 'B')).toEqual([]);
  });
});
