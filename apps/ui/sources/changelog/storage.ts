import { MMKV } from 'react-native-mmkv';

let mmkv: MMKV | null = null;
function getStorage(): MMKV {
    return (mmkv ??= new MMKV());
}

const LAST_VIEWED_RELEASE_ID_KEY = 'changelog-last-viewed-release-id';
const LEGACY_LAST_VIEWED_VERSION_KEY = 'changelog-last-viewed-version';
const listeners = new Set<() => void>();

export function getLastViewedReleaseId(): string | null {
    const storage = getStorage();
    const releaseId = storage.getString(LAST_VIEWED_RELEASE_ID_KEY);
    if (releaseId !== undefined) return releaseId;
    // Released 0.2 clients stored numeric Version identities; retain their history on upgrade.
    const legacyVersion = storage.getNumber(LEGACY_LAST_VIEWED_VERSION_KEY) ?? 0;
    return legacyVersion > 0 ? String(legacyVersion) : null;
}

export function setLastViewedReleaseId(releaseId: string): void {
    if (getLastViewedReleaseId() === releaseId) return;
    getStorage().set(LAST_VIEWED_RELEASE_ID_KEY, releaseId);
    for (const listener of listeners) listener();
}

export function subscribeChangelogReadState(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

export function hasUnreadChangelog(latestReleaseId: string | null): boolean {
    if (!latestReleaseId) {
        return false;
    }

    const lastViewedReleaseId = getLastViewedReleaseId();
    if (lastViewedReleaseId === null) {
        return false;
    }

    return latestReleaseId !== lastViewedReleaseId;
}
