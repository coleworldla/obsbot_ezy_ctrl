/**
 * Graticules, labels and markers drawn with the 2D canvas over the GPU trace (crisp at any size). Where
 * each plot sits inside its canvas is in shared/scopes/layout.
 */
import { levelY } from '../../../shared/scopes/layout';
import { histogramLines, LEVELS, levelLines, vectorGraticule, vectorPos, type Rect01, type ScopeKind } from '../../../shared/scopes/math';

const LINE = 'rgba(255,255,255,0.16)';
const LINE_MAJOR = 'rgba(255,255,255,0.28)';
const LABEL = 'rgba(220,228,236,0.75)';

export interface Marker {
  colour: string;
  /** Spot luma 0…1 (waveform tick) and colour difference (vectorscope cross). */
  y: number;
  cb: number;
  cr: number;
}

export function drawGraticule(ctx: CanvasRenderingContext2D, kind: ScopeKind, plot: Rect01, dpr: number, zoom: number, markers: readonly Marker[] = []): void {
  ctx.save();
  ctx.lineWidth = Math.max(1, dpr);
  ctx.font = `${10 * dpr}px ui-monospace, Consolas, monospace`;
  ctx.textBaseline = 'middle';
  if (kind === 'waveform' || kind === 'parade') {
    for (const l of levelLines()) {
      const y = Math.round(levelY(plot, l.at)) + 0.5;
      ctx.strokeStyle = l.major ? LINE_MAJOR : LINE;
      ctx.beginPath();
      ctx.moveTo(plot.x, y);
      ctx.lineTo(plot.x + plot.w, y);
      ctx.stroke();
      if (l.major) {
        ctx.fillStyle = LABEL;
        ctx.textAlign = 'right';
        ctx.fillText(l.label, plot.x - 4 * dpr, y);
      }
    }
    if (kind === 'parade') {
      ctx.strokeStyle = LINE_MAJOR;
      for (const t of [1 / 3, 2 / 3]) {
        const x = Math.round(plot.x + plot.w * t) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, plot.y);
        ctx.lineTo(x, plot.y + plot.h);
        ctx.stroke();
      }
      ctx.textAlign = 'left';
      (['R', 'G', 'B'] as const).forEach((c, i) => {
        ctx.fillStyle = c === 'R' ? '#ff7676' : c === 'G' ? '#7cff86' : '#86a8ff';
        ctx.fillText(c, plot.x + (plot.w / 3) * i + 4 * dpr, plot.y + 8 * dpr);
      });
    }
    for (const m of markers) {
      const y = levelY(plot, m.y);
      ctx.strokeStyle = m.colour;
      ctx.lineWidth = 2 * dpr;
      ctx.beginPath();
      ctx.moveTo(plot.x + plot.w - 10 * dpr, y);
      ctx.lineTo(plot.x + plot.w, y);
      ctx.stroke();
    }
  } else if (kind === 'histogram') {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const l of histogramLines()) {
      const x = Math.round(plot.x + plot.w * ((l.at * (LEVELS - 1) + 0.5) / LEVELS)) + 0.5;
      ctx.strokeStyle = LINE;
      ctx.beginPath();
      ctx.moveTo(x, plot.y);
      ctx.lineTo(x, plot.y + plot.h);
      ctx.stroke();
      ctx.fillStyle = LABEL;
      ctx.fillText(l.label, Math.min(plot.x + plot.w - 8 * dpr, Math.max(plot.x + 8 * dpr, x)), plot.y + plot.h + 2 * dpr);
    }
    for (const m of markers) {
      const x = plot.x + plot.w * ((m.y * (LEVELS - 1) + 0.5) / LEVELS);
      ctx.strokeStyle = m.colour;
      ctx.lineWidth = 2 * dpr;
      ctx.beginPath();
      ctx.moveTo(x, plot.y + plot.h - 10 * dpr);
      ctx.lineTo(x, plot.y + plot.h);
      ctx.stroke();
    }
  } else {
    drawVector(ctx, plot, dpr, zoom, markers);
  }
  ctx.restore();
}

