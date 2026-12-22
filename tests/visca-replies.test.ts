import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ViscaClient } from '../src/main/visca/client';
import { cmd, inq } from '../src/main/visca/commands';
import { Tail2 } from '../src/main/visca/tail2';
import { ScriptedCamera, until, type Request } from './fake-camera';

let cam: ScriptedCamera;
let client: ViscaClient;

beforeEach(async () => {
  cam = await new ScriptedCamera().start();
  client = new ViscaClient('127.0.0.1', cam.port, { timeoutMs: 150 });
});
afterEach(() => {
  client.close();
  cam.stop();
});

const ACK = [0x90, 0x41, 0xff];
const DONE = [0x90, 0x51, 0xff];

describe('replies that arrive late', () => {
  it('a completion for a command we gave up on does not answer the next inquiry', async () => {
    await client.open();
    let slow: Request | null = null;
    cam.on = (r) => {
      if (r.payload[1] !== 0x01) {
        // The inquiry is out: only now does the camera finish the old command, then answers the inquiry.
        slow!.reply(DONE);
        return false;
      }
      slow = r;
      r.reply(ACK);
      return true;
    };
    await client.command(cmd.home()); // resolves on the ACK, after the timeout
    expect((await client.inquiry(inq.zoom())).length).toBe(4);
  });

  it('a camera that does not echo sequence numbers still works, each reply going to its own kind of request', async () => {
    await client.open();
    cam.on = (r) => (cam.answer(r, 0), true);
    const [, zoom, , pos] = await Promise.all([client.command(cmd.home()), client.inquiry(inq.zoom()), client.command(cmd.zoomStop()), client.inquiry(inq.panTilt())]);
    expect([zoom.length, pos.length]).toEqual([4, 8]);
  });

  it('a completion without a sequence number never answers an inquiry that was sent first', async () => {
    await client.open();
    const held: Request[] = [];
    cam.on = (r) => (held.push(r), true);
    const zoom = client.inquiry(inq.zoom());
    const home = client.command(cmd.home());
    await until(() => held.length === 2);
    cam.answer(held[1], 0);
    cam.answer(held[0], 0);
    await home;
    expect((await zoom).length).toBe(4);
  });
});

describe('opening and closing', () => {
  it('two callers opening at once share one socket', async () => {
    await Promise.all([client.open(), client.open()]);
    await client.command(cmd.home());
    expect(cam.clients.size).toBe(1);
  });

  it('closing while it is still opening leaves it closed', async () => {
    const opening = client.open();
    client.close();
    await expect(opening).rejects.toThrow('client closed');
    expect(client.isOpen).toBe(false);
  });

  it('a socket that cannot be bound rejects instead of raising an unhandled error', async () => {
    const bad = new ViscaClient('127.0.0.1', cam.port, { bindAddress: '203.0.113.1' });
    await expect(bad.open()).rejects.toThrow();
    expect(bad.isOpen).toBe(false);
  });
});

describe('closing a camera that is moving', () => {
  const stops = { pt: cmd.ptStop().toString('hex'), zoom: cmd.zoomStop().toString('hex') };

  it('stops it first: nothing can stop it afterwards', async () => {
    const t2 = new Tail2('127.0.0.1', cam.port, { timeoutMs: 150 });
    await t2.open();
    await t2.jog('left', 5, 5);
    await t2.zoom('tele', 3);
    t2.close();
    await until(() => cam.requests.length >= 4);
    expect(cam.sent().slice(2).sort()).toEqual([stops.pt, stops.zoom].sort());
  });

  it('sends nothing to a camera that stands still', async () => {
    const t2 = new Tail2('127.0.0.1', cam.port, { timeoutMs: 150 });
    await t2.open();
    await t2.jog('left', 5, 5);
    await t2.jog('stop', 5, 5);
    const n = cam.requests.length;
    t2.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(cam.requests.length).toBe(n);
  });
});
