/**
 * The Scopes page: colour scopes of the cameras' pictures, to expose a camera and to match cameras to each
 * other. It takes the place of the stage and the presets; the rack stays, to pick the cameras.
 *
 * - Single: the camera on stage (zebra / false colour, a spot meter) with its waveform, RGB parade,
 *   vectorscope (skin-tone line, 75 % / 100 % targets) and histogram, and the numbers.
 * - Compare: that camera (A) against a second one (B, picked in the rack), side by side with each one's
 *   scopes, or as a wipe of the two pictures over the scopes of both overlaid (A cyan, B orange), and what
 *   differs in plain words.
 * - The colour column: the camera's own exposure, white balance and image settings (the Camera settings
 *   code), for the camera being matched.
 *
 * Everything is computed on the GPU from the pictures the window already has (scopes/runtime.ts, gl.ts).
 */
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { containRect } from '../../../shared/scopes/layout';
import { angleDiff, FALSE_COLOUR, matchHints, pct, signedPct, sourceQuality, VECTOR_ZOOMS, ZEBRA_MAX, ZEBRA_MIN, type MatchHint, type PictureOverlay, type ScopeKind, type VectorZoom } from '../../../shared/scopes/math';
import { camBAfterSelect, SCOPE_KINDS, SCOPE_LABELS, type CompareView, type ScopesMode } from '../../../shared/scopes/settings';
import { isMonitor, type CameraConfig, type CameraStatus } from '../../../shared/types';
import { TINT_A_CSS, TINT_B_CSS } from '../scopes/gl';
import { cameraFrames, useScopeStats, useScopesFailure, useScopeView } from '../scopes/hooks';
import type { ViewKind } from '../scopes/runtime';
import { scopesStore, useScopes } from '../scopes/store';
import { onNdiState } from '../video/ndi';
import { getPlayer } from '../video/player';
import { CameraPanel } from './CameraPanel';

interface Props {
  /** The rack, in its order (CAM 1, CAM 2 …). */
  cameras: CameraConfig[];
  status: Record<string, CameraStatus>;
  /** Camera A: the one on stage. */
  a: CameraConfig;
  /** Camera B of a comparison; null with a single camera in the rack. */
  b: CameraConfig | null;
  onSelect: (id: string) => void;
  onClose: () => void;
}

type Slot = 'A' | 'B';
const TINT: Record<Slot, string> = { A: TINT_A_CSS, B: TINT_B_CSS };

/** Why a camera has no picture for the scopes right now, or null while it has one (or nothing is known yet). */
function useNoPicture(cam: CameraConfig | null): string | null {
  const [why, setWhy] = useState<string | null>(null);
  const id = cam?.id;
  const source = cam?.videoSource;
  useEffect(() => {
    setWhy(null);
    if (!id || !source) return;
    if (source === 'ndi') {
      return onNdiState(id, (s) => setWhy(s.state === 'receiving' ? null : s.state === 'idle' ? 'NDI · starting…' : `NDI · ${s.state.replace('-', ' ')}${s.message ? ` · ${s.message}` : ''}`));
    }
    if (source === 'rtsp' || source === 'srt' || source === 'demo') {
      return getPlayer(id).onStats((s) => setWhy(s.state === 'playing' ? null : s.state === 'reconnecting' ? `Reconnecting · ${s.reason ?? ''}` : s.state === 'error' ? `Video error · ${s.reason ?? ''}` : 'Connecting…'));
    }
    return;
  }, [id, source]);
  return cam && source === 'webui' ? sourceQuality(cam).note : why;
}

// ─── small controls ─────────────────────────────────────────────────────────

function Seg<T extends string | number>({ value, options, onChange, label }: { value: T; options: { v: T; label: string; title?: string; tint?: string }[]; onChange: (v: T) => void; label?: string }) {
  return (
    <span className="scseg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={String(o.v)} className={`b${o.v === value ? ' on' : ''}`} style={o.tint && o.v === value ? { borderColor: o.tint, color: o.tint, background: 'transparent' } : undefined} title={o.title} onClick={() => onChange(o.v)}>
          {o.label}
        </button>
      ))}
    </span>
  );
}

