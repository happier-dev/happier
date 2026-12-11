import { Modal } from '@/modal';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { writeExistingSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { alertActionExecutionFailure, presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import type { SessionRollbackMode, SessionRollbackTarget } from '@happier-dev/protocol/sessions/rollback';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { storage } from '@/sync/domains/state/storage';
import { hydrateComposerDraftReferencesFromMessage } from '@/components/sessions/composer/composerScopeAdapters';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import {
    resolveRewindScopePlan,
    rewindSelectionRestoresConversation,
    type RewindScopeSelection,
} from '@/sync/domains/sessionRollback/rewindScopeChoices';
import { showTranscriptRewindSheet } from './TranscriptRewindSheet';

type TranscriptRollbackExecutor = Pick<ReturnType<typeof createDefaultActionExecutor>, 'execute'>;

export type CheckpointCodeRollbackEvidence = Readonly<{
    conversationRollbackSupported: boolean;
    turnId: string;
    cwd: string;
    expectedStartRef: string;
    expectedFinalRef: string;
}>;

/** How one rewind ended. A refusal carries the owner's message unchanged; a failure is the Action's typed failure. */
export type TranscriptRewindOutcome =
    | Readonly<{ kind: 'done' }>
    | Readonly<{ kind: 'approval' }>
    | Readonly<{ kind: 'refused'; message: string }>
    | Readonly<{ kind: 'failed'; failure: ActionExecuteFailure }>
    /** The conversation went back; the files did not, for the owner's reason. */
    | Readonly<{ kind: 'partial'; message: string | null }>
    | Readonly<{ kind: 'partial'; failure: ActionExecuteFailure }>;

type TranscriptRewindRequest = Readonly<{
    checkpointCodeRollback?: CheckpointCodeRollbackEvidence;
    executor: TranscriptRollbackExecutor;
    restoredDraftText?: string | null;
    sessionId: string;
    target?: SessionRollbackTarget;
}>;

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : null;
}

function isApprovalRequestCreated(value: unknown): boolean {
    return asRecord(value)?.kind === 'approval_request_created';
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
            surface: 'ui',
        });
        const failure = result.ok !== true ? null : readCheckpointRollbackFailure(result.result);
        const codeOutcome: TranscriptRewindOutcome = result.ok !== true ? { kind: 'failed', failure: result }
            : failure ? (rewindsConversation ? { kind: 'partial', message: failure } : { kind: 'refused', message: failure })
                : { kind: 'done' };
        if (!rewindsConversation) return codeOutcome;
        // The conversation already went back: a code failure leaves it there and says the files did not follow.
        if (codeOutcome.kind === 'failed') outcome = { kind: 'partial', failure: codeOutcome.failure };
        else if (codeOutcome.kind === 'partial') outcome = codeOutcome;
    }
    if (rewindsConversation) restoreDraft(request);
    return outcome;
}

/** The outcome of a rewind that ran without the sheet, said the way the sheet would say it. */
function presentDirectRewindOutcome(outcome: TranscriptRewindOutcome): void {
    if (outcome.kind === 'failed') alertActionExecutionFailure(outcome.failure);
    else if (outcome.kind === 'refused') Modal.alert(t('common.error'), outcome.message);
    else if (outcome.kind === 'partial') {
        Modal.alert(t('session.rollback.rewind.partialTitle'), 'failure' in outcome
            ? presentActionExecutionFailure(outcome.failure).reason
            : outcome.message ?? t('session.rollback.rewind.partialFallback'));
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
