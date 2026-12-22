/** 'webcam' = any system video device (Tail 2 over USB in UVC mode, or an NDI source via NDI Tools Webcam Input); videoUrl holds the deviceId. */
export type VideoSource = 'rtsp' | 'ndi' | 'srt' | 'webui' | 'demo' | 'webcam';

/** Sources that ffmpeg turns into a stream for the app's own player; the others bring their own picture. */
export const isStreamed = (source: VideoSource): boolean => source === 'rtsp' || source === 'srt' || source === 'demo';

/** Messages from the main-process video manager to the renderer (channel 'video:event'). */
export type VideoEvent =
  | { kind: 'start'; id: string; session: number; codec: string | null; init: Uint8Array }
  | { kind: 'segment'; id: string; session: number; data: Uint8Array }
  | { kind: 'end'; id: string; session: number; reason: string };

/** 'tail2' = an OBSBOT Tail 2 with VISCA control (the default); 'monitor' = video only, no control (an SDI/NDI encoder, another camera, a media server output). */
export type CameraKind = 'tail2' | 'monitor';

export interface CameraConfig {
  id: string;
  name: string;
  /** May be empty for a monitor whose source needs no address (NDI by name, webcam, demo). */
  host: string;
  viscaPort: number;
  videoSource: VideoSource;
  videoUrl: string;
  kind?: CameraKind;
}

/** An outgoing OSC argument. Whole numbers go out as integers; { type: 'f' } keeps a value that merely happens to be whole a float. */
export type OscSendArg = number | string | boolean | { type: 'f'; value: number };

export const isMonitor = (c: Pick<CameraConfig, 'kind'> | null | undefined): boolean => c?.kind === 'monitor';

export type CameraInput = Omit<CameraConfig, 'id'>;

export interface Position {
  panDeg: number;
  tiltDeg: number;
  zoomRatio: number;
}

/** State polled every couple of seconds so the UI mirrors what the camera is really doing. */
export interface CameraLiveState {
  track: boolean;
  trackMode: 'single' | 'group';
  record: boolean;
  portrait: boolean;
  focusAuto: boolean;
  exposureAuto: boolean;
  wbMode: number;
  /** Shutter index and ISO ÷ 100 as the camera has them now: picked by auto exposure, or set by hand. */
  shutter?: number;
  gain?: number;
}

/** Everything else, fetched when the camera panel opens and after each change. */
export interface CameraImageState {
  trackSpeed: number; // 0 super lazy … 4 crazy, 5 custom
  autoZoom: number; // 0 none, 1 close-up … 7 long shot 2
  onlyMe: boolean;
  focusPos: number; // 0-100
  expComp: number; // index 0-18 (-3 … +3 EV)
  backlight: boolean;
  flicker: number; // 0 off, 1 50 Hz, 2 60 Hz
  shutter: number; // shutter index (see SHUTTER_LABELS in shared/exposure)
  gain: number; // ISO / 100
  colorTemp: number; // K
  rGain: number;
  bGain: number;
  style: number; // 0 standard, 1 outdoor, 2 pastel, 3 custom
  bright: number;
  contrast: number;
  saturation: number;
  sharpness: number;
  hue: number;
}

export type CameraFullState = CameraLiveState &
  CameraImageState & {
    /** Inquiries this camera did not answer; their values above are defaults or last commanded values. */
    unsupported: string[];
    /** The camera stopped answering partway through: what it was not asked for is the last known value. */
    stale?: boolean;
  };

export type CameraSet =
  | { key: 'track' | 'onlyMe' | 'focusAuto' | 'exposureAuto' | 'backlight' | 'record' | 'portrait'; value: boolean }
  | { key: 'trackMode'; value: 'single' | 'group' }
  | { key: 'trackSpeed' | 'autoZoom' | 'flicker' | 'wbMode' | 'style' | 'expComp' | 'focusPos' | 'colorTemp' | 'bright' | 'contrast' | 'saturation' | 'sharpness' | 'hue'; value: number }
  /** Shutter index / ISO ÷ 100: the camera is stepped there one notch at a time (OBSBOT has no direct command for either). */
  | { key: 'shutter' | 'gain'; value: number }
  /** One stop: +1 = faster shutter / higher ISO, -1 = slower / lower, from where the camera is (or is already heading). */
  | { key: 'shutterStep' | 'gainStep'; value: 1 | -1 }
  | { key: 'focusPush' | 'wbPush' | 'shutterUp' | 'shutterDown' | 'gainUp' | 'gainDown' | 'rGainUp' | 'rGainDown' | 'bGainUp' | 'bGainDown' | 'expCompReset' | 'colorTempReset' };

/** 0 = off, 1 = program (red), 2 = preview (green). */
export type Tally = 0 | 1 | 2;

export interface CameraStatus {
  id: string;
  connected: boolean;
  lastError?: string;
  latencyMs?: number;
  position?: Position;
  state?: CameraLiveState;
  updatedAt: number;
}

export type JogDir =
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'upleft'
  | 'upright'
  | 'downleft'
  | 'downright'
  | 'stop';

export type ZoomDir = 'tele' | 'wide' | 'stop';

export interface TestResult {
  ok: boolean;
  latencyMs?: number;
  position?: Position;
  error?: string;
}

