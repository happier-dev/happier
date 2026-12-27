import {
    DaemonAgentInstallStartRequestSchema, DaemonAgentInstallStartResponseSchema,
    AgentInstallJobUpdateSchema, DaemonAgentInstallReadRequestSchema, DaemonAgentInstallReadResponseSchema,
    DaemonAgentInstallCancelRequestSchema, DaemonAgentInstallCancelResponseSchema,
    DaemonAgentInstallListRequestSchema, DaemonAgentInstallListResponseSchema,
    type DaemonAgentInstallStartRequest, type DaemonAgentInstallReadRequest,
    type DaemonAgentInstallCancelRequest, type AgentInstallJobUpdate, type AgentInstallUnavailableReason,
} from '@happier-dev/protocol/daemon/agent-install-jobs';
import { isRpcMethodNotFoundResult, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RpcError, isRpcMethodNotAvailableError, isRpcMethodNotFoundError } from '@happier-dev/protocol/rpcErrors';
import { SessionAgentIsolationRefusalV1Schema, type SessionSpawnLaunchErrorV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnLaunchErrorV1';
import type { SocketRpcContinuationHandler } from '@happier-dev/sync-client';

import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { resolveMachineRpcTargetServerId } from '@/sync/runtime/orchestration/serverScopedRpc/resolveMachineRpcTargetServerId';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { executeOriginalAccountMachineAction } from '@/sync/api/externalActionAccountTransport';
import { randomUUID } from '@/platform/randomUUID';

export type AgentInstallJobRpcTarget = Readonly<{
    machineId: string;
    serverId?: string | null;
    accountId?: string | null;
    signal?: AbortSignal;
}>;

export class AgentInstallJobRpcError extends RpcError {
    constructor(public readonly code: string, message = code, public readonly reason?: AgentInstallUnavailableReason,
        public readonly agentIsolationRefusal?: SessionSpawnLaunchErrorV1['agentIsolationRefusal']) {
        // Preserve the RPC owner's typed refusal through the shared Action executor.
        super(message, code);
        this.name = 'AgentInstallJobRpcError';
    }

    static fromFailure(failure: Readonly<{ errorCode: string; error: string | null; reason?: AgentInstallUnavailableReason; details?: unknown }>) {
        const { errorCode, error, reason, details } = failure;
        const refusal = errorCode === 'member_install_unavailable' && details && typeof details === 'object'
            ? SessionAgentIsolationRefusalV1Schema.safeParse(Reflect.get(details, 'agentIsolationRefusal')) : undefined;
        return new AgentInstallJobRpcError(errorCode, error ?? errorCode, reason, refusal?.success ? refusal.data : undefined);
    }
}

async function invoke<Request extends object, Response>(
    target: AgentInstallJobRpcTarget,
    method: string,
    requestSchema: Readonly<{ parse(value: unknown): Request }>,
    responseSchema: Readonly<{ safeParse(value: unknown): { success: true; data: Response } | { success: false } }>,
    input: Request,
    actionId?: 'machines.agents.install.status' | 'machines.agents.install.cancel',
    onContinuation?: SocketRpcContinuationHandler,
): Promise<Response> {
    const payload = requestSchema.parse(input);
    let raw: unknown;
    try {
        if (actionId) {
            const serverId = resolveMachineRpcTargetServerId(target.serverId);
            if (!serverId) throw new AgentInstallJobRpcError('request_failed');
            const account = await captureLazyActionAccountContext(serverId, target.signal);
            try {
                if (target.accountId && account.accountId !== target.accountId) throw new AgentInstallJobRpcError('scope_retired');
                const execution = await executeOriginalAccountMachineAction({ account, actionId, machineId: target.machineId,
                    requestId: randomUUID(), input: { ...payload, machineId: target.machineId },
                    authority: 'present_user', signal: target.signal });
                if (!execution.ok) {
                    const refusal = responseSchema.safeParse({ ok: false, errorCode: execution.errorCode, error: execution.error });
                    if (refusal.success) return refusal.data;
                    throw new AgentInstallJobRpcError(execution.errorCode, execution.error);
                }
                raw = execution.result;
            } finally { account.dispose(); }
        } else {
            raw = await machineRpcWithServerScope<unknown, Request>({ ...target, method, payload,
                ...(onContinuation ? { onContinuation, preferScoped: true } : {}),
            });
        }
    } catch (error) {
        if (target.signal?.aborted) throw error;
        if (error instanceof AgentInstallJobRpcError) throw error;
        if (isRpcMethodNotFoundError(error)) throw new AgentInstallJobRpcError('unavailable');
        throw new AgentInstallJobRpcError('request_failed');
    }
    if (isRpcMethodNotFoundResult(raw)) {
        throw new AgentInstallJobRpcError('unavailable');
    }
    if (raw && typeof raw === 'object' && 'errorCode' in raw && isRpcMethodNotAvailableError({ rpcErrorCode: raw.errorCode })) {
        throw new AgentInstallJobRpcError('request_failed');
    }
    const parsed = responseSchema.safeParse(raw);
    if (!parsed.success) throw new AgentInstallJobRpcError('invalid_response');
    return parsed.data;
}

export const startAgentInstallJobRpc = (target: AgentInstallJobRpcTarget, input: DaemonAgentInstallStartRequest) =>
    invoke(target, RPC_METHODS.DAEMON_AGENTS_INSTALL_START, DaemonAgentInstallStartRequestSchema, DaemonAgentInstallStartResponseSchema, input);
export const readAgentInstallJobRpc = (target: AgentInstallJobRpcTarget, input: DaemonAgentInstallReadRequest) =>
    invoke(target, RPC_METHODS.DAEMON_AGENTS_INSTALL_READ, DaemonAgentInstallReadRequestSchema, DaemonAgentInstallReadResponseSchema, input, 'machines.agents.install.status');
export const followAgentInstallJobRpc = (target: AgentInstallJobRpcTarget, input: DaemonAgentInstallReadRequest, receive: (update: AgentInstallJobUpdate) => void) =>
    invoke(target, RPC_METHODS.DAEMON_AGENTS_INSTALL_READ, DaemonAgentInstallReadRequestSchema, DaemonAgentInstallReadResponseSchema, input, undefined,
        async value => {
            receive(AgentInstallJobUpdateSchema.parse(value));
            return null;
        });
export const cancelAgentInstallJobRpc = (target: AgentInstallJobRpcTarget, input: DaemonAgentInstallCancelRequest) =>
    invoke(target, RPC_METHODS.DAEMON_AGENTS_INSTALL_CANCEL, DaemonAgentInstallCancelRequestSchema, DaemonAgentInstallCancelResponseSchema, input, 'machines.agents.install.cancel');
export const listAgentInstallJobsRpc = (target: AgentInstallJobRpcTarget) =>
    invoke(target, RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST, DaemonAgentInstallListRequestSchema, DaemonAgentInstallListResponseSchema, {});
