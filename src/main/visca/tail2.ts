/**
 * High-level Tail 2 wrapper: friendly methods over the raw VISCA client.
 */
import { stepIso, stepShutter } from '../../shared/exposure';
import type { CameraFullState, CameraImageState, CameraLiveState, CameraSet, JogDir, Position, Preset, ZoomDir } from '../../shared/types';
import { ViscaClient, ViscaError, type ViscaClientOptions } from './client';
import { cmd, inq, parse } from './commands';

const LIVE_DEFAULTS: CameraLiveState = { track: false, trackMode: 'single', record: false, portrait: false, focusAuto: true, exposureAuto: true, wbMode: 0 };

type ImageKey = keyof CameraImageState;
type Query<T> = [payload: () => Buffer, parse: (d: Buffer) => T, fallback: T];

/** How each panel setting is read, and what to show when the camera does not say. */
const IMAGE_QUERIES: { [K in ImageKey]: Query<CameraImageState[K]> } = {
  trackSpeed: [inq.trackSpeed, (b) => parse.trackSpeed(b).preset, 3],
  autoZoom: [inq.autoZoom, parse.byte, 0],
  onlyMe: [inq.onlyMe, parse.onOff01, false],
  focusPos: [inq.focusPosition, parse.nib4, 50],
  expComp: [inq.expComp, parse.nib2, 9],
  backlight: [inq.backlight, parse.onOff23, false],
  flicker: [inq.flicker, parse.byte, 0],
  shutter: [inq.shutter, parse.nib2, 0x1e],
  gain: [inq.gain, parse.nib2, 1],
  colorTemp: [inq.colorTemp, parse.nib4, 5500],
  rGain: [inq.rGain, parse.nib2, 128],
  bGain: [inq.bGain, parse.nib2, 128],
  style: [inq.style, parse.byte, 0],
  bright: [inq.bright, parse.nib2, 50],
  contrast: [inq.contrast, parse.nib2, 50],
  saturation: [inq.saturation, parse.nib2, 50],
  sharpness: [inq.sharpness, parse.nib2, 50],
  hue: [inq.hue, parse.nib2, 50],
};
const IMAGE_KEYS = Object.keys(IMAGE_QUERIES) as ImageKey[];

/**
 * What to read back after a change. Slider values the camera simply takes are not read back (a reply racing
 * the drag would pull the slider back), and neither is focus position: the motor is still moving.
 */
const READ_AFTER: Partial<Record<CameraSet['key'], ImageKey[]>> = {
  trackMode: ['autoZoom'], // Group mode has no Close-up
  trackSpeed: ['trackSpeed'],
  autoZoom: ['autoZoom'],
  onlyMe: ['onlyMe'],
  backlight: ['backlight'],
  flicker: ['flicker'],
  exposureAuto: ['shutter', 'gain', 'expComp'],
  expCompReset: ['expComp'],
  shutterUp: ['shutter'],
  shutterDown: ['shutter'],
  gainUp: ['gain'],
  gainDown: ['gain'],
  rGainUp: ['rGain'],
  rGainDown: ['rGain'],
  bGainUp: ['bGain'],
  bGainDown: ['bGain'],
  wbMode: ['colorTemp', 'rGain', 'bGain'],
  wbPush: ['colorTemp', 'rGain', 'bGain'],
  colorTempReset: ['colorTemp'],
  style: ['bright', 'contrast', 'saturation', 'sharpness', 'hue'],
};

type StepKey = 'shutter' | 'gain';
/** Changes sent as one command (everything but the shutter / gain stepping). */
type CommandSet = Exclude<CameraSet, { key: StepKey | 'shutterStep' | 'gainStep' }>;
/** OBSBOT: shutter Up is faster, which is a lower index (0x09 = 1/8000); gain Up raises ISO. */
const STEPPERS: Record<StepKey, { up: () => Buffer; down: () => Buffer; upRaises: boolean }> = {
  shutter: { up: cmd.shutterUp, down: cmd.shutterDown, upRaises: false },
  gain: { up: cmd.gainUp, down: cmd.gainDown, upRaises: true },
};
/**
 * Safety limit on steps in one run. ISO 6400 down to 100 is 252 steps on a Tail 2; a camera slow to apply a step
 * (see SETTLE_MS) spends up to UNSEEN_STEPS steps per value it shows.
 */
const MAX_STEPS = 640;
/**
 * Steps in a row that may leave the reported value unchanged before the run counts as the end of the range. A Tail 2
 * moves ISO by 25 a step but reports ISO / 100 rounded down, so most ISO steps show nothing (measured 2026-11-30).
 */
