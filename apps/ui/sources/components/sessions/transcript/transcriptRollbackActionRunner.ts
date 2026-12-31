import { Modal } from '@/modal';
import { resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readStoredSessionMessagesForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { alertActionExecutionFailure } from '@/sync/ops/actions/alertActionExecutionFailure';
import { t } from '@/text';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import {
    SessionRollbackEffectsSchema,
    SessionRollbackRangePublicationFailureSchema,
    type SessionRollbackMode,
    type SessionRollbackTarget,
} from '@happier-dev/protocol/sessions/rollback';
import {
    CHECKPOINT_ROLLBACK_UNATTRIBUTED_CHANGES,
    CheckpointCodeRollbackResultSchema,
    type CheckpointCodeRollbackActionRequest,
} from '@happier-dev/protocol/sessions/control/rollback/checkpointCodeRollback';
import { storage } from '@/sync/domains/state/storage';
import { hydrateComposerDraftReferencesFromMessage } from '@/components/sessions/composer/composerScopeAdapters';
import { joinSubmittedComposerDocument } from '@/components/sessions/composer/composerDocumentOwner';
import { createExistingSessionComposerDocumentOwner } from '@/components/sessions/composer/existingSessionComposerDocumentOwner';
import {
    resolveRewindScopePlan,
    rewindSelectionRestoresConversation,
    type RewindScopeSelection,
} from '@/sync/domains/sessionRollback/rewindScopeChoices';
import { showTranscriptRewindSheet } from './TranscriptRewindSheet';
import {
    presentUnsettledTranscriptRewind,
    type PartialTranscriptRewind,
    type TranscriptRewindOutcome,
} from './transcriptRewindOutcome';

type TranscriptRollbackExecutor = Pick<ReturnType<typeof createDefaultActionExecutor>, 'execute'>;

export type CheckpointCodeRollbackEvidence = Readonly<{
    conversationRollbackSupported: boolean;
    turnId: string;
    cwd: string;
    expectedStartRef: string;
    expectedFinalRef: string;
}>;

type TranscriptRewindRequest = Readonly<{
    checkpointCodeRollback?: CheckpointCodeRollbackEvidence;
    executor: TranscriptRollbackExecutor;
    restoredDraftText?: string | null;
    sessionId: string;
    /** The Session's own Home, when the caller holds its address. */
    serverId: string | null | undefined;
    target?: SessionRollbackTarget;
}>;

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : null;
}

function isApprovalRequestCreated(value: unknown): boolean {
    return asRecord(value)?.kind === 'approval_request_created';
}

function toCodeOnlyCheckpointRollbackMode(mode: string): 'code_only_with_stash' | 'code_only_without_stash' | null {
    if (mode === 'code_only_with_stash' || mode === 'conversation_and_code_with_stash') return 'code_only_with_stash';
    if (mode === 'code_only_without_stash' || mode === 'conversation_and_code_without_stash') return 'code_only_without_stash';
    return null;
}

function prepareRestoredDraft(request: TranscriptRewindRequest, scope: ServerAccountScope) {
    const text = request.restoredDraftText;
    if (!text?.trim()) return null;
    const target = request.target;
    const source = target?.type === 'before_user_message'
        ? readStoredSessionMessagesForAddress(storage.getState(), { serverId: scope.serverId, sessionId: request.sessionId })
            .find(message => message.kind === 'user-text' && message.seq === target.userMessageSeq)
        : null;
    const restored = hydrateComposerDraftReferencesFromMessage({ text,
        meta: source?.kind === 'user-text' ? source.meta : undefined });
    return restored.text.trim().length === 0 ? null : restored;
}

