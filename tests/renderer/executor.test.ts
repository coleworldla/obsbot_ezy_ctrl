import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Invocation } from '../../src/shared/mapping';
import type { CameraConfig, CameraStatus } from '../../src/shared/types';

/** Every motion command the executor sent: [kind, camera, direction]. */
const sent: [string, string, string][] = [];
const ok = Promise.resolve(undefined);
vi.stubGlobal('window', {
  ezy: {
    ptz: { drive: (id: string, dir: string) => (sent.push(['ptz', id, dir]), ok), home: () => ok },
    zoom: { drive: (id: string, dir: string) => (sent.push(['zoom', id, dir]), ok), direct: () => ok },
    camera: { set: () => Promise.resolve({}) },
  },
  dispatchEvent: () => true,
  setTimeout,
  clearTimeout,
});

const { ActionExecutor } = await import('../../src/renderer/src/control/executor');

const cam = (id: string, name: string) => ({ id, name, host: '127.0.0.1', viscaPort: 52381, videoSource: 'demo', videoUrl: '' }) as CameraConfig;
const online = (id: string) => ({ id, connected: true }) as CameraStatus;

function setup() {
  const state = { selectedId: 'a' as string, status: { a: online('a'), b: online('b') } as Record<string, CameraStatus>, cameras: [cam('a', 'Left'), cam('b', 'Right')] };
  const noop = () => undefined;
  const ex = new ActionExecutor(() => ({
    cameras: state.cameras,
    selectedId: state.selectedId,
    status: state.status,
    presets: [],
    speed: { pan: 10, tilt: 10, zoom: 4 },
    setSpeed: noop,
    selectCamera: (id: string) => void (state.selectedId = id),
    recall: noop,
    savePreset: async () => undefined,
    clearActive: noop,
    camState: {},
    setCamState: noop,
    setTally: noop,
    toggleLog: noop,
    toggleMapping: noop,
    togglePanel: noop,
    toggleTrackBox: noop,
    toggleScopes: noop,
    saveShow: noop,
    openShow: noop,
  }));
  const run = (actionId: string, phase: Invocation['phase'], extra: Partial<Invocation> = {}) => ex.run({ actionId, phase, camera: null, ...extra });
  return { ex, state, run };
}

beforeEach(() => void (sent.length = 0));

describe('a held move belongs to the camera it started on', () => {
  it('releasing a jog after the stage changed stops the camera that is moving', () => {
    const { state, run } = setup();
    run('ptz.up', 'press');
    state.selectedId = 'b';
    run('ptz.up', 'release');
    expect(sent).toEqual([
      ['ptz', 'a', 'up'],
      ['ptz', 'a', 'stop'],
    ]);
  });

  it('the same for a held zoom', () => {
    const { state, run } = setup();
    run('zoom.tele', 'press');
    state.selectedId = 'b';
    run('zoom.tele', 'release');
    expect(sent).toEqual([
      ['zoom', 'a', 'tele'],
      ['zoom', 'a', 'stop'],
    ]);
  });

  it('a release without a press still stops the addressed camera (OSC stop buttons)', () => {
    const { run } = setup();
    run('ptz.up', 'release', { camera: 2 });
    expect(sent).toEqual([['ptz', 'b', 'stop']]);
  });

  it('a jog pinned to one camera and the same jog on the selected camera do not mix', () => {
    const { state, run } = setup();
    run('ptz.up', 'press', { camera: 2 });
    run('ptz.up', 'press');
    state.selectedId = 'b';
    run('ptz.up', 'release', { camera: 2 });
    run('ptz.up', 'release');
    expect(sent.slice(2)).toEqual([
      ['ptz', 'b', 'stop'],
      ['ptz', 'a', 'stop'],
    ]);
  });

  it('a stop is sent even when the camera has just missed a poll', () => {
    const { state, run } = setup();
    run('ptz.up', 'press');
    state.status = { ...state.status, a: { ...online('a'), connected: false } };
    run('ptz.up', 'release');
    expect(sent.at(-1)).toEqual(['ptz', 'a', 'stop']);
  });
});

describe('a controller that goes away', () => {
  it('stopAll stops every held button and every axis that is off centre, once', () => {
    const { ex, run } = setup();
    run('zoom.tele', 'press');
    run('ptz.pan', 'value', { value: 1, unit: 'natural', camera: 2 });
    run('ptz.tilt', 'value', { value: 0, unit: 'natural' });
    sent.length = 0;
    ex.stopAll();
    ex.stopAll();
    expect(sent).toEqual([
      ['zoom', 'a', 'stop'],
      ['ptz', 'b', 'stop'],
    ]);
  });
});

describe('a joystick axis on the selected camera', () => {
  it('stops the camera it was moving when the stage changes under it', () => {
    const { state, run } = setup();
    run('ptz.pan', 'value', { value: 1, unit: 'natural' });
    state.selectedId = 'b';
    run('ptz.pan', 'value', { value: 0, unit: 'natural' });
    expect(sent).toEqual([
      ['ptz', 'a', 'right'],
      ['ptz', 'a', 'stop'],
    ]);
  });

  it('moves the new camera, and only stops the old one', () => {
    const { state, run } = setup();
    run('ptz.pan', 'value', { value: 1, unit: 'natural' });
    state.selectedId = 'b';
    run('ptz.pan', 'value', { value: 0.9, unit: 'natural' });
    expect(sent).toEqual([
      ['ptz', 'a', 'right'],
      ['ptz', 'a', 'stop'],
      ['ptz', 'b', 'right'],
    ]);
  });

  it('stops even when the camera has just missed a poll', () => {
    const { state, run } = setup();
    run('ptz.pan', 'value', { value: 1, unit: 'natural' });
    state.status = { ...state.status, a: { ...online('a'), connected: false } };
    run('ptz.pan', 'value', { value: 0, unit: 'natural' });
    expect(sent.at(-1)).toEqual(['ptz', 'a', 'stop']);
  });

  it('noise inside the dead zone sends nothing: a stop would interrupt a preset recall', () => {
    const { run } = setup();
    for (const value of [0.02, 0.07, -0.05, 0.06]) run('ptz.pan', 'value', { value, unit: 'natural' });
    expect(sent).toEqual([]);
  });

  it('a value that arrived while the camera was offline is sent once it is back', () => {
    const { state, run } = setup();
    state.status = { ...state.status, a: { ...online('a'), connected: false } };
    run('ptz.pan', 'value', { value: 1, unit: 'natural' });
    expect(sent).toEqual([]);
    state.status = { ...state.status, a: online('a') };
    run('ptz.pan', 'value', { value: 1, unit: 'natural' });
    expect(sent).toEqual([['ptz', 'a', 'right']]);
  });
});
