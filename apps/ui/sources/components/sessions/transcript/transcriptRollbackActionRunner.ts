import { Modal } from '@/modal';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { writeExistingSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { alertActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import {
    SessionRollbackRangePublicationFailureSchema,
    type SessionRollbackMode,
    type SessionRollbackTarget,
} from '@happier-dev/protocol/sessions/rollback';
import { storage } from '@/sync/domains/state/storage';
import { hydrateComposerDraftReferencesFromMessage } from '@/components/sessions/composer/composerScopeAdapters';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import {
    resolveRewindScopePlan,
    rewindSelectionRestoresConversation,
    type RewindScopeSelection,
} from '@/sync/domains/sessionRollback/rewindScopeChoices';
import { showTranscriptRewindSheet } from './TranscriptRewindSheet';
import { presentUnsettledTranscriptRewind, type TranscriptRewindOutcome } from './transcriptRewindOutcome';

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
    /** The Session's own Home. The executor runs a call without one on the active Home. */
    serverId: string | null | undefined;
    target?: SessionRollbackTarget;
}>;

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : null;
}

function isApprovalRequestCreated(value: unknown): boolean {
    return asRecord(value)?.kind === 'approval_request_created';
}

function restoredWorkspace(result: Readonly<Record<string, unknown>>): boolean {
    const restoredScopes = asRecord(result.effects)?.restoredScopes;
    return Array.isArray(restoredScopes) && restoredScopes.includes('workspace');
}

/** The owner's message for a workspace scope it could not restore, when it reported one. */
function readFailedWorkspaceMessage(result: Readonly<Record<string, unknown>>): string | null | undefined {
    const failedScopes = asRecord(result.effects)?.failedScopes;
    if (!Array.isArray(failedScopes)) return undefined;
    const workspace = failedScopes.map(asRecord).find((scope) => scope?.scope === 'workspace');
    if (!workspace) return undefined;
    return typeof workspace.message === 'string' && workspace.message.trim().length > 0 ? workspace.message : null;
}

