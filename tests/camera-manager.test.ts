import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CameraManager } from '../src/main/cameras';
import type { CameraStore } from '../src/main/store/cameras';
import type { CameraConfig, CameraStatus } from '../src/shared/types';
import { ScriptedCamera, until, type Request } from './fake-camera';

let good: ScriptedCamera;
let other: ScriptedCamera;
let configs: CameraConfig[];
let pushed: CameraStatus[];
let manager: CameraManager;

const cfg = (id: string, port: number) => ({ id, name: id, host: '127.0.0.1', viscaPort: port, videoSource: 'demo', videoUrl: '' }) as CameraConfig;

beforeEach(async () => {
  good = await new ScriptedCamera().start();
  other = await new ScriptedCamera().start();
  configs = [cfg('good', good.port), cfg('other', other.port)];
  pushed = [];
  manager = new CameraManager({ get: (id: string) => configs.find((c) => c.id === id) } as unknown as CameraStore, (s) => pushed.push(s));
});
afterEach(() => {
  manager.stopAll();
  good.stop();
  other.stop();
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('a camera taken away while it is being asked', () => {
  it('is not reported online by the answer that comes in afterwards', async () => {
    await manager.connect('good');
    const held: Request[] = [];
    good.on = (r) => (held.push(r), true);
    const probe = manager.refreshState('good');
    await until(() => held.length > 0);
    manager.disconnect('good');
    held.forEach((r) => good.answer(r));
    await probe;
    expect(pushed.at(-1)).toMatchObject({ id: 'good', connected: false });
    expect(manager.statuses().find((s) => s.id === 'good')?.connected).toBe(false);
  });

  it('leaves no status behind once it is forgotten', async () => {
    await manager.connect('good');
    good.on = () => true;
    const probe = manager.refreshState('good');
    await wait(20);
    manager.forget('good');
    await probe;
    expect(manager.statuses()).toEqual([]);
  });
});

describe('polling', () => {
  it('one silent camera does not slow the others down', async () => {
    await manager.connect('good');
    await manager.connect('other');
    other.on = () => true; // stops answering
    manager.startPolling();
    await wait(1700);
    const before = pushed.filter((s) => s.id === 'good').length;
    await wait(1700);
    const updates = pushed.filter((s) => s.id === 'good').length - before;
    expect(updates).toBeGreaterThanOrEqual(3); // every 500 ms, not every 1.5 s
  }, 15000);
});
