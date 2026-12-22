/**
 * NDI receive for the viewport: one receiver per camera, frames fanned out to the renderer as
 * RGBA buffers over IPC ('ndi:frame'), state on 'ndi:state'. Uses the NDI "lowest bandwidth"
 * proxy stream by default: a ~640x360 picture that costs the camera and this machine very little.
 * Frames go to the window at the camera's own rate (see framegate.ts).
 */
import type { WebContents } from 'electron';
import type { CameraConfig, NdiFrame, NdiSource, NdiStateMessage, NdiStatus } from '../../shared/types';
import { parseNdiAddress } from '../../shared/ndi';
import { errMsg, logger } from '../log';
import { BANDWIDTH_HIGHEST, BANDWIDTH_LOWEST, COLOR_RGBX_RGBA, NDI_FRAME_ERROR, NDI_FRAME_VIDEO, NdiLib, type RawSource } from './lib';
import { findNdiRuntime, ndiNotFoundMessage, ndiRuntimeDownloadUrl } from './runtime';
import { FrameGate } from './framegate';
import { NoPictureLog } from './nopicture';
import { pickAutoSource } from './pick';

const CAPTURE_TIMEOUT_MS = 500;
const STOP_TIMEOUT_MS = 2500; // how long quitting waits for receivers to be destroyed
const RESOLVE_RETRY_MS = 3000;

interface Receiver {
  cfg: CameraConfig;
  subscribers: Set<WebContents>;
  stop: boolean;
  /** Resolves when the run loop has exited and the receiver instance is destroyed. */
  done: Promise<void>;
  inst: unknown | null;
  source: NdiSource | null;
  /** Names of the NDI sources seen during the last discovery pass (for the status line). */
  seen: string[];
  state: NdiStateMessage;
  /** Puts the reason for a missing picture in the log, once per reason. */
  noPicture: NoPictureLog;
  /** Decides which frames go to the window. */
  gate: FrameGate;
  frames: number;
}

export class NdiManager {
  private lib: NdiLib | null = null;
  private libError: string | null = null;
  private finder: unknown | null = null;
  private readonly receivers = new Map<string, Receiver>();
  private extraIps = new Set<string>();
  private finderStale = false;
  private finderBusy: Promise<unknown> = Promise.resolve();
  private focused = new Set<string>();

  /** Windows whose closing is being listened for. */
  private readonly watched = new WeakSet<WebContents>();
  private lastLogged: string | null = null;
  /** Whether a camera's VISCA control answers (set by the app); gates the "one Tail 2 left" fallback. */
  isOnline: (id: string) => boolean = () => true;

  constructor(private runtimeOverride?: string) {}

  /** The user pointed the app at a runtime library (settings). Takes effect now if nothing is loaded yet. */
  setRuntimeOverride(p: string | undefined): NdiStatus {
    this.runtimeOverride = p;
    if (!this.lib) this.libError = null;
    return this.status();
  }

  /** The camera on stage (and both cameras of a scopes comparison): they get every frame even of a full-quality stream. */
  focus(ids: string | readonly string[] | null): void {
    this.focused = new Set(ids === null ? [] : typeof ids === 'string' ? [ids] : ids);
  }

  /** Load the runtime once; safe to call repeatedly. */
  private ensureLib(): NdiLib | null {
    if (this.lib || this.libError) return this.lib;
    const found = findNdiRuntime(this.runtimeOverride);
    if (!found) {
      this.libError = ndiNotFoundMessage(this.runtimeOverride);
      if (this.lastLogged !== this.libError) logger.warn('ndi', this.libError);
      this.lastLogged = this.libError;
      return null;
    }
    try {
      this.lib = new NdiLib(found.path);
      logger.info('ndi', `runtime ${this.lib.version} loaded from ${found.path} (${found.from})`);
      this.lastLogged = null;
      // Receivers that gave up while the runtime was missing get another go.
      for (const r of this.receivers.values()) if (r.state.state === 'unavailable' && !r.stop) r.done = this.run(r);
    } catch (e) {
      this.libError = `NDI runtime at ${found.path} could not be loaded: ${errMsg(e)}`;
      if (this.lastLogged !== this.libError) logger.error('ndi', this.libError);
      this.lastLogged = this.libError;
    }
    return this.lib;
  }

  /** Asked by the camera dialog; while nothing is loaded it looks again, so installing the runtime needs no restart. */
  status(): NdiStatus {
    if (!this.lib) this.libError = null;
    const lib = this.ensureLib();
    return lib ? { available: true, runtimePath: lib.path, version: lib.version } : { available: false, error: this.libError ?? undefined, downloadUrl: ndiRuntimeDownloadUrl() };
  }

