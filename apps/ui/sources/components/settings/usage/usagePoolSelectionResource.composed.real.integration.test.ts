import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD, ConnectedServicePoolSelectionGetResponseV1Schema,
    type ConnectedServicePoolSelectionGetRequestV1 } from '@happier-dev/protocol/connect/connectedServicePoolSelection';
import { QualifiedConnectedAccountGroupV4Schema, QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import * as artifactIntegrity from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import { installRealActionExecutorModuleLoader, serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { ServerScopedMachineRpcParams } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcTypes';
import axios from '../../../../../cli/src/api/client/credentialAxios';
import { registerMachineConnectedAccountRpcHandlers, type ConnectedServicePoolSelectionRead } from '../../../../../cli/src/api/machine/rpcHandlers.connectedAccounts';
import type { RpcHandler } from '../../../../../cli/src/api/rpc/types';
import { configuration, reloadConfiguration } from '../../../../../cli/src/configuration';
import { createDaemonSessionMutationCustody } from '../../../../../cli/src/daemon/connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '../../../../../cli/src/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { startDaemonSessionControlRuntime } from '../../../../../cli/src/daemon/startup/startDaemonSessionControlRuntime';

installDisconnectedServerSocketBoundary();
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const machineRpc = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
const { getUsageQueryResourceStore, usagePoolSelectionResourceProjection } = await import('@/sync/api/account/usageQueryResource');

it('keeps daemon-produced pool selections typed until a transport reader needs bytes', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-usage-pool-'));
    const previousHome = process.env.HAPPIER_HOME_DIR;
    process.env.HAPPIER_HOME_DIR = home;
    reloadConfiguration();
    const request: ConnectedServicePoolSelectionGetRequestV1 = {
        machineId: 'selection-machine',
        group: { service: { pluginId: 'example.accounts', localId: 'service' }, groupId: 'pool' },
        providerLimitId: 'weekly',
    };
    const bridge = await loadSyncSingletonForTests();
    const restoreExecutor = await installRealActionExecutorModuleLoader();
    const homes = await serveAccountHomes({ homes: [{ key: 'main', serverUrl: 'https://pool.home.test', accountId: 'pool-account' }],
        route: () => undefined });
    const account = await captureLazyActionAccountContext(homes.homes.main!.id);
    const credentials = { token: 'fixture-token', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(1) } };
    const custody = createDaemonSessionMutationCustody({ credentials });
    let daemon: Awaited<ReturnType<typeof startDaemonSessionControlRuntime>> | undefined;
    const handlers = new Map<string, RpcHandler>();
    let read: ConnectedServicePoolSelectionRead | null = null;
    registerMachineConnectedAccountRpcHandlers({
        machineId: request.machineId, getRuntime: () => null, getPoolSelectionRead: () => read,
        rpcHandlerManager: { registerHandler: (method, handler) => { handlers.set(method, handler); } },
    });
    const members = ['sticky', 'cooling'].map((connectedAccountId, index) => ({
        v: 1 as const, connectedAccountId, enabled: true, priority: index + 1, state: {}, createdAt: 1, updatedAt: 1,
    }));
    const accounts = members.map(({ connectedAccountId }) => QualifiedConnectedAccountProfileV4Schema.parse({
        ref: { service: request.group.service, accountId: connectedAccountId }, status: 'connected',
        authenticationModeId: 'oauth', revisionSemantics: 'revisioned', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
        configurationReady: true, configurationRevision: null, scopes: [],
    }));
    const retryAtMs = Date.now() + 60_000;
    let cooling = true;
    const homeHttp = vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/v4/connect/qualified/group') return { status: 200, data: { group: QualifiedConnectedAccountGroupV4Schema.parse({
            v: 1, ref: request.group, incarnation: 'fixture-pool', displayName: null,
            policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority' },
            activeConnectedAccountId: 'sticky', generation: 1, runtimeStateRevision: Number(!cooling),
            state: { activeSince: { accountId: 'sticky', atMs: 42 } }, createdAt: 1, updatedAt: 1,
            members: members.map(member => cooling && member.connectedAccountId === 'cooling'
                ? { ...member, state: { cooldownUntilMs: retryAtMs } } : member),
        }) } };
        if (path === '/v4/connect/qualified/accounts') return { status: 200, data: { service: request.group.service, accounts } };
        throw new Error(`Unexpected Home request: ${path}`);
    });
    const hash = vi.spyOn(artifactIntegrity, 'computePluginUiArtifactSha256DigestV1');
    const parse = vi.spyOn(ConnectedServicePoolSelectionGetResponseV1Schema, 'parse');
    let machineParses = 0;
    const transport = vi.spyOn(machineRpc, 'machineRpcWithServerScope').mockImplementation(async <R, A>(input: ServerScopedMachineRpcParams<A>) => {
        expect(input.method).toBe(CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD);
        input.onIssued?.();
        const before = parse.mock.calls.length;
        const reply: unknown = await handlers.get(input.method)!(input.payload);
        machineParses += parse.mock.calls.length - before;
        return reply as R;
    });
    try {
        daemon = await startDaemonSessionControlRuntime({ machineId: request.machineId, serverId: account.serverId,
            serverBaseUrl: configuration.apiServerUrl, credentials, api: {} as never, daemonSessionMutationCustody: custody,
            connectedServicesMaterializationBaseDir: join(home, 'connected-services'),
            getConnectedServiceRefreshCoordinator: () => null, getConnectedServiceQuotasCoordinator: () => null,
            resolveQualifiedConnectedAccountV4Support: () => 'advertised', onConnectedServicePoolSelectionReadReady: callback => { read = callback; },
            trackedSessionsByKey: new Map(), spawnAwaiterByKey: new Map(), spawnResultResolverByKey: new Map(), spawnWebhookTimeoutByKey: new Map(),
            getApiMachineForSessions: () => null, spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(),
            connectedServicesRestartRequestedSessions: new Set(), beforeShutdown: async () => {}, onHappySessionWebhook: async () => {},
            requestShutdown: () => {}, processEnv: {},
        });
        const entry = getUsageQueryResourceStore(account).getEntry({ hostRead: 'connectedServices.pools.selection.get', input: request });
        const selected = entry.select(usagePoolSelectionResourceProjection, snapshot => snapshot);
        await entry.refresh();
        const first = selected.getSnapshot().value;
        expect(first).toMatchObject({ group: request.group,
            activeSince: { accountId: 'sticky', atMs: 42 },
            selection: { excluded: [{ profileId: 'cooling', reason: 'cooldown', retryAtMs }] },
        });
        cooling = false;
        const changed = await entry.refresh();
        const second = selected.getSnapshot().value;
        expect(second).toMatchObject({ selection: {
            excluded: [], decisionTrace: { orderedEligibleCandidates: [{ profileId: 'sticky' }, { profileId: 'cooling' }] },
        } });
        expect(second).not.toBe(first);
        expect(hash.mock.calls.filter(([bytes]) => new TextDecoder().decode(bytes).startsWith('{"group":'))).toHaveLength(0);
        expect(parse.mock.calls.length - machineParses).toBe(2);
        const content = changed.value!;
        expect(JSON.parse(new TextDecoder().decode(content.bytes))).toEqual(second);
        expect(content.digest).toBe(artifactIntegrity.computePluginUiArtifactSha256DigestV1(content.bytes));
    } finally {
        transport.mockRestore();
        parse.mockRestore();
        hash.mockRestore();
        homeHttp.mockRestore();
        await daemon?.stopControlServer();
        await custody.close();
        account.dispose();
        await homes.dispose();
        restoreExecutor();
        bridge.dispose();
        if (previousHome === undefined) delete process.env.HAPPIER_HOME_DIR;
        else process.env.HAPPIER_HOME_DIR = previousHome;
        reloadConfiguration();
        await rm(home, { recursive: true, force: true });
    }
});