function readCheckpointRollbackFailure(value: unknown): string | null {
    const record = asRecord(value);
    const status = record?.status;
    if (status !== 'conflict' && status !== 'aborted' && status !== 'unavailable') return null;
    const diagnostics = record?.diagnostics;
    const message = Array.isArray(diagnostics)
        ? diagnostics.find((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
        : undefined;
    return message ?? t('errors.unknownError');
}

function toCodeOnlyCheckpointRollbackMode(mode: string): 'code_only_with_stash' | 'code_only_without_stash' | null {
    if (mode === 'code_only_with_stash' || mode === 'conversation_and_code_with_stash') return 'code_only_with_stash';
    if (mode === 'code_only_without_stash' || mode === 'conversation_and_code_without_stash') return 'code_only_without_stash';
    return null;
}

function restoreDraft(request: TranscriptRewindRequest): void {
    const target = request.target;
    const source = target?.type === 'before_user_message'
        ? Object.values(storage.getState().sessionMessages[request.sessionId]?.messagesById ?? {})
            .find(message => message.kind === 'user-text' && message.seq === target.userMessageSeq)
        : null;
    const restored = typeof request.restoredDraftText === 'string'
        ? hydrateComposerDraftReferencesFromMessage({ text: request.restoredDraftText,
            meta: source?.kind === 'user-text' ? source.meta : undefined }) : null;
    if (!restored || restored.text.trim().length === 0) return;
    const scope = getActiveServerAccountScope();
    if (!scope) return;
    writeExistingSessionDraft({
        scope,
        sessionId: request.sessionId,
        patch: { text: restored.text,
            mentions: restored.mentions.map(mention => StrictJsonValueSchema.parse(mention)),
            attachments: restored.attachments },
        materializationIntent: 'seeded',
    });
}

async function rewindThroughSession(
    request: TranscriptRewindRequest,
    mode: SessionRollbackMode | undefined,
): Promise<TranscriptRewindOutcome> {
    const result = await request.executor.execute('session.rollback', {
        sessionId: request.sessionId,
        target: request.target ?? { type: 'latest_turn' },
        ...(mode ? { mode } : {}),
    }, {
        defaultSessionId: request.sessionId,
        ...(request.serverId ? { serverId: request.serverId } : {}),
        surface: 'ui',
    });
    if (result.ok !== true) return { kind: 'failed', failure: result };
    if (isApprovalRequestCreated(result.result)) return { kind: 'approval' };
    const inner = asRecord(result.result);
    if (!inner || typeof inner.ok !== 'boolean') return { kind: 'refused', message: t('errors.unknownError') };
    if (inner.ok !== true) {
        return { kind: 'refused', message: typeof inner.errorMessage === 'string' ? inner.errorMessage : t('errors.unknownError') };
    }
    const workspaceFailure = readFailedWorkspaceMessage(inner);
    // The rewind ran, but its range never reached the transcript: said beside what happened to the files.
    const rangeFailure = SessionRollbackRangePublicationFailureSchema.safeParse(inner.rangePublicationFailure);
    if (rangeFailure.success) {
        const rangePublicationFailure = rangeFailure.data;
        return workspaceFailure === undefined
            ? { kind: 'partial', rangePublicationFailure, filesRestored: restoredWorkspace(inner) }
            : { kind: 'partial', message: workspaceFailure, rangePublicationFailure };
    }
    return workspaceFailure === undefined ? { kind: 'done' } : { kind: 'partial', message: workspaceFailure };
}

/**
 * Runs one rewind in the chosen scope: the Agent's own rewind in a published mode, or the conversation rewind
 * followed by Happier's Git checkpoint. A rewound conversation hands the selected prompt back to the composer.
 */
export async function runTranscriptRewind(
    request: TranscriptRewindRequest & Readonly<{ selection?: RewindScopeSelection }>,
): Promise<TranscriptRewindOutcome> {
    const selection = request.selection;
    const rewindsConversation = rewindSelectionRestoresConversation(selection);
    let outcome: TranscriptRewindOutcome = { kind: 'done' };
    if (selection?.kind === 'native' || rewindsConversation) {
        outcome = await rewindThroughSession(request, selection?.kind === 'native' ? selection.mode : undefined);
        if (outcome.kind !== 'done' && outcome.kind !== 'partial') return outcome;
    }
    const checkpoint = request.checkpointCodeRollback;
    const codeMode = selection?.kind === 'checkpoint' ? toCodeOnlyCheckpointRollbackMode(selection.mode) : null;
    if (selection?.kind === 'checkpoint' && checkpoint && codeMode) {
        const result = await request.executor.execute('session.checkpoint_code_rollback', {
            v: 1,
            sessionId: request.sessionId,
            turnId: checkpoint.turnId,
            cwd: checkpoint.cwd,
            codeMode,
            backupMode: selection.backupMode,
            expectedStartRef: checkpoint.expectedStartRef,
            expectedFinalRef: checkpoint.expectedFinalRef,
            codeOnlyTranscriptDivergenceConfirmed: true,
        } as const, {
            defaultSessionId: request.sessionId,
            ...(request.serverId ? { serverId: request.serverId } : {}),
            surface: 'ui',
        });
        const failure = result.ok !== true ? null : readCheckpointRollbackFailure(result.result);
        const codeOutcome: TranscriptRewindOutcome = result.ok !== true ? { kind: 'failed', failure: result }
            : failure ? (rewindsConversation ? { kind: 'partial', message: failure } : { kind: 'refused', message: failure })
                : { kind: 'done' };
        if (!rewindsConversation) return codeOutcome;
        // The conversation already went back: a code failure leaves it there and says the files did not follow.
        const range = outcome.kind === 'partial' && outcome.rangePublicationFailure
            ? { rangePublicationFailure: outcome.rangePublicationFailure }
            : null;
        if (codeOutcome.kind === 'failed') outcome = { kind: 'partial', failure: codeOutcome.failure, ...range };
        else if (codeOutcome.kind === 'partial') outcome = { ...codeOutcome, ...range };
        else if (range) outcome = { kind: 'partial', ...range, filesRestored: true };
    }
    if (rewindsConversation) restoreDraft(request);
    return outcome;
}

/** The outcome of a rewind that ran without the sheet, said the way the sheet would say it. */
function presentDirectRewindOutcome(outcome: TranscriptRewindOutcome): void {
    if (outcome.kind === 'failed') alertActionExecutionFailure(outcome.failure);
    else if (outcome.kind === 'refused') Modal.alert(t('common.error'), outcome.message);
    else if (outcome.kind === 'partial') {
        // Only a conversation rewind runs without the sheet, so it has one notice.
        const [notice] = presentUnsettledTranscriptRewind(outcome);
        if (notice?.code) alertActionFailure(notice);
        else if (notice) Modal.alert(notice.title, notice.reason);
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
