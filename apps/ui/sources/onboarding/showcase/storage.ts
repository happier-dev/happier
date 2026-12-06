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

export function setShowcaseSeenVersion(version: string): void {
    const storage = getStorage();
    storage.set(SHOWCASE_SEEN_VERSION_KEY, version);
    storage.delete(SHOWCASE_AWAITING_SIGN_IN_KEY);
    emitChanged();
}

export function clearShowcaseSeenVersion(): void {
    const storage = getStorage();
    storage.delete(SHOWCASE_SEEN_VERSION_KEY);
    storage.delete(SHOWCASE_AWAITING_SIGN_IN_KEY);
    emitChanged();
}

export function isShowcaseAwaitingSignIn(): boolean {
    return getStorage().getBoolean(SHOWCASE_AWAITING_SIGN_IN_KEY) === true;
}

export function markShowcaseAwaitingSignIn(): void {
    getStorage().set(SHOWCASE_AWAITING_SIGN_IN_KEY, true);
}

export function subscribeShowcaseSeenVersion(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}
