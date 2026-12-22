/**
 * Runs action invocations (from keyboard, MIDI or OSC) against the app: one place that knows
 * how to jog, zoom, recall presets, toggle tracking, set tally, and so on.
 */
import { GAIN_MAX, GAIN_MIN, ISO_STEPS, SHUTTER_INDICES, shutterIndexFor } from '../../../shared/exposure';
import { cycleCamera, oscSlug, viscaZoomSpeed, ZOOM_SPEED_MAX } from '../../../shared/mapping';
import type { Invocation } from '../../../shared/mapping';
import type { CameraConfig, CameraImageState, CameraSet, CameraStatus, JogDir, Preset, Tally } from '../../../shared/types';
import { jogBus } from './jog';

export interface Speed {
  pan: number;
  tilt: number;
  /** Zoom tele / wide speed, 1 … ZOOM_SPEED_MAX (see viscaZoomSpeed). */
  zoom: number;
}

export interface CamState {
  tracking: boolean;
  recording: boolean;
  portrait: boolean;
}

export interface ExecContext {
  cameras: CameraConfig[];
  selectedId: string | null;
  status: Record<string, CameraStatus>;
  presets: Preset[];
  speed: Speed;
  /** Takes an updater too, so several speed messages arriving before the next render all count. */
  setSpeed: (s: Speed | ((prev: Speed) => Speed)) => void;
  selectCamera: (id: string) => void;
  recall: (p: Preset) => void;
  savePreset: (cameraId: string) => Promise<unknown>;
  clearActive: (cameraId: string) => void;
  camState: Record<string, CamState>;
  setCamState: (cameraId: string, patch: Partial<CamState>) => void;
  setTally: (cameraId: string, tally: Tally) => void;
  toggleLog: () => void;
  toggleMapping: () => void;
  togglePanel: () => void;
  toggleTrackBox: () => void;
  toggleScopes: () => void;
  saveShow: () => void;
  openShow: () => void;
}

const DIRS: Record<string, JogDir> = {
  'ptz.up': 'up',
  'ptz.down': 'down',
  'ptz.left': 'left',
  'ptz.right': 'right',
  'ptz.upleft': 'upleft',
  'ptz.upright': 'upright',
  'ptz.downleft': 'downleft',
  'ptz.downright': 'downright',
};

const DEAD_ZONE = 0.08;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const fire = (p: Promise<unknown>) => p.catch(() => undefined);

/** Fired on window with what the camera reported after a mapped change, so an open camera panel can follow. */
export const READBACK_EVENT = 'ezy:camera-readback';
export interface Readback {
  id: string;
  back: Partial<CameraImageState>;
}
const setCamera = (id: string, s: CameraSet, via?: string) =>
  fire(window.ezy.camera.set(id, s, via).then((back) => window.dispatchEvent(new CustomEvent<Readback>(READBACK_EVENT, { detail: { id, back } }))));

function dirFrom(px: number, ty: number): JogDir {
  if (px === 0 && ty === 0) return 'stop';
  if (px === 0) return ty > 0 ? 'up' : 'down';
  if (ty === 0) return px > 0 ? 'right' : 'left';
  if (ty > 0) return px > 0 ? 'upright' : 'upleft';
  return px > 0 ? 'downright' : 'downleft';
}

/** One camera's joystick axes: where they stand, and the last move the camera was sent for them. */
interface Axis {
  pan: number;
  tilt: number;
  dir: JogDir;
  ps: number;
  ts: number;
}
const centred = (): Axis => ({ pan: 0, tilt: 0, dir: 'stop', ps: 1, ts: 1 });

/** One button as the mappings address it: the same action on "selected" and on a fixed camera are two buttons. */
const holdKey = (inv: Invocation) => `${inv.actionId}|${inv.cameraName ? `name ${inv.cameraName}` : (inv.camera ?? 'selected')}`;

export class ActionExecutor {
  /** Held jog / zoom buttons and the camera each one started moving. The stage can change before the button is let go. */
  private readonly held = new Map<string, { id: string; actionId: string }>();
  private readonly axes = new Map<string, Axis>();
  /** The camera the axes of "the selected camera" are on now. */
  private selectedAxis: string | null = null;
  private readonly zoomTimers = new Map<string, number>();
  private readonly zoomPending = new Map<string, number>();
  private readonly exposureTimers = new Map<string, number>();
  private readonly exposurePending = new Map<string, number>();

  constructor(private readonly ctx: () => ExecContext) {}

