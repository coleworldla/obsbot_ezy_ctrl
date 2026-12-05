/**
 * Where the scopes get their pictures: the latest frame of each watched camera, from whatever its video
 * source is.
 *   NDI                 the RGBA frames the main process already sends for the views;
 *   RTSP / SRT / demo   the camera's playing <video> (video/player.ts), which the GPU reads directly;
 *   Webcam              a stream of its own, open only while the camera is watched;
 *   Web UI              nothing: the camera's page is drawn by a webview, its pixels never reach the app.
 * A camera is watched only while a scope view shows it, so nothing here runs with the Scopes page closed.
 */
import { packRgba } from '../../../shared/scopes/layout';
import type { CameraConfig } from '../../../shared/types';
import { onNdiFrame } from '../video/ndi';
import { getPlayer } from '../video/player';
import { openWebcam } from '../video/webcam';
import type { FrameLike } from './gl';

/** What the scopes runtime needs: to hear about new frames of a camera, and to get its latest one. */
export interface FrameSource {
  onFrame(key: string, cb: () => void): () => void;
  latest(key: string): FrameLike | null;
}

const EMPTY = new Uint8Array(0);
/** A playing video is read at most this often (about 30 pictures a second), whatever the screen's refresh rate. */
const VIDEO_FRAME_MS = 30;

type Push = (frame: Omit<FrameLike, 'seq'>) => void;

interface Watch {
  listeners: Set<() => void>;
  frame: FrameLike | null;
  /** The source it was started for; a camera edited to another source or address is started over. */
  source: string;
  stop: () => void;
}

const sourceOf = (c: CameraConfig | undefined): string => (c ? `${c.videoSource}|${c.videoUrl}` : '');

/**
 * A new frame whenever the video has moved on. The picture itself is read by the GPU from the element at
 * analysis time, so this works for a video that is not on screen (the camera on stage while Scopes is open).
 */
function watchVideo(el: HTMLVideoElement, push: Push): () => void {
  let raf = 0;
  let lastTime = -1;
  let lastAt = 0;
  const tick = (): void => {
    raf = requestAnimationFrame(tick);
    if (el.readyState < 2 || !el.videoWidth || !el.videoHeight) return;
    const now = performance.now();
    if (el.currentTime === lastTime || now - lastAt < VIDEO_FRAME_MS) return;
    lastTime = el.currentTime;
    lastAt = now;
    push({ width: el.videoWidth, height: el.videoHeight, data: EMPTY, image: { el, sx: 0, sy: 0, sw: el.videoWidth, sh: el.videoHeight } });
  };
  raf = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(raf);
}

export class CameraFrames implements FrameSource {
  private readonly cameras = new Map<string, CameraConfig>();
  private readonly watches = new Map<string, Watch>();
  private seq = 0;

  /** The rack as it is now. A watched camera whose source changed is picked up from its new source. */
  setCameras(list: readonly CameraConfig[]): void {
    this.cameras.clear();
    for (const c of list) this.cameras.set(c.id, c);
    for (const [id, w] of this.watches) if (w.source !== sourceOf(this.cameras.get(id))) this.start(id, w);
  }

  onFrame(key: string, cb: () => void): () => void {
    let w = this.watches.get(key);
    if (!w) {
      w = { listeners: new Set(), frame: null, source: '', stop: () => undefined };
      this.watches.set(key, w);
      this.start(key, w);
    }
    w.listeners.add(cb);
    const watch = w;
    return () => {
      if (!watch.listeners.delete(cb) || watch.listeners.size) return;
      watch.stop();
      if (this.watches.get(key) === watch) this.watches.delete(key);
    };
  }

  latest(key: string): FrameLike | null {
    return this.watches.get(key)?.frame ?? null;
  }

  private start(id: string, w: Watch): void {
    w.stop();
    w.frame = null;
    const cam = this.cameras.get(id);
    w.source = sourceOf(cam);
    w.stop = cam ? this.open(cam, w) : () => undefined;
  }

  /** Starts delivering the camera's frames into `w`; returns how to stop. */
  private open(cam: CameraConfig, w: Watch): () => void {
    const push: Push = (frame) => {
      w.frame = { ...frame, seq: ++this.seq };
      for (const cb of [...w.listeners]) cb();
    };
    switch (cam.videoSource) {
      case 'ndi':
        return onNdiFrame(cam.id, (f) => {
          const data = packRgba(f.data, f.width, f.height, f.stride);
          if (data.length) push({ width: f.width, height: f.height, data });
        });
      case 'rtsp':
      case 'srt':
      case 'demo':
        return watchVideo(getPlayer(cam.id).el, push);
      case 'webcam': {
        const el = document.createElement('video');
        el.muted = true;
        el.playsInline = true;
        let stopped = false;
        let stream: MediaStream | null = null;
        let stopVideo = (): void => undefined;
        openWebcam(cam.videoUrl)
          .then((s) => {
            if (stopped) {
              s.getTracks().forEach((t) => t.stop());
              return;
            }
            stream = s;
            el.srcObject = s;
            void el.play().catch(() => undefined);
            stopVideo = watchVideo(el, push);
          })
          .catch((e: unknown) => void window.ezy?.log.report('warn', `scopes: webcam source for ${cam.name}: ${e instanceof Error ? e.message : String(e)}`));
        return () => {
          stopped = true;
          stopVideo();
          stream?.getTracks().forEach((t) => t.stop());
          el.srcObject = null;
        };
      }
      case 'webui':
        return () => undefined;
    }
  }
}
