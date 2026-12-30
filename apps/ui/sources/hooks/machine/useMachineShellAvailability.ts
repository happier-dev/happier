import * as React from 'react';
import { DaemonTerminalListResponseV1Schema, type DaemonTerminalListEntryV1, type DaemonTerminalShellAvailabilityV1 } from '@happier-dev/protocol/daemon/terminal';
import { readUnexpectedActionErrorDiagnosticV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useMachinePresenceSummary } from '@/components/sessions/model/useMachinePresenceSummary';
import { useSessionMachineDisplayTarget } from '@/components/sessions/model/useSessionMachineTarget';
import { readForeignMachineRole } from '@/sync/domains/machines/canManageMachine';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useMachineField, useServerScopedMachine } from '@/sync/store/hooks';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { isRecoverableTerminalRpcError, resolveTerminalAutoRetryDelayMs, safeTimeoutClear, safeTimeoutSet, TERMINAL_AUTO_RETRY_MAX_ATTEMPTS }
    from '@/components/sessions/terminal/terminalRpcRecovery';

export type MachineShellAvailabilityState = Readonly<{
    kind: 'loading' | 'available' | 'offline' | 'unsupported' | 'needsManage' | 'unavailable';
    cwd?: string;
}>;

export type MachineShellAvailability = Readonly<{
    availability: DaemonTerminalShellAvailabilityV1 | null;
    failure: ActionExecuteFailure | null;
    /** Every terminal the read listed: the Machine's, or a Session's own when one is named. */
    terminals: readonly DaemonTerminalListEntryV1[] | null;
    sessionTerminals: readonly DaemonTerminalListEntryV1[] | null;
    state: MachineShellAvailabilityState;
}>;

export function resolveMachineShellAvailabilityState(input: Readonly<{
    enabled: boolean;
    machineId: string | null | undefined;
    executionReady: boolean;
    reachability: 'reachable' | 'unreachable' | 'unknown';
    settled: boolean;
    unsupported: boolean;
    availability: DaemonTerminalShellAvailabilityV1 | null;
    failure: ActionExecuteFailure | null;
    sessionCensusReady?: boolean;
}>): MachineShellAvailabilityState {
    if (!input.enabled || !input.machineId) return { kind: 'loading' };
    if (input.reachability === 'unreachable') return { kind: 'offline' };
    if (!input.executionReady) return { kind: 'loading' };
    if (!input.settled) return { kind: 'loading' };
    if (input.availability?.ok === true) return { kind: 'available', cwd: input.availability.cwd };
    if (input.sessionCensusReady) return { kind: 'available' };
    if (input.unsupported) return { kind: 'unsupported' };
    if (input.failure?.errorCode === 'machine_manage_required') return { kind: 'needsManage' };
    return { kind: 'unavailable' };
}

