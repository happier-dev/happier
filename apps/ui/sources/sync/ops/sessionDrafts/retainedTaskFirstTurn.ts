import { PluginUiNewSessionSeedAttachmentV1Schema } from '@happier-dev/protocol/plugins/ui';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import type { RawIngressStructuredInputV1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1, TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1,
} from '@happier-dev/triage-protocol/v1';
import { isDeferredApprovalResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import { readConflictingSessionMessageArrival } from '@/sync/api/session/sessionMessageInvocationApi';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import type { retainUndeliveredFirstMessage } from './sessionDraftRepository';

export type TaskTakeFirstTurnReceipt = Readonly<{
    action: Readonly<{ pluginId: string; localId: string }>;
    result: Extract<ActionExecuteResult, { ok: true }>['result'];
}>;

type RetainedTaskFirstTurn = NonNullable<Parameters<typeof retainUndeliveredFirstMessage>[0]['taskFirstTurn']>;

/** Read the inline text or retained input at Home under the original first-turn id. */
export async function readTaskFirstTurnArrival(input: Parameters<typeof readConflictingSessionMessageArrival>[0]) {
    try {
        const arrival = await readConflictingSessionMessageArrival({ ...input, includeRetainedInput: true });
        return arrival === 'different' ? 'unknown' : arrival;
    } catch {
        return 'unknown';
    }
}

/** Before sending, finish a Take whose reply was lost under the exact admitted Action request. */
export async function finishRetainedTaskTake(params: Readonly<{
    take: NonNullable<RetainedTaskFirstTurn['take']>;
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
        actionRequestId: take.requestId, signal: params.signal, admittedTaskStart: take.admittedTaskStart,
    });
    if (!result.ok) return result;
    return isDeferredApprovalResult(result) ? { ok: false as const, errorCode: 'approval_required', error: 'approval_required' } : result;
}

/** Carry the Take's exact attachment into the person's existing structured input. */
export function addTaskTakeToFirstTurn(
    input: RawIngressStructuredInputV1 | undefined,
    localId: string,
    receipt: TaskTakeFirstTurnReceipt | undefined,
): RawIngressStructuredInputV1 | undefined {
    const attachment = TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1;
    if (receipt?.action.pluginId !== attachment.pluginId || receipt.action.localId !== TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1) return input;
    const { result } = receipt;
    if (result === null || typeof result !== 'object' || !('firstMessageAttachment' in result)) return input;
    const parsed = PluginUiNewSessionSeedAttachmentV1Schema.safeParse(result.firstMessageAttachment);
    if (!parsed.success || parsed.data.attachmentLocalId !== attachment.localId) return input;
    const author = parsed.data;
    const composerAttachments = input?.composerAttachments ?? [];
    const { key, value, presentation } = author.value;
    if (composerAttachments.some(draft => draft.attachment.pluginId === attachment.pluginId
        && draft.attachment.localId === attachment.localId && draft.key === key)) return input;
    return {
        ...input, v: 1,
        composerAttachments: [...composerAttachments, {
            v: 1, attachment, key, value,
            instanceId: computeCanonicalDomainSeparatedDigest('happier.triage.first-turn-task.v1', [localId, key]),
            presentation: { ...presentation, typeLabel: presentation.label },
        }],
    };
}
