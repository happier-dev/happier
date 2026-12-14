import { apiSocket } from '@/sync/api/session/apiSocket';
import type { UpdateMetadataAck } from '@/sync/domains/session/metadata/updateSessionMetadataWithRetry';
import { raceSocketIoAckTimeout } from '@/sync/runtime/socketIoAckTimeout';
import { StaleServerGenerationError } from '@/sync/http/client';

import { createEphemeralServerSocketClient } from './createEphemeralServerSocketClient';
import { resolvePreferredServerIdForSessionId } from './resolvePreferredServerIdForSessionId';
import { resolveServerScopedSessionContext, type ResolvedServerSessionRpcContext } from './resolveServerScopedSessionContext';

export async function emitSessionMetadataUpdateWithServerScope(params: Readonly<{
    sessionId: string;
    expectedVersion: number;
    metadata: string;
    serverId?: string | null;
    timeoutMs?: number;
    context?: ResolvedServerSessionRpcContext;
    onScopedFallback?: (context: Extract<ResolvedServerSessionRpcContext, { scope: 'scoped' }>) => void;
}>): Promise<UpdateMetadataAck> {
    let context = params.context ?? await resolveServerScopedSessionContext({
        serverId: typeof params.serverId === 'string' && params.serverId.trim().length > 0
            ? params.serverId.trim()
            : resolvePreferredServerIdForSessionId(params.sessionId),
        timeoutMs: params.timeoutMs,
    });
    const payload = {
        sid: params.sessionId,
        expectedVersion: params.expectedVersion,
        metadata: params.metadata,
    };

    if (context.scope === 'active') {
        if (context.isCurrent()) {
            return await apiSocket.emitWithAck<UpdateMetadataAck>('update-metadata', payload, { timeoutMs: context.timeoutMs });
        }
        // An explicit destination can keep using its original Home after a foreground Home switch.
        const initiatingScope = context.accountScope;
        if (!params.serverId?.trim() || !initiatingScope) throw new StaleServerGenerationError();
        context = await resolveServerScopedSessionContext({
            serverId: initiatingScope.serverId,
            timeoutMs: context.timeoutMs,
            preferScoped: true,
        });
        if (context.scope !== 'scoped' || context.targetAccountId !== initiatingScope.accountId) {
            throw new StaleServerGenerationError();
        }
        params.onScopedFallback?.(context);
    }

    const socket = await createEphemeralServerSocketClient({
        serverUrl: context.targetServerUrl,
        token: context.token,
        timeoutMs: context.timeoutMs,
    });
    try {
        return await raceSocketIoAckTimeout(
            socket.timeout(context.timeoutMs).emitWithAck('update-metadata', payload) as Promise<UpdateMetadataAck>,
            context.timeoutMs,
        );
    } finally {
        socket.disconnect();
    }
}
