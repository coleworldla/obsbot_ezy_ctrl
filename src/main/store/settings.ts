import type { Settings } from '../../shared/types';
import { readJsonFile, writeFileAtomic } from './json-file';

export const DEFAULT_SETTINGS: Settings = {
  osc: { enabled: true, listenPort: 9000, feedbackEnabled: false, feedbackHost: '', feedbackPort: 9001, naming: 'name' },
  midi: { disabledDevices: [] },
  updates: { autoCheck: true },
  ndi: {},
  show: {},
};

/** settings.json: small, merged with defaults on read so new keys always exist. */
export class SettingsStore {
  private settings: Settings;

  constructor(private readonly file: string) {
    this.settings = this.read();
  }

  get(): Settings {
    return structuredClone(this.settings);
  }

  set(patch: Partial<Settings>): Settings {
    const next = merge(this.settings, patch);
    writeFileAtomic(this.file, JSON.stringify(next, null, 2));
    this.settings = next;
    return this.get();
  }

  private read(): Settings {
    return merge(structuredClone(DEFAULT_SETTINGS), readJsonFile<Settings>(this.file, (d) => !Array.isArray(d)) ?? {});
  }
}

function merge(base: Settings, patch: Partial<Settings>): Settings {
  return {
    osc: { ...base.osc, ...(patch.osc ?? {}) },
    midi: { ...base.midi, ...(patch.midi ?? {}) },
    updates: { ...base.updates, ...(patch.updates ?? {}) },
    ndi: { ...base.ndi, ...(patch.ndi ?? {}) },
    show: { ...base.show, ...(patch.show ?? {}) },
    window: patch.window ?? base.window,
  };
}
