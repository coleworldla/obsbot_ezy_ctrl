# Architecture

## Decision: Electron + React + TypeScript

Alternatives considered:

| Option | Why not (yet) |
|---|---|
| Tauri (Rust) | Smaller binary, but video decode + MIDI + UDP all need Rust plumbing; slower to iterate. |
| Python + Qt | MIDI/OSC are easy, but a smooth low-latency video widget and a modern UI are more work. |
| Pure web app | Browsers cannot open UDP sockets (VISCA, OSC) or read RTSP. |

Electron gives us Node in the main process for UDP (VISCA + OSC), the Web MIDI API in the renderer, and a Chromium `<video>` element fed by MediaSource for the viewport.

```
+---------------------- Electron main (Node) ---------------------------+
|  visca/    UDP client, Sony framing, seq numbers, ack/complete        |
|  osc/      UDP server + client (osc npm package)                      |
|  video/    ffmpeg sidecar: RTSP in -> fMP4 fragments out (no re-encode)|
|  store/    cameras.json  presets.json  mappings.json (electron-store) |
|  actions/  registry: id -> handler; called by UI, MIDI, OSC, keyboard |
+--------------+-------------------- IPC -------------------+-----------+
               |                                            |
+--------------v------------- Renderer (React) -------------v-----------+
|  Viewport (MSE <video>)   PTZ jog / zoom   Presets grid   Mapping UI  |
|  Web MIDI API (input devices, learn mode)                             |
+-----------------------------------------------------------------------+
```

## Key modules

### `visca`
- Packet = `01 00` + 2-byte payload length + 4-byte sequence + raw VISCA (`81 ... FF`).
- Track sequence numbers per camera; send the reset-sequence control packet (`02 00 00 01 <seq> 01`) on connect.
- Parse `90 41 FF` (ACK), `90 51 FF` (completion), `90 6x ..` (error), `90 50 ...` (inquiry reply).
- Command helpers generated from `docs/protocol/visca-over-ip.md` (pan/tilt drive, absolute position, zoom direct, focus, presets, AI tracking, record, orientation, image/exposure/WB).
- Units: pan/tilt position is 0.075 deg per step, signed 16-bit spread across four nibbles. Zoom direct = ratio x 1000.

### `video` (as built in M2)
- `ffmpeg-static` ships the binary; unpacked from asar in the packaged app (`asarUnpack`).
- `ffmpeg -fflags nobuffer -flags low_delay -rtsp_transport tcp -i rtsp://ip:8554/live -an -c:v copy -f mp4 -movflags empty_moov+default_base_moof+frag_every_frame pipe:1`
  One fragment per frame keeps buffering latency to a frame or two; no re-encode, so CPU stays near zero.
- `mp4.ts` splits stdout into top-level boxes and groups them: `ftyp+moov` = init segment, `moof+mdat` = media segment. It also reads the codec string from `avcC` / `hvcC` so the renderer can open the right `SourceBuffer`.
- `manager.ts` runs one `VideoStream` per camera, fans events out over IPC (`video:event`: start / segment / end), replays the init segment to late subscribers, and stops the process when nobody is watching.
- Renderer `player.ts`: one `MediaSource` + detached `<video>` per camera, re-parented between stage and rack so switching cameras never restarts the stream. Appends serially, jumps to the live edge on first data, plays at 1.08x when more than 0.45 s behind, hard-resyncs past 1.2 s, trims the buffer behind the playhead.
- Demo source: `-f lavfi -i testsrc2 ... -c:v libx264 -tune zerolatency` for trying the app without a camera.
- Later: WebRTC via go2rtc for sub-200 ms, NDI via the NDI SDK.

