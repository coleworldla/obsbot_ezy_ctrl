/** This window's scopes settings (shared/scopes/settings.ts), kept in localStorage, and the hook that reads them. */
import { useSyncExternalStore } from 'react';
import { ScopesStore, type ScopesSettings, type ScopesStorage } from '../../../shared/scopes/settings';

function storage(): ScopesStorage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined; // settings then last for this session
  }
}

export const scopesStore = new ScopesStore(storage());

/** One value out of the settings; re-renders when it changes. `pick` must return a value or a part of the settings, not a new object. */
export function useScopes<T>(pick: (s: ScopesSettings) => T): T {
  return useSyncExternalStore(scopesStore.subscribe, () => pick(scopesStore.get()));
}
