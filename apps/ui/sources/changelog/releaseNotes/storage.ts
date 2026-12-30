import { MMKV } from 'react-native-mmkv';

let mmkv: MMKV | null = null;
function getStorage(): MMKV {
    return (mmkv ??= new MMKV());
}

const LAST_SEEN_RELEASE_ID_KEY = 'release-notes-last-seen-release-id';
const MIGRATION_SEEDED_RELEASE_ID_KEY = 'release-notes-migration-seeded-release-id';
const CACHED_MANIFEST_KEY = 'release-notes-cached-manifest-v1';
const CACHED_MANIFEST_FETCHED_AT_KEY = 'release-notes-cached-manifest-fetched-at';
const CACHED_ASSET_INDEX_KEY = 'release-notes-cached-asset-index-v1';
const CACHED_ASSET_INDEX_FETCHED_AT_KEY = 'release-notes-cached-asset-index-fetched-at';
const LEGACY_CHANGELOG_AUTO_SEEN_BASELINE_KEY = 'release-notes-legacy-changelog-auto-seen-baseline';

const lastSeenReleaseIdListeners = new Set<() => void>();
let releaseNotesRuntimeVersion = 0;

export function getReleaseNotesRuntimeVersion(): number {
    return releaseNotesRuntimeVersion;
}

export function emitReleaseNotesRuntimeChanged(): void {
    releaseNotesRuntimeVersion += 1;
    for (const listener of lastSeenReleaseIdListeners) {
        listener();
    }
}

function emitLastSeenReleaseIdChanged(): void {
    emitReleaseNotesRuntimeChanged();
}

export function getLastSeenReleaseId(): string | null {
    return getStorage().getString(LAST_SEEN_RELEASE_ID_KEY) ?? null;
}

function hasStorageKey(storage: MMKV, key: string): boolean {
    if (typeof storage.contains === 'function') return storage.contains(key);
    return storage.getString(key) !== undefined
        || (typeof storage.getNumber === 'function' && storage.getNumber(key) !== undefined);
}

export function setLastSeenReleaseId(releaseId: string): void {
    const storage = getStorage();
    if (storage.getString(LAST_SEEN_RELEASE_ID_KEY) === releaseId) return;
    storage.set(LAST_SEEN_RELEASE_ID_KEY, releaseId);
    emitLastSeenReleaseIdChanged();
}

export function clearLastSeenReleaseId(): void {
    const storage = getStorage();
    if (!hasStorageKey(storage, LAST_SEEN_RELEASE_ID_KEY)) return;
    storage.delete(LAST_SEEN_RELEASE_ID_KEY);
    emitLastSeenReleaseIdChanged();
}

export function subscribeLastSeenReleaseId(listener: () => void): () => void {
    lastSeenReleaseIdListeners.add(listener);
    return () => {
        lastSeenReleaseIdListeners.delete(listener);
    };
}

export const subscribeReleaseNotesRuntime = subscribeLastSeenReleaseId;

export function getMigrationSeededReleaseId(): string | null {
    return getStorage().getString(MIGRATION_SEEDED_RELEASE_ID_KEY) ?? null;
}

export function setMigrationSeededReleaseId(releaseId: string): void {
    const storage = getStorage();
    if (storage.getString(MIGRATION_SEEDED_RELEASE_ID_KEY) === releaseId) return;
    storage.set(MIGRATION_SEEDED_RELEASE_ID_KEY, releaseId);
    emitReleaseNotesRuntimeChanged();
}

export function getLegacyChangelogAutoSeenBaseline(): string | null {
    return getStorage().getString(LEGACY_CHANGELOG_AUTO_SEEN_BASELINE_KEY) ?? null;
}

export function setLegacyChangelogAutoSeenBaseline(baseline: string): void {
    const storage = getStorage();
    if (storage.getString(LEGACY_CHANGELOG_AUTO_SEEN_BASELINE_KEY) === baseline) return;
    storage.set(LEGACY_CHANGELOG_AUTO_SEEN_BASELINE_KEY, baseline);
}

export function getCachedManifestRaw(): string | null {
    return getStorage().getString(CACHED_MANIFEST_KEY) ?? null;
}

export function setCachedManifestRaw(rawJson: string): void {
    const storage = getStorage();
    const changed = storage.getString(CACHED_MANIFEST_KEY) !== rawJson;
    if (changed) {
        storage.set(CACHED_MANIFEST_KEY, rawJson);
    }
    storage.set(CACHED_MANIFEST_FETCHED_AT_KEY, Date.now());
    if (changed) {
        emitReleaseNotesRuntimeChanged();
    }
}

export function getCachedManifestFetchedAt(): number | null {
    return getStorage().getNumber(CACHED_MANIFEST_FETCHED_AT_KEY) ?? null;
}

export function clearCachedManifest(): void {
    const storage = getStorage();
    const hadManifest = hasStorageKey(storage, CACHED_MANIFEST_KEY);
    const hadFetchedAt = hasStorageKey(storage, CACHED_MANIFEST_FETCHED_AT_KEY);
    if (!hadManifest && !hadFetchedAt) return;
    if (hadManifest) storage.delete(CACHED_MANIFEST_KEY);
    if (hadFetchedAt) storage.delete(CACHED_MANIFEST_FETCHED_AT_KEY);
    emitReleaseNotesRuntimeChanged();
}

export function getCachedAssetIndexRaw(): string | null {
    return getStorage().getString(CACHED_ASSET_INDEX_KEY) ?? null;
}

export function setCachedAssetIndexRaw(rawJson: string, publish = true): void {
    const storage = getStorage();
    const changed = storage.getString(CACHED_ASSET_INDEX_KEY) !== rawJson;
    if (changed) {
        storage.set(CACHED_ASSET_INDEX_KEY, rawJson);
    }
    storage.set(CACHED_ASSET_INDEX_FETCHED_AT_KEY, Date.now());
    if (changed && publish) {
        emitReleaseNotesRuntimeChanged();
    }
}

export function getCachedAssetIndexFetchedAt(): number | null {
    return getStorage().getNumber(CACHED_ASSET_INDEX_FETCHED_AT_KEY) ?? null;
}

export function clearCachedAssetIndex(): void {
    const storage = getStorage();
    const hadAssetIndex = hasStorageKey(storage, CACHED_ASSET_INDEX_KEY);
    const hadFetchedAt = hasStorageKey(storage, CACHED_ASSET_INDEX_FETCHED_AT_KEY);
    if (!hadAssetIndex && !hadFetchedAt) return;
    if (hadAssetIndex) storage.delete(CACHED_ASSET_INDEX_KEY);
    if (hadFetchedAt) storage.delete(CACHED_ASSET_INDEX_FETCHED_AT_KEY);
    emitReleaseNotesRuntimeChanged();
}

export function hasUnreadRelease(latestReleaseId: string | null): boolean {
    if (!latestReleaseId) {
        return false;
    }
    const seen = getLastSeenReleaseId();
    if (seen == null) {
        // No seed yet — let migration decide. Return false until migration seeds explicit baseline.
        return false;
    }
    return seen !== latestReleaseId;
}
