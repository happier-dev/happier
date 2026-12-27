import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readMachineRequestReachabilityFailureCodeV1 } from '@happier-dev/protocol/machines/machineReachabilityV1';
import { ExternalSessionTranscriptPageResponseSchema } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import { isExternalSessionTakeoverRequiredV1, readNonAuthoritativeLinkedExternalSessionV1FromMetadata } from '@happier-dev/protocol/sessions/external/linked-metadata';

import type { StoredCredentials } from '@/persistence';
import { callExactMachineRpc } from '@/session/transport/rpc/machineRpc';

export function readLinkedNativeTranscriptSource(metadata: unknown) {
    return isExternalSessionTakeoverRequiredV1(metadata)
        ? readNonAuthoritativeLinkedExternalSessionV1FromMetadata(metadata)
        : null;
}

type LinkedNativeTranscriptSource = NonNullable<ReturnType<typeof readLinkedNativeTranscriptSource>>;

export function createLinkedNativeTranscriptReader(params: Readonly<{
    credentials: StoredCredentials;
    sessionId: string;
    linked: LinkedNativeTranscriptSource;
}>) {
    const { machineId, agentId, remoteSessionId, source } = params.linked;
    const address = { machineId, agentId, remoteSessionId, source };
    const call = async (method: string, request: unknown, signal?: AbortSignal) => {
        try {
            return await callExactMachineRpc({ credentials: params.credentials, machineId,
                method, request, requireOnlineIfKnown: true, signal });
        } catch (error) {
            signal?.throwIfAborted();
            const code = readMachineRequestReachabilityFailureCodeV1(error);
            if (!code) throw error;
            throw createActionExecuteFailureError({
                ok: false, errorCode: code,
                error: code === 'machine_offline'
                    ? 'The computer that keeps this conversation is offline.'
                    : 'The computer that keeps this conversation could not be reached.',
            });
        }
    };
    return {
        address,
        call,
        async page(limits: Readonly<{ cursor?: string; maxBytes?: number; maxItems?: number }>, signal?: AbortSignal) {
            return ExternalSessionTranscriptPageResponseSchema.parse(await call(RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_PAGE, {
                ...address, retainedSessionId: params.sessionId, direction: 'older', ...limits,
            }, signal));
        },
    };
}
