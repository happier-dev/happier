const localStorageFlagCache = new WeakMap<Storage, Map<string, boolean>>();

function canUseLocalStorage(): boolean {
  return (
    typeof localStorage !== 'undefined' &&
    typeof (localStorage as any)?.getItem === 'function'
  );
}

export function isDebugFlagEnabled(params: Readonly<{
  globalKey: string;
  localStorageKey: string;
}>): boolean {
  const { globalKey, localStorageKey } = params;

  if (typeof globalThis !== 'undefined' && (globalThis as any)[globalKey] === true) {
    return true;
  }

  if (!canUseLocalStorage()) return false;
  const storage = localStorage;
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
}

