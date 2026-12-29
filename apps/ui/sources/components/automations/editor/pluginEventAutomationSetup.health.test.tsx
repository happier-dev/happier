// @vitest-environment jsdom
import * as React from 'react';
import { TELEMETRY_KEY_FLOW_HEALTH_KIND_V1 } from '@happier-dev/database-protocol';
import { DEPLOYMENT_MACHINE_REINSTALL_ACTION_IDS_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { computeMachineInstallationKeyFingerprintV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { TextInput } from 'react-native';
import { PluginProjectionV2Schema, DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema, DaemonPluginStructuredMessageActionExecuteResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PluginContributionIdentityV1Schema, buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { normalizePluginActionInputHintsV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { PluginAvailabilityActionHttpPathsV1, type PluginAccountAvailabilityIntentReadResponseV1 } from '@happier-dev/protocol/plugins/availability';
import { PluginUiHostApiRequestEnvelopeV1Schema } from '@happier-dev/protocol/plugins/ui';
import type { ActionsService, PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { createPluginTestkit, createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { HealthCheckSetupInputV1ProtocolSchema, HealthCheckSetupPreviewResultV1ProtocolSchema } from '@happier-dev/plugin-sdk';
import { HealthCheckSetupPreviewInputV1Schema, SavedHealthTransitionSourceV1Schema, createSavedHealthTransitionSourceInstanceIdV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { createHealthCheckSourceInstanceIdV1 } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { AutomationPluginEventTriggerProjectionSchema } from '@happier-dev/protocol/automations/automationTriggerProjectionV1';
import { DEPLOYMENT_RECEIPT_EVENT_REFS_V1, DeploymentReceiptEventSetupV1Schema } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';

import { publishDaemonMergedProjectionInputs } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import { ActionInputFormModal } from '@/components/plugins/actions/ActionInputFormModal';
import type { ActionInputForm, ActionInputFormSubmissionResult } from '@/components/plugins/actions/actionInputForm';
import { changeTextTestInstance, expandDisclosureAsync, pressTestInstanceAsync, renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createHydratedPlainMachineFixture, createMachineFixture, createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { readMachineInstallationPublicKey } from '@/sync/domains/machines/machineInstallationPublicKey';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary,
    restoreServerAccountForTest as restoreAccount } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createServedHomeAccountToken } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import type { FreshPluginMachineExecutionOriginV1 } from '@/sync/domains/machines/administration/usePluginExecutionOriginSelection';

import { configurePluginEventAutomationSetup } from './pluginEventAutomationSetup';
import { readPluginEventAutomationWatcherFailure } from './pluginEventAutomationObservationBinding';
import type { PluginContributedActionDispatch } from '@/components/plugins/actions/pluginContributedActionController';
import { PLUGIN_MANIFEST, plugin } from '../../../../../../packages/plugins/machine-services/src/manifest';
import { HEALTH_CHECK_NOW_ACTION_ID } from '../../../../../../packages/plugins/machine-services/src/actionIds';
import { renderSurface } from '@happier-dev/plugins-machine-services/happier-plugin-ui/health-setup';
import { createPluginEventAutomationSetupSurfaceBinding } from './presentPluginEventAutomationSetupSurface';
import type { NativeSetupWatcherSelection } from './presentPluginEventAutomationSetupSurface';

type SetupForm = ActionInputForm<ActionInputFormSubmissionResult, string, string>;

// The native host transport answers the readonly Configure preview; all form logic stays real.
const previewHealthSetup: NonNullable<NonNullable<Parameters<typeof createPluginUiTestkit>[0]['handlers']>['executeAction']> = async request => {
    // The Zod owner's output keeps the input union discriminable (the Protocol projection intersects it with JSON).
    const { mode, ...sourceConfig } = HealthCheckSetupPreviewInputV1Schema.parse(request.input);
    return HealthCheckSetupPreviewResultV1ProtocolSchema.parse({ mode, sourceConfig: { ...sourceConfig,
        alerts: ('alerts' in sourceConfig ? sourceConfig.alerts : undefined) ?? { channels: [], phases: ['open', 'recovered'] } } });
};

vi.mock('react-native', async () => await import('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
// Test rendering has no measured viewport for the watcher's virtualized picker.
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
// The DOM portal painter is a renderer boundary; retain real overlay and target selection.
vi.mock('@/utils/web/reactDomCjs', async () => (await import('@/dev/testkit/mocks/reactDomCjs')).createReactDomCjsRendererMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
// The anchored portal is a platform boundary; the subject starter and Event editor stay real.
vi.mock('@/components/ui/popover', async original => (await import('@/dev/testkit/mocks/popover'))
    .createInlinePopoverModuleMock(original, { maxHeight: 640, maxWidth: 280, placement: 'bottom' }));
vi.mock('@/components/ui/popover/Popover', async original => (await import('@/dev/testkit/mocks/popover'))
    .createInlinePopoverModuleMock(original, { maxHeight: 640, maxWidth: 280, placement: 'bottom' }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// Trigger authoring does not stream Markdown; the vendor leaf requires a browser bundler.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Unexpected vendor Markdown reveal in Health starter test'); },
}));
vi.mock('socket.io-client', async original => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(original));
const rpc = vi.hoisted(() => ({ respond: undefined as undefined | ((request: Readonly<{
    method: string; payload: unknown; machineId?: string;
}>) => unknown), hostActions: [] as unknown[] }));

// The daemon RPC is the process boundary; descriptor selection, forms and validation stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
    return { machineRpcWithServerScope: async (request: Readonly<{ method: string; payload: unknown }>) => {
        const response = rpc.respond?.(request);
        if (response !== undefined) return response;
        const action = PLUGIN_MANIFEST.contributes.actions?.find(row => row.id === 'health/setup');
        return request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ && action
            ? { ok: true, inputSchema: action.inputSchema }
            : { ok: false, code: 'method_not_found' };
    } };
});

const healthBoundaryErrors: unknown[] = [];
afterEach(standardCleanup);
afterEach(() => { healthBoundaryErrors.length = 0; });
afterEach(() => { rpc.respond = undefined; rpc.hostActions = []; });
installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);

describe('configures a prebound guided deployment and bound health starters', () => {

// Host-owned setup now crosses the Account Action HTTP boundary. The simulated
// daemon delegates action.invoke to the same external plugin handler replies.
async function restoreServerAccountForTest(params: Parameters<typeof restoreAccount>[0] & {
    machineId?: string; peerMachineIds?: readonly string[]; installationId?: string;
}) {
    const { accountId, serverIdentityId } = params;
    if (!accountId || !serverIdentityId) throw new Error('Expected an identified Health Account');
    const createBoundary = (machineId: string) => createExternalActionAccountHttpBoundary({
        serverUrl: params.serverUrl, serverIdentityId, accountId,
        machineId, installationId: params.installationId, actionId: 'action.invoke', tokenEpoch: 0, requesterInvocation: 'required',
        failure: value => {
            const result = DaemonPluginStructuredMessageActionExecuteResponseSchema.safeParse(value);
            return result.success && !result.data.ok ? { errorCode: result.data.code, error: result.data.message ?? result.data.code,
                details: result.data.details, effectAttempted: result.data.effectAttempted } : null;
        },
        execute: async input => {
            rpc.hostActions.push(input);
            if (!input || typeof input !== 'object') throw new Error('Expected action.invoke input');
            const action = PluginContributionIdentityV1Schema.parse(Reflect.get(input, 'action'));
            const response = await rpc.respond?.({ method: RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE,
                payload: { qualifiedActionId: buildQualifiedPluginContributionKey(action), input: Reflect.get(input, 'input') } });
            const result = DaemonPluginStructuredMessageActionExecuteResponseSchema.parse(response);
            return result.ok ? result.result : result;
        },
    });
    const boundary = await createBoundary(params.machineId ?? healthSetupFixture().machineId);
    const peers = await Promise.all((params.peerMachineIds ?? []).map(createBoundary));
    const machines = [boundary, ...peers];
    const connection = await restoreAccount({ ...params, credentials: { token: createServedHomeAccountToken(accountId, true) },
        request: async (input, init) => {
            let response: Response | null;
            try {
                const url = new URL(String(input));
                if (peers.length && url.pathname === '/v1/machines') return Response.json(machines.map(machine => machine.projectMachineRow(init)));
                if (peers.length && url.pathname === '/v1/machines/read-batch') {
                    return createMachineReadBatchResponseFixture(init?.body, id =>
                        machines.find(machine => machine.machine.id === id)?.projectMachineRow(init) ?? null);
                }
                const body = peers.length && url.pathname.startsWith('/v1/actions/') && typeof init?.body === 'string'
                    ? JSON.parse(init.body) : null;
                const targetPeer = peers.find(peer => url.pathname.endsWith('/' + peer.machine.id)
                    || body?.machineId === peer.machine.id || body?.target?.machineId === peer.machine.id);
                response = await (targetPeer ?? boundary).handle(url, init);
            }
            catch (error) { healthBoundaryErrors.push(error); throw error; }
            if (response) return response;
            return params.request?.(input, init) ?? null;
        } });
    return { ...connection, watcherMachines: machines.map(machine => machine.machine) };
}

it('keeps the Health Event sentence when the Machine catalog is present or absent', async () => {
    const accountId = 'health-trigger-summary';
    const serverIdentityId = 'srv_health_trigger_summary';
    const http = createHomeHubArtifactHttpBoundary(accountId);
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://health-trigger-summary.test',
        serverIdentityId, accountId, request: http.request });
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { loadDaemonMergedProjectionInputs, clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
    const { formatTriggerSummary } = await import('@/components/workflows/triggers/formatTriggerSummary');
    const { formatAutomationTriggerLabel } = await import('@/components/automations/list/automationListFormatting');
    const { t } = await import('@/text');
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (!accountLifetime) throw new Error('Expected Health summary Account');
    const { machineId, pluginId, projection, event } = healthSetupFixture(connection.serverId, serverIdentityId);
    rpc.respond = request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
        ? { protocolVersion: 1, projection, automationEligibleEvents: [event] } : undefined;
    try {
        const inputs = await loadDaemonMergedProjectionInputs({ machineId, serverId: connection.serverId, accountLifetime, sections: 'complete' });
        expect(inputs?.automationEligibleEvents).toEqual([event]);
        const trigger = AutomationPluginEventTriggerProjectionSchema.parse({ kind: 'pluginEvent', id: 'health-trigger', revision: 1,
            enabled: true, createdAt: 1, updatedAt: 1, eventRef: event.event.identity, sourceSelectorId: 'health-source',
            sourceContractVersion: 1, sourceStatus: null, sourceCatalogStatus: null,
            observation: { kind: 'checkpointedPull', watcher: { machineId, machineInstallationId: 'health-installation',
                pluginId, materializationId: 'machine-services-observer' } } });
        const expected = t('workflows.triggers.summary.offlineHealthFailed');
        expect.soft(formatTriggerSummary(trigger, { machineId, serverId: connection.serverId })).toBe(expected);
        expect.soft(formatTriggerSummary(trigger, { projection: null })).toBe(expected);
        expect(formatAutomationTriggerLabel(trigger)).toBe(expected);
    } finally {
        clearDaemonMergedProjectionCacheForTests();
        await connection.dispose();
    }
});

it.each([
    { declared: false, catalogEvent: true, runtimeUnavailable: false },
    { declared: true, catalogEvent: false, runtimeUnavailable: false },
    { declared: true, catalogEvent: false, runtimeUnavailable: true },
    { declared: true, catalogEvent: true, runtimeUnavailable: false },
])('settles prebound deployment setup in the ordinary sentence control (declared=$declared, catalogEvent=$catalogEvent, runtimeUnavailable=$runtimeUnavailable)', async ({ declared, catalogEvent, runtimeUnavailable }) => {
    const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
    const { PluginEventAutomationEditor, InlinePluginEventEditor } = await import('./PluginEventAutomationEditor');
    const { TriggerPluginEventRows } = await import('@/components/workflows/triggers/TriggerPluginEventRows');
    const { WorkflowTriggerBlock } = await import('@/components/workflows/triggers/WorkflowTriggerBlock');
    const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
    const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
    const { router } = await import('expo-router');
    const { HappierPressable } = await import('@happier-dev/plugin-ui/presentation');
    const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
    const { Item } = await import('@/components/ui/lists/Item');
    const { pressTestInstanceAsync } = await import('@/dev/testkit/render/renderScreen');
    const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const disposeLoader = await installRealActionExecutorModuleLoader();
    const accountId = 'deployment-guided-preset';
    const serverIdentityId = 'srv_deployment_guided';
    const http = createHomeHubArtifactHttpBoundary(accountId);
    const { createWorkflowAutomationHttpBoundary } = await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
    const automations = createWorkflowAutomationHttpBoundary();
    const { createArtifactStoreBoundary } = await import('@/dev/testkit/harness/artifactStoreBoundary');
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
    const { createAuthoringMemoryHttpBoundary } = await import('@/dev/testkit/mocks/authoringMemoryHttp');
    const memory = createAuthoringMemoryHttpBoundary();
    const { automationSubjectKeyV1 } = await import('@happier-dev/protocol/automations/automationSubjectV1');
    // The guided editor demands its Machine declaration body by digest (exact read).
    let exactIntentRead: unknown = null;
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://deployment-guided.test',
        serverIdentityId, accountId, request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'] && exactIntentRead) {
                return Response.json(exactIntentRead);
            }
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v3/automations/query') {
                const query = JSON.parse(String(init?.body));
                if (query.subject) {
                    const wanted = automationSubjectKeyV1(query.subject);
                    const attached = automations.creates.flatMap(created => created.triggers.flatMap(({ triggerId, trigger }) => {
                        if (trigger.kind !== 'pluginEvent') return [];
                        const key = 'triggerDefinitionEnvelope' in trigger ? trigger.subjectKey
                            : trigger.subject ? automationSubjectKeyV1(trigger.subject) : undefined;
                        return key !== wanted ? [] : [{
                            automationId: created.automationId, triggerId, workflowDefinitionId: created.workflowDefinitionId,
                            revision: 0, enabled: created.enabled && trigger.enabled, relation: 'direct',
                            summary: { kind: trigger.kind, eventRef: trigger.eventRef },
                            setUpBy: { accountId, displayName: null },
                        }];
                    }));
                    return Response.json({ automations: [], attached, nextCursor: null, skippedNotSharedCount: 0 });
                }
            }
            const url = new URL(String(input));
            return await memory.handle(url, init) ?? await automations.handle(url, init)
                ?? (path.startsWith('/v1/artifacts') ? await artifacts.handle(path + url.search, init) : null)
                ?? http.request(input, init);
        } });
    const { storage } = await import('@/sync/domains/state/storage');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected guided deployment Account');
    const { event, fresh, projection, inputs, machineId, pluginId } = healthSetupFixture(connection.serverId, serverIdentityId, false,
        { eventId: 'deployment-failed', actionId: 'deployment-failed/setup' });
    const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    const admitted = ingestPluginManifestV2(PLUGIN_MANIFEST);
    if (!admitted.ok) throw new Error('Expected the admitted Machine services declaration');
    const declarationDigestSha256: `sha256:${string}` = `sha256:${'d'.repeat(64)}`;
    const guidedIntentRead: PluginAccountAvailabilityIntentReadResponseV1 = {
        availabilityCursor: 1, hostingCapability: { enabled: false },
        intent: { pluginId, enabled: true, desiredVersion: null, offlineUiHosting: 'disabled', writableCollections: [], revision: 'guided-declaration' },
        release: null, uiArtifacts: [], packageAssets: [],
        currentDeclaration: null,
        machineDeclarations: [{ machineId, machineInstallationId: 'guided-installation', declaration: { declarationDigestSha256 } }],
    };
    exactIntentRead = { ...guidedIntentRead, declarationBodies: [{ declarationDigestSha256,
        manifest: { ...admitted.manifest, contributes: { ...admitted.manifest.contributes,
            events: declared ? admitted.manifest.contributes.events : [] } } }] };
    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
        availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId, response: guidedIntentRead }],
    } });
    const { readPluginUiExecutionOriginCandidates } = await import('@/sync/domains/plugins/ui/projectionUnion');
    const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
    const sourceFacts = readPluginUiExecutionOriginCandidates({ pluginId, projection: inputs.pluginUiProjection,
        members: [{ machineId, serverId: connection.serverId, serverIdentityId,
            projection: inputs.pluginUiProjection, phase: 'current', interactionEnabled: true }] });
    const disposeProjection = publishCommittedAppShellPluginUiProjection(() => inputs.pluginUiProjection,
        id => id === pluginId ? sourceFacts : null);
    const setupInput = { v: 1 as const, serverId: connection.serverId, environmentId: 'environment-production' };
    const submitted: unknown[] = [];
    const requestedMethods: string[] = [];
    const setupResponse = createDeferred<void>();
    // The #90 daemon declares the Event, but Account execution disables its catalog entry.
    const catalogProjection = runtimeUnavailable ? PluginProjectionV2Schema.parse({ ...projection,
        installedPackagesById: { ...projection.installedPackagesById,
            [pluginId]: { ...projection.installedPackagesById[pluginId], enabled: false } },
        diagnostics: [{ version: 1, id: 'account-execution-unavailable',
            plugin: { id: pluginId, version: PLUGIN_MANIFEST.version, source: 'development' },
            stage: 'runtime', host: 'daemon', platform: 'linux', occurredAtMs: 1,
            resolution: { state: 'current' },
            data: { code: 'plugin_runtime_capability_missing', severity: 'error', message: 'Plugin unavailable',
                details: { reason: 'plugin_account_execution_unavailable' } } }],
    }) : projection;
    rpc.respond = request => {
        requestedMethods.push(request.method);
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)
            return { protocolVersion: 1, projection: catalogProjection, automationEligibleEvents: catalogEvent ? [event] : [] };
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ)
            return { ok: true, inputSchema: event.setupAction.inputSchema };
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
            const input = DeploymentReceiptEventSetupV1Schema.parse(Reflect.get(Object(request.payload), 'input'));
            submitted.push(input);
            return setupResponse.promise.then(() => ({ ok: true, result: { v: 1, sourceInstanceId: 'deployment-production-failed', sourceContractVersion: 1,
                sourceConfig: { ...input, observingSince: 1 }, displayLabel: input.environmentId } }));
        }
        return undefined;
    };
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    const press = (id: string) => pressTestInstanceAsync(screen?.findAllByType(RoundButton).find(row => row.props.testID === id)
        ?? screen?.findAllByType(HappierPressable).find(row => row.props.testID === id), id);
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        const { SubjectTriggersSection } = await import('@/components/workflows/triggers/SubjectTriggersSection');
        const { listWorkflowTriggerSets } = await import('@/sync/domains/workflows/workflowTriggerActions');
        expect(await listWorkflowTriggerSets({ scope: 'account_inline' })).toEqual([]);
        // This current Home owns the connected daemon's presence; no legacy heartbeat clock is inferred.
        const controller = createMachineFixture({ ...fresh.machineTarget.machine, presenceProtocolVersion: 1,
            metadata: { host: 'Controller studio', platform: 'linux', happyCliVersion: '0.3.0',
                happyHomeDir: '/home/controller', homeDir: '/home/controller' } });
        storage.getState().applyMachines([controller], true, { sourceServerId: connection.serverId });
        screen = await renderScreen(<ListPresentationProvider value="page"><SubjectTriggersSection subject={{ kind: 'environment',
            environmentId: setupInput.environmentId, machineId }} subjectName="Production"
            controllerMachineId={machineId} deploymentSourceName="Application checkout"
            deploymentEnvironment={{ serverId: connection.serverId, projectSourceId: 'source-checkout',
                environmentId: setupInput.environmentId }} /></ListPresentationProvider>);
        await waitForHomeGovernance(() => expect(screen!.findByTestId('subject-triggers-starter:deploymentFailed')).not.toBeNull());
        const restorePopoverGlobals = withPopoverWebGlobals();
        try {
            await pressTestInstanceAsync(screen.findAllByType(Item)
                .find(row => row.props.testID === 'subject-triggers-starter:deploymentFailed'));
            await pressTestInstanceAsync(screen.findAllByType(RoundButton)
                .find(button => button.props.testID === 'workflow-builder-open-editor'));
        } finally {
            restorePopoverGlobals();
        }
        const route = vi.mocked(router.push).mock.calls.at(-1)?.[0];
        if (typeof route !== 'object' || route === null || !('params' in route)) throw new Error('Expected the ordinary sentence route');
        const seed = readWorkflowDefinitionDraftSeed(String(route.params?.definitionDraftSeedId), lifetime.scope);
        const eventSeed = seed?.incompleteTriggers?.pending[0]?.eventSeed;
        if (!eventSeed) throw new Error('Expected the source enrollment intent in the ordinary draft');
        const { eventRef } = eventSeed;
        expect.soft(seed).toMatchObject({ name: 'Production', initialView: 'sentence',
            incompleteTriggers: { pending: [{ deploymentEvent: { environment: {
                serverId: connection.serverId, projectSourceId: 'source-checkout', environmentId: setupInput.environmentId,
            }, filter: null } }] },
        });
        expect(eventSeed).toMatchObject({
            eventRef: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed, monitoringMachineId: machineId, setupInput,
        });
        function SentenceEventControl() {
            const [when, setWhen] = React.useState<React.ComponentProps<typeof WorkflowTriggerBlock>['when']>({
                kind: 'pluginEvent', value: null, eventRef,
            });
            return <WorkflowTriggerBlock testID="deployment-sentence" title="Production" when={when}
                enabled incomplete={when?.kind === 'pluginEvent' && when.value === null}
                startOptions={[]} onSelectStart={vi.fn()} onChangeWhen={setWhen} onRemove={vi.fn()}
                machineId="runtime-machine" serverId={connection.serverId} accountLifetime={lifetime}
                initialEventSeed={eventSeed} />;
        }
        await screen.update(<SentenceEventControl />);
        await press('deployment-sentence-configure-event');
        const editor = screen.findByType(PluginEventAutomationEditor);
        expect(editor.props.authoringMachineId).toBe(machineId);
        expect(editor.props.initialSetupSeed).toMatchObject({ eventRef: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed,
            monitoringMachineId: machineId, setupInput });
        if (!declared || !catalogEvent) {
            await waitForHomeGovernance(() => expect(screen!.findByType(InlinePluginEventEditor).props.model.eventCatalogStatus).toBe('ready'));
            const model = screen.findByType(InlinePluginEventEditor).props.model;
            expect.soft(model.watcherCandidates).toEqual([]);
            expect.soft(model.selectedWatcherOrigin).toBeNull();
            expect.soft(model.sourceStatus).toBe('unavailable');
            expect.soft(model.sourceFailure).toMatchObject({
                code: runtimeUnavailable ? 'plugin_runtime_capability_missing'
                    : catalogEvent ? 'event_observer_unavailable' : 'event_contribution_not_current', retryable: false,
                ...(runtimeUnavailable ? { reason: 'plugin_account_execution_unavailable' } : {}),
            });
            const detailsId = 'automation-event-source-unavailable.details';
            await expandDisclosureAsync(
                [...screen.findAllByTestId(detailsId), ...screen.findAllByTestId(`${detailsId}.header`)],
                detailsId,
            );
            expect(screen.getTextContent()).toContain(model.sourceFailure.code);
            expect(screen.getTextContent()).toContain(model.sourceFailure.reason);
            expect.soft(screen.getTextContent()).not.toContain('common.loading');
            expect(submitted).toEqual([]);
            return;
        }
        await waitForHomeGovernance(() => {
            const configure = screen!.findAllByType(HappierPressable)
                .find(row => row.props.testID === 'automation-event-configure-source');
            const model = screen!.findByType(InlinePluginEventEditor).props.model;
            expect(configure, JSON.stringify({ sourceStatus: model.sourceStatus, sourceFailure: model.sourceFailure,
                watcherCandidates: model.watcherCandidates, selectedWatcherOrigin: model.selectedWatcherOrigin })).toBeDefined();
            expect(configure?.props.disabled).toBe(false);
        });
        await press('automation-event-configure-source');
        // This declaration has no input hints: the canonical Action selector validates
        // its complete page-bound input and dispatches without an editable form.
        await waitForHomeGovernance(() => {
            const model = screen!.findAllByType(InlinePluginEventEditor)[0]?.props.model;
            expect(submitted, JSON.stringify({ requestedMethods, eventCatalogStatus: model?.eventCatalogStatus,
                sourceStatus: model?.sourceStatus, sourceFailure: model?.sourceFailure,
                selectedEvent: model?.selectedEvent?.event.identity, selectedWatcherOrigin: model?.selectedWatcherOrigin,
                watcherCandidates: model?.watcherCandidates, watcherFailures: model?.watcherFailures })).toEqual([setupInput]);
        });
        setupResponse.resolve();
        await waitForHomeGovernance(() => expect(screen!.findByType(InlinePluginEventEditor).props.model.createDraft).toBeTruthy());
        await press('automation-plugin-event-done');
        await waitForHomeGovernance(() => expect(screen!.findAllByType(PluginEventAutomationEditor)).toHaveLength(0));
        expect(screen.findByType(TriggerPluginEventRows).props.when).toMatchObject({ kind: 'pluginEvent', value: {
            eventRef: event.event.identity, sourceConfig: expect.objectContaining(setupInput),
            filter: null, maximumObservationAgeMs: null,
            observationTransport: expect.objectContaining({ kind: 'checkpointedPull',
                watcherMaterializationRef: expect.objectContaining({ machineId }) }),
        } });
        await press('deployment-sentence-configure-event');
        await waitForHomeGovernance(() => {
            const model = screen!.findAllByType(InlinePluginEventEditor)[0]?.props.model;
            expect(model?.createDraft, JSON.stringify({
                sourceStatus: model?.sourceStatus, sourceFailure: model?.sourceFailure,
                selectedEvent: model?.selectedEvent?.event.identity, watcherCandidates: model?.watcherCandidates,
            })).toBeTruthy();
        });
        // Editing the freshly configured source reuses it; it must not enroll another observer.
        expect(submitted).toEqual([setupInput]);
        await press('automation-plugin-event-done');
        expect(screen.findByType(TriggerPluginEventRows).props.when).toMatchObject({ kind: 'pluginEvent', value: {
            eventRef: event.event.identity, sourceConfig: expect.objectContaining(setupInput),
        } });
        const { renderHook } = await import('@/dev/testkit/hooks/renderHook');
        const { useWorkflowSentenceDraft } = await import('@/components/workflows/authoring/useWorkflowSentenceDraft');
        const { useWorkflowSessionBinding } = await import('@/components/workflows/editor/useWorkflowSessionBinding');
        if (!seed) throw new Error('Expected the Environment workflow seed');
        const close = vi.fn();
        const draft = await renderHook(() => {
            const draftSource = seed.incompleteTriggers?.pending[0];
            const sentence = useWorkflowSentenceDraft({ name: seed.name, project: seed.project,
                eventSeed: draftSource?.eventSeed, deploymentEvent: draftSource?.deploymentEvent,
                deploymentEnvironmentName: draftSource?.deploymentEnvironmentName, step: {
                kind: 'action', id: 'message', actionId: 'session.message.send', input: {
                    sessionId: { kind: 'literal', value: 'addressed-session' },
                    message: { kind: 'literal', value: 'Inspect the failed deployment.' },
                },
            } }, lifetime, close);
            useWorkflowSessionBinding({ context: { scope: lifetime.scope, draft: sentence.draftStore.get(), editable: true,
                whereMachineId: sentence.project?.machineId ?? null, candidates: [] }, onChange: sentence.onChange,
                whereName: null, machineName: id => id, draftActions: sentence.draftActions });
            return sentence;
        });
        try {
            await act(async () => { await draft.getCurrent().saveFromUi(); });
            expect(draft.getCurrent().failed).toBeNull();
            expect(close).toHaveBeenCalledOnce();
            expect(automations.creates).toHaveLength(1);
            const { listWorkflowTriggerPage } = await import('@/sync/domains/workflows/workflowTriggerActions');
            const page = await listWorkflowTriggerPage({ subject: { kind: 'environment',
                serverId: connection.serverId, environmentId: setupInput.environmentId } }, { accountLifetime: lifetime });
            expect(page.attached).toMatchObject([{
                automationId: automations.creates[0]?.automationId, relation: 'direct',
                summary: { kind: 'pluginEvent', eventRef: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed },
            }]);
        } finally {
            await draft.unmount();
        }
    } finally {
        setupResponse.resolve();
        await screen?.unmount();
        disposeProjection();
        clearDaemonMergedProjectionCacheForTests();
        await connection.dispose();
        disposeLoader();
    }
});