async function rewindThroughSession(
    request: TranscriptRewindRequest,
    mode: SessionRollbackMode | undefined,
    expectedAccountId?: string,
): Promise<TranscriptRewindOutcome> {
    const result = await request.executor.execute('session.rollback', {
        sessionId: request.sessionId,
        target: request.target ?? { type: 'latest_turn' },
        ...(mode ? { mode } : {}),
    }, {
        defaultSessionId: request.sessionId,
        ...(request.serverId ? { serverId: request.serverId } : {}),
        ...(expectedAccountId ? { expectedAccountId } : {}),
        surface: 'ui',
    });
    if (result.ok !== true) return { kind: 'failed', failure: result };
    if (isApprovalRequestCreated(result.result)) return { kind: 'approval' };
    const inner = asRecord(result.result);
    if (!inner || typeof inner.ok !== 'boolean') return { kind: 'refused', code: null };
    if (inner.ok !== true) {
        return { kind: 'refused', code: typeof inner.errorCode === 'string' && inner.errorCode ? inner.errorCode : null };
    }
    const parsedEffects = SessionRollbackEffectsSchema.safeParse(inner.effects);
    const effects = parsedEffects.success ? parsedEffects.data : undefined;
    const workspaceFailure = effects?.failedScopes?.find(scope => scope.scope === 'workspace');
    // The rewind ran, but its range never reached the transcript: said beside what happened to the files.
    const rangeFailure = SessionRollbackRangePublicationFailureSchema.safeParse(inner.rangePublicationFailure);
    if (workspaceFailure) {
        return { kind: 'partial', workspaceFailure, ...(rangeFailure.success ? { rangePublicationFailure: rangeFailure.data } : {}) };
    }
    if (rangeFailure.success) {
        return { kind: 'partial', rangePublicationFailure: rangeFailure.data, filesRestored: effects?.restoredScopes.includes('workspace') ?? false };
    }
    return { kind: 'done' };
}

async function rewindThroughCheckpoint(
    request: TranscriptRewindRequest,
    checkpoint: CheckpointCodeRollbackActionRequest,
    conversationOutcome: PartialTranscriptRewind | Readonly<{ kind: 'done' }> | null,
    expectedAccountId?: string,
): Promise<TranscriptRewindOutcome> {
    const result = await request.executor.execute('session.checkpoint_code_rollback', checkpoint, {
        defaultSessionId: request.sessionId,
        ...(request.serverId ? { serverId: request.serverId } : {}),
        ...(expectedAccountId ? { expectedAccountId } : {}),
        surface: 'ui',
    });
    const range = conversationOutcome?.kind === 'partial' && conversationOutcome.rangePublicationFailure
        ? { rangePublicationFailure: conversationOutcome.rangePublicationFailure }
        : null;
    if (!result.ok) {
        return conversationOutcome ? { kind: 'partial', failure: result, ...range } : { kind: 'failed', failure: result };
    }
    if (isApprovalRequestCreated(result.result)) return { kind: 'approval' };

    const parsed = CheckpointCodeRollbackResultSchema.safeParse(result.result);
    const checkpointResult = parsed.success ? parsed.data : null;
    if (!checkpointResult) {
        return conversationOutcome ? { kind: 'partial', checkpointStatus: 'unavailable', ...range } : { kind: 'refused', code: null };
    }
    const { status, skippedPaths, diagnostics } = checkpointResult;
    if (status === 'conflict' && diagnostics.includes(CHECKPOINT_ROLLBACK_UNATTRIBUTED_CHANGES)) {
        return {
            kind: 'otherChangesInTurn',
            skippedPaths,
            ...range,
            confirm: () => rewindThroughCheckpoint(request, { ...checkpoint, includeUnattributedChanges: true }, conversationOutcome, expectedAccountId),
        };
    }
    if (status !== 'applied' && status !== 'conversation_only') {
        return conversationOutcome
            ? { kind: 'partial', checkpointStatus: status, ...range }
            : { kind: 'refused', checkpointStatus: status };
    }

    const backup = checkpointResult.backupCheckpointRef ? { backupCheckpointRef: checkpointResult.backupCheckpointRef } : {};
    if (range) return { kind: 'partial', ...range, filesRestored: status === 'applied', ...backup };
    if (conversationOutcome?.kind === 'partial') return conversationOutcome;
    return { kind: 'done', ...backup };
}

/**
 * Runs one rewind in the chosen scope: the Agent's own rewind in a published mode, or the conversation rewind
 * followed by Happier's Git checkpoint. A rewound conversation hands the selected prompt back to the composer,
 * before what is written there.
 */
