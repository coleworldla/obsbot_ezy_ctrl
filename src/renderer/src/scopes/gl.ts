/**
 * The GPU scopes engine: ONE WebGL 2 context per window (a detached canvas), shared by every scope view.
 *
 * Per camera ("slot"): each new frame is uploaded once as a texture (RGBA bytes from NDI, or straight from
 * the playing <video> of an RTSP / SRT / demo stream or a webcam), then scattered with one point per sample (a cols × rows grid, nearest pixel, as cpu.ts) and additive
 * blending into half-float targets:
 *   waveform   WAVE_COLS × LEVELS      (column, luma level)
 *   parade     3·PARADE_COLS × LEVELS  (R | G | B thirds)
 *   vectorscope VEC_BINS²              (Cb right, Cr up, at the chosen zoom)
 * The histogram is reduced from those traces (column sums, LEVELS × 1, scaled so flat reads 1), and its
 * maximum into 1 × 1, so the display needs no read-back. Read-backs (histogram 4 KB, spot 1 pixel) are
 * only for the numbers under the scopes, a few times a second.
 *
 * Views draw by rendering into the shared canvas, then drawImage into their own 2D canvas (where the
 * graticule is drawn on top, crisp). Counts are exact to 2048 per bin (half float): far above what one
 * waveform / parade bin can get; a vectorscope bin may saturate, which only shows as full brightness.
 */
import { traceGains } from '../../../shared/scopes/layout';
import { FALSE_COLOUR, LEVELS, PARADE_COLS, VEC_BINS, VECTOR_EXTENT, WAVE_COLS, sampleGrid, type PictureOverlay, type Rect01, type ScopeKind } from '../../../shared/scopes/math';

export type { PictureOverlay, ScopeKind };

/** What the engine needs of a frame: RGBA bytes (NDI), or a playing picture to read from (`image`). */
export interface FrameLike {
  seq: number;
  width: number;
  height: number;
  data: Uint8Array;
  image?: { el: CanvasImageSource; sx: number; sy: number; sw: number; sh: number };
}

export interface AnalyseOptions {
  /** Analysed part of the picture (fractions). */
  rect: Rect01;
  zoom: number;
}

export interface PictureOptions {
  overlay: PictureOverlay;
  /** Zebra level 0…1 of luma. */
  zebra: number;
  /** Wipe position, fraction of the view width (two pictures only). */
  split: number;
  /** Where each picture lands in the view, fractions of the view from the top left. */
  rects: Rect01[];
}

/** The tints of camera A and camera B in overlaid (compare) scopes. */
export const TINT_A: readonly [number, number, number] = [0.3, 0.85, 1];
export const TINT_B: readonly [number, number, number] = [1, 0.55, 0.2];
export const TINT_A_CSS = '#4dd9ff';
export const TINT_B_CSS = '#ff8c33';

const BG = [0.035, 0.04, 0.05] as const;

interface Target {
  tex: WebGLTexture;
  fb: WebGLFramebuffer;
  w: number;
  h: number;
}

interface Slot {
  src: WebGLTexture;
  srcW: number;
  srcH: number;
  /** The frame's region of the texture (fractions). */
  crop: [number, number, number, number];
  seq: number;
  optsKey: string;
  cols: number;
  rows: number;
  wave: Target;
  parade: Target;
  vec: Target;
  hist: Target;
  max: Target;
  spot: Target;
  analysed: boolean;
}

