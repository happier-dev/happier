import type { ActivityDecisionV1 } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import type { ManagedActivityInventory } from '@/daemon/lifecycle/managedActivity';
import { createKeepAwake, type KeepAwake } from '@/integrations/keepAwake';
import { logger } from '@/ui/logger';
import type { MachineResourcesPolicyRuntime } from './machineResourcesPolicy';
import type { createDaemonStorageVitalsBindings } from './createDaemonStorageVitalsBindings';

/** Resources policy selects the demand source for the daemon-owned inhibitor. */
export function createDaemonKeepAwake(input: Readonly<{
    policy: Pick<MachineResourcesPolicyRuntime, 'read' | 'subscribe'>;
    power: Pick<ReturnType<typeof createDaemonStorageVitalsBindings>, 'readOnAC' | 'refreshPower' | 'subscribePower'>;
    holder?: KeepAwake;
}>) {
    const holder = input.holder ?? createKeepAwake();
    let releasePower: (() => void) | undefined;
    let activity: ManagedActivityInventory | undefined;
    let releaseActivity: (() => void) | undefined;
    let workDemand: boolean | undefined;
    let stopped = false;
    const mode = () => {
        const snapshot = input.policy.read();
        return snapshot.status === 'ready' ? snapshot.policy.guard.keepAwake : 'off';
    };
    let activeMode: ReturnType<typeof mode> | undefined;
    const updateOnPower = () => holder.update('on_power', input.power.readOnAC());
    const reportActivityError = (error: unknown) => logger.warn('[keep awake] Activity reconciliation failed', error);
    const updateWorkDemand = async (decision: ActivityDecisionV1 | undefined) => {
        // An unbound or incomplete inventory cannot prove that the Machine is idle.
        const next = decision?.kind !== 'idle';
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
        const next = mode();
        if (next === activeMode) {
            if (next === 'while_working') await observeActivity();
            else if (next === 'on_power') await updateOnPower();
            else await holder.update(next);
            return;
        }
        activeMode = next;
        if (next !== 'on_power') { releasePower?.(); releasePower = undefined; }
        if (next === 'while_working') {
            await observeActivity();
            return;
        }
        detachActivity();
        if (next === 'on_power') {
            await input.power.refreshPower();
            if (stopped || activeMode !== 'on_power' || releasePower) return;
            releasePower = input.power.subscribePower(() => {
                void updateOnPower().catch(error => logger.warn('[keep awake] Reconciliation failed', error));
            });
            await updateOnPower();
        } else await holder.update(next);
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
            releasePower?.();
            releasePower = undefined;
            detachActivity();
            await holder.release();
        },
    };
}
