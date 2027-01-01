import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { prepareRestrictedSessionStartV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';
import { readWorkflowRunSignInNeedsV1 } from '@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createExperimentalProviderModelProjectionFixture, createProviderSettingsAccountHarness,
    createProviderSettingsHarness, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

import { createUiConnectedAccountContent } from './connectedAccountContent';
import { readAgentSignInDefaultsInContext, readWorkflowRunSignInsInContext } from './lendConnectedAccounts';
import { createPickedAccountStartReads } from './pickedAccountStartReads';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

// Load the real Muse declaration through the App's packaged inventory boundary.
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', async () => {
    const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
    const { projectPluginPortableUiDeclarationsV1 } = await import('@happier-dev/protocol/plugins/contributions/ui');
    const { projectBundledPluginUiFirstPaintDeclaration } = await import('../../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs');
    const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/muse/src/manifest');
    const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
    const declaration = {
        pluginId: manifest.id, pluginVersion: manifest.version, displayName: 'Muse', packageName: '@happier-dev/plugins-muse',
        normalizedManifest: manifest, entriesById: projectPluginPortableUiDeclarationsV1(manifest),
        artifactGraphs: [], collectionContracts: [], declaredExecution: { daemonActions: false, contributionPoints: false },
    };
    return {
        BUNDLED_PLUGIN_UI_APP_DECLARATIONS: [
            { ...await projectBundledPluginUiFirstPaintDeclaration(declaration), loadDeclaration: async () => declaration },
        ],
        BUNDLED_PLUGIN_UI_APP_ARTIFACTS: [], BUNDLED_PLUGIN_BRAND_MARKS: [], BUNDLED_PLUGIN_PACKAGED_RESOURCES: [],
    };
});

const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
beforeAll(loadSyncSingletonForTests);
afterEach(async () => { standardCleanup(); await account.reset(); rpc.reset(); });

const service = { pluginId: 'happier.agent.muse', localId: 'muse-account' };
const agentTargetKey = 'agent:happier.agent.codex/codex';
const ref = { source: 'connected_account' as const, purpose: { consumer: { pluginId: 'happier.provider.gateway', localId: 'gateway' }, purpose: 'inference' },
    endpointTemplateId: 'default', agentTargetKey, modelId: 'muse-1' };

it.each(['API key', 'device sign-in', 'shared pool'] as const)('prepares an encrypted restricted Workflow on another computer with a picked %s', async kind => {
    const shared = createMachineFixture({ id: 'foreign-machine', activeAt: Date.now(), isShared: true,
        access: { custodian: { accountId: 'foreign-custodian', displayName: 'Machine owner' }, role: 'use', resourceMode: 'e2ee', accessState: 'ready' } });
    const { serverId } = await account.restore({ accountId: 'workflow-guest', currentAccount: true,
        serverIdentityId: 'srv_workflow_guest', machines: [shared], e2eeSecret: new Uint8Array(32).fill(41) });
    account.home.answer(serverId, 'GET /v4/connect/qualified/group', { body: { group: {
        v: 1, ref: { service, groupId: 'workflow-pool' }, incarnation: 'workflow-pool-incarnation', displayName: 'Research',
        policy: { v: 2 }, activeConnectedAccountId: null, activeTeamCredentialMemberKey: 'borrowed',
        generation: 1, runtimeStateRevision: 1, state: { v: 1 }, createdAt: 1, updatedAt: 1,
        members: [{ v: 1, memberKey: 'borrowed', teamCredential: { teamId: 'lender-team', resourceId: 'lender-account' },
            state: { v: 1 }, priority: 1, enabled: true, createdAt: 1, updatedAt: 1 }],
    } } });
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, blocks: [{
        kind: 'step', id: 'work', document: { text: 'Work' }, execution: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            connectedServices: { v: 2, bindingsByServiceId: { 'happier.agent.muse/muse-account': kind !== 'shared pool'
                ? { source: 'connected', selection: 'profile', profileId: 'personal-account' }
                : { source: 'connected', selection: 'group', groupId: 'workflow-pool' } } },
        },
    }] });
    const needs = readWorkflowRunSignInNeedsV1({ request: { source: { kind: 'inline', definition } }, savedSources: [] });
    const context = await captureLazyActionAccountContext(serverId);
    try {
        const prepare = () => readWorkflowRunSignInsInContext(context, needs,
            { machineId: shared.id, custodianAccountId: 'foreign-custodian' }, undefined, 'restricted');
        if (kind === 'shared pool') {
            await expect(prepare()).rejects.toMatchObject({
                errorCode: 'hosted_worker_use_not_allowed', effectAttempted: false,
            });
            return;
        }

        const { ensureBundledPluginUiDeclarationsLoaded, replacePluginAccountAvailabilityProjection } =
            await import('@/sync/domains/plugins/availability/projection');
        await ensureBundledPluginUiDeclarationsLoaded();
        replacePluginAccountAvailabilityProjection({ scope: context.accountLifetime.scope,
            snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
        const picked = { service, accountId: 'personal-account' };
        const credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
        const values = kind === 'API key'
            ? { inferenceKey: 'fixture-inference' }
            : { accountToken: 'fixture-account', inferenceKey: 'fixture-inference', expiresAtMs: String(Date.now() + 60_000) };
        const content = await createUiConnectedAccountContent(context).seal('credential', 'e2ee', { v: 1, values });
        account.home.answer(serverId, 'GET /v4/connect/qualified/credential', { body: {
            ref: picked, authenticationModeId: kind === 'API key' ? 'api-key' : 'device',
            revisionSemantics: 'revisioned', credentialRevision, configurationRevision: null,
            metadata: { kind: kind === 'API key' ? 'token' : 'oauth', displayName: 'My Muse sign-in' },
            content,
        } });
        if (kind === 'API key') {
            await expect(prepare()).resolves.toMatchObject({ accounts: [{ account: picked, content: {
                kind: 'connectedService', authenticationModeId: 'api-key', credentialRevision,
                payload: { v: 1, values: { inferenceKey: 'fixture-inference' } },
            } }] });
        } else {
            await expect(prepare()).rejects.toMatchObject({
                errorCode: 'connected_account_own_machine_required',
                details: { service, accountName: 'My Muse sign-in' }, effectAttempted: false,
            });
        }
    } finally { context.dispose(); }
});