export async function runTranscriptRewind(
    request: TranscriptRewindRequest & Readonly<{ selection?: RewindScopeSelection }>,
): Promise<TranscriptRewindOutcome> {
    const selection = request.selection;
    const rewindsConversation = rewindSelectionRestoresConversation(selection);
    const resolution = rewindsConversation && request.serverId && request.restoredDraftText?.trim()
        ? await resolveServerCredentialAccountScope(request.serverId) : null;
    const draftScope = resolution?.kind === 'bound' ? resolution.scope : null;
    const restoredDraft = draftScope ? prepareRestoredDraft(request, draftScope) : null;
    let outcome: TranscriptRewindOutcome = { kind: 'done' };
    if (selection?.kind === 'native' || rewindsConversation) {
        outcome = await rewindThroughSession(request, selection?.kind === 'native' ? selection.mode : undefined, draftScope?.accountId);
        if (outcome.kind !== 'done' && outcome.kind !== 'partial') return outcome;
    }
    const checkpoint = request.checkpointCodeRollback;
    const codeMode = selection?.kind === 'checkpoint' ? toCodeOnlyCheckpointRollbackMode(selection.mode) : null;
    if (selection?.kind === 'checkpoint' && checkpoint && codeMode) {
        outcome = await rewindThroughCheckpoint(request, {
            v: 1,
            sessionId: request.sessionId,
            turnId: checkpoint.turnId,
            cwd: checkpoint.cwd,
            codeMode,
            backupMode: selection.backupMode,
            expectedStartRef: checkpoint.expectedStartRef,
            expectedFinalRef: checkpoint.expectedFinalRef,
            codeOnlyTranscriptDivergenceConfirmed: true,
        }, rewindsConversation ? outcome : null, draftScope?.accountId);
    }
    if (draftScope && restoredDraft) {
        const owner = createExistingSessionComposerDocumentOwner({
            scope: draftScope, ref: { kind: 'session', sessionId: request.sessionId } });
        // Read now: the person may have kept writing while the rewind ran.
        const { document } = owner.read();
        const joined = joinSubmittedComposerDocument(restoredDraft, { text: document.text,
            mentions: document.structuredInputMentions, attachments: document.composerAttachments });
        owner.replaceDocument({ text: joined.text, structuredInputMentions: joined.mentions, composerAttachments: joined.attachments });
    }
    return outcome;
}

/** The outcome of a rewind that ran without the sheet, said the way the sheet would say it. */
function presentDirectRewindOutcome(outcome: TranscriptRewindOutcome): void {
    if (outcome.kind === 'failed') alertActionExecutionFailure(outcome.failure);
    else if (outcome.kind === 'refused' || outcome.kind === 'partial') {
        // Only a conversation rewind runs without the sheet, so it has one notice.
        const [notice] = presentUnsettledTranscriptRewind(outcome);
        if (notice?.code) alertActionFailure(notice);
        else if (notice) Modal.alert(notice.title, notice.reason ?? undefined);
    }
}

/**
 * The transcript rewind entry. What it offers comes from the Session's published rewind scopes (and exact Git
 * checkpoint evidence): a single conversation scope runs at once; anything touching files opens the shared rewind
 * sheet, which runs the choice and keeps its outcome in view.
 */
export async function executeTranscriptRollbackAction(params: TranscriptRewindRequest & Readonly<{
    rollbackModes?: readonly SessionRollbackMode[];
}>): Promise<void> {
    const plan = resolveRewindScopePlan({ rollbackModes: params.rollbackModes, checkpoint: params.checkpointCodeRollback });
    if (plan.kind === 'direct') {
        presentDirectRewindOutcome(await runTranscriptRewind({
            ...params,
            ...(plan.mode ? { selection: { kind: 'native', mode: plan.mode } } : {}),
        }));
        return;
    }
    await showTranscriptRewindSheet({
        choices: plan.choices,
        targetKind: params.target?.type ?? 'latest_turn',
        run: (selection) => runTranscriptRewind({ ...params, selection }),
    });
}
