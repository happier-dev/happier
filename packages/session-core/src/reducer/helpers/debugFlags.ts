const localStorageFlagCache = new WeakMap<Storage, Map<string, boolean>>();

export function isDebugFlagEnabled(params: Readonly<{
  globalKey: string;
  localStorageKey: string;
}>): boolean {
  const { globalKey, localStorageKey } = params;

  if (typeof globalThis !== 'undefined' && (globalThis as Record<string, unknown>)[globalKey] === true) {
    return true;
  }

  try {
    const storage = globalThis.localStorage;
    if (typeof storage?.getItem !== 'function') return false;
    let cachedByKey = localStorageFlagCache.get(storage);
    if (!cachedByKey) {
      cachedByKey = new Map<string, boolean>();
      localStorageFlagCache.set(storage, cachedByKey);
    }
    const cached = cachedByKey.get(localStorageKey);
    if (cached !== undefined) return cached;
    const enabled = storage.getItem(localStorageKey) === '1';
    cachedByKey.set(localStorageKey, enabled);
    return enabled;
  } catch {
    // Browsers can deny the storage getter or the read itself.
    return false;
  }
}
