import { PluginManifestV2LoadSchema } from '@happier-dev/protocol/plugins/manifest';
import { readIndexedBundledDeclarationManifest } from '../../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createDeferred, renderHook, standardCleanup } from '@/dev/testkit';
import { renderAccountScreen } from '@/dev/testkit/render/renderAccountScreen';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { readAutomationDefinitionDetailsDemand } from '@/sync/domains/automations/automationReadDemand';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';

import { projectBundledPluginUiDeclaration, projectBundledPluginUiFirstPaintDeclaration } from '../../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs';
import { createWorkflowAutomationDetailFixture, createWorkflowAutomationTriggerDetailFixture, selectWorkflowAutomationListFixture, selectWorkflowAutomationDetailsFixture } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, HEALTH_CHECK_DOMAIN_REMOVED_REASON_V1, HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { createWorkflowDefinitionFixture, createWorkflowRunSummaryFixture, createWorkflowAutomationLastRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { AutomationDefinitionDetailSchema, AutomationDefinitionListItemSchema, AutomationDefinitionPatchRequestSchema,
    AutomationDefinitionReconcileRequestSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationStoredWorkflowDefinitionRecipeV2Schema, AutomationStoredWorkflowDefinitionV2Schema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent} from '@happier-dev/protocol/storage/artifactStoredContent';
import {
    WorkflowDefinitionArtifactHeaderV1Schema, WorkflowDefinitionArtifactBodyV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';

const bundledMachineServices = PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(new URL('../../../../../cli/assets/bundled-plugin-manifests/machine-services.json', import.meta.url)));

// The real Action owner asks for destructive confirmation before removing a set.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ confirmResult: true }).module;
});

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home); installDisconnectedServerSocketBoundary();
beforeAll(loadSyncSingletonForTests);
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { addWorkflowTrigger, listWorkflowTriggerPage, listWorkflowTriggerSets, removeWorkflowTrigger, updateWorkflowTrigger } = await import('./workflowTriggerActions');
const { useWorkflowTriggerSets } = await import('@/components/workflows/triggers/useWorkflowTriggerSets');
const { useWorkflowAutomationSummaries } = await import('@/components/workflows/library/useWorkflowLibrarySummaries');
const { useServerCredentialAccountScopeStates } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { workflowRunRowFromSummary } = await import('@/sync/store/domains/workflowRuns');
const { resetWorkflowLibraryReadsForTests } = await import('@/components/workflows/library/workflowLibraryReads');
let serverId: string;
let previous = storage.getState();
let applied = getAppliedActiveServerSnapshot();
let available = isAppliedActiveServerRuntimeAvailable();
beforeEach(async () => {
    previous = storage.getState(); applied = getAppliedActiveServerSnapshot(); available = isAppliedActiveServerRuntimeAvailable();
    await home.reset();
    serverId = await home.addHome({ name: 'Trigger Home', serverUrl: 'https://trigger-read.test', accountId: 'account-one' });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    storage.setState({ profileScope: { serverId, accountId: 'account-one' }, workflowTriggerSetsById: {}, workflowTriggerSetIdsByQuery: {}, workflowRunsById: {}, workflowRunListWindows: {} });
    home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
});
afterEach(async () => {
    await standardCleanup(); resetWorkflowLibraryReadsForTests(); retireActiveServerAccountScopeLifetime();
    await home.reset(); storage.setState(previous); publishAppliedActiveServerSnapshot(applied, available);
});

