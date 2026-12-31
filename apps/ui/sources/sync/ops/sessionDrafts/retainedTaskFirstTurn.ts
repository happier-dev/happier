import { isDeferredApprovalResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1, type HappierStructuredInputV1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';

import { buildLocalOutboundPendingUserMessage } from '@/sync/domains/messages/outgoingUserMessage';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';
import type { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import type { SessionComposerDraftSnapshot } from './sessionDraftRepository';

export function readRetainedTaskFirstTurn(snapshot: SessionComposerDraftSnapshot | null) {
    const marker = snapshot?.localSupplement.undeliveredFirstMessage;
    if (!snapshot || !marker?.taskFirstTurn) return null;
    const { composer } = snapshot;
    const text = composer.text.value;
    if (typeof text !== 'string' || !text.trim()
        || composer.text.mutationId !== marker.currentness.mutationIds['composer.text']
        || composer.mentions.mutationId !== marker.currentness.mutationIds['composer.mentions']
        || composer.attachments.mutationId !== marker.currentness.mutationIds['composer.attachments']) return null;
    return { ...marker, taskFirstTurn: marker.taskFirstTurn, text: text.trim() };
}

export function projectRetainedTaskFirstTurn(snapshot: SessionComposerDraftSnapshot | null, scope: ServerAccountScope) {
    const firstTurn = readRetainedTaskFirstTurn(snapshot);
    if (!snapshot || !firstTurn) return null;
    const { localId, text, taskFirstTurn: { structuredInput } } = firstTurn;
    const pendingLaunch: Extract<NonNullable<PendingMessage['pendingLaunch']>, { state: 'unresolved' }> = { state: 'unresolved' };
    return {
        ...buildLocalOutboundPendingUserMessage({
            localId, text, authorScope: scope, createdAt: snapshot.createdAt, sendState: 'failed', pendingLaunch,
            rawRecord: {
                role: 'user', content: { type: 'text', text },
                // Shown only on this device until it is sent: its files are still the composer's own drafts.
                ...(structuredInput ? { meta: { [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: structuredInput as HappierStructuredInputV1 } } : {}),
            },
        }),
        localId, pendingLaunch,
    };
}

/** Before sending, finish a Take whose reply was lost under the exact admitted Action request. */
export async function finishRetainedTaskTake(params: Readonly<{
    take: NonNullable<NonNullable<ReturnType<typeof readRetainedTaskFirstTurn>>['taskFirstTurn']['take']>;
    scope: ServerAccountScope;
    sessionId: string;
    executor: Pick<ReturnType<typeof createDefaultActionExecutor>, 'execute'>;
    signal?: AbortSignal;
}>) {
    const { take } = params;
    const result = await params.executor.execute('action.invoke', take.binding, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: params.scope.serverId, expectedAccountId: params.scope.accountId,
        defaultSessionId: params.sessionId, defaultSessionMachineId: take.machineId,
        actionRequestId: take.requestId, signal: params.signal,
    });
    if (!result.ok) return result;
    return isDeferredApprovalResult(result) ? { ok: false as const, errorCode: 'approval_required', error: 'approval_required' } : null;
}
