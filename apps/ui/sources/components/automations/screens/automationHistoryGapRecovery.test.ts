import * as React from 'react';
import { t } from '@/text';
import { AUTOMATION_SOURCE_STATUS_CHANGE_ENTITY_ID } from '@happier-dev/protocol/changes';
import { ActionInvokeInputSchema, type ActionInvokeInput } from '@happier-dev/protocol/actions/actionInvokeInput';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/invokeActionIdV1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    AutomationSourceSelectorIdV1Schema} from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import {
    AutomationTriggerIdSchema} from '@happier-dev/protocol/automations/automationTriggerIdentity';
import {
    AutomationDefinitionDetailSchema,
    AutomationDefinitionListItemSchema,
    AutomationDefinitionListResponseSchema,
    type AutomationDefinitionListItem} from '@happier-dev/protocol/automations/automationApiV3';
import {
    DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema,
    DaemonContributionRegistryProjectionDescribeResponseSchema,
    DaemonPluginActionSchemasReadRequestSchema,
    DaemonPluginActionSchemasReadResponseSchema,
    DaemonPluginStructuredMessageActionExecuteResponseSchema,
    type DaemonContributionRegistryProjectionAutomationEligibleEventV1,
    type DaemonPluginStructuredMessageActionExecuteResponse,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import {
    PluginAvailabilityActionHttpPathsV1,
    PluginAvailabilityIntentReadActionOutputV1Schema,
    PluginAvailabilityIntentsListActionOutputV1Schema,
    PluginAvailabilityMaterializationsReadActionOutputV1Schema} from '@happier-dev/protocol/plugins/availability/actions';
import {
    PluginEventAutomationHistoryGapResetActionInputV1JsonSchema} from '@happier-dev/protocol/automations/event-history-gap-reset-action';
import {
    PluginMachineMaterializationV1Schema} from '@happier-dev/protocol/plugins/availability/v1';
import {
    type AutomationEventSourceStatusV1} from '@happier-dev/protocol/automations/automationEventSourceStatusV1';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

import type { DaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import type { FreshPluginMachineExecutionOriginV1 } from '@/sync/domains/machines/administration/usePluginExecutionOriginSelection';
import { resolveFreshPluginMachineExecutionOrigin } from '@/sync/domains/machines/administration/usePluginExecutionOriginSelection';
import { composePluginMachineExecutionOriginV1 } from '@/sync/domains/machines/administration/pluginExecutionOrigin';
import { publishCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import type { PluginMachineSourceExecutionOriginCandidateV1 } from '@/sync/domains/machines/administration/pluginExecutionOrigin';
import { applyPluginAccountAvailabilityProjectionRefresh, clearPluginAccountAvailabilityProjection, readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { createActivePluginAccountAvailabilityProjectionHydrator } from '@/sync/api/plugins/availability/pluginAvailabilityProjection';
import { clearDaemonMergedProjectionCacheForTests, loadDaemonMergedProjectionInputs, readCachedDaemonMergedProjectionCacheEntry } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { resetMachineProjectionReadsForTests } from '@/sync/ops/machineContributionRegistryProjection';
import { act, createDeferred, pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { captureActiveServerAccountScopeLifetime, type ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import {
    type AutomationDefinition,
    isPluginEventAutomationTrigger,
    type PluginEventAutomationTrigger,
} from '@/sync/domains/automations/automationTypes';

import { installAutomationScreensCommonModuleMocks } from './automationScreensTestHelpers';

import {
    readAutomationHistoryGapRecoveryStatus,
    readAutomationHistoryGapRecoveryEligibleEvent,
    recoverAutomationHistoryGap,
} from './automationHistoryGapRecovery';

const AUTOMATION_ID = 'automation-a';
const TRIGGER_ID = AutomationTriggerIdSchema.parse('trigger-event-a');
const TRIGGER_REVISION = 4;
const OTHER_TRIGGER_ID = AutomationTriggerIdSchema.parse('trigger-event-b');
const PLUGIN_ID = 'acme.github';
const EVENT_LOCAL_ID = 'events/repository';
const SOURCE_SELECTOR_ID = AutomationSourceSelectorIdV1Schema.parse('11111111-1111-4111-8111-111111111111');
const ACTION_LOCAL_ID = 'automations/reset-history-gap';
const MACHINE_ID = 'watcher-machine';
const SERVER_URL = 'https://history-gap.test';
const ACCOUNT_ID = 'account-a';
let SERVER_ID: string;
const SERVER_IDENTITY_ID = 'srv_account_a';
const MATERIALIZATION_ID = 'github-materialization';
const GENERATION = 17;

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
let ACCOUNT_LIFETIME: ActiveServerAccountScopeLifetime;
let rpcEvent: DaemonContributionRegistryProjectionAutomationEligibleEventV1;
let rpcProjection: ReturnType<typeof projectionResponse>;
let actionResult: DaemonPluginStructuredMessageActionExecuteResponse;
let automationAfterAction: AutomationDefinitionListItem | undefined;
const actionRequests: ActionInvokeInput[] = [];
let restoreActionLoader: (() => void) | null = null;
const AUTOMATIONS_PATH = '/v3/automations?limit=100';
const DEFINITION_PATH = `/v3/automations/${AUTOMATION_ID}`;
const WORKFLOW_HISTORY_PATH = '/v3/automations/runs/workflow-storage';

installAutomationScreensCommonModuleMocks({
    storage: async (importOriginal) => await importOriginal(),
    text: {
        translate: (key: string) => ({
            'settingsPlugins.eventAutomationComposer.historyGapRecoveryTitle': 'History gap needs attention',
            'settingsPlugins.eventAutomationComposer.historyGapRecoverySubtitle': 'Reset the source baseline to resume observing new Events.',
            'settingsPlugins.eventAutomationComposer.historyGapRecoveryUnavailable': 'The source recovery action is not available on its current watcher.',
            'settingsPlugins.eventAutomationComposer.historyGapRecoveryFailureTitle': 'Source recovery needs another try',
            'settingsPlugins.eventAutomationComposer.historyGapRecoveryFailureBody': 'The recovery was not confirmed. The source still needs attention.',
            'common.retry': 'Retry',
        }[key] ?? key),
    },
});

// Only the external Socket.IO ACK is substituted. Account admission, codecs,
// exact Action selection, policy, and the contributed-action dispatcher stay real.
const rpcRequests = installSessionActionRpcBoundary((request) => {
    const prefix = `${MACHINE_ID}:`;
    if (!request.method.startsWith(prefix)) throw new Error('History recovery RPC reached a different Machine');
    const method = request.method.slice(prefix.length);
    if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return rpcProjection;
    if (method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
        const input = DaemonPluginActionSchemasReadRequestSchema.parse(request.params);
        const action = [rpcEvent.setupAction, rpcEvent.historyGapResetAction]
            .find((candidate) => candidate?.id === input.qualifiedActionId);
        return DaemonPluginActionSchemasReadResponseSchema.parse(action
            ? { ok: true, inputSchema: action.inputSchema }
            : { ok: false, code: 'plugin_action_schemas_unavailable' });
    }
    if (method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
        throw new Error('History recovery must use the admitted Account Action HTTP boundary');
    }
    throw new Error(`Unexpected history recovery RPC: ${method}`);
});

function eventSourceStatus(
    input: Partial<AutomationEventSourceStatusV1> = {},
): AutomationEventSourceStatusV1 {
    return {
        automationId: AUTOMATION_ID,
        triggerId: TRIGGER_ID,
        triggerRevision: TRIGGER_REVISION,
        eventRef: { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID },
        sourceSelectorId: SOURCE_SELECTOR_ID,
        reporterMaterializationRef: {
            machineId: MACHINE_ID,
            materializationId: MATERIALIZATION_ID,
            pluginId: PLUGIN_ID,
        },
        reporterSourceCustody: { kind: 'managed', immutableGenerationId: 'github-occurrence-a', installSource: 'archive' },
        state: 'attention',
        code: 'historyGap',
        lastObservedAt: 10,
        lastDispositionAt: 10,
        nextRetryAt: null,
        observedCount: 0,
        admittedCount: 0,
        skippedCount: 0,
        revision: 4,
        ...input,
    };
}

function eventTrigger(
    input: Partial<PluginEventAutomationTrigger> = {},
): PluginEventAutomationTrigger {
    const id = input.id ?? TRIGGER_ID;
    const revision = input.revision ?? TRIGGER_REVISION;
    const sourceSelectorId = input.sourceSelectorId ?? SOURCE_SELECTOR_ID;
    return {
        id,
        revision,
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
        kind: 'pluginEvent',
        eventRef: { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID },
        sourceSelectorId,
        sourceContractVersion: 1,
        observation: { kind: 'checkpointedPull', watcher: null },
        sourceStatus: eventSourceStatus({
            triggerId: id,
            triggerRevision: revision,
            sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(sourceSelectorId),
        }),
        sourceCatalogStatus: null,
        ...input,
    };
}

function automation(input: Partial<AutomationDefinitionListItem> = {}): AutomationDefinitionListItem {
    const parsed = AutomationDefinitionListItemSchema.parse({
        id: AUTOMATION_ID,
        name: 'Repository triage',
        description: null,
        enabled: true,
        targetType: 'newSession',
        existingSessionId: null,
        templateVersion: 3,
        lastRunAt: null,
        createdAt: 1,
        updatedAt: 1,
        assignments: [],
        triggers: [eventTrigger()],
        ...input,
    });
    return parsed;
}

function automationForScreen(
    input: Partial<AutomationDefinitionListItem> = {},
): AutomationDefinition {
    const summary = automation(input);
    return {
        ...summary,
        detail: { kind: 'unloaded', templateVersion: summary.templateVersion },
        linkedExistingSessionId: null,
    };
}

function readEventTrigger(
    value: AutomationDefinitionListItem,
    triggerId = TRIGGER_ID,
): PluginEventAutomationTrigger {
    const trigger = value.triggers.find((candidate) => candidate.id === triggerId);
    if (!isPluginEventAutomationTrigger(trigger)) throw new Error(`expected plugin Event trigger ${triggerId}`);
    return trigger;
}

function eligibleEvent(
    occurrenceId = 'github-occurrence-a',
    transport: 'checkpointedPull' | 'socket' = 'checkpointedPull',
): DaemonContributionRegistryProjectionAutomationEligibleEventV1 {
    return DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
        event: {
            id: `${PLUGIN_ID}/${EVENT_LOCAL_ID}`,
            identity: { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID },
            occurrenceId,
            sourceCustody: { kind: 'managed', immutableGenerationId: occurrenceId, installSource: 'archive' },
            title: 'Repository updates',
            description: null,
            automation: {
                v: 1,
                eligible: true,
                source: {
                    sourceContractVersion: 1,
                    supportedObservationTransports: [transport],
                    sourceConfigSchema: { type: 'object', additionalProperties: false },
                    setupActionRef: { pluginId: PLUGIN_ID, localId: 'automations/setup' },
                    historyGapResetActionRef: { pluginId: PLUGIN_ID, localId: ACTION_LOCAL_ID },
                },
            },
        },
        setupAction: {
            id: `${PLUGIN_ID}/automations/setup`,
            identity: { pluginId: PLUGIN_ID, localId: 'automations/setup' },
            occurrenceId,
            title: 'Configure source',
            description: null,
            inputSchema: { type: 'object', additionalProperties: false },
            inputHints: null,
        },
        historyGapResetAction: {
            id: `${PLUGIN_ID}/${ACTION_LOCAL_ID}`,
            identity: { pluginId: PLUGIN_ID, localId: ACTION_LOCAL_ID },
            occurrenceId,
            title: 'Reset source baseline',
            description: null,
            inputSchema: PluginEventAutomationHistoryGapResetActionInputV1JsonSchema,
            inputHints: null,
        },
    });
}

function projectionResponse(
    event: DaemonContributionRegistryProjectionAutomationEligibleEventV1,
) {
    const action = event.historyGapResetAction;
    if (!action) throw new Error('expected recovery Action');
    return DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
        protocolVersion: 1,
        projection: {
            v: 2,
            generation: GENERATION,
            installedPackagesById: { [PLUGIN_ID]: {
                id: PLUGIN_ID, displayName: 'Acme GitHub', version: '1.0.0', enabled: true,
                source: { kind: 'archive', locator: `sha256:${'a'.repeat(64)}` },
                immutableGenerationId: event.event.occurrenceId,
                occurrenceId: event.event.occurrenceId, sourceCustody: event.event.sourceCustody,
                executionOrigin: event.observationBinding?.executionOrigin ?? { serverIdentityId: SERVER_IDENTITY_ID,
                    materializationRef: { machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID, pluginId: PLUGIN_ID } },
            } },
            agentsById: {},
            actionsById: {
                [`${PLUGIN_ID}/${action.identity.localId}`]: {
                    id: action.identity.localId,
                    pluginId: PLUGIN_ID,
                    occurrenceId: action.occurrenceId,
                    title: action.title,
                    ...(action.inputHints ? { inputHints: action.inputHints } : {}),
                    scopes: ['settings'],
                    surfaces: ['ui', 'plugin'],
                    execution: { target: 'daemon' },
                    executionOrigin: event.observationBinding?.executionOrigin ?? { serverIdentityId: SERVER_IDENTITY_ID,
                        materializationRef: { machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID, pluginId: PLUGIN_ID } },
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
    });
}

async function projectionInputs(event: DaemonContributionRegistryProjectionAutomationEligibleEventV1): Promise<DaemonMergedProjectionInputs | null> {
    rpcEvent = event;
    rpcProjection = projectionResponse(event);
    return await loadDaemonMergedProjectionInputs({ sections: 'complete', machineId: MACHINE_ID, serverId: SERVER_ID, staleMs: 0 });
}

function materialization() {
    return PluginMachineMaterializationV1Schema.parse({
        serverIdentityId: SERVER_IDENTITY_ID,
        machineId: MACHINE_ID,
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

function executionOrigin(): FreshPluginMachineExecutionOriginV1 | null {
    const reader = readPluginAccountAvailability(ACCOUNT_LIFETIME.scope);
    return resolveFreshPluginMachineExecutionOrigin({ pluginId: PLUGIN_ID,
        origin: composePluginMachineExecutionOriginV1(materialization()), reader, classifyRelease: reader.classifyRelease });
}

await loadSyncSingletonForTests();
await import('./AutomationHistoryGapRecoveryAction');
const { sync } = await import('@/sync/sync');

async function rereadAutomationStatus() {
    await sync.refreshAutomations();
}

function answerDefinition(definition: AutomationDefinitionListItem) {
    const trigger = readEventTrigger(definition);
    const triggerDefinitionEnvelope = JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, automationId: definition.id, triggerId: trigger.id, triggerRevision: trigger.revision,
            triggerKind: trigger.kind, eventRef: trigger.eventRef, sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(trigger.sourceSelectorId) },
        definition: { v: 1, sourceInstanceId: 'repository:42', sourceConfig: { repositoryId: '42' },
            displayLabel: 'acme/widgets', filter: null, maximumObservationAgeMs: null },
    }));
    home.answer(SERVER_ID, DEFINITION_PATH, { body: AutomationDefinitionDetailSchema.parse({
        ...definition,
        executionRecipe: { v: 1, templateVersion: definition.templateVersion,
            template: { t: 'plain', v: { v: 1, prompt: 'Review repository activity' } },
            target: { kind: 'newSession', spawn: {
                executionTarget: { serverId: SERVER_ID, machineId: MACHINE_ID },
                directory: { kind: 'path', path: '/workspace' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            } }, triggerEvidence: null },
        triggers: [{ ...trigger, triggerDefinitionEnvelope,
            payloadSchema: { type: 'object', additionalProperties: false, properties: { title: { type: 'string', default: 'Example issue' } } },
        }],
    }) });
}

async function renderTriggerHistory(accountLifetime = ACCOUNT_LIFETIME) {
    const { WorkflowTriggerRunHistory } = await import('@/components/workflows/triggers/WorkflowTriggerRunHistory');
    home.answer(SERVER_ID, `POST ${WORKFLOW_HISTORY_PATH}`, {
        body: { runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {}, triggerDispositions: [] },
    });
    return await renderScreen(React.createElement(WorkflowTriggerRunHistory, {
        automationId: AUTOMATION_ID, triggerId: TRIGGER_ID, accountLifetime,
    }));
}

beforeEach(async () => {
    await home.reset();
    await loadSyncSingletonForTests();
    restoreActionLoader = await installRealActionExecutorModuleLoader();
    clearDaemonMergedProjectionCacheForTests();
    resetMachineProjectionReadsForTests();
    rpcEvent = eligibleEvent();
    rpcProjection = projectionResponse(rpcEvent);
    actionResult = { ok: true, result: { kind: 'baselined' } };
    automationAfterAction = undefined;
    actionRequests.length = 0;
    rpcRequests.length = 0;
});

function answerWatcherHome(serverId: string) {
    const machine = createPlainMachineRowFixture({ id: MACHINE_ID, accountId: ACCOUNT_ID });
    home.answer(serverId, '/v1/machines', { body: [machine] });
    // Account-qualified daemon reads admit transport from the Home's exact
    // Machine row; the display census alone does not authorize that RPC.
    home.answer(serverId, `GET /v1/machines/${MACHINE_ID}`, { body: { machine } });
    home.answer(serverId, '/v3/automations', { body: AutomationDefinitionListResponseSchema.parse({ automations: [automation()], nextCursor: null }) });
    const installed = materialization();
    const intentRead = PluginAvailabilityIntentReadActionOutputV1Schema.parse({
        availabilityCursor: 1, hostingCapability: { enabled: false },
        intent: { pluginId: PLUGIN_ID, desiredVersion: '1.0.0', enabled: true,
            offlineUiHosting: 'disabled', writableCollections: [], revision: '1' },
        release: { ref: { pluginId: PLUGIN_ID, version: '1.0.0' }, archiveDigestSha256: installed.archiveDigestSha256,
            normalizedManifest: { schemaVersion: 2, id: PLUGIN_ID, version: '1.0.0', displayName: 'GitHub',
                engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: {} },
            collectionContracts: [], uiSlots: [], packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
        packageAssets: [], uiArtifacts: [],
    });
    home.answer(serverId, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']}`, {
        body: PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse({ availabilityCursor: 1,
            snapshots: [{ serverIdentityId: SERVER_IDENTITY_ID, machineId: MACHINE_ID, materializations: [installed] }] }),
    });
    home.answer(serverId, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']}`, {
        body: PluginAvailabilityIntentsListActionOutputV1Schema.parse({ availabilityCursor: 1, pluginIds: [PLUGIN_ID],
            intentReads: [{ pluginId: PLUGIN_ID, response: intentRead }], failedPluginIds: [], nextCursor: null }),
    });
}

async function answerWatcherRecoveryAction() {
    await answerExternalActionAccountForHome(home, SERVER_ID, {
        machineId: MACHINE_ID, actionId: ACTION_INVOKE_ACTION_ID_V1, tokenEpoch: 0, requesterInvocation: 'required',
        execute: input => {
            actionRequests.push(ActionInvokeInputSchema.parse(input));
            if (automationAfterAction) {
                answerDefinition(automationAfterAction);
            }
            return actionResult.ok ? actionResult.result : actionResult;
        },
        failure: value => {
            const result = DaemonPluginStructuredMessageActionExecuteResponseSchema.safeParse(value);
            return result.success && !result.data.ok ? {
                errorCode: result.data.code, error: result.data.code,
                failureCause: result.data.failureCause,
                requestId: result.data.requestId,
                effectAttempted: result.data.effectAttempted,
            } : null;
        },
    });
}

async function setupActiveWatcherHome() {
    const credentials = { token: createAccountTokenForTests(ACCOUNT_ID, { currentAccount: true }) };
    const serverId = await home.addHome({ name: 'History gap', serverUrl: SERVER_URL, serverIdentityId: SERVER_IDENTITY_ID,
        accountId: ACCOUNT_ID, credentials });
    answerWatcherHome(serverId);
    connection = await restoreServerAccountForTest({ serverUrl: SERVER_URL, serverIdentityId: SERVER_IDENTITY_ID,
        accountId: ACCOUNT_ID, credentials, request: async (url, init) => {
            const response = await home.request(url, init);
            return response.status === 404
                ? createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init) ?? response
                : response;
        } });
    SERVER_ID = connection.serverId;
    answerDefinition(automation());
    const { storage } = await import('@/sync/domains/state/storage');
    await waitForHomeGovernance(() => expect(storage.getState().profileScope).toEqual({ serverId: SERVER_ID, accountId: ACCOUNT_ID }));
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('History recovery Account lifetime is unavailable');
    ACCOUNT_LIFETIME = lifetime;
    await answerWatcherRecoveryAction();
    await sync.refreshMachines({ serverId: SERVER_ID });
    await sync.refreshAutomations();
    const refreshed = await createActivePluginAccountAvailabilityProjectionHydrator().refresh();
    if (!refreshed) throw new Error('History recovery Availability scope retired');
    applyPluginAccountAvailabilityProjectionRefresh(refreshed);
    expect(executionOrigin()).not.toBeNull();
    const inputs = await projectionInputs(rpcEvent);
    const cached = readCachedDaemonMergedProjectionCacheEntry({ machineId: MACHINE_ID, serverId: SERVER_ID });
    expect(inputs, JSON.stringify({ methods: rpcRequests.map(request => request.method), kind: cached?.kind,
        reason: cached && 'reason' in cached ? cached.reason : null })).not.toBeNull();
    expect(readAutomationHistoryGapRecoveryEligibleEvent({ inputs, automation: automation(), triggerId: TRIGGER_ID })).toEqual(rpcEvent);
}

afterEach(async () => {
    standardCleanup();
    restoreActionLoader?.();
    restoreActionLoader = null;
    await connection?.dispose();
    connection = null;
    clearPluginAccountAvailabilityProjection();
    clearDaemonMergedProjectionCacheForTests();
    await home.reset();
});

it.each(['empty rows', 'B controls', 'B edit wake', 'B watcher wake'] as const)(
    'follows the addressed Home B History while staying signed in on Home A (%s)', async (check) => {
    const homeAUrl = 'https://history-gap-active.test';
    const homeAIdentity = 'srv_history_gap_active';
    const accountA = 'account-active';
    const credentialsA = { token: createAccountTokenForTests(accountA, { currentAccount: true }) };
    const serverA = await home.addHome({ name: 'Active Home', serverUrl: homeAUrl,
        serverIdentityId: homeAIdentity, accountId: accountA, credentials: credentialsA });
    SERVER_ID = await home.addHome({ name: 'Watcher Home', serverUrl: SERVER_URL, serverIdentityId: SERVER_IDENTITY_ID,
        accountId: ACCOUNT_ID, active: false, currentAccount: true });
    home.answer(serverA, '/v1/machines', { body: [] });
    const activeRun = createWorkflowRunSummaryFixture({
        id: 'active-home-run', ownerAccountId: accountA, state: 'claimed',
        origin: { kind: 'automation', automationId: AUTOMATION_ID, cause: {
            kind: 'trigger', triggerId: TRIGGER_ID, triggerRevision: TRIGGER_REVISION, triggerKind: 'schedule',
            occurredAt: 1, evidence: { scheduledFor: 1 },
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: TRIGGER_ID,
                evidence: { v: 1, kind: 'schedule', scheduledFor: 1 } }),
        } },
    });
    home.answer(serverA, `POST ${WORKFLOW_HISTORY_PATH}`, {
        body: { runs: [activeRun], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {}, triggerDispositions: [] },
    });
    home.answer(SERVER_ID, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    answerWatcherHome(SERVER_ID);
    answerDefinition(automation(check === 'B edit wake' ? { triggers: [eventTrigger({
        sourceStatus: eventSourceStatus({ state: 'backingOff', code: 'rateLimited' }),
    })] } : check === 'B watcher wake' ? { triggers: [eventTrigger({
        sourceStatus: eventSourceStatus({ state: 'baselined', code: null }),
    })] } : {}));
    await answerWatcherRecoveryAction();
    automationAfterAction = automation({ updatedAt: 2, triggers: [eventTrigger({
        sourceStatus: eventSourceStatus(check === 'B controls'
            ? { state: 'backingOff', code: 'rateLimited', revision: 5 }
            : { state: 'baselined', code: null, revision: 5 }),
    })] });

    connection = await restoreServerAccountForTest({ serverUrl: homeAUrl, serverIdentityId: homeAIdentity,
        accountId: accountA, credentials: credentialsA, additionalRequestOrigins: [SERVER_URL],
        request: async (url, init) => {
            const response = await home.request(url, init);
            return response.status === 404 && new URL(String(url)).origin === homeAUrl
                ? createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init) ?? response
                : response;
        } });
    const readActiveScope = () => captureActiveServerAccountScopeLifetime()?.scope;
    await waitForHomeGovernance(() => expect(readActiveScope()).toEqual({ serverId: connection?.serverId, accountId: accountA }));
    const activeLifetime = captureActiveServerAccountScopeLifetime();
    if (!activeLifetime) throw new Error('Expected the Home A account to be active');
    const activeScope = activeLifetime.scope;
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const accountB = await captureLazyActionAccountContext(SERVER_ID);
    SERVER_ID = accountB.accountLifetime.scope.serverId;
    const { startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } = await import('@/sync/runtime/orchestration/concurrentSessionCache');
    const previousConcurrentFlag = process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT;
    process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT = '1';
    startConcurrentSessionCacheSync();
    try {
        expect(readCachedDaemonMergedProjectionCacheEntry({ machineId: MACHINE_ID, serverId: SERVER_ID })).toBeNull();

        const activeScreen = await renderTriggerHistory(activeLifetime);
        try {
            await waitForHomeGovernance(() =>
                expect(activeScreen.findByTestId('session-work-trigger-history-row:active-home-run')).not.toBeNull());
        } finally {
            await activeScreen.unmount();
        }
        const screen = await renderTriggerHistory(accountB.accountLifetime);
        try {
            await waitForHomeGovernance(() => expect(home.requestsFor(WORKFLOW_HISTORY_PATH)
                .map(request => request.serverUrl)).toContain(SERVER_URL));
            const { t } = await import('@/text');
            await waitForHomeGovernance(() =>
                expect(screen.getTextContent()).toContain(t('workflows.empty.runsTitle')));
            expect(screen.findByTestId('session-work-trigger-history-row:active-home-run')).toBeNull();
            if (check === 'B edit wake' || check === 'B watcher wake') {
                const revision = check === 'B edit wake' ? TRIGGER_REVISION + 1 : TRIGGER_REVISION;
                const observationId = `session-work-trigger-history:${AUTOMATION_ID}-observation`;
                const sampleId = `session-work-trigger-history:${AUTOMATION_ID}-test-sample`;
                await waitForHomeGovernance(() => expect(screen.findByTestId(sampleId)).not.toBeNull());
                if (check === 'B edit wake') expect(screen.findByTestId(observationId)).not.toBeNull();
                else expect(screen.findByTestId(observationId)).toBeNull();
                const { publishHomeAccountChangeWake } = await import('@/sync/runtime/orchestration/homeAccountChange');
                const publish = (serverId: string, entityId: string) => act(async () => {
                    publishHomeAccountChangeWake(serverId, { t: 'account-change',
                        changeKinds: ['automation'], entityIds: [entityId] }, 'socket');
                });
                answerDefinition(automation({ updatedAt: 2, triggers: [eventTrigger({
                    revision,
                    ...(check === 'B edit wake' ? { observation: { kind: 'checkpointedPull', watcher: {
                        machineId: MACHINE_ID, machineInstallationId: 'watcher-installation',
                        pluginId: PLUGIN_ID, materializationId: MATERIALIZATION_ID,
                    } } } : {}),
                    sourceStatus: eventSourceStatus({ triggerRevision: revision, revision: 5, ...(check === 'B edit wake'
                        ? { state: 'baselined', code: null }
                        : { state: 'backingOff', code: 'rateLimited' }) }),
                })] }));
                const readsBeforeWake = home.requestsFor(DEFINITION_PATH).length;
                await publish(serverA, AUTOMATION_ID);
                await publish(SERVER_ID, 'unrelated-automation');
                expect(home.requestsFor(DEFINITION_PATH)).toHaveLength(readsBeforeWake);
                await publish(SERVER_ID, check === 'B edit wake' ? AUTOMATION_ID : AUTOMATION_SOURCE_STATUS_CHANGE_ENTITY_ID);
                if (check === 'B edit wake') {
                    await waitForHomeGovernance(() => expect(screen.findByTestId(observationId)).toBeNull());
                    await screen.pressByTestIdAsync(sampleId);
                    await waitForHomeGovernance(() => {
                        expect(screen.findByTestId(`${sampleId}-result`)?.props.children).toBe(t('workflows.triggers.activity.matched'));
                    });
                } else {
                    await waitForHomeGovernance(() => expect(screen.findByTestId(observationId)).not.toBeNull());
                }
                const definitionReads = home.requestsFor(DEFINITION_PATH).slice(readsBeforeWake);
                expect(definitionReads).toHaveLength(check === 'B edit wake' ? 2 : 1);
                expect(definitionReads.every(request => request.serverUrl === SERVER_URL
                    && request.token === accountB.credentials.token)).toBe(true);
                expect(readActiveScope()).toEqual(activeScope);
                return;
            }
            const recovery = await waitForHomeGovernance(() => {
                const button = screen.findAll(row => row.props.testID === 'automation-history-gap-recovery-run'
                    && typeof row.props.onPress === 'function')[0];
                expect(button, 'the reporting Machine on Home B enables Catch up from B History').toBeDefined();
                return button!;
            });
            const readsBeforeRecovery = home.requestsFor(DEFINITION_PATH).length;
            await pressTestInstanceAsync(recovery, 'Catch up from Home B History');
            await waitForHomeGovernance(() => expect(actionRequests).toMatchObject([{
                action: { pluginId: PLUGIN_ID, localId: ACTION_LOCAL_ID },
                input: { automationId: AUTOMATION_ID, triggerId: TRIGGER_ID, triggerRevision: TRIGGER_REVISION, sourceSelectorId: SOURCE_SELECTOR_ID },
            }]));
            await waitForHomeGovernance(() => expect(screen.findByTestId('automation-history-gap-recovery')).toBeNull());
            const expectOnlyWatcherHome = (requests: typeof home.requests) => {
                expect([...new Set(requests.map(request => request.serverUrl))]).toEqual([SERVER_URL]);
                expect(requests.every(request => request.token === accountB.credentials.token)).toBe(true);
            };
            expectOnlyWatcherHome(home.requestsFor(DEFINITION_PATH));
            expect(home.requestsFor(DEFINITION_PATH).slice(readsBeforeRecovery)).toHaveLength(1);
            expectOnlyWatcherHome(home.requestsFor(`/v1/actions/${ACTION_INVOKE_ACTION_ID_V1}`));
            expectOnlyWatcherHome(home.requests.filter(request => request.path.startsWith('/v1/plugins/availability/')));
            expect(home.requestsFor(`/v1/machines/${MACHINE_ID}`).map(request => request.serverUrl)).not.toContain(homeAUrl);
            expect(readActiveScope()).toEqual(activeScope);
            if (check === 'B controls') {
                const historyId = `session-work-trigger-history:${AUTOMATION_ID}`;
                expect.soft(screen.findByTestId(`${historyId}-observation`)).not.toBeNull();
                expect.soft(screen.findByTestId(`${historyId}-test-sample`)).not.toBeNull();
            }
        } finally {
            await screen.unmount();
        }
    } finally {
        stopConcurrentSessionCacheSync();
        if (previousConcurrentFlag === undefined) delete process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT;
        else process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT = previousConcurrentFlag;
        accountB.dispose();
    }
});

describe('automation history-gap recovery status', () => {
    beforeEach(setupActiveWatcherHome);
    it('recognizes the exact Plugin Event trigger without treating another trigger as the source', () => {
        const event = automation();
        expect(isPluginEventAutomationTrigger(readEventTrigger(event, TRIGGER_ID))).toBe(true);

        const scheduled = AutomationDefinitionListItemSchema.parse({
            ...event,
            triggers: [{
                id: 'schedule-trigger',
                revision: 1,
                enabled: true,
                createdAt: 1,
                updatedAt: 1,
                kind: 'schedule',
                schedule: { kind: 'interval', scheduleExpr: null, everyMs: 60_000, timezone: null },
                nextRunAt: 60_000,
            }],
        });
        expect(isPluginEventAutomationTrigger(
            scheduled.triggers.find((candidate) => candidate.id === 'schedule-trigger'),
        )).toBe(false);
    });

    it('admits only the exact current trigger-scoped checkpointed Event source attention status', () => {
        const current = automation();
        const currentTrigger = readEventTrigger(current);

        expect(readAutomationHistoryGapRecoveryStatus(current, TRIGGER_ID)).toMatchObject({
            triggerId: TRIGGER_ID,
            triggerRevision: TRIGGER_REVISION,
            state: 'attention',
            code: 'historyGap',
            revision: 4,
        });
        expect(readAutomationHistoryGapRecoveryStatus(automation({
            triggers: [eventTrigger({
                sourceStatus: eventSourceStatus({
                    sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(
                        '22222222-2222-4222-8222-222222222222',
                    ),
                }),
            })],
        }), TRIGGER_ID)).toBeNull();
        expect(readAutomationHistoryGapRecoveryStatus(automation({
            triggers: [eventTrigger({
                sourceStatus: eventSourceStatus({ triggerRevision: TRIGGER_REVISION + 1 }),
            })],
        }), TRIGGER_ID)).toBeNull();
        expect(readAutomationHistoryGapRecoveryStatus(automation({
            triggers: [eventTrigger({
                sourceStatus: eventSourceStatus({ state: 'observing', code: null }),
            })],
        }), TRIGGER_ID)).toBeNull();
        expect(readAutomationHistoryGapRecoveryStatus(automation({
            enabled: false,
        }), TRIGGER_ID)).toBeNull();
        expect(readAutomationHistoryGapRecoveryStatus(automation({
            triggers: [eventTrigger({
                observation: {
                    kind: 'durablePush',
                    webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
                    endpointMaterializationRef: null,
                    observationStartsAt: 1,
                },
            })],
        }), TRIGGER_ID)).toBeNull();

        const otherTrigger = eventTrigger({
            id: OTHER_TRIGGER_ID,
            revision: 9,
            sourceStatus: eventSourceStatus({
                triggerId: OTHER_TRIGGER_ID,
                triggerRevision: 9,
            }),
        });
        const plural = automation({ triggers: [currentTrigger, otherTrigger] });
        expect(readAutomationHistoryGapRecoveryStatus(plural, TRIGGER_ID)).toEqual(currentTrigger.sourceStatus);
        expect(readAutomationHistoryGapRecoveryStatus(plural, 'missing-trigger')).toBeNull();
        expect(readAutomationHistoryGapRecoveryStatus(automation({
            triggers: [eventTrigger({ sourceStatus: otherTrigger.sourceStatus })],
        }), TRIGGER_ID)).toBeNull();
    });

    it.each([
        { transport: 'checkpointedPull', result: { kind: 'baselined' } },
        { transport: 'socket', result: { kind: 'noHistoryGap' } },
        { transport: 'socket', result: { kind: 'stale' } },
    ] as const)('dispatches the exact recovery Action for $transport and retains $result.kind', async ({ transport, result }) => {
        actionResult = { ok: true, result };
        const event = eligibleEvent(undefined, transport);
        const observation = { kind: transport, watcher: null } as const;
        let currentAutomation = automation({ triggers: [eventTrigger({ observation })] });

        await expect(recoverAutomationHistoryGap({
            eligibleEvent: event,
            triggerId: TRIGGER_ID,
            accountLifetime: ACCOUNT_LIFETIME,
            resolveCurrentAutomation: () => currentAutomation,
            resolveExecutionOrigin: executionOrigin,
            loadCurrentProjection: async () => projectionInputs(event),
        })).resolves.toEqual(result);

        expect(actionRequests).toEqual([expect.objectContaining({
            action: { pluginId: PLUGIN_ID, localId: ACTION_LOCAL_ID },
            expectedContributorOccurrenceId: event.event.occurrenceId,
            input: {
                automationId: AUTOMATION_ID,
                triggerId: TRIGGER_ID,
                triggerRevision: TRIGGER_REVISION,
                sourceSelectorId: SOURCE_SELECTOR_ID,
            },
        })]);

        currentAutomation = automation({
            triggers: [eventTrigger({
                observation,
                sourceStatus: eventSourceStatus({ state: 'baselined', code: null, revision: 5 }),
            })],
        });
        actionRequests.length = 0;
        await expect(recoverAutomationHistoryGap({
            eligibleEvent: event,
            triggerId: TRIGGER_ID,
            accountLifetime: ACCOUNT_LIFETIME,
            resolveCurrentAutomation: () => currentAutomation,
            resolveExecutionOrigin: executionOrigin,
            loadCurrentProjection: async () => projectionInputs(event),
        })).resolves.toEqual({ kind: 'unavailable' });
        expect(actionRequests).toHaveLength(0);
    });

    it('does not dispatch when the current Automation is disabled during the currentness recheck before generic action selection', async () => {
        const event = eligibleEvent();
        let currentAutomation = automation();
        let projectionLoads = 0;

        await expect(recoverAutomationHistoryGap({
            eligibleEvent: event,
            triggerId: TRIGGER_ID,
            accountLifetime: ACCOUNT_LIFETIME,
            resolveCurrentAutomation: () => currentAutomation,
            resolveExecutionOrigin: executionOrigin,
            loadCurrentProjection: async () => {
                projectionLoads += 1;
                if (projectionLoads === 2) currentAutomation = automation({ enabled: false });
                return projectionInputs(event);
            },
        })).resolves.toEqual({ kind: 'unavailable' });
        expect(actionRequests).toHaveLength(0);
    });

    it('does not dispatch a history gap reported by a replaced immutable contributor generation at the same release and materialization', async () => {
        const base = eligibleEvent('github-generation-b');
        const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
            ...base,
            event: {
                ...base.event,
                sourceCustody: { kind: 'managed', immutableGenerationId: 'github-generation-b', installSource: 'archive' },
            },
        });
        const currentAutomation = automation({
            triggers: [eventTrigger({ sourceStatus: eventSourceStatus({
                reporterSourceCustody: { kind: 'managed', immutableGenerationId: 'github-generation-a', installSource: 'archive' },
            }) })],
        });

        await expect(recoverAutomationHistoryGap({
            eligibleEvent: event,
            triggerId: TRIGGER_ID,
            accountLifetime: ACCOUNT_LIFETIME,
            resolveCurrentAutomation: () => currentAutomation,
            resolveExecutionOrigin: executionOrigin,
            loadCurrentProjection: async () => projectionInputs(event),
        })).resolves.toEqual({ kind: 'stale' });

        expect(actionRequests).toHaveLength(0);
    });

    it.each([
        { meanwhile: 'another event arrived', status: { admittedCount: 1 }, outcome: 'baselined', dispatched: 1 },
        { meanwhile: 'the gap was settled', status: { state: 'baselined', code: null }, outcome: 'unavailable', dispatched: 0 },
    ] as const)('catches up the gap that is still there: $meanwhile -> $outcome', async ({ status, outcome, dispatched }) => {
        const event = eligibleEvent();
        let currentAutomation = automation();
        let projectionLoads = 0;

        await expect(recoverAutomationHistoryGap({
            eligibleEvent: event,
            triggerId: TRIGGER_ID,
            accountLifetime: ACCOUNT_LIFETIME,
            resolveCurrentAutomation: () => currentAutomation,
            resolveExecutionOrigin: executionOrigin,
            loadCurrentProjection: async () => {
                projectionLoads += 1;
                if (projectionLoads === 2) {
                    currentAutomation = automation({
                        triggers: [eventTrigger({
                            // Every report of the source moves its revision.
                            sourceStatus: eventSourceStatus({
                                ...status, revision: readEventTrigger(currentAutomation).sourceStatus!.revision + 1,
                            }),
                        })],
                    });
                }
                return projectionInputs(event);
            },
        })).resolves.toMatchObject({ kind: outcome });
        expect(actionRequests).toHaveLength(dispatched);
    });

    it('does not recover a different trigger and treats target trigger revision replacement as stale', async () => {
        const event = eligibleEvent();
        let currentAutomation = automation({
            triggers: [
                eventTrigger(),
                eventTrigger({
                    id: OTHER_TRIGGER_ID,
                    revision: 1,
                    sourceStatus: eventSourceStatus({
                        triggerId: OTHER_TRIGGER_ID,
                        triggerRevision: 1,
                        state: 'observing',
                        code: null,
                    }),
                }),
            ],
        });

        await expect(recoverAutomationHistoryGap({
            eligibleEvent: event,
            triggerId: OTHER_TRIGGER_ID,
            accountLifetime: ACCOUNT_LIFETIME,
            resolveCurrentAutomation: () => currentAutomation,
            resolveExecutionOrigin: executionOrigin,
            loadCurrentProjection: async () => projectionInputs(event),
        })).resolves.toEqual({ kind: 'unavailable' });
        expect(actionRequests).toHaveLength(0);

        let projectionLoads = 0;
        await expect(recoverAutomationHistoryGap({
            eligibleEvent: event,
            triggerId: TRIGGER_ID,
            accountLifetime: ACCOUNT_LIFETIME,
            resolveCurrentAutomation: () => currentAutomation,
            resolveExecutionOrigin: executionOrigin,
            loadCurrentProjection: async () => {
                projectionLoads += 1;
                if (projectionLoads === 2) {
                    currentAutomation = automation({
                        triggers: [
                            eventTrigger({ revision: TRIGGER_REVISION + 1 }),
                            readEventTrigger(currentAutomation, OTHER_TRIGGER_ID),
                        ],
                    });
                }
                return projectionInputs(event);
            },
        })).resolves.toEqual({ kind: 'stale' });
        expect(actionRequests).toHaveLength(0);
    });
});