// ─── canvases ───────────────────────────────────────────────────────────────

function ScopeCanvas({ kind, keys }: { kind: ViewKind; keys: readonly string[] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useScopeView(ref, { kind, keys });
  return <canvas ref={ref} className="sccanvas" data-kind={kind} data-cameras={keys.join(',')} />;
}

function ScopeCell({ kind, keys, legend }: { kind: ScopeKind; keys: readonly string[]; legend?: boolean }) {
  return (
    <div className="sccell">
      {/* Its name above the plot, not over it: in a narrow cell a label on the plot hides the graticule's own. */}
      <div className="sccap">
        <span>{SCOPE_LABELS[kind]}</span>
        {legend && (
          <span>
            <b style={{ color: TINT_A_CSS }}>A</b> <b style={{ color: TINT_B_CSS }}>B</b>
          </span>
        )}
      </div>
      <div className="scplot">
        <ScopeCanvas kind={kind} keys={keys} />
      </div>
    </div>
  );
}

/**
 * The picture of one camera (or a wipe of two) with the overlay. Click: spot meter there (on the side of
 * the wipe it falls on); double-click or right-click: spot off. Drag the wipe line to move it.
 */
function Picture({ cams, className }: { cams: readonly CameraConfig[]; className?: string }) {
  const a = cams[0] ?? null;
  const b = cams[1] ?? null;
  const wipe = cams.length > 1;
  const split = useScopes((s) => s.split);
  const [nearLine, setNearLine] = useState(false);
  const whyA = useNoPicture(a);
  const whyB = useNoPicture(b);
  const keys = cams.map((c) => c.id);

  /** The inside of the box (the canvas), in window coordinates. */
  const inner = (el: HTMLElement): { left: number; top: number; w: number; h: number } => {
    const r = el.getBoundingClientRect();
    return { left: r.left + el.clientLeft, top: r.top + el.clientTop, w: el.clientWidth, h: el.clientHeight };
  };
  const pointAt = (e: { clientX: number; clientY: number }, el: HTMLElement): { key: string; x: number; y: number } | null => {
    const r = inner(el);
    if (!(r.w > 0) || !(r.h > 0)) return null;
    const cam = wipe ? ((e.clientX - r.left) / r.w < split ? a : b) : a;
    const f = cam ? cameraFrames.latest(cam.id) : null;
    if (!cam || !f) return null;
    const c = containRect(f.width, f.height, r.w, r.h);
    const x = (e.clientX - r.left - c.x) / c.w;
    const y = (e.clientY - r.top - c.y) / c.h;
    return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { key: cam.id, x, y } : null;
  };
  const onLine = (e: { clientX: number }, el: HTMLElement): boolean => {
    if (!wipe) return false;
    const r = inner(el);
    return Math.abs(e.clientX - r.left - split * r.w) < 10;
  };
  const down = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    if (onLine(e, el)) {
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent): void => {
        const r = inner(el);
        if (r.w > 0) scopesStore.set({ split: (ev.clientX - r.left) / r.w });
      };
      const up = (): void => {
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', up);
        el.removeEventListener('pointercancel', up);
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
      return;
    }
    const p = pointAt(e, el);
    if (p) scopesStore.setSpot(p.key, { x: p.x, y: p.y });
  };
  const clear = (e: ReactMouseEvent<HTMLDivElement>): void => {
    e.preventDefault();
    const p = pointAt(e, e.currentTarget);
    if (p) scopesStore.setSpot(p.key, null);
  };

  return (
    <div
      className={`scpic${nearLine ? ' line' : ''}${className ? ` ${className}` : ''}`}
      onPointerDown={down}
      onPointerMove={(e) => setNearLine(onLine(e, e.currentTarget))}
      onDoubleClick={clear}
      onContextMenu={clear}
      title="Click: spot meter · double-click or right-click: spot off"
    >
      <ScopeCanvas kind="picture" keys={keys} />
      {wipe && (
        <>
          <span className="scslot tl" style={{ color: TINT_A_CSS }}>
            A
          </span>
          <span className="scslot tr" style={{ color: TINT_B_CSS }}>
            B
          </span>
          <div className="scgrip" style={{ left: `${split * 100}%` }} />
        </>
      )}
      {(whyA || whyB) && (
        <div className="scwhy">
          {whyA && (
            <div>
              {wipe ? 'A: ' : ''}
              {whyA}
            </div>
          )}
          {whyB && <div>B: {whyB}</div>}
        </div>
      )}
    </div>
  );
}

