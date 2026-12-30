import { resolveManagedMachineRuntimeV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import type { ActionExecutorContext, ActionExecuteResult } from '@happier-dev/protocol/actions/executor/types';
import { MANAGED_POWER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { ManagedMachineActionInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ManagedIntentResultSchema } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import { executeManagedMachineWakeThenRun, ManagedMachineControllerError, waitForChangeOrDeadline, type ManagedMachinePreparedRuntime, type ManagedMachineRuntimeDemandExecution } from '@happier-dev/cli-common/machines/managed';
import { retainManagedMachineInventory, type ManagedMachineInventoryEntry } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { observeServerScopedMachine } from '@/sync/domains/machines/observeServerScopedMachine';
import { isMachineReachable, subscribeMachineRequestReachability } from '@/sync/domains/machines/reachability/machineReachability';
import { withActionAccountRequestSignal, type LazyActionAccountContext } from './actionAccountContext';
import { requireActionSuccess } from './frontDoorRuntimeActionExecutor';

/** Bound once at generic post-admission dispatch, never at a passive reader or raw RPC. */
export async function executeUiManagedMachineRuntimeDemand(request: ManagedMachineRuntimeDemandExecution,
    account: LazyActionAccountContext | undefined): Promise<ActionExecuteResult> {
    if (!account?.serverIdentityId) return { ok: false as const, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
    const machineRuntime = request.machineRuntime;
    if ('native' in machineRuntime) return { ok: false as const, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
    const { machineId, serverId } = machineRuntime;
    return executeUiManagedMachineWakeThenRun({ account, machineRuntime,
        context: request.context, run: () => request.execute(request.context, { machineId, ...(serverId ? { serverId } : {}) }) });
}

export type UiManagedMachineWakeThenRun<T> = Readonly<{
    account: LazyActionAccountContext;
    machineRuntime: Extract<ManagedMachinePreparedRuntime, { machineId: string }>;
    context: ActionExecutorContext;
    /** An explicit power entry goes through the same admission as the Machines Start control. */
    power?: (input: Extract<ManagedMachineActionInputV1<typeof MANAGED_POWER_SET_ACTION_ID_V1>, { when: 'now' }>) => Promise<ActionExecuteResult>;
    run(): Promise<T>;
}>;

/** Consumed only by an admitted explicit execution entry. */
export async function executeUiManagedMachineWakeThenRun<T>(input: UiManagedMachineWakeThenRun<T>): Promise<T> {
    const { machineId, managed } = input.machineRuntime;
    if (!managed) return input.run();
    return withActionAccountRequestSignal(input.account, input.context.signal, async signal => {
        input.account.assertCurrent();
        let changed: (() => void) | undefined;
        const notify = () => changed?.();
        let latest: ManagedMachineInventoryEntry | undefined;
        const inventory = retainManagedMachineInventory(input.account.accountLifetime, entry => { latest = entry; notify(); },
            { managedId: managed.managedId });
        const guest = observeServerScopedMachine(input.account.serverId, machineId, notify);
        const stopReachability = subscribeMachineRequestReachability(notify, {
            scope: input.account.accountLifetime.scope, machineId,
        });
        const waitForChange = (waiting: AbortSignal) => new Promise<void>(resolve => {
            const settle = () => {
                changed = undefined;
                waiting.removeEventListener('abort', settle);
                resolve();
            };
            changed = settle;
            waiting.addEventListener('abort', settle, { once: true });
            if (waiting.aborted) settle();
        });
        const read = async () => {
            for (;;) {
                signal?.throwIfAborted();
                const entry = latest;
                if (entry && entry.status !== 'loading' && entry.status !== 'ready') {
                    throw new ManagedMachineControllerError(entry.errorCode ?? 'managed_request_failed');
                }
                if (entry?.status === 'ready') {
                    const machine = inventory.getMachine(managed.managedId);
                    if (!machine) throw new ManagedMachineControllerError('managed_not_found');
                    const currentGuest = guest.read();
                    const runtime = resolveManagedMachineRuntimeV1(machine, input.machineRuntime.machineId, Boolean(currentGuest
                        && isMachineReachable(input.account.accountLifetime.scope, currentGuest)));
                    if (!runtime.available) throw new ManagedMachineControllerError('native_resource_unavailable');
                    if (input.power && !managed.powerInput && runtime.state === 'asleep' && !runtime.wakeState) {
                        throw new ManagedMachineControllerError('managed_power_required');
                    }
                    if (runtime.ready) return machine;
                }
                if (await waitForChangeOrDeadline({ signal, waitForChange }) === 'aborted') signal?.throwIfAborted();
            }
        };
        try {
            return await executeManagedMachineWakeThenRun({ powerInput: managed.powerInput, signal,
                power: async powerInput => {
                    const children = input.context.hostReviewedChild;
                    const result = input.power ? await input.power(powerInput)
                        : await children?.invoke({ action: MANAGED_POWER_SET_ACTION_ID_V1, role: 'managed-wake', input: powerInput });
                    if (!result) throw new ManagedMachineControllerError('managed_power_required');
                    requireActionSuccess(result);
                    const intent = ManagedIntentResultSchema.parse(result.result);
                    if (intent.kind !== 'accepted') throw new ManagedMachineControllerError(intent.kind === 'conflict' ? 'intent_conflict' : intent.code);
                },
                waitUntilReady: async () => { await read(); }, run: input.run,
            });
        } finally {
            inventory.dispose(); guest.stop(); stopReachability();
        }
    });
}
