/**
 * UDP OSC listener + sender.
 * Events: 'message' ({address, args, from}), 'error' (Error), 'listening' (port)
 */
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import { decodePacket, encodeMessage, type OscArg, type TypedArg } from './codec';

export interface OscIncoming {
  address: string;
  args: (number | string | boolean)[];
  from: string;
}

/** Whether nobody on this computer has the port open. */
const portFree = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    s.once('error', () => {
      s.close();
      resolve(false);
    });
    s.bind(port, '0.0.0.0', () => s.close(() => resolve(true)));
  });

export class OscServer extends EventEmitter {
  private socket: dgram.Socket | null = null;
  private sender: dgram.Socket | null = null;
  /** Counts start() and stop() calls: a start that finds a newer one gives its socket back. */
  private turn = 0;
  port = 0;
  lastError: string | null = null;

  get listening(): boolean {
    return this.socket !== null;
  }

  async start(port: number): Promise<void> {
    this.stop();
    const turn = this.turn;
    try {
      const { socket, shared } = await this.open(port);
      if (this.turn !== turn) {
        socket.close(); // stopped, or started on another port, meanwhile
        return;
      }
      this.socket = socket;
      this.port = port;
      this.lastError = null;
      this.emit('listening', port);
      if (shared) this.emit('error', new Error(`udp port ${port} is also open in another program on this computer, which may get the messages instead of EZY CTRL; use another port if OSC does nothing`));
    } catch (e) {
      if (this.turn === turn) this.lastError = e instanceof Error ? e.message : String(e);
      throw e;
    }
  }

  private async open(port: number): Promise<{ socket: dgram.Socket; shared: boolean }> {
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`${port} is not a UDP port`);
    // The port is opened shared, so OSC broadcast to several programs on one computer reaches them all. But then opening
    // it succeeds even when another program will get everything: a second, unshared try tells whether there is one.
    const shared = !(await portFree(port));
    const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    s.on('message', (msg, rinfo) => {
      try {
        for (const m of decodePacket(msg)) {
          const args = m.args.filter((a): a is number | string | boolean => typeof a === 'number' || typeof a === 'string' || typeof a === 'boolean');
          this.emit('message', { address: m.address, args, from: `${rinfo.address}:${rinfo.port}` } satisfies OscIncoming);
        }
      } catch (e) {
        this.emit('error', new Error(`bad OSC packet from ${rinfo.address}: ${e instanceof Error ? e.message : String(e)}`));
      }
    });
    try {
      await new Promise<void>((resolve, reject) => {
        s.once('error', reject);
        s.bind(port, '0.0.0.0', () => {
          s.off('error', reject);
          resolve();
        });
      });
    } catch (e) {
      s.close();
      throw e;
    }
    s.on('error', (e) => {
      if (this.socket !== s) return;
      this.lastError = e.message;
      this.socket = null;
      s.close();
      this.emit('error', e);
    });
    return { socket: s, shared };
  }

  stop(): void {
    this.turn += 1;
    this.socket?.close();
    this.socket = null;
    this.port = 0;
  }

  send(host: string, port: number, address: string, args: (OscArg | TypedArg)[] = []): void {
    if (!this.sender) {
      this.sender = dgram.createSocket('udp4');
      this.sender.on('error', () => undefined);
    }
    this.sender.send(encodeMessage(address, args), port, host, () => undefined);
  }

  close(): void {
    this.stop();
    this.sender?.close();
    this.sender = null;
  }
}
