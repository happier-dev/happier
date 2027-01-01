/**
 * Machine operations for remote procedure calls
 */

import type {
    BugReportMachineDiagnosticsSnapshot} from '@happier-dev/protocol/bugs/reports/machineDiagnostics';
import type {
    SpawnSessionNonceResolution,
} from '@happier-dev/protocol/sessions/spawnSessionNonce';
import { BugReportMachineDiagnosticsSnapshotSchema, MachineDoctorDiagnosticsSnapshotAnswerSchema, type BugReportDiagnosticsRequest, type BugReportLogSelection } from '@happier-dev/protocol/bugs/reports/machineDiagnostics';
import type { DoctorSnapshot } from '@happier-dev/protocol/diagnostics/doctorSnapshot';
import { MACHINE_RPC_POLL_INTERVAL_MS } from './machineRpcPollInterval';
import { normalizeSpawnSessionNonceResolution, settleSpawnSessionNonce } from '@happier-dev/protocol/sessions/spawnSessionNonce';
import { RPC_ERROR_CODES, RPC_METHODS, isRpcMethodNotFoundResult } from '@happier-dev/protocol/rpc';

import { clearCreatedSpawnAttemptCustodyForSession } from '../domains/session/spawn/spawnAttemptNonceStore';
import { readSpawnSessionRpcTimeoutMsFromEnv } from '../domains/session/spawn/spawnSessionRpcTimeout';
import { storage } from '../domains/state/storage';
import { isPlainObject } from './_shared';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { isMachineRpcTimeoutError, isRpcMethodNotFoundError, isSocketIoAckTimeoutError, readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { stopSessionViaDaemonMachineRpc } from './sessionStopStrategy';
import { getActiveServerAccountScope, selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { delayUnlessAborted } from '@/utils/timing/time';

export type MachineResolveSpawnSessionByNonceResult =
    | SpawnSessionNonceResolution
    | { status: 'transport_error' };

const DEFAULT_MACHINE_SPAWN_NONCE_RESOLUTION_POLL_INTERVAL_MS = MACHINE_RPC_POLL_INTERVAL_MS;

export async function completePendingMachineSpawnAttemptCustodyForSession(
    params: Readonly<{ sessionId: string; serverId?: string | null }>,
): Promise<boolean | null> {
    const sessionId = params.sessionId.trim();
    const state = storage.getState();
    const profileScope = state.profileScope;
    if (!sessionId || !profileScope) return null;
    const scope = {
        serverId: params.serverId?.trim() || profileScope.serverId,
        accountId: profileScope.accountId,
    };
    return await clearCreatedSpawnAttemptCustodyForSession({ scope, sessionId });
}

async function resolveSpawnSessionByNonceAttempt(
    params: Readonly<{
        machineId: string;
        spawnNonce: string;
        serverId?: string | null;
        timeoutMs?: number;
        signal?: AbortSignal;
    }>,
    preferLegacyMethod = false,
): Promise<Readonly<{ result: MachineResolveSpawnSessionByNonceResult; usedLegacyFallback: boolean }>> {
    const spawnNonce = params.spawnNonce.trim();
    if (!spawnNonce) return { result: { status: 'not_found' }, usedLegacyFallback: preferLegacyMethod };

    try {
        const callResolver = async (method: string) => await machineRpcWithServerScope<unknown, { spawnNonce: string }>({
            machineId: params.machineId,
            method,
            payload: { spawnNonce },
            serverId: params.serverId ?? null,
            timeoutMs: params.timeoutMs,
            ...(params.signal ? { signal: params.signal } : {}),
        });
        if (!preferLegacyMethod) {
            try {
                return {
                    result: normalizeSpawnSessionNonceResolution(
                        await callResolver(RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE_BY_NONCE),
                    ),
                    usedLegacyFallback: false,
                };
            } catch (error) {
                const rpcErrorCode = readRpcErrorCode(error);
                if (
                    rpcErrorCode !== RPC_ERROR_CODES.METHOD_NOT_AVAILABLE
                    && rpcErrorCode !== RPC_ERROR_CODES.METHOD_NOT_FOUND
                ) {
                    throw error;
                }
            }
        }
        const legacyResult = await callResolver(RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE);
        return {
            result: legacyResult === undefined
                ? { status: 'unsupported' }
                : normalizeSpawnSessionNonceResolution(legacyResult),
            usedLegacyFallback: true,
        };
    } catch (error) {
        const rpcErrorCode = readRpcErrorCode(error);
        if (
            rpcErrorCode === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE
            || rpcErrorCode === RPC_ERROR_CODES.METHOD_NOT_FOUND
        ) {
            return { result: { status: 'unsupported' }, usedLegacyFallback: true };
        }
        return { result: { status: 'transport_error' }, usedLegacyFallback: preferLegacyMethod };
    }
}

export async function machineResolveSpawnSessionByNonce(params: Readonly<{
    machineId: string;
    spawnNonce: string;
    serverId?: string | null;
    timeoutMs?: number;
    signal?: AbortSignal;
}>): Promise<MachineResolveSpawnSessionByNonceResult> {
    return (await resolveSpawnSessionByNonceAttempt(params, false)).result;
}

function normalizeMachineSpawnNonceRecoveryDuration(value: number | undefined, fallback: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return fallback;
    }
    return Math.max(0, Math.trunc(value));
}

function readDefaultMachineSpawnNonceResolutionTimeoutMs(): number {
    return readSpawnSessionRpcTimeoutMsFromEnv();
}

export async function machineResolveSpawnSessionByNonceUntilSettled(params: Readonly<{
    machineId: string;
    spawnNonce: string;
    serverId?: string | null;
    timeoutMs?: number;
    pollIntervalMs?: number;
    signal?: AbortSignal;
}>): Promise<MachineResolveSpawnSessionByNonceResult> {
    const timeoutMs = normalizeMachineSpawnNonceRecoveryDuration(
        params.timeoutMs,
        readDefaultMachineSpawnNonceResolutionTimeoutMs(),
    );
    const pollIntervalMs = normalizeMachineSpawnNonceRecoveryDuration(
        params.pollIntervalMs,
        DEFAULT_MACHINE_SPAWN_NONCE_RESOLUTION_POLL_INTERVAL_MS,
    );
    let lastResolutionWasTransportError = false;
    let preferLegacyMethod = false;
    const settled = await settleSpawnSessionNonce({
        spawnNonce: params.spawnNonce,
        signal: params.signal,
        resolve: async (_spawnNonce: string, remainingTimeoutMs: number) => {
            const attempt = await resolveSpawnSessionByNonceAttempt({
                ...params,
                timeoutMs: remainingTimeoutMs,
            }, preferLegacyMethod);
            if (attempt.usedLegacyFallback) preferLegacyMethod = true;
            const result = attempt.result;
            if (result.status === 'transport_error') {
                lastResolutionWasTransportError = true;
                return { status: 'pending' };
            }
            lastResolutionWasTransportError = false;
            return result;
        },
        timeoutMs,
        pollIntervalMs: Math.max(1, pollIntervalMs),
        sleep: async (ms: number) => {
            try {
                await delayUnlessAborted(ms, params.signal);
            } catch {
                // settleSpawnSessionNonce checks params.signal.aborted immediately on wakeup.
            }
        },
    });

    return settled.status === 'timeout'
        ? lastResolutionWasTransportError
            ? { status: 'transport_error' }
            : { status: 'pending' }
        : settled;
}

/**
 * Stop the daemon on a specific machine
 */
export async function machineStopDaemon(
    machineId: string,
    options?: Readonly<{ serverId?: string | null; signal?: AbortSignal }>,
): Promise<{ message: string }> {
    return await machineRpcWithServerScope<{ message: string }, {}>({
        machineId,
        method: RPC_METHODS.STOP_DAEMON,
        payload: {},
        serverId: options?.serverId ?? null,
        ...(options?.signal ? { signal: options.signal } : {}),
    });
}

export type MachineStopSessionResult =
    | { ok: true; status: 'stopped' | 'requested' }
    | { ok: false; error: string; errorCode?: string };

export type MachineBashRequest =
    | string
    | Readonly<{
        command?: string;
        argv?: readonly string[];
    }>;

/**
 * Stop an existing session process through the daemon supervising a specific machine.
 */
export async function machineStopSession(
    machineId: string,
    sessionId: string,
    options?: Readonly<{
        serverId?: string | null;
        /** The Account captured by the original Stop invocation. */
        scope?: ServerAccountScope;
        /** Withdraws the observer; after issuance only credential retirement cancels the physical wait. */
        signal?: AbortSignal;
    }>,
): Promise<MachineStopSessionResult> {
    const serverId = options?.scope?.serverId ?? options?.serverId ?? getActiveServerSnapshot().serverId;
    if (!serverId) return { ok: false, error: 'action_home_not_found', errorCode: 'action_home_not_found' };
    const result = await stopSessionViaDaemonMachineRpc({
        machineId, sessionId, serverId,
        ...(options?.scope ? { accountId: options.scope.accountId } : {}),
        ...(options?.signal ? { signal: options.signal } : {}),
    });
    if (result.type === 'stopped') return { ok: true, status: 'stopped' };
    if (result.type === 'requested') return { ok: true, status: 'requested' };
    return { ok: false, error: result.message, ...(result.errorCode ? { errorCode: result.errorCode } : {}) };
}

/**
 * Execute a bash command on a specific machine
 */
export async function machineBash(
    machineId: string,
    command: MachineBashRequest,
    cwd: string,
    options?: { serverId?: string | null; signal?: AbortSignal }
): Promise<{
    success: boolean;
    stdout: string;
    stderr: string;
    exitCode: number;
}> {
    try {
        const payload = typeof command === 'string' ? { command, cwd } : { ...command, cwd };
        const result = await machineRpcWithServerScope<{
            success: boolean;
            stdout: string;
            stderr: string;
            exitCode: number;
        }, {
            command?: string;
            argv?: readonly string[];
            cwd: string;
        }>({
            machineId,
            method: 'bash',
            payload,
            serverId: options?.serverId,
            ...(options?.signal ? { signal: options.signal } : {}),
        });
        return result;
    } catch (error) {
        return {
            success: false,
            stdout: '',
            stderr: error instanceof Error ? error.message : 'Unknown error',
            exitCode: -1
        };
    }
}

export type EnvPreviewSecretsPolicy = 'none' | 'redacted' | 'full';

export type PreviewEnvSensitivitySource = 'forced' | 'hinted' | 'none';

export interface PreviewEnvValue {
    value: string | null;
    isSet: boolean;
    isSensitive: boolean;
    isForcedSensitive: boolean;
    sensitivitySource: PreviewEnvSensitivitySource;
    display: 'full' | 'redacted' | 'hidden' | 'unset';
}

export interface PreviewEnvResponse {
    policy: EnvPreviewSecretsPolicy;
    values: Record<string, PreviewEnvValue>;
}

type PreviewEnvRequest = Readonly<{
    extraEnv?: Record<string, string>;
    sensitiveKeys?: string[];
}> & (
    | Readonly<{ keys: string[]; presenceOnlyKeys?: never }>
    | Readonly<{ keys?: never; presenceOnlyKeys: string[] }>
);

export type MachinePreviewEnvResult =
    | { supported: true; response: PreviewEnvResponse }
    | { supported: false }
    | { supported: null; errorCode?: string };

export type BugReportCollectDiagnosticsResult = BugReportMachineDiagnosticsSnapshot;

export type BugReportLogTailResult =
    | { ok: true; path: string; tail: string }
    | { ok: false; error: string };


/**
 * Preview environment variables exactly as the daemon will spawn them.
 *
 * This calls the daemon's `preview-env` RPC (if supported). The daemon computes:
 * - effective env = { ...daemon.process.env, ...expand(extraEnv) }
 * - applies `HAPPIER_ENV_PREVIEW_SECRETS` policy for sensitive variables
 *
 * A presence request sends an empty legacy key list so a daemon that ignores
 * the new field cannot return values. An empty reply leaves presence unknown.
 * For value previews, only an absent method permits legacy probing.
 */
export async function machinePreviewEnv(
    machineId: string,
    params: PreviewEnvRequest,
    options?: { serverId?: string | null; signal?: AbortSignal },
): Promise<MachinePreviewEnvResult> {
    const presenceOnly = params.presenceOnlyKeys !== undefined;
    const payload = presenceOnly ? { ...params, keys: [] } : params;
    try {
        const result = await machineRpcWithServerScope<unknown, typeof payload>({
            machineId,
            method: RPC_METHODS.PREVIEW_ENV,
            payload,
            serverId: options?.serverId,
            ...(options?.signal ? { signal: options.signal } : {}),
        });

        if (isRpcMethodNotFoundResult(result)) return { supported: false };
        if (isPlainObject(result) && typeof result.errorCode === 'string') {
            return { supported: null, errorCode: result.errorCode };
        }

        // Basic shape validation (be defensive for mixed daemon versions).
        if (
            !isPlainObject(result) || typeof result.error === 'string' || result.ok === false ||
            (result.policy !== 'none' && result.policy !== 'redacted' && result.policy !== 'full') ||
            !isPlainObject(result.values)
        ) {
            return { supported: null };
        }

        const rawValues = result.values as Record<string, unknown>;
        if (presenceOnly && Object.keys(rawValues).length === 0) return { supported: false };

        const values: Record<string, PreviewEnvValue> = {};
        for (const k in rawValues) {
            if (!Object.hasOwn(rawValues, k)) continue;
            const v = rawValues[k];
            if (presenceOnly && (!isPlainObject(v) || typeof v.isSet !== 'boolean' || v.value !== null)) continue;
            if (!isPlainObject(v)) {
                values[k] = {
                    value: null,
                    isSet: false,
                    isSensitive: false,
                    isForcedSensitive: false,
                    sensitivitySource: 'none',
                    display: 'unset',
                };
                continue;
            }

            const display = v.display;
            const safeDisplay =
                display === 'full' || display === 'redacted' || display === 'hidden' || display === 'unset'
                    ? display
                    : 'unset';

            const value = v.value;
            const safeValue = typeof value === 'string' ? value : null;

            const isSet = v.isSet;
            const safeIsSet = typeof isSet === 'boolean' ? isSet : safeValue !== null;

            const isSensitive = v.isSensitive;
            const safeIsSensitive = typeof isSensitive === 'boolean' ? isSensitive : false;

            // Back-compat for intermediate daemons: default to “not forced” if missing.
            const isForcedSensitive = v.isForcedSensitive;
            const safeIsForcedSensitive = typeof isForcedSensitive === 'boolean' ? isForcedSensitive : false;

            const sensitivitySource = v.sensitivitySource;
            const safeSensitivitySource: PreviewEnvSensitivitySource =
                sensitivitySource === 'forced' || sensitivitySource === 'hinted' || sensitivitySource === 'none'
                    ? sensitivitySource
                    : (safeIsSensitive ? 'hinted' : 'none');

            values[k] = {
                value: safeValue,
                isSet: safeIsSet,
                isSensitive: safeIsSensitive,
                isForcedSensitive: safeIsForcedSensitive,
                sensitivitySource: safeSensitivitySource,
                display: safeDisplay,
            };
        }
        const response: PreviewEnvResponse = {
            policy: result.policy as EnvPreviewSecretsPolicy,
            values,
        };
        return { supported: true, response };
    } catch (error) {
        if (isRpcMethodNotFoundError(error)) return { supported: false };
        const errorCode = readRpcErrorCode(error);
        return errorCode ? { supported: null, errorCode } : { supported: null };
    }
}

type MachineDiagnosticsRpcOptions = {
    timeoutMs?: number;
    serverId?: string | null;
    signal?: AbortSignal;
    accountId?: string | null;
};

function requestMachineDiagnostics(machineId: string, payload: BugReportDiagnosticsRequest, options?: MachineDiagnosticsRpcOptions) {
    return machineRpcWithServerScope<unknown, BugReportDiagnosticsRequest>({
        machineId,
        method: RPC_METHODS.BUGREPORT_COLLECT_DIAGNOSTICS,
        payload,
        serverId: options?.serverId ?? null,
        accountId: options?.accountId ?? null,
        ...(options?.signal ? { signal: options.signal } : {}),
        timeoutMs: options?.timeoutMs,
    });
}

export async function machineCollectBugReportDiagnostics(
    machineId: string,
    options?: MachineDiagnosticsRpcOptions & { sessionId?: string; logSelection?: BugReportLogSelection },
): Promise<BugReportCollectDiagnosticsResult | null> {
    try {
        const response = await requestMachineDiagnostics(machineId, {
            ...(options?.sessionId ? { sessionId: options.sessionId } : {}),
            ...(options?.logSelection ? { logSelection: options.logSelection } : {}),
        }, options);
        const parsed = BugReportMachineDiagnosticsSnapshotSchema.safeParse(response);
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

export async function machineCollectLegacyDoctorDiagnostics(
    machineId: string,
    options: MachineDiagnosticsRpcOptions & { serverId: string; timeoutMs: number },
): Promise<
    | { status: 'ready'; snapshot: DoctorSnapshot }
    | { status: 'timeout' | 'unavailable' | 'invalid' }
> {
    // A legacy retry must use the original Account, even if the Home switches Accounts mid-read.
    const accountId = options.accountId
        ?? selectActiveServerAccountScopeForServer(getActiveServerAccountScope(), options.serverId)?.accountId
        ?? readCurrentServerCredentialAccountScopeLifetime(options.serverId)?.scope.accountId;
    const requestOptions = { ...options, accountId };
    const deadline = Date.now() + options.timeoutMs;
    const legacyTimeoutMs = deadline - Date.now();
    if (options.signal?.aborted || legacyTimeoutMs <= 0) return { status: 'timeout' };
    let response: unknown;
    let errorCode: unknown;
    try {
        response = await requestMachineDiagnostics(machineId, { scope: 'doctor' }, { ...requestOptions, timeoutMs: legacyTimeoutMs });
        errorCode = response && typeof response === 'object' && 'errorCode' in response ? response.errorCode : undefined;
    } catch (error) {
        if (isMachineRpcTimeoutError(error) || isSocketIoAckTimeoutError(error)) return { status: 'timeout' };
        errorCode = readRpcErrorCode(error);
    }
    // Older daemons can ignore the scope (the projection accepts their full
    // reply). If validation rejects it, retry the same read within its budget.
    if (errorCode === 'invalid_parameters' || errorCode === 'invalid_action_transport_input') {
        const remainingMs = deadline - Date.now();
        if (options.signal?.aborted || remainingMs <= 0) return { status: 'timeout' };
        if (!accountId) return { status: 'unavailable' };
        try {
            response = await requestMachineDiagnostics(machineId, {}, { ...requestOptions, timeoutMs: remainingMs });
        } catch (error) {
            return { status: isMachineRpcTimeoutError(error) || isSocketIoAckTimeoutError(error) ? 'timeout' : 'unavailable' };
        }
    }
    const parsed = MachineDoctorDiagnosticsSnapshotAnswerSchema.safeParse(response);
    if (parsed.success && parsed.data.doctorSnapshot) return { status: 'ready', snapshot: parsed.data.doctorSnapshot };
    if (!parsed.success && isPlainObject(response) && response.doctorSnapshot != null) return { status: 'invalid' };
    return { status: 'unavailable' };
}

export async function machineGetBugReportLogTail(
    machineId: string,
    params?: { path?: string; maxBytes?: number },
    options?: { timeoutMs?: number; signal?: AbortSignal },
): Promise<BugReportLogTailResult> {
    try {
        return await machineRpcWithServerScope<BugReportLogTailResult, { path?: string; maxBytes?: number }>({
            machineId,
            method: RPC_METHODS.BUGREPORT_GET_LOG_TAIL,
            payload: {
                path: params?.path,
                maxBytes: params?.maxBytes,
            },
            timeoutMs: options?.timeoutMs,
            ...(options?.signal ? { signal: options.signal } : {}),
        });
    } catch (error) {
        return {
            ok: false,
            error: error instanceof Error ? error.message : 'Failed to read log tail',
        };
    }
}

export type MachineReadSessionLogTailResult =
    | { success: true; path: string; tail: string; truncated?: boolean }
    | { success: false; error: string; errorCode?: string };

export async function machineReadSessionLogTail(
    machineId: string,
    params: { path: string; maxBytes?: number },
    options?: { timeoutMs?: number; serverId?: string | null; signal?: AbortSignal },
): Promise<MachineReadSessionLogTailResult> {
    try {
        return await machineRpcWithServerScope<MachineReadSessionLogTailResult, { path: string; maxBytes?: number }>({
            machineId,
            method: RPC_METHODS.DAEMON_SESSION_LOG_TAIL,
            serverId: options?.serverId,
            payload: {
                path: params.path,
                maxBytes: params.maxBytes,
            },
            timeoutMs: options?.timeoutMs,
            ...(options?.signal ? { signal: options.signal } : {}),
        });
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Failed to read session log tail',
        };
    }
}

/**
 * Abort the current session operation
 */

export { machineUpdateMetadata } from './machineFinitePolicy';
