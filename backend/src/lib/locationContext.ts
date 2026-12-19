import { AsyncLocalStorage } from 'node:async_hooks';

interface LocationStore {
  selectedLocationId: number | null;
}

const storage = new AsyncLocalStorage<LocationStore>();

/**
 * Runs a callback (typically an Express request handler chain) with a
 * validated active location filter attached to the async execution context.
 */
export function runWithSelectedLocation<T>(selectedLocationId: number | null, fn: () => T): T {
  return storage.run({ selectedLocationId }, fn);
}

/**
 * Returns the active selected location ID for the current HTTP request,
 * or `null` when viewing all permitted locations.
 */
export function getSelectedLocationId(): number | null {
  return storage.getStore()?.selectedLocationId ?? null;
}
