import { useState } from 'react';
import { isMonitor, type CameraConfig, type CameraStatus, type Tally } from '../../../shared/types';
import { ContextMenu } from './ContextMenu';
import { Viewport } from './Viewport';

interface Props {
  cameras: CameraConfig[];
  status: Record<string, CameraStatus>;
  selectedId: string | null;
  tally: Record<string, Tally>;
  onSelect: (id: string) => void;
  onTally: (id: string, t: Tally) => void;
  onAdd: () => void;
  onEdit: (cam: CameraConfig) => void;
  /** The colour scopes are open: the camera on stage is their camera A, and in a comparison any other camera can be picked as B. */
  scopes?: { compare: boolean; b: string | null; onPickB: (id: string) => void };
}

const SRC: Record<string, string> = { ndi: 'NDI', rtsp: 'RTSP', srt: 'SRT', webui: 'WEB UI', webcam: 'WEBCAM', demo: 'DEMO' };
const shortAddr = (c: CameraConfig) => (c.videoSource === 'webcam' || !c.videoUrl ? '' : c.videoUrl.replace(/^[a-z]+:\/\//i, '').slice(0, 24));

const fmt = (n: number | undefined, suffix = '') => (n === undefined ? '—' : `${n >= 0 ? '+' : ''}${n.toFixed(1)}${suffix}`);

export function TallyBadge({ tally, mini = false }: { tally: Tally | undefined; mini?: boolean }) {
  if (!tally) return null;
  return <span className={`tally ${tally === 1 ? 'pgm' : 'pvw'}${mini ? ' overlay' : ''}`}>{tally === 1 ? 'PGM' : 'PVW'}</span>;
}

export function Rack({ cameras, status, selectedId, tally, onSelect, onTally, onAdd, onEdit, scopes }: Props) {
  const [menu, setMenu] = useState<{ x: number; y: number; cam: CameraConfig } | null>(null);

  return (
    <div className="rack">
      {cameras.map((c, i) => {
        const s = status[c.id];
        const p = s?.position;
        const selected = c.id === selectedId;
        const t = tally[c.id] ?? 0;
        const mon = isMonitor(c);
        return (
          <div
            key={c.id}
            className={`cam${selected ? ' on' : ''}${t === 1 ? ' pgm' : t === 2 ? ' pvw' : ''}`}
            onClick={() => onSelect(c.id)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ x: e.clientX, y: e.clientY, cam: c });
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && e.target === e.currentTarget) onSelect(c.id);
            }}
            role="button"
            tabIndex={0}
          >
            <div className="title">
              <span className="idx">CAM {i + 1}</span>
              <span className="name">{c.name}</span>
              <span className="host">{c.host || SRC[c.videoSource]}</span>
              {scopes?.compare &&
                (selected ? (
                  <span className="slot a on" title="Camera A on the scopes: the camera on stage">
                    A
                  </span>
                ) : (
                  <button
                    className={`slot b${scopes.b === c.id ? ' on' : ''}`}
                    title={scopes.b === c.id ? 'Camera B on the scopes' : 'Compare this camera as B'}
                    onClick={(e) => {
                      e.stopPropagation();
                      scopes.onPickB(c.id);
                    }}
                  >
                    B
                  </button>
                ))}
            </div>
            <div className="miniwrap">
              {selected && !scopes ? (
                <div className="mini">
                  {!mon && <span className={`led${s?.connected ? ' on' : s?.lastError ? ' warn' : ''}`} />}
                  ON STAGE
                </div>
              ) : (
                <Viewport camera={c} mini />
              )}
              <TallyBadge tally={t} mini />
            </div>
            {mon ? (
              <div className="readout">
                <span>{SRC[c.videoSource]}</span>
                <span className="muted">{shortAddr(c)}</span>
                <span className="ok">VIEW</span>
              </div>
            ) : (
              <div className="readout">
                <span>P {fmt(p?.panDeg)}</span>
                <span>T {fmt(p?.tiltDeg)}</span>
                <span>Z {p ? `${p.zoomRatio.toFixed(1)}×` : '—'}</span>
                <span className={s?.connected ? 'ok' : 'muted'}>{s?.connected ? (s.state?.track ? 'TRK' : 'VISCA') : s?.lastError ? 'no reply' : '…'}</span>
              </div>
            )}
          </div>
        );
      })}
      <button className="b add" onClick={onAdd}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M8 3v10M3 8h10" />
        </svg>
        Add camera
      </button>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: 'Put on stage', onClick: () => onSelect(menu.cam.id) },
            ...(scopes?.compare && menu.cam.id !== selectedId ? [{ label: 'Compare as B on the scopes', onClick: () => scopes.onPickB(menu.cam.id) }] : []),
            { label: isMonitor(menu.cam) ? 'Edit source…' : 'Edit camera…', onClick: () => onEdit(menu.cam) },
            { label: 'Tally: program (PGM)', onClick: () => onTally(menu.cam.id, 1) },
            { label: 'Tally: preview (PVW)', onClick: () => onTally(menu.cam.id, 2) },
            { label: 'Tally: clear', onClick: () => onTally(menu.cam.id, 0), disabled: !tally[menu.cam.id] },
          ]}
        />
      )}
    </div>
  );
}
