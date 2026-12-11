import { CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD, CONNECTED_ACCOUNT_AUTHENTICATION_READ_RPC_METHOD, ConnectedAccountAuthenticationReadRequestV1Schema, type ConnectedAccountAuthenticationCommandRequest, CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD, ConnectedAccountAttemptResponseSchema, ConnectedAccountAuthenticationCommandRequestSchema, ConnectedAccountControlCommandRequestSchema, ConnectedAccountDaemonCommandSchema, ConnectedAccountDaemonControlCommandSchema, ConnectedAccountDaemonControlResponseSchema } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import type { ConnectedAccountDaemonCommand } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { TeamCredentialQuotaReadRequest, TeamCredentialQuotaReadResult } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { asProtocolZod } from '@happier-dev/protocol/plugins/actions/internalProtocolZodAdapter';
import { SessionIdSchema } from '@happier-dev/protocol/sessions/idsV1';
import * as z from 'zod/mini';
import {
    CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD,
    CONNECTED_SERVICE_POOL_SELECTION_BATCH_RPC_METHOD,
    ConnectedServicePoolSelectionBatchRequestV1Schema,
    ConnectedServicePoolSelectionGetRequestV1Schema,
    ConnectedServicePoolSelectionGetResponseV1Schema,
    type ConnectedServicePoolSelectionBatchResponseV1,
    type ConnectedServicePoolSelectionGetRequestV1,
    type ConnectedServicePoolSelectionGetResponseV1,
} from '@happier-dev/protocol/connect/connectedServicePoolSelection';
import { sameQualifiedConnectedAccountGroupRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountProjectionsV4';

import type {
    ConnectedAccountDaemonRuntime,
} from '@/daemon/connectedServices/ConnectedAccountDaemonRuntime';

import type { RpcHandlerContext, RpcHandlerRegistrar } from '../rpc/types';

export type TeamCredentialQuotaRead = (request: TeamCredentialQuotaReadRequest) => Promise<TeamCredentialQuotaReadResult>;

const TeamCredentialQuotaMachineRequestSchema = z.strictObject({
    resourceId: z.string().check(z.trim(), z.minLength(1)),
    sessionId: z.optional(asProtocolZod(SessionIdSchema)),
});

export type ConnectedServicePoolSelectionRead = (
    request: ConnectedServicePoolSelectionGetRequestV1,
    context?: RpcHandlerContext,
) => Promise<ConnectedServicePoolSelectionGetResponseV1>;

function parsePoolSelection(
    raw: unknown,
    request: ConnectedServicePoolSelectionGetRequestV1,
): ConnectedServicePoolSelectionGetResponseV1 {
    const parsed = ConnectedServicePoolSelectionGetResponseV1Schema.safeParse(raw);
    if (!parsed.success || ('group' in parsed.data && !sameQualifiedConnectedAccountGroupRef(parsed.data.group, request.group))) {
        return { status: 'unavailable', code: 'connected_account_daemon_response_invalid' };
    }
    return parsed.data;
}

export {
    CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD,
    CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD,
    ConnectedAccountAttemptResponseSchema as ConnectedAccountAuthenticationCommandResponseSchema,
    ConnectedAccountAuthenticationCommandRequestSchema,
    ConnectedAccountControlCommandRequestSchema,
    ConnectedAccountDaemonCommandSchema,
    ConnectedAccountDaemonControlCommandSchema,
    ConnectedAccountDaemonControlResponseSchema,
};

function unavailable(
    code:
        | 'connected_account_daemon_owner_unavailable'
        | 'connected_account_daemon_runtime_unavailable',
    command?: ConnectedAccountDaemonCommand,
) {
    return Object.freeze({
        status: 'unavailable' as const,
        ...(
            command && 'attemptId' in command
                ? { attemptId: command.attemptId }
                : {}
        ),
        code,
    });
}

export function registerMachineConnectedAccountRpcHandlers(params: Readonly<{
    rpcHandlerManager: RpcHandlerRegistrar;
    machineId: string;
    getRuntime(): ConnectedAccountDaemonRuntime | null;
    getPoolSelectionRead?(): ConnectedServicePoolSelectionRead | null;
    getTeamCredentialQuotaRead?(): TeamCredentialQuotaRead | null;
}>): void {
    params.rpcHandlerManager.registerHandler(
        RPC_METHODS.DAEMON_TEAM_CREDENTIAL_QUOTA_READ,
        async (raw: unknown, context): Promise<TeamCredentialQuotaReadResult> => {
            const admission = context?.machineAdmission;
            if (!context || !admission || admission.actorAccountId !== admission.custodianAccountId) {
                return { ok: false, reasonCode: 'access_removed' };
            }
            if (context.contentMode !== 'e2ee' && !context.verifiedLocalPeer) {
                return { ok: false, reasonCode: 'quota_unavailable', reason: 'confidential_path_unavailable' };
            }
            const request = TeamCredentialQuotaMachineRequestSchema.parse(raw);
            const read = params.getTeamCredentialQuotaRead?.();
            return read ? await read({ ...request, signal: context.signal })
                : { ok: false, reasonCode: 'quota_unavailable' };
        },
    );
    params.rpcHandlerManager.registerHandler(
        CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD,
        async (raw: unknown, context) => {
            const request = ConnectedServicePoolSelectionGetRequestV1Schema.parse(raw);
            if (request.machineId !== params.machineId) return unavailable('connected_account_daemon_owner_unavailable');
            const read = params.getPoolSelectionRead?.();
            if (!read) return unavailable('connected_account_daemon_runtime_unavailable');
            const isCurrent = async () => !context?.signal.aborted
                && (!context?.verifyMachineAdmissionCurrent || await context.verifyMachineAdmissionCurrent());
            try {
                if (!await isCurrent()) return unavailable('connected_account_daemon_owner_unavailable');
                const result = await read(request, context);
                if (!await isCurrent()) return unavailable('connected_account_daemon_owner_unavailable');
                return parsePoolSelection(result, request);
            } catch {
                return unavailable('connected_account_daemon_runtime_unavailable');
            }
        },
    );
    params.rpcHandlerManager.registerHandler(
        CONNECTED_SERVICE_POOL_SELECTION_BATCH_RPC_METHOD,
        async (raw: unknown, context): Promise<ConnectedServicePoolSelectionBatchResponseV1> => {
            const { machineId, groups } = ConnectedServicePoolSelectionBatchRequestV1Schema.parse(raw);
            if (machineId !== params.machineId || !context?.sendPoolSelectionResult) return unavailable('connected_account_daemon_owner_unavailable');
            const send = context.sendPoolSelectionResult;
            const read = params.getPoolSelectionRead?.();
            if (!read) return unavailable('connected_account_daemon_runtime_unavailable');
            context.signal.throwIfAborted();
            let remaining = groups.length;
            const results = await Promise.all(groups.map(async (group, index) => {
                const request = { machineId, ...group };
                const result = await Promise.resolve().then(() => read(request, context)).then(
                    value => parsePoolSelection(value, request),
                    () => unavailable('connected_account_daemon_runtime_unavailable'),
                );
                context.signal.throwIfAborted();
                const frame = { index, result };
                remaining -= 1;
                if (remaining === 0) return frame;
                await send(frame);
                return undefined;
            }));
            // The request schema guarantees at least two groups. Exactly the last to settle returns its result.
            return results.find(frame => frame !== undefined)!;
        },
    );
    async function executeAuthenticationCommand(request: ConnectedAccountAuthenticationCommandRequest, context?: RpcHandlerContext) {
        if (request.machineId !== params.machineId) {
            return unavailable(
                'connected_account_daemon_owner_unavailable',
                request.command,
            );
        }
        const runtime = params.getRuntime();
        if (!runtime) {
            return unavailable(
                'connected_account_daemon_runtime_unavailable',
                request.command,
            );
        }
        try {
            const result = await runtime.execute(request.command, {
                signal: context?.signal,
            });
            const parsed =
                ConnectedAccountAttemptResponseSchema.safeParse(result);
            return parsed.success
                ? parsed.data
                : unavailable(
                    'connected_account_daemon_runtime_unavailable',
                    request.command,
                );
        } catch (error) {
            if (
                error
                && typeof error === 'object'
                && 'code' in error
                && error.code ===
                    'connected_account_attempt_cleanup_pending'
                && 'attemptId' in error
                && typeof error.attemptId === 'string'
            ) {
                return {
                    status: 'cleanupPending' as const,
                    attemptId: error.attemptId,
                    code:
                        'connected_account_attempt_cleanup_pending' as const,
                };
            }
            return unavailable(
                'connected_account_daemon_runtime_unavailable',
                request.command,
            );
        }
    }
    params.rpcHandlerManager.registerHandler(
        CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD,
        (raw, context) => executeAuthenticationCommand(ConnectedAccountAuthenticationCommandRequestSchema.parse(raw), context),
    );
    params.rpcHandlerManager.registerHandler(
        CONNECTED_ACCOUNT_AUTHENTICATION_READ_RPC_METHOD,
        (raw, context) => executeAuthenticationCommand(ConnectedAccountAuthenticationReadRequestV1Schema.parse(raw), context),
    );
    params.rpcHandlerManager.registerHandler(
        CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD,
        async (raw, context) => {
            const request =
                ConnectedAccountControlCommandRequestSchema.parse(raw);
            if (request.machineId !== params.machineId) {
                return {
                    status: 'unavailable' as const,
                    code: 'connected_account_daemon_owner_unavailable',
                };
            }
            const runtime = params.getRuntime();
            if (!runtime) {
                return {
                    status: 'unavailable' as const,
                    code: 'connected_account_daemon_runtime_unavailable',
                };
            }
            try {
                const result = await runtime.control(request.command, {
                    signal: context?.signal,
                });
                const parsed =
                    ConnectedAccountDaemonControlResponseSchema.safeParse(
                        result,
                    );
                return parsed.success
                    ? parsed.data
                    : {
                        status: 'unavailable' as const,
                        code: 'connected_account_daemon_response_invalid',
                    };
            } catch {
                return {
                    status: 'unavailable' as const,
                    code: 'connected_account_daemon_runtime_unavailable',
                };
            }
        },
    );
}
