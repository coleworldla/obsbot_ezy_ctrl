/**
 * Which NDI frames go on to the window. The camera's own frame rate decides: every frame of the preview stream
 * (640x360) is delivered, on stage and in the rack alike, so a camera that is moving never stutters on screen.
 *
 * The one exception is a rack thumbnail of a full-quality stream (`bandwidth=high`, 1080p or more): at several MB a
 * frame, every frame of five of those would swamp the app, so a thumbnail of one is thinned to a few frames a second.
 * On stage (and in a scopes comparison) even that stream gets every frame.
 */

/** A frame this big or bigger comes from a full-quality stream, not the preview. */
export const BIG_FRAME_PIXELS = 1280 * 720;
/** Frame rate of a rack thumbnail of a full-quality stream. */
export const BIG_THUMBNAIL_FPS = 8;

export class FrameGate {
  private lastAt = Number.NEGATIVE_INFINITY;

  /** Whether the frame that arrived at `now` (ms) goes to the window. */
  pass(now: number, width: number, height: number, focused: boolean): boolean {
    const thinned = !focused && width * height >= BIG_FRAME_PIXELS;
    if (thinned && now - this.lastAt < 1000 / BIG_THUMBNAIL_FPS - 2) return false;
    this.lastAt = now;
    return true;
  }
}
