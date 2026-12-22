/**
 * One VideoStream per camera, fanned out to renderer windows over IPC.
 *
 * Messages sent on channel 'video:event':
 *   { kind: 'start', id, session, codec, init }   new stream session; init segment (ftyp+moov)
 *   { kind: 'segment', id, session, data }         one moof+mdat
 *   { kind: 'end', id, session, reason }           ffmpeg died; a restart follows automatically
 */
import type { WebContents } from 'electron';
import { isStreamed, type CameraConfig, type VideoEvent } from '../../shared/types';
import { VideoStream } from './stream';

interface Entry {
  stream: VideoStream;
  cfg: CameraConfig;
  subscribers: Set<WebContents>;
}

export class VideoManager {
  private readonly entries = new Map<string, Entry>();
  /** The last session number per camera. A stream that is started over goes on from there, so the player can tell old from new. */
  private readonly sessions = new Map<string, number>();
  /** Windows whose closing is being listened for. */
  private readonly watched = new WeakSet<WebContents>();

  constructor(
    private readonly log: (line: string) => void = () => undefined,
    private readonly logError: (line: string) => void = log,
  ) {}

  /** Start (or keep) streaming a camera and deliver frames to `wc`. */
  subscribe(cfg: CameraConfig, wc: WebContents): void {
    if (!isStreamed(cfg.videoSource)) return;
    let entry = this.entries.get(cfg.id);
    if (entry && (entry.cfg.videoUrl !== cfg.videoUrl || entry.cfg.videoSource !== cfg.videoSource)) {
      this.stop(cfg.id);
      entry = undefined;
    }
    if (!entry) {
      entry = { stream: this.createStream(cfg), cfg, subscribers: new Set() };
      this.entries.set(cfg.id, entry);
      entry.stream.start();
    }
    entry.subscribers.add(wc);
    if (!this.watched.has(wc)) {
      this.watched.add(wc);
      wc.once('destroyed', () => [...this.entries.keys()].forEach((id) => this.unsubscribe(id, wc)));
    }
    // Late joiner: replay the current init segment so it can start decoding immediately.
    if (entry.stream.init) {
      this.send(wc, { kind: 'start', id: cfg.id, session: entry.stream.session, codec: entry.stream.codec, init: entry.stream.init });
    }
  }

  unsubscribe(id: string, wc: WebContents): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.subscribers.delete(wc);
    if (entry.subscribers.size === 0) this.stop(id);
  }

  stop(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.stream.stop();
    this.sessions.set(id, entry.stream.session);
    this.entries.delete(id);
  }

  stopAll(): void {
    for (const id of [...this.entries.keys()]) this.stop(id);
  }

  /** Config changed: restart for the same subscribers, plus the window it was changed in (which had no stream if the source was another kind). */
  update(cfg: CameraConfig, wc: WebContents): void {
    const entry = this.entries.get(cfg.id);
    if (entry && entry.stream.running && entry.cfg.videoUrl === cfg.videoUrl && entry.cfg.videoSource === cfg.videoSource) {
      entry.cfg = cfg; // a new name or control address does not touch the picture
      return;
    }
    const subs = new Set(entry?.subscribers).add(wc);
    if (entry) this.broadcast(cfg.id, { kind: 'end', id: cfg.id, session: entry.stream.session, reason: 'the video source was changed' });
    this.stop(cfg.id);
    for (const sub of subs) this.subscribe(cfg, sub);
  }

  private createStream(cfg: CameraConfig): VideoStream {
    const stream = new VideoStream(cfg.videoSource, cfg.videoUrl);
    stream.session = this.sessions.get(cfg.id) ?? 0;
    const name = () => this.entries.get(cfg.id)?.cfg.name ?? cfg.name;
    stream.on('init', (init: Buffer, codec: string | null) => {
      this.log(`[${name()}] stream ${stream.session} codec ${codec ?? 'unknown'}`);
      this.broadcast(cfg.id, { kind: 'start', id: cfg.id, session: stream.session, codec, init });
    });
    stream.on('segment', (data: Buffer) => {
      this.broadcast(cfg.id, { kind: 'segment', id: cfg.id, session: stream.session, data });
    });
    stream.on('exit', (reason: string) => {
      this.logError(`[${name()}] stream ${stream.session} ended: ${reason}`);
      this.broadcast(cfg.id, { kind: 'end', id: cfg.id, session: stream.session, reason });
    });
    stream.on('log', (line: string) => {
      if (/error|fail|refused|timed out|unauthorized|invalid|not found|denied/i.test(line)) this.logError(`[${name()}] ffmpeg: ${line}`);
    });
    return stream;
  }

  private broadcast(id: string, ev: VideoEvent): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    for (const wc of entry.subscribers) this.send(wc, ev);
  }

  private send(wc: WebContents, ev: VideoEvent): void {
    if (wc.isDestroyed()) return;
    wc.send('video:event', ev);
  }
}
