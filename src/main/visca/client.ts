/**
 * UDP VISCA-over-IP client with Sony framing, per-camera sequence numbers,
 * ACK / completion / error handling and timeouts.
 */
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import {
  PT_COMMAND,
  PT_CONTROL_REPLY,
  PT_INQUIRY,
  VISCA_ERRORS,
  classifyReply,
  frame,
  parseFrame,
  resetSequencePacket,
} from './packet';

export interface ViscaClientOptions {
  /** How long to wait for a completion / reply before giving up. Default 1500 ms. */
  timeoutMs?: number;
  /** Payload type used for commands. Default 0x0100. */
  commandPayloadType?: number;
  /** Payload type used for inquiries. Default 0x0110 (Sony); some cameras want 0x0100. */
  inquiryPayloadType?: number;
  bindAddress?: string;
}

export class ViscaError extends Error {
  constructor(
    message: string,
    public readonly code?: number,
  ) {
    super(message);
    this.name = 'ViscaError';
  }
}

interface Pending {
  kind: 'command' | 'inquiry';
  acked: boolean;
  resolve: (data: Buffer) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class ViscaClient extends EventEmitter {
  private socket: dgram.Socket | null = null;
  private seq = 1;
  private readonly pending = new Map<number, Pending>();
  private controlWaiter: (() => void) | null = null;
  private opening: Promise<void> | null = null;
  /** Counts close() calls, so an open that was still under way notices. */
  private closes = 0;
  /** The camera answered with a sequence number it was never sent: its numbers say nothing about which request is meant. */
  private noEcho = false;
  readonly timeoutMs: number;
  private readonly cmdType: number;
  private readonly inqType: number;
  private readonly bindAddress?: string;

  constructor(
    readonly host: string,
    readonly port = 52381,
    opts: ViscaClientOptions = {},
  ) {
    super();
    this.timeoutMs = opts.timeoutMs ?? 1500;
    this.cmdType = opts.commandPayloadType ?? PT_COMMAND;
    this.inqType = opts.inquiryPayloadType ?? PT_INQUIRY;
    this.bindAddress = opts.bindAddress;
  }

  get isOpen(): boolean {
    return this.socket !== null;
  }

  /** Bind a socket and reset the camera's sequence counter. Never throws for a silent camera. Callers at the same time share it. */
  open(): Promise<void> {
    if (this.opening) return this.opening;
    if (this.socket) return Promise.resolve();
    const run = this.bind().finally(() => {
      if (this.opening === run) this.opening = null;
    });
    this.opening = run;
    return run;
  }

  private async bind(): Promise<void> {
    const closes = this.closes;
    const s = dgram.createSocket('udp4');
    s.on('message', (m) => this.onMessage(m));
    try {
      await new Promise<void>((resolve, reject) => {
        s.once('error', reject);
        s.bind(0, this.bindAddress, () => {
          s.off('error', reject);
          resolve();
        });
      });
      if (this.closes !== closes) throw new ViscaError('client closed');
    } catch (e) {
      s.close();
      throw e;
    }
    // An error nobody listens for would be thrown; requests on a broken socket time out by themselves.
    s.on('error', (e) => this.listenerCount('error') > 0 && this.emit('error', e));
    this.socket = s;
    this.seq = 1;
    this.noEcho = false;
    await this.resetSequence(s, 500);
    if (this.closes !== closes) throw new ViscaError('client closed');
  }

  /** Close the socket. `last` are commands to send on the way out; nobody waits for their replies. */
  close(last: Buffer[] = []): void {
    this.closes += 1;
    this.opening = null;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new ViscaError('client closed'));
    }
    this.pending.clear();
    const s = this.socket;
    this.socket = null;
    this.controlWaiter?.();
    if (!s) return;
    let left = last.length;
    if (!left) s.close();
    // Closing drops what has not left yet, so the last one out closes the socket.
    for (const payload of last) s.send(frame(this.cmdType, this.seq++, payload), this.port, this.host, () => (left -= 1) === 0 && s.close());
  }

  /** Send a command; resolves on completion (or on ACK if the completion never comes). */
  command(payload: Buffer): Promise<void> {
    return this.send(this.cmdType, payload, 'command').then(() => undefined);
  }

  /** Send an inquiry; resolves with the data bytes between `90 50` and `FF`. */
  inquiry(payload: Buffer): Promise<Buffer> {
    return this.send(this.inqType, payload, 'inquiry');
  }

  private resetSequence(socket: dgram.Socket, waitMs: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.controlWaiter = null;
        resolve();
      };
      const timer = setTimeout(done, waitMs);
      this.controlWaiter = done;
      socket.send(resetSequencePacket(0), this.port, this.host, (err) => {
        if (err) done();
      });
    });
  }

  private send(type: number, payload: Buffer, kind: Pending['kind']): Promise<Buffer> {
    const socket = this.socket;
    if (!socket) return Promise.reject(new ViscaError('client not open'));
    const seq = this.seq;
    this.seq = this.seq >= 0xffffffff ? 1 : this.seq + 1;
    const buf = frame(type, seq, payload);
    return new Promise<Buffer>((resolve, reject) => {
      const timer = setTimeout(() => {
        const p = this.pending.get(seq);
        if (!p) return;
        this.pending.delete(seq);
        if (p.kind === 'command' && p.acked) resolve(Buffer.alloc(0));
        else reject(new ViscaError(`no reply from ${this.host}:${this.port} within ${this.timeoutMs} ms`));
      }, this.timeoutMs);
      this.pending.set(seq, { kind, acked: false, resolve, reject, timer });
      socket.send(buf, this.port, this.host, (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(seq);
          reject(err);
        }
      });
    });
  }

  private settle(seq: number, p: Pending): void {
    clearTimeout(p.timer);
    this.pending.delete(seq);
  }

  /** The oldest request a reply without a usable sequence number can be for. */
  private oldestFor(kind: ReturnType<typeof classifyReply>['kind']): [number, Pending] | undefined {
    const all = [...this.pending.entries()];
    if (kind === 'inquiry') return all.find(([, p]) => p.kind === 'inquiry');
    if (kind === 'ack') return all.find(([, p]) => p.kind === 'command' && !p.acked);
    if (kind === 'completion') return all.find(([, p]) => p.kind === 'command' && p.acked) ?? all.find(([, p]) => p.kind === 'command');
    return all[0];
  }

  private onMessage(msg: Buffer): void {
    const f = parseFrame(msg);
    if (!f) return;
    this.emit('frame', f);
    if (f.payloadType === PT_CONTROL_REPLY) {
      this.controlWaiter?.();
      return;
    }
    const reply = classifyReply(f.payload);
    let seq = f.seq;
    if (seq < 1 || seq >= this.seq) this.noEcho = true;
    let p = this.pending.get(seq);
    if (!p) {
      // A number we did send, but no longer wait for: a late reply to a request that timed out. It answers nothing else.
      if (!this.noEcho) return;
      const oldest = this.oldestFor(reply.kind);
      if (!oldest) return;
      [seq, p] = oldest;
    }
    switch (reply.kind) {
      case 'ack':
        p.acked = true;
        break;
      case 'completion':
        this.settle(seq, p);
        p.resolve(Buffer.alloc(0));
        break;
      case 'inquiry':
        this.settle(seq, p);
        p.resolve(Buffer.from(reply.data));
        break;
      case 'error': {
        this.settle(seq, p);
        const code = reply.errorCode ?? 0;
        p.reject(new ViscaError(VISCA_ERRORS[code] ?? `VISCA error 0x${code.toString(16)}`, code));
        break;
      }
      default:
        break;
    }
  }
}
