export type ArtifactRevisionTime = Readonly<{ bodyVersion: number; savedAtMs: number }>;

/** Choose which saved revisions to discard from a newest-first list. */
export function selectArtifactRevisionEvictions(
    revisions: readonly ArtifactRevisionTime[],
    count: number,
    pinnedBodyVersions: readonly number[],
): ReadonlySet<number> {
    const evictions = new Set<number>();
    if (revisions.length <= count) return evictions;
    const pinned = new Set(pinnedBodyVersions);
    const protectedCount = Math.min(3, count);
    // Pins outside the newest window used to be kept in addition to that window.
    // Keep the same number of slots so those pins never displace more unpinned saves.
    const extraPins = revisions.slice(count).filter(revision => pinned.has(revision.bodyVersion)).length;
    const keepCount = count + extraPins;
    if (revisions.length <= keepCount) return evictions;
    if (protectedCount === count) {
        for (const { bodyVersion } of revisions.slice(count)) {
            if (!pinned.has(bodyVersion)) evictions.add(bodyVersion);
        }
        return evictions;
    }

    const kept = [...revisions];
    const newest = kept[0]!.savedAtMs;
    while (kept.length > keepCount) {
        let discard = -1;
        let smallest = Infinity;
        for (let index = protectedCount; index < kept.length; index += 1) {
            const revision = kept[index]!;
            if (pinned.has(revision.bodyVersion)) continue;
            const age = newest - revision.savedAtMs;
            const gap = kept[index - 1]!.savedAtMs - revision.savedAtMs;
            // Relative spacing leaves room for both recent edits and older milestones.
            const score = age === 0 ? 0 : gap / age;
            if (score <= smallest) {
                smallest = score;
                discard = index;
            }
        }
        evictions.add(kept[discard]!.bodyVersion);
        kept.splice(discard, 1);
    }
    return evictions;
}
