import type { ManagedConnectionState } from '@happier-dev/connection-supervisor';
import {
    rejectUnavailableSessionInputV1,
    SESSION_INPUT_MACHINE_DISCONNECTED_PHASE_V1,
    type SessionInputEnqueueResultV1,
} from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import type { ApiMachineClient } from '@/api/apiMachine';
import { waitForObservation } from '@/api/client/accountEncryptionCurrentnessObservation';
import type { MachinePendingEnqueueRequest } from '@/api/machine/enqueueSessionPendingByMachine';
import { openSessionInputWaitDeadline } from '@/session/services/sessionInputWaitDeadline';
import { resolveSessionMessageAdmissionTimeoutMs } from '@/session/transport/shared/sessionTimeouts';

function canAwaitMachineConnection(state: ManagedConnectionState): boolean {
    return state.phase === 'connecting' || state.phase === 'offline';
}

/** The Runner can regain its Home connection before the daemon's Machine socket returns. */
export async function admitRunnerSessionInput(
    machine: ApiMachineClient | null,
    request: MachinePendingEnqueueRequest,
    signal?: AbortSignal,
): Promise<SessionInputEnqueueResultV1> {
    if (signal?.aborted) return { status: 'rejected', code: 'session_input_cancelled' };
    if (!machine) return rejectUnavailableSessionInputV1('session.input.daemon_control_machine_client');

    let state = machine.homeReadConnection.read();
    let timeoutMs: number | undefined;
    if (canAwaitMachineConnection(state)) {
        const deadlineMs = Date.now() + resolveSessionMessageAdmissionTimeoutMs();
        const wait = openSessionInputWaitDeadline(deadlineMs, signal);
        const connection = Promise.withResolvers<ManagedConnectionState>();
        const unsubscribe = machine.homeReadConnection.subscribe(next => {
            if (!canAwaitMachineConnection(next)) connection.resolve(next);
        });
        try {
            state = await waitForObservation(connection.promise, wait.signal);
        } catch (error) {
            if (!wait.signal.aborted) throw error;
        } finally {
            unsubscribe();
            wait.dispose();
        }
        // Reconnecting and waiting for the Home ACK spend the same admission budget.
        timeoutMs = deadlineMs - Date.now();
    }

    if (signal?.aborted) return { status: 'rejected', code: 'session_input_cancelled' };
    if (state.phase === 'auth_failed') return { status: 'rejected', code: 'session_input_unauthorized' };
    if (state.phase !== 'online' || (timeoutMs !== undefined && timeoutMs <= 0)) {
        return rejectUnavailableSessionInputV1(SESSION_INPUT_MACHINE_DISCONNECTED_PHASE_V1);
    }
    return await machine.enqueueSessionPendingByMachine(request, {
        ...(signal ? { signal } : {}),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
}
