/**
 * React side of the scopes: the window's ScopesRuntime (created on first use, over the cameras' frames),
 * registering a canvas as a scope view (useScopeView), the numbers under the scopes (useScopeStats,
 * re-rendering a few times a second, never per frame) and why the scopes cannot run.
 */
import { useEffect, useRef, useSyncExternalStore, type RefObject } from 'react';
import { CameraFrames } from './frames';
import { ScopesRuntime, type KeyStats, type ViewSpec } from './runtime';
import { scopesStore } from './store';

/** The pictures the scopes read. The Scopes page keeps it told about the rack (setCameras). */
export const cameraFrames = new CameraFrames();

let runtime: ScopesRuntime | null = null;

export function scopesRuntime(): ScopesRuntime {
  if (!runtime) runtime = new ScopesRuntime(cameraFrames, { settings: scopesStore.get, onSettings: scopesStore.subscribe });
  return runtime;
}

/** Registers a canvas as a scope view while mounted; kind / cameras may change. */
export function useScopeView(ref: RefObject<HTMLCanvasElement | null>, spec: ViewSpec): void {
  const handle = useRef<ReturnType<ScopesRuntime['addView']> | null>(null);
  const first = useRef(spec);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const h = scopesRuntime().addView(c, first.current);
    handle.current = h;
    return () => {
      handle.current = null;
      h.dispose();
    };
  }, [ref]);
  const keysKey = spec.keys.join('\u0000');
  useEffect(() => {
    handle.current?.set(spec);
    // spec identity changes every render; its content is kind + keys.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec.kind, keysKey]);
}

const noop = (): (() => void) => () => undefined;

/** The latest numbers for a camera (means, clipping, spot), or null. */
export function useScopeStats(cameraId: string | null): KeyStats | null {
  const rt = scopesRuntime();
  return useSyncExternalStore(cameraId ? (cb) => rt.onStats(cb) : noop, () => (cameraId ? rt.getStats(cameraId) : null));
}

/** Why the scopes cannot run here (no WebGL 2…), or null. */
export function useScopesFailure(): string | null {
  const rt = scopesRuntime();
  return useSyncExternalStore(
    (cb) => rt.onState(cb),
    () => rt.getFailure(),
  );
}

// ─── scripted runs / diagnostics ────────────────────────────────────────────

export interface ScopesTestApi {
  diagnostics(): ReturnType<ScopesRuntime['diagnostics']>;
  stats(cameraId: string): KeyStats | null;
  /** The strongest vectorscope clusters as the GPU accumulated them. */
  gpuPeaks(cameraId: string, count?: number): ReturnType<ScopesRuntime['gpuVecPeaks']>;
  gpuHistogram(cameraId: string): number[] | null;
  /** The same analysis of the latest frame on the CPU (shared/scopes/cpu.ts). */
  cpu(cameraId: string, count?: number): ReturnType<ScopesRuntime['cpuReference']>;
}

declare global {
  interface Window {
    __ezyScopes?: ScopesTestApi;
  }
}

if (typeof window !== 'undefined') {
  window.__ezyScopes = {
    diagnostics: () => scopesRuntime().diagnostics(),
    stats: (id) => scopesRuntime().getStats(id),
    gpuPeaks: (id, n) => scopesRuntime().gpuVecPeaks(id, n ?? 8),
    gpuHistogram: (id) => scopesRuntime().gpuHistogram(id),
    cpu: (id, n) => scopesRuntime().cpuReference(id, n ?? 8),
  };
}
