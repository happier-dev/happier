import { afterEach, expect, it } from 'vitest';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import {
    createProviderSettingsAccountHarness,
    createProviderSettingsHarness,
    installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const rpc = createProviderSettingsHarness();
installProviderSettingsRpcBoundary(rpc);
const home = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();
const { captureLazyActionAccountContext } = await import('../actions/actionAccountContext');
const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
const { readControllerConnectedAccountReadiness } = await import('./readControllerConnectedAccountReadiness');

afterEach(async () => { standardCleanup(); await home.reset(); rpc.reset(); });

it('reads the captured Account purpose and profile while the controller projection is in flight', async () => {
    const machineId = '6a37defb-c9fd-46bd-8b59-5a341cf630a9';
    const machine = createMachineFixture({ id: machineId, active: true, activeAt: Date.now() });
    rpc.state.machines.push(machine);
    const method = RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE;
    const heldProjection = createDeferred<void>();
    const projectionStarted = createDeferred<void>();
    let holdProjection = false;
    rpc.intercept(method, async () => {
        if (holdProjection) {
            projectionStarted.resolve();
            await heldProjection.promise;
        }
        return { protocolVersion: 1, projectionDigest: 'a'.repeat(64), projection: { v: 2, generation: 1, familiesById: {} } };
    });
    const purposesPath = `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`;
    const profileAccepts: string[] = [];
    const scope = await home.restore({ currentAccount: true, machines: [machine], httpAnswers: {
        [purposesPath]: { body: { status: 'present', revision: 3,
            content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } } },
        '/v1/account/profile': { select: (_input, request) => {
            profileAccepts.push(new Headers(request.init?.headers).get('accept') ?? '');
            return { body: { ...profileDefaults, id: 'account-a', linkedProviders: [{
                id: 'github', login: 'example', displayName: null, avatarUrl: null, profileUrl: null,
                showOnProfile: false, displayHint: 'verified',
            }] } };
        } },
    } });
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    clearDaemonMergedProjectionCacheForTests();
    const beforeRpc = rpc.state.requests.length;
    const beforeHttp = home.home.requests.length;
    const beforeProfileAccepts = profileAccepts.length;
    holdProjection = true;
    const controller = new AbortController();
    const pending = readControllerConnectedAccountReadiness({ account, machineId, machineAccess: null, signal: controller.signal,
        purpose: { consumer: { pluginId: 'acme.external', localId: 'helper' }, purpose: 'outside-write' } });
    const observed = pending.then(value => ({ value }), error => ({ error }));
    try {
        await Promise.race([projectionStarted.promise, observed.then(outcome => {
            throw new Error('Readiness settled before requesting the Machine projection', { cause: outcome });
        })]);
        expect(rpc.state.requests.slice(beforeRpc).filter(request => request.method === method)).toHaveLength(1);
        await waitForHomeGovernance(() => {
            const requests = home.home.requests.slice(beforeHttp);
            expect(requests.filter(request => request.path === purposesPath)).toHaveLength(1);
            expect(profileAccepts.slice(beforeProfileAccepts).filter(accept => accept
                === 'application/json;happier-account-profile-projection=connected-accounts-v1')).toHaveLength(1);
        });
        heldProjection.resolve();
        await expect(observed).resolves.toEqual({ value: { kind: 'unknown' } });
    } finally {
        controller.abort();
        heldProjection.resolve();
        await observed;
        account.dispose();
    }
});

it('reads the first entitled Team resource page while the controller projection is in flight', async () => {
    const machineId = '6a37defb-c9fd-46bd-8b59-5a341cf630b0';
    const machine = createMachineFixture({ id: machineId, active: true, activeAt: Date.now() });
    rpc.state.machines.push(machine);
    const method = RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE;
    const heldProjection = createDeferred<void>();
    const projectionStarted = createDeferred<void>();
    let holdProjection = false;
    rpc.intercept(method, async () => {
        if (holdProjection) {
            projectionStarted.resolve();
            await heldProjection.promise;
        }
        return { protocolVersion: 1, projectionDigest: 'a'.repeat(64), projection: { v: 2, generation: 1, familiesById: {} } };
    });
    const purpose = { consumer: { pluginId: 'acme.external', localId: 'helper' }, purpose: 'outside-write' };
    const credentialTeamSelection = { purpose, teamId: 'team-readiness', selection: {
        source: 'team_resource' as const,
        resourceId: 'resource-readiness',
        deliveryMode: 'direct' as const,
        disclosedMember: { service: { pluginId: 'acme.external', localId: 'account' }, accountId: 'work' },
    } };
    const teamPath = bindHomeDomainActionHttpRequestV1('teams.credentials.entitled.list', {
        teamId: credentialTeamSelection.teamId,
    }).path;
    const scope = await home.restore({ currentAccount: true, machines: [machine], features: createRootLayoutFeaturesResponse({ features: {
        providers: { enabled: true }, teams: { enabled: true, credentialResources: { enabled: true, externalApi: { enabled: false } } },
    } }), httpAnswers: {
        [teamPath]: { body: { resources: [], nextCursor: null } },
    } });
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    clearDaemonMergedProjectionCacheForTests();
    const beforeRpc = rpc.state.requests.length;
    const beforeHttp = home.home.requests.length;
    holdProjection = true;
    const controller = new AbortController();
    const pending = readControllerConnectedAccountReadiness({ account, machineId, machineAccess: null, signal: controller.signal,
        purpose, credentialTeamSelection });
    const observed = pending.then(value => ({ value }), error => ({ error }));
    try {
        await Promise.race([projectionStarted.promise, observed.then(outcome => {
            throw new Error('Readiness settled before requesting the Machine projection', { cause: outcome });
        })]);
        expect(rpc.state.requests.slice(beforeRpc).filter(request => request.method === method)).toHaveLength(1);
        await waitForHomeGovernance(() => expect(home.home.requests.slice(beforeHttp)
            .filter(request => request.path === teamPath)).toHaveLength(1));
        heldProjection.resolve();
        await expect(observed).resolves.toEqual({ value: { kind: 'unknown' } });
    } finally {
        controller.abort();
        heldProjection.resolve();
        await observed;
        account.dispose();
    }
});