const VS_FULL = `#version 300 es
const vec2 P[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
out vec2 v_uv;
void main() {
  vec2 p = P[gl_VertexID];
  v_uv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const VS_ACCUM = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D u_src;
uniform vec4 u_crop;
uniform ivec2 u_grid;
uniform int u_mode;
uniform vec2 u_target;
uniform float u_ext;
void main() {
  int cols = u_grid.x;
  int i = gl_VertexID % cols;
  int j = gl_VertexID / cols;
  vec2 uv = u_crop.xy + (vec2(float(i), float(j)) + 0.5) / vec2(u_grid) * u_crop.zw;
  ivec2 ts = textureSize(u_src, 0);
  ivec2 t = clamp(ivec2(floor(uv * vec2(ts))), ivec2(0), ts - 1);
  vec3 c = texelFetch(u_src, t, 0).rgb;
  float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float fx = (float(i) + 0.5) / float(cols);
  vec2 px;
  gl_PointSize = 1.0;
  if (u_mode == 0) {
    px = vec2(floor(fx * ${WAVE_COLS}.0) + 0.5, floor(y * 255.0 + 0.5) + 0.5);
  } else if (u_mode == 1) {
    int ch = gl_InstanceID;
    float v = ch == 0 ? c.r : (ch == 1 ? c.g : c.b);
    px = vec2(float(ch) * ${PARADE_COLS}.0 + floor(fx * ${PARADE_COLS}.0) + 0.5, floor(v * 255.0 + 0.5) + 0.5);
  } else {
    vec2 n = vec2((c.b - y) / 1.8556, (c.r - y) / 1.5748) / u_ext;
    if (n.x < -1.0 || n.y < -1.0 || n.x >= 1.0 || n.y >= 1.0) {
      gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
      return;
    }
    px = floor((n + 1.0) * 0.5 * ${VEC_BINS}.0) + 0.5;
  }
  gl_Position = vec4(px / u_target * 2.0 - 1.0, 0.0, 1.0);
}`;

const FS_ONE = `#version 300 es
precision highp float;
out vec4 o;
void main() { o = vec4(1.0, 0.0, 0.0, 1.0); }`;

const FS_HIST = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D u_wave;
uniform highp sampler2D u_parade;
uniform float u_scale;
out vec4 o;
void main() {
  int l = int(gl_FragCoord.x);
  float y = 0.0;
  for (int c = 0; c < ${WAVE_COLS}; c++) y += texelFetch(u_wave, ivec2(c, l), 0).r;
  vec3 rgb = vec3(0.0);
  for (int c = 0; c < ${PARADE_COLS}; c++) {
    rgb.r += texelFetch(u_parade, ivec2(c, l), 0).r;
    rgb.g += texelFetch(u_parade, ivec2(${PARADE_COLS} + c, l), 0).r;
    rgb.b += texelFetch(u_parade, ivec2(${2 * PARADE_COLS} + c, l), 0).r;
  }
  o = vec4(rgb, y) * u_scale;
}`;

/** Max over levels 1…254 (clipped extremes would flatten the rest): x = R/G/B together, y = luma. */
const FS_MAX = `#version 300 es
precision highp float;
uniform highp sampler2D u_hist;
out vec4 o;
void main() {
  float m = 0.0;
  float my = 0.0;
  for (int l = 1; l < ${LEVELS - 1}; l++) {
    vec4 h = texelFetch(u_hist, ivec2(l, 0), 0);
    m = max(m, max(h.r, max(h.g, h.b)));
    my = max(my, h.a);
  }
  o = vec4(m, my, 0.0, 1.0);
}`;

const FS_SPOT = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D u_src;
uniform vec2 u_at;
uniform int u_step;
out vec4 o;
void main() {
  ivec2 ts = textureSize(u_src, 0);
  ivec2 c = ivec2(floor(u_at * vec2(ts)));
  vec3 s = vec3(0.0);
  for (int dy = -2; dy <= 2; dy++)
    for (int dx = -2; dx <= 2; dx++) s += texelFetch(u_src, clamp(c + ivec2(dx, dy) * u_step, ivec2(0), ts - 1), 0).rgb;
  o = vec4(s / 25.0, 1.0);
}`;

const vec3 = (v: readonly number[]): string => `vec3(${v.map((x) => x.toFixed(4)).join(', ')})`;

