import { describe, expect, it } from 'vitest';
import { FrameGate } from '../src/main/ndi/framegate';

/** Feed a gate frames at the given arrival times; returns how many it lets through. */
function passed(times: number[], width: number, height: number, focused: boolean): number {
  const gate = new FrameGate();
  return times.filter((t) => gate.pass(t, width, height, focused)).length;
}

/** One second of arrivals at `fps`, each nudged by up to `jitter` ms either way (deterministic). */
function arrivals(fps: number, jitter = 0, seconds = 1): number[] {
  const out: number[] = [];
  for (let i = 0; i < fps * seconds; i++) out.push(1000 + (i * 1000) / fps + (i % 2 ? jitter : -jitter));
  return out;
}

describe('which NDI frames reach the window', () => {
  it('passes every frame of a 60 fps camera on stage', () => {
    expect(passed(arrivals(60), 640, 360, true)).toBe(60);
  });

  it('passes every frame of a 30 fps camera on stage, even when frames arrive unevenly', () => {
    expect(passed(arrivals(30, 6), 640, 360, true)).toBe(30);
  });

  it('passes every frame of a preview stream in the rack too', () => {
    expect(passed(arrivals(30, 6), 640, 360, false)).toBe(30);
    expect(passed(arrivals(60), 640, 360, false)).toBe(60);
  });

  it('passes every frame of a full-quality stream on stage', () => {
    expect(passed(arrivals(60), 1920, 1080, true)).toBe(60);
  });

  it('thins a full-quality stream in the rack to a few frames a second', () => {
    const n = passed(arrivals(60, 0, 2), 1920, 1080, false);
    expect(n).toBeGreaterThanOrEqual(14);
    expect(n).toBeLessThanOrEqual(17);
  });

  it('lets the first frame through at once', () => {
    const gate = new FrameGate();
    expect(gate.pass(5, 1920, 1080, false)).toBe(true);
  });
});