function healthSetupFixture(serverId = 'health-setup', serverIdentityId = 'srv_health_setup', native = false,
    contribution = { eventId: 'health-check-failed', actionId: 'health-check-failed/setup' }, authoredManifest: unknown = PLUGIN_MANIFEST,
    machineId = 'eadc2422-b42b-478d-97b1-af9b530d5f08', includeCheckNowAction = false,
    publication: Readonly<{ generation: number; occurrenceId: string; gitMaterializationId?: string }>
        = { generation: 1, occurrenceId: 'machine-services-current' }) {
    // Source publication admits authored bytes before they can become eligible Events.
    const admitted = ingestPluginManifestV2(authoredManifest);
    expect(admitted.ok, admitted.ok ? undefined : JSON.stringify(admitted.diagnostics)).toBe(true);
    if (!admitted.ok) throw new Error('Health manifest admission failed');
    const { id: pluginId, version } = admitted.manifest;
    // The daemon projects a package's name as resolved text, whatever form the manifest wrote it in.
    const displayName = resolvePluginLocalizedStringV2Text(admitted.manifest.displayName);
    const materializationRef = { machineId, pluginId, materializationId: publication.gitMaterializationId ?? 'machine-services-observer' };
    const sourceCustody = publication.gitMaterializationId
        ? { kind: 'managed', immutableGenerationId: 'git-generation', installSource: 'git' } as const
        : { kind: 'development', registeredRootId: 'machine-services-source' } as const;
    const origin = sourceCustody.kind === 'managed' ? { serverIdentityId, materializationRef }
        : { serverIdentityId, sourceRef: { machineId, pluginId, sourceCustody } };
    const { occurrenceId, generation } = publication;
    const action = admitted.manifest.contributes.actions?.find(row => row.id === contribution.actionId);
    const declaration = admitted.manifest.contributes.events?.find(row => row.id === contribution.eventId);
    if (!action || declaration?.kind !== 'event' || !declaration.automation) throw new Error('Missing health setup declaration');
    const setupRenderer = declaration.automation.source.setupSurface?.renderer;
    const inputHints = normalizePluginActionInputHintsV2(action.inputHints);
    const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
        event: { id: `${pluginId}/${declaration.id}`, identity: { pluginId, localId: declaration.id },
            occurrenceId, sourceCustody,
            title: typeof declaration.title === 'string' ? declaration.title : declaration.title.fallback,
            localizedPresentation: { title: declaration.title }, description: null,
            payloadSchema: declaration.payloadSchema, automation: declaration.automation },
        setupAction: { id: `${pluginId}/${action.id}`, identity: { pluginId, localId: action.id },
            occurrenceId, title: resolvePluginLocalizedStringV2Text(action.title), description: null,
            inputSchema: action.inputSchema, inputHints: inputHints ?? null },
        observationBinding: { executionOrigin: origin, materializationRef },
        ...(native && setupRenderer ? { setupSurface: {
            contribution: { pluginId, localId: declaration.id }, occurrenceId, projectionGeneration: generation,
            rendererChain: [{ pluginId, localId: setupRenderer }],
            selectedRenderer: { identity: { pluginId, localId: setupRenderer },
                renderer: { kind: 'reactNative', contributionId: setupRenderer },
                availability: { state: 'available', reason: 'compatible', diagnostics: [] } },
            executionOrigin: origin, resourceCapability: { readable: false, dynamic: false },
            contributorTargetedContributions: { target: { pluginId, occurrenceId, sourceCustody }, points: [] },
        } } : {}),
    });
    const checkNowAction = includeCheckNowAction
        ? admitted.manifest.contributes.actions?.find(candidate => candidate.id === HEALTH_CHECK_NOW_ACTION_ID)
        : undefined;
    if (includeCheckNowAction && !checkNowAction) throw new Error('Missing the Machine Services Check now Action');
    const projectedActions = checkNowAction ? [action, checkNowAction] : [action];
    const projection = PluginProjectionV2Schema.parse({ v: 2, generation,
        installedPackagesById: { [pluginId]: { id: pluginId, displayName,
            version, enabled: true, source: { kind: 'path', locator: `/sources/${pluginId}` },
            occurrenceId, sourceCustody, executionOrigin: origin } },
        actionsById: Object.fromEntries(projectedActions.map(action => [
            `${pluginId}/${action.id}`, {
                id: action.id, pluginId, occurrenceId, title: action.title, execution: action.execution,
                scopes: action.scopes, surfaces: action.surfaces, inputHints: normalizePluginActionInputHintsV2(action.inputHints),
                dangerLevel: action.dangerLevel, available: true, placementBindings: [], priority: 0,
            },
        ])),
    });
    const inputs = publishDaemonMergedProjectionInputs({ projection, automationEligibleEvents: [event] });
    const source = { origin, occurrenceId, version, serverId };
    const fresh: FreshPluginMachineExecutionOriginV1 = { origin, source,
        machineTarget: { kind: 'resolved', target: { serverIdentityId, machineId }, serverId,
            profile: { id: serverId, name: 'Health setup', serverUrl: 'https://health.test', serverIdentityId,
                createdAt: 1, updatedAt: 1, lastUsedAt: 1 }, machine: createMachineFixture({ id: machineId }) },
    };
    return { inputs, projection, event, fresh, source, machineId, pluginId, checkNowAction };
}

it.each([
    ['machine-online', 'watched-machine'],
    ['machine-online', undefined],
    ['machine-offline', 'watched-machine'],
    ['machine-offline', undefined],
] as const)('configures %s on the selected watcher Home (target %s)', async (eventId, machineId) => {
    const actionId = `${eventId}/setup`;
    const watcherProfileId = 'watcher-home';
    const watcherHomeIdentityId = 'srv_watcher_home';
    const { inputs, event, fresh } = healthSetupFixture(watcherProfileId, watcherHomeIdentityId, false, { eventId, actionId });
    rpc.respond = request => request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ
        ? { ok: true, inputSchema: event.setupAction.inputSchema } : undefined;
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: plugin });
    const unexpectedActionCall = (): never => { throw new Error('Unexpected host Action call in Machine presence setup'); };
    const execute = async (id: string, input: unknown): Promise<PluginActionResultById['machines.presence.read']> => {
        if (id !== 'machines.presence.read') return unexpectedActionCall();
        if (machineId === undefined) throw new Error('Expected the watched Machine for confirmed setup');
        expect(input).toEqual({ serverId: watcherHomeIdentityId, machineId });
        return { kind: 'present', machineId, transitions: { v: 1, revision: 7,
            offline: { revision: 7, occurredAt: 1000 }, online: null }, occurrences: [] };
    };
    let presentForm: (form: SetupForm) => void = () => {};
    const presented = new Promise<SetupForm>(resolve => { presentForm = resolve; });
    const setup = configurePluginEventAutomationSetup({ eligibleEvent: event, observationTransport: 'checkpointedPull',
        filter: null, maximumObservationAgeMs: null, resolveExecutionOrigin: () => fresh,
        accountLifetime: { scope: { serverId: watcherProfileId, accountId: 'presence-account' }, isCurrent: () => true,
            onRetire: () => ({ dispose() {} }) },
        loadCurrentProjection: async () => inputs, present: ({ form }) => presentForm(form),
        dispatch: async ({ input, contributedAction }) => {
            expect(contributedAction).toEqual({ serverId: watcherProfileId, machineId: fresh.machineTarget.target.machineId });
            if (input === undefined) throw new Error('Expected the setup Action input');
            return { ok: true, result: await kit.invokeAction(actionId, input, {
                surface: 'ui', services: { actions: {
                    // This host boundary handles one Action from the SDK's overloaded execute method.
                    execute: execute as ActionsService['execute'],
                    observe: unexpectedActionCall, executeAdmittedTargetedOperation: unexpectedActionCall,
                    observeAdmittedTargetedOperation: unexpectedActionCall, executeWithExecutionOrigin: unexpectedActionCall,
                    executeAdmittedTargetedOperationWithExecutionOrigin: unexpectedActionCall,
                } },
            }) };
        },
    });
    const form = await Promise.race([presented, setup.then(() => null)]);
    try {
        expect(form).not.toBeNull();
        if (!form) return;
        expect(form.getInput()).toEqual({ v: 1, serverId: watcherProfileId });
        expect(form.getFields()).toEqual(expect.arrayContaining([
            expect.objectContaining({ path: 'serverId', required: true }),
            expect.objectContaining({ path: 'machineId', widget: 'select', inputType: { hostType: 'machine', field: 'machineId' } }),
        ]));
        if (machineId !== undefined) form.replaceInput({ ...form.getInput(), machineId });
        expect(await form.submit()).toMatchObject({ kind: 'settled', outcome: { ok: true } });
        expect(await setup).toMatchObject({ kind: 'configured', trigger: { sourceConfig: {
            v: 1, serverId: watcherHomeIdentityId, ...(machineId ? { machineId } : {}), afterRevision: machineId ? 7 : 0,
        } } });
    } finally { form?.cancel(); await setup; await kit.dispose(); }
});

it('enrolls a placed Machine online source when the person saves the sentence', async () => {
    const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
    const { WorkflowSentenceBuilder } = await import('@/components/workflows/sentence/WorkflowSentenceBuilder');
    const { createAuthoringMemoryHttpBoundary } = await import('@/dev/testkit/mocks/authoringMemoryHttp');
    const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const { createWorkflowAutomationHttpBoundary } = await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { storage } = await import('@/sync/domains/state/storage');
    const disposeLoader = await installRealActionExecutorModuleLoader();
    const accountId = 'machine-online-sentence';
    const serverIdentityId = 'srv_machine_online_sentence';
    const http = createHomeHubArtifactHttpBoundary(accountId);
    const automations = createWorkflowAutomationHttpBoundary();
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
    const memory = createAuthoringMemoryHttpBoundary();
    const connection = await restoreServerAccountForTest({
        serverUrl: 'https://machine-online-sentence.test', serverIdentityId, accountId,
        configureSocket: configureConnectedServerSocketBoundary,
        request: async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') {
                return Response.json(createRootLayoutFeaturesResponse());
            }
            return await automations.handle(url, init) ?? await memory.handle(url, init)
                ?? await artifacts.handle(url.pathname + url.search, init) ?? await http.request(input, init);
        },
    });
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (!accountLifetime) throw new Error('Expected the sentence Account');

    const { event, projection, machineId, fresh } = healthSetupFixture(connection.serverId, serverIdentityId, false, {
        eventId: 'machine-online', actionId: 'machine-online/setup',
    });
    rpc.respond = request => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return { protocolVersion: 1, projection, automationEligibleEvents: [event] };
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
            return { ok: true, inputSchema: event.setupAction.inputSchema };
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
            const input = Reflect.get(Object(request.payload), 'input');
            expect(input).toEqual({ v: 1, serverId: accountLifetime.scope.serverId, machineId });
            return { ok: true, result: { v: 1, sourceInstanceId: 'presence:online-source', sourceContractVersion: 1,
                sourceConfig: { ...input, afterRevision: 7 }, displayLabel: 'Selected Machine' } };
        }
        return undefined;
    };
    const close = vi.fn();
    const { Dimensions } = await import('react-native');
    const viewport = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1200, height: 800, scale: 1, fontScale: 1 });
    const restorePopover = withPopoverWebGlobals();
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        await publishMachineInventoryForTest(accountLifetime.scope, [{ ...fresh.machineTarget.machine, activeAt: Date.now() }]);
        screen = await renderScreen(<WorkflowSentenceBuilder
            anchorRef={React.createRef<React.ComponentRef<typeof import('react-native').View>>()}
            intent={{
                name: 'A computer comes online',
                nativeEvent: { key: 'online', kind: 'machine', machineId, event: 'online', sourceRevision: 1, occurredAt: 1, coverage: 'live' },
                project: { machineId, directory: '/repo' },
                step: { kind: 'action', id: 'list-machines', actionId: 'machines.list', input: {} },
            }}
            accountLifetime={accountLifetime} onRequestClose={close}
        />);
        await pressTestInstanceAsync(screen.findAllByType(RoundButton)
            .find(button => button.props.testID === 'workflow-builder-save'), 'workflow-builder-save');
        await waitForHomeGovernance(() => {
            expect(automations.creates, screen!.getTextContent()).toHaveLength(1);
            expect(close).toHaveBeenCalledOnce();
        });
        expect(automations.creates[0]).toMatchObject({ triggers: [{ trigger: {
            kind: 'pluginEvent', eventRef: event.event.identity,
            subject: { kind: 'machine', machineId },
            sourceInstanceId: 'presence:online-source',
            sourceConfig: { machineId, afterRevision: 7 },
        } }] });
    } finally {
        await screen?.unmount();
        restorePopover();
        viewport.mockRestore();
        await connection.dispose();
        disposeLoader();
    }
});

