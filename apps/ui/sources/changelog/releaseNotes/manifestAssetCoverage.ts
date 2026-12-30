import { collectReleaseMediaKeys } from './releaseMediaKeys';
import type { ReleaseNotesAssetIndex, ReleaseNotesManifest } from './types';

export function collectReleaseNotesManifestMediaKeys(manifest: ReleaseNotesManifest): string[] {
    return [...new Set(manifest.releases.flatMap(collectReleaseMediaKeys))].sort();
}

export function findMissingReleaseNotesAssetKeys(
    manifest: ReleaseNotesManifest,
    assetIndex: ReleaseNotesAssetIndex,
): string[] {
    return collectReleaseNotesManifestMediaKeys(manifest).filter((key) => !assetIndex.assets[key]);
}

export function doesAssetIndexCoverReleaseNotesManifest(
    manifest: ReleaseNotesManifest,
    assetIndex: ReleaseNotesAssetIndex,
): boolean {
    return findMissingReleaseNotesAssetKeys(manifest, assetIndex).length === 0;
}