it('lends a start on somebody else\'s computer the account chosen for the place its Agent runs', async () => {
    const shared = createMachineFixture({ id: 'foreign-machine', activeAt: Date.now() });
    const { serverId } = await account.restore({ accountId: 'lending-guest', currentAccount: true,
        serverIdentityId: 'srv_lending_guest', machines: [shared] });
    const factory = { pluginId: 'happier.agent.droid', localId: 'factory-cloud' };
    const consumer = { pluginId: factory.pluginId, localId: 'droid' };
    const saveFor = (purposes: readonly string[]) => account.home.answer(serverId, '/v1/account/entity-rows/connected-accounts/purposes', { body: {
        status: 'present', revision: 1, content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: purposes.map(purpose => ({
            purpose: { consumer, purpose }, target: { kind: 'account', account: { service: factory, accountId: purpose } } })) } } } } });
    const context = await captureLazyActionAccountContext(serverId);
    const lent = async (place?: 'local' | 'cloud') => Object.values(await readAgentSignInDefaultsInContext(context,
        [{ kind: 'agent', identity: consumer }], shared.id, undefined, place))[0]?.bindingsByServiceId['happier.agent.droid/factory-cloud'];
    try {
        saveFor(['factory-api-key', 'factory-cloud']);
        await expect(lent('cloud')).resolves.toMatchObject({ profileId: 'factory-cloud' });
        await expect(lent()).resolves.toMatchObject({ profileId: 'factory-api-key' });
        saveFor(['factory-api-key']);
        await expect(lent('cloud')).resolves.toBeUndefined();
        saveFor(['factory-cloud']);
        await expect(lent()).resolves.toBeUndefined();
    } finally { context.dispose(); }
});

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
            readSavedSecretValues: async () => new Map(), readPoolMember: async () => ({ kind: 'personal', accountId: 'second' }), readAgentSignInDefault: async () => null,
            readStartProject: async () => ({ project: { rows: { workspaceRefs: [] } }, missingSecrets: [] }),
            readGitIdentity: async () => null, readSkillArtifact: async () => null, readSkillRules: async () => null,
            readAccountPrompts: async () => [], readProjectPrompts: async () => ({ entries: [], designPrompt: null }), renderPrompts: async () => ({ blocks: [], admittedEntries: [] }),
            ...createPickedAccountStartReads(context, shared.id),
        })).resolves.toMatchObject({ ok: true, connectedServices: second,
            startValues: { connectedAccountModel: { descriptor: { id: 'muse-1' }, credentialKind: 'token' } } });
        expect(asked).toMatchObject([{ machineId: own.id, connectedServices: second }]);
    } finally { context.dispose(); }
});