const FS_TRACE = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D u_a;
uniform highp sampler2D u_b;
uniform int u_n;
uniform int u_kind;
uniform float u_gainA;
uniform float u_gainB;
uniform float u_ext;
in vec2 v_uv;
out vec4 o;
/** Counts at uv; the vectorscope gets a small 3 × 3 blur, so a flat colour (one bin) still reads as a dot. */
float counts(highp sampler2D s, vec2 uv) {
  if (u_kind != 2) return texture(s, uv).r;
  vec2 t = 1.0 / vec2(textureSize(s, 0));
  float v = 0.0;
  for (int dy = -1; dy <= 1; dy++)
    for (int dx = -1; dx <= 1; dx++) v += (dx == 0 ? 2.0 : 1.0) * (dy == 0 ? 2.0 : 1.0) * texture(s, uv + vec2(float(dx), float(dy)) * t).r;
  return v / 16.0;
}
void main() {
  vec3 bg = ${vec3(BG)};
  vec2 p = v_uv * 2.0 - 1.0;
  if (u_kind == 2 && length(p) > 1.0) bg *= 0.6;
  float ia = 1.0 - exp(-counts(u_a, v_uv) * u_gainA);
  vec3 col;
  if (u_n == 2) {
    float ib = 1.0 - exp(-counts(u_b, v_uv) * u_gainB);
    col = ${vec3(TINT_A)} * ia + ${vec3(TINT_B)} * ib;
  } else if (u_kind == 0) {
    col = vec3(0.45, 1.0, 0.62) * ia + vec3(ia * ia * 0.35);
  } else if (u_kind == 1) {
    int ch = int(v_uv.x * 3.0);
    vec3 t = ch == 0 ? vec3(1.0, 0.32, 0.32) : (ch == 1 ? vec3(0.32, 1.0, 0.38) : vec3(0.38, 0.58, 1.0));
    col = t * ia + vec3(ia * ia * 0.3);
  } else {
    vec2 cbcr = p * u_ext;
    float Y = 0.55;
    vec3 rgb = vec3(Y + 1.5748 * cbcr.y, 0.0, Y + 1.8556 * cbcr.x);
    rgb.g = (Y - 0.2126 * rgb.r - 0.0722 * rgb.b) / 0.7152;
    rgb = clamp(rgb, 0.0, 1.0);
    float sat = clamp(length(cbcr) * 8.0, 0.0, 1.0);
    vec3 hue = mix(vec3(0.9), rgb / max(max(rgb.r, max(rgb.g, rgb.b)), 0.001), sat);
    col = hue * ia + vec3(ia * ia * 0.25);
  }
  o = vec4(bg + col, 1.0);
}`;

const FS_HISTO = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D u_hA;
uniform highp sampler2D u_mA;
uniform highp sampler2D u_hB;
uniform highp sampler2D u_mB;
uniform int u_n;
in vec2 v_uv;
out vec4 o;
void main() {
  int l = clamp(int(v_uv.x * ${LEVELS}.0), 0, ${LEVELS - 1});
  float y = v_uv.y * 1.05;
  vec3 col = ${vec3(BG)};
  vec4 h = texelFetch(u_hA, ivec2(l, 0), 0);
  vec4 m = texelFetch(u_mA, ivec2(0, 0), 0);
  if (u_n == 2) {
    vec4 hb = texelFetch(u_hB, ivec2(l, 0), 0);
    vec4 mb = texelFetch(u_mB, ivec2(0, 0), 0);
    if (y < h.a / max(m.y, 1e-6)) col += ${vec3(TINT_A)} * 0.55;
    if (y < hb.a / max(mb.y, 1e-6)) col += ${vec3(TINT_B)} * 0.55;
  } else {
    vec3 rgb = h.rgb / max(m.x, 1e-6);
    if (y < h.a / max(m.y, 1e-6)) col += vec3(0.17);
    col += vec3(y < rgb.r ? 0.7 : 0.0, y < rgb.g ? 0.62 : 0.0, y < rgb.b ? 0.85 : 0.0);
  }
  o = vec4(col, 1.0);
}`;