describe('health authoring from an Environment or Machine service', () => {
it.each([
    { label: 'Environment Settings Add check', starter: 'environmentSettingsAddCheck', triggerSubject: { kind: 'environment', environmentId: 'environment-production', machineId: 'deployment-machine' },
        subject: { kind: 'environment', environmentId: 'environment-production' } },
    { label: 'Environment Investigate when health fails', starter: 'healthFailed', triggerSubject: { kind: 'environment', environmentId: 'environment-production', machineId: 'deployment-machine' },
        subject: { kind: 'environment', environmentId: 'environment-production' } },
    { label: 'Machine-service Investigate when health fails', starter: 'healthFailed', triggerSubject: { kind: 'service', machineId: 'service-machine', serviceId: 'service-production' },
        subject: { kind: 'machineService', machineId: 'service-machine', serviceId: 'service-production' } },
    // Add a check opens the New trigger editor straight at the service's bound Health form (O-MACH 11-07).
    { label: 'Machine-service Add a check', starter: 'addCheck', triggerSubject: { kind: 'service', machineId: 'service-machine', serviceId: 'service-production' },
        subject: { kind: 'machineService', machineId: 'service-machine', serviceId: 'service-production' } },
] as const)('$label through the rendered Event editor', async ({ starter, triggerSubject, subject }) => {
    const { SubjectTriggersSection } = await import('@/components/workflows/triggers/SubjectTriggersSection');
    const { Item } = await import('@/components/ui/lists/Item');
    const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
    const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
    const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
    const { PluginEventAutomationEditor } = await import('./PluginEventAutomationEditor');
    const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const disposeLoader = await installRealActionExecutorModuleLoader();
    const accountId = `health-${triggerSubject.kind}-starter`;
    const serverIdentityId = `srv_health_${triggerSubject.kind}_starter`;
    const http = createHomeHubArtifactHttpBoundary(accountId);
    // The Account's empty trigger list is a genuine Home HTTP boundary.
    const connection = await restoreServerAccountForTest({ serverUrl: `https://health-${triggerSubject.kind}-starter.test`,
        serverIdentityId, accountId, request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v3/automations/query' && 'subject' in JSON.parse(String(init?.body))) {
                return Response.json({ automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0 });
            }
            if (path === '/v3/automations' || path === '/v3/automations/query') return Response.json({ automations: [], nextCursor: null });
            return http.request(input, init);
        } });
    const { storage } = await import('@/sync/domains/state/storage');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { loadDaemonMergedProjectionInputs, clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (!accountLifetime) throw new Error('Expected Environment starter Account');
    const listen = starter === 'healthFailed';
    const contribution = listen
        ? { eventId: HEALTH_CHECK_EVENT_REFS_V1.failed.localId, actionId: 'health-check-failed/setup' }
        : { eventId: HEALTH_CHECK_EVENT_REFS_V1.status.localId, actionId: 'health/setup' };
    const { machineId, pluginId, event, fresh, projection } = healthSetupFixture(connection.serverId, serverIdentityId, !listen, contribution);
    const nativeSourceInstanceId = createHealthCheckSourceInstanceIdV1(subject);
    const submitted: unknown[] = [];
    rpc.respond = request => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)
            return { protocolVersion: 1, projection, automationEligibleEvents: [event] };
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ)
            return { ok: true, inputSchema: event.setupAction.inputSchema };
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
            if (listen) {
                const input = Reflect.get(Object(request.payload), 'input');
                const sourceConfig = SavedHealthTransitionSourceV1Schema.parse({ ...Object(input), observingSince: 1 });
                submitted.push(input);
                return { ok: true, result: { v: 1, sourceContractVersion: 1, sourceConfig,
                    sourceInstanceId: createSavedHealthTransitionSourceInstanceIdV1(contribution.eventId, sourceConfig),
                    displayLabel: 'Saved health checks' } };
            }
            const input = HealthCheckSetupInputV1ProtocolSchema.parse(Reflect.get(Object(request.payload), 'input'));
            submitted.push(input);
            return { ok: true, result: { v: 1, sourceInstanceId: 'health-environment-production', sourceContractVersion: 1,
                sourceConfig: input, displayLabel: 'Production health' } };
        }
        return undefined;
    };
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    let mounted: PluginUiTestkit | undefined;
    let setup: ReturnType<typeof configurePluginEventAutomationSetup> | undefined;
    let retireController: (() => void) | undefined;
    const operation = new AbortController();
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        // Prove the empty Home read is admitted before testing the rendered starter handoff.
        const { listWorkflowTriggerSets } = await import('@/sync/domains/workflows/workflowTriggerActions');
        expect(await listWorkflowTriggerSets({ scope: 'account_inline' })).toEqual([]);
        // With no computer online, Add check opens the check this Home runs itself instead.
        storage.getState().applyMachines([{ ...fresh.machineTarget.machine, activeAt: Date.now() }], true, { sourceServerId: connection.serverId });
        // This Home has listed its Machines, so Add check knows which computer can run the check.
        storage.getState().markMachineListSettled(connection.serverId);
        const subjectPageProps = { subject: triggerSubject, subjectName: 'Production',
            ...(triggerSubject.kind === 'environment' ? { controllerMachineId: machineId,
                deploymentEnvironment: { serverId: connection.serverId, projectSourceId: 'source-production', environmentId: triggerSubject.environmentId } } : {}) };
        if (starter === 'environmentSettingsAddCheck') {
            const { DeploymentEnvironmentSettingsPanel } = await import('@/components/projects/deployments/DeploymentEnvironmentSettingsPanel');
            const { SectionActionButton } = await import('@/components/ui/lists/SectionActionButton');
            const { createDeploymentReadControllerV1, selectDeploymentRuntimeTargetLinkV1 } = await import('@happier-dev/deployments');
            const { createDeploymentEnvironmentDetailV1 } = await import('@happier-dev/deployments/testing/v1');
            const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
            const { createDeploymentReadTransport } = await import('@/components/projects/deployments/deploymentReadTransport');
            const { createDeploymentActions } = await import('@/components/projects/deployments/deploymentActions');
            const { ItemList } = await import('@/components/ui/lists/ItemList');
            const controller = createDeploymentReadControllerV1({ scope: { ...accountLifetime.scope, projectSourceId: 'source-production' },
                transport: createDeploymentReadTransport(accountLifetime) });
            retireController = () => controller.retire();
            const stored = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({
                serverId: connection.serverId, id: triggerSubject.environmentId, controllerMachineId: machineId,
                projectSourceId: 'source-production',
            }) });
            const detail = { ...stored, runtimeTargetLink: selectDeploymentRuntimeTargetLinkV1(stored), builtInUrls: null,
                memberVersions: {}, secretRevisions: [] };
            screen = await renderScreen(<ItemList><DeploymentEnvironmentSettingsPanel detail={detail} controller={controller}
                definitionDocument={{ changed: false, document: detail.content.definition.kind === 'stored' ? detail.content.definition.document : '', change: () => {} }}
                lifetime={accountLifetime} demand={{ mounted: false, visible: false, focused: false }}
                machineName={id => id} environmentTitle={() => null}
                editing={{ actions: createDeploymentActions(accountLifetime, 'source-production'), serverId: connection.serverId,
                    review: { pendingId: null, request: () => {}, open: () => {} }, onChanged: () => {} }} /></ItemList>);
            await pressTestInstanceAsync(screen.findAllByType(SectionActionButton)
                .find(row => row.props.testID === 'project-deployments.environment.settings.checks-alerts.add'));
        } else {
            screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active><ListPresentationProvider value="page">
                <SubjectTriggersSection {...subjectPageProps} />
            </ListPresentationProvider></PluginSurfaceFocusEligibilityProvider>);
            await waitForHomeGovernance(() => expect(screen!.findByTestId(`subject-triggers-starter:${starter}`), screen!.getTextContent()).not.toBeNull());
            const restorePopoverGlobals = withPopoverWebGlobals();
            try {
                await pressTestInstanceAsync(screen.findAllByType(Item).find(row => row.props.testID === `subject-triggers-starter:${starter}`));
                if (listen) await pressTestInstanceAsync(screen.findAllByType(RoundButton)
                    .find(button => button.props.testID === 'workflow-builder-open-editor'));
            } finally {
                restorePopoverGlobals();
            }
        }
        if (starter === 'healthFailed') {
            const { router } = await import('expo-router');
            const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
            const { WorkflowTriggerBlock } = await import('@/components/workflows/triggers/WorkflowTriggerBlock');
            const route = vi.mocked(router.push).mock.calls.at(-1)?.[0];
            if (typeof route !== 'object' || route === null || !('params' in route)) throw new Error('Expected the ordinary Health sentence route');
            const seed = readWorkflowDefinitionDraftSeed(String(route.params?.definitionDraftSeedId), accountLifetime.scope);
            const eventSeed = seed?.incompleteTriggers?.pending[0]?.eventSeed;
            if (!eventSeed) throw new Error('Expected the retained Health source enrollment intent');
            await screen.update(<WorkflowTriggerBlock testID="health-sentence" title="Health" enabled incomplete
                when={{ kind: 'pluginEvent', value: null, eventRef: eventSeed.eventRef }}
                startOptions={[]} onSelectStart={vi.fn()} onChangeWhen={vi.fn()} onRemove={vi.fn()}
                machineId={triggerSubject.machineId} serverId={connection.serverId} accountLifetime={accountLifetime}
                initialEventSeed={eventSeed} />);
            await pressTestInstanceAsync(screen.findAllByType(HappierPressable)
                .find(button => button.props.testID === 'health-sentence-configure-event'));
        }
        // Add check first reads whether this subject already has one.
        await waitForHomeGovernance(() => expect(screen!.findAllByType(PluginEventAutomationEditor), screen!.getTextContent()).toHaveLength(1));
        const editor = screen.findByType(PluginEventAutomationEditor);
        // Settings → Add check hosts the one native Add check surface (R10-D1); the starters keep the workflow editor's seed.
        const initialSetupSeed: React.ComponentProps<typeof PluginEventAutomationEditor>['initialSetupSeed'] =
            editor.props.newSourceSetup?.seed ?? editor.props.initialSetupSeed;
        expect(initialSetupSeed?.eventRef).toEqual(event.event.identity);
        if (listen) {
            const selection = { v: 1, serverId: accountLifetime.scope.serverId, nativeSourceInstanceId };
            expect(initialSetupSeed?.setupInput).toEqual(selection);
            expect(initialSetupSeed?.sourceInstanceId).toBeUndefined();
            setup = configurePluginEventAutomationSetup({ eligibleEvent: event, initialSetupSeed, observationTransport: 'checkpointedPull',
                filter: null, maximumObservationAgeMs: null, accountLifetime, signal: operation.signal,
                resolveExecutionOrigin: () => fresh,
                loadCurrentProjection: target => loadDaemonMergedProjectionInputs({ ...target, accountLifetime, sections: 'complete' }),
                present: ({ form }) => { void form.submit().then(result => {
                    if (result.kind !== 'settled') form.cancel();
                }); },
            });
            const result = await setup;
            expect({ result, submitted }).toMatchObject({ result: { kind: 'configured' }, submitted: [selection] });
            if (triggerSubject.kind === 'environment') {
                setup = configurePluginEventAutomationSetup({ eligibleEvent: event, observationTransport: 'checkpointedPull',
                    initialSetupSeed: { eventRef: event.event.identity, setupInput: { v: 1, serverId: selection.serverId } },
                    filter: null, maximumObservationAgeMs: null, accountLifetime, signal: operation.signal,
                    resolveExecutionOrigin: () => fresh,
                    loadCurrentProjection: target => loadDaemonMergedProjectionInputs({ ...target, accountLifetime, sections: 'complete' }),
                    present: ({ form, onSubmitOptions }) => {
                        form.replaceInput(selection);
                        onSubmitOptions?.(path => path === 'nativeSourceInstanceId'
                            ? { value: nativeSourceInstanceId, label: 'HTTP · Production' } : undefined);
                        void form.submit().then(submission => {
                            if (submission.kind !== 'settled' || !submission.outcome.ok) form.cancel();
                        });
                    },
                });
                expect(await setup).toMatchObject({ kind: 'configured', draft: { draft: { source: { displayLabel: 'HTTP · Production' } } },
                    trigger: { displayLabel: 'HTTP · Production' } });
            }
            return;
        }
        // The native surface adapter is the UI platform boundary; source selection, schema,
        // ephemeral settlement and the contributed Action dispatch all remain canonical.
        let presented!: () => void;
        const surfaceReady = new Promise<void>(resolve => { presented = resolve; });
        setup = configurePluginEventAutomationSetup({ eligibleEvent: event, initialSetupSeed, observationTransport: 'checkpointedPull',
            filter: null, maximumObservationAgeMs: null, accountLifetime, signal: operation.signal,
            resolveExecutionOrigin: () => fresh,
            loadCurrentProjection: target => loadDaemonMergedProjectionInputs({ ...target, accountLifetime, sections: 'complete' }),
            present: () => { throw new Error('Health starter must open its native form'); },
            presentSetupSurface: async params => new Promise((resolve, reject) => {
                let settled = false;
                params.signal?.addEventListener('abort', () => resolve({ kind: 'cancelled' }), { once: true });
                const binding = createPluginEventAutomationSetupSurfaceBinding({ isSettled: () => settled,
                    settle: value => { settled = true; resolve(value); } });
                const handler = binding.createMountedHostApiHandlers?.({ isCurrent: accountLifetime.isCurrent })?.handlers.settleEphemeralInput;
                if (!handler) throw new Error('Expected canonical ephemeral input handler');
                void (async () => {
                    const surfaceContext = createSurfaceContextFixture();
                    await act(async () => { mounted = await createPluginUiTestkit({ surface: renderSurface,
                        adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
                        identity: { instanceId: 'environment-health', mountNonce: 'environment-health-mount' },
                        authorPlugin: { id: pluginId, version: PLUGIN_MANIFEST.version }, surfaceContext, launchInput: params.launchInput,
                        handlers: { executeAction: previewHealthSetup, settleEphemeralInput: async ({ settlement }) => {
                            expect(await handler(PluginUiHostApiRequestEnvelopeV1Schema.parse({ version: 1, requestId: 'environment-health-settle',
                                surface: { pluginId, contributionId: event.event.identity.localId, surfaceId: 'environment-health',
                                    platform: surfaceContext.platform, channel: 'development' }, method: 'settleEphemeralInput', payload: settlement }))).toBeNull();
                        } },
                    }); });
                    presented();
                })().catch(reject);
            }),
        });
        await Promise.race([surfaceReady, setup.then(outcome => { throw new Error(`Health form did not open: ${JSON.stringify(outcome)}`); })]);
        expect(await mounted!.getByRole('textbox', { label: 'Endpoint' })).toBeDefined();
        expect(initialSetupSeed).toMatchObject({ eventRef: event.event.identity, setupInput: { v: 1, subject } });
        if (triggerSubject.kind === 'environment') {
            // The Environment controller owns this guided watcher placement, not its runtime Machine.
            expect(editor.props.authoringMachineId).toBe(machineId);
            expect(initialSetupSeed).toHaveProperty('monitoringMachineId', machineId);
        } else {
            expect(editor.props.authoringMachineId).toBe(triggerSubject.machineId);
            expect(initialSetupSeed).not.toHaveProperty('monitoringMachineId');
        }
        const field = document.querySelector('input[aria-label="Endpoint"]');
        if (!(field instanceof HTMLInputElement)) throw new Error('Expected native Health Endpoint field');
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        if (!setValue) throw new Error('Expected browser input value setter');
        await act(async () => { setValue.call(field, 'https://production.example.test/health'); field.dispatchEvent(new Event('input', { bubbles: true })); });
        const add = await mounted!.getByRole('button', { name: 'Add check' });
        expect(add.state?.disabled ?? false).toBe(false);
        await act(async () => { await mounted!.press(add); });
        expect((await setup).kind).toBe('configured');
        expect(submitted).toEqual([expect.objectContaining({ subject, checks: [expect.objectContaining({
            config: { endpoint: 'https://production.example.test/health', expectStatus: 200 } })] })]);
    } finally {
        operation.abort();
        await setup;
        await mounted?.dispose();
        await screen?.unmount();
        retireController?.();
        clearDaemonMergedProjectionCacheForTests();
        await connection.dispose();
        disposeLoader();
    }
});
});

it('admits the machine-services Health Event, offers its installation as a watcher and opens an editable Configure source form', async () => {
    const { inputs, event, fresh, source, machineId, pluginId } = healthSetupFixture(undefined, undefined, false, {
        eventId: HEALTH_CHECK_EVENT_REFS_V1.status.localId, actionId: 'health/setup',
    });
    expect(inputs.automationEligibleEvents?.find(candidate => candidate.event.id === event.event.id)).toEqual(event);
    expect(readPluginEventAutomationWatcherFailure({ source,
        releaseContent: 'matched', validation: { kind: 'admitted' } }, event)).toBeNull();
    let presentForm: (form: SetupForm | null) => void = () => {};
    const presented = new Promise<SetupForm | null>(resolve => { presentForm = resolve; });
    // The daemon adds the default investigation mode when it saves the source.
    const dispatch = vi.fn<PluginContributedActionDispatch>(async ({ input }) => {
        const draft = HealthCheckSetupInputV1ProtocolSchema.parse(input);
        return {
            ok: true,
            result: {
                v: 1,
                sourceInstanceId: createHealthCheckSourceInstanceIdV1(draft.subject),
                sourceContractVersion: 1,
                sourceConfig: { ...draft, investigation: { mode: 'inbox' } },
                displayLabel: 'Saved health checks',
            },
        };
    });
    const setup = configurePluginEventAutomationSetup({ eligibleEvent: event, observationTransport: 'checkpointedPull',
        filter: null, maximumObservationAgeMs: null, resolveExecutionOrigin: () => fresh,
        accountLifetime: { scope: { serverId: source.serverId, accountId: 'health-account' }, isCurrent: () => true,
            onRetire: () => ({ dispose() {} }) },
        loadCurrentProjection: async () => inputs, present: ({ form }) => presentForm(form), dispatch });
    const form = await Promise.race([presented, setup.then(() => null)]);
    expect(form, 'Health setup must collect its required operands before dispatch').not.toBeNull();
    if (!form) return;
    try {
        const screen = await renderScreen(<ActionInputFormModal form={form} onClose={() => {}} />);
        expect(form.getFields().map(field => field.path)).toEqual(['subject', 'checks']);
        const controls = () => screen.findAllByType(TextInput);
        expect(controls()).toHaveLength(2);
        expect(dispatch).not.toHaveBeenCalled();
        const subject = { kind: 'machineService', machineId, serviceId: 'systemd:qa-health' };
        const checks = [{ checkId: 'tcp', kind: { pluginId, localId: 'tcp' }, binding: { kind: 'healthCheck' },
            config: { host: '127.0.0.1', port: 8080 }, periodMs: 300000, consecutiveFailuresBeforeAlerting: 1 }];
        await act(async () => { changeTextTestInstance(controls()[0], JSON.stringify(subject)); });
        await act(async () => { changeTextTestInstance(controls()[1], JSON.stringify(checks)); });
        const setupInput = { v: 1, subject, checks };
        expect(form.getInput()).toEqual(setupInput);
        await act(async () => {
            expect(await form.submit()).toMatchObject({ kind: 'settled', outcome: { ok: true } });
        });
        expect(await setup).toMatchObject({ kind: 'configured' });
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ action: event.setupAction.identity, input: setupInput }));
    } finally { form.cancel(); await setup; }
});

