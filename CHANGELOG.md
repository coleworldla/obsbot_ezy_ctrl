# Changelog

All notable changes to EZY CTRL. Each version here has a matching GitHub Release with the Windows installer attached.

## [0.8.22] - 2026-12-21

A check of the whole app for bugs. Every bug that could be confirmed is fixed.

### Fixed
- **Cameras stop when you let go.** A held key, zoom button, joystick drag or MIDI control now always stops the camera it started. Before, that camera could keep moving if you meanwhile switched cameras, clicked into a text field, left the window or unplugged the controller. Closing the app or opening a show also stops cameras that are still moving.
- **Settings survive a crash.** Cameras, settings and mappings are now saved in one go, as presets and shows already were, so a crash or power cut while saving leaves the old file whole. A file that cannot be read is kept as a copy (`cameras unreadable <date>.json`, in the settings folder) instead of being overwritten.
- **Camera control.** A late reply from a camera no longer counts as the answer to a newer command, and a slow camera no longer piles up requests.
- **Pictures.**
  - The picture starts right after you change a camera's video source, and renaming a camera no longer restarts it.
  - NDI starts again by itself after an error, and the full-quality option (`bandwidth=high`) works.
  - An RTSP camera that accepts the connection but sends nothing is tried again after 10 s, instead of being waited for forever.
  - A webcam that is unplugged says so instead of leaving its last picture standing, and comes back when it is plugged in again.
- **OSC.**
  - Letting go of an `/app/...` or `/cam/select/<i>` button no longer triggers it a second time.
  - Changing the port quickly no longer leaves the old one open.
  - The Log warns when another program on the computer has the same port open, because that program may get the messages instead.
  - Turning feedback on sends the current tally and online state.
- **Edit camera** keeps the saved webcam, NDI source or address when you look at another source and come back, or when the device is not connected at that moment.
- New presets no longer reuse a name after one was deleted.
- The Log button keeps counting new problems when the log is full (2000 lines).
- A failed update check shows a readable reason, and no longer hides an update that is ready to install.
- Suggested file names use your own date, not the UTC one.
- Enter on a selected rack card puts that camera on stage.

### Changed
- **`/cam/<i>/position` feedback is always sent as decimal numbers (floats).** Whole numbers used to go out as integers, so the type changed from message to message. Check a Companion or TouchOSC layout that reads it.

## [0.8.21] - 2026-12-08

### Fixed
- **NDI pictures run at the camera's own frame rate, with no dropped frames.** The app used to pass on at most 30 frames a second for the camera on stage and 8 for the rack thumbnails. So a 60 fps camera showed only every other frame. Even a 30 fps camera lost a frame now and then, whenever one arrived a couple of milliseconds early. Cameras looked jerky while they moved. Now every frame the camera sends is shown, on stage and in the rack alike, and the stage overlay's fps reads what the camera sends.
  - Measured with five test NDI cameras: every frame reaches the window (before: half dropped on stage at 60 fps, three quarters or more in the rack), 1 to 3 ms after it was sent.
  - It costs some CPU. With five cameras at 30 fps, the app's main and window processes each use about a third of one CPU core (before: about a sixth). The window stays smooth to work in.
  - One exception: a rack thumbnail of a camera set to the full-quality stream (`bandwidth=high`, 1080p) still shows 8 frames a second, because every frame of several of those would swamp the computer. On stage it gets every frame.

## [0.8.20] - 2026-12-04

### Added
- **Colour scopes.** The new **Scopes** button in the header swaps the stage and the presets for a colour page; the rack stays for picking cameras, and keys, MIDI and OSC keep driving the camera on stage.
  - **Single**: the camera on stage with a waveform, RGB parade, vectorscope and histogram, and under the picture its average luma, clipping at white and black, average R G B and R − B.
  - **Compare**: two cameras, to match one to the other. A (cyan) is the camera on stage, B (orange) is picked with the **B** button on a rack card. Side by side, or an A | B wipe over the scopes of both. A strip says what differs in plain words (brighter / darker, warmer / cooler, greener / more magenta, and by how much). **Swap A ⇄ B** puts B on stage.
  - **Zebra** (level 50–100 %), **false colour** and a click-to-place **spot meter** on the picture.
  - **Camera colour** column: white balance, colour temp, R / B gain, style, brightness, contrast, saturation, sharpness, hue and exposure of the camera being matched (B in Compare), the same controls as Camera settings. It changes the camera's own picture on every output.
  - Works with NDI, RTSP, SRT, Webcam and Demo pictures. An NDI camera on the low-bandwidth proxy is scoped from that smaller picture, and the page says so. The Web UI source cannot be scoped. Video-only sources can be scoped and compared, but have nothing to adjust.
  - No key to start with: give it a key or MIDI button in Mapping (*Show / hide colour scopes*); OSC `/app/scopes`.
  - Not in yet: an automatic "match B to A" button.

