import { describe, expect, it } from 'vitest';
import { NoPictureLog } from '../src/main/ndi/nopicture';

describe('logging why a camera has no picture', () => {
  it('logs the reason the first time', () => {
    const log = new NoPictureLog();
    expect(log.note('no-source', 'no NDI source found for <ip a> yet (is the device sending NDI?)')).toBe('no NDI source found for <ip a> yet (is the device sending NDI?)');
  });

  it('stays quiet while the same reason repeats, even with other states in between', () => {
    const log = new NoPictureLog();
    log.note('no-source', 'no video from CAM for 5 s; looking again');
    expect(log.note('searching', 'looking for an NDI source at <ip a>')).toBeNull();
    expect(log.note('connecting', 'connecting to CAM')).toBeNull();
    expect(log.note('no-source', 'no video from CAM for 5 s; looking again')).toBeNull();
  });

  it('logs a new reason, but not one that flickers back', () => {
    const log = new NoPictureLog();
    log.note('no-source', 'on the network: A');
    expect(log.note('no-source', 'on the network: A, B')).toBe('on the network: A, B');
    expect(log.note('no-source', 'on the network: A')).toBeNull();
  });

  it('logs the same reason again after a picture arrived in between', () => {
    const log = new NoPictureLog();
    log.note('no-source', 'no video from CAM for 5 s; looking again');
    log.note('receiving', '640×360');
    expect(log.note('no-source', 'no video from CAM for 5 s; looking again')).toBe('no video from CAM for 5 s; looking again');
  });

  it('never logs states that already have their own log line or are not a problem', () => {
    const log = new NoPictureLog();
    for (const s of ['idle', 'searching', 'connecting', 'receiving', 'error', 'unavailable'] as const) expect(log.note(s, 'something')).toBeNull();
    expect(log.note('no-source', undefined)).toBeNull();
  });

  it('stops after many different reasons in one outage, so a churning network cannot flood the log', () => {
    const log = new NoPictureLog();
    const logged = Array.from({ length: 50 }, (_, i) => log.note('no-source', `on the network: ${i}`)).filter(Boolean);
    expect(logged.length).toBe(20);
  });
});
