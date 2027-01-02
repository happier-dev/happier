import {
    SessionPendingMessageComposerAdmissionAcceptedRequestV1Schema,
    SessionPendingMessageComposerAdmissionAbandonedRequestV1Schema,
    SessionPendingMessageComposerAdmissionPrepareRequestV1Schema,
    SessionPendingMessageComposerAdmissionPrepareResponseV1Schema,
    type SessionPendingMessageComposerAdmissionAcceptedRequestV1,
    type SessionPendingMessageComposerAdmissionAbandonedRequestV1,
    type SessionPendingMessageComposerAdmissionPrepareRequestV1,
    type SessionPendingMessageComposerAdmissionPrepareResponseV1,
} from '@happier-dev/protocol/sessions/userMessageRpc';
import type { ComposerAttachmentDraftV1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { hasRawComposerAttachmentSelectionV1, hasRawSessionAttachmentSelectionV1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';

import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import {
    sessionRpcWithServerAccountScope,
    sessionRpcWithServerScope,
} from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc';
import { runWithHomeCredentialRequestSignal } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';

/** The App prepares sender-owned references and leaves the other values for scoped Session dispatch. */
export type PrepareComposerAttachmentsForDispatch = (
    attachments: readonly ComposerAttachmentDraftV1[],
) => Promise<readonly ComposerAttachmentDraftV1[]>;

/** Composer attachments and issued Session uploads normally go through the running Session's admission. */
export function requiresPendingMessageComposerAdmission(meta: unknown): boolean {
    return hasRawComposerAttachmentSelectionV1(meta) || hasRawSessionAttachmentSelectionV1(meta);
}

/**
 * The Pending identity a payload has already been exposed under. A Composer
 * attachment's `prepareForSend` receives the Message local id, and the durable
 * row later carries it into the post-acceptance lifecycle, so once an identity
 * is exposed the payload stored beneath it must never change.
 */
export type PendingMessageComposerExposedSuccessor = Readonly<{
    localId: string;
    /** Canonical admitted-payload fingerprint exposed under that identity. */
    fingerprint: JsonValue;
}>;

export type PendingMessageComposerRotationDecision = Readonly<{
    /** Absent means the incumbent row keeps its identity. */
    replacementLocalId?: string;
    exposed: PendingMessageComposerExposedSuccessor | null;
}>;

/**
 * Decides whether a Pending edit must rotate to a successor identity.
 *
 * Rotation is not "an attachment needed preparing": it is "the plugin-visible
 * identity would otherwise gain a second payload". A changed prepared
 * attachment exposes a fresh identity, and once that successor exists every
 * later differing payload — including a text-only one — has to rotate again.
 * An exact resubmission keeps its successor so a lost response rejoins the
 * existing server-side atomic rotation rather than allocating a second row.
 */
export function decidePendingMessageComposerRotation(input: Readonly<{
    pendingId: string;
    fingerprint: JsonValue;
    requiresPreparation: boolean;
    exposed: PendingMessageComposerExposedSuccessor | null;
    allocateLocalId: () => string;
}>): PendingMessageComposerRotationDecision {
    const exposed = input.exposed;
    if (exposed) {
        if (sameStrictJsonValue(exposed.fingerprint, input.fingerprint)) {
            // Exact retry of an already exposed payload. Rejoining the same
            // successor is what lets a lost response replay the server's
            // atomic rotation instead of allocating a second row.
            return exposed.localId === input.pendingId
                ? { exposed }
                : { replacementLocalId: exposed.localId, exposed };
        }
        // A different payload after ANY exposure must rotate, including while
        // the mounted edit still names the predecessor: the exposed identity
        // already carries another payload and must never gain a second one.
    } else if (!input.requiresPreparation) {
        // Nothing has been exposed and this payload exposes nothing.
        return { exposed: null };
    }
    const replacementLocalId = input.allocateLocalId();
    return {
        replacementLocalId,
        exposed: { localId: replacementLocalId, fingerprint: input.fingerprint },
    };
}

type PendingMessageComposerAdmissionOptions = Readonly<{
    serverId?: string | null;
    signal?: AbortSignal;
    accountLifetime?: ServerAccountScopeLifetime;
}>;

function exactScopeRetiredError(): Error {
    return Object.assign(new Error('Session Account authority is unavailable'), {
        code: 'session_account_scope_retired',
    });
}

async function pendingMessageComposerAdmissionRpc<R, A>(params: Readonly<{
    sessionId: string;
    method: string;
    payload: A;
    preparePayload?: (payload: A, signal?: AbortSignal) => Promise<A>;
    requesterScope?: ServerAccountScope;
    options?: PendingMessageComposerAdmissionOptions;
}>): Promise<R> {
    params.options?.signal?.throwIfAborted();
    const lifetime = params.options?.accountLifetime;
    if (!lifetime) {
        const call = async (signal: AbortSignal | undefined) => {
            const payload = params.preparePayload ? await params.preparePayload(params.payload, signal) : params.payload;
            signal?.throwIfAborted();
            // Once the App has read Account content, the outbound RPC must use that same Account.
            if (params.requesterScope && payload !== params.payload) {
                return await sessionRpcWithServerAccountScope<R, A>({
                    sessionId: params.sessionId, scope: params.requesterScope,
                    method: params.method, payload, signal,
                });
            }
            return await sessionRpcWithServerScope<R, A>({
                sessionId: params.sessionId,
                serverId: params.options?.serverId,
                method: params.method,
                payload,
                signal,
            });
        };
        const serverId = params.requesterScope?.serverId ?? params.options?.serverId;
        if (!serverId) return await call(params.options?.signal);
        // Post-acceptance settlement belongs to the original Home, even after
        // the sending view leaves. Its credential owner still retires the wait.
        return await runWithHomeCredentialRequestSignal(serverId, async credentialSignal => {
            const cancellation = mergeAbortSignals([credentialSignal, params.options?.signal]);
            try {
                return await call(cancellation.signal);
            } finally {
                cancellation.dispose();
            }
        });
    }
    if (!lifetime.isCurrent()) throw exactScopeRetiredError();

    const controller = new AbortController();
    const forwardAbort = () => controller.abort();
    params.options?.signal?.addEventListener('abort', forwardAbort, { once: true });
    const retirement = lifetime.onRetire(forwardAbort);
    try {
        const payload = params.preparePayload
            ? await params.preparePayload(params.payload, controller.signal) : params.payload;
        if (!lifetime.isCurrent()) throw exactScopeRetiredError();
        controller.signal.throwIfAborted();
        const result = await sessionRpcWithServerAccountScope<R, A>({
            sessionId: params.sessionId,
            scope: lifetime.scope,
            method: params.method,
            payload,
            signal: controller.signal,
            onIssued: () => {
                if (!lifetime.isCurrent()) throw exactScopeRetiredError();
            },
        });
        if (!lifetime.isCurrent()) throw exactScopeRetiredError();
        return result;
    } finally {
        retirement.dispose();
        params.options?.signal?.removeEventListener('abort', forwardAbort);
    }
}

export async function preparePendingMessageComposerAdmission(
    sessionId: string,
    request: SessionPendingMessageComposerAdmissionPrepareRequestV1,
    options?: PendingMessageComposerAdmissionOptions & Readonly<{
        targetMachineId?: string | null;
        accountScope?: ServerAccountScope;
    }>,
): Promise<SessionPendingMessageComposerAdmissionPrepareResponseV1> {
    const payload = SessionPendingMessageComposerAdmissionPrepareRequestV1Schema.parse(request);
    const scope = options?.accountLifetime?.scope ?? options?.accountScope;
    const machineId = options?.targetMachineId;
    const response = await pendingMessageComposerAdmissionRpc<unknown, typeof payload>({
        sessionId,
        method: SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_PREPARE_V1,
        payload,
        ...(scope && machineId && payload.structuredInput.composerAttachments?.length ? {
            requesterScope: scope,
            preparePayload: async (request, signal) => {
                const { prepareRequesterComposerAttachments } = await import('./prepareRequesterComposerAttachments');
                const attachments = request.structuredInput.composerAttachments ?? [];
                const composerAttachments = await prepareRequesterComposerAttachments({ attachments, scope, machineId, signal });
                if (composerAttachments === attachments) return request;
                return SessionPendingMessageComposerAdmissionPrepareRequestV1Schema.parse({
                    ...request,
                    structuredInput: { ...request.structuredInput, composerAttachments },
                });
            },
        } : {}),
        options,
    });
    return SessionPendingMessageComposerAdmissionPrepareResponseV1Schema.parse(response);
}

export async function acceptPendingMessageComposerAdmission(
    sessionId: string,
    request: SessionPendingMessageComposerAdmissionAcceptedRequestV1,
    options?: PendingMessageComposerAdmissionOptions,
): Promise<void> {
    const payload = SessionPendingMessageComposerAdmissionAcceptedRequestV1Schema.parse(request);
    const response = await pendingMessageComposerAdmissionRpc<unknown, typeof payload>({
        sessionId,
        method: SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_ACCEPTED_V1,
        payload,
        options,
    });
    if (!response || typeof response !== 'object' || (response as { ok?: unknown }).ok !== true) {
        throw new Error('composer_attachment_acceptance_settlement_failed');
    }
}

export async function abandonPendingMessageComposerAdmission(
    sessionId: string,
    request: SessionPendingMessageComposerAdmissionAbandonedRequestV1,
    options?: PendingMessageComposerAdmissionOptions,
): Promise<void> {
    const payload = SessionPendingMessageComposerAdmissionAbandonedRequestV1Schema.parse(request);
    const response = await pendingMessageComposerAdmissionRpc<unknown, typeof payload>({
        sessionId,
        method: SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_ABANDONED_V1,
        payload,
        options,
    });
    if (!response || typeof response !== 'object' || (response as { ok?: unknown }).ok !== true) {
        throw new Error('composer_media_abandonment_settlement_failed');
    }
}
