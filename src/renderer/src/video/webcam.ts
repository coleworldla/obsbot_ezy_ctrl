/**
 * System video devices as a picture source: the Tail 2 over USB-C (UVC mode), or an NDI source
 * turned into a webcam by NDI Tools → Webcam Input. No native code needed.
 */

export interface VideoInput {
  deviceId: string;
  label: string;
}

/** List video inputs; opens a stream once so device labels become visible. */
export async function listVideoInputs(): Promise<VideoInput[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  let all = await navigator.mediaDevices.enumerateDevices();
  if (all.some((d) => d.kind === 'videoinput' && !d.label)) {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      s.getTracks().forEach((t) => t.stop());
      all = await navigator.mediaDevices.enumerateDevices();
    } catch {
      /* no permission or no device; labels stay empty */
    }
  }
  return all.filter((d) => d.kind === 'videoinput').map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Camera ${i + 1}` }));
}

/** How often a device that is unplugged, or in use by another program, is tried again. */
const RETRY_MS = 3000;

export interface WebcamEvents {
  /** The device's picture has started, or is back. */
  picture: (s: MediaStream) => void;
  /** There is no picture (any more), and why. `first` once per outage, so the log gets one line and not one per try. */
  lost: (e: unknown, first: boolean) => void;
}

/** Keep a device's picture going: when it is unplugged or not there yet, it is tried again until it is. Returns how to stop. */
export function watchWebcam(deviceId: string, on: WebcamEvents): () => void {
  let stopped = false;
  let out = false;
  let stream: MediaStream | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const letGo = () => {
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
  };
  const lost = (e: unknown) => {
    if (stopped) return;
    letGo();
    const first = !out;
    out = true;
    on.lost(e, first);
    retry = setTimeout(open, RETRY_MS);
  };
  const open = () => {
    openWebcam(deviceId).then((s) => {
      stream = s;
      if (stopped) return letGo();
      out = false;
      // Without this an unplugged device leaves its last picture standing, which looks like a live one.
      s.getVideoTracks()[0]?.addEventListener('ended', () => stream === s && lost(new DOMException('the device was disconnected', 'NotFoundError')));
      on.picture(s);
    }, lost);
  };
  open();
  return () => {
    stopped = true;
    clearTimeout(retry);
    letGo();
  };
}

function openWebcam(deviceId: string): Promise<MediaStream> {
  const video: MediaTrackConstraints = deviceId
    ? { deviceId: { exact: deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 } }
    : { width: { ideal: 1920 }, height: { ideal: 1080 } };
  return navigator.mediaDevices.getUserMedia({ video, audio: false });
}
