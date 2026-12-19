import { AsyncLocalStorage } from 'node:async_hooks';
const storage = new AsyncLocalStorage();
/**
 * Runs a callback (typically an Express request handler chain) with a
 * validated active location filter attached to the async execution context.
 */
export function runWithSelectedLocation(selectedLocationId, fn) {
    return storage.run({ selectedLocationId }, fn);
}
/**
 * Returns the active selected location ID for the current HTTP request,
 * or `null` when viewing all permitted locations.
 */
export function getSelectedLocationId() {
    return storage.getStore()?.selectedLocationId ?? null;
}
//# sourceMappingURL=locationContext.js.map