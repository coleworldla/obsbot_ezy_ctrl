import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CameraConfig, VideoEvent } from '../src/shared/types';

class FakeStream extends EventEmitter {
  static all: FakeStream[] = [];
  session = 0;
  init: Buffer | null = null;
  codec: string | null = null;
  running = false;
  constructor(
    readonly source: string,
    readonly url: string,
  ) {
    super();
    FakeStream.all.push(this);
  }
  start(): void {
    this.running = true;
    this.session += 1;
  }
  stop(): void {
    this.running = false;
  }
  play(): void {
    this.init = Buffer.from('init');
    this.emit('init', this.init, 'avc1.640028');
  }
}
vi.mock('../src/main/video/stream', () => ({ VideoStream: FakeStream }));
const { VideoManager } = await import('../src/main/video/manager');

class FakeWindow extends EventEmitter {
  got: VideoEvent[] = [];
  isDestroyed = () => false;
  send = (_channel: string, ev: VideoEvent) => void this.got.push(ev);
}
const cam = (videoSource: CameraConfig['videoSource'], videoUrl = '') => ({ id: 'c', name: 'Cam', host: '127.0.0.1', viscaPort: 52381, videoSource, videoUrl }) as CameraConfig;

let win: FakeWindow;
const wc = () => win as unknown as WebContents;
beforeEach(() => {
  FakeStream.all = [];
  win = new FakeWindow();
});

describe('changing a camera under Edit', () => {
  it('starts the stream of a camera switched from NDI to RTSP', () => {
    const m = new VideoManager();
    m.subscribe(cam('ndi'), wc());
    m.update(cam('rtsp', 'rtsp://127.0.0.1/live'), wc());
    expect(FakeStream.all.map((s) => [s.url, s.running])).toEqual([['rtsp://127.0.0.1/live', true]]);
  });

  it('a new address tells the picture it has ended and keeps counting sessions up', () => {
    const m = new VideoManager();
    m.subscribe(cam('rtsp', 'rtsp://127.0.0.1/a'), wc());
    FakeStream.all[0].play();
    m.update(cam('rtsp', 'rtsp://127.0.0.1/b'), wc());
    expect(win.got.map((e) => e.kind)).toEqual(['start', 'end']);
    FakeStream.all[1].play();
    const [first, , second] = win.got;
    expect(second.kind).toBe('start');
    expect(second.session).toBeGreaterThan(first.session);
  });

  it('renaming a camera does not restart its picture', () => {
    const m = new VideoManager();
    m.subscribe(cam('rtsp', 'rtsp://127.0.0.1/a'), wc());
    m.update({ ...cam('rtsp', 'rtsp://127.0.0.1/a'), name: 'New name' }, wc());
    expect(FakeStream.all.length).toBe(1);
    expect(FakeStream.all[0].running).toBe(true);
  });
});

describe('subscribing again and again', () => {
  it('listens for the window closing once, and stops everything when it does', () => {
    const m = new VideoManager();
    for (let i = 0; i < 20; i++) {
      m.subscribe(cam('demo'), wc());
      m.unsubscribe('c', wc());
    }
    m.subscribe(cam('demo'), wc());
    expect(win.listenerCount('destroyed')).toBe(1);
    win.emit('destroyed');
    expect(FakeStream.all.every((s) => !s.running)).toBe(true);
  });
});
