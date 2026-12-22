import { randomUUID } from 'node:crypto';
import type { CameraConfig, CameraInput } from '../../shared/types';
import { readJsonFile, writeFileAtomic } from './json-file';

interface FileShape {
  version: 1;
  cameras: CameraConfig[];
}

/** JSON-file backed camera list, cached in memory, written through on every change. No Electron imports so it can be unit-tested. */
export class CameraStore {
  private cameras: CameraConfig[];

  constructor(private readonly file: string) {
    this.cameras = readJsonFile<FileShape>(file, (d) => Array.isArray(d.cameras))?.cameras ?? [];
  }

  list(): CameraConfig[] {
    return structuredClone(this.cameras);
  }

  get(id: string): CameraConfig | undefined {
    return this.list().find((c) => c.id === id);
  }

  add(input: CameraInput): CameraConfig {
    const cam: CameraConfig = { ...input, id: randomUUID() };
    this.write([...this.cameras, cam]);
    return cam;
  }

  update(cam: CameraConfig): CameraConfig {
    if (!this.cameras.some((c) => c.id === cam.id)) throw new Error(`camera ${cam.id} not found`);
    this.write(this.cameras.map((c) => (c.id === cam.id ? cam : c)));
    return cam;
  }

  remove(id: string): void {
    this.write(this.cameras.filter((c) => c.id !== id));
  }

  /** The whole list at once (opening a show). */
  replaceAll(cameras: CameraConfig[]): void {
    this.write(cameras);
  }

  private write(cameras: CameraConfig[]): void {
    const data: FileShape = { version: 1, cameras };
    writeFileAtomic(this.file, JSON.stringify(data, null, 2));
    this.cameras = structuredClone(cameras);
  }
}
