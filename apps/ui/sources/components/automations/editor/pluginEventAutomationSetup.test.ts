import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { MachineResourcesPolicyGetResultV1Schema } from '@happier-dev/protocol';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';
import { normalizePluginActionInputHintsV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { GITHUB_EVENT_SETUP_ACTIONS_V1, GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1 } from '@happier-dev/protocol/automations/event-setup-result';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugins-scm-github/connected-account-service';
import {
    DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema,
    type DaemonContributionRegistryProjectionAutomationEligibleEventV1,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import {
    PluginMachineMaterializationV1Schema} from '@happier-dev/protocol/plugins/availability/v1';
import { projectInputOptionsDependencies } from '@happier-dev/protocol/inputs';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest/ingest';
import { PluginUiJsonValueV1Schema } from '@happier-dev/protocol/plugins/ui';
import { buildSep3415EventSourceInstanceIdV1, SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';

import type {
    PluginProjectionAction,
    PluginProjectionEntry,
} from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import { publishDaemonMergedProjectionInputs } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import type { DaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import type { PluginContributedActionDispatch } from '@/components/plugins/actions/pluginContributedActionController';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPluginDeclarativeModelFixture } from '@/dev/testkit/fixtures/pluginDeclarativeModelFixture';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/projection';
import { storage } from '@/sync/domains/state/storageStore';
import type { FreshPluginMachineExecutionOriginV1 } from '@/sync/domains/machines/administration/usePluginExecutionOriginSelection';
import { buildDeploymentPushEventSeed } from '@/components/workflows/triggers/deploymentPushSetup';

import {
    buildConfiguredPluginEventAutomationTriggerInput,
    buildPluginEventAutomationTriggerInput,
} from './pluginEventAutomationDraft';
import {
    arePluginEventAutomationEligibleSetupPresentationsEqual,
    configurePluginEventAutomationSetup,
    getPluginEventAutomationEligibleSetupPresentationKey,
} from './pluginEventAutomationSetup';
import { ensurePluginEventAutomationWebhookEndpoint } from './pluginEventAutomationWebhookEndpoint';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { readPluginEventAutomationWatcherFailure } from './pluginEventAutomationObservationBinding';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';

const PLUGIN_ID = 'acme.github';
const EVENT_LOCAL_ID = 'events/repository';
const SETUP_ACTION_LOCAL_ID = 'setup/choose-a-repository';
const MACHINE_ID = 'watcher-machine';
const SERVER_ID = 'server-a';
const SERVER_IDENTITY_ID = 'srv_account_a';
const MATERIALIZATION_ID = 'github-materialization-a';
const GENERATION = 17;
const setupSchemas = new Map<string, unknown>();

beforeEach(() => setupSchemas.clear());

// The daemon owns Action schemas; exercise the real schema reader below its RPC transport.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
    return {
        machineRpcWithServerScope: async (request: Readonly<{
            method: string;
            payload: Readonly<{ qualifiedActionId: string }>;
        }>) => {
            const action = eligibleEvent().setupAction;
            const id = request.payload.qualifiedActionId;
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_FORM_CONNECTED_ACCOUNT_OPTIONS_RESOLVE
                && id === `${GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId}/${GITHUB_EVENT_SETUP_ACTIONS_V1.repository}`) {
                return { ok: true, options: [{ value: { service: GITHUB_CONNECTED_ACCOUNT_SERVICE,
                    accountId: 'machine-owner-github' }, label: 'Machine owner' }] };
            }
            return request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ
                && (id === action.id || setupSchemas.has(id))
                ? { ok: true, inputSchema: setupSchemas.get(id) ?? action.inputSchema }
                : { ok: false, code: 'plugin_action_schemas_unavailable' };
        },
    };
});

const ACCOUNT = {
    service: { pluginId: 'com.acme.accounts', localId: 'github' },
    accountId: 'account-a',
} as const;

const ACCOUNT_LIFETIME = Object.freeze({
    scope: Object.freeze({ serverId: SERVER_ID, accountId: 'account-a' }),
    isCurrent: () => true,
    onRetire: () => Object.freeze({ dispose() {} }),
});

function eligibleEvent(occurrenceId = 'github-occurrence-a'):
DaemonContributionRegistryProjectionAutomationEligibleEventV1 {
    return DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
        event: {
            id: `${PLUGIN_ID}/${EVENT_LOCAL_ID}`,
            identity: { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID },
            occurrenceId,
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
                    supportedObservationTransports: ['checkpointedPull'],
                    sourceConfigSchema: {
                        type: 'object',
                        properties: { repositoryId: { type: 'string', minLength: 1 } },
                        required: ['repositoryId'],
                        additionalProperties: false,
                    },
                    setupActionRef: { pluginId: PLUGIN_ID, localId: SETUP_ACTION_LOCAL_ID },
                },
            },
        },
        setupAction: {
            id: `${PLUGIN_ID}/${SETUP_ACTION_LOCAL_ID}`,
            identity: { pluginId: PLUGIN_ID, localId: SETUP_ACTION_LOCAL_ID },
            occurrenceId,
            title: 'Choose a repository',
            description: null,
            inputSchema: {
                type: 'object',
                properties: {
                    repository: { type: 'string', minLength: 1 },
                    deploymentReview: { type: 'object', properties: { monitoringMachineId: { type: 'string' } },
                        required: ['monitoringMachineId'], additionalProperties: false },
                    credentialRef: {
                        type: 'object',
                        properties: {
                            service: {
                                type: 'object',
                                properties: {
                                    pluginId: { type: 'string' },
                                    localId: { type: 'string' },
                                },
                                required: ['pluginId', 'localId'],
                                additionalProperties: false,
                            },
                            accountId: { type: 'string' },
                        },
                        required: ['service', 'accountId'],
                        additionalProperties: false,
                    },
                },
                required: ['repository', 'credentialRef'],
                additionalProperties: false,
            },
            inputHints: {
                fields: [
                    { path: 'repository', title: 'Repository', widget: 'text', required: true },
                    {
                        path: 'credentialRef',
                        title: 'Account',
                        widget: 'select',
                        connectedAccountOptions: true,
                        required: true,
                    },
                ],
            },
        },
    });
}

function eligibleEventWithSetupSurface(
    occurrenceId = 'github-occurrence-a',
): DaemonContributionRegistryProjectionAutomationEligibleEventV1 {
    const event = eligibleEvent(occurrenceId);
    return Object.freeze({
        ...event,
        event: Object.freeze({
            ...event.event,
            automation: Object.freeze({
                ...event.event.automation,
                source: Object.freeze({
                    ...event.event.automation.source,
                    setupSurface: Object.freeze({ renderer: 'setup/repository-picker' }),
                }),
            }),
        }),
        setupSurface: Object.freeze({
            contribution: event.event.identity,
            occurrenceId,
            projectionGeneration: GENERATION,
            rendererChain: [
                Object.freeze({ pluginId: PLUGIN_ID, localId: 'setup/repository-picker' }),
            ],
            selectedRenderer: Object.freeze({
                identity: Object.freeze({ pluginId: PLUGIN_ID, localId: 'setup/repository-picker' }),
                renderer: Object.freeze({
                    kind: 'declarative',
                    contributionId: 'setup/repository-picker',
                    model: createPluginDeclarativeModelFixture({
                        pluginId: PLUGIN_ID,
                        localId: 'setup/repository-picker',
                        occurrenceId,
                        document: {
                            version: 1,
                            root: { kind: 'state', state: 'empty', title: 'Choose a repository' },
                        },
                    }),
                }),
                availability: Object.freeze({
                    state: 'available',
                    reason: 'available',
                    diagnostics: [],
                }),
            }),
            executionOrigin: Object.freeze({
                serverIdentityId: SERVER_IDENTITY_ID,
                materializationRef: Object.freeze({
                    pluginId: PLUGIN_ID,
                    machineId: MACHINE_ID,
                    materializationId: MATERIALIZATION_ID,
                }),
            }),
            resourceCapability: Object.freeze({ readable: false, dynamic: false }),
            contributorTargetedContributions: Object.freeze({
                target: Object.freeze({
                    pluginId: PLUGIN_ID,
                    occurrenceId,
                    sourceCustody: event.event.sourceCustody,
                }),
                points: [],
            }),
        }),
    });
}

function projectionAction(
    event: DaemonContributionRegistryProjectionAutomationEligibleEventV1,
): PluginProjectionAction {
    return {
        id: event.setupAction.identity.localId,
        occurrenceId: event.setupAction.occurrenceId,
        title: event.setupAction.title,
        description: event.setupAction.description,
        icon: null,
        scopes: ['settings'],
        surfaces: ['plugin'],
        placementBindings: [],
        inputHints: event.setupAction.inputHints,
        slash: null,
        priority: null,
        dangerLevel: 'safe',
        confirmation: null,
        available: true,
    };
}

function projectionInputs(
    event: DaemonContributionRegistryProjectionAutomationEligibleEventV1,
): DaemonMergedProjectionInputs {
    const pluginId = event.event.identity.pluginId;
    const plugin: PluginProjectionEntry = {
        pluginId,
        title: 'Acme GitHub',
        description: null,
        version: '1.0.0',
        enabled: true,
        generation: GENERATION,
        generationLabel: String(GENERATION),
        status: null,
        provenance: null,
        diagnostics: [],
        actions: [projectionAction(event)],
        resources: [],
        editableSettingsGroups: [],
    };
    const inputs = {
        mergedProviderProjectionById: {},
        mergedBackendProjectionById: {},
        discoveredBackendIds: [],
        pluginProjectionById: { [pluginId]: plugin },
        pluginProjectionV2: {
            v: 2,
            generation: GENERATION,
            installedPackagesById: {},
            agentsById: {},
            actionsById: {
                [`${pluginId}/${event.setupAction.identity.localId}`]: {
                    id: event.setupAction.identity.localId,
                    pluginId,
                    occurrenceId: event.setupAction.occurrenceId,
                    title: event.setupAction.title,
                    scopes: ['settings'],
                    surfaces: ['plugin'],
                    execution: { target: 'daemon' },
                    placementBindings: [],
                    priority: 0,
                    dangerLevel: 'safe',
                    available: true,
                },
            },
            resourcesById: {},
            settingsById: {},
            familiesById: {},
            diagnostics: [],
        },
        automationEligibleEvents: [event],
        registryDiagnostics: [],
    } satisfies Omit<DaemonMergedProjectionInputs, 'pluginUiProjection' | 'pluginUiProjectionPlatform' | 'connectedAccountProjection'
        | 'composerSurfaceActionInputSelectionFacts' | 'ephemeralInputSurfaceActionInputSelectionFacts'>;
    const published = publishDaemonMergedProjectionInputs({ projection: inputs.pluginProjectionV2,
        automationEligibleEvents: inputs.automationEligibleEvents });
    return { ...published, ...inputs, automationEligibleEvents: published.automationEligibleEvents };
}

function executionOrigin(
    materializationId = MATERIALIZATION_ID,
    pluginId = PLUGIN_ID,
): FreshPluginMachineExecutionOriginV1 {
    const materialization = PluginMachineMaterializationV1Schema.parse({
        serverIdentityId: SERVER_IDENTITY_ID,
        machineId: MACHINE_ID,
        materializationId,
        pluginId,
        version: '1.0.0',
        sourceClass: 'registryPackage',
        portableRelease: true,
        uiArtifacts: [],
        enabled: true,
        trustState: 'trusted',
        observedAt: 1_700_000_000_000,
    });
    return {
        origin: {
            serverIdentityId: SERVER_IDENTITY_ID,
            materializationRef: {
                machineId: MACHINE_ID,
                materializationId,
                pluginId,
            },
        },
        materialization,
        machineTarget: {
            kind: 'resolved',
            target: { serverIdentityId: SERVER_IDENTITY_ID, machineId: MACHINE_ID },
            serverId: SERVER_ID,
            profile: {
                id: SERVER_ID,
                name: 'Server A',
                serverUrl: 'https://server-a.invalid',
                serverIdentityId: SERVER_IDENTITY_ID,
                createdAt: 1,
                updatedAt: 1,
                lastUsedAt: 1,
            },
            machine: {
                id: MACHINE_ID,
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: true,
                activeAt: 1,
                metadata: null,
                metadataVersion: 1,
                daemonState: null,
                daemonStateVersion: 1,
            },
        },
    };
}

const WEBHOOK_LOCAL_ID = 'github-events';
const WEBHOOK_ENDPOINT_ID = 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA';

/** The same Event, declaring the push arm its webhook contribution serves. */
function durablePushEligibleEvent(): DaemonContributionRegistryProjectionAutomationEligibleEventV1 {
    const base = eligibleEvent();
    return DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
        ...base,
        webhookEndpointSetup: { kind: 'accountEndpointV1', credential: 'serverGenerated' },
        event: {
            ...base.event,
            automation: {
                ...base.event.automation,
                source: {
                    ...base.event.automation.source,
                    supportedObservationTransports: ['checkpointedPull', 'durablePush'],
                    webhookContributionRef: { pluginId: PLUGIN_ID, localId: WEBHOOK_LOCAL_ID },
                },
            },
        },
    });
}

/** A Gateway-backed source can only be authored through the socket arm. */
function socketEligibleEvent(): DaemonContributionRegistryProjectionAutomationEligibleEventV1 {
    const base = eligibleEvent();
    return DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
        ...base,
        event: {
            ...base.event,
            automation: {
                ...base.event.automation,
                source: {
                    ...base.event.automation.source,
                    supportedObservationTransports: ['socket'],
                },
            },
        },
    });
}

function durablePushSetupParams(
    event: DaemonContributionRegistryProjectionAutomationEligibleEventV1,
): Omit<Parameters<typeof configurePluginEventAutomationSetup>[0], 'observationTransport'> {
    return {
        eligibleEvent: event,
        filter: null,
        maximumObservationAgeMs: null,
        accountLifetime: ACCOUNT_LIFETIME,
        resolveExecutionOrigin: () => executionOrigin(),
        loadCurrentProjection: async () => projectionInputs(event),
        resolveConnectedAccountOptions: vi.fn(async () => ({
            supported: true as const,
            result: { ok: true as const, options: [{ value: ACCOUNT, label: 'Work GitHub' }] },
        })),
        present: ({ form }) => {
            form.replaceInput({ repository: 'happier-dev/happier', credentialRef: ACCOUNT });
            void form.submit();
        },
        dispatch: vi.fn<PluginContributedActionDispatch>(async () => ({
            ok: true as const,
            result: {
                v: 1,
                sourceInstanceId: 'repository:42',
                sourceContractVersion: 3,
                sourceConfig: { repositoryId: '42' },
                displayLabel: 'acme/widgets',
            },
        })),
    };
}

