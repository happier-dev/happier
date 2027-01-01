import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { act } from 'react-test-renderer';
import { bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { createAccountProviderActionExecuteV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import { selectProviderConnectionForActionV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import { parseProviderActionRequestV1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { createPersonalSessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { prepareRestrictedSessionStartV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1, type ProviderConnectionsCatalogV1,
    PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { TeamCredentialResourceCatalogEntryV1Schema } from '@happier-dev/protocol/teams';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceDiscoverInputV1Schema,
    TeamCredentialResourceDiscoveryPageV1Schema, type TeamCredentialResourceDiscoveryPageV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { projectAgentProviderBrokerApplications } from '@happier-dev/protocol/providers/catalog/brokerApplicationProjectionV1';
import { parseProviderContributionIdentityV1 } from '@happier-dev/protocol/providers/contribution-identity';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { teamCredentialDisplayNameFixture, teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';

import { createProviderModelProjectionFixture, createProviderModelProjectionGroupFixture, createProviderSettingsAccountHarness,
    createProviderSettingsHarness, installProviderSettingsRpcBoundary, installBundledProviderDeclarationsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RPC_ERROR_CODES, RpcError } from '@happier-dev/protocol/rpc/errors';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { buildCustomProviderTemplate, createCustomProviderDraft } from '@/providers/authoring/state';
import { encodeBase64 } from '@/encryption/base64';
import { observeProviderCatalog } from '@/sync/engine/settings/providerCatalogEngine';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { applyProviderCatalogSnapshot, getProviderCatalogSnapshot } from '@/sync/store/settings/providerCatalogSnapshot';

// Settle both simple confirmations and carried Action reviews at the native modal boundary.
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const { describeProviderModels, projectionRequests } = vi.hoisted(() => ({
    describeProviderModels: vi.fn(),
    projectionRequests: [] as Readonly<{ serverId: string | null; payload: unknown }>[],
}));
// The Socket boundary alone supplies daemon answers; Action/Machine admission and the resource store stay real.
const rpc = createProviderSettingsHarness({ machines: ['machine-a', 'machine-b'].map(id => createMachineFixture({ id, activeAt: Date.now() })) });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
let serverId = '';

function projection(connectionIds: readonly string[] = []) {
    return createProviderModelProjectionFixture({
        agentTargetKey: 'agent:happier.agent.codex/codex',
        groups: connectionIds.map((connectionId) => createProviderModelProjectionGroupFixture({ connectionId })),
    });
}

function answerDiscovery(resources: TeamCredentialResourceDiscoveryPageV1['resources'], failures: TeamCredentialResourceDiscoveryPageV1['failures'] = []) {
    account.home.answer(serverId, TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, { select: input => {
        const { applications } = TeamCredentialResourceDiscoverInputV1Schema.parse(input);
        const page = { resources, nextCursor: null };
        return { body: TeamCredentialResourceDiscoveryPageV1Schema.parse({ ...page, failures,
            ...(applications ? { applicationPages: applications.map(() => page) } : {}),
        }) };
    } });
}

const { useProviderModelProjection } = await import('./useProviderModelProjection');
const { useProviderConnectionModels } = await import('./useProviderConnectionModels');
await loadSyncSingletonForTests();

afterEach(async () => {
    standardCleanup();
    await account.reset();
    rpc.reset();
    describeProviderModels.mockReset();
    projectionRequests.length = 0;
});
beforeEach(async () => {
    rpc.intercept(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, request => {
        projectionRequests.push(request);
        return describeProviderModels(request.payload);
    });
    serverId = (await account.restore({ waivedActions: ['providers.models.refresh'] })).serverId;
});

describe('useProviderModelProjection', () => {
    it('does not reproject an open exact source after a different connection changes', async () => {
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const source = ProviderConnectionIdSchema.parse('pc_a');
        const other = ProviderConnectionIdSchema.parse('pc_b');
        const template = buildCustomProviderTemplate({ ...createCustomProviderDraft('openai-responses'), name: 'Acme',
            baseUrl: 'https://models.example/v1', requiresApiKey: false });
        const connections = [source, other].map(id => ({
            v: 1 as const, id, source: { kind: 'custom' as const, template }, role: 'named' as const,
            displayName: id, displayNameMode: 'custom' as const, deployment: { kind: 'external' as const }, revision: 1, createdAt: 1, updatedAt: 1,
        }));
        let edited = other;
        let revision = 1;
        const scope = await account.restore({ waivedActions: ['providers.models.refresh'], httpAnswers: {
            [PROVIDER_CONNECTIONS_ROWS_ROUTE_V1]: { select: () => ({ body: { status: 'present', revision,
                content: { t: 'plain', v: { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: connections.map(connection =>
                    ((revision > 1 && connection.id === other) || (revision > 2 && edited === connection.id)) ? { ...connection, displayName: 'Renamed', revision: 2 } : connection) } },
            } }) },
        } });
        describeProviderModels.mockImplementation(async () => projection([source]));
        const hook = await renderHook(() => useProviderModelProjection({ enabled: true, machineId: 'machine-a',
            serverId: scope.serverId, agentTargetKey, sourceConnectionId: source }));
        await vi.waitFor(() => {
            expect(getProviderCatalogSnapshot(scope)?.revision).toBe(1);
            expect(hook.getCurrent().data?.groups[0]?.connectionId).toBe(source);
        });
        const initialReadCount = projectionRequests.length;
        const publishEdit = async () => {
            revision++;
            const rowId = PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1;
            await act(async () => publishHomeAccountChange(scope.serverId, [rowId], { entityRevisions: { [rowId]: revision } }));
            await vi.waitFor(() => expect(getProviderCatalogSnapshot(scope)?.revision).toBe(revision));
            await flushHookEffects();
        };
        await publishEdit();
        expect(projectionRequests).toHaveLength(initialReadCount);
        edited = source;
        await publishEdit();
        await vi.waitFor(() => expect(projectionRequests).toHaveLength(initialReadCount + 1));
    });

    it('rereads the person\'s own Provider on somebody else\'s computer', async () => {
        await account.reset();
        const shared = createMachineFixture({ id: 'foreign-machine', activeAt: Date.now(), isShared: true,
            access: { custodian: { accountId: 'foreign-custodian', displayName: 'Machine owner' },
                role: 'use', resourceMode: 'plain', accessState: 'ready' }, installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture().publicKey, 'base64url') });
        rpc.state.machines.splice(0, rpc.state.machines.length, shared);
        const connectionId = ProviderConnectionIdSchema.parse('pc_mine');
        const template = buildCustomProviderTemplate({ ...createCustomProviderDraft('openai-responses'), name: 'Mine',
            baseUrl: 'https://models.example/v1', requiresApiKey: false });
        const guest = await account.restore({ accountId: 'projection-guest', currentAccount: true,
            serverIdentityId: 'srv_provider_refresh_guest', machines: [shared],
            catalog: { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [{ v: 1, id: connectionId, source: { kind: 'custom', template },
                role: 'named', displayName: 'Mine', displayNameMode: 'custom', deployment: { kind: 'external' }, revision: 1, createdAt: 1, updatedAt: 1 }] } });
        const hook = await renderHook(() => useProviderModelProjection({ enabled: true, machineId: shared.id,
            serverId: guest.serverId, agentTargetKey: 'agent:happier.agent.codex/codex',
            sourceConnectionId: connectionId }));
        const requests = (actionId: 'providers.models.projection' | 'providers.models.refresh') =>
            account.home.requestsFor(bindExternalActionExecutionAuthorizationHttpPathV1(actionId));
        await waitForHomeGovernance(() => expect(requests('providers.models.projection').length).toBeGreaterThan(0));
        const opened = requests('providers.models.projection').length;
        expect(requests('providers.models.refresh')).toHaveLength(0);

        await act(async () => { await hook.getCurrent().refresh(); });

        expect(requests('providers.models.projection').slice(opened)).toEqual([
            expect.objectContaining({ serverId: guest.serverId, input: expect.objectContaining({ machineId: shared.id }) }),
        ]);
        expect(requests('providers.models.refresh')).toHaveLength(0);
    });

    it('names a model of the person\'s own Provider in a whole picker on somebody else\'s computer, and sends no accounts there', async () => {
        await account.reset();
        const shared = createMachineFixture({ id: 'foreign-machine', activeAt: Date.now(), isShared: true,
            access: { custodian: { accountId: 'foreign-custodian', displayName: 'Machine owner' },
                role: 'use', resourceMode: 'plain', accessState: 'ready' }, installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture().publicKey, 'base64url') });
        rpc.state.machines.splice(0, rpc.state.machines.length, shared);
        const connectionId = ProviderConnectionIdSchema.parse('pc_mine');
        const template = buildCustomProviderTemplate({ ...createCustomProviderDraft('openai-responses'), name: 'Mine',
            baseUrl: 'https://models.example/v1', requiresApiKey: false });
        const guest = await account.restore({ accountId: 'projection-guest', currentAccount: true,
            serverIdentityId: 'srv_provider_whole_picker_guest', machines: [shared],
            catalog: { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [{ v: 1, id: connectionId, source: { kind: 'custom', template },
                deployment: { kind: 'external' }, role: 'named', displayName: 'Mine', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }] } });
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const whole = await renderHook(() => useProviderModelProjection({ enabled: true, machineId: shared.id,
            serverId: guest.serverId, agentTargetKey, includeSavedConnections: true,
            currentSelection: { agentTargetKey, providerConnectionId: connectionId, modelId: 'mine-large' },
            connectedServices: { v: 2, bindingsByServiceId: {
                'happier.agent.muse/muse-account': { source: 'connected', selection: 'profile', profileId: 'journey' },
            } } }));
        const path = bindExternalActionExecutionAuthorizationHttpPathV1('providers.models.projection');
        await waitForHomeGovernance(() => expect(account.home.requestsFor(path).length).toBeGreaterThan(0));
        expect(whole.getCurrent().combinedProjectionRequested).toBe(false);
        const inputs = account.home.requestsFor(path).map(request => JSON.stringify(request.input));
        expect(inputs.every(input => input.includes('pc_mine') && !input.includes('muse-account'))).toBe(true);
    });

    it('can select a saved keyless Pi model on the member’s own Restricted computer', async () => {
        await account.reset();
        const accountId = 'team-member';
        const agentTargetKey = 'agent:happier.agent.pi/pi';
        const machine = createMachineFixture({
            id: 'member-container', activeAt: Date.now(), isShared: false, accessClass: 'restricted',
            installationId: 'member-container-installation',
            access: { custodian: { accountId, displayName: 'Team member' },
                role: 'manage', resourceMode: 'plain', accessState: 'ready', sessionStart: 'scoped' },
        });
        rpc.state.machines.splice(0, rpc.state.machines.length, machine);
        installBundledProviderDeclarationsRpcBoundary(rpc);
        describeProviderModels.mockResolvedValue({
            status: 'error', error: createProviderErrorV1('provider_settings_invalid', { machineId: machine.id }),
        });

        const connectionId = ProviderConnectionIdSchema.parse('pc_keyless');
        const otherConnectionId = ProviderConnectionIdSchema.parse('pc_other_machine');
        const template = buildCustomProviderTemplate({ ...createCustomProviderDraft('openai-chat'), name: 'Team models',
            baseUrl: 'http://127.0.0.1:11434/v1', requiresApiKey: false, catalog: 'manual' });
        let catalog: ProviderConnectionsCatalogV1 = { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: [connectionId, otherConnectionId].map(id => ({
                v: 1 as const, id, source: { kind: 'custom' as const, template }, deployment: { kind: 'external' as const },
                role: 'named' as const, displayName: id, displayNameMode: 'custom' as const,
                revision: 1, createdAt: 1, updatedAt: 1,
            })),
            manualModelsByConnectionId: {
                [connectionId]: [{ id: 'team-model', name: 'Team model', addedAt: 1 }],
                [otherConnectionId]: [{ id: 'other-model', name: 'Other model', addedAt: 1 }],
            },
        };
        // Build the retained row with the real grant producer and an in-memory Account storage boundary.
        const saveGrant = createAccountProviderActionExecuteV1({
            assertCurrent() {}, readCatalog: async () => ({ status: 'ready', catalog, revision: 1 }),
            readDefinitions: async () => [], now: () => 1,
            writeCatalog: async ({ catalog: next }) => {
                catalog = next;
                return { status: 'updated' };
            },
        });
        for (const [id, machineId] of [[connectionId, machine.id], [otherConnectionId, 'other-computer']] as const) {
            await expect(saveGrant(parseProviderActionRequestV1('providers.connections.enabled.set', {
                action: 'setEnabled', scope: 'machine', connectionId: id, machineId, enabled: true,
            }), { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } }, {
                machineId, cause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'credential_scope_denied', httpStatus: 403 },
            })).resolves.toMatchObject({ ok: true });
        }
        const scope = await account.restore({ accountId, currentAccount: true, serverIdentityId: 'srv_member_picker',
            machines: [machine], catalog });
        const picker = await renderHook(() => useProviderModelProjection({ enabled: true, machineId: machine.id,
            serverId: scope.serverId, agentTargetKey, includeSavedConnections: true,
            connectedServices: { v: 2, bindingsByServiceId: {
                'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'personal-account' },
            } },
        }));
        const ref = { agentTargetKey, providerConnectionId: connectionId, modelId: 'team-model' };
        const expectSavedModel = () => {
            const state = picker.getCurrent();
            expect(state, JSON.stringify(state.error)).toMatchObject({
                status: 'success', combinedProjectionRequested: false, data: { groups: [{
                    connectionId, authorization: { authorized: true }, rows: [{ ref }],
                }] },
            });
            expect(state.data?.refreshFailures).toMatchObject([{ connectionId: otherConnectionId,
                error: { code: 'provider_not_enabled_on_machine', machineId: machine.id } }]);
        };
        await waitForHomeGovernance(expectSavedModel);
        await act(async () => { await picker.getCurrent().refresh(); });
        expectSavedModel();
        expect(projectionRequests).toHaveLength(0);

        const picked = picker.getCurrent().data!.groups[0]!.rows[0]!;
        const unexpectedRead = async () => { throw new Error('Keyless Provider start did not select this input'); };
        const start = await prepareRestrictedSessionStartV1({
            spawnInput: {
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.pi', localId: 'pi' } },
                modelSelection: createPersonalSessionModelSelection(picked.ref, 1),
            },
            selectProviderConnection: async id => selectProviderConnectionForActionV1({
                connectionId: id, machineId: machine.id, snapshot: { status: 'ready', catalog, revision: 1 },
            }),
            readAgentDefinition: unexpectedRead, readLaunchProfile: unexpectedRead, readSavedSecretRevisions: unexpectedRead,
            readSavedSecretValues: unexpectedRead, readAgentSignInDefault: unexpectedRead, readPoolMember: unexpectedRead,
            readSkillArtifact: unexpectedRead, readSkillRules: async () => null, readGitIdentity: async () => null,
            readStartProject: unexpectedRead, readAccountPrompts: async () => [], readProjectPrompts: unexpectedRead,
            renderPrompts: unexpectedRead,
        });
        expect(start).toMatchObject({ ok: true, startValues: { provider: { machineId: machine.id, catalog: {
            connections: [{ id: connectionId }], machineGrants: [{ connectionId, machineId: machine.id }],
            manualModelsByConnectionId: { [connectionId]: [{ id: 'team-model' }] },
        } } } });
        expect(start).not.toHaveProperty('secretReferenceOverlay');
    });

    it.each(['restricted', 'full'] as const)('opens the whole picker with %s access to a shared Machine', async accessClass => {
        await account.reset();
        const machine = createMachineFixture({ id: 'foreign-machine', activeAt: Date.now(), isShared: true, accessClass,
            installationId: 'foreign-installation',
            access: { custodian: { accountId: 'foreign-custodian', displayName: 'Machine owner' },
                role: 'use', resourceMode: 'plain', accessState: 'ready' },
            installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture().publicKey, 'base64url') });
        const own = createMachineFixture({ id: 'own-machine', activeAt: Date.now() });
        rpc.state.machines.splice(0, rpc.state.machines.length, machine, own);
        installBundledProviderDeclarationsRpcBoundary(rpc);
        const guest = await account.restore({ accountId: 'projection-guest', currentAccount: true,
            serverIdentityId: 'srv_provider_combined_guest', machines: [machine, own] });
        describeProviderModels.mockResolvedValue({
            ...projection(['pc_saved_a', 'pc_saved_b', 'connected-source:muse']),
            combinedProjection: { savedConnections: { status: 'success', groupCount: 2 }, managedSources: { status: 'success' } },
        });
        const result = await renderHook(() => useProviderModelProjection({ enabled: true, machineId: machine.id,
            serverId: guest.serverId, agentTargetKey: 'agent:happier.agent.codex/codex', includeSavedConnections: true,
            connectedServices: { v: 2, bindingsByServiceId: {
                'happier.agent.muse/muse-account': { source: 'connected', selection: 'profile', profileId: 'journey' },
            } } }));

        await flushHookEffects();
        if (accessClass === 'restricted') {
            await waitForHomeGovernance(() => {
                const state = result.getCurrent();
                expect(state, JSON.stringify(state.error)).toMatchObject({
                    status: 'success', combinedProjectionRequested: false, data: { groups: [] },
                });
            });
            await act(async () => { await result.getCurrent().refresh(); });
            expect(result.getCurrent()).toMatchObject({ error: null, data: { groups: [] } });
            expect(projectionRequests).toHaveLength(0);
        } else {
            await waitForHomeGovernance(() => {
                expect(result.getCurrent().data?.groups.map(group => group.connectionId),
                    JSON.stringify([result.getCurrent().status, result.getCurrent().error, projectionRequests.length]))
                    .toEqual(['pc_saved_a', 'pc_saved_b', 'connected-source:muse']);
            });
            expect(projectionRequests[0]?.payload).toMatchObject({ machineId: own.id, includeSavedConnections: true,
                connectedServices: { v: 2, bindingsByServiceId: {
                    'happier.agent.muse/muse-account': { source: 'connected', selection: 'profile', profileId: 'journey' },
                } } });
        }
    });

    it('lists the models of a picked account from the person\'s own computer when the Session runs on somebody else\'s', async () => {
        await account.reset();
        const shared = createMachineFixture({ id: 'foreign-machine', activeAt: Date.now(), isShared: true,
            access: { custodian: { accountId: 'foreign-custodian', displayName: 'Machine owner' },
                role: 'use', resourceMode: 'e2ee', accessState: 'ready' } });
        const stopped = createMachineFixture({ id: 'own-stopped', active: false, activeAt: 1 });
        const own = createMachineFixture({ id: 'own-machine', activeAt: Date.now() });
        rpc.state.machines.splice(0, rpc.state.machines.length, shared, stopped, own);
        const guest = await account.restore({ accountId: 'projection-guest', currentAccount: true,
            serverIdentityId: 'srv_provider_picked_account_guest', machines: [shared, stopped, own] });
        describeProviderModels.mockResolvedValue(projection(['connected-source:muse']));
        const hook = await renderHook(() => useProviderModelProjection({ enabled: true, machineId: shared.id,
            serverId: guest.serverId, agentTargetKey: 'agent:happier.agent.codex/codex',
            connectedServices: { v: 2, bindingsByServiceId: {
                'happier.agent.muse/muse-account': { source: 'connected', selection: 'profile', profileId: 'journey' },
            } } }));

        await waitForHomeGovernance(() => expect(hook.getCurrent().data?.groups[0]?.connectionId).toBe('connected-source:muse'));
        expect(projectionRequests.map(request => (request.payload as { machineId: string }).machineId)).toEqual([own.id]);
    });

    it('rejects a source-only response to a combined picker request', async () => {
        describeProviderModels.mockResolvedValue(projection(['connected-source:muse']));
        const hook = await renderHook(() => useProviderModelProjection({ enabled: true, machineId: 'machine-a', serverId,
            agentTargetKey: 'agent:happier.agent.codex/codex', includeSavedConnections: true,
            connectedServices: { v: 2, bindingsByServiceId: {
                'happier.agent.muse/muse-account': { source: 'connected', selection: 'profile', profileId: 'journey' },
            } } }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().error?.code).toBe('provider_rpc_response_invalid'));
        expect(hook.getCurrent().data).toBeNull();
        expect(projectionRequests[0]?.payload).toMatchObject({ includeSavedConnections: true });
    });

    it('keeps managed-only and combined picker responses separate for the same binding', async () => {
        const input = {
            enabled: true, machineId: 'machine-a', serverId,
            agentTargetKey: 'agent:happier.agent.codex/codex', mode: 'picker',
            connectedServices: { v: 2, bindingsByServiceId: {} },
        } as const;
        describeProviderModels.mockImplementation(request => {
            if (request.includeSavedConnections !== true) return projection(['connected-source:muse']);
            return { ...projection(['pc_saved', 'connected-source:muse']), combinedProjection: {
                savedConnections: { status: 'success', groupCount: 1 },
                managedSources: { status: 'success' },
            } };
        });
        const source = await renderHook(() => useProviderModelProjection(input));
        await waitForHomeGovernance(() => {
            expect(source.getCurrent().data?.groups.map(group => group.connectionId)).toEqual(['connected-source:muse']);
        });
        const combined = await renderHook(() => useProviderModelProjection({ ...input, includeSavedConnections: true }));
        await waitForHomeGovernance(() => {
            expect(combined.getCurrent().data?.groups.map(group => group.connectionId)).toEqual(['pc_saved', 'connected-source:muse']);
        });
        expect(source.getCurrent().data?.groups.map(group => group.connectionId)).toEqual(['connected-source:muse']);
    });

    it.each([5, 6])('reconciles an initial Home catalog against the Machine receipt for revision %i', async catalogRevision => {
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const connectionId = ProviderConnectionIdSchema.parse('pc_a');
        const releaseCatalog = createDeferred<void>();
        const releaseFirstProjection = createDeferred<void>();
        const template = buildCustomProviderTemplate({ ...createCustomProviderDraft('openai-responses'), name: 'Acme',
            baseUrl: 'https://models.example/v1', requiresApiKey: false });
        const catalog = { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [{
            v: 1 as const, id: connectionId, source: { kind: 'custom' as const, template }, role: 'named' as const,
            displayName: 'Acme', displayNameMode: 'custom' as const, deployment: { kind: 'external' as const }, revision: 1, createdAt: 1, updatedAt: 1,
        }] };
        const scope = await account.restore({ waivedActions: ['providers.models.refresh'], httpAnswers: {
            [PROVIDER_CONNECTIONS_ROWS_ROUTE_V1]: { select: async () => {
                await releaseCatalog.promise;
                return { body: { status: 'present', revision: 6, content: { t: 'plain', v: catalog } } };
            } },
        } });
        const result = (revision: number) => ({
            ...projection(revision === 6 ? [connectionId] : []),
            combinedProjection: {
                savedConnections: { status: 'success', groupCount: revision === 6 ? 1 : 0, catalogRevision: revision },
                managedSources: { status: 'success' },
            },
        });
        describeProviderModels.mockImplementationOnce(async () => {
            await releaseFirstProjection.promise;
            return result(catalogRevision);
        }).mockImplementation(async () => result(6));
        try {
            const hook = await renderHook(() => useProviderModelProjection({ enabled: true, machineId: 'machine-a',
                serverId: scope.serverId, agentTargetKey, connectedServices: { v: 2, bindingsByServiceId: {} },
                includeSavedConnections: true }));
            await waitForHomeGovernance(() => expect(projectionRequests).toHaveLength(1));
            await act(async () => releaseCatalog.resolve());
            await waitForHomeGovernance(() => expect(getProviderCatalogSnapshot(scope)?.revision).toBe(6));
            await act(async () => releaseFirstProjection.resolve());
            await waitForHomeGovernance(() => expect(hook.getCurrent().data?.groups[0]?.connectionId).toBe(connectionId));
            await flushHookEffects();
            expect(projectionRequests).toHaveLength(catalogRevision === 6 ? 1 : 2);
        } finally {
            releaseCatalog.resolve();
            releaseFirstProjection.resolve();
        }
    });

    it('withdraws a manual-only model after the bound Home publishes the catalog removal', async () => {
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const connectionId = ProviderConnectionIdSchema.parse('pc_a');
        const model = { id: 'manual-only', name: 'Manual only', addedAt: 1 };
        const template = buildCustomProviderTemplate({ ...createCustomProviderDraft('openai-responses'), name: 'Acme',
            baseUrl: 'https://models.example/v1', requiresApiKey: false });
        const connections = [{ v: 1 as const, id: connectionId, source: { kind: 'custom' as const, template },
            role: 'named' as const, displayName: 'Acme', displayNameMode: 'custom' as const, deployment: { kind: 'external' as const }, revision: 1, createdAt: 1, updatedAt: 1 }];
        const catalog = { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections, manualModelsByConnectionId: { [connectionId]: [model] } };
        const updatedCatalog = { ...catalog, manualModelsByConnectionId: {} };
        let revision = 1;
        const scope = await account.restore({ catalog, waivedActions: ['providers.models.refresh'], httpAnswers: {
            [PROVIDER_CONNECTIONS_ROWS_ROUTE_V1]: { select: () => ({ body: { status: 'present', revision,
                content: { t: 'plain', v: revision === 1 ? catalog : updatedCatalog },
            } }) },
        } });
        describeProviderModels.mockImplementation(async () => createProviderModelProjectionFixture({ agentTargetKey, groups: [
            createProviderModelProjectionGroupFixture({ connectionId, rows: revision === 1 ? [{
                ref: { agentTargetKey, providerConnectionId: connectionId, modelId: model.id },
                descriptor: { id: model.id, name: model.name },
                sources: { manual: true, static: false, probe: false },
                confidence: 'manual',
                compatibility: {
                    result: { status: 'experimental', reasons: ['compatibility_evidence_missing'], selectedProtocol: 'openai-responses',
                        confirmationScope: { kind: 'model', modelId: model.id } },
                    compatibilityFingerprint: 'compatibility:v1:worker',
                    confirmed: true,
                },
                endpointHealth: 'available', catalog: { stale: false }, loadState: 'loaded', visibility: 'visible',
            }] : [] }),
        ] }));
        const stopCatalogObserver = observeProviderCatalog(scope);
        const hook = await renderHook(() => useProviderModelProjection({ enabled: true, machineId: 'machine-a',
            serverId: scope.serverId, agentTargetKey }));
        try {
            await vi.waitFor(() => {
                expect(getProviderCatalogSnapshot(scope)?.revision).toBe(1);
                expect(hook.getCurrent().data?.groups[0]?.rows.map(row => row.ref.modelId)).toEqual([model.id]);
            });
            const readsBeforeRemoval = projectionRequests.length;
            revision = 2;
            const rowId = PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1;
            await act(async () => publishHomeAccountChange(scope.serverId, [rowId], { entityRevisions: { [rowId]: revision } }));
            await vi.waitFor(() => expect(getProviderCatalogSnapshot(scope)?.revision).toBe(2));
            await vi.waitFor(() => expect(hook.getCurrent().data?.groups[0]?.rows).toEqual([]));
            await act(async () => publishHomeAccountChange(scope.serverId, [rowId], { entityRevisions: { [rowId]: revision } }));
            await flushHookEffects();
            expect(projectionRequests).toHaveLength(readsBeforeRemoval + 1);
            expect(projectionRequests.at(-1)?.payload).not.toHaveProperty('forceRefresh');
        } finally {
            await hook.unmount();
            stopCatalogObserver();
        }
    });

    it('keeps an authored brokered Team model and Start eligibility across machine and one-off targets', async () => {
        await account.reset();
        serverId = (await account.restore({ features: createRootLayoutFeaturesResponse({ features: {
            providers: { enabled: true }, teams: { enabled: true, credentialResources: { enabled: true, externalApi: { enabled: false } } },
        } }) })).serverId;
        const { resolveAccountAgentTeamCredentialDemand, readAccountProviderDeclarations } = await import('@/providers/catalog/accountProviderDeclarations');
        const { getBundledAgentDeclaration } = await import('@/agents/registry/registryCore');
        const { useHomeTeamCredentialModelCatalog } = await import('@/hooks/teams/useHomeTeamCredentialModelCatalog');
        const { useNewSessionAgentAuthoringOptionsState } = await import('@/components/sessions/new/hooks/screenModel/useNewSessionAgentAuthoringOptionsState');
        const { resolveNewSessionCreateAdmission } = await import('@/components/sessions/new/hooks/screenModel/newSessionCreateAdmission');
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const agent = getBundledAgentDeclaration('codex')!;
        const declarationProjection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            agentsById: { codex: { id: 'codex', identity: agent.identity, providerRequirements: agent.providerRequirements } },
            familiesById: { providers: { family: 'providers', entriesById: Object.fromEntries(
                readAccountProviderDeclarations({ kind: 'account' }).map(row => [row.contributionKey, {
                    id: row.contributionKey, pluginId: parseProviderContributionIdentityV1(row.contributionKey)!.identity.pluginId,
                    provenance: row.provenance, sourceKind: 'bundled', definition: row.definition,
                }]),
            ) } },
        });
        const application = resolveAccountAgentTeamCredentialDemand(agentTargetKey, { kind: 'account' }).applications[0]!;
        const selection = { kind: 'team_credential_provider_model' as const, teamId: 'team-1', resourceId: 'muse-share',
            expectedResourceRevision: 1, deliveryMode: 'brokered' as const, agentTargetKey, modelId: 'muse-spark-1.3-contributor' };
        const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({ id: selection.resourceId, teamId: selection.teamId,
            displayName: teamCredentialDisplayNameFixture('Muse Contributor'),
            resourceRevision: 1, readiness: { kind: 'available' }, recoveryAction: null,
            mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
            connectedServiceSelections: [], sourcePresentation: { kind: 'connected_service',
                service: { pluginId: 'happier.agent.muse', localId: 'muse-account' } },
            providerModels: [{ selection, descriptor: { id: selection.modelId, name: 'Muse Contributor' }, application,
                sourceRevision: 'source-1', availability: 'available' }],
        });
        account.home.answer(serverId, '/v1/teams/list', { body: { items: [teamSummaryFixture()], nextCursor: null } });
        answerDiscovery([resource]);
        describeProviderModels.mockResolvedValue({ ...projection(), teamCredentialResources: [resource] });
        const hook = await renderHook(({ machineId }: { machineId: string | null }) => {
            const catalog = useHomeTeamCredentialModelCatalog({ serverId, enabled: true, agentTargetKey, machineId,
                declarationProjection: machineId ? declarationProjection : null });
            const authoring = useNewSessionAgentAuthoringOptionsState({ agentType: 'codex', backendTargetKey: agentTargetKey,
                hydratedTempAuthoringDraft: null, hydratedPersistedAuthoringDraft: null, teamCredentialCatalog: catalog });
            return { catalog, authoring, admission: resolveNewSessionCreateAdmission([authoring.teamCredentialModelRequirement]) };
        }, { initialProps: { machineId: 'machine-a' as string | null } });
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().catalog.current).toBe(true));
            await act(async () => { hook.getCurrent().authoring.setModelSelection({ v: 2, updatedAt: 1,
                ref: { source: 'team_resource', teamId: selection.teamId, resourceId: selection.resourceId,
                    expectedResourceRevision: selection.expectedResourceRevision, deliveryMode: selection.deliveryMode,
                    agentTargetKey, modelId: selection.modelId } }); });
            expect(hook.getCurrent().authoring.teamCredentialModel).toEqual(selection);
            for (const machineId of ['machine-b', null, 'machine-a', null]) {
                const readsBeforeSwitch = projectionRequests.length;
                await hook.rerender({ machineId });
                await waitForHomeGovernance(() => expect(hook.getCurrent().catalog.current).toBe(true));
                expect(hook.getCurrent().authoring.modelMode).toBe(selection.modelId);
                expect(hook.getCurrent().authoring.teamCredentialModel).toEqual(selection);
                expect(hook.getCurrent().admission).toEqual({ canCreate: true, disabledReason: null });
                if (!machineId) expect(projectionRequests).toHaveLength(readsBeforeSwitch);
            }
            // A real catalog refusal still blocks Start and keeps its cause and authored intent.
            const unavailableResource = TeamCredentialResourceCatalogEntryV1Schema.parse({
                ...resource, readiness: { kind: 'broker_unavailable' }, recoveryAction: 'retry',
                providerModels: resource.providerModels.map(row => ({ ...row, availability: 'source_owner_required' })),
            });
            answerDiscovery([unavailableResource]);
            await act(async () => { await hook.getCurrent().catalog.reload(); });
            await waitForHomeGovernance(() => expect(hook.getCurrent().catalog.current).toBe(true));
            await waitForHomeGovernance(() => expect(hook.getCurrent().admission).toMatchObject({ canCreate: false, disabledReason: expect.any(String) }));
            expect(hook.getCurrent().catalog.resources[0]?.readiness).toMatchObject({ kind: 'broker_unavailable' });
            expect(hook.getCurrent().authoring.modelSelectionForPersistence?.ref).toMatchObject({ source: 'team_resource', modelId: selection.modelId });
        } finally { await hook.unmount(); }
    });

    it('holds displayed Team models only until the new Session context settles on the same computer', async () => {
        await account.reset();
        serverId = (await account.restore({ features: createRootLayoutFeaturesResponse({ features: {
            providers: { enabled: true }, teams: { enabled: true, credentialResources: { enabled: true, externalApi: { enabled: false } } },
        } }) })).serverId;
        installBundledProviderDeclarationsRpcBoundary(rpc);
        const { resolveAccountAgentTeamCredentialDemand } = await import('@/providers/catalog/accountProviderDeclarations');
        const { useHomeTeamCredentialModelCatalog } = await import('@/hooks/teams/useHomeTeamCredentialModelCatalog');
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const application = resolveAccountAgentTeamCredentialDemand(agentTargetKey, { kind: 'account' }).applications[0]!;
        const selection = { kind: 'team_credential_provider_model' as const, teamId: 'team-1', resourceId: 'muse-share',
            expectedResourceRevision: 1, deliveryMode: 'direct' as const, agentTargetKey, modelId: 'muse-shared' };
        const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
            id: selection.resourceId, teamId: selection.teamId, displayName: teamCredentialDisplayNameFixture('Muse'),
            resourceRevision: 1, readiness: { kind: 'available' }, recoveryAction: null,
            mayBroker: false, mayReceiveDirect: true, directMaterialState: 'current', sessionUsePolicy: 'team_visibility_required',
            connectedServiceSelections: [], sourcePresentation: { kind: 'provider', provider: null },
            providerModels: [{ selection, descriptor: { id: selection.modelId, name: 'Muse' }, application,
                sourceRevision: 'source-1', availability: 'available' }],
        });
        const generic = { ...resource, providerModels: [] };
        const readiness = { kind: 'policy_denied', reason: 'team_visibility_required' } as const;
        const refused = createDeferred<void>();
        const empty = createDeferred<void>();
        const otherComputer = createDeferred<void>();
        account.home.answer(serverId, '/v1/teams/list', { body: { items: [teamSummaryFixture()], nextCursor: null } });
        account.home.answer(serverId, TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, { select: input => {
            const { applications, executionMachineId, plannedSession } = TeamCredentialResourceDiscoverInputV1Schema.parse(input);
            const denied = plannedSession?.primaryTeamId === 'team-other';
            const changedVisibility = plannedSession?.teamVisibilityTeamIds.includes('team-visibility');
            const respondAfter = executionMachineId === 'machine-b' ? otherComputer.promise
                : denied ? refused.promise : changedVisibility ? empty.promise : undefined;
            const page = { resources: !applications ? [generic] : denied
                ? [{ ...generic, readiness }] : changedVisibility ? [] : [resource], nextCursor: null };
            return { respondAfter, body: TeamCredentialResourceDiscoveryPageV1Schema.parse({ ...page, failures: [],
                ...(applications ? { applicationPages: applications.map(() => page) } : {}),
            }) };
        } });
        describeProviderModels.mockResolvedValue({ ...projection(), teamCredentialResources: [resource] });
        const initialProps: { teamId: string; machineId: string; visibility?: string } = { teamId: 'team-1', machineId: 'machine-a' };
        const hook = await renderHook(({ teamId, machineId, visibility }) =>
            useHomeTeamCredentialModelCatalog({
                serverId, enabled: true, agentTargetKey, machineId,
                plannedSession: { primaryTeamId: teamId, teamVisibilityTeamIds: visibility ? [visibility] : [] },
            }), { initialProps });
        const modelIds = () => hook.getCurrent().resources.flatMap(row => row.providerModels.map(model => model.selection.modelId));
        const expectReady = async () => await waitForHomeGovernance(() => {
            expect(hook.getCurrent().current).toBe(true);
            expect(modelIds()).toEqual([selection.modelId]);
        });
        try {
            await expectReady();
            await hook.rerender({ teamId: 'team-other', machineId: 'machine-a' });
            expect(hook.getCurrent().current).toBe(false);
            expect(modelIds()).toEqual([selection.modelId]);
            expect(hook.getCurrent().resourceStatusByKey.get('team-1:muse-share')).toEqual({ kind: 'pending' });
            refused.resolve();
            await waitForHomeGovernance(() => {
                expect(hook.getCurrent().current).toBe(true);
                expect(modelIds()).toEqual([]);
                expect(hook.getCurrent().resources[0]?.readiness).toEqual(readiness);
            });

            await hook.rerender({ teamId: 'team-1', machineId: 'machine-a' });
            await expectReady();
            await hook.rerender({ teamId: 'team-1', machineId: 'machine-a', visibility: 'team-visibility' });
            expect(modelIds()).toEqual([selection.modelId]);
            empty.resolve();
            await waitForHomeGovernance(() => {
                expect(hook.getCurrent().current).toBe(true);
                expect(modelIds()).toEqual([]);
            });

            await hook.rerender({ teamId: 'team-1', machineId: 'machine-a' });
            await expectReady();
            await hook.rerender({ teamId: 'team-other', machineId: 'machine-b' });
            expect(hook.getCurrent().current).toBe(false);
            expect(modelIds()).toEqual([]);
        } finally {
            refused.resolve();
            empty.resolve();
            otherComputer.resolve();
            await hook.unmount();
        }
    });

    it('recovers a cold Machine transport refusal on the addressed Machine reconnect', async () => {
        const { clearMachineRequestReachabilityForMachine } = await import('@/sync/domains/machines/reachability/machineReachability');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const scope = captureActiveServerAccountScopeLifetime()!.scope;
        describeProviderModels.mockResolvedValueOnce({ status: 'error', error: createProviderErrorV1('provider_machine_unavailable') });
        describeProviderModels.mockResolvedValue(projection(['pc_recovered']));
        const hook = await renderHook(() => useProviderModelProjection({ enabled: true, machineId: 'machine-a', serverId,
            agentTargetKey: 'agent:happier.agent.codex/codex' }));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().error?.code).toBe('provider_machine_unavailable'));
            await act(async () => { clearMachineRequestReachabilityForMachine(scope, 'machine-b'); });
            expect(projectionRequests).toHaveLength(1);
            await act(async () => { clearMachineRequestReachabilityForMachine(scope, 'machine-a'); });
            await waitForHomeGovernance(() => expect(hook.getCurrent().data?.groups).toMatchObject([{ connectionId: 'pc_recovered' }]));
            expect(projectionRequests).toHaveLength(2);
        } finally { await hook.unmount(); }
    });

    it('loads the Provider catalog without reinterpreting a selected Team resource as a native model', async () => {
        describeProviderModels.mockResolvedValue(projection());
        const currentSelection = { kind: 'team_credential_provider_model' as const, teamId: 'team-a', resourceId: 'resource-a',
            expectedResourceRevision: 7, deliveryMode: 'brokered' as const, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'same' };
        const hook = await renderHook(() => useProviderModelProjection({ enabled: true, machineId: 'machine-a', serverId,
            agentTargetKey: currentSelection.agentTargetKey, currentSelection }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().status).toBe('success'));
            expect(projectionRequests.at(-1)?.payload).not.toHaveProperty('currentSelection');
        } finally { await hook.unmount(); }
    });

    it('reads the selected Provider purpose through a distinct Action query on the same bindings', async () => {
        const firstPurpose = { consumer: { pluginId: 'acme.provider', localId: 'gateway' }, purpose: 'upstream' };
        const secondPurpose = { ...firstPurpose, purpose: 'secondary' };
        const connectedServices = { v: 2 as const, bindingsByServiceId: {} };
        describeProviderModels.mockImplementation(async (request: { connectedAccountSourcePurpose?: typeof firstPurpose }) =>
            projection(request.connectedAccountSourcePurpose?.purpose === 'upstream' ? ['pc_selected'] : []));
        const hook = await renderHook(({ purpose }) => useProviderModelProjection({ enabled: true, machineId: 'machine-a', serverId,
            agentTargetKey: 'agent:happier.agent.codex/codex', connectedServices, connectedAccountSourcePurpose: purpose }),
        { initialProps: { purpose: firstPurpose } });
        try {
            await vi.waitFor(() => expect(hook.getCurrent().data?.groups).toHaveLength(1));
            await hook.rerender({ purpose: secondPurpose });
            await vi.waitFor(() => expect(hook.getCurrent().data?.groups).toEqual([]));
            expect(projectionRequests.map(({ payload }) => payload)).toMatchObject([
                { connectedServices, connectedAccountSourcePurpose: firstPurpose },
                { connectedServices, connectedAccountSourcePurpose: secondPurpose },
            ]);
        } finally { await hook.unmount(); }
    });

    describe.each(['projection', 'connection-list'] as const)('%s query retention', kind => {
        type QueryProps = { connectionId: string; active?: boolean };
        type QueryData = ReturnType<typeof useProviderModelProjection>['data'] | ReturnType<typeof useProviderConnectionModels>['models'];
        const useRead: (props: QueryProps) => QueryData = kind === 'projection'
            ? function useProjectionQuery(props: QueryProps) {
                return useProviderModelProjection({ enabled: true, machineId: 'machine-a', serverId, active: props.active,
                    agentTargetKey: 'agent:happier.agent.codex/codex', sourceConnectionId: props.connectionId }).data;
            }
            : function useConnectionListQuery(props: QueryProps) {
                const { models } = useProviderConnectionModels({ enabled: true, machineId: 'machine-a', serverId, ...props });
                return models.length ? models : null;
            };
        beforeEach(() => {
            describeProviderModels.mockResolvedValue(projection(['pc_result']));
            rpc.intercept(RPC_METHODS.DAEMON_PROVIDERS_MODELS, request => ({ status: 'success', connectionId: (request.payload as { connectionId: string }).connectionId,
                connectionRevision: 1, manualModelPolicy: 'allowed', modelLoadAction: 'descriptor_absent',
                models: [{ id: 'model-a', source: 'probe', stale: false, loadState: 'unknown', visibility: 'visible' }] }));
        });

        it('releases superseded query snapshots as one mounted reader changes A to B to C', async () => {
            const reader = await renderHook(useRead, { initialProps: { connectionId: 'pc_a' } });
            await flushHookEffects();
            expect(reader.getCurrent()).not.toBeNull();
            await reader.rerender({ connectionId: 'pc_b' });
            await flushHookEffects();
            expect(reader.getCurrent()).not.toBeNull();
            await reader.rerender({ connectionId: 'pc_c' });
            await flushHookEffects();
            const current = reader.getCurrent();
            expect(current).not.toBeNull();
            for (const connectionId of ['pc_a', 'pc_b', 'pc_c']) {
                const retained = await renderHook(useRead, { initialProps: { connectionId, active: false } });
                expect(retained.getCurrent()).toBe(connectionId === 'pc_c' ? current : null);
                await retained.unmount();
            }
        });

        it('keeps another observer’s old query and retains it when that observer unmounts', async () => {
            const reader = await renderHook(useRead, { initialProps: { connectionId: 'pc_a' } });
            await flushHookEffects();
            const peer = await renderHook(useRead, { initialProps: { connectionId: 'pc_a' } });
            await flushHookEffects();
            const previous = peer.getCurrent();
            expect(previous).not.toBeNull();
            await reader.rerender({ connectionId: 'pc_b' });
            await flushHookEffects();
            expect(peer.getCurrent()).toBe(previous);
            await peer.unmount();
            const reopened = await renderHook(useRead, { initialProps: { connectionId: 'pc_a', active: false } });
            expect(reopened.getCurrent()).toBe(previous);
        });
    });

    it('preserves a failed Machine declaration projection instead of reporting model catalog loading', async () => {
        await account.reset();
        serverId = (await account.restore({ features: createRootLayoutFeaturesResponse({ features: {
            providers: { enabled: true }, teams: { enabled: true, credentialResources: { enabled: true, externalApi: { enabled: false } } },
        } }) })).serverId;
        account.home.answer(serverId, '/v1/teams/list', { body: { items: [], nextCursor: null } });
        answerDiscovery([]);
        rpc.intercept(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, () => {
            throw new RpcError('Machine transport unavailable', RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE);
        });
        const { useHomeTeamCredentialModelCatalog } = await import('@/hooks/teams/useHomeTeamCredentialModelCatalog');
        const { useDaemonMergedProjectionInputs } = await import('@/agents/backendCatalog/useDaemonMergedProjectionInputs');
        const hook = await renderHook(() => ({
            projection: useDaemonMergedProjectionInputs({ serverId, machineId: 'machine-a', sections: 'complete' }),
            catalog: useHomeTeamCredentialModelCatalog({ serverId, enabled: true, machineId: 'machine-a',
                agentTargetKey: 'agent:happier.agent.codex/codex' }),
        }));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().projection).toMatchObject({
                phase: 'error', failureReason: 'transport-unavailable',
            }));
            await waitForHomeGovernance(() => expect(hook.getCurrent().catalog.condition).toMatchObject({
                reason: 'error', retryable: true,
            }));
            expect(hook.getCurrent().catalog.current).toBe(false);
            installBundledProviderDeclarationsRpcBoundary(rpc);
            await act(async () => { await hook.getCurrent().catalog.reload(); });
            await waitForHomeGovernance(() => expect(hook.getCurrent().catalog).toMatchObject({
                current: true, condition: null,
            }));
        } finally { await hook.unmount(); }
    });

    it('refreshes unchanged Home choices on the execution Machine and retains the last valid result on failure', async () => {
        await account.reset();
        serverId = (await account.restore({ features: createRootLayoutFeaturesResponse({ features: {
            providers: { enabled: true }, teams: { enabled: true, credentialResources: { enabled: true, externalApi: { enabled: false } } },
        } }) })).serverId;
        const { readAccountAgentProviderRequirements, readAccountProviderDeclarations } = await import('@/providers/catalog/accountProviderDeclarations');
        const { getBundledAgentDeclaration } = await import('@/agents/registry/registryCore');
        const { qualifyPluginContributionReferenceV1 } = await import('@happier-dev/protocol/plugins/contribution-identity');
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const agentDeclaration = getBundledAgentDeclaration('codex')!;
        const connectedAccounts = agentDeclaration.connectedAccounts.map(purpose => ({ ...purpose,
            service: qualifyPluginContributionReferenceV1(purpose.service, agentDeclaration.identity.pluginId),
        }));
        const requirements = readAccountAgentProviderRequirements(agentTargetKey, { kind: 'account' })!;
        const declarations = readAccountProviderDeclarations({ kind: 'account' });
        const applications = projectAgentProviderBrokerApplications({ agentTargetKey, acceptedProtocols: requirements.acceptsProtocols,
            providers: declarations.flatMap(declaration => {
                const parsed = parseProviderContributionIdentityV1(declaration.contributionKey);
                return parsed ? [{ identity: parsed.identity, definition: declaration.definition }] : [];
            }) });
        const application = applications[0]!;
        expect(application).toBeDefined();
        const declaration = declarations.find(candidate => {
            const parsed = parseProviderContributionIdentityV1(candidate.contributionKey);
            return parsed?.identity.pluginId === application.implementationIdentity.pluginId
                && parsed.identity.localId === application.implementationIdentity.localId;
        })!;
        const declarationProjection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            agentsById: { codex: { id: 'codex', identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
                providerRequirements: requirements, connectedAccounts } },
            familiesById: { providers: { family: 'providers', entriesById: { [declaration.contributionKey]: {
                id: declaration.contributionKey, pluginId: application.implementationIdentity.pluginId,
                provenance: declaration.provenance, sourceKind: 'path', definition: declaration.definition,
            } } } },
        });
        const rawBasis = TeamCredentialResourceCatalogEntryV1Schema.parse({ id: 'shared', teamId: 'team-1',
            displayName: teamCredentialDisplayNameFixture('Gateway'), resourceRevision: 1,
            deliveryPolicy: { preferredAllowedModes: ['vendor-native', 'brokered'] }, allowedRoutes: ['vendor-native', 'brokered'],
            readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
            directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed', connectedServiceSelections: [],
            sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } },
            providerModels: [{ descriptor: { id: 'model-a', name: 'Shared model' }, sourceRevision: 'source-1', application, availability: 'available',
                selection: { kind: 'team_credential_provider_model', teamId: 'team-1', resourceId: 'shared', expectedResourceRevision: 1,
                    deliveryMode: 'brokered', agentTargetKey, modelId: 'model-a' } }],
        });
        const firstRow = rawBasis.providerModels[0]!;
        const raw = TeamCredentialResourceCatalogEntryV1Schema.parse({ ...rawBasis, providerModels: [
            firstRow,
            { ...firstRow, application: { ...application, endpointTemplateId: `${application.endpointTemplateId}-alternate` } },
            { ...firstRow, sourceRevision: 'source-2', nativeSource: { providerTicket: 'u'.repeat(43) } },
        ] });
        const resolved = TeamCredentialResourceCatalogEntryV1Schema.parse({ ...raw,
            providerModels: raw.providerModels.slice(0, 1).map(row => ({ ...row, selection: { ...row.selection, deliveryMode: 'vendor-native' },
                nativeSource: { providerTicket: 't'.repeat(43) } })),
        });
        account.home.answer(serverId, '/v1/teams/list', { body: { items: [teamSummaryFixture()], nextCursor: null } });
        answerDiscovery([raw]);
        describeProviderModels.mockResolvedValue({ ...projection(), teamCredentialResources: [resolved] });
        const { useHomeTeamCredentialModelCatalog } = await import('@/hooks/teams/useHomeTeamCredentialModelCatalog');
        const hook = await renderHook(() => useHomeTeamCredentialModelCatalog({ serverId, enabled: true, machineId: 'machine-a',
            agentTargetKey, declarationProjection }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().current).toBe(true));
        expect(hook.getCurrent().resources[0]?.providerModels.map(row => row.selection.deliveryMode)).toEqual(['vendor-native']);
        expect(projectionRequests).toHaveLength(1);
        expect.soft(projectionRequests[0]?.payload).toMatchObject({ teamCredentialResources: [raw] });
        expect(account.home.requestsFor(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1).every(request =>
            typeof request.input === 'object' && request.input !== null && 'executionMachineId' in request.input && request.input.executionMachineId === 'machine-a')).toBe(true);
        let finishProjection!: (value: unknown) => void;
        describeProviderModels.mockImplementationOnce(() => new Promise(resolve => { finishProjection = resolve; }));
        let refreshing!: Promise<void>;
        await act(async () => { refreshing = hook.getCurrent().reload(); });
        await waitForHomeGovernance(() => expect(projectionRequests).toHaveLength(2));
        expect(projectionRequests[1]?.payload).toMatchObject({ teamCredentialResources: [raw] });
        await waitForHomeGovernance(() => expect(hook.getCurrent().current).toBe(false));
        expect(hook.getCurrent().resources).toEqual([resolved]);
        expect.soft(hook.getCurrent().resourceStatusByKey?.get('team-1:shared')).toEqual({ kind: 'pending' });
        await act(async () => { finishProjection({ ...projection(), teamCredentialResources: [resolved] }); await refreshing; });
        await waitForHomeGovernance(() => expect(hook.getCurrent().current).toBe(true));
        expect(projectionRequests).toHaveLength(2);
        describeProviderModels.mockResolvedValue(projection());
        await act(async () => { await hook.getCurrent().reload(); });
        await waitForHomeGovernance(() => expect(projectionRequests).toHaveLength(3));
        await waitForHomeGovernance(() => expect(hook.getCurrent().resourceStatusByKey?.get('team-1:shared')).toMatchObject({
            kind: 'failed', code: 'provider_rpc_response_invalid',
        }));
        expect(hook.getCurrent().current).toBe(false);
        expect(hook.getCurrent().resources).toEqual([resolved]);
        describeProviderModels.mockResolvedValue({ ...projection(), teamCredentialResources: [resolved] });
        account.home.answer(serverId, TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, { dispatchThenFail: true });
        await act(async () => { await hook.getCurrent().reload(); });
        expect(hook.getCurrent().resourceStatusByKey?.get('team-1:shared')).toEqual({ kind: 'homeUnreachable' });
        // A retryable Home failure cannot make a selection current again after Home reachability was lost.
        answerDiscovery([], [{ teamId: 'team-1', error: 'team_authentication_policy_unavailable' }]);
        await act(async () => { await hook.getCurrent().reload(); });
        expect(hook.getCurrent().resourceStatusByKey?.get('team-1:shared')).toMatchObject({
            kind: 'failed', code: 'team_authentication_policy_unavailable',
        });
        expect(hook.getCurrent().resources).toEqual([resolved]);
        expect(projectionRequests).toHaveLength(3);
        answerDiscovery([]);
        await act(async () => { await hook.getCurrent().reload(); });
        await waitForHomeGovernance(() => expect(hook.getCurrent().current).toBe(true));
        expect(hook.getCurrent().resources).toEqual([]);
        expect(hook.getCurrent().resourceStatusByKey?.size).toBe(0);

        const restored = TeamCredentialResourceCatalogEntryV1Schema.parse({ ...raw, resourceRevision: 3,
            providerModels: rawBasis.providerModels.map(row => ({ ...row,
                selection: { ...row.selection, expectedResourceRevision: 3 },
            })),
        });
        answerDiscovery([restored]);
        describeProviderModels.mockResolvedValue({ ...projection(), teamCredentialResources: [restored] });
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } = await import('@happier-dev/protocol/changes');
        await act(async () => { publishHomeAccountChange(serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1]); });
        await waitForHomeGovernance(() => {
            expect(hook.getCurrent().current).toBe(true);
            expect(hook.getCurrent().resources[0]?.resourceRevision).toBe(3);
        });
        expect(projectionRequests).toHaveLength(4);
        expect(projectionRequests[3]?.payload).toMatchObject({ teamCredentialResources: [restored] });
        // Another Team that only waits for its own sign-in leaves this share's models usable on a computer read for the first time.
        account.home.answer(serverId, '/v1/teams/list', { body: { items: [teamSummaryFixture(),
            teamSummaryFixture({ id: 'team-2', name: 'Company Fixture' })], nextCursor: null } });
        answerDiscovery([restored], [{ teamId: 'team-2', error: 'team_authentication_required' }]);
        await act(async () => { await hook.getCurrent().reload(); });
        const beside = await renderHook(() => useHomeTeamCredentialModelCatalog({ serverId, enabled: true, machineId: 'machine-b',
            agentTargetKey, declarationProjection }));
        await waitForHomeGovernance(() => expect(beside.getCurrent().resourceStatusByKey.get('team-1:shared')).toEqual({ kind: 'current' }));
        expect(beside.getCurrent().probe).toMatchObject({ failed: false, teamSignIns: [{ teamId: 'team-2' }] });
        await beside.unmount();
        const { buildTeamCredentialModelPickerSections } = await import('@/components/sessions/modelPicker/buildTeamCredentialModelPickerSections');
        const sections = buildTeamCredentialModelPickerSections({
            declarationContext: { kind: 'machine', projection: declarationProjection },
            agentTargetKey, teamCredentialResources: hook.getCurrent().resources,
            teamCredentialResourceStatusByKey: hook.getCurrent().resourceStatusByKey,
        });
        expect(sections[0]?.options[0]).toMatchObject({ availability: 'available',
            value: { resourceId: restored.id, expectedResourceRevision: 3 } });
    });

    it('projects a gathered Team catalog once on the exact execution Machine and withdraws it on target change', async () => {
        const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({ id: 'resource-1', teamId: 'team-1',
            displayName: teamCredentialDisplayNameFixture('Shared'), resourceRevision: 1,
            readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
            directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
            providerModels: [], connectedServiceSelections: [],
            sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.service.test', localId: 'chat' } } });
        const resources = Array.from({ length: 400 }, (_, index) => ({ ...resource, id: `resource-${index}` }));
        describeProviderModels.mockResolvedValue({ ...projection(), teamCredentialResources: resources });
        const rendered = await renderHook((props: { machineId: string; active: boolean }) => useProviderModelProjection({
            enabled: true, ...props, serverId, agentTargetKey: 'agent:happier.agent.codex/codex', teamCredentialResources: resources,
        }), { initialProps: { machineId: 'machine-a', active: true } });
        await flushHookEffects();
        expect(projectionRequests).toHaveLength(1);
        expect(projectionRequests[0]?.payload).toMatchObject({ teamCredentialResources: resources });
        expect(rendered.getCurrent().data?.teamCredentialResources).toEqual(resources);
        const stringify = JSON.stringify;
        let catalogSerializations = 0;
        const serialization = vi.spyOn(JSON, 'stringify').mockImplementation((...args: Parameters<typeof stringify>) => {
            const result = stringify(...args);
            if (result?.includes('resource-399')) catalogSerializations += 1;
            return result;
        });
        try {
            await rendered.rerender({ machineId: 'machine-a', active: true });
            expect(catalogSerializations).toBe(0);
        } finally { serialization.mockRestore(); }
        await rendered.rerender({ machineId: 'machine-a', active: false });
        await flushHookEffects();
        expect(projectionRequests).toHaveLength(1);
        await rendered.rerender({ machineId: 'machine-b', active: true });
        await flushHookEffects();
        expect(projectionRequests).toHaveLength(2);
        expect(rendered.getCurrent().data?.teamCredentialResources).toEqual(resources);
        expect(projectionRequests.at(-1)?.payload).toMatchObject({ teamCredentialResources: resources });
        describeProviderModels.mockResolvedValue(projection());
        await act(async () => { await rendered.getCurrent().refresh(); });
        expect(rendered.getCurrent().error?.code).toBe('provider_rpc_response_invalid');
        expect(rendered.getCurrent().data?.teamCredentialResources).toEqual(resources);
    });

    it('shares connection-model list demand and retains its distinct policy facts across reopen and failed refresh', async () => {
        const firstResult = { status: 'success' as const, connectionId: 'pc_a', connectionRevision: 2,
            manualModelPolicy: 'allowed' as const, modelLoadAction: 'descriptor_absent' as const,
            models: [{ id: 'model-a', source: 'probe' as const, stale: false,
                loadState: 'unknown' as const, visibility: 'visible' as const }] };
        let resolveRead!: (value: unknown) => void;
        const read = vi.fn(() => new Promise(resolve => { resolveRead = resolve; }));
        rpc.intercept(RPC_METHODS.DAEMON_PROVIDERS_MODELS, () => read());
        const input = { enabled: true, machineId: 'machine-a', serverId, connectionId: 'pc_a' };
        const first = await renderHook(() => useProviderConnectionModels(input));
        // Omitted and explicit Home both resolve to this same applied Account.
        const second = await renderHook(() => useProviderConnectionModels({ ...input, serverId: null }));
        await act(async () => resolveRead(firstResult));
        expect(read).toHaveBeenCalledTimes(1);
        expect(first.getCurrent().models).toBe(second.getCurrent().models);
        expect(second.getCurrent()).toMatchObject({ connectionRevision: 2, manualModelPolicy: 'allowed', modelLoadAction: 'descriptor_absent' });
        const cached = first.getCurrent().models;
        await first.unmount();
        await second.unmount();
        const reopened = await renderHook(() => useProviderConnectionModels(input));
        expect(reopened.getCurrent().models).toBe(cached);
        expect(reopened.getCurrent().loading).toBe(true);
        await act(async () => resolveRead({ status: 'error', error: createProviderErrorV1('provider_endpoint_unavailable') }));
        expect(reopened.getCurrent().models).toBe(cached);
        expect(reopened.getCurrent().error?.code).toBe('provider_endpoint_unavailable');
        expect(read).toHaveBeenCalledTimes(2);
    });

    it('keeps a live connection-list borrower after its sibling closes and isolates the next connection', async () => {
        const answer = (connectionId: string) => ({ status: 'success' as const, connectionId, connectionRevision: 1,
            manualModelPolicy: 'catalog-only' as const, modelLoadAction: 'descriptor_absent' as const,
            models: [{ id: connectionId, source: 'probe' as const, stale: false,
                loadState: 'unknown' as const, visibility: 'visible' as const }] });
        let resolveRead!: (value: unknown) => void;
        const read = vi.fn(() => new Promise(resolve => { resolveRead = resolve; }));
        rpc.intercept(RPC_METHODS.DAEMON_PROVIDERS_MODELS, () => read());
        const input = { enabled: true, machineId: 'machine-a', serverId, connectionId: 'pc_a' };
        const first = await renderHook((props: { active: boolean }) => useProviderConnectionModels({ ...input, active: props.active }),
            { initialProps: { active: false } });
        expect(read).not.toHaveBeenCalled();
        await first.rerender({ active: true });
        const second = await renderHook((props: { connectionId: string }) => useProviderConnectionModels({ ...input, ...props }),
            { initialProps: { connectionId: 'pc_a' } });
        await first.unmount();
        await act(async () => resolveRead(answer('pc_a')));
        expect(read).toHaveBeenCalledTimes(1);
        expect(second.getCurrent().models[0]?.id).toBe('pc_a');
        await second.rerender({ connectionId: 'pc_b' });
        expect(second.getCurrent().models).toEqual([]);
        await act(async () => resolveRead(answer('pc_b')));
        expect(second.getCurrent().models[0]?.id).toBe('pc_b');
        expect(read).toHaveBeenCalledTimes(2);
    });

    it('shares admitted display results across surfaces and paints cached content during reopen revalidation', async () => {
        describeProviderModels.mockResolvedValueOnce(projection(['pc_first']));
        const input = { enabled: true, machineId: 'machine-a', serverId,
            agentTargetKey: 'agent:happier.agent.codex/codex' };
        const first = await renderHook(() => useProviderModelProjection(input));
        await flushHookEffects();
        const initialData = first.getCurrent().data;
        expect(initialData?.groups[0]?.connectionId).toBe('pc_first');
        let completeSecond!: (value: unknown) => void;
        describeProviderModels.mockImplementationOnce(() => new Promise(resolve => { completeSecond = resolve; }));
        const second = await renderHook(() => useProviderModelProjection(input));
        const secondWhileRefreshing = second.getCurrent();
        await act(async () => completeSecond(projection(['pc_updated'])));
        expect(secondWhileRefreshing.data).toBe(initialData);
        expect(secondWhileRefreshing.loading).toBe(true);
        expect(first.getCurrent().data).toBe(second.getCurrent().data);
        expect(first.getCurrent().data?.groups[0]?.connectionId).toBe('pc_updated');
        const updatedData = second.getCurrent().data;
        await first.unmount();
        await second.unmount();
        let completeReopen!: (value: unknown) => void;
        describeProviderModels.mockImplementationOnce(() => new Promise(resolve => { completeReopen = resolve; }));
        const reopened = await renderHook(() => useProviderModelProjection(input));
        const reopenedWhileRefreshing = reopened.getCurrent();
        await act(async () => completeReopen(projection(['pc_revalidated'])));
        expect(reopenedWhileRefreshing.data).toBe(updatedData);
        expect(reopenedWhileRefreshing.loading).toBe(true);
        expect(projectionRequests).toHaveLength(3);
        expect(reopened.getCurrent().data?.groups[0]?.connectionId).toBe('pc_revalidated');
    });

    it('shares display observations without treating them as a complete answer for either reader', async () => {
        installBundledProviderDeclarationsRpcBoundary(rpc);
        const finishPicker = createDeferred<void>();
        const input = { enabled: true, machineId: 'machine-a', serverId, mode: 'picker' as const,
            agentTargetKey: 'agent:happier.agent.codex/codex' };
        const reads = () => rpc.state.requests.filter(read => read.method === RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION);
        rpc.intercept(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, async request => {
            await request.notifyContinuation(projection(['pc_a']));
            await finishPicker.promise;
            return projection(['pc_a', 'pc_b']);
        });
        try {
            const picker = await renderHook(() => useProviderModelProjection({ ...input, open: true }));
            await waitForHomeGovernance(() => expect(picker.getCurrent().shownData?.groups.map(group => group.connectionId)).toEqual(['pc_a']));
            const reader = await renderHook(() => useProviderModelProjection(input));
            await flushHookEffects();
            expect(reads()).toHaveLength(1);
            await waitForHomeGovernance(() => {
                expect(reader.getCurrent().shownData?.groups.map(group => group.connectionId)).toEqual(['pc_a']);
            });
            expect(picker.getCurrent()).toMatchObject({ status: 'pending', data: null });
            expect(reader.getCurrent()).toMatchObject({ status: 'pending', data: null });
            await act(async () => finishPicker.resolve());
            await waitForHomeGovernance(() => {
                for (const hook of [picker, reader]) {
                    expect(hook.getCurrent().status).toBe('success');
                    expect(hook.getCurrent().data?.groups.map(group => group.connectionId)).toEqual(['pc_a', 'pc_b']);
                }
            });
            expect(reads()).toHaveLength(1);
        } finally {
            finishPicker.resolve();
        }
    });

    it('settles the shared projection when a later borrower closes before the reply', async () => {
        installBundledProviderDeclarationsRpcBoundary(rpc);
        const terminal = createDeferred<void>();
        const input = { enabled: true, open: true, machineId: 'machine-a', serverId, mode: 'picker' as const,
            agentTargetKey: 'agent:happier.agent.codex/codex' };
        const reads = () => rpc.state.requests.filter(read => read.method === RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION);
        rpc.intercept(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, async () => {
            await terminal.promise;
            return projection(['pc_a', 'pc_b']);
        });
        try {
            const first = await renderHook(() => useProviderModelProjection(input));
            await waitForHomeGovernance(() => expect(reads()).toHaveLength(1));
            const second = await renderHook(() => useProviderModelProjection(input));
            await flushHookEffects();
            await second.unmount();
            await act(async () => terminal.resolve());
            await waitForHomeGovernance(() => expect(first.getCurrent()).toMatchObject({ loading: false, error: null }));
            expect(first.getCurrent().status).toBe('success');
            expect(first.getCurrent().data?.groups.map(group => group.connectionId)).toEqual(['pc_a', 'pc_b']);
            expect(reads()).toHaveLength(1);
        } finally {
            terminal.resolve();
        }
    });

    it('shares source updates after another borrower joins and after the first borrower closes', async () => {
        installBundledProviderDeclarationsRpcBoundary(rpc);
        const terminal = createDeferred<void>();
        const input = { enabled: true, open: true, machineId: 'machine-a', serverId, mode: 'picker' as const,
            agentTargetKey: 'agent:happier.agent.codex/codex' };
        const reads = () => rpc.state.requests.filter(read => read.method === RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION);
        let notify!: (value: unknown) => Promise<void>;
        rpc.intercept(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, async request => {
            notify = request.notifyContinuation;
            await terminal.promise;
            return { ...projection(['pc_a', 'pc_b']), hiddenSources: [], refreshFailures: [], currentSelectionRecovery: null };
        });
        try {
            const first = await renderHook(() => useProviderModelProjection(input));
            await waitForHomeGovernance(() => expect(notify).toBeDefined());
            const second = await renderHook(() => useProviderModelProjection(input));
            await flushHookEffects();
            expect(reads()).toHaveLength(1);
            await act(async () => notify(projection(['pc_a'])));
            await waitForHomeGovernance(() => {
                expect(first.getCurrent().shownData?.groups.map(group => group.connectionId)).toEqual(['pc_a']);
                expect(second.getCurrent().shownData).toBe(first.getCurrent().shownData);
            });
            await first.unmount();
            await act(async () => notify(projection(['pc_b'])));
            await waitForHomeGovernance(() => expect(second.getCurrent().shownData?.groups.map(group => group.connectionId)).toEqual(['pc_a', 'pc_b']));
            expect(second.getCurrent()).toMatchObject({ status: 'pending', data: null });
            await act(async () => terminal.resolve());
            await waitForHomeGovernance(() => expect(second.getCurrent().status).toBe('success'));
            expect(second.getCurrent().data?.groups.map(group => group.connectionId)).toEqual(['pc_a', 'pc_b']);
            expect(reads()).toHaveLength(1);
        } finally {
            terminal.resolve();
        }
    });

    describe('a refresh held for the person’s confirmation', () => {
        it.each([
            { accepted: true, expectedConnectionId: 'pc_after_confirmation', expectedRefreshes: 1 },
            { accepted: false, expectedConnectionId: 'pc_before_confirmation', expectedRefreshes: 0 },
        ])('settles the saved UI Ask once (accepted: $accepted)', async ({ accepted, expectedConnectionId, expectedRefreshes }) => {
            await account.reset();
            serverId = (await account.restore()).serverId;
            await account.home.requireUiApproval(serverId, 'providers.models.refresh');
            const decision = createDeferred<boolean>();
            const { Modal } = await import('@/modal');
            const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false).mockReturnValueOnce(decision.promise);
            describeProviderModels.mockResolvedValue(projection(['pc_before_confirmation']));
            const hook = await renderHook(() => useProviderModelProjection({ enabled: true, machineId: 'machine-a', serverId,
                agentTargetKey: 'agent:happier.agent.codex/codex' }));
            const refreshes = () => projectionRequests.filter(request => (request.payload as { forceRefresh?: boolean }).forceRefresh);
            try {
                await waitForHomeGovernance(() => expect(hook.getCurrent().data?.groups[0]?.connectionId).toBe('pc_before_confirmation'));
                expect(confirm).not.toHaveBeenCalled();
                describeProviderModels.mockResolvedValue(projection(['pc_after_confirmation']));
                let refresh!: Promise<void>;
                await act(async () => { refresh = hook.getCurrent().refresh(); });
                await waitForHomeGovernance(() => expect({ confirmations: confirm.mock.calls.length, error: hook.getCurrent().error?.code,
                    dispatches: refreshes().length, loading: hook.getCurrent().loading }).toEqual({ confirmations: 1, error: undefined,
                    dispatches: 0, loading: true }));
                expect(hook.getCurrent().data?.groups[0]?.connectionId).toBe('pc_before_confirmation');

                await act(async () => { decision.resolve(accepted); await refresh; });
                expect(confirm).toHaveBeenCalledOnce();
                expect(account.home.artifacts(serverId).list()).toEqual([]);
                expect(hook.getCurrent()).toMatchObject({ loading: false, error: null, pendingApproval: null });
                expect(hook.getCurrent().data?.groups[0]?.connectionId).toBe(expectedConnectionId);
                expect(refreshes()).toHaveLength(expectedRefreshes);
            } finally {
                decision.resolve(false);
                confirm.mockRestore();
                await hook.unmount();
            }
        });
    });

    it('withdraws cached display results on same-Account credential replacement while closed', async () => {
        describeProviderModels.mockResolvedValue(projection(['pc_old_credential']));
        const input = { enabled: true, machineId: 'machine-a', serverId,
            agentTargetKey: 'agent:happier.agent.codex/codex' };
        const first = await renderHook((props: { active: boolean }) => useProviderModelProjection({ ...input, active: props.active }),
            { initialProps: { active: true } });
        await flushHookEffects();
        expect(first.getCurrent().data?.groups[0]?.connectionId).toBe('pc_old_credential');
        await first.rerender({ active: false });
        const beforeReplacement = projectionRequests.length;
        const [{ TokenStorage }, { getServerProfileById }] = await Promise.all([
            import('@/auth/storage/tokenStorage'), import('@/sync/domains/server/serverProfiles'),
        ]);
        const serverUrl = getServerProfileById(serverId)!.serverUrl;
        const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
        expect(credentials).not.toBeNull();
        await act(async () => {
            await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, {
                ...credentials!, token: `${credentials!.token}-replacement`,
            });
        });
        await flushHookEffects();
        expect(first.getCurrent().data).toBeNull();
        expect(projectionRequests).toHaveLength(beforeReplacement);
        await first.unmount();
    });

    it('takes shown rows away with the Account access they were read under', async () => {
        describeProviderModels.mockResolvedValueOnce(projection(['pc_a']));
        const scope = await account.restore({ waivedActions: ['providers.models.refresh'] });
        serverId = scope.serverId;
        const rendered = await renderHook(() => useProviderModelProjection({ enabled: true, machineId: 'machine-a', serverId,
            agentTargetKey: 'agent:happier.agent.codex/codex' }));
        await waitForHomeGovernance(() => expect(rendered.getCurrent().shownData?.groups[0]?.connectionId).toBe('pc_a'));
        describeProviderModels.mockReturnValue(createDeferred<unknown>().promise);
        await act(async () => { applyProviderCatalogSnapshot(scope, { status: 'unavailable', reason: 'forbidden' }, true); });
        await flushHookEffects();
        expect(rendered.getCurrent().shownData).toBeNull();
    });

    it('changes source browsing without changing the exact selected tuple or favorite identity', async () => {
        describeProviderModels.mockResolvedValue(projection(['pc_a']));
        const currentSelection = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: ProviderConnectionIdSchema.parse('pc_a'), modelId: 'same' };
        const favorite = { ...currentSelection, providerConnectionId: ProviderConnectionIdSchema.parse('pc_off') };
        const initialProps: { sourceConnectionId?: string } = { sourceConnectionId: 'pc_off' };
        const rendered = await renderHook((props: { sourceConnectionId?: string }) => useProviderModelProjection({
            enabled: true, machineId: 'machine-a', serverId, agentTargetKey: currentSelection.agentTargetKey,
            currentSelection, sourceConnectionId: props.sourceConnectionId, favoriteSelections: [favorite],
        }), { initialProps });
        await flushHookEffects();
        expect(projectionRequests.at(-1)?.payload).toMatchObject({ sourceConnectionId: 'pc_off', currentSelection, favoriteSelections: [favorite] });
        await rendered.rerender({});
        await flushHookEffects();
        const payload = projectionRequests.at(-1)?.payload;
        expect(payload).toMatchObject({ currentSelection, favoriteSelections: [favorite] });
        expect(payload).not.toHaveProperty('sourceConnectionId');
    });
    it('requests models only on picker demand and retains its projection when the picker closes', async () => {
        describeProviderModels.mockResolvedValue(projection(['pc_a']));
        const rendered = await renderHook((props: { active: boolean }) => useProviderModelProjection({
            enabled: true, active: props.active, machineId: 'machine-a', serverId,
            agentTargetKey: 'agent:happier.agent.codex/codex',
        }), { initialProps: { active: false } });
        await flushHookEffects();
        const closed = rendered.getCurrent();
        await rendered.rerender({ active: false });
        expect(rendered.getCurrent()).toBe(closed);
        expect(describeProviderModels).toHaveBeenCalledTimes(0);
        await rendered.rerender({ active: true });
        await flushHookEffects();
        expect(describeProviderModels).toHaveBeenCalledTimes(1);
        const opened = rendered.getCurrent();
        await rendered.rerender({ active: true });
        expect(rendered.getCurrent()).toBe(opened);
        const data = rendered.getCurrent().data;
        expect(data?.groups[0]?.connectionId).toBe('pc_a');
        const refresh = rendered.getCurrent().refresh;
        const refreshWithResult = rendered.getCurrent().refreshWithResult;
        await rendered.rerender({ active: false });
        await act(async () => { await refresh(); await refreshWithResult(); });
        expect(describeProviderModels).toHaveBeenCalledTimes(1);
        expect(rendered.getCurrent().data).toBe(data);
        expect(rendered.getCurrent().refresh).toBe(refresh);
        expect(rendered.getCurrent().refreshWithResult).toBe(refreshWithResult);
        await rendered.rerender({ active: true });
        await flushHookEffects();
        expect(describeProviderModels).toHaveBeenCalledTimes(1);
    });

    it('projects an API-token creation machine with an omitted Home through the applied Account and retires its old read', async () => {
        // ApiTokenGrantModelMachine omits the Home when the creation machine differs from the Administration target.
        const stagedServerId = await account.addHome({ name: 'Staged Provider Home',
            serverUrl: 'https://provider-settings-staged.test', accountId: 'account-staged', active: true });
        const [{ getAppliedActiveServerSnapshot }, { getActiveServerSnapshot }] = await Promise.all([
            import('@/sync/runtime/orchestration/connectionManager'),
            import('@/sync/domains/server/serverRuntime'),
        ]);
        expect(getActiveServerSnapshot().serverId).toBe(stagedServerId);
        expect(getAppliedActiveServerSnapshot().serverId).toBe(serverId);
        let resolveA!: (value: unknown) => void;
        describeProviderModels
            .mockImplementationOnce(() => new Promise(resolve => { resolveA = resolve; }))
            .mockResolvedValueOnce(projection(['pc_account_b']));
        const rendered = await renderHook(() => useProviderModelProjection({
            enabled: true, machineId: 'machine-a', serverId: null,
            agentTargetKey: 'agent:happier.agent.codex/codex',
        }));
        await flushHookEffects({ cycles: 2, turns: 3 });
        expect(projectionRequests).toHaveLength(1);
        expect(projectionRequests[0]?.serverId).toBe(serverId);
        const refreshFromAccountA = rendered.getCurrent().refresh;

        // Staging another Home intentionally leaves A's runtime applied. A
        // warm Account replacement therefore uses the serialized switch owner,
        // rather than cold restore on an already-initialized Sync instance.
        await account.restore({ accountId: 'account-b', activation: 'switch', waivedActions: ['providers.models.refresh'] });
        await rendered.rerender();
        await waitForHomeGovernance(() => expect(rendered.getCurrent().data?.groups).toMatchObject([
            { connectionId: 'pc_account_b' },
        ]));
        expect(projectionRequests).toHaveLength(2);
        expect(projectionRequests[1]?.serverId).toBe(serverId);

        await act(async () => { resolveA(projection(['pc_retired_a'])); await refreshFromAccountA(); });
        expect(rendered.getCurrent().data?.groups).toMatchObject([{ connectionId: 'pc_account_b' }]);
        expect(projectionRequests).toHaveLength(2);
    });

    it('clears Account A projection and starts one Account B read when routing ids stay equal', async () => {
        let resolveA!: (value: unknown) => void;
        let resolveB!: (value: unknown) => void;
        describeProviderModels
            .mockImplementationOnce(() => new Promise((resolve) => { resolveA = resolve; }))
            .mockImplementationOnce(() => new Promise((resolve) => { resolveB = resolve; }));
        const rendered = await renderHook(() => useProviderModelProjection({
            enabled: true,
            machineId: 'machine-a',
            serverId,
            agentTargetKey: 'agent:happier.agent.codex/codex',
        }));
        const refreshFromAccountA = rendered.getCurrent().refresh;
        expect(describeProviderModels).toHaveBeenCalledTimes(1);

        await act(async () => {
            await account.restore({ accountId: 'account-b' });
            await rendered.rerender();
        });

        expect(rendered.getCurrent().data).toBeNull();
        await flushHookEffects({ cycles: 2, turns: 2 });
        expect(describeProviderModels).toHaveBeenCalledTimes(2);

        await act(async () => {
            resolveA(projection(['pc_a']));
        });
        expect(rendered.getCurrent().data).toBeNull();

        await act(async () => {
            resolveB(projection(['pc_b']));
        });
        expect(rendered.getCurrent().data?.groups).toMatchObject([{ connectionId: 'pc_b' }]);

        await act(async () => { await refreshFromAccountA(); });
        expect(describeProviderModels).toHaveBeenCalledTimes(2);
        expect(rendered.getCurrent().data?.groups).toMatchObject([{ connectionId: 'pc_b' }]);
    });

    it('clears a successful projection immediately when its machine scope changes', async () => {
        let resolveB!: (value: unknown) => void;
        const observed: Array<Readonly<{ machineId: string; connectionIds: readonly string[]; status?: string }>> = [];
        describeProviderModels
            .mockResolvedValueOnce(projection(['pc_a']))
            .mockImplementationOnce(() => new Promise((resolve) => { resolveB = resolve; }));
        const rendered = await renderHook((props: { machineId: string }) => {
            const projection = useProviderModelProjection({
                enabled: true, machineId: props.machineId, serverId, agentTargetKey: 'agent:happier.agent.codex/codex',
            });
            observed.push({
                machineId: props.machineId,
                connectionIds: (projection.data?.groups ?? []).map((group) => String(group.connectionId)),
                status: projection.status,
            });
            return projection;
        }, { initialProps: { machineId: 'machine-a' } });
        await flushHookEffects({ cycles: 2, turns: 2 });
        expect(rendered.getCurrent().data?.groups).toMatchObject([{ connectionId: 'pc_a' }]);
        expect(rendered.getCurrent().status).toBe('success');

        const scopeChangeRenderStart = observed.length;
        await rendered.rerender({ machineId: 'machine-b' });
        expect(rendered.getCurrent().data).toBeNull();
        expect(rendered.getCurrent().status).toBe('pending');
        expect(observed.slice(scopeChangeRenderStart).every((entry) => (
            entry.machineId !== 'machine-b' || !entry.connectionIds.includes('pc_a')
        ))).toBe(true);
        await act(async () => resolveB(projection()));
    });

    it('drops a delayed old-machine response after the target machine changes', async () => {
        let resolveA!: (value: unknown) => void;
        describeProviderModels
            .mockImplementationOnce(() => new Promise((resolve) => { resolveA = resolve; }))
            .mockResolvedValueOnce(projection());
        const rendered = await renderHook((props: { machineId: string }) => useProviderModelProjection({
            enabled: true, machineId: props.machineId, serverId, agentTargetKey: 'agent:happier.agent.codex/codex',
        }), { initialProps: { machineId: 'machine-a' } });

        await rendered.rerender({ machineId: 'machine-b' });
        await flushHookEffects({ cycles: 2, turns: 2 });
        expect(rendered.getCurrent().data).toEqual(projection());

        await act(async () => {
            resolveA(projection(['pc_stale_a']));
        });
        await flushHookEffects({ cycles: 2, turns: 2 });
        expect(rendered.getCurrent().data?.groups).toEqual([]);
        expect(describeProviderModels).toHaveBeenNthCalledWith(2, expect.objectContaining({ machineId: 'machine-b' }));
    });

    it('does no credential or RPC work until model projection is enabled', async () => {
        const [{ TokenStorage }, { getServerProfileById }] = await Promise.all([
            import('@/auth/storage/tokenStorage'), import('@/sync/domains/server/serverProfiles'),
        ]);
        const serverUrl = getServerProfileById(serverId)!.serverUrl;
        const credentialCallsites = new Map<string, number>();
        const readCredentials = TokenStorage.getCredentialsForServerUrl;
        const credentials = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockImplementation((...args) => {
            if (args[0] === serverUrl && args[1]?.storageReadFailure === 'surface') {
                const frames = (new Error().stack ?? '').split('\n').flatMap((line) => {
                    const source = line.match(/\/(?:apps\/ui\/)?sources\/([A-Za-z0-9_./-]+\.[cm]?[jt]sx?:\d+:\d+)/);
                    if (!source) return [];
                    const functionName = line.match(/^\s*at\s+([A-Za-z0-9_.$<>]+)\s+\(/)?.[1] ?? '<anonymous>';
                    return [`${functionName} sources/${source[1]}`];
                }).join(' ← ') || '<source frames unavailable>';
                credentialCallsites.set(frames, (credentialCallsites.get(frames) ?? 0) + 1);
            }
            return readCredentials(...args);
        });
        const targetCredentialReads = () => credentials.mock.calls.filter(([url, options]) => (
            url === serverUrl && options?.storageReadFailure === 'surface'
        )).length;
        describeProviderModels.mockResolvedValue(projection());
        const rendered = await renderHook((enabled: boolean) => useProviderModelProjection({
            enabled, machineId: 'machine-a', serverId, agentTargetKey: 'agent:happier.agent.codex/codex',
        }), { initialProps: false });
        try {
            await flushHookEffects({ cycles: 2, turns: 2 });
            expect(describeProviderModels).not.toHaveBeenCalled();
            expect(rendered.getCurrent()).toMatchObject({ data: null, loading: false, status: 'disabled' });
            expect.soft(targetCredentialReads(), JSON.stringify([...credentialCallsites].map(([frames, count]) => ({ frames, count })))).toBe(0);
            await rendered.rerender(true);
            await waitForHomeGovernance(() => expect(rendered.getCurrent()).toMatchObject({ status: 'success', data: projection() }));
            expect(targetCredentialReads()).toBeGreaterThan(0);
            const boundReads = targetCredentialReads();
            const completedRequests = projectionRequests.length;
            await rendered.rerender(false);
            expect(rendered.getCurrent()).toMatchObject({ data: null, loading: false, status: 'disabled' });
            expect(targetCredentialReads()).toBe(boundReads);
            expect(projectionRequests).toHaveLength(completedRequests);
        } finally { await rendered.unmount(); credentials.mockRestore(); }
    });

    it('exposes a first-load typed error without treating the projection as authoritative', async () => {
        describeProviderModels.mockResolvedValueOnce({
            status: 'error',
            error: {
                v: 1,
                code: 'provider_endpoint_unreachable',
                retryable: true,
                action: 'retry',
            },
        });
        const rendered = await renderHook(() => useProviderModelProjection({
            enabled: true,
            machineId: 'machine-a',
            serverId,
            agentTargetKey: 'agent:happier.agent.codex/codex',
        }));
        await flushHookEffects({ cycles: 2, turns: 2 });

        expect(rendered.getCurrent()).toMatchObject({
            data: null,
            loading: false,
            status: 'error',
            error: expect.objectContaining({ code: 'provider_endpoint_unreachable' }),
        });
    });

    it('requests the daemon-owned hidden-row management projection explicitly', async () => {
        describeProviderModels.mockResolvedValueOnce(projection());
        await renderHook(() => useProviderModelProjection({
            enabled: true, machineId: 'machine-a', serverId,
            agentTargetKey: 'agent:happier.agent.codex/codex', mode: 'management',
        }));
        await flushHookEffects({ cycles: 2, turns: 2 });
        expect(describeProviderModels).toHaveBeenCalledWith(expect.objectContaining({ mode: 'management' }));
    });

    it('preserves the last successful same-scope projection and exposes an untyped transport failure', async () => {
        describeProviderModels.mockResolvedValueOnce(projection(['pc_a']));
        const rendered = await renderHook(() => useProviderModelProjection({
            enabled: true, machineId: 'machine-a', serverId,
            agentTargetKey: 'agent:happier.agent.codex/codex', mode: 'management',
        }));
        await flushHookEffects({ cycles: 2, turns: 2 });
        expect(rendered.getCurrent().data?.groups).toMatchObject([{ connectionId: 'pc_a' }]);

        describeProviderModels.mockRejectedValueOnce(new Error('socket closed'));
        await act(async () => { await rendered.getCurrent().refresh(); });

        expect(rendered.getCurrent().data?.groups).toMatchObject([{ connectionId: 'pc_a' }]);
        expect(rendered.getCurrent().error).toMatchObject({
            v: 1,
            code: 'agent_error',
            retryable: false,
            action: 'review_connection',
        });
    });

    it('preserves the last successful same-scope projection when the daemon returns a typed error', async () => {
        describeProviderModels.mockResolvedValueOnce(projection(['pc_a']));
        const rendered = await renderHook(() => useProviderModelProjection({
            enabled: true, machineId: 'machine-a', serverId,
            agentTargetKey: 'agent:happier.agent.codex/codex', mode: 'management',
        }));
        await flushHookEffects({ cycles: 2, turns: 2 });

        describeProviderModels.mockResolvedValueOnce({
            status: 'error',
            error: {
                v: 1, code: 'provider_endpoint_rate_limited', retryable: true,
                action: 'retry', retryAfterMs: 500,
            },
        });
        await act(async () => { await rendered.getCurrent().refresh(); });

        expect(rendered.getCurrent().data?.groups).toMatchObject([{ connectionId: 'pc_a' }]);
        expect(rendered.getCurrent().error?.code).toBe('provider_endpoint_rate_limited');
    });

    it('keeps mixed cold-refresh groups authoritative while exposing their typed partial failure', async () => {
        describeProviderModels.mockResolvedValueOnce({
            ...projection(['pc_warm']),
            refreshFailures: [{
                connectionId: 'pc_cold',
                error: {
                    v: 1,
                    code: 'provider_endpoint_unavailable',
                    retryable: true,
                    action: 'retry',
                    connectionId: 'pc_cold',
                    machineId: 'machine-a',
                },
            }],
        });
        const rendered = await renderHook(() => useProviderModelProjection({
            enabled: true,
            machineId: 'machine-a',
            serverId,
            agentTargetKey: 'agent:happier.agent.codex/codex',
        }));
        await flushHookEffects({ cycles: 2, turns: 2 });

        expect(rendered.getCurrent()).toMatchObject({
            status: 'success',
            data: { groups: [{ connectionId: 'pc_warm' }] },
            error: null,
            refreshFailures: [{
                connectionId: 'pc_cold',
                error: { code: 'provider_endpoint_unavailable', connectionId: 'pc_cold' },
            }],
        });
    });

    it('keeps every per-connection refresh failure and forces only explicit retry reads', async () => {
        describeProviderModels.mockResolvedValue({
            ...projection(),
            refreshFailures: [
                {
                    connectionId: 'pc_secret',
                    error: createProviderErrorV1('provider_secret_missing', {
                        connectionId: 'pc_secret', machineId: 'machine-a',
                    }),
                },
                {
                    connectionId: 'pc_endpoint',
                    error: createProviderErrorV1('provider_endpoint_unavailable', {
                        connectionId: 'pc_endpoint', machineId: 'machine-a',
                    }),
                },
            ],
        });
        const rendered = await renderHook(() => useProviderModelProjection({
            enabled: true,
            machineId: 'machine-a',
            serverId,
            agentTargetKey: 'agent:happier.agent.codex/codex',
        }));
        await flushHookEffects({ cycles: 2, turns: 2 });

        expect(describeProviderModels).toHaveBeenNthCalledWith(1, expect.not.objectContaining({ forceRefresh: true }));
        expect(rendered.getCurrent().refreshFailures.map((failure) => failure.connectionId))
            .toEqual(['pc_secret', 'pc_endpoint']);

        await act(async () => { await rendered.getCurrent().refresh(); });
        expect(describeProviderModels).toHaveBeenNthCalledWith(2, expect.objectContaining({ forceRefresh: true }));
    });

    it('reuses the current projection when switching between retained models', async () => {
        const connectionId = ProviderConnectionIdSchema.parse('pc_a');
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const modelA = { agentTargetKey, providerConnectionId: connectionId, modelId: 'model-a' };
        const modelB = { agentTargetKey, providerConnectionId: connectionId, modelId: 'model-b' };
        const modelUnlisted = { agentTargetKey, providerConnectionId: connectionId, modelId: 'model-unlisted' };
        const makeRow = (ref: typeof modelA, name: string) => ({
            ref,
            descriptor: { id: ref.modelId, name },
            sources: { manual: false, static: false, probe: true },
            confidence: 'probe' as const,
            compatibility: {
                result: {
                    status: 'experimental' as const,
                    reasons: ['compatibility_evidence_missing'],
                    selectedProtocol: 'openai-responses' as const,
                    confirmationScope: { kind: 'model' as const, modelId: ref.modelId },
                },
                compatibilityFingerprint: 'compatibility:v1:worker',
                confirmed: true,
            },
            endpointHealth: 'available' as const,
            catalog: { stale: true },
            loadState: 'loaded' as const,
            visibility: 'visible' as const,
        });
        const group = createProviderModelProjectionGroupFixture({
            connectionId,
            rows: [makeRow(modelA, 'Model A'), makeRow(modelB, 'Model B')],
        });
        const response = createProviderModelProjectionFixture({ agentTargetKey, groups: [group] });
        describeProviderModels.mockResolvedValue(response);

        const rendered = await renderHook(
            (currentSelection: typeof modelA | undefined) => useProviderModelProjection({
                enabled: true,
                machineId: 'machine-a',
                serverId,
                agentTargetKey,
                currentSelection,
            }),
            { initialProps: modelA as typeof modelA | undefined },
        );
        await flushHookEffects({ cycles: 2, turns: 2 });
        expect(describeProviderModels).toHaveBeenCalledTimes(1);
        expect(rendered.getCurrent().status).toBe('success');
        const firstRefreshFailures = rendered.getCurrent().refreshFailures;

        await rendered.rerender(modelB);
        await flushHookEffects({ cycles: 2, turns: 2 });
        expect(describeProviderModels).toHaveBeenCalledTimes(1);
        expect(rendered.getCurrent().status).toBe('success');
        expect(rendered.getCurrent().data).not.toBeNull();
        expect(Object.is(firstRefreshFailures, rendered.getCurrent().refreshFailures)).toBe(true);

        await rendered.rerender(undefined);
        await flushHookEffects({ cycles: 2, turns: 2 });
        expect(describeProviderModels).toHaveBeenCalledTimes(1);
        expect(rendered.getCurrent().status).toBe('success');

        await rendered.rerender(modelUnlisted);
        await flushHookEffects({ cycles: 2, turns: 2 });
        expect(describeProviderModels).toHaveBeenCalledTimes(2);
        expect(describeProviderModels).toHaveBeenNthCalledWith(2, expect.objectContaining({ currentSelection: modelUnlisted }));
    });

    it('keeps showing the rows a model was picked from while the account it brings is read, and never calls them the answer', async () => {
        const agentTargetKey = 'agent:happier.agent.kilo/kilo';
        const service = { pluginId: 'happier.agent.opencode', localId: 'openrouter' };
        const purpose = { consumer: { pluginId: 'happier.agent.opencode', localId: 'openrouter' }, purpose: 'openrouter' };
        const model = (modelId: string) => ({ source: 'connected_account' as const, purpose, endpointTemplateId: 'openai', agentTargetKey, modelId });
        const row = {
            ref: model('glm'), descriptor: { id: 'glm', name: 'GLM' }, sources: { manual: false, static: false, probe: true },
            confidence: 'probe' as const, endpointHealth: 'available' as const, catalog: { stale: false, observedAt: 10 },
            loadState: 'loaded' as const, visibility: 'visible' as const,
            compatibility: { result: { status: 'experimental' as const, reasons: ['compatibility_evidence_missing'],
                selectedProtocol: 'openai-responses' as const, confirmationScope: { kind: 'model' as const, modelId: 'glm' } },
                compatibilityFingerprint: 'compatibility:v1:worker', confirmed: true },
        };
        const answer = { ...createProviderModelProjectionFixture({ agentTargetKey,
            groups: [createProviderModelProjectionGroupFixture({ connectionId: 'connected-source:openrouter', rows: [row] })] }),
        combinedProjection: { savedConnections: { status: 'success', groupCount: 0 }, managedSources: { status: 'success' } } };
        const later = createDeferred<unknown>();
        describeProviderModels.mockImplementation(request => Object.keys(request.connectedServices.bindingsByServiceId).length === 0
            ? Promise.resolve(answer) : later.promise);
        const bound = { v: 2 as const, bindingsByServiceId: { [`${service.pluginId}/${service.localId}`]: {
            source: 'connected' as const, selection: 'profile' as const, profileId: 'mine' } } };
        type Choice = Readonly<{ model: ReturnType<typeof model> | undefined; bound: boolean }>;
        const rendered = await renderHook((choice: Choice) => useProviderModelProjection({
            enabled: true, machineId: 'machine-a', serverId, agentTargetKey, includeSavedConnections: true,
            connectedServices: choice.bound ? bound : { v: 2, bindingsByServiceId: {} }, currentSelection: choice.model,
        }), { initialProps: { model: undefined, bound: false } as Choice });
        await waitForHomeGovernance(() => expect(rendered.getCurrent().status).toBe('success'));

        await rendered.rerender({ model: model('glm'), bound: true });
        await flushHookEffects({ cycles: 2, turns: 2 });
        expect(rendered.getCurrent()).toMatchObject({ status: 'pending', data: null });
        expect(rendered.getCurrent().shownData?.groups[0]?.rows[0]?.descriptor.name).toBe('GLM');

        // A model those rows do not have leaves them on screen, and is still not answered by them.
        await rendered.rerender({ model: model('other'), bound: true });
        expect(rendered.getCurrent()).toMatchObject({ status: 'pending', data: null });
        expect(rendered.getCurrent().shownData?.groups[0]?.rows.map(row => row.descriptor.name)).toEqual(['GLM']);

        await rendered.rerender({ model: model('glm'), bound: true });
        await act(async () => { later.resolve({ ...answer, groups: [] }); });
        await waitForHomeGovernance(() => expect(rendered.getCurrent().status).toBe('success'));
        expect(rendered.getCurrent().shownData).toBe(rendered.getCurrent().data);
    });
});