describe('AutomationHistoryGapRecoveryAction', () => {
    beforeEach(setupActiveWatcherHome);
    it('recovers an enabled native watcher only through its admitted source candidate and exact observer binding', async () => {
        const sourceCustody = { kind: 'development', registeredRootId: 'native-github-root' } as const;
        const origin = { serverIdentityId: SERVER_IDENTITY_ID, sourceRef: { machineId: MACHINE_ID, pluginId: PLUGIN_ID, sourceCustody } };
        const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
            ...eligibleEvent(),
            event: { ...eligibleEvent().event, sourceCustody },
            observationBinding: { executionOrigin: origin, materializationRef: eventSourceStatus().reporterMaterializationRef },
            historyGapResetAction: { ...eligibleEvent().historyGapResetAction, inputHints: { fields: [
                { path: 'automationId', widget: 'text', required: true, title: 'Automation Id' },
                { path: 'sourceSelectorId', widget: 'text', required: true, title: 'Source Selector Id' },
                { path: 'triggerId', widget: 'text', required: true, title: 'Trigger Id' },
                { path: 'triggerRevision', widget: 'integer', required: true, title: 'Trigger Revision' },
            ] } },
        });
        const sources: readonly PluginMachineSourceExecutionOriginCandidateV1[] = [{
            source: { origin, version: '1.0.0', occurrenceId: event.event.occurrenceId, serverId: SERVER_ID },
            releaseContent: 'matched', validation: { kind: 'admitted' },
        }];
        const installed = { ...materialization(), portableRelease: false };
        home.answer(SERVER_ID, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']}`, {
            body: PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse({ availabilityCursor: 2,
                snapshots: [{ serverIdentityId: SERVER_IDENTITY_ID, machineId: MACHINE_ID, materializations: [installed] }] }),
        });
        const refreshed = await createActivePluginAccountAvailabilityProjectionHydrator().refresh();
        if (!refreshed) throw new Error('native recovery Account retired');
        applyPluginAccountAvailabilityProjectionRefresh(refreshed);
        const currentAutomation = automationForScreen({ triggers: [eventTrigger({ sourceStatus: eventSourceStatus({ reporterSourceCustody: sourceCustody }) })] });
        rpcEvent = event;
        rpcProjection = projectionResponse(event);
        clearDaemonMergedProjectionCacheForTests();
        resetMachineProjectionReadsForTests();
        rpcRequests.length = 0;
        const facts = {
            establishingTargets: [], sourceCandidates: sources, machineRejections: [], declaredDefaultOrigins: [], autoPick: true,
        };
        const pendingFacts = { ...facts, sourceCandidates: [] };
        let unpublish = publishCommittedAppShellPluginUiProjection(() => null, () => pendingFacts);
        try {
            const { AutomationHistoryGapRecoveryAction } = await import('./AutomationHistoryGapRecoveryAction');
            const screen = await renderScreen(React.createElement(AutomationHistoryGapRecoveryAction, {
            accountLifetime: ACCOUNT_LIFETIME, addressed: false,
                automation: currentAutomation, triggerId: TRIGGER_ID, isCurrentRoute: () => true, rereadAutomationStatus,
            }));
            await waitForHomeGovernance(() => expect(rpcRequests.some(request =>
                request.method === `${MACHINE_ID}:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`)).toBe(true));
            const { act } = await import('react-test-renderer');
            await act(async () => { unpublish = publishCommittedAppShellPluginUiProjection(() => null, () => facts); });
            // The banner's one visible recovery button (DEPLOY-REACCEPT-1113 D8), enabled once the owner admits it.
            await waitForHomeGovernance(() => expect(screen.findAll(row =>
                row.props.testID === 'automation-history-gap-recovery-run' && typeof row.props.onPress === 'function').length).toBeGreaterThan(0));
            await pressTestInstanceAsync(screen.findAll(row =>
                row.props.testID === 'automation-history-gap-recovery-run' && typeof row.props.onPress === 'function')[0]!, 'native recovery');
            await waitForHomeGovernance(() => expect(actionRequests).toHaveLength(1));
            expect(actionRequests[0]).toMatchObject({
                action: { pluginId: PLUGIN_ID, localId: ACTION_LOCAL_ID },
                expectedContributorOccurrenceId: event.event.occurrenceId,
                input: { automationId: AUTOMATION_ID, triggerId: TRIGGER_ID, triggerRevision: TRIGGER_REVISION, sourceSelectorId: SOURCE_SELECTOR_ID },
            });
            const replacedBinding = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
                ...event,
                observationBinding: { executionOrigin: origin, materializationRef: {
                    ...eventSourceStatus().reporterMaterializationRef, materializationId: 'different-watcher',
                } },
            });
            const reader = readPluginAccountAvailability(ACCOUNT_LIFETIME.scope);
            await expect(recoverAutomationHistoryGap({
                eligibleEvent: replacedBinding, triggerId: TRIGGER_ID, accountLifetime: ACCOUNT_LIFETIME,
                resolveCurrentAutomation: () => currentAutomation,
                resolveExecutionOrigin: () => resolveFreshPluginMachineExecutionOrigin({
                    pluginId: PLUGIN_ID, origin, reader, classifyRelease: reader.classifyRelease, sourceCandidates: sources,
                }),
                loadCurrentProjection: () => projectionInputs(replacedBinding),
            })).resolves.toEqual({ kind: 'stale' });
            expect(actionRequests).toHaveLength(1);
        } finally {
            unpublish();
        }
    });

    it('shows the reason and enables recovery for an oversized poll gap in Workflow History', async () => {
        const definition = automation({ triggers: [eventTrigger({
            sourceStatus: eventSourceStatus({ code: 'mcp_event_payload_too_large_history_gap' }),
        })] });
        home.answer(SERVER_ID, '/v3/automations', {
            body: AutomationDefinitionListResponseSchema.parse({ automations: [definition], nextCursor: null }),
        });
        await sync.refreshAutomations();
        const screen = await renderTriggerHistory();
        try {
            await waitForHomeGovernance(() => {
                const banner = screen.findByTestId('automation-history-gap-recovery');
                expect(banner).not.toBeNull();
                const reason = t('settingsPlugins.eventAutomationComposer.sourceStatusCode.mcp_event_payload_too_large');
                expect(screen.getTextContent(banner ?? undefined)).toContain(reason);
                expect(screen.findAll(row => row.props.testID === 'automation-history-gap-recovery-run'
                    && typeof row.props.onPress === 'function').length).toBeGreaterThan(0);
            });
        } finally {
            await screen.unmount();
        }
    });

    it.each(['baselined', 'stale', 'noHistoryGap'] as const)('mounted Workflow trigger History shows Home status after a %s recovery', async kind => {
        actionResult = { ok: true, result: { kind } };
        if (kind === 'stale') {
            automationAfterAction = automation({ updatedAt: 2, triggers: [eventTrigger({ revision: TRIGGER_REVISION + 1 })] });
        } else if (kind === 'noHistoryGap') {
            automationAfterAction = automation({ updatedAt: 2, triggers: [eventTrigger({
                sourceStatus: eventSourceStatus({ state: 'baselined', code: null, revision: 5 }),
            })] });
        }
        // Enter at the expanded History mounted by WorkflowTriggerSection.
        const screen = await renderTriggerHistory();
        try {
            expect(screen.findByTestId(`session-work-trigger-history:${AUTOMATION_ID}`)).not.toBeNull();
            const recovery = await waitForHomeGovernance(() => {
                const button = screen.findAll(row => row.props.testID === 'automation-history-gap-recovery-run'
                    && typeof row.props.onPress === 'function')[0];
                expect(button, 'the current Watcher enables recovery').toBeDefined();
                return button!;
            });
            const readsBeforeRecovery = home.requestsFor(DEFINITION_PATH).length;
            await pressTestInstanceAsync(recovery, 'history-gap recovery');
            await waitForHomeGovernance(() => expect(actionRequests).toMatchObject([{
                action: { pluginId: PLUGIN_ID, localId: ACTION_LOCAL_ID },
                input: { automationId: AUTOMATION_ID, triggerId: TRIGGER_ID, triggerRevision: TRIGGER_REVISION, sourceSelectorId: SOURCE_SELECTOR_ID },
            }]));
            await waitForHomeGovernance(() => expect(home.requestsFor(DEFINITION_PATH)).toHaveLength(readsBeforeRecovery + 1));

            if (kind === 'stale') {
                const { storage } = await import('@/sync/domains/state/storage');
                await waitForHomeGovernance(() => expect(storage.getState().automations[AUTOMATION_ID]?.triggers[0]?.revision)
                    .toBe(TRIGGER_REVISION + 1));
                expect(screen.findByTestId('automation-history-gap-recovery-failure')?.props)
                    .toMatchObject({ role: 'alert', accessibilityLiveRegion: 'assertive' });
                expect(screen.findByTestId('automation-history-gap-recovery-retry')).not.toBeNull();

                const { act } = await import('react-test-renderer');
                const rereadSourceStatus = async (updatedAt: number, sourceStatus: AutomationEventSourceStatusV1) => {
                    home.answer(SERVER_ID, '/v3/automations', {
                        body: AutomationDefinitionListResponseSchema.parse({
                            automations: [automation({ updatedAt, triggers: [eventTrigger({
                                revision: TRIGGER_REVISION + 1,
                                sourceStatus,
                            })] })],
                            nextCursor: null,
                        }),
                    });
                    await act(async () => { await sync.refreshAutomations(); });
                };
                await rereadSourceStatus(3, eventSourceStatus({
                    triggerRevision: TRIGGER_REVISION + 1, revision: 5, state: 'baselined', code: null,
                }));
                expect(screen.findByTestId('automation-history-gap-recovery')).toBeNull();
                expect(screen.findByTestId('automation-history-gap-recovery-failure')).toBeNull();

                await rereadSourceStatus(4, eventSourceStatus({
                    triggerRevision: TRIGGER_REVISION + 1, revision: 6, lastObservedAt: 20,
                }));
                expect(readEventTrigger(storage.getState().automations[AUTOMATION_ID]!).sourceStatus)
                    .toMatchObject({ triggerRevision: TRIGGER_REVISION + 1, revision: 6, state: 'attention', code: 'historyGap' });
                expect(screen.findByTestId('automation-history-gap-recovery-failure')).toBeNull();
                expect(screen.findByTestId('automation-history-gap-recovery')).not.toBeNull();
            } else if (kind === 'noHistoryGap') {
                await waitForHomeGovernance(() => expect(screen.findByTestId('automation-history-gap-recovery')).toBeNull());
                expect(screen.findByTestId('automation-history-gap-recovery-failure')).toBeNull();
            } else {
                expect(screen.findByTestId('automation-history-gap-recovery')).not.toBeNull();
                expect(screen.findByTestId('automation-history-gap-recovery-failure')).toBeNull();
            }
        } finally {
            await screen.unmount();
        }
    });

    it('settles the post-Action read after its first failure while an earlier catalog read is pending', async () => {
        const screen = await renderTriggerHistory();
        const releaseCatalog = createDeferred<void>();
        try {
            const recovery = () => screen.findAll(row => row.props.testID === 'automation-history-gap-recovery-run'
                && typeof row.props.onPress === 'function')[0];
            await waitForHomeGovernance(() => expect(recovery()).toBeDefined());
            home.answer(SERVER_ID, '/v3/automations', { body: { automations: [automation()], nextCursor: null },
                respondAfter: releaseCatalog.promise });
            const readsBefore = home.requestsFor(AUTOMATIONS_PATH).length;
            const catalog = sync.refreshAutomations();
            void catalog.catch(() => {});
            await waitForHomeGovernance(() => expect(home.requestsFor(AUTOMATIONS_PATH)).toHaveLength(readsBefore + 1));
            home.answer(SERVER_ID, DEFINITION_PATH, { status: 503, body: { error: 'temporarily_unavailable' } });

            await pressTestInstanceAsync(recovery()!, 'history-gap recovery');
            await waitForHomeGovernance(() => expect(actionRequests).toHaveLength(1));
            expect(screen.findByTestId('automation-history-gap-recovery')).not.toBeNull();
            await waitForHomeGovernance(() => expect(home.requestsFor(DEFINITION_PATH)).toHaveLength(1));
            await waitForHomeGovernance(() => expect(recovery()).toBeDefined());

            releaseCatalog.resolve();
            await catalog;
            expect(screen.findByTestId('automation-history-gap-recovery')).not.toBeNull();
            home.answer(SERVER_ID, '/v3/automations', { body: { automations: [automation({ updatedAt: 2, triggers: [eventTrigger({
                sourceStatus: eventSourceStatus({ state: 'baselined', code: null, revision: 5 }),
            })] })], nextCursor: null } });
            await sync.refreshAutomations();
            await waitForHomeGovernance(() => expect(screen.findByTestId('automation-history-gap-recovery')).toBeNull());
        } finally {
            releaseCatalog.resolve();
            await screen.unmount();
        }
    });

    it('keeps an unavailable recovery visible, announced, and retryable while source status remains authoritative', async () => {
        const currentAutomation = automationForScreen();
        actionResult = { ok: false, code: 'plugin_action_failed', message: 'do-not-disclose', failureCause: { phase: 'github.automation.baseline', errorClass: 'TypeError', errorCode: 'EIO', httpStatus: 200 } };

        const { AutomationHistoryGapRecoveryAction } = await import('./AutomationHistoryGapRecoveryAction');
        const screen = await renderScreen(React.createElement(AutomationHistoryGapRecoveryAction, {
            accountLifetime: ACCOUNT_LIFETIME, addressed: false,
            automation: currentAutomation,
            triggerId: TRIGGER_ID,
            isCurrentRoute: () => true,
            rereadAutomationStatus,
        }));
        await waitForHomeGovernance(() => expect(screen.findAll((node) => (
            node.props?.accessibilityRole === 'button' && typeof node.props?.onPress === 'function'
        )).length).toBeGreaterThan(0));
        const recoveryRow = screen.find((node) => (
            node.props?.accessibilityRole === 'button' && typeof node.props?.onPress === 'function'
        ));
        const readsBeforeRecovery = home.requestsFor(AUTOMATIONS_PATH).length;

        await pressTestInstanceAsync(recoveryRow, 'history-gap recovery');
        await waitForHomeGovernance(() => expect(home.requestsFor(AUTOMATIONS_PATH)).toHaveLength(readsBeforeRecovery + 1));

        const failure = screen.findByTestId('automation-history-gap-recovery-failure');
        expect(failure).toEqual(expect.objectContaining({
            props: expect.objectContaining({
                role: 'alert',
                accessibilityLiveRegion: 'assertive',
            }),
        }));
        expect(screen.findByTestId('automation-history-gap-recovery-retry')).not.toBeNull();
        const { TechnicalDetailsDisclosure } = await import('@/components/ui/lists/TechnicalDetailsDisclosure');
        const details = screen.findAllByType(TechnicalDetailsDisclosure)[0];
        expect(details?.props.lines).toEqual(expect.arrayContaining([
            expect.objectContaining({ key: 'causePhase', value: 'github.automation.baseline' }),
            expect.objectContaining({ key: 'causeCode', value: 'EIO' }),
        ]));
        expect(screen.getTextContent()).not.toContain('do-not-disclose');
        expect(readAutomationHistoryGapRecoveryStatus(currentAutomation, TRIGGER_ID)).toEqual(
            readEventTrigger(currentAutomation).sourceStatus,
        );

        await screen.pressByTestIdAsync('automation-history-gap-recovery-retry');
        await waitForHomeGovernance(() => expect(actionRequests).toHaveLength(2));
        await waitForHomeGovernance(() => expect(home.requestsFor(AUTOMATIONS_PATH)).toHaveLength(readsBeforeRecovery + 2));
    });

    it('does not clear source attention or show failure after a settled Action before the canonical reread changes it', async () => {
        const currentAutomation = automationForScreen();

        const { AutomationHistoryGapRecoveryAction } = await import('./AutomationHistoryGapRecoveryAction');
        const screen = await renderScreen(React.createElement(AutomationHistoryGapRecoveryAction, {
            accountLifetime: ACCOUNT_LIFETIME, addressed: false,
            automation: currentAutomation,
            triggerId: TRIGGER_ID,
            isCurrentRoute: () => true,
            rereadAutomationStatus,
        }));
        await waitForHomeGovernance(() => expect(screen.findAll((node) => (
            node.props?.accessibilityRole === 'button' && typeof node.props?.onPress === 'function'
        )).length).toBeGreaterThan(0));
        const recoveryRow = screen.find((node) => (
            node.props?.accessibilityRole === 'button' && typeof node.props?.onPress === 'function'
        ));
        const readsBeforeRecovery = home.requestsFor(AUTOMATIONS_PATH).length;

        await pressTestInstanceAsync(recoveryRow, 'history-gap recovery');
        await waitForHomeGovernance(() => expect(home.requestsFor(AUTOMATIONS_PATH)).toHaveLength(readsBeforeRecovery + 1));

        expect(screen.findByTestId('automation-history-gap-recovery-failure')).toBeNull();
        expect(readAutomationHistoryGapRecoveryStatus(currentAutomation, TRIGGER_ID)).toEqual(
            readEventTrigger(currentAutomation).sourceStatus,
        );
    });

    it('dismisses the Home webhook history notice and shows a later gap at the same Trigger revision', async () => {
        const { t } = await import('@/text');
        const path = '/v3/automations/triggers/history-gap-reset';
        const noticeId = `session-work-trigger-history:${AUTOMATION_ID}-observation`;
        const buttonId = 'automation-history-gap-recovery-run';
        const publishWebhookDefinition = (historyGap: boolean) => {
            const trigger = eventTrigger({
                observation: { kind: 'durablePush', webhookEndpointId: 'home-mcp-webhook', endpointMaterializationRef: null, observationStartsAt: 1 },
                sourceStatus: null,
                ...(historyGap ? { webhookDeliveryAttention: 'historyGap' } : {}),
            });
            const definition = automation({ updatedAt: 2, triggers: [trigger] });
            home.answer(SERVER_ID, AUTOMATIONS_PATH, { body: { automations: [definition], nextCursor: null } });
            answerDefinition(definition);
        };
        publishWebhookDefinition(true);
        await sync.refreshAutomations();
        const screen = await renderTriggerHistory();
        try {
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('workflows.empty.runsTitle')));
            expect(screen.findByTestId(noticeId)).not.toBeNull();
            expect(screen.findByTestId(buttonId)).not.toBeNull();
            expect(screen.getTextContent()).toContain(t('common.done'));
            home.answer(SERVER_ID, `POST ${path}`, { body: { kind: 'baselined' } });
            publishWebhookDefinition(false);
            await screen.pressByTestIdAsync(buttonId);
            await waitForHomeGovernance(() => expect(home.requestsFor(path)).toHaveLength(1));
            expect(home.requestsFor(path)[0]?.input).toEqual({
                automationId: AUTOMATION_ID, triggerId: TRIGGER_ID, triggerRevision: TRIGGER_REVISION, sourceSelectorId: SOURCE_SELECTOR_ID,
            });
            await waitForHomeGovernance(() => expect(screen.findByTestId(noticeId)).toBeNull());

            publishWebhookDefinition(true);
            await sync.refreshAutomations();
            await waitForHomeGovernance(() => expect(screen.findByTestId(buttonId)).not.toBeNull());
            expect(actionRequests).toHaveLength(0);
        } finally {
            await screen.unmount();
        }
    });

    it.each([
        ['terminated', 'automations.detail.event.webhookTerminated', undefined],
        ['terminated', 'settingsPlugins.eventAutomationComposer.sourceStatusCode.access_denied', 'access_denied'],
    ] as const)('shows Home webhook delivery attention %s in Workflow trigger History (%s)', async (attention, reason, terminationReason) => {
        const { t } = await import('@/text');
        const { t: translateNotice } = await vi.importActual<typeof import('@/text')>('@/text');
        const { storage } = await import('@/sync/domains/state/storage');
        const trigger = eventTrigger({
            observation: { kind: 'durablePush', webhookEndpointId: 'home-mcp-webhook', endpointMaterializationRef: null, observationStartsAt: 1 },
            sourceStatus: null,
            webhookDeliveryAttention: attention,
        });
        home.answer(SERVER_ID, '/v3/automations', {
            body: AutomationDefinitionListResponseSchema.parse({
                automations: [automation({ updatedAt: 2, triggers: [{
                    ...trigger, ...(terminationReason ? { webhookTerminationReason: terminationReason } : {}),
                }] })],
                nextCursor: null,
            }),
        });
        await sync.refreshAutomations();
        expect(storage.getState().automations[AUTOMATION_ID]?.triggers).toMatchObject([{
            id: TRIGGER_ID,
            observation: { kind: 'durablePush' },
            sourceStatus: null,
            webhookDeliveryAttention: attention,
        }]);

        const screen = await renderTriggerHistory();
        try {
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('workflows.empty.runsTitle')));
            const historyId = `session-work-trigger-history:${AUTOMATION_ID}`;
            expect(screen.findByTestId(historyId)).not.toBeNull();
            expect(home.requestsFor(WORKFLOW_HISTORY_PATH).length).toBeGreaterThan(0);
            expect(screen.findByTestId(`${historyId}-observation`)).not.toBeNull();
            expect(screen.findHostByTestId(`${historyId}-observation-text`)?.props.children).toBe(translateNotice(reason));
            expect(screen.findByTestId('automation-history-gap-recovery')).toBeNull();
            expect(actionRequests).toHaveLength(0);
        } finally {
            await screen.unmount();
        }
    });
});
