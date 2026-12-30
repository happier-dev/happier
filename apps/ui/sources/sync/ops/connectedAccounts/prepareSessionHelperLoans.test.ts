import { afterEach, beforeAll, expect, it } from 'vitest';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { clearDaemonMergedProjectionCacheForTests } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import {
    createProviderSettingsAccountHarness,
    createProviderSettingsHarness,
    installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

import { createSessionStartAgentDefaultsReaderInContext } from './lendConnectedAccounts';
import { prepareSessionHelperLoans } from './prepareSessionHelperLoans';

const account = createProviderSettingsAccountHarness();
const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);

beforeAll(loadSyncSingletonForTests);
afterEach(async () => {
    standardCleanup();
    clearDaemonMergedProjectionCacheForTests();
    await account.reset();
    rpc.reset();
});

const leader = BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.opencode;
const helper = BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.droid;
const purposePath = '/v1/account/entity-rows/connected-accounts/purposes';

it.each([
    { title: 'reported and allowed', reported: true, settings: {}, shouldReadDefault: true, peers: true },
    { title: 'on a Home without support', reported: true, settings: {}, shouldReadDefault: false, peers: false },
    { title: 'on a Machine without support', reported: true, settings: {}, shouldReadDefault: false, peers: 'home-only' },
    { title: 'not reported by the selected Machine', reported: false, settings: {}, shouldReadDefault: false },
    { title: 'another Agent forbidden by the guest', reported: true,
        settings: { sessionAgentSpawnPolicyV1: { allowBackendTargetOverride: false } }, shouldReadDefault: false },
    { title: 'helpers switched off by the guest', reported: true,
        settings: { featureToggles: { 'execution.runs': false } }, shouldReadDefault: false },
])('leaves an unavailable saved loan out when the Agent is $title', async ({ reported, settings, shouldReadDefault, peers = true }) => {
    const machine = createMachineFixture({ id: 'foreign-machine', activeAt: Date.now() });
    rpc.state.machines.push(machine);
    rpc.setResponse(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
        protocolVersion: 1,
        projection: { v: 2, generation: 1, agentsById: {
            opencode: { id: 'opencode', identity: leader, providerOwnedEnvironmentKeys: [] },
            ...(reported ? { droid: { id: 'droid', identity: helper, providerOwnedEnvironmentKeys: [] } } : {}),
        } },
    }));
    const homeId = 'srv_helper_loan_guest';
    const { serverId } = await account.restore({
        accountId: 'helper-loan-guest', currentAccount: true, serverIdentityId: homeId, settings, machines: [machine],
    });
    account.home.answer(serverId, purposePath, { body: {
        status: 'present', revision: 1,
        content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [{
            purpose: { consumer: helper, purpose: 'factory-api-key' },
            target: { kind: 'account', account: { service: { pluginId: helper.pluginId, localId: 'factory-cloud' }, accountId: 'unavailable' } },
        }] } } },
    } });
    const previousRequests = account.home.requests.length;
    const context = await captureLazyActionAccountContext(serverId);
    try {
        const readDefaults = createSessionStartAgentDefaultsReaderInContext(context, machine.id);
        const agentTarget = { kind: 'agent', identity: leader } as const;
        const prepared = prepareSessionHelperLoans({
            account: context, readDefaults,
            homeFeatures: FeaturesResponseSchema.parse({
                features: { machines: { enabled: true, ...(peers === false ? {} : { sessionHelperAccountLoans: { enabled: true } }) } },
                capabilities: {},
            }),
            machineCapabilities: peers === true ? { sessionHelperAccountLoans: { protocolVersions: [1] } } : {},
            machineId: machine.id, sessionId: 'new-session', directory: '/workspace',
            leader: agentTarget, permissionMode: 'default', starterDepth: 0,
        });
        // The ordinary lead read and an eligible helper share one start's persisted purpose row.
        if (shouldReadDefault) await readDefaults([agentTarget]);
        await expect(prepared).resolves.toBeUndefined();
        expect(account.home.requests.slice(previousRequests).filter(request => request.path === purposePath)).toHaveLength(shouldReadDefault ? 1 : 0);
        if (peers !== true) {
            expect(rpc.state.requests.filter(request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)).toHaveLength(0);
        }
    } finally { context.dispose(); }
});
