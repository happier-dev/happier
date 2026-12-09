import { REPOSITORY_CHECKPOINT_RECEIPT_IDS } from './receipts';
import {
    buildRepositoryCheckpointRef,
    createRepositoryCheckpointScopeMatcher,
    type parseRepositoryCheckpointRef,
} from './refs';
import { runGitCheckpointCommand } from './gitCheckpointCommands';
import type { RepositoryCheckpointRef } from './types';
import type {
    RepositoryCheckpointCleanupRequest,
    RepositoryCheckpointCleanupResult,
    RepositoryCheckpointListedRef,
} from './types';

const DEFAULT_MAX_FINALIZED_TURNS = 100;
const DEFAULT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** Dispose only the exact temporary capture this operation owns, after durable evidence is pinned. */
export async function disposeOwnedRepositoryCheckpointRef(input: Readonly<{
    cwd: string; checkpointRef: RepositoryCheckpointRef; expectedOid: string;
}>): Promise<void> {
    const expected = buildRepositoryCheckpointRef(input.checkpointRef);
    if (expected.ref !== input.checkpointRef.ref || expected.encodedScope !== input.checkpointRef.encodedScope) {
        throw new Error('Temporary checkpoint ref is outside its canonical namespace');
    }
    const result = await runGitCheckpointCommand({ cwd: input.cwd, args: ['update-ref', '-d', expected.ref, input.expectedOid] });
    if (!result.success) throw new Error(result.stderr || 'Temporary checkpoint ref cleanup failed');
}

function isOlderThan(input: {
    ref: RepositoryCheckpointListedRef;
    nowMs: number;
    maxAgeMs: number;
}): boolean {
    if (input.ref.committedAtMs === null) return false;
    return input.nowMs - input.ref.committedAtMs > input.maxAgeMs;
}

export async function pruneRepositoryCheckpointRefs(
    input: RepositoryCheckpointCleanupRequest,
): Promise<RepositoryCheckpointCleanupResult> {
    const nowMs = input.nowMs ?? Date.now();
    const maxAgeMs = input.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
    const maxFinalizedTurns = input.maxFinalizedTurns ?? DEFAULT_MAX_FINALIZED_TURNS;
    const matcher = createRepositoryCheckpointScopeMatcher(input.scopeId);
    const parsedRefs: Array<{
        listedRef: RepositoryCheckpointListedRef;
        parsed: NonNullable<ReturnType<typeof parseRepositoryCheckpointRef>>;
    }> = [];
    const rollbackBackupRefs: RepositoryCheckpointListedRef[] = [];
    for (const listedRef of input.refs) {
        const parsed = matcher.parseRef(listedRef.ref);
        if (parsed !== null) {
            parsedRefs.push({ listedRef, parsed });
        } else if (matcher.isRollbackBackupRef(listedRef.ref)) {
            rollbackBackupRefs.push(listedRef);
        }
    }

    const finalizedRefs = parsedRefs
        .filter((entry) => entry.parsed.phase === 'turn-final')
        .slice()
        .sort((a, b) => (b.listedRef.committedAtMs ?? 0) - (a.listedRef.committedAtMs ?? 0));
    const prunedFinalTurnIds = new Set<string>();

    finalizedRefs.forEach((entry, index) => {
        const shouldPrune = index >= maxFinalizedTurns || isOlderThan({ ref: entry.listedRef, nowMs, maxAgeMs });
        if (shouldPrune) {
            prunedFinalTurnIds.add(entry.parsed.checkpointId);
        }
    });

    const refsToPrune = parsedRefs.filter((entry) => {
        if (entry.parsed.phase === 'turn-final') {
            return prunedFinalTurnIds.has(entry.parsed.checkpointId);
        }
        if (entry.parsed.phase === 'turn-start') {
            if (isOlderThan({ ref: entry.listedRef, nowMs, maxAgeMs })) return true;
            if (prunedFinalTurnIds.has(entry.parsed.checkpointId)) return true;
            return false;
        }
        return isOlderThan({ ref: entry.listedRef, nowMs, maxAgeMs });
    });

    const rollbackBackupRefsToPrune = rollbackBackupRefs.filter((listedRef) =>
        isOlderThan({ ref: listedRef, nowMs, maxAgeMs }),
    );

    const prunedRefs: string[] = [];
    const allRefsToPrune: readonly RepositoryCheckpointListedRef[] = [
        ...refsToPrune.map((entry) => entry.listedRef),
        ...rollbackBackupRefsToPrune,
    ];
    for (const listedRef of allRefsToPrune) {
        try {
            await input.deleteRef(listedRef.ref);
            prunedRefs.push(listedRef.ref);
        } catch (error) {
            const receipts = prunedRefs.length > 0
                ? [{
                    id: REPOSITORY_CHECKPOINT_RECEIPT_IDS.cleanupPruned,
                    prunedCount: prunedRefs.length,
                    refs: prunedRefs,
                }]
                : [];
            return {
                success: false,
                prunedCount: prunedRefs.length,
                prunedRefs,
                error: error instanceof Error ? error.message : 'Failed to prune repository checkpoint refs',
                receipts,
            };
        }
    }

    const receipts = prunedRefs.length > 0
        ? [{
            id: REPOSITORY_CHECKPOINT_RECEIPT_IDS.cleanupPruned,
            prunedCount: prunedRefs.length,
            refs: prunedRefs,
        }]
        : [];

    return {
        success: true,
        prunedCount: prunedRefs.length,
        prunedRefs,
        receipts,
    };
}
