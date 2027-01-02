import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { prepareAccountSettingsForDaemonSpawnIfNeeded } from '@/sync/ops/accountSettingsDaemonSpawnPreparation';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { ConnectedServiceBindingsV2IngressSchema, type ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { Metadata } from '@happier-dev/session-core/state';
import {
    SessionConnectedServiceAuthSwitchReceiptSchema,
    type SessionConnectedServiceAuthSwitchReceipt,
    type SessionConnectedServiceAuthSwitchRpcParams,
} from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import { getActiveServerAccountScope, selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { readMachineActionRpcResult } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';

export const SESSION_CONNECTED_SERVICE_AUTH_SWITCH_MACHINE_RPC_METHOD =
    RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_SWITCH;

export type {
    SessionConnectedServiceAuthSwitchErrorCode,
    SessionConnectedServiceAuthSwitchReceipt as SessionConnectedServiceAuthSwitchResult,
    SessionConnectedServiceAuthSwitchServiceReceipt as SessionConnectedServiceAuthSwitchServiceResult,
} from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';

/** Read the same settled receipt after direct execution or reviewed replay. */
export function readSessionConnectedServiceAuthSwitchActionResult(result: ActionExecuteResult): SessionConnectedServiceAuthSwitchReceipt {
    if (!result.ok) {
        const receipt = SessionConnectedServiceAuthSwitchReceiptSchema.safeParse(result.details);
        if (receipt.success && !receipt.data.ok) return receipt.data;
    }
    requireActionSuccess(result);
    return SessionConnectedServiceAuthSwitchReceiptSchema.parse(result.result);
}

/** A shared computer applies the choice. The guest still owns the Session record. */
export async function settleGuestSessionConnectedServiceAuthSwitch(result: ActionExecuteResult, input: Readonly<{
    bindings: ConnectedServiceBindingsV2;
    writeOwnerMetadata: (update: (metadata: Metadata) => Metadata) => Promise<void>;
}>): Promise<SessionConnectedServiceAuthSwitchReceipt> {
    const receipt = readSessionConnectedServiceAuthSwitchActionResult(result);
    if (!receipt.ok) return receipt;

    try {
        await input.writeOwnerMetadata(metadata => {
            const current = ConnectedServiceBindingsV2IngressSchema.safeParse(metadata.connectedServices);
            const previousUpdatedAt = metadata.connectedServicesUpdatedAt;
            const connectedServicesUpdatedAt = typeof previousUpdatedAt === 'number' && Number.isFinite(previousUpdatedAt)
                ? Math.max(Date.now(), previousUpdatedAt + 1)
                : Date.now();
            return {
                ...metadata,
                connectedServices: { v: 2, bindingsByServiceId: {
                    ...(current.success ? current.data.bindingsByServiceId : {}),
                    ...input.bindings.bindingsByServiceId,
                } },
                connectedServicesUpdatedAt,
                deferredGuestConnectedAccountSelectionV1: receipt.deferredGuestSelectionUpdatedAt === undefined
                    ? undefined
                    : { selectionUpdatedAt: receipt.deferredGuestSelectionUpdatedAt, bindingsUpdatedAt: connectedServicesUpdatedAt },
            };
        });
    } catch {
        return { ok: false, errorCode: 'partial_applied_pending_reconciliation', diagnostics: { failurePhase: 'metadata' } };
    }
    return receipt;
}

export async function readSessionConnectedServiceAuthOptions(
    params: Readonly<{ sessionId: string; machineId: string; serverId?: string | null; accountId?: string; includeManualPinnedLegs?: true }>,
    context: ActionExecutorContext,
): Promise<unknown> {
    return await machineRpcWithServerScope({
        machineId: params.machineId,
        serverId: params.serverId ?? null,
        ...(params.accountId ? { accountId: params.accountId } : {}),
        method: RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_OPTIONS,
        payload: { sessionId: params.sessionId, ...(params.includeManualPinnedLegs ? { includeManualPinnedLegs: true } : {}) },
        authorization: { kind: 'session.read', sessionId: params.sessionId },
        ...(context.actionRequestId ? { requestId: context.actionRequestId } : {}),
        ...(context.signal ? { signal: context.signal } : {}),
    });
}

export async function setSessionConnectedServiceAuthBinding({ machineId, serverId, ...params }: Readonly<SessionConnectedServiceAuthSwitchRpcParams & {
    machineId: string;
    serverId?: string | null;
}>, accountScope?: ServerAccountScope): Promise<SessionConnectedServiceAuthSwitchReceipt> {
    const activeScope = getActiveServerAccountScope();
    const canPrepareFocusedSettings = accountScope
        ? areServerAccountScopesEqual(accountScope, activeScope)
        : !serverId || selectActiveServerAccountScopeForServer(activeScope, serverId) !== null;
    const accountSettingsPreparation = canPrepareFocusedSettings
        ? await prepareAccountSettingsForDaemonSpawnIfNeeded(params.accountSettingsVersionHint)
        : undefined;
    const accountSettingsVersionHint = typeof params.accountSettingsVersionHint === 'number'
        ? params.accountSettingsVersionHint
        : accountSettingsPreparation?.accountSettingsVersionHint;
    const result = await machineRpcWithServerScope<SessionConnectedServiceAuthSwitchReceipt, SessionConnectedServiceAuthSwitchRpcParams>({
        machineId,
        serverId: serverId ?? accountScope?.serverId ?? null,
        ...(accountScope ? { accountId: accountScope.accountId } : {}),
        method: SESSION_CONNECTED_SERVICE_AUTH_SWITCH_MACHINE_RPC_METHOD,
        authorization: { kind: 'session.write', sessionId: params.sessionId },
        // This is a non-idempotent session mutation. Once emitted, the scoped
        // transport must surface uncertainty instead of retrying it on another route.
        onIssued: () => {},
        payload: {
            ...params,
            ...(typeof accountSettingsVersionHint === 'number' ? { accountSettingsVersionHint } : {}),
        },
    });
    return readMachineActionRpcResult(result);
}
