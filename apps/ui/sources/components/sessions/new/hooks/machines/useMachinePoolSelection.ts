import * as React from 'react';

import { deriveLocalRepositoryMachineIdsForRepositoryV1 } from '@happier-dev/protocol/machines/pools/machinePoolPlacement';
import { storage } from '@/sync/domains/state/storage';
import { readCurrentProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';

import type { MachinePoolPressPurposeV1, MachinePoolResolveInputV1, MachinePoolResolveResultV1 } from '@happier-dev/protocol/machines/pools/v1';
import type { ScmHostingRepositoryIdentityV1 } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';

import type { ServerScopedMachinePoolSelection } from '@/components/sessions/new/components/machineSelection/useMachineSelectionListModel';
import { randomUUID } from '@/platform/randomUUID';
import { resolveMachinePool } from '@/sync/ops/machinePools';
import { isActionAccountScopeChangedError } from '@/sync/domains/scope/actionAccountScopeError';
import { serverAccountScopedResourceKey } from '@/sync/domains/scope/serverAccountScope';

/** `managed_preset_unavailable` answers only `purpose: 'managed-preset'`, which this picker never sends. */
type UnavailableReason = Exclude<Extract<MachinePoolResolveResultV1, { kind: 'unavailable' }>['reason'], 'managed_preset_unavailable'>;

export type ResolvedMachinePoolTarget = Readonly<{ serverId: string }> &
    Readonly<Pick<Extract<MachinePoolResolveResultV1, { kind: 'resolved' }>, 'poolId' | 'machineId' | 'overfull'>>;

export type MachinePoolSelectionStatus =
    | Readonly<{ kind: 'idle' }>
    | Readonly<{ kind: 'resolving'; serverId: string; accountId: string; poolId: string }>
    | Readonly<{ kind: 'unavailable'; serverId: string; accountId: string; poolId: string; reason: UnavailableReason;
        /** Why the Pool's first setup can't start a computer. */
        code?: string }>
    /** Nothing in the Pool has room, so a computer is started from this setup through its ordinary review. */
    | Readonly<{ kind: 'start_preset'; serverId: string; accountId: string; poolId: string; presetId: string; homeId: string }>
    | Readonly<{ kind: 'error'; serverId: string; accountId: string; poolId: string }>;

type WorkPoolResolveInput = Extract<MachinePoolResolveInputV1, { purpose: 'finite' | 'service-start' }>;

type PoolSelectionPurpose = Readonly<{ purpose?: 'session' | MachinePoolPressPurposeV1; repository?: ScmHostingRepositoryIdentityV1 | null }> | {
    [TPurpose in WorkPoolResolveInput['purpose']]: Readonly<{ purpose: TPurpose } & Pick<WorkPoolResolveInput, 'workspace' | 'memoryDemand'>>;
}[WorkPoolResolveInput['purpose']];

export function useMachinePoolSelection(params: Readonly<{
    requestKey: string;
    /** The stable draft identity already produced a committed Pool choice before this mount. */
    requestKeyAlreadyConsumed?: boolean;
    scopeKey?: string;
    onResolved: (target: ResolvedMachinePoolTarget) => void | false | Promise<void | false>;
}> & PoolSelectionPurpose) {
    const [status, setStatus] = React.useState<MachinePoolSelectionStatus>({ kind: 'idle' });
    const generationRef = React.useRef(0);
    const activeAttemptRef = React.useRef<Readonly<{ selectionKey: string; requestKey: string }> | null>(null);
    const baseRequestConsumedRef = React.useRef(params.requestKeyAlreadyConsumed === true);
    const onResolvedRef = React.useRef(params.onResolved);
    onResolvedRef.current = params.onResolved;
    const placementKey = JSON.stringify(params.purpose === 'finite' || params.purpose === 'service-start'
        ? [params.purpose, params.workspace, params.memoryDemand ?? null] : [params.purpose ?? 'session', params.repository ?? null]);
    const requestContextKey = `${params.requestKey}\u0000${params.scopeKey ?? ''}\u0000${placementKey}`;
    const latestRequestContextKeyRef = React.useRef(requestContextKey);
    latestRequestContextKeyRef.current = requestContextKey;

    const cancelPendingSelection = React.useCallback(() => {
        generationRef.current += 1;
        activeAttemptRef.current = null;
        setStatus({ kind: 'idle' });
    }, []);

    const requestContextRef = React.useRef({
        requestKey: params.requestKey,
        scopeKey: params.scopeKey,
        placementKey,
    });
    React.useEffect(() => {
        const previous = requestContextRef.current;
        const requestChanged = previous.requestKey !== params.requestKey;
        const scopeChanged = previous.scopeKey !== params.scopeKey;
        if (!requestChanged && !scopeChanged && previous.placementKey === placementKey) {
            if (params.requestKeyAlreadyConsumed === true) baseRequestConsumedRef.current = true;
            return;
        }
        requestContextRef.current = {
            requestKey: params.requestKey,
            scopeKey: params.scopeKey,
            placementKey,
        };
        // A request identity is the custody boundary for a pool resolve. If the
        // picker is reused for a newer draft or exact authoring context while
        // the old Home request is still in flight, its result must stay inert.
        cancelPendingSelection();
        // Target/Home changes end an attempt, but they cannot make the same draft identity unused
        // again. Only a genuinely different draft gets its own stable first-attempt identity.
        if (requestChanged) {
            baseRequestConsumedRef.current = params.requestKeyAlreadyConsumed === true;
        } else if (params.requestKeyAlreadyConsumed === true) {
            baseRequestConsumedRef.current = true;
        }
    }, [cancelPendingSelection, params.requestKey, params.requestKeyAlreadyConsumed, params.scopeKey, placementKey]);

    React.useEffect(() => () => {
        generationRef.current += 1;
    }, []);

    /** `automatic`: nobody pressed the Pool just now, so the chosen Machine stays rather than opening a review. */
    const selectPool = React.useCallback(async (selection: ServerScopedMachinePoolSelection,
        options?: Readonly<{ automatic?: boolean }>): Promise<boolean> => {
        const generation = generationRef.current + 1;
        const capturedRequestContextKey = latestRequestContextKeyRef.current;
        generationRef.current = generation;
        const serverId = selection.serverId;
        const accountId = selection.accountId;
        const poolId = selection.pool.pool.id;
        const selectionKey = serverAccountScopedResourceKey({ serverId, accountId }, 'machine_pool', poolId);
        let activeAttempt = activeAttemptRef.current;
        if (activeAttempt?.selectionKey !== selectionKey) {
            const stableRequestKey = params.requestKey.trim();
            const requestKey = params.purpose !== 'finite' && params.purpose !== 'service-start' && params.repository
                ? JSON.stringify([accountId, stableRequestKey, params.repository])
                : stableRequestKey && !baseRequestConsumedRef.current
                ? stableRequestKey
                : randomUUID();
            baseRequestConsumedRef.current = true;
            activeAttempt = { selectionKey, requestKey };
            activeAttemptRef.current = activeAttempt;
        }
        const requestKey = activeAttempt.requestKey;
        setStatus({ kind: 'resolving', serverId, accountId, poolId });

        const finishSelection = (selected: void | false): boolean => {
            if (selected === false) {
                setStatus({ kind: 'error', serverId, accountId, poolId });
                return false;
            }
            setStatus({ kind: 'idle' });
            activeAttemptRef.current = null;
            return true;
        };
        const resolved: { pending?: Promise<void | false> } = {};
        let committed = false;
        let settlementHandledInsideAccount = false;
        try {
            const repository = params.purpose === 'finite' || params.purpose === 'service-start' ? undefined : params.repository;
            const rows = repository ? readCurrentProjectAccountRows(storage.getState()) : null;
            const localRepositoryMachineIds = repository && rows && areServerAccountScopesEqual(rows.scope, { serverId, accountId })
                ? deriveLocalRepositoryMachineIdsForRepositoryV1(rows.workspaceRefs.filter(ref => ref.serverId === serverId), repository)
                : undefined;
            const input: Parameters<typeof resolveMachinePool>[1] = params.purpose === 'finite' || params.purpose === 'service-start' ? {
                poolId, requestKey, purpose: params.purpose, workspace: params.workspace,
                ...(params.memoryDemand ? { memoryDemand: params.memoryDemand } : {}),
            } : {
                poolId,
                requestKey,
                ...(params.purpose && params.purpose !== 'session' ? { purpose: params.purpose } : {}),
                ...(repository ? { repository } : {}),
                ...(localRepositoryMachineIds !== undefined ? { localRepositoryMachineIds } : {}),
            };
            await resolveMachinePool(serverId, input, {
                expectedAccountId: accountId,
                onSettled: (settlement) => {
                    if (
                        generationRef.current !== generation
                        || latestRequestContextKeyRef.current !== capturedRequestContextKey
                    ) return;
                    if (settlement.kind === 'error') {
                        settlementHandledInsideAccount = true;
                        setStatus({ kind: 'error', serverId, accountId, poolId });
                        return;
                    }
                    if (settlement.result.kind === 'unavailable') {
                        const { reason, code } = settlement.result;
                        setStatus(reason === 'managed_preset_unavailable'
                            ? { kind: 'error', serverId, accountId, poolId }
                            : { kind: 'unavailable', serverId, accountId, poolId, reason, ...(code ? { code } : {}) });
                        return;
                    }

                    if (settlement.result.kind === 'start_preset') {
                        activeAttemptRef.current = null;
                        setStatus(options?.automatic ? { kind: 'idle' }
                            : { kind: 'start_preset', serverId, accountId, poolId, presetId: settlement.result.preset.id,
                                homeId: settlement.result.preset.homeId });
                        return;
                    }

                    const selection = onResolvedRef.current({
                        serverId,
                        poolId: settlement.result.poolId,
                        machineId: settlement.result.machineId,
                        ...(settlement.result.overfull ? { overfull: settlement.result.overfull } : {}),
                    });
                    if (selection instanceof Promise) resolved.pending = selection;
                    // Committing a choice can synchronously change the picker's scope.
                    else committed = finishSelection(selection);
                },
            });
            if (!resolved.pending) return committed;
            const selected = await resolved.pending;
            if (generationRef.current !== generation || latestRequestContextKeyRef.current !== capturedRequestContextKey) return false;
            return finishSelection(selected);
        } catch (error) {
            if (
                !settlementHandledInsideAccount
                && generationRef.current === generation
                && latestRequestContextKeyRef.current === capturedRequestContextKey
            ) {
                if (isActionAccountScopeChangedError(error)) {
                    activeAttemptRef.current = null;
                    setStatus({ kind: 'idle' });
                } else {
                    setStatus({ kind: 'error', serverId, accountId, poolId });
                }
            }
            return false;
        }
    }, [params.requestKey, placementKey]);

    return {
        status,
        selectPool,
        cancelPendingSelection,
    } as const;
}
