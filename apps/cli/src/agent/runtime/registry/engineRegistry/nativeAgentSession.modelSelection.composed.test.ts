import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import type { AgentSessionConfigurationSnapshot, AgentSessionModel, AgentSessionOpenRequest, AgentSessionRuntime, AgentSessionProviderBinding } from '@happier-dev/plugin-sdk/agents/runtime';
import { createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1, projectSessionOwnerCompatibilityViewV1, type SessionTeamCredentialBindingIntentV1 } from '@happier-dev/protocol';
import { MetadataSchema } from '@happier-dev/session-core/state';
import { AgentProviderRequirementsV1Schema } from '@happier-dev/protocol/providers/compatibility/v1';
import { createSessionActiveModelSelection, SessionModelSelectionV2Schema } from '@happier-dev/protocol/providers/selection/v2';
import { AgentSessionConfigurationSnapshotV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { applyAcpSessionModeIntentSessionMetadata, applyModelIntentSessionMetadata, createModelIntentV2MetadataCasCandidate } from '@happier-dev/agents/session/state/metadataWriters';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import { serializeProviderBindingLaunchHandoffForEnv, HAPPIER_PROVIDER_BINDING_LAUNCH_MATERIALIZATION_V1_ENV_KEY } from '@/plugins/runtime/providerBindings/handoff';
import { applyNativeAgentConfigurationUpdate } from './nativeAgentSession';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { applyAcpConfigOptionIntentSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { createSessionConfigOptionOverrideSynchronizer } from '@/agent/runtime/sessionConfigOptionOverrideSync';
import { createSessionRuntimeModelsPublisher } from '@/agent/runtime/controls/sessionRuntimeModelsPublisher';
import {
    createNativeAgentRuntimeSessionPlanFixture, createNativeSessionClientTestPort,
    createExternalContributionFixtures, createLease, createSessionHostServiceOwners,
} from './nativeAgentSession.composed.testkit';

import { readAcpConfigOptionIntentFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { setSessionModel } from '@/session/services/setSessionModel';

const { fetchSessionById, patchSessionMetadataEnvelopeTuple, fetchAccountEncryptionCurrentness } = vi.hoisted(() => ({
    fetchSessionById: vi.fn(), patchSessionMetadataEnvelopeTuple: vi.fn(), fetchAccountEncryptionCurrentness: vi.fn(),
}));
vi.mock('@/session/transport/http/sessionsHttp', async importOriginal => ({
    ...await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>(),
    fetchSessionById, fetchSessionByIdCompat: fetchSessionById, patchSessionMetadataEnvelopeTuple,
}));
vi.mock('@/api/client/accountEncryptionCurrentness', async importOriginal => ({
    ...await importOriginal<typeof import('@/api/client/accountEncryptionCurrentness')>(), fetchAccountEncryptionCurrentness,
}));

const agentId = 'acme-model-choice';
const selection = { agentTargetKey: `backend:${agentId}`, providerConnectionId: null, modelId: 'custom/unlisted' } as const;

async function readOpenedConfiguration(metadata: Readonly<Record<string, unknown>>, launchSelection = false, providerBinding?: AgentSessionProviderBinding, delivery: 'factory' | 'late' | 'team' | 'attached-team' = 'factory', replaceTeamModel: boolean | 'revision' | 'clear' = false, modelObservation?: Readonly<{
    reported: AgentSessionModel;
    published: AgentSessionModel;
}>, laterEffort?: string, carriedEffort?: string) {
    const contributions = createExternalContributionFixtures(agentId);
    const teamBinding: SessionTeamCredentialBindingIntentV1 = {
        v: 1, slot: { kind: 'provider_model' }, resourceId: 'shared-resource',
        expectedResourceRevision: 3, deliveryMode: laterEffort ? 'direct' : 'brokered', teamId: 'shared-team',
    };
    // A Connected Account binding starts from the person's choice of that account; the launch handoff carries the same choice.
    const connectedAccountSelection = providerBinding?.source?.kind === 'connected_account' ? {
        source: 'connected_account' as const, purpose: providerBinding.source.purpose, endpointTemplateId: 'inference',
        agentTargetKey: selection.agentTargetKey, modelId: carriedEffort ? providerBinding.model.id : selection.modelId,
    } : undefined;
    const launchHandoff = connectedAccountSelection && providerBinding ? { v: 1 as const, selection: connectedAccountSelection,
        providerBinding, materialization: providerBinding.materialization } : undefined;
    const effortId = PROVIDER_REASONING_EFFORT_OPTION_ID;
    const sessionId = carriedEffort ? 'cmwdryqwk00inmcwxg5822z0k' : 'model-choice';
    const opens: AgentSessionOpenRequest[] = [];
    let acceptedBinding: SessionTeamCredentialBindingIntentV1 | null | undefined;
    let observedModelId = providerBinding?.model.id ?? selection.modelId;
    let admittedModelId = providerBinding?.model.id;
    let appliedEffort: unknown;
    const modelListeners = new Set<() => void>();
    // The executable Agent is the external boundary; host configuration and Protocol parsing remain real.
    const nativeSession: AgentSessionRuntime = {
        send: async () => ({ status: 'admitted' }), watch: () => ({ dispose() {} }), dispose: async () => undefined,
        updateConfiguration: async request => {
            // An ACP Agent takes its Provider only when it opens.
            if (request.providerBinding && isDeepStrictEqual(request.providerBinding, opens.at(-1)?.providerBinding)) {
                return { status: 'rejected', diagnostic: { code: 'fixture_provider_binding_update_unsupported', severity: 'error' } };
            }
            const nextModelId = request.providerBinding?.model.id ?? admittedModelId;
            if (nextModelId && request.model.value !== nextModelId) throw new Error('Bound model configuration is not selectable');
            admittedModelId = nextModelId;
            appliedEffort = request.options[PROVIDER_REASONING_EFFORT_OPTION_ID]?.value;
            return { status: 'applied', changed: ['model'] };
        },
    };
    const sessionClient = createNativeSessionClientTestPort(sessionId, {
        getAcceptedTeamCredentialBinding: () => acceptedBinding,
    });
    if (carriedEffort) await sessionClient.updateMetadata(existing => ({ ...existing, ...metadata }));
    const changeModel = async () => {
        const owner = createSessionOwnerMetadataV1({ metadata: sessionClient.getMetadataSnapshot() });
        if (!owner.ok) throw new Error('Invalid Session metadata');
        fetchSessionById.mockResolvedValue({
            id: sessionId, active: delivery === 'team', activeAt: 1,
            metadataLayoutVersion: 1, encryptionMode: 'plain', metadata: JSON.stringify({ v: 1 }), metadataVersion: 1,
            ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata), ownerMetadataVersion: 1,
            agentState: null, agentStateVersion: 0,
        });
        fetchAccountEncryptionCurrentness.mockResolvedValue({ mode: 'plain', version: 1,
            signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
        patchSessionMetadataEnvelopeTuple.mockImplementation(async ({ patch }) => {
            await sessionClient.updateMetadata(current => ({ ...current, ...projectSessionOwnerCompatibilityViewV1({
                sharedMetadata: { v: 1 }, ownerMetadata: patch.ownerMetadata.v,
            }) }));
            acceptedBinding = patch.teamCredentialBindings?.[0];
            return { success: true, sharedMetadata: { version: 2 }, ownerMetadata: { version: 2 }, agentState: { version: 1 } };
        });
        const result = await setSessionModel({ credentials: { token: 'fixture', encryption: null },
            idOrPrefix: sessionId, modelId: 'standin-2', applyTiming: 'next_prompt',
            ...(connectedAccountSelection ? { modelSelection: connectedAccountSelection } : {}) });
        expect(result).toMatchObject({ status: 'intent_updated' });
        observedModelId = 'standin-2';
        if ('status' in result && result.status === 'intent_updated') return result.selection;
    };
    const savedSelection = carriedEffort && (delivery === 'attached-team' || delivery === 'late') ? await changeModel() : undefined;
    const personalLaunchSelection = delivery === 'late' && savedSelection
        ? SessionModelSelectionV2Schema.parse(savedSelection)
        : undefined;
    const plan = await createNativeAgentRuntimeSessionPlanFixture({
        runtime: { sessions: { open: async (request, context) => {
            if (request.providerBinding && request.configuration?.model.value !== request.providerBinding.model.id) {
                throw new Error('Bound model configuration is not selectable');
            }
            if (request.providerBinding) {
                const read = () => request.providerBinding?.source?.kind === 'team_resource'
                    ? { models: modelObservation ? [modelObservation.reported] : null, currentModelId: observedModelId,
                        ...(modelObservation ? { currentModel: modelObservation.reported } : {}) }
                    : { models: [], catalogConfidence: 'account_unverified' as const, currentModelId: observedModelId };
                context.session.services.models.bind({
                    read,
                    subscribe(listener) { const publish = () => listener(read());
                        modelListeners.add(publish); publish(); return { dispose: () => { modelListeners.delete(publish); } }; },
                });
            }
            opens.push(request); return nativeSession;
        } } },
        lease: createLease(agentId), backend: contributions.backend,
        agent: { ...contributions.agent, richDefinition: { ...contributions.agent.richDefinition,
            definition: { ...contributions.agent.richDefinition.definition,
                capabilities: { sessions: { ...contributions.agent.richDefinition.definition.capabilities.sessions, configuration: true } },
                providerRequirements: AgentProviderRequirementsV1Schema.parse({
                    acceptsProtocols: ['openai-responses'], required: {},
                    credentialSupport: { supportsNoAuth: true, apiKeyTransports: [] },
                    authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: [] },
                    materialization: 'spawnEnv', applyPolicy: 'next_prompt', supportsFreeformModelIds: true,
                }),
            },
        } },
        createSessionHostServiceOwners: () => createSessionHostServiceOwners(),
        // Runner credential materialization crosses a process boundary; the native host path stays real.
        ...(providerBinding && (delivery === 'team' || delivery === 'attached-team') ? {
            prepareTeamCredentialProviderBinding: async request => ({
                providerBinding: carriedEffort && request.modelId !== providerBinding.model.id
                    ? { ...providerBinding, model: { ...providerBinding.model, id: request.modelId, modelOptions: [{
                        id: effortId, name: 'Thinking', type: 'select', currentValue: 'medium',
                        options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }],
                    }] }, source: { kind: 'team_resource', resourceId: request.resourceId,
                        resourceRevision: request.expectedResourceRevision, reasoningEffortDefault: 'medium' } }
                    : replaceTeamModel
                    ? { ...providerBinding, model: { ...providerBinding.model, id: request.modelId },
                        source: { kind: 'team_resource', resourceId: request.resourceId, resourceRevision: request.expectedResourceRevision } }
                    : providerBinding,
                environmentOverlay: [], additionalRedactionValues: [], cleanup: () => undefined,
            }),
        } : {}),
        sessionInput: buildPluginSessionBindingInput({
            credentials: { token: 'test-token', encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3]) } },
            directory: '/tmp/model-choice', backendTarget: { kind: 'backend', backendId: agentId },
            ...(personalLaunchSelection ? { modelSelection: personalLaunchSelection } : launchSelection ? { modelSelection: connectedAccountSelection
                ? { v: 2, updatedAt: 7, ref: connectedAccountSelection } : { v: 1, updatedAt: 7, ref: selection } } : {}),
            ...(delivery === 'team' ? { teamCredentialBindings: [teamBinding] } : {}),
            ...(delivery === 'attached-team' ? {
                existingSessionId: sessionId, sessionAttachSecret: { encryptionMode: 'plain', snapshot: {
                    metadata: {}, metadataVersion: 1, agentState: null, agentStateVersion: 0,
                    acceptedTeamCredentialBinding: teamBinding,
                } },
            } : {}),
            ...(delivery === 'late' && carriedEffort ? { existingSessionId: sessionId, sessionAttachSecret: {
                encryptionMode: 'plain', snapshot: { metadata: {}, metadataVersion: 1, agentState: null, agentStateVersion: 0 },
            } } : {}),
            ...(delivery === 'late' && launchHandoff ? {
                resolveLateEnvironment: async () => ({
                    environmentVariables: { [HAPPIER_PROVIDER_BINDING_LAUNCH_MATERIALIZATION_V1_ENV_KEY]:
                        serializeProviderBindingLaunchHandoffForEnv(launchHandoff) },
                    unsetEnvironmentVariables: [], sensitiveEnvironmentVariableNames: [],
                }),
            } : {}),
        }),
    });
    if (!plan.config.createSessionRuntime) throw new Error('Expected native Session factory');
    const created = await plan.config.createSessionRuntime({
        directory: '/tmp/model-choice', metadata: carriedEffort ? sessionClient.getMetadataSnapshot() : metadata, machineId: 'machine-1',
        session: sessionClient, transcriptSession: {}, messageBuffer: {},
        mcpServers: {}, permissionHandler: {}, getPermissionMode: () => 'default', setThinking: () => undefined,
        memoryRecallGuidanceEnabled: false,
        ...(delivery === 'factory' && launchHandoff ? { providerBindingLaunchHandoff: launchHandoff } : {}),
    } as never);
    try {
        expect(opens).toHaveLength(1);
        if (laterEffort && providerBinding?.source.kind === 'team_resource') {
            const effortId = PROVIDER_REASONING_EFFORT_OPTION_ID;
            expect(opens[0]!.configuration?.options[effortId]?.value).toBe(providerBinding.source.reasoningEffortAtAdmission);
            await sessionClient.updateMetadata(metadata => applyAcpConfigOptionIntentSessionMetadata(metadata, {
                v: 1, configId: effortId, value: laterEffort, updatedAt: 9,
            }));
            const updated = await created.operations.updateSessionRuntimeConfig?.({ configOption: { id: effortId, value: laterEffort } });
            expect(updated?.status).toBe('applied');
            expect(appliedEffort).toBe(laterEffort);
            const chosen = readAcpConfigOptionIntentFromMetadata(sessionClient.getMetadataSnapshot(), effortId);
            expect(chosen?.value).toBe(laterEffort);
            await created.operations.resetOrDisposeRuntime('runtime_recovery', { kind: 'create' });
            expect(opens).toHaveLength(2);
            expect(opens[1]?.configuration?.options[effortId]?.value).toBe(laterEffort);
            expect(readAcpConfigOptionIntentFromMetadata(sessionClient.getMetadataSnapshot(), effortId)).toEqual(chosen);
            return AgentSessionConfigurationSnapshotV1Schema.parse(opens[1]!.configuration);
        }
        if (carriedEffort) {
            if (delivery === 'team') {
                await changeModel();
                await created.operations.resetOrDisposeRuntime('runtime_recovery', { kind: 'create' });
            }
            const expected = carriedEffort === 'high' ? 'medium' : 'low';
            expect(opens.at(-1)?.configuration).toMatchObject({ model: { value: 'standin-2' },
                options: { [effortId]: { value: expected } } });
            const sync = createSessionConfigOptionOverrideSynchronizer({
                session: { getMetadataSnapshot: () => MetadataSchema.parse(sessionClient.getMetadataSnapshot()),
                    updateMetadataAsCurrentPublisher: sessionClient.updateMetadataAsCurrentPublisher },
                models: created.operations.models,
                runtime: { setSessionConfigOption: (id, value) => created.operations.updateSessionRuntimeConfig!({ configOption: { id, value } }) },
                isStarted: () => true,
            });
            sync.syncFromMetadata();
            await sync.flushPendingAfterStart();
            expect(appliedEffort ?? opens.at(-1)?.configuration?.options[effortId]?.value).toBe(expected);
            expect(readAcpConfigOptionIntentFromMetadata(sessionClient.getMetadataSnapshot(), effortId)?.value)
                .toBe(carriedEffort === 'high' ? null : 'low');
            return AgentSessionConfigurationSnapshotV1Schema.parse(opens.at(-1)?.configuration);
        }
        if (replaceTeamModel) {
            const nextModelId = 'muse-spark-1.3';
            const expectedResourceRevision = replaceTeamModel === 'revision' ? 4 : 3;
            const candidate = createModelIntentV2MetadataCasCandidate({ selection: { v: 2, updatedAt: 8, ref:
                replaceTeamModel === 'clear' ? { source: 'native', agentTargetKey: selection.agentTargetKey, modelId: nextModelId }
                : { source: 'team_resource', resourceId: 'shared-resource', teamId: 'shared-team',
                    expectedResourceRevision, deliveryMode: 'brokered',
                    agentTargetKey: selection.agentTargetKey, modelId: nextModelId,
                },
            } });
            await sessionClient.updateMetadata(candidate.update);
            if (replaceTeamModel === 'revision') acceptedBinding = { ...teamBinding, expectedResourceRevision };
            if (replaceTeamModel === 'clear') acceptedBinding = null;
            await created.operations.resetOrDisposeRuntime('runtime_recovery', { kind: 'create' });
            expect(opens).toHaveLength(2);
            expect(opens[1]!.configuration?.model.value).toBe(nextModelId);
            if (replaceTeamModel === 'clear') {
                expect(opens[1]).not.toHaveProperty('providerBinding');
                expect(created.operations.readAppliedTeamCredentialModel?.()).toBeNull();
                return AgentSessionConfigurationSnapshotV1Schema.parse(opens[1]!.configuration);
            }
            expect(opens[1]!.providerBinding).toMatchObject({ source: { ...providerBinding!.source, resourceRevision: expectedResourceRevision }, model: { id: nextModelId } });
            expect(created.operations.readAppliedTeamCredentialModel?.()).toMatchObject({
                resourceId: 'shared-resource', expectedResourceRevision, modelId: nextModelId,
            });
            return AgentSessionConfigurationSnapshotV1Schema.parse(opens[1]!.configuration);
        }
        if (providerBinding) {
            expect(opens[0]!.providerBinding).toEqual(providerBinding);
            if (delivery === 'team' && providerBinding.source.kind === 'team_resource') {
                expect(created.operations.readAppliedTeamCredentialModel?.()).toMatchObject({
                    resourceId: providerBinding.source.resourceId,
                    expectedResourceRevision: providerBinding.source.resourceRevision,
                });
            }
            if (modelObservation) {
                expect(created.operations.models?.read()).toMatchObject({
                    currentModel: modelObservation.published,
                    models: [modelObservation.published],
                });
            }
            if (!modelObservation && providerBinding.source.kind === 'team_resource' && providerBinding.model.contextWindowTokens !== undefined) {
                const source = created.operations.models;
                if (!source) throw new Error('Expected native Session model source');
                // The Session host proves the applied selection with what the native runtime says it opened.
                const runner = { pid: 42, processStartTimeMs: 1 };
                const activeSelection = createSessionActiveModelSelection({ selection, source: 'runtime_readback', runner,
                    teamCredentialModel: created.operations.readAppliedTeamCredentialModel?.() });
                const publisher = createSessionRuntimeModelsPublisher({
                    agentId,
                    agentTargetKey: selection.agentTargetKey,
                    runnerProcessIdentity: runner,
                    initialActiveSelection: activeSelection,
                    initialActiveTarget: {
                        selection,
                        policy: 'live',
                        providerBinding: null,
                        sessionBindingMetadata: null,
                        runtimeBindingBasis: null,
                        revalidateBeforeEffect: async () => true,
                    },
                    session: {
                        getMetadataSnapshot: () => MetadataSchema.parse(sessionClient.getMetadataSnapshot()),
                        updateMetadataAsCurrentPublisher: updater => sessionClient.updateMetadataAsCurrentPublisher(
                            metadata => updater(MetadataSchema.parse(metadata)),
                        ),
                        on: sessionClient.on,
                        off: sessionClient.off,
                    },
                    source,
                });
                try {
                    await publisher.flush();
                    expect(sessionClient.getMetadataSnapshot().sessionModelsV1).toMatchObject({
                        currentModelId: selection.modelId,
                        activeSelectionV1: { teamCredentialModel: { modelId: selection.modelId } },
                        availableModels: [{
                            id: selection.modelId,
                            contextWindowTokens: providerBinding.model.contextWindowTokens,
                            ...(providerBinding.model.modelOptions ? { modelOptions: providerBinding.model.modelOptions } : {}),
                        }],
                    });
                    if (providerBinding.model.modelOptions) {
                        const sync = createSessionConfigOptionOverrideSynchronizer({
                            session: { getMetadataSnapshot: () => MetadataSchema.parse(sessionClient.getMetadataSnapshot()) },
                            models: source,
                            runtime: { setSessionConfigOption: (id, value) => created.operations.updateSessionRuntimeConfig!({ configOption: { id, value } }) },
                            isStarted: () => true,
                        });
                        await sessionClient.updateMetadata(metadata => applyAcpConfigOptionIntentSessionMetadata(metadata,
                            { v: 1, configId: PROVIDER_REASONING_EFFORT_OPTION_ID, value: 'low', updatedAt: 12 }));
                        sync.syncFromMetadata();
                        await sync.flushPendingAfterStart();
                        expect(appliedEffort).toBe('low');
                    }
                } finally {
                    publisher.dispose();
                }
            }
            expect(created.operations.models?.read().currentModelId).toBe(selection.modelId);
            let subscribedModelId: string | null | undefined;
            const subscription = created.operations.models?.subscribe(snapshot => { subscribedModelId = snapshot.currentModelId; });
            expect(subscribedModelId).toBe(selection.modelId);
            observedModelId = 'different-native-model';
            for (const publish of modelListeners) publish();
            expect(created.operations.models?.read().currentModelId).toBe(observedModelId);
            expect(subscribedModelId).toBe(observedModelId);
            subscription?.dispose();
            // Turn preparation re-applies durable intent without repeating the open binding.
            const outcome = await created.operations.updateSessionRuntimeConfig?.({ modelId: selection.modelId });
            expect(outcome?.status).toBe('applied');
            const permissionOutcome = await created.operations.updateSessionRuntimeConfig?.({ permissionMode: 'default' });
            expect(permissionOutcome?.status).toBe('applied');
            // A model change repeats the Provider the Agent was just reopened with.
            const rebound = await created.operations.updateSessionRuntimeConfig?.({ modelId: selection.modelId, providerBinding });
            expect(rebound?.status).toBe('applied');
            const replacementBinding = { ...providerBinding, model: { id: 'replacement', name: 'Replacement' } };
            expect((await created.operations.updateSessionRuntimeConfig?.({ modelId: 'custom/replacement',
                providerBinding: replacementBinding }))?.status).toBe('applied');
            expect((await created.operations.updateSessionRuntimeConfig?.({ modelId: 'custom/replacement' }))?.status).toBe('applied');
        }
        return AgentSessionConfigurationSnapshotV1Schema.parse(opens[0]!.configuration);
    } finally {
        await created.operations.resetOrDisposeRuntime();
    }
}

