import { isRpcMachineAdmissionUnavailableError, isRpcMethodNotFoundError, readRpcErrorCode, RpcError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectMachineActionRpcFailure as projectPublicMachineFailure, readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED } from '@happier-dev/protocol/account/encryptionMode';
import type { MachineOperationProtocolCapabilitiesV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { DEMO_UNAVAILABLE, isDemoUnavailable } from '@/sync/runtime/demoUnavailable';

/** The one command that confirms an Account encryption change on a Machine. */
export const KEEP_ENCRYPTION_KEYS_COMMAND = 'happier auth keep-encryption-keys';

const accountModeRecovery = {
    kind: 'needs_recovery',
    reason: ACCOUNT_MODE_DOWNGRADE_UNVERIFIED,
    step: 'keep_encryption_keys_and_reconnect',
} as const;

export type MachineEnrollmentRecovery = typeof accountModeRecovery;

/** Absent means the daemon has not published an observation; null supersedes held RPC failures. */
export function readMachineEnrollmentRecovery(capabilities: MachineOperationProtocolCapabilitiesV1 | null | undefined): MachineEnrollmentRecovery | null | undefined {
    const recovery = capabilities?.enrollmentRecovery;
    return recovery === ACCOUNT_MODE_DOWNGRADE_UNVERIFIED ? accountModeRecovery : recovery;
}

export type MachineDaemonRpcFailure = Readonly<{
    ok: false;
    reason: 'older_happier' | 'request_failed' | 'invalid_response';
    recovery?: MachineEnrollmentRecovery;
}> & Partial<Omit<ActionExecuteFailure, 'ok' | 'error'>>;

/** Decode both returned Machine refusals and the RPC transport's thrown carrier. */
export function readMachineDaemonRpcFailureEnvelope(value: unknown): ActionExecuteFailure | null {
    if (!value || typeof value !== 'object' || ('ok' in value && value.ok === true)) return null;
    const returnedFailure = readActionFailureEnvelope(value, { treatReturnedErrorEnvelopeAsFailure: true });
    if (returnedFailure) return returnedFailure;
    const errorCode = readRpcErrorCode(value) ?? (isDemoUnavailable(value) ? DEMO_UNAVAILABLE : undefined);
    return errorCode ? readActionFailureEnvelope({
        ...value, ok: false, errorCode, ...(value instanceof Error ? { message: value.message } : {}),
    }) : null;
}

/** One public Machine-to-Action projection; private read surfaces keep their own result. */
export function projectMachineActionRpcFailure(value: unknown): ActionExecuteFailure | null {
    const failure = readMachineDaemonRpcFailureEnvelope(value);
    if (!failure) return null;
    return projectPublicMachineFailure(failure);
}

/** Preserve the protocol's safe diagnostics once, for every Machine read surface. */
export function projectMachineDaemonRpcFailure(error: unknown): MachineDaemonRpcFailure {
    const failure = readMachineDaemonRpcFailureEnvelope(error);
    // Machine read projections carry diagnostics; transport messages can contain private paths.
    const { error: _transportMessage, ...diagnostics } = failure ?? { error: undefined };
    return { ...diagnostics, ok: false, reason: isMachineDaemonRpcUnsupportedError(error) ? 'older_happier'
        : failure?.errorCode === 'invalid_action_output' ? 'invalid_response' : 'request_failed',
        ...(failure?.errorCode === ACCOUNT_MODE_DOWNGRADE_UNVERIFIED ? { recovery: accountModeRecovery } : {}) };
}

/** Home or daemon must affirm method absence; routing/discovery unavailability is temporary. */
export function isMachineDaemonRpcUnsupportedError(error: unknown): boolean {
    return isRpcMethodNotFoundError(error);
}

/** Machine read access and authentication refusals revoke any held disclosure. */
export function classifyMachineReadAccessRefusal(failure: Readonly<{
    errorCode?: MachineDaemonRpcFailure['errorCode'];
    failureCause?: MachineDaemonRpcFailure['failureCause'];
}>):
    'access-denied' | 'authentication-required' | 'machine-unavailable' | null {
    switch (failure.errorCode) {
        case RPC_ERROR_CODES.FORBIDDEN:
            return isRpcMachineAdmissionUnavailableError(new RpcError('', failure.errorCode, failure.failureCause))
                ? 'machine-unavailable' : 'access-denied';
        case RPC_ERROR_CODES.MACHINE_REACH_DENIED:
            return 'access-denied';
        case RPC_ERROR_CODES.TEAM_AUTHENTICATION_REQUIRED:
            return 'authentication-required';
        default:
            return null;
    }
}