/** An app-side preset: exact pan/tilt/zoom, recalled with an absolute move. No count limit. */
export interface Preset {
  id: string;
  cameraId: string;
  name: string;
  panDeg: number;
  tiltDeg: number;
  zoomRatio: number;
  /** JPEG data URL captured from the viewport when saved. */
  thumbnail?: string;
  order: number;
  /** Set when the preset has also been stored into one of the camera's own VISCA slots (0-255). */
  cameraSlot?: number;
  /**
   * Focus as saved: a number is a Manual focus position (0-100) that recall locks; 'auto' hands focus back to
   * the camera on recall; absent (presets from before 0.8.12) leaves focus alone.
   */
  focus?: PresetFocus;
  createdAt: number;
  updatedAt: number;
}

export type PresetFocus = number | 'auto';

/** A stored preset focus, or undefined when `raw` is not one (files from older versions, hand edits). */
export function presetFocusFrom(raw: unknown): PresetFocus | undefined {
  if (raw === 'auto') return 'auto';
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= 100 ? raw : undefined;
}

export type PresetInput = Pick<Preset, 'cameraId' | 'name' | 'panDeg' | 'tiltDeg' | 'zoomRatio' | 'thumbnail' | 'focus'>;
export type PresetPatch = Partial<Pick<Preset, 'name' | 'panDeg' | 'tiltDeg' | 'zoomRatio' | 'thumbnail' | 'cameraSlot' | 'focus'>>;

export interface RecallSpeed {
  pan: number;
  tilt: number;
}

export interface PresetExport {
  version: 1;
  app: 'obsbot-ezy-ctrl';
  exportedAt: string;
  presets: Preset[];
}

export interface Settings {
  osc: {
    enabled: boolean;
    listenPort: number;
    feedbackEnabled: boolean;
    feedbackHost: string;
    feedbackPort: number;
    /** How feedback and the OSC map address cameras: name slug (/cam/stage_left/…) or rack number (/cam/1/…). Incoming accepts both. */
    naming?: 'name' | 'index';
  };
  midi: {
    /** Input device names the user switched off. */
    disabledDevices: string[];
  };
  updates: {
    /** Check GitHub Releases on startup and download in the background. */
    autoCheck: boolean;
  };
  ndi: {
    /** Full path to the NDI runtime library when the app cannot find it on its own (Locate runtime…). */
    runtimePath?: string;
  };
  /** Where the window was when it last closed (screen points), so it reopens there. */
  window?: { x: number; y: number; width: number; height: number; maximized?: boolean };
  /** The show file (.ezy) this setup was last saved to or opened from. */
  show?: {
    path?: string;
    /** showFingerprint() of the setup at that moment, for the unsaved-changes dot. */
    savedPrint?: string;
    /** Most recent first. */
    recent?: string[];
  };
}

export interface ShowStatus {
  /** The .ezy file this setup was last saved to or opened from; absent for an untitled setup. */
  path?: string;
  name: string;
  /** Cameras, presets, mappings or the OSC setup changed since that file was written or opened. */
  dirty: boolean;
  recent: { path: string; name: string }[];
}

export interface UpdateStatus {
  state: 'unsupported' | 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'downloaded' | 'error';
  version?: string;
  percent?: number;
  message?: string;
  checkedAt?: number;
}

export interface AppInfo {
  version: string;
  platform: NodeJS.Platform;
  packaged: boolean;
  electron: string;
}

export interface OscStatus {
  listening: boolean;
  port: number;
  error: string | null;
  /** This machine's IPv4 addresses, for pointing controllers at it. */
  addresses: string[];
}

export interface OscIncomingMessage {
  address: string;
  args: (number | string | boolean)[];
  from: string;
}

// ---- NDI ----
export interface NdiStatus {
  available: boolean;
  runtimePath?: string;
  version?: string;
  error?: string;
  /** Where to get the runtime for this platform. */
  downloadUrl?: string;
}

export interface NdiSource {
  name: string;
  /** "ip:port" as reported by NDI discovery. */
  url: string;
}

export type NdiState = 'idle' | 'searching' | 'connecting' | 'receiving' | 'no-source' | 'error' | 'unavailable';

export interface NdiStateMessage {
  id: string;
  state: NdiState;
  message?: string;
  source?: NdiSource;
}

export interface NdiFrame {
  id: string;
  width: number;
  height: number;
  /** Bytes per row of RGBA/RGBX data. */
  stride: number;
  data: Uint8Array;
  ts: number;
}

export type LogLevel = 'info' | 'warn' | 'error';

export interface LogEntry {
  id: number;
  ts: number;
  level: LogLevel;
  /** Where it came from: visca, video, preset, ipc, ui, app. */
  source: string;
  message: string;
  cameraId?: string;
}

export const DEFAULT_VISCA_PORT = 52381;
export const DEFAULT_RTSP_PORT = 8554;

export function defaultVideoUrl(source: VideoSource, host: string, kind: CameraKind = 'tail2'): string {
  switch (source) {
    case 'rtsp':
      // Other devices rarely share the Tail 2's port and path; leave a stub for the user to complete.
      return kind === 'monitor' ? `rtsp://${host}:554/` : `rtsp://${host}:${DEFAULT_RTSP_PORT}/live`;
    case 'srt':
      return `srt://${host}:5000`;
    case 'webui':
      return `http://${host}/`;
    case 'ndi':
    case 'demo':
    case 'webcam':
      return '';
  }
}
