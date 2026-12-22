import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import { localDate } from '../shared/dates';
import { shutterLabel } from '../shared/exposure';
import type { Mapping } from '../shared/mapping';
import type { ShowOperator } from '../shared/show';
import { presetFocusFrom, type PresetFocus } from '../shared/types';
import type { OscSendArg, AppInfo, CameraConfig, CameraImageState, CameraInput, CameraSet, JogDir, LogLevel, OscStatus, PresetPatch, RecallSpeed, Settings, ZoomDir, Preset } from '../shared/types';
import type { Updater } from './updater';
import type { NdiManager } from './ndi/manager';
import type { CameraManager } from './cameras';
import { CameraManager as Manager } from './cameras';
import { errMsg, logger } from './log';
import type { OscServer } from './osc/server';
import type { ShowService } from './show';
import type { ShowActions } from './show-dialogs';
import type { CameraStore } from './store/cameras';
import type { MappingStore } from './store/mappings';
import type { PresetStore } from './store/presets';
import type { SettingsStore } from './store/settings';
import type { VideoManager } from './video/manager';

/** "shutter 1/250", "ISO one stop up", "backlight = true" for the log. */
function describeSet(s: CameraSet): string {
  switch (s.key) {
    case 'shutter':
      return `shutter ${shutterLabel(s.value)}`;
    case 'gain':
      return `ISO ${s.value * 100}`;
    case 'shutterStep':
      return `shutter one stop ${s.value > 0 ? 'faster' : 'slower'}`;
    case 'gainStep':
      return `ISO one stop ${s.value > 0 ? 'up' : 'down'}`;
    case 'focusPush':
      return 'one-push autofocus';
    case 'focusAuto':
      return `focus ${s.value ? 'Auto' : 'Manual'}`;
    case 'focusPos':
      return `focus position ${s.value}`;
    default:
      return `${s.key}${'value' in s ? ` = ${String(s.value)}` : ''}`;
  }
}

/** ", focus locked at 42" / ", focus Auto" for the preset log lines. */
const focusText = (f: PresetFocus | undefined): string => (f === undefined ? '' : f === 'auto' ? ', focus Auto' : `, focus locked at ${f}`);

/** Where a shutter / ISO change ended up, when the camera stopped short of the request or it was relative. */
function reachedText(s: CameraSet, back: Partial<CameraImageState>): string {
  if (back.shutter !== undefined && (s.key === 'shutterStep' || (s.key === 'shutter' && back.shutter !== s.value))) return ` (camera at ${shutterLabel(back.shutter)})`;
  if (back.gain !== undefined && (s.key === 'gainStep' || (s.key === 'gain' && back.gain !== s.value))) return ` (camera at ISO ${back.gain * 100})`;
  return '';
}

export interface IpcDeps {
  store: CameraStore;
  presets: PresetStore;
  settings: SettingsStore;
  mappings: MappingStore;
  manager: CameraManager;
  video: VideoManager;
  osc: OscServer;
  /** Re-apply OSC settings (start/stop/rebind the listener). */
  applyOsc: () => Promise<void>;
  updater: Updater;
  ndi: NdiManager;
  shows: ShowService;
  showActions: ShowActions;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** IPv4 addresses of this machine worth showing for OSC: LAN interfaces only. Loopback, link-local and the Tailscale / carrier-NAT block (RFC 6598) are left out so a remote-access address never shows up in the UI or a screenshot. */
export function localAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list ?? []) {
      if (i.family !== 'IPv4' || i.internal) continue;
      const [a, b] = i.address.split('.').map(Number);
      if (a === 169 && b === 254) continue;
      if (a === 100 && b >= 64 && b <= 127) continue;
      out.push(i.address);
    }
  }
  return out;
}

export function oscStatusOf(osc: OscServer): OscStatus {
  return { listening: osc.listening, port: osc.port, error: osc.lastError, addresses: localAddresses() };
}

