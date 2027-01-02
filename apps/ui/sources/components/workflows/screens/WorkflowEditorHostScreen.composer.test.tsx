import { HappierInputField } from '@happier-dev/plugin-ui/presentation';
import 'fake-indexeddb/auto';
import type { WorkflowDocumentV1 } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import type { ManagedMachinePresetV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { Alert, Pressable, StyleSheet, View } from 'react-native';
import type { WebViewMessageEvent } from 'react-native-webview';
import { invokeTestInstanceHandler, pressTestInstanceAsync, renderScreen as renderTestScreen } from '@/dev/testkit/render/renderScreen';
import { reportPopoverContentLayout } from '@/dev/testkit/harness/popoverHarness';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createWorkflowAutomationHttpBoundary } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import { createCompleteWorkflowDefinitionFixture, createWorkflowDefinitionFixture, createWorkflowRunSummaryFixture as createRunFixture, createWorkflowInvocationIndexFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { buildWorkflowReviewedRunSeed, storeWorkflowReviewedRunSeed } from '@/sync/domains/workflows/workflowReviewedRunSeed';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useWorkspaceTabSyncStatus, type WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { teamSummaryFixture, teamCapabilitiesFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { resetTeamsSnapshotsForTests } from '@/sync/store/teams/teamsSnapshots';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { getActionSpec} from '@happier-dev/protocol/actions/actionSpecs';
import { ActionIdSchema, MACHINES_COMMAND_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { StrictJsonValueSchema} from '@happier-dev/protocol/json/strictJsonValue';
import { WorkflowRunStartRequestV1Schema, WorkflowInvocationListRequestV1Schema,
    type WorkflowRunGetResultV1} from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowRunRecipientCensusResponseV1Schema} from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import {
    sealWorkflowRunAcceptedEnvelopesV1, sealWorkflowProgressStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1} from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { WorkflowProgressEnvelopeV1Schema, type WorkflowInvocationDetailV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowRunExecutionSeedV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { WorkflowResolvedInputsV1 } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { WorkflowDefinitionV1Schema, type WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import type { WorkflowTriggerEventOccurrenceV1 } from '@happier-dev/protocol/workflows/workflowTriggerEventReferenceV1';
import { findWorkflowBlock, removeWorkflowBlock, setWorkflowStepText } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { zodSchemaToJsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { validateExecutionRunProfileResult } from '@happier-dev/protocol/execution/runs/resultContract';
import { createAuthoringMemoryHttpBoundary } from '@/dev/testkit/mocks/authoringMemoryHttp';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAccountTokenForTests, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { WORKFLOW_DEVICE_DRAFT_PREFIX } from './useWorkflowDeviceDraft';

const runStart = vi.fn<(request: ReturnType<typeof WorkflowRunStartRequestV1Schema.parse>, project: unknown) => Promise<unknown>>();
let runFailure: Readonly<{ errorCode: string; error: string }> | null = null;
const runBoundaries = new Map<string, Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>>>();
const viewport = vi.hoisted(() => ({ width: 1280 }));
const yamlWebView = vi.hoisted(() => ({ draft: '', messages: [] as Array<{ type: string; payload?: { reveal?: { line: number }; line?: number; requestId?: string } }> }));
const appliedHome = vi.hoisted(() => ({ serverId: 'server-a', serverUrl: 'https://server-a.example', generation: 0 }));
const savedWorkflowFile = vi.hoisted(() => vi.fn(async () => {}));
// Writing the person's file is the platform boundary.
vi.mock('@/sync/domains/workflows/workflowDocumentFile', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/domains/workflows/workflowDocumentFile')>(),
    saveWorkflowDocument: savedWorkflowFile,
}));
const routeBoundary = vi.hoisted(() => ({
    pathname: '/workflows/new', params: {} as Record<string, string>, platform: 'ios',
    credentials: null as { token: string } | null, resetParams: undefined as (() => void) | undefined,
}));
vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' }, {
        Platform: { get OS() { return routeBoundary.platform; }, select: (values: Record<string, unknown>) => values[routeBoundary.platform] ?? values.default },
        useWindowDimensions: () => ({ width: viewport.width, height: 844, scale: 1, fontScale: 1 }),
    });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
// The renderer has no viewport. Keep the real picker and its rows inside the recycler boundary.
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
// Expo navigation is a platform boundary; Account, auth, workspace state and guards stay real.
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const routerMock = createExpoRouterMock({ pathname: () => routeBoundary.pathname, params: () => routeBoundary.params });
    routeBoundary.resetParams = routerMock.resetParams;
    return routerMock.module;
});
vi.mock('expo-crypto', async () => ({ randomUUID: (await import('node:crypto')).randomUUID }));
vi.mock('@/components/ui/code/editor/CodeEditor', async () => import('@/components/ui/code/editor/CodeEditor.native'));
vi.mock('react-native-webview', () => ({
    WebView: React.forwardRef<{ postMessage: (data: string) => void },
        { onMessage: (event: { nativeEvent: { data: string } }) => void }>(function WorkflowTestWebView({ onMessage }, ref) {
        React.useImperativeHandle(ref, () => ({
            postMessage: data => {
                const message = JSON.parse(data) as { type: string; payload?: { requestId?: string } };
                yamlWebView.messages.push(message);
                if (message.type !== 'requestDoc' || !message.payload?.requestId) return;
                onMessage({ nativeEvent: { data: JSON.stringify({ v: 1, type: 'docSnapshot',
                    payload: { requestId: message.payload.requestId, doc: yamlWebView.draft } }) } });
            },
        }), [onMessage]);
        return null;
    }),
}));
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string, params) => key === 'errors.errorWithCode'
        ? `${key}:${params?.code}` : key === 'workflows.interchange.importFailedInvalidYamlAt'
            ? `${key}:${params?.line}:${params?.column}` : key === 'workflows.issue.fieldInvalid'
                ? `${key}:${params?.field}` : key });
});

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
beforeAll(() => loadSyncSingletonForTests());
// Install genuine network leaves before these real owners bind their scoped transport.
const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
const { WorkflowBuiltinEditorHostScreen } = await import('./WorkflowCatalogEditorHostScreen');
const { AgentInputChipPickerPanel } = await import('@/components/sessions/agentInput/components/AgentInputChipPickerPanel');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { AgentInput } = await import('@/components/sessions/agentInput');
const { SessionAuthoringControls } = await import('@/components/sessions/authoring/controls/SessionAuthoringControls');
const { WorkflowTriggerSection } = await import('../triggers/WorkflowTriggerSection');
const { editWorkflowTriggerDraft } = await import('../triggers/workflowTriggerDraft');
const { WorkspaceProvider } = await import('@/components/appShell/workspace/WorkspaceProvider');
const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
const { WorkspaceRouteEntry } = await import('@/components/appShell/workspace/createWorkspaceRouteEntry');
const { useDestinationParams } = await import('@/components/appShell/workspace/DestinationInstanceHost');
const { SplitCanvasLeafFrame } = await import('@/components/appShell/splitCanvas/components/SplitCanvasLeafFrame');
const { resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
const { clearActiveUnsavedChangesGuard } = await import('@/utils/navigation/runGuardedNavigation');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
const { getStorage } = await import('@/sync/domains/state/storageStore');
const { ModalProvider } = await import('@/modal');
const { AuthProvider, InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { createWorkflowDefinition, updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
const { apiSocket } = await import('@/sync/api/session/apiSocket');
let previousAppliedSnapshot = getAppliedActiveServerSnapshot();
let previousRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();
const storageRoute = '/v3/automations/runs/workflow-storage';
let accountConnection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;

function createWorkflowRunSummaryFixture(overrides: Parameters<typeof createRunFixture>[0] = {}) {
    return createRunFixture({ ownerAccountId: 'account-a', ...overrides });
}

function runKeyCensus(runId: string) {
    return WorkflowRunRecipientCensusResponseV1Schema.parse({ runId, ownerAccountId: 'account-a',
        access: 'owner', encryptionMode: 'plain', dataEncryptionKey: null, callerDataEncryptionKey: null,
        recipients: [], visibleTeamId: null, ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } });
}

async function renderScreen(element: React.ReactElement, options: Parameters<typeof renderTestScreen>[1] & { signedInShell?: boolean } = {}) {
    const Wrapper = options.wrapper;
    // The application shell owns an established modal host before a destination can open Start.
    const screen = await renderTestScreen(<></>, {
        ...options,
        createNodeMock: element => {
            const host = options.createNodeMock?.(element);
            // The native scroll port exists on real modal bodies, even when the renderer has no viewport.
            return element.type === 'ScrollView' ? { scrollTo() {}, ...(host && typeof host === 'object' ? host : {}) } : host ?? null;
        },
        wrapper: ({ children }) => {
            const content = <ModalProvider>{Wrapper ? <Wrapper>{children}</Wrapper> : children}</ModalProvider>;
            return options.signedInShell
                ? <InjectedAuthProvider credentials={routeBoundary.credentials}>{content}</InjectedAuthProvider>
                : <AuthProvider initialCredentials={routeBoundary.credentials}>{content}</AuthProvider>;
        },
    });
    await screen.update(element);
    return screen;
}

function startRequests() {
    return runStart.mock.calls.map(([request]) => request);
}

async function addComposerHome(name: string, serverUrl: string) {
    const serverIdentityId = `srv_composer-${new URL(serverUrl).hostname.replaceAll('.', '-')}`;
    const id = await home.addHome({ name, serverUrl, accountId: 'account-a', serverIdentityId,
        credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) } });
    const boundary = await createExternalActionAccountHttpBoundary({
        serverUrl, serverIdentityId, accountId: 'account-a', machineId: 'machine-1', tokenEpoch: 0,
        actionId: 'workflow.run.start', execute: (raw, { target }) => runStart(WorkflowRunStartRequestV1Schema.parse(raw), target.project),
        failure: () => runFailure,
    });
    runBoundaries.set(new URL(serverUrl).origin, boundary);
    if (accountConnection) {
        await (await import('@/sync/runtime/orchestration/connectionManager')).switchConnectionToActiveServer();
        await (await import('@/sync/sync')).sync.awaitBootstrapForegroundAcquisition();
        await waitForHomeGovernance(() => expect(getStorage().getState().isDataReady).toBe(true));
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        await publishMachineInventoryForTest({ serverId: id, accountId: 'account-a' }, [boundary.machineProjection]);
    }
    return { id, serverIdentityId };
}

function definitionWrites() {
    return home.requests.filter(request => request.path.startsWith('/v1/artifacts')
        && request.path !== '/v1/artifacts/read' && request.input !== null);
}

function automationWrites() {
    return home.requests.filter(request => request.path.startsWith('/v3/automations')
        && request.path.split('?')[0] !== '/v3/automations/query' && request.path !== storageRoute && request.input !== null);
}

function expectNoWorkflowWrites() {
    expect(definitionWrites()).toEqual([]);
    expect(automationWrites()).toEqual([]);
    expect(startRequests()).toEqual([]);
}

/**
 * Workflow settings are a companion of the editor's detail navigation (detail-navigation T1/T2/T6):
 * the rendered companion rail offers them and its select handler is the rail/overflow tap.
 */
async function readWorkflowCompanionRail(screen: Awaited<ReturnType<typeof renderScreen>>) {
    const { WorkflowCompanionNavigation } = await import('../navigation/WorkflowNavigationViews');
    const rail = screen.root.findAllByType(WorkflowCompanionNavigation)[0];
    if (!rail) throw new Error('Missing workflow companion navigation');
    return rail;
}

async function readCompanionIds(screen: Awaited<ReturnType<typeof renderScreen>>): Promise<readonly string[]> {
    return (await readWorkflowCompanionRail(screen)).props.model.items.map((item: { id: string }) => item.id);
}

/** The workflow's long tail: More settings at the foot of How and where it runs (round 1116b change e). */
async function openMoreSettings(screen: Awaited<ReturnType<typeof renderScreen>>) {
    const prefix = screen.findByTestId('workflow-builtin-how-where') ? 'workflow-builtin' : 'workflow-editor';
    if (screen.findByTestId(`${prefix}-more-settings-toggle`) === null) await screen.pressByTestIdAsync(`${prefix}-how-where-caret`);
    await screen.pressByTestIdAsync(`${prefix}-more-settings-toggle`);
}

/** When it runs: the page's trigger card, opened in place when a saved workflow shows it closed. */
async function openWhenItRuns(screen: Awaited<ReturnType<typeof renderScreen>>) {
    if (screen.findByTestId('workflow-editor-when-body') === null) await screen.pressByTestIdAsync('workflow-editor-when-caret');
}

function readWhenItRunsTriggers(screen: Awaited<ReturnType<typeof renderScreen>>) {
    const section = screen.root.findAllByType(WorkflowTriggerSection).find(node => node.props.presentation !== 'sentence');
    if (!section) throw new Error('Missing workflow trigger card');
    return section.props;
}

function expectEnabledAccessibleButton(screen: Awaited<ReturnType<typeof renderScreen>>, testID: string) {
    const control = screen.findHostByTestId(testID);
    if (!control) throw new Error(`Missing accessory control: ${testID}`);
    expect(control.type).toBe('Pressable');
    expect(control.props).toMatchObject({
        accessibilityRole: 'button',
        accessibilityLabel: expect.stringMatching(/\S/),
        disabled: false,
    });
    // The canonical native stub preserves raw props. React Native Pressable defaults
    // accessible/focusable to true; enabled React Native Web Pressable defaults tabIndex to 0.
    expect(control.props.accessibilityState?.disabled).not.toBe(true);
    expect(control.props.accessible).not.toBe(false);
    expect(control.props.focusable).not.toBe(false);
    expect(control.props.tabIndex).not.toBe(-1);
    return control;
}

function savedAgentDefinition() {
    return createWorkflowDefinitionFixture({ defaults: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    } });
}

async function seedSavedDefinition(definitionId: string, definition = savedAgentDefinition(),
    title = 'Saved draft', access: 'owner' | 'view' | 'edit' | 'admin' = 'owner') {
    await createWorkflowDefinition({ definitionId, definition, metadata: { title } });
    const row = home.artifacts(appliedHome.serverId).read(definitionId);
    if (!row) throw new Error('Missing produced saved definition');
    if (access !== 'owner') home.answer(appliedHome.serverId, `/v1/artifacts/${definitionId}`, { body: { ...row, access } });
    home.requests.splice(0);
    return row;
}

async function acceptedStorage(
    detail: WorkflowRunGetResultV1,
    executionSeed?: WorkflowRunExecutionSeedV1,
    eventOccurrence?: WorkflowTriggerEventOccurrenceV1,
) {
    const context = detail.acceptedContext;
    if (!detail.definition || !context || context.machineId === null) throw new Error('Fixture requires accepted content on a Machine');
    const run = detail.run;
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: detail.authoredDefinition ?? detail.definition,
        admission: eventOccurrence === undefined ? { kind: 'user' } : { kind: 'trigger', workDepth: 0, eventOccurrence,
            admitLeaf: async () => { throw new Error('Unexpected agent admission'); } },
        effects: { resolveTargetAvailability: async () => true,
            readActionContract: async actionId => {
                const spec = getActionSpec(ActionIdSchema.parse(actionId));
                if (!spec.outputSchema) throw new Error('Accepted Action requires its canonical result contract');
                return {
                    inputSchema: StrictJsonValueSchema.parse(zodSchemaToJsonSchemaObject(spec.inputSchema, { target: 'draft-7' })),
                    outputSchema: StrictJsonValueSchema.parse(zodSchemaToJsonSchemaObject(spec.outputSchema, { target: 'draft-7' })),
                };
            } },
        ingressContext: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
        roleSelection: { defaultEngine: { agentTargetKey: 'agent:happier.agent.claude/claude' } },
        context: { ...context, authorization: { principal: { kind: 'host' } } } });
    if (!accepted.ok) throw new Error(`Fixture materialization failed: ${JSON.stringify(accepted.error)}`);
    const sealed = sealWorkflowRunAcceptedEnvelopesV1({ mode: 'plain',
        accountId: run.ownerAccountId, runId: run.id,
        acceptedSnapshot: executionSeed === undefined ? accepted.snapshot : { ...accepted.snapshot, executionSeed } });
    const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({ runId: run.id, ownerAccountId: run.ownerAccountId,
        access: 'owner', encryptionMode: 'plain', dataEncryptionKey: null, callerDataEncryptionKey: null,
        recipients: [], visibleTeamId: run.visibleTeamId, ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } });
    return { run, ...sealed, checkpointEnvelope: null, resultEnvelope: null, keyCensus };
}

function storedProgress(detail: WorkflowInvocationDetailV1, accountId: string) {
    const index = detail.index;
    return serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId: index.runId, recordId: index.id,
            sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt },
        progress: WorkflowProgressEnvelopeV1Schema.parse(detail.progress) }));
}

describe('editor workflow composer', () => {
    it('keeps a selected Workflow input binding when the composer publishes its token in the same turn', async () => {
        const definitionId = '8fab3a81-5e64-4000-8000-000000000001';
        await seedSavedDefinition(definitionId, createWorkflowDefinitionFixture({
            defaults: savedAgentDefinition().defaults,
            inputs: [{ name: 'subject', valueType: 'string', required: true }],
            blocks: [{ kind: 'step', id: 'prompt', document: { text: 'Summarize @', references: [], attachments: [] },
                input: [], result: { kind: 'text' } }],
        }));
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>);
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { ScopedAuthoringComposer } = await import('@/components/sessions/authoring/ScopedAuthoringComposer');
        await screen.pressByTestIdAsync('workflow-editor-step-prompt-summary-prompt');
        const composer = screen.root.findByType(ScopedAuthoringComposer);
        const suggestion = composer.props.additionalSuggestions?.('@subject').find(row => row.kind === 'composerReference');
        if (!suggestion || suggestion.kind !== 'composerReference' || !suggestion.structuredInput || !('ref' in suggestion.structuredInput)) {
            throw new Error('Expected the real Workflow input suggestion');
        }
        const reference = suggestion.structuredInput;
        const { resolveComposerSuggestionKind } = await import('@/components/autocomplete/composerSuggestionKinds');
        // Reference selection and the portable document publication happen before React renders
        // the newly appended input. Both writes must read the current draft, not the rendered one.
        await act(async () => {
            // AgentInput dispatches through the kind; invoking selectionEffect directly would
            // hide a missing composerReference registration and pass while the real picker fails.
            await resolveComposerSuggestionKind(suggestion.kind).applySelection?.({
                suggestion, inputText: 'Summarize @', selection: { start: 11, end: 11 }, activeWord: null,
            });
            composer.props.onChangeDocument?.({ text: `Summarize ${suggestion.text} `,
                references: [{ ...reference, token: suggestion.text }], attachments: [] });
        });
        const draft = screen.root.findByType(WorkflowEditorBody).props.draftStore.get();
        expect(draft.blocks[0]).toMatchObject({ kind: 'step', input: [{ kind: 'input', name: 'subject' }],
            document: { text: `Summarize ${suggestion.text} `, references: [{ ref: 'workflowInput:0' }] } });
        const { validateWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowAuthoring');
        expect(validateWorkflowEditorDraft(draft).issues.filter(issue => issue.path.includes('/document/references/'))).toEqual([]);
        expectNoWorkflowWrites();
    });

    it.each([
        { kind: 'new-session', admission: 'readiness' }, { kind: 'trigger', admission: 'readiness' },
        { kind: 'new-session', admission: 'shell' }, { kind: 'trigger', admission: 'shell' },
        { kind: 'new-session', admission: 'remote' }, { kind: 'trigger', admission: 'remote' },
        { kind: 'new-session', admission: 'route' }, { kind: 'trigger', admission: 'route' },
    ] as const)('retains the second pinned $kind handoff through $admission admission and readiness settlement', async ({ kind, admission }) => {
        const { storeNewSessionAutomationHandoffSeed, readNewSessionAutomationHandoffSeed } = await import('@/sync/domains/workflows/newSessionAutomationHandoffSeed');
        const { storeTriggerWorkflowSeed, readTriggerWorkflowSeed } = await import('../triggers/triggerWorkflowSeed');
        const { buildWorkflowEditorDraftFromDefinition } = await import('@/sync/domains/workflows/workflowAuthoring');
        const { authoringComposerSeedFromSnapshot } = await import('@/components/sessions/authoring/authoringComposerCustody');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { createWorkspaceState } = await import('@/components/appShell/workspace/workspaceState');
        const { useWorkspacePresentation } = await import('@/components/appShell/workspace/useWorkspaceShellEnabled');
        const { workspaceLayoutScopeKey, serializeWorkspaceLayout } = await import('@/components/appShell/workspace/workspacePersistence');
        const param = kind === 'new-session' ? 'newSessionDraftSeedId' : 'triggerWorkflowSeedId';
        const seed = (text: string) => {
            const definition = createWorkflowDefinitionFixture({ blocks: [{ kind: 'step', id: 'prompt',
                document: { text, references: [], attachments: [] }, input: [], result: { kind: 'text' } }] });
            return kind === 'new-session'
                ? storeNewSessionAutomationHandoffSeed({ name: text, description: null, enabled: true,
                    draft: buildWorkflowEditorDraftFromDefinition({ draftId: `workspace-${text}`, name: text, definition }), project: null, triggers: [],
                    composer: authoringComposerSeedFromSnapshot('prompt', { text, references: [], attachments: [] }) })
                : storeTriggerWorkflowSeed({ definition, retarget: { scope: 'account', automationId: '00000000-0000-4000-8000-000000000294',
                    triggerId: 'trigger', expectedRevision: 1 } });
        };
        if (admission === 'remote') {
            appliedHome.serverUrl = 'https://workspace-peer.test';
            appliedHome.serverId = (await addComposerHome('Workspace peer', appliedHome.serverUrl)).id;
            publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
            const token = home.findByServerUrl(appliedHome.serverUrl)?.token;
            if (!token) throw new Error('Missing synthetic Account credential');
            routeBoundary.credentials = { token };
            const scope = { serverId: getActiveServerSnapshot().serverId, accountId: 'account-a' };
            getStorage().setState({ profileScope: scope, settingsScope: scope });
        }
        if (admission === 'shell' || admission === 'route') {
            // The browser this case becomes keeps its own sign-in; without it the shell would retire the Account the handoff was stored under.
            const token = home.findByServerUrl(appliedHome.serverUrl)?.token;
            if (!token) throw new Error('Missing synthetic Account credential');
            routeBoundary.credentials = { token };
            const stored = new Map<string, string>();
            vi.stubGlobal('localStorage', { get length() { return stored.size; }, key: (index: number) => [...stored.keys()][index] ?? null,
                getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); },
                removeItem: (key: string) => { stored.delete(key); }, clear: () => stored.clear() });
            routeBoundary.platform = 'web';
            const { TokenStorage } = await import('@/auth/storage/tokenStorage');
            expect(await TokenStorage.setCredentialsForServerUrl(appliedHome.serverUrl, { serverId: appliedHome.serverId }, { token })).toBe(true);
            publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        }
        const first = seed('FIRST');
        routeBoundary.params = { [param]: first };
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { workflows: true, inbox: false, friends: false, externalSessions: false } });
        const { resolveDestinationRefFromHref } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
        const target = resolveDestinationRefFromHref(catalog, `/workflows/new?${param}=${first}`);
        if (!target) throw new Error('Workflow seed route was not admitted');
        const pinned = { id: 'pinned-editor', target, pinned: true, preview: false };
        let remoteRecord: import('@/components/appShell/workspace/workspaceSyncedTabs').SharedWorkspaceTabs = {
            v: 1, order: [pinned.id], tabsById: { [pinned.id]: pinned }, pairs: [],
        };
        let remoteVersion = 1;
        let kvWrites = 0;
        let kvReadVersion = 0;
        if (admission === 'remote') {
            const { encodeBase64StoredJsonContentEnvelope, decodeBase64StoredJsonContentEnvelope } = await import('@/sync/encryption/base64StoredJsonContent');
            home.answer(appliedHome.serverId, '/v1/account/encryption/currentness', { body: {
                mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
            } });
            home.answer(appliedHome.serverId, 'POST /v1/kv/bulk', { select: () => {
                kvReadVersion = remoteVersion;
                return { body: { values: [{
                    key: 'workspace:tabs:v1', value: encodeBase64StoredJsonContentEnvelope({ t: 'plain', v: remoteRecord }), version: remoteVersion,
                }] } };
            } });
            home.answer(appliedHome.serverId, 'POST /v1/kv', { select: input => {
                const parsed = (input as { mutations: { key: string; value: string }[] }).mutations[0];
                const opened = decodeBase64StoredJsonContentEnvelope(parsed.value);
                if (parsed.key !== 'workspace:tabs:v1' || opened?.t !== 'plain') throw new Error('Unexpected KV fixture write');
                remoteRecord = opened.v as typeof remoteRecord;
                kvWrites++;
                return { body: { success: true, results: [{ key: parsed.key, version: ++remoteVersion }] } };
            } });
        }
        if (admission === 'shell' || admission === 'route') {
            const location = new URL(admission === 'route' ? '/new' : `/workflows/new?${param}=${first}`, 'https://happier.invalid');
            const history = { state: null as unknown,
                replaceState: (state: unknown, _unused: string, href?: string | URL | null) => {
                    history.state = state;
                    if (!href) return;
                    location.href = new URL(href, location.href).href;
                },
                pushState: (state: unknown, unused: string, href: string) => history.replaceState(state, unused, href), go: () => {},
            };
            const events = new EventTarget();
            vi.stubGlobal('window', { location, history, sessionStorage: { getItem: () => 'main' },
                addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
                dispatchEvent: events.dispatchEvent.bind(events) });
        }
        const scopeKey = workspaceLayoutScopeKey({ serverId: getActiveServerSnapshot().serverId, accountId: 'account-a', windowId: 'main' });
        const { workspaceLayoutsState } = await import('@/sync/domains/state/filePaneUiState');
        workspaceLayoutsState.set(scopeKey, serializeWorkspaceLayout(createWorkspaceState(pinned)));
        getStorage().setState({ isDataReady: admission === 'shell' });
        let workspace: WorkspaceNavigationContextValue | undefined;
        let tabSyncStatus: ReturnType<typeof useWorkspaceTabSyncStatus> | undefined;
        function ObserveTabSyncStatus() {
            tabSyncStatus = useWorkspaceTabSyncStatus();
            return null;
        }
        function Body() {
            const params = useDestinationParams<Record<string, string>>();
            return <WorkflowEditorHostScreen source={{ kind: 'new', [param]: params[param] }} />;
        }
        let openExpoEntry: (() => void) | undefined;
        // `shell` admission starts deferred: the workspace claims routes without hosting them.
        let releaseDeferred: (() => void) | undefined;
        function ExpoScene() {
            const [open, setOpen] = React.useState(admission !== 'route');
            openExpoEntry = () => setOpen(true);
            return open ? <WorkspaceRouteEntry Body={Body} /> : null;
        }
        function Host() {
            const presentation = useWorkspacePresentation();
            const [deferred, setDeferred] = React.useState(admission === 'shell');
            releaseDeferred = () => setDeferred(false);
            return <AppPaneProvider><WorkspaceProvider enabled={admission !== 'shell' || (!deferred && presentation === 'shell')}
                deferred={deferred} catalog={catalog}>{navigation => {
            workspace = navigation;
            return <>
                <ObserveTabSyncStatus />
                <ExpoScene />
                {navigation.active ? Object.values(navigation.state.tabs).filter(tab => tab.target.params[param]).map(tab => <DestinationInstanceHost key={tab.id}
                    tabId={tab.id} ref={tab.target} pathname="/workflows/new" focused visible navigation={navigation.navigationForTab(tab.id)}>
                    <WorkspaceRouteEntry Body={Body} />
                </DestinationInstanceHost>) : null}
            </>;
            }}</WorkspaceProvider></AppPaneProvider>;
        }
        // The handoff originates in an already authenticated shell. The synthetic
        // browser host must preserve that same Account while exposing its URL.
        const screen = await renderScreen(<Host />, { signedInShell: admission === 'shell' || admission === 'route' });
        if (admission === 'route') {
            // Expo can commit its new scene before its browser-history mirror.
            // The parent still projects the preceding unhosted /new location.
            expect(workspace?.ownsRoute).toBe(false);
            await act(async () => openExpoEntry?.());
        }
        // Cold restoration must not lend seed custody to a temporary Expo body.
        expect(screen.root.findAllByType(WorkflowEditorBody)).toHaveLength(0);
        expect(kind === 'new-session' ? readNewSessionAutomationHandoffSeed(first) : readTriggerWorkflowSeed(first)).not.toBeNull();
        await act(async () => {
            if (admission === 'route') window.history.pushState({}, '', `/workflows/new?${param}=${first}`);
            releaseDeferred?.();
            getStorage().setState({ isDataReady: true });
        });
        // The List reads the draft only while it shows.
        await act(async () => screen.root.findByType(WorkflowEditorBody).props.onChangeView('steps'));
        if (admission === 'shell' || admission === 'route') {
            // The web editor shows the seed on the resting card until the person opens its prompt.
            expect(screen.root.findAllByType(AgentInput)).toHaveLength(0);
            await screen.pressByTestIdAsync('workflow-editor-step-prompt-summary-prompt');
        }
        expect(screen.root.findByType(AgentInput).props.value).toBe('FIRST');
        expect(workspace?.state.tabs['pinned-editor'].pinned).toBe(true);
        if (admission === 'remote') {
            await vi.waitFor(() => expect(kvReadVersion).toBe(1));
            expect(tabSyncStatus).toBe('pending');
        }
        const second = seed('SECOND');
        await act(async () => {
            workspace?.navigationForTab('pinned-editor').setParams?.({ [param]: second });
            // The Expo boundary mirrors the URL committed by the real workspace
            // adapter; settlement must not feed it the superseded FIRST route.
            routeBoundary.params = { [param]: second };
        });
        await act(async () => screen.root.findByType(WorkflowEditorBody).props.onChangeView('steps'));
        const input = screen.root.findByType(AgentInput);
        expect(input.props.value).toBe('SECOND');
        expect(kind === 'new-session' ? readNewSessionAutomationHandoffSeed(second) : readTriggerWorkflowSeed(second)).toBeNull();
        await act(async () => {
            const body = screen.root.findByType(WorkflowEditorBody);
            body.props.onChange({ ...body.props.draftStore.get(), name: 'Keep my workspace edit' });
        });
        const draftId = screen.root.findByType(WorkflowEditorBody).props.draftStore.get().draftId;
        if (admission === 'remote') {
            const { dispatchKvBatchUpdate } = await import('@/sync/engine/socket/kvUpdateDispatcher');
            const peerTarget = { kind: 'workflows', params: { workspacePathname: '/workflows/new', [param]: 'peer-only-consumed-seed' } };
            for (const peerId of ['pinned-editor', 'peer-singleton']) {
                remoteRecord = { v: 1, order: [peerId], pairs: [], tabsById: {
                    [peerId]: { id: peerId, target: peerTarget, pinned: true },
                } };
                remoteVersion++;
                await act(async () => dispatchKvBatchUpdate({ kvUpdate: { changes: [{ key: 'workspace:tabs:v1', value: null, version: remoteVersion }] },
                    credentials: routeBoundary.credentials!, shouldContinue: () => true, }));
                // The import reads the peer record; this window keeps its mounted destination.
                await vi.waitFor(() => expect(kvReadVersion).toBe(remoteVersion));
                await act(async () => {});
                expect(screen.root.findByType(AgentInput)).toBe(input);
                expect(workspace?.state.groups['group:1'].activeTabId).toBe('pinned-editor');
                expect(workspace?.state.tabs['pinned-editor'].target.params[param]).toBe(second);
                expect(input.props.value).toBe('SECOND');
                expect(screen.root.findByType(WorkflowEditorBody).props.draftStore.get()).toMatchObject({ draftId, name: 'Keep my workspace edit' });
            }
            // Where a tab stands belongs to this device: neither the handoff nor the peer's record is written back.
            expect(kvWrites).toBe(0);
        }
        // A late persisted-layout publication must not replace an admitted editor.
        await act(async () => workspaceLayoutsState.set(scopeKey, serializeWorkspaceLayout(createWorkspaceState(pinned))));
        expect(screen.root.findByType(AgentInput)).toBe(input);
        expect(input.props.value).toBe('SECOND');
        const lifetime = captureActiveServerAccountScopeLifetime();
        await act(async () => getStorage().setState({ isDataReady: false }));
        expect(captureActiveServerAccountScopeLifetime()).toBe(lifetime);
        expect(lifetime?.isCurrent()).toBe(true);
        expect(screen.root.findByType(AgentInput)).toBe(input);
        await act(async () => getStorage().setState({ isDataReady: true }));
        expect(screen.root.findByType(AgentInput)).toBe(input);
        expect(input.props.value).toBe('SECOND');
        expect(screen.root.findByType(WorkflowEditorBody).props.draftStore.get()).toMatchObject({ draftId, name: 'Keep my workspace edit' });
        await screen.unmount();
    });

    it.each([
        ['new-session', 'first hydration'], ['trigger', 'first hydration'],
        ['new-session', 'refresh'], ['trigger', 'refresh'],
    ] as const)('retains adopted %s bytes and edits when real repository %s completes', async (kind, phase) => {
        const { createDeferred } = await import('@/dev/testkit');
        const repository = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { canonicalSessionDraftAddressV2, createSessionDraftPrivatePayloadV2} = await import('@happier-dev/protocol/drafts/sessionDraftsV2');
        const { storeNewSessionAutomationHandoffSeed, readNewSessionAutomationHandoffSeed } = await import('@/sync/domains/workflows/newSessionAutomationHandoffSeed');
        const { storeTriggerWorkflowSeed, readTriggerWorkflowSeed } = await import('../triggers/triggerWorkflowSeed');
        const { buildWorkflowEditorDraftFromDefinition } = await import('@/sync/domains/workflows/workflowAuthoring');
        const { authoringComposerSeedFromSnapshot } = await import('@/components/sessions/authoring/authoringComposerCustody');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const scope = { serverId: appliedHome.serverId, accountId: 'account-a' };
        const address = { kind: 'newSession' as const, draftId: '00000000-0000-4000-8000-000000000292' };
        const records = new Map<string, import('@happier-dev/protocol/drafts/sessionDraftsV2').SessionDraftRecordV2>();
        const listStarted = createDeferred<void>();
        const release = createDeferred<void>();
        let holdList = false;
        // Network and encryption are system boundaries. Repository reconciliation,
        // seed custody, lifetime, host and composer remain their real implementations.
        const transport: import('@/sync/ops/sessionDrafts/sessionDraftRepository').SessionDraftRepositoryTransport = {
            list: async () => {
                if (holdList) { listStarted.resolve(); await release.promise; }
                return { items: [], nextAfter: undefined };
            },
            read: async (requested) => {
                const record = records.get(canonicalSessionDraftAddressV2(requested));
                return !record ? { status: 'absent' } : record.content === null ? { status: 'deleted', record } : { status: 'present', record };
            },
            mutate: async (request) => {
                const key = canonicalSessionDraftAddressV2(request.address);
                const previous = records.get(key);
                if (request.expectedRevision !== (previous?.revision ?? 'absent')) {
                    return { status: 'conflict', current: previous ?? { status: 'absent' } };
                }
                const record = { address: request.address, revision: (previous?.revision ?? -1) + 1,
                    content: request.content, createdAt: 1, updatedAt: 2 };
                records.set(key, record);
                return { status: 'updated', record };
            },
        };
        repository.configureSessionDraftRepository({ scope, syncEnabled: true, transport, cipher: {
            seal: async (target, document) => ({ t: 'plain', v: createSessionDraftPrivatePayloadV2(target, document) }),
            open: async (_target, content) => content.t === 'plain' ? content.v.document : null,
        } });
        let screen: Awaited<ReturnType<typeof renderScreen>> | null = null;
        let hydration: ReturnType<typeof repository.ensureSessionDraftRepositoryHydrated> | null = null;
        try {
            if (phase === 'refresh') await repository.ensureSessionDraftRepositoryHydrated(scope);
            const lifetime = captureActiveServerAccountScopeLifetime();
            holdList = true;
            hydration = repository.ensureSessionDraftRepositoryHydrated(scope);
            await listStarted.promise;
            repository.writeNewSessionDraft({ scope, draftId: address.draftId, patch: { text: 'source prompt' }, materializationIntent: 'userEdit' });
            const definition = createWorkflowDefinitionFixture({ blocks: [{ kind: 'step', id: 'prompt',
                document: { text: 'SECOND', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] });
            const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'hydrating-handoff', name: 'SECOND', definition });
            const id = kind === 'new-session'
                ? storeNewSessionAutomationHandoffSeed({ name: 'SECOND', description: null, enabled: true, draft, project: null, triggers: [],
                    composer: authoringComposerSeedFromSnapshot('prompt', { text: 'SECOND', references: [], attachments: [] }) })
                : storeTriggerWorkflowSeed({ definition, retarget: { scope: 'account', automationId: '00000000-0000-4000-8000-000000000293',
                    triggerId: 'trigger', expectedRevision: 1 } });
            const source = kind === 'new-session' ? { kind: 'new' as const, newSessionDraftSeedId: id }
                : { kind: 'new' as const, triggerWorkflowSeedId: id };
            screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={source} /></AppPaneProvider>);
            const input = screen.root.findByType(AgentInput);
            expect(input.props.value).toBe('SECOND');
            expect(kind === 'new-session' ? readNewSessionAutomationHandoffSeed(id) : readTriggerWorkflowSeed(id)).toBeNull();
            const adoptedId = screen.root.findByType(WorkflowEditorBody).props.draftStore.get().draftId;
            await act(async () => {
                const body = screen!.root.findByType(WorkflowEditorBody);
                body.props.onChange({ ...body.props.draftStore.get(), name: 'Keep my edit' });
                repository.writeNewSessionDraft({ scope, draftId: address.draftId, patch: { text: 'source edit during hydration' }, materializationIntent: 'userEdit' });
            });
            await act(async () => {
                release.resolve();
                await hydration;
                getStorage().setState({ isSessionDraftsReady: true });
                // Completing a same-Account generation publication is not a
                // lifetime retirement or a change of the editor's address.
                publishAppliedActiveServerSnapshot({ ...appliedHome, generation: appliedHome.generation + 1 });
            });
            const document = repository.getSessionDraftSnapshot(scope, address)?.document;
            expect(document && 'composer' in document ? document.composer.text.value : undefined).toBe('source edit during hydration');
            expect(captureActiveServerAccountScopeLifetime()).toBe(lifetime);
            expect(lifetime?.isCurrent()).toBe(true);
            expect(screen.root.findByType(AgentInput)).toBe(input);
            expect(input.props.value).toBe('SECOND');
            expect(screen.root.findByType(WorkflowEditorBody).props.draftStore.get()).toMatchObject({ draftId: adoptedId, name: 'Keep my edit' });
        } finally {
            release.resolve();
            await hydration;
            await screen?.unmount();
            repository.configureSessionDraftRepository({ syncEnabled: false });
        }
    });

    it('renews a pending saved-document hydration but preserves an already opened draft after same-Account retirement', async () => {
        const { createDeferred } = await import('@/dev/testkit');
        const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        publishAppliedActiveServerSnapshot({ ...appliedHome });
        let screen: Awaited<ReturnType<typeof renderScreen>> | null = null;
        const pending = createDeferred<void>();
        try {
            let reads = 0;
            let firstReadSignal: AbortSignal | null | undefined;
            const definitionId = '00000000-0000-4000-8000-000000000001';
            // The old credential-bound HTTP reply remains pending while the
            // renewed lifetime reads the same producer-created saved revision.
            const saved = home.artifacts(appliedHome.serverId).read(definitionId);
            if (!saved || saved.bodyVersion === undefined) throw new Error('Missing produced saved definition');
            const value = await updateWorkflowDefinition({ definitionId, definition: savedAgentDefinition(),
                metadata: { title: 'Restored document' }, expectedRevision: { headerVersion: saved.headerVersion, bodyVersion: saved.bodyVersion } });
            const row = home.artifacts(appliedHome.serverId).read(value.definitionId);
            home.requests.splice(0);
            home.answer(appliedHome.serverId, `/v1/artifacts/${definitionId}`, { select: (_input, request) => {
                const first = reads++ === 0;
                if (first) firstReadSignal = request.signal;
                return { body: row, ...(first ? { respondAfter: pending.promise } : {}) };
            } });
            const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
            screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>);
            expect(screen.root.findAllByType(WorkflowEditorBody)).toHaveLength(0);
            expect(home.requestsFor(`/v1/artifacts/${definitionId}`)).not.toHaveLength(0);
            await act(async () => retireActiveServerAccountScopeLifetime());
            expect(firstReadSignal?.aborted).toBe(true);
            await waitForHomeGovernance(() => expect(screen!.root.findAllByType(WorkflowEditorBody)).toHaveLength(1));
            const draft = screen.root.findByType(WorkflowEditorBody).props.draftStore.get();
            expect(draft.name).toBe('Restored document');
            await act(async () => retireActiveServerAccountScopeLifetime());
            expect(screen.root.findByType(WorkflowEditorBody).props.draftStore.get()).toBe(draft);
            expect(reads).toBe(2);
        } finally {
            pending.resolve();
            await screen?.unmount();
            publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
        }
    });

    it('keeps the loop card status on its executable container rather than its latest iteration frame', async () => {
        const { selectWorkflowTestStep } = await import('../editor/useWorkflowTestRunPresentation');
        const definition = createWorkflowDefinitionFixture({ blocks: [{ kind: 'loop', id: 'items',
            repetition: { kind: 'items', items: { kind: 'literal', value: [1] }, execution: 'sequential', failurePolicy: 'fail_stop' },
            body: [{ kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] } }] }] });
        const root = createWorkflowInvocationIndexFixture({ id: 'root' });
        const loop = createWorkflowInvocationIndexFixture({ id: 'loop', parentRecordId: root.id, sequence: '1', lifecycle: 'running' });
        const frame = createWorkflowInvocationIndexFixture({ id: 'iteration', parentRecordId: loop.id, sequence: '2', lifecycle: 'completed' });
        const window = { invocationIds: [root.id, loop.id, frame.id], nextCursor: null, parentRevision: 1, loaded: true };
        expect(selectWorkflowTestStep({ factsById: { root, loop, iteration: frame }, history: window, attention: window,
            firstFailedId: null }, definition, 'items')).toBe(loop);
    });

    it('loads the repository catalog when a retained Workflow pane is shown without focus', async () => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
        const { HostCollection } = await import('@happier-dev/plugin-ui');
        const { WorkflowRepositorySection, WorkflowRepositoryTarget } = await import('../library/WorkflowRepositorySection');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Account');
        const project = { machineId: 'repository-machine', directory: '/repository', workspaceRefId: 'repository-project' };
        const path = '.happier/workflows/beside.yaml';
        const execute = vi.fn((_input: unknown) => ({ definitions: [], repoWorkflows: [{
            status: 'available', workflow: `repo:${path}`, path, digest: 'a'.repeat(64), consent: 'review_required',
        }] }));
        const boundary = await answerExternalActionAccountForHome(home, appliedHome.serverId, {
            machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.list',
            execute: (input, { target }) => {
                expect(target).toMatchObject({ kind: 'machine', machineId: project.machineId, project });
                return execute(input);
            },
        });
        runBoundaries.set(new URL(appliedHome.serverUrl).origin, boundary);
        const route = { lifetime, focused: false, needle: '', onNewWorkflow: () => {} };
        const page = (visible: boolean) => <DestinationInstanceContext.Provider value={{
            tabId: 'workflows', ref: { kind: 'workflows', params: {} }, pathname: '/workflows', visible,
            focused: false, isFocused: () => false, stackOwned: true,
        }}><WorkflowRepositorySection {...route} /></DestinationInstanceContext.Provider>;
        const screen = await renderScreen(page(false));
        try {
            await act(async () => screen.root.findByType(WorkflowRepositoryTarget).props.onChange(project));
            expect(execute).not.toHaveBeenCalled();
            await screen.update(page(true));
            await waitForHomeGovernance(() => {
                expect(execute).toHaveBeenCalledWith({ repositoryOnly: true });
                const collection = screen.findAllByType(HostCollection).find(node => node.props.scroll === 'page');
                expect(collection?.props.model.keys).toContain(`repo:${path}`);
            });
        } finally {
            await screen.unmount();
        }
    });

    it('ends a trusted repository row with its newest result on the branch checked out there', async () => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { applyProjectAccountRowsFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const { projectManager } = await import('@/sync/runtime/orchestration/projectManager');
        const { createScmCapabilities } = await import('@happier-dev/protocol/scm');
        const { ScmWorkingSnapshotSchema } = await import('@happier-dev/protocol/scm/workingSnapshot');
        const { deriveRepositoryWorkflowLookupKeyV1 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const { WorkflowRepositorySection, WorkflowRepositoryTarget } = await import('../library/WorkflowRepositorySection');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Account');
        const project = { machineId: 'repository-machine', directory: '/repository', workspaceRefId: 'repository-checkout' };
        applyProjectAccountRowsFixture(getStorage(), { workspaceRefs: [{ id: project.workspaceRefId, projectKey: 'shop', serverId: appliedHome.serverId,
            machineId: project.machineId, rootPath: project.directory, label: null, createdAtMs: 1, lastOpenedAtMs: null }] });
        const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
        const checkout = { serverId: appliedHome.serverId, machineId: project.machineId, rootPath: project.directory };
        const checkedOut = (head: string | null) => ScmWorkingSnapshotSchema.parse({
            projectKey: 'repository', fetchedAt: Date.now(), repo: { isRepo: true, rootPath: project.directory, backendId: 'git', mode: '.git' },
            capabilities: createScmCapabilities({ readStatus: true }), branch: { head, upstream: null, ahead: 0, behind: 0, detached: head === null }, hasConflicts: false, entries: [],
            totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0, includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 },
        });
        const workflows = ['checkout', 'search'].map(name => `repo:.happier/workflows/${name}.yaml`);
        runBoundaries.set(new URL(appliedHome.serverUrl).origin, await answerExternalActionAccountForHome(home, appliedHome.serverId, {
            machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.list',
            execute: () => ({ definitions: [], repoWorkflows: workflows.map(workflow => ({
                status: 'available', workflow, path: workflow.slice('repo:'.length), digest: 'a'.repeat(64), consent: 'trusted' })) }),
        }));
        const failedOnMain = deriveRepositoryWorkflowLookupKeyV1({ homeId: getServerProfileById(appliedHome.serverId)!.serverIdentityId!, accountId: lifetime.scope.accountId,
            projectIdentity: 'shop', branch: 'main', normalizedRef: workflows[0]! }, { mode: 'plain' });
        home.answer(appliedHome.serverId, storageRoute, { select: input => {
            const keys = (input as { request: { repositoryWorkflowLookupKeys: string[] } }).request.repositoryWorkflowLookupKeys;
            return { body: { remainingRepositoryWorkflowLookupKeys: [], repositorySummaries: keys.map(repositoryWorkflowLookupKey => ({
                repositoryWorkflowLookupKey, lastRun: repositoryWorkflowLookupKey === failedOnMain
                    ? { runId: 'run-checkout', state: 'failed', errorCode: 'workflow_tests_failed' } : null })) } };
        } });
        projectManager.updateWorkspaceScmSnapshot(checkout, checkedOut('main'));
        const screen = await renderScreen(<WorkflowRepositorySection lifetime={lifetime} needle="" onNewWorkflow={() => {}} />);
        const { HostCollection } = await import('@happier-dev/plugin-ui');
        const bars = () => {
            const list = screen.findAllByType(HostCollection).find(node => node.props.scroll === 'page')?.props;
            return list?.model.sections.flatMap((section: { items: unknown[] }) => section.items)
                .map((row: unknown) => list.anatomy.listFact(row)?.props.strip.cells.at(-1));
        };
        try {
            await act(async () => screen.root.findByType(WorkflowRepositoryTarget).props.onChange(project));
            await waitForHomeGovernance(() => expect(bars()).toEqual([
                { kind: 'failed', runId: 'run-checkout' }, { kind: 'none', runId: null }]));
            await act(async () => { projectManager.updateWorkspaceScmSnapshot(checkout, checkedOut(null)); });
            await waitForHomeGovernance(() => expect(bars()).toEqual([
                { kind: 'none', runId: null }, { kind: 'none', runId: null }]));
        } finally { await screen.unmount(); }
    });

    it.each([
        { consent: 'trusted', waitsForStart: false }, { consent: 'review_required', waitsForStart: true },
    ] as const)('starts a listed repository file from its row in its own checkout ($consent)', async ({ consent, waitsForStart }) => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { WorkflowRepositorySection, WorkflowRepositoryTarget } = await import('../library/WorkflowRepositorySection');
        const { WorkflowRunComposer } = await import('../run/WorkflowRunComposer');
        const { HostCollection } = await import('@happier-dev/plugin-ui');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Account');
        const project = { machineId: 'machine-1', directory: '/repo', workspaceRefId: 'shop' };
        const file = (name: string) => ({ workflow: `repo:.happier/workflows/${name}.yaml`, path: `.happier/workflows/${name}.yaml` });
        const checkout = { ...file('checkout'), digest: 'a'.repeat(64), consent };
        const definition = createWorkflowDefinitionFixture({ inputs: [], blocks: [{ kind: 'code', id: 'pay', code: 'return 1;', input: [] }] });
        const runOrigin = new URL(appliedHome.serverUrl).origin;
        const answers = [runBoundaries.get(runOrigin)!];
        for (const [actionId, execute] of [
            ['workflow.definition.list', () => ({ definitions: [], repoWorkflows: [{ ...checkout, status: 'available', title: 'Checkout' },
                { ...checkout, ...file('all-tests'), status: 'available', purpose: 'suite' }, { ...file('broken'), status: 'unavailable', errorCode: 'content_unavailable' }] })],
            ['workflow.definition.get', () => ({ ...checkout, yaml: 'kind: happier.workflow',
                document: { kind: 'happier.workflow', version: 1, title: 'Checkout', definition } })],
        ] as const) answers.push(await answerExternalActionAccountForHome(home, appliedHome.serverId, { machineId: project.machineId, tokenEpoch: 0, actionId, execute }));
        runBoundaries.set(runOrigin, { ...answers[0]!, async handle(url, init) {
            for (const answer of answers) { const response = await answer.handle(url, init); if (response) return response; }
            return null;
        } });
        runStart.mockImplementation(async request => ({ admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId }) }));
        const screen = await renderScreen(<AppPaneProvider><WorkflowRepositorySection lifetime={lifetime} needle="" onNewWorkflow={() => {}} /></AppPaneProvider>);
        try {
            await act(async () => screen.root.findByType(WorkflowRepositoryTarget).props.onChange(project));
            const list = () => screen.findAllByType(HostCollection).find(node => node.props.scroll === 'page')?.props;
            const rows = () => list()?.model.sections.flatMap((section: { items: unknown[] }) => section.items) ?? [];
            await waitForHomeGovernance(() => expect(rows()).toHaveLength(3));
            const [saved, suite, broken] = rows().map((row: unknown) => list()!.useRowActions(row));
            expect(suite.secondaryActions.map((action: { id: string }) => action.id)).toEqual(['run', 'chooseTests']);
            expect(broken.secondaryActions).toMatchObject([{ id: 'run', disabled: true }]);
            await act(async () => saved.onSecondaryAction('run'));
            if (waitsForStart) {
                await waitForHomeGovernance(() => expect(screen.findHostByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
                expect(screen.root.findByType(WorkflowRunComposer).props).toMatchObject({ workflowName: 'Checkout', machineId: 'machine-1', directory: '/repo' });
                expect(startRequests()).toEqual([]);
                await screen.pressByTestIdAsync('workflow-run-inputs-run');
            }
            await waitForHomeGovernance(() => expect(startRequests()).toMatchObject([{ source: { kind: 'repo', workflow: checkout.workflow } }]));
            expect(runStart.mock.calls[0]?.[1]).toMatchObject(project);
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(WorkflowRunComposer)).toHaveLength(0));
        } finally { await screen.unmount(); }
    });

    it('rereads an open repository catalog once for its workflow directory and never for unrelated invalidations', async () => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { acknowledgeWorkspaceFileWrites } = await import('@/sync/domains/workspaces/files/workspaceFileAcknowledgements');
        const { clearCachedWorkspaceRepositoryDirectoryEntries } = await import('@/sync/domains/workspaces/files/workspaceRepositoryDirectory');
        const { buildWorkspaceCacheKey } = await import('@/sync/domains/workspaces/workspaceScope');
        const { useRepositoryWorkflowCatalog } = await import('../library/useRepositoryWorkflowCatalog');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Account');
        const project = { machineId: 'repository-machine', directory: '/repository' };
        const scope = { ...lifetime.scope, machineId: project.machineId, rootPath: project.directory };
        const workspaceCacheKey = buildWorkspaceCacheKey(scope);
        const directoryPath = '.happier/workflows';
        const firstPath = `${directoryPath}/checks.yaml`;
        const addedPath = `${directoryPath}/build.yml`;
        let paths = [firstPath];
        let reads = 0;
        const boundary = await answerExternalActionAccountForHome(home, appliedHome.serverId, {
            machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.list',
            execute: (input, { target }) => {
                expect(input).toEqual({ repositoryOnly: true });
                expect(target).toMatchObject({ kind: 'machine', machineId: project.machineId, project });
                reads += 1;
                return { definitions: [], repoWorkflows: paths.map(path => ({
                    status: 'available', workflow: `repo:${path}`, path, digest: 'a'.repeat(64), consent: 'review_required',
                })) };
            },
        });
        runBoundaries.set(new URL(appliedHome.serverUrl).origin, boundary);
        function CatalogBody({ paths: displayed }: Readonly<{ paths: readonly string[] }>) {
            return <View accessibilityLabel={displayed.join(',')} />;
        }
        function Catalog({ enabled }: Readonly<{ enabled: boolean }>) {
            const catalog = useRepositoryWorkflowCatalog(project, lifetime, enabled);
            return <CatalogBody paths={catalog.rows.map(row => row.path)} />;
        }
        const screen = await renderScreen(<Catalog enabled />);
        try {
            const displayedPaths = () => screen.root.findByType(CatalogBody).props.paths;
            await vi.waitFor(() => expect(displayedPaths()).toEqual([firstPath]), { timeout: 10_000 });
            expect(reads).toBe(1);
            paths = [firstPath, addedPath];
            await act(async () => {
                clearCachedWorkspaceRepositoryDirectoryEntries({ workspaceCacheKey: buildWorkspaceCacheKey({ ...scope, rootPath: '/repository-other' }), directoryPath });
                clearCachedWorkspaceRepositoryDirectoryEntries({ workspaceCacheKey, directoryPath: 'src' });
            });
            expect(reads).toBe(1);
            await act(async () => clearCachedWorkspaceRepositoryDirectoryEntries({ workspaceCacheKey, directoryPath }));
            await vi.waitFor(() => expect(displayedPaths()).toEqual([firstPath, addedPath]), { timeout: 10_000 });
            expect(reads).toBe(2);
            paths = [addedPath];
            await act(async () => {
                acknowledgeWorkspaceFileWrites({ ...scope, accountId: 'another-account' }, [{ path: firstPath, hash: null }]);
                acknowledgeWorkspaceFileWrites(scope, [{ path: `${directoryPath}/notes.txt`, hash: 'changed' }]);
            });
            expect(reads).toBe(2);
            await act(async () => acknowledgeWorkspaceFileWrites(scope, [
                { path: firstPath, hash: null },
                { path: `${scope.rootPath}/${addedPath}`, hash: 'changed' },
            ]));
            await vi.waitFor(() => expect(displayedPaths()).toEqual([addedPath]), { timeout: 10_000 });
            expect(reads).toBe(3);
            await screen.update(<Catalog enabled={false} />);
            await act(async () => {
                clearCachedWorkspaceRepositoryDirectoryEntries({ workspaceCacheKey, directoryPath });
                acknowledgeWorkspaceFileWrites(scope, [{ path: firstPath, hash: 'changed' }]);
            });
            expect(reads).toBe(3);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps an edited repository workflow draft through same-Account credential renewal', async () => {
        const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { storeRepositoryWorkflowTargetSeed } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
        const { t } = await import('@/text');
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const { WorkflowRepositoryEditorRoute } = await import('./WorkflowRepositoryEditor');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Account');
        const path = '.happier/workflows/checks.yaml';
        const workflow = `repo:${path}`;
        const project = { machineId: 'repository-machine', directory: '/repository' };
        const seedId = storeRepositoryWorkflowTargetSeed({ workflow, project }, lifetime);
        let reads = 0;
        const repositoryBoundary = await answerExternalActionAccountForHome(home, appliedHome.serverId, {
            machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.get',
            execute: (_input, { target }) => {
                expect(target).toMatchObject({ kind: 'machine', machineId: project.machineId, project });
                reads += 1;
                return { workflow, path, digest: (reads === 1 ? 'a' : 'b').repeat(64), consent: 'review_required',
                    document: { kind: 'happier.workflow', version: 1, definition: savedAgentDefinition() }, yaml: 'version: 1\n' };
            },
        });
        // The restored Account uses this Machine transport before the generic Home routes.
        runBoundaries.set(new URL(appliedHome.serverUrl).origin, repositoryBoundary);
        const render = (binding: typeof lifetime) => <AppPaneProvider>
            <WorkflowRepositoryEditorRoute seedId={seedId} lifetime={binding} />
        </AppPaneProvider>;
        const screen = await renderScreen(render(lifetime));
        try {
            // A typed failure is a terminal result, so expose its reason instead
            // of waiting for a visual editor the failed read cannot render.
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(WorkflowEditorBody).length
                + screen.root.findAllByType(SurfaceStateCard).filter(card => card.props.kind === 'error').length).toBeGreaterThan(0));
            expect({ errors: screen.root.findAllByType(SurfaceStateCard).filter(card => card.props.kind === 'error')
                .map(card => card.props.reason), checkoutReads: reads,
                transport: home.requests.filter(request => request.path.includes('workflow.definition.get')
                    || request.path.includes(project.machineId)).map(request => request.path),
            }).toMatchObject({ errors: [], checkoutReads: 1 });
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(WorkflowEditorBody)).toHaveLength(1));
            const body = screen.root.findByType(WorkflowEditorBody);
            const draft = { ...body.props.draftStore.get(), name: 'Local edit' };
            await act(async () => body.props.onChange(draft));
            await act(async () => retireActiveServerAccountScopeLifetime());
            await screen.update(render(lifetime));
            // The withdrawn lifetime is a recheck in progress: the editor reads as loading, never as refused.
            const cards = screen.root.findAllByType(SurfaceStateCard);
            expect(cards.filter(card => card.props.title === t('common.unavailable'))).toHaveLength(0);
            expect(cards.some(card => card.props.kind === 'loading')).toBe(true);
            const renewed = captureActiveServerAccountScopeLifetime();
            if (!renewed || renewed === lifetime) throw new Error('Expected fresh Account authority');
            await screen.update(render(renewed));
            await waitForHomeGovernance(() => expect(screen.root.findByType(WorkflowEditorBody).props.draftStore.get().name).toBe('Local edit'));
            expect(reads).toBe(1);
        } finally {
            await screen.unmount();
        }
    });

    it.each(['changed', 'deleted'] as const)('keeps the edits when the repository file was %s before Save', async elsewhere => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { storeRepositoryWorkflowTargetSeed } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const { WorkflowRepositoryEditorRoute } = await import('./WorkflowRepositoryEditor');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { Modal } = await import('@/modal');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Account');
        const path = '.happier/workflows/refresh.yaml';
        const workflow = `repo:${path}`;
        const project = { machineId: 'repository-machine', directory: '/repository' };
        const definition = savedAgentDefinition();
        const document = (id: string) => ({ kind: 'happier.workflow', version: 1, title: 'Refresh', description: 'Kept',
            definition: { ...definition, blocks: [{ ...definition.blocks[0]!, id }] } });
        let disk: Readonly<{ digest: string; id: string }> | null = { digest: 'a'.repeat(64), id: 'opened' };
        const writes: Readonly<{ expectedHash: string | null }>[] = [];
        const readBoundary = await answerExternalActionAccountForHome(home, appliedHome.serverId, {
            machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.get',
            execute: () => ({ workflow, path, digest: disk!.digest, consent: 'trusted', document: document(disk!.id), yaml: `# ${disk!.id}\n` }),
            failure: () => disk === null ? { errorCode: 'source_unavailable', error: 'source_unavailable' } : null,
        });
        const writeBoundary = await answerExternalActionAccountForHome(home, appliedHome.serverId, {
            machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.update',
            execute: input => {
                writes.push(input as { expectedHash: string | null });
                if (writes.length > 1) disk = { digest: 'c'.repeat(64), id: 'edited' };
                return { workflow, path, digest: 'c'.repeat(64), consent: 'trusted' };
            },
            failure: () => writes.length > 1 ? null : { errorCode: 'currentness_conflict', error: 'currentness_conflict',
                details: { errorCode: elsewhere === 'deleted' ? 'expected_file_missing' : 'hash_mismatch' } },
        });
        runBoundaries.set(new URL(appliedHome.serverUrl).origin, { ...readBoundary,
            async handle(url, init) { return await readBoundary.handle(url, init) ?? writeBoundary.handle(url, init); } });
        const screen = await renderScreen(<AppPaneProvider>
            <WorkflowRepositoryEditorRoute seedId={storeRepositoryWorkflowTargetSeed({ workflow, project }, lifetime)} lifetime={lifetime} />
        </AppPaneProvider>);
        const confirm = vi.spyOn(Modal, 'confirm');
        const prefix = 'workflow-repository-editor';
        try {
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(WorkflowEditorBody)).toHaveLength(1));
            const body = () => screen.root.findByType(WorkflowEditorBody);
            const ids = () => body().props.draftStore.get().blocks.map(block => block.id);
            const failure = () => screen.root.findAllByType(SurfaceStateCard).find(card => card.props.kind === 'error');
            const opened = body().props.draftStore.get();
            await act(async () => body().props.onChange({ ...opened, blocks: [{ ...opened.blocks[0]!, id: 'edited' }] }));
            disk = elsewhere === 'deleted' ? null : { digest: 'b'.repeat(64), id: 'elsewhere' };
            await act(async () => { body().props.onSave?.(); });
            await waitForHomeGovernance(() => expect(failure()).toBeDefined());
            expect(ids()).toEqual(['edited']);
            if (elsewhere === 'deleted') {
                expect(failure()!.props).toMatchObject({ title: 'workflows.destination.repository.fileDeleted',
                    reason: 'workflows.save.conflictBody', action: undefined });
                // Nothing is saved any more, so going back to the opened steps leaves Save available.
                await act(async () => body().props.history?.undo());
                expect(body().props.saveStatus?.kind).toBe('unsaved');
                await act(async () => body().props.history?.redo());
                await waitForHomeGovernance(() => expect(body().props.onSave).toBeDefined());
                await act(async () => { body().props.onSave?.(); });
                await waitForHomeGovernance(() => expect(body().props.saveStatus?.kind).toBe('saved'));
                expect(writes).toMatchObject([{ expectedHash: 'a'.repeat(64) },
                    { expectedHash: null, title: 'Refresh', description: 'Kept', definition: { blocks: [{ id: 'edited' }] } }]);
                expect(failure()).toBeUndefined();
                expect(confirm).not.toHaveBeenCalled();
                return;
            }
            expect(failure()!.props.title).toBe('workflows.save.conflictTitle');
            await waitForHomeGovernance(() => expect(screen.findByTestId('modal-card-close')).not.toBeNull());
            await screen.pressByTestIdAsync('modal-card-close');
            expect(failure()!.props.reason).toBe('workflows.destination.repository.refreshThenUndo');
            await act(async () => { await failure()!.props.action!.onPress(); });
            await waitForHomeGovernance(() => expect(ids()).toEqual(['elsewhere']));
            expect(confirm).not.toHaveBeenCalled();
            expect(body().props.saveStatus?.kind).toBe('saved');
            expect(failure()).toBeUndefined();
            // What the line says: Undo brings the edits back, and they can then be saved over that version.
            await act(async () => body().props.history?.undo());
            expect(ids()).toEqual(['edited']);
            expect(body().props.saveStatus?.kind).toBe('unsaved');
            await act(async () => { body().props.onSave?.(); });
            await waitForHomeGovernance(() => expect(body().props.saveStatus?.kind).toBe('saved'));
            expect(writes.map(write => write.expectedHash)).toEqual(['a'.repeat(64), 'b'.repeat(64)]);
        } finally {
            confirm.mockRestore();
            await screen.unmount();
        }
    });

    it.each([false, true])('compares an edited repository draft with the file on disk (invalid YAML: %s)', async (invalidYaml) => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { storeRepositoryWorkflowTargetSeed } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
        const { WorkflowRepositoryEditorRoute } = await import('./WorkflowRepositoryEditor');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { Modal } = await import('@/modal');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Account');
        const path = '.happier/workflows/compare.yaml';
        const workflow = `repo:${path}`;
        const project = { machineId: 'repository-machine', directory: '/repository' };
        const invalidDisk = 'version: [broken\n';
        let reads = 0;
        runBoundaries.set(new URL(appliedHome.serverUrl).origin, await answerExternalActionAccountForHome(home, appliedHome.serverId, {
            machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.get',
            execute: () => {
                reads += 1;
                return { workflow, path, digest: 'a'.repeat(64), consent: 'review_required',
                    document: { kind: 'happier.workflow', version: 1, definition: savedAgentDefinition() }, yaml: 'version: 1\n' };
            },
            failure: () => invalidYaml && reads > 1 ? { errorCode: 'invalid_input', error: 'invalid_input',
                details: { code: 'workflow_document_invalid_yaml', issues: [], yaml: invalidDisk } } : null,
        }));
        const screen = await renderScreen(<AppPaneProvider>
            <WorkflowRepositoryEditorRoute seedId={storeRepositoryWorkflowTargetSeed({ workflow, project }, lifetime)} lifetime={lifetime} />
        </AppPaneProvider>);
        const openModal = vi.spyOn(Modal, 'show');
        try {
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(WorkflowEditorBody)).toHaveLength(1));
            const body = () => screen.root.findByType(WorkflowEditorBody);
            // Nothing to compare until there is an unsaved draft.
            expect(body().props.menuActions?.find((action: { id: string }) => action.id === 'compareFile')?.disabled).toBe(true);
            await act(async () => body().props.onChange({ ...body().props.draftStore.get(), name: 'Local edit' }));
            await act(async () => { await body().props.menuActions?.find((action: { id: string }) => action.id === 'compareFile')?.onSelect(); });
            if (invalidYaml) {
                await waitForHomeGovernance(() => expect(openModal).toHaveBeenCalledWith(expect.objectContaining({ props: expect.objectContaining({
                    oldText: invalidDisk, filePath: path, newText: expect.stringContaining('kind: happier.workflow'),
                }) })));
            } else {
                await waitForHomeGovernance(() => expect(screen.root.findAll((node) =>
                    node.props.testID === 'workflow-repository-editor-comparison-sheet').length).toBeGreaterThan(0));
            }
            expect(reads).toBe(2);
        } finally {
            openModal.mockRestore();
            await screen.unmount();
        }
    });


    /** One Project's checkout whose Workflow files the machine lists, reads and writes. */
    async function serveSuiteRepository(files: Map<string, WorkflowDocumentV1>, unavailable: Readonly<{ reason: string; errorCode?: string }> | null = null, registered = true) {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { applyProjectAccountRowsFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const { serializeWorkflowDocumentYamlV1, parseWorkflowDocumentYamlIngressV1 } = await import('@happier-dev/protocol/workflows/workflowDocumentV1');
        const { WorkflowDefinitionV1Schema } = await import('@happier-dev/protocol/workflows/workflowV1');
        const { WorkflowEditorRoute } = await import('./WorkflowEditorRoute');
        const { router } = await import('expo-router');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Account');
        const checkout = { id: 'shop-checkout', machineId: 'repository-machine', rootPath: '/repository' };
        const row = { ...checkout, projectKey: 'shop', serverId: appliedHome.serverId,
            label: null, createdAtMs: 1, lastOpenedAtMs: null };
        const otherRow = { ...row, id: 'other-checkout', rootPath: '/other-repository' };
        const listProjects = (workspaceRefs: (typeof row)[]) => applyProjectAccountRowsFixture(getStorage(), { workspaceRefs });
        listProjects(registered ? [row, otherRow] : [otherRow]);
        const digests = new Map([...files.keys()].map(workflow => [workflow, 'a'.repeat(64)]));
        const receipt = (workflow: string) => ({ workflow, path: workflow.slice('repo:'.length), digest: digests.get(workflow)!, consent: 'review_required' });
        const writes: { workflow: string; expectedHash: string | null }[] = [];
        const machine = { machineId: checkout.machineId, tokenEpoch: 0 };
        const atProject = (target: unknown) => expect(target).toMatchObject({ kind: 'machine', machineId: checkout.machineId, project: { directory: checkout.rootPath } });
        const boundaries = [
            await answerExternalActionAccountForHome(home, appliedHome.serverId, { ...machine, actionId: 'workflow.run.start',
                execute: (raw, { target }) => { atProject(target); return runStart(WorkflowRunStartRequestV1Schema.parse(raw), target.project); } }),
            await answerExternalActionAccountForHome(home, appliedHome.serverId, { ...machine, actionId: 'workflow.definition.list',
                execute: (_input, { target }) => { atProject(target); return { definitions: [], repoWorkflows: [...files].map(([workflow, document]) => ({
                    ...receipt(workflow), status: 'available', title: document.title, purpose: document.definition.purpose })) }; } }),
            await answerExternalActionAccountForHome(home, appliedHome.serverId, { ...machine, actionId: 'workflow.definition.get',
                failure: result => result === null ? { errorCode: 'source_unavailable', error: 'source_unavailable' }
                    : result && typeof result === 'object' && 'reason' in result ? { errorCode: 'target_unavailable', error: 'target_unavailable',
                        details: { code: 'target_unavailable', ...result } } : null,
                execute: async (input, { target }) => {
                    if (unavailable) return unavailable;
                    // The daemon reads files only through a Project.
                    if (target.kind === 'machine' && !target.project?.workspaceRefId) return { reason: 'workspace_unavailable', errorCode: 'workspace_unavailable' };
                    if (target.kind === 'machine' && target.project?.directory === '/other-repository') {
                        const document = repositoryTest('Sibling sign in');
                        return { ...receipt(repositorySignIn), document, yaml: await serializeWorkflowDocumentYamlV1(document) };
                    }
                    atProject(target);
                    const { workflow } = input as { workflow: string };
                    const document = files.get(workflow);
                    if (!document) return null;
                    return { ...receipt(workflow), document, yaml: await serializeWorkflowDocumentYamlV1(document) }; } }),
            await answerExternalActionAccountForHome(home, appliedHome.serverId, { ...machine, actionId: 'workflow.definition.update',
                failure: result => result === null ? { errorCode: 'currentness_conflict', error: 'exists',
                    details: { errorCode: 'expected_file_absent' } } : null,
                execute: async (input, { target }) => {
                    atProject(target);
                    const { workflow, expectedHash, yaml, definition, title } = input as { workflow: string; expectedHash: string | null; yaml?: string; definition?: unknown; title?: string };
                    writes.push({ workflow, expectedHash });
                    if (expectedHash === null && files.has(workflow)) return null;
                    expect(expectedHash).toBe(digests.get(workflow) ?? null);
                    const parsed = yaml === undefined ? undefined : await parseWorkflowDocumentYamlIngressV1(yaml);
                    files.set(workflow, parsed?.ok ? parsed.document
                        : { kind: 'happier.workflow', version: 1, ...(title ? { title } : {}), definition: WorkflowDefinitionV1Schema.parse(definition) });
                    digests.set(workflow, String(writes.length).repeat(64));
                    return receipt(workflow);
                } }),
        ];
        runBoundaries.set(new URL(appliedHome.serverUrl).origin, { ...boundaries[0]!,
            async handle(url, init) {
                for (const boundary of boundaries) { const response = await boundary.handle(url, init); if (response) return response; }
                return null;
            } });
        type Address = Readonly<{ pathname: string; params: Record<string, string> }>;
        let place: Address = { pathname: '/workflows/new', params: {} };
        function EditorAtAddress() {
            const [address, setAddress] = React.useState(place);
            const open = (next: unknown) => {
                place = typeof next === 'string' ? { pathname: next, params: {} } : next as Address;
                setAddress(place);
            };
            vi.mocked(router.push).mockImplementation(open);
            vi.mocked(router.replace).mockImplementation(open);
            routeBoundary.pathname = address.pathname;
            routeBoundary.params = address.params;
            return address.pathname === '/workflows' ? null
                : <AppPaneProvider><WorkflowEditorRoute key={JSON.stringify(address)} /></AppPaneProvider>;
        }
        const project = { serverId: appliedHome.serverId, projectSourceId: checkout.id };
        const openAddress = (address: Address) => {
            place = address;
            return renderScreen(<EditorAtAddress />, { createNodeMock: () => ({
                measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }) });
        };
        return { writes, project, checkout, addProject: () => act(async () => listProjects([row, otherRow])), lifetime, address: () => place, openAddress,
            open: (params: Record<string, string>) => openAddress({ pathname: '/workflows/new', params: { ...project, ...params } }) };
    }
    const repositorySignIn = 'repo:.happier/workflows/sign-in.yaml';
    const appAddress = { name: 'app_url', valueType: 'string' as const, required: true };
    const repositoryTest = (title: string) => ({ kind: 'happier.workflow' as const, version: 1 as const, title,
        definition: { ...savedAgentDefinition(), purpose: 'test' as const, inputs: [appAddress] } });
    // The test can't open its page without it, so its suite has to ask.
    const asksForAddress = { app_url: { kind: 'input', name: 'app_url' } };

    it('reopens the repository file from its library address after losing the editor seed', async () => {
        const { WorkflowRepositorySection, WorkflowRepositoryTarget } = await import('../library/WorkflowRepositorySection');
        const { HostCollection } = await import('@happier-dev/plugin-ui');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { clearTempData } = await import('@/utils/sessions/tempDataStore');
        const { router } = await import('expo-router');
        const files = new Map([[repositorySignIn, repositoryTest('Sign in')]]);
        const { openAddress, checkout, lifetime, address: currentAddress } = await serveSuiteRepository(files);
        const library = await renderScreen(<AppPaneProvider><WorkflowRepositorySection lifetime={lifetime} needle=""
            showRecentRuns={false} onNewWorkflow={() => {}} /></AppPaneProvider>);
        const collection = () => library.findAllByType(HostCollection).find(node => node.props.scroll === 'page')?.props.model;
        await act(async () => library.root.findByType(WorkflowRepositoryTarget).props.onChange({
            machineId: checkout.machineId, directory: checkout.rootPath, workspaceRefId: checkout.id,
        }));
        await waitForHomeGovernance(() => expect(collection()?.sections[0]?.items).toHaveLength(1));
        await act(async () => collection().actions.open(repositorySignIn));
        const address = vi.mocked(router.push).mock.calls.at(-1)?.[0] as unknown as { pathname: string; params: Record<string, string> };
        expect(address).toEqual({ pathname: '/workflows/new', params: {
            serverId: lifetime.scope.serverId, projectSourceId: checkout.id, workflow: repositorySignIn,
        } });
        await library.unmount();

        const first = await openAddress(address);
        await waitForHomeGovernance(() => expect(first.root.findAllByType(WorkflowEditorBody)[0]?.props.draftStore.get().name).toBe('Sign in'));
        await first.unmount();
        clearTempData();

        const reopened = await openAddress(address);
        try {
            await waitForHomeGovernance(() => expect(reopened.root.findAllByType(WorkflowEditorBody)[0]?.props.draftStore.get().name).toBe('Sign in'));
        } finally {
            await reopened.unmount();
        }
        files.delete(repositorySignIn);
        const missing = await openAddress(address);
        try {
            await waitForHomeGovernance(() => expect(missing.findByTestId('workflow-repository-editor:open-collection')).not.toBeNull());
            expect(missing.root.findAllByType(WorkflowEditorBody)).toHaveLength(0);
            await missing.pressByTestIdAsync('workflow-repository-editor:open-collection');
            expect(currentAddress().pathname).toBe('/workflows');
        } finally {
            await missing.unmount();
        }
    });

    it('reopens a Debug file from an unregistered folder after losing the Run context', async () => {
        const { createRepositoryWorkflowEditorRoute } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { clearTempData } = await import('@/utils/sessions/tempDataStore');
        const { openAddress, checkout, lifetime } = await serveSuiteRepository(new Map([[repositorySignIn, repositoryTest('Sign in')]]));
        const address = createRepositoryWorkflowEditorRoute({
            project: { machineId: checkout.machineId, directory: checkout.rootPath }, workflow: repositorySignIn,
            debugRun: { runId: 'run', sourceAttemptId: 'attempt', fromOccurrencePath: { blockId: 'step', scope: [] } },
        }, lifetime);
        clearTempData();
        const screen = await openAddress(address);
        try {
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(WorkflowEditorBody)[0]?.props.draftStore.get().name).toBe('Sign in'));
        } finally {
            await screen.unmount();
        }
    });

    it.each(['a folder link', 'Debug of a Run whose Project was removed'])('offers to add a folder that is not a Project, then opens its file, from %s', async (from) => {
        const { createRepositoryWorkflowEditorRoute } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const { openAddress, checkout, addProject, lifetime, address } = await serveSuiteRepository(new Map([[repositorySignIn, repositoryTest('Sign in')]]), null, false);
        const folder = from === 'a folder link'
            ? { pathname: '/workflows/new', params: { serverId: lifetime.scope.serverId, machineId: checkout.machineId, rootPath: checkout.rootPath, workflow: repositorySignIn } }
            : createRepositoryWorkflowEditorRoute({
                project: { machineId: checkout.machineId, directory: checkout.rootPath, workspaceRefId: 'removed-checkout' }, workflow: repositorySignIn,
                debugRun: { runId: 'run', sourceAttemptId: 'attempt', fromOccurrencePath: { blockId: 'step', scope: [] } },
            }, lifetime);
        const screen = await openAddress(folder);
        const needsProject = 'workflow-repository-editor:needs-project';
        try {
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(SurfaceStateCard).filter(card => card.props.kind !== 'loading')
                .map(({ props }) => ({ title: props.title, action: props.action?.label }))).toEqual([
                { title: 'projects.scripts.editor.target.personalUnavailable', action: 'projects.actions.addProject' }]));
            expect(screen.root.findByProps({ testID: needsProject, kind: 'empty' }).props.reason).toContain(checkout.rootPath);
            await screen.pressByTestIdAsync(`${needsProject}:action`);
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('projects.open.dialog')).not.toBeNull());
            expect(address()).toEqual(folder);
            await addProject();
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(WorkflowEditorBody)[0]?.props.draftStore.get().name).toBe('Sign in'));
            expect(screen.findHostByTestId(needsProject)).toBeNull();
        } finally {
            await screen.unmount();
        }
    });

    it.each([
        ['a missing selection', { reason: 'selection_unavailable' }, 'workflows.problem.preExecution.selectionUnavailable'],
        ['a folder its computer cannot open', { reason: 'workspace_unavailable', errorCode: 'workspace_unavailable' }, 'workflows.problem.workspaceUnavailable'],
    ] as const)('keeps the own sentence of %s in a Project', async (_case, unavailable, sentence) => {
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const { open } = await serveSuiteRepository(new Map([[repositorySignIn, repositoryTest('Sign in')]]), unavailable);
        const screen = await open({ workflow: repositorySignIn });
        try {
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(SurfaceStateCard).filter(card => card.props.kind === 'error')
                .map(card => card.props.reason)).toEqual([sentence]));
            expect(screen.findHostByTestId('workflow-repository-editor:needs-project')).toBeNull();
        } finally {
            await screen.unmount();
        }
    });

    it('creates a suite as a file of the Project its address names and opens that file again', async () => {
        const files = new Map<string, WorkflowDocumentV1>([[repositorySignIn, repositoryTest('Sign in')]]);
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { writes, address, open } = await serveSuiteRepository(files);
        const prefix = 'workflow-repository-editor';
        const screen = await open({ purpose: 'suite' });
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId(`${prefix}-suite`)).not.toBeNull());
            expect(writes).toEqual([]);
            const body = screen.root.findByType(WorkflowEditorBody);
            // "Runs on" is this Project's folder from the start.
            expect(body.props.projectTarget).toMatchObject({ machineId: 'repository-machine', directory: '/repository' });
            await act(async () => body.props.onChange({ ...body.props.draftStore.get(), name: 'Nightly' }));
            await screen.pressByTestIdAsync(`${prefix}-suite-tests-add`);
            await act(async () => { reportPopoverContentLayout(screen, { width: 520, height: 320 }); });
            const choice = `selection-list:test-root:option:${prefix}-suite-tests-add-workflow:${repositorySignIn}`;
            await waitForHomeGovernance(() => expect(screen.findByTestId(choice)).not.toBeNull());
            await screen.pressByTestIdAsync(choice);
            await waitForHomeGovernance(() => expect(body.props.draftStore.get().blocks).toHaveLength(1));
            await screen.pressByTestIdAsync(`${prefix}-save`);
            const created = 'repo:.happier/workflows/nightly.yaml';
            await waitForHomeGovernance(() => expect(address().params).toMatchObject({ projectSourceId: 'shop-checkout', workflow: created }));
            expect(writes).toEqual([{ workflow: created, expectedHash: null }]);
            expect(files.get(created)).toMatchObject({ title: 'Nightly', definition: { purpose: 'suite', inputs: [appAddress],
                blocks: [{ kind: 'workflow', workflowRef: repositorySignIn, name: 'Sign in', input: asksForAddress }] } });
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(WorkflowEditorBody)[0]?.props.draftStore.get().name).toBe('Nightly'));
            expect(screen.findByTestId(`${prefix}-suite`)).not.toBeNull();
        } finally {
            await screen.unmount();
        }
    });

    it.each(['repository', 'account'] as const)('keeps an untried Review test from an ordinary first Save in the %s editor', async place => {
        const { createRepositoryWorkflowEditorRoute } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
        const { storeWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
        const { clearTempData } = await import('@/utils/sessions/tempDataStore');
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const files = new Map<string, WorkflowDocumentV1>();
        const { writes, openAddress, checkout, lifetime, address } = await serveSuiteRepository(files);
        const document = repositoryTest('Untried Review test');
        const reviewTestTrial = { failedCheckBlockIds: [document.definition.blocks[0]!.id], provenDefinition: null };
        const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed({ name: document.title, definition: document.definition, reviewTestTrial }, lifetime);
        const repositoryRoute = createRepositoryWorkflowEditorRoute({ workflow: '',
            project: { workspaceRefId: checkout.id, machineId: checkout.machineId, directory: checkout.rootPath },
            newTest: { path: '.happier/workflows/untried.yaml', document, reviewTestTrial },
        }, lifetime);
        const createAddress = place === 'repository' ? repositoryRoute : { pathname: '/workflows/new',
            params: { id: 'new', serverId: lifetime.scope.serverId, definitionDraftSeedId } };
        const artifacts = home.artifacts(lifetime.scope.serverId);
        const priorArtifactIds = new Set(artifacts.list().map(row => row.id));
        let localDraftKey: string | undefined;
        let screen = await openAddress(createAddress);
        const { Modal } = await import('@/modal');
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
        try {
            const save = place === 'repository' ? 'workflow-repository-editor-save' : 'workflow-editor-save';
            await waitForHomeGovernance(() => expect(screen.findByTestId(save)).not.toBeNull());
            if (place === 'account') {
                const { executeAdmittedDesktopAppWindowAction } = await import('@/sync/ops/actions/defaultActionExecutor');
                const { getMountedWorkflowDraftAddresses } = await import('@/sync/ops/actions/workflowAuthoringAction');
                const { WORKFLOW_AUTHORING_ACTION_ID } = await import('@happier-dev/protocol/actions/workflowAuthoringActionIds');
                const [draft] = getMountedWorkflowDraftAddresses();
                expect(draft).toMatchObject({ scope: lifetime.scope });
                await act(async () => {
                    await expect(executeAdmittedDesktopAppWindowAction(WORKFLOW_AUTHORING_ACTION_ID.draftSave, draft, {
                        surface: 'agent', authority: 'account_automation', serverId: lifetime.scope.serverId,
                    })).resolves.toMatchObject({ ok: false, errorCode: 'workflow_review_test_trial_required',
                        error: 'Try the test first, or ask the person to save it anyway.' });
                });
                expect(confirm).not.toHaveBeenCalled();
                expect(definitionWrites()).toEqual([]);
            }
            await screen.pressByTestIdAsync(save);
            await waitForHomeGovernance(() => expect(confirm).toHaveBeenCalledWith(
                'reviewTests.notTried', 'reviewTests.tryFirst', expect.objectContaining({ confirmText: 'reviewTests.saveAnyway' })));
            expect(writes).toEqual([]);
            expect(definitionWrites()).toEqual([]);
            if (place === 'account') {
                const { WORKFLOW_DEVICE_DRAFT_PREFIX } = await import('./useWorkflowDeviceDraft');
                const storage = getPersistenceStorage();
                localDraftKey = storage.getAllKeys().find(name => name.startsWith(WORKFLOW_DEVICE_DRAFT_PREFIX) && name.includes(definitionDraftSeedId));
                if (!localDraftKey) throw new Error(screen.getTextContent());
                expect(JSON.parse(storage.getString(localDraftKey)!)).toMatchObject({
                    reviewTestCheckBlockIds: reviewTestTrial.failedCheckBlockIds,
                });
                await screen.unmount();
                clearTempData();
                screen = await openAddress(createAddress);
                await waitForHomeGovernance(() => expect(screen.findByTestId(save), screen.getTextContent()).not.toBeNull());
                confirm.mockClear();
                await screen.pressByTestIdAsync(save);
                await waitForHomeGovernance(() => expect(confirm).toHaveBeenCalledOnce());
                expect(definitionWrites()).toEqual([]);
            }

            confirm.mockResolvedValue(true);
            await screen.pressByTestIdAsync(save);
            if (place === 'repository') {
                const reference = 'repo:.happier/workflows/untried.yaml';
                await waitForHomeGovernance(() => expect(address().params.workflow).toBe(reference));
                expect(files.get(reference)?.definition).toEqual(document.definition);
            } else {
                await waitForHomeGovernance(() => expect(definitionWrites(), screen.getTextContent()).toHaveLength(1));
                const published = artifacts.list().filter(row => !priorArtifactIds.has(row.id));
                expect(published).toHaveLength(1);
                const { definition } = await getWorkflowDefinition({ definitionId: published[0]!.id, accountLifetime: lifetime });
                expect(definition).toEqual(document.definition);
            }

            // A second device has the same URL and Account, but neither a handoff nor the first device's draft.
            await screen.unmount();
            clearTempData();
            if (localDraftKey) getPersistenceStorage().delete(localDraftKey);
            screen = await openAddress(createAddress);
            const unavailable = place === 'account' ? 'workflow-editor-draft-unavailable' : 'workflow-detail-unavailable';
            await waitForHomeGovernance(() => expect(screen.findByTestId(unavailable), screen.getTextContent()).not.toBeNull());
            expect(screen.findByTestId(save)).toBeNull();
        } finally {
            confirm.mockRestore();
            await screen.unmount();
        }
    });

    it.each(['repository', 'account'] as const)('saves a Review test normally in the %s editor after proving it in the sheet', async place => {
        const { ReviewTestSheetView } = await import('@/components/reviews/keepTest/ReviewTestSheet');
        const { useReviewTestTrials } = await import('@/components/reviews/keepTest/useReviewTestTrials');
        const { useReviewWorkflowCapture } = await import('@/components/workflows/authoring/useReviewWorkflowCapture');
        const { createPlainArtifactHttpFixture } = await import('@/dev/testkit/harness/artifactStoreBoundary');
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const { router } = await import('expo-router');
        const { Modal } = await import('@/modal');
        const files = new Map<string, WorkflowDocumentV1>();
        const { writes, openAddress, checkout, lifetime } = await serveSuiteRepository(files);
        const report = {
            v: 1, targets: [{ targetId: 'desktop', kind: 'browser' }], recordings: [], notCovered: [],
            scenarios: [{ scenarioId: 'ready', title: 'The page is ready' }],
            steps: [{ scenarioId: 'ready', stepId: 'open', targetId: 'desktop', occurrence: 1, attempt: 1,
                title: 'Open the page', verdict: 'passed', moments: [], actions: [{ requestId: 'open',
                    actionId: 'browser.automation.navigate', status: 'succeeded', input: {
                        v: 1, automationRequestId: 'open', browserSessionId: 'session', viewId: 'view', navigationGeneration: 1,
                        requestedBy: 'agent', requesterRef: { kind: 'session', id: 'tester' }, actionKind: 'navigate',
                        timeoutMs: 1000, payload: { url: 'https://workflow.example/app' },
                    } }, { requestId: 'ready', actionId: 'browser.automation.check', status: 'succeeded', input: {
                        v: 1, automationRequestId: 'ready', browserSessionId: 'session', viewId: 'view', navigationGeneration: 1,
                        requestedBy: 'agent', requesterRef: { kind: 'session', id: 'tester' }, actionKind: 'check',
                        timeoutMs: 1000, payload: { locator: 'text=Ready', expect: { kind: 'visible' } },
                    } }],
            }],
        } as const satisfies import('@happier-dev/protocol/reviews/reviewTryItV1').ReviewTryItReportV1;
        runStart.mockImplementation(async request => ({ admission: 'created', run: createWorkflowRunSummaryFixture({
            id: request.runId, origin: { kind: 'direct' }, state: 'succeeded', revision: 1, workflowCustodyState: 'settled',
        }) }));
        home.answer(lifetime.scope.serverId, storageRoute, { select: raw => {
            const { operation, runId } = raw as { operation: string; runId: string };
            if (operation === 'invocations.list') return { body: { invocations: [], nextCursor: null, parentRevision: 1,
                progressEnvelopesByInvocationId: {}, keyCensus: runKeyCensus(runId) } };
            if (operation === 'run-key.census') return { body: runKeyCensus(runId) };
            throw new Error(`Unexpected trial storage request: ${operation}`);
        } });
        const sheetOnly = async (): Promise<never> => { throw new Error('The sheet must hand off before saving'); };
        const artifacts = home.artifacts(lifetime.scope.serverId);
        const { accountId } = lifetime.scope;
        artifacts.replaceStoredRow(createPlainArtifactHttpFixture({
            id: 'review', sourceServerId: lifetime.scope.serverId, title: 'The page is ready', isDecrypted: true,
            header: { kind: 'review.v1', v: 1, reviewId: 'review', title: 'The page is ready' },
            body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2,
                reviewerIds: ['qa'], runs: [], reviewerOutcomes: [{ reviewerId: 'qa', outcome: 'completed', tryIt: report }] }] }),
            ownerAccountId: accountId, access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        }, accountId));
        const priorArtifactIds = new Set(artifacts.list().map(row => row.id));
        function MountedSheet() {
            const capture = useReviewWorkflowCapture(lifetime.scope.serverId);
            return <ReviewTestSheetView reviewId="review" roundOrdinal={1} onlyKey="ready"
                testers={[{ rowId: 'qa', name: 'QA', agentId: 'claude', model: null, finishedAt: 1, report }]}
                checkout={{ machineId: checkout.machineId, directory: checkout.rootPath }} lifetime={lifetime} onClose={() => {}}
                client={{ capture, useTrials: useReviewTestTrials, allocate: sheetOnly, read: sheetOnly, save: sheetOnly, link: sheetOnly }} />;
        }
        const sheet = await renderScreen(<MountedSheet />, {});
        const { resolveHref } = await import('expo-router/build/link/href');
        let address: Parameters<typeof openAddress>[0];
        try {
            await waitForHomeGovernance(() => expect(sheet.findByTestId('review-test:try'), sheet.getTextContent()).not.toBeNull());
            await sheet.pressByTestIdAsync('review-test:try');
            await waitForHomeGovernance(() => expect(sheet.findByTestId('review-test:save'), sheet.getTextContent()).not.toBeNull());
            expect(startRequests()).toHaveLength(1);
            expect(writes).toEqual([]);
            if (place === 'account') await sheet.pressByTestIdAsync('review-test:place:account');
            vi.mocked(router.push).mockClear();
            await sheet.pressByTestIdAsync('review-test:edit:ready');
            expect(router.push).toHaveBeenCalledOnce();
            const href = resolveHref(vi.mocked(router.push).mock.calls[0]![0]);
            const url = new URL(href, 'https://workflow.example');
            address = { pathname: url.pathname, params: Object.fromEntries(url.searchParams) };
        } finally {
            await sheet.unmount();
        }
        const editor = await openAddress(address);
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
        try {
            const save = place === 'repository' ? 'workflow-repository-editor-save' : 'workflow-editor-save';
            await waitForHomeGovernance(() => expect(editor.findByTestId(save), editor.getTextContent()).not.toBeNull());
            await editor.pressByTestIdAsync(save);
            await waitForHomeGovernance(() => {
                expect(confirm, editor.getTextContent()).not.toHaveBeenCalled();
                expect(place === 'repository' ? writes : definitionWrites(), editor.getTextContent()).toHaveLength(1);
            });
            const source = startRequests()[0]!.source;
            if (source.kind !== 'inline') throw new Error('Expected the tried definition');
            const { normalizeWorkflowIngress } = await import('@happier-dev/protocol/workflows/workflowValidationV1');
            const normalized = normalizeWorkflowIngress(source.definition);
            if (normalized.kind !== 'parsed') throw new Error('Expected a valid tried definition');
            const expected = { ...normalized.definition, savedFrom: expect.objectContaining({ reviewId: 'review' }) };
            if (place === 'repository') {
                expect(writes[0]!.expectedHash).toBeNull();
                expect(files.get(writes[0]!.workflow)?.definition).toEqual(expected);
            } else {
                expect(writes).toEqual([]);
                const published = artifacts.list().filter(row => !priorArtifactIds.has(row.id));
                expect(published).toHaveLength(1);
                const { definition } = await getWorkflowDefinition({ definitionId: published[0]!.id, accountLifetime: lifetime });
                expect(definition).toEqual(expected);
            }
        } finally {
            confirm.mockRestore();
            await editor.unmount();
        }
    });

    it.each([true, false])('creates only the explicitly chosen test file (available: %s)', async free => {
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const { createRepositoryWorkflowEditorRoute } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const files = new Map<string, WorkflowDocumentV1>([[free ? repositorySignIn : 'repo:.happier/workflows/kept.yaml', repositoryTest('Sign in')]]);
        const { writes, address, openAddress, checkout, lifetime } = await serveSuiteRepository(files);
        const prefix = 'workflow-repository-editor';
        const screen = await openAddress(createRepositoryWorkflowEditorRoute({ workflow: '',
            project: { workspaceRefId: checkout.id, machineId: checkout.machineId, directory: checkout.rootPath },
            newTest: { path: '.happier/workflows/kept.yaml', document: repositoryTest('Renaming keeps the results') } }, lifetime));
        try {
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(WorkflowEditorBody)).toHaveLength(1));
            expect(screen.root.findByType(WorkflowEditorBody).props.draftStore.get()).toMatchObject({ name: 'Renaming keeps the results', purpose: 'test' });
            expect(writes).toEqual([]);
            await screen.pressByTestIdAsync(`${prefix}-save`);
            const kept = 'repo:.happier/workflows/kept.yaml';
            await waitForHomeGovernance(() => expect(writes).toEqual([{ workflow: kept, expectedHash: null }]));
            if (free) {
                await waitForHomeGovernance(() => expect(address().params).toMatchObject({ projectSourceId: 'shop-checkout', workflow: kept }));
                expect(files.get(kept)).toMatchObject({ title: 'Renaming keeps the results', definition: { purpose: 'test', inputs: [appAddress] } });
            } else {
                await waitForHomeGovernance(() => expect(screen.root.findAllByType(SurfaceStateCard)
                    .some(card => card.props.title === 'reviewTests.nameTaken')).toBe(true));
                expect(files.get(kept)?.title).toBe('Sign in');
                expect(files.size).toBe(1);
                expect(screen.root.findByType(WorkflowEditorBody).props.draftStore.get().name).toBe('Renaming keeps the results');
                await act(async () => screen.changeTextByTestId(`${prefix}-name`, 'Renamed after collision'));
                await screen.pressByTestIdAsync(`${prefix}-save`);
                const renamed = 'repo:.happier/workflows/renamed-after-collision.yaml';
                await waitForHomeGovernance(() => expect(address().params).toMatchObject({ projectSourceId: 'shop-checkout', workflow: renamed }));
                expect(writes).toEqual([{ workflow: kept, expectedHash: null }, { workflow: renamed, expectedHash: null }]);
                expect(files.get(renamed)).toMatchObject({ title: 'Renamed after collision', definition: { purpose: 'test', inputs: [appAddress] } });
                expect(files.get(kept)).toEqual(repositoryTest('Sign in'));
            }
        } finally {
            await screen.unmount();
        }
    });

    it('adds a test file to a suite of the same Project, then to a new one', async () => {
        const { WorkflowDefinitionV1Schema } = await import('@happier-dev/protocol/workflows/workflowV1');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const shop = 'repo:.happier/workflows/shop.yaml';
        const files = new Map<string, WorkflowDocumentV1>([[repositorySignIn, repositoryTest('Sign in')], [shop, { kind: 'happier.workflow', version: 1, title: 'Shop',
            definition: WorkflowDefinitionV1Schema.parse({ version: 1, purpose: 'suite', defaults: {}, blocks: [
                { kind: 'workflow', id: 'orders', name: 'Orders', workflowRef: 'repo:.happier/workflows/orders.yaml', input: {} }] }) }],
        ]);
        const { writes, address, open } = await serveSuiteRepository(files);
        const prefix = 'workflow-repository-editor';
        const added = { kind: 'workflow', workflowRef: repositorySignIn, name: 'Sign in', input: asksForAddress };
        for (const target of [shop, 'new']) {
            const screen = await open({ workflow: repositorySignIn });
            try {
                await waitForHomeGovernance(() => expect(screen.root.findAllByType(WorkflowEditorBody)).toHaveLength(1));
                const entry = screen.root.findByType(WorkflowEditorBody).props.menuActions?.find((action: { id: string }) => action.id === 'add-to-suite');
                await act(async () => { await entry!.onSelect(); });
                await waitForHomeGovernance(() => expect(screen.findByTestId(`workflow-add-to-suite:${target}`)).not.toBeNull());
                await screen.pressByTestIdAsync(`workflow-add-to-suite:${target}`);
                await waitForHomeGovernance(() => expect(screen.findByTestId(`${prefix}-suite`)).not.toBeNull());
                if (target === 'new') {
                    const body = screen.root.findByType(WorkflowEditorBody);
                    await act(async () => body.props.onChange({ ...body.props.draftStore.get(), name: 'Nightly' }));
                    await screen.pressByTestIdAsync(`${prefix}-save`);
                    await waitForHomeGovernance(() => expect(address().params.workflow).toBe('repo:.happier/workflows/nightly.yaml'));
                }
            } finally {
                await screen.unmount();
            }
        }
        expect(files.get(shop)?.definition).toMatchObject({ purpose: 'suite', inputs: [appAddress], blocks: [{ id: 'orders' }, added] });
        expect(files.get('repo:.happier/workflows/nightly.yaml')).toMatchObject({ title: 'Nightly', definition: { purpose: 'suite', inputs: [appAddress], blocks: [added] } });
        expect(writes.map(write => write.expectedHash)).toEqual(['a'.repeat(64), null]);
    });

    it.each(['save and undo', 'paste a read-only document'] as const)('repository Canvas can %s', async scenario => {
        viewport.width = 1440;
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { storeRepositoryWorkflowTargetSeed } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
        const { WorkflowRepositoryEditorRoute } = await import('./WorkflowRepositoryEditor');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { useEntityDragDropRuntime } = await import('@/components/ui/treeDragDrop');
        const { serializeWorkflowDocumentYamlV1 } = await import('@happier-dev/protocol/workflows/workflowDocumentV1');
        const { WorkflowDefinitionV1Schema } = await import('@happier-dev/protocol/workflows/workflowV1');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Account');
        const path = '.happier/workflows/move.yaml';
        const workflow = `repo:${path}`;
        const project = { machineId: 'repository-machine', directory: '/repository' };
        const definition = savedAgentDefinition();
        const step = definition.blocks[0]!;
        let document: import('@happier-dev/protocol/workflows/workflowDocumentV1').WorkflowDocumentV1 = {
            kind: 'happier.workflow', version: 1, title: 'Repository move',
            definition: { ...definition, blocks: [{ ...step, id: 'first' }, { ...step, id: 'second' }] },
        };
        let digest = 'a'.repeat(64);
        let readOnly = false;
        const writes: unknown[] = [];
        const readBoundary = await answerExternalActionAccountForHome(home, appliedHome.serverId, {
            machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.get',
            execute: async () => ({ workflow, path, digest, consent: 'review_required', document,
                yaml: await serializeWorkflowDocumentYamlV1(document), ...(readOnly ? { editability: { kind: 'read_only',
                    issue: { severity: 'error', code: 'legacy_run_when_requires_manual_migration', path: 'blocks.0', blockId: 'first', message: 'Legacy step' },
                } } : {}) }),
        });
        const writeBoundary = await answerExternalActionAccountForHome(home, appliedHome.serverId, {
            machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.update',
            execute: input => {
                writes.push(input);
                const next = WorkflowDefinitionV1Schema.parse((input as { definition: unknown }).definition);
                document = { ...document, definition: next };
                digest = 'b'.repeat(64);
                return { workflow, path, digest, consent: 'review_required' };
            },
        });
        runBoundaries.set(new URL(appliedHome.serverUrl).origin, { ...readBoundary,
            async handle(url, init) { return await readBoundary.handle(url, init) ?? writeBoundary.handle(url, init); } });
        const prefix = 'workflow-repository-editor';
        const debugRun = { runId: 'repository-debug-run', sourceAttemptId: 'repository-debug-attempt',
            fromOccurrencePath: { blockId: 'first', scope: [] }, stepLabel: 'First step' };
        const open = async (debug = false) => {
            const screen = await renderScreen(<AppPaneProvider>
                <WorkflowRepositoryEditorRoute seedId={storeRepositoryWorkflowTargetSeed({ workflow, project, ...(debug ? { debugRun } : {}) }, lifetime)} lifetime={lifetime} />
            </AppPaneProvider>, {
                createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
            });
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(WorkflowEditorBody)).toHaveLength(1));
            if (debug) {
                await waitForHomeGovernance(() => expect(screen.findByTestId(`${prefix}-step-io-close`)).not.toBeNull());
                await screen.pressByTestIdAsync(`${prefix}-step-io-close`);
            }
            await screen.pressByTestIdAsync(`${prefix}-view:flow`);
            return screen;
        };
        const runtime = useEntityDragDropRuntime();
        const source = 'repository-test-pointer';
        // The renderer has no pointer geometry. Carry the grip's item through the real Canvas destination.
        const unregister = runtime.registerSource({
            id: source, scope: lifetime.scope, isCurrent: () => true,
            getItem: () => ({ kind: 'workflow-block', scope: lifetime.scope, draftId: workflow, blockId: 'first' }),
        });
        const slot = () => runtime.getDestinations(source).find(destination =>
            destination.targetId.startsWith(`${prefix}-flow-slot-root-2:`));
        const ids = (screen: Awaited<ReturnType<typeof open>>) => screen.root.findByType(WorkflowEditorBody)
            .props.draftStore.get().blocks.map((block: { id: string }) => block.id);
        try {
            const screen = await open(scenario === 'save and undo');
            try {
                expect(ids(screen)).toEqual(['first', 'second']);
                expect(screen.findByTestId(`${prefix}-flow-grip-first`)).not.toBeNull();
                const target = slot();
                expect(target?.admission.status).toBe('allowed');
                await act(async () => expect(await runtime.perform(source, target!.targetId)).toEqual({ status: 'applied' }));
                expect(ids(screen)).toEqual(['second', 'first']);
                await screen.pressByTestIdAsync(`${prefix}-undo`);
                expect(ids(screen)).toEqual(['first', 'second']);
                await screen.pressByTestIdAsync(`${prefix}-redo`);
                expect(ids(screen)).toEqual(['second', 'first']);
                await screen.pressByTestIdAsync(`${prefix}-menu.trigger`);
                await act(async () => { reportPopoverContentLayout(screen, { width: 300, height: 320 }); });
                await vi.waitFor(() => expect(screen.findByTestId(`${prefix}-menu-copy-yaml`)).not.toBeNull());
                expect(screen.findByTestId(`${prefix}-menu-copy-json`)).not.toBeNull();
                expect(screen.findByTestId(`${prefix}-menu-paste`)).not.toBeNull();
                if (scenario === 'paste a read-only document') {
                    const { setStringAsync } = await import('expo-clipboard');
                    const { Modal } = await import('@/modal');
                    const { t } = await import('@/text');
                    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
                    try {
                        await setStringAsync(JSON.stringify({ kind: 'happier.workflow', version: 1, title: 'Old checks', definition: {
                            version: 1, defaults: {}, blocks: [
                                { kind: 'wait', id: 'check', document: { text: 'Check', references: [], attachments: [] }, result: { kind: 'text' } },
                                { kind: 'wait', id: 'cleanup', document: { text: 'Clean up', references: [], attachments: [] }, runWhen: 'always' },
                            ], observationFingerprint: { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: [] },
                        } }));
                        await screen.pressByTestIdAsync(`${prefix}-menu-paste`);
                        await waitForHomeGovernance(() => expect(alert).toHaveBeenCalledWith(
                            expect.any(String), t('workflows.issue.legacy_run_when_requires_manual_migration')));
                        expect(ids(screen)).toEqual(['second', 'first']);
                    } finally {
                        alert.mockRestore();
                    }
                    return;
                }
                await screen.pressByTestIdAsync(`${prefix}-menu.trigger`);
                const compareAction = screen.root.findByType(WorkflowEditorBody).props.menuActions?.find(action => action.id === 'compareFile');
                if (!compareAction) throw new Error('Expected the compare action');
                expect(compareAction.disabled).toBe(false);
                await act(async () => compareAction.onSelect());
                await waitForHomeGovernance(() => expect(screen.findByTestId(`${prefix}-comparison-sheet`)).not.toBeNull());
                await screen.pressByTestIdAsync('modal-card-close');
                await screen.pressByTestIdAsync(`${prefix}-save`);
                await waitForHomeGovernance(() => expect(writes).toMatchObject([{ workflow, expectedHash: 'a'.repeat(64),
                    definition: { blocks: [{ id: 'second' }, { id: 'first' }] } }]));
                const body = () => screen.root.findByType(WorkflowEditorBody);
                await waitForHomeGovernance(() => expect(body().props.saveStatus?.kind).toBe('saved'));
                expect(screen.findByTestId(`${prefix}-step-io-close`)).toBeNull();
                expect(screen.findByTestId(`${prefix}-flow-grip-first`)).not.toBeNull();
                await screen.pressByTestIdAsync(`${prefix}-undo`);
                expect(ids(screen)).toEqual(['first', 'second']);
                expect(body().props.saveStatus?.kind).toBe('unsaved');
                await screen.pressByTestIdAsync(`${prefix}-redo`);
                expect(ids(screen)).toEqual(['second', 'first']);
                expect(body().props.saveStatus?.kind).toBe('saved');
            } finally {
                await screen.unmount();
            }
            const reopened = await open();
            try { expect(ids(reopened)).toEqual(['second', 'first']); }
            finally { await reopened.unmount(); }
            readOnly = true;
            const locked = await open();
            try {
                expect(ids(locked)).toEqual(['second', 'first']);
                expect(locked.findByTestId(`${prefix}-flow-grip-first`)).toBeNull();
                expect(runtime.getDestinations(source).filter(destination =>
                    destination.targetId.startsWith(`${prefix}-flow-slot-`))).toHaveLength(0);
            } finally {
                await locked.unmount();
            }
        } finally {
            unregister();
        }
    });

    it('schedules a repository Workflow in its checkout, says why a changed file did not start and takes the yes there', async () => {
        viewport.width = 1440;
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { storeRepositoryWorkflowTargetSeed } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
        const { WorkflowRepositoryEditorRoute } = await import('./WorkflowRepositoryEditor');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { AutomationSchedulePreviewRequestSchema } = await import('@happier-dev/protocol/automations/automationSchedule');
        const { createPlainMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { t } = await import('@/text');
        const serverId = appliedHome.serverId;
        const features = createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true } } });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        home.answer(serverId, '/v1/features', { body: features });
        home.answer(serverId, '/v1/features/authenticated', { body: features });
        home.answer(serverId, 'POST /v1/machines/read-batch', { body: { results: [{ machineId: 'machine-1', status: 'found',
            machine: createPlainMachineRowFixture({ id: 'machine-1', accountId: 'account-a' }) }] } });
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Account');
        const { applyProjectAccountRowsFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const { PROJECT_TRUST_ROUTE_V1 } = await import('@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1');
        const { Modal } = await import('@/modal');
        const path = '.happier/workflows/nightly.yaml';
        const workflow = `repo:${path}`;
        const project = { machineId: 'machine-1', directory: '/repository', workspaceRefId: 'this-checkout' };
        const yaml = 'version: 1\n';
        const digest = 'a'.repeat(64);
        let consent: 'trusted' | 'changed_since_approved' = 'trusted';
        // Another file this one calls, once `calls` is set.
        const calledPath = '.happier/workflows/called.yaml';
        const calledDigest = 'c'.repeat(64);
        let calls = false;
        let calledConsent: 'trusted' | 'changed_since_approved' = 'trusted';
        let calledReadFails = false;
        const read = await answerExternalActionAccountForHome(home, serverId, {
            machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.get',
            execute: input => calledReadFails && (input as { workflow: string }).workflow !== workflow
                ? { ok: false, errorCode: 'daemon_busy', error: 'busy' }
                : (input as { workflow: string }).workflow === workflow ? { workflow, path, digest, consent, yaml,
                document: { kind: 'happier.workflow', version: 1, definition: calls ? { ...savedAgentDefinition(),
                    blocks: [{ kind: 'workflow', id: 'called', workflowRef: `repo:${calledPath}`, input: {} }] } : savedAgentDefinition() } }
                : { workflow: `repo:${calledPath}`, path: calledPath, digest: calledDigest, consent: calledConsent, yaml: '# called\n',
                    document: { kind: 'happier.workflow', version: 1, definition: savedAgentDefinition() } },
        });
        const updates: unknown[] = [];
        let writeRefusesConsent = false;
        const write = await answerExternalActionAccountForHome(home, serverId, {
            machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.update',
            execute: input => {
                updates.push(input);
                if (writeRefusesConsent) return { workflow, path, digest, consent: 'review_required' };
                if ((input as { workflow: string }).workflow !== workflow) {
                    calledConsent = 'trusted';
                    return { workflow: `repo:${calledPath}`, path: calledPath, digest: calledDigest, consent: calledConsent };
                }
                consent = 'trusted';
                return { workflow, path, digest, consent };
            },
        });
        runBoundaries.set(new URL(appliedHome.serverUrl).origin, { ...read,
            async handle(url, init) { return await read.handle(url, init) ?? write.handle(url, init); } });
        const automationHome = createWorkflowAutomationHttpBoundary();
        const answer = async (input: unknown, request: Readonly<{ url: string; init?: RequestInit }>) => {
            if (AutomationSchedulePreviewRequestSchema.safeParse(input).success) {
                return { body: { status: 'ready', nextRunAt: Date.now() + 60_000 } };
            }
            const response = await automationHome.handle(new URL(request.url), request.init);
            if (!response) throw new Error('Expected the Home Automation persistence boundary');
            return { status: response.status, body: await response.json() as unknown };
        };
        for (const endpoint of ['POST /v3/automations', 'POST /v3/automations/query', 'GET /v3/automations']) {
            home.answer(serverId, endpoint, { select: answer });
        }
        const prefix = 'workflow-repository-editor';
        const open = async (target: typeof project) => {
            const screen = await renderScreen(<AppPaneProvider>
                <WorkflowRepositoryEditorRoute lifetime={lifetime}
                    seedId={storeRepositoryWorkflowTargetSeed({ workflow, project: target }, lifetime)} />
            </AppPaneProvider>);
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(WorkflowEditorBody)).toHaveLength(1));
            await waitForHomeGovernance(() => expect(screen.findByTestId(`${prefix}-triggers-add`)).not.toBeNull());
            return screen;
        };
        const schedules = (screen: Awaited<ReturnType<typeof open>>) => screen.root.findAllByType(WorkflowTriggerSection)
            .find(node => node.props.presentation !== 'sentence')!.props.set?.triggers ?? [];

        const screen = await open(project);
        try {
            // Only a schedule and a pull request start a file, so nothing else is offered.
            const pullRequestStart = 'event:happier.scm.forge.github/automation/pull-request-lifecycle-v1';
            await screen.pressByTestIdAsync(`${prefix}-triggers-add`);
            await waitForHomeGovernance(() => expect(screen.findHostByTestId(`${prefix}-triggers-add:schedule`)).not.toBeNull());
            const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
            expect(screen.root.findAllByType(DropdownMenu).find(node => node.props.testID === `${prefix}-triggers-add-menu`)!.props.items
                .map((item: { id: string }) => item.id)).toEqual(['schedule', pullRequestStart]);
            await screen.pressByTestIdAsync(`${prefix}-triggers-add:schedule`);
            await waitForHomeGovernance(() => expect(screen.root.findByType(WorkflowEditorBody).props.saveStatus?.kind).toBe('unsaved'));
            await screen.pressByTestIdAsync(`${prefix}-save`);
            await waitForHomeGovernance(() => expect(automationHome.creates).toHaveLength(1));
            // The file itself did not change, so only its schedule is written.
            expect(updates).toEqual([]);
            expect(automationHome.creates[0]).toMatchObject({ assignments: [{ machineId: 'machine-1' }],
                triggers: [{ trigger: { kind: 'schedule', enabled: true } }] });
            expect(JSON.stringify(automationHome.creates[0]!.executionRecipe)).toContain('this-checkout');
            await waitForHomeGovernance(() => expect(screen.root.findByType(WorkflowEditorBody).props.saveStatus?.kind).toBe('saved'));
            expect(screen.findByTestId(`${prefix}-schedule-consent`)).toBeNull();

            // The approval is taken back from the page's menu; the page itself only says that the file is approved.
            const withdraw = () => screen.root.findAllByType(DropdownMenu).map(node => node.props)
                .find(menu => menu.items.some((item: { id: string }) => item.id === 'withdraw-approval'));
            applyProjectAccountRowsFixture(getStorage(), { workspaceRefs: [{ id: project.workspaceRefId, projectKey: 'shop', serverId,
                machineId: project.machineId, rootPath: project.directory, label: null, createdAtMs: 1, lastOpenedAtMs: null }] });
            const approved = { serverId, projectId: 'shop' };
            home.answer(serverId, `${PROJECT_TRUST_ROUTE_V1}/list?purpose=all`, { body: { rows: [{ purpose: 'workflows', project: approved, revision: 2,
                content: { t: 'plain', v: { purpose: 'workflows', project: approved, digestsByPath: { [path]: digest } } } }] } });
            home.answer(serverId, `${PROJECT_TRUST_ROUTE_V1}/read`, { body: { status: 'absent' } });
            home.answer(serverId, `${PROJECT_TRUST_ROUTE_V1}/mutate`, { body: { status: 'updated', revision: 3, cursor: 1 } });
            const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValueOnce(false).mockResolvedValue(true);
            try {
                await act(async () => withdraw()!.onSelect('withdraw-approval'));
                expect(home.requestsFor(`${PROJECT_TRUST_ROUTE_V1}/mutate`)).toEqual([]);
                await act(async () => withdraw()!.onSelect('withdraw-approval'));
                await waitForHomeGovernance(() => expect(screen.findByTestId(`${prefix}-schedule-consent-review`)).not.toBeNull());
                expect(home.requestsFor(`${PROJECT_TRUST_ROUTE_V1}/mutate`)).toHaveLength(1);
                expect(confirm).toHaveBeenCalledTimes(2);
                expect(confirm.mock.calls[1]?.[1]).toBe(t('workflows.destination.repository.withdrawApprovalMessage'));
                expect(withdraw()).toBeUndefined();
            } finally { confirm.mockRestore(); }
        } finally {
            await screen.unmount();
        }

        // The same file in another checkout has its own schedules.
        const elsewhere = await open({ ...project, directory: '/other-checkout', workspaceRefId: 'other-checkout' });
        try { expect(schedules(elsewhere)).toHaveLength(0); }
        finally { await elsewhere.unmount(); }

        consent = 'changed_since_approved';
        writeRefusesConsent = true;
        const { useRepositoryWorkflowApproval } = await import('../triggers/useRepositoryWorkflowApproval');
        function ApprovalWithoutEditor() {
            const { approval, review } = useRepositoryWorkflowApproval({ project, workflow, triggers: null, accountLifetime: lifetime });
            return <Pressable testID="review-repository-file" onPress={review}>
                {approval?.state === 'waiting' && approval.files[0]?.consent === 'review_required'
                    ? <View testID="repository-file-still-waiting" /> : null}
            </Pressable>;
        }
        const probe = await renderScreen(<ApprovalWithoutEditor />);
        try {
            await probe.pressByTestIdAsync('review-repository-file');
            await waitForHomeGovernance(() => expect(probe.findByTestId('repository-workflow-review-approve')).not.toBeNull());
            await probe.pressByTestIdAsync('repository-workflow-review-approve');
            await waitForHomeGovernance(() => expect(updates).toEqual([{ workflow, expectedHash: digest, yaml }]));
            await waitForHomeGovernance(() => expect(probe.findByTestId('repository-file-still-waiting')).not.toBeNull());
        } finally {
            await probe.unmount();
            updates.length = 0;
            writeRefusesConsent = false;
        }

        const automation = [...automationHome.rows.values()][0]!;
        const missedAt = '2026-01-02T02:00:00.000Z';
        const refused = createWorkflowRunSummaryFixture({ state: 'failed', errorCode: 'approval_required', createdAt: missedAt,
            origin: { kind: 'automation', automationId: automation.id } });
        home.answer(serverId, storageRoute, { body: { runs: [refused], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} } });
        const changed = await open(project);
        try {
            await waitForHomeGovernance(() => expect(schedules(changed)).toHaveLength(1));
            await waitForHomeGovernance(() => expect(changed.getTextContent()).toContain(t('workflows.destination.repository.scheduleDidNotStart', { time: '' })));
            await changed.pressByTestIdAsync(`${prefix}-schedule-consent-review`);
            await waitForHomeGovernance(() => expect(changed.findByTestId('repository-workflow-review-approve')).not.toBeNull());
            await changed.pressByTestIdAsync('repository-workflow-review-approve');
            // The yes is for exactly the file shown, and starts nothing.
            await waitForHomeGovernance(() => expect(updates).toEqual([{ workflow, expectedHash: digest, yaml }]));
            await waitForHomeGovernance(() => expect(changed.findByTestId(`${prefix}-schedule-consent`)).toBeNull());
            expect(startRequests()).toEqual([]);
        } finally {
            await changed.unmount();
        }

        // The open file is still approved, but one it calls changed: the notice names that one and takes the yes for it.
        calls = true;
        calledConsent = 'changed_since_approved';
        updates.splice(0);
        const called = await open(project);
        try {
            await waitForHomeGovernance(() => expect(called.getTextContent())
                .toContain(t('workflows.destination.repository.waitingChanged', { file: 'called.yaml' })));
            // One truth: the page doesn't call it approved, and the file that waits is read, not missing.
            expect(called.getTextContent()).toContain(t('workflows.destination.repository.changed_since_approved'));
            expect(called.root.findAll(node => node.props.title === t('workflows.destination.repository.trusted'))).toHaveLength(0);
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
            expect(called.findByTestId(`${prefix}-trigger-query-estimate-child-error`)).toBeNull();
            expect(called.findByTestId(`${prefix}-flow-child-error`)).toBeNull();
            await called.pressByTestIdAsync(`${prefix}-schedule-consent-review`);
            await waitForHomeGovernance(() => expect(called.findByTestId('repository-workflow-review-approve')).not.toBeNull());
            const { RepositoryWorkflowFileReview } = await import('../presentation/RepositoryWorkflowFileReview');
            expect(called.root.findByType(RepositoryWorkflowFileReview).props.files.map((file: { path: string }) => file.path)).toEqual([calledPath]);
            await called.pressByTestIdAsync('repository-workflow-review-approve');
            await waitForHomeGovernance(() => expect(updates).toEqual([{ workflow: `repo:${calledPath}`, expectedHash: calledDigest, yaml: '# called\n' }]));
            await waitForHomeGovernance(() => expect(called.findByTestId(`${prefix}-schedule-consent`)).toBeNull());
            await waitForHomeGovernance(() => expect(called.root.findAll(node => node.props.title === t('workflows.destination.repository.trusted')).length).toBeGreaterThan(0));
        } finally {
            await called.unmount();
        }

        // A read that got no answer says so once, and says nothing about a deleted file.
        calledReadFails = true;
        const unread = await open(project);
        try {
            const notRead = t('workflows.destination.repository.fileNotRead', { file: 'called.yaml' });
            await waitForHomeGovernance(() => expect(unread.getTextContent()).toContain(notRead));
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
            expect(unread.findByTestId(`${prefix}-flow-child-error`)).toBeNull();
            expect(unread.findByTestId(`${prefix}-trigger-query-estimate-child-error`)).toBeNull();
        } finally {
            await unread.unmount();
        }
    });

    it.each([
        { name: 'whose step was removed', scope: [], notice: 'debug-removed', title: 'workflows.editor.removedBlock', reason: undefined },
        { name: 'for a step inside a child Workflow', scope: [{ kind: 'workflow' as const, blockId: 'analyze' }], notice: 'debug-child-step',
            title: 'workflows.run.failedStepOnlySentence', reason: undefined },
        { name: 'whose step that called the child Workflow was removed', scope: [{ kind: 'workflow' as const, blockId: 'child' }], notice: 'debug-removed',
            title: 'workflows.run.failedStepOnlySentence', reason: 'workflows.editor.removedBlock' },
    ])('names the step when Debug opens a repository Workflow $name at 390 px', async ({ scope, notice, title, reason }) => {
        viewport.width = 390;
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { storeRepositoryWorkflowTargetSeed } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
        const { WorkflowRepositoryEditorRoute } = await import('./WorkflowRepositoryEditor');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Account');
        const project = { machineId: 'machine-1', directory: '/repo' };
        const path = '.happier/workflows/debug.yaml';
        const workflow = `repo:${path}`;
        const document = { kind: 'happier.workflow', version: 1, definition: createWorkflowDefinitionFixture() };
        const read = await answerExternalActionAccountForHome(home, appliedHome.serverId, {
            machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.get',
            execute: () => ({ workflow, path, digest: 'a'.repeat(64), consent: 'trusted', document, yaml: 'kind: happier.workflow' }),
        });
        runBoundaries.set(new URL(appliedHome.serverUrl).origin, read);
        const debugRun = { runId: 'original-run', sourceAttemptId: 'failed-attempt',
            fromOccurrencePath: { blockId: 'deleted-step', scope }, stepLabel: 'Original step title' };
        const screen = await renderScreen(<AppPaneProvider>
            <WorkflowRepositoryEditorRoute seedId={storeRepositoryWorkflowTargetSeed({ workflow, project, debugRun }, lifetime)} lifetime={lifetime} />
        </AppPaneProvider>);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId(`workflow-repository-editor-${notice}`)).not.toBeNull());
            const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
            expect(screen.root.findAllByType(SurfaceStateCard).find(card => card.props.testID === `workflow-repository-editor-${notice}`)?.props)
                .toMatchObject({ title, ...(reason === undefined ? {} : { reason }) });
            expect(screen.findByTestId('workflow-repository-editor-step-io-close')).toBeNull();
        } finally {
            await screen.unmount();
        }
    });

    it('shows the chosen repository Debug iteration in Output', async () => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { withPopoverWebGlobals } = await import('@/dev/testkit/harness/popoverHarness');
        const { storeRepositoryWorkflowTargetSeed } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
        const { WorkflowRepositoryEditorRoute } = await import('./WorkflowRepositoryEditor');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Account');
        const project = { machineId: 'machine-1', directory: '/repo' };
        const path = '.happier/workflows/debug.yaml';
        const workflow = `repo:${path}`;
        const definition = createWorkflowDefinitionFixture({ blocks: [
            { kind: 'loop', id: 'items', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [
                { kind: 'wait', id: 'review', document: { text: 'Review input', references: [], attachments: [] } },
            ] },
        ] });
        const document = { kind: 'happier.workflow', version: 1, definition };
        const read = await answerExternalActionAccountForHome(home, appliedHome.serverId, {
            machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.get',
            execute: () => ({ workflow, path, digest: 'a'.repeat(64), consent: 'trusted', document, yaml: 'kind: happier.workflow' }),
        });
        runBoundaries.set(new URL(appliedHome.serverUrl).origin, read);

        const run = createWorkflowRunSummaryFixture({ id: 'repository-debug-run', state: 'succeeded', workflowCustodyState: 'settled' });
        const accepted = await acceptedStorage({ run, definition, authoredDefinition: definition, callerAccess: { canEdit: true },
            checkpoint: null, acceptedContext: { startedBy: 'user', source: { kind: 'repo', workflow, digest: 'a'.repeat(64) },
                inputs: {}, machineId: project.machineId, executionTarget: { kind: 'session' }, origin: { kind: 'direct' },
                materializedLeaves: [], frozenChildren: {}, workspaceTarget: { project: { ...project, checkoutRootPath: project.directory } },
            } });
        const root = createWorkflowInvocationIndexFixture({ id: 'root', runId: run.id, sequence: '0' });
        const loop = createWorkflowInvocationIndexFixture({ ...root, id: 'loop', parentRecordId: root.id, sequence: '1' });
        const iterations = ['Output from the first iteration', 'Output from the second iteration'].map((result, iteration) => {
            const frame = createWorkflowInvocationIndexFixture({ ...root, id: `item-${iteration}`, parentRecordId: loop.id,
                sequence: String(2 + iteration * 2), memberOrdinal: String(iteration) });
            const index = createWorkflowInvocationIndexFixture({ ...root, id: `review-${iteration}`, parentRecordId: frame.id,
                sequence: String(3 + iteration * 2), memberOrdinal: '0', lifecycle: 'completed' });
            const invocationPath = { blockId: 'review', scope: [{ kind: 'iteration' as const, blockId: 'items', index: iteration }] };
            return { frame, index, result, invocationPath };
        });
        home.answer(appliedHome.serverId, storageRoute, { select: raw => {
            const { operation, progressEnvelopes, invocationIds, invocationId } = raw as Readonly<{
                operation: string; progressEnvelopes?: boolean; invocationIds?: readonly string[]; invocationId?: string;
            }>;
            if (operation === 'get') return { body: accepted };
            if (operation === 'run-key.census') return { body: accepted.keyCensus };
            if (operation !== 'invocations.list') throw new Error(`Unexpected repository Debug storage request: ${operation}`);
            const ids = invocationIds ?? (invocationId === undefined ? undefined : [invocationId]);
            const invocations = [root, loop, ...iterations.flatMap(({ frame, index }) => [frame, index])];
            return { body: { invocations: ids === undefined ? invocations : invocations.filter(index => ids.includes(index.id)),
                parentRevision: 1, keyCensus: accepted.keyCensus,
                ...(progressEnvelopes === true ? { progressEnvelopesByInvocationId: Object.fromEntries(
                    iterations.filter(({ index }) => ids?.includes(index.id)).map(({ index, result, invocationPath }) => [
                        index.id, storedProgress({ index, parentRevision: 1, progress: WorkflowProgressEnvelopeV1Schema.parse({
                            kind: 'happier.workflow-progress.v1', blockKind: 'wait', attempt: index.attempt,
                            logicalInvocationRecordId: index.id, invocationPath, result,
                        }) }, lifetime.scope.accountId),
                    ]),
                ) } : {}),
            } };
        } });
        const [first, second] = iterations;
        const seedId = storeRepositoryWorkflowTargetSeed({ workflow, project, debugRun: {
            runId: run.id, fromOccurrencePath: first!.invocationPath, sourceAttemptId: first!.index.id,
        } }, lifetime);
        const restorePopover = withPopoverWebGlobals();
        const screen = await renderScreen(<AppPaneProvider>
            <WorkflowRepositoryEditorRoute seedId={seedId} lifetime={lifetime} />
        </AppPaneProvider>, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        try {
            const prefix = 'workflow-repository-editor-step-io';
            await waitForHomeGovernance(() => {
                expect(screen.getTextContent()).toContain(first!.result);
                expect(screen.findByTestId(`${prefix}-select-occurrence`)).not.toBeNull();
            });
            await screen.pressByTestIdAsync(`${prefix}-select-occurrence`);
            await act(async () => { reportPopoverContentLayout(screen, { width: 300, height: 320 }); });
            await screen.pressByTestIdAsync(`${prefix}-occurrence-${second!.index.id}`);
            await waitForHomeGovernance(() => {
                expect(screen.getTextContent()).toContain(second!.result);
                expect(screen.getTextContent()).not.toContain(first!.result);
            });
        } finally {
            await screen.unmount();
            restorePopover();
        }
    });

    it.each(['start the unsaved draft', 'report an incomplete draft', 'test only the edited step'] as const)('repository Test run can %s', async scenario => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { storeRepositoryWorkflowTargetSeed } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
        const { WorkflowRepositoryEditorRoute } = await import('./WorkflowRepositoryEditor');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { router } = await import('expo-router');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Account');
        const path = '.happier/workflows/test-draft.yaml';
        const workflow = `repo:${path}`;
        const project = { machineId: 'machine-1', directory: '/repo' };
        const preparation = { kind: 'wait' as const, id: 'prepare', document: { text: 'Prepare', references: [], attachments: [] } };
        const earlierPin = { occurrencePath: { blockId: 'prepare', scope: [] }, output: 'Prepared' };
        const selectedPin = { occurrencePath: { blockId: 'review', scope: [] }, output: 'Previous review' };
        const { pinWorkflowOutput, unpinWorkflowOutput } = await import('@/sync/domains/workflows/workflowPinnedOutputs');
        const pinId = JSON.stringify([project.machineId, project.directory, workflow]);
        const definition = createWorkflowDefinitionFixture({ blocks: [
            ...(scenario === 'test only the edited step' ? [preparation] : []),
            { kind: 'wait', id: 'review', document: { text: 'Saved contents', references: [], attachments: [] } },
        ] });
        const prefix = 'workflow-repository-editor';
        const document = { kind: 'happier.workflow', version: 1, title: 'Repository draft', definition } as const;
        const read = await answerExternalActionAccountForHome(home, appliedHome.serverId, {
            machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.get',
            execute: () => ({ workflow, path, digest: 'a'.repeat(64), consent: 'trusted', document,
                yaml: 'kind: happier.workflow' }),
        });
        const start = runBoundaries.get(new URL(appliedHome.serverUrl).origin);
        if (!start) throw new Error('Expected the Run start boundary');
        runBoundaries.set(new URL(appliedHome.serverUrl).origin, { ...read,
            async handle(url, init) { return await read.handle(url, init) ?? start.handle(url, init); } });
        home.answer(appliedHome.serverId, storageRoute, { status: 404, body: { error: 'run_not_found' } });
        runStart.mockImplementation(async request => ({ admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId }) }));
        const screen = await renderScreen(<AppPaneProvider>
            <WorkflowRepositoryEditorRoute seedId={storeRepositoryWorkflowTargetSeed({ workflow, project }, lifetime)} lifetime={lifetime} />
        </AppPaneProvider>, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        try {
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(WorkflowEditorBody)).toHaveLength(1));
            const body = () => screen.root.findByType(WorkflowEditorBody);
            const draft = body().props.draftStore.get();
            const step = draft.blocks.find(block => block.id === 'review');
            if (step?.kind !== 'wait') throw new Error('Expected the repository Wait step');
            if (scenario === 'report an incomplete draft') {
                const { firstBlockingWorkflowIssue, validateWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowAuthoring');
                const { formatWorkflowIssueText } = await import('../editor/workflowIssueText');
                const incomplete = { ...draft, blocks: [] };
                const issue = firstBlockingWorkflowIssue(validateWorkflowEditorDraft(incomplete));
                if (!issue) throw new Error('Expected a blocking draft issue');
                await act(async () => body().props.onChange(incomplete));
                await screen.pressByTestIdAsync('workflow-repository-editor-view:flow');
                await screen.pressByTestIdAsync('workflow-repository-editor-test-run');
                await waitForHomeGovernance(() => expect(screen.findByTestId('workflow-repository-editor-flow-unavailable')?.props.children).toBe(formatWorkflowIssueText(issue, incomplete)));
                expect(startRequests()).toHaveLength(0);
                return;
            }
            await act(async () => body().props.onChange({ ...draft, blocks: draft.blocks.map(block => block.id === step.id ? { ...step, document: {
                text: 'Unsaved changes', references: [], attachments: [],
            } } : block) }));
            expect(screen.findHostByTestId('workflow-repository-editor-run-now')?.props.disabled).toBe(true);
            vi.mocked(router.push).mockClear();
            if (scenario === 'test only the edited step') {
                await act(async () => {
                    pinWorkflowOutput(lifetime.scope, pinId, earlierPin);
                    pinWorkflowOutput(lifetime.scope, pinId, selectedPin);
                });
                await screen.pressByTestIdAsync(`${prefix}-wait-review-summary-prompt`);
                if (screen.findByTestId(`${prefix}-step-io`) === null) await screen.pressByTestIdAsync(`${prefix}-wait-review-options`);
                expect(screen.findHostByTestId(`${prefix}-step-io-test-step`)).not.toBeNull();
                expect(screen.findByTestId(`${prefix}-step-io-output-pinned`)).not.toBeNull();
                await screen.pressByTestIdAsync(`${prefix}-step-io-test-step`);
                await waitForHomeGovernance(() => expect(startRequests()).toHaveLength(1));
                expect(startRequests()[0]).toMatchObject({
                    source: { kind: 'inline', definition: { blocks: [{ id: 'prepare' }, { id: 'review', document: { text: 'Unsaved changes' } }] },
                        testStep: { fromOccurrencePath: { blockId: 'review', scope: [] }, mockOutputs: [earlierPin] } },
                });
                expect(definitionWrites()).toHaveLength(0);
                return;
            }
            await screen.pressByTestIdAsync('workflow-repository-editor-test-run');
            await act(async () => { reportPopoverContentLayout(screen, { width: 520, height: 320 }); });
            const runButton = await vi.waitFor(() => {
                const button = screen.findHostByTestId('workflow-run-inputs-run');
                expect(button?.props.disabled).toBe(false);
                return button!;
            });
            expect(startRequests()).toHaveLength(0);
            await act(async () => { invokeTestInstanceHandler(runButton, 'onPress'); });
            await waitForHomeGovernance(() => expect(startRequests()).toHaveLength(1));
            expect(startRequests()[0]).toMatchObject({
                source: { kind: 'inline', definition: { blocks: [{ id: 'review', document: { text: 'Unsaved changes' } }] } },
            });
            await waitForHomeGovernance(() => expect(body().props.testRunId).toBe(startRequests()[0]?.runId));
            expect(body().props.draftStore.get().blocks[0]).toMatchObject({ document: { text: 'Unsaved changes' } });
            expect(router.push).not.toHaveBeenCalled();
        } finally {
            if (scenario === 'test only the edited step') {
                unpinWorkflowOutput(lifetime.scope, pinId, earlierPin.occurrencePath);
                unpinWorkflowOutput(lifetime.scope, pinId, selectedPin.occurrencePath);
            }
            await screen.unmount();
        }
    });

    it.each(['submitted input', 'preceding result'] as const)('uses the repository Test step item index from a %s', async selector => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { withPopoverWebGlobals } = await import('@/dev/testkit/harness/popoverHarness');
        const { storeRepositoryWorkflowTargetSeed } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
        const { pinWorkflowOutput, unpinWorkflowOutput } = await import('@/sync/domains/workflows/workflowPinnedOutputs');
        const { WorkflowRepositoryEditorRoute } = await import('./WorkflowRepositoryEditor');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Account');
        const project = { machineId: 'machine-1', directory: '/repo' };
        const path = '.happier/workflows/choose-item.yaml';
        const workflow = `repo:${path}`;
        const digest = 'a'.repeat(64);
        const inputs = [{ name: 'selected', valueType: 'json', required: true }] as const;
        const fromResult = selector === 'preceding result';
        const definition = createWorkflowDefinitionFixture({ inputs: [...inputs], blocks: [
            ...(fromResult ? [{ kind: 'code' as const, id: 'choose-index', code: 'return 1;', input: [] }] : []),
            { kind: 'loop', id: 'choices', repetition: { kind: 'items', items: { kind: 'literal', value: [0, 1] },
                execution: 'sequential', failurePolicy: 'fail_stop' }, body: [
                { kind: 'code', id: 'choice', code: 'return input[0];', input: [{ kind: 'item', field: 'index' }] },
            ] },
            { kind: 'code', id: 'inspect', code: 'return input[0];', input: [
                { kind: 'result', path: [], producer: { blockId: 'choice', scope: { kind: 'item', loopBlockId: 'choices',
                    index: fromResult ? { kind: 'result', producer: { blockId: 'choose-index', scope: { kind: 'current' } }, path: [] }
                        : { kind: 'input', name: 'selected', path: ['index'] } } } },
            ] },
        ] });
        const runOrigin = new URL(appliedHome.serverUrl).origin;
        const start = runBoundaries.get(runOrigin);
        if (!start) throw new Error('Expected the Run start boundary');
        const read = await answerExternalActionAccountForHome(home, appliedHome.serverId, {
            machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.get',
            execute: () => ({ workflow, path, digest, consent: 'trusted',
                document: { kind: 'happier.workflow', version: 1, title: 'Choose item', definition }, yaml: 'kind: happier.workflow' }),
        });
        runBoundaries.set(runOrigin, { ...read,
            async handle(url, init) { return await read.handle(url, init) ?? start.handle(url, init); } });
        const run = createWorkflowRunSummaryFixture({ id: '8fab3a81-5e64-4000-8000-000000000323', state: 'succeeded',
            workflowCustodyState: 'settled', origin: { kind: 'direct' } });
        const accepted = await acceptedStorage({ run, definition, authoredDefinition: definition, callerAccess: { canEdit: true },
            checkpoint: null, acceptedContext: { startedBy: 'user', source: { kind: 'repo', workflow, digest },
                inputs: { selected: { index: 1 } }, machineId: project.machineId, executionTarget: { kind: 'session' },
                origin: { kind: 'direct' }, materializedLeaves: [], frozenChildren: {},
                workspaceTarget: { project: { ...project, checkoutRootPath: project.directory } },
            } });
        const root = createWorkflowInvocationIndexFixture({ id: 'root', runId: run.id, lifecycle: 'completed', contentRevision: '1' });
        const member = (id: string, parent: typeof root, sequence: number, ordinal: number) =>
            createWorkflowInvocationIndexFixture({ ...root, id, parentRecordId: parent.id, sequence: String(sequence), memberOrdinal: String(ordinal) });
        const choose = member('choose-index', root, 1, 0);
        const loop = member('loop', root, 2, fromResult ? 1 : 0);
        const target = member('target', root, 7, fromResult ? 2 : 1);
        const fromOccurrencePath = { blockId: 'inspect', scope: [] };
        const recorded = [0, 1].map(item => {
            const frame = member(`item-${item}`, loop, 3 + item * 2, item);
            const index = member(`choice-${item}`, frame, 4 + item * 2, 0);
            const occurrencePath = { blockId: 'choice', scope: [{ kind: 'iteration' as const, blockId: 'choices', index: item }] };
            return { frame, index, occurrencePath, output: `Recorded choice ${item}` };
        });
        const chooser = { occurrencePath: { blockId: 'choose-index', scope: [] }, output: 1 };
        const invocations = [root, ...(fromResult ? [choose] : []), loop, ...recorded.flatMap(({ frame, index }) => [frame, index]), target];
        const rows = [...(fromResult ? [{ ...chooser, index: choose }] : []), ...recorded,
            { index: target, occurrencePath: fromOccurrencePath, output: 'Previously inspected' }];
        const progress = Object.fromEntries(rows.map(({ index, occurrencePath, output }) => [index.id, storedProgress({
            index, parentRevision: 1, progress: WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
                blockKind: 'code', invocationPath: occurrencePath, logicalInvocationRecordId: index.id, attempt: index.attempt, result: output }),
        }, lifetime.scope.accountId)]));
        home.answer(appliedHome.serverId, storageRoute, { select: raw => {
            const { operation, runId, progressEnvelopes, invocationIds, invocationId } = raw as Readonly<{
                operation: string; runId?: string; progressEnvelopes?: boolean; invocationIds?: readonly string[]; invocationId?: string;
            }>;
            if (operation === 'list') return { body: { runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} } };
            if (runId !== run.id) return { status: 404, body: { error: 'run_not_found' } };
            if (operation === 'get') return { body: accepted };
            if (operation === 'run-key.census') return { body: accepted.keyCensus };
            if (operation !== 'invocations.list') throw new Error(`Unexpected repository Test storage request: ${operation}`);
            const ids = invocationIds ?? (invocationId === undefined ? undefined : [invocationId]);
            const requested = ids === undefined ? invocations : invocations.filter(index => ids.includes(index.id));
            return { body: { invocations: requested, parentRevision: 1, keyCensus: accepted.keyCensus,
                ...(progressEnvelopes === true ? { progressEnvelopesByInvocationId: Object.fromEntries(
                    requested.flatMap(index => progress[index.id] === undefined ? [] : [[index.id, progress[index.id]]]),
                ) } : {}),
            } };
        } });
        runStart.mockImplementation(async request => ({ admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId }) }));
        const openEditor = () => {
            const seedId = storeRepositoryWorkflowTargetSeed({ workflow, project,
                debugRun: { runId: run.id, sourceAttemptId: target.id, fromOccurrencePath } }, lifetime);
            return renderScreen(<AppPaneProvider><WorkflowRepositoryEditorRoute seedId={seedId} lifetime={lifetime} /></AppPaneProvider>, {
                createNodeMock: () => ({
                    addEventListener() {}, removeEventListener() {},
                    measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40),
                }),
            });
        };
        const restorePopover = withPopoverWebGlobals();
        let screen = await openEditor();
        try {
            const trigger = 'workflow-repository-editor-step-io-test-step';
            const submit = 'workflow-run-inputs-run';
            const selected = 'workflow-run-inputs-selected';
            const openTest = async (item: number) => {
                await waitForHomeGovernance(() => expect(screen.findHostByTestId(trigger)?.props.disabled).toBe(false));
                await screen.pressByTestIdAsync(trigger);
                await act(async () => { reportPopoverContentLayout(screen, { width: 520, height: 320 }); });
                const inputsChip = 'workflow-run-inputs-inputs-chip';
                await waitForHomeGovernance(() => expect(screen.findHostByTestId(inputsChip)).not.toBeNull());
                await screen.pressByTestIdAsync(inputsChip);
                await waitForHomeGovernance(() => expect(screen.findHostByTestId(selected)).not.toBeNull());
                await act(async () => screen.changeTextByTestId(selected, JSON.stringify({ index: item })));
            };
            const submitTest = async (requestCount: number, item: number, output: string, selectedItem = item) => {
                await openTest(item);
                await waitForHomeGovernance(() => expect(screen.findHostByTestId(submit)?.props.disabled).toBe(false));
                await screen.pressByTestIdAsync(submit);
                await waitForHomeGovernance(() => expect(startRequests()).toHaveLength(requestCount));
                const request = startRequests()[requestCount - 1]!;
                expect(request.inputs).toEqual({ selected: { index: item } });
                expect(request.source.kind === 'inline' ? request.source.testStep : undefined).toEqual({
                    fromOccurrencePath, mockOutputs: [
                        ...(fromResult ? [chooser] : []), { occurrencePath: recorded[selectedItem]!.occurrencePath, output },
                    ],
                });
                await screen.unmount();
                screen = await openEditor();
            };
            if (fromResult) {
                await submitTest(1, 0, 'Recorded choice 1', 1);
                return;
            }
            await submitTest(1, 0, 'Recorded choice 0');
            await submitTest(2, 1, 'Recorded choice 1');
            const pinId = JSON.stringify([project.machineId, project.directory, workflow]);
            const pin = { occurrencePath: recorded[0]!.occurrencePath, output: 'Pinned choice 0' };
            try {
                await act(async () => { pinWorkflowOutput(lifetime.scope, pinId, pin); });
                await submitTest(3, 0, pin.output);
            } finally {
                await act(async () => { unpinWorkflowOutput(lifetime.scope, pinId, pin.occurrencePath); });
            }
            await submitTest(4, 0, 'Recorded choice 0');
            await openTest(2);
            await waitForHomeGovernance(() => {
                expect(screen.findHostByTestId(submit)?.props.disabled).toBe(true);
                expect(screen.getTextContent()).toContain('workflows.run.stepIo.testNeedsResult');
            });
            expect(startRequests()).toHaveLength(4);
        } finally {
            await screen.unmount();
            restorePopover();
        }
    });


    it.each(['repository', 'quick sentence', 'first repository Test from recorded inputs'] as const)('reuses submitted inputs for the next Test Step in %s', async editor => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { withPopoverWebGlobals } = await import('@/dev/testkit/harness/popoverHarness');
        const { storeRepositoryWorkflowTargetSeed } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
        const { CodeEditor } = await import('@/components/ui/code/editor/CodeEditor');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const { WorkflowRunComposer } = await import('../run/WorkflowRunComposer');
        const { WorkflowSentenceBuilder } = await import('../sentence/WorkflowSentenceBuilder');
        const { WorkflowRepositoryEditorRoute } = await import('./WorkflowRepositoryEditor');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Account');
        const project = { machineId: 'machine-1', directory: '/repo' };
        const definition = createWorkflowDefinitionFixture({
            inputs: [{ name: 'branch', valueType: 'string', required: false, default: 'main' }],
            blocks: [{ kind: 'code', id: 'check', code: 'return input;', input: [{ kind: 'input', name: 'branch' }] }],
        });
        const fromRecordedRun = editor === 'first repository Test from recorded inputs';
        const repository = editor !== 'quick sentence';
        const prefix = repository ? 'workflow-repository-editor' : 'workflow-builder';
        const runOrigin = new URL(appliedHome.serverUrl).origin;
        const path = '.happier/workflows/test-draft.yaml';
        const workflow = `repo:${path}`;
        if (repository) {
            const start = runBoundaries.get(runOrigin);
            if (!start) throw new Error('Expected the Run start boundary');
            const read = await answerExternalActionAccountForHome(home, appliedHome.serverId, {
                machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.get',
                execute: () => ({ workflow, path, digest: 'a'.repeat(64), consent: 'trusted',
                    document: { kind: 'happier.workflow', version: 1, title: 'Repository draft', definition },
                    yaml: 'kind: happier.workflow' }),
            });
            runBoundaries.set(runOrigin, { ...read,
                async handle(url, init) { return await read.handle(url, init) ?? start.handle(url, init); } });
        }
        runStart.mockImplementation(async request => ({ admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId }) }));
        const occurrencePath = { blockId: 'check', scope: [] };
        const originalRunId = '8fab3a81-5e64-4000-8000-000000000311';
        const debugRun = { runId: originalRunId, sourceAttemptId: 'original-check', fromOccurrencePath: occurrencePath };
        const { createDeferred } = await import('@/dev/testkit');
        const releaseRecordedDetail = createDeferred<void>();
        if (fromRecordedRun) {
            const originalRun = createWorkflowRunSummaryFixture({ id: originalRunId, machineId: project.machineId, origin: { kind: 'direct' } });
            const storage = await acceptedStorage({ run: originalRun, definition, authoredDefinition: definition, callerAccess: { canEdit: true },
                checkpoint: null, acceptedContext: { startedBy: 'user', source: { kind: 'repo', workflow, digest: 'a'.repeat(64) },
                    inputs: { branch: 'recorded-branch' }, machineId: project.machineId,
                    executionTarget: { kind: 'session' }, origin: { kind: 'direct' }, materializedLeaves: [], frozenChildren: {},
                    workspaceTarget: { project: { ...project, checkoutRootPath: project.directory } },
                } });
            home.answer(appliedHome.serverId, storageRoute, { select: async raw => {
                const input = raw as { operation: string; runId?: string };
                if (input.runId === originalRunId) {
                    if (input.operation === 'get') {
                        await releaseRecordedDetail.promise;
                        return { body: storage };
                    }
                    if (input.operation === 'run-key.census') return { body: storage.keyCensus };
                    if (input.operation === 'invocations.list') return { body: { invocations: [], parentRevision: 1, keyCensus: storage.keyCensus } };
                }
                return { status: 404, body: { error: 'run_not_found' } };
            } });
        } else {
            home.answer(appliedHome.serverId, storageRoute, { status: 404, body: { error: 'run_not_found' } });
        }
        const restorePopover = withPopoverWebGlobals();
        const screen = await renderScreen(<AppPaneProvider>{repository
            ? <WorkflowRepositoryEditorRoute seedId={storeRepositoryWorkflowTargetSeed({ workflow, project, ...(fromRecordedRun ? { debugRun } : {}) }, lifetime)} lifetime={lifetime} />
            : <WorkflowSentenceBuilder anchorRef={React.createRef<View>()} accountLifetime={lifetime} onRequestClose={() => {}}
                intent={{ name: 'Check work', definition, project, trigger: { kind: 'schedule', enabled: true,
                    schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } } }} />}
        </AppPaneProvider>, {
            createNodeMock: () => ({
                addEventListener() {}, removeEventListener() {},
                measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40),
            }),
        });
        try {
            const testStep = `${prefix}-step-io-test-step`;
            if (fromRecordedRun) {
                const { WorkflowStepIoOverlay } = await import('../editor/stepIo/WorkflowStepIoOverlay');
                try {
                    await waitForHomeGovernance(() => expect(screen.findHostByTestId(testStep)?.props.disabled).toBe(true));
                } finally {
                    releaseRecordedDetail.resolve();
                }
                await waitForHomeGovernance(() => expect(screen.root.findAllByType(WorkflowStepIoOverlay)[0]?.props.runDetail?.run.id).toBe(originalRunId));
            } else {
                if (!repository) await screen.pressByTestIdAsync(`${prefix}-sentence-step:check`);
                const options = `${prefix}-code-check-options`;
                await waitForHomeGovernance(() => expect(screen.findHostByTestId(options)).not.toBeNull());
                await screen.pressByTestIdAsync(options);
            }
            const openTest = async () => {
                await screen.pressByTestIdAsync(testStep);
                await act(async () => { reportPopoverContentLayout(screen, { width: 520, height: 320 }); });
                await waitForHomeGovernance(() => expect(screen.findHostByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
            };
            await openTest();
            const input = screen.root.findByType(WorkflowRunComposer).findByType(AgentInput);
            if (fromRecordedRun) {
                expect(input.props.value).toBe('recorded-branch');
            } else {
                await act(async () => invokeTestInstanceHandler(input, 'onChangeText', 'accepted-branch'));
            }
            await screen.pressByTestIdAsync('workflow-run-inputs-run');
            await waitForHomeGovernance(() => expect(startRequests()).toHaveLength(1));
            expect(startRequests()[0]?.inputs).toEqual({ branch: fromRecordedRun ? 'recorded-branch' : 'accepted-branch' });
            if (fromRecordedRun) {
                expect(startRequests()[0]?.source).toMatchObject({ kind: 'inline', testStep: { fromOccurrencePath: occurrencePath } });
                return;
            }
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(WorkflowRunComposer)).toHaveLength(0));
            await screen.pressByTestIdAsync(`${prefix}-step-io-centre-tabs:step`);
            const code = screen.findAllByType(CodeEditor).find(node => node.props.testID === `${prefix}-step-io-code-editor`);
            if (!code) throw new Error('Expected the step Code editor');
            await act(async () => code.props.onChange('return String(input);'));
            await openTest();
            await screen.pressByTestIdAsync('workflow-run-inputs-run');
            await waitForHomeGovernance(() => expect(startRequests()).toHaveLength(2));
            expect(startRequests()[1]).toMatchObject({
                inputs: { branch: 'accepted-branch' },
                source: { definition: { blocks: [{ id: 'check', code: 'return String(input);' }] },
                    testStep: { fromOccurrencePath: { blockId: 'check', scope: [] } } },
            });
        } finally {
            await screen.unmount();
            restorePopover();
        }
    });

    it.each([
        { runNumber: '312', nameWithOwner: 'octo/first', checks: { pullRequestNumber: 14, state: 'failed' } },
        { runNumber: '313', nameWithOwner: 'octo/second', checks: { pullRequestNumber: 29, state: 'passed' } },
        { runNumber: 'direct', nameWithOwner: undefined, checks: undefined },
    ] as const)('uses the exact Event for repository Code Test ($runNumber)', async ({ runNumber, nameWithOwner, checks }) => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { withPopoverWebGlobals } = await import('@/dev/testkit/harness/popoverHarness');
        const { storeRepositoryWorkflowTargetSeed } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
        const { WorkflowRepositoryEditorRoute } = await import('./WorkflowRepositoryEditor');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const { WorkflowRunComposer } = await import('../run/WorkflowRunComposer');
        const { WorkflowStepIoOverlay } = await import('../editor/stepIo/WorkflowStepIoOverlay');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Account');
        const project = { machineId: 'machine-1', directory: '/repo' };
        const path = '.happier/workflows/check-ci.yaml';
        const workflow = `repo:${path}`;
        const digest = 'a'.repeat(64);
        const event = { pluginId: 'happier.scm.forge.github', localId: 'automation/pull-request-checks-completed-v1' };
        const references = [['repository', 'nameWithOwner'], ['checks']].map(path => ({ kind: 'trigger_event' as const, event, path }));
        const definition = createWorkflowDefinitionFixture({
            inputs: [{ name: 'branch', valueType: 'string', required: false, default: 'main' }],
            blocks: [{ kind: 'code', id: 'check', code: 'return input;', input: references }],
        });
        const runOrigin = new URL(appliedHome.serverUrl).origin;
        const start = runBoundaries.get(runOrigin);
        if (!start) throw new Error('Expected the Run start boundary');
        const read = await answerExternalActionAccountForHome(home, appliedHome.serverId, {
            machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.get',
            execute: () => ({ workflow, path, digest, consent: 'trusted',
                document: { kind: 'happier.workflow', version: 1, title: 'Repository CI', definition }, yaml: 'kind: happier.workflow' }),
        });
        runBoundaries.set(runOrigin, { ...read,
            async handle(url, init) { return await read.handle(url, init) ?? start.handle(url, init); } });
        const fromOccurrencePath = { blockId: 'check', scope: [] };
        const context = { startedBy: 'user' as const, source: { kind: 'repo' as const, workflow, digest },
            inputs: {}, machineId: project.machineId, executionTarget: { kind: 'session' as const },
            origin: { kind: 'direct' as const }, materializedLeaves: [], frozenChildren: {},
            workspaceTarget: { project: { ...project, checkoutRootPath: project.directory } },
        };
        const recorded = nameWithOwner === undefined ? null : await (async () => {
            const run = createWorkflowRunSummaryFixture({ id: `8fab3a81-5e64-4000-8000-000000000${runNumber}`,
                state: 'failed', workflowCustodyState: 'settled', machineId: project.machineId, origin: { kind: 'direct' } });
            const storage = await acceptedStorage({ run, definition, authoredDefinition: definition, callerAccess: { canEdit: true },
                checkpoint: null, acceptedContext: context }, undefined, { event, payload: { repository: { nameWithOwner }, checks } });
            return { run, storage, debugRun: { runId: run.id, sourceAttemptId: `original-check-${runNumber}`, fromOccurrencePath } };
        })();
        home.answer(appliedHome.serverId, storageRoute, { select: raw => {
            const input = raw as { operation: string; runId?: string };
            if (input.operation === 'list') return { body: { runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} } };
            if (recorded === null || input.runId !== recorded.run.id) return { status: 404, body: { error: 'run_not_found' } };
            if (input.operation === 'get') return { body: recorded.storage };
            if (input.operation === 'run-key.census') return { body: recorded.storage.keyCensus };
            if (input.operation === 'invocations.list') return { body: { invocations: [], parentRevision: 1, keyCensus: recorded.storage.keyCensus } };
            throw new Error(`Unexpected repository Test storage request: ${input.operation}`);
        } });
        runStart.mockImplementation(async request => ({ admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId }) }));
        const restorePopover = withPopoverWebGlobals();
        const seedId = storeRepositoryWorkflowTargetSeed({ workflow, project, ...(recorded === null ? {} : { debugRun: recorded.debugRun }) }, lifetime);
        const screen = await renderScreen(<AppPaneProvider><WorkflowRepositoryEditorRoute seedId={seedId} lifetime={lifetime} /></AppPaneProvider>, {
            createNodeMock: () => ({
                addEventListener() {}, removeEventListener() {},
                measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40),
            }),
        });
        try {
            if (recorded === null) {
                const options = 'workflow-repository-editor-code-check-options';
                await waitForHomeGovernance(() => expect(screen.findHostByTestId(options)).not.toBeNull());
                await screen.pressByTestIdAsync(options);
            } else {
                await waitForHomeGovernance(() => expect(screen.root.findAllByType(WorkflowStepIoOverlay)[0]?.props.runDetail).toMatchObject({
                    run: { id: recorded.run.id }, triggerEventValues: [
                        { event, path: ['repository', 'nameWithOwner'], value: nameWithOwner },
                        { event, path: ['checks'], value: checks },
                    ],
                }));
            }
            const openTest = async () => {
                await screen.pressByTestIdAsync('workflow-repository-editor-step-io-test-step');
                await act(async () => { reportPopoverContentLayout(screen, { width: 520, height: 320 }); });
                await waitForHomeGovernance(() => expect(screen.findHostByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
                return screen.root.findByType(WorkflowRunComposer).findByType(AgentInput);
            };
            const submit = async (count: number) => {
                await screen.pressByTestIdAsync('workflow-run-inputs-run');
                await waitForHomeGovernance(() => expect(startRequests()).toHaveLength(count));
                const request = startRequests()[count - 1]!;
                expect(request.inputs).toEqual({ branch: 'reviewed-branch' });
                expect(request.source).toMatchObject({ kind: 'inline', testStep: { fromOccurrencePath } });
                if (request.source.kind !== 'inline') throw new Error('Expected a private inline Test');
                if (recorded === null) {
                    expect(request.source.testStep).not.toHaveProperty('eventSourceRunId');
                } else {
                    expect(request.source.testStep).toHaveProperty('eventSourceRunId', recorded.run.id);
                    expect(request.source.testStep).not.toHaveProperty('seed');
                }
                expect(findWorkflowBlock(WorkflowDefinitionV1Schema.parse(request.source.definition), 'check')).toMatchObject({ kind: 'code', input: references });
            };
            const input = await openTest();
            await act(async () => invokeTestInstanceHandler(input, 'onChangeText', 'reviewed-branch'));
            await submit(1);
            if (runNumber === '313') {
                await waitForHomeGovernance(() => expect(screen.root.findAllByType(WorkflowRunComposer)).toHaveLength(0));
                expect((await openTest()).props.value).toBe('reviewed-branch');
                await submit(2);
            }
        } finally {
            await screen.unmount();
            restorePopover();
        }
    });

    it.each(['recorded branch', 'unknown branch', 'legacy checkout'] as const)('loads another page to find a completed Run from this repository file and workspace (%s)', async provenance => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { storeRepositoryWorkflowTargetSeed } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
        const { WorkflowRepositoryEditorRoute } = await import('./WorkflowRepositoryEditor');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { WorkflowRunListRequestV1Schema } = await import('@happier-dev/protocol/workflows/actionsV1');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Account');
        const path = '.happier/workflows/history.yaml';
        const workflow = `repo:${path}`;
        const digest = 'a'.repeat(64);
        const branch = 'release';
        const project = { machineId: 'machine-1', directory: '/repo', workspaceRefId: 'this-checkout' };
        const definition = createWorkflowDefinitionFixture({ blocks: [
            { kind: 'wait', id: 'check', document: { text: 'Check the release', references: [], attachments: [] } },
        ] });
        const document = { kind: 'happier.workflow', version: 1, title: 'Release history', definition } as const;
        const read = await answerExternalActionAccountForHome(home, appliedHome.serverId, {
            machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.get',
            execute: () => ({ workflow, path, digest, branch, consent: 'trusted', document, yaml: 'kind: happier.workflow' }),
        });
        runBoundaries.set(new URL(appliedHome.serverUrl).origin, read);
        const stored = async (id: string, workspaceRefId: string, runWorkflow: string, runBranch: string | null | undefined, recordedCheckout = true) => {
            const run = createWorkflowRunSummaryFixture({ id, state: 'succeeded', workflowCustodyState: 'settled' });
            return await acceptedStorage({ run, definition, authoredDefinition: definition, callerAccess: { canEdit: true },
                checkpoint: null, acceptedContext: {
                    startedBy: 'user', source: { kind: 'repo', workflow: runWorkflow, digest,
                        ...(runBranch === undefined ? {} : { branch: runBranch }),
                        ...(recordedCheckout ? { checkout: { projectKey: 'release-project', workspace: { serverId: lifetime.scope.serverId,
                            workspaceId: workspaceRefId, machineId: project.machineId, rootPath: project.directory } } } : {}) }, inputs: {},
                    machineId: project.machineId, executionTarget: { kind: 'session' }, origin: { kind: 'direct' },
                    materializedLeaves: [], frozenChildren: {}, workspaceTarget: { project: { ...project,
                        workspaceRefId, checkoutRootPath: project.directory } },
                } });
        };
        const matching = await stored('matching-history', project.workspaceRefId, workflow,
            provenance === 'recorded branch' ? branch : undefined, provenance !== 'legacy checkout');
        const otherProject = await stored('same-file-other-checkout', 'other-checkout', workflow, undefined, provenance !== 'legacy checkout');
        const otherFile = await stored('other-file-same-checkout', project.workspaceRefId, 'repo:.happier/workflows/other.yaml', branch);
        const otherBranch = await stored('same-checkout-other-branch', project.workspaceRefId, workflow, 'other-branch');
        const detached = await stored('same-checkout-detached-head', project.workspaceRefId, workflow, null);
        const pages: ReturnType<typeof WorkflowRunListRequestV1Schema.parse>[] = [];
        const detailIds: string[] = [];
        const page = (rows: readonly (typeof matching)[], nextCursor?: string) => ({ body: {
            runs: rows.map(row => row.run), ...(nextCursor === undefined ? {} : { nextCursor }),
            displayEnvelopesByRunId: Object.fromEntries(rows.map(row => [row.run.id, row.displayEnvelope])),
            keyCensusByRunId: Object.fromEntries(rows.map(row => [row.run.id, row.keyCensus])),
        } });
        home.answer(appliedHome.serverId, storageRoute, { select: input => {
            if (!input || typeof input !== 'object' || !('operation' in input)) throw new Error('Expected Run storage request');
            if (input.operation === 'list' && 'request' in input) {
                const request = WorkflowRunListRequestV1Schema.parse(input.request);
                pages.push(request);
                return request.cursor === 'next-history-page' ? page([matching])
                    : request.machineId === project.machineId ? page([otherProject, otherFile, otherBranch, detached], 'next-history-page') : page([]);
            }
            if (input.operation === 'get' && 'runId' in input) {
                detailIds.push(String(input.runId));
                if (input.runId === matching.run.id) return { body: matching };
            }
            if (input.operation === 'invocations.list') return { body: { invocations: [], parentRevision: 1, keyCensus: matching.keyCensus } };
            return { status: 404, body: { error: 'run_not_found' } };
        } });
        const screen = await renderScreen(<AppPaneProvider>
            <WorkflowRepositoryEditorRoute seedId={storeRepositoryWorkflowTargetSeed({ workflow, project }, lifetime)} lifetime={lifetime} />
        </AppPaneProvider>);
        try {
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(WorkflowEditorBody)).toHaveLength(1));
            await screen.pressByTestIdAsync('workflow-repository-editor-view:flow');
            const loadMore = 'workflow-repository-editor-flow-load-more-runs';
            await waitForHomeGovernance(() => expect(screen.findByTestId(loadMore)).not.toBeNull());
            expect(pages).toMatchObject([{ machineId: project.machineId }]);
            expect(pages[0]?.states).toBeUndefined();
            expect(detailIds).toEqual([]);
            await screen.pressByTestIdAsync(loadMore);
            await waitForHomeGovernance(() => expect(detailIds).toContain(matching.run.id));
            expect(pages).toMatchObject([{ machineId: project.machineId }, { machineId: project.machineId, cursor: 'next-history-page' }]);
            expect(detailIds.every(id => id === matching.run.id)).toBe(true);
            expect(screen.findByTestId(loadMore)).toBeNull();
        } finally {
            await screen.unmount();
        }
    });

    it('preserves every definition field on repository visual save and treats the original YAML as an edit', async () => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { storeRepositoryWorkflowTargetSeed } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
        const { WorkflowRepositoryEditorRoute } = await import('./WorkflowRepositoryEditor');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { CodeEditor } = await import('@/components/ui/code/editor/CodeEditor');
        const { serializeWorkflowDocumentYamlV1 } = await import('@happier-dev/protocol/workflows/workflowDocumentV1');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Account');
        const path = '.happier/workflows/baseline.yaml';
        const workflow = `repo:${path}`;
        const project = { machineId: 'repository-machine', directory: '/repository' };
        const definition = createCompleteWorkflowDefinitionFixture();
        const document = { kind: 'happier.workflow', version: 1, title: 'Repository baseline', definition } as const;
        const yaml = await serializeWorkflowDocumentYamlV1(document);
        const opened = { workflow, path, digest: 'a'.repeat(64), consent: 'review_required' as const, document, yaml };
        const writes: unknown[] = [];
        const readBoundary = await answerExternalActionAccountForHome(home, appliedHome.serverId, {
            machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.get', execute: () => opened,
        });
        const writeBoundary = await answerExternalActionAccountForHome(home, appliedHome.serverId, {
            machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.update',
            execute: input => { writes.push(input); return { workflow, path, digest: 'b'.repeat(64), consent: opened.consent }; },
        });
        runBoundaries.set(new URL(appliedHome.serverUrl).origin, { ...readBoundary,
            async handle(url, init) { return await readBoundary.handle(url, init) ?? writeBoundary.handle(url, init); } });
        const screen = await renderScreen(<AppPaneProvider>
            <WorkflowRepositoryEditorRoute seedId={storeRepositoryWorkflowTargetSeed({ workflow, project }, lifetime)} lifetime={lifetime} />
        </AppPaneProvider>);
        try {
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(WorkflowEditorBody)).toHaveLength(1));
            const body = () => screen.root.findByType(WorkflowEditorBody);
            const draft = body().props.draftStore.get();
            const [step] = definition.blocks;
            if (step?.kind !== 'step') throw new Error('Expected the original test step');
            await act(async () => body().props.onChange(setWorkflowStepText(draft, step.id, 'Save this change')));
            await act(async () => body().props.onSave?.());
            await waitForHomeGovernance(() => expect(body().props.saveStatus).toMatchObject({ kind: 'saved' }));
            expect(writes).toMatchObject([{ workflow, expectedHash: opened.digest }]);
            expect(writes[0]).toHaveProperty('definition', { ...definition,
                blocks: [{ ...step, document: { ...step.document, text: 'Save this change' } }] });
            const saved = body().props.draftStore.get();
            await act(async () => body().props.onChange(setWorkflowStepText(saved, step.id, 'An unsaved change')));
            const yamlAction = body().props.menuActions?.find(action => action.id === 'yaml');
            if (!yamlAction) throw new Error('Expected the YAML editor action');
            await act(async () => yamlAction.onSelect());
            const editor = () => screen.root.findByType(CodeEditor);
            await waitForHomeGovernance(() => expect(editor().props.value).toContain('An unsaved change'));
            await act(async () => editor().props.onChange(yaml));
            expect(screen.findByTestId('workflow-repository-editor:save')?.props.disabled).toBe(false);
        } finally {
            await screen.unmount();
        }
    });

    it.each(['success', 'conflict', 'failure', 'a pending Reply choice', 'a pending Reply field name', 'a pending Code edit', 'an unapplied Reply schema'] as const)('locks repository Steps during Save and restores editing after %s', async outcome => {
        const { createDeferred } = await import('@/dev/testkit');
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { storeRepositoryWorkflowTargetSeed } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
        const { WorkflowRepositoryEditorRoute } = await import('./WorkflowRepositoryEditor');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const { KeyboardShortcutProvider, useKeyboardCommand } = await import('@/keyboard');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Account');
        const path = '.happier/workflows/conflict.yaml';
        const workflow = `repo:${path}`;
        const project = { machineId: 'repository-machine', directory: '/repository' };
        const openingDigest = 'a'.repeat(64);
        const diskDigest = 'b'.repeat(64);
        const details = { title: 'Repository review', description: 'Review all tracked changes.' };
        const changedDescription = 'Review the current checkout first.';
        const agent = savedAgentDefinition();
        const step = agent.blocks[0]!;
        if (step.kind !== 'step') throw new Error('Expected an Agent step');
        const reply = outcome === 'a pending Reply choice';
        const fieldName = outcome === 'a pending Reply field name';
        const stagedSchema = outcome === 'an unapplied Reply schema';
        const code = outcome === 'a pending Code edit';
        const succeeds = outcome !== 'conflict' && outcome !== 'failure';
        viewport.width = 1280;
        const decisionStep = { ...step, decisionMode: { kind: 'choice' as const, choices: ['approve', 'reject'] } };
        const structuredStep = { ...step, result: { kind: 'json' as const, schema: {
            type: 'object' as const, additionalProperties: false, properties: { note: { type: 'string' as const } },
        } } };
        const definition = createWorkflowDefinitionFixture({ ...agent, blocks: [
            reply ? decisionStep : fieldName || stagedSchema ? structuredStep : step,
            ...(code ? [{ id: 'check', kind: 'code' as const, input: [], code: 'return 1;' }] : []),
        ] });
        const writes: unknown[] = [];
        const releaseWrite = createDeferred<void>();
        let reads = 0;
        const readBoundary = await answerExternalActionAccountForHome(home, appliedHome.serverId, {
            machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.get',
            execute: () => {
                reads += 1;
                const onDisk = writes.length === 0 ? definition : { ...definition, blocks: [{ ...definition.blocks[0]!, id: 'disk-step' }] };
                return { workflow, path, digest: writes.length === 0 ? openingDigest : diskDigest, consent: 'review_required',
                    document: { kind: 'happier.workflow', version: 1, ...details, definition: onDisk,
                        description: writes.length === 0 ? details.description : changedDescription }, yaml: 'version: 1\n' };
            },
        });
        const writeBoundary = await answerExternalActionAccountForHome(home, appliedHome.serverId, {
            machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.update',
            execute: async input => {
                writes.push(input);
                await releaseWrite.promise;
                return { workflow, path, digest: diskDigest, consent: 'review_required' };
            },
            failure: () => succeeds ? null : outcome === 'conflict'
                ? { errorCode: 'currentness_conflict', error: 'currentness_conflict', details: { errorCode: 'hash_mismatch' } }
                : { errorCode: 'target_unavailable', error: 'target_unavailable' },
        });
        runBoundaries.set(new URL(appliedHome.serverUrl).origin, { ...readBoundary,
            async handle(url, init) { return await readBoundary.handle(url, init) ?? writeBoundary.handle(url, init); } });
        let saveFromKeyboard: () => boolean = () => false;
        function ObserveKeyboardCommands() {
            const execute = useKeyboardCommand();
            saveFromKeyboard = () => execute('workflow.save');
            return null;
        }
        const screen = await renderScreen(<AppPaneProvider>
            <WorkflowRepositoryEditorRoute seedId={storeRepositoryWorkflowTargetSeed({ workflow, project }, lifetime)} lifetime={lifetime} />
        </AppPaneProvider>, stagedSchema ? {
            wrapper: ({ children }) => <KeyboardShortcutProvider handlers={{}}>
                <ObserveKeyboardCommands />{children}
            </KeyboardShortcutProvider>,
        } : undefined);
        try {
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(WorkflowEditorBody)).toHaveLength(1));
            const body = () => screen.root.findByType(WorkflowEditorBody);
            const prefix = 'workflow-repository-editor';
            if (screen.findByTestId(prefix + '-view:steps') !== null) {
                await screen.pressByTestIdAsync(prefix + '-view:steps');
            }
            const openPrompt = async () => {
                if (screen.root.findAllByType(AgentInput).length === 0) {
                    await screen.pressByTestIdAsync(`${prefix}-step-analyze-summary-prompt`);
                }
            };
            const input = () => screen.root.findByType(AgentInput);
            await openPrompt();
            const submittedText = 'Review the tracked changes in this checkout.';
            await act(async () => invokeTestInstanceHandler(input(), 'onChangeText', submittedText));
            const replyChoice = 'review';
            const script = 'return 2;';
            const result = { kind: 'json', schema: { properties: { summary: { type: 'string' } } } };
            if (reply || fieldName || stagedSchema) {
                await screen.pressByTestIdAsync(prefix + '-step-analyze-customize');
                await screen.pressByTestIdAsync(prefix + '-inspector-replies');
                if (stagedSchema) {
                    const schemaPrefix = prefix + '-step-io-output';
                    await screen.pressByTestIdAsync(schemaPrefix + '-edit-schema');
                    const source = JSON.stringify({ type: 'object', additionalProperties: false, ...result.schema });
                    await act(async () => screen.changeTextByTestId(schemaPrefix + '-schema-source', source));
                    await act(async () => { expect(saveFromKeyboard()).toBe(true); });
                    expect(body().props.saveStatus?.kind).toBe('unsaved');
                    expect(writes).toEqual([]);
                    await screen.pressByTestIdAsync(schemaPrefix + '-schema-apply');
                } else {
                    if (fieldName) await screen.pressByTestIdAsync(prefix + '-step-io-output-result-field-note-header');
                    const field = fieldName ? '-step-io-output-result-field-note-name' : '-step-io-output-decision-choices-new';
                    await act(async () => screen.changeTextByTestId(prefix + field, fieldName ? 'summary' : replyChoice));
                }
            }
            if (code) {
                await screen.pressByTestIdAsync(prefix + '-code-check-open');
                const { WebView } = await import('react-native-webview');
                await act(async () => {
                    yamlWebView.draft = script;
                    const webView = screen.root.findByType(WebView);
                    for (const type of ['ready', 'editor.ready']) {
                        const event = { nativeEvent: {
                            url: 'about:blank', loading: false, title: '', canGoBack: false, canGoForward: false, lockIdentifier: 0,
                            data: JSON.stringify({ v: 1, type, payload: {} }),
                        } } satisfies Pick<WebViewMessageEvent, 'nativeEvent'>;
                        invokeTestInstanceHandler(webView, 'onMessage', event);
                    }
                });
            }
            const localDraft = body().props.draftStore.get();
            await screen.pressByTestIdAsync(`${prefix}-save`);
            await waitForHomeGovernance(() => expect(writes).toHaveLength(1));
            expect(writes).toMatchObject([{
                workflow, expectedHash: openingDigest, ...details,
                definition: { blocks: [
                    { document: { text: submittedText }, ...(reply ? { decisionMode: { choices: ['approve', 'reject', replyChoice] } } : {}),
                        ...(fieldName || stagedSchema ? { result } : {}) },
                    ...(code ? [{ code: script }] : []),
                ] },
            }]);
            if (reply || fieldName || code || stagedSchema) {
                await act(async () => releaseWrite.resolve());
                await waitForHomeGovernance(() => expect(body().props.saveStatus?.kind).toBe('saved'));
                expect(body().props.draftStore.get().blocks).toMatchObject(reply
                    ? [{ decisionMode: { choices: ['approve', 'reject', replyChoice] } }]
                    : fieldName || stagedSchema ? [{ result }] : [{ id: 'analyze' }, { code: script }]);
                return;
            }
            expect(body().props.saveStatus).toMatchObject({ kind: 'saving' });
            expect(input().props).toMatchObject({ value: submittedText, disabled: true });
            expect(input().props.onChangeText).toBeUndefined();
            await act(async () => body().props.onChange({ ...localDraft, blocks: [] }));
            expect(body().props.draftStore.get()).toEqual(localDraft);

            await act(async () => releaseWrite.resolve());
            await waitForHomeGovernance(() => expect(body().props.saveStatus).toMatchObject({
                kind: outcome === 'success' ? 'saved' : 'unsaved',
            }));
            if (outcome === 'conflict') {
                await waitForHomeGovernance(() => expect(screen.root.findAll(node =>
                    node.props.testID === 'workflow-repository-editor-comparison-sheet-description-saved').length).toBeGreaterThan(0));
                expect(reads).toBe(2);
                await screen.pressByTestIdAsync('modal-card-close');
            } else {
                expect(reads).toBe(1);
            }
            if (outcome !== 'success') {
                expect(body().props.draftStore.get()).toEqual(localDraft);
                expect(screen.root.findAllByType(SurfaceStateCard).some(card => card.props.kind === 'error')).toBe(true);
            }
            if (screen.findByTestId(prefix + '-view:steps') !== null) {
                await screen.pressByTestIdAsync(prefix + '-view:steps');
            }
            await openPrompt();
            expect(input().props.value).toBe(submittedText);
            expect(input().props.disabled).not.toBe(true);
            await act(async () => invokeTestInstanceHandler(input(), 'onChangeText', 'Add a short summary.'));
            expect(body().props.draftStore.get().blocks[0]).toMatchObject({ document: { text: 'Add a short summary.' } });
        } finally {
            releaseWrite.resolve();
            await screen.unmount();
        }
    });

    it.each(['runs selected recording answers from a cold repository reopen', 'creates a repository Workflow on first Save', 'reveals its typed source location', 'keeps unchanged invalid Steps local', 'enables Run after direct Save', 'refuses a real disk change before Save', 'preserves metadata through Steps and YAML', 'removes title and description through Steps Save'] as const)('edits repository source: %s', async scenario => {
        const { mkdtemp, mkdir, writeFile, readFile, rm } = await import('node:fs/promises');
        const { tmpdir } = await import('node:os');
        const { join } = await import('node:path');
        const { createHash } = await import('node:crypto');
        const { default: axios } = await import('axios');
        const { createRepositoryWorkflowDefinitions } = await import('../../../../../cli/src/session/actions/repositoryWorkflowDefinitions');
        const { executeConfiguredFilesystemEffect } = await import('../../../../../cli/src/rpc/handlers/fileSystem/filesystemEffectOperation');
        const { createProjectSetupTrustClient } = await import('../../../../../cli/src/workspaces/projectSetup/projectSetupTrust');
        const { createWorkflowActionExecutor } = await import('@happier-dev/protocol/actions/executor/workflowAccountActions');
        const { createWorkflowDefinitionActions } = await import('@happier-dev/protocol/actions/executor/workflowDefinitions');
        const { ActionExecuteFailureSchema } = await import('@happier-dev/protocol/actions/actionExecutionResult');
        const { WorkflowActionInputSchemasV1 } = await import('@happier-dev/protocol/workflows/actionsV1');
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { storeRepositoryWorkflowTargetSeed } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
        const { serializeWorkflowDocumentYamlV1 } = await import('@happier-dev/protocol/workflows/workflowDocumentV1');
        const { WorkflowRepositoryEditorRoute } = await import('./WorkflowRepositoryEditor');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { CodeEditor } = await import('@/components/ui/code/editor/CodeEditor');
        const { WebView } = await import('react-native-webview');
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const { Modal } = await import('@/modal');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Account');
        yamlWebView.draft = '';
        yamlWebView.messages = [];
        const rootPath = await mkdtemp(join(tmpdir(), 'workflow-initial-repair-'));
        const path = '.happier/workflows/repair.yaml';
        const workflow = `repo:${path}`;
        const controlPath = '.happier/workflows/control.yaml';
        const controlWorkflow = `repo:${controlPath}`;
        const project = { machineId: 'repository-machine', directory: rootPath };
        const broken = 'kind: happier.workflow\nversion: 1\ntitle: Old broken title\ndescription: Old broken description\nversion: 1\n';
        const originalDigest = createHash('sha256').update(broken).digest('hex');
        const document = { kind: 'happier.workflow', version: 1, title: 'Repaired title',
            description: 'Repaired first line\nRepaired second line', definition: savedAgentDefinition() } as const;
        const repaired = await serializeWorkflowDocumentYamlV1(document);
        await mkdir(join(rootPath, '.happier/workflows'), { recursive: true });
        await writeFile(join(rootPath, path), broken);
        await writeFile(join(rootPath, controlPath), await serializeWorkflowDocumentYamlV1({ ...document,
            title: 'Known good control', description: 'Control description' }));
        const rows = new Map<string, unknown>();
        // HTTP is the trust store boundary; parsing, trust policy, filesystem effects and CAS stay real.
        const trustGet = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: {
            mode: 'plain', updatedAt: 1, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
        } });
        const trustPost = vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
            const bearer = String(options?.headers?.Authorization);
            if (String(url).endsWith('/read')) return { status: 200, data: rows.has(bearer)
                ? { status: 'present', revision: 1, content: rows.get(bearer) } : { status: 'absent' } };
            if (!body || typeof body !== 'object' || !('content' in body)) throw new Error('Expected the trust content to store');
            rows.set(bearer, body.content);
            return { status: 200, data: { status: 'updated', revision: 1, cursor: 1 } };
        });
        const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
        const unexpected = (): never => { throw new Error('Unexpected artifact or Run operation'); };
        const definitions = createWorkflowDefinitionActions({ artifactStore: {
            read: unexpected, list: unexpected, create: unexpected, update: unexpected, delete: unexpected,
        }, encodeListCursor: unexpected, assertDefinitionWriteAllowed: unexpected });
        const repository = createRepositoryWorkflowDefinitions({ context, rootPath,
                project: { serverId: lifetime.scope.serverId, projectId: 'repair-project' },
                trust: createProjectSetupTrustClient({ credentials: { token: 'author', encryption: null }, serverHttpBaseUrl: 'https://repair-trust.example' }),
                executeFilesystem: ({ actionId, input, context: filesystemContext }) => executeConfiguredFilesystemEffect({
                    workingDirectory: rootPath, accessPolicy: { kind: 'restrictedRoots', roots: [rootPath] },
                }, { actionId, input }, filesystemContext.signal),
            });
        const execute = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions,
            repositoryDefinitions: { ...repository, get: workflow => repository.getEditable(workflow) },
            runs: { execute: unexpected } });
        const reads: unknown[] = [];
        const writes: unknown[] = [];
        const writeFailures: unknown[] = [];
        const boundaries = await Promise.all((['workflow.definition.get', 'workflow.definition.update'] as const).map(async actionId =>
            answerExternalActionAccountForHome(home, appliedHome.serverId, {
                machineId: project.machineId, tokenEpoch: 0, actionId,
                execute: input => {
                    (actionId === 'workflow.definition.get' ? reads : writes).push(input);
                    return actionId === 'workflow.definition.get'
                        ? execute({ actionId, input: WorkflowActionInputSchemasV1[actionId].parse(input), context })
                        : execute({ actionId, input: WorkflowActionInputSchemasV1[actionId].parse(input), context });
                },
                failure: result => {
                    const failure = ActionExecuteFailureSchema.safeParse(result);
                    if (actionId === 'workflow.definition.update' && failure.success) writeFailures.push(failure.data);
                    return failure.success ? failure.data : null;
                },
            })));
        boundaries.push(await answerExternalActionAccountForHome(home, appliedHome.serverId, {
            machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.run.start',
            execute: raw => runStart(WorkflowRunStartRequestV1Schema.parse(raw), project),
        }));
        runStart.mockImplementation(async request => ({ admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId }) }));
        runBoundaries.set(new URL(appliedHome.serverUrl).origin, { ...boundaries[0]!,
            async handle(url, init) {
                for (const boundary of boundaries) {
                    const response = await boundary.handle(url, init);
                    if (response) return response;
                }
                return null;
            } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { workflows: true, inbox: false, friends: false, externalSessions: false } });
        let workspace: WorkspaceNavigationContextValue | undefined;
        const render = (reference = workflow) => {
            const seedId = storeRepositoryWorkflowTargetSeed({ workflow: reference, project }, lifetime);
            const editor = <WorkflowRepositoryEditorRoute seedId={seedId} lifetime={lifetime} />;
            if (scenario !== 'enables Run after direct Save' && scenario !== 'runs selected recording answers from a cold repository reopen') return <AppPaneProvider>{editor}</AppPaneProvider>;
            routeBoundary.params = { repositoryEditorSeedId: seedId, serverId: lifetime.scope.serverId };
            return <AppPaneProvider><WorkspaceProvider enabled catalog={catalog}>{navigation => {
                workspace = navigation;
                const state = navigation.state;
                const selected = state.groups[state.focusedGroupId].activeTabId;
                const tab = Object.values(state.tabs).find(candidate => candidate.target.params.repositoryEditorSeedId === seedId);
                return tab ? <DestinationInstanceHost key={tab.id} tabId={tab.id} ref={tab.target} pathname="/workflows/new"
                    focused={selected === tab.id} visible={selected === tab.id} navigation={navigation.navigationForTab(tab.id)}>
                    {editor}
                </DestinationInstanceHost> : null;
            }}</WorkspaceProvider></AppPaneProvider>;
        };
        const screen = await renderScreen(render(controlWorkflow));
        try {
            const editor = () => screen.root.findByType(CodeEditor);
            const body = () => screen.root.findByType(WorkflowEditorBody);
            await waitForHomeGovernance(() => expect(body().props.draftStore.get().name).toBe('Known good control'));
            if (scenario === 'runs selected recording answers from a cold repository reopen') {
                const { setSuiteOutsideServices, readSuiteStartingState } = await import('@/sync/domains/workflows/workflowSuiteStartingState');
                const { BrowserRequestRulesV1Schema } = await import('@happier-dev/protocol/browser/requestRules/v1');
                const { createPreparedBrowserRequests, materializeBrowserRequestRules } =
                    await import('../../../../../cli/src/daemon/browser/sidecar/preparedRequests');
                const recordingFile = '.happier/recordings/maps.har';
                const paths = ['/tile-a', '/tile-b', '/tile-c'];
                const har = JSON.stringify({ log: { version: '1.2', entries: paths.map(requestPath => ({
                    request: { method: 'GET', url: 'https://maps.example' + requestPath },
                    response: { status: 200, headers: [], content: { text: requestPath } },
                })) } }, null, 2).replaceAll('\n', '\r\n');
                await mkdir(join(rootPath, '.happier/recordings'));
                await writeFile(join(rootPath, recordingFile), har);
                const { readRecordedAnswerDetails } = await import('../suite/suiteRecordedAnswers');
                const service = { id: 'maps', name: 'Maps', origins: ['https://maps.example'], mode: 'answers', recordingFile } as const;
                const current = await readFile(join(rootPath, recordingFile), 'utf8');
                const recording = readRecordedAnswerDetails(current, { ...service, origins: [...service.origins] }, true);
                const middle = recording?.answers.find(answer => answer.path === '/tile-b');
                const picked = middle ? recording?.removeUnchecked?.(new Set([middle.key])) : null;
                if (!picked) throw new Error('Expected to remove the unchecked answer');
                const absoluteRecording = join(rootPath, recordingFile);
                const writePicked = (expectedText: string) => executeConfiguredFilesystemEffect({ workingDirectory: rootPath,
                    accessPolicy: { kind: 'restrictedRoots', roots: [rootPath] } }, { actionId: 'daemon.filesystem.writeFile', input: {
                    path: absoluteRecording, rootPath, content: Buffer.from(picked).toString('base64'),
                    expectedHash: createHash('sha256').update(expectedText).digest('hex'),
                } });
                const newer = current + '\r\n';
                await writeFile(absoluteRecording, newer);
                await expect(writePicked(current)).resolves.toMatchObject({ success: false, errorCode: 'hash_mismatch' });
                expect(await readFile(absoluteRecording, 'utf8')).toBe(newer);
                await expect(writePicked(newer)).resolves.toMatchObject({ success: true });
                const draft = body().props.draftStore.get();
                await act(async () => body().props.onChange(setSuiteOutsideServices({
                    ...draft,
                    purpose: 'suite',
                    blocks: [{
                        kind: 'group', purpose: 'setup', id: 'setup', body: [{
                            kind: 'action', id: 'open', actionId: 'browser.view.open',
                            input: {
                                kind: { kind: 'literal', value: 'openView' }, platform: { kind: 'literal', value: 'web' },
                                viewId: { kind: 'literal', value: 'shop' }, browserSessionId: { kind: 'literal', value: 'shop-run' },
                                commandId: { kind: 'literal', value: 'open' }, engineOverride: { kind: 'literal', value: 'managed' },
                                target: { kind: 'literal', value: { kind: 'externalUrl', targetId: 'shop', url: 'http://localhost:5173/' } },
                            },
                        }],
                    }, ...draft.blocks],
                }, [{ ...service, origins: [...service.origins] }])));
                const save = body().props.onSave;
                if (!save) throw new Error('Expected the repository Workflow save control');
                await act(async () => { await save(); });
                await waitForHomeGovernance(() => expect(writes).toHaveLength(1));
                await waitForHomeGovernance(() => expect(body().props.saveStatus?.kind).toBe('saved'));
                expect(await readFile(join(rootPath, controlPath), 'utf8')).not.toMatch(/Authorization|Cookie|fixture-token/iu);
                await screen.update(<></>);
                await screen.update(render(controlWorkflow));
                await waitForHomeGovernance(() => expect(readSuiteStartingState(body().props.draftStore.get()).services[0]).toEqual(service));
                const run = body().props.onRunNow;
                if (!run) throw new Error('Expected the repository Workflow Run control');
                await act(async () => { run(); });
                const { WorkflowRunComposer } = await import('../run/WorkflowRunComposer');
                const button = () => screen.findByTestId('workflow-run-inputs-run');
                const problem = () => screen.root.findAllByType(WorkflowRunComposer)[0]?.props.startProblem;
                await waitForHomeGovernance(() => {
                    expect(problem()).toBeFalsy();
                    expect(startRequests().length > 0 || button()?.props.disabled === false).toBe(true);
                });
                if (startRequests().length === 0) await screen.pressByTestIdAsync('workflow-run-inputs-run');
                await waitForHomeGovernance(() => {
                    expect(problem()).toBeFalsy();
                    expect(startRequests()).toHaveLength(1);
                });
                const start = startRequests()[0]!.source;
                if (start.kind !== 'repo') throw new Error('Expected the repository source in the Run');
                expect(start.workflow).toBe(controlWorkflow);
                const saved = await repository.get(start.workflow);
                const setup = saved.document.definition.blocks.find(block => block.kind === 'group' && block.purpose === 'setup');
                const set = setup?.kind === 'group' ? setup.body.find(block => block.kind === 'action' && block.actionId === 'browser.requestRules.set') : undefined;
                const rules = set?.kind === 'action' ? set.input.rules : undefined;
                if (rules?.kind !== 'literal') throw new Error('Expected the saved rules in the Run source');
                const policy = createPreparedBrowserRequests(await materializeBrowserRequestRules(BrowserRequestRulesV1Schema.parse(rules.value),
                    async path => {
                        expect(path).toBe(recordingFile);
                        const persisted = JSON.parse(await readFile(join(rootPath, path), 'utf8'));
                        expect(persisted.log.entries).toHaveLength(2);
                        return Buffer.from(JSON.stringify(persisted, null, 2).replaceAll('\n', '\r\n'));
                    }));
                const request = (requestPath: string) => policy.answerRequest({ method: 'GET', address: 'https://maps.example' + requestPath });
                expect(request('/tile-a')).toMatchObject({ kind: 'answer', answer: { body: { data: '/tile-a' } } });
                expect(request('/tile-b')).toMatchObject({ kind: 'block' });
                expect(request('/tile-c')).toMatchObject({ kind: 'answer', answer: { body: { data: '/tile-c' } } });
                return;
            }
            if (scenario === 'creates a repository Workflow on first Save') {
                const { saveRepositoryWorkflowEditorDefinition } = await import('../editor/saveWorkflowEditorDefinition');
                const destination = '.happier/workflows/first save.yaml';
                const input = { project, workflow: `repo:${destination}`, accountLifetime: lifetime,
                    expectedHash: null, changed: false, content: { yaml: repaired } };
                const saved = await saveRepositoryWorkflowEditorDefinition(input);
                expect(saved).toMatchObject({ workflow: input.workflow, path: destination, consent: 'trusted' });
                if (!saved) throw new Error('Expected the repository save receipt');
                expect(await readFile(join(rootPath, destination), 'utf8')).toBe(repaired);
                expect(saved.digest).toBe(createHash('sha256').update(repaired).digest('hex'));
                await expect(saveRepositoryWorkflowEditorDefinition({ ...input, changed: true,
                    content: { yaml: repaired.replace(document.title, 'Keep this draft') } }))
                    .rejects.toMatchObject({ code: 'currentness_conflict', rawDetails: { errorCode: 'expected_file_absent' } });
                expect(await readFile(join(rootPath, destination), 'utf8')).toBe(repaired);
                await screen.update(<></>);
                await screen.update(render(saved.workflow));
                await waitForHomeGovernance(() => expect(body().props.draftStore.get().name).toBe(document.title));
                await expect(saveRepositoryWorkflowEditorDefinition({ ...input, expectedHash: saved.digest })).resolves.toBeNull();
                expect(writes).toHaveLength(2);
                return;
            }
            if (scenario === 'removes title and description through Steps Save') {
                const control = await readFile(join(rootPath, controlPath), 'utf8');
                const yamlAction = body().props.menuActions?.find(action => action.id === 'yaml');
                if (!yamlAction) throw new Error('Expected the YAML editor action');
                await act(async () => yamlAction.onSelect());
                await waitForHomeGovernance(() => expect(editor().props.value).toBe(control));
                const removed = control.replace(/^title:.*\n|^description:.*\n/gm, '');
                await act(async () => {
                    yamlWebView.draft = removed;
                    for (const [type, payload] of [['ready', {}], ['docChanged', { doc: removed }]] as const) {
                        invokeTestInstanceHandler(screen.root.findByType(WebView), 'onMessage', {
                            nativeEvent: { data: JSON.stringify({ v: 1, type, payload }) },
                        });
                    }
                });
                await screen.pressByTestIdAsync('workflow-repository-editor:steps');
                await waitForHomeGovernance(() => expect(body().props.draftStore.get().name).not.toBe('Known good control'));
                const draft = body().props.draftStore.get();
                await act(async () => body().props.onChange({ ...draft, blocks: [{ ...draft.blocks[0]!, id: 'revised' }] }));
                const save = body().props.onSave;
                if (!save) throw new Error('Expected the repository Workflow save control');
                await act(async () => { await save(); });
                await waitForHomeGovernance(() => expect(body().props.saveStatus?.kind).toBe('saved'));
                const persisted = await readFile(join(rootPath, controlPath), 'utf8');
                expect(persisted).toContain('id: revised');
                expect(persisted).not.toMatch(/^(title|description):/m);
                expect(writes).toEqual([{ workflow: controlWorkflow, expectedHash: createHash('sha256').update(control).digest('hex'), yaml: persisted }]);
                await screen.update(<></>);
                await screen.update(render(controlWorkflow));
                await waitForHomeGovernance(() => expect(body().props.draftStore.get().blocks[0]?.id).toBe('revised'));
                expect(body().props.draftStore.get().name).not.toBe('Known good control');
                expect(body().props.description).toBeUndefined();
                return;
            }
            await screen.update(<></>);
            await screen.update(render());
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(CodeEditor).map(node => node.props.value)).toEqual([broken]));
            expect(screen.root.findAllByType(SurfaceStateCard).some(card => card.props.kind === 'error'
                && card.props.title === 'workflows.interchange.importFailedInvalidYamlAt:5:1' && card.props.reason === undefined)).toBe(true);
            expect(writes).toHaveLength(0);
            expect(rows.size).toBe(0);
            expect(await readFile(join(rootPath, path), 'utf8')).toBe(broken);
            const emit = (type: string, payload: Record<string, unknown>) => invokeTestInstanceHandler(screen.root.findByType(WebView), 'onMessage', {
                nativeEvent: { data: JSON.stringify({ v: 1, type, payload }) },
            });
            // The editor's packaged runtime loads before its web view mounts.
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(WebView)).toHaveLength(1));
            await act(async () => { yamlWebView.draft = broken; emit('ready', {}); });
            if (scenario === 'reveals its typed source location') {
                expect(yamlWebView.messages.some(message => message.type === 'reveal' && message.payload?.line === 5
                    || message.type === 'init' && message.payload?.reveal?.line === 5)).toBe(true);
                return;
            }
            if (scenario === 'keeps unchanged invalid Steps local') {
                await screen.pressByTestIdAsync('workflow-repository-editor:steps');
                await waitForHomeGovernance(() => expect(screen.root.findAllByType(CodeEditor).map(node => node.props.value)).toEqual([broken]));
                expect(reads).toEqual([{ workflow: controlWorkflow }, { workflow }]);
                expect(writes).toHaveLength(0);
                expect(rows.size).toBe(0);
                expect(await readFile(join(rootPath, path), 'utf8')).toBe(broken);
                return;
            }
            await act(async () => { yamlWebView.draft = repaired; emit('docChanged', { doc: repaired }); });
            if (scenario !== 'enables Run after direct Save') {
                await screen.pressByTestIdAsync('workflow-repository-editor:steps');
                await waitForHomeGovernance(() => expect(body().props.draftStore.get().name).toBe(document.title));
                expect(body().props.description).toBe(document.description);
                const yamlAction = body().props.menuActions?.find(action => action.id === 'yaml');
                if (!yamlAction) throw new Error('Expected the YAML editor action');
                await act(async () => yamlAction.onSelect());
                await waitForHomeGovernance(() => expect(editor().props.value).toBe(repaired));
                // A remounted physical editor needs its own ready handshake.
                await act(async () => emit('ready', {}));
            }
            expect(reads).toEqual([{ workflow: controlWorkflow }, { workflow }]);
            expect(writes).toHaveLength(0);
            expect(rows.size).toBe(0);
            expect(await readFile(join(rootPath, path), 'utf8')).toBe(broken);
            if (scenario === 'refuses a real disk change before Save') {
                const external = await serializeWorkflowDocumentYamlV1({ ...document,
                    title: 'Externally changed title', description: 'External disk description' });
                await writeFile(join(rootPath, path), external);
                const modal = vi.spyOn(Modal, 'show');
                try {
                    await screen.pressByTestIdAsync('workflow-repository-editor:save');
                    await waitForHomeGovernance(() => expect(modal).toHaveBeenCalledWith(expect.objectContaining({
                        props: expect.objectContaining({ oldText: external, newText: repaired }),
                    })));
                    expect(writes).toEqual([{ workflow, expectedHash: originalDigest, yaml: repaired }]);
                    expect(writeFailures).toMatchObject([{ errorCode: 'currentness_conflict', details: { errorCode: 'hash_mismatch' } }]);
                    expect(editor().props.value).toBe(repaired);
                    const failure = () => screen.root.findAllByType(SurfaceStateCard).find(card => card.props.kind === 'error');
                    expect(failure()?.props.reason).toBe('workflows.save.conflictBody');
                    expect(await readFile(join(rootPath, path), 'utf8')).toBe(external);
                    expect(rows.size).toBe(0);
                    expect(reads).toEqual([{ workflow: controlWorkflow }, { workflow }, { workflow }]);
                    // Edited YAML has no Undo across Refresh, so Refresh says what is lost and asks.
                    const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValueOnce(false as never).mockResolvedValueOnce(true as never);
                    try {
                        await act(async () => { await failure()!.props.action!.onPress(); });
                        await waitForHomeGovernance(() => expect(confirm).toHaveBeenCalledWith('common.discardChanges', 'common.unsavedChangesWarning',
                            { confirmText: 'common.discard', cancelText: 'common.keepEditing', destructive: true }));
                        expect(editor().props.value).toBe(repaired);
                        await act(async () => { await failure()!.props.action!.onPress(); });
                        await waitForHomeGovernance(() => expect(editor().props.value).toBe(external));
                    } finally { confirm.mockRestore(); }
                } finally { modal.mockRestore(); }
                return;
            }
            await screen.pressByTestIdAsync('workflow-repository-editor:save');
            await waitForHomeGovernance(() => expect(writes).toEqual([{ workflow, expectedHash: originalDigest, yaml: repaired }]));
            await waitForHomeGovernance(async () => expect(await readFile(join(rootPath, path), 'utf8')).toBe(repaired));
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(SurfaceStateCard)
                .some(card => card.props.accessibilitySemantics === 'status')).toBe(true));
            expect(screen.root.findByProps({ testID: 'workflow-repository-editor:run' }).props.disabled).toBe(false);
            expect(reads).toEqual([{ workflow: controlWorkflow }, { workflow }]);
            if (scenario === 'enables Run after direct Save') {
                // The person's own saved file with nothing to choose starts on this one press.
                const editorState = workspace!.state;
                const editorTabId = editorState.groups[editorState.focusedGroupId]?.activeTabId;
                if (!editorTabId) throw new Error('Expected an active editor tab');
                await screen.pressByTestIdAsync('workflow-repository-editor:run');
                await waitForHomeGovernance(() => expect(startRequests()).toHaveLength(1));
                expect(startRequests()[0]).toMatchObject({ source: { kind: 'repo', workflow } });
                await waitForHomeGovernance(() => {
                    const state = workspace!.state;
                    const activeTabId = state.groups[state.focusedGroupId]?.activeTabId;
                    const runTab = activeTabId ? state.tabs[activeTabId] : undefined;
                    expect(runTab?.target.params).toMatchObject({ runId: startRequests()[0]!.runId });
                });
                await act(async () => {
                    const state = workspace!.state;
                    const activeTabId = state.groups[state.focusedGroupId]?.activeTabId;
                    if (!activeTabId) throw new Error('Expected an active run tab');
                    workspace!.navigationForTab(activeTabId).back();
                });
                await waitForHomeGovernance(() => {
                    const state = workspace!.state;
                    expect(state.groups[state.focusedGroupId]?.activeTabId).toBe(editorTabId);
                    expect(editor().props.value).toBe(repaired);
                });
                return;
            }
            await screen.update(<></>);
            await screen.update(render());
            await waitForHomeGovernance(() => expect(body().props.draftStore.get().name).toBe(document.title));
            expect(body().props.description).toBe(document.description);
        } finally {
            await screen.unmount();
            trustGet.mockRestore();
            trustPost.mockRestore();
            await rm(rootPath, { recursive: true, force: true });
        }
    });

    it.each(['yaml', 'compareFile'] as const)('uses %s on an unsaved repository draft without losing the JSON edit', async command => {
        const { Modal } = await import('@/modal');
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { storeRepositoryWorkflowTargetSeed } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
        const { serializeWorkflowDocumentYamlV1 } = await import('@happier-dev/protocol/workflows/workflowDocumentV1');
        const { WorkflowRepositoryEditorRoute } = await import('./WorkflowRepositoryEditor');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { CodeEditor } = await import('@/components/ui/code/editor/CodeEditor');
        const { WebView } = await import('react-native-webview');
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Account');
        const path = '.happier/workflows/switch.yaml';
        const workflow = `repo:${path}`;
        const project = { machineId: 'repository-machine', directory: '/repository' };
        const document = { kind: 'happier.workflow', version: 1, title: 'Checkout review',
            description: 'Review the worktree.', definition: savedAgentDefinition() } as const;
        const yaml = await serializeWorkflowDocumentYamlV1(document);
        let reads = 0;
        let diskMalformed = false;
        runBoundaries.set(new URL(appliedHome.serverUrl).origin, await answerExternalActionAccountForHome(home, appliedHome.serverId, {
            machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.get',
            failure: () => diskMalformed ? { errorCode: 'invalid_input', error: 'Invalid YAML', details: { yaml: 'version: [broken\n' } } : null,
            execute: () => {
                reads += 1;
                return { workflow, path, digest: 'a'.repeat(64), consent: 'review_required', document, yaml };
            },
        }));
        const screen = await renderScreen(<AppPaneProvider>
            <WorkflowRepositoryEditorRoute seedId={storeRepositoryWorkflowTargetSeed({ workflow, project }, lifetime)} lifetime={lifetime} />
        </AppPaneProvider>);
        try {
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(WorkflowEditorBody)).toHaveLength(1));
            const body = () => screen.root.findByType(WorkflowEditorBody);
            const yamlAction = () => {
                const action = body().props.menuActions?.find((action: { id: string }) => action.id === 'yaml');
                if (!action) throw new Error('Expected the YAML editor action');
                return action;
            };
            const editor = () => screen.root.findByType(CodeEditor);
            const draft = body().props.draftStore.get();
            await act(async () => body().props.onChange({ ...draft, blocks: [{ ...draft.blocks[0]!, id: 'visual-edit' }] }));
            expect(yamlAction()).toMatchObject({ disabled: false });
            await act(async () => yamlAction().onSelect());
            await waitForHomeGovernance(() => expect(editor().props.value).toContain('id: visual-edit'));
            expect(editor().props.value).toContain('title: Checkout review');
            expect(editor().props.value).toContain('description: Review the worktree.');
            const editedYaml = '# Uncommitted note\n' + editor().props.value.replace('id: visual-edit', 'id: yaml-edit');
            const emit = (type: 'ready' | 'docChanged', payload: Record<string, unknown>) => {
                invokeTestInstanceHandler(screen.root.findByType(WebView), 'onMessage', { nativeEvent: { data: JSON.stringify({ v: 1, type, payload }) } });
            };
            const invalidYaml = 'version: [broken\n';
            await act(async () => {
                emit('ready', {});
                yamlWebView.draft = invalidYaml;
                emit('docChanged', { doc: invalidYaml });
            });
            expect(editor().props.value).toBe(invalidYaml);
            await screen.pressByTestIdAsync('workflow-repository-editor:steps');
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(SurfaceStateCard)
                .some(card => card.props.kind === 'error')).toBe(true));
            expect(editor().props.value).toBe(invalidYaml);
            yamlWebView.draft = editedYaml;
            await screen.pressByTestIdAsync('workflow-repository-editor:steps');
            await waitForHomeGovernance(() => expect(body().props.draftStore.get().blocks[0]?.id).toBe('yaml-edit'));
            expect(body().props.saveStatus).toMatchObject({ kind: 'unsaved' });
            await act(async () => yamlAction().onSelect());
            await waitForHomeGovernance(() => expect(editor().props.value).toBe(editedYaml));
            await act(async () => emit('ready', {}));
            await screen.pressByTestIdAsync('workflow-repository-editor:steps');
            await waitForHomeGovernance(() => expect(body().props.draftStore.get().blocks[0]?.id).toBe('yaml-edit'));
            const incompleteJson = '{"amount":';
            const draftBeforeInputs = body().props.draftStore.get();
            const input = { name: 'payload', valueType: 'json', required: false } as const;
            await act(async () => body().props.onChange({ ...draftBeforeInputs, inputs: [
                { ...input, unresolvedDefaultText: incompleteJson },
            ] }));
            diskMalformed = command === 'compareFile';
            const selectedAction = body().props.menuActions?.find(action => action.id === command);
            if (!selectedAction) throw new Error('Expected the repository menu action');
            const modal = vi.spyOn(Modal, 'show');
            try {
                await act(async () => selectedAction.onSelect());
                await waitForHomeGovernance(() => {
                    expect(screen.getTextContent()).toContain('workflows.issue.fieldInvalid');
                });
                expect(modal).not.toHaveBeenCalledWith(expect.objectContaining({
                    props: expect.objectContaining({ newText: expect.stringContaining('.nan') }),
                }));
            } finally {
                modal.mockRestore();
            }
            expect(screen.root.findAllByType(CodeEditor)).toHaveLength(0);
            const defaultField = 'workflow-repository-editor-settings-drawer-input-0-default';
            expect((screen.findByTestId(defaultField) ?? screen.findByTestId(`${defaultField}-sheet`))?.props.value).toBe(incompleteJson);
            expect(screen.getTextContent()).toContain('workflows.inputs.wrongType');
            expect(body().props.draftStore.get().inputs).toEqual([{ ...input, unresolvedDefaultText: incompleteJson }]);
            await act(async () => body().props.onChange({ ...draftBeforeInputs, inputs: [{ ...input, default: null }] }));
            await act(async () => yamlAction().onSelect());
            await waitForHomeGovernance(() => expect(editor().props.value).toContain('default: null'));
            await act(async () => {
                yamlWebView.draft = editor().props.value;
                emit('ready', {});
            });
            await screen.pressByTestIdAsync('workflow-repository-editor:steps');
            await waitForHomeGovernance(() => expect(body().props.draftStore.get().inputs).toEqual([{ ...input, default: null }]));
            expect(reads).toBe(command === 'compareFile' ? 2 : 1);
        } finally {
            await screen.unmount();
        }
    });

    beforeEach(async () => {
        routeBoundary.resetParams?.();
        routeBoundary.pathname = '/workflows/new';
        routeBoundary.params = {};
        routeBoundary.platform = 'ios';
        routeBoundary.credentials = null;
        previousAppliedSnapshot = getAppliedActiveServerSnapshot();
        previousRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();
        installHomeGovernanceBoundaries(home);
        resetTeamsDirectoryEngineForTests(); resetTeamsSnapshotsForTests();
        await home.reset();
        runBoundaries.clear();
        runFailure = null;
        appliedHome.serverUrl = 'https://server-a.example';
        const restoredHome = await addComposerHome('Editor composer', appliedHome.serverUrl);
        appliedHome.serverId = restoredHome.id;
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const credentials = home.findByServerUrl(appliedHome.serverUrl)?.token;
        if (!credentials) throw new Error('Missing synthetic Account credential');
        routeBoundary.credentials = { token: credentials };
        const memory = createAuthoringMemoryHttpBoundary();
        const prepareRequest = apiSocket.createRequestForPreparedTarget.bind(apiSocket);
        vi.spyOn(apiSocket, 'createRequestForPreparedTarget').mockImplementation(target => {
            const request = prepareRequest(target);
            return async (path: string, init?: RequestInit) => await memory.handle(new URL(path, target.endpoint), init) ?? request(path, init);
        });
        // Restoration creates the real memory owner and captures its HTTP port.
        // Install that port before restoration, just as the application does.
        accountConnection = await restoreServerAccountForTest({ serverUrl: appliedHome.serverUrl,
            serverIdentityId: restoredHome.serverIdentityId,
            additionalRequestOrigins: ['https://workspace-peer.test', 'https://workflow.example'],
            accountId: 'account-a', credentials: routeBoundary.credentials, request: async (url, init) =>
                await runBoundaries.get(new URL(String(url)).origin)?.handle(new URL(String(url)), init) ?? home.request(url, init) });
        await (await import('@/sync/sync')).sync.awaitBootstrapForegroundAcquisition();
        viewport.width = 1280;
        const machine = createMachineFixture();
        const scope = { serverId: getActiveServerSnapshot().serverId, accountId: 'account-a' };
        getStorage().setState({ profileScope: scope,
            settingsScope: scope, isDataReady: true, isSessionDraftsReady: true,
            machines: { [machine.id]: machine }, machineListByServerId: {} });
        runStart.mockReset();
        runStart.mockImplementation(async () => { throw new Error('Fixture Machine is offline'); });
        home.answer(appliedHome.serverId, '/v3/automations', { body: { automations: [], nextCursor: null } });
        const automations = createWorkflowAutomationHttpBoundary();
        home.answer(appliedHome.serverId, 'POST /v3/automations/query', { select: async input => {
            const response = await automations.handle(new URL('/v3/automations/query', appliedHome.serverUrl),
                { method: 'POST', body: JSON.stringify(input) });
            if (!response) throw new Error('Expected the Automation query HTTP fixture');
            return { body: await response.json() };
        } });
        home.answer(appliedHome.serverId, '/v1/account/encryption/currentness', { body: {
            mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        } });
        const kvRows = new Map<string, { key: string; value: string | null; version: number }>();
        home.answer(appliedHome.serverId, 'GET /v1/kv/workspace%3Atabs%3Av1', { select: () => ({ body: kvRows.get('workspace:tabs:v1')
            ?? { key: 'workspace:tabs:v1', value: null, version: 0 } }) });
        home.answer(appliedHome.serverId, 'POST /v1/kv', { select: input => {
            if (!input || typeof input !== 'object' || !('mutations' in input) || !Array.isArray(input.mutations)) throw new Error('Expected a KV mutation');
            const results = input.mutations.map((row: unknown) => {
                if (!row || typeof row !== 'object' || !('key' in row) || typeof row.key !== 'string'
                    || !('value' in row) || (row.value !== null && typeof row.value !== 'string')) throw new Error('Expected a KV row');
                const version = (kvRows.get(row.key)?.version ?? 0) + 1;
                kvRows.set(row.key, { key: row.key, value: row.value, version });
                return { key: row.key, version };
            });
            return { body: { success: true, results } };
        } });
        await seedSavedDefinition('00000000-0000-4000-8000-000000000001');
    });
    afterEach(async () => {
        clearActiveUnsavedChangesGuard();
        await standardCleanup();
        await accountConnection?.dispose(); accountConnection = null;
        vi.unstubAllGlobals();
        publishAppliedActiveServerSnapshot(previousAppliedSnapshot, previousRuntimeAvailable);
        vi.restoreAllMocks();
    });

    it('requires session context before opening a habit from a direct example route', async () => {
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'new',
            exampleKey: 'notify-when-agent-waits' }} /></AppPaneProvider>);
        expect(screen.findByTestId('workflow-editor-starter-context')).not.toBeNull();
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        expect(screen.root.findAllByType(WorkflowEditorBody)).toHaveLength(0);
    });

    it.each([
        { source: 'input', edited: '/edited/hunt-repository', workspaceRefId: 'second-checkout' },
        { source: 'default', edited: '/prepared/hunt-repository/', workspaceRefId: 'first-checkout' },
    ])('submits the checkout binding for a prepared Hunt $source Cwd changed to $edited', async ({ source, edited, workspaceRefId }) => {
        const { resolveBuiltinWorkflowDefinitionV1 } = await import('@happier-dev/protocol/workflows/builtins/catalog');
        const { storeWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
        const { applyProjectAccountRowsFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const builtin = resolveBuiltinWorkflowDefinitionV1('repository-review')!.definition;
        const directory = '/prepared/hunt-repository';
        applyProjectAccountRowsFixture(getStorage(), { workspaceRefs: [
            { id: 'first-checkout', serverId: appliedHome.serverId, machineId: 'machine-1', rootPath: directory,
                label: null, createdAtMs: 1, lastOpenedAtMs: null },
            { id: 'second-checkout', serverId: appliedHome.serverId, machineId: 'machine-1', rootPath: '/edited/hunt-repository',
                label: null, createdAtMs: 1, lastOpenedAtMs: null },
        ] });
        const definition = source === 'default' ? { ...builtin, inputs: builtin.inputs.map(input => input.name === 'cwd'
            ? { ...input, required: false, default: directory } : input) } : builtin;
        const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed({ name: 'Prepared Hunt', definition,
            project: { machineId: 'machine-1', directory: '~' },
            inputValues: { reviewers: [{ kind: 'engine', engineId: 'clawpatch' }], instructions: 'Inspect the repository',
                ...(source === 'input' ? { cwd: directory } : {}) } });
        runStart.mockImplementation(async request => ({ admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId }) }));
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId }} /></AppPaneProvider>);
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const body = screen.root.findByType(WorkflowEditorBody);
        expect(body.props.projectTarget).toMatchObject({ machineId: 'machine-1', directory });
        await act(async () => { body.props.onChangeProjectTarget?.({ machineId: 'machine-1', directory, workspaceRefId: 'first-checkout' }); });
        await screen.pressByTestIdAsync('workflow-editor-run-now');
        const { WorkflowRunComposer } = await import('../run/WorkflowRunComposer');
        await vi.waitFor(() => expect(screen.root.findAllByType(WorkflowRunComposer)).toHaveLength(1));
        const composer = screen.root.findByType(WorkflowRunComposer);
        expect(composer.props.directory).toBe(directory);
        expect(composer.props.values.cwd).toBeUndefined();
        // U8 R10 item 4: the folder chip owns Cwd; it is not a second composer text field.
        expect(screen.findByTestId('new-session-composer-input')).toBeNull();
        expect(screen.findByTestId('workflow-start-where-chip-folder')).not.toBeNull();
        const changeDirectory = composer.props.onChangeDirectory;
        if (!changeDirectory) throw new Error('Expected the Hunt review to allow editing its folder');
        await act(async () => changeDirectory(edited));
        await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('workflow-run-inputs-run');
        await vi.waitFor(() => expect(runStart.mock.calls.map(([request, project]) => ({ inputs: request.inputs, project }))).toEqual([
            { inputs: expect.objectContaining({ cwd: edited }), project: { machineId: 'machine-1', directory: edited, workspaceRefId } },
        ]));
        await screen.unmount();
    });

    it.each(['notify-when-agent-waits', 'notify-when-session-blocked'] as const)('opens and saves the reminder habit %s', async key => {
        const { WORKFLOW_STARTER_EXAMPLES_V1, materializeWorkflowStarterExample } = await import('@happier-dev/protocol/workflows/builtins/examples');
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const { storeWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const session = createSessionFixture({ serverId: appliedHome.serverId });
        getStorage().setState({ sessions: { [session.id]: session },
            machineListByServerId: { ...getStorage().getState().machineListByServerId, [appliedHome.serverId]: Object.values(getStorage().getState().machines) } });
        const starter = WORKFLOW_STARTER_EXAMPLES_V1.find(entry => entry.key === key)!;
        const materialized = materializeWorkflowStarterExample(starter, {
            session: { sessionId: session.id, serverId: appliedHome.serverId, machineId: 'machine-1' },
        });
        if (materialized.status !== 'ready') throw new Error('Expected the reminder habit for this Session');
        const { definition, trigger, sessionTarget } = materialized.example;
        const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed({ name: 'Notify me', definition, trigger, sessionTarget });
        const automationHome = createWorkflowAutomationHttpBoundary();
        home.answer(appliedHome.serverId, 'POST /v3/automations', { select: async (_input, request) => {
            const response = await automationHome.handle(new URL(request.url), request.init);
            if (!response) throw new Error('Expected the Home Automation persistence boundary');
            return { status: response.status, body: await response.json() as unknown };
        } });
        const source = { kind: 'new' as const, definitionDraftSeedId };
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={source} /></AppPaneProvider>);
        try {
            const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
            const body = screen.root.findByType(WorkflowEditorBody);
            expect(body.props.projectTarget).toEqual({ machineId: 'machine-1', directory: '/Users/tester/project' });
            await openWhenItRuns(screen);
            expect(readWhenItRunsTriggers(screen).draft.adds).toMatchObject([{ trigger }]);
            await act(async () => screen.update(<AppPaneProvider><WorkflowEditorHostScreen source={{ ...source }} /></AppPaneProvider>));
            expect(readWhenItRunsTriggers(screen).draft.adds).toHaveLength(1);
            expectNoWorkflowWrites();

            await screen.pressByTestIdAsync('workflow-editor-save');
            await waitForHomeGovernance(() => expect(automationHome.creates).toHaveLength(1));
            const definitionId = automationHome.creates[0]?.workflowDefinitionId;
            if (!definitionId) throw new Error('Expected the reminder trigger to reference the saved Workflow');
            const saved = await getWorkflowDefinition({ definitionId });
            expect(saved.definition.blocks).toEqual(definition.blocks);
        } finally {
            await screen.unmount();
        }
    });

    it('undoes and redoes an inline habit, its trigger and placement as one editor change', async () => {
        const { WORKFLOW_STARTER_EXAMPLES_V1} = await import('@happier-dev/protocol/workflows/builtins/examples');
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const session = createSessionFixture({ serverId: appliedHome.serverId });
        getStorage().setState({ sessions: { [session.id]: session },
            machineListByServerId: { ...getStorage().getState().machineListByServerId, [appliedHome.serverId]: Object.values(getStorage().getState().machines) } });
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'new' }} /></AppPaneProvider>);
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { WorkflowBlockListEditor } = await import('../editor/WorkflowBlockListEditor');
        const body = screen.root.findByType(WorkflowEditorBody);
        const before = { draft: body.props.draftStore.get(), project: body.props.projectTarget };
        const example = WORKFLOW_STARTER_EXAMPLES_V1.find(entry => entry.key === 'test-after-every-turn')!;
        const onUseExample = screen.root.findByType(WorkflowBlockListEditor).props.onUseExample;
        if (onUseExample === undefined) throw new Error('Missing starter insertion handler');
        const readHistory = () => {
            const history = body.props.history;
            if (history === undefined) throw new Error('Missing workflow editor history');
            return history;
        };
        // The real picker consumer owns insertion; the real Host owns the history and trigger delta.
        await act(async () => onUseExample({ ...example,
            trigger: { kind: 'sessionLifecycle', enabled: true, sourceSessionId: session.id,
                events: ['parentTurnCompleted', 'parentTurnFailed', 'parentTurnCancelled'], policy: { kind: 'everyMatch' } },
            sessionTarget: { sessionId: session.id, machineId: 'machine-1' } }));
        expect(body.props.projectTarget).toEqual({ machineId: 'machine-1', directory: '/Users/tester/project' });
        await openWhenItRuns(screen);
        expect(readWhenItRunsTriggers(screen).draft.adds).toHaveLength(1);
        await act(async () => readHistory().undo());
        expect(body.props.draftStore.get()).toEqual(before.draft);
        expect(body.props.projectTarget).toEqual(before.project);
        expect(readWhenItRunsTriggers(screen).draft.adds).toHaveLength(0);
        await act(async () => readHistory().redo());
        expect(body.props.draftStore.get().blocks).toMatchObject([{ kind: 'action', actionId: 'machines.command.run' }]);
        expect(body.props.projectTarget).toEqual({ machineId: 'machine-1', directory: '/Users/tester/project' });
        expect(readWhenItRunsTriggers(screen).draft.adds).toHaveLength(1);
        expectNoWorkflowWrites();
    });

    it('shows a refused reading operand Save at the affected Workflow step', async () => {
        const { WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const definitionId = '8fab3a81-5e64-4000-8000-000000000076';
        const literal = <T,>(value: T) => ({ kind: 'literal' as const, value });
        await seedSavedDefinition(definitionId, createWorkflowDefinitionFixture({
            inputs: [{ name: 'reading', valueType: 'json', required: true }],
            blocks: [
                { kind: 'wait', id: 'review', document: { text: 'Review the reading', references: [], attachments: [] } },
                { kind: 'action', id: 'preview', name: 'Preview depot reading', actionId: WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1,
                    input: { source: { kind: 'input', name: 'reading' }, previewTo: literal(7_000_000_000),
                        threshold: literal(25), kind: literal('threshold'), seasonality: literal('none'), direction: literal('above') } },
            ],
        }));
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('workflow-editor-view:flow')).not.toBeNull());
            await screen.pressByTestIdAsync('workflow-editor-view:flow');
            const body = screen.findByType(WorkflowEditorBody);
            const draft = body.props.draftStore.get();
            await act(async () => body.props.onChange({ ...draft, blocks: draft.blocks.map((block: WorkflowBlock) =>
                block.kind === 'action' && block.id === 'preview' ? { ...block, input: { ...block.input,
                    source: literal({ action: { pluginId: 'example.dispatch-board', localId: 'read-series' },
                        inputs: { depot: 'west' }, measure: 'dispatched', unit: 'parcels', subject: 'west',
                        granularity: 'day', rangeInput: 'window' }) } } : block) }));
            await screen.pressByTestIdAsync('workflow-editor-save');
            await waitForHomeGovernance(() => expect(body.props.saveStatus?.kind).toBe('failed'));
            expect(definitionWrites()).toEqual([]);
            expect(screen.findByTestId('workflow-editor-flow-node-preview-issue')).not.toBeNull();
            expect(screen.findByTestId('workflow-editor-flow-node-review-issue')).toBeNull();
            expect(screen.findByTestId('workflow-editor-save-retry')).not.toBeNull();
            expect(screen.findByTestId('workflow-editor-save-retry')?.props.disabled).not.toBe(true);
        } finally {
            await screen.unmount();
        }
    });

    it('saves an above-50 Data View alert and reopens its fixed limit', async () => {
        const { NOTIFICATION_NOTIFY_ME_ACTION_ID } = await import('@happier-dev/protocol/actions/notificationConfigurationActionIds');
        const { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const { formatQualifiedPluginActionId } = await import('@happier-dev/protocol/plugins/actions/invocation');
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const { WorkflowBlockListEditor } = await import('../editor/WorkflowBlockListEditor');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const definitionId = '8fab3a81-5e64-4000-8000-000000000075';
        await seedSavedDefinition(definitionId, createWorkflowDefinitionFixture({ blocks: [
            { kind: 'action', id: 'series', actionId: formatQualifiedPluginActionId(WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1),
                input: { viewRef: { kind: 'literal', value: { artifactId: 'query-time-view', revision: { headerVersion: 1, bodyVersion: 1 } } },
                    range: { kind: 'metric_series_range', granularity: 'day', seasonality: 'none', previewDays: 30 } } },
            { kind: 'action', id: 'notice', actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID,
                input: { message: { kind: 'literal', value: 'Average query time is high' } } },
        ] }));
        const prefix = 'workflow-editor-inspector-condition';
        const open = async () => {
            const screen = await renderScreen(<AppPaneProvider>
                <WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} />
            </AppPaneProvider>);
            await waitForHomeGovernance(() => expect(screen.findAllByType(WorkflowBlockListEditor).length).toBeGreaterThan(0));
            await act(async () => screen.findAllByType(WorkflowBlockListEditor)[0]!.props.onCustomize('notice', React.createRef()));
            await screen.pressByTestIdAsync('workflow-editor-inspector-only-when');
            return screen;
        };
        const screen = await open();
        try {
            await screen.pressByTestIdAsync(`${prefix}-add-threshold`);
            const series = screen.findAllByType(DropdownMenu).find(node => node.props.testID === `${prefix}-anomaly-series`)!;
            const item = series.props.items.find((candidate: { id: string }) => candidate.id.includes('"blockId":"series"'));
            if (!item) throw new Error('Expected the saved View series in the picker');
            await act(async () => series.props.onSelect(item.id));
            expect(screen.findByTestId(`${prefix}-apply-threshold`)).toBeNull();
            await screen.pressByTestIdAsync(`${prefix}-threshold-direction:above`);
            await act(async () => screen.changeTextByTestId(`${prefix}-threshold-value`, '50'));
            await screen.pressByTestIdAsync(`${prefix}-apply-threshold`);
            await screen.pressByTestIdAsync('workflow-editor-save');
            await waitForHomeGovernance(() => expect(definitionWrites()).toHaveLength(1));
            const saved = await getWorkflowDefinition({ definitionId });
            expect(saved.definition.blocks[1]).toMatchObject({ onlyWhen: { kind: 'threshold', direction: 'above', threshold: 50,
                series: { producer: { blockId: 'series' } } } });
        } finally {
            await screen.unmount();
        }
        const reopened = await open();
        try {
            expect(reopened.findByTestId(`${prefix}-threshold-value`)?.props.value).toBe('50');
            expect(reopened.getTextContent()).toContain('workflows.bi.scheduledAbove');
            expect(reopened.findByTestId(`${prefix}-anomaly-score`)).toBeNull();
            expect(reopened.findByTestId(`${prefix}-anomaly-min-absolute`)).toBeNull();
            expect(reopened.findByTestId(`${prefix}-anomaly-seasonality`)).toBeNull();
            expect(reopened.findByTestId(`${prefix}-anomaly-cooldown`)).not.toBeNull();
            expect(reopened.findByTestId(`${prefix}-preview-anomaly`)).not.toBeNull();
        } finally {
            await reopened.unmount();
        }
    });

    it.each([
        { kind: 'threshold' as const, direction: 'above' as const, threshold: 50, field: 'threshold-value', completed: '-5',
            saved: { direction: 'below', threshold: -5 } },
        { kind: 'percent_change' as const, direction: 'increase' as const, percentThreshold: 25, minAbsoluteChange: 0, minPercentChange: 0,
            field: 'percent-threshold', completed: '12.5', saved: { percentThreshold: 12.5 } },
        { kind: 'anomaly' as const, robustScoreThreshold: 3, minAbsoluteChange: 0, minPercentChange: 0,
            field: 'anomaly-score', completed: '2.5', saved: { robustScoreThreshold: 2.5 } },
    ])('refuses to save a cleared or unfinished $kind limit after leaving the field', async ({ field, completed, saved, ...limit }) => {
        const { NOTIFICATION_NOTIFY_ME_ACTION_ID } = await import('@happier-dev/protocol/actions/notificationConfigurationActionIds');
        const { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const { formatQualifiedPluginActionId } = await import('@happier-dev/protocol/plugins/actions/invocation');
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const { WorkflowBlockListEditor } = await import('../editor/WorkflowBlockListEditor');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const definitionId = '8fab3a81-5e64-4000-8000-000000000076';
        const onlyWhen = { ...limit, series: { kind: 'result' as const, producer: { blockId: 'series', scope: { kind: 'current' as const } }, path: [] },
            seasonality: 'none' as const, cooldownMs: 0 };
        await seedSavedDefinition(definitionId, createWorkflowDefinitionFixture({ blocks: [
            { kind: 'action', id: 'series', actionId: formatQualifiedPluginActionId(WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1),
                input: { viewRef: { kind: 'literal', value: { artifactId: 'query-time-view', revision: { headerVersion: 1, bodyVersion: 1 } } },
                    range: { kind: 'metric_series_range', granularity: 'day', seasonality: 'none', previewDays: 30 } } },
            { kind: 'action', id: 'notice', actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID, onlyWhen,
                input: { message: { kind: 'literal', value: 'Average query time is high' } } },
        ] }));
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>);
        try {
            await waitForHomeGovernance(() => expect(screen.findAllByType(WorkflowBlockListEditor).length).toBeGreaterThan(0));
            await act(async () => screen.findAllByType(WorkflowBlockListEditor)[0]!.props.onCustomize('notice', React.createRef()));
            await screen.pressByTestIdAsync('workflow-editor-inspector-only-when');
            const prefix = 'workflow-editor-inspector-condition';
            const fieldId = `${prefix}-${field}`;
            const type = (text: string) => act(async () => screen.changeTextByTestId(fieldId, text));
            const blur = () => act(async () => screen.findHostByTestId(fieldId)?.props.onBlur?.({ nativeEvent: {} }));
            await type('');
            await blur();
            if (onlyWhen.kind === 'threshold') await screen.pressByTestIdAsync(`${prefix}-threshold-direction:below`);
            else await act(async () => {
                const body = screen.findByType(WorkflowEditorBody);
                body.props.onChange({ ...body.props.draftStore.get(), name: 'Changed title' });
            });
            const actions = screen.findByType(WorkflowEditorBody).props.mountedDraftActions!;
            for (const unfinished of ['', '-']) {
                await type(unfinished);
                await blur();
                await act(async () => {
                    expect(await actions.execute('workflow.authoring.draft.save', {})).toMatchObject({ status: 'refused' });
                });
                expect(definitionWrites()).toHaveLength(0);
                expect(screen.findHostByTestId(fieldId)?.props.value).toBe(unfinished);
            }
            if (onlyWhen.kind === 'threshold') {
                for (const partial of ['-', '-0', '-0.', '-0.5']) {
                    await type(partial);
                    expect(screen.findHostByTestId(fieldId)?.props.value).toBe(partial);
                    await blur();
                    expect(screen.findHostByTestId(fieldId)?.props.value).toBe(partial);
                }
            }
            await type(completed);
            await blur();
            await act(async () => {
                expect(await actions.execute('workflow.authoring.draft.save', {})).toMatchObject({ status: 'applied' });
            });
            await waitForHomeGovernance(() => expect(definitionWrites()).toHaveLength(1));
            const definition = await getWorkflowDefinition({ definitionId });
            expect(definition.definition.blocks[1]).toMatchObject({ onlyWhen: { kind: onlyWhen.kind, ...saved } });
        } finally {
            await screen.unmount();
        }
    });

    it.each(['', '-', '.'])('refuses to save a number comparison left at %j', async (unfinished) => {
        const { WorkflowBlockListEditor } = await import('../editor/WorkflowBlockListEditor');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const definitionId = '8fab3a81-5e64-4000-8000-000000000077';
        await seedSavedDefinition(definitionId, createWorkflowDefinitionFixture({
            inputs: [{ name: 'count', valueType: 'number', required: true }],
            blocks: [{ kind: 'if', id: 'check', when: { kind: 'compare', operator: 'gt', left: { kind: 'input', name: 'count' },
                right: { kind: 'literal', value: 5 } }, then: [{ kind: 'finish', id: 'end', outcome: 'no_work' }], otherwise: [] }] }));
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>);
        try {
            await waitForHomeGovernance(() => expect(screen.findAllByType(WorkflowBlockListEditor).length).toBeGreaterThan(0));
            const body = () => screen.findByType(WorkflowEditorBody);
            const current: WorkflowEditorDraft = body().props.draftStore.get();
            await act(async () => {
                body().props.onChange({ ...current, blocks: current.blocks.map(block =>
                    block.kind === 'if' && block.id === 'check' && block.when.kind === 'compare'
                        ? { ...block, when: { ...block.when, right: { kind: 'literal', value: unfinished } } } : block) });
            });
            await act(async () => {
                expect(await body().props.mountedDraftActions!.execute('workflow.authoring.draft.save', {})).toMatchObject({ status: 'refused' });
            });
            expect(definitionWrites()).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it('recovers a trigger-only example insertion after reopening the saved Workflow', async () => {
        const definitionId = '8fab3a81-5e64-4000-8000-000000000009';
        await seedSavedDefinition(definitionId);
        const source = { kind: 'saved' as const, definitionId };
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={source} /></AppPaneProvider>);
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        await openWhenItRuns(screen);
        await waitForHomeGovernance(() => {
            const body = screen.root.findByType(WorkflowEditorBody);
            expect(body.props.draftStore.get().name).toBe('Saved draft');
            expect(readWhenItRunsTriggers(screen).status).toBe('ready');
        });
        const draft = screen.root.findByType(WorkflowEditorBody).props.draftStore.get();
        const schedule = { kind: 'schedule' as const, enabled: false,
            schedule: { kind: 'once' as const, scheduledAt: 1800000000000 } };
        const onUseExample = screen.root.findByType(WorkflowEditorBody).props.onUseExample;
        if (onUseExample === undefined) throw new Error('Missing starter insertion handler');
        await act(async () => onUseExample({
            before: draft, draft, rootIds: [], inputNames: [], replacedPlaceholder: false, trigger: schedule,
        }));
        expect(readWhenItRunsTriggers(screen).draft.adds)
            .toMatchObject([{ trigger: schedule }]);
        // Observe the actual device-storage handoff before reopening: a clean-baseline
        // deletion must fail here, rather than timing out waiting for absent recovery.
        const storage = getPersistenceStorage();
        const keys = storage.getAllKeys().filter(key => key.startsWith(WORKFLOW_DEVICE_DRAFT_PREFIX) && key.includes(definitionId));
        expect(keys).toHaveLength(1);
        expect(JSON.parse(storage.getString(keys[0])!)).toMatchObject({
            snapshot: { triggers: { rows: [{ trigger: schedule }] } },
        });
        await screen.unmount();
        const reopened = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={source} /></AppPaneProvider>);
        await openWhenItRuns(reopened);
        await waitForHomeGovernance(() => {
            const body = reopened.root.findByType(WorkflowEditorBody);
            expect(body.props.draftStore.get().name).toBe(draft.name);
            expect(readWhenItRunsTriggers(reopened).status).toBe('ready');
        });
        expect(readWhenItRunsTriggers(reopened).draft.adds)
            .toMatchObject([{ trigger: schedule }]);
        expect(reopened.root.findByType(WorkflowEditorBody).props.draftStore.get()).toMatchObject({ name: draft.name, blocks: draft.blocks });
        expectNoWorkflowWrites();
    });

    it.each(['owner', 'edit'] as const)('Test run tests the page in place as %s and saves nothing', async (access) => {
        const endpoint = runBoundaries.get(new URL(appliedHome.serverUrl).origin);
        if (!endpoint) throw new Error('Missing Workflow start fixture');
        const machine = endpoint.machine;
        home.answer(appliedHome.serverId, `GET /v1/machines/${machine.id}/access`, { body: {
            machineId: machine.id, custodian: machine.access.custodian, access: machine.access,
            canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
        } });
        const definitionId = '8fab3a81-5e64-4000-8000-000000000001';
        const definition = createWorkflowDefinitionFixture({ inputs: [], blocks: [{ kind: 'wait', id: 'review',
            document: { text: 'Saved contents', references: [], attachments: [] } }] });
        await seedSavedDefinition(definitionId, definition, 'Saved draft', access);
        runStart.mockImplementation(async (request) => {
            return { admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId, sourceArtifactId: definitionId }) };
        });
        home.answer(appliedHome.serverId, storageRoute, { select: async input => {
            if (!input || typeof input !== 'object' || !('operation' in input)) throw new Error('Expected a storage request');
            const { operation, ...storageFields } = input;
            const { progressEnvelopes: _progress, pageByteLimit: _budget, retainedHistory: _history, ...fields } = storageFields as Record<string, unknown>;
            if (operation === 'invocations.list') {
                const request = WorkflowInvocationListRequestV1Schema.parse(fields);
                const root = createWorkflowInvocationIndexFixture({ id: 'root', runId: request.runId, lifecycle: 'completed', contentRevision: '1' });
                const leaf = createWorkflowInvocationIndexFixture({ id: 'review', runId: request.runId, parentRecordId: root.id,
                    sequence: '1', lifecycle: 'completed', contentRevision: '1', updatedAt: '2026-09-08T10:00:02.000Z' });
                const index = request.cursor === undefined && request.invocationId === undefined ? root : leaf;
                const detail = (await import('@happier-dev/protocol/workflows/workflowProgressV1')).WorkflowInvocationDetailV1Schema.parse({ index, parentRevision: 1,
                    progress: { kind: 'happier.workflow-progress.v1', blockKind: index === root ? 'root' : 'wait',
                        invocationPath: { blockId: index === root ? '$root' : 'review', scope: [] }, attempt: '0',
                        logicalInvocationRecordId: index.id, ...(index === root ? {} : { result: 'Saved result' }) } });
                return { body: { invocations: [index], parentRevision: 1, keyCensus: runKeyCensus(request.runId),
                    ...(_progress === true ? { progressEnvelopesByInvocationId: { [index.id]: storedProgress(detail, 'account-a') } } : {}),
                    ...(index === root ? { nextCursor: 'second-page' } : {}) } };
            }
            if (operation === 'run-key.census' && 'runId' in fields && typeof fields.runId === 'string') return { body: runKeyCensus(fields.runId) };
            throw new Error(`Unexpected test-run storage request: ${String(operation)}`);
        } });
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const body = screen.root.findByType(WorkflowEditorBody);
        const readWait = () => {
            const block = body.props.draftStore.get().blocks[0];
            if (block?.kind !== 'wait') throw new Error('Expected the saved Wait step');
            return block;
        };
        const changeWhere = body.props.onChangeProjectTarget;
        if (!changeWhere) throw new Error('Expected the editor target control');
        await act(async () => {
            body.props.onChange({ ...body.props.draftStore.get(), blocks: [{ ...readWait(), document: {
                text: 'Unsaved changes', references: [], attachments: [],
            } }] });
            changeWhere({ machineId: 'machine-1', directory: '/repo' });
        });
        await screen.pressByTestIdAsync('workflow-editor-view:flow');
        expect(screen.findHostByTestId('workflow-editor-flow-node-review')).not.toBeNull();
        const { router } = await import('expo-router');
        vi.mocked(router.push).mockClear();
        await screen.pressByTestIdAsync('workflow-editor-test-run');
        if (access === 'edit') {
            await act(async () => { reportPopoverContentLayout(screen, { width: 520, height: 320 }); });
            const start = await vi.waitFor(() => {
                const button = screen.findHostByTestId('workflow-run-inputs-run');
                expect(button?.props.disabled).toBe(false);
                return button!;
            });
            expect(startRequests()).toHaveLength(0);
            await act(async () => { invokeTestInstanceHandler(start, 'onPress'); });
        }
        await waitForHomeGovernance(() => expect(startRequests()).toHaveLength(1));
        expect(startRequests()[0]).toMatchObject({
            source: { kind: 'inline', sourceArtifactId: definitionId, definition: { blocks: [{ id: 'review', document: { text: 'Unsaved changes' } }] } },
        });
        expect(readWait().document.text).toBe('Unsaved changes');
        expect(router.push).not.toHaveBeenCalled();
        expect(definitionWrites()).toHaveLength(0);
        await waitForHomeGovernance(() => {
            expect(home.requestsFor(storageRoute).map(request => request.input)).toContainEqual(
                expect.objectContaining({ operation: 'invocations.list', cursor: 'second-page' }),
            );
        });
        expect(home.requestsFor(storageRoute).map(request => request.input)).not.toContainEqual(
            expect.objectContaining({ operation: 'invocations.list', progressEnvelopes: true }),
        );
        await screen.pressByTestIdAsync('workflow-editor-view:steps');
        await vi.waitFor(() => expect(screen.findByTestId('workflow-editor-test-review-status')).not.toBeNull());
        await vi.waitFor(() => expect(screen.findByTestId('workflow-editor-test-review-duration')).not.toBeNull());
        expect(screen.findByTestId('workflow-editor-test-review-output-body')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Saved result');
        expect(home.requestsFor(storageRoute).map(request => request.input).filter(input => input && typeof input === 'object'
            && 'operation' in input && input.operation === 'invocations.list')).toEqual([
            expect.objectContaining({ knownContentRevisions: {} }),
            expect.objectContaining({ knownContentRevisions: {}, cursor: 'second-page' }),
            expect.objectContaining({ progressEnvelopes: true, invocationId: 'review' }),
        ]);
        expect(home.requestsFor(storageRoute).filter(({ input }) => input && typeof input === 'object'
            && 'operation' in input && input.operation === 'invocations.get')).toHaveLength(0);
        await screen.pressByTestIdAsync('workflow-editor-test-review-open');
        expect(router.push).toHaveBeenLastCalledWith(`/workflows/runs/${startRequests()[0]!.runId}?invocationId=review&serverId=${encodeURIComponent(getStorage().getState().profileScope!.serverId)}`);
    });

    it('tests a step no Run has reached with the last result of the step it reads, past an unfinished later step', async () => {
        const definitionId = '8fab3a81-5e64-4000-8000-000000000017';
        const check = { kind: 'code' as const, id: 'check', name: 'Check', input: [], code: 'return "Two issues";' };
        const definition = createWorkflowDefinitionFixture({ inputs: [], blocks: [check,
            { kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: {
                message: { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: [] } } }] });
        await seedSavedDefinition(definitionId, definition);
        runStart.mockImplementation(async (request) => {
            return { admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId, sourceArtifactId: definitionId }) };
        });
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const body = screen.root.findByType(WorkflowEditorBody);
        await act(async () => {
            body.props.onChangeProjectTarget?.({ machineId: 'machine-1', directory: '/repo' });
            body.props.onChange({ ...body.props.draftStore.get(), blocks: [...body.props.draftStore.get().blocks,
                { kind: 'step', id: 'later', document: { text: '', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] });
        });
        const fromOccurrencePath = { blockId: 'notify', scope: [] };
        const lastResults = [{ occurrencePath: { blockId: 'check', scope: [] }, output: 'Two issues' }];
        await act(async () => { body.props.onTestStep?.({ fromOccurrencePath, mockOutputs: lastResults, lastResults }); });
        await waitForHomeGovernance(() => expect(startRequests()).toHaveLength(1));
        const source = startRequests()[0]?.source;
        expect(source).toMatchObject({ kind: 'inline', testStep: { fromOccurrencePath, mockOutputs: lastResults } });
        expect(source).toMatchObject({ definition: { blocks: [{ id: 'check' }, { id: 'notify' }] } });
        await vi.waitFor(() => expect(body.props.testStepSource).toMatchObject({ fromOccurrencePath, lastResults }));
        // The unfinished step still belongs to the workflow being edited.
        expect(body.props.draftStore.get().blocks).toHaveLength(3);
    });

    it.each(['completed', 'failed', 'reading', 'optional reading', 'reading with a seed and pin'] as const)('uses the inspected producer for Test step after %s', async outcome => {
        const definitionId = '8fab3a81-5e64-4000-8000-000000000057';
        const project = { machineId: 'machine-1', directory: '/repo' };
        const reportsReading = outcome.includes('reading');
        const seedWithPin = outcome === 'reading with a seed and pin';
        const producer: WorkflowBlock = reportsReading ? {
            kind: 'action', id: 'check', actionId: MACHINES_COMMAND_RUN_ACTION_ID_V1,
            report: { kind: 'reading' }, input: { command: { kind: 'literal', value: 'echo reading' } },
        } : { kind: 'code', id: 'check', input: [], code: 'return "Fresh result";' };
        const path = { blockId: producer.id, scope: [] };
        const result = { kind: 'result', producer: { blockId: producer.id, scope: { kind: 'current' } },
            path: reportsReading ? ['reading'] : [] } as const;
        const consumer: WorkflowBlock = outcome === 'optional reading'
            ? { kind: 'action', id: 'consume', actionId: MACHINES_COMMAND_RUN_ACTION_ID_V1,
                input: { command: { kind: 'literal', value: 'echo optional' }, stdin: { ...result, optional: true } } }
            : { kind: 'code', id: 'consume', input: [result], code: 'return input[0];' };
        const definition = createWorkflowDefinitionFixture({ inputs: [], blocks: [producer, consumer] });
        await seedSavedDefinition(definitionId, definition);
        const runs = [
            createWorkflowRunSummaryFixture({ id: '8fab3a81-5e64-4000-8000-000000000058',
                origin: { kind: 'direct' }, sourceArtifactId: definitionId }),
            createWorkflowRunSummaryFixture({ id: '8fab3a81-5e64-4000-8000-000000000059',
                state: 'succeeded', workflowCustodyState: 'settled', origin: { kind: 'direct' }, sourceArtifactId: definitionId }),
        ];
        const accepted = await Promise.all(runs.map(run => acceptedStorage({ run, definition, authoredDefinition: definition,
            callerAccess: { canEdit: true }, checkpoint: null, acceptedContext: { startedBy: 'user', source: { kind: 'inline' },
                inputs: {}, machineId: project.machineId, executionTarget: { kind: 'session' }, origin: { kind: 'direct' },
                materializedLeaves: [], frozenChildren: {}, workspaceTarget: { project: { ...project, checkoutRootPath: project.directory } } } })));
        const [latest, earlier] = runs;
        let advanced = false;
        home.answer(appliedHome.serverId, storageRoute, { select: input => {
            if (!input || typeof input !== 'object' || !('operation' in input)) throw new Error('Expected Workflow storage request');
            if (input.operation === 'summaries') {
                const recent = runs.map(run => ({ runId: run.id, state: run.state, workflowCustodyState: run.workflowCustodyState,
                    attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false }));
                return { body: { summaries: [{ sourceArtifactId: definitionId, lastRun: {
                    ...recent[0], canEdit: true, createdAt: latest.createdAt, startedAt: latest.createdAt, finishedAt: null,
                }, recent, needsYouCount: 0, needsYouRunId: null }], remainingSourceArtifactIds: [] } };
            }
            if (!('runId' in input)) throw new Error('Expected a Run id');
            const run = input.runId === latest.id ? latest : earlier;
            if (input.operation === 'get') return { body: accepted[runs.indexOf(run)] };
            if (input.operation === 'run-key.census') return { body: runKeyCensus(run.id) };
            if (input.operation !== 'invocations.list') throw new Error(`Unexpected Workflow operation: ${String(input.operation)}`);
            const current = run === latest;
            const parentRevision = current && advanced ? 2 : 1;
            const root = createWorkflowInvocationIndexFixture({ id: 'root', runId: run.id, lifecycle: current ? 'running' : 'completed' });
            const check = createWorkflowInvocationIndexFixture({ id: 'check', runId: run.id, parentRecordId: root.id, sequence: '1',
                memberOrdinal: '0', contentRevision: String(parentRevision),
                lifecycle: !current || reportsReading ? 'completed' : !advanced ? 'running' : outcome === 'failed' ? 'failed' : 'completed' });
            const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: producer.kind,
                invocationPath: path, logicalInvocationRecordId: check.id, attempt: check.attempt,
                ...(check.lifecycle === 'completed' ? { result: reportsReading ? { reading: 'Ordinary output' }
                    : current ? 'Fresh result' : 'Older result' } : {}),
                ...(reportsReading && { reading: {
                    reading: { kind: 'value', measure: current ? 'Latest measurement' : 'Prior measurement', subject: 'Page', unit: 's', value: 3.8,
                        coverage: 'complete', period: { from: 1, to: 2 } },
                    source: { revision: '2c6a5cb', environment: 'local', runner: 'computer',
                        invocation: { runId: run.id, invocationRecordId: check.id, invocationAttempt: check.attempt } },
                } }),
            });
            const consume = !current && seedWithPin ? createWorkflowInvocationIndexFixture({
                id: 'consume', runId: run.id, parentRecordId: root.id, sequence: '2', memberOrdinal: '1', lifecycle: 'completed',
            }) : undefined;
            if ('progressEnvelopes' in input && input.progressEnvelopes === true) {
                if (consume && 'invocationId' in input && input.invocationId === consume.id) {
                    const consumerProgress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
                        blockKind: 'code', invocationPath: { blockId: 'consume', scope: [] }, logicalInvocationRecordId: consume.id,
                        attempt: consume.attempt, result: 'Prior consumption' });
                    return { body: { invocations: [consume], parentRevision, keyCensus: runKeyCensus(run.id),
                        progressEnvelopesByInvocationId: { [consume.id]: storedProgress({ index: consume, parentRevision, progress: consumerProgress }, 'account-a') } } };
                }
                return { body: { invocations: [check], parentRevision, keyCensus: runKeyCensus(run.id),
                    progressEnvelopesByInvocationId: { [check.id]: storedProgress({ index: check, parentRevision, progress }, 'account-a') } } };
            }
            return { body: { invocations: consume ? [root, check, consume] : [root, check], parentRevision, keyCensus: runKeyCensus(run.id) } };
        } });
        runStart.mockImplementation(async request => ({ admission: 'created',
            run: createWorkflowRunSummaryFixture({ id: request.runId, sourceArtifactId: definitionId }) }));
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        const { WorkflowStepIoOverlay } = await import('../editor/stepIo/WorkflowStepIoOverlay');
        let pinScope: React.ComponentProps<typeof WorkflowStepIoOverlay>['pinScope'] = null;
        const { pinWorkflowOutput, unpinWorkflowOutput } = await import('@/sync/domains/workflows/workflowPinnedOutputs');
        try {
            await screen.pressByTestIdAsync('workflow-editor-view:flow');
            await screen.pressByTestIdAsync('workflow-editor-flow-node-consume');
            const io = 'workflow-editor-step-io';
            const testStep = `${io}-test-step`;
            const bodyRead = (runId: string) => home.requestsFor(storageRoute).map(request => request.input)
                .some(input => input && typeof input === 'object' && 'runId' in input && input.runId === runId
                    && 'progressEnvelopes' in input && input.progressEnvelopes === true);
            await waitForHomeGovernance(() => {
                if (!reportsReading) expect(bodyRead(earlier.id)).toBe(true);
                expect(screen.findByTestId(testStep)?.props.disabled).toBe(false);
            });
            if (reportsReading) {
                if (screen.findByTestId(`${io}-tabs:input`)) await screen.pressByTestIdAsync(`${io}-tabs:input`);
                await screen.pressByTestIdAsync(`${io}-input-mode:values`);
                await waitForHomeGovernance(() => expect(bodyRead(latest.id)).toBe(true));
                await vi.waitFor(() => expect(screen.getTextContent()).toContain('Latest measurement'));
                if (seedWithPin) {
                    const select = async (id: string, measurement: string) => {
                        await act(async () => screen.root.findByType(WorkflowStepIoOverlay).props.onSelectRun(id));
                        await vi.waitFor(() => {
                            expect(screen.getTextContent()).toContain(measurement);
                            expect(screen.findByTestId(testStep)?.props.disabled).toBe(false);
                        });
                    };
                    await select(earlier.id, 'Prior measurement');
                    const scope = screen.root.findByType(WorkflowStepIoOverlay).props.pinScope;
                    if (!scope) throw new Error('Expected the editor pin scope');
                    pinScope = scope;
                    await act(async () => pinWorkflowOutput(scope.scope, scope.workflowId, {
                        occurrencePath: path, output: { reading: 'Ordinary pin' },
                    }));
                    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Ordinary pin'));
                    expect(screen.getTextContent()).not.toContain('Prior measurement');
                    await screen.pressByTestIdAsync(testStep);
                    expect(screen.getTextContent()).toContain('workflows.run.stepIo.testNeedsResult');
                    expect(startRequests()).toHaveLength(0);
                    await act(async () => unpinWorkflowOutput(scope.scope, scope.workflowId, path));
                    await select(latest.id, 'Latest measurement');
                    await screen.pressByTestIdAsync(testStep);
                    expect(screen.getTextContent()).toContain('workflows.run.stepIo.testNeedsResult');
                    expect(startRequests()).toHaveLength(0);
                    await select(earlier.id, 'Prior measurement');
                }
            } else {
                advanced = true;
                const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
                await act(async () => publishHomeAccountChange(appliedHome.serverId, [`workflow-run:${latest.id}`]));
                await waitForHomeGovernance(() => expect(
                    getStorage().getState().workflowRunInvocationsByRunId[workflowRunStoreKey(latest.id)]?.factsById.check?.lifecycle,
                ).toBe(outcome));
                await vi.waitFor(() => expect(screen.findByTestId(testStep)?.props.disabled).toBe(false));
            }
            await screen.pressByTestIdAsync(testStep);
            if (outcome === 'failed' || outcome === 'reading') {
                expect(screen.getTextContent()).toContain('workflows.run.stepIo.testNeedsResult');
                expect(startRequests()).toHaveLength(0);
                return;
            }
            const start = 'workflow-run-inputs-run';
            const review = screen.findByTestId(start);
            if (review) await screen.pressByTestIdAsync(start);
            await waitForHomeGovernance(() => expect(startRequests()).toHaveLength(1));
            const source = startRequests()[0]?.source;
            if (reportsReading) {
                expect(source).not.toHaveProperty('testStep.mockOutputs');
                if (seedWithPin) expect(source).toHaveProperty('testStep.seed', { seededFromRunId: earlier.id, sourceAttemptId: 'consume' });
                else expect(source).not.toHaveProperty('testStep.seed');
            } else {
                expect(source).toMatchObject({
                    testStep: { fromOccurrencePath: { blockId: 'consume', scope: [] }, mockOutputs: [{ occurrencePath: path, output: 'Fresh result' }] },
                });
            }
        } finally {
            if (pinScope) unpinWorkflowOutput(pinScope.scope, pinScope.workflowId, path);
            await screen.unmount();
        }
    });

    it('starts Test step from the selected occurrence with only earlier pins as mock outputs', async () => {
        const definitionId = '8fab3a81-5e64-4000-8000-000000000003';
        const definition = createWorkflowDefinitionFixture({ inputs: [], blocks: [
            { kind: 'wait', id: 'prepare', document: { text: 'Prepare input', references: [], attachments: [] } },
            { kind: 'wait', id: 'review', document: { text: 'Review input', references: [], attachments: [] } },
        ] });
        await seedSavedDefinition(definitionId, definition);
        runStart.mockImplementation(async (request) => {
            return { admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId, sourceArtifactId: definitionId }) };
        });
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const body = screen.root.findByType(WorkflowEditorBody);
        // The editor's active Home Account: where this device keeps the workflow's pins.
        const scope = { serverId: getActiveServerSnapshot().serverId, accountId: 'account-a' };
        // A pin is device-local editor state: it reaches the server only inside this start request.
        const { pinWorkflowOutput, unpinWorkflowOutput } = await import('@/sync/domains/workflows/workflowPinnedOutputs');
        const earlierPin = { occurrencePath: { blockId: 'prepare', scope: [] }, output: 'Prepared input' };
        const selectedPin = { occurrencePath: { blockId: 'review', scope: [] }, output: { approved: true, note: 'Looks right' } };
        await act(async () => {
            pinWorkflowOutput(scope, definitionId, earlierPin);
            pinWorkflowOutput(scope, definitionId, selectedPin);
        });
        try {
            const changeWhere = body.props.onChangeProjectTarget;
            if (!changeWhere) throw new Error('Expected the editor target control');
            await act(async () => { changeWhere({ machineId: 'machine-1', directory: '/repo' }); });
            // A saved document opens with its steps as one-line summaries: open the Wait, then its Step options.
            await screen.pressByTestIdAsync('workflow-editor-wait-review-summary-prompt');
            if (screen.findByTestId('workflow-editor-step-io') === null) await screen.pressByTestIdAsync('workflow-editor-wait-review-options');
            // The Output pane shows the pin standing in for the occurrence.
            expect(screen.findByTestId('workflow-editor-step-io-output-pinned')).not.toBeNull();
            await screen.pressByTestIdAsync('workflow-editor-step-io-test-step');
            await waitForHomeGovernance(() => expect(startRequests()).toHaveLength(1));
            expect(startRequests()[0]).toMatchObject({
                source: { kind: 'inline', sourceArtifactId: definitionId,
                    testStep: { fromOccurrencePath: { blockId: 'review', scope: [] }, mockOutputs: [earlierPin] } },
            });
            expect(definitionWrites()).toHaveLength(0);
        } finally {
            unpinWorkflowOutput(scope, definitionId, selectedPin.occurrencePath);
            unpinWorkflowOutput(scope, definitionId, earlierPin.occurrencePath);
        }
    });

    it('names the refused Notify me field in the Test step output', async () => {
        const { NOTIFICATION_NOTIFY_ME_ACTION_ID } = await import('@happier-dev/protocol/actions/notificationConfigurationActionIds');
        const { pinWorkflowOutput, unpinWorkflowOutput } = await import('@/sync/domains/workflows/workflowPinnedOutputs');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const definitionId = '8fab3a81-5e64-4000-8000-000000000037';
        const occurrencePath = { blockId: 'notify', scope: [] };
        const pin = { occurrencePath: { blockId: 'check', scope: [] }, output: { issue: 'Needs review' } };
        const definition = createWorkflowDefinitionFixture({ inputs: [], blocks: [
            { kind: 'code', id: 'check', name: 'Check', input: [], code: 'return { issue: "Needs review" };' },
            { kind: 'action', id: 'notify', actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID, input: {
                message: { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: [] },
            } },
        ] });
        await seedSavedDefinition(definitionId, definition);
        runStart.mockImplementation(async request => ({
            admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId, sourceArtifactId: definitionId }),
        }));
        const schema = zodSchemaToJsonSchemaObject(getActionSpec(NOTIFICATION_NOTIFY_ME_ACTION_ID).inputSchema, { target: 'draft-7' });
        const validation = validateExecutionRunProfileResult({ message: pin.output }, { kind: 'json', schema });
        if (validation.ok || !('issues' in validation)) throw new Error('Expected the Notify me input schema to refuse an object');
        const validationIssues = validation.issues?.map(({ pointer, message }) => ({ pointer, message }));
        const scope = { serverId: getActiveServerSnapshot().serverId, accountId: 'account-a' };
        home.answer(appliedHome.serverId, storageRoute, { select: input => {
            if (!input || typeof input !== 'object' || !('operation' in input)) throw new Error('Expected a storage request');
            const { operation, progressEnvelopes, pageByteLimit: _budget, retainedHistory: _history, ...fields } = input as Record<string, unknown>;
            if (operation === 'run-key.census') return { body: runKeyCensus(String(fields.runId)) };
            if (operation === 'summaries') return { body: { summaries: [], remainingSourceArtifactIds: [] } };
            if (operation !== 'invocations.list') throw new Error(`Unexpected Test step storage request: ${String(operation)}`);
            const request = WorkflowInvocationListRequestV1Schema.parse(fields);
            const root = createWorkflowInvocationIndexFixture({ id: 'root', runId: request.runId, lifecycle: 'failed', contentRevision: '1' });
            const leaf = createWorkflowInvocationIndexFixture({ id: 'refused-notify', runId: request.runId, parentRecordId: root.id,
                memberOrdinal: '1', sequence: '1', lifecycle: 'failed', contentRevision: '1' });
            const index = request.invocationId === undefined ? root : leaf;
            const progress = WorkflowProgressEnvelopeV1Schema.parse({
                kind: 'happier.workflow-progress.v1', blockKind: index === root ? 'root' : 'action',
                invocationPath: index === root ? { blockId: '$root', scope: [] } : occurrencePath,
                attempt: '0', logicalInvocationRecordId: index.id,
                ...(index === leaf ? { reason: { code: 'invalid_input' }, validationIssues } : {}),
            });
            return { body: { invocations: index === root ? [root, leaf] : [leaf], parentRevision: 1, keyCensus: runKeyCensus(request.runId),
                ...(progressEnvelopes === true ? { progressEnvelopesByInvocationId: {
                    [index.id]: storedProgress({ index, parentRevision: 1, progress }, scope.accountId),
                } } : {}) } };
        } });
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        try {
            await act(async () => {
                pinWorkflowOutput(scope, definitionId, pin);
                screen.root.findByType(WorkflowEditorBody).props.onChangeProjectTarget?.({ machineId: 'machine-1', directory: '/repo' });
            });
            await screen.pressByTestIdAsync('workflow-editor-action-notify-options');
            await screen.pressByTestIdAsync('workflow-editor-step-io-test-step');
            await waitForHomeGovernance(() => expect(startRequests()[0]?.source).toMatchObject({
                kind: 'inline', testStep: { fromOccurrencePath: occurrencePath, mockOutputs: [pin] },
            }));
            await waitForHomeGovernance(() => expect(screen.findByTestId('workflow-editor-step-io-output-failure-diagnostics')).not.toBeNull());
            expect(screen.getTextContent()).toContain('workflows.issue.fieldInvalid:Message');
        } finally {
            unpinWorkflowOutput(scope, definitionId, pin.occurrencePath);
            await screen.unmount();
        }
    });

    it('starts a private Test step with one press without asking which granted Team can see it', async () => {
        const endpoint = runBoundaries.get(new URL(appliedHome.serverUrl).origin);
        if (!endpoint) throw new Error('Missing Workflow start fixture');
        const machine = endpoint.machine;
        home.answer(appliedHome.serverId, `GET /v1/machines/${machine.id}/access`, { body: {
            machineId: machine.id, custodian: machine.access.custodian, access: machine.access,
            canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
        } });
        const definitionId = '8fab3a81-5e64-4000-8000-000000000033';
        const teamIds = ['team-a', 'team-b'];
        home.answer(appliedHome.serverId, '/v1/teams/get', { select: input => {
            const { teamId } = input as { teamId: string };
            if (!teamIds.includes(teamId)) return { status: 404, body: { error: 'team_not_found' } };
            return { body: teamSummaryFixture({ id: teamId, name: teamId === 'team-a' ? 'Builders' : 'Reviewers',
                viewerRole: 'member', capabilities: teamCapabilitiesFixture({}) }) };
        } });
        home.answer(appliedHome.serverId, `/v1/artifacts/${definitionId}/access/grants`, { body: { artifactId: definitionId,
            ownerAccountId: 'account-a', access: 'owner', grants: teamIds.map(teamId => ({ principal: { kind: 'team', teamId },
                accessLevel: 'edit', createdByAccountId: 'account-a', createdAt: 1, display: { name: teamId } })) } });
        const definition = createWorkflowDefinitionFixture({ inputs: [], blocks: [
            { kind: 'wait', id: 'review', document: { text: 'Review input', references: [], attachments: [] } },
        ] });
        await seedSavedDefinition(definitionId, definition);
        runStart.mockImplementation(async request => ({ admission: 'created', run: createWorkflowRunSummaryFixture({
            id: request.runId, sourceArtifactId: definitionId,
        }) }));
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        try {
            const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
            await act(async () => { screen.root.findByType(WorkflowEditorBody).props.onChangeProjectTarget?.({ machineId: 'machine-1', directory: '/repo' }); });
            await screen.pressByTestIdAsync('workflow-editor-wait-review-summary-prompt');
            if (screen.findByTestId('workflow-editor-step-io') === null) await screen.pressByTestIdAsync('workflow-editor-wait-review-options');
            await screen.pressByTestIdAsync('workflow-editor-step-io-test-step');
            await waitForHomeGovernance(() => expect(startRequests()).toHaveLength(1));
            expect(screen.findByTestId('workflow-run-inputs-visibility-chip')).toBeNull();
            expect(startRequests()[0]?.source).toMatchObject({ kind: 'inline', sourceArtifactId: definitionId, testStep: { fromOccurrencePath: { blockId: 'review', scope: [] } } });
            expect(startRequests()[0]?.source).not.toHaveProperty('visibleTeamId');
        } finally {
            await screen.unmount();
        }
    });

    it.each(['later step', 'unfinished default', 'required input', 'step inside If'] as const)(
        'handles Start from the saved editor with an unsaved edit and a previous Run: %s', async scenario => {
        const definitionId = '8fab3a81-5e64-4000-8000-000000000034';
        const priorRunId = '8fab3a81-5e64-4000-8000-000000000035';
        const project = { machineId: 'machine-1', directory: '/source-checkout' };
        const first = {
            kind: 'step', id: 'first', name: 'Prepare notes',
            document: { text: 'Write the notes', references: [], attachments: [] },
            result: { kind: 'text' }, input: [], execution: { conversation: { kind: 'fresh' } },
        } satisfies WorkflowBlock;
        const later = {
            ...first, id: 'later', name: 'Review notes', document: { ...first.document, text: 'Review the notes' },
            input: [{ kind: 'result', producer: { blockId: first.id, scope: { kind: 'current' } }, path: [] }],
        } satisfies WorkflowBlock;
        const nested = { ...first, id: 'nested', name: 'Check the review' };
        const definition = createWorkflowDefinitionFixture({
            defaults: savedAgentDefinition().defaults,
            inputs: [
                { name: 'payload', valueType: 'json', required: false, default: { branch: 'main' } },
                { name: 'notes', valueType: 'string', required: false },
            ],
            blocks: [first, later, { kind: 'if', id: 'check', when: { kind: 'exists', value: { kind: 'input', name: 'payload' } },
                then: [nested], otherwise: [] }],
        });
        await seedSavedDefinition(definitionId, definition);
        const run = createWorkflowRunSummaryFixture({ id: priorRunId, state: 'succeeded', workflowCustodyState: 'settled',
            origin: { kind: 'direct' }, sourceArtifactId: definitionId });
        const priorInputs = { payload: { branch: 'release' } };
        const priorDetail = await acceptedStorage({ run, definition, authoredDefinition: definition, callerAccess: { canEdit: true },
            checkpoint: null, acceptedContext: { startedBy: 'user', source: { kind: 'inline' }, inputs: priorInputs,
                machineId: project.machineId, executionTarget: { kind: 'session' }, origin: { kind: 'direct' },
                materializedLeaves: [], frozenChildren: {}, workspaceTarget: { project: { ...project, checkoutRootPath: project.directory } } } });
        const selected = { blockId: scenario === 'step inside If' ? nested.id : later.id, scope: [] };
        const root = createWorkflowInvocationIndexFixture({ id: 'root', runId: priorRunId, lifecycle: 'completed', contentRevision: '1' });
        const invoke = (id: string, parentRecordId: string, sequence: string, memberOrdinal: string) =>
            createWorkflowInvocationIndexFixture({ ...root, id, parentRecordId, sequence, memberOrdinal });
        const prepared = invoke('first-attempt', root.id, '1', '0');
        const reviewed = invoke('later-attempt', root.id, '2', '1');
        const checked = invoke('check-attempt', root.id, '3', '2');
        const nestedAttempt = invoke('nested-attempt', checked.id, '4', '0');
        const attempt = selected.blockId === nested.id ? nestedAttempt : reviewed;
        const invocations = [root, prepared, reviewed, checked, nestedAttempt];
        const paths = [
            { blockId: '$root', scope: [] }, { blockId: first.id, scope: [] }, { blockId: later.id, scope: [] },
            { blockId: 'check', scope: [] }, { blockId: nested.id, scope: [] },
        ];
        const progressEnvelopes = Object.fromEntries(invocations.map((index, i) => {
            const progress = WorkflowProgressEnvelopeV1Schema.parse({
                kind: 'happier.workflow-progress.v1', blockKind: i === 0 ? 'root' : index === checked ? 'if' : 'step',
                invocationPath: paths[i], logicalInvocationRecordId: index.id, attempt: '0',
                ...(index === prepared || index === reviewed || index === nestedAttempt ? { result: 'Earlier result' } : {}),
            });
            return [index.id, storedProgress({ index, parentRevision: 1, progress }, 'account-a')];
        }));
        home.answer(appliedHome.serverId, storageRoute, { select: input => {
            if (!input || typeof input !== 'object' || !('operation' in input)) throw new Error('Expected Workflow storage request');
            if (input.operation === 'summaries') {
                const summary = { runId: run.id, state: run.state, workflowCustodyState: run.workflowCustodyState, attentionRequired: false,
                    failureUnseen: false, invocationAttentionRequired: false };
                return { body: { summaries: [{ sourceArtifactId: definitionId, lastRun: {
                    ...summary, canEdit: true, createdAt: run.createdAt, startedAt: run.createdAt, finishedAt: run.updatedAt,
                }, recent: [summary], needsYouCount: 0, needsYouRunId: null }], remainingSourceArtifactIds: [] } };
            }
            if (input.operation === 'get' && 'runId' in input && input.runId === priorRunId) return { body: priorDetail };
            if (input.operation === 'run-key.census' && 'runId' in input) return { body: runKeyCensus(String(input.runId)) };
            if (input.operation === 'invocations.list') return { body: { invocations, parentRevision: 1, keyCensus: runKeyCensus(priorRunId),
                ...('progressEnvelopes' in input && input.progressEnvelopes === true ? { progressEnvelopesByInvocationId: progressEnvelopes } : {}) } };
            throw new Error(`Unexpected Workflow storage operation: ${String(input.operation)}`);
        } });
        runStart.mockImplementation(async request => ({ admission: 'created',
            run: createWorkflowRunSummaryFixture({ id: request.runId, origin: { kind: 'direct' }, sourceArtifactId: definitionId }) }));
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        try {
            await screen.pressByTestIdAsync('workflow-editor-view:flow');
            const drawer = 'workflow-editor-settings-drawer';
            if (scenario === 'unfinished default' || scenario === 'required input') {
                await screen.pressByTestIdAsync('workflow-editor-flow-starts-inputs');
                if (scenario === 'unfinished default') {
                    await act(async () => screen.changeTextByTestId(`${drawer}-input-0-default`, '{"unfinished":'));
                } else {
                    await act(async () => invokeTestInstanceHandler(screen.findByTestId(`${drawer}-input-1-required`)!, 'onValueChange', true));
                }
                await screen.pressByTestIdAsync(`${drawer}-header.close`);
            } else {
                await act(async () => screen.changeTextByTestId('workflow-editor-name', 'Unsaved notes workflow'));
            }
            await screen.pressByTestIdAsync(`workflow-editor-flow-node-${selected.blockId}`);
            const testStep = 'workflow-editor-step-io-test-step';
            await vi.waitFor(() => expect(screen.findByTestId(testStep)?.props.disabled).toBe(false));
            await screen.pressByTestIdAsync(testStep);
            const start = 'workflow-run-inputs-run';
            await vi.waitFor(() => expect(screen.findByTestId(start)).not.toBeNull());
            expect(screen.getTextContent()).toContain('workflows.start.unsaved');
            if (scenario === 'required input' || scenario === 'unfinished default') {
                await screen.pressByTestIdAsync(start);
                expect(startRequests()).toEqual([]);
                const button = screen.findByTestId(start);
                const reason = screen.findByTestId('workflow-run-inputs-reason-text');
                expect({
                    disabled: button?.props.disabled,
                    reason: reason === null ? null : screen.getTextContent(reason),
                }).toEqual({
                    disabled: true,
                    reason: scenario === 'unfinished default' ? 'workflows.issue.fieldInvalid:Payload' : 'workflows.start.addToStart',
                });
                expect(button?.props.accessibilityHint).toBe(screen.getTextContent(reason!));
                return;
            }
            expect(screen.findByTestId(start)?.props.disabled).toBe(false);
            await screen.pressByTestIdAsync(start);
            await waitForHomeGovernance(() => expect(startRequests()).toHaveLength(1));
            expect(startRequests()[0]).toMatchObject({
                metadata: { title: 'Unsaved notes workflow' }, inputs: priorInputs,
                source: { kind: 'inline', sourceArtifactId: definitionId,
                    testStep: { fromOccurrencePath: selected, seed: { seededFromRunId: priorRunId, sourceAttemptId: attempt.id } } },
            });
            expect(startRequests()[0]?.source).not.toHaveProperty('visibleTeamId');
            expect(runStart.mock.calls[0]?.[1]).toMatchObject(project);
            expect(definitionWrites()).toEqual([]);
        } finally {
            await screen.unmount();
        }
    });

    it.each(['debug replay', 'Last run inputs', 'Earlier run with Debug open', 'nested Earlier run with a Review edit',
        'Earlier run with a cleared Boolean', 'reopened private test', 'compact Result fields', 'Earlier run with failed history',
        'Earlier run after a private Test', 'compact Input after a failed Run detail read',
        'Earlier run pushed out of the recent Runs', 'a loop item retried before the next item starts'] as const)(
        'uses the selected step occurrence for %s', async (scenario) => {
        const useDebug = scenario === 'debug replay' || scenario === 'Earlier run with Debug open';
        const nested = scenario === 'nested Earlier run with a Review edit';
        const retriedItem = scenario === 'a loop item retried before the next item starts';
        if (retriedItem) viewport.width = 390;
        const cleared = scenario === 'Earlier run with a cleared Boolean';
        const failedHistory = scenario === 'Earlier run with failed history';
        const retainedRun = scenario === 'Earlier run after a private Test';
        let rejectEarlierHistory = failedHistory;
        const failedDetail = scenario === 'compact Input after a failed Run detail read';
        let rejectEarlierDetail = failedDetail;
        const reopened = scenario === 'reopened private test';
        if (scenario === 'compact Result fields' || failedDetail) viewport.width = 390;
        const endpoint = runBoundaries.get(new URL(appliedHome.serverUrl).origin);
        if (!endpoint) throw new Error('Missing Workflow start fixture');
        const machine = endpoint.machine;
        home.answer(appliedHome.serverId, `GET /v1/machines/${machine.id}/access`, { body: {
            machineId: machine.id, custodian: machine.access.custodian, access: machine.access,
            canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
        } });
        const definitionId = '8fab3a81-5e64-4000-8000-000000000007';
        const sourceRunId = '8fab3a81-5e64-4000-8000-000000000008';
        const latestRunId = '8fab3a81-5e64-4000-8000-000000000009';
        const earlierRunId = '8fab3a81-5e64-4000-8000-000000000010';
        const displaced = scenario === 'Earlier run pushed out of the recent Runs';
        const newestRunId = '8fab3a81-5e64-4000-8000-000000000011';
        const historyRuns = scenario === 'debug replay' ? [] : [latestRunId, earlierRunId, ...(displaced ? [newestRunId] : [])];
        let earlierRunGone = false;
        const branchForRun = (runId: string) => runId === latestRunId ? 'release'
            : runId === earlierRunId ? 'maintenance' : 'accepted-branch';
        const project = { machineId: 'machine-1', directory: '/source-run-project' };
        const lastRunProject = { ...project, directory: '/release-checkout' };
        const earlierRunProject = { ...project, directory: '/maintenance-checkout' };
        const currentProject = { ...project, directory: '/current-checkout' };
        const projectForRun = (runId: string) => runId === latestRunId ? (reopened ? earlierRunProject : lastRunProject)
            : runId === earlierRunId ? earlierRunProject : project;
        const reviewBlock = { kind: 'wait', id: 'review', document: { text: 'Review input', references: [], attachments: [] } } satisfies WorkflowBlock;
        const definition = createWorkflowDefinitionFixture({ inputs: cleared
            ? [{ name: 'notify', valueType: 'boolean', required: false }]
            : [{ name: 'branch', valueType: 'string', required: false, default: 'main' }], blocks: [
            { kind: 'wait', id: 'prepare', document: { text: 'Prepare input', references: [], attachments: [] } },
            nested || retriedItem ? { kind: 'loop', id: 'items', repetition: { kind: 'count', count: { kind: 'literal', value: retriedItem ? 3 : 2 } }, body: [reviewBlock] } : reviewBlock,
        ] });
        await seedSavedDefinition(definitionId, definition);
        const { storeWorkflowDebugRunSeed } = await import('@/sync/domains/workflows/workflowDebugRunSeed');
        const { pinWorkflowOutput, unpinWorkflowOutput } = await import('@/sync/domains/workflows/workflowPinnedOutputs');
        const scope = { serverId: getActiveServerSnapshot().serverId, accountId: 'account-a' };
        const occurrencePath = { blockId: 'review', scope: nested || retriedItem ? [{ kind: 'iteration' as const, blockId: 'items', index: 1 }] : [] };
        const seed = { seededFromRunId: sourceRunId, sourceAttemptId: 'original-review' };
        const pin = { occurrencePath: { blockId: 'prepare', scope: [] }, output: 'Pinned input' };
        const historicalSeed = { seededFromRunId: earlierRunId, sourceAttemptId: `test-review-${earlierRunId}` };
        const historicalInputs: WorkflowResolvedInputsV1 = cleared ? { notify: true } : { branch: 'maintenance' };
        const historicalExecutionSeed = {
            kind: 'test_step', fromOccurrencePath: occurrencePath,
            source: { ...historicalSeed, definition, frozenChildren: {},
                inputs: historicalInputs, facts: [] },
            mockOutputs: [pin],
        } satisfies WorkflowRunExecutionSeedV1;
        const debugRunSeedId = storeWorkflowDebugRunSeed({
            sourceRunId, sourceAttemptId: seed.sourceAttemptId, definitionId,
            sourceStructure: { definition, frozenChildren: {} },
            fromOccurrencePath: occurrencePath, project, inputs: { branch: 'accepted-branch' }, executionTarget: { kind: 'session' }, stepLabel: 'Review input',
        });
        const { WorkflowRunGetResultV1Schema } = await import('@happier-dev/protocol/workflows/actionsV1');
        const { createDeferred } = await import('@/dev/testkit');
        const earlierDetailRequested = createDeferred<void>();
        const releaseEarlierDetail = createDeferred<void>();
        const releaseTestDetail = createDeferred<void>();
        const detailFor = (runId: string) => {
            const submitted = startRequests().find(request => request.runId === runId);
            const testSourceRunId = submitted?.source.kind === 'inline' ? submitted.source.testStep?.seed?.seededFromRunId : undefined;
            return WorkflowRunGetResultV1Schema.parse({
                run: createWorkflowRunSummaryFixture({ id: runId, sourceArtifactId: definitionId, ownerAccountId: scope.accountId,
                    origin: { kind: 'direct' }, state: runId === sourceRunId ? 'failed' : 'succeeded', workflowCustodyState: 'settled' }),
                callerAccess: { canEdit: true },
                definition, authoredDefinition: definition, checkpoint: null,
                acceptedContext: { startedBy: 'user', source: { kind: 'inline' },
                    inputs: submitted?.inputs ?? (cleared ? { notify: (testSourceRunId ?? runId) === earlierRunId } : { branch: branchForRun(runId) }),
                    machineId: project.machineId,
                    executionTarget: { kind: 'session' }, origin: { kind: 'direct' }, materializedLeaves: [], frozenChildren: {},
                    workspaceTarget: { project: { ...projectForRun(runId), checkoutRootPath: projectForRun(runId).directory } } },
            });
        };
        runStart.mockImplementation(async request => ({ admission: 'created', run: detailFor(request.runId).run }));
        const unexpectedOperations: string[] = [];
        const bodyReads: unknown[] = [];
        function iterationAttempt(iteration: number, attempt: number, sequence: number, result?: string): WorkflowInvocationDetailV1 {
            const index = createWorkflowInvocationIndexFixture({
                id: `review-${iteration}-${attempt}`, runId: latestRunId,
                parentRecordId: `item-${iteration}`, memberOrdinal: '0',
                sequence: String(sequence), attempt: String(attempt), contentRevision: '1',
                lifecycle: result === undefined ? 'running' : 'completed',
            });
            const progress = WorkflowProgressEnvelopeV1Schema.parse({
                kind: 'happier.workflow-progress.v1', blockKind: 'wait', attempt: index.attempt,
                logicalInvocationRecordId: `review-${iteration}-0`,
                ...(attempt === 0 ? {} : { previousAttemptRecordId: `review-${iteration}-${attempt - 1}` }),
                invocationPath: { blockId: 'review', scope: [{ kind: 'iteration', blockId: 'items', index: iteration }] },
                result,
            });
            return { index, progress, parentRevision: sequence };
        }
        const itemFrame = (iteration: number, sequence: number) => createWorkflowInvocationIndexFixture({
            id: `item-${iteration}`, runId: latestRunId, parentRecordId: 'loop', memberOrdinal: String(iteration),
            sequence: String(sequence), lifecycle: 'running', contentRevision: '1',
        });
        const items = retriedItem ? [iterationAttempt(0, 0, 3, 'First item result'), iterationAttempt(1, 0, 5)] : [];
        const frames = retriedItem ? [itemFrame(0, 2), itemFrame(1, 4)] : [];
        const recent = historyRuns.filter(runId => runId !== newestRunId).map(runId => ({
            runId, state: 'succeeded', workflowCustodyState: 'settled', attentionRequired: false,
            failureUnseen: false, invocationAttentionRequired: false,
        }));
        home.answer(appliedHome.serverId, storageRoute, { select: async input => {
            if (!input || typeof input !== 'object' || !('operation' in input)) throw new Error('Expected a storage request');
            const { operation, progressEnvelopes, pageByteLimit: _budget, retainedHistory: _history, ...fields } = input as Record<string, unknown>;
            if (operation === 'get' && (fields.runId === sourceRunId || historyRuns.some(runId => runId === fields.runId) || startRequests().some(request => request.runId === fields.runId))) {
                if (fields.runId === earlierRunId && rejectEarlierDetail) {
                    return { status: 503, body: { error: 'target_unavailable' } };
                }
                if (scenario === 'Earlier run with Debug open' && fields.runId === earlierRunId) {
                    earlierDetailRequested.resolve();
                    await releaseEarlierDetail.promise;
                }
                const submitted = startRequests().find(request => (nested || cleared) && request.runId === fields.runId);
                if (submitted) await releaseTestDetail.promise;
                const testStep = submitted?.source.kind === 'inline' ? submitted.source.testStep : undefined;
                const executionSeed = testStep && testStep.seed ? {
                    kind: 'test_step' as const, fromOccurrencePath: testStep.fromOccurrencePath,
                    source: { ...historicalExecutionSeed.source, ...testStep.seed },
                    mockOutputs: testStep.mockOutputs,
                } : reopened && fields.runId === latestRunId ? historicalExecutionSeed : undefined;
                return { body: await acceptedStorage(detailFor(String(fields.runId)), executionSeed) };
            }
            if (operation === 'run-key.census') return { body: runKeyCensus(String(fields.runId)) };
            if (operation === 'invocations.list') {
                const request = WorkflowInvocationListRequestV1Schema.parse(fields);
                if (request.runId === earlierRunId && rejectEarlierHistory) {
                    return { status: 503, body: { error: 'target_unavailable' } };
                }
                if (request.runId === earlierRunId && earlierRunGone) return { status: 404, body: { error: 'run_not_found' } };
                if (progressEnvelopes === true) bodyReads.push(request);
                const isOriginal = request.runId === sourceRunId;
                const invocationId = isOriginal ? seed.sourceAttemptId : `test-review-${request.runId}`;
                const root = createWorkflowInvocationIndexFixture({ id: 'root', runId: request.runId, lifecycle: 'completed', contentRevision: '1' });
                const loop = createWorkflowInvocationIndexFixture({ ...root, id: 'loop', parentRecordId: root.id, memberOrdinal: '1', sequence: '1' });
                if (retriedItem && request.runId === latestRunId) {
                    const ids = request.invocationIds ?? (request.invocationId === undefined ? undefined : [request.invocationId]);
                    const selected = ids === undefined ? items : items.filter(({ index }) => ids.includes(index.id));
                    return { body: { invocations: ids === undefined ? [root, loop, ...frames, ...selected.map(({ index }) => index)]
                        : selected.map(({ index }) => index), parentRevision: 5, keyCensus: runKeyCensus(request.runId),
                        ...(progressEnvelopes === true ? { progressEnvelopesByInvocationId: Object.fromEntries(
                            selected.map(detail => [detail.index.id, storedProgress(detail, scope.accountId)]),
                        ) } : {}),
                    } };
                }
                const frame = createWorkflowInvocationIndexFixture({ ...root, id: 'iteration', parentRecordId: loop.id, memberOrdinal: '1', sequence: '2' });
                const leaf = createWorkflowInvocationIndexFixture({
                    id: invocationId, runId: request.runId,
                    parentRecordId: nested ? frame.id : root.id, memberOrdinal: nested ? '0' : '1',
                    sequence: nested ? '3' : '1', lifecycle: 'completed', contentRevision: '1',
                });
                const index = request.cursor === undefined && request.invocationId === undefined ? root : leaf;
                const progress = WorkflowProgressEnvelopeV1Schema.parse({
                    kind: 'happier.workflow-progress.v1', blockKind: index === root ? 'root' : 'wait',
                    invocationPath: index === root ? { blockId: '$root', scope: [] } : occurrencePath, attempt: '0',
                    logicalInvocationRecordId: index.id, ...(index === root ? {} : { result: `Result for ${request.runId}` }),
                });
                return { body: { invocations: nested && index === root ? [root, loop, frame] : [index], parentRevision: 1, keyCensus: runKeyCensus(request.runId),
                    ...(progressEnvelopes === true ? { progressEnvelopesByInvocationId: {
                        [index.id]: storedProgress({ index, parentRevision: 1, progress }, scope.accountId),
                    } } : {}),
                    ...(index === root ? { nextCursor: 'review-result' } : {}) } };
            }
            if (operation === 'summaries') return { body: { summaries: recent.length === 0 ? [] : [{
                sourceArtifactId: definitionId, lastRun: {
                    ...recent[0], canEdit: true, createdAt: '2026-09-08T10:00:00.000Z', startedAt: '2026-09-08T10:00:00.000Z',
                    finishedAt: '2026-09-08T10:00:02.000Z',
                }, recent, needsYouCount: 0, needsYouRunId: null,
            }], remainingSourceArtifactIds: [] } };
            unexpectedOperations.push(String(operation));
            throw new Error(`Unexpected Test step storage request: ${String(operation)}`);
        } });
        const wrapper = retriedItem ? await (async () => {
            const { createMountedCurrentUiContextWrapper } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
            const { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } =
                await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
            const { usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected the mounted Account');
            const MountedContext = await createMountedCurrentUiContextWrapper();
            function Publication() {
                const commands = useCurrentUiContextComposedCommands();
                usePublishCurrentUiContext(React.useMemo(() => ({ commands }), [commands]));
                return null;
            }
            return ({ children }: React.PropsWithChildren) => <MountedContext>
                <CurrentUiContextCommandsProvider authority={lifetime}>
                    <Publication />{children}
                </CurrentUiContextCommandsProvider>
            </MountedContext>;
        })() : undefined;
        const openEditor = () => renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId, ...(useDebug ? { debugRunSeedId } : {}) }} /></AppPaneProvider>, {
            wrapper,
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        const { withPopoverWebGlobals } = await import('@/dev/testkit/harness/popoverHarness');
        const restorePopover = retriedItem ? withPopoverWebGlobals() : () => {};
        let screen = await openEditor();
        try {
            const { WorkflowRunComposer } = await import('../run/WorkflowRunComposer');
            const { AgentInput } = await import('@/components/sessions/agentInput');
            const dismissReview = async () => {
                await act(async () => screen.root.findByType(WorkflowRunComposer).props.onCancel());
                await vi.waitFor(() => expect(screen.root.findAllByType(WorkflowRunComposer)).toHaveLength(0));
            };
            const openRunNow = async () => {
                await screen.pressByTestIdAsync('workflow-editor-run-now');
                await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
            };
            if (scenario !== 'debug replay') {
                const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
                await act(async () => screen.root.findByType(WorkflowEditorBody).props.onChangeProjectTarget?.(currentProject));
            }
            if (!useDebug) {
                if (scenario === 'Last run inputs') {
                    await openRunNow();
                    const input = screen.root.findByType(WorkflowRunComposer).findByType(AgentInput);
                    await act(async () => invokeTestInstanceHandler(input, 'onChangeText', 'my-next-branch'));
                    await dismissReview();
                }
                if (scenario === 'compact Result fields' || failedDetail || retriedItem) {
                    await screen.pressByTestIdAsync('workflow-editor-wait-review-open');
                } else {
                    await screen.pressByTestIdAsync('workflow-editor-wait-review-summary-prompt');
                    if (screen.findByTestId('workflow-editor-step-io') === null) {
                        await screen.pressByTestIdAsync('workflow-editor-wait-review-options');
                    }
                }
            }
            if (scenario === 'compact Result fields') {
                const io = 'workflow-editor-step-io';
                await screen.pressByTestIdAsync(`${io}-tabs:settings`);
                await waitForHomeGovernance(() => expect(home.requestsFor(storageRoute).map(request => request.input))
                    .toContainEqual(expect.objectContaining({ operation: 'invocations.list', runId: latestRunId, cursor: 'review-result' })));
                await screen.pressByTestIdAsync('workflow-editor-inspector-result');
                expect(screen.findByTestId(`${io}-output-result-kind:fields`)).not.toBeNull();
                expect(bodyReads).toEqual([]);
                await screen.pressByTestIdAsync(`${io}-output-format:preview`);
                await vi.waitFor(() => expect(screen.getTextContent()).toContain(`Result for ${latestRunId}`));
                expect(bodyReads).toEqual([expect.objectContaining({ runId: latestRunId, invocationId: `test-review-${latestRunId}` })]);
                return;
            }
            if (failedDetail) {
                const io = 'workflow-editor-step-io';
                const testStep = `${io}-test-step`;
                const findRetry = () => screen.root.findAll(node => typeof node.type === 'string'
                    && node.props.accessibilityLabel === 'common.retry' && typeof node.props.onPress === 'function');
                await screen.pressByTestIdAsync(`${io}-tabs:output`);
                await screen.pressByTestIdAsync(`${io}-select-run`);
                const earlierOption = `dropdown-option-${earlierRunId}`;
                await vi.waitFor(() => expect(screen.findHostByTestId(earlierOption)).not.toBeNull());
                await screen.pressByTestIdAsync(earlierOption);
                await waitForHomeGovernance(() => {
                    expect(home.requestsFor(storageRoute).map(request => request.input)).toEqual(expect.arrayContaining([
                        expect.objectContaining({ operation: 'get', runId: earlierRunId }),
                        expect.objectContaining({ operation: 'invocations.list', runId: earlierRunId, cursor: 'review-result' }),
                    ]));
                    expect(findRetry()).toHaveLength(1);
                });
                await screen.pressByTestIdAsync(`${io}-tabs:input`);
                expect(screen.findByTestId(testStep)?.props.disabled).toBe(true);
                expect(startRequests()).toEqual([]);
                expect(findRetry(), 'the selected Run failed to load while Inputs is open').toHaveLength(1);
                await screen.pressByTestIdAsync(`${io}-input-mode:values`);
                const retry = findRetry();
                expect(retry, 'Inputs Values uses the same Run recovery').toHaveLength(1);
                rejectEarlierDetail = false;
                await pressTestInstanceAsync(retry[0]);
                await vi.waitFor(() => {
                    expect(findRetry()).toHaveLength(0);
                    expect(screen.findByTestId(testStep)?.props.disabled).toBe(false);
                });
            }
            if (displaced) {
                const { WorkflowStepIoOverlay } = await import('../editor/stepIo/WorkflowStepIoOverlay');
                const overlay = () => screen.root.findByType(WorkflowStepIoOverlay).props;
                const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
                const announceRun = (runId: string) => act(async () => publishHomeAccountChange(appliedHome.serverId, [`workflow-run:${runId}`]));
                await vi.waitFor(() => expect(overlay().runChoices.map(run => run.id)).toEqual([latestRunId, earlierRunId]));
                await act(async () => overlay().onSelectRun(earlierRunId));
                await vi.waitFor(() => expect(overlay().runDetail?.run.id).toBe(earlierRunId));

                // A newer Run takes the picked one's place in the page of recent Runs.
                recent.splice(0, recent.length, { ...recent[0]!, runId: newestRunId }, recent[0]!);
                await announceRun(newestRunId);
                await vi.waitFor(() => expect(overlay().runChoices.some(run => run.id === newestRunId)).toBe(true));
                expect(overlay()).toMatchObject({ runId: earlierRunId, runDetail: { run: { id: earlierRunId } } });
                await vi.waitFor(() => expect(screen.getTextContent()).toContain(`Result for ${earlierRunId}`));
                const choices = overlay().runChoices;
                expect(choices.map(run => run.id)).toEqual([newestRunId, latestRunId, earlierRunId]);
                expect(choices[2]?.title).toContain('workflows.run.startedAt');
                expect(screen.getTextContent(screen.findByTestId('workflow-editor-step-io-select-run')!)).toContain('workflows.run.startedAt');

                // The person's next choice and a Run the Home no longer has both end the pick.
                await act(async () => overlay().onSelectRun(latestRunId));
                await vi.waitFor(() => expect(overlay().runDetail?.run.id).toBe(latestRunId));
                expect(overlay().runChoices.map(run => run.id)).toEqual([newestRunId, latestRunId]);
                await act(async () => overlay().onSelectRun(earlierRunId));
                expect(overlay().runId).toBe(earlierRunId);
                earlierRunGone = true;
                await announceRun(earlierRunId);
                await vi.waitFor(() => expect(overlay().runId).toBe(newestRunId));
                expect(overlay().runChoices.map(run => run.id)).toEqual([newestRunId, latestRunId]);
                return;
            }
            if (scenario === 'Earlier run with Debug open' || nested || cleared || failedHistory) {
                const { WorkflowStepIoOverlay } = await import('../editor/stepIo/WorkflowStepIoOverlay');
                const overlay = screen.root.findByType(WorkflowStepIoOverlay);
                const earlier = await vi.waitFor(() => {
                    const choice = overlay.props.runChoices.find(run => run.id === earlierRunId);
                    expect(choice).toBeDefined();
                    return choice!;
                });
                await act(async () => overlay.props.onSelectRun(earlier.id));
                if (scenario === 'Earlier run with Debug open') {
                    await earlierDetailRequested.promise;
                    try {
                        expect(screen.findByTestId('workflow-editor-step-io-test-step')?.props.disabled).toBe(true);
                    } finally {
                        releaseEarlierDetail.resolve();
                    }
                }
                await vi.waitFor(() => expect(overlay.props.runDetail?.run.id).toBe(earlierRunId));
                if (failedHistory) {
                    const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
                    const retry = await vi.waitFor(() => {
                        expect(overlay.props.runHistory.failure).not.toBeNull();
                        const card = overlay.findAllByType(SurfaceStateCard).find(card => card.props.kind === 'error');
                        expect(card?.props.action?.onPress).toBeTypeOf('function');
                        return card!.props.action!.onPress;
                    });
                    expect(screen.findByTestId('workflow-editor-step-io-test-step')?.props.disabled).toBe(true);
                    expect(startRequests()).toHaveLength(0);
                    rejectEarlierHistory = false;
                    await act(async () => { await retry(); });
                    await vi.waitFor(() => expect(screen.getTextContent()).toContain(`Result for ${earlierRunId}`));
                }
            }
            if (scenario === 'Last run inputs' || retainedRun) {
                const { WorkflowStepIoOverlay } = await import('../editor/stepIo/WorkflowStepIoOverlay');
                await vi.waitFor(() => expect(screen.root.findByType(WorkflowStepIoOverlay).props.runDetail?.run.id).toBe(latestRunId));
            }
            if (!reopened) await act(async () => { pinWorkflowOutput(scope, definitionId, pin); });
            await vi.waitFor(() => expect(screen.findByTestId('workflow-editor-step-io-test-step')).not.toBeNull());
            async function openTestReview() {
                await vi.waitFor(() => expect(screen.root.findAllByType(WorkflowRunComposer)).toHaveLength(0));
                await screen.pressByTestIdAsync('workflow-editor-step-io-test-step');
                await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
            }
            async function submitTestReview(count: number) {
                await screen.pressByTestIdAsync('workflow-run-inputs-run');
                await vi.waitFor(() => expect(startRequests()).toHaveLength(count));
                return startRequests()[count - 1]!;
            }
            async function testReview(count: number, expectedInput?: string, editedInput?: string) {
                await openTestReview();
                if (expectedInput !== undefined) {
                    const input = screen.root.findByType(WorkflowRunComposer).findByType(AgentInput);
                    expect(input.props.value).toBe(expectedInput);
                    if (editedInput !== undefined) await act(async () => invokeTestInstanceHandler(input, 'onChangeText', editedInput));
                }
                return await submitTestReview(count);
            }
            if (retriedItem) {
                const { readWorkflowPinnedOutputs } = await import('@/sync/domains/workflows/workflowPinnedOutputs');
                const io = 'workflow-editor-step-io';
                const choose = async (id: string) => {
                    await screen.pressByTestIdAsync(`${io}-select-occurrence`);
                    await act(async () => { reportPopoverContentLayout(screen, { width: 300, height: 320 }); });
                    await screen.pressByTestIdAsync(`${io}-occurrence-${id}`);
                };
                await screen.pressByTestIdAsync(`${io}-tabs:output`);
                await vi.waitFor(() => expect(screen.findByTestId(`${io}-select-occurrence`)).not.toBeNull());
                await choose('review-0-0');
                await choose('review-1-0');

                const retry = iterationAttempt(1, 1, 6, 'Second item retry result');
                const next = iterationAttempt(2, 0, 8);
                async function publish(detail: WorkflowInvocationDetailV1, frame?: ReturnType<typeof itemFrame>) {
                    items.push(detail);
                    if (frame) frames.push(frame);
                    await act(async () => getStorage().getState().applyWorkflowRunInvocationPage({
                        runId: latestRunId, scope, mode: 'refresh', parentRevision: detail.parentRevision,
                        nextCursor: null, invocations: [...(frame ? [frame] : []), detail.index], invocationDetails: [detail],
                    }));
                }
                await publish(retry);
                await vi.waitFor(() => expect(screen.getTextContent()).toContain(retry.progress.result));
                await publish(next, itemFrame(2, 7));
                expect.soft(screen.getTextContent()).toContain(retry.progress.result);
                const pinButton = screen.findByTestId(`${io}-output-pin`);
                expect.soft(pinButton).not.toBeNull();
                if (pinButton) {
                    await screen.pressByTestIdAsync(`${io}-output-pin`);
                    await vi.waitFor(() => expect(readWorkflowPinnedOutputs(scope, definitionId)).toContainEqual({
                        occurrencePath, output: retry.progress.result,
                    }));
                }

                const request = await testReview(1, 'release');
                expect(request.source).toMatchObject({ kind: 'inline', testStep: { fromOccurrencePath: occurrencePath,
                    seed: { seededFromRunId: latestRunId, sourceAttemptId: retry.index.id } } });
                return;
            }
            if (cleared) {
                const { WorkflowStepIoOverlay } = await import('../editor/stepIo/WorkflowStepIoOverlay');
                const overlay = () => screen.root.findByType(WorkflowStepIoOverlay);
                const notify = 'workflow-run-inputs-notify';
                const expectChecked = (choice: 'yes' | 'unset', phase: string) => {
                    expect(screen.findHostByTestId(`${notify}:${choice}`)?.props.accessibilityState.checked, phase).toBe(true);
                };
                const openNotifyReview = async () => {
                    await openTestReview();
                    await screen.pressByTestIdAsync('workflow-run-inputs-inputs-chip');
                    await vi.waitFor(() => expect(screen.findHostByTestId(`${notify}:unset`)).not.toBeNull());
                };
                await openNotifyReview();
                expectChecked('yes', 'source Run input');
                await screen.pressByTestIdAsync(`${notify}:unset`);
                expectChecked('unset', 'manually cleared in Review');
                const first = await submitTestReview(1);
                const expectedStep = { fromOccurrencePath: occurrencePath, seed: historicalSeed, mockOutputs: [pin] };
                expect(first.source).toMatchObject({ kind: 'inline', testStep: expectedStep });
                expect(first.inputs).toBeUndefined();

                try {
                    await vi.waitFor(() => expect(overlay().props.runId).toBe(first.runId));
                    expect(overlay().props.runDetail?.run.id).not.toBe(first.runId);
                    await openNotifyReview();
                    expectChecked('yes', 'while the accepted Test Run detail is pending');
                    await dismissReview();
                } finally {
                    releaseTestDetail.resolve();
                }
                await vi.waitFor(() => expect(overlay().props.runDetail?.run.id).toBe(first.runId));
                await openNotifyReview();
                expectChecked('yes', 'after the accepted Test Run detail arrives');
                const repeated = await submitTestReview(2);
                expect(repeated).toMatchObject({
                    inputs: { notify: true }, source: { kind: 'inline', testStep: expectedStep },
                });
                return;
            }
            if (reopened) {
                await vi.waitFor(() => expect(screen.getTextContent()).toContain(`Result for ${latestRunId}`));
                const repeated = await testReview(1, 'release');
                expect(repeated.source).toMatchObject({ kind: 'inline', testStep: { fromOccurrencePath: occurrencePath,
                    seed: historicalSeed } });
                expect(repeated.source).not.toHaveProperty('testStep.mockOutputs');
                expect(runStart.mock.calls[0]?.[1]).toMatchObject(earlierRunProject);
                return;
            }
            const recordedRunId = scenario === 'Last run inputs' || retainedRun ? latestRunId : earlierRunId;
            const first = await testReview(1, scenario === 'debug replay' ? undefined : branchForRun(recordedRunId), nested ? 'manual' : undefined);
            if (scenario !== 'debug replay') {
                expect(first.inputs).toEqual({ branch: nested ? 'manual' : branchForRun(recordedRunId) });
                expect(first.source).toMatchObject({ kind: 'inline', testStep: { fromOccurrencePath: occurrencePath,
                    seed: { seededFromRunId: recordedRunId, sourceAttemptId: `test-review-${recordedRunId}` } } });
                expect(runStart.mock.calls[0]?.[1]).toMatchObject(projectForRun(recordedRunId));
                if (retainedRun) {
                    const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
                    const { WorkflowEditorCanvas } = await import('../flow/WorkflowEditorCanvas');
                    const { WorkflowStepIoOverlay } = await import('../editor/stepIo/WorkflowStepIoOverlay');
                    const { updateWorkflowBlock } = await import('@happier-dev/protocol/workflows/workflowDefinitionEditV1');
                    const overlay = () => screen.root.findByType(WorkflowStepIoOverlay);
                    const editor = () => screen.root.findByType(WorkflowEditorBody);
                    await vi.waitFor(() => expect(overlay().props.runDetail?.run.id).toBe(first.runId));
                    const earlier = overlay().props.runChoices.find(run => run.id === earlierRunId);
                    expect(earlier).toBeDefined();
                    await act(async () => overlay().props.onSelectRun(earlier!.id));
                    await vi.waitFor(() => expect(overlay().props.runDetail?.run.id).toBe(earlierRunId));
                    await act(async () => {
                        const { draftStore, onChange } = editor().props;
                        onChange(updateWorkflowBlock(draftStore.get(), 'review', block => block.kind === 'wait'
                            ? { ...block, document: { ...block.document, text: 'Edited review' } } : block));
                    });
                    await screen.pressByTestIdAsync('workflow-editor-step-io-close');
                    await act(async () => editor().props.onChangeView('flow'));
                    const canvas = () => screen.root.findByType(WorkflowEditorCanvas);
                    await vi.waitFor(() => expect(canvas().props)
                        .toMatchObject({ runId: earlierRunId, runTitle: earlier!.title }));
                    await screen.pressByTestIdAsync(`${canvas().props.testIDPrefix}-node-review`);
                    await vi.waitFor(() => expect(overlay().props.runDetail?.run.id).toBe(earlierRunId));
                    const second = await testReview(2, 'maintenance');
                    expect(second.source).toMatchObject({ kind: 'inline', testStep: { fromOccurrencePath: occurrencePath,
                        seed: historicalSeed } });
                    await vi.waitFor(() => expect(overlay().props.runId).toBe(second.runId));
                    return;
                }
                if (nested) {
                    const { WorkflowStepIoOverlay } = await import('../editor/stepIo/WorkflowStepIoOverlay');
                    const overlay = () => screen.root.findByType(WorkflowStepIoOverlay);
                    expect(overlay().props.runId).toBe(first.runId);
                    expect(overlay().props.runDetail?.run.id).not.toBe(first.runId);
                    const repeated = await testReview(2, 'manual');
                    const expectedStep = { fromOccurrencePath: occurrencePath, seed: historicalSeed, mockOutputs: [pin] };
                    expect(repeated).toMatchObject({ inputs: { branch: 'manual' }, source: { kind: 'inline', testStep: expectedStep } });

                    releaseTestDetail.resolve();
                    recent.unshift({ ...recent[0]!, runId: repeated.runId });
                    await screen.unmount();
                    screen = await openEditor();
                    await screen.pressByTestIdAsync('workflow-editor-wait-review-summary-prompt');
                    if (screen.findByTestId('workflow-editor-step-io') === null) {
                        await screen.pressByTestIdAsync('workflow-editor-wait-review-options');
                    }
                    await vi.waitFor(() => expect(overlay().props.runDetail?.run.id).toBe(repeated.runId));
                    const afterReopen = await testReview(3, 'manual');
                    expect(afterReopen).toMatchObject({ inputs: { branch: 'manual' }, source: { kind: 'inline', testStep: expectedStep } });

                    await screen.pressByTestIdAsync('workflow-editor-step-io-close');
                    await openRunNow();
                    await screen.pressByTestIdAsync('workflow-run-inputs-run');
                    await vi.waitFor(() => expect(startRequests()).toHaveLength(4));
                    expect(startRequests()[3]?.inputs).toEqual({ branch: 'main' });
                    expect(startRequests()[3]?.source).not.toHaveProperty('testStep');
                }
                if (scenario === 'Earlier run with Debug open') {
                    const { WorkflowStepIoOverlay } = await import('../editor/stepIo/WorkflowStepIoOverlay');
                    const overlay = () => screen.root.findByType(WorkflowStepIoOverlay);
                    expect(overlay().props.runId).toBe(first.runId);
                    await vi.waitFor(() => expect(screen.getTextContent()).toContain(`Result for ${first.runId}`));

                    await act(async () => { unpinWorkflowOutput(scope, definitionId, pin.occurrencePath); });
                    const repeated = await testReview(2, 'maintenance');
                    expect(repeated.source).toMatchObject({ kind: 'inline', testStep: { fromOccurrencePath: occurrencePath,
                        seed: { seededFromRunId: earlierRunId, sourceAttemptId: `test-review-${earlierRunId}` } } });
                    expect(repeated.source).not.toHaveProperty('testStep.mockOutputs');
                    expect(runStart.mock.calls[1]?.[1]).toMatchObject(earlierRunProject);
                    await vi.waitFor(() => expect(screen.getTextContent()).toContain(`Result for ${repeated.runId}`));

                    await act(async () => overlay().props.onSelectRun(earlierRunId));
                    expect(overlay().props.runId).toBe(earlierRunId);
                    await vi.waitFor(() => expect(screen.getTextContent()).toContain(`Result for ${earlierRunId}`));
                }
                if (scenario === 'Last run inputs') {
                    const { WorkflowStepIoOverlay } = await import('../editor/stepIo/WorkflowStepIoOverlay');
                    const overlay = () => screen.root.findByType(WorkflowStepIoOverlay);
                    await vi.waitFor(() => expect(overlay().props.runDetail?.run.id).toBe(first.runId));
                    const repeated = await testReview(2, 'release');
                    expect(repeated.source).toMatchObject({ kind: 'inline', testStep: {
                        seed: { seededFromRunId: latestRunId, sourceAttemptId: `test-review-${latestRunId}` },
                    } });
                    expect(runStart.mock.calls[1]?.[1]).toMatchObject(lastRunProject);

                    await act(async () => overlay().props.onSelectRun(earlierRunId));
                    await vi.waitFor(() => expect(overlay().props.runDetail?.run.id).toBe(earlierRunId));
                    const earlier = await testReview(3, 'maintenance');
                    expect(earlier.source).toMatchObject({ kind: 'inline', testStep: {
                        seed: { seededFromRunId: earlierRunId, sourceAttemptId: `test-review-${earlierRunId}` },
                    } });
                    expect(runStart.mock.calls[2]?.[1]).toMatchObject(earlierRunProject);

                    await screen.pressByTestIdAsync('workflow-editor-step-io-close');
                    await openRunNow();
                    await screen.pressByTestIdAsync('workflow-run-inputs-run');
                    await vi.waitFor(() => expect(startRequests()).toHaveLength(4));
                    expect(startRequests()[3]?.inputs).toEqual({ branch: 'my-next-branch' });
                    expect(runStart.mock.calls[3]?.[1]).toMatchObject(currentProject);
                }
                return;
            }
            expect(runStart.mock.calls[0]?.[1]).toMatchObject(project);
            expect(first.inputs).toEqual({ branch: 'accepted-branch' });
            expect(first.source).toMatchObject({ kind: 'inline', testStep: { fromOccurrencePath: occurrencePath, seed, mockOutputs: [pin] } });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(`Result for ${first.runId}`));
            await act(async () => { unpinWorkflowOutput(scope, definitionId, pin.occurrencePath); });
            const second = await testReview(2);
            expect(runStart.mock.calls[1]?.[1]).toMatchObject(project);
            expect(second.inputs).toEqual({ branch: 'accepted-branch' });
            expect(second.runId).not.toBe(first.runId);
            expect(second.source).toMatchObject({ kind: 'inline', testStep: { fromOccurrencePath: occurrencePath } });
            expect(second.source).not.toHaveProperty('testStep.mockOutputs');
            expect(definitionWrites()).toHaveLength(0);
            expect(unexpectedOperations).toEqual([]);
            expect(second.source).toHaveProperty('testStep.seed', seed);

            await vi.waitFor(() => expect(screen.getTextContent()).toContain(`Result for ${second.runId}`));
            await screen.pressByTestIdAsync('workflow-editor-step-io-test-step');
            await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
            await dismissReview();
            await screen.pressByTestIdAsync('workflow-editor-step-io-close');
            await openRunNow();
            await screen.pressByTestIdAsync('workflow-run-inputs-run');
            await vi.waitFor(() => expect(startRequests()).toHaveLength(3));
            expect(startRequests()[2]?.inputs).toEqual({ branch: 'main' });
            expect(startRequests()[2]?.source).not.toHaveProperty('testStep');
        } finally {
            releaseTestDetail.resolve();
            restorePopover();
            if (retriedItem) unpinWorkflowOutput(scope, definitionId, occurrencePath);
            unpinWorkflowOutput(scope, definitionId, pin.occurrencePath);
            await screen.unmount();
        }
    });

    it.each(['saved', 'seeded', 'repository', 'builtin'] as const)('opens the %s editor in List on a phone and keeps a chosen Canvas across widths', async (host) => {
        const { storeWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { storeRepositoryWorkflowTargetSeed } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
        const { WorkflowRepositoryEditorRoute } = await import('./WorkflowRepositoryEditor');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Account');
        const definitionId = '8fab3a81-5e64-4000-8000-000000000003';
        const path = '.happier/workflows/checks.yaml';
        const project = { machineId: 'repository-machine', directory: '/repository' };
        if (host === 'saved') await seedSavedDefinition(definitionId);
        if (host === 'repository') runBoundaries.set(new URL(appliedHome.serverUrl).origin,
            await answerExternalActionAccountForHome(home, appliedHome.serverId, {
                machineId: project.machineId, tokenEpoch: 0, actionId: 'workflow.definition.get',
                execute: () => ({ workflow: `repo:${path}`, path, digest: 'a'.repeat(64), consent: 'review_required',
                    document: { kind: 'happier.workflow', version: 1, definition: savedAgentDefinition() }, yaml: 'version: 1\n' }),
            }));
        const prefix = host === 'builtin' ? 'workflow-builtin' : host === 'repository' ? 'workflow-repository-editor' : 'workflow-editor';
        let seedId = '';
        const editor = () => {
            switch (host) {
                case 'saved': return <AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>;
                case 'seeded': return <AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId: seedId }} /></AppPaneProvider>;
                case 'repository': return <AppPaneProvider><WorkflowRepositoryEditorRoute seedId={seedId} lifetime={lifetime} /></AppPaneProvider>;
                case 'builtin': return <AppPaneProvider><WorkflowBuiltinEditorHostScreen workflow="builtin:plan-with-a-panel" /></AppPaneProvider>;
            }
        };
        const open = async (width: number) => {
            viewport.width = width;
            // Each opening consumes a fresh seed.
            if (host === 'repository') seedId = storeRepositoryWorkflowTargetSeed({ workflow: `repo:${path}`, project }, lifetime);
            if (host === 'seeded') seedId = storeWorkflowDefinitionDraftSeed({ name: 'Prepared Workflow', definition: savedAgentDefinition() });
            const screen = await renderScreen(editor());
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(WorkflowEditorBody)).toHaveLength(1));
            if (host === 'seeded') expect(screen.root.findByType(WorkflowEditorBody).props.draftStore.get().blocks)
                .toMatchObject(savedAgentDefinition().blocks.map(block => ({ id: block.id })));
            return screen;
        };
        const shown = (screen: Awaited<ReturnType<typeof open>>) => {
            const list = screen.findHostByTestId(`${prefix}-steps-presentation`);
            return { list: list !== null && StyleSheet.flatten(list.props.style)?.display !== 'none',
                canvas: screen.findHostByTestId(`${prefix}-flow-starts-when`) !== null };
        };
        const resize = async (screen: Awaited<ReturnType<typeof open>>, width: number) => {
            viewport.width = width;
            await screen.update(editor());
        };

        const wide = await open(1280);
        if (host === 'repository') {
            await wide.pressByTestIdAsync(`${prefix}-view:sentence`);
            const clause = 'workflows.triggers.card.manualSentence';
            const sentence = wide.findHostByTestId(`${prefix}-sentence`);
            expect(sentence?.findAll(node => node.props.children === clause).length).toBeGreaterThan(0);
        }
        await act(async () => wide.root.findByType(WorkflowEditorBody).props.onChangeView('flow'));
        expect(shown(wide)).toEqual({ list: false, canvas: true });
        if (host === 'repository') {
            const starts = wide.findHostByTestId(`${prefix}-flow-starts-when`);
            expect(starts?.findAll(node => node.props.children === 'workflows.triggers.card.manualSentence').length).toBeGreaterThan(0);
        }
        const localSettings = getStorage().getState().localSettings;
        try {
            await act(async () => getStorage().setState({ localSettings: { ...localSettings, uiMultiPanePanelsEnabled: false } }));
            expect(shown(wide)).toEqual({ list: false, canvas: true });
        } finally {
            await act(async () => getStorage().setState({ localSettings }));
        }
        await resize(wide, 390);
        expect(shown(wide)).toEqual({ list: false, canvas: true });
        expect(wide.findHostByTestId(`${prefix}-header`)).not.toBeNull();
        await resize(wide, 1280);
        expect(shown(wide)).toEqual({ list: false, canvas: true });
        await wide.unmount();

        const phone = await open(390);
        expect(shown(phone)).toEqual({ list: true, canvas: false });
        if (host === 'seeded') {
            const stepId = savedAgentDefinition().blocks[0]!.id;
            await phone.pressByTestIdAsync(`${prefix}-step-${stepId}-open`);
            expect(phone.findByTestId(`${prefix}-step-io`)).not.toBeNull();
            await phone.pressByTestIdAsync(`${prefix}-step-io-close`);
            expect(shown(phone)).toEqual({ list: true, canvas: false });
        }
        await phone.pressByTestIdAsync(`${prefix}-view:flow`);
        expect(shown(phone)).toEqual({ list: false, canvas: true });
        if (host === 'builtin') {
            expect(phone.findByTestId(`${prefix}-duplicate`)).not.toBeNull();
            expect(phone.findByTestId(`${prefix}-flow-slot-root-0`)).toBeNull();
        }
        await phone.unmount();
    });

    it('only offers eligible editor views to shell and palette commands from a phone Sentence', async () => {
        const { PresentedDetailNavigationProvider } = await import('@/components/appShell/rightSidebar/usePresentedDetailNavigation');
        const { createMountedCurrentUiContextWrapper } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { readCurrentUiContextActionReader } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
        const { invokeScopeAction } = await import('@/sync/ops/actions/scopeActionFamily');
        const definitionId = '8fab3a81-5e64-4000-8000-000000000005';
        await seedSavedDefinition(definitionId);
        viewport.width = 390;
        const editor = () => <AppPaneProvider><PresentedDetailNavigationProvider>
            <WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} />
        </PresentedDetailNavigationProvider></AppPaneProvider>;
        const screen = await renderScreen(editor(), { wrapper: await createMountedCurrentUiContextWrapper() });
        const localSettings = getStorage().getState().localSettings;
        const commands = () => readCurrentUiContextActionReader({ surface: 'agent' })!.readCurrentUiContext()!.commands.map(command => command.title);
        try {
            await screen.pressByTestIdAsync('workflow-editor-view:sentence');
            for (const uiMultiPanePanelsEnabled of [true, false]) {
                await act(async () => getStorage().setState({ localSettings: { ...localSettings, uiMultiPanePanelsEnabled } }));
                expect(screen.findByTestId('workflow-editor-view:flow')).not.toBeNull();
                expect.soft(await invokeScopeAction('shell.column.get', { column: 'main' })).toMatchObject({
                    activeTab: 'sentence', items: expect.arrayContaining([expect.objectContaining({ id: 'flow', available: true })]),
                });
                expect.soft(await invokeScopeAction('shell.column.get', { column: 'side' })).toMatchObject({
                    items: expect.not.arrayContaining([expect.objectContaining({ id: 'flow' })]),
                });
                expect(commands()).toContain('workflows.tabs.sentence');
                expect(commands().filter(title => title === 'workflows.tabs.canvas')).toHaveLength(1);
            }
            viewport.width = 1280;
            await screen.update(editor());
            expect(commands().filter(title => title === 'workflows.tabs.canvas')).toHaveLength(1);
            expect(await invokeScopeAction('shell.column.get', { column: 'side' })).toMatchObject({
                items: [expect.objectContaining({ id: 'events', available: true })],
            });
            await act(async () => {
                expect(await invokeScopeAction('shell.column.set', { column: 'side', visible: true, tab: 'flow' }))
                    .toMatchObject({ ok: false, errorCode: 'client_control_unavailable' });
                expect(await invokeScopeAction('shell.column.set', { column: 'side', visible: true, tab: 'events' }))
                    .toEqual({ ok: true });
            });
            expect(await invokeScopeAction('shell.column.get', { column: 'main' })).toMatchObject({
                items: expect.arrayContaining([expect.objectContaining({ id: 'flow' })]),
            });
            await act(async () => { await invokeScopeAction('shell.column.set', { column: 'main', visible: true, tab: 'flow' }); });
            expect(screen.findByTestId('workflow-editor-flow-starts-when')).not.toBeNull();
        } finally {
            await screen.unmount();
            await act(async () => getStorage().setState({ localSettings }));
        }
    });

    it('opens the Agent Result directly and from Settings on a phone', async () => {
        viewport.width = 390;
        const definitionId = '8fab3a81-5e64-4000-8000-000000000001';
        await seedSavedDefinition(definitionId, createWorkflowDefinitionFixture({
            defaults: savedAgentDefinition().defaults,
            blocks: [{
                kind: 'step', id: 'prompt',
                document: { text: 'Name this report', references: [], attachments: [] },
                input: [],
                result: { kind: 'json', schema: { type: 'object', additionalProperties: false,
                    properties: { reportTitle: { type: 'string' } } } },
            }],
        }));
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>);
        await screen.pressByTestIdAsync('workflow-editor-step-prompt-open');
        const tabs = 'workflow-editor-step-io-tabs';
        const result = 'workflow-editor-step-io-output-result-field-reportTitle';
        await screen.pressByTestIdAsync(`${tabs}:step`);
        expect(screen.findHostByTestId('workflow-editor-step-io-step-replies')).toBeNull();
        await screen.pressByTestIdAsync(`${tabs}:output`);
        expect(screen.findByTestId('workflow-editor-step-io-output')).not.toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-step-io-output-format:result');
        expect(screen.findByTestId(result)).not.toBeNull();

        await screen.pressByTestIdAsync(`${tabs}:settings`);
        expect(screen.findByTestId(result)).toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-inspector-replies');
        expect(screen.findByTestId(result)).not.toBeNull();
        expect(definitionWrites()).toHaveLength(0);
    });

    it('opens each nested Sentence step and returns to its selection on a phone', async () => {
        viewport.width = 390;
        const definitionId = '8fab3a81-5e64-4000-8000-000000000004';
        const definition = savedAgentDefinition();
        const step = definition.blocks[0];
        if (step?.kind !== 'step') throw new Error('Expected an Agent step');
        await seedSavedDefinition(definitionId, { ...definition, blocks: [{ ...step, onFailure: {
            then: 'continue', steps: [{ ...step, id: 'first-handler', name: 'Report the failure' },
                { ...step, id: 'second-handler', name: 'Record the failure' }],
        } }] });
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>);
        await screen.pressByTestIdAsync('workflow-editor-view:sentence');
        for (const [id, name] of [['first-handler', 'Report the failure'], ['second-handler', 'Record the failure']]) {
            const chip = `workflow-editor-sentence-step:${id}`;
            await screen.pressByTestIdAsync(chip);
            const back = screen.findByTestId('workflow-editor-step-io-close');
            expect(back).not.toBeNull();
            expect(screen.root.findAll(node => node.props.children === name && node.props.numberOfLines === 1).length).toBeGreaterThan(0);
            await screen.pressByTestIdAsync('workflow-editor-step-io-close');
            expect(screen.findByTestId(chip)?.props.accessibilityState?.selected).toBe(true);
        }
        await screen.unmount();
    });

    it('holds a Test run without a machine and says what is missing', async () => {
        getStorage().setState({ machines: {} });
        const definitionId = '8fab3a81-5e64-4000-8000-000000000002';
        await seedSavedDefinition(definitionId);
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        await screen.pressByTestIdAsync('workflow-editor-test-run');
        await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-reason-text')?.props.children).toBe('workflows.start.addToStart'));
        expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(true);
        expect(startRequests()).toHaveLength(0);
        await screen.unmount();
    });

    it('carries the Test Run footer onto an editable agent step (REVIEW-2 R6)', async () => {
        const definitionId = '8fab3a81-5e64-4000-8000-000000000002';
        await seedSavedDefinition(definitionId);
        runStart.mockImplementation(async (request) => ({ admission: 'created',
            run: createWorkflowRunSummaryFixture({ id: request.runId, sourceArtifactId: definitionId }) }));
        home.answer(appliedHome.serverId, storageRoute, { select: async input => {
            if (!input || typeof input !== 'object' || !('operation' in input)) throw new Error('Expected a storage request');
            const { operation, ...fields } = input as Record<string, unknown>;
            if (operation === 'invocations.list') return { body: { invocations: [], parentRevision: 1,
                keyCensus: runKeyCensus(String(fields.runId)), progressEnvelopesByInvocationId: {} } };
            if (operation === 'run-key.census') return { body: runKeyCensus(String(fields.runId)) };
            throw new Error(`Unexpected test-run storage request: ${String(operation)}`);
        } });
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { WorkflowStepDataEditor } = await import('../editor/WorkflowStepDataEditor');
        const changeWhere = screen.root.findByType(WorkflowEditorBody).props.onChangeProjectTarget;
        if (!changeWhere) throw new Error('Expected the editor target control');
        await act(async () => { changeWhere({ machineId: 'machine-1', directory: '/repo' }); });
        await screen.pressByTestIdAsync('workflow-editor-test-run');
        // Nothing is left to choose for the person's own draft, so one press starts it.
        await vi.waitFor(() => expect(startRequests()).toHaveLength(1));
        await screen.pressByTestIdAsync('workflow-editor-view:steps');
        // An editable document's agent step gets the Test Run's output line (output, duration, Open details) too.
        await vi.waitFor(() => expect(screen.root.findAllByType(WorkflowStepDataEditor)
            .some((node) => node.props.editable === true && node.props.footerAccessory != null)).toBe(true));
        await screen.unmount();
    });

    it.each(['in the box', 'in the editor'] as const)('Automate on a Project in a remote workspace says so, fills in no place and runs where the person picks one %s', async (picked) => {
        const { WorkflowSentenceView } = await import('../sentence/WorkflowSentenceView');
        const { ProjectAutomationsWidgetBody } = await import('@/components/projects/widgets/ProjectAutomationsWidgetBody');
        const { WidgetFrame } = await import('@/components/widgets/frame/WidgetFrame');
        const { WidgetFrameBodyMetaContext } = await import('@/components/widgets/frame/widgetFrameBodyCaption');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { router } = await import('expo-router');
        const checkout = { v: 2, kind: 'managed', id: 'coder-checkout', serverId: appliedHome.serverId, machineId: 'machine-1',
            managedId: 'qa-rws-workspace', controller: { machineId: 'machine-1', installationId: 'controller-install' },
            rootPath: '/home/coder/qa-rws-repo', createdAtMs: 1 } as const;
        function ProjectAutomations() {
            const [meta, setMeta] = React.useState<React.ReactNode>(null);
            return <WidgetFrameBodyMetaContext.Provider value={setMeta}>
                <WidgetFrame testID="project-automations" frameStyle="card" placement="home" title="Automations"
                    meta={meta} body={{ kind: 'content', children: <ProjectAutomationsWidgetBody
                        target={{ kind: 'project', projectKey: 'coder-repo', checkout }} serverId={appliedHome.serverId} /> }} />
            </WidgetFrameBodyMetaContext.Provider>;
        }
        runStart.mockImplementation(async request => ({ admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId }) }));
        const screen = await renderScreen(<AppPaneProvider><ProjectAutomations /></AppPaneProvider>, {
            createNodeMock: () => ({ getBoundingClientRect: () => ({ left: 600, top: 100, width: 160, height: 40 }),
                addEventListener: () => {}, removeEventListener: () => {}, scrollTo: () => {},
                measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        await screen.pressByTestIdAsync('subject-triggers-add');
        const note = () => screen.findByTestId('workflow-builder-sentence-where-note');
        const chosenProject = { machineId: 'machine-1', directory: '/repo' };
        expect(note()?.props.children).toBe('workflows.sentence.remoteWorkspaceProject');
        expect(screen.root.findByType(WorkflowSentenceView).props.place.target).toBeNull();
        if (picked === 'in the box') {
            await act(async () => { screen.root.findByType(WorkflowSentenceView).props.place.onChange?.(chosenProject); });
            expect(note()).toBeNull();
        }
        await screen.pressByTestIdAsync('workflow-builder-open-editor');
        const entry = vi.mocked(router.push).mock.calls.at(-1)?.[0];
        if (typeof entry !== 'object' || typeof entry.params?.definitionDraftSeedId !== 'string') {
            throw new Error('Automate did not open a seeded editor');
        }
        await screen.update(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'new',
            definitionDraftSeedId: entry.params.definitionDraftSeedId }} /></AppPaneProvider>);
        const body = screen.root.findByType(WorkflowEditorBody);
        if (picked === 'in the box') expect(body.props.projectTarget).toEqual(chosenProject);
        else {
            expect(body.props.projectTarget).toBeNull();
            await act(async () => { body.props.onChangeProjectTarget?.(chosenProject); });
        }
        await act(async () => {
            const draft = body.props.draftStore.get();
            body.props.onChange({ ...draft, defaults: savedAgentDefinition().defaults,
                blocks: [{ kind: 'step', id: 'check', input: [], result: { kind: 'text' },
                document: { text: 'Check the repository', references: [], attachments: [] } }] });
        });
        await act(async () => {
            body.props.onChangeExecutionTarget?.('session');
        });
        const run = screen.findByTestId('workflow-editor-run-now');
        expect(run?.props.accessibilityHint).toBeUndefined();
        await screen.pressByTestIdAsync('workflow-editor-run-now');
        await vi.waitFor(() => expect(runStart.mock.calls.map(([, acceptedProject]) => acceptedProject)).toEqual([expect.objectContaining(chosenProject)]));
    });

    it('runs the reviewed saved draft with its granted Team without saving or substituting saved contents', async () => {
        appliedHome.serverUrl = 'https://workflow.example';
        appliedHome.serverId = (await addComposerHome('Workflow Home', appliedHome.serverUrl)).id;
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        getStorage().setState({ profileScope: { serverId: getActiveServerSnapshot().serverId, accountId: 'account-a' } });
        home.answer(appliedHome.serverId, '/v3/automations', { body: { automations: [], nextCursor: null } });
        home.answer(appliedHome.serverId, '/v1/teams/get', { body: teamSummaryFixture({ id: 'team-a', name: 'Builders',
            viewerRole: 'member', capabilities: teamCapabilitiesFixture({}) }) });
        const definitionId = '8fab3a81-5e64-4000-8000-000000000001';
        const definition = createWorkflowDefinitionFixture({ inputs: [], blocks: [{ kind: 'wait', id: 'review',
            document: { text: 'Saved contents', references: [], attachments: [] } }] });
        await seedSavedDefinition(definitionId, definition, 'Shared draft');
        home.answer(appliedHome.serverId, `/v1/artifacts/${definitionId}/access/grants`, { body: { artifactId: definitionId,
            ownerAccountId: 'account-a', access: 'owner', grants: [{ principal: { kind: 'team', teamId: 'team-a' },
                accessLevel: 'edit', createdByAccountId: 'account-a', createdAt: 1, display: { name: 'Builders' } }] } });
        runStart.mockImplementation(async (request) => {
            return { admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId,
                sourceArtifactId: definitionId, visibleTeamId: 'team-a' }) };
        });
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const body = screen.root.findByType(WorkflowEditorBody);
        await act(async () => {
            const block = body.props.draftStore.get().blocks[0];
            if (block.kind !== 'wait') throw new Error('Expected the reviewed wait block');
            body.props.onChange({ ...body.props.draftStore.get(), blocks: [{ ...block, document: {
                ...block.document, text: 'Reviewed unsaved contents',
            } }] });
            const onChangeProjectTarget = body.props.onChangeProjectTarget;
            if (!onChangeProjectTarget) throw new Error('Missing workflow Project target handler');
            onChangeProjectTarget({ machineId: 'machine-1', directory: '/repo' });
        });
        await screen.pressByTestIdAsync('workflow-editor-run-now');
        // With one Team there is nothing to choose, so the press starts what is on the page.
        await vi.waitFor(() => expect(startRequests()).toHaveLength(1));
        expect(startRequests()[0]).toMatchObject({
            source: { kind: 'inline', sourceArtifactId: definitionId, visibleTeamId: 'team-a',
                definition: { blocks: [{ document: { text: 'Reviewed unsaved contents' } }] } },
        });
        const { router } = await import('expo-router');
        expect(router.push).toHaveBeenLastCalledWith(`/workflows/runs/${startRequests()[0]!.runId}?serverId=${encodeURIComponent(getStorage().getState().profileScope!.serverId)}`);
        expect(definitionWrites()).toHaveLength(0);
    });

    it.each(['anomaly', 'ordinary'] as const)('saves and runs the draft with its %s Notify guard', async (guard) => {
        const { NOTIFICATION_NOTIFY_ME_ACTION_ID } = await import('@happier-dev/protocol/actions/notificationConfigurationActionIds');
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const definitionId = '8fab3a81-5e64-4000-8000-000000000001';
        const agent = savedAgentDefinition().blocks[0]!;
        const producer = { blockId: agent.id, scope: { kind: 'current' as const } };
        const notice: Extract<WorkflowBlock, { kind: 'action' }> = {
            kind: 'action', id: 'notice', actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID,
            input: { message: { kind: 'result', producer, path: [] } },
            onlyWhen: guard === 'anomaly' ? {
                kind: 'anomaly', series: { kind: 'result', producer: { blockId: 'series', scope: { kind: 'current' } }, path: [] },
                robustScoreThreshold: 3, minAbsoluteChange: 5, minPercentChange: 10, seasonality: 'none', cooldownMs: 0,
            } : { kind: 'exists', value: { kind: 'literal', value: true } },
        };
        const definition = createWorkflowDefinitionFixture({ defaults: savedAgentDefinition().defaults, blocks: [
            { kind: 'code', id: 'series', input: [], code: 'return { periods: [], provenance: { queryRef: "series", completeness: { complete: true } } };' },
            agent, notice,
        ] });
        await seedSavedDefinition(definitionId, definition);
        runStart.mockImplementation(async request => ({
            admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId }),
        }));
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>);
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflow-editor-name')).not.toBeNull());
        const setProject = screen.findByType(WorkflowEditorBody).props.onChangeProjectTarget;
        if (!setProject) throw new Error('Expected Workflow placement control');
        await act(async () => { setProject({ machineId: 'machine-1', directory: '/repo' }); });
        await act(async () => { screen.changeTextByTestId('workflow-editor-name', 'Saved Notify'); });
        await screen.pressByTestIdAsync('workflow-editor-save');
        await waitForHomeGovernance(async () => {
            const saved = await getWorkflowDefinition({ definitionId });
            expect(saved.metadata.title).toBe('Saved Notify');
            expect(saved.definition.blocks.find(block => block.id === notice.id)).toMatchObject({ onlyWhen: notice.onlyWhen });
        });

        await act(async () => { screen.changeTextByTestId('workflow-editor-name', 'Unsaved Notify'); });
        await screen.pressByTestIdAsync('workflow-editor-run-now');
        await waitForHomeGovernance(() => expect(startRequests()).toHaveLength(1));
        expect(startRequests()[0]).toMatchObject({ metadata: { title: 'Unsaved Notify' }, source: {
            kind: 'inline', definition: { blocks: expect.arrayContaining([expect.objectContaining({ id: notice.id, onlyWhen: notice.onlyWhen })]) },
        } });
    });

    it.each([undefined, 'stop', 'keep'] as const)('saves and reopens a Workflow computer preset with end effect %s without starting a computer', async effect => {
        const { ManagedMachinePresetCreateInputV1Schema, ManagedMachinePresetV1Schema, MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1 } =
            await import('@happier-dev/protocol/machines/managed/managedMachinePresetV1');
        const { createMachinePresetCollectionClient } = await import('@/sync/ops/machines/machinePresetCollectionClient');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const serverId = appliedHome.serverId;
        const homeId = 'srv_composer-server-a-example';
        const accountId = 'account-a';
        const definitionId = '8fab3a81-5e64-4000-8000-000000000022';
        const name = 'Review the deployment';
        const funding = { kind: 'home', size: 'small' } as const;
        getStorage().getState().applySettingsLocal({ managedMachineCreationEnabled: true });
        home.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: { managedMachineCreationEnabled: true } }, version: 1 } });
        await home.setActionPolicy(serverId, ['machines.presets.create'], 'ui', 'allowed');
        home.answer(serverId, '/v1/machines/managed/cloud-computers', { body: {
            sizes: ['small'], sources: [{ includedMillicredits: 30_000, availableMillicredits: 24_000 }],
        } });
        home.answer(serverId, '/v1/machines/presets/recipient-census', { body: { kind: 'ready', contentEncryptionMode: 'plain', recipients: [] } });
        const stored: { preset?: ReturnType<typeof ManagedMachinePresetV1Schema.parse> } = {};
        home.answer(serverId, '/v1/machines/presets/list', { select: () => ({ body: { kind: 'listed', presets: stored.preset ? [stored.preset] : [] } }) });
        home.answer(serverId, '/v1/machines/presets/create', { select: input => {
            stored.preset = ManagedMachinePresetV1Schema.parse({ ...ManagedMachinePresetCreateInputV1Schema.parse(input), revision: 1 });
            return { body: { kind: 'saved', preset: stored.preset } };
        } });
        home.answer(serverId, '/v1/machines/presets/get', { select: input => (input as { id: string }).id === stored.preset?.id
            ? { body: { kind: 'found', preset: stored.preset } } : { body: { kind: 'refused', code: 'preset_not_found' } } });
        await seedSavedDefinition(definitionId, savedAgentDefinition(), name);
        const view = <AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>;
        const screen = await renderScreen(view, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        const row = `workflow-editor-machine-managed-machine:${homeId}:cloud:own`;
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('workflow-editor-view:steps')).not.toBeNull());
            await screen.pressByTestIdAsync('workflow-editor-view:steps');
            if (!screen.findByTestId('agent-input-machine-chip')) await screen.pressByTestIdAsync('workflow-editor-how-where-caret');
            await screen.pressByTestIdAsync('agent-input-machine-chip');
            await act(async () => { reportPopoverContentLayout(screen, { width: 520, height: 320 }); });
            await waitForHomeGovernance(() => expect(screen.findByTestId(row)).not.toBeNull());
            await screen.pressByTestIdAsync(row);
            await waitForHomeGovernance(() => {
                expect(screen.findByTestId('workflow-run-end-effect:delete')).not.toBeNull();
                const use = screen.findByTestId('managed-config.use');
                expect(use).not.toBeNull();
                expect(use?.props.disabled).not.toBe(true);
            });
            expect(home.requestsFor('/v1/machines/presets/create')).toHaveLength(0);
            // Before saving, the choice says what goes with the computer; only the chosen one says what it means.
            expect(screen.findByTestId('workflow-run-end-effect-means:delete')).not.toBeNull();
            if (effect) await screen.pressByTestIdAsync(`workflow-run-end-effect:${effect}`);
            expect(screen.findByTestId(`workflow-run-end-effect-means:${effect ?? 'delete'}`)).not.toBeNull();
            if (effect) expect(screen.findByTestId('workflow-run-end-effect-means:delete')).toBeNull();
            await screen.pressByTestIdAsync('managed-config.use');
            await waitForHomeGovernance(() => expect(screen.root.findByType(WorkflowEditorBody).props.projectTarget)
                .toHaveProperty('sessionPlacement', { kind: 'preset', homeId, presetId: stored.preset?.id }));
            expect(stored.preset).toMatchObject({ owner: { kind: 'account', accountId }, workflowRunEndEffect: effect ?? 'delete',
                content: { t: 'plain', v: { name, funding } } });
            expect(stored.preset).not.toHaveProperty('retention');
            await screen.pressByTestIdAsync('workflow-editor-save');
            await waitForHomeGovernance(() => expect(screen.root.findByType(WorkflowEditorBody).props.savePending).toBe(false));
        } finally { await screen.unmount(); }
        const preset = stored.preset;
        if (!preset) throw new Error('Expected the Home to save a preset');
        const reopened = await renderScreen(view);
        try {
            await waitForHomeGovernance(() => expect(reopened.root.findByType(WorkflowEditorBody).props.projectTarget)
                .toHaveProperty('sessionPlacement', { kind: 'preset', homeId, presetId: preset.id }));
            const read = await createMachinePresetCollectionClient({ serverId, accountId }, homeId)
                .read('machines.presets.get', { homeId, id: preset.id });
            expect(read).toMatchObject({ kind: 'succeeded', value: { kind: 'found', preset: { name, workflowRunEndEffect: effect ?? 'delete' } } });
        } finally { await reopened.unmount(); }
        expect(home.requestsFor(MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1)).toHaveLength(0);
        // The Home inventory lists via POST. Other managed-machine calls here could enter paid paths.
        expect(home.requests.filter(request => request.method !== 'GET' && request.path.startsWith('/v1/machines/managed/')
            && request.path !== '/v1/machines/managed/actions/list')).toEqual([]);
        expect(runStart).not.toHaveBeenCalled();
    });

    it('runs a Workflow whose only place is a saved cloud computer', async () => {
        appliedHome.serverUrl = 'https://workflow.example';
        appliedHome.serverId = (await addComposerHome('Workflow Home', appliedHome.serverUrl)).id;
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        getStorage().setState({ profileScope: { serverId: getActiveServerSnapshot().serverId, accountId: 'account-a' } });
        home.answer(appliedHome.serverId, '/v3/automations', { body: { automations: [], nextCursor: null } });
        const homeId = 'srv_composer-workflow-example';
        const { createPlainManagedMachinePresetFixture } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
        const { ManagedMachineV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
        const preset = createPlainManagedMachinePresetFixture({ id: 'cloud', homeId, revision: 1, name: 'Cloud', launch: {
            provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, name: 'Cloud', choices: {} },
            owner: { kind: 'account', accountId: 'account-a' }, hostedProviderSecretRef: { resourceId: 'key', resourceRevision: 1 }, workflowRunEndEffect: 'delete' });
        const machine = ManagedMachineV1Schema.parse({ id: 'cloud-machine', homeId, custodianAccountId: 'account-a', enrolledMachineId: 'machine-1',
            preset: { id: preset.id, revision: 1, contentEncryptionMode: 'plain' }, homePower: true, allocation: 'bound', creationState: 'active',
            desired: 'stop', desiredWhen: 'now', intentRevision: 2, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
            observation: { availability: 'present', power: 'stopped', storage: 'retained', observedAt: 1 } });
        home.answer(appliedHome.serverId, '/v1/machines/presets/get', { body: { kind: 'found', preset } });
        // The Home first makes the computer for this press, then it is there.
        let current = machine;
        let runId = '';
        const read = () => ({ machine: current, presetContent: { content: preset.content, recipientEnvelope: null } });
        home.answer(appliedHome.serverId, '/v1/machines/managed/controller/admit', { select: (input) => {
            runId = (input as { originalActionEnvelope: { input: { agentStart: { workflowRun: { runId: string } } } } })
                .originalActionEnvelope.input.agentStart.workflowRun.runId;
            const { enrolledMachineId: _enrolled, observation: _observation, ...unmade } = machine;
            current = ManagedMachineV1Schema.parse({ ...unmade,
                creationRequestId: (input as { requestId: string }).requestId, allocation: 'may-exist', desired: 'start',
                homeCreation: { pending: true } });
            return { body: { machine: current, presetContent: { content: preset.content, recipients: [] }, replayed: false } };
        } });
        home.answer(appliedHome.serverId, '/v1/machines/managed/actions/list', { select: () => ({ body: { machines: [read()] } }) });
        home.answer(appliedHome.serverId, '/v1/machines/managed/actions/get', { select: (input) => 'managedIds' in (input as object)
            ? { body: { items: [{ managedId: current.id, read: read() }] } }
            : 'creationRequestId' in (input as object) && current === machine ? { status: 404, body: { code: 'managed_not_found' } }
            : { body: read() } });
        const definitionId = '8fab3a81-5e64-4000-8000-000000000003';
        await seedSavedDefinition(definitionId, createWorkflowDefinitionFixture({ inputs: [], blocks: [{ kind: 'wait', id: 'review',
            document: { text: 'Saved contents', references: [], attachments: [] } }] }), 'Cloud draft');
        home.answer(appliedHome.serverId, `/v1/artifacts/${definitionId}/access/grants`, { body: { artifactId: definitionId,
            ownerAccountId: 'account-a', access: 'owner', grants: [] } });
        runStart.mockImplementation(async request => ({ admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId,
            sourceArtifactId: definitionId }) }));
        const place = { directory: '~' as const, sessionPlacement: { kind: 'preset' as const, homeId, presetId: preset.id } };
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        await act(async () => { screen.root.findByType(WorkflowEditorBody).props.onChangeProjectTarget?.(place); });
        expect(screen.root.findByType(WorkflowEditorBody).props.projectTarget).toEqual(place);
        await screen.pressByTestIdAsync('workflow-editor-run-now');
        await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
        // Each press makes a computer of its own: the sheet says so and what it costs, and starts nothing by itself.
        await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-computer-cost')).not.toBeNull());
        expect(runId).toBe('');
        await screen.pressByTestIdAsync('workflow-run-inputs-run');
        // While the start waits, the panel says what happens to the computer it waits for, as the Home pushes it.
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const push = () => act(async () => publishHomeAccountChange(appliedHome.serverId, [machine.id], { changeKinds: ['account'],
            managedMachineChangedIds: [machine.id], managedMachineInventoryAffect: true }));
        await vi.waitFor(() => expect(current).not.toBe(machine));
        await push();
        await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-starting')?.props.children)
            .toBe('managedMachines.creation.starting'));
        expect(runStart).not.toHaveBeenCalled();
        // As soon as the page itself says it, with Stop, the panel no longer lies over that.
        current = ManagedMachineV1Schema.parse({ ...current, intentRevision: 3,
            homeCreation: { pending: true, run: { runId, workflow: definitionId, title: 'Cloud draft' } } });
        await push();
        await vi.waitFor(() => expect(screen.findByTestId(`workflow-starting-computer:${runId}:stop`)).toBeTruthy());
        await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-modal')).toBeNull());
        expect(runStart).not.toHaveBeenCalled();
        current = machine;
        await push();
        // The Run starts on the computer the Home gave, never on one the person would need.
        await vi.waitFor(() => expect(runStart.mock.calls.map(([, project]) => project)).toEqual([{ machineId: 'machine-1', directory: '~' }]));
    });

    it('reopens the Run draft and starts on the computer kept after closing during creation', async () => {
        appliedHome.serverUrl = 'https://workflow.example';
        appliedHome.serverId = (await addComposerHome('Workflow Home', appliedHome.serverUrl)).id;
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const { serverId } = appliedHome;
        getStorage().setState({ profileScope: { serverId: getActiveServerSnapshot().serverId, accountId: 'account-a' } });
        home.answer(serverId, '/v3/automations', { body: { automations: [], nextCursor: null } });
        const homeId = 'srv_composer-workflow-example';
        const { answerExternalActionAccountForHome, servedMachineActionRelayInstallationPublicKey } =
            await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { createMachineReadBatchResponseFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1 } = await import('@happier-dev/protocol/machines/managed/managedMachinePresetV1');
        const { ManagedMachineV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
        const { decodeBase64, encodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
        const { createPlainManagedMachinePresetFixture } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
        const preset = createPlainManagedMachinePresetFixture({ id: 'cloud', homeId, revision: 1, name: 'Cloud', launch: {
            provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, name: 'Cloud', choices: {} },
            owner: { kind: 'team', teamId: 'team-a' }, teamAcquireDelegated: true,
            controller: { machineId: 'their-computer', installationId: 'their-installation' } });
        home.answer(serverId, '/v1/machines/presets/get', { body: { kind: 'found', preset } });
        const controller = { machineId: 'their-computer', installationId: 'their-installation' };
        const actor = { ...controller, tokenEpoch: 0, custodian: { accountId: 'company', displayName: 'Company' },
            requesterInvocation: 'optional' as const };
        const managedId = 'team-workflow-computer';
        const controllerAccess = { custodian: { accountId: 'company' }, installationMlDsa65PublicKey: await servedMachineActionRelayInstallationPublicKey() };
        const resource = { contributionRef: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, value: { id: 'guest' } };
        let requestId: string | undefined;
        home.answer(serverId, '/v1/account/encryption', { body: { mode: 'plain', updatedAt: 1 } });
        let enrolled = false;
        const physicalComputer = () => ManagedMachineV1Schema.parse({ id: managedId, homeId, custodianAccountId: 'company',
            enrollmentAccountId: 'account-a', ...(enrolled ? { enrolledMachineId: 'machine-1' } : {}), creationRequestId: requestId,
            preset: { id: preset.id, revision: 1, contentEncryptionMode: 'plain' }, controller, controllerAccess,
            allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 2,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            observation: { availability: 'present', power: 'running', observedAt: 1 } });
        const acquire = vi.fn((input: unknown, envelopeRequestId: string | undefined) => {
            expect(envelopeRequestId).toBeTruthy();
            requestId = envelopeRequestId;
            expect(input).toMatchObject({ selection: { kind: 'preset', homeId, id: preset.id } });
            expect(input).not.toHaveProperty('agentStart');
            expect(input).not.toHaveProperty('reuse');
            return { managedId, operation: { operationId: 'create' } };
        });
        home.answer(serverId, MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1, { body: { kind: 'resolved', controller, controllerAccess } });
        const install = await answerExternalActionAccountForHome(home, serverId, { ...actor, actionId: 'machines.managed.acquire',
            managedAcquireDelegation: true, execute: (input, call) => acquire(input, call.envelope.requestId) });
        const { ManagedMachinePresetContentV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachinePresetContentV1');
        const lookedUp = vi.fn();
        home.answer(serverId, '/v1/machines/managed/actions/get', { select: value => {
            const query = value as { creationRequestId?: string; managedId?: string };
            if (query.creationRequestId) lookedUp(query.creationRequestId);
            if (!requestId || (query.creationRequestId !== requestId && query.managedId !== managedId)) {
                return { status: 404, body: { code: 'managed_not_found' } };
            }
            if (preset.content.t !== 'plain') throw new Error('Expected plain Preset content');
            const content = ManagedMachinePresetContentV1Schema.parse(preset.content.v);
            return { body: { machine: physicalComputer(), presetContent: {
                content: { t: 'plain', v: { ...content, nativeResult: { kind: 'bound', resource } } }, recipientEnvelope: null,
            } } };
        } });
        await answerExternalActionAccountForHome(home, serverId, { ...actor, actionId: 'action.operations.get',
            managedOperationResourceId: managedId, execute: value => {
                const { operationId } = value as { operationId: string };
                return { kind: 'found', operation: { version: 1, operationId, revision: 2, state: enrolled ? 'succeeded' : 'running',
                    actionId: 'machines.managed.acquire',
                    scope: { accountId: 'account-a', machineId: controller.machineId }, title: 'Create computer', createdAt: 1, ...(enrolled ? { settledAt: 2 } : {}),
                    cancellation: 'supported', domainRef: { kind: 'managedMachine', id: managedId, resource, controller } } };
            } });
        const origin = new URL(appliedHome.serverUrl).origin;
        const guest = runBoundaries.get(origin)!;
        runBoundaries.set(origin, { ...guest, async handle(url, init) {
            if (url.pathname === '/v1/machines/read-batch' && init?.method === 'POST') {
                return createMachineReadBatchResponseFixture(init.body, id => id === 'machine-1'
                    ? { ...guest.projectMachineRow(init), accessClass: 'full' } : id === controller.machineId ? install.projectMachineRow(init) : null);
            }
            return guest.handle(url, init);
        } });
        const definitionId = '8fab3a81-5e64-4000-8000-000000000005';
        const definition = savedAgentDefinition();
        const agent = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
        const { buildBackendTargetKeyV2 } = await import('@happier-dev/protocol/backends/targets/backendTargetRefV2');
        await seedSavedDefinition(definitionId, { ...definition, inputs: [{ name: 'notify', valueType: 'boolean', required: true }] }, 'Their cloud draft');
        home.answer(serverId, `/v1/artifacts/${definitionId}/access/grants`, { body: { artifactId: definitionId,
            ownerAccountId: 'account-a', access: 'owner', grants: [] } });
        runStart.mockImplementation(async request => ({
            admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId, sourceArtifactId: definitionId }),
        }));
        const open = () => renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        const start = async (screen: Awaited<ReturnType<typeof open>>, selectAgent = false) => {
            await screen.pressByTestIdAsync('workflow-editor-run-now');
            if (selectAgent) {
                await screen.pressByTestIdAsync('workflow-run-inputs-review-engine-agentTarget');
                await act(async () => { reportPopoverContentLayout(screen, { width: 520, height: 320 }); });
                await screen.pressByTestIdAsync(`agent-input-chip-picker.option:${buildBackendTargetKeyV2(agent)}`);
            }
            await screen.pressByTestIdAsync('workflow-run-inputs-inputs-chip');
            await screen.pressByTestIdAsync('workflow-run-inputs-notify:yes');
            await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
            await screen.pressByTestIdAsync('workflow-run-inputs-run');
        };
        const first = await open();
        try {
            const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
            await act(async () => first.root.findByType(WorkflowEditorBody).props.onChangeProjectTarget?.(
                { directory: '~', sessionPlacement: { kind: 'preset', homeId, presetId: preset.id } }));
            await start(first, true);
            await vi.waitFor(() => expect(acquire).toHaveBeenCalledTimes(1));
            const storage = getPersistenceStorage();
            const key = storage.getAllKeys().find(name => name.startsWith(WORKFLOW_DEVICE_DRAFT_PREFIX) && name.includes(definitionId));
            expect(key).toBeDefined();
            const { pendingComputerRunId } = JSON.parse(storage.getString(key!)!);
            expect(pendingComputerRunId).toEqual(expect.any(String));
            expect(runStart).not.toHaveBeenCalled();
            expect(physicalComputer()).toMatchObject({ id: managedId, allocation: 'bound', enrollmentAccountId: 'account-a' });
            const firstLifetime = captureActiveServerAccountScopeLifetime();
            await first.unmount();
            const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
            await act(async () => retireActiveServerAccountScopeLifetime());
            expect(firstLifetime?.isCurrent()).toBe(false);
            enrolled = true;
            lookedUp.mockClear();
            const reopened = await open();
            try {
                await start(reopened);
                await vi.waitFor(() => expect(startRequests(), reopened.getTextContent()).toMatchObject([{ runId: pendingComputerRunId,
                    source: { definition: { defaults: { agentTarget: agent } } } }]));
                expect(reopened.root.findByType(WorkflowEditorBody).props.draftStore.get()?.defaults.agentTarget).toEqual(definition.defaults.agentTarget);
                expect(lookedUp).toHaveBeenCalledWith(requestId);
                expect(acquire).toHaveBeenCalledTimes(1);
                expect(runStart.mock.calls[0]?.[1]).toMatchObject({ machineId: 'machine-1', directory: '~' });
            } finally { await reopened.unmount(); }
        } finally { await first.unmount().catch(() => undefined); }
    });

    async function seedBuildFarmPool(preset?: ManagedMachinePresetV1) {
        appliedHome.serverUrl = 'https://workflow.example';
        appliedHome.serverId = (await addComposerHome('Workflow Home', appliedHome.serverUrl)).id;
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const { serverId } = appliedHome;
        getStorage().setState({ profileScope: { serverId: getActiveServerSnapshot().serverId, accountId: 'account-a' } });
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit');
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const features = createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true }, machines: { pools: { enabled: true } } } });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        home.answer(serverId, '/v1/features', { body: features });
        home.answer(serverId, '/v1/features/authenticated', { body: features });
        home.answer(serverId, '/v3/automations', { body: { automations: [], nextCursor: null } });
        const { createMachinePoolViewFixture, createMachinePoolPrivateViewFixture } = await import('@/dev/testkit/fixtures/machinePoolFixtures');
        const view = createMachinePoolViewFixture({ name: 'Build farm', memberMachineIds: ['machine-1'] });
        const pool = preset ? { ...view, access: { canManage: true, canResolve: true, canViewMembers: true },
            pool: { ...view.pool, members: [...view.pool.members, { presetId: preset.id, priorityTier: 1, enabled: true,
                sessionsPerMachine: 1, maximumMachines: 3, machines: [] }] } } : view;
        const poolId = pool.pool.id;
        if (preset) {
            home.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [preset] } });
            home.answer(serverId, '/v1/machines/managed/cloud-computers', { body: { sizes: ['small'],
                sources: [{ includedMillicredits: 30_000, availableMillicredits: 24_000 }] } });
        }
        home.answer(serverId, '/v1/machines/pools/list', { body: { pools: [createMachinePoolPrivateViewFixture(pool)] } });
        home.answer(serverId, 'POST /v1/machines/pools/resolve', { body: { kind: 'resolved', poolId, machineId: 'machine-1', priorityTier: 0 } });
        home.answer(serverId, '/v1/machines/managed/actions/get', { status: 404, body: { code: 'managed_not_found' } });
        return { serverId, poolId };
    }

    it('clears a refused Workflow start when Where changes to a reachable Machine', async () => {
        const origin = new URL(appliedHome.serverUrl).origin;
        const reachable = runBoundaries.get(origin)!;
        const { createAnsweredMachineFixture, createPlainMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const offline = createAnsweredMachineFixture({ id: 'offline-machine', active: false });
        const offlineRow = createPlainMachineRowFixture({ id: offline.id, accountId: 'account-a', machine: offline });
        runBoundaries.set(origin, { ...reachable, async handle(url, init) {
            if (url.pathname === '/v1/machines') return Response.json([offlineRow, reachable.projectMachineRow(init)]);
            if (url.pathname === `/v1/machines/${offline.id}`) return Response.json({ machine: offlineRow });
            return reachable.handle(url, init);
        } });
        const machines = [offline, createAnsweredMachineFixture(reachable.machineProjection)];
        getStorage().setState({ machines: Object.fromEntries(machines.map(machine => [machine.id, machine])),
            machineListByServerId: { [appliedHome.serverId]: machines } });
        const definitionId = '8fab3a81-5e64-4000-8000-000000000006';
        await seedSavedDefinition(definitionId, createWorkflowDefinitionFixture({ inputs: [], blocks: [{ kind: 'wait', id: 'review',
            document: { text: 'Saved contents', references: [], attachments: [] } }] }));
        home.answer(appliedHome.serverId, `/v1/artifacts/${definitionId}/access/grants`, { body: { artifactId: definitionId,
            ownerAccountId: 'account-a', access: 'owner', grants: [] } });
        runStart.mockImplementation(async request => ({ admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId,
            sourceArtifactId: definitionId }) }));
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        try {
            const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
            const body = () => screen.root.findByType(WorkflowEditorBody);
            await act(async () => body().props.onChangeProjectTarget?.({ machineId: offline.id, directory: '/repo' }));
            await screen.pressByTestIdAsync('workflow-editor-run-now');
            await screen.pressByTestIdAsync('workflow-run-inputs-run');
            await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-start-problem-details')).not.toBeNull());
            const reason = screen.findByTestId('workflow-run-inputs-reason-text')?.props.children;
            expect(reason).toBe('errors.errorWithCode:machine_unavailable');

            await screen.pressByTestIdAsync('workflow-start-where-chip');
            await act(async () => { reportPopoverContentLayout(screen, { width: 520, height: 320 }); });
            await screen.pressByTestIdAsync(`workflow-start-where-machine-option:${reachable.machine.id}`);
            expect(body().props.projectTarget?.machineId).toBe(offline.id);
            await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-reason-text')?.props.children).not.toBe(reason));
            expect(screen.findByTestId('workflow-run-inputs-start-problem-details') === null).toBe(true);
            expect(runStart).not.toHaveBeenCalled();

            await screen.pressByTestIdAsync('workflow-run-inputs-run');
            await vi.waitFor(() => expect(runStart.mock.calls.map(([, project]) => project)).toEqual([
                expect.objectContaining({ machineId: reachable.machine.id }),
            ]));
        } finally {
            await screen.unmount();
        }
    });

    it('accepts a different folder and Agent for one Run without revising the saved draft', async () => {
        const definitionId = '8fab3a81-5e64-4000-8000-000000000008';
        const definition = { ...savedAgentDefinition(), inputs: [{ name: 'notify', valueType: 'boolean', required: true }] } as const;
        await seedSavedDefinition(definitionId, { ...definition, inputs: [...definition.inputs] });
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const { buildBackendTargetKeyV2 } = await import('@happier-dev/protocol/backends/targets/backendTargetRefV2');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const codex = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
        const savedPlace = { machineId: 'machine-1', directory: '/repo/saved' };
        const runPlace = { ...savedPlace, directory: '/repo/one-run' };
        const accepted: Array<Extract<Awaited<ReturnType<typeof materializeWorkflowAcceptedSnapshotV1>>, { ok: true }>['snapshot']> = [];
        runStart.mockImplementation(async (request, project) => {
            if (request.source.kind !== 'inline') throw new Error('Expected the editor’s reviewed definition');
            const target = project as typeof savedPlace;
            const result = await materializeWorkflowAcceptedSnapshotV1({
                definition: request.source.definition,
                admission: { kind: 'user' },
                effects: { resolveTargetAvailability: async () => true },
                context: { source: { kind: 'inline', sourceArtifactId: definitionId },
                    inputs: request.inputs ?? {}, machineId: target.machineId, executionTarget: { kind: 'session' },
                    workspaceTarget: { project: { ...target, checkoutRootPath: target.directory } },
                    authorization: { principal: { kind: 'host' } } },
            });
            if (!result.ok) throw new Error(`Fixture materialization failed: ${JSON.stringify(result.error)}`);
            accepted.push(result.snapshot);
            return { admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId, sourceArtifactId: definitionId }) };
        });
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        try {
            const body = () => screen.root.findByType(WorkflowEditorBody).props;
            await waitForHomeGovernance(() => expect(body().saveStatus?.kind).toBe('saved'));
            await act(async () => { body().onChangeProjectTarget?.(savedPlace); });
            expect(body().saveStatus?.kind).toBe('unsaved');
            await screen.pressByTestIdAsync('workflow-editor-save');
            await waitForHomeGovernance(() => expect(body().saveStatus?.kind).toBe('saved'));
            const saved = await getWorkflowDefinition({ definitionId });
            const draft = body().draftStore.get();
            const draftRevision = body().mountedDraftActions!.getSnapshot()!.draftRevision;
            const saveCount = definitionWrites().length;

            await screen.pressByTestIdAsync('workflow-editor-run-now');
            await screen.pressByTestIdAsync('workflow-start-where-chip-folder');
            await act(async () => { reportPopoverContentLayout(screen, { width: 520, height: 320 }); });
            const folderInput = 'path-selection-list:header:input';
            await act(async () => { screen.changeTextByTestId(folderInput, runPlace.directory); });
            await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId(folderInput)!, 'onSubmitEditing'); });
            await screen.pressByTestIdAsync('workflow-run-inputs-review-engine-agentTarget');
            await act(async () => { reportPopoverContentLayout(screen, { width: 520, height: 320 }); });
            await screen.pressByTestIdAsync(`agent-input-chip-picker.option:${buildBackendTargetKeyV2(codex)}`);
            expect(body().projectTarget).toEqual(savedPlace);
            expect(body().draftStore.get()).toBe(draft);
            expect(body().mountedDraftActions!.getSnapshot()!.draftRevision).toBe(draftRevision);
            expect(body().saveStatus?.kind).toBe('saved');
            expect(screen.findByTestId('workflow-run-inputs-unsaved')).toBeNull();

            await screen.pressByTestIdAsync('workflow-run-inputs-inputs-chip');
            await screen.pressByTestIdAsync('workflow-run-inputs-notify:yes');
            await screen.pressByTestIdAsync('workflow-run-inputs-run');
            await vi.waitFor(() => expect(accepted).toHaveLength(1));
            await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-run')).toBeNull());
            await screen.pressByTestIdAsync('workflow-editor-run-now');
            if (screen.findByTestId('workflow-run-inputs-run')) await screen.pressByTestIdAsync('workflow-run-inputs-run');
            await vi.waitFor(() => expect(accepted).toHaveLength(2));
            expect(accepted).toEqual([
                expect.objectContaining({ workspaceTarget: { project: expect.objectContaining(runPlace) },
                    authoredDefinition: expect.objectContaining({ defaults: expect.objectContaining({ agentTarget: codex }) }) }),
                expect.objectContaining({ workspaceTarget: { project: expect.objectContaining(savedPlace) },
                    authoredDefinition: expect.objectContaining({ defaults: expect.objectContaining({ agentTarget: definition.defaults.agentTarget }) }) }),
            ]);
            expect(body().projectTarget).toEqual(savedPlace);
            expect(body().draftStore.get()).toBe(draft);
            expect(body().mountedDraftActions!.getSnapshot()!.draftRevision).toBe(draftRevision);
            expect(body().saveStatus?.kind).toBe('saved');
            expect(definitionWrites()).toHaveLength(saveCount);
            expect(await getWorkflowDefinition({ definitionId })).toEqual(saved);
        } finally {
            await screen.unmount();
        }
    });

    it('runs on a Machine Pool chosen in the Run composer, without moving the Workflow itself', async () => {
        const { createPlainManagedMachinePresetFixture } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
        const { serverId, poolId } = await seedBuildFarmPool(createPlainManagedMachinePresetFixture({ id: 'cloud', homeId: 'srv_composer-workflow-example',
            revision: 1, name: 'Cloud', owner: { kind: 'account', accountId: 'account-a' }, funding: { kind: 'home', size: 'small' } }));
        const definitionId = '8fab3a81-5e64-4000-8000-000000000004';
        await seedSavedDefinition(definitionId, createWorkflowDefinitionFixture({ inputs: [], blocks: [{ kind: 'wait', id: 'review',
            document: { text: 'Saved contents', references: [], attachments: [] } }] }), 'Pool draft');
        home.answer(serverId, `/v1/artifacts/${definitionId}/access/grants`, { body: { artifactId: definitionId,
            ownerAccountId: 'account-a', access: 'owner', grants: [] } });
        runStart.mockImplementation(async request => ({ admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId,
            sourceArtifactId: definitionId }) }));
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const place = { machineId: 'machine-1', directory: '/repo' };
        await act(async () => { screen.root.findByType(WorkflowEditorBody).props.onChangeProjectTarget?.(place); });
        await screen.pressByTestIdAsync('workflow-editor-run-now');
        await screen.pressByTestIdAsync('workflow-start-where-chip');
        const scopeServerId = captureActiveServerAccountScopeLifetime()!.scope.serverId;
        const row = `workflow-start-where-machine-pool-option:${scopeServerId}:${poolId}`;
        await vi.waitFor(() => expect(screen.findByTestId(row)?.props.disabled).not.toBe(true));
        await screen.pressByTestIdAsync(row);
        // Nobody asked the Pool for a computer yet: the Run does, when it starts.
        expect(home.requestsFor('/v1/machines/pools/resolve')).toHaveLength(0);
        expect(screen.getTextContent()).toContain('Build farm');
        expect(screen.getTextContent()).toContain('newSession.folder.noFolder');
        // Its steps may get computers the Pool doesn't have yet: the sheet says so before the press.
        await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-computer-cost')).not.toBeNull());
        expect(screen.getTextContent()).toContain('cloudComputers.stepsMayGetNew');
        // The Workflow, its schedules and its triggers stay where they were.
        expect(screen.root.findByType(WorkflowEditorBody).props.projectTarget).toEqual(place);
        await screen.pressByTestIdAsync('workflow-run-inputs-run');
        await vi.waitFor(() => expect(runStart.mock.calls.map(([, project]) => project)).toEqual([{ machineId: 'machine-1', directory: '~',
            sessionPlacement: { kind: 'machine', target: { serverId: scopeServerId, machineId: 'machine-1' }, projectFiles: { kind: 'none' } } }]));
        expect(screen.root.findByType(WorkflowEditorBody).props.projectTarget).toEqual(place);
    });

    it('runs a built-in Workflow on a Machine Pool chosen in its Run composer', async () => {
        const { poolId } = await seedBuildFarmPool();
        runStart.mockImplementation(async request => ({ admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId }) }));
        const screen = await renderScreen(<AppPaneProvider>
            <WorkflowBuiltinEditorHostScreen workflow="builtin:plan-with-a-panel" intent="run" />
        </AppPaneProvider>, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        try {
            await screen.pressByTestIdAsync('workflow-builtin:run-where');
            const row = `workflow-builtin:run-machine-pool-option:${captureActiveServerAccountScopeLifetime()!.scope.serverId}:${poolId}`;
            await vi.waitFor(() => expect(screen.findByTestId(row)?.props.disabled).not.toBe(true));
            await screen.pressByTestIdAsync(row);
            expect(screen.getTextContent()).toContain('Build farm');
            const { WorkflowRunComposer } = await import('../run/WorkflowRunComposer');
            expect(screen.root.findByType(WorkflowRunComposer).props.startDisabled).toBe(false);
            await act(async () => { screen.root.findByType(WorkflowRunComposer).props.onRun({ request: 'Plan the next release' }); });
            await vi.waitFor(() => expect(runStart.mock.calls.map(([, project]) => project)).toEqual([expect.objectContaining({
                machineId: 'machine-1', directory: '~' })]));
            expect(home.requestsFor('/v1/machines/pools/resolve')).toHaveLength(1);
        } finally {
            await screen.unmount();
        }
    });

    it('reviews an unresolved Run now as the draft and Where it sent, not the draft as edited since', async () => {
        appliedHome.serverUrl = 'https://workflow.example';
        appliedHome.serverId = (await addComposerHome('Workflow Home', appliedHome.serverUrl)).id;
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        getStorage().setState({ profileScope: { serverId: getActiveServerSnapshot().serverId, accountId: 'account-a' } });
        home.answer(appliedHome.serverId, '/v3/automations', { body: { automations: [], nextCursor: null } });
        home.answer(appliedHome.serverId, storageRoute, { status: 404, body: { error: 'run_not_found' } });
        const definitionId = '8fab3a81-5e64-4000-8000-000000000002';
        const definition = createWorkflowDefinitionFixture({ inputs: [], blocks: [{ kind: 'wait', id: 'review',
            document: { text: 'Saved contents', references: [], attachments: [] } }] });
        await seedSavedDefinition(definitionId, definition, 'Lost reply draft');
        home.answer(appliedHome.serverId, `/v1/artifacts/${definitionId}/access/grants`, { body: { artifactId: definitionId,
            ownerAccountId: 'account-a', access: 'owner', grants: [] } });
        runFailure = { errorCode: 'workflow_outcome_unresolved', error: 'Lost reply' };
        runStart.mockImplementation(async () => null);
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { WorkflowRunComposer } = await import('../run/WorkflowRunComposer');
        const edit = async (text: string, directory: string) => act(async () => {
            const body = screen.root.findByType(WorkflowEditorBody);
            const block = body.props.draftStore.get().blocks[0];
            if (block.kind !== 'wait') throw new Error('Expected the reviewed wait block');
            body.props.onChange({ ...body.props.draftStore.get(), blocks: [{ ...block, document: { ...block.document, text } }] });
            body.props.onChangeProjectTarget?.({ machineId: 'machine-1', directory });
        });
        await edit('Reviewed contents', '/repo/reviewed');
        await screen.pressByTestIdAsync('workflow-editor-run-now');
        await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('workflow-run-inputs-run');
        await vi.waitFor(() => expect(screen.root.findByType(WorkflowRunComposer).props.retainedRequest?.unresolved).toBe(true));
        const original = startRequests()[0];
        await act(async () => { screen.root.findByType(WorkflowRunComposer).props.onCancel(); });
        // The canonical modal host retains the closed composer until its exit motion completes.
        await vi.waitFor(() => expect(screen.root.findAllByType(WorkflowRunComposer)).toHaveLength(0));
        await edit('Edited after the lost reply', '/repo/elsewhere');
        await screen.pressByTestIdAsync('workflow-editor-run-now');
        const review = screen.root.findByType(WorkflowRunComposer).props;
        expect(review.retainedRequest?.input).toEqual(original);
        expect(review.retainedRequest?.project).toEqual({ machineId: 'machine-1', directory: '/repo/reviewed' });
        expect(review.definition?.blocks[0]).toMatchObject({ document: { text: 'Reviewed contents' } });
        expect(review.directory).toBe('/repo/reviewed');
        expect(review.includesUnsavedEdits).toBe(false);
        expect(screen.findByTestId('workflow-run-inputs-run')?.props.accessibilityLabel).toBe('workflows.start.retry.action');
        await screen.pressByTestIdAsync('workflow-run-inputs-run');
        await vi.waitFor(() => expect(startRequests().length).toBeGreaterThan(2));
        expect(startRequests().every((request) => JSON.stringify(request) === JSON.stringify(original))).toBe(true);

        // Page-level authoring choices belong to the next start. Even an unavailable
        // new runtime must not prevent recovery of the request already reviewed here.
        await act(async () => { screen.root.findByType(WorkflowRunComposer).props.onCancel(); });
        await vi.waitFor(() => expect(screen.root.findAllByType(WorkflowRunComposer)).toHaveLength(0));
        await act(async () => {
            const changeExecutionTarget = screen.root.findByType(WorkflowEditorBody).props.onChangeExecutionTarget;
            if (!changeExecutionTarget) throw new Error('Missing page-level runtime choice');
            changeExecutionTarget('detached_run');
        });
        expect(screen.root.findByType(WorkflowEditorBody).props.executionTarget).toBe('detached_run');
        await screen.pressByTestIdAsync('workflow-editor-run-now');
        // The review names the runtime the sent request runs in, not the page's choice for the next start.
        expect(screen.root.findAll((node) => node.props?.testID === 'workflow-run-inputs-review-target' && node.props.subtitle !== undefined)[0]
            ?.props.subtitle).toBe('workflows.page.sections.aSession');
        expect(screen.root.findByType(WorkflowRunComposer).props.extraActionChips?.some((chip) => chip.key === 'workflow-start-run-as')).toBe(false);
        const beforeRuntimeChangeRetry = startRequests().length;
        await screen.pressByTestIdAsync('workflow-run-inputs-run');
        await vi.waitFor(() => expect(startRequests().length).toBeGreaterThan(beforeRuntimeChangeRetry));
        expect(startRequests().every((request) => JSON.stringify(request) === JSON.stringify(original))).toBe(true);
    });

    it('keeps the review\'s description through Start: the request carries it and the retained review reads it', async () => {
        appliedHome.serverUrl = 'https://workflow.example';
        appliedHome.serverId = (await addComposerHome('Workflow Home', appliedHome.serverUrl)).id;
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        getStorage().setState({ profileScope: { serverId: getActiveServerSnapshot().serverId, accountId: 'account-a' } });
        home.answer(appliedHome.serverId, '/v3/automations', { body: { automations: [], nextCursor: null } });
        home.answer(appliedHome.serverId, storageRoute, { status: 404, body: { error: 'run_not_found' } });
        const definitionId = '8fab3a81-5e64-4000-8000-000000000012';
        const definition = createWorkflowDefinitionFixture({ inputs: [], blocks: [{ kind: 'wait', id: 'review',
            document: { text: 'Saved contents', references: [], attachments: [] } }] });
        await createWorkflowDefinition({ definitionId, definition,
            metadata: { title: 'Check the release build', description: 'Builds the release candidate before you tag it.' } });
        home.requests.splice(0);
        home.answer(appliedHome.serverId, `/v1/artifacts/${definitionId}/access/grants`, { body: { artifactId: definitionId,
            ownerAccountId: 'account-a', access: 'owner', grants: [] } });
        runFailure = { errorCode: 'workflow_outcome_unresolved', error: 'Lost reply' };
        runStart.mockImplementation(async () => null);
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { WorkflowRunComposer } = await import('../run/WorkflowRunComposer');
        await act(async () => { screen.root.findByType(WorkflowEditorBody).props.onChangeProjectTarget?.({ machineId: 'machine-1', directory: '/repo' }); });
        await screen.pressByTestIdAsync('workflow-editor-run-now');
        await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
        expect(screen.root.findByType(WorkflowRunComposer).props.preview).toBe('Builds the release candidate before you tag it.');
        await screen.pressByTestIdAsync('workflow-run-inputs-run');
        await vi.waitFor(() => expect(screen.root.findByType(WorkflowRunComposer).props.retainedRequest).not.toBeNull());
        expect(startRequests()[0]?.metadata?.description).toBe('Builds the release candidate before you tag it.');
        expect(screen.root.findByType(WorkflowRunComposer).props.preview).toBe('Builds the release candidate before you tag it.');
    });

    it.each(['test', 'run'] as const)('settles an unresolved editor start as originally launched (%s)', async mode => {
        const endpoint = runBoundaries.get(new URL(appliedHome.serverUrl).origin);
        if (!endpoint) throw new Error('Missing Workflow start fixture');
        const machine = endpoint.machine;
        home.answer(appliedHome.serverId, `GET /v1/machines/${machine.id}/access`, { body: {
            machineId: machine.id, custodian: machine.access.custodian, access: machine.access,
            canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
        } });
        home.answer(appliedHome.serverId, storageRoute, { status: 404, body: { error: 'run_not_found' } });
        const definitionId = '8fab3a81-5e64-4000-8000-000000000003';
        const waitDefinition = (text: string) => createWorkflowDefinitionFixture({ inputs: [], blocks: [{ kind: 'wait', id: 'review',
            document: { text, references: [], attachments: [] } }] });
        await seedSavedDefinition(definitionId, waitDefinition('Reviewed revision'), 'Tested draft');
        home.answer(appliedHome.serverId, `/v1/artifacts/${definitionId}/access/grants`, { body: { artifactId: definitionId,
            ownerAccountId: 'account-a', access: 'owner', grants: [] } });
        runFailure = { errorCode: 'workflow_outcome_unresolved', error: 'Lost reply' };
        runStart.mockImplementation(async () => null);
        const { WorkflowRunComposer } = await import('../run/WorkflowRunComposer');
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const current = await getWorkflowDefinition({ definitionId });
        const mount = () => renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const open = async (screen: Awaited<ReturnType<typeof mount>>, launch: typeof mode) => {
            const body = screen.root.findByType(WorkflowEditorBody);
            const launchReview = launch === 'test' ? body.props.onTestRun : body.props.onRunNow;
            if (launchReview === undefined) throw new Error(`Missing ${launch} review entry`);
            await act(async () => { launchReview(); });
        };
        const screen = await mount();
        await waitForHomeGovernance(() => expect(screen.root.findByType(WorkflowEditorBody).props.saveStatus?.kind).toBe('saved'));
        const reviewedProject = { machineId: machine.id, directory: '/repo/reviewed' };
        await act(async () => { screen.root.findByType(WorkflowEditorBody).props.onChangeProjectTarget?.(reviewedProject); });
        await open(screen, mode);
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
        act(() => screen.pressByTestId('workflow-run-inputs-run'));
        await waitForHomeGovernance(() => {
            const review = screen.root.findByType(WorkflowRunComposer).props;
            expect({
                dispatched: startRequests().length > 0,
                unresolved: review.retainedRequest?.unresolved,
                refusal: review.startProblem?.message,
            }).toEqual(expect.objectContaining({ dispatched: true, unresolved: true }));
        });
        const original = startRequests()[0]!;
        expect(original.source).toMatchObject({ kind: 'inline', sourceArtifactId: definitionId });
        await act(async () => { screen.root.findByType(WorkflowRunComposer).props.onCancel(); });
        await waitForHomeGovernance(() => expect(screen.root.findAllByType(WorkflowRunComposer)).toHaveLength(0));
        // Undo the local Where edit through the editor, so draft recovery can load the newer save.
        const history = screen.root.findByType(WorkflowEditorBody).props.history;
        if (!history) throw new Error('Missing editor history');
        await act(async () => { await history.undo(); });
        await waitForHomeGovernance(() => expect(screen.root.findByType(WorkflowEditorBody).props.saveStatus?.kind).toBe('saved'));
        await screen.unmount();

        // The saved definition moves on while the original Start outcome is unknown.
        const { updateWorkflowDefinition: update } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const savedLater = await update({ definitionId, definition: waitDefinition('Saved later'),
            metadata: { title: 'Tested draft' }, expectedRevision: current.revision });
        expect(savedLater.definition.blocks[0]).toMatchObject({ document: { text: 'Saved later' } });

        const returned = await mount();
        await waitForHomeGovernance(() => expect(returned.root.findByType(WorkflowEditorBody).props.draftStore.get().blocks[0]).toMatchObject({ document: { text: 'Saved later' } }));
        await open(returned, mode === 'test' ? 'run' : 'test');
        await waitForHomeGovernance(() => expect(returned.root.findByType(WorkflowRunComposer).props.retainedRequest?.input).toEqual(original));
        const review = returned.root.findByType(WorkflowRunComposer).props;
        expect(review.retainedRequest?.project).toEqual(reviewedProject);
        // The review is the page as tested, never the newer save.
        expect(review.definition?.blocks[0]).toMatchObject({ document: { text: 'Reviewed revision' } });
        expect(returned.findByTestId('workflow-run-inputs-run')?.props.accessibilityLabel).toBe('workflows.start.retry.action');
        const { router } = await import('expo-router');
        const { createWorkflowRunRoute } = await import('@/sync/domains/workflows/workflowRunRoute');
        vi.mocked(router.push).mockClear();
        runFailure = null;
        runStart.mockImplementation(async request => ({
            admission: 'existing', run: createWorkflowRunSummaryFixture({ id: request.runId, sourceArtifactId: definitionId }),
        }));
        const sent = startRequests().length;
        act(() => returned.pressByTestId('workflow-run-inputs-run'));
        await waitForHomeGovernance(() => expect(startRequests().length).toBeGreaterThan(sent));
        expect(startRequests().every((request) => JSON.stringify(request) === JSON.stringify(original))).toBe(true);
        if (mode === 'test') {
            await waitForHomeGovernance(() => expect(returned.root.findByType(WorkflowEditorBody).props.testRunId).toBe(original.runId));
            expect(router.push).not.toHaveBeenCalled();
        } else {
            expect(returned.root.findByType(WorkflowEditorBody).props.testRunId ?? null).toBeNull();
            await waitForHomeGovernance(() => expect(router.push).toHaveBeenCalledWith(
                createWorkflowRunRoute(original.runId, getStorage().getState().profileScope!.serverId)));
        }
        await returned.unmount();
    });

    it('reviews an unresolved Session composer start as the request it sent; a new selection is its own start', async () => {
        home.answer(appliedHome.serverId, storageRoute, { status: 404, body: { error: 'run_not_found' } });
        runFailure = { errorCode: 'workflow_outcome_unresolved', error: 'Lost reply' };
        runStart.mockImplementation(async () => null);
        const { useWorkflowComposerStart } = await import('../run/useWorkflowComposerStart');
        const { WorkflowRunComposer } = await import('../run/WorkflowRunComposer');
        let start: ReturnType<typeof useWorkflowComposerStart> | null = null;
        const Host = () => {
            start = useWorkflowComposerStart({ project: { machineId: 'machine-1', directory: '/repo/reviewed' },
                originSession: { sessionId: 'session-origin' }, onStarted: () => {} });
            return start.composerProps ? <WorkflowRunComposer {...start.composerProps} /> : null;
        };
        const screen = await renderScreen(<Host />);
        await act(async () => { start!.start('builtin:plan-with-a-panel', { retainedDraft: 'Reviewed brief' }); });
        await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('workflow-run-inputs-run');
        await vi.waitFor(() => expect(screen.root.findByType(WorkflowRunComposer).props.retainedRequest?.unresolved).toBe(true));
        const original = startRequests()[0]!;
        expect(original.inputs).toMatchObject({ request: 'Reviewed brief' });
        act(() => screen.changeTextByTestId('new-session-composer-input', 'Edited after the lost reply'));
        expect(screen.findByTestId('new-session-composer-input')?.props.value).toBe('Reviewed brief');
        expect(screen.findByTestId('workflow-run-inputs-run')?.props.accessibilityLabel).toBe('workflows.start.retry.action');
        const sent = startRequests().length;
        await screen.pressByTestIdAsync('workflow-run-inputs-run');
        await vi.waitFor(() => expect(startRequests().length).toBeGreaterThan(sent));
        expect(startRequests().every((request) => JSON.stringify(request) === JSON.stringify(original))).toBe(true);

        // Choosing a workflow again is a new start with its own values, never the unresolved one's review.
        for (const workflow of ['builtin:review-and-converge', 'builtin:plan-with-a-panel'] as const) {
            await act(async () => { start!.start(workflow, { retainedDraft: 'Another question' }); });
            const fresh = screen.root.findByType(WorkflowRunComposer).props;
            expect(fresh.retainedRequest ?? null).toBeNull();
            expect(screen.findByTestId('workflow-run-inputs-run')?.props.accessibilityLabel).toBe('workflows.start.start');
        }
        await screen.unmount();
    });

    it('keeps a new Session workflow selection when an earlier start settles after dismissal', async () => {
        const { createDeferred } = await import('@/dev/testkit');
        const reply = createDeferred<unknown>();
        runStart.mockImplementation(() => reply.promise);
        const { useWorkflowComposerStart } = await import('../run/useWorkflowComposerStart');
        const { WorkflowRunComposer } = await import('../run/WorkflowRunComposer');
        const onStarted = vi.fn();
        let start: ReturnType<typeof useWorkflowComposerStart> | null = null;
        const Host = () => {
            start = useWorkflowComposerStart({ project: { machineId: 'machine-1', directory: '/repo/reviewed' },
                originSession: { sessionId: 'session-origin' }, onStarted });
            return start.composerProps ? <WorkflowRunComposer {...start.composerProps} /> : null;
        };
        const screen = await renderScreen(<Host />);
        await act(async () => { start!.start('builtin:plan-with-a-panel', { retainedDraft: 'First question' }); });
        await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('workflow-run-inputs-run');
        await vi.waitFor(() => expect(startRequests()).toHaveLength(1));
        const first = startRequests()[0]!;
        await act(async () => { screen.root.findByType(WorkflowRunComposer).props.onCancel(); });
        await act(async () => { start!.start('builtin:plan-with-a-panel', { retainedDraft: 'Second question' }); });
        await act(async () => reply.resolve({ admission: 'created', run: createWorkflowRunSummaryFixture({ id: first.runId }) }));
        await vi.waitFor(() => expect(getStorage().getState().workflowRunsById[workflowRunStoreKey(first.runId)]).toBeDefined());
        // The admitted Run remains a canonical fact, but an obsolete intent cannot navigate
        // or clear the review the person deliberately selected in the meantime.
        expect(onStarted).not.toHaveBeenCalled();
        const nextReview = screen.root.findAllByType(WorkflowRunComposer).find((node) => node.props.values.request === 'Second question');
        expect(nextReview).toBeDefined();
        runStart.mockImplementation(async (request) => ({ admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId }) }));
        await act(async () => { nextReview!.props.onRun({ request: 'Second question' }); });
        await vi.waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));
        expect(startRequests()).toHaveLength(2);
        expect(startRequests()[1]!.runId).not.toBe(first.runId);
        expect(onStarted.mock.calls[0]![0].run.id).toBe(startRequests()[1]!.runId);
        await screen.unmount();
    });

    async function openNewWorkflowStart(managed: Readonly<Record<string, unknown>> = {}) {
        const { useNewSessionWorkflowStart } = await import('@/components/sessions/new/hooks/useNewSessionWorkflowStart');
        const { createNewSessionPromptStore } = await import('@/components/sessions/new/hooks/screenModel/newSessionPromptStore');
        const { WorkflowRunComposer } = await import('../run/WorkflowRunComposer');
        type Panel = Parameters<typeof useNewSessionWorkflowStart>[0]['panelProps'];
        const agentChip = { key: 'agent-chip', render: () => null } as unknown as NonNullable<Panel['agentInputExtraActionChips']>[number];
        let chip: ReturnType<typeof useNewSessionWorkflowStart>['chip'] | null = null;
        const Host = (props: Readonly<{ machineId?: string; path: string }>) => {
            const [prompt, setPrompt] = React.useState('Reviewed brief');
            const panelProps = {
                popoverBoundaryRef: React.createRef(), headerHeight: 0, safeAreaTop: 0, safeAreaBottom: 0,
                newSessionTopPadding: 0, newSessionSidePadding: 0, newSessionBottomPadding: 0, containerStyle: {},
                promptStore: createNewSessionPromptStore(prompt), setSessionPrompt: setPrompt,
                handleCreateSession: () => {}, canCreate: true, isCreating: false,
                emptyAutocompleteKinds: [], emptyAutocompleteSuggestions: async () => [],
                agentType: 'codex', permissionMode: 'default', modelMode: 'default', modelOptions: [],
                machineName: 'Current machine', selectedMachineId: props.machineId, selectedPath: props.path,
                onChangeDirectory: () => {},
                targetServerId: appliedHome.serverId, agentInputExtraActionChips: [agentChip],
                selectedProfileId: null, showResumePicker: false, resumeSessionId: null, isResumeSupportChecking: false, ...managed,
            } as unknown as Panel;
            const result = useNewSessionWorkflowStart({ panelProps, prompt });
            chip = result.chip;
            return result.composer;
        };
        const select = async (choice: string) => {
            const content = chip!.collapsedContentPopover?.renderContent;
            if (typeof content !== 'function') throw new Error('Workflow picker content is missing');
            const picker = await renderScreen(content({ requestClose: () => {}, maxHeight: 420 }) as React.ReactElement);
            await picker.pressByTestIdAsync(`workflow-choice:${choice}`);
            await picker.unmount();
        };
        return { Host, select, agentChip };
    }

    it('reviews an unresolved New workflow start with its sent Where instead of the page controls', async () => {
        home.answer(appliedHome.serverId, storageRoute, { status: 404, body: { error: 'run_not_found' } });
        runFailure = { errorCode: 'workflow_outcome_unresolved', error: 'Lost reply' };
        runStart.mockImplementation(async () => null);
        const { WorkflowRunComposer } = await import('../run/WorkflowRunComposer');
        const { Host, select, agentChip } = await openNewWorkflowStart();
        const screen = await renderScreen(<Host machineId="machine-1" path="/repo/reviewed" />);
        await select('builtin:plan-with-a-panel');
        await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('workflow-run-inputs-run');
        await vi.waitFor(() => expect(screen.root.findByType(WorkflowRunComposer).props.retainedRequest?.unresolved).toBe(true));
        const original = startRequests()[0]!;
        // The page moves to another machine and folder; those belong to the next start.
        await screen.update(<Host machineId="machine-2" path="/repo/elsewhere" />);
        const review = screen.root.findByType(WorkflowRunComposer).props;
        expect(review.retainedRequest?.input).toEqual(original);
        expect(review.directory).toBe('/repo/reviewed');
        expect(review.authoringControls).toBeUndefined();
        expect(review.extraActionChips).toBeUndefined();
        // The sent place reads on its two chips: the Machine, then the folder.
        expect(review.startPlacement?.target).toMatchObject({ machineId: 'machine-1', directory: '/repo/reviewed' });
        expect(screen.findByTestId('new-session-workflow-where-chip')).not.toBeNull();
        expect(screen.findByTestId('new-session-workflow-where-chip-folder')).not.toBeNull();
        expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false);
        const sent = startRequests().length;
        await screen.pressByTestIdAsync('workflow-run-inputs-run');
        await vi.waitFor(() => expect(startRequests().length).toBeGreaterThan(sent));
        expect(startRequests().every((request) => JSON.stringify(request) === JSON.stringify(original))).toBe(true);

        // A deliberate new selection is its own start with the page's current controls.
        await select('builtin:review-and-converge');
        const fresh = screen.root.findByType(WorkflowRunComposer).props;
        expect(fresh.retainedRequest ?? null).toBeNull();
        expect(fresh.directory).toBe('/repo/elsewhere');
        expect(fresh.extraActionChips).toEqual([agentChip]);
        await select('builtin:repository-review');
        const repositoryReview = screen.root.findByType(WorkflowRunComposer).props;
        expect(repositoryReview.directory).toBe('/repo/elsewhere');
        expect(repositoryReview.retainedText).toBe('Reviewed brief');
        expect(repositoryReview.values).toMatchObject({ instructions: 'Reviewed brief' });
        expect(repositoryReview.values).not.toHaveProperty('cwd');
        expect(screen.findByTestId('new-session-composer-input')).toBeNull();
        await screen.unmount();
    });

    it('leaves a New workflow start with the computer the Home makes, under the request the page sends too', async () => {
        const { ManagedMachineV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
        const { ManagedAcquireRunStartV1Schema, bindManagedRunStartV1 } = await import('@happier-dev/protocol/machines/managed/agentStartV1');
        const { createPlainManagedMachinePresetFixture } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
        const { managedMachinePresetOrigin } = await import('@/sync/domains/state/newSessionManagedMachineDraft');
        const homeId = 'srv_composer-server-a-example';
        const preset = createPlainManagedMachinePresetFixture({ id: 'cloud', homeId, revision: 1, name: 'Cloud', launch: {
            provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, name: 'Cloud', choices: {} },
            owner: { kind: 'account', accountId: 'account-a' }, hostedProviderSecretRef: { resourceId: 'key', resourceRevision: 1 } });
        const machine = ManagedMachineV1Schema.parse({ id: 'cloud-machine', homeId, custodianAccountId: 'account-a', enrolledMachineId: 'machine-1',
            preset: { id: preset.id, revision: 1, contentEncryptionMode: 'plain' }, homePower: true, homeCreation: {}, allocation: 'bound',
            creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' },
            wakeOnAcceptedMessage: true, observation: { availability: 'present', power: 'running', storage: 'retained', observedAt: 1 } });
        const read = { machine, presetContent: { content: preset.content, recipientEnvelope: null } };
        const handed: unknown[] = [];
        home.answer(appliedHome.serverId, '/v1/machines/managed/controller/admit', { select: (value) => {
            handed.push((value as { originalActionEnvelope?: { input: { agentStart?: unknown } } }).originalActionEnvelope?.input.agentStart);
            return { body: { machine, presetContent: { content: preset.content, recipients: [] }, replayed: false } };
        } });
        home.answer(appliedHome.serverId, '/v1/machines/managed/actions/get', { select: (value) => 'managedIds' in (value as object)
            ? { body: { items: [{ managedId: machine.id, read }] } } : handed.length > 0 ? { body: read } : { status: 404, body: { code: 'managed_not_found' } } });
        home.answer(appliedHome.serverId, '/v1/machines/managed/actions/birth.get', { body: { source: null } });
        runStart.mockImplementation(async (request) => ({ admission: 'existing', run: createWorkflowRunSummaryFixture({ id: request.runId }) }));
        const { ManagedMachinePresetContentV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachinePresetContentV1');
        const content = ManagedMachinePresetContentV1Schema.parse(preset.content.t === 'plain' ? preset.content.v : null);
        const presetOrigin = managedMachinePresetOrigin({ ...preset, ...content });
        const selection = { deferredAuthorPreset: true, selection: { kind: 'preset', homeId, id: preset.id, revision: 1 },
            presetContentOverride: { content: preset.content }, presetOrigin, archiveEffect: 'keep' };
        const { Host, select } = await openNewWorkflowStart({ managedMachineDraft: { selection, onAcquisitionChange: () => {}, retire: () => {} } });
        const screen = await renderScreen(<Host path="/repo/reviewed" />);
        await select('builtin:plan-with-a-panel');
        await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('workflow-run-inputs-run');
        await vi.waitFor(() => expect(startRequests()).toHaveLength(1));
        const start = ManagedAcquireRunStartV1Schema.parse(handed[0]);
        expect(start.ownComputer).toBe(true);
        const bound = bindManagedRunStartV1(start, { homeId, managedId: machine.id, machineId: 'machine-1' });
        expect(runStart.mock.calls[0]).toEqual([bound.input, bound.project]);
        await screen.unmount();
    });

    it('reads a builtin through the editor with settings, Run now and Duplicate instead of Save', async () => {
        const { getBuiltinWorkflowCatalogV1} = await import('@happier-dev/protocol/workflows/builtins/catalog');
        const builtin = getBuiltinWorkflowCatalogV1().find(entry => entry.id === 'builtin:plan-with-a-panel')!;
        const screen = await renderScreen(<AppPaneProvider><WorkflowBuiltinEditorHostScreen workflow={builtin.id} intent="run" /></AppPaneProvider>, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const body = screen.root.findByType(WorkflowEditorBody);
        expect(body.props.documentPresentation).toMatchObject({ editable: false });
        expect(body.props.onSave).toBeUndefined();
        expect(body.props.onDuplicate).toBeTypeOf('function');
        expect(await readCompanionIds(screen)).not.toContain('settings');
        expect(screen.findByTestId('workflow-builtin-how-where-settings')).toBeNull();
        expect(screen.findByTestId('workflow-builtin-duplicate')).not.toBeNull();
        expect(screen.findByTestId('workflow-builtin-run-now')).not.toBeNull();
        const { WorkflowRunComposer } = await import('../run/WorkflowRunComposer');
        expect(screen.root.findAllByType(WorkflowRunComposer)).toHaveLength(1);
        expect(body.findAllByType(AgentInput).every(input => input.props.disabled === true)).toBe(true);
        const { walkWorkflowBlocks } = await import('@happier-dev/protocol/workflows/workflowDefinitionEditV1');
        const step = walkWorkflowBlocks(builtin.definition.blocks).find(block => block.kind === 'step');
        if (!step || step.kind !== 'step') throw new Error('The shipped builtin must contain an Agent prompt');
        expect(body.findAll(node => String(node.type) === 'Text' && node.props.selectable === true && node.children.includes(step.document.text))).not.toHaveLength(0);
        expect(body.findAll(node => String(node.type) === 'MultiTextInput')).toHaveLength(0);
        expect(body.findAll(node => typeof node.props.testID === 'string' && /(?:composer-send|dictation|voice-composer)/u.test(node.props.testID))).toHaveLength(0);
        await openMoreSettings(screen);
        const { WorkflowMoreSettings } = await import('../editor/WorkflowMoreSettings');
        expect(screen.root.findAllByType(WorkflowMoreSettings).some(settings => settings.props.documentEditable === false)).toBe(true);
        expect(screen.findByTestId('workflow-builtin-more-settings-session')).not.toBeNull();
    });

    it('starts the pull request built-in against the Session selected in the existing Run form', async () => {
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const session = createSessionFixture({ serverId: appliedHome.serverId });
        getStorage().setState({ sessions: { [session.id]: session },
            machineListByServerId: { ...getStorage().getState().machineListByServerId,
                [appliedHome.serverId]: Object.values(getStorage().getState().machines) } });
        runStart.mockImplementation(async request => ({ admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId }) }));
        const screen = await renderScreen(<AppPaneProvider>
            <WorkflowBuiltinEditorHostScreen workflow="builtin:review-pull-request" intent="run" />
        </AppPaneProvider>);
        const { WorkflowRunComposer } = await import('../run/WorkflowRunComposer');
        const pullRequest = 'https://github.com/example/repository/pull/17';
        const quickReview = { reviewers: [{ kind: 'engine', engineId: 'clawpatch' }], instructions: 'Inspect the change.' };
        const address = { serverId: appliedHome.serverId, sessionId: session.id };
        try {
            expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(true);
            await act(async () => screen.root.findByType(WorkflowRunComposer).props.onChangeValues({ pullRequest, quickReview, session: address }));
            await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
            await screen.pressByTestIdAsync('workflow-run-inputs-run');
            expect(runStart).toHaveBeenCalledWith(expect.objectContaining({
                source: { kind: 'catalog', workflow: 'builtin:review-pull-request' },
                inputs: { pullRequest, quickReview, session: address },
            }), { machineId: 'machine-1', directory: '/Users/tester/project' });
        } finally {
            await screen.unmount();
        }
    });

    it('applies the Workflow Start Action policy to catalog Run input options', async () => {
        const store = getStorage();
        const settings = store.getState().settings;
        await act(async () => home.setActionPolicy(appliedHome.serverId, 'workflow.run.start', 'ui', 'off'));
        const screen = await renderScreen(<AppPaneProvider>
            <WorkflowBuiltinEditorHostScreen workflow="builtin:plan-with-a-panel" intent="run" />
        </AppPaneProvider>);
        try {
            const { WorkflowRunComposer } = await import('../run/WorkflowRunComposer');
            const composer = screen.root.findByType(WorkflowRunComposer);
            const chip = composer.findByType(AgentInput).props.extraActionChips?.find(
                (entry: { key: string }) => entry.key === 'workflow-start-inputs');
            const content = chip?.collapsedContentPopover?.renderContent;
            if (!React.isValidElement(content)) throw new Error('Expected the Workflow inputs panel');
            const panel = await renderScreen(content);
            try {
                const readEngines = () => panel.root.findAll(node => node.props.field?.path === 'engines'
                    && node.props.optionsStatus !== undefined)[0];
                await waitForHomeGovernance(() => expect(readEngines()?.props.optionsStatus).toBe('failed'));
                const notice = readEngines()?.props.optionsNotice;
                if (!React.isValidElement(notice)) throw new Error('Expected the failed options notice');
                const { SurfaceStateCard } = await import('@/components/ui/surfaces');
                const failure = await renderScreen(notice);
                try {
                    expect(failure.root.findByType(SurfaceStateCard).props).toMatchObject({
                        kind: 'error', diagnosticCode: 'action_disabled',
                    });
                } finally {
                    await failure.unmount();
                }
            } finally {
                await panel.unmount();
            }
        } finally {
            await screen.unmount();
            store.setState({ settings });
        }
    });

    it('applies the export Action policy to the built-in Workflow export', async () => {
        const { Modal } = await import('@/modal');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        const store = getStorage();
        const settings = store.getState().settings;
        const screen = await renderScreen(<AppPaneProvider>
            <WorkflowBuiltinEditorHostScreen workflow="builtin:plan-with-a-panel" />
        </AppPaneProvider>);
        try {
            const exportDocument = screen.root.findByType(WorkflowEditorBody).props.onExportJson;
            if (!exportDocument) throw new Error('Expected the workflow JSON export');
            const waitForExportOutcome = async () => {
                await act(async () => exportDocument());
                await waitForHomeGovernance(() => expect(savedWorkflowFile.mock.calls.length + alert.mock.calls.length).toBe(1));
            };
            savedWorkflowFile.mockClear();
            await waitForExportOutcome();
            // Export is the choice; a Workflow without entered environment values asks nothing more.
            expect(savedWorkflowFile).toHaveBeenCalledTimes(1);
            expect(confirm).not.toHaveBeenCalled();
            savedWorkflowFile.mockClear();

            await act(async () => home.setActionPolicy(appliedHome.serverId, 'workflow.definition.export', 'ui', 'off'));
            await waitForExportOutcome();
            expect(savedWorkflowFile).not.toHaveBeenCalled();
            expect(alert).toHaveBeenCalledTimes(1);
        } finally {
            await screen.unmount();
            store.setState({ settings });
            confirm.mockRestore();
            alert.mockRestore();
        }
    });

    it('applies the starter resolve Action policy when a person uses a Workflow example', async () => {
        const { Modal } = await import('@/modal');
        const { WorkflowExamplesSection } = await import('../library/WorkflowExamplesSection');
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        const store = getStorage();
        const settings = store.getState().settings;
        const onUse = vi.fn();
        const screen = await renderScreen(<AppPaneProvider>
            <WorkflowExamplesSection presentation="list" session={{ sessionId: 'session-1', machineId: 'machine-1' }} onUse={onUse} />
        </AppPaneProvider>);
        try {
            const useExample = async () => {
                const button = screen.findByTestId('workflow-examples:ask-once:use');
                expect(button).not.toBeNull();
                await act(async () => button!.props.onPress());
                await waitForHomeGovernance(() => expect(onUse.mock.calls.length + alert.mock.calls.length).toBe(1));
            };
            await useExample();
            expect(onUse).toHaveBeenCalledWith(expect.objectContaining({ key: 'ask-once' }));
            onUse.mockClear();

            await act(async () => home.setActionPolicy(appliedHome.serverId, 'workflow.starters.resolve', 'ui', 'off'));
            await useExample();
            expect(onUse).not.toHaveBeenCalled();
            expect(alert).toHaveBeenCalledTimes(1);
        } finally {
            await screen.unmount();
            store.setState({ settings });
            alert.mockRestore();
        }
    });

    it('applies the starter list Action policy before exposing example choices', async () => {
        const { WorkflowExamplesSection } = await import('../library/WorkflowExamplesSection');
        const store = getStorage();
        const settings = store.getState().settings;
        await act(async () => home.setActionPolicy(appliedHome.serverId, 'workflow.starters.list', 'ui', 'off'));
        const screen = await renderScreen(<AppPaneProvider>
            <WorkflowExamplesSection presentation="list" session={{ sessionId: 'session-1', machineId: 'machine-1' }} />
        </AppPaneProvider>);
        try {
            expect(screen.findByTestId('workflow-examples:ask-once:use')).toBeNull();
            await waitForHomeGovernance(() => {
                expect(screen.findByTestId('workflow-examples-load-failed')).not.toBeNull();
            });
        } finally {
            await screen.unmount();
            store.setState({ settings });
        }
    });

    it('offers Sessions from the addressed starter Home while another Home is focused', async () => {
        const { WorkflowExamplesSection } = await import('../library/WorkflowExamplesSection');
        const { WorkflowAccountLifetimeProvider } = await import('../workflowAccountScope');
        const { reportCollectionLayout } = await import('@/dev/testkit/harness/collectionLayoutHarness');
        const { resolveServerCredentialAccountScope, captureServerCredentialAccountScopeLifetime } =
            await import('@/sync/domains/scope/serverCredentialAccountScope');
        const addressedHome = await home.addHome({
            name: 'Starter peer', serverUrl: 'https://workspace-peer.test', accountId: 'peer-account', active: false,
        });
        const emptySessions = { body: { sessions: [], nextCursor: null, hasNext: false } };
        for (const serverId of [appliedHome.serverId, addressedHome]) {
            home.answer(serverId, '/v2/sessions', emptySessions);
            home.answer(serverId, '/v2/sessions/archived', emptySessions);
        }
        const resolution = await resolveServerCredentialAccountScope(addressedHome);
        if (resolution.kind !== 'bound') throw new Error('Expected an addressed Home credential');
        const lifetime = captureServerCredentialAccountScopeLifetime(resolution);
        const screen = await renderScreen(<AppPaneProvider>
            <WorkflowAccountLifetimeProvider value={lifetime}>
                <WorkflowExamplesSection />
            </WorkflowAccountLifetimeProvider>
        </AppPaneProvider>);
        try {
            const collectionId = 'workflow-examples:cards';
            await waitForHomeGovernance(() => {
                expect(screen.findByTestId('workflow-examples-load-failed')).toBeNull();
                expect(screen.findByTestId(`${collectionId}:stage`)).not.toBeNull();
            });
            await reportCollectionLayout(screen.root, collectionId);
            const earlier = home.requests.length;
            await screen.pressByTestIdAsync('workflow-examples:notify-when-agent-waits:use');
            const readPeers = () => home.requests.slice(earlier)
                .filter(request => request.path.startsWith('/v2/sessions') || request.path.startsWith('/v1/sessions'))
                .map(request => request.serverId);
            await waitForHomeGovernance(() => expect(readPeers().length).toBeGreaterThan(0));
            expect(readPeers()).toEqual(Array(readPeers().length).fill(addressedHome));
        } finally {
            await screen.unmount();
        }
    });

    it('reopens the catalog composer with recovery enabled and rejoins its exact unresolved admission', async () => {
        const [{ getBuiltinWorkflowCatalogV1}, { WorkflowRunStartRequestV1Schema, WorkflowRunGetResultV1Schema}] = await Promise.all([import('@happier-dev/protocol/workflows/builtins/catalog'), import('@happier-dev/protocol/workflows/actionsV1')]);
        const { WorkflowRunComposer } = await import('../run/WorkflowRunComposer');
        const builtin = getBuiltinWorkflowCatalogV1().find(entry => entry.id === 'builtin:plan-with-a-panel')!;
        const inputs = { request: 'Plan the next release' };
        let startedId: string | null = null;
        let admitted = false;
        const detailFor = (runId: string) => WorkflowRunGetResultV1Schema.parse({
            run: createWorkflowRunSummaryFixture({ id: runId, origin: { kind: 'direct' } }),
            callerAccess: { canEdit: true },
            definition: builtin.definition, authoredDefinition: builtin.definition, checkpoint: null,
            acceptedContext: { startedBy: 'user', source: { kind: 'catalog', ref: builtin.id, version: builtin.version },
                inputs, machineId: 'machine-1', executionTarget: { kind: 'session' },
                materializedLeaves: [], frozenChildren: {},
                workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } }, origin: { kind: 'direct' } },
        });
        runFailure = { errorCode: 'workflow_outcome_unresolved', error: 'Lost reply' };
        runStart.mockImplementation(async request => {
            startedId = request.runId;
            return null;
        });
        home.answer(appliedHome.serverId, storageRoute, { select: async input => {
            if (!input || typeof input !== 'object' || !('operation' in input)) throw new Error('Expected a storage request');
            if (input.operation === 'get' && admitted && startedId) return { body: await acceptedStorage(detailFor(startedId)) };
            if (input.operation === 'invocations.list' && admitted) return { body: {
                invocations: [], nextCursor: null, parentRevision: 1, progressEnvelopesByInvocationId: {},
            } };
            return { status: 404, body: { error: 'run_not_found' } };
        } });
        const screen = await renderScreen(<AppPaneProvider><WorkflowBuiltinEditorHostScreen workflow={builtin.id} intent="run" /></AppPaneProvider>, {
            createNodeMock: () => ({ measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        await act(async () => { screen.root.findByType(WorkflowRunComposer).props.onRun(inputs); });
        expect(startedId).not.toBeNull();
        expect(screen.root.findByType(WorkflowRunComposer).props).toMatchObject({ pending: false, reconciling: false,
            startProblem: { message: 'workflows.problem.unanswered' } });
        const original = startRequests()[0];
        await act(async () => { screen.root.findByType(WorkflowRunComposer).props.onCancel(); });
        await vi.waitFor(() => expect(screen.root.findAllByType(WorkflowRunComposer)).toHaveLength(0));
        await screen.pressByTestIdAsync('workflow-builtin-run-now');
        expect(screen.root.findByType(WorkflowRunComposer).props).toMatchObject({ pending: false, reconciling: false });
        expect(startRequests()).toEqual([original, original]);
        // Validate the boundary fixture outside the recovery catch, so malformed
        // transport data fails here rather than masquerading as an unknown outcome.
        await acceptedStorage(detailFor(startedId!));
        admitted = true;
        runFailure = null;
        runStart.mockImplementation(async request => ({ admission: 'existing', run: detailFor(request.runId).run }));
        await act(async () => { screen.root.findByType(WorkflowRunComposer).props.onRun({ request: 'Changed draft' }); });
        await vi.waitFor(() => expect(screen.root.findAllByType(WorkflowRunComposer)).toHaveLength(0));
        expect(startRequests()).toEqual([original, original, original]);
        expect(getStorage().getState().workflowRunsById[workflowRunStoreKey(startedId!)]?.summary?.id).toBe(startedId);
        const { router } = await import('expo-router');
        const { createWorkflowRunRoute } = await import('@/sync/domains/workflows/workflowRunRoute');
        expect(router.push).toHaveBeenLastCalledWith(createWorkflowRunRoute(startedId!, getStorage().getState().profileScope!.serverId));
    });

    it('opens the real native engine panel from the step card’s engine chip and only edits authoring values', async () => {
        const definitionId = '8fab3a81-5e64-4000-8000-000000000001';
        const definition = createWorkflowDefinitionFixture({ defaults: savedAgentDefinition().defaults,
            roles: [{ roleId: 'local-reviewer', name: 'Local reviewer',
            instructions: roleInstructionsFromTextV1('Review this workflow'), runsAs: { kind: 'session' } }] });
        await seedSavedDefinition(definitionId, definition);
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>, {
            createNodeMock: () => ({ getBoundingClientRect: () => ({ left: 600, top: 100, width: 160, height: 40 }),
                addEventListener: () => {}, removeEventListener: () => {},
                measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        expect(screen.root.findAllByType(AgentInput)).toHaveLength(0);
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const stepId = screen.root.findByType(WorkflowEditorBody).props.draftStore.get().blocks[0].id;
        await act(async () => screen.root.findByType(WorkflowEditorBody).props.onChangeView('steps'));
        await screen.pressByTestIdAsync(`workflow-editor-step-${stepId}-summary-prompt`);
        // Round 1116b: who runs the step is the card header's engine chip; the composer is the prompt alone.
        const composer = screen.root.findAllByType(AgentInput)[0]!;
        expect(composer.props.onAgentClick).toBeUndefined();
        const trigger = expectEnabledAccessibleButton(screen, `workflow-editor-step-${stepId}-engine-agentTarget`);
        const pressEngine = trigger.props.onPress;
        await act(async () => pressEngine());
        expect(screen.root.findAllByType(AgentInputChipPickerPanel)).toHaveLength(1);
        const panel = screen.root.findByType(AgentInputChipPickerPanel);
        const option = panel.props.options.find((candidate: {
            renderDetailContent?: unknown; onSelectImmediate?: unknown; disabled?: boolean;
        }) => !candidate.disabled && candidate.onSelectImmediate && candidate.renderDetailContent);
        expect(option, 'A selectable Agent with its model and options panel').toBeDefined();
        if (!option) throw new Error('Missing selectable workflow Agent option');
        await screen.pressByTestIdAsync(`agent-input-chip-picker.option:${option.id}`);
        const body = screen.root.findByType(WorkflowEditorBody);
        const readStep = () => {
            const block = body.props.draftStore.get().blocks[0];
            if (block.kind !== 'step') throw new Error('Expected the workflow authoring step');
            return block;
        };
        expect(readStep().execution?.agentTarget).toBeDefined();
        expect(readStep().execution?.engine).toBeUndefined();
        expect(readStep().execution?.roleId).toBeUndefined();
        expect(readStep().execution?.modelSelection).toBeNull();
        await act(async () => body.props.onChange({ ...body.props.draftStore.get(), blocks: [{ ...readStep(),
            execution: { ...readStep().execution, sessionConfigOptionOverrides: { v: 1, updatedAt: 1,
                overrides: { budget: { value: 42, updatedAt: 1 } } } } }] }));
        const { NewSessionEngineOptionDetail } = await import('@/components/sessions/new/components/NewSessionEngineOptionDetail');
        const detail = screen.root.findByType(NewSessionEngineOptionDetail);
        const onSelectionChange = detail.props.onSelectionChange;
        if (!onSelectionChange) throw new Error('Missing workflow engine detail selection handler');
        await act(async () => onSelectionChange({ modelId: 'selected-model', modelSelection: null, modelLabel: null,
            sessionModeId: 'default', configOverrides: { reasoning_effort: 'high' } }));
        expect(readStep().execution?.modelSelection).toMatchObject({ ref: { modelId: 'selected-model' } });
        expect(readStep().execution?.sessionConfigOptionOverrides?.overrides.reasoning_effort?.value).toBe('high');
        expect(readStep().execution?.engine).toBeUndefined();
        expect(detail.props.selectedModelId).toBe('selected-model');
        expect(detail.props.selectedConfigOverrides?.reasoning_effort).toBe('high');
        expect(readStep().execution?.sessionConfigOptionOverrides?.overrides.budget?.value).toBe(42);
        const { validateWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowAuthoring');
        expect(validateWorkflowEditorDraft(body.props.draftStore.get()).valid).toBe(true);
        await screen.pressByTestIdAsync('agent-input-chip-picker.option:roles');
        await screen.pressByTestIdAsync('roles-rail-option:local-reviewer');
        expect(readStep().execution?.roleId).toBe('local-reviewer');
        expect(readStep().execution?.engine).toBeUndefined();
        expect(readStep().execution?.agentTarget).toBeUndefined();
        expect(readStep().execution?.modelSelection).toBeUndefined();
        expect(readStep().execution?.sessionConfigOptionOverrides?.overrides.reasoning_effort).toBeUndefined();
        expect(readStep().execution?.sessionConfigOptionOverrides?.overrides.budget?.value).toBe(42);
        expect(validateWorkflowEditorDraft(body.props.draftStore.get()).valid).toBe(true);
        expectNoWorkflowWrites();
        expect(home.requests.filter(request => request.path === '/v1/actions/session.spawn_new')).toHaveLength(0);
        // The changed engine chip's own picker leads with the way back to the workflow's engine.
        await act(async () => expectEnabledAccessibleButton(screen, `workflow-editor-step-${stepId}-engine-agentTarget`).props.onPress());
        const resetOption = screen.root.findByType(AgentInputChipPickerPanel).props.options[0];
        expect(resetOption.label).toBe('workflows.page.useWorkflowsValue');
        await screen.pressByTestIdAsync(`agent-input-chip-picker.option:${resetOption.id}`);
        expect(readStep().execution?.engine).toBeUndefined();
        expect(readStep().execution?.roleId).toBeUndefined();
        expect(readStep().execution?.acpSessionModeId).toBeUndefined();
        expect(readStep().execution?.sessionConfigOptionOverrides).toBeUndefined();
    });

    it('opens the real prompt library from an expanded step and keeps it closed after editing', async () => {
        const definitionId = '8fab3a81-5e64-4000-8000-000000000001';
        await seedSavedDefinition(definitionId);
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>);
        const { AgentInputPromptPicker } = await import('@/components/sessions/agentInput/commandMenu/AgentInputPromptPicker');
        expect(screen.root.findAllByType(AgentInput)).toHaveLength(0);
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        await screen.pressByTestIdAsync(`workflow-editor-step-${screen.root.findByType(WorkflowEditorBody).props.draftStore.get().blocks[0].id}-summary-prompt`);
        const trigger = expectEnabledAccessibleButton(screen, 'agent-input-prompt-library');
        const pressLibrary = trigger.props.onPress;
        await act(async () => pressLibrary());
        expect(screen.root.findAllByType(AgentInputPromptPicker)).toHaveLength(1);
        // Closing must stay closed through a draft publication: the initiating intent is consumed.
        await act(async () => screen.root.findByType(AgentInputPromptPicker).props.onRequestClose());
        const composer = screen.root.findByType(AgentInput);
        const changePrompt = composer.props.onChangeText;
        if (!changePrompt) throw new Error('Expected editable authoring composer');
        await act(async () => changePrompt('A revised prompt'));
        expect(screen.root.findAllByType(AgentInputPromptPicker)).toHaveLength(0);
        expectNoWorkflowWrites();
    });

    it('opens the existing action menu from an expanded step’s plus control', async () => {
        const definitionId = '8fab3a81-5e64-4000-8000-000000000001';
        await seedSavedDefinition(definitionId);
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>);
        const { AgentInputActionMenuPopoverContent } = await import('@/components/sessions/agentInput/components/AgentInputActionMenuPopoverContent');
        expect(screen.root.findAllByType(AgentInput)).toHaveLength(0);
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        await screen.pressByTestIdAsync(`workflow-editor-step-${screen.root.findByType(WorkflowEditorBody).props.draftStore.get().blocks[0].id}-summary-prompt`);
        expectEnabledAccessibleButton(screen, 'agent-input-action-menu-button');
        await screen.pressByTestIdAsync('agent-input-action-menu-button');
        expect(screen.root.findAllByType(AgentInputActionMenuPopoverContent)).toHaveLength(1);
        expectNoWorkflowWrites();
    });

    it('requests microphone permission once from an expanded step’s dictation control', async () => {
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit');
        const { loadVitestModuleForNodeRequire } = await import('@/dev/vitestRnShim');
        const { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { voiceSettingsDefaults } = await import('@/sync/domains/settings/voiceSettings');
        const { voiceDictationController } = await import('@/voice/dictation/useVoiceDictation');
        const { AudioModule } = await import('expo-audio');
        const { PermissionStatus } = await import('expo-modules-core');
        // Expo is the microphone permission boundary. Capture admission and the real Dictation
        // controller run; a refusal stops before hardware recording is needed in this host test.
        const permission = vi.spyOn(AudioModule, 'requestRecordingPermissionsAsync').mockResolvedValue({
            status: PermissionStatus.DENIED, granted: false, canAskAgain: false, expires: 'never',
        });
        const recordingModule = await loadVitestModuleForNodeRequire(
            new URL('../../../voice/runtime/mic/NativeMicSession.ts', import.meta.url),
            () => import('@/voice/runtime/mic/NativeMicSession'),
        );
        const settings = getStorage().getState().settings;
        try {
            primeServerFeaturesSnapshot({ serverId: appliedHome.serverId, snapshot: { status: 'ready',
                features: createRootLayoutFeaturesResponse({ features: { voice: { enabled: true, happierVoice: { enabled: false } } } }) } });
            getStorage().setState({ settings: { ...settings, featureToggles: { ...settings.featureToggles, voice: true },
                voice: { ...voiceSettingsDefaults, dictation: { ...voiceSettingsDefaults.dictation, sttBinding: 'explicit',
                    stt: { ...voiceSettingsDefaults.dictation.stt, provider: 'local_neural', localNeural: {
                        ...voiceSettingsDefaults.dictation.stt.localNeural, execution: 'daemon',
                    } } } } } });
            const definitionId = '8fab3a81-5e64-4000-8000-000000000001';
            await seedSavedDefinition(definitionId);
            const { createMountedCurrentUiContextWrapper } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
            const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} />, {
                wrapper: await createMountedCurrentUiContextWrapper(),
            });
            expect(screen.root.findAllByType(AgentInput)).toHaveLength(0);
            const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
            await screen.pressByTestIdAsync(`workflow-editor-step-${screen.root.findByType(WorkflowEditorBody).props.draftStore.get().blocks[0].id}-summary-prompt`);
            expectEnabledAccessibleButton(screen, 'agent-input-dictation');
            await screen.pressByTestIdAsync('agent-input-dictation');
            await vi.waitFor(() => expect(permission).toHaveBeenCalledTimes(1));
            const changePrompt = screen.root.findByType(AgentInput).props.onChangeText;
            if (!changePrompt) throw new Error('Expected editable authoring composer');
            await act(async () => changePrompt('Keep my prompt'));
            expect(permission).toHaveBeenCalledTimes(1);
            expectNoWorkflowWrites();
        } finally {
            await act(async () => {
                await voiceDictationController.cancel();
                getStorage().setState({ settings });
                resetServerFeaturesClientForTests();
            });
            recordingModule.dispose();
        }
    });

    it('opens the saved Workflow from Composer recovery and arms it after editing', async () => {
        const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { createWorkflowAutomationHttpBoundary } = await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
        const { createPlainMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { AutomationSchedulePreviewRequestSchema } = await import('@happier-dev/protocol/automations/automationSchedule');
        const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
        const { writeNewSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { buildNewSessionAuthoringDraftFromTempData } = await import('@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters');
        const { createNewSessionPromptStore } = await import('@/components/sessions/new/hooks/screenModel/newSessionPromptStore');
        const { useNewSessionComposerDocument } = await import('@/components/sessions/new/hooks/screenModel/useNewSessionComposerDocument');
        const { useNewSessionAutomationCreation } = await import('@/components/sessions/new/hooks/screenModel/useNewSessionAutomationCreation');
        const { NewSessionAutomationStatusLine } = await import('@/components/sessions/new/components/NewSessionAutomationStatusLine');
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const { WorkflowEditorRoute } = await import('./WorkflowEditorRoute');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { router } = await import('expo-router');
        vi.mocked(router.push).mockClear();
        const serverId = appliedHome.serverId;
        const homeIdentity = getServerProfileById(serverId)?.serverIdentityId;
        if (!homeIdentity) throw new Error('Expected the Home identity advertised during restoration');
        const features = createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true } } });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        home.answer(serverId, '/v1/features', { body: features });
        home.answer(serverId, '/v1/features/authenticated', { body: features });
        home.answer(serverId, 'POST /v1/machines/read-batch', { body: { results: [{ machineId: 'machine-1', status: 'found',
            machine: createPlainMachineRowFixture({ id: 'machine-1', accountId: 'account-a' }) }] } });
        const automationHome = createWorkflowAutomationHttpBoundary();
        for (const endpoint of ['POST /v3/automations', 'POST /v3/automations/query', 'GET /v3/automations']) {
            home.answer(serverId, endpoint, { select: async (input, request) => {
                if (AutomationSchedulePreviewRequestSchema.safeParse(input).success) {
                    return { body: { status: 'ready', nextRunAt: Date.now() + 60_000 } };
                }
                const response = await automationHome.handle(new URL(request.url), request.init);
                if (!response) throw new Error('Expected the Home Automation persistence boundary');
                return { status: response.status, body: await response.json() as unknown };
            } });
        }
        // Home rolls back the new schedule if the assignment became unavailable after the Composer read it.
        automationHome.respondWith(() => Response.json({ error: 'Unknown machine assignments: machine-1' }, { status: 400 }));
        await prepareSessionDraftPersistenceStorage();
        const scope = { serverId, accountId: 'account-a' };
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime?.isCurrent()) throw new Error('Expected the signed-in Composer scope');
        const definitionId = 'c0cc39e1-a511-4168-a533-ff1f4f28a473';
        const initial = { pendingAutomationId: definitionId, creationMode: 'composer', name: '', description: '', enabled: true,
            triggers: [{ clientId: '7dc5735c-2924-4a63-ae9a-bd025ab40fdd', definition: { kind: 'schedule', enabled: true,
                schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'UTC' } } }] } as const;
        const draftId = 'new-scheduled-draft';
        const promptStore = createNewSessionPromptStore('Original review');
        writeNewSessionDraft({ scope, draftId, patch: { text: promptStore.getPrompt() }, materializationIntent: 'userEdit' });
        const authoring = buildNewSessionAuthoringDraftFromTempData({ prompt: promptStore.getPrompt(), directory: '/repo',
            executionTarget: { kind: 'machine', target: { machineId: 'machine-1', serverId } },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } });
        const attachments = [] as const;
        const attachmentEntries = {};
        const canSubmitRef = { current: true };
        let submit: (() => Promise<void>) | undefined;
        function ComposerRecovery() {
            const [draft, setDraft] = React.useState<import('@/sync/domains/automations/automationDraft').NewSessionAutomationDraft>(initial);
            const composerDocument = useNewSessionComposerDocument({ draftId, draftScope: scope, scopeKey: scope.accountId, promptStore,
                persistedAttachments: attachments, composerAttachmentEntriesById: attachmentEntries, canSubmitRef, isSubmitting: false });
            const action = useNewSessionAutomationCreation({ availability: 'available', draft, setDraft, accountLifetime,
                buildAuthoringDraft: () => authoring, readComposer: composerDocument.readCurrentDocumentSnapshot, composerDocument, router });
            submit = action.automationSubmit?.submit;
            return action.status ? <NewSessionAutomationStatusLine status={action.status} onOpen={action.openCreated}
                onRetry={action.automationSubmit ? () => { void action.automationSubmit?.submit(); } : undefined} /> : null;
        }
        const screen = await renderScreen(<AppPaneProvider><ComposerRecovery /></AppPaneProvider>, {
            createNodeMock: () => ({ getBoundingClientRect: () => ({ left: 600, top: 100, width: 160, height: 40 }),
                addEventListener: () => {}, removeEventListener: () => {}, scrollTo: () => {},
                measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        try {
            if (!submit) throw new Error('Expected the Composer Create action');
            await act(submit);
            expect(automationHome.creates).toHaveLength(1);
            expect(automationHome.rows.size).toBe(0);
            const saved = await getWorkflowDefinition({ definitionId });
            expect(saved.definition.blocks[0]).toMatchObject({ document: { text: 'Original review' } });
            await act(async () => { promptStore.setPrompt('Unsubmitted composer edit'); });
            await screen.pressByTestIdAsync('new-session-automation-open');
            const href = vi.mocked(router.push).mock.calls.at(-1)?.[0];
            if (typeof href !== 'string') throw new Error('Expected the recovery control to open the saved Workflow');
            const destination = new URL(href, 'https://happier.invalid');
            expect(destination.pathname).toBe(`/workflows/${definitionId}`);
            expect(destination.searchParams.get('serverId')).toBe(homeIdentity);
            routeBoundary.pathname = destination.pathname;
            routeBoundary.params = { ...Object.fromEntries(destination.searchParams), id: decodeURIComponent(destination.pathname.split('/').at(-1)!) };
            await screen.update(<AppPaneProvider><WorkflowEditorRoute /></AppPaneProvider>);
            await waitForHomeGovernance(() => expect(screen.findAllByType(WorkflowEditorBody)).toHaveLength(1));
            const stepId = screen.findByType(WorkflowEditorBody).props.draftStore.get().blocks[0]?.id;
            if (!stepId) throw new Error('Expected the saved step');
            await screen.pressByTestIdAsync(`workflow-editor-step-${stepId}-summary-prompt`);
            const changePrompt = screen.findByType(AgentInput).props.onChangeText;
            if (!changePrompt) throw new Error('Expected the saved Workflow prompt to be editable');
            await act(async () => changePrompt('Corrected Workflow prompt'));
            const setProject = screen.findByType(WorkflowEditorBody).props.onChangeProjectTarget;
            if (!setProject) throw new Error('Expected the Workflow placement control');
            await act(async () => setProject({ machineId: 'machine-1', directory: '/repo' }));
            await openWhenItRuns(screen);
            await waitForHomeGovernance(() => expect(screen.findByTestId('workflow-editor-triggers-add')).not.toBeNull());
            await screen.pressByTestIdAsync('workflow-editor-triggers-add');
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('workflow-editor-triggers-add:schedule')).not.toBeNull());
            await screen.pressByTestIdAsync('workflow-editor-triggers-add:schedule');
            await waitForHomeGovernance(() => expect(screen.findByTestId('workflows-column-new-trigger-popover-submit')?.props.disabled).toBe(false));
            await screen.pressByTestIdAsync('workflows-column-new-trigger-popover-submit');
            automationHome.respondWith(undefined);
            await screen.pressByTestIdAsync('workflow-editor-save');
            await waitForHomeGovernance(() => expect([...automationHome.rows.values()]).toMatchObject([{
                enabled: true, workflowDefinitionId: definitionId, triggers: [{ kind: 'schedule', enabled: true }],
            }]));
            const corrected = await getWorkflowDefinition({ definitionId });
            expect(corrected.revision.bodyVersion).toBeGreaterThan(saved.revision.bodyVersion);
            expect(corrected.definition.blocks[0]).toMatchObject({ document: { text: 'Corrected Workflow prompt' } });
            expect(startRequests()).toEqual([]);
        } finally {
            await screen.unmount();
        }
    });

    it.each(['card', 'sentence'] as const)('shows which schedule inputs need a value in the full editor (%s)', async (layout) => {
        viewport.width = 390;
        const definitionId = '8fab3a81-5e64-4000-8000-000000000001';
        await seedSavedDefinition(definitionId, { ...savedAgentDefinition(), inputs: [{
            name: 'period', valueType: 'json', required: true, defaultFrom: { kind: 'previous_calendar_month' },
        }] });
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('workflow-editor-when')).not.toBeNull());
            await openWhenItRuns(screen);
            const card = readWhenItRunsTriggers(screen);
            await act(async () => card.onChangeDraft(editWorkflowTriggerDraft(card.draft, {
                kind: 'add', clientId: 'daily', trigger: { kind: 'schedule', enabled: true,
                    schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'Europe/Amsterdam' } },
            })));
            if (layout === 'sentence') await screen.pressByTestIdAsync('workflow-editor-view:sentence');
            const section = () => {
                const node = screen.root.findAllByType(WorkflowTriggerSection).find(candidate =>
                    (candidate.props.presentation === 'sentence') === (layout === 'sentence'));
                if (!node) throw new Error('Missing selected trigger layout');
                return node;
            };
            const period = () => section().findAllByType(HappierInputField).filter(node => node.props.testID === 'workflow-editor-trigger-input-period');
            const states = (key: string) => section().findAll(node => node.props.children === key);
            await waitForHomeGovernance(() => expect(period()).toHaveLength(1));
            // The schedule gives each date its month, so nothing is asked for.
            expect.soft(period()[0]?.props.value).toBe('previous-month');
            expect.soft(states('workflows.start.required')).toHaveLength(0);
            expect.soft(states('workflows.inputs.previousMonthHint').length).toBeGreaterThan(0);

            const { draft, onChangeDraft } = section().props;
            await act(async () => onChangeDraft(editWorkflowTriggerDraft(draft, {
                kind: 'add', clientId: 'once', trigger: { kind: 'schedule', enabled: true,
                    schedule: { kind: 'once', scheduledAt: Date.UTC(2032, 0, 1, 0, 30) } },
            })));
            expect(period()[0]?.props.value).toBeUndefined();
            expect(states('workflows.start.required').length).toBeGreaterThan(0);
        } finally {
            await screen.unmount();
        }
    });

    it('makes a Can-use recipient’s personal triggers reachable and saves them through the real page without definition.update', async () => {
        const definitionId = '8fab3a81-5e64-4000-8000-000000000001';
        await seedSavedDefinition(definitionId, savedAgentDefinition(), 'Shared workflow', 'view');
        // Home refusal belongs to the real Automation writer; the page keeps
        // the person's trigger draft and surfaces a failed save.
        home.answer(appliedHome.serverId, 'POST /v3/automations', { status: 503, body: { error: 'target_unavailable' } });
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>);
        expect(screen.findByTestId('workflow-editor-when')).not.toBeNull();
        await openWhenItRuns(screen);
        // The read-only Canvas draws the same triggers on its Starts card, as a sentence; this is the card just opened.
        const section = readWhenItRunsTriggers(screen);
        await act(async () => section.onChangeDraft(editWorkflowTriggerDraft(section.draft, {
            kind: 'add', clientId: 'personal', trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } },
        })));
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const body = screen.root.findByType(WorkflowEditorBody);
        const onChangeProjectTarget = body.props.onChangeProjectTarget;
        if (!onChangeProjectTarget) throw new Error('Missing workflow Project target handler');
        await act(async () => onChangeProjectTarget({ machineId: 'machine-1', directory: '/repo' }));
        await screen.pressByTestIdAsync('workflow-editor-save');
        await vi.waitFor(() => expect(body.props.saveStatus?.kind).toBe('failed'));
        expect(automationWrites(), JSON.stringify(body.props.saveStatus)).toHaveLength(1);
        expect(definitionWrites()).toHaveLength(0);
        expect(body.props.saveStatus).toMatchObject({ kind: 'failed' });
    });

    it.each([
        { access: 'view', agentSnapshot: false, width: 1280 }, { access: 'owner', agentSnapshot: false, width: 1280 },
        { access: 'edit', agentSnapshot: false, width: 1280 }, { access: 'admin', agentSnapshot: false, width: 1280 },
        { access: 'view', agentSnapshot: true, width: 1280 }, { access: 'view', agentSnapshot: false, width: 390 },
    ] as const)('opens a saved document with effective $access access (agent snapshot: $agentSnapshot, width: $width) through the real editor', async ({ access, agentSnapshot, width }) => {
        viewport.width = width;
        const definitionId = '8fab3a81-5e64-4000-8000-000000000001';
        const definition = createWorkflowDefinitionFixture({ inputs: [], blocks: [{
            kind: 'wait', id: 'review', document: { text: 'Read the complete shared prompt', references: [], attachments: [] },
        }] });
        await seedSavedDefinition(definitionId, definition, 'Shared workflow', access);
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId,
            ...(agentSnapshot ? { agentRevision: { definitionId, definition, revision: { headerVersion: 2, bodyVersion: 2 },
                metadata: { title: 'Reviewed agent snapshot' }, changedBlockIds: [] } } : {}),
        }} /></AppPaneProvider>, {
            wrapper: ({ children }) => <ModalProvider>{children}</ModalProvider>,
            // The anchor's geometry is a native/DOM boundary, not editor logic.
            createNodeMock: () => ({ getBoundingClientRect: () => ({ left: 600, top: 100, width: 160, height: 40 }),
                addEventListener: () => {}, removeEventListener: () => {},
                measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const body = screen.root.findByType(WorkflowEditorBody);
        if (access === 'view') {
            expect(body.props.documentPresentation).toMatchObject({ editable: false });
            expect(body.props.onSave).toBeTypeOf('function');
            expect(body.props.onEditWithAgent).toBeUndefined();
            expect(body.props.triggersSection).toBeDefined();
            expect(screen.findByTestId('workflow-editor-name')).toBeNull();
            expect(screen.findByTestId('workflow-editor-save')).toBeNull();
            expect(screen.findByTestId('workflow-editor-edit-with-agent')).toBeNull();
            expect(screen.findByTestId('workflow-editor-prompt-review')).toBeNull();
            // A phone's List is cards: the whole prompt reads on the Step page its card opens.
            if (width === 390) await screen.pressByTestIdAsync('workflow-editor-wait-review-open');
            const prompts = screen.root.findAllByType(AgentInput);
            expect(prompts).toHaveLength(1);
            expect(prompts[0]?.props).toMatchObject({ value: 'Read the complete shared prompt', disabled: true });
            expect(prompts[0]?.props.onChangeText).toBeUndefined();
            expect(prompts[0]?.props.onStructuredInputMentionsChange).toBeUndefined();
            expect(screen.findByTestId('workflow-editor-how-where')).not.toBeNull();
            expect(screen.root.findAllByType(SessionAuthoringControls).every((controls) => controls.props.disabled === true)).toBe(true);
            const menuActions = body.props.menuActions;
            if (!menuActions) throw new Error('Missing read-only workflow menu actions');
            expect(menuActions.map((action: { id: string }) => action.id)).not.toContain('agent');
            expect(menuActions.map((action: { id: string }) => action.id)).not.toContain('delete');
        } else {
            expect(body.props.documentPresentation?.editable).not.toBe(false);
            expect(body.props.onSave).toBeTypeOf('function');
            expect(body.props.onEditWithAgent).toBeTypeOf('function');
            expect(screen.findByTestId('workflow-editor-name')).not.toBeNull();
        }
        expect(body.props.onRunNow).toBeTypeOf('function');
        if (access === 'view') {
            await screen.pressByTestIdAsync('workflow-editor-run-now');
            expect(screen.findByTestId('workflow-run-inputs-preview')).not.toBeNull();
            expect(screen.findByTestId('workflow-start-where-chip')).not.toBeNull();
            expect(startRequests()).toHaveLength(0);
        }
        expect(definitionWrites()).toHaveLength(0);
        expect(automationWrites()).toHaveLength(0);
    });

    it.each(['new', 'saved'] as const)('runs an unsaved %s draft on one press, without a departure guard, from its inline source', async (kind) => {
        expect(captureActiveServerAccountScopeLifetime()?.isCurrent()).toBe(true);
        const seedId = storeWorkflowReviewedRunSeed(buildWorkflowReviewedRunSeed({
            run: createWorkflowRunSummaryFixture(), definition: createWorkflowDefinitionFixture({ inputs: [], blocks: [{
                kind: 'wait', id: 'review', document: { text: 'Check status', references: [], attachments: [] },
            }] }),
            acceptedContext: { startedBy: 'user', source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1',
                executionTarget: { kind: 'session' }, materializedLeaves: [], frozenChildren: {}, origin: { kind: 'direct' }, metadata: { title: 'Reviewed draft' },
                workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } },
        }));
        const definitionId = '8fab3a81-5e64-4000-8000-000000000001';
        const source = kind === 'new' ? { kind, reviewedRunSeedId: seedId } : { kind, definitionId, agentRevision: {
            definitionId, definition: createWorkflowDefinitionFixture({ inputs: [], blocks: [{
                kind: 'wait', id: 'review', document: { text: 'Check status', references: [], attachments: [] },
            }] }), revision: { headerVersion: 3, bodyVersion: 3 }, metadata: { title: 'Saved draft' }, changedBlockIds: [],
        } };
        if (source.kind === 'saved') await seedSavedDefinition(definitionId, source.agentRevision.definition, source.agentRevision.metadata.title);
        const alert = vi.spyOn(Alert, 'alert');
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { workflows: true, inbox: false, friends: false, externalSessions: false } });
        let workspace: WorkspaceNavigationContextValue | undefined;
        let editorTabId = '';
        const screen = await renderScreen(<AppPaneProvider><WorkspaceProvider enabled catalog={catalog}>{navigation => {
            workspace = navigation;
            const group = navigation.state.groups[navigation.state.focusedGroupId];
            editorTabId ||= group.activeTabId;
            return <SplitCanvasLeafFrame leafId={group.id} isFocused isMaximized={false} showControls={false} showFocusRing={false}
                onFocus={() => {
                    navigation.activateTab(group.id, group.activeTabId);
                    navigation.dispatch({ type: 'activateTab', groupId: group.id, tabId: group.activeTabId });
                    navigation.dispatch({ type: 'focusGroup', groupId: group.id });
                }} onClose={() => {}} onToggleMaximize={() => {}}>
                {group.tabIds.map(tabId => {
                    const tab = navigation.state.tabs[tabId];
                    const visible = tabId === group.activeTabId;
                    return <DestinationInstanceHost key={tabId} tabId={tab.id} ref={tab.target} pathname={tabId === editorTabId ? '/workflows/new' : `/workflows/runs/${tab.target.params.runId}`}
                        focused={visible} visible={visible} navigation={navigation.navigationForTab(tab.id)}>
                        {tabId === editorTabId ? <WorkflowEditorHostScreen source={source} /> : <View testID="admitted-run" />}
                    </DestinationInstanceHost>;
                })}
            </SplitCanvasLeafFrame>;
        }}</WorkspaceProvider></AppPaneProvider>, {
            // Physical layout is the RN/DOM boundary; keep the real Popover and composer beneath it.
            createNodeMock: () => ({ getBoundingClientRect: () => ({ left: 600, top: 100, width: 160, height: 40 }),
                addEventListener: () => {}, removeEventListener: () => {},
                measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        await act(async () => { screen.changeTextByTestId('workflow-editor-name', 'Unsaved name'); });
        // The renderer has no native event bubbling. Exercise the real canvas capture before the button press.
        await act(async () => {
            invokeTestInstanceHandler(screen.root.findByProps({ testID: 'split-canvas-leaf-interaction-surface-group:1' }), 'onStartShouldSetResponderCapture');
        });
        runStart.mockImplementation(async (request) => {
            return { admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId, origin: { kind: 'direct' } }) };
        });
        await screen.pressByTestIdAsync('workflow-editor-run-now');
        await vi.waitFor(() => expect(startRequests()).toHaveLength(1));
        expect(startRequests()[0]).toMatchObject({
            metadata: { title: 'Unsaved name' }, source: { kind: 'inline', definition: { blocks: [{ kind: 'wait', id: 'review' }] } },
        });
        expect(definitionWrites()).toHaveLength(0);
        expect(alert).not.toHaveBeenCalled();
        expect(workspace?.state.tabs[workspace.state.groups[workspace.state.focusedGroupId].activeTabId].target.kind).toBe('workflowRun');
        expect(screen.findByTestId('admitted-run')).not.toBeNull();
        expect(workspace?.state.tabs[editorTabId].target.kind).not.toBe('workflowRun');
        expect(workspace?.state.tabs[editorTabId].preview).toBe(false);
        await act(async () => { workspace?.activateTab('group:1', editorTabId); });
        expect(screen.findByTestId('workflow-editor-name')?.props.value).toBe('Unsaved name');
        await act(async () => { workspace?.navigationForTab(editorTabId).push('/workflows'); });
        expect(alert).toHaveBeenCalledTimes(1);
        expect(workspace?.state.groups['group:1'].activeTabId).toBe(editorTabId);
    });

    it.each([true, false])('returns focus to the field edited before Run now → Start when the editor is shown again (focused=%s, S10)', async (fieldFocused) => {
        // The browser document is the platform focus boundary; the editor, composer and tab retention stay real.
        const focus = vi.fn();
        const field = { getAttribute: (name: string) => name === 'data-testid' ? 'workflow-editor-name' : null,
            focus, isConnected: true, getClientRects: () => [{}], getBoundingClientRect: () => ({ width: 200, height: 32 }), closest: () => null };
        const body = { getAttribute: () => null };
        const activeElement = fieldFocused ? field : body;
        const doc = { activeElement, body, documentElement: {}, querySelectorAll: () => [field] };
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { workflows: true, inbox: false, friends: false, externalSessions: false } });
        let workspace: WorkspaceNavigationContextValue | undefined;
        let editorTabId = '';
        const source = { kind: 'new' as const };
        const screen = await renderScreen(<AppPaneProvider><WorkspaceProvider enabled catalog={catalog}>{navigation => {
            workspace = navigation;
            const group = navigation.state.groups[navigation.state.focusedGroupId];
            editorTabId ||= group.activeTabId;
            return <>{group.tabIds.map(tabId => {
                const tab = navigation.state.tabs[tabId];
                const visible = tabId === group.activeTabId;
                return <DestinationInstanceHost key={tabId} tabId={tab.id} ref={tab.target} pathname={tabId === editorTabId ? '/workflows/new' : `/workflows/runs/${tab.target.params.runId}`}
                    focused={visible} visible={visible} navigation={navigation.navigationForTab(tab.id)}>
                    {tabId === editorTabId ? <WorkflowEditorHostScreen source={source} /> : <View testID="admitted-run" />}
                </DestinationInstanceHost>;
            })}</>;
        }}</WorkspaceProvider></AppPaneProvider>, {
            createNodeMock: () => ({ getBoundingClientRect: () => ({ left: 600, top: 100, width: 160, height: 40 }),
                addEventListener: () => {}, removeEventListener: () => {}, scrollTo: () => {},
                measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        await act(async () => {
            const editor = screen.root.findByType(WorkflowEditorBody);
            const draft = editor.props.draftStore.get();
            const { draft: withoutStarter } = removeWorkflowBlock(draft, draft.blocks[0].id);
            editor.props.onChange({ ...withoutStarter, name: 'Edited name', blocks: [{ kind: 'wait', id: 'review',
                document: { text: 'Check status', references: [], attachments: [] } }] });
        });
        await act(async () => { screen.root.findByType(WorkflowEditorBody).props.onChangeProjectTarget?.({ machineId: 'machine-1', directory: '/repo' }); });
        vi.stubGlobal('document', doc);
        try {
            await screen.pressByTestIdAsync('workflow-editor-run-now');
        } finally { vi.unstubAllGlobals(); }
        runStart.mockImplementation(async (request) => ({ admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId, origin: { kind: 'direct' } }) }));
        await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('workflow-run-inputs-run');
        await vi.waitFor(() => expect(screen.findByTestId('admitted-run')).not.toBeNull());
        expect(startRequests()[0]).toMatchObject({ metadata: { title: 'Edited name' } });
        vi.stubGlobal('document', { ...doc, activeElement: body });
        try {
            await act(async () => { workspace?.activateTab('group:1', editorTabId); });
        } finally { vi.unstubAllGlobals(); }
        expect(focus).toHaveBeenCalledTimes(fieldFocused ? 1 : 0);
    });

    it('says a Role it names is deleted or not shared, on the step and in More settings, never by its id', async () => {
        const { PromptLibraryCatalogKeyV1Schema } = await import('@happier-dev/protocol/prompts/library/promptLibraryRowsV1');
        const { emptyPromptLibraryRecordV1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryCatalogV1');
        home.answer(appliedHome.serverId, 'GET /v1/account/entity-rows/prompt-library', { body: { status: 'listed',
            rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1, content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) } })) } });
        home.answer(appliedHome.serverId, 'GET /v1/account/entity-rows/prompt-library/role-overrides', { body: { status: 'present',
            revision: 1, content: { t: 'plain', v: emptyPromptLibraryRecordV1('role-overrides') } } });
        const roleId = 'f61f01a0-e8b7-4197-9ce1-98c481022e6c';
        const definitionId = '8fab3a81-5e64-4000-8000-0000000000a3';
        await seedSavedDefinition(definitionId, createWorkflowDefinitionFixture({ defaults: { roleId }, roles: [{ roleId }] }), 'Shared review');
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>);
        const { presentArtifactGone } = await import('@/components/artifacts/presentLockedArtifact');
        const gone = presentArtifactGone().hint;
        // The step's own line, once the Account's Roles are read; until then it says it is loading, not the id.
        await vi.waitFor(() => {
            expect(screen.getTextContent()).not.toContain(roleId);
            expect(screen.getTextContent()).toContain(gone);
        });
        await openMoreSettings(screen);
        await vi.waitFor(() => expect(screen.getTextContent().split(gone).length).toBeGreaterThan(2));
        expect(screen.getTextContent()).not.toContain(roleId);
    });

    it('reviews Run now of a workflow whose default is an Account Role by that Role, with its Roles at rest (O32 §7.2)', async () => {
        // The Account's prompt-library rows (role overrides) are Home HTTP; the real role catalog reads them.
        const { PromptLibraryCatalogKeyV1Schema } = await import('@happier-dev/protocol/prompts/library/promptLibraryRowsV1');
        const { emptyPromptLibraryRecordV1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryCatalogV1');
        home.answer(appliedHome.serverId, 'GET /v1/account/entity-rows/prompt-library', { body: { status: 'listed',
            rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1, content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) } })) } });
        home.answer(appliedHome.serverId, 'GET /v1/account/entity-rows/prompt-library/role-overrides', { body: { status: 'present',
            revision: 1, content: { t: 'plain', v: emptyPromptLibraryRecordV1('role-overrides') } } });
        const { roleActions } = await import('@/sync/ops/roles/roleActions');
        const { RoleActionOutputSchemasV1 } = await import('@happier-dev/protocol/prompts/roles/roleActionsV1');
        const created = await roleActions.create({ name: 'Security reviewer', instructions: roleInstructionsFromTextV1('Review the change for security issues.'),
            engine: { agentTargetKey: 'agent:happier.agent.claude/claude' },
            runsAs: { kind: 'session' }, workspaceWrites: 'deny', secondOpinion: 'off', enabled: true });
        if (!created.ok) throw new Error(created.error);
        const roleId = RoleActionOutputSchemasV1['roles.create'].parse(created.result).roleId;
        const definitionId = '8fab3a81-5e64-4000-8000-0000000000a2';
        await seedSavedDefinition(definitionId, createWorkflowDefinitionFixture({ defaults: { roleId } }), 'Role review');
        const screen = await renderScreen(<AppPaneProvider><WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} /></AppPaneProvider>, {
            createNodeMock: () => ({ scrollTo: () => {}, measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(600, 100, 160, 40) }),
        });
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        await vi.waitFor(() => expect(screen.root.findAllByType(WorkflowEditorBody)).toHaveLength(1));
        await act(async () => { screen.root.findByType(WorkflowEditorBody).props.onChangeProjectTarget?.({ machineId: 'machine-1', directory: '/repo' }); });
        await screen.pressByTestIdAsync('workflow-editor-run-now');
        await vi.waitFor(() => expect(screen.findByTestId('workflow-run-inputs-run')).not.toBeNull());
        const reviewEngine = () => screen.findHostByTestId('workflow-run-inputs-review-engine-agentTarget')
            ?? screen.findHostByTestId('workflow-run-inputs-review-engine-modelSelection');
        // The review names the Role the workflow runs with, never its id or "Choose an agent".
        const { collectNodeText } = await import('@/dev/testkit/harness/toolViewTestHelpers');
        const reviewText = () => { const node = reviewEngine(); return node ? node.findAllByType('Text').flatMap(collectNodeText).join(' ') : ''; };
        await vi.waitFor(() => expect(reviewText()).toContain('Security reviewer'));
        expect(reviewText()).not.toContain(roleId);
        // The Roles it will use are visible at rest on the Start Review, not behind "+".
        expect(screen.findByTestId('workflow-run-inputs-roles-chip')).not.toBeNull();
    });
});