describe('native model selection provenance', () => {
    it.each([
        ['team', 'high'], ['attached-team', 'high'], ['team', 'low'],
    ] as const)('carries only an offered choice after a CLI Team model change (%s, %s)', async (delivery, effort) => {
        const binding: AgentSessionProviderBinding = {
            source: { kind: 'team_resource', resourceId: 'shared-resource', resourceRevision: 3, reasoningEffortDefault: 'low' },
            upstream: { protocol: 'openai-responses', normalizedUrl: 'http://127.0.0.1:8741/v1', credential: 'apiKey' },
            model: { id: selection.modelId, name: 'First model', capabilities: { reasoningControls: 'supported' }, modelOptions: [{
                id: PROVIDER_REASONING_EFFORT_OPTION_ID, name: 'Thinking', type: 'select', currentValue: 'low',
                options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
            }] }, materialization: { v: 1, kind: 'spawnEnv' },
        };
        const intent = createModelIntentV2MetadataCasCandidate({ selection: { v: 2, updatedAt: 1,
            ref: { source: 'team_resource', resourceId: 'shared-resource', teamId: 'shared-team',
                expectedResourceRevision: 3, deliveryMode: 'brokered', agentTargetKey: selection.agentTargetKey,
                modelId: selection.modelId },
        }, nowMs: () => 1 });
        const metadata = applyAcpConfigOptionIntentSessionMetadata(intent.update({ runtimeDescriptorV1: { v: 1, agentId, agent: {} } }),
            { v: 1, configId: PROVIDER_REASONING_EFFORT_OPTION_ID, value: effort, updatedAt: 2 });
        await readOpenedConfiguration(metadata, true, binding, delivery, false, undefined, undefined, effort);
    });

    it('drops an unsupported choice on a stopped personal Provider Session', async () => {
        const binding: AgentSessionProviderBinding = {
            source: { kind: 'connected_account', purpose: { consumer: { pluginId: 'acme.agent', localId: 'agent' }, purpose: 'inference' },
                account: { service: { pluginId: 'acme.accounts', localId: 'accounts' }, accountId: 'selected-account' } },
            upstream: { protocol: 'openai-responses', normalizedUrl: 'http://127.0.0.1:8741/v1', credential: 'apiKey' },
            model: { id: 'standin-2', name: 'Selected model', capabilities: { reasoningControls: 'supported' }, modelOptions: [{
                id: PROVIDER_REASONING_EFFORT_OPTION_ID, name: 'Thinking', type: 'select', currentValue: 'medium',
                options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }],
            }] }, materialization: { v: 1, kind: 'spawnEnv' },
        };
        const intent = createModelIntentV2MetadataCasCandidate({ selection: { v: 2, updatedAt: 1,
            ref: { source: 'connected_account', purpose: { consumer: { pluginId: 'acme.agent', localId: 'agent' }, purpose: 'inference' },
                endpointTemplateId: 'inference', agentTargetKey: selection.agentTargetKey, modelId: selection.modelId },
        }, nowMs: () => 1 });
        const metadata = applyAcpConfigOptionIntentSessionMetadata(intent.update({ runtimeDescriptorV1: { v: 1, agentId, agent: {} } }),
            { v: 1, configId: PROVIDER_REASONING_EFFORT_OPTION_ID, value: 'high', updatedAt: 2 });
        await readOpenedConfiguration(metadata, false, binding, 'late', false, undefined, undefined, 'high');
    });

    it.each([
        ['with levels', true],
        ['without levels', false],
    ] as const)('keeps the later Direct effort when the native runtime stops and reopens a model %s', async (_label, listsLevels) => {
        const effortId = PROVIDER_REASONING_EFFORT_OPTION_ID;
        const binding: AgentSessionProviderBinding = {
            source: { kind: 'team_resource', resourceId: 'shared-resource', resourceRevision: 3, reasoningEffortAtAdmission: 'off' },
            upstream: { protocol: 'openai-responses', normalizedUrl: 'http://127.0.0.1:8741/v1', credential: 'apiKey' },
            model: { id: selection.modelId, name: 'Selected model', ...(listsLevels ? {
                capabilities: { reasoningControls: 'supported' },
                modelOptions: [{ id: effortId, name: 'Thinking', type: 'select', currentValue: 'off',
                    options: [{ value: 'off', name: 'Off' }, { value: 'on', name: 'On' }] }],
            } : {}) }, materialization: { v: 1, kind: 'spawnEnv' },
        };
        const reopened = await readOpenedConfiguration({}, true, binding, 'team', false, undefined, 'on');
        expect(reopened.options[effortId]?.value).toBe('on');
    });
    it.each(['factory', 'late'] as const)('delivers the admitted managed Connected Account binding through %s before native open', async delivery => {
        const binding: AgentSessionProviderBinding = {
            source: { kind: 'connected_account', purpose: { consumer: { pluginId: 'acme.agent', localId: 'agent' }, purpose: 'inference' },
                account: { service: { pluginId: 'acme.accounts', localId: 'accounts' }, accountId: 'selected-account' } },
            upstream: { protocol: 'openai-responses', normalizedUrl: 'http://127.0.0.1:8741/v1', credential: 'apiKey' },
            model: { id: 'unlisted', name: 'Selected model' }, materialization: { v: 1, kind: 'spawnEnv' },
        };
        expect((await readOpenedConfiguration({}, true, binding, delivery)).model.value).toBe(binding.model.id);
    });
    it.each(['team', 'attached-team'] as const)('projects the admitted Team model after %s custody before native open', async delivery => {
        const binding: AgentSessionProviderBinding = {
            source: { kind: 'team_resource', resourceId: 'shared-resource', resourceRevision: 3, reasoningEffortDefault: 'low' },
            upstream: { protocol: 'openai-responses', normalizedUrl: 'http://127.0.0.1:8741/v1', credential: 'apiKey' },
            model: { id: 'unlisted', name: 'Selected model', contextWindowTokens: 1_007_997,
                capabilities: { reasoningControls: 'supported' }, modelOptions: [{
                id: PROVIDER_REASONING_EFFORT_OPTION_ID, name: 'Thinking', type: 'select', currentValue: 'low',
                options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }],
            }] }, materialization: { v: 1, kind: 'spawnEnv' },
        };
        expect((await readOpenedConfiguration({}, true, binding, delivery)).model).toEqual({
            value: binding.model.id, updatedAtMs: 7, selectionSource: 'explicit',
        });
    });
    it.each([
        { limited: false, nativeEffort: 'medium' },
        { limited: true, nativeEffort: 'medium' },
        { limited: true, nativeEffort: 'high' },
    ])('preserves the native model facts with limited=$limited and effort=$nativeEffort', async ({ limited, nativeEffort }) => {
        const choices = [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }];
        const effort = { id: PROVIDER_REASONING_EFFORT_OPTION_ID, name: 'Native effort', type: 'select', category: 'thought_level',
            currentValue: nativeEffort, options: [...choices, { value: 'high', name: 'High' }] };
        const fastMode = { id: 'fast_mode', name: 'Fast mode', type: 'boolean', currentValue: true };
        const reported = { id: selection.modelId, name: 'Agent display name', contextWindowTokens: 200_000,
            modelOptions: [fastMode, effort], suppressedModelOptionIds: ['native_only_disabled'] };
        const binding: AgentSessionProviderBinding = {
            source: { kind: 'team_resource', resourceId: 'shared-resource', resourceRevision: 3,
                ...(limited ? { reasoningEffortDefault: 'low' } : {}) },
            upstream: { protocol: 'openai-responses', normalizedUrl: 'http://127.0.0.1:8741/v1', credential: 'apiKey' },
            model: { id: selection.modelId, name: 'Catalog display name',
                capabilities: { reasoningControls: 'supported' },
                ...(limited ? { contextWindowTokens: 250_000 } : {}), modelOptions: [{
                    id: PROVIDER_REASONING_EFFORT_OPTION_ID, name: 'Catalog effort', type: 'select', currentValue: 'low',
                    options: choices,
                }] }, materialization: { v: 1, kind: 'spawnEnv' },
        };
        const published = limited ? { ...reported, contextWindowTokens: 250_000, modelOptions: [
            fastMode, { ...effort, currentValue: nativeEffort === 'high' ? 'low' : nativeEffort, options: choices },
        ] } : reported;
        expect((await readOpenedConfiguration({}, true, binding, 'team', false, { reported, published })).model.value).toBe(binding.model.id);
    });

    it.each(['team', 'attached-team'] as const)('reopens %s custody with the new model through the native factory', async delivery => {
        const binding: AgentSessionProviderBinding = {
            source: { kind: 'team_resource', resourceId: 'shared-resource', resourceRevision: 3 },
            upstream: { protocol: 'openai-responses', normalizedUrl: 'http://127.0.0.1:8741/v1', credential: 'apiKey' },
            model: { id: selection.modelId, name: 'Selected model' }, materialization: { v: 1, kind: 'spawnEnv' },
        };
        expect((await readOpenedConfiguration({}, true, binding, delivery, true)).model.value).toBe('muse-spark-1.3');
    });
    it('clears the attached Team custody when the committed tuple explicitly has no accepted binding', async () => {
        const binding: AgentSessionProviderBinding = {
            source: { kind: 'team_resource', resourceId: 'shared-resource', resourceRevision: 3 },
            upstream: { protocol: 'openai-responses', normalizedUrl: 'http://127.0.0.1:8741/v1', credential: 'apiKey' },
            model: { id: selection.modelId, name: 'Selected model' }, materialization: { v: 1, kind: 'spawnEnv' },
        };
        expect((await readOpenedConfiguration({}, true, binding, 'attached-team', 'clear')).model.value).toBe('muse-spark-1.3');
    });
    it.each(['team', 'attached-team'] as const)('reopens %s custody using the newly admitted Team revision', async delivery => {
        const binding: AgentSessionProviderBinding = {
            source: { kind: 'team_resource', resourceId: 'shared-resource', resourceRevision: 3 },
            upstream: { protocol: 'openai-responses', normalizedUrl: 'http://127.0.0.1:8741/v1', credential: 'apiKey' },
            model: { id: selection.modelId, name: 'Selected model' }, materialization: { v: 1, kind: 'spawnEnv' },
        };
        expect((await readOpenedConfiguration({}, true, binding, delivery, 'revision')).model.value).toBe('muse-spark-1.3');
    });
    it('projects the broker revision opened by the daemon for a retained selection', async () => {
        const binding: AgentSessionProviderBinding = {
            source: { kind: 'team_resource', resourceId: 'shared-resource', resourceRevision: 5 },
            upstream: { protocol: 'openai-responses', normalizedUrl: 'http://127.0.0.1:8741/v1', credential: 'apiKey' },
            model: { id: selection.modelId, name: 'Selected model' }, materialization: { v: 1, kind: 'spawnEnv' },
        };
        await readOpenedConfiguration({}, true, binding, 'team');
    });
    it('preserves an exact target-qualified launch choice as explicit', async () => {
        expect((await readOpenedConfiguration({}, true)).model).toEqual({
            value: selection.modelId, updatedAtMs: 7, selectionSource: 'explicit',
        });
    });

    it('preserves the real model-intent writer output as an explicit choice', async () => {
        const metadata = applyModelIntentSessionMetadata({}, { v: 1, selection, updatedAt: 9 });
        expect((await readOpenedConfiguration(metadata)).model).toEqual({
            value: selection.modelId, updatedAtMs: 9, selectionSource: 'explicit',
        });
    });

    it('keeps an unqualified retained model inherited regardless of its nonzero timestamp', async () => {
        expect((await readOpenedConfiguration({ modelOverrideV1: { v: 1, modelId: 'foreign-model', updatedAt: 999 } })).model).toEqual({
            value: 'foreign-model', updatedAtMs: 999, selectionSource: 'inherited',
        });
    });

    it('keeps the effective legacy override inherited when it supersedes a canonical native choice', async () => {
        const metadata = applyModelIntentSessionMetadata({}, { v: 1, selection, updatedAt: 9 });
        expect((await readOpenedConfiguration({ ...metadata,
            modelOverrideV1: { v: 1, modelId: 'foreign-model', updatedAt: 999 },
        })).model).toEqual({ value: 'foreign-model', updatedAtMs: 999, selectionSource: 'inherited' });
    });

    it('preserves a real V2 native choice carried by the matching qualified launch selection', async () => {
        const candidate = createModelIntentV2MetadataCasCandidate({ selection: {
            v: 2, updatedAt: 7, ref: { source: 'native', agentTargetKey: selection.agentTargetKey, modelId: selection.modelId },
        }, nowMs: () => 7 });
        expect((await readOpenedConfiguration(candidate.update({}), true)).model).toEqual({
            value: selection.modelId, updatedAtMs: 7, selectionSource: 'explicit',
        });
    });

    it('keeps an effective legacy override inherited even when historical V2 names the same model', async () => {
        const candidate = createModelIntentV2MetadataCasCandidate({ selection: {
            v: 2, updatedAt: 7, ref: { source: 'native', agentTargetKey: selection.agentTargetKey, modelId: selection.modelId },
        }, nowMs: () => 7 });
        expect((await readOpenedConfiguration({ ...candidate.update({}),
            modelOverrideV1: { v: 1, modelId: selection.modelId, updatedAt: 999 },
        }, true)).model).toEqual({ value: selection.modelId, updatedAtMs: 999, selectionSource: 'inherited' });
    });

    it('retains provenance on unrelated configuration updates and defaults unqualified model mutations to inherited', () => {
        const current: AgentSessionConfigurationSnapshot = {
            mode: { value: null, updatedAtMs: 0 }, model: { value: 'old', updatedAtMs: 999 },
            permissionIntent: { value: 'default', updatedAtMs: 0 }, options: {},
        };
        const explicit = { modelId: selection.modelId, modelSelectionSource: 'explicit' as const };
        const first = applyNativeAgentConfigurationUpdate(current, explicit);
        expect(first.request.model).toMatchObject({ value: selection.modelId, selectionSource: 'explicit' });
        expect(applyNativeAgentConfigurationUpdate(first.snapshot, { modeId: 'ask' }).snapshot.model).toEqual(first.snapshot.model);
        expect(applyNativeAgentConfigurationUpdate(current, { modelId: 'foreign-model' }).request.model)
            .toMatchObject({ value: 'foreign-model', selectionSource: 'inherited' });
    });

    it.each([
        ['offers no list', undefined, undefined, undefined],
        ['offers others', ['low'], 'low', undefined],
        ['offers it too', ['low', 'high'], 'high', 'high'],
    ] as const)('uses the new model’s options for Thinking during a live change (%s)', (_label, offered, expected, retained) => {
        const binding = (id: string, efforts?: readonly string[]) => ({
            connectionId: 'pc_gateway', upstream: { protocol: 'anthropic', normalizedUrl: 'https://gateway.example.test', credential: 'apiKey' },
            materialization: { v: 1, kind: 'spawnEnv' },
            model: { id, name: id, ...(efforts ? { capabilities: { reasoningControls: 'supported' }, modelOptions: [{ id: 'reasoning_effort',
                name: 'Thinking', type: 'select', currentValue: efforts[0], options: efforts.map(value => ({ value, name: value })) }] } : {}) },
        }) as unknown as NonNullable<Parameters<typeof applyNativeAgentConfigurationUpdate>[3]>;
        const before = binding('before', ['low', 'high']);
        const current: AgentSessionConfigurationSnapshot = {
            mode: { value: null, updatedAtMs: 0 }, model: { value: 'before', updatedAtMs: 1 },
            permissionIntent: { value: 'default', updatedAtMs: 0 }, options: { reasoning_effort: { value: 'high', updatedAtMs: 2 } },
        };
        const changed = applyNativeAgentConfigurationUpdate(current, { modelId: 'after', providerBinding: binding('after', offered) }, undefined, before);
        expect(changed.request.options.reasoning_effort?.value).toBe(expected);
        expect(changed.snapshot.options.reasoning_effort?.value).toBe(retained);
        const chosen = applyNativeAgentConfigurationUpdate(changed.snapshot, { configOption: { id: 'reasoning_effort', value: 'high' } }, undefined, binding('after', offered));
        expect(chosen.request.options.reasoning_effort?.value).toBe('high');
    });
});

