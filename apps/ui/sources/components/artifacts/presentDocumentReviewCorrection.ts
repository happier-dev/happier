import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { REVIEW_APPLY_ACTION_ID_V1, SESSION_INPUT_HANDOFF_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ReviewFindingsApplyResultV1Schema } from '@happier-dev/protocol/reviews/reviewApplyV1';
import type { ReviewRoundBindingV1 } from '@happier-dev/protocol/reviews/reviewRoundAddressV1';
import type { ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionTargetV1';
import { readSessionComposerMessageAdmission } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SessionInputHandoffResultV1Schema, type SessionInputHandoffInputV1 } from '@happier-dev/protocol/sessions/messages/sessionInputHandoffV1';

import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { createSessionSelectionPageReader } from '@/components/sessions/selection/readSessionSelectionPage';
import { presentSessionAddressSelection } from '@/components/sessions/transcript/messageSelection/presentSessionAddressSelection';
import { randomUUID } from '@/platform/randomUUID';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { SESSION_INPUT_PENDING_CODE } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionSendMessage';
import { openSessionAuthoringSeed } from '@/sync/ops/actions/openSessionAuthoringSeed';
import { reviewHandoverRecord } from '@/components/reviews/handover/reviewHandover';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';

import { readArtifactEditionSessionId } from './artifactBrowserModel';
import { artifactViewRoute } from './artifactViewRoute';

/** The one request for a change to a saved edition: who it goes to, and how the person's own words are sent. */
export type DocumentCorrectionRequest = Readonly<{
    /** Who it goes to; another Session once the first turned out to be gone. Absent when the message starts in a new one. */
    session?: Readonly<{ sessionId: string; serverId: string; name: string }>;
    signal: AbortSignal;
    /** One request: the same words are the same request, and a message whose arrival is unknown is asked for again, never sent twice. */
    send: (text: string) => Promise<void>;
    /** A message may have arrived already: its words stay, and Send asks for that one again. */
    held: () => boolean;
}>;

/** Refusals that let the person redirect a correction whose message was never admitted. */
function canChooseAnotherSession(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const { code, details } = error as Readonly<{ code?: unknown; details?: Readonly<{ cause?: unknown }> }>;
    return code === 'session_input_archived' || code === 'session_not_found'
        || (code === 'session_target_unavailable' && details?.cause === 'session_context_unavailable');
}

