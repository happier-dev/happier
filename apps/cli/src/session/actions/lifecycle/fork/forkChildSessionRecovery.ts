import { isAuthenticationError } from '@/api/client/httpStatusError';
import type { StoredCredentials } from '@/persistence';
import type { ExactTrackedRunnerStopWitness } from '@/daemon/sessions/stopSession';
import { archiveSessionOnceInactive } from '@/session/services/archiveSessionOnceInactive';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { callMachineRpc } from '@/session/transport/rpc/machineRpc';
import { StopSessionResultSchema, type StopSessionResult } from '@happier-dev/protocol/sessionStop';
import { isTerminalHostPhysicallyRetiredStopResult } from '@/daemon/sessions/stopSessionContract';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import type { ForkLifecycleRawSession, ForkStopSession } from './forkLifecycleTypes';

export async function fetchForkChildSessionOrThrow(params: Readonly<{
    token: string;
    sessionId: string;
    attempts?: number;
    delayMs?: number;
}>): Promise<ForkLifecycleRawSession> {
    const attempts = typeof params.attempts === 'number' && params.attempts >= 1 ? Math.floor(params.attempts) : 6;
    const delayMs = typeof params.delayMs === 'number' && params.delayMs >= 0 ? Math.floor(params.delayMs) : 250;
    let lastError: unknown = null;

    for (let index = 0; index < attempts; index += 1) {
        try {
            const raw = await fetchSessionByIdCompat({ reason: 'manual-recovery', token: params.token, sessionId: params.sessionId });
            if (raw) return raw;
            lastError = new Error('Session fetch returned empty response');
        } catch (error) {
            if (isAuthenticationError(error)) throw error;
            lastError = error;
        }
        if (index < attempts - 1 && delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
    }

    throw lastError instanceof Error ? lastError : new Error(`Failed to load forked child session ${params.sessionId}`);
}

/** A bare boolean says only that a stop was asked for, not that the child is gone. */
function readStopResult(result: Awaited<ReturnType<ForkStopSession>>): StopSessionResult | undefined {
    return typeof result === 'boolean' ? undefined : result;
}

export async function cleanupForkChildBestEffort(
    params: Readonly<{
        credentials: StoredCredentials;
        fallbackStopSession: ForkStopSession;
        sessionId: string;
        expectedTrackedRunner?: ExactTrackedRunnerStopWitness;
    }>,
): Promise<StopSessionResult | undefined> {
    // Refusal carries a host-private generation witness. Public Stop cannot
    // express it, and a later Session-wide fallback could select a replacement.
    if (params.expectedTrackedRunner) {
        try {
            return readStopResult(await params.fallbackStopSession(params.sessionId, {
                expectedTrackedRunner: params.expectedTrackedRunner,
            }));
        } catch {
            // Preserve the initiating refusal even if exact retirement fails.
            return undefined;
        }
    }
    const rawSession = await fetchSessionByIdCompat({
        reason: 'manual-recovery',
        token: params.credentials.token,
        sessionId: params.sessionId,
    }).catch(() => null);
    const machineId = typeof rawSession?.machineId === 'string'
        && rawSession.machineId.trim().length > 0
        && rawSession.machineId === rawSession.machineId.trim()
        ? rawSession.machineId
        : null;
    if (machineId) {
        try {
            const stopResult = StopSessionResultSchema.safeParse(
                await callMachineRpc({
                    credentials: params.credentials,
                    machineId,
                    method: RPC_METHODS.STOP_SESSION,
                    // Stop completion belongs to the relay's finite forwarding lifecycle.
                    timeoutMs: null,
                    request: { sessionId: params.sessionId },
                    authorization: {
                        kind: 'session.write',
                        sessionId: params.sessionId,
                    },
                }),
            );
            if (stopResult.success && isTerminalHostPhysicallyRetiredStopResult(stopResult.data)) {
                return stopResult.data;
            }
        } catch {
            // Fall back to the daemon-local stop below so a server outage cannot leave a runner alive.
        }
    }
    try {
        return readStopResult(await params.fallbackStopSession(params.sessionId));
    } catch {
        // Best-effort only: the important part is surfacing the original fork failure.
        return undefined;
    }
}

export async function archiveSessionBestEffort(token: string, sessionId: string): Promise<void> {
    await archiveSessionOnceInactive({ token, sessionId });
}