### `presets` (as built in M3)
```ts
interface Preset {
  id: string; cameraId: string; name: string;
  panDeg: number; tiltDeg: number; zoomRatio: number;   // degrees / ratio, converted to VISCA units on recall
  thumbnail?: string;                                   // 240 px JPEG data URL captured from the live <video>
  order: number; cameraSlot?: number;                   // cameraSlot: mirrored into the camera's own slot 0-255
  createdAt: number; updatedAt: number;
}
```
- `store/presets.ts`: `presets.json`, cached in memory, atomic write-through. Import/export as `{version, app, presets}`.
- Save = fresh pan/tilt + zoom inquiry in main, thumbnail from the renderer's player.
- Recall = `PAN TILT ABS` (recall speed from the rail footer) + `ZOOM DIRECT`, fired together.
- Active preset lives in the renderer: set on recall/save, cleared by any manual move or when the polled position drifts > 1 deg / 0.15x after a 5 s grace.
- Mirror = recall at full speed, wait 400 ms, `PRESET SET slot`.

### `log`
- `log.ts`: ring buffer of 2000 entries + `logs/ezy-ctrl.log` (5 MB rotation) under userData, mirrored to the console.
- Sources: `visca` (connect / online / offline transitions, test probes), `video` (stream start, codec, ffmpeg errors, exits), `preset`, `ipc` (any failed handler), `ui` (renderer exceptions, player errors), `app`.
- Renderer gets the buffer on start and live entries over `log:entry`; the Log drawer filters by level and text.

### `actions` (as built in M4)
- `shared/mapping.ts` holds the registry: `ActionDef { id, label, group, kind: trigger | momentary | toggle | continuous, arg?: preset | camera, osc, range?, key? }` and the mapping model `Mapping { id, actionId, arg?, camera?, trigger }` with `Trigger = midi | osc | key`.
- Pure matching: `matchMappings(mappings, input)` turns a key / MIDI / OSC input into `Invocation { actionId, phase: press | release | value, arg?, camera?, value?, unit }`. Spans map a note or digit range onto preset / camera numbers.
- `renderer/control/executor.ts` runs invocations against the app (jog + stop, axes with dead zone → 8-way drive with proportional speed, zoom fader coalesced to 80 ms, tele / wide at the shared zoom speed 1–8 = VISCA 0–7, toggles with explicit 0/1 from OSC, preset recall by index, camera select). Speed changes go through updater functions so bursts from an encoder all land.
- Keyboard, MIDI and OSC all go through the same path; the on-screen buttons call the IPC directly.

