import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchWebcam } from '../../src/renderer/src/video/webcam';

/** One USB camera that can be pulled out and put back. */
class Track extends EventTarget {
  stopped = false;
  stop = () => void (this.stopped = true);
}
let plugged: boolean;
let tracks: Track[];
let asked: number;
const events: string[] = [];
const watch = () =>
  watchWebcam('device-1', {
    picture: () => events.push('picture'),
    lost: (e, first) => events.push(`lost ${(e as Error).name}${first ? ' first' : ''}`),
  });
const unplug = () => {
  plugged = false;
  tracks.at(-1)!.dispatchEvent(new Event('ended'));
};

beforeEach(() => {
  vi.useFakeTimers();
  plugged = true;
  tracks = [];
  asked = 0;
  events.length = 0;
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: async () => {
        asked++;
        if (!plugged) throw Object.assign(new Error('gone'), { name: 'NotFoundError' });
        const t = new Track();
        tracks.push(t);
        return { getTracks: () => [t], getVideoTracks: () => [t] };
      },
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a webcam picture', () => {
  it('is reported lost when the device is unplugged, and comes back when it is plugged in again', async () => {
    const stop = watch();
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toEqual(['picture']);
    unplug();
    expect(events).toEqual(['picture', 'lost NotFoundError first']);
    await vi.advanceTimersByTimeAsync(10000);
    expect(events.slice(2).every((e) => e === 'lost NotFoundError')).toBe(true); // one outage, reported as new once
    plugged = true;
    await vi.advanceTimersByTimeAsync(4000);
    expect(events.at(-1)).toBe('picture');
    expect(tracks).toHaveLength(2);
    stop();
  });

  it('starts by itself when the device is plugged in after the app', async () => {
    plugged = false;
    const stop = watch();
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toEqual(['lost NotFoundError first']);
    plugged = true;
    await vi.advanceTimersByTimeAsync(4000);
    expect(events.at(-1)).toBe('picture');
    stop();
  });

  it('stopping lets go of the device and does not open it again', async () => {
    const stop = watch();
    stop(); // before the device has opened
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toEqual([]);
    expect(tracks[0].stopped).toBe(true);
    const again = watch();
    await vi.advanceTimersByTimeAsync(0);
    unplug();
    again();
    const before = asked;
    await vi.advanceTimersByTimeAsync(10000);
    expect(asked).toBe(before);
  });
});
