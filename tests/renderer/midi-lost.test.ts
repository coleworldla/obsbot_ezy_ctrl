import { describe, expect, it, vi } from 'vitest';

interface FakeInput {
  id: string;
  name: string;
  state: 'connected' | 'disconnected';
  onmidimessage?: (ev: { data: Uint8Array }) => void;
}
const input: FakeInput = { id: '1', name: 'Pad', state: 'connected' };
const access = { inputs: new Map([['1', input]]), onstatechange: null as (() => void) | null };
vi.stubGlobal('navigator', { requestMIDIAccess: async () => access });

const { MidiManager } = await import('../../src/renderer/src/control/midi');

describe('a MIDI controller that goes away', () => {
  it('is reported once when unplugged, so whatever it was moving can be stopped', async () => {
    const m = new MidiManager();
    const lost: string[] = [];
    m.onLost((name) => lost.push(name));
    await m.init([]);
    expect(lost).toEqual([]);
    input.state = 'disconnected';
    access.onstatechange!();
    access.onstatechange!();
    expect(lost).toEqual(['Pad']);
    input.state = 'connected';
    access.onstatechange!();
    expect(lost).toEqual(['Pad']);
  });

  it('is reported when it is switched off under Mapping', async () => {
    const m = new MidiManager();
    const lost: string[] = [];
    m.onLost((name) => lost.push(name));
    await m.init([]);
    m.setEnabled('Pad', false);
    expect(lost).toEqual(['Pad']);
  });
});