  /**
   * List the NDI sources on the network (plus the cameras' IPs as hints), waiting up to `waitMs`. `extraIp` makes discovery ask that address directly, which finds
   * devices that do not announce themselves over mDNS (or sit on another subnet). Calls are serialised so
   * the finder is never destroyed underneath a wait that is still running.
   */
  async sources(waitMs = 1500, extraIp?: string): Promise<NdiSource[]> {
    const lib = this.ensureLib();
    if (!lib) return [];
    if (extraIp) this.hint(extraIp);
    const run = async (): Promise<NdiSource[]> => {
      if (this.finderStale && this.finder) {
        lib.findDestroy(this.finder);
        this.finder = null;
      }
      this.finderStale = false;
      if (!this.finder) this.finder = lib.findCreate([...this.extraIps]);
      await lib.findWait(this.finder, waitMs).catch(() => false);
      return lib
        .findSources(this.finder)
        .filter((s) => s.p_ndi_name)
        .map((s) => ({ name: s.p_ndi_name!, url: s.p_url_address ?? '' }));
    };
    const p = this.finderBusy.then(run, run);
    this.finderBusy = p.catch(() => undefined);
    return p;
  }

  /** Tell discovery about a camera's IP so it is found even across subnets. */
  private hint(ip: string): void {
    if (!ip || this.extraIps.has(ip)) return;
    this.extraIps.add(ip);
    this.finderStale = true; // recreated with the new address on the next discovery pass
  }

  subscribe(cfg: CameraConfig, wc: WebContents): void {
    if (cfg.videoSource !== 'ndi') return;
    this.hint(cfg.host);
    let r = this.receivers.get(cfg.id);
    if (r && (r.cfg.videoUrl !== cfg.videoUrl || r.cfg.host !== cfg.host)) {
      void this.stop(cfg.id);
      r = undefined;
    }
    if (!r) {
      r = { cfg, subscribers: new Set(), stop: false, done: Promise.resolve(), inst: null, source: null, seen: [], state: { id: cfg.id, state: 'idle' }, noPicture: new NoPictureLog(), gate: new FrameGate(), frames: 0 };
      this.receivers.set(cfg.id, r);
      r.done = this.run(r);
    }
    r.subscribers.add(wc);
    if (!this.watched.has(wc)) {
      this.watched.add(wc);
      wc.once('destroyed', () => [...this.receivers.keys()].forEach((id) => this.unsubscribe(id, wc)));
    }
    this.send(wc, 'ndi:state', r.state);
  }

  unsubscribe(id: string, wc: WebContents): void {
    const r = this.receivers.get(id);
    if (!r) return;
    r.subscribers.delete(wc);
    if (r.subscribers.size === 0) void this.stop(id);
  }

  /** Config changed: start over for the same subscribers, plus the window it was changed in (new to NDI if the source was another kind). */
  update(cfg: CameraConfig, wc: WebContents): void {
    const r = this.receivers.get(cfg.id);
    // On Auto the name can decide which source matches; otherwise a new name does not touch a running picture.
    const same = !!r && cfg.videoSource === 'ndi' && r.cfg.videoUrl === cfg.videoUrl && r.cfg.host === cfg.host && (r.cfg.name === cfg.name || parseNdiAddress(cfg.videoUrl).name !== '');
    if (same && r.state.state === 'receiving') {
      r.cfg = cfg;
      return;
    }
    const subs = new Set(r?.subscribers).add(wc);
    void this.stop(cfg.id);
    for (const sub of subs) this.subscribe(cfg, sub);
  }

  /** Ask the receiver to stop; resolves once its NDI instance has been destroyed. */
  stop(id: string): Promise<void> {
    const r = this.receivers.get(id);
    if (!r) return Promise.resolve();
    r.stop = true;
    this.receivers.delete(id);
    return r.done;
  }

  /**
   * Stop every receiver and wait (bounded) until they are gone, then shut the runtime down.
   * Exiting the process while receivers are still alive hangs it inside the NDI runtime's unload.
   */
  async stopAll(): Promise<void> {
    const pending = [...this.receivers.keys()].map((id) => this.stop(id));
    await Promise.race([Promise.all(pending), sleep(STOP_TIMEOUT_MS)]);
    await Promise.race([this.finderBusy, sleep(1600)]);
    if (this.finder && this.lib) this.lib.findDestroy(this.finder);
    this.finder = null;
    if (this.lib) {
      try {
        this.lib.destroy();
      } catch {
        /* ignore */
      }
      this.lib = null;
    }
  }

  private setState(r: Receiver, state: NdiStateMessage['state'], message?: string): void {
    if (r.state.state === state && r.state.message === message) return;
    const why = r.noPicture.note(state, message);
    if (why) logger.warn('ndi', `${r.cfg.name}: no picture: ${why}`, r.cfg.id);
    r.state = { id: r.cfg.id, state, message, source: r.source ?? undefined };
    for (const wc of r.subscribers) this.send(wc, 'ndi:state', r.state);
  }

  /** Pick the camera's source: by exact name if configured, else the first source at the camera's IP. */
  private async resolveSource(r: Receiver): Promise<RawSource | null> {
    const list = await this.sources(1500);
    r.seen = list.map((s) => s.name);
    const wanted = parseNdiAddress(r.cfg.videoUrl).name;
    let match: NdiSource | undefined;
    if (wanted) {
      match = list.find((s) => s.name === wanted);
    } else {
      const others = [...this.receivers.values()].filter((o) => o !== r).map((o) => ({ host: o.cfg.host, source: o.source?.name ?? null }));
      match = pickAutoSource(list, r.cfg, others, this.isOnline(r.cfg.id));
    }
    if (!match) return null;
    r.source = match;
    return { p_ndi_name: match.name, p_url_address: match.url || null };
  }

