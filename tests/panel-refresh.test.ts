import { describe, expect, it } from 'vitest';
import { PANEL_QUIET_MS, PanelActivity } from '../src/shared/panel-refresh';

describe('camera panel re-read while it is open', () => {
  it('re-reads a panel nobody is touching', () => {
    expect(new PanelActivity().quiet(0)).toBe(true);
  });

  it('waits until the panel has been left alone for a while after a change', () => {
    const a = new PanelActivity();
    a.touch(1000);
    expect(a.quiet(1000 + PANEL_QUIET_MS - 1)).toBe(false);
    expect(a.quiet(1000 + PANEL_QUIET_MS)).toBe(true);
  });

  it('not while a change is on its way to the camera, and counts from its answer', () => {
    const a = new PanelActivity();
    const done = a.send(0);
    expect(a.quiet(60_000)).toBe(false); // a long ISO walk
    done(60_000);
    expect(a.quiet(60_000 + PANEL_QUIET_MS - 1)).toBe(false);
    expect(a.quiet(60_000 + PANEL_QUIET_MS)).toBe(true);
  });

  it('a change answered twice still counts once', () => {
    const a = new PanelActivity();
    const done = a.send(0);
    const other = a.send(0);
    done(10);
    done(10);
    expect(a.quiet(10 + PANEL_QUIET_MS)).toBe(false); // the other change is still out
    other(20);
    expect(a.quiet(20 + PANEL_QUIET_MS)).toBe(true);
  });

  it('not while a pointer is down in the panel (a slider held still)', () => {
    const a = new PanelActivity();
    a.held = true;
    expect(a.quiet(60_000)).toBe(false);
    a.held = false;
    expect(a.quiet(60_000)).toBe(true);
  });

  it('drops a reading when anything was changed or sent while it was out', () => {
    const a = new PanelActivity();
    const m1 = a.mark();
    expect(a.current(m1)).toBe(true);
    a.touch(5);
    expect(a.current(m1)).toBe(false);

    const m2 = a.mark();
    const done = a.send(6);
    expect(a.current(m2)).toBe(false);
    done(7);
    expect(a.current(a.mark())).toBe(true);
  });

  it('drops a reading when a pointer went down while it was out', () => {
    const a = new PanelActivity();
    const m = a.mark();
    a.held = true;
    expect(a.current(m)).toBe(false);
  });
});