it.each([
    { result: 'configured', reopen: false, editAddress: false },
    { result: 'configured', reopen: true, editAddress: false },
    { result: 'configured', reopen: true, editAddress: true },
    { result: 'refused', reopen: false, editAddress: false },
] as const)('submits the native Health setup through the real store and Action dispatcher ($result, reopen=$reopen, editAddress=$editAddress)', async ({ result, reopen, editAddress }) => {
    const fixtureName = editAddress ? 'edit-address' : result;
    const accountId = `health-native-${fixtureName}`;
    const http = createHomeHubArtifactHttpBoundary(accountId);
    const connection = await restoreServerAccountForTest({ serverUrl: `https://health-${fixtureName}.test`,
        serverIdentityId: `srv_health_${fixtureName}`, accountId, request: http.request });
    const { storage } = await import('@/sync/domains/state/storage');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { loadDaemonMergedProjectionInputs, clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (!accountLifetime) throw new Error('Expected restored Health Account lifetime');
    const fixture = healthSetupFixture(connection.serverId, `srv_health_${fixtureName}`, true, {
        eventId: HEALTH_CHECK_EVENT_REFS_V1.status.localId, actionId: 'health/setup',
    });
    const { machineId, pluginId, event, fresh, projection } = fixture;
    const subject = { kind: 'machineService' as const, machineId: 'service-machine', serviceId: 'systemd:qa-health' };
    const existing = HealthCheckSetupInputV1ProtocolSchema.parse({ v: 1, subject, checks: [{ checkId: 'http',
        kind: { pluginId, localId: 'http' }, binding: { kind: 'healthCheck' },
        config: { endpoint: 'https://existing-health.test', expectStatus: 200 }, periodMs: 300000,
        consecutiveFailuresBeforeAlerting: 1 }, {
        checkId: 'queue-dns', kind: { pluginId, localId: 'dns' }, binding: { kind: 'healthCheck' },
        config: { hostname: 'queue.example.test', recordType: 'MX', expectedAnswer: 'outbound.example.test' }, periodMs: 900000,
        consecutiveFailuresBeforeAlerting: 5 }] });
    const submitted: unknown[] = [];
    const settlementErrors: unknown[] = [];
    const remediation = { kind: 'openSettings' as const, path: '/settings/machines' };
    rpc.respond = request => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return { protocolVersion: 1, projection, automationEligibleEvents: [event] };
        }
        if (request.method !== RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) return undefined;
        if (typeof request.payload !== 'object' || request.payload === null || !('input' in request.payload)) {
            throw new Error('Expected Action input at daemon transport');
        }
        const input = HealthCheckSetupInputV1ProtocolSchema.parse(request.payload.input);
        submitted.push(input);
        return result === 'configured'
            ? { ok: true, result: { v: 1, sourceInstanceId: 'health-native-source', sourceContractVersion: 1,
                sourceConfig: input, displayLabel: 'Saved health checks' } }
            : { ok: false, code: 'health_check_loopback_refused', retryable: false, remediation };
    };
    let surfaceReady!: () => void;
    let surfaceFailed!: (error: unknown) => void;
    const presented = new Promise<void>((resolve, reject) => {
        surfaceReady = resolve;
        surfaceFailed = reject;
    });
    let mounted: PluginUiTestkit | undefined;
    const operation = new AbortController();
    let setup: ReturnType<typeof configurePluginEventAutomationSetup> | undefined;
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        storage.getState().applyMachines([fresh.machineTarget.machine], true, { sourceServerId: connection.serverId });
        setup = configurePluginEventAutomationSetup({ eligibleEvent: event, observationTransport: 'checkpointedPull',
            ...(reopen
                ? { initialSource: { v: 1 as const, sourceInstanceId: 'health-native-source', sourceContractVersion: 1,
                    sourceConfig: existing, displayLabel: 'Saved health checks' } }
                : { initialSetupSeed: { eventRef: event.event.identity, monitoringMachineId: machineId, setupInput: existing } }),
            ...(editAddress ? { savedSourceRendererInput: { selectedCheckId: 'http' } } : {}),
            filter: null, maximumObservationAgeMs: null, accountLifetime, signal: operation.signal,
            resolveExecutionOrigin: () => fresh,
            loadCurrentProjection: target => loadDaemonMergedProjectionInputs({ ...target, accountLifetime, sections: 'complete' }),
            present: ({ form }) => {
                void renderScreen(<ActionInputFormModal form={form} onClose={() => form.cancel()} />).then(() => surfaceReady(), surfaceFailed);
            },
            presentSetupSurface: async params => new Promise((resolve, reject) => {
                let settled = false;
                params.signal?.addEventListener('abort', () => resolve({ kind: 'cancelled' }), { once: true });
                const binding = createPluginEventAutomationSetupSurfaceBinding({ isSettled: () => settled,
                    settle: value => { settled = true; resolve(value); } });
                const handler = binding.createMountedHostApiHandlers?.({ isCurrent: accountLifetime.isCurrent })?.handlers.settleEphemeralInput;
                if (!handler) throw new Error('Expected canonical ephemeral settlement handler');
                void (async () => {
                    const surfaceContext = createSurfaceContextFixture({ mount: { kind: 'embedded', role: 'ephemeralInput', presentation: 'content' },
                        target: { kind: 'app' }, accountEncryptionMode: 'plain' });
                    await act(async () => { mounted = await createPluginUiTestkit({ surface: renderSurface,
                        adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
                        identity: { instanceId: 'health-setup-native', mountNonce: 'health-setup-native-mount' },
                        authorPlugin: { id: pluginId, version: PLUGIN_MANIFEST.version }, launchInput: params.launchInput,
                        surfaceContext,
                        handlers: { executeAction: previewHealthSetup, settleEphemeralInput: async ({ settlement }) => {
                            try {
                                const response = await handler(PluginUiHostApiRequestEnvelopeV1Schema.parse({
                                    version: 1, requestId: 'health-native-settle', surface: {
                                        pluginId, contributionId: event.event.identity.localId,
                                        surfaceId: 'health-setup-native', platform: surfaceContext.platform, channel: 'development',
                                    },
                                    method: 'settleEphemeralInput', payload: settlement,
                                }));
                                expect(response).toBeNull();
                            } catch (error) { settlementErrors.push(error); throw error; }
                        } },
                    }); });
                    surfaceReady();
                })().catch(error => { surfaceFailed(error); reject(error); });
            }),
        });
        await Promise.race([presented, setup.then(outcome => {
            throw new Error(`Native surface did not open: ${JSON.stringify(outcome)}`);
        })]);
        expect(document.querySelector('input[aria-label="Endpoint"]')).not.toBeNull();
        expect(document.querySelector('[data-testid="health-setup-form"]')).not.toBeNull();
        if (!mounted) throw new Error('Expected canonical Health renderer mount');
        const changeEndpoint = async (value: string) => {
            const field = document.querySelector('input[aria-label="Endpoint"]');
            if (!(field instanceof HTMLInputElement)) throw new Error('Expected typed Health Endpoint field');
            const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
            if (!setValue) throw new Error('Expected browser input value setter');
            await act(async () => { setValue.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })); });
        };
        if (editAddress) expect(document.querySelector<HTMLInputElement>('input[aria-label="Endpoint"]')?.value)
            .toBe('https://existing-health.test');
        const submitLabel = editAddress ? 'Save changes' : 'Add check';
        expect(submitted).toEqual([]);
        await changeEndpoint('http://127.0.0.1:8080');
        expect(document.querySelector('[data-testid="health-setup-loopback-refused"]')).not.toBeNull();
        expect((await mounted.getByRole('button', { name: submitLabel })).state?.disabled).toBe(true);
        expect(submitted).toEqual([]);
        await changeEndpoint('https://added-health.test');
        expect(document.querySelector('[data-testid="health-setup-loopback-refused"]')).toBeNull();
        expect((await mounted.getByRole('button', { name: submitLabel })).state?.disabled ?? false).toBe(false);
        await act(async () => { await mounted!.press(await mounted!.getByRole('button', { name: submitLabel })); });
        expect(settlementErrors).toEqual([]);
        await Promise.race([
            waitForHomeGovernance(() => expect(submitted).toHaveLength(1)),
            setup.then(outcome => { expect(healthBoundaryErrors).toEqual([]); expect(submitted, JSON.stringify(outcome)).toHaveLength(1); }),
        ]);
        const outcome = await setup;
        expect(submitted).toHaveLength(1);
        expect(rpc.hostActions).toEqual([{ action: event.setupAction.identity, expectedContributorOccurrenceId: event.event.occurrenceId, input: submitted[0] }]);
        const input = HealthCheckSetupInputV1ProtocolSchema.parse(submitted[0]);
        expect(input.subject).toEqual(subject);
        if (editAddress) {
            expect(input.checks).toEqual([{ ...existing.checks[0],
                config: { endpoint: 'https://added-health.test', expectStatus: 200 } }, existing.checks[1]]);
        } else {
            expect(input.checks).toHaveLength(existing.checks.length + 1);
            expect(input.checks.slice(0, existing.checks.length)).toEqual(existing.checks);
            expect(input.checks.at(-1)).toMatchObject({ checkId: 'http-2', kind: { pluginId, localId: 'http' },
                config: { endpoint: 'https://added-health.test', expectStatus: 200 } });
        }
        if (result === 'configured') expect(outcome.kind).toBe('configured');
        else expect(outcome).toMatchObject({ kind: 'unavailable', code: 'health_check_loopback_refused',
            reason: 'health_check_loopback_refused' });
    } finally {
        operation.abort();
        await setup;
        await mounted?.dispose();
        clearDaemonMergedProjectionCacheForTests();
        await connection.dispose();
    }
});

it.each([
    { kind: 'uptime-kuma', edit: { field: 'Monitor ID', key: 'monitorId', original: '177', edited: '178',
        config: { webhookEndpointId: 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA', observingSince: 1 } } },
    { kind: 'gatus', edit: { field: 'Endpoint name', key: 'endpointName', original: 'health', edited: 'health-edited',
        config: { endpointGroup: 'Production', webhookEndpointId: 'wh_ep_BBBBBBBBBBBBBBBBBBBBBB', observingSince: 1 } } },
    { kind: 'settings-kuma', providerKind: 'uptime-kuma', edit: { field: 'Monitor ID', key: 'monitorId', original: '177', edited: '178',
        config: { webhookEndpointId: 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA', observingSince: 1 } } },
    { kind: 'settings-gatus', providerKind: 'gatus', edit: { field: 'Endpoint name', key: 'endpointName', original: 'health', edited: 'health-edited',
        config: { endpointGroup: 'Production', webhookEndpointId: 'wh_ep_BBBBBBBBBBBBBBBBBBBBBB', observingSince: 1 } } },
    { kind: 'http', edit: { field: 'Endpoint', key: 'endpoint', original: 'https://before.test/health', edited: 'https://after.test/health',
        config: { expectStatus: 200 } } },
    { kind: 'http cancelled after refused Save', cancelAfterRefusal: true, edit: { field: 'Endpoint', key: 'endpoint',
        original: 'https://before.test/health', edited: 'https://after.test/health', config: { expectStatus: 200 } } },
    { kind: 'legacy-http', edit: { field: 'Endpoint', key: 'endpoint', original: 'https://before.test/health', edited: 'https://after.test/health',
        config: { expectStatus: 200 } } },
    { kind: 'sentry' },
    { kind: 'posthog' },
] as const)('persists a saved $kind edit after the setup Action settles', async fixture => {
    const cancelAfterRefusal = 'cancelAfterRefusal' in fixture;
    const providerKind = 'providerKind' in fixture ? fixture.providerKind : undefined;
    const edit = 'edit' in fixture ? fixture.edit : undefined;
    const kind = cancelAfterRefusal ? 'http' : providerKind ?? fixture.kind;
    const legacy = kind === 'legacy-http';
    const fromCheckSettings = legacy || providerKind !== undefined;
    const provider = kind === 'sentry' || kind === 'posthog' ? kind : null;
    const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
    const { createWorkflowAutomationHttpBoundary, createWorkflowAutomationTriggerDetailFixture } = await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
    const { AutomationDefinitionDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
    const { AutomationTriggerIdSchema } = await import('@happier-dev/protocol/automations/automationTriggerIdentity');
    const { listWorkflowTriggerPage } = await import('@/sync/domains/workflows/workflowTriggerActions');
    const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const { AccountTriggersSection } = await import('@/components/workflows/triggers/AccountTriggersSection');
    const { TriggerRow } = await import('@/components/workflows/triggers/TriggerRow');
    const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
    const { Item } = await import('@/components/ui/lists/Item');
    const { TextLinkButton } = await import('@/components/ui/buttons/TextLinkButton');
    const { InlinePluginEventEditor } = await import('./PluginEventAutomationEditor');
    const { Modal } = await import('@/modal');
    const { storage } = await import('@/sync/domains/state/storage');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
    const { readPluginUiExecutionOriginCandidates } = await import('@/sync/domains/plugins/ui/projectionUnion');
    const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');

    const accountId = `monitor-save-${kind}`;
    const serverIdentityId = `srv_monitor_save_${kind.replace('-', '_')}`;
    const home = createHomeHubArtifactHttpBoundary(accountId);
    const automations = createWorkflowAutomationHttpBoundary();
    const disposeLoader = await installRealActionExecutorModuleLoader();
    const connection = await restoreServerAccountForTest({ serverUrl: `https://${accountId}.test`, serverIdentityId, accountId,
        request: async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            return await automations.handle(url, init) ?? home.request(input, init);
        } });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the restored monitor Account');
    const { TRIAGE_ISSUE_EVENT_LOCAL_ID_V1, TRIAGE_ISSUE_SETUP_ACTION_LOCAL_ID_V1 } =
        await import('../../../../../../packages/triage-sources/src/observations/issueSource');
    const providerManifest = provider && (provider === 'sentry'
        ? (await import('../../../../../../packages/plugins/sentry/src/manifest')).PLUGIN_MANIFEST
        : (await import('../../../../../../packages/plugins/posthog/src/manifest')).PLUGIN_MANIFEST);
    const { machineId, pluginId, projection, event, fresh, inputs } = healthSetupFixture(connection.serverId, serverIdentityId, !provider,
        provider ? { eventId: TRIAGE_ISSUE_EVENT_LOCAL_ID_V1, actionId: TRIAGE_ISSUE_SETUP_ACTION_LOCAL_ID_V1 }
            : { eventId: HEALTH_CHECK_EVENT_REFS_V1.status.localId, actionId: 'health/setup' },
        providerManifest ?? PLUGIN_MANIFEST);
    const legacyEvent = legacy ? healthSetupFixture(connection.serverId, serverIdentityId, false,
        { eventId: HEALTH_CHECK_EVENT_REFS_V1.failed.localId, actionId: 'health-check-failed/setup' }).event : null;
    const savedEventRef = legacyEvent?.event.identity ?? event.event.identity;
    const automationId = '412bddd2-014a-4ebf-8854-a3954566cb7f';
    const triggerId = AutomationTriggerIdSchema.parse('262544ff-0dc8-4240-9462-89784070f592');
    const subject = { kind: 'machineService' as const, machineId, serviceId: 'production' };
    const sourceInstanceId = provider ? '2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e05' : createHealthCheckSourceInstanceIdV1(subject);
    const { TriageIssueEventSetupInputV1Schema, TriageIssueEventSourceConfigV1Schema } = await import('@happier-dev/triage-protocol/v1');
    const providerConfig = provider && await (async () => {
        const { createTriageSourceV1Fixture } = await import('@happier-dev/triage-protocol/testing/v1');
        const retained = createTriageSourceV1Fixture().configuredInstance;
        const { purpose, localId } = await (provider === 'sentry'
            ? import('../../../../../../packages/plugins/sentry/src/sentryContracts').then(contracts => ({
                purpose: contracts.SENTRY_CONNECTED_ACCOUNT_PURPOSE, localId: contracts.SENTRY_CONTRIBUTION_ID,
            }))
            : import('../../../../../../packages/plugins/posthog/src/posthogContracts').then(contracts => ({
                purpose: contracts.POSTHOG_CONNECTED_ACCOUNT_PURPOSE, localId: contracts.POSTHOG_SOURCE_CONTRIBUTION_ID,
            })));
        return TriageIssueEventSourceConfigV1Schema.parse({ v: 1, instance: {
            ...retained, instance: { sourceInstanceId, source: { pluginId, localId } },
            binding: { purpose, account: { service: { pluginId, localId: purpose }, accountId } },
        }, checkPeriodMs: 120_000, investigation: { mode: 'inbox' } });
    })();
    const sourceConfig = providerConfig ?? (edit ? HealthCheckSetupInputV1ProtocolSchema.parse({ v: 1, subject, checks: [{
        checkId: 'saved', kind: { pluginId, localId: legacy ? 'http' : kind }, binding: { kind: 'healthCheck' },
        config: { ...edit.config, [edit.key]: edit.original }, periodMs: 60000, consecutiveFailuresBeforeAlerting: 1,
    }], alerts: { channels: [], phases: ['open', 'recovered'] }, investigation: { mode: 'inbox' } }) : null);
    if (!sourceConfig) throw new Error('Expected saved Event configuration');
    automations.rows.set(automationId, AutomationDefinitionDetailSchema.parse({
        id: automationId, name: 'Production check', description: null, enabled: true, templateVersion: 1,
        workflowDefinitionId: null, scopeSessionId: null, targetType: null, existingSessionId: null, lastRunAt: null,
        createdAt: 1, updatedAt: 1, assignments: [], observationOnly: { kind: 'observationOnly', templateVersion: 1 },
        triggers: [createWorkflowAutomationTriggerDetailFixture(automationId, { triggerId,
            trigger: { kind: 'pluginEvent', enabled: true, eventRef: savedEventRef, sourceInstanceId,
                sourceContractVersion: 1, sourceConfig, displayLabel: 'Saved health checks', filter: null,
                maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull',
                    watcherMaterializationRef: { machineId, pluginId, materializationId: 'machine-services-observer' } } } })],
    }));
    const origins = readPluginUiExecutionOriginCandidates({ pluginId, projection: inputs.pluginUiProjection,
        members: [{ machineId, serverId: connection.serverId, serverIdentityId, projection: inputs.pluginUiProjection,
            phase: 'current', interactionEnabled: true }] });
    const disposeProjection = publishCommittedAppShellPluginUiProjection(() => inputs.pluginUiProjection,
        id => id === pluginId ? origins : null);
    const pendingSetup = createDeferred<void>();
    const presented = createDeferred<PluginUiTestkit>();
    const contributedForm = createDeferred<SetupForm>();
    const setupInputs: unknown[] = [];
    rpc.respond = request => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)
            return { protocolVersion: 1, projection, automationEligibleEvents: legacyEvent ? [event, legacyEvent] : [event] };
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ)
            return { ok: true, inputSchema: event.setupAction.inputSchema };
        if (request.method !== RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) return undefined;
        const rawInput = Reflect.get(Object(request.payload), 'input');
        const input = providerConfig ? TriageIssueEventSetupInputV1Schema.parse(rawInput) : HealthCheckSetupInputV1ProtocolSchema.parse(rawInput);
        setupInputs.push(input);
        if (cancelAfterRefusal) return pendingSetup.promise.then(() => ({ ok: false, code: 'feature_unavailable' }));
        let resultConfig: unknown = input;
        if (providerConfig) {
            const seconds = TriageIssueEventSetupInputV1Schema.parse(input).checkPeriodSeconds;
            if (seconds === undefined) throw new Error('Expected a polling period at the provider boundary');
            resultConfig = TriageIssueEventSourceConfigV1Schema.parse({ ...providerConfig, checkPeriodMs: seconds * 1_000 });
        }
        return pendingSetup.promise.then(() => ({ ok: true, result: { v: 1, sourceInstanceId, sourceContractVersion: 1,
            sourceConfig: resultConfig, displayLabel: event.event.title, observationOnly: { kind: 'observationOnly' } } }));
    };
    // Mount the actual contributed renderer at the native-modal boundary. The editor still
    // owns the modal launch, the host binding, Action dispatch, and outer trigger submission.
    const originalShow = Modal.show;
    let nativeSurface: PluginUiTestkit | undefined;
    const modal = vi.spyOn(Modal, 'show').mockImplementation(config => {
        if (typeof config.props === 'object' && config.props !== null && 'form' in config.props) {
            contributedForm.resolve(config.props.form as SetupForm);
            return 'monitor-edit-contributed';
        }
        const launchInput = Reflect.get(Object(config.props), 'launchInput');
        const onSettle: unknown = Reflect.get(Object(config.props), 'onSettle');
        if (typeof onSettle !== 'function') return originalShow(config);
        if (cancelAfterRefusal) return 'monitor-edit-native';
        const surfaceContext = createSurfaceContextFixture({ mount: { kind: 'embedded', role: 'ephemeralInput', presentation: 'content' },
            target: { kind: 'app' }, accountEncryptionMode: 'plain' });
        let settled = false;
        const handlers = createPluginEventAutomationSetupSurfaceBinding({ isSettled: () => settled,
            settle: value => { settled = true; onSettle(value); } }).createMountedHostApiHandlers?.({ isCurrent: lifetime.isCurrent });
        const settle = handlers?.handlers.settleEphemeralInput;
        if (!settle) throw new Error('Expected the native source settlement handler');
        void createPluginUiTestkit({ surface: renderSurface, adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
            identity: { instanceId: 'monitor-edit-native', mountNonce: 'monitor-edit-mount' },
            authorPlugin: { id: pluginId, version: PLUGIN_MANIFEST.version }, launchInput, surfaceContext,
            handlers: { executeAction: previewHealthSetup, settleEphemeralInput: async ({ settlement }) => {
                expect(await settle(PluginUiHostApiRequestEnvelopeV1Schema.parse({
                    version: 1, requestId: 'monitor-edit-settle', surface: { pluginId, contributionId: event.event.identity.localId,
                        surfaceId: 'monitor-edit-native', platform: surfaceContext.platform, channel: 'development' },
                    method: 'settleEphemeralInput', payload: settlement,
                }))).toBeNull();
            } },
        }).then(mounted => { nativeSurface = mounted; presented.resolve(mounted); }, presented.reject);
        return 'monitor-edit-native';
    });
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    const button = (id: string) => screen?.findAllByType(RoundButton).find(row => row.props.testID === id);
    const submit = () => pressTestInstanceAsync(screen?.findAllByType(TextLinkButton).find(row =>
        row.props.testID === 'workflows-column-trigger-popover-submit'));
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        await publishMachineInventoryForTest(lifetime.scope, [{ ...fresh.machineTarget.machine, activeAt: Date.now() }]);
        if (fromCheckSettings) {
            const { ServiceCheckDetail } = await import('@/components/projects/deployments/ServiceCheckDetail');
            const { createAutomationDefinitionSummary } = await import('@/sync/domains/automations/automationDefinitionProjection');
            const definition = automations.rows.get(automationId);
            if (!definition || !edit) throw new Error('Expected the saved native Check');
            const summary = createAutomationDefinitionSummary(definition);
            const originalAddress = legacy ? edit.original : null;
            const scope = lifetime.scope;
            function SavedCheck() {
                const native = storage(state => state.automations[automationId]) ?? summary;
                return <ServiceCheckDetail nowMs={Date.now()} row={{ kind: 'configuredCheck', key: automationId,
                    scope, automationId, triggerId, native,
                    definitionFacts: { kind: 'available', observerMachineId: machineId, checks: [{ checkId: 'saved', name: 'Readiness',
                        targetLabel: originalAddress, titleTarget: null, periodMs: 60_000, domainId: null, keyFlow: null }] },
                    lastResults: { kind: 'available', checks: [] },
                }} />;
            }
            screen = await renderScreen(<SavedCheck />);
            const address = screen.findAllByType(Item).find(row => row.props.testID === 'services.check.settings.address');
            if (!legacy) expect(address).toBeUndefined();
            if (!legacy) await waitForHomeGovernance(() => expect(screen!.findAllByType(Item)
                .some(row => row.props.testID === 'services.check.settings.alert')).toBe(true));
            await pressTestInstanceAsync(legacy ? address : screen.findAllByType(Item)
                .find(row => row.props.testID === 'services.check.settings.alert'));
            await waitForHomeGovernance(() => expect(nativeSurface, screen!.getTextContent()).toBeDefined());
        } else {
            screen = await renderScreen(<AccountTriggersSection />);
            const row = () => screen?.findAllByType(TriggerRow).find(candidate => candidate.props.testID === `workflows-column:trigger:${automationId}`);
            await waitForHomeGovernance(() => expect(row()).toBeDefined());
            const restorePopoverGlobals = withPopoverWebGlobals();
            try { await pressTestInstanceAsync(row()); }
            finally { restorePopoverGlobals(); }
            await pressTestInstanceAsync(screen.findAllByType(Item).find(candidate =>
                candidate.props.testID === 'workflows-column-trigger-popover-configure-event'));
            await waitForHomeGovernance(() => expect(screen!.findByType(InlinePluginEventEditor).props.model.sourceStatus).toBe('configured'));
            await pressTestInstanceAsync(screen.findAllByType(HappierPressable).find(candidate => candidate.props.testID === 'automation-event-configure-source'));
        }
        if (cancelAfterRefusal) {
            if (!edit) throw new Error('Expected the edited Endpoint for the refused Save');
            await waitForHomeGovernance(() => expect(modal).toHaveBeenCalledTimes(1));
            const settle: unknown = Reflect.get(Object(modal.mock.calls[0]?.[0].props), 'onSettle');
            if (typeof settle !== 'function') throw new Error('Expected the saved source sheet settlement');
            const saved = HealthCheckSetupInputV1ProtocolSchema.parse(sourceConfig);
            const edited = { ...saved, checks: [{ ...saved.checks[0]!, config: { ...edit.config, endpoint: edit.edited } }] };
            let reply: Promise<unknown> | undefined;
            await act(async () => { reply = settle({ kind: 'completed', input: edited }); });
            await waitForHomeGovernance(() => expect(setupInputs).toEqual([edited]));
            await act(async () => pendingSetup.resolve());
            await expect(reply).resolves.toMatchObject({ code: 'feature_unavailable' });
            await act(async () => { settle({ kind: 'cancelled' }); });
            await waitForHomeGovernance(() => {
                expect(screen!.findByType(InlinePluginEventEditor).props.model.sourceStatus).toBe('configured');
                expect(button('automation-plugin-event-done')?.props.disabled).toBe(false);
            });
            expect(modal).toHaveBeenCalledTimes(1);
            const retained = await listWorkflowTriggerPage({ automationId, triggerId });
            expect(retained.sets).toMatchObject([{ revision: 1, triggers: [{ id: triggerId, revision: 0 }] }]);
            expect(retained.triggerDefinition).toMatchObject({ triggerId, definition: { sourceConfig } });
            return;
        }
        const editedConfig = edit ? { checks: [{ config: { [edit.key]: edit.edited } }] } : { checkPeriodMs: 180_000 };
        if (edit) {
            const mounted = await presented.promise;
            const control = document.querySelector(`input[aria-label="${edit.field}"]`);
            if (!(control instanceof HTMLInputElement)) throw new Error(`Expected editable ${edit.field}`);
            expect(control.value).toBe(edit.original);
            const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
            if (!setValue) throw new Error('Expected browser input setter');
            await act(async () => { setValue.call(control, edit.edited); control.dispatchEvent(new Event('input', { bubbles: true })); });
            await act(async () => { await mounted.press(await mounted.getByRole('button', { name: 'Save changes' })); });
            await waitForHomeGovernance(() => expect(setupInputs).toMatchObject([editedConfig]));
        } else {
            const form = await contributedForm.promise;
            expect(form.getInput()).toMatchObject({ sourceInstanceId, checkPeriodSeconds: 120 });
            form.replaceInput({ ...form.getInput(), checkPeriodSeconds: 180 });
            await act(async () => { expect(await form.submit()).toMatchObject({ kind: 'settled', outcome: { ok: true } }); });
            await waitForHomeGovernance(() => expect(setupInputs).toMatchObject([{ sourceInstanceId, checkPeriodSeconds: 180 }]));
        }
        const innerDone = button('automation-plugin-event-done');
        if (!fromCheckSettings) expect(innerDone).toBeDefined();
        if (innerDone && !innerDone.props.disabled) {
            await pressTestInstanceAsync(button('automation-plugin-event-done'));
            await submit();
        }
        await act(async () => pendingSetup.resolve());
        if (button('automation-plugin-event-done')) {
            await waitForHomeGovernance(() => expect(button('automation-plugin-event-done')?.props.disabled).toBe(false));
            await pressTestInstanceAsync(button('automation-plugin-event-done'));
            if (kind === 'uptime-kuma') {
                automations.respondWith(method => method === 'PUT'
                    ? Response.json({ error: 'automation_template_version_conflict' }, { status: 409 }) : undefined);
                await submit();
                await waitForHomeGovernance(() => expect(screen!.findByTestId('workflows-column-trigger-popover-failure')).not.toBeNull());
                const refused = await listWorkflowTriggerPage({ automationId, triggerId });
                expect(refused.sets).toMatchObject([{ revision: 1, triggers: [{ id: triggerId, revision: 0 }] }]);
                expect(refused.triggerDefinition).toMatchObject({ triggerId, definition: { sourceConfig } });
                automations.respondWith(undefined);
            }
            await submit();
        }
        if (fromCheckSettings) {
            await waitForHomeGovernance(() => {
                expect(automations.rows.get(automationId)?.templateVersion).toBe(2);
                expect(storage.getState().automations[automationId]).toMatchObject({
                    templateVersion: 2, detail: { kind: 'available', templateVersion: 2 },
                });
            });
        }
        const persisted = await listWorkflowTriggerPage({ automationId, triggerId });
        expect(persisted.sets).toMatchObject([{ revision: 2, triggers: [{ id: triggerId, revision: 1 }] }]);
        expect(persisted.triggerDefinition).toMatchObject({ triggerId, definition: {
            sourceConfig: editedConfig,
        } });
        if (legacy) {
            expect(automations.rows.get(automationId)?.triggers[0]).toMatchObject({ eventRef: HEALTH_CHECK_EVENT_REFS_V1.status });
            const { Switch } = await import('@/components/ui/forms/Switch');
            const readPause = () => screen!.findAllByType(Switch).find(item => item.props.testID === 'services.check.settings.paused.switch');
            await waitForHomeGovernance(() => expect(readPause()?.props.value).toBe(false));
            for (const paused of [true, false]) {
                const changePause = readPause()?.props.onValueChange;
                if (!changePause) throw new Error('Expected the saved Check pause control');
                await act(async () => { changePause(paused); });
                await waitForHomeGovernance(() => {
                    const saved = automations.rows.get(automationId);
                    expect(saved?.enabled).toBe(true);
                    expect(saved?.triggers.find(trigger => trigger.id === triggerId)?.enabled).toBe(!paused);
                    expect(readPause()?.props).toMatchObject({ value: paused, disabled: false });
                });
            }
        }
    } finally {
        pendingSetup.resolve();
        modal.mockRestore();
        await nativeSurface?.dispose();
        await screen?.unmount();
        disposeProjection();
        clearDaemonMergedProjectionCacheForTests();
        await connection.dispose();
        disposeLoader();
    }
});

it.each([
    { peers: [], shared: false, allowed: ['service-machine'], expected: 'service-machine' },
    { peers: ['observer-one'], shared: false, allowed: ['service-machine', 'observer-one'], expected: 'observer-one' },
    { peers: ['observer-one', 'observer-two'], shared: false, allowed: ['service-machine', 'observer-one', 'observer-two'], expected: null },
    { peers: ['observer-one'], shared: true, allowed: ['observer-one'], expected: 'observer-one' },
    { peers: ['observer-one'], shared: true, allowed: [], expected: null, pinned: true },
])('offers owned watchers and chooses an unambiguous default for a watched-service check ($peers, shared: $shared, pinned: $pinned)', async ({ peers, shared, allowed, expected, pinned }) => {
    const { PluginEventAutomationEditor, InlinePluginEventEditor } = await import('./PluginEventAutomationEditor');
    const { storage } = await import('@/sync/domains/state/storage');
    const { subjectStarterEventSeed } = await import('@/components/workflows/triggers/subjectTriggerStarters');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
    const { readPluginUiExecutionOriginCandidates } = await import('@/sync/domains/plugins/ui/projectionUnion');
    const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
    const { getPluginMachineExecutionOriginRef } = await import('@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1');
    const { getPluginExecutionOriginCandidateOrigin } = await import('@/sync/domains/machines/administration/pluginExecutionOrigin');
    const { resolveFreshMachineAdministrationExecutionTarget } = await import('@/sync/domains/machines/administration/executionTarget');
    const serverIdentityId = 'srv_watched_check_default';
    const accountId = 'watched-check-default';
    const subject = { kind: 'service' as const, machineId: 'service-machine', serviceId: 'watched-service' };
    const { createMachineFixture, createPlainMachineRowFixture, createPlainSharedMachineRowFixture } =
        await import('@/dev/testkit/fixtures/machineFixtures');
    const { sync } = await import('@/sync/sync');
    const rows = [subject.machineId, ...peers].map(id => {
        const machine = createMachineFixture({ id, activeAt: Date.now() });
        return shared && id === subject.machineId
            ? createPlainSharedMachineRowFixture({ id, machine, role: 'manage', custodianAccountId: 'service-owner' })
            : createPlainMachineRowFixture({ id, machine, accountId });
    });
    const http = createHomeHubArtifactHttpBoundary(accountId, undefined, { machines: rows });
    const connection = await restoreAccount({ serverUrl: 'https://watched-check-default.test', serverIdentityId, accountId,
        request: (input, init) => ['/v1/features', '/v1/features/authenticated'].includes(new URL(String(input)).pathname)
            ? Promise.resolve(Response.json(createRootLayoutFeaturesResponse())) : http.request(input, init) });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the watched-check Account');
    const machines = [subject.machineId, ...peers].map(machineId => healthSetupFixture(connection.serverId, serverIdentityId, true,
        { eventId: HEALTH_CHECK_EVENT_REFS_V1.status.localId, actionId: 'health/setup' }, PLUGIN_MANIFEST, machineId));
    const subjectMachine = machines[0]!;
    const facts = readPluginUiExecutionOriginCandidates({ pluginId: subjectMachine.pluginId,
        projection: subjectMachine.inputs.pluginUiProjection,
        members: machines.map(({ machineId, inputs }) => ({ machineId, serverId: connection.serverId,
            serverIdentityId, projection: inputs.pluginUiProjection, phase: 'current', interactionEnabled: true })) });
    const disposeProjection = publishCommittedAppShellPluginUiProjection(() => subjectMachine.inputs.pluginUiProjection,
        pluginId => pluginId === subjectMachine.pluginId ? facts : null);
    rpc.respond = request => {
        const machine = machines.find(candidate => candidate.machineId === request.machineId);
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE && machine) {
            return { protocolVersion: 1, projection: machine.projection, automationEligibleEvents: [machine.event] };
        }
        return undefined;
    };
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        await sync.refreshMachines();
        expect(storage.getState().machines[subject.machineId]).toMatchObject({
            isShared: shared, access: { role: 'manage', custodian: { accountId: shared ? 'service-owner' : accountId } },
        });
        for (const { machineId } of machines) {
            expect(resolveFreshMachineAdministrationExecutionTarget({ serverIdentityId, machineId }), machineId).not.toBeNull();
        }
        const seed = subjectStarterEventSeed('addCheck', {
            subject, ...(pinned ? { controllerMachineId: subject.machineId } : {}),
        });
        if (!seed) throw new Error('Expected the watched-check setup seed');
        screen = await renderScreen(<PluginEventAutomationEditor automationId="new" clientId="watched-check" value={null} seed={null}
            serverId={connection.serverId} authoringMachineId={null} initialSetupSeed={seed} onComplete={vi.fn()} onCancel={vi.fn()} />);
        await waitForHomeGovernance(() => {
            const model = screen!.findByType(InlinePluginEventEditor).props.model;
            expect(model.watcherCandidates.map((candidate: Parameters<typeof getPluginExecutionOriginCandidateOrigin>[0]) =>
                getPluginMachineExecutionOriginRef(getPluginExecutionOriginCandidateOrigin(candidate)).machineId).sort())
                .toEqual([...allowed].sort());
            expect(model.selectedWatcherOrigin ? getPluginMachineExecutionOriginRef(model.selectedWatcherOrigin).machineId : null).toBe(expected);
            if (pinned) {
                expect(model.eventCatalogStatus).toBe('ready');
                expect(model.sourceFailure).toMatchObject({
                    code: 'event_observer_unavailable', reason: 'observer_binding_unavailable', retryable: false,
                });
            }
        });
        if (expected === null && !pinned) expect(screen.findByTestId('automation-event-watcher-picker')).not.toBeNull();
    } finally {
        await screen?.unmount();
        disposeProjection();
        clearDaemonMergedProjectionCacheForTests();
        await connection.dispose();
    }
});

