import { projectTeamCredentialQuotaReadResult } from '@happier-dev/protocol/connect/connectedServiceComparableQuota';
import { isMachineOnlineV1 } from '@happier-dev/protocol/machines/machineReachabilityV1';
import {
    PROVIDER_BROKER_OPEN_HTTP_PATH_V1, ProviderBrokerQuotaOpenResponseV4Schema, TeamCredentialQuotaReadResultSchema,
    type ProviderBrokerQuotaOpenRequestV4, type TeamCredentialQuotaReadResult,
} from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { readProductionMachineRpcLocalMachineId } from '@/sync/domains/machines/peer/mediation/rpc/productionRoute';
import { readMachineOnlineGraceMsFromEnv } from '@/sync/domains/machines/reachability/machinePresence';
import { isMachineRequestReachabilityFailure } from '@/sync/domains/machines/reachability/machineReachability';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { fetchLiveOwnedMachineRows } from '@/sync/engine/machines/syncMachines';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { readSessionSnapshotForAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';

import type { LazyActionAccountContext } from './actionAccountContext';

export async function readTeamCredentialQuotaForUi(
    account: LazyActionAccountContext,
    input: Readonly<{ resourceId: string }>,
    signal: AbortSignal,
): Promise<TeamCredentialQuotaReadResult> {
    const body = { v: 4, resourceId: input.resourceId, consumer: { kind: 'quota_read' } } satisfies ProviderBrokerQuotaOpenRequestV4;
    const response = await account.request(PROVIDER_BROKER_OPEN_HTTP_PATH_V1, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
    });
    const parsed = ProviderBrokerQuotaOpenResponseV4Schema.safeParse(await response.json().catch(() => null));
    account.assertCurrent();
    if (!parsed.success) return { ok: false, reasonCode: response.status === 400 || response.status === 404 ? 'update_required' : 'broker_unavailable' };
    const opened = parsed.data;
    if (opened.ok) return response.ok && opened.routes.length === 0
        ? projectTeamCredentialQuotaReadResult(opened.plainWindows)
        : { ok: false, reasonCode: 'broker_unavailable' };
    if (opened.reasonCode !== 'machine_required') return opened;
    return await readTeamCredentialQuotaFromUiMachine(account, input, signal);
}

/** Continue Home's broker opening on the recipient's confidential Machine path. */
export async function readTeamCredentialQuotaFromUiMachine(
    account: LazyActionAccountContext,
    input: Readonly<{ resourceId: string; sessionId?: string }>,
    signal?: AbortSignal,
): Promise<TeamCredentialQuotaReadResult> {
    const { sessionId } = input;
    const localMachineId = readProductionMachineRpcLocalMachineId(account.serverId);
    const [mode, rows, sessionMachineId] = await Promise.all([
        account.resolveAccountMode(signal),
        fetchLiveOwnedMachineRows({ credentials: account.credentials, accountId: account.accountId,
            request: account.request, readTransport: account.readTransport, signal, compactRevoked: true, daemonStateScope: 'active' }),
        sessionId === undefined ? undefined : runWithServerRequestAuthorityForServerAccountScope({
            scope: account.accountLifetime.scope, activeRequest: account.request, signal,
        }, async authority => {
            const { session } = await readSessionSnapshotForAuthority({ authority, sessionId, includeTurns: false,
                includeMetadataTupleMutationSnapshot: false, signal, isCurrent: account.accountLifetime.isCurrent });
            return resolveSessionMachineId(readSessionOwnerMetadataView(session));
        }),
    ]);
    account.assertCurrent();
    // The census carries Home's presence answer before it is published into the UI store.
    const now = Date.now();
    const graceMs = readMachineOnlineGraceMsFromEnv();
    const online = rows.filter(row => (sessionId === undefined || row.id === sessionMachineId) && isMachineOnlineV1(row, now, graceMs));
    if (online.length === 0) return { ok: false, reasonCode: 'quota_unavailable', reason: 'no_online_machine' };
    const local = online.find(row => row.id === localMachineId);
    if (!local && mode === 'plain') return { ok: false, reasonCode: 'quota_unavailable', reason: 'confidential_path_unavailable' };
    const machine = local ?? online[0]!;
    try {
        const result = await machineRpcWithServerScope({
            serverId: account.serverId, accountId: account.accountId, machineId: machine.id,
            method: RPC_METHODS.DAEMON_TEAM_CREDENTIAL_QUOTA_READ, payload: input, signal,
            // A remote requester uses its existing encrypted Socket RPC. The
            // receiver checks the exact admitted codec before opening quota.
            ...(mode === 'e2ee' ? { onContentMode: () => undefined } : {}),
        });
        account.assertCurrent();
        const projection = TeamCredentialQuotaReadResultSchema.safeParse(result);
        return projection.success ? projection.data : { ok: false, reasonCode: 'broker_unavailable' };
    } catch (error) {
        signal?.throwIfAborted();
        account.assertCurrent();
        if (mode === 'e2ee' && isMachineRequestReachabilityFailure(error)) {
            return { ok: false, reasonCode: 'quota_unavailable', reason: 'no_online_machine' };
        }
        return mode === 'plain'
            ? { ok: false, reasonCode: 'quota_unavailable', reason: 'confidential_path_unavailable' }
            : { ok: false, reasonCode: 'broker_unavailable' };
    }
}
