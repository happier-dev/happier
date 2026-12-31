import * as React from 'react';
import type { MachineGuardPolicyV1 } from '@happier-dev/protocol/machines/guard/guardPolicyV1';

import { useMachineDaemonReadTarget, useMachineDaemonReadTargets, type MachineDaemonReadTargetInput } from '../useMachineDaemonReadTarget';
import { useMachineResourcesPolicy, type MachineResourcesPolicyState } from '../resources/useMachineResourcesPolicy';
import { guardActivitySessionIds, guardViewSessionIds, nameGuardActivityList, nameGuardView, useGuardSessionNames } from './guardSessionNames';
import type { MachineGuardActivityQuery } from './machineGuardRpc';
import { machineGuardStore, type MachineGuardActivityKey, type MachineGuardActivityState, type MachineGuardViewState } from './machineGuardStore';

export type MachineGuardViewHookResult = MachineGuardViewState & Readonly<{
    /** Synced configuration and accepted mutation receipts: intent, not execution evidence. */
    settings: MachineResourcesPolicyState;
    /** Controls use settings first; a held view supplies last-known rules only when settings are unavailable. */
    settingsPolicy: MachineGuardPolicyV1 | null;
    /** Only the daemon view proves operational On/Off, at receivedAtMs; no answer is unknown. */
    on: boolean | null;
    offline: boolean;
    retry: () => void;
    /** After a person's own change (Undo, Keep running): read again now instead of waiting for the watch. */
    refresh: () => void;
}>;

/** Guard is on when any of its automatic rules is enabled. */
export function isMachineGuardOn(policy: MachineGuardPolicyV1): boolean {
    return policy.memoryGuard.enabled || policy.idleSessions.enabled || policy.idleTerminals.enabled || policy.leftBehind.mode !== 'off';
}

function useMachineGuardViewRead(input: MachineDaemonReadTargetInput) {
    const target = useMachineDaemonReadTarget({ ...input, observeDaemonStateVersion: false });
    const { key, enabled } = target;
    const subscribe = React.useCallback((listener: () => void) => machineGuardStore.observeView(key, listener), [key]);
    React.useEffect(() => {
        if (!enabled) return;
        return machineGuardStore.demandView(key);
    }, [enabled, key]);
    return { key, enabled, offline: target.offline, subscribe };
}

function guardSettingsPolicy(policy: MachineResourcesPolicyState['policy'], view: MachineGuardViewState['view']) {
    return policy?.guard ?? view?.policy ?? null;
}

