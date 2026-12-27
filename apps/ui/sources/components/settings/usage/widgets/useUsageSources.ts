import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useOptionalAuth } from '@/auth/context/AuthContext';
import { homeAccountCredentialScope } from '@/auth/storage/tokenStorage';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { acquireUsageSourcesPlacement, type UsageSourcesControllerOptions, type UsageSourcesController, type UsageSourcesSnapshot } from './usageSourcesController';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { USAGE_NATIVE_IMPORT_COVERAGE_ACTION_ID_V1 } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { UsageNativeImportCoverageResultSchema, type UsageNativeImportCoverageResult } from '@happier-dev/protocol/usage/usageNativeImportCoverage';
import { UsageSourceInventoryScopeSchema, type UsageSourceInventoryScope } from '@happier-dev/protocol/inputs/usageQuery';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { useUsageReadsShown } from '../useUsageWidgetResource';
import { getStorage, useMachineListForServer, useServerScopedMachineRecordSelection } from '@/sync/domains/state/storage';
import { machineInventoryPresentation } from '@/sync/store/machineInventoryPresentation';
import type { StorageState } from '@/sync/store/types';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { useMachineReachabilityRevision } from '@/sync/domains/machines/reachability/useMachineReachabilityRevision';
import { useMachinePresenceNowMs } from '@/hooks/machine/useMachinePresenceNowMs';
import { isMachineReplaced } from '@happier-dev/protocol/machines/identity/canonicalMachineId';

export type UsageSourcesHookOptions = Omit<UsageSourcesControllerOptions, 'lifetime' | 'credentials'> & Readonly<{
    lifetime: ServerAccountScopeLifetime | null;
    discoverWhileOnline?: boolean;
}>;

const unavailable: UsageSourcesSnapshot = {
    sources: [], dismissedSources: [], loaded: false, retired: true, pending: [], error: null, approval: null,
    historyDeletion: null, machineReadError: null,
};
const readUnavailable = () => unavailable;
const subscribeUnavailable = () => () => {};
type MountedController = Readonly<{
    machineId: string;
    lifetime: ServerAccountScopeLifetime;
    execute: NonNullable<UsageSourcesHookOptions['executor']>['execute'];
    placement: ReturnType<typeof acquireUsageSourcesPlacement>;
}>;

/** The mounted leaf owns subscription/disposal. Visible demand explicitly calls discover/refresh. */
export function useUsageSourcesController(options: UsageSourcesHookOptions): Readonly<{
    controller: UsageSourcesController | null;
    snapshot: UsageSourcesSnapshot;
    ready: boolean;
}> {
    const { machineId, lifetime } = options;
    const authCredentials = useOptionalAuth()?.credentials;
    const credentials = lifetime && homeAccountCredentialScope(lifetime.scope.serverId, authCredentials?.token)?.accountId === lifetime.scope.accountId
        ? authCredentials : undefined;
    const mountedExecution = useMountedActionExecution(lifetime?.scope);
    const { execute: executeFromUi, executeForCaller } = mountedExecution;
    const executeMounted = useCallback<MountedController['execute']>((actionId, input, context) =>
        context && (context.surface !== 'ui' || context.authority || context.actionCaller)
            ? executeForCaller(actionId, input, context)
            : executeFromUi(actionId, input, context), [executeForCaller, executeFromUi]);
    const execute = options.executor?.execute ?? executeMounted;
    const ready = options.executor !== undefined || mountedExecution.ready;
    const [mounted, setMounted] = useState<MountedController | null>(null);
    useEffect(() => {
        if (!lifetime) { setMounted(null); return; }
        // Creation after commit avoids leaking lifetime subscriptions from a discarded render.
        const placement = acquireUsageSourcesPlacement({
            machineId, lifetime, ...(options.executor ? { executor: { execute } } : {}), ...(credentials ? { credentials } : {}),
        }, execute);
        setMounted({ machineId, lifetime, execute, placement });
        return placement.dispose;
    }, [machineId, lifetime, execute, credentials, options.executor !== undefined]);
    // The next render cannot label the previous Machine/Account's rows as its own,
    // even before the effect retires the old controller.
    const placement = mounted?.machineId === machineId && mounted.lifetime === lifetime && mounted.execute === execute
        ? mounted.placement : null;
    const controller = placement?.controller ?? null;
    const snapshot = useSyncExternalStore(controller?.subscribe ?? subscribeUnavailable,
        controller?.getSnapshot ?? readUnavailable, controller?.getSnapshot ?? readUnavailable);
    const presented = useUsageReadsShown();
    const discover = options.discoverWhileOnline === true;
    useEffect(() => {
        if (!placement || !presented || !discover || !ready) return;
        return placement.watch();
    }, [placement, presented, discover, ready]);
    return { controller, snapshot, ready };
}

const EMPTY_MACHINES: readonly Machine[] = [];
const isCurrentUsageMachine = (machine: Machine) => !machine.revokedAt && !isMachineReplaced(machine);