  run(inv: Invocation): void {
    const c = this.ctx();
    switch (inv.actionId) {
      case 'cam.select': {
        if (inv.phase !== 'press') return;
        const target = inv.cameraName ? c.cameras.find((x) => oscSlug(x.name) === inv.cameraName) : c.cameras[(inv.arg ?? 1) - 1];
        if (target) c.selectCamera(target.id);
        return;
      }
      case 'cam.next':
      case 'cam.prev': {
        if (inv.phase !== 'press') return;
        const id = cycleCamera(
          c.cameras.map((x) => x.id),
          c.selectedId,
          inv.actionId === 'cam.next' ? 1 : -1,
        );
        if (id) c.selectCamera(id);
        return;
      }
      case 'log.toggle':
        if (inv.phase === 'press') c.toggleLog();
        return;
      case 'mapping.toggle':
        if (inv.phase === 'press') c.toggleMapping();
        return;
      case 'panel.toggle':
        if (inv.phase === 'press') c.togglePanel();
        return;
      case 'trackbox.toggle':
        if (inv.phase === 'press') c.toggleTrackBox();
        return;
      case 'scopes.toggle':
        if (inv.phase === 'press') c.toggleScopes();
        return;
      case 'show.save':
        if (inv.phase === 'press') c.saveShow();
        return;
      case 'show.open':
        if (inv.phase === 'press') c.openShow();
        return;
    }

    if (inv.phase === 'release' && this.releaseHeld(c, inv)) return;

    const cam = inv.cameraName ? c.cameras.find((x) => oscSlug(x.name) === inv.cameraName) : inv.camera ? c.cameras[inv.camera - 1] : c.cameras.find((x) => x.id === c.selectedId);
    if (!cam) return;
    const id = cam.id;
    const online = c.status[id]?.connected ?? false;

    if (inv.actionId in DIRS) {
      if (inv.phase === 'value' || !online) return;
      if (inv.phase === 'press') this.hold(c, inv, id);
      c.clearActive(id);
      fire(jogBus.drive(id, inv.phase === 'press' ? DIRS[inv.actionId] : 'stop', c.speed.pan, c.speed.tilt));
      return;
    }

    switch (inv.actionId) {
      case 'tally.pgm':
      case 'tally.pvw':
      case 'tally.clear':
        if (inv.phase !== 'press') return;
        c.setTally(id, inv.actionId === 'tally.pgm' ? 1 : inv.actionId === 'tally.pvw' ? 2 : 0);
        return;
      case 'ptz.home':
        if (inv.phase === 'press' && online) {
          c.clearActive(id);
          fire(window.ezy.ptz.home(id));
        }
        return;
      case 'ptz.pan':
      case 'ptz.tilt': {
        if (inv.phase !== 'value' || inv.value === undefined) return;
        const v = inv.unit === 'normalized' ? inv.value * 2 - 1 : clamp(inv.value, -1, 1);
        this.axis(c, id, inv.actionId === 'ptz.pan' ? 'pan' : 'tilt', v, online, !inv.cameraName && !inv.camera);
        return;
      }
      case 'ptz.speed': {
        if (inv.phase !== 'value' || inv.value === undefined) return;
        const pan = inv.unit === 'normalized' ? Math.round(1 + inv.value * 23) : clamp(Math.round(inv.value), 1, 24);
        c.setSpeed((s) => ({ ...s, pan, tilt: Math.max(1, Math.round((pan * 23) / 24)) }));
        return;
      }
      case 'ptz.speed.up':
      case 'ptz.speed.down': {
        if (inv.phase !== 'press') return;
        const d = inv.actionId === 'ptz.speed.up' ? 1 : -1;
        c.setSpeed((s) => ({ ...s, pan: clamp(s.pan + d, 1, 24), tilt: clamp(s.tilt + d, 1, 23) }));
        return;
      }
      case 'zoom.speed': {
        if (inv.phase !== 'value' || inv.value === undefined) return;
        const zoom = inv.unit === 'normalized' ? Math.round(1 + inv.value * (ZOOM_SPEED_MAX - 1)) : clamp(Math.round(inv.value), 1, ZOOM_SPEED_MAX);
        c.setSpeed((s) => ({ ...s, zoom }));
        return;
      }
      case 'zoom.speed.up':
      case 'zoom.speed.down': {
        if (inv.phase !== 'press') return;
        const d = inv.actionId === 'zoom.speed.up' ? 1 : -1;
        c.setSpeed((s) => ({ ...s, zoom: clamp(s.zoom + d, 1, ZOOM_SPEED_MAX) }));
        return;
      }
      case 'zoom.level': {
        if (inv.phase !== 'value' || inv.value === undefined || !online) return;
        const ratio = inv.unit === 'normalized' ? 1 + inv.value * 11 : clamp(inv.value, 1, 12);
        this.zoomTo(c, id, ratio);
        return;
      }
      case 'zoom.tele':
      case 'zoom.wide':
        if (inv.phase === 'value' || !online) return;
        if (inv.phase === 'press') this.hold(c, inv, id);
        c.clearActive(id);
        fire(window.ezy.zoom.drive(id, inv.phase === 'press' ? (inv.actionId === 'zoom.tele' ? 'tele' : 'wide') : 'stop', viscaZoomSpeed(c.speed.zoom)));
        return;
      case 'preset.recall': {
        if (inv.phase !== 'press' || !online) return;
        const list = c.presets.filter((p) => p.cameraId === id);
        const p = inv.presetName ? list.find((x) => oscSlug(x.name) === inv.presetName) : list[(inv.arg ?? 1) - 1];
        if (p) c.recall(p);
        return;
      }
      case 'preset.save':
        if (inv.phase === 'press' && online) void c.savePreset(id);
        return;
      case 'ai.track':
      case 'record':
      case 'orientation': {
        // Keyboard/MIDI buttons toggle on press; OSC (and CC) may carry an explicit 0/1.
        if (inv.phase === 'release' && inv.value === undefined) return;
        if (!online) return;
        const key = inv.actionId === 'ai.track' ? 'tracking' : inv.actionId === 'record' ? 'recording' : 'portrait';
        const cur = c.camState[id]?.[key] ?? false;
        const next = inv.value !== undefined ? inv.value > 0 : !cur;
        if (next === cur && inv.value !== undefined) return;
        c.setCamState(id, { [key]: next });
        const setKey = inv.actionId === 'ai.track' ? 'track' : inv.actionId === 'record' ? 'record' : 'portrait';
        fire(window.ezy.camera.set(id, { key: setKey, value: next }, inv.via));
        return;
      }
      case 'focus.push':
        if (inv.phase === 'press' && online) fire(window.ezy.focusPush(id, inv.via));
        return;
      case 'exp.auto': {
        if ((inv.phase === 'release' && inv.value === undefined) || !online) return;
        const cur = c.status[id]?.state?.exposureAuto ?? true;
        const next = inv.value !== undefined ? inv.value > 0 : !cur;
        if (next !== cur || inv.value === undefined) setCamera(id, { key: 'exposureAuto', value: next }, inv.via);
        return;
      }
      case 'exp.shutter': {
        if (inv.phase !== 'value' || inv.value === undefined || !online) return;
        // A knob sweeps slowest → fastest; OSC sends the x of 1/x (250 for 1/250).
        const index = inv.unit === 'normalized' ? SHUTTER_INDICES[Math.round(clamp(inv.value, 0, 1) * (SHUTTER_INDICES.length - 1))] : shutterIndexFor(inv.value);
        this.exposureTo(id, 'shutter', index, inv.via);
        return;
      }
      case 'exp.iso': {
        if (inv.phase !== 'value' || inv.value === undefined || !online) return;
        // A knob sweeps the ISO stops; OSC sends the ISO itself.
        const gain = inv.unit === 'normalized' ? ISO_STEPS[Math.round(clamp(inv.value, 0, 1) * (ISO_STEPS.length - 1))] / 100 : clamp(Math.round(inv.value / 100), GAIN_MIN, GAIN_MAX);
        this.exposureTo(id, 'gain', gain, inv.via);
        return;
      }
      case 'exp.shutter.faster':
      case 'exp.shutter.slower':
        if (inv.phase === 'press' && online) setCamera(id, { key: 'shutterStep', value: inv.actionId === 'exp.shutter.faster' ? 1 : -1 }, inv.via);
        return;
      case 'exp.iso.up':
      case 'exp.iso.down':
        if (inv.phase === 'press' && online) setCamera(id, { key: 'gainStep', value: inv.actionId === 'exp.iso.up' ? 1 : -1 }, inv.via);
        return;
    }
  }