it.each(['configured', 'refused', 'webhooks-off'] as const)('settles native Add check while its open sheet shows the progress (%s)', async outcome => {
    const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
    const { PluginEventAutomationEditor } = await import('./PluginEventAutomationEditor');
    const { Modal } = await import('@/modal');
    const { subjectStarterEventSeed } = await import('@/components/workflows/triggers/subjectTriggerStarters');
    const { storage } = await import('@/sync/domains/state/storage');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
    const { readPluginUiExecutionOriginCandidates } = await import('@/sync/domains/plugins/ui/projectionUnion');
    const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
    const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const disposeLoader = await installRealActionExecutorModuleLoader();
    const accountId = 'native-add-check';
    const serverIdentityId = 'srv_native_add_check';
    const http = createHomeHubArtifactHttpBoundary(accountId);
    let exactIntentRead: unknown;
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://native-add-check.test',
        serverIdentityId, accountId, request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'] && exactIntentRead)
                return Response.json(exactIntentRead);
            if (path === '/v1/features' || path === '/v1/features/authenticated')
                return Response.json(createRootLayoutFeaturesResponse());
            return http.request(input, init);
        } });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected Add check Account');
    const { machineId, pluginId, event, fresh, inputs, projection } = healthSetupFixture(
        connection.serverId, serverIdentityId, true, { eventId: HEALTH_CHECK_EVENT_REFS_V1.status.localId, actionId: 'health/setup' },
    );
    const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    const admitted = ingestPluginManifestV2(PLUGIN_MANIFEST);
    if (!admitted.ok) throw new Error('Expected the Machine services manifest');
    const declarationDigestSha256: `sha256:${string}` = `sha256:${'a'.repeat(64)}`;
    const intentRead: PluginAccountAvailabilityIntentReadResponseV1 = {
        availabilityCursor: 1, hostingCapability: { enabled: false },
        intent: { pluginId, enabled: true, desiredVersion: null, offlineUiHosting: 'disabled', writableCollections: [], revision: 'health-declaration' },
        release: null, uiArtifacts: [], packageAssets: [], currentDeclaration: null,
        machineDeclarations: [{ machineId, machineInstallationId: 'health-installation', declaration: { declarationDigestSha256 } }],
    };
    exactIntentRead = { ...intentRead, declarationBodies: [{ declarationDigestSha256, manifest: admitted.manifest }] };
    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
        availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId, response: intentRead }],
    } });
    const subject = { kind: 'environment' as const, environmentId: 'production' };
    const sourceInstanceId = createHealthCheckSourceInstanceIdV1(subject);
    const disabledMessage = 'Plugin webhooks are off on this Home. A Home owner can turn them on in Home settings, under Features.';
    const setupInput = HealthCheckSetupInputV1ProtocolSchema.parse({ v: 1, subject,
        checks: outcome === 'webhooks-off'
            ? [{ checkId: 'heartbeat', kind: { pluginId, localId: 'heartbeat' }, binding: { kind: 'healthCheck' },
                config: { graceMs: 0 }, periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1 }]
            : [{ checkId: 'http', kind: { pluginId, localId: 'http' }, binding: { kind: 'healthCheck' },
                config: { endpoint: 'https://production.example.test/health', expectStatus: 200 },
                periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1 }] });
    const sourceFacts = readPluginUiExecutionOriginCandidates({ pluginId, projection: inputs.pluginUiProjection,
        members: [{ machineId, serverId: connection.serverId, serverIdentityId,
            projection: inputs.pluginUiProjection, phase: 'current', interactionEnabled: true }] });
    const disposeProjection = publishCommittedAppShellPluginUiProjection(() => inputs.pluginUiProjection,
        id => id === pluginId ? sourceFacts : null);
    const actionResponse = createDeferred<void>();
    const placementRefusal = { reason: 'machine_installation_replaced', requiredFact: 'installationId=previous',
        remedy: 'This Machine was reinstalled. Keep this Environment and reinstall it on the current installation.',
        machineId, actionIds: [...DEPLOYMENT_MACHINE_REINSTALL_ACTION_IDS_V1] };
    rpc.respond = request => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)
            return { protocolVersion: 1, projection, automationEligibleEvents: [event] };
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
            if (outcome === 'webhooks-off' && rpc.hostActions.length === 1) return actionResponse.promise.then(() => ({
                ok: false, code: 'feature_unavailable', message: disabledMessage,
            }));
            return actionResponse.promise.then(() => outcome === 'refused'
                ? { ok: false, code: 'credential_scope_denied', details: placementRefusal }
                : { ok: true, result: { v: 1, sourceInstanceId, sourceContractVersion: 1,
                    sourceConfig: HealthCheckSetupInputV1ProtocolSchema.parse(Reflect.get(Object(request.payload), 'input')),
                    displayLabel: 'Production Health', observationOnly: { kind: 'observationOnly' } } });
        }
        return undefined;
    };
    const modal = vi.spyOn(Modal, 'show').mockImplementation(config => {
        expect(config.component).not.toBe(ActionInputFormModal);
        expect(config.props).toMatchObject({ launchInput: { observerMachineId: machineId, initialInput: { subject } } });
        return 'native-add-check';
    });
    const hide = vi.spyOn(Modal, 'hide');
    const onSettled = vi.fn();
    type NativeSetup = NonNullable<React.ComponentProps<typeof PluginEventAutomationEditor>['newSourceSetup']>;
    const renderUnavailable = vi.fn<NativeSetup['renderUnavailable']>(() => null);
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        await publishMachineInventoryForTest(lifetime.scope, [{ ...fresh.machineTarget.machine, activeAt: Date.now() }]);
        const seed = subjectStarterEventSeed('addCheck', { subject: { ...subject, machineId }, controllerMachineId: machineId });
        if (!seed) throw new Error('Expected the Environment Add check seed');
        screen = await renderScreen(<PluginEventAutomationEditor automationId="new" clientId="add-check" value={null}
            seed={null} serverId={connection.serverId} authoringMachineId={machineId} onComplete={vi.fn()} onCancel={vi.fn()}
            newSourceSetup={{ seed, onSettled, renderUnavailable, waitingTitle: (_machine, phase) =>
                phase === 'applying' ? 'Saving this check' : 'Opening this check' }} />);
        await waitForHomeGovernance(() => expect(modal.mock.calls, JSON.stringify(renderUnavailable.mock.lastCall?.[2])).toHaveLength(1));
        expect(rpc.hostActions).toEqual([]);
        expect(onSettled).not.toHaveBeenCalled();
        // The open native sheet says its own state; the host says nothing behind it (R19-D5 stale "Opening…").
        expect(screen.getTextContent()).not.toContain('Opening this check');
        const settle: unknown = Reflect.get(Object(modal.mock.calls[0]?.[0].props), 'onSettle');
        if (typeof settle !== 'function') throw new Error('Expected native setup settlement');
        if (outcome === 'webhooks-off') {
            let firstReply: Promise<unknown> | undefined;
            await act(async () => { firstReply = settle({ kind: 'completed', input: setupInput }); });
            await waitForHomeGovernance(() => expect(rpc.hostActions).toHaveLength(1));
            await act(async () => { actionResponse.resolve(); });
            await expect(firstReply).resolves.toMatchObject({ code: 'feature_unavailable', message: disabledMessage });
            expect(hide).not.toHaveBeenCalled();
            expect(onSettled).not.toHaveBeenCalled();
            const corrected = { ...setupInput, checks: [{ ...setupInput.checks[0]!, periodMs: 120_000 }] };
            let retryReply: Promise<unknown> | undefined;
            await act(async () => { retryReply = settle({ kind: 'completed', input: corrected }); });
            await waitForHomeGovernance(() => expect(onSettled).toHaveBeenCalledTimes(1));
            await expect(retryReply).resolves.toBeNull();
            expect(modal).toHaveBeenCalledTimes(1);
            expect(hide).toHaveBeenCalledWith('native-add-check');
            expect(rpc.hostActions).toHaveLength(2);
            expect(rpc.hostActions[1]).toMatchObject({ input: corrected });
            return;
        }
        await act(async () => { settle({ kind: 'submitted', input: setupInput }); });
        await waitForHomeGovernance(() => expect(rpc.hostActions).toHaveLength(1));
        expect(screen.getTextContent()).not.toContain('Saving this check');
        expect(onSettled).not.toHaveBeenCalled();
        await act(async () => { actionResponse.resolve(); });
        if (outcome === 'refused') {
            await waitForHomeGovernance(() => expect(renderUnavailable.mock.lastCall?.[2]).toMatchObject({
                reason: 'credential_scope_denied', requestId: expect.any(String), details: placementRefusal,
            }));
            expect(hide).toHaveBeenCalledWith('native-add-check');
            expect(onSettled).not.toHaveBeenCalled();
            return;
        }
        await waitForHomeGovernance(() => expect(onSettled).toHaveBeenCalledExactlyOnceWith({
            kind: 'configured',
            trigger: expect.objectContaining({ kind: 'pluginEvent', sourceInstanceId,
                observationTransport: expect.objectContaining({ watcherMaterializationRef: expect.objectContaining({ machineId }) }) }),
            observationOnly: { kind: 'observationOnly' },
        }));
        expect(rpc.hostActions).toHaveLength(1);
    } finally {
        actionResponse.resolve();
        await screen?.unmount();
        modal.mockRestore();
        hide.mockRestore();
        disposeProjection();
        clearDaemonMergedProjectionCacheForTests();
        await connection.dispose();
        disposeLoader();
    }
});

