import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BANDWIDTH_HIGHEST, BANDWIDTH_LOWEST, NDI_FRAME_NONE, NDI_FRAME_VIDEO } from '../src/main/ndi/lib';
import { logger } from '../src/main/log';
import { NdiManager } from '../src/main/ndi/manager';
import type { CameraConfig, NdiStateMessage } from '../src/shared/types';

const SOURCE = 'TAIL 2 (Stage Left)';
let video: boolean;
let bandwidths: number[];
let broken: boolean;

const lib = {
  path: 'fake',
  version: 'fake',
  findCreate: () => ({}),
  findWait: async () => true,
  findSources: () => [{ p_ndi_name: SOURCE, p_url_address: '127.0.0.1:5961' }],
  findDestroy: () => undefined,
  recvCreate: (_s: unknown, o: { bandwidth: number }) => {
    if (broken) throw new Error('receiver could not be created');
    bandwidths.push(o.bandwidth);
    return {};
  },
  recvConnect: () => undefined,
  recvCapture: async () => {
    await new Promise((r) => setTimeout(r, 500));
    return { type: video ? NDI_FRAME_VIDEO : NDI_FRAME_NONE, frame: { xres: 640, yres: 360, line_stride_in_bytes: 2560, frame_rate_N: 30, frame_rate_D: 1 } };
  },
  recvFreeVideo: () => undefined,
  copyVideo: () => new Uint8Array(4),
  recvConnections: () => 1,
  recvDestroy: () => undefined,
  destroy: () => undefined,
};

class FakeWindow extends EventEmitter {
  states: NdiStateMessage[] = [];
  isDestroyed = () => false;
  send = (channel: string, m: NdiStateMessage) => void (channel === 'ndi:state' && this.states.push(m));
}
const cam = (videoSource: CameraConfig['videoSource'], videoUrl = '') => ({ id: 'c', name: 'Cam', host: '127.0.0.1', viscaPort: 52381, videoSource, videoUrl }) as CameraConfig;

let ndi: NdiManager;
let win: FakeWindow;
const wc = () => win as unknown as WebContents;
const last = () => win.states.at(-1)?.state;

beforeEach(() => {
  vi.useFakeTimers();
  video = true;
  bandwidths = [];
  broken = false;
  win = new FakeWindow();
  ndi = new NdiManager();
  (ndi as unknown as { lib: unknown }).lib = lib;
});
afterEach(async () => {
  const done = ndi.stopAll();
  await vi.advanceTimersByTimeAsync(5000);
  await done;
  vi.useRealTimers();
});

describe('NDI receiver', () => {
  it('says "receiving" again when the picture comes back after a gap', async () => {
    ndi.subscribe(cam('ndi'), wc());
    await vi.advanceTimersByTimeAsync(2000);
    expect(last()).toBe('receiving');
    video = false;
    await vi.advanceTimersByTimeAsync(6500);
    expect(last()).toBe('no-source');
    video = true;
    await vi.advanceTimersByTimeAsync(1500);
    expect(last()).toBe('receiving');
  });

  it('a source name with bandwidth=high finds the source and asks for the full-quality stream', async () => {
    ndi.subscribe(cam('ndi', `${SOURCE}?bandwidth=high`), wc());
    await vi.advanceTimersByTimeAsync(2000);
    expect(last()).toBe('receiving');
    expect(bandwidths).toEqual([BANDWIDTH_HIGHEST]);
  });

  it('a plain source name gets the preview stream', async () => {
    ndi.subscribe(cam('ndi', SOURCE), wc());
    await vi.advanceTimersByTimeAsync(2000);
    expect(bandwidths).toEqual([BANDWIDTH_LOWEST]);
  });

  it('starts for a camera switched from RTSP to NDI', async () => {
    ndi.update(cam('ndi'), wc());
    await vi.advanceTimersByTimeAsync(2000);
    expect(last()).toBe('receiving');
  });

  it('tries again after an error, and logs a lasting one once', async () => {
    const errors = vi.spyOn(logger, 'error');
    broken = true;
    ndi.subscribe(cam('ndi'), wc());
    await vi.advanceTimersByTimeAsync(20000);
    expect(win.states.some((s) => s.state === 'error' && s.message?.includes('could not be created'))).toBe(true);
    expect(errors).toHaveBeenCalledTimes(1);
    broken = false;
    await vi.advanceTimersByTimeAsync(6000);
    expect(last()).toBe('receiving');
  });

  it('listens for the window closing once', async () => {
    for (let i = 0; i < 20; i++) ndi.subscribe(cam('ndi'), wc());
    expect(win.listenerCount('destroyed')).toBe(1);
  });
});
