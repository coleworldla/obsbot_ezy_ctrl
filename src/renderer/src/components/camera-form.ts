/** What the camera dialog does with the video address, apart from the screen so it can be tested. */
import { defaultVideoUrl, type CameraConfig, type CameraKind, type VideoSource } from '../../../shared/types';

export interface Address {
  videoUrl: string;
  /** The user's own address, as opposed to the default that follows the source and the IP. */
  touched: boolean;
}

/** The address a source starts with: the camera's saved one for the source it was saved with, else the default. */
export function startAddress(existing: CameraConfig | undefined, source: VideoSource): Address {
  if (!existing || existing.videoSource !== source) return { videoUrl: '', touched: false };
  return { videoUrl: existing.videoUrl, touched: existing.videoUrl !== defaultVideoUrl(source, existing.host, existing.kind) };
}

/** What goes into the config. A webcam has no default to fall back on: its "address" is always the device shown. */
export function savedVideoUrl(source: VideoSource, a: Address, host: string, kind: CameraKind): string {
  return a.touched || source === 'webcam' ? a.videoUrl.trim() : defaultVideoUrl(source, host, kind);
}