describe('Plugin Event Automation setup orchestration', () => {
    it('uses a sole linked account for the native connection and asks for a choice otherwise', async () => {
        const { TriageConfiguredSourceInstanceV1Schema } = await import('@happier-dev/triage-protocol/v1');
        const { buildAssignmentStartSource, readAssignmentSourcePresentation, resolveAssignmentSourceAccount } = await import('../assignment/assignmentStartSource');
        const base = eligibleEvent();
        const nativeService = GITHUB_CONNECTED_ACCOUNT_SERVICE;
        const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
            ...base,
            event: { ...base.event, automation: { ...base.event.automation, source: {
                ...base.event.automation.source, assignment: { connectedAccountInputPath: 'credentialRef',
                    assignee: { kind: 'filter', field: '/eventId', viewer: 'providerAccountId' } },
            } } },
            setupAction: { ...base.setupAction, inputHints: { fields: [{
                path: 'credentialRef', title: 'GitHub account', widget: 'select', required: true, connectedAccountOptions: true,
            }] } },
        });
        const instance = TriageConfiguredSourceInstanceV1Schema.parse({
            v: 1, instance: { source: { pluginId: PLUGIN_ID, localId: 'triage' }, sourceInstanceId: '00000000-0000-4000-8000-000000000428' },
            localInstanceKey: 'repository:42', configuration: { v: 1, token: 'provider-owned' },
            binding: { source: 'native', purpose: 'github-use', service: nativeService },
        });
        const viewer = { ref: { service: nativeService, accountId: 'viewer' }, displayName: 'Octavia',
            providerIdentity: { accountId: 'github-viewer' } };
        const other = { ...viewer, ref: { ...viewer.ref, accountId: 'other' } };
        const differentService = { ...other, ref: { ...other.ref, service: { ...nativeService, localId: 'different' } } };
        const read = (profiles: Parameters<typeof resolveAssignmentSourceAccount>[1]) => buildAssignmentStartSource({
            instance, sourceName: 'GitHub', selectedScope: { kind: 'repository', repository: 'acme/widgets', label: 'acme/widgets' },
            account: resolveAssignmentSourceAccount(instance, profiles), editor: durablePushSetupParams(event),
        });
        expect(readAssignmentSourcePresentation(read([differentService]))).toMatchObject({
            you: null, unavailable: { failure: { kind: 'connectedAccountRequired' },
                remediation: { kind: 'selectAccount', service: nativeService }, remediationLabel: expect.any(String) },
        });
        const linked = read([viewer, differentService]);
        expect(linked).toMatchObject({ kind: 'eligible', setup: {
            profile: viewer,
            initialSetupSeed: { connectedAccount: viewer.ref, setupInput: { repository: 'acme/widgets' } },
        } });
        expect(readAssignmentSourcePresentation(linked)).toMatchObject({ you: 'Octavia', computerLogin: true, unavailable: null });
        expect(readAssignmentSourcePresentation(read([viewer, other]))).toMatchObject({
            you: null, unavailable: { failure: { kind: 'connectedAccountRequired' } },
        });
    });

    it('collects source details without offering a field from an unavailable setup context', async () => {
        const base = durablePushEligibleEvent();
        const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
            ...base,
            setupAction: {
                ...base.setupAction,
                inputSchema: { ...base.setupAction.inputSchema, properties: {
                    ...base.setupAction.inputSchema?.properties,
                    delivery: { type: 'string', enum: ['poll', 'webhook'] },
                } },
                inputHints: { ...base.setupAction.inputHints, fields: [
                    ...base.setupAction.inputHints!.fields,
                    { path: 'delivery', title: 'Delivery', widget: 'select',
                            options: [{ value: 'poll', label: 'poll' }, { value: 'webhook', label: 'webhook' }], visibleWhenContextSlot: 'standalone' },
                ] },
            },
        });
        setupSchemas.set(event.setupAction.id, event.setupAction.inputSchema);
        const params = durablePushSetupParams(event);
        let visibleFields: readonly string[] = [];
        const result = await configurePluginEventAutomationSetup({
            ...params,
            observationTransport: 'checkpointedPull',
            present: (input) => {
                visibleFields = input.form.getFields().map(field => field.path);
                return params.present!(input);
            },
        });

        expect(result).toMatchObject({ kind: 'configured', trigger: { observationTransport: { kind: 'checkpointedPull' } } });
        expect(visibleFields).toEqual(['repository', 'credentialRef']);
    });

    it.each([
        ['checkpointedPull', 'webhook'],
        ['durablePush', 'poll'],
    ] as const)('saves MCP %s with the editor transport when the setup Action returned %s', (kind, delivery) => {
        const pluginId = SEP3415_MCP_EVENTS_PLUGIN_ID_V1;
        const sourceConfig = { serverId: 'review', eventName: 'review.completed', input: { team: 'core' } };
        const sourceInstanceId = buildSep3415EventSourceInstanceIdV1(sourceConfig);
        const materialization = { pluginId, machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID };
        const observationTransport = kind === 'durablePush'
            ? {
                kind,
                webhookEndpointId: WEBHOOK_ENDPOINT_ID,
                endpointMaterializationRef: materialization,
                webhookRoutingSourceInstanceId: sourceInstanceId,
                setup: { kind: 'accountEndpointV1', credential: 'serverGenerated' },
            } as const
            : { kind, watcherMaterializationRef: materialization } as const;
        const trigger = buildConfiguredPluginEventAutomationTriggerInput({
            eventRef: { pluginId, localId: 'mcp/review/completed' },
            enabled: true,
            source: {
                v: 1,
                sourceInstanceId,
                sourceContractVersion: 1,
                sourceConfig: { ...sourceConfig, delivery },
                displayLabel: 'Review completed',
            },
            observationTransport,
            filter: null,
            maximumObservationAgeMs: null,
        });

        expect(trigger?.observationTransport).toEqual(observationTransport);
        expect(trigger?.sourceConfig).toEqual(sourceConfig);
    });

    it.each([false, true])('opens repository-backed Deploy on push with the Manager’s GitHub choices (connected: %s)', async (connected) => {
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/scm-github/src/manifest');
        const { pluginId, repository: localId } = GITHUB_EVENT_SETUP_ACTIONS_V1;
        const eventRef = { pluginId, localId: GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1 };
        const actionId = `${pluginId}/${localId}`;
        const admitted = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!admitted.ok) throw new Error('Invalid GitHub plugin manifest');
        const manifest = admitted.manifest;
        const declaration = manifest.contributes.actions.find(action => action.id === localId);
        if (!declaration) throw new Error('Missing canonical GitHub repository setup Action');
        onTestFinished(installBundledPluginUiDeclarationsForTests([{
            pluginId, pluginVersion: manifest.version, packageName: '@happier-dev/plugins-scm-github',
            displayName: 'GitHub', normalizedManifest: manifest, artifactGraphs: [], entriesById: {},
        }]));
        const fixture = eligibleEvent();
        const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
            ...fixture,
            event: { ...fixture.event, id: `${pluginId}/${eventRef.localId}`, identity: eventRef,
                automation: { ...fixture.event.automation, source: { ...fixture.event.automation.source,
                    setupActionRef: { pluginId, localId } } } },
            setupAction: { ...fixture.setupAction, id: actionId, identity: { pluginId, localId },
                inputSchema: declaration.inputSchema,
                    inputHints: normalizePluginActionInputHintsV2(declaration.inputHints, declaration.inputSchema) ?? null },
        });
        setupSchemas.set(actionId, event.setupAction.inputSchema);
        const accountId = 'team-environment-manager';
        // The scoped Account read runs through the real Account context over the Home's own HTTP boundary.
        const HOME_URL = 'https://deploy-push-manager.test';
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({ name: 'Deploy push manager', serverUrl: HOME_URL, accountId, currentAccount: true });
        const lifetime = { ...ACCOUNT_LIFETIME, scope: { serverId, accountId } };
        const token = homes.findByServerUrl(HOME_URL)?.token;
        replacePluginAccountAvailabilityProjection({ scope: lifetime.scope,
            snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
        const requesterRef = { service: GITHUB_CONNECTED_ACCOUNT_SERVICE, accountId: 'manager-github' };
        const requesterProfile = { ref: requesterRef, displayName: 'Manager GitHub', status: 'connected',
            authenticationModeId: 'fine-grained-pat', revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
            configurationReady: true, configurationRevision: null, scopes: [] };
        const inventoryRequests: (string | null)[] = [];
        homes.answer(serverId, 'GET /v4/connect/qualified/accounts', { select: (_input, request) => {
            inventoryRequests.push(new Headers(request.init?.headers).get('Authorization'));
            return { body: { service: GITHUB_CONNECTED_ACCOUNT_SERVICE, accounts: connected ? [requesterProfile] : [] } };
        } });
        try {
            const origin = executionOrigin(MATERIALIZATION_ID, pluginId);
            let presented: Readonly<{ input: unknown; accountField: unknown }> | undefined;
            const present = vi.fn<NonNullable<Parameters<typeof configurePluginEventAutomationSetup>[0]['present']>>(({ form }) => {
                presented = { input: form.getInput(), accountField: form.getFields().find(candidate => candidate.title === 'GitHub account') };
                form.cancel();
            });
            const result = await configurePluginEventAutomationSetup({
                ...durablePushSetupParams(event),
                accountLifetime: lifetime,
                observationTransport: 'checkpointedPull',
                resolveExecutionOrigin: () => ({ ...origin, machineTarget: { ...origin.machineTarget, serverId,
                    profile: { ...origin.machineTarget.profile, id: serverId, serverUrl: HOME_URL } } }),
                resolveConnectedAccountOptions: undefined,
                initialSetupSeed: buildDeploymentPushEventSeed({ environment: { serverId, projectSourceId: 'team-source', environmentId: 'team-env' },
                    targetLinkId: 'runtime-target', project: { machineId: MACHINE_ID, directory: '~' },
                    repository: 'acme/other-members-repo' }),
                present,
            });
            expect(result.kind).toBe('cancelled');
            expect(presented).toMatchObject({ input: { repository: 'acme/other-members-repo' },
                accountField: connected ? { options: [{ value: requesterRef, label: 'Manager GitHub' }] }
                    : { options: [], resolvedEmptyConnectedAccountOptions: true } });
            if (connected) expect(presented?.accountField).not.toHaveProperty('resolvedEmptyConnectedAccountOptions');
            expect(inventoryRequests).toEqual([`Bearer ${token}`]);
        } finally {
            clearPluginAccountAvailabilityProjection();
            await homes.reset();
        }
    });
    it('configures a complete prebound source through the Action form validator without asking for operands', async () => {
        const base = eligibleEvent();
        const inputSchema = { type: 'object', properties: { v: { const: 1 }, serverId: { type: 'string' } },
            required: ['v', 'serverId'], additionalProperties: false };
        const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
            ...base, setupAction: { ...base.setupAction, inputSchema,
                inputHints: { fields: [{ path: 'serverId', title: 'Server id', widget: 'text', required: true }] } },
        });
        setupSchemas.set(event.setupAction.id, inputSchema);
        const setupInput = { v: 1, serverId: SERVER_ID };
        const params = durablePushSetupParams(event);
        await expect(configurePluginEventAutomationSetup({ ...params, observationTransport: 'checkpointedPull',
            initialSetupSeed: { eventRef: event.event.identity, setupInput, sourceLabel: 'Production' },
            present: ({ form }) => form.cancel(),
        })).resolves.toMatchObject({ kind: 'configured', draft: { draft: { source: { displayLabel: 'Production' } } } });
        expect(params.dispatch).toHaveBeenCalledWith(expect.objectContaining({ input: setupInput }));
    });
    it('prefills an opted-in Home from the selected watcher and still asks for source selection', async () => {
        const base = eligibleEvent();
        const inputSchema = { type: 'object', properties: {
            v: { const: 1 }, serverId: { type: 'string' }, nativeSourceInstanceId: { type: 'string' },
        }, required: ['v', 'serverId'], additionalProperties: false };
        const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
            ...base, setupAction: { ...base.setupAction, inputSchema, inputHints: { fields: [
                { path: 'serverId', title: 'Home', widget: 'select', inputType: { hostType: 'homeId' }, required: true },
                { path: 'nativeSourceInstanceId', title: 'Saved check', widget: 'text' },
            ] } },
        });
        setupSchemas.set(event.setupAction.id, inputSchema);
        const params = durablePushSetupParams(event);
        const presented = vi.fn();
        await expect(configurePluginEventAutomationSetup({ ...params, observationTransport: 'checkpointedPull',
            present: ({ form }) => { presented(form.getInput()); form.cancel(); },
        })).resolves.toMatchObject({ kind: 'cancelled' });
        expect(presented).toHaveBeenCalledWith({ serverId: SERVER_ID });
        expect(params.dispatch).not.toHaveBeenCalled();
    });

    it('opens the Action form with the host seed filled in and named by the host heading', async () => {
        const event = eligibleEvent();
        const params = durablePushSetupParams(event);
        const presented = vi.fn();
        const heading = { title: 'Deploy on push or merge', description: 'Deploys Staging.' };
        await expect(configurePluginEventAutomationSetup({ ...params, observationTransport: 'checkpointedPull',
            initialSetupSeed: { eventRef: event.event.identity, setupInput: { repository: 'acme/widgets' }, heading },
            present: ({ form, heading: shown }) => { presented(form.getInput(), shown); form.cancel(); },
        })).resolves.toMatchObject({ kind: 'cancelled' });
        expect(presented).toHaveBeenCalledWith(expect.objectContaining({ repository: 'acme/widgets' }), heading);
        expect(params.dispatch).not.toHaveBeenCalled();
    });

    it('marks the assignee required in the Linear assignment setup form', async () => {
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/linear/src/manifest');
        const { LINEAR_AUTOMATION_EVENT_REF } = await import('../../../../../../packages/plugins/linear/src/automationEvents');
        const eventRef = LINEAR_AUTOMATION_EVENT_REF('issueAssigned');
        const admitted = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!admitted.ok) throw new Error('Invalid Linear plugin manifest');
        const declared = admitted.manifest.contributes.events.find(candidate => candidate.id === eventRef.localId);
        if (declared?.kind !== 'event' || !declared.automation) throw new Error('Expected the Linear assignment source');
        const setupRef = declared.automation.source.setupActionRef;
        const declaration = admitted.manifest.contributes.actions.find(action => action.id === setupRef.localId);
        if (!declaration) throw new Error('Expected the Linear assignment setup Action');
        const base = durablePushEligibleEvent();
        const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
            ...base,
            event: { ...base.event, id: `${eventRef.pluginId}/${eventRef.localId}`, identity: eventRef, automation: declared.automation },
            setupAction: { ...base.setupAction, id: `${setupRef.pluginId}/${setupRef.localId}`, identity: setupRef,
                inputSchema: declaration.inputSchema,
                inputHints: normalizePluginActionInputHintsV2(declaration.inputHints, declaration.inputSchema) ?? null },
        });
        setupSchemas.set(event.setupAction.id, declaration.inputSchema);
        const params = durablePushSetupParams(event);
        let assigneeField: { required: boolean; visible: boolean } | undefined;
        await expect(configurePluginEventAutomationSetup({
            ...params,
            observationTransport: 'durablePush',
            resolveExecutionOrigin: () => executionOrigin(MATERIALIZATION_ID, eventRef.pluginId),
            present: ({ form }) => {
                assigneeField = form.getFields().find(field => field.path === 'assigneeId');
                form.cancel();
            },
        })).resolves.toMatchObject({ kind: 'cancelled' });
        expect(assigneeField).toMatchObject({ required: true, visible: true });
    });

    it.each([
        { chosen: '/srv/inbox', republished: false },
        { chosen: null, republished: false },
        { chosen: '/srv/inbox', republished: true },
    ])('chooses a watched folder in the Machine browser ($chosen, republished: $republished)', async ({ chosen, republished }) => {
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/machine-services/src/manifest');
        const { FOLDER_FILE_ARRIVED_EVENT_REF_V1: eventRef } = await import('@happier-dev/protocol/plugins/events/machineServiceObservationV1');
        const { Modal } = await import('@/modal');
        const admitted = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!admitted.ok) throw new Error('Invalid machine services plugin manifest');
        const declared = admitted.manifest.contributes.events.find(candidate => candidate.id === eventRef.localId);
        if (!declared || !('automation' in declared) || !declared.automation?.source) throw new Error('Expected the folder Event to declare its source');
        const setupRef = declared.automation.source.setupActionRef;
        const declaration = admitted.manifest.contributes.actions.find(action => action.id === setupRef.localId)!;
        const base = eligibleEvent();
        const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({ ...base,
            event: { ...base.event, id: `${eventRef.pluginId}/${eventRef.localId}`, identity: eventRef, automation: declared.automation },
            setupAction: { ...base.setupAction, id: `${setupRef.pluginId}/${setupRef.localId}`, identity: setupRef,
                inputSchema: declaration.inputSchema,
                inputHints: normalizePluginActionInputHintsV2(declaration.inputHints, declaration.inputSchema) ?? null } });
        setupSchemas.set(event.setupAction.id, declaration.inputSchema);
        // The modal host is the browser's screen boundary: answer as a person who picks a folder or closes it.
        const show = vi.spyOn(Modal, 'show').mockImplementation(((config: Readonly<{ props?: Readonly<{ onResolve?: (path: string | null) => void }> }>) => {
            queueMicrotask(() => config.props?.onResolve?.(chosen));
            return 'folder-browser';
        }) as typeof Modal.show);
        onTestFinished(() => show.mockRestore());
        const { machineListByServerId, machineListStatusByServerId } = storage.getState();
        storage.setState({ machineListStatusByServerId: { [SERVER_ID]: 'idle' }, machineListByServerId: { [SERVER_ID]: [createMachineFixture({
            id: MACHINE_ID, metadata: createMachineMetadataFixture({ homeDir: '/home/me' }) })] } });
        onTestFinished(() => storage.setState({ machineListByServerId, machineListStatusByServerId }));
        const dispatch = vi.fn<PluginContributedActionDispatch>(async () => ({ ok: true as const, result: {
            v: 1, sourceInstanceId: 'folder:inbox', sourceContractVersion: 1,
            sourceConfig: { v: 1, machineId: MACHINE_ID, directoryPath: chosen }, displayLabel: '/srv/inbox' } }));
        const params = durablePushSetupParams(event);
        const current = republished ? {
            ...event,
            event: { ...event.event, occurrenceId: 'republished' },
            setupAction: { ...event.setupAction, occurrenceId: 'republished' },
        } : event;
        const result = await configurePluginEventAutomationSetup({ ...params, present: undefined, dispatch, observationTransport: 'checkpointedPull',
            loadCurrentProjection: async () => projectionInputs(current),
            resolveExecutionOrigin: () => executionOrigin(MATERIALIZATION_ID, eventRef.pluginId) });
        expect(show).toHaveBeenCalledWith(expect.objectContaining({ props: expect.objectContaining({
            machineId: MACHINE_ID, selectionMode: 'directory', initialPath: '/home/me' }) }));
        if (chosen === null) {
            expect(result.kind).toBe('cancelled');
            expect(dispatch).not.toHaveBeenCalled();
            return;
        }
        expect(result).toMatchObject({ kind: 'configured' });
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ input: { v: 1, machineId: MACHINE_ID, directoryPath: chosen } }));
    });

    it.each(['guard-stopped', 'project-script-failed'])('configures %s using the chosen Machine and Home', async (eventId) => {
        const { manifest, plugin } = await import('../../../../../../packages/plugins/machine-services/src/manifest');
        const { createPluginTestkit } = await import('@happier-dev/plugin-sdk/testing');
        const admitted = ingestPluginManifestV2(manifest);
        if (!admitted.ok) throw new Error('Invalid machine services plugin manifest');
        const declared = admitted.manifest.contributes.events.find(candidate => candidate.id === eventId);
        if (declared?.kind !== 'event' || !declared.automation) throw new Error('Expected the Machine outcome Event source');
        const eventRef = { pluginId: manifest.id, localId: eventId };
        const setupRef = declared.automation.source.setupActionRef;
        const declaration = admitted.manifest.contributes.actions.find(action => action.id === setupRef.localId);
        if (!declaration) throw new Error('Expected the Machine outcome setup Action');
        const base = eligibleEvent();
        const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
            ...base,
            event: { ...base.event, id: `${eventRef.pluginId}/${eventRef.localId}`, identity: eventRef, automation: declared.automation },
            setupAction: { ...base.setupAction, id: `${setupRef.pluginId}/${setupRef.localId}`, identity: setupRef,
                inputSchema: declaration.inputSchema,
                inputHints: normalizePluginActionInputHintsV2(declaration.inputHints, declaration.inputSchema) ?? null },
        });
        setupSchemas.set(event.setupAction.id, declaration.inputSchema);
        const kit = await createPluginTestkit({ manifest, module: plugin });
        onTestFinished(() => kit.dispose());
        const origin = executionOrigin(MATERIALIZATION_ID, eventRef.pluginId);
        const present = vi.fn<NonNullable<Parameters<typeof configurePluginEventAutomationSetup>[0]['present']>>(({ form }) => form.cancel());
        const unexpectedActionCall = (): never => { throw new Error('Unexpected host Action call in Machine outcome setup'); };
        const readMachinePolicy = async () => MachineResourcesPolicyGetResultV1Schema.parse({
            status: 'ready', policy: { v: 1 }, revision: 0, source: 'default',
        });
        const dispatch: PluginContributedActionDispatch = async ({ input, contributedAction }) => {
            if (!contributedAction) throw new Error('Expected the setup Action to target the watcher');
            if (input === undefined) throw new Error('Expected input for the Machine outcome setup Action');
            const result = await kit.invokeAction(setupRef.localId, input, {
                surface: 'ui',
                chosenMachine: { machineId: contributedAction.machineId, installationId: 'watcher-installation',
                    serverIdentityId: origin.origin.serverIdentityId },
                services: { actions: {
                    // This testkit boundary supplies only the Machine policy read.
                    execute: readMachinePolicy as ActionsService['execute'],
                    observe: unexpectedActionCall,
                    executeAdmittedTargetedOperation: unexpectedActionCall,
                    observeAdmittedTargetedOperation: unexpectedActionCall,
                    executeWithExecutionOrigin: unexpectedActionCall,
                    executeAdmittedTargetedOperationWithExecutionOrigin: unexpectedActionCall,
                } },
            });
            return { ok: true, result: PluginUiJsonValueV1Schema.parse(result) };
        };
        const params = {
            ...durablePushSetupParams(event),
            observationTransport: 'checkpointedPull' as const,
            resolveExecutionOrigin: () => origin,
            present,
            dispatch,
        };

        const configured = await configurePluginEventAutomationSetup(params);
        expect(configured).toMatchObject({ kind: 'configured', draft: { draft: { source: {
            sourceConfig: { v: 1, serverId: SERVER_IDENTITY_ID, machineId: MACHINE_ID },
        } } } });
        if (configured.kind !== 'configured') throw new Error('Expected to configure the Event source');
        const source = configured.draft.draft.source;
        expect(await configurePluginEventAutomationSetup({ ...params, initialSource: source }))
            .toMatchObject({ kind: 'configured', draft: { draft: { source } } });
        expect(present).not.toHaveBeenCalled();
    });

    it('saves the Home by its own identity and names the source from the submitted option', async () => {
        const base = eligibleEvent();
        const inputSchema = { type: 'object', properties: { serverId: { type: 'string' } },
            required: ['serverId'], additionalProperties: false };
        const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
            ...base,
            event: { ...base.event, automation: { ...base.event.automation, source: {
                ...base.event.automation.source,
                sourceConfigSchema: { type: 'object', properties: { serverId: { type: 'string' } },
                    required: ['serverId'], additionalProperties: false },
            } } },
            setupAction: { ...base.setupAction, inputSchema, inputHints: { fields: [
                { path: 'serverId', title: 'Home', widget: 'select', required: true, inputType: { hostType: 'homeId' } },
            ] } },
        });
        setupSchemas.set(event.setupAction.id, inputSchema);
        const params = durablePushSetupParams(event);
        const result = await configurePluginEventAutomationSetup({ ...params, observationTransport: 'checkpointedPull',
            dispatch: async ({ input }) => ({ ok: true, result: { v: 1, sourceInstanceId: 'backup-source',
                sourceContractVersion: 3, sourceConfig: input ?? null, displayLabel: 'Machine resources' } }),
            present: ({ form, onSubmitOptions }) => {
                onSubmitOptions?.(path => path === 'serverId' ? { value: SERVER_ID, label: 'Dev Home' } : undefined);
                void form.submit();
            },
        });
        // The watching computer knows its Home only by this identity, never by this app's own address for it.
        expect(result).toMatchObject({ kind: 'configured', draft: { draft: { source: {
            displayLabel: 'Dev Home', sourceConfig: { serverId: SERVER_IDENTITY_ID } } } } });
    });

    it('reopens a saved source and gives the shared presenter the bound Action and Account', async () => {
        const fixture = eligibleEvent();
        const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
            ...fixture,
            setupAction: {
                ...fixture.setupAction,
                inputHints: { fields: [
                    { path: 'sourceInstanceId', title: 'Source', widget: 'select', required: true,
                        inputType: { pluginId: PLUGIN_ID, localId: 'sources' } },
                    { path: 'investigation.configuredActionId', title: 'Investigation', widget: 'select',
                        inputType: { pluginId: PLUGIN_ID, localId: 'investigations' } },
                    { path: 'checkPeriodSeconds', title: 'Check every (seconds)', widget: 'number', defaultValue: 300 },
                ] },
                inputSchema: { type: 'object', properties: {
                    sourceInstanceId: { type: 'string' },
                    investigation: { type: 'object', properties: { configuredActionId: { type: 'string' } } },
                    checkPeriodSeconds: { type: 'number' },
                }, required: ['sourceInstanceId'], additionalProperties: false },
            },
        });
        setupSchemas.set(event.setupAction.id, event.setupAction.inputSchema);
        const observed = vi.fn();
        await configurePluginEventAutomationSetup({
            ...durablePushSetupParams(event),
            observationTransport: 'checkpointedPull',
            initialSource: { v: 1, sourceInstanceId: 'source-42', sourceContractVersion: 3,
                displayLabel: 'Old name', sourceConfig: {
                    checkPeriodMs: 90_000, investigation: { configuredActionId: 'investigate' }, privateOperand: 'internal',
                } },
            present: ({ form, actionId, pickerContext }) => {
                observed({ actionId, pickerContext, draft: projectInputOptionsDependencies(form.getInput(), undefined, actionId) });
                form.cancel();
            },
        });
        expect(observed).toHaveBeenCalledWith({
            actionId: formatQualifiedPluginActionId(event.setupAction.identity),
            pickerContext: { machineId: MACHINE_ID, serverId: SERVER_ID, accountLifetime: ACCOUNT_LIFETIME },
            draft: { sourceInstanceId: 'source-42', checkPeriodSeconds: 90, investigation: { configuredActionId: 'investigate' } },
        });
    });

    it.each([
        ['disabled', SETTINGS_ROUTES.plugins, false], ['revoked', SETTINGS_ROUTES.plugins, false], ['untrusted', SETTINGS_ROUTES.plugins, false],
        ['non_portable', SETTINGS_ROUTES.plugins, false], ['machine_local', SETTINGS_ROUTES.plugins, false],
        ['stale', SETTINGS_ROUTES.plugins, false],
        ['offline', null, true], ['home_unreachable', null, true], ['daemon_unsupported', SETTINGS_ROUTES.machines, false],
    ] as const)('reports truthful watcher recovery for %s', (reason, settingsPath, retryable) => {
        const current = executionOrigin();
        if (!current.materialization) throw new Error('Expected current materialization fixture');
        const failure = readPluginEventAutomationWatcherFailure({
            materialization: { ...current.materialization, portableRelease: reason !== 'machine_local',
                sourceClass: reason === 'machine_local' ? 'localPath' : 'registryPackage' },
            releaseContent: 'matched', validation: reason === 'machine_local' ? { kind: 'admitted' } : { kind: 'rejected', reason },
        }, eligibleEvent());
        expect(failure).toMatchObject({ code: 'event_observer_unavailable', reason, retryable,
            remediation: settingsPath ? { kind: 'openSettings', path: settingsPath } : { kind: 'retry' } });
    });
    it('configures an admitted source origin and preserves its producer-bound observer assignment', async () => {
        const base = eligibleEvent();
        const origin = {
            serverIdentityId: SERVER_IDENTITY_ID,
            sourceRef: { machineId: MACHINE_ID, pluginId: PLUGIN_ID,
                sourceCustody: { kind: 'development', registeredRootId: 'github-root-a' } },
        } as const;
        const materializationRef = { machineId: MACHINE_ID, pluginId: PLUGIN_ID, materializationId: MATERIALIZATION_ID };
        // The daemon catalog is the process boundary. This is a real admitted
        // observer binding, not a synthesized portable Availability candidate.
        const event = { ...base, observationBinding: { executionOrigin: origin, materializationRef } };
        const fresh: FreshPluginMachineExecutionOriginV1 = {
            origin,
            source: { origin, occurrenceId: event.event.occurrenceId, version: '1.0.0', serverId: SERVER_ID },
            machineTarget: executionOrigin().machineTarget,
        };
        const result = await configurePluginEventAutomationSetup({ ...durablePushSetupParams(event),
            observationTransport: 'checkpointedPull', resolveExecutionOrigin: () => fresh });
        expect(result.kind).toBe('configured');
        if (result.kind !== 'configured') throw new Error('Expected current source setup');
        const trigger = buildPluginEventAutomationTriggerInput({ eligibleEvents: [event],
            draft: result.draft.draft, watcherOrigin: fresh.origin });
        expect(trigger?.observationTransport).toEqual({ kind: 'checkpointedPull', watcherMaterializationRef: materializationRef });
        expect(result.draft.resolveFreshWatcherOrigin()?.origin).toEqual(origin);
    });
    it.each(['missing', 'source', 'host'] as const)('refuses a %s source observer binding before setup with typed recovery', async (mismatch) => {
        const base = eligibleEvent();
        const origin = { serverIdentityId: SERVER_IDENTITY_ID,
            sourceRef: { machineId: MACHINE_ID, pluginId: PLUGIN_ID,
                sourceCustody: { kind: 'development', registeredRootId: 'github-root-a' } } } as const;
        const event = { ...base, ...(mismatch === 'missing' ? {} : { observationBinding: {
            executionOrigin: mismatch === 'source' ? { ...origin, sourceRef: { ...origin.sourceRef,
                sourceCustody: { kind: 'development' as const, registeredRootId: 'retired-root' } } } : origin,
            materializationRef: { machineId: mismatch === 'host' ? 'other-machine' : MACHINE_ID,
                pluginId: PLUGIN_ID, materializationId: MATERIALIZATION_ID },
        } }) };
        const fresh: FreshPluginMachineExecutionOriginV1 = { origin,
            source: { origin, occurrenceId: base.event.occurrenceId, version: '1.0.0', serverId: SERVER_ID },
            machineTarget: executionOrigin().machineTarget };
        const dispatch = vi.fn<PluginContributedActionDispatch>();
        const result = await configurePluginEventAutomationSetup({ ...durablePushSetupParams(event),
            observationTransport: 'checkpointedPull', resolveExecutionOrigin: () => fresh, dispatch });
        expect(result).toMatchObject({ kind: 'unavailable', code: 'event_observer_unavailable',
            reason: 'observer_binding_unavailable', retryable: false,
            remediation: { kind: 'openSettings', path: SETTINGS_ROUTES.machines } });
        expect(dispatch).not.toHaveBeenCalled();
    });
    it('admits two online sourceRef Machines with distinct current occurrences while failing closed on stale, wrong-machine, establishing and offline candidates', () => {
        const base = eligibleEvent();
        const originA = {
            serverIdentityId: SERVER_IDENTITY_ID,
            sourceRef: { machineId: MACHINE_ID, pluginId: PLUGIN_ID,
                sourceCustody: { kind: 'development', registeredRootId: 'github-root-a' } },
        } as const;
        const originB = {
            serverIdentityId: SERVER_IDENTITY_ID,
            sourceRef: { machineId: 'machine-b', pluginId: PLUGIN_ID,
                sourceCustody: { kind: 'development', registeredRootId: 'github-root-b' } },
        } as const;
        const originOffline = {
            serverIdentityId: SERVER_IDENTITY_ID,
            sourceRef: { machineId: 'machine-offline', pluginId: PLUGIN_ID,
                sourceCustody: { kind: 'development', registeredRootId: 'github-root-offline' } },
        } as const;
        const event = {
            ...base,
            event: { ...base.event, occurrenceId: 'occ-machine-a', sourceCustody: originA.sourceRef.sourceCustody },
            observationBinding: {
                executionOrigin: originA,
                materializationRef: { machineId: MACHINE_ID, pluginId: PLUGIN_ID, materializationId: MATERIALIZATION_ID },
            },
        };
        const candidateA = {
            source: { origin: originA, version: '1.0.0', occurrenceId: 'occ-machine-a', serverId: SERVER_ID },
            releaseContent: 'matched' as const, validation: { kind: 'admitted' as const },
        };
        const candidateB = {
            source: { origin: originB, version: '1.0.0', occurrenceId: 'occ-machine-b', serverId: SERVER_ID },
            releaseContent: 'matched' as const, validation: { kind: 'admitted' as const },
        };
        // Both online dev-custody Machines are selectable once current.
        expect(readPluginEventAutomationWatcherFailure(candidateA, event)).toBeNull();
        expect(readPluginEventAutomationWatcherFailure(candidateB, event)).toBeNull();
        // Stale occurrence on its own Machine fails closed as stale.
        expect(readPluginEventAutomationWatcherFailure({
            ...candidateA, source: { ...candidateA.source, occurrenceId: 'occ-machine-a-stale' },
        }, event)).toMatchObject({ code: 'event_observer_unavailable', reason: 'stale', retryable: false });
        expect(readPluginEventAutomationWatcherFailure(
            { ...candidateB, source: { ...candidateB.source, occurrenceId: 'occ-machine-b-stale' } },
            event,
            { currentOccurrenceId: 'occ-machine-b' },
        )).toMatchObject({ code: 'event_observer_unavailable', reason: 'stale', retryable: false });
        // Wrong-plugin and wrong-machine corrupted observation bindings still fail closed.
        expect(readPluginEventAutomationWatcherFailure({
            source: {
                origin: { serverIdentityId: SERVER_IDENTITY_ID, sourceRef: { machineId: 'machine-b', pluginId: 'acme.other',
                    sourceCustody: originB.sourceRef.sourceCustody } },
                version: '1.0.0', occurrenceId: 'occ-other', serverId: SERVER_ID,
            },
            releaseContent: 'matched', validation: { kind: 'admitted' },
        }, event)).toMatchObject({ code: 'event_observer_unavailable', reason: 'observer_binding_unavailable' });
        const wrongHostEvent = {
            ...event,
            observationBinding: {
                executionOrigin: originA,
                materializationRef: { machineId: 'machine-b', pluginId: PLUGIN_ID, materializationId: MATERIALIZATION_ID },
            },
        };
        expect(readPluginEventAutomationWatcherFailure(candidateA, wrongHostEvent))
            .toMatchObject({ code: 'event_observer_unavailable', reason: 'observer_binding_unavailable' });
        expect(readPluginEventAutomationWatcherFailure(candidateB, wrongHostEvent))
            .toMatchObject({ code: 'event_observer_unavailable', reason: 'observer_binding_unavailable' });
        // Establishing supply is connecting/not-ready (retryable, NOT stale/offline); offline stays offline.
        expect(readPluginEventAutomationWatcherFailure({
            ...candidateB, validation: { kind: 'rejected', reason: 'source_not_ready' },
        }, event)).toMatchObject({ code: 'event_observer_unavailable', reason: 'source_not_ready', retryable: true, remediation: { kind: 'retry' } });
        expect(readPluginEventAutomationWatcherFailure({
            source: { origin: originOffline, version: '1.0.0', occurrenceId: 'occ-offline', serverId: SERVER_ID },
            releaseContent: 'matched', validation: { kind: 'rejected', reason: 'stale' },
        }, event)).toMatchObject({ code: 'event_observer_unavailable', reason: 'stale', retryable: false });
    });
    it.each([
        { previousVisibility: {}, expectedProfile: null },
        { previousVisibility: { strangersCanWrite: false as const }, expectedProfile: undefined },
    ])('resolves Run for the same source in open public setup with retained visibility $previousVisibility',
        async ({ previousVisibility, expectedProfile }) => {
            const base = eligibleEvent();
            const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
                ...base, event: { ...base.event, automation: { ...base.event.automation,
                    source: { ...base.event.automation.source, strangersCanWrite: true } } },
            });
            const configured = await configurePluginEventAutomationSetup({
                ...durablePushSetupParams(event),
                observationTransport: 'checkpointedPull',
                initialSource: { v: 1, sourceInstanceId: 'repository:42', sourceContractVersion: 3,
                    sourceConfig: { repositoryId: '42' }, displayLabel: 'acme/widgets', ...previousVisibility },
                defaultApprovalProfileId: null,
            });
            expect(configured.kind).toBe('configured');
            if (configured.kind !== 'configured') throw new Error('Expected configured source');
            expect(configured.draft.draft.defaultApprovalProfileId).toBe(expectedProfile);
        });

    it.each([
        { selected: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, privateProfile: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID },
        { selected: undefined, privateProfile: null },
    ])('keeps the person’s approval choice when their repository becomes public again ($selected)',
        async ({ selected, privateProfile }) => {
            const base = eligibleEvent();
            const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
                ...base, event: { ...base.event, automation: { ...base.event.automation,
                    source: { ...base.event.automation.source, strangersCanWrite: true } } },
            });
            const repository = { v: 1 as const, sourceInstanceId: 'repository:42', sourceContractVersion: 3,
                sourceConfig: { repositoryId: '42' }, displayLabel: 'acme/widgets' };
            const configureVisibility = (strangersCanWrite: boolean, initialSource: NonNullable<Parameters<typeof configurePluginEventAutomationSetup>[0]['initialSource']>,
                defaultApprovalProfileId: string | null | undefined) => configurePluginEventAutomationSetup({
                ...durablePushSetupParams(event),
                observationTransport: 'checkpointedPull',
                initialSource,
                defaultApprovalProfileId,
                dispatch: async () => ({ ok: true, result: { ...repository, ...(strangersCanWrite ? {} : { strangersCanWrite: false }) } }),
            });
            const privateSetup = await configureVisibility(false, repository, selected);
            if (privateSetup.kind !== 'configured') throw new Error('Expected configured private source');
            expect(privateSetup.draft.draft.defaultApprovalProfileId).toBe(privateProfile);

            const publicSetup = await configureVisibility(true, privateSetup.draft.draft.source,
                privateSetup.draft.draft.defaultApprovalProfileId);
            if (publicSetup.kind !== 'configured') throw new Error('Expected configured public source');
            expect(publicSetup.draft.draft.defaultApprovalProfileId).toBe(selected);
        });

    it('carries observation-only setup intent through the canonical Event draft without execution inputs', async () => {
        const event = eligibleEvent();
        const params = durablePushSetupParams(event);
        const result = await configurePluginEventAutomationSetup({ ...params, observationTransport: 'checkpointedPull',
            dispatch: async () => ({ ok: true, result: { v: 1, sourceInstanceId: 'repository:42',
                sourceContractVersion: 3, sourceConfig: { repositoryId: '42' }, displayLabel: 'acme/widgets',
                observationOnly: { kind: 'observationOnly' } } }),
        });
        expect(result.kind).toBe('configured');
        if (result.kind !== 'configured') throw new Error('Expected configured observation source');
        expect(result.draft.draft.source.observationOnly).toEqual({ kind: 'observationOnly' });
        expect(result.draft.draft).not.toHaveProperty('executionRecipe');
        expect(result.webhookEndpoint).toBeNull();
        const { completePluginEventAutomationEditor } = await import('./PluginEventAutomationEditor');
        const completed = vi.fn();
        await completePluginEventAutomationEditor({ eligibleEvents: [event], createDraft: result.draft,
            invalidateConfiguredSource() { throw new Error('Current source was invalidated'); } }, completed);
        expect(completed).toHaveBeenCalledWith(expect.objectContaining({ kind: 'pluginEvent' }),
            expect.objectContaining({ observationOnly: { kind: 'observationOnly' }, payloadSchema: event.event.payloadSchema }));
    });
    it.each(['new', 'seeded'] as const)('uses the Event declaration for %s observation-only authoring without a setup-result marker', async (mode) => {
        const baseEvent = eligibleEvent();
        const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({ ...baseEvent,
            event: { ...baseEvent.event, automation: { ...baseEvent.event.automation,
                source: { ...baseEvent.event.automation.source, observationOnly: { kind: 'observationOnly' } } } } });
        const params = durablePushSetupParams(event);
        const result = await configurePluginEventAutomationSetup({ ...params, observationTransport: 'checkpointedPull',
            ...(mode === 'seeded' ? { initialSetupSeed: { eventRef: event.event.identity,
                setupInput: { repository: 'acme/widgets' } } } : {}),
            dispatch: async () => ({ ok: true, result: { v: 1, sourceInstanceId: 'repository:42',
                sourceContractVersion: 3, sourceConfig: { repositoryId: '42' }, displayLabel: 'acme/widgets' } }),
        });
        expect(result.kind).toBe('configured');
        if (result.kind !== 'configured') throw new Error('Expected configured observation source');
        const { completePluginEventAutomationEditor } = await import('./PluginEventAutomationEditor');
        const completed = vi.fn();
        await completePluginEventAutomationEditor({ eligibleEvents: [event], createDraft: result.draft,
            invalidateConfiguredSource() { throw new Error('Current source was invalidated'); } }, completed);
        expect(completed).toHaveBeenCalledWith(expect.objectContaining({ kind: 'pluginEvent' }),
            expect.objectContaining({ observationOnly: { kind: 'observationOnly' }, payloadSchema: event.event.payloadSchema }));
    });
    it('uses the projected capability URL setup for both endpoint ensure and trigger writing', async () => {
        const event = Object.assign(durablePushEligibleEvent(), {
            webhookEndpointSetup: { kind: 'capabilityUrlV1' as const },
        });
        const expectedSetup = { kind: 'capabilityUrlV1', checkId: 'repository:42' };
        const ensured: unknown[] = [];
        const result = await configurePluginEventAutomationSetup({ ...durablePushSetupParams(event), observationTransport: 'durablePush',
            ensureWebhookEndpoint: input => ensurePluginEventAutomationWebhookEndpoint({ ...input,
                executeAction: async (_action, request) => {
                    ensured.push(request);
                    return { webhookEndpointId: WEBHOOK_ENDPOINT_ID, revision: 1,
                        publicUrl: 'https://home.example/webhook', readiness: 'ready' };
                } }),
        });
        expect(result.kind).toBe('configured');
        if (result.kind !== 'configured') throw new Error('Expected configured capability source');
        expect(ensured).toEqual([expect.objectContaining({ setup: expectedSetup })]);
        const watcher = result.draft.resolveFreshWatcherOrigin();
        if (!watcher) throw new Error('Expected current monitoring origin');
        expect(buildPluginEventAutomationTriggerInput({ eligibleEvents: [event], draft: result.draft.draft,
            watcherOrigin: watcher.origin })?.observationTransport).toMatchObject({ kind: 'durablePush', setup: expectedSetup });
    });
    it.each([
        { selectedChatId: '-100456', policy: { kind: 'telegramSenderAllowListV1', chatId: '42',
            messageThreadId: null, allowedSenderIds: ['42'] }, outcome: 'unavailable' },
        { selectedChatId: '43', policy: { kind: 'telegramSenderAllowListV1', chatId: '42',
            messageThreadId: null, allowedSenderIds: ['42'] }, outcome: 'unavailable' },
        { selectedChatId: '42', policy: { kind: 'telegramSenderPairingV1' }, outcome: 'unavailable' },
        { selectedChatId: '42', policy: { kind: 'telegramSenderPairingV1', pairedChatId: '42' }, outcome: 'configured' },
        { selectedChatId: '42', policy: { kind: 'telegramSenderAllowListV1', chatId: '42',
            messageThreadId: null, allowedSenderIds: ['42'] }, outcome: 'configured' },
        { selectedChatId: '-100456', policy: { kind: 'telegramSenderAllowListV1', chatId: '-100456',
            messageThreadId: null, allowedSenderIds: ['42'] }, outcome: 'configured' },
        { selectedChatId: '-100456', policy: { kind: 'telegramSenderAllowListV1', chatId: '-100456',
            messageThreadId: '31', allowedSenderIds: ['42'] }, outcome: 'unavailable' },
    ])('settles Telegram Workflow setup as $outcome for chat $selectedChatId under $policy', async ({ selectedChatId, policy, outcome }) => {
        const base = durablePushEligibleEvent();
        const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
            ...base, event: { ...base.event, automation: { ...base.event.automation,
                source: { ...base.event.automation.source,
                    sourceConfigSchema: { type: 'object', additionalProperties: false,
                        properties: { v: { type: 'integer', const: 1 }, botId: { type: 'string' }, chatId: { type: 'string' } },
                        required: ['v', 'botId', 'chatId'] },
                },
            } },
        });
        const existingEndpoint = { webhookEndpointId: WEBHOOK_ENDPOINT_ID, sourceInstanceId: 'telegram-bot:123' };
        const result = await configurePluginEventAutomationSetup({
            ...durablePushSetupParams(event),
            observationTransport: 'checkpointedPull',
            dispatch: async () => ({ ok: true, result: { v: 1, sourceInstanceId: `telegram:123:${selectedChatId}`,
                sourceContractVersion: 3, sourceConfig: { v: 1, botId: '123', chatId: selectedChatId },
                displayLabel: 'Telegram chat', webhookDelivery: 'required', webhookEndpoint: existingEndpoint } }),
            ensureWebhookEndpoint: input => ensurePluginEventAutomationWebhookEndpoint({ ...input, executeAction: async () => ({
                ...existingEndpoint, revision: 1, contribution: { pluginId: PLUGIN_ID, localId: WEBHOOK_LOCAL_ID },
                targetMaterialization: { machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID, pluginId: PLUGIN_ID },
                publicUrl: 'https://home.example/webhook', readiness: 'ready', routing: 'accountEndpoint',
                routingPolicy: policy, senderPolicyKind: 'telegramSenderAllowListV1', createdAt: 1_700_000_000_000,
            }) }),
        });
        if (outcome === 'unavailable') {
            expect(result).toMatchObject({ kind: 'unavailable', reason: 'telegram_webhook_chat_unavailable' });
        } else {
            expect(result).toMatchObject({ kind: 'configured', draft: { draft: {
                source: { sourceConfig: { chatId: selectedChatId } },
                observation: { kind: 'durablePush', webhookEndpointId: WEBHOOK_ENDPOINT_ID },
            } } });
        }
    });
    it('passes the setup Action sender policy into endpoint admission', async () => {
        const base = durablePushEligibleEvent();
        const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
            ...base, event: { ...base.event, automation: { ...base.event.automation,
                source: { ...base.event.automation.source,
                    sourceConfigSchema: { ...base.event.automation.source.sourceConfigSchema, additionalProperties: true },
                },
            } },
        });
        const allowed = 'b5ea5f1f-8adc-4f52-b4bd-ab4e84cf51ba';
        const ensured: unknown[] = [];
        const result = await configurePluginEventAutomationSetup({ ...durablePushSetupParams(event), observationTransport: 'durablePush',
            dispatch: async () => ({ ok: true, result: { v: 1, sourceInstanceId: 'repository:42',
                sourceContractVersion: 3, sourceConfig: { repositoryId: '42',
                    webhookRoutingPolicy: { kind: 'linearActorAllowListV1', allowedSenderIds: [allowed] } },
                displayLabel: 'acme/widgets' } }),
            ensureWebhookEndpoint: input => ensurePluginEventAutomationWebhookEndpoint({ ...input,
                executeAction: async (_action, request) => {
                    ensured.push(request);
                    return { webhookEndpointId: WEBHOOK_ENDPOINT_ID, revision: 1,
                        publicUrl: 'https://home.example/webhook', readiness: 'ready' };
                } }),
        });
        expect(result.kind).toBe('configured');
        expect(ensured).toEqual([expect.objectContaining({ setup: {
            kind: 'accountEndpointV1', credential: 'serverGenerated',
            routingPolicy: { kind: 'linearActorAllowListV1', allowedSenderIds: [allowed] },
        } })]);
    });
    it('preserves the Home refusal for an assignment with complete bound setup', async () => {
        const { createPluginWebhookEndpointHttpActionExecutor } = await import('@/sync/api/plugins/webhooks/endpointActions');
        const { configureAssignmentSource } = await import('./assignmentAutomationActions');
        const base = durablePushEligibleEvent();
        const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
            ...base,
            event: { ...base.event, automation: { ...base.event.automation, source: {
                ...base.event.automation.source,
                assignment: { connectedAccountInputPath: 'credentialRef',
                    assignee: { kind: 'filter', field: '/eventId', viewer: 'providerAccountId' } },
            } } },
        });
        const executeAction = createPluginWebhookEndpointHttpActionExecutor({
            request: async () => Response.json({ error: 'route_unavailable' }, { status: 404 }),
        });
        const present: Parameters<typeof configureAssignmentSource>[0]['present'] = ({ form }) => form.cancel();
        const result = await configureAssignmentSource({
            ...durablePushSetupParams(event),
            observationTransport: 'durablePush',
            initialSetupSeed: { eventRef: event.event.identity, setupInput: { repository: 'acme/widgets' }, connectedAccount: ACCOUNT },
            profile: { ref: ACCOUNT, displayName: 'Viewer', providerIdentity: { accountId: 'external-viewer' } },
            present,
            ensureWebhookEndpoint: input => ensurePluginEventAutomationWebhookEndpoint({ ...input, executeAction }),
        });
        expect(result).toMatchObject({
            kind: 'editor', viewer: { id: 'external-viewer' },
            outcome: {
                kind: 'unavailable', code: 'webhook_endpoint_unavailable', reason: 'route_unavailable',
                failureCause: { errorCode: 'route_unavailable', httpStatus: 404 },
            },
        });
    });

    it.each([
        'window', 'Home', 'rearm', 'unreadable', 'unticked', 'edited',
        'answered alone', 'answered beside another source', 'moved project',
    ] as const)('saves assignment sources through the %s path', async knows => {
        const { renderHook, standardCleanup } = await import('@/dev/testkit');
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { createWorkflowAutomationHttpBoundary } = await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
        const { createPlainMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { MachineAccessGrantsListResponseV1Schema } = await import('@happier-dev/protocol/machines/machineAccessV1');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } =
            await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const { createPluginWebhookEndpointHttpActionExecutor } = await import('@/sync/api/plugins/webhooks/endpointActions');
        const { useAssignmentStart } = await import('../assignment/useAssignmentStart');
        const { buildAssignmentStartSource, resolveAssignmentSourceAccount } = await import('../assignment/assignmentStartSource');
        const { TriageConfiguredSourceInstanceV1Schema } = await import('@happier-dev/triage-protocol/v1');
        const { readOrCreateAssignmentWorkflow } = await import('./readOrCreateAssignmentWorkflow');
        const { loadAssignmentAutomation } = await import('./assignmentAutomationActions');

        const home = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(home);
        const previous = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        onTestFinished(async () => {
            await standardCleanup();
            await home.reset();
            publishAppliedActiveServerSnapshot(previous, previousAvailable);
        });
        const serverUrl = 'https://assignment-setup.test';
        const accountId = ACCOUNT.accountId;
        const serverId = await home.addHome({ name: 'Assignment setup', serverUrl, accountId });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        storage.setState({ profileScope: { serverId, accountId }, settingsScope: { serverId, accountId } });
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the signed-in Account');
        const machine = createMachineFixture({ id: MACHINE_ID, accessClass: 'full', active: true, activeAt: Date.now() });
        const row = createPlainMachineRowFixture({ id: machine.id, accountId, machine });
        home.answer(serverId, `GET /v1/machines/${machine.id}`, { body: { machine: row } });
        home.answer(serverId, `GET /v1/machines/${machine.id}/access`, { body: MachineAccessGrantsListResponseV1Schema.parse({
            machineId: machine.id, custodian: row.access.custodian, access: row.access,
            canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
        }) });
        await publishMachineInventoryForTest(accountLifetime.scope, [machine]);
        let rejectWrite = false;
        const automation = createWorkflowAutomationHttpBoundary();
        automation.respondWith(method => method === 'PUT' && rejectWrite
            ? Response.json({ error: 'automation_template_version_conflict' }, { status: 409 }) : undefined);
        const answerAutomation = (route: string) => home.answer(serverId, route, { select: async (_input, request) => {
            const response = await automation.handle(new URL(request.url), request.init);
            if (!response) throw new Error('Expected an Automation HTTP request');
            const declared: unknown = JSON.parse(String(request.init?.body ?? 'null'));
            if (declared && typeof declared === 'object' && 'triggerEventDeclarations' in declared) {
                const { triggerEvents } = await response.json();
                return { status: 200, body: { triggerEvents: triggerEvents.map((event: object) => ({ ...event, strangersCanWrite: true })) } };
            }
            if (route === 'POST /v3/automations' && response.ok) {
                for (const id of automation.rows.keys()) {
                    answerAutomation(`GET /v3/automations/${id}`);
                    answerAutomation(`PUT /v3/automations/${id}`);
                }
            }
            return { status: response.status, body: await response.json() };
        } });
        for (const route of ['POST /v3/automations/query', 'GET /v3/automations', 'POST /v3/automations']) answerAutomation(route);

        home.answer(serverId, 'POST /v1/plugins/webhooks/endpoints/read', { body: {
            webhookEndpointId: WEBHOOK_ENDPOINT_ID, revision: 1,
            contribution: { pluginId: PLUGIN_ID, localId: WEBHOOK_LOCAL_ID },
            targetMaterialization: { machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID, pluginId: PLUGIN_ID },
            sourceInstanceId: 'repository:42', routing: 'accountEndpoint', readiness: 'ready',
            publicUrl: 'https://assignment-setup.test/webhook', createdAt: 1,
        } });
        const webhookRequest = vi.fn(async () => Response.json({ error: 'route_unavailable' }, { status: 404 }));
        const executeAction = createPluginWebhookEndpointHttpActionExecutor({ request: webhookRequest });
        const answeredRestart = knows === 'answered alone' || knows === 'answered beside another source' || knows === 'moved project';
        let privateRepository = knows !== 'window' && knows !== 'Home' && !answeredRestart;
        let unavailableRepository: string | undefined;
        const source = (id: string, sourceName: string, place: string, push: boolean) => {
            const base = durablePushEligibleEvent();
            const pluginId = push ? 'acme.linear' : PLUGIN_ID;
            const eventRef = { ...base.event.identity, pluginId };
            const actionRef = { ...base.setupAction.identity, pluginId };
            const actionId = `${pluginId}/${actionRef.localId}`;
            const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
                ...base,
                event: { ...base.event, id: `${pluginId}/${eventRef.localId}`, identity: eventRef,
                    automation: { ...base.event.automation, source: { ...base.event.automation.source, setupActionRef: actionRef,
                        ...(!push && knows !== 'Home' ? { strangersCanWrite: true } : {}),
                        ...(push ? { webhookContributionRef: { pluginId, localId: WEBHOOK_LOCAL_ID } } : {}),
                        assignment: { connectedAccountInputPath: 'credentialRef',
                            assignee: { kind: 'filter', field: '/eventId', viewer: 'providerAccountId' } },
                    } } },
                setupAction: {
                    ...base.setupAction, id: actionId, identity: actionRef,
                    ...(push ? {
                        inputSchema: { ...base.setupAction.inputSchema, properties: {
                            credentialRef: base.setupAction.inputSchema?.properties?.credentialRef,
                            teamId: { type: 'string' }, allowedActorIds: { type: 'array', items: { type: 'string' } },
                        }, required: ['credentialRef', 'teamId', 'allowedActorIds'] },
                        inputHints: { fields: [
                            { path: 'credentialRef', title: 'Account', widget: 'select', required: true, connectedAccountOptions: true },
                            { path: 'teamId', title: 'Team', widget: 'text', required: true },
                        ] },
                    } : {}),
                },
            });
            setupSchemas.set(actionId, event.setupAction.inputSchema);
            const params = durablePushSetupParams(event);
            const origin = executionOrigin(MATERIALIZATION_ID, pluginId);
            const instance = TriageConfiguredSourceInstanceV1Schema.parse({
                v: 1, instance: { source: { pluginId, localId: 'triage' }, sourceInstanceId: id },
                localInstanceKey: `${sourceName}:42`, configuration: { v: 1, token: 'provider-owned' },
                binding: { purpose: 'issues', account: ACCOUNT },
            });
            const dispatch = vi.fn<PluginContributedActionDispatch>(async () => {
                if (unavailableRepository === id) return { ok: false, code: 'unavailable', reason: 'unavailable' };
                return { ok: true, result: {
                    v: 1, sourceInstanceId: `repository:${id}`, sourceContractVersion: 3,
                    sourceConfig: { repositoryId: id }, displayLabel: place,
                    ...(!push && privateRepository ? { strangersCanWrite: false } : {}),
                    ...(push ? { webhookDelivery: 'required' } : {}),
                } };
            });
            return { row: buildAssignmentStartSource({
                instance, sourceName,
                selectedScope: push ? { kind: 'team', teamId: 'team-42', allowedActorIds: ['viewer'], label: place }
                    : { kind: 'repository', repository: place, label: place },
                account: resolveAssignmentSourceAccount(instance, [{ ref: ACCOUNT, displayName: 'Viewer',
                    providerIdentity: { accountId: 'external-viewer' } }]),
                editor: {
                    ...params, dispatch,
                    resolveExecutionOrigin: () => ({ ...origin, machineTarget: { ...origin.machineTarget, serverId,
                        profile: { ...origin.machineTarget.profile, id: serverId, serverUrl } } }),
                    present: ({ form }) => form.cancel(),
                    ensureWebhookEndpoint: input => ensurePluginEventAutomationWebhookEndpoint({ ...input, executeAction }),
                },
            }), dispatch };
        };
        const githubId = '00000000-0000-4000-8000-000000000428';
        const linearId = '00000000-0000-4000-8000-000000000429';
        const github = source(githubId, 'GitHub', 'acme/widgets', false);
        const linear = source(linearId, 'Linear', 'Engineering', true);
        const otherId = '00000000-0000-4000-8000-000000000430';
        const other = source(otherId, 'GitHub', 'acme/other', false);
        const workflowTitle = 'Review assignments';
        let project = { machineId: machine.id, directory: '/repo/project' };
        let githubSource = github.row;
        const open = () => renderHook(() => useAssignmentStart({
            accountLifetime, workflowTitle,
            sources: [githubSource, knows === 'unreadable' || knows === 'unticked' || answeredRestart ? other.row : linear.row],
            computer: { machineId: machine.id, name: 'Watcher' },
            project,
            responders: [{ id: 'agent:happier.agent.codex/codex', name: 'Codex' }], defaultAtOnce: 1,
        }));
        const window = await open();
        await waitForHomeGovernance(() => expect(window.getCurrent()).toMatchObject({ state: { status: 'ready' }, on: false }));
        expect(await readOrCreateAssignmentWorkflow({ accountLifetime, title: workflowTitle })).toBeNull();
        const choices = { on: true, atOnce: 2, responderId: 'agent:happier.agent.codex/codex', sources: { [githubId]: true, [linearId]: true } };
        if (answeredRestart) {
            const startBoth = knows === 'answered beside another source';
            const selected = { ...choices, sources: { [githubId]: true, [otherId]: startBoth } };
            const enabled = startBoth ? [{ enabled: true }, { enabled: true }] : [{ enabled: true }];
            expect(await window.getCurrent().apply({
                ...selected, approvals: { [githubId]: null, [otherId]: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID },
            })).toMatchObject({ kind: 'saved', set: { enabled: true, project, triggers: enabled } });
            await window.unmount();
            const started = await open();
            await waitForHomeGovernance(() => expect(started.getCurrent()).toMatchObject({ state: { status: 'ready' }, on: true }));
            expect(await started.getCurrent().apply({ ...selected, on: false })).toMatchObject({
                kind: 'saved', set: { enabled: false },
            });
            await started.unmount();

            const savedProject = project;
            if (knows === 'moved project') {
                project = { ...project, directory: '/repo/moved' };
                if (github.row.kind !== 'eligible') throw new Error('Expected the original Project source');
                githubSource = { ...github.row, requiredProject: project };
            } else {
                githubSource = { id: githubId, sourceName: 'GitHub', place: 'acme/widgets', pluginId: PLUGIN_ID,
                    kind: 'unavailable', failure: { kind: 'unavailable', reason: 'machine_offline' } };
            }
            const reopened = await open();
            await waitForHomeGovernance(() => expect(reopened.getCurrent()).toMatchObject({ state: { status: 'ready' }, on: false }));
            if (startBoth) expect(reopened.getCurrent().sources).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: githubId, defaultApprovalProfileId: null }),
                expect.objectContaining({ id: otherId, defaultApprovalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID }),
            ]));
            expect(await reopened.getCurrent().apply(selected)).toMatchObject({
                kind: 'saved', set: { enabled: true, project: savedProject, triggers: enabled },
            });
            await reopened.unmount();
            return;
        }
        if (knows === 'rearm') {
            const githubOnly = { ...choices, sources: { [githubId]: true, [linearId]: false } };
            expect(await window.getCurrent().apply(githubOnly)).toMatchObject({
                kind: 'saved', set: { enabled: true, triggers: [{ defaultApprovalProfileId: null }] },
            });
            await window.unmount();
            const reopened = await open();
            await waitForHomeGovernance(() => expect(reopened.getCurrent()).toMatchObject({ state: { status: 'ready' }, on: true }));
            expect(await reopened.getCurrent().apply({ ...githubOnly, on: false })).toMatchObject({
                kind: 'saved', set: { enabled: false },
            });
            privateRepository = false;
            expect(await reopened.getCurrent().apply(githubOnly)).toEqual({ kind: 'strangerChoiceRequired', sourceIds: [githubId] });
            const starter = await readOrCreateAssignmentWorkflow({ accountLifetime, title: workflowTitle });
            if (!starter) throw new Error('Expected the Workflow created by Apply');
            expect(await loadAssignmentAutomation(starter.workflow, { accountLifetime })).toMatchObject({ set: { enabled: false } });
            expect(await reopened.getCurrent().apply({ ...githubOnly, approvals: { [githubId]: null } })).toMatchObject({
                kind: 'saved', set: { enabled: true, triggers: [{ defaultApprovalProfileId: null }] },
            });
            expect(await reopened.getCurrent().apply({ ...githubOnly, on: false })).toMatchObject({ kind: 'saved' });
            expect(await reopened.getCurrent().apply(githubOnly)).toMatchObject({ kind: 'saved', set: { enabled: true } });
            await reopened.unmount();
            return;
        }
        if (knows === 'unreadable' || knows === 'unticked' || knows === 'edited') {
            const { updateWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
            const { assignmentStartTriggerId, findAssignmentStartTrigger } = await import('../assignment/assignmentStartActions');
            const selected = { ...choices, sources: { [githubId]: true, [otherId]: knows !== 'edited' } };
            expect(await window.getCurrent().apply(selected)).toMatchObject({ kind: 'saved', set: { enabled: true } });
            const starter = await readOrCreateAssignmentWorkflow({ accountLifetime, title: workflowTitle });
            if (!starter) throw new Error('Expected the saved Workflow');
            const readSet = async () => (await loadAssignmentAutomation(starter.workflow, { accountLifetime })).set;
            const saved = await readSet();
            const githubTriggerId = findAssignmentStartTrigger(saved, assignmentStartTriggerId(starter.workflow, githubId))?.id;
            const otherTriggerId = findAssignmentStartTrigger(saved, assignmentStartTriggerId(starter.workflow, otherId))?.id;
            if (!githubTriggerId || (knows !== 'edited' && !otherTriggerId)) throw new Error('Expected the saved triggers');
            await window.unmount();
            const reopened = await open();
            await waitForHomeGovernance(() => expect(reopened.getCurrent()).toMatchObject({ state: { status: 'ready' }, on: true }));

            if (knows === 'edited') {
                const before = await readSet();
                if (!before) throw new Error('Expected the saved Automation');
                const { loadAssignmentSource } = await import('./assignmentAutomationActions');
                const opened = await loadAssignmentSource(before.automationId, githubTriggerId, { accountLifetime });
                if (!opened) throw new Error('Expected the saved Event definition');
                const changed = {
                    observationTransport: {
                        kind: 'durablePush' as const, webhookEndpointId: WEBHOOK_ENDPOINT_ID,
                        endpointMaterializationRef: { machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID, pluginId: PLUGIN_ID },
                        webhookRoutingSourceInstanceId: opened.definition.sourceInstanceId,
                    },
                    sourceConfig: { repositoryId: '42', credentialRef: { ...ACCOUNT, accountId: 'account-from-editor' } },
                    filter: { v: 1 as const, all: [{ field: '/eventId', op: 'eq' as const, value: 'another-assignee' }] },
                    maximumObservationAgeMs: 42_000,
                };
                await updateWorkflowTrigger({
                    automationId: before.automationId, triggerId: githubTriggerId, expectedRevision: before.revision,
                    patch: { trigger: {
                        kind: 'pluginEvent', eventRef: { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID }, sourceContractVersion: 3,
                        sourceInstanceId: opened.definition.sourceInstanceId, displayLabel: opened.definition.displayLabel,
                        defaultApprovalProfileId: null, strangersCanWrite: false, ...changed,
                    } },
                }, { accountLifetime, previousSet: before });
                expect(await reopened.getCurrent().apply({ ...selected, on: false })).toMatchObject({ kind: 'saved', set: { enabled: false } });
                privateRepository = false;
                expect(await reopened.getCurrent().apply(selected)).toEqual({ kind: 'strangerChoiceRequired', sourceIds: [githubId] });
                expect(await reopened.getCurrent().apply({ ...selected, approvals: { [githubId]: null } })).toMatchObject({
                    kind: 'saved', set: { enabled: true, triggers: [{ id: githubTriggerId, enabled: true,
                        observation: { kind: 'durablePush', webhookEndpointId: WEBHOOK_ENDPOINT_ID }, defaultApprovalProfileId: null }] },
                });
                const retained = await loadAssignmentSource(before.automationId, githubTriggerId, { accountLifetime });
                expect(retained?.definition).toMatchObject({
                    sourceConfig: changed.sourceConfig, filter: changed.filter,
                    maximumObservationAgeMs: changed.maximumObservationAgeMs, defaultApprovalProfileId: null,
                });
                expect(retained?.definition).not.toHaveProperty('strangersCanWrite');
            } else {
                expect(await reopened.getCurrent().apply({ ...selected, on: false })).toMatchObject({ kind: 'saved', set: { enabled: false } });
                const restart = { ...selected, sources: { ...selected.sources, [otherId]: knows === 'unreadable' } };
                if (knows === 'unreadable') {
                    unavailableRepository = otherId;
                    const neither = { ...restart, sources: { [githubId]: false, [otherId]: true } };
                    const before = await readSet();
                    expect(await reopened.getCurrent().apply(neither)).toMatchObject({
                        kind: 'partly', failures: [{ id: otherId }],
                    });
                    expect((await readSet())?.revision).toBe(before?.revision);
                    expect(await reopened.getCurrent().apply(restart)).toMatchObject({
                        kind: 'partly', set: { enabled: true }, failures: [{ id: otherId }],
                        sources: [{ id: githubId, on: true }, { id: otherId, on: false }],
                    });
                } else {
                    const writesBefore = automation.reconciles.length;
                    rejectWrite = true;
                    expect(await reopened.getCurrent().apply(restart)).toMatchObject({
                        kind: 'partly', failures: [{ id: otherId }],
                    });
                    expect((await readSet())?.enabled).toBe(false);
                    rejectWrite = false;
                    expect(await reopened.getCurrent().apply(restart)).toMatchObject({ kind: 'saved', set: { enabled: true } });
                    const writes = automation.reconciles.slice(writesBefore + 1).map(({ input }) => input);
                    expect(writes.map(input => input.enabled)).toEqual([false, true]);
                    expect(writes[0]?.triggers).toContainEqual(expect.objectContaining({ triggerId: otherTriggerId, enabled: false }));
                }
                expect(await readSet()).toMatchObject({ enabled: true, triggers: expect.arrayContaining([
                    expect.objectContaining({ id: githubTriggerId, enabled: true }),
                    expect.objectContaining({ id: otherTriggerId, enabled: false }),
                ]) });
            }
            await reopened.unmount();
            return;
        }
        // The Workflow exists after this press, but nothing starts anything before the person has answered.
        expect(await window.getCurrent().apply(choices)).toEqual({ kind: 'strangerChoiceRequired', sourceIds: [githubId] });
        expect(automation.rows.size).toBe(0);
        const partial = await window.getCurrent().apply({ ...choices, approvals: { [githubId]: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } });
        expect(partial).toMatchObject({ kind: 'partly', set: { enabled: true, maxActiveRuns: 2 },
            failures: [{ id: linearId, failure: { reason: 'route_unavailable' } }],
            sources: [{ id: githubId, on: true }, { id: linearId, on: false }] });
        await window.unmount();

        const reopened = await open();
        await waitForHomeGovernance(() => expect(reopened.getCurrent()).toMatchObject({
            state: { status: 'ready' }, on: true, atOnce: 2, responderId: choices.responderId,
            sources: [{ id: githubId, on: true }, { id: linearId, on: false }],
        }));
        expect(await reopened.getCurrent().apply(choices)).toMatchObject({ kind: 'partly',
            failures: [{ id: linearId, failure: { reason: 'route_unavailable' } }] });
        expect(github.dispatch).toHaveBeenCalledTimes(2);
        expect(linear.dispatch).toHaveBeenCalledTimes(3);
        expect(webhookRequest).toHaveBeenCalledTimes(3);
        const starter = await readOrCreateAssignmentWorkflow({ accountLifetime, title: workflowTitle });
        if (!starter) throw new Error('Expected the Workflow created by Apply');
        expect(await loadAssignmentAutomation(starter.workflow, { accountLifetime })).toMatchObject({
            set: { maxActiveRuns: 2, triggers: [{ eventRef: { pluginId: PLUGIN_ID }, enabled: true, defaultApprovalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID }] },
        });
        expect(automation.rows.size).toBe(1);
        await reopened.unmount();
    });

    it('leaves an unsupported webhook setup unavailable without invoking endpoint creation', async () => {
        const event = { ...durablePushEligibleEvent(), webhookEndpointSetup: undefined };
        const executeAction = vi.fn(async () => ({ webhookEndpointId: WEBHOOK_ENDPOINT_ID, revision: 1,
            publicUrl: 'https://home.example/webhook', readiness: 'ready' }));
        const result = await configurePluginEventAutomationSetup({ ...durablePushSetupParams(event), observationTransport: 'durablePush',
            ensureWebhookEndpoint: input => ensurePluginEventAutomationWebhookEndpoint({ ...input, executeAction }),
        });
        expect(result).toMatchObject({ kind: 'unavailable', code: 'webhook_endpoint_unavailable' });
        expect(executeAction).not.toHaveBeenCalled();
    });
    it('keeps explicitly selected polling for a regular Event on a webhook-capable Home', async () => {
        const event = durablePushEligibleEvent();
        const executeAction = vi.fn(async () => ({
            webhookEndpointId: WEBHOOK_ENDPOINT_ID, revision: 1, publicUrl: 'https://home.example/webhook',
            readiness: 'ready',
        }));
        const result = await configurePluginEventAutomationSetup({
            ...durablePushSetupParams(event),
            observationTransport: 'checkpointedPull',
            dispatch: async () => ({ ok: true, result: { v: 1, sourceInstanceId: 'repository:42',
                sourceContractVersion: 3, sourceConfig: { repositoryId: '42' }, displayLabel: 'acme/widgets',
                webhookDelivery: 'automatic' } }),
            ensureWebhookEndpoint: input => ensurePluginEventAutomationWebhookEndpoint({ ...input, executeAction }),
        });
        expect(result).toMatchObject({ kind: 'configured', draft: { draft: { observation: { kind: 'checkpointedPull' } } } });
        expect(executeAction).not.toHaveBeenCalled();
    });

    it.each(['automatic', 'required'] as const)('persists the ensured endpoint through the existing durable-push arm for %s delivery', async (webhookDelivery) => {
        const event = durablePushEligibleEvent();
        const params = durablePushSetupParams(event);
        const result = await configurePluginEventAutomationSetup({ ...params,
            dispatch: async () => ({ ok: true, result: { v: 1, sourceInstanceId: 'repository:42',
                sourceContractVersion: 3, sourceConfig: { repositoryId: '42' }, displayLabel: 'acme/widgets',
                observationOnly: { kind: 'observationOnly' }, webhookDelivery } }),
            // The endpoint Action is the remote boundary; its owner and admission remain real.
            ensureWebhookEndpoint: input => ensurePluginEventAutomationWebhookEndpoint({ ...input, executeAction: async () => ({
                webhookEndpointId: WEBHOOK_ENDPOINT_ID, revision: 1, publicUrl: 'https://home.example/webhook',
                readiness: 'providerConfirmationRequired', oneTimeGeneratedSecret: 'one-time-secret' }) }),
        });
        expect(result.kind).toBe('configured');
        if (result.kind !== 'configured') throw new Error('Expected configured observation source');
        expect(result.draft.draft.observation).toEqual({ kind: 'durablePush', webhookEndpointId: WEBHOOK_ENDPOINT_ID });
        expect(result.draft.draft.source.sourceConfig).toEqual({ repositoryId: '42' });
        const watcherOrigin = result.draft.resolveFreshWatcherOrigin();
        if (!watcherOrigin) throw new Error('Expected current monitoring origin');
        const trigger = buildPluginEventAutomationTriggerInput({ eligibleEvents: [event],
            draft: result.draft.draft, watcherOrigin: watcherOrigin.origin });
        expect(trigger?.observationTransport).toMatchObject({ kind: 'durablePush', webhookEndpointId: WEBHOOK_ENDPOINT_ID,
            endpointMaterializationRef: { machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID, pluginId: PLUGIN_ID },
            webhookRoutingSourceInstanceId: 'repository:42' });
        expect(result.webhookEndpoint?.oneTimeGeneratedSecret).toBe('one-time-secret');
    });
    it.each([
        ['automatic', 'checkpointedPull', 'durablePush'],
        ['disabled', 'durablePush', 'checkpointedPull'],
    ] as const)('lets a Watch change its delivery to %s from %s', async (webhookDelivery, previousTransport, expectedTransport) => {
        const event = durablePushEligibleEvent();
        const params = durablePushSetupParams(event);
        const executeAction = vi.fn(async () => ({ webhookEndpointId: WEBHOOK_ENDPOINT_ID, revision: 1,
            publicUrl: 'https://home.example/webhook', readiness: 'ready' }));
        const ensureWebhookEndpoint: typeof ensurePluginEventAutomationWebhookEndpoint = input =>
            ensurePluginEventAutomationWebhookEndpoint({ ...input, executeAction });
        const result = await configurePluginEventAutomationSetup({ ...params, observationTransport: previousTransport,
            dispatch: async () => ({ ok: true, result: { v: 1, sourceInstanceId: 'repository:42',
                sourceContractVersion: 3, sourceConfig: { repositoryId: '42' }, displayLabel: 'acme/widgets',
                observationOnly: { kind: 'observationOnly' }, webhookDelivery } }),
            ensureWebhookEndpoint,
        });
        expect(result).toMatchObject({ kind: 'configured', draft: { draft: { observation: { kind: expectedTransport } } } });
        expect(executeAction).toHaveBeenCalledTimes(webhookDelivery === 'automatic' ? 1 : 0);
    });

    it.each(['automatic', 'required'] as const)('settles an unavailable %s endpoint without claiming webhook readiness', async (webhookDelivery) => {
        const failureCause = { phase: 'plugin.webhook.endpoint.ensure', errorClass: 'AxiosError' as const, errorCode: 'not_found', httpStatus: 404 };
        const event = durablePushEligibleEvent();
        const params = durablePushSetupParams(event);
        const result = await configurePluginEventAutomationSetup({ ...params,
            dispatch: async () => ({ ok: true, result: { v: 1, sourceInstanceId: 'repository:42',
                sourceContractVersion: 3, sourceConfig: { repositoryId: '42' }, displayLabel: 'acme/widgets',
                observationOnly: { kind: 'observationOnly' }, webhookDelivery } }),
            ensureWebhookEndpoint: input => ensurePluginEventAutomationWebhookEndpoint({ ...input,
                executeAction: async () => requireActionSuccess({ ok: false, errorCode: 'not_found', error: 'not_found', failureCause }) }),
        });
        expect(result).toMatchObject(webhookDelivery === 'automatic'
            ? { kind: 'configured', webhookEndpoint: null, webhookEndpointUnavailable: true }
            : { kind: 'unavailable', code: 'webhook_endpoint_unavailable', failureCause });
    });
    it.each([[true, true], [true, false], [false, true], [false, false]])('seeds the declared deployment setup Action without inventing an unseeded account: %s/%s', async (knownAccount, knownMachine) => {
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/scm-github/src/manifest');
        const { GITHUB_CONNECTED_ACCOUNT_SERVICE } = await import('../../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts');
        const deploymentAccount = { ...ACCOUNT, service: GITHUB_CONNECTED_ACCOUNT_SERVICE };
        const admitted = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!admitted.ok) throw new Error('Invalid GitHub plugin manifest');
        const declaration = admitted.manifest.contributes.actions.find((action) => action.id === 'automation/setup-deployment-review-event-v1');
        expect(declaration).toBeDefined();
        const fixture = eligibleEvent();
        // The daemon boundary transports the real provider declaration. The
        // surrounding fixture retains an external plugin identity so selection
        // cannot rely on a built-in GitHub branch in the generic host.
        const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
            ...fixture,
            setupAction: { ...fixture.setupAction, inputSchema: declaration?.inputSchema,
                inputHints: normalizePluginActionInputHintsV2(declaration?.inputHints, declaration?.inputSchema) ?? null },
        });
        setupSchemas.set(event.setupAction.id, event.setupAction.inputSchema);
        // Two accounts to pick from: only a single one would come chosen.
        const base = { ...durablePushSetupParams(event), resolveConnectedAccountOptions: async () => ({ supported: true as const,
            result: { ok: true as const, options: [{ value: deploymentAccount, label: 'Work GitHub' },
                { value: { ...deploymentAccount, accountId: 'account-b' }, label: 'Other GitHub' }] } }) };
        const dispatch = vi.fn<PluginContributedActionDispatch>(async () => ({ ok: false, code: 'unavailable', reason: 'unavailable' } as const));
        let presentedInput: Readonly<Record<string, unknown>> | undefined;
        const intervalVisible: boolean[] = [];
        let machineFieldVisible: boolean | undefined;
        const present = vi.fn<NonNullable<typeof base.present>>(({ form }) => {
            presentedInput = form.getInput();
            machineFieldVisible = form.getFields().some(field => field.path === 'deploymentReview.monitoringMachineId');
            const hasInterval = () => form.getFields().some(field => field.path === 'deploymentReview.pollingIntervalMs');
            intervalVisible.push(hasInterval());
            form.replaceInput({ ...presentedInput, deploymentReview: { deliveryMode: 'webhook' } });
            intervalVisible.push(hasInterval());
            form.replaceInput({ ...presentedInput, deploymentReview: { deliveryMode: 'polling' } });
            intervalVisible.push(hasInterval());
            form.cancel();
        });
        const result = await configurePluginEventAutomationSetup({ ...base, observationTransport: 'checkpointedPull',
            initialSetupSeed: { eventRef: event.event.identity, ...(knownMachine ? { monitoringMachineId: MACHINE_ID } : {}),
                ...(knownAccount ? { connectedAccount: deploymentAccount } : {}), setupInput: { repository: 'acme/widgets',
                    ...(knownMachine ? { deploymentReview: { monitoringMachineId: MACHINE_ID } } : {}) } }, present, dispatch });
        expect(result.kind).toBe('cancelled');
        expect(presentedInput).toEqual({ repository: 'acme/widgets', ...(knownAccount ? { credentialRef: deploymentAccount } : {}),
            deploymentReview: { deliveryMode: 'automatic', ...(knownMachine ? { monitoringMachineId: MACHINE_ID } : {}) } });
        expect(intervalVisible).toEqual([true, false, true]);
        expect(machineFieldVisible).toBe(false);
        expect(present).toHaveBeenCalledTimes(1);
        expect(dispatch).not.toHaveBeenCalled();
    });

    it.each(['connectedAccount', 'native'] as const)('reopens the saved GitHub Watch with its repository, delivery and %s credential', async (credentialKind) => {
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/scm-github/src/manifest');
        const { GITHUB_AUTOMATION_EVENT_LOCAL_IDS } = await import('../../../../../../packages/plugins/scm-github/src/githubAutomationEvents');
        const admitted = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!admitted.ok) throw new Error('Invalid GitHub plugin manifest');
        const pluginId = GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId;
        const localId = GITHUB_AUTOMATION_EVENT_LOCAL_IDS.deploymentReview;
        const declared = admitted.manifest.contributes.events.find(candidate => candidate.id === localId);
        if (declared?.kind !== 'event' || !declared.automation) throw new Error('Expected the deployment Watch Event');
        const setupRef = declared.automation.source.setupActionRef;
        const action = admitted.manifest.contributes.actions.find(candidate => candidate.id === setupRef.localId);
        if (!action) throw new Error('Expected the deployment Watch setup Action');
        const fixture = durablePushEligibleEvent();
        const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
            ...fixture,
            event: { ...fixture.event, id: `${pluginId}/${localId}`, identity: { pluginId, localId }, automation: declared.automation },
            setupAction: { ...fixture.setupAction, id: `${pluginId}/${setupRef.localId}`, identity: setupRef,
                inputSchema: action.inputSchema, inputHints: normalizePluginActionInputHintsV2(action.inputHints, action.inputSchema) ?? null },
        });
        setupSchemas.set(event.setupAction.id, action.inputSchema);
        const account = { ...ACCOUNT, service: GITHUB_CONNECTED_ACCOUNT_SERVICE };
        const selection = { deliveryMode: 'polling', pollingIntervalMs: 135000 };
        let presentedInput: Readonly<Record<string, unknown>> | undefined;
        const result = await configurePluginEventAutomationSetup({ ...durablePushSetupParams(event),
            observationTransport: 'checkpointedPull',
            resolveExecutionOrigin: () => executionOrigin(MATERIALIZATION_ID, pluginId),
            resolveConnectedAccountOptions: async () => ({ supported: true,
                result: { ok: true, options: [{ value: account, label: 'Work GitHub' },
                    { value: GITHUB_CONNECTED_ACCOUNT_SERVICE, label: 'GitHub CLI', nativeServicePath: 'nativeService' }] } }),
            initialSource: { v: 1, sourceInstanceId: 'github:repository:42:deployment-review',
                sourceContractVersion: declared.automation.source.sourceContractVersion, displayLabel: 'acme/widgets',
                sourceConfig: { v: 1, repository: { v: 1, repositoryId: '42', owner: 'acme', name: 'widgets', nameWithOwner: 'acme/widgets' },
                    credentialRef: credentialKind === 'native' ? null : account,
                    deploymentReview: { ...selection, monitoringMachineId: MACHINE_ID } } },
            present: ({ form }) => { presentedInput = form.getInput(); form.cancel(); },
        });
        expect(result).toMatchObject({ kind: 'cancelled' });
        expect(presentedInput).toMatchObject({ repository: 'acme/widgets',
            credentialRef: credentialKind === 'native' ? GITHUB_CONNECTED_ACCOUNT_SERVICE : account });
        expect(presentedInput?.deploymentReview).toEqual(selection);
    });

    it.each([false, true])('rejects conflicting seeded accounts without opening or invoking setup (custom renderer: %s)', async (customRenderer) => {
        const event = customRenderer ? eligibleEventWithSetupSurface() : eligibleEvent();
        const base = durablePushSetupParams(event);
        const present = vi.fn<NonNullable<typeof base.present>>(({ form }) => form.cancel());
        const dispatch = vi.fn<PluginContributedActionDispatch>();
        const result = await configurePluginEventAutomationSetup({ ...base, observationTransport: 'checkpointedPull',
            initialSetupSeed: { eventRef: event.event.identity, monitoringMachineId: MACHINE_ID, connectedAccount: ACCOUNT,
                setupInput: { repository: 'acme/widgets', credentialRef: { ...ACCOUNT, accountId: 'other' } } }, present, dispatch });
        expect(result.kind).toBe('unavailable');
        expect(present).not.toHaveBeenCalled();
        expect(dispatch).not.toHaveBeenCalled();
    });
    it('keys equality on the exact optional renderer projection and execution origin', () => {
        const original = eligibleEventWithSetupSurface();
        const originalOrigin = original.setupSurface!.executionOrigin;
        if (!('materializationRef' in originalOrigin)) throw new Error('Expected a materialized setup fixture');
        const replacement = Object.freeze({
            ...original,
            setupSurface: Object.freeze({
                ...original.setupSurface!,
                projectionGeneration: original.setupSurface!.projectionGeneration + 1,
                selectedRenderer: Object.freeze({
                    ...original.setupSurface!.selectedRenderer,
                    identity: Object.freeze({
                        pluginId: PLUGIN_ID,
                        localId: 'setup/repository-picker-hosted',
                    }),
                }),
                executionOrigin: Object.freeze({
                    ...originalOrigin,
                    materializationRef: Object.freeze({
                        ...originalOrigin.materializationRef,
                        materializationId: 'github-materialization-b',
                    }),
                }),
            }),
        });

        expect(arePluginEventAutomationEligibleSetupPresentationsEqual(original, original)).toBe(true);
        expect(arePluginEventAutomationEligibleSetupPresentationsEqual(original, replacement)).toBe(false);
        expect(getPluginEventAutomationEligibleSetupPresentationKey(original))
            .not.toBe(getPluginEventAutomationEligibleSetupPresentationKey(replacement));
    });

    it.each(['new', 'seeded', 'saved', 'saved-seeded'] as const)('validates custom-surface input through the same setup Action form without opening generic fields (%s)', async (mode) => {
        const seeded = mode === 'seeded' || mode === 'saved-seeded';
        const saved = mode === 'saved' || mode === 'saved-seeded';
        const domainIntent = { domainId: 'public-domain', targetLinkId: 'serving-target' };
        const original = eligibleEventWithSetupSurface();
        const event = { ...original, setupAction: { ...original.setupAction, inputHints: {
            ...original.setupAction.inputHints,
            fields: original.setupAction.inputHints!.fields.map(field => field.path === 'repository'
                ? { ...field, defaultValue: 'default/repository' } : field),
        } } };
        const genericPresenter = vi.fn();
        const presentSetupSurface = vi.fn(async () => ({
            kind: 'completed' as const,
            input: {
                repository: 'happier-dev/happier',
                credentialRef: ACCOUNT,
            },
        }));
        const dispatch = vi.fn<PluginContributedActionDispatch>(async () => ({
            ok: true as const,
            result: {
                v: 1,
                sourceInstanceId: 'repository:42',
                sourceContractVersion: 3,
                sourceConfig: { repositoryId: '42' },
                displayLabel: 'acme/widgets',
            },
        }));

        await expect(configurePluginEventAutomationSetup({
            eligibleEvent: event,
            ...(saved ? { initialSource: { v: 1 as const, sourceInstanceId: 'repository:42',
                sourceContractVersion: 3, sourceConfig: { repositoryId: '42' }, displayLabel: 'acme/widgets' } } : {}),
            ...(seeded ? { initialSetupSeed: { eventRef: event.event.identity,
                connectedAccount: ACCOUNT, setupInput: { repository: 'initial/repository', domain: domainIntent } } } : {}),
            observationTransport: 'checkpointedPull',
            filter: null,
            maximumObservationAgeMs: null,
            accountLifetime: ACCOUNT_LIFETIME,
            resolveExecutionOrigin: () => executionOrigin(),
            loadCurrentProjection: async () => projectionInputs(event),
            resolveConnectedAccountOptions: vi.fn(async () => ({
                supported: true as const,
                result: { ok: true as const, options: [{ value: ACCOUNT, label: 'Work GitHub' }] },
            })),
            present: genericPresenter,
            presentSetupSurface,
            dispatch,
        })).resolves.toMatchObject({ kind: 'configured' });

        expect(genericPresenter).not.toHaveBeenCalled();
        expect(presentSetupSurface).toHaveBeenCalledWith(expect.objectContaining({
            eligibleEvent: event,
            accountLifetime: ACCOUNT_LIFETIME,
            launchInput: { observerMachineId: MACHINE_ID,
                ...(seeded ? { initialInput: { ...(saved ? { repositoryId: '42' } : {}),
                    repository: 'initial/repository', credentialRef: ACCOUNT, domain: domainIntent } }
                    : saved ? { initialInput: { repositoryId: '42' } } : {}) },
        }));
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            input: {
                repository: 'happier-dev/happier',
                credentialRef: ACCOUNT,
            },
            contributedAction: { machineId: MACHINE_ID, serverId: SERVER_ID },
        }));
        expect(dispatch.mock.calls[0]?.[0]?.resolveContributedAction?.({
            pluginId: PLUGIN_ID,
            localId: SETUP_ACTION_LOCAL_ID,
        })).toMatchObject({ occurrenceId: 'github-occurrence-a' });
    });

    it('rejects invalid or cancelled custom-surface input without dispatching the setup Action', async () => {
        const event = eligibleEventWithSetupSurface();
        const dispatch = vi.fn<PluginContributedActionDispatch>();
        const base = {
            eligibleEvent: event,
            observationTransport: 'checkpointedPull' as const,
            filter: null,
            maximumObservationAgeMs: null,
            accountLifetime: ACCOUNT_LIFETIME,
            resolveExecutionOrigin: () => executionOrigin(),
            loadCurrentProjection: async () => projectionInputs(event),
            resolveConnectedAccountOptions: vi.fn(async () => ({
                supported: true as const,
                result: { ok: true as const, options: [{ value: ACCOUNT, label: 'Work GitHub' }] },
            })),
            dispatch,
        };

        await expect(configurePluginEventAutomationSetup({
            ...base,
            presentSetupSurface: async () => ({ kind: 'completed', input: { repository: '' } }),
        })).resolves.toEqual({ kind: 'unavailable', reason: 'invalid_input', code: 'invalid_input' });
        await expect(configurePluginEventAutomationSetup({
            ...base,
            presentSetupSurface: async () => ({ kind: 'cancelled' }),
        })).resolves.toEqual({ kind: 'cancelled' });
        expect(dispatch).not.toHaveBeenCalled();
    });

    it('falls back to the canonical generic Action form when the optional renderer is unavailable', async () => {
        const available = eligibleEventWithSetupSurface();
        const event = Object.freeze({
            ...available,
            setupSurface: Object.freeze({
                ...available.setupSurface!,
                selectedRenderer: Object.freeze({
                    ...available.setupSurface!.selectedRenderer,
                    availability: Object.freeze({
                        state: 'fallback' as const,
                        reason: 'artifact_unavailable',
                        diagnostics: ['artifact_unavailable'],
                    }),
                }),
            }),
        });
        const presentSetupSurface = vi.fn();
        const dispatch = vi.fn<PluginContributedActionDispatch>(async () => ({
            ok: true as const,
            result: {
                v: 1,
                sourceInstanceId: 'repository:42',
                sourceContractVersion: 3,
                sourceConfig: { repositoryId: '42' },
                displayLabel: 'acme/widgets',
            },
        }));

        await expect(configurePluginEventAutomationSetup({
            eligibleEvent: event,
            observationTransport: 'checkpointedPull',
            filter: null,
            maximumObservationAgeMs: null,
            accountLifetime: ACCOUNT_LIFETIME,
            resolveExecutionOrigin: () => executionOrigin(),
            loadCurrentProjection: async () => projectionInputs(event),
            resolveConnectedAccountOptions: vi.fn(async () => ({
                supported: true as const,
                result: { ok: true as const, options: [{ value: ACCOUNT, label: 'Work GitHub' }] },
            })),
            presentSetupSurface,
            present: ({ form }) => {
                form.replaceInput({
                    repository: 'happier-dev/happier',
                    credentialRef: ACCOUNT,
                });
                void form.submit();
            },
            dispatch,
        })).resolves.toMatchObject({ kind: 'configured' });
        expect(presentSetupSurface).not.toHaveBeenCalled();
        expect(dispatch).toHaveBeenCalledOnce();
    });

    it('revalidates exact generation after custom-surface settlement before dispatch', async () => {
        const original = eligibleEventWithSetupSurface('github-generation-a');
        const replacement = eligibleEvent('github-generation-b');
        const loadCurrentProjection = vi.fn()
            .mockResolvedValueOnce(projectionInputs(original))
            .mockResolvedValueOnce(projectionInputs(replacement));
        const dispatch = vi.fn<PluginContributedActionDispatch>();

        await expect(configurePluginEventAutomationSetup({
            eligibleEvent: original,
            observationTransport: 'checkpointedPull',
            filter: null,
            maximumObservationAgeMs: null,
            accountLifetime: ACCOUNT_LIFETIME,
            resolveExecutionOrigin: () => executionOrigin(),
            loadCurrentProjection,
            resolveConnectedAccountOptions: vi.fn(async () => ({
                supported: true as const,
                result: { ok: true as const, options: [{ value: ACCOUNT, label: 'Work GitHub' }] },
            })),
            presentSetupSurface: async () => ({
                kind: 'completed',
                input: { repository: 'happier-dev/happier', credentialRef: ACCOUNT },
            }),
            dispatch,
        })).resolves.toEqual({ kind: 'stale', reason: 'event_retired' });
        expect(dispatch).not.toHaveBeenCalled();
    });

    it('retires a custom settlement when the exact projected setup renderer is replaced', async () => {
        const original = eligibleEventWithSetupSurface();
        const replacement = Object.freeze({
            ...original,
            setupSurface: Object.freeze({
                ...original.setupSurface!,
                projectionGeneration: GENERATION + 1,
                selectedRenderer: Object.freeze({
                    ...original.setupSurface!.selectedRenderer,
                    identity: Object.freeze({
                        pluginId: PLUGIN_ID,
                        localId: 'setup/repository-picker-replacement',
                    }),
                }),
            }),
        });
        const loadCurrentProjection = vi.fn()
            .mockResolvedValueOnce(projectionInputs(original))
            .mockResolvedValueOnce(projectionInputs(replacement));
        const dispatch = vi.fn<PluginContributedActionDispatch>();

        await expect(configurePluginEventAutomationSetup({
            eligibleEvent: original,
            observationTransport: 'checkpointedPull',
            filter: null,
            maximumObservationAgeMs: null,
            accountLifetime: ACCOUNT_LIFETIME,
            resolveExecutionOrigin: () => executionOrigin(),
            loadCurrentProjection,
            resolveConnectedAccountOptions: vi.fn(async () => ({
                supported: true as const,
                result: { ok: true as const, options: [{ value: ACCOUNT, label: 'Work GitHub' }] },
            })),
            presentSetupSurface: async () => ({
                kind: 'completed',
                input: { repository: 'happier-dev/happier', credentialRef: ACCOUNT },
            }),
            dispatch,
        })).resolves.toEqual({ kind: 'stale', reason: 'event_retired' });
        expect(dispatch).not.toHaveBeenCalled();
    });

    it('uses the exact Event setup Action form, restores the selected Account, and dispatches with its immutable generation', async () => {
        const event = eligibleEvent();
        const loadCurrentProjection = vi.fn(async () => projectionInputs(event));
        const dispatch = vi.fn<PluginContributedActionDispatch>(async () => ({
            ok: true as const,
            result: {
                v: 1,
                sourceInstanceId: 'repository:42',
                sourceContractVersion: 3,
                sourceConfig: { repositoryId: '42' },
                displayLabel: 'acme/widgets',
            },
        }));
        let formSubmit: Promise<unknown> | null = null;

        let selectedOrigin = executionOrigin();
        const result = await configurePluginEventAutomationSetup({
            eligibleEvent: event,
            observationTransport: 'checkpointedPull',
            filter: null,
            maximumObservationAgeMs: null,
            accountLifetime: ACCOUNT_LIFETIME,
            resolveExecutionOrigin: () => selectedOrigin,
            loadCurrentProjection,
            resolveConnectedAccountOptions: vi.fn(async () => ({
                supported: true as const,
                result: { ok: true as const, options: [{ value: ACCOUNT, label: 'Work GitHub' }] },
            })),
            present: ({ form }) => {
                form.replaceInput({
                    repository: 'happier-dev/happier',
                    credentialRef: ACCOUNT,
                });
                formSubmit = form.submit();
            },
            dispatch,
        });

        await expect(formSubmit).resolves.toMatchObject({
            kind: 'settled',
            outcome: { ok: true },
        });
        expect(result).toMatchObject({
            kind: 'configured',
            draft: {
                draft: {
                    eventRef: { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID },
                    setupActionRef: { pluginId: PLUGIN_ID, localId: SETUP_ACTION_LOCAL_ID },
                    source: {
                        sourceInstanceId: 'repository:42',
                        sourceConfig: { repositoryId: '42' },
                    },
                },
            },
        });
        expect(loadCurrentProjection).toHaveBeenNthCalledWith(1, {
            machineId: MACHINE_ID,
            serverId: SERVER_ID,
        });
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            action: { pluginId: PLUGIN_ID, localId: SETUP_ACTION_LOCAL_ID },
            input: {
                repository: 'happier-dev/happier',
                credentialRef: ACCOUNT,
            },
            contributedAction: {
                machineId: MACHINE_ID,
                serverId: SERVER_ID,
            },
        }));
        const dispatched = dispatch.mock.calls[0]?.[0];
        expect(dispatched).not.toHaveProperty('targetedOperation');
        expect(dispatched).not.toHaveProperty('callerPluginId');
        expect(dispatched?.resolveContributedAction?.({
            pluginId: PLUGIN_ID,
            localId: SETUP_ACTION_LOCAL_ID,
        })).toMatchObject({
            occurrenceId: 'github-occurrence-a',
            execution: { target: 'daemon' },
        });

        if (result.kind !== 'configured') throw new Error('expected configured Event setup');
        selectedOrigin = executionOrigin('github-materialization-b');
        expect(result).toMatchObject({
            trigger: {
                observationTransport: {
                    kind: 'checkpointedPull',
                    watcherMaterializationRef: { materializationId: 'github-materialization-a' },
                },
            },
        });
        const changedWatcherOrigin = result.draft.resolveFreshWatcherOrigin();
        expect(changedWatcherOrigin).not.toBeNull();
        if (!changedWatcherOrigin) throw new Error('expected current watcher origin');
        expect(buildPluginEventAutomationTriggerInput({
            eligibleEvents: [event],
            draft: result.draft.draft,
            watcherOrigin: changedWatcherOrigin.origin,
        })).toBeNull();
    });

    it('preserves cancellation when the exact Event setup form is cancelled', async () => {
        const event = eligibleEvent();
        const dispatch = vi.fn<PluginContributedActionDispatch>();

        await expect(configurePluginEventAutomationSetup({
            eligibleEvent: event,
            observationTransport: 'checkpointedPull',
            filter: null,
            maximumObservationAgeMs: null,
            accountLifetime: ACCOUNT_LIFETIME,
            resolveExecutionOrigin: () => executionOrigin(),
            loadCurrentProjection: async () => projectionInputs(event),
            resolveConnectedAccountOptions: vi.fn(async () => ({
                supported: true as const,
                result: { ok: true as const, options: [{ value: ACCOUNT, label: 'Work GitHub' }] },
            })),
            present: ({ form }) => form.cancel(),
            dispatch,
        })).resolves.toEqual({ kind: 'cancelled' });

        expect(dispatch).not.toHaveBeenCalled();
    });

    it('rejects a fresh origin for another plugin before it opens the Event setup form', async () => {
        const event = eligibleEvent();
        const loadCurrentProjection = vi.fn(async () => projectionInputs(event));
        const dispatch = vi.fn<PluginContributedActionDispatch>(async () => ({
            ok: true as const,
            result: {
                v: 1,
                sourceInstanceId: 'repository:42',
                sourceContractVersion: 3,
                sourceConfig: { repositoryId: '42' },
                displayLabel: 'acme/widgets',
            },
        }));
        const present = vi.fn(({ form }: Parameters<NonNullable<Parameters<typeof configurePluginEventAutomationSetup>[0]['present']>>[0]) => {
            form.replaceInput({
                repository: 'happier-dev/happier',
                credentialRef: ACCOUNT,
            });
            void form.submit();
        });

        const result = await configurePluginEventAutomationSetup({
            eligibleEvent: event,
            observationTransport: 'checkpointedPull',
            filter: null,
            maximumObservationAgeMs: null,
            accountLifetime: ACCOUNT_LIFETIME,
            resolveExecutionOrigin: () => executionOrigin('calendar-materialization-a', 'acme.calendar'),
            loadCurrentProjection,
            resolveConnectedAccountOptions: vi.fn(async () => ({
                supported: true as const,
                result: { ok: true as const, options: [{ value: ACCOUNT, label: 'Work GitHub' }] },
            })),
            present,
            dispatch,
        });

        expect(result).toEqual({ kind: 'unavailable' });
        expect(loadCurrentProjection).not.toHaveBeenCalled();
        expect(present).not.toHaveBeenCalled();
        expect(dispatch).not.toHaveBeenCalled();
    });

    it('fails stale without invoking a replacement Action when the same setup local id changes generation during input selection', async () => {
        const original = eligibleEvent('github-generation-a');
        const replacement = eligibleEvent('github-generation-b');
        const loadCurrentProjection = vi.fn()
            .mockResolvedValueOnce(projectionInputs(original))
            .mockResolvedValueOnce(projectionInputs(replacement));
        const dispatch = vi.fn(async () => ({
            ok: true as const,
            result: {
                v: 1,
                sourceInstanceId: 'repository:42',
                sourceContractVersion: 3,
                sourceConfig: { repositoryId: '42' },
                displayLabel: 'acme/widgets',
            },
        }));

        const result = await configurePluginEventAutomationSetup({
            eligibleEvent: original,
            observationTransport: 'checkpointedPull',
            filter: null,
            maximumObservationAgeMs: null,
            accountLifetime: ACCOUNT_LIFETIME,
            resolveExecutionOrigin: () => executionOrigin(),
            loadCurrentProjection,
            resolveConnectedAccountOptions: vi.fn(async () => ({
                supported: true as const,
                result: { ok: true as const, options: [{ value: ACCOUNT, label: 'Work GitHub' }] },
            })),
            present: ({ form }) => {
                form.replaceInput({
                    repository: 'happier-dev/happier',
                    credentialRef: ACCOUNT,
                });
                void form.submit();
            },
            dispatch,
        });

        expect(result).toEqual({ kind: 'stale', reason: 'event_retired' });
        expect(dispatch).not.toHaveBeenCalled();
    });

    it('retires the exact setup form before reloading current Event facts', async () => {
        const event = eligibleEvent();
        let loadCount = 0;
        let postSelectionSubmission: unknown = null;
        let selectionForm: Parameters<NonNullable<Parameters<typeof configurePluginEventAutomationSetup>[0]['present']>>[0]['form'] | null = null;

        const result = await configurePluginEventAutomationSetup({
            eligibleEvent: event,
            observationTransport: 'checkpointedPull',
            filter: null,
            maximumObservationAgeMs: null,
            accountLifetime: ACCOUNT_LIFETIME,
            resolveExecutionOrigin: () => executionOrigin(),
            loadCurrentProjection: async () => {
                loadCount += 1;
                if (loadCount === 2) {
                    if (!selectionForm) throw new Error('expected an open selection form');
                    postSelectionSubmission = await selectionForm.submit();
                }
                return projectionInputs(event);
            },
            resolveConnectedAccountOptions: vi.fn(async () => ({
                supported: true as const,
                result: { ok: true as const, options: [{ value: ACCOUNT, label: 'Work GitHub' }] },
            })),
            present: ({ form }) => {
                selectionForm = form;
                form.replaceInput({
                    repository: 'happier-dev/happier',
                    credentialRef: ACCOUNT,
                });
                void form.submit();
            },
            dispatch: vi.fn(async () => ({
                ok: true as const,
                result: {
                    v: 1,
                    sourceInstanceId: 'repository:42',
                    sourceContractVersion: 3,
                    sourceConfig: { repositoryId: '42' },
                    displayLabel: 'acme/widgets',
                },
            })),
        });

        expect(result).toMatchObject({ kind: 'configured' });
        expect(postSelectionSubmission).toEqual({ kind: 'stale', reason: 'action_retired' });
    });

    it('preserves the dispatch refusal when the watcher origin changes after revalidation', async () => {
        const event = eligibleEvent();
        let selectedOrigin = executionOrigin();
        const dispatch = vi.fn(async (input: Parameters<NonNullable<Parameters<typeof configurePluginEventAutomationSetup>[0]['dispatch']>>[0]) => {
            selectedOrigin = executionOrigin('github-materialization-b');
            return input.isCurrent?.()
                ? {
                    ok: true as const,
                    result: {
                        v: 1,
                        sourceInstanceId: 'repository:42',
                        sourceContractVersion: 3,
                        sourceConfig: { repositoryId: '42' },
                        displayLabel: 'acme/widgets',
                    },
                }
                : {
                    ok: false as const,
                    code: 'stale_surface' as const,
                    reason: 'watcher_origin_retired',
                    retryable: false,
                    remediation: {
                        kind: 'openSettings' as const,
                        path: '/settings/plugins/happier.channels/connections',
                    },
                };
        });

        const result = await configurePluginEventAutomationSetup({
            eligibleEvent: event,
            observationTransport: 'checkpointedPull',
            filter: null,
            maximumObservationAgeMs: null,
            accountLifetime: ACCOUNT_LIFETIME,
            resolveExecutionOrigin: () => selectedOrigin,
            loadCurrentProjection: async () => projectionInputs(event),
            resolveConnectedAccountOptions: vi.fn(async () => ({
                supported: true as const,
                result: { ok: true as const, options: [{ value: ACCOUNT, label: 'Work GitHub' }] },
            })),
            present: ({ form }) => {
                form.replaceInput({
                    repository: 'happier-dev/happier',
                    credentialRef: ACCOUNT,
                });
                void form.submit();
            },
            dispatch,
        });

        expect(dispatch).toHaveBeenCalledTimes(1);
        expect(result).toEqual({
            kind: 'unavailable',
            code: 'stale_surface',
            reason: 'watcher_origin_retired',
            requestId: dispatch.mock.calls[0]![0].actionRequestId,
            retryable: false,
            remediation: {
                kind: 'openSettings',
                path: '/settings/plugins/happier.channels/connections',
            },
        });
    });

    it('ensures the Account webhook endpoint and writes the durable-push arm the user can complete', async () => {
        const event = durablePushEligibleEvent();
        const ensureWebhookEndpoint = vi.fn(async () => ({
            kind: 'available' as const,
            endpoint: Object.freeze({
                webhookEndpointId: WEBHOOK_ENDPOINT_ID,
                publicUrl: 'https://happier.example/v1/plugins/webhooks/wh_route_abc',
                readiness: 'providerConfirmationRequired' as const,
                oneTimeGeneratedSecret: 'whsec-visible-once',
            }),
        }));
        const result = await configurePluginEventAutomationSetup({
            ...durablePushSetupParams(event),
            observationTransport: 'durablePush',
            ensureWebhookEndpoint,
        });

        expect(result).toMatchObject({
            kind: 'configured',
            webhookEndpoint: {
                publicUrl: 'https://happier.example/v1/plugins/webhooks/wh_route_abc',
                oneTimeGeneratedSecret: 'whsec-visible-once',
            },
        });
        if (result.kind !== 'configured') throw new Error('expected configured Event setup');
        // The endpoint is keyed on the source instance the setup Action just
        // returned, not on anything the composer chose before dispatch.
        expect(ensureWebhookEndpoint).toHaveBeenCalledWith(expect.objectContaining({
            sourceInstanceId: 'repository:42',
        }));

        const watcherOrigin = result.draft.resolveFreshWatcherOrigin();
        if (!watcherOrigin) throw new Error('expected current watcher origin');
        const trigger = buildPluginEventAutomationTriggerInput({
            eligibleEvents: [event],
            draft: result.draft.draft,
            watcherOrigin: watcherOrigin.origin,
        });
        expect(trigger?.observationTransport).toEqual({
            kind: 'durablePush',
            webhookEndpointId: WEBHOOK_ENDPOINT_ID,
            endpointMaterializationRef: {
                machineId: MACHINE_ID,
                materializationId: MATERIALIZATION_ID,
                pluginId: PLUGIN_ID,
            },
            webhookRoutingSourceInstanceId: 'repository:42',
            setup: { kind: 'accountEndpointV1', credential: 'serverGenerated' },
        });
    });

    it('preserves a socket-only Event selection through setup into the authored trigger', async () => {
        const event = socketEligibleEvent();
        const result = await configurePluginEventAutomationSetup({
            ...durablePushSetupParams(event),
            observationTransport: 'socket',
        });

        expect(result.kind).toBe('configured');
        if (result.kind !== 'configured') throw new Error('expected configured Event setup');
        const watcherOrigin = result.draft.resolveFreshWatcherOrigin();
        if (!watcherOrigin) throw new Error('expected current watcher origin');
        expect(buildPluginEventAutomationTriggerInput({
            eligibleEvents: [event],
            draft: result.draft.draft,
            watcherOrigin: watcherOrigin.origin,
        })?.observationTransport).toEqual({
            kind: 'socket',
            watcherMaterializationRef: {
                machineId: MACHINE_ID,
                materializationId: MATERIALIZATION_ID,
                pluginId: PLUGIN_ID,
            },
        });
    });

    it('does not author a durable-push trigger when the endpoint could not be ensured', async () => {
        const event = durablePushEligibleEvent();
        const result = await configurePluginEventAutomationSetup({
            ...durablePushSetupParams(event),
            observationTransport: 'durablePush',
            ensureWebhookEndpoint: vi.fn(async () => ({ kind: 'unavailable' as const })),
        });

        expect(result).toMatchObject({ kind: 'unavailable', code: 'webhook_endpoint_unavailable' });
    });
});
