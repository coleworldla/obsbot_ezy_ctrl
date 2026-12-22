import { describe, expect, it } from 'vitest';
import { ACTIONS, matchMappings, namesList, oscMapRows, parseBuiltinOsc, type Mapping } from '../src/shared/mapping';

const osc = (address: string, ...args: (number | string | boolean)[]) => parseBuiltinOsc({ type: 'osc', address, args });

describe('built-in OSC: button releases', () => {
  it.each(['log', 'mapping', 'panel', 'trackbox', 'scopes'])('/app/%s toggles on the press and not again on the release', (what) => {
    expect(osc(`/app/${what}`, 1)).toMatchObject({ actionId: `${what}.toggle`, phase: 'press' });
    expect(osc(`/app/${what}`)).toMatchObject({ actionId: `${what}.toggle`, phase: 'press' });
    expect(osc(`/app/${what}`, 0)).toBeNull();
  });

  it('/cam/select/<i> with a button value picks the camera in the address', () => {
    expect(osc('/cam/select/2', 1)).toEqual({ actionId: 'cam.select', phase: 'press', arg: 2 });
    expect(osc('/cam/select/2')).toEqual({ actionId: 'cam.select', phase: 'press', arg: 2 });
    expect(osc('/cam/select/2', 0)).toBeNull();
    expect(osc('/cam/select/stage_left', 1)).toEqual({ actionId: 'cam.select', phase: 'press', cameraName: 'stage_left' });
    expect(osc('/cam/select', 3)).toEqual({ actionId: 'cam.select', phase: 'press', arg: 3 });
  });
});

describe('OSC numbers that are not numbers', () => {
  it.each([NaN, Infinity, -Infinity, 'NaN', 'Infinity'])('%s moves nothing', (v) => {
    expect(osc('/cam/1/ptz/pan', v)).toBeNull();
    expect(osc('/cam/1/zoom', v)).toBeNull();
    const m: Mapping[] = [{ id: 'x', actionId: 'ptz.tilt', trigger: { type: 'osc', address: '/fader' } }];
    expect(matchMappings(m, { type: 'osc', address: '/fader', args: [v] })).toEqual([]);
  });
});

describe('OSC map', () => {
  it('lists every camera action the app answers to', () => {
    const rows = oscMapRows([{ id: 'c1', name: 'Stage Left' }], []).filter((r) => r.kind === 'in' && r.address.startsWith('/cam/stage_left/'));
    const listed = new Set(rows.map((r) => r.address));
    const missing = ACTIONS.filter((a) => a.osc.startsWith('/cam/{i}/') && !a.arg)
      .map((a) => a.osc.replace('{i}', 'stage_left'))
      .filter((a) => !listed.has(a));
    expect(missing).toEqual([]);
  });

  it('a preset called "Save" is listed by number: /preset/save saves instead of recalling', () => {
    const rows = oscMapRows([{ id: 'c1', name: 'Stage Left' }], [{ cameraId: 'c1', name: 'Save' }]);
    expect(rows.find((r) => r.desc.includes('"Save"'))?.address).toBe('/cam/stage_left/preset/1');
    expect(namesList([{ id: 'c1', name: 'Stage Left' }], [{ cameraId: 'c1', name: 'Active' }])[1].address).toBe('/cam/stage_left/preset/1');
  });
});
