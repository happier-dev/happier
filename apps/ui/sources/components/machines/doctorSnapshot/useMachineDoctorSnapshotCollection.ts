import * as React from 'react';

import {
    buildMachineDoctorSnapshotTargetKey,
    type MachineDoctorSnapshotTarget,
    type MachineDoctorSnapshotState,
    useMachineDoctorSnapshot,
} from './useMachineDoctorSnapshot';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';

export {
    buildMachineDoctorSnapshotTargetKey,
    type MachineDoctorSnapshotTarget,
} from './useMachineDoctorSnapshot';

export type UseMachineDoctorSnapshotCollectionInput = Readonly<{
    machineDoctorTargetsByKey?: ReadonlyMap<string, MachineDoctorSnapshotTarget>;
    prefetchMachineTargetKeys?: readonly string[];
    machineDoctorSnapshotTargets?: readonly MachineDoctorSnapshotTarget[];
    prefetchMachineDoctorSnapshotTargets?: readonly MachineDoctorSnapshotTarget[];
    machineRefs?: readonly MachineDoctorSnapshotTarget[];
    prefetchMachineRefs?: readonly MachineDoctorSnapshotTarget[];
    enabled?: boolean;
    timeoutMs?: number;
}>;

export type MachineDoctorSnapshotCollection = Readonly<{
    machineDoctorSnapshotByTargetKey: Record<string, MachineDoctorSnapshotState>;
    machineDoctorSnapshotByCollectionKey: Record<string, MachineDoctorSnapshotState>;
    getMachineDoctorSnapshotState: (target: MachineDoctorSnapshotTarget) => MachineDoctorSnapshotState | undefined;
    readMachineDoctorSnapshotState: (target: MachineDoctorSnapshotTarget) => MachineDoctorSnapshotState | null;
    seedCachedMachineDoctorSnapshots: () => void;
    fetchMachineDoctorSnapshotForTarget: (target: MachineDoctorSnapshotTarget) => Promise<void>;
    fetchMachineDoctorSnapshots: (targets: readonly MachineDoctorSnapshotTarget[]) => Promise<readonly (readonly [string, MachineDoctorSnapshotState])[]>;
}>;

function mergeSeededMachineDoctorSnapshots(
    previous: Record<string, MachineDoctorSnapshotState>,
    seeded: Readonly<Record<string, MachineDoctorSnapshotState>>,
): Record<string, MachineDoctorSnapshotState> {
    let nextState: Record<string, MachineDoctorSnapshotState> | null = null;

    for (const [targetKey, seededState] of Object.entries(seeded)) {
        if (seededState.status !== 'ready') {
            continue;
        }
        const previousState = previous[targetKey];
        let shouldReplace = false;
        if (!previousState || previousState.status !== 'ready') {
            shouldReplace = true;
        } else if (previousState.cachedAt < seededState.cachedAt) {
            shouldReplace = true;
        }
        if (!shouldReplace) {
            continue;
        }
        if (!nextState) {
            nextState = { ...previous };
        }
        nextState[targetKey] = seededState;
    }

    return nextState ?? previous;
}

function isSameMachineDoctorSnapshotState(
    left: MachineDoctorSnapshotState | undefined,
    right: MachineDoctorSnapshotState,
): boolean {
    if (!left || left.status !== right.status) {
        return false;
    }
    if (left.status === 'idle' || left.status === 'loading') {
        return true;
    }
    if (left.status === 'error' && right.status === 'error') {
        return left.detail === right.detail;
    }
    if (left.status === 'ready' && right.status === 'ready') {
        return left.cachedAt === right.cachedAt
            && left.source === right.source
            && left.snapshot === right.snapshot;
    }
    return false;
}

function markMachineDoctorSnapshotsLoading(
    previous: Record<string, MachineDoctorSnapshotState>,
    targetKeys: readonly string[],
): Record<string, MachineDoctorSnapshotState> {
    let nextState: Record<string, MachineDoctorSnapshotState> | null = null;

    for (const targetKey of targetKeys) {
        const previousState = previous[targetKey];
        if (previousState?.status === 'ready' || previousState?.status === 'loading') {
            continue;
        }
        if (!nextState) {
            nextState = { ...previous };
        }
        nextState[targetKey] = { status: 'loading' };
    }

    return nextState ?? previous;
}

