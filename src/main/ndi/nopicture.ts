/**
 * Why a camera has no picture, for the log. The tile shows the reason live; the log gets each reason once per
 * outage, so a receiver that keeps reconnecting (or a discovery list that flickers) does not repeat it. A picture
 * arriving starts a new outage. Kept free of the NDI runtime so it can be tested on its own.
 */
import type { NdiStateMessage } from '../../shared/types';

/** Different reasons logged in one outage before going quiet (a churning network must not flood the log). */
const MAX_REASONS = 20;

export class NoPictureLog {
  private readonly said = new Set<string>();

  /** The reason to log for this state change, or null. Only 'no-source' is logged here; errors have their own line. */
  note(state: NdiStateMessage['state'], message: string | undefined): string | null {
    if (state === 'receiving') {
      this.said.clear();
      return null;
    }
    if (state !== 'no-source' || !message || this.said.has(message) || this.said.size >= MAX_REASONS) return null;
    this.said.add(message);
    return message;
  }
}
