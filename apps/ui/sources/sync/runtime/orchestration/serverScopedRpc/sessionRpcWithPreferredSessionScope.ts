import { resolvePreferredServerIdForSessionId } from './resolvePreferredServerIdForSessionId';
import { sessionRpcWithServerScope } from './serverScopedSessionRpc';
import type { NativeAnswerRetentionOptions } from '@happier-dev/sync-client';
import type { SessionTransferRoutingV1 } from '@happier-dev/protocol/socketRpc';

export async function sessionRpcWithPreferredSessionScope<R, A>(params: Readonly<{
    sessionId: string;
    serverId?: string;
    method: string;
    payload: A;
    timeoutMs?: number | null;
    retainNativeAnswer?: NativeAnswerRetentionOptions;
    onIssued?: () => void;
    signal?: AbortSignal;
    transferRouting?: SessionTransferRoutingV1;
}>): Promise<R> {
    return await sessionRpcWithServerScope<R, A>({
        sessionId: params.sessionId,
        serverId: params.serverId ?? resolvePreferredServerIdForSessionId(params.sessionId),
        method: params.method,
        payload: params.payload,
        timeoutMs: params.timeoutMs,
        ...(params.retainNativeAnswer ? { retainNativeAnswer: params.retainNativeAnswer } : {}),
        onIssued: params.onIssued,
        signal: params.signal,
        transferRouting: params.transferRouting,
    });
}
