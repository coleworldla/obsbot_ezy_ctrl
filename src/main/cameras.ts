/**
 * Owns one Tail2 connection per configured camera and polls position for the UI.
 */
import type { CameraConfig, CameraLiveState, CameraStatus, TestResult } from '../shared/types';
import { errMsg, logger } from './log';
import type { CameraStore } from './store/cameras';
import { Tail2 } from './visca/tail2';

const POLL_MS = 500;
const STATE_EVERY_POLLS = 4; // live state (tracking, record, focus mode …) every 2 s
const FAILS_BEFORE_OFFLINE = 3;

/** Error text for the UI; a VISCA timeout on macOS usually means the Local Network permission is off or the Mac is on another network. */
function describe(e: unknown): string {
  const msg = errMsg(e);
  if (/no reply/i.test(msg) && process.platform === 'darwin') return `${msg} (macOS: System Settings → Privacy & Security → Local Network → allow EZY CTRL; and is the Mac on the camera's network?)`;
  return msg;
}

export class CameraManager {
  private readonly cams = new Map<string, Tail2>();
  private readonly status = new Map<string, CameraStatus>();
  private readonly failures = new Map<string, number>();
  private readonly stateWarned = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  /** Per connection: is a poll still waiting for its answer, and how many there have been. */
  private readonly polls = new WeakMap<Tail2, { busy: boolean; count: number }>();

  constructor(
    private readonly store: CameraStore,
    private readonly emit: (s: CameraStatus) => void,
  ) {}

  startPolling(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.pollAll(), POLL_MS);
  }

  /** Stop every camera that is still panning or zooming. */
  halt(): void {
    for (const cam of this.cams.values()) if (cam.isOpen) void cam.halt().catch(() => undefined);
  }

  stopAll(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const cam of this.cams.values()) cam.close();
    this.cams.clear();
  }

  async connect(id: string): Promise<CameraStatus> {
    const cfg = this.store.get(id);
    if (!cfg) throw new Error(`camera ${id} not found`);
    if (cfg.kind === 'monitor') {
      // Video only: nothing to control, nothing to poll.
      if (this.cams.has(id)) this.disconnect(id);
      return this.push({ id, connected: false, updatedAt: Date.now() });
    }
    let cam = this.cams.get(id);
    if (!cam) {
      cam = new Tail2(cfg.host, cfg.viscaPort);
      cam.onUnsupported = (name, error) => logger.warn('visca', `${this.label(id)}: camera did not answer the "${name}" inquiry (${error}); showing the last commanded or default value`, id);
      this.cams.set(id, cam);
      logger.info('visca', `${cfg.name}: connecting to ${cfg.host}:${cfg.viscaPort}`, id);
    }
    if (!cam.isOpen) await cam.open();
    return this.probe(id, cam);
  }

  disconnect(id: string): void {
    const had = this.cams.has(id);
    this.cams.get(id)?.close();
    this.cams.delete(id);
    this.failures.delete(id);
    if (had) logger.info('visca', `${this.label(id)}: disconnected`, id);
    this.push({ id, connected: false, updatedAt: Date.now() });
  }

  /** Close a camera that is leaving the rack (opening a show) and drop its status. */
  forget(id: string): void {
    this.cams.get(id)?.close();
    this.cams.delete(id);
    this.failures.delete(id);
    this.status.delete(id);
    this.stateWarned.delete(id);
  }

  /** Reconnect with a fresh config (host/port may have changed). */
  async reconnect(cfg: CameraConfig): Promise<void> {
    this.disconnect(cfg.id);
    await this.connect(cfg.id).catch(() => undefined);
  }

  get(id: string): Tail2 {
    const cam = this.cams.get(id);
    if (!cam || !cam.isOpen) throw new Error('camera not connected');
    return cam;
  }

  statuses(): CameraStatus[] {
    return [...this.status.values()];
  }

  /** One-off probe used by the Add-camera dialog; does not keep the socket. */
  static async test(host: string, port: number): Promise<TestResult> {
    const cam = new Tail2(host, port, { timeoutMs: 1500 });
    try {
      await cam.open();
      const t0 = Date.now();
      const position = await cam.position();
      logger.info('visca', `test ${host}:${port}: reply in ${Date.now() - t0} ms`);
      return { ok: true, latencyMs: Date.now() - t0, position };
    } catch (e) {
      logger.warn('visca', `test ${host}:${port}: ${describe(e)}`);
      return { ok: false, error: describe(e) };
    } finally {
      cam.close();
    }
  }

  private label(id: string): string {
    return this.store.get(id)?.name ?? id;
  }

  private async probe(id: string, cam: Tail2, withState = true): Promise<CameraStatus> {
    const t0 = Date.now();
    const prev = this.status.get(id);
    // Removed or reconnected while it was being asked: what comes back is about a connection that is gone.
    const gone = () => this.cams.get(id) !== cam;
    const closed = (): CameraStatus => this.status.get(id) ?? { id, connected: false, updatedAt: Date.now() };
    try {
      const position = await cam.position();
      if (gone()) return closed();
      const latencyMs = Date.now() - t0;
      this.failures.set(id, 0);
      if (!prev?.connected) logger.info('visca', `${this.label(id)}: online, ${latencyMs} ms round trip`, id);
      let state = prev?.state;
      if (withState || !state) {
        try {
          state = await cam.liveState(prev?.state);
        } catch (e) {
          if (!gone() && !this.stateWarned.has(id)) {
            this.stateWarned.add(id);
            logger.warn('visca', `${this.label(id)}: state inquiry failed (${errMsg(e)})`, id);
          }
        }
      }
      if (gone()) return closed();
      return this.push({ id, connected: true, latencyMs, position, state, updatedAt: Date.now() });
    } catch (e) {
      if (gone()) return closed();
      const n = (this.failures.get(id) ?? 0) + 1;
      this.failures.set(id, n);
      const connected = n < FAILS_BEFORE_OFFLINE && (prev?.connected ?? false);
      if (n === 1 && prev?.connected) logger.warn('visca', `${this.label(id)}: ${describe(e)}`, id);
      if (n === FAILS_BEFORE_OFFLINE) logger.error('visca', `${this.label(id)}: offline after ${n} failed polls (${describe(e)})`, id);
      return this.push({
        id,
        connected,
        lastError: describe(e),
        position: prev?.position,
        state: prev?.state,
        updatedAt: Date.now(),
      });
    }
  }

  /** Fold values a settings change just read back into the polled state, so the stage shows them at once. */
  noteState(id: string, patch: Partial<CameraLiveState>): void {
    const s = this.status.get(id);
    if (s?.state) this.push({ ...s, state: { ...s.state, ...patch }, updatedAt: Date.now() });
  }

  /** Re-read the live state right away (after the panel changed something). */
  async refreshState(id: string): Promise<CameraStatus> {
    return this.probe(id, this.get(id), true);
  }

  /** Each camera at its own pace: one that does not answer (1.5 s a try) must not hold up the others. */
  private pollAll(): void {
    for (const [id, cam] of this.cams) {
      const p = this.polls.get(cam) ?? { busy: false, count: 0 };
      this.polls.set(cam, p);
      if (p.busy || !cam.isOpen) continue;
      p.busy = true;
      p.count += 1;
      void this.probe(id, cam, p.count % STATE_EVERY_POLLS === 0)
        .catch(() => undefined)
        .finally(() => {
          p.busy = false;
        });
    }
  }

  private push(s: CameraStatus): CameraStatus {
    this.status.set(s.id, s);
    this.emit(s);
    return s;
  }
}
