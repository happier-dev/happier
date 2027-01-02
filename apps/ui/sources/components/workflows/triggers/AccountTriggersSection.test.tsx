import appAuthoredBotSessionReport from '../../../../../server/sources/app/automations/morningDigestBotSession.app-authored.fixture.json';
import { createSavedWorkflowPlacementProjectionFixture } from '../../../../../server/sources/app/automations/automationApiProjection.testFixtures';
import { WorkflowTriggerSection } from './WorkflowTriggerSection';
import 'fake-indexeddb/auto';
import { NOTIFICATION_DESTINATION_INPUT_TYPE_V1, NotificationDestinationSelectionV1Schema } from '@happier-dev/channels-protocol/v1';
import type { presentActionInputForm } from '@/components/plugins/actions/presentActionInputForm';
import { t } from '@/text';
import * as React from 'react';
import { View } from 'react-native';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { WorkflowTriggerSetV1Schema} from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { AutomationDefinitionCreateRequestSchema, AutomationDefinitionDetailSchema,
    AutomationDefinitionDetailsRequestSchema, AutomationDefinitionListResponseSchema, AutomationDefinitionReconcileRequestSchema, type AutomationDefinitionDetail } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationStoredWorkflowDefinitionRecipeV2Schema,
    AutomationStoredWorkflowDefinitionV2Schema} from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import {
    sealEncryptedDataKeyEnvelopeV1} from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent} from '@happier-dev/protocol/storage/artifactStoredContent';
import {
    WorkflowDefinitionArtifactHeaderV1Schema, WorkflowDefinitionArtifactBodyV1Schema} from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { AutomationTriggerDetailSchema} from '@happier-dev/protocol/automations/automationTriggerProjectionV1';
import {
    createAutomationPluginEventTriggerDefinitionV1, sealAutomationTriggerDefinitionStoredEnvelopeV1} from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationTriggerIdSchema} from '@happier-dev/protocol/automations/automationTriggerIdentity';
import {
    type AutomationTriggerDefinitionInput} from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { buildSep3415EventSourceInstanceIdV1, SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { buildMcpEventContributionLocalId } from '../../../../../cli/src/mcp/events/projectMcpEventsToAutomationCatalog';
import { createDeferred, createMachineFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, createAccountTokenForTests, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import {
    createWorkflowAutomationTriggerDetailFixture,
    selectWorkflowAutomationDetailsFixture,
    selectWorkflowAutomationListFixture,
} from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { MACHINE_ACCESS_CLASS_HTTP_HEADER_V1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { createMachineMetadataFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED, AUTOMATION_TEMPLATE_V02_EXISTING_PLAIN } from '../../../../../../packages/protocol/src/automations/automationTemplateV02.testFixtures';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import capturedBuiltinTriggerSet from './builtinTriggerSet.testFixture.json';

const routerPush = vi.hoisted(() => vi.fn());
const routeState = vi.hoisted(() => ({ params: {} as Record<string, string> }));
const viewport = vi.hoisted(() => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }));
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
// Native/web rendering and Radix are SDK boundaries. Confirmation, provider
// custody, alert buttons and dismissal stay with the actual Modal owners.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative'))
    .createReactNativeWebMock({ useWindowDimensions: () => viewport }));
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router'))
    .createExpoRouterMock({ params: () => routeState.params, router: { push: routerPush } }).module);
vi.mock('@/components/ui/popover', async (importOriginal) => (await import('@/dev/testkit/mocks/popover'))
    .createInlinePopoverModuleMock(importOriginal, { maxHeight: 640, maxWidth: 280, placement: 'bottom' }));
vi.mock('@/components/ui/popover/Popover', async (importOriginal) => (await import('@/dev/testkit/mocks/popover'))
    .createInlinePopoverModuleMock(importOriginal, { maxHeight: 640, maxWidth: 280, placement: 'bottom' }));

const home = createHomeGovernanceHarness();
const httpBoundary = { ...home, request: createSessionReadBatchFetchBoundary(home.request) };
installHomeGovernanceBoundaries(httpBoundary);
installDisconnectedServerSocketBoundary();
const { storage } = await import('@/sync/domains/state/storageStore');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable,
    publishAppliedActiveServerRuntimeAvailability, publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { Modal, ModalProvider } = await import('@/modal');
const { WebAlertModal } = await import('@/modal/components/WebAlertModal');
const { TriggerRunsOnRow } = await import('./TriggerRunsOnRow');
const { ThenRows } = await import('./TriggerPopover');

const { AccountTriggerEditorPopover, AccountTriggersSection, NewAccountTriggerPopover, useAccountWorkflowEditor } = await import('./AccountTriggersSection');
const { useWorkflowLibraryView, workflowLibraryRowTitle } = await import('../library/useWorkflowLibraryView');
const { formatTriggerSetSentence, formatTriggerSetSummary, formatTriggerSummary } = await import('./formatTriggerSummary');
const { TriggerPopover } = await import('./TriggerPopover');
const { buildTriggerDefinition, readScheduleWhen } = await import('./sessionTriggerForm');
const project = { machineId: 'm1', directory: '/repo' };
function AccountModalHost({ children }: React.PropsWithChildren) {
    return <ModalProvider>{children}</ModalProvider>;
}
function renderAccountScreen(element: React.ReactElement) {
    return renderScreen(element, { wrapper: AccountModalHost });
}
function LinkedAccountTriggers() {
    const anchor = React.useRef<View>(null);
    return <>
        <AccountTriggersSection />
        <View ref={anchor} collapsable={false}><AccountTriggersSection triggerLinkAnchor={anchor} /></View>
    </>;
}
function trigger(id: string, hour = 9) {
    return { id, revision: 1, enabled: true, createdAt: 1, updatedAt: 1, kind: 'schedule',
        triggerDefinitionEnvelope: null, nextRunAt: null,
        schedule: { kind: 'cron', scheduleExpr: `0 ${hour} * * *`, everyMs: null, timezone: null } };
}
// The HTTP boundary persists private Event fields in the same revision-bound
// envelope consumed by the real Account host and editor reader.
function storedTrigger(automationId: string, id: string, revision: number, value: AutomationTriggerDefinitionInput,
    previous?: AutomationDefinitionDetail['triggers'][number]) {
    if (value.kind === 'sessionLifecycle') return createWorkflowAutomationTriggerDetailFixture(automationId,
        { triggerId: AutomationTriggerIdSchema.parse(id), trigger: value }, revision);
    if (value.kind === 'runLifecycle') return AutomationTriggerDetailSchema.parse({ ...value, id, revision,
        createdAt: 1, updatedAt: 1, triggerDefinitionEnvelope: null,
        remainingOccurrences: 1, status: { state: 'waiting', runId: null } });
    if (value.kind === 'action' && 'triggerDefinitionEnvelope' in value) return AutomationTriggerDetailSchema.parse({
        ...value, id, revision, createdAt: 1, updatedAt: 1, triggerDefinitionEnvelope: JSON.stringify(value.triggerDefinitionEnvelope) });
    if (value.kind !== 'pluginEvent') return AutomationTriggerDetailSchema.parse({ ...value, id, revision,
        createdAt: 1, updatedAt: 1, nextRunAt: null, triggerDefinitionEnvelope: null });
    if (!('sourceInstanceId' in value) || value.observationTransport.kind === 'durablePush') throw new Error('Expected plain watcher fixture');
    const sourceSelectorId = previous?.kind === 'pluginEvent' ? previous.sourceSelectorId : crypto.randomUUID();
    return AutomationTriggerDetailSchema.parse({ id, revision, enabled: value.enabled, createdAt: 1, updatedAt: 1,
        kind: 'pluginEvent', eventRef: value.eventRef, sourceSelectorId, sourceContractVersion: value.sourceContractVersion,
        observation: { kind: value.observationTransport.kind,
            watcher: { ...value.observationTransport.watcherMaterializationRef, machineInstallationId: 'observer-installation' } },
        sourceStatus: null, sourceCatalogStatus: null,
        triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, automationId, triggerId: AutomationTriggerIdSchema.parse(id), triggerRevision: revision,
                triggerKind: 'pluginEvent', eventRef: value.eventRef, sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(sourceSelectorId) },
            definition: createAutomationPluginEventTriggerDefinitionV1(value) })) });
}
function fixture(legacy = false, triggers = [trigger('t1')]) {
    return WorkflowTriggerSetV1Schema.parse({ automationId: 'digest', revision: 1, enabled: true,
        health: 'available', project, ...(legacy ? { legacy: { editable: false, reason: 'created_in_0_2' } } : {}),
        target: { kind: 'inline', definition: { version: 1,
            defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            blocks: [{ kind: 'step', id: 'first', name: 'Morning digest',
            document: { text: 'Morning digest', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] } },
        triggers });
}
let previous = storage.getState();
let previousSnapshot = getAppliedActiveServerSnapshot();
let previousRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();
let serverId: string;
/** Set by a describe whose Machine Actions cross the external Action boundary, which signs for an identified Home. */
let homeServerIdentityId: string | undefined;
let disposeLoader: (() => void) | undefined;
let syncLoader: Awaited<ReturnType<typeof loadSyncSingletonForTests>>;
let sourceIntakeConnection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let rows: AutomationDefinitionDetail[] = [];
let listReply: (() => Promise<ReturnType<typeof AutomationDefinitionListResponseSchema.parse>>) | undefined;
let loseNextWriteReply = false;
let holdLegacyRead = false;
let refuseNextWebhookEnrollment = false;
let legacyRead = createDeferred<void>();
const mutations: Array<Readonly<{ automationId: string; input: ReturnType<typeof AutomationDefinitionReconcileRequestSchema.parse> }>> = [];

function listRows() {
    return AutomationDefinitionListResponseSchema.parse({
        automations: rows.map(({ executionRecipe: _recipe, templateCiphertext: _template, cloudGscSchedule: _gscReview, ...row }) => ({
            ...row, triggers: row.triggers.map(({ triggerDefinitionEnvelope: _envelope, ...trigger }) => trigger),
        })),
        nextCursor: null,
    });
}
function installRow(id: string, mutationReceipt: Pick<AutomationDefinitionDetail, 'managedGithubRepositoryHookRemovalError' | 'managedSep3415Webhooks'> = {}) {
    const path = `/v3/automations/${id}`;
    home.answer(serverId, `GET ${path}`, { select: () => ({ body: rows.find(row => row.id === id) }) });
    home.answer(serverId, `PUT ${path}`, { select: raw => {
        const input = AutomationDefinitionReconcileRequestSchema.parse(raw);
        mutations.push({ automationId: id, input });
        const current = rows.find(row => row.id === id);
        if (!current) return { status: 404, body: { error: 'not_found' } };
        if (current.templateVersion !== input.expectedTemplateVersion) return { status: 409, body: { error: 'currentness_conflict' } };
        const { templateCiphertext, ...base } = current;
        const row = AutomationDefinitionDetailSchema.parse({ ...base, ...(input.executionRecipe ? {} : { templateCiphertext }),
            name: input.name, description: input.description, enabled: input.enabled, templateVersion: current.templateVersion + 1,
            workflowDefinitionId: input.workflowDefinitionId === undefined ? current.workflowDefinitionId : input.workflowDefinitionId,
            targetType: input.executionRecipe ? null : current.targetType, existingSessionId: input.executionRecipe ? null : current.existingSessionId,
            executionRecipe: input.executionRecipe ?? current.executionRecipe,
            ...(current.observationOnly ? { observationOnly: { ...current.observationOnly, templateVersion: current.templateVersion + 1 } } : {}),
            assignments: input.assignments.map(value => ({ ...value, enabled: value.enabled ?? true, priority: value.priority ?? 0, updatedAt: 1 })),
            triggers: input.triggers.map(value => {
                if (value.kind === 'new') return storedTrigger(id, value.triggerId, 0, value.trigger);
                const trigger = current.triggers.find(candidate => candidate.id === value.triggerId);
                if (!trigger || trigger.revision !== value.expectedRevision) throw new Error('Trigger CAS fixture mismatch');
                if (value.trigger?.kind === 'pluginEvent' || value.trigger?.kind === 'sessionLifecycle') {
                    return storedTrigger(id, trigger.id, trigger.revision + 1,
                        { ...value.trigger, enabled: value.enabled ?? trigger.enabled }, trigger);
                }
                return { ...trigger, ...(value.trigger ?? {}), ...(value.enabled === undefined ? {} : { enabled: value.enabled }),
                    revision: trigger.revision + (value.trigger || value.enabled !== undefined ? 1 : 0) };
            }) });
        rows = rows.map(value => value.id === id ? row : value);
        if (loseNextWriteReply) {
            loseNextWriteReply = false;
            return { dispatchThenFail: true };
        }
        return { body: { ...row, ...mutationReceipt } };
    } });
    home.answer(serverId, `DELETE ${path}`, { select: () => {
        const current = rows.find(row => row.id === id);
        rows = rows.filter(row => row.id !== id);
        return { body: { ok: true, removedRevision: current?.templateVersion, ...mutationReceipt } };
    } });
}
/** A Machine this Account fully controls; the Home adds the access class only for readers that ask for it. */
function answerMachine(machineId: string) {
    home.answer(serverId, `/v1/machines/${machineId}`, { select: (_input, request) => {
        const machine = createPlainMachineRowFixture({ id: machineId, accountId: 'account-a' });
        const includeAccessClass = new Headers(request.init?.headers).get(MACHINE_ACCESS_CLASS_HTTP_HEADER_V1) === '1';
        return { body: { machine: includeAccessClass ? { ...machine, accessClass: 'full' } : machine } };
    } });
}
function resetTriggerSets() {
    const state = storage.getState();
    if (!('resetWorkflowTriggerSets' in state) || typeof state.resetWorkflowTriggerSets !== 'function') {
        throw new Error('The real Automation store must provide resetWorkflowTriggerSets');
    }
    state.resetWorkflowTriggerSets();
}
beforeEach(async () => {
    installDisconnectedServerSocketBoundary();
    previous = storage.getState();
    previousSnapshot = getAppliedActiveServerSnapshot();
    previousRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();
    publishAppliedActiveServerRuntimeAvailability(false);
    resetTriggerSets();
    await home.reset();
    installHomeGovernanceBoundaries(httpBoundary);
    syncLoader = await loadSyncSingletonForTests();
    disposeLoader = await installRealActionExecutorModuleLoader();
    const { withAccountE2eeCustody } = await import('@/auth/storage/tokenStorage');
    const { encodeBase64 } = await import('@/encryption/base64');
    const { createEncryptionFromAuthCredentials } = await import('@/auth/encryption/createEncryptionFromAuthCredentials');
    // Persist the same retained Session custody that concurrent Action readers admit.
    const credentials = withAccountE2eeCustody({ token: createAccountTokenForTests('account-a', { currentAccount: true }),
        secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') }, 'historical');
    serverId = await home.addHome({ name: 'Account triggers', serverUrl: `https://account-trigger-${crypto.randomUUID()}.test`,
        accountId: 'account-a', currentAccount: true, credentials,
        ...(homeServerIdentityId ? { serverIdentityId: homeServerIdentityId } : {}) });
    home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    // Trigger custody resolves the selected Machine's current Account access at HTTP admission.
    answerMachine(project.machineId);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
    storage.setState({ profileScope: { serverId, accountId: 'account-a' }, settingsScope: { serverId, accountId: 'account-a' },
        sessions: { 'session-old': createSessionFixture({ id: 'session-old', serverId, encryptionMode: 'e2ee', active: false,
            metadata: { path: '/repo', host: 'test', homeDir: '/home/test', machineId: 'm1', flavor: 'claude', permissionMode: 'default' } }) },
        workflowTriggerSetsById: {}, workflowTriggerSetIdsByQuery: {} });
    // Match this Home's empty settings baseline so collection filters have an admitted Account snapshot.
    const { settingsDefaults } = await import('@/sync/domains/settings/settings');
    storage.getState().applySettingsForScope({ serverId, accountId: 'account-a' }, settingsDefaults, 0);
    // This plain Account retains predecessor Session keys as history, not active Account authority.
    const encryption = await createEncryptionFromAuthCredentials(credentials);
    const encryptedKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'workflow-run', suite: 'legacy', dataKey: new Uint8Array(32).fill(9),
        recipientPublicKey: encryption.contentDataKey, randomBytes: length => new Uint8Array(length).fill(3) }), 'base64');
    home.answer(serverId, '/v2/sessions/session-old', { body: { session: { id: 'session-old', seq: 1,
        createdAt: 1, updatedAt: 1, active: false, activeAt: 1, encryptionMode: 'e2ee', metadata: 'encrypted-metadata',
        metadataVersion: 1, agentState: null, agentStateVersion: 1, dataEncryptionKey: encryptedKey, share: null } } });
    rows = [];
    listReply = undefined;
    holdLegacyRead = false;
    loseNextWriteReply = false;
    refuseNextWebhookEnrollment = false;
    legacyRead = createDeferred<void>();
    mutations.length = 0;
    home.answer(serverId, 'GET /v3/automations', { select: async () => {
        if (holdLegacyRead) await legacyRead.promise;
        return { body: await listReply?.() ?? listRows() };
    } });
    home.answer(serverId, 'POST /v3/automations', { select: raw => {
        const input = AutomationDefinitionCreateRequestSchema.parse(raw);
        if (input.triggers.some(({ triggerId }) => rows.some(row => row.triggers.some(trigger => trigger.id === triggerId)))) {
            return { status: 500, body: { error: 'internal_error' } };
        }
        const row = AutomationDefinitionDetailSchema.parse({ id: input.automationId, name: input.name,
            description: input.description ?? null, enabled: input.enabled, templateVersion: 1,
            workflowDefinitionId: input.workflowDefinitionId ?? null, scopeSessionId: input.scopeSessionId ?? null,
            targetType: null, existingSessionId: null, lastRunAt: null, createdAt: 1, updatedAt: 1,
            executionRecipe: input.executionRecipe, observationOnly: input.observationOnly, assignments: input.assignments?.map(value => ({ ...value,
                enabled: value.enabled ?? true, priority: value.priority ?? 0, updatedAt: 1 })) ?? [],
            triggers: input.triggers.map(value => storedTrigger(input.automationId, value.triggerId, 0, value.trigger)) });
        rows = [...rows, row];
        installRow(row.id);
        if (loseNextWriteReply) {
            loseNextWriteReply = false;
            return { dispatchThenFail: true };
        }
        if (refuseNextWebhookEnrollment) {
            refuseNextWebhookEnrollment = false;
            return { body: { ...row, managedSep3415Webhooks: [{
                triggerId: row.triggers[0]!.id, result: { kind: 'unavailable', code: 'mcp_sign_in_required' },
            }] } };
        }
        return { body: row };
    } });
    routerPush.mockReset();
    routeState.params = {};
});
afterEach(async () => {
    await standardCleanup();
    await sourceIntakeConnection?.dispose();
    sourceIntakeConnection = undefined;
    legacyRead.resolve();
    publishAppliedActiveServerRuntimeAvailability(false);
    resetTriggerSets();
    (await import('../library/workflowLibraryReads')).resetWorkflowLibraryReadsForTests();
    await home.reset();
    disposeLoader?.();
    syncLoader?.dispose();
    storage.setState(previous);
    publishAppliedActiveServerSnapshot(previousSnapshot, previousRuntimeAvailable);
});
async function activateHomeWithoutWorkflows() {
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const activeId = await home.addHome({ name: 'Workflows disabled', serverUrl: 'https://workflows-disabled.test', accountId: 'account-b' });
    const features = createRootLayoutFeaturesResponse({ features: { workflows: { enabled: false } } });
    home.answer(activeId, '/v1/features', { body: features });
    primeServerFeaturesSnapshot({ serverId: activeId, snapshot: { status: 'ready', features } });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
    storage.setState({ profileScope: { serverId: activeId, accountId: 'account-b' },
        settingsScope: { serverId: activeId, accountId: 'account-b' } });
    return { activeId, features, primeServerFeaturesSnapshot };
}
it.each([
    { addressedEnabled: true, outcome: 'opens one editor' },
    { addressedEnabled: false, outcome: 'shows Workflows unavailable' },
])('an addressed Account Automation link $outcome while the active Home has Workflows disabled', async ({ addressedEnabled }) => {
    const { WorkflowsDestinationIndex } = await import('../library/WorkflowsDestinationIndex');
    const set = fixture();
    serve(set);
    routeState.params = { serverId, trigger: set.automationId, triggerId: set.triggers[0]!.id };

    const { activeId, features, primeServerFeaturesSnapshot } = await activateHomeWithoutWorkflows();
    if (!addressedEnabled) {
        home.answer(serverId, '/v1/features', { body: features });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    }

    const screen = await renderAccountScreen(<WorkflowsDestinationIndex />);
    if (addressedEnabled) {
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column-trigger-popover-prompt')?.props.value).toBe('Morning digest'));
        expect(screen.findAllByType(TriggerPopover)).toHaveLength(1);
    } else {
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-gate-disabled')).not.toBeNull());
        expect(screen.findAllByType(TriggerPopover)).toHaveLength(0);
    }
    expect(getActiveServerSnapshot().serverId).toBe(activeId);
});

it('lists an addressed Home in the page column where the active Home has no library', async () => {
    const { WorkflowsDestinationIndex } = await import('../library/WorkflowsDestinationIndex');
    const { ItemList } = await import('@/components/ui/lists/ItemList');
    serve(fixture());
    routeState.params = { serverId };
    await activateHomeWithoutWorkflows();
    const screen = await renderAccountScreen(<WorkflowsDestinationIndex />);
    const pages = () => screen.findAllByType(ItemList).filter(node => node.props.pageColumn === 'wide');
    await waitForHomeGovernance(() => expect(pages()[0]?.findAll(node => node.props.testID === 'workflows-column:trigger:digest').length).toBeGreaterThan(0));
    expect(pages()).toHaveLength(1);
    expect(screen.findAllByType(TriggerPopover)).toHaveLength(0);
});

function serve(set: ReturnType<typeof fixture>) {
    const row = AutomationDefinitionDetailSchema.parse({ id: set.automationId, name: 'Morning digest', description: null,
        enabled: set.enabled, workflowDefinitionId: set.target?.kind === 'workflow' ? set.target.ref : null, scopeSessionId: set.scopeSessionId ?? null, templateVersion: set.revision,
        targetType: set.legacy ? 'existingSession' : null, existingSessionId: set.legacy ? 'session-old' : null,
        lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: (set.placements ?? [set.project ?? project]).map(value => ({ machineId: value.machineId,
            enabled: true, priority: 0, updatedAt: 1 })), triggers: set.triggers,
        ...(set.legacy ? { templateCiphertext: set.legacy.lockedReason ? AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED : AUTOMATION_TEMPLATE_V02_EXISTING_PLAIN } : {
            executionRecipe: AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({ v: 2, templateVersion: set.revision,
                workflow: { t: 'plain', v: { ...set.context, workspace: { directory: set.project?.directory ?? '/repo' }, executionTarget: set.context?.executionTarget ?? { kind: 'session' },
                    ...(set.target?.kind === 'inline' ? { inlineDefinition: set.target.definition } : {}) } }, triggerEvidence: null }),
        }) });
    rows = [row];
    installRow(row.id);
    // A retained cached legacy projection is still editable while its HTTP refresh
    // is pending. The write then opens the real predecessor bytes and Session key.
    if (set.legacy && !set.legacy.lockedReason) {
        holdLegacyRead = true;
        storage.getState().upsertWorkflowTriggerSet({ queryKey: 'account_inline', set });
    }
}
function writes() { return mutations.filter(value => value.input.removedTriggers.length === 0).map(value => value.input); }
/** An Automation request may also carry query facts about this App (hostedWorkflowSite). */
function automationPath(request: Readonly<{ path: string }>): string { return new URL(request.path, 'https://home.test').pathname; }
function listRequests() {
    return home.requests.filter(request => (request.method === 'GET' && request.path.startsWith('/v3/automations?'))
        || (request.method === 'POST' && automationPath(request) === '/v3/automations/query'));
}
function writtenContext(input: ReturnType<typeof AutomationDefinitionReconcileRequestSchema.parse>) {
    if (input.executionRecipe?.v !== 2 || input.executionRecipe.workflow.t !== 'plain') throw new Error('Expected a canonical plain recipe');
    return AutomationStoredWorkflowDefinitionV2Schema.parse(input.executionRecipe.workflow.v);
}

// The retained Account adapter below exercises settings, source intake and legacy
// links. Primary Library presentation consumes the unified view tested alongside it.
describe('Account Workflow Library and settings', () => {

    it.each(['cloud', 'cloud-environment', 'machine', 'older-server'] as const)('saved execution placement: %s survives the real read and both views', async placement => {
        const cloud = placement === 'cloud' || placement === 'cloud-environment';
        const environment = placement === 'cloud-environment'
            ? { serverId, projectSourceId: 'cloud-source', environmentId: 'cloud-environment' } : undefined;
        if (environment) {
            const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
            home.answer(serverId, `/v1/deployments/environments/${environment.environmentId}`, { body: { ok: true,
                environment: createDeploymentEnvironmentHeaderV1({ id: environment.environmentId, serverId,
                    projectSourceId: environment.projectSourceId, controllerMachineId: 'different-environment-controller', contentRedacted: true }),
                targetLinks: [] } });
        }
        routeState.params = { serverId };
        const projected = createSavedWorkflowPlacementProjectionFixture(cloud ? 'cloud' : placement, environment);
        rows = [AutomationDefinitionDetailSchema.parse(projected)];
        installRow(projected.id);
        const executionMachine = createMachineFixture({ id: project.machineId,
            metadata: createMachineMetadataFixture({ host: 'actual-worker', displayName: 'Actual execution Machine' }) });
        home.answer(serverId, `/v1/machines/${project.machineId}`, {
            body: { machine: createPlainMachineRowFixture({ id: project.machineId, accountId: 'account-a', machine: executionMachine }) },
        });
        storage.getState().applyMachines([executionMachine,
            createMachineFixture({ id: 'different-authoring-machine', metadata: createMachineMetadataFixture({ host: 'authoring-worker', displayName: 'Authoring Machine' }) })], true,
            { sourceServerId: serverId, sourceAccountId: 'account-a' });
        const accountScreen = await renderAccountScreen(<AccountTriggersSection />);
        let set: ReturnType<typeof WorkflowTriggerSetV1Schema.parse>;
        try {
            const triggerId = `workflows-column:trigger:${projected.id}`;
            await waitForHomeGovernance(() => expect(accountScreen.findByTestId(triggerId)).not.toBeNull());
            await accountScreen.pressByTestIdAsync(triggerId);
            await waitForHomeGovernance(() => expect(accountScreen.findAllByType(TriggerRunsOnRow)).toHaveLength(1));
            if (cloud) {
                expect(accountScreen.getTextContent()).toContain(t('setupOnboarding.relayCloudTitle'));
                expect(accountScreen.findAllByTestId('agent-input-machine-chip')).toHaveLength(0);
            } else {
                expect(accountScreen.getTextContent()).toContain('Actual execution Machine');
                expect(accountScreen.getTextContent()).not.toContain('Authoring Machine');
                expect(accountScreen.getTextContent()).not.toContain(t('setupOnboarding.relayCloudTitle'));
            }
            const read = storage.getState().workflowTriggerSetsById[projected.id];
            if (!read) throw new Error('Expected the real trigger read owner to publish the set');
            set = read;
            expect(set.executionPlacement).toBe(placement === 'older-server' ? undefined : cloud ? 'cloud' : placement);
            if (cloud) {
                if (environment) {
                    await waitForHomeGovernance(() => expect(accountScreen.getTextContent()).toContain('different-environment-controller'));
                    expect(accountScreen.findByTestId('workflows-column-trigger-controller')).not.toBeNull();
                    expect(accountScreen.getTextContent()).toContain(t('projects.deployments.sectionController'));
                }
                expect(accountScreen.findByTestId('workflows-column-trigger-popover-submit')).toBeNull();
                expect(accountScreen.findByTestId('workflows-column-trigger-popover-when')).toBeNull();
                expect(accountScreen.findByTestId('workflows-column-trigger-popover-read-only')).not.toBeNull();
                expect(mutations).toEqual([]);
                await accountScreen.pressByTestIdAsync('workflows-column-trigger-popover-close');
                await waitForHomeGovernance(() => expect(accountScreen.findAllByType(TriggerPopover)).toHaveLength(0));
                await accountScreen.pressByTestIdAsync(triggerId);
                await waitForHomeGovernance(() => expect(accountScreen.findAllByType(TriggerPopover)).toHaveLength(1));
                expect(accountScreen.getTextContent()).toContain(t('setupOnboarding.relayCloudTitle'));
                expect(accountScreen.findByTestId('workflows-column-trigger-popover-submit')).toBeNull();
                expect(mutations).toEqual([]);
                await accountScreen.pressByTestIdAsync('workflows-column-trigger-popover-toggle');
                await waitForHomeGovernance(() => expect(mutations).toHaveLength(1));
                expect(mutations[0]!.input.assignments).toEqual([]);
                const retainedRecipe = projected.executionRecipe;
                if (retainedRecipe?.v !== 2 || retainedRecipe.workflow.t !== 'plain') throw new Error('Expected the saved plain Cloud context');
                expect(mutations[0]!.input.executionRecipe).toMatchObject({ v: 2, workflow: retainedRecipe.workflow });
                expect(rows[0]!.executionRecipe).toMatchObject({ v: 2, workflow: retainedRecipe.workflow });
                expect(rows[0]!.triggers[0]!.enabled).toBe(false);
                await waitForHomeGovernance(() => expect(accountScreen.findAllByType(TriggerPopover)).toHaveLength(0));
                await accountScreen.pressByTestIdAsync(triggerId);
                await waitForHomeGovernance(() => expect(accountScreen.findAllByType(TriggerPopover)).toHaveLength(1));
                expect(accountScreen.getTextContent()).toContain(t('setupOnboarding.relayCloudTitle'));
                expect(accountScreen.findByTestId('workflows-column-trigger-popover-toggle')).toBeNull();
                expect(accountScreen.findByTestId('workflows-column-trigger-popover-submit')).toBeNull();
            }
        } finally { await accountScreen.unmount(); }
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { accountLifetime } = await captureLazyActionAccountContext(serverId);
        for (const presentation of ['card', 'sentence'] as const) {
            const editor = await renderAccountScreen(<WorkflowTriggerSection testIDPrefix="placement-editor" set={set} presentation={presentation} accountLifetime={accountLifetime}
                draft={{ adds: [], updates: {}, removes: [] }} onChangeDraft={() => {}} status="ready" onRetry={() => {}}
                whereTarget={{ machineId: 'different-authoring-machine', directory: '/authoring' }} whereSummary={null} inputs={[]} />);
            try {
                expect(editor.findByTestId('placement-editor-trigger-runs-on')).not.toBeNull();
                if (!cloud) expect(editor.getTextContent()).toContain('Actual execution Machine');
                expect(editor.getTextContent()).not.toContain('Authoring Machine');
                expect(editor.getTextContent().includes(t('setupOnboarding.relayCloudTitle'))).toBe(cloud);
                if (environment) {
                    await waitForHomeGovernance(() => expect(editor.getTextContent()).toContain('different-environment-controller'));
                    expect(editor.findByTestId('placement-editor-trigger-controller')).not.toBeNull();
                    expect(editor.getTextContent()).toContain(t('projects.deployments.sectionController'));
                }
                if (!cloud) expect(set.project?.machineId).toBe(project.machineId);
            } finally { await editor.unmount(); }
        }
    });

    it('opens the owning Environment controller of an observation without offering a placement picker', async () => {
        const { deploymentEnvironmentRoute } = await import('@/components/projects/deployments/deploymentNavigation');
        const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
        const { buildDeploymentAccountChangeV1 } = await import('@happier-dev/protocol/deployments/deploymentReceiptEventsV1');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const environment = { serverId, projectSourceId: 'production-source', environmentId: 'production-environment' };
        let record = createDeploymentEnvironmentHeaderV1({
            id: environment.environmentId, serverId, projectSourceId: environment.projectSourceId,
            controllerMachineId: 'environment-controller', contentRedacted: true,
        });
        const path = `/v1/deployments/environments/${environment.environmentId}`;
        let canReadEnvironment = true;
        home.answer(serverId, path, { select: () => canReadEnvironment
            ? { body: { ok: true, environment: record, targetLinks: [] } }
            : { status: 403, body: { ok: false, error: 'deployment_access_denied' } } });
        const reads = () => home.requests.filter(request => request.method === 'GET' && request.path.split('?')[0] === path);
        const id = 'inbox-production';
        routeState.params = { serverId };
        rows = [AutomationDefinitionDetailSchema.parse({
            id, name: 'Production observations', description: null, enabled: true, templateVersion: 1,
            workflowDefinitionId: null, scopeSessionId: null, targetType: null, existingSessionId: null,
            lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [], deploymentEnvironment: environment,
            observationOnly: { kind: 'observationOnly', templateVersion: 1 },
            triggers: [storedTrigger(id, 'production-event', 1, {
                kind: 'pluginEvent', enabled: true, eventRef: { pluginId: 'acme.monitor', localId: 'issue-transition' },
                sourceInstanceId: 'project:42', sourceContractVersion: 1, sourceConfig: {}, displayLabel: 'Production issues',
                filter: null, maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull',
                    watcherMaterializationRef: { machineId: 'observer-machine', pluginId: 'acme.monitor', materializationId: 'monitor-1' } },
            })],
        })];
        installRow(id);
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        try {
            const trigger = `workflows-column:trigger:${id}`;
            await waitForHomeGovernance(() => expect(screen.findByTestId(trigger)).not.toBeNull());
            expect(reads()).toHaveLength(0);
            await screen.pressByTestIdAsync(trigger);
            const changeController = 'workflows-column-trigger-runs-on-change-controller';
            await waitForHomeGovernance(() => expect(screen.findByTestId(changeController)).not.toBeNull());
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('environment-controller'));
            expect(screen.getTextContent()).not.toContain('observer-machine');
            expect(screen.findAllByType(TriggerRunsOnRow)).toHaveLength(0);
            await screen.pressByTestIdAsync(changeController);
            expect(routerPush).toHaveBeenLastCalledWith(deploymentEnvironmentRoute({
                ...environment, tab: 'settings', section: 'controller',
            }));
            await act(async () => {
                record = { ...record, revision: 2, controllerMachineId: 'new-environment-controller' };
                const change = buildDeploymentAccountChangeV1({
                    projectSourceId: environment.projectSourceId, environmentId: environment.environmentId, revision: record.revision,
                });
                publishHomeAccountChange(serverId, [change.entityId], { changeKinds: ['account'], workflowTriggersAffect: false });
            });
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('new-environment-controller'));
            expect(reads()).toHaveLength(2);
            await act(async () => {
                canReadEnvironment = false;
                const change = buildDeploymentAccountChangeV1({
                    projectSourceId: environment.projectSourceId, environmentId: environment.environmentId, revision: 3,
                });
                publishHomeAccountChange(serverId, [change.entityId], { changeKinds: ['account'], workflowTriggersAffect: false });
            });
            await waitForHomeGovernance(() => expect(screen.findByTestId(changeController)).toBeNull());
            expect(reads()).toHaveLength(3);
            expect(mutations).toEqual([]);
        } finally { await screen.unmount(); }
    });

    it('reopens an Environment trigger from /workflows with its exact Home controller and one Environment read', async () => {
        const { WorkflowsRoute } = await import('@/app/(app)/workflows/index');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { UniversalSearchRuntimeProvider } = await import('@/components/appShell/search/UniversalSearchRuntimeContext');
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { deploymentEnvironmentRoute } = await import('@/components/projects/deployments/deploymentNavigation');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { createMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
        const features = createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true } } });
        home.answer(serverId, '/v1/features', { body: features });
        home.answer(serverId, '/v1/features/authenticated', { body: features });
        const environmentHome = await home.addHome({ name: 'Deployment Home', serverUrl: 'https://deployment-trigger.test',
            accountId: 'deployment-account', active: false });
        const environment = { serverId: environmentHome, projectSourceId: 'release-source', environmentId: 'release-environment' };
        const machineId = 'release-controller';
        const machineName = 'Release Machine';
        await publishMachineInventoryForTest({ serverId: environmentHome, accountId: 'deployment-account' }, [
            createMachineFixture({ id: machineId, metadata: createMachineMetadataFixture({ host: machineName }) }),
        ]);
        const path = `/v1/deployments/environments/${environment.environmentId}`;
        home.answer(environmentHome, path, { body: { ok: true, environment: createDeploymentEnvironmentHeaderV1({
            id: environment.environmentId, serverId: environmentHome, projectSourceId: environment.projectSourceId,
            controllerMachineId: machineId, contentRedacted: true,
        }), targetLinks: [] } });
        home.answer(serverId, path, { body: { ok: true, environment: createDeploymentEnvironmentHeaderV1({
            id: environment.environmentId, serverId, projectSourceId: environment.projectSourceId,
            controllerMachineId: 'wrong-controller', contentRedacted: true,
        }), targetLinks: [] } });
        serve(fixture());
        rows = rows.map(row => AutomationDefinitionDetailSchema.parse({ ...row, deploymentEnvironment: environment }));
        const reads = () => home.requests.filter(request => request.method === 'GET' && request.path.split('?')[0] === path);
        const screen = await renderAccountScreen(<InjectedAuthProvider credentials={{ token: createAccountTokenForTests('account-a') }}>
            <UniversalSearchRuntimeProvider value={{ open: () => {}, buildCommands: () => [] }}>
                <DestinationInstanceHost tabId="workflows" ref={{ kind: 'workflows', params: {} }}
                    pathname="/workflows" focused visible navigation={{ push: routerPush, pushRetainingCurrent: routerPush,
                        replace: () => {}, back: () => {} }}>
                    <WorkflowsRoute />
                </DestinationInstanceHost>
            </UniversalSearchRuntimeProvider>
        </InjectedAuthProvider>);
        try {
            const row = 'workflows-home:row:account-trigger:digest';
            const controller = 'workflows-column-trigger-runs-on';
            await waitForHomeGovernance(() => expect(screen.findHostByTestId(row)).not.toBeNull());
            expect(reads()).toHaveLength(0);
            for (let open = 0; open < 2; open++) {
                await screen.pressByTestIdAsync(row);
                await waitForHomeGovernance(() => expect(screen.findHostByTestId(controller)).not.toBeNull());
                await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(machineName));
                await screen.pressByTestIdAsync(`${controller}-change-controller`);
                expect(routerPush).toHaveBeenLastCalledWith(deploymentEnvironmentRoute({
                    ...environment, tab: 'settings', section: 'controller',
                }));
                await screen.pressByTestIdAsync('workflows-column-trigger-popover-submit');
                expect(screen.findHostByTestId(controller)).toBeNull();
            }
            expect(reads().map(request => request.serverId)).toEqual([environmentHome]);
        } finally { await screen.unmount(); }
    });

    it('updates the controller of an open Environment trigger without editing its saved assignment', async () => {
        const { deploymentEnvironmentRoute } = await import('@/components/projects/deployments/deploymentNavigation');
        const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
        const { buildDeploymentAccountChangeV1 } = await import('@happier-dev/protocol/deployments/deploymentReceiptEventsV1');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const environment = { serverId, projectSourceId: 'production-source', environmentId: 'production-environment' };
        let record = createDeploymentEnvironmentHeaderV1({
            id: environment.environmentId, serverId, projectSourceId: environment.projectSourceId,
            controllerMachineId: 'environment-controller', contentRedacted: true,
        });
        home.answer(serverId, `/v1/deployments/environments/${environment.environmentId}`,
            { select: () => ({ body: { ok: true, environment: record, targetLinks: [] } }) });
        routeState.params = { serverId };
        serve(fixture());
        rows = rows.map(row => AutomationDefinitionDetailSchema.parse({ ...row, deploymentEnvironment: environment }));
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column:trigger:digest')).not.toBeNull());
            await screen.pressByTestIdAsync('workflows-column:trigger:digest');
            const changeController = 'workflows-column-trigger-runs-on-change-controller';
            await waitForHomeGovernance(() => expect(screen.findByTestId(changeController)).not.toBeNull());
            await screen.pressByTestIdAsync(changeController);
            expect(routerPush).toHaveBeenLastCalledWith(deploymentEnvironmentRoute({
                ...environment, tab: 'settings', section: 'controller',
            }));
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('environment-controller'));
            await act(async () => {
                record = { ...record, revision: 2, controllerMachineId: 'replacement-controller' };
                const change = buildDeploymentAccountChangeV1({
                    projectSourceId: environment.projectSourceId, environmentId: environment.environmentId, revision: record.revision,
                });
                publishHomeAccountChange(serverId, [change.entityId], { changeKinds: ['account'], workflowTriggersAffect: false });
            });
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('replacement-controller'));
            expect(mutations).toEqual([]);
        } finally { await screen.unmount(); }
    });

    it.each([false, true])('activates a transcript draft only at its acknowledged revision (superseded=%s)', async superseded => {
        const { TranscriptToolResultCard } = await import('@/components/sessions/transcript/references/TranscriptToolResultCard');
        const { createTestSessionTranscriptSource, wrapWithSessionTranscriptSource } = await import('@/dev/testkit/sessionTranscriptSource');
        const { createToolCallMessageFixture } = await import('@/dev/testkit/fixtures/transcriptFixtures');
        const set = { ...fixture(false, [trigger('sibling', 7), { ...trigger('t1'), enabled: false }]), revision: 7 };
        serve(set);
        const tool = {
            ...createToolCallMessageFixture().tool,
            name: 'mcp__happier__action_execute',
            input: { actionId: 'workflow.trigger.add', input: {} },
            state: 'completed' as const,
            result: { ok: true, result: { set, triggerId: 't1' } },
        };
        const navigate = vi.fn();
        const screen = await renderAccountScreen(wrapWithSessionTranscriptSource(
            <TranscriptToolResultCard tool={tool} serverId={serverId} mediaPreviewEnabled={false} />,
            { ...createTestSessionTranscriptSource({ serverId, navigate }), kind: 'app' },
        ));
        const enable = 'transcript-automation-draft-enable';
        await waitForHomeGovernance(() => expect(screen.findByTestId(enable)).not.toBeNull());
        expect(screen.getTextContent()).toContain('Morning digest');
        await screen.pressByTestIdAsync('transcript-automation-draft-review');
        expect(navigate).toHaveBeenCalledOnce();
        const destination = new URL(navigate.mock.calls[0]![0], 'https://happier.test');
        expect(destination.pathname).toBe('/workflows');
        expect(destination.searchParams.get('serverId')).toBe(serverId);
        expect(destination.searchParams.get('trigger')).toBe(set.automationId);
        expect(destination.searchParams.get('triggerId')).toBe('t1');
        expect(writes()).toHaveLength(0);
        routeState.params = Object.fromEntries(destination.searchParams);
        const selectedReads = () => home.requests.filter(request => request.serverId === serverId && request.method === 'GET'
            && request.path.split('?')[0] === `/v3/automations/${set.automationId}`);
        const readsBeforeReview = selectedReads().length;
        const editor = await renderAccountScreen(<LinkedAccountTriggers />);
        await waitForHomeGovernance(() => expect(editor.findByTestId(`workflows-column:trigger:${set.automationId}:sibling`)).not.toBeNull());
        await waitForHomeGovernance(() => expect(editor.findByTestId('workflows-column-trigger-popover-prompt')?.props.value).toBe('Morning digest'));
        expect(editor.findAllByType(TriggerPopover)).toHaveLength(1);
        expect(editor.findAllByType(TriggerPopover)[0]?.props.initial?.when)
            .toMatchObject({ kind: 'schedule', expression: '0 9 * * *' });
        expect(selectedReads()).toHaveLength(readsBeforeReview + 1);
        await editor.unmount();
        if (superseded) rows = rows.map(row => ({ ...row, templateVersion: row.templateVersion + 1 }));
        await screen.pressByTestIdAsync(enable);
        await waitForHomeGovernance(() => expect(screen.findByTestId(enable)).toBeNull());
        if (superseded) {
            const { describeWorkflowOperationProblem } = await import('../presentation/workflowProblemPresentation');
            expect(screen.getTextContent()).toContain(describeWorkflowOperationProblem('currentness_conflict').message);
            expect(writes()).toHaveLength(0);
        } else {
            expect(writes()).toMatchObject([{ expectedTemplateVersion: 7 }]);
            await screen.pressByTestIdAsync('transcript-automation-draft-history');
            const historyDestination = new URL(navigate.mock.calls[1]![0], 'https://happier.test');
            expect(historyDestination.pathname).toBe('/workflows');
            expect(historyDestination.searchParams.get('serverId')).toBe(serverId);
            expect(historyDestination.searchParams.get('trigger')).toBe(set.automationId);
            expect(historyDestination.searchParams.get('triggerId')).toBe('t1');
            routeState.params = Object.fromEntries(historyDestination.searchParams);
            const history = await renderAccountScreen(<LinkedAccountTriggers />);
            await waitForHomeGovernance(() => expect(history.findByTestId(`session-work-trigger-history:${set.automationId}`)).not.toBeNull());
            expect(writes()).toHaveLength(1);
            await history.unmount();
        }
        expect(rows[0]?.triggers.find(value => value.id === 't1')?.enabled).toBe(!superseded);
        await screen.unmount();
    });

    it('binds the public plugin Automations section to the core selected read using its physical Account and visible demand', async () => {
        const { AutomationsSection } = await import('@happier-dev/plugin-ui/components');
        const { createSurfaceContextFixture } = await import('@happier-dev/plugin-sdk/testing');
        const { HappierUiEnvironmentProvider } = await import('../../../../../../packages/plugin-ui/src/environment/context');
        const { projectHappierUiEnvironment } = await import('../../../../../../packages/plugin-ui/src/environment/projectEnvironment');
        const { PluginUiPresentationHostProviderInternal } = await import('../../../../../../packages/plugin-ui/src/presentationHost/context');
        const { createPluginUiPrivatePresentationHost } = await import('@/components/plugins/surfaces/pluginUiPrivatePresentationHost');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { AutomationSubjectV1Schema } = await import('@happier-dev/protocol/automations/automationSubjectV1');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const physicalContext = await captureLazyActionAccountContext(serverId);
        const physicalAccount = physicalContext.accountLifetime;
        const focusedServerId = await home.addHome({ name: 'Focused plugin Home',
            serverUrl: `https://focused-plugin-${crypto.randomUUID()}.test`, accountId: 'account-b' });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
        storage.setState({ profileScope: { serverId: focusedServerId, accountId: 'account-b' },
            settingsScope: { serverId: focusedServerId, accountId: 'account-b' } });
        expect(captureActiveServerAccountScopeLifetime()?.scope.serverId).toBe(focusedServerId);
        expect(physicalAccount.isCurrent()).toBe(true);
        let mounted = false;
        try {
            const subject = AutomationSubjectV1Schema.parse({ kind: 'plugin', serverId, pluginId: 'acme.tickets',
                subjectKindId: 'ticket', identity: { id: 'issue-1' } });
            home.answer(serverId, 'POST /v3/automations/query', { body: AutomationDefinitionListResponseSchema.parse({
                automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0,
            }) });
            const host = createPluginUiPrivatePresentationHost(undefined, { automations: {
                accountLifetime: physicalAccount, target: { kind: 'app' }, isCurrent: () => mounted,
            } });
            const view = (active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active}>
                <HappierUiEnvironmentProvider environment={projectHappierUiEnvironment(createSurfaceContextFixture())}>
                <PluginUiPresentationHostProviderInternal host={host}>
                    <AutomationsSection subject={subject} subjectName="Issue one" testID="plugin-resource-automations" />
                </PluginUiPresentationHostProviderInternal>
                </HappierUiEnvironmentProvider>
            </PluginSurfaceFocusEligibilityProvider>;
            const screen = await renderAccountScreen(view(false));
            expect(listRequests()).toHaveLength(0);
            await act(async () => screen.update(view(true)));
            expect(listRequests()).toHaveLength(0);
            mounted = true;
            await act(async () => screen.update(view(true)));
            await waitForHomeGovernance(() => expect(listRequests()).toHaveLength(1));
            expect(listRequests()[0]).toEqual(expect.objectContaining({ serverId, input: expect.objectContaining({ subject }) }));
            expect(screen.findHostByTestId('plugin-resource-automations')).toBeTruthy();
            expect(home.requests.filter(request => request.method === 'GET' && request.path.startsWith('/v3/automations?'))).toEqual([]);
            await screen.unmount();
        } finally { physicalContext.dispose(); }
    });
    it.each(['account', 'session', 'session-cold', 'session-stale-link', 'session-linked-removal'] as const)('hydrates only the addressed attachment through the mounted shared section (%s)', async scope => {
        const { useResourceAutomationsSection } = await import('./useResourceAutomationsSection');
        const { SubjectTriggersSectionContent } = await import('./SubjectTriggersSection');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const sessionId = 'session-selected';
        if (scope !== 'account') storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId,
            active: false, encryptionMode: 'plain', metadataLayoutVersion: 1,
            metadata: { name: 'Selected Session' } as ReturnType<typeof createSessionFixture>['metadata'],
            ownerMetadataView: { path: '/repo', host: 'test', homeDir: '/home/test', machineId: project.machineId, flavor: 'claude' } })]);
        const set = WorkflowTriggerSetV1Schema.parse({ ...fixture(), revision: 7,
            ...(scope !== 'account' ? { scopeSessionId: sessionId } : {}),
            triggers: [{ ...trigger('t1'), nextRunAt: 123 }] });
        serve(set);
        if (scope !== 'account') {
            rows = [AutomationDefinitionDetailSchema.parse({ ...rows[0], id: 'other-habit' }), ...rows];
            installRow('other-habit');
        }
        const subject = scope !== 'account' ? { kind: 'session' as const, serverId, sessionId }
            : { kind: 'machine' as const, serverId, machineId: project.machineId };
        const selected = { automationId: set.automationId, triggerId: 't1', workflowDefinitionId: null,
            relation: 'direct' as const, enabled: true, revision: 1,
            summary: { kind: 'schedule' as const, schedule: trigger('t1').schedule },
            setUpBy: { accountId: 'account-a', displayName: 'Owner' } };
        const exactReads = () => home.requests.filter(request => request.method === 'GET'
            && automationPath(request) === `/v3/automations/${set.automationId}`);
        const lifetimePage = createDeferred<void>();
        if (scope !== 'session-cold') lifetimePage.resolve();
        home.answer(serverId, 'POST /v3/automations/query', { select: async input => {
            // Both the Session page and the existing Account destination census can
            // hold this body. Keep both cold until the person opens its selected row.
            if (input !== null && typeof input === 'object' && 'details' in input && input.details === true) await lifetimePage.promise;
            const saved = rows.find(row => row.id === set.automationId);
            const savedTrigger = saved?.triggers.find(trigger => trigger.id === selected.triggerId);

            return { body:
            input !== null && typeof input === 'object' && 'subject' in input
                ? AutomationDefinitionListResponseSchema.parse({ automations: [], attached: saved && savedTrigger ? [{ ...selected,
                    enabled: saved.enabled && savedTrigger.enabled, revision: savedTrigger.revision }] : [], nextCursor: null, skippedNotSharedCount: 0 })
                : input !== null && typeof input === 'object' && 'details' in input && input.details === true
                    ? selectWorkflowAutomationDetailsFixture(rows, input) : selectWorkflowAutomationListFixture(rows, input),
            };
        } });
        let current!: ReturnType<typeof useResourceAutomationsSection>;
        function SharedSection() {
            current = useResourceAutomationsSection({ subject });
            return <SubjectTriggersSectionContent subject={subject} subjectName="Selected resource" automations={current}
                {...(scope === 'session-stale-link' || scope === 'session-linked-removal'
                    ? { revealAutomationId: set.automationId, revealTriggerId: scope === 'session-stale-link' ? 'removed' : 't1' } : {})} />;
        }
        const view = (active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active}><SharedSection /></PluginSurfaceFocusEligibilityProvider>;
        const screen = await renderAccountScreen(view(true));
        await waitForHomeGovernance(() => expect(current.rows).toHaveLength(1));
        if (scope === 'session-linked-removal') {
            const remove = 'workflows-column-trigger-popover-delete';
            const approve = 'actions.confirmation-review.decision-approve';
            await waitForHomeGovernance(() => expect(screen.findByTestId(remove)).not.toBeNull());
            await act(async () => screen.pressByTestId(remove));
            await waitForHomeGovernance(() => expect(screen.findHostByTestId(approve)).not.toBeNull());
            await screen.pressByTestIdAsync(approve);
            await waitForHomeGovernance(() => {
                expect(rows.some(row => row.id === set.automationId)).toBe(false);
                expect(current.rows).toHaveLength(0);
                expect(screen.findByTestId(remove)).toBeNull();
            });
            expect(screen.findAllByType(WebAlertModal)).toHaveLength(0);
            const readsAfterRemoval = exactReads().length;
            await act(async () => screen.update(view(false)));
            await act(async () => screen.update(view(true)));
            expect(screen.findAllByType(WebAlertModal)).toHaveLength(0);
            expect(exactReads()).toHaveLength(readsAfterRemoval);
            return;
        }
        if (scope === 'session-stale-link') {
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('workflows.triggers.legacy.notAvailable')));
            expect(screen.findByTestId('workflows-column-trigger-popover-submit')).toBeNull();
            expect(writes()).toHaveLength(0);
            return;
        }
        if (scope === 'session') await waitForHomeGovernance(() => expect(current.session?.sets).toHaveLength(2));
        if (scope === 'session-cold') expect(current.session?.sets).toEqual([]);
        expect(exactReads()).toEqual([]);
        expect(current.read.sets).toEqual([]);
        await screen.pressByTestIdAsync(`subject-triggers:${set.automationId}:t1`);
        await act(async () => lifetimePage.resolve());
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column-trigger-popover-toggle'),
            JSON.stringify({ writes: writes().length, text: screen.getTextContent() })).not.toBeNull());
        expect(screen.findByType(AccountTriggerEditorPopover).props.open.set).toMatchObject({ automationId: set.automationId, revision: 7 });
        // A Session's held set needs no read; a set it has not yet held is read once through its Session admission, as one exact Automation read (44572dc9773).
        expect(exactReads()).toHaveLength(scope === 'session' ? 0 : 1);
        expect(Object.hasOwn(storage.getState().workflowTriggerSetIdsByQuery, '')).toBe(false);
        await act(async () => screen.findByType(TriggerPopover).props.onHistory?.());
        expect(screen.findByType(TriggerPopover).props.pushedPage?.content.props.nextRunAt).toBe(123);
        await act(async () => screen.findByType(TriggerPopover).props.pushedPage?.onBack());
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-toggle');
        await waitForHomeGovernance(() => {
            expect(writes()).toHaveLength(1);
            expect(current.editor.pending.size).toBe(0);
            expect(current.rows[0]?.off).toBe(true);
            expect(screen.findByTestId('workflows-column-trigger-popover')).toBeNull();
        });
        expect(writes()).toMatchObject([{ expectedTemplateVersion: 7 }]);
        expect(rows.find(row => row.id === set.automationId)?.triggers[0]?.enabled).toBe(false);
        if (scope !== 'account') expect(rows.find(row => row.id === 'other-habit')?.triggers[0]?.enabled).toBe(true);
        expect(home.requests.filter(request => request.method === 'GET' && request.path.startsWith('/v3/automations?'))).toEqual([]);
        await screen.unmount();
    });

    it('keeps both starts in a saved Workflow running in the background after editing only Needs you', async () => {
        const { SubjectTriggersSection } = await import('./SubjectTriggersSection');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { createWorkflowDefinition, getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const { listWorkflowTriggerSets } = await import('@/sync/domains/workflows/workflowTriggerActions');
        const { admitAgentStartV1 } = await import('@happier-dev/protocol/account/settings/admitAgentStartV1');
        const { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } = await import('@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1');
        const { deriveAutomationOccurrenceKeyV1 } = await import('@happier-dev/protocol/automations/automationOccurrenceV1');
        const { AutomationRunCauseSchema } = await import('@happier-dev/protocol/automations/automationRunCause');
        const { materializeWorkflowAcceptedSnapshotV1 } = await import('@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1');
        const { WorkflowProjectTargetV1Schema } = await import('@happier-dev/protocol/workflows/workflowWorkspaceV1');
        const definitionId = '00000000-0000-4000-8000-000000000176';
        const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
        const inheritedStep = { kind: 'step' as const, id: 'inherited',
            document: { text: 'Follow up on the request', references: [], attachments: [] }, input: [], result: { kind: 'text' as const } };
        await createWorkflowDefinition({ definitionId, definition: { version: 1, inputs: [], defaults: { agentTarget },
            blocks: [inheritedStep, { ...inheritedStep, id: 'explicit', execution: { executionTarget: { kind: 'session' } } }] },
        metadata: { title: 'Attention follow-up' } });
        const automationId = 'attention-follow-up';
        const subject = { kind: 'machine' as const, serverId, machineId: project.machineId };
        const editedId = 'edit-needs-you';
        const siblingId = 'keep-needs-you';
        serve(WorkflowTriggerSetV1Schema.parse({ ...fixture(), automationId,
            target: { kind: 'workflow', ref: definitionId }, context: { executionTarget: { kind: 'detached_run' } },
            triggers: [editedId, siblingId].map(id => storedTrigger(automationId, id, 1, {
                kind: 'sessionLifecycle', enabled: true, subject, events: ['userActionRequired'], policy: { kind: 'everyMatch' },
                ...(id === siblingId ? { filter: { v: 1, all: [{ field: '/attentionKind', op: 'eq', value: 'blocked' }] } } : {}),
            })),
        }));
        home.answer(serverId, 'POST /v3/automations/query', { select: input => ({ body:
            input !== null && typeof input === 'object' && 'subject' in input
                ? AutomationDefinitionListResponseSchema.parse({ automations: [], nextCursor: null, skippedNotSharedCount: 0,
                    attached: rows.flatMap(row => row.triggers.flatMap(trigger => trigger.kind !== 'sessionLifecycle' ? [] : [{
                        automationId, triggerId: trigger.id, workflowDefinitionId: definitionId, relation: 'direct',
                        enabled: row.enabled && trigger.enabled, revision: trigger.revision,
                        summary: { kind: trigger.kind, events: trigger.events, filter: trigger.filter },
                        setUpBy: { accountId: 'account-a', displayName: 'Owner' },
                    }])) })
                : input !== null && typeof input === 'object' && 'details' in input && input.details === true
                    ? selectWorkflowAutomationDetailsFixture(rows, input) : selectWorkflowAutomationListFixture(rows, input),
        }) });
        const mount = () => renderAccountScreen(<PluginSurfaceFocusEligibilityProvider active>
            <SubjectTriggersSection subject={subject} serverId={serverId} subjectName="Selected Machine" />
        </PluginSurfaceFocusEligibilityProvider>);
        const editRow = `subject-triggers:${automationId}:${editedId}`;
        const approvalFilter = 'session-lifecycle-attention-kind-approval';
        const open = async (screen: Awaited<ReturnType<typeof mount>>) => {
            await waitForHomeGovernance(() => expect(screen.findByTestId(editRow)).not.toBeNull());
            await screen.pressByTestIdAsync(editRow);
            await waitForHomeGovernance(() => expect(screen.findHostByTestId(approvalFilter)).not.toBeNull());
        };
        const screen = await mount();
        await open(screen);
        expect(screen.findHostByTestId('session-lifecycle-attention-kind-any')?.props['aria-pressed']).toBe(true);
        await screen.pressByTestIdAsync(approvalFilter);
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-submit');
        await waitForHomeGovernance(() => {
            expect(writes(), screen.getTextContent()).toHaveLength(1);
            expect(screen.findByTestId('workflows-column-trigger-popover')).toBeNull();
        });
        await screen.unmount();
        const reopened = await mount();
        await open(reopened);
        expect(reopened.findHostByTestId(approvalFilter)?.props['aria-pressed']).toBe(true);
        await reopened.unmount();

        const [saved] = await listWorkflowTriggerSets({ automationId });
        if (!saved?.context?.executionTarget || saved.target?.kind !== 'workflow') {
            throw new Error('Expected the saved trigger set to reference its Workflow and run target');
        }
        const { machineId, directory, workspaceRefId, sessionPlacement } = WorkflowProjectTargetV1Schema.parse(saved.project);
        const artifact = await getWorkflowDefinition({ definitionId: saved.target.ref });
        const destinations = [];
        for (const [triggerId, attentionKind] of [[editedId, 'approval'], [siblingId, 'blocked']] as const) {
            const trigger = saved.triggers.find(item => item.id === triggerId);
            if (trigger?.kind !== 'sessionLifecycle') throw new Error(`Missing saved Needs you trigger ${triggerId}`);
            expect(trigger.filter).toEqual({ v: 1, all: [{ field: '/attentionKind', op: 'eq', value: attentionKind }] });
            const evidence = { v: 1 as const, kind: 'sessionLifecycle' as const, event: 'userActionRequired' as const,
                sourceSessionId: 'source-session', sourceTurnId: 'source-turn', requestId: triggerId,
                requestKind: attentionKind === 'approval' ? 'permission' as const : 'user_action' as const, occurredAt: 1 };
            const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'sessionLifecycle',
                triggerId, triggerRevision: trigger.revision, occurredAt: evidence.occurredAt,
                occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }),
                evidence: { event: evidence.event, sourceSessionId: evidence.sourceSessionId, sourceTurnId: evidence.sourceTurnId,
                    requestId: evidence.requestId, requestKind: evidence.requestKind, attentionKind, policy: trigger.policy } });
            const runId = `run-${triggerId}`;
            const run = await materializeWorkflowAcceptedSnapshotV1({
                definition: artifact.definition,
                context: { source: { kind: 'automation', automationId, definitionId: artifact.definitionId,
                    revision: artifact.revision, savedBy: artifact.savedBy ?? null },
                actionCaller: { kind: 'automationRun', runId, automationId, cause },
                inputs: saved.context.inputs ?? {}, machineId, executionTarget: saved.context.executionTarget,
                workspaceTarget: { project: { machineId, directory, workspaceRefId, checkoutRootPath: directory }, sessionPlacement },
                origin: { kind: 'direct', originSessionId: evidence.sourceSessionId }, authorization: { principal: { kind: 'host' } } },
                effects: { resolveTargetAvailability: async () => true },
                admission: { kind: 'trigger', workDepth: 0, admitLeaf: async (leaf, { permissionCeiling }) => admitAgentStartV1(
                    DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, { kind: 'workflow_run_leaf', leaf }, {
                        caller: { kind: 'originless', runId, runDepth: 0, runOriginSessionId: evidence.sourceSessionId },
                        baseline: { ...project, configuration: { agentTarget, permissionMode: 'default' } },
                        ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {}, callerPermissionCeiling: permissionCeiling,
                    }) },
            });
            expect(run).toMatchObject({ ok: true });
            if (!run.ok) throw new Error(`Failed to materialize trigger ${triggerId}`);
            destinations.push({ triggerId, steps: run.snapshot.materializedLeaves.map(leaf => [leaf.blockId, leaf.executionTarget.kind]) });
        }
        expect(destinations).toEqual([editedId, siblingId].map(triggerId => ({ triggerId,
            steps: [['inherited', 'detached_run'], ['explicit', 'session']],
        })));
    });

    it.each([false, true])('names a selected saved Workflow without hydrating its trigger set or opening the picker (addressed=%s)', async (addressed) => {
        const { useResourceAutomationsSection } = await import('./useResourceAutomationsSection');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(serverId);
        const definitionId = '11111111-1111-4111-8111-111111111111';
        try {
            const target = fixture().target;
            if (target?.kind !== 'inline') throw new Error('Expected an inline fixture Workflow');
            await account.createArtifactDocument({ artifactId: definitionId,
                header: WorkflowDefinitionArtifactHeaderV1Schema.parse({ kind: 'workflow-definition.v1', definitionId,
                    revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Release readiness' } }),
                body: JSON.stringify(WorkflowDefinitionArtifactBodyV1Schema.parse({
                    kind: 'workflow-definition.v1', definition: target.definition,
                })) });
            home.answer(serverId, 'POST /v3/automations/query', { body: AutomationDefinitionListResponseSchema.parse({
                automations: [], attached: [{ automationId: 'selected-saved', triggerId: 'before', workflowDefinitionId: definitionId,
                    relation: 'direct', enabled: true, revision: 1,
                    summary: { kind: 'action', phase: 'before', actionIds: ['session.archive'] },
                    setUpBy: { accountId: 'account-a', displayName: 'Owner' } }],
                nextCursor: null, skippedNotSharedCount: 0,
            }) });
            if (addressed) {
                const focusedServerId = await home.addHome({ name: 'Other focus',
                    serverUrl: `https://selected-title-${crypto.randomUUID()}.test`, accountId: 'account-b' });
                publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
                storage.setState({ profileScope: { serverId: focusedServerId, accountId: 'account-b' },
                    settingsScope: { serverId: focusedServerId, accountId: 'account-b' } });
            }
            const hook = await renderHook(() => useResourceAutomationsSection({
                subject: { kind: 'machine', serverId, machineId: project.machineId }, accountLifetime: account.accountLifetime,
            }), { wrapper: ({ children }) => <PluginSurfaceFocusEligibilityProvider active>{children}</PluginSurfaceFocusEligibilityProvider> });
            await waitForHomeGovernance(() => expect(hook.getCurrent().rows[0]?.subtitle).toContain('Release readiness'));
            expect(hook.getCurrent().read.sets).toEqual([]);
            expect(home.requests.filter(request => automationPath(request) === '/v3/automations/selected-saved')).toEqual([]);
            await hook.unmount();
        } finally { account.dispose(); }
    });

    it('reads Action attachments through the shared selected controller with paging and phase changes', async () => {
        const { useActionAutomationsSection } = await import('./useResourceAutomationsSection');
        const { WorkflowAttachedTriggerPageV1Schema } = await import('@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const lifetime = captureActiveServerAccountScopeLifetime();
        const page = WorkflowAttachedTriggerPageV1Schema.parse({ attached: [
            { automationId: 'action-check', triggerId: 'direct', workflowDefinitionId: 'builtin:review-and-converge',
                relation: 'direct', enabled: false, revision: 2, summary: { kind: 'action', phase: 'after', actionIds: ['session.archive'] },
                setUpBy: { accountId: 'account-a', displayName: 'Owner' } },
        ], nextCursor: 'next-action-page', skippedNotSharedCount: 2 });
        const requests: unknown[] = [];
        let failed = false;
        let presented = false;
        const initial = createDeferred<void>();
        home.answer(serverId, 'POST /v3/automations/query', { select: async input => {
            requests.push(input);
            await initial.promise;
            if (failed) return { status: 503, body: { error: 'database_transaction_timeout' } };
            const next = typeof input === 'object' && input !== null && 'cursor' in input;
            return { body: AutomationDefinitionListResponseSchema.parse({ automations: [], ...page,
                ...(next ? { attached: [{ ...page.attached[0]!, automationId: 'inline-action-check', workflowDefinitionId: null, triggerId: 'next' }], nextCursor: null } : {}) }) };
        } });
        const hook = await renderHook((props: { phase: 'before' | 'after' }) => useActionAutomationsSection({
            actionId: 'session.archive', phases: [props.phase], accountLifetime: lifetime,
        }), { initialProps: { phase: 'after' },
            wrapper: ({ children }) => <PluginSurfaceFocusEligibilityProvider active={presented}>{children}</PluginSurfaceFocusEligibilityProvider> });
        expect(hook.getCurrent().read.status).toBe('loading');
        expect(requests).toEqual([]);
        presented = true;
        await hook.rerender({ phase: 'after' });
        await act(async () => initial.resolve());
        await waitForHomeGovernance(() => expect(hook.getCurrent().read.status).not.toBe('loading'));
        expect(home.requests.filter(request => request.method === 'GET' && request.path.startsWith('/v3/automations?'))).toEqual([]);
        expect(requests).toEqual([expect.objectContaining({ actionId: 'session.archive', phase: 'after' })]);
        await waitForHomeGovernance(() => expect(hook.getCurrent().read.status).toBe('ready'));
        expect(hook.getCurrent().rows).toMatchObject([{ automationId: 'action-check', off: true }]);
        expect(hook.getCurrent().also).toEqual([]);
        expect(hook.getCurrent().skippedNotSharedCount).toBe(2);
        await hook.rerender({ phase: 'after' });
        expect(requests).toHaveLength(1);
        await act(async () => hook.getCurrent().read.loadMore());
        await waitForHomeGovernance(() => expect(hook.getCurrent().rows).toHaveLength(2));
        expect(requests.at(-1)).toMatchObject({ actionId: 'session.archive', phase: 'after', cursor: 'next-action-page' });
        await hook.rerender({ phase: 'before' });
        await waitForHomeGovernance(() => expect(hook.getCurrent().rows).toHaveLength(1));
        expect(requests.at(-1)).toMatchObject({ actionId: 'session.archive', phase: 'before' });
        expect(requests.at(-1)).not.toHaveProperty('cursor');
        const retained = hook.getCurrent().rows;
        failed = true;
        await act(async () => hook.getCurrent().read.retry());
        await waitForHomeGovernance(() => expect(hook.getCurrent().read.status).toBe('failed'));
        expect(hook.getCurrent().rows).toBe(retained);
        expect(requests).toHaveLength(4);
        expect(requests.every(input => typeof input === 'object' && input !== null && 'actionId' in input && !('subject' in input))).toBe(true);
    });

    it('reads Before and After triggers in one Home request on an Action detail', async () => {
        const { useActionAutomationsSection } = await import('./useResourceAutomationsSection');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the admitted physical Account');
        const requests: unknown[] = [];
        home.answer(serverId, 'POST /v3/automations/query', { select: input => {
            requests.push(input);
            return { body: AutomationDefinitionListResponseSchema.parse({
                automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0,
            }) };
        } });
        const hook = await renderHook(() => useActionAutomationsSection({ actionId: 'deployments.deploy', accountLifetime }), {
            wrapper: ({ children }) => <PluginSurfaceFocusEligibilityProvider active>{children}</PluginSurfaceFocusEligibilityProvider>,
        });
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().read.status).toBe('ready'));
            expect(requests).toHaveLength(1);
            expect(requests[0]).toMatchObject({ actionId: 'deployments.deploy' });
            expect(requests[0]).not.toHaveProperty('phase');
        } finally { await hook.unmount(); }
    });

    it('creates an Action Link through the admitted trigger writer without resource placement', async () => {
        const { useActionAutomationsSection } = await import('./useResourceAutomationsSection');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the admitted physical Account');
        home.answer(serverId, 'POST /v3/automations/query', { body: AutomationDefinitionListResponseSchema.parse({
            automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0,
        }) });
        const hook = await renderHook(() => useActionAutomationsSection({ actionId: 'deployments.deploy', accountLifetime }), {
            wrapper: ({ children }) => <PluginSurfaceFocusEligibilityProvider active>{children}</PluginSurfaceFocusEligibilityProvider>,
        });
        await act(async () => hook.getCurrent().link.setOpen(true));
        await waitForHomeGovernance(() => expect(hook.getCurrent().link.whenStatus).toBe('ready'));
        const start = hook.getCurrent().link.whenOptions.find(option => option.id === 'action:after:deployments.deploy');
        if (!start?.trigger) throw new Error('Expected an admitted After Action start');
        await act(async () => hook.getCurrent().link.setDraft({ workflow: 'builtin:review-and-converge', trigger: start.trigger }));
        let outcome: Awaited<ReturnType<ReturnType<typeof hook.getCurrent>['link']['submit']>> | undefined;
        await act(async () => { outcome = await hook.getCurrent().link.submit('accept'); });
        if (outcome && !outcome.ok && outcome.phase === 'link') {
            expect(home.requests.filter(request => request.method === 'POST' && automationPath(request) === '/v3/automations')).toEqual([]);
            throw outcome.error;
        }
        expect(outcome).toMatchObject({ ok: true, shared: [] });
        expect(rows).toHaveLength(1);
        await hook.unmount();
    });

    it('links an admitted Action from the shared sheet without a resource audience or execution placement', async () => {
        const { useActionAutomationsSection } = await import('./useResourceAutomationsSection');
        const { SubjectTriggersSectionContent } = await import('./SubjectTriggersSection');
        const { ValueFieldSelect } = await import('@/components/ui/forms/ValueFieldSelect');
        const { SelectionList } = await import('@/components/ui/selectionList');
        const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { openAutomationTriggerDefinitionStoredEnvelopeV1 } = await import('@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent');
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the admitted physical Account');
        home.answer(serverId, 'POST /v3/automations/query', { body: AutomationDefinitionListResponseSchema.parse({
            automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0,
        }) });
        function ActionHost() {
            const automations = useActionAutomationsSection({ actionId: 'deployments.deploy', accountLifetime });
            return <SubjectTriggersSectionContent subject={{ kind: 'action', actionId: 'deployments.deploy' }}
                subjectName="Deploy environment" automations={automations} />;
        }
        const screen = await renderAccountScreen(<PluginSurfaceFocusEligibilityProvider active><ListPresentationProvider value="page">
            <ActionHost />
        </ListPresentationProvider></PluginSurfaceFocusEligibilityProvider>);
        await waitForHomeGovernance(() => expect(screen.findByTestId('subject-triggers-link')).not.toBeNull());
        await act(async () => screen.findByTestId('subject-triggers-link')!.props.onPress());
        const choices = () => screen.findAllByType(ValueFieldSelect);
        const picker = () => screen.findAllByType(SelectionList).find(list => list.props.testID === 'resource-link-pick');
        await waitForHomeGovernance(() => expect(picker()).toBeDefined());
        await act(async () => picker()!.props.onSelect('builtin:review-and-converge'));
        await waitForHomeGovernance(() => expect(choices().find(select => select.props.testID === 'resource-link-when')?.props.items)
            .toEqual(expect.arrayContaining([expect.objectContaining({ id: 'action:after:deployments.deploy' })])));
        await act(async () => choices().find(select => select.props.testID === 'resource-link-when')!.props.onSelect('action:after:deployments.deploy'));
        expect(screen.findByTestId('resource-link-share')).toBeNull();
        expect(screen.findByTestId('resource-link-submit')!.props.disabled).toBe(false);
        await act(async () => screen.findByTestId('resource-link-submit')!.props.onPress());
        await waitForHomeGovernance(() => expect(rows, screen.getTextContent()).toHaveLength(1));
        const creates = home.requests.filter(request => request.method === 'POST' && automationPath(request) === '/v3/automations');
        expect(creates).toHaveLength(1);
        const submitted = AutomationDefinitionCreateRequestSchema.parse(creates[0]!.input);
        expect(submitted.assignments ?? []).toEqual([]);
        const row = submitted.triggers[0]!;
        if (row.trigger.kind !== 'action' || !('triggerDefinitionEnvelope' in row.trigger)) throw new Error('Expected private Action definition');
        expect(openAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', envelope: row.trigger.triggerDefinitionEnvelope,
            binding: { v: 1, automationId: submitted.automationId, triggerId: row.triggerId, triggerRevision: 0, triggerKind: 'action' } }))
            .toEqual({ kind: 'available', definition: { kind: 'action', phase: 'after', actionIds: ['deployments.deploy'] } });
        expect(home.requests.filter(request => request.path.includes('/access/grants') || request.path.endsWith('/access'))).toEqual([]);
        await screen.unmount();
    });

    it('retains legacy resource Link intake on unrelated rerenders and rebinds an actual resource change', async () => {
        const { useResourceAutomationsSection } = await import('./useResourceAutomationsSection');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        home.answer(serverId, 'POST /v3/automations/query', { body: AutomationDefinitionListResponseSchema.parse({
            automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0,
        }) });
        const hook = await renderHook((props: { environmentId: string }) => useResourceAutomationsSection({ serverId,
            subject: { kind: 'environment', machineId: project.machineId, environmentId: props.environmentId } }), {
            initialProps: { environmentId: 'production' },
            wrapper: ({ children }) => <PluginSurfaceFocusEligibilityProvider active>{children}</PluginSurfaceFocusEligibilityProvider>,
        });
        const draft = { workflow: 'builtin:review-and-converge', trigger: {
            kind: 'action', phase: 'after', actionIds: ['deployments.deploy'], enabled: true } } satisfies import('./useResourceAutomationsSection').ResourceAutomationLinkDraft;
        await act(async () => hook.getCurrent().link.setDraft(draft));
        const trigger = hook.getCurrent().link.draft?.trigger;
        await hook.rerender({ environmentId: 'production' });
        expect(hook.getCurrent().link.draft?.trigger).toBe(trigger);
        await hook.rerender({ environmentId: 'staging' });
        await act(async () => hook.getCurrent().link.setDraft(draft));
        expect(hook.getCurrent().link.draft?.trigger).toMatchObject({ subject: { kind: 'environment', serverId, environmentId: 'staging' } });
        await hook.unmount();
    });

    it('reads the selected resource page without a census and retains direct, context and skipped facts across failure and Retry', async () => {
        const { useResourceAutomationsSection } = await import('./useResourceAutomationsSection');
        const { AutomationSubjectV1Schema } = await import('@happier-dev/protocol/automations/automationSubjectV1');
        const { WorkflowAttachedTriggerPageV1Schema } = await import('@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const subject = AutomationSubjectV1Schema.parse({ kind: 'machine', serverId, machineId: project.machineId });
        const context = AutomationSubjectV1Schema.parse({ kind: 'environment', serverId, environmentId: 'environment' });
        const page = WorkflowAttachedTriggerPageV1Schema.parse({ attached: [
            { automationId: 'saved-direct', triggerId: 'direct', workflowDefinitionId: 'builtin:review-and-converge',
                relation: 'direct', enabled: false, revision: 2, summary: { kind: 'schedule', schedule: trigger('direct').schedule },
                setUpBy: { accountId: 'account-a', displayName: 'Owner' } },
            { automationId: 'saved-context', triggerId: 'context', workflowDefinitionId: 'builtin:review-and-converge',
                relation: 'context', enabled: true, revision: 1, summary: { kind: 'schedule', schedule: trigger('context').schedule },
                setUpBy: { accountId: 'member', displayName: 'Member' } },
        ], nextCursor: 'next-selected-page', skippedNotSharedCount: 3 });
        const requests: unknown[] = [];
        let failed = true;
        let empty = true;
        home.answer(serverId, 'POST /v3/automations/query', { select: input => {
            requests.push(input);
            if (!failed && empty) return { body: AutomationDefinitionListResponseSchema.parse({ automations: [],
                attached: [], nextCursor: null, skippedNotSharedCount: 0 }) };
            if (!failed && typeof input === 'object' && input !== null && 'cursor' in input) return {
                body: AutomationDefinitionListResponseSchema.parse({ automations: [], attached: [
                    { ...page.attached[0]!, automationId: 'saved-next', triggerId: 'next' },
                ], nextCursor: null, skippedNotSharedCount: 3 }),
            };
            return failed ? { status: 503, body: { error: 'database_transaction_timeout' } }
                : { body: AutomationDefinitionListResponseSchema.parse({ automations: [], ...page }) };
        } });
        const hook = await renderHook((props: { subject: typeof subject }) => useResourceAutomationsSection({ subject: props.subject, contextSubjects: [context] }), {
            initialProps: { subject },
            wrapper: ({ children }) => <PluginSurfaceFocusEligibilityProvider active>{children}</PluginSurfaceFocusEligibilityProvider>,
        });
        await waitForHomeGovernance(() => expect(hook.getCurrent().read.status).not.toBe('loading'));
        expect(requests).toContainEqual(expect.objectContaining({ subject, contextSubjects: [context] }));
        expect(hook.getCurrent().read.status).toBe('failed');
        expect(hook.getCurrent().rows).toEqual([]);
        failed = false;
        await act(async () => hook.getCurrent().read.retry());
        await waitForHomeGovernance(() => expect(hook.getCurrent().read.status).toBe('ready'));
        expect(hook.getCurrent().rows).toEqual([]);
        expect(hook.getCurrent().also).toEqual([]);
        empty = false;
        await act(async () => hook.getCurrent().read.retry());
        await waitForHomeGovernance(() => expect(hook.getCurrent().rows).toHaveLength(1));
        expect(hook.getCurrent().rows).toMatchObject([{ automationId: 'saved-direct', off: true, attachment: { relation: 'direct' } }]);
        expect(hook.getCurrent().also).toMatchObject([{ automationId: 'saved-context', attachment: { relation: 'context' } }]);
        expect(hook.getCurrent().skippedNotSharedCount).toBe(3);
        await act(async () => hook.getCurrent().read.loadMore());
        await waitForHomeGovernance(() => expect(hook.getCurrent().rows).toHaveLength(2));
        expect(hook.getCurrent().read.attachedPage?.nextCursor).toBeNull();
        expect(hook.getCurrent().skippedNotSharedCount).toBe(3);
        expect(requests).toContainEqual(expect.objectContaining({ subject, cursor: 'next-selected-page' }));
        const otherSubject = AutomationSubjectV1Schema.parse({ kind: 'machine', serverId, machineId: 'other-machine' });
        await hook.rerender({ subject: otherSubject });
        await waitForHomeGovernance(() => expect(hook.getCurrent().read.status).toBe('ready'));
        expect(requests.at(-1)).toMatchObject({ subject: otherSubject });
        expect(requests.at(-1)).not.toHaveProperty('cursor');
        expect(hook.getCurrent().rows).toHaveLength(1);
        const retained = hook.getCurrent().rows;
        failed = true;
        await act(async () => hook.getCurrent().read.retry());
        await waitForHomeGovernance(() => expect(hook.getCurrent().read.status).toBe('failed'));
        expect(hook.getCurrent().rows).toBe(retained);
        expect(requests.every(input => typeof input === 'object' && input !== null && 'subject' in input)).toBe(true);
        await hook.unmount();
    });
    it('renders the selected facts: own rows switch, others and broader rows read-only with their author, a counted not-shared line and Show more', async () => {
        const { SubjectTriggersSection } = await import('./SubjectTriggersSection');
        const { DEPLOYMENT_RECEIPT_EVENT_REFS_V1 } = await import('@happier-dev/protocol/deployments/deploymentReceiptEventsV1');
        const { WorkflowAttachedTriggerPageV1Schema } = await import('@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
        const row = (automationId: string, relation: 'direct' | 'context', accountId: string, displayName: string) => ({
            automationId, triggerId: automationId, workflowDefinitionId: 'builtin:review-and-converge', relation,
            enabled: true, revision: 1, summary: { kind: 'schedule', schedule: trigger(automationId).schedule },
            setUpBy: { accountId, displayName } });
        const page = WorkflowAttachedTriggerPageV1Schema.parse({ attached: [
            row('own', 'direct', 'account-a', 'Owner'), row('mara', 'direct', 'member', 'Mara'), row('broader', 'context', 'account-a', 'Owner'),
            { ...row('private-schedule', 'direct', 'member', 'Mara'), workflowDefinitionId: null },
            { ...row('after-deploy', 'direct', 'member', 'Mara'), workflowDefinitionId: null,
                summary: { kind: 'pluginEvent', eventRef: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded,
                    sourceSetupRequired: 'deploymentControllerChanged' } },
        ], nextCursor: 'more', skippedNotSharedCount: 1 });
        home.answer(serverId, 'POST /v3/automations/query', { select: () => ({
            body: AutomationDefinitionListResponseSchema.parse({ automations: [], ...page }) }) });
        const screen = await renderAccountScreen(<PluginSurfaceFocusEligibilityProvider active><ListPresentationProvider value="page">
            <SubjectTriggersSection subject={{ kind: 'environment', serverId, environmentId: 'environment' }} serverId={serverId} subjectName="Studio" />
        </ListPresentationProvider></PluginSurfaceFocusEligibilityProvider>);
        await waitForHomeGovernance(() => expect(screen.findByTestId('subject-triggers:own:own')).not.toBeNull());
        // The viewer's own trigger keeps its switch; another person's and a broader trigger are read here, changed in their workflow.
        expect(screen.findByTestId('subject-triggers:own:own-switch')).not.toBeNull();
        expect(screen.findByTestId('subject-triggers:mara:mara')).toBeNull();
        expect(screen.findByTestId('subject-triggers-read-only:mara:mara')).not.toBeNull();
        const privateSchedule = screen.findByTestId('subject-triggers-read-only:private-schedule:private-schedule');
        expect(privateSchedule).not.toBeNull();
        expect(privateSchedule?.props.onPress).toBeUndefined();
        const moved = screen.findByTestId('subject-triggers-read-only:after-deploy:after-deploy');
        expect(moved).not.toBeNull();
        expect(screen.getTextContent(moved!)).toContain('settingsPlugins.eventAutomationComposer.sourceStatusCode.deploymentControllerChanged');
        expect(screen.getTextContent(moved!)).toContain('workflows.triggers.section.setUpBy');
        expect(moved?.props.onPress).toBeUndefined();
        expect(screen.findByTestId('subject-triggers-also')).not.toBeNull();
        expect(screen.findByTestId('subject-triggers-read-only:broader:broader')).not.toBeNull();
        expect(screen.getTextContent()).toContain('workflows.triggers.section.setUpBy');
        expect(screen.getTextContent()).toContain('workflows.triggers.section.alsoRunsHere');
        expect(screen.findByTestId('subject-triggers-not-shared')).not.toBeNull();
        expect(screen.findByTestId('subject-triggers-more')).not.toBeNull();
        await act(async () => screen.findByTestId('subject-triggers-read-only:mara:mara')!.props.onPress());
        expect(routerPush).toHaveBeenLastCalledWith(expect.objectContaining({ pathname: '/workflows/[id]',
            params: expect.objectContaining({ id: 'builtin:review-and-converge' }) }));
        await screen.unmount();
    });
    it('reviews a linked Workflow against the profile grant audience only when linking, and declines without writes', async () => {
        const { useResourceAutomationsSection } = await import('./useResourceAutomationsSection');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { ArtifactAccessGrantsListResponseV1Schema } = await import('@happier-dev/protocol/artifacts/artifactAccessV1');
        const subject = { kind: 'approvalProfile' as const, serverId, profileId: 'artifact-careful' };
        const principal = { kind: 'group' as const, teamId: 'studio', groupId: 'release' };
        const definitionId = '11111111-1111-4111-8111-111111111111';
        home.answer(serverId, 'POST /v3/automations/query', { body: AutomationDefinitionListResponseSchema.parse({
            automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0,
        }) });
        const profileGrants = `/v1/artifacts/${subject.profileId}/access/grants`;
        home.answer(serverId, `GET ${profileGrants}`, { body: ArtifactAccessGrantsListResponseV1Schema.parse({
            artifactId: subject.profileId, ownerAccountId: 'account-a', access: 'owner', grants: [
                { principal, accessLevel: 'view', createdByAccountId: 'account-a', createdAt: 1, display: { name: 'Release' } },
            ],
        }) });
        const workflowGrants = `/v1/artifacts/${definitionId}/access/grants`;
        const reviews: unknown[] = [];
        home.answer(serverId, `GET ${workflowGrants}`, { select: raw => {
            reviews.push(raw);
            return { body: ArtifactAccessGrantsListResponseV1Schema.parse({ artifactId: definitionId,
                ownerAccountId: 'account-a', access: 'owner', grants: [], missingAudience: [principal] }) };
        } });
        const hook = await renderHook(() => useResourceAutomationsSection({ subject }), {
            wrapper: ({ children }) => <PluginSurfaceFocusEligibilityProvider active>{children}</PluginSurfaceFocusEligibilityProvider>,
        });
        await waitForHomeGovernance(() => expect(hook.getCurrent().read.status).toBe('ready'));
        expect(home.requests.filter(request => request.path === profileGrants || request.path === workflowGrants)).toEqual([]);
        await act(async () => hook.getCurrent().link.setDraft({ workflow: definitionId,
            trigger: { kind: 'action', phase: 'after', enabled: true, actionIds: ['deployments.deploy'] } }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().audience).toEqual([
            { kind: 'account', accountId: 'account-a' }, principal,
        ]));
        await waitForHomeGovernance(() => expect(hook.getCurrent().link.missingAudience).toEqual([principal]));
        expect(reviews).toHaveLength(1);
        expect(hook.getCurrent().link.draft?.trigger).toMatchObject({ subject });
        await act(async () => { expect(await hook.getCurrent().link.submit('decline')).toEqual({ ok: false, phase: 'declined', shared: [] }); });
        expect(home.requests.filter(request => (request.path === profileGrants || request.path === workflowGrants) && request.method !== 'GET')).toEqual([]);
        expect(rows).toEqual([]);
        await hook.unmount();
    });

    it('reads a canonical profile subject as itself: its own sentence, no legacy starters, and the selected read', async () => {
        const { SubjectTriggersSection } = await import('./SubjectTriggersSection');
        const { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } = await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        let commands: ReturnType<typeof useCurrentUiContextComposedCommands> = [];
        function Commands() { commands = useCurrentUiContextComposedCommands(); return null; }
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
        const requests: unknown[] = [];
        home.answer(serverId, 'POST /v3/automations/query', { select: input => {
            requests.push(input);
            return { body: AutomationDefinitionListResponseSchema.parse({ automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0 }) };
        } });
        const subject = { kind: 'approvalProfile' as const, serverId, profileId: 'artifact-careful' };
        const screen = await renderAccountScreen(<PluginSurfaceFocusEligibilityProvider active><ListPresentationProvider value="page">
            <CurrentUiContextCommandsProvider authority={captureActiveServerAccountScopeLifetime()}>
                <Commands /><SubjectTriggersSection subject={subject} subjectName="Careful agent" />
            </CurrentUiContextCommandsProvider>
        </ListPresentationProvider></PluginSurfaceFocusEligibilityProvider>);
        await waitForHomeGovernance(() => expect(requests).toContainEqual(expect.objectContaining({ subject })));
        await waitForHomeGovernance(() => expect(screen.findByTestId('subject-triggers-read')).toBeNull());
        expect(screen.getTextContent()).toContain('workflows.triggers.section.approvalProfileInfo');
        expect(screen.findByTestId('subject-triggers-add')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('workflows.triggers.guided.starter');
        // Settled with no rows and no starters: one line says what belongs here, never a blank sheet.
        expect(screen.findByTestId('subject-triggers-empty')).not.toBeNull();
        expect(screen.getTextContent()).toContain('workflows.triggers.section.empty');
        // Its starts settle with Actions a profile can link before or after: Link lands in its held place.
        await waitForHomeGovernance(() => expect(screen.findByTestId('subject-triggers-link')).not.toBeNull());
        expect(screen.findByTestId('subject-triggers-link-pending')).toBeNull();
        expect(screen.findByTestId('subject-triggers-starts-unavailable')).toBeNull();
        expect(commands.find(command => command.title === 'workflows.triggers.section.automate')).toBeUndefined();
        await screen.pressByTestIdAsync('subject-triggers-add');
        expect(screen.findByTestId('workflow-builder')).not.toBeNull();
        await screen.unmount();
    });
    it('lets a widget frame head a Project\'s section: its actions become the frame\'s, its rows stay the section\'s', async () => {
        const { SubjectTriggersSection } = await import('./SubjectTriggersSection');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { WidgetFrameBodyMetaContext } = await import('@/components/widgets/frame/widgetFrameBodyCaption');
        home.answer(serverId, 'POST /v3/automations/query', { body: AutomationDefinitionListResponseSchema.parse({
            automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0 }) });
        const subject = { kind: 'project' as const, serverId, projectKey: 'project-happier' };
        // The frame (WidgetArea) holds what its body lends and draws it in its header.
        function Frame() {
            const [meta, setMeta] = React.useState<React.ReactNode>(null);
            return <>
                <View testID="frame-header">{meta}</View>
                <WidgetFrameBodyMetaContext.Provider value={setMeta}>
                    <SubjectTriggersSection subject={subject} subjectName="happier" presentation="widget" />
                </WidgetFrameBodyMetaContext.Provider>
            </>;
        }
        const { View } = await import('react-native');
        const screen = await renderAccountScreen(<PluginSurfaceFocusEligibilityProvider active><Frame /></PluginSurfaceFocusEligibilityProvider>);
        await waitForHomeGovernance(() => expect(screen.findByTestId('subject-triggers-empty')).not.toBeNull());
        const header = screen.findByTestId('frame-header')!;
        expect(header.findAll(node => node.props.testID === 'subject-triggers-add').length).toBeGreaterThan(0);
        // The frame names it: the section draws no title of its own, and says what belongs here first.
        expect(screen.getTextContent()).not.toContain('workflows.triggers.section.title');
        expect(screen.findByTestId('subject-triggers-description')).not.toBeNull();
        expect(screen.getTextContent()).toContain('workflows.triggers.section.projectInfo');
        await screen.unmount();
    });
    it('shows unreadable Machine starts inside Link after opening it', async () => {
        const { SelectionList } = await import('@/components/ui/selectionList');
        const { SubjectTriggersSection } = await import('./SubjectTriggersSection');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { ListPresentationProvider, PageFrameWidthsContext } = await import('@/components/ui/lists/listPresentation');
        home.answer(serverId, 'POST /v3/automations/query', { body: AutomationDefinitionListResponseSchema.parse({
            automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0 }) });
        const sectionAtWidth = (column: number) => <PluginSurfaceFocusEligibilityProvider active><ListPresentationProvider value="page">
            <PageFrameWidthsContext.Provider value={{ outer: 1440, column }}>
                <SubjectTriggersSection subject={{ kind: 'machine', serverId, machineId: 'unreachable-machine' }} subjectName="Studio" />
            </PageFrameWidthsContext.Provider>
        </ListPresentationProvider></PluginSurfaceFocusEligibilityProvider>;
        const screen = await renderAccountScreen(sectionAtWidth(720));
        await waitForHomeGovernance(() => expect(screen.findByTestId('subject-triggers-link')).not.toBeNull());
        expect(screen.findByTestId('resource-link-starts-unavailable')).toBeNull();
        const actionOrder = () => [...new Set(screen.findAll((node) => node.props?.testID === 'subject-triggers-add'
            || node.props?.testID === 'subject-triggers-link').map((node) => node.props.testID as string))];
        expect(actionOrder()).toEqual(['subject-triggers-add', 'subject-triggers-link']);
        await screen.update(sectionAtWidth(358));
        expect(actionOrder()).toEqual(['subject-triggers-add', 'subject-triggers-link']);
        await screen.pressByTestIdAsync('subject-triggers-link');
        const picker = () => screen.findAllByType(SelectionList).find(list => list.props.testID === 'resource-link-pick');
        await waitForHomeGovernance(() => expect(picker()).toBeDefined());
        await act(async () => picker()!.props.onSelect('builtin:review-and-converge'));
        await waitForHomeGovernance(() => expect(screen.findByTestId('resource-link-starts-unavailable')).not.toBeNull());
        await screen.unmount();
    });
    it('keeps Environment Automations rows and explains that their starts need the catalog Machine online', async () => {
        const { SelectionList } = await import('@/components/ui/selectionList');
        const { SubjectTriggersSection } = await import('./SubjectTriggersSection');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const machineId = 'workflow-catalog-machine';
        await publishMachineInventoryForTest({ serverId, accountId: 'account-a' }, [
            createMachineFixture({ id: machineId, active: false, activeAt: 1 }),
        ]);
        home.answer(serverId, 'POST /v3/automations/query', { body: AutomationDefinitionListResponseSchema.parse({
            automations: [], nextCursor: null, skippedNotSharedCount: 0,
            attached: [{ automationId: 'daily-deploy-check', triggerId: 't1', workflowDefinitionId: null,
                relation: 'direct', enabled: true, revision: 1,
                summary: { kind: 'schedule', schedule: trigger('t1').schedule },
                setUpBy: { accountId: 'account-a', displayName: 'Owner' } }],
        }) });
        const screen = await renderAccountScreen(<PluginSurfaceFocusEligibilityProvider active><ListPresentationProvider value="page">
            <SubjectTriggersSection subject={{ kind: 'environment', machineId, environmentId: 'qa-live' }}
                serverId={serverId} subjectName="Production" />
        </ListPresentationProvider></PluginSurfaceFocusEligibilityProvider>);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('subject-triggers:daily-deploy-check:t1')).not.toBeNull());
            expect(screen.getTextContent()).not.toContain('workflows.triggers.section.startsNeedMachineOnline');
            await screen.pressByTestIdAsync('subject-triggers-link');
            const picker = () => screen.findAllByType(SelectionList).find(list => list.props.testID === 'resource-link-pick');
            await waitForHomeGovernance(() => expect(picker()).toBeDefined());
            await act(async () => picker()!.props.onSelect('builtin:review-and-converge'));
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('workflows.triggers.section.startsNeedMachineOnline'));
            expect(screen.findByTestId('resource-link-starts-unavailable')).toBeNull();
        } finally {
            await screen.unmount();
        }
    });
    it('offers withdrawal on the exact peer Environment schedule only to its manager', async () => {
        const { SubjectTriggersSection } = await import('./SubjectTriggersSection');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
        const environmentId = 'shared-environment';
        const peerSchedule = {
            automationId: 'peer-schedule', triggerId: 'selected', workflowDefinitionId: null,
            relation: 'direct' as const, enabled: true, revision: 3, environmentScheduleAttachment: true as const,
            summary: { kind: 'schedule' as const, schedule: trigger('selected').schedule },
            setUpBy: { accountId: 'account-b', displayName: 'Schedule author' },
        };
        const otherSchedule = { ...peerSchedule, triggerId: 'related', environmentScheduleAttachment: undefined };
        let selected = { ...peerSchedule } as typeof peerSchedule | null;
        const path = '/v3/automations/peer-schedule/triggers';
        home.answer(serverId, 'POST /v3/automations/query', { select: () => ({ body: AutomationDefinitionListResponseSchema.parse({
            automations: [], nextCursor: null, skippedNotSharedCount: 0,
            attached: [...(selected ? [selected] : []), otherSchedule,
                { ...otherSchedule, triggerId: 'context', relation: 'context' }],
        }) }) });
        home.answer(serverId, `PATCH ${path}`, { select: () => {
            selected = { ...peerSchedule, enabled: false, revision: 4 };
            return { body: { withdrawn: true } };
        } });
        home.answer(serverId, `DELETE ${path}`, { select: () => {
            selected = null;
            return { body: { withdrawn: true } };
        } });
        const section = (canManageEnvironment: boolean) => <PluginSurfaceFocusEligibilityProvider active>
            <ListPresentationProvider value="page">
                <SubjectTriggersSection subject={{ kind: 'environment', serverId, environmentId }}
                    subjectName="Shared environment" canManageEnvironment={canManageEnvironment} />
            </ListPresentationProvider>
        </PluginSurfaceFocusEligibilityProvider>;
        const screen = await renderAccountScreen(section(false));
        try {
            const directMenu = 'subject-triggers:peer-schedule:selected-more';
            const contextMenu = 'subject-triggers:peer-schedule:context-more';
            await waitForHomeGovernance(() => expect(
                screen.findByTestId('subject-triggers-read-only:peer-schedule:selected'),
            ).not.toBeNull());
            expect(screen.findByTestId(directMenu)).toBeNull();
            await screen.update(section(true));
            await waitForHomeGovernance(() => expect(screen.findByTestId(directMenu)).not.toBeNull());
            expect(screen.findByTestId(contextMenu)).toBeNull();
            expect(screen.findByTestId('subject-triggers:peer-schedule:related-more')).toBeNull();
            await screen.pressByTestIdAsync(directMenu);
            expect(screen.getTextContent()).toContain(t('workflows.triggers.popover.turnOff'));
            expect(screen.getTextContent()).toContain(t('workflows.triggers.row.removeTrigger'));
            expect(screen.getTextContent()).not.toContain(t('workflows.triggers.row.editTrigger'));
            expect(screen.getTextContent()).not.toContain(t('workflows.triggers.row.openWorkflow'));
            await screen.pressByTestIdAsync('pause-attached-schedule');
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('workflows.triggers.row.off')));
            await screen.pressByTestIdAsync(directMenu);
            expect(screen.findByTestId('pause-attached-schedule')).toBeNull();
            expect(screen.getTextContent()).not.toContain(t('workflows.triggers.popover.turnOn'));
            await screen.pressByTestIdAsync('remove-attached-schedule');
            await waitForHomeGovernance(() => expect(screen.findAllByType(WebAlertModal)).toHaveLength(1));
            await screen.pressByTestIdAsync('web-modal-confirm');
            await waitForHomeGovernance(() => expect(screen.findByTestId(
                'subject-triggers-read-only:peer-schedule:selected',
            )).toBeNull());
            expect(screen.findByTestId('subject-triggers-read-only:peer-schedule:related')).not.toBeNull();
            expect(home.requestsFor(path).map(({ method, input }) => ({ method, input }))).toEqual([
                { method: 'PATCH', input: { triggerId: 'selected', expectedRevision: 3, enabled: false } },
                { method: 'DELETE', input: { triggerId: 'selected', expectedRevision: 4 } },
            ]);
        } finally {
            await screen.unmount();
        }
    });
    // DEPLOY-AUDIT-1123: a watcher that cannot observe was said nowhere on the Environment, so its starts looked stuck.
    it.each(['watcher', 'webhook'] as const)('shows %s attention on its Environment Automations row', async (transport) => {
        const { SubjectTriggersSection } = await import('./SubjectTriggersSection');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
        const sourceStatus = { automationId: 'receipt-watch', triggerId: 't1', triggerRevision: 1,
            eventRef: { pluginId: 'happier.machine-services', localId: 'deployment-receipt-v1' },
            sourceSelectorId: crypto.randomUUID(),
            reporterMaterializationRef: { machineId: project.machineId, materializationId: 'materialization-1',
                pluginId: 'happier.machine-services' },
            reporterSourceCustody: { kind: 'development' as const, registeredRootId: 'generation-1' },
            state: 'attention' as const, code: 'sourceContractIncompatible' as const, observedCount: 0, admittedCount: 0,
            skippedCount: 0, lastObservedAt: null, lastDispositionAt: null, nextRetryAt: null, revision: 1 };
        home.answer(serverId, 'POST /v3/automations/query', { body: AutomationDefinitionListResponseSchema.parse({
            automations: [], nextCursor: null, skippedNotSharedCount: 0,
            attached: [{ automationId: 'receipt-watch', triggerId: 't1', workflowDefinitionId: null,
                relation: 'direct', enabled: true, revision: 1,
                ...(transport === 'watcher' ? { sourceStatus } : { webhookTerminationReason: 'sourceContractIncompatible' }),
                summary: { kind: 'schedule', schedule: trigger('t1').schedule },
                setUpBy: { accountId: 'account-a', displayName: 'Owner' } }],
        }) });
        const screen = await renderAccountScreen(<PluginSurfaceFocusEligibilityProvider active><ListPresentationProvider value="page">
            <SubjectTriggersSection subject={{ kind: 'environment', machineId: project.machineId, environmentId: 'qa-live' }}
                serverId={serverId} subjectName="Production" />
        </ListPresentationProvider></PluginSurfaceFocusEligibilityProvider>);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('subject-triggers:receipt-watch:t1')).not.toBeNull());
            await waitForHomeGovernance(() => expect(screen.getTextContent())
                .toContain(t(transport === 'watcher' ? 'settingsPlugins.eventAutomationComposer.sourceStatusState.attention'
                    : 'settingsPlugins.eventAutomationComposer.sourceStatusCode.sourceContractIncompatible')));
        } finally {
            await screen.unmount();
        }
    });
    it('shows a single Automations state while its rows are pending and its starts are unreachable', async () => {
        const { SubjectTriggersSectionContent } = await import('./SubjectTriggersSection');
        const { useResourceAutomationsSection } = await import('./useResourceAutomationsSection');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
        const rowsPending = createDeferred<void>();
        const rows = AutomationDefinitionListResponseSchema.parse({
            automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0,
        });
        home.answer(serverId, 'POST /v3/automations/query', { respondAfter: rowsPending.promise, body: rows });
        const subject = { kind: 'environment' as const, serverId, environmentId: 'first-deploy' };
        let current!: ReturnType<typeof useResourceAutomationsSection>;
        function EnvironmentAutomations() {
            current = useResourceAutomationsSection({ subject,
                executionContext: { machineId: 'unreachable-machine', directory: '~' } });
            return <SubjectTriggersSectionContent subject={subject} subjectName="Production" automations={current} />;
        }
        const screen = await renderAccountScreen(<PluginSurfaceFocusEligibilityProvider active><ListPresentationProvider value="page">
            <EnvironmentAutomations />
        </ListPresentationProvider></PluginSurfaceFocusEligibilityProvider>);
        try {
            expect(current.link.whenStatus).toBe('idle');
            expect(screen.findByTestId('subject-triggers-read')).not.toBeNull();
            rowsPending.resolve();
            await waitForHomeGovernance(() => expect(screen.findByTestId('subject-triggers-read')).toBeNull());
            expect(screen.findByTestId('subject-triggers-starts-unavailable')).toBeNull();
            expect(current.link.whenStatus).toBe('idle');
        } finally {
            rowsPending.resolve();
            await screen.unmount();
        }
    });
    it('leaves a Machine\'s unread starts to the page when the page already says the Machine is offline', async () => {
        const { SubjectTriggersSection } = await import('./SubjectTriggersSection');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
        home.answer(serverId, 'POST /v3/automations/query', { body: AutomationDefinitionListResponseSchema.parse({
            automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0 }) });
        const screen = await renderAccountScreen(<PluginSurfaceFocusEligibilityProvider active><ListPresentationProvider value="page">
            <SubjectTriggersSection subject={{ kind: 'machine', serverId, machineId: 'unreachable-machine' }} subjectName="Studio" offlineStatedAbove />
        </ListPresentationProvider></PluginSurfaceFocusEligibilityProvider>);
        await waitForHomeGovernance(() => expect(screen.findByTestId('subject-triggers-add')).not.toBeNull());
        await waitForHomeGovernance(() => expect(screen.findByTestId('subject-triggers-read')).toBeNull());
        // No second cause with a Retry that cannot answer while offline, and no unseen Link place pushing Automate… in.
        expect(screen.findByTestId('subject-triggers-starts-unavailable')).toBeNull();
        expect(screen.findByTestId('subject-triggers-link-pending')).toBeNull();
        await screen.unmount();
    });
    it('reads a plugin resource without execution placement or opening a saved attachment body', async () => {
        const { useResourceAutomationsSection } = await import('./useResourceAutomationsSection');
        const { AutomationSubjectV1Schema } = await import('@happier-dev/protocol/automations/automationSubjectV1');
        const { WorkflowAttachedTriggerPageV1Schema } = await import('@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        serve({ ...fixture(), target: { kind: 'workflow', ref: 'builtin:review-and-converge' } });
        const page = WorkflowAttachedTriggerPageV1Schema.parse({ attached: [{
            automationId: 'digest', triggerId: 't1', workflowDefinitionId: 'builtin:review-and-converge',
            relation: 'direct', enabled: true, revision: 1, summary: { kind: 'schedule', schedule: trigger('t1').schedule },
            setUpBy: { accountId: 'account-a', displayName: 'Owner' },
        }], nextCursor: null, skippedNotSharedCount: 0 });
        home.answer(serverId, 'POST /v3/automations/query', { body: AutomationDefinitionListResponseSchema.parse({ automations: [], ...page }) });
        const subject = AutomationSubjectV1Schema.parse({ kind: 'plugin', serverId, pluginId: 'acme.tickets',
            subjectKindId: 'ticket', identity: { id: 'issue-1' } });
        const hook = await renderHook(() => useResourceAutomationsSection({ subject }), {
            wrapper: ({ children }) => <PluginSurfaceFocusEligibilityProvider active>{children}</PluginSurfaceFocusEligibilityProvider>,
        });
        await waitForHomeGovernance(() => expect(hook.getCurrent().read.status).toBe('ready'));
        expect(hook.getCurrent().project).toBeUndefined();
        expect(hook.getCurrent().rows).toHaveLength(1);
        const reads = () => home.requests.filter(request => request.method === 'GET' && automationPath(request) === '/v3/automations/digest');
        expect(reads()).toEqual([]);
        await hook.unmount();
    });
    it.each(['contextual project', 'remembered project', 'no project'] as const)('links a saved Workflow to a plugin ticket Event with %s', async mode => {
        const { useResourceAutomationsSection } = await import('./useResourceAutomationsSection');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const { formatWorkflowProblemMessage } = await import('@/components/workflows/presentation/workflowProblemPresentation');
        const definitionId = '00000000-0000-4000-8000-000000000209';
        const eventRef = { pluginId: 'fixture.qa-c-r15-tickets', localId: 'ticket-changed' };
        const subject = { kind: 'plugin', serverId, pluginId: eventRef.pluginId, subjectKindId: 'ticket',
            identity: { ticketId: 'ticket-1' } } as const;
        const execution = { machineId: mode === 'remembered project' ? 'remembered-machine' : 'm1',
            directory: mode === 'remembered project' ? '/repo/tickets' : '~' };
        if (mode !== 'no project') {
            const machines = [project.machineId, ...(mode === 'remembered project' ? [execution.machineId] : [])].map(id => {
                answerMachine(id);
                return createMachineFixture({ id, active: true, activeAt: Date.now(),
                    metadata: createMachineMetadataFixture({ homeDir: '/home/test' }) });
            });
            storage.getState().applyMachines(machines, true, { sourceServerId: serverId, sourceAccountId: 'account-a' });
        }
        if (mode === 'remembered project') {
            storage.getState().applyAuthoringMemory({ workflowProjectTargetsByDefinitionId: { [definitionId]: execution } });
        }
        await createWorkflowDefinition({ definitionId, definition: { version: 1, inputs: [], defaults: {},
            blocks: [{ id: 'read', name: 'Read own Machines', kind: 'action', actionId: 'machines.list', input: {} }] },
            metadata: { title: 'Private ticket check' } });
        home.answer(serverId, 'POST /v3/automations/query', { body: AutomationDefinitionListResponseSchema.parse({
            automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0,
        }) });
        const hook = await renderHook(() => useResourceAutomationsSection({ subject, machineId: project.machineId }), {
            wrapper: ({ children }) => <PluginSurfaceFocusEligibilityProvider active>{children}</PluginSurfaceFocusEligibilityProvider>,
        });
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().read.status).toBe('ready'));
            await act(async () => hook.getCurrent().link.setDraft({ workflow: definitionId, trigger: {
                kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId: 'ticket-1', sourceContractVersion: 1,
                sourceConfig: { ticketId: 'ticket-1' }, displayLabel: 'Ticket changed', filter: null, maximumObservationAgeMs: null,
                observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                    machineId: project.machineId, pluginId: eventRef.pluginId, materializationId: 'ticket-watcher',
                } },
            } }));
            let result!: Awaited<ReturnType<ReturnType<typeof hook.getCurrent>['link']['submit']>>;
            await act(async () => { result = await hook.getCurrent().link.submit('accept'); });
            const creates = home.requests.filter(request => request.method === 'POST' && automationPath(request) === '/v3/automations');
            if (mode === 'no project') {
                expect(result).toMatchObject({ ok: false, phase: 'link' });
                if (!result.ok && result.phase === 'link') {
                    expect(formatWorkflowProblemMessage(result.error)).toBe(t('projects.noneOpenDescription'));
                }
                expect(creates).toHaveLength(0);
                return;
            }
            if (!result.ok && result.phase === 'link') throw result.error;
            expect(result).toMatchObject({ ok: true, write: { set: { project: execution } } });
            expect(creates).toHaveLength(1);
            expect(AutomationDefinitionCreateRequestSchema.parse(creates[0]!.input)).toMatchObject({
                workflowDefinitionId: definitionId, assignments: [{ machineId: execution.machineId }],
                triggers: [{ trigger: { kind: 'pluginEvent', subject, observationTransport: {
                    watcherMaterializationRef: { machineId: project.machineId },
                } } }],
            });
        } finally { await hook.unmount(); }
    });
    it.each(['ticket', 'guard', 'guard with incompatible placement'] as const)('links a configured resource Event or shows the typed refusal (%s)', async event => {
        const guard = event !== 'ticket';
        const incompatible = event === 'guard with incompatible placement';
        const { useResourceAutomationsSection } = await import('./useResourceAutomationsSection');
        const { ResourceLinkWorkflowSheet } = await import('./ResourceLinkWorkflowSheet');
        const { TriggerPluginEventRows } = await import('./TriggerPluginEventRows');
        const { SelectionList } = await import('@/components/ui/selectionList');
        const { ValueFieldSelect } = await import('@/components/ui/forms/ValueFieldSelect');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const definitionId = '00000000-0000-4000-8000-000000000209';
        const eventRef = guard ? { pluginId: 'happier.machine.services', localId: 'guard-stopped' }
            : { pluginId: 'fixture.qa-c-r15-tickets', localId: 'ticket-changed' };
        const subject = guard ? { kind: 'session' as const, serverId, sessionId: 'session-old' }
            : { kind: 'plugin' as const, serverId, pluginId: eventRef.pluginId, subjectKindId: 'ticket',
                identity: { ticketId: 'ticket-1' } };
        const sourceConfig = guard ? { v: 1, serverId, machineId: project.machineId } : { ticketId: 'ticket-1' };
        const eventOption = {
            id: `event:${eventRef.localId}`, label: guard ? 'Guard stopped a Session' : 'Ticket changed', relation: 'event', subject,
            setupRequired: true, when: { kind: 'pluginEvent', value: null, eventRef }, trigger: null,
            eventSeed: { eventRef, monitoringMachineId: project.machineId, setupInput: {} },
        } as const;
        storage.getState().applyMachines([createMachineFixture({ id: project.machineId, active: true, activeAt: Date.now(),
            metadata: createMachineMetadataFixture({ homeDir: '/home/test' }) })], true,
        { sourceServerId: serverId, sourceAccountId: 'account-a' });
        await createWorkflowDefinition({ definitionId, definition: { version: 1, inputs: [], defaults: {},
            blocks: [{ id: 'read', name: 'Read own Machines', kind: 'action', actionId: 'machines.list', input: {} }] },
            metadata: { title: 'Private resource check' } });
        serve({ ...fixture(), target: { kind: 'workflow', ref: definitionId } });
        if (incompatible) {
            const row = rows[0]!;
            rows = [AutomationDefinitionDetailSchema.parse({ ...row, assignments: [], executionRecipe: {
                v: 2, templateVersion: row.templateVersion, placement: 'action_invocation',
                workflow: { t: 'plain', v: { executionTarget: { kind: 'session' } } }, triggerEvidence: null,
            } })];
        }
        home.answer(serverId, 'POST /v3/automations/query', { select: raw => ({
            body: AutomationDefinitionDetailsRequestSchema.safeParse(raw).success
                ? selectWorkflowAutomationDetailsFixture(rows, raw)
                : AutomationDefinitionListResponseSchema.parse({ automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0 }),
        }) });
        let linkError: unknown;
        function ResourceLink() {
            const anchor = React.useRef<View>(null);
            const { link, accountLifetime } = useResourceAutomationsSection({ subject, machineId: project.machineId, sourceAudience: [] });
            const [open, setOpen] = React.useState(true);
            return <View ref={anchor}>{open && <ResourceLinkWorkflowSheet anchorRef={anchor} resourceName={guard ? 'Session' : 'Ticket 1'}
                link={{ ...link, whenOptions: [eventOption], whenStatus: 'ready', submit: async decision => {
                    const result = await link.submit(decision);
                    if (!result.ok && result.phase === 'link') linkError = result.error;
                    return result;
                } }} serverId={serverId}
                machineId={project.machineId} accountLifetime={accountLifetime}
                onRequestClose={() => setOpen(false)} onLinked={() => setOpen(false)} />}</View>;
        }
        const screen = await renderAccountScreen(<PluginSurfaceFocusEligibilityProvider active>
            <ResourceLink />
        </PluginSurfaceFocusEligibilityProvider>);
        try {
            await waitForHomeGovernance(() => {
                const step = screen.findAllByType(SelectionList)[0]!.props.rootStep;
                expect(step.sections.flatMap((section: { options: readonly unknown[] }) => section.options)).toEqual(expect.arrayContaining([
                    expect.objectContaining({ id: definitionId }),
                ]));
            });
            await act(async () => screen.findAllByType(SelectionList)[0]!.props.onSelect(definitionId));
            await act(async () => screen.findAllByType(ValueFieldSelect)[1]!.props.onSelect(eventOption.id));
            await act(async () => screen.findAllByType(TriggerPluginEventRows)[0]!.props.onChange({
                kind: 'pluginEvent', value: { kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId: guard ? 'machine-event:guard' : 'ticket-1',
                    sourceContractVersion: 1, sourceConfig, displayLabel: eventOption.label,
                    filter: null, maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull',
                        watcherMaterializationRef: { machineId: project.machineId, pluginId: eventRef.pluginId, materializationId: `${eventRef.localId}-watcher` },
                    } },
            }));
            loseNextWriteReply = !incompatible;
            await screen.pressByTestIdAsync('resource-link-submit');
            if (incompatible) {
                expect(linkError).toMatchObject({ failure: { details: { code: 'workflow_trigger_placement_mismatch' } } });
                expect(screen.findByTestId('resource-link-failure')).not.toBeNull();
                expect(screen.getTextContent()).toContain(t('workflows.problem.triggerPlacementMismatch'));
                expect(rows[0]!.triggers).toHaveLength(1);
                return;
            }
            if (linkError && rows[0]?.triggers.length === 1) throw linkError;
            expect(screen.findByTestId('resource-link-failure')).not.toBeNull();
            expect(screen.getTextContent()).toContain(t('workflows.problem.unanswered'));
            expect(rows).toHaveLength(1);
            const savedIds = rows[0]!.triggers.map(trigger => trigger.id);
            expect(savedIds).toHaveLength(2);
            expect(mutations[0]!.input.triggers).toEqual(expect.arrayContaining([
                expect.objectContaining({ kind: 'new', trigger: expect.objectContaining({ kind: 'pluginEvent', eventRef, subject }) }),
            ]));
            await screen.pressByTestIdAsync('resource-link-submit');
            expect(rows).toHaveLength(1);
            expect(rows[0]!.triggers.map(trigger => trigger.id)).toEqual(savedIds);
            expect(screen.findByTestId('resource-link-sheet')).toBeNull();
        } finally { await screen.unmount(); }
    });

    it.each([false, true])('retries an inline Session addition through the shared editor (changed draft: %s)', async changed => {
        const sessionId = 'session-link';
        answerMachine(project.machineId);
        storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId,
            active: false, encryptionMode: 'plain', metadataLayoutVersion: 1,
            metadata: { name: 'Session link' } as ReturnType<typeof createSessionFixture>['metadata'],
            ownerMetadataView: { path: '/repo', host: 'test', homeDir: '/home/test', machineId: project.machineId, flavor: 'claude' } })]);
        home.answer(serverId, 'POST /v3/automations/query', { select: raw => ({
            body: AutomationDefinitionDetailsRequestSchema.safeParse(raw).success
                ? selectWorkflowAutomationDetailsFixture(rows, raw)
                : selectWorkflowAutomationListFixture(rows, raw),
        }) });
        const hook = await renderHook(() => useAccountWorkflowEditor({
            read: { sets: [], retry: () => undefined, attachedPage: undefined }, lifetimeSessionId: sessionId,
        }));
        try {
            const editor = hook.getCurrent();
            const target = fixture().target!;
            const add = (hour: number) => editor.add({ target, lifetimeSession: { sessionId }, trigger: {
                kind: 'schedule', enabled: true, schedule: { kind: 'cron', scheduleExpr: `0 ${hour} * * *`,
                    everyMs: null, timezone: null },
            } }, undefined);
            loseNextWriteReply = true;
            await act(async () => { await expect(add(9)).rejects.toMatchObject({ code: 'workflow_outcome_unresolved' }); });
            expect(rows).toHaveLength(1);
            const first = rows[0]!.triggers[0]!.id;
            let write!: Awaited<ReturnType<typeof add>>;
            await act(async () => { write = await add(changed ? 10 : 9); });
            expect(rows.flatMap(row => row.triggers)).toHaveLength(changed ? 2 : 1);
            if (changed) {
                expect(write.triggerId).not.toBe(first);
            } else {
                expect(write.triggerId).toBe(first);
            }
        } finally { await hook.unmount(); }
    });

    it('refreshes the owned ticket row when its Run starts and settles', async () => {
        const { SubjectTriggersSection } = await import('./SubjectTriggersSection');
        const { TriggerRow } = await import('./TriggerRow');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { publishHomeAccountChangeWake } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { buildAutomationRunSummaryChangeEntityIdV1 } = await import('@happier-dev/protocol/changes');
        const { WorkflowRunLastStartedSummaryV1Schema } = await import('@happier-dev/protocol/workflows/workflowProgressV1');
        const subject = { kind: 'plugin', serverId, pluginId: 'acme.tickets',
            subjectKindId: 'ticket', identity: { id: 'ticket-1' } } as const;
        const automationId = 'ticket-link';
        const clock = '2026-12-26T14:00:00.000Z';
        const runId = '00000000-0000-4000-8000-000000000209';
        let runState: 'running' | 'succeeded' | null = null;
        let reads = 0;
        home.answer(serverId, 'POST /v3/automations/query', { select: () => {
            reads += 1;
            const lastRun = runState && WorkflowRunLastStartedSummaryV1Schema.parse({ id: runId, state: runState,
                workflowCustodyState: null, attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false,
                createdAt: clock, startedAt: clock });
            return { body: AutomationDefinitionListResponseSchema.parse({ automations: [], attached: [{
                automationId, triggerId: 't1', workflowDefinitionId: 'builtin:review-and-converge',
                relation: 'direct', enabled: true, revision: 1, summary: { kind: 'schedule', schedule: trigger('t1').schedule },
                setUpBy: { accountId: 'account-a', displayName: 'Owner' }, lastRun,
            }], nextCursor: null, skippedNotSharedCount: 0 }) };
        } });
        const screen = await renderAccountScreen(<PluginSurfaceFocusEligibilityProvider active>
            <SubjectTriggersSection subject={subject} subjectName="Ticket 1" />
        </PluginSurfaceFocusEligibilityProvider>);
        const row = () => screen.findAllByType(TriggerRow).find(node => node.props.testID === `subject-triggers:${automationId}:t1`);
        const wake = (id: string) => act(async () => {
            const change = publishHomeAccountChangeWake(serverId, { t: 'account-change', changeKinds: ['automation'],
                entityIds: [buildAutomationRunSummaryChangeEntityIdV1(id, runId)] }, 'socket');
            expect(change.workflowTriggersAffect).toBe(false);
        });
        try {
            await waitForHomeGovernance(() => expect(row()?.props.outcome).toBeNull());
            const initialReads = reads;
            await wake('other-automation');
            expect(reads).toBe(initialReads);
            runState = 'running';
            await wake(automationId);
            await waitForHomeGovernance(() => expect(row()?.props.outcome?.text).toBe('workflows.runState.running'));
            runState = 'succeeded';
            await wake(automationId);
            await waitForHomeGovernance(() => expect(row()?.props.outcome?.text).toBe('workflows.runState.succeeded'));
            expect(reads).toBe(initialReads + 2);
        } finally { await screen.unmount(); }
    });

    it.each(['schedule', 'action', 'pluginEvent', 'backup', 'lifetimeSession'] as const)('links a built-in Workflow through the trigger owner without an Artifact grant review (%s)', async kind => {
        const { useResourceAutomationsSection } = await import('./useResourceAutomationsSection');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        home.answer(serverId, 'POST /v3/automations/query', { body: AutomationDefinitionListResponseSchema.parse({
            automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0,
        }) });
        if (kind === 'lifetimeSession') storage.getState().applySessions([createSessionFixture({ id: 'session-link', serverId,
            active: false, encryptionMode: 'plain', metadataLayoutVersion: 1,
            // Layout 1 shared metadata omits the legacy owner fields in the UI Metadata alias.
            metadata: { name: 'Session link' } as ReturnType<typeof createSessionFixture>['metadata'],
            ownerMetadataView: { path: '/repo', host: 'test', homeDir: '/home/test', machineId: project.machineId, flavor: 'claude' } })]);
        const backup = { kind: 'backup', serverId, environmentId: 'source-environment' } as const;
        const hook = await renderHook(() => useResourceAutomationsSection(kind === 'lifetimeSession'
            ? { subject: { kind: 'session', serverId, sessionId: 'session-link' } }
            : { serverId, subject: { kind: 'environment', machineId: project.machineId, environmentId: 'source-environment' },
                sourceAudience: [{ kind: 'account', accountId: 'reader' }] }),
        { wrapper: ({ children }) => <PluginSurfaceFocusEligibilityProvider active>{children}</PluginSurfaceFocusEligibilityProvider> });
        await waitForHomeGovernance(() => expect(hook.getCurrent().read.status).toBe('ready'));
        const configuredTrigger: AutomationTriggerDefinitionInput = kind === 'schedule' || kind === 'lifetimeSession'
            ? { kind: 'schedule', enabled: true,
                schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } }
            : kind === 'action' ? { kind: 'action', phase: 'after', enabled: true, actionIds: ['deployments.deploy'],
                filter: { v: 1, all: [{ field: '/outcome', op: 'eq', value: 'failed' }] } }
                : { kind: 'pluginEvent', enabled: true,
                    eventRef: kind === 'backup' ? { pluginId: 'happier.machine.services', localId: 'backup-succeeded' }
                        : { pluginId: 'acme.deploy', localId: 'released' },
                    sourceInstanceId: 'production', sourceContractVersion: 1, sourceConfig: { environment: 'production' },
                    displayLabel: 'Production', observationTransport: { kind: 'checkpointedPull',
                        watcherMaterializationRef: { machineId: project.machineId,
                            pluginId: kind === 'backup' ? 'happier.machine.services' : 'acme.deploy', materializationId: 'deploy' } },
                    filter: null, maximumObservationAgeMs: null };
        const { buildResourceWorkflowTriggerStartOptions } = await import('./workflowTriggerStarts');
        const { PluginEventAutomationDeclarationV1Schema } = await import('@happier-dev/protocol/automations/automationEventDeclarationV1');
        const { DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1 } = await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
        const backupStart = kind === 'backup' && configuredTrigger.kind === 'pluginEvent'
            ? buildResourceWorkflowTriggerStartOptions({ subject: { ...backup, kind: 'environment' }, contextSubjects: [backup],
                actions: [], machineId: project.machineId, events: [{ eventRef: configuredTrigger.eventRef, title: 'Backup succeeded',
                    pluginName: null, automation: PluginEventAutomationDeclarationV1Schema.parse({ v: 1, eligible: true,
                        subjectKinds: ['backup', 'environment', 'machine'], completesActionIds: [DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1],
                        completionOutcome: 'succeeded',
                        source: { sourceContractVersion: 1, supportedObservationTransports: ['checkpointedPull'],
                            sourceConfigSchema: { type: 'object' }, setupActionRef: { pluginId: 'happier.machine.services', localId: 'backup-setup' } },
                    }) }] }).find(option => option.relation === 'event') : undefined;
        if (kind === 'backup') expect(backupStart).toBeDefined();
        await act(async () => hook.getCurrent().link.setDraft({ workflow: 'builtin:review-and-converge', trigger: configuredTrigger,
            ...(kind === 'lifetimeSession' ? { lifetimeSession: { sessionId: 'session-link' } } : {}) }, backupStart));
        expect(hook.getCurrent().link.missingAudience).toEqual([]);
        let outcome: Awaited<ReturnType<ReturnType<typeof useResourceAutomationsSection>['link']['submit']>> | undefined;
        await act(async () => { outcome = await hook.getCurrent().link.submit('accept'); });
        if (outcome && !outcome.ok && outcome.phase === 'link') throw outcome.error;
        expect(outcome).toMatchObject({ ok: true, shared: [], write: { set: { target: { kind: 'workflow', ref: 'builtin:review-and-converge' } } } });
        expect(rows).toHaveLength(1);
        const submitted = AutomationDefinitionCreateRequestSchema.parse(home.requests.find(request =>
            request.method === 'POST' && automationPath(request) === '/v3/automations')?.input);
        if (kind === 'lifetimeSession') {
            expect(hook.getCurrent().project).toBeUndefined();
            expect(submitted.scopeSessionId).toBe('session-link');
        }
        const submittedTrigger = submitted.triggers[0];
        if (!submittedTrigger) throw new Error('Expected the actual submitted trigger');
        if (kind === 'action') {
            const { openAutomationTriggerDefinitionStoredEnvelopeV1 } = await import('@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent');
            if (submittedTrigger.trigger.kind !== 'action' || !('triggerDefinitionEnvelope' in submittedTrigger.trigger)) throw new Error('Expected private Action definition');
            const { enabled: _enabled, ...authored } = configuredTrigger;
            expect(openAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', envelope: submittedTrigger.trigger.triggerDefinitionEnvelope,
                binding: { v: 1, automationId: submitted.automationId, triggerId: submittedTrigger.triggerId, triggerRevision: 0, triggerKind: 'action' } }))
                .toMatchObject({ kind: 'available', definition: { ...authored,
                    subject: { kind: 'environment', serverId, environmentId: 'source-environment' } } });
        } else if (kind === 'pluginEvent' || kind === 'backup') expect(submittedTrigger.trigger).toMatchObject({ ...configuredTrigger,
            subject: kind === 'backup' ? backup : { kind: 'environment', serverId, environmentId: 'source-environment' } });
        else expect(submittedTrigger.trigger).toEqual(configuredTrigger);
        expect(home.requests.filter(request => request.path.includes('/access/grants'))).toEqual([]);
        await hook.unmount();
    });
    it('offers admitted Account Action starts without a monitoring Machine and keeps explicit null unavailable', async () => {
        const { useResourceAutomationsSection } = await import('./useResourceAutomationsSection');
        const { useWorkflowActionCatalog } = await import('../presentation/useWorkflowActionCatalog');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { AutomationSubjectV1Schema } = await import('@happier-dev/protocol/automations/automationSubjectV1');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const physicalAccount = captureActiveServerAccountScopeLifetime();
        if (!physicalAccount) throw new Error('Expected the admitted physical Account');
        const subject = AutomationSubjectV1Schema.parse({ kind: 'environment', serverId, environmentId: 'production' });
        home.answer(serverId, 'POST /v3/automations/query', { body: AutomationDefinitionListResponseSchema.parse({
            automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0,
        }) });
        const hook = await renderHook((props: { accountLifetime: import('@/sync/domains/scope/serverAccountScope').ServerAccountScopeLifetime | null }) => {
            const section = useResourceAutomationsSection({ subject, accountLifetime: props.accountLifetime });
            const catalog = useWorkflowActionCatalog({ kind: 'machine', machineId: null, serverId }, 'automation',
                { accountLifetime: props.accountLifetime });
            return { ...section, catalogPhase: catalog.phase, catalogSpecs: catalog.specs };
        }, {
            initialProps: { accountLifetime: physicalAccount as typeof physicalAccount | null },
            wrapper: ({ children }) => <PluginSurfaceFocusEligibilityProvider active>{children}</PluginSurfaceFocusEligibilityProvider>,
        });
        await waitForHomeGovernance(() => expect(hook.getCurrent().read.status).toBe('ready'));
        expect(hook.getCurrent().accountLifetime).toBe(physicalAccount);
        await waitForHomeGovernance(() => expect(hook.getCurrent().catalogPhase).toBe('ready'));
        expect(hook.getCurrent().project).toBeUndefined();
        expect(hook.getCurrent().catalogSpecs).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'deployments.deploy' })]));
        await act(async () => hook.getCurrent().link.setOpen(true));
        await waitForHomeGovernance(() => expect(hook.getCurrent().link.whenStatus).toBe('ready'));
        expect(hook.getCurrent().link.whenOptions).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'action:before:deployments.deploy', subject }),
            expect.objectContaining({ id: 'action:after:deployments.deploy', subject }),
        ]));
        const reads = listRequests().length;
        await hook.rerender({ accountLifetime: null });
        expect(hook.getCurrent().accountLifetime).toBeNull();
        expect(hook.getCurrent().read.status).toBe('failed');
        expect(hook.getCurrent().read.retryable).toBe(false);
        expect(hook.getCurrent().rows).toEqual([]);
        expect(listRequests()).toHaveLength(reads);
        await hook.rerender({ accountLifetime: physicalAccount });
        await waitForHomeGovernance(() => expect(hook.getCurrent().read.status).toBe('ready'));
        expect(listRequests()).toHaveLength(reads);
        await act(async () => hook.getCurrent().read.retry());
        await waitForHomeGovernance(() => expect(listRequests()).toHaveLength(reads + 1));
        await hook.unmount();
    });
    it('settles a selected Automations read when the resource Home is unknown', async () => {
        const { SubjectTriggersSection } = await import('./SubjectTriggersSection');
        const screen = await renderScreen(<SubjectTriggersSection subject={{ kind: 'environment', serverId: 'unknown-home',
            environmentId: 'production' }} subjectName="Production" />);
        try {
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('workflows.triggers.section.automationsLoadFailed'));
            expect(listRequests()).toHaveLength(0);
        } finally { await screen.unmount(); }
    });
    it.each(['project', 'healthCheck', 'worktree database', 'plugin ticket'] as const)('settles saved Workflow Link review for an Account-private %s without waiting for share grants', async kind => {
        const { useResourceAutomationsSection } = await import('./useResourceAutomationsSection');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const definitionId = '00000000-0000-4000-8000-000000000207';
        await createWorkflowDefinition({ definitionId, definition: { version: 1, inputs: [], defaults: {},
            blocks: [{ id: 'read', name: 'Read own Machines', kind: 'action', actionId: 'machines.list', input: {} }] },
            metadata: { title: 'Private resource check' } });
        home.answer(serverId, 'POST /v3/automations/query', { body: AutomationDefinitionListResponseSchema.parse({
            automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0,
        }) });
        const sourceInstanceId = kind === 'project' ? project.machineId : kind === 'healthCheck' ? 'saved-checks' : 'database-source';
        const subject = {
            project: { kind: 'project', serverId, projectKey: 'private-project' },
            healthCheck: { kind: 'healthCheck', serverId, sourceInstanceId, checkId: 'check-http' },
            'worktree database': { kind: 'database', serverId, target: { kind: 'worktree', accountId: 'account-a',
                workspace: { serverId, workspaceId: 'worktree', machineId: project.machineId, rootPath: project.directory },
                installationId: 'database-installation', projectKey: 'private-project',
                source: { kind: 'env_file', path: '.env', variable: 'DATABASE_URL' } } },
            'plugin ticket': { kind: 'plugin', serverId, pluginId: 'fixture.qa-c-r15-tickets',
                subjectKindId: 'ticket', identity: { ticketId: 'ticket-1' } },
        } as const;
        const eventRef = kind === 'worktree database' ? { pluginId: 'happier.database', localId: 'finding-observed' }
            : { pluginId: 'happier.machine.services', localId: kind === 'project' ? 'project-setup-finished' : 'health-check-failed' };
        const hook = await renderHook(() => useResourceAutomationsSection({ subject: subject[kind],
            ...(kind === 'plugin ticket' || kind === 'worktree database' ? { machineId: project.machineId } : { executionContext: project }) }), {
            wrapper: ({ children }) => <PluginSurfaceFocusEligibilityProvider active>{children}</PluginSurfaceFocusEligibilityProvider>,
        });
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().read.status).toBe('ready'));
            await act(async () => hook.getCurrent().link.setDraft({ workflow: definitionId,
                trigger: kind === 'plugin ticket'
                    ? { kind: 'action', phase: 'before', enabled: true, actionIds: ['fixture.qa-c-r15-tickets/actions/review-ticket'] }
                    : { kind: 'pluginEvent', enabled: true, eventRef,
                    sourceInstanceId, sourceContractVersion: 1, sourceConfig: {}, displayLabel: 'Private resource',
                    observationTransport: { kind: 'checkpointedPull',
                        watcherMaterializationRef: { machineId: project.machineId, pluginId: eventRef.pluginId,
                            materializationId: kind === 'worktree database' ? 'finding-observed' : 'machine-services' } },
                    filter: null, maximumObservationAgeMs: null } }));
            expect(hook.getCurrent().link).toMatchObject({ loading: false, missingAudience: [] });
            const grantPath = `/v1/artifacts/${definitionId}/access/grants`;
            expect(home.requests.some(request => request.path === grantPath)).toBe(false);
            // Workbench and Ticket hand off to independent placement and plugin admission owners after review.
            if (kind === 'worktree database' || kind === 'plugin ticket') return;
            await act(async () => {
                const linked = await hook.getCurrent().link.submit('accept');
                if (!linked.ok && linked.phase === 'link') throw linked.error;
                expect(linked).toMatchObject({ ok: true, shared: [] });
            });
            expect(rows).toHaveLength(1);
            expect(home.requests.some(request => request.path === grantPath && request.method !== 'GET')).toBe(false);
        } finally { await hook.unmount(); }
    });

    it.each(['available', 'read failure', 'disabled'] as const)('settles the Session Link roster when sharing is %s', async mode => {
        const { useResourceAutomationsSection } = await import('./useResourceAutomationsSection');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { SessionAccessGrantsListResponseV1Schema } = await import('@happier-dev/protocol/sessions/access/sessionAccessOperationsV1');
        const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const definitionId = '00000000-0000-4000-8000-000000000206';
        await createWorkflowDefinition({ definitionId, definition: { version: 1, inputs: [], defaults: {},
            blocks: [{ id: 'read', name: 'Read own Machines', kind: 'action', actionId: 'machines.list', input: {} }] },
            metadata: { title: 'Private Session check' } });
        const sessionId = 'owned-private-session';
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/rootLayoutTestkit');
        const { tryWriteServerEnabledBitInPlace } = await import('@happier-dev/protocol/features/serverEnabledBit');
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const features = createRootLayoutFeaturesResponse();
        expect(tryWriteServerEnabledBitInPlace(features, 'sharing.session', mode !== 'disabled')).toBe(true);
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        home.answer(serverId, '/v1/features', { body: features });
        home.answer(serverId, '/v1/features/authenticated', { body: features });
        const roster = createDeferred<void>();
        const rosterPath = '/v2/sessions/access-grants/list';
        const grantPath = `/v1/artifacts/${definitionId}/access/grants`;
        const { createPlainSessionByIdResponseFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const session = createSessionFixture({ id: sessionId, serverId, active: false, encryptionMode: 'plain',
            metadataLayoutVersion: 1, metadata: { name: 'Private Session' } as ReturnType<typeof createSessionFixture>['metadata'],
            ownerMetadataView: { path: '/repo', host: 'test', homeDir: '/home/test', machineId: project.machineId, flavor: 'claude' } });
        storage.getState().applySessions([session]);
        home.answer(serverId, `GET /v2/sessions/${sessionId}`, { body: createPlainSessionByIdResponseFixture(session) });
        let rosterUnavailable = mode === 'read failure';
        home.answer(serverId, `POST ${rosterPath}`, { select: async () => {
            await roster.promise;
            if (rosterUnavailable) return { status: 503, body: { error: 'session_access_request_failed' } };
            return { body: SessionAccessGrantsListResponseV1Schema.parse({
                visibility: 'complete', owner: { kind: 'account', accountId: 'account-a', firstName: null, lastName: null,
                    username: 'owner', avatarUrl: null }, primaryTeamId: null, grants: [],
                effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: {
                    readTranscript: true, submitAgentInput: true, editSessionRecords: true, approveRuntimePermissions: true,
                    manageAccess: true, managePermissionDelegation: true, managePublicLink: true, archiveSession: true,
                    renameSession: true, assignResponsibility: true, stopSession: true, deleteSession: true,
                } },
            }) };
        } });
        home.answer(serverId, 'POST /v3/automations/query', { body: AutomationDefinitionListResponseSchema.parse({
            automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0,
        }) });
        const hook = await renderHook(() => useResourceAutomationsSection({ subject: { kind: 'session', serverId, sessionId } }),
            { wrapper: ({ children }) => <PluginSurfaceFocusEligibilityProvider active>{children}</PluginSurfaceFocusEligibilityProvider> });
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().read.status).toBe('ready'));
            expect(home.requests.filter(request => request.path === rosterPath)).toEqual([]);
            await act(async () => hook.getCurrent().link.setDraft({ workflow: definitionId, lifetimeSession: { sessionId },
                trigger: { kind: 'action', enabled: true, phase: 'after', actionIds: ['session.roles.add'] } }));
            if (mode === 'disabled') {
                await waitForHomeGovernance(() => expect(hook.getCurrent().link).toMatchObject({
                    loading: false, issue: { code: 'session_access_sharing_unavailable', retryable: false },
                }));
                await act(async () => expect(await hook.getCurrent().link.submit('accept')).toMatchObject({
                    ok: false, phase: 'sharing', error: { code: 'session_access_sharing_unavailable' },
                }));
                expect(home.requests.filter(request => request.path === rosterPath || request.path === grantPath)).toEqual([]);
                expect(rows).toHaveLength(0);
                return;
            }
            expect(hook.getCurrent().link.loading).toBe(true);
            expect(hook.getCurrent().link.missingAudience).toBeUndefined();
            await act(async () => expect(await hook.getCurrent().link.submit('accept')).toMatchObject({ ok: false, phase: 'sharing' }));
            expect(rows).toHaveLength(0);
            await act(async () => roster.resolve());
            if (mode === 'read failure') {
                await waitForHomeGovernance(() => expect(hook.getCurrent().link).toMatchObject({
                    loading: false, issue: { code: 'session_access_request_failed', retryable: true },
                }));
                await act(async () => expect(await hook.getCurrent().link.submit('accept')).toMatchObject({
                    ok: false, phase: 'sharing', error: { code: 'session_access_request_failed' },
                }));
                expect(rows).toHaveLength(0);
                rosterUnavailable = false;
                await act(async () => hook.getCurrent().link.retryReview());
            }
            await waitForHomeGovernance(() => expect(hook.getCurrent().link.missingAudience).toEqual([]));
            expect(home.requests.some(request => request.path === grantPath)).toBe(false);
            await act(async () => {
                const result = await hook.getCurrent().link.submit('accept');
                if (!result.ok && result.phase === 'link') throw result.error;
                expect(result).toMatchObject({ ok: true, shared: [] });
            });
            expect(rows).toHaveLength(1);
            expect(home.requests.filter(request => request.path === rosterPath)).toHaveLength(mode === 'read failure' ? 2 : 1);
            expect(home.requests.some(request => request.path === grantPath && request.method !== 'GET')).toBe(false);
        } finally { roster.resolve(); await hook.unmount(); }
    });

    it.each([
        { kind: 'environment', response: 'offline' },
        { kind: 'environment', response: 'failed' },
        { kind: 'managed_deployment', response: 'denied' },
        { kind: 'managed_deployment', response: 'ready' },
    ] as const)('settles the Workbench $kind Database Link from its owning Source when the Source is $response', async ({ kind, response }) => {
        const { useResourceAutomationsSection } = await import('./useResourceAutomationsSection');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
        const { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } = await import('@happier-dev/deployment-protocol/v1');
        const { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 } = await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { ProjectSourcesReadOutputV1Schema } = await import('@happier-dev/protocol/projects/sources/projectSourceV1');
        const { ArtifactAccessGrantsListResponseV1Schema } = await import('@happier-dev/protocol/artifacts/artifactAccessV1');
        const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const definitionId = '00000000-0000-4000-8000-000000000207';
        await createWorkflowDefinition({ definitionId, definition: { version: 1, inputs: [], defaults: {},
            blocks: [{ id: 'read', name: 'Read own Machines', kind: 'action', actionId: 'machines.list', input: {} }] },
            metadata: { title: 'Workbench Database check' } });
        const detail = createDeploymentEnvironmentDetailV1();
        const { id: environmentId, projectSourceId } = detail.environment;
        const contentArtifactId = detail.environment.contentArtifactId!;
        const account = await captureLazyActionAccountContext(serverId);
        await account.createArtifactDocument({ artifactId: contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: detail.content.name }, body: JSON.stringify(detail.content) });
        const environmentPath = `/v1/deployments/environments/${environmentId}`;
        const managedData = createDeploymentTargetLinkHeaderV1({ id: 'managed-data', environmentId, role: 'data',
            targetKind: 'neon', machines: [], members: [], source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.neon', localId: 'database' } } });
        home.answer(serverId, `GET ${environmentPath}`, { body: { ok: true, environment: { ...detail.environment, serverId },
            targetLinks: [...detail.targetLinks.map(row => row.targetLink), ...(kind === 'managed_deployment' ? [managedData] : [])] } });
        const owner = { kind: 'account', accountId: 'account-a' } as const;
        const recipient = { kind: 'team', teamId: 'workbench-audience' } as const;
        const sourcePath = `/v1/projects/sources/${projectSourceId}`;
        const sourceGate = createDeferred<void>();
        let sourceUnavailable = response === 'offline';
        home.answer(serverId, `GET ${sourcePath}`, { select: async () => {
            await sourceGate.promise;
            if (response === 'denied') return { status: 403, body: { ok: false, error: 'source_access_denied' } };
            if (sourceUnavailable) return { status: 503, body: { ok: false, error: 'source_backend_unavailable' } };
            if (response === 'failed') return { status: 500, body: {} };
            return { body: ProjectSourcesReadOutputV1Schema.parse({ ok: true, canManage: true, source: {
                id: projectSourceId, name: 'Workbench Source', revision: 1, createdByAccountId: owner.accountId,
                owner, audience: [{ principal: recipient, level: 'view' }],
            } }) };
        } });
        const grantPath = `/v1/artifacts/${definitionId}/access/grants`;
        const reviewed: unknown[] = [];
        home.answer(serverId, `GET ${grantPath}`, { select: (_body, request) => {
            reviewed.push(JSON.parse(new URL(request.url).searchParams.get('requestedAudience') ?? 'null'));
            return { body: ArtifactAccessGrantsListResponseV1Schema.parse({ artifactId: definitionId,
                ownerAccountId: owner.accountId, access: 'owner', grants: [], missingAudience: [recipient] }) };
        } });
        home.answer(serverId, 'POST /v3/automations/query', { body: AutomationDefinitionListResponseSchema.parse({
            automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0,
        }) });
        const target = kind === 'environment' ? { kind, environmentId, service: 'postgres' } as const
            : { kind, environmentId, targetLinkId: managedData.id } as const;
        const hook = await renderHook(() => useResourceAutomationsSection({
            subject: { kind: 'database', serverId, target }, machineId: project.machineId, accountLifetime: account.accountLifetime,
        }), { wrapper: ({ children }) => <PluginSurfaceFocusEligibilityProvider active>{children}</PluginSurfaceFocusEligibilityProvider> });
        const requestsTo = (path: string) => home.requests.filter(request => request.path.split('?')[0] === path);
        const trigger = { kind: 'action' as const, enabled: true, phase: 'after' as const, actionIds: [DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1] };
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().read.status).toBe('ready'));
            await act(async () => hook.getCurrent().link.setDraft({ workflow: 'builtin:review-and-converge', trigger }));
            expect(requestsTo(environmentPath)).toEqual([]);
            await act(async () => hook.getCurrent().link.setDraft({ workflow: definitionId, trigger }));
            expect(hook.getCurrent().link.loading).toBe(true);
            await waitForHomeGovernance(() => expect(requestsTo(sourcePath)).toHaveLength(1));
            expect(hook.getCurrent().link.missingAudience).toBeUndefined();
            await act(async () => expect(await hook.getCurrent().link.submit('accept')).toMatchObject({ ok: false, phase: 'sharing' }));
            expect(requestsTo(grantPath)).toEqual([]);
            expect(rows).toEqual([]);
            await act(async () => sourceGate.resolve());
            if (response === 'failed') {
                await waitForHomeGovernance(() => expect(hook.getCurrent().link).toMatchObject({
                    loading: false, issue: { message: 'projects.sources.readFailed', retryable: true },
                }));
                expect(requestsTo(grantPath)).toEqual([]);
                expect(rows).toEqual([]);
                return;
            }
            if (response !== 'ready') {
                const issue = { code: response === 'denied' ? 'source_access_denied' : 'source_backend_unavailable',
                    retryable: response === 'offline' };
                await waitForHomeGovernance(() => expect(hook.getCurrent().link).toMatchObject({ loading: false, issue }));
                await act(async () => expect(await hook.getCurrent().link.submit('accept')).toMatchObject({
                    ok: false, phase: 'sharing', error: issue,
                }));
                expect(requestsTo(grantPath)).toEqual([]);
                expect(rows).toEqual([]);
                if (response === 'denied') return;
                sourceUnavailable = false;
                await act(async () => hook.getCurrent().link.retryReview());
            }
            await waitForHomeGovernance(() => expect(hook.getCurrent().link.missingAudience).toEqual([recipient]));
            expect(reviewed).toEqual([[owner, recipient]]);
            expect(requestsTo(environmentPath)).toHaveLength(1);
            expect(requestsTo(sourcePath)).toHaveLength(response === 'offline' ? 2 : 1);
            expect(requestsTo('/v1/projects/sources')).toEqual([]);
            expect(requestsTo(grantPath).every(request => request.method === 'GET')).toBe(true);
            expect(rows).toEqual([]);
        } finally { sourceGate.resolve(); await hook.unmount(); account.dispose(); }
    });

    it.each([
        { kind: 'environment', principal: { kind: 'account', accountId: 'reader' } },
        { kind: 'environment', principal: { kind: 'team', teamId: 'team-studio' } },
        { kind: 'machine', principal: { kind: 'account', accountId: 'reader' } },
    ] as const)('keeps Resource Link declined read-only and awaits reviewed $kind sharing for $principal.kind before its one Workflow trigger write', async ({ kind, principal }) => {
        const { useResourceAutomationsSection } = await import('./useResourceAutomationsSection');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        home.answer(serverId, 'POST /v3/automations/query', { body: AutomationDefinitionListResponseSchema.parse({
            automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0,
        }) });
        const { ArtifactAccessGrantSetInputV1Schema, ArtifactAccessGrantsListResponseV1Schema,
            ArtifactAccessGrantMutationResponseV1Schema } = await import('@happier-dev/protocol/artifacts/artifactAccessV1');
        const definitionId = '11111111-1111-4111-8111-111111111111';
        const definition = fixture().target;
        if (definition?.kind !== 'inline') throw new Error('Expected the fixture Workflow definition');
        await home.artifacts(serverId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({ id: definitionId,
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent(WorkflowDefinitionArtifactHeaderV1Schema.parse({ kind: 'workflow-definition.v1', definitionId,
                revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Shared check' } })),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(WorkflowDefinitionArtifactBodyV1Schema.parse({
                kind: 'workflow-definition.v1', definition: definition.definition,
            })) }),
        }) });
        const machineAddress = `/v1/machines/${project.machineId}/access`;
        const machineGate = createDeferred<void>();
        home.answer(serverId, `GET ${machineAddress}`, { select: async () => {
            await machineGate.promise;
            return { body: {
            machineId: project.machineId, custodian: { accountId: 'account-a', displayName: 'Owner' },
            access: { custodian: { accountId: 'account-a', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
            canManage: true, ownDirectGrant: false, ownAccessSources: [],
            grants: [{ machineId: project.machineId, principal, level: 'view', display: { name: 'Reader' }, readiness: 'ready',
                audience: [{ accountId: 'reader', displayName: 'Reader', readiness: 'ready', reason: null, canPrepareKeys: false }],
                removal: { losesAccessAccountIds: ['reader'] } }],
        } }; } });
        const grants: import('@happier-dev/protocol/artifacts/artifactAccessV1').ArtifactAccessGrantRowV1[] = [];
        const grantGate = createDeferred<void>();
        const grantAddress = `/v1/artifacts/${definitionId}/access/grants`;
        const snapshot = () => ({ artifactId: definitionId, ownerAccountId: 'account-a', access: 'owner' as const, grants });
        home.answer(serverId, `GET ${grantAddress}`, { select: () => ({ body: ArtifactAccessGrantsListResponseV1Schema.parse({
            ...snapshot(), missingAudience: grants.length === 0 ? [principal] : [],
        }) }) });
        home.answer(serverId, `PUT ${grantAddress}`, { select: async raw => {
            const input = ArtifactAccessGrantSetInputV1Schema.parse(raw);
            await grantGate.promise;
            grants.push({ principal: input.principal, accessLevel: input.accessLevel, createdByAccountId: 'account-a',
                createdAt: 1, display: { name: 'Reader' } });
            return { body: ArtifactAccessGrantMutationResponseV1Schema.parse({ ...snapshot(), changed: true }) };
        } });
        const hook = await renderHook(({ hasAudience }: { hasAudience: boolean }) => useResourceAutomationsSection({
            serverId,
            subject: kind === 'environment' ? { kind: 'environment', machineId: project.machineId, environmentId: 'source-environment' }
                : { kind: 'machine', machineId: project.machineId },
            ...(kind === 'environment' && hasAudience ? { sourceAudience: [principal] } : {}),
        }), { initialProps: { hasAudience: false },
            wrapper: ({ children }) => <PluginSurfaceFocusEligibilityProvider active>{children}</PluginSurfaceFocusEligibilityProvider> });
        await waitForHomeGovernance(() => expect(hook.getCurrent().read.status).toBe('ready'));
        const grantRequests = () => home.requests.filter(request => request.path.startsWith(grantAddress));
        expect(grantRequests()).toEqual([]);
        expect(home.requests.filter(request => request.path === machineAddress)).toEqual([]);
        if (kind === 'machine') {
            await act(async () => hook.getCurrent().link.setDraft({ workflow: 'builtin:review-and-converge',
                trigger: { kind: 'schedule', enabled: true,
                    schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } } }));
            expect(hook.getCurrent().link).toMatchObject({ loading: false, missingAudience: [] });
            expect(home.requests.filter(request => request.path === machineAddress)).toEqual([]);
        }
        await act(async () => hook.getCurrent().link.setDraft({ workflow: definitionId,
            trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } } }));
        if (kind === 'machine') {
            expect(hook.getCurrent().link.loading).toBe(true);
            expect(grantRequests()).toEqual([]);
            await act(async () => machineGate.resolve());
        } else {
            expect(hook.getCurrent().link).toMatchObject({ loading: false, issue: { code: 'source_unavailable', retryable: false } });
            await act(async () => expect(await hook.getCurrent().link.submit('accept')).toMatchObject({
                ok: false, phase: 'sharing', error: { code: 'source_unavailable' },
            }));
            expect(grantRequests()).toEqual([]);
            expect(rows).toEqual([]);
            await hook.rerender({ hasAudience: true });
        }
        await waitForHomeGovernance(() => expect(hook.getCurrent().link.missingAudience).toEqual([principal]));
        await act(async () => { expect(await hook.getCurrent().link.submit('decline')).toEqual({ ok: false, phase: 'declined', shared: [] }); });
        expect(grantRequests().filter(request => request.method !== 'GET')).toEqual([]);
        expect(rows).toEqual([]);
        const retainedSubmit = hook.getCurrent().link.submit;
        await act(async () => hook.getCurrent().link.setDraft({ workflow: '22222222-2222-4222-8222-222222222222',
            trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } } }));
        await act(async () => { expect(await retainedSubmit('accept')).toMatchObject({
            ok: false, phase: 'sharing', shared: [], error: { code: 'action_account_scope_changed' },
        }); });
        expect(grantRequests().filter(request => request.method !== 'GET')).toEqual([]);
        expect(rows).toEqual([]);
        await act(async () => hook.getCurrent().link.setDraft({ workflow: definitionId,
            trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } } }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().link.missingAudience).toEqual([principal]));
        let submit!: ReturnType<ReturnType<typeof useResourceAutomationsSection>['link']['submit']>;
        await act(async () => { submit = hook.getCurrent().link.submit('accept'); });
        await waitForHomeGovernance(() => expect(grantRequests().filter(request => request.method === 'PUT')).toHaveLength(1));
        expect(rows).toEqual([]);
        await act(async () => { grantGate.resolve(); await submit; });
        expect(await submit).toMatchObject({ ok: true, shared: [principal], write: { set: { target: { kind: 'workflow', ref: definitionId } } } });
        expect(rows).toHaveLength(1);
        expect(rows[0]?.workflowDefinitionId).toBe(definitionId);
        await hook.unmount();
    });
    it('lists the captured built-in trigger in Triggered and keeps its existing settings reachable', async () => {
        // Account C, reload #164: this accepted Action receipt was missing from the Library.
        const set = WorkflowTriggerSetV1Schema.parse(capturedBuiltinTriggerSet);
        serve(set);
        const library = await renderHook(() => {
            const view = useWorkflowLibraryView(true);
            return { ...view, editor: useAccountWorkflowEditor({ read: view.accountWorkflows }) };
        });
        await waitForHomeGovernance(() => expect(library.getCurrent().libraryCoverage).toBe('complete'));
        await act(async () => library.getCurrent().setView('triggered'));
        const row = library.getCurrent().visibleLibraryRows.find(row => 'accountTrigger' in row
            && row.accountTrigger.automationId === set.automationId);
        expect(row).toMatchObject({
            accountTrigger: { triggers: [expect.objectContaining({ enabled: false })] },
            triggerSummary: t('workflows.triggers.summary.hourlyAt', { minute: '15' }),
            openTarget: { kind: 'accountTrigger', automationId: set.automationId, triggerId: set.triggers[0]!.id },
        });
        if (!row || row.openTarget.kind !== 'accountTrigger') throw new Error('Expected the captured built-in trigger');
        const target = row.openTarget;
        await act(async () => library.getCurrent().editor.open(target, { current: null }));
        expect(library.getCurrent().editor.popover).not.toBeNull();
    });

    it('shows the captured built-in trigger on its ordinary catalog page and opens its editor', async () => {
        const set = WorkflowTriggerSetV1Schema.parse(capturedBuiltinTriggerSet);
        serve(set);
        const { WorkflowBuiltinEditorHostScreen } = await import('../screens/WorkflowCatalogEditorHostScreen');
        const { WorkflowEditorBody } = await import('../screens/WorkflowEditorBody');
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const screen = await renderAccountScreen(<AppPaneProvider><WorkflowBuiltinEditorHostScreen workflow="builtin:review-and-converge" /></AppPaneProvider>);
        await waitForHomeGovernance(() => {
            expect(screen.findByType(WorkflowEditorBody).props.triggersSummary).toBe(formatTriggerSetSentence(set.triggers));
        });
        await screen.pressByTestIdAsync('workflow-builtin-when-toggle');
        const row = screen.findByTestId(`workflows-column:trigger:${set.automationId}`);
        expect(row).not.toBeNull();
        await act(async () => row!.props.onPress());
        expect(screen.findByTestId('workflows-column-trigger-popover-submit')).not.toBeNull();
    });

    it.each(['schedule', 'manual', 'pending', 'refused'] as const)('shows the %s trigger read in the catalog Canvas and Sentence', async (scenario) => {
        const { WorkflowBuiltinEditorHostScreen } = await import('../screens/WorkflowCatalogEditorHostScreen');
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const set = WorkflowTriggerSetV1Schema.parse(capturedBuiltinTriggerSet);
        const pending = createDeferred<void>();
        const manual = t('workflows.triggers.card.manualSentence');
        if (scenario === 'schedule') serve(set);
        if (scenario === 'pending') {
            listReply = async () => { await pending.promise; return listRows(); };
            home.answer(serverId, 'POST /v3/automations/query', { respondAfter: pending.promise, body: listRows() });
        }
        if (scenario === 'refused') home.answer(serverId, 'POST /v3/automations/query', { status: 403, body: { error: 'forbidden' } });
        const expected = scenario === 'schedule' ? formatTriggerSetSentence(set.triggers)
            : scenario === 'pending' ? t('common.loading')
            : scenario === 'refused' ? t('workflows.triggers.section.accountLoadFailed') : manual;
        const screen = await renderAccountScreen(<AppPaneProvider><WorkflowBuiltinEditorHostScreen workflow="builtin:review-and-converge" /></AppPaneProvider>);
        const read = (id: string) => {
            const region = screen.findByTestId(id);
            expect(region).not.toBeNull();
            const text = screen.getTextContent(region!);
            expect(text).toContain(expected);
            if (expected !== manual) expect(text).not.toContain(manual);
        };
        try {
            await waitForHomeGovernance(() => read('workflow-builtin-flow-starts-when'));
            await screen.pressByTestIdAsync('workflow-builtin-view:sentence');
            read('workflow-builtin-sentence');
        } finally {
            pending.resolve();
            await screen.unmount();
        }
    });

    it('changes the timing of the existing Account review habit while keeping its profile and reviewer inputs', async () => {
        const { addWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
        const { buildReviewHabitTriggerRequest } = await import('@/components/reviews/habit/reviewHabit');
        const request = buildReviewHabitTriggerRequest({ kind: 'account', project, launchProfileId: 'profile-a' },
            [{ kind: 'engine', engineId: 'coderabbit' }]);
        if (!request) throw new Error('Expected an Account review habit');
        await addWorkflowTrigger(request);
        const initial = rows[0]!;
        const trigger = initial.triggers[0]!;
        if (trigger.kind !== 'sessionLifecycle') throw new Error('Expected a Session lifecycle trigger');
        const { WorkflowBuiltinEditorHostScreen } = await import('../screens/WorkflowCatalogEditorHostScreen');
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const screen = await renderAccountScreen(<AppPaneProvider>
            <WorkflowBuiltinEditorHostScreen workflow="builtin:review-and-converge" />
        </AppPaneProvider>);
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflow-builtin-when-toggle')).not.toBeNull());
        await screen.pressByTestIdAsync('workflow-builtin-when-toggle');
        await waitForHomeGovernance(() => expect(screen.findByTestId(`workflows-column:trigger:${initial.id}`)).not.toBeNull());
        await screen.pressByTestIdAsync(`workflows-column:trigger:${initial.id}`);
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-when:turnCommitted');
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-submit');
        await waitForHomeGovernance(() => expect(rows[0]?.triggers[0]).toMatchObject({ events: ['turnCommitted'] }));

        expect(rows).toHaveLength(1);
        expect(rows[0]?.triggers).toMatchObject([{
            id: trigger.id, enabled: true, events: ['turnCommitted'],
            filter: { v: 1, all: trigger.filter?.all.filter(clause => clause.field !== '/changedFiles') },
        }]);
        const savedRecipe = rows[0]?.executionRecipe;
        if (savedRecipe?.v !== 2 || savedRecipe.workflow.t !== 'plain') throw new Error('Expected a canonical plain recipe');
        expect(AutomationStoredWorkflowDefinitionV2Schema.parse(savedRecipe.workflow.v).inputs).toEqual(request.inputs);
        await screen.unmount();
    });

    it('leaves a Session-lifetime rule of the same Workflow out of the catalog page Account triggers', async () => {
        const set = WorkflowTriggerSetV1Schema.parse(capturedBuiltinTriggerSet);
        serve(set);
        const sessionTrigger = { ...set.triggers[0]!, id: '00000000-0000-4000-8000-0000000000aa',
            schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } };
        const sessionSet = AutomationDefinitionDetailSchema.parse({ ...rows[0], id: 'session-set', scopeSessionId: 'session-a', triggers: [sessionTrigger] });
        rows = [...rows, sessionSet];
        installRow(sessionSet.id);
        const { WorkflowBuiltinEditorHostScreen } = await import('../screens/WorkflowCatalogEditorHostScreen');
        const { WorkflowEditorBody } = await import('../screens/WorkflowEditorBody');
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const screen = await renderAccountScreen(<AppPaneProvider><WorkflowBuiltinEditorHostScreen workflow="builtin:review-and-converge" /></AppPaneProvider>);
        await waitForHomeGovernance(() => {
            expect(screen.findByType(WorkflowEditorBody).props.triggersSummary).toBe(formatTriggerSetSentence(set.triggers));
        });
        await screen.pressByTestIdAsync('workflow-builtin-when-toggle');
        expect(screen.findByTestId(`workflows-column:trigger:${set.automationId}`)).not.toBeNull();
        expect(screen.findByTestId('workflows-column:trigger:session-set')).toBeNull();
    });

    it('keeps a saved Workflow represented once when its trigger also belongs to the Account census', async () => {
        const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const definitionId = '00000000-0000-4000-8000-000000000164';
        await createWorkflowDefinition({ definitionId, definition: { version: 1, inputs: [], defaults: {},
            blocks: [{ id: 'read', name: 'Read own Machines', kind: 'action', actionId: 'machines.list', input: {} }] },
            metadata: { title: 'Saved once' } });
        serve(WorkflowTriggerSetV1Schema.parse({ ...capturedBuiltinTriggerSet, target: { kind: 'workflow', ref: definitionId } }));
        const library = await renderHook(() => useWorkflowLibraryView(true));
        await waitForHomeGovernance(() => expect(library.getCurrent().libraryCoverage).toBe('complete'));
        expect(library.getCurrent().libraryRows.map(row => row.key)).toEqual([definitionId]);
    });

    describe('a saved Workflow whose triggers are switched off as a whole', () => {
        const definitionId = '00000000-0000-4000-8000-000000000164';
        async function serveSavedWorkflow(enabled: boolean) {
            const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
            await createWorkflowDefinition({ definitionId, definition: { version: 1, inputs: [], defaults: {},
                blocks: [{ id: 'read', name: 'Read own Machines', kind: 'action', actionId: 'machines.list', input: {} }] },
                metadata: { title: 'Saved once' } });
            serve(WorkflowTriggerSetV1Schema.parse({ ...fixture(false, [trigger('t1'), trigger('t2', 19)]), enabled,
                target: { kind: 'workflow', ref: definitionId } }));
        }

        it('goes on and off from its row in the Library, with every trigger keeping its own switch', async () => {
            await serveSavedWorkflow(false);
            const { ContextMenu } = await import('@happier-dev/plugin-ui');
            const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
            const { UniversalSearchRuntimeProvider } = await import('@/components/appShell/search/UniversalSearchRuntimeContext');
            const { WorkflowEventsFilterProvider } = await import('../events/workflowEventsFilter');
            const { WorkflowsLibraryHome } = await import('../library/WorkflowsLibraryHome');
            const screen = await renderAccountScreen(<InjectedAuthProvider credentials={null}>
                <UniversalSearchRuntimeProvider value={{ open: () => {}, buildCommands: () => [] }}>
                    <WorkflowEventsFilterProvider><WorkflowsLibraryHome /></WorkflowEventsFilterProvider>
                </UniversalSearchRuntimeProvider>
            </InjectedAuthProvider>);
            const row = () => screen.findAll(node => node.props.testID === `workflows-home:row:${definitionId}`
                && Array.isArray(node.props.secondaryActions))[0];
            const toggle = () => row()?.props.secondaryActions.find((action: Readonly<{ id: string }>) => action.id === 'toggle');
            await waitForHomeGovernance(() => expect(toggle()).toMatchObject({ label: t('workflows.triggers.popover.turnOn') }));
            await act(async () => { row()!.findByType(ContextMenu).props.onSelect('toggle'); });
            await waitForHomeGovernance(() => expect(rows[0]!.enabled).toBe(true));
            expect(rows[0]!.triggers.map(value => value.enabled)).toEqual([true, true]);
            await waitForHomeGovernance(() => expect(toggle()).toMatchObject({ label: t('workflows.triggers.popover.turnOff') }));
            await act(async () => { row()!.findByType(ContextMenu).props.onSelect('toggle'); });
            await waitForHomeGovernance(() => expect(rows[0]!.enabled).toBe(false));
            expect(rows[0]!.triggers.map(value => value.enabled)).toEqual([true, true]);
            await waitForHomeGovernance(() => expect(toggle()).toMatchObject({ label: t('workflows.triggers.popover.turnOn') }));
            await screen.unmount();
        });

        it('pauses and goes on from its own page with the same switch', async () => {
            await serveSavedWorkflow(true);
            const { useWorkflowTriggerSets } = await import('./useWorkflowTriggerSets');
            const { useWorkflowSwitch } = await import('./useWorkflowSwitch');
            const page = await renderHook(() => {
                const read = useWorkflowTriggerSets({ workflow: definitionId });
                return useWorkflowSwitch({ set: read.sets[0] ?? null, onRetry: read.retry });
            });
            await waitForHomeGovernance(() => expect(page.getCurrent()).toMatchObject({ off: false, pending: false }));
            await act(async () => page.getCurrent()!.change());
            await waitForHomeGovernance(() => expect(rows[0]!.enabled).toBe(false));
            expect(rows[0]!.triggers.map(value => value.enabled)).toEqual([true, true]);
            await waitForHomeGovernance(() => expect(page.getCurrent()).toMatchObject({ off: true, pending: false }));
            await act(async () => page.getCurrent()!.change());
            await waitForHomeGovernance(() => expect(rows[0]!.enabled).toBe(true));
        });

        it.each(['card', 'sentence'] as const)('says so beside its triggers in the editor and goes on from there (%s)', async presentation => {
            await serveSavedWorkflow(false);
            const { useWorkflowTriggerSets } = await import('./useWorkflowTriggerSets');
            function Editor() {
                const read = useWorkflowTriggerSets({ workflow: definitionId });
                return read.sets[0] ? <WorkflowTriggerSection testIDPrefix="workflow-editor" set={read.sets[0]} presentation={presentation}
                    draft={{ adds: [], updates: {}, removes: [] }} onChangeDraft={() => {}} status="ready" onRetry={read.retry}
                    whereTarget={project} whereSummary={null} inputs={[]} /> : null;
            }
            const screen = await renderAccountScreen(<Editor />);
            await waitForHomeGovernance(() => expect(screen.findByTestId('workflow-editor-triggers-off-turn-on')).not.toBeNull());
            expect(screen.getTextContent()).toContain(t('workflows.destination.off'));
            await screen.pressByTestIdAsync('workflow-editor-triggers-off-turn-on');
            await waitForHomeGovernance(() => expect(rows[0]!.enabled).toBe(true));
            expect(rows[0]!.triggers.map(value => value.enabled)).toEqual([true, true]);
            await waitForHomeGovernance(() => expect(screen.findByTestId('workflow-editor-triggers-off')).toBeNull());
            await screen.unmount();
        });
    });

    it.each(['ordinary', 'shared', 'personal', 'other'] as const)('saves a %s scheduled Action through the Account trigger owner without starting an Agent', async visibility => {
        Object.assign(viewport, { width: 390, height: 844 });
        onTestFinished(() => { Object.assign(viewport, { width: 1440, height: 900 }); });
        const serviceJob = visibility !== 'other';
        const { SegmentedChoiceItem } = await import('@/components/ui/lists/SegmentedChoiceItem');
        const approval = (editor: Awaited<ReturnType<typeof renderAccountScreen>>) => editor
            .findAllByType(SegmentedChoiceItem).find(field => field.props.testIDPrefix === 'scheduled-action-approval')?.props.value;
        const { installSessionActionRpcBoundary } = await import('@/dev/testkit/harness/sessionActionRpcBoundary');
        const { buildDeferredDaemonProjectionSections, DaemonContributionRegistryProjectionDescribeResponseSchema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
        const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
        const projection = buildDeferredDaemonProjectionSections(DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
            protocolVersion: 1, projectionDigest: 'a'.repeat(64), projection: { v: 2, generation: 1,
                installedPackagesById: {}, actionsById: {}, agentsById: {}, familiesById: {} },
        }));
        // Discovery crosses the daemon wire; native Action input hints stay real.
        installSessionActionRpcBoundary(request => {
            if (!request.method.endsWith(`:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`)) {
                throw new Error(`Unexpected scheduled-command fixture RPC: ${request.method}`);
            }
            const read = (request.params as Readonly<{ sectionRead?: { digest: string; offset: number; includeDigests?: readonly string[] } }>).sectionRead;
            return read ? projection.read(read.digest, read.offset, read.includeDigests) : projection.manifest;
        });
        home.answer(serverId, '/v1/auth/ping', { body: { ok: true } });
        home.answer(serverId, 'POST /v3/automations/query', { select: input => ({
            body: input !== null && typeof input === 'object' && 'details' in input && input.details === true
                ? selectWorkflowAutomationDetailsFixture(rows, input) : selectWorkflowAutomationListFixture(rows, input),
        }) });
        const { buildTriggerTarget } = await import('./sessionTriggerForm');
        const target = buildTriggerTarget(serviceJob ? { kind: 'doAction', actionId: 'machines.services.exec', input: {
            serverId, machineId: project.machineId,
            target: { kind: 'current', serviceId: 'app/web', expectedGeneration: 'release-a' },
            mode: 'exec', argv: ['task', 'daily'],
        } } : { kind: 'doAction', actionId: 'machines.reboot', input: {
            serverId, machineId: project.machineId, expectedInstallationId: 'installation-a',
        } }, 'account');
        if (!target) throw new Error('Expected command target');
        const environment = { serverId: `srv_${'e'.repeat(32)}`, projectSourceId: 'source', environmentId: 'production' };
        const scheduleEnvironment = visibility === 'shared' ? environment : visibility === 'personal' ? null : undefined;
        const screen = await renderAccountScreen(<NewAccountTriggerPopover anchorRef={React.createRef()}
            initialProject={project} initialActionTargets={[target]} scheduleEnvironment={scheduleEnvironment} askByDefault={serviceJob}
            onRequestClose={() => undefined} />);
        const { ActionInputFields } = await import('@/components/sessions/actions/ActionInputFields');
        await waitForHomeGovernance(() => expect(screen.findAllByType(ActionInputFields)).toHaveLength(1));
        expect(screen.findByType(ActionInputFields).props.input).toMatchObject({
            machineId: project.machineId, ...(serviceJob ? { mode: 'exec', argv: ['task', 'daily'] } : { expectedInstallationId: 'installation-a' }),
        });
        expect(screen.getTextContent().includes(t('workflows.triggers.editor.privateEnvironmentSchedule'))).toBe(visibility === 'personal');
        expect(approval(screen)).toBe(serviceJob ? 'ask' : 'automatic');
        expect(rows).toHaveLength(0);
        await screen.pressByTestIdAsync('workflows-column-new-trigger-popover-submit');
        await waitForHomeGovernance(() => expect(rows, screen.getTextContent()).toHaveLength(1));
        const recipe = rows[0]!.executionRecipe;
        if (!recipe || !('workflow' in recipe) || recipe.workflow.t !== 'plain') throw new Error('Expected plain Workflow');
        expect(recipe.deploymentEnvironment).toEqual(visibility === 'shared' ? environment : undefined);
        expect(rows[0]!.triggers).toMatchObject([{ kind: 'schedule' }]);
        const stored = AutomationStoredWorkflowDefinitionV2Schema.parse(recipe.workflow.v);
        expect(stored.executionTarget).toEqual({ kind: 'detached_run' });
        expect(stored.inlineDefinition?.blocks).toEqual(target.kind === 'inline' ? target.definition.blocks : []);
        const saved = rows[0]!;
        const triggerId = saved.triggers[0]!.id;
        expect(stored.actionAsks).toEqual(serviceJob ? [triggerId] : undefined);
        expect(stored.actionApprovals).toBeUndefined();
        expect(home.requests.some(request => request.path.includes('/sessions') && request.method === 'POST')).toBe(false);
        await screen.unmount();
        resetTriggerSets();
        const reopened = await renderAccountScreen(<AccountTriggersSection />);
        const row = `workflows-column:trigger:${saved.id}`;
        const submit = 'workflows-column-trigger-popover-submit';
        await waitForHomeGovernance(() => expect(reopened.findByTestId(row)).not.toBeNull());
        await reopened.pressByTestIdAsync(row);
        await waitForHomeGovernance(() => expect(approval(reopened)).toBe(serviceJob ? 'ask' : 'automatic'));
        if (visibility === 'other') {
            const initialWriteCount = writes().length;
            await reopened.pressByTestIdAsync('scheduled-action-approval:ask');
            await reopened.pressByTestIdAsync(submit);
            await waitForHomeGovernance(() => expect(writes()).toHaveLength(initialWriteCount + 1));
            expect(writtenContext(writes()[initialWriteCount]!).actionAsks).toEqual([triggerId]);
            await waitForHomeGovernance(() => expect(storage.getState().workflowTriggerSetsById[saved.id]?.revision).toBe(saved.templateVersion + 1));
            await reopened.pressByTestIdAsync(row);
            expect(approval(reopened)).toBe('ask');
        }
        if (visibility === 'ordinary') {
            await reopened.pressByTestIdAsync('scheduled-action-approval:automatic');
            await reopened.pressByTestIdAsync(submit);
            await waitForHomeGovernance(() => expect(storage.getState().workflowTriggerSetsById[saved.id]?.revision).toBe(saved.templateVersion + 1));
            const approved = writtenContext(writes()[0]!).actionApprovals;
            expect(approved).toMatchObject([{ triggerId, operation: { steps: [{
                actionId: 'machines.services.exec', input: {
                    serverId, machineId: project.machineId, mode: 'exec', argv: ['task', 'daily'],
                    target: { kind: 'current', serviceId: 'app/web', expectedGeneration: 'release-a' },
                },
            }] } }]);
            await reopened.pressByTestIdAsync(row);
            expect(approval(reopened)).toBe('automatic');
            const time = (value: string) => reopened.findByProps({ accessibilityLabel: 'workflows.triggers.popover.at', value });
            await act(async () => time('09:00').props.onChangeText('10:30'));
            await act(async () => time('10:30').props.onBlur());
            await reopened.pressByTestIdAsync(submit);
            await waitForHomeGovernance(() => expect(storage.getState().workflowTriggerSetsById[saved.id]?.revision).toBe(saved.templateVersion + 2));
            expect(writes()[1]?.triggers).toMatchObject([{ trigger: { schedule: { scheduleExpr: expect.stringMatching(/^30 10 /) } } }]);
            const current = rows[0]?.executionRecipe;
            if (current?.v !== 2 || current.workflow.t !== 'plain') throw new Error('Expected a canonical plain recipe');
            expect(AutomationStoredWorkflowDefinitionV2Schema.parse(current.workflow.v).actionApprovals).toEqual(approved);
            await reopened.pressByTestIdAsync(row);
            expect(approval(reopened)).toBe('automatic');
            await act(async () => reopened.findByType(ActionInputFields).props.onPatch({ argv: ['task', 'weekly'] }));
            expect(approval(reopened)).toBe('ask');
            await reopened.pressByTestIdAsync(submit);
            await waitForHomeGovernance(() => expect(storage.getState().workflowTriggerSetsById[saved.id]?.revision).toBe(saved.templateVersion + 3));
            expect(writtenContext(writes()[2]!)).toMatchObject({
                actionAsks: [triggerId],
                inlineDefinition: { blocks: [{ input: { argv: { kind: 'literal', value: ['task', 'weekly'] } } }] },
            });
            expect(writtenContext(writes()[2]!).actionApprovals).toBeUndefined();
            await reopened.pressByTestIdAsync(row);
            expect(approval(reopened)).toBe('ask');
            await reopened.pressByTestIdAsync('scheduled-action-approval:automatic');
            await reopened.pressByTestIdAsync(submit);
            await waitForHomeGovernance(() => expect(writes()).toHaveLength(4));
            expect(writtenContext(writes()[3]!)).toMatchObject({ actionApprovals: [{ triggerId, operation: {
                steps: [{ actionId: 'machines.services.exec', input: { argv: ['task', 'weekly'] } }],
            } }] });
        }
        await reopened.unmount();
    });

    it('keeps the readable triggers and names a stored Automation it cannot read', async () => {
        serve(fixture());
        // HTTP boundary: the Home serves one stored row whose Session lifecycle filter names an undeclared field.
        const unreadable = { ...rows[0]!, id: 'unreadable-automation', triggers: [{
            id: '44444444-4444-4444-8444-444444444444', revision: 1, enabled: true, createdAt: 1, updatedAt: 1,
            kind: 'sessionLifecycle', events: ['parentTurnCompleted'], policy: { kind: 'everyMatch' },
            remainingOccurrences: null, status: { state: 'waiting', runId: null }, triggerDefinitionEnvelope: null,
            filter: { v: 1, all: [{ op: 'eq', field: '/notAField', value: true }] },
        }] };
        home.answer(serverId, 'POST /v3/automations/query', { select: input => ({ body: input && typeof input === 'object'
            && 'details' in input && input.details === true
            ? { automations: [unreadable, rows[0]], nextCursor: null } : { automations: [], nextCursor: null } }) });

        const { triggerDefinitionEnvelope: _envelope, ...unreadableTrigger } = unreadable.triggers[0]!;
        const summary = listRows().automations[0]!;
        home.answer(serverId, 'GET /v3/automations', {
            body: { automations: [{ ...summary, id: unreadable.id, triggers: [unreadableTrigger] }, summary], nextCursor: null },
        });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const serverUrl = getActiveServerSnapshot().serverUrl;
        const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl);
        if (!credentials) throw new Error('Account credential fixture required');
        sourceIntakeConnection = await restoreServerAccountForTest({ serverUrl, accountId: 'account-a', credentials, request: home.request });
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        const { sync } = await import('@/sync/sync');
        await act(async () => sync.refreshAutomations());

        await waitForHomeGovernance(() => expect(screen.findByTestId('account-triggers-unreadable:unreadable-automation')).not.toBeNull());
        expect(screen.findByTestId('workflows-column:trigger:digest')).not.toBeNull();
        expect(screen.findByTestId('account-triggers-read')).toBeNull();
    });

    it('demands workflow options only while the trigger picker is open', async () => {
        serve(fixture());
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column:trigger:digest')).not.toBeNull());
        const workflowReads = () => home.requests.filter(request => request.method === 'GET'
            && request.path.startsWith('/v1/artifacts?') && request.path.includes('workflow-definition'));
        expect(workflowReads()).toHaveLength(0);
        await screen.pressByTestIdAsync('workflows-column:trigger:digest');
        await waitForHomeGovernance(() => expect(workflowReads().length).toBeGreaterThan(0));
        expect(screen.findAllByType(TriggerPopover)).toHaveLength(1);
    });
    it.each(['managedRunLifecycle', 'pluginEvent'] as const)('keeps %s sentence intake bound to its source Home after focus changes', async kind => {
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { prepareWorkflowSentenceEditorEntry } = await import('../authoring/workflowSentenceAuthoring');
        const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
        const { buildManagedCreationScopeTriggerTarget } = await import('@/sync/domains/machines/managedCreationScopeTrigger');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected source Account lifetime');
        const source = { kind: 'workflow_run', runId: 'addressed-task-run' } as const;
        const target = buildManagedCreationScopeTriggerTarget({
            homeId: 'source-home', managedId: 'source-managed', effect: 'stop', supportedIntents: ['stop'],
        });
        const step = target.kind === 'inline' ? target.definition.blocks[0] : null;
        if (step?.kind !== 'action') throw new Error('Expected the managed Action leaf');
        const eventSeed = { eventRef: { pluginId: 'acme.events', localId: 'completed' }, setupInput: {} };
        const entry = prepareWorkflowSentenceEditorEntry(kind === 'managedRunLifecycle'
            ? { name: 'Task', step, project, executionTarget: 'detached_run',
                trigger: { kind: 'runLifecycle', source, condition: 'terminal', enabled: true } }
            : { name: 'Event', eventSeed }, lifetime);
        if (!entry) throw new Error('Expected the source sentence entry');
        const otherServerId = await home.addHome({ name: 'Focused Home', serverUrl: `https://focused-trigger-${crypto.randomUUID()}.test`, accountId: 'account-b' });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
        const focusedScope = { serverId: otherServerId, accountId: 'account-b' };
        storage.setState({ profileScope: focusedScope, settingsScope: focusedScope });
        expect(entry.params.serverId).toBe(lifetime.scope.serverId);
        expect(readWorkflowDefinitionDraftSeed(entry.params.definitionDraftSeedId, focusedScope)).toBeNull();
        const seed = readWorkflowDefinitionDraftSeed(entry.params.definitionDraftSeedId, lifetime.scope);
        expect(seed).toMatchObject(kind === 'managedRunLifecycle'
            ? { initialView: 'sentence', definition: { blocks: [step] }, project, executionTarget: 'detached_run',
                trigger: { kind: 'runLifecycle', source, condition: 'terminal', enabled: true } }
            : { initialView: 'sentence', eventSeed });
        expect(rows).toHaveLength(0);
    });
    it.each([
        { from: 'stop', to: 'delete', supportedIntents: ['stop', 'delete'], expectedIntent: 'delete' },
        { from: 'delete', to: 'stop', supportedIntents: ['suspend', 'resume', 'delete'], expectedIntent: 'suspend' },
        { from: 'delete', to: 'delete', supportedIntents: ['delete'], expectedIntent: 'delete' },
    ] as const)('edits a saved task target from $from to $to ($supportedIntents) while preserving its exact Run', async ({ from, to, supportedIntents, expectedIntent }) => {
        const { ManagedMachineV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
        const { buildManagedCreationScopeTriggerTarget } = await import('@/sync/domains/machines/managedCreationScopeTrigger');
        const { readManagedMachineTriggerAction } = await import('@happier-dev/protocol/actions/executor/workflowTriggerActions');
        const { createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { setServerProfileIdentityForUrl, resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const { installSessionActionRpcBoundary } = await import('@/dev/testkit/harness/sessionActionRpcBoundary');
        const { buildDeferredDaemonProjectionSections, DaemonContributionRegistryProjectionDescribeResponseSchema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
        const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
        const projection = buildDeferredDaemonProjectionSections(DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
            protocolVersion: 1, projectionDigest: 'a'.repeat(64), projection: { v: 2, generation: 1,
                installedPackagesById: {}, actionsById: {}, agentsById: {}, familiesById: {} },
        }));
        // Only the daemon wire is substituted; native Action discovery and its input hints stay real.
        installSessionActionRpcBoundary(request => {
            if (!request.method.endsWith(`:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`)) {
                throw new Error(`Unexpected managed-target fixture RPC: ${request.method}`);
            }
            const read = (request.params as Readonly<{ sectionRead?: { digest: string; offset: number; includeDigests?: readonly string[] } }>).sectionRead;
            return read ? projection.read(read.digest, read.offset, read.includeDigests) : projection.manifest;
        });
        home.answer(serverId, '/v1/auth/ping', { body: { ok: true } });
        const homeId = 'srv_managed_keep';
        expect(await setServerProfileIdentityForUrl(getActiveServerSnapshot().serverUrl, homeId))
            .toMatchObject({ serverIdentityId: homeId });
        serverId = resolveServerProfileScopeIdForIdentifier(serverId) ?? serverId;
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
        storage.setState({ profileScope: { serverId, accountId: 'account-a' }, settingsScope: { serverId, accountId: 'account-a' } });
        const source = { kind: 'workflow_run', runId: 'task-birth-run' } as const;
        const afterMs = 180_000;
        const target = buildManagedCreationScopeTriggerTarget({ homeId, managedId: 'managed-exact', effect: from, supportedIntents, afterMs });
        const provider = from === 'delete' && to === 'stop' ? { pluginId: 'happier.machine.e2b', localId: 'e2b' }
            : { pluginId: 'acme.compute', localId: 'guest' };
        const launch = { provider, schemaVersion: 1, name: 'Task guest', choices: {} };
        const machine = ManagedMachineV1Schema.parse({ id: 'managed-exact', homeId, custodianAccountId: 'account-a',
            launch,
            controller: { machineId: project.machineId, installationId: 'controller-installation' }, enrolledMachineId: 'task-guest',
            allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
            resource: { contributionRef: provider, schemaVersion: 1, value: {} },
            reviewedFacts: { launch, optionStatus: 'current', billing: { location: 'cloud', stoppedBilling: 'not-billed' },
                prerequisites: [], retentionCapabilities: { supportedIntents }, retention: { kind: 'until-delete' },
                wakeOnAcceptedMessage: false },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
        home.answer(serverId, 'POST /v1/machines/managed/actions/get', { body: machine });
        home.answer(serverId, 'POST /v3/automations/runs/workflow-storage', { body: { run: createWorkflowRunSummaryFixture({
            id: source.runId, ownerAccountId: 'account-a', machineId: project.machineId,
        }) } });
        serve(WorkflowTriggerSetV1Schema.parse({ ...fixture(), target, context: { workspace: { directory: project.directory }, executionTarget: { kind: 'detached_run' } }, triggers: [{ id: 'task-terminal',
            revision: 1, createdAt: 1, updatedAt: 1, enabled: true, kind: 'runLifecycle', source, condition: 'terminal',
            triggerDefinitionEnvelope: null, remainingOccurrences: 1, status: { state: 'waiting', runId: null } }] }));
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column:trigger:digest')).not.toBeNull());
        await screen.pressByTestIdAsync('workflows-column:trigger:digest');
        const editor = screen.findByType(TriggerPopover);
        expect(editor.props.initial.when).toEqual({ kind: 'runLifecycle', source, condition: 'terminal' });
        expect(rows).toHaveLength(1);
        const actionMenu = () => screen.findAllByType(DropdownMenu)
            .find(menu => menu.props.testID === 'workflows-column-trigger-popover-action');
        const actionId = to === 'stop' ? 'machines.managed.power.set' : 'machines.managed.delete';
        await waitForHomeGovernance(() => expect(actionMenu()?.props.items).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: actionId }),
        ])));
        if (from === to) {
            expect(actionMenu()!.props.items).not.toEqual(expect.arrayContaining([
                expect.objectContaining({ id: 'machines.managed.power.set' }),
            ]));
            return;
        }
        await act(async () => actionMenu()!.props.onSelect(actionId));
        const { ActionInputFields } = await import('@/components/sessions/actions/ActionInputFields');
        const fields = screen.findByType(ActionInputFields);
        expect(fields.props.input).toMatchObject({ homeId, managedId: 'managed-exact',
            intent: expectedIntent, when: 'after-idle', afterMs, ...(to === 'delete' ? { reviewedDependencies: true } : {}) });
        if (to === 'stop') {
            expect(fields.props.fields).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'intent', disabled: true })]));
        }
        expect(rows).toHaveLength(1);
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-submit');
        await waitForHomeGovernance(() => expect(mutations, screen.getTextContent()).toHaveLength(1));
        const saved = rows[0]!;
        expect(saved.triggers).toMatchObject([{ kind: 'runLifecycle', source, condition: 'terminal' }]);
        const recipe = saved.executionRecipe;
        const context = recipe && 'workflow' in recipe ? recipe.workflow : null;
        if (context?.t !== 'plain') throw new Error('Expected the authored plain managed target');
        const workflow = AutomationStoredWorkflowDefinitionV2Schema.parse(context.v);
        if (!workflow.inlineDefinition) throw new Error('Expected the authored inline managed target');
        expect(workflow.executionTarget).toEqual({ kind: 'detached_run' });
        expect(readManagedMachineTriggerAction({ kind: 'inline', definition: workflow.inlineDefinition })).toMatchObject({
            actionId, input: { homeId: machine.homeId, managedId: machine.id, intent: expectedIntent, afterMs },
        });
        await screen.unmount();
        routeState.params = { trigger: saved.id };
        const reopened = await renderAccountScreen(<LinkedAccountTriggers />);
        await waitForHomeGovernance(() => expect(reopened.findAllByType(TriggerPopover)).toHaveLength(1));
        expect(reopened.findByType(TriggerPopover).props.initial.when).toEqual({ kind: 'runLifecycle', source, condition: 'terminal' });
        await reopened.pressByTestIdAsync('workflows-column-trigger-popover-delete');
        await waitForHomeGovernance(() => expect(rows[0]?.triggers).toEqual([]));
        // The HTTP fixture changes before the Action's receipt reaches the store.
        // Wait for the authored trigger deletion to reach the materialized store.
        await waitForHomeGovernance(() => {
            const retained = storage.getState().workflowTriggerSetsById[saved.id];
            expect(retained).toBeDefined();
            expect(retained?.triggers).toEqual([]);
        });
    });
    it.each(['observation', 'execution', 'workflow'] as const)('keeps Activity open after webhook enrollment is refused for %s and retries the saved trigger', async (kind) => {
        const { AutomationTriggerDefinitionInputSchema } = await import('@happier-dev/protocol/automations/automationTriggerDefinition');
        const { AutomationRunPluginEventTriggerEvidenceV1Schema } = await import('@happier-dev/protocol/automations/automationRunExecutionRecipeV1');
        const { TriggerFromActivityEvent } = await import('./TriggerFromActivityEvent');
        const { PluginEventAutomationEditor } = await import('@/components/automations/editor/PluginEventAutomationEditor');
        const source = AutomationTriggerDefinitionInputSchema.parse({ kind: 'pluginEvent', enabled: true,
            eventRef: { pluginId: 'acme.monitor', localId: 'issue-transition' }, sourceInstanceId: 'project:42',
            sourceContractVersion: 1, sourceConfig: { project: '42' }, displayLabel: 'Production issues',
            filter: null, maximumObservationAgeMs: null, observationTransport: {
                kind: 'checkpointedPull', watcherMaterializationRef: {
                    machineId: 'observer-machine', pluginId: 'acme.monitor', materializationId: 'monitor-1',
                },
            } });
        if (source.kind !== 'pluginEvent' || !('sourceInstanceId' in source)) throw new Error('Expected configured source');
        const evidence = AutomationRunPluginEventTriggerEvidenceV1Schema.parse({ v: 1, kind: 'pluginEvent', eventRef: source.eventRef,
            sourceSelectorId: '11111111-1111-4111-8111-111111111111', occurrenceId: 'issue-1', occurredAt: 100,
            sourceInstanceId: source.sourceInstanceId, sourceContractVersion: 1, observationReceivedAt: 100,
            payload: {}, filter: { version: null, result: 'matched' } });
        const firstWorkflow = '00000000-0000-4000-8000-000000000164';
        const secondWorkflow = '00000000-0000-4000-8000-000000000165';
        if (kind === 'workflow') {
            const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
            for (const [definitionId, title] of [[firstWorkflow, 'First workflow'], [secondWorkflow, 'Second workflow']] as const) {
                await createWorkflowDefinition({ definitionId, definition: { version: 1, inputs: [], defaults: {},
                    blocks: [{ id: 'read', name: 'Read own Machines', kind: 'action', actionId: 'machines.list', input: {} }] },
                    metadata: { title } });
            }
        }
        const screen = await renderAccountScreen(<TriggerFromActivityEvent evidence={evidence} />);
        const submit = 'activity-event-trigger-submit';
        const failure = 'activity-event-trigger-failure';
        await screen.pressByTestIdAsync('automation-run-event-create-trigger');
        await screen.pressByTestIdAsync('activity-event-trigger-configure-event');
        await act(async () => screen.findByType(PluginEventAutomationEditor).props.onComplete(source,
            kind === 'observation' ? { observationOnly: { kind: 'observationOnly' } } : undefined));
        if (kind !== 'observation') {
            const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
            const { FieldValueItem } = await import('@/components/ui/forms/FieldValueItem');
            await act(async () => screen.findByType(TriggerRunsOnRow).props.onChange(project));
            const menu = screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'activity-event-trigger-then');
            if (kind === 'workflow') {
                await act(async () => menu!.props.onSelect('runWorkflow'));
                const picker = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'activity-event-trigger-workflow');
                await waitForHomeGovernance(() => expect(picker()?.props.items.map((item: { id: string }) => item.id))
                    .toEqual(expect.arrayContaining([firstWorkflow, secondWorkflow])));
                await act(async () => picker()!.props.onSelect(firstWorkflow));
                await waitForHomeGovernance(() => expect(screen.findByTestId(submit)?.props.disabled).toBe(false));
            } else {
                await act(async () => menu!.props.onSelect('notifyMe'));
                const message = screen.findAllByType(FieldValueItem).find(node => node.props.testID === 'activity-event-trigger-message');
                await act(async () => message!.props.onCommit('Review the issue'));
            }
        }

        refuseNextWebhookEnrollment = true;
        expect(screen.findByTestId(submit)?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync(submit);
        await waitForHomeGovernance(() => {
            expect(rows, screen.getTextContent()).toHaveLength(1);
            expect(screen.findByTestId(failure) !== null || screen.findByTestId(submit) === null).toBe(true);
        });
        expect(screen.findByTestId(failure)).not.toBeNull();
        expect(screen.getTextContent()).toContain('workflows.problem.mcpWebhookSignInRequired');
        const saved = rows[0]!;
        const triggerId = saved.triggers[0]!.id;
        expect(saved.triggers[0]?.enabled).toBe(true);
        expect(saved.observationOnly?.kind).toBe(kind === 'observation' ? 'observationOnly' : undefined);
        expect(Boolean(saved.executionRecipe)).toBe(kind !== 'observation');
        if (kind === 'workflow') {
            const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
            expect(saved.workflowDefinitionId).toBe(firstWorkflow);
            expect(screen.findAllByType(DropdownMenu).filter(node => node.props.testID === 'activity-event-trigger-workflow'
                || node.props.testID === 'activity-event-trigger-then')).toHaveLength(0);
            expect(screen.getTextContent()).toContain('First workflow');
        }

        await screen.pressByTestIdAsync(submit);
        await waitForHomeGovernance(() => expect(screen.findByTestId(submit)).toBeNull());
        expect(rows.map(row => row.id)).toEqual([saved.id]);
        expect(rows[0]?.triggers.map(trigger => trigger.id)).toEqual([triggerId]);
        expect(rows[0]?.workflowDefinitionId).toBe(saved.workflowDefinitionId);
        expect(writes()).toHaveLength(1);
        expect(writes()[0]?.triggers[0]).toMatchObject({ kind: 'existing', triggerId });
    });

    it.each(['account', 'activity'] as const)('stores and reopens Inbox-only source enrollment from %s without a Project or executable target', async (entry) => {
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = await TokenStorage.getCredentialsForServerUrl(getActiveServerSnapshot().serverUrl);
        if (!credentials) throw new Error('Account credential fixture required');
        sourceIntakeConnection = await restoreServerAccountForTest({ serverUrl: getActiveServerSnapshot().serverUrl,
            accountId: 'account-a', credentials, request: home.request });
        const { AutomationTriggerDefinitionInputSchema } = await import('@happier-dev/protocol/automations/automationTriggerDefinition');
        const { AutomationRunPluginEventTriggerEvidenceV1Schema } = await import('@happier-dev/protocol/automations/automationRunExecutionRecipeV1');
        const { TriggerFromActivityEvent } = await import('./TriggerFromActivityEvent');
        const { PluginEventAutomationEditor } = await import('@/components/automations/editor/PluginEventAutomationEditor');
        const sourceConfig = { project: '42', checks: [{ id: 'retained-check' }] };
        const source = AutomationTriggerDefinitionInputSchema.parse({ kind: 'pluginEvent', enabled: true,
            eventRef: { pluginId: 'acme.monitor', localId: 'issue-transition' }, sourceInstanceId: 'project:42',
            sourceContractVersion: 1, sourceConfig, displayLabel: 'Production issues', filter: null,
            maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                machineId: 'observer-machine', pluginId: 'acme.monitor', materializationId: 'monitor-1',
            } } });
        if (source.kind !== 'pluginEvent' || !('sourceInstanceId' in source)) throw new Error('Expected configured source');
        const evidence = AutomationRunPluginEventTriggerEvidenceV1Schema.parse({ v: 1, kind: 'pluginEvent', eventRef: source.eventRef,
            sourceSelectorId: '11111111-1111-4111-8111-111111111111', occurrenceId: 'issue-1', occurredAt: 100,
            sourceInstanceId: source.sourceInstanceId, sourceContractVersion: 1, observationReceivedAt: 100,
            payload: {}, filter: { version: null, result: 'matched' } });
        const screen = await renderAccountScreen(entry === 'account'
            ? <NewAccountTriggerPopover anchorRef={React.createRef()} onRequestClose={() => undefined}
                eventSeed={{ eventRef: source.eventRef, setupInput: { project: '42' } }} />
            : <TriggerFromActivityEvent evidence={evidence} />);
        if (entry === 'activity') await screen.pressByTestIdAsync('automation-run-event-create-trigger');
        if (entry === 'account') {
            // Configure's validated output enters its real completion callback;
            // Save admission, Action dispatch and the HTTP persistence boundary stay real.
            await act(async () => {
                screen.findByType(PluginEventAutomationEditor).props.onComplete(source,
                    { observationOnly: { kind: 'observationOnly' } });
            });
            expect(screen.findByTestId('workflows-column-new-trigger-popover-then')).toBeNull();
            await screen.pressByTestIdAsync('workflows-column-new-trigger-popover-submit');
            await waitForHomeGovernance(() => expect(rows).toHaveLength(1));
        } else {
            let operation!: Promise<void>;
            await act(async () => {
                operation = screen.findByType(TriggerPopover).props.onSubmit({ enabled: true,
                    when: { kind: 'pluginEvent', value: source, observationOnly: { kind: 'observationOnly' } },
                    then: { kind: 'sendPrompt', prompt: '' } }, {
                    target: null, trigger: source, inputs: {}, observationOnly: { kind: 'observationOnly' },
                });
            });
            await act(async () => { await operation; });
        }
        expect(rows).toHaveLength(1);
        expect(rows[0]?.observationOnly).toEqual({ kind: 'observationOnly', templateVersion: 1 });
        expect(rows[0]?.executionRecipe).toBeUndefined();
        expect(rows[0]?.assignments).toEqual([]);
        const { createAutomationDefinitionFromDetail } = await import('@/sync/domains/automations/automationDefinitionProjection');
        const { readPluginEventAutomationEditSeed } = await import('@/sync/domains/automations/pluginEventAutomationEditSeed');
        const saved = rows[0]!;
        expect(readPluginEventAutomationEditSeed(createAutomationDefinitionFromDetail(saved), saved.triggers[0]!.id,
            { mode: 'plain' })).toMatchObject({ source: { observationOnly: { kind: 'observationOnly' },
                sourceConfig: source.sourceConfig }, observation: { kind: 'checkpointedPull',
                watcherMaterializationRef: source.observationTransport.kind === 'checkpointedPull' ? source.observationTransport.watcherMaterializationRef : null } });
        const id = rows[0]!.id;
        await screen.unmount();

        if (entry === 'account') {
            const requestsBeforeIntake = home.requests.length;
            const intake = await renderAccountScreen(<NewAccountTriggerPopover anchorRef={React.createRef()}
                onRequestClose={() => undefined} eventSeed={{ eventRef: source.eventRef,
                    sourceInstanceId: source.sourceInstanceId, setupInput: { subject: 'prebound-subject' } }} />);
            await waitForHomeGovernance(() => expect(intake.findByType(TriggerPopover).props.eventEdit)
                .toEqual({ automationId: id, triggerId: saved.triggers[0]!.id }));
            expect(intake.findByType(TriggerPopover).props.initialEventSeed).toMatchObject({
                monitoringMachineId: 'observer-machine',
                setupInput: { ...sourceConfig, subject: 'prebound-subject' },
            });
            expect(rows).toHaveLength(1);
            expect(home.requests.slice(requestsBeforeIntake).filter(request => request.method === 'GET'
                && automationPath(request) === `/v3/automations/${id}`)).toHaveLength(1);
            await intake.unmount();
        }

        const reopened = await renderAccountScreen(<AccountTriggersSection />);
        await waitForHomeGovernance(() => expect(reopened.findByTestId(`workflows-column:trigger:${id}`)).not.toBeNull());
        await reopened.pressByTestIdAsync(`workflows-column:trigger:${id}`);
        const editor = reopened.findByType(TriggerPopover);
        expect(editor.props.initial).toMatchObject({ kind: 'observationOnly', when: {
            kind: 'pluginEvent', observationOnly: { kind: 'observationOnly' }, eventRef: source.eventRef,
        } });
        // An observation has a monitoring origin, but no execution placement.
        // Reopening must allow Done without inventing an executable Runs on target.
        expect(reopened.findAllByType(TriggerRunsOnRow)).toHaveLength(0);
        expect(reopened.findByTestId('workflows-column-trigger-popover-submit')?.props.disabled).toBe(false);
        const writesBeforeDone = writes().length;
        await reopened.pressByTestIdAsync('workflows-column-trigger-popover-submit');
        expect(reopened.findByTestId('workflows-column-trigger-popover-submit')).toBeNull();
        expect(writes()).toHaveLength(writesBeforeDone);
        await reopened.pressByTestIdAsync(`workflows-column:trigger:${id}`);
        let update!: Promise<void>;
        await act(async () => {
            update = reopened.findByType(TriggerPopover).props.onSubmit({ enabled: true, when: { kind: 'pluginEvent', value: source,
                observationOnly: { kind: 'observationOnly' } }, then: { kind: 'sendPrompt', prompt: '' } }, {
                trigger: { ...source, displayLabel: 'Edited issues' }, target: null, inputs: {}, observationOnly: { kind: 'observationOnly' },
            });
        });
        await act(async () => { await update; });
        expect(rows[0]?.observationOnly).toEqual({ kind: 'observationOnly', templateVersion: 2 });
        expect(rows[0]?.executionRecipe).toBeUndefined();
        expect(rows[0]?.assignments).toEqual([]);
        expect(writes().at(-1)?.triggers[0]).toMatchObject({ kind: 'existing', triggerId: rows[0]?.triggers[0]?.id });
    });

    it('keeps notification options when editing only the schedule in the Account trigger editor', async () => {
        const { addWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
        const { buildTriggerTarget } = await import('./sessionTriggerForm');
        const compact = buildTriggerTarget({ kind: 'notifyMe', message: 'A report is ready', title: '', channels: [] }, 'account');
        if (compact?.kind !== 'inline') throw new Error('Expected an inline notification');
        const [step] = compact.definition.blocks;
        if (step?.kind !== 'action') throw new Error('Expected a notification Action');
        const target = { ...compact, definition: { ...compact.definition, blocks: [{ ...step, input: { ...step.input,
            open: { kind: 'literal' as const, value: { kind: 'session', sessionId: 'report-session' } },
            html: { kind: 'literal' as const, value: '<p>A report is ready</p>' },
            attachments: { kind: 'literal' as const, value: [{ filename: 'report.txt', mime: 'text/plain', bytesBase64: 'T0s=' }] },
        } }] } };
        await addWorkflowTrigger({ trigger: { kind: 'schedule', enabled: true,
            schedule: { kind: 'cron', scheduleExpr: '0 9 * * 1', everyMs: null, timezone: 'UTC' } }, target, project });
        const saved = rows[0]!;
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`workflows-column:trigger:${saved.id}`)).not.toBeNull());
        await screen.pressByTestIdAsync(`workflows-column:trigger:${saved.id}`);
        const time = (value: string) => screen.findByProps({ accessibilityLabel: 'workflows.triggers.popover.at', value });
        await act(async () => time('09:00').props.onChangeText('10:30'));
        await act(async () => time('10:30').props.onBlur());
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-submit');
        await waitForHomeGovernance(() => expect(writes()).toHaveLength(1));
        expect(writes()[0]?.triggers).toMatchObject([{ trigger: { schedule: { scheduleExpr: '30 10 * * 1' } } }]);
        const recipe = saved.executionRecipe;
        if (recipe?.v !== 2 || recipe.workflow.t !== 'plain') throw new Error('Expected a canonical plain recipe');
        expect(AutomationStoredWorkflowDefinitionV2Schema.parse(recipe.workflow.v).inlineDefinition).toEqual(target.definition);
        expect(rows[0]?.executionRecipe).toEqual(recipe);
        await screen.unmount();
    });

    it('saves and reopens a monthly limit for a report in a Bot Session', async () => {
        const { FieldSelect } = await import('./TriggerPopover');
        const { addWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
        const { prepareMorningDigestScheduleV1 } = await import('@happier-dev/protocol/workflows');
        const sessionId = 'bot-limit-session';
        storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId, active: false, encryptionMode: 'plain',
            metadataLayoutVersion: 1, ownerMetadataView: { name: 'Report Bot', path: project.directory, host: 'test',
                homeDir: '/home/test', machineId: project.machineId, flavor: 'claude' } })]);
        const report = prepareMorningDigestScheduleV1({ project, leads: [{ serverId: 'srv_bot_limit_fixture', sessionId },
            { serverId: 'srv_bot_limit_fixture', sessionId: 'bot-limit-second-lead' }],
            trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'interval', everyMs: 3_600_000,
                scheduleExpr: null, timezone: null } } });
        const created = await addWorkflowTrigger({ ...report, lifetimeSession: { sessionId }, executionTarget: { kind: 'session' } });
        const id = created.set.automationId;
        const triggerId = created.set.triggers[0]!.id;
        expect(rows[0]).toMatchObject({ id, scopeSessionId: sessionId, triggers: [{ id: triggerId }] });

        const { SubjectTriggersSection } = await import('./SubjectTriggersSection');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const subject = { kind: 'session' as const, serverId, sessionId };
        home.answer(serverId, 'POST /v3/automations/query', { select: input => ({ body:
            input !== null && typeof input === 'object' && 'subject' in input
                ? AutomationDefinitionListResponseSchema.parse({ automations: [], nextCursor: null, skippedNotSharedCount: 0,
                    attached: rows.flatMap(row => row.triggers.flatMap(trigger => trigger.kind !== 'schedule' ? [] : [{
                        automationId: row.id, triggerId: trigger.id, workflowDefinitionId: row.workflowDefinitionId, relation: 'direct',
                        enabled: row.enabled && trigger.enabled, revision: trigger.revision,
                        summary: { kind: trigger.kind, schedule: trigger.schedule },
                        setUpBy: { accountId: 'account-a', displayName: 'Owner' },
                    }])) })
                : input !== null && typeof input === 'object' && 'details' in input && input.details === true
                    ? selectWorkflowAutomationDetailsFixture(rows, input) : selectWorkflowAutomationListFixture(rows, input),
        }) });
        const screen = await renderAccountScreen(<PluginSurfaceFocusEligibilityProvider active>
            <SubjectTriggersSection subject={subject} subjectName="Report Bot" />
        </PluginSurfaceFocusEligibilityProvider>);
        const row = `subject-triggers:${id}:${triggerId}`;
        home.answer(serverId, `GET /v3/automations/${id}/triggers/${triggerId}/spending-usage`, {
            body: { amount: { units: '7', scale: 0 }, bound: 'at_least' },
        });
        await waitForHomeGovernance(() => expect(screen.findByTestId(row)).not.toBeNull());
        const openLimit = async () => {
            await screen.pressByTestIdAsync(row);
            await waitForHomeGovernance(() => expect(screen.findByType(TriggerPopover).props.initial?.when.kind).toBe('schedule'));
            expect(screen.findByType(AccountTriggerEditorPopover).props.open.set).toMatchObject({
                automationId: id, scopeSessionId: sessionId, health: 'available', target: { kind: 'inline' },
            });
            expect(screen.findByTestId('workflows-column-trigger.options')).not.toBeNull();
            await screen.pressByTestIdAsync('workflows-column-trigger.options');
        };
        const field = () => screen.findAllByType(FieldSelect).find(node => node.props.testID === 'workflows-column-trigger-limit');
        const save = async () => {
            const count = writes().length;
            await screen.pressByTestIdAsync('workflows-column-trigger-popover-submit');
            await waitForHomeGovernance(() => expect(writes()).toHaveLength(count + 1));
            await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column-trigger-popover-submit')).toBeNull());
        };
        const savedDefinition = () => {
            const recipe = rows[0]?.executionRecipe;
            if (recipe?.v !== 2 || recipe.workflow.t !== 'plain') throw new Error('Expected the saved plain definition');
            return AutomationStoredWorkflowDefinitionV2Schema.parse(recipe.workflow.v);
        };

        await openLimit();
        expect(field()?.props.selectedId).toBe('none');
        const offset = vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(-120);
        try {
            await act(async () => field()!.props.onSelect('money_billed'));
        } finally {
            offset.mockRestore();
        }
        await screen.pressByTestIdAsync('workflows-column-trigger-limit-more');
        await save();
        const definition = savedDefinition();
        const limit = definition.spendingLimits?.[triggerId];
        const [capturedLimit] = Object.values(appAuthoredBotSessionReport.spendingLimits);
        // Compare the captured writer output after substituting this run's generated trigger id.
        expect(definition).toEqual({ ...appAuthoredBotSessionReport, spendingLimits: { [triggerId]: capturedLimit } });
        expect(limit).toEqual({ basis: 'money_billed', unit: 'cost_usd', amount: '6', response: 'pause',
            period: { kind: 'month', timeZoneOffsetMinutes: 120 } });

        await openLimit();
        expect(field()?.props.selectedId).toBe('money_billed');
        const { describeMonthlySpendingLimit, describeMonthlySpendingUsed } = await import('@/components/sessions/stayInCharge/spendingLimitTerms');
        if (!limit) throw new Error('Expected the saved limit');
        expect(screen.findByTestId('workflows-column-trigger-limit-amount')?.props.children).toBe(describeMonthlySpendingLimit(limit));
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column-trigger-limit-used')?.props.children)
            .toBe(describeMonthlySpendingUsed(7, 'at_least', limit)));
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-toggle');
        await waitForHomeGovernance(() => expect(rows[0]?.triggers[0]?.enabled).toBe(false));
        expect(savedDefinition().spendingLimits?.[triggerId]).toEqual(limit);
        await screen.unmount();
    });

    it('sets, changes and removes a monthly limit under Options, and goes on before the month is over', async () => {
        const { FieldSelect } = await import('./TriggerPopover');
        const { sync } = await import('@/sync/sync');
        const { addWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
        const { buildTriggerTarget } = await import('./sessionTriggerForm');
        const target = buildTriggerTarget({ kind: 'sendPrompt', prompt: 'Write the report',
            selection: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } }, 'account');
        if (target?.kind !== 'inline') throw new Error('Expected an inline prompt');
        await addWorkflowTrigger({ trigger: { kind: 'schedule', enabled: true,
            schedule: { kind: 'cron', scheduleExpr: '0 9 1 * *', everyMs: null, timezone: 'UTC' } }, target, project });
        const id = rows[0]!.id;
        const savedLimit = () => {
            const recipe = rows[0]?.executionRecipe;
            if (recipe?.v !== 2 || recipe.workflow.t !== 'plain') throw new Error('Expected a canonical plain recipe');
            return Object.values(AutomationStoredWorkflowDefinitionV2Schema.parse(recipe.workflow.v).spendingLimits ?? {})[0] ?? null;
        };
        // Connected, so what the Home paused meanwhile reaches the open list.
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const serverUrl = getActiveServerSnapshot().serverUrl;
        const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl);
        if (!credentials) throw new Error('Account credential fixture required');
        sourceIntakeConnection = await restoreServerAccountForTest({ serverUrl, accountId: 'account-a', credentials, request: home.request });
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`workflows-column:trigger:${id}`)).not.toBeNull());
        const openLimit = async () => {
            await screen.pressByTestIdAsync(`workflows-column:trigger:${id}`);
            await screen.pressByTestIdAsync('workflows-column-trigger.options');
        };
        const choose = async (basis: string) => {
            await act(async () => screen.findAllByType(FieldSelect).find(field => field.props.testID === 'workflows-column-trigger-limit')!.props.onSelect(basis));
        };
        const save = async () => {
            const before = writes().length;
            await screen.pressByTestIdAsync('workflows-column-trigger-popover-submit');
            await waitForHomeGovernance(() => expect(writes()).toHaveLength(before + 1));
            await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column-trigger-popover-submit')).toBeNull());
        };
        await openLimit();
        await choose('money_billed');
        await screen.pressByTestIdAsync('workflows-column-trigger-limit-more');
        await save();
        expect(savedLimit()).toMatchObject({ basis: 'money_billed', unit: 'cost_usd', amount: '6', response: 'pause', period: { kind: 'month' } });

        const saved = rows[0]!;
        const until = Date.now() + 86_400_000;
        rows = [{ ...saved, triggers: saved.triggers.map(trigger => trigger.kind === 'schedule'
            ? { ...trigger, pausedUntil: until, pauseSource: 'spending_limit' as const } : trigger) }];
        await act(async () => { await sync.refreshAutomations(); });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('stayInCharge.limitMonthlyPaused'));
        await screen.pressByTestIdAsync(`workflows-column:trigger:${id}`);
        const resumes: unknown[] = [];
        home.answer(serverId, `PATCH /v3/automations/${id}/triggers`, { select: input => {
            resumes.push(input);
            rows = [{ ...saved, triggers: saved.triggers.map(trigger => ({ ...trigger, updatedAt: until })) }];
            return { body: rows[0] };
        } });
        await screen.pressByTestIdAsync('workflows-column-trigger-limit-pause-resume');
        await waitForHomeGovernance(() => expect(resumes).toMatchObject([{ pausedUntil: null }]));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).not.toContain('stayInCharge.limitMonthlyPaused'));

        await openLimit();
        await choose('none');
        await save();
        expect(savedLimit()).toBeNull();

        // A limited schedule can still become an Event; the limit is not sent back as an edit.
        await openLimit();
        await choose('tokens');
        await save();
        expect(savedLimit()).toMatchObject({ basis: 'tokens' });
        await screen.pressByTestIdAsync(`workflows-column:trigger:${id}`);
        const event = { kind: 'pluginEvent' as const, enabled: true, eventRef: { pluginId: 'acme.monitor', localId: 'machine-offline' },
            sourceInstanceId: 'machine:m1', sourceContractVersion: 1, sourceConfig: {}, displayLabel: 'Machine went offline', filter: null,
            maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull' as const, watcherMaterializationRef: {
                machineId: 'observer-machine', pluginId: 'acme.monitor', materializationId: 'monitor-1' } } };
        await act(async () => { await screen.findByType(TriggerPopover).props.onSubmit({ enabled: true, when: { kind: 'pluginEvent', value: event },
            then: { kind: 'sendPrompt', prompt: 'Write the report' } }, { trigger: event, target, inputs: {} }); });
        expect(rows[0]?.triggers).toMatchObject([{ kind: 'pluginEvent' }]);
        await screen.unmount();
    });

    it.each(['notify', 'machine-alert'])('reopens a saved executable Event and edits its %s notification', async stepId => {
        const { AutomationTriggerDefinitionInputSchema } = await import('@happier-dev/protocol/automations/automationTriggerDefinition');
        const { addWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
        const { buildTriggerTarget } = await import('./sessionTriggerForm');
        const trigger = AutomationTriggerDefinitionInputSchema.parse({ kind: 'pluginEvent', enabled: true,
            eventRef: { pluginId: 'acme.monitor', localId: 'machine-offline' }, sourceInstanceId: 'machine:m1',
            sourceContractVersion: 1, sourceConfig: {}, displayLabel: 'Machine went offline', filter: null,
            maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                machineId: 'observer-machine', pluginId: 'acme.monitor', materializationId: 'monitor-1',
            } } });
        const compact = buildTriggerTarget({ kind: 'notifyMe', title: 'Machine offline', message: 'Check this machine', channels: [] }, 'account');
        if (compact?.kind !== 'inline') throw new Error('Expected a notification target');
        const target = { ...compact, definition: { ...compact.definition,
            blocks: compact.definition.blocks.map(block => ({ ...block, id: stepId })),
        } };
        await addWorkflowTrigger({ trigger, target, project });
        expect(rows[0]?.triggers[0]?.enabled).toBe(true);
        rows = [{ ...rows[0]!, enabled: false }];
        const saved = rows[0]!;
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`workflows-column:trigger:${saved.id}`)).not.toBeNull());
        await screen.pressByTestIdAsync(`workflows-column:trigger:${saved.id}`);
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-history');
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-back');
        expect(screen.findByType(TriggerPopover).props.initial.when).toMatchObject({ kind: 'pluginEvent', value: null });
        expect(screen.findByType(TriggerRunsOnRow).props.target).toEqual(project);
        expect(screen.findByTestId('workflows-column-trigger-popover-submit')?.props.disabled).toBe(false);
        await act(async () => screen.findByType(TriggerRunsOnRow).props.onChange({ ...project }));
        expect(screen.findByTestId('workflows-column-trigger-popover-submit')?.props.disabled).toBe(false);
        await act(async () => screen.findByProps({ accessibilityLabel: 'workflows.triggers.then.message', value: 'Check this machine' })
            .props.onChangeText('The machine needs attention'));
        await act(async () => screen.findByProps({ accessibilityLabel: 'workflows.triggers.then.message', value: 'The machine needs attention' })
            .props.onBlur());
        expect(screen.findByTestId('workflows-column-trigger-popover-submit')?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-submit');
        await waitForHomeGovernance(() => expect(writes()).toHaveLength(1));
        expect(writes()[0]?.triggers).toEqual([{ kind: 'existing', triggerId: saved.triggers[0]!.id, expectedRevision: saved.triggers[0]!.revision }]);
        expect(rows[0]?.triggers).toEqual(saved.triggers);
        expect(rows[0]?.enabled).toBe(false);
        const { writeAccountTriggerEnabled } = await import('@/sync/domains/workflows/workflowTriggerActions');
        const { set } = await writeAccountTriggerEnabled({ automationId: saved.id, revision: rows[0]!.templateVersion }, null, true);
        expect(set).toMatchObject({ enabled: true, triggers: [{ id: saved.triggers[0]!.id, enabled: true }] });
        expect(writtenContext(writes()[0]!)).toMatchObject({ inlineDefinition: { blocks: [{ id: stepId, input: {
            message: { kind: 'literal', value: 'The machine needs attention' },
        } }] } });
        await screen.pressByTestIdAsync(`workflows-column:trigger:${saved.id}`);
        expect(screen.findByTestId('workflows-column-trigger-popover-submit')?.props.disabled).toBe(false);
        expect(screen.findByType(TriggerRunsOnRow).props.target).toEqual(project);
        expect(screen.findByProps({ accessibilityLabel: 'workflows.triggers.then.message', value: 'The machine needs attention' })).toBeTruthy();
    });

    it.each(['ask', 'automatic', 'hosted', 'hosted-token'] as const)('reopens saved push consent and saves the %s trigger with its retained identity', async choice => {
        const tokenOnly = choice === 'hosted-token';
        const hosted = choice === 'hosted' || tokenOnly;
        const pluginId = tokenOnly ? 'happier.scm.forge.gitlab' : 'happier.scm.forge.github';
        const webhookEndpointId = `wh_ep_${'A'.repeat(22)}`;
        const { addWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
        const { buildDeploymentPushRequest } = await import('./deploymentPushSetup');
        const { DeploymentPushTriggerFields } = await import('./DeploymentPushTriggerFields');
        const push = { kind: 'pluginEvent' as const, enabled: true,
            eventRef: { pluginId, localId: 'automation/repository-pushed-v1' },
            sourceInstanceId: 'repository:app', sourceContractVersion: 1, sourceConfig: {}, displayLabel: 'App repository',
            filter: null, maximumObservationAgeMs: null,
            observationTransport: { kind: 'checkpointedPull' as const, watcherMaterializationRef: {
                machineId: project.machineId, pluginId, materializationId: 'forge' } } };
        const request = buildDeploymentPushRequest({ environment: { serverId, environmentId: 'staging', projectSourceId: 'source' },
            targetLinkId: 'runtime', project }, push, 'ask', 'main');
        await addWorkflowTrigger(request);
        const saved = rows[0]!;
        const recipe = saved.executionRecipe;
        if (recipe?.v !== 2 || recipe.workflow.t !== 'plain') throw new Error('Expected a plain saved push fixture');
        const triggerId = saved.triggers[0]!.id;
        // Persisted HTTP data is a genuine boundary. This is the exact person-proof shape
        // produced by workflowTriggerActions.test.ts's Automatic save contract.
        const savedContext = AutomationStoredWorkflowDefinitionV2Schema.parse(recipe.workflow.v);
        const { workspace: _workspace, ...hostedContext } = savedContext;
        const context = AutomationStoredWorkflowDefinitionV2Schema.parse({ ...(hosted ? hostedContext : savedContext),
            deploymentTriggers: [{ triggerId, branch: 'main', ...(hosted ? { brokerManaged: true } : { paths: ['apps/web/**'] }) }],
            ...(hosted ? {} : {
                actionApprovals: [{ triggerId, operation: {
                    parent: { actionId: 'workflow.trigger.add', input: { ...request, actionApproval: 'automatic' } },
                    approvedBy: { accountId: 'account-a' }, steps: [{ actionId: 'deployments.deploy',
                        input: { serverId, environmentId: 'staging', targetLinkId: 'runtime', whenBusy: 'supersede' },
                        binding: { kind: 'deployment_sha' } }],
                } }]
            }),
        });
        const hostedSource = hosted ? createWorkflowAutomationTriggerDetailFixture(saved.id, {
            triggerId,
            trigger: { ...push, sourceConfig: { repositoryId: '123' }, observationTransport: {
                kind: 'durablePush', webhookEndpointId,
                endpointMaterializationRef: { machineId: project.machineId, pluginId, materializationId: 'forge' },
                webhookRoutingSourceInstanceId: push.sourceInstanceId,
            } },
        }, saved.triggers[0]!.revision) : undefined;
        rows = [AutomationDefinitionDetailSchema.parse({
            ...saved,
            ...(hostedSource ? { assignments: [], triggers: [hostedSource] } : {}),
            executionRecipe: {
                ...recipe, ...(hosted ? { placement: 'hosted_deploy_on_push' } : {}),
                workflow: { t: 'plain', v: context },
            },
        })];
        const { createDeploymentEnvironmentDetailV1 } = await import('@happier-dev/deployments/testing/v1');
        const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
        const { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } = await import('@happier-dev/deployment-protocol/v1');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { environment, content } = createDeploymentEnvironmentDetailV1({
            environment: createDeploymentEnvironmentHeaderV1({ id: 'staging', serverId }), targetLinks: [] });
        const artifacts = await captureLazyActionAccountContext(serverId);
        try {
            await artifacts.createArtifactDocument({ artifactId: environment.contentArtifactId,
                header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production' }, body: JSON.stringify({ ...content, name: 'Production' }) });
        } finally { artifacts.dispose(); }
        home.answer(serverId, 'GET /v1/deployments/environments/staging', { body: { ok: true, environment, targetLinks: [] } });
        if (hosted) home.answer(serverId, 'POST /v1/plugins/webhooks/endpoints/read', { body: {
            webhookEndpointId, revision: 1, contribution: push.eventRef, sourceInstanceId: push.sourceInstanceId,
            routing: 'accountEndpoint', readiness: 'ready', publicUrl: 'https://home.test/webhooks/app', createdAt: 1,
            brokerVerifier: { routeId: 'forge-route', kind: tokenOnly ? 'gitlab_token_v1' : 'github_hmac_sha256_v1', hostedRepository: true },
        } });
        resetTriggerSets();
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`workflows-column:trigger:${saved.id}`)).not.toBeNull());
        await screen.pressByTestIdAsync(`workflows-column:trigger:${saved.id}`);
        expect(screen.findByType(DeploymentPushTriggerFields).props.approval).toBe(hosted ? 'ask' : 'automatic');
        if (tokenOnly) {
            expect(screen.getTextContent()).toContain('pushAccount.askOnly');
            expect(screen.findByTestId('deployment-push-approval:automatic')?.props.accessibilityState?.disabled).toBe(true);
        } else {
            if (hosted) await screen.pressByTestIdAsync('deployment-push-approval:automatic');
            await waitForHomeGovernance(() => expect(screen.getTextContent())
                .toContain('deployApproval.automaticNamedDescription(name=Production)'));
        }
        expect(screen.findByTestId('deployment-push-branch')?.props.value).toBe('main');
        if (!hosted || tokenOnly) await act(async () => screen.changeTextByTestId('deployment-push-branch', ' release '));
        if (choice === 'ask') await screen.pressByTestIdAsync('deployment-push-approval:ask');
        expect(screen.findByType(DeploymentPushTriggerFields).props.approval).toBe(tokenOnly ? 'ask' : hosted ? 'automatic' : choice);
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-submit');
        await waitForHomeGovernance(() => expect(writes()).toHaveLength(1));
        if (hosted) {
            expect(writtenContext(writes()[0]!)).toMatchObject({
                deploymentTriggers: [{ triggerId, branch: tokenOnly ? 'release' : 'main', brokerManaged: true }],
            });
            if (tokenOnly) expect(writtenContext(writes()[0]!)).toMatchObject({ actionAsks: [triggerId] });
            else expect(writtenContext(writes()[0]!)).not.toHaveProperty('actionAsks');
            expect(rows[0]?.triggers.map(trigger => trigger.id)).toEqual([triggerId]);
            return;
        }
        if (choice === 'ask') expect(writtenContext(writes()[0]!)).not.toHaveProperty('actionApprovals');
        else expect(writtenContext(writes()[0]!)).toMatchObject({ actionApprovals: [{ triggerId, operation: {
            parent: { actionId: 'workflow.trigger.update' }, steps: [{ actionId: 'deployments.deploy',
                input: { serverId, environmentId: 'staging', targetLinkId: 'runtime', whenBusy: 'supersede' },
                binding: { kind: 'deployment_sha' } }] } }] });
        expect(writtenContext(writes()[0]!)).toMatchObject({ deploymentTriggers: [{ triggerId, branch: 'release', paths: ['apps/web/**'] }] });
        expect(rows[0]?.triggers.map(trigger => trigger.id)).toEqual([triggerId]);
        expect(rows[0]).toMatchObject({ enabled: true, triggers: [{ id: triggerId, enabled: true }] });
        expect(writtenContext(writes()[0]!)).toMatchObject({ inputs: request.inputs,
            inlineDefinition: { blocks: [{ actionId: 'deployments.deploy' }] } });
        expect(home.requests.filter(request => request.path.includes('/account/settings')
            && request.method !== 'GET')).toHaveLength(0);
    });

    it.each(['ambiguous', 'unavailable'] as const)('refuses to replace an %s saved source with a new draft', async (condition) => {
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = await TokenStorage.getCredentialsForServerUrl(getActiveServerSnapshot().serverUrl);
        if (!credentials) throw new Error('Account credential fixture required');
        sourceIntakeConnection = await restoreServerAccountForTest({ serverUrl: getActiveServerSnapshot().serverUrl,
            accountId: 'account-a', credentials, request: home.request });
        const { AutomationTriggerDefinitionInputSchema } = await import('@happier-dev/protocol/automations/automationTriggerDefinition');
        const { addWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
        const source = AutomationTriggerDefinitionInputSchema.parse({ kind: 'pluginEvent', enabled: true,
            eventRef: { pluginId: 'acme.monitor', localId: 'issue-transition' }, sourceInstanceId: 'project:42',
            sourceContractVersion: 1, sourceConfig: { checks: [{ id: 'retained-check' }] }, displayLabel: 'Production issues',
            filter: null, maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull',
                watcherMaterializationRef: { machineId: 'observer-machine', pluginId: 'acme.monitor', materializationId: 'monitor-1' } } });
        await addWorkflowTrigger({ trigger: source, observationOnly: { kind: 'observationOnly' } });
        if (condition === 'ambiguous') {
            await addWorkflowTrigger({ trigger: source, observationOnly: { kind: 'observationOnly' } });
        } else {
            // The inventory's batched POST remains readable; only the later
            // exact private GET fails, so this reaches saved-source resolution.
            home.answer(serverId, `GET /v3/automations/${rows[0]!.id}`, { select: (_input, request) =>
                (request.init?.method ?? 'GET').toUpperCase() === 'GET'
                    ? { status: 403, body: { error: 'automation_resource_consent_required' } }
                    : { body: rows[0] } });
        }
        const savedCount = rows.length;
        const requestsBeforeIntake = home.requests.length;
        const screen = await renderAccountScreen(<NewAccountTriggerPopover anchorRef={React.createRef()}
            onRequestClose={() => undefined} eventSeed={{ eventRef: { pluginId: 'acme.monitor', localId: 'issue-transition' },
                sourceInstanceId: 'project:42', setupInput: { subject: 'prebound-subject' } }} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('automation-event-source-intake-unavailable')).not.toBeNull());
        if (condition === 'unavailable') {
            const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
            const refusal = screen.findAllByType(SurfaceStateCard).find(card => card.props.testID === 'automation-event-source-intake-unavailable');
            expect(refusal?.props.diagnosticCode).toBe('automation_resource_consent_required');
        }
        expect(home.requests.slice(requestsBeforeIntake).filter(request => request.method === 'GET'
            && rows.some(row => automationPath(request) === `/v3/automations/${row.id}`)).map(automationPath).sort())
            .toEqual(rows.map(row => `/v3/automations/${row.id}`).sort());
        expect(screen.findAllByType(TriggerPopover)).toHaveLength(0);
        expect(rows).toHaveLength(savedCount);
        expect(writes()).toHaveLength(0);
    });

    it('offers the Machine directly for a new Data View schedule on a Home without a Broker', async () => {
        const { FieldSelect } = await import('./TriggerPopover');
        home.answer(serverId, 'GET /v1/account/plan', {
            status: 404, body: { error: 'not_found', offers: { deploymentCredentialCustody: 'home', privateBrokerConfigured: false } },
        });
        const screen = await renderAccountScreen(<NewAccountTriggerPopover anchorRef={React.createRef()}
            scheduleOnly onRequestClose={() => undefined} />);
        const { getAccountPlanEntry } = await import('@/sync/domains/plans/accountPlanResource');
        await waitForHomeGovernance(() => expect(getAccountPlanEntry()).toMatchObject({
            status: 'unavailable', privateBrokerConfigured: false,
        }));
        const placement = 'workflows-column-new-trigger-runs-on-placement';
        expect(screen.findByType(TriggerRunsOnRow)).toBeDefined();
        expect(screen.findAllByType(FieldSelect).find(field => field.props.testID === placement)).toBeUndefined();
    });

    it('opens New schedule from a Data View’s page with that View named, and closes on its own address', async () => {
        const { WorkflowsDestinationIndex } = await import('../library/WorkflowsDestinationIndex');
        home.answer(serverId, 'GET /v1/account/plan', {
            status: 404, body: { error: 'not_found', offers: { deploymentCredentialCustody: 'home', privateBrokerConfigured: false } },
        });
        routeState.params = { scheduleView: 'view-orders', scheduleViewName: 'Orders per day' };
        const screen = await renderAccountScreen(<WorkflowsDestinationIndex />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column-new-trigger-popover-prompt')?.props.value)
            .toContain('workflows.triggers.hosted.viewPrompt'));
        expect(screen.findAllByType(TriggerPopover)).toHaveLength(1);
        expect(screen.findByType(TriggerPopover).props.whenKinds).toEqual(['schedule']);
        expect(screen.getTextContent()).toContain('Orders per day');
        await act(async () => screen.findByType(TriggerPopover).props.onRequestClose());
        await waitForHomeGovernance(() => expect(screen.findAllByType(TriggerPopover)).toHaveLength(0));
        expect(writes()).toHaveLength(0);
    });

    it('keeps Show more and Retry while searching hosted Data Views', async () => {
        const { HostedDataViewPicker } = await import('./HostedDataViewPicker');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const { encodeAnalyticsViewArtifact } = await import('@happier-dev/database-protocol/v1');
        const { deriveArtifactStoredKindV1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
        const id = 'view-revenue';
        const title = 'Revenue by day';
        const { header, body } = encodeAnalyticsViewArtifact({
            title, source: { kind: 'database-query', savedQuery: { ownerAccountId: 'account-a', rowId: 'query-revenue', revision: 1 } },
            presentation: { kind: 'table' },
        });
        const { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 } = await import('@happier-dev/protocol/artifacts/artifactListSelectionV1');
        const artifacts = home.artifacts(serverId);
        const addView = async (viewId: string, viewHeader: typeof header, viewBody: typeof body) =>
            artifacts.handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({ id: viewId,
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, kind: deriveArtifactStoredKindV1(viewHeader),
                header: encodePlainArtifactStoredContent(viewHeader), body: encodePlainArtifactStoredContent({ body: viewBody }),
            }) });
        await addView(id, header, body);
        const overview = encodeAnalyticsViewArtifact({
            title: 'Overview', source: { kind: 'database-query', savedQuery: { ownerAccountId: 'account-a', rowId: 'query-overview', revision: 1 } },
            presentation: { kind: 'table' },
        });
        for (let index = 0; index < ARTIFACT_LIST_PAGE_MAX_ITEMS_V1; index++) {
            await addView(`view-z-overview-${index}`, overview.header, overview.body);
        }
        let fail = true;
        const failedContinuations: string[] = [];
        home.answer(serverId, 'GET /v1/artifacts', { select: async (_input, request) => {
            const cursor = new URL(request.url).searchParams.get('cursor');
            if (fail && cursor !== null) {
                failedContinuations.push(cursor);
                return { status: 503, body: { error: 'unavailable' } };
            }
            const response = await artifacts.handle(request.url, request.init);
            return { status: response!.status, body: await response!.json() };
        } });
        const onChange = vi.fn();
        const screen = await renderAccountScreen(<HostedDataViewPicker testID="view-retry" selected={null} onChange={onChange} />);
        const menu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'view-retry')!;
        await act(async () => menu().props.onOpenChange(true));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('workflows.triggers.section.showMore'));
        const search = () => screen.root.findAll(node => typeof node.type === 'string'
            && node.props.placeholder === 'common.search' && typeof node.props.onChangeText === 'function')[0]!;
        await act(async () => search().props.onChangeText('Revenue'));
        expect(screen.getTextContent()).toContain('workflows.triggers.section.showMore');
        expect(screen.getTextContent()).not.toContain(title);
        await screen.pressByTestIdAsync('view-retry-continue');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('common.retry'));
        expect(failedContinuations).not.toHaveLength(0);
        fail = false;
        await screen.pressByTestIdAsync('view-retry-continue');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(title));
        expect(search().props.value).toBe('Revenue');
        await act(async () => menu().props.onSelect(`view:${id}`));
        expect(onChange).toHaveBeenCalledWith({ artifactId: id, title });
    });

    describe('installed Broker signer availability', () => {
        beforeAll(() => { homeServerIdentityId = 'srv_account_trigger_signer'; });
        afterAll(() => { homeServerIdentityId = undefined; });

        it.each([['saved SQL', 'desktop'], ['native Analytics', 'desktop'], ['native Analytics', 'phone']] as const)
        ('requires the installed signer before scheduling a %s View from the %s editor', async (viewKind, entry) => {
            // The installed release pin binds this Home before the real signer check.
            // Without it, this fixture tests an unconfigured Broker instead.
            const config = await import('@/sync/runtime/appConfig');
            const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
            const { encodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
            const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(71));
            const installedConfig = vi.spyOn(config, 'loadAppConfig').mockReturnValue({ ...config.loadAppConfig(), happierCloudBrokerPin: {
                v: 1, homeId: homeServerIdentityId!, homeOrigin: getActiveServerSnapshot().serverUrl, brokerId: 'schedule-broker',
                wrappingKey: { keyId: 'schedule-key', publicKey: encodeBase64(recipient.publicKey, 'base64url') },
                callbackUrl: 'https://broker.test/v1/broker/oauth/callback', appCallbackUrl: 'https://app.test/oauth/connected-account/callback',
                proofLifetimeMs: 30_000,
            } });
            onTestFinished(() => installedConfig.mockRestore());
            const { encodeAnalyticsViewArtifact } = await import('@happier-dev/database-protocol/v1');
            const { deriveArtifactStoredKindV1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
            const { AutomationSchedulePreviewRequestSchema } = await import('@happier-dev/protocol/automations/automationSchedule');
            const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
            const { WorkflowsColumnActions } = await import('../column/WorkflowsColumnActions');
            const { WorkflowTriggerSection } = await import('./WorkflowTriggerSection');
            const id = 'view-revenue';
            const title = 'Revenue by day';
            const { header, body } = encodeAnalyticsViewArtifact(viewKind === 'saved SQL' ? {
                title,
                source: { kind: 'database-query', savedQuery: { ownerAccountId: 'account-a', rowId: 'query-revenue', revision: 1 } },
                presentation: { kind: 'table' },
            } : {
                title,
                source: { kind: 'product-analytics', query: { operation: 'trend', input: { serverId, environmentId: 'analytics-environment', since: 0, until: 3_600_000, bucketMs: 3_600_000 } } },
                presentation: { kind: 'chart', measure: 'events' },
            });
            await home.artifacts(serverId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({ id,
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, kind: deriveArtifactStoredKindV1(header),
                header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent({ body }),
            }) });
            home.answer(serverId, 'POST /v3/automations/query', { select: raw => {
                const preview = AutomationSchedulePreviewRequestSchema.safeParse(raw);
                return { body: preview.success ? { status: 'ready', nextRunAt: Date.now() } : listRows() };
            } });
            const onChangeDraft = vi.fn();
            if (entry === 'phone') Object.assign(viewport, { width: 390, height: 844 });
            const screen = await renderAccountScreen(entry === 'desktop' ? <WorkflowsColumnActions canCreate /> :
                <WorkflowTriggerSection testIDPrefix="workflow-editor" set={null} draft={{ adds: [], updates: {}, removes: [] }}
                    onChangeDraft={onChangeDraft} status="ready" onRetry={() => {}} whereTarget={null} whereSummary={null} inputs={[]} />);
            const menu = (testID: string) => screen.findAllByType(DropdownMenu).find(node => node.props.testID === testID);
            const view = () => menu('workflows-column-new-trigger-data-view');
            const submit = 'workflows-column-new-trigger-popover-submit';
            const addMenu = menu(entry === 'desktop' ? 'workflows-column:add:menu' : 'workflow-editor-triggers-add-menu');
            try {
                expect(addMenu?.props.items).toContainEqual(expect.objectContaining({ id: 'schedule' }));
                await act(async () => addMenu?.props.onSelect('schedule'));
                await waitForHomeGovernance(() => expect(menu('workflows-column-new-trigger-runs-on-placement')).toBeDefined());
                await act(async () => menu('workflows-column-new-trigger-runs-on-placement')?.props.onSelect('cloud'));
                expect(view()).toBeDefined();
                expect(menu('workflows-column-new-trigger-popover-then')).toBeUndefined();
                expect(screen.findByTestId(submit)?.props.disabled).toBe(true);
                await act(async () => view()?.props.onOpenChange(true));
                await waitForHomeGovernance(() => expect(view()?.props.items).toMatchObject([{ id: `view:${id}` }]));
                await act(async () => view()?.props.onSelect(`view:${id}`));
                const result = () => menu('workflows-column-new-trigger-result');
                expect(result()?.props.items).toEqual(expect.arrayContaining([
                    expect.objectContaining({ id: 'read' }), expect.objectContaining({ id: 'alert' }),
                    expect.objectContaining({ id: 'digest' }),
                ]));
                await act(async () => result()?.props.onSelect('alert'));
                for (const kind of ['threshold', 'percent_change', 'anomaly']) {
                    expect(screen.findByTestId(`workflows-column-new-trigger-condition:${kind}`)).not.toBeNull();
                }
                expect(screen.findByTestId('workflows-column-new-trigger-destination')).not.toBeNull();
                expect(screen.findByTestId(submit)?.props.disabled).toBe(true);
                await act(async () => result()?.props.onSelect('read'));
                await screen.pressByTestIdAsync(submit);
                const scheduleWrites = () => home.requests.filter(request => request.method === 'POST' && automationPath(request) === '/v3/automations');
                expect(scheduleWrites()).toEqual([]);
                await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column-new-trigger-popover-failure')).toBeTruthy());
                expect(screen.getTextContent()).toContain('workflows.bi.hostedBrokerSignerUnavailable');
                expect(screen.findByTestId('hosted-terms-accept')).toBeNull();
                expect(scheduleWrites()).toEqual([]);
                expect(onChangeDraft).not.toHaveBeenCalled();
            } finally {
                await screen.unmount();
                Object.assign(viewport, { width: 1440, height: 900 });
            }
        });
    });

    it('offers a computer from the Home for any preset schedule on an installed client', async () => {
        const { Platform } = await import('react-native');
        const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        const { FieldSelect } = await import('./TriggerPopover');
        const { getAccountPlanEntry, refreshAccountPlan } = await import('@/sync/domains/plans/accountPlanResource');
        home.answer(serverId, 'GET /v1/account/plan', {
            status: 404, body: { error: 'not_found', offers: { deploymentCredentialCustody: 'home', privateBrokerConfigured: true } },
        });
        await refreshAccountPlan();
        expect(getAccountPlanEntry().privateBrokerConfigured).toBe(true);
        const screen = await renderAccountScreen(<NewAccountTriggerPopover anchorRef={React.createRef()} onRequestClose={() => undefined} />);
        try {
            const picker = () => screen.findByType(TriggerPopover).props;
            const recurring = { kind: 'schedule' as const, schedule: null, expression: '0 9 * * *', timezone: null };
            const once = { ...recurring, once: { relative: 'tomorrow', scheduledAt: Date.now() + 60_000, date: '', time: '' } };
            const choose = (target: typeof project) => screen.findByType(TriggerRunsOnRow).props.onChange(target);
            const choices = async (when: typeof once | typeof recurring) => {
                const rows = await renderAccountScreen(<>{picker().setRows?.(when)}</>);
                try { return rows.findAllByType(FieldSelect).map(field => [field.props.testID, field.props.subtitle].filter(Boolean).join(' ')); }
                finally { await rows.unmount(); }
            };
            const placement = { ...project, sessionPlacement: { kind: 'preset' as const, homeId: 'home-a', presetId: 'preset-a' } };
            await act(async () => choose(placement));
            expect((await choices(once)).join()).not.toContain('funded-provisioning');
            Object.defineProperty(Platform, 'OS', { ...os, value: 'ios' });
            for (const when of [once, recurring]) expect(await choices(when)).toContain('workflows-column-new-trigger-funded-provisioning workflows.triggers.hosted.fundedProvisioningProvider');
            // Released builds don't offer it: the Run would start on the new computer and stop there.
            vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY', 'workflows.hostedEscrow');
            expect((await choices(once)).join()).not.toContain('funded-provisioning');
            vi.unstubAllEnvs();
            await act(async () => choose(project));
            expect((await choices(once)).join()).not.toContain('funded-provisioning');
        } finally {
            vi.unstubAllEnvs();
            Object.defineProperty(Platform, 'OS', os);
            await screen.unmount();
        }
    });

    it.each(['enabled', 'none', 'disabled', 'unreadable', 'late'] as const)(
        'says at the computer from the Home that Before triggers for starting a Session are not checked there: %s', async state => {
        const { Platform } = await import('react-native');
        const { FieldSelect } = await import('./TriggerPopover');
        const { applyUiActionAutomationUpdateV1, reconnectUiActionAutomationsV1 } = await import('@/sync/ops/actions/actionAutomations');
        const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
        const scope = getActiveServerAccountScope()!;
        const row = { automationId: 'checks', triggerId: 'before-start', triggerRevision: 1, workflowId: 'checks', workflowRevision: 1,
            ownerAccountId: scope.accountId, actionIds: ['session.spawn_new'], phase: 'before', mode: 'wait', onFailure: 'refuse' };
        const answered = createDeferred<void>();
        let reads = 0;
        home.answer(serverId, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, { select: async () => {
            reads += 1;
            if (state === 'late') await answered.promise;
            return state === 'unreadable' ? { status: 500, body: { error: 'internal' } }
                : { body: ActionAutomationIndexV1Schema.parse({ v: 1, rows: state === 'none' ? [{ ...row, actionIds: ['session.stop'] }] : [row] }) };
        } });
        reconnectUiActionAutomationsV1(scope);
        const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        // An installed App keeps its sign-in in the device's own store.
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const serverUrl = getActiveServerSnapshot().serverUrl;
        const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl);
        Object.defineProperty(Platform, 'OS', { ...os, value: 'ios' });
        await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, credentials!);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
        const { getAccountPlanEntry } = await import('@/sync/domains/plans/accountPlanResource');
        home.answer(serverId, 'GET /v1/account/plan', {
            status: 404, body: { error: 'not_found', offers: { deploymentCredentialCustody: 'home', privateBrokerConfigured: true } },
        });
        const open = () => renderAccountScreen(<NewAccountTriggerPopover anchorRef={React.createRef()} onRequestClose={() => undefined} />);
        let screen = await open();
        const when = { kind: 'schedule' as const, schedule: null, expression: '0 9 * * *', timezone: null };
        const field = async (act_?: (props: React.ComponentProps<typeof FieldSelect>) => void) => {
            const rows = await renderAccountScreen(<>{screen.findByType(TriggerPopover).props.setRows?.(when)}</>);
            try {
                const { props } = rows.findAllByType(FieldSelect).find(node => node.props.testID === 'workflows-column-new-trigger-funded-provisioning')!;
                if (act_) await act(async () => act_(props as React.ComponentProps<typeof FieldSelect>));
                return props.subtitle;
            } finally { await rows.unmount(); }
        };
        const choosePreset = () => act(async () => screen.findByType(TriggerRunsOnRow).props.onChange(
            { ...project, sessionPlacement: { kind: 'preset' as const, homeId: 'home-a', presetId: 'preset-a' } }));
        const today = 'workflows.triggers.hosted.fundedProvisioningProvider';
        const told = `${today}\nworkflows.triggers.hosted.fundedProvisioningBeforeTriggers`;
        try {
            await waitForHomeGovernance(() => expect(reads).toBeGreaterThan(0));
            await waitForHomeGovernance(() => expect(getAccountPlanEntry().privateBrokerConfigured).toBe(true));
            if (state === 'disabled') {
                // The Home sends an Automation's remaining enabled triggers when one is turned off.
                applyUiActionAutomationUpdateV1({ ...scope, body: { t: 'automation-upsert', actionIndex: { automationId: 'checks', rows: [] } } });
                await screen.unmount();
                screen = await open();
            }
            if (state !== 'late') await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
            await choosePreset();
            expect(await field()).toBe(state === 'enabled' ? told : today);
            if (state !== 'late') return;
            await act(async () => { answered.resolve(); await new Promise(resolve => setTimeout(resolve, 50)); });
            expect(await field()).toBe(today);
            await field(props => props.onSelect('funded'));
            expect(await field()).toBe(told);
        } finally {
            Object.defineProperty(Platform, 'OS', os);
            await screen.unmount();
            reconnectUiActionAutomationsV1(scope);
        }
    });

    it('settles acknowledged trigger creation while the unrelated Automation listing refresh is pending', async () => {
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = await TokenStorage.getCredentialsForServerUrl(getActiveServerSnapshot().serverUrl);
        if (!credentials) throw new Error('Account credential fixture required');
        const connection = await restoreServerAccountForTest({ serverUrl: getActiveServerSnapshot().serverUrl,
            accountId: 'account-a', credentials, request: home.request });
        const revalidation = createDeferred<void>();
        let listingRequested = false;
        listReply = async () => { listingRequested = true; await revalidation.promise; return listRows(); };
        const set = fixture();
        const screen = await renderAccountScreen(<NewAccountTriggerPopover anchorRef={React.createRef()} onRequestClose={() => undefined} />);
        let operation!: Promise<void>;
        let settled = false;
        try {
            await act(async () => screen.findByType(TriggerRunsOnRow).props.onChange(project));
            const value = { enabled: true, sessionId: null,
                when: { kind: 'schedule' as const, schedule: null, expression: '0 9 * * *', timezone: null },
                then: { kind: 'sendPrompt' as const, prompt: 'Morning digest' } };
            await act(async () => {
                operation = screen.findByType(TriggerPopover).props.onSubmit(value, {
                    target: set.target!, trigger: buildTriggerDefinition(value), inputs: {},
                }).then(() => { settled = true; });
            });
            await waitForHomeGovernance(() => expect(listingRequested).toBe(true));
            await waitForHomeGovernance(() => {
                expect(rows).toHaveLength(1);
                expect(storage.getState().workflowTriggerSetsById[rows[0]!.id]).toMatchObject({ revision: 1 });
                expect(settled).toBe(true);
            });
        } finally {
            revalidation.resolve();
            await operation;
            await screen.unmount();
            await connection.dispose();
        }
    });

    it('keeps Library coverage unavailable until Account Workflows are read, then counts their membership', async () => {
        const read = createDeferred<void>();
        listReply = async () => { await read.promise; return listRows(); };
        try {
            const library = await renderHook(() => useWorkflowLibraryView(true));
            await waitForHomeGovernance(() => expect(library.getCurrent().library.status).toBe('loaded'));
            expect(library.getCurrent().accountWorkflows.status).toBe('loading');
            expect(library.getCurrent().libraryCoverage).toBe('unavailable');
            serve(fixture());
            await act(async () => read.resolve());
            await waitForHomeGovernance(() => expect(library.getCurrent().libraryCoverage).toBe('complete'));
            expect(library.getCurrent().accountWorkflows.status).toBe('ready');
            expect(library.getCurrent().libraryCount).toBe(1);
            expect(library.getCurrent().libraryRows).toMatchObject([{ group: 'library', accountTrigger: { automationId: 'digest' } }]);
        } finally {
            await act(async () => read.resolve());
        }
    });
    it('reports an empty Library only after the Account Workflow read settles empty', async () => {
        const read = createDeferred<void>();
        listReply = async () => { await read.promise; return listRows(); };
        try {
            const library = await renderHook(() => useWorkflowLibraryView(true));
            await waitForHomeGovernance(() => expect(library.getCurrent().library.status).toBe('loaded'));
            expect(library.getCurrent().accountWorkflows.status).toBe('loading');
            expect(library.getCurrent().libraryCoverage).toBe('unavailable');
            await act(async () => read.resolve());
            await waitForHomeGovernance(() => expect(library.getCurrent().libraryCoverage).toBe('complete'));
            expect(library.getCurrent().accountWorkflows.status).toBe('ready');
            expect(library.getCurrent().libraryCount).toBe(0);
            expect(library.getCurrent().libraryRows).toEqual([]);
        } finally {
            await act(async () => read.resolve());
        }
    });
    it('offers Add Registry Agent on a retained 0.2 Goose schedule', async () => {
        home.answer(serverId, ACP_CATALOG_ROWS_ROUTE_V1, {
            body: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [] } } },
        });
        rows = [AutomationDefinitionDetailSchema.parse({
            id: 'digest', name: 'Morning digest', description: null, enabled: true, workflowDefinitionId: null,
            scopeSessionId: null, templateVersion: 1, targetType: 'newSession', existingSessionId: null,
            lastRunAt: null, createdAt: 1, updatedAt: 1,
            assignments: [{ machineId: project.machineId, enabled: true, priority: 0, updatedAt: 1 }],
            triggers: [trigger('t1')],
            templateCiphertext: JSON.stringify({ kind: 'happier_automation_template_plain_v1', payload: {
                directory: '/repo', prompt: 'Review the release', agent: 'goose',
                backendTarget: { kind: 'builtInAgent', agentId: 'goose' },
            } }),
        })];
        installRow('digest');

        const screen = await renderAccountScreen(<AccountTriggersSection />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column:trigger:digest')).not.toBeNull());
        await screen.pressByTestIdAsync('workflows-column:trigger:digest');

        await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column-trigger-popover-prompt')?.props.value)
            .toBe('Review the release'));
        await waitForHomeGovernance(() => expect(screen.findByTestId('missing-registry-agent-add')).not.toBeNull());
    });

    it.each([true, false])('keeps a retained encrypted trigger paused until its device review is explicitly saved (trigger enabled: %s)', async (triggerEnabled) => {
        answerMachine('m2');
        const retained = fixture(true, [{ ...trigger('t1'), enabled: triggerEnabled }]);
        const paused = WorkflowTriggerSetV1Schema.parse({ ...retained, enabled: false,
            health: 'source_unavailable', target: undefined,
            legacy: { editable: false, reason: 'created_in_0_2', lockedReason: 'review_required' } });
        serve(WorkflowTriggerSetV1Schema.parse({ ...paused, placements: [project, { machineId: 'm2', directory: '/repo' }] }));
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column:trigger:digest-switch')).not.toBeNull());
        const toggle = screen.findByTestId('workflows-column:trigger:digest-switch');
        expect(toggle?.props.value).toBe(false);
        expect(toggle?.props.disabled).toBe(true);
        // The row says why it is paused and what resumes it.
        expect(screen.getTextContent()).toContain(t('workflows.triggers.legacy.reviewReason'));
        expect(home.requestsFor('/v2/sessions/session-old?accessProjectionVersion=1')).toHaveLength(0);
        await screen.pressByTestIdAsync('workflows-column:trigger:digest');
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column-trigger-popover-prompt')).not.toBeNull());
        // It has stopped, so the panel doesn't say that it keeps running.
        expect(screen.getTextContent()).toContain('workflows.triggers.legacy.reviewConversionNotice');
        expect(screen.getTextContent()).not.toContain('workflows.triggers.legacy.editNotice');
        expect(home.requestsFor('/v2/sessions/session-old?accessProjectionVersion=1')).toHaveLength(1);
        expect(writes()).toHaveLength(0);
        expect(storage.getState().workflowTriggerSetsById['digest']).toMatchObject({
            enabled: false, health: 'source_unavailable', legacy: { lockedReason: 'review_required' },
        });
        expect(storage.getState().workflowTriggerSetsById['digest']?.target).toBeUndefined();
        expect(screen.findByTestId('workflows-column-trigger-popover-toggle')).toBeNull();
        expect(screen.findByTestId('workflows-column-trigger-popover-run-now')).toBeNull();
        await act(async () => screen.changeTextByTestId('workflows-column-trigger-popover-prompt', 'Reviewed prompt'));
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-submit');
        await waitForHomeGovernance(() => expect(writes()).toHaveLength(1));
        // Explicit review preserves an already-disabled trigger; it does not resume its set.
        expect(writes()).toMatchObject([{ expectedTemplateVersion: 1, enabled: triggerEnabled,
            triggers: [{ kind: 'existing', triggerId: 't1', expectedRevision: 1, enabled: triggerEnabled }] }]);
        expect(writtenContext(writes()[0]!)).toMatchObject({ inlineDefinition: { blocks: [{ document: { text: 'Reviewed prompt' } }] } });
    });
    it('keeps a failed retained-template review locked and performs no workflow write', async () => {
        const paused = WorkflowTriggerSetV1Schema.parse({ ...fixture(true), enabled: false,
            health: 'source_unavailable', target: undefined,
            legacy: { editable: false, reason: 'created_in_0_2', lockedReason: 'review_required' } });
        serve(paused);
        home.answer(serverId, '/v2/sessions/session-old', { status: 404, body: { error: 'session_not_found' } });
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column:trigger:digest')).not.toBeNull());
        await screen.pressByTestIdAsync('workflows-column:trigger:digest');
        // FIN-COMPOSE #10: refusal belongs inside the trigger editor, not an alert.
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column-trigger-popover-failure')).not.toBeNull());
        expect(writes()).toHaveLength(0);
        expect(screen.findByTestId('workflows-column-trigger-popover')).not.toBeNull();
        expect(screen.findAllByType(WebAlertModal)).toHaveLength(0);
        expect(screen.findByTestId('workflows-column:trigger:digest')).not.toBeNull();
        // Nothing can be saved here, so nothing offers to.
        expect(screen.findByTestId('workflows-column-trigger-popover-submit')).toBeNull();
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-delete');
        await waitForHomeGovernance(() => expect(storage.getState().workflowTriggerSetsById.digest?.triggers).toEqual([]));
        expect(mutations).toMatchObject([{ automationId: 'digest', input: { removedTriggers: [{ triggerId: 't1', expectedRevision: 1 }], triggers: [] } }]);
        expect(rows[0]?.templateCiphertext).toBe(AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED);
        expect(storage.getState().workflowTriggerSetsById.digest?.triggers).toEqual([]);
        expect(writes()).toHaveLength(0);
    });
    it('reserves no blank status slot around retained rows, and states a failed refresh under them', async () => {
        const set = fixture();
        storage.getState().upsertWorkflowTriggerSet({ queryKey: 'account_inline', set });
        const read = createDeferred<void>();
        listReply = async () => { await read.promise; throw new Error('Down'); };
        // This failure is settled; a Home still being connected keeps a failed read as loading.
        storage.setState({ endpointStatus: 'offline' });
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        // Refreshing retained rows says nothing: no reserved line, no status above the rows.
        expect(screen.findByTestId('account-triggers-read-slot')).toBeNull();
        expect(screen.findByTestId('account-triggers-read')).toBeNull();
        expect(screen.findByTestId('workflows-column:trigger:digest')).not.toBeNull();
        await act(async () => read.resolve());
        expect(screen.findByTestId('workflows-column:trigger:digest')).not.toBeNull();
        const text = screen.getTextContent();
        expect(text.indexOf('workflows.triggers.section.accountLoadFailed')).toBeGreaterThan(text.indexOf('Morning digest'));
    });
    it('leads an Account Library Workflow with its name, keeps its trigger as metadata and opens its existing settings', async () => {
        const set = fixture();
        serve(set);
        const library = await renderHook(() => {
            const view = useWorkflowLibraryView(true);
            return { ...view, editor: useAccountWorkflowEditor({ read: view.accountWorkflows }) };
        });
        await waitForHomeGovernance(() => expect(library.getCurrent().libraryCoverage).toBe('complete'));
        const row = library.getCurrent().libraryRows[0]!;
        expect(library.getCurrent().libraryCount).toBe(1);
        expect(row).toMatchObject({ group: 'library', name: 'Morning digest', accountTrigger: { automationId: 'digest' },
            triggerSummary: formatTriggerSetSummary(set.triggers),
            openTarget: { kind: 'accountTrigger', automationId: 'digest', triggerId: 't1' } });
        expect(workflowLibraryRowTitle(row)).toBe('Morning digest');
        expect(library.getCurrent().editor.popover).toBeNull();
        const target = row.openTarget;
        if (target.kind !== 'accountTrigger') throw new Error('Expected the Account Workflow settings target');
        await act(async () => library.getCurrent().editor.open(target, { current: null }));
        const popover = library.getCurrent().editor.popover;
        if (popover === null) throw new Error('Expected the existing Account Workflow settings editor');
        const screen = await renderAccountScreen(popover);
        expect(screen.findByTestId('workflows-column-trigger-popover-prompt')?.props.value).toBe('Morning digest');
        expect(screen.findByType(TriggerPopover).props.initial).toMatchObject({ when: { kind: 'schedule' } });
        expect(mutations).toEqual([]);
    });
    it('lists a retained trigger whose Workflow is gone and removes it through the existing Action', async () => {
        const set = fixture();
        serve(set);
        // The source lookup answers the same not-found for a deleted and a revoked Workflow.
        rows = [AutomationDefinitionDetailSchema.parse({ ...rows[0]!, id: 'gone', workflowDefinitionId: '22222222-2222-4222-8222-222222222222', updatedAt: 9 })];
        installRow('gone');
        const library = await renderHook(() => {
            const view = useWorkflowLibraryView(true);
            return { ...view, editor: useAccountWorkflowEditor({ read: view.accountWorkflows }) };
        });
        await waitForHomeGovernance(() => expect(library.getCurrent().libraryRows.map(row => row.key)).toEqual(['account-trigger:gone']));
        const row = library.getCurrent().libraryRows[0]!;
        expect(workflowLibraryRowTitle(row)).toBe('workflows.triggers.row.workflowUnavailable');
        if (row.openTarget.kind !== 'accountTrigger') throw new Error('Expected the retained trigger target');
        const target = row.openTarget;
        const screen = await renderAccountScreen(<></>);
        void library.getCurrent().editor.open(target, { current: null });
        // The review body mounts before its decision footer is published to the modal host.
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('actions.confirmation-review.decision-approve')).not.toBeNull());
        // Exactly one confirmation: the Action's own.
        await waitForHomeGovernance(() => expect(screen.findAllHostsByTestId('actions.confirmation-review')).toHaveLength(1));
        expect(library.getCurrent().editor.popover).toBeNull();
        expect(home.requests.filter(request => request.method === 'DELETE')).toEqual([]);
        await screen.pressByTestIdAsync('actions.confirmation-review.decision-approve');
        await waitForHomeGovernance(() => expect(rows).toHaveLength(0));
        await waitForHomeGovernance(() => expect(library.getCurrent().libraryRows).toHaveLength(0));
    });
    it.each([
        { configured: undefined, failure: undefined, current: false, offersAuthorization: false },
        { configured: false, failure: undefined, current: false, offersAuthorization: false },
        { configured: true, failure: undefined, current: false, offersAuthorization: true },
        { configured: true, failure: 'broker_credential_replaced', current: true, offersAuthorization: true },
        { configured: true, failure: 'broker_credential_withdrawn', current: true, offersAuthorization: true },
        { configured: true, failure: 'broker_credential_replaced', current: false, offersAuthorization: false },
    ] as const)('uses the Broker offer $configured and due failure $failure (current $current) for Search Console re-authorization',
    async ({ configured, failure, current, offersAuthorization }) => {
        home.answer(serverId, 'GET /v1/account/plan', {
            status: 404, body: { error: 'not_found', offers: { deploymentCredentialCustody: 'home', privateBrokerConfigured: configured } },
        });
        const set = fixture();
        serve(set);
        const [row] = rows;
        if (!row) throw new Error('Expected the existing Search Console Automation');
        rows = [AutomationDefinitionDetailSchema.parse({ ...row, assignments: [], enabled: true,
            cloudGscSchedule: { issuer: 'private_broker', siteId: 'growth-site', property: 'sc-domain:example.test',
                ...(failure ? { connectedAccountId: 'google-login', brokerPermission: {
                    permissionId: '6aa2404e-74d6-423b-a1ec-c6418a4f391d', permissionDigest: 'A'.repeat(43),
                } } : {}) },
            triggers: [{ ...row.triggers[0], enabled: true,
                schedule: { kind: 'interval', everyMs: 86_400_000, scheduleExpr: null, timezone: null } }],
        })];
        const runsRoute = '/v3/automations/runs/workflow-storage';
        if (failure) {
            const { createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
            const { AutomationRunCauseSchema } = await import('@happier-dev/protocol/automations/automationRunCause');
            const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule',
                triggerId: set.triggers[0]!.id, triggerRevision: current ? 1 : 0,
                occurredAt: 1, occurrenceKey: 'A'.repeat(43), evidence: { scheduledFor: 1 } });
            home.answer(serverId, `POST ${runsRoute}`, { body: {
                runs: [createWorkflowRunSummaryFixture({ ownerAccountId: 'account-a', state: 'failed',
                    machineId: null, workflowCustodyState: null, errorCode: failure,
                    origin: { kind: 'automation', automationId: set.automationId, cause } })],
                acceptedEnvelopesByRunId: {}, keyCensusByRunId: {},
            } });
        }
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { Platform } = await import('react-native');
        const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS');
        if (!originalPlatform) throw new Error('Expected the installed platform property');
        const serverUrl = getActiveServerSnapshot().serverUrl;
        const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl);
        if (!credentials) throw new Error('Account credential fixture required');
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
        try {
            sourceIntakeConnection = await restoreServerAccountForTest({ serverUrl, accountId: 'account-a',
                credentials, request: home.request });
            const library = await renderHook(() => {
                const view = useWorkflowLibraryView(true);
                return { ...view, editor: useAccountWorkflowEditor({ read: view.accountWorkflows }) };
            });
            await waitForHomeGovernance(() => expect(library.getCurrent().libraryRows.map(row => row.key)).toEqual([
                `account-trigger:${set.automationId}`,
            ]));
            const target = library.getCurrent().libraryRows[0]!.openTarget;
            if (target.kind !== 'accountTrigger') throw new Error('Expected the existing Search Console schedule settings');
            await act(async () => library.getCurrent().editor.open(target, { current: null }));
            const popover = library.getCurrent().editor.popover;
            if (popover === null) throw new Error('Expected the existing Search Console settings popover');
            const screen = await renderAccountScreen(popover);
            const { getAccountPlanEntry } = await import('@/sync/domains/plans/accountPlanResource');
            await waitForHomeGovernance(() => {
                expect(getAccountPlanEntry()).toMatchObject({ status: 'unavailable', privateBrokerConfigured: configured });
                const authorization = screen.findByTestId('workflows-column-trigger-search-console-broker');
                if (failure) expect(home.requestsFor(runsRoute)).not.toHaveLength(0);
                if (offersAuthorization) expect(authorization).not.toBeNull();
                else expect(authorization).toBeNull();
            });
        } finally {
            Object.defineProperty(Platform, 'OS', originalPlatform);
        }
    });
    it.each([
        ['MCP', 'turn off'], ['MCP', 'remove'], ['GitHub', 'turn off'], ['GitHub', 'remove'],
    ] as const)('says that the %s webhook is left after Account trigger %s is acknowledged', async (provider, operation) => {
        const { PresentationNoticeHost } = await import('@/components/sessions/presentation/PresentationNoticeHost');
        const { readPresentationNotices, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
        // The Home passes GitHub's own refusal on: here the sign-in may not remove the webhook.
        const homeCode = provider === 'MCP' ? 'mcp_webhook_removal_unconfirmed' : 'connected_service_credential_scope_missing';
        const warning = provider === 'MCP' ? homeCode : 'github_webhook_removal_unconfirmed';
        const set = fixture();
        const triggerId = AutomationTriggerIdSchema.parse('webhook-trigger');
        const mcpSource = { serverId: 'linear', eventName: 'issues.opened', delivery: 'webhook' as const };
        const sourceConfig = provider === 'MCP' ? mcpSource : {};
        const eventRef = provider === 'MCP' ? {
            pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
            localId: buildMcpEventContributionLocalId(mcpSource.serverId, mcpSource.eventName),
        } : { pluginId: 'happier.scm.forge.github', localId: 'automation/repository-pushed-v1' };
        const sourceInstanceId = provider === 'MCP' ? buildSep3415EventSourceInstanceIdV1(mcpSource) : 'github:repository:42';
        const webhook = createWorkflowAutomationTriggerDetailFixture(set.automationId, {
            triggerId,
            trigger: { kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId,
                sourceContractVersion: 1, sourceConfig, filter: null, displayLabel: 'Webhook event',
                maximumObservationAgeMs: null, observationTransport: {
                    kind: 'durablePush', webhookEndpointId: `wh_ep_${'A'.repeat(22)}`,
                    endpointMaterializationRef: { machineId: project.machineId, pluginId: eventRef.pluginId, materializationId: 'events' },
                    webhookRoutingSourceInstanceId: sourceInstanceId,
                },
            },
        }, 1);
        serve(WorkflowTriggerSetV1Schema.parse({ ...set, triggers: [webhook] }));
        installRow(set.automationId, { managedGithubRepositoryHookRemovalError: homeCode });

        try {
            retirePresentationNotice();
            const screen = await renderAccountScreen(<><AccountTriggersSection /><PresentationNoticeHost /></>);
            const row = `workflows-column:trigger:${set.automationId}`;
            const notice = 'current-session-presentation-notice';
            await waitForHomeGovernance(() => expect(screen.findByTestId(row)).not.toBeNull());
            expect(screen.findAllByTestId(notice)).toHaveLength(0);

            if (operation === 'turn off') {
                await act(async () => screen.findByTestId(`${row}-switch`)?.props.onValueChange(false));
                await waitForHomeGovernance(() => expect(screen.findByTestId(`${row}-switch`)?.props.value).toBe(false));
                expect(rows[0]?.triggers).toMatchObject([{ id: triggerId, enabled: false }]);
            } else {
                await screen.pressByTestIdAsync(row);
                await screen.pressByTestIdAsync('workflows-column-trigger-popover-delete');
                const approve = 'actions.confirmation-review.decision-approve';
                await waitForHomeGovernance(() => expect(screen.findHostByTestId(approve)).not.toBeNull());
                expect(screen.findAllByTestId(notice)).toHaveLength(0);
                await screen.pressByTestIdAsync(approve);
                await waitForHomeGovernance(() => expect(screen.findByTestId(row)).toBeNull());
                expect(rows).toEqual([]);
            }

            await waitForHomeGovernance(() => expect(screen.findAllByTestId(notice)).toHaveLength(1));
            const notices = readPresentationNotices();
            expect(notices).toEqual([expect.objectContaining({ code: warning, severity: 'warning' })]);
            const noticeMessage = notices[0]!.message;
            expect(screen.getTextContent()).toContain(noticeMessage);
            const { getTranslationValue } = await vi.importActual<typeof import('@/text/i18n')>('@/text/i18n');
            const englishMessage = getTranslationValue(noticeMessage, 'en') ?? noticeMessage;
            expect(englishMessage).toEqual(expect.stringMatching(provider === 'MCP' ? /\brevok\w*\b/i : /\bdelete\b/i));
            expect(englishMessage).toEqual(expect.stringMatching(provider === 'MCP' ? /\bMCP provider\b/i : /\bGitHub\b.*\bWebhooks\b/i));
        } finally {
            await act(async () => retirePresentationNotice());
        }
    });
    it('shows a saved Cloud Data View schedule and removes its whole Automation after confirmation', async () => {
        const id = 'revenue-cloud-schedule';
        const schedule = AutomationTriggerDetailSchema.parse(trigger('t1'));
        rows = [AutomationDefinitionDetailSchema.parse({
            id, name: 'Revenue by day', description: null, enabled: true, templateVersion: 1,
            workflowDefinitionId: null, scopeSessionId: null, targetType: null, existingSessionId: null,
            lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [],
            observationOnly: { kind: 'observationOnly', templateVersion: 1 },
            triggers: [schedule],
        })];
        installRow(id);
        const library = await renderHook(() => {
            const view = useWorkflowLibraryView(true);
            return { ...view, editor: useAccountWorkflowEditor({ read: view.accountWorkflows }) };
        });
        await waitForHomeGovernance(() => expect(library.getCurrent().libraryRows.map(row => row.key)).toEqual([`account-trigger:${id}`]));
        const row = library.getCurrent().libraryRows[0]!;
        expect(workflowLibraryRowTitle(row)).toBe('Revenue by day');
        const target = row.openTarget;
        if (target.kind !== 'accountTrigger') throw new Error('Expected the schedule settings target');
        await act(async () => library.getCurrent().editor.open(target, { current: null }));
        const screen = await renderAccountScreen(library.getCurrent().editor.popover ?? <></>);
        const popoverText = screen.getTextContent();
        await act(async () => screen.pressByTestId('workflows-column-trigger-popover-delete'));
        const confirm = 'actions.confirmation-review.decision-approve';
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(confirm)).not.toBeNull());
        expect(screen.findAllHostsByTestId('actions.confirmation-review')).toHaveLength(1);
        const removes = () => home.requests.filter(request => request.method === 'DELETE' && automationPath(request) === `/v3/automations/${id}`);
        expect(removes()).toEqual([]);
        await screen.pressByTestIdAsync(confirm);
        await waitForHomeGovernance(() => expect(removes()).toHaveLength(1));
        expect(mutations).toEqual([]);
        await waitForHomeGovernance(() => expect(library.getCurrent().libraryRows).toHaveLength(0));
        const scheduleLabel = formatTriggerSetSummary([schedule]);
        expect(row.triggerSummary).toContain(scheduleLabel);
        expect(row.triggerSummary).toContain(t('setupOnboarding.relayCloudTitle'));
        expect(popoverText).toContain(scheduleLabel);
    });
    it('turns a Library Workflow off from its settings through the selected trigger and closes them (Q7: no row switch)', async () => {
        const set = fixture(false, [trigger('t1'), trigger('t2', 19)]); serve(set);
        const library = await renderHook(() => {
            const view = useWorkflowLibraryView(true);
            return { ...view, editor: useAccountWorkflowEditor({ read: view.accountWorkflows }) };
        });
        await waitForHomeGovernance(() => expect(library.getCurrent().libraryCoverage).toBe('complete'));
        const row = library.getCurrent().libraryRows[0]!;
        if (!('accountTrigger' in row)) throw new Error('Expected the Account Workflow row');
        expect(row.triggerOpenTargets.map(target => target.triggerId)).toEqual(['t1', 't2']);
        await act(async () => library.getCurrent().editor.open(row.triggerOpenTargets[1]!, { current: null }));
        const popover = library.getCurrent().editor.popover;
        if (popover === null) throw new Error('Expected the Account Workflow settings editor');
        const screen = await renderAccountScreen(popover);
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-toggle');
        await waitForHomeGovernance(() => expect(writes()).toHaveLength(1));
        expect(writes()).toMatchObject([{ expectedTemplateVersion: 1, triggers: [
            { kind: 'existing', triggerId: 't1', expectedRevision: 1 },
            { kind: 'existing', triggerId: 't2', expectedRevision: 1, enabled: false },
        ] }]);
        expect(library.getCurrent().editor.popover).toBeNull();
    });
    it('enables an off set through one selected-trigger Action instead of first enabling every schedule', async () => {
        const set = { ...fixture(false, [trigger('t1'), trigger('t2', 19)]), enabled: false }; serve(set);
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column:trigger:digest:t2-switch')).not.toBeNull());
        await act(async () => screen.findByTestId('workflows-column:trigger:digest:t2-switch')?.props.onValueChange(true));
        await waitForHomeGovernance(() => expect(writes()).toHaveLength(1));
        expect(writes()).toMatchObject([{ expectedTemplateVersion: 1, enabled: true, triggers: [
            { kind: 'existing', triggerId: 't1', expectedRevision: 1, enabled: false },
            { kind: 'existing', triggerId: 't2', expectedRevision: 1, enabled: true },
        ] }]);
        expect(rows[0]!.triggers.map(value => value.enabled)).toEqual([false, true]);
    });
    it('removes only the reviewed locked schedule without converting its legacy template', async () => {
        const set = WorkflowTriggerSetV1Schema.parse({ ...fixture(true, [trigger('t1'), trigger('t2', 19)]),
            health: 'source_unavailable', target: undefined,
            legacy: { editable: false, reason: 'created_in_0_2', lockedReason: 'session_key_required' } });
        serve(WorkflowTriggerSetV1Schema.parse({ ...set, enabled: false, legacy: { ...set.legacy, lockedReason: 'review_required' } }));
        home.answer(serverId, '/v2/sessions/session-old', { status: 404, body: { error: 'session_not_found' } });
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column:trigger:digest:t2')).not.toBeNull());
        await screen.pressByTestIdAsync('workflows-column:trigger:digest:t2');
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column-trigger-popover-failure')).not.toBeNull());
        expect(writes()).toHaveLength(0);
        expect(screen.findAllByType(WebAlertModal)).toHaveLength(0);
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-delete');
        await waitForHomeGovernance(() => expect(storage.getState().workflowTriggerSetsById.digest?.triggers.map(value => value.id)).toEqual(['t1']));
        expect(mutations).toMatchObject([{ automationId: 'digest', input: { removedTriggers: [{ triggerId: 't2', expectedRevision: 1 }],
            triggers: [{ kind: 'existing', triggerId: 't1', expectedRevision: 1 }] } }]);
        expect(rows[0]?.templateCiphertext).toBe(AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED);
        expect(writes()).toHaveLength(0);
    });
    it('reviews legacy toggles before converting and keeps a cancelled change untouched', async () => {
        const set = fixture(true); serve(set);
        home.answer(serverId, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, { body: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) });
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        const toggle = screen.findByTestId('workflows-column:trigger:digest-switch');
        await act(async () => toggle?.props.onValueChange(false));
        expect(writes()).toHaveLength(0);
        expect(screen.findByType(WebAlertModal).props.config).toMatchObject({
            type: 'confirm', title: 'workflows.triggers.legacy.editNotice',
            message: 'workflows.triggers.legacy.conversionBoundary', confirmText: 'workflows.triggers.popover.turnOff',
        });
        await screen.pressByTestIdAsync('web-modal-cancel');
        await waitForHomeGovernance(() => expect(screen.findAllByType(WebAlertModal).length).toBe(0));
        expect(writes()).toHaveLength(0);
        expect(rows[0]!.triggers[0]!.enabled).toBe(true);
        expect(toggle?.props.disabled).toBe(false);
        await act(async () => toggle?.props.onValueChange(false));
        expect(writes()).toHaveLength(0);
        await screen.pressByTestIdAsync('web-modal-confirm');
        await waitForHomeGovernance(() => expect(screen.findAllByType(WebAlertModal)).toHaveLength(0));
        await waitForHomeGovernance(() => expect(writes()).toHaveLength(1));
        expect(writes()).toMatchObject([{ expectedTemplateVersion: 1, triggers: [{ kind: 'existing', triggerId: 't1', expectedRevision: 1, enabled: false }] }]);
        expect(rows[0]!.triggers[0]!.enabled).toBe(false);
    });
    it('saves schedule and prompt edits without choosing the inherited approval profile', async () => {
        const set = WorkflowTriggerSetV1Schema.parse({ ...fixture(false, [trigger('t1'), trigger('t2', 19)]),
            context: { executionTarget: { kind: 'session' }, approvalProfileId: null } });
        serve(set);
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        const row = 'workflows-column:trigger:digest:t2';
        const submit = 'workflows-column-trigger-popover-submit';
        await waitForHomeGovernance(() => expect(screen.findByTestId(row)).not.toBeNull());
        await screen.pressByTestIdAsync(row);
        const scheduleTime = screen.findAll(node => node.props.accessibilityLabel === 'workflows.triggers.popover.at'
            && node.props.value === '19:00')[0];
        expect(scheduleTime).toBeDefined();
        await act(async () => scheduleTime?.props.onChangeText('10:30'));
        expect(screen.findByTestId(submit)?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync(submit);
        await waitForHomeGovernance(() => expect(storage.getState().workflowTriggerSetsById.digest?.revision,
            screen.findByTestId('workflows-column-trigger-popover-failure')?.props.children).toBe(2));
        await screen.pressByTestIdAsync(row);
        await act(async () => screen.changeTextByTestId('workflows-column-trigger-popover-prompt', 'Renamed digest'));
        await screen.pressByTestIdAsync(submit);
        await waitForHomeGovernance(() => expect(storage.getState().workflowTriggerSetsById.digest?.revision).toBe(3));
        expect(writes()).toHaveLength(2);
        for (const write of writes()) {
            expect(writtenContext(write)).toHaveProperty('approvalProfileId', null);
            expect(writtenContext(write)).not.toHaveProperty('approvalProfileChosen');
        }
    });

    it('shows the webhook enrollment refusal after committing an Account trigger switch', async () => {
        const set = fixture();
        const triggerId = AutomationTriggerIdSchema.parse('webhook-trigger');
        const sourceConfig = { serverId: 'linear', eventName: 'issues.opened', delivery: 'webhook' as const };
        const eventRef = { pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
            localId: buildMcpEventContributionLocalId(sourceConfig.serverId, sourceConfig.eventName) };
        const sourceInstanceId = buildSep3415EventSourceInstanceIdV1(sourceConfig);
        const webhook = createWorkflowAutomationTriggerDetailFixture(set.automationId, {
            triggerId,
            trigger: { kind: 'pluginEvent', enabled: false, eventRef, sourceInstanceId, sourceConfig,
                sourceContractVersion: 1, filter: null, displayLabel: 'Webhook event', maximumObservationAgeMs: null,
                observationTransport: {
                    kind: 'durablePush', webhookEndpointId: `wh_ep_${'A'.repeat(22)}`,
                    endpointMaterializationRef: { machineId: project.machineId, pluginId: eventRef.pluginId, materializationId: 'events' },
                    webhookRoutingSourceInstanceId: sourceInstanceId,
                },
            },
        }, 1);
        serve(WorkflowTriggerSetV1Schema.parse({ ...set, triggers: [webhook] }));
        installRow(set.automationId, { managedSep3415Webhooks: [{ triggerId,
            result: { kind: 'unavailable', code: 'mcp_sign_in_required' } }] });
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        const switchId = `workflows-column:trigger:${set.automationId}-switch`;
        await waitForHomeGovernance(() => expect(screen.findByTestId(switchId)?.props.value).toBe(false));
        await act(async () => screen.findByTestId(switchId)?.props.onValueChange(true));
        await waitForHomeGovernance(() => expect(storage.getState().workflowTriggerSetsById[set.automationId])
            .toMatchObject({ revision: 2, triggers: [{ id: triggerId, enabled: true }] }));
        expect(screen.findByType(WebAlertModal)?.props.config).toMatchObject({
            title: t('workflows.triggers.section.saveFailed'),
        });
        await screen.pressByTestIdAsync('web-modal-button-0');
        await waitForHomeGovernance(() => expect(screen.findAllByType(WebAlertModal)).toHaveLength(0));

        installRow(set.automationId);
        await act(async () => screen.findByTestId(switchId)?.props.onValueChange(false));
        await waitForHomeGovernance(() => expect(screen.findByTestId(switchId)?.props.value).toBe(false));
        await act(async () => screen.findByTestId(switchId)?.props.onValueChange(true));
        await waitForHomeGovernance(() => expect(screen.findByTestId(switchId)?.props.value).toBe(true));
        expect(writes().map(write => write.expectedTemplateVersion)).toEqual([1, 2, 3]);
        expect(screen.findAllByType(WebAlertModal)).toHaveLength(0);
    });

    it('toggles the trigger through its Action and edits Runs on through the same writer', async () => {
        answerMachine('m2');
        const set = fixture(false, [trigger('t1'), trigger('t2', 19)]); serve(set);
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column:trigger:digest:t2-switch')).not.toBeNull());
        const toggle = screen.findByTestId('workflows-column:trigger:digest:t2-switch');
        expect(toggle).not.toBeNull();
        await act(async () => toggle?.props.onValueChange(false));
        await waitForHomeGovernance(() => expect(writes()).toHaveLength(1));
        expect(writes()).toMatchObject([{ expectedTemplateVersion: 1, triggers: [
            { kind: 'existing', triggerId: 't1', expectedRevision: 1 },
            { kind: 'existing', triggerId: 't2', expectedRevision: 1, enabled: false },
        ] }]);
        // The HTTP handler records entry before the real writer publishes its receipt.
        // Open the editor only after that canonical revision is available to the row.
        await waitForHomeGovernance(() => expect(storage.getState().workflowTriggerSetsById.digest)
            .toMatchObject({ revision: 2, triggers: [{ id: 't1', revision: 1 }, { id: 't2', revision: 2, enabled: false }] }));
        await screen.pressByTestIdAsync('workflows-column:trigger:digest:t2');
        const runsOn = screen.findAllByType(TriggerRunsOnRow)[0];
        expect(runsOn).toBeDefined();
        expect(runsOn?.props.target).toEqual(project);
        expect(screen.findByTestId('workflows-column-trigger-popover-submit')?.props.disabled).toBe(false);
        await act(async () => runsOn?.props.onChange({ machineId: 'm2', directory: '/elsewhere' }));
        await act(async () => screen.changeTextByTestId('workflows-column-trigger-popover-prompt', 'Changed prompt'));
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-submit');
        await waitForHomeGovernance(() => expect(writes()).toHaveLength(2));
        expect(writes().at(-1)).toMatchObject({ expectedTemplateVersion: 2, assignments: [{ machineId: 'm2' }], triggers: [
            { kind: 'existing', triggerId: 't1', expectedRevision: 1 },
            { kind: 'existing', triggerId: 't2', expectedRevision: 2,
                trigger: { kind: 'schedule', schedule: { scheduleExpr: '0 19 * * *' } } },
        ] });
        expect(rows[0]?.triggers[0]).toMatchObject({ id: 't1', revision: 1, enabled: true });
        expect(writtenContext(writes().at(-1)!)).toMatchObject({ workspace: { directory: '/elsewhere' },
            inlineDefinition: { blocks: [{ document: { text: 'Changed prompt' } }] } });
    });

    it('keeps a failed retained-template review locked after conversion refuses a selected schedule, preserving its draft', async () => {
        // A retained Automation can have an assignment that differs from its
        // authenticated existing Session. The real conversion owner refuses
        // that conversation, before any rewrite of the retained template.
        const set = { ...fixture(true, [trigger('t1'), trigger('t2', 19)]),
            project: { machineId: 'm2', directory: '/repo' } }; serve(set);
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        await screen.pressByTestIdAsync('workflows-column:trigger:digest:t2');
        expect(writes()).toEqual([]);
        expect(screen.getTextContent()).toContain('workflows.triggers.legacy.editNotice');
        expect(screen.getTextContent()).toContain('workflows.triggers.legacy.conversionBoundary');
        expect(screen.findAll((node) => node.props.accessibilityLabel === 'workflows.triggers.popover.at'
            && node.props.value === '19:00').length).toBeGreaterThan(0);
        await act(async () => screen.changeTextByTestId('workflows-column-trigger-popover-prompt', 'Changed prompt'));
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-submit');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('workflows.triggers.legacy.changeUnavailable'));
        expect(writes()).toEqual([]);
        expect(rows[0]).toMatchObject({ templateVersion: 1, templateCiphertext: AUTOMATION_TEMPLATE_V02_EXISTING_PLAIN,
            triggers: [{ id: 't1', revision: 1 }, { id: 't2', revision: 1 }] });
        expect(screen.findByTestId('workflows-column-trigger-popover-prompt')?.props.value).toBe('Changed prompt');
        expect(screen.getTextContent()).toContain('workflows.triggers.legacy.changeUnavailable');
        expect(screen.findByTestId('workflows-column-trigger-popover-submit')?.props.disabled).toBe(true);
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-submit');
        expect(writes()).toEqual([]);
        expect(storage.getState().workflowTriggerSetsById.digest?.revision).toBe(1);
    });

    it.each([
        ['machine_offline', 'workflows.triggers.row.sourceComputerOff'],
        ['invalid_input', 'workflows.triggers.row.sourceFileMistake'],
        ['source_unavailable', 'workflows.triggers.row.sourceFileMissing'],
        ['approval_required', 'workflows.destination.repository.scheduleReview'],
    ] as const)('says why a repository schedule cannot start, and still lets it be turned off or removed: %s', async (code, reason) => {
        const { AccountTriggersReadContent } = await import('./AccountTriggersSection');
        const workflow = 'repo:.happier/workflows/nightly.yaml';
        const sets = [WorkflowTriggerSetV1Schema.parse({ ...fixture(), health: 'source_unavailable', sourceUnavailableCode: code, target: { kind: 'workflow', ref: workflow } })];
        const screen = await renderAccountScreen(<AccountTriggersReadContent first
            read={{ sets, focused: true, readCurrentSets: () => sets, healthSources: [], attachedPage: undefined,
                loadMore: () => {}, status: 'ready', retry: () => {}, acknowledge: () => {} }} />);
        await screen.pressByTestIdAsync('workflows-column:trigger:digest');
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column-trigger-popover-failure')).not.toBeNull());
        expect(screen.findByTestId('workflows-column-trigger-popover-failure')?.props.children).toContain(reason);
        expect(screen.getTextContent()).not.toContain('workflows.triggers.legacy.changeUnavailable');
        expect(screen.findByTestId('workflows-column-trigger-popover-submit')).toBeNull();
        expect(screen.findByTestId('workflows-column-trigger-popover-toggle')).not.toBeNull();
        expect(screen.findByTestId('workflows-column-trigger-popover-delete')).not.toBeNull();
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-open-file');
        expect(routerPush.mock.lastCall?.[0]).toEqual({
            pathname: '/workflows/new',
            params: { serverId, machineId: project.machineId, rootPath: project.directory, workflow },
        });
        expect(writes()).toEqual([]);
    });

    it('keeps a manual legacy row manual when its prompt is edited', async () => {
        const set = fixture(true, []); serve(set);
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        await screen.pressByTestIdAsync('workflows-column:trigger:digest');
        expect(screen.findByTestId('workflows-column-trigger-popover-run-now')).not.toBeNull();
        await act(async () => screen.changeTextByTestId('workflows-column-trigger-popover-prompt', 'Manual edit'));
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-submit');
        await waitForHomeGovernance(() => expect(writes()).toHaveLength(1));
        expect(writes()).toHaveLength(1);
        expect(writes()[0]!.triggers).toEqual([]);
        expect(writes()[0]!.removedTriggers).toEqual([]);
    });
    it.each([true, false])('offers Run now for a manual Workflow only while it is on (on: %s)', async enabled => {
        serve({ ...fixture(true, []), enabled });
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column:trigger:digest')).not.toBeNull());
        await screen.pressByTestIdAsync('workflows-column:trigger:digest');
        expect(screen.findByTestId('workflows-column-trigger-popover-run-now')?.props.disabled).toBe(!enabled);
    });
    it('deletes a manual set with no triggers through whole-set removal and refreshes', async () => {
        const set = fixture(false, []); serve(set);
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column:trigger:digest')).not.toBeNull());
        await screen.pressByTestIdAsync('workflows-column:trigger:digest');
        const remove = screen.findByTestId('workflows-column-trigger-popover-delete');
        expect(remove).not.toBeNull();
        expect(screen.getTextContent()).toContain('workflows.page.deleteWorkflow');
        const listsBefore = listRequests().length;
        // The real Action waits for the person's confirmation before its press settles.
        await act(async () => screen.pressByTestId('workflows-column-trigger-popover-delete'));
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('actions.confirmation-review.decision-approve')).not.toBeNull());
        expect(home.requests.filter(request => request.method === 'DELETE')).toEqual([]);
        await screen.pressByTestIdAsync('actions.confirmation-review.decision-approve');
        await waitForHomeGovernance(() => {
            expect(rows).toEqual([]);
            expect(storage.getState().workflowTriggerSetsById.digest).toBeUndefined();
            expect(listRequests().length).toBeGreaterThan(listsBefore);
        });
    });
    it('opens and saves the pressed schedule when two triggers write into the same Session', async () => {
        const { ScheduledWorkflowRows } = await import('./ScheduledWorkflowSection');
        const { projectScheduledWorkflowRows } = await import('./scheduledWorkflowRows');
        const sessionId = 'session-1';
        const set = { ...fixture(false, [trigger('t1'), trigger('t2', 19)]),
            destinations: { targetSessionIds: [sessionId], usesOriginSession: false, unresolvedWorkflowRefs: [], leaves: [] } };
        serve(set);
        const scheduled = await renderAccountScreen(<ScheduledWorkflowRows sessionId={sessionId}
            read={{ available: true, rows: projectScheduledWorkflowRows([set], sessionId), status: 'ready', retry: () => {}, serverId }} />);
        await scheduled.pressByTestIdAsync('scheduled-workflow:digest:t2');
        const destination = routerPush.mock.lastCall?.[0];
        expect(destination).toEqual({ pathname: '/workflows', params: { serverId, trigger: 'digest', triggerId: 't2' } });
        routeState.params = destination?.params ?? {};
        await scheduled.unmount();

        const editor = await renderAccountScreen(<LinkedAccountTriggers />);
        await waitForHomeGovernance(() => expect(editor.findAllByType(TriggerPopover)[0]?.props.initial?.when)
            .toMatchObject({ kind: 'schedule', expression: '0 19 * * *' }));
        const time = (value: string) => editor.findByProps({ accessibilityLabel: 'workflows.triggers.popover.at', value });
        await act(async () => time('19:00').props.onChangeText('20:30'));
        await act(async () => time('20:30').props.onBlur());
        await editor.pressByTestIdAsync('workflows-column-trigger-popover-submit');
        await waitForHomeGovernance(() => expect(writes()).toHaveLength(1));
        expect(rows[0]?.triggers).toMatchObject([
            { id: 't1', revision: 1, schedule: { scheduleExpr: '0 9 * * *' } },
            { id: 't2', revision: 2, schedule: { scheduleExpr: '30 20 * * *' } },
        ]);
    });

    it('reports the same unavailable trigger from a stale schedule row and its saved link', async () => {
        const { ScheduledWorkflowRows } = await import('./ScheduledWorkflowSection');
        const { projectScheduledWorkflowRows } = await import('./scheduledWorkflowRows');
        const sessionId = 'session-1';
        const set = { ...fixture(), destinations: { targetSessionIds: [sessionId], usesOriginSession: false,
            unresolvedWorkflowRefs: [], leaves: [] } };
        serve(set);
        const scheduled = await renderAccountScreen(<ScheduledWorkflowRows sessionId={sessionId}
            read={{ available: true, rows: projectScheduledWorkflowRows([set], sessionId), status: 'ready', retry: () => {}, serverId }} />);
        rows = [];
        home.answer(serverId, 'GET /v3/automations/digest', { status: 404, body: { error: 'not_found' } });
        await scheduled.pressByTestIdAsync('scheduled-workflow:digest:t1');
        const destination = routerPush.mock.lastCall?.[0];
        expect(destination).toEqual({ pathname: '/workflows', params: { serverId, trigger: 'digest', triggerId: 't1' } });
        await scheduled.unmount();
        routeState.params = destination?.params ?? {};
        const editor = await renderAccountScreen(<LinkedAccountTriggers />);
        await waitForHomeGovernance(() => expect(editor.findAllByType(WebAlertModal)).toHaveLength(1));
        expect(editor.getTextContent()).toContain(t('workflows.triggers.legacy.notAvailable'));
        expect(editor.findByTestId('workflows-column-trigger-popover-submit')).toBeNull();
        expect(writes()).toHaveLength(0);
    });

    it('says an addressed schedule is unavailable when only its sibling remains', async () => {
        serve(fixture(false, [trigger('t1')]));
        routeState.params = { serverId, trigger: 'digest', triggerId: 'removed' };
        const editor = await renderAccountScreen(<LinkedAccountTriggers />);
        await waitForHomeGovernance(() => expect(editor.getTextContent()).toContain(t('workflows.triggers.legacy.notAvailable')));
        expect(editor.findByTestId('workflows-column-trigger-popover-submit')).toBeNull();
        expect(writes()).toHaveLength(0);
    });

    it('opens an addressed legacy trigger only through the Library host and retains edits across refreshes', async () => {
        const set = fixture(true); serve(set);
        routeState.params = { serverId, trigger: 'digest' };
        const screen = await renderAccountScreen(<LinkedAccountTriggers />);
        await waitForHomeGovernance(() => expect(screen.findAllHostsByTestId('workflows-column:trigger:digest')).toHaveLength(2));
        expect(screen.findAllByType(TriggerPopover)).toHaveLength(1);
        expect(screen.findByTestId('workflows-column-trigger-popover-prompt')).not.toBeNull();
        expect(writes()).toHaveLength(0);
        await act(async () => screen.changeTextByTestId('workflows-column-trigger-popover-prompt', 'My draft'));
        await act(async () => storage.getState().upsertWorkflowTriggerSet({ queryKey: 'account_inline', set: { ...set, revision: 3 } }));
        rows = rows.map(value => ({ ...value, templateVersion: 3 }));
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-submit');
        expect(writes()).toEqual([]);
        expect(rows[0]!.templateVersion).toBe(3);
        expect(screen.findByTestId('workflows-column-trigger-popover-prompt')?.props.value).toBe('My draft');
    });
    it('saves a manual Automation as a workflow without fabricating a trigger identity', async () => {
        const set = fixture(true, []); serve(set);
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        await screen.pressByTestIdAsync('workflows-column:trigger:digest');
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-save-as-workflow');
        expect(writes()).toHaveLength(0);
        const { readTriggerWorkflowSeed, retargetTriggerToWorkflow } = await import('./triggerWorkflowSeed');
        const seedId = routerPush.mock.calls[0]?.[0]?.params.triggerWorkflowSeedId;
        const seed = readTriggerWorkflowSeed(seedId);
        expect(seed?.retarget).not.toHaveProperty('triggerId');
        expect(seed?.retarget.savedTarget).toEqual(set.target);
        if (!seed) throw new Error('expected a reviewed draft seed');
        const definitionId = '11111111-1111-4111-8111-111111111111';
        await home.artifacts(serverId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({ id: definitionId,
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent(WorkflowDefinitionArtifactHeaderV1Schema.parse({ kind: 'workflow-definition.v1', definitionId,
                revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Saved copy' } })),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(WorkflowDefinitionArtifactBodyV1Schema.parse({
                kind: 'workflow-definition.v1', definition: seed.definition,
            })) }),
        }) });
        let retarget!: ReturnType<typeof retargetTriggerToWorkflow>;
        await act(async () => { retarget = retargetTriggerToWorkflow(seed.retarget, '11111111-1111-4111-8111-111111111111'); });
        await act(async () => { await retarget; });
        expect(writes()[0]).toMatchObject({ expectedTemplateVersion: 1,
            workflowDefinitionId: '11111111-1111-4111-8111-111111111111', triggers: [], removedTriggers: [] });
    });

    it('warms database audience on Link open without commit-cycle delay and keeps unaffected trigger rows memoized', async () => {
        const { SubjectTriggersSection, SubjectTriggersSectionContent } = await import('./SubjectTriggersSection');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
        const { ResourceLinkWorkflowSheet } = await import('./ResourceLinkWorkflowSheet');
        const { createDeploymentEnvironmentDetailV1 } = await import('@happier-dev/deployments/testing/v1');
        const { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } = await import('@happier-dev/deployment-protocol/v1');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { ProjectSourcesReadOutputV1Schema } = await import('@happier-dev/protocol/projects/sources/projectSourceV1');
        const { SelectionList } = await import('@/components/ui/selectionList');
        const detail = createDeploymentEnvironmentDetailV1();
        const { id: environmentId, projectSourceId } = detail.environment;
        const contentArtifactId = detail.environment.contentArtifactId!;
        const account = await captureLazyActionAccountContext(serverId);
        await account.createArtifactDocument({ artifactId: contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: detail.content.name }, body: JSON.stringify(detail.content) });
        const environmentPath = `/v1/deployments/environments/${environmentId}`;
        const sourcePath = `/v1/projects/sources/${projectSourceId}`;
        home.answer(serverId, `GET ${environmentPath}`, { body: { ok: true, environment: { ...detail.environment, serverId },
            targetLinks: detail.targetLinks.map(row => row.targetLink) } });
        home.answer(serverId, `GET ${sourcePath}`, { body: ProjectSourcesReadOutputV1Schema.parse({ ok: true, canManage: true, source: {
            id: projectSourceId, name: 'Workbench Source', revision: 1, createdByAccountId: 'account-a',
            owner: { kind: 'account', accountId: 'account-a' },
            audience: [{ principal: { kind: 'team', teamId: 'db-audience' }, level: 'view' }],
        } }) });
        home.answer(serverId, 'POST /v3/automations/query', { body: AutomationDefinitionListResponseSchema.parse({
            automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0,
        }) });
        const requestsTo = (path: string) => home.requests.filter(request => request.path.split('?')[0] === path);
        const screen = await renderAccountScreen(<PluginSurfaceFocusEligibilityProvider active><ListPresentationProvider value="page">
            <SubjectTriggersSection
                subject={{ kind: 'database', serverId, target: { kind: 'environment', environmentId, service: 'postgres' } }}
                machineId={project.machineId} accountLifetime={account.accountLifetime} subjectName="Main DB" />
        </ListPresentationProvider></PluginSurfaceFocusEligibilityProvider>);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('subject-triggers-link')).not.toBeNull());
            expect(requestsTo(environmentPath)).toEqual([]);
            // Opening Link warms database environment + project source immediately while the user is still picking a workflow.
            await screen.pressByTestIdAsync('subject-triggers-link');
            expect(screen.findAllByType(SelectionList).some(list => list.props.testID === 'resource-link-pick')).toBe(true);
            await waitForHomeGovernance(() => expect(requestsTo(sourcePath)).toHaveLength(1));
            expect(requestsTo(environmentPath)).toHaveLength(1);
            // Also assert SubjectTriggersSectionContent calls setLinkOpen(true) synchronously before post-commit effects.
            const contentSetOpen = vi.fn();
            const sampleRows = Array.from({ length: 4 }, (_, index) => ({
                automationId: `auto-${index}`, triggerId: AutomationTriggerIdSchema.parse(`t-${index}`), title: `Schedule ${index}`, subtitle: `Workflow ${index}`,
                glyph: 'clock' as const, off: false, yours: true, readOnly: false,
            }));
            const workflowEditedByMod = await import('../run/workflowEditedBy');
            const editedSpy = vi.spyOn(workflowEditedByMod, 'resolveEditedByLabel');
            const stableEditorCallbacks = {
                open: vi.fn(), add: vi.fn(), remove: vi.fn(), toggle: vi.fn(), changeInputs: vi.fn(), withdraw: vi.fn(), popover: null,
                resolveWorkflowTitle: () => 'Workflow', isWorkflowTitlePending: () => false,
            };
            try {
                const buildAutomations = (pendingSet: ReadonlySet<string>) => ({
                    accountLifetime: account.accountLifetime,
                    read: {
                        sets: [], focused: true, healthSources: [], attachedPage: undefined, status: 'ready',
                        loadMore: () => {}, retry: () => {}, acknowledge: () => {}, readCurrentSets: () => [],
                    },
                    editor: { ...stableEditorCallbacks, pending: pendingSet },
                    selectedRows: sampleRows, rows: sampleRows, also: [], skippedNotSharedCount: 0,
                    setLinkOpen: contentSetOpen,
                    deferredLink: {
                        subject: { kind: 'environment', serverId, environmentId }, serverId, binding: account.accountLifetime,
                        accountLifetime: account.accountLifetime, demanded: true, catalogDemanded: false,
                        actionCatalog: { specs: [], pluginIdsOff: [], phase: 'idle', computerUnreachable: false, machineId: null, sessionId: null, serverId, retry: () => {} },
                        eventCatalog: { events: [], status: 'idle', readSelectedEvent: () => ({ option: null, failure: null }), retry: () => {} },
                        editor: { ...stableEditorCallbacks, pending: pendingSet },
                        setOpen: contentSetOpen,
                    },
                } satisfies React.ComponentProps<typeof SubjectTriggersSectionContent>['automations']);
                const initialPending = new Set<string>();
                const contentScreen = await renderAccountScreen(<PluginSurfaceFocusEligibilityProvider active>
                    <SubjectTriggersSectionContent subject={{ kind: 'environment', serverId, environmentId }} subjectName="Production"
                        automations={buildAutomations(initialPending)} />
                </PluginSurfaceFocusEligibilityProvider>);
                try {
                    const sheet = contentScreen.findAllByType(ResourceLinkWorkflowSheet);
                    expect(sheet).toHaveLength(0);
                    editedSpy.mockClear();
                    const nextPending = new Set<string>(['auto-0']);
                    await contentScreen.update(<PluginSurfaceFocusEligibilityProvider active>
                        <SubjectTriggersSectionContent subject={{ kind: 'environment', serverId, environmentId }} subjectName="Production"
                            automations={buildAutomations(nextPending)} />
                    </PluginSurfaceFocusEligibilityProvider>);
                    expect(editedSpy).toHaveBeenCalledTimes(1);
                    // Opening Link updates catalogDemanded synchronously on commit 1 without a post-commit effect delay.
                    const firstDeferredCatalogStates: boolean[] = [];
                    function DeferredHarness() {
                        const [linkOpen, setLinkOpen] = React.useState(false);
                        const automations = buildAutomations(initialPending);
                        return <SubjectTriggersSectionContent subject={{ kind: 'environment', serverId, environmentId }} subjectName="Production"
                            automations={{
                                ...automations,
                                setLinkOpen,
                                deferredLink: {
                                    ...automations.deferredLink,
                                    catalogDemanded: linkOpen,
                                    setOpen: setLinkOpen,
                                    get actionCatalog() {
                                        firstDeferredCatalogStates.push(linkOpen);
                                        return automations.deferredLink.actionCatalog;
                                    },
                                },
                            }} />;
                    }
                    const syncScreen = await renderAccountScreen(<PluginSurfaceFocusEligibilityProvider active><DeferredHarness /></PluginSurfaceFocusEligibilityProvider>);
                    try {
                        firstDeferredCatalogStates.length = 0;
                        await act(async () => { syncScreen.findByTestId('subject-triggers-link')!.props.onPress(); });
                        expect(firstDeferredCatalogStates[0]).toBe(true);
                    } finally { await syncScreen.unmount(); }
                } finally { await contentScreen.unmount(); }
                // AccountTriggersReadContent also preserves React.memo on unaffected rows when pending changes for 1 row.
                const { AccountTriggersReadContent } = await import('./AccountTriggersSection');
                const sets = sampleRows.map((row) => ({ ...fixture(false, [trigger(row.triggerId)]), automationId: row.automationId }));
                home.answer(serverId, 'POST /v3/automations/query', { body: AutomationDefinitionListResponseSchema.parse({
                    automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0,
                }) });
                const readContent = await renderAccountScreen(<AccountTriggersReadContent first accountLifetime={account.accountLifetime}
                    read={{ sets, focused: true, readCurrentSets: () => sets, healthSources: [], attachedPage: undefined,
                        loadMore: () => {}, status: 'ready', retry: () => {}, acknowledge: () => {} }} />);
                try {
                    editedSpy.mockClear();
                    const switchNode = readContent.findByTestId('workflows-column:trigger:auto-0-switch')!;
                    const toggleDeferred = createDeferred<void>();
                    home.answer(serverId, 'GET /v3/automations/auto-0', { select: async () => { await toggleDeferred.promise; return { status: 404, body: { error: 'not_found' } }; } });
                    await act(async () => { switchNode.props.onValueChange(false); });
                    expect(editedSpy).toHaveBeenCalledTimes(1);
                    toggleDeferred.resolve();
                } finally { await readContent.unmount(); }
            } finally {
                editedSpy.mockRestore();
            }
        } finally { await screen.unmount(); account.dispose(); }
    });
});

const { showBoardDigestSheet } = await import('@/components/boards/digest/BoardDigestSheet');
const { buildBoardDigestWrite } = await import('@/components/boards/digest/boardDigestRecord');
const { addWorkflowTrigger: addTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');

describe('Board digest sheet over the Account trigger owner', () => {
    beforeAll(() => { homeServerIdentityId = 'srv_account_triggers'; });
    afterAll(() => { homeServerIdentityId = undefined; });
    beforeEach(() => { home.answer(serverId, '/v1/account/encryption', { body: { mode: 'plain', updatedAt: 1 } }); });
    type DigestWidgets = Parameters<typeof showBoardDigestSheet>[0]['widgets'];
    const widgets: DigestWidgets = [
        { id: 'mrr', title: 'MRR', reach: 'sends' },
        { id: 'teams', title: 'Largest teams', reach: 'text' },
        { id: 'status', title: 'Status page', reach: 'unsendable' },
    ];
    const renderSignedIn = async () => {
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { fetchAccountEncryptionMode, invalidateAccountEncryptionModeCache } = await import('@/sync/api/account/apiAccountEncryptionMode');
        invalidateAccountEncryptionModeCache();
        const credentials = await TokenStorage.getCredentialsForServerUrl(getActiveServerSnapshot().serverUrl);
        if (!credentials) throw new Error('Expected the signed-in Account');
        // The sheet opens with the Account's answered mode, as on a Board that is already in use.
        await fetchAccountEncryptionMode(credentials);
        return renderScreen(<React.Fragment />, { wrapper: ({ children }: React.PropsWithChildren) =>
            <InjectedAuthProvider credentials={credentials}><AccountModalHost>{children}</AccountModalHost></InjectedAuthProvider> });
    };
    // The Board menu opens the sheet on a press, after ModalProvider has registered in its own effect.
    const openSheet = async (list: DigestWidgets) => {
        const screen = await renderSignedIn();
        await act(async () => { showBoardDigestSheet({ boardId: 'board-1', boardName: 'Business', widgets: list }); });
        return screen;
    };
    const checked = (screen: Awaited<ReturnType<typeof openSheet>>, testID: string) => {
        const node = screen.findByTestId(testID);
        return node?.props.accessibilityState?.checked ?? node?.props.accessibilityChecked;
    };
    const savedDigestRecipe = (automationId: string) => {
        const recipe = rows.find(row => row.id === automationId)?.executionRecipe;
        if (recipe?.v !== 2 || recipe.workflow.t !== 'plain') throw new Error('Expected a plain saved digest');
        return AutomationStoredWorkflowDefinitionV2Schema.parse(recipe.workflow.v);
    };
    const savedDigestInput = (automationId: string) => {
        const step = savedDigestRecipe(automationId).inlineDefinition?.blocks[0];
        if (step?.kind !== 'action') throw new Error('Expected the digest Action step');
        return Object.fromEntries(Object.entries(step.input).map(([key, binding]) => [key, binding.kind === 'literal' ? binding.value : binding]));
    };
    const schedule = { kind: 'schedule' as const, schedule: { repeat: 'weekly' as const, hour: 9, minute: 0, day: 1 },
        expression: '0 9 * * 1', timezone: 'UTC' };

    it('quotes the selected data widgets and forgets the price when widgets or computer change', async () => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { formatUsageCost } = await import('@/utils/format/usageNumbers');
        const execute = vi.fn((_input: unknown) => ({ kind: 'estimate', estimate: { kind: 'upper_bound', amountUsd: 1.25 } }));
        await answerExternalActionAccountForHome(home, serverId, { machineId: project.machineId,
            actionId: 'reports.board.digest', tokenEpoch: 0, execute });
        const screen = await openSheet([{ ...widgets[0]!, canEstimate: true }, ...widgets.slice(1)]);
        const row = 'board-digest.query-estimate';
        const price = t('workflows.triggers.editor.queryEstimateUpperBound', { amount: formatUsageCost(1.25, 'USD') });
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId(row)?.props.disabled).toBe(true));
            expect(screen.getTextContent()).toContain(t('workflows.triggers.editor.queryEstimateUnavailable'));
            await act(async () => screen.findByType(TriggerRunsOnRow).props.onChange(project));
            expect(execute).not.toHaveBeenCalled();
            await screen.pressByTestIdAsync(row);
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(price));
            expect(execute.mock.calls[0]?.[0]).toEqual({
                boardId: 'board-1', machineId: project.machineId, pricing: { kind: 'estimate' }, widgets: [{ widgetId: 'mrr' }],
            });
            await screen.pressByTestIdAsync('board-digest.widget.teams');
            expect(screen.getTextContent()).not.toContain(price);
            await screen.pressByTestIdAsync(row);
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(price));
            expect(execute.mock.calls[1]?.[0]).toMatchObject({ widgets: [{ widgetId: 'mrr' }, { widgetId: 'teams' }] });
            await act(async () => screen.findByType(TriggerRunsOnRow).props.onChange({ ...project, machineId: 'another-machine' }));
            expect(screen.getTextContent()).not.toContain(price);
            await screen.pressByTestIdAsync('board-digest.widget.mrr');
            expect(screen.findByTestId(row)).toBeNull();
            expect(rows).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it.each(['body', 'alwaysAtEnd', 'onRunFailure', 'child', 'runtime input', 'child first read failure', 'child refresh failure', 'downstream anomaly seasonality'] as const)(
        'estimates a saved query from an ordinary Workflow schedule (%s)', async location => {
            const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
            const { ACTION_INVOKE_ACTION_ID_V1, WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } = await import('@happier-dev/protocol/actions/actionIds');
            const { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIdsDatabaseV1');
            const { formatQualifiedPluginActionId, parseQualifiedPluginActionId } = await import('@happier-dev/protocol/plugins/actions/qualifiedActionId');
            const { buildQualifiedPluginContributionKey } = await import('@happier-dev/protocol/plugins/contribution-identity');
            const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
            const { createWorkflowDefinition, updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
            const { formatUsageCost } = await import('@/utils/format/usageNumbers');
            const { ActionInvokeInputSchema } = await import('@happier-dev/protocol/actions/actionInvokeInput');
            const { AnalyticsViewSeriesInputV1Schema, DatabaseStatementReadSavedQueryInputV1Schema } = await import('@happier-dev/database-protocol/v1');
            const isSeries = location === 'downstream anomaly seasonality';
            const seriesReads: Array<ReturnType<typeof AnalyticsViewSeriesInputV1Schema.parse>> = [];
            const pendingQuote = createDeferred<void>();
            const execute = vi.fn(async (raw: unknown) => {
                const { input } = ActionInvokeInputSchema.parse(raw);
                if (isSeries) {
                    const series = AnalyticsViewSeriesInputV1Schema.parse(input);
                    expect(series.pricing).toEqual({ kind: 'estimate' });
                    seriesReads.push(series);
                    const requestNo = seriesReads.length;
                    if (requestNo === 2) await pendingQuote.promise;
                    return { kind: 'source-estimate', cost: {
                        estimatedUsd: requestNo === 1 ? 0.75 : requestNo === 2 ? 1.25 : 2,
                        estimatedBytesAccuracy: 'upper_bound',
                    } };
                }
                const query = DatabaseStatementReadSavedQueryInputV1Schema.parse(input);
                expect(query.pricing).toEqual({ kind: 'estimate' });
                return { ok: true, operation: 'statement.run', results: [],
                    cost: { estimatedUsd: ({ 1: 0.75, 2: 1.25, 3: 2 } as Record<number, number>)[query.savedQuery.revision], estimatedBytesAccuracy: 'upper_bound' } };
            });
            await answerExternalActionAccountForHome(home, serverId, { machineId: project.machineId,
                actionId: ACTION_INVOKE_ACTION_ID_V1, tokenEpoch: 0, requesterInvocation: 'optional',
                execute: (input, context) => execute(context.invocation?.selectedActionInput?.input ?? input) });
            const { installSessionActionRpcBoundary } = await import('@/dev/testkit/harness/sessionActionRpcBoundary');
            const { PluginProjectionV2Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
            const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
            const identity = isSeries ? WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 : parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1)!;
            const sourceCustody = { kind: 'bundled_first_party' as const,
                packagedRuntime: { kind: 'cli_version_root' as const, versionRootId: 'database-build' } };
            const executionOrigin = { serverIdentityId: homeServerIdentityId!, sourceRef: {
                machineId: project.machineId, pluginId: identity.pluginId, sourceCustody,
            } };
            const installedPackagesById = { [identity.pluginId]: {
                id: identity.pluginId, displayName: 'Database Workbench', version: '1.0.0', enabled: true,
                source: { kind: 'bundled' as const, locator: identity.pluginId }, occurrenceId: 'database-install',
                executionOrigin, sourceCustody, declaresContributionPoints: false,
            } };
            const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, installedPackagesById,
                actionsById: { [buildQualifiedPluginContributionKey(identity)]: {
                    id: identity.localId, pluginId: identity.pluginId, title: 'Run a saved query',
                    scopes: ['global'], surfaces: ['ui', 'plugin'], execution: { target: 'daemon' },
                    dangerLevel: 'safe', readOnly: true, available: true, occurrenceId: 'database-install', executionOrigin,
                    authorization: { generation: { targetGeneration: 'database-install', desiredGeneration: 'database-install', appliedGeneration: 'database-install' },
                        resourceSelections: [], scopedGrants: [], serviceAvailability: [], operatingSystemAuthorization: [] },
                } } });
            const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
            const { readPluginUiContributionOrigin, unionPluginUiProjections } = await import('@/sync/domains/plugins/ui/projectionUnion');
            const { EMPTY_PLUGIN_UI_PROJECTION, createPluginUiProjectedActionResolver } = await import('@/sync/domains/plugins/ui/projection');
            const union = unionPluginUiProjections([{ machineId: project.machineId, serverId, serverIdentityId: homeServerIdentityId!,
                selectableExecutionOrigins: [executionOrigin], phase: 'current', interactionEnabled: true,
                projection: { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1, actionsById: projection.actionsById, installedPackagesById } }],
            new Map([[identity.pluginId, executionOrigin]]));
            const resolve = createPluginUiProjectedActionResolver(union.pluginUiProjection?.actionsById);
            expect(readPluginUiContributionOrigin(resolve(identity)!)).toMatchObject({ machineId: project.machineId, phase: 'current', interactionEnabled: true });
            onTestFinished(publishCommittedAppShellPluginUiProjection(() => union.pluginUiProjection));
            home.answer(serverId, '/v1/auth/ping', { body: { ok: true } });
            installSessionActionRpcBoundary(request => {
                if (request.method.endsWith(`:${RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ}`)) {
                    return { ok: true, inputSchema: { type: 'object' }, outputSchema: { type: 'object' } };
                }
                if (request.method.endsWith(`:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`)) {
                    return { protocolVersion: 1, projection };
                }
                throw new Error(`Unexpected saved query fixture RPC: ${request.method}`);
            });
            type Definition = NonNullable<React.ComponentProps<typeof WorkflowTriggerSection>['definition']>;
            const savedQuery = (revision: number) => ({ ownerAccountId: 'account-a', rowId: 'weekly-orders', revision });
            const query = (revision: number): Definition['blocks'][number] => ({
                kind: 'action', id: 'query', actionId: DATABASE_STATEMENT_RUN_ACTION_ID_V1,
                input: { operation: { kind: 'literal', value: 'statement.run' }, mode: { kind: 'literal', value: 'read' },
                    parameters: { kind: 'literal', value: [] },
                    savedQuery: location === 'runtime input'
                        ? { kind: 'result', producer: { blockId: 'pick-query', scope: { kind: 'current' } }, path: [] }
                        : { kind: 'literal', value: savedQuery(revision) } },
            });
            const definitionId = '12000000-0000-4000-8000-000000000001';
            const child = (revision: number) => ({ version: 1, blocks: [query(revision)] });
            const metadata = { title: 'Read weekly orders' };
            const childFailure = location === 'child first read failure' || location === 'child refresh failure';
            const created = location === 'child' || childFailure ? await createWorkflowDefinition({
                definitionId, definition: child(1), metadata,
            }) : null;
            const definition: Definition = {
                defaults: {},
                blocks: location === 'body' || location === 'runtime input' ? [query(1)]
                    : created ? [
                        ...(location === 'child refresh failure' ? [{ ...query(3), id: 'root-query', name: 'Root query' } as const] : []),
                        { kind: 'workflow', id: 'child', workflowRef: definitionId, input: {} },
                    ] : [],
                ...(location === 'alwaysAtEnd' || location === 'onRunFailure' ? { [location]: [query(1)] } : {}),
            };
            function Editor({ published = definition }: Readonly<{ published?: Definition }>) {
                const [draft, setDraft] = React.useState<React.ComponentProps<typeof WorkflowTriggerSection>['draft']>(
                    { adds: [], updates: {}, removes: [] });
                return <WorkflowTriggerSection testIDPrefix="query-workflow" set={null} presentation="sentence"
                    draft={draft} onChangeDraft={setDraft} status="ready" onRetry={() => {}}
                    whereTarget={project} whereSummary={null} inputs={[]} definition={published} />;
            }
            const row = 'query-workflow-trigger-query-estimate';
            const open = async (published?: Definition) => {
                const screen = await renderAccountScreen(<Editor published={published} />);
                const menu = () => screen.findAllByType(DropdownMenu)
                    .find(node => node.props.testID === 'query-workflow-sentence-add-trigger-menu')!;
                await act(async () => menu().props.onOpenChange(true));
                await act(async () => menu().props.onSelect('schedule'));
                return screen;
            };
            const assertEstimate = async (revision: number, amount: number) => {
                const previousRequests = execute.mock.calls.length;
                const screen = await open();
                try {
                    await waitForHomeGovernance(() => expect(screen.findByTestId(row)?.props.disabled).toBe(false));
                    expect(execute).toHaveBeenCalledTimes(previousRequests);
                    await screen.pressByTestIdAsync(row);
                    await waitForHomeGovernance(() => expect(execute, screen.getTextContent()).toHaveBeenCalledTimes(previousRequests + 1));
                    const price = t('workflows.triggers.editor.queryEstimateUpperBound', { amount: formatUsageCost(amount, 'USD') });
                    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(price));
                    expect(execute.mock.lastCall?.[0]).toEqual({
                        action: identity,
                        expectedContributorOccurrenceId: 'database-install',
                        input: { operation: 'statement.run', mode: 'read', savedQuery: savedQuery(revision),
                            parameters: [], pricing: { kind: 'estimate' } },
                    });
                    expect(rows).toHaveLength(0);
                } finally { await screen.unmount(); }
            };
            if (isSeries) {
                const series: Definition['blocks'][number] = {
                    kind: 'action', id: 'query', actionId: formatQualifiedPluginActionId(identity),
                    input: {
                        viewRef: { kind: 'literal', value: { artifactId: 'series-view', revision: { headerVersion: 1, bodyVersion: 1 } } },
                        range: { kind: 'metric_series_range', granularity: 'day', seasonality: 'none', previewDays: 30 },
                    },
                };
                const withSeasonality = (seasonality: 'none' | 'weekday'): Definition => ({
                    defaults: {}, blocks: [series, {
                        kind: 'group', id: 'alert', body: [], onlyWhen: {
                            kind: 'anomaly', seasonality, cooldownMs: 0, minAbsoluteChange: 1, minPercentChange: 0, robustScoreThreshold: 3,
                            series: { kind: 'result', producer: { blockId: series.id, scope: { kind: 'current' } }, path: [] },
                        },
                    }],
                });
                const original = withSeasonality('none');
                const screen = await open(original);
                const price = (amount: number) => t('workflows.triggers.editor.queryEstimateUpperBound', { amount: formatUsageCost(amount, 'USD') });
                try {
                    await waitForHomeGovernance(() => expect(screen.findByTestId(row)?.props.disabled).toBe(false));
                    await screen.pressByTestIdAsync(row);
                    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(price(0.75)));

                    await screen.update(<Editor published={withSeasonality('weekday')} />);
                    expect.soft(screen.getTextContent()).not.toContain(price(0.75));
                    expect(seriesReads).toHaveLength(1);
                    await screen.pressByTestIdAsync(row);
                    await waitForHomeGovernance(() => expect(seriesReads).toHaveLength(2));
                    expect(screen.findByTestId(row)?.props.disabled).toBe(true);
                    expect(seriesReads[1]!.range.from).toBeLessThan(seriesReads[0]!.range.from);

                    await screen.update(<Editor published={original} />);
                    expect.soft(screen.findByTestId(row)?.props.disabled).toBe(false);
                    await act(async () => { pendingQuote.resolve(); });
                    expect.soft(screen.getTextContent()).not.toContain(price(1.25));
                    await screen.pressByTestIdAsync(row);
                    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(price(2)));
                } finally {
                    pendingQuote.resolve();
                    await screen.unmount();
                }
                return;
            }
            if (location === 'runtime input') {
                const screen = await open();
                try {
                    expect(screen.findByTestId(row)?.props.disabled).toBe(true);
                    expect(screen.getTextContent()).toContain(t('workflows.triggers.editor.queryEstimateUnavailable'));
                    expect(execute).not.toHaveBeenCalled();
                } finally { await screen.unmount(); }
                return;
            }
            if (childFailure && created) {
                const artifactPath = `/v1/artifacts/${definitionId}`;
                const artifacts = home.artifacts(serverId);
                const response = createDeferred<void>();
                const readStarted = vi.fn();
                let refusing = true;
                const firstRead = location === 'child first read failure';
                home.answer(serverId, `GET ${artifactPath}`, { select: async (_input, request) => {
                    const stored = artifacts.read(definitionId)!;
                    if (refusing && (firstRead || stored.bodyVersion !== created.revision.bodyVersion)) {
                        readStarted();
                        await response.promise;
                        return { status: 404, body: { error: 'Artifact not found' } };
                    }
                    const result = await artifacts.handle(artifactPath, request.init)!;
                    return { status: result.status, body: await result.json() };
                } });
                const screen = await open();
                const retry = `${row}-child-retry`;
                const childRow = firstRead ? row : `${row}:${JSON.stringify([definitionId, 'query'])}`;
                const rootPrice = t('workflows.triggers.editor.queryEstimateUpperBound', { amount: formatUsageCost(2, 'USD') });
                const oldPrice = t('workflows.triggers.editor.queryEstimateUpperBound', { amount: formatUsageCost(0.75, 'USD') });
                try {
                    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
                    if (!firstRead) {
                        await waitForHomeGovernance(() => expect(screen.findByTestId(childRow)?.props.disabled).toBe(false));
                        await screen.pressByTestIdAsync(childRow);
                        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(oldPrice));
                        await screen.pressByTestIdAsync(`${row}:root-query`);
                        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(rootPrice));
                        await updateWorkflowDefinition({ definitionId, expectedRevision: created.revision, definition: child(2), metadata });
                        await act(async () => { publishHomeAccountChange(serverId, [definitionId], {
                            changeKinds: ['artifact'],
                        }); });
                    }
                    await waitForHomeGovernance(() => expect(readStarted).toHaveBeenCalled());
                    expect(screen.findByTestId(retry)).toBeNull();
                    if (firstRead) expect(screen.findByTestId(childRow)).toBeNull();
                    await act(async () => { response.resolve(); });
                    await waitForHomeGovernance(() => {
                        expect(Boolean(screen.findByTestId(childRow))).toBe(false);
                        expect(screen.getTextContent()).not.toContain(oldPrice);
                        expect(screen.findByTestId(retry)).not.toBeNull();
                    });
                    if (!firstRead) {
                        expect(screen.findByTestId(row)?.props.disabled).toBe(false);
                        expect(screen.getTextContent()).toContain(rootPrice);
                    }
                    expect(execute).toHaveBeenCalledTimes(firstRead ? 0 : 2);

                    refusing = false;
                    await screen.pressByTestIdAsync(retry);
                    await waitForHomeGovernance(() => expect(screen.findByTestId(childRow)?.props.disabled).toBe(false));
                    expect(screen.findByTestId(retry)).toBeNull();
                    await screen.pressByTestIdAsync(childRow);
                    const revision = firstRead ? 1 : 2;
                    await waitForHomeGovernance(() => expect(execute.mock.lastCall?.[0]).toMatchObject({
                        input: { savedQuery: savedQuery(revision), pricing: { kind: 'estimate' } },
                    }));
                    const price = t('workflows.triggers.editor.queryEstimateUpperBound', { amount: formatUsageCost(firstRead ? 0.75 : 1.25, 'USD') });
                    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(price));
                } finally {
                    response.resolve();
                    await screen.unmount();
                }
                return;
            }
            await assertEstimate(1, 0.75);
            if (created) {
                await updateWorkflowDefinition({ definitionId, expectedRevision: created.revision, definition: child(2), metadata });
                await assertEstimate(2, 1.25);
            }
        });

    it('quotes the Board widgets chosen in an ordinary Workflow schedule', async () => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const { formatUsageCost } = await import('@/utils/format/usageNumbers');
        const execute = vi.fn((_input: unknown): unknown => ({ kind: 'estimate', estimate: { kind: 'free' } }))
            .mockReturnValueOnce({ kind: 'estimate', estimate: { kind: 'upper_bound', amountUsd: 1.25 } });
        await answerExternalActionAccountForHome(home, serverId, { machineId: project.machineId,
            actionId: REPORTS_BOARD_DIGEST_ACTION_ID_V1, tokenEpoch: 0, execute });
        const selection = [{ widgetId: 'mrr', excludeFields: [['customer']] }];
        const definition = { defaults: {}, blocks: [{ kind: 'action', id: 'digest', actionId: REPORTS_BOARD_DIGEST_ACTION_ID_V1,
            input: {
                boardId: { kind: 'literal', value: 'board-1' },
                widgets: { kind: 'literal', value: selection },
                message: { kind: 'literal', value: 'Only after the run' },
            } }] } satisfies NonNullable<React.ComponentProps<typeof WorkflowTriggerSection>['definition']>;
        function Editor() {
            const [draft, setDraft] = React.useState<React.ComponentProps<typeof WorkflowTriggerSection>['draft']>(
                { adds: [], updates: {}, removes: [] });
            return <WorkflowTriggerSection testIDPrefix="board-workflow" set={null} presentation="sentence"
                draft={draft} onChangeDraft={setDraft} status="ready" onRetry={() => {}}
                whereTarget={project} whereSummary={null} inputs={[]} definition={definition} />;
        }
        const screen = await renderAccountScreen(<Editor />);
        const row = 'board-workflow-trigger-query-estimate';
        try {
            const menu = () => screen.findAllByType(DropdownMenu)
                .find(node => node.props.testID === 'board-workflow-sentence-add-trigger-menu')!;
            await act(async () => menu().props.onOpenChange(true));
            await act(async () => menu().props.onSelect('schedule'));
            expect(execute).not.toHaveBeenCalled();
            expect(screen.findByTestId(row)?.props.disabled).toBe(false);
            await screen.pressByTestIdAsync(row);
            const price = t('workflows.triggers.editor.queryEstimateUpperBound', { amount: formatUsageCost(1.25, 'USD') });
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(price));
            expect(execute.mock.calls[0]?.[0]).toEqual({
                boardId: 'board-1', machineId: project.machineId, pricing: { kind: 'estimate' }, widgets: selection,
            });
            await screen.pressByTestIdAsync(row);
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('workflows.triggers.editor.queryEstimateFree')));
            expect(rows).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it('omits the digest estimate on a Board without data widgets', async () => {
        const screen = await openSheet(widgets);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('board-digest.runs-on')).not.toBeNull());
            await act(async () => screen.findByType(TriggerRunsOnRow).props.onChange(project));
            expect(screen.findByTestId('board-digest.query-estimate')).toBeNull();
            expect(screen.findByTestId('board-digest.submit')?.props.disabled).toBe(false);
        } finally { await screen.unmount(); }
    });

    it('dismisses the draft from the sheet header without saving it', async () => {
        const screen = await openSheet(widgets);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('board-digest.submit')).not.toBeNull());
            expect(screen.getTextContent()).not.toContain(t('common.cancel'));
            await act(async () => screen.changeTextByTestId('board-digest.message.field', 'Unsent draft'));
            await screen.pressByTestIdAsync('modal-card-close');
            await waitForHomeGovernance(() => expect(screen.findByTestId('board-digest.submit')).toBeNull());
            expect(rows).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it('says above the buttons what a digest still needs, and gives the line back to the note once nothing is missing', async () => {
        const screen = await openSheet(widgets);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('board-digest.submit')).not.toBeNull());
            expect(screen.getTextContent()).toContain(t('boards.digest.needsMachine'));
            expect(screen.getTextContent()).not.toContain(t('boards.digest.note'));
            await act(async () => screen.findByType(TriggerRunsOnRow).props.onChange(project));
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('boards.digest.note')));
            expect(screen.getTextContent()).not.toContain(t('boards.digest.needsMachine'));
        } finally { await screen.unmount(); }
    });

    it('saves one digest with every chosen widget listed, names left out until chosen, then edits that same Workflow', async () => {
        const screen = await openSheet(widgets);
        await waitForHomeGovernance(() => expect(screen.findByTestId('board-digest.widget.mrr')).not.toBeNull());
        expect(checked(screen, 'board-digest.widget.mrr')).toBe(true);
        // A widget that shows text from its data starts left out; one the digest can't freeze can't be chosen.
        expect(checked(screen, 'board-digest.widget.teams')).toBe(false);
        expect(screen.findByTestId('board-digest.widget.status')?.props.disabled).toBe(true);
        await act(async () => screen.findByType(TriggerRunsOnRow).props.onChange(project));
        expect(screen.findByTestId('board-digest.message.field')?.props.placeholder).toBe('Business digest is ready.');
        // Typed and not committed: pressing Start sending still saves what the field shows.
        await act(async () => screen.changeTextByTestId('board-digest.message.field', 'Monday numbers'));
        expect(checked(screen, 'board-digest.attach-pdf')).toBe(false);
        await screen.pressByTestIdAsync('board-digest.attach-pdf');
        await screen.pressByTestIdAsync('board-digest.submit');
        await waitForHomeGovernance(() => expect(rows).toHaveLength(1));
        const saved = rows[0]!;
        expect(savedDigestRecipe(saved.id).display?.name).toBe('Business');
        // Every sendable widget is checked, and the list is still explicit: a widget added later is never sent unchosen.
        expect(savedDigestInput(saved.id)).toMatchObject({ boardId: 'board-1', message: 'Monday numbers', attachPdf: true, widgets: [{ widgetId: 'mrr' }] });
        await waitForHomeGovernance(() => expect(screen.findByTestId('board-digest.submit')).toBeNull());
        await screen.unmount();

        const reopened = await openSheet([...widgets, { id: 'signups', title: 'Signups', reach: 'sends' }]);
        await waitForHomeGovernance(() => expect(reopened.findByTestId('board-digest.widget.signups')).not.toBeNull());
        expect(checked(reopened, 'board-digest.widget.mrr')).toBe(true);
        expect(checked(reopened, 'board-digest.widget.signups')).toBe(false);
        expect(reopened.findByTestId('board-digest.message.field')?.props.value).toBe('Monday numbers');
        expect(checked(reopened, 'board-digest.attach-pdf')).toBe(true);
        await reopened.pressByTestIdAsync('board-digest.attach-pdf');
        await act(async () => reopened.changeTextByTestId('board-digest.message.field', ''));
        await reopened.pressByTestIdAsync('board-digest.widget.signups');
        await reopened.pressByTestIdAsync('board-digest.submit');
        await waitForHomeGovernance(() => expect(writes()).toHaveLength(1));
        expect(rows.map(row => row.id)).toEqual([saved.id]);
        expect(savedDigestRecipe(saved.id).display?.name).toBe('Business');
        // A cleared message leaves the Action its default line.
        expect(savedDigestInput(saved.id)).toEqual({ boardId: 'board-1', widgets: [{ widgetId: 'mrr' }, { widgetId: 'signups' }] });
        await reopened.unmount();
    });

    it('shows saved widgets that left the Board or cannot be sent, and leaves both out on save', async () => {
        const built = buildBoardDigestWrite('board-1', { when: schedule, channels: [], message: '', project, widgets: ['mrr', 'gone', 'status'], attachPdf: false, discloseToHome: false }, 'plain');
        if (!built.ready) throw new Error('Expected a digest write');
        const { write } = built;
        await addTrigger(write);
        resetTriggerSets();
        const screen = await openSheet(widgets);
        await waitForHomeGovernance(() => expect(screen.findByTestId('board-digest.removed.gone')).not.toBeNull());
        expect(checked(screen, 'board-digest.widget.status')).toBe(false);
        await screen.pressByTestIdAsync('board-digest.submit');
        await waitForHomeGovernance(() => expect(writes()).toHaveLength(1));
        expect(savedDigestInput(rows[0]!.id)).toMatchObject({ widgets: [{ widgetId: 'mrr' }] });
        await screen.unmount();
    });

    it('names missed recipients after a test from the chosen Machine and saves nothing', async () => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        // The receiving Machine's executor is the boundary; routing, admission and the requester carrier stay real.
        const execute = vi.fn((_input: unknown) => ({
            artifactId: 'digest-test', attemptedChannels: 2, deliveredChannels: 1,
            notReached: [{ channelId: 'mail-backup', reason: 'transport_failed' }],
        }));
        await answerExternalActionAccountForHome(home, serverId, { machineId: project.machineId,
            actionId: 'reports.board.digest', tokenEpoch: 0, execute });
        const screen = await openSheet(widgets);
        await waitForHomeGovernance(() => expect(screen.findByTestId('board-digest.widget.mrr')).not.toBeNull());
        await act(async () => screen.findByType(TriggerRunsOnRow).props.onChange(project));
        await act(async () => screen.changeTextByTestId('board-digest.message.field', 'Monday numbers'));
        await screen.pressByTestIdAsync('board-digest.test');
        // The sheet says what happened first, so a refusal names itself instead of a bare call count.
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('boards.digest.testSent')));
        expect(screen.getTextContent()).toContain(t('workflows.run.notReached'));
        expect(screen.getTextContent()).toContain('mail-backup');
        expect(execute).toHaveBeenCalledTimes(1);
        expect(execute.mock.calls[0]![0]).toMatchObject({ boardId: 'board-1', message: 'Monday numbers', widgets: [{ widgetId: 'mrr' }] });
        expect(rows).toHaveLength(0);
        await screen.unmount();
    });

    it.each([
        ['a lost answer stays unknown', 'plugin_notification_outcome_unknown', 'deliveryUnknown'],
        ['a webhook that stopped answering stays unknown', 'timeout', 'deliveryUnknown'],
        ['a refused PDF says why it was not reached', 'notification_attachments_unsupported', 'pdfUnsupported'],
    ] as const)('says what each destination of a partly delivered test got: %s', async (_name, reason, sentence) => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const execute = vi.fn(() => ({ artifactId: 'digest-test', attemptedChannels: 2, deliveredChannels: 1,
            reached: [{ channelId: 'mail' }], notReached: [{ channelId: 'ops-chat', reason }] }));
        await answerExternalActionAccountForHome(home, serverId, { machineId: project.machineId, actionId: 'reports.board.digest', tokenEpoch: 0, execute });
        const screen = await openSheet(widgets);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('board-digest.widget.mrr')).not.toBeNull());
            await act(async () => screen.findByType(TriggerRunsOnRow).props.onChange(project));
            await screen.pressByTestIdAsync('board-digest.test');
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('boards.digest.testSent')));
            const lines = String(screen.findByTestId('board-digest.status')?.props.children).split('\n');
            expect(lines).toEqual([t('boards.digest.testSent'), joinHappierFacts(t('boards.digest.testReached'), 'mail'),
                sentence === 'deliveryUnknown' ? joinHappierFacts('ops-chat', t('boards.digest.deliveryUnknown'))
                    : joinHappierFacts(t('workflows.run.notReached'), 'ops-chat', t('boards.digest.pdfUnsupported'))]);
            // The window never sends again by itself.
            expect(execute).toHaveBeenCalledTimes(1);
        } finally {
            await screen.unmount();
        }
    });

    it('never says a test failed when the only answer was lost', async () => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        await answerExternalActionAccountForHome(home, serverId, { machineId: project.machineId, actionId: 'reports.board.digest', tokenEpoch: 0,
            execute: () => ({ refused: true }),
            failure: () => ({ errorCode: 'notification_delivery_unavailable', error: 'No notification destination confirmed delivery.',
                details: { attemptedChannels: 1, deliveredChannels: 0, notReached: [{ channelId: 'ops-chat', reason: 'plugin_notification_outcome_unknown' }] } }) });
        const screen = await openSheet(widgets);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('board-digest.widget.mrr')).not.toBeNull());
            await act(async () => screen.findByType(TriggerRunsOnRow).props.onChange(project));
            await screen.pressByTestIdAsync('board-digest.test');
            await waitForHomeGovernance(() => expect(screen.findByTestId('board-digest.status')?.props.children)
                .toBe(joinHappierFacts('ops-chat', t('boards.digest.deliveryUnknown'))));
        } finally {
            await screen.unmount();
        }
    });

    it('says to turn off the PDF when the chosen destination only takes text', async () => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const refusal = 'notification_attachments_unsupported';
        // The receiving Machine's refusal is the boundary: a text-only destination answers with its code alone.
        await answerExternalActionAccountForHome(home, serverId, { machineId: project.machineId, actionId: 'reports.board.digest', tokenEpoch: 0,
            execute: () => ({ refused: true }), failure: () => ({ errorCode: refusal, error: refusal }) });
        const screen = await openSheet(widgets);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('board-digest.widget.mrr')).not.toBeNull());
            await act(async () => screen.findByType(TriggerRunsOnRow).props.onChange(project));
            await screen.pressByTestIdAsync('board-digest.test');
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('boards.digest.pdfUnsupported')));
            expect(screen.getTextContent()).not.toContain(refusal);
        } finally {
            await screen.unmount();
        }
    });

    it('explains a refused Board digest test and names its recipient in German', async () => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const refusal = 'No notification destination confirmed delivery.';
        // The receiving Machine's refusal is the boundary, with the delivery facts the notification owner attaches.
        await answerExternalActionAccountForHome(home, serverId, { machineId: project.machineId, actionId: 'reports.board.digest', tokenEpoch: 0,
            execute: () => ({ refused: true }),
            failure: () => ({ errorCode: 'notification_delivery_unavailable', error: refusal,
                details: { attemptedChannels: 1, deliveredChannels: 0, notReached: [{ channelId: 'mail-backup', reason: 'transport_failed' }] } }) });
        const text = await import('@/text');
        const { getTranslationValue, preloadTranslations } = await vi.importActual<typeof import('@/text/i18n')>('@/text/i18n');
        await preloadTranslations('de');
        const translate = vi.spyOn(text, 't').mockImplementation(key => {
            if (key === 'boards.digest.testFailed' || key === 'workflows.run.notReached') {
                const translated = getTranslationValue(key, 'de');
                if (typeof translated === 'string') return translated;
            }
            return key;
        });
        try {
            const screen = await openSheet(widgets);
            try {
                await waitForHomeGovernance(() => expect(screen.findByTestId('board-digest.widget.mrr')).not.toBeNull());
                await act(async () => screen.findByType(TriggerRunsOnRow).props.onChange(project));
                await screen.pressByTestIdAsync('board-digest.test');
                await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Der Test konnte nicht gesendet werden'));
                expect(screen.getTextContent()).toContain('Nicht erreicht');
                expect(screen.getTextContent()).toContain('mail-backup');
            } finally {
                await screen.unmount();
            }
        } finally {
            translate.mockRestore();
        }
    });

    it('says that a sent test is missing a chosen widget that could not be read', async () => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        await answerExternalActionAccountForHome(home, serverId, { machineId: project.machineId, actionId: 'reports.board.digest', tokenEpoch: 0,
            execute: () => ({ artifactId: 'digest-test', attemptedChannels: 1, deliveredChannels: 1, unavailableWidgets: 1 }) });
        const screen = await openSheet(widgets);
        await waitForHomeGovernance(() => expect(screen.findByTestId('board-digest.widget.mrr')).not.toBeNull());
        await act(async () => screen.findByType(TriggerRunsOnRow).props.onChange(project));
        await screen.pressByTestIdAsync('board-digest.test');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('boards.digest.testSentIncomplete')));
        expect(screen.getTextContent()).not.toContain(t('boards.digest.testFailed'));
        await screen.unmount();
    });

    it('keeps both sends off on an encrypted Account until Home may read the digest, and says why', async () => {
        home.answer(serverId, '/v1/account/encryption', { body: { mode: 'e2ee', updatedAt: 2 } });
        const screen = await renderSignedIn();
        await act(async () => { showBoardDigestSheet({ boardId: 'board-1', boardName: 'Business', widgets }); });
        await waitForHomeGovernance(() => expect(screen.findByTestId('board-digest.disclose')).not.toBeNull());
        const reason = () => screen.findByTestId('board-digest.status')?.props.children;
        // The consent is worth asking for only once there is a digest that could be sent.
        expect(reason()).toBe(t('boards.digest.needsMachine'));
        await act(async () => screen.findByType(TriggerRunsOnRow).props.onChange(project));
        expect(reason()).toBe(t('boards.digest.needsDisclosure'));
        const off = (testID: string) => screen.findByTestId(testID)?.props.accessibilityState?.disabled === true;
        expect([off('board-digest.test'), off('board-digest.submit')]).toEqual([true, true]);
        expect(screen.getTextContent()).toContain(t('boards.digest.disclosureRequired'));
        await screen.pressByTestIdAsync('board-digest.disclose');
        expect([off('board-digest.test'), off('board-digest.submit')]).toEqual([false, false]);
        await screen.unmount();
    });

    it('retains the exact Email recipient from the scoped picker across saved digest edits', async () => {
        const { settingsDefaults } = await import('@/sync/domains/settings/settings');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const defaults = settingsDefaults.attentionDeliveryPolicyV1;
        await act(async () => {
            storage.getState().applySettingsForScope({ serverId, accountId: 'account-a' }, {
                ...settingsDefaults,
                attentionDeliveryPolicyV1: { ...defaults, channels: {
                    ...defaults.channels,
                    webhook: { ...defaults.channels.webhook, events: { notify_me: { enabled: true, previewBehavior: 'status_only' } } },
                    plugin: { ...defaults.channels.plugin, events: { notify_me: { enabled: true, previewBehavior: 'include_preview' } } },
                } },
            }, 1);
        });
        // The receiving Machine executor supplies the delivery receipt. Both sends use the same mounted sheet.
        const execute = vi.fn((_input: unknown) => ({ artifactId: 'digest-test', attemptedChannels: 1, deliveredChannels: 1 }));
        execute.mockReturnValueOnce({ artifactId: 'digest-test', attemptedChannels: 0, deliveredChannels: 0 });
        await answerExternalActionAccountForHome(home, serverId, { machineId: project.machineId, actionId: 'reports.board.digest', tokenEpoch: 0, execute });
        const channel = { value: 'happier.channel.email/alerts', label: 'Email' };
        const mailbox = 'analytics@example.test';
        const selected = NotificationDestinationSelectionV1Schema.parse({ channelId: channel.value, destination: {
            connectionId: 'email-connection', endpoint: { kind: 'direct', audience: 'direct', id: mailbox },
            newThread: { recipients: [mailbox], subject: 'Happier health alert' },
        } });
        const optionsBoundary = await answerExternalActionAccountForHome(home, serverId, {
            machineId: project.machineId, actionId: 'action.options.resolve', tokenEpoch: 0,
            execute: () => ({ actionId: null, fieldPath: null,
                optionsSourceId: 'notifications.channels.available', options: [channel] }),
        });
        await publishMachineInventoryForTest({ serverId, accountId: 'account-a' }, [createHydratedPlainMachineFixture({
            id: optionsBoundary.machine.id, accountId: 'account-a', machine: { activeAt: Date.now() },
        })]);
        home.answer(serverId, '/v1/machines', { body: [optionsBoundary.machine] });
        const screen = await openSheet(widgets);
        await waitForHomeGovernance(() => expect(screen.findByTestId('board-digest.submit')).not.toBeNull());
        await act(async () => screen.findByType(TriggerRunsOnRow).props.onChange(project));
        // Said before anything can be sent: the note's line first names what is missing.
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('boards.digest.contentHidden')));
        await screen.pressByTestIdAsync('board-digest.test');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('boards.digest.testFailed')));
        expect(execute).toHaveBeenCalledTimes(1);
        expect(screen.getTextContent()).not.toContain(t('boards.digest.testSent'));

        // The modal boundary carries the real Channels input form. Provider delivery remains at the Machine boundary.
        const showModal = vi.spyOn(Modal, 'show');
        try {
            await screen.pressByTestIdAsync('board-digest.to');
            const optionId = `board-digest.to:${channel.value}`;
            await waitForHomeGovernance(() => expect(screen.findByTestId(optionId)).not.toBeNull());
            await screen.pressByTestIdAsync(optionId);
            const readRecipientPicker = () => showModal.mock.calls.map(([modal]) => 'props' in modal ? modal.props as Pick<
                Parameters<typeof presentActionInputForm>[0], 'form' | 'pickerContext'> : undefined)
                .find(props => props?.form?.presentation.inputHints.fields.some(field =>
                    field.inputType && 'pluginId' in field.inputType && field.inputType.pluginId === NOTIFICATION_DESTINATION_INPUT_TYPE_V1.pluginId
                    && field.inputType.localId === NOTIFICATION_DESTINATION_INPUT_TYPE_V1.localId));
            await waitForHomeGovernance(() => expect(readRecipientPicker(), 'Email must open the Channels recipient picker').toBeDefined());
            const picker = readRecipientPicker()!;
            expect(picker.pickerContext).toMatchObject({ serverId: homeServerIdentityId, machineId: project.machineId });
            await act(async () => { picker.form.replaceInput({ channel: selected }); await picker.form.submit(); });

            await screen.pressByTestIdAsync('board-digest.test');
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('boards.digest.testSent')));
            expect(execute.mock.lastCall?.[0]).toMatchObject({ boardId: 'board-1', channelDestinations: [selected] });

            // A partly delivered test names the mailbox that has it, apart from the place whose answer was lost.
            const partly = { artifactId: 'digest-test', attemptedChannels: 2, deliveredChannels: 1,
                reached: [selected], notReached: [{ channelId: 'ops-chat', reason: 'plugin_notification_outcome_unknown' }] };
            execute.mockReturnValueOnce(partly);
            await screen.pressByTestIdAsync('board-digest.test');
            await waitForHomeGovernance(() => expect(screen.getTextContent())
                .toContain(joinHappierFacts(t('boards.digest.testReached'), channel.label, mailbox)));
            expect(screen.getTextContent()).toContain(joinHappierFacts('ops-chat', t('boards.digest.deliveryUnknown')));
            expect(screen.getTextContent()).not.toContain(t('workflows.run.notReached'));

            await screen.pressByTestIdAsync('board-digest.submit');
            await waitForHomeGovernance(() => expect(rows).toHaveLength(1));
            expect(savedDigestInput(rows[0]!.id)).toMatchObject({ boardId: 'board-1', widgets: [{ widgetId: 'mrr' }], channelDestinations: [selected] });
            await waitForHomeGovernance(() => expect(screen.findByTestId('board-digest.submit')).toBeNull());
        } finally {
            showModal.mockRestore();
            await screen.unmount();
        }

        const saved = rows[0]!;
        const reopened = await openSheet(widgets);
        try {
            await waitForHomeGovernance(() => expect(reopened.findByTestId('board-digest.submit')).not.toBeNull());
            await act(async () => reopened.changeTextByTestId('board-digest.message.field', 'Monday numbers'));
            await reopened.pressByTestIdAsync('board-digest.submit');
            await waitForHomeGovernance(() => expect(writes()).toHaveLength(1));
            expect(rows).toHaveLength(1);
            expect(rows[0]!.id).toBe(saved.id);
            expect(rows[0]!.triggers.map(trigger => trigger.id)).toEqual(saved.triggers.map(trigger => trigger.id));
            expect(savedDigestInput(saved.id)).toMatchObject({ message: 'Monday numbers', channelDestinations: [selected] });
        } finally { await reopened.unmount(); }
    });

    it('says when the places to send it could not be read, and reads them again on Retry', async () => {
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        let refused = true;
        // The computer still counts as online, but its answer is a refusal.
        const boundary = await answerExternalActionAccountForHome(home, serverId, {
            machineId: project.machineId, actionId: 'action.options.resolve', tokenEpoch: 0,
            execute: () => refused ? null : { actionId: null, fieldPath: null,
                optionsSourceId: 'notifications.channels.available', options: [{ value: 'example.mail/email', label: 'Email' }] },
            failure: result => result === null ? { errorCode: 'target_unavailable', error: 'target_unavailable',
                details: { code: 'target_unavailable', reason: 'action_unavailable' } } : null,
        });
        await publishMachineInventoryForTest({ serverId, accountId: 'account-a' }, [createHydratedPlainMachineFixture({
            id: boundary.machine.id, accountId: 'account-a', machine: { activeAt: Date.now() },
        })]);
        home.answer(serverId, '/v1/machines', { body: [boundary.machine] });
        const screen = await openSheet(widgets);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('board-digest.to-retry')).not.toBeNull());
            refused = false;
            await screen.pressByTestIdAsync('board-digest.to-retry');
            await waitForHomeGovernance(() => expect(screen.findByTestId('board-digest.to-retry')).toBeNull());
            await screen.pressByTestIdAsync('board-digest.to');
            await waitForHomeGovernance(() => expect(screen.findByTestId('board-digest.to:example.mail/email')).not.toBeNull());
        } finally { await screen.unmount(); }
    });

    it.each([
        { kind: 'once', scheduledAt: Date.UTC(2099, 0, 15, 13, 30) },
        { kind: 'interval', scheduleExpr: null, everyMs: 45 * 60_000, timezone: 'UTC' },
        { kind: 'cron', scheduleExpr: '0 9,17 * * 1-5', everyMs: null, timezone: 'Europe/Amsterdam' },
    ] as const)('reopens and edits a digest with a $kind schedule without changing its trigger', async savedSchedule => {
        for (const when of [readScheduleWhen(savedSchedule), schedule]) {
            const built = buildBoardDigestWrite('board-1', { when, channels: [], message: '', project, widgets: ['mrr'], attachPdf: false, discloseToHome: false }, 'plain');
            if (!built.ready) throw new Error('Expected a digest write');
            await addTrigger(built.write);
        }
        const saved = rows[0]!;
        const original = saved.triggers[0]!;
        if (original.kind !== 'schedule') throw new Error('Expected the saved digest schedule');
        expect(original.schedule).toEqual(savedSchedule);
        resetTriggerSets();
        const screen = await openSheet(widgets);
        try {
            const pickerRow = `board-digest.pick.${saved.id}`;
            await waitForHomeGovernance(() => expect(screen.findHostByTestId(pickerRow)).not.toBeNull());
            await screen.pressByTestIdAsync(pickerRow);
            expect(screen.findByTestId('board-digest.message.field')).not.toBeNull();
            await act(async () => screen.changeTextByTestId('board-digest.message.field', 'Edited digest message'));
            await screen.pressByTestIdAsync('board-digest.submit');
            await waitForHomeGovernance(() => expect(savedDigestInput(saved.id)).toMatchObject({ message: 'Edited digest message' }));
            expect(rows).toHaveLength(2);
            const updated = rows.find(row => row.id === saved.id)?.triggers;
            expect(updated).toHaveLength(1);
            const trigger = updated?.[0];
            if (trigger?.kind !== 'schedule') throw new Error('Expected the edited digest schedule');
            expect(trigger.id).toBe(original.id);
            expect(trigger.schedule).toEqual(savedSchedule);
            const reopened = await openSheet(widgets);
            try {
                await waitForHomeGovernance(() => expect(reopened.findHostByTestId(pickerRow)).not.toBeNull());
                expect(reopened.findHostByTestId(pickerRow)?.props.accessibilityLabel).toContain(formatTriggerSummary(original));
                await reopened.pressByTestIdAsync(pickerRow);
                expect(reopened.findByTestId('board-digest.message.field')?.props.value).toBe('Edited digest message');
            } finally { await reopened.unmount(); }
        } finally { await screen.unmount(); }
    });

    it('lets the person pick between two digests an agent saved for the same Board', async () => {
        for (const widgetIds of [['mrr'], ['mrr', 'teams']]) {
            const built = buildBoardDigestWrite('board-1', { when: schedule, channels: [], message: '', project, widgets: widgetIds, attachPdf: false, discloseToHome: false }, 'plain');
            if (!built.ready) throw new Error('Expected a digest write');
            const { write } = built;
            await addTrigger(write);
        }
        resetTriggerSets();
        const screen = await openSheet(widgets);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`board-digest.pick.${rows[1]!.id}`)).not.toBeNull());
        const first = screen.findByTestId(`board-digest.pick.${rows[0]!.id}`);
        const second = screen.findByTestId(`board-digest.pick.${rows[1]!.id}`);
        expect(first?.props.accessibilityLabel).toContain('MRR');
        expect(first?.props.accessibilityLabel).not.toContain('Largest teams');
        expect(second?.props.accessibilityLabel).toContain('Largest teams');
        expect(screen.getTextContent()).toContain('Largest teams');
        await screen.pressByTestIdAsync(`board-digest.pick.${rows[1]!.id}`);
        await waitForHomeGovernance(() => expect(checked(screen, 'board-digest.widget.teams')).toBe(true));
        await screen.unmount();
    });

    it.each(['time', 'workflow', 'project'] as const)('keeps a digest\'s automatic approval through the person\'s own edit in the Workflow editor (%s changed)', async changed => {
        const built = buildBoardDigestWrite('board-1', { when: schedule, channels: [], message: '', project, widgets: ['mrr'], attachPdf: false, discloseToHome: false }, 'plain');
        if (!built.ready) throw new Error('Expected a digest write');
        await addTrigger(built.write);
        const saved = rows[0]!;
        const approvals = savedDigestRecipe(saved.id).actionApprovals;
        expect(approvals).toHaveLength(1);
        answerMachine('m2');
        resetTriggerSets();
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`workflows-column:trigger:${saved.id}`)).not.toBeNull());
        await screen.pressByTestIdAsync(`workflows-column:trigger:${saved.id}`);
        const time = (value: string) => screen.findAll(node => node.props.accessibilityLabel === 'workflows.triggers.popover.at' && node.props.value === value)[0];
        await act(async () => time('09:00')?.props.onChangeText('10:30'));
        await act(async () => time('10:30')?.props.onBlur());
        if (changed === 'project') await act(async () => screen.findAllByType(TriggerRunsOnRow)[0]?.props.onChange({ machineId: 'm2', directory: '/elsewhere' }));
        if (changed === 'workflow') await act(async () => {
            const { then, onChange } = screen.findByType(ThenRows).props;
            if (then.kind !== 'doAction') throw new Error('Expected the digest Action');
            onChange({ ...then, input: { ...then.input, message: 'Other words' } });
        });
        await screen.pressByTestIdAsync('workflows-column-trigger-popover-submit');
        await waitForHomeGovernance(() => expect(writes()).toHaveLength(1));
        expect(writes()[0]).toMatchObject({ triggers: [{ trigger: { kind: 'schedule', schedule: { scheduleExpr: '30 10 * * 1' } } }] });
        expect(savedDigestRecipe(saved.id).actionApprovals).toMatchObject([{ triggerId: saved.triggers[0]!.id, operation: { approvedBy: approvals![0]!.operation.approvedBy } }]);
        if (changed === 'time') expect(savedDigestRecipe(saved.id).actionApprovals).toEqual(approvals);
        await screen.unmount();
    });

    /** A saved digest, approved for its schedule, open in the Workflow editor. */
    const openSavedDigest = async () => {
        const built = buildBoardDigestWrite('board-1', { when: schedule, channels: [], message: '', project, widgets: ['mrr'], attachPdf: false, discloseToHome: false }, 'plain');
        if (!built.ready) throw new Error('Expected a digest write');
        await addTrigger(built.write);
        const saved = rows[0]!;
        expect(savedDigestRecipe(saved.id).actionApprovals).toHaveLength(1);
        answerMachine('m2');
        resetTriggerSets();
        const screen = await renderAccountScreen(<AccountTriggersSection />);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`workflows-column:trigger:${saved.id}`)).not.toBeNull());
        await screen.pressByTestIdAsync(`workflows-column:trigger:${saved.id}`);
        return { saved, screen };
    };

    it('goes back to the first Project after a save whose webhook was refused', async () => {
        const { saved, screen } = await openSavedDigest();
        const runOn = async (value: typeof project) => {
            await act(async () => screen.findAllByType(TriggerRunsOnRow)[0]?.props.onChange(value));
            await screen.pressByTestIdAsync('workflows-column-trigger-popover-submit');
        };
        installRow(saved.id, { managedSep3415Webhooks: [{ triggerId: saved.triggers[0]!.id, result: { kind: 'unavailable', code: 'mcp_webhook_unavailable' } }] });
        await runOn({ machineId: 'm2', directory: '/elsewhere' });
        await waitForHomeGovernance(() => expect(rows[0]?.assignments).toMatchObject([{ machineId: 'm2' }]));
        installRow(saved.id);
        await runOn(project);
        await waitForHomeGovernance(() => expect(writes()).toHaveLength(2));
        expect(rows[0]?.assignments).toMatchObject([{ machineId: project.machineId }]);
        expect(savedDigestRecipe(saved.id).workspace).toMatchObject({ directory: project.directory });
        await screen.unmount();
    });

    it('keeps the approval when the person lets an event start the digest instead of a schedule', async () => {
        const { AutomationTriggerDefinitionInputSchema } = await import('@happier-dev/protocol/automations/automationTriggerDefinition');
        const { saved, screen } = await openSavedDigest();
        const event = AutomationTriggerDefinitionInputSchema.parse({ kind: 'pluginEvent', enabled: true,
            eventRef: { pluginId: 'acme.monitor', localId: 'issue-transition' }, sourceInstanceId: 'project:42',
            sourceContractVersion: 1, sourceConfig: { project: '42' }, displayLabel: 'Production issues', filter: null,
            maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                machineId: 'observer-machine', pluginId: 'acme.monitor', materializationId: 'monitor-1' } } });
        if (event.kind !== 'pluginEvent') throw new Error('Expected an event');
        const { initial, onSubmit } = screen.findByType(TriggerPopover).props;
        if (initial?.when.kind !== 'schedule') throw new Error('Expected the saved schedule');
        const target = (await import('./sessionTriggerForm')).buildTriggerTarget(initial.then);
        // Configuring the event is covered by its own editor; its completed value goes through the real save.
        await act(async () => { await onSubmit({ ...initial, when: { kind: 'pluginEvent', value: event } }, { target, trigger: event, inputs: {} }); });
        expect(rows[0]?.triggers).toMatchObject([{ kind: 'pluginEvent' }]);
        expect(savedDigestRecipe(saved.id).actionApprovals).toHaveLength(1);
        await screen.unmount();
    });

    it('opens a digest edited in the Workflow editor there instead of overwriting it', async () => {
        const built = buildBoardDigestWrite('board-1', { when: schedule, channels: [], message: '', project, widgets: ['mrr'], attachPdf: false, discloseToHome: false }, 'plain');
        if (!built.ready) throw new Error('Expected a digest write');
        const { write } = built;
        if (write.target.kind !== 'inline') throw new Error('Expected an inline digest write');
        const edited = { ...write, target: { kind: 'inline' as const, definition: { ...write.target.definition, blocks: [
            ...write.target.definition.blocks,
            { kind: 'action' as const, id: 'notify', actionId: 'notifications.notify_me', input: { message: { kind: 'literal' as const, value: 'Sent' } } },
        ] } } };
        await addTrigger(edited);
        resetTriggerSets();
        const screen = await openSheet(widgets);
        await waitForHomeGovernance(() => expect(screen.findByTestId('board-digest.edited')).not.toBeNull());
        expect(screen.findByTestId('board-digest.submit')).toBeNull();
        await screen.pressByTestIdAsync('board-digest.open-workflow');
        // The workspace router forwards push(href, options); the destination is what matters.
        expect(routerPush.mock.lastCall?.[0]).toEqual({ pathname: '/workflows',
            params: { trigger: rows[0]!.id, triggerId: rows[0]!.triggers[0]!.id } });
        expect(writes()).toEqual([]);
        await screen.unmount();
    });
});