/** Whether this machine is set to stay awake and its live Guard view reports a hold. */
export function useMachineStaysAwake(input: MachineDaemonReadTargetInput): boolean {
    const { key, enabled, subscribe } = useMachineGuardViewRead(input);
    const { policy } = useMachineResourcesPolicy({ serverId: key.serverId, machineId: key.machineId });
    const getSnapshot = React.useCallback(() => {
        if (!enabled) return false;
        const state = machineGuardStore.getView(key);
        return state.status === 'ready' && state.view?.keepAwake?.holding === true
            && guardSettingsPolicy(policy, state.view)?.keepAwake === 'on';
    }, [enabled, key, policy]);
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** The machine's Guard view, live while shown (one parked watch shared by every surface showing it). */
export function useMachineGuardView(input: MachineDaemonReadTargetInput): MachineGuardViewHookResult {
    const { key, enabled, offline, subscribe } = useMachineGuardViewRead(input);
    const settings = useMachineResourcesPolicy({ serverId: key.serverId, machineId: key.machineId });
    const getSnapshot = React.useCallback(() => machineGuardStore.getView(key), [key]);
    const state = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const retry = React.useCallback(() => machineGuardStore.retryView(key), [key]);
    const refresh = React.useCallback(() => machineGuardStore.refreshMachine(key), [key]);
    const names = useGuardSessionNames(key.serverId, guardViewSessionIds(state.view));
    const view = React.useMemo(() => (state.view ? nameGuardView(state.view, names) : null), [state.view, names]);
    return React.useMemo(() => ({ ...state, view, settings, settingsPolicy: guardSettingsPolicy(settings.policy, state.view),
        on: state.view ? isMachineGuardOn(state.view.policy) : null,
        pending: enabled && state.pending, offline, retry, refresh }), [state, view, settings, enabled, offline, retry, refresh]);
}

export type MachineGuardActivityHookResult = MachineGuardActivityState & Readonly<{ offline: boolean; retry: () => void }>;

/** One range and filter of the machine's Activity, read while shown and again when a new row lands. */
export function useMachineGuardActivity(input: MachineDaemonReadTargetInput & MachineGuardActivityQuery): MachineGuardActivityHookResult {
    const { key: machine, enabled, offline } = useMachineDaemonReadTarget(input);
    const key = React.useMemo(() => ({ ...machine, range: input.range, filter: input.filter }), [machine, input.range, input.filter]);
    const subscribe = React.useCallback((listener: () => void) => machineGuardStore.observeActivity(key, listener), [key]);
    const getSnapshot = React.useCallback(() => machineGuardStore.getActivity(key), [key]);
    const state = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    React.useEffect(() => {
        if (!enabled) return;
        return machineGuardStore.demandActivity(key);
    }, [enabled, key]);
    const retry = React.useCallback(() => machineGuardStore.retryActivity(key), [key]);
    const names = useGuardSessionNames(machine.serverId, guardActivitySessionIds(state.list));
    const list = React.useMemo(() => (state.list ? nameGuardActivityList(state.list, names) : null), [state.list, names]);
    return React.useMemo(() => ({ ...state, list, offline, retry }), [state, list, offline, retry]);
}

export type MachinesGuardActivityEntry = MachineGuardActivityHookResult & Readonly<{ machineId: string }>;

/**
 * Activity for several machines of one Home (rw AC "all machines"): Activity is daemon-owned per machine, so this
 * composes the same per-machine reads — each machine's own key, demand and Retry in the one Activity store — and
 * answers them together. There is no server aggregate and nothing is merged here.
 */
export function useMachinesGuardActivity(input: Readonly<{ serverId?: string | null; machineIds: readonly string[] } & MachineGuardActivityQuery>): readonly MachinesGuardActivityEntry[] {
    const targets = useMachineDaemonReadTargets({ serverId: input.serverId, machineIds: input.machineIds });
    // Keys follow the machines' read identities only. One machine's presence flip republishes `targets`;
    // it must not re-key, re-subscribe and re-read every other machine of the fleet.
    const keysId = JSON.stringify(targets.map(target => ({ ...target.key, range: input.range, filter: input.filter })));
    const keys = React.useMemo(() => JSON.parse(keysId) as MachineGuardActivityKey[], [keysId]);
    const enabledId = JSON.stringify(targets.map(target => target.enabled));
    const subscribe = React.useCallback((listener: () => void) => {
        const releases = keys.map(key => machineGuardStore.observeActivity(key, listener));
        return () => { for (const release of releases) release(); };
    }, [keys]);
    // One snapshot array per change: reused while every machine's own state is the same reference.
    const last = React.useRef<readonly MachineGuardActivityState[]>([]);
    const getSnapshot = React.useCallback(() => {
        const next = keys.map(key => machineGuardStore.getActivity(key));
        const previous = last.current;
        if (previous.length === next.length && next.every((state, index) => state === previous[index])) return previous;
        last.current = next;
        return next;
    }, [keys]);
    const states = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    // Demand per machine: a machine that turns unreadable releases only its own read; the others keep theirs.
    const [demands] = React.useState(() => ({ current: new Map<string, () => void>() }));
    React.useEffect(() => {
        const enabled = JSON.parse(enabledId) as boolean[];
        const wanted = new Map(keys.flatMap((key, index) => (enabled[index] ? [[JSON.stringify(key), key] as const] : [])));
        for (const [id, release] of demands.current) if (!wanted.has(id)) { release(); demands.current.delete(id); }
        for (const [id, key] of wanted) if (!demands.current.has(id)) demands.current.set(id, machineGuardStore.demandActivity(key));
    }, [enabledId, keys]);
    React.useEffect(() => () => {
        for (const release of demands.current.values()) release();
        demands.current.clear();
    }, []);
    const names = useGuardSessionNames(input.serverId, states.flatMap(state => guardActivitySessionIds(state.list)));
    const lists = React.useMemo(() => states.map(state => (state.list ? nameGuardActivityList(state.list, names) : null)), [states, names]);
    return React.useMemo(() => keys.map((key, index) => ({
        ...(states[index] ?? { status: 'loading' as const }),
        list: lists[index] ?? null,
        machineId: key.machineId,
        offline: targets[index]?.offline ?? false,
        retry: () => machineGuardStore.retryActivity(key),
    })), [keys, lists, states, targets]);
}
