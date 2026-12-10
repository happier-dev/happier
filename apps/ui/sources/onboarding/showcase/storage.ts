import { MMKV } from 'react-native-mmkv';

let mmkv: MMKV | null = null;
function getStorage(): MMKV {
    return (mmkv ??= new MMKV());
}
const SHOWCASE_SEEN_VERSION_KEY = 'onboarding-showcase-seen-version';
// This device was seen signed out with the tour unread: its next sign-in is a first one here, even across a reload.
const SHOWCASE_AWAITING_SIGN_IN_KEY = 'onboarding-showcase-awaiting-sign-in';
const listeners = new Set<() => void>();

function emitChanged(): void {
    for (const listener of listeners) listener();
}

export function getShowcaseSeenVersion(): string | null {
    return getStorage().getString(SHOWCASE_SEEN_VERSION_KEY) ?? null;
}

function hasStorageKey(storage: MMKV, key: string): boolean {
    if (typeof storage.contains === 'function') return storage.contains(key);
    return storage.getString(key) !== undefined
        || (typeof storage.getBoolean === 'function' && storage.getBoolean(key) !== undefined);
}

export function setShowcaseSeenVersion(version: string): void {
    const storage = getStorage();
    const versionChanged = storage.getString(SHOWCASE_SEEN_VERSION_KEY) !== version;
    const hadAwaiting = hasStorageKey(storage, SHOWCASE_AWAITING_SIGN_IN_KEY);
    if (!versionChanged && !hadAwaiting) return;
    if (versionChanged) storage.set(SHOWCASE_SEEN_VERSION_KEY, version);
    if (hadAwaiting) storage.delete(SHOWCASE_AWAITING_SIGN_IN_KEY);
    emitChanged();
}

export function clearShowcaseSeenVersion(): void {
    const storage = getStorage();
    const hadVersion = hasStorageKey(storage, SHOWCASE_SEEN_VERSION_KEY);
    const hadAwaiting = hasStorageKey(storage, SHOWCASE_AWAITING_SIGN_IN_KEY);
    if (!hadVersion && !hadAwaiting) return;
    if (hadVersion) storage.delete(SHOWCASE_SEEN_VERSION_KEY);
    if (hadAwaiting) storage.delete(SHOWCASE_AWAITING_SIGN_IN_KEY);
    emitChanged();
}

export function isShowcaseAwaitingSignIn(): boolean {
    return getStorage().getBoolean(SHOWCASE_AWAITING_SIGN_IN_KEY) === true;
}

export function markShowcaseAwaitingSignIn(): void {
    const storage = getStorage();
    if (storage.getBoolean(SHOWCASE_AWAITING_SIGN_IN_KEY) === true) return;
    storage.set(SHOWCASE_AWAITING_SIGN_IN_KEY, true);
}

export function subscribeShowcaseSeenVersion(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}