/** The terminal owner decides Shell availability once per presented target and Account/policy. */
export function useMachineShellAvailability(input: Readonly<{
    serverId: string | null;
    sessionId?: string;
    machineId: string | null | undefined;
    enabled: boolean;
}>) {
    const execution = useMountedActionExecution(input.enabled ? input.serverId : null);
    const presence = useMachinePresenceSummary(input.serverId, input.enabled ? input.machineId : null);
    const policy = useMachineField(input.machineId ?? '', 'metadata', 'agentIsolation', {
        serverId: input.serverId, enabled: input.enabled,
    });
    const key = JSON.stringify([execution.binding?.scope, execution.binding?.revision, input.machineId, input.sessionId, policy]);
    const [state, setState] = React.useState<Readonly<{
        key: string;
        settled: boolean;
        unsupported: boolean;
        availability: DaemonTerminalShellAvailabilityV1 | null;
        failure?: ActionExecuteFailure;
        terminals?: readonly DaemonTerminalListEntryV1[];
    }>>({ key, settled: false, unsupported: false, availability: null });
    React.useEffect(() => {
        if (!input.enabled || !input.serverId || !input.machineId || !execution.ready) {
            setState({ key, settled: false, unsupported: false, availability: null });
            return;
        }
        const controller = new AbortController();
        const current = () => !controller.signal.aborted && execution.isCurrent();
        let retry: ReturnType<typeof setTimeout> | null = null;
        // A Machine that just came online answers a moment before its terminals do.
        const retryLater = (failure: unknown, attempt: number) => {
            if (attempt > TERMINAL_AUTO_RETRY_MAX_ATTEMPTS || !isRecoverableTerminalRpcError(failure)) return false;
            retry = safeTimeoutSet(() => read(attempt + 1), resolveTerminalAutoRetryDelayMs(attempt));
            return true;
        };
        const read = (attempt: number) => void execution.execute('machines.terminal.list', { serverId: input.serverId, machineId: input.machineId,
            ...(!input.sessionId ? { machineShell: true } : {}) }, { signal: controller.signal, defaultSessionId: input.sessionId })
            .then(result => {
                if (!current()) return;
                if (!result.ok) {
                    if (retryLater(result, attempt)) return;
                    setState({ key, settled: true, unsupported: false, availability: null, failure: result });
                    return;
                }
                const parsed = DaemonTerminalListResponseV1Schema.safeParse(result.result);
                if (!parsed.success) {
                    setState({ key, settled: true, unsupported: false, availability: null,
                        failure: { ok: false, errorCode: 'terminal_invalid_response', error: 'terminal_invalid_response' } });
                } else if (parsed.data.ok && input.sessionId) {
                    setState({ key, settled: true, unsupported: false, availability: null, terminals: parsed.data.terminals });
                } else if (parsed.data.ok) {
                    setState({ key, settled: true, unsupported: parsed.data.machineShell == null, availability: parsed.data.machineShell ?? null,
                        terminals: parsed.data.terminals });
                } else {
                    setState({ key, settled: true, unsupported: false, availability: parsed.data });
                }
            }, error => {
                if (!current()) return;
                if (retryLater(error, attempt)) return;
                const diagnostic = readUnexpectedActionErrorDiagnosticV1(error);
                const code = diagnostic.errorCode ?? 'action_failed';
                setState({ key, settled: true, unsupported: false, availability: null,
                    failure: { ok: false, errorCode: code, error: code, details: diagnostic } });
            });
        read(1);
        return () => { controller.abort(); safeTimeoutClear(retry); };
    }, [input.enabled, input.machineId, input.serverId, input.sessionId, execution.execute, execution.isCurrent, execution.ready, key]);
    const availability = input.enabled && execution.ready && state.key === key ? state.availability : null;
    const failure = input.enabled && execution.ready && state.key === key
        ? state.failure ?? (availability?.ok === false ? availability : null) : null;
    const terminals = input.enabled && execution.ready && state.key === key ? state.terminals ?? null : null;
    const sessionTerminals = input.sessionId ? terminals : null;
    return {
        availability,
        terminals,
        sessionTerminals,
        failure,
        state: resolveMachineShellAvailabilityState({ enabled: input.enabled, machineId: input.machineId,
            executionReady: execution.ready, reachability: presence.reachability, settled: input.enabled && execution.ready && state.key === key && state.settled,
            unsupported: state.unsupported, availability, failure, sessionCensusReady: sessionTerminals !== null }),
    } satisfies MachineShellAvailability;
}

/** The Session affordances consume the same receiver decision as the Shell list. */
export function useSessionShellAvailability(input: Readonly<{
    active: boolean;
    serverId: string | null;
    machineId: string | null;
    sessionId: string;
}>) {
    const { active, machineId, serverId, sessionId } = input;
    const hasRpcTarget = machineId !== null;
    // The retained binding identifies the owner’s sleeping Machine before it can answer RPCs.
    const displayTarget = useSessionMachineDisplayTarget(active && !hasRpcTarget ? sessionId : '', serverId);
    const { binding } = useServerCredentialAccountScopeBinding(active ? serverId : null);
    const accountId = binding?.scope.accountId;
    const selectAccess = React.useCallback((machine: Machine | null) => {
        if (!machine || (machine.access && !accountId)) return 'unknown';
        if (readForeignMachineRole(machine, accountId)) return hasRpcTarget ? machine.accessClass ?? 'unknown' : 'unknown';
        if (!hasRpcTarget && (!accountId || machine.isShared === true)) return 'unknown';
        return 'local';
    }, [accountId, hasRpcTarget]);
    const access = useServerScopedMachine(serverId, active ? machineId ?? displayTarget?.machineId : null, selectAccess);
    const availability = useMachineShellAvailability({ serverId, machineId, sessionId,
        enabled: active && Boolean(sessionId) && access === 'restricted' });
    return {
        canOpenNewShell: access === 'local' || access === 'full' || availability.state.kind === 'available',
        useSessionCensus: access === 'restricted' || access === 'unknown',
        availability,
    };
}
