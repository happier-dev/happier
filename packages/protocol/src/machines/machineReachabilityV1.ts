import { isRpcMachineAdmissionUnavailableError, MACHINE_RPC_TIMEOUT_ERROR_CODE, MACHINE_RPC_UNREACHABLE_ERROR_CODE, readRpcErrorCode, RpcError, RPC_ERROR_CODES } from '../rpc/errors.js';

export { DEFAULT_MACHINE_PRESENCE_TIMEOUT_MS, MACHINE_HEARTBEAT_INTERVAL_MS } from './machinePresenceTiming.js';
export const DEFAULT_MACHINE_ONLINE_GRACE_MS = 60_000;

export type MachinePresenceV1 = Readonly<{
    active: boolean;
    activeAt?: number | null;
    revokedAt?: number | null;
    presenceProtocolVersion?: 1;
}>;

/** Home owns presence expiry independently of the daemon version. */
export function readMachinePresenceProtocolV1(machine: MachinePresenceV1): 1 | null {
    return machine.presenceProtocolVersion === 1 ? 1 : null;
}

/**
 * An explicit current Home presence answer can skip a Machine RPC.
 * Missing presence and predecessor rows leave the transport to resolve the target.
 */
export function isMachineReportedOfflineV1(machine: Readonly<{
    active?: unknown;
    presenceProtocolVersion?: unknown;
    revokedAt?: unknown;
    replacedByMachineId?: unknown;
}>): boolean {
    return machine.presenceProtocolVersion === 1 && machine.active === false
        && !machine.revokedAt && !machine.replacedByMachineId;
}

/** Use an exact Home row. Legacy rows without an authoritative presence fact proceed to transport. */
export function assertMachineNotReportedOfflineV1(machine: Parameters<typeof isMachineReportedOfflineV1>[0]): void {
    if (isMachineReportedOfflineV1(machine)) throw new RpcError('Machine offline', 'machine_offline');
}

/** Homes without the presence fact retain the incumbent heartbeat grace. */
export function isMachineOnlineV1(machine: MachinePresenceV1, nowMs = Date.now(), graceMs = DEFAULT_MACHINE_ONLINE_GRACE_MS): boolean {
    if (typeof machine.revokedAt === 'number' && Number.isFinite(machine.revokedAt) && machine.revokedAt > 0) return false;
    if (readMachinePresenceProtocolV1(machine) === 1 || graceMs <= 0) return machine.active === true;
    const activeAt = machine.activeAt;
    if (typeof activeAt !== 'number' || !Number.isFinite(activeAt) || activeAt === 0) return machine.active === true;
    return Math.max(0, nowMs - activeAt) <= graceMs;
}

/** The same owner supplies legacy refresh boundaries; Home-owned presence does not expire in clients. */
export function readMachinePresenceNextRefreshAtMsV1(machine: MachinePresenceV1, nowMs: number,
    graceMs = DEFAULT_MACHINE_ONLINE_GRACE_MS): number | null {
    if (readMachinePresenceProtocolV1(machine) === 1 || graceMs <= 0 || !isMachineOnlineV1(machine, nowMs, graceMs)) return null;
    const activeAt = machine.activeAt;
    if (typeof activeAt !== 'number' || !Number.isFinite(activeAt) || activeAt === 0) return null;
    const expiresAtMs = activeAt + graceMs + 1;
    return expiresAtMs > nowMs ? expiresAtMs : null;
}

export function isMachineReachableV1(input: Readonly<{
    machine: MachinePresenceV1;
    nowMs?: number;
    graceMs?: number;
    requestOutcome?: 'succeeded' | 'failed' | null;
}>): boolean {
    return isMachineOnlineV1(input.machine, input.nowMs, input.graceMs)
        && input.requestOutcome !== 'failed';
}

/**
 * An explicit target-unavailable verdict or Machine admission availability refusal is a request-reachability
 * failure. A missing method, a deadline or an access refusal says nothing about the Machine as a whole.
 * UI and CLI readers feed this verdict to `isMachineReachableV1`.
 */
export function isMachineRequestReachabilityFailureV1(error: unknown): boolean {
    return readMachineRequestReachabilityFailureCodeV1(error) !== undefined;
}

/** A finite transfer can lose its carrier or deadline without changing the Machine's presence. */
export function isMachineTransferReachabilityFailureCodeV1(code: string | undefined): boolean {
    return code === MACHINE_RPC_TIMEOUT_ERROR_CODE || code === MACHINE_RPC_UNREACHABLE_ERROR_CODE
        || code === 'server_unreachable' || code === 'home_unreachable' || code === 'endpoint_offline';
}

export const MACHINE_REQUEST_REACHABILITY_FAILURE_CODES_V1 = ['target_unavailable', 'machine_unavailable', 'machine_offline'] as const;
export type MachineRequestReachabilityFailureCodeV1 = typeof MACHINE_REQUEST_REACHABILITY_FAILURE_CODES_V1[number];

function isReachabilityCode(value: string | undefined): value is MachineRequestReachabilityFailureCodeV1 {
    return MACHINE_REQUEST_REACHABILITY_FAILURE_CODES_V1.some(code => code === value);
}

export function readMachineRequestReachabilityFailureCodeV1(error: unknown): MachineRequestReachabilityFailureCodeV1 | undefined {
    const rpcErrorCode = readRpcErrorCode(error);
    if (rpcErrorCode === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE) return undefined;
    if (isReachabilityCode(rpcErrorCode)) return rpcErrorCode;
    if (isRpcMachineAdmissionUnavailableError(error)) return 'machine_unavailable';
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code ?? '') : undefined;
    return isReachabilityCode(code) ? code : undefined;
}
