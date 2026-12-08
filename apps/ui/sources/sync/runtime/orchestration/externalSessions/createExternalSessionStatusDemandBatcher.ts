import {
    EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1,
    buildExternalSessionStatusDemandReplaceV1,
    type ExternalSessionStatusDemandEntryV1,
    type ExternalSessionStatusDemandReplaceV1,
} from '@happier-dev/protocol/sessions/external/statusDemandV1';

type DemandLink = Readonly<Omit<ExternalSessionStatusDemandEntryV1, 'demand'>>;

type DemandSnapshot = Readonly<{
    loaded: ReadonlyArray<DemandLink>;
    visible: ReadonlyArray<DemandLink>;
    open: ReadonlyArray<DemandLink>;
}>;

type DemandEmitter = (
    event: typeof EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1,
    payload: ExternalSessionStatusDemandReplaceV1,
) => void;

function buildEntries(snapshot: DemandSnapshot): ExternalSessionStatusDemandEntryV1[] {
    const entries: ExternalSessionStatusDemandEntryV1[] = new Array(
        snapshot.loaded.length + snapshot.visible.length + snapshot.open.length,
    );
    let offset = 0;
    for (let i = 0; i < snapshot.loaded.length; i += 1) {
        entries[offset++] = { ...snapshot.loaded[i]!, demand: 'loaded' };
    }
    for (let i = 0; i < snapshot.visible.length; i += 1) {
        entries[offset++] = { ...snapshot.visible[i]!, demand: 'visible' };
    }
    for (let i = 0; i < snapshot.open.length; i += 1) {
        entries[offset++] = { ...snapshot.open[i]!, demand: 'open' };
    }
    return entries;
}

function entriesEqual(
    left: ReadonlyArray<ExternalSessionStatusDemandEntryV1>,
    right: ReadonlyArray<ExternalSessionStatusDemandEntryV1>,
): boolean {
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
        const a = left[i]!;
        const b = right[i]!;
        if (
            a.machineId !== b.machineId
            || a.sessionId !== b.sessionId
            || a.linkGeneration !== b.linkGeneration
            || a.demand !== b.demand
        ) {
            return false;
        }
    }
    return true;
}

/**
 * Converts one viewport snapshot into one monotonic semantic replace-set.
 * It owns neither socket lifecycle nor per-row effects.
 */
export function createExternalSessionStatusDemandBatcher(
    params: Readonly<{ emit: DemandEmitter }>,
) {
    let revision = 0;
    let currentEntries: ExternalSessionStatusDemandEntryV1[] = [];
    let hasEmitted = false;

    const emitCurrent = (): void => {
        revision += 1;
        // `currentEntries` is already validated, deduplicated, and sorted by
        // `buildExternalSessionStatusDemandReplaceV1` in `replace()`, so emitting
        // or resending avoids a redundant O(N log N) re-parse/sort pass.
        params.emit(EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1, {
            v: 1,
            type: 'replace',
            revision,
            entries: currentEntries.slice(),
        });
    };

    return {
        replace(snapshot: DemandSnapshot): void {
            const next = buildExternalSessionStatusDemandReplaceV1({
                revision: 0,
                entries: buildEntries(snapshot),
            }).entries;
            if (!hasEmitted && next.length === 0) return;
            if (hasEmitted && entriesEqual(currentEntries, next)) return;
            currentEntries = next;
            hasEmitted = true;
            emitCurrent();
        },

        resend(): void {
            if (!hasEmitted) return;
            emitCurrent();
        },
    };
}