  /** Receive until told to stop. An error is shown, and then everything starts over: nobody is there to restart a camera mid-show. */
  private async run(r: Receiver): Promise<void> {
    const lib = this.ensureLib();
    if (!lib) {
      this.setState(r, 'unavailable', this.libError ?? 'NDI runtime not available');
      return;
    }
    let logged = '';
    while (!r.stop) {
      try {
        await this.receive(r, lib);
      } catch (e) {
        const why = errMsg(e);
        if (why !== logged) logger.error('ndi', `${r.cfg.name}: ${why}`, r.cfg.id);
        logged = why;
        this.setState(r, 'error', why);
        if (r.inst) {
          try {
            lib.recvDestroy(r.inst);
          } catch {
            /* ignore */
          }
          r.inst = null;
        }
        r.source = null;
        r.frames = 0;
        if (!r.stop) await sleep(RESOLVE_RETRY_MS);
      }
    }
  }

  private async receive(r: Receiver, lib: NdiLib): Promise<void> {
    const { name: wanted, high: wantHigh } = parseNdiAddress(r.cfg.videoUrl);
    while (!r.stop) {
      // ---- find the source ----
      this.setState(r, 'searching', wanted ? `looking for "${wanted}"` : r.cfg.host ? `looking for an NDI source at ${r.cfg.host}` : 'looking for NDI sources');
      let src: RawSource | null = null;
      while (!r.stop && !(src = await this.resolveSource(r))) {
        this.setState(
          r,
          'no-source',
          r.seen.length
            ? `no NDI source matches ${r.cfg.host || r.cfg.name}; on the network: ${r.seen.join(', ')} (pick one by name under Edit)`
            : r.cfg.host
              ? `no NDI source found for ${r.cfg.host} yet (is the device sending NDI?)`
              : 'no NDI sources on the network yet',
        );
        await sleep(RESOLVE_RETRY_MS);
      }
      if (r.stop || !src) break;
      // ---- connect ----
      this.setState(r, 'connecting', `connecting to ${src.p_ndi_name}`);
      logger.info('ndi', `${r.cfg.name}: connecting to "${src.p_ndi_name}" (${src.p_url_address ?? 'no url'})`, r.cfg.id);
      r.inst = lib.recvCreate(src, { colorFormat: COLOR_RGBX_RGBA, bandwidth: wantHigh ? BANDWIDTH_HIGHEST : BANDWIDTH_LOWEST, name: `EZY CTRL ${r.cfg.name}` });
      lib.recvConnect(r.inst, src);
      r.gate = new FrameGate();
      let idleSince = Date.now();
      // ---- capture loop ----
      while (!r.stop) {
        const { type, frame } = await lib.recvCapture(r.inst, CAPTURE_TIMEOUT_MS);
        if (r.stop) {
          if (type === NDI_FRAME_VIDEO) lib.recvFreeVideo(r.inst, frame);
          break;
        }
        if (type === NDI_FRAME_VIDEO) {
          idleSince = Date.now();
          const now = Date.now();
          if (r.gate.pass(now, frame.xres, frame.yres, this.focused.has(r.cfg.id))) {
            try {
              const data = lib.copyVideo(frame);
              r.frames += 1;
              if (r.frames === 1) {
                logger.info('ndi', `${r.cfg.name}: receiving ${frame.xres}x${frame.yres} @ ${frame.frame_rate_N}/${frame.frame_rate_D} fps`, r.cfg.id);
              }
              // On every frame, not just the first: the picture may be back after a gap, or have changed size.
              this.setState(r, 'receiving', `${frame.xres}×${frame.yres}`);
              const msg: NdiFrame = { id: r.cfg.id, width: frame.xres, height: frame.yres, stride: frame.line_stride_in_bytes, data, ts: now };
              for (const wc of r.subscribers) this.send(wc, 'ndi:frame', msg);
            } finally {
              lib.recvFreeVideo(r.inst, frame);
            }
          } else {
            lib.recvFreeVideo(r.inst, frame);
          }
        } else if (type === NDI_FRAME_ERROR) {
          logger.warn('ndi', `${r.cfg.name}: receiver reported an error; reconnecting`, r.cfg.id);
          break;
        } else if (Date.now() - idleSince > 5000) {
          // Nothing for 5 s: the source may have gone (camera switched mode, network change). Re-resolve.
          this.setState(r, 'no-source', `no video from ${src.p_ndi_name} for 5 s; looking again`);
          if (lib.recvConnections(r.inst) === 0 || Date.now() - idleSince > 10000) break;
        }
      }
      lib.recvDestroy(r.inst);
      r.inst = null;
      r.source = null;
      r.frames = 0;
    }
  }

  private send(wc: WebContents, channel: string, payload: unknown): void {
    if (!wc.isDestroyed()) wc.send(channel, payload);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
