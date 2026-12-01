/**
 * An open camera panel re-reads the camera every few seconds, so changes made from elsewhere (SHOTZ, the camera's
 * own app or remote, auto white balance) show up. A re-read never overrides the user: it waits until the panel has
 * been left alone, and a reading that overlaps a change made here is dropped (the next one is fresh).
 */

/** How often an open camera panel re-reads the camera. */
export const PANEL_REFRESH_MS = 2500;
/** A re-read waits this long after the last change made in the panel (or the camera's answer to it). */
export const PANEL_QUIET_MS = 2000;

/** What the user is doing in one camera panel, as far as re-reading goes. Times are ms (Date.now()). */
export class PanelActivity {
  private last = -Infinity;
  private sending = 0;
  private changes = 0;
  /** Bumped by every pointer press, so a reading that overlaps one is dropped. */
  private presses = 0;
  private isHeld = false;

  /** A pointer is down in the panel (a slider being dragged, or held still). */
  get held(): boolean {
    return this.isHeld;
  }
  set held(down: boolean) {
    if (down && !this.isHeld) this.presses += 1;
    this.isHeld = down;
  }

  /** The panel shows a value the user just picked. */
  touch(now: number): void {
    this.last = now;
    this.changes += 1;
  }

  /** A change goes to the camera; call the returned function with the time its answer (or error) came in. */
  send(now: number): (answeredAt: number) => void {
    this.touch(now);
    this.sending += 1;
    let open = true;
    return (answeredAt) => {
      if (!open) return;
      open = false;
      this.sending -= 1;
      this.touch(answeredAt);
    };
  }

  /** May a re-read start now: nothing held, nothing on its way, and no change for PANEL_QUIET_MS? */
  quiet(now: number): boolean {
    return !this.isHeld && this.sending === 0 && now - this.last >= PANEL_QUIET_MS;
  }

  /** Taken as a re-read starts; see `current`. */
  mark(): string {
    return `${this.changes}:${this.presses}`;
  }

  /** May a reading that started at `mark` be shown: nothing changed, sent or pressed since, and nothing on its way? */
  current(mark: string): boolean {
    return !this.isHeld && this.sending === 0 && mark === this.mark();
  }
}
