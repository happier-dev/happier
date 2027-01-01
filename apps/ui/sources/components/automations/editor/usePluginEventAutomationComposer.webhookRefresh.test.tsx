import * as React from 'react';
import { act } from 'react-test-renderer';
import { Pressable } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema,
    PluginProjectionV2Schema,
    type DaemonContributionRegistryProjectionAutomationEligibleEventV1,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import {
    AutomationTriggerIdSchema} from '@happier-dev/protocol/automations/automationTriggerIdentity';
import {
    PluginEventAutomationSetupResultV1Schema} from '@happier-dev/protocol/automations/event-setup-result';
import {
    PluginAccountAvailabilityIntentReadResponseV1Schema,
    PluginMachineMaterializationV1Schema} from '@happier-dev/protocol/plugins/availability/v1';
import { getPluginMachineExecutionOriginRef } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { FOLDER_FILE_ARRIVED_EVENT_REF_V1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import {
    PluginWebhookEndpointIdV1Schema} from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import {
    getActionSpec} from '@happier-dev/protocol/actions/actionSpecs';

import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';

import type { ActionInputFormModalProps } from '@/components/plugins/actions/ActionInputFormModal';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import type { DaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import type { DaemonMergedProjectionPhase } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createMachineFixture, createPlainMachineRowFixture, createPlainSharedMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { t } from '@/text';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';

import type { PluginEventAutomationEditSeed } from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import type { AutomationPluginEventDefinitionTrigger, AutomationTriggerDefinitionInput } from '@happier-dev/protocol/automations/automationTriggerDefinition';

const PLUGIN_ID = 'acme.github';
const EVENT_LOCAL_ID = 'events/repository';
const SETUP_ACTION_LOCAL_ID = 'setup/repository-source';
const WEBHOOK_LOCAL_ID = 'webhooks/repository';
const WEBHOOK_ENDPOINT_ID = 'wh_ep_AAAAAAAAAAAAAAAAAAAAAQ';
const SOURCE_INSTANCE_ID = 'repository:42';
let serverId: string;
const SERVER_URL = 'https://webhook-composer.test';
const SERVER_IDENTITY_ID = 'srv_account_a';
const WATCHER_MACHINE_ID = 'watcher-machine';
const MATERIALIZATION_ID = 'github-materialization-a';

// Expo publishes external URL entries to the real workspace.
const expoUrl = vi.hoisted(() => ({ current: '/', resetParams: () => {} }));
function enterExpoUrl(href: string) {
    expoUrl.current = href;
    expoUrl.resetParams();
}

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const boundary = createExpoRouterMock({
        pathname: () => expoUrl.current.split('?')[0]!,
        params: () => Object.fromEntries(new URLSearchParams(expoUrl.current.split('?')[1])),
        segments: () => expoUrl.current.split('?')[0]!.split('/').filter(Boolean),
        router: { push: href => enterExpoUrl(String(href)) },
    });
    expoUrl.resetParams = boundary.resetParams;
    return boundary.module;
});

// The dialog painter is a platform boundary; setup, selection and composer remain real.
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

// The Event picker uses the native list recycler.
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
installDisconnectedServerSocketBoundary();
// The portal is a native boundary; the pushed Event page and its composer stay real.
vi.mock('@/components/ui/popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal, { maxHeight: 640, maxWidth: 280, placement: 'bottom' }));
const { publishDaemonMergedProjectionInputs } = await import('@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { readPluginUiExecutionOriginCandidates } = await import('@/sync/domains/plugins/ui/projectionUnion');
const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
const { getPluginExecutionOriginCandidateOrigin, isPluginMachineExecutionOriginCandidateSelectable } = await import('@/sync/domains/machines/administration/pluginExecutionOrigin');
const { usePluginEventAutomationComposer } = await import('./usePluginEventAutomationComposer');
const endpointReadPath = getActionSpec('plugin.webhook.endpoint.read').serverTransport!.path;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
let restoreActionLoader: (() => void) | null = null;
const editorProjectionReads: string[] = [];
const offlineEditorWatchers = new Set<string>();
let setupEvent: DaemonContributionRegistryProjectionAutomationEligibleEventV1 | null = null;
let beforeEditorProjectionReply: (() => Promise<void>) | null = null;

// The machine RPC transport is a process boundary; catalog/cache/hook/editor logic stays real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
    return { machineRpcWithServerScope: async (request: Readonly<{ method: string; machineId: string }>) => {
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
            return { ok: true, inputSchema: (watcherEvents.get(request.machineId) ?? setupEvent ?? eligibleEvent()).setupAction.inputSchema };
        }
        if (request.method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return { ok: false, code: 'method_not_found' };
        }
        editorProjectionReads.push(request.machineId);
        if (beforeEditorProjectionReply) await beforeEditorProjectionReply();
        if (offlineEditorWatchers.has(request.machineId)) return { ok: false, code: 'machine_offline' };
        const watcherEvent = watcherEvents.get(request.machineId);
        if (watcherEvent) return { protocolVersion: 1, projection: setupProjection(watcherEvent), automationEligibleEvents: [watcherEvent] };
        return { protocolVersion: 1, projection: setupEvent ? setupProjection(setupEvent) : PluginProjectionV2Schema.parse({ v: 2, generation: 0 }),
            automationEligibleEvents: [setupEvent ?? eligibleEvent()] };
    } };
});

const watcherEvents = new Map<string, DaemonContributionRegistryProjectionAutomationEligibleEventV1>();

function endpointReads() {
    return harness.requestsFor(endpointReadPath);
}

function watcherMaterialization() {
    return PluginMachineMaterializationV1Schema.parse({
        serverIdentityId: SERVER_IDENTITY_ID,
        machineId: WATCHER_MACHINE_ID,
        materializationId: MATERIALIZATION_ID,
        pluginId: PLUGIN_ID,
        version: '1.0.0',
        sourceClass: 'registryPackage',
        portableRelease: true,
        archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
        uiArtifacts: [],
        enabled: true,
        trustState: 'trusted',
        observedAt: 1,
    });
}

const stableMaterialization = watcherMaterialization();
const availabilityResponse = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
    availabilityCursor: 1,
    hostingCapability: { enabled: false },
    intent: {
        pluginId: PLUGIN_ID, desiredVersion: '1.0.0', enabled: true,
        offlineUiHosting: 'disabled', writableCollections: [], revision: 'intent-1',
    },
    release: {
        ref: { pluginId: PLUGIN_ID, version: '1.0.0' },
        archiveDigestSha256: stableMaterialization.archiveDigestSha256,
        normalizedManifest: {
            schemaVersion: 2, id: PLUGIN_ID, version: '1.0.0', displayName: 'GitHub',
            engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: {},
        },
        collectionContracts: [], uiSlots: [],
        packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] },
    },
    packageAssets: [], uiArtifacts: [],
});

function eligibleEvent(): DaemonContributionRegistryProjectionAutomationEligibleEventV1 {
    return DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
        webhookEndpointSetup: { kind: 'accountEndpointV1', credential: 'serverGenerated' },
        event: {
            id: `${PLUGIN_ID}/${EVENT_LOCAL_ID}`,
            identity: { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID },
            occurrenceId: 'github-generation-a',
            sourceCustody: { kind: 'development', registeredRootId: 'github-root-a' },
            title: 'Repository updates',
            description: null,
            payloadSchema: {
                type: 'object',
                properties: { eventId: { type: 'string' } },
                required: ['eventId'],
                additionalProperties: false,
            },
            automation: {
                v: 1,
                eligible: true,
                source: {
                    sourceContractVersion: 3,
                    supportedObservationTransports: ['checkpointedPull', 'durablePush'],
                    sourceConfigSchema: {
                        type: 'object',
                        properties: { repositoryId: { type: 'string', minLength: 1 } },
                        required: ['repositoryId'],
                        additionalProperties: false,
                    },
                    setupActionRef: { pluginId: PLUGIN_ID, localId: SETUP_ACTION_LOCAL_ID },
                    webhookContributionRef: { pluginId: PLUGIN_ID, localId: WEBHOOK_LOCAL_ID },
                },
            },
        },
        setupAction: {
            id: `${PLUGIN_ID}/${SETUP_ACTION_LOCAL_ID}`,
            identity: { pluginId: PLUGIN_ID, localId: SETUP_ACTION_LOCAL_ID },
            occurrenceId: 'github-generation-a',
            title: 'Configure repository source',
            description: null,
            inputSchema: { type: 'object', additionalProperties: false },
            inputHints: null,
        },
    });
}

function eligibleEventWithSetupSurface(
    projectionGeneration: number,
    rendererLocalId: string,
): DaemonContributionRegistryProjectionAutomationEligibleEventV1 {
    const event = eligibleEvent();
    return DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
        ...event,
        event: {
            ...event.event,
            automation: {
                ...event.event.automation,
                source: {
                    ...event.event.automation.source,
                    setupSurface: { renderer: rendererLocalId },
                },
            },
        },
        setupSurface: {
            contribution: event.event.identity,
            occurrenceId: event.event.occurrenceId,
            projectionGeneration,
            rendererChain: [{ pluginId: PLUGIN_ID, localId: rendererLocalId }],
            selectedRenderer: {
                identity: { pluginId: PLUGIN_ID, localId: rendererLocalId },
                renderer: { kind: 'hostedWeb', contributionId: rendererLocalId,
                    source: { kind: 'artifact', artifact: rendererLocalId }, requiredHostMethods: [] },
                availability: { state: 'available', reason: 'available', diagnostics: [] },
            },
            executionOrigin: {
                serverIdentityId: SERVER_IDENTITY_ID,
                materializationRef: {
                    machineId: WATCHER_MACHINE_ID,
                    materializationId: MATERIALIZATION_ID,
                    pluginId: PLUGIN_ID,
                },
            },
            resourceCapability: { readable: true, dynamic: true },
            contributorTargetedContributions: {
                target: {
                    pluginId: PLUGIN_ID,
                    occurrenceId: event.event.occurrenceId,
                    sourceCustody: event.event.sourceCustody,
                },
                points: [],
            },
        },
    });
}

function setupProjection(event: DaemonContributionRegistryProjectionAutomationEligibleEventV1) {
    const pluginId = event.event.identity.pluginId;
    return PluginProjectionV2Schema.parse({
        v: 2, generation: 0,
        installedPackagesById: { [pluginId]: {
            id: pluginId, displayName: pluginId, version: '1.0.0', enabled: true,
            source: { kind: 'path', locator: '/sources/' + pluginId },
            occurrenceId: event.event.occurrenceId, sourceCustody: event.event.sourceCustody,
            executionOrigin: event.observationBinding?.executionOrigin,
        } },
        actionsById: { [event.setupAction.id]: {
            id: event.setupAction.identity.localId, pluginId,
            occurrenceId: event.setupAction.occurrenceId, title: event.setupAction.title,
            scopes: ['settings'], surfaces: ['plugin'], execution: { target: 'daemon' },
            placementBindings: [], priority: 0, dangerLevel: 'safe', available: true,
            inputHints: event.setupAction.inputHints ?? undefined,
            executionOrigin: event.observationBinding?.executionOrigin,
        } },
    });
}

function projectionInputs(
    event: DaemonContributionRegistryProjectionAutomationEligibleEventV1,
): DaemonMergedProjectionInputs {
    return {
        ...publishDaemonMergedProjectionInputs({ projection: setupEvent ? setupProjection(setupEvent) : PluginProjectionV2Schema.parse({ v: 2, generation: 0 }), automationEligibleEvents: [event] }),
        ...(setupEvent ? {} : { pluginProjectionV2: null }),
        registryDiagnostics: [],
    };
}

function editSeed(
    event: DaemonContributionRegistryProjectionAutomationEligibleEventV1,
): PluginEventAutomationEditSeed {
    const source = PluginEventAutomationSetupResultV1Schema.parse({
        v: 1,
        sourceInstanceId: SOURCE_INSTANCE_ID,
        sourceContractVersion: 3,
        sourceConfig: { repositoryId: '42' },
        displayLabel: 'acme/widgets',
    });
    return {
        automationId: 'automation-event-1',
        triggerId: AutomationTriggerIdSchema.parse('trigger-event-1'),
        expectedTriggerRevision: 4,
        enabled: true,
        eventRef: event.event.identity,
        source,
        observation: {
            kind: 'durablePush',
            webhookEndpointId: PluginWebhookEndpointIdV1Schema.parse(WEBHOOK_ENDPOINT_ID),
            webhookRoutingSourceInstanceId: SOURCE_INSTANCE_ID,
        },
        filter: null,
        maximumObservationAgeMs: null,
    };
}

function endpointReadResult(readiness: 'providerConfirmationRequired' | 'ready' = 'providerConfirmationRequired') {
    return {
        webhookEndpointId: WEBHOOK_ENDPOINT_ID,
        revision: 3,
        contribution: { pluginId: PLUGIN_ID, localId: WEBHOOK_LOCAL_ID },
        targetMaterialization: {
            machineId: WATCHER_MACHINE_ID,
            materializationId: MATERIALIZATION_ID,
            pluginId: PLUGIN_ID,
        },
        sourceInstanceId: SOURCE_INSTANCE_ID,
        routing: 'accountEndpoint',
        readiness,
        publicUrl: 'https://example.test/v1/plugins/webhooks/opaque-route',
        createdAt: 1_700_000_000_000,
    };
}

async function configureSeededComposer(event = eligibleEvent(), seed = editSeed(event)) {
    harness.answer(serverId, endpointReadPath, { body: endpointReadResult() });
    const inputs = projectionInputs(event);
    const hook = await renderHook(
        (machineId: string) => usePluginEventAutomationComposer({
            machineId,
            serverId,
            projectionPhase: 'ready',
            projectionInputs: inputs,
            initialEditSeed: seed,
        }),
        { initialProps: 'composer-machine-a' },
    );

    await waitForHomeGovernance(() => expect(hook.getCurrent()).toMatchObject({
        seededObservationMachineId: WATCHER_MACHINE_ID,
        sourceStatus: 'configured',
        sourceFailure: null,
        webhookEndpoint: {
            webhookEndpointId: WEBHOOK_ENDPOINT_ID,
            readiness: 'providerConfirmationRequired',
        },
    }));
    expect(endpointReads()).toHaveLength(1);
    expect(hook.getCurrent().refreshWebhookEndpoint).not.toBeNull();
    return hook;
}

async function refresh(hook: Awaited<ReturnType<typeof configureSeededComposer>>) {
    await act(async () => {
        hook.getCurrent().refreshWebhookEndpoint?.();
        await Promise.resolve();
    });
}