  /** Coalesce a turning knob into one target every 100 ms; the camera steps toward the newest one. */
  private exposureTo(id: string, key: 'shutter' | 'gain', value: number, via?: string): void {
    const k = `${id}:${key}`;
    this.exposurePending.set(k, value);
    if (this.exposureTimers.has(k)) return;
    this.exposureTimers.set(
      k,
      window.setTimeout(() => {
        this.exposureTimers.delete(k);
        const v = this.exposurePending.get(k);
        if (v !== undefined) setCamera(id, { key, value: v }, via);
      }, 100),
    );
  }

  /** Remember which camera a held button is moving. */
  private hold(c: ExecContext, inv: Invocation, id: string): void {
    const key = holdKey(inv);
    // Pressed again without a release in between, now for another camera: the first one must not keep moving.
    if (this.held.has(key) && this.held.get(key)?.id !== id) this.releaseHeld(c, inv);
    this.held.set(key, { id, actionId: inv.actionId });
  }

  /**
   * Stop the camera this button started, whichever is on stage by now. It is sent even when that camera looks
   * offline: one missed poll must not leave it moving. False when the button was not holding anything.
   */
  private releaseHeld(c: ExecContext, inv: Invocation): boolean {
    const key = holdKey(inv);
    const h = this.held.get(key);
    if (!h) return false;
    this.held.delete(key);
    this.stop(c, h.id, h.actionId in DIRS ? 'ptz' : 'zoom');
    return true;
  }

