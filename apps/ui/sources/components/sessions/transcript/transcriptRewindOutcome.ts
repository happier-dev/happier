import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { CheckpointFailedScopeV1 } from '@happier-dev/protocol/sessions/control/checkpoints/v1';
import type { SessionRollbackRangePublicationFailure } from '@happier-dev/protocol/sessions/rollback';

import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

/** The conversation went back, but something beside it did not settle. */
export type PartialTranscriptRewind =
    /** The native workspace did not go back, for the provider's reason. */
    | Readonly<{ kind: 'partial'; workspaceFailure: CheckpointFailedScopeV1; rangePublicationFailure?: SessionRollbackRangePublicationFailure }>
    | Readonly<{ kind: 'partial'; message: string; rangePublicationFailure?: SessionRollbackRangePublicationFailure }>
    | Readonly<{ kind: 'partial'; failure: ActionExecuteFailure; rangePublicationFailure?: SessionRollbackRangePublicationFailure }>
    /** Only the transcript record is missing; `filesRestored` says whether the files went back too. */
    | Readonly<{ kind: 'partial'; rangePublicationFailure: SessionRollbackRangePublicationFailure; filesRestored: boolean }>;

/** How one rewind ended. A refusal carries the owner's message unchanged; a failure is the Action's typed failure. */
export type TranscriptRewindOutcome =
    | Readonly<{ kind: 'done' }>
    | Readonly<{ kind: 'approval' }>
    | Readonly<{ kind: 'refused'; message: string }>
    | Readonly<{ kind: 'failed'; failure: ActionExecuteFailure }>
    | PartialTranscriptRewind;

export type TranscriptRewindNotice = Readonly<{
    id: 'range' | 'files' | 'rewind';
    title: string;
    reason: string;
    code: string | null;
}>;

function presentFilesNotRestored(outcome: PartialTranscriptRewind): TranscriptRewindNotice | null {
    if ('filesRestored' in outcome) return null;
    const workspaceFailure = 'workspaceFailure' in outcome ? outcome.workspaceFailure : null;
    const message = 'message' in outcome ? outcome.message : workspaceFailure?.message;
    return {
        id: 'files',
        title: t('session.rollback.rewind.partialTitle'),
        reason: 'failure' in outcome
            ? presentActionExecutionFailure(outcome.failure).reason
            : message ?? t('session.rollback.rewind.partialFallback'),
        code: 'failure' in outcome ? outcome.failure.errorCode : workspaceFailure?.code ?? null,
    };
}

/** What a rewind that did not fully settle says, one notice per fact, each with its owner's reason and code. */
export function presentUnsettledTranscriptRewind(
    outcome: Extract<TranscriptRewindOutcome, { kind: 'refused' | 'failed' | 'partial' }>,
): readonly TranscriptRewindNotice[] {
    const title = t('session.rollback.rewind.refusedTitle');
    if (outcome.kind === 'refused') return [{ id: 'rewind', title, reason: outcome.message, code: null }];
    if (outcome.kind === 'failed') {
        return [{
            id: 'rewind',
            title,
            reason: presentActionExecutionFailure(outcome.failure).reason,
            code: outcome.failure.errorCode,
        }];
    }
    const files = presentFilesNotRestored(outcome);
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
