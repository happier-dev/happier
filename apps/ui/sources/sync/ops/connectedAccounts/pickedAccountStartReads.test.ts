import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { prepareRestrictedSessionStartV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createExperimentalProviderModelProjectionFixture, createProviderSettingsAccountHarness,
    createProviderSettingsHarness, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

import { createPickedAccountStartReads } from './pickedAccountStartReads';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
beforeAll(loadSyncSingletonForTests);
afterEach(async () => { standardCleanup(); await account.reset(); rpc.reset(); });

const service = { pluginId: 'happier.agent.muse', localId: 'muse-account' };
const agentTargetKey = 'agent:happier.agent.codex/codex';
const ref = { source: 'connected_account' as const, purpose: { consumer: { pluginId: 'happier.provider.gateway', localId: 'gateway' }, purpose: 'inference' },
    endpointTemplateId: 'default', agentTargetKey, modelId: 'muse-1' };

it('prepares a start on somebody else\'s computer with the pool\'s current account and its model from the person\'s own computer', async () => {
    const shared = createMachineFixture({ id: 'foreign-machine', activeAt: Date.now(), isShared: true,
        access: { custodian: { accountId: 'foreign-custodian', displayName: 'Machine owner' }, role: 'use', resourceMode: 'e2ee', accessState: 'ready' } });
    const own = createMachineFixture({ id: 'own-machine', activeAt: Date.now() });
    rpc.state.machines.splice(0, rpc.state.machines.length, shared, own);
    const { serverId } = await account.restore({ accountId: 'start-guest', currentAccount: true,
        serverIdentityId: 'srv_picked_account_start_guest', machines: [shared, own] });
    account.home.answer(serverId, 'GET /v4/connect/qualified/accounts', { body: { service, accounts: ['first', 'second'].map((accountId, index) => ({
        ref: { service, accountId }, status: 'connected', authenticationModeId: 'api-key', configurationReady: true, configurationRevision: null,
        kind: index ? 'token' : 'oauth', scopes: [], revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS' })) } });
    const asked: unknown[] = [];
    rpc.intercept(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, request => {
        asked.push(request.payload);
        const listed = createExperimentalProviderModelProjectionFixture({ agentTargetKey, modelId: ref.modelId });
        return { ...listed, groups: listed.groups.map(group => ({ ...group, rows: group.rows.map(row => ({ ...row, ref })),
            connectedAccountTarget: { kind: 'account', account: { service, accountId: 'second' } } })) };
    });

    const context = await captureLazyActionAccountContext(serverId);
    try {
        const second = { v: 2, bindingsByServiceId: { 'happier.agent.muse/muse-account': { source: 'connected', selection: 'profile', profileId: 'second' } } };
        await expect(prepareRestrictedSessionStartV1({
            spawnInput: { modelSelection: { v: 2, updatedAt: 1, ref }, connectedServices: { v: 2, bindingsByServiceId: {
                'happier.agent.muse/muse-account': { source: 'connected', selection: 'group', groupId: 'pool' } } } },
            readAgentDefinition: async () => null, readLaunchProfile: async () => null, readSavedSecretRevisions: async () => new Map(),
            readSavedSecretValues: async () => new Map(), readPoolAccount: async () => 'second', readAgentSignInDefault: async () => null,
            readStartProject: async () => ({ project: { rows: { workspaceRefs: [] } }, missingSecrets: [] }),
            readGitIdentity: async () => null, readSkillArtifact: async () => null, readSkillRules: async () => null,
            readAccountPrompts: async () => [], readProjectPrompts: async () => ({ entries: [], designPrompt: null }), renderPrompts: async () => ({ blocks: [], admittedEntries: [] }),
            ...createPickedAccountStartReads(context, shared.id),
        })).resolves.toMatchObject({ ok: true, connectedServices: second,
            startValues: { connectedAccountModel: { descriptor: { id: 'muse-1' }, credentialKind: 'token' } } });
        expect(asked).toMatchObject([{ machineId: own.id, connectedServices: second }]);
    } finally { context.dispose(); }
});