  private stop(c: ExecContext, id: string, what: 'ptz' | 'zoom'): void {
    if (!c.cameras.some((x) => x.id === id)) return; // removed meanwhile
    c.clearActive(id);
    fire(what === 'ptz' ? jogBus.drive(id, 'stop', 1, 1) : window.ezy.zoom.drive(id, 'stop', viscaZoomSpeed(c.speed.zoom)));
  }

  /** Stop everything a held button or an axis is moving: the controller went away, so its release will not come. */
  stopAll(): void {
    const c = this.ctx();
    for (const h of this.held.values()) this.stop(c, h.id, h.actionId in DIRS ? 'ptz' : 'zoom');
    this.held.clear();
    for (const [id, a] of this.axes) if (a.dir !== 'stop') this.stop(c, id, 'ptz');
    this.axes.clear();
  }

  private axis(c: ExecContext, id: string, which: 'pan' | 'tilt', v: number, online: boolean, onSelected: boolean): void {
    if (onSelected) this.followStage(c, id);
    const a = this.axes.get(id) ?? centred();
    this.axes.set(id, a);
    a[which] = v;
    const px = Math.abs(a.pan) < DEAD_ZONE ? 0 : Math.sign(a.pan);
    const ty = Math.abs(a.tilt) < DEAD_ZONE ? 0 : Math.sign(a.tilt);
    const dir = dirFrom(px, ty);
    // A centred axis counts as speed 1, so noise inside the dead zone sends nothing.
    const ps = px ? clamp(Math.round(Math.abs(a.pan) * 24), 1, 24) : 1;
    const ts = ty ? clamp(Math.round(Math.abs(a.tilt) * 23), 1, 23) : 1;
    if (dir === a.dir && ps === a.ps && ts === a.ts) return;
    // Only what was sent is remembered: a move skipped while offline goes out with the next value. A stop always goes.
    if (!online && dir !== 'stop') return;
    a.dir = dir;
    a.ps = ps;
    a.ts = ts;
    c.clearActive(id);
    fire(jogBus.drive(id, dir, ps, ts));
  }

  /** The stage changed under a joystick on "the selected camera": stop the camera it was moving and take the stick along. */
  private followStage(c: ExecContext, id: string): void {
    const from = this.selectedAxis;
    this.selectedAxis = id;
    if (from === null || from === id) return;
    const old = this.axes.get(from);
    if (!old) return;
    this.axes.delete(from);
    this.axes.set(id, { ...(this.axes.get(id) ?? centred()), pan: old.pan, tilt: old.tilt });
    if (old.dir !== 'stop') this.stop(c, from, 'ptz');
  }

  /** Coalesce rapid fader moves into one command every 80 ms. */
  private zoomTo(c: ExecContext, id: string, ratio: number): void {
    this.zoomPending.set(id, ratio);
    if (this.zoomTimers.has(id)) return;
    this.zoomTimers.set(
      id,
      window.setTimeout(() => {
        this.zoomTimers.delete(id);
        const r = this.zoomPending.get(id);
        if (r === undefined) return;
        c.clearActive(id);
        fire(window.ezy.zoom.direct(id, Math.round(r * 10) / 10));
      }, 80),
    );
  }
}
