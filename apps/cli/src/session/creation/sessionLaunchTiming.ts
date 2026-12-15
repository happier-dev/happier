import { logger } from '@/ui/logger';
import { observeEventLoopOperation } from '@/utils/diagnostics/eventLoopFreezeWatch';

type LaunchCorrelation = Readonly<{
    sessionId?: string;
    managedId?: string;
    operationId?: string;
    requestId?: string;
    localId?: string;
    trackingKey?: string;
}>;

export type SessionLaunchPhaseStatus = 'completed' | 'refused' | 'failed' | 'cancelled';

export function startSessionLaunchPhase(phase: string, correlation: LaunchCorrelation, started = performance.now()) {
    return (status: SessionLaunchPhaseStatus, metadata?: Readonly<Record<string, string | boolean>>) => {
        const durationMs = Math.round(performance.now() - started);
        try {
            logger.infoFile('[Session launch] Phase timing', {
                ...metadata, ...correlation, phase, status, startedAtMs: Math.round(performance.timeOrigin + started), durationMs,
            });
        } catch { /* Local diagnostics must not change launch custody. */ }
    };
}

export async function measureSessionLaunchPhase<T>(
    phase: string,
    correlation: LaunchCorrelation,
    run: () => Promise<T>,
): Promise<T> {
    const finish = startSessionLaunchPhase(phase, correlation);
    try {
        const result = await observeEventLoopOperation(phase, run);
        finish('completed');
        return result;
    } catch (error) {
        finish('failed');
        throw error;
    }
}