it('keeps the active model in configuration updates after recovering a saved choice', async () => {
    const contributions = createExternalContributionFixtures(agentId);
    const activeModelId = 'custom/active';
    const plans = await createNativeAgentRuntimeSessionPlanFixture({
        runtime: { sessions: { open: async request => ({
            ...(request.restoreSavedModel ? { unavailableSavedModel: { requestedModelId: selection.modelId, activeModelId } } : {}),
            send: async () => ({ status: 'admitted' }), watch: () => ({ dispose() {} }), dispose: async () => undefined,
            updateConfiguration: async configuration => {
                if (request.restoreSavedModel) expect(configuration.model.value).toBe(activeModelId);
                return { status: 'applied', changed: ['permissionIntent'] };
            },
        }) } },
        lease: createLease(agentId), backend: contributions.backend,
        agent: { ...contributions.agent, richDefinition: { ...contributions.agent.richDefinition,
            definition: { ...contributions.agent.richDefinition.definition,
                capabilities: { sessions: { ...contributions.agent.richDefinition.definition.capabilities.sessions, configuration: true } },
            },
        } },
        createSessionHostServiceOwners,
        sessionInput: buildPluginSessionBindingInput({
            credentials: { token: 'test-token', encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3]) } },
            directory: '/tmp/model-choice', backendTarget: { kind: 'backend', backendId: agentId },
            modelSelection: { v: 1, updatedAt: 7, ref: selection },
        }),
    });
    const session = createNativeSessionClientTestPort('model-choice');
    let restoredModel: AgentSessionRuntime['unavailableSavedModel'];
    const created = await plans.config.createSessionRuntime({
        directory: '/tmp/model-choice', metadata: {}, machineId: 'machine-1', session, transcriptSession: {},
        messageBuffer: {}, mcpServers: {}, permissionHandler: {}, getPermissionMode: () => 'default',
        setThinking: () => undefined, memoryRecallGuidanceEnabled: false,
        onUnavailableSavedModel: (fallback: typeof restoredModel) => { restoredModel = fallback; },
    } as never);
    try {
        await created.operations.resetOrDisposeRuntime('runtime_recovery', { kind: 'create' });
        expect(restoredModel).toEqual({ requestedModelId: selection.modelId, activeModelId });
        await expect(created.operations.updateSessionRuntimeConfig({ permissionMode: 'yolo' })).resolves.toMatchObject({ status: 'applied' });
    } finally {
        await created.operations.resetOrDisposeRuntime();
    }
});

