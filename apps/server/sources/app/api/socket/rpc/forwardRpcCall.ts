import type { Server, Socket } from "socket.io";
import { hash, randomUUID } from "node:crypto";
import type { MachineAvailabilityDiagnosticV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import type { CallerInputConstraintsV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import type { ExternalActionExecutionAuthorizationV1, ExternalActionRequestEnvelope } from '@happier-dev/protocol/actions/externalActionApi';
import { SESSION_UPDATE_POST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { projectActionFailureCauseV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { withActionFailureCauseDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import { isLiveCliApprovalOriginMethod, LIVE_CLI_APPROVAL_DECIDE_METHOD } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalOriginFailure } from '@happier-dev/protocol/approvals/approvalStaleReason';

import { isPlainMachineDataKeyMarker } from '@happier-dev/protocol/machines/machineStoredContent';
import { SocketRpcMachineAdmissionContextV1Schema, type SocketRpcMachineAdmissionContextV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { type AnyClientUpgradeRequiredV1 } from '@happier-dev/protocol/clientCompatibility/upgradeRequiredV1';
import { buildSessionRunnerUnavailableRefusal, isSocketIoAckTimeoutError, MACHINE_RPC_TIMEOUT_ERROR_CODE, RPC_ERROR_CODES, RPC_ERROR_MESSAGES } from '@happier-dev/protocol/rpcErrors';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ACTION_OPERATION_RPC_METHODS_V2 } from '@happier-dev/protocol/actions/operations/v1';
import { CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD, CONNECTED_ACCOUNT_AUTHENTICATION_READ_RPC_METHOD, CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import { MANAGED_FINITE_WAKE_RPC_METHOD, ManagedFiniteWakeRequestV1Schema } from '@happier-dev/protocol/machines/managed/managedPolicyV1';
import { isSocketRpcActionApiServerOriginAuthorizationContext, resolveSocketRpcSessionAuthorization } from '@happier-dev/protocol/socketRpc';
import { type SocketRpcAuthorizationContext } from '@happier-dev/protocol/socketRpc';
import {
    SOCKET_RPC_EVENTS,
    projectSocketRpcTargetAcknowledgementV1,
    type SocketRpcRequestPayload,
    type SessionTransferRoutingV1,
    type WorkspaceSyncSourceRoutingV1,
    type WorkspaceSyncTargetRoutingV1,
    type WorkspaceSyncSourceWriterTargetRoutingV1,
    type WorkspaceSyncSourceExecutionV1,
    type WorkspaceSyncSeedRoutingV1,
    type SessionActionRpcOriginV1,
    type SocketRpcTransportAcknowledgementV1,
    type SocketRpcAnsweringClientV1,
    type SocketRpcAnsweringClientCandidateV1,
} from "@happier-dev/protocol/socketRpc";

import {
    observeRpcCall,
    observeRpcTargetLookup,
    recordRpcCallFailure,
    recordRpcMethodNotAvailable,
    recordRpcSelfCallRejection,
    type RpcMethodScope,
} from "@/app/monitoring/metrics/index";
import {
    buildAccountStoredContentSocketUpgradeError,
    readAccountStoredContentCompatibilityForSocket,
} from "@/app/clientCompatibility/accountStoredContentCompatibility";
import {
    classifyMachineAvailabilityState,
    MACHINE_OFFLINE_AVAILABILITY_DIAGNOSTIC,
} from "@/app/machines/machineStateGuards";
import { db } from "@/storage/db";
import { log } from "@/utils/logging/log";
import { getMachineInstallationSocketRoom } from '../../socketRooms';

import { signSocketRpcContinuationReturn } from "./continuationReturnProof";
import { waitForRpcTargetAvailability } from "./rpcAvailabilityWait";
import { resolveRpcForwardTimeoutMs } from "./rpcForwardTimeout";
import {
    resolveRpcClusterFetchTimeoutMs,
    resolveRpcMethodAvailabilityGraceMs,
    resolveRpcMethodAvailabilityPollMs,
} from "./rpcMethodAvailability";
import { classifySocketClusterFetchFailureReason, discoverRpcTargets, isSessionRunnerAbsent, readMachineRpcTargetPresence } from "./rpcTargetDiscovery";
import { readSocketRoomSnapshot, subscribeToSocketRoomJoins } from '../socketRoomDiscovery';
import { readVerifiedMachineSocketInstallationIdFromSocketData } from '../machineSocketInstallationProof';
import { buildRpcMethodRoom } from './rpcMethodRoom';
import { cancelRpcTarget } from './cancelRpcTarget';
import { projectRpcFailureDiagnostic } from './rpcFailureDiagnostic';
import type { RpcAckResponseEmitter, RpcForwardTargetGuard } from "./_types";

export type RpcForwardResult =
    | Readonly<{
        ok: true;
        result: unknown;
        answeringClientId?: string;
        answeringClientIds?: readonly string[];
        answeringClients?: readonly SocketRpcAnsweringClientCandidateV1[];
        verifiedMachineInstallationId?: string;
        transportAcknowledgement?: SocketRpcTransportAcknowledgementV1;
      }>
    | Readonly<{
        ok: false;
        error: string;
        errorCode?: string;
        answeringClients?: readonly SocketRpcAnsweringClientCandidateV1[];
        failureCause?: ActionFailureCauseV1;
        effectAttempted?: false;
        machineAvailabilityDiagnostic?: MachineAvailabilityDiagnosticV1;
      }>
    | Readonly<{ ok: false } & AnyClientUpgradeRequiredV1>;

export function buildRpcTargetUnavailableResponse(machineAvailabilityDiagnostic?: MachineAvailabilityDiagnosticV1) {
    return {
        ok: false,
        error: "RPC target unavailable",
        errorCode: "target_unavailable",
        effectAttempted: false,
        ...(machineAvailabilityDiagnostic ? { machineAvailabilityDiagnostic } : {}),
    } as const;
}

function recordMethodUnavailable(params: Readonly<{
    scope: RpcMethodScope;
    callStartedAt: number;
    targetUnavailable?: boolean;
    methodNotFound?: boolean;
    machineAvailabilityDiagnostic?: MachineAvailabilityDiagnosticV1;
}>): Extract<RpcForwardResult, { ok: false; error: string }> {
    recordRpcMethodNotAvailable(params.scope);
    recordRpcCallFailure(params.scope, params.targetUnavailable ? "target_unavailable" : params.methodNotFound ? "method_not_found" : "method_not_available");
    observeRpcCall({
        scope: params.scope,
        durationMs: Date.now() - params.callStartedAt,
        result: "error",
    });
    if (params.targetUnavailable) return buildRpcTargetUnavailableResponse(params.machineAvailabilityDiagnostic);
    return {
        ok: false,
        error: params.methodNotFound ? RPC_ERROR_MESSAGES.METHOD_NOT_FOUND : RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE,
        errorCode: params.methodNotFound ? RPC_ERROR_CODES.METHOD_NOT_FOUND : RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        ...(params.machineAvailabilityDiagnostic ? { machineAvailabilityDiagnostic: params.machineAvailabilityDiagnostic } : {}),
    };
}

async function readLatestRpcTargetBySocketId(params: Readonly<{
    io: Server;
    targetSocketId: string;
    fetchTimeoutMs?: number;
}>): Promise<RpcAckResponseEmitter | null> {
    try {
        const localTarget = params.io.sockets.sockets.get(params.targetSocketId);
        if (localTarget?.connected) return localTarget;
        const snapshot = await readSocketRoomSnapshot({ io: params.io, room: params.targetSocketId,
            timeoutMs: params.fetchTimeoutMs,
            acceptPartial: async sockets => sockets.some(socket => 'id' in socket && socket.id === params.targetSocketId),
        });
        const targets = snapshot.sockets as RpcAckResponseEmitter[];
        const exactTargets = targets.filter((target) => target.id === params.targetSocketId);
        // An incomplete census cannot prove that the selected target vanished.
        if (exactTargets.length === 0 && !snapshot.complete) {
            throw snapshot.error ?? new Error('Incomplete RPC target revalidation');
        }
        return exactTargets.length === 1 ? exactTargets[0] : null;
    } catch (error) {
        log(
            { module: "websocket-rpc", level: "warn", targetSocketId: params.targetSocketId },
            `RPC target revalidation failed for ${params.targetSocketId}: ${error instanceof Error ? error.message : String(error)}`,
        );
        throw error;
    }
}

const rpcLogUuid = /^(?:rpc_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function projectRpcLogId(id: string): string {
    return rpcLogUuid.test(id) ? id : `sha256:${hash('sha256', id)}`;
}

function rpcLogCorrelation(params: Readonly<{
    traceId?: string;
    callerSocketId?: string;
    cancellation?: Readonly<{ targetRequestId: string }>;
}>) {
    const targetTraceId = params.traceId ?? params.cancellation?.targetRequestId;
    return targetTraceId ? {
        // Ingress supplies a safe relay identity; HTTP roots use the existing
        // opaque-id privacy projection without changing the wire identity.
        requestId: params.callerSocketId ? targetTraceId : projectRpcLogId(targetTraceId),
        ...(params.callerSocketId ? { callerSocketId: params.callerSocketId } : {}),
    } : null;
}

export async function forwardRpcCall(params: Omit<Parameters<typeof executeRpcForwardCall>[0], 'observationReconnectGraceMs' | 'retainedObservation'>): Promise<RpcForwardResult> {
    // Only retained observations are replayable. Effects keep their original
    // disconnect/unknown contract; no inbound flag can opt a write into replay.
    const observation = isRetainedObservation(params);
    const timeoutMs = resolveRpcForwardTimeoutMs(params.timeoutMs);
    const deadlineAtMs = timeoutMs === null ? null : Date.now() + timeoutMs;
    // Finite wake is already admitted before its first read. Publication may
    // still be absent after the admission ACK was lost, so that read owns the
    // original invocation's remaining lifetime too.
    let reconnecting = observation && params.method.slice(params.method.indexOf(':') + 1) === MANAGED_FINITE_WAKE_RPC_METHOD;
    let result: RpcForwardResult;
    for (;;) {
        const remainingMs = deadlineAtMs === null ? null : Math.max(0, deadlineAtMs - Date.now());
        if (observation && remainingMs === 0) {
            result = { ok: false, error: 'operation has timed out', errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE };
            break;
        }
        try {
            result = await executeRpcForwardCall({ ...params, retainedObservation: observation, ...(observation ? {
                timeoutMs: remainingMs,
                ...(reconnecting ? { observationReconnectGraceMs: remainingMs } : {}),
            } : {}) });
            break;
        } catch (error) {
            if (!observation || params.cancellation?.signal.aborted
                || !(error instanceof Error) || !('code' in error) || error.code !== 'SOCKET_DISCONNECTED') throw error;
            reconnecting = true;
        }
    }
    const method = params.method.slice(params.method.indexOf(':') + 1);
    const failure = projectRpcFailureDiagnostic(params.method, result, 'rpc.forward');
    if (failure) {
        const connectedAccount = method === CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD || method === CONNECTED_ACCOUNT_AUTHENTICATION_READ_RPC_METHOD
            || method === CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD;
        log({ module: 'websocket-rpc', event: connectedAccount ? 'connected-account-rpc-failed' : 'rpc-failed',
            ...failure, code: failure.errorCode, phase: failure.failureCause.phase,
            ...(rpcLogCorrelation(params) ?? { requestId: randomUUID() }),
        }, 'RPC failed');
    }
    return result;
}

function isRetainedObservation(params: Readonly<{ method: string; callParams: unknown; timeoutMs?: number | null; authorization?: SocketRpcAuthorizationContext }>): boolean {
    const method = params.method.slice(params.method.indexOf(':') + 1);
    if (method === SESSION_RPC_METHODS.EXECUTION_RUN_WAIT) return true;
    // An exact Action operation wait may span a receiving daemon restart.
    if (method === ACTION_OPERATION_RPC_METHODS_V2.get && params.timeoutMs === null) return true;
    if (method !== MANAGED_FINITE_WAKE_RPC_METHOD
        || !isSocketRpcActionApiServerOriginAuthorizationContext(params.authorization)) return false;
    const request = ManagedFiniteWakeRequestV1Schema.safeParse(params.callParams);
    return request.success && request.data.observation !== undefined;
}

function projectSocketRpcMachineAdmissionContext(
    admission: SocketRpcMachineAdmissionContextV1,
): SocketRpcMachineAdmissionContextV1 {
    const record = admission as Record<string, unknown>;
    const projected: Record<string, unknown> = {};
    for (const key of Object.keys(SocketRpcMachineAdmissionContextV1Schema.shape)) {
        if (record[key] !== undefined) projected[key] = record[key];
    }
    return projected as SocketRpcMachineAdmissionContextV1;
}

async function executeRpcForwardCall(params: Readonly<{
    io: Server;
    targetUserId: string;
    scope: RpcMethodScope;
    method: string;
    callParams: unknown;
    /** Existing Machine registration carrying an unchanged Session-bound encrypted decision. */
    sessionDecisionTargetMethod?: string;
    timeoutMs?: number | null;
    /** Internal replay discovery consumes the original observation's remaining lifetime. */
    observationReconnectGraceMs?: number | null;
    retainedObservation: boolean;
    authorization?: SocketRpcAuthorizationContext;
    actingAccountId?: SocketRpcRequestPayload['actingAccountId'];
    /** Home-owned current Machine routing facts; never copied from inbound fields. */
    machineAdmission?: SocketRpcMachineAdmissionContextV1;
    receivingMachineAdmission?: SocketRpcMachineAdmissionContextV1;
    /** Exact admitted receiver when placement owns routing independently of a source context. */
    admittedMachineTarget?: Pick<SocketRpcMachineAdmissionContextV1, 'machineId' | 'custodianAccountId' | 'installationId'>
        & Readonly<{ encryptionMode?: SocketRpcMachineAdmissionContextV1['encryptionMode']; discoverByInstallationRoom?: true }>;
    disconnectedMachineDiagnostic?: MachineAvailabilityDiagnosticV1;
    /** Home producer runs under the selected target guard; null leaves existing Machine routing unchanged. */
    createMachineAdmission?: (input: Readonly<{ target: RpcAckResponseEmitter }>) => Promise<SocketRpcMachineAdmissionContextV1 | null>;
    transportResponseEnvelopeVersion?: 1;
    responseContentVersion?: SocketRpcRequestPayload['responseContentVersion'];
    callerSocketId?: string;
    /** Admitted App-to-App Actions may explicitly address their own registered App. */
    allowCallerTarget?: boolean;
    /** Caller Action identity admitted by Home, separate from the fresh target cancellation ID. */
    projectOpenRequestId?: SocketRpcRequestPayload['projectOpenRequestId'];
    operationPresentationRequestId?: SocketRpcRequestPayload['operationPresentationRequestId'];
    workflowProjectFilesCopyAdmission?: SocketRpcRequestPayload['workflowProjectFilesCopyAdmission'];
    continuationReturn?: SocketRpcRequestPayload['continuationReturn'];
    modelInventoryAccessObserved?: SocketRpcRequestPayload['modelInventoryAccessObserved'];
    /** Home-minted observation only, independent of cancellation/signed request identity. */
    traceId?: string;
    /** Diagnostic joins only. Never forwarded to the target or used for admission. */
    outerRequestId?: string;
    operationId?: string;
    answeringClient?: SocketRpcAnsweringClientV1;
    callerSocket?: Pick<Socket, "data">;
    /** Trusted source continuation ceiling, never copied from inbound generic RPC fields. */
    callerAuthority?: SocketRpcRequestPayload['callerAuthority'];
    /** Trusted ingress stamp admitted by the source Machine/current Session guard. */
    sessionActionOrigin?: SessionActionRpcOriginV1;
    /** Verified credential constraints; inbound RPC fields are never authoritative. */
    callerInputConstraints?: CallerInputConstraintsV1;
    transferRouting?: SessionTransferRoutingV1;
    workspaceSyncSourceRouting?: WorkspaceSyncSourceRoutingV1;
    workspaceSyncTargetRouting?: WorkspaceSyncTargetRoutingV1;
    workspaceSyncSourceWriterTargetRouting?: WorkspaceSyncSourceWriterTargetRoutingV1;
    /** Original verified D packet, captured before the relay replaces its request correlation. */
    workspaceSyncSourceExecution?: WorkspaceSyncSourceExecutionV1;
    workspaceSyncSeedRouting?: WorkspaceSyncSeedRoutingV1;
    originalActionEnvelope?: ExternalActionRequestEnvelope;
    /** Trusted ingress producer, invoked only inside the selected target's currentness guard. */
    createCallerInputAuthorization?: (input: Readonly<{
        target: RpcAckResponseEmitter;
        requestId: string;
    }>) => Promise<ExternalActionExecutionAuthorizationV1>;
    targetGuard?: RpcForwardTargetGuard;
    /** A server-owned forward whose receiver binds work to the request: mint a fresh correlation id for it. */
    identifyRequest?: true;
    /** The admitted route's canonical presence owner distinguishes target loss from a missing method. */
    isTargetUnavailable?: () => Promise<boolean>;
    cancellation?: Readonly<{
        /** Server-minted correlation that is safe to expose to the exact target. */
        targetRequestId: string;
        signal: AbortSignal;
        /** Retain a cooperative caller's result until disconnect or the existing ACK deadline. */
        ackSignal?: AbortSignal;
        /** Records the selected target before its request is emitted. */
        onTargetSelected: (target: RpcAckResponseEmitter) => void;
    }>;
    /**
     * Internal classification for callers that own an idempotent creation key.
     * The normal Socket-RPC result remains backward-compatible.
     */
    onSubmittedUnknown?: () => void;
    /** Native transport lost the ACK after emitting to the target. */
    onTargetAckLostAfterSubmission?: () => void;
    onSessionRunnerAbsent?: () => void;
    /** Accepted wake discovery consumes the original invocation's budget and currentness. */
    callerLifetime?: NonNullable<Parameters<typeof waitForRpcTargetAvailability>[0]['callerLifetime']>
        & Readonly<{ readFailureCause?(): ActionFailureCauseV1 | undefined }>;
}>): Promise<RpcForwardResult> {
    const callStartedAt = Date.now();
    const lookupStartedAt = Date.now();
    // A resumed Session can publish presence before it registers the offer handler.
    // The sealed decisions share this method, so bound discovery even for calls with no answer deadline.
    const planOffer = params.method.slice(params.method.indexOf(':') + 1) === SESSION_RPC_METHODS.SESSION_PLAN_OFFER_RESPOND_V1;
    const methodAvailabilityGraceMs = planOffer
        ? resolveRpcForwardTimeoutMs(params.timeoutMs) ?? resolveRpcForwardTimeoutMs()
        : resolveRpcMethodAvailabilityGraceMs(params.method);
    const correlation = rpcLogCorrelation(params);
    let methodRegistrationAbsent = false;
    let discoveryFailure: ActionFailureCauseV1 | undefined;
    // An admitted Machine's post-firewall observation must travel through Home
    // and ACK on its own registered daemon. Keep ordinary self-calls excluded;
    // this exact read still consumes the existing admission and target guard.
    const excludedSocketId = params.allowCallerTarget || params.machineAdmission
        && params.method === `${params.machineAdmission.machineId}:${RPC_METHODS.CAPABILITIES_DESCRIBE}`
        ? undefined : params.callerSocketId;
    const target = params.admittedMachineTarget;
    const methodRoom = buildRpcMethodRoom({ userId: params.targetUserId, method: params.sessionDecisionTargetMethod ?? params.method });
    const discoveryRoom = target?.discoverByInstallationRoom
        ? getMachineInstallationSocketRoom(target.custodianAccountId, target.machineId, target.installationId)
        : methodRoom;
    const selection = await waitForRpcTargetAvailability({
        graceMs: params.observationReconnectGraceMs !== undefined
            ? params.observationReconnectGraceMs : methodAvailabilityGraceMs,
        pollMs: resolveRpcMethodAvailabilityPollMs(),
        // Method registration wakes the wait even when discovery is scoped to an installation.
        subscribeToAvailability: listener => subscribeToSocketRoomJoins(params.io, methodRoom, listener),
        signal: params.cancellation?.signal ?? params.callerLifetime?.signal,
        excludedSocketId,
        answeringClient: params.answeringClient,
        ...(params.callerLifetime && params.observationReconnectGraceMs === undefined ? { callerLifetime: params.callerLifetime } : {}),
        discoverTargets: async () => {
            const discovery = await discoverRpcTargets({
                io: params.io,
                userId: params.targetUserId,
                method: params.sessionDecisionTargetMethod ?? params.method,
                room: discoveryRoom,
                fetchTimeoutMs: resolveRpcClusterFetchTimeoutMs(params.method),
                excludedSocketId,
                answeringClient: params.answeringClient,
                targetGuard: params.targetGuard,
                ...(correlation ? { correlation } : {}),
            });
            discoveryFailure = discovery.failureCause;
            methodRegistrationAbsent = discovery?.methodRoomEmpty === true;
            return discovery?.targets ?? [];
        },
    });
    if (correlation) log({ module: 'websocket-rpc', event: 'rpc-target-lookup', ...correlation,
        method: params.method, status: selection.type, discoveryFailed: discoveryFailure !== undefined,
        ...(selection.type === 'target' ? { targetSocketId: selection.target.id } : {}),
        durationMs: Date.now() - lookupStartedAt,
    }, 'RPC target lookup completed');
    observeRpcTargetLookup({
        scope: params.scope,
        durationMs: Date.now() - lookupStartedAt,
        result: selection.type === "not-available" ? "miss" : "resolved",
    });

    if (selection.type === 'ambiguous') {
        recordRpcCallFailure(params.scope, 'request_error');
        observeRpcCall({ scope: params.scope, durationMs: Date.now() - callStartedAt, result: 'error' });
        return { ok: false, error: 'Pass clientId to choose an exact answering client', errorCode: RPC_ERROR_CODES.CLIENT_AMBIGUOUS,
            answeringClients: selection.clients };
    }

    if (selection.type === "self-call") {
        recordRpcSelfCallRejection(params.scope);
        recordRpcCallFailure(params.scope, "self_call");
        observeRpcCall({
            scope: params.scope,
            durationMs: Date.now() - callStartedAt,
            result: "error",
        });
        return {
            ok: false,
            error: "Cannot call RPC on the same socket",
        };
    }

    if (selection.type === "not-available") {
        const wakeFailure = params.callerLifetime?.readFailureCause?.();
        if (wakeFailure) {
            return { ...recordMethodUnavailable({ scope: params.scope, callStartedAt, targetUnavailable: true }), failureCause: wakeFailure };
        }
        if (params.observationReconnectGraceMs !== undefined && params.observationReconnectGraceMs !== null
            && !params.cancellation?.signal.aborted && Date.now() - callStartedAt >= params.observationReconnectGraceMs) {
            return { ok: false, error: 'operation has timed out', errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE };
        }
        if (discoveryFailure) {
            recordRpcCallFailure(params.scope, 'request_error');
            observeRpcCall({ scope: params.scope, durationMs: Date.now() - callStartedAt, result: 'error' });
            return { ok: false, error: 'RPC target discovery unavailable', errorCode: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE,
                failureCause: discoveryFailure };
        }
        if (methodRegistrationAbsent && isLiveCliApprovalOriginMethod(params.method)) {
            const { error, errorCode } = buildApprovalOriginFailure('live_invocation_unavailable');
            return {
                ok: false,
                error,
                errorCode,
                effectAttempted: false,
                failureCause: {
                    phase: LIVE_CLI_APPROVAL_DECIDE_METHOD,
                    errorClass: 'RpcError',
                    errorCode: 'target_unavailable',
                    nativeErrorReason: 'unregistered',
                    httpStatus: null,
                },
            };
        }
        if (params.answeringClient) return { ok: false, error: 'Answering client unavailable', errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
        const machineAdmission = params.receivingMachineAdmission ?? params.machineAdmission;
        const presence = params.isTargetUnavailable ? null : await readMachineRpcTargetPresence({
            io: params.io,
            userId: params.targetUserId,
            method: params.sessionDecisionTargetMethod ?? params.method,
            fetchTimeoutMs: resolveRpcClusterFetchTimeoutMs(params.method),
            machineAdmission,
        });
        const targetUnavailable = params.isTargetUnavailable ? await params.isTargetUnavailable() : presence === 'disconnected';
        const separator = params.method.indexOf(':');
        const sessionRunnerAbsent = methodRegistrationAbsent && separator > 0
            && (presence === 'unknown' || targetUnavailable && params.onSessionRunnerAbsent !== undefined)
            && resolveSocketRpcSessionAuthorization(params.method) !== null
            && await isSessionRunnerAbsent({ io: params.io, userId: params.targetUserId,
                sessionId: params.method.slice(0, separator), fetchTimeoutMs: resolveRpcClusterFetchTimeoutMs(params.method) });
        const unavailable = recordMethodUnavailable({
            scope: params.scope,
            callStartedAt,
            targetUnavailable,
            ...((params.admittedMachineTarget || machineAdmission) && presence === 'disconnected'
                ? { machineAvailabilityDiagnostic: params.disconnectedMachineDiagnostic ?? MACHINE_OFFLINE_AVAILABILITY_DIAGNOSTIC } : {}),
            // A failed census, guard rejection or cancelled wake is not method absence.
            methodNotFound: methodRegistrationAbsent && presence === 'method-absent' && !params.callerLifetime,
        });
        if (sessionRunnerAbsent) params.onSessionRunnerAbsent?.();
        const sessionAuthorization = resolveSocketRpcSessionAuthorization(params.method);
        const sourceUnavailable = methodRegistrationAbsent && params.isTargetUnavailable && targetUnavailable
            && (sessionAuthorization?.actionId === SESSION_UPDATE_POST_ACTION_ID_V1
                || sessionAuthorization?.method === SESSION_RPC_METHODS.DISCUSSION_AGENT_POST_V1);
        return (sourceUnavailable || sessionRunnerAbsent && presence === 'unknown')
            ? { ok: false, ...buildSessionRunnerUnavailableRefusal() }
            : unavailable;
    }

    if (selection.hadMultipleTargets) {
        log(
            { module: "websocket-rpc", level: "warn", targetUserId: params.targetUserId, method: params.method },
            `Multiple sockets were eligible for ${params.method}; using ${selection.target.id}`,
        );
    }

    const targetData = selection.target.data ?? {};
    const targetClientType =
        typeof targetData.clientType === "string"
            ? targetData.clientType
            : "";
    const targetMachineId =
        typeof targetData.machineId === "string"
            ? targetData.machineId.trim()
            : "";
    const admission = params.receivingMachineAdmission ?? params.machineAdmission;
    const admittedTarget = admission?.machineId === targetMachineId
        && admission.custodianAccountId === params.targetUserId ? admission : null;
    const exactTarget = params.admittedMachineTarget ?? admittedTarget;
    if (exactTarget && (targetClientType !== 'machine-scoped'
        || targetMachineId !== exactTarget.machineId || params.targetUserId !== exactTarget.custodianAccountId
        || readVerifiedMachineSocketInstallationIdFromSocketData(targetData) !== exactTarget.installationId)) {
        return recordMethodUnavailable({ scope: params.scope, callStartedAt });
    }
    const admittedTargetEncryptionMode = admittedTarget?.encryptionMode
        ?? (params.admittedMachineTarget?.encryptionMode !== undefined
            && params.admittedMachineTarget.machineId === targetMachineId
            && params.admittedMachineTarget.custodianAccountId === params.targetUserId
            ? params.admittedMachineTarget.encryptionMode : undefined);
    if (targetClientType === "machine-scoped" && targetMachineId) {
        // The request admission already decided lifecycle and content mode.
        // Legacy callers and physically different receivers retain their own read.
        const machine = admittedTargetEncryptionMode !== undefined ? null : await db.machine.findFirst({
            where: {
                accountId: params.targetUserId,
                id: targetMachineId,
            },
            select: {
                dataEncryptionKey: true,
                revokedAt: true,
                replacedByMachineId: true,
            },
        });
        if (admittedTargetEncryptionMode === undefined && classifyMachineAvailabilityState(machine) !== "available") {
            return recordMethodUnavailable({
                scope: params.scope,
                callStartedAt,
                targetUnavailable: true,
            });
        }
        if (admittedTargetEncryptionMode !== undefined ? admittedTargetEncryptionMode === 'plain' : isPlainMachineDataKeyMarker(machine?.dataEncryptionKey)) {
            const callerCompatibility = params.callerSocket
                ? readAccountStoredContentCompatibilityForSocket(
                    params.callerSocket,
                )
                : null;
            const targetCompatibility =
                readAccountStoredContentCompatibilityForSocket(
                    selection.target,
                );
            const blockingCompatibility =
                callerCompatibility
                && !callerCompatibility.supportsCurrentProtocol
                    ? callerCompatibility
                    : !targetCompatibility.supportsCurrentProtocol
                        ? targetCompatibility
                        : null;
            if (blockingCompatibility) {
                recordRpcCallFailure(params.scope, "request_error");
                observeRpcCall({
                    scope: params.scope,
                    durationMs: Date.now() - callStartedAt,
                    result: "error",
                });
                return {
                    ok: false,
                    ...buildAccountStoredContentSocketUpgradeError(
                        blockingCompatibility,
                    ).data,
                };
            }
        }
    }

    let requestSubmitted = false;
    let targetRevalidationFailure: ActionFailureCauseV1 | undefined;
    try {
        if (params.cancellation?.signal.aborted) {
            throw new Error("RPC request cancelled by caller");
        }
        const requestedTimeoutMs = resolveRpcForwardTimeoutMs(params.timeoutMs);
        const timeoutMs = params.retainedObservation
            && requestedTimeoutMs !== null ? Math.max(0, requestedTimeoutMs - (Date.now() - callStartedAt)) : requestedTimeoutMs;
        if (params.retainedObservation && timeoutMs === 0) {
            return { ok: false, error: 'operation has timed out', errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE };
        }
        const targetRequestId = params.cancellation?.targetRequestId
            ?? (params.createCallerInputAuthorization || params.identifyRequest || params.continuationReturn ? `rpc_${randomUUID()}` : undefined);
        const signedContinuationReturn = params.continuationReturn && targetRequestId
            ? signSocketRpcContinuationReturn({
                returnTo: params.continuationReturn,
                targetSocketId: selection.target.id,
                targetRequestId,
            })
            : undefined;
        const request: SocketRpcRequestPayload = {
            method: params.method,
            params: params.callParams,
            callerAuthority: params.callerAuthority ?? (!params.sessionActionOrigin && params.callerSocket?.data?.authAuthority === "present_user"
                ? "present_user"
                : "account_automation"),
            ...(params.sessionActionOrigin ? { sessionActionOrigin: params.sessionActionOrigin } : {}),
            ...(params.callerInputConstraints ? { callerInputConstraints: params.callerInputConstraints } : {}),
            ...(params.transferRouting ? { transferRouting: params.transferRouting } : {}),
            ...(params.workspaceSyncSourceRouting ? { workspaceSyncSourceRouting: params.workspaceSyncSourceRouting } : {}),
            ...(params.workspaceSyncTargetRouting ? { workspaceSyncTargetRouting: params.workspaceSyncTargetRouting } : {}),
            ...(params.workspaceSyncSourceWriterTargetRouting ? { workspaceSyncSourceWriterTargetRouting: params.workspaceSyncSourceWriterTargetRouting } : {}),
            ...(params.workspaceSyncSourceExecution ? { workspaceSyncSourceExecution: params.workspaceSyncSourceExecution } : {}),
            ...(params.workspaceSyncSeedRouting ? { workspaceSyncSeedRouting: params.workspaceSyncSeedRouting } : {}),
            ...(params.originalActionEnvelope ? { originalActionEnvelope: params.originalActionEnvelope } : {}),
            timeoutMs,
            ...(targetRequestId ? { requestId: targetRequestId } : {}),
            ...(params.projectOpenRequestId ? { projectOpenRequestId: params.projectOpenRequestId } : {}),
            ...(params.operationPresentationRequestId ? { operationPresentationRequestId: params.operationPresentationRequestId } : {}),
            ...(params.workflowProjectFilesCopyAdmission ? { workflowProjectFilesCopyAdmission: params.workflowProjectFilesCopyAdmission } : {}),
            ...(signedContinuationReturn ? { continuation: true as const, continuationReturn: signedContinuationReturn } : {}),
            ...(signedContinuationReturn && params.modelInventoryAccessObserved ? { modelInventoryAccessObserved: true as const } : {}),
            ...(params.cancellation?.ackSignal ? { waitForResultOnCancel: true } : {}),
            ...(params.traceId ? { traceId: params.traceId } : {}),
            ...(params.authorization ? { authorization: params.authorization } : {}),
            ...(params.actingAccountId ? { actingAccountId: params.actingAccountId } : {}),
            ...(params.machineAdmission ? { machineAdmission: projectSocketRpcMachineAdmissionContext(params.machineAdmission) } : {}),
            ...(params.receivingMachineAdmission ? { receivingMachineAdmission: projectSocketRpcMachineAdmissionContext(params.receivingMachineAdmission) } : {}),
            ...(params.responseContentVersion === 1 ? { responseContentVersion: 1 as const } : {}),
            ...(params.transportResponseEnvelopeVersion === 1
                ? { transportResponseEnvelopeVersion: 1 as const }
                : {}),
        };
        const operation = async () => {
            if (params.cancellation?.signal.aborted) {
                throw new Error("RPC request cancelled by caller");
            }
            params.cancellation?.onTargetSelected(selection.target);
            if (params.cancellation?.signal.aborted) {
                throw new Error("RPC request cancelled by caller");
            }
            // Socket.IO 4.8.3 cluster ACKs call Node setTimeout directly. Keep
            // its real 2^31-1 ms adapter boundary separate from the authored
            // deadline, which is forwarded verbatim to the target owner.
            const callerInputAuthorization = params.createCallerInputAuthorization && targetRequestId
                ? await params.createCallerInputAuthorization({ target: selection.target, requestId: targetRequestId })
                : null;
            const machineAdmission = await params.createMachineAdmission?.({ target: selection.target });
            if (params.cancellation?.signal.aborted) throw new Error("RPC request cancelled by caller");
            // Socket.IO's local Socket stores emit flags on the socket itself,
            // so configure the ACK immediately before dispatch, after async auth.
            // Default cancellation retires ACK custody. Cooperative callers
            // retain their own result until disconnect or the existing deadline.
            const targetEmitter = selection.target.timeout(Math.min(timeoutMs ?? 2_147_483_647, 2_147_483_647), {
                rejectOnDisconnect: true,
                ...(params.cancellation ? { signal: params.cancellation.ackSignal ?? params.cancellation.signal } : {}),
            });
            requestSubmitted = true;
            const response = targetEmitter.emitWithAck(
                SOCKET_RPC_EVENTS.REQUEST,
                callerInputAuthorization || machineAdmission ? {
                    ...request,
                    ...(machineAdmission ? { machineAdmission } : {}),
                    ...(callerInputAuthorization ? { callerInputAuthorization } : {}),
                    ...(callerInputAuthorization && 'grant' in callerInputAuthorization.binding ? { callerInputConstraints: {
                        models: callerInputAuthorization.binding.grant.models,
                        permissionModes: callerInputAuthorization.binding.grant.permissionModes,
                    } } : {}),
                } : request,
            );
            // An emit invocation is not proof of a wire write or target execution.
            // Keep its exact target correlation separate from native ACK settlement.
            if (correlation) log({ module: 'websocket-rpc', event: 'rpc-target-issued', ...correlation,
                method: params.method, targetSocketId: selection.target.id, boundary: 'emitWithAck-returned',
            }, 'RPC target emit invoked');
            let failure: 'cancelled' | 'disconnected' | 'timeout' | 'request_error' | undefined;
            try {
                return await response;
            } catch (error) {
                failure = params.cancellation?.signal.aborted ? 'cancelled'
                    : error instanceof Error && 'code' in error && error.code === 'SOCKET_DISCONNECTED' ? 'disconnected'
                    : isSocketIoAckTimeoutError(error) ? 'timeout' : 'request_error';
                if (failure === 'disconnected' || failure === 'timeout') {
                    params.onTargetAckLostAfterSubmission?.();
                }
                if (failure === 'timeout' && targetRequestId) {
                    cancelRpcTarget({ io: params.io, targetSocketId: selection.target.id, targetRequestId });
                }
                throw error;
            } finally {
                if (correlation || params.outerRequestId || targetRequestId) log({
                    module: 'websocket-rpc', event: 'rpc-target-ack', ...correlation,
                    level: failure && failure !== 'cancelled' ? 'warn' : 'info',
                    outerRequestId: params.outerRequestId === undefined ? undefined : projectRpcLogId(params.outerRequestId),
                    operationId: params.operationId === undefined ? undefined : projectRpcLogId(params.operationId),
                    targetRequestId: targetRequestId ?? correlation?.requestId,
                    targetMachineId: selection.target.data?.machineId ?? params.admittedMachineTarget?.machineId,
                    targetSocketId: selection.target.id, method: params.method,
                    status: failure ? 'failed' : 'received', failure,
                }, failure ? 'RPC target ACK failed' : 'RPC target ACK received');
            }
        };
        const guarded = params.targetGuard
            ? await params.targetGuard.runOperation({
                target: selection.target,
                operation,
                readLatestTarget: async () => {
                    try {
                        return await readLatestRpcTargetBySocketId({
                            io: params.io,
                            targetSocketId: selection.target.id,
                            fetchTimeoutMs: resolveRpcClusterFetchTimeoutMs(params.method),
                        });
                    } catch (error) {
                        targetRevalidationFailure = projectActionFailureCauseV1(classifySocketClusterFetchFailureReason(error) === 'timeout'
                            ? Object.assign(new Error('RPC target revalidation timeout'), { code: 'ETIMEDOUT' }) : error,
                        'rpc.target.revalidation');
                        throw error;
                    }
                },
            })
            : { status: "current" as const, value: await operation() };
        if (guarded.status === "refused") {
            // The guard proved a typed refusal, not an absent target: answer with
            // its exact envelope so the caller keeps the stated recovery.
            if (requestSubmitted) params.onSubmittedUnknown?.();
            recordRpcCallFailure(params.scope, "forbidden");
            observeRpcCall({
                scope: params.scope,
                durationMs: Date.now() - callStartedAt,
                result: "error",
            });
            return guarded.response;
        }
        if (guarded.status === "unavailable") {
            if (requestSubmitted) {
                params.onSubmittedUnknown?.();
                recordRpcCallFailure(params.scope, "request_error");
                observeRpcCall({
                    scope: params.scope,
                    durationMs: Date.now() - callStartedAt,
                    result: "error",
                });
                return { ok: false, error: "RPC target changed after request submission", errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN };
            }
            return recordMethodUnavailable({
                scope: params.scope,
                callStartedAt,
            });
        }
        const response = guarded.value;
        // Only the answering socket's authenticated installation can back a
        // Workflow assignment lookup. The daemon ACK is just the Run witness.
        const verifiedMachineInstallationId = params.authorization?.kind === 'machine.read.serverOrigin'
            && params.method === `${params.authorization.machineId}:${RPC_METHODS.DAEMON_EXECUTION_RUN_BROKER_AUTHORITY_RESOLVE}`
            && targetClientType === 'machine-scoped'
            && targetMachineId === params.authorization.machineId
            ? readVerifiedMachineSocketInstallationIdFromSocketData(targetData) : null;
        observeRpcCall({
            scope: params.scope,
            durationMs: Date.now() - callStartedAt,
            result: "ok",
        });
        return {
            ...projectSocketRpcTargetAcknowledgementV1(response),
            ...(params.answeringClient ? { answeringClientId: selection.target.id } : {}),
            ...(verifiedMachineInstallationId ? { verifiedMachineInstallationId } : {}),
            ...(selection.clientIds ? { answeringClientIds: selection.clientIds, answeringClients: selection.clients } : {}),
        };
    } catch (error) {
        if (params.retainedObservation
            && !params.cancellation?.signal.aborted
            && error instanceof Error && 'code' in error && error.code === 'SOCKET_DISCONNECTED') throw error;
        if (requestSubmitted) params.onSubmittedUnknown?.();
        const targetDisconnected = error instanceof Error && 'code' in error && error.code === 'SOCKET_DISCONNECTED';
        recordRpcCallFailure(params.scope, "request_error");
        observeRpcCall({
            scope: params.scope,
            durationMs: Date.now() - callStartedAt,
            result: "error",
        });
        const result: RpcForwardResult = {
            ok: false,
            ...(requestSubmitted && params.cancellation?.signal.aborted
                ? { error: 'RPC request cancelled after request submission', errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN }
                : !requestSubmitted && targetRevalidationFailure
                ? { error: 'RPC target revalidation unavailable', errorCode: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE,
                    failureCause: targetRevalidationFailure }
                : targetDisconnected
                ? { error: 'RPC target disconnected after request submission', errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN }
                : params.method.endsWith(`:${RPC_METHODS.APPROVAL_REQUEST_SECRET_CONTINUE}`)
                ? { error: 'confidential_continuation_failed', errorCode: 'confidential_continuation_failed' }
                : !requestSubmitted && error instanceof Error && 'code' in error && error.code === RPC_ERROR_CODES.FORBIDDEN
                ? { error: RPC_ERROR_MESSAGES.FORBIDDEN, errorCode: RPC_ERROR_CODES.FORBIDDEN }
                : !requestSubmitted && error instanceof Error && 'code' in error && error.code === 'agent_isolation_unavailable'
                ? { error: error.message, errorCode: error.code,
                    failureCause: projectActionFailureCauseV1(error, 'rpc.forward.requester_execution') }
                : isSocketIoAckTimeoutError(error)
                ? { error: error.message, errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE }
                : { error: error instanceof Error ? error.message : "RPC call failed" }),
        };
        // Keep transport JSON unchanged; the existing outer failure logger consumes this host-only cause.
        return result.errorCode === undefined || result.errorCode === RPC_ERROR_CODES.OUTCOME_UNKNOWN
            || result.errorCode === MACHINE_RPC_TIMEOUT_ERROR_CODE
            ? withActionFailureCauseDiagnostic(result, {
                failureCause: projectActionFailureCauseV1(error, 'rpc.forward', { allowUnknownErrorCode: false }),
            }, 'rpc.forward')
            : result;
    }
}
