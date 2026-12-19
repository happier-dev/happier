import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD, ConnectedServicePoolSelectionGetResponseV1Schema,
    type ConnectedServicePoolSelectionGetRequestV1,
    type ConnectedServicePoolSelectionGetResponseV1 } from '@happier-dev/protocol/connect/connectedServicePoolSelection';
import * as artifactIntegrity from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import { serveAccountHomes, installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { ServerScopedMachineRpcParams } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcTypes';
import {
    DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2,
    selectConnectedServiceAuthGroupCandidate,
} from '../../../../../cli/src/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';

installDisconnectedServerSocketBoundary();
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const machineRpc = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
const { getUsageQueryResourceStore, usagePoolSelectionResourceProjection } = await import('@/sync/api/account/usageQueryResource');
afterEach(() => { vi.restoreAllMocks(); });

const request: ConnectedServicePoolSelectionGetRequestV1 = {
    machineId: 'selector-machine',
    group: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'work' },
    providerLimitId: 'weekly',
};
const preferred = { profileId: 'preferred', priority: 1, createdAtMs: 2, enabled: true, leastLimitedScore: 90 };
const selected = { profileId: 'sticky', priority: 2, createdAtMs: 1, enabled: true, leastLimitedScore: 50 };
const response: ConnectedServicePoolSelectionGetResponseV1 = {
    group: request.group, observedAtMs: 100,
    selection: { selected, reason: 'selected', excluded: [{ profileId: 'cooling', reason: 'cooldown', retryAtMs: 200 }],
        decisionTrace: { activeProfileId: selected.profileId, reason: 'selected', strategy: 'priority',
            selectionBasis: 'active_stickiness', sticky: true, orderedEligibleCandidates: [preferred, selected],
            candidates: [{ profileId: selected.profileId, decision: 'selected', quotaEvidence: { status: 'fresh', remainingPercent: 50 } },
                { profileId: preferred.profileId, decision: 'eligible', quotaEvidence: { status: 'stale_or_missing' } }],
        },
    },
};

async function serveSelectionHome(key: string) {
    const bridge = await loadSyncSingletonForTests();
    const restoreExecutor = await installRealActionExecutorModuleLoader();
    const homes = await serveAccountHomes({ homes: [
        { key, serverUrl: `https://usage-selection-${key}.test`, accountId: `${key}-account` },
    ], route: () => undefined });
    const account = await captureLazyActionAccountContext(homes.homes[key]!.id);
    return { account, dispose: async () => { account.dispose(); await homes.dispose(); restoreExecutor(); bridge.dispose(); } };
}

function selectionEntry(account: Awaited<ReturnType<typeof captureLazyActionAccountContext>>) {
    const entry = getUsageQueryResourceStore(account).getEntry({ hostRead: 'connectedServices.pools.selection.get', input: request });
    const projected = entry.select(usagePoolSelectionResourceProjection, snapshot => snapshot);
    return { async refresh() { await entry.refresh(); return projected.getSnapshot(); } };
}

