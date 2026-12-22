/**
 * Which keys are down, so each one ends exactly what it started: a held jog must stop whatever happens before the key
 * comes up (a modifier added, a dialog opened, the window left).
 */
import type { KeyInput } from '../../../shared/mapping';

interface KeyEventLike {
  key: string;
  code: string;
}

/** The physical key: the same key prints "w" or "W" depending on Shift. */
const keyId = (e: KeyEventLike) => e.code || e.key.toLowerCase();

export class HeldKeys {
  private readonly held = new Map<string, KeyInput>();

  press(e: KeyEventLike, input: KeyInput): void {
    this.held.set(keyId(e), input);
  }

  /** The release that belongs to this key's press, or null when the press did not come through here. */
  release(e: KeyEventLike): KeyInput | null {
    const input = this.held.get(keyId(e));
    if (!input) return null;
    this.held.delete(keyId(e));
    return { ...input, phase: 'release' };
  }

  /** Everything still down, as releases: the window is about to stop hearing the keyboard. */
  releaseAll(): KeyInput[] {
    const out = [...this.held.values()].map((input): KeyInput => ({ ...input, phase: 'release' }));
    this.held.clear();
    return out;
  }
}

const SLIDER_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);
/** Inputs that take a click, not text. */
const CLICKED = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'color', 'file']);

/** Whether the focused control wants this key itself. A slider keeps the focus after a drag but only uses the arrows. */
export function isTypingIn(target: EventTarget | null, key: string): boolean {
  const t = target as (Partial<HTMLElement> & { type?: string }) | null;
  if (!t) return false;
  if (t.tagName === 'INPUT') {
    if (t.type === 'range') return SLIDER_KEYS.has(key);
    if (CLICKED.has(t.type ?? '')) return key === ' ' || key === 'Enter';
    return true;
  }
  return t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || !!t.isContentEditable;
}
