import { error as logError, log } from '@/utils/logging/log';

export function logRetentionSweepCompleted(params: {
    reason: 'startup' | 'interval';
    deleted: number;
    byRule: Readonly<Record<string, number>>;
    details?: Readonly<Record<string, unknown>>;
    dryRun: boolean;
}) {
    log(
        {
            module: 'retention-worker',
            reason: params.reason,
            deleted: params.deleted,
            byRule: params.byRule,
            details: params.details,
            dryRun: params.dryRun,
        },
        `Retention sweep ran (${params.reason})`,
    );
}

export function logRetentionSweepFailed(params: {
    reason: 'startup' | 'interval';
    error: unknown;
}) {
    logError(
        {
            module: 'retention-worker',
            reason: params.reason,
            error: params.error instanceof Error ? params.error.message : String(params.error),
        },
        `Retention sweep failed (${params.reason})`,
    );
}

export function logRetentionScanCheckpointFailed(params: { ruleId: string; error: unknown }) {
    logError(
        {
            module: 'retention-worker',
            ruleId: params.ruleId,
            error: params.error instanceof Error ? params.error.message : String(params.error),
        },
        'Could not save retention scan progress',
    );
}