// The alternate Machine can finish its first origin read after the native form opens.
// R17-D3 (refusedInDraft): the open form keeps its draft until the write settles, and a refused write comes back to it.
it.each(['submitted', 'machineService', 'machineServiceMultipleWatchers', 'machineServiceSavedReadRefused', 'invalidDefinition', 'replyLostAndCompensated', 'replyLostAfterSave', 'cancelled', 'switched', 'refreshedBeforeWatcher', 'telemetryWatcherEstablishing', 'projectionRefused', 'rendererBlocked', 'schemaRefused', 'retiredWhileOpening', 'secondCheck', 'refusedInDraft', 'watcherOwnershipChanged', 'watcherRefreshedDuringWrite', 'catalogRepublishedDuringWrite'] as const)('Add check follows the saved source and watcher through setup (%s)', async (outcome) => {
    const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
    const { AddCheckSetup } = await import('@/components/projects/deployments/AddCheckSetup');
    const { Modal, ModalProvider } = await import('@/modal');
    const { subjectStarterEventSeed } = await import('@/components/workflows/triggers/subjectTriggerStarters');
    const { storage } = await import('@/sync/domains/state/storage');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { clearDaemonMergedProjectionCacheForTests, readObservedDaemonMergedProjectionCacheEntry } =
        await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
    const { publishMachineContributionRegistryProjectionInvalidation } = await import('@/sync/ops/machineContributionRegistryProjectionRevision');
    const { PLUGIN_EVENT_AUTOMATION_SECTIONS } = await import('@/sync/domains/plugins/ui/projectionSections');
    const { readPluginUiExecutionOriginCandidates } = await import('@/sync/domains/plugins/ui/projectionUnion');
    const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
    const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const disposeLoader = await installRealActionExecutorModuleLoader();
    const multipleWatchers = outcome === 'machineServiceMultipleWatchers';
    let refuseSavedSourceRead = outcome === 'machineServiceSavedReadRefused';
    const machineService = outcome === 'machineService' || multipleWatchers || refuseSavedSourceRead;
    const withPeer = machineService || outcome === 'switched';
    const telemetry = outcome === 'telemetryWatcherEstablishing';
    const watcherOwnershipChanged = outcome === 'watcherOwnershipChanged';
    const watcherRefreshedDuringWrite = outcome === 'watcherRefreshedDuringWrite';
    // The Plain R2 replay used one Machine for the Source controller and collector.
    const collectorMachineId = telemetry ? '3f180abc-ddbd-450b-9fa0-d1c32ae7bab9' : undefined;
    const accountId = 'native-add-check';
    const serverIdentityId = 'srv_native_add_check';
    const http = createHomeHubArtifactHttpBoundary(accountId);
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
    const subject = { kind: 'environment' as const, environmentId: telemetry ? 'cmwvm7d9q007u9gew94nd3zk5' : 'production' };
    const deploymentEnvironment = { serverId: serverIdentityId, projectSourceId: 'production-source', environmentId: subject.environmentId };
    const installationId = 'fixture-installation';
    const environment = createDeploymentEnvironmentHeaderV1({
        serverId: serverIdentityId, id: subject.environmentId, projectSourceId: deploymentEnvironment.projectSourceId,
        owner: { kind: 'account', accountId }, controllerMachineId: collectorMachineId ?? healthSetupFixture().machineId,
    });
    const { createWorkflowAutomationHttpBoundary } = await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
    const workflows = createWorkflowAutomationHttpBoundary();
    const peerMachineId = 'eadc2422-b42b-478d-97b1-af9b530d5f09';
    const secondPeerMachineId = 'eadc2422-b42b-478d-97b1-af9b530d5f10';
    const peerMachineIds = multipleWatchers ? [peerMachineId, secondPeerMachineId] : withPeer ? [peerMachineId] : [];
    let exactIntentRead: unknown;
    let signedSavedSourceReads = 0;
    let savedWithoutReceipt = false;
    let refusedByHome = 0;
    let refreshWatcherProjection = () => {};
    const refuseRepublishedWrite = createDeferred<void>();
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://native-add-check.test',
        serverIdentityId, accountId, installationId, machineId: collectorMachineId, peerMachineIds, request: async (input, init) => {
            const url = new URL(String(input));
            const path = url.pathname;
            if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'] && exactIntentRead)
                return Response.json(exactIntentRead);
            if (path === '/v1/features' || path === '/v1/features/authenticated')
                return Response.json(createRootLayoutFeaturesResponse());
            if (path === `/v1/deployments/environments/${environment.id}` && (init?.method ?? 'GET') === 'GET')
                return Response.json({ ok: true, environment, targetLinks: [] });
            if (path.startsWith('/v1/artifacts')) return artifacts.handle(`${path}${url.search}`, init) ?? http.request(input, init);
            if (outcome === 'replyLostAfterSave' && path.startsWith('/v3/automations/') && init?.method === 'DELETE') {
                throw new TypeError('Connection unavailable for compensation');
            }
            if (watcherOwnershipChanged && path === '/v3/automations' && init?.method === 'POST') {
                refusedByHome++;
                return Response.json({ error: 'event_watcher_not_owned' }, { status: 400 });
            }
            if (outcome === 'invalidDefinition' && path === '/v3/automations' && init?.method === 'POST') {
                return Response.json({ error: 'invalid_input' }, { status: 400 });
            }
            if (watcherRefreshedDuringWrite && refusedByHome === 0 && path === '/v3/automations' && init?.method === 'POST') {
                refusedByHome++;
                refreshWatcherProjection();
                return Response.json({ error: 'event_watcher_not_current' }, { status: 400 });
            }
            if (outcome === 'catalogRepublishedDuringWrite' && refusedByHome === 0 && path === '/v3/automations' && init?.method === 'POST') {
                refusedByHome++;
                await refuseRepublishedWrite.promise;
                return Response.json({ error: 'event_watcher_not_owned' }, { status: 400 });
            }
            const response = await workflows.handle(new URL(String(input)), init);
            if (machineService && path === '/v3/automations/query' && init?.method === 'POST' && response?.ok) {
                const query: unknown = JSON.parse(String(init.body));
                if (query && typeof query === 'object' && 'healthCheckSources' in query) {
                    expect(new Headers(init.headers).has('authorization')).toBe(true);
                    signedSavedSourceReads++;
                    if (refuseSavedSourceRead) return Response.json({ error: 'automation_stored_content_unavailable' }, { status: 409 });
                }
            }
            if (outcome === 'replyLostAndCompensated' && path === '/v3/automations' && init?.method === 'POST' && response?.ok) {
                throw new TypeError('Connection lost after the Home saved the Automation');
            }
            if (outcome === 'replyLostAfterSave' && path === '/v3/automations' && init?.method === 'POST' && response?.ok) {
                savedWithoutReceipt = workflows.rows.size === 1;
                return Response.json({});
            }
            return response ?? http.request(input, init);
        } });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected Add check Account');
    const { machineId, pluginId, event, inputs, projection, checkNowAction } = healthSetupFixture(
        connection.serverId, serverIdentityId, true, { eventId: HEALTH_CHECK_EVENT_REFS_V1.status.localId, actionId: 'health/setup' },
        PLUGIN_MANIFEST, collectorMachineId, outcome === 'secondCheck',
    );
    refreshWatcherProjection = () => publishMachineContributionRegistryProjectionInvalidation({ machineId, serverId: connection.serverId }, 'refresh');
    const healthContribution = { eventId: HEALTH_CHECK_EVENT_REFS_V1.status.localId, actionId: 'health/setup' };
    const peerManifest = outcome === 'switched' ? {
        ...PLUGIN_MANIFEST,
        contributes: {
            ...PLUGIN_MANIFEST.contributes,
            events: PLUGIN_MANIFEST.contributes.events?.map(declaration => (
                declaration.id === healthContribution.eventId && declaration.kind === 'event'
                    ? { ...declaration, payloadSchema: { type: 'object', properties: { observationDetails: { type: 'string' } } } }
                    : declaration
            )),
        },
    } : PLUGIN_MANIFEST;
    let localCatalog = { projection, event, inputs };
    const peer = withPeer
        ? healthSetupFixture(connection.serverId, serverIdentityId, true, healthContribution, peerManifest, peerMachineId)
        : null;
    const secondPeer = multipleWatchers
        ? healthSetupFixture(connection.serverId, serverIdentityId, true,
            { eventId: HEALTH_CHECK_EVENT_REFS_V1.status.localId, actionId: 'health/setup' }, PLUGIN_MANIFEST, secondPeerMachineId)
        : null;
    const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    const admitted = ingestPluginManifestV2(PLUGIN_MANIFEST);
    if (!admitted.ok) throw new Error('Expected the Machine services manifest');
    const declarationDigestSha256: `sha256:${string}` = `sha256:${'a'.repeat(64)}`;
    const intentRead: PluginAccountAvailabilityIntentReadResponseV1 = {
        availabilityCursor: 1, hostingCapability: { enabled: false },
        intent: { pluginId, enabled: true, desiredVersion: null, offlineUiHosting: 'disabled', writableCollections: [], revision: 'health-declaration' },
        release: null, uiArtifacts: [], packageAssets: [], currentDeclaration: null,
        machineDeclarations: [machineId, ...peerMachineIds].map(id => ({
            machineId: id, machineInstallationId: installationId, declaration: { declarationDigestSha256 },
        })),
    };
    exactIntentRead = { ...intentRead, declarationBodies: [{ declarationDigestSha256, manifest: admitted.manifest }] };
    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
        availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId, response: intentRead }],
    } });
    const setupSubject = machineService ? { kind: 'machineService' as const, machineId, serviceId: 'systemd:health' } : subject;
    const sourceInstanceId = createHealthCheckSourceInstanceIdV1(setupSubject);
    const setupInput = HealthCheckSetupInputV1ProtocolSchema.parse({ v: 1, subject: setupSubject,
        checks: [{ checkId: 'http', kind: { pluginId, localId: 'http' }, binding: { kind: 'healthCheck' },
            config: { endpoint: 'https://production.example.test/health', expectStatus: 200 },
            periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1 }] });
    const readSourceFacts = (members: readonly { machineId: string; inputs: typeof inputs }[]) =>
        readPluginUiExecutionOriginCandidates({ pluginId, projection: members.length ? inputs.pluginUiProjection : null,
        members: members.map(member => ({
            machineId: member.machineId, serverId: connection.serverId, serverIdentityId,
            projection: member.inputs.pluginUiProjection, phase: 'current', interactionEnabled: true,
        })) });
    let sourceFacts = telemetry
        ? { ...readSourceFacts([]), establishingTargets: [{ serverIdentityId, machineId }] }
        : readSourceFacts(outcome === 'refreshedBeforeWatcher' ? [] : [
            { machineId, inputs }, ...(machineService && peer ? [peer] : []), ...(secondPeer ? [secondPeer] : []),
        ]);
    const projectionListeners = new Set<() => void>();
    const disposeProjection = publishCommittedAppShellPluginUiProjection(() => localCatalog.inputs.pluginUiProjection,
        id => id === pluginId ? sourceFacts : null, listener => {
            projectionListeners.add(listener);
            return () => { projectionListeners.delete(listener); };
        });
    const alternateProjection = createDeferred<void>();
    if (machineService) alternateProjection.resolve();
    const schemaResponse = createDeferred<void>();
    const describeMachines = new Set<string>();
    let catalogRefresh: 'label' | 'renderer' | null = null;
    let refuseProjection = outcome === 'projectionRefused';
    const rendererReason = 'generated_react_native_artifact_missing';
    let blockRenderer = outcome === 'rendererBlocked';
    let refuseSchema = outcome === 'schemaRefused';
    let schemasRead = 0;
    let holdSchema = outcome === 'retiredWhileOpening';
    let openedSchemaRead = false;
    let heldSetupAction = Promise.resolve();
    rpc.respond = request => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            if (refuseProjection) return { protocolVersion: 1 };
            const selected = peer && peer.machineId === request.machineId ? peer
                : secondPeer && secondPeer.machineId === request.machineId ? secondPeer : localCatalog;
            if (request.machineId) describeMachines.add(request.machineId);
            const surface = selected.event.setupSurface;
            const currentEvent = blockRenderer && surface
                // R29: the selected Watcher described the Event, with its native artifact blocked.
                ? { ...selected.event, setupSurface: { ...surface, selectedRenderer: {
                    ...surface.selectedRenderer, availability: { state: 'blocked', reason: rendererReason, diagnostics: [] },
                } } }
                : catalogRefresh === 'label' && selected !== peer
                    ? { ...selected.event, event: { ...selected.event.event, title: 'Updated health status label' } }
                : catalogRefresh === 'renderer' && selected.event.setupSurface
                    ? { ...selected.event, setupSurface: { ...selected.event.setupSurface, projectionGeneration: 2 } }
                    : selected.event;
            const currentProjection = catalogRefresh === 'renderer'
                ? { ...selected.projection, generation: 2 }
                : selected.projection;
            const response = { protocolVersion: 1, projection: currentProjection, automationEligibleEvents: [currentEvent] };
            return selected === peer ? alternateProjection.promise.then(() => response) : response;
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
            schemasRead++;
            if (refuseSchema) return { ok: false, code: 'credential_scope_denied' };
            if (holdSchema) {
                openedSchemaRead = true;
                return schemaResponse.promise.then(() => ({ ok: true, inputSchema: event.setupAction.inputSchema }));
            }
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE)
            return heldSetupAction.then(() => ({ ok: true, result: { v: 1, sourceInstanceId, sourceContractVersion: 1,
                sourceConfig: HealthCheckSetupInputV1ProtocolSchema.parse(Reflect.get(Object(request.payload), 'input')),
                displayLabel: 'Production Health', observationOnly: { kind: 'observationOnly' } } }));
        return undefined;
    };
    const show = Modal.show;
    const modal = vi.spyOn(Modal, 'show').mockImplementation(config => {
        // The App presents the outer sheet. The testkit renders the projected plugin form at the native renderer boundary.
        if (machineService && !('launchInput' in Object(config.props))) return show(config);
        expect(config.component).not.toBe(ActionInputFormModal);
        return 'native-add-check';
    });
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    let nativeForm: PluginUiTestkit | undefined;
    let formReply: unknown;
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        const activeAt = Date.now();
        const watchers = connection.watcherMachines.map(row => createHydratedPlainMachineFixture({
            id: row.id, accountId, machine: {
                active: true, activeAt, installationId, installationPublicKey: row.installationPublicKey, presenceProtocolVersion: 1,
            },
        }));
        await publishMachineInventoryForTest(lifetime.scope, watchers);
        // Pin both installed watchers in the saved Environment. These cases exercise saving
        // and reopening the trigger; savedHealthWatcherPinRecovery covers writing a new pin.
        const savedHealthWatcherPins = watchers.map(watcher => {
            const key = readMachineInstallationPublicKey(watcher.installationPublicKey);
            if (!key) throw new Error('Expected the served watcher installation key');
            return { machineId: watcher.id, installationId, installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(key) };
        });
        const { content } = createDeploymentEnvironmentDetailV1({ environment });
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(connection.serverId);
        try {
            await account.createArtifactDocument({ artifactId: environment.contentArtifactId,
                header: { kind: 'deployment-environment.v1', title: content.name }, body: JSON.stringify({ ...content, savedHealthWatcherPins }) });
        } finally { account.dispose(); }
        const seed = subjectStarterEventSeed('addCheck', {
            subject: { ...subject, machineId }, controllerMachineId: machineId,
            ...(telemetry ? { newContributedCheck: {
                kind: TELEMETRY_KEY_FLOW_HEALTH_KIND_V1,
                config: { environmentId: subject.environmentId, serviceName: 'checkout',
                    measure: { kind: 'route', routes: [{ method: 'POST', route: '/checkout' }], statistic: 'p95' } },
            } } : {}),
        });
        if (!seed) throw new Error('Expected the Environment Add check seed');
        const onClose = vi.fn();
        let reopenMachineService: (() => Promise<void>) | undefined;
        if (machineService) {
            const { createMachineServiceHealthSetupSeedV1 } = await import('../../../../../../packages/plugins/machine-services/src/healthSetup');
            const { createPluginOpenAutomationEventHandler } = await import('@/components/plugins/surfaces/pluginOpenAutomationEventHostApi');
            const navigate = vi.fn();
            const open = createPluginOpenAutomationEventHandler({ accountLifetime: lifetime, isCurrent: lifetime.isCurrent, navigate });
            screen = await renderScreen(<ModalProvider />);
            reopenMachineService = async () => await act(async () => {
                expect(await open({ ...createMachineServiceHealthSetupSeedV1({ subject: setupSubject }),
                    newSourceSetup: true })).toBeNull();
            });
            await reopenMachineService();
            expect(navigate).not.toHaveBeenCalled();
        } else {
            screen = await renderScreen(<AddCheckSetup testID="add-check" lifetime={lifetime} seed={seed} collectorPlacement={telemetry || watcherOwnershipChanged}
                deploymentEnvironment={deploymentEnvironment} onClose={onClose} />);
        }
        const scope = { machineId, serverId: connection.serverId };
        const projectionEntry = () => readObservedDaemonMergedProjectionCacheEntry({
            ...scope, accountLifetime: lifetime, sections: PLUGIN_EVENT_AUTOMATION_SECTIONS,
        });
        if (outcome === 'projectionRefused' || outcome === 'rendererBlocked' || outcome === 'schemaRefused' || outcome === 'retiredWhileOpening') {
            const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
            const refusalCode = {
                projectionRefused: 'invalid-response',
                rendererBlocked: rendererReason,
                schemaRefused: 'credential_scope_denied',
                retiredWhileOpening: 'event_retired',
            }[outcome];
            if (outcome === 'retiredWhileOpening') {
                await waitForHomeGovernance(() => expect(openedSchemaRead).toBe(true));
                catalogRefresh = 'renderer';
                await act(async () => publishMachineContributionRegistryProjectionInvalidation(scope, 'refresh'));
                await waitForHomeGovernance(() => expect(projectionEntry()).toMatchObject({
                    kind: 'ready', inputs: { automationEligibleEvents: [{ setupSurface: { projectionGeneration: 2 } }] },
                }));
            }
            await waitForHomeGovernance(() => expect(screen!.findByType(SurfaceStateCard).props.diagnosticCode)
                .toBe(refusalCode));
            const state = screen.findByType(SurfaceStateCard);
            expect(state.props.reason).toBeTruthy();
            expect(modal).not.toHaveBeenCalled();
            expect(rpc.hostActions).toEqual([]);
            expect(workflows.creates).toEqual([]);
            if (outcome === 'rendererBlocked') expect(schemasRead).toBe(0);
            if (outcome === 'schemaRefused') expect(schemasRead).toBe(1);
            refuseProjection = false;
            refuseSchema = false;
            if (blockRenderer) {
                blockRenderer = false;
                await act(async () => publishMachineContributionRegistryProjectionInvalidation(scope, 'refresh'));
                await waitForHomeGovernance(() => expect(projectionEntry()).toMatchObject({
                    kind: 'ready', inputs: { automationEligibleEvents: [{ setupSurface: { selectedRenderer: {
                        availability: { state: 'available' },
                    } } }] },
                }));
            }
            holdSchema = false;
            await act(async () => schemaResponse.resolve());
            await act(async () => state.props.action.onPress());
        }
        if (telemetry) {
            await waitForHomeGovernance(() => expect(projectionEntry()?.kind).toBe('ready'));
            expect(screen.findByTestId('add-check.unavailable')).toBeNull();
            expect(modal).not.toHaveBeenCalled();
            await act(async () => {
                sourceFacts = readSourceFacts([{ machineId, inputs }]);
                projectionListeners.forEach(listener => listener());
            });
        }
        if (outcome === 'refreshedBeforeWatcher') {
            await waitForHomeGovernance(() => expect(screen!.findByTestId('add-check.unavailable')).not.toBeNull());
            const original = projectionEntry();
            expect(original?.kind).toBe('ready');
            expect(modal).not.toHaveBeenCalled();
            catalogRefresh = 'label';
            await act(async () => publishMachineContributionRegistryProjectionInvalidation(scope, 'refresh'));
            await waitForHomeGovernance(() => {
                const current = projectionEntry();
                expect(current).toMatchObject({ kind: 'ready', inputs: { automationEligibleEvents: [
                    { event: { title: 'Updated health status label' } },
                ] } });
            });
            await act(async () => {
                sourceFacts = readSourceFacts([{ machineId, inputs }]);
                projectionListeners.forEach(listener => listener());
            });
        }
        if (multipleWatchers) {
            await waitForHomeGovernance(() => expect(signedSavedSourceReads).toBe(1));
            await waitForHomeGovernance(() => expect(screen!.findByTestId('automation-event-watcher-picker'), screen!.getTextContent()).not.toBeNull());
            await pressTestInstanceAsync(screen.findAllByType(HappierPressable)
                .find(node => node.props.testID === 'automation-event-watcher-picker'));
            const option = screen.findAll(node => typeof node.type !== 'string' && typeof node.props.onPress === 'function'
                && typeof node.props.testID === 'string'
                && node.props.testID.startsWith('automation-event-watcher-option-') && node.props.testID.includes(secondPeerMachineId))[0];
            await pressTestInstanceAsync(option, 'second watcher option');
        }
        if (outcome === 'machineServiceSavedReadRefused') {
            const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
            const { describeWorkflowOperationProblem } = await import('@/components/workflows/presentation/workflowProblemPresentation');
            await waitForHomeGovernance(() => expect(screen!.findByType(SurfaceStateCard).props.diagnosticCode).toBe('content_unavailable'));
            const failure = screen.findByType(SurfaceStateCard);
            expect(failure.props.reason).toBe(describeWorkflowOperationProblem('content_unavailable').message);
            expect(modal.mock.calls).toHaveLength(1);
            refuseSavedSourceRead = false;
            await act(async () => failure.props.action.onPress());
        }
        const nativeCall = machineService ? 1 : 0;
        await waitForHomeGovernance(() => {
            const unavailable = screen!.findByTestId(machineService ? 'health-check-setup.unavailable' : 'add-check.unavailable');
            expect(modal.mock.calls, unavailable?.props.diagnosticCode ?? screen!.getTextContent()).toHaveLength(nativeCall + 1);
        });
        expect(rpc.hostActions).toEqual([]);
        const observerMachineId = multipleWatchers ? secondPeerMachineId : machineService ? peerMachineId : machineId;
        expect(modal.mock.calls[nativeCall]?.[0].props).toMatchObject({
            launchInput: { observerMachineId, initialInput: { subject: setupSubject } },
        });
        if (multipleWatchers || outcome === 'machineServiceSavedReadRefused') {
            expect(signedSavedSourceReads).toBe(multipleWatchers ? 1 : 2);
            expect(workflows.creates).toEqual([]);
            return;
        }
        if (telemetry) {
            expect(modal.mock.calls[0]?.[0].props).toMatchObject({ launchInput: { initialInput: seed.setupInput } });
            return;
        }
        const { PluginUiPresentationHostProviderInternal, useOptionalPluginUiPresentationHost } =
            await import('../../../../../../packages/plugin-ui/src/presentationHost/context');
        const { PluginModalCardFooterSlot, PluginModalCardFooterSlotContext, usePluginModalCardFooterSlot } =
            await import('@/components/plugins/surfaces/pluginModalCardFooterSlot');
        const { PluginError } = await import('@happier-dev/plugin-sdk');
        const previews: string[] = [];
        const preview = HealthCheckSetupPreviewResultV1ProtocolSchema.parse({ mode: 'preview',
            sourceConfig: { v: 1, subject: setupSubject, alerts: { channels: [], phases: ['open', 'recovered'] } },
            destinationSelectionContext: { serverId: connection.serverId, machineId: observerMachineId },
        });
        let captureDraft: (() => unknown) | undefined;
        function FooterHost({ children }: { children: React.ReactNode }) {
            const footer = usePluginModalCardFooterSlot();
            const parentHost = useOptionalPluginUiPresentationHost();
            if (!parentHost) throw new Error('Expected the semantic presentation host');
            captureDraft = footer.captureDraft;
            return <PluginModalCardFooterSlotContext.Provider value={footer.set}>
                <PluginUiPresentationHostProviderInternal host={{ ...parentHost,
                    useModalCardFooterSlot: () => React.useContext(PluginModalCardFooterSlotContext),
                }}>{children}</PluginUiPresentationHostProviderInternal>
                <PluginModalCardFooterSlot store={footer} fallback={null} />
            </PluginModalCardFooterSlotContext.Provider>;
        }
        const replies: unknown[] = [];
        // The open sheet's own settlement handler answers the form, as the physical transport carries its reply.
        function settleThroughSheet(call: number) {
            const onSettle = Reflect.get(Object(modal.mock.calls[call]?.[0].props), 'onSettle');
            const handler = createPluginEventAutomationSetupSurfaceBinding({ isSettled: () => false, settle: onSettle })
                .createMountedHostApiHandlers?.({ isCurrent: lifetime!.isCurrent })?.handlers.settleEphemeralInput;
            if (!handler) throw new Error('Expected canonical ephemeral input handler');
            return async (settlement: unknown) => {
                const reply = await handler(PluginUiHostApiRequestEnvelopeV1Schema.parse({ version: 1, requestId: `native-settle-${call}`,
                    surface: { pluginId, contributionId: event.event.identity.localId, surfaceId: 'native-add-check',
                        platform: 'web', channel: 'development' }, method: 'settleEphemeralInput', payload: settlement }));
                replies.push(reply);
                if (reply === null) return;
                const error = Object(reply) as { code: string; message?: string; retryable?: boolean; details?: never };
                throw new PluginError({ code: error.code, ...(error.message ? { message: error.message } : {}),
                    retryable: error.retryable === true, ...(error.details === undefined ? {} : { details: error.details }) });
            };
        }
        async function mountNative(call: number, watcherId: string) {
            const launchInput = Reflect.get(Object(modal.mock.calls[call]?.[0].props), 'launchInput');
            const settle = settleThroughSheet(call);
            await act(async () => {
                nativeForm = await createPluginUiTestkit({ surface: context => <FooterHost>{renderSurface(context)}</FooterHost>,
                    identity: { instanceId: 'native-add-check', mountNonce: `native-${call}` },
                    authorPlugin: { id: pluginId, version: PLUGIN_MANIFEST.version }, surfaceContext: createSurfaceContextFixture(),
                    adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }), launchInput,
                    handlers: { executeAction: async () => {
                        previews.push(watcherId);
                        if (watcherId !== observerMachineId) throw new Error('Unexpected Machine for the check preview');
                        return preview;
                    }, settleEphemeralInput: async ({ settlement }) => { await settle(settlement); } },
                });
            });
            return nativeForm!;
        }
        async function typeField(label: string, value: string) {
            const field = document.querySelector(`input[aria-label="${label}"]`);
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
            if (!(field instanceof HTMLInputElement) || !setter) throw new Error(`Expected ${label} field`);
            await act(async () => { setter.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })); });
        }
        if (machineService) {
            expect(signedSavedSourceReads).toBe(1);
            const form = await mountNative(nativeCall, observerMachineId);
            const endpoint = 'https://service.example.test/ready';
            await typeField('Endpoint', endpoint);
            const add = await form.getByRole('button', { name: 'Add check' });
            expect(add.state?.disabled ?? false).toBe(false);
            await act(async () => { await form.press(add); });
            await waitForHomeGovernance(() => expect(workflows.creates).toHaveLength(1));
            const { listWorkflowTriggerPage } = await import('@/sync/domains/workflows/workflowTriggerActions');
            const saved = await listWorkflowTriggerPage({ healthSource: { sourceInstanceIds: [sourceInstanceId] } }, { accountLifetime: lifetime });
            expect(saved.healthSources).toEqual([expect.objectContaining({ sourceInstanceId, enabled: true,
                source: expect.objectContaining({ subject: setupSubject, checks: [expect.objectContaining({ config: expect.objectContaining({ endpoint }) })] }),
            })]);
            await form.dispose();
            nativeForm = undefined;
            await screen.unmount();
            screen = await renderScreen(<ModalProvider />);
            if (!reopenMachineService) throw new Error('Expected the watched service editor opener');
            await reopenMachineService();
            await waitForHomeGovernance(() => {
                expect(modal.mock.calls).toHaveLength(nativeCall + 3);
                expect(modal.mock.lastCall?.[0].props).toMatchObject({
                    launchInput: { observerMachineId, initialInput: { subject: setupSubject } },
                });
            });
            return;
        }
        if (peer) {
            const props = modal.mock.calls[0]?.[0].props;
            const selection = Reflect.get(Object(props), 'watcherSelection') as NativeSetupWatcherSelection;
            expect(selection.getSnapshot()).toEqual([{ machineId, selected: true }]);
            const onChoicesChanged = vi.fn();
            const unsubscribe = selection.subscribe(onChoicesChanged);
            try {
                await waitForHomeGovernance(() => expect(describeMachines).toContain(peer.machineId));
                await act(async () => {
                    alternateProjection.resolve();
                    sourceFacts = readSourceFacts([{ machineId, inputs }, peer]);
                    projectionListeners.forEach(listener => listener());
                });
                expect(selection.getSnapshot()).toEqual(expect.arrayContaining([
                    { machineId, selected: true }, { machineId: peer.machineId, selected: false },
                ]));
                expect(onChoicesChanged).toHaveBeenCalledTimes(1);
                expect(modal).toHaveBeenCalledTimes(1);
            } finally {
                unsubscribe();
            }
            const chooseWatcher: unknown = Reflect.get(Object(props), 'chooseWatcher');
            if (typeof chooseWatcher !== 'function') throw new Error('Expected to switch the open native form');
            const original = await mountNative(0, machineId);
            await original.getByText('Off');
            await typeField('Endpoint', 'https://production.example.test/health');
            await typeField('Expect status', '20');
            const draft = captureDraft?.();
            expect(draft).toMatchObject({ check: { kind: 'http', endpoint: 'https://production.example.test/health', expectStatus: '20' } });
            await original.dispose();
            await act(async () => { chooseWatcher(peer.machineId, draft); });
            await waitForHomeGovernance(() => expect(modal).toHaveBeenCalledTimes(2));
            expect(Reflect.get(Object(modal.mock.calls[1]?.[0].props), 'watcherSelection')?.getSnapshot())
                .toEqual(expect.arrayContaining([{ machineId, selected: false }, { machineId: peer.machineId, selected: true }]));
            expect(modal.mock.calls[1]?.[0].props).toMatchObject({
                launchInput: { observerMachineId: peer.machineId, initialInput: { subject, rendererDraft: draft } },
            });
            expect(rpc.hostActions).toEqual([]);
            expect(workflows.creates).toEqual([]);
            expect(onClose).not.toHaveBeenCalled();
            const alternate = await mountNative(1, peer.machineId);
            expect(document.querySelector<HTMLInputElement>('input[aria-label="Expect status"]')?.value).toBe('20');
            await typeField('Expect status', '200');
            const add = await alternate.getByRole('button', { name: 'Add check' });
            expect(add.state?.disabled ?? false).toBe(false);
            expect(previews).toEqual([machineId]);
            await act(async () => { await alternate.press(add); });
        } else if (outcome === 'catalogRepublishedDuringWrite') {
            const { t } = await import('@/text');
            const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
            const occurrenceId = 'machine-services-republished';
            let firstSave: Promise<void> | undefined;
            await act(async () => { firstSave = settleThroughSheet(0)({ kind: 'completed', input: setupInput }); });
            await waitForHomeGovernance(() => expect(refusedByHome).toBe(1));
            await act(async () => {
                localCatalog = healthSetupFixture(connection.serverId, serverIdentityId, true,
                    healthContribution, PLUGIN_MANIFEST, machineId, false, { generation: 2, occurrenceId });
                sourceFacts = readSourceFacts([{ machineId, inputs: localCatalog.inputs }]);
                projectionListeners.forEach(listener => listener());
                publishMachineContributionRegistryProjectionInvalidation(scope, 'refresh');
            });
            await waitForHomeGovernance(() => expect(projectionEntry()).toMatchObject({
                kind: 'ready', inputs: { automationEligibleEvents: [{ event: { occurrenceId }, setupAction: { occurrenceId } }] },
            }));
            await act(async () => {
                refuseRepublishedWrite.resolve();
                await firstSave;
            });
            await waitForHomeGovernance(() => expect(screen!.findByType(SurfaceStateCard).props)
                .toMatchObject({
                    diagnosticCode: 'event_watcher_not_owned',
                    reason: t('projects.deployments.monitoring.addCheckCollectorOwnership'),
                    action: { label: t('common.retry') },
                }));
            expect(workflows.rows.size).toBe(0);
            expect(onClose).not.toHaveBeenCalled();
            await act(async () => screen!.findByType(SurfaceStateCard).props.action.onPress());
            await waitForHomeGovernance(() => expect(modal).toHaveBeenCalledTimes(2));
            await act(async () => { await settleThroughSheet(1)({ kind: 'completed', input: setupInput }); });
            await waitForHomeGovernance(() => expect(onClose).toHaveBeenCalledTimes(1));
            expect(workflows.rows.size).toBe(1);
            return;
        } else if (watcherOwnershipChanged || watcherRefreshedDuringWrite) {
            const { t } = await import('@/text');
            expect(refusedByHome).toBe(0);
            const hide = vi.spyOn(Modal, 'hide');
            const sheet = settleThroughSheet(0);
            try {
                await act(async () => {
                    await expect(sheet({ kind: 'completed', input: setupInput })).rejects.toMatchObject(watcherRefreshedDuringWrite
                        ? { code: 'event_watcher_not_current', message: t('workflows.problem.targetUnavailable') }
                        : { code: 'event_watcher_not_owned', message: t('projects.deployments.monitoring.addCheckCollectorOwnership') });
                });
                expect(refusedByHome).toBe(1);
                expect(workflows.rows.size).toBe(0);
                expect(onClose).not.toHaveBeenCalled();
                expect(hide).not.toHaveBeenCalled();
                if (watcherRefreshedDuringWrite) {
                    await act(async () => { await sheet({ kind: 'completed', input: setupInput }); });
                    await waitForHomeGovernance(() => expect(onClose).toHaveBeenCalledTimes(1));
                    expect(workflows.rows.size).toBe(1);
                    expect(hide).toHaveBeenCalledWith('native-add-check');
                }
            } finally { hide.mockRestore(); }
            return;
        } else if (outcome === 'refusedInDraft' || outcome === 'secondCheck') {
            // Open a second Add sheet against the exact revision saved by the first.
            const first = settleThroughSheet(0);
            await act(async () => { await first({ kind: 'completed', input: setupInput }); });
            await waitForHomeGovernance(() => expect(onClose).toHaveBeenCalledTimes(1));
            expect(workflows.creates).toHaveLength(1);
            await screen.unmount();
            screen = await renderScreen(<AddCheckSetup testID="add-check" lifetime={lifetime} seed={seed}
                deploymentEnvironment={deploymentEnvironment} onClose={onClose} />);
            await waitForHomeGovernance(() => expect(modal).toHaveBeenCalledTimes(2));
            const hide = vi.spyOn(Modal, 'hide');
            // The open sheet's settlement slot, as the form reaches it (the form's own rendering is the plugin's test).
            const sheet = settleThroughSheet(1);
            const firstCheck = setupInput.checks[0]!;
            const corrected = { ...setupInput, checks: [{ ...firstCheck,
                config: { endpoint: 'https://production.example.test/ready', expectStatus: 200 } }] };
            if (outcome === 'secondCheck') {
                const secondCheck = { ...corrected.checks[0]!, checkId: 'http-2' };
                await act(async () => {
                    await sheet({ kind: 'completed', input: { ...setupInput, checks: [...setupInput.checks, secondCheck] } });
                });
                const { listWorkflowTriggerPage } = await import('@/sync/domains/workflows/workflowTriggerActions');
                const readback = await listWorkflowTriggerPage({ healthSource: { environmentId: deploymentEnvironment.environmentId } },
                    { accountLifetime: lifetime });
                expect(readback.healthSources).toEqual([expect.objectContaining({
                    sourceInstanceId, enabled: true, source: expect.objectContaining({ checks: [firstCheck, secondCheck] }),
                })]);
                const savedCheck = readback.healthSources?.[0];
                if (!savedCheck) throw new Error('Expected the saved Environment Health source');
                expect(onClose).toHaveBeenCalledTimes(2);
                expect(workflows.creates).toHaveLength(1);
                expect(workflows.reconciles).toHaveLength(1);
                hide.mockRestore();

                const { DeploymentEnvironmentSettingsPanel } = await import('@/components/projects/deployments/DeploymentEnvironmentSettingsPanel');
                const { ServiceCheckPage } = await import('@/components/projects/deployments/ServiceCheckPage');
                const { createDeploymentReadControllerV1 } = await import('@happier-dev/deployments');
                const { createDeploymentReadTransport } = await import('@/components/projects/deployments/deploymentReadTransport');
                const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
                const { createRealAppRouteElement } = await import('@/dev/testkit/render/renderRealAppRoute');
                const { ItemList } = await import('@/components/ui/lists/ItemList');
                const { router } = await import('expo-router');
                const controller = createDeploymentReadControllerV1({
                    scope: { ...lifetime.scope, serverId: deploymentEnvironment.serverId, projectSourceId: deploymentEnvironment.projectSourceId },
                    transport: createDeploymentReadTransport(lifetime),
                });
                const stored = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({
                    serverId: deploymentEnvironment.serverId, id: deploymentEnvironment.environmentId,
                    projectSourceId: deploymentEnvironment.projectSourceId, controllerMachineId: machineId,
                }) });
                const detail = { ...stored, runtimeTargetLink: null, builtInUrls: null, memberVersions: {}, secretRevisions: [] };
                try {
                    await screen.update(<ItemList><DeploymentEnvironmentSettingsPanel detail={detail} controller={controller}
                        definitionDocument={{ document: '', changed: false, change: () => {} }}
                        lifetime={lifetime} demand={{ mounted: true, visible: true, focused: true }}
                        machineName={id => id} environmentTitle={() => null} /></ItemList>);
                    const testId = 'project-deployments.environment.settings.checks-alerts.saved.http-2';
                    await waitForHomeGovernance(() => expect(screen!.findByTestId(testId)).not.toBeNull());
                    const press = (id: string) => act(async () => {
                        const target = screen!.findByTestId(id);
                        const handlePress = target?.props.onPress ?? target?.props.onClick;
                        if (typeof handlePress !== 'function') throw new Error(`Expected a pressable ${id}`);
                        await handlePress({ altKey: false, stopPropagation: () => {} });
                    });
                    await press(testId);
                    const href = vi.mocked(router.push).mock.calls.at(-1)?.[0];
                    if (typeof href !== 'string') throw new Error('Expected the saved check route');
                    const params = Object.fromEntries(new URL(href, 'https://app.test').searchParams);
                    expect(params).toMatchObject({ automation: savedCheck.automationId, trigger: savedCheck.triggerId,
                        check: secondCheck.checkId });

                    const CheckRouteContext = ({ children }: React.PropsWithChildren) => (
                        <PluginSurfaceFocusEligibilityProvider active>{children}</PluginSurfaceFocusEligibilityProvider>
                    );
                    const openCheck = async (address: typeof params) => {
                        router.setParams(address);
                        await screen!.update(await createRealAppRouteElement(ServiceCheckPage, connection.credentials, {
                            contextWrapper: CheckRouteContext,
                        }));
                    };
                    await openCheck(params);
                    await waitForHomeGovernance(() => expect(screen!.getTextContent()).toContain('production.example.test/ready'));
                    expect(screen.getTextContent()).not.toContain('production.example.test/health');

                    if (!checkNowAction) throw new Error('Expected the Check now Action from the observer');
                    const qualifiedActionId = buildQualifiedPluginContributionKey({ pluginId, localId: checkNowAction.id });
                    const respond = rpc.respond;
                    rpc.respond = request => request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE
                        && Reflect.get(Object(request.payload), 'qualifiedActionId') === qualifiedActionId
                        ? { ok: true, result: { status: 'up', observedAt: Date.now(), evidence: {
                            v: 1, items: [{ source: { kind: 'alert', label: 'HTTP' }, author: { kind: 'process' }, text: 'HTTP 200' }],
                        } } } : respond?.(request);
                    const dispatched = rpc.hostActions.length;
                    try {
                        await waitForHomeGovernance(() => expect(screen!.findByTestId('services.check.checkNow')).not.toBeNull());
                        await press('services.check.checkNow');
                        await waitForHomeGovernance(() => {
                            expect(rpc.hostActions.slice(dispatched)).toEqual([expect.objectContaining({
                                action: { pluginId, localId: checkNowAction.id },
                                input: { sourceInstanceId, checkId: secondCheck.checkId },
                            })]);
                            expect(screen!.findByTestId('services.check.checkNow.failed')).toBeNull();
                        });
                    } finally { rpc.respond = respond; }

                    for (const missing of ['unknown-check', '']) {
                        await openCheck({ ...params, check: missing });
                        await waitForHomeGovernance(() => expect(screen!.findByTestId('services.check.page.missing')).not.toBeNull());
                        expect(screen.getTextContent()).not.toContain('production.example.test/ready');
                    }
                } finally {
                    controller.retire();
                    router.setParams({ automation: '', trigger: '', check: '' });
                }
                return;
            }
            const dispatches = rpc.hostActions.length;
            const setupAction = createDeferred<void>();
            heldSetupAction = setupAction.promise;
            let saved: Promise<unknown> = Promise.resolve();
            await act(async () => { saved = sheet({ kind: 'completed', input: corrected }).then(() => 'saved', () => 'refused'); });
            await waitForHomeGovernance(() => expect(rpc.hostActions).toHaveLength(dispatches + 1));
            // A second Save while the write runs is refused at the sheet: one write.
            await expect(sheet({ kind: 'completed', input: corrected })).rejects.toMatchObject({ code: 'stale_surface' });
            const [{ id, templateVersion, ...row }] = [...workflows.rows.values()];
            workflows.rows.set(id, { id, ...row, templateVersion: templateVersion + 1 });
            await act(async () => { setupAction.resolve(); });
            await expect(saved).resolves.toBe('refused');
            // A concurrent save makes this draft stale. The refusal stays in the open sheet.
            expect(replies.at(-1)).toMatchObject({ code: 'currentness_conflict', details: { revision: templateVersion + 1 } });
            expect(workflows.reconciles).toHaveLength(0);
            expect(rpc.hostActions).toHaveLength(dispatches + 1);
            expect(workflows.creates).toHaveLength(1);
            expect(onClose).toHaveBeenCalledTimes(1);
            expect(hide).not.toHaveBeenCalled();
            expect(screen.findByTestId('add-check.failed')).toBeNull();
            // The draft is still the sheet's: Cancel closes it and writes nothing.
            await act(async () => { await sheet({ kind: 'cancelled' }); });
            await waitForHomeGovernance(() => expect(onClose).toHaveBeenCalledTimes(2));
            expect(hide).toHaveBeenCalledWith('native-add-check');
            expect(workflows.creates).toHaveLength(1);
            hide.mockRestore();
            return;
        } else {
            const settle: unknown = Reflect.get(Object(modal.mock.calls.at(-1)?.[0].props), 'onSettle');
            if (typeof settle !== 'function') throw new Error('Expected native setup settlement');
            await act(async () => {
                formReply = settle(outcome === 'cancelled' ? { kind: 'cancelled' } : { kind: 'completed', input: setupInput });
            });
        }
        if (outcome === 'invalidDefinition') {
            const { describeWorkflowOperationProblem } = await import('@/components/workflows/presentation/workflowProblemPresentation');
            await expect(formReply).resolves.toMatchObject({
                code: 'invalid_input', message: describeWorkflowOperationProblem('invalid_input').message,
            });
            expect(workflows.rows.size).toBe(0);
            expect(onClose).not.toHaveBeenCalled();
            return;
        }
        if (outcome === 'replyLostAndCompensated') {
            // Nothing was saved: the open form takes the typed failure back for another Save.
            await expect(formReply).resolves.toMatchObject({ code: expect.any(String), message: expect.any(String) });
            expect(screen.findByTestId('add-check.failed')).toBeNull();
            expect(workflows.creates).toHaveLength(1);
            expect(workflows.rows.size).toBe(0);
            expect(onClose).not.toHaveBeenCalled();
            return;
        }
        if (outcome === 'replyLostAfterSave') {
            const { t } = await import('@/text');
            const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
            await waitForHomeGovernance(() => expect(screen!.findByTestId('add-check.failed')).not.toBeNull());
            expect(workflows.creates).toHaveLength(1);
            const card = screen.findByType(SurfaceStateCard);
            expect(card.props.action?.label).toBe(t('common.close'));
            expect(card.props.diagnosticCode).toBe('workflow_outcome_unresolved');
            expect(savedWithoutReceipt).toBe(true);
            expect(workflows.rows.size).toBe(1);
            await act(async () => { card.props.action?.onPress(); });
            expect(onClose).toHaveBeenCalledTimes(1);
            expect(workflows.creates).toHaveLength(1);
            return;
        }
        await waitForHomeGovernance(() => expect(onClose).toHaveBeenCalledTimes(1));
        if (outcome === 'cancelled') {
            expect(rpc.hostActions).toEqual([]);
            expect(workflows.creates).toEqual([]);
        } else {
            expect(rpc.hostActions).toHaveLength(1);
            expect(workflows.creates).toHaveLength(1);
            const { listWorkflowTriggerPage, updateWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
            const query = { healthSource: { sourceInstanceIds: [sourceInstanceId] } };
            const options = { accountLifetime: lifetime };
            const saved = await listWorkflowTriggerPage(query, options);
            expect(saved.healthSources).toEqual([expect.objectContaining({
                sourceInstanceId, enabled: true, source: expect.objectContaining({ subject, checks: setupInput.checks }),
            })]);
            expect([...workflows.rows.values()]).toEqual([expect.objectContaining({
                observationOnly: { kind: 'observationOnly', templateVersion: 1, deploymentEnvironment },
                triggers: [expect.objectContaining({ observation: expect.objectContaining({
                    watcher: expect.objectContaining({ machineId: peer?.machineId ?? machineId }),
                }) })],
            })]);
            if (outcome === 'submitted') {
                const savedSource = saved.healthSources?.[0];
                if (!savedSource) throw new Error('Expected a saved Environment check');
                const definition = workflows.rows.get(savedSource.automationId);
                if (!definition) throw new Error('Expected the saved Automation definition');
                await updateWorkflowTrigger({ automationId: savedSource.automationId,
                    expectedRevision: definition.templateVersion, patch: { enabled: false } }, options);
                expect((await listWorkflowTriggerPage(query, options)).healthSources)
                    .toEqual([expect.objectContaining({ sourceInstanceId, enabled: false })]);
            }
        }
    } finally {
        alternateProjection.resolve();
        schemaResponse.resolve();
        refuseRepublishedWrite.resolve();
        await nativeForm?.dispose();
        await screen?.unmount();
        modal.mockRestore();
        disposeProjection();
        clearDaemonMergedProjectionCacheForTests();
        await connection.dispose();
        disposeLoader();
    }
});

