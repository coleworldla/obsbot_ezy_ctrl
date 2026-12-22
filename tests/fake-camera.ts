import dgram from 'node:dgram';
import { PT_CONTROL, PT_CONTROL_REPLY, PT_REPLY, frame, parseFrame, toNibbles16 } from '../src/main/visca/packet';

export interface Request {
  payload: Buffer;
  seq: number;
  /** Answer this request (again); `seq` overrides the echoed sequence number. */
  reply: (payload: number[], seq?: number) => void;
}

/** A scriptable camera on loopback: `on` decides what to answer; without it every request is answered like a Tail 2 does. */
export class ScriptedCamera {
  readonly socket = dgram.createSocket('udp4');
  readonly requests: Request[] = [];
  port = 0;
  /** How many clients (source ports) have talked to it. */
  readonly clients = new Set<number>();
  /** Return true when the request has been dealt with. */
  on: (r: Request) => boolean = () => false;

  async start(): Promise<this> {
    this.socket.on('message', (msg, rinfo) => {
      this.clients.add(rinfo.port);
      const f = parseFrame(msg);
      if (!f) return;
      const send = (type: number, payload: number[], seq = f.seq) => this.socket.send(frame(type, seq, Buffer.from(payload)), rinfo.port, rinfo.address);
      if (f.payloadType === PT_CONTROL) return send(PT_CONTROL_REPLY, [0x01]);
      const r: Request = { payload: Buffer.from(f.payload), seq: f.seq, reply: (payload, seq) => send(PT_REPLY, payload, seq) };
      this.requests.push(r);
      if (!this.on(r)) this.answer(r);
    });
    await new Promise<void>((res) => this.socket.bind(0, '127.0.0.1', res));
    this.port = this.socket.address().port;
    return this;
  }

  answer(r: Request, seq?: number): void {
    const p = r.payload;
    if (p[1] === 0x09) {
      if (p[2] === 0x06 && p[3] === 0x12) return r.reply([0x90, 0x50, ...toNibbles16(164), ...toNibbles16(-60), 0xff], seq);
      if (p[2] === 0x04 && p[3] === 0x47) return r.reply([0x90, 0x50, ...toNibbles16(2400), 0xff], seq);
      return r.reply([0x90, 0x60, 0x02, 0xff], seq);
    }
    r.reply([0x90, 0x41, 0xff], seq);
    r.reply([0x90, 0x51, 0xff], seq);
  }

  /** Hex of every request received so far. */
  sent(): string[] {
    return this.requests.map((r) => r.payload.toString('hex'));
  }

  stop(): void {
    this.socket.close();
  }
}

export const until = async (ok: () => boolean, ms = 2000): Promise<void> => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error('waited too long');
    await new Promise((r) => setTimeout(r, 5));
  }
};