// ─── numbers ────────────────────────────────────────────────────────────────

function Readouts({ cam, slot, tint }: { cam: CameraConfig; slot: Slot; tint?: string }) {
  const st = useScopeStats(cam.id);
  const s = st?.stats;
  const sp = st?.spot;
  return (
    <div className="scread mono" data-slot={slot} data-luma={s ? s.mean.y.toFixed(4) : ''} data-r={s ? s.mean.r.toFixed(4) : ''} data-g={s ? s.mean.g.toFixed(4) : ''} data-b={s ? s.mean.b.toFixed(4) : ''}>
      {s && s.total > 0 ? (
        <>
          <div className="scnums">
            <span>
              Luma <b>{pct(s.mean.y)} %</b>
            </span>
            <span title="Share of the picture clipped at white / at black">
              Clip ▲<b className={s.clipHigh.y > 0.005 ? 'hi' : undefined}>{pct(s.clipHigh.y)}</b> ▼<b className={s.clipLow.y > 0.005 ? 'lo' : undefined}>{pct(s.clipLow.y)}</b> %
            </span>
            <span>
              R <b className="r">{pct(s.mean.r)}</b> G <b className="g">{pct(s.mean.g)}</b> B <b className="bl">{pct(s.mean.b)}</b>
            </span>
            <span title="Red minus blue of the whole picture: + warm, − cool">
              R−B <b>{signedPct(s.mean.r - s.mean.b)}</b>
            </span>
          </div>
          <div className="scspot" style={sp && tint ? { color: tint } : undefined}>
            {sp ? (
              <>
                Spot R {Math.round(sp.r * 255)} G {Math.round(sp.g * 255)} B {Math.round(sp.b * 255)} · Y {sp.yPct.toFixed(1)} % · {sp.hueDeg.toFixed(0)}° · chroma {sp.chromaPct.toFixed(1)} %
              </>
            ) : (
              <span className="muted">Click the picture for a spot meter (a grey card, a white shirt, skin)</span>
            )}
          </div>
        </>
      ) : (
        <div>{sourceQuality(cam).scopable ? 'Waiting for a picture…' : 'No picture to read'}</div>
      )}
    </div>
  );
}

function SourceHeader({ cam, index, slot }: { cam: CameraConfig; index: number; slot?: Slot }) {
  const q = sourceQuality(cam);
  return (
    <div className="scsrc" data-kind={q.kind}>
      <div className="scsrcline">
        {slot && (
          <b className="scletter" style={{ color: TINT[slot] }}>
            {slot}
          </b>
        )}
        <span className="mono muted">CAM {index + 1}</span>
        <span className="scname">{cam.name}</span>
        <span className="muted">{q.label}</span>
      </div>
      {q.note && <div className="scnote">{q.note}</div>}
    </div>
  );
}

const HINT_ORDER: readonly MatchHint['kind'][] = ['luma', 'warmth', 'tint'];