### Changed
- **Colour temp and R / B gain are always in Camera settings.** They used to appear only on Manual white balance. Now they show, dimmed, on every mode, and moving one switches White balance to Manual first, the way Shutter and ISO do with exposure.

## [0.8.19] - 2026-12-02

### Added
- **The log says why a camera has no picture.** The picture area already showed the reason (for example "no NDI source found for <ip address> yet (is the device sending NDI?)", or which NDI sources are on the network when none matches), but the log never recorded it, so a camera that showed no picture during a show could not be explained afterwards. Each reason now goes in the log once, as `[ndi] <camera>: no picture: <reason>`, and counts as a warning on the Log button. A camera that keeps reconnecting, or an NDI source list that keeps changing, does not repeat it; the same reason is logged again only after a picture has arrived in between (at most 20 different reasons per outage).

### Changed
- **The camera settings panel follows changes made elsewhere.** The panel used to read the camera only when it opened and after your own changes. So a shutter, ISO, white balance or picture change made from another controller (SHOTZ, say) or from the camera's own app never showed. Now, while it is open, the panel reads the camera again every 2.5 s. It never overrides your own changes:
  - it waits until you have left the panel alone for 2 s;
  - it does not read while one of your changes is still going to the camera (a long ISO change included) or while you hold a slider;
  - it throws away a reading that crossed one of your changes.

### Fixed
- **Shutter / ISO stepping copes with a camera that is slow to show a step.** After eight steps in a row with no visible change, the app used to look once more after 0.15 s and then decide the camera was at the end of its range. It now keeps checking every 50 ms for up to 2 s.
  - A real Tail 2 shows each step at once, so changes are as fast as before; only reaching the end of the range takes up to 2 s longer.
  - The EZY CTRL and SHOTZ logs from 2026-11-30, with both apps driving the same cameras, fit ISO 25 a step, shown at once, with no steps lost. So the app does not wait between steps.
  - Picking another value while a change waits at the end of the range now goes there; before, the new pick was lost.
- For development, `npm run fake-camera -- --gain-delay=800 --iso-step=100` imitates a camera that applies ISO steps late and drops the ones that arrive meanwhile.

## [0.8.18] - 2026-11-30

### Fixed
- **ISO would not change on a real Tail 2.** Picking an ISO, pressing − / +, or sending ISO from MIDI / OSC moved the camera by ISO 25 at most and then stopped, so the picture barely changed and the panel jumped back. A Tail 2 moves ISO by only 25 per step but reports it in hundreds (rounded down), so three steps out of four show no change, and the app read "no change" as the end of the range. It now keeps stepping until the camera reports the ISO you asked for; only eight steps in a row with no change count as the end of the range. Going from ISO 6400 to 100 takes about 250 steps, a few seconds at most on a wired network. Measured on two Tail 2s: four steps per ISO 100 across the range, no delay before the camera reports a step, and the Sony-style direct ISO command is acknowledged but ignored. Shutter was not affected (one step per shutter speed).

## [0.8.17] - 2026-11-24

### Changed
- **Works on any screen size.** On a smaller screen the layout used to overlap and get cut off: the window could not shrink below 1100 × 700 points, and the side columns, control row and Camera settings drawer had fixed sizes, so the picture shrank first and then everything collided (at 800 × 500 it was unusable). Now:
  - the side columns and the Camera settings drawer stretch with the window, and dialogs never get larger than it;
  - below about 1280 × 760 points the whole interface zooms out evenly (down to 60 %), so nothing is cut off or overlapping; the window can be as small as 640 × 400;
  - thin strips beside the camera rack and the presets fold them away for more picture (remembered);
  - a narrow presets column drops its count and puts its hint above the buttons;
  - the window opens where it was last closed (the first time, 90 % of the main screen), reopens on the main screen if its screen is gone, and stays fully on the screen it is dragged to.
- Checked at 1700 × 1000, 1440 × 900, 1280 × 720, 1024 × 640 and 800 × 500 with a layout check that flags anything outside the window or cut off: all clean (before: cut-off slider rows from 1280 × 720 down, and a cut-off picture at 800 × 500).

