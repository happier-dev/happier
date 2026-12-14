/** A blob remains live while the head or any retained revision references it. */
export function selectArtifactOrphanBlobs<Blob extends { id: string }>(
    blobs: readonly Blob[],
    headBlobId: string | null | undefined,
    keptBlobIds: readonly (string | null)[],
): Blob[] {
    const retainedIds = new Set([headBlobId, ...keptBlobIds]);
    return blobs.filter(blob => !retainedIds.has(blob.id));
}
