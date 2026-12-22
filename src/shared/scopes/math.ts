/**
 * Colour scopes maths (pure; no DOM, no WebGL): what the Scopes page measures and draws. Shared with
 * SHOTZ, where these scopes were first built.
 *
 * Pictures reach the app as 8-bit full-range RGB (the NDI runtime and the browser's video decoder both
 * convert the camera's video levels to 0…255), so 0 % is video black and 100 % video white; anything a
 * camera puts below black or above white was clipped before the app saw it.
 *
 * Every measure follows ITU-R BT.709 (HD):
 * - luma Y = 0.2126 R + 0.7152 G + 0.0722 B (of the gamma-encoded values, as a waveform monitor shows it);
 * - colour difference Cb = (B − Y) / 1.8556, Cr = (R − Y) / 1.5748, each −0.5 … +0.5;
 * - the vectorscope draws Cb to the right and Cr up, so red sits near 103°, the skin-tone line at 123°.
 */
import { parseNdiAddress } from '../ndi';
import type { CameraConfig } from '../types';

export type ScopeKind = 'waveform' | 'parade' | 'vectorscope' | 'histogram';
export type PictureOverlay = 'off' | 'zebra' | 'false';

export const KR = 0.2126;
export const KB = 0.0722;
export const KG = 1 - KR - KB;
const CB_DIV = 2 * (1 - KB);
const CR_DIV = 2 * (1 - KR);

/** Luma 0…1 of an R′G′B′ 0…1 colour. */
export function luma(r: number, g: number, b: number): number {
  return KR * r + KG * g + KB * b;
}

/** Colour difference (−0.5…+0.5 each) of an R′G′B′ 0…1 colour. */
export function chroma(r: number, g: number, b: number): { cb: number; cr: number } {
  const y = luma(r, g, b);
  return { cb: (b - y) / CB_DIV, cr: (r - y) / CR_DIV };
}

/** Back from Y / Cb / Cr to R′G′B′ (not clamped). */
export function ycbcrToRgb(y: number, cb: number, cr: number): [number, number, number] {
  const r = y + CR_DIV * cr;
  const b = y + CB_DIV * cb;
  const g = (y - KR * r - KB * b) / KG;
  return [r, g, b];
}

/** Vectorscope angle (degrees counter-clockwise from +Cb, 0…360) and radius (0…≈0.52). */
export function vectorPolar(cb: number, cr: number): { angleDeg: number; radius: number } {
  const a = (Math.atan2(cr, cb) * 180) / Math.PI;
  return { angleDeg: a < 0 ? a + 360 : a, radius: Math.hypot(cb, cr) };
}

/** The skin-tone (flesh, "I") line: most skin of every complexion falls near it. */
export const SKIN_TONE_DEG = 123;

export type BarName = 'R' | 'Mg' | 'B' | 'Cy' | 'G' | 'Yl';

export interface BarTarget {
  name: BarName;
  /** 100 % bar colour, R′G′B′ 0…1. */
  rgb: readonly [number, number, number];
  /** Where the 75 % and the 100 % bar land on the vectorscope (Cb, Cr). */
  at75: { cb: number; cr: number };
  at100: { cb: number; cr: number };
}

const BAR_RGB: readonly [BarName, readonly [number, number, number]][] = [
  ['R', [1, 0, 0]],
  ['Mg', [1, 0, 1]],
  ['B', [0, 0, 1]],
  ['Cy', [0, 1, 1]],
  ['G', [0, 1, 0]],
  ['Yl', [1, 1, 0]],
];

/** The six colour-bar targets of the vectorscope graticule, at 75 % and 100 % amplitude. */
export const BAR_TARGETS: readonly BarTarget[] = BAR_RGB.map(([name, rgb]) => {
  const c = chroma(rgb[0], rgb[1], rgb[2]);
  return { name, rgb, at100: c, at75: { cb: c.cb * 0.75, cr: c.cr * 0.75 } };
});

