import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_INPUT_HANDOFF_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionTargetV1';
import { readArtifactReturnedV1, readReturnedBodyVersionV1, readReturnedSessionIdV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { readSessionComposerMessageAdmission } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SessionInputHandoffResultV1Schema, type SessionInputHandoffInputV1 } from '@happier-dev/protocol/sessions/messages/sessionInputHandoffV1';

import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { createSessionSelectionPageReader } from '@/components/sessions/selection/readSessionSelectionPage';
import { presentSessionAddressSelection } from '@/components/sessions/transcript/messageSelection/presentSessionAddressSelection';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { SESSION_INPUT_PENDING_CODE } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionSendMessage';
import { t } from '@/text';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';

import { readArtifactProvenance } from './artifactBrowserModel';
import { artifactViewRoute } from './artifactViewRoute';

/** Opens the existing confirmation for a correction authored against the saved edition on screen. */
export async function presentDocumentReviewCorrection(input: Readonly<{
    artifact: Pick<DecryptedArtifact, 'id' | 'bodyVersion' | 'header' | 'rawHeader' | 'provenance'>;
    lifetime: ServerAccountScopeLifetime;
    execute: ReturnType<typeof useMountedActionExecution>['execute'];
    text: string;
    signal?: AbortSignal;
    confirmation(target: { sessionId?: string }): { title: string; message?: string; confirmText: string };
}>): Promise<boolean> {
    const { artifact, lifetime, execute } = input;
    const { bodyVersion } = artifact;
    if (bodyVersion === undefined || !lifetime.isCurrent() || input.signal?.aborted || !input.text.trim()) return false;
    const { serverId } = lifetime.scope;
    // The exact body reader combines the displayed revision's provenance with the current header.
    const returned = readArtifactReturnedV1(artifact.rawHeader ?? artifact.header ?? {});
    const source = readArtifactProvenance(artifact);
    const sessionId = returned && readReturnedBodyVersionV1(returned) === bodyVersion
        ? readReturnedSessionIdV1(returned)
        : source && 'sessionId' in source ? source.sessionId : undefined;
    let session: ActionSessionAddressV1 | undefined = sessionId ? { sessionId, serverId } : undefined;
    const retirement = new AbortController();
    const subscription = lifetime.onRetire(() => retirement.abort());
    const cancellation = mergeAbortSignals([retirement.signal, input.signal]);
    const { signal } = cancellation;
    try {
        if (signal.aborted) return false;
        if (!session) {
            const picker = presentSessionAddressSelection(serverId, undefined, {
                excludedSessionId: '', capability: 'submitAgentInput', allowNewSession: true,
                title: t('sessionGettingStarted.title.selectSession'),
            }, undefined, createSessionSelectionPageReader(lifetime.scope, { workspace: 'any' }));
            signal.addEventListener('abort', picker.close, { once: true });
            if (signal.aborted) picker.close();
            const selection = await picker.result.finally(() => signal.removeEventListener('abort', picker.close));
            if (!selection || selection.kind === 'bulk' || signal.aborted) return false;
            if (selection.kind === 'existingSession') session = { sessionId: selection.sessionId, serverId: selection.serverId };
        }

        const edition = artifactViewRoute(artifact.id, { serverId, bodyVersion });
        const version = t('artifacts.browser.history.version', { n: bodyVersion });
        const idempotencyKey = randomUUID();
        const handoff: SessionInputHandoffInputV1 = {
            v: 1, idempotencyKey, input: { text: `${input.text}\n\n[${version}](${edition})` },
            ...(session ? { sessionChoice: { kind: 'existing', session: { selector: 'sessions', addresses: [session] } }, delivery: 'send' }
                : { sessionChoice: { kind: 'new' }, delivery: 'compose', newSession: { kind: 'new', seed: {} } }),
        };
        let pending: Readonly<{ sessionId: string; localId: string }> | undefined;
        const { title, message, confirmText } = input.confirmation({ sessionId: session?.sessionId });
        return await Modal.confirm(title, message, {
            confirmText, signal,
            describeFailure: error => resolveActionExecutionErrorMessage(error, t('common.error')),
            beforeConfirm: async () => {
                signal.throwIfAborted();
                if (pending) {
                    const retry = await execute('session.pending.retry', pending, { confirmed: true, signal });
                    requireActionSuccess(retry);
                    return;
                }
                const effect = await execute(SESSION_INPUT_HANDOFF_ACTION_ID_V1, handoff, {
                    confirmed: true, actionRequestId: idempotencyKey, signal,
                });
                requireActionSuccess(effect);
                const result = SessionInputHandoffResultV1Schema.parse(effect.result);
                if (result.kind === 'sendResult') {
                    const admission = readSessionComposerMessageAdmission(result.result);
                    if (admission.kind === 'accepted') return;
                    // The App's outbox owns this send. Retry its saved identity.
                    if (admission.code === SESSION_INPUT_PENDING_CODE && admission.receipt?.status === 'outcomeUnknown') {
                        pending = { sessionId: result.session.sessionId, localId: admission.receipt.localId };
                    }
                    throw createActionExecuteFailureError({
                        ok: false, errorCode: admission.code, error: admission.code, details: admission.receipt,
                    });
                }
                if (result.kind === 'failed') throw createActionExecuteFailureError(result.failure);
                if (result.kind === 'authoringResult') {
                    if (!('reason' in result.result)) return;
                    const { reason } = result.result;
                    throw createActionExecuteFailureError({ ok: false, errorCode: reason, error: reason, details: result.result });
                }
                const code = result.kind === 'unavailable' ? result.reason
                    : result.kind === 'approvalPending' ? result.result.kind : result.kind;
                throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code, details: result });
            },
        });
    } finally {
        cancellation.dispose();
        subscription.dispose();
    }
}