function DeltaStrip({ a, b, nameA, nameB }: { a: CameraConfig; b: CameraConfig; nameA: string; nameB: string }) {
  const sa = useScopeStats(a.id);
  const sb = useScopeStats(b.id);
  // Always in the same order (brightness, warmth, tint), so a difference stays in its place while it is adjusted away.
  const hints = sa && sb ? matchHints(sa.stats, sb.stats, nameA, nameB).sort((x, y) => HINT_ORDER.indexOf(x.kind) - HINT_ORDER.indexOf(y.kind)) : [];
  const pa = sa?.spot;
  const pb = sb?.spot;
  return (
    <div className="scdelta">
      <span className="lbl">
        {nameB} vs {nameA}
      </span>
      {!sa || !sb ? (
        <span className="muted">Waiting for both pictures…</span>
      ) : hints.length ? (
        hints.map((h) => (
          <span key={h.kind} className="schint">
            {h.text}
          </span>
        ))
      ) : (
        <span className="schint same">Whole pictures within a point of each other</span>
      )}
      {pa && pb && (
        <span className="mono muted" title="Spot B minus spot A">
          Spot Δ Y {(pb.yPct - pa.yPct).toFixed(1)} · R {Math.round((pb.r - pa.r) * 255)} G {Math.round((pb.g - pa.g) * 255)} B {Math.round((pb.b - pa.b) * 255)} · hue {angleDiff(pa.hueDeg, pb.hueDeg).toFixed(0)}° · chroma {(pb.chromaPct - pa.chromaPct).toFixed(1)}
        </span>
      )}
    </div>
  );
}

// ─── layouts ────────────────────────────────────────────────────────────────

function useShownKinds(): ScopeKind[] {
  const shown = useScopes((s) => s.shown);
  return SCOPE_KINDS.filter((k) => shown[k]);
}