describe('Usage qualified pool selection Resource', () => {
    it('reads the exact captured Home and preserves U3 sticky selection independently of preference order', async () => {
        const bridge = await loadSyncSingletonForTests();
        const restoreExecutor = await installRealActionExecutorModuleLoader();
        const homes = await serveAccountHomes({ homes: [
            { key: 'target', serverUrl: 'https://usage-selection-target.test', accountId: 'target-account' },
            { key: 'focused', serverUrl: 'https://usage-selection-focused.test', accountId: 'focused-account' },
        ], route: () => undefined });
        const account = await captureLazyActionAccountContext(homes.homes.target!.id);
        // Substitute only the Machine RPC network transport. Account capture, ordinary
        // Action admission, U3 qualified validation and decision projection stay real.
        vi.spyOn(machineRpc, 'machineRpcWithServerScope').mockImplementation(async <R, A>(input: ServerScopedMachineRpcParams<A>) => {
            expect(input).toMatchObject({ serverId: account.serverId, accountId: 'target-account',
                machineId: request.machineId, method: CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD, payload: request });
            input.onIssued?.();
            // The transport is generic; the real U3 Action schema validates its reply.
            return response as R;
        });
        try {
            expect(await selectionEntry(account).refresh()).toMatchObject({ value: response });
        } finally { account.dispose(); await homes.dispose(); restoreExecutor(); bridge.dispose(); }
    });

    it('publishes typed selections without serializing or re-parsing them until transport reads', async () => {
        const fixture = await serveSelectionHome('typed');
        const readDaemonSelection = (observedAtMs: number) => ({
            group: request.group,
            observedAtMs,
            activeAccountRef: { service: request.group.service, accountId: 'sticky' },
            activeSince: { accountId: 'sticky', atMs: 42 },
            selection: selectConnectedServiceAuthGroupCandidate({
                nowMs: observedAtMs,
                activeProfileId: 'sticky',
                policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority' },
                members: [
                    { profileId: 'sticky', priority: 1, createdAtMs: 1, enabled: true },
                    { profileId: 'cooling', priority: 2, createdAtMs: 2, enabled: true },
                ],
                memberStatesByProfileId: new Map([['cooling', { cooldownUntilMs: 200 }]]),
                allowCurrentProfileRetry: true,
                providerLimitId: request.providerLimitId,
            }),
        } satisfies ConnectedServicePoolSelectionGetResponseV1);
        let reply = readDaemonSelection(100);
        vi.spyOn(machineRpc, 'machineRpcWithServerScope').mockImplementation(async <R, A>(input: ServerScopedMachineRpcParams<A>) => {
            input.onIssued?.();
            return reply as R;
        });
        const hash = vi.spyOn(artifactIntegrity, 'computePluginUiArtifactSha256DigestV1');
        const parse = vi.spyOn(ConnectedServicePoolSelectionGetResponseV1Schema, 'parse');
        const entry = getUsageQueryResourceStore(fixture.account).getEntry({ hostRead: 'connectedServices.pools.selection.get', input: request });
        const selected = entry.select(usagePoolSelectionResourceProjection, snapshot => snapshot);
        const selectionHashes = () => hash.mock.calls.filter(([bytes]) =>
            new TextDecoder().decode(bytes).startsWith('{"group":')).length;
        try {
            const first = await entry.refresh();
            expect(selected.getSnapshot().value).toEqual(reply);
            expect(selected.getSnapshot().value).toMatchObject({
                selection: { excluded: [{ profileId: 'cooling', reason: 'cooldown', retryAtMs: 200 }] },
            });
            reply = readDaemonSelection(200);
            const changed = await entry.refresh();
            expect(selected.getSnapshot().value).toEqual(reply);
            expect(selected.getSnapshot().value).toMatchObject({ selection: {
                excluded: [], decisionTrace: { orderedEligibleCandidates: [{ profileId: 'sticky' }, { profileId: 'cooling' }] },
            } });
            expect(changed.value !== first.value).toBe(true);
            expect.soft(selectionHashes(), 'selection hashes across two typed reads').toBe(0);
            expect.soft(parse.mock.calls.length, 'pool parses across two typed reads, one per Machine reply').toBe(2);

            const content = changed.value!;
            expect(JSON.parse(new TextDecoder().decode(content.bytes))).toEqual(reply);
            expect(content.digest).toBe(artifactIntegrity.computePluginUiArtifactSha256DigestV1(content.bytes));
        } finally { hash.mockRestore(); parse.mockRestore(); await fixture.dispose(); }
    });

    it('keeps U3 unavailable evidence explicit and refuses a foreign qualified group through its real validator', async () => {
        const fixture = await serveSelectionHome('unavailable');
        let reply: unknown = { status: 'unavailable', code: 'connected_account_daemon_owner_unavailable' };
        vi.spyOn(machineRpc, 'machineRpcWithServerScope').mockImplementation(async <R, A>(input: ServerScopedMachineRpcParams<A>) => {
            input.onIssued?.();
            return reply as R;
        });
        try {
            const read = selectionEntry(fixture.account);
            expect(await read.refresh()).toMatchObject({ value: reply });
            reply = { ...response, group: { ...request.group, groupId: 'foreign' } };
            expect(await read.refresh()).toMatchObject({ error: { code: 'qualified_connected_accounts_inconsistent_peer' } });
        } finally { fixture.dispose(); }
    });

    it('withholds a late Machine response when its captured Home Account retires', async () => {
        const fixture = await serveSelectionHome('retired');
        const issued = Promise.withResolvers<AbortSignal | undefined>();
        const late = Promise.withResolvers<typeof response>();
        vi.spyOn(machineRpc, 'machineRpcWithServerScope').mockImplementation(async <R, A>(input: ServerScopedMachineRpcParams<A>) => {
            input.onIssued?.();
            issued.resolve(input.signal);
            return await late.promise as R;
        });
        try {
            const read = selectionEntry(fixture.account);
            const pending = read.refresh();
            const signal = await issued.promise;
            // The real credential publisher retires the captured Account even when this Home is not active.
            expect(await TokenStorage.removeCredentialsForServerUrl(fixture.account.endpointUrl,
                { serverId: fixture.account.serverId })).toBe(true);
            expect(fixture.account.accountLifetime.isCurrent()).toBe(false);
            expect(signal?.aborted).toBe(true);
            late.resolve(response);
            expect((await pending).value).toBeUndefined();
            expect((await read.refresh()).value).toBeUndefined();
        } finally { late.resolve(response); await fixture.dispose(); }
    });
});
