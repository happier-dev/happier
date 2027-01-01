import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { CheckpointFailedScopeV1 } from '@happier-dev/protocol/sessions/control/checkpoints/v1';
import type { CheckpointCodeRollbackResult } from '@happier-dev/protocol/sessions/control/rollback/checkpointCodeRollback';
import type { SessionRollbackRangePublicationFailure } from '@happier-dev/protocol/sessions/rollback';

import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

/** Why Happier's Git checkpoint did not put the files back. */
export type CheckpointRollbackFailureStatus = Exclude<CheckpointCodeRollbackResult['status'], 'applied' | 'conversation_only'>;

/** The conversation went back, but something beside it did not settle. */
export type PartialTranscriptRewind =
    /** The native workspace did not go back, for the provider's typed reason. */
    | Readonly<{ kind: 'partial'; workspaceFailure: CheckpointFailedScopeV1; rangePublicationFailure?: SessionRollbackRangePublicationFailure }>
    /** The Git checkpoint did not put the files back, for its typed status. */
    | Readonly<{ kind: 'partial'; checkpointStatus: CheckpointRollbackFailureStatus; rangePublicationFailure?: SessionRollbackRangePublicationFailure }>
    | Readonly<{ kind: 'partial'; failure: ActionExecuteFailure; rangePublicationFailure?: SessionRollbackRangePublicationFailure }>
    /** Only the transcript record is missing; `filesRestored` says whether the files went back too. */
    | Readonly<{ kind: 'partial'; rangePublicationFailure: SessionRollbackRangePublicationFailure; filesRestored: boolean; backupCheckpointRef?: string }>;

/**
 * How one rewind ended. A refusal carries the owner's typed fact, never its prose: the Git checkpoint's status, or the
 * Session runtime's code (`null` when its answer was unreadable). A failure is the Action's typed failure.
 */
export type OtherChangesTranscriptRewind = Readonly<{
    kind: 'otherChangesInTurn';
    skippedPaths: readonly string[];
    rangePublicationFailure?: SessionRollbackRangePublicationFailure;
    confirm: () => Promise<TranscriptRewindOutcome>;
}>;

export type TranscriptRewindOutcome =
    | Readonly<{ kind: 'done'; backupCheckpointRef?: string }>
    | Readonly<{ kind: 'approval' }>
    | Readonly<{ kind: 'refused'; checkpointStatus: CheckpointRollbackFailureStatus }>
    | Readonly<{ kind: 'refused'; code: string | null }>
    | Readonly<{ kind: 'failed'; failure: ActionExecuteFailure }>
    | PartialTranscriptRewind
    | OtherChangesTranscriptRewind;

export type TranscriptRewindNotice = Readonly<{
    id: 'range' | 'files' | 'rewind';
    title: string;
    /** `null` when the code alone says it: an Agent's or the runtime's code shows only under Technical details. */
    reason: string | null;
    code: string | null;
}>;

function checkpointReason(status: CheckpointRollbackFailureStatus): string {
    switch (status) {
        case 'conflict': return t('session.rollback.rewind.checkpointConflict');
        case 'aborted': return t('session.rollback.rewind.checkpointAborted');
        case 'unavailable': return t('session.rollback.rewind.checkpointUnavailable');
    }
}

function presentFilesNotRestored(outcome: PartialTranscriptRewind): TranscriptRewindNotice | null {
    if ('filesRestored' in outcome) return null;
    const title = t('session.rollback.rewind.partialTitle');
    if ('failure' in outcome) {
        return { id: 'files', title, reason: presentActionExecutionFailure(outcome.failure).reason, code: outcome.failure.errorCode };
    }
    // An Agent's own prose is not localized: its code alone goes under Technical details.
    if ('workspaceFailure' in outcome) return { id: 'files', title, reason: null, code: outcome.workspaceFailure.code };
    return { id: 'files', title, reason: checkpointReason(outcome.checkpointStatus), code: outcome.checkpointStatus };
}

/** What a rewind that did not fully settle says, one notice per fact, each with its owner's reason and code. */
export function presentUnsettledTranscriptRewind(
    outcome: Exclude<TranscriptRewindOutcome, { kind: 'done' | 'approval' }>,
): readonly TranscriptRewindNotice[] {
    const title = t('session.rollback.rewind.refusedTitle');
    if (outcome.kind === 'refused') {
        if ('checkpointStatus' in outcome) {
            return [{ id: 'rewind', title, reason: checkpointReason(outcome.checkpointStatus), code: outcome.checkpointStatus }];
        }
        return [{ id: 'rewind', title, reason: outcome.code ? null : t('errors.unknownError'), code: outcome.code }];
    }
    if (outcome.kind === 'failed') {
        return [{
            id: 'rewind',
            title,
            reason: presentActionExecutionFailure(outcome.failure).reason,
            code: outcome.failure.errorCode,
        }];
    }
    const files = outcome.kind === 'partial' ? presentFilesNotRestored(outcome) : null;
    if (!outcome.rangePublicationFailure) return files ? [files] : [];
    // What the person must still put right (the files) leads; the unrecorded rewind only explains the transcript.
    return [...(files ? [files] : []), {
        id: 'range',
        title: t('session.rollback.rewind.notRecordedTitle'),
        reason: t('filesRestored' in outcome && outcome.filesRestored
            ? 'session.rollback.rewind.notRecordedFilesRestored'
            : 'session.rollback.rewind.notRecorded'),
        code: outcome.rangePublicationFailure.code,
    }];
}
