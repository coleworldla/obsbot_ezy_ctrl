import { describe, expect, it } from 'vitest';
import { HeldKeys, isTypingIn } from '../../src/renderer/src/control/held-keys';
import { keyInputFrom, matchMappings, defaultMappings } from '../../src/shared/mapping';

const ev = (key: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}) => ({ key, code: `Key${key.toUpperCase()}`, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift, altKey: !!mods.alt });
const press = (h: HeldKeys, e: ReturnType<typeof ev>) => h.press(e, keyInputFrom(e, 'press')!);
const actions = (input: Parameters<typeof matchMappings>[1] | null) => (input ? matchMappings(defaultMappings(), input).map((i) => `${i.actionId} ${i.phase}`) : []);

describe('held keys', () => {
  it('a key let go with a modifier added since still ends the jog it started', () => {
    const h = new HeldKeys();
    press(h, ev('w'));
    expect(actions(h.release(ev('W', { shift: true })))).toEqual(['ptz.up release']);
  });

  it('Ctrl+S with Ctrl let go first is not a jog-down release', () => {
    const h = new HeldKeys();
    press(h, ev('s', { ctrl: true }));
    expect(actions(h.release(ev('s')))).toEqual(['preset.save release']);
  });

  it('a key that was not pressed here releases nothing (it was typed into a field)', () => {
    expect(new HeldKeys().release(ev('w'))).toBeNull();
  });

  it('losing the window releases everything held, once', () => {
    const h = new HeldKeys();
    press(h, ev('w'));
    press(h, ev('='));
    expect(h.releaseAll().flatMap(actions).sort()).toEqual(['ptz.up release', 'zoom.tele release']);
    expect(h.releaseAll()).toEqual([]);
    expect(h.release(ev('w'))).toBeNull();
  });
});

describe('is a key press meant for the focused control', () => {
  const el = (tagName: string, type = '') => ({ tagName, type, isContentEditable: false }) as unknown as EventTarget;

  it('text fields and lists take every key', () => {
    for (const t of [el('INPUT', 'text'), el('INPUT', 'number'), el('TEXTAREA'), el('SELECT')]) expect(isTypingIn(t, 'w')).toBe(true);
  });

  it('a slider that was just dragged keeps only the keys it uses itself', () => {
    expect(isTypingIn(el('INPUT', 'range'), 'w')).toBe(false);
    expect(isTypingIn(el('INPUT', 'range'), '1')).toBe(false);
    expect(isTypingIn(el('INPUT', 'range'), 'ArrowUp')).toBe(true);
    expect(isTypingIn(el('INPUT', 'range'), 'PageDown')).toBe(true);
  });

  it('a checkbox keeps the space bar', () => {
    expect(isTypingIn(el('INPUT', 'checkbox'), ' ')).toBe(true);
    expect(isTypingIn(el('INPUT', 'checkbox'), 'w')).toBe(false);
  });

  it('nothing focused', () => {
    expect(isTypingIn(null, 'w')).toBe(false);
    expect(isTypingIn(el('BUTTON'), 'w')).toBe(false);
  });
});