function Single({ cam, index }: { cam: CameraConfig; index: number }) {
  const kinds = useShownKinds();
  const vec = kinds.includes('vectorscope');
  const bottom = kinds.filter((k) => k !== 'vectorscope');
  return (
    <div className="scbody">
      <SourceHeader cam={cam} index={index} />
      <div className="scsingle" style={{ gridTemplateColumns: vec ? 'minmax(0, 3fr) minmax(0, 2fr)' : 'minmax(0, 1fr)', gridTemplateRows: bottom.length ? 'minmax(0, 1.15fr) minmax(0, 1fr)' : 'minmax(0, 1fr)' }}>
        <div className="scpiccol">
          <Picture cams={[cam]} className="grow" />
          <Readouts cam={cam} slot="A" />
        </div>
        {vec && <ScopeCell kind="vectorscope" keys={[cam.id]} />}
        {bottom.length > 0 && (
          <div className="scrow" style={{ gridColumn: vec ? 'span 2' : undefined, gridTemplateColumns: `repeat(${bottom.length}, minmax(0, 1fr))` }}>
            {bottom.map((k) => (
              <ScopeCell key={k} kind={k} keys={[cam.id]} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Column({ cam, index, slot }: { cam: CameraConfig | null; index: number; slot: Slot }) {
  const kinds = useShownKinds();
  if (!cam) {
    return (
      <div className="sccol">
        <div className="scempty">Add a second camera to compare with.</div>
      </div>
    );
  }
  return (
    <div className="sccol">
      <SourceHeader cam={cam} index={index} slot={slot} />
      <Picture cams={[cam]} className="wide" />
      <Readouts cam={cam} slot={slot} tint={TINT[slot]} />
      <div className="scgrid" style={{ gridTemplateColumns: kinds.length > 1 ? 'repeat(2, minmax(0, 1fr))' : 'minmax(0, 1fr)' }}>
        {kinds.map((k) => (
          <ScopeCell key={k} kind={k} keys={[cam.id]} />
        ))}
      </div>
    </div>
  );
}

function Wipe({ a, b, indexA, indexB }: { a: CameraConfig; b: CameraConfig; indexA: number; indexB: number }) {
  const kinds = useShownKinds();
  return (
    <div className="scbody">
      <div className="scpair">
        <SourceHeader cam={a} index={indexA} slot="A" />
        <SourceHeader cam={b} index={indexB} slot="B" />
      </div>
      <Picture cams={[a, b]} className="wipe" />
      <div className="scpair">
        <Readouts cam={a} slot="A" tint={TINT_A_CSS} />
        <Readouts cam={b} slot="B" tint={TINT_B_CSS} />
      </div>
      {kinds.length > 0 && (
        <div className="scrow grow" style={{ gridTemplateColumns: `repeat(${kinds.length}, minmax(0, 1fr))` }}>
          {kinds.map((k) => (
            <ScopeCell key={k} kind={k} keys={[a.id, b.id]} legend />
          ))}
        </div>
      )}
    </div>
  );
}

// ─── toolbar ────────────────────────────────────────────────────────────────

const FALSE_COLOUR_KEY = FALSE_COLOUR.map((band) => `${band.label}: ${band.from}–${Math.min(100, band.to)} %`).join('\n');

function Toolbar({ canCompare, onSwap, onClose }: { canCompare: boolean; onSwap: () => void; onClose: () => void }) {
  const mode = useScopes((s) => s.mode);
  const view = useScopes((s) => s.compareView);
  const overlay = useScopes((s) => s.overlay);
  const zebra = useScopes((s) => s.zebra);
  const shown = useScopes((s) => s.shown);
  const brightness = useScopes((s) => s.brightness);
  const zoom = useScopes((s) => s.zoom);
  return (
    <div className="sctools">
      <Seg<ScopesMode>
        label="Layout"
        value={mode}
        options={[
          { v: 'single', label: 'Single', title: 'The camera on stage with its scopes' },
          { v: 'compare', label: 'Compare', title: 'Two cameras, to match one to the other. Pick camera B in the rack.' },
        ]}
        onChange={(v) => scopesStore.set({ mode: v })}
      />
      {mode === 'compare' && (
        <span className="grp">
          <Seg<CompareView>
            label="Compare view"
            value={view}
            options={[
              { v: 'side', label: 'Side by side', title: 'Each camera with its own scopes' },
              { v: 'wipe', label: 'Wipe', title: 'A | B wipe over the scopes of both overlaid' },
            ]}
            onChange={(v) => scopesStore.set({ compareView: v })}
          />
          <button className="b xs" disabled={!canCompare} onClick={onSwap} title="Swap A and B (puts camera B on stage)">
            Swap A ⇄ B
          </button>
        </span>
      )}
      <span className="grp">
        Picture
        <Seg<PictureOverlay>
          label="Picture overlay"
          value={overlay}
          options={[
            { v: 'off', label: 'Clean' },
            { v: 'zebra', label: 'Zebra', title: 'Stripes over everything at or above the zebra level' },
            { v: 'false', label: 'False colour', title: FALSE_COLOUR_KEY },
          ]}
          onChange={(v) => scopesStore.set({ overlay: v })}
        />
        {overlay === 'zebra' && (
          <>
            <input type="range" min={ZEBRA_MIN} max={ZEBRA_MAX} step={1} value={zebra} aria-label="Zebra level" title="Zebra level" onChange={(e) => scopesStore.set({ zebra: Number(e.target.value) })} />
            <output className="mono">{zebra} %</output>
          </>
        )}
      </span>
      <span className="grp" title="Which scopes to show">
        {SCOPE_KINDS.map((k) => (
          <button key={k} className={`b xs sctoggle${shown[k] ? ' on' : ''}`} aria-pressed={shown[k]} onClick={() => scopesStore.toggleScope(k)} title={`${shown[k] ? 'Hide' : 'Show'} the ${SCOPE_LABELS[k].toLowerCase()}`}>
            {k === 'parade' ? 'Parade' : SCOPE_LABELS[k]}
          </button>
        ))}
      </span>
      <span className="grp" title="Trace brightness (double-click: back to normal)">
        Trace
        <input type="range" min={-2} max={2} step={0.1} value={Math.log2(brightness)} aria-label="Trace brightness" onChange={(e) => scopesStore.set({ brightness: 2 ** Number(e.target.value) })} onDoubleClick={() => scopesStore.set({ brightness: 1 })} />
      </span>
      <span className="grp" title="Vectorscope zoom: ×2 / ×4 to judge near-neutral colours (white balance)">
        Vector
        <Seg<VectorZoom> label="Vectorscope zoom" value={zoom} options={VECTOR_ZOOMS.map((z) => ({ v: z, label: `×${z}` }))} onChange={(v) => scopesStore.set({ zoom: v })} />
      </span>
      <span className="spacer" />
      <button className="b sm" onClick={onClose} title="Close the scopes and go back to the stage and presets">
        Back to stage
      </button>
    </div>
  );
}

// ─── colour column ──────────────────────────────────────────────────────────

/** The camera's own exposure, white balance and image settings, for the camera being matched (B in a comparison, else A). */
function ColourSide({ a, b, indexOf, status }: { a: CameraConfig; b: CameraConfig | null; indexOf: (c: CameraConfig) => number; status: Record<string, CameraStatus> }) {
  const [side, setSide] = useState<Slot | null>(null);
  const slot: Slot = b ? (side ?? 'B') : 'A';
  const cam = slot === 'B' && b ? b : a;
  return (
    <aside className="sccolour" data-camera={cam.id}>
      <div className="sccolhead">
        <span className="lbl">Camera colour</span>
        {b && (
          <Seg<Slot>
            label="Camera to adjust"
            value={slot}
            options={[
              { v: 'A', label: `A · CAM ${indexOf(a) + 1}`, tint: TINT_A_CSS, title: `Adjust ${a.name}` },
              { v: 'B', label: `B · CAM ${indexOf(b) + 1}`, tint: TINT_B_CSS, title: `Adjust ${b.name}` },
            ]}
            onChange={setSide}
          />
        )}
      </div>
      <div className="sccolname">
        <span className="mono muted">CAM {indexOf(cam) + 1}</span> <b>{cam.name}</b>
      </div>
      {isMonitor(cam) ? (
        <p className="scplain">This is a video-only source: there is no camera to adjust from here. Change its picture at the source.</p>
      ) : (
        <>
          <p className="scwarnline">Changes the camera’s own picture: every output it has, and on air at once if it is on program.</p>
          <CameraPanel key={cam.id} embedded camera={cam} status={status[cam.id]} />
        </>
      )}
    </aside>
  );
}

// ─── the page ───────────────────────────────────────────────────────────────

export function ScopesPage({ cameras, status, a, b, onSelect, onClose }: Props) {
  const mode = useScopes((s) => s.mode);
  const view = useScopes((s) => s.compareView);
  const failure = useScopesFailure();
  const compare = mode === 'compare';
  const indexOf = (c: CameraConfig): number => cameras.findIndex((x) => x.id === c.id);

  // Putting camera B on stage swaps the two: the camera that was A becomes B.
  const last = useRef<{ a: string; b: string | null } | null>(null);
  const bId = b?.id ?? null;
  useEffect(() => {
    const before = last.current;
    last.current = { a: a.id, b: bId };
    if (!before || before.a === a.id) return;
    const next = camBAfterSelect(before.a, a.id, before.b);
    if (next !== before.b) scopesStore.set({ camB: next });
  }, [a.id, bId]);

  return (
    <div className="scopes" data-mode={mode} data-view={compare ? view : 'single'}>
      <div className="scmain">
        <Toolbar canCompare={!!bId} onSwap={() => bId && onSelect(bId)} onClose={onClose} />
        {failure && <div className="scfail">{failure}</div>}
        {!compare ? (
          <Single cam={a} index={indexOf(a)} />
        ) : view === 'wipe' && b ? (
          <Wipe a={a} b={b} indexA={indexOf(a)} indexB={indexOf(b)} />
        ) : (
          <div className="scside">
            <Column cam={a} index={indexOf(a)} slot="A" />
            <Column cam={b} index={b ? indexOf(b) : -1} slot="B" />
          </div>
        )}
        {compare && b && <DeltaStrip a={a} b={b} nameA={`CAM ${indexOf(a) + 1}`} nameB={`CAM ${indexOf(b) + 1}`} />}
      </div>
      <ColourSide a={a} b={compare ? b : null} indexOf={indexOf} status={status} />
    </div>
  );
}