const UNSEEN_STEPS = 8;
/**
 * After that many unseen steps, how long to keep reading (every SETTLE_POLL_MS) for a late one before calling it the
 * end of the range. A Tail 2 shows a step at once; this covers a camera slow to apply one. Tests shorten it
 * (`Tail2Options.settleMs`).
 */
export const SETTLE_MS = 2000;
const SETTLE_POLL_MS = 50;

export interface Tail2Options extends ViscaClientOptions {
  /** See SETTLE_MS. */
  settleMs?: number;
}

/** One read pass. Once the camera stops answering, the rest of the pass is not asked. */
interface Pass {
  dead: boolean;
  /** Ask again for settings this camera has never answered. */
  recheck?: boolean;
}

/** No reply at all (or the socket closed), as opposed to the camera answering with an error. */
const isSilence = (e: unknown) => e instanceof ViscaError && e.code === undefined;
/** Shutter / gain commands that only do something on Manual exposure. */
const MANUAL_ONLY = new Set<CameraSet['key']>(['shutterUp', 'shutterDown', 'gainUp', 'gainDown']);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Tail2 {
  readonly client: ViscaClient;
  /** Inquiries this camera has rejected or not answered (by name). */
  readonly unsupported = new Set<string>();
  /** Inquiries that went unanswered while the camera answered others: not asked again until a recheck. */
  private readonly silent = new Set<string>();
  /** Last value read or commanded per setting, shown when the camera cannot report it. */
  private known: Partial<CameraLiveState & CameraImageState> = {};
  /** Settings changes run one at a time, so quick clicks never overflow the camera's command buffer. */
  private queue: Promise<unknown> = Promise.resolve();
  /** Where a shutter / gain run is heading; a newer target redirects a run that is still going. */
  private readonly targets = new Map<StepKey, number>();
  private readonly stepping = new Map<StepKey, Promise<number>>();
  /** Moves that go on until a stop is sent. */
  private moving = { pt: false, zoom: false };
  /** Called once per inquiry name the first time it fails (for the log). */
  onUnsupported?: (name: string, error: string) => void;
  private readonly settleMs: number;

  constructor(host: string, port = 52381, opts?: Tail2Options) {
    this.client = new ViscaClient(host, port, opts);
    this.settleMs = opts?.settleMs ?? SETTLE_MS;
  }

  /** Run one inquiry; on failure remember it and fall back to the last known value, then the default. */
  private async tryQ<T>(name: string, payload: Buffer, fn: (d: Buffer) => T, fallback: T, pass: Pass): Promise<T> {
    const known = (this.known as Record<string, unknown>)[name];
    const fb = (known !== undefined ? known : fallback) as T;
    if (pass.dead || (this.silent.has(name) && !pass.recheck)) return fb;
    try {
      const v = fn(await this.client.inquiry(payload));
      this.unsupported.delete(name);
      this.silent.delete(name);
      (this.known as Record<string, unknown>)[name] = v;
      return v;
    } catch (e) {
      if (isSilence(e)) {
        // This one inquiry, or the whole camera? One quick question tells.
        if (!(await this.answers())) {
          pass.dead = true;
          return fb;
        }
        this.silent.add(name);
      }
      if (!this.unsupported.has(name)) {
        this.unsupported.add(name);
        this.onUnsupported?.(name, e instanceof Error ? e.message : String(e));
      }
      return fb;
    }
  }

  /** Does the camera answer at all right now? Every Tail 2 answers the zoom position. */
  private async answers(): Promise<boolean> {
    try {
      await this.client.inquiry(inq.zoom());
      return true;
    } catch {
      return false;
    }
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  open(): Promise<void> {
    return this.client.open();
  }

  /** Close the connection; a camera that is panning or zooming is stopped first, since nothing can stop it afterwards. */
  close(): void {
    this.client.close([...(this.moving.pt ? [cmd.ptStop()] : []), ...(this.moving.zoom ? [cmd.zoomStop()] : [])]);
    this.moving = { pt: false, zoom: false };
  }

  get isOpen(): boolean {
    return this.client.isOpen;
  }

  jog(dir: JogDir, panSpeed: number, tiltSpeed: number): Promise<void> {
    this.moving.pt = dir !== 'stop';
    return this.client.command(cmd.ptDrive(dir, panSpeed, tiltSpeed));
  }

  stop(): Promise<void> {
    this.moving.pt = false;
    return this.client.command(cmd.ptStop());
  }

  home(): Promise<void> {
    this.moving.pt = false;
    return this.client.command(cmd.home());
  }

  moveTo(panDeg: number, tiltDeg: number, panSpeed: number, tiltSpeed: number): Promise<void> {
    this.moving.pt = false;
    return this.client.command(cmd.ptAbsolute(panDeg, tiltDeg, panSpeed, tiltSpeed));
  }

  zoom(dir: ZoomDir, speed = 3): Promise<void> {
    this.moving.zoom = dir !== 'stop';
    if (dir === 'stop') return this.client.command(cmd.zoomStop());
    return this.client.command(dir === 'tele' ? cmd.zoomTele(speed) : cmd.zoomWide(speed));
  }

  zoomTo(ratio: number): Promise<void> {
    this.moving.zoom = false;
    return this.client.command(cmd.zoomDirect(ratio));
  }

  focusOnePush(): Promise<void> {
    return this.client.command(cmd.focusOnePush());
  }

  /** Stop whatever is still moving (the window that would have sent the stop is gone). */
  async halt(): Promise<void> {
    await Promise.all([this.moving.pt ? this.stop() : null, this.moving.zoom ? this.zoom('stop') : null]);
  }

  /** Focus mode, and the position when on Manual (OBSBOT: 0-100; reported only on Manual). */
  async focusState(): Promise<{ auto: boolean; pos?: number }> {
    const auto = parse.onOff23(await this.client.inquiry(inq.focusMode()));
    this.known.focusAuto = auto;
    return auto ? { auto } : { auto, pos: parse.nib4(await this.client.inquiry(inq.focusPosition())) };
  }

  /**
   * Move to a preset with its focus. A locked focus goes to Manual alongside the move (so the camera does not hunt
   * on the way) and to its position once there; 'auto' hands focus back to the camera once there. Resolves with
   * what it did to focus, for the log.
   */
  async recall(p: Pick<Preset, 'panDeg' | 'tiltDeg' | 'zoomRatio' | 'focus'>, panSpeed: number, tiltSpeed: number): Promise<string | null> {
    const lock = typeof p.focus === 'number' ? p.focus : null;
    await Promise.all([
      lock !== null ? this.set({ key: 'focusAuto', value: false }) : null,
      this.moveTo(p.panDeg, p.tiltDeg, panSpeed, tiltSpeed),
      this.zoomTo(p.zoomRatio),
    ]);
    if (lock !== null) {
      await this.set({ key: 'focusPos', value: lock });
      return `focus Manual at ${lock}`;
    }
    if (p.focus === 'auto' && this.known.focusAuto !== true) {
      await this.set({ key: 'focusAuto', value: true });
      return 'focus Auto';
    }
    return null;
  }

  track(on: boolean): Promise<void> {
    return this.client.command(cmd.aiTrack(on));
  }

  record(on: boolean): Promise<void> {
    return this.client.command(cmd.record(on));
  }

  orientation(vertical: boolean): Promise<void> {
    return this.client.command(cmd.orientation(vertical));
  }

  presetRecall(n: number): Promise<void> {
    this.moving = { pt: false, zoom: false };
    return this.client.command(cmd.presetRecall(n));
  }

  presetSet(n: number): Promise<void> {
    return this.client.command(cmd.presetSet(n));
  }

  /**
   * One setter for the camera panel and the exposure actions. Resolves with what the camera reports
   * afterwards for the settings the change affects (just those, not the whole panel).
   */
  async set(s: CameraSet): Promise<Partial<CameraImageState>> {
    if (s.key === 'shutter' || s.key === 'gain') return { [s.key]: await this.stepTo(s.key, s.value) };
    if (s.key === 'shutterStep' || s.key === 'gainStep') {
      const key = s.key === 'shutterStep' ? 'shutter' : 'gain';
      const next = (from: number) => (key === 'shutter' ? stepShutter(from, s.value > 0) : stepIso(from, s.value > 0));
      // Already heading somewhere: one more stop from there. Otherwise read where the camera is, in turn, so
      // two quick presses make two stops.
      const pending = this.targets.get(key);
      const done =
        pending !== undefined
          ? this.stepTo(key, next(pending))
          : (await this.serial(async () => ({ done: this.stepTo(key, next(this.targets.get(key) ?? (await this.readStep(key)))) }))).done;
      return { [key]: await done };
    }
    await this.serial(async () => {
      if (MANUAL_ONLY.has(s.key)) this.manualOnly();
      await this.send(s as CommandSet);
      // Remember what we asked for, in case the camera cannot report it back. Inside the queue, so a change
      // queued behind this one (shutter after "exposure to Manual") already sees it.
      if ('value' in s) (this.known as Record<string, unknown>)[s.key] = s.value;
    });
    const keys = READ_AFTER[s.key] ?? [];
    return keys.length ? this.serial(() => this.readImage(keys, { dead: false })) : {};
  }

  /** Checked in queue order, so "Manual, then shutter" sent back to back works. */
  private manualOnly(): void {
    if (this.known.exposureAuto === true) throw new Error('exposure is on Auto; set Exposure to Manual to change shutter or ISO');
  }

  private async readStep(key: StepKey): Promise<number> {
    const v = parse.nib2(await this.client.inquiry(key === 'shutter' ? inq.shutter() : inq.gain()));
    this.known[key] = v;
    return v;
  }

  /**
   * Step shutter or gain one notch at a time until the camera reports `target`, or the nearest value it has. A step
   * may not change what the camera reports (Tail 2 ISO steps are a quarter of the reported unit), so only several
   * unseen steps in a row, and then no change for SETTLE_MS, mean the end of the range. Steps go out back to back
   * while the camera keeps up; the wait comes only after the unseen ones.
   */
  private stepTo(key: StepKey, target: number): Promise<number> {
    this.targets.set(key, target);
    let run = this.stepping.get(key);
    if (!run) {
      run = this.serial(() => this.stepLoop(key)).finally(() => {
        this.stepping.delete(key);
        this.targets.delete(key);
      });
      this.stepping.set(key, run);
    }
    return run;
  }

  private async stepLoop(key: StepKey): Promise<number> {
    this.manualOnly();
    const st = STEPPERS[key];
    let v = await this.readStep(key);
    let flipped = false;
    let unseen = 0;
    for (let i = 0; i < MAX_STEPS; i++) {
      const target = this.targets.get(key) ?? v;
      if (v === target) break;
      const raise = target > v;
      await this.client.command((raise === st.upRaises) !== flipped ? st.up() : st.down());
      let next = await this.readStep(key);
      if (next === v) {
        if (++unseen < UNSEEN_STEPS) continue; // a step finer than what the camera reports
        next = await this.settle(key, v, target);
        if (next === v) {
          if (this.targets.get(key) !== target) {
            unseen = 0; // a newer target came in while waiting: go there
            continue;
          }
          break; // the end of the camera's range (or exposure is not on Manual)
        }
      }
      unseen = 0;
      const rose = next > v;
      v = next;
      if (rose !== raise) {
        if (flipped) break;
        flipped = true; // this camera counts the other way round; the next step goes back
        continue;
      }
      // Stepped past the target: this is the nearest value the camera has on that side.
      if (this.targets.get(key) === target && (raise ? v > target : v < target)) break;
    }
    return v;
  }

  /** Read `key` every SETTLE_POLL_MS until it is no longer `from`, the target changes, or SETTLE_MS is up. */
  private async settle(key: StepKey, from: number, target: number): Promise<number> {
    const end = Date.now() + this.settleMs;
    let v = from;
    while (v === from && this.targets.get(key) === target && Date.now() < end) {
      await sleep(Math.min(SETTLE_POLL_MS, end - Date.now()));
      v = await this.readStep(key);
    }
    return v;
  }

  private send(s: CommandSet): Promise<void> {
    const c = this.client;
    switch (s.key) {
      case 'track':
        return c.command(cmd.aiTrack(s.value));
      case 'trackMode':
        return c.command(cmd.aiTrackMode(s.value === 'group'));
      case 'trackSpeed':
        return c.command(cmd.aiTrackSpeed(s.value));
      case 'autoZoom':
        return c.command(cmd.aiAutoZoom(s.value));
      case 'onlyMe':
        return c.command(cmd.aiOnlyMe(s.value));
      case 'focusAuto':
        return c.command(cmd.focusAuto(s.value));
      case 'focusPush':
        return c.command(cmd.focusOnePush());
      case 'focusPos':
        return c.command(cmd.focusDirect(s.value));
      case 'exposureAuto':
        return c.command(cmd.exposureAuto(s.value));
      case 'expComp':
        return c.command(cmd.expCompDirect(s.value));
      case 'expCompReset':
        return c.command(cmd.expCompReset());
      case 'backlight':
        return c.command(cmd.backlight(s.value));
      case 'flicker':
        return c.command(cmd.flicker(s.value));
      case 'shutterUp':
        return c.command(cmd.shutterUp());
      case 'shutterDown':
        return c.command(cmd.shutterDown());
      case 'gainUp':
        return c.command(cmd.gainUp());
      case 'gainDown':
        return c.command(cmd.gainDown());
      case 'wbMode':
        return c.command(cmd.wbMode(s.value));
      case 'wbPush':
        return c.command(cmd.wbOnePush());
      case 'colorTemp':
        return c.command(cmd.colorTempDirect(s.value));
      case 'colorTempReset':
        return c.command(cmd.colorTempReset());
      case 'rGainUp':
        return c.command(cmd.rGainUp());
      case 'rGainDown':
        return c.command(cmd.rGainDown());
      case 'bGainUp':
        return c.command(cmd.bGainUp());
      case 'bGainDown':
        return c.command(cmd.bGainDown());
      case 'style':
        return c.command(cmd.style(s.value));
      case 'bright':
        return c.command(cmd.brightDirect(s.value));
      case 'contrast':
        return c.command(cmd.contrastDirect(s.value));
      case 'saturation':
        return c.command(cmd.saturationDirect(s.value));
      case 'sharpness':
        return c.command(cmd.sharpnessDirect(s.value));
      case 'hue':
        return c.command(cmd.hueDirect(s.value));
      case 'record':
        return c.command(cmd.record(s.value));
      case 'portrait':
        return c.command(cmd.orientation(s.value));
    }
  }

  async position(): Promise<Position> {
    const pt = parse.panTilt(await this.client.inquiry(inq.panTilt()));
    const zoomRatio = parse.zoom(await this.client.inquiry(inq.zoom()));
    return { panDeg: pt.panDeg, tiltDeg: pt.tiltDeg, zoomRatio };
  }

  async isTracking(): Promise<boolean> {
    return parse.onOff23(await this.client.inquiry(inq.track()));
  }

  async isRecording(): Promise<boolean> {
    return parse.onOff01(await this.client.inquiry(inq.record()));
  }

  /**
   * The handful of states shown on the stage; polled every couple of seconds.
   * Every inquiry is tolerant: an unanswered one falls back to the last known value, else `prev`, else a default.
   */
  async liveState(prev?: CameraLiveState, pass: Pass = { dead: false }): Promise<CameraLiveState> {
    const d = prev ?? LIVE_DEFAULTS;
    const track = await this.tryQ('track', inq.track(), parse.onOff23, d.track, pass);
    const multi = await this.tryQ<boolean | CameraLiveState['trackMode']>('trackMode', inq.trackMode(), parse.onOff01, d.trackMode === 'group', pass);
    return {
      track,
      trackMode: typeof multi === 'string' ? multi : multi ? 'group' : 'single',
      record: await this.tryQ('record', inq.record(), parse.onOff01, d.record, pass),
      portrait: await this.tryQ('portrait', inq.orientation(), parse.onOff01, d.portrait, pass),
      focusAuto: await this.tryQ('focusAuto', inq.focusMode(), parse.onOff23, d.focusAuto, pass),
      exposureAuto: await this.tryQ('exposureAuto', inq.exposureMode(), (b) => parse.byte(b) === 0x00, d.exposureAuto, pass),
      wbMode: await this.tryQ('wbMode', inq.wbMode(), parse.byte, d.wbMode, pass),
      // Shown under the picture: what auto exposure picked, or what was set by hand.
      shutter: await this.tryQ<number | undefined>('shutter', inq.shutter(), parse.nib2, d.shutter, pass),
      gain: await this.tryQ<number | undefined>('gain', inq.gain(), parse.nib2, d.gain, pass),
    };
  }

  private async readImage(keys: ImageKey[], pass: Pass): Promise<Partial<CameraImageState>> {
    const out: Partial<Record<ImageKey, unknown>> = {};
    for (const k of keys) {
      const [payload, fn, fallback] = IMAGE_QUERIES[k] as Query<unknown>;
      out[k] = await this.tryQ(k, payload(), fn, fallback, pass);
    }
    return out as Partial<CameraImageState>;
  }

  /**
   * Everything the camera panel shows. Never throws for an unsupported inquiry (see `unsupported`), and gives
   * up early when the camera stops answering (`stale`). `recheck` asks again for what it never answered.
   */
  async fullState(prev?: CameraLiveState, recheck = false): Promise<CameraFullState> {
    const pass: Pass = { dead: false, recheck };
    const live = await this.liveState(prev, pass);
    const image = (await this.readImage(IMAGE_KEYS, pass)) as CameraImageState;
    return { ...live, ...image, unsupported: [...this.unsupported], ...(pass.dead ? { stale: true } : {}) };
  }
}
