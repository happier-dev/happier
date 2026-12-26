import * as React from 'react';
import type { DaemonExecutionRunEntry } from '@happier-dev/protocol/daemon/executionRuns';

import { machineExecutionRunsList } from '@/sync/ops/machineExecutionRuns';
import { retainKeyedRows, retainShallow } from '@/sync/domains/state/structuralSharing';
import { subscribeAttachedMachineRunCompletion, subscribeExecutionRunActivity } from '@/sync/runtime/executionRuns/executionRunActivityBus';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

export type MachineExecutionRunsState =
    | Readonly<{ status: 'idle' | 'loading' | 'loaded'; runs: readonly DaemonExecutionRunEntry[] }>
    | Readonly<{ status: 'error'; runs: readonly DaemonExecutionRunEntry[]; error: string; errorCode?: string }>;

export type MachineExecutionRunsInput = Readonly<{
    machineId: string;
    accountScope: ServerAccountScope | null;
    enabled: boolean;
    refreshKey?: unknown;
    accessRole?: string;
}>;

const EMPTY_RUNS: readonly DaemonExecutionRunEntry[] = Object.freeze([]);
const IDLE_STATE: MachineExecutionRunsState = Object.freeze({ status: 'idle', runs: EMPTY_RUNS });

/** The Machine's demanded daemon inventory. The daemon remains the Run authority. */
export function useMachineExecutionRuns(input: MachineExecutionRunsInput) {
    const serverId = input.accountScope?.serverId ?? null;
    const accountId = input.accountScope?.accountId ?? null;
    const identity = React.useMemo(() => ({ machineId: input.machineId, serverId, accountId, accessRole: input.accessRole }),
        [input.machineId, serverId, accountId, input.accessRole]);
    const [snapshot, setSnapshot] = React.useState<Readonly<{ identity: typeof identity; state: MachineExecutionRunsState }>>(
        () => ({ identity, state: IDLE_STATE }));
    const state = snapshot.identity === identity ? snapshot.state : IDLE_STATE;
    const [refreshVersion, refresh] = React.useReducer((version: number) => version + 1, 0);

    React.useEffect(() => {
        if (!input.enabled || !identity.machineId || !identity.serverId || !identity.accountId) return;
        return subscribeExecutionRunActivity({ machineId: identity.machineId, serverId: identity.serverId }, refresh);
    }, [identity, input.enabled]);

    React.useEffect(() => {
        if (!input.enabled || !identity.machineId || !identity.serverId || !identity.accountId) return;
        const controller = new AbortController();
        setSnapshot(previous => previous.identity === identity && previous.state.status !== 'idle' ? previous
            : { identity, state: { status: 'loading', runs: EMPTY_RUNS } });
        void machineExecutionRunsList(identity.machineId, {
            serverId: identity.serverId, accountId: identity.accountId, signal: controller.signal,
        }).then(result => {
            if (controller.signal.aborted) return;
            setSnapshot(previous => {
                const current = previous.identity === identity ? previous.state : IDLE_STATE;
                const next = retainShallow<MachineExecutionRunsState>(current, result.ok
                    ? { status: 'loaded', runs: retainKeyedRows(current.runs, result.runs, run => run.runId) }
                    : { status: 'error', runs: current.runs, error: result.error, errorCode: result.errorCode });
                return previous.identity === identity && next === previous.state ? previous : { identity, state: next };
            });
        });
        return () => {
            controller.abort();
            setSnapshot(previous => previous.identity === identity && previous.state.status === 'loading'
                ? { identity, state: IDLE_STATE } : previous);
        };
    }, [identity, input.enabled, input.refreshKey, refreshVersion]);

    const runningRuns = React.useMemo(() => state.runs.filter(run => run.status === 'running'), [state.runs]);
    React.useEffect(() => {
        if (!input.enabled || !identity.machineId || !identity.serverId || !identity.accountId) return;
        return subscribeAttachedMachineRunCompletion(identity.serverId, runningRuns, refresh);
    }, [identity, input.enabled, runningRuns]);

    return { state, runningRuns, refresh };
}
