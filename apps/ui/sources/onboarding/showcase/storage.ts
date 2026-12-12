import { MMKV } from 'react-native-mmkv';

let mmkv: MMKV | null = null;
function getStorage(): MMKV {
    return (mmkv ??= new MMKV());
}
const SHOWCASE_SEEN_VERSION_KEY = 'onboarding-showcase-seen-version';
const listeners = new Set<() => void>();

function emitChanged(): void {
    for (const listener of listeners) listener();
}

export function getShowcaseSeenVersion(): string | null {
    return getStorage().getString(SHOWCASE_SEEN_VERSION_KEY) ?? null;
}

export function setShowcaseSeenVersion(version: string): void {
    const storage = getStorage();
    if (storage.getString(SHOWCASE_SEEN_VERSION_KEY) === version) return;
    storage.set(SHOWCASE_SEEN_VERSION_KEY, version);
    emitChanged();
}

export function clearShowcaseSeenVersion(): void {
    const storage = getStorage();
    if (storage.getString(SHOWCASE_SEEN_VERSION_KEY) === undefined) return;
    storage.delete(SHOWCASE_SEEN_VERSION_KEY);
    emitChanged();
}

export function subscribeShowcaseSeenVersion(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}