### camera state and settings (as built in M5)
- `Tail2.liveState()` (track, track mode, record, orientation, focus mode, exposure mode, WB mode) runs on every 4th position poll (2 s) and rides along in `CameraStatus.state`; the renderer treats it as the truth for the TRACK / REC / ROTATE toggles.
- `Tail2.fullState()` adds tracking speed, auto-zoom, only-me, focus position, exposure comp, backlight, flicker, shutter, gain, colour temperature, R/B gain, style and the five image sliders; each inquiry is tolerant so one unsupported answer does not sink the rest. Fetched when the camera panel opens, then every 2.5 s while it is open, so changes made from another controller (SHOTZ, the camera's own app) show. `shared/panel-refresh.ts` (`PanelActivity`) keeps those re-reads off the user: none until the panel has been left alone for 2 s, none while a change is on its way or a pointer is down in the panel, and a reading that overlaps a change made there is dropped.
- `Tail2.set(CameraSet)` maps one `{key, value}` onto its VISCA command (`camera:set` over IPC) and reads back only the settings the change affects (`READ_AFTER`); sliders are not read back, so a reply cannot pull a dragged slider back.
- Shutter and ISO have only one-notch Up / Down commands, so `Tail2.stepTo` steps one notch at a time with a read after each, through the camera's serial queue; a newer target redirects a running walk. A Tail 2 moves ISO by 25 a notch but reports ISO / 100, so most ISO notches show nothing: only 8 unseen notches in a row, followed by `SETTLE_MS` (2 s) of reads every 50 ms with still no change, count as the end of the range. Notches go out back to back while the camera keeps up (a real Tail 2 shows a notch at once); the wait covers a camera slow to apply one (`fake-tail2.mjs --gain-delay`).
- Tally is app state only (the Tail 2 exposes no VISCA tally command); it is fed back over OSC for external displays.

### `midi`
- `renderer/control/midi.ts`: Web MIDI API (Electron permission handler allows `midi`), hot-plug via `onstatechange`, per-device enable list persisted in settings.
- Notes: velocity > 0 = press, 0 / note-off = release. CC: continuous actions get value / 127, button actions press at ≥ 64.
- Learn: the panel sets `learn = { actionId, kind }`; the next message becomes `Mapping { id: 'midi:<actionId>', trigger }` (channel-specific, any device). Preset / camera rows get a span (64 / 9).

### `osc`
- `main/osc/codec.ts`: OSC 1.0 (i f s b T F N, bundles). `main/osc/server.ts`: UDP listener (default 9000) + sender; messages are forwarded to the renderer over IPC `osc:message`.
- Built-in scheme (`parseBuiltinOsc`) is always active; custom OSC triggers from the mapping table match exact addresses on top.
- Feedback (optional, `settings.osc.feedback*`): `/cam/select`, `/cam/<i>/preset/active`, `/cam/<i>/online`, `/cam/<i>/position` (4 Hz), sent from the renderer via `osc:send`.

### `ndi` (native NDI receive, v0.7.0)
- No native addon to compile: `main/ndi/lib.ts` uses **koffi** (prebuilt FFI, N-API) to load the NDI runtime the user already has (`Processing.NDI.Lib.x64.dll` / `libndi.dylib`) and declares just the receiver API: `NDIlib_initialize`, `find_create_v2` / `find_wait_for_sources` / `find_get_current_sources`, `recv_create_v3` / `recv_connect` / `recv_capture_v3` / `recv_free_video_v2`. Struct layouts are declared in koffi (`sizeof(NDIlib_video_frame_v2_t)` = 72 on x64).
- `main/ndi/runtime.ts` finds the runtime: settings/`EZY_NDI_RUNTIME` override → `NDI_RUNTIME_DIR_V6/V5` (process env, then the Windows machine registry) → default install folders. We never bundle it (NDI licence terms); the UI links to NDI Tools when it is missing.
- `main/ndi/manager.ts`: one receiver loop per camera. Discovery (with the cameras' IPs as `p_extra_ips`) → pick the source at the camera's IP (or by configured name) → `recv_create_v3` with `RGBX_RGBA` colour and **lowest bandwidth** (the ~640×360 proxy; HX decoding happens inside the runtime) → `recv_capture_v3` on koffi's async thread pool (500 ms timeout, never blocks the event loop) → copy pixels out with `koffi.decode(..., 'Typed')` → IPC `ndi:frame {id,width,height,stride,data}`. The camera on stage gets 30 fps, the others 8. No frames for 5 s → back to discovery; source gone → keeps searching.
- Struct fields the runtime owns and frees (`p_metadata`) are declared as opaque `void *`, never `const char *`: koffi would decode the string and hand back a fresh temporary pointer in `recv_free_video_v2`, which corrupts the heap (found with a ZowieBox that tags every frame with `<Zowietek/>`).
- Video-only cameras (`kind: 'monitor'`) reuse the same receiver; the camera manager just never opens a VISCA socket for them.
- Renderer `video/ndi.ts` paints frames into a `<canvas>` (alpha forced opaque, stride respected); the canvas doubles as the snapshot source for preset thumbnails.
- Verified on 2026-09-15 with two Tail 2s in NDI mode (NDI 6.3.2 runtime from NDI Tools).

### tracking box (AI target overlay)
- Source: the Tail 2's web preview WebSocket, `ws://<camera>:9001` (format in `docs/protocol/web-preview.md`). No login, no request; one binary packet per video frame with the tracked target (id, alive, box in fractions of the frame) next to the video.
- Runs in the renderer with Chromium's WebSocket (Electron 33's Node has no WebSocket client; the page's CSP allows `connect-src ws:` for this). `renderer/video/tracking.ts` keeps one connection per camera while something subscribes, parses only the header and the 44-byte target record (`shared/tracking.ts`), drops the video, coalesces updates to one per animation frame, reconnects every 3 s and treats 2.5 s of silence as a drop.
- The camera serves at most two web previews, so the stage subscribes only for the camera on stage and only while **Tracking box** is on.
- `components/TrackingOverlay.tsx` finds the picture inside the stage (video or NDI canvas, letterboxed by `object-fit: contain`) and places the box on it; `TARGET LOST` when alive != 1, nothing for id 255.

### shows (.ezy files)
- `shared/show.ts` is the format: one JSON document `{ format: 'ezy-show', version: 1, app, appVersion, savedAt, name, cameras, presets, mappings, osc, operator }`. `parseShow` validates field by field and returns warnings for what it left out (presets for missing cameras, unreadable rows); a newer format version is refused with a readable message. A file without `mappings` or `osc` leaves the current ones alone.
- `main/show.ts` (`ShowService`, no Electron imports, unit-tested with real stores in a temp folder) builds the content from the stores, writes through a temp file, and on open: backs up the current setup to `<config>/shows/backups` (newest 20), closes every camera (control, video, NDI), swaps cameras / presets / mappings / OSC, and records the show in `settings.show` (`path`, `savedPrint`, `recent`). `showFingerprint` (sorted-key JSON + a 53-bit hash of cameras, presets, mappings, OSC) against `savedPrint` gives the unsaved-changes dot; the renderer asks every 3 s.
- `main/show-dialogs.ts` holds the file pickers and the confirmation, shared by the renderer (menu, keys, MIDI, OSC) and the OS (double-clicked file). After an open, main sends `show:loaded` with the operator block; the renderer writes the speeds / tracking box to local storage and reloads the window, so nothing from the previous setup lingers.
- The installed app holds a single-instance lock: a second launch hands its command line to the running app (`second-instance`); a `.ezy` path in argv or macOS `open-file` goes through the same confirmation. `build.fileAssociations` registers `.ezy` (per user on Windows, `CFBundleDocumentTypes` on macOS).
- `mappings.json` carries a format version; files older than 2 get the new default keys (Save / Open show) once, only where that key combination is free.

### packaging and updates (as built in M6)
- Windows: electron-builder NSIS (one-click, per user) + portable; ffmpeg comes from `ffmpeg-static` in `app.asar.unpacked`.
- macOS: dmg + zip for arm64 and x64 in one electron-builder run. `ffmpeg-static` only downloads the host's architecture, so `scripts/fetch-ffmpeg.mjs` pulls both binaries from the same release into `build/ffmpeg/mac-<arch>/` and `extraResources` ships the right one at `<resources>/ffmpeg/ffmpeg`; `ffmpegPath()` prefers that location. Ad-hoc signed unless a Developer ID is configured.
- Updates: `electron-updater` with the GitHub provider (`build.publish`); the release workflow attaches `latest.yml` / `latest-mac.yml` and the blockmaps. `main/updater.ts` checks 8 s after start when `settings.updates.autoCheck` is on, downloads silently, and the renderer shows "Restart to update". Anonymous checks need a public release feed.
- Release workflow: `release` job creates the GitHub release from the CHANGELOG section, then `windows` and `macos` jobs build and upload their files; signing/notarization secrets are optional.

## Data on disk
`%APPDATA%/obsbot-ezy-ctrl/` for both the installed app and `npm run dev` (macOS: `~/Library/Application Support/obsbot-ezy-ctrl/`): the folder follows `name` in package.json, since `productName` lives only in the electron-builder config. `cameras.json`, `presets.json`, `settings.json`, `mappings.json`, `logs/ezy-ctrl.log`, `shows/backups/` (the setup as it was before each show was opened). Show files themselves live wherever the user saves them (default `Documents/EZY CTRL Shows`). Presets import/export from the UI.