/** Radius of the vectorscope's circle at zoom 1, in Cb / Cr units: the 100 % targets (radius ≤ 0.596, magenta / green) fit inside. */
export const VECTOR_EXTENT = 0.62;
export const VECTOR_ZOOMS = [1, 2, 4] as const;
export type VectorZoom = (typeof VECTOR_ZOOMS)[number];

/** A Cb / Cr point as a position on the vectorscope, −1…+1 each (outside: off the scope). */
export function vectorPos(cb: number, cr: number, zoom: number): { x: number; y: number } {
  const e = VECTOR_EXTENT / Math.max(1, zoom);
  return { x: cb / e, y: cr / e };
}

// ─── picture overlays ───────────────────────────────────────────────────────

export const ZEBRA_DEFAULT = 95;
export const ZEBRA_MIN = 50;
export const ZEBRA_MAX = 100;

export interface FalseColourBand {
  /** Luma range, % (from inclusive, to exclusive; the last band includes 100). */
  from: number;
  to: number;
  rgb: readonly [number, number, number];
  label: string;
}

/**
 * False colour: the picture in grey, with these luma bands painted (the widely used ARRI-style set for a
 * Rec. 709 picture). Grey card ≈ green, one stop over (typical light skin) ≈ pink.
 */
export const FALSE_COLOUR: readonly FalseColourBand[] = [
  { from: 0, to: 2.5, rgb: [0.55, 0.12, 0.85], label: 'Crushed black' },
  { from: 2.5, to: 4, rgb: [0.1, 0.35, 1], label: 'Just above black' },
  { from: 38, to: 42, rgb: [0.15, 0.8, 0.2], label: '18 % grey' },
  { from: 52, to: 56, rgb: [1, 0.45, 0.7], label: 'One stop over grey (skin)' },
  { from: 97, to: 99, rgb: [1, 0.9, 0.1], label: 'Near white clip' },
  { from: 99, to: 100.01, rgb: [1, 0.1, 0.1], label: 'White clip' },
];

/** The false-colour band a luma (%) falls in, or null (shown grey). */
export function falseColourAt(lumaPct: number): FalseColourBand | null {
  for (const b of FALSE_COLOUR) if (lumaPct >= b.from && lumaPct < b.to) return b;
  return null;
}

// ─── what is analysed ───────────────────────────────────────────────────────

