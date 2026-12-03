import type { ActivityDecisionV1 } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import type { ManagedActivityInventory } from '@/daemon/lifecycle/managedActivity';
import type { MachineVitalsSampler } from '@/daemon/vitals/createMachineVitalsSampler';
import { createKeepAwake, type KeepAwake } from '@/integrations/keepAwake';
import { logger } from '@/ui/logger';
import type { MachineResourcesPolicyRuntime } from './machineResourcesPolicy';

/** Resources policy selects the demand source for the daemon-owned inhibitor. */
export function createDaemonKeepAwake(input: Readonly<{
    policy: Pick<MachineResourcesPolicyRuntime, 'read' | 'subscribe'>;
    vitals: Pick<MachineVitalsSampler, 'latest' | 'subscribe'>;
    holder?: KeepAwake;
}>) {
    const holder = input.holder ?? createKeepAwake();
    let releaseVitals: (() => void) | null = null;
    let activity: ManagedActivityInventory | undefined;
    let releaseActivity: (() => void) | undefined;
    let workDemand: boolean | undefined;
    let stopped = false;
    const readAC = () => input.vitals.latest()?.power?.onAC ?? null;
    const reportActivityError = (error: unknown) => logger.warn('[keep awake] Activity reconciliation failed', error);
    const updateWorkDemand = async (decision: ActivityDecisionV1 | undefined) => {
        // An unbound or incomplete inventory cannot prove that the Machine is idle.
        const next = decision?.kind !== 'idle';
        if (next === workDemand) return;
        workDemand = next;
        await holder.update(next ? 'on' : 'off');
    };
    const observeActivity = () => {
        const current = activity?.getCurrentDecision();
        if (activity && !releaseActivity) {
            releaseActivity = activity.subscribe(decision => { void updateWorkDemand(decision).catch(reportActivityError); });
            // A previously accepted busy or idle decision already has live producers.
            if (current?.kind === 'unknown') void activity.read('changed').catch(reportActivityError);
        }
        return updateWorkDemand(current);
    };
    const detachActivity = () => {
        releaseActivity?.();
        releaseActivity = undefined;
        workDemand = undefined;
    };
    const refresh = async () => {
        if (stopped) return;
        const snapshot = input.policy.read();
        const mode = snapshot.status === 'ready' ? snapshot.policy.guard.keepAwake : 'off';
        if (mode === 'on_power' && !releaseVitals) {
            let previous = readAC();
            releaseVitals = input.vitals.subscribe(() => {
                const next = readAC();
                const powerChanged = next !== previous;
                previous = next;
                if (powerChanged) void refresh().catch(error => logger.warn('[keep awake] Reconciliation failed', error));
            });
        } else if (mode !== 'on_power') { releaseVitals?.(); releaseVitals = null; }
        if (mode === 'while_working') {
            await observeActivity();
            return;
        }
        detachActivity();
        await holder.update(mode, mode === 'on_power' ? readAC() : null);
    };
    const releasePolicy = input.policy.subscribe(() => {
        void refresh().catch(error => logger.warn('[keep awake] Policy change failed', error));
    });
    return {
        read: holder.read,
        subscribe: holder.subscribe,
        start: refresh,
        bindActivity(inventory: ManagedActivityInventory) {
            if (stopped) return;
            activity = inventory;
            if (workDemand !== undefined) void observeActivity().catch(reportActivityError);
        },
        async stop() {
            stopped = true;
            releasePolicy();
            releaseVitals?.();
            releaseVitals = null;
            detachActivity();
            await holder.release();
        },
    };
}
