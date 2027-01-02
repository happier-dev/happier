import { afterEach, beforeAll, expect, it } from 'vitest';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { setScopedActionApprovalPreference } from '@happier-dev/protocol/actions/actionSettings';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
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
import { readBoundApprovalProfile } from '@/sync/engine/settings/approvalProfileCatalog';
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
const machineId = 'foreign-machine';

it.each([
    { title: 'both available Agents are allowed', reported: true, settings: {}, eligible: [leader, helper], shouldReadDefault: true },
    { title: 'the Home does not support helper loans', reported: true, settings: {}, peers: false },
    { title: 'the Machine does not support helper loans', reported: true, settings: {}, peers: 'home-only' },
    { title: 'the alternate Agent is unavailable on the Machine', reported: false, settings: {}, eligible: [leader] },
    { title: 'the optional Machine catalog omits the selected lead', reported: false, leadReported: false,
        settings: {}, eligible: [leader] },
    { title: 'the guest forbids selecting an alternate Agent', reported: true, eligible: [leader],
        settings: { sessionAgentSpawnPolicyV1: { allowBackendTargetOverride: false } } },
    { title: 'the guest forbids selecting read-only explicitly', reported: true,
        settings: { sessionAgentSpawnPolicyV1: { allowPermissionModeOverride: false } } },
    { title: 'the guest has reached their work depth limit', reported: true, settings: { workDepthLimit: 0 } },
    { title: 'the guest switches off helpers', reported: true, settings: { featureToggles: { 'execution.runs': false } } },
    { title: 'the guest requires Ask First for this Machine', reported: true, settings: { actionsSettingsV1:
        setScopedActionApprovalPreference({ settings: { v: 1, actions: {} }, actionId: EXECUTION_RUN_START_ACTION_ID_V1,
            scope: { kind: 'machine', machineId }, surface: 'agent', mode: 'required' }) } },
    { title: 'the chosen approval profile asks about writes', reported: true, settings: {},
        approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID },
    { title: 'the chosen approval profile disables starting runs', reported: true, settings: {},
        approvalProfileId: READ_ONLY_APPROVAL_PROFILE_ID },
])('evaluates a Session helper without an available saved account when $title', async ({
    reported, leadReported = true, settings, shouldReadDefault = false, eligible, approvalProfileId, peers = true,
}) => {
    const machine = createMachineFixture({ id: machineId, activeAt: Date.now() });
    rpc.state.machines.push(machine);
    rpc.setResponse(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
        protocolVersion: 1,
        projection: { v: 2, generation: 1, agentsById: {
            ...(leadReported ? { opencode: { id: 'opencode', identity: leader, providerOwnedEnvironmentKeys: [] } } : {}),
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
            account: context, readDefaults, readSettings: () => context.readSettings(),
            approvalProfileId, readApprovalProfile: id => readBoundApprovalProfile(context, id),
            homeFeatures: FeaturesResponseSchema.parse({
                features: { machines: { enabled: true, ...(peers === false ? {} : { sessionHelperAccountLoans: { enabled: true } }) } },
                capabilities: {},
            }),
            machineCapabilities: peers === true ? { sessionHelperAccountLoans: { protocolVersions: [1] } } : {},
            machineId: machine.id, custodianAccountId: 'machine-owner', sessionId: 'new-session', directory: '/workspace',
            leader: agentTarget, permissionMode: 'default', starterDepth: 0,
        });
        // The ordinary lead read and an eligible helper share one start's persisted purpose row.
        if (shouldReadDefault) await readDefaults([agentTarget]);
        const result = await prepared;
        if (eligible) {
            expect(result).toEqual({ startValues: { sessionHelperAdmissionV1: {
                workDepth: 1,
                agentTargetKeys: expect.arrayContaining(eligible.map(identity => buildBackendTargetKeyV2({ kind: 'agent', identity }))),
            } }, accounts: [], accountNames: [], grants: [] });
            expect(result?.startValues.sessionHelperAdmissionV1.agentTargetKeys).toHaveLength(eligible.length);
        } else {
            expect(result).toBeUndefined();
        }
        expect(account.home.requests.slice(previousRequests).filter(request => request.path === purposePath)).toHaveLength(shouldReadDefault ? 1 : 0);
        if (peers !== true) {
            expect(rpc.state.requests.filter(request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)).toHaveLength(0);
        }
    } finally { context.dispose(); }
});
