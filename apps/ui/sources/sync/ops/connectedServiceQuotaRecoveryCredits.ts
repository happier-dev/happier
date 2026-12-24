import {
    buildRecoveryCreditConsumeIdempotencyKey,
    ConnectedServiceQuotaRecoveryCreditConsumeRequestV1Schema,
    ConnectedServiceQuotaRecoveryCreditConsumeResponseV1Schema,
    type ConnectedServiceId,
    type ConnectedServiceQuotaRecoveryCreditConsumeReceiptV1,
    type ConnectedServiceQuotaRecoveryCreditConsumeRequestV1,
    type ConnectedServiceQuotaRecoveryCreditConsumeResponseV1,
} from '@happier-dev/protocol';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';

import { t } from '@/text';
import { sanitizeEndpointErrorMessage } from '@/sync/runtime/connectivity/sanitizeEndpointErrorMessage';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';

/**
 * Answers that prove a machine never attempted the redemption: its daemon does not serve the
 * method, or has no consumer for the service. Every other failure may have spent the credit.
 */
const NOT_ATTEMPTED_ERROR_CODES: ReadonlySet<string> = new Set([
    RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
    'connected_service_quota_recovery_credit_unsupported',
]);

export type ConnectedServiceQuotaRecoveryCreditConsumeInput = Readonly<{
    machineId: string;
    /** Other machines able to redeem this account's credit, tried in order while none has attempted it. */
    fallbackMachineIds?: ReadonlyArray<string>;
    serverId?: string | null;
    serviceId: ConnectedServiceId;
    profileId: string;
    providerCreditId?: string | null;
    sourceSnapshotFetchedAtMs?: number | null;
}>;

function failure(
    errorCode: string,
    error: unknown = errorCode,
    receipt?: ConnectedServiceQuotaRecoveryCreditConsumeReceiptV1,
): ConnectedServiceQuotaRecoveryCreditConsumeResponseV1 {
    return {
        ok: false,
        errorCode,
        error: sanitizeEndpointErrorMessage(error) ?? t('common.error'),
        ...(receipt ? { receipt } : {}),
    };
}

export async function connectedServiceQuotaRecoveryCreditConsume(
    input: ConnectedServiceQuotaRecoveryCreditConsumeInput,
): Promise<ConnectedServiceQuotaRecoveryCreditConsumeResponseV1> {
    const machineId = input.machineId.trim();
    if (!machineId) return failure('machine_unavailable', 'machine_unavailable');
    const profileId = input.profileId.trim();
    const providerCreditId = typeof input.providerCreditId === 'string' && input.providerCreditId.trim().length > 0
        ? input.providerCreditId.trim()
        : undefined;

    const parsedPayload = ConnectedServiceQuotaRecoveryCreditConsumeRequestV1Schema.safeParse({
        serviceId: input.serviceId,
        profileId,
        idempotencyKey: buildRecoveryCreditConsumeIdempotencyKey({
            serviceId: input.serviceId,
            profileId,
            ...(providerCreditId ? { providerCreditId } : {}),
            ...(typeof input.sourceSnapshotFetchedAtMs === 'number' ? { sourceSnapshotFetchedAtMs: input.sourceSnapshotFetchedAtMs } : {}),
        }),
        ...(providerCreditId ? { providerCreditId } : {}),
    });
    if (!parsedPayload.success) return failure('invalid_parameters', 'invalid_parameters');

    // A machine can heartbeat as online while its daemon serves no RPC (restarting, wedged, outdated).
    // Every attempt carries the same idempotency key, so the provider sees one redemption.
    let result = await consumeOnMachine(machineId, input.serverId, parsedPayload.data);
    for (const fallbackMachineId of input.fallbackMachineIds ?? []) {
        if (result.ok || !NOT_ATTEMPTED_ERROR_CODES.has(result.errorCode)) return result;
        result = await consumeOnMachine(fallbackMachineId, input.serverId, parsedPayload.data);
    }
    return !result.ok && NOT_ATTEMPTED_ERROR_CODES.has(result.errorCode)
        ? failure(result.errorCode, t('connectedServices.quota.recoveryCreditMachineUnavailable'))
        : result;
}

async function consumeOnMachine(
    machineId: string,
    serverId: string | null | undefined,
    payload: ConnectedServiceQuotaRecoveryCreditConsumeRequestV1,
): Promise<ConnectedServiceQuotaRecoveryCreditConsumeResponseV1> {
    try {
        const response = await machineRpcWithServerScope<unknown, ConnectedServiceQuotaRecoveryCreditConsumeRequestV1>({
            machineId,
            serverId: serverId ?? undefined,
            method: RPC_METHODS.DAEMON_CONNECTED_SERVICE_QUOTA_RECOVERY_CREDIT_CONSUME,
            payload,
        });
        const parsedResponse = ConnectedServiceQuotaRecoveryCreditConsumeResponseV1Schema.safeParse(response);
        if (!parsedResponse.success) return failure('unsupported_response', 'unsupported_response');
        if (!parsedResponse.data.ok) {
            return failure(parsedResponse.data.errorCode, parsedResponse.data.error, parsedResponse.data.receipt);
        }
        return parsedResponse.data;
    } catch (error) {
        return failure(readRpcErrorCode(error) ?? 'machine_rpc_failed', error);
    }
}
