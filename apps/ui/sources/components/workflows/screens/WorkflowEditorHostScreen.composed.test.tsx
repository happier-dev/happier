import * as React from 'react';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import 'fake-indexeddb/auto';
import { resolveCompactAppDestinations } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFailed, vi } from 'vitest';

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { collectNodeText } from '@/dev/testkit/harness/toolViewTestHelpers';
import { renderScreen as renderHostScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
    ArtifactCreateHttpResponseV1Schema,
    ArtifactReadBatchHttpResponseV1Schema,
    ArtifactHttpReadV1Schema,
    type ArtifactHttpReadV1,
} from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { ProviderConnectionV1Schema } from '@happier-dev/protocol/providers/connections/v1';
import { applyProviderCatalogSnapshot, resetProviderCatalogSnapshotsForTests } from '@/sync/store/settings/providerCatalogSnapshot';
import { WorkflowTriggerSection } from '../triggers/WorkflowTriggerSection';
import { WorkflowTriggerBlock } from '../triggers/WorkflowTriggerBlock';
import { editWorkflowTriggerDraft } from '../triggers/workflowTriggerDraft';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { WORKFLOW_DEVICE_DRAFT_PREFIX } from './useWorkflowDeviceDraft';
import { flattenTestStyle, reportPopoverContentLayout, withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { ModalProvider as RealModalProvider, useModal } from '@/modal/ModalProvider';
import type { AlertModalConfig, CustomModalConfig } from '@/modal/types';
import { WorkflowDefinitionCreateRequestV1Schema, WorkflowDefinitionGetRequestV1Schema, WorkflowDefinitionUpdateRequestV1Schema, WorkflowRunStartRequestV1Schema, type WorkflowDefinitionCreateRequestV1, type WorkflowDefinitionGetRequestV1, type WorkflowDefinitionGetResultV1, type WorkflowDefinitionUpdateRequestV1, type WorkflowRunStartRequestV1, type WorkflowRunStartResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowDefinitionV1Schema} from '@happier-dev/protocol/workflows/workflowV1';
import { type ActionExecutorContext} from '@happier-dev/protocol/actions/executor/types';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { AuthProvider } from '@/auth/context/AuthContext';
import { AgentInput } from '@/components/sessions/agentInput';
import { invokeTestInstanceHandler, teamCapabilitiesFixture, teamSummaryFixture } from '@/dev/testkit';
import { getStorage } from '@/sync/domains/state/storageStore';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { readNewSessionDraftProjectionFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { createMachineFixture, createMachineMetadataFixture, createReadyMachineAgentInventoryFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { refreshMachineAgents } from '@/agents/machineAgents/useMachineAgents';
import { createCompleteWorkflowDefinitionFixture, createWorkflowDefinitionFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createSessionMessagesFixture, createToolCallMessageFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ACTION_INVOKE_ACTION_ID_V1, WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1, WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/protocol/actions/actionIds';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/invocation';
import { MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { buildWorkflowReviewedRunSeed, storeWorkflowReviewedRunSeed } from '@/sync/domains/workflows/workflowReviewedRunSeed';
import { readWorkflowAgentRevision, storeWorkflowAgentRevision } from '@/sync/domains/workflows/workflowAgentRevision';
import { buildNewSessionAutomationHandoffSeed, storeNewSessionAutomationHandoffSeed } from '@/sync/domains/workflows/newSessionAutomationHandoffSeed';
import { buildNewSessionAuthoringDraftFromResolvedInputs } from '@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';
import { buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import { storeWorkflowDefinitionDraftSeed } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';
import { captureWorkflowDiscussionV1 } from '@happier-dev/protocol/workflows';
import { DiscussionOpenedMessageV1Schema } from '@happier-dev/protocol/discussions/actions';
import { prepareWorkflowCaptureEditorEntry } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';
import type { ServerFetchOptions } from '@/sync/http/client';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { createWeeklyStorageReviewWorkflowSeed } from '@/components/automations/storage/weeklyStorageReviewTemplate';
import type { Machine } from '@/sync/domains/state/storageTypes';
// Resolve the real screen/store graph during collection, outside a behavioral
// test's timeout; Vitest hoists the system-boundary fixture declarations below.
import { WorkflowEditorHostScreen, type WorkflowEditorSource } from './WorkflowEditorHostScreen';
import { WorkflowEditorBody } from './WorkflowEditorBody';
import { WorkflowRunComposer } from '../run/WorkflowRunComposer';
import { createWorkflowEditorDraft, insertWorkflowStarterExample, type WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { removeWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { WORKFLOW_STARTER_EXAMPLES_V1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { createPullRequestReviewWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/pullRequestReview';
import {
    TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1, TriageSourcesContributionProtocolV1,
    TriageConfiguredSourceConnectedAccountInstanceV1Schema, TriageReadConfiguredSourceInstancesResultV1Schema,
} from '@happier-dev/triage-protocol/v1';
import { collectWorkflowTriggerEventReferencesV1 } from '@happier-dev/protocol/workflows/workflowTriggerEventReferenceV1';
import { t } from '@/text';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { getActiveUnsavedChangesGuard, runGuardedNavigation, runGuardedTabNavigation } from '@/utils/navigation/runGuardedNavigation';
import { CommonActions, StackActions, StackRouter, type ParamListBase, type StackNavigationState } from 'expo-router/build/react-navigation/native/index';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import type { RouteNode } from 'expo-router/build/Route';
import { workspaceRouteFiles } from '@/components/appShell/workspace/workspaceRoutes';
import { WorkflowEditorRoute } from './WorkflowEditorRoute';
import { NewWorkflowRoute } from '@/app/(app)/workflows/new';
import { teamArtifactCreatePath, teamSharedKindPath } from '@/components/settings/teams/teamsRoutes';
import { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { resetAcpCatalogSnapshotsForTests } from '@/sync/store/settings/acpCatalogSnapshot';
import { resetAcpCatalogEngineForTests } from '@/sync/engine/settings/acpCatalogEngine';
import { createReactNavigationNativeMock } from '@/dev/testkit/mocks/reactNavigation';
import { WorkspaceProvider } from '@/components/appShell/workspace/WorkspaceProvider';
import { createWorkspaceState } from '@/components/appShell/workspace/workspaceState';
import { serializeWorkspaceLayout, workspaceLayoutScopeKey } from '@/components/appShell/workspace/workspacePersistence';
import { projectWorkspaceSharedTabs } from '@/components/appShell/workspace/workspaceSyncedTabs';
import { workspaceLayoutsState } from '@/sync/domains/state/filePaneUiState';
import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import type { WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { AppShellTitleStrip } from '@/components/navigation/shell/appRail/AppShellTitleStrip';
import { createAuthoringMemoryHttpBoundary } from '@/dev/testkit/mocks/authoringMemoryHttp';
import { apiSocket } from '@/sync/api/session/apiSocket';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import type { SyncServerTarget } from '@/sync/sync';
import { clearDaemonMergedProjectionCacheForTests, readCachedDaemonMergedProjectionCacheEntry } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { publishMachineContributionRegistryProjectionInvalidation } from '@/sync/ops/machineContributionRegistryProjection';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createAccountTokenForTests, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineActivityForTest, publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { RPC_METHODS, RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { createWorkflowActionHttpTransport } from '@/dev/testkit/fixtures/workflowActionHttpTransport';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import {
    createPlainAccountEncryptionCurrentnessFixture,
    createSealingLegacyAccountEncryptionCurrentnessFixture,
} from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { encodeBase64 } from '@/encryption/base64';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { createArtifactListHttpResponse, createArtifactStoreBoundary, projectArtifactBoundaryReadRow, type ArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { createWorkflowAutomationDetailFixture, createWorkflowAutomationHttpBoundary, createWorkflowAutomationTriggerDetailFixture } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { WorkflowDefinitionArtifactHeaderV1Schema, WorkflowDefinitionArtifactBodyV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { deriveMarketplaceSourceId } from '@happier-dev/protocol/marketplace';
import { COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1, type RegistrySourceV1 } from '@happier-dev/protocol/registries';
import { createCommunityIndexUpdatesFixtureResponse } from '@/dev/testkit/fixtures/communityIndexUpdates';
import { z } from 'zod/mini';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { AutomationDefinitionDetailSchema, type AutomationDefinitionDetail } from '@happier-dev/protocol/automations/automationApiV3';
import { AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1, AutomationActionAdmitRequestV1Schema, AutomationActionAdmitResultV1Schema,
    type AutomationActionAdmitRequestV1, type AutomationActionAdmitResultV1 } from '@happier-dev/protocol/automations/automationActionOccurrenceV1';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, type ActionAutomationIndexV1Schema } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';

type WorkflowEditorBodyProps = React.ComponentProps<
    typeof import('./WorkflowEditorBody').WorkflowEditorBody
>;

let modals: ReturnType<typeof useModal>['state']['modals'] = [];
function ObserveModals() { modals = useModal().state.modals; return null; }
function visibleModals() { return modals.filter(modal => 'visible' in modal && modal.visible === true); }
function readAlert() { return visibleModals().reverse().find((modal): modal is AlertModalConfig => modal.type === 'alert'); }
function visibleConfirmations() { return visibleModals().filter(modal => modal.type === 'confirm'
    || (modal.type === 'custom' && modal.chrome?.testID === 'actions.confirmation-review.modal')); }
function readConfirmation() { return visibleConfirmations().at(-1); }
function readCustomModal(testID: string) { return visibleModals().reverse().find((modal): modal is CustomModalConfig =>
    modal.type === 'custom' && modal.chrome?.testID === testID); }
async function pressAlertButton(style: 'cancel' | 'destructive') {
    if (!editorScreen) throw new Error('Expected the mounted editor');
    const buttons = readAlert()?.buttons;
    const index = buttons?.findIndex(button => button.style === style) ?? -1;
    if (index < 0 || !buttons) throw new Error(`Expected a ${style} dialog control`);
    const testID = buttons.length === 2 ? (index === 0 ? 'web-modal-cancel' : 'web-modal-confirm') : `web-modal-button-${index}`;
    await editorScreen.pressByTestIdAsync(testID);
}
async function pressConfirmation(confirmed: boolean) {
    if (!editorScreen || !readConfirmation()) throw new Error('Expected a real confirmation dialog');
    const review = readCustomModal('actions.confirmation-review.modal');
    await editorScreen.pressByTestIdAsync(review
        ? (confirmed ? 'actions.confirmation-review.decision-approve' : 'actions.confirmation-review.decision-reject')
        : (confirmed ? 'web-modal-confirm' : 'web-modal-cancel'));
}
async function runDirectWorkflowAction<T>(run: () => Promise<T>): Promise<T> {
    let result!: T;
    await act(async () => { result = await run(); });
    expect(readConfirmation()).toBeUndefined();
    return result;
}
async function saveDirectlyFromUi() {
    await act(async () => { readBodyProps()!.onSave!(); });
    await vi.waitFor(() => expect(readBodyProps()!.savePending).toBe(false));
    expect(readConfirmation()).toBeUndefined();
}
async function copyDirectlyFromUi() {
    await act(async () => { readBodyProps()!.onSaveAsCopy!(); });
    await vi.waitFor(() => expect(readBodyProps()!.savePending).toBe(false));
}
async function addDirectTrigger(request: Parameters<typeof import('@/sync/domains/workflows/workflowTriggerActions').addWorkflowTrigger>[0]) {
    // Keep the real modal host mounted: an unexpected confirmation must block
    // this direct UI write rather than be accepted by a boundary stub.
    const shell = await renderScreen(<></>);
    const { addWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
    const result = await runDirectWorkflowAction(() => addWorkflowTrigger(request));
    await shell.unmount();
    editorScreen = null;
    return result;
}
let editorScreen: Awaited<ReturnType<typeof renderHostScreen>> | null = null;
const draftActionHomeDisposers: Array<() => Promise<void>> = [];
let restoreWebGlobals: (() => void) | undefined;
let restoreActionExecutorLoader: (() => void) | undefined;
let editorAccount: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let editorHomeRequest: Parameters<typeof restoreServerAccountForTest>[0]['request'];
const workflowRouteTeam = teamSummaryFixture({ id: 'release-team', name: 'Release Team',
    capabilities: teamCapabilitiesFixture({ manageSettings: true }) });
const workflowOtherTeam = teamSummaryFixture({ id: 'ops-team', name: 'Ops Team',
    capabilities: teamCapabilitiesFixture({ manageSettings: true }) });
let runActionBoundary: Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>> | null = null;
const editorCredentials = { token: createAccountTokenForTests('account-a', { currentAccount: true }) };
const editorArtifacts = createArtifactStoreBoundary({ ownerAccountId: () => getStorage().getState().profileScope?.accountId ?? 'account-a', encryptionMode: 'plain' });
const editorAutomations = createWorkflowAutomationHttpBoundary();
let corruptStoredHeader = false;
let refuseArtifactRead: boolean | Promise<true> = false;
let missingStoredArtifact = false;
let refuseArtifactCreate = false;
let loseArtifactCreateAcknowledgement = false;
const artifactReads: string[] = [];
const artifactMutationSchema = z.looseObject({ id: z.optional(z.string()), header: z.string(), body: z.string(),
    expectedHeaderVersion: z.optional(z.number().check(z.int())), expectedBodyVersion: z.optional(z.number().check(z.int())) });
const artifactResponseSchema = z.looseObject({ id: z.string(), header: z.string(), body: z.string(), dataEncryptionKey: z.string(),
    headerVersion: z.number().check(z.int()), bodyVersion: z.number().check(z.int()), access: z.enum(['owner', 'view', 'edit', 'admin']) });

function readArtifactMutation(raw: unknown, definitionId?: string) {
    const mutation = artifactMutationSchema.parse(raw);
    const header = WorkflowDefinitionArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(mutation.header));
    const body = z.object({ body: z.string() }).parse(decodePlainArtifactStoredContent(mutation.body));
    const definition = WorkflowDefinitionArtifactBodyV1Schema.parse(JSON.parse(body.body)).definition;
    return { mutation, request: { definitionId: definitionId ?? mutation.id ?? header.definitionId,
        definition, metadata: header.metadata } };
}
const focusPromptSpy = vi.fn<(inputProps: Record<string, unknown>) => void>();
let rejectProjectMemoryWrite = false;
let refuseMemoryRead = false;
let memoryWriteRejected = createDeferred<void>();
let personalMemoryHttp = createAuthoringMemoryHttpBoundary();
/** Every memory request, whichever of the Account's transports carried it. */
const personalMemoryRequests: string[] = [];
async function handlePersonalMemoryHttp(url: URL, init?: RequestInit) {
    if (!url.pathname.startsWith('/v1/account/authoring-memory')) return undefined;
    personalMemoryRequests.push(url.pathname);
    if (refuseMemoryRead && url.pathname === '/v1/account/authoring-memory' && init?.method !== 'POST') {
        return Response.json({ error: 'authoring_memory_unavailable' }, { status: 400 });
    }
    if (rejectProjectMemoryWrite && init?.method === 'POST' && url.pathname.includes('workflowProject')) {
        memoryWriteRejected.resolve();
        throw new Error('Personal Workflow target persistence unavailable');
    }
    return personalMemoryHttp.handle(url, init);
}
let preparedMemoryMode: 'plain' | 'e2ee' = 'plain';
let preparedMemorySettings = AccountSettingsV2GetResponseSchema.parse({ content: null, version: 0 });
// As in Sync's owner tests, configure incumbent connection facts without
// replacing any memory, encryption, persistence or currentness operation.
type WorkflowMemoryRuntimeTestAccess = { credentials: AuthCredentials | undefined;
    pendingSettingsScope: AccountSettingsScope | null; appliedServerTarget: SyncServerTarget | null;
    authoringMemoryRuntime: unknown };
let memoryRuntime: WorkflowMemoryRuntimeTestAccess;
let originalMemoryRuntime: WorkflowMemoryRuntimeTestAccess;
function initializeMemoryRuntime(credentials: AuthCredentials, target: SyncServerTarget, scope: AccountSettingsScope) {
    Object.assign(memoryRuntime, { credentials, appliedServerTarget: target, pendingSettingsScope: scope, authoringMemoryRuntime: null });
    getStorage().getState().resetAuthoringMemory();
}
function initializePersonalWhereWriter() {
    const target = getActiveServerSnapshot();
    const scope = getStorage().getState().profileScope;
    if (!scope || target.serverId !== scope.serverId) throw new Error('Expected the restored editor Home');
    initializeMemoryRuntime(editorCredentials, target, scope);
    getStorage().setState({ settingsScope: scope });
}

function requireDefined<T>(value: T | undefined, message: string): T {
    if (value === undefined) throw new Error(message);
    return value;
}

function createdDefinitionId(): string {
    return requireDefined(definitionActions.create.mock.calls.at(-1)?.[0].definitionId, 'Expected the HTTP Artifact create identity');
}

function readBodyProps(): WorkflowEditorBodyProps | null {
    if (!editorScreen) return null;
    try {
        const body = editorScreen.findAllByType(WorkflowEditorBody)[0];
        // Component identity narrows the renderer SDK's otherwise untyped props.
        return body ? body.props as WorkflowEditorBodyProps : null;
    }
    catch { return null; } // The native renderer no longer exposes an unmounted root.
}

function runComposerInput(screen: Awaited<ReturnType<typeof renderHostScreen>>) {
    return screen.findByType(WorkflowRunComposer).findByType(AgentInput);
}

async function settlePopoverLayout(screen: Awaited<ReturnType<typeof renderHostScreen>>) {
    // The native renderer never emits layout. Report the portal's physical
    // content size so the real Popover can make its Start control visible.
    await act(async () => {
        reportPopoverContentLayout(screen, { width: 520, height: 320 });
    });
    await flushHookEffects({ frames: 1 });
}

async function pressRunStart(screen: Awaited<ReturnType<typeof renderHostScreen>>) {
    await settlePopoverLayout(screen);
    await screen.pressByTestIdAsync('workflow-run-inputs-run');
}

const { SideChatContext } = await import('@/components/sessions/sideChat/SideChatProvider');
const { createSideChatPresentation } = await import('@/components/sessions/sideChat/sideChatPresentation');
const presentSideChatDraft = vi.fn<NonNullable<React.ContextType<typeof SideChatContext>>['openDraft']>(() => true);
const openSideChatSession = vi.fn<NonNullable<React.ContextType<typeof SideChatContext>>['open']>(async () => ({ status: 'applied' }));
function readSideChatDraft() {
    const call = presentSideChatDraft.mock.lastCall;
    if (!call) throw new Error('Expected the shell to receive the authoring draft');
    return call[1];
}

async function renderScreen(element: React.ReactElement, {
    initialCredentials = editorCredentials, presentation, sideChatControls, ...options
}: NonNullable<Parameters<typeof renderHostScreen>[1]> & { initialCredentials?: AuthCredentials | null; presentation?: ReturnType<typeof createSideChatPresentation>; sideChatControls?: NonNullable<React.ContextType<typeof SideChatContext>> } = {}) {
    const PaneWrapper = options.wrapper ?? AppPaneProvider;
    presentSideChatDraft.mockClear();
    openSideChatSession.mockClear();
    editorScreen = await renderHostScreen(element, { ...options,
        wrapper: ({ children }) => <AuthProvider initialCredentials={initialCredentials}><RealModalProvider><ObserveModals /><PaneWrapper>
            <SideChatContext.Provider value={sideChatControls ?? { serverId: 'server-a', presentation, openDraft: presentSideChatDraft, open: openSideChatSession, toggleSwitcher() {} }}>
                {children}
            </SideChatContext.Provider>
        </PaneWrapper></RealModalProvider></AuthProvider>,
        createNodeMock: options.createNodeMock ?? ((node) => ({
            focus: () => focusPromptSpy(node.props), blur: () => {}, setNativeProps: () => {}, scrollTo: () => {},
            offsetTop: 0, offsetHeight: 40,
            getBoundingClientRect: () => ({ left: 600, top: 100, width: 160, height: 40 }),
            // The test renderer has no DOM descendants for the vendor recycler to query.
            querySelector: () => null,
            ownerDocument: new EventTarget(),
            addEventListener: () => {}, removeEventListener: () => {},
            setAttribute: () => {},
            removeAttribute: () => {},
            measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40),
        })),
    });
    await flushHookEffects({ frames: 1 });
    return editorScreen;
}

function renderRunEditor(element: React.ReactElement, presentation?: ReturnType<typeof createSideChatPresentation>) {
    return renderScreen(element, {
        presentation,
        wrapper: ({ children }) => <AppPaneProvider>{children}</AppPaneProvider>,
        // Physical anchor geometry is the platform boundary; the Popover and composer stay real.
        createNodeMock: () => ({
            focus: () => {}, blur: () => {}, scrollTo: () => {},
            // Native selection restoration is an input-platform boundary too.
            setNativeProps: () => {},
            offsetTop: 0, offsetHeight: 40, offsetWidth: 160,
            // Web content measurement recognizes a DOM node through its contains API.
            contains: () => false,
            getBoundingClientRect: () => ({ left: 600, top: 100, width: 160, height: 40 }),
            // The test renderer has no DOM descendants for the vendor recycler to query.
            querySelector: () => null,
            ownerDocument: new EventTarget(),
            addEventListener: () => {}, removeEventListener: () => {},
            setAttribute: () => {},
            removeAttribute: () => {},
            measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40),
        }),
    });
}

async function prepareRunAdmissionFixture() {
    if (!editorAccount) throw new Error('Expected the restored editor Account');
    const serverIdentityId = 'srv_workflow-editor-home';
    const serverUrl = editorAccount.home.serverUrl;
    runActionBoundary = await createExternalActionAccountHttpBoundary({
        serverUrl, serverIdentityId, accountId: 'account-a', machineId: 'machine-1',
        actionId: 'workflow.run.start', tokenEpoch: 0, requesterInvocation: 'optional',
        execute: async (raw, context) => runStartSpy(WorkflowRunStartRequestV1Schema.parse(raw), {
            externalActionTarget: context.target,
            defaultSessionId: context.invocation?.defaultSessionId,
        }),
    });
    await editorAccount.dispose();
    editorAccount = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId: 'account-a',
        credentials: editorCredentials, request: editorHomeRequest });
}

function switchEditorAccountScope(next: { serverId: string; accountId: string } | null): void {
    publishAppliedActiveServerSnapshot({ serverId: next?.serverId ?? '', serverUrl: 'https://server-a', generation: 0 }, next !== null);
    getStorage().setState({ profileScope: next });
}

function setEditorMachines(machines: Machine[]): void {
    // These are already-hydrated rows on the fixture's plain Account runtime.
    // Keep their content mode and custodian consistent with the HTTP boundary.
    const admitted = machines.map(machine => ({ ...machine, storageMode: 'plain' as const,
        access: createPlainMachineRowFixture({ id: machine.id, accountId: 'account-a' }).access }));
    getStorage().setState({ machines: Object.fromEntries(admitted.map(machine => [machine.id, machine])), machineListByServerId: {} });
}

function storeReviewedCopyFixture(): string {
    return storeWorkflowReviewedRunSeed(buildWorkflowReviewedRunSeed({
        run: createWorkflowRunSummaryFixture(),
        definition: createWorkflowDefinitionFixture({
            inputs: [{ name: 'topic', valueType: 'string', required: true }],
            defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
        }),
        acceptedContext: {
            startedBy: 'user',
            source: { kind: 'inline' }, machineId: 'machine-1', origin: { kind: 'direct' },
            metadata: { title: 'Accepted title', description: 'Accepted description' },
            inputs: { topic: 'Private accepted input' }, executionTarget: { kind: 'session' }, materializedLeaves: [], frozenChildren: {},
            workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo/project', checkoutRootPath: '/repo/project' } },
        },
    }));
}

const routerSpy = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), canGoBack: vi.fn(() => false), setParams: vi.fn() }));
const nativeRouteBoundary = vi.hoisted(() => ({ platform: 'web', width: 1280, pathname: '/', params: {} as Record<string, string | string[] | undefined> }));

const definitionActions = vi.hoisted(() => ({
    get: vi.fn<(request: WorkflowDefinitionGetRequestV1) => Promise<WorkflowDefinitionGetResultV1>>(),
    create: vi.fn<(request: WorkflowDefinitionCreateRequestV1) => Promise<WorkflowDefinitionGetResultV1>>(),
    update: vi.fn<(request: WorkflowDefinitionUpdateRequestV1) => Promise<WorkflowDefinitionGetResultV1>>(),
    delete: vi.fn(async () => ({ deleted: true, definitionId: '00000000-0000-4000-8000-000000000005' })),
}));
const SAVED_TRIGGER_WORKFLOW_ID = '00000000-0000-4000-8000-000000000005';
const TRIGGER_SET_ID = '00000000-0000-4000-8000-000000000009';
const workflowDocumentPicker = vi.hoisted(() => ({ pick: vi.fn() }));

/** What the route guard was told about unsaved changes, in order. */
const guardedDirtyStates = vi.hoisted(() => [] as boolean[]);

const issuedIds = vi.hoisted(() => ({ next: 0 }));

/** Whether the selected Machine's daemon projection has resolved, and to what. */
const readyEditorInventory = createReadyMachineAgentInventoryFixture([{ agentId: 'claude', title: 'Claude Code' }]);
const daemonProjection = vi.hoisted(() => ({
    resolves: false,
    eligibleEvent: null as unknown,
}));

/** Children returned to the daemon that admitted their client Action parent. */
const admittedParentChildren = vi.hoisted(() => ({
    calls: [] as Array<{ method: string; params: unknown }>,
    outcome: 'refused' as 'applied' | 'refused',
}));

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary((socket) => {
    configureConnectedServerSocketBoundary(socket);
    socket.timeout = vi.fn<typeof socket.timeout>(() => socket);
    socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event, raw: unknown) => {
        if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
        if (!raw || typeof raw !== 'object' || !('method' in raw) || typeof raw.method !== 'string') {
            throw new Error('Malformed native Machine RPC');
        }
        const method = raw.method.slice(raw.method.indexOf(':') + 1);
        if (method === RPC_METHODS.UI_ACTION_CHILD_EXECUTE) {
            admittedParentChildren.calls.push({ method: raw.method, params: 'params' in raw ? raw.params : undefined });
            if (admittedParentChildren.outcome === 'applied') {
                const { UiActionChildExecuteRequestV1Schema } = await import('@happier-dev/protocol/actions/clientDispatchV1');
                const child = UiActionChildExecuteRequestV1Schema.parse('params' in raw ? raw.params : undefined);
                const input = WorkflowDefinitionUpdateRequestV1Schema.parse(child.input);
                return { ok: true, result: { v: 1, execution: { ok: true, result: {
                    definitionId: input.definitionId, definition: input.definition, metadata: input.metadata,
                    revision: { headerVersion: input.expectedRevision.headerVersion + 1, bodyVersion: input.expectedRevision.bodyVersion + 1 },
                    access: 'owner',
                } } } };
            }
            // The admitting daemon owns the child's caller policy; this fixture refuses it.
            return { ok: true, result: { v: 1, execution: { ok: false, errorCode: 'run_access_denied', error: 'run_access_denied' } } };
        }
        if (daemonProjection.resolves && method === RPC_METHODS.CAPABILITIES_DETECT) return { ok: true, result: readyEditorInventory.capabilities };
        if (daemonProjection.resolves && method === RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST) return { ok: true, result: { jobs: [] } };
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE && daemonProjection.resolves) {
            return { ok: true, result: DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
                protocolVersion: 1, projection: readyEditorInventory.projection,
                ...(daemonProjection.eligibleEvent ? { automationEligibleEvents: [daemonProjection.eligibleEvent] } : {}),
            }) };
        }
        return { ok: false, error: 'Fixture daemon does not serve this method', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
    });
});

/** Renders of each test-id'd native View: the boundary where an editor keystroke's work shows. */
const nativeViewRenders = vi.hoisted(() => new Map<string, number>());
vi.mock('react-native', async () => {
    const React = await import('react');
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const native = await createReactNativeWebMock({ Platform: { get OS() { return nativeRouteBoundary.platform; },
        select: (values: Record<string, unknown>) => values[nativeRouteBoundary.platform] ?? values.default },
        // Responsive presentation reads the native Dimensions authority, including on web.
        Dimensions: { get: () => ({ width: nativeRouteBoundary.width, height: 844, scale: 1, fontScale: 1 }) } });
    const View = React.forwardRef<React.ComponentRef<typeof native.View>, React.ComponentProps<typeof native.View>>((props, ref) => {
        if (props.testID) nativeViewRenders.set(props.testID, (nativeViewRenders.get(props.testID) ?? 0) + 1);
        return React.createElement(native.View, { ...props, ref });
    });
    return { ...native, View };
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
// Radix's DOM SDK cannot mount in react-test-renderer. Keep the real menu,
// dismissal state and ModalProvider beneath this canonical platform boundary.
vi.mock('@/utils/web/radixCjs', async () => {
    const { createRadixCjsModuleMock } = await import('@/dev/testkit/mocks/radixCjs');
    return createRadixCjsModuleMock();
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: routerSpy, navigation: {}, pathname: () => nativeRouteBoundary.pathname,
        params: () => nativeRouteBoundary.params }).module;
});
// Ids must be genuinely distinct here: a constant would make a re-created draft
// compare equal to its baseline and hide exactly the initialization defect these
// cases exist to catch.
vi.mock('@/platform/randomUUID', () => ({
    randomUUID: () => {
        issuedIds.next += 1;
        return `00000000-0000-4000-8000-${String(100_000_000_000 + issuedIds.next)}`;
    },
}));
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
vi.mock('@/sync/domains/workflows/workflowDocumentFile', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/domains/workflows/workflowDocumentFile')>(),
    pickWorkflowDocumentText: workflowDocumentPicker.pick,
    saveWorkflowDocument: vi.fn(),
}));
const runStartSpy = vi.hoisted(() => vi.fn<(request: WorkflowRunStartRequestV1, context: ActionExecutorContext) => Promise<WorkflowRunStartResultV1>>());
// Native removal is the navigation boundary; keep the draft guard and global
// departure decision real so a Save cannot hide a stale dirty verdict.
vi.mock('expo-router/build/react-navigation/native/index', async (importOriginal) => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    const actual = await importOriginal<typeof import('expo-router/build/react-navigation/native/index')>();
    return { ...createReactNavigationNativeMock({ usePreventRemove: (enabled) => {
        guardedDirtyStates.push(enabled);
    } }), CommonActions: actual.CommonActions, StackActions: actual.StackActions, StackRouter: actual.StackRouter };
});

beforeEach(async ({ onTestFinished }) => {
    await loadSyncSingletonForTests();
    const { sync } = await import('@/sync/sync');
    memoryRuntime = sync as unknown as WorkflowMemoryRuntimeTestAccess;
    originalMemoryRuntime = { credentials: memoryRuntime.credentials, pendingSettingsScope: memoryRuntime.pendingSettingsScope,
        appliedServerTarget: memoryRuntime.appliedServerTarget, authoringMemoryRuntime: memoryRuntime.authoringMemoryRuntime };
    restoreWebGlobals = withPopoverWebGlobals();
    // Browser drag-image decoding is a platform boundary; the drag owner stays real.
    vi.stubGlobal('Image', class { src = ''; });
    editorScreen = null;
    runActionBoundary = null;
    nativeRouteBoundary.width = 1280;
    focusPromptSpy.mockClear();
    setEditorMachines([]);
    resetAcpCatalogEngineForTests();
    resetAcpCatalogSnapshotsForTests();
    getStorage().setState({ settings: settingsDefaults, settingsScope: null, isSessionDraftsReady: true,
        localSettings: { ...getStorage().getState().localSettings, uiMultiPanePanelsEnabled: true } });
    getStorage().getState().resetAuthoringMemory();
    getStorage().setState({ workflowTriggerSetsById: {}, workflowTriggerSetIdsByQuery: {} });
    guardedDirtyStates.length = 0;
    issuedIds.next = 0;
    routerSpy.push.mockClear();
    routerSpy.replace.mockReset();
    routerSpy.back.mockClear();
    routerSpy.canGoBack.mockReset().mockReturnValue(false);
    routerSpy.setParams.mockReset();
    nativeRouteBoundary.platform = 'web';
    nativeRouteBoundary.pathname = '/';
    nativeRouteBoundary.params = {};
    runStartSpy.mockReset();
    runStartSpy.mockImplementation(async (request) => ({ admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId, origin: { kind: 'direct' } }) }));
    modals = [];
    definitionActions.delete.mockReset();
    definitionActions.get.mockReset();
    definitionActions.get.mockImplementation(async ({ definitionId }) => ({ definitionId, access: 'owner',
        definition: createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        } }), revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Saved workflow' } }));
    definitionActions.create.mockReset();
    definitionActions.update.mockReset();
    workflowDocumentPicker.pick.mockReset();
    daemonProjection.resolves = false;
    daemonProjection.eligibleEvent = null;
    editorArtifacts.clear();
    editorAutomations.clear();
    corruptStoredHeader = false;
    refuseArtifactRead = false;
    missingStoredArtifact = false;
    refuseArtifactCreate = false;
    loseArtifactCreateAcknowledgement = false;
    artifactReads.length = 0;
    clearDaemonMergedProjectionCacheForTests();
    restoreActionExecutorLoader = await installRealActionExecutorModuleLoader();
    const features = createRootLayoutFeaturesResponse();
    const projectTeamArtifact = <TRow extends Pick<ArtifactHttpReadV1, 'owner' | 'ownerAccountId' | 'access'>,>(row: TRow) => {
        if (row.owner?.kind !== 'team') return row;
        // The Account-backed test store tracks the reader internally. Home returns a Team owner without an Account owner.
        return { ...row, ownerAccountId: undefined, access: 'admin' as const };
    };
    editorHomeRequest = async (input, init) => {
        const runResponse = await runActionBoundary?.handle(new URL(String(input)), init);
        if (runResponse) return runResponse;
        const path = new URL(String(input)).pathname;
        if ((init?.method ?? 'GET') === 'GET' && path === '/v1/machines/machine-1/access') {
            const machine = runActionBoundary?.machine ?? createPlainMachineRowFixture({ id: 'machine-1', accountId: 'account-a',
                machine: createMachineFixture({ id: 'machine-1', accessClass: 'full' }) });
            return Response.json(MachineAccessGrantsListResponseV1Schema.parse({
                machineId: machine.id, custodian: machine.access.custodian, access: machine.access,
                canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
            }));
        }
        const automationResponse = await editorAutomations.handle(new URL(String(input)), init);
        if (automationResponse) return automationResponse;
        if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
        if (path.startsWith('/v1/features')) return Response.json(features);
        if (path === '/v1/teams/list') return Response.json({ items: [workflowRouteTeam, workflowOtherTeam], nextCursor: null });
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
        // An empty ACP catalog is available on this Home, alongside the Machine's Agent catalog.
        if (path === '/v1/account/entity-rows/acp') return Response.json({ status: 'absent' });
        if (path === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body,
            id => createPlainMachineRowFixture({ id, accountId: 'account-a',
                machine: createMachineFixture({ id, accessClass: 'full' }) }));
        if (path.startsWith('/v1/machines/')) return Response.json({ machine: createPlainMachineRowFixture({
            id: decodeURIComponent(path.slice('/v1/machines/'.length)), accountId: 'account-a',
            machine: createMachineFixture({ id: decodeURIComponent(path.slice('/v1/machines/'.length)), accessClass: 'full' }),
        }) });
        if (path.startsWith('/v1/artifacts') || path.startsWith('/v3/automations')) {
            if (path === '/v1/artifacts/read' && init?.method === 'POST') {
                const response = (await editorArtifacts.handle(path, init))!;
                if (!response.ok) return response;
                const batch = ArtifactReadBatchHttpResponseV1Schema.parse(await response.json());
                return Response.json({ ...batch, items: batch.items.map(item => item.ok
                    ? { ...item, artifact: projectTeamArtifact(item.artifact) } : item) });
            }
            if (/^\/v1\/artifacts\/[^/]+\/access\/grants$/.test(path)) return (await editorArtifacts.handle(path, init))!;
            const artifactId = /^\/v1\/artifacts\/([^/]+)$/.exec(path)?.[1];
            const method = init?.method ?? 'GET';
            if (artifactId && method === 'GET') {
                artifactReads.push(artifactId);
                if (missingStoredArtifact) return Response.json({ error: 'not-found' }, { status: 404 });
                // Use a terminal failure here. A single thrown fetch error is
                // retried by the real transport owner.
                if (refuseArtifactRead && await refuseArtifactRead) {
                    return Response.json({ error: 'Failed to read Artifact' }, { status: 400 });
                }
            }
            if (path === '/v1/artifacts' && method === 'POST') {
                const { mutation, request: authored } = readArtifactMutation(JSON.parse(String(init?.body)));
                const request = WorkflowDefinitionCreateRequestV1Schema.parse({ ...authored, owner: mutation.owner });
                await definitionActions.create(request);
                if (refuseArtifactCreate) return Response.json({ error: 'Artifact write denied' }, { status: 403 });
                let response = (await editorArtifacts.handle(path, init))!;
                if (response.ok && request.owner?.kind === 'team') {
                    const receipt = ArtifactCreateHttpResponseV1Schema.parse(await response.json());
                    if (receipt.created) {
                        const stored = requireDefined(editorArtifacts.read(receipt.id), 'Expected the committed Team Artifact');
                        editorArtifacts.replaceStoredRow({ ...stored, owner: request.owner });
                    }
                    response = Response.json(projectTeamArtifact({ ...receipt, owner: receipt.created ? request.owner : receipt.owner }));
                }
                if (loseArtifactCreateAcknowledgement) {
                    loseArtifactCreateAcknowledgement = false;
                    refuseArtifactRead = true;
                    return Response.json({ error: 'Committed create acknowledgement unavailable' }, { status: 400 });
                }
                return response;
            }
            if (artifactId && method === 'POST') {
                const { mutation, request } = readArtifactMutation(JSON.parse(String(init?.body)), artifactId);
                try {
                    await definitionActions.update(WorkflowDefinitionUpdateRequestV1Schema.parse({ ...request,
                        expectedRevision: { headerVersion: mutation.expectedHeaderVersion, bodyVersion: mutation.expectedBodyVersion } }));
                } catch (error) {
                    if (error instanceof WorkflowActionError && error.code === 'currentness_conflict') {
                        return Response.json({ success: false, error: 'version-mismatch' });
                    }
                    throw error;
                }
                return (await editorArtifacts.handle(path, init))!;
            }
            if (artifactId && method === 'DELETE') {
                await definitionActions.delete();
                return (await editorArtifacts.handle(path, init))!;
            }
            // Minted ids belong to the canonical store; create's initial read
            // is absent and its readback opens exactly the persisted bytes.
            // A minted row is this Account's persisted create. Another Account
            // must receive its declared HTTP read (including access/revision),
            // never the previous Account's local persistence fixture.
            if (artifactId?.startsWith('00000000-0000-4000-8000-100')
                && getStorage().getState().profileScope?.accountId === 'account-a') {
                const response = (await editorArtifacts.handle(path, init))!;
                if (method !== 'GET' || !response.ok) return response;
                const stored = editorArtifacts.read(artifactId);
                if (stored?.owner?.kind !== 'team') return response;
                const row = projectArtifactBoundaryReadRow(stored);
                return Response.json(ArtifactHttpReadV1Schema.parse(projectTeamArtifact(row)));
            }
            // A derived id (UUID version 8, such as a Workflow's public copy) exists only once something stored it.
            if (artifactId && method === 'GET' && /^[0-9a-f]{8}-[0-9a-f]{4}-8/.test(artifactId)) {
                return (await editorArtifacts.handle(path, init))!;
            }
            // The external Home serves the test's current stored revision on
            // every read. Its typed Artifact producer supplies the opaque
            // bytes; real Action policy, identity and content opening run above it.
            const transport = createWorkflowActionHttpTransport({ accountId: () => getStorage().getState().profileScope?.accountId ?? 'account-a',
                fixtureResponse: async (actionId, request) => {
                    if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
                    if (actionId === 'workflow.definition.get') return { ok: true,
                        result: await definitionActions.get(WorkflowDefinitionGetRequestV1Schema.parse(request)) };
                    if (actionId === 'workflow.definition.delete') return { ok: true, result: await definitionActions.delete() };
                    throw new Error(`Unexpected fixture HTTP action: ${actionId}`);
                } });
            const response = await transport.fetch(input, init);
            if (artifactId && method === 'GET' && response.ok) {
                const produced = artifactResponseSchema.parse(await response.clone().json());
                if (corruptStoredHeader) produced.header = encodePlainArtifactStoredContent({ kind: 'invalid-workflow-header' });
                await editorArtifacts.handle('/v1/artifacts', { method: 'POST', body: JSON.stringify(produced) });
                const stored = editorArtifacts.read(produced.id);
                if (!stored) throw new Error('Expected the seeded Artifact row');
                editorArtifacts.replaceStoredRow({ ...stored, ...produced });
                return Response.json(produced);
            }
            return response;
        }
        return Response.json({}, { status: 404 });
    };
    editorAccount = await restoreServerAccountForTest({ serverUrl: 'https://server-a', accountId: 'account-a',
        credentials: editorCredentials, request: editorHomeRequest });
    if (editorAccount.home.id !== 'server-a') throw new Error('Editor fixture must use its real saved Home id');
    expect(getStorage().getState().profileScope).toEqual({ serverId: 'server-a', accountId: 'account-a' });
    // The new Save consumer uses the real Account-memory runtime. Supply only
    // its prepared HTTP persistence boundary, sharing the canonical testkit CAS.
    rejectProjectMemoryWrite = false;
    refuseMemoryRead = false;
    memoryWriteRejected = createDeferred<void>();
    preparedMemoryMode = 'plain';
    preparedMemorySettings = AccountSettingsV2GetResponseSchema.parse({ content: null, version: 0 });
    personalMemoryHttp = createAuthoringMemoryHttpBoundary();
    personalMemoryRequests.length = 0;
    const prepareRequest = apiSocket.createRequestForPreparedTarget.bind(apiSocket);
    const preparedRequestSpy = vi.spyOn(apiSocket, 'createRequestForPreparedTarget').mockImplementation((target) => {
        const request = prepareRequest(target);
        async function readMemoryResponse(path: string, init?: RequestInit) {
            if (path === '/v1/account/encryption') return Response.json({ mode: preparedMemoryMode, updatedAt: 1 });
            if (path === '/v2/account/settings') return Response.json(preparedMemorySettings);
            if (path.startsWith('/v1/account/authoring-memory')) return handlePersonalMemoryHttp(new URL(path, target.endpoint), init);
            return undefined;
        }
        function requestWithMemory(path: string, init?: RequestInit, options?: ServerFetchOptions): Promise<Response>;
        function requestWithMemory<T>(path: string, init: RequestInit | undefined, options: ServerFetchOptions | undefined,
            consumeResponse: (response: Response) => Promise<T>): Promise<T>;
        async function requestWithMemory<T>(path: string, init?: RequestInit, options?: ServerFetchOptions,
            consumeResponse?: (response: Response) => Promise<T>): Promise<Response | T> {
            const response = await readMemoryResponse(path, init);
            if (consumeResponse) return response ? consumeResponse(response) : request(path, init, options, consumeResponse);
            return response ?? request(path, init, options);
        }
        return requestWithMemory;
    });
    onTestFinished(() => {
        preparedRequestSpy.mockRestore();
    });
});

afterEach(async () => {
    await standardCleanup();
    vi.unstubAllGlobals();
    await editorAccount?.dispose();
    editorAccount = undefined;
    Object.assign(memoryRuntime, originalMemoryRuntime);
    for (const dispose of draftActionHomeDisposers.splice(0)) await dispose();
    restoreActionExecutorLoader?.();
    restoreActionExecutorLoader = undefined;
    restoreWebGlobals?.();
    restoreWebGlobals = undefined;
    if (nativeRouteBoundary.platform === 'ios') resetServerFeaturesClientForTests();
});

beforeEach(() => {
    const localStorage = getPersistenceStorage();
    for (const key of localStorage.getAllKeys()) if (key.startsWith(WORKFLOW_DEVICE_DRAFT_PREFIX)) localStorage.delete(key);
});

describe('unresolved editor create identity (FIX194)', () => {
    const definition = () => createWorkflowDefinitionFixture({ defaults: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    } });
    const newSource = (name = 'Unresolved first Save') => ({ kind: 'new' as const,
        definitionDraftSeedId: storeWorkflowDefinitionDraftSeed({ name, definition: definition() }) });
    const createdRows = () => editorArtifacts.list().filter(row => row.id.startsWith('00000000-0000-4000-8000-100'));
    async function save() {
        let result: unknown;
        await act(async () => { result = await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {}); });
        return result;
    }
    async function copy() {
        await act(async () => { readBodyProps()!.onSaveAsCopy!(); });
        await vi.waitFor(() => expect(readBodyProps()!.savePending).toBe(false));
    }
    async function expectStored(id: string, title: string) {
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const stored = await getWorkflowDefinition({ definitionId: id });
        expect(stored.metadata.title).toBe(title);
        return stored;
    }

    it('keeps an unresolved native Events seed editable instead of saving a manual workflow in the full editor', async () => {
        const nativeEvent = { key: 'presence', kind: 'machine', machineId: 'offline-machine', event: 'offline',
            sourceRevision: 999_999, occurredAt: 10, coverage: 'live' } as const;
        const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed({ name: 'A Machine went offline', definition: definition(), nativeEvent });
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId }} />);
        expect(await save()).toMatchObject({ status: 'refused', reason: 'workflow_trigger_setup_required' });
        expect(createdRows()).toEqual([]);
        expect(readBodyProps()!.currentWorkflowRef).toBeNull();
        expect(readBodyProps()!.draftStore.get().blocks).toEqual(definition().blocks);

        await copy();
        expect(createdRows()).toHaveLength(1);
        await expectStored(createdDefinitionId(), 'A Machine went offline');
        expect(editorAutomations.creates).toEqual([]);
    });

    it('saves and reopens a corrected draft after the missing reading Action refuses Create', async () => {
        const title = 'Corrected reading recovery';
        const reading = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, blocks: [{
            kind: 'action', id: 'preview', actionId: WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1,
            input: {
                source: { kind: 'literal', value: { action: { pluginId: 'example.dispatch-board', localId: 'read-series' },
                    inputs: { depot: 'east' }, measure: 'dispatched', unit: 'parcels', subject: 'east', granularity: 'day', rangeInput: 'window' } },
                previewTo: { kind: 'literal', value: 7_000_000_000 },
                kind: { kind: 'literal', value: 'threshold' }, seasonality: { kind: 'literal', value: 'none' },
                direction: { kind: 'literal', value: 'above' }, threshold: { kind: 'literal', value: 25 },
            },
        }] });
        const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed({ name: title, definition: reading });
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId }} />);

        expect(await save()).toMatchObject({ status: 'refused', reason: 'target_unavailable' });
        expect(createdRows()).toEqual([]);
        expect(definitionActions.create).not.toHaveBeenCalled();

        const wait = { kind: 'wait', id: 'continue', document: { text: 'Continue manually', references: [], attachments: [] } } satisfies WorkflowEditorDraft['blocks'][number];
        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), blocks: [wait] }));
        await screen.pressByTestIdAsync('workflow-editor-save-retry');
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus).toMatchObject({ kind: 'saved' }));

        expect(definitionActions.create).toHaveBeenCalledTimes(1);
        expect(definitionActions.update).not.toHaveBeenCalled();
        const id = createdDefinitionId();
        expect(createdRows().map(row => row.id)).toEqual([id]);
        expect((await expectStored(id, title)).definition.blocks).toMatchObject([wait]);
        await screen.unmount();
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: id }} />);
        await vi.waitFor(() => expect(readBodyProps()?.draftStore.get().blocks).toMatchObject([wait]));
    });

    it('saves a named draft after refusing a whitespace-only title', async () => {
        await renderScreen(<WorkflowEditorHostScreen source={newSource('   ')} />);
        expect(await save()).toMatchObject({ status: 'refused' });
        expect(createdRows()).toEqual([]);
        expect(definitionActions.create).not.toHaveBeenCalled();

        const title = 'Named after refusal';
        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: title }));
        expect(await save()).toMatchObject({ status: 'applied' });
        expect(definitionActions.create).toHaveBeenCalledTimes(1);
        expect(definitionActions.update).not.toHaveBeenCalled();
        const id = createdDefinitionId();
        expect(createdRows().map(row => row.id)).toEqual([id]);
        await expectStored(id, title);
    });

    it.each(['Save', 'Copy'] as const)('%s retries a committed POST after failed recovery reads with exactly one new Artifact', async kind => {
        await renderScreen(<WorkflowEditorHostScreen source={kind === 'Copy'
            ? { kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID } : newSource()} />);
        loseArtifactCreateAcknowledgement = true;
        if (kind === 'Copy') await copy();
        else expect(await save()).toMatchObject({ status: 'refused', reason: 'storage_unavailable' });
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'failed' });
        const id = createdDefinitionId();
        expect(createdRows().map(row => row.id)).toEqual([id]);
        expect(artifactReads).toContain(id);
        refuseArtifactRead = false;
        if (kind === 'Copy') await copy();
        else expect(await save()).toMatchObject({ status: 'applied' });
        expect(createdRows().map(row => row.id)).toEqual([id]);
        expect(readBodyProps()!.currentWorkflowRef).toBe(id);
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' });
        await expectStored(id, kind === 'Copy' ? 'Saved workflow' : 'Unresolved first Save');
    });

    it.each(['Save', 'Copy'] as const)('%s retains a pre-effect refusal identity and saves later edits to that same Artifact', async kind => {
        await renderScreen(<WorkflowEditorHostScreen source={kind === 'Copy'
            ? { kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID } : newSource()} />);
        refuseArtifactCreate = true;
        if (kind === 'Copy') await copy();
        else expect(await save()).toMatchObject({ status: 'refused', reason: 'storage_unavailable' });
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'failed' });
        const id = createdDefinitionId();
        expect(createdRows()).toHaveLength(0);
        await act(async () => { readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Edited after refusal' }); });
        refuseArtifactCreate = false;
        expect(await save()).toMatchObject({ status: 'applied' });
        expect(createdRows().map(row => row.id)).toEqual([id]);
        await expectStored(id, 'Edited after refusal');
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.dirty).toBe(false);
    });

    it.each(['Save', 'Copy'] as const)('%s reconciles its original content before updating edits made during uncertainty', async kind => {
        await renderScreen(<WorkflowEditorHostScreen source={kind === 'Copy'
            ? { kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID } : newSource()} />);
        loseArtifactCreateAcknowledgement = true;
        if (kind === 'Copy') await copy(); else await save();
        const id = createdDefinitionId();
        const originalRequest = definitionActions.create.mock.lastCall?.[0];
        const original = readBodyProps()!.draftStore.get();
        await act(async () => {
            readBodyProps()!.onChange({ ...original, name: 'Edited while uncertain', blocks: original.blocks.map(block => block.kind === 'step'
                ? { ...block, document: { ...block.document, text: 'New prompt after uncertain save' } } : block) });
            readBodyProps()!.onChangeDescription!('New description after uncertain save');
        });
        refuseArtifactRead = false;
        expect(await save()).toMatchObject({ status: 'applied' });
        expect(definitionActions.create.mock.calls.map(([request]) => request)).toEqual([originalRequest, originalRequest]);
        expect(createdRows().map(row => row.id)).toEqual([id]);
        const stored = await expectStored(id, 'Edited while uncertain');
        expect(stored.metadata.description).toBe('New description after uncertain save');
        expect(stored.definition.blocks[0]).toMatchObject({ document: { text: 'New prompt after uncertain save' } });
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.dirty).toBe(false);
    });

    it.each([
        { destination: 'yours', losesReply: false },
        { destination: workflowOtherTeam.id, losesReply: false },
        { destination: 'yours', losesReply: true },
        { destination: workflowOtherTeam.id, losesReply: true },
    ])('saves to the newly selected owner ($destination, lost reply: $losesReply)', async ({ destination, losesReply }) => {
        const serverId = editorAccount!.home.id;
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready',
            features: createRootLayoutFeaturesResponse({ features: { teams: { enabled: true } } }) } });
        const source = { ...newSource('Original Team draft'), teamCreation: { serverId, teamId: workflowRouteTeam.id } };
        const screen = await renderScreen(<WorkflowEditorHostScreen source={source} />);

        refuseArtifactCreate = !losesReply;
        loseArtifactCreateAcknowledgement = losesReply;
        await saveDirectlyFromUi();
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'failed' });
        const originalId = createdDefinitionId();
        expect(definitionActions.create.mock.lastCall?.[0].owner).toEqual({ kind: 'team', teamId: workflowRouteTeam.id });
        expect(createdRows().map(row => row.id)).toEqual(losesReply ? [originalId] : []);

        await screen.pressByTestIdAsync('workflow-editor:create-owner.trigger');
        const option = `workflow-editor:create-owner:${destination}`;
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(option)).not.toBeNull());
        await screen.pressByTestIdAsync(option);
        const owner = destination === 'yours' ? undefined : { kind: 'team', teamId: destination };
        await waitForHomeGovernance(() => expect(readBodyProps()?.createOwnerField).toMatchObject({ props: { owner } }));
        const first = readBodyProps()!.draftStore.get();
        await act(async () => readBodyProps()!.onChange({ ...first, name: 'New destination draft',
            blocks: first.blocks.map(block => block.kind === 'step'
                ? { ...block, document: { ...block.document, text: 'Prompt for the new destination' } } : block) }));
        refuseArtifactCreate = false;
        refuseArtifactRead = false;
        await saveDirectlyFromUi();
        expect(definitionActions.create.mock.lastCall?.[0].owner).toEqual(owner);
        const destinationId = createdDefinitionId();
        expect(destinationId).not.toBe(originalId);
        expect(definitionActions.create.mock.lastCall?.[0]).toMatchObject({ metadata: { title: 'New destination draft' } });
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' });
        expect(createdRows().map(row => row.id)).toEqual(losesReply ? [originalId, destinationId] : [destinationId]);
        expect(definitionActions.update).not.toHaveBeenCalled();
        await screen.unmount();

        if (losesReply) {
            const original = await expectStored(originalId, 'Original Team draft');
            expect(original.definition.blocks[0]).toMatchObject({
                document: { text: first.blocks[0]?.kind === 'step' ? first.blocks[0].document.text : undefined },
            });
        }
        const stored = await expectStored(destinationId, 'New destination draft');
        expect(stored.definition.blocks[0]).toMatchObject({ document: { text: 'Prompt for the new destination' } });
        const reopened = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: destinationId }} />);
        await vi.waitFor(() => expect(readBodyProps()?.draftStore.get().name).toBe('New destination draft'));
        await reopened.unmount();
    });

    it('reconciles an unacknowledged Team create after another destination refuses Save', async () => {
        const serverId = editorAccount!.home.id;
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready',
            features: createRootLayoutFeaturesResponse({ features: { teams: { enabled: true } } }) } });
        const source = { ...newSource('Original Team draft'), teamCreation: { serverId, teamId: workflowRouteTeam.id } };
        const screen = await renderScreen(<WorkflowEditorHostScreen source={source} />);
        const selectTeam = async (teamId: string) => {
            await screen.pressByTestIdAsync('workflow-editor:create-owner.trigger');
            const option = `workflow-editor:create-owner:${teamId}`;
            await waitForHomeGovernance(() => expect(screen.findHostByTestId(option)).not.toBeNull());
            await screen.pressByTestIdAsync(option);
            await waitForHomeGovernance(() => expect(readBodyProps()?.createOwnerField).toMatchObject({
                props: { owner: { kind: 'team', teamId } },
            }));
        };

        loseArtifactCreateAcknowledgement = true;
        await saveDirectlyFromUi();
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'failed' });
        const originalId = createdDefinitionId();
        expect(createdRows().map(row => row.id)).toEqual([originalId]);

        await selectTeam(workflowOtherTeam.id);
        refuseArtifactCreate = true;
        await saveDirectlyFromUi();
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'failed' });
        expect(definitionActions.create.mock.lastCall?.[0].owner).toEqual({ kind: 'team', teamId: workflowOtherTeam.id });
        expect(createdDefinitionId()).not.toBe(originalId);
        expect(createdRows().map(row => row.id)).toEqual([originalId]);

        await selectTeam(workflowRouteTeam.id);
        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Final Team draft' }));
        refuseArtifactCreate = false;
        refuseArtifactRead = false;
        await saveDirectlyFromUi();
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' });
        expect(createdRows().map(row => row.id)).toEqual([originalId]);
        expect(createdDefinitionId()).toBe(originalId);
        expect(readBodyProps()!.currentWorkflowRef).toBe(originalId);
        await screen.unmount();

        const reopened = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: originalId }} />);
        await vi.waitFor(() => expect(readBodyProps()?.draftStore.get().name).toBe('Final Team draft'));
        await reopened.unmount();
    });

    it('saves the original after discarding a refused Copy in place', async () => {
        await renderRunEditor(<WorkflowEditorHostScreen source={newSource('Original workflow')} />);
        await saveDirectlyFromUi();
        const originalId = createdDefinitionId();
        const source = { kind: 'saved', definitionId: originalId } as const;
        await expectStored(originalId, 'Original workflow');
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
        const baseline = readBodyProps()!.draftStore.get();
        await act(async () => {
            readBodyProps()!.onChange({ ...baseline, name: 'Abandoned Copy' }, 'Rename');
            readBodyProps()!.onCommitChange?.();
        });
        refuseArtifactCreate = true;
        await copy();
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'failed' });
        expect(createdRows().map(row => row.id)).toEqual([originalId]);

        await screen.pressByTestIdAsync('workflow-editor-menu.trigger');
        await vi.waitFor(() => expect(screen.findHostByTestId('workflow-editor-menu-discard-changes')).not.toBeNull());
        await screen.pressByTestIdAsync('workflow-editor-menu-discard-changes');
        await vi.waitFor(() => expect(readBodyProps()!.draftStore.get()).toEqual(baseline));
        await act(async () => {
            readBodyProps()!.onChange({ ...baseline, name: 'New edit to the source' }, 'Rename');
            readBodyProps()!.onCommitChange?.();
        });
        refuseArtifactCreate = false;
        definitionActions.create.mockClear();
        await screen.pressByTestIdAsync('workflow-editor-save');
        await vi.waitFor(() => expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' }));

        expect(definitionActions.create).not.toHaveBeenCalled();
        expect(definitionActions.update).toHaveBeenCalledTimes(1);
        expect(definitionActions.update.mock.calls[0]?.[0]).toMatchObject({
            definitionId: originalId, metadata: { title: 'New edit to the source' },
        });
        await expectStored(originalId, 'New edit to the source');
        await screen.unmount();
        const reopened = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
        await vi.waitFor(() => expect(readBodyProps()?.draftStore.get().name).toBe('New edit to the source'));
        await reopened.unmount();
    });

    it('retires a refused create when discarding from a retained tab', async () => {
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={newSource('Retained draft')} />);
        refuseArtifactCreate = true;
        await saveDirectlyFromUi();
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'failed' });
        const discardedId = createdDefinitionId();

        let left = false;
        await act(async () => { void runGuardedNavigation(() => { left = true; }); });
        await pressAlertButton('destructive');
        expect(left).toBe(true);
        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'After Discard' }));
        refuseArtifactCreate = false;
        await saveDirectlyFromUi();

        const newId = createdDefinitionId();
        expect(newId).not.toBe(discardedId);
        expect(createdRows().map(row => row.id)).toEqual([newId]);
        await expectStored(newId, 'After Discard');
        await screen.unmount();
    });

    it('a deliberate Copy has a separate retained create identity from an unresolved first Save', async () => {
        await renderScreen(<WorkflowEditorHostScreen source={newSource()} />);
        loseArtifactCreateAcknowledgement = true;
        await save();
        const firstId = createdDefinitionId();
        refuseArtifactRead = false;
        loseArtifactCreateAcknowledgement = true;
        await copy();
        const copyId = createdDefinitionId();
        expect(copyId).not.toBe(firstId);
        refuseArtifactRead = false;
        expect(await save()).toMatchObject({ status: 'applied' });
        expect(createdRows().map(row => row.id)).toEqual([firstId, copyId]);
        await expectStored(copyId, 'Unresolved first Save');
        // Once acknowledged, another deliberate Copy is a new user intent.
        await copy();
        expect(createdRows()).toHaveLength(3);
        expect(createdDefinitionId()).not.toBe(copyId);
    });

    it.each(['source', 'Account'] as const)('retires unresolved create custody on %s replacement', async replacement => {
        const source = newSource();
        const screen = await renderScreen(<WorkflowEditorHostScreen source={source} />);
        loseArtifactCreateAcknowledgement = true;
        await save();
        const firstId = createdDefinitionId();
        if (replacement === 'Account') {
            await act(async () => { switchEditorAccountScope({ serverId: 'server-a', accountId: 'account-b' }); });
            expect(readBodyProps()).toBeNull();
            await act(async () => { switchEditorAccountScope({ serverId: 'server-a', accountId: 'account-a' }); });
        }
        refuseArtifactRead = false;
        await screen.update(<WorkflowEditorHostScreen source={newSource('Replacement document')} />);
        expect(await save()).toMatchObject({ status: 'applied' });
        const replacementId = createdDefinitionId();
        expect(replacementId).not.toBe(firstId);
        expect(createdRows().map(row => row.id)).toEqual([firstId, replacementId]);
        await expectStored(firstId, 'Unresolved first Save');
        await expectStored(replacementId, 'Replacement document');
    });

    it('the real owner/storage seam distinguishes recovery with the wrong id', async () => {
        await renderScreen(<WorkflowEditorHostScreen source={newSource()} />);
        loseArtifactCreateAcknowledgement = true;
        await save();
        const original = definitionActions.create.mock.calls.at(-1)![0];
        refuseArtifactRead = false;
        const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const wrongId = '00000000-0000-4000-8000-100999999999';
        await act(async () => { await createWorkflowDefinition({ ...original, definitionId: wrongId }); });
        expect(createdRows().map(row => row.id)).toEqual([original.definitionId, wrongId]);
        expect(await save()).toMatchObject({ status: 'applied' });
        expect(createdRows().map(row => row.id)).toEqual([original.definitionId, wrongId]);
    });
});

it('types in a step and in the name without re-rendering the page header, Add menus, other steps or the value line', async () => {
    const step = (id: string, text: string) => ({ kind: 'step' as const, id, document: { text, references: [], attachments: [] },
        input: [], result: { kind: 'text' as const } });
    const seedId = storeWorkflowDefinitionDraftSeed({ name: 'Typing', definition: createWorkflowDefinitionFixture({
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
        blocks: [step('first', 'Analyze the repository'), step('second', 'Summarize the findings'), step('third', 'Report back')] }) });
    const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId: seedId }} />);
    // The body's draft as the host hands it over (a store now; a value before).
    const readDraft = (): WorkflowEditorDraft => {
        const props = readBodyProps()! as WorkflowEditorBodyProps & { draft?: WorkflowEditorDraft };
        return props.draftStore?.get() ?? props.draft!;
    };
    const typePrompt = async (text: string) => act(async () => {
        const draft = readDraft();
        readBodyProps()!.onChange({ ...draft, blocks: draft.blocks.map(block => block.id === 'first' && block.kind === 'step'
            ? { ...block, document: { ...block.document, text } } : block) }, 'Edit prompt', false);
    });
    const typeName = async (name: string) => act(async () => { readBodyProps()!.onChange({ ...readDraft(), name }, 'Rename', false); });
    const chrome = (pattern: RegExp) => [...nativeViewRenders].filter(([id]) => pattern.test(id)).reduce((sum, [, count]) => sum + count, 0);
    const measure = () => ({
        header: chrome(/^workflow-editor-header/),
        valueLine: chrome(/^workflow-editor-(how-where|when|undo|redo)/),
        addMenus: chrome(/add/i),
        otherSteps: chrome(/(second|third)/),
        all: [...nativeViewRenders.values()].reduce((sum, count) => sum + count, 0),
    });
    // The first keystroke also makes the draft unsaved; the steady keystrokes after it are measured.
    await typePrompt('Analyze the repository!');
    await flushHookEffects({ frames: 1 });
    nativeViewRenders.clear();
    for (const text of ['Analyze the repository!!', 'Analyze the repository!!!', 'Analyze the repository!!!!']) {
        await typePrompt(text);
        await flushHookEffects({ frames: 1 });
    }
    const prompt = measure();
    console.info('P03-WORKFLOWS3 prompt keystrokes (3)', prompt, [...nativeViewRenders.keys()].slice(0, 40));
    await typeName('Typingx');
    await flushHookEffects({ frames: 1 });
    nativeViewRenders.clear();
    for (const name of ['Typingxy', 'Typingxyz', 'Typingxyzw']) {
        await typeName(name);
        await flushHookEffects({ frames: 1 });
    }
    const name = measure();
    console.info('P03-WORKFLOWS3 name keystrokes (3)', name, [...nativeViewRenders.keys()].slice(0, 40));
    expect(readDraft().name).toBe('Typingxyzw');
    expect({ header: prompt.header, valueLine: prompt.valueLine, addMenus: prompt.addMenus, otherSteps: prompt.otherSteps })
        .toEqual({ header: 0, valueLine: 0, addMenus: 0, otherSteps: 0 });
    expect({ valueLine: name.valueLine, addMenus: name.addMenus, otherSteps: name.otherSteps })
        .toEqual({ valueLine: 0, addMenus: 0, otherSteps: 0 });
    await screen.unmount();
});

it('redraws the canvas cards that a rename, a moved step and Undo concern', async () => {
    const step = (id: string, name: string) => ({ kind: 'step' as const, id, name, document: { text: name, references: [], attachments: [] },
        input: [], result: { kind: 'text' as const } });
    const seedId = storeWorkflowDefinitionDraftSeed({ name: 'Redraw', definition: createWorkflowDefinitionFixture({
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
        blocks: [step('first', 'Analyze'), step('second', 'Summarize'), step('third', 'Report')] }) });
    const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId: seedId }} />);
    const card = (id: string) => {
        const label = screen.findHostByTestId(`workflow-editor-flow-node-${id}-label`);
        if (!label) throw new Error(`No canvas card for ${id}`);
        return label.findAllByType('Text').flatMap(collectNodeText).join(' ').replace(/\s+/g, ' ').trim();
    };
    const edit = async (blocks: (current: WorkflowEditorDraft['blocks']) => WorkflowEditorDraft['blocks'], label: string) => act(async () => {
        const draft = readBodyProps()!.draftStore.get();
        readBodyProps()!.onChange({ ...draft, blocks: blocks(draft.blocks) }, label);
    });
    const undo = async () => act(async () => { readBodyProps()!.history!.undo(); });
    const cards = () => ['first', 'second', 'third'].map(card);
    const original = cards();
    expect(original).toEqual(['Analyze 1', 'Summarize 2', 'Report 3']);

    await edit(blocks => blocks.map(block => block.id === 'second' ? { ...block, name: 'Condense' } : block), 'Rename step');
    expect(cards()).toEqual(['Analyze 1', 'Condense 2', 'Report 3']);
    await undo();
    expect(cards()).toEqual(original);

    await edit(([first, second, third]) => [first!, third!, second!], 'Move step');
    expect(cards()).toEqual(['Analyze 1', 'Summarize 3', 'Report 2']);
    await undo();
    expect(cards()).toEqual(original);
    await screen.unmount();
});

it.each(['/repo/ review', '/repo/ review '])('runs the Workflow in the folder %j carried over from New Session', async (directory) => {
    await prepareRunAdmissionFixture();
    const machineId = 'machine-1';
    setEditorMachines([createMachineFixture({ id: machineId, activeAt: Date.now() })]);
    const prompt = 'Summarize outstanding review requests';
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
    const trigger = { kind: 'schedule' as const, enabled: true,
        schedule: { kind: 'cron' as const, scheduleExpr: '0 9 * * 1-5', everyMs: null, timezone: 'UTC' } };
    const authoring = buildNewSessionAuthoringDraftFromResolvedInputs({ prompt, agentTarget, directory,
        executionTarget: { kind: 'machine', target: { serverId: 'server-a', machineId } },
        checkoutCreationDraft: null, connectedServices: null });
    const seed = buildNewSessionAutomationHandoffSeed({ draftId: 'new-session-weekdays', authoring, automation: {
        name: 'Weekday reviews', description: '', enabled: true, triggers: [{ clientId: 'weekday-reviews', definition: trigger }],
    } });
    if (seed.kind !== 'ready') throw new Error(seed.reason);
    const seedId = storeNewSessionAutomationHandoffSeed(seed);
    const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new', newSessionDraftSeedId: seedId }} />);
    try {
        const body = readBodyProps()!;
        expect(body.draftStore.get()).toMatchObject({ defaults: { agentTarget }, blocks: [{ document: { text: prompt } }] });
        expect(body.hasTriggerRow!('weekday-reviews')).toBe(true);
        await act(async () => body.onRunNow!());
        await vi.waitFor(() => expect(runStartSpy).toHaveBeenCalledOnce());
        expect(runStartSpy.mock.calls[0]?.[1]).toMatchObject({
            externalActionTarget: { kind: 'machine', machineId, project: { directory } },
        });
    } finally { await screen.unmount(); }
});

// Owner 12-14: a step says which approval profile it really gets, from every way this Workflow starts.
it('tells its steps how the workflow starts, with what was chosen on each trigger', async () => {
    const definition = createWorkflowDefinitionFixture({ defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } });
    const open = async (defaultApprovalProfileId?: string | null) => {
        const seedId = storeNewSessionAutomationHandoffSeed({
            name: 'Answer reviews', description: null, enabled: true,
            draft: buildWorkflowEditorDraftFromDefinition({ draftId: `answer-reviews-${String(defaultApprovalProfileId)}`, name: 'Answer reviews', definition }),
            project: { machineId: 'machine-a', directory: '/repo' },
            triggers: [{ clientId: 'review-comments', definition: { kind: 'prComment', enabled: true,
                pullRequest: { repository: 'happier-dev/happier', number: 42 },
                ...(defaultApprovalProfileId === undefined ? {} : { defaultApprovalProfileId }) } }],
        });
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new', newSessionDraftSeedId: seedId }} />);
        await vi.waitFor(() => expect(readBodyProps()?.hasTriggerRow?.('review-comments')).toBe(true));
        return screen;
    };
    const starts = () => readBodyProps()!.approvals?.starts;
    const unchosen = await open();
    expect(starts()).toEqual([{}, {}]);
    await unchosen.unmount();
    const chosen = await open(null);
    expect(starts()).toEqual([{}, { trigger: null }]);
    await chosen.unmount();
});

it('opens an editor-local workflow seed without waiting for the Session draft collection', async () => {
    const seedId = storeWorkflowDefinitionDraftSeed({ name: 'Retained seed', definition: createWorkflowDefinitionFixture() });
    getStorage().setState({ isDataReady: true, isSessionDraftsReady: false });
    const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId: seedId }} />);
    expect(readBodyProps()?.draftStore.get().name).toBe('Retained seed');
    const draftId = readBodyProps()?.draftStore.get().draftId;
    await act(async () => { getStorage().setState({ isSessionDraftsReady: true }); });
    expect(readBodyProps()?.draftStore.get().name).toBe('Retained seed');
    expect(readBodyProps()?.draftStore.get().draftId).toBe(draftId);
    await screen.unmount();
});

it('opens a saved definition entered before Account readiness without a library visit', async () => {
    const { disconnectActiveServerConnection, restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    await disconnectActiveServerConnection();
    // Hold restoration until after observing the initial editor. AuthProvider would
    // otherwise reconcile persisted Home credentials as soon as it mounts.
    const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />,
        { initialCredentials: null });
    expect(screen.findByTestId('workflow-editor-loading')).not.toBeNull();
    expect(readBodyProps()).toBeNull();
    expect(definitionActions.get).not.toHaveBeenCalled();
    await act(async () => { await restoreConnectionToActiveServer(editorCredentials); });
    await waitForHomeGovernance(() => expect(readBodyProps()?.draftStore.get().name).toBe('Saved workflow'));
    expect(readBodyProps()?.saveStatus?.kind).toBe('saved');
    expect(definitionActions.get).toHaveBeenCalledWith({ definitionId: SAVED_TRIGGER_WORKFLOW_ID });
    expect(definitionActions.create).not.toHaveBeenCalled();
    expect(definitionActions.update).not.toHaveBeenCalled();
    await screen.unmount();
});

/** The editor also reads trigger sets and their Runs with POST; only the rest changes a set. */
function isAutomationSetWrite({ path, method }: Readonly<{ path: string; method: string }>): boolean {
    return method !== 'GET' && path.startsWith('/v3/automations')
        && !path.startsWith('/v3/automations/query') && !path.startsWith('/v3/automations/runs/');
}

/** The Store answers the listing on its own; a version's content is a second read. */
function serveWeeklyReviewListing(source: Readonly<{ sourceId: string; itemId: string }>, publication: unknown, paths: string[]) {
    const listing = '/v1/community-index/listings/weekly-review';
    const summary = { sourceId: source.sourceId, itemId: source.itemId, kind: 'workflow', title: 'Weekly review version two', version: '2' };
    return (request: Readonly<{ method: string; path: string; body?: unknown }>): Response | undefined => {
        if (request.path === COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1 && request.method === 'POST') {
            paths.push(`POST ${request.path}`);
            return createCommunityIndexUpdatesFixtureResponse(request.body, slug =>
                slug === source.itemId ? { slug, status: 'live', kind: 'workflow', version: summary.version } : undefined);
        }
        if (!request.path.startsWith(listing)) return undefined;
        paths.push(`${request.method} ${request.path}`);
        if (request.method !== 'GET') return undefined;
        if (request.path === listing) return Response.json({ status: 'live', summary, markdownDescription: '', galleryKeys: [],
            cover: null, creatorAccountId: null, versions: [] });
        return request.path === `${listing}/versions/2` ? Response.json({ summary, payload: publication, fetchedAt: 1 }) : undefined;
    };
}

it('names the unreadable Preset and its Defaults field after a refused Team Workflow Save', async () => {
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
    const definition = createCompleteWorkflowDefinitionFixture();
    const boundary = await serveMountedDraftActionHome(definition, true, undefined, undefined, 'plain',
        [], [], undefined, undefined, undefined, undefined, {
            handle(path, init) {
                const url = new URL(path, 'https://workflow-mcp.test');
                if (url.pathname === '/v1/artifacts' && init?.method === 'GET'
                    && url.searchParams.get('sharedWithTeamId') === workflowRouteTeam.id) {
                    return Promise.resolve(createArtifactListHttpResponse(url, []));
                }
                return artifacts.handle(path, init);
            },
        });
    const owner = { kind: 'team', teamId: workflowRouteTeam.id } as const;
    const { ownerAccountId, ...stored } = boundary.artifact;
    artifacts.replaceStoredRow({ ...stored, owner, bodyWrittenBy: ownerAccountId });
    artifacts.seedAccountGrant(stored.id, ownerAccountId, 'edit');
    const presetId = 'private-release-preset';
    const presetName = 'Personal release preset';
    const { LAUNCH_PROFILE_ARTIFACT_KIND_V1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
    artifacts.replaceStoredRow({
        ...boundary.artifact,
        id: 'private-release-preset-artifact',
        kindHint: LAUNCH_PROFILE_ARTIFACT_KIND_V1,
        header: encodePlainArtifactStoredContent({ kind: LAUNCH_PROFILE_ARTIFACT_KIND_V1, profileId: presetId, name: presetName }),
    });
    const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
    await waitForHomeGovernance(() => expect(readBodyProps()?.saveStatus.kind).toBe('saved'));
    const edit = (name: string, profileId?: string) => act(async () => {
        const body = readBodyProps()!;
        const draft = body.draftStore.get()!;
        body.onChange({ ...draft, name, defaults: { ...draft.defaults, profileId } });
    });
    const title = 'Team release workflow';
    await edit(title);
    await saveDirectlyFromUi();
    await waitForHomeGovernance(() => expect(readBodyProps()?.saveStatus.kind).toBe('saved'));
    const accepted = artifacts.read(SAVED_TRIGGER_WORKFLOW_ID);
    expect(accepted?.bodyVersion).toBe(2);

    await edit(title, presetId);
    await saveDirectlyFromUi();
    await waitForHomeGovernance(() => expect(readBodyProps()?.saveStatus.kind).toBe('failed'));
    expect(artifacts.read(SAVED_TRIGGER_WORKFLOW_ID)).toEqual(accepted);
    expect(readBodyProps()?.draftStore.get()?.defaults.profileId).toBe(presetId);
    const banner = screen.findByTestId('workflow-editor-save-reason')?.props.children;
    expect(banner).toContain(presetName);
    expect(banner).toContain(
        t('workflows.page.saveStatus.compareFieldOf', {
            part: presetName, field: [t('workflows.editor.defaultsTitle'), t('artifacts.teamReferences.kinds.preset')].join(' · '),
        }),
    );
});

/** Account HTTP boundary; Workflow admission, codecs and Artifact CAS stay real. */
async function serveMountedDraftActionHome(definition = createWorkflowDefinitionFixture({ defaults: {
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
} }), includeSavedArtifact = true, serverIdentityId?: string, settings?: Readonly<Record<string, unknown>>, accountMode: 'plain' | 'e2ee' = 'plain',
    triggerEvents: readonly Readonly<{ event: { pluginId: string; localId: string }; payloadSchema: PluginJsonSchemaV2 }>[] = [],
    sourceRuns: readonly ReturnType<typeof createWorkflowRunSummaryFixture>[] = [],
    actionIndex?: ReturnType<typeof ActionAutomationIndexV1Schema.parse> | 'unavailable' | (() => Promise<Response>),
    publicFeatures?: () => Promise<Response> | undefined,
    actionCheck?: Readonly<{
        definition: AutomationDefinitionDetail;
        admit(input: AutomationActionAdmitRequestV1): AutomationActionAdmitResultV1;
    }>,
    registry?: Readonly<{
        source: RegistrySourceV1;
        handleRequest(request: Readonly<{ method: string; path: string; body?: unknown }>): Response | undefined;
    }>, artifactHttp?: Pick<ArtifactStoreBoundary, 'handle'>) {
    // The memory writer has a prepared HTTP boundary as well as the Home's
    // ordinary transport. Both consume this fixture's same explicit policy.
    preparedMemoryMode = accountMode;
    if (settings) preparedMemorySettings = AccountSettingsV2GetResponseSchema.parse({ content: { t: 'plain', v: settings }, version: 1 });
    const [{ serveActionHomes }, { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent },
        { WorkflowDefinitionArtifactHeaderV1Schema }, { z }, { tryWriteServerEnabledBitInPlace }] = await Promise.all([
        import('@/dev/testkit/harness/actionHomesHttpHarness'), import('@happier-dev/protocol/storage/artifactStoredContent'),
        import('@happier-dev/protocol/workflows/workflowDefinitionV1'), import('zod/mini'), import('@happier-dev/protocol/features/serverEnabledBit'),
    ]);
    const secret = new Uint8Array(32).fill(17);
    const encryptedCredentials = accountMode === 'e2ee' ? { token: createAccountTokenForTests('account-a', { currentAccount: true }),
        secret: encodeBase64(secret, 'base64url') } : undefined;
    const homeIdentity = serverIdentityId ?? (accountMode === 'e2ee' ? 'srv_workflow-editor-test' : undefined);
    const currentness = homeIdentity && accountMode === 'e2ee'
        ? await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret, homeId: homeIdentity, accountId: 'account-a' })
        : createPlainAccountEncryptionCurrentnessFixture();
    const encryptedArtifacts = accountMode === 'e2ee'
        ? createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: accountMode }) : null;
    let artifact = {
        id: SAVED_TRIGGER_WORKFLOW_ID, ownerAccountId: 'account-a', access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
        header: encodePlainArtifactStoredContent(WorkflowDefinitionArtifactHeaderV1Schema.parse({ kind: 'workflow-definition.v1',
            definitionId: SAVED_TRIGGER_WORKFLOW_ID, revision: { headerVersion: 1, bodyVersion: 1 },
            metadata: { title: 'Saved workflow' }, previewSteps: [] })),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify({ kind: 'workflow-definition.v1', definition }) }),
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1,
        seq: 1, createdAt: 1, updatedAt: 1,
    };
    const features = createRootLayoutFeaturesResponse();
    if (!tryWriteServerEnabledBitInPlace(features, 'workflows', true)) throw new Error('Undeclared Workflow feature');
    // This mirrors the HTTP persistence boundary, not the Workflow edit or Save logic.
    const updateSchema = z.looseObject({ header: z.string(), body: z.string(), expectedHeaderVersion: z.number().check(z.int()),
        expectedBodyVersion: z.number().check(z.int()) });
    const updates: Array<ReturnType<typeof updateSchema.parse> & { definitionId: string }> = [];
    const creates: Array<{ id: string; header: string; body: string; headerVersion: number; bodyVersion: number; owner?: unknown }> = [];
    const readCreatedArtifact = (created: typeof creates[number]) => {
        const { ownerAccountId, ...row } = artifact;
        return {
            ...row, id: created.id, header: created.header, body: created.body,
            headerVersion: created.headerVersion, bodyVersion: created.bodyVersion,
            ...(created.owner === undefined ? { ownerAccountId } : { owner: created.owner, access: 'admin' }),
        };
    };
    const automationBoundary = createWorkflowAutomationHttpBoundary();
    const automationCreates = automationBoundary.creates;
    const machineRows = new Map<string, ReturnType<typeof createPlainMachineRowFixture>>();
    const addMachine = (id: string) => machineRows.set(id, createPlainMachineRowFixture({ id, accountId: 'account-a',
        machine: createMachineFixture({ id, accessClass: 'full' }) }));
    addMachine('machine-a');
    const registryCatalog = registry
        ? createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources',
            value: { v: 2, sources: [registry.source], disabledSourceIds: [] } }] })
        : null;
    if (actionCheck) automationBoundary.rows.set(actionCheck.definition.id, actionCheck.definition);
    // Session callers carry their approval profile in the real owner metadata.
    // Serve those external records through both supported snapshot transports.
    const callerSessions = new Set(['session-agent', 'authoring-session', 'unavailable-author']);
    const sessionBoundary = createSessionReadBatchHttpBoundary(request => {
        const id = /^\/v2\/sessions\/([^/]+)$/.exec(request.path)?.[1];
        return id && callerSessions.has(id) ? Response.json(createPlainSessionByIdResponseFixture(
            createSessionFixture({ id }),
        )) : undefined;
    });
    const artifactCreated = createDeferred<void>();
    let updateGate: ReturnType<typeof createDeferred<void>> | null = null;
    let updateIssued: ReturnType<typeof createDeferred<void>> | null = null;
    let updateReceipt: ReturnType<typeof createDeferred<void>> | null = null;
    let updateCommitted: ReturnType<typeof createDeferred<void>> | null = null;
    let heldArtifactRead: ((response: Response) => Promise<Response>) | null = null;
    let artifactReadUnavailable = false;
    let automationUpdatesUnavailable = false;
    let failedWorkflowTriggerReads = 0;
    let nextAutomationWrite: { issued: ReturnType<typeof createDeferred<void>>; response: ReturnType<typeof createDeferred<Response>> } | null = null;
    const boundary = await serveActionHomes({ homes: [{ key: 'home', serverUrl: 'https://workflow-mcp.test',
        accountId: 'account-a', currentAccount: true, settings, accountMode, encryptionCurrentness: () => currentness,
        ...(encryptedCredentials ? { credentials: encryptedCredentials } : {}),
        ...(homeIdentity ? { serverIdentityId: homeIdentity } : {}) }], route: async request => {
        if (request.path === '/v1/user/profiles' && request.method === 'POST'
            && JSON.stringify(request.body) === JSON.stringify({ ids: ['other-saver'] })) {
            return Response.json({ users: [{ id: 'other-saver', name: 'R26 Second Saver', firstName: '', lastName: null,
                username: '', avatar: null, bio: null, status: 'none', publicKey: null }] });
        }
        const runResponse = await runActionBoundary?.handle(request.url, { method: request.method,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) });
        if (runResponse) return runResponse;
        const memoryResponse = await handlePersonalMemoryHttp(request.url, { method: request.method,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) });
        if (memoryResponse) return memoryResponse;
        const sessionResponse = await sessionBoundary.handle(request);
        if (sessionResponse) return sessionResponse;
        if (request.path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 && typeof actionIndex === 'function' && request.method === 'GET') {
            return await actionIndex();
        }
        if (request.path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 && actionIndex && typeof actionIndex !== 'function') {
            return actionIndex === 'unavailable'
                ? Response.json({ error: 'temporarily_unavailable' }, { status: 503 })
                : Response.json(actionIndex);
        }
        if (actionCheck && request.path === AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1 && request.method === 'POST') {
            const input = AutomationActionAdmitRequestV1Schema.parse(request.body);
            return Response.json(AutomationActionAdmitResultV1Schema.parse(actionCheck.admit(input)));
        }
        if (request.path === '/v3/automations/runs/workflow-storage' && request.method === 'POST'
            && request.body !== null && typeof request.body === 'object' && 'operation' in request.body
            && request.body.operation === 'get' && 'runId' in request.body) {
            const runId = request.body.runId;
            const run = sourceRuns.find(value => value.id === runId);
            if (run) return Response.json({ run });
        }
        if (request.method === 'POST' && request.path === '/v1/machines/read-batch') {
            return createMachineReadBatchResponseFixture(request.body, id => machineRows.get(id) ?? null);
        }
        const accessMachineId = /^\/v1\/machines\/([^/]+)\/access$/.exec(request.path)?.[1];
        const machineAccess = accessMachineId && machineRows.get(accessMachineId)?.access;
        if (machineAccess && request.method === 'GET') {
            return Response.json(MachineAccessGrantsListResponseV1Schema.parse({
                machineId: accessMachineId, custodian: machineAccess.custodian, access: machineAccess,
                canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
            }));
        }
        const machineId = /^\/v1\/machines\/([^/]+)$/.exec(request.path)?.[1];
        const machine = machineId && machineRows.get(machineId);
        if (machine) return Response.json({ machine });
        if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
            return await publicFeatures?.() ?? Response.json(features);
        }
        if (request.path === '/v1/teams/list') return Response.json({ items: [workflowRouteTeam], nextCursor: null });
        const registryCatalogResponse = registryCatalog && await registryCatalog.handle(request.path, { method: request.method,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) });
        if (registryCatalogResponse) return registryCatalogResponse;
        const registryResponse = registry?.handleRequest({ method: request.method, path: request.path, body: request.body });
        if (registryResponse) return registryResponse;
        if (request.path === '/v1/account/encryption/currentness') {
            return Response.json(currentness);
        }
        if (artifactHttp && request.path.startsWith('/v1/artifacts')) {
            return await artifactHttp.handle(`${request.path}${request.url.search}`, { method: request.method, headers: request.headers,
                ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
                ...(request.signal ? { signal: request.signal } : {}) }) ?? undefined;
        }
        if (!encryptedArtifacts && request.path === '/v1/artifacts/read' && request.method === 'POST') {
            const { createArtifactReadBatchHttpResponse } = await import('@/dev/testkit/harness/artifactStoreBoundary');
            return createArtifactReadBatchHttpResponse(request.body, artifactId => {
                const created = creates.find(row => row.id === artifactId);
                const found = includeSavedArtifact && artifactId === artifact.id ? artifact : created ? readCreatedArtifact(created) : null;
                return found === null ? { artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false }
                    : { artifactId, ok: true, artifact: found, recipientCensus: null };
            });
        }
        if (encryptedArtifacts && request.path.startsWith('/v1/artifacts')) {
            if (request.method === 'POST' && request.path === '/v1/artifacts') {
                const created = z.looseObject({ id: z.string(), header: z.string(), body: z.string() }).parse(request.body);
                creates.push({ ...created, headerVersion: 1, bodyVersion: 1 });
            } else if (request.method === 'POST' && request.path === `/v1/artifacts/${SAVED_TRIGGER_WORKFLOW_ID}`) {
                updates.push({ ...updateSchema.parse(request.body), definitionId: SAVED_TRIGGER_WORKFLOW_ID });
            }
            return await encryptedArtifacts.handle(`${request.path}${request.url.search}`, { method: request.method, headers: request.headers,
                ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
                ...(request.signal ? { signal: request.signal } : {}) }) ?? undefined;
        }
        const grantsArtifactId = /^\/v1\/artifacts\/([^/]+)\/access\/grants$/.exec(request.path)?.[1];
        if (grantsArtifactId && (grantsArtifactId === artifact.id || creates.some(row => row.id === grantsArtifactId))) {
            return Response.json({ artifactId: grantsArtifactId, ownerAccountId: artifact.ownerAccountId, access: artifact.access, grants: [] });
        }
        if (request.path.startsWith('/v3/automations/query') && request.method === 'POST'
            && request.body !== null && typeof request.body === 'object' && 'triggerEventDeclarations' in request.body) {
            return Response.json({ triggerEvents });
        }
        if (request.path === '/v1/machines/presets/get' && homeIdentity && request.body !== null
            && typeof request.body === 'object' && 'id' in request.body) {
            return Response.json({ kind: 'found', preset: { id: request.body.id, homeId: homeIdentity, revision: 1,
                owner: { kind: 'account', accountId: 'account-a' }, contentEncryptionMode: 'plain', wakeOnAcceptedMessage: false,
                retention: { kind: 'unused', afterMs: 60_000, effect: 'stop' }, content: { t: 'plain', v: { v: 1, name: 'Cloud computer',
                    launch: { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, name: 'Cloud computer', choices: {} } } },
                recipients: [] } });
        }
        if (failedWorkflowTriggerReads > 0 && request.method === 'POST' && request.path === '/v3/automations/query'
            && request.body !== null && typeof request.body === 'object'
            && 'workflowDefinitionId' in request.body && request.body.workflowDefinitionId === SAVED_TRIGGER_WORKFLOW_ID
            && 'details' in request.body && request.body.details === true) {
            failedWorkflowTriggerReads -= 1;
            return Response.json({ error: 'temporarily_unavailable' }, { status: 503 });
        }
        if (nextAutomationWrite && isAutomationSetWrite(request)) {
            const { issued, response } = nextAutomationWrite;
            nextAutomationWrite = null;
            issued.resolve();
            return await response.promise;
        }
        if (automationUpdatesUnavailable && automationCreates.length > 0 && isAutomationSetWrite(request)) {
            return Response.json({ error: 'target_unavailable' }, { status: 503 });
        }
        const automationResponse = await automationBoundary.handle(request.url, { method: request.method,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) });
        if (automationResponse) return automationResponse;
        if (request.path === '/v1/artifacts' && request.method === 'POST') {
            const created = z.looseObject({ id: z.string(), header: z.string(), body: z.string() }).parse(request.body);
            const stored: typeof creates[number] = { ...created, headerVersion: 1, bodyVersion: 1 };
            creates.push(stored);
            artifactCreated.resolve();
            return Response.json(stored.owner === undefined ? { ...artifact, ...stored } : readCreatedArtifact(stored));
        }
        if (request.path.startsWith('/v1/artifacts/') && (!includeSavedArtifact || request.path !== `/v1/artifacts/${artifact.id}`)) {
            const created = creates.find(row => request.path === `/v1/artifacts/${row.id}`);
            if (!created) return Response.json({ error: 'not-found' }, { status: 404 });
            if (request.method === 'GET') return Response.json(created.owner === undefined ? { ...artifact, ...created } : readCreatedArtifact(created));
            if (request.method !== 'POST') return undefined;
            const update = updateSchema.parse(request.body);
            updates.push({ ...update, definitionId: created.id });
            if (update.expectedHeaderVersion !== created.headerVersion || update.expectedBodyVersion !== created.bodyVersion) {
                return Response.json({ success: false, error: 'version-mismatch' });
            }
            created.header = update.header;
            created.body = update.body;
            created.headerVersion += 1;
            created.bodyVersion += 1;
            return Response.json({ success: true, headerVersion: created.headerVersion, bodyVersion: created.bodyVersion });
        }
        if (request.path !== `/v1/artifacts/${artifact.id}`) return undefined;
        if (request.method === 'GET') {
            const read = heldArtifactRead;
            heldArtifactRead = null;
            const response = artifactReadUnavailable
                ? Response.json({ error: 'temporarily_unavailable' }, { status: 503 })
                : Response.json(artifact);
            return read ? read(response) : response;
        }
        if (request.method !== 'POST') return undefined;
        const update = updateSchema.parse(request.body);
        updates.push({ ...update, definitionId: artifact.id });
        updateIssued?.resolve();
        updateIssued = null;
        const gate = updateGate;
        updateGate = null;
        await gate?.promise;
        if (update.expectedHeaderVersion !== artifact.headerVersion || update.expectedBodyVersion !== artifact.bodyVersion) {
            return Response.json({ success: false, error: 'version-mismatch' });
        }
        artifact.header = update.header;
        artifact.body = update.body;
        artifact.headerVersion += 1;
        artifact.bodyVersion += 1;
        const response = Response.json({ success: true, headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion });
        const receipt = updateReceipt;
        updateReceipt = null;
        updateCommitted?.resolve();
        updateCommitted = null;
        await receipt?.promise;
        return response;
    } });
    const scope = { serverId: boundary.homes.home!.id, accountId: 'account-a' };
    const target = getActiveServerSnapshot();
    if (target.serverId !== scope.serverId) throw new Error('Mounted editor Home was not activated');
    getStorage().setState({ profileScope: scope });
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const credentials = await TokenStorage.getCredentialsForServerUrl(boundary.homes.home!.serverUrl);
    if (!credentials) throw new Error('Expected synthetic Home credentials');
    initializeMemoryRuntime(credentials, target, scope);
    // Settings scope is published by bootstrap together with its HTTP snapshot.
    getStorage().setState({ profileScope: scope, isSessionDraftsReady: true });
    primeServerFeaturesSnapshot({ serverId: scope.serverId, snapshot: { status: 'ready', features } });
    draftActionHomeDisposers.push(boundary.dispose);
    if (settings) {
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        await sync.refreshAccountSettingsFromServer(1, scope);
    }
    if (encryptedArtifacts && includeSavedArtifact) {
        // Build encrypted rows through the real writer, not hand-copied cipher fixtures.
        await (await import('@/sync/sync')).sync.awaitBootstrapForegroundAcquisition();
        const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        await createWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID, definition, metadata: { title: 'Saved trigger workflow' } });
        const stored = encryptedArtifacts.read(SAVED_TRIGGER_WORKFLOW_ID);
        if (!stored) throw new Error('Encrypted fixture creation did not persist');
        artifact = { ...artifact, ...stored };
        creates.splice(0);
    }
    return { ...boundary, scope, artifact, updates, creates, automationCreates, automations: automationBoundary.rows, artifactCreated: artifactCreated.promise,
        addMachine,
        holdNextAutomationWrite: () => {
            const issued = createDeferred<void>();
            const response = createDeferred<Response>();
            nextAutomationWrite = { issued, response };
            return { issued: issued.promise, resolve: response.resolve };
        },
        setReadUnavailable: (unavailable: boolean) => { artifactReadUnavailable = unavailable; },
        failNextWorkflowTriggerReads: (count: number) => { failedWorkflowTriggerReads = count; },
        setAutomationUpdatesUnavailable: (unavailable: boolean) => { automationUpdatesUnavailable = unavailable; }, holdNextUpdate: () => {
        updateGate = createDeferred<void>();
        updateIssued = createDeferred<void>();
        return { ...updateGate, issued: updateIssued.promise };
    }, holdNextUpdateReceipt: () => {
        updateReceipt = createDeferred<void>();
        updateCommitted = createDeferred<void>();
        return { ...updateReceipt, committed: updateCommitted.promise };
    }, holdNextArtifactRead: () => {
        const captured = createDeferred<void>();
        const gate = createDeferred<'deliver' | 'fail'>();
        heldArtifactRead = async response => {
            captured.resolve();
            return await gate.promise === 'fail'
                ? Response.json({ error: 'temporarily_unavailable' }, { status: 503 })
                : response;
        };
        return { ...gate, captured: captured.promise };
    } };
}

describe('WorkflowEditorHostScreen composition', () => {
    it.each([
        ['undo', 'native'], ['undo', 'addressed'], ['redo', 'native'], ['redo', 'addressed'],
    ] as const)('uses draft Action admission for %s from the %s entry', async (intent, entry) => {
        const { WORKFLOW_AUTHORING_ACTION_ID } = await import('@happier-dev/protocol/actions/workflowAuthoringActionIds');
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const actionId = intent === 'undo' ? WORKFLOW_AUTHORING_ACTION_ID.draftUndo : WORKFLOW_AUTHORING_ACTION_ID.draftRedo;
        const boundary = await serveMountedDraftActionHome(undefined, true, undefined, {
            actionsSettingsV1: { v: 1, actions: { [actionId]: { enabled: false } } },
        });
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const originalName = readBodyProps()!.draftStore.get().name;
        const editedName = 'Keep the history exactly where it is';
        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: editedName }));
        const address = { scope: boundary.scope, draftId: readBodyProps()!.draftStore.get().draftId };
        const context = { surface: 'ui' as const, serverId: address.scope.serverId, runtimeAccountId: address.scope.accountId };
        const execute = createFrontDoorActionExecute();
        if (intent === 'redo') {
            await act(async () => {
                expect(await execute(WORKFLOW_AUTHORING_ACTION_ID.draftUndo, address, context)).toMatchObject({
                    ok: true, result: { status: 'applied' },
                });
            });
        }
        await act(async () => {
            if (entry === 'native') await readBodyProps()!.history![intent]();
            else expect(await execute(actionId, address, context)).toMatchObject({ ok: false, errorCode: 'action_disabled' });
        });
        expect(readBodyProps()!.draftStore.get().name).toBe(intent === 'undo' ? editedName : originalName);
    });

    it.each(['native', 'addressed'] as const)('uses draft Action admission for discard from the %s entry', async entry => {
        const { WORKFLOW_AUTHORING_ACTION_ID } = await import('@happier-dev/protocol/actions/workflowAuthoringActionIds');
        const actionId = WORKFLOW_AUTHORING_ACTION_ID.draftDiscard;
        const boundary = await serveMountedDraftActionHome(undefined, true, undefined, {
            actionsSettingsV1: { v: 1, actions: { [actionId]: { enabled: false } } },
        });
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const editedName = 'Keep changes after the refused discard';
        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: editedName }));
        if (entry === 'native') {
            const discard = readBodyProps()!.menuActions?.find(action => action.id === 'discardChanges');
            expect(discard).toBeDefined();
            await act(async () => { await discard!.onSelect(); });
        } else {
            const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
            const address = { scope: boundary.scope, draftId: readBodyProps()!.draftStore.get().draftId };
            await act(async () => {
                expect(await createFrontDoorActionExecute()(actionId, address, {
                    surface: 'ui', serverId: address.scope.serverId, runtimeAccountId: address.scope.accountId,
                })).toMatchObject({ ok: false, errorCode: 'action_disabled' });
            });
        }
        expect(readBodyProps()!.draftStore.get().name).toBe(editedName);
    });

    it.each(['native Save', 'addressed Save'] as const)('uses draft Action admission for %s before persisting the document', async entry => {
        const { WORKFLOW_AUTHORING_ACTION_ID } = await import('@happier-dev/protocol/actions/workflowAuthoringActionIds');
        const boundary = await serveMountedDraftActionHome(undefined, true, undefined, {
            actionsSettingsV1: { v: 1, actions: { [WORKFLOW_AUTHORING_ACTION_ID.draftSave]: { enabled: false } } },
        });
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Keep the blocked edit' }));
        if (entry === 'native Save') {
            await saveDirectlyFromUi();
            await vi.waitFor(() => expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'failed' }));
        } else {
            const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
            const execute = createFrontDoorActionExecute();
            await act(async () => {
                const address = { scope: boundary.scope, draftId: readBodyProps()!.draftStore.get().draftId };
                expect(await execute(WORKFLOW_AUTHORING_ACTION_ID.draftSave, address, {
                    surface: 'ui', serverId: address.scope.serverId, runtimeAccountId: address.scope.accountId,
                })).toMatchObject({ ok: false, errorCode: 'action_disabled' });
            });
        }
        expect(boundary.updates).toHaveLength(0);
        expect(readBodyProps()!.draftStore.get().name).toBe('Keep the blocked edit');
    });

    it('settles native draft Save after the Account Action review decision', async () => {
        const { WORKFLOW_AUTHORING_ACTION_ID } = await import('@happier-dev/protocol/actions/workflowAuthoringActionIds');
        const boundary = await serveMountedDraftActionHome(undefined, true, undefined, {
            actionsSettingsV1: { v: 1, actions: { [WORKFLOW_AUTHORING_ACTION_ID.draftSave]: {
                approvalRequiredSurfaces: ['ui'],
            } } },
        });
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const title = 'Reviewed draft edit';
        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: title }));
        for (const approved of [false, true]) {
            await act(async () => { readBodyProps()!.onSave!(); });
            await vi.waitFor(() => expect(readConfirmation()).toBeDefined());
            expect(boundary.updates).toEqual([]);
            expect(readBodyProps()!.draftStore.get().name).toBe(title);
            await pressConfirmation(approved);
            await vi.waitFor(() => expect(readConfirmation()).toBeUndefined());
        }
        await vi.waitFor(() => expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' }));
        expect(boundary.updates).toHaveLength(1);
        expect(WorkflowDefinitionArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(boundary.artifact.header)).metadata.title)
            .toBe(title);
    });

    const suiteTest = (id: string, name: string) => ({ kind: 'workflow', id, name, workflowRef: 'builtin:keep-going', input: {} });
    const suiteCommand = (id: string, name: string) => ({ kind: 'action', id, name, actionId: 'machine.command.run', input: { command: { kind: 'literal', value: id } } });

    it('opens a saved suite on its own page, moves a test and saves every other step unchanged', async () => {
        // A test with steps of its own around it stands in a group; the page shows it as the plain test.
        const framed = (id: string, name: string) => ({ kind: 'group', id: `frame-${id}`, always: [suiteCommand(`after-${id}`, 'Empty the basket')],
            body: [{ kind: 'group', id: `before-${id}`, purpose: 'setup', body: [suiteCommand(`reset-${id}`, 'Reset the shop')] }, suiteTest(id, name)] });
        const definition = WorkflowDefinitionV1Schema.parse({
            ...createWorkflowDefinitionFixture({}),
            purpose: 'suite',
            blocks: [
                { kind: 'group', id: 'setup', purpose: 'setup', body: [suiteCommand('seed', 'Seed the shop')] },
                framed('sign-in', 'Sign in'), framed('checkout', 'Checkout'), suiteCommand('report', 'Collect the report'),
            ],
            alwaysAtEnd: [suiteCommand('stop', 'Stop the shop')],
        });
        const boundary = await serveMountedDraftActionHome(definition);
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await vi.waitFor(() => expect(screen.findByTestId('workflow-editor-suite')).not.toBeNull());
        for (const id of ['tests-line-sign-in', 'tests-line-checkout', 'starting-step-seed', 'starting-step-report', 'starting-step-stop']) {
            expect(screen.findByTestId(`workflow-editor-suite-${id}`), id).not.toBeNull();
        }
        expect(screen.findByTestId('workflow-editor-suite-tests-line-frame-sign-in')).toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-suite-tests-line-checkout-menu');
        await settlePopoverLayout(screen);
        await screen.pressByTestIdAsync('workflow-editor-suite-tests-line-checkout-menu-moveUp');
        await saveDirectlyFromUi();
        await vi.waitFor(() => expect(boundary.updates).toHaveLength(1));
        const saved = readArtifactMutation(boundary.updates[0]).request.definition;
        const [setup, signIn, checkout, ...others] = definition.blocks;
        expect(saved).toEqual({ ...definition, blocks: [setup, checkout, signIn, ...others] });
    });

    it('changes what a suite starts from on its own page and saves its tests unchanged', async () => {
        const definition = WorkflowDefinitionV1Schema.parse({
            ...createWorkflowDefinitionFixture({}),
            purpose: 'suite',
            blocks: [{ kind: 'group', id: 'setup', purpose: 'setup', body: [suiteCommand('seed', 'Seed the shop')] }, suiteTest('sign-in', 'Sign in'), suiteCommand('report', 'Collect the report')],
        });
        const boundary = await serveMountedDraftActionHome(definition);
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await vi.waitFor(() => expect(screen.findByTestId('workflow-editor-suite-starting-line:beforeAll')).not.toBeNull());
        await screen.pressByTestIdAsync('workflow-editor-suite-starting-step-report-menu');
        await settlePopoverLayout(screen);
        await screen.pressByTestIdAsync('dropdown-option-remove');
        await vi.waitFor(() => expect(screen.findByTestId('workflow-editor-suite-starting-step-report')).toBeNull());
        await saveDirectlyFromUi();
        await vi.waitFor(() => expect(boundary.updates).toHaveLength(1));
        expect(readArtifactMutation(boundary.updates[0]).request.definition).toEqual({ ...definition, blocks: definition.blocks.slice(0, 2) });
    });

    it('keeps the steps only one test has in sight', async () => {
        await serveMountedDraftActionHome(WorkflowDefinitionV1Schema.parse({
            ...createWorkflowDefinitionFixture({}),
            purpose: 'suite',
            blocks: [{ kind: 'group', id: 'frame', always: [suiteCommand('tidy', 'Empty the basket')],
                body: [{ kind: 'group', id: 'before', purpose: 'setup', body: [suiteCommand('reset', 'Reset the shop')] }, suiteTest('sign-in', 'Sign in')] }, suiteTest('checkout', 'Checkout')],
        }));
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await vi.waitFor(() => expect(screen.findByTestId('workflow-editor-suite-tests-line-checkout')).not.toBeNull());
        for (const id of ['reset', 'tidy']) expect(screen.findByTestId(`workflow-editor-suite-starting-step-${id}`), id).not.toBeNull();
    });

    it('shows a suite step it has no form for among the tests and saves it unchanged', async () => {
        const definition = WorkflowDefinitionV1Schema.parse({
            ...createWorkflowDefinitionFixture({}),
            purpose: 'suite',
            blocks: [suiteTest('sign-in', 'Sign in'), { kind: 'loop', id: 'each-shop', name: 'Each shop', repetition: { kind: 'items', items: { kind: 'literal', value: ['a', 'b'] },
                execution: 'parallel', failurePolicy: 'collect_outcomes' }, body: [suiteTest('orders', 'Order history'), suiteCommand('tidy', 'Empty the basket')] }],
        });
        const boundary = await serveMountedDraftActionHome(definition);
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await vi.waitFor(() => expect(screen.findByTestId('workflow-editor-suite')).not.toBeNull());
        for (const id of ['sign-in', 'each-shop', 'orders', 'tidy']) expect(screen.findByTestId(`workflow-editor-suite-tests-line-${id}`), id).not.toBeNull();
        // Its tests can't be arranged from here, so the page offers the steps' editor instead of an Add that does nothing.
        expect(screen.findByTestId('workflow-editor-suite-tests-add')).toBeNull();
        expect(screen.findByTestId('workflow-editor-suite-tests-edit-steps')).not.toBeNull();
        const title = screen.findAll((node) => node.props?.titleEditor?.onChangeText !== undefined)[0]!.props.titleEditor;
        await act(async () => { title.onChangeText('Shop tests'); title.onCommit(); });
        await saveDirectlyFromUi();
        await vi.waitFor(() => expect(boundary.updates).toHaveLength(1));
        expect(readArtifactMutation(boundary.updates[0]).request.definition.blocks).toEqual(definition.blocks);
    });

    /** The Account's stored Workflows and the editor at whatever address its own links and saves lead to. */
    async function openSuiteAddress(address: string) {
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        const boundary = await serveMountedDraftActionHome(createCompleteWorkflowDefinitionFixture(), true, undefined, undefined, 'plain',
            [], [], undefined, undefined, undefined, undefined, artifacts);
        artifacts.replaceStoredRow(boundary.artifact);
        getStorage().setState({ settings: { ...settingsDefaults, experiments: true,
            featureToggles: { ...settingsDefaults.featureToggles, automations: true } } });
        const place = { href: address };
        function EditorAtAddress() {
            const [href, setHref] = React.useState(place.href);
            const open = (destination: string | { pathname: string; params?: Record<string, string> }) => {
                const next = typeof destination === 'string' ? destination
                    : `${destination.pathname}?${new URLSearchParams(destination.params).toString()}`;
                void runGuardedNavigation(() => { place.href = next; setHref(next); });
            };
            routerSpy.replace.mockImplementation(open);
            routerSpy.push.mockImplementation(open);
            const url = new URL(href, 'https://app.test');
            nativeRouteBoundary.pathname = url.pathname;
            nativeRouteBoundary.params = { ...Object.fromEntries(url.searchParams),
                ...(url.pathname === '/workflows/new' ? {} : { id: url.pathname.split('/').at(-1) }) };
            return <WorkflowEditorRoute />;
        }
        return { artifacts, place, open: () => renderRunEditor(<EditorAtAddress />) };
    }
    const nameSuite = async (screen: Awaited<ReturnType<typeof renderHostScreen>>, name: string) => {
        const title = screen.findAll((node) => node.props?.titleEditor?.onChangeText !== undefined)[0]!.props.titleEditor;
        await act(async () => { title.onChangeText(name); title.onCommit(); });
    };
    const addToSuiteMenuEntry = (screen: Awaited<ReturnType<typeof renderHostScreen>>) =>
        (screen.findAll((node) => node.props?.testID === 'workflow-editor-menu' && Array.isArray(node.props?.actions))[0]!
            .props.actions as readonly { id: string; onSelect: () => void }[]).find((action) => action.id === 'add-to-suite');

    it('creates a suite from its own address and opens it again as a suite with its test', async () => {
        const { artifacts, place, open } = await openSuiteAddress('/workflows/new?purpose=suite');
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const screen = await open();
        await vi.waitFor(() => expect(screen.findByTestId('workflow-editor-suite')).not.toBeNull());
        // The one primary control creates; nothing can run yet.
        expect(screen.findByTestId('workflow-editor-save')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-run')).toBeNull();
        // Pressed too early, it says what is missing instead of doing nothing.
        await screen.pressByTestIdAsync('workflow-editor-save');
        expect(screen.findByTestId('workflow-editor-name-required')).not.toBeNull();
        await nameSuite(screen, 'Nightly');
        expect(screen.findByTestId('workflow-editor-name-required')).toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-suite-tests-add');
        await settlePopoverLayout(screen);
        const choice = `selection-list:test-root:option:workflow-editor-suite-tests-add-workflow:${SAVED_TRIGGER_WORKFLOW_ID}`;
        await vi.waitFor(() => expect(screen.findByTestId(choice), screen.getTextContent()).not.toBeNull());
        await screen.pressByTestIdAsync(choice);
        await screen.pressByTestIdAsync('workflow-editor-save');
        await vi.waitFor(() => expect(artifacts.list()).toHaveLength(2));
        const suiteId = artifacts.list().find(row => row.id !== SAVED_TRIGGER_WORKFLOW_ID)!.id;
        await vi.waitFor(() => expect(place.href).toBe(`/workflows/${suiteId}`));
        await screen.unmount();

        expect(await getWorkflowDefinition({ definitionId: suiteId })).toMatchObject({ metadata: { title: 'Nightly' }, definition: {
            purpose: 'suite', blocks: [{ kind: 'workflow', workflowRef: SAVED_TRIGGER_WORKFLOW_ID, name: 'Saved workflow' }] } });
        const reopened = await open();
        await vi.waitFor(() => expect(reopened.findByTestId('workflow-editor-suite')).not.toBeNull());
        expect(reopened.getTextContent()).toContain('Saved workflow');
        expect(readBodyProps()!.draftStore.get().name).toBe('Nightly');
    });

    it('adds a saved test to a suite from the test itself, then to a new one', async () => {
        const { artifacts, place, open } = await openSuiteAddress(`/workflows/${SAVED_TRIGGER_WORKFLOW_ID}`);
        const { createWorkflowDefinition, getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const screen = await open();
        await vi.waitFor(() => expect(readBodyProps(), screen.getTextContent()).not.toBeNull());
        const suite = await createWorkflowDefinition({ definition: createWorkflowDefinitionFixture({ purpose: 'suite',
            blocks: [WorkflowDefinitionV1Schema.shape.blocks.parse([suiteTest('orders', 'Order history')])[0]!] }), metadata: { title: 'Shop tests' } });
        const test = { kind: 'workflow', workflowRef: SAVED_TRIGGER_WORKFLOW_ID, name: 'Saved workflow' };
        const choose = async (choice: string) => {
            await act(async () => { addToSuiteMenuEntry(screen)!.onSelect(); });
            await vi.waitFor(() => expect(screen.findByTestId(`workflow-add-to-suite:${choice}`)).not.toBeNull());
            await screen.pressByTestIdAsync(`workflow-add-to-suite:${choice}`);
        };
        await choose(suite.definitionId);
        await vi.waitFor(() => expect(screen.findByTestId('workflow-editor-suite')).not.toBeNull());
        expect(new URL(place.href, 'https://app.test').pathname).toBe(`/workflows/${suite.definitionId}`);
        expect((await getWorkflowDefinition({ definitionId: suite.definitionId })).definition).toMatchObject({ purpose: 'suite',
            blocks: [{ id: 'orders' }, test] });
        // A suite is no test, so it can't be added to one.
        expect(addToSuiteMenuEntry(screen)).toBeUndefined();

        await act(async () => { routerSpy.push(`/workflows/${SAVED_TRIGGER_WORKFLOW_ID}`); });
        await vi.waitFor(() => expect(addToSuiteMenuEntry(screen)).toBeDefined());
        await choose('new');
        await vi.waitFor(() => expect(screen.findByTestId('workflow-editor-suite')).not.toBeNull());
        await nameSuite(screen, 'Before a release');
        await screen.pressByTestIdAsync('workflow-editor-save');
        await vi.waitFor(() => expect(artifacts.list()).toHaveLength(3));
        const created = artifacts.list().find(row => row.id !== SAVED_TRIGGER_WORKFLOW_ID && row.id !== suite.definitionId)!.id;
        expect(await getWorkflowDefinition({ definitionId: created })).toMatchObject({ metadata: { title: 'Before a release' },
            definition: { purpose: 'suite', blocks: [test] } });
    });

    it('keeps every step of a suite editable in the ordinary editor and finds its way back', async () => {
        await serveMountedDraftActionHome(createWorkflowDefinitionFixture({ purpose: 'suite',
            blocks: [{ kind: 'workflow', id: 'sign-in', name: 'Sign in', workflowRef: 'builtin:keep-going', input: {} }] }));
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await vi.waitFor(() => expect(screen.findByTestId('workflow-editor-suite')).not.toBeNull());
        const menuAction = (id: string) => (screen.findAll((node) => node.props?.testID === 'workflow-editor-menu' && Array.isArray(node.props?.actions))[0]!
            .props.actions as readonly { id: string; onSelect: () => void }[]).find((action) => action.id === id)!;
        await act(async () => { menuAction('edit-steps').onSelect(); });
        expect(screen.findByTestId('workflow-editor-suite')).toBeNull();
        expect(screen.findByTestId('workflow-editor-steps-presentation')).not.toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-suite-page');
        expect(screen.findByTestId('workflow-editor-suite')).not.toBeNull();
    });

    it('opens an ordinary Workflow on its steps', async () => {
        await serveMountedDraftActionHome();
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        expect(screen.findByTestId('workflow-editor-steps-presentation')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-suite')).toBeNull();
    });

    it('preserves Store copy and publisher lineage through an ordinary saved Workflow edit', async () => {
        const boundary = await serveMountedDraftActionHome();
        const storeCopy = {
            lineage: {
                source: { sourceId: 'community', itemId: 'weekly-review', version: '1' },
                baseContentHash: 'a'.repeat(64),
            },
            automations: [],
        };
        const publishedAs = { indexUrl: 'https://community.happier.dev', listingId: 'weekly-review' };
        boundary.artifact.header = encodePlainArtifactStoredContent(WorkflowDefinitionArtifactHeaderV1Schema.parse({
            kind: 'workflow-definition.v1',
            definitionId: SAVED_TRIGGER_WORKFLOW_ID,
            revision: { headerVersion: 1, bodyVersion: 1 },
            metadata: { title: 'Store workflow', storeCopy, publishedAs },
            previewSteps: [],
        }));

        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await act(async () => {
            const draft = readBodyProps()!.draftStore.get();
            readBodyProps()!.onChange({
                ...draft,
                name: 'Edited Store workflow',
                blocks: draft.blocks.map(block => block.kind === 'step'
                    ? { ...block, document: { ...block.document, text: `${block.document.text} after Store import` } }
                    : block),
            });
        });
        await saveDirectlyFromUi();
        await vi.waitFor(() => expect(boundary.updates).toHaveLength(1));

        const persistedMetadata = WorkflowDefinitionArtifactHeaderV1Schema.parse(
            decodePlainArtifactStoredContent(boundary.updates[0]!.header),
        ).metadata;
        expect(persistedMetadata).toEqual({ title: 'Edited Store workflow', storeCopy, publishedAs });

        const metadata = WorkflowDefinitionArtifactHeaderV1Schema.parse(
            decodePlainArtifactStoredContent(boundary.artifact.header),
        ).metadata;
        expect(metadata).toEqual({ title: 'Edited Store workflow', storeCopy, publishedAs });
        expect(boundary.automationCreates).toEqual([]);
    });

    it.each(['none', 'pending', 'saved'] as const)('shows a Store update before opening overflow and replaces the unedited copy (triggers=%s)', async (triggerState) => {
        const pendingTrigger = triggerState === 'pending';
        const { freezeRegistryWorkflowV1, hashRegistryCopyContentV1 } = await import('@happier-dev/protocol/registries');
        const v1Definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [{
            kind: 'wait', id: 'review', document: { text: 'Review version one', references: [], attachments: [] },
        }] });
        const v2Definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [{
            kind: 'wait', id: 'review', document: { text: 'Review version two', references: [], attachments: [] },
        }] });
        const catalogUrl = 'https://workflow-mcp.test/v1/community-index/catalog.json';
        const source = { sourceId: deriveMarketplaceSourceId(catalogUrl), itemId: 'weekly-review', version: '1' };
        const publication = freezeRegistryWorkflowV1({ version: '2', definition: v2Definition, automations: [{
            name: 'Daily review', triggers: [{ kind: 'schedule', schedule: { kind: 'once', scheduledAt: 1800000000000 } }],
        }] });
        if (!publication) throw new Error('Expected a valid Store Workflow fixture');
        const registryPaths: string[] = [];
        const boundary = await serveMountedDraftActionHome(v1Definition, true, undefined, undefined, 'plain', [], [], undefined,
            undefined, undefined, { source: { id: source.sourceId, title: 'Store', url: catalogUrl, format: 'happier-catalog',
                kinds: ['workflow'], enabled: true, addedAt: 1 }, handleRequest: serveWeeklyReviewListing(source, publication, registryPaths) });
        boundary.artifact.header = encodePlainArtifactStoredContent(WorkflowDefinitionArtifactHeaderV1Schema.parse({
            kind: 'workflow-definition.v1',
            definitionId: SAVED_TRIGGER_WORKFLOW_ID,
            revision: { headerVersion: 1, bodyVersion: 1 },
            metadata: { title: 'My weekly review', description: 'Keep my local purpose', storeCopy: { lineage: { source,
                baseContentHash: hashRegistryCopyContentV1(v1Definition) }, automations: [] } },
            previewSteps: [],
        }));

        if (triggerState === 'saved') {
            const automation = createWorkflowAutomationDetailFixture({ id: '00000000-0000-4000-8000-000000000022',
                revision: 1, triggerId: '00000000-0000-4000-8000-000000000023', workflowDefinitionId: SAVED_TRIGGER_WORKFLOW_ID });
            boundary.automations.set(automation.id, automation);
        }
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await vi.waitFor(() => expect(registryPaths).toEqual([`POST ${COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1}`]), { timeout: 5000 });
        await vi.waitFor(() => expect(screen.findHostByTestId('workflow-editor-store-update-notice')).not.toBeNull());
        await waitForHomeGovernance(() => {
            if (triggerState === 'saved') expect(screen.getTextContent()).toContain(t('workflows.save.storeUpdateTriggers'));
            else expect(screen.getTextContent()).not.toContain(t('workflows.save.storeUpdateTriggers'));
        });
        const pristine = readBodyProps()!.draftStore.get();
        await act(async () => readBodyProps()!.onChange({ ...pristine, name: 'My unsaved review' }));
        await vi.waitFor(() => expect(screen.findHostByTestId('workflow-editor-store-update-apply')?.props.disabled).toBe(true));
        expect(screen.getTextContent()).toContain(t('workflows.save.storeUpdateSaveFirst'));
        expect(boundary.updates).toEqual([]);
        const recoveryRecord = () => {
            const keys = getPersistenceStorage().getAllKeys().filter(key => key.startsWith(WORKFLOW_DEVICE_DRAFT_PREFIX));
            return keys.map(key => JSON.parse(getPersistenceStorage().getString(key)!));
        };
        expect(recoveryRecord()).toMatchObject([{ baseRevision: { headerVersion: 1, bodyVersion: 1 },
            snapshot: { draft: { name: 'My unsaved review' } } }]);
        const schedule = { kind: 'schedule' as const, enabled: false,
            schedule: { kind: 'once' as const, scheduledAt: 1800000000000 } };
        if (pendingTrigger) {
            const section = readBodyProps()!.triggersSection;
            if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Expected trigger editing');
            await act(async () => section.props.onChangeDraft(editWorkflowTriggerDraft(section.props.draft, {
                kind: 'add', clientId: 'pending-store-review', trigger: schedule,
            })));
        }
        await act(async () => readBodyProps()!.onChange(pristine));
        if (pendingTrigger) {
            expect(recoveryRecord()).toMatchObject([{ baseRevision: { headerVersion: 1, bodyVersion: 1 },
                snapshot: { draft: { name: pristine.name }, triggers: { rows: [{ trigger: schedule }] } } }]);
            expect(screen.findHostByTestId('workflow-editor-store-update-apply')?.props.disabled).toBe(true);
            await screen.unmount();
            await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
            await waitForHomeGovernance(() => expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.settings.triggers)
                .toMatchObject({ rows: [{ trigger: schedule }] }));
            expect(readBodyProps()?.saveStatus).toMatchObject({ kind: 'triggerPlacementRequired' });
            expect(boundary.updates).toEqual([]);
            expect(boundary.automationCreates).toEqual([]);
            return;
        }
        expect(recoveryRecord()).toEqual([]);
        await vi.waitFor(() => expect(screen.findHostByTestId('workflow-editor-store-update-apply')?.props.disabled).not.toBe(true));
        await screen.pressByTestIdAsync('workflow-editor-store-update-apply');
        await vi.waitFor(() => expect(boundary.updates).toHaveLength(1));
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('workflow-editor-store-update-notice')).toBeNull());
        expect(readBodyProps()?.saveStatus).toMatchObject({ kind: 'saved' });
        expect(readConfirmation()).toBeUndefined();
        expect(registryPaths).toEqual([
            `POST ${COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1}`, // Open-time notice.
            `POST ${COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1}`, // Apply verifies that version 2 is still offered.
            'GET /v1/community-index/listings/weekly-review/versions/2',
        ]);
        const header = WorkflowDefinitionArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(boundary.artifact.header));
        expect(header.metadata).toMatchObject({ title: 'My weekly review', description: 'Keep my local purpose', storeCopy: {
            lineage: { source: { ...source, version: '2' }, baseContentHash: hashRegistryCopyContentV1(v2Definition) },
            automations: [{ name: 'Daily review' }],
        } });
        const storedBody = decodePlainArtifactStoredContent(boundary.artifact.body) as { body: string };
        expect(WorkflowDefinitionArtifactBodyV1Schema.parse(JSON.parse(storedBody.body)).definition).toEqual(v2Definition);
        expect(recoveryRecord()).toEqual([]);
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const normalizedSaved = await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID });
        expect(normalizedSaved).toMatchObject({ revision: { headerVersion: 2, bodyVersion: 2 }, definition: v2Definition });
        expect(boundary.automationCreates).toEqual([]);
        await screen.unmount();
        const reopened = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await vi.waitFor(() => expect(registryPaths).toHaveLength(4));
        expect(registryPaths.at(-1)).toBe(`POST ${COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1}`);
        await waitForHomeGovernance(() => expect(readBodyProps()?.saveStatus).toMatchObject({ kind: 'saved' }));
        expect(reopened.findHostByTestId('workflow-editor-store-update-notice')).toBeNull();
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const { WORKFLOW_STORE_ACTION_IDS_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        expect(await createFrontDoorActionExecute()(WORKFLOW_STORE_ACTION_IDS_V1.check, { kind: 'workflow',
            definitionId: SAVED_TRIGGER_WORKFLOW_ID }, { surface: 'ui', authority: 'present_user',
            serverId: boundary.scope.serverId, runtimeAccountId: boundary.scope.accountId }))
            .toMatchObject({ ok: true, result: { state: 'up_to_date', currentVersion: '2', locallyModified: false } });
    });

    it('refuses Store apply to another person’s Artifact through the real Account Artifact adapter', async () => {
        const { freezeRegistryWorkflowV1, hashRegistryCopyContentV1 } = await import('@happier-dev/protocol/registries');
        const { WORKFLOW_STORE_ACTION_IDS_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [{
            kind: 'wait', id: 'review', document: { text: 'Owner content', references: [], attachments: [] },
        }] });
        const catalogUrl = 'https://workflow-mcp.test/v1/community-index/catalog.json';
        const source = { sourceId: deriveMarketplaceSourceId(catalogUrl), itemId: 'weekly-review', version: '1' };
        const publication = freezeRegistryWorkflowV1({ version: '2', definition });
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        const artifactRequests: Array<{ path: string; method: string; status: number; response: unknown }> = [];
        const boundary = await serveMountedDraftActionHome(definition, true, undefined, undefined, 'plain', [], [], undefined,
            undefined, undefined, { source: { id: source.sourceId, title: 'Store', url: catalogUrl,
                format: 'happier-catalog', kinds: ['workflow'], enabled: true, addedAt: 1 },
                handleRequest: serveWeeklyReviewListing(source, publication, []) }, { handle: async (path, init) => {
                const response = await artifacts.handle(path, init);
                if (response) artifactRequests.push({ path, method: init?.method ?? 'GET', status: response.status,
                    response: await response.clone().json() });
                return response;
            } });
        daemonProjection.resolves = true;
        boundary.artifact.header = encodePlainArtifactStoredContent(WorkflowDefinitionArtifactHeaderV1Schema.parse({
            kind: 'workflow-definition.v1', definitionId: SAVED_TRIGGER_WORKFLOW_ID,
            revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Owner copy',
                storeCopy: { lineage: { source, baseContentHash: hashRegistryCopyContentV1(definition) }, automations: [] } }, previewSteps: [],
        }));
        artifacts.replaceStoredRow({ ...boundary.artifact, ownerAccountId: 'other-person',
            access: 'owner', encryptionMode: 'plain', publicAudience: 'none' });
        const original = artifacts.read(SAVED_TRIGGER_WORKFLOW_ID);
        const input = {
            definitionId: SAVED_TRIGGER_WORKFLOW_ID, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
            latestVersion: '2', mode: 'replace_confirmed' as const,
        };
        const context = { surface: 'ui' as const, authority: 'present_user' as const,
            serverId: boundary.scope.serverId, runtimeAccountId: boundary.scope.accountId };
        const result = await createFrontDoorActionExecute()(WORKFLOW_STORE_ACTION_IDS_V1.apply, input, context);
        expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'content_unavailable' });
        expect(artifactRequests).toEqual([expect.objectContaining({
            path: `/v1/artifacts/${SAVED_TRIGGER_WORKFLOW_ID}`, method: 'GET', status: 404,
        })]);
        expect(artifacts.read(SAVED_TRIGGER_WORKFLOW_ID)).toEqual(original);
        expect(artifacts.list()).toHaveLength(1);
        artifacts.replaceStoredRow({ ...boundary.artifact, ownerAccountId: boundary.scope.accountId,
            access: 'owner', encryptionMode: 'plain', publicAudience: 'none' });
        const ownerResult = await createFrontDoorActionExecute()(WORKFLOW_STORE_ACTION_IDS_V1.apply, input, context);
        expect(ownerResult, JSON.stringify(ownerResult)).toMatchObject({ ok: true, result: { kind: 'replaced' } });
    });

    it('keeps deferred Store apply approval in its requester Account and replays its own decision once through the real Approval Artifact adapter', async () => {
        const { parseToken } = await import('@/utils/auth/parseToken');
        const { freezeRegistryWorkflowV1, hashRegistryCopyContentV1 } = await import('@happier-dev/protocol/registries');
        const { WORKFLOW_STORE_ACTION_IDS_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const { ActionApprovalRequestCreatedResultSchema } = await import('@happier-dev/protocol/actions/actionExecutionResult');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [{
            kind: 'wait', id: 'review', document: { text: 'Original copy', references: [], attachments: [] },
        }] });
        const nextDefinition = WorkflowDefinitionV1Schema.parse({ ...definition, blocks: [{
            ...definition.blocks[0]!, kind: 'wait', document: { text: 'Reviewed replacement', references: [], attachments: [] },
        }] });
        const catalogUrl = 'https://workflow-mcp.test/v1/community-index/catalog.json';
        const source = { sourceId: deriveMarketplaceSourceId(catalogUrl), itemId: 'weekly-review', version: '1' };
        let authenticatedAccount = 'account-a';
        let artifactRequestAccount: string | null = null;
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => artifactRequestAccount, encryptionMode: 'plain' });
        const artifactRequests: Array<{ accountId: string | null; path: string; method: string; status: number }> = [];
        const boundary = await serveMountedDraftActionHome(definition, true, 'srv_store_approval', undefined, 'plain', [], [], undefined,
            undefined, undefined, { source: { id: source.sourceId, title: 'Store', url: catalogUrl,
                format: 'happier-catalog', kinds: ['workflow'], enabled: true, addedAt: 1 },
                handleRequest: serveWeeklyReviewListing(source, freezeRegistryWorkflowV1({ version: '2', definition: nextDefinition }), []) },
            { handle: async (path, init) => {
                const authorization = new Headers(init?.headers).get('Authorization');
                artifactRequestAccount = authorization?.startsWith('Bearer ') ? parseToken(authorization.slice(7)) : null;
                const response = await artifacts.handle(path, init);
                if (response) artifactRequests.push({ accountId: artifactRequestAccount, path,
                    method: init?.method ?? 'GET', status: response.status });
                return response;
            } });
        boundary.artifact.header = encodePlainArtifactStoredContent(WorkflowDefinitionArtifactHeaderV1Schema.parse({
            kind: 'workflow-definition.v1', definitionId: SAVED_TRIGGER_WORKFLOW_ID,
            revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Reviewed copy',
                storeCopy: { lineage: { source, baseContentHash: hashRegistryCopyContentV1(definition) }, automations: [] } }, previewSteps: [],
        }));
        artifacts.replaceStoredRow({ ...boundary.artifact, access: 'owner', encryptionMode: 'plain', publicAudience: 'none' });
        daemonProjection.resolves = true;
        const deliveries: Array<{ sessionId: string; accountId: string | undefined }> = [];
        // Session transport is an external boundary; Account capture, approval
        // Artifact acquisition/transition/CAS and the Workflow writer stay real.
        const executor = createDefaultActionExecutor({ sessionSendMessage: async input => {
            deliveries.push({ sessionId: input.sessionId, accountId: input.context?.runtimeAccountId });
            return { status: 'accepted', localId: input.localId };
        } });
        const caller = { kind: 'session' as const, sessionId: 'authoring-session', starterDepth: 0, turnDepth: 0 };
        const context = { surface: 'agent', authority: 'account_automation', serverId: boundary.scope.serverId,
            serverIdentityId: 'srv_store_approval', runtimeAccountId: boundary.scope.accountId,
            callerPermissionMode: 'default', actionCaller: caller, defaultSessionId: caller.sessionId,
            sessionAgentSpawnPolicyV1: { v: 1 }, actionRequestId: 'store-account-approval',
            causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
            agentStartContext: { caller, baseline: { machineId: 'machine-a', directory: '/repo' }, roles: {},
                ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'default' },
        } satisfies ActionExecutorContext;
        const before = artifacts.read(SAVED_TRIGGER_WORKFLOW_ID);
        const pending = await executor.execute(WORKFLOW_STORE_ACTION_IDS_V1.apply, {
            definitionId: SAVED_TRIGGER_WORKFLOW_ID, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
            latestVersion: '2', mode: 'replace_confirmed',
        }, context);
        expect(pending, JSON.stringify(pending)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
        if (!pending.ok) throw new Error('Expected the canonical deferred approval');
        const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(pending.result);
        expect(artifacts.read(SAVED_TRIGGER_WORKFLOW_ID)).toEqual(before);
        expect(deliveries).toEqual([]);
        await boundary.switchAccount('home', 'account-b');
        authenticatedAccount = 'account-b';
        const decide = () => executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, {
            surface: 'ui', authority: 'present_user', serverId: boundary.scope.serverId,
            serverIdentityId: 'srv_store_approval', runtimeAccountId: authenticatedAccount,
        });
        const foreign = await decide();
        expect(foreign, JSON.stringify(foreign)).toMatchObject({ ok: false });
        expect(artifactRequests).toEqual(expect.arrayContaining([expect.objectContaining({
            accountId: 'account-b', path: `/v1/artifacts/${artifactId}`, method: 'GET', status: 404,
        })]));
        expect(artifacts.read(SAVED_TRIGGER_WORKFLOW_ID)).toEqual(before);
        expect(deliveries).toEqual([]);
        await boundary.switchAccount('home', 'account-a');
        authenticatedAccount = 'account-a';
        const own = await decide();
        expect(own, JSON.stringify(own)).toMatchObject({ ok: true, result: { status: 'executed',
            execution: { ok: true, result: { kind: 'replaced' } } } });
        const repeated = await decide();
        expect(repeated, JSON.stringify(repeated)).toMatchObject({ ok: true, result: { status: 'executed' } });
        expect(artifactRequests.filter(request => request.path === `/v1/artifacts/${SAVED_TRIGGER_WORKFLOW_ID}`
            && request.method === 'POST')).toHaveLength(1);
        expect(artifacts.read(SAVED_TRIGGER_WORKFLOW_ID)).toMatchObject({ headerVersion: 2, bodyVersion: 2 });
        expect(deliveries).toEqual([{ sessionId: caller.sessionId, accountId: 'account-a' }]);
    });

    it('checks an unreachable Store source again on Retry and keeps the unsaved name', async () => {
        const { freezeRegistryWorkflowV1, hashRegistryCopyContentV1 } = await import('@happier-dev/protocol/registries');
        const wait = (text: string) => WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [{
            kind: 'wait', id: 'review', document: { text, references: [], attachments: [] },
        }] });
        const definition = wait('Review version one');
        const publication = freezeRegistryWorkflowV1({ version: '2', definition: wait('Review version two') });
        if (!publication) throw new Error('Expected a valid Store Workflow fixture');
        const catalogUrl = 'https://workflow-mcp.test/v1/community-index/catalog.json';
        const source = { sourceId: deriveMarketplaceSourceId(catalogUrl), itemId: 'weekly-review', version: '1' };
        const registryPaths: string[] = [];
        const serveListing = serveWeeklyReviewListing(source, publication, registryPaths);
        let offline = true;
        const boundary = await serveMountedDraftActionHome(definition, true, undefined, undefined, 'plain', [], [], undefined,
            undefined, undefined, { source: { id: source.sourceId, title: 'Store', url: catalogUrl, format: 'happier-catalog',
                kinds: ['workflow'], enabled: true, addedAt: 1 }, handleRequest: request => {
                    const response = serveListing(request);
                    return offline && response ? Response.json({}, { status: 503 }) : response;
                } });
        boundary.artifact.header = encodePlainArtifactStoredContent(WorkflowDefinitionArtifactHeaderV1Schema.parse({
            kind: 'workflow-definition.v1', definitionId: SAVED_TRIGGER_WORKFLOW_ID,
            revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'My weekly review', storeCopy: { lineage: { source,
                baseContentHash: hashRegistryCopyContentV1(definition) }, automations: [] } }, previewSteps: [],
        }));
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await vi.waitFor(() => expect(screen.findHostByTestId('workflow-editor-store-update-retry')).not.toBeNull(), { timeout: 5_000 });
        await act(async () => {
            readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'My unsaved name' }, 'Rename');
            readBodyProps()!.onCommitChange?.();
        });

        await screen.pressByTestIdAsync('workflow-editor-store-update-retry');
        await vi.waitFor(() => expect(registryPaths).toHaveLength(2));
        expect(screen.findHostByTestId('workflow-editor-store-update-retry')).not.toBeNull();

        offline = false;
        await screen.pressByTestIdAsync('workflow-editor-store-update-retry');
        await vi.waitFor(() => expect(screen.findHostByTestId('workflow-editor-store-update-notice')).not.toBeNull());
        expect(screen.findHostByTestId('workflow-editor-store-update-retry')).toBeNull();
        expect(readBodyProps()!.draftStore.get().name).toBe('My unsaved name');
        expect(boundary.updates).toEqual([]);
    });

    it('quietly presents a Store check refusal from the real Machine Action HTTP boundary', async () => {
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const { formatWorkflowProblemMessage } = await import('@/components/workflows/presentation/workflowProblemPresentation');
        const { hashRegistryCopyContentV1 } = await import('@happier-dev/protocol/registries');
        const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [{
            kind: 'wait', id: 'review', document: { text: 'Review private Store copy', references: [], attachments: [] },
        }] });
        let refused = false;
        const source = { sourceId: 'private-store', itemId: 'review', version: '1' };
        const boundary = await serveMountedDraftActionHome(definition, true, 'srv_store_refusal', undefined, 'plain', [], [], undefined,
            undefined, undefined, { source: { id: source.sourceId, title: 'Private Store',
                // Only a computer reads a private GitHub source; the App reads every other one itself.
                url: 'https://github.com/example/private-store', format: 'happier-catalog',
                kinds: ['workflow'], enabled: true, addedAt: 1, token: { secretRef: 'happier:shared-secret:v1:store' } },
                handleRequest: () => undefined });
        runActionBoundary = await createExternalActionAccountHttpBoundary({
            serverUrl: boundary.homes.home!.serverUrl, serverIdentityId: 'srv_store_refusal', accountId: 'account-a',
            machineId: 'machine-a', actionId: 'registries.updates.check', tokenEpoch: 0,
            requesterInvocation: 'none',
            execute: async () => { refused = true; return null; },
            failure: () => ({ errorCode: 'permission_denied', error: 'permission_denied' }),
        });
        boundary.artifact.header = encodePlainArtifactStoredContent(WorkflowDefinitionArtifactHeaderV1Schema.parse({
            kind: 'workflow-definition.v1', definitionId: SAVED_TRIGGER_WORKFLOW_ID,
            revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Private Store copy',
                storeCopy: { lineage: { source, baseContentHash: hashRegistryCopyContentV1(definition) }, automations: [] } }, previewSteps: [],
        }));
        daemonProjection.resolves = true;
        await publishMachineInventoryForTest(boundary.scope, [{ ...runActionBoundary.machineProjection,
            storageMode: 'plain', access: createPlainMachineRowFixture({ id: 'machine-a', accountId: 'account-a' }).access }]);
        const { resolveFreshMachineAdministrationExecutionTarget } = await import('@/sync/domains/machines/administration/executionTarget');
        expect(resolveFreshMachineAdministrationExecutionTarget({ serverIdentityId: 'srv_store_refusal', machineId: 'machine-a' },
            { accountScope: boundary.scope })).not.toBeNull();
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await waitForHomeGovernance(() => expect(readBodyProps()?.saveStatus).toMatchObject({ kind: 'saved' }));
        await vi.waitFor(() => expect(refused).toBe(true));
        await vi.waitFor(() => expect(screen.findAllByType(SurfaceStateCard).find(card =>
            card.props.testID === 'workflow-editor-store-update-unavailable')?.props).toMatchObject({
            kind: 'denied', accessibilitySemantics: 'status',
            reason: formatWorkflowProblemMessage({ ok: false, errorCode: 'permission_denied', error: 'permission_denied' }),
        }));
        expect(readAlert()).toBeUndefined();
        expect(boundary.updates).toEqual([]);
        expect(boundary.creates).toEqual([]);
    });

    it('does not write when Replace is cancelled after a Store Workflow was edited and saved after its open-time update check', async () => {
        const { freezeRegistryWorkflowV1, hashRegistryCopyContentV1 } = await import('@happier-dev/protocol/registries');
        const defaults = { agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } };
        const v1Definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults, blocks: [{
            kind: 'wait', id: 'review', document: { text: 'Review version one', references: [], attachments: [] },
        }] });
        const v2Definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults, blocks: [{
            kind: 'wait', id: 'review', document: { text: 'Review version two', references: [], attachments: [] },
        }] });
        const catalogUrl = 'https://workflow-mcp.test/v1/community-index/catalog.json';
        const source = { sourceId: deriveMarketplaceSourceId(catalogUrl), itemId: 'weekly-review', version: '1' };
        const publication = freezeRegistryWorkflowV1({ version: '2', definition: v2Definition });
        if (!publication) throw new Error('Expected a valid Store Workflow fixture');
        const registryPaths: string[] = [];
        const boundary = await serveMountedDraftActionHome(v1Definition, true, undefined, undefined, 'plain', [], [], undefined,
            undefined, undefined, { source: { id: source.sourceId, title: 'Store', url: catalogUrl, format: 'happier-catalog',
                kinds: ['workflow'], enabled: true, addedAt: 1 }, handleRequest: serveWeeklyReviewListing(source, publication, registryPaths) });
        boundary.artifact.header = encodePlainArtifactStoredContent(WorkflowDefinitionArtifactHeaderV1Schema.parse({
            kind: 'workflow-definition.v1',
            definitionId: SAVED_TRIGGER_WORKFLOW_ID,
            revision: { headerVersion: 1, bodyVersion: 1 },
            metadata: { title: 'Weekly review', storeCopy: { lineage: { source,
                baseContentHash: hashRegistryCopyContentV1(v1Definition) }, automations: [] } },
            previewSteps: [],
        }));

        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await vi.waitFor(() => expect(registryPaths).toEqual([`POST ${COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1}`]), { timeout: 5000 });
        const [{ decodePlainArtifactStoredContent, encodePlainArtifactStoredContent: encodeStoredContent },
            { WorkflowDefinitionArtifactBodyV1Schema: WorkflowBodySchema, WorkflowDefinitionArtifactHeaderV1Schema: WorkflowHeaderSchema },
            { publishHomeAccountChange }] = await Promise.all([
            import('@happier-dev/protocol/storage/artifactStoredContent'),
            import('@happier-dev/protocol/workflows/workflowDefinitionV1'),
            import('@/sync/runtime/orchestration/homeAccountChange'),
        ]);
        const header = WorkflowHeaderSchema.parse(
            decodePlainArtifactStoredContent(boundary.artifact.header),
        );
        const body = WorkflowBodySchema.parse(JSON.parse(
            (decodePlainArtifactStoredContent(boundary.artifact.body) as { body: string }).body,
        ));
        const locallyEditedDefinition = WorkflowDefinitionV1Schema.parse({ ...body.definition, blocks: [{
            ...body.definition.blocks[0]!, document: { text: 'Review my local changes first', references: [], attachments: [] },
        }] });
        boundary.artifact.header = encodeStoredContent({ ...header,
            revision: { headerVersion: 2, bodyVersion: 2 }, metadata: { ...header.metadata, title: 'My edited weekly review' } });
        boundary.artifact.body = encodeStoredContent({ body: JSON.stringify({ ...body, definition: locallyEditedDefinition }) });
        boundary.artifact.headerVersion = 2;
        boundary.artifact.bodyVersion = 2;
        await act(async () => publishHomeAccountChange(boundary.scope.serverId, [SAVED_TRIGGER_WORKFLOW_ID], { changeKinds: ['artifact'] }));
        await vi.waitFor(() => expect(readBodyProps()!.draftStore.get().name).toBe('My edited weekly review'));
        expect(boundary.updates).toHaveLength(0);

        await screen.pressByTestIdAsync('workflow-editor-menu.trigger');
        await settlePopoverLayout(screen);
        void screen.pressByTestIdAsync('workflow-editor-menu-store-update');
        await vi.waitFor(() => expect(readConfirmation()).toBeDefined(), { timeout: 2_000 });
        await pressConfirmation(false);
        await vi.waitFor(() => expect(readConfirmation()).toBeUndefined());
        expect(boundary.updates).toHaveLength(0);
        expect(boundary.creates).toHaveLength(0);
        expect(registryPaths).toEqual([`POST ${COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1}`]);
    });

    it('keeps a locally changed Store Workflow and creates the upstream version as a separate copy', async () => {
        const { freezeRegistryWorkflowV1, hashRegistryCopyContentV1 } = await import('@happier-dev/protocol/registries');
        const v1Definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [{
            kind: 'wait', id: 'review', document: { text: 'Review version one', references: [], attachments: [] },
        }] });
        const localDefinition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [{
            kind: 'wait', id: 'review', document: { text: 'Keep my local review', references: [], attachments: [] },
        }] });
        const v2Definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [{
            kind: 'wait', id: 'review', document: { text: 'Review version two', references: [], attachments: [] },
        }] });
        const catalogUrl = 'https://workflow-mcp.test/v1/community-index/catalog.json';
        const source = { sourceId: deriveMarketplaceSourceId(catalogUrl), itemId: 'weekly-review', version: '1' };
        const publication = freezeRegistryWorkflowV1({ version: '2', definition: v2Definition });
        if (!publication) throw new Error('Expected a valid Store Workflow fixture');
        const registryPaths: string[] = [];
        const boundary = await serveMountedDraftActionHome(localDefinition, true, undefined, undefined, 'plain', [], [], undefined,
            undefined, undefined, { source: { id: source.sourceId, title: 'Store', url: catalogUrl, format: 'happier-catalog',
                kinds: ['workflow'], enabled: true, addedAt: 1 }, handleRequest: serveWeeklyReviewListing(source, publication, registryPaths) });
        boundary.artifact.header = encodePlainArtifactStoredContent(WorkflowDefinitionArtifactHeaderV1Schema.parse({
            kind: 'workflow-definition.v1',
            definitionId: SAVED_TRIGGER_WORKFLOW_ID,
            revision: { headerVersion: 1, bodyVersion: 1 },
            metadata: { title: 'My weekly review', storeCopy: { lineage: { source,
                baseContentHash: hashRegistryCopyContentV1(v1Definition) }, automations: [] } },
            previewSteps: [],
        }));

        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await vi.waitFor(() => expect(registryPaths).toEqual([`POST ${COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1}`]), { timeout: 5000 });
        await screen.pressByTestIdAsync('workflow-editor-store-update-compare');
        await vi.waitFor(() => expect(readCustomModal('workflow-editor-store-update-comparison-modal')).toBeDefined());
        await screen.pressByTestIdAsync('workflow-editor-store-update-comparison-keep');
        await vi.waitFor(() => expect(boundary.creates).toHaveLength(1));
        expect(readConfirmation()).toBeUndefined();
        expect(boundary.updates).toEqual([]);
        const originalBody = decodePlainArtifactStoredContent(boundary.artifact.body) as { body: string };
        expect(WorkflowDefinitionArtifactBodyV1Schema.parse(JSON.parse(originalBody.body)).definition).toEqual(localDefinition);
        const createdHeader = WorkflowDefinitionArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(boundary.creates[0]!.header));
        expect(createdHeader.metadata.storeCopy).toMatchObject({ lineage: {
            source: { ...source, version: '2' }, baseContentHash: hashRegistryCopyContentV1(v2Definition),
        } });
        expect(registryPaths).toContain('GET /v1/community-index/listings/weekly-review/versions/2');
        const createdId = boundary.creates[0]!.id;
        expect(createdId).not.toBe(SAVED_TRIGGER_WORKFLOW_ID);
        await screen.unmount();
        const reopenedCopy = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: createdId }} />);
        await vi.waitFor(() => expect(readBodyProps()?.draftStore.get()?.blocks).toMatchObject(v2Definition.blocks));
        await reopenedCopy.unmount();
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await vi.waitFor(() => expect(readBodyProps()?.draftStore.get()?.blocks).toMatchObject(localDefinition.blocks));
    });

    it.each(['replace', 'replace edited', 'separate'] as const)('finishes a Store update that needs an Agent (%s)', async mode => {
        const { freezeRegistryWorkflowV1, hashRegistryCopyContentV1 } = await import('@happier-dev/protocol/registries');
        const retainedAgent = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
        const chosenAgent = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
        const authorAgent = { kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' },
            definitionId: 'author-cleaner' } as const;
        const review = { kind: 'step', id: 'review', document: { text: 'Review version one', references: [], attachments: [] },
            input: [], result: { kind: 'text' }, execution: { agentTarget: retainedAgent } } as const;
        const previous = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [review] });
        const edited = WorkflowDefinitionV1Schema.parse({ ...previous, blocks: [{ ...review,
            document: { ...review.document, text: 'Keep my local review' },
        }] });
        const savedDefinition = mode === 'replace' ? previous : edited;
        const publication = freezeRegistryWorkflowV1({ version: '2', definition: WorkflowDefinitionV1Schema.parse({
            ...previous,
            blocks: [{ ...review, execution: { agentTarget: authorAgent }, document: { ...review.document, text: 'Review version two' } }],
            alwaysAtEnd: [{ kind: 'step', id: 'cleanup', document: { text: 'Clean up', references: [], attachments: [] },
                input: [], result: { kind: 'text' }, execution: { agentTarget: authorAgent } }],
        }) });
        if (!publication) throw new Error('Expected a valid Store Workflow fixture');
        const catalogUrl = 'https://workflow-mcp.test/v1/community-index/catalog.json';
        const source = { sourceId: deriveMarketplaceSourceId(catalogUrl), itemId: 'weekly-review', version: '1' };
        const boundary = await serveMountedDraftActionHome(savedDefinition, true, undefined, undefined, 'plain', [], [], undefined,
            undefined, undefined, { source: { id: source.sourceId, title: 'Store', url: catalogUrl, format: 'happier-catalog',
                kinds: ['workflow'], enabled: true, addedAt: 1 }, handleRequest: serveWeeklyReviewListing(source, publication, []) });
        boundary.artifact.header = encodePlainArtifactStoredContent(WorkflowDefinitionArtifactHeaderV1Schema.parse({
            kind: 'workflow-definition.v1', definitionId: SAVED_TRIGGER_WORKFLOW_ID, revision: { headerVersion: 1, bodyVersion: 1 },
            metadata: { title: 'My weekly review', description: 'Keep my local purpose', storeCopy: { lineage: { source,
                baseContentHash: hashRegistryCopyContentV1(previous) }, automations: [] } }, previewSteps: [],
        }));
        const editorSource = { kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID } as const;
        let screen = await renderRunEditor(<WorkflowEditorHostScreen source={editorSource} />);
        const pressUpdate = async () => {
            if (mode === 'replace') {
                await vi.waitFor(() => expect(screen.findHostByTestId('workflow-editor-store-update-apply')).not.toBeNull());
                await screen.pressByTestIdAsync('workflow-editor-store-update-apply');
            } else {
                await waitForHomeGovernance(() => expect(readBodyProps()!.menuActions?.some(action =>
                    action.id === (mode === 'separate' ? 'storeUpdateKeepSeparate' : 'storeUpdate'))).toBe(true));
                await screen.pressByTestIdAsync('workflow-editor-menu.trigger');
                await settlePopoverLayout(screen);
                const action = mode === 'separate' ? 'workflow-editor-menu-store-update-keep-separate' : 'workflow-editor-menu-store-update';
                if (mode === 'separate') await screen.pressByTestIdAsync(action);
                else {
                    void screen.pressByTestIdAsync(action);
                    await vi.waitFor(() => expect(readConfirmation()).toBeDefined());
                    expect(readBodyProps()!.draftStore.get().blocks).toEqual(edited.blocks);
                    await pressConfirmation(true);
                }
            }
        };
        await pressUpdate();

        let setupSource: WorkflowEditorSource = editorSource;
        if (mode === 'separate') {
            await vi.waitFor(() => expect(routerSpy.push).toHaveBeenLastCalledWith({
                pathname: '/workflows/new', params: { definitionDraftSeedId: expect.any(String), serverId: boundary.scope.serverId },
            }));
            const { params } = routerSpy.push.mock.lastCall![0];
            setupSource = { kind: 'new', definitionDraftSeedId: params.definitionDraftSeedId };
            await screen.unmount();
            screen = await renderRunEditor(<WorkflowEditorHostScreen source={setupSource} />);
        }
        const expectSetup = () => expect(readBodyProps()?.draftStore.get()).toMatchObject({
            blocks: [{ id: 'review', document: { text: 'Review version two' }, execution: { agentTarget: retainedAgent } }],
            alwaysAtEnd: [{ id: 'cleanup' }],
        });
        await vi.waitFor(expectSetup);
        expect(boundary.updates).toEqual([]);
        expect(boundary.creates).toEqual([]);

        if (mode === 'replace') {
            await act(async () => readBodyProps()!.menuActions?.find(action => action.id === 'discardChanges')?.onSelect());
            expect(readBodyProps()!.draftStore.get().blocks).toEqual(previous.blocks);
            expect(boundary.updates).toEqual([]);
            expect(boundary.creates).toEqual([]);
            await pressUpdate();
            await vi.waitFor(expectSetup);
        }

        await act(async () => {
            const editor = readBodyProps()!;
            const draft = editor.draftStore.get();
            editor.onChange({ ...draft, alwaysAtEnd: draft.alwaysAtEnd?.map(block => block.kind === 'step' && block.id === 'cleanup'
                ? { ...block, execution: { ...block.execution, agentTarget: chosenAgent } } : block) });
        });
        await screen.unmount();
        screen = await renderRunEditor(<WorkflowEditorHostScreen source={setupSource} />);
        await vi.waitFor(() => expect(readBodyProps()?.draftStore.get().alwaysAtEnd)
            .toMatchObject([{ id: 'cleanup', execution: { agentTarget: chosenAgent } }]));
        await saveDirectlyFromUi();
        await waitForHomeGovernance(() => expect(readBodyProps()?.saveStatus).toMatchObject({ kind: 'saved' }));
        expect(boundary.updates).toHaveLength(mode === 'separate' ? 0 : 1);
        expect(boundary.creates).toHaveLength(mode === 'separate' ? 1 : 0);
        expect(boundary.requests.filter(isAutomationSetWrite)).toEqual([]);
        const definitionId = mode === 'separate' ? boundary.creates[0]!.id : SAVED_TRIGGER_WORKFLOW_ID;
        if (mode === 'separate') {
            const { createWorkflowDefinitionRoute } = await import('@/sync/domains/workflows/workflowRunRoute');
            await waitForHomeGovernance(() => expect(routerSpy.replace).toHaveBeenCalledWith(
                createWorkflowDefinitionRoute(definitionId)));
            const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
            expect(await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID })).toMatchObject({ definition: edited });
        }
        await screen.unmount();
        const reopened = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} />);
        await vi.waitFor(expectSetup);
        expect(readBodyProps()!.draftStore.get().alwaysAtEnd).toMatchObject([{ id: 'cleanup', execution: { agentTarget: chosenAgent } }]);
        expect(reopened.findHostByTestId('workflow-editor-store-update-notice')).toBeNull();
    });

    it.each(['unedited', 'keep', 'replace', 'cancel', 'deleted-child', 'conflict', 'offline', 'mixed',
        'peer save before Update', 'peer save during confirmation', 'peer save before Keep', 'peer edits an unedited copy'] as const)('compares a Store Workflow with the pinned upstream version and chooses %s', async (choice) => {
        const { freezeRegistryWorkflowV1, hashRegistryCopyContentV1 } = await import('@happier-dev/protocol/registries');
        const v1Definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [{
            kind: 'wait', id: 'review', document: { text: 'Review version one', references: [], attachments: [] },
        }] });
        const mixed = choice === 'mixed';
        const mixedDefinition = (name: string, text: string, newer: boolean) => {
            const review = { kind: 'step', id: 'review', name, document: { text, references: [], attachments: [] },
                ...(newer ? { retry: { maxAttempts: 2, allowSideEffects: true } } : {}) };
            const prepare = { kind: 'wait', id: 'prepare', document: { text: 'Prepare the release', references: [], attachments: [] } };
            return WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            }, blocks: newer ? [prepare, review] : [review, prepare] });
        };
        const localDefinition = mixed ? mixedDefinition('Local review', 'Keep my local review', false)
            : WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [{
                kind: 'wait', id: 'review', document: { text: 'Keep my local review', references: [], attachments: [] },
            }] });
        const v2Definition = mixed ? mixedDefinition('Release review', 'Review version two', true)
            : WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [{
                kind: 'wait', id: 'review', document: { text: 'Review version two', references: [], attachments: [] },
            }] });
        const catalogUrl = 'https://workflow-mcp.test/v1/community-index/catalog.json';
        const source = { sourceId: deriveMarketplaceSourceId(catalogUrl), itemId: 'weekly-review', version: '1' };
        const memberId = 'c0d9392b-44fe-4fdc-bc35-023c8ba34989';
        const memberKey = '1c1777a5-05f0-49d5-ad88-a7d8fbb350ed';
        const deletedId = '9a4537d2-8a83-4c44-8da8-89cbb8fb4c53';
        const withChild = (definition: typeof v2Definition, workflowRef: string) => ({
            ...definition, blocks: [...definition.blocks, { kind: 'workflow' as const, id: 'checklist', name: 'Checklist', workflowRef, input: {} }],
        });
        const deletedPrompt = { sourceRef: deletedId, key: memberKey, title: 'Release notes', markdown: 'Read the new release notes.' };
        const { buildMentionRefForKindV1, MENTION_KIND_V1 } = await import('@happier-dev/protocol/runtime/input/mentionRefV1');
        const { formatInlineReferenceTokenV1 } = await import('@happier-dev/protocol/runtime/input/inlineReferenceTokenV1');
        const withPrompt = (definition: typeof v2Definition) => {
            const kind = MENTION_KIND_V1.artifact;
            const ref = buildMentionRefForKindV1(kind, deletedPrompt.sourceRef);
            const token = formatInlineReferenceTokenV1({ label: deletedPrompt.title, ref });
            return WorkflowDefinitionV1Schema.parse({ ...definition, blocks: [...definition.blocks, {
                kind: 'wait', id: 'notes', document: { text: token, references: [{ kind, ref, token }], attachments: [] },
            }] });
        };
        const publication = freezeRegistryWorkflowV1(choice === 'deleted-child'
            ? { version: '2', definition: withChild(v2Definition, memberId), members: [{
                key: memberKey, sourceRef: memberId, title: 'Release checklist', definition: v2Definition,
            }] }
            : choice === 'keep'
                ? { version: '2', definition: withPrompt(v2Definition), prompts: [deletedPrompt] }
                : { version: '2', definition: v2Definition });
        if (!publication) throw new Error('Expected a valid Store Workflow fixture');
        const registryPaths: string[] = [];
        const serveListing = serveWeeklyReviewListing(source, publication, registryPaths);
        let offline = false;
        const startsUnedited = choice === 'unedited' || choice === 'peer edits an unedited copy';
        const storedDefinition = startsUnedited ? v1Definition
            : choice === 'deleted-child' ? withChild(localDefinition, deletedId)
                : choice === 'keep' ? withPrompt(localDefinition) : localDefinition;
        const boundary = await serveMountedDraftActionHome(storedDefinition, true, undefined, undefined, 'plain', [], [], undefined,
            undefined, undefined, { source: { id: source.sourceId, title: 'Store', url: catalogUrl, format: 'happier-catalog',
                kinds: ['workflow'], enabled: true, addedAt: 1 }, handleRequest: request => {
                    const response = serveListing(request);
                    return offline && request.path === COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1
                        ? Response.json({}, { status: 503 }) : response;
                } });
        boundary.artifact.header = encodePlainArtifactStoredContent(WorkflowDefinitionArtifactHeaderV1Schema.parse({
            kind: 'workflow-definition.v1', definitionId: SAVED_TRIGGER_WORKFLOW_ID,
            revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'My weekly review', storeCopy: { lineage: { source,
                baseContentHash: hashRegistryCopyContentV1(v1Definition) }, automations: [] } }, previewSteps: [],
        }));

        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await vi.waitFor(() => expect(registryPaths).toEqual([`POST ${COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1}`]), { timeout: 5_000 });
        await vi.waitFor(() => expect(screen.findHostByTestId('workflow-editor-store-update-notice')).not.toBeNull());
        await screen.pressByTestIdAsync('workflow-editor-store-update-compare');
        await vi.waitFor(() => expect(readCustomModal('workflow-editor-store-update-comparison-modal')).toBeDefined());
        const comparison = 'workflow-editor-store-update-comparison-sheet';
        expect(screen.findAllByTestId(comparison).length).toBeGreaterThan(0);
        expect(screen.findHostByTestId(`${comparison}-map-node-review`)).not.toBeNull();
        await screen.pressByTestIdAsync(`${comparison}-map-node-review`);
        expect(screen.findHostByTestId(`${comparison}-block:review-field:0`)?.props['aria-pressed']).toBe(true);
        expect(screen.getTextContent()).toContain(startsUnedited ? 'Review version one' : 'Keep my local review');
        expect(screen.getTextContent()).toContain('Review version two');
        const generalRow = screen.findHostByTestId(`${comparison}-block:review`);
        if (mixed) {
            const nameLabel = t('workflows.page.saveStatus.compareFieldOf', {
                part: 'Local review', field: t('workflows.page.saveStatus.compareName'),
            });
            expect(screen.getTextContent()).toContain(nameLabel);
            expect(screen.getTextContent()).toContain(`${t('workflows.page.saveStatus.newerVersion')} · Release review`);
            expect(generalRow?.props['aria-pressed']).toBe(true);
            expect(screen.findHostByTestId(`${comparison}-block:prepare`)).toBeNull();
            expect(screen.findAll(node => typeof node.type === 'string' && node.props.selectable === true)).toHaveLength(0);
            return;
        }
        expect(generalRow).toBeNull();
        expect(registryPaths).toEqual([
            `POST ${COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1}`,
            'GET /v1/community-index/listings/weekly-review/versions/2',
        ]);
        expect(screen.findHostByTestId('workflow-editor-store-update-comparison-keep') !== null).toBe(!startsUnedited);
        expect(screen.findHostByTestId('workflow-editor-store-update-comparison-update')).not.toBeNull();
        if (choice === 'deleted-child') {
            expect(screen.getTextContent()).toContain('Release checklist');
            expect(screen.getTextContent()).toContain(t('workflows.page.saveStatus.compareOnlyNewer'));
            await screen.pressByTestIdAsync('workflow-editor-store-update-comparison-keep');
            await vi.waitFor(() => expect(boundary.creates).toHaveLength(2));
            const created = boundary.creates.map(row => {
                const stored = decodePlainArtifactStoredContent(row.body) as { body: string };
                return { id: row.id, definition: WorkflowDefinitionArtifactBodyV1Schema.parse(JSON.parse(stored.body)).definition };
            });
            const copiedRoot = created.find(row => row.definition.blocks.some(block => block.kind === 'workflow'))!;
            const copiedChild = created.find(row => row.id !== copiedRoot.id)!;
            expect(copiedRoot.definition).toEqual(withChild(v2Definition, copiedChild.id));
            expect(copiedChild.definition).toEqual(v2Definition);
            expect(copiedChild.id).not.toBe(memberId);
            expect(boundary.updates).toEqual([]);
            return;
        }
        if (choice === 'peer save before Update' || choice === 'peer save during confirmation'
            || choice === 'peer save before Keep' || choice === 'peer edits an unedited copy') {
            const confirmUpdate = async () => {
                void screen.pressByTestIdAsync('workflow-editor-store-update-comparison-update');
                await vi.waitFor(() => expect(readConfirmation()).toBeDefined());
            };
            const pushBeforeUpdate = choice === 'peer save before Update';
            const keepAfterPush = choice === 'peer save before Keep';
            if (choice === 'peer save during confirmation') await confirmUpdate();
            const peerRevision = { headerVersion: 2, bodyVersion: 2 };
            const peerDefinition = WorkflowDefinitionV1Schema.parse({ ...storedDefinition, blocks: [{
                ...storedDefinition.blocks[0], name: 'Step renamed in the other window',
                document: { text: 'Keep my peer edit', references: [], attachments: [] },
            }] });
            const header = WorkflowDefinitionArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(boundary.artifact.header));
            boundary.artifact.header = encodePlainArtifactStoredContent({ ...header,
                revision: peerRevision, metadata: { ...header.metadata, title: 'Saved in the other window' },
            });
            boundary.artifact.body = encodePlainArtifactStoredContent({
                body: JSON.stringify({ kind: 'workflow-definition.v1', definition: peerDefinition }),
            });
            Object.assign(boundary.artifact, peerRevision);
            const peerArtifact = { ...boundary.artifact };
            if (pushBeforeUpdate || keepAfterPush) {
                const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
                await act(async () => publishHomeAccountChange(boundary.scope.serverId, [SAVED_TRIGGER_WORKFLOW_ID], {
                    changeKinds: ['artifact'],
                }));
                await vi.waitFor(() => expect(readBodyProps()?.draftStore.get()?.blocks).toMatchObject(peerDefinition.blocks));
                expect(screen.getTextContent()).not.toContain('Keep my peer edit');
            }
            const keepSeparateCopy = async () => {
                await screen.pressByTestIdAsync('workflow-editor-store-update-comparison-keep');
                await vi.waitFor(() => expect(boundary.creates.length > 0 || readAlert() !== undefined).toBe(true));
                expect(readAlert()).toBeUndefined();
                expect(boundary.creates).toHaveLength(1);
                expect(boundary.creates[0].id).not.toBe(SAVED_TRIGGER_WORKFLOW_ID);
                const stored = decodePlainArtifactStoredContent(boundary.creates[0].body) as { body: string };
                expect(WorkflowDefinitionArtifactBodyV1Schema.parse(JSON.parse(stored.body)).definition).toEqual(v2Definition);
                expect(boundary.updates).toEqual([]);
                expect(boundary.artifact).toEqual(peerArtifact);
            };
            if (keepAfterPush) {
                await keepSeparateCopy();
                return;
            }
            if (startsUnedited) {
                await screen.pressByTestIdAsync('workflow-editor-store-update-comparison-update');
                expect(readConfirmation()).toBeUndefined();
            } else {
                if (pushBeforeUpdate) await confirmUpdate();
                await pressConfirmation(true);
            }
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('workflows.save.conflictTitle')), { timeout: 3_000 });
            expect(screen.getTextContent()).toContain(t('workflows.page.saveStatus.compareYours', { value: 'Saved in the other window' }));
            expect(screen.getTextContent()).toContain('Keep my peer edit');
            expect(boundary.updates).toEqual([]);
            expect(boundary.creates).toEqual([]);
            expect(boundary.artifact).toMatchObject(peerRevision);
            const peerBody = decodePlainArtifactStoredContent(boundary.artifact.body) as { body: string };
            expect(WorkflowDefinitionArtifactBodyV1Schema.parse(JSON.parse(peerBody.body)).definition).toEqual(peerDefinition);
            expect(screen.findHostByTestId('workflow-editor-store-update-comparison-keep')).not.toBeNull();
            expect(screen.findHostByTestId('workflow-editor-store-update-comparison-update')).not.toBeNull();
            if (startsUnedited) {
                await keepSeparateCopy();
                return;
            }

            await confirmUpdate();
            await pressConfirmation(true);
            await vi.waitFor(() => expect(boundary.updates).toHaveLength(1));
            const stored = decodePlainArtifactStoredContent(boundary.artifact.body) as { body: string };
            expect(WorkflowDefinitionArtifactBodyV1Schema.parse(JSON.parse(stored.body)).definition).toEqual(v2Definition);
            return;
        }
        if (choice === 'conflict') {
            const header = WorkflowDefinitionArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(boundary.artifact.header));
            boundary.artifact.headerVersion = 2;
            boundary.artifact.header = encodePlainArtifactStoredContent({ ...header,
                revision: { ...header.revision, headerVersion: 2 },
            });
            await screen.pressByTestIdAsync('workflow-editor-store-update-comparison-keep');
            const { formatWorkflowProblemMessage } = await import('@/components/workflows/presentation/workflowProblemPresentation');
            await vi.waitFor(() => expect(readAlert()?.message).toBe(formatWorkflowProblemMessage({
                ok: false, errorCode: 'currentness_conflict', error: 'artifact_version_mismatch',
            })));
            expect(boundary.creates).toEqual([]);
            expect(boundary.updates).toEqual([]);
            return;
        }
        if (choice === 'unedited') {
            await screen.pressByTestIdAsync('workflow-editor-store-update-comparison-update');
            await vi.waitFor(() => expect(boundary.updates).toHaveLength(1));
            expect(readConfirmation()).toBeUndefined();
            expect(boundary.creates).toHaveLength(0);
        } else if (choice === 'keep') {
            expect(boundary.creates).toHaveLength(0);
            expect(boundary.updates).toHaveLength(0);
            await act(async () => readCustomModal('workflow-editor-store-update-comparison-modal')!.onRequestClose?.());
            await vi.waitFor(() => expect(readCustomModal('workflow-editor-store-update-comparison-modal')).toBeUndefined());
            expect(boundary.creates).toHaveLength(0);
            expect(boundary.updates).toHaveLength(0);
        } else {
            void screen.pressByTestIdAsync('workflow-editor-store-update-comparison-update');
            await vi.waitFor(() => expect(readConfirmation()).toBeDefined());
            expect(readConfirmation()?.message).toEqual(expect.any(String));
            expect(readConfirmation()?.message).not.toBe('');
            offline = choice === 'offline';
            await pressConfirmation(choice === 'replace' || choice === 'offline');
            if (choice === 'replace') await vi.waitFor(() => expect(boundary.updates).toHaveLength(1));
            else if (choice === 'offline') {
                await vi.waitFor(() => {
                    expect(readCustomModal('workflow-editor-store-update-comparison-modal')).toBeUndefined();
                    expect(screen.getTextContent()).toContain(t('promptLibrary.registriesStatus.unreachable'));
                });
                expect(boundary.updates).toHaveLength(0);
            } else expect(boundary.updates).toHaveLength(0);
            expect(boundary.creates).toHaveLength(0);
        }
        const storedBody = decodePlainArtifactStoredContent(boundary.artifact.body) as { body: string };
        expect(WorkflowDefinitionArtifactBodyV1Schema.parse(JSON.parse(storedBody.body)).definition)
            .toEqual(choice === 'replace' || choice === 'unedited' ? v2Definition : storedDefinition);
    });

    it('publishes a named Account Action Machine Skip after native Save and leaves agent refusals with their caller', async () => {
        const { readPresentationNotices, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
        const expectNamedSkip = async (workflow: string) => {
            const message = t('workflows.triggers.checks.skippedNeedsMachine', { workflow });
            await vi.waitFor(() => expect(readPresentationNotices().filter(notice => notice.message === message))
                .toMatchObject([{ message, severity: 'info' }]));
            for (const notice of readPresentationNotices()) {
                if (notice.message === message) retirePresentationNotice(notice.key);
            }
            expect(readAlert()).toBeUndefined();
        };
        const actionId = getActionSpec('workflow.definition.update').id;
        const reference = { automationId: 'save-check', triggerId: 'before-save', triggerRevision: 1 };
        const action = { kind: 'action' as const, actionIds: [actionId], phase: 'before' as const, mode: 'notify' as const };
        const trigger = createWorkflowAutomationTriggerDetailFixture(reference.automationId, {
            triggerId: reference.triggerId,
            trigger: { ...action, enabled: true, triggerDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: 'plain', binding: { ...reference, v: 1, triggerKind: 'action' }, definition: action,
            }) },
        }, reference.triggerRevision);
        const definition = AutomationDefinitionDetailSchema.parse({
            ...createWorkflowAutomationDetailFixture({
                id: reference.automationId, workflowDefinitionId: SAVED_TRIGGER_WORKFLOW_ID, revision: 1,
            }),
            assignments: [], triggers: [trigger],
            executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null, placement: 'action_invocation',
                workflow: { t: 'plain', v: { executionTarget: { kind: 'session' } } } },
        });
        // Keep the cached index unique to this Home. The projectless Action Link
        // reaches Home admission, where it needs the occurrence's Machine.
        const { kind: _kind, ...matching } = action;
        const boundary = await serveMountedDraftActionHome(undefined, true, 'srv_workflow-machine-skip', undefined, 'plain', [], [], {
            v: 1, rows: [{ ...reference, ...matching,
                workflowId: SAVED_TRIGGER_WORKFLOW_ID, workflowRevision: 1, ownerAccountId: 'account-a' }],
        }, undefined, {
            definition,
            admit(input) {
                expect(input.triggers).toEqual([reference]);
                expect(input.evidence).toMatchObject({ actionId, phase: 'before' });
                expect(input.evidence.machineId).toBeUndefined();
                return { results: [{ automationId: reference.automationId, triggerId: reference.triggerId,
                    kind: 'skipped', reason: 'machineRequired' }] };
            },
        });
        const { useMountedActionExecution } = await import('@/components/approvals/useMountedActionExecution');
        let mounted: ReturnType<typeof useMountedActionExecution> | undefined;
        function Editor() {
            mounted = useMountedActionExecution(boundary.scope);
            return <WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />;
        }
        await renderRunEditor(<Editor />);
        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Renamed saved workflow' }));
        await saveDirectlyFromUi();
        expect(boundary.updates).toHaveLength(1);
        expect(WorkflowDefinitionArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(boundary.artifact.header)).metadata.title)
            .toBe('Renamed saved workflow');
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' });
        expect(boundary.requests.some(request => request.path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1)).toBe(true);
        await expectNamedSkip('Renamed saved workflow');
        const { createFrontDoorActionExecute, createFrontDoorUiActionExecutor, createFrontDoorRuntimeActionExecutor } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const execute = createFrontDoorActionExecute();
        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Agent renamed workflow' }));
        const address = { scope: boundary.scope, draftId: readBodyProps()!.draftStore.get().draftId };
        await act(async () => expect(await execute('workflow.authoring.draft.save', address, {
            surface: 'agent', authority: 'account_automation', serverId: boundary.scope.serverId,
            runtimeAccountId: boundary.scope.accountId,
        })).toMatchObject({ ok: true, result: { status: 'refused', reason: expect.any(String) } }));
        expect(boundary.updates).toHaveLength(1);
        expect(readAlert()).toBeUndefined();

        const nested = createFrontDoorActionExecute({ execute, executeConfirmed: execute.confirmed, prepare: execute.prepare });
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        for (const mode of ['confirmed', 'prepared'] as const) {
            const current = await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID });
            const input = { definitionId: current.definitionId, expectedRevision: current.revision,
                definition: current.definition, metadata: { ...current.metadata, title: `${mode} Save` } };
            const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: boundary.scope.serverId };
            let rerun: (() => Promise<unknown>) | undefined;
            await act(async () => {
                if (mode === 'confirmed') expect(await nested.confirmed('workflow.definition.update', input, context)).toMatchObject({ ok: true,
                    automationNotices: [expect.objectContaining({ code: 'action_automation_skipped', reason: 'machineRequired' })] });
                else {
                    const prepared = await nested.prepare('workflow.definition.update', input, context);
                    if (prepared.kind !== 'ready') throw new Error(`Expected prepared Save: ${JSON.stringify(prepared)}`);
                    rerun = prepared.invocation.run;
                    expect(await rerun()).toMatchObject({ ok: true,
                        automationNotices: [expect.objectContaining({ code: 'action_automation_skipped', reason: 'machineRequired' })] });
                }
            });
            expect(readAlert()).toBeUndefined();
            if (rerun) {
                const updates = boundary.updates.length;
                await act(async () => { expect(await rerun!()).toMatchObject({ ok: true }); });
                expect(boundary.updates).toHaveLength(updates);
                expect(readAlert()).toBeUndefined();
            }
        }

        const host = { execute: nested, executeConfirmed: nested.confirmed, prepare: nested.prepare };
        const executeUi = createFrontDoorUiActionExecutor(host, { serverId: boundary.scope.serverId });
        const executeRuntimeUi = createFrontDoorRuntimeActionExecutor(host);
        for (const mode of ['ui', 'runtime-ui', 'mounted-ui'] as const) {
            const current = await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID });
            const input = { definitionId: current.definitionId, expectedRevision: current.revision,
                definition: current.definition, metadata: { ...current.metadata, title: `${mode} Save` } };
            await act(async () => {
                const result = mode === 'ui' ? await executeUi('workflow.definition.update', input)
                    : mode === 'mounted-ui' ? await mounted!.executeValue('workflow.definition.update', input)
                    : await executeRuntimeUi({ actionId: 'workflow.definition.update', input,
                        context: { surface: 'ui', serverId: boundary.scope.serverId } });
                expect(result).toMatchObject({ definitionId: SAVED_TRIGGER_WORKFLOW_ID });
            });
            await expectNamedSkip(`${mode} Save`);
        }
        const current = await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID });
        await act(async () => expect(await mounted!.executeForCaller('workflow.definition.update', {
            definitionId: current.definitionId, expectedRevision: current.revision, definition: current.definition,
            metadata: { ...current.metadata, title: 'Mounted caller Save' },
        }, { surface: 'ui', authority: 'present_user', serverId: boundary.scope.serverId })).toMatchObject({ ok: true,
            automationNotices: [expect.objectContaining({ code: 'action_automation_skipped', reason: 'machineRequired' })] }));
        expect(readAlert()).toBeUndefined();
    });

    it('keeps a managed Run source and target in the ordinary sentence draft through edit and Save', async () => {
        const boundary = await serveMountedDraftActionHome(undefined, false, undefined, undefined, 'plain', [], [
            createWorkflowRunSummaryFixture({ id: 'source-task-run', ownerAccountId: 'account-a', machineId: 'machine-a' }),
        ]);
        const { buildManagedCreationScopeTriggerTarget } = await import('@/sync/domains/machines/managedCreationScopeTrigger');
        const { prepareWorkflowSentenceEditorEntry } = await import('@/components/workflows/authoring/workflowSentenceAuthoring');
        const targets = (['stop', 'delete'] as const).map(effect => buildManagedCreationScopeTriggerTarget({
            homeId: 'source-home', managedId: 'source-managed', effect, supportedIntents: ['stop', 'delete'],
        }));
        const stop = targets[0];
        const remove = targets[1];
        if (stop?.kind !== 'inline' || remove?.kind !== 'inline') throw new Error('Expected ordinary managed Action definitions');
        const step = stop.definition.blocks[0];
        if (step?.kind !== 'action') throw new Error('Expected the managed Action leaf');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the source Account');
        const source = { kind: 'workflow_run', runId: 'source-task-run' } as const;
        const trigger = { kind: 'runLifecycle', source, condition: 'terminal', enabled: true } as const;
        const entry = prepareWorkflowSentenceEditorEntry({ name: 'Keep task', step, trigger,
            project: { machineId: 'machine-a', directory: '/repo' }, executionTarget: 'detached_run' }, lifetime);
        if (!entry) throw new Error('Expected a current source entry');
        await renderScreen(<WorkflowEditorHostScreen accountLifetime={lifetime}
            source={{ kind: 'new', definitionDraftSeedId: entry.params.definitionDraftSeedId }} />);
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.settings.triggers.rows).toMatchObject([{ trigger }]);
        expect(boundary.creates).toHaveLength(0);
        expect(boundary.automationCreates).toHaveLength(0);
        await act(async () => { readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), blocks: remove.definition.blocks }); });
        let result: unknown;
        await act(async () => { result = await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {}); });
        expect(result, JSON.stringify({ result, saveStatus: readBodyProps()!.saveStatus,
            requests: boundary.requests.filter(request => request.path.startsWith('/v3/automations')
                || request.path.startsWith('/v1/machines/managed')).map(request => ({ path: request.path, body: request.body })),
        })).toMatchObject({ status: 'applied' });
        expect(boundary.creates).toHaveLength(1);
        expect(readArtifactMutation(boundary.creates[0]).request.definition.blocks).toEqual(remove.definition.blocks);
        expect(boundary.automationCreates).toHaveLength(1);
        expect(boundary.automationCreates[0]).toMatchObject({ triggers: [{ trigger }] });
    });

    it.each([false, true])('applies draft Action admission enabled=%s to companion Add', async enabled => {
        const { WORKFLOW_AUTHORING_ACTION_ID } = await import('@happier-dev/protocol/actions/workflowAuthoringActionIds');
        const boundary = await serveMountedDraftActionHome(undefined, true, undefined, {
            actionsSettingsV1: { v: 1, actions: { [WORKFLOW_AUTHORING_ACTION_ID.draftEdit]: { enabled } } },
        });
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const { readWorkflowEventWhen } = await import('../events/workflowEventFacts');
        const subject = { kind: 'session', serverId: boundary.scope.serverId, sessionId: 'matching-session' } as const;
        const when = readWorkflowEventWhen({ kind: 'session', key: 'session-start', sessionId: subject.sessionId, event: 'started',
            sourceRevision: 1, occurredAt: 10, coverage: 'live' }, { subject, label: 'Matching Session' });
        if (when === null) throw new Error('Expected a Session start');
        let clientId: string | undefined;
        let secondId: string | undefined;
        await act(async () => {
            const add = readBodyProps()!.onAddTriggerWhen!;
            clientId = await add(when);
            if (clientId !== undefined) secondId = await add(when);
        });
        expect(clientId !== undefined).toBe(enabled);
        expect(readBodyProps()!.history!.undoLabel !== null).toBe(enabled);
        if (enabled) {
            expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.settings.triggers).toMatchObject({ rows: [
                { identity: { clientId }, trigger: { kind: 'sessionLifecycle', subject } },
                { identity: { clientId: secondId }, trigger: { kind: 'sessionLifecycle', subject } },
            ] });
            expect(secondId).not.toBe(clientId);
        }
        expect(boundary.automationCreates).toHaveLength(0);
    });

    it('adds and selectively undoes an exact Session start in a mounted draft with saved Deploy triggers', async () => {
        const { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } = await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
        const { AUTOMATION_SESSION_LIFECYCLE_EVENT_GROUPS_V1 } = await import('@happier-dev/protocol/automations/automationSessionLifecycle');
        const { readWorkflowEventWhen } = await import('../events/workflowEventFacts');
        const boundary = await serveMountedDraftActionHome();
        const project = { machineId: 'machine-a', directory: '/repo' };
        const actionIds = [DEPLOYMENT_DEPLOY_ACTION_ID_V1];
        const turnEvents = [...AUTOMATION_SESSION_LIFECYCLE_EVENT_GROUPS_V1.turnEnds];
        const triggers = [
            { kind: 'action', enabled: true, phase: 'after', actionIds,
                filter: { v: 1, all: [{ op: 'eq', field: '/outcome', value: 'failed' }] } },
            { kind: 'action', enabled: true, phase: 'before', mode: 'wait', actionIds,
                subject: { kind: 'environment', serverId: boundary.scope.serverId, environmentId: 'deploy-environment' } },
            { kind: 'sessionLifecycle', enabled: true, events: turnEvents, policy: { kind: 'nextMatches', count: 3 },
                subject: { kind: 'machine', serverId: boundary.scope.serverId, machineId: project.machineId } },
            { kind: 'sessionLifecycle', enabled: true, events: turnEvents, policy: { kind: 'everyMatch' } },
        ] satisfies Parameters<typeof addDirectTrigger>[0]['trigger'][];
        for (const trigger of triggers) {
            await addDirectTrigger({ workflow: SAVED_TRIGGER_WORKFLOW_ID, project, trigger });
        }
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const draft = () => readBodyProps()!.mountedDraftActions!.getSnapshot()!;
        await vi.waitFor(() => expect(draft().settings.triggers.rows).toHaveLength(triggers.length));
        const saved = draft().settings.triggers.rows;
        expect(saved.map(row => row.identity.triggerId)).toEqual(triggers.map(() => expect.any(String)));
        const writesBefore = boundary.requests.filter(isAutomationSetWrite);

        const subject = { kind: 'session', serverId: boundary.scope.serverId, sessionId: 'fresh-owned-session' } as const;
        const when = readWorkflowEventWhen({ kind: 'session', key: 'session-start', sessionId: subject.sessionId,
            event: 'started', sourceRevision: 1, occurredAt: 10, coverage: 'live' }, { subject, label: 'Fresh owned Session' });
        if (when === null) throw new Error('Expected a Session start');
        let clientId: string | undefined;
        await act(async () => { clientId = await readBodyProps()!.onAddTriggerWhen!(when); });
        expect(clientId, 'Session-start Companion Add must accept the current mounted draft').toEqual(expect.any(String));
        expect(draft().settings.triggers.rows).toEqual([...saved, expect.objectContaining({
            identity: { clientId }, trigger: { kind: 'sessionLifecycle', enabled: true, subject,
                events: ['sessionStarted'], policy: { kind: 'everyMatch' } },
        })]);
        expect(readBodyProps()!.canUndoAddedTrigger?.(clientId!)).toBe(true);
        await act(async () => { await readBodyProps()!.onUndoAddedTrigger!(clientId!); });
        expect(draft().settings.triggers.rows).toEqual(saved);
        expect(draft().dirty).toBe(false);
        expect(boundary.requests.filter(isAutomationSetWrite)).toEqual(writesBefore);
        expect(boundary.updates).toHaveLength(0);
    });

    // QA-B E12: Live events' Added reads the editor's triggers, so Undo offers Add again and Redo shows Added.
    it('answers whether a Live events add is still a trigger across Undo and Redo', async () => {
        await serveMountedDraftActionHome();
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const { createDefaultWhen } = await import('../triggers/sessionTriggerForm');
        let clientId = '';
        await act(async () => { clientId = (await readBodyProps()!.onAddTriggerWhen!(createDefaultWhen('schedule'))) ?? ''; });
        expect(readBodyProps()!.hasTriggerRow!(clientId)).toBe(true);
        await act(async () => { readBodyProps()!.history!.undo(); });
        expect(readBodyProps()!.hasTriggerRow!(clientId)).toBe(false);
        await act(async () => { readBodyProps()!.history!.redo(); });
        expect(readBodyProps()!.hasTriggerRow!(clientId)).toBe(true);
    });

    it.each(['press', 'agent', 'when-remove'] as const)('admits pending Machine Add and selective removal through the draft owner (%s)', async entry => {
        const { WORKFLOW_AUTHORING_ACTION_ID } = await import('@happier-dev/protocol/actions/workflowAuthoringActionIds');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const boundary = await serveMountedDraftActionHome();
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const executor = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: boundary.scope.serverId, runtimeAccountId: boundary.scope.accountId };
        const editTrigger = async (triggerEdit: unknown, expectedDraftRevision?: number) => {
            const draft = readBodyProps()!.mountedDraftActions!.getSnapshot()!;
            return executor.execute(WORKFLOW_AUTHORING_ACTION_ID.draftEdit, { scope: draft.scope, draftId: draft.draftId,
                expectedDraftRevision: expectedDraftRevision ?? draft.draftRevision, triggerEdit }, context);
        };
        const add = async (event: 'online' | 'offline') => {
            const nativeEvent = { kind: 'machine', machineId: 'machine-a', event,
                key: event, sourceRevision: 1, occurredAt: 10, coverage: 'retained' } as const;
            if (entry !== 'agent') {
                return (await readBodyProps()!.onAddTriggerWhen!({ kind: 'pluginEvent', value: null }, { nativeEvent })) ?? '';
            }
            const clientId = `agent-${event}`;
            expect(await editTrigger({ kind: 'stageMachineEvent', clientId, nativeEvent }))
                .toMatchObject({ ok: true, result: { status: 'applied' } });
            return clientId;
        };
        let first = '';
        let second = '';
        await act(async () => {
            first = await add('online');
            second = await add('offline');
        });
        const previous = readBodyProps()!.mountedDraftActions!.getSnapshot()!.draftRevision;
        await act(async () => { readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Keep this title' }); });
        expect(await editTrigger({ kind: 'removeAdded', clientId: first }, previous))
            .toMatchObject({ ok: false, errorCode: 'stale_draft_revision' });
        expect(readBodyProps()!.canUndoAddedTrigger?.(first)).toBe(true);
        const beforeRemove = readBodyProps()!.mountedDraftActions!.getSnapshot()!;
        const address = { scope: beforeRemove.scope, draftId: beforeRemove.draftId };
        if (entry === 'when-remove') {
            const findBlock = () => screen.findByType(WorkflowEditorBody)?.findAllByType(WorkflowTriggerBlock)
                .find(block => block.props.testID === `workflow-editor-trigger:new:${first}`);
            if (!findBlock()) await screen.pressByTestIdAsync('workflow-editor-when-toggle');
            const block = findBlock();
            expect(block).toBeDefined();
            await act(async () => block!.props.onRemove());
            await vi.waitFor(() => expect(readBodyProps()!.hasTriggerRow!(first)).toBe(false));
        } else {
            await act(async () => {
                if (entry === 'press') await readBodyProps()!.onUndoAddedTrigger!(first);
                else expect(await editTrigger({ kind: 'removeAdded', clientId: first }))
                    .toMatchObject({ ok: true, result: { status: 'applied' } });
            });
        }
        expect(readBodyProps()!.hasTriggerRow!(first)).toBe(false);
        expect(await editTrigger({ kind: 'removeAdded', clientId: second }, beforeRemove.draftRevision))
            .toMatchObject({ ok: false, errorCode: 'stale_draft_revision' });
        await act(async () => {
            expect(await executor.execute(WORKFLOW_AUTHORING_ACTION_ID.draftUndo, address, context))
                .toMatchObject({ ok: true, result: { status: 'applied' } });
        });
        expect(readBodyProps()!.hasTriggerRow!(first)).toBe(true);
        expect(readBodyProps()!.hasTriggerRow!(second)).toBe(true);
        expect(readBodyProps()!.draftStore.get().name).toBe('Keep this title');
        expect(readBodyProps()!.saveStatus).toEqual({ kind: 'unsaved' });
        expect(await executor.execute(WORKFLOW_AUTHORING_ACTION_ID.draftGet, address, context))
            .toMatchObject({ ok: true, result: { status: 'available', drafts: [{
                incompleteTriggers: { pending: [
                    { clientId: first, nativeEvent: { event: 'online' } },
                    { clientId: second, nativeEvent: { event: 'offline' } },
                ], edits: {} },
            }] } });
        expect(boundary.updates).toHaveLength(0);
        expect(boundary.automationCreates).toHaveLength(0);
    });

    it('keeps a pending Machine Add out of the draft when Edit is disabled', async () => {
        const { WORKFLOW_AUTHORING_ACTION_ID } = await import('@happier-dev/protocol/actions/workflowAuthoringActionIds');
        const boundary = await serveMountedDraftActionHome(undefined, true, undefined, {
            actionsSettingsV1: { v: 1, actions: { [WORKFLOW_AUTHORING_ACTION_ID.draftEdit]: { enabled: false } } },
        });
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const nativeEvent = { kind: 'machine', key: 'machine-online', machineId: 'machine-a', event: 'online',
            sourceRevision: 1, occurredAt: 10, coverage: 'retained' } as const;
        await act(async () => {
            expect(await readBodyProps()!.onAddTriggerWhen!({ kind: 'pluginEvent', value: null }, { nativeEvent })).toBeUndefined();
        });
        expect(readBodyProps()!.history!.undoLabel).toBeNull();
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' });
        expect(boundary.automationCreates).toHaveLength(0);
    });

    it('records a Machine event awaiting setup in the mounted draft, with one Undo and Redo', async () => {
        const boundary = await serveMountedDraftActionHome();
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const fact = { kind: 'machine', key: 'machine-online', machineId: 'machine-a', event: 'online',
            sourceRevision: 1, occurredAt: 10, coverage: 'retained' } as const;
        const { readWorkflowEventDraftIntent } = await import('../events/workflowEventFacts');
        const seed = readWorkflowEventDraftIntent(fact);
        if (!seed?.nativeEvent) throw new Error('Expected a Machine event setup seed');
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' });
        let clientId = '';
        await act(async () => { clientId = (await readBodyProps()!.onAddTriggerWhen!({ kind: 'pluginEvent', value: null }, { nativeEvent: seed.nativeEvent })) ?? ''; });
        expect(readBodyProps()!.saveStatus).toEqual({ kind: 'unsaved' });
        expect(readBodyProps()!.hasTriggerRow!(clientId)).toBe(true);
        expect(readBodyProps()!.history!.undoLabel).not.toBeNull();
        await act(async () => { readBodyProps()!.history!.undo(); });
        expect(readBodyProps()!.hasTriggerRow!(clientId)).toBe(false);
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' });
        expect(readBodyProps()!.history!.undoLabel).toBeNull();
        await act(async () => { readBodyProps()!.history!.redo(); });
        expect(readBodyProps()!.hasTriggerRow!(clientId)).toBe(true);
        expect(readBodyProps()!.saveStatus).toEqual({ kind: 'unsaved' });
        expect(boundary.creates).toHaveLength(0);
        expect(boundary.automationCreates).toHaveLength(0);
    });

    it('explains a refused Save after Machine Event Add and preserves the draft for setup', async () => {
        const eventRef = { pluginId: 'com.acme.events', localId: 'machine-online' };
        const boundary = await serveMountedDraftActionHome(undefined, true, undefined, undefined, 'plain', [
            { event: eventRef, payloadSchema: { type: 'object', properties: {} } },
        ]);
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const nativeEvent = { kind: 'machine', key: 'online-to-save', machineId: 'machine-a', event: 'online',
            sourceRevision: 1, occurredAt: 10, coverage: 'retained' } as const;
        let clientId = '';
        await act(async () => {
            clientId = (await readBodyProps()!.onAddTriggerWhen!({ kind: 'pluginEvent', value: null }, { nativeEvent })) ?? '';
        });
        await act(async () => { readBodyProps()!.history!.undo(); });
        await act(async () => { readBodyProps()!.history!.redo(); });
        await act(async () => {
            expect(await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {})).toEqual({
                status: 'refused', reason: 'workflow_trigger_setup_required',
            });
        });
        await saveDirectlyFromUi();
        expect(readAlert()?.message).toBe(t('workflows.triggers.card.incomplete'));
        expect(readBodyProps()!.hasTriggerRow!(clientId)).toBe(true);
        expect(boundary.updates).toHaveLength(0);
        expect(boundary.automationCreates).toHaveLength(0);
        await pressAlertButton('cancel');

        // The ordinary trigger control supplies the configuration it gets from Event setup.
        const section = readBodyProps()!.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Missing trigger editor');
        const { commitWorkflowTriggerWhen } = await import('../triggers/workflowTriggerStarts');
        const configured = commitWorkflowTriggerWhen({ draft: section.props.draft, row: { kind: 'new', clientId }, enabled: true,
            when: { kind: 'pluginEvent', value: { kind: 'pluginEvent', enabled: true, eventRef,
                sourceInstanceId: 'machine-online', sourceContractVersion: 1, sourceConfig: {}, displayLabel: 'Machine online',
                filter: null, maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull',
                    watcherMaterializationRef: { machineId: 'machine-a', pluginId: eventRef.pluginId, materializationId: 'configured-event' } } } } });
        if (!configured) throw new Error('Expected a configured Event trigger');
        await act(async () => {
            readBodyProps()!.onChangeProjectTarget!({ machineId: 'machine-a', directory: '/repo' });
        });
        await act(async () => {
            section.props.incomplete!.onChange(current => ({ ...current, pending: current.pending.filter(row => row.clientId !== clientId) }));
            section.props.onChangeDraft(configured);
        });
        await saveDirectlyFromUi();
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' });
        expect(boundary.automationCreates).toMatchObject([{ triggers: [{ trigger: { eventRef, sourceInstanceId: 'machine-online' } }] }]);
    });

    it('shows Checking and lets the person cancel a mounted Save while its automation index seed is held', async () => {
        const seed = createDeferred<Response>();
        const boundary = await serveMountedDraftActionHome(undefined, true, 'srv_workflow-index-held', undefined, 'plain', [], [], () => seed.promise);
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await act(async () => { readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Keep this draft after Cancel' }); });
        const seedRequests = () => boundary.requests.filter(request => request.method === 'GET' && request.path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1);
        try {
            await screen.pressByTestIdAsync('workflow-editor-save');
            await vi.waitFor(() => expect(seedRequests()).toHaveLength(1));
            expect(boundary.updates).toHaveLength(0);
            expect(screen.findByTestId('workflow-editor-save-cancel')).not.toBeNull();
            expect(screen.findByTestId('workflow-editor-save-status-text')?.props.children).toBe(t('workflows.triggers.checks.checking'));

            await screen.pressByTestIdAsync('workflow-editor-save-cancel');
            await vi.waitFor(() => expect(readBodyProps()!.savePending).toBe(false));
            expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'unsaved' });
            expect(readBodyProps()!.draftStore.get().name).toBe('Keep this draft after Cancel');
            expect(boundary.updates).toHaveLength(0);
            expect(screen.findByTestId('workflow-editor-save-cancel')).toBeNull();
            expect(readAlert()).toBeUndefined();

            const update = boundary.holdNextUpdate();
            try {
                await screen.pressByTestIdAsync('workflow-editor-save');
                expect(screen.findByTestId('workflow-editor-save-cancel')).not.toBeNull();
                await act(async () => {
                    seed.resolve(Response.json({ v: 1, rows: [] }));
                });
                await vi.waitFor(() => expect(boundary.updates).toHaveLength(1));
                expect(screen.findByTestId('workflow-editor-save-cancel')).toBeNull();
                expect(readBodyProps()!.savePending).toBe(true);
                expect(seedRequests()).toHaveLength(1);
            } finally {
                update.resolve();
            }
            await vi.waitFor(() => expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' }));
            expect(boundary.updates).toHaveLength(1);
            expect(readAlert()).toBeUndefined();
        } finally {
            seed.resolve(Response.json({ v: 1, rows: [] }));
        }
    });

    it('shows the Action warning after a mounted Save proceeds with a failed automation index', async () => {
        const boundary = await serveMountedDraftActionHome(undefined, true, 'srv_workflow-index-unavailable', undefined, 'plain', [], [], 'unavailable');
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await act(async () => { readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Saved after an index failure' }); });
        await saveDirectlyFromUi();
        // Save is two Actions, the draft's and the Workflow's, and each asks for its own subject.
        expect(boundary.requests.filter(request => request.method === 'GET' && request.path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1)).toHaveLength(2);
        expect(boundary.updates).toHaveLength(1);
        expect(WorkflowDefinitionArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(boundary.artifact.header)).metadata.title)
            .toBe('Saved after an index failure');
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' });
        // R11: the Save proceeded, so the note is a passing notice, not a dialog.
        expect(readAlert()).toBeUndefined();
        const { readPresentationNotices } = await import('@/components/sessions/presentation/presentationNotices');
        await vi.waitFor(() => expect(readPresentationNotices().map(notice => notice.message))
            .toContain(t('workflows.triggers.checks.notChecked')));
    });

    it('waits for the shared features read and visibly checks Automations when that read is inconclusive', async () => {
        const features = createDeferred<Response>();
        const index = createDeferred<Response>();
        const featuresRequested = createDeferred<void>();
        let holdFeatures = false;
        const boundary = await serveMountedDraftActionHome(undefined, true, 'srv_workflow-features-held',
            undefined, 'plain', [], [], () => index.promise, () => {
                if (!holdFeatures) return undefined;
                featuresRequested.resolve();
                return features.promise;
            });
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await act(async () => { readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Wait for Action admission' }); });
        const indexReads = () => boundary.requests.filter(request => request.method === 'GET' && request.path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1);
        const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        holdFeatures = true;
        resetServerFeaturesClientForTests();
        const snapshot = getServerFeaturesSnapshot({ serverId: boundary.scope.serverId });
        try {
            await featuresRequested.promise;
            await screen.pressByTestIdAsync('workflow-editor-save');
            await vi.waitFor(() => expect(screen.findByTestId('workflow-editor-save-cancel')).not.toBeNull());
            expect(screen.findByTestId('workflow-editor-save-status-text')?.props.children).toBe(t('workflows.triggers.checks.checking'));
            expect(boundary.updates).toHaveLength(0);
            expect(indexReads()).toHaveLength(0);
            await act(async () => { features.resolve(Response.json('invalid features payload')); });
            expect(await snapshot).toMatchObject({ status: 'unsupported', reason: 'invalid_payload' });
            await vi.waitFor(() => expect(indexReads()).toHaveLength(1));
            expect(screen.findByTestId('workflow-editor-save-cancel')).not.toBeNull();
            expect(screen.findByTestId('workflow-editor-save-status-text')?.props.children).toBe(t('workflows.triggers.checks.checking'));
            expect(boundary.updates).toHaveLength(0);
            // Workflow writes have their own feature gate. Let that observation recover
            // after admission has already started the index read with an unknown snapshot.
            await act(async () => {
                holdFeatures = false;
                expect(await getServerFeaturesSnapshot({ serverId: boundary.scope.serverId, force: true }))
                    .toMatchObject({ status: 'ready' });
            });
            await act(async () => { index.resolve(Response.json({ error: 'temporarily_unavailable' }, { status: 503 })); });
            await vi.waitFor(() => expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' }));
            expect(boundary.updates).toHaveLength(1);
            expect(screen.findByTestId('workflow-editor-save-cancel')).toBeNull();
            const { readPresentationNotices } = await import('@/components/sessions/presentation/presentationNotices');
            await vi.waitFor(() => expect(readPresentationNotices().map(notice => notice.message))
                .toContain(t('workflows.triggers.checks.notChecked')));
        } finally {
            features.resolve(Response.json('invalid features payload'));
            index.resolve(Response.json({ error: 'temporarily_unavailable' }, { status: 503 }));
        }
    });

    it('adds an event and Only-when through the mounted Action without losing edits or splitting undo', async () => {
        const event = { pluginId: 'com.acme.events', localId: 'health' };
        const payloadSchema: PluginJsonSchemaV2 = { type: 'object', properties: { outcome: { type: 'string' } } };
        const definition = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        } });
        const boundary = await serveMountedDraftActionHome(definition, false, undefined, undefined, 'plain', [{ event, payloadSchema }]);
        const seed = storeWorkflowDefinitionDraftSeed({ name: 'Review health', definition });
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId: seed }} />);
        await act(async () => {
            readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Keep my title' });
            readBodyProps()!.onChangeProjectTarget!({ machineId: 'machine-a', directory: '/repo' });
        });
        const before = readBodyProps()!.mountedDraftActions!.getSnapshot()!;
        const { AutomationTriggerDefinitionInputSchema } = await import('@happier-dev/protocol/automations/automationTriggerDefinition');
        const trigger = AutomationTriggerDefinitionInputSchema.parse({ kind: 'pluginEvent', enabled: true,
            eventRef: event, sourceInstanceId: 'health', sourceContractVersion: 1, sourceConfig: {}, displayLabel: 'Health',
            filter: { v: 1, all: [{ field: '/outcome', op: 'eq', value: 'failed' }] }, maximumObservationAgeMs: null,
            observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                machineId: 'machine-a', pluginId: event.pluginId, materializationId: 'materialization',
            } } });
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui' as const, authority: 'present_user' as const,
            serverId: boundary.scope.serverId, runtimeAccountId: boundary.scope.accountId,
            executeChildAction: executor.execute.bind(executor) };
        const editInput = { scope: before.scope, draftId: before.draftId, expectedDraftRevision: before.draftRevision,
            settings: { triggers: { ...before.settings.triggers, rows: [...before.settings.triggers.rows,
                { identity: { clientId: 'selected-event' }, enabled: true, trigger, payloadSchema }] } } };
        let result: unknown;
        await act(async () => { result = await executor.execute('workflow.authoring.draft.edit', editInput, context); });
        expect(result).toMatchObject({ ok: true, result: { status: 'applied' } });
        const changed = readBodyProps()!.mountedDraftActions!.getSnapshot()!;
        expect(changed.name).toBe('Keep my title');
        expect(changed.settings.triggers).toEqual({ ...before.settings.triggers, rows: [...before.settings.triggers.rows,
            { identity: { clientId: 'selected-event' }, enabled: true, trigger, payloadSchema }] });
        expect(boundary.creates).toHaveLength(0);
        expect(boundary.automationCreates).toHaveLength(0);
        await act(async () => { result = await executor.execute('workflow.authoring.draft.edit', editInput, context); });
        expect(result).toMatchObject({ ok: false, errorCode: 'stale_draft_revision' });
        const address = { scope: before.scope, draftId: before.draftId };
        await act(async () => { await executor.execute('workflow.authoring.draft.undo', address, context); });
        const undone = readBodyProps()!.mountedDraftActions!.getSnapshot()!;
        expect(undone.name).toBe('Keep my title');
        expect(undone.settings).toEqual(before.settings);
        await act(async () => { await executor.execute('workflow.authoring.draft.redo', address, context); });
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.settings).toEqual(changed.settings);
        await act(async () => { result = await executor.execute('workflow.authoring.draft.save', address, context); });
        expect(result).toMatchObject({ ok: true, result: { status: 'applied' } });
        expect(boundary.creates).toHaveLength(1);
        expect(boundary.automationCreates).toHaveLength(1);
    });

    it('keeps the selected Home on a configured backup Event after saving and reopening', async ({ onTestFinished }) => {
        const { manifest, plugin } = await import('../../../../../../packages/plugins/machine-services/src/manifest');
        const { createPluginTestkit } = await import('@happier-dev/plugin-sdk/testing');
        const { PluginJsonSchemaV2Schema } = await import('@happier-dev/protocol/plugins/contributions/public-types');
        const { PluginEventAutomationSetupResultV1Schema } = await import('@happier-dev/protocol/automations/event-setup-result');
        const { AutomationSourceSelectorIdV1Schema } = await import('@happier-dev/protocol/automations/automationEventJsonBoundsV1');
        const { openAutomationTriggerDefinitionStoredEnvelopeV1 } = await import('@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent');
        const { buildConfiguredPluginEventAutomationTriggerInput } = await import('@/components/automations/editor/pluginEventAutomationDraft');
        const localId = 'backup-failed';
        const eventRef = { pluginId: manifest.id, localId };
        const event = manifest.contributes.events?.find(candidate => candidate.id === localId);
        if (!event || event.kind !== 'event') throw new Error('Expected the backup Event declaration');
        const payloadSchema = PluginJsonSchemaV2Schema.parse(event.payloadSchema);
        const homeId = 'srv_workflow-editor-test';
        const sourceConfig = { v: 1, serverId: homeId };
        const kit = await createPluginTestkit({ manifest, module: plugin });
        onTestFinished(() => kit.dispose());
        const setup = PluginEventAutomationSetupResultV1Schema.parse(await kit.invokeAction(localId + '/setup', sourceConfig, { surface: 'ui' }));
        // The Home chooser supplies this label for the selected Home when the configured source is added.
        const displayLabel = 'This Home';
        const project = { machineId: 'machine-a', directory: '/repo' };
        const trigger = buildConfiguredPluginEventAutomationTriggerInput({
            eventRef, enabled: true, source: { ...setup, displayLabel }, filter: null, maximumObservationAgeMs: null,
            observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                machineId: project.machineId, pluginId: eventRef.pluginId, materializationId: 'machine-services-installation',
            } },
        });
        if (!trigger) throw new Error('Expected the configured backup Event');

        const boundary = await serveMountedDraftActionHome(undefined, true, homeId, undefined, 'plain', [{ event: eventRef, payloadSchema }]);
        setEditorMachines([createMachineFixture({ id: project.machineId, activeAt: Date.now() })]);
        const editorSource = { kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID } as const;
        const screen = await renderScreen(<WorkflowEditorHostScreen source={editorSource} />);
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
        const section = readBodyProps()?.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Expected Workflow trigger editing');
        const clientId = 'backup-event';
        await act(async () => {
            readBodyProps()!.onChangeProjectTarget?.(project);
            section.props.onChangeDraft(editWorkflowTriggerDraft(section.props.draft, { kind: 'add', clientId, trigger, payloadSchema }));
            readBodyProps()!.onChangeView('sentence');
        });
        const readDetail = (view: typeof screen, rowKey: string) => view.findAll(node =>
            node.props.testID === `workflow-editor-sentence-trigger:${rowKey}-detail`
            && typeof node.props.label === 'string')[0]?.props.label;
        const draftDetail = readDetail(screen, `new:${clientId}`);
        expect(draftDetail).toBe('this Home');

        await screen.pressByTestIdAsync('workflow-editor-save');
        await vi.waitFor(() => expect(boundary.automations.size).toBe(1));
        const [automation] = boundary.automations.values();
        const saved = automation?.triggers[0];
        if (!automation || saved?.kind !== 'pluginEvent') throw new Error('Expected the persisted backup Event');
        expect(openAutomationTriggerDefinitionStoredEnvelopeV1({
            mode: 'plain', envelope: JSON.parse(saved.triggerDefinitionEnvelope ?? 'null'),
            binding: { v: 1, automationId: automation.id, triggerId: saved.id, triggerRevision: saved.revision,
                triggerKind: 'pluginEvent', eventRef: saved.eventRef, sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(saved.sourceSelectorId) },
        })).toMatchObject({ kind: 'available', definition: { sourceConfig, displayLabel } });
        const savedKey = `saved:${saved.id}`;
        await vi.waitFor(() => expect(readDetail(screen, savedKey)).toBe(draftDetail));
        await screen.unmount();

        const reopened = await renderScreen(<WorkflowEditorHostScreen source={editorSource} />);
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
        await act(async () => readBodyProps()!.onChangeView('sentence'));
        await vi.waitFor(() => expect(readDetail(reopened, savedKey)).toBe(draftDetail));
        await act(async () => readBodyProps()!.onChangeView('steps'));
        const findCard = () => reopened.findAllByType(WorkflowTriggerBlock)
            .find(block => block.props.testID === `workflow-editor-trigger:${savedKey}`);
        if (!findCard()) await reopened.pressByTestIdAsync('workflow-editor-when-toggle');
        await vi.waitFor(() => expect(findCard()?.props.title).toContain(displayLabel));
    });

    it('retains an unconfigured sentence Event source for ordinary enrollment without writing', async () => {
        const definition = createWorkflowDefinitionFixture();
        const boundary = await serveMountedDraftActionHome(definition, false);
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the sentence Account');
        const { prepareWorkflowSentenceEditorEntry } = await import('@/components/workflows/authoring/workflowSentenceAuthoring');
        const eventSeed = { eventRef: { pluginId: 'happier.health', localId: 'failed' }, monitoringMachineId: 'machine-a',
            setupInput: { subject: { kind: 'environment', environmentId: 'production' } } };
        const project = { machineId: 'machine-a', directory: '~' };
        const entry = prepareWorkflowSentenceEditorEntry({ name: 'Production', project, eventSeed }, lifetime);
        if (!entry) throw new Error('Expected a current sentence editor entry');
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId: entry.params.definitionDraftSeedId }} />);
        const section = readBodyProps()!.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Missing trigger editor');
        expect(section.props.incomplete?.state.pending).toMatchObject([{ when: { kind: 'pluginEvent', value: null, eventRef: eventSeed.eventRef }, eventSeed }]);
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.settings.projectTarget).toEqual(project);
        expect(readBodyProps()!.draftStore.get().blocks).toEqual([]);
        expect(readBodyProps()!.view).toBe('sentence');
        await act(async () => section.props.incomplete!.onChange(() => ({ pending: [], edits: {} })));
        await screen.update(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId: entry.params.definitionDraftSeedId }} />);
        const editedSection = readBodyProps()!.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(editedSection)) throw new Error('Missing trigger editor');
        expect(editedSection.props.incomplete?.state.pending).toEqual([]);
        // The live companion admits the deployment Environment through the mounted draft Action.
        const { DEPLOYMENT_RECEIPT_EVENT_REFS_V1 } = await import('@happier-dev/protocol/deployments/deploymentReceiptEventsV1');
        const deploymentEvent = { environment: { serverId: lifetime.scope.serverId,
            projectSourceId: 'project-a', environmentId: 'production' }, filter: null };
        await act(async () => readBodyProps()!.onAddTriggerWhen?.({ kind: 'pluginEvent', value: null,
            eventRef: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed }, { deploymentEvent }));
        const liveSection = readBodyProps()!.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(liveSection)) throw new Error('Missing live trigger editor');
        expect(liveSection.props.incomplete?.state.pending).toMatchObject([{
            when: { kind: 'pluginEvent', value: null, eventRef: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed },
            deploymentEvent,
        }]);
        await act(async () => liveSection.props.incomplete!.onChange(() => ({ pending: [], edits: {} })));
        const nativeEvent = { key: 'presence', kind: 'machine', machineId: 'offline-machine', event: 'offline',
            sourceRevision: 999_999, occurredAt: 10, coverage: 'live' } as const;
        await act(async () => readBodyProps()!.onAddTriggerWhen?.({ kind: 'pluginEvent', value: null }, { nativeEvent }));
        const nativeSection = readBodyProps()!.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(nativeSection)) throw new Error('Missing native trigger editor');
        expect(nativeSection.props.incomplete?.state.pending).toMatchObject([{ nativeEvent, when: { kind: 'pluginEvent', value: null } }]);
        const replacementSeed = { ...eventSeed, setupInput: { subject: { kind: 'environment', environmentId: 'staging' } } };
        const replacement = prepareWorkflowSentenceEditorEntry({ name: 'Staging', project, eventSeed: replacementSeed }, lifetime);
        if (!replacement) throw new Error('Expected the next sentence source');
        await screen.update(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId: replacement.params.definitionDraftSeedId }} />);
        const replacementSection = readBodyProps()!.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(replacementSection)) throw new Error('Missing replacement trigger editor');
        expect(replacementSection.props.incomplete?.state.pending).toMatchObject([{ eventSeed: replacementSeed }]);
        await act(async () => replacementSection.props.incomplete!.onChange(() => ({ pending: [], edits: {} })));
        // A source enrollment finishing after navigation cannot replace the new source's newer edits.
        await act(async () => section.props.incomplete!.onChange(current => current));
        const currentSection = readBodyProps()!.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(currentSection)) throw new Error('Missing current trigger editor');
        expect(currentSection.props.incomplete?.state.pending).toEqual([]);
        expect(boundary.creates).toHaveLength(0);
        expect(boundary.automationCreates).toHaveLength(0);
    });

    it('adopts sentence operands and placement before saving one definition and one trigger', async () => {
        const event = { pluginId: 'com.acme.events', localId: 'health' };
        const payloadSchema: PluginJsonSchemaV2 = { type: 'object', properties: { outcome: { type: 'string' } } };
        const definition = createWorkflowDefinitionFixture({ blocks: [{ kind: 'action', id: 'command',
            actionId: 'machines.command.run', input: {
                machineId: { kind: 'literal', value: 'machine-a' },
                command: { kind: 'literal', value: 'echo ready' },
                stdin: { kind: 'trigger_event', event, path: ['outcome'] },
            } }] });
        const boundary = await serveMountedDraftActionHome(definition, false, undefined, undefined, 'plain', [{ event, payloadSchema }]);
        const { AutomationTriggerDefinitionInputSchema } = await import('@happier-dev/protocol/automations/automationTriggerDefinition');
        const trigger = AutomationTriggerDefinitionInputSchema.parse({ kind: 'pluginEvent', enabled: true,
            eventRef: event, sourceInstanceId: 'health', sourceContractVersion: 1, sourceConfig: {}, displayLabel: 'Health',
            filter: { v: 1, all: [{ field: '/outcome', op: 'eq', value: 'failed' }] }, maximumObservationAgeMs: null,
            observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                machineId: 'machine-a', pluginId: event.pluginId, materializationId: 'materialization',
            } } });
        const project = { machineId: 'machine-a', directory: '/repo' };
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the sentence Account');
        const { prepareWorkflowSentenceEditorEntry } = await import('@/components/workflows/authoring/workflowSentenceAuthoring');
        const step = definition.blocks[0];
        if (step?.kind !== 'action') throw new Error('Expected the ordinary command Action');
        const entry = prepareWorkflowSentenceEditorEntry({ name: 'Health command', step, trigger, project, payloadSchema,
            executionTarget: 'detached_run' }, lifetime);
        if (!entry) throw new Error('Expected a current sentence editor entry');
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId: entry.params.definitionDraftSeedId }} />);
        const snapshot = readBodyProps()!.mountedDraftActions!.getSnapshot()!;
        expect(snapshot.settings.projectTarget).toEqual(project);
        expect(snapshot.settings.executionTarget).toBe('detached_run');
        expect(snapshot.settings.triggers.rows).toMatchObject([{ trigger, payloadSchema }]);
        expect(readBodyProps()!.draftStore.get().blocks).toEqual(definition.blocks);
        expect(readBodyProps()!.view).toBe('sentence');
        expect(boundary.creates).toHaveLength(0);
        expect(boundary.automationCreates).toHaveLength(0);
        let result: unknown;
        await act(async () => { result = await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {}); });
        expect(result).toMatchObject({ status: 'applied' });
        expect(boundary.creates).toHaveLength(1);
        expect(boundary.automationCreates).toHaveLength(1);
        expect(boundary.automationCreates[0]).toMatchObject({ assignments: [{ machineId: 'machine-a', enabled: true }] });
    });

    it('keeps a deployment regression Event unarmed until its authored inputs are supplied', async () => {
        const { TELEMETRY_REGRESSIONS_SCHEDULE_ACTION_ID_V1 } = await import('@happier-dev/database-protocol');
        const { DEPLOYMENT_RECEIPT_EVENT_REFS_V1 } = await import('@happier-dev/protocol/deployments/deploymentReceiptEventsV1');
        const { AutomationTriggerDefinitionInputSchema } = await import('@happier-dev/protocol/automations/automationTriggerDefinition');
        const event = DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded;
        const payloadSchema: PluginJsonSchemaV2 = { type: 'object', properties: { deploymentId: { type: 'string' } } };
        const definition = createWorkflowDefinitionFixture({
            inputs: [
                { name: 'configuration', valueType: 'json', required: true },
                { name: 'diagnosis', valueType: 'json', required: true },
            ],
            blocks: [{ kind: 'action', id: 'schedule-input', actionId: TELEMETRY_REGRESSIONS_SCHEDULE_ACTION_ID_V1, input: {} }],
        });
        const boundary = await serveMountedDraftActionHome(definition, false, undefined, undefined, 'plain', [{ event, payloadSchema }]);
        const trigger = AutomationTriggerDefinitionInputSchema.parse({ kind: 'pluginEvent', enabled: true,
            eventRef: event, sourceInstanceId: 'production', sourceContractVersion: 1, sourceConfig: {}, displayLabel: 'Deployment succeeded',
            filter: null, maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                machineId: 'machine-a', pluginId: event.pluginId, materializationId: 'materialization',
            } } });
        const project = { machineId: 'machine-a', directory: '/repo' };
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the editor Account');
        const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed({ name: 'Cedar release regression', definition, project,
            triggers: { rows: [{ identity: { clientId: 'deployment' }, trigger, enabled: true, payloadSchema }], project, inputs: {} },
        }, lifetime);
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId }} />);

        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.validationIssues).toEqual([]);
        let result: unknown;
        const save = async () => act(async () => { result = await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {}); });
        await save();
        expect(result).toMatchObject({ status: 'refused', reason: 'missing_required_input' });
        expect(boundary.automationCreates).toHaveLength(0);

        const section = readBodyProps()!.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Missing trigger editor');
        const inputs = { configuration: { environmentId: 'cedar-production' }, diagnosis: { kind: 'approved-agent' } };
        await act(async () => section.props.onChangeDraft({ ...section.props.draft, context: { inputs } }));
        await save();
        expect(result).toMatchObject({ status: 'applied' });
        expect(boundary.automationCreates).toEqual([expect.objectContaining({
            executionRecipe: expect.objectContaining({ workflow: { t: 'plain', v: expect.objectContaining({ inputs }) } }),
        })]);
    });

    it.each(['admitted', 'unavailable', 'disabled'] as const)('saves the PR review starter with the selected Event and its admitted folder (%s)', async mode => {
        const { githubPlugin } = await import('../../../../../../packages/plugins/scm-github/src/definition');
        const { GITHUB_AUTOMATION_EVENT_LOCAL_IDS } = await import('../../../../../../packages/plugins/scm-github/src/githubAutomationEvents');
        const { GITHUB_CONNECTED_ACCOUNT_PURPOSE, GITHUB_CONNECTED_ACCOUNT_SERVICE, GITHUB_PLUGIN_ID,
            GithubAutomationRepositorySourceConfigV1Schema } = await import('../../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts');
        const { GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 } = await import('../../../../../../packages/plugins/scm-github/src/triage/contribution');
        const { WORKFLOW_AUTHORING_ACTION_ID } = await import('@happier-dev/protocol/actions/workflowAuthoringActionIds');
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const { AutomationTriggerDefinitionInputSchema } = await import('@happier-dev/protocol/automations/automationTriggerDefinition');
        const definition = createPullRequestReviewWorkflowV1();
        const localId = GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestLifecycle;
        const event = { pluginId: GITHUB_PLUGIN_ID, localId };
        const declaration = githubPlugin.manifest.contributes.events?.find(event => event.id === localId);
        if (!declaration) throw new Error('Expected the provider PR lifecycle Event declaration');
        const { PluginEventAutomationDeclarationV1Schema } = await import('@happier-dev/protocol/automations/event');
        const automation = PluginEventAutomationDeclarationV1Schema.parse(declaration.automation);
        const setup = automation.source.setupActionRef;
        if (!setup) throw new Error('Expected the provider setup Action');
        const { PluginJsonSchemaV2Schema } = await import('@happier-dev/protocol/plugins/contributions/public-types');
        const payloadSchema = PluginJsonSchemaV2Schema.parse(declaration.payloadSchema);
        const sourceCustody = { kind: 'development' as const, registeredRootId: 'github-root' };
        const occurrenceId = 'installed-github';
        daemonProjection.resolves = true;
        daemonProjection.eligibleEvent = {
            event: { id: formatQualifiedPluginActionId(event), identity: event, occurrenceId, sourceCustody,
                title: 'Pull request lifecycle', description: null, payloadSchema, automation },
            setupAction: { id: formatQualifiedPluginActionId(setup), identity: setup, occurrenceId,
                title: 'Choose a repository', description: null, inputSchema: { type: 'object' }, inputHints: null },
        };
        const boundary = await serveMountedDraftActionHome(definition, false, undefined, undefined, 'plain', [{ event, payloadSchema }]);
        const machine = createMachineFixture({ id: 'machine-a', activeAt: Date.now() });
        const workspaceMachine = createMachineFixture({ id: 'machine-b', activeAt: Date.now() });
        boundary.addMachine(workspaceMachine.id);
        setEditorMachines([machine, workspaceMachine]);
        publishMachineActivityForTest([machine, workspaceMachine]);
        const credentialRef = { service: GITHUB_CONNECTED_ACCOUNT_SERVICE, accountId: 'my-github' };
        const sourceConfig = GithubAutomationRepositorySourceConfigV1Schema.parse({ v: 1, credentialRef,
            repository: { v: 1, repositoryId: '42', owner: 'acme', name: 'widgets', nameWithOwner: 'acme/widgets' } });
        const repository = { kind: 'github', deployment: 'https://github.com', repository: 'acme/widgets' };
        const repositoryScope = 'github:42';
        const source = { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 };
        const configured = TriageConfiguredSourceConnectedAccountInstanceV1Schema.parse({
            v: 1, instance: { source, sourceInstanceId: '00000001-1111-4111-8111-111111111111' },
            binding: { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: credentialRef },
            localInstanceKey: 'widgets', configuration: { v: 1, token: 'configured-repository' },
        });
        const machineCustody = { kind: 'bundled_first_party' as const,
            packagedRuntime: { kind: 'cli_version_root' as const, versionRootId: 'workspace-daemon-runtime' } };
        const selection = {
            target: { pluginId: TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1.pluginId, sourceCustody: machineCustody },
            point: { pointId: 'sources', protocol: {
                id: TriageSourcesContributionProtocolV1.id, version: TriageSourcesContributionProtocolV1.version,
            } },
            contributor: { pluginId: source.pluginId, contributionId: source.localId, sourceCustody: machineCustody },
        };
        const accountSelection = { ...selection,
            target: { ...selection.target, sourceCustody: { kind: 'bundled_first_party' as const,
                packagedRuntime: { kind: 'source_declaration' as const, packageName: '@happier-dev/plugins-triage' } } },
        };
        const workspace = { serverId: boundary.scope.serverId, machineId: workspaceMachine.id, rootPath: '/saved/widgets' };
        const workspaceTarget = { machineId: workspace.machineId, directory: workspace.rootPath };
        const request = { kind: 'eventSource', instance: configured, repository, repositoryScope, workspace };
        const sourceRows = (prepareReviewWorkspaceSelection: typeof selection | typeof accountSelection) => mode === 'admitted'
            ? [{ v: 1, lifecycle: 'active', configured, prepareReviewWorkspaceSelection }] : [];
        const seed = storeWorkflowDefinitionDraftSeed({ name: 'Review pull requests', definition,
            project: { machineId: 'machine-a', directory: '/different' } });
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId: seed }} />);
        const current = readBodyProps()!.draftStore.get()!;
        await act(async () => readBodyProps()!.onChange({ ...current, inputs: current.inputs.map(input => input.name === 'quickReview'
            ? { ...input, description: 'The reviewer composition I selected' } : input) }));
        const section = readBodyProps()!.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Missing trigger editor');
        const trigger = AutomationTriggerDefinitionInputSchema.parse({ kind: 'pluginEvent', enabled: mode !== 'disabled', eventRef: event,
            sourceInstanceId: 'github:42', sourceContractVersion: automation.source.sourceContractVersion, sourceConfig,
            displayLabel: 'acme/widgets', filter: null, maximumObservationAgeMs: null,
            observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                machineId: 'machine-a', pluginId: event.pluginId, materializationId: 'materialization',
            } } });
        const authoredInputs = { quickReview: { reviewer: 'selected-by-author' } };
        await act(async () => section.props.onChangeDraft(editWorkflowTriggerDraft({ ...section.props.draft, context: { inputs: authoredInputs } },
            { kind: 'add', clientId: 'pr-event', payloadSchema, trigger })));
        const draft = readBodyProps()!.draftStore.get()!;
        const refs = collectWorkflowTriggerEventReferencesV1({ version: 1, defaults: draft.defaults, inputs: draft.inputs, blocks: draft.blocks });
        expect(refs.map(ref => ({ event: ref.event, path: ref.path }))).toEqual(expect.arrayContaining(
            [['pullRequest', 'action'], ['pullRequest', 'authorAssociation'], ['pullRequest', 'headSha'], ['reviewTarget']]
                .map(path => ({ event, path }))));
        expect(draft.inputs.find(input => input.name === 'quickReview')?.description).toBe('The reviewer composition I selected');

        const execute = createFrontDoorActionExecute();
        const executeChildAction = async (...[id, input, context]: Parameters<typeof execute>): ReturnType<typeof execute> => {
            if (id !== ACTION_INVOKE_ACTION_ID_V1) return execute(id, input, context);
            // The admitting parent's Triage Action transport returns the private owner result. The
            // workflow definition and enrolled Event still go through their real HTTP writers.
            const invoke = getActionSpec(ACTION_INVOKE_ACTION_ID_V1).inputSchema.parse(input);
            expect(invoke.action).toEqual(TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1);
            expect(context).toMatchObject({ serverId: boundary.scope.serverId, runtimeAccountId: boundary.scope.accountId });
            const read = invoke.input && typeof invoke.input === 'object' && 'forReviewWorkspace' in invoke.input
                ? invoke.input.forReviewWorkspace : undefined;
            if (read && typeof read === 'object' && 'kind' in read) {
                if (read.kind === 'workspaceChoices') {
                    expect(invoke.input).toEqual({ v: 1, forReviewWorkspace: { kind: 'workspaceChoices', repository } });
                    expect(context?.externalActionTarget).toBeUndefined();
                    return { ok: true, result: TriageReadConfiguredSourceInstancesResultV1Schema.parse({
                        kind: 'read', status: 'complete', instances: [], reviewWorkspaces: [workspace],
                    }) };
                }
                expect(invoke.input).toEqual({ v: 1, forReviewWorkspace: { kind: 'source', repository, repositoryScope, credentialRef } });
                expect(context?.externalActionTarget).toEqual({ kind: 'machine', machineId: workspace.machineId, project: workspaceTarget });
                return { ok: true, result: TriageReadConfiguredSourceInstancesResultV1Schema.parse({
                    kind: 'read', status: 'complete', instances: sourceRows(selection),
                }) };
            }
            // The pre-split Account read is otherwise valid but its operation cannot dispatch on the workspace daemon.
            return { ok: true, result: TriageReadConfiguredSourceInstancesResultV1Schema.parse({
                kind: 'read', status: 'complete', instances: sourceRows(accountSelection), reviewWorkspaces: [workspace],
            }) };
        };
        let result: unknown;
        await act(async () => { result = await readBodyProps()!.mountedDraftActions!.execute(WORKFLOW_AUTHORING_ACTION_ID.draftSave, {},
            undefined, { surface: 'ui', authority: 'present_user', executeChildAction }); });
        if (mode === 'unavailable') {
            expect(result).toMatchObject({ status: 'refused', reason: 'workflow_trigger_setup_required' });
            expect(boundary.creates).toHaveLength(0);
            expect(boundary.automationCreates).toHaveLength(0);
            return;
        }
        expect(result, JSON.stringify(result)).toMatchObject({ status: 'applied' });
        if (mode === 'disabled') {
            expect(boundary.automationCreates).toMatchObject([{
                triggers: [{ trigger: { kind: 'pluginEvent', enabled: false } }],
                executionRecipe: { workflow: { t: 'plain', v: { inputs: authoredInputs } } },
            }]);
            const definitionId = boundary.creates[0]!.id;
            const { listWorkflowTriggerSets } = await import('@/sync/domains/workflows/workflowTriggerActions');
            const [set] = await listWorkflowTriggerSets({ workflow: definitionId });
            if (!set) throw new Error('Expected the saved trigger set');
            const row = { automationId: set.automationId, triggerId: set.triggers[0]!.id };
            const read = { sets: [set], retry() {}, attachedPage: undefined };
            const { useAccountWorkflowEditor } = await import('../triggers/useAccountWorkflowEditor');
            const { Pressable } = await import('react-native');
            function AccountWorkflowSwitch() {
                const editor = useAccountWorkflowEditor({ read, titlesEnabled: false });
                return <Pressable testID="enable-saved-review" onPress={() => void editor.toggle(row, true)} />;
            }
            await screen.unmount();
            const accountScreen = await renderScreen(<AccountWorkflowSwitch />);
            routerSpy.push.mockClear();
            await accountScreen.pressByTestIdAsync('enable-saved-review');
            await waitForHomeGovernance(() => expect(readConfirmation(), JSON.stringify(readAlert())).toMatchObject({
                message: t('workflows.problem.needsRepair'),
                confirmText: t('workflows.run.editWorkflow'),
            }));
            expect(boundary.automations.get(set.automationId)?.triggers[0]?.enabled).toBe(false);
            await pressConfirmation(true);
            expect(routerSpy.push).toHaveBeenLastCalledWith({ pathname: '/workflows/[id]', params: {
                id: definitionId, intent: 'schedule', serverId: boundary.scope.serverId,
            } });
            return;
        }
        expect(boundary.automationCreates).toMatchObject([{
            assignments: [{ machineId: workspace.machineId, enabled: true }],
            executionRecipe: { workflow: { t: 'plain', v: {
                workspace: { directory: workspace.rootPath },
                inputs: { ...authoredInputs, request, prepareReviewWorkspaceSelection: { selection, credentialRef,
                    input: { ...request, instance: { ...configured, binding: { purpose: configured.binding.purpose } } },
                } },
            } } },
        }]);
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.dirty).toBe(false);
    });

    it.each(['plain', 'e2ee'] as const)('validates a pending Event leaf offline and saves its first definition before enrolling the trigger (%s)', async accountMode => {
        const event = { pluginId: 'com.acme.events', localId: 'pull-request' };
        const payloadSchema: PluginJsonSchemaV2 = { type: 'object', properties: {
            number: { type: 'number' }, repository: { type: 'object', properties: { name: { type: 'string' } } },
        } };
        const definition = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        } });
        // The Event declaration can change after its editor projection was loaded.
        const currentEvent: { event: typeof event; payloadSchema: PluginJsonSchemaV2 } = {
            event, payloadSchema: { type: 'object', properties: { number: { type: 'object' } } },
        };
        const boundary = await serveMountedDraftActionHome(definition, false, undefined, undefined, accountMode, [currentEvent]);
        await (await import('@/sync/sync')).sync.awaitBootstrapForegroundAcquisition();
        const seed = storeWorkflowDefinitionDraftSeed({ name: 'Review Event', definition });
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId: seed }} />);
        const section = readBodyProps()!.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Missing trigger editor');
        await act(async () => {
            readBodyProps()!.onChangeProjectTarget!({ machineId: 'machine-a', directory: '/repo' });
            section.props.onChangeDraft(editWorkflowTriggerDraft(section.props.draft, { kind: 'add', clientId: 'pending-event', payloadSchema,
                trigger: { kind: 'pluginEvent', enabled: true, eventRef: event, sourceInstanceId: 'pull-request', sourceContractVersion: 1,
                    sourceConfig: {}, displayLabel: 'Pull request', filter: null, maximumObservationAgeMs: null,
                    observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                        machineId: 'machine-a', pluginId: event.pluginId, materializationId: 'materialization',
                    } } },
            }));
        });
        const changePath = async (path: readonly string[]) => act(async () => {
            const draft = readBodyProps()!.draftStore.get()!;
            readBodyProps()!.onChange({ ...draft, blocks: draft.blocks.map(block => block.kind === 'step'
                ? { ...block, input: [{ kind: 'trigger_event', event, path: [...path] }] } : block) });
        });
        await changePath(['repository']);
        let result: unknown;
        await act(async () => { result = await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {}); });
        expect(result).toMatchObject({ status: 'refused', reason: 'invalid_workflow' });
        expect(boundary.creates).toHaveLength(0);
        expect(boundary.automationCreates).toHaveLength(0);
        await changePath(['number']);
        await act(async () => { result = await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {}); });
        expect(result).toMatchObject({ status: 'refused', reason: 'invalid_input' });
        expect(boundary.creates).toHaveLength(0);
        currentEvent.payloadSchema = payloadSchema;
        await act(async () => { result = await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {}); });
        expect(result, JSON.stringify(result)).toMatchObject({ status: 'applied' });
        expect(boundary.creates).toHaveLength(1);
        expect(boundary.automationCreates).toHaveLength(1);
    });

    it('does not reopen the saved Workflow body when an unchanged editor returns to view', async () => {
        const boundary = await serveMountedDraftActionHome();
        const renderDestination = (visible: boolean) => <DestinationInstanceHost tabId="retained-saved-editor"
            ref={{ kind: 'workflows', params: { workspacePathname: `/workflows/${SAVED_TRIGGER_WORKFLOW_ID}` } }}
            pathname={`/workflows/${SAVED_TRIGGER_WORKFLOW_ID}`} focused={visible} visible={visible}
            navigation={{ push: routerSpy.push, replace: routerSpy.replace, back: routerSpy.back, canGoBack: routerSpy.canGoBack }}>
            <WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />
        </DestinationInstanceHost>;
        const screen = await renderScreen(renderDestination(true));
        await vi.waitFor(() => expect(readBodyProps()?.draftStore.get()?.name).toBe('Saved workflow'));
        // Let the first shared-trigger summary settle before hiding this editor.
        await vi.waitFor(() => expect(boundary.requests.some(request => request.path === '/v3/automations/query'
            && request.body && typeof request.body === 'object' && 'workflowSummaries' in request.body)).toBe(true));
        await flushHookEffects({ frames: 1 });
        const originalDraft = readBodyProps()!.draftStore.get();
        await screen.update(renderDestination(false));
        const from = boundary.requests.length;
        await screen.update(renderDestination(true));
        const artifactReads = () => boundary.requests.slice(from).filter(request =>
            request.method === 'GET' && request.path === `/v1/artifacts/${SAVED_TRIGGER_WORKFLOW_ID}`
            || request.method === 'POST' && request.path === '/v1/artifacts/read');
        await vi.waitFor(() => expect(artifactReads()).toHaveLength(2));
        await flushHookEffects({ frames: 1 });
        // The editor compares headers only. The trigger section opens its own row again, because nothing
        // follows the Home for it while it is closed. A third read would be the editor's saved body.
        const reads = artifactReads().map(({ method, path, body }) => ({ method, path, body }));
        expect(reads).toHaveLength(2);
        expect(reads).toEqual(expect.arrayContaining([
            { method: 'POST', path: '/v1/artifacts/read', body: { projection: 'headers', artifactIds: [SAVED_TRIGGER_WORKFLOW_ID] } },
            { method: 'POST', path: '/v1/artifacts/read', body: { artifactIds: [SAVED_TRIGGER_WORKFLOW_ID] } },
        ]));
        expect(readBodyProps()!.draftStore.get()).toBe(originalDraft);
    });

    it.each([false, true])('retained saved editor suspends reads while hidden and catches up on presentation (dirty=%s)', async dirty => {
        const boundary = await serveMountedDraftActionHome();
        const renderDestination = (visible: boolean) => <DestinationInstanceHost tabId="retained-saved-editor"
            ref={{ kind: 'workflows', params: { workspacePathname: `/workflows/${SAVED_TRIGGER_WORKFLOW_ID}` } }}
            pathname={`/workflows/${SAVED_TRIGGER_WORKFLOW_ID}`} focused={visible} visible={visible}
            navigation={{ push: routerSpy.push, replace: routerSpy.replace, back: routerSpy.back, canGoBack: routerSpy.canGoBack }}>
            <WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />
        </DestinationInstanceHost>;
        const screen = await renderScreen(renderDestination(false));
        const reads = () => boundary.requests.filter(request => request.method === 'GET'
            && request.path === `/v1/artifacts/${SAVED_TRIGGER_WORKFLOW_ID}`).length;
        expect(reads()).toBe(0);
        await screen.update(renderDestination(true));
        await vi.waitFor(() => expect(readBodyProps()?.draftStore.get()?.name).toBe('Saved workflow'));
        const initialDraft = readBodyProps()!.draftStore.get()!;
        if (dirty) await act(async () => readBodyProps()!.onChange({ ...initialDraft, name: 'My unfinished draft' }));
        await screen.update(renderDestination(false));
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const { encodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const original = await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID });
        // Publish at the HTTP boundary as another client would; a local acknowledged
        // write can legitimately satisfy its next read without another HTTP request.
        boundary.artifact.headerVersion = 2;
        boundary.artifact.bodyVersion = 2;
        boundary.artifact.header = encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1',
            definitionId: original.definitionId, revision: { headerVersion: 2, bodyVersion: 2 },
            metadata: original.metadata, previewSteps: [] });
        boundary.artifact.body = encodePlainArtifactStoredContent({ body: JSON.stringify({ kind: 'workflow-definition.v1',
            definition: { ...original.definition, defaults: { ...original.definition.defaults, permissionMode: 'read-only' } } }) });
        const before = reads();
        for (let index = 0; index < 3; index++) {
            await act(async () => publishHomeAccountChange(boundary.scope.serverId, [SAVED_TRIGGER_WORKFLOW_ID], { changeKinds: ['artifact'] }));
        }
        await flushHookEffects();
        expect(reads() - before).toBe(0);
        await screen.update(renderDestination(true));
        await vi.waitFor(() => {
            if (dirty) expect(readBodyProps()!.saveConflict).toMatchObject({ currentRevision: { headerVersion: 2, bodyVersion: 2 } });
            else expect(readBodyProps()!.draftStore.get()!.defaults.permissionMode).toBe('read-only');
        });
        expect(reads() - before).toBe(1);
        expect(readBodyProps()!.draftStore.get()!.draftId).toBe(initialDraft.draftId);
        if (dirty) expect(readBodyProps()!.draftStore.get()!.name).toBe('My unfinished draft');
    });

    it.each(['new', 'saved'] as const)('publishes the retained desktop $source editor when focus moves from a later destination', async source => {
        nativeRouteBoundary.width = 1920;
        const boundary = await serveMountedDraftActionHome();
        const { createMountedCurrentUiContextWrapper } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        function PreviousDestination() {
            const enrichment = React.useMemo(() => ({ entity: { kind: 'workflow', label: 'Previous destination' } }), []);
            usePublishCurrentUiContext(enrichment);
            return null;
        }
        const renderDestinations = (editorFocused: boolean) => <>
            <DestinationInstanceHost tabId="editor" ref={{ kind: 'workflows', params: { workspacePathname: '/workflows/new' } }}
                pathname="/workflows/new" focused={editorFocused} visible
                navigation={{ push: routerSpy.push, replace: routerSpy.replace, back: routerSpy.back, canGoBack: routerSpy.canGoBack }}>
                <WorkflowEditorHostScreen source={source === 'new' ? { kind: 'new' }
                    : { kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />
            </DestinationInstanceHost>
            <DestinationInstanceHost tabId="previous" ref={{ kind: 'workflows', params: { workspacePathname: '/workflows/runs/previous' } }}
                pathname="/workflows/runs/previous" focused={!editorFocused} visible>
                <PreviousDestination />
            </DestinationInstanceHost>
        </>;
        const screen = await renderScreen(renderDestinations(false), { wrapper: await createMountedCurrentUiContextWrapper() });
        const executor = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: boundary.scope.serverId, runtimeAccountId: boundary.scope.accountId };
        expect(await executor.execute('ui.current_context.read', {}, context)).toMatchObject({ ok: true,
            result: { entity: { label: 'Previous destination' } } });
        await screen.update(renderDestinations(true));
        const snapshot = readBodyProps()!.mountedDraftActions!.getSnapshot()!;
        expect(await executor.execute('ui.current_context.read', {}, context)).toMatchObject({ ok: true, result: {
            entity: { kind: 'workflow', reference: { scope: boundary.scope, draftId: snapshot.draftId,
                ...(source === 'saved' ? { workflowId: SAVED_TRIGGER_WORKFLOW_ID } : {}) } },
        } });
        expect(await executor.execute('workflow.authoring.draft.get', { scope: boundary.scope, draftId: snapshot.draftId }, context))
            .toMatchObject({ ok: true, result: { status: 'available', drafts: [{ draftId: snapshot.draftId }] } });
    });

    it('shows the trigger setup refusal in Side Chat and lets Undo retry after Save fails', async () => {
        const boundary = await serveMountedDraftActionHome();
        const { createMountedCurrentUiContextWrapper } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { SideChatAgentEditStrip } = await import('@/components/sessions/sideChat/SideChatAgentEditStrip');
        const { AutomationTriggerDefinitionInputSchema } = await import('@happier-dev/protocol/automations/automationTriggerDefinition');
        const eventRef = { pluginId: 'com.acme.events', localId: 'health' };
        const definition = AutomationTriggerDefinitionInputSchema.parse({ kind: 'pluginEvent', enabled: true,
            eventRef, sourceInstanceId: 'health', sourceContractVersion: 1, sourceConfig: {}, displayLabel: 'Health',
            filter: null, maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull',
                watcherMaterializationRef: { machineId: 'machine-a', pluginId: eventRef.pluginId, materializationId: 'health-watch' } } });
        const row = createWorkflowAutomationDetailFixture({ id: TRIGGER_SET_ID, revision: 1, workflowDefinitionId: SAVED_TRIGGER_WORKFLOW_ID });
        boundary.automations.set(row.id, { ...row, assignments: [{ ...row.assignments[0]!, machineId: 'machine-a' }],
            triggers: [createWorkflowAutomationTriggerDetailFixture(row.id, { triggerId: AutomationTriggerIdSchema.parse('remote-event'), trigger: definition }, 1)] });
        const screen = await renderScreen(<><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />
            <SideChatAgentEditStrip sessionId="session-agent" scope={boundary.scope} /></>, { wrapper: await createMountedCurrentUiContextWrapper() });
        const snapshot = () => readBodyProps()?.mountedDraftActions?.getSnapshot();
        await vi.waitFor(() => expect(snapshot()?.settings.triggers.rows).toMatchObject([
            { identity: { triggerId: 'remote-event' }, trigger: null },
        ]));
        const before = snapshot()!;
        await act(async () => {
            expect(await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.edit', {
                scope: boundary.scope, draftId: before.draftId, expectedDraftRevision: before.draftRevision,
                settings: { triggers: { ...before.settings.triggers, rows: [] } },
            }, undefined, { surface: 'agent', authority: 'account_automation',
                actionCaller: { kind: 'session', sessionId: 'session-agent', starterDepth: 0, turnDepth: 0 } })).toMatchObject({ status: 'applied' });
        });
        const edited = snapshot()!;
        const write = boundary.holdNextAutomationWrite();
        const unavailable = () => Response.json({ error: 'target_unavailable' }, { status: 503 });
        try {
            await screen.pressByTestIdAsync('workflow-editor-save');
            await write.issued;
            await screen.pressByTestIdAsync('side-chat-agent-edit-undo');
            expect(screen.getTextContent()).toContain(t('workflows.editor.historyRestoreRequiresSetup'));
            expect(snapshot()).toEqual(edited);
            expect(screen.findByTestId('side-chat-agent-edit-undo')).not.toBeNull();
            await act(async () => write.resolve(unavailable()));
            await vi.waitFor(() => expect(readBodyProps()?.saveStatus).toMatchObject({ kind: 'failed' }));
            await screen.pressByTestIdAsync('side-chat-agent-edit-undo');
            expect(snapshot()!.settings.triggers.rows).toEqual(before.settings.triggers.rows);
        } finally {
            write.resolve(unavailable());
        }
    });

    it('offers the last agent edit with its Undo and Redo until the person edits the draft', async () => {
        const boundary = await serveMountedDraftActionHome();
        const { createMountedCurrentUiContextWrapper } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const { SideChatAgentEditStrip } = await import('@/components/sessions/sideChat/SideChatAgentEditStrip');
        const { readPresentationNotice, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
        let reader: ReturnType<typeof useOptionalCurrentUiContextReader> = null;
        function ReaderObserver() { reader = useOptionalCurrentUiContextReader(); return null; }
        const screen = await renderScreen(<><ReaderObserver /><WorkflowEditorHostScreen
            source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} key="original" />
            <SideChatAgentEditStrip sessionId="session-agent" scope={boundary.scope} /></>, { wrapper: await createMountedCurrentUiContextWrapper() });
        const offered = () => reader!.readAgentEdit!(undefined, boundary.scope);
        const original = readBodyProps()!.draftStore.get()!;
        const blockId = original.blocks[0]!.id;
        expect(offered()).toBeNull();
        const edit = (text: string, sessionId: string) => act(async () => {
            const actions = readBodyProps()!.mountedDraftActions!;
            expect(await actions.execute('workflow.authoring.draft.edit', { scope: boundary.scope, draftId: original.draftId,
                expectedDraftRevision: actions.getSnapshot()!.draftRevision, ops: [{ kind: 'set_step_prompt', blockId, text }],
            }, undefined, { surface: 'agent', authority: 'account_automation',
                actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } })).toMatchObject({ status: 'applied' });
        });
        await edit('Written by the agent', 'session-agent');
        expect(offered()).toMatchObject({ sessionId: 'session-agent', state: 'applied' });

        const held = offered()!;
        await act(async () => { expect(await held.undo()).toBe('done'); });
        expect(readBodyProps()!.draftStore.get()).toEqual(original);
        expect(offered()).toMatchObject({ sessionId: 'session-agent', state: 'undone' });
        // The notice's Redo still holds the offer from before its Undo.
        await act(async () => { expect(await held.redo()).toBe('done'); });
        expect(readBodyProps()!.draftStore.get()!.blocks[0]).toMatchObject({ document: { text: 'Written by the agent' } });
        expect(readBodyProps()!.highlightedBlockIds).toEqual([blockId]);

        const first = offered()!;
        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get()!, name: 'My own name' }));
        expect(offered()).toBeNull();
        // A bar still showing it must not take the person's newer edit back.
        await act(async () => { expect(await first.undo()).toBe('stale'); });
        expect(readBodyProps()!.draftStore.get()!.name).toBe('My own name');
        await edit('An edit to undo before leaving', 'session-agent');
        const originalStore = readBodyProps()!.draftStore;
        try {
            await screen.pressByTestIdAsync('side-chat-agent-edit-undo');
            const notice = readPresentationNotice();
            expect(notice?.action).toBeDefined();
            const afterUndo = originalStore.get();
            await screen.update(<><ReaderObserver /><WorkflowEditorHostScreen source={{ kind: 'new' }} key="next" /></>);
            const nextStore = await vi.waitFor(() => {
                const store = readBodyProps()!.draftStore;
                expect(store.get()?.draftId).not.toBe(afterUndo?.draftId);
                expect(store.get()).not.toBeNull();
                return store;
            });
            const afterNavigation = nextStore.get();
            await act(async () => { notice!.action!.run(); });
            expect(originalStore.get()).toEqual(afterUndo);
            expect(nextStore.get()).toEqual(afterNavigation);
            expect(readPresentationNotice()).toMatchObject({ severity: 'warning' });
            expect(readPresentationNotice()?.action).toBeUndefined();
        } finally {
            retirePresentationNotice('sideChat.agentEdit.undone');
            await screen.unmount();
        }
    });

    it.each([
        { source: 'new', width: 1280 },
        { source: 'saved', width: 1280 },
        { source: 'new', width: 390 },
        { source: 'saved', width: 390 },
    ] as const)('publishes the mounted $source editor at $width for agent context and draft Actions', async ({ source, width }) => {
        nativeRouteBoundary.width = width;
        const boundary = await serveMountedDraftActionHome();
        const { createMountedCurrentUiContextWrapper } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { useMountedClientActionMethods } = await import('@/components/appShell/runtime/mountedClientActionAddresses');
        const { currentUiContextReadClientRpcMethod } = await import('@happier-dev/protocol/actions/clientDispatchV1');
        const { workflowDraftClientRpcMethod } = await import('@happier-dev/protocol/actions/workflowAuthoringAction');
        let methods: readonly string[] = [];
        function AddressObserver() {
            methods = useMountedClientActionMethods(boundary.scope.serverId, boundary.scope.accountId);
            return null;
        }
        const screen = await renderScreen(<><AddressObserver /><WorkflowEditorHostScreen source={source === 'new'
            ? { kind: 'new' } : { kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} /></>, {
            wrapper: await createMountedCurrentUiContextWrapper(),
        });
        const snapshot = readBodyProps()!.mountedDraftActions!.getSnapshot()!;
        const executor = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: boundary.scope.serverId, runtimeAccountId: boundary.scope.accountId };
        expect(methods).toContain(currentUiContextReadClientRpcMethod());
        expect(methods).toContain(workflowDraftClientRpcMethod({ scope: boundary.scope, draftId: snapshot.draftId }));
        expect(await executor.execute('ui.current_context.read', {}, context)).toMatchObject({ ok: true, result: {
            entity: { kind: 'workflow', reference: { scope: boundary.scope, draftId: snapshot.draftId,
                ...(source === 'saved' ? { workflowId: SAVED_TRIGGER_WORKFLOW_ID } : {}) } },
        } });
        expect(await executor.execute('workflow.authoring.draft.get', { scope: boundary.scope, draftId: snapshot.draftId }, context))
            .toMatchObject({ ok: true, result: { status: 'available', drafts: [{ draftId: snapshot.draftId }] } });
        await act(async () => {
            const current = readBodyProps()!.draftStore.get();
            readBodyProps()!.onChange({ ...current, name: 'Renamed mounted draft' });
        });
        expect(await executor.execute('ui.current_context.read', {}, context)).toMatchObject({ ok: true,
            result: { entity: { label: 'Renamed mounted draft', reference: { draftId: snapshot.draftId } } } });
        await screen.update(<AddressObserver />);
        expect(methods).not.toContain(workflowDraftClientRpcMethod({ scope: boundary.scope, draftId: snapshot.draftId }));
        const closedContext = await executor.execute('ui.current_context.read', {}, context);
        expect(closedContext.ok).toBe(true);
        expect(closedContext.ok && closedContext.result).not.toHaveProperty('entity');
        expect(await executor.execute('workflow.authoring.draft.get', { scope: boundary.scope, draftId: snapshot.draftId }, context))
            .toMatchObject({ ok: true, result: { status: 'unavailable' } });
    });

    it.each([false, true])('presents Workflow settings in How and where it runs with a Roles popover (phone=%s)', async phone => {
        await serveMountedDraftActionHome();
        nativeRouteBoundary.width = phone ? 390 : 1280;
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        // The card owns the settings; its long tail expands in place and Roles opens its own editor.
        expect(screen.findByTestId('workflowEditor-companion:settings')).toBeNull();
        // On a phone a card that still needs a place stays open and folds its other settings into one line.
        await screen.pressByTestIdAsync(phone ? 'workflow-editor-how-where-rest-toggle' : 'workflow-editor-how-where-toggle');
        await screen.pressByTestIdAsync('workflow-editor-more-settings-toggle');
        expect(screen.findByTestId('workflow-editor-more-settings-description')).not.toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-more-settings-roles');
        expect(screen.findByTestId('workflow-editor-more-settings-roles-add-role-trigger')).not.toBeNull();
    });

    it('reports unavailable scoped personal memory after saving the definition', async () => {
        const boundary = await serveMountedDraftActionHome();
        const lifetime = captureActiveServerAccountScopeLifetime();
        expect(lifetime?.isCurrent()).toBe(true);
        refuseMemoryRead = true;
        await renderScreen(<WorkflowEditorHostScreen accountLifetime={lifetime}
            source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        // The independent structural Project census may bootstrap although personal memory cannot be read.
        await act(async () => {
            readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Saved without personal memory' });
            readBodyProps()!.onChangeProjectTarget!({ machineId: 'machine-a', directory: '/repo' });
        });
        let result: unknown;
        await act(async () => { result = await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {}); });
        expect(boundary.updates).toHaveLength(1);
        expect(readArtifactMutation(boundary.updates[0]).request.metadata.title).toBe('Saved without personal memory');
        expect(result).toMatchObject({ status: 'refused' });
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'failed' });
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.dirty).toBe(true);
    });

    it('skips authoring-memory HTTP round-trips when Save does not change projectTarget and writes when it does', async () => {
        await serveMountedDraftActionHome();
        await (await import('@/sync/sync')).sync.awaitBootstrapForegroundAcquisition();
        const lifetime = captureActiveServerAccountScopeLifetime();
        expect(lifetime?.isCurrent()).toBe(true);
        await renderScreen(<WorkflowEditorHostScreen accountLifetime={lifetime}
            source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await waitForHomeGovernance(() => expect(readBodyProps()?.draftStore.get().name).toBe('Saved workflow'));

        // First save sets and remembers a project target.
        await act(async () => {
            readBodyProps()!.onChangeProjectTarget!({ machineId: 'machine-a', directory: '/repo' });
        });
        await saveDirectlyFromUi();
        await vi.waitFor(() => expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' }));

        const countMemoryRequests = () => personalMemoryRequests.length;
        const beforeUnchangedSave = countMemoryRequests();

        // Ordinary edit without changing projectTarget must issue 0 authoring-memory HTTP requests.
        await act(async () => {
            readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Edited title without project change' });
        });
        await saveDirectlyFromUi();
        await vi.waitFor(() => expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' }));
        expect(countMemoryRequests() - beforeUnchangedSave).toBe(0);

        // Changing projectTarget must still persist to authoring-memory.
        const beforeChangedSave = countMemoryRequests();
        await act(async () => {
            readBodyProps()!.onChangeProjectTarget!({ machineId: 'machine-a', directory: '/repo-2' });
        });
        await saveDirectlyFromUi();
        await vi.waitFor(() => expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' }));
        expect(countMemoryRequests() - beforeChangedSave).toBeGreaterThan(0);
    });

    it.each([
        { accountMode: 'plain', caller: 'ui' }, { accountMode: 'plain', caller: 'cli' },
        { accountMode: 'e2ee', caller: 'ui' }, { accountMode: 'e2ee', caller: 'cli' },
    ] as const)('saves a changed mounted draft for the admitted $caller caller at the client content owner ($accountMode)', async ({ caller, accountMode }) => {
        const boundary = await serveMountedDraftActionHome(undefined, true, undefined, undefined, accountMode);
        await (await import('@/sync/sync')).sync.awaitBootstrapForegroundAcquisition();
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await act(async () => { readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Caller parity saved' }); });
        const snapshot = readBodyProps()!.mountedDraftActions!.getSnapshot()!;
        expect(snapshot.dirty).toBe(true);
        if (caller === 'ui') {
            await saveDirectlyFromUi();
        } else {
            const { createUiClientActionReverseHandler } = await import('@/sync/ops/actions/clientActionReverseDispatch');
            const lifetime = captureActiveServerAccountScopeLifetime();
            const dispatch = createUiClientActionReverseHandler({ ...boundary.scope, isCurrent: () => lifetime?.isCurrent() === true });
            let result: unknown;
            await act(async () => {
                result = await dispatch({ v: 1, actionId: 'workflow.authoring.draft.save',
                    input: { scope: boundary.scope, draftId: snapshot.draftId },
                    context: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
                        externalActionTarget: { kind: 'machine', machineId: 'machine-a' } },
                }, { signal: new AbortController().signal });
            });
            const { UiActionDispatchResultV1Schema } = await import('@happier-dev/protocol/actions/clientDispatchV1');
            const { WorkflowDraftMutationResultV1Schema } = await import('@happier-dev/protocol/actions/workflowAuthoringAction');
            const response = UiActionDispatchResultV1Schema.parse(result);
            const mutation = response.execution.ok ? WorkflowDraftMutationResultV1Schema.parse(response.execution.result) : null;
            expect(result, JSON.stringify({ mutation, saveState: readBodyProps()!.saveStatus?.kind }))
                .toMatchObject({ v: 1, execution: { ok: true, result: { status: 'applied' } } });
        }
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const stored = await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID });
        expect(stored.metadata.title).toBe('Caller parity saved');
        expect(stored.revision).toEqual({ headerVersion: 2, bodyVersion: 2 });
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.dirty).toBe(false);
    });

    it('refuses a mounted CLI Save misbound to the ordinary relay executor without mutating the definition', async () => {
        const boundary = await serveMountedDraftActionHome(undefined, true, undefined, undefined, 'e2ee');
        await (await import('@/sync/sync')).sync.awaitBootstrapForegroundAcquisition();
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await act(async () => { readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Unsaved relay edit' }); });
        const owner = readBodyProps()!.mountedDraftActions!;
        const snapshot = owner.getSnapshot()!;
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        await act(async () => {
            expect(await owner.execute('workflow.authoring.draft.save', { scope: boundary.scope, draftId: snapshot.draftId }, undefined, {
                surface: 'cli', authority: 'present_user', serverId: boundary.scope.serverId,
                runtimeAccountId: boundary.scope.accountId, actionCaller: { kind: 'host' },
                externalActionTarget: { kind: 'machine', machineId: 'machine-a' },
                executeChildAction: createFrontDoorActionExecute(),
            })).toMatchObject({ status: 'refused' });
        });
        expect(boundary.updates).toEqual([]);
        expect(owner.getSnapshot()!.dirty).toBe(true);
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        expect((await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID })).revision)
            .toEqual({ headerVersion: 1, bodyVersion: 1 });
    });

    it.each([false, true])('a pushed saved revision refreshes a clean shared editor and preserves a dirty draft (dirty=%s)', async (dirty) => {
        const boundary = await serveMountedDraftActionHome();
        boundary.artifact.ownerAccountId = 'other-owner';
        boundary.artifact.access = 'edit';
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const { getWorkflowDefinition, updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const original = await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID });
        const initialDraft = readBodyProps()!.draftStore.get()!;
        if (dirty) await act(async () => readBodyProps()!.onChange({ ...initialDraft, name: 'My unfinished draft' }));
        await updateWorkflowDefinition({ definitionId: original.definitionId, expectedRevision: original.revision,
            definition: { ...original.definition, defaults: { ...original.definition.defaults, permissionMode: 'read-only' } }, metadata: original.metadata });
        expect(await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID })).toMatchObject({
            revision: { headerVersion: 2, bodyVersion: 2 }, definition: { defaults: { permissionMode: 'read-only' } },
        });
        await act(async () => publishHomeAccountChange(boundary.scope.serverId, [SAVED_TRIGGER_WORKFLOW_ID], { changeKinds: ['artifact'] }));
        if (dirty) {
            await vi.waitFor(() => expect(readBodyProps()!.saveConflict).toMatchObject({ currentRevision: { headerVersion: 2, bodyVersion: 2 } }));
            expect(readBodyProps()!.draftStore.get()).toEqual({ ...initialDraft, name: 'My unfinished draft' });
        } else {
            await vi.waitFor(() => expect(readBodyProps()!.draftStore.get()!.defaults.permissionMode).toBe('read-only'));
            expect(readBodyProps()!.draftStore.get()!.draftId).toBe(initialDraft.draftId);
            expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' });
        }
        expect(boundary.updates).toHaveLength(1);
    });

    it('reads the named Workflow once when Home wakes the editor after its Save receipt', async () => {
        const boundary = await serveMountedDraftActionHome();
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get()!, name: 'Saved here' }));
        await screen.pressByTestIdAsync('workflow-editor-save');
        await vi.waitFor(() => expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' }));
        const from = boundary.requests.length;
        await act(async () => publishHomeAccountChange(boundary.scope.serverId, [SAVED_TRIGGER_WORKFLOW_ID], { changeKinds: ['artifact'] }));
        await flushHookEffects();
        const reads = boundary.requests.slice(from).filter(request =>
            request.method === 'GET' && request.path === `/v1/artifacts/${SAVED_TRIGGER_WORKFLOW_ID}`
            || request.method === 'POST' && request.path === '/v1/artifacts/read');
        // Home named this Workflow, so the editor reads it exactly instead of asking for its header first.
        expect(reads.filter(({ method }) => method === 'GET')).toHaveLength(1);
        expect(reads.filter(({ body }) => body !== null && typeof body === 'object' && 'projection' in body
            && body.projection === 'headers')).toEqual([]);
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' });
    });

    async function adoptAnotherPersonSave(boundary: Awaited<ReturnType<typeof serveMountedDraftActionHome>>) {
        const { getWorkflowDefinition, updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const original = await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID });
        await updateWorkflowDefinition({ definitionId: original.definitionId, expectedRevision: original.revision,
            definition: original.definition, metadata: { ...original.metadata, title: 'Saved by another person' } });
        boundary.artifact.updatedAt = 123_456;
        const savedBy = { kind: 'person' as const, accountId: 'other-saver' };
        const { buildPlainArtifactRevisionFrameV1, encodeArtifactRevisionDetailsFrameV1 } = await import('@happier-dev/protocol/artifacts/artifactRevisionDetailsV1');
        Object.assign(boundary.artifact, { provenance: encodeArtifactRevisionDetailsFrameV1('plain', buildPlainArtifactRevisionFrameV1({
            artifactId: SAVED_TRIGGER_WORKFLOW_ID, bodyVersion: boundary.artifact.bodyVersion!, provenance: { savedBy },
        })), provenanceDataEncryptionKey: null });
        expect(await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID })).toMatchObject({ savedBy, savedAt: 123_456 });
        await act(async () => publishHomeAccountChange(boundary.scope.serverId, [SAVED_TRIGGER_WORKFLOW_ID], { changeKinds: ['artifact'] }));
        await vi.waitFor(() => expect(readBodyProps()!.draftStore.get()!.name).toBe('Saved by another person'));
        return savedBy;
    }

    it('shows the remote saver and save time after Home adoption and a cold reopen', async () => {
        const boundary = await serveMountedDraftActionHome();
        const renderEditor = () => renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const screen = await renderEditor();
        const savedBy = await adoptAnotherPersonSave(boundary);
        const status = { kind: 'saved', savedBy, savedAtMs: 123_456 };
        expect.soft(readBodyProps()!.saveStatus).toMatchObject(status);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('R26 Second Saver'));
        await screen.unmount();
        const reopened = await renderEditor();
        await vi.waitFor(() => expect(readBodyProps()!.draftStore.get()!.name).toBe('Saved by another person'));
        expect(readBodyProps()!.saveStatus).toMatchObject(status);
        await vi.waitFor(() => expect(reopened.getTextContent()).toContain('R26 Second Saver'));
        await reopened.unmount();
    });

    it('shows the local trigger-only save without attributing it to the remote definition saver', async () => {
        const boundary = await serveMountedDraftActionHome();
        const project = { machineId: 'machine-a', directory: '/repo/attention' };
        setEditorMachines([createMachineFixture({ id: project.machineId, activeAt: Date.now() })]);
        getStorage().getState().applyAuthoringMemory({ workflowProjectTargetsByDefinitionId: { [SAVED_TRIGGER_WORKFLOW_ID]: project } });
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await adoptAnotherPersonSave(boundary);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('R26 Second Saver'));

        await act(async () => { await readBodyProps()!.onAddTriggerWhen!({ kind: 'needsYou' }); });
        const beforeSave = Date.now();
        const memoryRequestsBeforeSave = personalMemoryRequests.length;
        await screen.pressByTestIdAsync('workflow-editor-save');
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus.kind).toBe('saved'));
        expect(boundary.automationCreates).toHaveLength(1);
        expect(boundary.updates).toHaveLength(1);
        expect(personalMemoryRequests).toHaveLength(memoryRequestsBeforeSave);
        const status = readBodyProps()!.saveStatus;
        if (status.kind !== 'saved') throw new Error('Expected the acknowledged trigger save');
        expect.soft(status.savedAtMs).toBeGreaterThanOrEqual(beforeSave);
        expect.soft(status.savedBy).toBeUndefined();
        expect(screen.getTextContent()).not.toContain('R26 Second Saver');
        await screen.unmount();
    });

    it('keeps Saving visible when Home pushes that Save before the receipt', async () => {
        const boundary = await serveMountedDraftActionHome();
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get()!, name: 'Saved here' }));
        const receipt = boundary.holdNextUpdateReceipt();
        const readCount = () => boundary.requests.filter(request =>
            request.method === 'GET' && request.path === `/v1/artifacts/${SAVED_TRIGGER_WORKFLOW_ID}`
            || request.method === 'POST' && request.path === '/v1/artifacts/read').length;
        try {
            await screen.pressByTestIdAsync('workflow-editor-save');
            await receipt.committed;
            expect(boundary.artifact.headerVersion).toBe(2);
            const beforePush = readCount();
            await act(async () => publishHomeAccountChange(boundary.scope.serverId, [SAVED_TRIGGER_WORKFLOW_ID], { changeKinds: ['artifact'] }));
            await vi.waitFor(() => expect(readCount()).toBeGreaterThan(beforePush));
            await flushHookEffects();
            expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saving' });
            expect(readBodyProps()!.saveConflict).toBeNull();
        } finally {
            await act(async () => { receipt.resolve(); });
        }
        await vi.waitFor(() => expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' }));
        expect(readBodyProps()!.draftStore.get()!.name).toBe('Saved here');
        expect(boundary.updates).toHaveLength(1);
    });

    it.for(['older conflict read', 'failed conflict read', 'older acknowledgment', 'source switch'] as const)(
        'keeps the active editor state when a late Save settles (%s)', async (settlement, { onTestFinished }) => {
            const boundary = await serveMountedDraftActionHome();
            const { getWorkflowDefinition, updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
            const { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } = await import('@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1');
            const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
            const { createWorkflowDefinitionActions } = await import('@happier-dev/protocol');
            const { normalizeRawMessage, RawRecordSchema } = await import('@happier-dev/session-core/raw');
            const definitionId = SAVED_TRIGGER_WORKFLOW_ID;
            const sessionId = 'authoring-session';
            const caller = { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 };
            const presentation = createSideChatPresentation(boundary.scope.serverId, true);
            getStorage().getState().applySessions([createSessionFixture({ id: sessionId, seq: 0 })]);
            presentation.open({ serverId: boundary.scope.serverId, sessionId }, { kind: 'workflow', id: definitionId });
            const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} />, presentation);
            const original = await getWorkflowDefinition({ definitionId });
            const account = await captureLazyActionAccountContext(boundary.scope.serverId);
            onTestFinished(() => account.dispose());
            // Both editors write through the real definition owner and Home transport.
            const agent = createWorkflowDefinitionActions({ artifactStore: account.workflowArtifacts,
                encodeListCursor: account.encodeArtifactListCursor,
                resolveMaterializer: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
            });
            const writeAgentRevision = () => agent.update({ definitionId, expectedRevision: { headerVersion: 2, bodyVersion: 2 },
                definition: { ...original.definition, defaults: { ...original.definition.defaults, permissionMode: 'read-only' } },
                metadata: { ...original.metadata, title: 'Agent revision 3' } }, undefined, {
                surface: 'agent', authority: 'account_automation', serverId: boundary.scope.serverId,
                runtimeAccountId: boundary.scope.accountId, callerPermissionMode: 'yolo',
                sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, actionCaller: caller, defaultSessionId: sessionId,
                agentStartContext: { caller, baseline: { machineId: 'machine-a', directory: '/repo' }, roles: {},
                    callerPermissionCeiling: 'yolo', ledSubtreeSessionIds: [], workDepthLimit: 4 },
            });
            const publish = (seq: number, type: 'assistant' | 'user', content: unknown[]) => {
                const raw = RawRecordSchema.parse({ role: 'agent', content: { type: 'output',
                    data: { type, uuid: `agent-save-${seq}`, message: { role: type, content } } } });
                const message = normalizeRawMessage(`agent-save-${seq}`, null, seq, raw, { seq, messageRole: 'agent' });
                if (!message) throw new Error('Expected the Agent write event');
                getStorage().getState().applyMessages(sessionId, [message]);
            };
            await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Local working draft' }));
            const acknowledgment = settlement === 'older acknowledgment' ? boundary.holdNextUpdateReceipt() : null;
            const update = acknowledgment === null ? boundary.holdNextUpdate() : null;
            let read: ReturnType<typeof boundary.holdNextArtifactRead> | undefined;
            let agentUpdate: ReturnType<typeof boundary.holdNextUpdate> | undefined;
            let agentWrite: ReturnType<typeof writeAgentRevision> | undefined;
            let retiredSave: Promise<unknown> | undefined;
            try {
                if (settlement === 'source switch') {
                    await act(async () => { retiredSave = readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {}); });
                } else {
                    await screen.pressByTestIdAsync('workflow-editor-save');
                }
                if (update) {
                    await update.issued;
                    const peer = await updateWorkflowDefinition({ definitionId, expectedRevision: original.revision,
                        definition: original.definition, metadata: { ...original.metadata, title: 'Peer revision 2' } });
                    expect(peer.revision).toEqual({ headerVersion: 2, bodyVersion: 2 });
                    if (settlement !== 'source switch') {
                        // Let the Agent read revision 2 before holding the conflict GET for those same bytes.
                        agentUpdate = boundary.holdNextUpdate();
                        agentWrite = writeAgentRevision();
                        await Promise.race([agentUpdate.issued, agentWrite]);
                    }
                    read = boundary.holdNextArtifactRead();
                    update.resolve();
                    await read.captured;
                } else {
                    await acknowledgment?.committed;
                }
                if (settlement === 'source switch') {
                    await screen.update(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
                    await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Replacement draft' }));
                } else {
                    const tool = getActionSpec('workflow.definition.update').bindings?.mcpToolName;
                    await act(async () => publish(1, 'assistant', [{ type: 'tool_use', id: 'agent-write',
                        name: `mcp__happier__${tool}`, input: { definitionId } }]));
                    agentUpdate?.resolve();
                    const revision = await (agentWrite ?? writeAgentRevision());
                    expect(revision.revision).toEqual({ headerVersion: 3, bodyVersion: 3 });
                    expect(revision.savedBy).toBeDefined();
                    await act(async () => publish(2, 'user', [{ type: 'tool_result', tool_use_id: 'agent-write',
                        content: [{ type: 'text', text: JSON.stringify(revision) }], is_error: false }]));
                    await vi.waitFor(() => expect(readBodyProps()!.saveConflict).toMatchObject({
                        currentRevision: revision.revision, currentDraft: { name: 'Agent revision 3', defaults: { permissionMode: 'read-only' } },
                        savedBy: revision.savedBy,
                    }));
                    await screen.pressByTestIdAsync('workflow-editor-compare');
                    await screen.pressByTestIdAsync('workflow-editor-comparison-sheet-technical');
                    expect(screen.getTextContent()).toContain('h3 · b3');
                }
            } finally {
                await act(async () => {
                    update?.resolve();
                    agentUpdate?.resolve();
                    acknowledgment?.resolve();
                    if (settlement === 'failed conflict read') boundary.setReadUnavailable(true);
                    read?.resolve(settlement === 'failed conflict read' ? 'fail' : 'deliver');
                });
            }
            await vi.waitFor(() => expect(readBodyProps()!.savePending).toBe(false));
            boundary.setReadUnavailable(false);
            if (settlement === 'source switch') {
                await expect(retiredSave).resolves.toMatchObject({ status: 'refused', reason: 'draft_retired' });
                expect(readBodyProps()!.draftStore.get().name).toBe('Replacement draft');
                expect(readBodyProps()!.saveConflict).toBeNull();
                return;
            }
            expect(readBodyProps()!.draftStore.get().name).toBe('Local working draft');
            expect(readBodyProps()!.saveConflict).toMatchObject({
                currentRevision: { headerVersion: 3, bodyVersion: 3 },
                savedBy: { kind: 'agent', accountId: boundary.scope.accountId, sessionId },
            });
            expect(screen.getTextContent()).toContain('h3 · b3');
            expect(screen.getTextContent()).toContain('Agent revision 3');
            expect(screen.getTextContent()).toContain('Local working draft');
            expect(screen.getTextContent()).toContain('read-only');
            await screen.pressByTestIdAsync('workflow-editor-compare');

            await act(async () => readBodyProps()!.menuActions?.find(action => action.id === 'discardChanges')?.onSelect());
            await vi.waitFor(() => expect(readBodyProps()!.draftStore.get().name).toBe('Agent revision 3'));
            await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Published revision 4' }));
            await screen.pressByTestIdAsync('workflow-editor-save');
            await vi.waitFor(() => expect(readBodyProps()!.saveStatus.kind).toBe('saved'));
            expect(await getWorkflowDefinition({ definitionId })).toMatchObject({
                revision: { headerVersion: 4, bodyVersion: 4 }, metadata: { title: 'Published revision 4' },
                definition: { defaults: { permissionMode: 'read-only' } },
            });
        },
    );

    it('saves a new edit after a conflict was discarded, without opening the Workflow again', async () => {
        const boundary = await serveMountedDraftActionHome();
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const { getWorkflowDefinition, updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const original = await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID });
        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get()!, name: 'Edited here' }));
        await updateWorkflowDefinition({ definitionId: original.definitionId, expectedRevision: original.revision,
            definition: original.definition, metadata: { ...original.metadata, title: 'Edited elsewhere' } });
        await screen.pressByTestIdAsync('workflow-editor-save');
        await vi.waitFor(() => expect(readBodyProps()!.saveConflict?.currentDraft?.name).toBe('Edited elsewhere'));

        await act(async () => readBodyProps()!.menuActions?.find(action => action.id === 'discardChanges')?.onSelect());
        await vi.waitFor(() => expect(readBodyProps()!.draftStore.get()!.name).toBe('Edited elsewhere'));
        await flushHookEffects();
        expect(readBodyProps()!.saveConflict).toBeNull();
        // One Undo still brings the discarded edits back.
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved', discarded: true });

        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get()!, name: 'Edited again' }));
        await screen.pressByTestIdAsync('workflow-editor-save');
        await vi.waitFor(() => expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' }));
        expect((await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID })).metadata.title).toBe('Edited again');
    });

    it('surfaces a different pushed revision while this editor Save is pending', async () => {
        const boundary = await serveMountedDraftActionHome();
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { getWorkflowDefinition, updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get()!, name: 'Edited here' }));
        const request = boundary.holdNextUpdate();
        try {
            await screen.pressByTestIdAsync('workflow-editor-save');
            await request.issued;
            const original = await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID });
            await updateWorkflowDefinition({ definitionId: original.definitionId, expectedRevision: original.revision,
                definition: original.definition, metadata: { ...original.metadata, title: 'Edited elsewhere' } });
            await act(async () => publishHomeAccountChange(boundary.scope.serverId, [SAVED_TRIGGER_WORKFLOW_ID], { changeKinds: ['artifact'] }));
            await vi.waitFor(() => expect(readBodyProps()!.saveConflict?.currentDraft?.name).toBe('Edited elsewhere'));
            expect(readBodyProps()!.draftStore.get()!.name).toBe('Edited here');
        } finally {
            await act(async () => { request.resolve(); });
        }
        await vi.waitFor(() => expect(readBodyProps()!.savePending).toBe(false));
        expect(readBodyProps()!.saveConflict?.currentDraft?.name).toBe('Edited elsewhere');
        expect(readBodyProps()!.draftStore.get()!.name).toBe('Edited here');
    });

    it('retries a failed pushed definition read without abandoning the mounted draft', async () => {
        const boundary = await serveMountedDraftActionHome();
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await vi.waitFor(() => expect(readBodyProps()?.draftStore.get()).toBeTruthy());
        const draft = readBodyProps()!.draftStore.get();
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { getWorkflowDefinition, updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const original = await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID });
        await updateWorkflowDefinition({ definitionId: original.definitionId, expectedRevision: original.revision,
            definition: { ...original.definition, defaults: { ...original.definition.defaults, permissionMode: 'read-only' } }, metadata: original.metadata });
        boundary.setReadUnavailable(true);
        await act(async () => publishHomeAccountChange(boundary.scope.serverId, [SAVED_TRIGGER_WORKFLOW_ID], { changeKinds: ['artifact'] }));
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflow-editor-error-action')).not.toBeNull());
        boundary.setReadUnavailable(false);
        await screen.pressByTestIdAsync('workflow-editor-error-action');
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflow-editor-error')).toBeNull());
        await waitForHomeGovernance(() => expect(readBodyProps()!.draftStore.get()!.defaults.permissionMode).toBe('read-only'));
        expect(readBodyProps()!.draftStore.get()!.draftId).toBe(draft!.draftId);
        expect(boundary.updates).toHaveLength(1);
    });

    it('retires the original Debug context when Save as copy adopts a new Workflow during a title edit', async () => {
        const copyStarted = createDeferred<void>();
        const releaseCopy = createDeferred<void>();
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        const boundary = await serveMountedDraftActionHome(createCompleteWorkflowDefinitionFixture(), true, undefined, undefined, 'plain',
            [], [], undefined, undefined, undefined, undefined, {
                handle(path, init) {
                    if (new URL(path, 'https://app.test').pathname !== '/v1/artifacts' || init?.method !== 'POST') {
                        return artifacts.handle(path, init);
                    }
                    copyStarted.resolve();
                    return releaseCopy.promise.then(() => {
                        const response = artifacts.handle(path, init);
                        if (!response) throw new Error('Artifact fixture did not handle the save as copy');
                        return response;
                    });
                },
            });
        artifacts.replaceStoredRow({ ...boundary.artifact, access: 'owner', encryptionMode: 'plain', publicAudience: 'none' });
        getStorage().setState({ settings: { ...settingsDefaults, experiments: true,
            featureToggles: { ...settingsDefaults.featureToggles, automations: true } } });
        const { getWorkflowDefinition, updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const { storeWorkflowDebugRunSeed } = await import('@/sync/domains/workflows/workflowDebugRunSeed');
        const definition = createCompleteWorkflowDefinitionFixture();
        const debugRunSeedId = storeWorkflowDebugRunSeed({
            sourceRunId: 'source-run', definitionId: SAVED_TRIGGER_WORKFLOW_ID,
            fromOccurrencePath: { blockId: definition.blocks[0]!.id, scope: [] }, sourceAttemptId: 'source-attempt',
            stepLabel: 'Analyze', sourceStructure: { definition, frozenChildren: {} },
            inputs: { revision: 'next' }, project: { machineId: 'machine-1', directory: '/repo' },
            executionTarget: { kind: 'session' },
        });
        let href = `/workflows/${SAVED_TRIGGER_WORKFLOW_ID}?debugRunSeedId=${debugRunSeedId}`;
        function EditorAtBrowserAddress() {
            const [address, setAddress] = React.useState(href);
            routerSpy.replace.mockImplementation(destination => {
                void runGuardedNavigation(() => {
                    href = destination;
                    setAddress(destination);
                });
            });
            const url = new URL(address, 'https://app.test');
            nativeRouteBoundary.pathname = url.pathname;
            nativeRouteBoundary.params = { ...Object.fromEntries(url.searchParams), id: url.pathname.split('/').at(-1) };
            return <WorkflowEditorRoute />;
        }
        const editTitle = (name: string) => act(async () => {
            const editor = readBodyProps()!;
            editor.onChange({ ...editor.draftStore.get()!, name });
        });
        const peerEdit = async (definitionId: string, title: string) => {
            const current = await getWorkflowDefinition({ definitionId });
            return await updateWorkflowDefinition({ definitionId, expectedRevision: current.revision,
                definition: current.definition, metadata: { ...current.metadata, title } });
        };

        const screen = await renderRunEditor(<EditorAtBrowserAddress />);
        await vi.waitFor(() => expect(readBodyProps()?.draftStore.get()?.name).toBe('Saved workflow'));
        expect(readBodyProps()?.debugRun).toMatchObject({ runId: 'source-run', sourceAttemptId: 'source-attempt' });
        if (screen.findByTestId('workflow-editor-step-io-close')) await screen.pressByTestIdAsync('workflow-editor-step-io-close');
        await editTitle('B local changes');
        const original = await peerEdit(SAVED_TRIGGER_WORKFLOW_ID, 'A saved elsewhere');
        await screen.pressByTestIdAsync('workflow-editor-save');
        await vi.waitFor(() => expect(readBodyProps()?.saveConflict?.currentDraft?.name).toBe('A saved elsewhere'));
        const copy = screen.findAllByType(WorkflowEditorBody)[0]!.findAll(node =>
            typeof node.props.testID === 'string' && node.props.testID.endsWith('-save-as-copy')
            && typeof node.props.onPress === 'function')[0];
        expect(copy).toBeDefined();
        await act(async () => { void invokeTestInstanceHandler(copy!, 'onPress'); });
        await copyStarted.promise;
        try {
            const title = screen.findAll(node => node.props?.titleEditor?.onChangeText !== undefined)[0]!.props.titleEditor;
            await act(async () => { title.onChangeText('B still typing'); title.onCommit(); });
        } finally {
            await act(async () => releaseCopy.resolve());
        }
        await vi.waitFor(() => expect(readBodyProps()?.savePending).toBe(false));
        expect(artifacts.list()).toHaveLength(2);
        const copyId = artifacts.list().find(row => row.id !== original.definitionId)!.id;
        expect(readBodyProps()?.currentWorkflowRef).toBe(copyId);
        expect(readBodyProps()?.draftStore.get()?.name).toBe('B still typing');
        expect(readBodyProps()?.debugRun).toBeNull();

        await screen.pressByTestIdAsync('workflow-editor-save');
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
        await flushHookEffects();
        expect(readBodyProps()?.debugRun).toBeNull();
        expect(href).toBe(`/workflows/${copyId}`);
    });

    it('reopens the copied Workflow by its new address after a peer edit, Discard, and Save', async () => {
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        const boundary = await serveMountedDraftActionHome(createCompleteWorkflowDefinitionFixture(), true, undefined, undefined, 'plain',
            [], [], undefined, undefined, undefined, undefined, artifacts);
        artifacts.replaceStoredRow(boundary.artifact);
        getStorage().setState({ settings: { ...settingsDefaults, experiments: true,
            featureToggles: { ...settingsDefaults.featureToggles, automations: true } } });
        const { getWorkflowDefinition, updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        let href = `/workflows/${SAVED_TRIGGER_WORKFLOW_ID}`;
        function EditorAtBrowserAddress() {
            const [address, setAddress] = React.useState(href);
            routerSpy.replace.mockImplementation(destination => {
                void runGuardedNavigation(() => {
                    href = destination;
                    setAddress(destination);
                });
            });
            const url = new URL(address, 'https://app.test');
            nativeRouteBoundary.pathname = url.pathname;
            nativeRouteBoundary.params = { ...Object.fromEntries(url.searchParams), id: url.pathname.split('/').at(-1) };
            return <WorkflowEditorRoute />;
        }
        const editTitle = (name: string) => act(async () => {
            const editor = readBodyProps()!;
            editor.onChange({ ...editor.draftStore.get()!, name });
        });
        const peerEdit = async (definitionId: string, title: string) => {
            const current = await getWorkflowDefinition({ definitionId });
            return await updateWorkflowDefinition({ definitionId, expectedRevision: current.revision,
                definition: current.definition, metadata: { ...current.metadata, title } });
        };

        const screen = await renderRunEditor(<EditorAtBrowserAddress />);
        await vi.waitFor(() => expect(readBodyProps()?.draftStore.get()?.name).toBe('Saved workflow'));
        await editTitle('B local changes');
        const original = await peerEdit(SAVED_TRIGGER_WORKFLOW_ID, 'A saved elsewhere');
        await screen.pressByTestIdAsync('workflow-editor-save');
        await vi.waitFor(() => expect(readBodyProps()?.saveConflict?.currentDraft?.name).toBe('A saved elsewhere'));
        const copy = screen.findAllByType(WorkflowEditorBody)[0]!.findAll(node =>
            typeof node.props.testID === 'string' && node.props.testID.endsWith('-save-as-copy')
            && typeof node.props.onPress === 'function')[0];
        expect(copy).toBeDefined();
        await act(async () => { await invokeTestInstanceHandler(copy!, 'onPress'); });
        await vi.waitFor(() => expect(readBodyProps()?.savePending).toBe(false));
        expect(artifacts.list()).toHaveLength(2);
        const copyId = artifacts.list().find(row => row.id !== original.definitionId)!.id;
        expect(href).toBe(`/workflows/${copyId}`);
        expect(readBodyProps()?.draftStore.get()?.name).toBe('B local changes');

        await editTitle('Uncommitted B edit');
        const peer = await peerEdit(copyId, 'B2 saved elsewhere');
        await act(async () => publishHomeAccountChange(boundary.scope.serverId, [copyId], { changeKinds: ['artifact'] }));
        await vi.waitFor(() => expect(readBodyProps()?.saveConflict, screen.getTextContent()).toMatchObject({
            currentRevision: peer.revision, currentDraft: { name: 'B2 saved elsewhere' },
        }));
        expect(readBodyProps()?.draftStore.get()?.name).toBe('Uncommitted B edit');
        await act(async () => readBodyProps()!.menuActions?.find(action => action.id === 'discardChanges')?.onSelect());
        await vi.waitFor(() => expect(readBodyProps()?.draftStore.get()?.name).toBe('B2 saved elsewhere'));
        await flushHookEffects();
        expect(readBodyProps()?.saveConflict).toBeNull();

        await editTitle('B3 saved here');
        await screen.pressByTestIdAsync('workflow-editor-save');
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus.kind).toBe('saved'));
        expect(await getWorkflowDefinition({ definitionId: copyId })).toMatchObject({
            metadata: { title: 'B3 saved here' }, revision: { headerVersion: 3, bodyVersion: 3 },
        });
        expect(await getWorkflowDefinition({ definitionId: original.definitionId })).toMatchObject({
            metadata: original.metadata, revision: original.revision, definition: original.definition,
        });
        await screen.unmount();

        const reloaded = await renderRunEditor(<EditorAtBrowserAddress />);
        await vi.waitFor(() => expect(readBodyProps()?.draftStore.get()?.name).toBe('B3 saved here'));
        await reloaded.unmount();
    });

    it.each(['UI', 'CLI'] as const)('Copy resolves the conflict, targets Test run, and keeps both recovery drafts separate (%s)', async surface => {
        nativeRouteBoundary.width = 390;
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        const boundary = await serveMountedDraftActionHome(createCompleteWorkflowDefinitionFixture(), true, undefined, undefined, 'plain',
            [], [], undefined, undefined, undefined, undefined, artifacts);
        artifacts.replaceStoredRow(boundary.artifact);
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const { getWorkflowDefinition, updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const original = await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID });
        await updateWorkflowDefinition({ definitionId: original.definitionId, expectedRevision: original.revision,
            definition: original.definition, metadata: { title: 'A changed elsewhere' } });
        const peerVersion = artifacts.read(original.definitionId);
        await act(async () => { readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'B local changes' }); });
        await saveDirectlyFromUi();
        expect(readBodyProps()!.saveConflict).toMatchObject({ currentRevision: { headerVersion: 2, bodyVersion: 2 } });
        const { WORKFLOW_AUTHORING_ACTION_ID } = await import('@happier-dev/protocol/actions/workflowAuthoringActionIds');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const snapshot = readBodyProps()!.mountedDraftActions!.getSnapshot()!;
        const address = { scope: snapshot.scope, draftId: snapshot.draftId };
        const context = { surface: 'cli' as const, authority: 'present_user' as const,
            serverId: boundary.scope.serverId, runtimeAccountId: boundary.scope.accountId };
        expect(await executor.execute(WORKFLOW_AUTHORING_ACTION_ID.draftGet, address, context)).toMatchObject({
            ok: true, result: { status: 'available', drafts: [{ name: 'B local changes',
                saveConflict: { currentRevision: { headerVersion: 2, bodyVersion: 2 }, currentDraft: { name: 'A changed elsewhere' } },
            }] },
        });
        const copyControl = screen.findAllByType(WorkflowEditorBody)[0]!.findAll(node =>
            typeof node.props.testID === 'string' && node.props.testID.endsWith('-save-as-copy')
            && typeof node.props.onPress === 'function')[0];
        expect(copyControl).toBeDefined();
        await act(async () => {
            if (surface === 'UI') await invokeTestInstanceHandler(copyControl!, 'onPress');
            else {
                const reverseExecutor = createDefaultActionExecutor({ admittedClientActionId: WORKFLOW_AUTHORING_ACTION_ID.draftSave });
                const result = await reverseExecutor.execute(WORKFLOW_AUTHORING_ACTION_ID.draftSave, { ...address, asCopy: true }, context);
                expect(result.ok ? result.result : result).toEqual({ status: 'applied' });
            }
        });
        await vi.waitFor(() => expect(readBodyProps()!.savePending).toBe(false));
        expect(artifacts.list()).toHaveLength(2);
        expect(artifacts.read(original.definitionId)).toEqual(peerVersion);
        const copyId = artifacts.list().find(row => row.id !== original.definitionId)!.id;
        // The copy is a Workflow of its own, so it doesn't stand for the Review check of the original.
        const { savedFrom: reviewCheck, ...copied } = original.definition;
        expect(reviewCheck).toBeDefined();
        expect((await getWorkflowDefinition({ definitionId: copyId })).definition).toStrictEqual(copied);
        expect(readBodyProps()!.saveConflict).toBeNull();
        await act(async () => { readBodyProps()!.onTestRun!(); });
        await flushHookEffects();
        expect(readCustomModal('workflow-run-inputs-modal')?.props?.sourceArtifactId).toBe(copyId);
        expect(readCustomModal('workflow-run-inputs-modal')?.props?.workflowName).toBe('B local changes');
        await act(async () => readCustomModal('workflow-run-inputs-modal')?.onRequestClose?.());

        const open = (definitionId: string) => renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} />);
        const rename = (name: string) => act(async () => {
            const editor = readBodyProps()!;
            editor.onChange({ ...editor.draftStore.get()!, name });
        });
        await rename('Unsaved edit on B');
        await screen.unmount();

        const reopenedCopy = await open(copyId);
        expect(readBodyProps()!.draftStore.get()!.name).toBe('Unsaved edit on B');
        expect(readBodyProps()!.saveConflict).toBeNull();
        await reopenedCopy.unmount();

        const reopenedOriginal = await open(original.definitionId);
        expect(readBodyProps()!.draftStore.get()!.name).toBe('A changed elsewhere');
        expect(readBodyProps()!.saveConflict).toBeNull();
        await rename('Unsaved edit on A');
        await reopenedOriginal.unmount();

        const copyAgain = await open(copyId);
        expect(readBodyProps()!.draftStore.get()!.name).toBe('Unsaved edit on B');
        await saveDirectlyFromUi();
        expect(readBodyProps()!.saveStatus?.kind).toBe('saved');
        expect(artifacts.read(original.definitionId)).toEqual(peerVersion);
        expect(readArtifactMutation(artifacts.read(copyId)).request.metadata.title).toBe('Unsaved edit on B');
        await copyAgain.unmount();

        const savedCopy = await open(copyId);
        expect(readBodyProps()!.draftStore.get()!.name).toBe('Unsaved edit on B');
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.dirty).toBe(false);
        await savedCopy.unmount();

        const originalAgain = await open(original.definitionId);
        expect(readBodyProps()!.draftStore.get()!.name).toBe('Unsaved edit on A');
        expect(readBodyProps()!.saveConflict).toBeNull();
        await originalAgain.unmount();
    });
    it.each([false, true])('Copy retires the original Agent revision and keeps copy memory retry (memory failure=%s)', async (memoryFailure) => {
        const boundary = await serveMountedDraftActionHome();
        const project = { machineId: 'saved-machine', directory: '/saved-project' };
        getStorage().getState().applyAuthoringMemory({ workflowProjectTargetsByDefinitionId: { [SAVED_TRIGGER_WORKFLOW_ID]: project } });
        getStorage().setState({ sessions: { 'author-session': createSessionFixture({ id: 'author-session', seq: 100 }) }, sessionMessages: {} });
        const { getWorkflowDefinition, updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const original = await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID });
        const seedId = storeWorkflowAgentRevision({ ...original, changedBlockIds: [] }, 'author-session');
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID, agentRevisionSeedId: seedId }} />);
        const acceptedDraft = readBodyProps()!.draftStore.get();
        rejectProjectMemoryWrite = memoryFailure;
        await copyDirectlyFromUi();
        const copy = boundary.creates[0]!;
        expect(copy).toBeDefined();
        if (memoryFailure) await memoryWriteRejected.promise;
        const revised = await updateWorkflowDefinition({ definitionId: original.definitionId, expectedRevision: original.revision,
            definition: original.definition, metadata: { title: 'Original Agent revision after Copy' } });
        const completed = createToolCallMessageFixture({ seq: 101, tool: { ...createToolCallMessageFixture().tool,
            name: `mcp__happier__${getActionSpec('workflow.definition.update').bindings?.mcpToolName}`,
            state: 'completed', completedAt: 1, input: {}, result: revised } });
        await act(async () => getStorage().setState({ sessionMessages: { 'author-session': createSessionMessagesFixture({
            messagesById: { [completed.id]: completed }, messageIdsOldestFirst: [completed.id], isLoaded: true,
        }) } }));
        expect(readBodyProps()!.draftStore.get()).toEqual(acceptedDraft);
        expect(readBodyProps()!.saveConflict).toBeNull();
        rejectProjectMemoryWrite = false;
        await act(async () => { expect(await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {}))
            .toMatchObject({ status: 'applied' }); });
        await vi.waitFor(() => expect(getStorage().getState().authoringMemory.workflowProjectTargetsByDefinitionId[copy.id]).toEqual(project));
        expect(boundary.creates).toHaveLength(1);
        expect(boundary.updates).toHaveLength(1); // Only the real Agent update to A.
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.dirty).toBe(false);
        await act(async () => { readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Copy changed after original Agent revision' });
            expect(await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {}))
                .toMatchObject({ status: 'applied' }); });
        expect(boundary.updates).toHaveLength(2);
        expect(boundary.updates[1]).toMatchObject({ definitionId: copy.id, expectedHeaderVersion: 1, expectedBodyVersion: 1 });
    });

    it('Copy retires a pending Agent composer callback and seeds new Agent editing with the copy', async ({ onTestFinished }) => {
        await prepareSessionDraftPersistenceStorage();
        const boundary = await serveMountedDraftActionHome();
        const { registerSideChatActionOwner } = await import('@/components/sessions/sideChat/sideChatActionOwner');
        const openSession = vi.fn<Parameters<typeof registerSideChatActionOwner>[0]['open']>(async () => ({ status: 'applied' }));
        // An existing author is opened through the App shell's Side Chat Action, not through this screen.
        onTestFinished(registerSideChatActionOwner({ lifetime: captureActiveServerAccountScopeLifetime()!,
            presentation: createSideChatPresentation(boundary.scope.serverId, true, { recents: [], rects: {}, placement: 'docked' }),
            isWindowPresented: () => true, open: openSession, close: () => {} }));
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await act(async () => { await readBodyProps()!.onEditWithAgent!(); });
        const pending = readSideChatDraft();
        expect(pending).toBeDefined();
        await copyDirectlyFromUi();
        const copyId = boundary.creates[0]!.id;
        await act(async () => { pending.onCreated?.({ sessionId: 'original-author', serverId: boundary.scope.serverId }); });
        await act(async () => { await readBodyProps()!.onEditWithAgent!(); });
        const next = readSideChatDraft();
        expect(next).toBeDefined();
        expect(next.params.draftId).not.toBe(pending.params.draftId);
        expect(next.recordRef).toEqual({ kind: 'workflow', id: copyId });
        const seed = readNewSessionDraftProjectionFromRepository({ draftId: String(next.params.draftId), scope: boundary.scope });
        // The person's text is the plain lead; the copy's identity rides the seed's current-screen context (F2).
        expect(seed?.draft.input).not.toContain(copyId);
        expect(seed?.draft.composerAttachmentSeeds?.[0]?.value).toMatchObject({
            value: { entity: { kind: 'workflow', reference: { definitionId: copyId } } },
        });
        await act(async () => { next.onCreated?.({ sessionId: 'copy-author', serverId: boundary.scope.serverId }); });
        await act(async () => readBodyProps()!.onEditWithAgent!());
        expect(openSession).toHaveBeenCalledWith({ sessionId: 'copy-author', serverId: boundary.scope.serverId }, next.recordRef, expect.any(Function), true);
    });

    it.each(['add', 'remove'] as const)('Copy retires original pending trigger %s and its Undo history before normal Save', async (kind) => {
        const boundary = await serveMountedDraftActionHome();
        const { AutomationTriggerIdSchema} = await import('@happier-dev/protocol/automations/automationTriggerIdentity');
        const project = { machineId: 'machine-a', directory: '/repo' };
        const trigger = { kind: 'schedule' as const, enabled: true,
            schedule: { kind: 'interval' as const, everyMs: 86400000, scheduleExpr: null, timezone: null } };
        const initial = await addDirectTrigger({ workflow: SAVED_TRIGGER_WORKFLOW_ID, project, trigger });
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const section = readBodyProps()!.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Missing trigger editor');
        await act(async () => { section.props.onChangeDraft(editWorkflowTriggerDraft(section.props.draft,
            kind === 'add' ? { kind: 'add', clientId: 'pending-original-trigger', trigger }
                : { kind: 'remove', triggerId: AutomationTriggerIdSchema.parse(initial.triggerId) })); });
        expect(readBodyProps()!.history!.undoLabel).not.toBeNull();
        await copyDirectlyFromUi();
        const snapshot = readBodyProps()!.mountedDraftActions!.getSnapshot()!;
        expect(boundary.creates[0]!.id).not.toBe(SAVED_TRIGGER_WORKFLOW_ID);
        expect(snapshot.settings.triggers.rows).toEqual([]);
        expect(readBodyProps()!.history!.undoLabel).toBeNull();
        await act(async () => { readBodyProps()!.history!.undo();
            expect(await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {})).toMatchObject({ status: 'applied' }); });
        expect(boundary.requests.filter(isAutomationSetWrite)).toHaveLength(1);
        expect(getStorage().getState().workflowTriggerSetsById[initial.set.automationId]?.triggers).toHaveLength(1);
    });

    it('copies a Workflow with an expired one-off trigger without saving the trigger', async () => {
        const boundary = await serveMountedDraftActionHome();
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const section = readBodyProps()!.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Missing trigger editor');
        await act(async () => { section.props.onChangeDraft(editWorkflowTriggerDraft(section.props.draft, {
            kind: 'add', clientId: 'expired-once', trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'once', scheduledAt: Date.now() - 60_000 } },
        })); });
        await act(async () => {
            expect(await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {}))
                .toMatchObject({ status: 'refused', reason: 'workflow_trigger_setup_required' });
        });
        await copyDirectlyFromUi();
        expect(boundary.creates).toHaveLength(1);
        expect(boundary.requests.filter(isAutomationSetWrite)).toHaveLength(0);
    });

    it('restores the deleted report and fingerprint without losing later draft edits', async () => {
        const { readPresentationNotice, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
        const { removeWorkflowBlockAction } = await import('../editor/workflowBlockEditActions');
        const base = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        } });
        const producer = base.blocks[0]!;
        const later = { ...producer, id: 'later' };
        const finalOutput = { kind: 'result' as const, producer: { blockId: producer.id, scope: { kind: 'current' as const } }, path: [] };
        const laterReport = { ...finalOutput, producer: { ...finalOutput.producer, blockId: later.id } };
        const boundary = await serveMountedDraftActionHome({
            ...base, blocks: [producer, later], finalOutput, observationFingerprint: finalOutput,
        });
        const source = { kind: 'saved' as const, definitionId: SAVED_TRIGGER_WORKFLOW_ID };
        const screen = await renderScreen(<WorkflowEditorHostScreen source={source} />);
        const body = () => readBodyProps()!;
        const draft = () => body().draftStore.get();
        await waitForHomeGovernance(() => expect(draft().finalOutput).toEqual(finalOutput));
        const remove = () => act(async () => {
            removeWorkflowBlockAction({
                readDraft: draft, onChange: body().onChange, onSelect: () => {},
                onBlockRemoved: body().onBlockRemoved,
            }, producer).onSelect();
        });
        const undo = () => act(async () => { readPresentationNotice()!.undo!.run(); });
        try {
            await remove();
            expect(draft().blocks.map(block => block.id)).toEqual([later.id]);
            expect(draft().finalOutput).toBeUndefined();
            expect(draft().observationFingerprint).toBeUndefined();
            await undo();
            expect(draft()).toMatchObject({ finalOutput, observationFingerprint: finalOutput });
            expect(body().history?.redoLabel).toBeTruthy();
            await act(async () => { body().history!.redo(); });
            expect(draft().blocks.map(block => block.id)).toEqual([later.id]);
            await act(async () => { body().history!.undo(); });

            await remove();
            const sibling = { ...later, id: 'sibling' };
            await act(async () => {
                body().onChange({ ...draft(), blocks: [...draft().blocks, sibling] });
                const snapshot = body().mountedDraftActions!.getSnapshot()!;
                await body().mountedDraftActions!.execute('workflow.authoring.draft.edit', {
                    scope: snapshot.scope, draftId: snapshot.draftId, expectedDraftRevision: snapshot.draftRevision,
                    ops: [{ kind: 'set_final_output', finalOutput: laterReport }],
                });
            });
            expect(draft().finalOutput).toEqual(laterReport);
            await undo();
            expect(draft().blocks.map(block => block.id)).toEqual([producer.id, later.id, sibling.id]);
            expect(draft()).toMatchObject({ finalOutput: laterReport, observationFingerprint: finalOutput });

            await act(async () => { body().onSave!(); });
            await waitForHomeGovernance(() => expect(boundary.updates).toHaveLength(1));
            await waitForHomeGovernance(() => expect(body().saveStatus.kind).toBe('saved'));
            await screen.unmount();
            const reopened = await renderScreen(<WorkflowEditorHostScreen source={source} />);
            await waitForHomeGovernance(() => expect(draft())
                .toMatchObject({ finalOutput: laterReport, observationFingerprint: finalOutput }));
            await reopened.unmount();
        } finally {
            const notice = readPresentationNotice();
            if (notice?.key.startsWith('workflow-draft-removal:')) retirePresentationNotice(notice.key);
        }
    });

    it('restores a removed attached trigger through Undo and preserves a later edit', async () => {
        const { readPresentationNotice, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
        const boundary = await serveMountedDraftActionHome();
        const initial = await addDirectTrigger({ workflow: SAVED_TRIGGER_WORKFLOW_ID,
            project: { machineId: 'machine-a', directory: '/repo' }, trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'interval', everyMs: 86400000, scheduleExpr: null, timezone: null } } });
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const snapshot = () => readBodyProps()!.mountedDraftActions!.getSnapshot()!;
        await vi.waitFor(() => expect(snapshot().settings.triggers.rows).toHaveLength(1));
        const initialRows = snapshot().settings.triggers.rows;
        expect(initialRows.map(row => row.identity.triggerId)).toEqual([initial.triggerId]);
        const findBlock = () => screen.findByType(WorkflowEditorBody)?.findAllByType(WorkflowTriggerBlock)
            .find(block => block.props.testID === `workflow-editor-trigger:saved:${initial.triggerId}`);
        if (!findBlock()) await screen.pressByTestIdAsync('workflow-editor-when-toggle');
        const remove = async () => { await act(async () => { findBlock()!.props.onRemove(); }); };
        const writesBefore = boundary.requests.filter(isAutomationSetWrite);

        try {
            await remove();
            expect(snapshot().settings.triggers.rows).toEqual([]);
            const notice = readPresentationNotice();
            expect(notice?.undo).toMatchObject({ label: t('workflows.editor.undo'), run: expect.any(Function) });
            await act(async () => { notice!.undo!.run(); });
            expect(snapshot().settings.triggers.rows).toEqual(initialRows);

            await remove();
            const previousUndo = readPresentationNotice()!.undo!;
            await act(async () => { readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Keep later edit' }); });
            await act(async () => { previousUndo.run(); });
            expect(snapshot().settings.triggers.rows).toEqual(initialRows);
            expect(readBodyProps()!.draftStore.get().name).toBe('Keep later edit');
            expect(boundary.requests.filter(isAutomationSetWrite)).toEqual(writesBefore);
        } finally {
            const notice = readPresentationNotice();
            if (notice?.key === `workflow-draft-removal:${snapshot().draftId}`) retirePresentationNotice(notice.key);
        }
    });

    describe('where the triggers of a saved Workflow run', () => {
        const homeId = 'srv_workflow-editor-journey';
        const preset = (presetId: string) => ({ machineId: 'machine-a', directory: '/repo',
            sessionPlacement: { kind: 'preset' as const, homeId, presetId } });
        const everyMs = (ms: number) => ({ kind: 'schedule' as const, enabled: true,
            schedule: { kind: 'interval' as const, everyMs: ms, scheduleExpr: null, timezone: null } });
        const open = async (where: ReturnType<typeof preset>, triggersRunOn: ReturnType<typeof preset>) => {
            const boundary = await serveMountedDraftActionHome(undefined, true, homeId);
            const initial = await addDirectTrigger({ workflow: SAVED_TRIGGER_WORKFLOW_ID, project: triggersRunOn, trigger: everyMs(86400000) });
            getStorage().getState().applyAuthoringMemory({ workflowProjectTargetsByDefinitionId: { [SAVED_TRIGGER_WORKFLOW_ID]: where } });
            await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
            await vi.waitFor(() => expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.settings.triggers.rows).toHaveLength(1));
            const section = () => {
                const element = readBodyProps()!.triggersSection;
                if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(element)) throw new Error('Missing trigger editor');
                return element.props;
            };
            return { boundary, section,
                stored: () => getStorage().getState().workflowTriggerSetsById[initial.set.automationId]!,
                changeWhere: async (next: ReturnType<typeof preset>) => { await act(async () => readBodyProps()!.onChangeProjectTarget!(next)); },
                changeTime: async () => { await act(async () => section().onChangeDraft(editWorkflowTriggerDraft(section().draft,
                    { kind: 'update', triggerId: AutomationTriggerIdSchema.parse(initial.triggerId), trigger: { kind: 'schedule', schedule: everyMs(3600000).schedule } }))); } };
        };

        it('moves the triggers with the Workflow, together with their new time', async () => {
            const editor = await open(preset('preset-a'), preset('preset-a'));
            await editor.changeWhere(preset('preset-b'));
            await editor.changeTime();
            await saveDirectlyFromUi();
            expect(editor.stored()).toMatchObject({ project: preset('preset-b'), triggers: [{ schedule: { everyMs: 3600000 } }] });
        });

        it('shows a Workflow without a folder as such, and moves it and its triggers to a folder chosen here', async () => {
            const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
            await serveMountedDraftActionHome(createWorkflowDefinitionFixture({ defaults: { agentTarget,
                conversation: { kind: 'fresh', directory: { kind: 'managed' } } } }), true, homeId);
            const initial = await addDirectTrigger({ workflow: SAVED_TRIGGER_WORKFLOW_ID,
                project: { machineId: 'machine-a', directory: '~' }, trigger: everyMs(86400000) });
            await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
            const noFolder = { machineId: 'machine-a', directory: { kind: 'managed' } };
            await vi.waitFor(() => expect(readBodyProps()?.projectTarget).toEqual(noFolder));
            const folder = { machineId: 'machine-a', directory: '/repo' };
            await act(async () => readBodyProps()!.onChangeProjectTarget!(folder));
            expect(readBodyProps()!.projectTarget).toEqual(folder);
            await act(async () => { readBodyProps()!.history!.undo(); });
            await vi.waitFor(() => expect(readBodyProps()!.projectTarget).toEqual(noFolder));
            await act(async () => { readBodyProps()!.history!.redo(); });
            await vi.waitFor(() => expect(readBodyProps()!.projectTarget).toEqual(folder));
            await saveDirectlyFromUi();
            expect(getStorage().getState().workflowTriggerSetsById[initial.set.automationId]).toMatchObject({ project: folder });
            expect(readBodyProps()!.draftStore.get().defaults.conversation).toEqual({ kind: 'fresh' });
        });

        it.each(['before', 'here', 'never'] as const)('never starts on a computer that was removed (schedule moved to another one: %s)', async (when) => {
            const moved = when !== 'never';
            const { t } = await import('@/text');
            const gone = { machineId: 'machine-gone', directory: '/old' };
            const other = { machineId: 'machine-a', directory: '/repo' };
            const { scope } = await serveMountedDraftActionHome(undefined, true, homeId);
            const schedule = { workflow: SAVED_TRIGGER_WORKFLOW_ID, project: other, trigger: everyMs(86400000) };
            if (when === 'before') await addDirectTrigger(schedule);
            setEditorMachines([createMachineFixture({ id: 'machine-a', activeAt: Date.now() })]);
            const rows = Object.values(getStorage().getState().machines);
            setEditorMachines([]);
            getStorage().getState().applyMachines(rows, true, { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
            getStorage().setState({ machineListByServerId: { [scope.serverId]: rows }, machineListStatusByServerId: { [scope.serverId]: 'idle' } });
            getStorage().getState().applyAuthoringMemory({ workflowProjectTargetsByDefinitionId: { [SAVED_TRIGGER_WORKFLOW_ID]: gone } });
            await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
            await vi.waitFor(() => expect(readBodyProps()?.mountedDraftActions?.getSnapshot()?.settings.triggers.rows).toHaveLength(when === 'before' ? 1 : 0));
            if (when === 'here') {
                await vi.waitFor(() => expect(readBodyProps()!.machineName).toBe(t('machine.removedMachine')));
                const { addWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
                await runDirectWorkflowAction(() => addWorkflowTrigger(schedule));
            }
            if (moved) await vi.waitFor(() => expect(readBodyProps()!.projectTarget).toEqual(other));
            else expect(readBodyProps()!.machineName).toBe(t('machine.removedMachine'));
            expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.dirty).toBe(false);
            await act(async () => { readBodyProps()!.onTestRun!(); });
            await flushHookEffects();
            const review = readCustomModal('workflow-run-inputs-modal')?.props;
            expect(review?.startPlacement?.target ?? null).toEqual(moved ? other : null);
            expect(review?.machineId ?? null).toBe(moved ? other.machineId : null);
            await act(async () => readCustomModal('workflow-run-inputs-modal')?.onRequestClose?.());
        });

        it('leaves triggers that were given their own place where they are', async () => {
            const editor = await open(preset('preset-a'), preset('preset-c'));
            await editor.changeWhere(preset('preset-b'));
            await editor.changeTime();
            await saveDirectlyFromUi();
            expect(editor.stored()).toMatchObject({ project: preset('preset-c'), triggers: [{ schedule: { everyMs: 3600000 } }] });
        });

        it('keeps a saved cloud computer as the only place, and opens again on the last one saved', async () => {
            const cloud = (presetId: string) => ({ directory: '~' as const, sessionPlacement: { kind: 'preset' as const, homeId, presetId } });
            await serveMountedDraftActionHome(undefined, true, homeId);
            const { sync } = await import('@/sync/sync');
            await sync.awaitBootstrapForegroundAcquisition();
            initializePersonalWhereWriter();
            const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
            await waitForHomeGovernance(() => expect(readBodyProps()?.draftStore.get().name).toBe('Saved workflow'));
            for (const presetId of ['preset-a', 'preset-b', 'preset-c']) {
                await act(async () => { readBodyProps()!.onChangeProjectTarget!(cloud(presetId)); });
                // The Home gives the Run its computer: nothing is left to choose before a background run can be picked.
                await waitForHomeGovernance(() => expect(readBodyProps()!.runAsTargets).toContainEqual({ kind: 'detached_run', available: true }));
                await saveDirectlyFromUi();
            }
            await act(async () => { readBodyProps()!.onChangeProjectTarget!(cloud('preset-b')); });
            await saveDirectlyFromUi();
            await screen.unmount();
            // A restarted App knows nothing but what the Account kept.
            initializePersonalWhereWriter();
            await sync.prepareAuthoringMemory(captureActiveServerAccountScopeLifetime()!);
            await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
            await waitForHomeGovernance(() => expect(readBodyProps()?.projectTarget).toEqual(cloud('preset-b')));
            // A schedule that names no place of its own runs there too.
            const section = readBodyProps()!.triggersSection;
            if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Missing trigger editor');
            await act(async () => section.props.onChangeDraft(editWorkflowTriggerDraft(section.props.draft,
                { kind: 'add', clientId: 'nightly', trigger: everyMs(86400000) })));
            await saveDirectlyFromUi();
            expect(Object.values(getStorage().getState().workflowTriggerSetsById).map(set => set.project)).toEqual([cloud('preset-b')]);
        });

        it('takes both back with one Undo and moves both again with Redo', async () => {
            const editor = await open(preset('preset-a'), preset('preset-a'));
            const places = () => {
                const { projectTarget, triggers } = readBodyProps()!.mountedDraftActions!.getSnapshot()!.settings;
                return [projectTarget, triggers.project];
            };
            await editor.changeWhere(preset('preset-b'));
            expect(places()).toEqual([preset('preset-b'), preset('preset-b')]);
            await act(async () => { readBodyProps()!.history!.undo(); });
            await vi.waitFor(() => expect(places()).toEqual([preset('preset-a'), preset('preset-a')]));
            await act(async () => { readBodyProps()!.history!.redo(); });
            await vi.waitFor(() => expect(places()).toEqual([preset('preset-b'), preset('preset-b')]));
        });

        it.each(['card', 'sentence'] as const)('shows in the %s which preset the triggers run on when it is not the Workflow\'s', async (presentation) => {
            const editor = await open(preset('preset-a'), preset('preset-c'));
            const { set, draft } = editor.section();
            const row = async (whereTarget: ReturnType<typeof preset> | null) => {
                const screen = await renderScreen(<WorkflowTriggerSection testIDPrefix="place" presentation={presentation} set={set} draft={draft}
                    onChangeDraft={() => {}} status="ready" onRetry={() => {}} whereTarget={whereTarget} whereSummary={null} inputs={[]} />);
                return screen.findAllByTestId('place-trigger-runs-on').length > 0;
            };
            expect(await row(preset('preset-a'))).toBe(true);
            expect(await row(preset('preset-c'))).toBe(false);
            // A Workflow without a place of its own never hides where its triggers start a computer.
            expect(await row(null)).toBe(true);
        });

        it('opens on the cloud computer its schedule starts when the Workflow has no place of its own', async () => {
            const cloud = { directory: '~' as const, sessionPlacement: { kind: 'preset' as const, homeId, presetId: 'preset-a' } };
            await serveMountedDraftActionHome(undefined, true, homeId);
            await addDirectTrigger({ workflow: SAVED_TRIGGER_WORKFLOW_ID, project: cloud, trigger: everyMs(86400000) });
            await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
            await vi.waitFor(() => expect(readBodyProps()?.projectTarget).toEqual(cloud));
        });
    });

    it('confirms one saved definition from a finished Review Run', async () => {
        const boundary = await serveMountedDraftActionHome();
        const { buildReviewStepsWorkflowV1 } = await import('@happier-dev/protocol/workflows/builtins/reviewAndConverge');
        const { ReviewStartInputSchema } = await import('@happier-dev/protocol/reviews/reviewStart');
        const review = buildReviewStepsWorkflowV1(ReviewStartInputSchema.parse({
            scope: 'repository', instructions: 'Review this repository.', reviewers: [{ kind: 'engine', engineId: 'claude' }],
        }), { reviewId: 'review', roundOrdinal: 1 });
        const project = { machineId: 'machine-1', directory: '/repo/project' };
        const seedId = storeWorkflowReviewedRunSeed(buildWorkflowReviewedRunSeed({
            run: createWorkflowRunSummaryFixture({ state: 'succeeded', finishedAt: '2026-09-08T10:01:00.000Z' }),
            definition: review.definition,
            acceptedContext: {
                startedBy: 'user', source: { kind: 'inline' }, machineId: project.machineId, origin: { kind: 'direct' },
                metadata: { title: 'Release review' }, inputs: review.inputs, executionTarget: { kind: 'session' },
                materializedLeaves: [], frozenChildren: {},
                workspaceTarget: { project: { ...project, checkoutRootPath: '/repo' } },
            },
        }));
        const editor = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new', reviewedRunSeedId: seedId }} />);
        await editor.pressByTestIdAsync('workflow-editor-save');
        await vi.waitFor(() => expect(readBodyProps()?.savePending).toBe(false));

        expect(boundary.creates).toHaveLength(1);
        const definitionId = boundary.creates[0]!.id;
        expect(readBodyProps()?.saveStatus.kind).toBe('saved');
        await editor.unmount();
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} />);
        await vi.waitFor(() => {
            expect(readBodyProps()?.draftStore.get().name).toBe('Release review');
            expect(readBodyProps()?.projectTarget).toEqual(project);
        });
        expect(boundary.creates).toHaveLength(1);
        expect(boundary.updates).toHaveLength(0);
    });

    it('Copy retires the originating inline-trigger retarget while retaining personal-memory retry', async () => {
        const boundary = await serveMountedDraftActionHome();
        const { storeTriggerWorkflowSeed } = await import('../triggers/triggerWorkflowSeed');
        const definition = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        } });
        const project = { machineId: 'machine-a', directory: '/repo' };
        const initial = await addDirectTrigger({ target: { kind: 'inline', definition }, project,
            trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'interval', everyMs: 86400000, scheduleExpr: null, timezone: null } } });
        const seedId = storeTriggerWorkflowSeed({ definition, retarget: { scope: 'account',
            automationId: initial.set.automationId, triggerId: initial.triggerId, expectedRevision: initial.set.revision } });
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new', triggerWorkflowSeedId: seedId }} />);
        await act(async () => { readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Copy of trigger' });
            readBodyProps()!.onChangeProjectTarget!(project); });
        rejectProjectMemoryWrite = true;
        await copyDirectlyFromUi();
        expect(boundary.creates, JSON.stringify(readBodyProps()!.saveStatus)).toHaveLength(1);
        const copyId = boundary.creates[0]!.id;
        await memoryWriteRejected.promise;
        rejectProjectMemoryWrite = false;
        await act(async () => { expect(await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {}))
            .toMatchObject({ status: 'applied' }); });
        await vi.waitFor(() => expect(getStorage().getState().authoringMemory.workflowProjectTargetsByDefinitionId[copyId]).toEqual(project));
        expect(boundary.requests.filter(isAutomationSetWrite)).toHaveLength(1);
        expect(getStorage().getState().workflowTriggerSetsById[initial.set.automationId]?.target?.kind).toBe('inline');
    });

    it('reports failed personal memory after creating a copy and saves the target without another copy', async () => {
        const boundary = await serveMountedDraftActionHome();
        const project = { machineId: 'saved-machine', directory: '/saved-project' };
        getStorage().getState().applyAuthoringMemory({ workflowProjectTargetsByDefinitionId: { [SAVED_TRIGGER_WORKFLOW_ID]: project } });
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        rejectProjectMemoryWrite = true;
        await copyDirectlyFromUi();
        expect(boundary.creates).toHaveLength(1);
        const copiedId = boundary.creates[0]!.id;
        expect(copiedId).not.toBe(SAVED_TRIGGER_WORKFLOW_ID);
        await memoryWriteRejected.promise;
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'failed' });
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.dirty).toBe(true);
        rejectProjectMemoryWrite = false;
        let result: unknown;
        await act(async () => { result = await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {}); });
        expect(result).toMatchObject({ status: 'applied' });
        await vi.waitFor(() => expect(getStorage().getState().authoringMemory.workflowProjectTargetsByDefinitionId[copiedId]).toEqual(project));
        expect(boundary.creates).toHaveLength(1);
        expect(boundary.updates).toHaveLength(0);
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.dirty).toBe(false);
    });
    it('reopens the copy and recovers its Where when the personal memory write is refused', async () => {
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        const boundary = await serveMountedDraftActionHome(createCompleteWorkflowDefinitionFixture(), true, undefined, undefined, 'plain',
            [], [], undefined, undefined, undefined, undefined, artifacts);
        artifacts.replaceStoredRow(boundary.artifact);
        getStorage().setState({ settings: { ...settingsDefaults, experiments: true,
            featureToggles: { ...settingsDefaults.featureToggles, automations: true } } });
        const originalProject = { machineId: 'original-machine', directory: '/original-project' };
        const copyProject = { machineId: 'copy-machine', directory: '/copy-project' };
        getStorage().getState().applyAuthoringMemory({ workflowProjectTargetsByDefinitionId: { [SAVED_TRIGGER_WORKFLOW_ID]: originalProject } });
        let href = `/workflows/${SAVED_TRIGGER_WORKFLOW_ID}`;
        function EditorAtBrowserAddress() {
            const [address, setAddress] = React.useState(href);
            routerSpy.replace.mockImplementation(destination => {
                void runGuardedNavigation(() => {
                    href = destination;
                    setAddress(destination);
                });
            });
            const url = new URL(address, 'https://app.test');
            nativeRouteBoundary.pathname = url.pathname;
            nativeRouteBoundary.params = { ...Object.fromEntries(url.searchParams), id: url.pathname.split('/').at(-1) };
            return <WorkflowEditorRoute />;
        }

        const screen = await renderRunEditor(<EditorAtBrowserAddress />);
        await vi.waitFor(() => expect(readBodyProps()?.projectTarget).toEqual(originalProject));
        await act(async () => readBodyProps()!.onChangeProjectTarget!(copyProject));
        rejectProjectMemoryWrite = true;
        await copyDirectlyFromUi();
        await memoryWriteRejected.promise;
        expect(artifacts.list()).toHaveLength(2);
        const copyId = artifacts.list().find(row => row.id !== SAVED_TRIGGER_WORKFLOW_ID)!.id;
        await vi.waitFor(() => expect(href).toBe(`/workflows/${copyId}`));

        await screen.unmount();
        const reopened = await renderRunEditor(<EditorAtBrowserAddress />);
        await vi.waitFor(() => expect(readBodyProps()?.projectTarget).toEqual(copyProject));
        rejectProjectMemoryWrite = false;
        await act(async () => {
            expect(await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {}))
                .toMatchObject({ status: 'applied' });
        });
        expect(getStorage().getState().authoringMemory.workflowProjectTargetsByDefinitionId[copyId]).toEqual(copyProject);
        expect(artifacts.list()).toHaveLength(2);
        await reopened.unmount();
    });

    it('saves personal Where through the real Account memory writer and retains it on reopen', async () => {
        initializePersonalWhereWriter();
        const project = { machineId: 'saved-machine', directory: '/saved-project', workspaceRefId: 'saved-workspace' };
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await act(async () => { readBodyProps()!.onChangeProjectTarget!(project); });
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.dirty).toBe(true);
        let result: unknown;
        await act(async () => { result = await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {}); });
        expect(result, JSON.stringify(readBodyProps()!.saveStatus)).toMatchObject({ status: 'applied' });
        await vi.waitFor(() => expect(getStorage().getState().authoringMemory.workflowProjectTargetsByDefinitionId[SAVED_TRIGGER_WORKFLOW_ID]).toEqual(project));
        expect(definitionActions.update).not.toHaveBeenCalled();
        await screen.unmount();
        getStorage().getState().applyAuthoringMemory({ recentMachinePaths: [{ machineId: 'recent-machine', path: '/other' }] });
        setEditorMachines([createMachineFixture({ id: 'recent-machine' })]);
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        expect(readBodyProps()!.projectTarget).toEqual(project);
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.dirty).toBe(false);
    });
    it('runs a reopened Workflow in its chosen local Sandbox and returns to the Machine default after clearing it', async () => {
        await prepareRunAdmissionFixture();
        initializePersonalWhereWriter();
        const source = { kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID } as const;
        const provisioner = { pluginId: 'example.sandbox', localId: 'local' };
        const defaultSandbox = { kind: 'sandbox', configuredSandboxId: 'default', lifecycle: 'shared-kept' } as const;
        const chosenSandbox = { kind: 'sandbox', configuredSandboxId: 'development', lifecycle: 'shared-kept',
            provisioner, presetId: 'development-preset' } as const;
        const machine = createMachineFixture({
            id: 'machine-1',
            activeAt: Date.now(),
            metadata: { ...createMachineFixture().metadata!, isolationPolicyV1: {
                configuredSandboxes: {
                    default: { provisioner, presetId: 'default-preset' },
                    development: { provisioner, presetId: chosenSandbox.presetId },
                },
                workKinds: { sessions: { kind: 'directly' }, botsChannels: { kind: 'directly' }, automationsWorkflows: defaultSandbox },
            } },
        });
        setEditorMachines([machine]);
        const project = { machineId: machine.id, directory: '/saved-project', workspaceRefId: 'saved-workspace' };
        getStorage().getState().applyAuthoringMemory({ workflowProjectTargetsByDefinitionId: { [source.definitionId]: project } });
        let screen = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
        const openPlacement = async () => {
            await screen.pressByTestIdAsync('workflow-editor-how-where-toggle');
            await screen.pressByTestIdAsync('agent-input-machine-chip');
        };
        const save = async () => {
            await screen.pressByTestIdAsync('workflow-editor-save');
            await vi.waitFor(() => expect(readBodyProps()?.saveStatus).toMatchObject({ kind: 'saved' }));
        };
        const run = async () => {
            const previousStarts = runStartSpy.mock.calls.length;
            await act(async () => readBodyProps()!.onRunNow!());
            await vi.waitFor(() => expect(runStartSpy).toHaveBeenCalledTimes(previousStarts + 1));
            const target = runStartSpy.mock.lastCall?.[1].externalActionTarget;
            if (target?.kind !== 'machine' || !target.project) throw new Error('Expected the admitted Workflow project');
            expect(target.project).toMatchObject(project);
            return target.project.sessionPlacement;
        };

        await openPlacement();
        await screen.pressByTestIdAsync('workflow-editor-machine-option:sandbox:development');
        await save();
        const saved = getStorage().getState().authoringMemory.workflowProjectTargetsByDefinitionId[source.definitionId];
        expect(saved).toMatchObject({ ...project, sessionPlacement: { kind: 'machine', configuredSandbox: chosenSandbox } });
        await screen.unmount();
        screen = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
        expect(readBodyProps()?.projectTarget).toEqual(saved);
        const sandboxLabel = ` · ${t('homeSettings.choices.sandbox')}`;
        const summary = () => screen.findByTestId('workflow-editor-how-where-summary')?.props.children;
        // This fixture has no readable preset name or bundled Sandbox type.
        expect(summary()).toContain(sandboxLabel);
        expect(summary()).not.toContain(chosenSandbox.presetId);

        expect(await run()).toEqual(saved?.sessionPlacement);

        await openPlacement();
        await screen.pressByTestIdAsync('workflow-editor-machine-option:sandbox-default');
        await save();
        expect(getStorage().getState().authoringMemory.workflowProjectTargetsByDefinitionId[source.definitionId]).toEqual(project);
        expect(summary()).not.toContain(sandboxLabel);
        expect(await run()).toBeUndefined();
    });

    it('reports failed personal memory and saves it on the next Save without a definition write', async () => {
        initializePersonalWhereWriter();
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const project = { machineId: 'saved-machine', directory: '/saved-project' };
        await act(async () => { readBodyProps()!.onChangeProjectTarget!(project); });
        rejectProjectMemoryWrite = true;
        let result: unknown;
        await act(async () => { result = await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {}); });
        await memoryWriteRejected.promise;
        expect(result).toMatchObject({ status: 'refused' });
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'failed' });
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.dirty).toBe(true);
        expect(getStorage().getState().authoringMemory.workflowProjectTargetsByDefinitionId[SAVED_TRIGGER_WORKFLOW_ID]).toBeUndefined();
        rejectProjectMemoryWrite = false;
        await act(async () => { result = await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {}); });
        expect(result, JSON.stringify(readBodyProps()!.saveStatus)).toMatchObject({ status: 'applied' });
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' });
        await vi.waitFor(() => expect(getStorage().getState().authoringMemory.workflowProjectTargetsByDefinitionId[SAVED_TRIGGER_WORKFLOW_ID]).toEqual(project));
        expect(definitionActions.update).not.toHaveBeenCalled();
    });
    it('retains the acknowledged target when clearing personal Where fails, and retries its tombstone', async () => {
        initializePersonalWhereWriter();
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const project = { machineId: 'saved-machine', directory: '/saved-project' };
        await act(async () => { readBodyProps()!.onChangeProjectTarget!(project); });
        await act(async () => { await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {}); });
        await vi.waitFor(() => expect(getStorage().getState().authoringMemory.workflowProjectTargetsByDefinitionId[SAVED_TRIGGER_WORKFLOW_ID]).toEqual(project));
        await act(async () => {
            const snapshot = readBodyProps()!.mountedDraftActions!.getSnapshot()!;
            expect(await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.edit', {
                scope: snapshot.scope, draftId: snapshot.draftId,
                expectedDraftRevision: snapshot.draftRevision, settings: { projectTarget: null },
            })).toMatchObject({ status: 'applied' });
        });
        rejectProjectMemoryWrite = true;
        let result: unknown;
        await act(async () => { result = await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {}); });
        await memoryWriteRejected.promise;
        expect(result).toMatchObject({ status: 'refused' });
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'failed' });
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.dirty).toBe(true);
        expect(getStorage().getState().authoringMemory.workflowProjectTargetsByDefinitionId[SAVED_TRIGGER_WORKFLOW_ID]).toEqual(project);
        rejectProjectMemoryWrite = false;
        await act(async () => { result = await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {}); });
        expect(result).toMatchObject({ status: 'applied' });
        await vi.waitFor(() => expect(getStorage().getState().authoringMemory.workflowProjectTargetsByDefinitionId[SAVED_TRIGGER_WORKFLOW_ID]).toBeUndefined());
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.dirty).toBe(false);
    });
    it('rehydrates a saved Workflow Where from personal memory instead of unrelated recent Session context', async () => {
        const project = { machineId: 'saved-machine', directory: '/saved-project', workspaceRefId: 'saved-workspace' };
        getStorage().setState({ authoringMemory: { ...getStorage().getState().authoringMemory,
            recentMachinePaths: [{ machineId: 'recent-machine', path: '/recent-session' }],
            workflowProjectTargetsByDefinitionId: { [SAVED_TRIGGER_WORKFLOW_ID]: project } } });
        setEditorMachines([createMachineFixture({ id: 'saved-machine' }), createMachineFixture({ id: 'recent-machine' })]);
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await act(async () => {});
        expect(readBodyProps()?.projectTarget).toEqual(project);
        expect(readBodyProps()?.composerScope).toMatchObject({ kind: 'machine', machineId: 'saved-machine', directory: '/saved-project' });
    });
    it.each(['mcp', 'cli'] as const)('a %s Action reaches the real mounted draft through admitted client routing', async (surface) => {
        const boundary = await serveMountedDraftActionHome();
        {
            const [{ createClientActionReverseDispatcher },
                { createActionExecutor }, { listActionSpecs }, { RPC_METHODS, RPC_ERROR_CODES }, { apiSocket },
                { ClientActionReverseRuntime }, { selectRpcTarget }] = await Promise.all([
                import('../../../../../cli/src/session/actions/clientActionReverseDispatch'),
                import('@happier-dev/protocol/actions/actionExecutor'),
                import('@happier-dev/protocol/actions/actionSpecs'), import('@happier-dev/protocol/rpc'),
                import('@/sync/api/session/apiSocket'), import('@/components/appShell/runtime/ClientActionReverseRuntime'),
                import('../../../../../server/sources/app/api/socket/rpc/rpcTargetSelection'),
            ]);
            const { scope } = boundary;
            getStorage().setState({ profile: { ...getStorage().getState().profile!, id: scope.accountId } });
            setEditorMachines([createMachineFixture({ id: 'machine-1', activeAt: Date.now() })]);
            const acquiredMachines = Object.values(getStorage().getState().machines);
            setEditorMachines([]);
            // Full HTTP row arrival publishes the activity answer before reverse-RPC membership reads it.
            getStorage().getState().applyMachines(acquiredMachines, true, {
                sourceServerId: scope.serverId, sourceAccountId: scope.accountId,
            });
            type Handler = Parameters<typeof apiSocket.registerMachineScopedRpcHandler>[2];
            const editorMethods = new Map<string, Handler>();
            // Only the socket registration/delivery boundary is substituted. The real
            // mounted owner, runtime registration and server target selector run below.
            const register = vi.spyOn(apiSocket, 'registerMachineScopedRpcHandler').mockImplementation((_machine, method, handler) => {
                editorMethods.set(method, handler);
                return () => { if (editorMethods.get(method) === handler) editorMethods.delete(method); };
            });
            const screen = await renderRunEditor(<><ClientActionReverseRuntime />
                <WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} /></>);
            const original = readBodyProps()!.draftStore.get();
            const caller = createActionExecutor({ clientActionExecute: createClientActionReverseDispatcher(() => ({
                hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE || editorMethods.has(method),
                callConnectedClientRpc: async (method, request, options) => {
                    const timeout = () => ({ emitWithAck: async () => { throw new Error('Delivery belongs to the socket boundary below'); } });
                    const driver = { id: 'a-driver-tab', data: {}, timeout };
                    const editor = { id: 'z-editor-tab', data: {}, timeout };
                    const selection = selectRpcTarget({ answeringClient: options.answeringClient, targets: [
                        ...(method === RPC_METHODS.UI_ACTION_EXECUTE ? [driver] : []),
                        ...(editorMethods.has(method) ? [editor] : []),
                    ] });
                    // 712af0921c/b0cb31fa4a: a current Home distinguishes an absent answering
                    // client from a Home that does not support this routing contract.
                    if (selection.type === 'ambiguous') return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_AMBIGUOUS };
                    if (selection.type !== 'target') return { ok: false, errorCode: options.answeringClient
                        ? RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE : RPC_ERROR_CODES.METHOD_NOT_AVAILABLE };
                    options.onIssued();
                    return { ok: true, result: selection.target.id === driver.id
                        ? { v: 1, execution: { ok: true, result: { status: 'unavailable' } } }
                        : await editorMethods.get(method)!(request, { signal: options.signal ?? new AbortController().signal }) };
                },
            })) } as unknown as import('@happier-dev/protocol/actions/executor/types').ActionExecutorDeps);
            const context = { surface, authority: 'account_automation' as const,
                actionCaller: { kind: 'session' as const, sessionId: 'session-agent', starterDepth: 0, turnDepth: 0 },
                defaultSessionId: 'session-agent', serverId: scope.serverId };
            const tool = listActionSpecs().find(spec => spec.bindings?.mcpToolName === 'workflow_authoring_draft_get')!;
            const read = await caller.execute(tool.id, { scope, draftId: original.draftId }, context);
            if (!read.ok) throw new Error(read.error);
            const { WorkflowDraftGetResultV1Schema } = await import('@happier-dev/protocol/actions/workflowAuthoringAction');
            const result = WorkflowDraftGetResultV1Schema.parse(read.result);
            if (result.status !== 'available') throw new Error(`Mounted editor is unavailable; methods: ${[...editorMethods.keys()].join(', ')}; fixture: ${JSON.stringify({ machineIds: Object.keys(getStorage().getState().machines), profileScope: getStorage().getState().profileScope, activeHome: getActiveServerSnapshot().serverId, accountId: getStorage().getState().profile?.id })}`);
            const editTool = listActionSpecs().find(spec => spec.bindings?.mcpToolName === 'workflow_authoring_draft_edit')!;
            await act(async () => {
                expect(await caller.execute(editTool.id, { scope, draftId: original.draftId,
                    expectedDraftRevision: result.drafts[0]!.draftRevision,
                    ops: [{ kind: 'set_step_prompt', blockId: original.blocks[0]!.id, text: 'Prepared through the Session MCP route' }] }, context))
                    .toMatchObject({ ok: true, result: { status: 'applied', changedBlockIds: [original.blocks[0]!.id] } });
            });
            expect(readBodyProps()!.draftStore.get().blocks[0]).toMatchObject({ document: { text: 'Prepared through the Session MCP route' } });
            expect(readBodyProps()!.highlightedBlockIds).toEqual([original.blocks[0]!.id]);
            expect(definitionActions.update).not.toHaveBeenCalled();
            expect(runStartSpy).not.toHaveBeenCalled();
            expect(boundary.updates).toEqual([]);
            await act(async () => { readBodyProps()!.history!.undo(); });
            expect(readBodyProps()!.draftStore.get()).toEqual(original);
            expect(await caller.execute(tool.id, { scope: { ...scope, accountId: 'other-account' }, draftId: original.draftId }, context))
                .toEqual({ ok: true, result: { status: 'unavailable' } });
            await act(async () => { screen.update(<><ClientActionReverseRuntime />
                <WorkflowEditorHostScreen source={{ kind: 'new' }} /></>); });
            const replacement = readBodyProps()!.draftStore.get();
            expect(replacement.draftId).not.toBe(original.draftId);
            expect(await caller.execute(tool.id, { scope, draftId: original.draftId }, context))
                .toEqual({ ok: true, result: { status: 'unavailable' } });
            expect(await caller.execute(tool.id, { scope, draftId: replacement.draftId }, context))
                .toMatchObject({ ok: true, result: { status: 'available', drafts: [{ draftId: replacement.draftId }] } });
            await act(async () => { screen.unmount(); });
            expect(await caller.execute(tool.id, { scope, draftId: replacement.draftId }, context))
                .toEqual({ ok: true, result: { status: 'unavailable' } });
            register.mockRestore();
        }
    });
    it('does not load or create an editor when mounted draft Actions have no answering host', async () => {
        const { invokeWorkflowAuthoringAction } = await import('@/sync/ops/actions/workflowAuthoringAction');
        expect(await invokeWorkflowAuthoringAction({ actionId: 'workflow.authoring.draft.get',
            input: { scope: { serverId: 'server-a', accountId: 'account-a' }, draftId: 'not-mounted' },
            context: { serverId: 'server-a', runtimeAccountId: 'account-a' } })).toEqual({ status: 'unavailable' });
        expect(definitionActions.get).not.toHaveBeenCalled();
        expect(definitionActions.create).not.toHaveBeenCalled();
    });
    it.each([
        { edit: { timeoutMs: Number.NaN }, wire: { timeoutMs: null }, field: 'timeoutMs' },
        { edit: { retry: { maxAttempts: Number.NaN } }, wire: { retry: { maxAttempts: null } }, field: 'retry/maxAttempts' },
    ].flatMap(number => ['while editing', 'after remount'].map(when => ({ ...number, when }))))(
        'answers the bound Agent with an unfinished $field $when', async ({ edit, wire, field, when }) => {
            const boundary = await serveMountedDraftActionHome();
            const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
            const { invokeWorkflowAuthoringAction } = await import('@/sync/ops/actions/workflowAuthoringAction');
            const executor = createActionExecutor({ workflowAuthoringAction: invokeWorkflowAuthoringAction } as unknown as import('@happier-dev/protocol/actions/executor/types').ActionExecutorDeps);
            const context = { surface: 'agent' as const, authority: 'account_automation' as const,
                serverId: boundary.scope.serverId, runtimeAccountId: boundary.scope.accountId };
            const source = { kind: 'saved' as const, definitionId: SAVED_TRIGGER_WORKFLOW_ID };
            let screen = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
            try {
                const original = readBodyProps()!.draftStore.get();
                const [first, ...rest] = original.blocks;
                if (first?.kind !== 'step') throw new Error('Expected an Agent step');
                await act(async () => readBodyProps()!.onChange({
                    ...original, blocks: [{ ...first, ...edit }, ...rest],
                }));
                if (when === 'after remount') {
                    await screen.unmount();
                    screen = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
                }
                const result = await executor.execute('workflow.authoring.draft.get',
                    { scope: boundary.scope, draftId: original.draftId }, context);
                expect(result).toMatchObject({ ok: true, result: { status: 'available', drafts: [{
                    definition: { blocks: [expect.objectContaining(wire)] },
                    validationIssues: expect.arrayContaining([expect.objectContaining({ path: '/blocks/0/' + field })]),
                    dirty: true,
                }] } });
            } finally {
                await screen.unmount();
            }
        },
    );

    it('agent draft edits preserve result and workflow input tokens through the real document serializer', async () => {
        const boundary = await serveMountedDraftActionHome();
        const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
        const { invokeWorkflowAuthoringAction } = await import('@/sync/ops/actions/workflowAuthoringAction');
        const { buildWorkflowDefinitionCandidate } = await import('@/sync/domains/workflows/workflowAuthoring');
        const { serializeWorkflowDocumentJsonV1, parseWorkflowDocumentJsonV1 } = await import('@happier-dev/protocol/workflows/workflowDocumentV1');
        const { formatInlineReferenceTokenV1 } = await import('@happier-dev/protocol/runtime/input/inlineReferenceTokenV1');
        const executor = createActionExecutor({ workflowAuthoringAction: invokeWorkflowAuthoringAction } as unknown as import('@happier-dev/protocol/actions/executor/types').ActionExecutorDeps);
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: boundary.scope.serverId, runtimeAccountId: boundary.scope.accountId };
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const original = readBodyProps()!.draftStore.get();
        const address = { scope: boundary.scope, draftId: original.draftId };
        const snapshot = await executor.execute('workflow.authoring.draft.get', address, context);
        if (!snapshot.ok) throw new Error(snapshot.error);
        const revision = (snapshot.result as { drafts: Array<{ draftRevision: number }> }).drafts[0]!.draftRevision;
        const references = ['Analysis', 'Topic'].map((label, index) => {
            const reference = { kind: 'happier.workflowInput', ref: `workflowInput:${index}`, label };
            return { ...reference, token: formatInlineReferenceTokenV1(reference) };
        });
        const step = {
            kind: 'step', id: 'token-review',
            document: { text: `Review ${references[0]!.token} for ${references[1]!.token}`, references, attachments: [] },
            input: [
                { kind: 'result', producer: { blockId: original.blocks[0]!.id, scope: { kind: 'current' } }, path: [] },
                { kind: 'input', name: 'topic' },
            ], result: { kind: 'text' },
        } satisfies import('@happier-dev/protocol/workflows/workflowV1').WorkflowStep;
        await act(async () => {
            const edited = await executor.execute('workflow.authoring.draft.edit', { ...address,
                expectedDraftRevision: revision,
                ops: [
                    { kind: 'set_inputs', inputs: [...original.inputs, { name: 'topic', valueType: 'string', required: true }] },
                    { kind: 'insert_block', list: { kind: 'root' }, afterBlockId: original.blocks[0]!.id, block: step },
                ],
            }, context);
            if (!edited.ok) throw new Error(edited.error);
            expect(edited).toMatchObject({ ok: true, result: { status: 'applied' } });
        });
        const saved = parseWorkflowDocumentJsonV1(serializeWorkflowDocumentJsonV1({ kind: 'happier.workflow', version: 1,
            definition: buildWorkflowDefinitionCandidate(readBodyProps()!.draftStore.get()) }));
        expect(saved.definition.blocks.find(block => block.id === step.id)).toMatchObject(step);
    });
    it('mounted draft Actions edit atomically, tint, refuse stale revisions and share host undo/redo and Save', async () => {
        const boundary = await serveMountedDraftActionHome();
        const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
        const owners = await import('@/sync/ops/actions/workflowAuthoringAction');
        const executor = createActionExecutor({ workflowAuthoringAction: owners.invokeWorkflowAuthoringAction } as unknown as import('@happier-dev/protocol/actions/executor/types').ActionExecutorDeps);
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: boundary.scope.serverId, runtimeAccountId: boundary.scope.accountId };
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const original = readBodyProps()!.draftStore.get();
        const address = { scope: boundary.scope, draftId: original.draftId };
        const get = async () => {
            const result = await executor.execute('workflow.authoring.draft.get', address, context);
            if (!result.ok) throw new Error(result.error);
            return result.result as { status: string; drafts: Array<{ draftRevision: number; dirty: boolean }> };
        };
        const initial = await get();
        expect(initial.status).toBe('available');
        expect(await executor.execute('workflow.authoring.draft.edit', { ...address, draftId: 'another-draft',
            expectedDraftRevision: initial.drafts[0]!.draftRevision,
            ops: [{ kind: 'upsert_role', role: { roleId: 'workflow_reviewer', name: 'Wrong draft', instructions: [], runsAs: { kind: 'session' } } }] }, context))
            .toEqual({ ok: true, result: { status: 'unavailable' } });
        expect(readBodyProps()!.draftStore.get()).toEqual(original);
        expect(await executor.execute('workflow.authoring.draft.get', { scope: address.scope }, context))
            .toMatchObject({ ok: true, result: { status: 'available', drafts: [{ draftId: original.draftId }] } });
        const retireDuplicate = owners.registerMountedWorkflowDraftOwner({ kind: 'workflow',
            getContext: () => ({ scope: address.scope, draft: original, editable: true, whereMachineId: null, candidates: [] }),
            onChange: () => { throw new Error('Ambiguous owner must not receive an edit'); } });
        try {
            expect(await executor.execute('workflow.authoring.draft.get', { scope: address.scope }, context))
                .toEqual({ ok: true, result: { status: 'unavailable' } });
            expect(await executor.execute('workflow.authoring.draft.edit', { ...address,
                expectedDraftRevision: initial.drafts[0]!.draftRevision,
                ops: [{ kind: 'upsert_role', role: { roleId: 'workflow_reviewer', name: 'Must not reach either owner', instructions: [], runsAs: { kind: 'session' } } }] }, context))
                .toEqual({ ok: true, result: { status: 'unavailable' } });
        } finally { retireDuplicate(); }
        await act(async () => {
            expect(await executor.execute('workflow.authoring.draft.edit', { ...address,
                expectedDraftRevision: initial.drafts[0]!.draftRevision, ops: [
                    { kind: 'upsert_role', role: { roleId: 'workflow_reviewer', name: 'Must not be partially applied', instructions: [], runsAs: { kind: 'session' } } },
                    { kind: 'remove_role', roleId: 'missing-role' },
                ] }, context)).toMatchObject({ ok: false, errorCode: 'invalid_target' });
        });
        expect(readBodyProps()!.draftStore.get()).toEqual(original);
        expect((await get()).drafts[0]!.draftRevision).toBe(initial.drafts[0]!.draftRevision);
        const edit = { ...address, expectedDraftRevision: initial.drafts[0]!.draftRevision,
            ops: [{ kind: 'set_step_prompt', blockId: original.blocks[0]!.id, text: 'Agent changed this prompt' },
                { kind: 'upsert_role', role: { roleId: 'workflow_reviewer', name: 'Reviewer', instructions: roleInstructionsFromTextV1('Review changes'), runsAs: { kind: 'session' } } },
                { kind: 'upsert_role', role: { roleId: 'workflow_reviewer', name: 'Security reviewer', instructions: roleInstructionsFromTextV1('Review changes'), runsAs: { kind: 'session' } } },
                { kind: 'rename', name: 'Agent changed the title' }] };
        let applied: unknown;
        await act(async () => { applied = await executor.execute('workflow.authoring.draft.edit', edit, context); });
        expect(applied).toMatchObject({ ok: true, result: { status: 'applied', changedBlockIds: [original.blocks[0]!.id] } });
        expect(readBodyProps()!.draftStore.get().name).toBe('Agent changed the title');
        expect(readBodyProps()!.draftStore.get().roles).toMatchObject([{ roleId: 'workflow_reviewer', name: 'Security reviewer' }]);
        expect(readBodyProps()!.highlightedBlockIds).toEqual([original.blocks[0]!.id]);
        expect((await get()).drafts[0]!.dirty).toBe(true);
        expect(await executor.execute('workflow.authoring.draft.edit', edit, context))
            .toMatchObject({ ok: false, errorCode: 'stale_draft_revision' });
        await act(async () => { await executor.execute('workflow.authoring.draft.undo', address, context); });
        expect(readBodyProps()!.draftStore.get()).toEqual(original);
        await act(async () => { await executor.execute('workflow.authoring.draft.redo', address, context); });
        expect(readBodyProps()!.draftStore.get().name).toBe('Agent changed the title');
        await act(async () => {
            expect(await executor.execute('workflow.authoring.draft.edit', { ...address,
                expectedDraftRevision: (await get()).drafts[0]!.draftRevision,
                ops: [{ kind: 'remove_role', roleId: 'workflow_reviewer' }] }, context))
                .toMatchObject({ ok: true, result: { status: 'applied' } });
        });
        expect(readBodyProps()!.draftStore.get().roles).toEqual([]);
        await act(async () => { await executor.execute('workflow.authoring.draft.undo', address, context); });
        expect(readBodyProps()!.draftStore.get().roles).toMatchObject([{ roleId: 'workflow_reviewer', name: 'Security reviewer' }]);
        const beforeHumanEdit = (await get()).drafts[0]!.draftRevision;
        await act(async () => { readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Person changed the title' }); });
        expect(await executor.execute('workflow.authoring.draft.edit', { ...edit, expectedDraftRevision: beforeHumanEdit }, context))
            .toMatchObject({ ok: false, errorCode: 'stale_draft_revision' });
        expect(boundary.updates).toHaveLength(0);
        const saving = boundary.holdNextUpdate();
        let settled = false;
        let save: Promise<unknown>;
        // Agent edits do not grant child write authority; this Save is person-admitted.
        await act(async () => { save = executor.execute('workflow.authoring.draft.save', address,
            { ...context, surface: 'ui', authority: 'present_user' }).then(result => { settled = true; return result; });
            await saving.issued; });
        expect(settled ? await save! : undefined).toBeUndefined();
        const { decodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
        const { ArtifactBodyEnvelopeV1Schema } = await import('@happier-dev/protocol/artifacts/artifactBinaryV1');
        const { WorkflowDefinitionArtifactBodyV1ReadSchema } = await import('@happier-dev/protocol/workflows/workflowDefinitionV1');
        const submitted = boundary.updates[0]!;
        expect(submitted).toMatchObject({ expectedHeaderVersion: 1, expectedBodyVersion: 1 });
        const envelope = ArtifactBodyEnvelopeV1Schema.parse(decodePlainArtifactStoredContent(submitted.body));
        if (typeof envelope.body !== 'string') throw new Error('Workflow Artifact is not a document');
        const stored = WorkflowDefinitionArtifactBodyV1ReadSchema.parse(JSON.parse(envelope.body));
        expect(stored.definition.blocks[0]).toMatchObject({ document: { text: 'Agent changed this prompt' } });
        expect(stored.definition.roles).toMatchObject([{ roleId: 'workflow_reviewer', name: 'Security reviewer' }]);
        await act(async () => { saving.resolve();
            expect(await save!).toMatchObject({ ok: true, result: { status: 'applied' } }); });
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        expect((await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID })).definition.roles)
            .toMatchObject([{ roleId: 'workflow_reviewer', name: 'Security reviewer' }]);
        expect(boundary.updates).toHaveLength(1);
        expect(runStartSpy).not.toHaveBeenCalled();
        expect(await executor.execute('workflow.authoring.draft.get', { ...address, scope: { ...address.scope, accountId: 'other' } }, context))
            .toMatchObject({ ok: true, result: { status: 'refused', reason: 'workflow_binding_scope_mismatch' } });
        await act(async () => { readBodyProps()!.onChangeProjectTarget!({ machineId: 'machine-a', directory: '/repo' }); });
        expect(await executor.execute('workflow.authoring.draft.get', address, context))
            .toMatchObject({ ok: true, result: { status: 'available', drafts: [{ settings: {
                projectTarget: { machineId: 'machine-a', directory: '/repo' },
            } }] } });
    });

    it('mounted settings edit shares the new unsaved draft, atomic refusal, revision, history and Save', async () => {
        const definition = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        } });
        const boundary = await serveMountedDraftActionHome(definition, false);
        const seed = storeWorkflowDefinitionDraftSeed({ name: 'Review changes', definition });
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const owners = await import('@/sync/ops/actions/workflowAuthoringAction');
        const executor = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: boundary.scope.serverId, runtimeAccountId: boundary.scope.accountId };
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId: seed }} />);
        const address = { scope: boundary.scope, draftId: readBodyProps()!.draftStore.get().draftId };
        const read = async () => {
            const result = await owners.invokeWorkflowAuthoringAction({ actionId: 'workflow.authoring.draft.get', input: address, context });
            if (result.status !== 'available') throw new Error('Mounted draft unavailable');
            return result.drafts[0]!;
        };
        const initial = await read();
        const settings = { description: 'Review the changes in this project',
            projectTarget: { machineId: 'machine-a', directory: '/repo' }, executionTarget: 'detached_run' as const,
            triggers: { rows: [{ identity: { clientId: 'daily-review' }, enabled: true,
                trigger: { kind: 'schedule' as const, enabled: true,
                    schedule: { kind: 'interval' as const, everyMs: 86400000, scheduleExpr: null, timezone: null } } }],
                project: null, inputs: {} },
        };
        await act(async () => {
            expect(await executor.execute('workflow.authoring.draft.edit', { ...address,
                expectedDraftRevision: initial.draftRevision, settings }, context))
                .toMatchObject({ ok: true, result: { status: 'applied' } });
        });
        const changed = await read();
        expect(changed.settings).toEqual(settings);
        expect(changed.dirty).toBe(true);
        expect(changed.draftRevision).toBeGreaterThan(initial.draftRevision);
        await act(async () => {
            expect(await executor.execute('workflow.authoring.draft.edit', { ...address,
                expectedDraftRevision: changed.draftRevision, settings: { description: 'Must stay unchanged' },
                ops: [{ kind: 'remove_block', blockId: 'missing-block' }] }, context))
                .toMatchObject({ ok: false, errorCode: 'unknown_block_id', error: 'unknown_block_id',
                    details: { draftRevision: changed.draftRevision } });
        });
        expect(await read()).toEqual(changed);
        expect(boundary.creates).toHaveLength(0);
        expect(boundary.updates).toHaveLength(0);
        expect(await executor.execute('workflow.authoring.draft.edit', { ...address,
            expectedDraftRevision: initial.draftRevision, settings: { description: 'Stale change' } }, context))
            .toMatchObject({ ok: false, errorCode: 'stale_draft_revision' });
        expect(await read()).toEqual(changed);
        await act(async () => {
            expect(await executor.execute('workflow.authoring.draft.edit', { ...address,
                expectedDraftRevision: changed.draftRevision,
                ops: [{ kind: 'rename', name: 'Must stay unchanged' }], settings: { description: 'Must stay unchanged',
                    triggers: { rows: [{ identity: { clientId: 'unavailable-event' }, trigger: null, enabled: true }], project: null, inputs: {} } } }, context))
                .toMatchObject({ ok: false, errorCode: 'workflow_trigger_restore_requires_setup' });
        });
        expect(await read()).toEqual(changed);
        await act(async () => { await executor.execute('workflow.authoring.draft.undo', address, context); });
        expect((await read()).settings).toEqual(initial.settings);
        await act(async () => { await executor.execute('workflow.authoring.draft.redo', address, context); });
        expect((await read()).settings).toEqual(settings);
        const beforeNoop = await read();
        await act(async () => { expect(await executor.execute('workflow.authoring.draft.edit', { ...address,
            expectedDraftRevision: beforeNoop.draftRevision, settings }, context))
            .toMatchObject({ ok: true, result: { status: 'unchanged', draftRevision: beforeNoop.draftRevision } }); });
        // Removing the unsaved trigger keeps Save at the real Artifact HTTP boundary.
        await act(async () => { await executor.execute('workflow.authoring.draft.edit', { ...address,
            expectedDraftRevision: beforeNoop.draftRevision, settings: { triggers: initial.settings.triggers } }, context); });
        await act(async () => { expect(await executor.execute('workflow.authoring.draft.save', address,
            { ...context, surface: 'ui', authority: 'present_user' }))
            .toEqual({ ok: true, result: { status: 'applied' } }); });
        expect(boundary.creates, JSON.stringify(boundary.requests.map(request => ({ path: request.path, method: request.method })))).toHaveLength(1);
        const { decodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
        const { WorkflowDefinitionArtifactHeaderV1Schema } = await import('@happier-dev/protocol/workflows/workflowDefinitionV1');
        expect(WorkflowDefinitionArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(boundary.creates[0]!.header)).metadata)
            .toMatchObject({ title: 'Review changes', description: settings.description });
        expect(readBodyProps()!.projectTarget).toEqual(settings.projectTarget);
        expect(getStorage().getState().authoringMemory.workflowProjectTargetsByDefinitionId[boundary.creates[0]!.id])
            .toEqual(settings.projectTarget);
        expect(readBodyProps()!.executionTarget).toBe(settings.executionTarget);
        expect(runStartSpy).not.toHaveBeenCalled();
        // Native controls enter the same revision/history owner, including staged description input.
        for (const change of [
            () => readBodyProps()!.onChangeDescription!('Person changed the description'),
            () => readBodyProps()!.onChangeProjectTarget!({ machineId: 'machine-b', directory: '/other' }),
            () => readBodyProps()!.onChangeExecutionTarget!('session'),
            () => {
                const section = readBodyProps()!.triggersSection;
                if (!React.isValidElement<React.ComponentProps<typeof import('../triggers/WorkflowTriggerSection').WorkflowTriggerSection>>(section)) {
                    throw new Error('Missing native trigger editor');
                }
                section.props.onChangeDraft({ adds: [{ clientId: 'daily-review', trigger: settings.triggers.rows[0]!.trigger }], updates: {}, removes: [] });
            },
        ]) {
            const before = await read();
            await act(async () => { change(); });
            expect((await read()).draftRevision).toBeGreaterThan(before.draftRevision);
            expect(await executor.execute('workflow.authoring.draft.edit', { ...address,
                expectedDraftRevision: before.draftRevision, settings: { description: 'Stale native overwrite' } }, context))
                .toMatchObject({ ok: false, errorCode: 'stale_draft_revision' });
            await act(async () => { await executor.execute('workflow.authoring.draft.undo', address, context); });
            expect((await read()).settings).toEqual(before.settings);
        }
        expect(boundary.creates).toHaveLength(1);
        expect(boundary.updates).toHaveLength(0);
        expect(boundary.automationCreates).toHaveLength(0);
    });

    it('settles each Deploy trigger Save after exactly one persisted write', async () => {
        const { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } = await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
        const boundary = await serveMountedDraftActionHome();
        getStorage().getState().applyAuthoringMemory({ workflowProjectTargetsByDefinitionId: {
            [SAVED_TRIGGER_WORKFLOW_ID]: { machineId: 'machine-a', directory: '/repo' },
        } });
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const writes = () => boundary.requests.filter(isAutomationSetWrite);
        const draft = () => readBodyProps()!.mountedDraftActions!.getSnapshot()!;
        const actionIds = [DEPLOYMENT_DEPLOY_ACTION_ID_V1];

        const whens = [
            { kind: 'action', phase: 'after', actionIds,
                filter: { v: 1, all: [{ op: 'eq', field: '/outcome', value: 'failed' }] } },
            { kind: 'action', phase: 'before', actionIds, mode: 'wait',
                subject: { kind: 'environment', serverId: boundary.scope.serverId, environmentId: 'deploy-environment' } },
        ] satisfies import('../triggers/sessionTriggerForm').TriggerWhenValue[];
        for (const [index, when] of whens.entries()) {
            await act(async () => {
                expect(await readBodyProps()!.onAddTriggerWhen!(when)).toBeTruthy();
            });
            expect(draft().dirty).toBe(true);
            await screen.pressByTestIdAsync('workflow-editor-save');
            await vi.waitFor(() => {
                expect(writes()).toHaveLength(index + 1);
                expect(readBodyProps()!.savePending).toBe(false);
            });
            expect(boundary.creates).toHaveLength(0);
            expect(boundary.updates).toHaveLength(0);
            const settled = draft();
            expect(settled.dirty, when.phase).toBe(false);
            expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' });
            expect(settled.settings.triggers.rows).toHaveLength(index + 1);
            expect(settled.settings.triggers.rows[index]).toMatchObject({
                identity: { triggerId: expect.any(String) }, trigger: { ...when, enabled: true },
            });
        }
    });

    it('decoded mounted trigger settings retain Save identity through Undo/Redo without another trigger write', async () => {
        const boundary = await serveMountedDraftActionHome();
        onTestFailed(() => console.info('Decoded trigger Save boundary evidence', JSON.stringify({
            saveStatus: readBodyProps()?.saveStatus,
            savePending: readBodyProps()?.savePending,
            modals: visibleModals().map(modal => ({ type: modal.type, ...('chrome' in modal ? { testID: modal.chrome?.testID } : {}) })),
            creates: boundary.automationCreates,
            requests: boundary.requests.map(({ method, path }) => ({ method, path })),
        })));
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { WorkflowDraftGetResultV1Schema, WorkflowDraftTriggerSnapshotV1Schema } = await import('@happier-dev/protocol/actions/workflowAuthoringAction');
        const executor = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: boundary.scope.serverId, runtimeAccountId: boundary.scope.accountId };
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const address = { scope: boundary.scope, draftId: readBodyProps()!.draftStore.get().draftId };
        const read = async () => {
            const response = await executor.execute('workflow.authoring.draft.get', address, context);
            if (!response.ok) throw new Error(response.error);
            const result = WorkflowDraftGetResultV1Schema.parse(response.result);
            if (result.status !== 'available') throw new Error('Mounted draft unavailable');
            return result.drafts[0]!;
        };
        const initial = await read();
        const decoded = WorkflowDraftTriggerSnapshotV1Schema.parse({ rows: [{ identity: { clientId: 'daily-review' }, enabled: true,
            trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'interval', everyMs: 86400000, scheduleExpr: null, timezone: null } } }],
            project: { machineId: 'machine-a', directory: '/repo' }, inputs: {} });
        await act(async () => {
            expect(await executor.execute('workflow.authoring.draft.edit', { ...address,
                expectedDraftRevision: initial.draftRevision, settings: { triggers: decoded } }, context))
                .toMatchObject({ ok: true, result: { status: 'applied' } });
        });
        const saveFromNativeControl = async () => {
            await saveDirectlyFromUi();
            await vi.waitFor(() => {
                expect(boundary.automationCreates).toHaveLength(1);
                expect(readBodyProps()!.savePending).toBe(false);
            });
        };
        await saveFromNativeControl();
        const acknowledged = await read();
        expect(acknowledged.settings.triggers.rows, JSON.stringify({
            saveStatus: readBodyProps()!.saveStatus,
            creates: boundary.automationCreates,
            requests: boundary.requests.map(request => ({ path: request.path, method: request.method })),
        })).toHaveLength(1);
        const triggerId = acknowledged.settings.triggers.rows[0]!.identity.triggerId;
        expect(triggerId).toBeTruthy();
        expect(acknowledged.dirty).toBe(false);
        await act(async () => {
            expect(await executor.execute('workflow.authoring.draft.undo', address, context))
                .toMatchObject({ ok: true, result: { status: 'applied' } });
        });
        expect((await read()).settings.triggers.rows).toEqual([]);
        await act(async () => {
            expect(await executor.execute('workflow.authoring.draft.redo', address, context))
                .toMatchObject({ ok: true, result: { status: 'applied' } });
        });
        const redone = await read();
        expect(redone.settings.triggers.rows).toMatchObject([{ identity: { clientId: 'daily-review', triggerId } }]);
        expect(redone.dirty).toBe(false);
        await saveFromNativeControl();
        expect((await read()).settings.triggers.rows).toHaveLength(1);
        expect(boundary.requests.filter(isAutomationSetWrite))
            .toHaveLength(1);
    });

    it('native trigger Save honors Settings Ask before persistence and retains the staged edit', async () => {
        const { ActionsSettingsV1Schema} = await import('@happier-dev/protocol/actions/actionSettings');
        const actionsSettingsV1 = ActionsSettingsV1Schema.parse({ v: 1, actions: {
            'workflow.trigger.add': { approvalRequiredSurfaces: ['ui'] },
        } });
        const boundary = await serveMountedDraftActionHome(undefined, true, 'srv_workflow-ask-home', { actionsSettingsV1 });
        await (await import('@/sync/sync')).sync.awaitBootstrapForegroundAcquisition();
        expect(getStorage().getState().settings.actionsSettingsV1, JSON.stringify(getStorage().getState().settingsScope))
            .toMatchObject({ actions: { 'workflow.trigger.add': { approvalRequiredSurfaces: ['ui'] } } });
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const section = readBodyProps()!.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Missing trigger editor');
        const project = { machineId: 'machine-a', directory: '/repo' };
        const trigger = { kind: 'schedule' as const, enabled: true,
            schedule: { kind: 'interval' as const, everyMs: 86400000, scheduleExpr: null, timezone: null } };
        // A mis-bound caller must fail before either confirmation or persistence.
        const { addWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
        await expect(addWorkflowTrigger({ workflow: SAVED_TRIGGER_WORKFLOW_ID, project, trigger }, {
            context: { runtimeAccountId: 'another-account' },
        })).rejects.toMatchObject({ rawCode: 'action_account_scope_changed' });
        expect(boundary.automationCreates).toHaveLength(0);
        expect(readConfirmation()).toBeUndefined();
        await act(async () => {
            readBodyProps()!.onChangeProjectTarget!(project);
            section.props.onChangeDraft(editWorkflowTriggerDraft(section.props.draft, { kind: 'add', clientId: 'ask-trigger', trigger }));
        });
        // Saved Ask-on-UI uses the same native review as a designed confirmation
        // (Actions owner a4a360ea3c); only explicit deferred requests create Artifacts.
        for (const confirmed of [false, true]) {
            await act(async () => { readBodyProps()!.onSave!(); });
            await vi.waitFor(() => expect(readConfirmation(), JSON.stringify(visibleModals().map(modal => ({ type: modal.type, ...('title' in modal ? { title: modal.title } : {}), ...('message' in modal ? { message: modal.message } : {}), ...('chrome' in modal ? { chrome: modal.chrome?.testID } : {}) })))).toBeDefined());
            expect(boundary.creates).toHaveLength(0);
            expect(boundary.automationCreates).toHaveLength(0);
            const staged = readBodyProps()!.mountedDraftActions!.getSnapshot()!;
            expect(staged.settings.triggers.rows).toMatchObject([{ identity: { clientId: 'ask-trigger' }, trigger }]);
            expect(staged.dirty).toBe(true);
            await pressConfirmation(confirmed);
            await vi.waitFor(() => expect(readBodyProps()!.savePending).toBe(false));
            const settled = readBodyProps()!.mountedDraftActions!.getSnapshot()!;
            expect(settled.settings.triggers.rows).toMatchObject([{ identity: { clientId: 'ask-trigger' }, trigger }]);
            expect(settled.dirty).toBe(!confirmed);
            expect(boundary.automationCreates).toHaveLength(confirmed ? 1 : 0);
        }
        expect(boundary.creates).toHaveLength(0);
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.settings.triggers.rows[0]!.identity.triggerId).toBeTruthy();
    });

    it('whole trigger-set deletion still asks and cancellation retains the saved children', async () => {
        await serveMountedDraftActionHome();
        const initial = await addDirectTrigger({ workflow: SAVED_TRIGGER_WORKFLOW_ID,
            project: { machineId: 'machine-a', directory: '/repo' }, trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'interval', everyMs: 86400000, scheduleExpr: null, timezone: null } } });
        await renderScreen(<></>);
        const { removeWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
        for (const confirmed of [false, true]) {
            let pending!: ReturnType<typeof removeWorkflowTrigger>;
            await act(async () => {
                pending = removeWorkflowTrigger({ automationId: initial.set.automationId });
                void pending.catch(() => undefined);
            });
            await vi.waitFor(() => expect(readConfirmation(), JSON.stringify(visibleModals().map(modal => ({ type: modal.type, ...('title' in modal ? { title: modal.title } : {}), ...('message' in modal ? { message: modal.message } : {}), ...('chrome' in modal ? { chrome: modal.chrome?.testID } : {}) })))).toBeDefined());
            expect(getStorage().getState().workflowTriggerSetsById[initial.set.automationId]?.triggers).toHaveLength(1);
            await pressConfirmation(confirmed);
            await act(async () => {
                if (confirmed) await expect(pending).resolves.toMatchObject({ automationId: initial.set.automationId, deleted: true });
                else await expect(pending).rejects.toMatchObject({ rawCode: 'approval_canceled' });
            });
            if (!confirmed) expect(getStorage().getState().workflowTriggerSetsById[initial.set.automationId]?.triggers).toHaveLength(1);
        }
        expect(getStorage().getState().workflowTriggerSetsById[initial.set.automationId]).toBeUndefined();
    });

    it('mounted Agent Save preserves the canonical definition authority refusal and retains its draft', async () => {
        const boundary = await serveMountedDraftActionHome();
        await (await import('@/sync/sync')).sync.awaitBootstrapForegroundAcquisition();
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: boundary.scope.serverId, runtimeAccountId: boundary.scope.accountId,
            callerPermissionMode: 'default', sessionAgentSpawnPolicyV1: { v: 1 as const },
            actionCaller: { kind: 'session' as const, sessionId: 'unavailable-author', starterDepth: 0, turnDepth: 0 },
            defaultSessionId: 'unavailable-author', defaultSessionMachineId: 'machine-a' };
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const snapshot = readBodyProps()!.mountedDraftActions!.getSnapshot()!;
        const address = { scope: boundary.scope, draftId: snapshot.draftId };
        await act(async () => {
            expect(await executor.execute('workflow.authoring.draft.edit', { ...address,
                expectedDraftRevision: snapshot.draftRevision,
                ops: [{ kind: 'set_default', field: 'permissionMode', value: 'yolo' }],
            }, context)).toMatchObject({ ok: true, result: { status: 'applied' } });
        });
        const before = structuredClone(boundary.artifact);
        await act(async () => {
            expect(await executor.execute('workflow.authoring.draft.save', address, context))
                .toMatchObject({ ok: true, result: { status: 'refused', reason: 'definition_exceeds_authority' } });
        });
        expect(boundary.updates).toHaveLength(0);
        expect(boundary.artifact).toEqual(before);
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()).toMatchObject({ dirty: true,
            definition: { defaults: { permissionMode: 'yolo' } } });
    });

    it.each(['trigger', 'definition', 'admitted-trigger'] as const)('mounted Agent Save preserves %s child approval while native Save uses its UI admission', async (scenario) => {
        const child = scenario === 'admitted-trigger' ? 'trigger' : scenario;
        const { ActionsSettingsV1Schema} = await import('@happier-dev/protocol/actions/actionSettings');
        const actionsSettingsV1 = ActionsSettingsV1Schema.parse({ v: 1, actions: {
            'workflow.definition.update': { approvalRequiredSurfaces: ['agent'] },
        } });
        // Serve the policy from its Account HTTP owner. A store-only override
        // races bootstrap, which correctly replaces it with the Home's settings.
        const boundary = await serveMountedDraftActionHome(undefined, true, 'srv_workflow-approval-home', { actionsSettingsV1 });
        await (await import('@/sync/sync')).sync.awaitBootstrapForegroundAcquisition();
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } = await import('@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1');
        const executor = createDefaultActionExecutor(scenario === 'admitted-trigger'
            ? { admittedClientActionId: 'workflow.authoring.draft.save' } : undefined);
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: boundary.scope.serverId, serverIdentityId: 'srv_workflow-approval-home',
            runtimeAccountId: boundary.scope.accountId, expectedAccountId: boundary.scope.accountId,
            callerPermissionMode: 'yolo', sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
            actionCaller: { kind: 'session', sessionId: 'authoring-session', starterDepth: 0, turnDepth: 0 },
            defaultSessionId: 'authoring-session',
            externalActionTarget: { kind: 'machine', machineId: 'machine-a' },
            // Host-admitted start facts are required before durable child approval.
            agentStartContext: { caller: { kind: 'session', sessionId: 'authoring-session', starterDepth: 0, turnDepth: 0 },
                baseline: { machineId: 'machine-a', directory: '/repo' }, roles: {},
                callerPermissionCeiling: 'yolo', ledSubtreeSessionIds: [], workDepthLimit: 4 },
            actionRequestId: 'mounted-parent-save',
            bypassApprovals: true,
            presentUserConfirmation: { actionId: 'workflow.authoring.draft.save' as const } } satisfies ActionExecutorContext;
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const snapshot = readBodyProps()!.mountedDraftActions!.getSnapshot()!;
        const address = { scope: boundary.scope, draftId: snapshot.draftId };
        const triggers = { rows: [{ identity: { clientId: 'daily-review' }, enabled: true,
            trigger: { kind: 'schedule' as const, enabled: true,
                schedule: { kind: 'interval' as const, everyMs: 86400000, scheduleExpr: null, timezone: null } } }],
            project: { machineId: 'machine-a', directory: '/repo' }, inputs: {} };
        await act(async () => { expect(await executor.execute('workflow.authoring.draft.edit', { ...address,
            expectedDraftRevision: snapshot.draftRevision,
            settings: child === 'trigger' ? { triggers } : { description: 'Review this project every day' } }, context))
            .toMatchObject({ ok: true, result: { status: 'applied' } }); });
        const controller = new AbortController();
        let settled = false;
        const saving = executor.execute('workflow.authoring.draft.save', address, { ...context, signal: controller.signal })
            .then(result => { settled = true; return result; });
        try {
            // This Action uses canonical deferred approval custody, not a blocking waiter.
            await act(async () => { await saving; });
            expect(boundary.automationCreates).toHaveLength(0);
            const { decodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
            const { ArtifactBodyEnvelopeV1Schema } = await import('@happier-dev/protocol/artifacts/artifactBinaryV1');
            const { ApprovalRequestSchema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
            expect(boundary.creates, JSON.stringify({ settled, result: settled ? await saving : undefined,
                saveStatus: readBodyProps()!.saveStatus,
                requests: boundary.requests.map(request => ({ path: request.path, method: request.method })),
            })).toHaveLength(1);
            const envelope = ArtifactBodyEnvelopeV1Schema.parse(decodePlainArtifactStoredContent(boundary.creates[0]!.body));
            if (typeof envelope.body !== 'string') throw new Error('Approval Artifact did not contain its request');
            const approval = ApprovalRequestSchema.parse(JSON.parse(envelope.body));
            expect(approval).toMatchObject({
                actionId: child === 'trigger' ? 'workflow.trigger.add' : 'workflow.definition.update', status: 'open',
                executionOriginV1: { surface: 'agent', authority: 'account_automation' } });
            if (approval.v !== 2) throw new Error('Child approval did not retain its execution origin');
            expect(approval.executionOriginV1.requestId).not.toBe(context.actionRequestId);
            expect(settled).toBe(true);
            expect(boundary.updates).toHaveLength(0);
        } finally {
            await act(async () => { controller.abort(); await saving; });
        }
        const result = await saving;
        if (child === 'trigger') {
            expect(result).toMatchObject({ ok: true, result: {
                kind: 'approval_request_created', actionId: 'workflow.trigger.add', artifactId: boundary.creates[0]!.id,
            } });
        } else if (result.ok) {
            expect(result.result).toMatchObject({ status: 'refused' });
        } else {
            expect(result.errorCode).toBeTruthy();
        }
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.settings.triggers.rows).toHaveLength(child === 'trigger' ? 1 : 0);
        // The person-owned Save executes the retained delta through native UI policy.
        await saveDirectlyFromUi();
        await vi.waitFor(() => {
            expect(boundary.automationCreates).toHaveLength(child === 'trigger' ? 1 : 0);
            expect(boundary.updates).toHaveLength(child === 'definition' ? 1 : 0);
            expect(readBodyProps()!.savePending).toBe(false);
        });
        expect(boundary.automationCreates).toHaveLength(child === 'trigger' ? 1 : 0);
        expect(boundary.updates).toHaveLength(child === 'definition' ? 1 : 0);
        expect(boundary.creates).toHaveLength(1);
        expect(readBodyProps()!.savePending).toBe(false);
    });

    it.each(['applied', 'refused'] as const)('mounted Agent Save returns a Session caller’s definition child after a typed outside-child refusal (%s)', async (outcome) => {
        const boundary = await serveMountedDraftActionHome(undefined, true, 'srv_workflow-approval-home');
        await (await import('@/sync/sync')).sync.awaitBootstrapForegroundAcquisition();
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } = await import('@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1');
        const { UiActionChildExecuteRequestV1Schema, buildUiActionDispatchRequestV1 } = await import('@happier-dev/protocol/actions/clientDispatchV1');
        const { createUiClientActionReverseHandler } = await import('@/sync/ops/actions/clientActionReverseDispatch');
        const { executeAdmittedClientActionChildAtMachine } = await import('@/sync/ops/actions/admittedClientActionChild');
        // The daemon's reverse dispatch: it admitted this Session caller and awaits this Save.
        const executor = createDefaultActionExecutor({ admittedClientActionId: 'workflow.authoring.draft.save',
            admittedClientActionParent: { machineId: 'machine-a', requestId: 'mounted-parent-save' } });
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: boundary.scope.serverId, serverIdentityId: 'srv_workflow-approval-home',
            runtimeAccountId: boundary.scope.accountId, expectedAccountId: boundary.scope.accountId,
            callerPermissionMode: 'yolo', sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
            actionCaller: { kind: 'session', sessionId: 'authoring-session', starterDepth: 0, turnDepth: 0 },
            defaultSessionId: 'authoring-session', actionRequestId: 'mounted-parent-save' } satisfies ActionExecutorContext;
        const receive = createUiClientActionReverseHandler({ ...boundary.scope, machineId: 'machine-a', isCurrent: () => true });
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const snapshot = readBodyProps()!.mountedDraftActions!.getSnapshot()!;
        const address = { scope: boundary.scope, draftId: snapshot.draftId };
        await act(async () => { expect(await executor.execute('workflow.authoring.draft.edit', { ...address,
            expectedDraftRevision: snapshot.draftRevision, settings: { description: 'Review this project every day' } }, context))
            .toMatchObject({ ok: true, result: { status: 'applied' } }); });
        admittedParentChildren.calls.length = 0;
        // Replay JQ-R14's exact probe order: outside child first, then the valid
        // mounted Save. A throwing parse previously prevented that Save entirely.
        expect(await executeAdmittedClientActionChildAtMachine({
            parent: { machineId: 'machine-a', requestId: context.actionRequestId },
            serverId: boundary.scope.serverId, accountId: boundary.scope.accountId,
            sessionId: context.defaultSessionId, actionId: 'session.list', input: {},
        })).toEqual({ ok: false, errorCode: 'invalid_action_input', error: 'invalid_action_input' });
        expect(admittedParentChildren.calls).toHaveLength(0);
        admittedParentChildren.outcome = outcome;
        try {
            await act(async () => { expect(await receive(buildUiActionDispatchRequestV1({
                actionId: 'workflow.authoring.draft.save', input: address, context,
            }), { signal: new AbortController().signal })).toMatchObject({
                v: 1, execution: { ok: true, result: outcome === 'applied'
                    ? { status: 'applied' } : { status: 'refused', reason: 'run_access_denied' } },
            }); });
        } finally {
            admittedParentChildren.outcome = 'refused';
        }
        expect(admittedParentChildren.calls).toHaveLength(1);
        expect(admittedParentChildren.calls[0]!.method).toBe(`machine-a:${RPC_METHODS.UI_ACTION_CHILD_EXECUTE}`);
        expect(UiActionChildExecuteRequestV1Schema.parse(admittedParentChildren.calls[0]!.params)).toMatchObject({
            v: 1, parentRequestId: 'mounted-parent-save', sessionId: 'authoring-session', actionId: 'workflow.definition.update' });
        // The App neither writes the definition nor authors the child's approval.
        expect(boundary.updates).toHaveLength(0);
        expect(boundary.creates).toHaveLength(0);
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()).toMatchObject({ dirty: outcome !== 'applied' });
    });

    it('mounted settings preserve a view recipient’s personal target and trigger authority without definition writes', async () => {
        const boundary = await serveMountedDraftActionHome();
        boundary.artifact.access = 'view';
        boundary.artifact.ownerAccountId = 'other-account';
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: boundary.scope.serverId, runtimeAccountId: boundary.scope.accountId };
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        expect(readBodyProps()!.onChangeDescription).toBeUndefined();
        const snapshot = () => readBodyProps()!.mountedDraftActions!.getSnapshot()!;
        const initial = snapshot();
        const address = { scope: boundary.scope, draftId: initial.draftId };
        const settings = { projectTarget: { machineId: 'machine-a', directory: '/repo' }, executionTarget: 'detached_run' as const,
            triggers: { rows: [{ identity: { clientId: 'daily-review' }, enabled: true,
                trigger: { kind: 'schedule' as const, enabled: true,
                    schedule: { kind: 'interval' as const, everyMs: 86400000, scheduleExpr: null, timezone: null } } }],
                project: null, inputs: {} } };
        await act(async () => { expect(await executor.execute('workflow.authoring.draft.edit', { ...address,
            expectedDraftRevision: initial.draftRevision, settings }, context))
            .toMatchObject({ ok: true, result: { status: 'applied' } }); });
        const changed = snapshot();
        expect(changed.settings).toMatchObject(settings);
        for (const mutation of [{ settings: { description: 'Cannot edit the definition metadata' } },
            { ops: [{ kind: 'rename', name: 'Cannot rename' }], settings: { executionTarget: 'session' } }]) {
            expect(await executor.execute('workflow.authoring.draft.edit', { ...address,
                expectedDraftRevision: changed.draftRevision, ...mutation }, context))
                .toMatchObject({ ok: false, errorCode: 'workflow_draft_read_only' });
            expect(snapshot()).toEqual(changed);
        }
        await act(async () => { readBodyProps()!.onChangeProjectTarget!({ machineId: 'machine-b', directory: '/other' }); });
        expect(snapshot().draftRevision).toBeGreaterThan(changed.draftRevision);
        expect(await executor.execute('workflow.authoring.draft.edit', { ...address,
            expectedDraftRevision: changed.draftRevision, settings: { executionTarget: 'session' } }, context))
            .toMatchObject({ ok: false, errorCode: 'stale_draft_revision' });
        expect(boundary.updates).toHaveLength(0);
        expect(boundary.creates).toHaveLength(0);
    });

    it.each([
        ['action', 'blocks'], ['native', 'blocks'], ['native', 'onRunFailure'],
        ['native', 'alwaysAtEnd'], ['native', 'code'],
    ] as const)('retains an order-only schema edit through %s in %s, Undo and Save', async (entry, placement) => {
        const list = placement === 'code' ? 'blocks' : placement;
        const contract = (reverse: boolean) => {
            const field = { type: 'string' as const };
            return { kind: 'json' as const, schema: { type: 'object' as const,
                properties: reverse ? { commits: field, issues: field } : { issues: field, commits: field } } };
        };
        const editableBlock = (reverse: boolean) => placement === 'code'
            ? { kind: 'code' as const, id: 'gather', code: 'return { issues: "none", commits: "none" };', input: [], output: contract(reverse) }
            : { kind: 'step' as const, id: 'gather',
                document: { text: 'Gather changes', references: [], attachments: [] }, input: [], result: contract(reverse) };
        const block = editableBlock(false);
        const reordered = editableBlock(true);
        const definition = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        }, [list]: [block] });
        const boundary = await serveMountedDraftActionHome(definition);
        const source = { kind: 'saved' as const, definitionId: SAVED_TRIGGER_WORKFLOW_ID };
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
        const original = readBodyProps()!.draftStore.get();
        const fieldOrder = () => {
            const current = readBodyProps()!.draftStore.get()[list]?.[0];
            const result = current?.kind === 'code' ? current.output : current?.kind === 'step' ? current.result : undefined;
            if (result?.kind !== 'json') throw new Error('Missing result schema');
            return Object.keys(result.schema.properties ?? {});
        };
        await saveDirectlyFromUi();
        expect(boundary.updates).toHaveLength(0);
        if (entry === 'action') {
            const owner = readBodyProps()!.mountedDraftActions!;
            const before = owner.getSnapshot()!;
            let result: unknown;
            await act(async () => { result = await owner.execute('workflow.authoring.draft.edit', {
                scope: before.scope, draftId: before.draftId, expectedDraftRevision: before.draftRevision,
                ops: [{ kind: 'replace_block', blockId: block.id, block: reordered }],
            }); });
            expect(result).toMatchObject({ status: 'applied' });
        } else {
            // Stage and commit as a native input does; pending history must retain order too.
            await act(async () => { readBodyProps()!.onChange({ ...original, [list]: [reordered] }, 'Reorder fields', false); });
            await act(async () => { readBodyProps()!.onCommitChange?.(); });
        }
        expect(fieldOrder()).toEqual(['commits', 'issues']);
        expect(readBodyProps()!.saveStatus?.kind).toBe('unsaved');
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.dirty).toBe(true);
        expect(readBodyProps()!.history?.undoLabel).not.toBeNull();
        const sameOrderOwner = readBodyProps()!.mountedDraftActions!;
        const beforeNoop = sameOrderOwner.getSnapshot()!;
        const sameOrderContract = { kind: 'json' as const,
            schema: { properties: contract(true).schema.properties, type: 'object' as const } };
        const sameOrderBlock = reordered.kind === 'code'
            ? { ...reordered, output: sameOrderContract } : { ...reordered, result: sameOrderContract };
        let noop: unknown;
        await act(async () => { noop = await sameOrderOwner.execute('workflow.authoring.draft.edit', {
            scope: beforeNoop.scope, draftId: beforeNoop.draftId, expectedDraftRevision: beforeNoop.draftRevision,
            // Reordering schema keywords is semantic-only; declared properties retain their order.
            ops: [{ kind: 'replace_block', blockId: block.id, block: sameOrderBlock }],
        }); });
        expect(noop).toMatchObject({ status: 'unchanged', draftRevision: beforeNoop.draftRevision });
        await act(async () => { readBodyProps()!.history!.undo(); });
        expect(fieldOrder()).toEqual(['issues', 'commits']);
        expect(readBodyProps()!.saveStatus?.kind).toBe('saved');
        await act(async () => { readBodyProps()!.history!.redo(); });
        expect(fieldOrder()).toEqual(['commits', 'issues']);
        expect(readBodyProps()!.saveStatus?.kind).toBe('unsaved');
        await saveDirectlyFromUi();
        expect(boundary.updates, JSON.stringify({ saveStatus: readBodyProps()!.saveStatus,
            requests: boundary.requests.map(({ path, method }) => ({ path, method })) })).toHaveLength(1);
        expect(boundary.artifact.bodyVersion).toBe(2);
        expect(readBodyProps()!.saveStatus?.kind).toBe('saved');
        await screen.unmount();
        const reopened = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
        try {
            expect(fieldOrder()).toEqual(['commits', 'issues']);
            expect(readBodyProps()!.saveStatus?.kind).toBe('saved');
        } finally {
            await reopened.unmount();
        }
    });

    it('mounted saved draft discard applies without confirmation and preserves undo and redo', async () => {
        const boundary = await serveMountedDraftActionHome();
        const { invokeWorkflowAuthoringAction } = await import('@/sync/ops/actions/workflowAuthoringAction');
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const original = readBodyProps()!.draftStore.get();
        const address = { scope: boundary.scope, draftId: original.draftId };
        const context = { serverId: boundary.scope.serverId, runtimeAccountId: boundary.scope.accountId };
        await act(async () => { readBodyProps()!.onChange({ ...original, name: 'Keep my edits' }); });
        let discard: ReturnType<typeof invokeWorkflowAuthoringAction>;
        await act(async () => { discard = invokeWorkflowAuthoringAction({ actionId: 'workflow.authoring.draft.discard', input: address, context }); });
        expect(readConfirmation()).toBeUndefined();
        await act(async () => { expect(await discard!).toMatchObject({ status: 'applied' }); });
        expect(readBodyProps()!.draftStore.get()).toEqual(original);
        await act(async () => { readBodyProps()!.history!.undo(); });
        expect(readBodyProps()!.draftStore.get().name).toBe('Keep my edits');
        await act(async () => { readBodyProps()!.history!.redo(); });
        expect(readBodyProps()!.draftStore.get()).toEqual(original);
    });
    it.each(['route', 'import'] as const)('mounted unsaved draft discard cannot confirm against a replacement source (%s)', async (replacement) => {
        const boundary = await serveMountedDraftActionHome();
        const { invokeWorkflowAuthoringAction } = await import('@/sync/ops/actions/workflowAuthoringAction');
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        await act(async () => { readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Source A edits' }); });
        const address = { scope: boundary.scope, draftId: readBodyProps()!.draftStore.get().draftId };
        const picked = replacement === 'import' ? createDeferred<string | null>() : null;
        if (picked) {
            workflowDocumentPicker.pick.mockReturnValueOnce(picked.promise);
            await act(async () => { readBodyProps()!.onImportJson?.(); });
        }
        let discard: ReturnType<typeof invokeWorkflowAuthoringAction>;
        await act(async () => { discard = invokeWorkflowAuthoringAction({ actionId: 'workflow.authoring.draft.discard', input: address,
            context: { serverId: boundary.scope.serverId, runtimeAccountId: boundary.scope.accountId } }); });
        expect(visibleModals().filter(modal => modal.type === 'alert')).toHaveLength(1);
        const confirmOldDraft = () => pressAlertButton('destructive');
        if (picked) {
            await act(async () => { picked.resolve(JSON.stringify({ kind: 'happier.workflow', version: 1,
                definition: createWorkflowDefinitionFixture({ defaults: {
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                } }) })); });
            await waitForHomeGovernance(() => expect(readConfirmation()?.type).toBe('confirm'));
            await pressConfirmation(true);
            expect(readBodyProps()!.draftStore.get().draftId).not.toBe(address.draftId);
        } else {
            await screen.update(<WorkflowEditorHostScreen source={{ kind: 'new', builtinId: 'builtin:plan-with-a-panel' }} />);
            await act(async () => { readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Source B edits must remain' }); });
        }
        const replacementDraft = readBodyProps()!.draftStore.get();
        const replacementAddress = { scope: boundary.scope, draftId: replacementDraft.draftId };
        const context = { serverId: boundary.scope.serverId, runtimeAccountId: boundary.scope.accountId };
        const replacementSnapshot = await invokeWorkflowAuthoringAction({ actionId: 'workflow.authoring.draft.get',
            input: replacementAddress, context });
        await act(async () => { await confirmOldDraft();
            expect(await discard!).toMatchObject({ status: 'refused' }); });
        expect(readBodyProps()!.draftStore.get()).toEqual(replacementDraft);
        expect(await invokeWorkflowAuthoringAction({ actionId: 'workflow.authoring.draft.get',
            input: replacementAddress, context })).toEqual(replacementSnapshot);
        expect(routerSpy.replace).not.toHaveBeenCalled();
    });
    it('mounted draft Actions read an incomplete group as a draft with validation issues', async () => {
        const boundary = await serveMountedDraftActionHome();
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const owners = await import('@/sync/ops/actions/workflowAuthoringAction');
        const executor = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: boundary.scope.serverId, runtimeAccountId: boundary.scope.accountId };
        await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const address = { scope: boundary.scope, draftId: readBodyProps()!.draftStore.get().draftId };
        const initial = await owners.invokeWorkflowAuthoringAction({ actionId: 'workflow.authoring.draft.get', input: address, context });
        if (initial.status !== 'available') throw new Error('Mounted draft unavailable');
        await act(async () => { expect(await executor.execute('workflow.authoring.draft.edit', { ...address,
            expectedDraftRevision: initial.drafts[0]!.draftRevision, settings: { description: 'Incomplete but undoable draft' }, ops: [
                { kind: 'insert_block', list: { kind: 'root' }, block: { kind: 'loop', id: 'group',
                    repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [{ kind: 'step', id: 'group-child',
                        document: { text: 'Remove this child', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] } },
                { kind: 'remove_block', blockId: 'group-child' },
            ] }, context)).toMatchObject({ ok: true, result: { status: 'applied' } }); });
        expect(await executor.execute('workflow.authoring.draft.get', address, context)).toMatchObject({ ok: true,
            result: { status: 'available', drafts: [{ dirty: true, definition: { blocks: expect.arrayContaining([
                expect.objectContaining({ kind: 'loop', id: 'group', body: [] }),
            ]) }, settings: { description: 'Incomplete but undoable draft' },
            validationIssues: expect.arrayContaining([expect.objectContaining({ severity: 'error' })]) }] } });
        await act(async () => { expect(await executor.execute('workflow.authoring.draft.save', address, context))
            .toMatchObject({ ok: true, result: { status: 'refused', reason: 'invalid_workflow' } }); });
        expect(boundary.updates).toHaveLength(0);
    });
    it.each([false, true])('delivers Delete from the real editor overflow after it closes (phone=%s, R17a)', async phone => {
        const deletion = createDeferred<{ definitionId: string; deleted: true }>();
        definitionActions.delete.mockImplementationOnce(() => deletion.promise);
        const screen = await renderRunEditor(<DestinationInstanceHost tabId="delete-editor"
            ref={{ kind: 'workflows', params: { workspacePathname: `/workflows/${SAVED_TRIGGER_WORKFLOW_ID}` } }}
            pathname={`/workflows/${SAVED_TRIGGER_WORKFLOW_ID}`} focused visible phone={phone}
            navigation={{ push: routerSpy.push, replace: routerSpy.replace, back: routerSpy.back, canGoBack: routerSpy.canGoBack }}>
            <WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />
        </DestinationInstanceHost>);
        await screen.pressByTestIdAsync('workflow-editor-menu.trigger');
        await settlePopoverLayout(screen);
        await vi.waitFor(async () => {
            await settlePopoverLayout(screen);
            const portal = screen.root.findAll(node => typeof node.type === 'string'
                && typeof node.props.nativeID === 'string' && node.props.nativeID.startsWith('popover-'))[0];
            expect(portal).toBeDefined();
            expect(flattenTestStyle(portal!.props.style).opacity).toBe(1);
        });
        await screen.pressByTestIdAsync('workflow-editor-menu-delete');
        await vi.waitFor(() => expect(visibleConfirmations()).toHaveLength(1));
        expect(screen.findHostByTestId('workflow-editor-menu-delete')).toBeNull();
        expect(screen.findHostByTestId('actions.confirmation-review.decision-approve')).not.toBeNull();
        expect(definitionActions.delete).not.toHaveBeenCalled();
        await pressConfirmation(true);
        await vi.waitFor(() => expect(definitionActions.delete).toHaveBeenCalledOnce());
        expect(screen.findHostByTestId('workflow-editor-deleting')).not.toBeNull();
        expect(routerSpy.replace).not.toHaveBeenCalled();
        await act(async () => { deletion.resolve({ definitionId: SAVED_TRIGGER_WORKFLOW_ID, deleted: true }); await deletion.promise; });
        expect(routerSpy.replace).toHaveBeenCalledWith('/workflows');
        await screen.unmount();
    });
    it.each([false, true])('keeps the dirty draft when Delete is cancelled or fails (confirmed=%s)', async confirmed => {
        let retainedAutomationId: string | undefined;
        if (!confirmed) {
            await serveMountedDraftActionHome();
            const initial = await addDirectTrigger({ workflow: SAVED_TRIGGER_WORKFLOW_ID,
                project: { machineId: 'machine-a', directory: '/repo' }, trigger: { kind: 'schedule', enabled: true,
                    schedule: { kind: 'interval', everyMs: 86400000, scheduleExpr: null, timezone: null } } });
            retainedAutomationId = initial.set.automationId;
        }
        definitionActions.delete.mockRejectedValueOnce(new Error('Deletion failed'));
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Keep this rename' }));
        await act(async () => { void readBodyProps()!.menuActions?.find(action => action.id === 'delete')?.onSelect(); });
        await pressConfirmation(confirmed);
        expect(getActiveUnsavedChangesGuard()?.ignoreRef?.current).not.toBe(true);
        expect(getActiveUnsavedChangesGuard()?.isDirtyRef.current).toBe(true);
        expect(readBodyProps()!.draftStore.get().name).toBe('Keep this rename');
        expect(routerSpy.replace).not.toHaveBeenCalled();
        if (confirmed) {
            expect(readAlert()).toMatchObject({ title: 'workflows.page.deleteFailedTitle', message: 'workflows.readState.storageBody' });
        }
        else {
            expect(definitionActions.delete).not.toHaveBeenCalled();
            const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
            const { listWorkflowTriggerSets } = await import('@/sync/domains/workflows/workflowTriggerActions');
            expect((await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID })).definitionId)
                .toBe(SAVED_TRIGGER_WORKFLOW_ID);
            expect(await listWorkflowTriggerSets({ workflow: SAVED_TRIGGER_WORKFLOW_ID })).toMatchObject([
                { automationId: retainedAutomationId, enabled: true, triggers: [{ kind: 'schedule', enabled: true }] },
            ]);
        }
        await screen.unmount();
    });
    it('retires dirty edits after confirmed Delete before the router asks its departure guard', async () => {
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Unsaved rename' }));
        const destinations: string[] = [];
        routerSpy.replace.mockImplementation(href => runGuardedNavigation(() => { destinations.push(String(href)); }));
        await act(async () => { void readBodyProps()!.menuActions?.find(action => action.id === 'delete')?.onSelect(); });
        expect(visibleConfirmations()).toHaveLength(1);
        await pressConfirmation(true);
        expect(definitionActions.delete).toHaveBeenCalledOnce();
        expect(readAlert()).toBeUndefined();
        expect(destinations).toEqual(['/workflows']);
        await screen.unmount();
    });
    it('does not persist an empty required Action value and saves once the same draft has real text', async () => {
        const definition = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        }, blocks: [{ kind: 'action', id: 'notify', actionId: 'notifications.notify_me',
            input: { message: { kind: 'literal', value: '' } } }] });
        definitionActions.create.mockImplementation(async request => ({ definitionId: SAVED_TRIGGER_WORKFLOW_ID,
            definition: WorkflowDefinitionV1Schema.parse(request.definition), metadata: request.metadata, access: 'owner',
            revision: { headerVersion: 1, bodyVersion: 1 } }));
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        const draft = readBodyProps()!.draftStore.get();
        const { draft: withoutPlaceholder } = removeWorkflowBlock(draft, draft.blocks[0]!.id);
        await act(async () => readBodyProps()!.onChange({
            ...withoutPlaceholder, name: 'Notify on completion', defaults: definition.defaults, blocks: definition.blocks,
        }));
        await act(async () => readBodyProps()!.onSave?.());
        expect(definitionActions.create).not.toHaveBeenCalled();
        expect(readBodyProps()!.saveStatus?.kind).not.toBe('saved');
        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), blocks: [{ kind: 'action', id: 'notify', actionId: 'notifications.notify_me',
            input: { message: { kind: 'literal', value: 'Done' } } }] }));
        await saveDirectlyFromUi();
        expect(definitionActions.create).toHaveBeenCalledOnce();
        expect(readBodyProps()!.saveStatus?.kind).toBe('saved');
        await screen.unmount();
    });
    it.each(['blank', 'seed', 'saved'] as const)('clears discarded edits before a retained workspace tab is revisited (%s, DESIGN-11 N57)', async kind => {
        const source: React.ComponentProps<typeof WorkflowEditorHostScreen>['source'] = kind === 'saved'
            ? { kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }
            : { kind: 'new', ...(kind === 'seed' ? { definitionDraftSeedId: storeWorkflowDefinitionDraftSeed({
                name: 'Copied workflow', description: 'Original description', definition: createWorkflowDefinitionFixture(),
            }) } : {}) };
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
        const baseline = readBodyProps()!.draftStore.get();
        const baselineDescription = readBodyProps()!.description;
        const readTriggers = () => {
            const section = readBodyProps()!.triggersSection;
            if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Expected trigger editor');
            return section.props;
        };
        const trigger = { kind: 'schedule', enabled: true,
            schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } } as const;
        await act(async () => readTriggers().onChangeDraft(editWorkflowTriggerDraft(readTriggers().draft,
            { kind: 'add', clientId: 'discarded-schedule', trigger })));
        await act(async () => readBodyProps()!.onChange({ ...baseline, name: 'Discard this retained draft' }));
        await act(async () => readBodyProps()!.onChangeDescription?.('Discard this description'));
        let left = false;
        await act(async () => { void runGuardedNavigation(() => { left = true; }); });
        expect(left).toBe(false);
        await pressAlertButton('destructive');
        expect(left).toBe(true);
        expect(readBodyProps()!.draftStore.get()).toEqual(baseline);
        expect(readBodyProps()!.description).toBe(baselineDescription);
        expect(readBodyProps()!.saveStatus?.kind).toBe(kind === 'saved' ? 'saved' : kind === 'seed' ? 'unsaved' : 'notSaved');
        expect(readBodyProps()!.history?.undoLabel).toBeNull();
        expect(readBodyProps()!.history?.redoLabel).toBeNull();
        expect(readTriggers().draft.adds).toHaveLength(0);
        expect(getActiveUnsavedChangesGuard()?.isDirtyRef.current).toBe(false);
        expect(definitionActions.create).not.toHaveBeenCalled();
        expect(definitionActions.update).not.toHaveBeenCalled();
        expect(editorAutomations.creates).toHaveLength(0);
        await screen.unmount();
    });
    it.each(['blank', 'starter with a schedule', 'starter with an event', 'draft with a schedule'] as const)(
        'asks about unsaved changes only after the first edit (%s)', async kind => {
        const schedule = { kind: 'schedule', enabled: true,
            schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } } as const;
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new',
            ...(kind === 'starter with a schedule' ? { exampleKey: 'restore-drill' }
                : kind === 'starter with an event' ? { exampleKey: 'investigate-new-sentry-issue' }
                : kind === 'draft with a schedule' ? { definitionDraftSeedId: storeWorkflowDefinitionDraftSeed({
                    name: 'Prepared by an Agent', definition: createWorkflowDefinitionFixture(), trigger: schedule }) } : {}) }} />);
        const readTriggers = () => {
            const section = readBodyProps()!.triggersSection;
            if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Expected trigger editor');
            return section.props;
        };
        const asks = () => getActiveUnsavedChangesGuard()?.isDirtyRef.current ?? false;
        const started = { adds: readTriggers().draft.adds, pending: readTriggers().incomplete!.state.pending };
        expect(started.adds).toHaveLength(kind.endsWith('schedule') ? 1 : 0);
        expect(started.pending).toHaveLength(kind === 'starter with an event' ? 1 : 0);
        expect(asks()).toBe(false);

        // Taking away the trigger it came with, or adding one, is an edit.
        await act(async () => {
            if (started.pending.length > 0) readTriggers().incomplete!.onChange(() => ({ pending: [], edits: {} }));
            else readTriggers().onChangeDraft(editWorkflowTriggerDraft(readTriggers().draft, started.adds.length > 0
                ? { kind: 'discardAdd', clientId: started.adds[0]!.clientId } : { kind: 'add', clientId: 'own-schedule', trigger: schedule }));
        });
        expect(asks()).toBe(true);

        // Leaving without the edits brings back what it opened with, and that asks nothing again.
        let left = false;
        await act(async () => { void runGuardedNavigation(() => { left = true; }); });
        expect(left).toBe(false);
        await pressAlertButton('destructive');
        expect(left).toBe(true);
        expect(readTriggers().draft.adds).toEqual(started.adds);
        expect(readTriggers().incomplete!.state.pending).toEqual(started.pending);
        expect(asks()).toBe(false);
        await screen.unmount();
    });
    it('still asks about triggers a person typed before opening the full editor', async () => {
        const draft = createWorkflowEditorDraft({ draftId: 'typed-draft' });
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new',
            definitionDraftSeedId: storeWorkflowDefinitionDraftSeed({ name: 'Typed', draft,
                incompleteTriggers: { pending: [{ clientId: 'typed', when: { kind: 'schedule', schedule: null, expression: '', timezone: null } }], edits: {} } }) }} />);
        expect(getActiveUnsavedChangesGuard()?.isDirtyRef.current).toBe(true);
        await screen.unmount();
    });

    it.each([
        { kind: 'new' as const, definitionDraftSeedId: 'lost-on-reload' },
        { kind: 'new' as const, newSessionDraftSeedId: 'lost-on-reload' },
        { kind: 'new' as const, triggerWorkflowSeedId: 'lost-on-reload' },
        { kind: 'new' as const, reviewedRunSeedId: 'lost-on-reload' },
        { kind: 'saved' as const, definitionId: SAVED_TRIGGER_WORKFLOW_ID, agentRevisionSeedId: 'lost-on-reload' },
    ])('explains a $kind seed lost on reload without claiming an Account change (DESIGN-11 N56)', async source => {
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
        expect(screen.findHostByTestId('workflow-editor-account-changed')).toBeNull();
        expect(screen.findHostByTestId('workflow-editor-draft-unavailable')).not.toBeNull();
        expect(screen.findAllByType(WorkflowEditorBody)).toHaveLength(0);
        await screen.unmount();
    });

    it.each(['edited', 'untouched'] as const)('reloads an %s Workflow opened by its address', async scenario => {
        const scope = { serverId: editorAccount!.home.id, accountId: 'account-a' };
        const layoutKey = workspaceLayoutScopeKey({ ...scope, windowId: 'main' });
        const saved = createWorkspaceState({ id: 'saved-workflows', target: { kind: 'workflows', params: {} },
            pinned: true, preview: false });
        const savedLayout = serializeWorkspaceLayout(saved);
        const expectedShared = projectWorkspaceSharedTabs(saved);
        const previousLayout = workspaceLayoutsState.readStrict(layoutKey);
        workspaceLayoutsState.remove(layoutKey);
        if (scenario === 'untouched') workspaceLayoutsState.set(layoutKey, savedLayout);

        const address = '/workflows/new';
        nativeRouteBoundary.pathname = address;
        const location = new URL(address, 'https://happier.invalid');
        const browserEvents = new EventTarget();
        let historyState: unknown = { id: 'initial' };
        const updateHistory = (state: unknown, _title: string, href?: string | URL | null) => {
            historyState = state;
            if (href != null) location.href = new URL(href, location).href;
        };
        const restoreBrowserGlobals = withPopoverWebGlobals({ window: {
            ...globalThis.window, location, sessionStorage: { getItem: () => 'main' },
            history: { get state() { return historyState; }, replaceState: updateHistory, pushState: updateHistory },
            addEventListener: browserEvents.addEventListener.bind(browserEvents),
            removeEventListener: browserEvents.removeEventListener.bind(browserEvents),
            dispatchEvent: browserEvents.dispatchEvent.bind(browserEvents),
        } });
        getStorage().setState({ isDataReady: true, settings: { ...settingsDefaults, experiments: true,
            featureToggles: { ...settingsDefaults.featureToggles, automations: true } } });
        primeServerFeaturesSnapshot({ serverId: scope.serverId, snapshot: { status: 'ready',
            features: createRootLayoutFeaturesResponse() } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: true, friends: false } });
        let owner: WorkspaceNavigationContextValue;
        const activeTab = () => {
            const state = owner.state;
            return state.tabs[state.groups[state.focusedGroupId].activeTabId]!;
        };
        const mount = () => renderScreen(<WorkspaceProvider enabled catalog={catalog}>{navigation => {
            owner = navigation;
            const tab = activeTab();
            if (!navigation.active || tab.target.params.workspacePathname !== address) return null;
            return <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname={location.pathname} focused visible
                navigation={navigation.navigationForTab(tab.id)}>
                <NewWorkflowRoute />
            </DestinationInstanceHost>;
        }}</WorkspaceProvider>);
        try {
            const initial = await mount();
            await vi.waitFor(() => expect(readBodyProps()).not.toBeNull());
            expect(activeTab().preview).toBe(true);
            const firstTabId = activeTab().id;
            const sharedBefore = projectWorkspaceSharedTabs(owner!.state);
            if (scenario === 'edited') {
                const editor = readBodyProps()!;
                await act(async () => editor.onChange({ ...editor.draftStore.get(), name: 'Recover this Workflow' }));
                expect(getPersistenceStorage().getAllKeys().filter(key => key.startsWith(WORKFLOW_DEVICE_DRAFT_PREFIX)))
                    .toEqual([expect.stringContaining(firstTabId)]);
                expect(projectWorkspaceSharedTabs(owner!.state)).toEqual(sharedBefore);
            } else {
                expect(sharedBefore).toEqual(expectedShared);
                expect(workspaceLayoutsState.readStrict(layoutKey)).toEqual(savedLayout);
            }
            await initial.unmount();

            // The browser keeps the address and history state across reload.
            const reloaded = await mount();
            await vi.waitFor(() => expect(readBodyProps()).not.toBeNull());
            if (scenario === 'edited') {
                expect(activeTab().id).toBe(firstTabId);
                expect(readBodyProps()!.draftStore.get().name).toBe('Recover this Workflow');
            } else {
                expect(workspaceLayoutsState.readStrict(layoutKey)).toEqual(savedLayout);
            }
            expect(projectWorkspaceSharedTabs(owner!.state)).toEqual(sharedBefore);
            await reloaded.unmount();
        } finally {
            restoreBrowserGlobals();
            if (previousLayout === undefined) workspaceLayoutsState.remove(layoutKey);
            else workspaceLayoutsState.set(layoutKey, previousLayout);
        }
    });

    it.each(['Previous', 'browser Back', 'menu Discard'] as const)('keeps a dirty new draft on %s and pops its workflow origin after discard', async exit => {
        // Browser history and its event delivery are the system boundary. The
        // mounted Host, shell control, workspace router and draft decision are real.
        const entries: Array<{ state: unknown; href: string }> = [{ state: { id: 'initial' }, href: '/workflows/builtin:plan-with-a-panel' }];
        let position = 0;
        const browserEvents = new EventTarget();
        const readLocation = () => {
            const { href, origin, pathname, search, hash } = new URL(entries[position]!.href, 'https://happier.invalid');
            return { href, origin, pathname, search, hash };
        };
        const location = readLocation();
        const updateLocation = () => { Object.assign(location, readLocation()); };
        const browser = {
            get state() { return entries[position]!.state; },
            pushState(state: unknown, _title: string, href?: string | URL | null) {
                const nextHref = href == null ? entries[position]!.href : String(href);
                entries.splice(position + 1); entries.push({ state, href: nextHref }); position++; updateLocation();
            },
            replaceState(state: unknown, _title: string, href?: string | URL | null) {
                entries[position] = { state, href: href == null ? entries[position]!.href : String(href) }; updateLocation();
            },
            go(delta: number) {
                if (!entries[position + delta]) return;
                position += delta; updateLocation();
                browserEvents.dispatchEvent(Object.assign(new Event('popstate'), { state: browser.state }));
            },
        };
        const previousWindow = globalThis.window;
        const restoreBrowserGlobals = withPopoverWebGlobals({ window: {
            ...previousWindow, location, history: browser, sessionStorage: { getItem: () => 'main' },
            addEventListener: browserEvents.addEventListener.bind(browserEvents),
            removeEventListener: browserEvents.removeEventListener.bind(browserEvents),
            dispatchEvent: browserEvents.dispatchEvent.bind(browserEvents),
        } });
        getStorage().setState({ isDataReady: true });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: true, friends: false } });
        let navigation: WorkspaceNavigationContextValue | undefined;
        try {
            const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>{owner => {
                navigation = owner;
                const state = owner.state;
                const tab = state.tabs[state.groups[state.focusedGroupId].activeTabId]!;
                return <><AppShellTitleStrip columnVisible columnToggleAvailable onToggleColumn={() => {}} navigation={owner} />
                    <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname={location.pathname} focused visible navigation={owner.navigationForTab(tab.id)}>
                        {location.pathname === '/workflows/new'
                            ? <WorkflowEditorHostScreen source={{ kind: 'new', builtinId: 'builtin:plan-with-a-panel' }} /> : null}
                    </DestinationInstanceHost></>;
            }}</WorkspaceProvider>);
            await act(async () => { navigation!.openHref('/workflows/new'); });
            const draft = readBodyProps()!.draftStore.get();
            await act(async () => readBodyProps()!.onChange({ ...draft, name: 'Do not lose this' }));
            let menuDiscard: Promise<unknown> | undefined;
            const leave = async () => {
                if (exit === 'Previous') await screen.pressByTestIdAsync('app-shell-back');
                else if (exit === 'menu Discard') await act(async () => {
                    menuDiscard = Promise.resolve(readBodyProps()!.menuActions?.find(action => action.id === 'discard')?.onSelect());
                });
                else await act(async () => browser.go(-1));
            };
            await leave();
            expect(visibleModals().filter(modal => modal.type === 'alert')).toHaveLength(1);
            expect(location.pathname).toBe('/workflows/new');
            await pressAlertButton('cancel');
            await menuDiscard;
            expect(readBodyProps()!.draftStore.get().name).toBe('Do not lose this');
            await leave();
            await pressAlertButton('destructive');
            await menuDiscard;
            expect(decodeURIComponent(location.pathname)).toBe('/workflows/builtin:plan-with-a-panel');
            expect(entries.filter(entry => decodeURIComponent(entry.href) === '/workflows/builtin:plan-with-a-panel')).toHaveLength(1);
            expect(position).toBe(0);
            expect(definitionActions.create).not.toHaveBeenCalled();
            await screen.unmount();
        } finally { restoreBrowserGlobals(); }
    });
    it('promotes a native create URL to the saved URL without replacing its mounted draft or undo history', async () => {
        // Credentials and saved Homes use different device SDK storage on iOS.
        // Retire the web fixture before restoring the real native connection.
        await editorAccount?.dispose();
        nativeRouteBoundary.platform = 'ios';
        editorAccount = await restoreServerAccountForTest({ serverUrl: 'https://server-a', accountId: 'account-a',
            credentials: editorCredentials, request: editorHomeRequest });
        switchEditorAccountScope({ serverId: editorAccount.home.id, accountId: 'account-a' });
        // Published Expo CJS bypasses Vitest's native SDK aliases. Execute its
        // real URL projector with only the native SDK boundary supplied, as the
        // canonical destinationRoute suite does for Expo's declaration parser.
        const require = createRequire(import.meta.url);
        const loadSdk = (specifier: string, boundary: Readonly<Record<string, unknown>>) => {
            const path = require.resolve(specifier);
            const sdkRequire = createRequire(path);
            const exports: Record<string, unknown> = {};
            const compiled = transformSync(readFileSync(path, 'utf8'), { loader: 'jsx', jsxFactory: 'react_1.default.createElement' });
            new Function('require', 'exports', compiled.code)(
                (id: string) => id === 'react' ? React : id in boundary ? boundary[id] : sdkRequire(id), exports);
            return exports;
        };
        const forks = loadSdk('expo-router/build/fork/getPathFromState-forks', {
            '../react-navigation/native': await import('expo-router/build/react-navigation/native/index'),
        });
        const routeInfo = loadSdk('expo-router/build/global-state/getRouteInfoFromState', { '../fork/getPathFromState-forks': forks });
        // Evaluating installed JavaScript is a genuinely untyped SDK boundary.
        const getRouteInfoFromState = routeInfo.getRouteInfoFromState as typeof import('expo-router/build/global-state/getRouteInfoFromState').getRouteInfoFromState;
        const serverId = getActiveServerSnapshot().serverId;
        getStorage().setState({ settings: { ...settingsDefaults, experiments: true,
            featureToggles: { ...settingsDefaults.featureToggles, automations: true } } });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse() } });
        const routeName = (key: string) => workspaceRouteFiles[key]!.replace('./(app)/', '').replace(/\.tsx$/, '');
        const createName = routeName('workflows/new');
        const savedName = routeName('workflows/[id]');
        // React Navigation is an SDK boundary. Its real reducer, not an invented
        // key-preserving mock, decides whether the screen survives navigation.
        const native = StackRouter({ initialRouteName: createName });
        const options = { routeNames: [...new Set([createName, savedName])],
            routeParamList: { [createName]: { id: 'new' } }, routeGetIdList: {} };
        const { createInitialState } = await import('expo-router/build/react-navigation/core/createInitialState');
        const { isActionHandled } = await import('expo-router/build/react-navigation/routers/index');
        const bareState = createInitialState<StackNavigationState<ParamListBase>>({ routeNames: options.routeNames, initialRouteName: createName, parentChain: '' });
        // The state owner leaves params to its caller; the opened URL supplies them here.
        const initialState = { ...bareState, routes: bareState.routes.map(route => ({ ...route, params: options.routeParamList[route.name] })) };
        let currentState = initialState;
        const nativeSdk = await import('expo-router/build/react-navigation/native/index');
        const qualified = loadSdk('expo-router/build/useScreens', {
            './react-navigation/native': { ...nativeSdk, useStateForPath: () => currentState },
            './Route': loadSdk('expo-router/build/Route', {}),
            './global-state/storeContext': { useExpoRouterStore: () => ({ setFocusedState: () => {} }) },
            './global-state/utils': loadSdk('expo-router/build/global-state/utils', {
                'react-native': await import('react-native'), 'expo-constants': { expoConfig: { extra: { router: { adaptiveColors: false } } } },
            }),
            './import-mode': 'sync',
            './navigationEvents': { unstable_navigationEvents: { isEnabled: () => false } },
            './navigationEvents/utils': {},
            // Native navigator declarations and visual loading/error frames are
            // SDK boundaries; the real qualifier, Route context and editor render.
            './primitives': {}, './views/EmptyRoute': {}, './views/Try': {},
            './views/SuspenseFallback': { SuspenseFallback: () => null },
        });
        const getQualifiedRouteComponent = qualified.getQualifiedRouteComponent as typeof import('expo-router/build/useScreens').getQualifiedRouteComponent;
        const nodes = new Map(options.routeNames.map(name => [name, {
            type: 'route', children: [], route: name, contextKey: `./(app)/${name}.tsx`,
            dynamic: name.includes('[id]') ? [{ name: 'id', deep: false }] : null,
            loadRoute: () => ({ default: WorkflowEditorRoute }),
        } satisfies RouteNode]));
        let dispatch = (_action: ReturnType<typeof CommonActions.setParams> | ReturnType<typeof StackActions.replace>) => {};
        function NativeScreen() {
            const [state, setState] = React.useState(initialState);
            currentState = state;
            dispatch = (action) => setState(previous => {
                const next = native.getStateForAction(previous, action, options);
                return isActionHandled(next) ? next.state : previous;
            });
            const route = state.routes[state.index]!;
            const info = getRouteInfoFromState({ routes: [{ name: '__root', state: {
                index: state.index,
                routes: state.routes.map(({ key, name, params }) => ({ key, name, params })),
            } }], index: 0 });
            nativeRouteBoundary.pathname = info.pathname;
            nativeRouteBoundary.params = info.params;
            const Qualified = getQualifiedRouteComponent(nodes.get(route.name)!);
            const navigation = createReactNavigationNativeMock({ navigation: {
                isFocused: () => true, getState: () => state,
            } }).useNavigation();
            // The canonical SDK boundary fixture supplies context reads; dispatch goes through the real reducer above.
            return <Qualified key={route.key} route={route}
                navigation={navigation as React.ComponentProps<typeof Qualified>['navigation']} />;
        }
        routerSpy.replace.mockImplementation((href: string) => dispatch(StackActions.replace(savedName, { id: href.split('/').at(-1)! })));
        routerSpy.setParams.mockImplementation((params) => dispatch(CommonActions.setParams(params)));
        const definition = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        } });
        definitionActions.create.mockResolvedValueOnce({ definitionId: SAVED_TRIGGER_WORKFLOW_ID,
            definition, access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Saved here' } });
        const screen = await renderScreen(<NativeScreen />);
        expect(nativeRouteBoundary.pathname).toBe('/workflows/new');
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(readBodyProps()).not.toBeNull();
        });
        const initial = readBodyProps()!.draftStore.get();
        await act(async () => readBodyProps()!.onChange({ ...initial, name: 'Saved here', inputs: definition.inputs,
            defaults: definition.defaults, blocks: definition.blocks, finalOutput: definition.finalOutput }, 'Build workflow'));
        const accepted = readBodyProps()!.draftStore.get();
        await act(async () => readBodyProps()!.onSave?.());
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(readBodyProps()!.saveStatus?.kind).toBe('saved');
        });
        expect(nativeRouteBoundary.pathname).toBe(`/workflows/${createdDefinitionId()}`);
        expect(currentState.routes[currentState.index]!.key).toBe(initialState.routes[initialState.index]!.key);
        expect(readBodyProps()!.draftStore.get()).toBe(accepted);
        expect(definitionActions.get).not.toHaveBeenCalled();
        await act(async () => readBodyProps()!.history!.undo());
        expect(readBodyProps()!.draftStore.get()).toBe(initial);
        await act(async () => readBodyProps()!.history!.redo());
        expect(readBodyProps()!.draftStore.get()).toBe(accepted);
        await screen.unmount();
    });
    it('returns a stale saved-definition link to the workflow collection', async () => {
        missingStoredArtifact = true;
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflow-missing-definition-open-collection')).not.toBeNull());
        expect(readBodyProps()).toBeNull();
        await screen.pressByTestIdAsync('workflow-missing-definition-open-collection');
        expect(routerSpy.replace).toHaveBeenCalledWith('/workflows');
        await screen.unmount();
    });
    it('shows an unavailable header reason when the saved definition cannot open', async () => {
        corruptStoredHeader = true;
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const state = screen.tree.findHostByTestId('workflow-editor-error');
        expect(state).not.toBeNull();
        const text = state!.findAll(node => typeof node.props.children === 'string').map(node => node.props.children).join('\n');
        expect(text).toContain(t('common.unavailable'));
        expect(text).toContain(t('workflows.contentReasons.invalidHeader'));
        expect(text).not.toContain('private internal text');
        expect(readBodyProps()).toBeNull();
        await screen.unmount();
    });
    it('discards a pristine unsaved draft through the navigation owner without a write', async () => {
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        const discard = readBodyProps()?.menuActions?.find((action) => action.id === 'discard');
        expect(discard).toBeDefined();
        await act(async () => discard?.onSelect());
        expect(routerSpy.replace).toHaveBeenCalledWith('/workflows');
        expect(definitionActions.create).not.toHaveBeenCalled();
        expect(definitionActions.update).not.toHaveBeenCalled();
        await screen.unmount();
    });
    it('lists a new draft\'s Discard last, after its safe operations (DESIGN-9 N46)', async () => {
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        const actions = readBodyProps()?.menuActions ?? [];
        expect(actions.at(-1)?.id).toBe('discard');
        expect(actions[0]?.destructive).not.toBe(true);
        await screen.unmount();
    });
    it.each(['code', 'wait', 'input name', 'role name'] as const)('recovers a cleared %s with its validation issue', async (field) => {
        const { applyWorkflowDefinitionEditsV1, setWorkflowInputs, updateWorkflowBlock } = await import('@happier-dev/protocol/workflows/workflowDefinitionEditV1');
        const base = createWorkflowDefinitionFixture();
        const definition = createWorkflowDefinitionFixture({
            ...base,
            defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            inputs: [{ name: 'topic', valueType: 'string', required: false }],
            roles: [{ roleId: 'reviewer', name: 'Reviewer', instructions: roleInstructionsFromTextV1('Check the outcome'), runsAs: { kind: 'session' } }],
            blocks: [
                ...base.blocks,
                { kind: 'code', id: 'check', code: 'return 1;', input: [] },
                { kind: 'wait', id: 'hold', document: { text: 'Review the result', references: [], attachments: [] } },
            ],
        });
        const boundary = await serveMountedDraftActionHome(definition);
        setEditorMachines([createMachineFixture({ id: 'machine-a', activeAt: Date.now() })]);
        const source = { kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID } as const;
        const screen = await renderScreen(<WorkflowEditorHostScreen source={source} />);
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus.kind).toBe('saved'));
        const edit = (value: string) => {
            const editor = readBodyProps()!;
            const draft = editor.draftStore.get();
            if (field === 'input name') {
                editor.onChange(setWorkflowInputs(draft, [{ ...draft.inputs[0]!, name: value }]));
            } else if (field === 'role name') {
                const role = draft.roles![0]!;
                const result = applyWorkflowDefinitionEditsV1(draft, [{ kind: 'upsert_role', role: { ...role, name: value } }]);
                if (!result.ok) throw new Error('Expected to edit the role');
                editor.onChange(result.draft);
            } else {
                editor.onChange(updateWorkflowBlock(draft, field === 'code' ? 'check' : 'hold', block =>
                    block.kind === 'code' ? { ...block, code: value }
                        : block.kind === 'wait' ? { ...block, document: { ...block.document, text: value } } : block));
            }
        };
        await act(async () => {
            readBodyProps()!.onChangeDescription!('Keep this description');
            readBodyProps()!.onChangeProjectTarget!({ machineId: 'machine-a', directory: '/owned/recovered-workflow' });
            edit('');
        });
        const readField = () => {
            const draft = readBodyProps()!.draftStore.get();
            if (field === 'input name') return draft.inputs[0]?.name;
            if (field === 'role name') {
                const role = draft.roles?.[0];
                return role && 'name' in role ? role.name : undefined;
            }
            return field === 'code' ? draft.blocks.find(block => block.kind === 'code')?.code
                : draft.blocks.find(block => block.kind === 'wait')?.document.text;
        };
        expect(readField()).toBe('');
        const issues = readBodyProps()!.mountedDraftActions!.getSnapshot()!.validationIssues;
        expect(issues).toEqual(expect.arrayContaining([expect.objectContaining({ severity: 'error' })]));
        await screen.unmount();

        const reopened = await renderScreen(<WorkflowEditorHostScreen source={source} />);
        await vi.waitFor(() => expect(readBodyProps()?.description).toBe('Keep this description'));
        expect(readField()).toBe('');
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.validationIssues).toEqual(issues);
        await reopened.pressByTestIdAsync('workflow-editor-save');
        await reopened.pressByTestIdAsync('workflow-editor-run-now');
        expect(reopened.findByTestId('workflow-editor-validity')).not.toBeNull();
        expect(boundary.updates).toHaveLength(0);
        expect(runStartSpy).not.toHaveBeenCalled();

        await act(async () => edit(field === 'code' ? 'return 2;' : field === 'input name' ? 'subject' : 'Check again'));
        await reopened.pressByTestIdAsync('workflow-editor-save');
        await vi.waitFor(() => expect(boundary.updates).toHaveLength(1));
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus.kind).toBe('saved'));
        await reopened.unmount();
    });

    it('saves one paused Event check from the MCP catalogue and reopens its chosen watcher and notice', async () => {
        const { createSourceProducedMcpEventFixture } = await import('../events/workflowMcpEvent.composed.testSupport');
        const { buildConfiguredPluginEventAutomationTriggerInput } = await import('@/components/automations/editor/pluginEventAutomationDraft');
        const { buildEventCheckWrite, readEventCheck } = await import('../checks/eventCheck');
        const { listWorkflowTriggerSets } = await import('@/sync/domains/workflows/workflowTriggerActions');
        const source = await createSourceProducedMcpEventFixture({ serverId: 'incident-events', serverTitle: 'Incidents' });
        if (!source.entry.event.payloadSchema) throw new Error('Expected the projected event payload schema');
        const boundary = await serveMountedDraftActionHome(undefined, false, undefined, undefined, 'plain',
            [{ event: source.eventRef, payloadSchema: source.entry.event.payloadSchema }]);
        await (await import('@/sync/sync')).sync.awaitBootstrapForegroundAcquisition();
        const project = { machineId: 'machine-a', directory: '/repo' };
        const watcher = { machineId: 'machine-b', pluginId: source.eventRef.pluginId, materializationId: 'watcher' };
        setEditorMachines([project.machineId, watcher.machineId].map(id => createMachineFixture({ id, activeAt: Date.now() })));
        const chosen = buildConfiguredPluginEventAutomationTriggerInput({
            eventRef: source.entry.event.identity, enabled: true,
            source: { v: 1, sourceInstanceId: source.sourceInstanceId, sourceContractVersion: 1,
                sourceConfig: source.sourceConfig, displayLabel: 'Incidents' },
            filter: null, maximumObservationAgeMs: null,
            observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: watcher },
        });
        expect(chosen).not.toBeNull();
        const then = { kind: 'notifyMe', title: '', message: 'A new incident opened', channels: [] } as const;
        const request = buildEventCheckWrite({ when: { kind: 'pluginEvent', value: chosen }, then, project, enabled: false });
        if (!request) throw new Error('Expected the chosen Event to be ready to save');
        const saved = await addDirectTrigger(request);

        const sets = await runDirectWorkflowAction(() => listWorkflowTriggerSets({ scope: 'account_inline' }));
        const reopened = sets.find(set => set.automationId === saved.set.automationId);
        if (!reopened) throw new Error('Expected to reopen the saved Event check');
        expect(boundary.automationCreates).toHaveLength(1);
        expect(reopened.triggers).toHaveLength(1);
        expect(readEventCheck(reopened)).toMatchObject({
            enabled: false, project, then, when: { kind: 'pluginEvent', eventRef: source.eventRef, watcherMachineId: watcher.machineId },
            trigger: { id: saved.triggerId, enabled: false, observation: { kind: 'checkpointedPull', watcher } },
        });
    });

    it.each(['recent', 'explicit'] as const)('places a Folder Watch starter after setup with a %s Where', async (where) => {
        const { getWorkflowStarterExamplesV1 } = await import('@happier-dev/protocol/workflows/builtins/examples');
        const { buildConfiguredPluginEventAutomationTriggerInput } = await import('@/components/automations/editor/pluginEventAutomationDraft');
        const { commitWorkflowTriggerWhen } = await import('../triggers/workflowTriggerStarts');
        const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'summarize-arrived-file')!;
        const eventSeed = starter.eventSeed!;
        const recent = { machineId: 'machine-a', directory: '/recent' };
        const watched = { machineId: 'machine-b', directory: '/inbox' };
        const explicit = { ...recent, directory: '/chosen' };
        await serveMountedDraftActionHome(undefined, false, undefined, undefined, 'plain', [
            { event: eventSeed.eventRef, payloadSchema: { type: 'object', properties: {} } },
        ]);
        setEditorMachines([recent, watched].map(({ machineId }) => createMachineFixture({ id: machineId, activeAt: Date.now() })));
        getStorage().getState().applyAuthoringMemory({ recentMachinePaths: [{ machineId: recent.machineId, path: recent.directory }] });
        const source = { kind: 'new', definitionDraftSeedId: storeWorkflowDefinitionDraftSeed({
            name: 'File summary', definition: starter.definition, eventSeed, initialView: 'sentence',
        }) } as const;
        const screen = await renderScreen(<WorkflowEditorHostScreen source={source} />);
        await vi.waitFor(() => expect(readBodyProps()?.projectTarget).toEqual(recent));
        if (where === 'explicit') await act(async () => readBodyProps()!.onChangeProjectTarget!(explicit));

        const section = readBodyProps()!.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Missing trigger editor');
        const clientId = section.props.incomplete!.state.pending[0]!.clientId;
        // The plugin setup RPC returns the canonical folder and the observer supplies its Machine.
        const trigger = buildConfiguredPluginEventAutomationTriggerInput({ eventRef: eventSeed.eventRef, enabled: true,
            source: { v: 1, sourceInstanceId: 'folder:inbox', sourceContractVersion: 1, displayLabel: 'Inbox',
                sourceConfig: { v: 1, machineId: watched.machineId, directoryPath: watched.directory } },
            filter: null, maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull',
                watcherMaterializationRef: { machineId: watched.machineId, pluginId: eventSeed.eventRef.pluginId, materializationId: 'watcher' } },
        });
        if (trigger === null) throw new Error('Expected configured Folder Watch');
        const next = commitWorkflowTriggerWhen({ draft: section.props.draft, row: { kind: 'new', clientId },
            enabled: true, when: { kind: 'pluginEvent', value: trigger } });
        if (next === null) throw new Error('Expected completed Folder Watch');
        await act(async () => section.props.onChangeDraft(next,
            current => ({ ...current, pending: current.pending.filter(row => row.clientId !== clientId) })));
        const expected = where === 'recent' ? watched : explicit;
        expect(readBodyProps()!.projectTarget).toEqual(expected);
        await screen.unmount();

        const reopened = await renderScreen(<WorkflowEditorHostScreen source={source} />);
        await vi.waitFor(() => expect(readBodyProps()?.projectTarget).toEqual(expected));
        await reopened.unmount();
    });

    it.each(['schedule alone', 'schedule and private Folder Event'] as const)('recovers unsaved edits after abrupt editor loss (%s)', async (mode) => {
        const { FOLDER_FILE_ARRIVED_EVENT_REF_V1: eventRef } = await import('@happier-dev/protocol/plugins/events/machineServiceObservationV1');
        const boundary = await serveMountedDraftActionHome(undefined, true, undefined, undefined, 'plain', [
            { event: eventRef, payloadSchema: { type: 'object', properties: {} } },
        ]);
        const project = { machineId: 'machine-a', directory: '/owned/recovered-workflow' };
        setEditorMachines([createMachineFixture({ id: project.machineId, activeAt: Date.now() })]);
        const source = { kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID } as const;
        const screen = await renderScreen(<WorkflowEditorHostScreen source={source} />);
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
        const draft = readBodyProps()!.draftStore.get();
        const schedule = {
            kind: 'schedule' as const, enabled: false,
            schedule: { kind: 'cron' as const, scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'UTC' },
        };
        await act(async () => {
            readBodyProps()!.onChange({ ...draft, name: 'Recovered rename', blocks: draft.blocks.map(block => block.kind === 'step'
                ? { ...block, document: { ...block.document, text: 'Recovered step prompt' } } : block) });
            readBodyProps()!.onChangeDescription?.('Recovered purpose');
            readBodyProps()!.onChangeProjectTarget?.(project);
        });
        const section = readBodyProps()?.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Expected Workflow trigger editing');
        const eventClientId = 'recover-folder-event';
        const privateFolder = '/owned/private-watched-folder-fixture';
        await act(async () => {
            const withSchedule = editWorkflowTriggerDraft(section.props.draft, {
                kind: 'add', clientId: 'recover-disabled-schedule', trigger: schedule,
            });
            section.props.onChangeDraft(mode === 'schedule alone' ? withSchedule : editWorkflowTriggerDraft(withSchedule, {
                kind: 'add', clientId: eventClientId, trigger: { kind: 'pluginEvent', enabled: false, eventRef,
                    sourceInstanceId: 'folder-watch', sourceContractVersion: 1, sourceConfig: { directory: privateFolder },
                    displayLabel: 'Watched folder', filter: null, maximumObservationAgeMs: null,
                    observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                        machineId: project.machineId, pluginId: eventRef.pluginId, materializationId: 'folder-watch',
                    } },
                },
            }));
        });
        if (mode === 'schedule and private Folder Event') {
            const storage = getPersistenceStorage();
            const key = storage.getAllKeys().find(key => key.startsWith(WORKFLOW_DEVICE_DRAFT_PREFIX));
            expect(storage.getString(key!) ?? '').toContain(eventClientId);
            expect(storage.getString(key!) ?? '').not.toContain(privateFolder);
        }
        expect(boundary.updates).toHaveLength(0);
        expect(boundary.automationCreates).toHaveLength(0);
        await screen.unmount();

        const reopened = await renderScreen(<WorkflowEditorHostScreen source={source} />);
        await vi.waitFor(() => expect(readBodyProps()?.draftStore.get().name).toBe('Recovered rename'));
        expect(readBodyProps()!.description).toBe('Recovered purpose');
        expect(readBodyProps()!.draftStore.get().blocks[0]).toMatchObject({ document: { text: 'Recovered step prompt' } });
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.settings).toMatchObject({
            projectTarget: project, triggers: { rows: [{ trigger: schedule }] },
        });
        if (mode === 'schedule and private Folder Event') {
            expect(reopened.findByTestId('workflow-editor-device-draft-warning')).not.toBeNull();
            const findEvent = () => reopened.findByType(WorkflowEditorBody)?.findAllByType(WorkflowTriggerBlock)
                .find(block => block.props.testID === `workflow-editor-trigger:new:${eventClientId}`);
            if (!findEvent()) await reopened.pressByTestIdAsync('workflow-editor-when-toggle');
            expect(findEvent()?.props).toMatchObject({
                enabled: false, incomplete: true, when: { kind: 'pluginEvent', value: null, eventRef },
            });
            await act(async () => findEvent()!.props.onRemove());
            await vi.waitFor(() => expect(readBodyProps()!.hasTriggerRow!(eventClientId)).toBe(false));
        }
        expect(boundary.updates).toHaveLength(0);
        expect(boundary.automationCreates).toHaveLength(0);
        await reopened.pressByTestIdAsync('workflow-editor-save');
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
        expect(boundary.updates).toHaveLength(1);
        expect(boundary.automationCreates).toHaveLength(1);
        expect(getPersistenceStorage().getAllKeys().filter(key => key.startsWith(WORKFLOW_DEVICE_DRAFT_PREFIX))).toEqual([]);
        await reopened.unmount();

        // A leftover device draft would now compare against the updated revisions.
        const afterSave = await renderScreen(<WorkflowEditorHostScreen source={source} />);
        await vi.waitFor(() => expect(readBodyProps()?.draftStore.get().name).toBe('Recovered rename'));
        expect(readBodyProps()?.saveConflict).toBeNull();
        await afterSave.unmount();
    });
    it.each([
        { scenario: 'same revision', failures: 1, triggerEdited: true, advanced: false },
        { scenario: 'newer revision', failures: 1, triggerEdited: true, advanced: true },
        { scenario: 'two failures and a later edit', failures: 2, triggerEdited: true, advanced: false },
        { scenario: 'definition-only draft', failures: 1, triggerEdited: false, advanced: false },
    ])('recovers after a failed first When read ($scenario)', async ({ failures, triggerEdited, advanced }) => {
        const boundary = await serveMountedDraftActionHome();
        setEditorMachines([createMachineFixture({ id: 'machine-a', activeAt: Date.now() })]);
        const source = { kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID } as const;
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const open = () => renderScreen(<WorkflowEditorHostScreen source={source} />);
        const when = () => {
            const section = readBodyProps()?.triggersSection;
            if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) {
                throw new Error('Expected Workflow trigger editing');
            }
            return section.props;
        };
        const stepText = () => readBodyProps()?.draftStore.get().blocks[0];
        const editStep = async (text: string) => {
            const editor = readBodyProps()!;
            const draft = editor.draftStore.get();
            await act(async () => editor.onChange({ ...draft, blocks: draft.blocks.map(block => block.kind === 'step'
                ? { ...block, document: { ...block.document, text } } : block) }));
        };
        const schedule = (hour: number) => ({ kind: 'schedule' as const, enabled: false,
            schedule: { kind: 'cron' as const, scheduleExpr: `0 ${hour} * * *`, everyMs: null, timezone: 'UTC' } });
        const editSchedule = async (clientId: string, hour: number) => {
            const section = when();
            await act(async () => section.onChangeDraft(editWorkflowTriggerDraft(section.draft, {
                kind: 'add', clientId, trigger: schedule(hour),
            })));
        };
        const triggerRows = () => readBodyProps()!.mountedDraftActions!.getSnapshot()!.settings.triggers.rows;
        const first = await open();
        await vi.waitFor(() => expect(when().status).toBe('ready'));
        await act(async () => readBodyProps()!.onChangeProjectTarget!({ machineId: 'machine-a', directory: '/repo' }));
        await editSchedule('saved-schedule', 8);
        await first.pressByTestIdAsync('workflow-editor-save');
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
        const [set] = [...boundary.automations.values()];
        expect(set).toMatchObject({ templateVersion: 1, triggers: [expect.objectContaining({ schedule: schedule(8).schedule })] });
        await editStep('Recovered step prompt');
        if (triggerEdited) await editSchedule('recovered-schedule', 9);
        await first.unmount();

        if (advanced) {
            boundary.automations.set(set!.id, { ...set!, templateVersion: 2,
                executionRecipe: { ...set!.executionRecipe!, templateVersion: 2 } });
        }
        boundary.failNextWorkflowTriggerReads(failures);
        // Reopening a cold editor must ask Home even if the previous editor had settled this query.
        await act(async () => publishHomeAccountChange(boundary.scope.serverId, [set!.id],
            { feedPageConsumed: true, changeKinds: ['automation'] }));
        getStorage().setState({ workflowTriggerSetsById: {}, workflowTriggerSetIdsByQuery: {} });
        const reopened = await open();
        await vi.waitFor(() => expect(when().status).toBe('failed'));
        expect(stepText()).toMatchObject({ document: { text: 'Recovered step prompt' } });
        await act(async () => reopened.root.findByType(WorkflowEditorBody).props.onChangeView('steps'));
        const retry = 'workflow-editor-triggers-read-retry';
        if (!reopened.findByTestId(retry)) await reopened.pressByTestIdAsync('workflow-editor-when-toggle');
        expect(reopened.findByTestId(retry)).not.toBeNull();

        if (!triggerEdited) {
            expect(reopened.findByTestId('workflow-editor-device-draft-warning')).toBeNull();
            await reopened.pressByTestIdAsync('workflow-editor-save');
            await vi.waitFor(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
            expect(boundary.updates).toHaveLength(1);
            await reopened.unmount();
            return;
        }

        expect(reopened.getTextContent()).toContain(t('workflows.save.triggerDraftWaiting'));
        expect(reopened.findByTestId('workflow-editor-recovery-discard')).toBeNull();
        for (let attempt = 1; attempt < failures; attempt += 1) {
            await reopened.pressByTestIdAsync(retry);
            await vi.waitFor(() => expect(when().status).toBe('failed'));
            expect(triggerRows()).toEqual([]);
            await editStep('Newer step edit during failed When read');
        }
        await reopened.pressByTestIdAsync('workflow-editor-recovery-retry');
        await vi.waitFor(() => expect(when().status).toBe('ready'));
        if (advanced) {
            expect(reopened.getTextContent()).toContain(t('workflows.save.triggerDraftChanged'));
            expect(reopened.findByTestId('workflow-editor-recovery-discard')).not.toBeNull();
            expect(triggerRows()).toMatchObject([{ trigger: schedule(8) }]);
            await saveDirectlyFromUi();
            expect(boundary.updates).toHaveLength(0);
            expect(boundary.requests.filter(isAutomationSetWrite)).toHaveLength(1);
            await reopened.unmount();
            return;
        }

        const expectedStep = failures === 1 ? 'Recovered step prompt' : 'Newer step edit during failed When read';
        expect(stepText()).toMatchObject({ document: { text: expectedStep } });
        expect(triggerRows()).toMatchObject([{ trigger: schedule(8) }, { trigger: schedule(9) }]);
        const expectedHour = failures === 1 ? 9 : 10;
        if (failures > 1) {
            await editSchedule('recovered-schedule', expectedHour);
            // A later failure and Retry must not replay the already applied recovery.
            boundary.failNextWorkflowTriggerReads(1);
            await act(async () => when().onRetry());
            const retryWithRetainedRows = 'workflow-editor-triggers-read-action';
            await vi.waitFor(() => expect(reopened.findByTestId(retryWithRetainedRows)).not.toBeNull());
            await reopened.pressByTestIdAsync(retryWithRetainedRows);
            await vi.waitFor(() => expect(when().status).toBe('ready'));
            expect(triggerRows()).toMatchObject([{ trigger: schedule(8) }, { trigger: schedule(expectedHour) }]);
        }
        await reopened.pressByTestIdAsync('workflow-editor-save');
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
        expect(boundary.updates).toHaveLength(1);
        expect(boundary.requests.filter(isAutomationSetWrite)).toHaveLength(2);
        expect(getPersistenceStorage().getAllKeys().filter(key => key.startsWith(WORKFLOW_DEVICE_DRAFT_PREFIX))).toEqual([]);
        await reopened.unmount();

        const afterSave = await open();
        await vi.waitFor(() => expect(when().status).toBe('ready'));
        expect(stepText()).toMatchObject({ document: { text: expectedStep } });
        expect(triggerRows()).toMatchObject([{ trigger: schedule(8) }, { trigger: schedule(expectedHour) }]);
        await afterSave.unmount();
    });

    it('continues a Save that stopped after its first trigger, without calling that Save someone else\'s', async () => {
        const boundary = await serveMountedDraftActionHome();
        setEditorMachines([createMachineFixture({ id: 'machine-a', activeAt: Date.now() })]);
        const source = { kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID } as const;
        const screen = await renderScreen(<WorkflowEditorHostScreen source={source} />);
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
        await act(async () => readBodyProps()!.onChangeProjectTarget!({ machineId: 'machine-a', directory: '/owned/halfway' }));
        const daily = (hour: number) => ({ kind: 'schedule' as const, enabled: false,
            schedule: { kind: 'cron' as const, scheduleExpr: `0 ${hour} * * *`, everyMs: null, timezone: 'UTC' } });
        for (const hour of [8, 9]) {
            const section = readBodyProps()?.triggersSection;
            if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Expected Workflow trigger editing');
            await act(async () => section.props.onChangeDraft(editWorkflowTriggerDraft(section.props.draft, {
                kind: 'add', clientId: `halfway-${hour}`, trigger: daily(hour) })));
        }
        boundary.setAutomationUpdatesUnavailable(true);
        await screen.pressByTestIdAsync('workflow-editor-save');
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus?.kind).toBe('failed'));
        expect(boundary.automationCreates).toHaveLength(1);
        await screen.unmount();

        boundary.setAutomationUpdatesUnavailable(false);
        const reopened = await renderScreen(<WorkflowEditorHostScreen source={source} />);
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus?.kind).toBe('unsaved'));
        expect(readBodyProps()!.saveConflict).toBeNull();
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.settings.triggers.rows).toMatchObject([
            { identity: { triggerId: expect.any(String) }, trigger: daily(8) }, { trigger: daily(9) }]);
        await reopened.pressByTestIdAsync('workflow-editor-save');
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
        expect(boundary.automationCreates).toHaveLength(1);
        expect([...boundary.automations.values()][0]!.triggers).toHaveLength(2);
        await reopened.unmount();
    });
    it('keeps unsaved Workflow and trigger edits while the same Account is applied again, then saves each once', async () => {
        const { publishAppliedActiveServerRuntimeAvailability } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const { switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        const boundary = await serveMountedDraftActionHome();
        setEditorMachines([createMachineFixture({ id: 'machine-a', activeAt: Date.now() })]);
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Renamed before the gap' }));
        await act(async () => readBodyProps()!.onChangeProjectTarget!({ machineId: 'machine-a', directory: '/owned/gap' }));
        const section = readBodyProps()?.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Expected Workflow trigger editing');
        const schedule = { kind: 'schedule' as const, enabled: false,
            schedule: { kind: 'cron' as const, scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'UTC' } };
        await act(async () => section.props.onChangeDraft(editWorkflowTriggerDraft(section.props.draft, {
            kind: 'add', clientId: 'schedule-before-gap', trigger: schedule })));

        // The connection owner withdraws the Account, then applies the same sign-in again.
        await act(async () => { publishAppliedActiveServerRuntimeAvailability(false); });
        expect(readBodyProps()).toBeNull();
        await act(async () => { await switchConnectionToActiveServer(); });
        await waitForHomeGovernance(() => expect(readBodyProps()?.draftStore.get().name).toBe('Renamed before the gap'));
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.settings.triggers.rows).toMatchObject([{ trigger: schedule }]);
        expect(readBodyProps()!.saveStatus?.kind).toBe('unsaved');
        expect([boundary.updates.length, boundary.automationCreates.length]).toEqual([0, 0]);

        await screen.pressByTestIdAsync('workflow-editor-save');
        await waitForHomeGovernance(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
        expect([boundary.updates.length, boundary.automationCreates.length]).toEqual([1, 1]);
        await screen.unmount();
    });
    it('refuses to save a retyped comparison input, then saves and reopens the repaired condition', async () => {
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const { WorkflowConditionEditor } = await import('../editor/WorkflowConditionEditor');
        const { evaluateWorkflowCondition } = await import('../../../../../cli/src/daemon/workflows/input');
        const left = { kind: 'input', name: 'count' } as const;
        const right = { kind: 'input', name: 'threshold' } as const;
        const gate = { kind: 'if', id: 'check', when: { kind: 'compare', operator: 'gt', left,
            right: { kind: 'literal', value: 5 } }, then: [{
                kind: 'wait', id: 'continue', document: { text: 'Continue', references: [], attachments: [] },
            }], otherwise: [] } satisfies WorkflowEditorDraft['blocks'][number];
        const boundary = await serveMountedDraftActionHome(createWorkflowDefinitionFixture({
            blocks: [gate],
            inputs: [
                { name: 'count', valueType: 'number', required: false, default: 6 },
                { name: 'threshold', valueType: 'number', required: false, default: 5 },
            ],
        }));
        const source = { kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID } as const;
        const open = async () => {
            const screen = await renderScreen(<WorkflowEditorHostScreen source={source} />);
            await vi.waitFor(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
            await act(async () => readBodyProps()!.onChangeView('flow'));
            return screen;
        };
        const openCondition = async (screen: Awaited<ReturnType<typeof open>>) => {
            await screen.pressByTestIdAsync('workflow-editor-flow-node-check');
            const editor = () => screen.findAllByType(WorkflowConditionEditor).find(node => node.props.consumerBlockId === gate.id);
            await vi.waitFor(() => expect(editor()).toBeDefined());
            return editor()!.props.testIDPrefix as string;
        };
        const changeThresholdType = async (screen: Awaited<ReturnType<typeof open>>, type: 'string' | 'number') => {
            const options = screen.findAll(node => node.props?.testID === 'workflow-editor-menu' && Array.isArray(node.props?.actions))[0];
            const settings = (options?.props.actions as readonly { id: string; onSelect: () => void }[]).find(action => action.id === 'workflow-settings');
            expect(settings).toBeDefined();
            await act(async () => settings!.onSelect());
            await screen.pressByTestIdAsync('workflow-editor-settings-drawer-tabs:inputs');
            const menu = screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'workflow-editor-settings-drawer-input-1-type');
            expect(menu?.props.items).toContainEqual(expect.objectContaining({ id: type }));
            await act(async () => menu!.props.onSelect(type));
            const close = screen.findByTestId('workflow-editor-settings-drawer-header.close')
                ? 'workflow-editor-settings-drawer-header.close' : 'workflow-editor-settings-drawer-header.back';
            await screen.pressByTestIdAsync(close);
        };

        const screen = await open();
        const condition = await openCondition(screen);
        await screen.pressByTestIdAsync(`${condition}-right-swap-trigger`);
        const compareTo = screen.findAllByType(DropdownMenu).find(node => node.props.testID === `${condition}-right-swap`);
        expect(compareTo?.props.items).toContainEqual(expect.objectContaining({ id: JSON.stringify(right) }));
        await act(async () => compareTo!.props.onSelect(JSON.stringify(right)));
        expect(readBodyProps()?.draftStore.get().blocks[0]).toMatchObject({ when: { ...gate.when, right } });
        await screen.pressByTestIdAsync('workflow-editor-step-io-close');
        await changeThresholdType(screen, 'string');
        expect(readBodyProps()?.draftStore.get().inputs[1]).toMatchObject({ valueType: 'string', default: '5' });
        await screen.pressByTestIdAsync('workflow-editor-save');
        await vi.waitFor(() => {
            expect(boundary.updates.length > 0 || screen.findByTestId('workflow-editor-save-reason') !== null).toBe(true);
        });
        expect.soft(boundary.updates).toHaveLength(0);
        const invalid = await openCondition(screen);
        expect(screen.findByTestId(`${invalid}-type-hint`)?.props.children).toBe(t('workflows.condition.mismatchOrder', {
            source: t('workflows.input.workflowInput', { name: 'Count' }), value: t('workflows.input.workflowInput', { name: 'Threshold' }),
        }));

        await screen.pressByTestIdAsync('workflow-editor-step-io-close');
        await changeThresholdType(screen, 'number');
        await screen.pressByTestIdAsync('workflow-editor-save');
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
        expect(boundary.updates).toHaveLength(1);
        await screen.unmount();

        const reopened = await open();
        await openCondition(reopened);
        const saved = readBodyProps()?.draftStore.get().blocks[0];
        expect(saved).toMatchObject({ when: { ...gate.when, right } });
        if (saved?.kind !== 'if') throw new Error('Expected the saved If');
        const evaluate = (count: number) => evaluateWorkflowCondition(saved.when, {
            inputs: { count, threshold: 5 },
            resolveResult: async () => { throw new Error('Unexpected result'); },
            resolveWorkspace: async () => { throw new Error('Unexpected Workspace'); },
        });
        await expect(evaluate(6)).resolves.toBe(true);
        await expect(evaluate(4)).resolves.toBe(false);
    });

    it.each([
        { kind: 'parallel', input: '1x', reopenedText: '' },
        { kind: 'parallel', input: '1.5', reopenedText: '1.5' },
        { kind: 'loop', input: '1x', reopenedText: '' },
        { kind: 'loop', input: '1.5', reopenedText: '1.5' },
    ] as const)('recovers unfinished $kind concurrency ($input) alongside another device draft edit', async ({ kind, input, reopenedText }) => {
        const base = createWorkflowDefinitionFixture();
        const definition = createWorkflowDefinitionFixture({
            defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            blocks: [kind === 'parallel'
                ? { kind, id: 'limited', failurePolicy: 'fail_stop', maxConcurrent: 2,
                    branches: [{ id: 'lane', blocks: base.blocks }] }
                : { kind, id: 'limited', body: base.blocks, repetition: {
                    kind: 'items', items: { kind: 'literal', value: [1, 2] }, execution: 'parallel',
                    failurePolicy: 'fail_stop', maxConcurrent: 2,
                } }],
        });
        const boundary = await serveMountedDraftActionHome(definition);
        const source = { kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID } as const;
        const field = `workflow-editor-inspector-${kind}-limited-max-concurrent`;
        const openConcurrency = async (screen: Awaited<ReturnType<typeof renderScreen>>) => {
            await act(async () => readBodyProps()!.onChangeView('flow'));
            await screen.pressByTestIdAsync('workflow-editor-flow-node-limited');
            await vi.waitFor(() => expect(screen.findByTestId(field)).not.toBeNull());
        };

        const first = await renderScreen(<WorkflowEditorHostScreen source={source} />);
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus.kind).toBe('saved'));
        await openConcurrency(first);
        expect(first.findByTestId(field)?.props.value).toBe('2');
        await act(async () => {
            readBodyProps()!.onChangeDescription!('Keep this description');
            first.changeTextByTestId(field, input);
        });
        expect(first.findByTestId(field)?.props.value).toBe(input);
        expect(first.findByTestId(`${field}-error`)).not.toBeNull();
        await first.unmount();

        const reopened = await renderScreen(<WorkflowEditorHostScreen source={source} />);
        await vi.waitFor(() => expect(readBodyProps()?.description).toBe('Keep this description'));
        await openConcurrency(reopened);
        expect(reopened.findByTestId(field)?.props.value).toBe(reopenedText);
        expect(reopened.findByTestId(`${field}-error`)).not.toBeNull();
        await reopened.pressByTestIdAsync('workflow-editor-step-io-close');
        await reopened.pressByTestIdAsync('workflow-editor-save');
        expect(reopened.findByTestId('workflow-editor-save-reason')?.props.children)
            .toContain(t('workflows.issue.invalid_max_concurrent'));
        expect(boundary.updates).toHaveLength(0);
        await reopened.unmount();
    });

    const recoveredBranchStep = {
        kind: 'action', id: 'create-database-1', actionId: 'happier.deploy.neon/actions/branches-create',
        input: {
            environmentId: { kind: 'literal', value: '89650027-bec0-8ce0-b575-06d98a0a4b3a' },
            initialization: { kind: 'literal', value: 'parent-schema' },
            targetLinkId: { kind: 'literal', value: 'cmy94hlla00q2dfmbrtffpu8s' },
            v: { kind: 'literal', value: 1 },
        },
    } as const;

    it.each(['saved branch step', 'saved branch step with private command environment', 'legacy saved branch step', 'new branch step'] as const)(
        'protects omitted inputs from a %s across edit, reopen and Save', async mode => {
        const existsOnHome = mode !== 'new branch step';
        const hasPrivateCommandEnvironment = mode === 'saved branch step with private command environment';
        const base = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        } });
        const definition = createWorkflowDefinitionFixture({
            ...base, blocks: existsOnHome ? [recoveredBranchStep, ...base.blocks] : base.blocks,
        });
        const boundary = await serveMountedDraftActionHome(definition);
        setEditorMachines([createMachineFixture({ id: 'machine-a', activeAt: Date.now() })]);
        const source = { kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID } as const;
        const first = await renderScreen(<WorkflowEditorHostScreen source={source} />);
        await waitForHomeGovernance(() => expect(readBodyProps()?.saveStatus.kind).toBe('saved'));
        const draft = readBodyProps()!.draftStore.get();
        await act(async () => readBodyProps()!.onChange({
            ...draft, name: 'Recovered branch suite',
            blocks: hasPrivateCommandEnvironment ? [...draft.blocks, {
                kind: 'code', id: 'check-environment', code: 'return true;', input: [],
                execution: { environmentVariables: { API_KEY: 'transient-command-value' } },
            }] : existsOnHome ? draft.blocks : [recoveredBranchStep, ...draft.blocks],
        }));
        const storage = getPersistenceStorage();
        const key = storage.getAllKeys().find(key => key.startsWith(WORKFLOW_DEVICE_DRAFT_PREFIX));
        const device = JSON.parse(storage.getString(key!)!);
        expect(device.omittedPrivateValues).toBe(true);
        expect(device.snapshot.draft.blocks[0]).toMatchObject({ id: recoveredBranchStep.id });
        expect(device.snapshot.draft.blocks[0].input).toEqual({});
        if (mode === 'legacy saved branch step') {
            delete device.omittedActionInputs;
            delete device.omittedOtherPrivateValues;
            storage.set(key!, JSON.stringify(device));
        }
        await first.unmount();

        const reopened = await renderScreen(<WorkflowEditorHostScreen source={source} />);
        await waitForHomeGovernance(() => expect(readBodyProps()?.draftStore.get().name).toBe('Recovered branch suite'));
        if (existsOnHome) {
            const reopenedBlocks = readBodyProps()!.draftStore.get().blocks;
            expect(reopenedBlocks[0]).toMatchObject(recoveredBranchStep);
            const warning = reopened.findByTestId('workflow-editor-device-draft-warning');
            if (mode === 'saved branch step') expect(warning).toBeNull();
            else expect(warning).not.toBeNull();
            if (hasPrivateCommandEnvironment) {
                const command = reopenedBlocks.find(block => block.id === 'check-environment');
                expect(command?.kind === 'code' && command.execution?.environmentVariables).toBeUndefined();
            }
        }
        await reopened.pressByTestIdAsync('workflow-editor-save');
        if (existsOnHome) {
            await waitForHomeGovernance(() => expect(boundary.updates).toHaveLength(1));
            const storedBody = decodePlainArtifactStoredContent(boundary.artifact.body) as { body: string };
            expect(JSON.parse(storedBody.body).definition.blocks[0]).toMatchObject(recoveredBranchStep);
        } else {
            expect(boundary.updates).toHaveLength(0);
            expect(reopened.findByTestId('workflow-editor-device-draft-warning')).not.toBeNull();
            const draft = readBodyProps()!.draftStore.get();
            await act(async () => readBodyProps()!.onChange({ ...draft, blocks: [recoveredBranchStep, ...draft.blocks.slice(1)] }));
            await reopened.pressByTestIdAsync('workflow-editor-save-retry');
            await waitForHomeGovernance(() => expect(boundary.updates).toHaveLength(1));
        }
        await reopened.unmount();
    });

    it('recovers an unfinished new Workflow without saving its credential input', async () => {
        const source = { kind: 'new' } as const;
        const first = await renderScreen(<WorkflowEditorHostScreen source={source} />);
        const pristine = readBodyProps()!.draftStore.get();
        await act(async () => {
            readBodyProps()!.onChange({ ...pristine, name: 'Local only', defaults: {
                ...pristine.defaults, environmentVariables: { API_KEY: 'transient-test-value' },
            } });
        });
        const storage = getPersistenceStorage();
        const key = storage.getAllKeys().find(key => key.startsWith(WORKFLOW_DEVICE_DRAFT_PREFIX));
        expect(key).toBeDefined();
        expect(storage.getString(key!)).not.toContain('transient-test-value');
        await first.unmount();
        const recovered = await renderScreen(<WorkflowEditorHostScreen source={source} />);
        expect(readBodyProps()?.draftStore.get().name).toBe('Local only');
        expect(readBodyProps()!.draftStore.get().defaults.environmentVariables).toBeUndefined();
        expect(recovered.findByTestId('workflow-editor-device-draft-warning')).not.toBeNull();
        expect(definitionActions.create).not.toHaveBeenCalled();
        expect(runStartSpy).not.toHaveBeenCalled();
        await recovered.unmount();
    });
    it('compares a recovered draft with a newer Workflow revision and leaves both intact', async () => {
        const source = { kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID } as const;
        const first = await renderScreen(<WorkflowEditorHostScreen source={source} />);
        const original = readBodyProps()!.draftStore.get();
        await act(async () => readBodyProps()!.onChange({ ...original, name: 'Local revision' }));
        await first.unmount();
        definitionActions.get.mockImplementation(async ({ definitionId }) => ({
            definitionId, access: 'owner', definition: createWorkflowDefinitionFixture({ defaults: original.defaults }),
            revision: { headerVersion: 2, bodyVersion: 2 }, metadata: { title: 'Remote revision' },
        }));

        const reopened = await renderScreen(<WorkflowEditorHostScreen source={source} />);
        await vi.waitFor(() => expect(readBodyProps()?.draftStore.get().name).toBe('Local revision'));
        expect(readBodyProps()!.saveConflict).toMatchObject({
            currentDraft: { name: 'Remote revision' }, currentRevision: { headerVersion: 2, bodyVersion: 2 },
        });
        await act(async () => readBodyProps()!.onSave?.());
        expect(definitionActions.update).not.toHaveBeenCalled();
        await act(async () => readBodyProps()!.menuActions?.find(action => action.id === 'discardChanges')?.onSelect());
        expect(readBodyProps()!.draftStore.get().name).toBe('Remote revision');
        expect(definitionActions.update).not.toHaveBeenCalled();
        expect(getPersistenceStorage().getAllKeys().filter(key => key.startsWith(WORKFLOW_DEVICE_DRAFT_PREFIX))).toEqual([]);
        await reopened.unmount();
    });
    it('returns a saved workflow with edits to its saved version through Discard changes, and Undo brings the edits back (DESIGN-9 N44)', async () => {
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        // A clean saved workflow has nothing to discard.
        expect(readBodyProps()!.menuActions?.some((action) => action.id === 'discardChanges')).toBe(false);
        const saved = readBodyProps()!.draftStore.get();
        await act(async () => readBodyProps()!.onChange({ ...saved, name: 'Unsaved rename' }, 'Rename'));
        await act(async () => readBodyProps()!.onChangeDescription?.('Unsaved purpose'));
        await act(async () => readBodyProps()!.onCommitChange?.());
        const ids = (readBodyProps()!.menuActions ?? []).map((action) => action.id);
        expect(ids).toContain('discardChanges');

        await act(async () => readBodyProps()!.menuActions?.find((action) => action.id === 'discardChanges')?.onSelect());
        expect(readConfirmation()).toBeUndefined();
        expect(readBodyProps()!.draftStore.get()).toEqual(saved);
        expect(readBodyProps()!.description).toBe('');
        expect(readBodyProps()!.saveStatus?.kind).toBe('saved');
        expect(getActiveUnsavedChangesGuard()?.isDirtyRef.current).not.toBe(true);
        expect(routerSpy.replace).not.toHaveBeenCalled();
        expect(definitionActions.update).not.toHaveBeenCalled();
        expect(readBodyProps()!.menuActions?.some((action) => action.id === 'discardChanges')).toBe(false);

        expect(readBodyProps()!.history?.undoLabel).toBe(t('common.discardChanges'));
        // Without a confirmation, the status line says what just happened while Undo can still bring it back.
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved', discarded: true });
        await act(async () => readBodyProps()!.history!.undo());
        expect(readBodyProps()!.draftStore.get().name).toBe('Unsaved rename');
        expect(readBodyProps()!.description).toBe('Unsaved purpose');
        expect(readBodyProps()!.saveStatus?.kind).toBe('unsaved');
        // Redoing the discard says so again; any later edit ends that sentence.
        await act(async () => readBodyProps()!.history!.redo());
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved', discarded: true });
        await act(async () => readBodyProps()!.onChange({ ...saved, name: 'Another rename' }, 'Rename'));
        await act(async () => readBodyProps()!.onCommitChange?.());
        expect(readBodyProps()!.saveStatus?.kind).toBe('unsaved');
        await screen.unmount();
    });
    it.each(['saved', 'failed'] as const)('protects a pristine seeded draft during its first Save and retains its terminal outcome (%s)', async outcome => {
        const definition = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        } });
        const pending = createDeferred<WorkflowDefinitionGetResultV1>();
        definitionActions.create.mockReturnValueOnce(pending.promise);
        const destinations: unknown[] = [];
        routerSpy.replace.mockImplementation(route => { void runGuardedNavigation(() => { destinations.push(route); }); });
        const seedId = storeWorkflowDefinitionDraftSeed({ name: 'Retained save', definition });
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId: seedId }} />);
        expect(getActiveUnsavedChangesGuard()?.isDirtyRef.current).toBe(false);
        await act(async () => readBodyProps()!.onSave?.());
        expect(readBodyProps()!.saveStatus?.kind).toBe('saving');
        expect(getActiveUnsavedChangesGuard()?.isDirtyRef.current).toBe(true);
        let departure: true | Promise<boolean> = true;
        await act(async () => { departure = runGuardedNavigation(() => { destinations.push('/settings'); }); });
        expect(destinations).toEqual([]);
        expect(readAlert()).toBeDefined();
        await pressAlertButton('cancel');
        await act(async () => { expect(await departure).toBe(false); });
        expect(destinations).toEqual([]);
        expect(readBodyProps()!.draftStore.get().name).toBe('Retained save');
        await act(async () => {
            refuseArtifactCreate = outcome === 'failed';
            pending.resolve({ definitionId: SAVED_TRIGGER_WORKFLOW_ID, definition,
                access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Retained save' } });
        });
        if (outcome === 'saved') {
            expect(readBodyProps()!.saveStatus?.kind).toBe('saved');
            await act(async () => { expect(await runGuardedNavigation(() => { destinations.push('/settings'); })).toBe(true); });
            expect(destinations).toContain('/settings');
        } else {
            expect(readBodyProps()!.saveStatus?.kind).toBe('failed');
            expect(destinations).toEqual([]);
            expect(readBodyProps()!.draftStore.get().name).toBe('Retained save');
            expect(getActiveUnsavedChangesGuard()?.isDirtyRef.current).toBe(true);
        }
        await screen.unmount();
    });
    it('replaces a first successful Save only after the real draft guard is clean', async () => {
        const definition = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        } });
        definitionActions.create.mockResolvedValueOnce({ definitionId: SAVED_TRIGGER_WORKFLOW_ID,
            definition, access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Saved here' } });
        const destinations: unknown[] = [];
        routerSpy.replace.mockImplementation((route) => {
            void runGuardedNavigation(() => { destinations.push(route); });
        });
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        const draft = readBodyProps()?.draftStore.get();
        if (!draft) throw new Error('Expected new draft');
        await act(async () => readBodyProps()?.onChange({ ...draft, name: 'Saved here', inputs: definition.inputs,
            defaults: definition.defaults, blocks: definition.blocks, finalOutput: definition.finalOutput }));
        expect(getActiveUnsavedChangesGuard()?.isDirtyRef.current).toBe(true);
        await saveDirectlyFromUi();
        expect(definitionActions.create).toHaveBeenCalledOnce();
        expect(readBodyProps()?.saveStatus).toMatchObject({ kind: 'saved' });
        expect(destinations).toEqual([`/workflows/${createdDefinitionId()}`]);
        expect(readAlert()).toBeUndefined();
        expect(readBodyProps()?.saveStatus?.kind).toBe('saved');
        // Nothing unsaved is left on the device, so reopening the saved Workflow never reads as edited.
        expect(getPersistenceStorage().getAllKeys().filter(key => key.startsWith(WORKFLOW_DEVICE_DRAFT_PREFIX))).toEqual([]);
        await screen.unmount();
    });
    it('opens Team Workflow New with that owner selected and returns to the Team Workflow list', async () => {
        const address = { serverId: editorAccount!.home.id, teamId: workflowRouteTeam.id };
        const entry = new URL(teamArtifactCreatePath('/workflows/new', address), 'https://app.test');
        nativeRouteBoundary.pathname = entry.pathname;
        nativeRouteBoundary.params = Object.fromEntries(entry.searchParams);
        getStorage().setState({ settings: { ...settingsDefaults, experiments: true,
            featureToggles: { ...settingsDefaults.featureToggles, automations: true } } });
        primeServerFeaturesSnapshot({ serverId: address.serverId, snapshot: { status: 'ready',
            features: createRootLayoutFeaturesResponse({ features: { teams: { enabled: true } } }) } });

        const screen = await renderScreen(<NewWorkflowRoute />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflow-editor:create-owner.trigger')).not.toBeNull());
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(workflowRouteTeam.name));
        await act(async () => readBodyProps()!.onBack!());

        expect(routerSpy.replace).toHaveBeenCalledWith(teamSharedKindPath(address, 'workflows'));
        await screen.unmount();
    });
    it.each(['yours', workflowRouteTeam.id])('recovers the manually chosen Workflow owner ($0) after remount', async destination => {
        const definition = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        } });
        const boundary = await serveMountedDraftActionHome(definition);
        const { serverId } = boundary.scope;
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready',
            features: createRootLayoutFeaturesResponse({ features: { teams: { enabled: true } } }) } });
        const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed({ name: 'First title', definition });
        const source = { kind: 'new' as const, definitionDraftSeedId,
            ...(destination === 'yours' ? { teamCreation: { serverId, teamId: workflowRouteTeam.id } } : {}) };
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Recovered owner draft' }));
        await screen.pressByTestIdAsync('workflow-editor:create-owner.trigger');
        const option = `workflow-editor:create-owner:${destination}`;
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(option)).not.toBeNull());
        await screen.pressByTestIdAsync(option);
        const owner = destination === 'yours' ? undefined : { kind: 'team', teamId: destination };
        await waitForHomeGovernance(() => expect(readBodyProps()?.createOwnerField).toMatchObject({ props: { owner } }));
        await screen.unmount();

        const reopened = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
        await vi.waitFor(() => expect(readBodyProps()?.draftStore.get().name).toBe('Recovered owner draft'));
        expect(readBodyProps()?.createOwnerField).toMatchObject({ props: { owner } });
        await act(async () => { readBodyProps()!.onSave!(); });
        await waitForHomeGovernance(() => expect(boundary.creates).toHaveLength(1));
        expect(boundary.creates.map(request => request.owner)).toEqual([owner]);
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        await expect(getWorkflowDefinition({ definitionId: boundary.creates[0]!.id })).resolves.toMatchObject({
            metadata: { title: 'Recovered owner draft' },
            access: owner === undefined ? 'owner' : 'admin',
        });
        await reopened.unmount();
    });

    it('uses the Team owner and desktop default view when an open editor changes to Team New', async () => {
        const definition = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        } });
        const boundary = await serveMountedDraftActionHome(definition);
        nativeRouteBoundary.width = 1280;
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await act(async () => readBodyProps()!.onChangeView('steps'));
        const teamCreation = { serverId: editorAccount!.home.id, teamId: workflowRouteTeam.id };
        const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed({ name: 'Team workflow', definition });
        await screen.update(<WorkflowEditorHostScreen source={{ kind: 'new', teamCreation, definitionDraftSeedId }} />);
        expect.soft(readBodyProps()?.view).toBe('flow');
        const owner = { kind: 'team', teamId: teamCreation.teamId };
        expect.soft(readBodyProps()?.createOwnerField).toMatchObject({ props: { owner } });
        await saveDirectlyFromUi();
        expect(boundary.creates).toEqual([expect.objectContaining({ owner })]);
        const definitionId = boundary.creates[0]!.id;
        await screen.unmount();
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        await expect(getWorkflowDefinition({ definitionId })).resolves.toMatchObject({
            definitionId, metadata: { title: 'Team workflow' }, access: 'admin',
        });
        const reopened = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} />);
        await vi.waitFor(() => expect(readBodyProps()?.draftStore.get().name).toBe('Team workflow'));
        expect(readBodyProps()?.view).toBe('flow');
        await reopened.unmount();
    });

    it.each([false, true])('uses the existing stack for editor Back, with a list fallback only for a deep link (hasHistory=%s)', async hasHistory => {
        routerSpy.canGoBack.mockReturnValue(hasHistory);
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        await act(async () => readBodyProps()!.onBack!());
        if (hasHistory) {
            expect(routerSpy.back).toHaveBeenCalledOnce();
            expect(routerSpy.replace).not.toHaveBeenCalled();
        } else {
            expect(routerSpy.back).not.toHaveBeenCalled();
            expect(routerSpy.replace).toHaveBeenCalledWith('/workflows');
        }
        await screen.unmount();
    });
    it.each(['menu', 'back', 'column', 'route'] as const)('guards %s departure from a changed new draft through the shell navigation owner', async (exit) => {
        const destinations: unknown[] = [];
        routerSpy.replace.mockImplementation((route) => {
            void runGuardedNavigation(() => { destinations.push(route); });
        });
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new', builtinId: 'builtin:plan-with-a-panel' }} />);
        const draft = readBodyProps()?.draftStore.get();
        if (!draft) throw new Error('Expected built-in draft');
        await act(async () => readBodyProps()?.onChange({ ...draft, name: 'Changed draft' }));
        const discard = readBodyProps()?.menuActions?.find((action) => action.id === 'discard');
        await act(async () => {
            if (exit === 'menu') discard?.onSelect();
            else if (exit === 'back') readBodyProps()?.onBack?.();
            else void runGuardedNavigation(() => { destinations.push(exit === 'column' ? '/workflows/builtin:keep-going' : '/settings'); });
        });
        const buttons = readAlert()?.buttons;
        expect(buttons?.some((button) => button.style === 'destructive')).toBe(true);
        await pressAlertButton('destructive');
        expect(destinations).toEqual([exit === 'column' ? '/workflows/builtin:keep-going' : exit === 'route' ? '/settings' : '/workflows']);
        expect(routerSpy.back).not.toHaveBeenCalled();
        expect(definitionActions.create).not.toHaveBeenCalled();
        await screen.unmount();
    });
    it('keeps the accepted draft and undo history when the first Save promotes its route, but resets on another definition or Account', async () => {
        const definition = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        } });
        definitionActions.create.mockResolvedValueOnce({ definitionId: SAVED_TRIGGER_WORKFLOW_ID,
            definition, access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Saved here' } });
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        const initial = readBodyProps()!.draftStore.get();
        await act(async () => readBodyProps()!.onChange({ ...initial, name: 'Saved here', inputs: definition.inputs,
            defaults: definition.defaults, blocks: definition.blocks, finalOutput: definition.finalOutput }, 'Build workflow'));
        await saveDirectlyFromUi();
        const accepted = readBodyProps()!.draftStore.get();
        const savedDefinitionId = createdDefinitionId();
        const hydration = createDeferred<WorkflowDefinitionGetResultV1>();
        definitionActions.get.mockReturnValueOnce(hydration.promise);
        await screen.update(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: savedDefinitionId }} />);
        expect(screen.findAllHostsByTestId('workflow-editor-loading')).toHaveLength(0);
        expect(definitionActions.get).not.toHaveBeenCalled();
        expect(readBodyProps()!.draftStore.get()).toBe(accepted);
        expect(readBodyProps()!.history?.undoLabel).toBe('Build workflow');
        await act(async () => readBodyProps()!.history!.undo());
        expect(readBodyProps()!.draftStore.get()).toBe(initial);
        expect(readBodyProps()!.saveStatus?.kind).toBe('unsaved');
        await act(async () => readBodyProps()!.history!.redo());
        expect(readBodyProps()!.draftStore.get()).toBe(accepted);
        expect(readBodyProps()!.saveStatus?.kind).toBe('saved');
        await act(async () => switchEditorAccountScope({ serverId: 'server-a', accountId: 'account-b' }));
        expect(screen.findAllHostsByTestId('workflow-editor-loading')).toHaveLength(1);
        await act(async () => hydration.resolve({ definitionId: savedDefinitionId, definition,
            access: 'view', revision: { headerVersion: 3, bodyVersion: 3 }, metadata: { title: 'Account B workflow' } }));
        expect(readBodyProps()!.draftStore.get().name).toBe('Account B workflow');
        expect(readBodyProps()!.history).toBeUndefined();
        definitionActions.get.mockResolvedValueOnce({ definitionId: '00000000-0000-4000-8000-000000000006', definition,
            access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Another definition' } });
        await screen.update(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: '00000000-0000-4000-8000-000000000006' }} />);
        expect(readBodyProps()!.draftStore.get().name).toBe('Another definition');
        expect(readBodyProps()!.history?.undoLabel).toBeNull();
        await screen.unmount();
    });
    it.each(['save again', 'open saved row'] as const)('keeps edits made during a first Save dirty and does not replace their draft (%s)', async nextAction => {
        const definition = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        } });
        const pending = createDeferred<WorkflowDefinitionGetResultV1>();
        definitionActions.create.mockReturnValueOnce(pending.promise);
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        const draft = readBodyProps()?.draftStore.get();
        if (!draft) throw new Error('Expected new draft');
        const submitted = { ...draft, name: 'Submitted', inputs: definition.inputs,
            defaults: definition.defaults, blocks: definition.blocks, finalOutput: definition.finalOutput };
        await act(async () => readBodyProps()?.onChange(submitted));
        await act(async () => readBodyProps()?.onSave?.());
        await act(async () => readBodyProps()?.onChange({ ...submitted, name: 'Still editing' }));
        await act(async () => pending.resolve({ definitionId: SAVED_TRIGGER_WORKFLOW_ID,
            definition, access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Submitted' } }));
        const savedDefinitionId = createdDefinitionId();
        expect(routerSpy.replace).not.toHaveBeenCalled();
        expect(getActiveUnsavedChangesGuard()?.isDirtyRef.current).toBe(true);
        expect(readBodyProps()?.draftStore.get().name).toBe('Still editing');
        expect(readBodyProps()?.saveStatus?.kind).toBe('unsaved');
        if (nextAction === 'save again') {
            const accepted = readBodyProps()!.draftStore.get();
            definitionActions.update.mockResolvedValueOnce({ definitionId: SAVED_TRIGGER_WORKFLOW_ID,
                definition, access: 'owner', revision: { headerVersion: 2, bodyVersion: 2 }, metadata: { title: 'Still editing' } });
            await act(async () => readBodyProps()!.onSave?.());
            expect(routerSpy.replace).toHaveBeenCalledWith(`/workflows/${savedDefinitionId}`);
            await screen.update(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: savedDefinitionId }} />);
            expect(readBodyProps()!.draftStore.get()).toBe(accepted);
            expect(definitionActions.get).not.toHaveBeenCalled();
        } else {
            definitionActions.get.mockResolvedValueOnce({ definitionId: SAVED_TRIGGER_WORKFLOW_ID,
                definition, access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Submitted' } });
            // Opening the saved row separately after choosing to discard the later
            // edits is not the clean first-Save continuation.
            await act(async () => getActiveUnsavedChangesGuard()?.onDiscard?.());
            await screen.update(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: savedDefinitionId }} />);
            expect(readBodyProps()?.draftStore.get().name).toBe('Submitted');
        }
        await screen.unmount();
    });
    it('opens a fresh new draft when leaving a promoted saved editor for the create route', async () => {
        const definition = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        } });
        definitionActions.create.mockResolvedValueOnce({ definitionId: SAVED_TRIGGER_WORKFLOW_ID,
            definition, access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Saved here' } });
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        const initial = readBodyProps()!.draftStore.get();
        await act(async () => readBodyProps()!.onChange({ ...initial, name: 'Saved here', inputs: definition.inputs,
            defaults: definition.defaults, blocks: definition.blocks, finalOutput: definition.finalOutput }, 'Build workflow'));
        await saveDirectlyFromUi();
        await screen.update(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: createdDefinitionId() }} />);
        await screen.update(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        expect(readBodyProps()!.draftStore.get().name).toBe('');
        expect(readBodyProps()!.draftStore.get().draftId).not.toBe(initial.draftId);
        expect(readBodyProps()!.history?.undoLabel).toBeNull();
        expect(readBodyProps()!.menuActions?.some((action) => action.id === 'discard')).toBe(true);
        await screen.unmount();
    });
    it('lets a Can-use recipient save personal triggers without editing the definition', async () => {
        initializePersonalWhereWriter();
        definitionActions.get.mockImplementationOnce(async ({ definitionId }) => ({ definitionId, access: 'view',
            definition: createWorkflowDefinitionFixture({ defaults: {
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            } }), revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Shared workflow' } }));
        editorAutomations.respondWith(method => method === 'POST' ? Response.json({ error: 'target_unavailable' }, { status: 503 }) : undefined);
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        expect(readBodyProps()?.documentPresentation?.editable).toBe(false);
        expect(readBodyProps()?.onSave).toBeTypeOf('function');
        const section = readBodyProps()?.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Missing personal triggers');
        await act(async () => readBodyProps()?.onChangeProjectTarget?.({ machineId: 'machine-1', directory: '/repo' }));
        await act(async () => section.props.onChangeDraft(editWorkflowTriggerDraft(section.props.draft, {
            kind: 'add', clientId: 'personal', trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } },
        })));
        expect(guardedDirtyStates.at(-1)).toBe(true);
        await saveDirectlyFromUi();
        expect(editorAutomations.creates).toEqual([expect.objectContaining({ workflowDefinitionId: SAVED_TRIGGER_WORKFLOW_ID })]);
        expect(definitionActions.update).not.toHaveBeenCalled();
        expect(definitionActions.create).not.toHaveBeenCalled();
        expect(readBodyProps()?.saveStatus?.kind).toBe('failed');
        await screen.unmount();
    });

    it.each(['while mounted', 'after unmount'] as const)('saves a Can-use recipient’s personal trigger after the owner pushes a Workflow revision %s', async (when) => {
        const boundary = await serveMountedDraftActionHome();
        boundary.artifact.ownerAccountId = 'other-owner';
        boundary.artifact.access = 'view';
        let screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await vi.waitFor(() => expect(readBodyProps()?.documentPresentation?.editable).toBe(false));
        await act(async () => readBodyProps()?.onChangeProjectTarget?.({ machineId: 'machine-a', directory: '/repo' }));
        const section = readBodyProps()?.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Missing personal triggers');
        const schedule = { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } as const;
        await act(async () => section.props.onChangeDraft(editWorkflowTriggerDraft(section.props.draft, {
            kind: 'add', clientId: 'personal', trigger: { kind: 'schedule', enabled: true, schedule },
        })));
        expect(guardedDirtyStates.at(-1)).toBe(true);

        const { getWorkflowDefinition, updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        if (when === 'after unmount') await screen.unmount();
        const original = await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID });
        boundary.artifact.access = 'owner';
        try {
            await updateWorkflowDefinition({ definitionId: original.definitionId, expectedRevision: original.revision,
                definition: original.definition, metadata: { title: 'Owner’s revised Workflow' } });
        } finally {
            boundary.artifact.access = 'view';
        }
        if (when === 'after unmount') {
            screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        } else {
            await act(async () => publishHomeAccountChange(boundary.scope.serverId, [SAVED_TRIGGER_WORKFLOW_ID], { changeKinds: ['artifact'] }));
        }
        await vi.waitFor(() => {
            expect(readBodyProps()?.draftStore.get().name).toBe('Owner’s revised Workflow');
            expect(readBodyProps()?.saveStatus?.kind).toBe('unsaved');
        });
        await saveDirectlyFromUi();
        expect(readBodyProps()?.saveStatus?.kind).toBe('saved');
        expect([...boundary.automations.values()]).toEqual([expect.objectContaining({
            workflowDefinitionId: SAVED_TRIGGER_WORKFLOW_ID, triggers: [expect.objectContaining({ schedule })],
        })]);
        expect(boundary.updates).toHaveLength(1);
        await screen.unmount();
    });

    it('offers Discard if a Can-use recipient’s trigger set changed while their draft was closed', async () => {
        const boundary = await serveMountedDraftActionHome();
        boundary.artifact.ownerAccountId = 'other-owner';
        boundary.artifact.access = 'view';
        const source = { kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID } as const;
        const screen = await renderScreen(<WorkflowEditorHostScreen source={source} />);
        await act(async () => readBodyProps()?.onChangeProjectTarget?.({ machineId: 'machine-a', directory: '/repo' }));
        const section = readBodyProps()?.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Missing personal triggers');
        await act(async () => section.props.onChangeDraft(editWorkflowTriggerDraft(section.props.draft, {
            kind: 'add', clientId: 'stale-personal', trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } },
        })));
        await screen.unmount();
        const incoming = createWorkflowAutomationDetailFixture({ id: '00000000-0000-4000-8000-000000000022',
            revision: 1, triggerId: '00000000-0000-4000-8000-000000000023', workflowDefinitionId: source.definitionId });
        boundary.automations.set(incoming.id, incoming);
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        await act(async () => publishHomeAccountChange(boundary.scope.serverId, [incoming.id],
            { feedPageConsumed: true, changeKinds: ['automation'] }));
        const reopened = await renderScreen(<WorkflowEditorHostScreen source={source} />);
        await vi.waitFor(() => expect(reopened.findByTestId('workflow-editor-recovery-discard')).not.toBeNull());
        await saveDirectlyFromUi();
        expect(boundary.requests.filter(isAutomationSetWrite)).toHaveLength(0);
        await reopened.pressByTestIdAsync('workflow-editor-recovery-discard');
        expect(reopened.findByTestId('workflow-editor-recovery-discard')).toBeNull();
        expect(readBodyProps()?.saveStatus?.kind).toBe('saved');
        expect(readBodyProps()?.hasTriggerRow?.('stale-personal')).toBe(false);
        expect(boundary.automations.get(incoming.id)).toEqual(incoming);
        expect(boundary.updates).toHaveLength(0);
        await reopened.unmount();
    });

    it('discards personal trigger and placement edits in place for a Can-use recipient', async () => {
        const boundary = await serveMountedDraftActionHome();
        boundary.artifact.ownerAccountId = 'other-owner';
        boundary.artifact.access = 'view';
        const source = { kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID } as const;
        const screen = await renderScreen(<WorkflowEditorHostScreen source={source} />);
        const baseline = readBodyProps()!.draftStore.get();
        const section = readBodyProps()?.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Missing personal triggers');
        await act(async () => readBodyProps()?.onChangeProjectTarget?.({ machineId: 'machine-a', directory: '/repo' }));
        await act(async () => section.props.onChangeDraft(editWorkflowTriggerDraft(section.props.draft, {
            kind: 'add', clientId: 'personal', trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } },
        })));
        expect(readBodyProps()?.saveStatus?.kind).toBe('unsaved');

        const discard = readBodyProps()?.menuActions?.find(action => action.id === 'discardChanges');
        expect(discard).toBeDefined();
        await act(async () => discard!.onSelect());
        expect(readBodyProps()?.draftStore.get()).toEqual(baseline);
        expect(readBodyProps()?.saveStatus?.kind).toBe('saved');
        expect(readBodyProps()?.projectTarget).toBeNull();
        expect(readBodyProps()?.hasTriggerRow?.('personal')).toBe(false);
        expect(readBodyProps()?.history).toBeUndefined();
        expect(boundary.updates).toHaveLength(0);
        expect(boundary.requests.filter(isAutomationSetWrite)).toHaveLength(0);
        await screen.unmount();
    });

    it('copies a Can-use Workflow once to the chosen owner and leaves the source and triggers alone', async () => {
        const definition = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        } });
        const metadata = { title: 'Shared workflow', description: 'Portable purpose' };
        definitionActions.get.mockImplementationOnce(async ({ definitionId }) => ({ definitionId, access: 'view',
            definition, revision: { headerVersion: 1, bodyVersion: 1 }, metadata }));
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        const copyTo = readBodyProps()?.menuActions?.find(action => action.id === 'copyTo');
        expect(copyTo).toBeDefined();
        await act(async () => copyTo?.onSelect());
        expect(definitionActions.create).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('artifact-copy-destination:yours');
        definitionActions.create.mockImplementationOnce(async request => ({
            definitionId: request.definitionId, access: 'owner', definition: WorkflowDefinitionV1Schema.parse(request.definition),
            metadata: request.metadata, revision: { headerVersion: 1, bodyVersion: 1 },
        }));
        await screen.pressByTestIdAsync('artifact-copy-destination.copy');
        expect(definitionActions.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ definition,
            metadata: { ...metadata, title: t('workflows.copyName', { name: metadata.title }) } }));
        expect(definitionActions.update).not.toHaveBeenCalled();
        expect(editorAutomations.creates).toHaveLength(0);
        await screen.unmount();
    });
    it('shares labelled history across removal, example insertion and agent rename, preserving Save and clearing redo on edits', async () => {
        const base = { definitionId: SAVED_TRIGGER_WORKFLOW_ID, definition: createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        } }),
            revision: { headerVersion: 4, bodyVersion: 8 }, metadata: { title: 'Saved', description: 'Original purpose' }, changedBlockIds: [] };
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: base.definitionId, agentRevision: base }} />);
        const original = readBodyProps()!.draftStore.get();
        const removed = removeWorkflowBlock(original, original.blocks[0]!.id);
        await act(async () => readBodyProps()!.onChange(removed.draft));
        const inserted = insertWorkflowStarterExample(readBodyProps()!.draftStore.get(), WORKFLOW_STARTER_EXAMPLES_V1[0]!, 'Example');
        await act(async () => readBodyProps()!.onChange(inserted.draft, 'Insert example'));
        expect(readBodyProps()!.history?.undoLabel).toBe('Insert example');
        await act(async () => readBodyProps()!.history!.undo());
        expect(readBodyProps()!.draftStore.get()).toEqual(removed.draft);
        expect(readBodyProps()!.history?.undoLabel).toBe(t('workflows.a11y.removed', { block: t('workflows.editor.addStep'), total: 0 }));
        await act(async () => readBodyProps()!.history!.undo());
        expect(readBodyProps()!.draftStore.get()).toEqual(original);
        const renamed = { ...base, revision: { headerVersion: 5, bodyVersion: 9 }, metadata: { title: 'Agent rename', description: 'Agent purpose' }, changedBlockIds: ['step-1'] };
        // The agent revision is a committed Home fact, not only a route seed.
        definitionActions.get.mockResolvedValue({ definitionId: renamed.definitionId, definition: renamed.definition,
            metadata: renamed.metadata, revision: renamed.revision, access: 'owner' } satisfies WorkflowDefinitionGetResultV1);
        await screen.update(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: base.definitionId, agentRevision: renamed }} />);
        expect(readBodyProps()!.draftStore.get().name).toBe('Agent rename');
        expect(readBodyProps()!.description).toBe('Agent purpose');
        expect(readBodyProps()!.history?.redoLabel).toBeNull();
        await act(async () => readBodyProps()!.history!.undo());
        expect(readBodyProps()!.draftStore.get()).toEqual(original);
        expect(readBodyProps()!.description).toBe('Original purpose');
        expect(readBodyProps()!.saveStatus?.kind).toBe('unsaved');
        await act(async () => readBodyProps()!.history!.redo());
        expect(readBodyProps()!.draftStore.get().name).toBe('Agent rename');
        expect(readBodyProps()!.saveStatus?.kind).toBe('saved');
        await act(async () => readBodyProps()!.history!.undo());
        definitionActions.update.mockResolvedValue({ definitionId: base.definitionId, definition: base.definition, access: 'owner',
            metadata: base.metadata, revision: { headerVersion: 6, bodyVersion: 10 } });
        await act(async () => readBodyProps()!.onSave?.());
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(readBodyProps()!.saveStatus?.kind).toBe('saved');
        });
        expect(definitionActions.update).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: renamed.revision,
            metadata: { title: 'Saved', description: 'Original purpose' } }));
        expect(readBodyProps()!.history?.redoLabel).not.toBeNull();
        expect(readBodyProps()!.saveStatus?.kind).toBe('saved');
        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'My rename' }, 'Rename'));
        expect(readBodyProps()!.history?.redoLabel).toBeNull();
    });

    it('groups typed text and undoes metadata and targets in one source-local history', async () => {
        await serveMountedDraftActionHome();
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        const original = readBodyProps()!.draftStore.get();
        await act(async () => readBodyProps()!.onChange({ ...original, name: 'Typ' }, 'Name', false));
        expect(readBodyProps()!.history?.undoLabel).toBe('Name');
        await act(async () => readBodyProps()!.onChange({ ...original, name: 'Typing' }, 'Name', false));
        await act(async () => readBodyProps()!.onCommitChange?.());
        expect(readBodyProps()!.history?.undoLabel).toBe('Name');
        await act(async () => readBodyProps()!.onChangeDescription?.('Purpose'));
        await act(async () => readBodyProps()!.onCommitChange?.());
        await act(async () => readBodyProps()!.onChangeProjectTarget?.({ machineId: 'machine-1', directory: '/project' }));
        await act(async () => readBodyProps()!.onChangeExecutionTarget?.('detached_run'));
        await act(async () => readBodyProps()!.history!.undo());
        expect(readBodyProps()!.executionTarget).toBe('session');
        await act(async () => readBodyProps()!.history!.undo());
        expect(readBodyProps()!.projectTarget).toBeNull();
        await act(async () => readBodyProps()!.history!.undo());
        expect(readBodyProps()!.description).toBe('');
        await act(async () => readBodyProps()!.history!.undo());
        expect(readBodyProps()!.draftStore.get().name).toBe(original.name);
        await screen.update(<WorkflowEditorHostScreen source={{ kind: 'new', exampleKey: WORKFLOW_STARTER_EXAMPLES_V1[0]!.key }} />);
        expect(readBodyProps()!.history?.undoLabel).toBeNull();
        expect(readBodyProps()!.history?.redoLabel).toBeNull();
    });

    it('orders trigger edits with document edits instead of owning a separate trigger history', async () => {
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        const readSection = () => {
            const section = readBodyProps()!.triggersSection;
            if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Expected trigger editor');
            return section.props;
        };
        const trigger = { kind: 'schedule', enabled: true, schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } } as const;
        await act(async () => readSection().onChangeDraft(editWorkflowTriggerDraft(readSection().draft, { kind: 'add', clientId: 'schedule-1', trigger })));
        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'After trigger' }, 'Rename'));
        await act(async () => readBodyProps()!.history!.undo());
        expect(readBodyProps()!.draftStore.get().name).toBe('');
        expect(readSection().draft.adds).toHaveLength(1);
        await act(async () => readBodyProps()!.history!.undo());
        expect(readSection().draft.adds).toHaveLength(0);
        await act(async () => readBodyProps()!.history!.redo());
        expect(readSection().draft.adds).toEqual([{ clientId: 'schedule-1', trigger }]);
    });

    it.each([
        { pushFirst: false, fromHistory: false, peerRefresh: false, delayedReceipt: false },
        { pushFirst: true, fromHistory: false, peerRefresh: false, delayedReceipt: false },
        { pushFirst: false, fromHistory: true, peerRefresh: false, delayedReceipt: false },
        { pushFirst: true, fromHistory: false, peerRefresh: true, delayedReceipt: false },
        { pushFirst: true, fromHistory: false, peerRefresh: false, delayedReceipt: true },
    ])('reconciles a serialized MCP edit receipt (Home push first=$pushFirst, reopened from history=$fromHistory, then peer refresh=$peerRefresh, delayed receipt=$delayedReceipt)', async ({ pushFirst, fromHistory, peerRefresh, delayedReceipt }) => {
        const boundary = await serveMountedDraftActionHome();
        const [{ registerHappierMcpBuiltInTools }, { createActionToolExecutorBridge },
            { createActionExecutor, createWorkflowDefinitionActions, createWorkflowActionExecutor, createRoleSourceReaderV1 },
            { normalizeRawMessage, RawRecordSchema },
            { WorkflowDefinitionEditRequestV1Schema, WorkflowDefinitionEditResultV1Schema }] = await Promise.all([
            import('../../../../../cli/src/mcp/server/registerHappierMcpBuiltInTools'),
            import('../../../../../cli/src/agent/tools/happierTools/createActionToolExecutorBridge'),
            import('@happier-dev/protocol'), import('@happier-dev/session-core/raw'),
            import('@happier-dev/protocol/workflows/actionsV1'),
        ]);
        const sessionId = 'authoring-session';
        getStorage().getState().applySessions([createSessionFixture({ id: sessionId, seq: 0 })]);
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const originalSaved = await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID });
        // A transcript seed holds its exact revision until the next receipt. The ordinary
        // saved editor with a pinned Side Chat receives the Home change before the receipt.
        const agentRevisionSeedId = pushFirst || fromHistory
            ? undefined : storeWorkflowAgentRevision({ ...originalSaved, changedBlockIds: [] }, sessionId);
        const presentation = createSideChatPresentation(boundary.scope.serverId, true);
        const sessionRef = { serverId: boundary.scope.serverId, sessionId };
        const record = { kind: 'workflow', id: SAVED_TRIGGER_WORKFLOW_ID } as const;
        if (pushFirst) presentation.open(sessionRef, record);
        const editor = <WorkflowEditorHostScreen source={{ kind: 'saved',
            definitionId: SAVED_TRIGGER_WORKFLOW_ID, agentRevisionSeedId }} />;
        const pathname = `/workflows/${SAVED_TRIGGER_WORKFLOW_ID}`;
        const destination = (visible: boolean) => <DestinationInstanceHost tabId="authoring-saved-editor"
            ref={{ kind: 'workflows', params: { workspacePathname: pathname } }} pathname={pathname} focused={visible} visible={visible}
            navigation={{ push: routerSpy.push, replace: routerSpy.replace, back: routerSpy.back, canGoBack: routerSpy.canGoBack }}>
            {editor}
        </DestinationInstanceHost>;
        const screen = await renderRunEditor(peerRefresh ? destination(true) : editor, presentation);
        if (fromHistory) {
            await act(async () => {
                presentation.open(sessionRef, record);
            });
        }
        const original = readBodyProps()!.draftStore.get();
        const originalDraftRevision = readBodyProps()!.mountedDraftActions!.getSnapshot()!.draftRevision;
        const editedBlockId = original.blocks[0]!.id;
        const input = WorkflowDefinitionEditRequestV1Schema.parse({ definitionId: SAVED_TRIGGER_WORKFLOW_ID,
            expectedRevision: originalSaved.revision,
            ops: [{ kind: 'set_step_prompt', blockId: editedBlockId, text: 'Edited through the real MCP Action' }] });
        // READY195's Muse caller supplied JSON-string operands inside action_execute.input.
        // This is external Agent input, not a saved-result fixture; dispatch parses it for real.
        const args = { actionId: 'workflow.definition.edit', input: JSON.stringify(input) };
        const callId = 'serialized-workflow-edit';
        const publish = (seq: number, type: 'assistant' | 'user', content: unknown[]) => {
            const raw = RawRecordSchema.parse({ role: 'agent', content: { type: 'output',
                data: { type, uuid: `receipt-${seq}`, message: { role: type, content } } } });
            const normalized = normalizeRawMessage(`receipt-${seq}`, null, seq, raw, { seq, messageRole: 'agent' });
            if (!normalized) throw new Error('Expected the real transcript normalizer to accept the MCP event');
            getStorage().getState().applyMessages(sessionId, [normalized]);
        };
        await act(async () => publish(1, 'assistant', [{ type: 'tool_use', id: callId, name: 'mcp__happier__action_execute', input: args }]));
        const [{ captureLazyActionAccountContext }, { createActionExecutorBoundaryFixture },
            { resolveCliAgentStartContextV1 }, { getServerFeaturesSnapshot },
            { resolveRuntimeFeatureDecisionFromSnapshot }] = await Promise.all([
            import('@/sync/ops/actions/actionAccountContext'), import('@/dev/testkit/fixtures/actionExecutorBoundary'),
            import('../../../../../cli/src/session/actions/resolveCliAgentStartContextV1'),
            import('@/sync/api/capabilities/serverFeaturesClient'), import('@/sync/domains/features/featureDecisionRuntime'),
        ]);
        const account = await captureLazyActionAccountContext(boundary.scope.serverId);
        const settings = await account.readSettings();
        const roleSourceInventory = await createRoleSourceReaderV1({})();
        const agentTarget = original.defaults!.agentTarget!;
        // The shared definition owner is the CLI producer too. Its real Artifact adapter
        // writes the same HTTP boundary observed by the mounted editor; only remote Machine
        // availability is supplied here. Materialization and permission admission stay real.
        const definitions = createWorkflowDefinitionActions({ artifactStore: account.workflowArtifacts,
            encodeListCursor: account.encodeArtifactListCursor,
            resolveMaterializer: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
        });
        const workflowAction = createWorkflowActionExecutor({ definitions,
            isWorkflowFeatureEnabled: async () => resolveRuntimeFeatureDecisionFromSnapshot({ featureId: 'workflows', settings,
                snapshot: await getServerFeaturesSnapshot({ serverId: account.serverId }) })?.state === 'enabled',
            runs: { execute: async () => { throw new Error('Unexpected Workflow run transport'); } },
        });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({ workflowAction,
            resolveAgentStartContext: async () => resolveCliAgentStartContextV1({ sessionId, machineId: 'machine-a', directory: '/repo',
                backendTarget: agentTarget, metadata: {}, appliedChildSelection: { status: 'applied',
                    backendTarget: agentTarget, modelId: null, connectedServices: null },
                starterDepth: 0, turnDepth: 0, callerPermissionMode: 'default', settings,
                accountRoleOverrides: { status: 'ready', overrides: {} }, roleSourceInventory }),
        }));
        // Session MCP uses the Agent surface (createHappierMcpServer), so the
        // authenticated host snapshot supplies its permission ceiling and depth.
        const bridge = createActionToolExecutorBridge({ surface: 'agent', executor,
            resolveCallerPermissionMode: () => 'default', sessionAgentSpawnPolicyV1: { v: 1 } });
        type Registrar = import('../../../../../cli/src/mcp/server/registerHappierMcpBuiltInTools').ToolRegistrar;
        const handlers = new Map<string, Parameters<Registrar['registerTool']>[2]>();
        // The MCP registration/transport boundary captures real handlers and their serialized reply.
        registerHappierMcpBuiltInTools({ registerTool: (name, _metadata, handler) => { handlers.set(name, handler); } }, {
            sessionId, surface: 'agent', deps: { ...bridge,
                changeTitle: async () => { throw new Error('Unexpected title tool'); },
                resolveActionOptions: request => bridge.resolveActionOptions(request, sessionId),
            },
        });
        const execute = handlers.get('action_execute');
        if (!execute) throw new Error('The real MCP inventory did not register action_execute');
        const receipt = await execute(args);
        expect(receipt.isError, JSON.stringify(receipt)).toBe(false);
        const text = receipt.content.find(part => part.type === 'text');
        if (!text || text.type !== 'text') throw new Error('Expected the MCP text serializer');
        const saved = WorkflowDefinitionEditResultV1Schema.parse(JSON.parse(text.text));
        expect(saved.revision).toEqual({ headerVersion: 2, bodyVersion: 2 });
        expect(saved.changedBlockIds).toEqual([editedBlockId]);
        expect(boundary.updates).toHaveLength(1);
        if (delayedReceipt) {
            const { updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
            const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
            await act(async () => readBodyProps()!.onChange({ ...original, name: 'Local edit' }));
            const publishPeerSave = async (expectedRevision: typeof saved.revision, title: string) => {
                const peer = await updateWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID, expectedRevision,
                    definition: saved.definition, metadata: { ...saved.metadata, title } });
                await act(async () => publishHomeAccountChange(boundary.scope.serverId, [SAVED_TRIGGER_WORKFLOW_ID], { changeKinds: ['artifact'] }));
                await vi.waitFor(() => expect(readBodyProps()!.saveConflict).toMatchObject({
                    currentRevision: peer.revision, currentDraft: { name: title },
                }));
                return peer.revision;
            };

            const peerRevision = await publishPeerSave(saved.revision, 'Peer revision 3');
            expect(peerRevision).toEqual({ headerVersion: 3, bodyVersion: 3 });
            await screen.pressByTestIdAsync('workflow-editor-compare');
            await screen.pressByTestIdAsync('workflow-editor-comparison-sheet-technical');
            expect(screen.getTextContent()).toContain('h3 · b3');

            await act(async () => publish(2, 'user', [{ type: 'tool_result', tool_use_id: callId,
                content: receipt.content, is_error: receipt.isError }]));
            expect(screen.getTextContent()).toContain('h3 · b3');
            expect(screen.getTextContent()).toContain('Peer revision 3');
            expect(readBodyProps()!.draftStore.get()!.name).toBe('Local edit');

            await publishPeerSave(peerRevision, 'Peer revision 4');
            expect(screen.getTextContent()).toContain('h4 · b4');
            expect(screen.getTextContent()).toContain('Peer revision 4');
            expect(readBodyProps()!.draftStore.get()!.name).toBe('Local edit');
            account.dispose();
            await screen.unmount();
            return;
        }
        if (pushFirst) {
            const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
            await act(async () => publishHomeAccountChange(boundary.scope.serverId, [SAVED_TRIGGER_WORKFLOW_ID], { changeKinds: ['artifact'] }));
            await vi.waitFor(() => expect(readBodyProps()!.draftStore.get().blocks[0])
                .toMatchObject({ document: { text: 'Edited through the real MCP Action' } }));
            expect(screen.findHostByTestId('workflow-editor-compare')).toBeNull();
        }
        await act(async () => publish(2, 'user', [{ type: 'tool_result', tool_use_id: callId,
            content: receipt.content, is_error: receipt.isError }]));
        expect(readBodyProps()!.mountedDraftActions!.getSnapshot()!.draftRevision).toBeGreaterThan(originalDraftRevision);
        expect(readBodyProps()!.draftStore.get().blocks[0]).toMatchObject({ document: { text: 'Edited through the real MCP Action' } });
        expect(readBodyProps()!.highlightedBlockIds).toEqual(saved.changedBlockIds);
        expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved', byAgent: true });
        await screen.pressByTestIdAsync('workflow-editor-compare');
        await screen.pressByTestIdAsync('workflow-editor-comparison-sheet-technical');
        const comparedDocuments = screen.findAll(node => typeof node.type === 'string' && node.props.selectable === true)
            .map(node => String(node.props.children)).filter(text => text.startsWith('{')).map(text => JSON.parse(text));
        expect(comparedDocuments).toEqual([
            expect.objectContaining({ blocks: originalSaved.definition.blocks }),
            expect.objectContaining({ blocks: saved.definition.blocks }),
        ]);
        expect(boundary.updates).toHaveLength(1);
        await screen.pressByTestIdAsync('workflow-editor-compare');
        await act(async () => readBodyProps()!.history!.undo());
        expect(readBodyProps()!.draftStore.get()).toEqual(original);
        expect(readBodyProps()!.saveStatus?.kind).toBe('unsaved');
        await act(async () => readBodyProps()!.history!.redo());
        expect(readBodyProps()!.draftStore.get().blocks[0]).toMatchObject({ document: { text: 'Edited through the real MCP Action' } });
        await act(async () => readBodyProps()!.history!.undo());
        expect(readBodyProps()!.draftStore.get()).toEqual(original);
        // Undo stays local; saving it uses the agent's acknowledged revision rather than stale CAS.
        expect(boundary.updates).toHaveLength(1);
        if (peerRefresh) {
            await act(async () => readBodyProps()!.history!.redo());
            expect(readBodyProps()!.saveStatus?.kind).toBe('saved');
            const { updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
            const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
            let revision = saved.revision;
            const peerSave = async (version: number) => {
                const updated = await updateWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID, expectedRevision: revision,
                    definition: saved.definition, metadata: { ...saved.metadata, title: `Peer revision ${version}` } });
                revision = updated.revision;
                expect(revision).toEqual({ headerVersion: version, bodyVersion: version });
            };

            await screen.update(destination(false));
            for (const version of [3, 4, 5, 6]) await peerSave(version);
            await screen.update(destination(true));
            await vi.waitFor(() => expect(readBodyProps()!.draftStore.get()!.name).toBe('Peer revision 6'));
            expect(readBodyProps()!.highlightedBlockIds).toEqual([]);
            expect(readBodyProps()!.saveStatus).not.toMatchObject({ byAgent: true });

            await peerSave(7);
            await act(async () => publishHomeAccountChange(boundary.scope.serverId, [SAVED_TRIGGER_WORKFLOW_ID], { changeKinds: ['artifact'] }));
            await vi.waitFor(() => expect(readBodyProps()!.draftStore.get()!.name).toBe('Peer revision 7'));

            await peerSave(8);
            await act(async () => publishHomeAccountChange(boundary.scope.serverId, undefined, { source: 'connected', changesCatchUp: true }));
            await vi.waitFor(() => expect(readBodyProps()!.draftStore.get()!.name).toBe('Peer revision 8'));

            await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get()!, name: 'Local edit' }));
            await peerSave(9);
            boundary.setReadUnavailable(true);
            await act(async () => publishHomeAccountChange(boundary.scope.serverId, [SAVED_TRIGGER_WORKFLOW_ID], { changeKinds: ['artifact'] }));
            await waitForHomeGovernance(() => expect(screen.findByTestId('workflow-editor-error-action')).not.toBeNull());
            boundary.setReadUnavailable(false);
            await screen.pressByTestIdAsync('workflow-editor-error-action');
            await vi.waitFor(() => expect(readBodyProps()!.saveConflict).toMatchObject({
                currentRevision: { headerVersion: 9, bodyVersion: 9 }, currentDraft: { name: 'Peer revision 9' },
            }));
            expect(readBodyProps()!.draftStore.get()!.name).toBe('Local edit');
        } else {
            await saveDirectlyFromUi();
            expect(boundary.updates[1]).toMatchObject({ expectedHeaderVersion: saved.revision.headerVersion,
                expectedBodyVersion: saved.revision.bodyVersion });
            expect((await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID })).revision)
                .toEqual({ headerVersion: 3, bodyVersion: 3 });
        }
        account.dispose();
        await screen.unmount();
    });

    it.each([false, true])('opens the exact agent-returned revision despite clock skew (delayed history=%s)', async (delayedHistory) => {
        getStorage().setState({ sessionMessages: {}, sessions: {
            'author-session': createSessionFixture({ id: 'author-session', seq: 100 }),
        } });
        const definitionId = SAVED_TRIGGER_WORKFLOW_ID;
        const result = {
            definition: createWorkflowDefinitionFixture(),
            revision: { headerVersion: 4, bodyVersion: 8 },
            metadata: { title: 'Agent snapshot', description: 'Exact saved description' }, changedBlockIds: ['step-1'],
        };
        const { resolveTranscriptWorkflowDefinitionReference } = await import('@/components/sessions/transcript/references/transcriptWorkflowDefinitionReference');
        const agentRevision = resolveTranscriptWorkflowDefinitionReference(createToolCallMessageFixture({ tool: {
            ...createToolCallMessageFixture().tool,
            name: `mcp__happier__${getActionSpec('workflow.definition.edit').bindings?.mcpToolName}`,
            state: 'completed', input: { definitionId, expectedRevision: { headerVersion: 3, bodyVersion: 7 }, ops: [{ kind: 'rename', name: 'Agent snapshot' }] },
            result: { ok: true, result },
        } }).tool);
        if (!agentRevision) throw new Error('Expected exact edit receipt');
        const seedId = storeWorkflowAgentRevision(agentRevision, 'author-session');
        const newer = createToolCallMessageFixture({ seq: 99, tool: {
            ...createToolCallMessageFixture().tool,
            name: `mcp__happier__${getActionSpec('workflow.definition.update').bindings?.mcpToolName}`,
            state: 'completed', input: {}, completedAt: Date.now() + 86_400_000,
            result: { definitionId, access: 'owner', definition: agentRevision.definition,
                revision: { headerVersion: 9, bodyVersion: 9 }, metadata: { title: 'Newer, not selected' } },
        } });
        const publishHistory = () => getStorage().setState({ sessionMessages: { 'author-session': createSessionMessagesFixture({
            messageIdsOldestFirst: [newer.id], messagesById: { [newer.id]: newer }, isLoaded: true,
        }) } });
        if (!delayedHistory) publishHistory();
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId, agentRevisionSeedId: seedId }} />);
        if (delayedHistory) await act(async () => publishHistory());
        expect(readWorkflowAgentRevision(seedId)).toBeNull();
        expect(readBodyProps()?.draftStore.get().name).toBe('Agent snapshot');
        expect(readBodyProps()?.description).toBe('Exact saved description');
        expect(readBodyProps()?.highlightedBlockIds).toEqual(['step-1']);
        expect(definitionActions.get).toHaveBeenCalledWith({ definitionId });
        const next = { ...newer, seq: 101, id: 'post-open-update', tool: { ...newer.tool, id: 'post-open-update', completedAt: 1, result: { definitionId, access: 'owner', definition: agentRevision.definition,
            revision: { headerVersion: 10, bodyVersion: 10 }, metadata: { title: 'Saved after opening' } } } };
        await act(async () => getStorage().setState({ sessionMessages: { 'author-session': createSessionMessagesFixture({
            messageIdsOldestFirst: [next.id], messagesById: { [next.id]: next }, isLoaded: true,
        }) } }));
        expect(readBodyProps()?.draftStore.get().name).toBe('Saved after opening');
        expect(readBodyProps()?.highlightedBlockIds).toEqual([]);
        expect(readBodyProps()?.saveStatus).toMatchObject({ kind: 'saved', byAgent: true });
        expect(definitionActions.get).toHaveBeenCalledWith({ definitionId });
        const currentDraft = readBodyProps()?.draftStore.get();
        if (!currentDraft) throw new Error('Expected the clean agent reload');
        await act(async () => readBodyProps()?.onChange({ ...currentDraft, name: 'My unsaved edit' }));
        const changed = { ...next, seq: 102, id: 'second-post-open-update', tool: { ...next.tool, id: 'second-post-open-update', completedAt: 2, result: {
            ...next.tool.result, revision: { headerVersion: 11, bodyVersion: 11 }, metadata: { title: 'Another agent save' },
        } } };
        await act(async () => getStorage().setState({ sessionMessages: { 'author-session': createSessionMessagesFixture({
            messageIdsOldestFirst: [changed.id], messagesById: { [changed.id]: changed }, isLoaded: true,
        }) } }));
        expect(readBodyProps()?.draftStore.get().name).toBe('My unsaved edit');
        expect(readBodyProps()?.saveConflict?.currentDraft?.name).toBe('Another agent save');
        expect(readBodyProps()?.saveConflict?.currentRevision).toEqual({ headerVersion: 11, bodyVersion: 11 });
    });

    it.each([false, true])('observes an agent call completing after open below the sequence watermark (dirty=%s)', async (dirty) => {
        const definitionId = SAVED_TRIGGER_WORKFLOW_ID;
        const base = { definitionId, definition: createWorkflowDefinitionFixture(),
            revision: { headerVersion: 4, bodyVersion: 8 }, metadata: { title: 'Agent snapshot' }, changedBlockIds: [] };
        const input = { definitionId, expectedRevision: base.revision, definition: base.definition };
        const running = createToolCallMessageFixture({ id: 'running-at-open', seq: 98, tool: {
            ...createToolCallMessageFixture().tool,
            name: dirty ? 'mcp__happier__action_execute'
                : `mcp__happier__${getActionSpec('workflow.definition.update').bindings?.mcpToolName}`,
            state: 'running', input: dirty ? { actionId: 'workflow.definition.update', input } : input,
        } });
        const historical = createToolCallMessageFixture({ id: 'completed-before-open', seq: 99, tool: {
            ...running.tool, state: 'completed', completedAt: Date.now() + 86_400_000,
            result: { definitionId, access: 'owner', definition: base.definition, revision: { headerVersion: 9, bodyVersion: 9 }, metadata: { title: 'Historical save' } },
        } });
        const publish = (messages: readonly (typeof running)[]) => {
            const rows = dirty ? [createToolCallMessageFixture({ id: 'authoring-parent', seq: 96, children: [...messages] })] : messages;
            getStorage().setState({ sessionMessages: {
                'author-session': createSessionMessagesFixture({
                    messageIdsOldestFirst: rows.map((message) => message.id),
                    messagesById: Object.fromEntries(rows.map((message) => [message.id, message])), isLoaded: true,
                }),
            } });
        };
        getStorage().setState({ sessions: { 'author-session': createSessionFixture({ id: 'author-session', seq: 100 }) } });
        publish([running, historical]);
        const agentRevisionSeedId = storeWorkflowAgentRevision(base, 'author-session');
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId, agentRevisionSeedId }} />);
        expect(readBodyProps()?.draftStore.get().name).toBe('Agent snapshot');
        if (dirty) await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'My unsaved edit' }));

        const lateRunning = { ...running, id: 'older-call-hydrated-after-open', seq: 97 };
        await act(async () => publish([running, historical, lateRunning]));
        const lateCompleted = { ...lateRunning, tool: { ...lateRunning.tool, state: 'completed' as const, completedAt: 1,
            result: { definitionId, access: 'owner', definition: base.definition, revision: { headerVersion: 6, bodyVersion: 10 }, metadata: { title: 'Hydrated older call' } },
        } };
        await act(async () => publish([running, historical, lateCompleted]));
        expect(readBodyProps()?.draftStore.get().name).toBe(dirty ? 'My unsaved edit' : 'Agent snapshot');
        expect(readBodyProps()?.saveConflict).toBeNull();

        const saved: WorkflowDefinitionGetResultV1 = { definitionId, access: 'owner', definition: base.definition,
            revision: { headerVersion: 5, bodyVersion: 9 }, metadata: { title: 'Saved after opening' } };
        const completed = { ...running, tool: { ...running.tool, state: 'completed' as const, completedAt: 1, result: saved } };
        await act(async () => publish([completed, historical, lateCompleted]));
        if (dirty) {
            expect(readBodyProps()?.draftStore.get().name).toBe('My unsaved edit');
            expect(readBodyProps()?.saveConflict?.currentDraft?.name).toBe('Saved after opening');
            expect(readBodyProps()?.saveConflict?.currentRevision).toEqual(saved.revision);
        } else {
            expect(readBodyProps()?.draftStore.get().name).toBe('Saved after opening');
            expect(readBodyProps()?.saveStatus).toMatchObject({ kind: 'saved', byAgent: true });
            expect(readBodyProps()?.saveConflict).toBeNull();
        }
        expect(definitionActions.get).toHaveBeenCalledWith({ definitionId });

        const seedId = storeWorkflowAgentRevision({ ...base, metadata: { title: 'Another selected snapshot' } }, 'author-session');
        await screen.update(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId, agentRevisionSeedId: seedId }} />);
        expect(readBodyProps()?.draftStore.get().name).toBe('Another selected snapshot');
        expect(readBodyProps()?.saveConflict).toBeNull();
    });

    it('keeps dirty local edits when a newer agent revision arrives and offers the canonical conflict', async () => {
        const definitionId = SAVED_TRIGGER_WORKFLOW_ID;
        const base = { definitionId, definition: createWorkflowDefinitionFixture(),
            revision: { headerVersion: 4, bodyVersion: 8 }, metadata: { title: 'Saved' }, changedBlockIds: [] };
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId, agentRevision: base }} />);
        const original = readBodyProps()?.draftStore.get();
        if (!original) throw new Error('Expected exact saved snapshot');
        await act(async () => readBodyProps()?.onChange({ ...original, name: 'My local edit' }));
        const next = { ...base, metadata: { title: 'Agent rename' }, revision: { headerVersion: 5, bodyVersion: 9 },
            changedBlockIds: ['step-1'], savedBy: { kind: 'agent' as const, accountId: 'account-a' }, savedAt: 123_456 };
        await screen.update(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId, agentRevision: next }} />);
        expect(readBodyProps()?.draftStore.get().name).toBe('My local edit');
        expect(readBodyProps()?.saveConflict?.currentDraft?.name).toBe('Agent rename');
        expect(readBodyProps()?.saveConflict).toMatchObject({
            currentRevision: next.revision, savedBy: next.savedBy, savedAt: next.savedAt,
        });
        expect(readBodyProps()?.highlightedBlockIds ?? []).toEqual([]);
    });

    it('a clean agent reload uses returned IDs only and clears the tint on selection', async () => {
        const definitionId = SAVED_TRIGGER_WORKFLOW_ID;
        const base = { definitionId, definition: createWorkflowDefinitionFixture(),
            revision: { headerVersion: 4, bodyVersion: 8 }, metadata: { title: 'Saved' }, changedBlockIds: [] };
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId, agentRevision: base }} />);
        const next = { ...base, metadata: { title: 'New saved title' }, revision: { headerVersion: 5, bodyVersion: 9 }, changedBlockIds: ['step-1'] };
        await screen.update(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId, agentRevision: next }} />);
        expect(readBodyProps()?.draftStore.get().name).toBe('New saved title');
        expect(readBodyProps()?.highlightedBlockIds).toEqual(['step-1']);
        expect(readBodyProps()?.saveStatus).toMatchObject({ kind: 'saved', byAgent: true });
        await act(async () => readBodyProps()?.onSelectBlock('step-1'));
        expect(readBodyProps()?.highlightedBlockIds).toEqual([]);
    });
    it('Edit from a Create receipt starts a pinned Side Chat with the saved revision and preserves the local draft', async () => {
        await prepareSessionDraftPersistenceStorage();
        const definitionId = SAVED_TRIGGER_WORKFLOW_ID;
        const base = { definitionId, definition: createWorkflowDefinitionFixture(),
            revision: { headerVersion: 4, bodyVersion: 8 }, metadata: { title: 'Saved' }, changedBlockIds: [] };
        const agentRevisionSeedId = storeWorkflowAgentRevision(base, 'create-session');
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId, agentRevisionSeedId }} />);
        const draft = readBodyProps()?.draftStore.get();
        if (!draft) throw new Error('Expected saved draft');
        await act(async () => readBodyProps()?.onChange({ ...draft, name: 'Unsaved local name' }));
        // Wide: the header's quiet action, not a ⋯ item, and no modal (04 §4.6, §4.7).
        expect(readBodyProps()?.menuActions?.find((action) => action.id === 'agent')).toBeUndefined();
        await act(async () => readBodyProps()?.onEditWithAgent?.());
        expect(readCustomModal('workflow-agent-authoring-sheet')).toBeUndefined();
        expect(openSideChatSession).not.toHaveBeenCalled();
        expect(readBodyProps()?.draftStore.get().name).toBe('Unsaved local name');
        const authoringDraft = readSideChatDraft();
        expect(authoringDraft.recordRef).toEqual({ kind: 'workflow', id: definitionId });
        const seed = readNewSessionDraftProjectionFromRepository({ draftId: String(authoringDraft.params.draftId), scope: { serverId: 'server-a', accountId: 'account-a' } });
        // The person's text names the saved workflow only; its identity and revision ride the seed's
        // current-screen context, never the local draft (F2).
        expect(seed?.draft.input).toContain('name=Saved');
        expect(seed?.draft.input).not.toContain(definitionId);
        expect(seed?.draft.input).not.toContain('Unsaved local name');
        expect(seed?.draft.composerAttachmentSeeds?.[0]?.value).toMatchObject({
            value: { entity: { kind: 'workflow', label: 'Saved',
                reference: { definitionId, revision: { headerVersion: 4, bodyVersion: 8 } } } },
        });
        expect(JSON.stringify(seed?.draft.composerAttachmentSeeds)).not.toContain('Unsaved local name');
    });
    it('on a phone, Edit with an agent stays in ⋯ and presents the seeded Side Chat', async () => {
        nativeRouteBoundary.width = 390;
        await prepareSessionDraftPersistenceStorage();
        const definitionId = SAVED_TRIGGER_WORKFLOW_ID;
        const base = { definitionId, definition: createWorkflowDefinitionFixture(),
            revision: { headerVersion: 4, bodyVersion: 8 }, metadata: { title: 'Saved' }, changedBlockIds: [] };
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId, agentRevision: base }} />);
        expect(readBodyProps()?.onEditWithAgent).toBeUndefined();
        const edit = readBodyProps()?.menuActions?.find((action) => action.id === 'agent');
        expect(edit).toBeDefined();
        await act(async () => edit?.onSelect());
        expect(readSideChatDraft().recordRef).toEqual({ kind: 'workflow', id: definitionId });
    });
    it('keeps the authoring Session after Edit immediately following a new draft Save', async () => {
        await prepareSessionDraftPersistenceStorage();
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the editor Home lifetime');
        const presentation = createSideChatPresentation(lifetime.scope.serverId, true);
        const { registerSideChatActionOwner } = await import('@/components/sessions/sideChat/sideChatActionOwner');
        const release = registerSideChatActionOwner({ lifetime, presentation, isWindowPresented: () => true,
            open: async (target, record) => { presentation.open(target, record); return { status: 'applied' }; },
            close: presentation.close });
        try {
            const definition = createWorkflowDefinitionFixture({ defaults: {
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            } });
            definitionActions.create.mockResolvedValueOnce({ definitionId: SAVED_TRIGGER_WORKFLOW_ID,
                definition, access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Saved here' } });
            await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />, { presentation });
            const draft = readBodyProps()?.draftStore.get();
            if (!draft) throw new Error('Expected new draft');
            await act(async () => readBodyProps()?.onChange({ ...draft, name: 'Saved here', inputs: definition.inputs,
                defaults: definition.defaults, blocks: definition.blocks, finalOutput: definition.finalOutput }));
            await saveDirectlyFromUi();
            expect(definitionActions.create).toHaveBeenCalledOnce();
            expect(routerSpy.replace).toHaveBeenCalledWith(`/workflows/${encodeURIComponent(createdDefinitionId())}`);
            await act(async () => readBodyProps()?.onEditWithAgent?.());
            const authoringDraft = readSideChatDraft();
            const target = { sessionId: 'author-session', serverId: lifetime.scope.serverId };
            await act(async () => {
                presentation.open(target, authoringDraft.recordRef);
                authoringDraft.onCreated?.(target);
            });
            // A closed chat is still this Workflow's author: Edit brings it back.
            await act(async () => presentation.close(target.sessionId));
            await act(async () => readBodyProps()?.onEditWithAgent?.());
            expect(presentation.read()).toEqual([expect.objectContaining({ address: target, recordRef: authoringDraft.recordRef })]);
            expect(presentSideChatDraft).toHaveBeenCalledTimes(1);

            const otherRecord = { kind: 'workflow', id: '00000000-0000-4000-8000-000000000006' } as const;
            await act(async () => presentation.updateSessionBinding(target.sessionId, { savedPin: otherRecord }));
            await act(async () => presentation.close(target.sessionId));
            await act(async () => readBodyProps()?.onEditWithAgent?.());
            expect(presentSideChatDraft).toHaveBeenCalledTimes(2);
            expect(readSideChatDraft().recordRef).toEqual(authoringDraft.recordRef);
            expect(presentation.read()).toEqual([]);
        } finally { release(); }
    });
    it('does not attach a pending authoring Session to another editor source', async () => {
        await prepareSessionDraftPersistenceStorage();
        const boundary = await serveMountedDraftActionHome();
        const { getWorkflowDefinition, createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const original = await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID });
        const base = { ...original, changedBlockIds: [] };
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: base.definitionId, agentRevision: base }} />);
        await act(async () => readBodyProps()?.onEditWithAgent?.());
        const pending = readSideChatDraft();
        const second = { ...await createWorkflowDefinition({ definitionId: '00000000-0000-4000-8000-000000000006',
            definition: original.definition, metadata: { title: 'Second' } }), changedBlockIds: [] };
        await screen.update(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: second.definitionId, agentRevision: second }} />);
        await act(async () => pending.onCreated?.({ sessionId: 'author-session', serverId: boundary.scope.serverId }));
        expect(readBodyProps()?.draftStore.get().name).toBe('Second');
        await act(async () => readBodyProps()?.onEditWithAgent?.());
        expect(openSideChatSession).not.toHaveBeenCalled();
        expect(readSideChatDraft().recordRef).toEqual({ kind: 'workflow', id: second.definitionId });
    });
    it('keeps an unavailable saved trigger in its known query after removal instead of inventing inline membership', async () => {
        const set = { automationId: TRIGGER_SET_ID, revision: 3, enabled: true,
            health: 'source_unavailable' as const, triggers: [] };
        getStorage().getState().applyWorkflowTriggerSetPage({ queryKey: `workflow:${SAVED_TRIGGER_WORKFLOW_ID}`, sets: [set] });
        editorAutomations.rows.set(TRIGGER_SET_ID, createWorkflowAutomationDetailFixture({
            id: TRIGGER_SET_ID, revision: 3, workflowDefinitionId: SAVED_TRIGGER_WORKFLOW_ID,
        }));
        missingStoredArtifact = true;
        await renderScreen(<></>);
        const { removeWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
        await runDirectWorkflowAction(() => removeWorkflowTrigger({ automationId: TRIGGER_SET_ID, triggerId: 'trigger-1' }));
        expect(getStorage().getState().workflowTriggerSetIdsByQuery[`workflow:${SAVED_TRIGGER_WORKFLOW_ID}`]).toEqual([TRIGGER_SET_ID]);
        expect(getStorage().getState().workflowTriggerSetIdsByQuery.account_inline).toBeUndefined();
    });

    /**
     * A brand-new Workflow must be able to choose its Agent before Save or Run,
     * because the strict Workflow schema requires an effective one. The neutral
     * host contributes the incumbent Agent catalog for the selected Machine, and
     * every step prompt is scoped to that same Machine and project folder.
     */
    it('contributes the incumbent Agent catalog and the Machine composer scope to the editor', async () => {
        const scope = { serverId: 'server-a', accountId: 'account-a' };
        getStorage().setState({ settingsScope: scope });
        setEditorMachines([createMachineFixture({ metadata: {
            host: 'tester.local', happyCliVersion: '0.0.0-test', happyHomeDir: '/Users/tester/.happy-dev',
            homeDir: '/Users/me', platform: 'darwin',
        } })]);
        const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);

        await act(async () => readBodyProps()?.onChangeProjectTarget?.({
            machineId: 'machine-1',
            directory: '/Users/me/project',
        }));

        const agentTargets = readBodyProps()?.authoringFacts?.agentTargets ?? [];
        expect(agentTargets.length).toBeGreaterThan(0);
        for (const option of agentTargets) {
            expect(option.target.kind).toBe('agent');
            expect(option.target.identity.pluginId).toBeTruthy();
        }
        expect(readBodyProps()?.composerScope).toEqual({
            kind: 'machine',
            machineId: 'machine-1',
            serverId: 'server-a',
            directory: '/Users/me/project',
            machineHomeDir: '/Users/me',
        });
    });

    /**
     * Route hosts rebuild `source` on every render. Keying initialization on
     * that object identity re-created the draft continuously, which threw away
     * the prompt text and made an untouched editor read as dirty.
     */
    it('initializes one logical source exactly once across rerenders', async () => {
        const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
        // Every route host builds `source` inline, so a parent rerender hands
        // the editor a structurally identical but referentially new object.
        const host = () => <WorkflowEditorHostScreen source={{ kind: 'new' }} />;
        const screen = await renderScreen(host());
        const initialDraft = readBodyProps()?.draftStore.get();
        if (initialDraft === undefined) throw new Error('Expected the new Workflow draft');

        await act(async () => readBodyProps()?.onChange({
            ...initialDraft,
            blocks: [{
                ...initialDraft.blocks[0],
                document: { text: 'Analyze the repository', references: [], attachments: [] },
            }],
        } as never));
        await screen.update(host());
        await screen.update(host());

        expect(readBodyProps()?.draftStore.get().draftId).toBe(initialDraft.draftId);
        const firstBlock = readBodyProps()?.draftStore.get().blocks[0];
        if (firstBlock?.kind !== 'step') throw new Error('Expected the first Workflow block to be a step');
        expect(firstBlock.document.text).toBe('Analyze the repository');
    });

    it('keeps the web editor at the top when a neutral new draft opens', async () => {
        const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
        const host = () => <WorkflowEditorHostScreen source={{ kind: 'new' }} />;
        const screen = await renderScreen(host());
        await act(async () => {});
        expect(focusPromptSpy).not.toHaveBeenCalled();
        await screen.update(host());
        expect(focusPromptSpy).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('opens a neutral new draft on its List on a native phone, not on the first step', async () => {
        nativeRouteBoundary.platform = 'android';
        nativeRouteBoundary.width = 390;
        const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        const step = readBodyProps()?.draftStore.get().blocks[0];
        await vi.waitFor(() => expect(screen.findByTestId(`workflow-editor-step-${step!.id}-open`)).not.toBeNull());
        await act(async () => {});
        expect(screen.findByTestId('workflow-editor-step-io-back-line')).toBeNull();
        await screen.unmount();
    });

    /**
     * The pristine baseline must be the exact draft the editor started from. A
     * second construction has a different draft id, so an untouched editor
     * compares unequal and reports itself dirty.
     */
    it('treats an untouched new draft as pristine', async () => {
        const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        await act(async () => {});

        expect(guardedDirtyStates.at(-1)).toBe(false);
        expect(readBodyProps()?.saveStatus).toEqual({ kind: 'notSaved' });
        expect(screen.findByTestId('workflow-editor-save')).toBeNull();
        await screen.unmount();
    });

    /**
     * A brand-new workflow starts from the same Agent New Session would start
     * from (UX §2.3/J1) — and from nothing at all until that answer is real.
     *
     * The strict Workflow schema requires an effective Agent, so an empty
     * neutral draft is unrunnable; but the honest repair is the contextual
     * Agent for the exact selected Machine, not the bundled fallback, which is
     * what an unresolved projection can still produce.
     */
    describe('contextual Agent for a pristine neutral draft', () => {
        const selectMachine = async () => {
            await act(async () => readBodyProps()?.onChangeProjectTarget?.({
                machineId: 'machine-1',
                directory: '/Users/me/project',
            }));
            if (daemonProjection.resolves) await vi.waitFor(async () => {
                await act(async () => {});
                const entry = readCachedDaemonMergedProjectionCacheEntry({ machineId: 'machine-1', serverId: 'server-a' });
                expect(entry?.kind, JSON.stringify(entry && { kind: entry.kind, ...('reason' in entry ? { reason: entry.reason } : {}) })).toBe('ready');
            });
            if (daemonProjection.resolves) {
                const accountLifetime = captureActiveServerAccountScopeLifetime();
                if (!accountLifetime) throw new Error('Expected the contextual Agent Account');
                // The editor observes readiness already acquired by the ordinary Machine inventory.
                await act(async () => refreshMachineAgents({ serverId: 'server-a', machineId: 'machine-1', accountLifetime, agentId: 'claude' }));
            }
        };

        beforeEach(() => {
            setEditorMachines([createMachineFixture({ activeAt: Date.now(), metadata: {
                host: 'tester.local', happyCliVersion: '0.0.0-test', happyHomeDir: '/Users/tester/.happy-dev',
                homeDir: '/Users/me', platform: 'darwin',
            } })]);
            publishMachineActivityForTest(Object.values(getStorage().getState().machines));
        });

        it('names the folder home-relative wherever it states where the workflow runs (07 S4, copy rules)', async () => {
            const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
            const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
            await selectMachine();
            const section = readBodyProps()?.triggersSection as React.ReactElement<{ whereSummary: string | null }> | undefined;
            expect(section?.props.whereSummary).toMatch(/~\/project$/u);
            expect(section?.props.whereSummary).not.toContain('/Users/me');
            await screen.unmount();
        });

        it('adopts the contextual Agent once the exact Machine projection resolves, without editing the steps', async () => {
            const scope = { serverId: 'server-a', accountId: 'account-a' };
            getStorage().setState({ settingsScope: scope });
            daemonProjection.resolves = true;
            const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
            const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
            await selectMachine();
            // Projection readiness is an input to the real default owner;
            // its derived publication and the host's adoption settle afterwards.
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(readBodyProps()?.authoringFacts?.contextualDefaultAgentTarget).not.toBeNull();
                expect(readBodyProps()?.draftStore.get().defaults.agentTarget).toBeDefined();
            });

            const seeded = readBodyProps()?.draftStore.get().defaults.agentTarget;
            const offered = readBodyProps()?.authoringFacts?.agentTargets ?? [];
            expect(offered.length).toBeGreaterThan(0);
            expect(readBodyProps()?.authoringFacts?.contextualDefaultAgentTarget).not.toBeNull();
            expect(seeded).toBeDefined();
            // Only an Agent this Machine actually offers: seeding a target the
            // ingress normalizer would reject is the same defect with a nicer
            // chip label.
            expect(offered.some((option) => (
                option.target.identity.pluginId === seeded?.identity.pluginId
                && option.target.identity.localId === seeded?.identity.localId
            ))).toBe(true);
            expect(seeded).toEqual(readBodyProps()?.authoringFacts?.contextualDefaultAgentTarget);
            // Choosing the Machine is the person's change; the Agent it offers is not one.
            const section = readBodyProps()!.triggersSection;
            if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Missing trigger editor');
            expect(section.props.stepsUnsavedSource?.get()).toBe(false);

            await screen.unmount();
        });

        it.each(['trigger', 'definition'] as const)('keeps a copied %s engine valid when the contextual Agent resolves', async (kind) => {
            const scope = { serverId: 'server-a', accountId: 'account-a' };
            getStorage().setState({ settingsScope: scope });
            daemonProjection.resolves = true;
            const { buildTriggerTarget } = await import('../triggers/sessionTriggerForm');
            const target = buildTriggerTarget({ kind: 'sendPrompt', prompt: 'Review the changes', selection: {
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                modelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey: 'agent:happier.agent.claude/claude',
                    providerConnectionId: null, modelId: 'claude-haiku-4-5' } },
                connectedServices: { v: 2, bindingsByServiceId: { 'happier.agent.claude/claude-subscription': {
                    source: 'connected', selection: 'profile', profileId: 'connected-profile',
                } } },
            } }, 'account');
            if (target?.kind !== 'inline') throw new Error('Expected the prompt trigger producer');
            const { storeTriggerWorkflowSeed, buildTriggerWorkflowSeed } = await import('../triggers/triggerWorkflowSeed');
            const seed = buildTriggerWorkflowSeed(target, { scope: 'account', automationId: TRIGGER_SET_ID, expectedRevision: 1 });
            if (seed === null) throw new Error('Expected the trigger copy');
            const source = kind === 'trigger'
                ? { kind: 'new' as const, triggerWorkflowSeedId: storeTriggerWorkflowSeed(seed) }
                : { kind: 'new' as const, definitionDraftSeedId: storeWorkflowDefinitionDraftSeed({ name: 'Copied workflow', definition: seed.definition }) };
            const screen = await renderScreen(<WorkflowEditorHostScreen source={source} />);
            await selectMachine();
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(readBodyProps()?.authoringFacts?.contextualDefaultAgentTarget).toBeTruthy();
            });
            const draft = readBodyProps()?.draftStore.get();
            if (draft === undefined) throw new Error('Expected the copied draft');
            const { validateWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowAuthoring');
            expect(validateWorkflowEditorDraft(draft).issues).toEqual([]);
            expect(draft.defaults).toEqual(target.definition.defaults);
            await act(async () => readBodyProps()?.onChange({ ...draft, name: 'Copied prompt' }));
            await saveDirectlyFromUi();
            expect(definitionActions.create).toHaveBeenCalledWith(expect.objectContaining({
                definition: expect.objectContaining({ defaults: target.definition.defaults }),
            }));
            await screen.unmount();
        });

        it('preserves a reviewed capture through editor initialization, Save and reopen with a contextual Agent available', async () => {
            const scope = { serverId: 'server-a', accountId: 'account-a' };
            getStorage().setState({ settingsScope: scope });
            daemonProjection.resolves = true;
            const discussion = { serverId: scope.serverId, discussionId: 'capture-discussion' };
            const messageId = 'capture-answer';
            const reviewed = captureWorkflowDiscussionV1({ discussion, messageIds: [messageId], name: 'Captured pattern',
                choices: [{ messageId, role: 'step', participant: { kind: 'session',
                    session: { serverId: scope.serverId, sessionId: 'answering-session' } } }],
            }, [DiscussionOpenedMessageV1Schema.parse({ id: messageId, discussionId: discussion.discussionId,
                localId: null, seq: 1, authorAccountId: null, accountActor: null, producerV1: null,
                mentionedAccountIds: [], createdAt: 1, messageRef: { kind: 'discussion', discussion, messageId },
                content: { v: 1, parts: [{ t: 'text', text: 'A selected answer' }] },
            })]);
            expect(reviewed.status).toBe('ready');
            expect(reviewed.definition?.defaults).not.toHaveProperty('agentTarget');
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected the active capture Account');
            const entry = prepareWorkflowCaptureEditorEntry(reviewed, lifetime);
            if (!entry) throw new Error('Expected the capture editor handoff');
            // The editor names the captured Agent input after its step; everything else stays as reviewed.
            const opened = { ...reviewed.definition!, inputs: reviewed.definition!.inputs.map(input => input.inputType?.hostType !== 'agentParticipant' ? input
                : { ...input, presentation: { ...input.presentation, title: 'workflows.start.capture.session.agentFor(number=1)' } }) };
            expect(opened).not.toEqual(reviewed.definition);
            const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new',
                definitionDraftSeedId: entry.params.definitionDraftSeedId }} />);
            await selectMachine();
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(readBodyProps()?.authoringFacts?.contextualDefaultAgentTarget).toBeTruthy();
            });
            const { buildWorkflowDefinitionCandidate } = await import('@/sync/domains/workflows/workflowAuthoring');
            expect(buildWorkflowDefinitionCandidate(readBodyProps()!.draftStore.get())).toEqual(opened);
            await saveDirectlyFromUi();
            expect(definitionActions.create.mock.calls.at(-1)?.[0].definition).toEqual(opened);
            const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
            const reopened = await getWorkflowDefinition({ definitionId: createdDefinitionId() });
            expect(reopened.definition).toEqual(opened);
            await screen.unmount();
        });

        it('opens a failed-check example with deferred Event setup and leaves the workflow unsaved', async () => {
            getStorage().setState({ settingsScope: { serverId: 'server-a', accountId: 'account-a' } });
            const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new',
                exampleKey: 'investigate-failing-pr-check' }} />);
            await vi.waitFor(() => {
                const sentence = readBodyProps()?.triggersSentence;
                expect(sentence).toMatchObject({ props: { incomplete: { state: { pending: [{
                    when: { kind: 'pluginEvent', value: null,
                        eventRef: { pluginId: 'happier.scm.forge.github', localId: 'automation/pull-request-checks-failed-v1' } },
                }] } } } });
            });
            expect(readBodyProps()?.draftStore.get().blocks).toHaveLength(1);
            expect(definitionActions.create).not.toHaveBeenCalled();
            await screen.unmount();
        });

        it('preserves the weekly storage review template without injecting the contextual Agent', async () => {
            const scope = { serverId: 'server-a', accountId: 'account-a' };
            getStorage().setState({ settingsScope: scope });
            daemonProjection.resolves = true;
            const seed = createWeeklyStorageReviewWorkflowSeed({ name: 'Weekly storage review' });
            const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed(seed);
            const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId }} />);

            await selectMachine();
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(readBodyProps()?.authoringFacts?.contextualDefaultAgentTarget).toBeTruthy();
            });

            expect(readBodyProps()?.draftStore.get().name).toBe('Weekly storage review');
            expect(readBodyProps()?.draftStore.get().defaults).toEqual(seed.definition.defaults);
            expect(readBodyProps()?.draftStore.get().blocks[0]).not.toHaveProperty('execution.engine');
            await screen.unmount();
        });

        it.each(['copy', 'new-session', 'trigger', 'example', 'builtin'] as const)(
            'preserves authored defaults for the %s entry when the contextual Agent resolves', async (kind) => {
                const scope = { serverId: 'server-a', accountId: 'account-a' };
                getStorage().setState({ settingsScope: scope });
                daemonProjection.resolves = true;
                const seed = createWeeklyStorageReviewWorkflowSeed({ name: 'Authored workflow' });
                let definition = seed.definition;
                let source: WorkflowEditorSource;
                if (kind === 'copy') {
                    source = { kind: 'new', definitionDraftSeedId: storeWorkflowDefinitionDraftSeed(seed) };
                } else if (kind === 'new-session') {
                    const { storeNewSessionAutomationHandoffSeed } = await import('@/sync/domains/workflows/newSessionAutomationHandoffSeed');
                    const { buildWorkflowEditorDraftFromDefinition } = await import('@/sync/domains/workflows/workflowAuthoring');
                    source = { kind: 'new', newSessionDraftSeedId: storeNewSessionAutomationHandoffSeed({
                        name: seed.name, description: null, enabled: true, project: null, triggers: [],
                        draft: buildWorkflowEditorDraftFromDefinition({ draftId: 'session-seed', ...seed }),
                    }) };
                } else if (kind === 'trigger') {
                    const { storeTriggerWorkflowSeed } = await import('../triggers/triggerWorkflowSeed');
                    source = { kind: 'new', triggerWorkflowSeedId: storeTriggerWorkflowSeed({ definition,
                        retarget: { scope: 'account', automationId: TRIGGER_SET_ID, expectedRevision: 1 } }) };
                } else if (kind === 'example') {
                    const example = WORKFLOW_STARTER_EXAMPLES_V1[0];
                    definition = example.definition;
                    source = { kind: 'new', exampleKey: example.key };
                } else {
                    const { getBuiltinWorkflowCatalogV1 } = await import('@happier-dev/protocol/workflows/builtins/catalog');
                    const builtin = getBuiltinWorkflowCatalogV1()[0];
                    if (!builtin) throw new Error('Expected a built-in authoring source');
                    definition = builtin.definition;
                    source = { kind: 'new', builtinId: builtin.id };
                }
                const screen = await renderScreen(<WorkflowEditorHostScreen source={source} />);
                await selectMachine();
                await waitForHomeGovernance(async () => {
                    await flushHookEffects();
                    expect(readBodyProps()?.authoringFacts?.contextualDefaultAgentTarget).toBeTruthy();
                });
                expect(readBodyProps()?.draftStore.get().defaults).toEqual(definition.defaults);
                await screen.unmount();
            },
        );

        it('leaves the draft honestly unresolved when no projection can name an Agent', async () => {
            daemonProjection.resolves = false;
            const { validateWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowAuthoring');
            const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
            const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);

            await selectMachine();
            await act(async () => {});

            expect(readBodyProps()?.authoringFacts?.contextualDefaultAgentTarget ?? null).toBeNull();
            expect(readBodyProps()?.draftStore.get().defaults.agentTarget).toBeUndefined();

            // And the draft still says so: an unresolved Agent is refused by the
            // canonical validator rather than papered over at the chip.
            const draft = readBodyProps()?.draftStore.get();
            if (draft === undefined) throw new Error('Expected the new Workflow draft');
            const withPrompt = {
                ...draft,
                name: 'Review',
                blocks: [{
                    ...draft.blocks[0],
                    document: { text: 'Analyze the repository', references: [], attachments: [] },
                }],
            } as typeof draft;
            const validation = validateWorkflowEditorDraft(withPrompt);
            expect(validation.valid).toBe(false);
            expect(validation.issues.some((issue) => issue.code === 'target_unavailable')).toBe(true);

            await screen.unmount();
        });

        it('never re-seeds a hydrated saved definition', async () => {
            daemonProjection.resolves = true;
            definitionActions.get.mockResolvedValueOnce({
                definitionId: SAVED_TRIGGER_WORKFLOW_ID,
                access: 'owner',
                revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Saved workflow' },
                definition: {
                    version: 1,
                    inputs: [],
                    defaults: {},
                    blocks: [{
                        kind: 'step', id: 'review',
                        document: { text: 'Review', references: [], attachments: [] },
                        input: [], result: { kind: 'text' },
                        execution: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
                    }],
                },
            });
            const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
            const screen = await renderScreen(
                <WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />,
            );
            await act(async () => {});
            await selectMachine();
            await act(async () => {});

            expect(readBodyProps()?.draftStore.get()).toMatchObject({ name: 'Saved workflow' });
            expect(readBodyProps()?.draftStore.get().defaults.agentTarget).toBeUndefined();
            await screen.unmount();
        });

        it('never overwrites an Agent the person already chose', async () => {
            daemonProjection.resolves = false;
            const authored = {
                kind: 'agent' as const,
                identity: { pluginId: 'acme.review-bot', localId: 'reviewer' },
            };
            const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
            const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
            const draft = readBodyProps()?.draftStore.get();
            if (draft === undefined) throw new Error('Expected the new Workflow draft');
            await act(async () => readBodyProps()?.onChange({
                ...draft,
                defaults: { ...draft.defaults, agentTarget: authored },
            } as never));

            daemonProjection.resolves = true;
            publishMachineContributionRegistryProjectionInvalidation({ machineId: 'machine-1', serverId: 'server-a' }, 'authority');
            await selectMachine();
            await act(async () => {});

            expect(readBodyProps()?.draftStore.get().defaults.agentTarget).toEqual(authored);
            await screen.unmount();
        });
    });

    /**
     * A reviewed Run copy and a captured Session arrive as already-decrypted
     * Account-private bytes held in memory. Re-initialization is keyed on the
     * Account, so the Account-only change used to re-adopt those exact bytes and
     * stamp them with the new scope — presenting, and offering to save, one
     * Account's private workflow as another's.
     */
    describe('private seed custody across an Account change', () => {
        it('opens accepted metadata and run inputs for review without saving or starting', async () => {
            const seedId = storeReviewedCopyFixture();
            const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new', reviewedRunSeedId: seedId }} />);
            expect(readBodyProps()?.draftStore.get().name).toBe('Accepted title');
            expect(readBodyProps()?.description).toBe('Accepted description');
        expect(readBodyProps()?.saveStatus?.kind).toBe('unsaved');
        expect(screen.findByTestId('workflow-editor-save')).not.toBeNull();
            await act(async () => {
                readBodyProps()?.onChangeDescription?.('Edited description');
            });
            expect(readBodyProps()?.description).toBe('Edited description');
            expect(runStartSpy).not.toHaveBeenCalled();
            expect(definitionActions.create).not.toHaveBeenCalled();
            await act(async () => readBodyProps()?.onRunNow?.());
            expect(runComposerInput(screen).props.value).toBe('Private accepted input');
            expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false);
            expect(runStartSpy).not.toHaveBeenCalled();
        });

        it('offers reviewed-copy disclosures and Back to its source Run without writing', async () => {
            await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new', reviewedRunSeedId: storeReviewedCopyFixture() }} />);
            expect(readBodyProps()).toHaveProperty('reviewNotice');
            act(() => readBodyProps()?.onBackToRun?.());
            expect(routerSpy.push).toHaveBeenLastCalledWith(createWorkflowRunRoute('run-1', 'server-a'));
            expect(runStartSpy).not.toHaveBeenCalled();
            expect(definitionActions.create).not.toHaveBeenCalled();
        });

        it('withdraws a reviewed Run copy instead of re-presenting it to the next Account', async () => {
            const { storeWorkflowReviewedRunSeed } = await import(
                '@/sync/domains/workflows/workflowReviewedRunSeed'
            );
            const seedId = storeWorkflowReviewedRunSeed({
                name: 'Account A reviewed run',
                definition: {
                    version: 1,
                    inputs: [],
                    defaults: {},
                    blocks: [{
                        kind: 'step', id: 'review',
                        document: { text: 'Account A private prompt', references: [], attachments: [] },
                        input: [], result: { kind: 'text' },
                    }],
                },
                project: { machineId: 'machine-1', directory: '/repo/project' },
                executionTarget: { kind: 'session' },
                inputs: {}, sourceRunId: 'run-1',
            });
            const screen = await renderScreen(
                <WorkflowEditorHostScreen source={{ kind: 'new', reviewedRunSeedId: seedId }} />,
            );
            await act(async () => {});
            expect(readBodyProps()?.draftStore.get()).toMatchObject({ name: 'Account A reviewed run' });

            await act(async () => {
                switchEditorAccountScope({ serverId: 'server-a', accountId: 'account-b' });
            });

            expect(screen.findByTestId('workflow-editor-account-changed')).toBeTruthy();
            expect(screen.findAllByType(WorkflowEditorBody)).toHaveLength(0);
            await act(async () => {
                switchEditorAccountScope({ serverId: 'server-a', accountId: 'account-a' });
            });
            // Returning to the same identity is a replacement Account lifetime,
            // not permission to resurrect a previously withdrawn private copy.
            expect(screen.findAllByType(WorkflowEditorBody)).toHaveLength(0);
            await screen.unmount();
        });

        it('withdraws an already opened private draft when the same Account lifetime retires', async () => {
            const { buildWorkflowReviewedRunSeed, storeWorkflowReviewedRunSeed } = await import('@/sync/domains/workflows/workflowReviewedRunSeed');
            const { createWorkflowDefinitionFixture, createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
            const seedId = storeWorkflowReviewedRunSeed(buildWorkflowReviewedRunSeed({
                run: createWorkflowRunSummaryFixture(), definition: createWorkflowDefinitionFixture(),
                acceptedContext: {
                    startedBy: 'user',
                    source: { kind: 'inline' }, machineId: 'machine-1', origin: { kind: 'direct' },
                    inputs: {}, executionTarget: { kind: 'session' }, materializedLeaves: [], frozenChildren: {},
                    workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo/project', checkoutRootPath: '/repo/project' } },
                },
            }));
            const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new', reviewedRunSeedId: seedId }} />);
            expect(screen.findAllByType(WorkflowEditorBody)).toHaveLength(1);
            const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
            await act(async () => retireActiveServerAccountScopeLifetime());
            expect(screen.findAllByType(WorkflowEditorBody)).toHaveLength(0);
            await screen.unmount();
        });

    });

    /**
     * A different logical source is a different editor. Anything the previous
     * source collected — Run inputs, an open input sheet, a pending Run id, the
     * page-level Run as choice — and anything it started that has not resolved
     * must not surface in the next one.
     */
    describe('source-local state and slower publications', () => {
        it.each([
            ['new-session', 'render'], ['trigger', 'render'],
            ['new-session', 'readiness'], ['trigger', 'readiness'],
            ['new-session', 'retirement'], ['trigger', 'retirement'],
        ] as const)('keeps second %s seed custody correct after commit consumption and delayed %s', async (kind, publication) => {
            const { buildWorkflowEditorDraftFromDefinition } = await import('@/sync/domains/workflows/workflowAuthoring');
            const { storeNewSessionAutomationHandoffSeed, readNewSessionAutomationHandoffSeed } = await import('@/sync/domains/workflows/newSessionAutomationHandoffSeed');
            const { storeTriggerWorkflowSeed, readTriggerWorkflowSeed } = await import('../triggers/triggerWorkflowSeed');
            const { authoringComposerSeedFromSnapshot } = await import('@/components/sessions/authoring/authoringComposerCustody');
            const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
            const makeSource = (text: string) => {
                const definition = createWorkflowDefinitionFixture({ defaults: {
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                }, blocks: [{ kind: 'step', id: 'prompt', document: { text, references: [], attachments: [] },
                    input: [], result: { kind: 'text' } }] });
                if (kind === 'trigger') {
                    const id = storeTriggerWorkflowSeed({ definition, retarget: { scope: 'account', automationId: TRIGGER_SET_ID,
                        triggerId: text, expectedRevision: 8 } });
                    return { source: { kind: 'new' as const, triggerWorkflowSeedId: id }, consumed: () => readTriggerWorkflowSeed(id) === null };
                }
                const draft = buildWorkflowEditorDraftFromDefinition({ draftId: `handoff-${text}`, name: text, definition });
                const id = storeNewSessionAutomationHandoffSeed({ name: text, description: text, enabled: true,
                    draft, project: null, triggers: [], composer: authoringComposerSeedFromSnapshot('prompt', {
                        text, references: [], attachments: [], selection: { start: text.length, end: text.length },
                    }) });
                return { source: { kind: 'new' as const, newSessionDraftSeedId: id }, consumed: () => readNewSessionAutomationHandoffSeed(id) === null };
            };
            const first = makeSource('FIRST');
            const editor = (source: ReturnType<typeof makeSource>['source'], key?: string) => <React.StrictMode>
                <WorkflowEditorHostScreen key={key} source={source} />
            </React.StrictMode>;
            const screen = await renderRunEditor(editor(first.source));
            expect(first.consumed()).toBe(true);
            await act(async () => readBodyProps()!.onChangeView('steps'));
            // The web step starts as a resting card. Open its prompt once and
            // keep that editor open while the second handoff replaces its content.
            await screen.pressByTestIdAsync('workflow-editor-step-prompt-summary-prompt');
            expect(screen.findByType(AgentInput).props.value).toBe('FIRST');
            const second = makeSource('SECOND');
            await screen.update(editor(second.source));
            expect(second.consumed()).toBe(true);
            await act(async () => readBodyProps()!.onChangeView('steps'));
            const acceptedId = readBodyProps()!.draftStore.get().draftId;
            const assertSecond = () => {
                expect(readBodyProps()!.draftStore.get()).toMatchObject({ draftId: acceptedId, blocks: [{ document: { text: 'SECOND' } }] });
                expect(screen.findByType(AgentInput).props.value).toBe('SECOND');
            };
            assertSecond();
            await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Keep my second seed edit' }));
            const retainedInput = screen.findByType(AgentInput);
            // The route's next publication occurs after intake's passive effect,
            // not in the same act/render that first displays the replacement.
            vi.useFakeTimers();
            try {
                await act(async () => {
                    setTimeout(() => {
                        if (publication === 'retirement') retireActiveServerAccountScopeLifetime();
                        getStorage().setState(publication !== 'render'
                            ? { isSessionDraftsReady: false } : { workflowTriggerSetsById: {} });
                    }, 60_000);
                    await vi.advanceTimersByTimeAsync(61_000);
                });
                if (publication !== 'render') {
                    if (publication === 'retirement') {
                        // The mounted editor knows that its adopted Account lifetime retired.
                        expect(screen.findAllByType(WorkflowEditorBody)).toHaveLength(0);
                        expect(screen.findByTestId('workflow-editor-account-changed')).not.toBeNull();
                    }
                    else {
                        expect(screen.findByTestId('session-drafts-hydrating')).toBeNull();
                        expect(screen.findByType(AgentInput)).toBe(retainedInput);
                        assertSecond();
                    }
                    await act(async () => getStorage().setState({ isSessionDraftsReady: true }));
                }
                await screen.update(editor({ ...second.source }));
                if (publication === 'retirement') {
                    expect(screen.findByTestId('workflow-editor-account-changed')).not.toBeNull();
                    expect(screen.findAllByType(WorkflowEditorBody)).toHaveLength(0);
                    // A fresh mount no longer has the handoff; this device kept the unsaved draft for the same Account.
                    await screen.update(editor(second.source, 'reopened'));
                    expect(second.consumed()).toBe(true);
                    expect(screen.findByTestId('workflow-editor-account-changed')).toBeNull();
                    expect(readBodyProps()!.draftStore.get()).toMatchObject({ draftId: acceptedId,
                        name: 'Keep my second seed edit', blocks: [{ document: { text: 'SECOND' } }] });
                    return;
                }
                assertSecond();
                await screen.update(editor({ ...second.source }));
                assertSecond();
                expect(readBodyProps()!.draftStore.get().name).toBe('Keep my second seed edit');
            } finally {
                vi.useRealTimers();
            }
        });

        it('does not consume a seed from an abandoned editor render', async () => {
            const { storeTriggerWorkflowSeed, readTriggerWorkflowSeed } = await import('../triggers/triggerWorkflowSeed');
            const definition = createWorkflowDefinitionFixture();
            const seedId = storeTriggerWorkflowSeed({ definition,
                retarget: { scope: 'account', automationId: TRIGGER_SET_ID, triggerId: 'replayed', expectedRevision: 1 } });
            const pending = createDeferred<void>();
            function PendingSibling(): React.ReactNode { throw pending.promise; }
            const screen = await renderRunEditor(<React.Suspense fallback={<React.Fragment />}>
                <WorkflowEditorHostScreen source={{ kind: 'new', triggerWorkflowSeedId: seedId }} />
                <PendingSibling />
            </React.Suspense>);
            expect(readTriggerWorkflowSeed(seedId)).not.toBeNull();
            await screen.update(<WorkflowEditorHostScreen source={{ kind: 'new', triggerWorkflowSeedId: seedId }} />);
            expect(readBodyProps()!.draftStore.get().blocks).toEqual(definition.blocks);
            expect(readTriggerWorkflowSeed(seedId)).toBeNull();
        });

        it('opens a pasted YAML document as a fresh unsaved review draft through the same import flow (Plan D UD3)', async () => {
            await serveMountedDraftActionHome();
            const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
            const original = readBodyProps()!.draftStore.get();
            const owner = { kind: 'team', teamId: 'team-a' } as const;
            const ownerField = readBodyProps()!.createOwnerField;
            if (!React.isValidElement<{ onChange: (next: typeof owner) => void }>(ownerField)) throw new Error('Missing owner choice');
            await act(async () => ownerField.props.onChange(owner));
            const { setStringAsync } = await import('expo-clipboard');
            await setStringAsync([
                'kind: happier.workflow',
                'version: 1',
                'definition:',
                '  version: 1',
                '  inputs: []',
                '  defaults: {}',
                '  blocks:',
                '    - kind: wait',
                '      id: pasted',
                '      document: { text: "Pasted from YAML", references: [], attachments: [] }',
            ].join('\n'));
            await act(async () => { await readBodyProps()!.menuActions?.find(action => action.id === 'paste')?.onSelect(); });
            await vi.waitFor(async () => {
                await act(async () => {});
                expect(readBodyProps()!.draftStore.get().draftId).not.toBe(original.draftId);
            });
            expect(readConfirmation()).toBeUndefined();
            expect(readBodyProps()!.createOwnerField).toMatchObject({ props: { owner } });
            const pasted = readBodyProps()!.draftStore.get();
            expect(pasted.blocks).toEqual([expect.objectContaining({ kind: 'wait', id: 'pasted' })]);
            expect(readBodyProps()!.saveStatus?.kind).toBe('unsaved');
            await screen.unmount();
        });

        it('round-trips portable Workflow title and description in a separate unsaved review', async () => {
            const boundary = await serveMountedDraftActionHome();
            const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
            await waitForHomeGovernance(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
            const original = readBodyProps()!.draftStore.get();
            const { setStringAsync } = await import('expo-clipboard');
            const { installPressBoundClipboardBoundary } = await import('@/dev/testkit/harness/browserClipboardBoundary');
            // The export answers after the press is over.
            const clipboard = installPressBoundClipboardBoundary();
            const writes = clipboard.copied;
            const { parseWorkflowDocumentJsonIngressV1, parseWorkflowDocumentYamlIngressV1 } = await import('@happier-dev/protocol/workflows/workflowDocumentV1');
            const details = { title: 'Portable review', description: 'Read this before continuing.\nKeep this second line.' };
            await setStringAsync(JSON.stringify({ kind: 'happier.workflow', version: 1, ...details,
                definition: createWorkflowDefinitionFixture({ blocks: [{
                    kind: 'wait', id: 'pasted', document: { text: 'Portable review', references: [], attachments: [] },
                }] }) }));
            try {
                const paste = readBodyProps()?.menuActions?.find(action => action.id === 'paste');
                expect(paste).toBeDefined();
                await act(async () => paste?.onSelect());
                await waitForHomeGovernance(() => expect(routerSpy.push).toHaveBeenCalledWith({
                    pathname: '/workflows/new',
                    params: { definitionDraftSeedId: expect.any(String), serverId: boundary.scope.serverId },
                }));
                expect(readBodyProps()?.draftStore.get()).toBe(original);
                expect(readBodyProps()?.saveStatus?.kind).toBe('saved');
                const [route] = routerSpy.push.mock.calls.at(-1)! as [{ params: { definitionDraftSeedId: string } }];
                await screen.update(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId: route.params.definitionDraftSeedId }} />);
                expect(readBodyProps()?.draftStore.get()).toMatchObject({
                    name: details.title, blocks: [expect.objectContaining({ id: 'pasted' })],
                });
                expect(readBodyProps()?.mountedDraftActions?.getSnapshot()?.settings.description).toBe(details.description);
                for (const [actionId, parse] of [['copyJson', parseWorkflowDocumentJsonIngressV1],
                    ['copyYaml', parseWorkflowDocumentYamlIngressV1]] as const) {
                    const writeCount = writes.length;
                    const copy = readBodyProps()?.menuActions?.find(action => action.id === actionId);
                    expect(copy).toBeDefined();
                    await act(async () => clipboard.press(() => copy?.onSelect()));
                    await waitForHomeGovernance(() => expect(writes).toHaveLength(writeCount + 1));
                    expect(await parse(writes[writeCount]!)).toMatchObject({ ok: true, document: details });
                }
                expect(readBodyProps()?.currentWorkflowRef).toBeNull();
                expect(readBodyProps()?.saveStatus?.kind).toBe('unsaved');
                expect(boundary.creates).toHaveLength(0);
                expect(boundary.updates).toHaveLength(0);
            } finally {
                await screen.unmount();
            }
        });

        it('keeps an Action time limit through Save, reopening, and YAML export', async () => {
            await serveMountedDraftActionHome();
            const source = { kind: 'saved' as const, definitionId: SAVED_TRIGGER_WORKFLOW_ID };
            const effect = { kind: 'action' as const, id: 'list-machines', actionId: 'machines.list', input: {}, timeoutMs: 50 };
            let screen = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
            try {
                await waitForHomeGovernance(() => expect(readBodyProps()?.saveStatus.kind).toBe('saved'));
                await act(async () => {
                    const body = readBodyProps()!;
                    body.onChange({ ...body.draftStore.get(), blocks: [effect] });
                });
                await act(async () => {
                    expect(await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {}))
                        .toMatchObject({ status: 'applied' });
                });
                await screen.unmount();
                screen = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
                await waitForHomeGovernance(() => expect(readBodyProps()?.saveStatus.kind).toBe('saved'));
                expect(readBodyProps()?.draftStore.get().blocks).toMatchObject([effect]);

                const { installPressBoundClipboardBoundary } = await import('@/dev/testkit/harness/browserClipboardBoundary');
                const { parseWorkflowDocumentYamlIngressV1 } = await import('@happier-dev/protocol/workflows/workflowDocumentV1');
                const clipboard = installPressBoundClipboardBoundary();
                const copy = readBodyProps()?.menuActions?.find(action => action.id === 'copyYaml');
                expect(copy).toBeDefined();
                await act(async () => clipboard.press(() => copy?.onSelect()));
                await waitForHomeGovernance(() => expect(clipboard.copied).toHaveLength(1));
                expect(await parseWorkflowDocumentYamlIngressV1(clipboard.copied[0]!)).toMatchObject({
                    ok: true, document: { definition: { blocks: [effect] } },
                });
            } finally {
                await screen.unmount();
            }
        });

        it('retains imported repair title and description when reopening the repair draft', async () => {
            await serveMountedDraftActionHome();
            const definition = createWorkflowDefinitionFixture({ blocks: [{
                kind: 'wait', id: 'same', document: { text: 'Before', references: [], attachments: [] },
            }] });
            const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
            await waitForHomeGovernance(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
            const previousName = readBodyProps()?.draftStore.get()?.name;
            expect(previousName).not.toBe('Repair title');
            const { setStringAsync } = await import('expo-clipboard');
            await setStringAsync(JSON.stringify({ kind: 'happier.workflow', version: 1,
                title: 'Repair title', description: 'Repair description',
                definition: { ...definition, blocks: [definition.blocks[0], definition.blocks[0]] } }));
            try {
                await act(async () => readBodyProps()!.menuActions?.find(action => action.id === 'paste')?.onSelect());
                await waitForHomeGovernance(() => expect(readCustomModal('workflow-import-review-modal')).toBeDefined());
                await screen.pressByTestIdAsync('workflow-import-open-repair');
                await waitForHomeGovernance(() => expect(routerSpy.push).toHaveBeenCalledWith({
                    pathname: '/workflows/new',
                    params: { definitionDraftSeedId: expect.any(String), serverId: expect.any(String) },
                }));
                expect(readBodyProps()?.draftStore.get()?.name).toBe(previousName);
                const [route] = routerSpy.push.mock.calls.at(-1)! as [{ params: { definitionDraftSeedId: string } }];
                await screen.update(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId: route.params.definitionDraftSeedId }} />);
                expect(readBodyProps()?.draftStore.get()?.name).toBe('Repair title');
                expect(readBodyProps()?.mountedDraftActions?.getSnapshot()?.settings.description).toBe('Repair description');
            } finally {
                await screen.unmount();
            }
        });

        it('clears a previous description when an imported document omits it', async () => {
            await serveMountedDraftActionHome();
            const { buildWorkflowEditorDraftFromDefinition } = await import('@/sync/domains/workflows/workflowAuthoring');
            const { storeWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
            const definition = createWorkflowDefinitionFixture({ blocks: [{
                kind: 'wait', id: 'before', document: { text: 'Before', references: [], attachments: [] },
            }] });
            const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed({ name: 'Before', description: 'Old description',
                draft: buildWorkflowEditorDraftFromDefinition({ draftId: 'old-description', name: 'Before', definition }) });
            const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId }} />);
            expect(readBodyProps()?.mountedDraftActions?.getSnapshot()?.settings.description).toBe('Old description');
            const { setStringAsync } = await import('expo-clipboard');
            await setStringAsync(JSON.stringify({ kind: 'happier.workflow', version: 1, definition }));
            try {
                await act(async () => readBodyProps()!.menuActions?.find(action => action.id === 'paste')?.onSelect());
                await waitForHomeGovernance(() => expect(readBodyProps()?.mountedDraftActions?.getSnapshot()?.settings.description).toBe(''));
                expect(readConfirmation()).toBeUndefined();
            } finally {
                await screen.unmount();
            }
        });

        it('keeps edited work until the person confirms clipboard replacement', async () => {
            const boundary = await serveMountedDraftActionHome();
            const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
            const original = readBodyProps()!.draftStore.get();
            await act(async () => readBodyProps()!.onChange({ ...original, name: 'Keep my edits' }, 'Rename'));
            const edited = readBodyProps()!.draftStore.get();
            const { setStringAsync } = await import('expo-clipboard');
            await setStringAsync(JSON.stringify({ kind: 'happier.workflow', version: 1,
                definition: createWorkflowDefinitionFixture({ blocks: [{
                    kind: 'wait', id: 'pasted', document: { text: 'Replace only after review', references: [], attachments: [] },
                }] }) }));
            const paste = async () => {
                const action = readBodyProps()?.menuActions?.find(item => item.id === 'paste');
                expect(action).toBeDefined();
                await act(async () => { action?.onSelect(); });
                await waitForHomeGovernance(() => expect(readConfirmation()?.type).toBe('confirm'));
            };
            try {
                await paste();
                expect(readBodyProps()?.draftStore.get()).toBe(edited);
                await pressConfirmation(false);
                expect(readBodyProps()?.draftStore.get()).toBe(edited);
                expect(readBodyProps()?.history?.undoLabel).toBe('Rename');

                await paste();
                await pressConfirmation(true);
                await waitForHomeGovernance(() => expect(readBodyProps()?.draftStore.get()).toMatchObject({
                    blocks: [expect.objectContaining({ id: 'pasted' })],
                }));
                expect(readBodyProps()?.history?.undoLabel).toBeNull();
                expect(readBodyProps()?.saveStatus?.kind).toBe('unsaved');
                expect(boundary.creates).toHaveLength(0);
                expect(boundary.updates).toHaveLength(0);
            } finally {
                await screen.unmount();
            }
        });

        it('asks before opening a repair draft over edited work and keeps Undo on cancel', async () => {
            await serveMountedDraftActionHome();
            const definition = createWorkflowDefinitionFixture();
            const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
            const original = readBodyProps()!.draftStore.get();
            await act(async () => readBodyProps()!.onChange({ ...original, name: 'Keep my work' }, 'Rename'));
            const edited = readBodyProps()!.draftStore.get();
            const { setStringAsync } = await import('expo-clipboard');
            await setStringAsync(JSON.stringify({ kind: 'happier.workflow', version: 1, title: 'Repair',
                definition: { ...definition, blocks: [definition.blocks[0], definition.blocks[0]] } }));
            try {
                await act(async () => readBodyProps()!.menuActions?.find(action => action.id === 'paste')?.onSelect());
                await waitForHomeGovernance(() => expect(readCustomModal('workflow-import-review-modal')).toBeDefined());
                await screen.pressByTestIdAsync('workflow-import-open-repair');
                await waitForHomeGovernance(() => expect(readConfirmation()?.type).toBe('confirm'));
                await pressConfirmation(false);
                expect(readBodyProps()!.draftStore.get()).toBe(edited);
                await act(async () => readBodyProps()!.history!.undo());
                expect(readBodyProps()!.draftStore.get()).toEqual(original);
            } finally {
                await screen.unmount();
            }
        });

        it.each(['edited', 'removed', 'replaced by an import'] as const)(
            'reopens a direct scheduled example with the schedule %s', async intent => {
                const definition = createWorkflowDefinitionFixture({ defaults: {
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                } });
                await serveMountedDraftActionHome(definition);
                const source = { kind: 'new', exampleKey: 'restore-drill' } as const;
                let screen = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
                const readTriggers = () => {
                    const section = readBodyProps()!.triggersSection;
                    if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Missing personal triggers');
                    return section.props;
                };
                const schedule = { kind: 'schedule', enabled: true,
                    schedule: { kind: 'cron', scheduleExpr: '0 17 * * 2', everyMs: null, timezone: 'UTC' } } as const;
                const name = 'My recovery workflow';
                try {
                    await waitForHomeGovernance(() => expect(readTriggers().draft.adds).toEqual([
                        expect.objectContaining({ trigger: expect.objectContaining({ kind: 'schedule', enabled: false }) }),
                    ]));
                    const { clientId } = readTriggers().draft.adds[0]!;
                    if (intent === 'replaced by an import') {
                        const { setStringAsync } = await import('expo-clipboard');
                        await setStringAsync(JSON.stringify({ kind: 'happier.workflow', version: 1, title: name, definition }));
                        await act(async () => readBodyProps()!.menuActions?.find(action => action.id === 'paste')?.onSelect());
                        await waitForHomeGovernance(() => expect(readBodyProps()!.draftStore.get().name).toBe(name));
                        expect(readTriggers().draft.adds).toEqual([]);
                    } else {
                        await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name }, 'Rename'));
                        const triggers = readTriggers();
                        await act(async () => triggers.onChangeDraft(editWorkflowTriggerDraft(triggers.draft, intent === 'edited'
                            ? { kind: 'add', clientId, trigger: schedule } : { kind: 'discardAdd', clientId })));
                    }
                    await screen.unmount();
                    screen = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
                    await waitForHomeGovernance(() => expect(readBodyProps()!.draftStore.get().name).toBe(name));
                    expect(readTriggers().draft.adds.map(add => add.trigger)).toEqual(intent === 'edited' ? [schedule] : []);
                } finally {
                    await screen.unmount();
                }
            },
        );

        it('keeps an imported draft on Cancel and clears it on Discard in a retained workspace tab', async () => {
            const boundary = await serveMountedDraftActionHome();
            const definition = createWorkflowDefinitionFixture({ defaults: {
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            } });
            const source = { kind: 'new', definitionDraftSeedId: storeWorkflowDefinitionDraftSeed({
                name: 'Previous draft', definition,
            }) } as const;
            const screen = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
            const { setStringAsync } = await import('expo-clipboard');
            const readTriggers = () => {
                const section = readBodyProps()!.triggersSection;
                if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Missing personal triggers');
                return section.props;
            };
            const schedule = { kind: 'schedule', enabled: true,
                schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'UTC' } } as const;
            let departures = 0;
            const requestDeparture = () => act(async () => { void runGuardedNavigation(() => { departures += 1; }); });
            try {
                await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Edited previous draft' }));
                await setStringAsync(JSON.stringify({ kind: 'happier.workflow', version: 1, title: 'Imported to discard',
                    description: 'Imported description', definition }));
                await act(async () => readBodyProps()!.menuActions?.find(action => action.id === 'paste')?.onSelect());
                await waitForHomeGovernance(() => expect(readConfirmation()?.type).toBe('confirm'));
                await pressConfirmation(true);
                await waitForHomeGovernance(() => expect(readBodyProps()!.draftStore.get().name).toBe('Imported to discard'));
                const imported = readBodyProps()!.draftStore.get();
                await act(async () => readBodyProps()!.onChange({ ...imported, name: 'Edited import' }, 'Rename'));
                const triggers = readTriggers();
                await act(async () => triggers.onChangeDraft(editWorkflowTriggerDraft(triggers.draft, {
                    kind: 'add', clientId: 'import-schedule', trigger: schedule,
                })));
                const undoLabel = readBodyProps()!.history?.undoLabel;
                expect(undoLabel).toBeTruthy();

                await requestDeparture();
                await pressAlertButton('cancel');
                expect(departures).toBe(0);
                expect(readBodyProps()!.draftStore.get().name).toBe('Edited import');
                expect(readBodyProps()!.description).toBe('Imported description');
                expect(readTriggers().draft.adds.map(add => add.trigger)).toEqual([schedule]);
                expect(readBodyProps()!.history?.undoLabel).toBe(undoLabel);

                await requestDeparture();
                await pressAlertButton('destructive');
                expect(departures).toBe(1);
                const fresh = readBodyProps()!.draftStore.get();
                expect(fresh.draftId).not.toBe(imported.draftId);
                expect(fresh.name).toBe('');
                expect(fresh.blocks.some(block => block.id === imported.blocks[0]!.id)).toBe(false);
                expect(readBodyProps()!.description).toBe('');
                expect(readTriggers().draft.adds).toEqual([]);
                expect(readBodyProps()!.history?.undoLabel).toBeNull();
                expect(readBodyProps()!.history?.redoLabel).toBeNull();
                expect(getActiveUnsavedChangesGuard()?.isDirtyRef.current).toBe(false);
                expect(getPersistenceStorage().getAllKeys().filter(key => key.startsWith(WORKFLOW_DEVICE_DRAFT_PREFIX))).toEqual([]);
                expect(boundary.creates).toHaveLength(0);

                await act(async () => readBodyProps()!.onChange({ ...fresh,
                    name: 'Fresh after Discard', blocks: definition.blocks, defaults: definition.defaults }));
                await saveDirectlyFromUi();
                expect(boundary.creates).toHaveLength(1);
                expect(readArtifactMutation(boundary.creates[0]).request.metadata.title).toBe('Fresh after Discard');
                expect(boundary.automationCreates).toHaveLength(0);
            } finally {
                await screen.unmount();
            }
        });

        it.each(['replace', 'cancel'] as const)('saves only the current draft’s schedule after import %s', async decision => {
            const definition = createWorkflowDefinitionFixture({ defaults: {
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            } });
            const boundary = await serveMountedDraftActionHome(definition);
            setEditorMachines([createMachineFixture({ id: 'machine-a', activeAt: Date.now() })]);
            const source = { kind: 'new' as const };
            let screen = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
            await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(),
                name: 'Schedule owner', blocks: definition.blocks, defaults: definition.defaults }, 'Author Workflow'));
            await act(async () => readBodyProps()!.onChangeProjectTarget?.({ machineId: 'machine-a', directory: '/repo' }));
            await act(async () => readBodyProps()!.onChangeExecutionTarget?.('detached_run'));
            const section = readBodyProps()!.triggersSection;
            if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Missing personal triggers');
            await act(async () => section.props.onChangeDraft(editWorkflowTriggerDraft(section.props.draft, {
                kind: 'add', clientId: 'personal', trigger: { kind: 'schedule', enabled: true,
                    schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } },
            })));
            const { setStringAsync } = await import('expo-clipboard');
            await setStringAsync(JSON.stringify({ kind: 'happier.workflow', version: 1, title: 'Imported',
                definition }));
            try {
                await act(async () => readBodyProps()!.menuActions?.find(action => action.id === 'paste')?.onSelect());
                await waitForHomeGovernance(() => expect(readConfirmation()?.type).toBe('confirm'));
                await pressConfirmation(decision === 'replace');
                const name = decision === 'replace' ? 'Imported' : 'Schedule owner';
                await waitForHomeGovernance(() => expect(readBodyProps()!.draftStore.get().name).toBe(name));
                expect(readBodyProps()!.executionTarget).toBe(decision === 'replace' ? 'session' : 'detached_run');
                await screen.unmount();
                screen = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
                await waitForHomeGovernance(() => expect(readBodyProps()!.draftStore.get().name).toBe(name));
                await saveDirectlyFromUi();
                expect(boundary.creates).toHaveLength(1);
                expect(boundary.automationCreates).toHaveLength(decision === 'replace' ? 0 : 1);
            } finally {
                await screen.unmount();
            }
        });

        it.each(['authored draft', 'previous import'] as const)('clears the schedule and Test Run from a %s when importing matching step ids', async origin => {
            const serverIdentityId = 'srv_workflow-editor-import-test';
            const definition = createWorkflowDefinitionFixture({
                inputs: [{ name: 'topic', valueType: 'string', required: true }],
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            });
            const boundary = await serveMountedDraftActionHome(definition, true, serverIdentityId);
            runActionBoundary = await createExternalActionAccountHttpBoundary({
                serverUrl: boundary.homes.home!.serverUrl, serverIdentityId, accountId: 'account-a',
                machineId: 'machine-a', actionId: 'workflow.run.start', tokenEpoch: 0,
                execute: async (raw, context) => runStartSpy(WorkflowRunStartRequestV1Schema.parse(raw), { externalActionTarget: context.target }),
            });
            setEditorMachines([createMachineFixture({ id: 'machine-a', activeAt: Date.now() })]);
            const source = { kind: 'new' as const };
            let screen = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
            const { setStringAsync } = await import('expo-clipboard');
            const paste = async (title: string, document: typeof definition, replace = false) => {
                await setStringAsync(JSON.stringify({ kind: 'happier.workflow', version: 1, title, definition: document }));
                await act(async () => readBodyProps()!.menuActions?.find(action => action.id === 'paste')?.onSelect());
                if (replace) {
                    await waitForHomeGovernance(() => expect(readConfirmation()?.type).toBe('confirm'));
                    await pressConfirmation(true);
                }
                await waitForHomeGovernance(() => expect(readBodyProps()!.draftStore.get().name).toBe(title));
                expect(readConfirmation()).toBeUndefined();
            };
            try {
                if (origin === 'previous import') {
                    await paste('Before import', definition);
                } else {
                    await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(),
                        name: 'Before import', blocks: definition.blocks, defaults: definition.defaults, inputs: definition.inputs }));
                }
                await act(async () => readBodyProps()!.onChangeProjectTarget?.({ machineId: 'machine-a', directory: '/repo' }));
                const section = readBodyProps()!.triggersSection;
                if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Missing personal triggers');
                await act(async () => section.props.onChangeDraft(editWorkflowTriggerDraft(section.props.draft, {
                    kind: 'add', clientId: 'first-draft-schedule', trigger: { kind: 'schedule', enabled: true,
                        schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } },
                })));
                await screen.pressByTestIdAsync('workflow-editor-menu.trigger');
                await settlePopoverLayout(screen);
                await screen.pressByTestIdAsync('workflow-editor-test-run');
                await vi.waitFor(() => expect(screen.findAllByType(WorkflowRunComposer)[0]?.props.inputs).toMatchObject([{ name: 'topic' }]));
                await act(async () => invokeTestInstanceHandler(runComposerInput(screen), 'onChangeText', 'A’s input'));
                await pressRunStart(screen);
                await waitForHomeGovernance(() => expect(readBodyProps()?.testRunId).toBeTruthy());

                const nextInput = { name: 'recipient', valueType: 'string', required: true } as const;
                await paste('After import', { ...definition, inputs: [nextInput] }, true);
                expect(readBodyProps()!.draftStore.get().inputs).toEqual([nextInput]);
                expect(readBodyProps()?.testRunId).toBeNull();
                expect(readBodyProps()?.testRunDefinition).toBeNull();

                await screen.unmount();
                screen = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
                await waitForHomeGovernance(() => expect(readBodyProps()!.draftStore.get()).toMatchObject({
                    name: 'After import', inputs: [nextInput],
                }));
                await saveDirectlyFromUi();
                expect(boundary.creates).toHaveLength(1);
                expect(boundary.automationCreates).toHaveLength(0);
            } finally {
                await screen.unmount();
            }
        });

        it('updates the definition created by the first Save after an import', async () => {
            const boundary = await serveMountedDraftActionHome();
            const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
            const { setStringAsync } = await import('expo-clipboard');
            const definition = createWorkflowDefinitionFixture({ defaults: {
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            } });
            try {
                await setStringAsync(JSON.stringify({ kind: 'happier.workflow', version: 1, title: 'Imported to save', definition }));
                await act(async () => readBodyProps()!.menuActions?.find(action => action.id === 'paste')?.onSelect());
                await waitForHomeGovernance(() => expect(readBodyProps()!.draftStore.get().name).toBe('Imported to save'));
                expect(readConfirmation()).toBeUndefined();
                await saveDirectlyFromUi();
                expect(boundary.creates).toHaveLength(1);
                expect(boundary.updates).toHaveLength(0);

                const definitionId = boundary.creates[0]!.id;
                await waitForHomeGovernance(() => expect(routerSpy.replace).toHaveBeenCalledWith(`/workflows/${encodeURIComponent(definitionId)}`));
                await screen.update(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} />);
                await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Edited after first Save' }));
                await saveDirectlyFromUi();
                expect(boundary.creates).toHaveLength(1);
                expect(boundary.updates).toEqual([expect.objectContaining({ definitionId })]);
                expect(readArtifactMutation(boundary.updates[0]).request.metadata.title).toBe('Edited after first Save');
                expect(boundary.creates[0]!.bodyVersion).toBe(2);
                expect(readBodyProps()!.saveStatus?.kind).toBe('saved');
            } finally {
                await screen.unmount();
            }
        });

        it('names a paste that is not a workflow as a paste and keeps the open draft (LAB-PARITY P1)', async () => {
            await serveMountedDraftActionHome();
            const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
            const original = readBodyProps()!.draftStore.get();
            const { setStringAsync } = await import('expo-clipboard');
            await setStringAsync(JSON.stringify({ kind: 'other.tool.pipeline', version: 1, definition: {} }));
            try {
                await act(async () => { await readBodyProps()!.menuActions?.find(action => action.id === 'paste')?.onSelect(); });
                await waitForHomeGovernance(() => expect(readAlert()?.title).toBe(t('workflows.interchange.importFailedPastedTitle')));
                expect(readAlert()?.message).toBe(t('workflows.interchange.importFailedInvalidDocument'));
                expect(readBodyProps()!.draftStore.get()).toBe(original);
            } finally {
                await screen.unmount();
            }
        });

        it('shows the invalid YAML location and keeps the open draft after a picked import', async () => {
            const boundary = await serveMountedDraftActionHome();
            const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
            await act(async () => readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Keep my work' }, 'Rename'));
            const edited = readBodyProps()!.draftStore.get();
            workflowDocumentPicker.pick.mockResolvedValueOnce('kind: happier.workflow\nversion: 1\nversion: 1\n');
            await act(async () => readBodyProps()!.onImportJson?.());
            expect(readAlert()?.message).toBe(t('workflows.interchange.importFailedInvalidYamlAt', { line: 3, column: 1 }));
            expect(readBodyProps()!.draftStore.get()).toBe(edited);
            expect(readBodyProps()!.history?.undoLabel).toBe('Rename');
            expect(boundary.creates).toHaveLength(0);
            expect(boundary.updates).toHaveLength(0);
            await screen.unmount();
        });

        it('starts fresh history when import opens a different review document', async () => {
            await serveMountedDraftActionHome();
            const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
            const original = readBodyProps()!.draftStore.get();
            await act(async () => readBodyProps()!.onChange({ ...original, name: 'Previous document' }, 'Rename'));
            expect(readBodyProps()!.history?.undoLabel).toBe('Rename');
            workflowDocumentPicker.pick.mockResolvedValueOnce(JSON.stringify({ kind: 'happier.workflow', version: 1,
                definition: createWorkflowDefinitionFixture({ defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } }) }));
            await act(async () => readBodyProps()!.onImportJson?.());
            await waitForHomeGovernance(() => expect(readConfirmation()?.type).toBe('confirm'));
            await pressConfirmation(true);
            expect(readBodyProps()!.draftStore.get().draftId).not.toBe(original.draftId);
            expect(readBodyProps()!.saveStatus?.kind).toBe('unsaved');
            expect(screen.findByTestId('workflow-editor-save')).not.toBeNull();
            expect(readBodyProps()!.history?.undoLabel).toBeNull();
            expect(readBodyProps()!.history?.redoLabel).toBeNull();
            await screen.unmount();
        });

        it('adopts a different reviewed Run seed as a different logical source on the same mount', async () => {
            const { storeWorkflowReviewedRunSeed } = await import(
                '@/sync/domains/workflows/workflowReviewedRunSeed'
            );
            const reviewedSeed = (name: string, prompt: string, machineId: string) => ({
                name,
                definition: {
                    version: 1 as const,
                    inputs: [],
                    defaults: {},
                    blocks: [{
                        kind: 'step' as const,
                        id: 'review',
                        document: { text: prompt, references: [], attachments: [] },
                        input: [],
                        result: { kind: 'text' as const },
                    }],
                },
                project: { machineId, directory: `/repo/${machineId}` },
                executionTarget: { kind: 'session' as const },
                inputs: {},
                sourceRunId: `run-${machineId}`,
                supersededRunId: `run-${machineId}`,
                reasonCode: 'workspace_missing',
            });
            const seedA = storeWorkflowReviewedRunSeed(reviewedSeed('Run A', 'Prompt A', 'machine-a'));
            const seedB = storeWorkflowReviewedRunSeed(reviewedSeed('Run B', 'Prompt B', 'machine-b'));
            const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
            const screen = await renderScreen(
                <WorkflowEditorHostScreen source={{ kind: 'new', reviewedRunSeedId: seedA }} />,
            );
            expect(readBodyProps()?.draftStore.get()).toMatchObject({ name: 'Run A' });

            await screen.update(
                <WorkflowEditorHostScreen source={{ kind: 'new', reviewedRunSeedId: seedB }} />,
            );
            await act(async () => {});

            expect(readBodyProps()?.draftStore.get()).toMatchObject({
                name: 'Run B',
                blocks: [expect.objectContaining({
                    document: expect.objectContaining({ text: 'Prompt B' }),
                })],
            });
            expect(readBodyProps()?.projectTarget).toEqual({
                machineId: 'machine-b',
                directory: '/repo/machine-b',
            });
            await screen.unmount();
        });

        it('resets a plain new draft before opening a newly requested import', async () => {
            const importSelection = createDeferred<string | null>();
            workflowDocumentPicker.pick.mockImplementationOnce(() => importSelection.promise);
            const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
            const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
            const firstDraft = readBodyProps()?.draftStore.get();
            if (!firstDraft) throw new Error('Expected the first new Workflow draft');
            await act(async () => readBodyProps()?.onChange({ ...firstDraft, name: 'Unsaved source A' }));

            await screen.update(
                <WorkflowEditorHostScreen source={{ kind: 'new', requestImport: true }} />,
            );
            await act(async () => {});

            expect(workflowDocumentPicker.pick).toHaveBeenCalledTimes(1);
            expect(readBodyProps()?.draftStore.get()).toMatchObject({ name: '' });
            expect(readBodyProps()?.draftStore.get()?.draftId).not.toBe(firstDraft.draftId);

            importSelection.resolve(null);
            await act(async () => {});
            await screen.unmount();
        });

        it('opens the Workflow a public page handed over in the address, and takes it out of the address', async () => {
            const { buildWorkflowImportLink } = await import('../preview/workflowImportLink');
            const handedOver = new URL(buildWorkflowImportLink('https://app.example.test', JSON.stringify({
                kind: 'happier.workflow', version: 1, definition: { version: 1, inputs: [],
                    defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } }, blocks: [{
                    kind: 'step', id: 'notes', name: 'Write the notes', input: [], result: { kind: 'text' },
                    document: { text: 'Écris les notes ✅', references: [], attachments: [] },
                }] },
            })));
            const replaceState = vi.fn();
            vi.stubGlobal('location', { pathname: handedOver.pathname, search: handedOver.search, hash: handedOver.hash });
            vi.stubGlobal('history', { state: null, replaceState });
            try {
                await serveMountedDraftActionHome();
                const screen = await renderRunEditor(
                    <WorkflowEditorHostScreen source={{ kind: 'new', requestImport: true, importFromLink: true }} />);
                await vi.waitFor(async () => {
                    await act(async () => {});
                    expect(readBodyProps()?.draftStore.get()).toMatchObject({ blocks: [expect.objectContaining({
                        id: 'notes', document: expect.objectContaining({ text: 'Écris les notes ✅' }),
                    })] });
                });
                expect(workflowDocumentPicker.pick).not.toHaveBeenCalled();
                expect(replaceState).toHaveBeenCalledWith(null, '', '/workflows/new?importJson=link');
                await screen.unmount();
            } finally {
                vi.unstubAllGlobals();
            }
        });

        it('resets collected Run inputs, the open composer and Run as when the source changes', async () => {
            definitionActions.get.mockResolvedValue({
                definitionId: 'definition-b',
                access: 'owner',
                revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Definition B' },
                definition: {
                    version: 1,
                    inputs: [],
                    defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
                    blocks: [{
                        kind: 'step', id: 'review',
                        document: { text: 'Review', references: [], attachments: [] },
                        input: [], result: { kind: 'text' },
                    }],
                },
            });
            const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
            const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
            const draft = readBodyProps()?.draftStore.get();
            if (draft === undefined) throw new Error('Expected the new Workflow draft');

            await act(async () => readBodyProps()?.onChange({
                ...draft,
                inputs: [{ name: 'topic', valueType: 'string', required: true }],
            } as never));
            await act(async () => requireDefined(
                readBodyProps()?.onChangeExecutionTarget,
                'Expected an execution-target change handler',
            )('detached_run'));
            await act(async () => requireDefined(readBodyProps()?.onRunNow, 'Expected a Run now handler')());
            expect(screen.findByTestId('workflow-run-inputs-main')).not.toBeNull();
            await act(async () => invokeTestInstanceHandler(runComposerInput(screen), 'onChangeText', 'Source A input'));
            expect(runComposerInput(screen).props.value).toBe('Source A input');

            await screen.update(
                <WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: 'definition-b' }} />,
            );
            await act(async () => {});

            // The composer that was collecting the previous workflow's inputs is
            // closed, and the page-level Run as choice is the new source's own.
            expect(screen.findByTestId('workflow-run-inputs-main')).toBeNull();
            expect(readBodyProps()?.executionTarget).toBe('session');
            expect(readBodyProps()?.draftStore.get()).toMatchObject({ name: 'Definition B' });
            await act(async () => readBodyProps()?.onRunNow?.());
            expect(screen.findByTestId('workflow-run-inputs-main')).toBeNull();
            expect(screen.findByTestId('workflow-run-inputs-preview')).not.toBeNull();
            expect(runComposerInput(screen).props.value).not.toBe('Source A input');
            expect(runStartSpy).not.toHaveBeenCalled();
            await screen.unmount();
        });

        it('does not let a source-A save publish its revision into source B', async () => {
            const slowCreate = createDeferred<WorkflowDefinitionGetResultV1>();
            const definitionB = '00000000-0000-4000-8000-000000000006';
            definitionActions.create.mockImplementationOnce(() => slowCreate.promise);
            definitionActions.get.mockResolvedValue({
                definitionId: definitionB,
                access: 'owner',
                revision: { headerVersion: 9, bodyVersion: 9 },
                metadata: { title: 'Definition B' },
                definition: {
                    version: 1,
                    inputs: [],
                    defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
                    blocks: [{
                        kind: 'step', id: 'review',
                        document: { text: 'Review', references: [], attachments: [] },
                        input: [], result: { kind: 'text' },
                    }],
                },
            });
            const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
            const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
            const draft = readBodyProps()?.draftStore.get();
            if (draft === undefined) throw new Error('Expected the new Workflow draft');
            await act(async () => readBodyProps()?.onChange({
                ...draft,
                name: 'Source A',
                defaults: {
                    ...draft.defaults,
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                },
                blocks: [{
                    kind: 'step',
                    id: draft.blocks[0]!.id,
                    document: { text: 'Analyze the repository', references: [], attachments: [] },
                    input: [],
                    result: { kind: 'text' },
                }],
            } as never));
            await act(async () => readBodyProps()?.onSave?.());

            await screen.update(
                <WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: definitionB }} />,
            );
            await act(async () => {});
            expect(readBodyProps()?.draftStore.get()).toMatchObject({ name: 'Definition B' });

            const savedAtMs = editorArtifacts.read(definitionB)?.updatedAt;
            expect(savedAtMs).toBe(1);
            const definitionBStatus = { kind: 'saved', savedAtMs };
            expect(readBodyProps()?.saveStatus).toEqual(definitionBStatus);

            const definitionA = createdDefinitionId();
            slowCreate.resolve({
                definitionId: definitionA,
                access: 'owner',
                revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Source A' },
                definition: createWorkflowDefinitionFixture(),
            });
            await act(async () => {});

            await vi.waitFor(() => expect(editorArtifacts.read(definitionA)).toBeDefined());
            expect(readBodyProps()?.draftStore.get()).toMatchObject({ name: 'Definition B' });
            expect(readBodyProps()?.saveStatus).toEqual(definitionBStatus);
            await screen.unmount();
        });

        it('saves the definition first, then the trigger delta, and keeps the edits when the trigger write fails', async () => {
            initializePersonalWhereWriter();
            const order: string[] = [];
            definitionActions.create.mockImplementationOnce(async (request) => {
                order.push('definition');
                return { definitionId: SAVED_TRIGGER_WORKFLOW_ID, access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 },
                    definition: WorkflowDefinitionV1Schema.parse(request.definition), metadata: request.metadata };
            });
            editorAutomations.respondWith(method => {
                if (method !== 'POST') return undefined;
                order.push('trigger');
                return Response.json({ error: 'target_unavailable' }, { status: 503 });
            });
            const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
            const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
            const draft = readBodyProps()?.draftStore.get();
            if (draft === undefined) throw new Error('Expected the new Workflow draft');
            await act(async () => readBodyProps()?.onChange({
                ...draft,
                name: 'Nightly release',
                defaults: { ...draft.defaults, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
                blocks: [{ kind: 'step', id: draft.blocks[0]!.id, document: { text: 'Prepare the release', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
            } as never));
            // The first trigger's set runs on the editor's Where.
            await act(async () => readBodyProps()?.onChangeProjectTarget?.({ machineId: 'machine-1', directory: '/repo' } as never));
            // Adding a trigger edits the draft only: nothing is written yet.
            const section = readBodyProps()?.triggersSection as React.ReactElement<{ draft: unknown; onChangeDraft: (next: unknown) => void }>;
            const trigger = { kind: 'schedule', enabled: true, schedule: { kind: 'cron', scheduleExpr: '0 2 * * *', everyMs: null, timezone: 'UTC' } };
            await act(async () => section.props.onChangeDraft({ adds: [{ clientId: 'c1', trigger }], updates: {}, removes: [] }));
            expect(editorAutomations.creates).toHaveLength(0);
            expect((readBodyProps()?.triggersSection as React.ReactElement<{ draft: { adds: unknown[] } }>).props.draft.adds)
                .toEqual([{ clientId: 'c1', trigger }]);

            await saveDirectlyFromUi();

            expect(order, JSON.stringify(readBodyProps()?.saveStatus)).toEqual(['definition', 'trigger']);
            expect(editorAutomations.creates).toEqual([expect.objectContaining({ workflowDefinitionId: createdDefinitionId(),
                assignments: [{ machineId: 'machine-1', enabled: true }],
                executionRecipe: expect.objectContaining({ workflow: { t: 'plain', v: expect.objectContaining({ workspace: { directory: '/repo' } }) } }),
                triggers: [{ triggerId: expect.any(String), trigger }],
            })]);
            // "Workflow saved · Triggers not updated", with the pending trigger still in the draft.
            expect(readBodyProps()?.saveStatus).toMatchObject({ kind: 'failed' });
            expect((readBodyProps()?.triggersSection as React.ReactElement<{ draft: { adds: unknown[] } }>).props.draft.adds).toHaveLength(1);
            // Try again writes the trigger for the definition that saved; it creates no second definition.
            await saveDirectlyFromUi();
            expect(order).toEqual(['definition', 'trigger', 'trigger']);
            expect(definitionActions.create).toHaveBeenCalledTimes(1);
            expect(editorAutomations.creates.at(-1)).toMatchObject({ workflowDefinitionId: createdDefinitionId() });
            // The created definition owns the unsaved draft from here. A fresh New never shows it, so a
            // reopened editor cannot create the Workflow a second time.
            await screen.unmount();
            const fresh = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
            await act(async () => {});
            expect(readBodyProps()?.draftStore.get().name).not.toBe('Nightly release');
            await fresh.unmount();
            // Opening that saved definition continues it, with its trigger still waiting to be saved.
            const reopened = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: createdDefinitionId() }} />);
            await vi.waitFor(() => expect(readBodyProps()?.draftStore.get().name).toBe('Nightly release'));
            expect((readBodyProps()?.triggersSection as React.ReactElement<{ draft: { adds: unknown[] } }>).props.draft.adds).toHaveLength(1);
            expect(readBodyProps()?.saveConflict).toBeNull();
            await reopened.unmount();
            // A different saved definition never shows it.
            const other = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: '00000000-0000-4000-8000-0000000000aa' }} />);
            await vi.waitFor(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
            expect(readBodyProps()?.draftStore.get().name).toBe('Saved workflow');
            await other.unmount();
            expect(definitionActions.create).toHaveBeenCalledTimes(1);
        });

        it.each(['before-retarget-read', 'before-retarget-write'] as const)('Save as workflow: retries the replacement trigger after a competing save %s', async (when) => {
            const { storeTriggerWorkflowSeed } = await import('../triggers/triggerWorkflowSeed');
            definitionActions.create.mockImplementation(async (request) => ({ definitionId: SAVED_TRIGGER_WORKFLOW_ID,
                access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 }, definition: WorkflowDefinitionV1Schema.parse(request.definition), metadata: request.metadata }));
            const definition = {
                version: 1, inputs: [],
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
                blocks: [{ kind: 'step', id: 'digest', document: { text: 'Morning digest', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
            };
            const triggerRow = createWorkflowAutomationDetailFixture({ id: TRIGGER_SET_ID,
                revision: 8, triggerId: 'trigger-2', definition: WorkflowDefinitionV1Schema.parse(definition) });
            if (triggerRow.executionRecipe?.v !== 2) throw new Error('Expected the current Workflow recipe');
            editorAutomations.rows.set(TRIGGER_SET_ID, { ...triggerRow, managedTarget: null,
                executionRecipe: { ...triggerRow.executionRecipe, managedTarget: null } });
            const seedId = storeTriggerWorkflowSeed({
                definition: definition as never,
                retarget: { scope: 'account', automationId: TRIGGER_SET_ID, triggerId: 'trigger-1', expectedRevision: 3 },
            });
            const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
            const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new', triggerWorkflowSeedId: seedId }} />);
            // The draft can hold an edit the trigger never saved; what the trigger ran is what counts.
            const storedDefinition = WorkflowDefinitionV1Schema.parse({ ...definition,
                blocks: [{ ...definition.blocks[0], document: { text: 'Evening digest', references: [], attachments: [] } }] });
            editorAutomations.rows.set(TRIGGER_SET_ID, { ...createWorkflowAutomationDetailFixture({ id: TRIGGER_SET_ID,
                revision: 8, triggerId: 'trigger-2', definition: storedDefinition }), managedTarget: null });
            const replacementSeedId = storeTriggerWorkflowSeed({
                definition: WorkflowDefinitionV1Schema.parse(definition),
                retarget: { scope: 'account', automationId: TRIGGER_SET_ID, triggerId: 'trigger-2', expectedRevision: 8,
                    savedTarget: { kind: 'inline', definition: storedDefinition } },
            });
            await screen.update(<WorkflowEditorHostScreen source={{ kind: 'new', triggerWorkflowSeedId: replacementSeedId }} />);
            // The trigger's own steps open as the draft; nothing is written yet.
            expect(readBodyProps()?.draftStore.get().blocks[0]).toMatchObject({ id: 'digest' });
            expect(editorAutomations.reconciles).toHaveLength(0);
            const draft = readBodyProps()?.draftStore.get();
            if (draft === undefined) throw new Error('Expected the seeded draft');
            await act(async () => readBodyProps()?.onChange({ ...draft, name: 'Morning digest' } as never));

            const { updateWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
            const competingSchedule = { kind: 'interval', everyMs: 172800000, scheduleExpr: null, timezone: null } as const;
            const saveCompetingSchedule = async () => {
                expect(editorArtifacts.list().map(row => row.id)).toEqual([createdDefinitionId()]);
                await updateWorkflowTrigger({
                    automationId: TRIGGER_SET_ID, triggerId: 'trigger-2', expectedRevision: 8,
                    patch: { trigger: { kind: 'schedule', schedule: competingSchedule } },
                });
            };
            const handle = editorAutomations.handle.bind(editorAutomations);
            const competingWrite = when === 'before-retarget-write'
                ? vi.spyOn(editorAutomations, 'handle').mockImplementation(async (url, init): Promise<Response | undefined> => {
                    if (url.pathname !== `/v3/automations/${TRIGGER_SET_ID}` || init?.method !== 'PUT'
                        || JSON.parse(String(init.body)).workflowDefinitionId !== createdDefinitionId()) return handle(url, init);
                    competingWrite?.mockRestore();
                    await saveCompetingSchedule();
                    const response = await handle(url, init);
                    expect(response?.status).toBe(409);
                    // The fixture enforces CAS. The actual Home route supplies this wire code.
                    return Response.json({ error: 'automation_template_version_conflict' }, { status: 409 });
                })
                : undefined;
            if (when === 'before-retarget-read') editorArtifacts.afterNextCreate(saveCompetingSchedule);
            try {
                await saveDirectlyFromUi();
            } finally {
                competingWrite?.mockRestore();
            }
            expect(editorAutomations.rows.get(TRIGGER_SET_ID)).toMatchObject({
                templateVersion: 9, workflowDefinitionId: null, triggers: [{ id: 'trigger-2', schedule: competingSchedule }],
            });
            expect(readBodyProps()?.saveStatus).toEqual({ kind: 'failed', workflowSaved: true, reason: 'workflows.triggers.editor.retargetFailed' });

            await saveDirectlyFromUi();
            expect(editorAutomations.rows.get(TRIGGER_SET_ID)).toMatchObject({
                templateVersion: 10, workflowDefinitionId: createdDefinitionId(),
                triggers: [{ id: 'trigger-2', schedule: competingSchedule }],
            });
            expect(definitionActions.create).toHaveBeenCalledTimes(1);
            expect(editorArtifacts.list().map(row => row.id)).toEqual([createdDefinitionId()]);
            expect(readBodyProps()?.saveStatus?.kind).toBe('saved');
            await screen.unmount();
            const reopened = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: createdDefinitionId() }} />);
            await vi.waitFor(() => expect(readBodyProps()?.draftStore.get().name).toBe('Morning digest'));
            await reopened.unmount();
        });

        it.each([
            { now: 'this Workflow, its answer was lost', choose: undefined },
            { now: 'other steps', choose: 'keep' },
            { now: 'other steps', choose: 'use' },
            { now: 'another Workflow', choose: 'keep' },
        ] as const)('Save as workflow: pressed again when the trigger runs $now ($choose)', async ({ now, choose }) => {
            const { storeTriggerWorkflowSeed } = await import('../triggers/triggerWorkflowSeed');
            const { updateWorkflowTrigger, listWorkflowTriggerSets } = await import('@/sync/domains/workflows/workflowTriggerActions');
            const step = (text: string) => WorkflowDefinitionV1Schema.parse({
                version: 1, inputs: [],
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
                blocks: [{ kind: 'step', id: 'digest', document: { text, references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
            });
            const definition = step('Morning digest');
            const row = createWorkflowAutomationDetailFixture({ id: TRIGGER_SET_ID, revision: 8, triggerId: 'trigger-2', definition });
            if (row.executionRecipe?.v !== 2) throw new Error('Expected the current Workflow recipe');
            editorAutomations.rows.set(TRIGGER_SET_ID, { ...row, managedTarget: null, executionRecipe: { ...row.executionRecipe, managedTarget: null } });
            const readTarget = async () => (await listWorkflowTriggerSets({ automationId: TRIGGER_SET_ID }))[0]?.target;
            const seedId = storeTriggerWorkflowSeed({ definition, retarget: { scope: 'account', automationId: TRIGGER_SET_ID,
                triggerId: 'trigger-2', expectedRevision: 8, savedTarget: await readTarget() } });
            const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new', triggerWorkflowSeedId: seedId }} />);
            await act(async () => readBodyProps()?.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Morning digest' }));

            const other = now === 'another Workflow' ? { kind: 'workflow', ref: 'builtin:review-and-converge' } as const
                : { kind: 'inline', definition: step('Somebody else’s digest') } as const;
            const handle = editorAutomations.handle.bind(editorAutomations);
            const lostAnswer = choose === undefined
                ? vi.spyOn(editorAutomations, 'handle').mockImplementation(async (url, init): Promise<Response | undefined> => {
                    const response = await handle(url, init);
                    return init?.method === 'PUT' ? Response.json({ error: 'unavailable' }, { status: 503 }) : response;
                }) : undefined;
            let competing: Promise<unknown> = Promise.resolve();
            if (choose !== undefined) editorArtifacts.afterNextCreate(async () => {
                competing = updateWorkflowTrigger({ automationId: TRIGGER_SET_ID, triggerId: 'trigger-2', expectedRevision: 8, patch: { target: other } });
                await competing;
            });
            try {
                await saveDirectlyFromUi();
            } finally {
                lostAnswer?.mockRestore();
            }
            await competing;
            expect(readBodyProps()?.saveStatus).toEqual({ kind: 'failed', workflowSaved: true, reason: 'workflows.triggers.editor.retargetFailed' });
            expect(editorAutomations.rows.get(TRIGGER_SET_ID)?.templateVersion).toBe(9);
            const saved = { kind: 'workflow', ref: createdDefinitionId() };

            await saveDirectlyFromUi();
            expect(editorAutomations.rows.get(TRIGGER_SET_ID)?.templateVersion).toBe(9);
            if (choose === undefined) {
                expect(await readTarget()).toEqual(saved);
            } else {
                expect(await readTarget()).toEqual(other);
                // Saving once more asks again, it never answers for the person.
                await saveDirectlyFromUi();
                expect(await readTarget()).toEqual(other);
                expect(readBodyProps()?.saveStatus).toMatchObject({ kind: 'failed', workflowSaved: true, reason: 'workflows.triggers.editor.retargetChanged' });
                expect(screen.findByTestId('workflow-editor-save-retry')).toBeNull();
                // A trigger that runs a Workflow can't be moved to another one, so that isn't offered.
                expect(screen.findByTestId('workflow-editor-trigger-use') === null).toBe(now === 'another Workflow');
                await screen.pressByTestIdAsync(`workflow-editor-trigger-${choose}`);
                await vi.waitFor(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
                expect(await readTarget()).toEqual(choose === 'use' ? saved : other);
            }
            expect(readBodyProps()?.saveStatus?.kind).toBe('saved');
            expect(editorArtifacts.list().map(artifact => artifact.id)).toEqual([createdDefinitionId()]);
            await screen.unmount();
        });

        /**
         * Leaving the editor is the same question as changing its source.
         *
         * The Run really is admitted — the person asked for it — but taking over
         * whatever page they are on now with this editor's navigation is not
         * this call's decision, exactly as it is not when the source changed
         * underneath it.
         */
        it('does not let a Run admitted before the editor closed navigate afterwards', async () => {
            await prepareRunAdmissionFixture();
            const admission = createDeferred<WorkflowRunStartResultV1>();
            runStartSpy.mockImplementationOnce(() => admission.promise);
            const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
            const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
            const draft = readBodyProps()?.draftStore.get();
            if (draft === undefined) throw new Error('Expected the new Workflow draft');
            await act(async () => readBodyProps()?.onChange({
                ...draft,
                name: 'Review',
                defaults: {
                    ...draft.defaults,
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                },
                blocks: [{
                    kind: 'step',
                    id: draft.blocks[0]!.id,
                    document: { text: 'Analyze the repository', references: [], attachments: [] },
                    input: [],
                    result: { kind: 'text' },
                }],
            }));
            await act(async () => requireDefined(
                readBodyProps()?.onChangeProjectTarget,
                'Expected a project-target change handler',
            )({
                machineId: 'machine-1',
                directory: '/Users/me/project',
            }));
            await act(async () => requireDefined(readBodyProps()?.onRunNow, 'Expected a Run now handler')());
            await vi.waitFor(() => expect(runStartSpy).toHaveBeenCalledTimes(1));

            await screen.unmount();

            admission.resolve({ admission: 'created', run: createWorkflowRunSummaryFixture({ id: 'admitted-after-close', origin: { kind: 'direct' } }) });
            await act(async () => {});

            expect(routerSpy.push).not.toHaveBeenCalled();
        });
    });

    /**
     * The editor body owns this page's one scroll, because the pinned command
     * surface has to stay on screen while the document scrolls beneath it. The
     * host must not wrap it in a second scroll owner.
     */
    it('adds no second scroll owner around the body that owns the page scroll', async () => {
        const { KeyboardAwareScrollView } = await import('@/components/ui/keyboardAvoidance/KeyboardAwareScrollView');
        const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);

        // A wide new draft opens on the Canvas, which fills the page and does not scroll it.
        await act(async () => { readBodyProps()!.onChangeView!('steps'); });
        const body = screen.findByType(WorkflowEditorBody);
        const pageScrolls = screen.findAllByType(KeyboardAwareScrollView);
        expect(pageScrolls).toHaveLength(1);
        expect(body.findAllByType(KeyboardAwareScrollView)).toEqual(pageScrolls);
    });

    it.each(['editor', 'agent'] as const)('reports the last step until the person picks another result (%s)', async entry => {
        const { createWorkflowBlock, insertWorkflowBlock, setWorkflowFinalOutput } = await import('@happier-dev/protocol/workflows/workflowDefinitionEditV1');
        const { WORKFLOW_AUTHORING_ACTION_ID } = await import('@happier-dev/protocol/actions/workflowAuthoringActionIds');
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const boundary = await serveMountedDraftActionHome();
        const execute = createFrontDoorActionExecute();
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: boundary.scope.serverId, runtimeAccountId: boundary.scope.accountId };
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        const read = () => readBodyProps()!.draftStore.get();
        const reported = () => read().finalOutput?.producer.blockId;
        const add = async () => {
            const step = createWorkflowBlock('step', new Set(read().blocks.map(({ id }) => id)));
            if (step.kind !== 'step') throw new Error('Expected an Agent step');
            const block = { ...step, document: { ...step.document, text: 'Summarize the previous step' } };
            await act(async () => {
                if (entry === 'editor') {
                    readBodyProps()!.onChange(insertWorkflowBlock(read(), { list: { kind: 'root' }, block }));
                    return;
                }
                const mounted = readBodyProps()!.mountedDraftActions!.getSnapshot()!;
                const result = await execute(WORKFLOW_AUTHORING_ACTION_ID.draftEdit, {
                    scope: mounted.scope, draftId: mounted.draftId, expectedDraftRevision: mounted.draftRevision,
                    ops: [{ kind: 'insert_block', list: { kind: 'root' }, afterBlockId: read().blocks.at(-1)!.id, block }],
                }, context);
                expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'applied' } });
            });
            return block.id;
        };
        const first = read().blocks[0]!.id;
        expect(reported()).toBe(first);
        const second = await add();
        expect(reported()).toBe(second);
        await act(async () => readBodyProps()!.onChange(setWorkflowFinalOutput(read(), { kind: 'result',
            producer: { blockId: first, scope: { kind: 'current' } }, path: [] })));
        await add();
        expect(reported()).toBe(first);
        await screen.unmount();
    });

    it('Test run runs the edited page in place without saving the Workflow', async () => {
        await prepareRunAdmissionFixture();
        setEditorMachines([createMachineFixture({ id: 'machine-1', activeAt: Date.now() })]);
        const definitionId = SAVED_TRIGGER_WORKFLOW_ID;
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} />);
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus.kind).toBe('saved'));
        const editor = readBodyProps()!;
        const { updateWorkflowBlock } = await import('@happier-dev/protocol/workflows/workflowDefinitionEditV1');
        await act(async () => {
            const draft = editor.draftStore.get();
            editor.onChange(updateWorkflowBlock({
                ...draft,
                inputs: [{ name: 'topic', valueType: 'string', required: true }],
            }, 'analyze', (block) => block.kind === 'step'
                ? { ...block, document: { ...block.document, text: 'Summarize only the changed files' } }
                : block));
            editor.onChangeProjectTarget!({ machineId: 'machine-1', directory: '/repo' });
        });

        await screen.pressByTestIdAsync('workflow-editor-menu.trigger');
        await settlePopoverLayout(screen);
        await screen.pressByTestIdAsync('workflow-editor-test-run');
        await vi.waitFor(() => expect(screen.findAllByType(WorkflowRunComposer)[0]?.props.inputs).toMatchObject([{ name: 'topic' }]));
        await act(async () => invokeTestInstanceHandler(runComposerInput(screen), 'onChangeText', 'Changed files'));
        await pressRunStart(screen);

        await vi.waitFor(() => expect(runStartSpy).toHaveBeenCalledOnce());
        const request = runStartSpy.mock.calls[0]![0];
        expect(request.source).toMatchObject({ kind: 'inline', sourceArtifactId: definitionId, definition: {
            blocks: expect.arrayContaining([expect.objectContaining({ id: 'analyze', document: expect.objectContaining({ text: 'Summarize only the changed files' }) })]),
        } });
        expect(request.inputs).toEqual({ topic: 'Changed files' });
        expect(readBodyProps()?.testRunId).toBe(request.runId);
        expect(readBodyProps()?.saveStatus.kind).toBe('unsaved');
        expect(definitionActions.update).not.toHaveBeenCalled();
        expect(routerSpy.push).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('keeps the editor mounted while the composer collects Run inputs', async () => {
        const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        const initialDraft = readBodyProps()?.draftStore.get();
        expect(initialDraft).toBeDefined();
        if (initialDraft === undefined) throw new Error('Expected the new Workflow draft');

        await act(async () => readBodyProps()?.onChange({
            ...initialDraft,
            inputs: [{ name: 'topic', valueType: 'string', required: true }],
        }));
        await act(async () => requireDefined(readBodyProps()?.onRunNow, 'Expected a Run now handler')());

        expect(screen.findAllByType(WorkflowEditorBody)).toHaveLength(1);
        expect(screen.findByTestId('workflow-run-inputs-main')).not.toBeNull();
        expect(runStartSpy).not.toHaveBeenCalled();
        await act(async () => invokeTestInstanceHandler(runComposerInput(screen), 'onChangeText', 'Unsubmitted topic'));
        await dismissRunComposer(screen);
        await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-main')).toBeNull());
        expect(screen.findAllByType(WorkflowEditorBody)).toHaveLength(1);
        expect(readBodyProps()?.draftStore.get().draftId).toBe(initialDraft.draftId);
        await act(async () => readBodyProps()?.onRunNow?.());
        expect(runComposerInput(screen).props.value).toBe('Unsubmitted topic');
        expect(runStartSpy).not.toHaveBeenCalled();
    });

    it('retains a launcher source only as initial Run inputs while saving origin-relative habit parameters', async () => {
        await prepareRunAdmissionFixture();
        const { buildReviewStartWorkflowDraftSeed } = await import('@/components/sessions/runs/launcher/reviewStartWorkflowDraft');
        const sourceSession = { serverId: 'server-a', sessionId: 'launcher-source' };
        const seed = buildReviewStartWorkflowDraftSeed({ input: { sessionId: sourceSession.sessionId,
            scope: 'repository', reviewers: [{ kind: 'engine', engineId: 'codex', includeSessionTranscript: true }] },
            instructions: 'Review the project', sourceSession, name: 'Review habit',
            project: { machineId: 'machine-a', directory: '/repo' }, executionTarget: 'session' });
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new',
            definitionDraftSeedId: storeWorkflowDefinitionDraftSeed(seed) }} />);
        await act(async () => readBodyProps()?.onRunNow?.());
        expect(screen.findByType(WorkflowRunComposer).props.values).toEqual({ sourceSession });
        await dismissRunComposer(screen);
        await saveDirectlyFromUi();
        expect(definitionActions.create.mock.calls.at(-1)?.[0].definition).toMatchObject({ inputs: [
            { name: 'sourceSession', defaultFrom: 'origin_session', inputType: { hostType: 'session' } },
        ] });
        expect(JSON.stringify(definitionActions.create.mock.calls.at(-1)?.[0].definition)).not.toContain(sourceSession.sessionId);
        expect(editorAutomations.reconciles).toHaveLength(0);
        await screen.unmount();
    });

    it('owns Run as at page scope and carries the selected target into admission', async () => {
        await prepareRunAdmissionFixture();
        const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        expect(readBodyProps()?.executionTarget).toBe('session');
        expect(readBodyProps()?.runAsTargets).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: 'session', available: true }),
            expect.objectContaining({ kind: 'detached_run', available: false }),
        ]));

        const draft = readBodyProps()?.draftStore.get();
        if (draft === undefined) throw new Error('Expected the new Workflow draft');
        await act(async () => readBodyProps()?.onChange({
            ...draft,
            name: 'Review',
            defaults: {
                ...draft.defaults,
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            },
            blocks: [{
                kind: 'step',
                id: draft.blocks[0]!.id,
                document: { text: 'Analyze the repository', references: [], attachments: [] },
                input: [],
                result: { kind: 'text' },
            }],
        }));
        await act(async () => requireDefined(
            readBodyProps()?.onChangeProjectTarget,
            'Expected a project-target change handler',
        )({
            machineId: 'machine-1',
            directory: '/Users/me/project',
        }));
        await act(async () => requireDefined(
            readBodyProps()?.onChangeExecutionTarget,
            'Expected an execution-target change handler',
        )('session'));
        await act(async () => requireDefined(readBodyProps()?.onRunNow, 'Expected a Run now handler')());
        const startProblem = () => screen.findAllByType(WorkflowRunComposer)[0]?.props.startProblem;
        await waitForHomeGovernance(() => {
            expect(runStartSpy.mock.calls.length > 0 || startProblem() != null).toBe(true);
        });
        expect(runStartSpy, JSON.stringify(startProblem())).toHaveBeenCalledTimes(1);
        // Session is the canonical default; the controller omits it on the wire.
        expect(runStartSpy.mock.calls[0]?.[0].executionTarget).toBeUndefined();
        expect(runStartSpy.mock.calls[0]?.[1]).toMatchObject({ externalActionTarget: {
            kind: 'machine', machineId: 'machine-1', project: { directory: '/Users/me/project' },
        } });
    });

    /**
     * UX §2.2 J1: one prompt is a workflow and Run now needs no name. The
     * admission metadata title is `min(1)` at the Protocol owner, so an
     * unnamed draft admits with no metadata at all — an empty title would be
     * refused after the page had already said Run now could proceed.
     */
    it('admits an unnamed draft without a title, and a named draft with exactly its trimmed title', async () => {
        await prepareRunAdmissionFixture();
        const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        const draft = readBodyProps()?.draftStore.get();
        if (draft === undefined) throw new Error('Expected the new Workflow draft');
        const authored = {
            ...draft,
            defaults: {
                ...draft.defaults,
                agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            },
            blocks: [{
                kind: 'step' as const,
                id: draft.blocks[0]!.id,
                document: { text: 'Analyze the repository', references: [], attachments: [] },
                input: [],
                result: { kind: 'text' as const },
            }],
        };
        await act(async () => readBodyProps()?.onChange({ ...authored, name: '   ' }));
        await act(async () => requireDefined(
            readBodyProps()?.onChangeProjectTarget,
            'Expected a project-target change handler',
        )({
            machineId: 'machine-1',
            directory: '/Users/me/project',
        }));
        await act(async () => requireDefined(readBodyProps()?.onRunNow, 'Expected a Run now handler')());
        await vi.waitFor(() => expect(runStartSpy).toHaveBeenCalledTimes(1));
        expect(runStartSpy.mock.calls[0]?.[0]).not.toHaveProperty('metadata');

        await act(async () => readBodyProps()?.onChange({ ...authored, name: '  Review  ' }));
        await act(async () => requireDefined(readBodyProps()?.onRunNow, 'Expected a Run now handler')());
        await vi.waitFor(() => expect(runStartSpy).toHaveBeenCalledTimes(2));
        expect(runStartSpy.mock.calls[1]?.[0]).toMatchObject({ metadata: { title: 'Review' } });
    });

    /**
     * A read that failed is not proof the workflow was deleted, and a blank page
     * is not an explanation. The neutral host states what happened and offers
     * the read again.
     */
    it.each(['Retry', 'Home reconnect'] as const)('recovers failed hydration through %s', async (recovery) => {
        const firstRead = createDeferred<true>();
        refuseArtifactRead = firstRead.promise;
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const serverId = editorAccount!.home.id;
        definitionActions.get.mockResolvedValueOnce({
                definitionId: SAVED_TRIGGER_WORKFLOW_ID,
                access: 'owner',
                revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Recovered workflow' },
                definition: {
                    version: 1,
                    inputs: [],
                    defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
                    blocks: [{
                        kind: 'step', id: 'review',
                        document: { text: 'Review', references: [], attachments: [] },
                        input: [], result: { kind: 'text' },
                    }],
                },
            });
        const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
        const screen = await renderScreen(
            <WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />,
        );
        try {
            await waitForHomeGovernance(() => expect(artifactReads).toEqual([SAVED_TRIGGER_WORKFLOW_ID]));
            await act(async () => publishHomeAccountChange(serverId, undefined, { source: 'connected', changesCatchUp: true }));
            expect(artifactReads).toEqual([SAVED_TRIGGER_WORKFLOW_ID]);
        } finally {
            await act(async () => firstRead.resolve(true));
        }

        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(screen.findByTestId('workflow-editor-error')).not.toBeNull();
        });
        expect(screen.findAllByType(WorkflowEditorBody)).toHaveLength(0);
        // This HTTP failure may throw at the transport boundary before the
        // Action returns an envelope. Assert the recoverable read outcome.
        expect(screen.findByTestId('workflow-editor-error-action')).not.toBeNull();
        expect(definitionActions.get).not.toHaveBeenCalled();
        expect(artifactReads).toEqual([SAVED_TRIGGER_WORKFLOW_ID]);

        refuseArtifactRead = false;
        if (recovery === 'Home reconnect') {
            await act(async () => publishHomeAccountChange(serverId, undefined, { source: 'connected', changesCatchUp: true }));
        } else {
            await screen.pressByTestIdAsync('workflow-editor-error-action');
        }
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(readBodyProps()?.draftStore.get().name).toBe('Recovered workflow');
        });

        expect(artifactReads).toEqual([SAVED_TRIGGER_WORKFLOW_ID, SAVED_TRIGGER_WORKFLOW_ID]);
        expect(definitionActions.get).toHaveBeenCalledOnce();
        expect(readBodyProps()?.draftStore.get()).toMatchObject({ name: 'Recovered workflow' });

        await act(async () => publishHomeAccountChange(serverId, undefined, { source: 'connected', changesCatchUp: true, firstConnect: true }));
        expect(artifactReads).toHaveLength(2);
    });

    it.for(['private', 'team'] as const)('opens saved Workflow Share with a %s model', async (source, { onTestFinished }) => {
        const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
        const connection = ProviderConnectionV1Schema.parse({
            v: 1, id: 'pc_studio', source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
            role: 'named', displayName: 'Studio', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1,
        });
        applyProviderCatalogSnapshot({ serverId: 'server-a', accountId: 'account-a' }, {
            status: 'ready', revision: 1, catalog: { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [connection] },
        }, true);
        onTestFinished(resetProviderCatalogSnapshotsForTests);
        const model = { agentTargetKey: buildBackendTargetKeyV2(agentTarget), modelId: 'reviewer' };
        definitionActions.get.mockResolvedValueOnce({
            definitionId: 'shared-definition-id',
            access: 'owner',
            revision: { headerVersion: 1, bodyVersion: 1 },
            metadata: { title: 'Nightly review' },
            definition: {
                version: 1, inputs: [], defaults: { agentTarget, modelSelection: {
                    v: 2, updatedAt: 1, ref: source === 'private'
                        ? { source: 'account_provider_connection', providerConnectionId: connection.id, ...model }
                        : { source: 'team_resource', resourceId: 'studio-team-model', teamId: 'team-a', expectedResourceRevision: 1,
                            deliveryMode: 'brokered', ...model },
                } },
                blocks: [{ kind: 'step', id: 'review', name: 'Review', document: { text: 'Review', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
            },
        } satisfies WorkflowDefinitionGetResultV1);
        const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: 'shared-definition-id' }} />);
        await act(async () => {});

        const ids = (readBodyProps()?.menuActions ?? []).map((action) => action.id);
        expect(ids.indexOf('share')).toBeGreaterThanOrEqual(0);
        expect(ids.indexOf('share')).toBeLessThan(ids.indexOf('export'));

        const modalCount = visibleModals().length;
        await act(async () => { readBodyProps()?.menuActions?.find((action) => action.id === 'share')?.onSelect(); });
        expect(visibleModals()).toHaveLength(modalCount + 1);
        expect(readCustomModal('document-share-modal')).toMatchObject({
            props: { kind: 'workflow-definition.v1', artifactId: 'shared-definition-id', linkPath: '/workflows/shared-definition-id' },
            chrome: { testID: 'document-share-modal' },
        });
        const summary = screen.findByTestId('document-share-summary')!.findAllByType('Text' as React.ElementType).flatMap(collectNodeText).join(' ');
        if (source === 'private') expect(summary).toContain('shareSheet.documents.notes.privateWorkflowConnection(step=Review,connection=Studio)');
        else expect(summary).not.toContain('shareSheet.documents.notes.privateWorkflowConnection');
        expect(screen.findByTestId('document-share-tab:people')).not.toBeNull();
        expect(screen.findByTestId('document-share-public-link')).not.toBeNull();
        expect(screen.findByTestId('document-share-publish-to-store')).not.toBeNull();
        expect(screen.findByTestId('document-share-send-copy')).not.toBeNull();
        expect(typeof readCustomModal('document-share-modal')?.props?.onSendCopy).toBe('function');
        await screen.pressByTestIdAsync('document-share-public-link');
        expect(screen.findByTestId('document-share-pane:link')).not.toBeNull();
    });

    it('offers no Share for a draft that has never been saved', async () => {
        const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        await act(async () => {});
        expect((readBodyProps()?.menuActions ?? []).some((action) => action.id === 'share')).toBe(false);
    });

    it('retires a saved private draft immediately and refetches it on Account switch', async () => {
        const accountB = createDeferred<WorkflowDefinitionGetResultV1>();
        const definitionId = '00000000-0000-4000-8000-000000000006';
        const definition = (text: string): WorkflowDefinitionGetResultV1 => ({
            definitionId,
            access: 'owner',
            revision: { headerVersion: 1, bodyVersion: 1 },
            metadata: { title: text },
            definition: {
                version: 1,
                inputs: [],
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
                blocks: [{
                    kind: 'step', id: 'review',
                    document: { text, references: [], attachments: [] },
                    input: [], result: { kind: 'text' },
                }],
            },
        });
        definitionActions.get
            .mockResolvedValueOnce(definition('Account A private prompt'))
            .mockImplementationOnce(() => accountB.promise);
        const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} />);
        await act(async () => {});
        expect(readBodyProps()?.draftStore.get()).toMatchObject({ name: 'Account A private prompt' });

        await act(async () => {
            switchEditorAccountScope({ serverId: 'server-a', accountId: 'account-b' });
        });
        expect(screen.findByTestId('workflow-editor-loading')).toBeTruthy();
        expect(screen.findAllByType(WorkflowEditorBody)).toHaveLength(0);
        expect(definitionActions.get).toHaveBeenCalledTimes(2);

        accountB.resolve(definition('Account B private prompt'));
        await act(async () => {});
        expect(readBodyProps()?.draftStore.get()).toMatchObject({ name: 'Account B private prompt' });
    });

    it('keeps W3U-03 per-keystroke deep equality bounded and memoizes trigger elements across selection changes', async () => {
        const historyMod = await import('../editor/useWorkflowEditorHistory');
        const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        await act(async () => {});

        const initialBody = readBodyProps()!;
        const initialDraft = initialBody.draftStore.get();
        const snapSpy = vi.spyOn(historyMod, 'workflowEditorSnapshotsEqual');
        try {
            const typeChar = async (text: string) => {
                const current = readBodyProps()!.draftStore.get();
                const first = current.blocks[0]!;
                if (first.kind !== 'step') throw new Error('Expected first block to be step');
                const next: WorkflowEditorDraft = {
                    ...current,
                    blocks: [{ ...first, document: { ...first.document, text } }, ...current.blocks.slice(1)],
                };
                await act(async () => { readBodyProps()!.onChange(next, 'Edit prompt', false); });
            };

            snapSpy.mockClear();
            await typeChar('h');
            expect(snapSpy.mock.calls.length).toBeLessThanOrEqual(1);

            snapSpy.mockClear();
            await typeChar('he');
            expect(snapSpy.mock.calls.length).toBeLessThanOrEqual(1);

            snapSpy.mockClear();
            await typeChar('hel');
            expect(snapSpy.mock.calls.length).toBeLessThanOrEqual(1);
            expect(readBodyProps()!.draftStore.get().blocks[0]).toMatchObject({ document: { text: 'hel' } });
            expect(initialDraft.blocks[0]).toMatchObject({ document: { text: '' } });

            const beforeSelect = readBodyProps()!;
            await act(async () => { beforeSelect.onSelectBlock(initialDraft.blocks[0]!.id); });
            const afterSelect = readBodyProps()!;
            expect(afterSelect.triggersSection).toBe(beforeSelect.triggersSection);
            expect(afterSelect.triggersSentence).toBe(beforeSelect.triggersSentence);
        } finally {
            snapSpy.mockRestore();
        }
    });

    it('W4-06: skips O(AST) workflowEditorSnapshotsEqual on step prompt keystrokes, stabilizes triggerBodyProps across dirty flips, and restores clean on backspace', async () => {
        const historyMod = await import('../editor/useWorkflowEditorHistory');
        const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        await act(async () => {});

        const before = readBodyProps()!;
        expect(before.saveStatus.kind).toBe('notSaved');
        const beforeTriggersSection = before.triggersSection;
        const beforeTriggersSentence = before.triggersSentence;
        const snapSpy = vi.spyOn(historyMod, 'workflowEditorSnapshotsEqual');
        try {
            const typeChar = async (text: string) => {
                const current = readBodyProps()!.draftStore.get();
                const first = current.blocks[0]!;
                if (first.kind !== 'step') throw new Error('Expected first block to be step');
                const next: WorkflowEditorDraft = {
                    ...current,
                    blocks: [{ ...first, document: { ...first.document, text } }, ...current.blocks.slice(1)],
                };
                await act(async () => { readBodyProps()!.onChange(next, 'Edit prompt', false); });
            };

            snapSpy.mockClear();
            await typeChar('h');
            expect(readBodyProps()!.saveStatus.kind).toBe('unsaved');
            // Dirty flip must NOT recreate trigger section or sentence JSX elements.
            expect(readBodyProps()!.triggersSection).toBe(beforeTriggersSection);
            expect(readBodyProps()!.triggersSentence).toBe(beforeTriggersSentence);

            for (const text of ['he', 'hel', 'hell', 'hello', 'hellow', 'hellowo', 'hellowor', 'helloworl', 'helloworld']) {
                await typeChar(text);
            }
            expect(snapSpy).toHaveBeenCalledTimes(0);

            // Backspacing all the way back to baseline text accurately clears dirty back to clean.
            await typeChar('');
            expect(readBodyProps()!.saveStatus.kind).toBe('notSaved');
        } finally {
            snapSpy.mockRestore();
        }
    });
});

/** Dismisses the Run now composer the way a person does: through its presenter (outside press, Escape). */
async function dismissRunComposer(screen: Readonly<{ findAll: (predicate: (node: import('react-test-renderer').ReactTestInstance) => boolean) => import('react-test-renderer').ReactTestInstance[] }>) {
    const presenter = screen.findAll((node) => typeof node.props.onRequestClose === 'function'
        && node.findAll((child) => child.props.testID === 'workflow-run-inputs').length > 0).at(-1);
    await act(async () => { invokeTestInstanceHandler(presenter, 'onRequestClose', undefined, 'Run composer presenter'); });
}

it('opens saved positional cleanup read-only with its original blocks', async () => {
    const boundary = await serveMountedDraftActionHome(createWorkflowDefinitionFixture({
        blocks: [
            { kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] } },
            { kind: 'wait', id: 'cleanup', document: { text: 'Cleanup', references: [], attachments: [] }, runWhen: 'always' },
        ],
    }));
    const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
    await vi.waitFor(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
    expect(readBodyProps()?.documentPresentation?.editable).toBe(false);
    expect(screen.findByTestId('workflow-editor-legacy-read-only')).not.toBeNull();
    expect(screen.findByTestId('workflow-editor-upgrade-cleanup')).toBeNull();
    expect(readBodyProps()?.draftStore.get().blocks).toMatchObject([{ id: 'review' }, { id: 'cleanup', runWhen: 'always' }]);
    expect(boundary.updates).toHaveLength(0);
    await screen.unmount();
});

it.each([
    { list: 'onRunFailure', leaveWithoutSaving: false },
    { list: 'alwaysAtEnd', leaveWithoutSaving: false },
    { list: 'alwaysAtEnd', leaveWithoutSaving: true },
] as const)('saves and runs a $list-only edit (leave without saving: $leaveWithoutSaving)', async ({ list, leaveWithoutSaving }) => {
    const { updateWorkflowBlock } = await import('@happier-dev/protocol/workflows/workflowDefinitionEditV1');
    const serverIdentityId = 'srv_workflow-editor-handlers';
    const target = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
    const definition = createWorkflowDefinitionFixture({
        defaults: { agentTarget: target },
        [list]: [{ kind: 'wait', id: 'handler', document: { text: 'Original handler', references: [], attachments: [] } }],
    });
    const boundary = await serveMountedDraftActionHome(definition, true, serverIdentityId);
    runActionBoundary = await createExternalActionAccountHttpBoundary({
        serverUrl: boundary.homes.home!.serverUrl, serverIdentityId, accountId: 'account-a',
        machineId: 'machine-a', actionId: 'workflow.run.start', tokenEpoch: 0,
        execute: async (raw, context) => runStartSpy(WorkflowRunStartRequestV1Schema.parse(raw), { externalActionTarget: context.target }),
    });
    setEditorMachines([createMachineFixture({ id: 'machine-a', activeAt: Date.now() })]);
    const source = { kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID } as const;
    const open = () => renderRunEditor(<WorkflowEditorHostScreen source={source} />);
    let screen = await open();
    await waitForHomeGovernance(() => expect(readBodyProps()?.saveStatus.kind).toBe('saved'));
    const editor = readBodyProps()!;
    const expected = { id: 'handler', document: { text: 'Edited handler' } };
    expect(editor.draftStore.get()[list]).toMatchObject([{ id: 'handler', document: { text: 'Original handler' } }]);
    await act(async () => editor.onChange(updateWorkflowBlock(editor.draftStore.get(), 'handler', block => block.kind === 'wait'
        ? { ...block, document: { ...block.document, text: expected.document.text } } : block)));
    expect(readBodyProps()?.saveStatus.kind).toBe('unsaved');

    if (leaveWithoutSaving) {
        expect(boundary.updates).toHaveLength(0);
        await screen.unmount();
        screen = await open();
        await waitForHomeGovernance(() => expect(readBodyProps()?.draftStore.get()[list]).toMatchObject([expected]));
    }
    await saveDirectlyFromUi();
    expect(boundary.updates).toHaveLength(1);
    expect(readBodyProps()?.saveStatus.kind).toBe('saved');
    await screen.unmount();

    screen = await open();
    await waitForHomeGovernance(() => expect(readBodyProps()?.draftStore.get()[list]).toMatchObject([expected]));
    await act(async () => readBodyProps()!.onChangeProjectTarget!({ machineId: 'machine-a', directory: '/repo' }));
    await act(async () => readBodyProps()!.onRunNow!());
    await vi.waitFor(() => expect(runStartSpy).toHaveBeenCalledOnce());
    const [request, context] = runStartSpy.mock.calls[0]!;
    expect(request.source).toMatchObject({ kind: 'inline', sourceArtifactId: source.definitionId,
        definition: { [list]: [expected], defaults: { agentTarget: target } } });
    expect(context.externalActionTarget).toMatchObject({ kind: 'machine', machineId: 'machine-a' });
    await screen.unmount();
});

it.each(['plain', 'e2ee'] as const)('saves and cold opens recorded Suite answers in a %s Account', async mode => {
    const { readSuiteStartingState, setSuiteOutsideServices } = await import('@/sync/domains/workflows/workflowSuiteStartingState');
    const { BrowserRequestRulesV1Schema } = await import('@happier-dev/protocol/browser/requestRules/v1');
    const { createPreparedBrowserRequests } = await import('../../../../../cli/src/daemon/browser/sidecar/preparedRequests');
    const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
    const base = createWorkflowDefinitionFixture({ defaults: { agentTarget } });
    const definition = createWorkflowDefinitionFixture({ ...base, purpose: 'suite', blocks: [{
        kind: 'group', purpose: 'setup', id: 'setup', body: [{
            kind: 'action', id: 'open', actionId: 'browser.view.open',
            input: {
                kind: { kind: 'literal', value: 'openView' }, platform: { kind: 'literal', value: 'web' },
                viewId: { kind: 'literal', value: 'shop' }, browserSessionId: { kind: 'literal', value: 'shop-run' },
                commandId: { kind: 'literal', value: 'open' }, engineOverride: { kind: 'literal', value: 'managed' },
                target: { kind: 'literal', value: { kind: 'externalUrl', targetId: 'shop', url: 'http://localhost:5173/' } },
            },
        }],
    }, ...base.blocks] });
    const serverIdentityId = 'srv_workflow-editor-recorded-answers';
    const boundary = await serveMountedDraftActionHome(definition, true, serverIdentityId, undefined, mode);
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const account = await captureLazyActionAccountContext(boundary.scope.serverId);
    const machine = await (async () => {
        try {
            const { encryption } = await account.resolveAccountEncryption();
            return await createExternalActionAccountHttpBoundary({
                serverUrl: account.endpointUrl, serverIdentityId, accountId: account.accountId,
                ...(encryption ? { encryption } : {}),
                machineId: 'machine-a', actionId: 'workflow.run.start', tokenEpoch: 0,
                execute: async (raw, context) => runStartSpy(WorkflowRunStartRequestV1Schema.parse(raw), { externalActionTarget: context.target }),
            });
        } finally {
            account.dispose();
        }
    })();
    runActionBoundary = machine;
    await publishMachineInventoryForTest(boundary.scope, [{
        ...machine.machineProjection, storageMode: mode, access: machine.machine.access,
    }]);
    const source = { kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID } as const;
    const open = () => renderRunEditor(<WorkflowEditorHostScreen source={source} />);
    const selected = ['/tile-a', '/tile-c'];
    let screen = await open();
    await waitForHomeGovernance(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
    const editor = readBodyProps()!;
    const draft = setSuiteOutsideServices(editor.draftStore.get(), [{
        id: 'maps', name: 'Maps', origins: ['https://maps.example'], mode: 'answers',
        answers: selected.map(path => ({ method: 'GET', path, headers: {}, status: 200, body: { encoding: 'utf8', data: path } })),
    }]);
    expect(readSuiteStartingState(draft).services[0]?.answers?.map(answer => answer.path)).toEqual(selected);
    await act(async () => editor.onChange(draft));
    await saveDirectlyFromUi();
    await waitForHomeGovernance(() => expect(boundary.updates).toHaveLength(1));
    expect(JSON.stringify(boundary.updates[0])).not.toMatch(/Authorization|Cookie|fixture-token/iu);
    if (mode === 'e2ee') expect(boundary.updates[0]?.body).not.toContain('/tile-a');
    await screen.unmount();

    screen = await open();
    await waitForHomeGovernance(() => expect(readSuiteStartingState(readBodyProps()!.draftStore.get()).services[0]?.answers?.map(answer => answer.path)).toEqual(selected));
    await act(async () => readBodyProps()!.onChangeProjectTarget!({ machineId: 'machine-a', directory: '/repo' }));
    await act(async () => readBodyProps()!.onRunNow!());
    const composer = screen.findAllByType(WorkflowRunComposer)[0];
    if (composer && runStartSpy.mock.calls.length === 0 && !composer.props.startProblem) await pressRunStart(screen);
    const startProblem = () => screen.findAllByType(WorkflowRunComposer)[0]?.props.startProblem;
    await waitForHomeGovernance(() => expect(runStartSpy.mock.calls.length > 0 || startProblem() != null).toBe(true));
    expect(runStartSpy, JSON.stringify(startProblem())).toHaveBeenCalledOnce();
    const starting = runStartSpy.mock.calls[0]![0].source;
    if (starting.kind !== 'inline') throw new Error('Expected the Account definition to supply the Run');
    expect(starting.sourceArtifactId).toBe(source.definitionId);
    const setup = WorkflowDefinitionV1Schema.parse(starting.definition).blocks.find(block => block.kind === 'group' && block.purpose === 'setup');
    const set = setup?.kind === 'group' ? setup.body.find(block => block.kind === 'action' && block.actionId === 'browser.requestRules.set') : undefined;
    const rules = set?.kind === 'action' ? set.input.rules : undefined;
    if (rules?.kind !== 'literal') throw new Error('Expected the saved rules in the Run');
    const policy = createPreparedBrowserRequests(BrowserRequestRulesV1Schema.parse(rules.value));
    const request = (path: string) => policy.answerRequest({ method: 'GET', address: 'https://maps.example' + path });
    expect(request('/tile-a')).toMatchObject({ kind: 'answer', answer: { body: { data: '/tile-a' } } });
    expect(request('/tile-b')).toMatchObject({ kind: 'block' });
    expect(request('/tile-c')).toMatchObject({ kind: 'answer', answer: { body: { data: '/tile-c' } } });
    await screen.unmount();
});

it('passes recovered JSON defaults and literals to Run without storing private launch values', async () => {
    const serverIdentityId = 'srv_workflow-editor-recovered-json';
    const target = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
    const boundary = await serveMountedDraftActionHome(createWorkflowDefinitionFixture({ defaults: { agentTarget: target } }), true, serverIdentityId);
    runActionBoundary = await createExternalActionAccountHttpBoundary({
        serverUrl: boundary.homes.home!.serverUrl, serverIdentityId, accountId: 'account-a',
        machineId: 'machine-a', actionId: 'workflow.run.start', tokenEpoch: 0,
        execute: async (raw, context) => runStartSpy(WorkflowRunStartRequestV1Schema.parse(raw), { externalActionTarget: context.target }),
    });
    setEditorMachines([createMachineFixture({ id: 'machine-a', activeAt: Date.now() })]);
    const source = { kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID } as const;
    const open = () => renderRunEditor(<WorkflowEditorHostScreen source={source} />);
    const screen = await open();
    await waitForHomeGovernance(() => expect(readBodyProps()?.saveStatus.kind).toBe('saved'));
    const json = { sourceConfig: 'blue', setupInput: { count: 2 }, environmentVariables: ['public'], keep: true };
    const privateValue = ['draft', 'launch', 'fixture'].join('-');
    const { setWorkflowInputs, updateWorkflowBlock } = await import('@happier-dev/protocol/workflows/workflowDefinitionEditV1');
    await act(async () => {
        const editor = readBodyProps()!;
        const draft = editor.draftStore.get();
        const firstStep = draft.blocks.find(block => block.kind === 'step')!;
        const withLiteral = updateWorkflowBlock(draft, firstStep.id, block => block.kind === 'step'
            ? { ...block, input: [{ kind: 'literal', value: json }] } : block);
        editor.onChange(setWorkflowInputs({ ...withLiteral, defaults: { ...draft.defaults, environmentVariables: { API_KEY: privateValue } } },
            [{ name: 'payload', valueType: 'json', required: false, default: json }]));
        editor.onChangeProjectTarget!({ machineId: 'machine-a', directory: '/owned/recovered-json' });
    });
    const storage = getPersistenceStorage();
    const key = storage.getAllKeys().find(key => key.startsWith(WORKFLOW_DEVICE_DRAFT_PREFIX));
    expect(key).toBeDefined();
    expect(storage.getString(key!)?.includes(privateValue)).toBe(false);
    await screen.unmount();

    const reopened = await open();
    await waitForHomeGovernance(() => expect(readBodyProps()?.draftStore.get().inputs[0]?.default).toEqual(json));
    expect(reopened.findByTestId('workflow-editor-device-draft-warning')).not.toBeNull();
    expect(readBodyProps()!.draftStore.get().defaults.environmentVariables === undefined).toBe(true);
    await act(async () => readBodyProps()!.onRunNow!());
    if (reopened.findAllByType(WorkflowRunComposer).length > 0) await pressRunStart(reopened);
    await vi.waitFor(() => expect(runStartSpy).toHaveBeenCalledOnce());
    const [request] = runStartSpy.mock.calls[0]!;
    expect(request.inputs).toEqual({ payload: json });
    expect(request.source).toMatchObject({ kind: 'inline', definition: {
        blocks: expect.arrayContaining([expect.objectContaining({ kind: 'step', input: [{ kind: 'literal', value: json }] })]),
    } });
    await reopened.unmount();
});

it('offers to cancel the request before the Home answers a start on a sleeping computer', async () => {
    const serverIdentityId = 'srv_workflow-editor-sleeping';
    const machine = createMachineFixture({
        id: 'machine-a', active: false, activeAt: Date.now() - 3_600_000,
        managedInputRuntime: { nativeReady: false, wakeState: 'asleep', state: 'asleep' },
    });
    const admission = createDeferred<void>();
    const boundary = await serveMountedDraftActionHome(undefined, true, serverIdentityId);
    runActionBoundary = await createExternalActionAccountHttpBoundary({
        serverUrl: boundary.homes.home!.serverUrl, serverIdentityId, accountId: 'account-a',
        machineId: machine.id, machine, actionId: 'workflow.run.start', tokenEpoch: 0,
        execute: async (raw, context) => {
            await admission.promise;
            return await runStartSpy(WorkflowRunStartRequestV1Schema.parse(raw), { externalActionTarget: context.target });
        },
    });
    setEditorMachines([machine]);
    const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
    try {
        await waitForHomeGovernance(() => expect(readBodyProps()?.saveStatus.kind).toBe('saved'));
        await act(async () => readBodyProps()!.onChangeProjectTarget!({ machineId: machine.id, directory: '/repo' }));
        await act(async () => { readBodyProps()!.onRunNow!(); });
        if (!screen.findByTestId('workflow-run-inputs-starting')) await pressRunStart(screen);
        await vi.waitFor(() => expect(screen.findHostByTestId('workflow-run-inputs-starting')).not.toBeNull());
        expect(runStartSpy).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(screen.findAllByProps({ accessibilityLabel: t('approvals.cancelRequest') }).some(node =>
            typeof node.props.onPress === 'function' && !node.props.disabled)).toBe(true));
    } finally {
        admission.resolve();
        await screen.unmount();
    }
});

it('takes an authored Group and Always step through Run admission into Debug', async () => {
    const serverIdentityId = 'srv_workflow-editor-journey';
    const boundary = await serveMountedDraftActionHome(undefined, true, serverIdentityId);
    runActionBoundary = await createExternalActionAccountHttpBoundary({
        serverUrl: boundary.homes.home!.serverUrl, serverIdentityId, accountId: 'account-a',
        machineId: 'machine-a', actionId: 'workflow.run.start', tokenEpoch: 0,
        execute: async (raw, context) => runStartSpy(WorkflowRunStartRequestV1Schema.parse(raw), { externalActionTarget: context.target }),
    });
    setEditorMachines([createMachineFixture({ id: 'machine-a', activeAt: Date.now() })]);
    const { addWorkflowEditorBlock } = await import('../editor/WorkflowBlockListEditor');
    const { updateWorkflowBlock } = await import('@happier-dev/protocol/workflows/workflowDefinitionEditV1');
    const { storeWorkflowDebugRunSeed } = await import('@/sync/domains/workflows/workflowDebugRunSeed');
    const definitionId = SAVED_TRIGGER_WORKFLOW_ID;
    const project = { machineId: 'machine-a', directory: '/repo' };
    const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} />);
    await waitForHomeGovernance(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
    const editor = readBodyProps()!;
    const add = (list: Parameters<typeof addWorkflowEditorBlock>[0]['list'], request: Parameters<typeof addWorkflowEditorBlock>[0]['request']) =>
        addWorkflowEditorBlock({ draft: editor.draftStore.get(), list, request, onChange: editor.onChange, onSelect: () => {} });
    await act(async () => add({ kind: 'root' }, { kind: 'group' }));
    const group = editor.draftStore.get().blocks.at(-1);
    if (group?.kind !== 'group') throw new Error('Expected the authored Group');
    await act(async () => add({ kind: 'groupAlways', groupId: group.id }, { kind: 'wait' }));
    const authored = editor.draftStore.get().blocks.at(-1);
    if (authored?.kind !== 'group') throw new Error('Expected the authored Always list');
    const bodyId = authored.body[0]!.id;
    const cleanupId = authored.always![0]!.id;
    const fillPrompt = (blockId: string, text: string) => editor.onChange(updateWorkflowBlock(editor.draftStore.get(), blockId, block =>
        block.kind === 'step' || block.kind === 'wait' ? { ...block, document: { ...block.document, text } } : block));
    await act(async () => {
        fillPrompt(bodyId, 'Review the change');
        fillPrompt(cleanupId, 'Record the result');
        editor.onChangeProjectTarget!(project);
    });
    expect(boundary.updates).toHaveLength(0);
    await act(async () => { readBodyProps()!.onSave!(); });
    await waitForHomeGovernance(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
    expect(boundary.updates).toHaveLength(1);
    await act(async () => { readBodyProps()!.onRunNow!(); });
    await vi.waitFor(() => expect(runStartSpy).toHaveBeenCalledOnce());
    const { runId } = runStartSpy.mock.calls[0]![0];
    const admitted = await runStartSpy.mock.results[0]!.value;
    expect(admitted.run.id).toBe(runId);
    await screen.unmount();

    const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const { definition: acceptedDefinition } = await getWorkflowDefinition({ definitionId });
    const fromOccurrencePath = { blockId: cleanupId, scope: [] };
    const debugRunSeedId = storeWorkflowDebugRunSeed({
        sourceRunId: runId, sourceAttemptId: 'cleanup-attempt', definitionId, fromOccurrencePath,
        sourceStructure: { definition: acceptedDefinition, frozenChildren: {} },
        stepLabel: 'Record the result', project, inputs: {}, executionTarget: { kind: 'session' },
    });
    const debug = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId, debugRunSeedId }} />);
    await waitForHomeGovernance(() => expect(debug.findByTestId('workflow-editor-step-io-output-pane')).not.toBeNull());
    expect(readBodyProps()?.draftStore.get().blocks.at(-1)).toMatchObject({
        kind: 'group', id: group.id, body: [{ id: bodyId }], always: [{ id: cleanupId }],
    });
    expect(readBodyProps()?.debugRun).toEqual({ runId, fromOccurrencePath, sourceAttemptId: 'cleanup-attempt' });
    await debug.pressByTestIdAsync('workflow-editor-step-io-close');
    await debug.pressByTestIdAsync('workflow-editor-debug-rerun');
    await vi.waitFor(() => expect(runStartSpy).toHaveBeenCalledTimes(2));
    expect(runStartSpy.mock.calls[1]?.[0].source).toMatchObject({ replay: { runId, fromOccurrencePath, sourceAttemptId: 'cleanup-attempt' } });
    await debug.unmount();
});

describe('WorkflowEditorHostScreen Debug in editor (Plan D UD4)', () => {
    const fromOccurrencePath = { blockId: 'analyze', scope: [] };
    const originSessionId = 'dd3ad843-eb23-4c3a-90af-474cb36e620f';
    const storeDebugSeed = async (occurrence = fromOccurrencePath) => {
        const { storeWorkflowDebugRunSeed } = await import('@/sync/domains/workflows/workflowDebugRunSeed');
        return storeWorkflowDebugRunSeed({ sourceRunId: 'source-run', definitionId: SAVED_TRIGGER_WORKFLOW_ID,
            fromOccurrencePath: occurrence, sourceAttemptId: 'source-attempt', stepLabel: 'Analyze',
            sourceStructure: { definition: createWorkflowDefinitionFixture(), frozenChildren: {} },
            inputs: { topic: 'Release notes' }, project: { machineId: 'machine-1', directory: '/repo' },
            executionTarget: { kind: 'session' } as never, originSessionId });
    };

    it.each(['analyze', 'explain'] as const)('offers Debug replay only from the eligible failed occurrence (%s)', async (blockId) => {
        await prepareRunAdmissionFixture();
        setEditorMachines([createMachineFixture({ id: 'machine-1', activeAt: Date.now() })]);
        const original = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        } });
        const main = original.blocks[0]!;
        if (main.kind !== 'step') throw new Error('Expected the authored step');
        const definition = { ...original, blocks: [{ ...main, onFailure: {
            then: 'stop' as const, steps: [{ ...main, id: 'explain' }],
        } }] };
        definitionActions.get.mockImplementation(async ({ definitionId }) => ({
            definitionId, definition, access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 },
            metadata: { title: 'Workflow with a failure handler' },
        }));
        const { storeWorkflowDebugRunSeed } = await import('@/sync/domains/workflows/workflowDebugRunSeed');
        const seed = {
            sourceRunId: 'source-run', definitionId: SAVED_TRIGGER_WORKFLOW_ID,
            fromOccurrencePath: { blockId, scope: [] }, sourceAttemptId: `${blockId}-attempt`, stepLabel: blockId,
            inputs: {}, project: { machineId: 'machine-1', directory: '/repo' }, executionTarget: { kind: 'session' as const },
            sourceStructure: { definition, frozenChildren: {} },
        };
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved',
            definitionId: SAVED_TRIGGER_WORKFLOW_ID, debugRunSeedId: storeWorkflowDebugRunSeed(seed) }} />);
        try {
            await vi.waitFor(() => expect(readBodyProps()?.saveStatus.kind).toBe('saved'));
            expect(screen.findByTestId('workflow-editor-debug-run-notice')).not.toBeNull();
            if (blockId === 'explain') {
                expect(screen.findByTestId('workflow-editor-debug-rerun')).toBeNull();
                expect(runStartSpy).not.toHaveBeenCalled();
            } else {
                await screen.pressByTestIdAsync('workflow-editor-debug-rerun');
                await vi.waitFor(() => expect(runStartSpy).toHaveBeenCalledOnce());
                expect(runStartSpy.mock.calls[0]![0].source).toMatchObject({
                    replay: { intent: 'from_occurrence', runId: 'source-run', fromOccurrencePath: seed.fromOccurrencePath,
                        sourceAttemptId: 'analyze-attempt' },
                });
            }
        } finally {
            await screen.unmount();
        }
    });

    it('opens the read-only attempt from Debug when its step has been removed', async () => {
        await prepareRunAdmissionFixture();
        const debugRunSeedId = await storeDebugSeed({ blockId: 'removed-review', scope: [] });
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved',
            definitionId: SAVED_TRIGGER_WORKFLOW_ID, debugRunSeedId }} />);
        try {
            await vi.waitFor(() => expect(readBodyProps()?.saveStatus.kind).toBe('saved'));
            expect(screen.findByTestId('workflow-editor-debug-rerun')).toBeNull();
            expect(screen.getTextContent()).toContain('workflows.editor.removedBlock');
            await screen.pressByTestIdAsync('workflow-editor-back-to-run');
            const { createWorkflowInvocationRoute } = await import('@/sync/domains/workflows/workflowRunRoute');
            const serverId = getStorage().getState().profileScope!.serverId;
            expect(routerSpy.push).toHaveBeenLastCalledWith(createWorkflowInvocationRoute('source-run', 'source-attempt', serverId));
        } finally {
            await screen.unmount();
        }
    });

    it.each([
        '00000000-0000-4000-8000-0000000000cc', 'repo:.happier/workflows/child.yaml',
    ])('links child Debug to the selected frozen attempt and the child Workflow despite a shared step ID (%s)', async (childSourceRef) => {
        await prepareRunAdmissionFixture();
        setEditorMachines([createMachineFixture({ id: 'machine-1', activeAt: Date.now() })]);
        const { storeWorkflowDebugRunSeed } = await import('@/sync/domains/workflows/workflowDebugRunSeed');
        const { createWorkflowDefinitionRoute, createWorkflowInvocationRoute } = await import('@/sync/domains/workflows/workflowRunRoute');
        const fromOccurrencePath = { blockId: 'analyze', scope: [
            { kind: 'workflow' as const, blockId: 'child-call' },
            { kind: 'iteration' as const, blockId: 'review-each', index: 1 },
        ] };
        const sourceAttemptId = '77777777-7777-4777-8777-777777777777';
        const runId = '88888888-8888-4888-8888-888888888888';
        const debugRunSeedId = storeWorkflowDebugRunSeed({
            sourceRunId: runId, definitionId: SAVED_TRIGGER_WORKFLOW_ID,
            fromOccurrencePath, sourceAttemptId, stepLabel: 'Child review', childSourceRef,
            sourceStructure: {
                definition: createWorkflowDefinitionFixture({ blocks: [
                    ...createWorkflowDefinitionFixture().blocks,
                    { kind: 'workflow', id: 'child-call', workflowRef: childSourceRef, input: {} },
                ] }),
                frozenChildren: { [childSourceRef]: createWorkflowDefinitionFixture({ blocks: [{
                    kind: 'loop', id: 'review-each', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } },
                    body: createWorkflowDefinitionFixture().blocks,
                }] }) },
            },
            inputs: {}, project: { machineId: 'machine-1', directory: '/repo', workspaceRefId: 'repo-project' }, executionTarget: { kind: 'session' },
        });
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved',
            definitionId: SAVED_TRIGGER_WORKFLOW_ID, debugRunSeedId }} />);
        await vi.waitFor(() => expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' }));
        expect(screen.findByTestId('workflow-editor-step-io-output-pane')).toBeNull();
        expect(screen.getTextContent()).toContain('workflows.run.failedStepOnlySentence');
        expect(screen.getTextContent()).not.toContain('workflows.run.debugRun.failedAt');
        // This saved version has no step that calls the child any more.
        expect(screen.getTextContent()).toContain('workflows.editor.removedBlock');
        await screen.pressByTestIdAsync('workflow-editor-debug-open-child-attempt');
        const serverId = getStorage().getState().profileScope!.serverId;
        expect(routerSpy.push).toHaveBeenLastCalledWith(createWorkflowInvocationRoute(runId, sourceAttemptId, serverId));
        await screen.pressByTestIdAsync('workflow-editor-debug-open-child-workflow');
        // The Run's folder still opens a child file after its Project was removed.
        expect(routerSpy.push).toHaveBeenLastCalledWith(childSourceRef.startsWith('repo:')
            ? { pathname: '/workflows/new', params: { serverId, projectSourceId: 'repo-project', machineId: 'machine-1', rootPath: '/repo', workflow: childSourceRef } }
            : createWorkflowDefinitionRoute(childSourceRef, serverId));
        await screen.pressByTestIdAsync('workflow-editor-debug-rerun');
        await vi.waitFor(() => expect(runStartSpy).toHaveBeenCalledOnce());
        expect(runStartSpy.mock.calls[0]![0].source).toMatchObject({ sourceArtifactId: SAVED_TRIGGER_WORKFLOW_ID,
            replay: { intent: 'from_occurrence', runId, fromOccurrencePath, sourceAttemptId } });
        await screen.unmount();
    });

    it('leaves the debugged Run without leaving the workflow, and names the step the re-run starts at', async () => {
        await prepareRunAdmissionFixture();
        setEditorMachines([createMachineFixture({ id: 'machine-1', activeAt: Date.now() })]);
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved',
            definitionId: SAVED_TRIGGER_WORKFLOW_ID, debugRunSeedId: await storeDebugSeed() }} />);
        await vi.waitFor(() => expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' }));
        expect(readBodyProps()!.debugRerun).toMatchObject({ stepNumber: '1', pending: false });
        expect(screen.getTextContent()).toContain('workflows.run.debugRun.rerunFromStep');
        await screen.pressByTestIdAsync('workflow-editor-debug-run-notice-exit');
        expect(routerSpy.setParams).toHaveBeenCalledExactlyOnceWith({ debugRunSeedId: undefined });
        expect(routerSpy.push).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it.each(['source-attempt', 'selected-attempt'])('re-runs the debugged Run from the selected occurrence %s through Run admission', async (sourceAttemptId) => {
        await prepareRunAdmissionFixture();
        setEditorMachines([createMachineFixture({ id: 'machine-1', activeAt: Date.now() })]);
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved',
            definitionId: SAVED_TRIGGER_WORKFLOW_ID, debugRunSeedId: await storeDebugSeed() }} />);
        await vi.waitFor(() => expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' }));
        // The canvas and the step overlay read this one Run.
        expect(readBodyProps()!.debugRun).toEqual({ runId: 'source-run', fromOccurrencePath, sourceAttemptId: 'source-attempt' });
        if (sourceAttemptId !== 'source-attempt') {
            await act(async () => readBodyProps()!.onSelectDebugOccurrence!({ fromOccurrencePath, sourceAttemptId }));
        }
        await screen.pressByTestIdAsync('workflow-editor-debug-rerun');
        await vi.waitFor(() => expect(runStartSpy).toHaveBeenCalledOnce());
        const request = runStartSpy.mock.calls[0]![0];
        expect(request.source).toMatchObject({ kind: 'inline', sourceArtifactId: SAVED_TRIGGER_WORKFLOW_ID,
            replay: { runId: 'source-run', intent: 'from_occurrence', fromOccurrencePath, sourceAttemptId,
                targetRevision: expect.objectContaining({ headerVersion: expect.any(Number) }) } });
        expect(request.inputs).toEqual({ topic: 'Release notes' });
        await screen.unmount();
    });

    it.each(['empty prompt', 'missing input reference'] as const)(
        'reveals an invalid %s before Debug re-runs the repaired draft', async (invalidEdit) => {
        await prepareRunAdmissionFixture();
        setEditorMachines([createMachineFixture({ id: 'machine-1', activeAt: Date.now() })]);
        const seedId = await storeDebugSeed();
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved',
            definitionId: SAVED_TRIGGER_WORKFLOW_ID, debugRunSeedId: seedId }} />);
        await vi.waitFor(() => expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' }));
        const editor = readBodyProps()!;
        const draft = editor.draftStore.get();
        const { updateWorkflowBlock } = await import('@happier-dev/protocol/workflows/workflowDefinitionEditV1');
        await act(async () => editor.onChange(updateWorkflowBlock(draft, 'analyze', (block) => block.kind === 'step'
            ? invalidEdit === 'empty prompt'
                ? { ...block, document: { ...block.document, text: '' } }
                : { ...block, input: [{ kind: 'input', name: 'removedInput' }] }
            : block)));
        expect(screen.findByTestId('workflow-editor-validity')).toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-debug-rerun');
        expect(screen.findByTestId('workflow-editor-validity')).not.toBeNull();
        expect(runStartSpy).not.toHaveBeenCalled();

        await act(async () => editor.onChange(updateWorkflowBlock(draft, 'analyze', (block) => block.kind === 'step'
            ? { ...block, document: { ...block.document, text: 'Record only the changed files' } }
            : block)));
        expect(readBodyProps()?.saveStatus.kind).toBe('unsaved');
        await screen.pressByTestIdAsync('workflow-editor-debug-rerun');
        await vi.waitFor(() => expect(runStartSpy).toHaveBeenCalledOnce());
        const source = runStartSpy.mock.calls[0]![0].source;
        expect(source).toMatchObject({ kind: 'inline', sourceArtifactId: SAVED_TRIGGER_WORKFLOW_ID,
            definition: { blocks: expect.arrayContaining([expect.objectContaining({ id: 'analyze',
                document: expect.objectContaining({ text: 'Record only the changed files' }) })]) },
            replay: { intent: 'from_occurrence', runId: 'source-run', fromOccurrencePath, sourceAttemptId: 'source-attempt' },
        });
        expect(source).not.toHaveProperty('replay.targetRevision');
        expect(runStartSpy.mock.calls[0]![1].defaultSessionId).toBe(originSessionId);
        expect(definitionActions.update).not.toHaveBeenCalled();
        expect(readBodyProps()?.saveStatus.kind).toBe('unsaved');
        await screen.unmount();

        const other = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved',
            definitionId: '00000000-0000-4000-8000-0000000000aa', debugRunSeedId: seedId }} />);
        expect(readBodyProps()?.debugRun ?? null).toBeNull();
        expect(other.findByTestId('workflow-editor-debug-run-notice')).toBeNull();
        await other.unmount();
    });

    it('resends a retained Debug request even when the current draft has become invalid', async () => {
        await prepareRunAdmissionFixture();
        setEditorMachines([createMachineFixture({ id: 'machine-1', activeAt: Date.now() })]);
        runStartSpy.mockRejectedValueOnce(new WorkflowActionError({
            message: 'Lost reply', rawCode: 'workflow_outcome_unresolved',
        }));
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved',
            definitionId: SAVED_TRIGGER_WORKFLOW_ID, debugRunSeedId: await storeDebugSeed() }} />);
        await vi.waitFor(() => expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' }));
        await screen.pressByTestIdAsync('workflow-editor-debug-rerun');
        await vi.waitFor(() => expect(screen.findByTestId('workflow-editor-debug-refusal')).not.toBeNull());
        expect(runStartSpy).toHaveBeenCalledOnce();
        const original = runStartSpy.mock.calls[0];
        const editor = readBodyProps()!;
        const { updateWorkflowBlock } = await import('@happier-dev/protocol/workflows/workflowDefinitionEditV1');
        await act(async () => editor.onChange(updateWorkflowBlock(editor.draftStore.get(), 'analyze', (block) => block.kind === 'step'
            ? { ...block, input: [{ kind: 'input', name: 'removedInput' }] }
            : block)));
        await screen.pressByTestIdAsync('workflow-editor-debug-rerun');
        await vi.waitFor(() => expect(runStartSpy).toHaveBeenCalledTimes(2));
        expect(runStartSpy.mock.calls[1]).toEqual(original);
        await screen.unmount();
    });

    it('shows a typed replay refusal beside the retained failed occurrence', async () => {
        await prepareRunAdmissionFixture();
        setEditorMachines([createMachineFixture({ id: 'machine-1', activeAt: Date.now() })]);
        runStartSpy.mockRejectedValueOnce(new WorkflowActionError({
            message: 'run_access_denied', rawCode: 'run_access_denied',
        }));
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved',
            definitionId: SAVED_TRIGGER_WORKFLOW_ID, debugRunSeedId: await storeDebugSeed() }} />);
        await vi.waitFor(() => expect(readBodyProps()!.saveStatus).toMatchObject({ kind: 'saved' }));
        await screen.pressByTestIdAsync('workflow-editor-debug-rerun');
        await vi.waitFor(() => expect(screen.findByTestId('workflow-editor-debug-refusal')).not.toBeNull());
        await screen.unmount();
    });
});

describe('WorkflowEditorHostScreen trigger save persistence (FIN-1209)', () => {
    it('undoes clearing and repairing a Decision trigger as single row edits', async () => {
        await serveMountedDraftActionHome();
        const { WorkflowTriggerBlock } = await import('../triggers/WorkflowTriggerBlock');
        const project = { machineId: 'machine-a', directory: '/repo/attention' };
        setEditorMachines([createMachineFixture({ id: project.machineId, activeAt: Date.now() })]);
        const source = { kind: 'saved' as const, definitionId: SAVED_TRIGGER_WORKFLOW_ID };
        let screen = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
        const rows = () => screen.root.findAllByType(WorkflowTriggerBlock).filter(row => row.props.when?.kind === 'needsYou');
        const showAttention = async () => {
            await act(async () => readBodyProps()!.onChangeView('steps'));
            if (screen.findByTestId('session-lifecycle-attention-kind-any') === null) {
                await screen.pressByTestIdAsync('workflow-editor-when-toggle');
            }
            await waitForHomeGovernance(() => expect(rows()).toHaveLength(1));
        };
        try {
            await waitForHomeGovernance(() => expect(readBodyProps()?.saveStatus.kind).toBe('saved'));
            await act(async () => readBodyProps()!.onChangeProjectTarget!(project));
            await act(async () => { await readBodyProps()!.onAddTriggerWhen!({ kind: 'needsYou' }); });
            await showAttention();
            await screen.pressByTestIdAsync('session-lifecycle-attention-kind-decision');
            await screen.pressByTestIdAsync('automation-event-filter-add-clause');
            await screen.pressByTestIdAsync('automation-event-filter-clause-draft-0-field-picker');
            await screen.pressByTestIdAsync('automation-event-filter-clause-draft-0-field-option-/launchProfileId');
            const changeValue = async (value: string) => {
                const input = screen.findByTestId('automation-event-filter-clause-draft-0-value')
                    ?? screen.findByTestId('automation-event-filter-clause-persisted-1-value');
                if (!input) throw new Error('Expected the launch profile filter');
                await act(async () => input.props.onChangeText(value));
            };
            await changeValue('primary-profile');
            const configured = rows()[0]!.props.when;
            expect(configured.filter).toMatchObject({ all: [
                { field: '/attentionKind', value: 'decision' }, { field: '/launchProfileId', value: 'primary-profile' },
            ] });
            await changeValue('');
            expect(rows()).toHaveLength(1);
            const save = () => readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {});
            await act(async () => expect(await save()).toMatchObject({ status: 'refused', reason: 'workflow_trigger_setup_required' }));
            await changeValue('primary-profile');
            await act(async () => readBodyProps()!.history!.undo());
            expect.soft(rows()).toHaveLength(1);
            expect.soft(rows()[0]?.props.when?.filterInvalid).toBe(true);
            await act(async () => readBodyProps()!.history!.redo());
            expect(rows()).toHaveLength(1);
            expect(rows()[0]!.props.when.filterInvalid).toBeUndefined();
            await screen.unmount();
            screen = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
            await waitForHomeGovernance(() => expect(readBodyProps()?.saveStatus.kind).toBe('unsaved'));
            await showAttention();
            expect(rows()[0]!.props.when.filter).toEqual(configured.filter);
        } finally {
            await screen.unmount();
        }
    });

    it.each(['schedule', 'session events', 'both'] as const)('keeps new %s triggers across reopening and saves after choosing Where', async (kind) => {
        const boundary = await serveMountedDraftActionHome();
        const machineId = 'machine-a';
        const { createDefaultWhen } = await import('../triggers/sessionTriggerForm');
        const definition = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        } });
        const title = 'Workflow with pending triggers';
        const directory = '/repo/pending-triggers';
        let screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        const pending = () => {
            const section = readBodyProps()!.triggersSection;
            if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) throw new Error('Missing workflow triggers');
            return section.props.draft.adds.map(({ trigger }) => trigger.kind);
        };
        const expected = [...(kind === 'session events' ? [] : ['schedule']),
            ...(kind === 'schedule' ? [] : ['sessionLifecycle'])];
        try {
            await act(async () => readBodyProps()!.onChange({
                ...readBodyProps()!.draftStore.get(), name: title, blocks: definition.blocks, defaults: definition.defaults,
            }));
            await act(async () => {
                if (kind !== 'session events') await readBodyProps()!.onAddTriggerWhen!(createDefaultWhen('schedule'));
                if (kind !== 'schedule') await readBodyProps()!.onAddTriggerWhen!({ kind: 'needsYou' });
            });
            expect(pending()).toEqual(expected);
            await saveDirectlyFromUi();
            expect(boundary.creates).toHaveLength(1);
            expect(boundary.automationCreates).toHaveLength(0);
            expect(pending()).toEqual(expected);
            expect.soft(screen.findByTestId('workflow-editor-save-choose-where')).not.toBeNull();
            expect.soft(screen.findByTestId('workflow-editor-save-retry') !== null).toBe(false);
            expect(readBodyProps()?.saveStatus).toMatchObject({
                kind: 'triggerPlacementRequired',
                reason: t('workflows.triggers.editor.partialSaveBecause', { cause: t('newSession.noMachinesFound') }),
            });

            const definitionId = boundary.creates[0]!.id;
            let closed = false;
            await act(async () => {
                void runGuardedTabNavigation([], () => { closed = true; }, { includeActiveGuard: true });
            });
            expect.soft(closed).toBe(true);
            if (!closed && readAlert()) await pressAlertButton('cancel');
            await screen.unmount();
            screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} />);
            await waitForHomeGovernance(() => {
                expect(readBodyProps()?.draftStore.get().name).toBe(title);
                expect(pending()).toEqual(expected);
            });
            expect(readBodyProps()?.saveConflict).toBeNull();

            await act(async () => readBodyProps()!.onChangeView(kind === 'schedule' ? 'steps' : 'flow'));
            expect(screen.findByTestId('workflow-editor-save-choose-where')).not.toBeNull();
            await screen.pressByTestIdAsync('workflow-editor-save-choose-where');
            const wherePrefix = kind === 'schedule' ? 'workflow-editor' : 'workflow-editor-settings-drawer';
            const readWhereReason = () => screen.findByTestId(`${wherePrefix}-how-where-where-save-reason`)?.props.children;
            expect(readWhereReason()).toBe(t('newSession.noMachinesFound'));
            expect(screen.findByTestId('agent-input-machine-chip')).not.toBeNull();
            await act(async () => {
                setEditorMachines([createMachineFixture({
                    id: machineId, activeAt: Date.now(), metadata: createMachineMetadataFixture({ homeDir: '' }),
                })]);
            });
            expect(readWhereReason()).toBe(t('projects.noneOpenDescription'));
            await act(async () => readBodyProps()!.onChangeProjectTarget!({ machineId, directory }));
            expect(readBodyProps()!.projectTarget).toMatchObject({ machineId, directory });
            await screen.pressByTestIdAsync('workflow-editor-save');
            await vi.waitFor(() => expect(readBodyProps()!.saveStatus.kind).toBe('saved'));
            expect(boundary.creates).toHaveLength(1);
            const { listWorkflowTriggerSets } = await import('@/sync/domains/workflows/workflowTriggerActions');
            const sets = await listWorkflowTriggerSets({ workflow: definitionId });
            expect(sets).toHaveLength(1);
            expect(sets[0]!.project).toMatchObject({ machineId, directory });
            expect(sets[0]!.triggers.map(({ kind }) => kind)).toEqual(expected);
        } finally {
            await screen.unmount();
        }
    });

    it.each(['plain', 'e2ee'] as const)('persists question attention on Save and removes it when Any is saved across reopening (%s)', async mode => {
        const boundary = await serveMountedDraftActionHome(undefined, undefined, undefined, undefined, mode);
        const project = { machineId: 'machine-a', directory: '/repo/attention' };
        setEditorMachines([createMachineFixture({ id: project.machineId, activeAt: Date.now() })]);
        const source = { kind: 'saved' as const, definitionId: SAVED_TRIGGER_WORKFLOW_ID };
        let screen = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
        await waitForHomeGovernance(() => expect(readBodyProps()?.saveStatus.kind).toBe('saved'));
        await act(async () => {
            readBodyProps()!.onChangeProjectTarget!(project);
        });
        await act(async () => {
            await readBodyProps()!.onAddTriggerWhen!({ kind: 'needsYou' });
        });
        const showAttention = async () => {
            await act(async () => readBodyProps()!.onChangeView('steps'));
            if (screen.findByTestId('session-lifecycle-attention-kind-any') === null) {
                await screen.pressByTestIdAsync('workflow-editor-when-toggle');
            }
            await waitForHomeGovernance(() => expect(screen.findByTestId('session-lifecycle-attention-kind-any')).not.toBeNull());
        };
        const save = async () => {
            let result: unknown;
            await act(async () => {
                result = await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {});
            });
            expect(result, JSON.stringify({ result, saveStatus: readBodyProps()?.saveStatus,
                requests: boundary.requests.map(({ method, path }) => ({ method, path })) })).toMatchObject({ status: 'applied' });
            await waitForHomeGovernance(() => expect(readBodyProps()?.saveStatus.kind).toBe('saved'));
        };
        const readSaved = async () => {
            const { listWorkflowTriggerSets } = await import('@/sync/domains/workflows/workflowTriggerActions');
            const sets = await listWorkflowTriggerSets({ workflow: SAVED_TRIGGER_WORKFLOW_ID });
            expect(sets, JSON.stringify({ creates: boundary.automationCreates, workflow: readBodyProps()?.currentWorkflowRef, requests: boundary.requests.filter(request => request.path.startsWith('/v3/automations')).map(({ method, path, body }) => ({ method, path, body })) })).toHaveLength(1);
            const trigger = sets[0]!.triggers[0];
            if (trigger?.kind !== 'sessionLifecycle') throw new Error('Expected the persisted Session attention trigger');
            expect(trigger.events).toEqual(['userActionRequired']);
            return trigger;
        };
        const reopen = async () => {
            await screen.unmount();
            screen = await renderRunEditor(<WorkflowEditorHostScreen source={source} />);
            await waitForHomeGovernance(() => expect(readBodyProps()?.saveStatus.kind).toBe('saved'));
            await showAttention();
        };
        await showAttention();
        await screen.pressByTestIdAsync('session-lifecycle-attention-kind-decision');
        await save();
        expect(boundary.automationCreates).toHaveLength(1);
        expect((await readSaved()).filter).toEqual({ v: 1, all: [{ field: '/attentionKind', op: 'eq', value: 'decision' }] });
        await reopen();
        expect(screen.findHostByTestId('session-lifecycle-attention-kind-decision')?.props['aria-pressed']).toBe(true);
        const savedAt = () => {
            const status = readBodyProps()?.saveStatus;
            return status?.kind === 'saved' ? status.savedAtMs : null;
        };
        const beforeTriggerSave = savedAt();
        await screen.pressByTestIdAsync('session-lifecycle-attention-kind-any');
        await save();
        expect((await readSaved()).filter).toBeUndefined();
        expect(savedAt()).toBeGreaterThan(beforeTriggerSave ?? 0);
        await reopen();
        expect(screen.findHostByTestId('session-lifecycle-attention-kind-any')?.props['aria-pressed']).toBe(true);
        expect(screen.findHostByTestId('session-lifecycle-attention-kind-decision')?.props['aria-pressed']).toBe(false);
        await screen.unmount();
    });
    it('keeps the selected evaluator failure step when switching from Sentence to List', async () => {
        await serveMountedDraftActionHome();
        const base = createWorkflowDefinitionFixture();
        const definition = createWorkflowDefinitionFixture({
            ...base,
            blocks: [{
                kind: 'loop', id: 'review-loop', body: base.blocks,
                repetition: { kind: 'evaluate', history: 'none', maxIterations: 2, evaluator: {
                    kind: 'step', id: 'evaluate-review', input: [], result: { kind: 'text' }, decisionMode: { kind: 'yesno' },
                    document: { text: 'Is the review complete?', references: [], attachments: [] },
                    onFailure: { then: 'continue', steps: [{
                        kind: 'wait', id: 'notify-reviewer',
                        document: { text: 'Notify the reviewer', references: [], attachments: [] },
                    }] },
                } },
            }],
        });
        const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed({ name: 'Review draft', definition });
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId }} />);
        await vi.waitFor(() => expect(readBodyProps()?.draftStore.get().blocks[0]?.id).toBe('review-loop'));
        await act(async () => readBodyProps()!.onChangeView('sentence'));
        await screen.pressByTestIdAsync('workflow-editor-sentence-step:notify-reviewer');
        expect(readBodyProps()?.selectedBlockId).toBe('notify-reviewer');
        await act(async () => readBodyProps()!.onChangeView('steps'));
        expect(readBodyProps()?.view).toBe('steps');
        expect(readBodyProps()?.selectedBlockId).toBe('notify-reviewer');
        await screen.unmount();
    });

    it('keeps explicit Cron mode across the real editor Steps and Sentence presentations', async () => {
        await serveMountedDraftActionHome();
        const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed({ name: 'Weekly Cron draft',
            definition: createWorkflowDefinitionFixture(), trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'cron', scheduleExpr: '0 9 * * 1', everyMs: null, timezone: null } } });
        const screen = await renderRunEditor(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId }} />);
        await act(async () => { readBodyProps()!.onChangeView('steps'); });
        const section = () => screen.findAllByType(WorkflowTriggerSection)[0]!;
        await vi.waitFor(() => expect(section().props.draft.adds).toHaveLength(1));
        const key = `new:${section().props.draft.adds[0]!.clientId}`;
        const repeat = () => screen.findAll(node =>
            typeof node.props.testID === 'string' && node.props.testID.endsWith('-repeat') && typeof node.props.onSelect === 'function'
            || typeof node.props.testIDPrefix === 'string' && node.props.testIDPrefix.endsWith('-repeat') && typeof node.props.onSelectTab === 'function')[0]!;
        expect(repeat().props.selectedId ?? repeat().props.activeTabId).toBe('weekly');
        await act(async () => { const control = repeat(); (control.props.onSelect ?? control.props.onSelectTab)('custom'); });
        expect(section().props.scheduleModes?.state).toEqual({ [key]: true });
        await act(async () => { readBodyProps()!.onChangeView('sentence'); });
        expect(readBodyProps()!.view).toBe('sentence');
        const sentenceSection = screen.findAllByType(WorkflowTriggerSection).find(node => node.props.presentation === 'sentence');
        expect(sentenceSection).toBeDefined();
        expect(sentenceSection!.props.scheduleModes?.state).toEqual({ [key]: true });
        await act(async () => { readBodyProps()!.onChangeView('steps'); });
        expect(repeat().props.selectedId ?? repeat().props.activeTabId).toBe('custom');
        expect(screen.findAll(node => typeof node.type === 'string'
            && node.props.accessibilityLabel === 'workflows.triggers.popover.expression')).not.toHaveLength(0);
    });
    it('refuses to schedule an already saved alert with a missing Data View', async () => {
        const boundary = await serveMountedDraftActionHome(createWorkflowDefinitionFixture({ blocks: [{
            kind: 'action', id: 'series', actionId: formatQualifiedPluginActionId(WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1),
            input: { range: { kind: 'metric_series_range', granularity: 'day', seasonality: 'none', previewDays: 30 } },
        }] }));
        const project = { machineId: 'machine-a', directory: '/owned/fixture-fa29' };
        setEditorMachines([createMachineFixture({ id: project.machineId, activeAt: Date.now() })]);
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
        const node = readBodyProps()!.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(node)) {
            throw new Error('Expected WorkflowTriggerSection');
        }
        await act(async () => readBodyProps()!.onChangeProjectTarget!(project));
        await act(async () => node.props.onChangeDraft(editWorkflowTriggerDraft(node.props.draft, {
            kind: 'add', clientId: 'series-schedule',
            trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: Date.now() + 60_000 } },
        })));
        await act(async () => {
            const result = await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {});
            expect(result).toMatchObject({ status: 'refused', reason: 'invalid_workflow' });
        });
        expect(boundary.automationCreates).toHaveLength(0);
        await screen.unmount();
    });

    it('saves a retained past one-time schedule off and asks for a future time before enabling it', async () => {
        const boundary = await serveMountedDraftActionHome();
        const project = { machineId: 'machine-a', directory: '/owned/fixture-fa29' };
        setEditorMachines([createMachineFixture({ id: project.machineId, activeAt: Date.now() })]);
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus?.kind).toBe('saved'));
        const section = () => {
            const node = readBodyProps()!.triggersSection;
            if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(node)) {
                throw new Error('Expected WorkflowTriggerSection');
            }
            return node.props;
        };
        const scheduledAt = Date.now() - 60_000;
        await act(async () => readBodyProps()!.onChangeProjectTarget!(project));
        await act(async () => section().onChangeDraft(editWorkflowTriggerDraft(section().draft, {
            kind: 'add', clientId: 'once-off',
            trigger: { kind: 'schedule', enabled: false, schedule: { kind: 'once', scheduledAt } },
        })));
        await saveDirectlyFromUi();
        expect(boundary.automationCreates).toHaveLength(1);
        await vi.waitFor(() => expect(section().set?.triggers).toMatchObject([{ enabled: false }]));
        const triggerId = section().set!.triggers[0]!.id;
        const edit = (value: Parameters<typeof editWorkflowTriggerDraft>[1]) => act(async () =>
            section().onChangeDraft(editWorkflowTriggerDraft(section().draft, value)));
        await edit({ kind: 'update', triggerId, enabled: true });
        await act(async () => {
            const result = await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {});
            expect(result).toMatchObject({ status: 'refused', reason: 'workflow_trigger_setup_required' });
        });
        expect([...boundary.automations.values()][0]?.triggers).toMatchObject([{ enabled: false }]);
        await edit({ kind: 'update', triggerId, trigger: { kind: 'schedule', schedule: { kind: 'once', scheduledAt: Date.now() + 60_000 } } });
        await saveDirectlyFromUi();
        await vi.waitFor(() => expect(section().set?.triggers).toMatchObject([{ enabled: true }]));
        await screen.unmount();
    });

    it('persists a disabled daily schedule trigger on Save even when personal placement memory fails, and reads back both rename and trigger', async () => {
        const boundary = await serveMountedDraftActionHome();
        const project = { machineId: 'machine-a', directory: '/owned/fixture-fa29' };
        setEditorMachines([createMachineFixture({ id: project.machineId, activeAt: Date.now() })]);
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus).toMatchObject({ kind: 'saved' }));

        // Rename the workflow and pick the owned Project directory.
        await act(async () => {
            readBodyProps()!.onChange({ ...readBodyProps()!.draftStore.get(), name: 'Surface QA disposable workflow' });
            readBodyProps()!.onChangeProjectTarget!(project);
        });

        // Add a disabled daily schedule trigger through When it runs.
        const section = readBodyProps()!.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) {
            throw new Error('Expected WorkflowTriggerSection');
        }
        const dailySchedule = {
            kind: 'schedule' as const,
            enabled: false,
            schedule: { kind: 'cron' as const, scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'UTC' },
        };
        await act(async () => {
            section.props.onChangeDraft(editWorkflowTriggerDraft(section.props.draft, {
                kind: 'add',
                clientId: 'daily-disabled-1',
                trigger: dailySchedule,
            }));
        });

        // Hold/fail personal placement memory on the first Save: the authoritative trigger delta
        // must still be dispatched and persisted rather than blocked behind personal memory.
        rejectProjectMemoryWrite = true;
        let firstSave: unknown;
        await act(async () => {
            firstSave = await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {});
        });
        await memoryWriteRejected.promise;
        expect(firstSave).toMatchObject({ status: 'refused' });
        expect(boundary.updates).toHaveLength(1);
        expect(boundary.automationCreates).toHaveLength(1);
        expect(boundary.automationCreates[0]).toMatchObject({
            workflowDefinitionId: SAVED_TRIGGER_WORKFLOW_ID,
            triggers: [expect.objectContaining({
                trigger: expect.objectContaining({ kind: 'schedule', enabled: false }),
            })],
        });

        // Readback confirms both the renamed definition and the disabled daily schedule trigger.
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const { listWorkflowTriggerSets } = await import('@/sync/domains/workflows/workflowTriggerActions');
        const readDefinition = await getWorkflowDefinition({ definitionId: SAVED_TRIGGER_WORKFLOW_ID });
        expect(readDefinition.metadata.title).toBe('Surface QA disposable workflow');
        const readTriggers = await listWorkflowTriggerSets({ workflow: SAVED_TRIGGER_WORKFLOW_ID });
        expect(readTriggers).toHaveLength(1);
        expect(readTriggers[0]?.triggers).toMatchObject([{ kind: 'schedule', enabled: false }]);

        // Retrying Save finishes personal placement memory cleanly.
        rejectProjectMemoryWrite = false;
        let secondSave: unknown;
        await act(async () => {
            secondSave = await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {});
        });
        expect(secondSave).toMatchObject({ status: 'applied' });
        expect(readBodyProps()?.saveStatus).toMatchObject({ kind: 'saved' });
    });

    it('returns a typed refusal and retains dirty triggers when Where is cleared', async () => {
        await serveMountedDraftActionHome();
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />);
        await vi.waitFor(() => expect(readBodyProps()?.saveStatus).toMatchObject({ kind: 'saved' }));

        // Clear Where so workflow.trigger.add cannot run without a Machine/project target.
        await act(async () => {
            const snapshot = readBodyProps()!.mountedDraftActions!.getSnapshot()!;
            await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.edit', {
                scope: snapshot.scope,
                draftId: snapshot.draftId,
                expectedDraftRevision: snapshot.draftRevision,
                settings: { projectTarget: null },
            });
        });
        const section = readBodyProps()!.triggersSection;
        if (!React.isValidElement<React.ComponentProps<typeof WorkflowTriggerSection>>(section)) {
            throw new Error('Expected WorkflowTriggerSection');
        }
        await act(async () => {
            section.props.onChangeDraft(editWorkflowTriggerDraft(section.props.draft, {
                kind: 'add',
                clientId: 'daily-disabled-fail',
                trigger: {
                    kind: 'schedule',
                    enabled: false,
                    schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'UTC' },
                },
            }));
        });

        let result: unknown;
        await act(async () => {
            result = await readBodyProps()!.mountedDraftActions!.execute('workflow.authoring.draft.save', {});
        });
        expect(result).toMatchObject({ status: 'refused', reason: 'trigger_project_required' });
        expect(readBodyProps()?.saveStatus).toMatchObject({ kind: 'triggerPlacementRequired' });
        expect(readBodyProps()?.mountedDraftActions?.getSnapshot()?.dirty).toBe(true);
    });
});


it('uses one Side Chat record projection for the current Workflow', async () => {
    const boundary = await serveMountedDraftActionHome();
    const presentation = createSideChatPresentation(boundary.scope.serverId, true);
    const record = { kind: 'workflow' as const, id: SAVED_TRIGGER_WORKFLOW_ID };
    const subscribe = presentation.subscribeRecords ?? presentation.subscribe;
    let activeReaders = 0;
    const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />, {
        presentation: { ...presentation, subscribeRecords(listener) {
            activeReaders += 1;
            const release = subscribe(listener);
            return () => { activeReaders -= 1; release(); };
        } },
    });
    try {
        expect(activeReaders).toBe(1);
        await act(async () => { presentation.open({ serverId: boundary.scope.serverId, sessionId: 'workflow-side-chat' }, record); });
        expect(activeReaders).toBe(1);
    } finally { await screen.unmount(); }
    expect(activeReaders).toBe(0);
});

it.each([true, false])('admits pinned Workflow Edit with agent through Side Chat Action policy (enabled=%s)', async enabled => {
    const { SIDE_CHAT_ACTION_IDS } = await import('@happier-dev/protocol/actions/sideChatActionIds');
    const { registerSideChatActionOwner } = await import('@/components/sessions/sideChat/sideChatActionOwner');
    const boundary = await serveMountedDraftActionHome(undefined, true, undefined, {
        actionsSettingsV1: { v: 1, actions: { [SIDE_CHAT_ACTION_IDS.open]: { enabled } } },
    });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the editor Home lifetime');
    const presentation = createSideChatPresentation(boundary.scope.serverId, true);
    const target = { serverId: boundary.scope.serverId, sessionId: 'authoring-session' };
    const record = { kind: 'workflow', id: SAVED_TRIGGER_WORKFLOW_ID };
    presentation.open(target, record);
    presentation.collapse(target.sessionId);
    const open = async (address: typeof target) => {
        presentation.open(address, record);
        return { status: 'applied' as const };
    };
    const release = registerSideChatActionOwner({ lifetime, presentation, isWindowPresented: () => true,
        open, close: presentation.close });
    try {
        await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SAVED_TRIGGER_WORKFLOW_ID }} />, {
            presentation, sideChatControls: { serverId: boundary.scope.serverId, presentation, open,
                openDraft: () => false, toggleSwitcher() {} },
        });
        expect(readBodyProps()?.onEditWithAgent).toBeDefined();
        await act(async () => readBodyProps()!.onEditWithAgent!());
        expect(presentation.read()[0]?.collapsed).toBe(!enabled);
        if (!enabled) expect(readAlert()).not.toBeNull();
    } finally { release(); }
});
