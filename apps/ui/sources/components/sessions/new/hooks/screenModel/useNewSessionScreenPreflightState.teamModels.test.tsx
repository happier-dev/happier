import * as React from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { QualifiedConnectedAccountGroupV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { TeamCredentialResourceCatalogEntryV1Schema } from '@happier-dev/protocol/teams';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceDiscoverInputV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';

import { flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { teamCredentialDisplayNameFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { installNewSessionPreflightHarness, type PreflightCapabilityResponder } from '@/dev/testkit/harness/newSessionPreflightHarness';

const capabilityRpc = vi.fn<PreflightCapabilityResponder>();
const preflight = await installNewSessionPreflightHarness((...args) => capabilityRpc(...args));
const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { useNewSessionScreenPreflightState } = await import('./useNewSessionScreenPreflightState');
const { NewSessionEngineOptionDetail } = await import('../../components/NewSessionEngineOptionDetail');
const { sessionModelSelectionKey } = await import('@/components/sessions/modelPicker/sessionModelSelectionKey');
const { buildSessionModelPickerSections } = await import('@/components/sessions/modelPicker/buildSessionModelPickerSections');
const { resetDynamicModelProbeCacheForTests } = await import('@/sync/domains/models/dynamicModelProbeCache');
const { storage } = await import('@/sync/domains/state/storageStore');

beforeEach(async () => {
    await preflight.reset();
    resetDynamicModelProbeCacheForTests();
    capabilityRpc.mockReset();
    capabilityRpc.mockImplementation(async (_machineId, request) => {
        const bindings = ConnectedServiceBindingsV2Schema.safeParse(request.params?.connectedServices);
        return request.method === 'probeModels'
        ? bindings.success && bindings.data.bindingsByServiceId['happier.agent.codex/openai-codex']?.source === 'team_resource'
            ? { ok: false, error: { code: 'connected-service-preflight-failed', message: 'Team probes need Session authority' } }
            : { ok: true, result: { source: 'dynamic', availableModels: [{ id: 'native-model', name: 'Native model' }], supportsFreeform: false } }
        : { ok: true, result: {} };
    });
});
afterEach(standardCleanup);
afterAll(() => preflight.dispose());

describe('new Session model source authority', () => {
    it('reuses the model list across model choices while refreshing model-dependent controls', async () => {
        const backendTarget = { kind: 'backend', backendId: 'codex' } as const;
        const requests = () => capabilityRpc.mock.calls.map(([, request]) => request);
        const hook = await renderHook(({ modelId }: { modelId: string }) => useNewSessionScreenPreflightState({
            backendTarget, runtimeCarrierAgentId: 'codex',
            selectedMachineId: 'machine-1', capabilityServerId: preflight.serverId, cwd: '/model-choice',
            selectedProfileId: 'work', modelId,
        }), { initialProps: { modelId: 'default' } });
        try {
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(hook.getCurrent().modelOptions.map(option => option.value)).toContain('native-model');
                expect(requests().filter(request => request.method === 'probeModels')).toHaveLength(1);
            });
            for (const modelId of ['native-model', 'other-model']) {
                await hook.rerender({ modelId });
                await waitForHomeGovernance(async () => {
                    await flushHookEffects();
                    expect(requests()).toEqual(expect.arrayContaining([
                        expect.objectContaining({ method: 'probeModes', params: expect.objectContaining({ modelId }) }),
                        expect.objectContaining({ method: 'probeConfigOptions', params: expect.objectContaining({ modelId }) }),
                    ]));
                });
            }
            const modelListRequests = requests().filter(request => request.method === 'probeModels');
            expect(modelListRequests.map(request => request.params?.modelId)).toEqual([undefined]);
            expect(modelListRequests[0]?.params).toMatchObject({ profileId: 'work' });
            expect(hook.getCurrent().modelOptions.map(option => option.value)).toContain('native-model');
        } finally { await hook.unmount(); }
    });

    it('reads models, modes and options with the picked account from the person\'s own computer', async () => {
        const shared = createMachineFixture({ id: 'foreign-machine', activeAt: Date.now(), isShared: true,
            access: { custodian: { accountId: 'foreign-custodian', displayName: 'Machine owner' }, role: 'use', resourceMode: 'e2ee', accessState: 'ready' } });
        act(() => {
            storage.setState({ machines: {}, profileScope: { serverId: preflight.serverId, accountId: 'preflight-account' } });
            storage.getState().applyMachines([shared, createMachineFixture({ id: 'own-machine', activeAt: Date.now() })], true);
        });
        const connectedServicesBindingsPayload = ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: {
            'happier.agent.droid/factory-cloud': { source: 'connected', selection: 'profile', profileId: 'journey' },
        } });
        const hook = await renderHook(() => useNewSessionScreenPreflightState({
            backendTarget: { kind: 'backend', backendId: 'droid' }, runtimeCarrierAgentId: 'droid',
            selectedMachineId: shared.id, capabilityServerId: preflight.serverId, cwd: '/home/owner/repo',
            connectedServicesBindingsPayload,
        }));
        try {
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(new Set(capabilityRpc.mock.calls.map(([, request]) => request.method)))
                    .toEqual(new Set(['probeModels', 'probeModes', 'probeConfigOptions']));
            });
            for (const [machineId, request] of capabilityRpc.mock.calls) {
                expect({ method: request.method, machineId, connectedServices: request.params?.connectedServices })
                    .toEqual({ method: request.method, machineId: 'own-machine', connectedServices: connectedServicesBindingsPayload });
                expect(request.params).not.toHaveProperty('cwd');
            }
        } finally { await hook.unmount(); }
    });

    it('never shows native model choices while a selected Cloud catalog is unavailable', async () => {
        const cloud = { v: 1, agentId: 'happier.agent.codex/codex', agent: { source: 'cloud' } } as const;
        const hook = await renderHook(({ hosted }: { hosted: boolean }) => useNewSessionScreenPreflightState({
            backendTarget: { kind: 'backend', backendId: 'codex' }, runtimeCarrierAgentId: 'codex',
            selectedMachineId: 'machine-1', capabilityServerId: preflight.serverId, cwd: '/repo',
            runtimeDescriptorV1: hosted ? cloud : null,
        }), { initialProps: { hosted: false } });
        try {
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(hook.getCurrent().modelOptions.map(option => option.value)).toContain('native-model');
            });
            await hook.rerender({ hosted: true });
            expect(hook.getCurrent().modelOptions.map(option => option.value)).not.toContain('native-model');
        } finally { await hook.unmount(); }
    });

    it('offers both models from the active shared account in a Pool and names the picked model for Start', async () => {
        const machineId = 'foreign-pool-machine';
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const teamId = 'team-1';
        const resourceId = 'pooled-team-account';
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        const groupId = 'requester-pool';
        const group = QualifiedConnectedAccountGroupV4Schema.parse({ v: 1, ref: { service, groupId }, incarnation: 'pool-incarnation', displayName: 'Pool',
            policy: { v: 2 }, activeConnectedAccountId: null, activeTeamCredentialMemberKey: 'borrowed-member',
            generation: 1, runtimeStateRevision: 1, state: { v: 1 }, createdAt: 1, updatedAt: 1,
            members: [{ v: 1, enabled: true, memberKey: 'borrowed-member', teamCredential: { teamId, resourceId },
                state: { v: 1 }, createdAt: 1, updatedAt: 1 }],
        });
        const shared = createMachineFixture({ id: machineId, activeAt: Date.now(), isShared: true,
            access: { custodian: { accountId: 'foreign-custodian', displayName: 'Machine owner' }, role: 'use', resourceMode: 'e2ee', accessState: 'ready' } });
        act(() => {
            storage.setState({ machines: {}, profileScope: { serverId: preflight.serverId, accountId: 'preflight-account' } });
            storage.setState(state => ({ profile: { ...state.profile, id: 'preflight-account', connectedAccountGroupsV4: [group] } }));
            storage.getState().applyMachines([shared], true);
        });
        capabilityRpc.mockImplementation(async (_machineId, request) => request.method === 'probeModels'
            ? { ok: false, error: { code: 'connected_service_auth_group_authority_resolution_failed', message: 'A native probe cannot use this Pool member' } }
            : { ok: true, result: {} });
        const modelNames = ['Studio fast', 'Studio deep'];
        const modelIds = ['studio-fast', 'studio-deep'];
        preflight.network.setHttpResponder(async (input, init, ...rest) => {
            const url = new URL(String(input));
            if (url.pathname === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1) {
                const demand = TeamCredentialResourceDiscoverInputV1Schema.parse(JSON.parse(String(init?.body)));
                expect(demand).toMatchObject({ teamIds: [teamId], resourceIds: [resourceId], executionMachineId: machineId });
                const application = demand.applications?.find(candidate => 'implementationIdentity' in candidate);
                if (!application) throw new Error('Expected the Agent’s Team model application');
                const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
                    id: resourceId, teamId, displayName: null, resourceRevision: 3,
                    sourceOwnerDisplayName: null, sourcePresentation: { kind: 'connected_service', service }, poolMemberEligible: true,
                    readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
                    directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
                    providerModels: modelIds.map((modelId, index) => ({
                        selection: { kind: 'team_credential_provider_model', resourceId, teamId, expectedResourceRevision: 3,
                            deliveryMode: 'brokered', agentTargetKey, modelId },
                        descriptor: { id: modelId, name: modelNames[index] }, application,
                        sourceRevision: 'source-1', availability: 'available',
                    })),
                });
                return Response.json({ resources: [resource], nextCursor: null, failures: [] });
            }
            return preflight.respondHttp(input, init, ...rest);
        });
        const connectedServices = ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: {
            'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId },
        } });
        const onSelectionChange = vi.fn();
        const screen = await renderScreen(<NewSessionEngineOptionDetail
            backendTarget={{ kind: 'backend', backendId: 'codex' }} runtimeCarrierAgentId="codex"
            selectedMachineId={machineId} capabilityServerId={preflight.serverId} cwd="/repo"
            connectedServices={connectedServices} capabilityProbeContext={{ capabilityParams: { connectedServices } }}
            selectedModelId="default" onSelectionChange={onSelectionChange}
        />);
        const nativeRef = (modelId: string) => ({ agentTargetKey, providerConnectionId: null, modelId });
        const modelOption = (modelId: string) => screen.findByTestId(`model-picker-overlay-option:${sessionModelSelectionKey(nativeRef(modelId))}`);
        try {
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                for (const modelId of modelIds) expect(modelOption(modelId)).not.toBeNull();
            });
            await screen.pressByTestIdAsync(`model-picker-overlay-option:${sessionModelSelectionKey(nativeRef(modelIds[1]!))}`);
            expect(onSelectionChange).toHaveBeenLastCalledWith(expect.objectContaining({ modelId: modelIds[1],
                modelSelection: expect.objectContaining({ ref: nativeRef(modelIds[1]!) }),
            }));
            expect(capabilityRpc.mock.calls.some(([, request]) => request.method === 'probeModels')).toBe(false);
        } finally { await screen.unmount(); }
    });

    it.each(['brokered', 'direct', 'provider-model'] as const)(
        'uses the Team catalog for %s and resumes native/Account probing when the source changes', async (source) => {
            const agentTargetKey = 'agent:happier.agent.codex/codex';
            const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
                id: 'resource-1', teamId: 'team-1', displayName: teamCredentialDisplayNameFixture('Team models'), resourceRevision: 3,
                readiness: { kind: 'available' }, recoveryAction: null,
                mayBroker: true, mayReceiveDirect: true, directMaterialState: 'never_delivered',
                sessionUsePolicy: 'personal_allowed',
                providerModels: [{
                    selection: { kind: 'team_credential_provider_model', resourceId: 'resource-1', teamId: 'team-1',
                        expectedResourceRevision: 3, deliveryMode: source === 'direct' ? 'direct' : 'brokered',
                        agentTargetKey, modelId: 'team-model' },
                    descriptor: { id: 'team-model', name: 'Team model' },
                    application: { agentTargetKey,
                        implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
                        endpointTemplateId: 'cliproxyapi-openai-responses', protocol: 'openai-responses' },
                    sourceRevision: 'source-1', availability: 'available',
                }],
                sourcePresentation: { kind: 'provider', provider: {
                    identity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' }, definitionRevision: 1,
                } },
            });
            const teamSelection = resource.providerModels[0]!.selection;
            const teamBindings = ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: {
                'happier.agent.codex/openai-codex': { source: 'team_resource', resourceId: resource.id,
                    deliveryMode: source === 'direct' ? 'direct' : 'brokered',
                    ...(source === 'direct' ? { disclosedMember: {
                        service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'member-1',
                    } } : {}),
                },
            } });
            const accountBindings = ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: {
                'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'work' },
            } });
            const hook = await renderHook(({ selectedSource, emptyCatalog }: {
                selectedSource: 'team' | 'native' | 'account'; emptyCatalog?: boolean;
            }) => {
                const state = useNewSessionScreenPreflightState({
                    backendTarget: { kind: 'backend', backendId: 'codex' }, runtimeCarrierAgentId: 'codex',
                    selectedMachineId: 'machine-1', capabilityServerId: preflight.serverId, cwd: '/repo',
                    connectedServicesBindingsPayload: selectedSource === 'team' && source !== 'provider-model'
                        ? teamBindings : selectedSource === 'account' ? accountBindings : null,
                    selectedTeamCredentialModel: selectedSource === 'team' && source === 'provider-model' ? teamSelection : null,
                });
                const sections = buildSessionModelPickerSections({ declarationContext: { kind: 'account' }, agentTargetKey,
                    nativeModels: state.modelOptions, providerGroups: [], hiddenNativeModelKeys: new Set(),
                    providerProjectionAuthoritative: true, teamCredentialResources: emptyCatalog ? [] : [resource],
                    teamCredentialResourceStatusByKey: new Map([['team-1:resource-1', { kind: 'current' as const }]]),
                });
                return { state, options: sections.flatMap(section => section.options) };
            }, { initialProps: { selectedSource: 'team' } });
            const nativeCalls = () => capabilityRpc.mock.calls.filter(([, request]) => request.method === 'probeModels');
            try {
                await flushHookEffects();
                expect(nativeCalls()).toHaveLength(0);
                expect(capabilityRpc.mock.calls.filter(([, request]) => request.method === 'probeConfigOptions')).toHaveLength(0);
                expect(hook.getCurrent().options.map(option => option.value?.modelId)).toEqual(['team-model']);
                expect(hook.getCurrent().options[0]?.disabled).toBe(false);
                expect(hook.getCurrent().state.modelOptionsProbeState).toMatchObject({ phase: 'idle', failed: false });

                await hook.rerender({ selectedSource: 'native' });
                await waitForHomeGovernance(async () => {
                    await flushHookEffects();
                    expect(nativeCalls()).toHaveLength(1);
                    expect(hook.getCurrent().state.modelOptions.some(option => option.value === 'native-model')).toBe(true);
                });
                await hook.rerender({ selectedSource: 'team' });
                await flushHookEffects();
                expect(nativeCalls()).toHaveLength(1);
                expect(hook.getCurrent().options.map(option => option.value?.modelId)).toEqual(['team-model']);
                expect(hook.getCurrent().state.modelOptionsProbeState).toMatchObject({ phase: 'idle', failed: false });
                await hook.rerender({ selectedSource: 'account' });
                await waitForHomeGovernance(async () => {
                    await flushHookEffects();
                    expect(nativeCalls()).toHaveLength(2);
                    expect(nativeCalls()[1]?.[1].params?.connectedServices).toEqual(accountBindings);
                    expect(hook.getCurrent().state.modelOptions.some(option => option.value === 'native-model')).toBe(true);
                });
                // A failed native observation remains owned by the native source.
                // Switching to Team must neither inherit it nor retry it.
                capabilityRpc.mockResolvedValue({ ok: false, error: { code: 'native-unavailable', message: 'Unavailable' } });
                await hook.rerender({ selectedSource: 'native' });
                await waitForHomeGovernance(async () => {
                    await flushHookEffects();
                    expect(nativeCalls()).toHaveLength(3);
                    expect(hook.getCurrent().state.modelOptionsProbeState.failed).toBe(true);
                });
                capabilityRpc.mockResolvedValue({ ok: true, result: {
                    configOptions: [], refreshError: true, refreshErrorMessage: 'Native configuration rejected',
                } });
                await act(async () => { hook.getCurrent().state.acpConfigOptionsProbeState.onRefresh(); });
                await waitForHomeGovernance(async () => {
                    await flushHookEffects();
                    expect(hook.getCurrent().state.acpConfigOptionsProbeState).toMatchObject({
                        failed: true, refreshErrorMessage: 'Native configuration rejected',
                    });
                });
                await hook.rerender({ selectedSource: 'team' });
                expect(hook.getCurrent().options.map(option => option.value?.modelId)).toEqual(['team-model']);
                expect(hook.getCurrent().state.modelOptionsProbeState).toMatchObject({ phase: 'idle', failed: false });
                expect(hook.getCurrent().state.acpConfigOptionsProbeState).toMatchObject({ phase: 'idle', failed: false });
                await hook.rerender({ selectedSource: 'team', emptyCatalog: true });
                expect(hook.getCurrent().options).toEqual([]);
                expect(hook.getCurrent().state.modelOptionsProbeState).toMatchObject({ phase: 'idle', failed: false });
                expect(nativeCalls()).toHaveLength(3);
            } finally { await hook.unmount(); }
        },
    );
});
