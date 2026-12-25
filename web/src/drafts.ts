import { useSyncExternalStore } from 'react';

/** Work the owner hasn't finished. It outlives the view it was typed in, until the page is closed. */
const drafts = new Map<string, unknown>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export const draftOf = <T>(key: string) => drafts.get(key) as T | undefined;
export function setDraft(key: string, value: unknown): void {
  if (value === undefined) drafts.delete(key); else drafts.set(key, value);
  for (const listener of listeners) listener();
}
export function useDraft<T>(key: string): [T | undefined, (value: T | undefined) => void] {
  const value = useSyncExternalStore(subscribe, () => draftOf<T>(key));
  return [value, (next) => setDraft(key, next)];
}
