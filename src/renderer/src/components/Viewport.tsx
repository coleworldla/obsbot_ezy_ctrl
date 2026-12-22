import { useEffect, useRef, useState } from 'react';
import { isStreamed, type CameraConfig, type NdiStateMessage } from '../../../shared/types';
import { onNdiFrame, onNdiState, paintFrame } from '../video/ndi';
import { getPlayer, registerExternalVideo, type PlayerStats } from '../video/player';
import { watchWebcam } from '../video/webcam';

/** Canvas painted from NDI frames delivered by the main process. */
function NdiView({ camera, mini }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<NdiStateMessage | null>(null);
  const [info, setInfo] = useState('');
  const frames = useRef(0);
  const lastTick = useRef(performance.now());

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    if (!mini) registerExternalVideo(camera.id, canvas);
    const offFrame = onNdiFrame(camera.id, (f) => {
      paintFrame(canvas, f);
      frames.current += 1;
    });
    const offState = onNdiState(camera.id, setState);
    const tick = window.setInterval(() => {
      const now = performance.now();
      const fps = Math.round((frames.current * 1000) / (now - lastTick.current));
      frames.current = 0;
      lastTick.current = now;
      if (canvas.width) setInfo(`${canvas.width}×${canvas.height} · ${fps} fps`);
    }, 1000);
    return () => {
      offFrame();
      offState();
      window.clearInterval(tick);
      if (!mini) registerExternalVideo(camera.id, null);
    };
  }, [camera.id, mini]);

  const receiving = state?.state === 'receiving';
  const label = !state || state.state === 'idle' ? 'NDI · starting…' : state.state === 'receiving' ? null : `NDI · ${state.state.replace('-', ' ')}${state.message ? ` · ${state.message}` : ''}`;
  const isErr = state?.state === 'error' || state?.state === 'unavailable';

  return (
    <div className={mini ? 'mini live' : 'viewport'}>
      <canvas ref={ref} />
      {label && <div className={`ov ${mini ? 'mini-lbl' : 'center'}${isErr ? ' err' : ''}`}>{mini ? (isErr ? 'NDI ERROR' : 'NDI…') : label}</div>}
      {!mini && receiving && (
        <div className="ov tr">
          NDI · {state?.source?.name ?? ''} · {info}
        </div>
      )}
    </div>
  );
}

interface Props {
  camera: CameraConfig;
  /** Compact rack thumbnail: fewer overlays. */
  mini?: boolean;
}

/** getUserMedia-backed picture for the Webcam source. */
function WebcamView({ camera, mini }: Props) {
  const ref = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [size, setSize] = useState('');

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setError(null);
    const stop = watchWebcam(camera.videoUrl, {
      picture: (s) => {
        setError(null);
        el.srcObject = s;
        void el.play().catch(() => undefined);
        if (!mini) registerExternalVideo(camera.id, el);
        const track = s.getVideoTracks()[0];
        const st = track?.getSettings();
        if (st?.width && st.height) setSize(`${st.width}×${st.height}${st.frameRate ? ` · ${Math.round(st.frameRate)} fps` : ''}`);
      },
      lost: (e, first) => {
        el.srcObject = null;
        if (!mini) registerExternalVideo(camera.id, null);
        const name = (e as DOMException)?.name ?? '';
        setError(name === 'NotFoundError' || name === 'OverconstrainedError' ? 'device not connected: plug it in, or pick another under Edit' : name === 'NotReadableError' ? 'device busy (in use by another app)' : name === 'NotAllowedError' ? 'camera access denied' : (e instanceof Error ? e.message : String(e)));
        if (first && !mini) void window.ezy?.log.report('warn', `webcam source for ${camera.name}: ${String((e as Error)?.message || name || e)}`);
      },
    });
    return () => {
      stop();
      el.srcObject = null;
      if (!mini) registerExternalVideo(camera.id, null);
    };
  }, [camera.id, camera.videoUrl, camera.name, mini]);

  return (
    <div className={mini ? 'mini live' : 'viewport'}>
      <video ref={ref} muted autoPlay playsInline />
      {error && <div className={`ov ${mini ? 'mini-lbl' : 'center'} err`}>{mini ? 'WEBCAM ERROR' : `WEBCAM · ${error}`}</div>}
      {!mini && !error && size && <div className="ov tr">WEBCAM · {size}</div>}
    </div>
  );
}

/** Hosts the camera's live <video> (re-parented from a shared player) plus stream overlays. */
export function Viewport({ camera, mini = false }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [stats, setStats] = useState<PlayerStats | null>(null);
  const streamable = isStreamed(camera.videoSource);

  useEffect(() => {
    if (!streamable) return;
    const player = getPlayer(camera.id);
    const host = box.current!;
    host.appendChild(player.el);
    void player.el.play().catch(() => undefined);
    const off = player.onStats(setStats);
    return () => {
      off();
      if (player.el.parentElement === host) host.removeChild(player.el);
    };
  }, [camera.id, streamable]);

  // Keyed by camera: another camera on stage starts with an empty picture, never the last one's frozen frame.
  if (camera.videoSource === 'webcam') return <WebcamView key={camera.id} camera={camera} mini={mini} />;
  if (camera.videoSource === 'ndi') return <NdiView key={camera.id} camera={camera} mini={mini} />;

  if (camera.videoSource === 'webui') {
    return (
      <div className={mini ? 'mini' : 'viewport'}>
        {mini ? (
          <span>Web UI</span>
        ) : (
          <webview src={camera.videoUrl || `http://${camera.host}/`} style={{ width: '100%', height: '100%' }} />
        )}
      </div>
    );
  }

  if (!streamable) {
    return (
      <div className={mini ? 'mini' : 'viewport'}>
        <div className="hint">
          <strong>No {camera.videoSource.toUpperCase()} preview in the app yet</strong>
          {!mini && <span>Control still works. For a picture here, Edit this camera and pick NDI, RTSP, SRT, Webcam or Web UI.</span>}
        </div>
      </div>
    );
  }

  const s = stats;
  const label =
    !s || s.state === 'idle' || s.state === 'connecting'
      ? 'CONNECTING…'
      : s.state === 'reconnecting'
        ? `RECONNECTING · ${s.reason ?? ''}`
        : s.state === 'error'
          ? `VIDEO ERROR · ${s.reason ?? ''}`
          : null;

  return (
    <div className={mini ? 'mini live' : 'viewport'} ref={box}>
      {label && <div className={`ov ${mini ? 'mini-lbl' : 'center'}${s?.state === 'error' ? ' err' : ''}`}>{label}</div>}
      {!mini && s?.state === 'playing' && (
        <div className="ov tr">
          {camera.videoSource.toUpperCase()} · {s.width}×{s.height} · {s.fps} fps · buffer {s.bufferSec.toFixed(2)} s
          {s.dropped ? ` · dropped ${s.dropped}` : ''}
        </div>
      )}
    </div>
  );
}
