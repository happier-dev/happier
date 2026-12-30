import { isDeepStrictEqual } from 'node:util';
import {
    LocalServiceInventorySnapshotDeltaV1Schema,
    LocalServiceInventorySnapshotV1Schema,
} from '@happier-dev/protocol/local/services/inventory/v1';
import type {
    LocalServiceInventorySnapshotDeltaV1,
    LocalServiceInventorySnapshotV1,
} from '@happier-dev/protocol/local/services/inventory/v1';
import { materialEntry } from './registry';
import type { NormalizedLocalServiceInventoryEntry, NormalizedLocalServiceInventorySnapshot, NormalizedSessionBackgroundProgram } from './scanner';

function projectEntry({ establishedConnections: _internalConnectionFact, listenerCommand: _listenerCommand,
    ...entry }: NormalizedLocalServiceInventoryEntry) {
    return entry;
}

function projectProgram({ startedAtEpochMs, ...program }: NormalizedSessionBackgroundProgram, generatedAt: number) {
    // Program references survive sibling changes, so compute age at this snapshot's time.
    return startedAtEpochMs === undefined ? program : { ...program, uptimeMs: Math.max(0, generatedAt - startedAtEpochMs) };
}

/** Local guard and Provider discovery observations stay private on every Inventory V1 egress. */
export function projectLocalServiceInventorySnapshotV1(
    snapshot: NormalizedLocalServiceInventorySnapshot,
): LocalServiceInventorySnapshotV1 {
    return LocalServiceInventorySnapshotV1Schema.parse({
        ...snapshot,
        previewChangedAt: snapshot.previewChangedAt ?? 0,
        entries: snapshot.entries.map(projectEntry),
        ...(snapshot.backgroundPrograms && snapshot.backgroundPrograms.length > 0
            ? { backgroundPrograms: snapshot.backgroundPrograms.map(program => projectProgram(program, snapshot.generatedAt)) }
            : {}),
    });
}

/**
 * A watch answer for a caller that holds `base`: only entries whose material facts changed.
 * Consumers render material facts only, so an unchanged entry keeps the caller's held row.
 */
export function projectLocalServiceInventorySnapshotDeltaV1(
    base: NormalizedLocalServiceInventorySnapshot,
    next: NormalizedLocalServiceInventorySnapshot,
): LocalServiceInventorySnapshotDeltaV1 {
    const baseById = new Map(base.entries.map(entry => [entry.id, entry]));
    const nextIds = new Set(next.entries.map(entry => entry.id));
    const removedIds = base.entries.filter(entry => !nextIds.has(entry.id)).map(entry => entry.id);
    const upserts = next.entries.filter((entry) => {
        const held = baseById.get(entry.id);
        return !held || !isDeepStrictEqual(materialEntry(projectEntry(held)), materialEntry(projectEntry(entry)));
    });
    // The caller derives held order minus removals plus new ids appended; send order only when that differs.
    const derivedOrder = [...base.entries.map(entry => entry.id).filter(id => nextIds.has(id)),
        ...next.entries.filter(entry => !baseById.has(entry.id)).map(entry => entry.id)];
    const sameOrder = derivedOrder.every((id, index) => next.entries[index]?.id === id);
    return LocalServiceInventorySnapshotDeltaV1Schema.parse({
        v: 1,
        machineId: next.machineId,
        baseGeneratedAt: base.generatedAt,
        generatedAt: next.generatedAt,
        previewChangedAt: next.previewChangedAt ?? 0,
        refreshState: next.refreshState,
        upserts: upserts.map(projectEntry),
        removedIds,
        ...(sameOrder ? {} : { order: next.entries.map(entry => entry.id) }),
        // The registry retains the program list reference until its material facts change.
        ...(next.backgroundPrograms !== base.backgroundPrograms
            ? { backgroundPrograms: next.backgroundPrograms?.map(program => projectProgram(program, next.generatedAt)) ?? [] }
            : {}),
        ...(next.recordedProgramFailures !== base.recordedProgramFailures
            ? { recordedProgramFailures: next.recordedProgramFailures ?? [] }
            : {}),
        diagnostics: next.diagnostics,
    });
}