/** The computers a Sources or Work card follows, chosen before their presence, names or sources are read. */
export function useChosenUsageMachines(scope: ServerAccountScope | null, machineIds: readonly string[]) {
    const presented = useUsageReadsShown();
    const serverId = scope?.serverId;
    const allRecords = useMachineListForServer(serverId ?? '', machineIds.length === 0, presented) ?? EMPTY_MACHINES;
    const all = useMemo(() => allRecords.filter(isCurrentUsageMachine), [allRecords]);
    const owner = machineInventoryPresentation(getStorage());
    const targets = useMemo(() => serverId === undefined ? [] : machineIds.map(machineId => ({ serverId, machineId })),
        [serverId, machineIds]);
    const select = useMemo(() => {
        const ids = new Set(machineIds);
        const facts = targets.map(({ serverId, machineId }) => owner.createFactsSelection(serverId, machineId));
        return (state: StorageState): readonly [boolean, ...(Machine | string)[]] => {
            if (serverId === undefined || facts.length === 0) return [false];
            const inventory = (owner.home(state, serverId, 'name') ?? EMPTY_MACHINES).filter(isCurrentUsageMachine);
            const selected = facts.flatMap(read => {
                const machine = read(state);
                return machine && isCurrentUsageMachine(machine) ? [machine, getMachineDisplayName(machine, inventory)] : [];
            });
            return [inventory.some(machine => !ids.has(machine.id)), ...selected];
        };
    }, [machineIds, owner, serverId, targets]);
    const selected = useServerScopedMachineRecordSelection(presented ? targets : [], select, true, presented);
    const { machines, names } = useMemo(() => {
        if (machineIds.length === 0) return { machines: all, names: new Map(all.map(machine => [machine.id, getMachineDisplayName(machine, all)])) };
        const machines: Machine[] = [];
        const names = new Map<string, string>();
        for (let index = 1; index < selected.length; index += 2) {
            const machine = selected[index];
            const name = selected[index + 1];
            if (typeof machine !== 'object' || typeof name !== 'string') continue;
            machines.push(machine);
            names.set(machine.id, name);
        }
        return { machines, names };
    }, [all, machineIds.length, selected]);
    const reachabilityRevision = useMachineReachabilityRevision(presented && scope !== null, scope ?? undefined, machines.length === 1 ? machines[0]!.id : null);
    const nowMs = useMachinePresenceNowMs(machines, presented);
    return { machines, names, hasOtherMachines: selected[0], nowMs, reachabilityRevision };
}

type ImportCoverage = UsageNativeImportCoverageResult | 'unavailable' | null;

/** One Account read for the whole offline cohort, refreshed by the existing accounting feed. */
export function useOfflineUsageImports(lifetime: ServerAccountScopeLifetime | null, input: UsageSourceInventoryScope,
    executor?: UsageSourcesHookOptions['executor']): ImportCoverage {
    const presented = useUsageReadsShown();
    const mounted = useMountedActionExecution(lifetime?.scope);
    const execute = executor?.execute;
    const executeUi = mounted.execute;
    const scopeKey = JSON.stringify(input);
    const scope = useMemo(() => UsageSourceInventoryScopeSchema.parse(JSON.parse(scopeKey)), [scopeKey]);
    const ready = executor !== undefined || mounted.ready;
    const [settled, setSettled] = useState<Readonly<{
        lifetime: ServerAccountScopeLifetime; scopeKey: string; result: ImportCoverage;
    }> | null>(null);

    useEffect(() => {
        if (!presented || !lifetime?.isCurrent() || !ready) return;
        let read: AbortController | undefined;
        const retirement = lifetime.onRetire(() => read?.abort());
        const refresh = async () => {
            read?.abort();
            read = new AbortController();
            const { signal } = read;
            const actionId = USAGE_NATIVE_IMPORT_COVERAGE_ACTION_ID_V1;
            try {
                const result = await (execute
                    ? execute(actionId, scope, { surface: 'ui', signal })
                    : executeUi(actionId, scope, { signal }));
                if (signal.aborted || !lifetime.isCurrent()) return;
                const parsed = result.ok ? UsageNativeImportCoverageResultSchema.safeParse(result.result) : null;
                setSettled({ lifetime, scopeKey, result: parsed?.success ? parsed.data : 'unavailable' });
            } catch {
                if (!signal.aborted && lifetime.isCurrent()) setSettled({ lifetime, scopeKey, result: 'unavailable' });
            }
        };
        const unwatch = subscribeHomeAccountChange(event => {
            if (event.usageAccountingAffects || event.usageAccountingChange || event.source === 'snapshot') void refresh();
        }, { serverIds: [lifetime.scope.serverId] });
        void refresh();
        return () => { read?.abort(); unwatch(); retirement.dispose(); };
    }, [presented, lifetime, scopeKey, scope, execute, executeUi, ready]);

    return lifetime?.isCurrent() && settled?.lifetime === lifetime && settled.scopeKey === scopeKey ? settled.result : null;
}