export function registerIpc({ store, presets, settings, mappings, manager, video, osc, applyOsc, updater, ndi, shows, showActions }: IpcDeps): void {
  /** Register a handler whose failures are logged (and still rejected to the renderer). A handler that logged its own, clearer line marks the error `logged`. */
  const handle = <A extends unknown[], R>(channel: string, fn: (e: IpcMainInvokeEvent, ...args: A) => R | Promise<R>) => {
    ipcMain.handle(channel, async (e, ...args) => {
      try {
        return await fn(e, ...(args as A));
      } catch (err) {
        if (!(err as { logged?: boolean } | null)?.logged) logger.warn('ipc', `${channel} failed: ${errMsg(err)}`);
        throw err;
      }
    });
  };

  // ---- camera list ----
  handle('cameras:list', () => store.list());
  handle('cameras:add', async (_e, input: CameraInput) => {
    const cam = store.add(input);
    logger.info('app', `added camera "${cam.name}" (${cam.host}, ${cam.videoSource})`, cam.id);
    await manager.connect(cam.id).catch(() => undefined);
    return cam;
  });
  handle('cameras:update', async (e, cfg: CameraConfig) => {
    const cam = store.update(cfg);
    await manager.reconnect(cam);
    video.update(cam, e.sender);
    ndi.update(cam, e.sender);
    return cam;
  });
  handle('cameras:remove', (_e, id: string) => {
    const cam = store.get(id);
    manager.forget(id);
    video.stop(id);
    ndi.stop(id);
    presets.removeForCamera(id);
    store.remove(id);
    logger.info('app', `removed camera "${cam?.name ?? id}"`, id);
  });

  // ---- connection ----
  handle('camera:test', (_e, host: string, port: number) => Manager.test(host, port));
  handle('camera:connect', (_e, id: string) => manager.connect(id));
  handle('camera:disconnect', (_e, id: string) => manager.disconnect(id));
  handle('camera:statuses', () => manager.statuses());
  handle('camera:position', (_e, id: string) => manager.get(id).position());

  // ---- video ----
  handle('video:subscribe', (e, id: string) => {
    const cfg = store.get(id);
    if (cfg) video.subscribe(cfg, e.sender);
  });
  handle('video:unsubscribe', (e, id: string) => video.unsubscribe(id, e.sender));

  // ---- NDI ----
  handle('ndi:status', () => ndi.status());
  handle('ndi:locate', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const ext = process.platform === 'win32' ? ['dll'] : process.platform === 'darwin' ? ['dylib'] : ['so'];
    const defaultPath = process.platform === 'win32' ? 'C:\\Program Files\\NDI' : '/usr/local/lib';
    const r = await dialog.showOpenDialog(win as BrowserWindow, {
      title: 'Pick the NDI runtime library',
      message: process.platform === 'darwin' ? 'Usually /usr/local/lib/libndi.dylib (press Cmd+Shift+G and type the path)' : 'Usually Processing.NDI.Lib.x64.dll in the NDI Runtime or NDI Tools folder',
      defaultPath,
      properties: ['openFile', 'showHiddenFiles'],
      filters: [{ name: 'NDI runtime', extensions: ext }],
    });
    if (r.canceled || !r.filePaths[0]) return ndi.status();
    settings.set({ ndi: { runtimePath: r.filePaths[0] } });
    logger.info('ndi', `runtime path set by the user: ${r.filePaths[0]}`);
    return ndi.setRuntimeOverride(r.filePaths[0]);
  });
  handle('ndi:sources', (_e, extraIp?: string) => ndi.sources(1500, extraIp || undefined));
  handle('ndi:subscribe', (e, id: string) => {
    const cfg = store.get(id);
    if (cfg) ndi.subscribe(cfg, e.sender);
  });
  handle('ndi:unsubscribe', (e, id: string) => ndi.unsubscribe(id, e.sender));
  handle('ndi:focus', (_e, ids: string | string[] | null) => ndi.focus(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : typeof ids === 'string' ? ids : null));

  // ---- pan / tilt / zoom ----
  handle('ptz:drive', (_e, id: string, dir: JogDir, pan: number, tilt: number) => manager.get(id).jog(dir, pan, tilt));
  handle('ptz:home', (_e, id: string) => manager.get(id).home());
  handle('ptz:absolute', (_e, id: string, panDeg: number, tiltDeg: number, pan: number, tilt: number) =>
    manager.get(id).moveTo(panDeg, tiltDeg, pan, tilt),
  );
  handle('zoom:drive', (_e, id: string, dir: ZoomDir, speed: number) => manager.get(id).zoom(dir, speed));
  handle('zoom:direct', (_e, id: string, ratio: number) => manager.get(id).zoomTo(ratio));

  // ---- camera settings (tracking / focus / exposure / white balance / image) ----
  handle('camera:set', async (_e, id: string, s: CameraSet, via?: string) => {
    const name = store.get(id)?.name ?? id;
    const what = describeSet(s);
    let back: Partial<CameraImageState>;
    try {
      back = await manager.get(id).set(s);
    } catch (err) {
      const group = manager.statuses().find((x) => x.id === id)?.state?.trackMode === 'group';
      const hint = s.key === 'autoZoom' && s.value === 1 && group ? '; Close-up exists only for single-person tracking' : '';
      logger.warn('visca', `${name}: set ${what} failed (${errMsg(err)}${hint})`, id);
      if (err && typeof err === 'object') (err as { logged?: boolean }).logged = true;
      throw err;
    }
    logger.info('visca', `${name}: ${s.key === 'focusPush' ? '' : 'set '}${what}${reachedText(s, back)}${via ? ` (${via})` : ''}`, id);
    if (back.shutter !== undefined || back.gain !== undefined) manager.noteState(id, { ...(back.shutter !== undefined ? { shutter: back.shutter } : {}), ...(back.gain !== undefined ? { gain: back.gain } : {}) });
    // Live-state keys are re-read right away so the UI mirrors the camera.
    if (['track', 'trackMode', 'record', 'portrait', 'focusAuto', 'exposureAuto', 'wbMode'].includes(s.key)) await manager.refreshState(id).catch(() => undefined);
    return back;
  });
  handle('camera:fullState', (_e, id: string, recheck?: boolean) => manager.get(id).fullState(manager.statuses().find((s) => s.id === id)?.state, !!recheck));

  // ---- other actions ----
  // Every one-push goes in the log with what sent it, so a camera that keeps refocusing can be told apart from
  // something that keeps asking it to.
  handle('focus:push', async (_e, id: string, via?: string) => {
    const name = store.get(id)?.name ?? id;
    try {
      await manager.get(id).focusOnePush();
    } catch (err) {
      logger.warn('visca', `${name}: one-push autofocus failed (${errMsg(err)})${via ? ` (${via})` : ''}`, id);
      throw err;
    }
    logger.info('visca', `${name}: one-push autofocus${via ? ` (${via})` : ''}`, id);
  });
  handle('ai:track', (_e, id: string, on: boolean) => manager.get(id).track(on));
  handle('record', (_e, id: string, on: boolean) => manager.get(id).record(on));
  handle('orientation', (_e, id: string, vertical: boolean) => manager.get(id).orientation(vertical));
  handle('preset:recall', (_e, id: string, n: number) => manager.get(id).presetRecall(n));
  handle('preset:set', (_e, id: string, n: number) => manager.get(id).presetSet(n));

  // ---- app-side presets (unlimited) ----
  /** What a preset saved now stores for focus; undefined (focus left alone on recall) when the camera does not say. */
  const presetFocus = async (cameraId: string, presetName: string): Promise<PresetFocus | undefined> => {
    try {
      const f = await manager.get(cameraId).focusState();
      if (f.auto) return 'auto';
      const pos = presetFocusFrom(f.pos);
      if (pos === undefined) logger.warn('preset', `"${presetName}": the camera reported focus position ${f.pos}, outside 0-100; focus not saved with it`, cameraId);
      return pos;
    } catch (err) {
      logger.warn('preset', `"${presetName}": could not read the focus (${errMsg(err)}); focus not saved with it`, cameraId);
      return undefined;
    }
  };

  handle('presets:list', (_e, cameraId?: string) => presets.list(cameraId));
  handle('presets:save', async (_e, cameraId: string, thumbnail?: string) => {
    const cam = manager.get(cameraId);
    const pos = await cam.position();
    const focus = await presetFocus(cameraId, presets.nextName(cameraId));
    const p = presets.add({ cameraId, name: presets.nextName(cameraId), panDeg: pos.panDeg, tiltDeg: pos.tiltDeg, zoomRatio: pos.zoomRatio, thumbnail, ...(focus !== undefined ? { focus } : {}) });
    logger.info('preset', `saved "${p.name}" at pan ${p.panDeg} tilt ${p.tiltDeg} zoom ${p.zoomRatio}x${focusText(p.focus)}`, cameraId);
    return p;
  });
  handle('presets:recall', async (_e, id: string, speed: RecallSpeed) => {
    const p = presets.get(id);
    if (!p) throw new Error('preset not found');
    const camName = store.get(p.cameraId)?.name ?? p.cameraId;
    try {
      const did = await manager.get(p.cameraId).recall(p, speed.pan, speed.tilt);
      if (did) {
        logger.info('visca', `${camName}: ${did} (preset "${p.name}")`, p.cameraId);
        manager.noteState(p.cameraId, { focusAuto: p.focus === 'auto' });
      }
    } catch (err) {
      logger.warn('visca', `${camName}: recalling preset "${p.name}" failed (${errMsg(err)})`, p.cameraId);
      throw err;
    }
  });
  handle('presets:update', (_e, id: string, patch: PresetPatch) => presets.update(id, patch));
  handle('presets:updatePosition', async (_e, id: string) => {
    const p = presets.get(id);
    if (!p) throw new Error('preset not found');
    const pos = await manager.get(p.cameraId).position();
    const focus = await presetFocus(p.cameraId, p.name);
    logger.info('preset', `updated "${p.name}" to pan ${pos.panDeg} tilt ${pos.tiltDeg} zoom ${pos.zoomRatio}x${focusText(focus)}`, p.cameraId);
    return presets.update(id, { panDeg: pos.panDeg, tiltDeg: pos.tiltDeg, zoomRatio: pos.zoomRatio, ...(focus !== undefined ? { focus } : {}) });
  });
  handle('presets:remove', (_e, id: string) => {
    const p = presets.get(id);
    presets.remove(id);
    if (p) logger.info('preset', `deleted "${p.name}"`, p.cameraId);
  });
  handle('presets:removeMany', (_e, ids: string[]) => {
    const gone = ids.map((id) => presets.get(id)).filter((p): p is Preset => !!p);
    const n = presets.removeMany(ids);
    const names = gone.map((p) => `"${p.name}"`);
    logger.info('preset', `deleted ${n} preset${n === 1 ? '' : 's'}: ${names.slice(0, 6).join(', ')}${names.length > 6 ? `, … (${names.length - 6} more)` : ''}`, gone[0]?.cameraId);
    return n;
  });
  handle('presets:reorder', (_e, cameraId: string, ids: string[]) => presets.reorder(cameraId, ids));
  handle('presets:mirror', async (_e, id: string, slot: number) => {
    const p = presets.get(id);
    if (!p) throw new Error('preset not found');
    if (!Number.isInteger(slot) || slot < 0 || slot > 255) throw new Error('slot must be 0-255');
    const cam = manager.get(p.cameraId);
    await Promise.all([cam.moveTo(p.panDeg, p.tiltDeg, 24, 23), cam.zoomTo(p.zoomRatio)]);
    await sleep(400);
    await cam.presetSet(slot);
    logger.info('preset', `stored "${p.name}" into camera slot ${slot}`, p.cameraId);
    return presets.update(id, { cameraSlot: slot });
  });
  handle('presets:export', async (e, cameraId?: string) => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const r = await dialog.showSaveDialog(win!, {
      title: 'Export presets',
      defaultPath: `ezy-ctrl-presets-${localDate()}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePath) return null;
    const data = presets.exportJson(cameraId);
    fs.writeFileSync(r.filePath, JSON.stringify(data, null, 2));
    logger.info('preset', `exported ${data.presets.length} presets to ${r.filePath}`);
    return r.filePath;
  });
  handle('presets:import', async (e, cameraId: string) => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const r = await dialog.showOpenDialog(win!, {
      title: 'Import presets',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePaths[0]) return 0;
    const n = presets.import(JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8')), cameraId);
    logger.info('preset', `imported ${n} presets from ${r.filePaths[0]}`, cameraId);
    return n;
  });

  // ---- shows (.ezy) ----
  handle('show:status', () => shows.status());
  handle('show:save', (_e, operator?: ShowOperator) => showActions.save(operator));
  handle('show:saveAs', (_e, operator?: ShowOperator) => showActions.saveAs(operator));
  handle('show:open', (_e, file?: string) => showActions.open(file));
  handle('show:revealBackups', () => showActions.revealBackups());

  // ---- settings, mappings, OSC ----
  handle('settings:get', () => settings.get());
  handle('settings:set', async (_e, patch: Partial<Settings>) => {
    const s = settings.set(patch);
    await applyOsc();
    return s;
  });
  handle('mappings:list', () => mappings.list());
  handle('mappings:save', (_e, list: Mapping[]) => {
    const saved = mappings.save(list);
    logger.info('app', `saved ${saved.length} mappings`);
    return saved;
  });
  handle('mappings:reset', () => mappings.resetToDefaults());
  handle('osc:status', () => oscStatusOf(osc));
  handle('osc:send', (_e, address: string, args: OscSendArg[]) => {
    const s = settings.get().osc;
    if (!s.feedbackEnabled || !s.feedbackHost) return false;
    osc.send(s.feedbackHost, s.feedbackPort, address, args);
    return true;
  });

  // ---- app info, updates ----
  handle('app:info', (): AppInfo => ({ version: app.getVersion(), platform: process.platform, packaged: app.isPackaged, electron: process.versions.electron }));
  handle('update:status', () => updater.status);
  handle('update:check', () => updater.check());
  handle('update:install', () => updater.install());

  // ---- log ----
  handle('log:list', () => logger.list());
  handle('log:clear', () => logger.clear());
  handle('log:reveal', () => {
    if (logger.filePath) shell.showItemInFolder(logger.filePath);
    return logger.filePath;
  });
  handle('log:report', (_e, level: LogLevel, message: string) => {
    logger.log(level === 'error' || level === 'warn' ? level : 'info', 'ui', message);
  });
}