const BANDS = FALSE_COLOUR.length;
const FS_PICTURE = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D u_a;
uniform highp sampler2D u_b;
uniform int u_n;
uniform vec4 u_cropA;
uniform vec4 u_cropB;
uniform vec4 u_rectA;
uniform vec4 u_rectB;
uniform float u_split;
uniform int u_overlay;
uniform float u_zebra;
uniform vec2 u_band[${BANDS}];
uniform vec3 u_bandRgb[${BANDS}];
in vec2 v_uv;
out vec4 o;
void main() {
  vec2 p = vec2(v_uv.x, 1.0 - v_uv.y);
  bool useB = u_n == 2 && p.x >= u_split;
  vec4 rect = useB ? u_rectB : u_rectA;
  vec4 crop = useB ? u_cropB : u_cropA;
  if (rect.z <= 0.0 || rect.w <= 0.0) {
    o = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }
  vec2 q = (p - rect.xy) / rect.zw;
  if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) {
    o = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }
  vec2 uv = crop.xy + q * crop.zw;
  vec3 c = useB ? textureLod(u_b, uv, 0.0).rgb : textureLod(u_a, uv, 0.0).rgb;
  float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
  if (u_overlay == 2) {
    vec3 g = vec3(y);
    for (int k = 0; k < ${BANDS}; k++) if (y >= u_band[k].x && y < u_band[k].y) g = u_bandRgb[k];
    c = g;
  } else if (u_overlay == 1 && y >= u_zebra) {
    if (mod(gl_FragCoord.x + gl_FragCoord.y, 10.0) < 4.0) c = vec3(0.06);
  }
  o = vec4(c, 1.0);
}`;

class Program {
  readonly p: WebGLProgram;
  private readonly loc = new Map<string, WebGLUniformLocation | null>();
  constructor(
    private readonly gl: WebGL2RenderingContext,
    vs: string,
    fs: string,
    name: string,
  ) {
    const sh = (type: number, src: string): WebGLShader => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(`scopes shader ${name}: ${gl.getShaderInfoLog(s) ?? 'compile failed'}`);
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`scopes program ${name}: ${gl.getProgramInfoLog(p) ?? 'link failed'}`);
    this.p = p;
  }
  u(name: string): WebGLUniformLocation | null {
    if (!this.loc.has(name)) this.loc.set(name, this.gl.getUniformLocation(this.p, name));
    return this.loc.get(name) ?? null;
  }
}

/** The pixel size of an image source (a playing video, an ImageBitmap, a canvas…). */
export function sourceSize(el: CanvasImageSource): { w: number; h: number } {
  const v = el as Partial<HTMLVideoElement & HTMLImageElement & { displayWidth: number; displayHeight: number }>;
  if (typeof v.videoWidth === 'number' && v.videoWidth > 0) return { w: v.videoWidth, h: v.videoHeight ?? 0 };
  if (typeof v.naturalWidth === 'number' && v.naturalWidth > 0) return { w: v.naturalWidth, h: v.naturalHeight ?? 0 };
  if (typeof v.displayWidth === 'number' && v.displayWidth > 0) return { w: v.displayWidth, h: v.displayHeight ?? 0 };
  const c = el as { width?: unknown; height?: unknown };
  return { w: typeof c.width === 'number' ? c.width : 0, h: typeof c.height === 'number' ? c.height : 0 };
}

/** The frame's region of its source, in source pixels. */
export function frameRegion(f: FrameLike): { w: number; h: number; crop: [number, number, number, number]; srcW: number; srcH: number } | null {
  if (f.image) {
    const s = sourceSize(f.image.el);
    if (!(s.w > 0) || !(s.h > 0)) return null;
    const i = f.image;
    return { w: i.sw, h: i.sh, crop: [i.sx / s.w, i.sy / s.h, i.sw / s.w, i.sh / s.h], srcW: s.w, srcH: s.h };
  }
  if (!(f.width > 0) || !(f.height > 0) || f.data.length < f.width * f.height * 4) return null;
  return { w: f.width, h: f.height, crop: [0, 0, 1, 1], srcW: f.width, srcH: f.height };
}

export class GlScopes {
  readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly accum: Program;
  private readonly hist: Program;
  private readonly max: Program;
  private readonly spot: Program;
  private readonly trace: Program;
  private readonly histo: Program;
  private readonly picture: Program;
  private readonly slots = new Map<string, Slot>();
  private readonly vao: WebGLVertexArrayObject;
  private readonly blank: WebGLTexture;
  lost = false;
  /** Analyses and draws done (diagnostics). */
  analyses = 0;
  draws = 0;

  /** A working engine, or why there is none (plain words). */
  static create(): GlScopes | { error: string } {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 360;
      const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
      if (!gl) return { error: 'Scopes need WebGL 2, which this computer’s graphics driver does not offer.' };
      if (!gl.getExtension('EXT_color_buffer_float')) return { error: 'Scopes need float render targets (EXT_color_buffer_float), which this graphics driver does not offer.' };
      return new GlScopes(canvas, gl);
    } catch (err) {
      return { error: `Scopes could not start the GPU: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  private constructor(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext) {
    this.canvas = canvas;
    this.gl = gl;
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.lost = true;
    });
    this.accum = new Program(gl, VS_ACCUM, FS_ONE, 'accumulate');
    this.hist = new Program(gl, VS_FULL, FS_HIST, 'histogram');
    this.max = new Program(gl, VS_FULL, FS_MAX, 'max');
    this.spot = new Program(gl, VS_FULL, FS_SPOT, 'spot');
    this.trace = new Program(gl, VS_FULL, FS_TRACE, 'trace');
    this.histo = new Program(gl, VS_FULL, FS_HISTO, 'histogram view');
    this.picture = new Program(gl, VS_FULL, FS_PICTURE, 'picture');
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    this.blank = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.blank);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
  }

  // ─── resources ────────────────────────────────────────────────────────────

  private target(w: number, h: number, format: 'r' | 'rgba'): Target {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, format === 'r' ? gl.R16F : gl.RGBA16F, w, h, 0, format === 'r' ? gl.RED : gl.RGBA, gl.HALF_FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) throw new Error('scopes: a half-float target is not renderable here');
    return { tex, fb, w, h };
  }

  private slot(key: string): Slot {
    let s = this.slots.get(key);
    if (s) return s;
    const gl = this.gl;
    const src = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, src);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    s = {
      src,
      srcW: 0,
      srcH: 0,
      crop: [0, 0, 1, 1],
      seq: -1,
      optsKey: '',
      cols: 0,
      rows: 0,
      wave: this.target(WAVE_COLS, LEVELS, 'r'),
      parade: this.target(3 * PARADE_COLS, LEVELS, 'r'),
      vec: this.target(VEC_BINS, VEC_BINS, 'r'),
      hist: this.target(LEVELS, 1, 'rgba'),
      max: this.target(1, 1, 'rgba'),
      spot: this.target(1, 1, 'rgba'),
      analysed: false,
    };
    this.slots.set(key, s);
    return s;
  }

  release(key: string): void {
    const s = this.slots.get(key);
    if (!s) return;
    this.slots.delete(key);
    const gl = this.gl;
    gl.deleteTexture(s.src);
    for (const t of [s.wave, s.parade, s.vec, s.hist, s.max, s.spot]) {
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fb);
    }
  }

  has(key: string): boolean {
    return this.slots.get(key)?.analysed === true;
  }

  /** The sample grid used for a key's last analysis. */
  grid(key: string): { cols: number; rows: number } | null {
    const s = this.slots.get(key);
    return s?.analysed ? { cols: s.cols, rows: s.rows } : null;
  }

  // ─── analysis ─────────────────────────────────────────────────────────────

  /** Uploads and analyses the frame when it (or the options) changed. True when it did. */
  analyse(key: string, f: FrameLike, opts: AnalyseOptions): boolean {
    if (this.lost) return false;
    const s = this.slot(key);
    const optsKey = `${opts.rect.x},${opts.rect.y},${opts.rect.w},${opts.rect.h},${opts.zoom}`;
    if (s.seq === f.seq && s.optsKey === optsKey && s.analysed) return false;
    const region = frameRegion(f);
    if (!region) return false;
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    if (s.seq !== f.seq || !s.analysed) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, s.src);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      try {
        if (f.image) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, f.image.el as TexImageSource);
        else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, f.width, f.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, f.data);
      } catch {
        // A live-view picture closed meanwhile, or a video between frames: the next frame comes soon.
        return false;
      }
      s.srcW = region.srcW;
      s.srcH = region.srcH;
      s.crop = region.crop;
      s.seq = f.seq;
    }
    const r = opts.rect;
    const c = s.crop;
    const grid = sampleGrid(r.w * region.w, r.h * region.h);
    if (!grid.cols || !grid.rows) return false;
    s.cols = grid.cols;
    s.rows = grid.rows;
    s.optsKey = optsKey;
    const crop: [number, number, number, number] = [c[0] + r.x * c[2], c[1] + r.y * c[3], r.w * c[2], r.h * c[3]];
    const n = grid.cols * grid.rows;

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.SCISSOR_TEST);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(this.accum.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, s.src);
    gl.uniform1i(this.accum.u('u_src'), 0);
    gl.uniform4f(this.accum.u('u_crop'), crop[0], crop[1], crop[2], crop[3]);
    gl.uniform2i(this.accum.u('u_grid'), grid.cols, grid.rows);
    gl.uniform1f(this.accum.u('u_ext'), VECTOR_EXTENT / Math.max(1, opts.zoom));
    const pass = (t: Target, mode: number, instances: number): void => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
      gl.viewport(0, 0, t.w, t.h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1i(this.accum.u('u_mode'), mode);
      gl.uniform2f(this.accum.u('u_target'), t.w, t.h);
      if (instances > 1) gl.drawArraysInstanced(gl.POINTS, 0, n, instances);
      else gl.drawArrays(gl.POINTS, 0, n);
    };
    pass(s.wave, 0, 1);
    pass(s.parade, 1, 3);
    pass(s.vec, 2, 1);
    gl.disable(gl.BLEND);

    // Histogram from the traces, then its maximum.
    gl.useProgram(this.hist.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, s.hist.fb);
    gl.viewport(0, 0, LEVELS, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, s.wave.tex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, s.parade.tex);
    gl.uniform1i(this.hist.u('u_wave'), 0);
    gl.uniform1i(this.hist.u('u_parade'), 1);
    gl.uniform1f(this.hist.u('u_scale'), LEVELS / n);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.useProgram(this.max.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, s.max.fb);
    gl.viewport(0, 0, 1, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, s.hist.tex);
    gl.uniform1i(this.max.u('u_hist'), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    s.analysed = true;
    this.analyses++;
    return true;
  }

  // ─── read-backs ───────────────────────────────────────────────────────────

  private readTarget(t: Target): Float32Array {
    const gl = this.gl;
    const out = new Float32Array(t.w * t.h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    gl.readPixels(0, 0, t.w, t.h, gl.RGBA, gl.FLOAT, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return out;
  }

  /** The histogram (index level * 4 + R, G, B, Y), flat = 1 per level. */
  readHistogram(key: string): Float32Array | null {
    const s = this.slots.get(key);
    if (!s?.analysed || this.lost) return null;
    return this.readTarget(s.hist);
  }

  /** The vectorscope accumulation (index y * VEC_BINS + x), for tests. */
  readVectorscope(key: string): Float32Array | null {
    const s = this.slots.get(key);
    if (!s?.analysed || this.lost) return null;
    const rgba = this.readTarget(s.vec);
    const out = new Float32Array(VEC_BINS * VEC_BINS);
    for (let i = 0; i < out.length; i++) out[i] = rgba[i * 4] ?? 0;
    return out;
  }

  /** Mean colour (0…1) of a small box around a point of the picture (fractions of the frame). */
  readSpot(key: string, at: { x: number; y: number }): [number, number, number] | null {
    const s = this.slots.get(key);
    if (!s?.analysed || this.lost) return null;
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    gl.disable(gl.BLEND);
    gl.useProgram(this.spot.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, s.spot.fb);
    gl.viewport(0, 0, 1, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, s.src);
    gl.uniform1i(this.spot.u('u_src'), 0);
    const c = s.crop;
    gl.uniform2f(this.spot.u('u_at'), c[0] + Math.min(1, Math.max(0, at.x)) * c[2], c[1] + Math.min(1, Math.max(0, at.y)) * c[3]);
    // The 5 × 5 box spans about 1.5 % of the picture's width.
    gl.uniform1i(this.spot.u('u_step'), Math.max(1, Math.round((s.srcW * c[2] * 0.015) / 4)));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const px = this.readTarget(s.spot);
    return [px[0] ?? 0, px[1] ?? 0, px[2] ?? 0];
  }

  // ─── drawing ──────────────────────────────────────────────────────────────

  /** Grow the shared canvas to at least w × h (never shrink: resizing reallocates). */
  private fit(w: number, h: number): void {
    if (this.canvas.width >= w && this.canvas.height >= h) return;
    this.canvas.width = Math.max(this.canvas.width, Math.ceil(w / 64) * 64);
    this.canvas.height = Math.max(this.canvas.height, Math.ceil(h / 64) * 64);
  }

  /** Renders into the shared canvas's bottom-left w × h, then copies it into `out`. */
  private render(out: CanvasRenderingContext2D, draw: (glH: number) => void): void {
    const w = out.canvas.width;
    const h = out.canvas.height;
    if (!(w > 0) || !(h > 0) || this.lost) return;
    this.fit(w, h);
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.BLEND);
    gl.viewport(0, 0, w, h);
    gl.clearColor(BG[0], BG[1], BG[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    draw(this.canvas.height);
    out.drawImage(this.canvas, 0, this.canvas.height - h, w, h, 0, 0, w, h);
    this.draws++;
  }

  private bind(unit: number, tex: WebGLTexture | null): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex ?? this.blank);
  }

  /**
   * A scope of one camera, or two overlaid (compare), into `plot` (device px of `out`, from the top left).
   * Cameras not analysed yet draw as an empty scope.
   */
  drawScope(kind: ScopeKind, keys: readonly string[], out: CanvasRenderingContext2D, plot: Rect01, opts: { brightness: number; zoom: number }): void {
    const analysed = (k: string | undefined): Slot | null => {
      const s = k ? this.slots.get(k) : undefined;
      return s?.analysed ? s : null;
    };
    const a = analysed(keys[0]);
    const two = keys.length > 1;
    const b = two ? analysed(keys[1]) : null;
    const gl = this.gl;
    this.render(out, () => {
      const H = out.canvas.height;
      gl.viewport(Math.round(plot.x), Math.round(H - plot.y - plot.h), Math.round(plot.w), Math.round(plot.h));
      if (!a && !b) {
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(Math.round(plot.x), Math.round(H - plot.y - plot.h), Math.round(plot.w), Math.round(plot.h));
        gl.clearColor(BG[0] * 0.8, BG[1] * 0.8, BG[2] * 0.8, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.disable(gl.SCISSOR_TEST);
        return;
      }
      if (kind === 'histogram') {
        gl.useProgram(this.histo.p);
        this.bind(0, a?.hist.tex ?? null);
        this.bind(1, a?.max.tex ?? null);
        this.bind(2, b?.hist.tex ?? null);
        this.bind(3, b?.max.tex ?? null);
        gl.uniform1i(this.histo.u('u_hA'), 0);
        gl.uniform1i(this.histo.u('u_mA'), 1);
        gl.uniform1i(this.histo.u('u_hB'), 2);
        gl.uniform1i(this.histo.u('u_mB'), 3);
        gl.uniform1i(this.histo.u('u_n'), two ? 2 : 1);
      } else {
        const pick = (s: Slot | null): Target | null => (s ? (kind === 'waveform' ? s.wave : kind === 'parade' ? s.parade : s.vec) : null);
        const gain = (s: Slot | null): number => {
          if (!s) return 0;
          const g = traceGains(s.cols, s.rows, opts.brightness);
          return kind === 'waveform' ? g.wave : kind === 'parade' ? g.parade : g.vec;
        };
        gl.useProgram(this.trace.p);
        this.bind(0, pick(a)?.tex ?? null);
        this.bind(1, pick(b)?.tex ?? null);
        gl.uniform1i(this.trace.u('u_a'), 0);
        gl.uniform1i(this.trace.u('u_b'), 1);
        gl.uniform1i(this.trace.u('u_n'), two ? 2 : 1);
        gl.uniform1i(this.trace.u('u_kind'), kind === 'waveform' ? 0 : kind === 'parade' ? 1 : 2);
        gl.uniform1f(this.trace.u('u_gainA'), gain(a));
        gl.uniform1f(this.trace.u('u_gainB'), gain(b));
        gl.uniform1f(this.trace.u('u_ext'), VECTOR_EXTENT / Math.max(1, opts.zoom));
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    });
  }

  /** The picture (or a wipe of two) with its overlay into all of `out`. */
  drawPicture(keys: readonly string[], out: CanvasRenderingContext2D, opts: PictureOptions): void {
    const gl = this.gl;
    const sa = keys[0] ? this.slots.get(keys[0]) : undefined;
    const sb = keys[1] ? this.slots.get(keys[1]) : undefined;
    this.render(out, () => {
      if (!sa?.analysed && !sb?.analysed) return;
      gl.useProgram(this.picture.p);
      this.bind(0, sa?.analysed ? sa.src : null);
      this.bind(1, sb?.analysed ? sb.src : null);
      gl.uniform1i(this.picture.u('u_a'), 0);
      gl.uniform1i(this.picture.u('u_b'), 1);
      gl.uniform1i(this.picture.u('u_n'), keys.length > 1 ? 2 : 1);
      const crop = (s: Slot | undefined) => (s?.analysed ? s.crop : ([0, 0, 1, 1] as const));
      const ca = crop(sa);
      const cb = crop(sb);
      gl.uniform4f(this.picture.u('u_cropA'), ca[0], ca[1], ca[2], ca[3]);
      gl.uniform4f(this.picture.u('u_cropB'), cb[0], cb[1], cb[2], cb[3]);
      const ra = opts.rects[0] ?? { x: 0, y: 0, w: 1, h: 1 };
      const rb = opts.rects[1] ?? ra;
      // A camera without a picture yet: its side stays black.
      gl.uniform4f(this.picture.u('u_rectA'), ra.x, ra.y, sa?.analysed ? ra.w : 0, sa?.analysed ? ra.h : 0);
      gl.uniform4f(this.picture.u('u_rectB'), rb.x, rb.y, sb?.analysed ? rb.w : 0, sb?.analysed ? rb.h : 0);
      gl.uniform1f(this.picture.u('u_split'), opts.split);
      gl.uniform1i(this.picture.u('u_overlay'), opts.overlay === 'zebra' ? 1 : opts.overlay === 'false' ? 2 : 0);
      gl.uniform1f(this.picture.u('u_zebra'), opts.zebra);
      gl.uniform2fv(this.picture.u('u_band'), FALSE_COLOUR.flatMap((b) => [b.from / 100, b.to / 100]));
      gl.uniform3fv(this.picture.u('u_bandRgb'), FALSE_COLOUR.flatMap((b) => [...b.rgb]));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    });
  }

  dispose(): void {
    for (const k of [...this.slots.keys()]) this.release(k);
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
