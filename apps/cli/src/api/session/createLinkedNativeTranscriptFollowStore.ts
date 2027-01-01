import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import {
    ExternalSessionAttachResponseSchema,
    ExternalSessionDetachResponseSchema,
    ExternalSessionTranscriptReadAfterResponseSchema,
} from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import { ExternalSessionTranscriptInvalidationV1Schema } from '@happier-dev/protocol/sessions/external/secureRefreshV1';
import { EphemeralUpdateSchema } from '@happier-dev/protocol/updates';
import { createExternalSessionViewerLease } from '@happier-dev/sync-client';

import { isRetryableHomeOperationError } from '@/api/client/retryHomeOperation';
import { createLinkedNativeTranscriptReader } from '@/session/services/transcript/linkedNativeTranscript';
import { extractSemanticTranscriptItemFromDecryptedPayload } from '@/session/services/transcript/extractSemanticTranscriptItem';
import {
    createServerBackedSessionTranscriptStore,
} from './createServerBackedSessionTranscriptStore';
import { readOptionalString, readRecord } from './sessionTranscriptActionInput';

const ephemeralReader = answerReader(EphemeralUpdateSchema);

export function createLinkedNativeTranscriptFollowStore(
    params: Parameters<typeof createLinkedNativeTranscriptReader>[0]
        & Parameters<typeof createServerBackedSessionTranscriptStore>[0],
) {
    const reader = createLinkedNativeTranscriptReader(params);
    const { sessionId } = params;
    const { machineId, remoteSessionId } = reader.address;
    const home = createServerBackedSessionTranscriptStore({
        ...params, token: params.credentials.token,
        readOutsideTranscriptChange(value) {
            if (readRecord(value).type === 'machine-activity') {
                const event = ephemeralReader.safeParse(value);
                if (event.success && event.data.type === 'machine-activity' && event.data.id === machineId
                    && event.data.active && event.data.reconnected === true) return { kind: 'reset' };
                return undefined;
            }
            const event = ExternalSessionTranscriptInvalidationV1Schema.safeParse(value);
            if (!event.success) return undefined;
            const { binding } = event.data;
            if (binding.sessionId === sessionId && binding.machineId === machineId
                && binding.link.remoteSessionId === remoteSessionId) return { kind: 'append' };
            return undefined;
        },
    });
    let cursor: string | null = null;
    let needsAttachment = true;
    const lifetime = new AbortController();
    let reportObservationFailure: ((error: unknown) => void) | undefined;
    const viewer = createExternalSessionViewerLease({
        signal: lifetime.signal,
        readCursor: () => cursor,
        async attach({ leaseId, cursor, signal }) {
            return ExternalSessionAttachResponseSchema.parse(await reader.call(RPC_METHODS.DAEMON_EXTERNAL_SESSION_ATTACH, {
                ...reader.address, sessionId,
                ...(leaseId ? { leaseId } : {}),
                ...(cursor ? { acceptedTailCursor: cursor } : {}),
            }, signal));
        },
        async detach(leaseId) {
            const result = ExternalSessionDetachResponseSchema.parse(await reader.call(
                RPC_METHODS.DAEMON_EXTERNAL_SESSION_DETACH, { machineId, sessionId, leaseId },
            ));
            if (!result.ok) throw createActionExecuteFailureError(result);
        },
        onRenewalResult(result) {
            // A Home reconnect or source Machine reactivation resets the
            // viewer so the next read reattaches before reconciling its cursor.
            if (result instanceof Error) {
                if (!isRetryableHomeOperationError(result)) reportObservationFailure?.(result);
            } else if (!result.ok && result.retryable === false) {
                reportObservationFailure?.(createActionExecuteFailureError(result));
            }
        },
    });

    return {
        ...home,
        getTailCursor: () => cursor,
        observeChanges: ((listener, onError) => {
            reportObservationFailure = onError;
            const subscription = home.observeChanges(change => {
                if (change.kind === 'reset') needsAttachment = true;
                listener(change);
            }, onError);
            return {
                ready: subscription.ready,
                async dispose() {
                    lifetime.abort();
                    await Promise.all([subscription.dispose(), viewer.dispose()]);
                },
            };
        }) satisfies typeof home.observeChanges,
        async readAfter(rawInput: unknown) {
            const input = readRecord(rawInput);
            const signal = input.signal instanceof AbortSignal
                ? AbortSignal.any([input.signal, lifetime.signal]) : lifetime.signal;
            const requestedCursor = readOptionalString(input, 'cursor');
            const byteLimit = typeof input.maxBytes === 'number' ? { maxBytes: input.maxBytes } : {};
            const limits = {
                ...byteLimit,
                ...(typeof input.maxItems === 'number' ? { maxItems: input.maxItems } : {}),
            };
            if (!cursor && requestedCursor && requestedCursor !== 'tail') cursor = requestedCursor;
            if (!cursor) {
                const page = await reader.page(byteLimit, signal);
                if (!page.ok) throw createActionExecuteFailureError(page);
                cursor = page.tailCursor ?? null;
                if (!cursor) throw createActionExecuteFailureError({
                    ok: false, errorCode: 'agent_unavailable', error: 'The computer did not provide a transcript position to follow.',
                });
            }
            if (needsAttachment) {
                needsAttachment = false;
                try {
                    const attached = await viewer.ensure();
                    if (!attached.ok) throw createActionExecuteFailureError(attached);
                } catch (error) {
                    needsAttachment = true;
                    throw error;
                }
            }
            // Reconcile after attaching to cover a change between reading the
            // initial tail and registering the Machine's viewer.
            const page = ExternalSessionTranscriptReadAfterResponseSchema.parse(await reader.call(
                RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER,
                { ...reader.address, ...limits, cursor: requestedCursor && requestedCursor !== 'tail' ? requestedCursor : cursor },
                signal,
            ));
            if (!page.ok) throw createActionExecuteFailureError(page);
            signal.throwIfAborted();
            if (page.nextCursor) {
                cursor = page.nextCursor;
                viewer.cursorChanged();
            }
            const items = page.items.flatMap((row, index) => {
                const { item } = extractSemanticTranscriptItemFromDecryptedPayload({
                    decrypted: row.raw, row: { id: row.id, createdAt: row.createdAtMs, messageRole: row.messageRole }, index,
                    options: { mode: 'transcript', includeTools: true, includeReasoning: true, includeEvents: true,
                        includeRaw: true, maxPayloadChars: null },
                });
                return item ? [item] : [];
            });
            return { items, nextCursor: cursor, truncated: page.truncated || page.hasMore === true };
        },
    };
}