/** A region of the picture, fractions 0…1 from the top left. */
export interface Rect01 {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const FULL: Rect01 = { x: 0, y: 0, w: 1, h: 1 };

/** Sample grid limits: enough for a smooth trace, small enough for 25–30 fps per camera. */
export const MAX_COLS = 512;
export const MAX_ROWS = 288;

/** How many columns × rows of a w × h region are sampled (never more than its pixels). */
export function sampleGrid(w: number, h: number): { cols: number; rows: number } {
  if (!(w > 0) || !(h > 0)) return { cols: 0, rows: 0 };
  return { cols: Math.max(1, Math.min(MAX_COLS, Math.round(w))), rows: Math.max(1, Math.min(MAX_ROWS, Math.round(h))) };
}

/** Accumulation sizes (bins). Shared by the GPU engine and the CPU reference. */
export const WAVE_COLS = 512;
export const PARADE_COLS = 256;
export const LEVELS = 256;
export const VEC_BINS = 512;

/** 0…255 level bin of a 0…1 value. */
export function levelBin(v: number): number {
  return Math.min(255, Math.max(0, Math.floor(v * 255 + 0.5)));
}

// ─── the source and how far to trust it ─────────────────────────────────────

export type SourceKind = 'none' | 'ndi' | 'ndi-proxy' | 'stream' | 'webcam' | 'demo' | 'webui';

export interface SourceQuality {
  kind: SourceKind;
  /** The app receives this source's pixels, so the scopes can read it. */
  scopable: boolean;
  /** Fine for exact levels (the full picture, lightly compressed). */
  exact: boolean;
  /** Short label: 'NDI', 'NDI proxy', 'RTSP', 'Webcam', 'Demo pattern', 'Web UI'. */
  label: string;
  /** The note shown over the scopes, or null. */
  note: string | null;
}

export const APPROX_TAIL = 'good for matching, not for exact levels';

/** What a camera's picture is, whether the scopes can read it, and the note they show for it. */
export function sourceQuality(cam: Pick<CameraConfig, 'videoSource' | 'videoUrl'> | null | undefined): SourceQuality {
  if (!cam) return { kind: 'none', scopable: false, exact: false, label: 'No camera', note: null };
  switch (cam.videoSource) {
    case 'ndi':
      return parseNdiAddress(cam.videoUrl).high
        ? { kind: 'ndi', scopable: true, exact: true, label: 'NDI', note: null }
        : { kind: 'ndi-proxy', scopable: true, exact: false, label: 'NDI proxy', note: `NDI low-bandwidth proxy (≈640 px, more compressed): ${APPROX_TAIL}.` };
    case 'rtsp':
    case 'srt':
      return { kind: 'stream', scopable: true, exact: true, label: cam.videoSource.toUpperCase(), note: null };
    case 'webcam':
      return { kind: 'webcam', scopable: true, exact: true, label: 'Webcam', note: null };
    case 'demo':
      return { kind: 'demo', scopable: true, exact: true, label: 'Demo pattern', note: null };
    case 'webui':
      return {
        kind: 'webui',
        scopable: false,
        exact: false,
        label: 'Web UI',
        note: 'The Web UI source shows the camera’s own page, which the scopes cannot read. Edit this camera and pick NDI, RTSP, SRT or Webcam to scope it.',
      };
  }
}

// ─── readouts ───────────────────────────────────────────────────────────────

/** Four interleaved channels per level: R, G, B, Y (a histogram, counts or fractions). */
export type Hist4 = ArrayLike<number>;

export interface ChannelStats {
  r: number;
  g: number;
  b: number;
  y: number;
}

export interface PictureStats {
  /** Mean of each channel, 0…1. */
  mean: ChannelStats;
  /** Share of samples at level 0 / level 255 (clipped), 0…1. */
  clipLow: ChannelStats;
  clipHigh: ChannelStats;
  /** Total weight of the histogram (0 = nothing analysed). */
  total: number;
}

const CH = ['r', 'g', 'b', 'y'] as const;

/** Means and clipping from a 256-level RGBY histogram (index = level * 4 + channel). */
export function histStats(hist: Hist4): PictureStats {
  const sum = [0, 0, 0, 0];
  const weighted = [0, 0, 0, 0];
  for (let l = 0; l < LEVELS; l++) {
    for (let c = 0; c < 4; c++) {
      const v = hist[l * 4 + c] ?? 0;
      sum[c]! += v;
      weighted[c]! += v * l;
    }
  }
  const out = (f: (c: number) => number): ChannelStats => ({ r: f(0), g: f(1), b: f(2), y: f(3) });
  const at = (l: number) => (c: number) => (sum[c]! > 0 ? (hist[l * 4 + c] ?? 0) / sum[c]! : 0);
  return {
    mean: out((c) => (sum[c]! > 0 ? weighted[c]! / sum[c]! / 255 : 0)),
    clipLow: out(at(0)),
    clipHigh: out(at(255)),
    total: sum[3]!,
  };
}

export interface SpotReading {
  /** 0…1 each. */
  r: number;
  g: number;
  b: number;
  /** Luma %. */
  yPct: number;
  /** Vectorscope angle, degrees. */
  hueDeg: number;
  /** Chroma as % of a fully saturated colour (radius / 0.5). */
  chromaPct: number;
}

export function spotReading(r: number, g: number, b: number): SpotReading {
  const { cb, cr } = chroma(r, g, b);
  const p = vectorPolar(cb, cr);
  return { r, g, b, yPct: luma(r, g, b) * 100, hueDeg: p.angleDeg, chromaPct: (p.radius / 0.5) * 100 };
}

/** '62.4' — a 0…1 value as a percentage with one decimal. */
export function pct(v: number): string {
  return Number.isFinite(v) ? (v * 100).toFixed(1) : '—';
}

/** '+3.1' / '−0.4' — a signed difference of 0…1 values in percentage points. */
export function signedPct(v: number): string {
  if (!Number.isFinite(v)) return '—';
  const s = (v * 100).toFixed(1);
  return v > 0.0005 ? `+${s}` : v < -0.0005 ? `−${s.replace('-', '')}` : '0.0';
}

/** Smallest angle from a to b, degrees (−180…180). */
export function angleDiff(a: number, b: number): number {
  let d = (b - a) % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

export interface MatchHint {
  /** Plain words for the operator, e.g. 'CAM 5 is warmer (R−B +4.2 points)'. */
  text: string;
  /** Rough size, for ordering: 0 none … 1 large. */
  weight: number;
  /** What differs: brightness, red / blue balance, or green / magenta tint. */
  kind: 'luma' | 'warmth' | 'tint';
}

/**
 * What differs between two cameras' pictures (B relative to A), from the whole-picture means: brightness
 * and the red / blue balance (warmth) and green / magenta tint. Only differences over a point are listed.
 */
export function matchHints(a: PictureStats, b: PictureStats, nameA: string, nameB: string): MatchHint[] {
  if (!(a.total > 0) || !(b.total > 0)) return [];
  const hints: MatchHint[] = [];
  const dy = b.mean.y - a.mean.y;
  if (Math.abs(dy) >= 0.01) hints.push({ text: `${nameB} is ${dy > 0 ? 'brighter' : 'darker'} than ${nameA} (luma ${signedPct(dy)} points)`, weight: Math.abs(dy) * 4, kind: 'luma' });
  const warmA = a.mean.r - a.mean.b;
  const warmB = b.mean.r - b.mean.b;
  const dw = warmB - warmA;
  if (Math.abs(dw) >= 0.01) hints.push({ text: `${nameB} is ${dw > 0 ? 'warmer' : 'cooler'} than ${nameA} (R−B ${signedPct(dw)} points)`, weight: Math.abs(dw) * 5, kind: 'warmth' });
  const tintA = a.mean.g - (a.mean.r + a.mean.b) / 2;
  const tintB = b.mean.g - (b.mean.r + b.mean.b) / 2;
  const dt = tintB - tintA;
  if (Math.abs(dt) >= 0.01) hints.push({ text: `${nameB} is ${dt > 0 ? 'greener' : 'more magenta'} than ${nameA} (G ${signedPct(dt)} points)`, weight: Math.abs(dt) * 5, kind: 'tint' });
  return hints.sort((x, y) => y.weight - x.weight);
}

// ─── graticules (positions only; the view draws them) ───────────────────────

export interface LevelLine {
  /** 0…1 from the bottom. */
  at: number;
  label: string;
  major: boolean;
}

/** Waveform / parade lines every 10 %, labelled every 20 % (and 100). */
export function levelLines(): LevelLine[] {
  const out: LevelLine[] = [];
  for (let p = 0; p <= 100; p += 10) out.push({ at: p / 100, label: String(p), major: p % 20 === 0 || p === 100 });
  return out;
}

/** Histogram verticals every 25 %. */
export function histogramLines(): LevelLine[] {
  return [0, 25, 50, 75, 100].map((p) => ({ at: p / 100, label: String(p), major: true }));
}

export interface VectorGraticule {
  /** Circles, radius in scope units (1 = the scope's edge). */
  rings: number[];
  /** Skin-tone line from the centre to this point. */
  skin: { x: number; y: number };
  targets: { name: BarName; at75: { x: number; y: number }; at100: { x: number; y: number } }[];
}

/** The vectorscope graticule at a zoom: rings at 25 / 50 / 75 / 100 % chroma, skin line, bar targets. */
export function vectorGraticule(zoom: number): VectorGraticule {
  const scale = Math.max(1, zoom) / VECTOR_EXTENT;
  const rad = (SKIN_TONE_DEG * Math.PI) / 180;
  return {
    rings: [0.125, 0.25, 0.375, 0.5].map((r) => r * scale),
    skin: { x: Math.cos(rad) * 2, y: Math.sin(rad) * 2 },
    targets: BAR_TARGETS.map((t) => ({ name: t.name, at75: vectorPos(t.at75.cb, t.at75.cr, zoom), at100: vectorPos(t.at100.cb, t.at100.cr, zoom) })),
  };
}
