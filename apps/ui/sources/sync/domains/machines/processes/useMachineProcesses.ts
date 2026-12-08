import * as React from 'react';
import { EMPTY_MACHINE_PROCESSES_STATE, machineProcessesStore } from './machineProcessesStore';
import type { MachineProcessesKey } from './machineProcessesRpc';
import { useMachineDaemonReadTarget, useMachineDaemonRevisionObserver } from '../useMachineDaemonReadTarget';
import { retryServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';

export function useMachineProcesses(input: Omit<MachineProcessesKey, 'accountId'> & Readonly<{ enabled?: boolean; active?: boolean; online?: boolean | null }>) {
    const target = useMachineDaemonReadTarget({ ...input, observeDaemonStateVersion: false });
    const binding = target.accountBinding;
    const accountId = target.key.expectedAccountId ?? undefined;
    const active = target.enabled && input.active !== false;
    const key = React.useMemo(() => ({ machineId: input.machineId, serverId: target.key.serverId,
        scope: input.scope, view: input.view, accountId, ...(input.detailToken ? { detailToken: input.detailToken } : {}) }),
    [input.machineId, target.key.serverId, input.scope, input.view, input.detailToken, accountId]);
    const subscribe = React.useCallback((listener: () => void) => machineProcessesStore.observe(key, listener), [key]);
    const getSnapshot = React.useCallback(() => accountId ? machineProcessesStore.getState(key) : EMPTY_MACHINE_PROCESSES_STATE, [accountId, key]);
    const state = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    useMachineDaemonRevisionObserver(target.key, React.useCallback(version => {
        machineProcessesStore.daemonStateChanged(key, version);
    }, [key]));
    React.useEffect(() => {
        if (!active || !binding) return;
        const release = machineProcessesStore.demand(key);
        const retirement = binding.onRetire(release);
        return () => { retirement.dispose(); release(); };
    }, [active, binding, key]);
    const { credentialResolution, offline } = target;
    const retry = React.useCallback(() => {
        if (active) machineProcessesStore.retry(key);
        else if (credentialResolution === 'unavailable' && key.serverId) retryServerCredentialAccountScope(key.serverId);
    }, [active, credentialResolution, key]);
    return React.useMemo(() => {
        const view = { active, paused: !active, retry, accountBinding: binding };
        if (!state.answer && offline) return { ...state, ...view, status: 'unavailable' as const };
        if (!state.answer && credentialResolution !== 'resolving' && credentialResolution !== 'bound') {
            return { ...state, ...view, status: 'error' as const,
                failure: { ok: false as const, reason: 'request_failed' as const, errorCode: credentialResolution } };
        }
        return { ...state, ...view };
    }, [active, binding, credentialResolution, offline, retry, state]);
}