// WF-EVENT-TRIGGER-1115: the workflow editor's Runs on Machine is the new Event's watcher, and a catalog that cannot offer
// an Event says why with a way forward instead of an empty picker.
it.each([
    { catalog: 'events' },
    { catalog: 'gitEvent' },
    { catalog: 'empty' },
    { catalog: 'noMachine' },
    { catalog: 'savedCheckFrom' },
] as const)('authors a new Event from the Runs on Machine (catalog=$catalog)', async ({ catalog }) => {
    const { InlinePluginEventEditor, PluginEventAutomationEditor } = await import('./PluginEventAutomationEditor');
    const { TriggerPluginEventRows } = await import('@/components/workflows/triggers/TriggerPluginEventRows');
    const { t } = await import('@/text');
    const accountId = `event-runs-on-${catalog}`;
    const serverIdentityId = `srv_event_runs_on_${catalog}`;
    const gitInstallation = catalog === 'gitEvent';
    const gitMaterialization = {
        serverIdentityId, machineId: 'eadc2422-b42b-478d-97b1-af9b530d5f09',
        pluginId: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version, materializationId: 'git-installation',
        sourceClass: 'gitRepository', portableRelease: false, enabled: true, trustState: 'trusted', uiArtifacts: [], observedAt: 1,
    } as const;
    const http = createHomeHubArtifactHttpBoundary(accountId, undefined, gitInstallation ? {
        pluginMaterializations: { availabilityCursor: 1, snapshots: [{
            serverIdentityId, machineId: gitMaterialization.machineId, materializations: [gitMaterialization],
        }] },
    } : undefined);
    const features = createRootLayoutFeaturesResponse(gitInstallation ? {
        features: { plugins: { enabled: true } }, capabilities: { serverIdentity: { serverIdentityId } },
    } : undefined);
    const connection = await restoreServerAccountForTest({ serverUrl: `https://event-runs-on-${catalog}.test`,
        serverIdentityId, accountId, request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
            return http.request(input, init);
        } });
    const { storage } = await import('@/sync/domains/state/storage');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
    const { readPluginUiExecutionOriginCandidates } = await import('@/sync/domains/plugins/ui/projectionUnion');
    const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected Runs on Account');
    const { event, fresh, projection, inputs, machineId, pluginId } = catalog === 'savedCheckFrom'
        ? healthSetupFixture(connection.serverId, serverIdentityId, true,
            { eventId: HEALTH_CHECK_EVENT_REFS_V1.status.localId, actionId: 'health/setup' })
        : gitInstallation ? healthSetupFixture(connection.serverId, serverIdentityId, false, undefined, undefined,
            gitMaterialization.machineId, false, { generation: 1, occurrenceId: 'git-current', gitMaterializationId: gitMaterialization.materializationId })
            : healthSetupFixture(connection.serverId, serverIdentityId);
    const sourceFacts = readPluginUiExecutionOriginCandidates({ pluginId, projection: inputs.pluginUiProjection,
        members: [{ machineId, serverId: connection.serverId, serverIdentityId,
            projection: inputs.pluginUiProjection, phase: 'current', interactionEnabled: true,
            ...(gitInstallation ? { materializationsByPluginId: { [pluginId]: gitMaterialization } } : {}) }] });
    const disposeProjection = publishCommittedAppShellPluginUiProjection(() => inputs.pluginUiProjection,
        id => id === pluginId ? sourceFacts : null);
    rpc.respond = request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
        ? { protocolVersion: 1, projection,
            automationEligibleEvents: gitInstallation || catalog === 'events' || catalog === 'savedCheckFrom' ? [event] : [] } : undefined;
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        storage.getState().applyMachines([createMachineFixture({ ...fresh.machineTarget.machine, presenceProtocolVersion: 1,
            metadata: { host: 'Runs on studio', platform: 'linux', happyCliVersion: '0.3.0',
                happyHomeDir: '/home/runs-on', homeDir: '/home/runs-on' } })], true, { sourceServerId: connection.serverId });
        if (catalog === 'savedCheckFrom') {
            const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
            const { AutomationTriggerIdSchema, AutomationTriggerRevisionSchema } = await import('@happier-dev/protocol/automations/automationTriggerIdentity');
            const onSettled = vi.fn();
            const subject = { kind: 'environment' as const, environmentId: 'production' };
            const sourceConfig = HealthCheckSetupInputV1ProtocolSchema.parse({ v: 1, subject,
                checks: [{ checkId: 'http', kind: { pluginId, localId: 'http' }, binding: { kind: 'healthCheck' },
                    config: { endpoint: 'https://production.example.test/health', expectStatus: 200 },
                    periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1 }],
            });
            const triggerId = AutomationTriggerIdSchema.parse('262544ff-0dc8-4240-9462-89784070f591');
            screen = await renderScreen(<PluginEventAutomationEditor automationId="check" clientId={triggerId} value={null}
                seed={{ automationId: 'check', triggerId, expectedTriggerRevision: AutomationTriggerRevisionSchema.parse(1), enabled: true,
                    eventRef: event.event.identity, source: { v: 1, sourceInstanceId: createHealthCheckSourceInstanceIdV1(subject),
                        sourceContractVersion: 1, sourceConfig, displayLabel: 'Saved health checks' },
                    observation: { kind: 'checkpointedPull', watcherMaterializationRef: {
                        machineId, pluginId, materializationId: 'machine-services-observer',
                    } }, filter: null, maximumObservationAgeMs: null }} serverId={connection.serverId}
                authoringMachineId={machineId} savedSourceSetup={{ chooseWatcher: true, input: { selectedCheckId: 'http' },
                    onSettled, renderUnavailable: () => null }} onComplete={() => {}} onCancel={() => {}} />);
            await waitForHomeGovernance(() => {
                const proceed = screen!.findAllByType(RoundButton).find(button => button.props.title === t('common.continue'));
                expect(proceed?.props.disabled).toBe(false);
                expect(screen!.getTextContent()).toContain('Runs on studio');
            });
            expect(onSettled).not.toHaveBeenCalled();
            return;
        }
        screen = await renderScreen(<TriggerPluginEventRows testID="runs-on-trigger" when={{ kind: 'pluginEvent', value: null }}
            onChange={() => {}} machineId={catalog === 'noMachine' ? null : machineId} serverId={connection.serverId} editing />);
        const model = () => screen!.findByType(InlinePluginEventEditor).props.model;
        if (catalog === 'noMachine') {
            // No Machine means no catalog to read: the editor names the missing choice rather than an unreachable picker.
            expect(model().eventCatalogStatus).toBe('idle');
            expect(screen.getTextContent()).toContain(t('automations.form.trigger.eventCatalogNeedsMachine'));
            expect(screen.findAllHostsByTestId('automation-event-picker')).toHaveLength(0);
            return;
        }
        await waitForHomeGovernance(() => expect(model().eventCatalogStatus).toBe('ready'));
        if (catalog === 'empty') {
            expect(screen.getTextContent()).toContain(t('automations.form.trigger.noEventSourcesOnMachine', { machine: 'Runs on studio' }));
            expect(screen.findAllHostsByTestId('automation-event-picker')).toHaveLength(0);
            expect(screen.findAllHostsByTestId('automation-event-add-from-store')).not.toHaveLength(0);
            return;
        }
        const listedEvent = model().eligibleEvents.find(row => row.event.id === event.event.id);
        expect(listedEvent).toBeDefined();
        await act(async () => { model().selectEvent(listedEvent!); });
        // The person never opened the watcher picker: the Runs on Machine's installation is already chosen.
        await waitForHomeGovernance(() => expect(model().selectedWatcherOrigin, JSON.stringify({
            watcherCandidates: model().watcherCandidates, watcherFailures: model().watcherFailures,
        })).toEqual(fresh.origin));
    } finally {
        await screen?.unmount();
        disposeProjection();
        clearDaemonMergedProjectionCacheForTests();
        await connection.dispose();
    }
});

