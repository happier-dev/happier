import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import type { ComposerCapabilitiesV1} from '@happier-dev/protocol/plugins/ui/composer';
import type { ComposerRefV1 } from '@happier-dev/protocol/plugins/ui/composerRef';
import type { PendingMessageWithdrawOutcomeV1 } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import type { SessionPendingWithdrawInputV1 } from '@happier-dev/protocol/sessions/control/pendingWithdrawV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { createDefaultActionExecutor, UiActionExecutorContext } from '@/sync/ops/actions/defaultActionExecutor';
import type { ActionApprovalContinuation } from '@/components/approvals/actionApprovalContinuation';
import { awaitActionApprovalResult, createActionApprovalContinuation } from '@/components/approvals/actionApprovalContinuation';
import { type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionPendingWithdrawResultV1Schema } from '@happier-dev/protocol/sessions/control/pendingWithdrawV1';

import {
    createEphemeralComposerDocumentOwner,
    type ComposerDraftDocument,
    type MutableComposerDocumentOwner,
    type ComposerDocumentOwner,
} from './composerDocumentOwner';
import { planComposerAttachmentAppend } from './composerAttachmentAppend';
import { composerAttachmentDraftToView, composerReferencesFromStructuredMentions } from './composerScopeAdapters';

const CAPABILITIES: ComposerCapabilitiesV1 = Object.freeze({
    text: true,
    references: true,
    attachments: true,
    submit: true,
});

export function createPendingMessageComposerDocumentOwner(input: Readonly<{
    ref: Extract<ComposerRefV1, { kind: 'pendingMessage' }>;
    initialDocument: ComposerDraftDocument;
    isCurrent: () => boolean;
}>): MutableComposerDocumentOwner {
    return createEphemeralComposerDocumentOwner({
        ref: input.ref,
        capabilities: CAPABILITIES,
        initialDocument: input.initialDocument,
        isCurrent: input.isCurrent,
    });
}

export type PendingMessageWithdrawRecoveryResult = Readonly<{
    outcome: PendingMessageWithdrawOutcomeV1;
    status: 'restored' | 'restorable' | 'not_removed' | 'context_retired' | 'composer_changed';
    failure?: ActionExecuteFailure;
}>;

/** Puts a message's text below whatever draft the composer holds by then. */
export function appendMessageToComposer(composer: ComposerDocumentOwner, document: ComposerDraftDocument) {
    const { document: draft, revision } = composer.read();
    const { text, references } = planComposerAttachmentAppend({
        snapshot: { text: draft.text, references: composerReferencesFromStructuredMentions({
            text: draft.text, mentions: draft.structuredInputMentions }) },
        items: document.text ? [{ text: document.text }] : [],
    });
    const offset = text.length - document.text.length;
    return composer.apply(revision, {
        text,
        references: [...references, ...composerReferencesFromStructuredMentions({
            text: document.text,
            mentions: document.structuredInputMentions,
        }).map((reference) => ({ ...reference, start: reference.start + offset, end: reference.end + offset }))],
        attachments: [...draft.composerAttachments, ...document.composerAttachments].map((attachment) => composerAttachmentDraftToView(attachment, { entriesById: null })),
    });
}

/**
 * Withdrawal settles pending custody first, then the text goes back to the composer: at once, or when the person
 * presses the Undo that `offerRestore` shows.
 */
export async function withdrawPendingMessageToComposer(input: Readonly<{
    composer: ComposerDocumentOwner;
    document: ComposerDraftDocument;
    isCurrent: () => boolean;
    withdraw: () => Promise<PendingMessageWithdrawOutcomeV1>;
    offerRestore?: (restore: () => boolean) => void;
}>): Promise<PendingMessageWithdrawRecoveryResult> {
    if (!input.isCurrent()) return { outcome: 'delivery_unknown', status: 'context_retired' };
    const outcome = await input.withdraw();
    if (outcome !== 'removed') return { outcome, status: 'not_removed' };
    if (!input.isCurrent()) return { outcome, status: 'context_retired' };
    if (input.offerRestore) {
        input.offerRestore(() => appendMessageToComposer(input.composer, input.document).status === 'applied');
        return { outcome, status: 'restorable' };
    }
    const result = appendMessageToComposer(input.composer, input.document);
    return {
        outcome,
        status: result.status === 'applied' ? 'restored'
            : result.status === 'composerUnavailable' ? 'context_retired' : 'composer_changed',
    };
}

export type PendingMessageApprovalWithdrawalInput = Omit<Parameters<typeof withdrawPendingMessageToComposer>[0], 'withdraw'> & Readonly<{
    actionExecutor: Pick<ReturnType<typeof createDefaultActionExecutor>, 'execute'>;
    withdrawInput: SessionPendingWithdrawInputV1;
    context: UiActionExecutorContext;
    scope: ServerAccountScope;
    registerApproval: (continuation: ActionApprovalContinuation) => void;
    signal?: AbortSignal;
}>;

export async function withdrawPendingMessageToComposerWithActionApproval(
    input: PendingMessageApprovalWithdrawalInput,
): Promise<PendingMessageWithdrawRecoveryResult> {
    let failure: ActionExecuteFailure | undefined;
    const recovery = await withdrawPendingMessageToComposer({ ...input, withdraw: async () => {
        type Withdrawal = Readonly<{ outcome: PendingMessageWithdrawOutcomeV1; failure?: ActionExecuteFailure }>;
        const unknown = (): Withdrawal => ({ outcome: 'delivery_unknown' });
        const result = await awaitActionApprovalResult<unknown, Withdrawal>({
            signal: input.signal,
            succeeded: (value: unknown) => {
                const parsed = SessionPendingWithdrawResultV1Schema.safeParse(value);
                return parsed.success ? parsed.data : unknown();
            },
            failed: (code, refusal) => ({ ...unknown(), failure: refusal ?? { ok: false, errorCode: code, error: code } }),
            aborted: unknown,
            execute: async (callbacks) => {
                if (!input.isCurrent() || input.signal?.aborted) return unknown();
                // Run-now present-user entry: only `execute` offers the in-place default confirmation.
                const executed = await input.actionExecutor.execute('session.pending.withdraw', input.withdrawInput, {
                    ...input.context,
                    ...(input.signal ? { signal: input.signal } : {}),
                });
                if (!executed.ok) return { ...unknown(), failure: executed };
                const deferred = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(executed.result);
                if (deferred.success) {
                    if (deferred.data.actionId !== 'session.pending.withdraw' || !input.isCurrent()) return unknown();
                    input.registerApproval(createActionApprovalContinuation<unknown, 'session.pending.withdraw'>({
                        artifactId: deferred.data.artifactId,
                        actionId: 'session.pending.withdraw',
                        scope: input.scope,
                        expectedInput: input.withdrawInput,
                        ...(input.context.actionRequestId ? { expectedRequestId: input.context.actionRequestId } : {}),
                        ...(input.signal ? { signal: input.signal } : {}),
                        onSucceeded: callbacks.onApprovalSucceeded,
                        onFailed: callbacks.onApprovalFailed,
                    }));
                    return { approvalPending: true };
                }
                const parsed = SessionPendingWithdrawResultV1Schema.safeParse(executed.result);
                return parsed.success ? parsed.data : unknown();
            },
        });
        failure = result.failure;
        return result.outcome;
    } });
    return failure ? { ...recovery, failure } : recovery;
}