describe('the Agent mode a reopened conversation gets', () => {
    it.each([
        ['chosen since the start', 'build', { modeId: 'plan', updatedAt: 9 }, 'plan'],
        ['chosen since a start without one', undefined, { modeId: 'plan', updatedAt: 9 }, 'plan'],
        ['taken back since the start', 'plan', { modeId: '', updatedAt: 9 }, null],
        ['of the start while nothing newer was chosen', 'plan', undefined, 'plan'],
    ] as const)('is the one %s', async (_case, startMode, choice, expected) => {
        for (const writesMetadata of [true, false]) {
            const contributions = createExternalContributionFixtures(agentId);
            const opens: AgentSessionOpenRequest[] = [];
            const plan = await createNativeAgentRuntimeSessionPlanFixture({
                runtime: { sessions: { open: async request => {
                    opens.push(request);
                    return { send: async () => ({ status: 'admitted' }), watch: () => ({ dispose() {} }), dispose: async () => undefined };
                } } },
                lease: createLease(agentId), backend: contributions.backend, agent: contributions.agent,
                createSessionHostServiceOwners: () => createSessionHostServiceOwners(),
                sessionInput: buildPluginSessionBindingInput({
                    credentials: { token: 'test-token', encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3]) } },
                    directory: '/tmp/model-choice', backendTarget: { kind: 'backend', backendId: agentId },
                    ...(startMode ? { sessionModeId: startMode, sessionModeUpdatedAt: 7 } : {}),
                }),
            });
            const session = createNativeSessionClientTestPort('mode-choice', {});
            const readChosen = () => choice
                ? applyAcpSessionModeIntentSessionMetadata(session.getMetadataSnapshot() ?? {}, { v: 1, ...choice })
                : session.getMetadataSnapshot();
            const created = await plan.config.createSessionRuntime!({
                directory: '/tmp/model-choice', metadata: {}, machineId: 'machine-1', session, transcriptSession: {},
                messageBuffer: {}, mcpServers: {}, permissionHandler: {}, getPermissionMode: () => 'default',
                setThinking: () => undefined, memoryRecallGuidanceEnabled: false,
                // Somebody without the owner's metadata sends the choice with the message only.
                ...(writesMetadata ? {} : { readConfigurationMetadata: readChosen }),
            } as never);
            try {
                expect(opens[0]!.configuration?.mode?.value).toBe(startMode ?? null);
                if (writesMetadata && choice) await session.updateMetadata(metadata => (
                    applyAcpSessionModeIntentSessionMetadata(metadata, { v: 1, ...choice })));
                await created.operations.resetOrDisposeRuntime('runtime_recovery', { kind: 'create' });
                expect(opens[1]!.configuration?.mode?.value).toBe(expected);
            } finally {
                await created.operations.resetOrDisposeRuntime();
            }
        }
    });
});