## [0.8.16] - 2026-11-23

### Fixed
- **The 0.8.15 freeze fix could itself hang, so 0.8.15 never shipped.** To find its sockets it asked Windows about every inheritable handle, and asking about a pipe that another thread is blocked reading waits until that read ends, possibly forever. GitHub's test machine has such pipes, so the 0.8.15 build stalled in its tests, and the app could have hung the same way. Sockets are now recognised by the object type and access rights of a socket made for the purpose, read from the process's handle list; no handle is asked anything, so nothing can block. The startup freeze with an RTSP camera next to NDI cameras stays fixed (checked on the same three-camera setup).

## [0.8.15] - 2026-11-23

### Fixed
- **Windows: the app froze at startup with an RTSP (or SRT / demo) camera next to NDI cameras.** The window went Not Responding right after "connecting" and stayed that way. Windows hands a new child process copies of every inheritable handle, and the NDI runtime's network sockets are inheritable, so ffmpeg (started for the RTSP camera) kept copies of them; NDI then waited forever to shut down its source search, which it rebuilds at startup once a second NDI camera's address is known. EZY CTRL now clears inheritance on its sockets just before starting ffmpeg, so ffmpeg never holds them. Reproduced, and confirmed by killing only ffmpeg (the frozen app woke at once); after the fix the same three-camera setup starts normally.

## [0.8.14] - 2026-11-23

### Added
- **Cycle cameras from MIDI and OSC.** New *Next camera* and *Previous camera* actions in Mapping's Cameras group (map them to a MIDI button, a CC button or a key), and OSC `/cam/next` and `/cam/prev`. They step through every source in the rack in order, video-only sources included, and wrap at the ends; the new camera goes on stage as if its tile was clicked, and OSC feedback sends `/cam/select <n> <name>` as usual. A `0` argument (button release) does nothing, so a TouchOSC button steps once. Both addresses are in the OSC map and the copied address list.

## [0.8.13] - 2026-11-12

### Added
- **Pan / tilt joystick.** The 3 × 3 jog grid under the picture is now a joystick. Drag the knob to move in any direction, diagonals included; the further you push, the faster the camera moves, up to the PAN SPD / TILT SPD sliders, so a full push matches the keys and a small push is fine control. Letting go springs it back and stops the camera. Commands go out only when the direction or speed changes, at most every 60 ms, and stop always goes at once. The joystick also follows moves from the keys, MIDI and OSC (a jog key pushes it fully that way, a MIDI pan / tilt fader as far as the fader), and the key letters Q W E A D Z S C sit around it, the active one lit.

### Changed
- **HOME** moved next to TRACK / REC / ROTATE / AF PUSH, as a tall button.
- The control row under the picture is a little taller (124 px instead of 110) to fit the joystick and its letters.
- Screenshot runs (`EZY_CAPTURE`) open their window without taking keyboard focus, so typing elsewhere cannot jog their cameras.

## [0.8.12] - 2026-11-09

### Added
- **Focus in presets.** Saving or updating a preset now stores the focus: with Focus on Manual, the position (0-100); on Auto, that it was Auto. Recalling a preset with a locked focus sets Manual focus as the move starts, so the camera does not hunt on the way, and the saved position once it arrives; an Auto preset hands focus back to the camera. The presets rail shows `MF 42` on presets that lock focus, and right-click → **Unlock focus** lets the camera focus again. Presets saved before this version leave focus alone. Show files and preset exports keep the focus. (The README already said presets stored focus; until now they did not.)
- **The log says what sent each camera change.** Every one-push autofocus is logged, whether it came from the Camera settings button, the **AF PUSH** button, the `F` key, MIDI or OSC, with the source: `obsbot_cam_b: one-push autofocus (OSC /cam/2/focus/push from <sender>)`. Other settings changed from keys, MIDI, OSC or the stage buttons carry the source too, as do focus changes made by a preset recall. A camera that keeps refocusing can now be told apart from something that keeps asking it to.

## [0.8.11] - 2026-10-30

