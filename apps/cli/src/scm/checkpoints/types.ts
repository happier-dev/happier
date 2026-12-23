import type { CheckpointAttributionScope, FileChangeEvidence, TurnChangeSet } from '@happier-dev/protocol';

import type { ScmBackendContext } from '../types';

export type RepositoryCheckpointCapturePhase = 'message-start' | 'turn-start' | 'turn-final';

export type RepositoryCheckpointRef = Readonly<{
    scopeId: string;
    encodedScope: string;
    phase: RepositoryCheckpointCapturePhase;
    checkpointId: string;
    ref: string;
}>;

export type RepositoryCheckpointRefs = Readonly<{
    scopeId: string;
    encodedScope: string;
    messageStart?: RepositoryCheckpointRef;
    turnStart?: RepositoryCheckpointRef;
    turnFinal?: RepositoryCheckpointRef;
}>;

export const REPOSITORY_CHECKPOINT_AVAILABILITY_REASONS = [
    'not_repo',
    'scm_exec_unavailable',
    'unsupported_scm',
    'missing_repo_root',
    'command_failed',
    'permission_denied',
    'missing_git',
] as const;

export type RepositoryCheckpointAvailabilityReason = typeof REPOSITORY_CHECKPOINT_AVAILABILITY_REASONS[number];

export const REPOSITORY_CHECKPOINT_TURN_PROJECTION_UNAVAILABLE_REASONS = [
    ...REPOSITORY_CHECKPOINT_AVAILABILITY_REASONS,
    'missing_source',
    'missing_base',
    'missing_final',
    'invalid_ref',
    'diff_failed',
    'capture_failed',
] as const;

export type RepositoryCheckpointTurnProjectionUnavailableReason = typeof REPOSITORY_CHECKPOINT_TURN_PROJECTION_UNAVAILABLE_REASONS[number];

export type RepositoryCheckpointTurnProjectionStatus = 'available' | 'unavailable';

export type RepositoryCheckpointAvailability =
    | Readonly<{
        available: true;
        repoRoot: string;
        mode: '.git';
    }>
    | Readonly<{
        available: false;
        reason: RepositoryCheckpointAvailabilityReason;
        message: string;
    }>;

export type RepositoryCheckpointReceiptId =
    | 'checkpoint.captured'
    | 'checkpoint.aliased'
    | 'checkpoint.finalized'
    | 'checkpoint.diff_computed'
    | 'checkpoint.cleanup_pruned';

export type RepositoryCheckpointReceipt = Readonly<{
    id: RepositoryCheckpointReceiptId;
    ref?: string;
    commitSha?: string;
    treeSha?: string;
    phase?: RepositoryCheckpointCapturePhase;
    prunedCount?: number;
    refs?: readonly string[];
}>;

/** Git paths read once with repository discovery, so each capture/evidence write skips its own `rev-parse`. */
export type GitCheckpointRepositoryPaths = Readonly<{
    index: string;
    checkpointEvidence: string;
}>;

export type GitCheckpointBackendContext = ScmBackendContext & Readonly<{
    checkpointGitPaths?: GitCheckpointRepositoryPaths;
}>;

export type RepositoryCheckpointCaptureRequest = Readonly<{
    context: GitCheckpointBackendContext;
    checkpointRef: RepositoryCheckpointRef;
    message?: string;
}>;

export type RepositoryCheckpointCaptureResult =
    | Readonly<{
        success: true;
        checkpointRef: RepositoryCheckpointRef;
        commitSha: string;
        treeSha: string;
        receipts: readonly RepositoryCheckpointReceipt[];
    }>
    | Readonly<{
        success: false;
        kind: 'unavailable' | 'failed';
        reason: RepositoryCheckpointAvailabilityReason | 'capture_failed';
        error: string;
        receipts: readonly RepositoryCheckpointReceipt[];
    }>;

export type RepositoryCheckpointAliasRequest = Readonly<{
    context: GitCheckpointBackendContext;
    sourceRef: RepositoryCheckpointRef;
    targetRef: RepositoryCheckpointRef;
    /** The commit this caller's own capture wrote to `sourceRef`; the ref is then not re-read. */
    sourceCommitSha?: string;
}>;

export type RepositoryCheckpointAliasResult =
    | Readonly<{
        success: true;
        sourceRef: RepositoryCheckpointRef;
        targetRef: RepositoryCheckpointRef;
        commitSha: string;
        receipts: readonly RepositoryCheckpointReceipt[];
    }>
    | Readonly<{
        success: false;
        kind: 'unavailable' | 'failed';
        reason: RepositoryCheckpointTurnProjectionUnavailableReason;
        error: string;
        receipts: readonly RepositoryCheckpointReceipt[];
    }>;

export type RepositoryCheckpointDiffBaseRefSource =
    | 'turn_start'
    | 'message_start'
    | 'previous_final'
    | 'unavailable';

export type RepositoryCheckpointAttributionScope = CheckpointAttributionScope;

export type RepositoryCheckpointDiffRequest = Readonly<{
    context: GitCheckpointBackendContext;
    baseRef: RepositoryCheckpointRef;
    finalRef: RepositoryCheckpointRef;
    baseRefSource: Exclude<RepositoryCheckpointDiffBaseRefSource, 'unavailable'>;
    attributionScope: RepositoryCheckpointAttributionScope;
    /** Commits this caller's own captures wrote to the refs; the refs are then not re-read. */
    baseCommitSha?: string;
    finalCommitSha?: string;
}>;

export type RepositoryCheckpointDiffResult =
    | Readonly<{
        success: true;
        baseRef: RepositoryCheckpointRef;
        finalRef: RepositoryCheckpointRef;
        baseRefSource: Exclude<RepositoryCheckpointDiffBaseRefSource, 'unavailable'>;
        contentConfidence: 'exact' | 'unavailable';
        attributionScope: RepositoryCheckpointAttributionScope;
        files: readonly FileChangeEvidence[];
        receipts: readonly RepositoryCheckpointReceipt[];
    }>
    | Readonly<{
        success: false;
        kind: 'unavailable' | 'failed';
        reason: RepositoryCheckpointTurnProjectionUnavailableReason;
        error: string;
        baseRefSource: RepositoryCheckpointDiffBaseRefSource;
        contentConfidence: 'unavailable';
        attributionScope: RepositoryCheckpointAttributionScope;
        receipts: readonly RepositoryCheckpointReceipt[];
    }>;

export type RepositoryCheckpointTurnProjection = Readonly<{
    status: RepositoryCheckpointTurnProjectionStatus;
    turnChangeSet: TurnChangeSet;
}>;

export type RepositoryCheckpointListedRef = Readonly<{
    ref: string;
    committedAtMs: number | null;
}>;

export type RepositoryCheckpointCleanupRequest = Readonly<{
    scopeId: string;
    refs: readonly RepositoryCheckpointListedRef[];
    nowMs?: number;
    maxAgeMs?: number;
    maxFinalizedTurns?: number;
    deleteRef: (ref: string) => Promise<void>;
}>;

export type RepositoryCheckpointCleanupResult =
    | Readonly<{
        success: true;
        prunedCount: number;
        prunedRefs: readonly string[];
        receipts: readonly RepositoryCheckpointReceipt[];
    }>
    | Readonly<{
        success: false;
        prunedCount: number;
        prunedRefs: readonly string[];
        error: string;
        receipts: readonly RepositoryCheckpointReceipt[];
    }>;