function drawVector(ctx: CanvasRenderingContext2D, plot: Rect01, dpr: number, zoom: number, markers: readonly Marker[]): void {
  const cx = plot.x + plot.w / 2;
  const cy = plot.y + plot.h / 2;
  const R = plot.w / 2;
  const at = (p: { x: number; y: number }): [number, number] => [cx + p.x * R, cy - p.y * R];
  const g = vectorGraticule(zoom);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.clip();
  ctx.strokeStyle = LINE;
  for (const r of g.rings) {
    ctx.beginPath();
    ctx.arc(cx, cy, r * R, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(cx - R, cy);
  ctx.lineTo(cx + R, cy);
  ctx.moveTo(cx, cy - R);
  ctx.lineTo(cx, cy + R);
  ctx.stroke();
  // Skin-tone line.
  ctx.strokeStyle = 'rgba(255,196,150,0.55)';
  ctx.setLineDash([4 * dpr, 3 * dpr]);
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(...at(g.skin));
  ctx.stroke();
  ctx.setLineDash([]);
  // Bar targets: 75 % solid boxes, 100 % dashed boxes (labelled below, outside the clip).
  const box = 5 * dpr;
  for (const t of g.targets) {
    const [x75, y75] = at(t.at75);
    const [x1, y1] = at(t.at100);
    ctx.strokeStyle = 'rgba(255,255,255,0.6)';
    ctx.strokeRect(x75 - box, y75 - box, box * 2, box * 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.setLineDash([2 * dpr, 2 * dpr]);
    ctx.strokeRect(x1 - box, y1 - box, box * 2, box * 2);
    ctx.setLineDash([]);
  }
  for (const m of markers) {
    const [x, y] = at(vectorPos(m.cb, m.cr, zoom));
    ctx.strokeStyle = m.colour;
    ctx.lineWidth = 2 * dpr;
    ctx.beginPath();
    ctx.moveTo(x - 7 * dpr, y);
    ctx.lineTo(x + 7 * dpr, y);
    ctx.moveTo(x, y - 7 * dpr);
    ctx.lineTo(x, y + 7 * dpr);
    ctx.stroke();
  }
  ctx.restore();
  ctx.strokeStyle = LINE_MAJOR;
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.stroke();
  // Target names just outside the 100 % box, away from the centre (only targets on the scope at this zoom).
  ctx.font = `${10 * dpr}px ui-monospace, Consolas, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = LABEL;
  for (const t of g.targets) {
    if (Math.hypot(t.at100.x, t.at100.y) > 1.02) continue;
    const [x1, y1] = at(t.at100);
    const d = Math.hypot(x1 - cx, y1 - cy) || 1;
    ctx.fillText(t.name.toUpperCase(), x1 + ((x1 - cx) / d) * 14 * dpr, y1 + ((y1 - cy) / d) * 14 * dpr);
  }
  if (zoom > 1) {
    ctx.fillStyle = LABEL;
    ctx.font = `${10 * dpr}px ui-monospace, Consolas, monospace`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`×${zoom}`, plot.x + 2 * dpr, plot.y + 2 * dpr);
  }
}

/** Picture overlays: the analysed region (dashed, when trimmed), spot markers, the wipe line. */
export function drawPictureMarks(
  ctx: CanvasRenderingContext2D,
  dpr: number,
  pictures: readonly { rect: Rect01; analysed: Rect01 | null; spot: { x: number; y: number } | null; colour: string; clip?: [number, number] }[],
  split: number | null,
): void {
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  ctx.save();
  ctx.lineWidth = Math.max(1, dpr);
  for (const p of pictures) {
    ctx.save();
    if (p.clip) {
      ctx.beginPath();
      ctx.rect(p.clip[0] * W, 0, (p.clip[1] - p.clip[0]) * W, H);
      ctx.clip();
    }
    const px = p.rect.x * W;
    const py = p.rect.y * H;
    const pw = p.rect.w * W;
    const ph = p.rect.h * H;
    if (p.analysed) {
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.setLineDash([5 * dpr, 4 * dpr]);
      ctx.strokeRect(px + p.analysed.x * pw, py + p.analysed.y * ph, p.analysed.w * pw, p.analysed.h * ph);
      ctx.setLineDash([]);
    }
    if (p.spot) {
      const x = px + p.spot.x * pw;
      const y = py + p.spot.y * ph;
      const r = Math.max(6 * dpr, pw * 0.0075 * 4);
      ctx.strokeStyle = 'rgba(0,0,0,0.8)';
      ctx.lineWidth = 3 * dpr;
      ctx.strokeRect(x - r, y - r, r * 2, r * 2);
      ctx.strokeStyle = p.colour;
      ctx.lineWidth = 1.5 * dpr;
      ctx.strokeRect(x - r, y - r, r * 2, r * 2);
    }
    ctx.restore();
  }
  if (split !== null) {
    const x = Math.round(split * W) + 0.5;
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = Math.max(1, dpr);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    ctx.stroke();
  }
  ctx.restore();
}
