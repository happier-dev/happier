import * as React from 'react';
import { MachineAgentIsolationOwnStatusV1Schema, type MachineAgentIsolationOwnStatusV1 } from '@happier-dev/protocol/machines/agentIsolationV1';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useMachineField } from '@/sync/store/hooks';
import { resolveMachineDaemonReadServerId } from '@/sync/domains/machines/useMachineDaemonReadTarget';
import { isOwnMachine } from '@/sync/store/domains/machines/ownMachines';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { hasUnresolvedRequesterDirectories, isRequesterDirectoryLaunchPreparable, isRequesterDirectorySetupApplying } from '@/utils/sessions/machineDefaultDirectory';

/** Demand the existing requester read once per target or isolation update. No new native probe or polling. */
export function useMachineOwnIsolationStatus(input: Readonly<{
    machineId: string | null | undefined;
    machine: Machine | null | undefined;
    serverId?: string | null;
    enabled: boolean;
}>) {
    const serverId = resolveMachineDaemonReadServerId(input.serverId);
    const execution = useMountedActionExecution(serverId);
    const policy = useMachineField(input.machineId ?? '', 'metadata', 'agentIsolation', {
        serverId, enabled: input.enabled,
    });
    const daemonIsolation = useMachineField(input.machineId ?? '', 'daemonState', 'agentIsolation', {
        serverId, enabled: input.enabled,
    });
    const settledIsolation = daemonIsolation?.kind === 'applying' ? null : daemonIsolation;
    const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
    const key = JSON.stringify([execution.binding?.scope, execution.binding?.revision, input.machineId]);
    const [state, setState] = React.useState<Readonly<{
        key: string;
        status: MachineAgentIsolationOwnStatusV1 | null;
        loading: boolean;
        failed: boolean;
        failureCode?: string;
    }>>({ key, status: null, loading: false, failed: false });
    // Selection can resolve a prospective target before committing its directory.
    const readStatusResult = React.useCallback(async (machineId: string, signal?: AbortSignal) => {
        const result = await execution.execute('machines.agentIsolation.status', { machineId }, { signal });
        if (!result.ok) {
            const cause = result.failureCause;
            return { status: null, failureCode: cause && !('kind' in cause) ? cause.errorCode ?? result.errorCode : result.errorCode };
        }
        const parsed = MachineAgentIsolationOwnStatusV1Schema.safeParse(result.result);
        return { status: parsed.success ? parsed.data : null };
    }, [execution.execute]);
    const readStatus = React.useCallback(async (machineId: string, signal?: AbortSignal) =>
        (await readStatusResult(machineId, signal)).status, [readStatusResult]);
    React.useEffect(() => {
        if (!input.enabled || !input.machineId || !execution.ready) return;
        const controller = new AbortController();
        const current = () => !controller.signal.aborted && execution.isCurrent();
        setState({ key, status: null, loading: true, failed: false });
        void readStatusResult(input.machineId, controller.signal)
            .then(result => {
                if (!current()) return;
                setState({ key, ...result, loading: false, failed: result.status === null });
            }, () => {
                if (current()) setState({ key, status: null, loading: false, failed: true });
            });
        return () => controller.abort();
    }, [input.enabled, input.machineId, readStatusResult, execution.isCurrent, execution.ready, key, policy, settledIsolation, attempt]);
    const canRead = input.enabled && Boolean(input.machineId) && execution.ready;
    const current = canRead && state.key === key;
    const applying = current && isRequesterDirectorySetupApplying(state.status);
    const account = execution.binding?.scope;
    return { ownMachine: Boolean(account && input.machine && isOwnMachine(account, input.machine)), status: current ? state.status : null, loading: canRead && (!current || state.loading || applying),
        launchPreparable: current && isRequesterDirectoryLaunchPreparable(state.status),
        // A successful status read can still leave the requester's folders unavailable.
        failed: current && !applying && (state.failed || (state.status !== null
            && hasUnresolvedRequesterDirectories({ machine: input.machine, ownStatus: state.status }))), ...(current && state.failureCode ? { failureCode: state.failureCode } : {}), retry, readStatus, isCurrent: execution.isCurrent };
}