describe('usePluginEventAutomationComposer webhook refresh', () => {
    it('prefills the addressed Event condition and lets the person edit or remove it', async () => {
        const event = eligibleEvent();
        const initialSetupSeed = { eventRef: event.event.identity, setupInput: {},
            initialFilter: { v: 1 as const, all: [{ op: 'eq' as const, field: '/eventId', value: 'selected' }] } };
        const hook = await renderHook(() => usePluginEventAutomationComposer({
            machineId: WATCHER_MACHINE_ID, serverId, projectionPhase: 'ready', projectionInputs: projectionInputs(event),
            initialSetupSeed,
        }));
        await flushHookEffects();
        const clause = hook.getCurrent().filterClauses[0];
        expect(clause).toMatchObject({ field: '/eventId', op: 'eq', valueText: 'selected' });
        if (!clause) throw new Error('The initial condition is missing');
        await act(async () => hook.getCurrent().setFilterClauseValueText(clause.id, '"revised"'));
        expect(hook.getCurrent().filterClauses[0]?.valueText).toBe('"revised"');
        await act(async () => hook.getCurrent().removeFilterClause(clause.id));
        expect(hook.getCurrent().filterClauses).toEqual([]);
    });

    it('constrains availableObservationTransports for deploy-on-push seeds while keeping unconstrained seeds unchanged', async () => {
        const { GITHUB_EVENT_SETUP_ACTIONS_V1, GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1 } =
            await import('@happier-dev/protocol/automations/event-setup-result');
        const { buildDeploymentPushEventSeed } =
            await import('@/components/workflows/triggers/deploymentPushSetup');
        const base = eligibleEvent();
        const setupActionRef = {
            pluginId: GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId,
            localId: GITHUB_EVENT_SETUP_ACTIONS_V1.repository,
        };
        const githubEvent = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
            ...base,
            event: {
                ...base.event,
                id: `${GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId}/${GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1}`,
                identity: {
                    pluginId: GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId,
                    localId: GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1,
                },
                automation: {
                    ...base.event.automation,
                    source: { ...base.event.automation.source, setupActionRef },
                },
            },
            setupAction: {
                ...base.setupAction,
                id: `${setupActionRef.pluginId}/${setupActionRef.localId}`,
                identity: setupActionRef,
            },
        });
        const inputs = projectionInputs(githubEvent);
        const deploySeed = buildDeploymentPushEventSeed({
            environment: { serverId, environmentId: 'staging', projectSourceId: 'source' },
            targetLinkId: 'runtime',
            project: { machineId: WATCHER_MACHINE_ID, directory: '~' },
            repository: 'acme/widgets',
        });

        const constrainedHook = await renderHook(() => usePluginEventAutomationComposer({
            machineId: WATCHER_MACHINE_ID,
            serverId,
            projectionPhase: 'ready',
            projectionInputs: inputs,
            initialSetupSeed: deploySeed,
        }));
        await flushHookEffects();
        expect(constrainedHook.getCurrent().availableObservationTransports).toEqual(['checkpointedPull']);
        expect(constrainedHook.getCurrent().observationTransport).toBe('checkpointedPull');

        const unconstrainedHook = await renderHook(() => usePluginEventAutomationComposer({
            machineId: WATCHER_MACHINE_ID,
            serverId,
            projectionPhase: 'ready',
            projectionInputs: inputs,
            initialSetupSeed: { eventRef: githubEvent.event.identity, setupInput: {} },
        }));
        await flushHookEffects();
        expect(unconstrainedHook.getCurrent().availableObservationTransports).toEqual(['checkpointedPull', 'durablePush']);
    });

    it.each([[false, true], [true, false]] as const)('says webhooks are off as this Home states it (Home on: %s)', async (enabled, off) => {
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { tryWriteServerEnabledBitInPlace } = await import('@happier-dev/protocol/features/serverEnabledBit');
        const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: SERVER_IDENTITY_ID } } });
        tryWriteServerEnabledBitInPlace(features, 'plugins', true);
        tryWriteServerEnabledBitInPlace(features, 'plugins.webhooks', enabled);
        harness.answer(serverId, '/v1/features', { body: features });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        const event = eligibleEvent();
        const inputs = projectionInputs(event);
        const initialSetupSeed = { eventRef: event.event.identity, setupInput: {} };
        const hook = await renderHook(() => usePluginEventAutomationComposer({
            machineId: WATCHER_MACHINE_ID, serverId, projectionPhase: 'ready', projectionInputs: inputs, initialSetupSeed,
        }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().availableObservationTransports).toContain('durablePush'));
        await flushHookEffects();
        expect(hook.getCurrent().webhooksOff).toBe(off);
    });

    it('delivers through this Home’s GitHub app only while it is the chosen delivery', async () => {
        const { GITHUB_EVENT_SETUP_ACTIONS_V1 } = await import('@happier-dev/protocol/automations/event-setup-result');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { pluginId, repository } = GITHUB_EVENT_SETUP_ACTIONS_V1;
        const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse(JSON.parse(JSON.stringify(eligibleEvent())
            .replaceAll(PLUGIN_ID, pluginId).replaceAll(SETUP_ACTION_LOCAL_ID, repository)));
        const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: SERVER_IDENTITY_ID } } });
        features.capabilities.plugins = { uiArtifactHosting: { enabled: false }, homeChannelApps: [pluginId] };
        harness.answer(serverId, '/v1/features', { body: features });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        const initialSetupSeed = { eventRef: event.event.identity, setupInput: {} };
        const inputs = projectionInputs(event);
        const hook = await renderHook(() => usePluginEventAutomationComposer({
            machineId: WATCHER_MACHINE_ID, serverId, projectionPhase: 'ready', projectionInputs: inputs, initialSetupSeed,
        }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().homeApp).toMatchObject({ selected: false, approval: null }));

        await act(async () => hook.getCurrent().homeApp?.select());
        expect(hook.getCurrent()).toMatchObject({ observationTransport: 'durablePush', homeApp: { selected: true } });
        await act(async () => hook.getCurrent().setObservationTransport('durablePush'));
        expect(hook.getCurrent()).toMatchObject({ observationTransport: 'durablePush', homeApp: { selected: false } });
    });

    it.each(['delivery', 'event', 'watcher'] as const)('keeps a configured draft when reselecting its %s', async (choice) => {
        const event = eligibleEvent();
        const hook = await configureSeededComposer(event, { ...editSeed(event),
            filter: { v: 1, all: [{ op: 'eq', field: '/eventId', value: 'retained' }] },
        });
        const before = hook.getCurrent();
        expect(before.createDraft).not.toBeNull();
        await act(async () => {
            if (choice === 'delivery') before.setObservationTransport(before.observationTransport);
            if (choice === 'event') before.selectEvent(before.selectedEvent!);
            if (choice === 'watcher') expect(before.selectWatcher(before.watcherCandidates[0]!)).toBe(true);
        });

        expect(hook.getCurrent().sourceStatus).toBe('configured');
        expect(hook.getCurrent().createDraft).toEqual(before.createDraft);
        expect(hook.getCurrent().filterClauses).toEqual(before.filterClauses);
        expect(hook.getCurrent().webhookEndpoint).toBe(before.webhookEndpoint);

        await act(async () => hook.getCurrent().setObservationTransport('checkpointedPull'));
        expect(hook.getCurrent().createDraft).toBeNull();
        expect(hook.getCurrent().webhookEndpoint).toBeNull();
    });

    it('keeps the completed source and disclosed webhook when reconfiguration is cancelled', async () => {
        const fixture = eligibleEvent();
        const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
            ...fixture,
            setupAction: { ...fixture.setupAction,
                inputSchema: { type: 'object', properties: { repository: { type: 'string' } },
                    required: ['repository'], additionalProperties: false },
                inputHints: { fields: [{ path: 'repository', title: 'Repository', widget: 'text', required: true }] },
            },
        });
        setupEvent = event;
        const hook = await configureSeededComposer(event);
        const previous = hook.getCurrent();
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.show).mockImplementationOnce((config) => {
            config.onRequestClose?.();
            return 'cancelled-setup-dialog';
        });

        await act(async () => hook.getCurrent().configureSource());
        await waitForHomeGovernance(() => expect(Modal.show).toHaveBeenCalled());
        await waitForHomeGovernance(() => expect(hook.getCurrent().sourceStatus).toBe('configured'));

        expect(hook.getCurrent().sourceFailure).toBeNull();
        expect(hook.getCurrent().createDraft).toEqual(previous.createDraft);
        expect(hook.getCurrent().webhookEndpoint).toBe(previous.webhookEndpoint);
    });

    it('tests a configured draft with a schema sample before saving and follows filter edits', async () => {
        const { InlinePluginEventEditor } = await import('./PluginEventAutomationEditor');
        const { t } = await import('@/text');
        const original = eligibleEvent();
        const event = { ...original, event: { ...original.event, payloadSchema: {
            type: 'object' as const, properties: { count: { type: 'number' as const } },
            required: ['count'], additionalProperties: false,
        } } };
        const inputs = projectionInputs(event);
        const seed: PluginEventAutomationEditSeed = { ...editSeed(event), filter: {
            v: 1, all: [{ op: 'gte', field: '/count', value: 1 }],
        } };
        harness.answer(serverId, endpointReadPath, { body: endpointReadResult() });
        const complete = vi.fn();
        function Editor() {
            const model = usePluginEventAutomationComposer({ machineId: WATCHER_MACHINE_ID, serverId,
                projectionPhase: 'ready', projectionInputs: inputs, initialEditSeed: seed });
            return <InlinePluginEventEditor model={model} onCancel={() => {}} onComplete={complete} />;
        }
        const screen = await renderScreen(<Editor />);
        await waitForHomeGovernance(() => expect(screen.findByType(InlinePluginEventEditor).props.model.createDraft).not.toBeNull());
        const testId = 'automation-plugin-event-test-sample';
        const beforeTest = harness.requests.length;
        await screen.pressByTestIdAsync(testId);
        expect(screen.findByTestId(`${testId}-result`)?.props.children).toBe(t('workflows.triggers.activity.noMatch'));
        await act(async () => screen.changeTextByTestId('automation-event-filter-clause-persisted-0-value', '0'));
        expect(screen.findByTestId(`${testId}-result`)).toBeNull();
        await screen.pressByTestIdAsync(testId);
        expect(screen.findByTestId(`${testId}-result`)?.props.children).toBe(t('workflows.triggers.activity.matched'));
        expect(complete).not.toHaveBeenCalled();
        expect(harness.requests.slice(beforeTest).filter(request => request.method !== 'GET')).toEqual([]);
    });

    it.each(['before', 'after'] as const)('tests a trigger sample on its addressed Home when switching active Home %s opening', async (switchWhen) => {
        const { TriggerPluginEventRows } = await import('@/components/workflows/triggers/TriggerPluginEventRows');
        const { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
        const addressed = await resolveServerCredentialAccountScope(serverId);
        if (addressed.kind !== 'bound') throw new Error('Expected the addressed Home to be signed in');
        const addressedLifetime = captureServerCredentialAccountScopeLifetime(addressed);

        const activeUrl = 'https://other-trigger-home.test';
        const activeIdentityId = 'srv_other_trigger_home';
        const activeAccountId = 'account-other';
        const activeMachineId = 'other-trigger-machine';
        const credentials = { token: createAccountTokenForTests(activeAccountId, { currentAccount: true }) };
        const activeServerId = await harness.addHome({
            name: 'Other Home', serverUrl: activeUrl, serverIdentityId: activeIdentityId, accountId: activeAccountId, credentials, active: false,
        });
        harness.answer(activeServerId, '/v1/machines', {
            body: [createPlainMachineRowFixture({ id: activeMachineId, accountId: activeAccountId })],
        });
        await harness.selectHomes([serverId, activeServerId]);
        await harness.setActionPolicy(activeServerId, 'workflow.trigger.test', 'ui', 'off');
        const restoreOtherHome = () => restoreServerAccountForTest({
            serverUrl: activeUrl, serverIdentityId: activeIdentityId, accountId: activeAccountId, credentials,
            activation: 'switch', additionalRequestOrigins: [SERVER_URL], configureSocket: configureConnectedServerSocketBoundary,
            request: async (url, init) => {
                const response = await harness.request(url, init);
                return response.status === 404
                    ? createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init) ?? response
                    : response;
            },
        });

        const { startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } = await import('@/sync/runtime/orchestration/concurrentSessionCache');
        const { resolveServerScopedMachine } = await import('@/sync/domains/machines/resolveServerScopedMachine');
        const { storage } = await import('@/sync/domains/state/storage');
        const waitForAddressedMachine = () => waitForHomeGovernance(() => {
            expect(resolveServerScopedMachine(storage.getState(), serverId, WATCHER_MACHINE_ID)?.active).toBe(true);
        });
        const original = eligibleEvent();
        const materializationRef = endpointReadResult().targetMaterialization;
        const event = {
            ...original,
            setupAction: { ...original.setupAction, inputHints: { fields: [] } },
            observationBinding: {
                executionOrigin: { serverIdentityId: SERVER_IDENTITY_ID, sourceRef: {
                    machineId: WATCHER_MACHINE_ID, pluginId: PLUGIN_ID, sourceCustody: original.event.sourceCustody,
                } },
                materializationRef,
            },
        };
        const activeEvent = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
            ...event,
            event: { ...event.event, id: `${PLUGIN_ID}/events/other`, title: 'Other Home event',
                identity: { pluginId: PLUGIN_ID, localId: 'events/other' },
                sourceCustody: { kind: 'development', registeredRootId: 'other-home-root' } },
            observationBinding: {
                materializationRef: { machineId: activeMachineId, pluginId: PLUGIN_ID, materializationId: 'other-trigger-materialization' },
                executionOrigin: { serverIdentityId: activeIdentityId, sourceRef: {
                    machineId: activeMachineId, pluginId: PLUGIN_ID,
                    sourceCustody: { kind: 'development', registeredRootId: 'other-home-root' },
                } },
            },
        });
        watcherEvents.set(WATCHER_MACHINE_ID, event);
        watcherEvents.set(activeMachineId, activeEvent);
        const addressedProjection = publishDaemonMergedProjectionInputs({ projection: setupProjection(event) }).pluginUiProjection;
        const activeProjection = publishDaemonMergedProjectionInputs({ projection: setupProjection(activeEvent) }).pluginUiProjection;
        const addressedFacts = readPluginUiExecutionOriginCandidates({ pluginId: PLUGIN_ID, projection: addressedProjection,
            members: [{ machineId: WATCHER_MACHINE_ID, serverId, serverIdentityId: SERVER_IDENTITY_ID, projection: addressedProjection,
                phase: 'current', interactionEnabled: true }] });
        const activeFacts = readPluginUiExecutionOriginCandidates({ pluginId: PLUGIN_ID, projection: activeProjection,
            members: [{ machineId: activeMachineId, serverId: activeServerId, serverIdentityId: activeIdentityId, projection: activeProjection,
                phase: 'current', interactionEnabled: true }] });
        expect(activeFacts.sourceCandidates).toHaveLength(1);
        const otherHomeIsActive = () => captureActiveServerAccountScopeLifetime()?.scope.serverId === activeIdentityId;
        const dispose = publishCommittedAppShellPluginUiProjection(
            () => otherHomeIsActive() ? activeProjection : addressedProjection,
            id => id === PLUGIN_ID ? otherHomeIsActive() ? activeFacts : addressedFacts : null,
        );
        const seed: PluginEventAutomationEditSeed = {
            ...editSeed(event), observation: { kind: 'checkpointedPull', watcherMaterializationRef: materializationRef },
        };
        let otherConnection: Awaited<ReturnType<typeof restoreOtherHome>> | undefined;
        vi.stubEnv('EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT', '1');
        startConcurrentSessionCacheSync();
        try {
            if (switchWhen === 'before') {
                otherConnection = await restoreOtherHome();
                await waitForAddressedMachine();
            }
            expect(captureActiveServerAccountScopeLifetime()?.scope)
                .toEqual(switchWhen === 'before' ? { serverId: activeIdentityId, accountId: activeAccountId } : addressedLifetime.scope);
            const screen = await renderScreen(<TriggerPluginEventRows testID="addressed-trigger"
                when={{ kind: 'pluginEvent', value: null, eventRef: seed.eventRef }}
                initialEventEditSeed={seed} machineId={WATCHER_MACHINE_ID} serverId={serverId}
                accountLifetime={addressedLifetime} onChange={() => {}} editorPresentation="inFlow" />);
            await screen.pressByTestIdAsync('addressed-trigger-configure-event');
            const sample = 'automation-plugin-event-test-sample';
            await waitForHomeGovernance(() => expect(screen.findByTestId(sample)).not.toBeNull());
            if (switchWhen === 'after') await act(async () => {
                otherConnection = await restoreOtherHome();
                await waitForAddressedMachine();
            });
            expect(captureActiveServerAccountScopeLifetime()?.scope).toEqual({ serverId: activeIdentityId, accountId: activeAccountId });
            expect(addressedLifetime.isCurrent()).toBe(true);
            await screen.pressByTestIdAsync(sample);
            await waitForHomeGovernance(() => {
                expect(screen.findByTestId(`${sample}-result`)?.props.children).toBe(t('workflows.triggers.activity.matched'));
            });
        } finally {
            await standardCleanup();
            stopConcurrentSessionCacheSync();
            await otherConnection?.dispose();
            dispose();
        }
    });

    it('asks once how a trigger runs where strangers can write, and keeps the choice when reopened', async () => {
        const { InlinePluginEventEditor } = await import('./PluginEventAutomationEditor');
        const { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } = await import('@happier-dev/protocol/actions/approvalProfiles');
        const { pluginEventAutomationEditSeedFromCurrentInput } = await import('@/sync/domains/automations/pluginEventAutomationEditSeed');
        const ownTool = eligibleEvent();
        const open = { ...ownTool, event: { ...ownTool.event, automation: { ...ownTool.event.automation,
            source: { ...ownTool.event.automation.source, strangersCanWrite: true as const } } } };
        harness.answer(serverId, endpointReadPath, { body: endpointReadResult() });
        const completed: AutomationPluginEventDefinitionTrigger[] = [];
        const onObservation = vi.fn();
        function Composer(props: Readonly<{
            event: ReturnType<typeof eligibleEvent>;
            seed: PluginEventAutomationEditSeed;
            allowsObservationOnly?: boolean;
        }>) {
            const [inputs] = React.useState(() => projectionInputs(props.event));
            const model = usePluginEventAutomationComposer({
                machineId: WATCHER_MACHINE_ID, serverId, projectionPhase: 'ready',
                projectionInputs: inputs, initialEditSeed: props.seed, allowsObservationOnly: props.allowsObservationOnly,
            });
            return <InlinePluginEventEditor model={model} onCancel={() => {}} onComplete={(value, intent) => {
                completed.push(value);
                if (intent?.observationOnly) onObservation(intent.observationOnly);
            }} />;
        }
        const choice = 'automation-event-approval-profile';
        const own = await renderScreen(<Composer event={ownTool} seed={editSeed(ownTool)} />);
        await waitForHomeGovernance(() => expect(own.findByType(InlinePluginEventEditor).props.model.createDraft).not.toBeNull());
        expect(own.findByTestId(choice)).toBeNull();
        await act(async () => own.unmount());

        const seed = editSeed(open);
        const observationSeed: PluginEventAutomationEditSeed = {
            ...seed, source: { ...seed.source, observationOnly: { kind: 'observationOnly' } },
        };
        const screen = await renderScreen(<Composer event={open} seed={observationSeed} />);
        await waitForHomeGovernance(() => expect(screen.findByType(InlinePluginEventEditor).props.model.sourceStatus).toBe('configured'));
        expect(screen.findByTestId(choice)).not.toBeNull();
        const model = () => screen.findByType(InlinePluginEventEditor).props.model;
        expect(model().approvalProfileChoice).toMatchObject({ strangersCanWrite: true, value: undefined });
        expect(model().createDraft).toBeNull();
        await screen.pressByTestIdAsync(`${choice}:ask`);
        await screen.pressByTestIdAsync('automation-plugin-event-done');
        expect(completed[0]?.defaultApprovalProfileId).toBe(EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID);
        expect(onObservation).not.toHaveBeenCalled();
        await act(async () => screen.unmount());

        const reopened = await renderScreen(<Composer event={open} seed={pluginEventAutomationEditSeedFromCurrentInput(seed, { ...completed[0]!, enabled: seed.enabled })} />);
        await waitForHomeGovernance(() => expect(reopened.findByType(InlinePluginEventEditor).props.model.createDraft?.draft.defaultApprovalProfileId)
            .toBe(EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID));
        await reopened.pressByTestIdAsync(`${choice}:run`);
        await reopened.pressByTestIdAsync('automation-plugin-event-done');
        expect(completed[1]?.defaultApprovalProfileId).toBeNull();
        await act(async () => reopened.unmount());
        const runReopened = await renderScreen(<Composer event={open} seed={pluginEventAutomationEditSeedFromCurrentInput(seed,
            { ...completed[1]!, enabled: seed.enabled })} />);
        await waitForHomeGovernance(() => expect(runReopened.findByType(InlinePluginEventEditor).props.model.createDraft?.draft.defaultApprovalProfileId)
            .toBeNull());
        await act(async () => runReopened.unmount());

        const standalone = await renderScreen(<Composer event={open} seed={observationSeed} allowsObservationOnly />);
        await waitForHomeGovernance(() => expect(standalone.findByType(InlinePluginEventEditor).props.model.createDraft).not.toBeNull());
        expect(standalone.findByTestId(choice)).toBeNull();
        await standalone.pressByTestIdAsync('automation-plugin-event-done');
        expect(onObservation).toHaveBeenCalledWith({ kind: 'observationOnly' });
    });

    it('reopens an unchanged private source with Run and no approval question', async () => {
        const { InlinePluginEventEditor } = await import('./PluginEventAutomationEditor');
        const { pluginEventAutomationEditSeedFromCurrentInput } = await import('@/sync/domains/automations/pluginEventAutomationEditSeed');
        const original = eligibleEvent();
        const event = { ...original, event: { ...original.event, automation: { ...original.event.automation,
            source: { ...original.event.automation.source, strangersCanWrite: true as const } } } };
        harness.answer(serverId, endpointReadPath, { body: endpointReadResult() });
        const completed: AutomationPluginEventDefinitionTrigger[] = [];
        function Composer({ seed }: Readonly<{ seed: PluginEventAutomationEditSeed }>) {
            const [inputs] = React.useState(() => projectionInputs(event));
            const model = usePluginEventAutomationComposer({ machineId: WATCHER_MACHINE_ID, serverId,
                projectionPhase: 'ready', projectionInputs: inputs, initialEditSeed: seed });
            return <InlinePluginEventEditor model={model} onCancel={() => {}} onComplete={value => completed.push(value)} />;
        }
        const seed = editSeed(event);
        const privateScreen = await renderScreen(<Composer seed={{ ...seed, source: { ...seed.source, strangersCanWrite: false } }} />);
        await waitForHomeGovernance(() => expect(privateScreen.findByType(InlinePluginEventEditor).props.model.createDraft).not.toBeNull());
        expect(privateScreen.findByTestId('automation-event-approval-profile')).toBeNull();
        await privateScreen.pressByTestIdAsync('automation-plugin-event-done');
        expect(completed[0]?.defaultApprovalProfileId).toBeNull();
        await act(async () => privateScreen.unmount());
        const reopened = await renderScreen(<Composer seed={pluginEventAutomationEditSeedFromCurrentInput(seed,
            { ...completed[0]!, enabled: seed.enabled })} />);
        const model = () => reopened.findByType(InlinePluginEventEditor).props.model;
        await waitForHomeGovernance(() => expect(model().createDraft).not.toBeNull());
        expect(reopened.findByTestId('automation-event-approval-profile')).toBeNull();
        expect(model().createDraft?.draft.defaultApprovalProfileId).toBeNull();
    });

    it('edits numeric comparisons through the Event controls and reopens the completed filter unchanged', async () => {
        const { InlinePluginEventEditor } = await import('./PluginEventAutomationEditor');
        const { pluginEventAutomationEditSeedFromCurrentInput } = await import('@/sync/domains/automations/pluginEventAutomationEditSeed');
        const { t } = await import('@/text');
        harness.answer(serverId, endpointReadPath, { body: endpointReadResult() });
        const original = eligibleEvent();
        const event = { ...original, event: { ...original.event, payloadSchema: {
            type: 'object' as const, properties: { count: { type: 'number' as const } },
            required: ['count'], additionalProperties: false,
        } } };
        const inputs = projectionInputs(event);
        const comparisons = [
            ['gt', 'workflows.condition.operatorGt', 'gte', 'workflows.condition.operatorGte'],
            ['gte', 'workflows.condition.operatorGte', 'lt', 'workflows.condition.operatorLt'],
            ['lt', 'workflows.condition.operatorLt', 'lte', 'workflows.condition.operatorLte'],
            ['lte', 'workflows.condition.operatorLte', 'gt', 'workflows.condition.operatorGt'],
        ] as const;
        const seed: PluginEventAutomationEditSeed = { ...editSeed(event), filter: {
            v: 1, all: comparisons.map(([op]) => ({ op, field: '/count', value: 10 })),
        } };
        const completed: AutomationPluginEventDefinitionTrigger[] = [];
        function Composer(props: Readonly<{ seed: PluginEventAutomationEditSeed }>) {
            const model = usePluginEventAutomationComposer({ machineId: WATCHER_MACHINE_ID, serverId,
                projectionPhase: 'ready', projectionInputs: inputs, initialEditSeed: props.seed });
            return <InlinePluginEventEditor model={model} onCancel={() => {}} onComplete={value => completed.push(value)} />;
        }
        const screen = await renderScreen(<Composer seed={seed} />);
        const model = () => screen.findByType(InlinePluginEventEditor).props.model as ReturnType<typeof usePluginEventAutomationComposer>;
        await waitForHomeGovernance(() => expect(model().createDraft).not.toBeNull());
        for (const [index, [, label, nextOp, nextLabel]] of comparisons.entries()) {
            const prefix = `automation-event-filter-clause-persisted-${index}`;
            const trigger = () => screen.findByProps({ testID: `${prefix}-operator-picker` });
            expect(trigger().findAll(node => node.props.children === t(label))).not.toHaveLength(0);
            await screen.pressByTestIdAsync(`${prefix}-operator-picker`);
            const option = screen.findByTestId(`${prefix}-operator-option-${nextOp}`);
            expect(option).not.toBeNull();
            expect(option!.findAll(node => node.props.children === t(nextLabel))).not.toHaveLength(0);
            await screen.pressByTestIdAsync(`${prefix}-operator-option-${nextOp}`);
            await act(async () => screen.changeTextByTestId(`${prefix}-value`, '42.5'));
            expect(trigger().findAll(node => node.props.children === t(nextLabel))).not.toHaveLength(0);
        }
        await screen.pressByTestIdAsync('automation-plugin-event-done');
        expect(completed).toHaveLength(1);
        const saved = completed[0]!;
        expect(saved.filter).toEqual({ v: 1, all: comparisons.map(([, , op]) => ({ op, field: '/count', value: 42.5 })) });
        await act(async () => screen.unmount());
        const reopened = await renderScreen(<Composer seed={pluginEventAutomationEditSeedFromCurrentInput(seed, { ...saved, enabled: seed.enabled })} />);
        await waitForHomeGovernance(() => expect(reopened.findByType(InlinePluginEventEditor).props.model.createDraft).not.toBeNull());
        for (const [index, [, , , label]] of comparisons.entries()) {
            const prefix = `automation-event-filter-clause-persisted-${index}`;
            expect(reopened.findByProps({ testID: `${prefix}-operator-picker` })
                .findAll(node => node.props.children === t(label))).not.toHaveLength(0);
            expect(reopened.findByTestId(`${prefix}-value`)?.props.value).toBe('42.5');
        }
        await reopened.pressByTestIdAsync('automation-plugin-event-done');
        expect(completed).toHaveLength(2);
        expect(completed[1]!.filter).toEqual(saved.filter);
    });

    it('keeps the current declared Event schema with a completed source draft', async () => {
        const { completePluginEventAutomationEditor } = await import('./PluginEventAutomationEditor');
        const hook = await configureSeededComposer();
        const onComplete = vi.fn();
        await act(async () => completePluginEventAutomationEditor(hook.getCurrent(), onComplete));
        expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({ eventRef: eligibleEvent().event.identity }),
            expect.objectContaining({ payloadSchema: eligibleEvent().event.payloadSchema }));
    });

    it('publishes the original private edit input through the pushed Event page before newer draft values', async () => {
        const { TriggerPopover } = await import('@/components/workflows/triggers/TriggerPopover');
        const { InlinePluginEventEditor } = await import('./PluginEventAutomationEditor');
        harness.answer(serverId, endpointReadPath, { body: endpointReadResult() });
        const event = eligibleEvent();
        const seed = { ...editSeed(event), maximumObservationAgeMs: 120_000, defaultApprovalProfileId: 'repository-profile' };
        const loaded: AutomationTriggerDefinitionInput[] = [];
        const screen = await renderScreen(<TriggerPopover testID="loaded-private-event" anchorRef={React.createRef()}
            onRequestClose={() => {}} whenKinds={['pluginEvent']} sessionId={null} showThen={false}
            initial={{ when: { kind: 'pluginEvent', value: null, eventRef: seed.eventRef }, enabled: true,
                then: { kind: 'runWorkflow', ref: 'workflow-1', inputs: {} } }}
            workflowOptions={[]} machineId={WATCHER_MACHINE_ID} serverId={serverId}
            eventEdit={{ automationId: seed.automationId, triggerId: seed.triggerId }} initialEventEditSeed={seed}
            onEditSeedApplied={(trigger) => { loaded.push(trigger); }} onSubmit={async () => {}} />);
        await screen.pressByTestIdAsync('loaded-private-event-configure-event');
        const model = () => screen.findByType(InlinePluginEventEditor).props.model as ReturnType<typeof usePluginEventAutomationComposer>;
        await waitForHomeGovernance(() => expect(model().sourceStatus).toBe('configured'));
        expect(loaded).toMatchObject([{ kind: 'pluginEvent', sourceConfig: seed.source.sourceConfig,
            maximumObservationAgeMs: 120_000, defaultApprovalProfileId: 'repository-profile',
            observationTransport: { kind: 'durablePush', webhookEndpointId: WEBHOOK_ENDPOINT_ID } }]);
        await act(async () => model().setMaximumObservationAgeMsText('120001'));
        const { completePluginEventAutomationEditor } = await import('./PluginEventAutomationEditor');
        const submitted = vi.fn();
        await act(async () => completePluginEventAutomationEditor(model(), submitted));
        expect(submitted).toHaveBeenCalledWith(expect.objectContaining({ maximumObservationAgeMs: 120_001,
            defaultApprovalProfileId: 'repository-profile' }), expect.anything());
        expect(loaded).toMatchObject([{ maximumObservationAgeMs: 120_000 }]);
        expect(endpointReads()).toHaveLength(1);
    });

    it.each(['retained source', 'moved unsaved webhook', 'webhook added by an agent'] as const)('saves and reopens a disabled Workflow trigger with a %s', async (scenario) => {
        const { AUTHORING_MEMORY_ROUTE_V1, buildWorkflowProjectMemoryKeyV1 } = await import('@happier-dev/protocol/account/authoringMemory');
        const { AutomationTriggerEventDeclarationsRequestSchema, AutomationTriggerEventDeclarationsResponseSchema } =
            await import('@happier-dev/protocol/automations/automationApiV3');
        const { AutomationRunCauseSchema } = await import('@happier-dev/protocol/automations/automationRunCause');
        const { deriveAutomationOccurrenceKeyV1 } = await import('@happier-dev/protocol/automations/automationOccurrenceV1');
        const { readWorkflowPluginEventDraftIntent } = await import('@/components/workflows/events/workflowEventFacts');
        const { prepareWorkflowSentenceEditorEntry } = await import('@/components/workflows/authoring/workflowSentenceAuthoring');
        const { WorkflowEditorHostScreen } = await import('@/components/workflows/screens/WorkflowEditorHostScreen');
        const { WorkflowEditorBody } = await import('@/components/workflows/screens/WorkflowEditorBody');
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { createWorkflowDefinitionFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { createWorkflowAutomationHttpBoundary } = await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
        const { createAuthoringMemoryHttpBoundary } = await import('@/dev/testkit/mocks/authoringMemoryHttp');
        const { listWorkflowDefinitions } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const { listWorkflowTriggerSets } = await import('@/sync/domains/workflows/workflowTriggerActions');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the addressed Home');
        const workflowMachineId = 'workflow-machine';
        const moving = scenario === 'moved unsaved webhook';
        const agent = scenario === 'webhook added by an agent';
        const secondMachineId = 'watcher-machine-b';
        const machineIds = moving ? [WATCHER_MACHINE_ID, workflowMachineId, secondMachineId] : [WATCHER_MACHINE_ID, workflowMachineId];
        harness.answer(serverId, '/v1/machines', { body: machineIds.map(id =>
            createPlainMachineRowFixture({ id, accountId: 'account-a' })) });
        const { sync } = await import('@/sync/sync');
        await sync.refreshMachines({ serverId });
        const automation = createWorkflowAutomationHttpBoundary();
        const memory = createAuthoringMemoryHttpBoundary();
        const event = eligibleEvent();
        const originalEndpoint = endpointReadResult('ready');
        let endpoint = originalEndpoint;
        const secondMaterialization = { ...stableMaterialization, machineId: secondMachineId, materializationId: 'github-materialization-b' };
        const target = moving ? { machineId: secondMachineId, materializationId: secondMaterialization.materializationId, pluginId: PLUGIN_ID }
            : originalEndpoint.targetMaterialization;
        const retargetPath = getActionSpec('plugin.webhook.endpoint.retarget').serverTransport!.path;
        if (moving) {
            const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
            const materializations = [stableMaterialization, secondMaterialization];
            replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
                availabilityCursor: 2, intentReads: [{ pluginId: PLUGIN_ID, response: availabilityResponse }], materializations,
                snapshots: materializations.map(materialization => ({ serverIdentityId: SERVER_IDENTITY_ID,
                    machineId: materialization.machineId, materializations: [materialization] })),
            } });
            const { PluginWebhookEndpointRetargetInputV1Schema } = await import('@happier-dev/protocol/plugins/webhooks/endpointV1');
            harness.answer(serverId, retargetPath, { select: raw => {
                expect(PluginWebhookEndpointRetargetInputV1Schema.parse(raw)).toMatchObject({
                    webhookEndpointId: originalEndpoint.webhookEndpointId, targetMaterialization: target, expectedRevision: originalEndpoint.revision,
                });
                endpoint = { ...originalEndpoint, revision: originalEndpoint.revision + 1, targetMaterialization: target };
                return { body: { kind: 'retargeted', webhookEndpointId: endpoint.webhookEndpointId, revision: endpoint.revision,
                    previousTargetMaterialization: originalEndpoint.targetMaterialization, targetMaterialization: target } };
            } });
        }
        const { AutomationDefinitionCreateRequestSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
        const { arePluginMachineMaterializationRefsEqual } =
            await import('@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1');
        let refusedTarget: { expected: string; received: string | null } | undefined;
        for (const route of ['POST /v3/automations', 'POST /v3/automations/query', 'GET /v3/automations']) {
            harness.answer(serverId, route, { select: async (input, request) => {
                const declaration = AutomationTriggerEventDeclarationsRequestSchema.safeParse(input);
                if (route === 'POST /v3/automations/query' && declaration.success) {
                    expect(declaration.data.triggerEventDeclarations).toMatchObject([{ eventRef: event.event.identity }]);
                    return { body: AutomationTriggerEventDeclarationsResponseSchema.parse({ triggerEvents: [{
                        event: event.event.identity, payloadSchema: event.event.payloadSchema,
                    }] }) };
                }
                if (route === 'POST /v3/automations') {
                    const { triggers } = AutomationDefinitionCreateRequestSchema.parse(input);
                    const trigger = triggers[0]?.trigger;
                    const transport = trigger?.kind === 'pluginEvent' ? trigger.observationTransport : null;
                    if (transport?.kind !== 'durablePush' || transport.webhookEndpointId !== endpoint.webhookEndpointId
                        || !transport.endpointMaterializationRef
                        || !arePluginMachineMaterializationRefsEqual(transport.endpointMaterializationRef, endpoint.targetMaterialization)) {
                        refusedTarget = { expected: endpoint.targetMaterialization.machineId, received: transport?.kind === 'durablePush' ? transport.endpointMaterializationRef?.machineId ?? null : null };
                        return { status: 409, body: { error: 'webhook_endpoint_mismatch' } };
                    }
                }
                const response = await automation.handle(new URL(request.url), request.init);
                if (!response) throw new Error('Expected an Automation HTTP request');
                return { status: response.status, body: await response.json() };
            } });
        }
        harness.answer(serverId, endpointReadPath, { select: () => ({ body: endpoint }) });
        const sourceSelectorId = 'c0569064-d4f5-4efb-9fee-8cc23c4036ff';
        const seed = { ...editSeed(event), sourceSelectorId };
        const occurredAt = 1234;
        const evidence = { v: 1, kind: 'pluginEvent', eventRef: seed.eventRef, sourceSelectorId, occurredAt,
            occurrenceId: 'repository-update', payload: { eventId: 'selected' } } as const;
        const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'pluginEvent',
            triggerId: seed.triggerId, triggerRevision: seed.expectedTriggerRevision,
            occurredAt, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: seed.triggerId, evidence }),
            evidence: { eventRef: seed.eventRef, sourceSelectorId },
        });
        if (cause.kind !== 'trigger' || cause.triggerKind !== 'pluginEvent') throw new Error('Expected a retained webhook Event');
        const intent = readWorkflowPluginEventDraftIntent({ kind: 'pluginEvent', coverage: 'retained', key: 'repository-update',
            runId: 'retained-repository-run', automationId: seed.automationId, sourceRevision: 1, occurredAt, cause }, seed);
        if (!intent) throw new Error('Expected to draft from the exact selected Event');
        const name = 'Observed repository update';
        const definition = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
        } });
        const entry = prepareWorkflowSentenceEditorEntry({ ...intent, name, definition,
            project: { machineId: workflowMachineId, directory: '/repo' } }, lifetime);
        if (!entry) throw new Error('Expected the ordinary Workflow editor route');
        const screen = await renderScreen(<WorkflowEditorHostScreen accountLifetime={lifetime} source={{ kind: 'new',
            definitionDraftSeedId: entry.params.definitionDraftSeedId }} />,
            { wrapper: ({ children }) => <AppPaneProvider>{children}</AppPaneProvider> });
        const sourceDetails = screen.findAll(node => typeof node.props.testID === 'string'
            && node.props.testID.startsWith('workflow-editor-sentence-trigger:new:') && node.props.testID.endsWith('-detail'))[0]?.props.testID;
        expect(sourceDetails).toBeTypeOf('string');
        await screen.pressByTestIdAsync(sourceDetails);
        await screen.pressByTestIdAsync(sourceDetails.replace('-sentence-trigger:', '-trigger:').replace(/-detail$/, '-configure-event'));
        const { InlinePluginEventEditor } = await import('./PluginEventAutomationEditor');
        await waitForHomeGovernance(() => expect(screen.findByType(InlinePluginEventEditor).props.model.sourceStatus).toBe('configured'));
        await screen.pressByTestIdAsync('automation-plugin-event-done');
        if (moving) {
            await screen.pressByTestIdAsync(sourceDetails.replace('-sentence-trigger:', '-trigger:').replace(/-detail$/, '-configure-event'));
            const model = () => screen.findByType(InlinePluginEventEditor).props.model as ReturnType<typeof usePluginEventAutomationComposer>;
            const replacement = () => model().watcherCandidates.find(value =>
                getPluginMachineExecutionOriginRef(getPluginExecutionOriginCandidateOrigin(value)).machineId === secondMachineId);
            await waitForHomeGovernance(() => expect(replacement()).toBeDefined());
            await act(async () => expect(model().selectWatcher(replacement()!)).toBe(true));
            await waitForHomeGovernance(() => expect(model()).toMatchObject({ sourceStatus: 'configured',
                createDraft: { draft: { observation: { kind: 'durablePush' }, observerMaterializationRef: target } } }));
            await screen.pressByTestIdAsync('automation-plugin-event-done');
        }
        expect(automation.creates).toHaveLength(0);
        expect(harness.requestsFor(retargetPath)).toHaveLength(0);
        const stopAddressingProjectMemory = harness.subscribe(() => {
            const artifact = harness.requests.at(-1);
            if (artifact?.method !== 'POST' || artifact.path !== '/v1/artifacts') return;
            const input = artifact.input;
            if (!input || typeof input !== 'object' || !('id' in input) || typeof input.id !== 'string') return;
            const path = `${AUTHORING_MEMORY_ROUTE_V1}/${encodeURIComponent(buildWorkflowProjectMemoryKeyV1(input.id))}`;
            harness.answer(serverId, path, { select: async (_input, request) => {
                const response = await memory.handle(new URL(request.url), request.init);
                if (!response) throw new Error('Expected the saved Workflow placement memory request');
                return { status: response.status, body: await response.json() };
            } });
        });
        try {
            if (agent) {
                const { invokeWorkflowAuthoringAction } = await import('@/sync/ops/actions/workflowAuthoringAction');
                const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
                const execute = createFrontDoorActionExecute();
                const draft = screen.findByType(WorkflowEditorBody).props.mountedDraftActions.getSnapshot();
                const readsBeforeSave = endpointReads().length;
                await act(async () => {
                    const result = await invokeWorkflowAuthoringAction({
                        actionId: 'workflow.authoring.draft.save',
                        input: { scope: draft.scope, draftId: draft.draftId },
                        context: { surface: 'agent', authority: 'account_automation',
                            serverId: lifetime.scope.serverId, runtimeAccountId: lifetime.scope.accountId,
                            executeChildAction: (actionId, input, context) => {
                                // Stand in for the admitting Machine for the Workflow writes.
                                // App-owned Actions still go through their real caller-surface policy.
                                if (actionId === 'workflow.definition.create' || actionId === 'workflow.trigger.add') {
                                    expect(context).toMatchObject({ surface: 'agent', authority: 'account_automation' });
                                    return execute(actionId, input, { ...context, surface: 'ui', authority: 'present_user' });
                                }
                                return execute(actionId, input, context);
                            },
                        },
                    });
                    expect(result).toEqual({ status: 'applied' });
                });
                expect(endpointReads()).toHaveLength(readsBeforeSave);
            } else {
                await screen.pressByTestIdAsync('workflow-editor-save');
            }
            await waitForHomeGovernance(() => {
                const status = screen.findByType(WorkflowEditorBody).props.saveStatus;
                expect(status.kind, JSON.stringify({ status, refusedTarget, requests: harness.requests.filter(request => request.method !== 'GET')
                    .map(request => `${request.method} ${request.path}`) })).toBe('saved');
            });
        } finally {
            stopAddressingProjectMemory();
        }
        expect(harness.requests.filter(request => request.method === 'POST' && request.path === '/v1/artifacts')).toHaveLength(1);
        expect(automation.creates).toHaveLength(1);
        expect(harness.requestsFor(retargetPath)).toHaveLength(moving ? 1 : 0);
        expect(endpoint.publicUrl).toBe(originalEndpoint.publicUrl);
        expect(automation.creates[0]?.triggers).toMatchObject([{ trigger: { kind: 'pluginEvent', enabled: false,
            eventRef: seed.eventRef, sourceConfig: seed.source.sourceConfig,
            observationTransport: { kind: 'durablePush', webhookEndpointId: endpoint.webhookEndpointId,
                endpointMaterializationRef: endpoint.targetMaterialization } } }]);
        const saved = (await listWorkflowDefinitions({ accountLifetime: lifetime })).definitions.find(row => row.metadata?.title === name);
        if (!saved) throw new Error('Expected the saved Workflow to reopen from Home');
        const sets = await listWorkflowTriggerSets({ workflow: saved.definitionId }, { accountLifetime: lifetime });
        expect(sets).toMatchObject([
            { triggers: [{ kind: 'pluginEvent', enabled: false, eventRef: seed.eventRef,
                observation: { kind: 'durablePush', webhookEndpointId: endpoint.webhookEndpointId,
                    endpointMaterializationRef: endpoint.targetMaterialization } }] },
        ]);
        if (scenario === 'retained source') {
            const set = sets[0]!;
            const row = automation.creates[0]!.triggers[0]!;
            if (row.trigger.kind !== 'pluginEvent' || !('sourceInstanceId' in row.trigger)) {
                throw new Error('Expected the saved plain Event trigger');
            }
            for (const method of ['GET', 'PUT']) {
                harness.answer(serverId, `${method} /v3/automations/${set.automationId}`, { select: async (_input, request) => {
                    const response = await automation.handle(new URL(request.url), request.init);
                    if (!response) throw new Error('Expected an Automation HTTP request');
                    return { status: response.status, body: await response.json() };
                } });
            }
            const { updateWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
            const { enabled: _enabled, ...trigger } = row.trigger;
            const filter = { v: 1, all: [{ op: 'eq', field: '/eventId', value: 'filtered' }] } satisfies NonNullable<typeof trigger.filter>;
            const readsBeforeSave = endpointReads().length;
            await updateWorkflowTrigger({ automationId: set.automationId, triggerId: row.triggerId,
                expectedRevision: set.revision, patch: { trigger: { ...trigger, filter } } },
            { accountLifetime: lifetime, context: { surface: 'ui', authority: 'present_user' }, previousSet: set });
            expect(endpointReads()).toHaveLength(readsBeforeSave);
        }
        await screen.unmount();
    });

    it('preserves pending plugin availability until the Event catalog answers', async () => {
        const event = eligibleEvent();
        const inputs = publishDaemonMergedProjectionInputs({
            projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1,
                installedPackagesById: { [PLUGIN_ID]: {
                    id: PLUGIN_ID, displayName: 'GitHub', version: '1.0.0', enabled: true,
                    source: { kind: 'path', locator: '/sources/github' },
                    occurrenceId: event.event.occurrenceId, sourceCustody: event.event.sourceCustody,
                } },
            }),
            automationEligibleEvents: [event],
        });
        const hook = await renderHook((phase: 'loading' | 'ready' | 'error') => usePluginEventAutomationComposer({
            machineId: WATCHER_MACHINE_ID, serverId, projectionPhase: phase,
            projectionInputs: phase === 'ready' ? inputs : null,
            initialEventRef: event.event.identity,
        }), { initialProps: 'loading' as 'loading' | 'ready' | 'error' });
        expect(hook.getCurrent().getPluginPresentation(event).availability).toBe('loading');
        await hook.rerender('ready');
        await waitForHomeGovernance(() => expect(hook.getCurrent().getPluginPresentation(event).availability).toBe('available'));
        await act(async () => hook.getCurrent().selectEvent(event));
        await hook.rerender('loading');
        expect(hook.getCurrent().selectedEvent?.event.identity).toEqual(event.event.identity);
        expect(hook.getCurrent().sourceStatus).not.toBe('unavailable');
        expect(hook.getCurrent().getPluginPresentation(event).availability).toBe('loading');
        await hook.rerender('error');
        expect(hook.getCurrent().getPluginPresentation(event).availability).toBe('unavailable');
    });

    beforeEach(async () => {
        editorProjectionReads.length = 0;
        watcherEvents.clear();
        offlineEditorWatchers.clear();
        setupEvent = null;
        beforeEditorProjectionReply = null;
        await harness.reset();
        await loadSyncSingletonForTests();
        restoreActionLoader = await installRealActionExecutorModuleLoader();
        const credentials = { token: createAccountTokenForTests('account-a', { currentAccount: true }) };
        serverId = await harness.addHome({
            name: 'Webhook composer', serverUrl: SERVER_URL,
            serverIdentityId: SERVER_IDENTITY_ID, accountId: 'account-a', credentials,
        });
        harness.answer(serverId, '/v1/machines', { body: [createPlainMachineRowFixture({ id: WATCHER_MACHINE_ID, accountId: 'account-a' })] });
        // Authentication starts the real Availability queue. Answer its initial
        // reads before connecting, rather than leaving recovery in flight while
        // this suite publishes its editor-specific projection below.
        harness.answer(serverId, PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'], {
            body: { availabilityCursor: 1, inventoryComplete: true, snapshots: [{ serverIdentityId: SERVER_IDENTITY_ID,
                machineId: WATCHER_MACHINE_ID, materializations: [stableMaterialization] }] },
        });
        harness.answer(serverId, PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'], {
            body: { availabilityCursor: 1, pluginIds: [PLUGIN_ID], failedPluginIds: [],
                intentReads: [{ pluginId: PLUGIN_ID, response: availabilityResponse }] },
        });
        connection = await restoreServerAccountForTest({ serverUrl: SERVER_URL, serverIdentityId: SERVER_IDENTITY_ID,
            accountId: 'account-a', credentials, configureSocket: configureConnectedServerSocketBoundary,
            request: async (url, init) => {
                const response = await harness.request(url, init);
                return response.status === 404
                    ? createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init) ?? response
                    : response;
            },
        });
        const { storage } = await import('@/sync/domains/state/storage');
        const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
        const scope = { serverId: connection.serverId, accountId: 'account-a' };
        await waitForHomeGovernance(() => {
            expect(storage.getState().profileScope).toEqual(scope);
            expect(captureActiveServerAccountScopeLifetime()?.isCurrent()).toBe(true);
        });
        // This suite owns webhook rereads, not background bootstrap scheduling.
        // Load its inventory through the same public Sync owner as a foreground refresh.
        const { sync } = await import('@/sync/sync');
        await sync.refreshMachines({ serverId: connection.serverId });
        await sync.refreshPluginAccountAvailability();
        await waitForHomeGovernance(() => expect(storage.getState().machines[WATCHER_MACHINE_ID]?.active).toBe(true));
        replacePluginAccountAvailabilityProjection({ scope, snapshot: {
            availabilityCursor: 1,
            intentReads: [{ pluginId: PLUGIN_ID, response: availabilityResponse }],
            materializations: [stableMaterialization],
            snapshots: [{ serverIdentityId: SERVER_IDENTITY_ID, machineId: WATCHER_MACHINE_ID, materializations: [stableMaterialization] }],
        } });
    });

    afterEach(async () => {
        await standardCleanup();
        await connection?.dispose();
        connection = null;
        restoreActionLoader?.();
        restoreActionLoader = null;
        const { clearPluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
        clearPluginAccountAvailabilityProjection();
        await harness.reset();
    });

    it.each([false, true])('offers and preselects only the Environment controller declaring the guided Event (declared=%s)', async (declared) => {
        const { sync } = await import('@/sync/sync');
        const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
        const sourceCustody = { kind: 'development' as const, registeredRootId: 'github-root-a' };
        const executionOrigin = { serverIdentityId: SERVER_IDENTITY_ID,
            sourceRef: { machineId: WATCHER_MACHINE_ID, pluginId: PLUGIN_ID, sourceCustody } };
        const event = { ...eligibleEvent(), observationBinding: { executionOrigin,
            materializationRef: { machineId: WATCHER_MACHINE_ID, pluginId: PLUGIN_ID, materializationId: MATERIALIZATION_ID } } };
        const machines = [WATCHER_MACHINE_ID, 'another-environment-controller'];
        harness.answer(serverId, '/v1/machines', { body: machines.map(id => createPlainMachineRowFixture({ id, accountId: 'account-a' })) });
        await sync.refreshMachines({ serverId });
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime || !availabilityResponse.release) throw new Error('Expected the connected Account release');
        const { createPluginEventAutomationSetupResultV1JsonSchema } = await import('@happier-dev/protocol/automations/event-setup-result');
        const { ingestPluginManifestV2 } = await import('@happier-dev/protocol/plugins/manifest');
        const contributions = (includesEvent: boolean) => ({
            actions: [{ id: SETUP_ACTION_LOCAL_ID, title: 'Configure repository source', scopes: ['global'],
                surfaces: ['plugin'], dangerLevel: 'safe', execution: { target: 'daemon' },
                inputSchema: event.setupAction.inputSchema,
                resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(3, event.event.automation.source.sourceConfigSchema) }],
            webhooks: [{ id: WEBHOOK_LOCAL_ID, title: 'Repository delivery',
                verifier: { kind: 'capabilityUrl_v1', routing: 'accountEndpoint' }, delivery: 'recordReceiptOnly' }],
            events: includesEvent ? [{ kind: 'event', id: EVENT_LOCAL_ID, title: event.event.title,
                payloadSchema: event.event.payloadSchema, automation: event.event.automation }] : [],
        });
        const admitted = ingestPluginManifestV2({ ...availabilityResponse.release.normalizedManifest, contributes: contributions(true) });
        expect(admitted.ok && admitted.manifest.contributes.events?.some(row => row.id === EVENT_LOCAL_ID)).toBe(true);
        // Bodies are content-addressed: one digest per distinct declaration.
        const digestFor = (includesEvent: boolean) => `sha256:${(includesEvent ? 'c' : 'e').repeat(64)}`;
        const censusResponse = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
            ...availabilityResponse,
            currentDeclaration: null,
            intent: { ...availabilityResponse.intent, desiredVersion: null },
            machineDeclarations: machines.map(machineId => ({ machineId, machineInstallationId: 'test-installation',
                declaration: { declarationDigestSha256: digestFor(machineId === WATCHER_MACHINE_ID ? declared : !declared) } })),
            release: { ...availabilityResponse.release, normalizedManifest: {
                ...availabilityResponse.release.normalizedManifest,
                contributes: contributions(declared),
            } },
        });
        const response = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ ...censusResponse,
            declarationBodies: [true, false].map(includesEvent => ({ declarationDigestSha256: digestFor(includesEvent),
                manifest: { ...availabilityResponse.release!.normalizedManifest, contributes: contributions(includesEvent) } })) });
        const exactPath = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'];
        harness.answer(serverId, exactPath, { body: response });
        harness.answer(serverId, PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'], {
            body: { availabilityCursor: 2, pluginIds: [PLUGIN_ID], failedPluginIds: [],
                intentReads: [{ pluginId: PLUGIN_ID, response: censusResponse }] },
        });
        harness.answer(serverId, PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'], {
            body: { availabilityCursor: 2, inventoryComplete: true, snapshots: [] },
        });
        replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
            availabilityCursor: 2, intentReads: [{ pluginId: PLUGIN_ID, response: censusResponse }], materializations: [], snapshots: [],
        } });
        const members = machines.map(machineId => {
            const origin = { ...executionOrigin, sourceRef: { ...executionOrigin.sourceRef, machineId } };
            const projection = publishDaemonMergedProjectionInputs({ projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1,
                installedPackagesById: { [PLUGIN_ID]: { id: PLUGIN_ID, displayName: 'GitHub', version: '1.0.0', enabled: true,
                    source: { kind: 'path', locator: '/sources/github' }, occurrenceId: event.event.occurrenceId,
                    sourceCustody, executionOrigin: origin } },
            }) });
            return { machineId, serverId, serverIdentityId: SERVER_IDENTITY_ID,
                projection: projection.pluginUiProjection, phase: 'current' as const, interactionEnabled: true };
        });
        const sourceFacts = readPluginUiExecutionOriginCandidates({ pluginId: PLUGIN_ID, projection: members[0]!.projection, members });
        const disposeProjection = publishCommittedAppShellPluginUiProjection(() => members[0]!.projection,
            pluginId => pluginId === PLUGIN_ID ? sourceFacts : null);
        try {
            const inputs = projectionInputs(event);
            const { useActivePluginAccountAvailabilityReader } = await import('@/sync/domains/plugins/availability/projection');
            const reader = await renderHook(() => useActivePluginAccountAvailabilityReader());
            expect(reader.getCurrent()?.readCurrentAutomationEventContribution({ pluginId: PLUGIN_ID,
                version: '1.0.0', eventLocalId: EVENT_LOCAL_ID, sourceContractVersion: 3,
                machineId: WATCHER_MACHINE_ID, machineInstallationId: 'test-installation' })).toBeNull();
            const exactReadsBeforeMount = harness.requestsFor(exactPath).length;
            const hook = await renderHook(() => usePluginEventAutomationComposer({ machineId: WATCHER_MACHINE_ID, serverId,
                projectionPhase: 'ready', projectionInputs: inputs, initialEventRef: event.event.identity,
                initialSetupSeed: { eventRef: event.event.identity, monitoringMachineId: WATCHER_MACHINE_ID,
                    setupInput: { v: 1, serverId, environmentId: 'production-environment' } },
            }));
            await flushHookEffects();
            await waitForHomeGovernance(() => expect(harness.requestsFor(exactPath)).toHaveLength(exactReadsBeforeMount + 1));
            await waitForHomeGovernance(() => expect(reader.getCurrent()?.readCurrentAutomationEventContribution({ pluginId: PLUGIN_ID,
                version: '1.0.0', eventLocalId: EVENT_LOCAL_ID, sourceContractVersion: 3,
                machineId: WATCHER_MACHINE_ID, machineInstallationId: 'test-installation' }) != null).toBe(declared));
            const machineIdFor = (origin: NonNullable<ReturnType<typeof hook.getCurrent>['selectedWatcherOrigin']>) =>
                'materializationRef' in origin ? origin.materializationRef.machineId : origin.sourceRef.machineId;
            expect.soft(hook.getCurrent().watcherCandidates.map(candidate => machineIdFor(getPluginExecutionOriginCandidateOrigin(candidate))))
                .toEqual(declared ? [WATCHER_MACHINE_ID] : []);
            const selected = hook.getCurrent().selectedWatcherOrigin;
            expect(selected && machineIdFor(selected)).toBe(declared ? WATCHER_MACHINE_ID : null);
        } finally { disposeProjection(); }
    });

    it.each([
        { controller: 'a shared one that offers the Event', shared: true, bound: true, offered: true },
        { controller: 'a shared one without an observer for the Event', shared: true, bound: false, offered: false },
        { controller: 'an own one that the Account inventory does not know', shared: false, bound: true, offered: false },
        { controller: 'a shared one and the Event belongs to no Environment', shared: true, bound: true, offered: false, setupInput: { v: 1 }, refusal: 'not_owned' },
    ])('watches on the Environment controller when it is $controller', async ({ shared, bound, offered, setupInput, refusal }) => {
        const { sync } = await import('@/sync/sync');
        const { storage } = await import('@/sync/domains/state/storage');
        await sync.refreshMachines({ serverId });
        const state = storage.getState();
        const own = state.machines[WATCHER_MACHINE_ID]!;
        const machine = shared ? { ...own, isShared: true, access: { role: 'use' as const, resourceMode: 'plain' as const, accessState: 'ready' as const,
            custodian: { accountId: 'controller-owner', displayName: 'Owner' } } } : own;
        storage.setState({ machines: { ...state.machines, [machine.id]: machine }, machineListByServerId: { ...state.machineListByServerId,
            ...Object.fromEntries(Object.entries(state.machineListByServerId).map(([id, rows]) => [id,
                rows?.map(row => row.id === machine.id ? machine : row) ?? rows])) } });
        // The Account inventory holds no row of this Machine.
        const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
        harness.answer(serverId, PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'], {
            body: { availabilityCursor: 2, inventoryComplete: true, snapshots: [] },
        });
        replacePluginAccountAvailabilityProjection({ scope: { serverId, accountId: 'account-a' }, snapshot: {
            availabilityCursor: 2, intentReads: [{ pluginId: PLUGIN_ID, response: availabilityResponse }], materializations: [], snapshots: [],
        } });
        const sourceCustody = { kind: 'development' as const, registeredRootId: 'github-root-a' };
        const executionOrigin = { serverIdentityId: SERVER_IDENTITY_ID,
            sourceRef: { machineId: WATCHER_MACHINE_ID, pluginId: PLUGIN_ID, sourceCustody } };
        const event = { ...eligibleEvent(), ...(bound ? { observationBinding: { executionOrigin,
            materializationRef: { machineId: WATCHER_MACHINE_ID, pluginId: PLUGIN_ID, materializationId: MATERIALIZATION_ID } } } : {}) };
        const projection = publishDaemonMergedProjectionInputs({ projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            installedPackagesById: { [PLUGIN_ID]: { id: PLUGIN_ID, displayName: 'GitHub', version: '1.0.0', enabled: true,
                source: { kind: 'path', locator: '/sources/github' }, occurrenceId: event.event.occurrenceId, sourceCustody, executionOrigin } },
        }) }).pluginUiProjection;
        const facts = readPluginUiExecutionOriginCandidates({ pluginId: PLUGIN_ID, projection,
            members: [{ machineId: WATCHER_MACHINE_ID, serverId, serverIdentityId: SERVER_IDENTITY_ID, projection, phase: 'current', interactionEnabled: true }] });
        const dispose = publishCommittedAppShellPluginUiProjection(() => projection, id => id === PLUGIN_ID ? facts : null);
        try {
            const hook = await renderHook(() => usePluginEventAutomationComposer({ machineId: WATCHER_MACHINE_ID, serverId,
                projectionPhase: 'ready', projectionInputs: projectionInputs(event), initialEventRef: event.event.identity,
                initialSetupSeed: { eventRef: event.event.identity, monitoringMachineId: WATCHER_MACHINE_ID,
                    setupInput: setupInput ?? { v: 1, serverId, environmentId: 'production-environment' } },
            }));
            await waitForHomeGovernance(() => expect(hook.getCurrent().selectedEvent?.event.identity).toEqual(event.event.identity));
            await flushHookEffects();
            expect(hook.getCurrent().selectedWatcherOrigin).toEqual(offered ? executionOrigin : null);
            if (refusal) expect(hook.getCurrent().watcherFailures?.map(failure => failure.reason)).toEqual([refusal]);
        } finally { dispose(); }
    });

    it.each([
        { name: 'closes the open Task Event panel after the trigger is removed outside it', removeTrigger: true },
        { name: 'keeps unsaved labelled Task Event settings through resize and after opening Tasks and going Back', removeTrigger: false },
    ])('$name', async ({ removeTrigger }) => {
        const { LABELLED_TASK_EVENT_SEED_V1 } = await import('@happier-dev/protocol/workflows/builtins/taskWorkExamples');
        const { buildTriageLabelledTaskQueuePageV1 } = await import('@happier-dev/triage-protocol/v1');
        const { TaskResourcesListResponseV1Schema } = await import('@happier-dev/protocol/actions/internalTaskActions');
        const { createPluginTestkit } = await import('@happier-dev/plugin-sdk/testing');
        const { PLUGIN_MANIFEST, TRIAGE_PLUGIN } = await import('../../../../../../packages/plugins/triage/src/manifest');
        const { taskEventActions, taskEvents } = await import('../../../../../../packages/plugins/triage/src/internalTasks/automationEvents');
        const eventRef = LABELLED_TASK_EVENT_SEED_V1.eventRef;
        const { pluginId, localId } = eventRef;
        const declaration = taskEvents[localId].declaration;
        const setupRef = declaration.automation.source.setupActionRef;
        const setup = taskEventActions[setupRef.localId];
        const sourceCustody = { kind: 'development' as const, registeredRootId: 'triage-root' };
        const occurrenceId = 'triage-generation-a';
        const materializationRef = { machineId: WATCHER_MACHINE_ID, pluginId, materializationId: 'triage-observer' };
        const executionOrigin = { serverIdentityId: SERVER_IDENTITY_ID,
            sourceRef: { machineId: WATCHER_MACHINE_ID, pluginId, sourceCustody } };
        const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
            event: { id: `${pluginId}/${localId}`, identity: eventRef, occurrenceId, sourceCustody,
                title: declaration.title.fallback, description: null, payloadSchema: declaration.payloadSchema,
                automation: declaration.automation },
            setupAction: { id: `${pluginId}/${setupRef.localId}`, identity: setupRef, occurrenceId,
                title: setup.title.fallback, description: null, inputSchema: setup.inputSchema.jsonSchema, inputHints: null },
            observationBinding: { executionOrigin, materializationRef },
        });
        const inputs = publishDaemonMergedProjectionInputs({ projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            installedPackagesById: { [pluginId]: { id: pluginId, displayName: 'Triage', version: '1.0.0',
                enabled: true, source: { kind: 'path', locator: '/sources/triage' }, occurrenceId, sourceCustody, executionOrigin } },
        }), automationEligibleEvents: [event] });
        const facts = readPluginUiExecutionOriginCandidates({ pluginId, projection: inputs.pluginUiProjection,
            members: [{ machineId: WATCHER_MACHINE_ID, serverId, serverIdentityId: SERVER_IDENTITY_ID,
                projection: inputs.pluginUiProjection, phase: 'current', interactionEnabled: true }] });
        const dispose = publishCommittedAppShellPluginUiProjection(() => inputs.pluginUiProjection,
            id => id === pluginId ? facts : null);
        const accountId = 'account-a';
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const { scope } = lifetime;
        watcherEvents.set(WATCHER_MACHINE_ID, event);
        const labelFilter = LABELLED_TASK_EVENT_SEED_V1.initialFilter?.all[0];
        if (labelFilter?.op !== 'contains' || typeof labelFilter.value !== 'string') {
            throw new Error('Expected the task event seed to filter for a label');
        }
        const label = labelFilter.value;
        const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: TRIAGE_PLUGIN });
        const source = await (async () => {
            try {
                return PluginEventAutomationSetupResultV1Schema.parse(
                    await kit.invokeAction(setupRef.localId, { v: 1, serverId: scope.serverId }));
            } finally { await kit.dispose(); }
        })();
        const editedLabel = 'ready-for-review';
        const tasks = [
            { id: 'ready', title: 'Ready for review', labels: [editedLabel], blockedBy: [] },
            { id: 'blocked', title: 'Blocked task', labels: [label], blockedBy: ['blocker'] },
            { id: 'blocker', title: 'Blocker', labels: [], blockedBy: [] },
        ];
        harness.answer(serverId, 'GET /v1/tasks', { body: TaskResourcesListResponseV1Schema.parse({ tasks: tasks.map(task => ({
            ownerAccountId: accountId, taskId: task.id, access: 'owner', encryptionMode: 'plain', encryptedDataKey: null, version: 1,
            content: { t: 'plain', v: { ...task, done: false, createdAt: 1, updatedAt: 1 } },
        })) }) });
        harness.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
        const seed: PluginEventAutomationEditSeed = {
            ...editSeed(event),
            source,
            observation: { kind: 'checkpointedPull', watcherMaterializationRef: materializationRef },
            filter: LABELLED_TASK_EVENT_SEED_V1.initialFilter ?? null,
        };
        try {
            const { WorkflowEditorBody } = await import('@/components/workflows/screens/WorkflowEditorBody');
            const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
            const { WorkflowTriggerSection } = await import('@/components/workflows/triggers/WorkflowTriggerSection');
            const { EMPTY_WORKFLOW_TRIGGER_DRAFT } = await import('@/components/workflows/triggers/workflowTriggerDraft');
            const { createWorkflowEditorReadable } = await import('@/components/workflows/editor/workflowEditorDraftStore');
            const { createWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowEditorDraft');
            const { WORKFLOW_RUN_STORAGE_HTTP_PATH } = await import('@happier-dev/protocol/workflows/workflowRunStorageV1');
            const { WorkflowRunSummariesRequestV1Schema } = await import('@happier-dev/protocol/workflows/actionsV1');
            const canvasRunReads = (workflow: string) => harness.requestsFor(WORKFLOW_RUN_STORAGE_HTTP_PATH).filter(({ input }) => {
                if (typeof input !== 'object' || input === null || !('request' in input)
                    || !('operation' in input) || input.operation !== 'summaries') return false;
                const request = WorkflowRunSummariesRequestV1Schema.safeParse(input.request);
                return request.success && 'sourceArtifactIds' in request.data && request.data.sourceArtifactIds.includes(workflow);
            });
            harness.answer(serverId, WORKFLOW_RUN_STORAGE_HTTP_PATH, { body: { summaries: [], remainingSourceArtifactIds: [] } });
            const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
            const { WorkspaceProvider } = await import('@/components/appShell/workspace/WorkspaceProvider');
            const { useRouter } = await import('@/components/appShell/workspace/destinationRoute');
            const { hrefForDestinationRef, resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
            const { buildPluginAppPageRoutePath } = await import('@/components/plugins/pages/pluginPageRoute');
            const { Switch } = await import('@/components/ui/forms/Switch');
            const completed = vi.fn();
            const draftStore = createWorkflowEditorReadable(createWorkflowEditorDraft({ draftId: 'labelled-queue' }));
            const project = { machineId: WATCHER_MACHINE_ID, directory: '/work' };
            const triggerSection = (triggerPresent: boolean) => <WorkflowTriggerSection set={null} draft={EMPTY_WORKFLOW_TRIGGER_DRAFT}
                status="ready" onRetry={() => {}} onChangeDraft={completed} presentation="sentence" testIDPrefix="queue"
                accountLifetime={lifetime} whereTarget={project} whereSummary={null} inputs={[]}
                incomplete={{ state: { edits: {}, pending: triggerPresent ? [{ clientId: 'labels',
                    when: { kind: 'pluginEvent', value: null, eventRef }, eventEditSeed: seed,
                }] : [] }, onChange: () => {} }} />;
            const composerScope = { kind: 'machine' as const, serverId, ...project, machineHomeDir: null };
            const originalWorkflow = '10000000-0000-4000-8000-000000000001';
            const otherWorkflow = '10000000-0000-4000-8000-000000000002';
            const workflowHref = '/workflows/new';
            const tasksHref = buildPluginAppPageRoutePath(buildTriageLabelledTaskQueuePageV1(editedLabel));
            const catalog = resolveCompactAppDestinations({
                pages: [], builtins: { externalSessions: false, inbox: false, workflows: true, friends: false },
            });
            function TasksBack() {
                const router = useRouter();
                return <Pressable testID="tasks-back" onPress={() => router.back()} />;
            }
            function Workspace({ workflow = originalWorkflow, triggerPresent = true }: { workflow?: string; triggerPresent?: boolean }) {
                return <WorkspaceProvider enabled catalog={catalog}>{navigation => {
                    const { state } = navigation;
                    const activeTab = state.groups[state.focusedGroupId].activeTabId;
                    return Object.values(state.tabs).map(tab => {
                        const href = hrefForDestinationRef(catalog, tab.target);
                        if (href !== workflowHref && href !== tasksHref) return null;
                        const focused = tab.id === activeTab;
                        return <DestinationInstanceHost key={tab.id} tabId={tab.id} ref={tab.target}
                            pathname={href.split('?')[0]!} focused={focused} visible={focused}
                            navigation={navigation.navigationForTab(tab.id)}>
                            {href === workflowHref ? <AppPaneProvider><WorkflowEditorBody view="flow" onChangeView={() => {}}
                                draftStore={draftStore} onChange={draftStore.set} selectedBlockId={null} onSelectBlock={() => {}}
                                onCustomizeBlock={() => {}} onSave={() => {}} machineName="Watcher" composerScope={composerScope}
                                accountLifetime={lifetime} currentWorkflowRef={workflow} triggersSentence={triggerSection(triggerPresent)} /></AppPaneProvider>
                                : focused ? <TasksBack /> : null}
                        </DestinationInstanceHost>;
                    });
                }}</WorkspaceProvider>;
            }
            enterExpoUrl(workflowHref);
            const screen = await renderScreen(<Workspace />);
            const canvas = 'workflow-editor-flow-canvas-surface';
            const detail = 'queue-sentence-trigger:new:labels-detail';
            const overlay = detail + '-step-io';
            expect(screen.findByTestId(canvas)).not.toBeNull();
            expect(screen.findByTestId(overlay)).toBeNull();
            await screen.pressByTestIdAsync(detail);
            expect(screen.findByTestId(overlay)).not.toBeNull();
            if (removeTrigger) {
                await screen.update(<Workspace triggerPresent={false} />);
                expect(screen.findByTestId(canvas)).not.toBeNull();
                expect(screen.findHostByTestId('queue-sentence-trigger:new:labels')).toBeNull();
                expect(screen.findHostByTestId(overlay) === null, 'Panel for the removed trigger').toBe(true);
                await screen.update(<Workspace />);
                expect(screen.findByTestId(detail)).not.toBeNull();
                expect(screen.findByTestId(overlay)).toBeNull();
                return;
            }
            await screen.pressByTestIdAsync('queue-trigger:new:labels-configure-event');
            const measure = async (width: number) => {
                const frame = await waitForHomeGovernance(() => {
                    const frame = screen.findAllByTestId(overlay).find(node => typeof node.props.onLayout === 'function');
                    expect(frame, 'Workflow trigger inspector frame').toBeDefined();
                    return frame!;
                });
                await act(async () => frame.props.onLayout({ nativeEvent: { layout: { width } } }));
            };
            await measure(1440);
            expect(screen.findByTestId(`${overlay}-centre`)).not.toBeNull();
            const done = () => screen.findByTestId('automation-plugin-event-done');
            const filter = 'automation-event-filter-clause-persisted-0-value';
            const readFilter = () => screen.findByTestId(filter)?.props.value;
            const toggle = () => screen.findAllByType(Switch).find(node => node.props.testID === 'automation-event-include-existing-tasks');
            await waitForHomeGovernance(() => {
                expect(done()?.props.disabled).toBe(false);
                expect(harness.requestsFor('/v1/tasks').length).toBeGreaterThan(0);
            });
            expect(screen.findByTestId('automation-event-open-matching-tasks')).toBeNull();
            expect(toggle()?.props.value).toBe(false);
            expect(readFilter()).toBe(label);
            await act(async () => screen.changeTextByTestId(filter, editedLabel));
            await act(async () => toggle()!.props.onValueChange(true));
            await waitForHomeGovernance(() => {
                expect(screen.findByTestId('automation-event-open-matching-tasks')).not.toBeNull();
            });
            await measure(390);
            expect(screen.findByTestId(`${overlay}-tabs:settings`)).not.toBeNull();
            expect({ filter: readFilter(), includeExisting: toggle()?.props.value })
                .toEqual({ filter: editedLabel, includeExisting: true });
            await measure(1440);
            expect(screen.findByTestId(`${overlay}-centre`)).not.toBeNull();
            await waitForHomeGovernance(() => expect(canvasRunReads(originalWorkflow)).toHaveLength(1));
            const mountedField = screen.findHostByTestId(filter);
            expect(mountedField).not.toBeNull();
            await screen.pressByTestIdAsync('automation-event-open-matching-tasks');
            // The Canvas's latest-Run read uses the current Workflow ref.
            await screen.update(<Workspace workflow={otherWorkflow} />);
            await flushHookEffects();
            expect(screen.findByTestId(canvas)).toBeNull();
            expect(canvasRunReads(otherWorkflow)).toHaveLength(0);
            await screen.pressByTestIdAsync('tasks-back');
            enterExpoUrl(workflowHref);
            await screen.update(<Workspace workflow={otherWorkflow} />);
            expect(screen.findByTestId(canvas)).not.toBeNull();
            await waitForHomeGovernance(() => expect(canvasRunReads(otherWorkflow)).toHaveLength(1));
            expect(screen.findHostByTestId(filter) === mountedField).toBe(true);
            expect({ filter: readFilter(), includeExisting: toggle()?.props.value, doneDisabled: done()?.props.disabled })
                .toEqual({ filter: editedLabel, includeExisting: true, doneDisabled: false });
            await screen.pressByTestIdAsync('automation-plugin-event-done');
            await waitForHomeGovernance(() => expect(completed).toHaveBeenCalledWith(
                expect.objectContaining({ adds: [expect.objectContaining({ trigger: expect.objectContaining({
                    eventRef, sourceInstanceId: source.sourceInstanceId,
                    sourceConfig: expect.objectContaining({ v: 1, serverId: scope.serverId,
                        observingSince: expect.any(Number), includeExisting: true }),
                    filter: { v: 1, all: [{ op: 'contains', field: '/labels', value: editedLabel }] },
                }) })] }),
            ));
        } finally {
            enterExpoUrl('/');
            dispose();
        }
    });

    it('shows shared and offline computers in Folder Watch even when only the online owned computer publishes the plugin', async () => {
        const { sync } = await import('@/sync/sync');
        const { PluginEventAutomationComposerContent } = await import('./PluginEventAutomationComposerContent');
        const own = createPlainMachineRowFixture({ id: WATCHER_MACHINE_ID, accountId: 'account-a' });
        const offline = createMachineFixture({ id: 'offline-computer', active: false, activeAt: 0 });
        const shared = createPlainSharedMachineRowFixture({ id: 'shared-computer', custodianAccountId: 'account-b' });
        harness.answer(serverId, '/v1/machines', { body: [own,
            createPlainMachineRowFixture({ id: offline.id, accountId: 'account-a', machine: offline }), shared] });
        await sync.refreshMachines({ serverId });

        const eventRef = FOLDER_FILE_ARRIVED_EVENT_REF_V1;
        const { pluginId } = eventRef;
        const sourceCustody = { kind: 'development' as const, registeredRootId: 'machine-services-root' };
        const executionOrigin = { serverIdentityId: SERVER_IDENTITY_ID, sourceRef: { machineId: own.id, pluginId, sourceCustody } };
        const { webhookEndpointSetup: _webhook, ...base } = eligibleEvent();
        const setupActionRef = { pluginId, localId: 'folder-watch/setup' };
        const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({ ...base,
            event: { ...base.event, id: `${pluginId}/${eventRef.localId}`, identity: eventRef, sourceCustody,
                automation: { ...base.event.automation, source: { sourceContractVersion: 1,
                    supportedObservationTransports: ['checkpointedPull'], setupActionRef, sourceConfigSchema: { type: 'object' } } } },
            setupAction: { ...base.setupAction, identity: setupActionRef, id: `${pluginId}/${setupActionRef.localId}` },
            observationBinding: { executionOrigin, materializationRef: { machineId: own.id, pluginId, materializationId: 'folder-observer' } },
        });
        const inputs = publishDaemonMergedProjectionInputs({ projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            installedPackagesById: { [pluginId]: { id: pluginId, displayName: 'Machine services', version: '1.0.0', enabled: true,
                source: { kind: 'path', locator: '/sources/machine-services' }, occurrenceId: event.event.occurrenceId, sourceCustody, executionOrigin } },
        }), automationEligibleEvents: [event] });
        const projection = inputs.pluginUiProjection;
        const facts = readPluginUiExecutionOriginCandidates({ pluginId, projection,
            members: [{ machineId: own.id, serverId, serverIdentityId: SERVER_IDENTITY_ID, projection, phase: 'current', interactionEnabled: true }] });
        const dispose = publishCommittedAppShellPluginUiProjection(() => projection, id => id === pluginId ? facts : null);
        function Editor() {
            const model = usePluginEventAutomationComposer({ machineId: own.id, serverId,
                projectionPhase: 'ready', projectionInputs: inputs, initialEventRef: eventRef });
            return <PluginEventAutomationComposerContent model={model} folderSetup />;
        }
        try {
            const screen = await renderScreen(<Editor />);
            await waitForHomeGovernance(() => expect(screen.findByTestId('automation-event-watcher-picker')).not.toBeNull());
            await screen.pressByTestIdAsync('automation-event-watcher-picker');
            const options = screen.findAll(node => typeof node.props.testID === 'string'
                && node.props.testID.startsWith('automation-event-watcher-option-') && node.props.accessibilityState);
            expect(options.find(node => node.props.testID.includes(own.id))?.props.accessibilityState)
                .toMatchObject({ selected: false });
            expect(screen.getTextContent()).toContain(t('automations.form.trigger.watcherNotOwned'));
            expect(screen.getTextContent()).toContain(t('settingsProviders.detail.machineOffline'));
            for (const id of [shared.id, offline.id]) {
                expect(options.find(node => node.props.testID.includes(id))?.props.accessibilityState)
                    .toMatchObject({ disabled: true });
            }
        } finally { dispose(); }
    });

    it.each(['sentry', 'posthog'] as const)('admits the real %s source through shared watcher selection without a portable release', async (provider) => {
        const { PLUGIN_MANIFEST: declared } = provider === 'sentry'
            ? await import('../../../../../../packages/plugins/sentry/src/manifest')
            : await import('../../../../../../packages/plugins/posthog/src/manifest');
        // Hosts consume the admitted manifest, not the cold emitted declaration facts.
        const { ingestPluginManifestV2 } = await import('@happier-dev/protocol/plugins/manifest');
        const admittedManifest = ingestPluginManifestV2(declared);
        if (!admittedManifest.ok) throw new Error('Expected the admitted source manifest');
        const manifest = admittedManifest.manifest;
        const declaration = manifest.contributes.events?.filter(row => row.kind === 'event').find(row => row.automation?.eligible);
        if (!declaration?.automation) throw new Error('Expected the real source Event declaration');
        const pluginId = manifest.id;
        const sourceCustody = { kind: 'development' as const, registeredRootId: `${pluginId}-root` };
        const executionOrigin = { serverIdentityId: SERVER_IDENTITY_ID,
            sourceRef: { machineId: WATCHER_MACHINE_ID, pluginId, sourceCustody } };
        const materializationRef = { machineId: WATCHER_MACHINE_ID, pluginId, materializationId: `${pluginId}-observer` };
        const sourceProjection = publishDaemonMergedProjectionInputs({ projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            installedPackagesById: { [pluginId]: { id: pluginId, displayName: pluginId, version: manifest.version,
                enabled: true, source: { kind: 'path', locator: `/sources/${pluginId}` }, occurrenceId: 'source-occurrence-a', sourceCustody, executionOrigin } },
        }) });
        const facts = readPluginUiExecutionOriginCandidates({ pluginId, projection: sourceProjection.pluginUiProjection,
            members: [{ machineId: WATCHER_MACHINE_ID, serverId, serverIdentityId: SERVER_IDENTITY_ID,
                projection: sourceProjection.pluginUiProjection, phase: 'current', interactionEnabled: true }] });
        const dispose = publishCommittedAppShellPluginUiProjection(() => sourceProjection.pluginUiProjection,
            id => id === pluginId ? facts : null);
        try {
            const setupRef: unknown = declaration.automation.source.setupActionRef;
            const { PluginContributionIdentityV1Schema } = await import('@happier-dev/protocol/plugins/contribution-identity');
            const qualifiedSetupRef = PluginContributionIdentityV1Schema.safeParse(setupRef);
            const setupLocalId = typeof setupRef === 'string' ? setupRef : qualifiedSetupRef.success ? qualifiedSetupRef.data.localId : null;
            if (!setupLocalId) throw new Error('Expected declared setup Action');
            const setupAction = manifest.contributes.actions?.find(row => row.id === setupLocalId);
            if (!setupAction?.inputSchema) throw new Error('Expected the real source setup Action input schema');
            const { normalizePluginActionInputHintsV2 } = await import('@happier-dev/protocol/plugins/actions/v2');
            const source = declaration.automation.source;
            const fixture = eligibleEvent();
            const event = { ...fixture,
                event: { ...fixture.event, id: `${pluginId}/${declaration.id}`, identity: { pluginId, localId: declaration.id },
                    occurrenceId: 'source-occurrence-a', sourceCustody, payloadSchema: declaration.payloadSchema,
                    automation: { v: 1 as const, eligible: true as const, source: {
                        sourceContractVersion: source.sourceContractVersion,
                        supportedObservationTransports: source.supportedObservationTransports,
                        sourceConfigSchema: source.sourceConfigSchema,
                        setupActionRef: { pluginId, localId: setupLocalId },
                    } } },
                setupAction: { ...fixture.setupAction, id: `${pluginId}/${setupLocalId}`, identity: { pluginId, localId: setupLocalId },
                    occurrenceId: 'source-occurrence-a', inputSchema: setupAction.inputSchema,
                    inputHints: normalizePluginActionInputHintsV2(setupAction.inputHints, setupAction.inputSchema) ?? null },
                observationBinding: { executionOrigin, materializationRef },
            } satisfies DaemonContributionRegistryProjectionAutomationEligibleEventV1 & { observationBinding: unknown };
            const inputs = { ...sourceProjection, automationEligibleEvents: [event] };
            const hook = await renderHook((projectionInputs: DaemonMergedProjectionInputs | null) => usePluginEventAutomationComposer({
                machineId: projectionInputs ? WATCHER_MACHINE_ID : null, serverId,
                projectionInputs, projectionPhase: projectionInputs ? 'ready' : 'idle', initialEventRef: event.event.identity,
            }), { initialProps: null as DaemonMergedProjectionInputs | null });
            expect(hook.getCurrent().watcherCandidates).toHaveLength(1);
            const candidate = hook.getCurrent().watcherCandidates[0]!;
            expect(isPluginMachineExecutionOriginCandidateSelectable(candidate)).toBe(true);
            expect(getPluginExecutionOriginCandidateOrigin(candidate)).toEqual(executionOrigin);
            await act(async () => hook.getCurrent().selectWatcher(candidate));
            expect(hook.getCurrent().selectedWatcherOrigin).toEqual(executionOrigin);
            await hook.rerender(inputs);
            await waitForHomeGovernance(() => expect(hook.getCurrent().selectedEvent?.event.identity).toEqual(event.event.identity));
            expect(hook.getCurrent().watcherCandidates[0]?.validation).toEqual({ kind: 'admitted' });
            expect(hook.getCurrent().sourceStatus).toBe('idle');
        } finally { dispose(); }
    });

    it.each([
        { name: 'one other admitted observer still requires a choice', others: ['observer-c'], expected: null },
        { name: 'one other admitted observer before its Event catalog loads still requires a choice', others: ['observer-c'], catalogPending: true, expected: null },
        { name: 'several other admitted observers require a choice', others: ['observer-c', 'observer-d'], expected: null },
        { name: 'the service Machine when it is the only admitted observer still requires a choice', others: [], expected: null },
        { name: 'an explicit service-Machine choice despite another observer', others: ['observer-c'], explicit: WATCHER_MACHINE_ID, expected: WATCHER_MACHINE_ID },
        { name: 'an unavailable explicit observer without relocation', others: ['observer-c'], explicit: 'retired-observer', expected: null },
    ])('keeps observer selection independent of a watched-service subject: $name', async ({ others, explicit, expected, catalogPending }) => {
        const { sync } = await import('@/sync/sync');
        const { replacePluginAccountAvailabilityProjection, readPluginAccountAvailability } = await import('@/sync/domains/plugins/availability/projection');
        const machines = [WATCHER_MACHINE_ID, ...others];
        harness.answer(serverId, '/v1/machines', { body: machines.map(id => createPlainMachineRowFixture({ id, accountId: 'account-a' })) });
        const scope = captureActiveServerAccountScopeLifetime()?.scope;
        if (!scope) throw new Error('Expected the connected Account scope');
        await sync.refreshMachines({ serverId: scope.serverId });
        const materializations = machines.map((machineId, index) => ({ ...stableMaterialization, machineId,
            materializationId: `${MATERIALIZATION_ID}-${index}` }));
        const baseEvent = eligibleEvent();
        const materializationRef = { machineId: WATCHER_MACHINE_ID, pluginId: PLUGIN_ID, materializationId: materializations[0]!.materializationId };
        const event = explicit === WATCHER_MACHINE_ID ? { ...baseEvent, observationBinding: {
            executionOrigin: { serverIdentityId: SERVER_IDENTITY_ID, materializationRef }, materializationRef,
        } } : baseEvent;
        const { createPluginEventAutomationSetupResultV1JsonSchema } = await import('@happier-dev/protocol/automations/event-setup-result');
        const release = availabilityResponse.release!;
        const currentIntent = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
            ...availabilityResponse, availabilityCursor: 2,
            release: { ...release, normalizedManifest: { ...release.normalizedManifest, contributes: {
                actions: [{ id: SETUP_ACTION_LOCAL_ID, title: event.setupAction.title, scopes: ['global'],
                    surfaces: ['plugin'], dangerLevel: 'safe', execution: { target: 'daemon' },
                    inputSchema: event.setupAction.inputSchema,
                    resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(3, event.event.automation.source.sourceConfigSchema) }],
                webhooks: [{ id: WEBHOOK_LOCAL_ID, title: 'Repository delivery',
                    verifier: { kind: 'capabilityUrl_v1', routing: 'accountEndpoint' }, delivery: 'recordReceiptOnly' }],
                events: [{ kind: 'event', id: EVENT_LOCAL_ID, title: event.event.title,
                    payloadSchema: event.event.payloadSchema, automation: event.event.automation }],
            } } },
        });
        replacePluginAccountAvailabilityProjection({ scope, snapshot: {
            availabilityCursor: 2, intentReads: [{ pluginId: PLUGIN_ID, response: currentIntent }], materializations,
            snapshots: materializations.map(materialization => ({ serverIdentityId: SERVER_IDENTITY_ID,
                machineId: materialization.machineId, materializations: [materialization] })),
        } });
        expect(readPluginAccountAvailability(scope).readMaterializations()).toMatchObject({ kind: 'available', materializations });
        const hook = await renderHook((inputs: DaemonMergedProjectionInputs | null) => usePluginEventAutomationComposer({ machineId: inputs ? WATCHER_MACHINE_ID : null, serverId,
            projectionPhase: inputs ? 'ready' : 'idle', projectionInputs: inputs, initialEventRef: event.event.identity,
            initialSetupSeed: { eventRef: event.event.identity, ...(explicit ? { monitoringMachineId: explicit } : {}),
                setupInput: { subject: { kind: 'machineService', machineId: WATCHER_MACHINE_ID, serviceId: 'watched-service' } } },
        }), { initialProps: catalogPending ? null : projectionInputs(event) });
        await waitForHomeGovernance(() => {
            expect(hook.getCurrent().watcherCandidates).toHaveLength(explicit ? Number(machines.includes(explicit)) : machines.length);
            expect(hook.getCurrent().watcherFailures).toEqual([]);
            if (!catalogPending) expect(hook.getCurrent().selectedEvent?.event.identity).toEqual(event.event.identity);
        });
        await flushHookEffects();
        const origin = hook.getCurrent().selectedWatcherOrigin;
        expect(origin ? ('materializationRef' in origin ? origin.materializationRef.machineId : origin.sourceRef.machineId) : null).toBe(expected);
        expect(hook.getCurrent().sourceStatus).toBe(explicit && expected === null ? 'unavailable' : 'idle');
        expect(hook.getCurrent().createDraft).toBeNull();
        expect(endpointReads()).toHaveLength(0);
        expect(editorProjectionReads).toHaveLength(0);
        if (catalogPending) {
            await hook.rerender(projectionInputs(event));
            await waitForHomeGovernance(() => expect(hook.getCurrent().selectedEvent?.event.identity).toEqual(event.event.identity));
            expect(hook.getCurrent().selectedWatcherOrigin).toEqual(origin);
        }
        if (!explicit) {
            const serviceCandidate = hook.getCurrent().watcherCandidates.find(candidate => {
                const current = getPluginExecutionOriginCandidateOrigin(candidate);
                return ('materializationRef' in current ? current.materializationRef.machineId : current.sourceRef.machineId) === WATCHER_MACHINE_ID;
            });
            if (!serviceCandidate) throw new Error('Expected the admitted service Machine');
            await act(async () => hook.getCurrent().selectWatcher(serviceCandidate));
            await hook.rerender();
            expect(hook.getCurrent().selectedWatcherOrigin).toEqual(getPluginExecutionOriginCandidateOrigin(serviceCandidate));
        }
    });

    it('bootstraps an unseeded Event only from an explicit current watcher choice', async () => {
        const event = eligibleEvent();
        const seed = { eventRef: event.event.identity, setupInput: { repository: 'acme/widgets' } };
        const hook = await renderHook((phase: DaemonMergedProjectionPhase) => usePluginEventAutomationComposer({
            machineId: phase === 'idle' ? null : WATCHER_MACHINE_ID, serverId,
            projectionPhase: phase, projectionInputs: phase === 'ready' ? projectionInputs(event) : null,
            initialEventRef: event.event.identity, initialSetupSeed: seed,
        }), { initialProps: 'idle' });
        expect(hook.getCurrent().eventCatalogStatus).toBe('idle');
        expect(hook.getCurrent().watcherCandidates).toHaveLength(1);
        expect(hook.getCurrent().selectedWatcherOrigin).toBeNull();
        expect(hook.getCurrent().selectedEvent).toBeNull();
        expect(hook.getCurrent().createDraft).toBeNull();
        const candidate = hook.getCurrent().watcherCandidates[0]!;
        await act(async () => hook.getCurrent().selectWatcher({ ...candidate,
            ...('materialization' in candidate ? { materialization: { ...candidate.materialization, materializationId: 'retired-materialization' } } : {}) }));
        expect(hook.getCurrent().selectedWatcherOrigin).toBeNull();
        await act(async () => hook.getCurrent().selectWatcher(hook.getCurrent().watcherCandidates[0]!));
        expect(hook.getCurrent().selectedWatcherOrigin).toMatchObject({ materializationRef: { machineId: WATCHER_MACHINE_ID } });
        await hook.rerender('loading');
        expect(hook.getCurrent().eventCatalogStatus).toBe('loading');
        await hook.rerender('error');
        expect(hook.getCurrent().eventCatalogStatus).toBe('unavailable');
        expect(hook.getCurrent().createDraft).toBeNull();
        await hook.rerender('ready');
        await waitForHomeGovernance(() => expect(hook.getCurrent().selectedEvent?.event.identity).toEqual(event.event.identity));
        expect(hook.getCurrent().eventCatalogStatus).toBe('ready');
        expect(hook.getCurrent().selectedWatcherOrigin).toMatchObject({ materializationRef: { machineId: WATCHER_MACHINE_ID } });
        expect(hook.getCurrent().sourceStatus).toBe('idle');
        expect(hook.getCurrent().createDraft).toBeNull();
        expect(endpointReads()).toHaveLength(0);
    });

    it.each(['unchanged', 'display changed', 'required reordered', 'enum reordered', 'source version changed', 'payload schema changed',
        'setup input changed', 'permission changed'] as const)(
        'reconciles an open Event editor when the catalog is republished (%s)', async (contract) => {
            const { InlinePluginEventEditor } = await import('./PluginEventAutomationEditor');
            const { Modal } = await import('@/modal');
            const fixture = eligibleEvent();
            const previous = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
                ...fixture,
                setupAction: {
                    ...fixture.setupAction,
                    inputSchema: {
                        type: 'object', additionalProperties: false,
                        properties: {
                            repositoryId: { type: 'string' },
                            scope: { default: 'all', enum: ['all', { mode: 'limited', include: ['issues', 'pulls'] }] },
                        },
                        ...(contract === 'required reordered' ? { required: ['repositoryId', 'scope'] } : {}),
                    },
                    inputHints: { fields: [{ path: 'repositoryId', title: 'Repository', widget: 'text' }] },
                },
                observationBinding: {
                    executionOrigin: { serverIdentityId: SERVER_IDENTITY_ID, materializationRef: endpointReadResult().targetMaterialization },
                    materializationRef: endpointReadResult().targetMaterialization,
                },
            });
            const publication = (occurrenceId: string, version: number, payloadSchema = previous.event.payloadSchema) =>
                DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
                    ...previous,
                    event: { ...previous.event, occurrenceId, payloadSchema, automation: {
                        ...previous.event.automation,
                        source: { ...previous.event.automation.source, sourceContractVersion: version },
                    } },
                    setupAction: { ...previous.setupAction, occurrenceId },
                });
            harness.answer(serverId, 'GET /v1/machines/' + WATCHER_MACHINE_ID, {
                body: { machine: createPlainMachineRowFixture({ id: WATCHER_MACHINE_ID, accountId: 'account-a' }) },
            });
            setupEvent = previous;
            const invocations: Array<ReturnType<typeof ActionInvokeInputSchema.parse>> = [];
            await answerExternalActionAccountForHome(harness, serverId, {
                machineId: WATCHER_MACHINE_ID, actionId: 'action.invoke', tokenEpoch: 0, requesterInvocation: 'required',
                execute: input => {
                    invocations.push(ActionInvokeInputSchema.parse(input));
                    return editSeed(previous).source;
                },
            });
            const completed = vi.fn();
            function Editor({ inputs }: Readonly<{ inputs: DaemonMergedProjectionInputs }>) {
                const model = usePluginEventAutomationComposer({
                    machineId: WATCHER_MACHINE_ID, serverId, defaultWatcherMachineId: WATCHER_MACHINE_ID,
                    projectionPhase: 'ready', projectionInputs: inputs,
                });
                return <InlinePluginEventEditor model={model} presentation="inFlow" onComplete={completed} onCancel={() => {}} />;
            }
            const screen = await renderScreen(<Editor inputs={projectionInputs(previous)} />);
            const model = () => screen.findByType(InlinePluginEventEditor).props.model as ReturnType<typeof usePluginEventAutomationComposer>;
            await waitForHomeGovernance(() => expect(model().eligibleEvents[0]?.event.occurrenceId).toBe(previous.event.occurrenceId));
            await screen.pressByTestIdAsync('automation-event-picker');
            await screen.pressByTestIdAsync(`automation-event-option-${previous.event.id}`);
            await screen.pressByTestIdAsync('automation-event-filter-add-clause');
            const filterInput = 'automation-event-filter-clause-draft-0-value';
            await act(async () => screen.changeTextByTestId(filterInput, 'kept'));
            await waitForHomeGovernance(() => expect(model().selectedWatcherOrigin).not.toBeNull());

            const announce = async (event: typeof previous) => {
                setupEvent = event;
                await screen.update(<Editor inputs={projectionInputs(event)} />);
                await waitForHomeGovernance(() => expect(model().eligibleEvents[0]?.event.occurrenceId).toBe(event.event.occurrenceId));
            };
            const republished = publication('github-generation-b', contract === 'source version changed' ? 4 : 3,
                contract === 'payload schema changed'
                    ? { type: 'object', properties: { eventId: { type: 'integer' } } }
                    : contract === 'display changed'
                        ? { ...previous.event.payloadSchema, description: 'Repository event payload',
                            properties: { eventId: { type: 'string', title: 'Event ID' } } }
                        : previous.event.payloadSchema);
            const next = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
                ...republished,
                event: contract === 'display changed' ? {
                    ...republished.event, title: 'Repository activity', description: 'Updates from your repository',
                } : contract === 'permission changed' ? {
                    ...republished.event, automation: { ...republished.event.automation,
                        source: { ...republished.event.automation.source, strangersCanWrite: true } },
                } : republished.event,
                setupAction: contract === 'display changed' ? {
                    ...republished.setupAction, title: 'Choose a repository', description: 'Select a repository to watch',
                    inputSchema: { ...republished.setupAction.inputSchema,
                        properties: { ...republished.setupAction.inputSchema.properties,
                            repositoryId: { type: 'string', description: 'Repository identifier' } } },
                } : contract === 'required reordered' || contract === 'enum reordered' ? {
                    ...republished.setupAction,
                    inputSchema: contract === 'required reordered'
                        ? { ...republished.setupAction.inputSchema, required: ['scope', 'repositoryId'] }
                        : { ...republished.setupAction.inputSchema, properties: {
                            ...republished.setupAction.inputSchema.properties,
                            scope: { default: 'all', enum: [{ include: ['issues', 'pulls'], mode: 'limited' }, 'all'] },
                        } },
                } : contract === 'setup input changed' ? {
                    ...republished.setupAction,
                    inputSchema: { ...republished.setupAction.inputSchema, properties: { repositoryId: { type: 'integer' } } },
                } : republished.setupAction,
            });
            await announce(next);
            if (contract === 'source version changed' || contract === 'payload schema changed'
                || contract === 'setup input changed' || contract === 'permission changed') {
                expect(model()).toMatchObject({ selectedEvent: null, sourceStatus: 'unavailable', createDraft: null });
                expect(model().sourceFailure?.reason).toBe('event_contribution_not_current');
                expect(invocations).toHaveLength(0);
                return;
            }

            expect(model().selectedEvent?.event.occurrenceId).toBe(next.event.occurrenceId);
            expect(screen.findByTestId(filterInput)?.props.value).toBe('kept');
            expect(model().filterValid).toBe(true);
            if (contract === 'required reordered' || contract === 'enum reordered') return;
            const openSetup = async (afterPress?: () => Promise<void>) => {
                const priorShows = vi.mocked(Modal.show).mock.calls.length;
                const shown = createDeferred<ActionInputFormModalProps['form']>();
                vi.mocked(Modal.show).mockImplementationOnce(config => {
                    shown.resolve((config.props as Pick<ActionInputFormModalProps, 'form'>).form);
                    return 'republished-event-setup';
                });
                await screen.pressByTestIdAsync('automation-event-configure-source');
                await afterPress?.();
                await waitForHomeGovernance(() => expect(Modal.show).toHaveBeenCalledTimes(priorShows + 1));
                return shown.promise;
            };
            const retiredForm = await openSetup();
            const latest = publication('github-generation-c', 3);
            await announce(latest);
            expect(model()).toMatchObject({
                selectedEvent: { event: { occurrenceId: latest.event.occurrenceId } },
                sourceFailure: { code: 'event_retired', retryable: true },
            });
            expect(Modal.hide).toHaveBeenCalledWith('republished-event-setup');
            await act(async () => { await retiredForm.submit(); });
            expect(invocations).toHaveLength(0);

            let atOpen = latest;
            let afterPress: (() => Promise<void>) | undefined;
            if (contract === 'unchanged') {
                atOpen = publication('github-generation-d', 3);
                const releaseProjection = createDeferred<void>();
                let projectionRequested = false;
                beforeEditorProjectionReply = async () => {
                    beforeEditorProjectionReply = null;
                    projectionRequested = true;
                    await releaseProjection.promise;
                };
                afterPress = async () => {
                    try {
                        await waitForHomeGovernance(() => expect(projectionRequested).toBe(true));
                        await announce(atOpen);
                    } finally {
                        releaseProjection.resolve();
                    }
                };
            }
            const form = await openSetup(afterPress);
            await act(async () => expect(await form.submit()).toMatchObject({ kind: 'settled', outcome: { ok: true } }));
            await waitForHomeGovernance(() => expect(model().sourceStatus).toBe('configured'));
            expect(invocations).toMatchObject([{ action: atOpen.setupAction.identity, expectedContributorOccurrenceId: atOpen.setupAction.occurrenceId }]);
            expect(model().createDraft?.draft).toMatchObject({
                expectedEventOccurrenceId: atOpen.event.occurrenceId,
                expectedSetupActionOccurrenceId: atOpen.setupAction.occurrenceId,
            });

            const configured = publication('github-generation-e', 3);
            await announce(configured);
            expect(model().sourceStatus).toBe('configured');
            expect(model().createDraft?.draft).toMatchObject({
                expectedEventOccurrenceId: configured.event.occurrenceId,
                expectedSetupActionOccurrenceId: configured.setupAction.occurrenceId,
            });
            await screen.pressByTestIdAsync('automation-plugin-event-done');
            expect(completed).toHaveBeenCalledWith(expect.objectContaining({
                eventRef: configured.event.identity,
                filter: { v: 1, all: [{ op: 'eq', field: '/eventId', value: 'kept' }] },
                sourceConfig: editSeed(previous).source.sourceConfig,
            }), expect.anything());
            expect(invocations).toHaveLength(1);
        },
    );

    it.each([
        [true, false, 'pull'], [false, false, 'pull'], [true, true, 'pull'],
        [true, true, 'webhook'], [true, true, 'channel webhook'],
    ] as const)('opens the selected Machine catalog for a saved Event (compatible=%s, predecessor offline=%s, transport=%s)', async (compatible, predecessorOffline, transport) => {
        const webhook = transport !== 'pull';
        const { PluginEventAutomationEditor, InlinePluginEventEditor } = await import('./PluginEventAutomationEditor');
        const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
        const { sync } = await import('@/sync/sync');
        const secondMachineId = 'watcher-machine-b';
        const secondMaterialization = { ...stableMaterialization, machineId: secondMachineId, materializationId: 'github-materialization-b' };
        const materializations = [stableMaterialization, secondMaterialization];
        harness.answer(serverId, '/v1/machines', { body: materializations.map(({ machineId }) =>
            createPlainMachineRowFixture({ id: machineId, accountId: 'account-a' })) });
        for (const { machineId } of materializations) {
            harness.answer(serverId, `GET /v1/machines/${machineId}`, {
                body: { machine: createPlainMachineRowFixture({ id: machineId, accountId: 'account-a' }) },
            });
        }
        const scope = captureActiveServerAccountScopeLifetime()!.scope;
        replacePluginAccountAvailabilityProjection({ scope, snapshot: {
            availabilityCursor: 2,
            intentReads: [{ pluginId: PLUGIN_ID, response: availabilityResponse }],
            materializations,
            snapshots: materializations.map(materialization => ({ serverIdentityId: SERVER_IDENTITY_ID,
                machineId: materialization.machineId, materializations: [materialization] })),
        } });
        const bindingFor = ({ machineId, materializationId, pluginId }: typeof stableMaterialization) => {
            const materializationRef = { machineId, materializationId, pluginId };
            return { executionOrigin: { serverIdentityId: SERVER_IDENTITY_ID, materializationRef }, materializationRef };
        };
        const fixture = eligibleEvent();
        const eventA = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
            ...fixture, observationBinding: bindingFor(stableMaterialization),
            setupAction: { ...fixture.setupAction,
                inputSchema: { type: 'object', properties: { repositoryId: { type: 'string' } },
                    required: ['repositoryId'], additionalProperties: false },
                inputHints: { fields: [{ path: 'repositoryId', title: 'Repository', widget: 'text', required: true }] },
            },
        });
        const eventB = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
            ...eventA,
            observationBinding: bindingFor(secondMaterialization),
            event: {
                ...eventA.event, occurrenceId: 'github-generation-b',
                payloadSchema: { type: 'object', properties: { eventId: { type: 'string' }, observer: { type: 'string' } },
                    required: ['eventId'], additionalProperties: false },
                automation: { ...eventA.event.automation,
                    source: { ...eventA.event.automation.source, sourceContractVersion: compatible ? 3 : 4 } },
            },
            setupAction: { ...eventA.setupAction, occurrenceId: 'github-generation-b' },
        });
        watcherEvents.set(WATCHER_MACHINE_ID, eventA);
        if (predecessorOffline) offlineEditorWatchers.add(WATCHER_MACHINE_ID);
        watcherEvents.set(secondMachineId, eventB);
        const seed: PluginEventAutomationEditSeed = {
            ...editSeed(eventA), observation: webhook ? {
                kind: 'durablePush', webhookEndpointId: PluginWebhookEndpointIdV1Schema.parse(WEBHOOK_ENDPOINT_ID),
                webhookRoutingSourceInstanceId: transport === 'channel webhook' ? 'channels.connection.telegram-integration' : SOURCE_INSTANCE_ID,
            } : { kind: 'checkpointedPull',
                watcherMaterializationRef: endpointReadResult().targetMaterialization },
            filter: { v: 1, all: [{ op: 'eq', field: '/eventId', value: 'retained' }] },
        };
        const channelRoutingId = 'channels.connection.telegram-integration';
        const oldEndpoint = { ...endpointReadResult('ready'),
            ...(transport === 'channel webhook' ? { sourceInstanceId: channelRoutingId } : {}) };
        let endpoint = oldEndpoint;
        const target = bindingFor(secondMaterialization).materializationRef;
        const retargetPath = getActionSpec('plugin.webhook.endpoint.retarget').serverTransport!.path;
        if (webhook) {
            const { PluginWebhookEndpointRetargetInputV1Schema } = await import('@happier-dev/protocol/plugins/webhooks/endpointV1');
            harness.answer(serverId, endpointReadPath, { select: () => ({ body: endpoint }) });
            harness.answer(serverId, retargetPath, { select: (input) => {
                expect(PluginWebhookEndpointRetargetInputV1Schema.parse(input)).toMatchObject({
                    webhookEndpointId: WEBHOOK_ENDPOINT_ID, expectedRevision: oldEndpoint.revision, targetMaterialization: target,
                });
                return { body: { kind: 'incompatible', currentRevision: oldEndpoint.revision } };
            } });
        }
        const movedSource = { ...seed.source, sourceConfig: { repositoryId: '84' }, displayLabel: 'acme/moved' };
        const destinations: string[] = [];
        await answerExternalActionAccountForHome(harness, serverId, {
            machineId: secondMachineId, actionId: 'action.invoke', tokenEpoch: 0, requesterInvocation: 'required',
            execute: (input, { target }) => {
                expect(ActionInvokeInputSchema.parse(input)).toMatchObject({
                    action: eventB.setupAction.identity, expectedContributorOccurrenceId: 'github-generation-b',
                    input: { repositoryId: '42' },
                });
                destinations.push(target.machineId);
                return movedSource;
            },
        });
        await sync.refreshMachines({ serverId });
        const completed: Array<AutomationPluginEventDefinitionTrigger & { enabled: boolean }> = [];
        const hook = await renderHook(() => null, { wrapper: ({ children }) => <>{children}
            <PluginEventAutomationEditor automationId={seed.automationId} clientId="event-row"
                value={null} seed={seed} authoringMachineId={WATCHER_MACHINE_ID} serverId={serverId}
                onComplete={value => completed.push({ ...value, enabled: seed.enabled })} onCancel={() => {}} />
        </> });
        const model = () => hook.tree.root.findByType(InlinePluginEventEditor).props.model as ReturnType<typeof usePluginEventAutomationComposer>;
        if (predecessorOffline) {
            if (webhook) {
                await waitForHomeGovernance(() => expect(endpointReads()).toHaveLength(1));
                await flushHookEffects({ cycles: 8 });
                if (transport === 'channel webhook') {
                    expect(model().eventCatalogStatus).toBe('unavailable');
                    expect(hook.tree.root.findAllByProps({ testID: 'automation-event-watcher-picker' })).toHaveLength(0);
                    expect(model().createDraft).toBeNull();
                    return;
                }
            } else {
                await waitForHomeGovernance(() => expect(model().eventCatalogStatus).toBe('unavailable'));
            }
            expect(hook.tree.root.findAllByProps({ testID: 'automation-event-watcher-picker' }).length).toBeGreaterThan(0);
            expect(model().createDraft).toBeNull();
        } else {
            await waitForHomeGovernance(() => expect({
                reads: editorProjectionReads, catalog: model().eventCatalogStatus,
                event: model().selectedEvent?.event.occurrenceId, setup: model().sourceStatus, failure: model().sourceFailure,
            }).toEqual({ reads: expect.arrayContaining([WATCHER_MACHINE_ID]), catalog: 'ready',
                event: eventA.event.occurrenceId, setup: 'configured', failure: null }));
            expect(model().createDraft).not.toBeNull();
        }
        const candidate = model().watcherCandidates.find(value =>
            getPluginMachineExecutionOriginRef(getPluginExecutionOriginCandidateOrigin(value)).machineId === secondMachineId);
        expect(candidate).toBeDefined();
        await act(async () => expect(model().selectWatcher(candidate!)).toBe(true));
        await flushHookEffects({ cycles: 8 });
        expect(editorProjectionReads).toContain(secondMachineId);
        if (webhook) {
            await waitForHomeGovernance(() => expect(model()).toMatchObject({
                sourceStatus: 'configured', selectedEvent: { event: { occurrenceId: 'github-generation-b' } },
            }));
            const { completePluginEventAutomationEditor } = await import('./PluginEventAutomationEditor');
            await act(async () => completePluginEventAutomationEditor(model(), hook.tree.root.findByType(InlinePluginEventEditor).props.onComplete));
            expect(completed).toHaveLength(1);
            expect(completed[0]).toMatchObject({ observationTransport: {
                kind: 'durablePush', webhookEndpointId: WEBHOOK_ENDPOINT_ID, endpointMaterializationRef: target,
            }, sourceConfig: seed.source.sourceConfig, filter: seed.filter });
            expect(destinations).toEqual([]);
            expect(harness.requestsFor(retargetPath)).toHaveLength(0);

            const { updateWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
            const { formatWorkflowProblemMessage } = await import('@/components/workflows/presentation/workflowProblemPresentation');
            const { t } = await import('@/text');
            const { enabled, ...trigger } = completed[0]!;
            const { addWorkflowTrigger, removeWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
            const { editWorkflowTriggerDraft, EMPTY_WORKFLOW_TRIGGER_DRAFT, saveWorkflowTriggerDraft } =
                await import('@/components/workflows/triggers/workflowTriggerDraft');
            const { WorkflowTriggerSetV1Schema } = await import('@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1');
            const savedSet = WorkflowTriggerSetV1Schema.parse({
                automationId: seed.automationId, revision: 4, enabled: true, health: 'available', triggers: [],
            });
            const draft = editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT, {
                kind: 'update', triggerId: seed.triggerId, enabled, trigger,
            });
            const save = () => saveWorkflowTriggerDraft({
                workflow: 'workflow-1', project: null, set: savedSet, draft,
                writer: { add: request => addWorkflowTrigger(request), remove: removeWorkflowTrigger, update: updateWorkflowTrigger },
            });
            const refusedMove = await save();
            expect(refusedMove).toMatchObject({ kind: 'failed', set: savedSet, remaining: draft, error: { rawCode: 'incompatible' } });
            if (refusedMove.kind !== 'failed') throw new Error('Expected the Home to refuse the move');
            expect(formatWorkflowProblemMessage(refusedMove.error)).toBe(t('settingsPlugins.webhookAdministration.targetIncompatible'));
            const triggerPath = `/v3/automations/${seed.automationId}?hostedWorkflowSite=1`;
            expect(harness.requestsFor(triggerPath)).toHaveLength(0);

            harness.answer(serverId, retargetPath, { select: () => {
                endpoint = { ...oldEndpoint, revision: oldEndpoint.revision + 1, targetMaterialization: target };
                return { body: {
                    kind: 'retargeted', webhookEndpointId: WEBHOOK_ENDPOINT_ID, revision: endpoint.revision,
                    previousTargetMaterialization: oldEndpoint.targetMaterialization, targetMaterialization: target,
                } };
            } });
            harness.answer(serverId, `GET ${triggerPath}`, { status: 503, body: { error: 'storage_unavailable' } });
            await expect(save()).resolves.toMatchObject({ kind: 'failed', set: savedSet, remaining: draft, error: { rawCode: 'storage_unavailable' } });
            expect(harness.requestsFor(triggerPath)).toHaveLength(1);
            expect(harness.requestsFor(retargetPath)).toHaveLength(2);
            expect(endpoint.publicUrl).toBe(oldEndpoint.publicUrl);
            await expect(save()).resolves.toMatchObject({ kind: 'failed', set: savedSet, remaining: draft, error: { rawCode: 'storage_unavailable' } });
            expect(harness.requestsFor(triggerPath)).toHaveLength(2);
            expect(harness.requestsFor(retargetPath)).toHaveLength(2);
            return;
        }
        await waitForHomeGovernance(() => {
            expect(model().selectedEvent?.event.occurrenceId ?? null).toBe(compatible ? 'github-generation-b' : null);
            expect(model().createDraft).toBeNull();
        });
        expect(model().filterClauses[0]?.valueText).toBe('retained');
        expect(model().sourceStatus).toBe(compatible ? 'idle' : 'unavailable');
        if (!compatible) {
            await act(async () => model().configureSource());
            expect(destinations).toEqual([]);
            return;
        }

        const { Modal } = await import('@/modal');
        const submitForm = createDeferred<ActionInputFormModalProps['form']>();
        vi.mocked(Modal.show).mockImplementationOnce(config => {
            submitForm.resolve((config.props as Pick<ActionInputFormModalProps, 'form'>).form);
            return 'watcher-b-setup';
        });
        await act(async () => model().configureSource());
        await waitForHomeGovernance(() => expect(Modal.show).toHaveBeenCalledWith(
            expect.objectContaining({ props: expect.objectContaining({ form: expect.any(Object) }) }),
        ));
        const form = await submitForm.promise;
        const firstSetupRequest = harness.requests.length;
        await act(async () => expect(await form.submit()).toMatchObject({ kind: 'settled', outcome: { ok: true } }));
        await waitForHomeGovernance(() => expect(model().sourceStatus).not.toBe('settingUp'));
        expect({ status: model().sourceStatus, failure: model().sourceFailure, destinations },
            JSON.stringify(harness.requests.slice(firstSetupRequest).map(({ method, path }) => [method, path]))).toEqual({
            status: 'configured', failure: null, destinations: [secondMachineId],
        });
        const { completePluginEventAutomationEditor } = await import('./PluginEventAutomationEditor');
        await act(async () => completePluginEventAutomationEditor(model(), hook.tree.root.findByType(InlinePluginEventEditor).props.onComplete));
        expect(completed).toHaveLength(1);
        expect(completed[0]).toMatchObject({ observationTransport: {
            kind: 'checkpointedPull', watcherMaterializationRef: bindingFor(secondMaterialization).materializationRef,
        }, sourceConfig: movedSource.sourceConfig, filter: seed.filter });

        await hook.unmount();
        const reopened = await renderHook(() => null, { wrapper: ({ children }) => <>{children}
            <PluginEventAutomationEditor automationId={seed.automationId} clientId="event-row"
                value={completed[0]!} seed={seed} authoringMachineId={WATCHER_MACHINE_ID} serverId={serverId}
                onComplete={() => {}} onCancel={() => {}} />
        </> });
        const reopenedModel = () => reopened.tree.root.findByType(InlinePluginEventEditor).props.model as ReturnType<typeof usePluginEventAutomationComposer>;
        await waitForHomeGovernance(() => expect(reopenedModel()).toMatchObject({
            sourceStatus: 'configured', selectedEvent: { event: { occurrenceId: 'github-generation-b' } },
            createDraft: { draft: { source: { sourceConfig: movedSource.sourceConfig } } },
        }));
        expect(destinations).toEqual([secondMachineId]);
    });

    it('loads the real editor catalog only after its pending Event watcher is explicitly selected', async () => {
        const { PluginEventAutomationEditor, InlinePluginEventEditor } = await import('./PluginEventAutomationEditor');
        const event = eligibleEvent();
        const hook = await renderHook(() => null, { wrapper: ({ children }) => <>{children}
            <PluginEventAutomationEditor automationId="new" clientId="event-row" value={null} seed={null}
                initialSetupSeed={{ eventRef: event.event.identity, setupInput: { repository: 'acme/widgets' } }}
                authoringMachineId={null} serverId={serverId} onComplete={() => { throw new Error('must not enroll'); }} onCancel={() => {}} />
        </> });
        const model = () => hook.tree.root.findByType(InlinePluginEventEditor).props.model as ReturnType<typeof usePluginEventAutomationComposer>;
        expect(model().eventCatalogStatus).toBe('idle');
        expect(model().selectedEvent).toBeNull();
        expect(editorProjectionReads).toEqual([]);
        await act(async () => model().selectWatcher(model().watcherCandidates[0]!));
        await flushHookEffects();
        expect(editorProjectionReads).toEqual([WATCHER_MACHINE_ID]);
        await waitForHomeGovernance(() => expect(model().selectedEvent?.event.identity).toEqual(event.event.identity));
        expect(model().selectedWatcherOrigin).toMatchObject({ materializationRef: { machineId: WATCHER_MACHINE_ID } });
        expect(model().sourceStatus).toBe('idle');
        expect(model().createDraft).toBeNull();
        expect(endpointReads()).toHaveLength(0);
    });

    it('keeps the last Event options during refresh and presents the settled Machine refusal', async () => {
        const event = eligibleEvent();
        const inputs = projectionInputs(event);
        const { t } = await import('@/text');
        const { PluginEventAutomationComposerContent } = await import('./PluginEventAutomationComposerContent');
        function Composer({ phase }: Readonly<{ phase: DaemonMergedProjectionPhase }>) {
            const model = usePluginEventAutomationComposer({
                machineId: WATCHER_MACHINE_ID, serverId, projectionPhase: phase, projectionInputs: inputs,
                projectionFailureReason: phase === 'error' ? 'machine-unavailable' : undefined,
                initialEventRef: event.event.identity,
            });
            return <PluginEventAutomationComposerContent model={model} />;
        }
        const screen = await renderScreen(<Composer phase="ready" />);
        expect(screen.findByTestId('automation-event-picker')).not.toBeNull();
        await screen.update(<Composer phase="loading" />);
        expect(screen.findByTestId('automation-event-picker')).not.toBeNull();
        expect(screen.findByTestId('automation-event-catalog-status')).toBeNull();
        await screen.update(<Composer phase="error" />);
        expect(screen.findByProps({ testID: 'automation-event-catalog-status' }).props.children)
            .toBe(t('errors.machineNotAnswering'));
    });

    it('reads repository Event intent on the selected controller without assigning its watcher', async () => {
        const { TriggerPluginEventRows } = await import('@/components/workflows/triggers/TriggerPluginEventRows');
        const { InlinePluginEventEditor } = await import('./PluginEventAutomationEditor');
        const event = eligibleEvent();
        const controllerMachineId = 'project-controller';
        const hook = await renderHook(() => null, { wrapper: ({ children }) => <>{children}
            <TriggerPluginEventRows testID="event-row" editing when={{ kind: 'pluginEvent', value: null, eventRef: event.event.identity }}
                initialEventSeed={{ eventRef: event.event.identity, setupInput: { repository: 'acme/widgets' } }}
                machineId={controllerMachineId} serverId={serverId} onChange={() => { throw new Error('must not enroll'); }} />
        </> });
        const model = () => hook.tree.root.findByType(InlinePluginEventEditor).props.model as ReturnType<typeof usePluginEventAutomationComposer>;
        await waitForHomeGovernance(() => expect(editorProjectionReads).toEqual([controllerMachineId]));
        expect(model().selectedWatcherOrigin).toBeNull();
        await act(async () => model().selectWatcher(model().watcherCandidates[0]!));
        await flushHookEffects();
        expect(editorProjectionReads).toEqual([controllerMachineId, WATCHER_MACHINE_ID]);
        await waitForHomeGovernance(() => expect(model().selectedEvent?.event.identity).toEqual(event.event.identity));
        expect(model().sourceStatus).toBe('idle');
        expect(model().createDraft).toBeNull();
    });

    it('releases an unresolved refresh latch when the setup scope rotates', async () => {
        const staleRead = createDeferred<void>();
        const hook = await configureSeededComposer();
        harness.answer(serverId, endpointReadPath, { body: endpointReadResult(), respondAfter: staleRead.promise });

        await refresh(hook);
        expect(hook.getCurrent().webhookEndpointRefreshing).toBe(true);

        await hook.rerender('composer-machine-b');

        expect(hook.getCurrent().webhookEndpointRefreshing).toBe(false);
        staleRead.resolve();
    });

    it('refreshes shared watcher selection when its current observer binding first becomes available', async () => {
        harness.answer(serverId, endpointReadPath, { body: endpointReadResult() });
        const original = eligibleEvent();
        const seed = editSeed(original);
        const replacement = { ...original, observationBinding: {
            executionOrigin: { serverIdentityId: SERVER_IDENTITY_ID, materializationRef: {
                machineId: WATCHER_MACHINE_ID, pluginId: PLUGIN_ID, materializationId: MATERIALIZATION_ID } },
            materializationRef: { machineId: WATCHER_MACHINE_ID, pluginId: PLUGIN_ID, materializationId: MATERIALIZATION_ID },
        } };
        const hook = await renderHook((event: DaemonContributionRegistryProjectionAutomationEligibleEventV1) => usePluginEventAutomationComposer({
            machineId: WATCHER_MACHINE_ID, serverId, projectionPhase: 'ready', projectionInputs: projectionInputs(event), initialEditSeed: seed,
        }), { initialProps: original });
        await waitForHomeGovernance(() => expect(hook.getCurrent().sourceStatus).toBe('configured'));
        await hook.rerender(replacement);
        await flushHookEffects();
        expect(hook.getCurrent().selectedEvent?.observationBinding).toEqual(replacement.observationBinding);
    });

    it('retires and replaces a selected custom setup presentation when only its renderer projection changes', async () => {
        harness.answer(serverId, endpointReadPath, { body: endpointReadResult() });
        const original = eligibleEventWithSetupSurface(17, 'repository-picker-native');
        const replacement = eligibleEventWithSetupSurface(18, 'repository-picker-hosted');
        const seed = editSeed(original);
        const hook = await renderHook(
            (event: DaemonContributionRegistryProjectionAutomationEligibleEventV1) => (
                usePluginEventAutomationComposer({
                    machineId: 'composer-machine-a',
                    serverId,
                    projectionPhase: 'ready',
                    projectionInputs: projectionInputs(event),
                    initialEditSeed: seed,
                })
            ),
            { initialProps: original },
        );
        await waitForHomeGovernance(() => expect(hook.getCurrent().selectedEvent?.setupSurface?.selectedRenderer.identity.localId)
            .toBe('repository-picker-native'));

        await hook.rerender(replacement);
        await flushHookEffects({ cycles: 4, turns: 3 });

        expect(hook.getCurrent().selectedEvent?.setupSurface).toMatchObject({
            projectionGeneration: 18,
            selectedRenderer: {
                identity: { pluginId: PLUGIN_ID, localId: 'repository-picker-hosted' },
            },
        });
    });

    it('discloses and rechecks an endpoint read after restoring its saved filter', async () => {
        const read = createDeferred<void>();
        harness.answer(serverId, endpointReadPath, { body: endpointReadResult(), respondAfter: read.promise });
        const event = eligibleEvent();
        const inputs = projectionInputs(event);
        const seed: PluginEventAutomationEditSeed = {
            ...editSeed(event),
            observation: { ...editSeed(event).observation,
                endpointMaterializationRef: endpointReadResult().targetMaterialization } as PluginEventAutomationEditSeed['observation'],
            filter: { v: 1, all: [{ op: 'eq', field: '/eventId', value: 'original' }] },
        };
        const hook = await renderHook(() => usePluginEventAutomationComposer({
            machineId: WATCHER_MACHINE_ID, serverId, projectionPhase: 'ready', projectionInputs: inputs, initialEditSeed: seed,
        }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().createDraft).not.toBeNull());
        expect(hook.getCurrent().webhookEndpoint).toBeNull();
        await act(async () => hook.getCurrent().setFilterClauseValueText('persisted-0', 'edited'));
        expect(hook.getCurrent().createDraft?.draft.filter?.all[0]).toMatchObject({ value: 'edited' });

        await act(async () => read.resolve());
        await waitForHomeGovernance(() => expect(hook.getCurrent().webhookEndpoint?.publicUrl).toBe(endpointReadResult().publicUrl));
        harness.answer(serverId, endpointReadPath, { body: endpointReadResult('ready') });
        await act(async () => hook.getCurrent().refreshWebhookEndpoint?.());
        await waitForHomeGovernance(() => expect(hook.getCurrent().webhookEndpoint?.readiness).toBe('ready'));
        expect(hook.getCurrent().createDraft?.draft.filter?.all[0]).toMatchObject({ value: 'edited' });
    });

    it('does not let stale A clear B or admit a duplicate current reread', async () => {
        const staleRead = createDeferred<void>();
        const currentRead = createDeferred<void>();
        const hook = await configureSeededComposer();
        harness.answer(serverId, endpointReadPath, { body: endpointReadResult(), respondAfter: staleRead.promise });

        await refresh(hook);
        await waitForHomeGovernance(() => expect(endpointReads()).toHaveLength(2));
        await hook.rerender('composer-machine-b');
        harness.answer(serverId, endpointReadPath, { body: endpointReadResult('ready'), respondAfter: currentRead.promise });
        await refresh(hook);
        await waitForHomeGovernance(() => expect(endpointReads()).toHaveLength(3));
        expect(hook.getCurrent().webhookEndpointRefreshing).toBe(true);

        staleRead.resolve();
        await flushHookEffects({ cycles: 4, turns: 3 });

        expect(hook.getCurrent().webhookEndpointRefreshing).toBe(true);
        await refresh(hook);
        await flushHookEffects({ cycles: 4, turns: 3 });
        expect(endpointReads()).toHaveLength(3);

        currentRead.resolve();
        await waitForHomeGovernance(() => expect(hook.getCurrent().webhookEndpoint?.readiness).toBe('ready'));
        expect(hook.getCurrent().webhookEndpointRefreshing).toBe(false);
        expect(hook.getCurrent().webhookEndpoint?.readiness).toBe('ready');
    });

    it('resolves the monitoring Machine synchronously on open without bouncing from authoringMachineId', async () => {
        const { PluginEventAutomationEditor } = await import('./PluginEventAutomationEditor');
        const event = eligibleEvent();
        editorProjectionReads.length = 0;
        const screen = await renderScreen(
            <PluginEventAutomationEditor
                automationId="new"
                clientId="event-row"
                value={null}
                seed={null}
                initialEventRef={event.event.identity}
                initialSetupSeed={{
                    eventRef: event.event.identity,
                    monitoringMachineId: WATCHER_MACHINE_ID,
                    setupInput: { repository: 'acme/widgets' },
                }}
                authoringMachineId="authoring-fallback-machine"
                serverId={serverId}
                onComplete={() => {}}
                onCancel={() => {}}
            />,
        );
        try {
            await waitForHomeGovernance(() => expect(editorProjectionReads).toContain(WATCHER_MACHINE_ID));
            expect(editorProjectionReads).toEqual([WATCHER_MACHINE_ID]);
        } finally {
            await screen.unmount();
        }
    });
});