### Changed
- **Shutter and ISO are always in Camera settings.** Before, they only appeared once Exposure was set to Manual, so on Auto (the camera's default) there was no sign of them. Now they always show: on Auto, greyed, with the values auto exposure picked; choosing a value or pressing − / + switches Exposure to Manual and applies it. Exposure compensation still shows on Auto only.
- **Shutter and ISO under the picture.** The status line on the stage now reads e.g. `AE 1/60 ISO 400` or `ME 1/500 ISO 400`, from the 2-second poll and right after a change.
- Shutter / ISO changes on Auto are refused in the camera's command queue instead of up front, so "switch to Manual, then set the shutter" sent back to back always works. MIDI and OSC shutter / ISO still do nothing on Auto (the log says so); `/cam/<i>/exposure/auto 0` or the *Exposure auto / manual* action switches first.

## [0.8.10] - 2026-10-28

### Added
- **Pick a shutter speed or ISO.** With Exposure on Manual, Camera settings has a list for each (shutter 1/25 … 1/8000, ISO 100 … 6400 a stop apart) next to the − / + buttons. The Tail 2 only takes one-notch shutter and gain commands, so EZY CTRL steps the camera to the chosen value, reading it back as it goes, and stops at the nearest value the camera has. The value shows at once, dimmed until the camera gets there.
- **Shutter, ISO and exposure mode on MIDI and OSC.** New mappable actions in a new *Exposure* group: *Shutter* and *ISO* for a knob or fader, one step faster / slower and one stop up / down for buttons, and *Exposure auto / manual*. OSC: `/cam/<i>/shutter <25..8000>` (the x of 1/x), `/cam/<i>/iso <100..6400>`, `/cam/<i>/shutter/faster`, `/cam/<i>/shutter/slower`, `/cam/<i>/iso/up`, `/cam/<i>/iso/down`, `/cam/<i>/exposure/auto [0|1]`. An open Camera settings drawer follows these changes.

### Fixed
- **Camera settings felt slow.** Every click waited 600 ms and then re-read all 25 settings one after another before showing anything; a camera that stopped answering made that take up to 37 s, with *reading…* the whole time. Changes now show at once and read back only what they touch. When the camera stops answering, a read gives up after one unanswered setting (about 3 s) and keeps the last known values, and a setting a camera never answers is skipped until **Refresh**. Settings changes go to the camera one at a time, so quick clicks cannot overflow its command buffer.
- **"unhandled rejection: Object has been destroyed" in the log on every quit.** Closing the window left the app sending camera status to it while the cameras shut down (a camera that did not answer made it certain), and the app exited with code 7. Messages to the window now stop once it closes, and quitting is clean.
- **A camera that was off showed another camera's picture.** On NDI Auto, an entry whose own camera did not answer could borrow "the one Tail 2 left" on the network, often a neighbour's. It now borrows only while its own camera answers, and never takes a source another camera is receiving or that is advertised from another camera's address.

## [0.8.9] - 2026-10-14

### Fixed
- **Typing stopped working after removing a camera or deleting presets (Windows).** Those confirmations used the browser's built-in popup, which on Windows leaves the window's text fields unable to take typing until you switch to another window and back (an Electron bug). The next **Add camera** dialog then looked frozen: no name, no IP address. The confirmations are now drawn inside EZY CTRL, and shortcut keys no longer reach the cameras behind them.
- **Store in camera slot…** in the preset menu did nothing, because Electron has no built-in input popup. It now asks for the slot number in the window and checks it is 0-255.

## [0.8.8] - 2026-09-24

### Added
- **Shows (`.ezy` files).** Save the whole setup as a show and open it again for the next event. A show holds the cameras, every preset with its thumbnail, the mapping table, the OSC setup, and the operator's jog, zoom and recall speeds and tracking box choice. The **SHOW** button in the header names the current show (a dot marks changes since it was saved) and has **Save show** (`Ctrl+Shift+S`), **Save show as…**, **Open show…** (`Ctrl+O`), recent shows and the backups folder. Shows go to `Documents\EZY CTRL Shows` by default.
- Opening a show asks first. The setup it replaces is copied to a backups folder in the config folder, which keeps the newest 20.
- Double-clicking a `.ezy` file opens it in EZY CTRL, on Windows and macOS. A running EZY CTRL takes the file instead of starting a second copy; the installed app now runs as a single copy.
- Save show and Open show are mappable (MIDI, keys) and on OSC as `/app/show/save` and `/app/show/open`. Existing mapping files get the two new keys once, when those key combinations are free.

## [0.8.7] - 2026-09-24

### Added
- **Tracking box.** A **Tracking box** button above the picture draws the target the camera's AI is following, like the Tail 2's own web page: a faint frame with green corners that moves with the person, and **TARGET LOST** when the camera loses them. It reads the AI target from the camera's web preview stream (`ws://<camera-ip>:9001`, no login needed), only for the camera on stage and only while the button is on. The camera serves at most two web previews at once, so an open camera web page counts as one. The choice is remembered; OSC `/app/trackbox` and a mappable *Show / hide tracking box* action toggle it. The fake camera serves a preview stream with a wandering target for trying it without hardware. Format notes: `docs/protocol/web-preview.md`.
- **Zoom speed.** A **ZOOM SPD** slider under the zoom row sets how fast the W / T buttons, the `-` / `=` keys and MIDI / OSC tele / wide zoom, from 1 (slowest) to 8 (fastest). Before, zoom always ran at speed 4, which is still the default. It is mappable like jog speed: *Zoom speed (1 … 8)* for a knob or fader, *Zoom speed −1 / +1* for buttons, and OSC `/cam/<i>/zoom/speed <1..8>`, `/cam/<i>/zoom/speed/up`, `/cam/<i>/zoom/speed/down`. The zoom-ratio slider and preset recalls still move at the camera's own speed, because VISCA's direct zoom has no speed.
- Jog and zoom speeds are remembered between launches.

### Fixed
- **AI tracking auto-zoom "Close-up" failed with an error.** Close-up is a single-person framing: the Tail 2 has no close-up in Group mode and refuses the command. The option is now greyed out while Mode is Group ("Close-up (Single mode only)"), and if a camera still refuses it the panel says why in plain words instead of `Error invoking remote method 'camera:set' …`.
- A setting the camera refuses is logged with the camera name, the setting and value, and the camera's reason (for example `set autoZoom = 1 failed (command not executable)`), instead of `camera:set failed: …`.
- Several jog-speed messages arriving at once (a fast encoder) no longer overwrite each other.

### Changed
- The camera's top bar keeps its buttons whole on a narrow window: the address line shortens first (full text on hover), then the buttons move to a second row together.

## [0.8.6] - 2026-09-15

### Fixed
- The offline pill no longer suggests switching a Tail 2 to Video only. That hint sent a user down the wrong path when the real problem was the Mac being on a different network, and a video-only camera has no controls. It now asks whether the camera is on this network; the Video only advice stays in the Add camera dialog, worded as a last resort.
- On macOS a VISCA timeout says where to look: System Settings → Privacy & Security → Local Network, and the network the Mac is on.
- The Log badge in the header counts only problems that arrived since you last opened the Log, so a camera that came back online stops shouting.

## [0.8.5] - 2026-09-15

### Fixed
- **macOS: NDI said "unavailable" with NDI Tools installed.** On macOS, NDI Tools does not install the runtime library. The message now explains that, links the NDI Runtime for Apple (and the Homebrew cask), lists the folders searched, and **Locate runtime…** lets you point the app at a `libndi.dylib` (or `Processing.NDI.Lib.x64.dll`) anywhere. **Refresh** re-checks without restarting; receivers that were waiting start on their own once the runtime loads.
- macOS: the app now declares local-network and Bonjour (`_ndi._tcp`) usage, which macOS 14/15 require before an app may browse for NDI sources, plus the camera / microphone texts the Webcam source needs.
- More runtime search locations on macOS: Homebrew, the NDI SDK folder, versioned `libndi.N.dylib` files and the NDI Tools app bundles.

## [0.8.4] - 2026-09-15

### Fixed
- **Add camera did nothing on a fresh install.** The dialog opened underneath the welcome page (and underneath the Help and Mapping panels), so a new user was stuck on the welcome screen with no way to add a camera. Dialogs now sit above every panel on Windows and macOS.
- The welcome page has **Skip for now**; the empty stage then offers Add camera, Try the demo and a way back to the guide.

### Changed
- README and Help: step-by-step macOS first-launch guide (which dmg for Apple Silicon vs Intel, Privacy and Security → Open Anyway on macOS 15, right-click → Open on 13–14, local network permission, the xattr fallback).
- The project is open source under the MIT licence and the repository is public, which also switches on the in-app updater.
- README states that EZY CTRL is independent of OBSBOT. OBSBOT's original VISCA spreadsheets are no longer redistributed in the repository; `docs/protocol/visca-over-ip.md` remains as our own summary.

## [0.8.3] - 2026-09-15

### Added
- Names list: the OSC map starts with a **Names** section showing every camera and preset name next to its OSC form and address, with Copy names / Copy OSC names / Copy both / CSV, and click-to-copy on each cell. Reach it from the presets footer (**Names**), the OSC pill in the header, or Mapping → OSC map.

### Changed
- Every example address in the app, scripts and mockups is now the generic `<ip address>`; the OSC status hides Tailscale and link-local addresses of this machine. No real network address is kept in the repository or its history.

## [0.8.2] - 2026-09-15

### Added
- Presets rail: multi-select and delete. **Select** (or Ctrl-click a preset) enters select mode; click, Shift-click for a range or Ctrl+A to pick rows; **Delete** or the Delete key removes them all after one confirmation, in a single write. Right-click also offers "Delete N selected".
- OSC addresses by name: `/cam/stage_left/preset/podium` works alongside `/cam/1/preset/2`. Camera and preset names become slugs (lower-case, punctuation and spaces → `_`), `/cam/select` and `/tally/pgm` take a name as the argument too, and feedback goes out under the name (switchable to numbers in the OSC map). Renaming changes the address; the map shows the current one.
- OSC map panel (Mapping → **OSC map…**): every address the app understands, laid out per camera in rack order with your presets spelled out by name and the feedback addresses, plus a filter. Copy all or one section as text, addresses only, CSV or a Markdown table; click an address to copy just that one.
- README documents the OSC preset addresses (`/cam/<i>/preset/<n>`, `/cam/<i>/preset <n>`, `/cam/<i>/preset/save`, feedback `/cam/<i>/preset/active`).

## [0.8.1] - 2026-09-15

### Changed
- Adding a device whose NDI name is not a Tail 2 switches Type to Video only and says so; the offline pill and a failed Test connection now point at Type → Video only for devices that never answer VISCA.

## [0.8.0] - 2026-09-15

Eyes on everything.

### Added
- Video-only sources: anything that is not a Tail 2 (an SDI-to-NDI encoder such as the ZowieBox, another camera, a media server output) goes in as **Add camera → Video only**. It sits in the rack with a live picture and tally like the others, can be put on stage and selected from MIDI / OSC / keyboard, and has no pan / tilt / zoom, presets or camera settings. Sources: NDI (by name, or Auto by IP), RTSP, SRT, Web UI, Webcam, Demo.
- NDI discovery asks the device at the address you type directly, so encoders that do not announce themselves over mDNS (or sit on another subnet) still appear in the source list. The rack numbering (`/cam/<i>`) counts monitors like cameras.

### Changed
- The header counts cameras and monitors separately.

### Fixed
- NDI senders that attach per-frame metadata (the ZowieBox does) crashed the app with heap corruption right after the first frame: the metadata pointer was being re-marshalled before it went back to the runtime. It is now passed back untouched.

## [0.7.0] - 2026-09-15

Native NDI.

### Added
- NDI video source: the app receives the camera's NDI stream itself through the NDI runtime on the computer (installed with NDI Tools or the NDI Runtime). No conversion tools, no webcam tricks. It uses NDI's low-bandwidth proxy stream (640×360), which is what a control monitor needs and costs the camera and the network almost nothing while the full-quality feed goes to your media server.
- NDI source discovery in the camera dialog: leave the source on **Auto** and the app picks the NDI source at the camera's IP, or choose one by name. Cameras' IPs are passed to discovery so they are found across subnets.
- Automatic reconnect: if the source disappears (camera switches mode, network blip) the receiver goes back to searching and reattaches when it returns.
- The camera on stage receives at full rate; rack thumbnails get a lower rate to keep CPU down.
- `npm run ndi-probe`: lists NDI sources on the network and pulls a few frames, for troubleshooting.
- Auto source matching copes with a camera that is on Wi-Fi and Ethernet at once (its NDI stream may be advertised from the other address): it falls back to the NDI name carrying the camera's name, then to the one Tail 2 no other camera has claimed. When nothing matches, the viewport lists the sources it can see so you can pick one by name.

### Fixed
- Quitting waits until the NDI receivers are destroyed; exiting with receivers still alive hung the process.

### Notes
- Verified against two Tail 2s in NDI mode on the local network with NDI runtime 6.3.
- The NDI runtime is not bundled (NDI's licence terms). Without it, the NDI source shows what to install.

## [0.6.2] - 2026-09-15

### Added
- Edit camera: change a camera's name, IP address, VISCA port, video source (RTSP / SRT / Web UI / Webcam / NDI / Demo) and stream address after the fact. From the stage's **Edit** button or the rack's right-click menu. Changing the IP or source reconnects control and restarts the picture immediately; a **Default** button restores the standard address for the chosen source.
- Webcam video source: any video device the computer sees. That covers the Tail 2 over USB-C (UVC mode) and, importantly, NDI: run NDI Tools → Webcam Input, pick the camera's NDI source, then choose Webcam in the app. Preset thumbnails work from it too.
- `npm run diagnose -- <camera-ip>`: sends every inquiry the app uses to a real camera, prints what it answers or rejects, and pulls three seconds of the stream with the bundled ffmpeg.

### Fixed
- Camera settings panel on a real Tail 2: the state read-back was all-or-nothing, so one inquiry the camera did not answer left the whole panel disabled and unresponsive. Every inquiry is now tolerant; anything the camera will not report shows the last value you set (or a default), and the panel header lists those items. Clicks show their new state immediately and the camera confirms on the next poll; if the camera rejects a command, the header says which one and why.

### Changed
- Clearer wording when a source has no in-app preview (NDI): control keeps working, and the Web UI source is suggested to keep a picture while the camera streams NDI to a switcher.

## [0.6.1] - 2026-09-11

### Fixed
- macOS packages are now actually produced: the release workflow no longer hands electron-builder an empty signing certificate path when no certificate secret is configured (that made the v0.6.0 macOS job fail; v0.6.0 only has Windows files). Without a Developer ID the app is ad-hoc signed so it launches on Apple Silicon (right-click → Open the first time).

## [0.6.0] - 2026-09-11

Milestone 6: ship.

### Added
- macOS builds: `EZY-CTRL-<version>-arm64.dmg` (Apple Silicon) and `EZY-CTRL-<version>-x64.dmg` (Intel), plus zip archives, built by the release workflow with the right ffmpeg for each architecture.
- Auto-update: the installed app checks GitHub Releases on startup (switchable in Help), downloads in the background and offers "Restart to update" in the header. Needs the repository's releases to be publicly readable.
- First-run guide: with no camera configured the stage shows the steps to get a Tail 2 on screen (network, IP, RTSP mode, add camera), a "Try the demo" button that adds a demo camera, the keyboard cheat sheet and the update controls. The same page is behind the `?` button later.
- Release workflow accepts optional code-signing secrets (Windows Authenticode, Apple Developer ID + notarization); unsigned builds are produced without them.
- App version and platform shown in Help; `npm run dist:mac` builds the macOS packages locally on a Mac.

## [0.5.0] - 2026-09-11

Milestone 5: production niceties.

### Added
- Camera state read-back: tracking, tracking mode, record, orientation, focus mode, exposure mode and white-balance mode are polled every 2 s, so the stage and the TRACK / REC buttons mirror what the camera is really doing (including changes made by gestures or another controller).
- Camera settings drawer (header button, stage button, or `I`): AI tracking (on/off, single/group, speed, auto-zoom framing, only-me), focus (auto/manual, one-push, position), exposure (auto/manual, compensation, shutter and gain steps, backlight, anti-flicker), white balance (mode, one-push, colour temperature, R/B gain) and image (style, brightness, contrast, saturation, sharpness, hue). Every control is one VISCA command, read back after each change.
- Tally per camera: program (red) and preview (green) badges on the rack and the stage. Set from the rack's right-click menu, from mappings (`Tally: program / preview / clear` actions), or over OSC: `/cam/<i>/tally <0|1|2>`, `/tally/pgm <i>`, `/tally/pvw <i>`. One program and one preview at a time. Fed back as `/cam/<i>/tally`.
- Per-camera scope in the Mapping panel: bindings under "Selected camera" follow whatever is on stage; bindings under a CAM tab are pinned to that camera.
- Fake camera answers every settings inquiry and command, for testing without hardware.

### Changed
- Rack cards show TRK while the camera reports tracking on.

## [0.4.0] - 2026-09-11

Milestone 4: map anything.

### Added
- Action registry: every control (camera select, 8-way jog, pan/tilt axes, jog speed, home, zoom level / tele / wide, preset recall / save, tracking, record, rotate, AF push, log, mapping) is a named action that keyboard, MIDI and OSC all drive the same way.
- Mapping panel (header button or `M`): one row per action with MIDI, OSC address and Keyboard columns. Click **Learn**, move a control on your MIDI device, done. Click **Set** to capture a key. Reset to defaults restores the keyboard layout.
- MIDI in via Web MIDI: notes and CC buttons (≥ 64 press, < 64 release), CC faders / knobs for zoom level, jog speed, pan and tilt axes (centre = stop, dead zone, speed follows deflection). A note range maps onto presets (base note + 63) or cameras (base + 8). Per-device enable switches, hot-plug.
- OSC in on UDP 9000 (configurable) with a built-in address scheme that is always on: `/cam/<i>/preset/<n>`, `/cam/<i>/ptz/<dir>`, `/cam/<i>/ptz/pan`, `/cam/<i>/zoom`, `/cam/<i>/track`, `/cam/select` and more; `<i>` is the camera number or `sel`. Copy the full list from the panel.
- OSC feedback (optional) to a host:port: `/cam/select`, `/cam/<i>/preset/active`, `/cam/<i>/online`, `/cam/<i>/position` at 4 Hz, for TouchOSC or Companion displays.
- Monitor of the last MIDI / OSC / feedback messages in the panel; header shows the live MIDI device and OSC port.
- `npm run osc-send /cam/1/preset/2` sends a test OSC message.

### Changed
- Keyboard shortcuts now come from the mapping table (same defaults as before) and can be changed.

## [0.3.0] - 2026-09-11

Milestone 3: unlimited presets, plus an in-app log.

### Added
- Presets rail (right side): Save captures the camera's exact pan / tilt / zoom and a thumbnail from the live picture. No limit on the count; they live in the app, not in the camera's slots.
- Click a preset to recall it with an absolute move at the recall speed set in the footer. Number keys `1-9` recall the first nine; `Ctrl+S` saves.
- Active preset is highlighted and shown on the viewport ("P1 · Wide stage"); any manual move or a drift away from the position clears it.
- Drag to reorder, double-click to rename, right-click (or the ⋯ button) for Update to current position, Update thumbnail, Store in camera slot (0-255, so other VISCA controllers can recall it), Delete.
- Import / Export presets as JSON.
- Log drawer (header button or `L`): VISCA connection changes, ffmpeg / video errors, failed commands, preset actions and renderer exceptions, with level filter and text search. Backed by `logs/ezy-ctrl.log` in the config folder ("Open log file").
- Fake Tail 2 for development: `npm run fake-camera` answers VISCA on 127.0.0.1:52381 with moving pan / tilt / zoom.

### Changed
- Camera selection moved to `Ctrl+1-9` (plain digits now recall presets).
- Removing a camera also removes its presets.

## [0.2.0] - 2026-09-11

Milestone 2: see the picture.

### Added
- Live video in the viewport. A bundled ffmpeg pulls the camera's RTSP (or SRT) stream and remuxes H.264 into fragmented MP4 with no re-encoding; the app splits it into MP4 boxes and feeds a MediaSource-backed video element, one per camera.
- Every camera in the rack shows its live picture; the selected camera plays large on the stage and its rack slot reads "ON STAGE".
- Stream overlay: source, resolution, fps, buffer depth (target 0.25-0.45 s, auto catch-up, hard resync past 1.2 s), dropped frames.
- Automatic reconnect with backoff when the stream drops, with the ffmpeg error shown on the viewport.
- Codec detection from the stream (H.264 profile/level, H.265 where the GPU supports it).
- "Web UI" video source shows the camera's own web page inside the app.
- "Demo" video source: a built-in moving test pattern so the app can be tried without a camera.
- Snapshot of the current frame (used for preset thumbnails in the next milestone).

### Notes
- The RTSP path is not yet verified against a physical Tail 2. The demo source exercises the whole pipeline.
- The installer is about 80 MB larger because ffmpeg ships inside it.

## [0.1.0] - 2026-09-11

First cut of milestone 1: talk to the camera.

### Added
- Electron + React + TypeScript app in the Rack layout: camera rack on the left, selected camera in the middle, preset rail on the right.
- VISCA over IP client (UDP 52381, Sony framing, sequence numbers, ACK / completion / error handling, timeouts).
- Full OBSBOT Tail 2 command set as typed builders: pan/tilt drive and absolute, zoom, focus, camera presets, record, orientation, AI tracking.
- Add camera by IP with a Test connection button (reports latency and live pan / tilt / zoom). Cameras persist in `cameras.json`.
- Jog pad, pan / tilt speed sliders, zoom rocker and slider, Home, Track, Rec, Rotate, AF push.
- Keyboard: `1-9` select camera, `Q W E A D Z S C` jog, `H` home, `-` `=` zoom, `[` `]` speed.
- Live position read-back polled every 500 ms.
- Windows one-click installer and portable exe (unsigned: Windows SmartScreen will ask once).

### Not yet
- Live video (milestone 2), app-side presets (milestone 3), MIDI / OSC mapping (milestone 4).
- Nothing has been verified against a physical Tail 2 yet.
