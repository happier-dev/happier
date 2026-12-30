import { expect, it } from 'vitest';
import { createRpcCallError, RPC_ERROR_CODES, RpcError } from '@happier-dev/protocol/rpcErrors';

import { classifyMachineReadAccessRefusal, isMachineDaemonRpcUnsupportedError, projectMachineDaemonRpcFailure } from './machineDaemonRpcErrors';

it('preserves the refusal correlation and no-effect marker from an RPC exception', () => {
    const failureCause = { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'machine_unavailable', httpStatus: 403 } as const;
    const refusal = { errorCode: RPC_ERROR_CODES.FORBIDDEN, requestId: 'rpc-request', effectAttempted: false, failureCause };
    const thrown = Object.assign(new RpcError('Forbidden', refusal.errorCode, failureCause), {
        requestId: refusal.requestId, effectAttempted: refusal.effectAttempted,
    });
    expect(projectMachineDaemonRpcFailure(thrown)).toMatchObject({ ok: false, reason: 'request_failed', ...refusal });
});

it('requires affirmative method absence before a resource adapter may latch an unsupported daemon', () => {
    expect(isMachineDaemonRpcUnsupportedError(new RpcError('Method not found', RPC_ERROR_CODES.METHOD_NOT_FOUND))).toBe(true);
    // Home target discovery can fail while the same daemon remains connected with this handler.
    expect(isMachineDaemonRpcUnsupportedError(new RpcError('RPC method not available', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE))).toBe(false);
    expect(isMachineDaemonRpcUnsupportedError(new RpcError('Forbidden', RPC_ERROR_CODES.FORBIDDEN))).toBe(false);
    expect(isMachineDaemonRpcUnsupportedError(new Error('Socket disconnected'))).toBe(false);
});

it.each([
    [RPC_ERROR_CODES.FORBIDDEN, 403],
    ['target_unavailable', null],
] as const)('classifies a typed Machine admission refusal with outer code %s', (errorCode, httpStatus) => {
    const refusal = createRpcCallError({
        error: 'Machine unavailable',
        errorCode,
        effectAttempted: false,
        failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'machine_unavailable', httpStatus },
        machineAvailabilityDiagnostic: { reason: 'machine_stopped', requiredFact: 'machine_online', remedy: 'reconnect_machine' },
    });
    expect(classifyMachineReadAccessRefusal(projectMachineDaemonRpcFailure(refusal))).toBe('machine-unavailable');
});

it('keeps access denied and ordinary routing unavailability distinct from a typed Machine refusal', () => {
    const forbidden = createRpcCallError({ error: 'Forbidden', errorCode: RPC_ERROR_CODES.FORBIDDEN });
    const unavailable = createRpcCallError({ error: 'RPC target unavailable', errorCode: 'target_unavailable' });
    expect(classifyMachineReadAccessRefusal(projectMachineDaemonRpcFailure(forbidden))).toBe('access-denied');
    expect(classifyMachineReadAccessRefusal(projectMachineDaemonRpcFailure(unavailable))).toBeNull();
});
