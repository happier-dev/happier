import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { prepareAccountSettingsForDaemonSpawnIfNeeded } from '@/sync/ops/accountSettingsDaemonSpawnPreparation';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import {
    SessionConnectedServiceAuthSwitchReceiptSchema,
    type SessionConnectedServiceAuthSwitchReceipt,
    type SessionConnectedServiceAuthSwitchRpcParams,
} from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import { getActiveServerAccountScope, selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';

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
    return await machineRpcWithServerScope<SessionConnectedServiceAuthSwitchReceipt, SessionConnectedServiceAuthSwitchRpcParams>({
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

}