it('handles Telemetry regression Deployment succeeded setup for Home-hosted, multi-Machine unplaced, and zero-Machine environments', async () => {
    const { InlinePluginEventEditor, PluginEventAutomationEditor } = await import('./PluginEventAutomationEditor');
    const { TriggerPluginEventRows } = await import('@/components/workflows/triggers/TriggerPluginEventRows');
    const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
    const { subjectStarterEventSeed } = await import('@/components/workflows/triggers/subjectTriggerStarters');
    const { t } = await import('@/text');
    const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const disposeLoader = await installRealActionExecutorModuleLoader();
    const accountId = 'telemetry-regression-deployment-succeeded';
    const serverIdentityId = 'srv_telemetry_regression_succeeded';
    const collectorMachineId = 'eadc2422-b42b-478d-97b1-af9b530d5f08';
    const peerMachineId = '9a09f742-81c9-4e1a-b73e-44d4db9f7602';
    const http = createHomeHubArtifactHttpBoundary(accountId);
    let exactIntentRead: unknown = null;
    const connection = await restoreServerAccountForTest({
        serverUrl: 'https://telemetry-regression-succeeded.test',
        serverIdentityId,
        accountId,
        machineId: collectorMachineId,
        peerMachineIds: [peerMachineId],
        request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'] && exactIntentRead) {
                return Response.json(exactIntentRead);
            }
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            return http.request(input, init);
        },
    });
    const { storage } = await import('@/sync/domains/state/storage');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
    const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    const { readPluginUiExecutionOriginCandidates } = await import('@/sync/domains/plugins/ui/projectionUnion');
    const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected Telemetry regression Account');

    const collector = healthSetupFixture(connection.serverId, serverIdentityId, false,
        { eventId: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded.localId, actionId: 'deployment-succeeded/setup' },
        PLUGIN_MANIFEST, collectorMachineId);
    const peer = healthSetupFixture(connection.serverId, serverIdentityId, false,
        { eventId: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded.localId, actionId: 'deployment-succeeded/setup' },
        PLUGIN_MANIFEST, peerMachineId);
    const { pluginId } = collector;
    const admitted = ingestPluginManifestV2(PLUGIN_MANIFEST);
    if (!admitted.ok) throw new Error('Expected admitted Machine services declaration');
    const declarationDigestSha256: `sha256:${string}` = `sha256:${'e'.repeat(64)}`;
    const guidedIntentRead: PluginAccountAvailabilityIntentReadResponseV1 = {
        availabilityCursor: 1,
        hostingCapability: { enabled: false },
        intent: { pluginId, enabled: true, desiredVersion: null, offlineUiHosting: 'disabled', writableCollections: [], revision: 'telemetry-regression' },
        release: null,
        uiArtifacts: [],
        packageAssets: [],
        currentDeclaration: null,
        machineDeclarations: [
            { machineId: collectorMachineId, machineInstallationId: 'collector-installation', declaration: { declarationDigestSha256 } },
            { machineId: peerMachineId, machineInstallationId: 'peer-installation', declaration: { declarationDigestSha256 } },
        ],
    };
    exactIntentRead = { ...guidedIntentRead, declarationBodies: [{ declarationDigestSha256, manifest: admitted.manifest }] };
    replacePluginAccountAvailabilityProjection({
        scope: lifetime.scope,
        snapshot: { availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId, response: guidedIntentRead }] },
    });

    const singleSourceFacts = readPluginUiExecutionOriginCandidates({
        pluginId,
        projection: collector.inputs.pluginUiProjection,
        members: [{
            machineId: collectorMachineId, serverId: connection.serverId, serverIdentityId,
            projection: collector.inputs.pluginUiProjection, phase: 'current', interactionEnabled: true,
        }],
    });
    const multiSourceFacts = readPluginUiExecutionOriginCandidates({
        pluginId,
        projection: collector.inputs.pluginUiProjection,
        members: [
            { machineId: collectorMachineId, serverId: connection.serverId, serverIdentityId,
                projection: collector.inputs.pluginUiProjection, phase: 'current', interactionEnabled: true },
            { machineId: peerMachineId, serverId: connection.serverId, serverIdentityId,
                projection: peer.inputs.pluginUiProjection, phase: 'current', interactionEnabled: true },
        ],
    });
    let disposeProjection = publishCommittedAppShellPluginUiProjection(
        () => collector.inputs.pluginUiProjection,
        id => id === pluginId ? singleSourceFacts : null,
    );

    const setupInput = { v: 1 as const, serverId: connection.serverId, environmentId: 'env-hosted-fa35' };
    const submitted: unknown[] = [];
    rpc.respond = request => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            const target = request.machineId === peerMachineId ? peer : collector;
            return { protocolVersion: 1, projection: target.projection, automationEligibleEvents: [target.event] };
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
            return { ok: true, inputSchema: collector.event.setupAction.inputSchema };
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
            const input = DeploymentReceiptEventSetupV1Schema.parse(Reflect.get(Object(request.payload), 'input'));
            submitted.push(input);
            return {
                ok: true,
                result: {
                    v: 1,
                    sourceInstanceId: `deployment-${input.environmentId}-succeeded`,
                    sourceContractVersion: 1,
                    sourceConfig: { ...input, observingSince: 1 },
                    displayLabel: input.environmentId,
                },
            };
        }
        return undefined;
    };

    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    const press = (id: string) => pressTestInstanceAsync(
        screen?.findAllByType(RoundButton).find(row => row.props.testID === id)
            ?? screen?.findAllByType(HappierPressable).find(row => row.props.testID === id),
        id,
    );
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        const collectorMachine = createMachineFixture({
            ...collector.fresh.machineTarget.machine,
            presenceProtocolVersion: 1,
            metadata: { host: 'Telemetry Collector', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/home/collector', homeDir: '/home/collector' },
        });
        const peerMachine = createMachineFixture({
            ...peer.fresh.machineTarget.machine,
            presenceProtocolVersion: 1,
            metadata: { host: 'Peer Watcher', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/home/peer', homeDir: '/home/peer' },
        });
        storage.getState().applyMachines([collectorMachine], true, { sourceServerId: connection.serverId });

        // 1) Home-hosted Environment (`machineId: null` from `/workflows/new`, `monitoringMachineId: collectorMachineId`
        //    from `useOpenTelemetryRegressionWorkflow`): loads catalog, auto-selects the Machine and Deployment succeeded,
        //    configures source, and enables Done.
        const hostedSeed = subjectStarterEventSeed('deploymentSucceeded', {
            deploymentEnvironment: { serverId: connection.serverId, projectSourceId: 'source-fa35', environmentId: setupInput.environmentId },
            controllerMachineId: collectorMachineId,
        });
        const completed: unknown[] = [];
        screen = await renderScreen(
            <TriggerPluginEventRows
                testID="regression-trigger"
                when={{ kind: 'pluginEvent', value: null, eventRef: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded }}
                onChange={next => completed.push(next)}
                machineId={null}
                serverId={connection.serverId}
                initialEventSeed={hostedSeed}
                editing
            />,
        );
        await waitForHomeGovernance(() => {
            const configure = screen!.findAllByType(HappierPressable).find(row => row.props.testID === 'automation-event-configure-source');
            expect(configure?.props.disabled).toBe(false);
        });
        expect(screen.findAllByTestId('automation-event-catalog-status')).toHaveLength(0);
        await press('automation-event-configure-source');
        await waitForHomeGovernance(() => {
            const done = screen!.findAllByType(RoundButton).find(row => row.props.testID === 'automation-plugin-event-done');
            expect(done?.props.disabled).toBe(false);
            expect(screen!.findByType(InlinePluginEventEditor).props.model.createDraft).not.toBeNull();
        });
        expect(submitted).toEqual([setupInput]);
        await press('automation-plugin-event-done');
        expect(completed).toHaveLength(1);
        await screen.unmount();
        screen = undefined;

        // 2) Unplaced multi-Machine case (`authoringMachineId: null`, no `monitoringMachineId`, 2 eligible Machines):
        //    renders the watcher picker while catalog is idle so choosing one loads the catalog and enables Done.
        disposeProjection();
        storage.getState().applyMachines([collectorMachine, peerMachine], true, { sourceServerId: connection.serverId });
        disposeProjection = publishCommittedAppShellPluginUiProjection(
            () => collector.inputs.pluginUiProjection,
            id => id === pluginId ? multiSourceFacts : null,
        );
        const unplacedSeed = subjectStarterEventSeed('deploymentSucceeded', {
            deploymentEnvironment: { serverId: connection.serverId, projectSourceId: 'source-fa35', environmentId: setupInput.environmentId },
        });
        expect(unplacedSeed?.monitoringMachineId).toBeUndefined();
        screen = await renderScreen(
            <PluginEventAutomationEditor
                automationId="new-regression"
                clientId="multi-machine"
                value={null}
                seed={null}
                initialEventRef={DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded}
                initialSetupSeed={unplacedSeed}
                authoringMachineId={null}
                serverId={connection.serverId}
                onComplete={vi.fn()}
                onCancel={vi.fn()}
            />,
        );
        await waitForHomeGovernance(() => {
            expect(screen!.findByTestId('automation-event-watcher-picker')).not.toBeNull();
            expect(screen!.findByType(InlinePluginEventEditor).props.model.watcherCandidates).toHaveLength(2);
        });
        expect(screen.findAllByType(RoundButton).find(row => row.props.testID === 'automation-plugin-event-done')?.props.disabled).toBe(true);
        await act(async () => {
            const model = screen!.findByType(InlinePluginEventEditor).props.model;
            model.selectWatcher(model.watcherCandidates[0]!);
        });
        await waitForHomeGovernance(() => {
            const configure = screen!.findAllByType(HappierPressable).find(row => row.props.testID === 'automation-event-configure-source');
            expect(configure?.props.disabled).toBe(false);
        });
        await press('automation-event-configure-source');
        await waitForHomeGovernance(() => {
            const done = screen!.findAllByType(RoundButton).find(row => row.props.testID === 'automation-plugin-event-done');
            expect(done?.props.disabled).toBe(false);
            expect(screen!.findByType(InlinePluginEventEditor).props.model.createDraft).not.toBeNull();
        });
        await screen.unmount();
        screen = undefined;

        // 3) Zero-Machine case (`authoringMachineId: null`, 0 eligible Machines):
        //    shows automation-event-catalog-status and keeps Done disabled (fail closed).
        disposeProjection();
        storage.getState().applyMachines([], true, { sourceServerId: connection.serverId });
        disposeProjection = publishCommittedAppShellPluginUiProjection(
            () => collector.inputs.pluginUiProjection,
            () => null,
        );
        screen = await renderScreen(
            <PluginEventAutomationEditor
                automationId="new-regression"
                clientId="zero-machine"
                value={null}
                seed={null}
                initialEventRef={DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded}
                initialSetupSeed={unplacedSeed}
                authoringMachineId={null}
                serverId={connection.serverId}
                onComplete={vi.fn()}
                onCancel={vi.fn()}
            />,
        );
        expect(screen.findByTestId('automation-event-catalog-status')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('automations.form.trigger.eventCatalogNeedsMachine'));
        expect(screen.findAllByTestId('automation-event-watcher-picker')).toHaveLength(0);
        expect(screen.findAllByType(RoundButton).find(row => row.props.testID === 'automation-plugin-event-done')?.props.disabled).toBe(true);
        expect(screen.findByType(InlinePluginEventEditor).props.model.createDraft).toBeNull();
    } finally {
        await screen?.unmount();
        disposeProjection();
        disposeLoader();
        clearDaemonMergedProjectionCacheForTests();
        await connection.dispose();
    }
});

});