/** Finds where a correction of the saved edition on screen goes, then lets `present` show and send it. Null when nothing was sent. */
export async function presentDocumentReviewCorrection(input: Readonly<{
    artifact: Pick<DecryptedArtifact, 'id' | 'bodyVersion' | 'header' | 'rawHeader' | 'provenance'>;
    lifetime: ServerAccountScopeLifetime;
    execute: ReturnType<typeof useMountedActionExecution>['execute'];
    signal?: AbortSignal;
    review?: ReviewRoundBindingV1 & { commentIds: string[] };
    present: (request: DocumentCorrectionRequest) => Promise<boolean>;
}>): Promise<Pick<DocumentCorrectionRequest, 'session'> | null> {
    const { artifact, lifetime, execute } = input;
    const { bodyVersion } = artifact;
    if (bodyVersion === undefined || !lifetime.isCurrent() || input.signal?.aborted) return null;
    const { serverId } = lifetime.scope;
    // The exact body reader combines the displayed revision's provenance with the current header.
    const sessionId = readArtifactEditionSessionId(artifact);
    let session: ActionSessionAddressV1 | undefined = sessionId ? { sessionId, serverId } : undefined;
    const retirement = new AbortController();
    const subscription = lifetime.onRetire(() => retirement.abort());
    const cancellation = mergeAbortSignals([retirement.signal, input.signal]);
    const { signal } = cancellation;
    try {
        if (signal.aborted) return null;
        /** The existing chooser. False when the person left it. */
        const choose = async (): Promise<boolean> => {
            const picker = presentSessionAddressSelection(serverId, undefined, {
                excludedSessionId: '', capability: 'submitAgentInput', allowNewSession: true,
                title: t('sessionGettingStarted.title.selectSession'),
            }, undefined, createSessionSelectionPageReader(lifetime.scope, { workspace: 'any' }));
            signal.addEventListener('abort', picker.close, { once: true });
            if (signal.aborted) picker.close();
            const selection = await picker.result.finally(() => signal.removeEventListener('abort', picker.close));
            if (!selection || selection.kind === 'bulk' || signal.aborted) return false;
            session = selection.kind === 'existingSession' ? { sessionId: selection.sessionId, serverId: selection.serverId } : undefined;
            return true;
        };
        if (!session && !await choose()) return null;

        const edition = artifactViewRoute(artifact.id, { serverId, bodyVersion });
        const version = t('artifacts.browser.history.version', { n: bodyVersion });
        const handoffOf = (text: string): SessionInputHandoffInputV1 => ({
            v: 1, idempotencyKey: randomUUID(), input: { text: `${text}\n\n[${version}](${edition})` },
            ...(session ? { sessionChoice: { kind: 'existing', session: { selector: 'sessions', addresses: [session] } }, delivery: 'send' }
                : { sessionChoice: { kind: 'new' }, delivery: 'compose', newSession: { kind: 'new', seed: {} } }),
        });
        let authored: Readonly<{ text: string; handoff: SessionInputHandoffInputV1 }> | undefined;
        let pending: Readonly<{ sessionId: string; localId: string }> | undefined;
        const target = () => {
            if (!session) return undefined;
            const known = storage.getState().sessions[session.sessionId];
            return { ...session, name: known ? getSessionName(known, session.serverId) : t('session.untitled') };
        };
        const deliver = async (text: string) => {
            if (pending) {
                const retry = await execute('session.pending.retry', pending, { confirmed: true, signal });
                requireActionSuccess(retry);
                return;
            }
            if (authored?.text !== text) authored = { text, handoff: handoffOf(text) };
            const { handoff } = authored;
            if (input.review) {
                if (!session) {
                    const opened = await openSessionAuthoringSeed({ seed: { prompt: handoff.input.text },
                        scope: lifetime.scope, accountLifetime: lifetime, isCurrent: lifetime.isCurrent, signal,
                        recordAssociation: reviewHandoverRecord(input.review.reviewId, input.review.roundOrdinal),
                        reviewHandover: { reviewId: input.review.reviewId, roundOrdinal: input.review.roundOrdinal } });
                    if (opened.kind === 'opened') return;
                    const code = 'reason' in opened ? opened.reason : 'errorCode' in opened ? opened.errorCode : opened.kind;
                    throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code });
                }
                if (session.serverId !== serverId) {
                    throw createActionExecuteFailureError({ ok: false, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch' });
                }
                const effect = await execute(REVIEW_APPLY_ACTION_ID_V1, { ...input.review, sessionId: session.sessionId, text: handoff.input.text ?? text }, {
                    confirmed: true, actionRequestId: handoff.idempotencyKey, signal,
                });
                requireActionSuccess(effect);
                const result = ReviewFindingsApplyResultV1Schema.parse(effect.result);
                if (result.status === 'unchanged') return;
                const admission = readSessionComposerMessageAdmission(result);
                if (admission.kind === 'accepted') return;
                if (admission.code === SESSION_INPUT_PENDING_CODE && admission.receipt?.status === 'outcomeUnknown') {
                    pending = { sessionId: session.sessionId, localId: admission.receipt.localId };
                }
                throw createActionExecuteFailureError({
                    ok: false, errorCode: admission.code, error: admission.code, details: admission.receipt,
                });
            }
            const effect = await execute(SESSION_INPUT_HANDOFF_ACTION_ID_V1, handoff, {
                confirmed: true, actionRequestId: handoff.idempotencyKey, signal,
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
        };
        const sendOnce = async (text: string) => {
            signal.throwIfAborted();
            try { await deliver(text); }
            catch (error) {
                // Leaving the chooser keeps the words and the original refusal.
                if (!canChooseAnotherSession(error) || !await choose()) throw error;
                authored = undefined;
                pending = undefined;
                await deliver(text);
            }
        };
        let delivery: Promise<void> | undefined;
        const sent = await input.present({
            get session() { return target(); }, signal, held: () => pending !== undefined,
            send: (text) => delivery ??= sendOnce(text).finally(() => { delivery = undefined; }),
        });
        return sent ? { session: target() } : null;
    } finally {
        cancellation.dispose();
        subscription.dispose();
    }
}