function applyMachineDoctorSnapshotResults(
    previous: Record<string, MachineDoctorSnapshotState>,
    results: readonly (readonly [string, MachineDoctorSnapshotState])[],
): Record<string, MachineDoctorSnapshotState> {
    let nextState: Record<string, MachineDoctorSnapshotState> | null = null;

    for (const [targetKey, nextStatus] of results) {
        if (isSameMachineDoctorSnapshotState(previous[targetKey], nextStatus)) {
            continue;
        }
        if (!nextState) {
            nextState = { ...previous };
        }
        nextState[targetKey] = nextStatus;
    }

    return nextState ?? previous;
}

export function useMachineDoctorSnapshotCollection(input: UseMachineDoctorSnapshotCollectionInput): MachineDoctorSnapshotCollection {
    const {
        machineDoctorTargetsByKey,
        prefetchMachineTargetKeys,
        machineDoctorSnapshotTargets,
        prefetchMachineDoctorSnapshotTargets,
        machineRefs,
        prefetchMachineRefs,
        enabled = true,
        timeoutMs = 4_000,
    } = input;
    const resolvedMachineRefs = React.useMemo(() => {
        if (machineDoctorTargetsByKey) {
            return Array.from(machineDoctorTargetsByKey.entries()).map(([targetKey, target]) => ({
                ...target,
                key: targetKey,
            }));
        }
        return (machineDoctorSnapshotTargets ?? machineRefs ?? []).map((target) => ({
            ...target,
            key: buildMachineDoctorSnapshotTargetKey(target),
        }));
    }, [machineDoctorSnapshotTargets, machineDoctorTargetsByKey, machineRefs]);
    const resolvedPrefetchMachineRefs = React.useMemo(() => {
        if (machineDoctorTargetsByKey && prefetchMachineTargetKeys) {
            return prefetchMachineTargetKeys
                .map((targetKey) => {
                    const target = machineDoctorTargetsByKey.get(targetKey);
                    return target ? { ...target, key: targetKey } : null;
                })
                .filter((target): target is MachineDoctorSnapshotTarget & { key: string } => Boolean(target));
        }
        return (prefetchMachineDoctorSnapshotTargets ?? prefetchMachineRefs ?? []).map((target) => ({
            ...target,
            key: buildMachineDoctorSnapshotTargetKey(target),
        }));
    }, [machineDoctorTargetsByKey, prefetchMachineDoctorSnapshotTargets, prefetchMachineRefs, prefetchMachineTargetKeys]);

    const {
        seedMachineDoctorSnapshotState,
        fetchMachineDoctorSnapshot,
    } = useMachineDoctorSnapshot();

    const [machineDoctorSnapshotByTargetKey, setMachineDoctorSnapshotByTargetKey] = React.useState<Record<string, MachineDoctorSnapshotState>>(() => ({}));
    const snapshotByTargetKeyRef = React.useRef(machineDoctorSnapshotByTargetKey);
    snapshotByTargetKeyRef.current = machineDoctorSnapshotByTargetKey;
    const normalizedMachineRefs = React.useMemo(
        () => resolvedMachineRefs.map((target) => ({
            machineId: target.machineId,
            serverId: target.serverId,
            key: target.key ?? buildMachineDoctorSnapshotTargetKey(target),
        })),
        [resolvedMachineRefs],
    );
    const normalizedPrefetchMachineRefs = React.useMemo(
        () => resolvedPrefetchMachineRefs.map((target) => ({
            machineId: target.machineId,
            serverId: target.serverId,
            key: target.key ?? buildMachineDoctorSnapshotTargetKey(target),
        })),
        [resolvedPrefetchMachineRefs],
    );
    const machineTargetsRef = React.useRef(normalizedMachineRefs);
    machineTargetsRef.current = normalizedMachineRefs;

    const machineDoctorTargetsByKeyValue = React.useMemo(() => stableJsonStringify(
        normalizedMachineRefs
            .map((target) => [target.key, target.serverId, target.machineId])
            .sort(([left], [right]) => String(left).localeCompare(String(right))),
    ), [normalizedMachineRefs]);
    const prefetchMachineTargetKeysValue = React.useMemo(() => stableJsonStringify(
        normalizedPrefetchMachineRefs
            .map((target) => [target.key, target.serverId, target.machineId])
            .sort(([left], [right]) => String(left).localeCompare(String(right))),
    ), [normalizedPrefetchMachineRefs]);

    const seedCachedMachineDoctorSnapshots = React.useCallback(() => {
        const next = seedMachineDoctorSnapshotState(machineTargetsRef.current);
        if (mergeSeededMachineDoctorSnapshots(snapshotByTargetKeyRef.current, next) === snapshotByTargetKeyRef.current) {
            return;
        }
        setMachineDoctorSnapshotByTargetKey((prev) => mergeSeededMachineDoctorSnapshots(prev, next));
    }, [machineDoctorTargetsByKeyValue, seedMachineDoctorSnapshotState]);

    React.useEffect(() => {
        seedCachedMachineDoctorSnapshots();
    }, [seedCachedMachineDoctorSnapshots]);

    const getMachineDoctorSnapshotState = React.useCallback((target: MachineDoctorSnapshotTarget) => (
        machineDoctorSnapshotByTargetKey[buildMachineDoctorSnapshotTargetKey(target)]
    ), [machineDoctorSnapshotByTargetKey]);
    const readMachineDoctorSnapshotState = React.useCallback((target: MachineDoctorSnapshotTarget) => (
        machineDoctorSnapshotByTargetKey[buildMachineDoctorSnapshotTargetKey(target)] ?? null
    ), [machineDoctorSnapshotByTargetKey]);

    const fetchMachineDoctorSnapshots = React.useCallback(async (targets: readonly MachineDoctorSnapshotTarget[]) => {
        if (targets.length === 0) {
            return [];
        }
        const seenKeys = new Set<string>();
        const entries: Array<{ target: MachineDoctorSnapshotTarget; targetKey: string }> = [];
        for (const target of targets) {
            const targetKey = buildMachineDoctorSnapshotTargetKey(target);
            if (seenKeys.has(targetKey)) continue;
            seenKeys.add(targetKey);
            entries.push({ target, targetKey });
        }

        setMachineDoctorSnapshotByTargetKey((prev) => markMachineDoctorSnapshotsLoading(
            prev,
            entries.map((entry) => entry.targetKey),
        ));

        const results = new Array<readonly [string, MachineDoctorSnapshotState]>(entries.length);
        let next = 0;
        const workerCount = Math.min(4, entries.length);
        await Promise.all(Array.from({ length: workerCount }, async () => {
            for (;;) {
                const index = next++;
                if (index >= entries.length) return;
                const { target, targetKey } = entries[index]!;
                results[index] = [
                    targetKey,
                    await fetchMachineDoctorSnapshot({
                        machineId: target.machineId,
                        serverId: target.serverId,
                        timeoutMs,
                    }),
                ] as const;
            }
        }));

        setMachineDoctorSnapshotByTargetKey((prev) => applyMachineDoctorSnapshotResults(prev, results));
        return results;
    }, [fetchMachineDoctorSnapshot, timeoutMs]);

    const fetchMachineDoctorSnapshotForTarget = React.useCallback(async (target: MachineDoctorSnapshotTarget) => {
        await fetchMachineDoctorSnapshots([target]);
    }, [fetchMachineDoctorSnapshots]);

    React.useEffect(() => {
        if (!enabled || normalizedPrefetchMachineRefs.length === 0) return;
        void fetchMachineDoctorSnapshots(normalizedPrefetchMachineRefs);
    }, [enabled, fetchMachineDoctorSnapshots, prefetchMachineTargetKeysValue]);

    return {
        machineDoctorSnapshotByTargetKey,
        machineDoctorSnapshotByCollectionKey: machineDoctorSnapshotByTargetKey,
        getMachineDoctorSnapshotState,
        readMachineDoctorSnapshotState,
        seedCachedMachineDoctorSnapshots,
        fetchMachineDoctorSnapshotForTarget,
        fetchMachineDoctorSnapshots,
    };
}
