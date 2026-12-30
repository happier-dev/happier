import { ManagedWakeTargetV1Schema, type ManagedWakeTargetV1 } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import { SessionInputMachineTargetV1Schema, type SessionInputMachineTargetV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { PendingNativeAnswerMethodV1Schema, PendingNativeAnswerObservedAgentStateVersionV1Schema, type PendingNativeAnswerV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { parseSocketRpcAuthorizationContext } from '@happier-dev/protocol/socketRpc';

export type RetainedPendingNativeAnswerReceipt = Readonly<{
    v: 1;
    kind: 'native_answer';
    method: PendingNativeAnswerV1['method'];
    authorization: PendingNativeAnswerV1['authorization'];
    target: SessionInputMachineTargetV1;
    managedWakeTarget?: ManagedWakeTargetV1;
    /** A later turn can disprove coverage even when the answer content is opaque. */
    observedTurnId?: string;
    /** The caller observed the exact request in this AgentState snapshot. */
    observedAgentStateVersion?: number;
}>;

export function readRetainedPendingNativeAnswerReceipt(value: unknown): RetainedPendingNativeAnswerReceipt | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const receipt = value as Record<string, unknown>;
    if (receipt.v !== 1 || receipt.kind !== 'native_answer') return;
    const method = PendingNativeAnswerMethodV1Schema.safeParse(receipt.method);
    const authorization = parseSocketRpcAuthorizationContext(receipt.authorization);
    const observedAgentStateVersion = PendingNativeAnswerObservedAgentStateVersionV1Schema.safeParse(receipt.observedAgentStateVersion).data;
    const target = SessionInputMachineTargetV1Schema.safeParse(receipt.target);
    const managedWake = receipt.managedWakeTarget === undefined
        ? undefined : ManagedWakeTargetV1Schema.safeParse(receipt.managedWakeTarget);
    if (!method.success || !target.success || authorization?.kind !== 'session.permission.respond'
        || authorization.sessionId !== target.data.sessionId || managedWake?.success === false) return;
    return {
        v: 1, kind: 'native_answer', method: method.data, authorization, target: target.data,
        ...(typeof receipt.observedTurnId === 'string' && receipt.observedTurnId ? { observedTurnId: receipt.observedTurnId } : {}),
        ...(observedAgentStateVersion === undefined ? {} : { observedAgentStateVersion }),
        ...(managedWake?.success ? { managedWakeTarget: managedWake.data } : {}),
    };
}
