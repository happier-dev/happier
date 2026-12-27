import type { ForwardManagedPluginWebhookOperation } from '@/app/api/socket/managedPluginWebhookDispatcher';
import type { ServerConfigEnv } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { armDeadlineTimer } from '@happier-dev/protocol/common/deadlineTimer';

import { maybeCaptureSentryMonitorCheckIn } from '@/app/monitoring/sentryMonitors';
import { readRetentionPolicyFromEnv } from '@/app/retention/config/readRetentionPolicyFromEnv';
import { hasRetentionRulesThatRunWhenGlobalPolicyIsDisabled } from '@/app/retention/config/retentionDomains';
import { resolveEffectiveRetentionEnabled } from '@/app/retention/config/retentionPolicyState';
import { eraseExpiredBackupVaults } from '@/app/backupVault/lifecycle';
import { finishPendingAccountErasures } from '@/app/plugins/data/accountDataErase';
import { finishPendingHostedAnalyticsEnvironmentErasures } from '@/app/deployments/hostedAnalyticsService';
import { materializeDailyAccountCosts, refreshPriorDayVoiceCosts } from '@/app/economics/operatorCosts';
import { sendDueTeamUsageBudgetNotices } from '@/app/teams/usageBudgetNotices';

import { runRetentionSweep } from './runRetentionSweep';
import { logRetentionSweepCompleted, logRetentionSweepFailed } from './retentionRunLogging';
import { acquireRetentionSweepLock } from './retentionSweepLock';
import { retentionSweepLockTtlMs } from './retentionSweepLockTtl';

/**
 * The retention worker. The policy — switches, domain rules, cadence and resource caps — is
 * resolved through the Home overlay at every sweep (plan §3.6), so a rule an owner stores from the
 * console applies to the next sweep without a restart, and the next sweep is scheduled with the
 * interval that sweep read.
 */
export function startRetentionWorker(params: Readonly<{
    /** The Home-effective configuration for one sweep (startup passes the Home overlay over `process.env`). */
    readEnv: () => Promise<ServerConfigEnv>;
    /**
     * Storage space reclamation after each sweep's deletions (the light server's SQLite
     * incremental vacuum). It rides this hourly pass instead of owning a timer.
     */
    reclaimStorage?: () => Promise<void>;
    /** Lets maintenance ask a connected computer to renew what only it can. */
    forwardManagedPluginWebhook?: ForwardManagedPluginWebhookOperation;
}>): { stop: () => void } {
    const readEnv = params.readEnv;
    let stopped = false;
    let cancelTimer: (() => void) | null = null;
    /** The interval the last successful policy read set; the registry default until one succeeds. */
    let intervalMs: number | null = null;

    const run = async (reason: 'startup' | 'interval') => {
        let lock: Awaited<ReturnType<typeof acquireRetentionSweepLock>> = null;
        try {
            const env = await readEnv();
            const policy = readRetentionPolicyFromEnv(env);
            intervalMs = policy.intervalMs;
            lock = await acquireRetentionSweepLock({ ttlMs: retentionSweepLockTtlMs(policy) });
            if (!lock) return;
            await maybeCaptureSentryMonitorCheckIn({
                env: process.env,
                monitorSlug: 'server.retentionWorker',
                intervalMs: policy.intervalMs,
                run: async () => {
                    // A committed erasure request has its own deletion authority.
                    await finishPendingAccountErasures();
                    await finishPendingHostedAnalyticsEnvironmentErasures(env);
                    // Vault expiry follows its paid lapse window independently of the Home's retention policy.
                    await eraseExpiredBackupVaults(env);
                    if (!resolveEffectiveRetentionEnabled(policy) && !hasRetentionRulesThatRunWhenGlobalPolicyIsDisabled()) return;
                    const result = await runRetentionSweep({ policy, env, scheduled: true, forwardManagedPluginWebhook: params.forwardManagedPluginWebhook });
                    logRetentionSweepCompleted({
                        reason,
                        deleted: result.deleted,
                        byRule: result.byRule,
                        details: result.details,
                        dryRun: policy.dryRun,
                    });
                    await params.reclaimStorage?.();
                },
            }).catch(error => logRetentionSweepFailed({ reason, error }));
            const today = new Date();
            await materializeDailyAccountCosts(env, today.toISOString().slice(0, 10));
            await refreshPriorDayVoiceCosts(env, new Date(today.getTime() - 86_400_000).toISOString().slice(0, 10));
            await sendDueTeamUsageBudgetNotices(env, today);
        } catch (error) {
            logRetentionSweepFailed({ reason, error });
        } finally {
            await lock?.release();
        }
    };

    const scheduleNext = () => {
        if (stopped) return;
        const delayMs = intervalMs ?? readRetentionPolicyFromEnv({}).intervalMs;
        cancelTimer = armDeadlineTimer(Date.now() + delayMs, () => {
            void run('interval').then(scheduleNext);
        }, { unref: true });
    };

    void run('startup').then(scheduleNext);

    return {
        stop: () => {
            stopped = true;
            cancelTimer?.();
        },
    };
}