function automation(id: string, revision = 1, enabled = true) {
    const inlineDefinition = createWorkflowDefinitionFixture({ blocks: [{ kind: 'wait', id: 'wait', document: { text: 'Continue', references: [], attachments: [] } }] });
    return AutomationDefinitionDetailSchema.parse({ id, name: 'Inline trigger', description: null, enabled,
        workflowDefinitionId: null, scopeSessionId: null, targetType: null, existingSessionId: null, templateVersion: revision,
        lastRunAt: null, createdAt: 1, updatedAt: revision, assignments: [{ machineId: 'machine-a', enabled: true, priority: 0, updatedAt: 1 }], triggers: [],
        executionRecipe: AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({ v: 2, templateVersion: revision,
            workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' }, inlineDefinition } }, triggerEvidence: null }),
    });
}

function listed(row: ReturnType<typeof automation>) {
    const { executionRecipe: _recipe, ...publicRow } = row;
    return AutomationDefinitionListItemSchema.parse(publicRow);
}

describe('Account trigger reads through real Action and Automation owners', () => {
    it('freezes the same Store Workflow bundle after reopening publication confirmation', async () => {
        const { freezeArtifactForStore } = await import('@/components/store/publish/freezeArtifactForStore');
        const root = '3268c335-afd9-4ad3-985f-bff21d3c635e';
        const child = '562b1fdb-5d81-4a47-828d-6a9c4258d797';
        const rootDefinition = createWorkflowDefinitionFixture({ blocks: [{ kind: 'workflow', id: 'run-member', workflowRef: child, input: {} }] });
        const childDefinition = createWorkflowDefinitionFixture({ blocks: [{ kind: 'wait', id: 'review',
            document: { text: 'Review', references: [], attachments: [] } }] });
        for (const [definitionId, definition] of [[root, rootDefinition], [child, childDefinition]] as const) {
            const created = await home.artifacts(serverId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({
                id: definitionId, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                header: encodePlainArtifactStoredContent(WorkflowDefinitionArtifactHeaderV1Schema.parse({ kind: 'workflow-definition.v1',
                    definitionId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: definitionId === root ? 'Bundle' : 'Review member' } })),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify(WorkflowDefinitionArtifactBodyV1Schema.parse({
                    kind: 'workflow-definition.v1', definition })) }),
            }) });
            expect(created?.ok).toBe(true);
        }
        home.answer(serverId, 'POST /v3/automations/query', { body: { automations: [], nextCursor: null } });
        const scope = { serverId, accountId: 'account-one' };
        const first = await freezeArtifactForStore(scope, root, new AbortController().signal);
        const retry = await freezeArtifactForStore(scope, root, new AbortController().signal);
        expect(first?.publication.payload).toMatchObject({ kind: 'workflow', members: [{ title: 'Review member' }] });
        expect(JSON.stringify(retry?.publication.payload)).toEqual(JSON.stringify(first?.publication.payload));
        expect(JSON.stringify(first?.publication.payload)).not.toContain(child);
    });

    it('freezes only the Account sets of a Workflow, never a Session-lifetime rule beside them', async () => {
        const { freezeArtifactForStore } = await import('@/components/store/publish/freezeArtifactForStore');
        const root = '3268c335-afd9-4ad3-985f-bff21d3c635e';
        const created = await home.artifacts(serverId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({
            id: root, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent(WorkflowDefinitionArtifactHeaderV1Schema.parse({ kind: 'workflow-definition.v1',
                definitionId: root, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Bundle' } })),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(WorkflowDefinitionArtifactBodyV1Schema.parse({
                kind: 'workflow-definition.v1', definition: createWorkflowDefinitionFixture({ blocks: [{ kind: 'wait', id: 'review',
                    document: { text: 'Review', references: [], attachments: [] } }] }) })) }),
        }) });
        expect(created?.ok).toBe(true);
        const rows = [
            createWorkflowAutomationDetailFixture({ id: 'account-set', revision: 1, workflowDefinitionId: root,
                triggerId: '00000000-0000-4000-8000-000000000001' }),
            AutomationDefinitionDetailSchema.parse({ ...createWorkflowAutomationDetailFixture({ id: 'session-set', revision: 1,
                workflowDefinitionId: root, triggerId: '00000000-0000-4000-8000-000000000002' }), scopeSessionId: 'session-a' }),
        ];
        home.answer(serverId, 'POST /v3/automations/query', { select: raw => ({ body: raw && typeof raw === 'object' && 'details' in raw && raw.details === true
            ? selectWorkflowAutomationDetailsFixture(rows, raw) : selectWorkflowAutomationListFixture(rows, raw) }) });
        const frozen = await freezeArtifactForStore({ serverId, accountId: 'account-one' }, root, new AbortController().signal);
        expect(frozen?.publication.payload).toMatchObject({ kind: 'workflow', automations: [{ triggers: [{ kind: 'schedule' }] }] });
        expect((frozen?.publication.payload as { automations: unknown[] }).automations).toHaveLength(1);
    });

    it('lists Definitions trigger summaries without opening 79 private Automation labels', async () => {
        const definitionId = '00000000-0000-4000-8000-000000000079';
        const definition = createWorkflowDefinitionFixture({ blocks: [{ kind: 'wait', id: 'review',
            document: { text: 'Review', references: [], attachments: [] } }] });
        await home.artifacts(serverId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({ id: definitionId,
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent(WorkflowDefinitionArtifactHeaderV1Schema.parse({ kind: 'workflow-definition.v1',
                definitionId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Saved workflow' }, previewSteps: ['Review'] })),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(WorkflowDefinitionArtifactBodyV1Schema.parse({
                kind: 'workflow-definition.v1', definition })) }),
        }) });
        const rows = Array.from({ length: 79 }, (_, index) => {
            const row = createWorkflowAutomationDetailFixture({ id: `linked-${index}`, revision: 1,
                triggerId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, workflowDefinitionId: definitionId });
            const { triggerDefinitionEnvelope: _envelope, ...trigger } = row.triggers[0]!;
            const { scheduleOccurrences: _occurrences, ...detail } = row;
            return AutomationDefinitionListItemSchema.parse({ ...detail,
                triggers: [{ ...trigger, nextRunAt: 100 + index }],
            });
        });
        home.answer(serverId, 'POST /v3/automations/query', { select: input => {
            expect(input).toMatchObject({ workflowDefinitionIds: [definitionId] });
            return { body: { automations: rows, nextCursor: null } };
        } });
        const { listWorkflowDefinitions } = await import('./workflowDefinitionActions');

        const result = await listWorkflowDefinitions({});

        expect(result.definitions).toMatchObject([{ definitionId, contentStatus: 'available', nextRunAt: 100 }]);
        expect(result.definitions[0]?.triggers).toHaveLength(rows.length);
        // One read opens the Workflow itself; each opened Automation label would add its own.
        expect(home.requests.filter(request => request.path === '/v1/account/encryption/currentness').length).toBeLessThanOrEqual(1);
    });

    it('borrows one connected opening witness for fifteen Run label reads and keeps each disclosure fresh', async () => {
        const serverUrl = getActiveServerSnapshot().serverUrl;
        const credentials = { token: createAccountTokenForTests('account-one', { currentAccount: true }) };
        home.answer(serverId, '/v2/sessions', { body: { sessions: [], nextCursor: null, hasNext: false } });
        const restored = await restoreServerAccountForTest({ serverUrl, accountId: 'account-one', credentials,
            configureSocket: configureConnectedServerSocketBoundary, request: home.request });
        try {
            const { fetchBorrowedAccountEncryptionCurrentness } = await import('@/sync/api/account/apiAccountEncryptionMode');
            const { sync } = await import('@/sync/syncEngine');
            await vi.waitFor(() => expect(sync.getAccountEncryptionObservationBinding(credentials, serverId)).toBeTruthy());
            await fetchBorrowedAccountEncryptionCurrentness(credentials);
            const rows = Array.from({ length: 15 }, (_, index) => automation(`run-label-${index}`));
            for (const row of rows) home.answer(serverId, `/v3/automations/${row.id}`, { body: row });
            const before = home.requests.length;

            const sets = await Promise.all(rows.map(row => listWorkflowTriggerSets({ automationId: row.id })));

            expect(sets.map(group => group[0]?.automationId)).toEqual(rows.map(row => row.id));
            expect(home.requests.slice(before).filter(request => request.path === '/v1/account/encryption/currentness'))
                .toHaveLength(rows.length);
        } finally { await restored.dispose(); }
    });

    it('shows the saved check in Environment Settings with one scoped read and no reads for unrelated changes', async () => {
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the real Account lifetime');
        const environmentId = 'staging-checks';
        const { createHealthCheckSourceInstanceIdV1 } = await import('@happier-dev/protocol/deployments/healthCheckSubjectV1');
        const { healthResultCheckpointKey, healthResultProjectionStoredSchema } = await import('@happier-dev/plugins-machine-services/health-results');
        const { createEmptyPluginAccountKvRowV1, setPluginAccountKvEntryV1 } = await import('@happier-dev/protocol/plugins/data/accountKvV1');
        const { buildPluginDomainAccountChangeEntityId, PluginDomainChangeEntrySchema } = await import('@happier-dev/protocol/changes');
        const { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection } =
            await import('@/sync/domains/plugins/availability/projection');
        const { publishActivePluginCollectionChanges } = await import('@/sync/api/plugins/data/pluginCollectionChangeWatch');
        const sourceInstanceId = createHealthCheckSourceInstanceIdV1({ kind: 'environment', environmentId });
        const triggerId = AutomationTriggerIdSchema.parse('a4ab38a9-7260-4d1b-b712-eca1b2f7a6d4');
        const declaration = await projectBundledPluginUiDeclaration({
            packageName: '@happier-dev/plugins-machine-services', packageVersion: bundledMachineServices.version,
            manifest: bundledMachineServices, artifactGraphs: [],
        });
        if (!declaration) throw new Error('Expected the bundled Machine services declaration');
        onTestFinished(installBundledPluginUiDeclarationsForTests([await projectBundledPluginUiFirstPaintDeclaration(declaration)]));
        const saved = { ...automation('saved-staging-check'), deploymentEnvironment: { serverId, projectSourceId: 'source', environmentId },
            triggers: [createWorkflowAutomationTriggerDetailFixture('saved-staging-check', {
            triggerId,
            trigger: { kind: 'pluginEvent', enabled: true,
                eventRef: HEALTH_CHECK_EVENT_REFS_V1.status,
                sourceInstanceId, sourceContractVersion: 1, displayLabel: 'Event observation',
                sourceConfig: { v: 1, subject: { kind: 'environment', environmentId }, checks: [{
                    checkId: 'app-http', kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' },
                    binding: { kind: 'healthCheck' }, config: { endpoint: 'http://127.0.0.1:8080/health', expectStatus: 200 },
                    periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1,
                }], alerts: { channels: [{ channelId: 'happier.outbound-notify/ntfy' }], phases: ['open', 'recovered'] } },
                filter: null, maximumObservationAgeMs: null,
                observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                    machineId: 'alternate', pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, materializationId: 'services',
                } },
            },
        })] };
        home.answer(serverId, 'POST /v3/automations/query', { body: { automations: [saved], nextCursor: null } });
        replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
            availabilityCursor: 1, materializations: [], snapshots: [],
            intentReads: [{ pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, response: {
                availabilityCursor: 1, hostingCapability: { enabled: true, maxArtifactBytes: 1024, maxAccountBytes: 2048 },
                intent: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, desiredVersion: null, enabled: true,
                    offlineUiHosting: 'enabled', writableCollections: [], revision: 'health-check-fixture' },
                release: null, uiArtifacts: [], packageAssets: [],
            } }],
        } });
        onTestFinished(clearPluginAccountAvailabilityProjection);
        const { recordAccountStoredContentServerRequirements } = await import('@/sync/http/accountStoredContentCompatibility');
        recordAccountStoredContentServerRequirements({ serverUrl: 'https://trigger-read.test',
            requirements: { v: 1, minimumProtocolVersion: 2, currentProtocolVersion: 3,
                declarationTransport: 'http-header-and-socket-auth-v1' },
        });
        const key = healthResultCheckpointKey(sourceInstanceId);
        const kvPath = `/v1/account/plugin-storage/${HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1}`;
        let status: 'down' | 'up' | 'unknown' = 'down';
        let readable = true;
        home.answer(serverId, `GET ${kvPath}`, { select: () => {
            if (!readable) return { status: 503, body: { error: 'temporarily_unavailable' } };
            const row = createEmptyPluginAccountKvRowV1();
            const current = healthResultProjectionStoredSchema.parse({
                v: 1,
                members: [{ automationId: saved.id, triggerId, triggerRevision: saved.triggers[0].revision,
                    sourceSelectorId: '00000000-0000-4000-8000-000000000001' }],
                checks: [{ checkId: 'app-http', result: { status, observedAt: Date.now(),
                    ...(status === 'unknown' ? { cause: { kind: 'http', vantage: 'outside', observerMachineId: 'alternate',
                        reason: HEALTH_CHECK_DOMAIN_REMOVED_REASON_V1 } } : {}), evidence: { v: 1, items: [{
                    source: { kind: 'alert', label: 'HTTP' }, author: { kind: 'process' }, text: 'HTTP probe completed',
                }] } } }],
            });
            setPluginAccountKvEntryV1(row, key, { current }, undefined);
            return { body: { status: 'present', revision: 1, content: { t: 'plain', v: row } } };
        } });
        const { useDeploymentSavedChecks } = await import('@/components/projects/deployments/useDeploymentSavedChecks');
        const { observeDeploymentSavedChecks } = await import('@/components/projects/deployments/observeDeploymentSavedChecks');
        const observed = vi.fn<Parameters<typeof observeDeploymentSavedChecks>[2]>();
        const subscription = observeDeploymentSavedChecks(lifetime, environmentId, observed);
        onTestFinished(subscription.dispose);
        const hook = await renderHook(() => useDeploymentSavedChecks(lifetime, environmentId, true, 'Staging'));
        const { DeploymentEnvironmentSettingsPanel } = await import('@/components/projects/deployments/DeploymentEnvironmentSettingsPanel');
        const { createDeploymentReadControllerV1, selectDeploymentRuntimeTargetLinkV1 } = await import('@happier-dev/deployments');
        const { createDeploymentEnvironmentDetailV1 } = await import('@happier-dev/deployments/testing/v1');
        const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
        const { serviceCheckStatusWord } = await import('@/components/projects/deployments/serviceCheckPresentation');
        const environmentDetail = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ id: environmentId, serverId }) });
        const detail = { ...environmentDetail, runtimeTargetLink: selectDeploymentRuntimeTargetLinkV1(environmentDetail),
            builtInUrls: null, memberVersions: {}, secretRevisions: [] };
        const controller = createDeploymentReadControllerV1({ scope: lifetime.scope, transport: {
            listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
            readEnvironment: async () => ({ ok: true, value: detail }),
            listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
            readReceipt: async () => ({ ok: false, failure: { code: 'deployment_unavailable', retryable: false } }),
        } });
        onTestFinished(() => controller.retire());
        const screen = await renderAccountScreen(<DeploymentEnvironmentSettingsPanel detail={detail} controller={controller}
            demand={{ mounted: true, visible: true, focused: true }} machineName={id => id} environmentTitle={() => 'Staging'}
            definitionDocument={{ document: '', changed: false, change: () => {}, readDraft: () => null }} lifetime={lifetime} />);
        const checkRow = () => screen.findByTestId('project-deployments.environment.settings.checks-alerts.saved.app-http');
        const checkText = () => checkRow()?.findAll(node => typeof node.type === 'string' && typeof node.props.children === 'string')
            .map(node => node.props.children).join(' ');
        await waitForHomeGovernance(() => expect(home.requests.filter(request => request.path === kvPath)).toHaveLength(1));
        await waitForHomeGovernance(() => {
            expect(observed.mock.lastCall?.[0]).toMatchObject({ pending: false, definitions: { status: 'ready',
                sources: [expect.objectContaining({ automationId: saved.id, triggerId, sourceInstanceId })] },
                result: { checks: [{ checkId: 'app-http', status: 'down' }] },
                observations: [expect.objectContaining({ automationId: saved.id, triggerId, checkId: 'app-http', status: 'down' })],
            });
            expect(hook.getCurrent().rows[0]?.healthStatus).toBe('down');
        });
        expect(hook.getCurrent().rows).toMatchObject([{
            title: 'HTTP · Staging', targetLabel: '127.0.0.1:8080/health', check: { checkId: 'app-http' },
            source: { automationId: 'saved-staging-check', observer: { machineId: 'alternate' } },
            href: expect.stringContaining(triggerId),
        }]);
        const push = (cursor: number, changedKey: string) => {
            const hint = { pluginDomain: 'dataKv' as const, pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, keys: [changedKey] };
            publishActivePluginCollectionChanges([PluginDomainChangeEntrySchema.parse({
                kind: 'pluginDomain', cursor, changedAt: 1, entityId: buildPluginDomainAccountChangeEntityId(hint), hint,
            })]);
        };
        const kvReads = () => home.requests.filter(request => request.path === kvPath).length;
        const automationReads = () => home.requests.filter(request => request.path.startsWith('/v3/automations')).map(request => {
            const url = new URL(request.path, 'https://trigger-read.test');
            return { path: url.pathname, hostedWorkflowSite: url.searchParams.get('hostedWorkflowSite'), input: request.input };
        });
        await waitForHomeGovernance(() => expect(checkRow()).not.toBeNull());
        // Alerts says what is chosen now and leads to the check that holds the choice, not to a new check.
        const alertsRow = 'project-deployments.environment.settings.checks-alerts.alerts';
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Alerts 1 channel'));
        expect(hook.getCurrent().alerts?.channelCount).toBe(1);
        const { router } = await import('expo-router');
        await screen.pressByTestIdAsync(alertsRow);
        expect(vi.mocked(router.push)).toHaveBeenLastCalledWith(hook.getCurrent().rows[0]?.href);
        const publications = observed.mock.calls.length;
        await act(async () => push(1, healthResultCheckpointKey('production')));
        expect(kvReads()).toBe(1);
        expect(observed).toHaveBeenCalledTimes(publications);
        expect(automationReads()).toMatchObject([
            { path: '/v3/automations/query', hostedWorkflowSite: '1', input: { healthCheckSources: { environmentId } } },
        ]);
        expect(Number(readAutomationDefinitionDetailsDemand(lifetime))).toBe(0);
        expect(checkText()).toContain(serviceCheckStatusWord('down'));
        status = 'up';
        await act(async () => push(2, key));
        await waitForHomeGovernance(() => expect(hook.getCurrent().rows[0]?.healthStatus).toBe('up'));
        await waitForHomeGovernance(() => expect(checkText()).toContain(serviceCheckStatusWord('up')));
        expect(kvReads()).toBe(2);
        expect(automationReads()).toMatchObject([
            { path: '/v3/automations/query', hostedWorkflowSite: '1', input: { healthCheckSources: { environmentId } } },
        ]);

        status = 'unknown';
        await act(async () => push(3, key));
        await waitForHomeGovernance(() => expect(checkText()).toContain('This address was removed'));
        expect(checkText()).not.toContain(serviceCheckStatusWord('up'));
        expect(checkText()).not.toContain(serviceCheckStatusWord('unknown'));
        status = 'up';
        await act(async () => push(4, key));
        await waitForHomeGovernance(() => expect(checkText()).toContain(serviceCheckStatusWord('up')));

        // Results that can't be read are not a check without results: the page says so and Retry brings them back.
        const savedRows = 'project-deployments.environment.settings.checks-alerts.saved';
        expect(screen.findByTestId(`${savedRows}.unread`)).toBeNull();
        readable = false;
        await act(async () => push(5, key));
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${savedRows}.unread`)).not.toBeNull());
        expect(checkRow()).not.toBeNull();
        readable = true;
        await screen.pressByTestIdAsync(`${savedRows}.retry`);
        await waitForHomeGovernance(() => expect(checkText()).toContain(serviceCheckStatusWord('up')));
        expect(screen.findByTestId(`${savedRows}.unread`)).toBeNull();

        // The computer that runs the check goes offline: its last answer is no longer today's (live, 25 December).
        const { storage } = await import('@/sync/domains/state/storage');
        const { createMachineFixture } = await import('@/dev/testkit');
        const scope = { sourceServerId: lifetime.scope.serverId, sourceAccountId: lifetime.scope.accountId };
        const seenAt = Date.now() - 3_600_000;
        await act(async () => {
            storage.getState().applyMachines([createMachineFixture({ id: 'alternate', active: false, activeAt: seenAt })], false, scope);
            storage.getState().applyMachineActivityUpdates([{ id: 'alternate', active: false, activeAt: seenAt }], scope);
        });
        await waitForHomeGovernance(() => expect(checkText()).toContain('Not checked since'));
        expect(checkText()).not.toContain(serviceCheckStatusWord('up'));
        await act(async () => storage.getState().applyMachineActivityUpdates([{ id: 'alternate', active: true, activeAt: Date.now() }], scope));
        await waitForHomeGovernance(() => expect(checkText()).toContain(serviceCheckStatusWord('up')));
    });

    it('opens the selected fixed read without publishing a Trigger list observation', async () => {
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const { SESSION_WORK_STATE_GET_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const fixedReadReview = { steps: [{
            actionId: SESSION_WORK_STATE_GET_ACTION_ID_V1, input: { sessionId: 'private-source-session' }, connectedAccount: null,
        }] };
        // The Account Action transport returns the selected result; this test exercises local parsing and publication.
        const execute = createFrontDoorActionExecute({ execute: async () => ({ ok: true, result: { sets: [], fixedReadReview } }) });
        const before = storage.getState().workflowTriggerSetIdsByQuery;
        const result = await listWorkflowTriggerPage({ fixedReadReview: {
            automationId: 'weekly-automation', triggerId: '00000000-0000-4000-8000-000000000001',
        } }, { execute });
        expect(result).toEqual({ sets: [], fixedReadReview });
        expect(storage.getState().workflowTriggerSetIdsByQuery).toBe(before);
    });

    it('preserves an outstanding person approval without publishing a trigger write', async () => {
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const approval = { kind: 'approval_request_created', artifactId: 'pending-trigger-review', actionId: 'workflow.trigger.add' } as const;
        const execute = createFrontDoorActionExecute({
            // The remote Session Action can return a deferred approval receipt before any trigger write.
            execute: async () => ({ ok: true, result: approval }),
        });
        await expect(addWorkflowTrigger({
            workflow: '11111111-1111-4111-8111-111111111111',
            project: { machineId: 'machine-a', directory: '/workspace' },
            trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'interval', scheduleExpr: null, everyMs: 60_000, timezone: null } },
        }, { execute })).rejects.toMatchObject({ name: 'WorkflowActionError', code: approval.kind, rawDetails: approval });
        expect(storage.getState().workflowTriggerSetsById).toEqual({});
    });

    it('preserves an HTTP authorization failure cause through the trigger Action', async () => {
        // app.authenticate supplies this existing envelope before the Automation route runs.
        const failureCause = { phase: 'execution_authorization', errorClass: 'Error',
            errorCode: 'credential_scope_denied', httpStatus: 403 };
        home.answer(serverId, 'GET /v3/automations/denied-trigger', { status: 403,
            body: { error: 'credential_scope_denied', failureCause } });
        await expect(listWorkflowTriggerSets({ automationId: 'denied-trigger', review: true })).rejects.toMatchObject({
            name: 'WorkflowActionError', code: 'run_access_denied',
            failure: { ok: false, errorCode: 'run_access_denied', failureCause },
        });
    });

    it('returns fresh renewal candidates without replacing the Account trigger window', async () => {
        const candidate = automation('renewal-candidate');
        const other = automation('other-workflow', 1, false);
        const freshCandidate = automation(candidate.id, 2);
        home.answer(serverId, 'POST /v3/automations/query', { select: input => ({
            body: {
                automations: input && typeof input === 'object' && 'renewalCandidates' in input
                    ? [freshCandidate] : [candidate, other],
                nextCursor: null,
            },
        }) });
        const scope = { scope: 'account_all' } as const;
        const sets = await listWorkflowTriggerSets(scope);
        expect(sets.map(set => set.automationId)).toEqual([candidate.id, other.id]);
        const beforeRenewal = storage.getState();
        expect(beforeRenewal.workflowTriggerSetIdsByQuery.account_all).toEqual([candidate.id, other.id]);

        const candidates = await listWorkflowTriggerSets(scope, { renewal: true });

        expect(candidates.map(({ automationId, revision }) => ({ automationId, revision })))
            .toEqual([{ automationId: candidate.id, revision: 2 }]);
        const afterRenewal = storage.getState();
        expect(afterRenewal.workflowTriggerSetIdsByQuery.account_all).toEqual([candidate.id, other.id]);
        expect(afterRenewal.workflowTriggerSetsById).toBe(beforeRenewal.workflowTriggerSetsById);
    });

    it('opens a cold seventy-row trigger census in one demanded detail page and delivers a changed recipe', async () => {
        let rows = Array.from({ length: 70 }, (_, index) => {
            const row = automation(`cold-rule-${index}`);
            return { ...row, triggers: createWorkflowAutomationDetailFixture({ id: row.id, revision: 1,
                triggerId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}` }).triggers };
        });
        home.answer(serverId, '/v3/automations', { select: () => ({ body: {
            automations: rows.map(listed), nextCursor: null,
        } }) });
        home.answer(serverId, 'POST /v3/automations/query', { select: input => ({ body: {
            automations: input && typeof input === 'object' && 'details' in input && input.details === true
                ? rows : rows.map(listed), nextCursor: null,
        } }) });
        for (const row of rows) home.answer(serverId, `GET /v3/automations/${row.id}`, { select: () => ({
            body: rows.find(current => current.id === row.id),
        }) });
        const hook = await renderHook(() => useWorkflowTriggerSets({ scope: 'account_all' }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('ready'));
        expect(hook.getCurrent().sets).toHaveLength(70);
        const details = () => home.requests.filter(request => /^\/v3\/automations\/cold-rule-/.test(request.path));
        expect(details()).toHaveLength(0);
        expect(home.requests.filter(request => request.path.split('?')[0] === '/v3/automations/query')).toHaveLength(1);
        rows = rows.map((row, index) => index === 0 ? { ...automation(row.id, 2, false), triggers: row.triggers } : row);
        await act(async () => hook.getCurrent().retry());
        await waitForHomeGovernance(() => expect(hook.getCurrent().sets[0]).toMatchObject({ revision: 2, enabled: false }));
        expect(details()).toHaveLength(0);
        expect(home.requests.filter(request => request.path.split('?')[0] === '/v3/automations/query')).toHaveLength(2);
    });

    it('clears a resumed schedule in its mounted Account without waiting for another read', async () => {
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { resumeMonitoringMetricCheck } = await import('@/components/workflows/checks/monitoringMetricChecks');
        const automationId = 'resumed-schedule';
        const triggerId = '00000000-0000-4000-8000-000000000001';
        const trigger = createWorkflowAutomationDetailFixture({ id: automationId, revision: 1, triggerId }).triggers[0];
        const pausedUntil = Date.now() + 60_000;
        const row = { ...automation(automationId), triggers: [{ ...trigger, pausedUntil, updatedAt: 2 }] };
        const resumed = { ...row, triggers: [{ ...trigger, nextRunAt: pausedUntil + 60_000, updatedAt: 3 }] };
        home.answer(serverId, 'POST /v3/automations/query', { body: { automations: [row], nextCursor: null } });
        home.answer(serverId, `GET /v3/automations/${automationId}`, { body: row });
        home.answer(serverId, `PATCH /v3/automations/${automationId}/triggers`, { select: input => {
            expect(input).toEqual({ triggerId, expectedRevision: 1, pausedUntil: null });
            return { body: resumed };
        } });
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the mounted Account lifetime');
        const hook = await renderHook(() => useWorkflowTriggerSets({ scope: 'account_all' }, lifetime));
        const getSchedule = () => hook.getCurrent().sets.find(set => set.automationId === automationId)?.triggers[0];
        await waitForHomeGovernance(() => expect(getSchedule()).toMatchObject({ id: triggerId, pausedUntil }));

        const nextRead = createDeferred<void>();
        home.answer(serverId, 'POST /v3/automations/query', {
            body: { automations: [resumed], nextCursor: null }, respondAfter: nextRead.promise,
        });
        try {
            await act(async () => { await resumeMonitoringMetricCheck({ automationId, triggerId }, lifetime); });
            expect(getSchedule()).not.toHaveProperty('pausedUntil');
            expect(getSchedule()).toMatchObject({ id: triggerId, revision: 1, nextRunAt: pausedUntil + 60_000 });
            expect(hook.getCurrent().sets[0]?.revision).toBe(1);
        } finally {
            await hook.unmount();
            nextRead.resolve();
        }
    });

    it('reuses a covered empty Account trigger query across warm remounts', async () => {
        home.answer(serverId, 'POST /v3/automations/query', { body: { automations: [], nextCursor: null } });
        const reads = () => home.requests.filter(request => request.path.split('?')[0] === '/v3/automations/query').length;
        const read = () => useWorkflowTriggerSets({ scope: 'account_all' });
        const first = await renderHook(read);
        await waitForHomeGovernance(() => expect(first.getCurrent()).toMatchObject({ status: 'ready', sets: [] }));
        expect(reads()).toBe(1);
        await first.unmount();

        for (let open = 0; open < 3; open++) {
            const before = reads();
            const remounted = await renderHook(read);
            expect(remounted.getCurrent()).toMatchObject({ status: 'ready', sets: [] });
            expect(reads()).toBe(before);
            await remounted.unmount();
        }
        expect(reads() - 1).toBe(0);

        const retried = await renderHook(read);
        home.answer(serverId, 'POST /v3/automations/query', { status: 503, body: { error: 'storage_unavailable' } });
        await act(async () => retried.getCurrent().retry());
        await waitForHomeGovernance(() => expect(retried.getCurrent().status).toBe('failed'));
        expect(reads()).toBe(2);
        home.answer(serverId, 'POST /v3/automations/query', { body: { automations: [], nextCursor: null } });
        await act(async () => retried.getCurrent().retry());
        await waitForHomeGovernance(() => expect(retried.getCurrent().status).toBe('ready'));
        expect(reads()).toBe(3);
        await retried.unmount();
        await renderHook(read);
        expect(reads()).toBe(3);
    });

    it('re-reads once after a push while closed and keeps the held sets ready during refresh', async () => {
        let rows = ['kept-a', 'kept-b'].map((id, index) => {
            const row = automation(id);
            return { ...row, triggers: createWorkflowAutomationDetailFixture({ id, revision: 1,
                triggerId: `00000000-0000-4000-8000-00000000010${index}` }).triggers };
        });
        let held: Promise<void> | undefined;
        home.answer(serverId, 'POST /v3/automations/query', { select: () => ({
            body: { automations: rows, nextCursor: null }, ...(held ? { respondAfter: held } : {}),
        }) });
        const reads = () => home.requests.filter(request => request.path.split('?')[0] === '/v3/automations/query').length;
        const first = await renderHook(() => useWorkflowTriggerSets({ scope: 'account_all' }));
        await waitForHomeGovernance(() => expect(first.getCurrent().status).toBe('ready'));
        expect(first.getCurrent().sets).toHaveLength(2);
        await first.unmount();

        await act(async () => publishHomeAccountChange(serverId, ['unrelated-session'], { source: 'socket', changeKinds: ['session'] }));
        const unchanged = await renderHook(() => useWorkflowTriggerSets({ scope: 'account_all' }));
        expect(reads()).toBe(1);
        await unchanged.unmount();

        rows = rows.map((row, index) => index === 0 ? { ...automation(row.id, 2, false), triggers: row.triggers } : row);
        await act(async () => publishHomeAccountChange(serverId, ['kept-a'], { feedPageConsumed: true, changeKinds: ['automation'] }));
        const reread = createDeferred<void>(); held = reread.promise;
        const seen: Array<Readonly<{ status: string; count: number }>> = [];
        const second = await renderHook(() => {
            const read = useWorkflowTriggerSets({ scope: 'account_all' });
            seen.push({ status: read.status, count: read.sets.length });
            return read;
        });
        await waitForHomeGovernance(() => expect(reads()).toBe(2));
        expect(seen[0]).toEqual({ status: 'ready', count: 2 });
        expect(seen.every(entry => entry.status === 'ready' && entry.count === 2)).toBe(true);
        await act(async () => reread.resolve());
        await waitForHomeGovernance(() => expect(second.getCurrent().sets[0]).toMatchObject({ revision: 2, enabled: false }));
        expect(reads()).toBe(2);
        expect(home.requests.filter(request => request.path === '/v3/automations')).toHaveLength(0);
        await second.unmount();
        await renderHook(() => useWorkflowTriggerSets({ scope: 'account_all' }));
        expect(reads()).toBe(2);
    });

    it('does not settle a cancelled Account query or reuse coverage after the Account lifetime retires', async () => {
        const delayed = createDeferred<void>();
        home.answer(serverId, 'POST /v3/automations/query', { body: { automations: [], nextCursor: null }, respondAfter: delayed.promise });
        const reads = () => home.requests.filter(request => request.path.split('?')[0] === '/v3/automations/query').length;
        const read = () => useWorkflowTriggerSets({ scope: 'account_all' });
        const first = await renderHook(read);
        try {
            await waitForHomeGovernance(() => expect(reads()).toBe(1));
            await first.unmount();
        } finally {
            await act(async () => delayed.resolve());
        }
        home.answer(serverId, 'POST /v3/automations/query', { body: { automations: [], nextCursor: null } });
        const second = await renderHook(read);
        await waitForHomeGovernance(() => expect(second.getCurrent().status).toBe('ready'));
        expect(reads()).toBe(2);
        await second.unmount();

        retireActiveServerAccountScopeLifetime();
        await renderHook(read);
        await waitForHomeGovernance(() => expect(reads()).toBe(3));
    });

    it.each([false, true])('selects one managed target without opening a thousand known unrelated definitions (legacy relationship: %s)', async legacyRelationship => {
        const managedTarget = { homeId: 'home-managed', managedId: 'managed-one' };
        const definition = createWorkflowDefinitionFixture({ blocks: [{ kind: 'action', id: 'stop-managed',
            actionId: 'machines.managed.power.set', input: { homeId: { kind: 'literal', value: managedTarget.homeId },
                managedId: { kind: 'literal', value: managedTarget.managedId }, when: { kind: 'literal', value: 'after-idle' },
                intent: { kind: 'literal', value: 'stop' } } }] });
        const row = AutomationDefinitionDetailSchema.parse({ ...automation('managed-rule'), ...(legacyRelationship ? {} : { managedTarget }),
            executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null, workflow: { t: 'plain', v: {
                workspace: { directory: '/repo' }, executionTarget: { kind: 'detached_run' }, inlineDefinition: definition } } },
            triggers: [{ id: '11111111-1111-4111-8111-111111111111', revision: 1, enabled: true, createdAt: 1, updatedAt: 1,
                kind: 'runLifecycle', source: { kind: 'workflow_run', runId: 'birth-run' }, condition: 'terminal',
                remainingOccurrences: 1, status: { state: 'waiting', runId: null }, triggerDefinitionEnvelope: null }] });
        const unrelated = Array.from({ length: 1000 }, (_, index) => AutomationDefinitionDetailSchema.parse({
            ...automation(`unrelated-${index}`), managedTarget: null,
        }));
        const legacyOther = automation('legacy-other');
        const inventory = [...unrelated, row, legacyOther];
        const select = (raw: unknown) => ({ body: raw && typeof raw === 'object' && 'details' in raw && raw.details === true
            ? selectWorkflowAutomationDetailsFixture(inventory, raw) : selectWorkflowAutomationListFixture(inventory, raw) });
        home.answer(serverId, 'GET /v3/automations', { select: (_raw, request) => select(Object.fromEntries(new URL(request.url).searchParams)) });
        home.answer(serverId, 'POST /v3/automations/query', { select });
        for (const value of inventory) home.answer(serverId, `GET /v3/automations/${value.id}`, { body: value });
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the real Account lifetime');
        const hook = await renderHook(() => useWorkflowTriggerSets({ managedTarget }, lifetime));
        await waitForHomeGovernance(() => expect(hook.getCurrent().status).not.toBe('loading'));
        if (hook.getCurrent().status === 'failed') await listWorkflowTriggerSets({ managedTarget });
        expect(hook.getCurrent().status).toBe('ready');
        expect(hook.getCurrent().sets).toMatchObject([{ automationId: row.id }]);
        expect(home.requests.filter(request => request.path.startsWith('/v3/automations/unrelated-'))).toHaveLength(0);
        expect(home.requests.filter(request => request.path.split('?')[0] === '/v3/automations/query')).toHaveLength(1);
        expect(home.requests.filter(request => request.path === `/v3/automations/${row.id}`)).toHaveLength(0);
        expect(home.requests.filter(request => request.path === '/v3/automations/legacy-other')).toHaveLength(0);
        const known = hook.getCurrent().sets;
        home.answer(serverId, 'POST /v3/automations/query', { status: 503, body: { error: 'storage_unavailable' } });
        await act(async () => hook.getCurrent().retry());
        await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('failed'));
        expect(hook.getCurrent().sets).toBe(known);
        home.answer(serverId, 'POST /v3/automations/query', { select });
        await act(async () => hook.getCurrent().retry());
        await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('ready'));
        // A locked unknown candidate cannot prove that this Machine has no rule.
        inventory[inventory.length - 1] = AutomationDefinitionDetailSchema.parse({ ...legacyOther,
            executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null, workflow: { t: 'encrypted', c: 'sealed-fixture' } } });
        await act(async () => hook.getCurrent().retry());
        await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('failed'));
        expect(hook.getCurrent().sets).toBe(known);
        inventory[inventory.length - 1] = legacyOther;
        await act(async () => hook.getCurrent().retry());
        await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('ready'));
        expect(home.requests.filter(request => request.path.startsWith('/v3/automations')
            && request.path.split('?')[0] !== '/v3/automations/query' && request.input !== null)).toHaveLength(0);
        await act(async () => retireActiveServerAccountScopeLifetime());
        await waitForHomeGovernance(() => expect(hook.getCurrent().sets).toEqual([]));
        expect(hook.getCurrent().status).not.toBe('ready');
    });
    it('moves a raw Automation API retarget between workflow readers while preserving the trigger Action refusal', async () => {
        const firstId = '00000000-0000-4000-8000-000000000005';
        const secondId = '00000000-0000-4000-8000-000000000006';
        const definition = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        } });
        for (const definitionId of [firstId, secondId]) {
            await home.artifacts(serverId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({ id: definitionId,
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                header: encodePlainArtifactStoredContent(WorkflowDefinitionArtifactHeaderV1Schema.parse({ kind: 'workflow-definition.v1',
                    definitionId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Saved workflow' }, previewSteps: [] })),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify(WorkflowDefinitionArtifactBodyV1Schema.parse({
                    kind: 'workflow-definition.v1', definition })) }),
            }) });
        }
        let row = AutomationDefinitionDetailSchema.parse({ ...automation('retargeted-set'), workflowDefinitionId: firstId,
            executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null,
                workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' } } } } });
        home.answer(serverId, '/v3/automations', { select: (_input, request) => ({ body: {
            automations: new URL(request.url).searchParams.get('workflowDefinitionId') === row.workflowDefinitionId ? [listed(row)] : [],
            nextCursor: null,
        } }) });
        home.answer(serverId, 'GET /v3/automations/retargeted-set', { select: () => ({ body: row }) });
        home.answer(serverId, 'PATCH /v3/automations/retargeted-set', { select: input => {
            const request = AutomationDefinitionPatchRequestSchema.parse(input);
            // The real PATCH owner retains the template revision when only its row target changes.
            row = AutomationDefinitionDetailSchema.parse({ ...row, workflowDefinitionId: request.workflowDefinitionId });
            return { body: row };
        } });
        const hook = await renderHook(() => ({ first: useWorkflowTriggerSets({ workflow: firstId }),
            second: useWorkflowTriggerSets({ workflow: secondId }) }));
        await waitForHomeGovernance(() => {
            expect(hook.getCurrent().first.sets).toMatchObject([{ automationId: row.id }]);
            expect(hook.getCurrent().second.status).toBe('ready');
        });
        expect(hook.getCurrent().second.sets).toEqual([]);
        await expect(updateWorkflowTrigger({ automationId: row.id, expectedRevision: 1,
            patch: { target: { kind: 'workflow', ref: secondId } } })).rejects.toMatchObject({ rawCode: 'invalid_input' });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { updateAutomationDefinition } = await import('@/sync/api/automations/apiAutomations');
        const credentials = await TokenStorage.getCredentialsForServerUrl(getActiveServerSnapshot().serverUrl);
        if (!credentials) throw new Error('Expected the real Home credential fixture');
        await act(async () => { await updateAutomationDefinition(credentials, row.id,
            { expectedTemplateVersion: 1, workflowDefinitionId: secondId }); });
        await act(async () => hook.getCurrent().second.retry());
        await waitForHomeGovernance(() => expect(hook.getCurrent().second.sets).toMatchObject([{ automationId: row.id,
            revision: 1, health: 'available', target: { kind: 'workflow', ref: secondId } }]));
        expect(hook.getCurrent().first.sets).toEqual([]);
    });
    it('retains the authoritative delete revision when an already-committed update ACK arrives late', async () => {
        let row: ReturnType<typeof automation> | null = automation('delayed-ack', 10);
        home.answer(serverId, '/v3/automations', { body: { automations: [listed(row)], nextCursor: null } });
        home.answer(serverId, 'GET /v3/automations/delayed-ack', { select: () => row ? { body: row } : { status: 404, body: { error: 'automation_not_found' } } });
        const [set] = await listWorkflowTriggerSets({ scope: 'account_inline' });
        expect(set?.revision).toBe(10);
        const pending = createDeferred<void>();
        home.answer(serverId, 'PUT /v3/automations/delayed-ack', { select: input => {
            const request = AutomationDefinitionReconcileRequestSchema.parse(input);
            expect(request).toMatchObject({ expectedTemplateVersion: 10, enabled: false });
            row = AutomationDefinitionDetailSchema.parse({ ...automation('delayed-ack', 11, request.enabled),
                ...(request.executionRecipe === undefined ? {} : { executionRecipe: request.executionRecipe }) });
            return { body: row, respondAfter: pending.promise };
        } });
        const updated = updateWorkflowTrigger({ automationId: 'delayed-ack', expectedRevision: 10, patch: { enabled: false } });
        await waitForHomeGovernance(() => expect(row?.templateVersion).toBe(11));
        home.answer(serverId, 'DELETE /v3/automations/delayed-ack', { select: () => { row = null; return { body: { ok: true, removedRevision: 11 } }; } });
        await removeWorkflowTrigger({ automationId: 'delayed-ack' });
        storage.getState().applyWorkflowTriggerSetPage({ queryKey: 'account_inline', sets: [] });
        await act(async () => pending.resolve()); await updated;
        expect(storage.getState().workflowTriggerSetsById['delayed-ack']).toBeUndefined();
        expect(storage.getState().workflowTriggerSetIdsByQuery.account_inline).toEqual([]);
    });

    it('removes a Manual set from every cached membership without changing other sets or Run history', async () => {
        const manual = automation('retained-manual', 3, false); const other = automation('unrelated', 3, false);
        home.answer(serverId, '/v3/automations', { body: { automations: [listed(manual), listed(other)], nextCursor: null } });
        home.answer(serverId, '/v3/automations/retained-manual', { body: manual });
        home.answer(serverId, '/v3/automations/unrelated', { body: other });
        const sets = await listWorkflowTriggerSets({ scope: 'account_inline' });
        storage.getState().applyWorkflowTriggerSetPage({ queryKey: 'account_all', sets });
        const unrelated = storage.getState().workflowTriggerSetsById.unrelated;
        const history = { 'past-run': workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: 'past-run', state: 'succeeded', origin: { kind: 'automation', automationId: manual.id } })) };
        storage.setState({ workflowRunsById: history });
        home.answer(serverId, 'DELETE /v3/automations/retained-manual', { body: { ok: true } });
        expect(await removeWorkflowTrigger({ automationId: manual.id })).toEqual({ automationId: manual.id, deleted: true });
        expect(storage.getState().workflowTriggerSetsById).toEqual({ unrelated });
        expect(storage.getState().workflowTriggerSetIdsByQuery).toEqual({ account_inline: ['unrelated'], account_all: ['unrelated'] });
        expect(storage.getState().workflowRunsById).toBe(history);
    });

    it('reads the addressed Home and retains its facts on failed refresh without publishing into the focused Home', async () => {
        const targetId = serverId; const serverIds = [targetId]; const row = automation('addressed-rule');
        home.answer(targetId, '/v3/automations', { body: { automations: [listed(row)], nextCursor: null } });
        home.answer(targetId, '/v3/automations/addressed-rule', { body: row });
        const focused = await home.addHome({ name: 'Focused Home', serverUrl: 'https://trigger-read-focused.test', accountId: 'focused-owner' });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        storage.setState({ profileScope: { serverId: focused, accountId: 'focused-owner' }, workflowTriggerSetsById: {}, workflowTriggerSetIdsByQuery: {} });
        const hook = await renderHook(() => {
            const scopes = useServerCredentialAccountScopeStates(serverIds);
            const binding = scopes.get(resolveServerProfileScopeIdForIdentifier(targetId))?.binding ?? null;
            return useWorkflowTriggerSets({ scope: 'account_inline' }, binding);
        });
        await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('ready'));
        const recipe = AutomationStoredWorkflowDefinitionRecipeV2Schema.parse(row.executionRecipe);
        if (recipe.workflow.t !== 'plain') throw new Error('Expected plain fixture content');
        const context = AutomationStoredWorkflowDefinitionV2Schema.parse(recipe.workflow.v);
        expect(hook.getCurrent().sets).toMatchObject([{ automationId: row.id, revision: row.templateVersion, enabled: row.enabled,
            scopeSessionId: null, health: 'available', target: { kind: 'inline', definition: context.inlineDefinition }, context,
            placements: [{ machineId: 'machine-a', directory: '/repo' }], project: { machineId: 'machine-a', directory: '/repo' }, triggers: [] }]);
        const known = hook.getCurrent().sets;
        const readsBeforeForeignReceipt = home.requests.filter(request => request.path.startsWith('/v3/automations')).length;
        await act(async () => hook.getCurrent().acknowledge({ ...known[0]!, automationId: 'other-definition-trigger',
            target: { kind: 'workflow', ref: '00000000-0000-4000-8000-000000000009' } }));
        expect(hook.getCurrent().sets).toBe(known);
        expect(home.requests.filter(request => request.path.startsWith('/v3/automations'))).toHaveLength(readsBeforeForeignReceipt);
        expect(home.requests.filter(request => request.path.startsWith('/v3/automations')).every(request => request.serverId === targetId)).toBe(true);
        expect(storage.getState().workflowTriggerSetsById).toEqual({});
        home.answer(targetId, '/v3/automations', { status: 503, body: { error: 'storage_unavailable' } });
        await act(async () => publishHomeAccountChange(targetId));
        await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('failed')); expect(hook.getCurrent().sets).toBe(known);
        const retry = createDeferred<void>();
        home.answer(targetId, '/v3/automations', { body: { automations: [listed(row)], nextCursor: null }, respondAfter: retry.promise });
        await act(async () => hook.getCurrent().retry()); expect(hook.getCurrent().sets).toBe(known);
        await act(async () => retry.resolve()); await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('ready'));
        expect(storage.getState().profileScope?.accountId).toBe('focused-owner');
        const retiredAcknowledge = hook.getCurrent().acknowledge;
        home.answer(targetId, '/v3/automations', { body: { automations: [], nextCursor: null } });
        await act(async () => home.switchAccount(targetId, 'replacement-owner'));
        await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('ready'));
        await act(async () => retiredAcknowledge({ ...known[0]!, revision: known[0]!.revision + 1 }));
        expect(hook.getCurrent().sets).toEqual([]);
    });

    it('reads a habit latest result from public summaries without a Run history window', async () => {
        const route = '/v3/automations/runs/workflow-storage';
        const lastRun = createWorkflowAutomationLastRunSummaryFixture({ id: 'habit-run', state: 'failed',
            attentionRequired: true, failureUnseen: true, createdAt: '2026-10-21T03:00:00.000Z' });
        home.answer(serverId, route, { body: {
            automationSummaries: [{ automationId: 'habit', lastRun }], remainingAutomationIds: [],
        } });
        const ids = ['habit']; const hook = await renderHook(() => useWorkflowAutomationSummaries(ids));
        await waitForHomeGovernance(() => expect(hook.getCurrent().summaries?.get('habit')?.lastRun).toEqual(lastRun));
        expect(home.requestsFor(route).map(request => request.input)).toEqual([
            expect.objectContaining({ operation: 'summaries', request: { automationIds: ids } }),
        ]);
        expect(storage.getState().workflowRunListWindows).toEqual({});
    });

    it('shares lower HTTP reads after independent Action admission without a cancelled caller aborting another', async () => {
        const pending = createDeferred<void>();
        home.answer(serverId, '/v3/automations', { body: { automations: [], nextCursor: null }, respondAfter: pending.promise });
        const controller = new AbortController();
        const retired = listWorkflowTriggerSets({ scope: 'account_all' }, { signal: controller.signal }).catch(() => 'aborted');
        // Explicit caller context keeps this a distinct Action invocation. Only
        // its admitted Account transport may join the native caller's read.
        const live = listWorkflowTriggerSets({ scope: 'account_all' }, {
            context: { surface: 'ui', authority: 'present_user' },
        });
        // Attach a terminal observer before a failing request-count assertion,
        // so cleanup cannot leave a retired Action as an unhandled rejection.
        void live.catch(() => {});
        try {
            await waitForHomeGovernance(() => expect(home.requests.some(request => request.path.startsWith('/v3/automations'))).toBe(true));
            await act(async () => { for (let turn = 0; turn < 30; turn++) await Promise.resolve(); });
            expect(home.requests.filter(request => request.path.startsWith('/v3/automations'))).toHaveLength(1);
            controller.abort(); await act(async () => pending.resolve());
            expect(await retired).toBe('aborted'); expect(await live).toEqual([]);
        } finally { pending.resolve(); await Promise.allSettled([retired, live]); }
    });

    it.each([false, true])('does not rerender or refetch for unrelated Run and invocation facts (addressed: %s)', async (addressed) => {
        home.answer(serverId, '/v3/automations', { body: { automations: [], nextCursor: null } });
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const lifetime = captureActiveServerAccountScopeLifetime();
        let renders = 0;
        const hook = await renderHook(() => { renders++; return useWorkflowTriggerSets({ scope: 'account_all' }, addressed ? lifetime : undefined); });
        await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('ready'));
        const before = renders; const reads = home.requests.filter(request => request.path.startsWith('/v3/automations')).length;
        await act(async () => storage.setState({ workflowRunsById: {}, workflowRunInvocationsByRunId: {} }));
        expect(renders).toBe(before); expect(home.requests.filter(request => request.path.startsWith('/v3/automations'))).toHaveLength(reads);
    });

    it.each(['hidden', 'null'] as const)('does no addressed trigger work on an Account wake while %s', async mode => {
        home.answer(serverId, '/v3/automations', { body: { automations: [], nextCursor: null } });
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected a real Account lifetime');
        const hook = await renderHook((presented: boolean) => useWorkflowTriggerSets(
            presented || mode === 'hidden' ? { scope: 'account_all' } : null, lifetime,
            { demanded: presented || mode === 'null' },
        ), { initialProps: true });
        const reads = () => home.requests.filter(request => request.path.split('?')[0] === '/v3/automations/query').length;
        await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('ready'));
        expect(reads()).toBe(1);
        await hook.rerender(false);
        const changed = automation('trigger-a');
        home.answer(serverId, '/v3/automations', { body: { automations: [listed(changed)], nextCursor: null } });
        home.answer(serverId, '/v3/automations/trigger-a', { body: changed });
        const wakeRenders = vi.fn();
        const unsubscribe = hook.subscribe(wakeRenders);
        try {
            await act(async () => publishHomeAccountChange(serverId, ['trigger-a'], { source: 'socket', changeKinds: ['automation'] }));
            const hiddenRenders = wakeRenders.mock.calls.length;
            expect(reads()).toBe(1);
            await hook.rerender(true);
            await waitForHomeGovernance(() => expect(hook.getCurrent().sets.map(set => set.automationId)).toEqual(['trigger-a']));
            expect(reads()).toBe(2);
            expect(hiddenRenders).toBe(0);
        } finally {
            unsubscribe();
            await hook.unmount();
        }
    });

    it('keeps addressed trigger demand through unrelated Home wakes and refreshes relevant, unknown and reconnect wakes', async () => {
        const pending = createDeferred<void>();
        home.answer(serverId, '/v3/automations', { body: { automations: [], nextCursor: null }, respondAfter: pending.promise });
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const lifetime = captureActiveServerAccountScopeLifetime();
        const hook = await renderHook(() => useWorkflowTriggerSets({ scope: 'account_all' }, lifetime));
        const reads = () => home.requests.filter(request => request.path.startsWith('/v3/automations')).length;
        await waitForHomeGovernance(() => expect(reads()).toBe(1));
        const baseline = reads();
        try {
            for (let cursor = 0; cursor < 12; cursor++) {
                await act(async () => publishHomeAccountChange(serverId, [`session-${cursor}`], { source: 'socket', changeKinds: ['session'] }));
            }
            expect(reads()).toBe(baseline);
            await act(async () => pending.resolve());
            await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('ready'));
            expect(reads()).toBe(baseline);
            // The publisher and subscription must agree on domain relevance. A
            // foreign Home Automation is the mis-bound routing negative case.
            await act(async () => publishHomeAccountChange('https://foreign-home.test', ['trigger-a'], { source: 'socket', changeKinds: ['automation'] }));
            expect(reads()).toBe(baseline);
            for (const details of [{ source: 'socket', changeKinds: ['automation'] }, {}, { source: 'connected' }] as const) {
                const previous = reads();
                await act(async () => publishHomeAccountChange(serverId, ['trigger-a'], details));
                await waitForHomeGovernance(() => expect(reads()).toBe(previous + 1));
                await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('ready'));
            }
        } finally {
            pending.resolve();
            await hook.unmount();
        }
    });
    it('shows the outcome of an already spent one-time schedule when its Run summary is pushed', async () => {
        const { buildAutomationRunSummaryChangeEntityIdV1 } = await import('@happier-dev/protocol/changes');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { publishHomeAccountChangeWake } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { presentSpentOnceSchedule } = await import('@/components/workflows/triggers/triggerSchedule');
        const workflow = '00000000-0000-4000-8000-000000000250';
        const triggerId = '00000000-0000-4000-8000-000000000251';
        const automationId = 'once-schedule';
        const scheduledAt = 1_798_390_000_000;
        const setup = createWorkflowAutomationDetailFixture({ id: automationId, revision: 1, workflowDefinitionId: workflow, triggerId });
        const detail = AutomationDefinitionDetailSchema.parse({ ...setup,
            triggers: [{ ...setup.triggers[0], schedule: { kind: 'once', scheduledAt }, remainingOccurrences: 0 }],
        });
        let current = detail;
        home.answer(serverId, 'POST /v3/automations/query', { select: raw => ({ body: raw && typeof raw === 'object' && 'details' in raw && raw.details === true
            ? selectWorkflowAutomationDetailsFixture([current], raw) : selectWorkflowAutomationListFixture([current], raw) }) });
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected a real Account lifetime');
        const hook = await renderHook(() => useWorkflowTriggerSets({ workflow }, lifetime));
        const outcome = () => {
            const trigger = hook.getCurrent().sets[0]?.triggers[0];
            return trigger ? presentSpentOnceSchedule(trigger)?.state : undefined;
        };
        const reads = () => home.requests.filter(request => request.path === '/v3/automations/query').length;
        const wake = (id: string) => act(async () => {
            const change = publishHomeAccountChangeWake(serverId, { t: 'account-change', changeKinds: ['automation'],
                entityIds: [buildAutomationRunSummaryChangeEntityIdV1(id, 'run-once')] }, 'socket');
            expect(change.workflowTriggersAffect).toBe(false);
        });
        try {
            await waitForHomeGovernance(() => expect(outcome()).toBe('unknown'));
            const baseline = reads();
            current = AutomationDefinitionDetailSchema.parse({ ...detail, scheduleOccurrences: [{
                triggerId, triggerRevision: 1, scheduledFor: scheduledAt, held: false, startedAt: scheduledAt, runState: 'succeeded',
            }] });
            await wake('other-schedule');
            expect(reads()).toBe(baseline);
            await wake(automationId);
            await waitForHomeGovernance(() => expect(outcome()).toBe('done'));
        } finally {
            await hook.unmount();
        }
    });

    it('re-reads addressed triggers only for Artifact rows that can be saved workflows', async () => {
        const { planSyncActionsFromChanges, plannedChangesAffectWorkflowTriggers } = await import('@/sync/runtime/orchestration/changesPlanner');
        const { publishHomeAccountChangeWake } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { deriveArtifactStoredKindV1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
        home.answer(serverId, '/v3/automations', { body: { automations: [], nextCursor: null } });
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const lifetime = captureActiveServerAccountScopeLifetime();
        const hook = await renderHook(() => useWorkflowTriggerSets({ scope: 'account_all' }, lifetime));
        const reads = () => home.requests.filter(request => request.path.startsWith('/v3/automations')).length;
        await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('ready'));
        const baseline = reads();
        try {
            // A busy Account writes Runs, Discussions and documents all the time; a trigger names only saved workflows.
            const unrelated = ['workflow-run.v1', 'document', 'discussion.v1'].map(kind => deriveArtifactStoredKindV1({ kind }));
            for (let index = 0; index < 6; index += 1) {
                const entityId = `artifact-${index}`;
                const artifactKinds = [unrelated[index % unrelated.length]!];
                const planned = planSyncActionsFromChanges([{ kind: 'artifact', entityId, cursor: index + 1, changedAt: 1, hint: { artifactKinds } }]);
                await act(async () => {
                    publishHomeAccountChangeWake(serverId, { t: 'account-change', changeKinds: ['artifact'], entityIds: [entityId], artifactKinds }, 'socket');
                    publishHomeAccountChange(serverId, [entityId], { feedPageConsumed: true, changeKinds: ['artifact'],
                        workflowTriggersAffect: plannedChangesAffectWorkflowTriggers(planned) });
                });
                await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('ready'));
            }
            expect(reads() - baseline).toBe(0);
            // A saved workflow changed: a trigger naming it shows it, so the triggers are read again.
            await act(async () => { publishHomeAccountChangeWake(serverId, { t: 'account-change', changeKinds: ['artifact'], entityIds: ['saved-workflow'],
                artifactKinds: [deriveArtifactStoredKindV1({ kind: 'workflow-definition.v1' })] }, 'socket'); });
            await waitForHomeGovernance(() => expect(reads()).toBe(baseline + 1));
        } finally {
            await hook.unmount();
        }
    });

    it('keeps focused account_all settlement across pre-feed Artifact pushes and non-trigger classified feeds while still invalidating on gap/recovery and trigger changes (W8-FIN-02)', async () => {
        home.answer(serverId, '/v3/automations', { body: { automations: [], nextCursor: null } });
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected a real Account lifetime');
        const hook = await renderHook(() => useWorkflowTriggerSets({ scope: 'account_all' }));
        const reads = () => home.requests.filter(request => request.path.startsWith('/v3/automations')).length;
        await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('ready'));
        const baseline = reads();
        expect(storage.getState().hasSettledFocusedAccountTriggerRead(lifetime)).toBe(true);
        try {
            // Pre-feed Artifact socket push (awaiting classified feed) and non-trigger classified feeds must not invalidate focused settlement.
            await act(async () => {
                publishHomeAccountChange(serverId, ['art-pre-feed'], { source: 'socket', changesCatchUp: true, changeKinds: ['artifact'] });
                publishHomeAccountChange(serverId, ['sess-1'], { feedPageConsumed: true, changeKinds: ['session'] });
                publishHomeAccountChange(serverId, ['mach-1'], { feedPageConsumed: true, changeKinds: ['machine'] });
                publishHomeAccountChange(serverId, ['kv-1'], { feedPageConsumed: true, changeKinds: ['kv'] });
            });
            await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('ready'));
            expect(storage.getState().hasSettledFocusedAccountTriggerRead(lifetime)).toBe(true);
            expect(reads()).toBe(baseline);

            // Gap/recovery wakes (snapshot & unscoped catch-up-pending) and classified trigger changes must still re-walk.
            for (const details of [
                { source: 'snapshot' as const },
                { source: 'catch-up-pending' as const },
                { feedPageConsumed: true as const, changeKinds: ['automation' as const] },
            ]) {
                const before = reads();
                await act(async () => publishHomeAccountChange(serverId, details.feedPageConsumed ? ['trigger-a'] : undefined, details));
                await waitForHomeGovernance(() => expect(reads()).toBe(before + 1));
                await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('ready'));
            }
        } finally {
            await hook.unmount();
        }
    });

    it('runs only 1 account_all POST /v3/automations/query walk when syncAutomations and useWorkflowTriggerSets both run on J1 cold, 0 on idle non-automation wakes, and 1 on real automation change (W8-FIN-02)', async () => {
        const row = automation('dual-walker-a');
        home.answer(serverId, 'POST /v3/automations/query', { body: { automations: [row], nextCursor: null } });
        const { fetchAndApplyAutomations } = await import('@/sync/engine/automations/syncAutomations');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected a real Account lifetime');
        const credentials = { token: createAccountTokenForTests('account-one', { currentAccount: true }) };
        const queryReads = () => home.requests.filter(request => request.path.split('?')[0] === '/v3/automations/query').length;

        // 1) syncAutomations walks POST /v3/automations/query with includePrivateDefinitions: true.
        await fetchAndApplyAutomations({
            credentials,
            includePrivateDefinitions: true,
            applyAutomations: (automations, nextCursor, options) => storage.getState().applyAutomations(automations, nextCursor, options),
            appendAutomations: (cursor, token, automations, nextCursor, options) => storage.getState().appendAutomations(cursor, token, automations, nextCursor, options),
        });
        expect(queryReads()).toBe(1);

        // 2) Mounting useWorkflowTriggerSets('account_all') on the same focused Account reuses the store's complete census: still 1 walk total!
        const hook = await renderHook(() => useWorkflowTriggerSets({ scope: 'account_all' }));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('ready'));
            expect(hook.getCurrent().sets.map(set => set.automationId)).toEqual(['dual-walker-a']);
            expect(queryReads()).toBe(1);

            // 3) Idle non-automation /v2/changes wakes trigger 0 walks.
            await act(async () => {
                publishHomeAccountChange(serverId, ['sess-idle'], { feedPageConsumed: true, changeKinds: ['session'] });
                publishHomeAccountChange(serverId, ['mach-idle'], { feedPageConsumed: true, changeKinds: ['machine'] });
                publishHomeAccountChange(serverId, ['art-idle'], { source: 'socket', changesCatchUp: true, changeKinds: ['artifact'] });
            });
            await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('ready'));
            expect(queryReads()).toBe(1);

            // 4) A real automation change triggers 1 fresh walk.
            const updated = automation('dual-walker-a', 2);
            home.answer(serverId, 'POST /v3/automations/query', { body: { automations: [updated], nextCursor: null } });
            await act(async () => {
                publishHomeAccountChange(serverId, ['dual-walker-a'], { feedPageConsumed: true, changeKinds: ['automation'] });
            });
            await waitForHomeGovernance(() => expect(queryReads()).toBe(2));
            await waitForHomeGovernance(() => expect(hook.getCurrent().sets[0]?.revision).toBe(2));
        } finally {
            await hook.unmount();
        }
    });

    it('coalesces concurrent cold-boot syncAutomations mid-walk (page 1 in flight) with useWorkflowTriggerSets account_all into 1 single multi-page walk (W8-FIN-02 W18B)', async () => {
        const serverUrl = getActiveServerSnapshot().serverUrl;
        const credentials = { token: createAccountTokenForTests('account-one', { currentAccount: true }) };
        home.answer(serverId, '/v2/sessions', { body: { sessions: [], nextCursor: null, hasNext: false } });
        const page1Row = automation('concurrent-page-1');
        const page2Row = automation('concurrent-page-2');
        const page1Gate = createDeferred<void>();
        const page1Started = createDeferred<void>();
        home.answer(serverId, 'POST /v3/automations/query', {
            select: async (input) => {
                const cursor = input && typeof input === 'object' && 'cursor' in input ? (input as { cursor?: string }).cursor : undefined;
                if (cursor === 'cursor-page-2') {
                    return { body: { automations: [page2Row], nextCursor: null } };
                }
                page1Started.resolve();
                await page1Gate.promise;
                return { body: { automations: [page1Row], nextCursor: 'cursor-page-2' } };
            },
        });
        const restored = await restoreServerAccountForTest({
            serverUrl, accountId: 'account-one', credentials,
            configureSocket: configureConnectedServerSocketBoundary, request: home.request,
        });
        const { sync } = await import('@/sync/syncEngine');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { retainAutomationDefinitionDetailsDemand } = await import('@/sync/domains/automations/automationReadDemand');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected a real Account lifetime');
        const releaseDemand = retainAutomationDefinitionDetailsDemand(lifetime);
        const queryReads = () => home.requests.filter(request => request.path.split('?')[0] === '/v3/automations/query').length;
        let hook: Awaited<ReturnType<typeof renderHook<ReturnType<typeof useWorkflowTriggerSets>>>> | null = null;
        try {
            // 1) Start syncAutomations (page 1 in flight, blocked on page1Gate).
            const syncWalk = sync.ensureAutomationsRead();
            await page1Started.promise;
            expect(queryReads()).toBe(1);

            // 2) Concurrently mount useWorkflowTriggerSets('account_all') while page 1 is STILL in flight.
            hook = await renderHook(() => useWorkflowTriggerSets({ scope: 'account_all' }));
            await act(async () => {
                await Promise.resolve();
                await Promise.resolve();
            });

            // 3) Release page 1 so the single canonical walk drains page 1 -> page 2.
            page1Gate.resolve();
            await syncWalk;
            await waitForHomeGovernance(() => expect(hook!.getCurrent().status).toBe('ready'));

            // Both pages must be projected, and ONLY 1 walk (2 page requests: page 1 + page 2) may have been issued.
            expect(hook.getCurrent().sets.map(set => set.automationId).sort()).toEqual(['concurrent-page-1', 'concurrent-page-2']);
            expect(queryReads()).toBe(2);

            // 4) Filtered listDetails inputs fail closed and bypass the unfiltered census (SECURITY-BATCH-66-FIN M2/L3).
            const { isUnfilteredAccountDetailCensusRequest } = await import('@/sync/ops/actions/workflowActionDeps');
            expect(isUnfilteredAccountDetailCensusRequest({})).toBe(true);
            expect(isUnfilteredAccountDetailCensusRequest({ cursor: undefined })).toBe(true);
            expect(isUnfilteredAccountDetailCensusRequest({ limit: 10 })).toBe(false);
            expect(isUnfilteredAccountDetailCensusRequest({ scope: 'account_inline' })).toBe(false);
            expect(isUnfilteredAccountDetailCensusRequest({ phase: 'after' })).toBe(false);

            const beforeFiltered = queryReads();
            await listWorkflowTriggerSets({ scope: 'account_inline' });
            expect(queryReads()).toBeGreaterThan(beforeFiltered);
        } finally {
            page1Gate.resolve();
            releaseDemand();
            if (hook) await hook.unmount();
            await restored.dispose();
        }
    });

    it('finishes in-flight multi-page account_all walk before running one coalesced trailing walk on mid-walk trigger changes, and ignores non-trigger wakes (W8-FIN-02 W19)', async () => {
        const serverUrl = getActiveServerSnapshot().serverUrl;
        const credentials = { token: createAccountTokenForTests('account-one', { currentAccount: true }) };
        home.answer(serverId, '/v2/sessions', { body: { sessions: [], nextCursor: null, hasNext: false } });
        let generation = 1;
        const page2Started = createDeferred<void>();
        const page2Gate = createDeferred<void>();
        let concurrentPage1DuringPage2 = false;
        let page2InFlight = false;
        const pageSequence: string[] = [];
        home.answer(serverId, 'POST /v3/automations/query', {
            select: async (input) => {
                const body = input && typeof input === 'object' ? input as Record<string, unknown> : {};
                const cursor = typeof body.cursor === 'string' ? body.cursor : 'p1';
                pageSequence.push(`${cursor}@g${generation}`);
                if (cursor === 'p1') {
                    if (page2InFlight) concurrentPage1DuringPage2 = true;
                    return { body: { automations: [automation('walk-p1', generation)], nextCursor: 'p2' } };
                }
                if (cursor === 'p2') {
                    if (generation === 1) {
                        page2InFlight = true;
                        page2Started.resolve();
                        await page2Gate.promise;
                        page2InFlight = false;
                    }
                    return { body: { automations: [automation('walk-p2', generation)], nextCursor: 'p3' } };
                }
                return { body: { automations: [automation('walk-p3', generation)], nextCursor: null } };
            },
        });
        const restored = await restoreServerAccountForTest({
            serverUrl, accountId: 'account-one', credentials,
            configureSocket: configureConnectedServerSocketBoundary, request: home.request,
        });
        const { sync } = await import('@/sync/syncEngine');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected a real Account lifetime');
        try {
            // 1) Start walk 1; pause while p2 is in flight.
            const walkPromise = sync.ensureCompleteFocusedAutomationDetails(lifetime);
            await page2Started.promise;

            // 2) Multiple mid-walk trigger-affecting changes + non-trigger wakes arrive during p2.
            generation = 2;
            const trailingRefresh = sync.refreshAutomations();
            publishHomeAccountChange(serverId, ['walk-p1'], { feedPageConsumed: true, changeKinds: ['automation'] });
            publishHomeAccountChange(serverId, ['sess-idle'], { feedPageConsumed: true, changeKinds: ['session'] });
            publishHomeAccountChange(serverId, ['walk-p2'], { feedPageConsumed: true, changeKinds: ['automation'] });
            await Promise.resolve();
            await Promise.resolve();

            // Must NOT restart from p1 concurrently while p2 is still paging!
            expect(concurrentPage1DuringPage2).toBe(false);

            // 3) Release p2 so walk 1 finishes p2 -> p3 cleanly, then runs exactly ONE trailing walk (p1 -> p2 -> p3).
            page2Gate.resolve();
            const result = await walkPromise;
            await trailingRefresh;

            expect(concurrentPage1DuringPage2).toBe(false);
            expect(pageSequence).toEqual(['p1@g1', 'p2@g1', 'p3@g2', 'p1@g2', 'p2@g2', 'p3@g2']);
            expect(result?.map(row => `${row.id}@${row.templateVersion}`).sort()).toEqual([
                'walk-p1@2', 'walk-p2@2', 'walk-p3@2',
            ]);
        } finally {
            page2Gate.resolve();
            await restored.dispose();
        }
    });

    it('keeps J5b scopeSessionId to 1 initial read and settles focused account_all without extra re-reads when account_all p1 applies mid-flight (W8-FIN-02 W19)', async () => {
        const serverUrl = getActiveServerSnapshot().serverUrl;
        const credentials = { token: createAccountTokenForTests('account-one', { currentAccount: true }) };
        home.answer(serverId, '/v2/sessions', { body: { sessions: [], nextCursor: null, hasNext: false } });
        const sessionRow = { ...automation('sess-trigger-1'), scopeSessionId: 'sess-j5b' };
        const accountRow = automation('acct-trigger-2');
        const scopedGate = createDeferred<void>();
        const scopedStarted = createDeferred<void>();
        const page2Gate = createDeferred<void>();
        const page2Started = createDeferred<void>();
        let scopedCalls = 0;
        let accountPage1Calls = 0;
        home.answer(serverId, 'POST /v3/automations/query', {
            select: async (input) => {
                const body = input && typeof input === 'object' ? input as Record<string, unknown> : {};
                if (body.scopeSessionId === 'sess-j5b') {
                    scopedCalls += 1;
                    scopedStarted.resolve();
                    await scopedGate.promise;
                    return { body: { automations: [sessionRow], nextCursor: null } };
                }
                if (body.cursor === 'p2') {
                    page2Started.resolve();
                    await page2Gate.promise;
                    return { body: { automations: [accountRow], nextCursor: null } };
                }
                accountPage1Calls += 1;
                return { body: { automations: [sessionRow], nextCursor: 'p2' } };
            },
        });
        const restored = await restoreServerAccountForTest({
            serverUrl, accountId: 'account-one', credentials,
            configureSocket: configureConnectedServerSocketBoundary, request: home.request,
        });
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected a real Account lifetime');
        const hook = await renderHook(() => ({
            scoped: useWorkflowTriggerSets({ lifetimeSession: { sessionId: 'sess-j5b' } }, lifetime),
            account: useWorkflowTriggerSets({ scope: 'account_all' }, lifetime),
        }));
        try {
            // Wait until account_all p1 has applied (so p2 starts) while scopeSessionId #1 is still in flight.
            await scopedStarted.promise;
            await page2Started.promise;
            await act(async () => {
                await Promise.resolve();
                await Promise.resolve();
            });

            // account_all p1 applying mid-walk must NOT abort/re-fire scopeSessionId!
            expect(scopedCalls).toBe(1);

            // Release scopeSessionId #1 first, then account_all p2.
            scopedGate.resolve();
            await waitForHomeGovernance(() => expect(hook.getCurrent().scoped.status).toBe('ready'));
            page2Gate.resolve();
            await waitForHomeGovernance(() => expect(hook.getCurrent().account.status).toBe('ready'));
            await act(async () => {
                await Promise.resolve();
                await Promise.resolve();
            });

            expect(scopedCalls).toBe(1);
            expect(accountPage1Calls).toBe(1);
            // Focused account_all census must be settled after its cold walk so re-demanding does not re-read artifacts.
            expect(storage.getState().hasSettledFocusedAccountTriggerRead(lifetime)).toBe(true);
        } finally {
            scopedGate.resolve();
            page2Gate.resolve();
            await hook.unmount();
            await restored.dispose();
        }
    });

    it('invalidates focusedAccountTriggerCensus on non-row trigger-affecting wakes arriving mid-walk (SEC68 M1)', async () => {
        const serverUrl = getActiveServerSnapshot().serverUrl;
        const credentials = { token: createAccountTokenForTests('account-one', { currentAccount: true }) };
        home.answer(serverId, '/v2/sessions', { body: { sessions: [], nextCursor: null, hasNext: false } });
        const page2Started = createDeferred<void>();
        const page2Gate = createDeferred<void>();
        home.answer(serverId, 'POST /v3/automations/query', {
            select: async (input) => {
                const body = input && typeof input === 'object' ? input as Record<string, unknown> : {};
                if (body.cursor === 'p2') {
                    page2Started.resolve();
                    await page2Gate.promise;
                    return { body: { automations: [automation('m1-p2')], nextCursor: null } };
                }
                return { body: { automations: [automation('m1-p1')], nextCursor: 'p2' } };
            },
        });
        const restored = await restoreServerAccountForTest({
            serverUrl, accountId: 'account-one', credentials,
            configureSocket: configureConnectedServerSocketBoundary, request: home.request,
        });
        const { sync } = await import('@/sync/syncEngine');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected a real Account lifetime');
        try {
            const startedRead = storage.getState().beginFocusedAccountTriggerRead(lifetime);
            const walkPromise = sync.ensureCompleteFocusedAutomationDetails(lifetime);
            await page2Started.promise;

            // Non-row trigger-affecting wake (e.g. share / workflow-definition) arrives mid-walk.
            publishHomeAccountChange(serverId, ['share-1'], { feedPageConsumed: true, changeKinds: ['share'] });
            await Promise.resolve();

            // focusedAccountTriggerCensus wake MUST be invalidated immediately (not swallowed by mid-walk return).
            expect(storage.getState().focusedAccountTriggerCensus?.wake).not.toBe(startedRead.wake);

            page2Gate.resolve();
            await walkPromise;
        } finally {
            page2Gate.resolve();
            await restored.dispose();
        }
    });

    it('replays a swallowed mid-walk trigger wake when the in-flight walk fails (SEC68 M3)', async () => {
        const serverUrl = getActiveServerSnapshot().serverUrl;
        const credentials = { token: createAccountTokenForTests('account-one', { currentAccount: true }) };
        home.answer(serverId, '/v2/sessions', { body: { sessions: [], nextCursor: null, hasNext: false } });
        const page2Started = createDeferred<void>();
        const page2Gate = createDeferred<void>();
        let page1Calls = 0;
        let replayedSummaryCalls = 0;
        let failPage2 = true;
        home.answer(serverId, '/v3/automations', {
            select: () => {
                replayedSummaryCalls += 1;
                return { body: { automations: [], nextCursor: null } };
            },
        });
        home.answer(serverId, 'POST /v3/automations/query', {
            select: async (input) => {
                const body = input && typeof input === 'object' ? input as Record<string, unknown> : {};
                if (body.cursor === 'p2') {
                    page2Started.resolve();
                    await page2Gate.promise;
                    if (failPage2) {
                        failPage2 = false;
                        return { status: 500, body: { error: 'boom' } };
                    }
                    return { body: { automations: [automation('m3-p2')], nextCursor: null } };
                }
                page1Calls += 1;
                return { body: { automations: [automation('m3-p1')], nextCursor: page1Calls === 1 ? 'p2' : null } };
            },
        });
        const restored = await restoreServerAccountForTest({
            serverUrl, accountId: 'account-one', credentials,
            configureSocket: configureConnectedServerSocketBoundary, request: home.request,
        });
        const { sync } = await import('@/sync/syncEngine');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected a real Account lifetime');
        try {
            const walkPromise = sync.ensureCompleteFocusedAutomationDetails(lifetime);
            await page2Started.promise;
            expect(page1Calls).toBe(1);

            // Mid-walk trigger wake is swallowed while p2 is in flight.
            publishHomeAccountChange(serverId, ['m3-p1'], { feedPageConsumed: true, changeKinds: ['automation'] });
            await Promise.resolve();
            expect(page1Calls).toBe(1);

            // p2 fails -> walk throws, but the swallowed wake MUST still replay via automationsSync.invalidate().
            page2Gate.resolve();
            await expect(walkPromise).rejects.toThrow();

            await waitForHomeGovernance(() => expect(replayedSummaryCalls).toBeGreaterThanOrEqual(1));
        } finally {
            page2Gate.resolve();
            await restored.dispose();
        }
    });
});
