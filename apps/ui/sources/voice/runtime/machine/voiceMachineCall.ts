import { MACHINE_RPC_TIMEOUT_ERROR_CODE, MACHINE_RPC_UNREACHABLE_ERROR_CODE, readRpcErrorCode, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { readRpcRequestDisposition } from '@happier-dev/sync-client/rpc/rpcDisposition';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import {
    resolveDisplayIdentityForSessionFromState,
    resolveMachineTargetForSessionFromState,
} from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { storage } from '@/sync/domains/state/storage';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { isHomeKnownUnreachable } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerAccountRequestContext';
import type { ServerScopedMachineRpcParams } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcTypes';
import { isVoiceHomeUnreachableFailure } from '@/voice/runtime/voiceHomeUnreachableFailure';

import { bindVoiceMachineFailureTarget } from './voiceMachineError';
import type { VoiceMachineFailureTarget } from './voiceConversationRuntimeTypes';

/** How a call ends when its computer did not answer or could not be reached. A refusal by the computer itself is not here. */
const UNANSWERED_CODES: ReadonlySet<unknown> = new Set([
    RPC_ERROR_CODES.OUTCOME_UNKNOWN,
    RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE,
    RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
    MACHINE_RPC_UNREACHABLE_ERROR_CODE,
    MACHINE_RPC_TIMEOUT_ERROR_CODE,
    'target_unavailable',
    'session_input_target_update_required',
    'session_input_target_unavailable',
    'stream_transport_unavailable',
    'request_timeout',
    'daemon_speech_stream_finish_timeout',
]);

/** Whether the computer may simply have gone away. Speech errors keep the original failure in their causes. */
export function isUnansweredVoiceMachineCall(error: unknown): boolean {
    const seen = new Set<object>();
    for (let current = error; current && typeof current === 'object' && !seen.has(current);
        current = 'cause' in current ? current.cause : null) {
        seen.add(current);
        const failureCause = 'failureCause' in current ? current.failureCause : null;
        const code = readRpcErrorCode(current) ?? ('code' in current ? current.code : null)
            ?? ('errorCode' in current ? current.errorCode : null);
        // Without a code only the RPC owner knows that a sent request has no answer.
        if ((code == null ? readRpcRequestDisposition(current) === 'outcomeUnknown' : UNANSWERED_CODES.has(code))
            || (failureCause && typeof failureCause === 'object' && 'errorCode' in failureCause
                && failureCause.errorCode === RPC_ERROR_CODES.OUTCOME_UNKNOWN)) return true;
    }
    return false;
}

/** Keeps the computer with its unanswered call, so that Voice can name it once it is known to be offline. */
export function noteVoiceMachineCallFailure<T>(error: T, target: Readonly<{
    machineId: string | null | undefined;
    account: VoiceMachineFailureTarget['account'] | null;
}>): T {
    const { account, machineId } = target;
    if (machineId && account?.isCurrent() && isUnansweredVoiceMachineCall(error)
        && !isVoiceHomeUnreachableFailure(error) && !isHomeKnownUnreachable(account.scope.serverId)) {
        bindVoiceMachineFailureTarget(error, { machineId, account });
    }
    return error;
}

export function resolveVoiceSessionMachineId(target: SessionAddress): string | null {
    const state = storage.getState();
    return resolveMachineTargetForSessionFromState(state, target)?.machineId
        ?? resolveDisplayIdentityForSessionFromState({ state, ...target }).machineId ?? null;
}

/** The Machine RPC of Voice. */
export async function voiceMachineRpc<R, A>(params: ServerScopedMachineRpcParams<A, R>): Promise<R> {
    const account = captureActiveServerAccountScopeLifetime();
    try {
        return await machineRpcWithServerScope<R, A>(params);
    } catch (error) {
        throw noteVoiceMachineCallFailure(error, { machineId: params.machineId, account });
    }
}
