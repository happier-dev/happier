/**
 * Capability probe operations (machine RPC)
 */

import { isPlainObject } from './_shared';
import { readActionFailureCauseV1, type ActionExecuteFailure, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { RPC_METHODS, isRpcMethodNotFoundResult } from '@happier-dev/protocol/rpc';
import { isRpcMethodNotFoundError, MACHINE_RPC_UNREACHABLE_ERROR_CODE, readMachineRpcFailureReply, readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import {
    parseCapabilitiesDescribeResponse,
    parseCapabilitiesDetectResponse,
    parseCapabilitiesInvokeResponse,
    type CapabilitiesDescribeResponse,
    type CapabilitiesDetectRequest,
    type CapabilitiesDetectResponse,
    type CapabilitiesInvokeRequest,
    type CapabilitiesInvokeResponse,
} from '../api/capabilities/capabilitiesProtocol';
import { createMachineRpcReadAdmission } from '@/sync/runtime/orchestration/serverScopedRpc/machineRpcReadAdmission';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { ScopedRpcSocketConnectionTimeoutError } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool';
import { ServerFetchAbortedForServerSwitchError } from '@/sync/http/client';
import { readRpcRequestDisposition, type RpcRequestDisposition } from '@happier-dev/sync-client';
import { readCapabilityInvokeFailure, type CapabilityInvokeFailure } from '@happier-dev/protocol/capabilities';
import { readServerUnreachableFetchCode } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { isMachineStoppedAnsweringError } from '@/sync/runtime/orchestration/serverScopedRpc/machineRpcTimeoutError';
import { getMachineContributionRegistryProjectionRevision } from './machineContributionRegistryProjectionRevision';

export type {
    CapabilitiesDescribeResponse,
    CapabilitiesDetectRequest,
    CapabilitiesDetectResponse,
    CapabilitiesInvokeRequest,
    CapabilitiesInvokeResponse,
} from '../api/capabilities/capabilitiesProtocol';

function canonicalJsonValue(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(canonicalJsonValue);
    if (!isPlainObject(value)) return value;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
        const child = value[key];
        if (child !== undefined) sorted[key] = canonicalJsonValue(child);
    }
    return sorted;
}

/**
 * Identical probes share one pending answer only while the Machine's registry stays the same: an answer
 * asked before an Agent was installed or the daemon restarted never settles a check asked after it.
 */
function capabilityReadAdmission(method: string, machineId: string, serverId: string | null | undefined, request?: unknown) {
    return createMachineRpcReadAdmission([method, machineId,
        getMachineContributionRegistryProjectionRevision({ machineId, serverId: serverId ?? null }), canonicalJsonValue(request ?? null)]);
}

type CapabilityProbeError = Readonly<{
    name?: string;
    rpcErrorCode?: string;
    failureCause?: ActionFailureCauseV1;
    connectionPhase?: ScopedRpcSocketConnectionTimeoutError['connectionPhase'];
}>;

function describeCapabilityProbeError(error: unknown): CapabilityProbeError {
    const refusal = readActionFailureEnvelope(error);
    const rpcErrorCode = readRpcErrorCode(error) ?? refusal?.errorCode;
    const failureCause = error !== null && typeof error === 'object' && 'failureCause' in error
        ? readActionFailureCauseV1(error.failureCause) : undefined;
    // Retain classification without transport messages, request configuration,
    // credentials or stacks. The pool alone identifies its connection phase.
    return {
        ...(error instanceof Error ? { name: error.name } : {}),
        ...(rpcErrorCode ? { rpcErrorCode } : {}),
        ...(failureCause ? { failureCause } : {}),
        ...(error instanceof ScopedRpcSocketConnectionTimeoutError ? { connectionPhase: error.connectionPhase } : {}),
    };
}

export type MachineCapabilitiesDescribeResult =
    | { supported: true; response: CapabilitiesDescribeResponse }
    | { supported: false; reason: 'not-supported' | 'error' | 'server-switch-abort'; error?: CapabilityProbeError; lost?: true };

export async function machineCapabilitiesDescribe(
    machineId: string,
    options?: { serverId?: string | null; accountId?: string | null; signal?: AbortSignal },
): Promise<MachineCapabilitiesDescribeResult> {
    try {
        const result = await machineRpcWithServerScope<unknown, {}>({
            machineId,
            method: RPC_METHODS.CAPABILITIES_DESCRIBE,
            payload: {},
            serverId: options?.serverId,
            accountId: options?.accountId,
            signal: options?.signal,
            readAdmission: capabilityReadAdmission(RPC_METHODS.CAPABILITIES_DESCRIBE, machineId, options?.serverId),
        });
        if (isRpcMethodNotFoundResult(result)) return { supported: false, reason: 'not-supported' };
        if (isPlainObject(result) && typeof result.error === 'string') {
            return { supported: false, reason: 'error', error: describeCapabilityProbeError(readMachineRpcFailureReply(result) ?? result) };
        }
        const parsed = parseCapabilitiesDescribeResponse(result);
        if (!parsed) return { supported: false, reason: 'error' };
        return { supported: true, response: parsed };
    } catch (error) {
        if (error instanceof ServerFetchAbortedForServerSwitchError) {
            return { supported: false, reason: 'server-switch-abort' };
        }
        const diagnostic = describeCapabilityProbeError(error);
        const lost = !options?.signal?.aborted && !diagnostic.failureCause?.httpStatus
            && (isMachineStoppedAnsweringError(error) || readServerUnreachableFetchCode(error)
                || diagnostic.rpcErrorCode === MACHINE_RPC_UNREACHABLE_ERROR_CODE);
        return { supported: false, reason: 'error', error: diagnostic, ...(lost ? { lost: true } : {}) };
    }
}

export type MachineCapabilitiesDetectResult =
    | { supported: true; response: CapabilitiesDetectResponse }
    | { supported: false; reason: 'not-supported' | 'error' | 'server-switch-abort';
        error?: CapabilityProbeError };

export async function machineCapabilitiesDetect(
    machineId: string,
    request: CapabilitiesDetectRequest,
    options?: { timeoutMs?: number; serverId?: string | null; accountId?: string | null; signal?: AbortSignal },
): Promise<MachineCapabilitiesDetectResult> {
    try {
        const readAdmission = request.bypassCache === true
            ? undefined
            : capabilityReadAdmission(RPC_METHODS.CAPABILITIES_DETECT, machineId, options?.serverId, request);
        const result = await machineRpcWithServerScope<unknown, CapabilitiesDetectRequest>({
            machineId,
            method: RPC_METHODS.CAPABILITIES_DETECT,
            payload: request,
            serverId: options?.serverId,
            accountId: options?.accountId,
            ...(readAdmission ? { readAdmission } : {}),
            ...(typeof options?.timeoutMs === 'number'
                ? { timeoutMs: options.timeoutMs }
                : { operationTimeoutMs: null }),
            ...(options?.signal ? { signal: options.signal } : {}),
        });

        if (isRpcMethodNotFoundResult(result)) return { supported: false, reason: 'not-supported' };
        if (isPlainObject(result) && typeof result.error === 'string') {
            return { supported: false, reason: 'error' };
        }

        const parsed = parseCapabilitiesDetectResponse(result);
        if (!parsed) return { supported: false, reason: 'error' };
        return { supported: true, response: parsed };
    } catch (error) {
        if (error instanceof ServerFetchAbortedForServerSwitchError) {
            return { supported: false, reason: 'server-switch-abort' };
        }
        return { supported: false, reason: 'error', error: describeCapabilityProbeError(error) };
    }
}

export type MachineCapabilitiesInvokeResult =
    | { supported: true; response: CapabilitiesInvokeResponse }
    | { supported: false; reason: 'not-supported' | 'error' | 'outcomeUnknown'; errorCode?: string; retryable?: boolean;
        failureCause?: CapabilityInvokeFailure['failureCause']; actionFailure?: ActionExecuteFailure; requestDisposition?: RpcRequestDisposition };

export async function machineCapabilitiesInvoke(
    machineId: string,
    request: CapabilitiesInvokeRequest,
    options?: { timeoutMs?: number | null; operationTimeoutMs?: null; serverId?: string | null; accountId?: string | null; signal?: AbortSignal },
): Promise<MachineCapabilitiesInvokeResult> {
    // CLI preflight owns native preparation, inspection and cleanup. The
    // transport timeout still bounds setup, but must not abandon its reply.
    const preflightOwnsOperation = request.id.startsWith('cli.') && (
        request.method === 'probeModels' || request.method === 'probeModes'
        || request.method === 'probeConfigOptions' || request.method === 'probeCatalogs'
        || request.method === 'probePassiveRealtimeSetup'
    );
    try {
        const bypassCache = isPlainObject(request.params) && request.params.bypassCache === true;
        const readAdmission = preflightOwnsOperation && !bypassCache
            ? capabilityReadAdmission(RPC_METHODS.CAPABILITIES_INVOKE, machineId, options?.serverId, request)
            : undefined;
        const result = await machineRpcWithServerScope<unknown, CapabilitiesInvokeRequest>({
            machineId,
            method: RPC_METHODS.CAPABILITIES_INVOKE,
            payload: request,
            serverId: options?.serverId,
            accountId: options?.accountId,
            ...(readAdmission ? { readAdmission } : {}),
            ...(options?.signal ? { signal: options.signal } : {}),
            ...(typeof options?.timeoutMs === 'number'
                ? { timeoutMs: options.timeoutMs }
                : { operationTimeoutMs: null }),
            ...(preflightOwnsOperation || options?.operationTimeoutMs === null ? { operationTimeoutMs: null } : {}),
        });

        const actionFailure = readActionFailureEnvelope(result);
        if (isRpcMethodNotFoundResult(result)) return {
            supported: false, reason: 'not-supported', ...(actionFailure ? { actionFailure } : {}),
        };
        if (actionFailure || (isPlainObject(result) && typeof result.error === 'string')) return {
            supported: false, reason: 'error', ...readCapabilityInvokeFailure(result),
            ...(actionFailure ? { actionFailure } : {}),
        };

        const parsed = parseCapabilitiesInvokeResponse(result);
        if (!parsed) return { supported: false, reason: 'error' };
        return { supported: true, response: parsed };
    } catch (error) {
        if (options?.signal?.aborted) throw error;
        const actionFailure = readActionFailureEnvelope(error);
        if (isRpcMethodNotFoundError(error)) return {
            supported: false, reason: 'not-supported', ...(actionFailure ? { actionFailure } : {}),
        };
        const requestDisposition = readRpcRequestDisposition(error);
        return { supported: false, reason: preflightOwnsOperation && requestDisposition === 'outcomeUnknown' ? 'outcomeUnknown' : 'error',
            ...readCapabilityInvokeFailure(error),
            ...(actionFailure ? { actionFailure } : {}),
            ...(requestDisposition ? { requestDisposition } : {}) };
    }
}

/**
 * Stop the daemon on a specific machine
 */
