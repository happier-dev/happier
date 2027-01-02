import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/publicTypes';
import { AutomationStoredWorkflowDefinitionV2Schema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createDeferred, pressTestInstanceAsync, renderScreen, renderHook, standardCleanup, findTestInstanceByTypeContainingText } from '@/dev/testkit';
import { reportCollectionLayout } from '@/dev/testkit/harness/collectionLayoutHarness';
import { withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { authoringMemoryDefaults } from '@/sync/store/domains/authoringMemory';
import { createMachineFixture, createMachineMetadataFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { getActionSpec} from '@happier-dev/protocol/actions/actionSpecs';
import { type WorkflowDefinitionGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { WorkflowJsonValue } from '../../../../../cli/src/daemon/workflows/input';
import { taskEvents } from '../../../../../../packages/plugins/triage/src/internalTasks/automationEvents.js';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

/**
 * The saved-row entry intents, consumed at the one editor owner.
 *
 * Edit, Run now and Schedule arrive through the same route because only this
 * page has the reviewed Machine, the page-level Run as choice and the declared
 * inputs. Run opens the reviewed composer; Schedule opens this page's settings.
 * Both use the real page command gate on the hydrated revision; Edit opens neither.
 */

let restoreWebGlobals: (() => void) | undefined;
let previousAppliedSnapshot = getAppliedActiveServerSnapshot();
let previousRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();

const dimensions = vi.hoisted(() => ({ width: 390, height: 844, scale: 1, fontScale: 1 }));
const routerMock = vi.hoisted(() => ({ value: null as { spies: { push: ReturnType<typeof vi.fn> } } | null }));
const machineRpc = vi.hoisted(() => vi.fn(async (_request: Readonly<{ method: string; payload?: unknown }>): Promise<unknown> => {
    throw new Error('Machine capability RPC unavailable in this fixture');
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const native = await createReactNativeWebMock({ useWindowDimensions: () => dimensions });
    return { ...native, Dimensions: { ...native.Dimensions, get: () => dimensions } };
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const mock = createExpoRouterMock();
    routerMock.value = mock;
    return mock.module;
});
vi.mock('expo-crypto', async () => ({ randomUUID: (await import('node:crypto')).randomUUID }));
// The DOM menu SDK is outside the native renderer; Modal state stays real.
vi.mock('@/utils/web/radixCjs', async () =>
    (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
// Keep machine read decisions real. Individual tests can answer at RPC.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>(),
    machineRpcWithServerScope: machineRpc,
}));
// React Test Renderer has no DOM anchor or portal; render the real popover's
// content inline rather than replacing its Workflow command/composer owners.
vi.mock('@/components/ui/popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal,
        { maxHeight: 800, maxWidth: 520, placement: 'bottom' }));

// The actual Account Action, Artifact codec, editor and Run controller execute
// below HTTP, credential persistence, navigation and native rendering boundaries.
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
beforeAll(loadSyncSingletonForTests);
const { storage } = await import('@/sync/domains/state/storageStore');
const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { WorkflowRunComposer } = await import('../run/WorkflowRunComposer');
const { ModalProvider, useModal } = await import('@/modal/ModalProvider');
const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const DEFINITION_ID = '00000000-0000-4000-8000-000000000301';
const SECOND_DEFINITION_ID = '00000000-0000-4000-8000-000000000302';
let serverId: string;
let modals: ReturnType<typeof useModal>['state']['modals'] = [];
function ObserveModals() { modals = useModal().state.modals; return null; }
function visibleModals() { return modals.filter(modal => 'visible' in modal && modal.visible === true); }
/** Schedule opens When it runs, the page's trigger card (owner 2026-11-15), never a dialog. */
function whenItRunsOpen(screen: Awaited<ReturnType<typeof renderScreen>>): boolean | undefined {
    return screen.findByTestId('workflow-editor-when') === null ? undefined : screen.findByTestId('workflow-editor-when-body') !== null;
}

function expectNoWorkflowWrites(): void {
    // Account storage reads use POST too. Capture may read its accepted Run,
    // but no Artifact/Run mutation or execution is allowed before Save.
    expect(home.requests.filter(request => {
        if (request.input === null || !(request.path.startsWith('/v1/artifacts') || request.path.startsWith('/v3/automations'))) return false;
        const input = request.input;
        const runRead = request.path === '/v3/automations/runs/workflow-storage' && typeof input === 'object'
            && input !== null && 'operation' in input && ['get', 'invocations.list', 'run-key.census', 'summaries'].includes(String(input.operation));
        const triggerRead = request.path.split('?')[0] === '/v3/automations/query';
        const definitionRead = request.path === '/v1/artifacts/read';
        return !runRead && !triggerRead && !definitionRead;
    }).map(({ path, input }) => ({ path, input }))).toEqual([]);
    expect(machineRpc.mock.calls.filter(([request]) => request.method === getActionSpec('workflow.run.start').bindings?.rpcMethod)).toEqual([]);
}

/** A saved revision the canonical validator accepts, with one declared input. */
function savedDefinition(): WorkflowDefinitionGetResultV1 {
    return {
        definitionId: DEFINITION_ID,
        access: 'owner',
        revision: { headerVersion: 1, bodyVersion: 2 },
        metadata: { title: 'Release check' },
        definition: createWorkflowDefinitionFixture({
            inputs: [{ name: 'topic', valueType: 'string', required: true }],
            defaults: {
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            },
            blocks: [{
                kind: 'step',
                id: 'review',
                document: { text: 'Review the release', references: [], attachments: [] },
                input: [],
                result: { kind: 'text' },
            }],
        }),
    };
}

function pushSpy(): ReturnType<typeof vi.fn> {
    const spy = routerMock.value?.spies.push;
    if (!spy) throw new Error('Expected the router mock to expose its push spy');
    return spy;
}

function EditorPaneWrapper({ children }: React.PropsWithChildren) {
    return <AppPaneProvider><ModalProvider><ObserveModals />{children}</ModalProvider></AppPaneProvider>;
}

beforeEach(async () => {
    previousAppliedSnapshot = getAppliedActiveServerSnapshot();
    previousRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();
    await home.reset();
    serverId = await home.addHome({ name: 'Editor entries', serverUrl: 'https://editor-entries.test', accountId: 'account-a' });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    restoreWebGlobals = withPopoverWebGlobals();
    // Account lifetime is internal owner state, not a mockable boundary. In
    // particular, manufacturing a fresh lifetime per snapshot loops React's
    // external-store subscription before any entry-intent assertion can run.
    storage.setState({ profileScope: { serverId, accountId: 'account-a' },
        settingsScope: { serverId, accountId: 'account-a' }, isDataReady: true, isSessionDraftsReady: true,
        settings: settingsDefaults,
        authoringMemory: { ...authoringMemoryDefaults, recentMachinePaths: [{ machineId: 'machine-1', path: '/repo/project' }] },
        machines: { 'machine-1': createMachineFixture({ id: 'machine-1' }) }, machineListByServerId: {} });
    modals = [];
    machineRpc.mockClear();
    home.answer(serverId, '/v3/automations', { body: { automations: [], nextCursor: null } });
    const saved = savedDefinition();
    await createWorkflowDefinition({ definitionId: saved.definitionId, definition: saved.definition, metadata: saved.metadata });
    home.requests.splice(0);
    routerMock.value?.spies.push.mockClear();
});

afterEach(async () => {
    await standardCleanup();
    await home.reset();
    publishAppliedActiveServerSnapshot(previousAppliedSnapshot, previousRuntimeAvailable);
    restoreWebGlobals?.();
});

it.each([false, true])('reads the inserted Deployment health backup schedule after saving and reopening (collision: %s)', async collision => {
    const { materializeWorkflowStarterExample, WORKFLOW_STARTER_EXAMPLES_V1 } =
        await import('@happier-dev/protocol/workflows/builtins/examples');
    const { PROJECT_READINESS_HEALTH_CHECKS_OBSERVED_REASON_V1 } = await import('@happier-dev/protocol/projects/readinessV1');
    const { resolveWorkflowValueReference } = await import('../../../../../cli/src/daemon/workflows/input');
    const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const { buildWorkflowDefinitionCandidate, buildWorkflowEditorDraftFromDefinition } =
        await import('@/sync/domains/workflows/workflowAuthoring');
    const { createWorkflowEditorDraft, insertWorkflowStarterExample } = await import('@/sync/domains/workflows/workflowEditorDraft');

    const starter = WORKFLOW_STARTER_EXAMPLES_V1.find(example => example.key === 'check-first-deployment-health')!;
    const selected = materializeWorkflowStarterExample(starter);
    const originalSchedule = starter.definition.blocks.find(block => block.kind === 'loop')?.body[0];
    if (selected.status !== 'ready' || originalSchedule?.kind !== 'action') throw new Error('Expected the Deployment health recipe');
    const draft = createWorkflowEditorDraft({ draftId: SECOND_DEFINITION_ID, name: 'Deployment health',
        defaults: savedDefinition().definition.defaults,
        blocks: collision ? [{ ...originalSchedule, input: { automationId: { kind: 'literal', value: 'old-backup' } } }] : [] });
    const insertion = insertWorkflowStarterExample(draft, selected.example);
    await createWorkflowDefinition({ definitionId: draft.draftId, metadata: { title: draft.name },
        definition: buildWorkflowDefinitionCandidate(insertion.draft) });

    const saved = await getWorkflowDefinition({ definitionId: draft.draftId });
    const reopened = buildWorkflowEditorDraftFromDefinition({ draftId: saved.definitionId, name: saved.metadata.title,
        definition: saved.definition });
    const inserted = reopened.blocks.filter(block => insertion.rootIds.includes(block.id));
    const readiness = inserted.find(block => block.kind === 'action');
    const schedules = inserted.find(block => block.kind === 'loop');
    const schedule = schedules?.body.find(block => block.kind === 'action');
    const decision = inserted.find(block => block.kind === 'code');
    if (!readiness || !schedules || !schedule || !decision) throw new Error('Expected the saved Deployment health blocks');
    expect(schedule.id === originalSchedule.id).toBe(!collision);

    // Give the selected Backup Automation a missed occurrence while the old one is healthy.
    const selectedBackup = 'selected-backup';
    const occurrence = { triggerId: 'selected-schedule', dueAt: 1_800_000_000_000, lastRunAt: null };
    const selectedResult = { sets: [{ automationId: selectedBackup, health: 'available', missedSchedules: [occurrence] }] };
    const resolveInput = (reference: typeof decision.input[number]) => resolveWorkflowValueReference(reference, {
        inputs: { backupAutomationIds: [selectedBackup] },
        resolveResult: async ({ blockId }): Promise<WorkflowJsonValue> => {
            if (blockId === readiness.id) return { facts: [{ kind: 'health', status: 'ready',
                reason: PROJECT_READINESS_HEALTH_CHECKS_OBSERVED_REASON_V1 }, { kind: 'backups', status: 'ready' }] };
            if (blockId === schedules.id) return [{ index: 0, status: 'completed', results: { [schedule.id]: selectedResult } }];
            if (collision && blockId === originalSchedule.id) return { sets: [{ automationId: 'old-backup', health: 'available', missedSchedules: [] }] };
            throw new Error('Unexpected starter result producer: ' + blockId);
        },
        resolveWorkspace: async () => { throw new Error('Unexpected Workspace binding'); },
    });
    const input = await Promise.all(decision.input.map(resolveInput));
    const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as new (
        ...args: string[]
    ) => (input: unknown, steps: Record<string, unknown>, trigger: unknown) => Promise<Record<string, unknown>>;
    const run = new AsyncFunction('input', 'steps', 'trigger', '"use strict";\n' + decision.code);
    await expect(run(input, {}, null)).resolves.toMatchObject({
        outcome: 'continue',
        findings: JSON.stringify([{ kind: 'backups', reason: 'backup_schedule_missed', automationId: selectedBackup, ...occurrence }]),
    });
});

it.each([
    ['has no size of its own', DEFINITION_ID, 'workflowSuites.sizes.addNoSize'],
    ['can no longer be read', SECOND_DEFINITION_ID, 'workflowSuites.sizes.unreadable'],
])('says why Undo leaves out a removed test that %s, once the suite runs at chosen sizes', async (_case, workflowRef, sentence) => {
    const { createWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowEditorDraft');
    const { setWorkflowSuiteBrowserSizes } = await import('@/sync/domains/workflows/workflowSuiteDraft');
    const { removeSuiteTest } = await import('@/sync/domains/workflows/workflowSuiteStartingState');
    const { storeWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { readPresentationNotice, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
    const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
    const test = (id: string, name: string, ref: string) => ({ kind: 'workflow' as const, id, name, workflowRef: ref, input: {} });
    const draft = { ...createWorkflowEditorDraft({ draftId: 'nightly', name: 'Nightly', blocks: [test('checkout', 'Checkout', 'builtin:keep-going'), test('old', 'Old refund', workflowRef)] }), purpose: 'suite' as const };
    const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new',
        definitionDraftSeedId: storeWorkflowDefinitionDraftSeed({ name: 'Nightly', draft }, captureActiveServerAccountScopeLifetime()!) }} />, { wrapper: EditorPaneWrapper });
    const body = () => screen.findByType(WorkflowEditorBody).props;
    try {
        const removed = removeSuiteTest(body().draftStore.get(), 'old');
        await act(async () => {
            body().onChange(removed.draft, 'Remove', undefined, { kind: 'removed', blockId: 'old', label: 'Old refund' });
            body().onBlockRemoved!(removed.removal!);
        });
        const sized = setWorkflowSuiteBrowserSizes(body().draftStore.get(), [{ name: 'Phone', width: 412, height: 839 }],
            { 'builtin:keep-going': [{ name: 'browser_size', valueType: 'json', required: false, default: { kind: 'preset', presetId: 'laptop' } }] });
        await act(async () => { body().onChange(sized.draft); });
        const before = body().draftStore.get();
        await act(async () => { readPresentationNotice()!.undo!.run(); });
        await waitForHomeGovernance(() => expect(modals).toEqual([expect.objectContaining({ type: 'alert', title: 'Old refund', message: sentence })]));
        expect(body().draftStore.get()).toBe(before);
    } finally {
        const notice = readPresentationNotice();
        if (notice?.key.startsWith('workflow-draft-removal:')) retirePresentationNotice(notice.key);
    }
});

it('expands a sentence with no verb into the editable empty draft', async () => {
    const { useWorkflowSentenceDraft } = await import('../authoring/useWorkflowSentenceDraft');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the sentence Account');
    const sentence = await renderHook(() => useWorkflowSentenceDraft({ name: 'An unfinished automation' }, lifetime));
    const entry = sentence.getCurrent().openInEditor();
    if (!entry) throw new Error('Expected the ordinary editor entry');
    await sentence.unmount();
    const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new',
        definitionDraftSeedId: entry.params.definitionDraftSeedId }} />, { wrapper: EditorPaneWrapper });
    expect(screen.findByType(WorkflowEditorBody).props.draftStore.get()).toMatchObject({ name: 'An unfinished automation', blocks: [] });
    expect(screen.findByTestId('workflow-editor-sentence')).not.toBeNull();
    expectNoWorkflowWrites();
});

it('saves and reopens a Quick Code draft with two inputs made required in the editor', async () => {
    const { View } = await import('react-native');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { createWorkflowAutomationHttpBoundary } = await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
    const { WorkflowSentenceBuilder } = await import('../sentence/WorkflowSentenceBuilder');
    const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
    storage.setState({ authoringMemory: authoringMemoryDefaults, machines: {} });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the Quick automation Account');
    const automation = createWorkflowAutomationHttpBoundary();
    for (const route of ['POST /v3/automations', 'POST /v3/automations/query', 'GET /v3/automations']) {
        home.answer(serverId, route, { select: async (_input, request) => {
            const response = await automation.handle(new URL(request.url), request.init);
            if (!response) throw new Error('Expected an Automation HTTP request');
            return { status: response.status, body: await response.json() };
        } });
    }
    const builder = await renderScreen(<WorkflowSentenceBuilder anchorRef={React.createRef<React.ComponentRef<typeof View>>()}
        accountLifetime={lifetime} onRequestClose={() => {}} intent={{ name: 'New workflow' }} />, {
        wrapper: EditorPaneWrapper,
        createNodeMock: () => ({
            addEventListener() {}, removeEventListener() {},
            measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(40, 100, 160, 40),
        }),
    });
    await builder.pressByTestIdAsync('workflow-builder-sentence-add-step');
    const code = await vi.waitFor(() => {
        const row = builder.findAll(node => typeof node.props.testID === 'string'
            && node.props.testID.endsWith(':option:workflow-builder-sentence-add-step-menu-code')
            && typeof node.props.onPress === 'function').at(-1);
        if (!row) throw new Error('Expected the Code option');
        return row;
    });
    await builder.pressByTestIdAsync(code.props.testID);
    await builder.pressByTestIdAsync('workflow-builder-open-editor');
    const route = pushSpy().mock.lastCall?.[0];
    expect(route?.params).toMatchObject({ id: 'new', definitionDraftSeedId: expect.any(String) });
    await builder.unmount();

    const editor = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new',
        definitionDraftSeedId: route.params.definitionDraftSeedId }} />, { wrapper: EditorPaneWrapper });
    const menu = editor.findAll(node => node.props.testID === 'workflow-editor-menu' && Array.isArray(node.props.actions))[0]!;
    const settings = (menu.props.actions as ReadonlyArray<{ id: string; onSelect: () => void }>)
        .find(action => action.id === 'workflow-settings')!;
    await act(async () => { settings.onSelect(); });
    const prefix = 'workflow-editor-settings-drawer';
    for (const [index, name] of ['topic', 'audience'].entries()) {
        await editor.pressByTestIdAsync(`${prefix}-inputs-add`);
        const input = editor.findAll(node => node.props.testID === `${prefix}-input-${index}-name`
            && typeof node.props.onChangeText === 'function').at(-1)!;
        await act(async () => { input.props.onChangeText(name); });
        const required = editor.findAll(node => node.props.testID === `${prefix}-input-${index}-required`
            && typeof node.props.onValueChange === 'function').at(-1)!;
        await act(async () => { required.props.onValueChange(true); });
    }
    expectNoWorkflowWrites();
    await editor.pressByTestIdAsync('workflow-editor-save');
    await waitForHomeGovernance(() => {
        const status = editor.findByType(WorkflowEditorBody).props.saveStatus;
        expect(status.kind, JSON.stringify(status)).toBe('saved');
    });
    const creates = home.requests.filter(request => request.method === 'POST' && request.path === '/v1/artifacts');
    expect(creates).toHaveLength(1);
    const { id } = creates[0]!.input as { id: string };
    expect(id).not.toBe(DEFINITION_ID);
    await editor.unmount();

    const reopened = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: id }} />, {
        wrapper: EditorPaneWrapper,
    });
    await waitForHomeGovernance(() => {
        const saved = reopened.findByType(WorkflowEditorBody).props.draftStore.get();
        expect(saved.inputs).toEqual([
            { name: 'topic', valueType: 'string', required: true },
            { name: 'audience', valueType: 'string', required: true },
        ]);
        expect(saved.blocks).toMatchObject([{ kind: 'code' }]);
    });
    await reopened.unmount();
});

it('saves an observed Folder draft with its exact disabled trigger after undoing staged activation', async () => {
    const { AUTHORING_MEMORY_ROUTE_V1, AuthoringMemoryMutationRequestV1Schema, buildWorkflowProjectMemoryKeyV1 } =
        await import('@happier-dev/protocol/account/authoringMemory');
    const { AutomationTriggerEventDeclarationsRequestSchema, AutomationTriggerEventDeclarationsResponseSchema } =
        await import('@happier-dev/protocol/automations/automationApiV3');
    const { getWorkflowStarterExamplesV1 } = await import('@happier-dev/protocol/workflows/builtins/examples');
    const { createWorkflowAutomationHttpBoundary } = await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { prepareWorkflowSentenceEditorEntry } = await import('../authoring/workflowSentenceAuthoring');
    const { listWorkflowDefinitions, getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const { listWorkflowTriggerSets } = await import('@/sync/domains/workflows/workflowTriggerActions');
    const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
    const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'summarize-arrived-file');
    // Saving remembers the Project for the signed-in Account, so this case signs in as the app does at start.
    const { profileScope, settingsScope, settings, authoringMemory } = storage.getState();
    const connection = await restoreServerAccountForTest({ serverUrl: getActiveServerSnapshot().serverUrl, accountId: 'account-a',
        credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) }, request: home.request });
    onTestFinished(() => connection.dispose());
    storage.setState({ profileScope, settingsScope, settings, authoringMemory, isDataReady: true, isSessionDraftsReady: true });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!starter?.eventSeed || !lifetime) throw new Error('Expected the Folder starter and its Account');
    const { eventRef } = starter.eventSeed;
    const automation = createWorkflowAutomationHttpBoundary();
    for (const route of ['POST /v3/automations', 'POST /v3/automations/query', 'GET /v3/automations']) {
        home.answer(serverId, route, { select: async (input, request) => {
            const declarationRequest = AutomationTriggerEventDeclarationsRequestSchema.safeParse(input);
            if (route === 'POST /v3/automations/query' && declarationRequest.success) {
                expect(declarationRequest.data.triggerEventDeclarations).toMatchObject([{ eventRef }]);
                return { body: AutomationTriggerEventDeclarationsResponseSchema.parse({ triggerEvents: [{
                    event: eventRef, payloadSchema: { type: 'object', properties: {
                        relativePath: { type: 'string' }, sizeBytes: { type: 'integer', minimum: 0 },
                    }, required: ['relativePath', 'sizeBytes'], additionalProperties: false },
                }] }) };
            }
            const response = await automation.handle(new URL(request.url), request.init);
            if (!response) throw new Error('Expected an Automation HTTP request');
            return { status: response.status, body: await response.json() };
        } });
    }
    const project = { machineId: 'machine-1', directory: '/repo/project' };
    const { useMachinePresenceSummary } = await import('@/sync/domains/machines/reachability/useMachinePresenceSummary');
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    await publishMachineInventoryForTest(lifetime.scope, [createMachineFixture({ id: project.machineId, active: false })]);
    const presence = await renderHook(() => useMachinePresenceSummary(lifetime.scope.serverId, project.machineId, lifetime));
    expect(presence.getCurrent()).toMatchObject({ reachability: 'unreachable', presenceOnline: false });
    await presence.unmount();
    const observer = { pluginId: eventRef.pluginId, machineId: project.machineId, materializationId: 'machine-services-installation' };
    const trigger = { kind: 'pluginEvent', enabled: false, eventRef, sourceInstanceId: 'selected-inbox', sourceContractVersion: 1,
        displayLabel: project.directory, sourceConfig: { v: 1, machineId: project.machineId, directoryPath: project.directory },
        maximumObservationAgeMs: null, filter: null, observationTransport: {
            kind: 'checkpointedPull', watcherMaterializationRef: observer,
        } } as const;
    const name = 'Observed Folder draft';
    const entry = prepareWorkflowSentenceEditorEntry({ definition: starter.definition, name, project, trigger }, lifetime);
    if (!entry) throw new Error('Expected to open the ordinary Folder draft editor');
    const screen = await renderScreen(<WorkflowEditorHostScreen accountLifetime={lifetime} source={{ kind: 'new',
        definitionDraftSeedId: entry.params.definitionDraftSeedId }} />, { wrapper: EditorPaneWrapper });
    expectNoWorkflowWrites();
    expect(screen.findAll(node => typeof node.props.testID === 'string'
        && node.props.testID.endsWith('-open-history'))).toHaveLength(0);
    const sourceDetails = screen.findAll(node => typeof node.props.testID === 'string'
        && node.props.testID.startsWith('workflow-editor-sentence-trigger:new:') && node.props.testID.endsWith('-detail'))[0]?.props.testID;
    expect(sourceDetails).toBeTypeOf('string');
    await screen.pressByTestIdAsync(sourceDetails);
    const triggerToggle = sourceDetails.replace('-sentence-trigger:', '-trigger:').replace(/-detail$/, '-toggle');
    const toggle = () => {
        const control = screen.findAll(node => node.props.testID === triggerToggle && typeof node.props.onValueChange === 'function')[0];
        if (!control) throw new Error('Expected the observed trigger toggle');
        return control;
    };
    expect(toggle().props.value).toBe(false);
    await act(async () => { toggle().props.onValueChange(true); });
    expect(toggle().props.value, 'Folder switch stages activation before Save').toBe(true);
    expectNoWorkflowWrites();
    await act(async () => { toggle().props.onValueChange(false); });
    expect(toggle().props.value).toBe(false);
    // The new artifact id addresses its own placement memory. Accept only that row at the Home boundary.
    const readyMemoryRow = home.subscribe(() => {
        const artifact = home.requests.at(-1);
        if (artifact?.method !== 'POST' || artifact.path !== '/v1/artifacts') return;
        const input = artifact.input;
        if (!input || typeof input !== 'object' || !('id' in input) || typeof input.id !== 'string') return;
        const path = `${AUTHORING_MEMORY_ROUTE_V1}/${encodeURIComponent(buildWorkflowProjectMemoryKeyV1(input.id))}`;
        home.answer(serverId, `GET ${path}`, { body: { status: 'absent' } });
        home.answer(serverId, `POST ${path}`, { select: input => {
            expect(AuthoringMemoryMutationRequestV1Schema.parse(input)).toMatchObject({
                expectedRevision: 'absent', content: { t: 'plain', v: project },
            });
            return { body: { status: 'updated', revision: 1, cursor: 1 } };
        } });
    });
    try {
        await screen.pressByTestIdAsync('workflow-editor-save');
        await waitForHomeGovernance(() => {
            const status = screen.findByType(WorkflowEditorBody).props.saveStatus;
            expect(status.kind, JSON.stringify(status)).toBe('saved');
        });
    } finally {
        readyMemoryRow();
    }
    expect(visibleModals().map(({ type }) => type)).toEqual([]);
    expect(home.requests.filter(request => request.method === 'POST' && request.path === '/v1/artifacts')).toHaveLength(1);
    const saved = (await listWorkflowDefinitions()).definitions.find(row => row.metadata?.title === name);
    if (!saved) throw new Error('Expected the saved Folder draft');
    expect(await getWorkflowDefinition({ definitionId: saved.definitionId })).toMatchObject({ definition: starter.definition });
    const sets = await listWorkflowTriggerSets({ workflow: saved.definitionId });
    expect(sets).toMatchObject([{ triggers: [{ kind: 'pluginEvent', enabled: false, eventRef,
        observation: { kind: 'checkpointedPull', watcher: observer } }] }]);
    expect(automation.creates).toHaveLength(1);
    expect(automation.reconciles).toHaveLength(0);
    const savedSet = sets[0]!;
    const savedTrigger = savedSet.triggers[0]!;
    const historyId = `workflow-editor-sentence-trigger:saved:${savedTrigger.id}-open-history`;
    const history = screen.findAll(node => node.props.testID === historyId && node.props.href !== undefined)[0];
    expect(history, 'the saved Event has a direct Trigger History link in Sentence view').toBeDefined();
    expect(history?.props.href).toEqual({ pathname: '/workflows', params: {
        serverId: lifetime.scope.serverId, trigger: savedSet.automationId, triggerId: savedTrigger.id, view: 'history',
    } });
    await screen.unmount();
});

it('saves a Folder Watch switch and a new folder on the press of Save, without another question', async () => {
    const { AutomationDefinitionDetailSchema, AutomationTriggerEventDeclarationsRequestSchema,
        AutomationTriggerEventDeclarationsResponseSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
    const { createWorkflowAutomationHttpBoundary, createWorkflowAutomationDetailFixture,
        createWorkflowAutomationTriggerDetailFixture } = await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
    const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const { AUTHORING_MEMORY_ROUTE_V1, AuthoringMemoryListResponseV1Schema, buildWorkflowProjectMemoryKeyV1 } =
        await import('@happier-dev/protocol/account/authoringMemory');
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the Folder editor Account');
    const project = { machineId: 'machine-1', directory: '/repo/project' };
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const machine = createMachineFixture({ id: project.machineId, accessClass: 'full', active: true, activeAt: Date.now() });
    home.answer(serverId, `GET /v1/machines/${machine.id}`, { body: {
        machine: createPlainMachineRowFixture({ id: machine.id, accountId: lifetime.scope.accountId, machine }),
    } });
    const { access } = createPlainMachineRowFixture({ id: machine.id, accountId: lifetime.scope.accountId, machine });
    home.answer(serverId, `GET /v1/machines/${machine.id}/access`, { body: MachineAccessGrantsListResponseV1Schema.parse({
        machineId: machine.id, custodian: access.custodian, access,
        canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
    }) });
    await publishMachineInventoryForTest(lifetime.scope, [machine]);
    const automationId = '00000000-0000-4000-8000-000000000311';
    const triggerId = AutomationTriggerIdSchema.parse('00000000-0000-4000-8000-000000000312');
    const eventRef = { pluginId: 'happier.machine.services', localId: 'folder-file-arrived' };
    const trigger = { kind: 'pluginEvent', enabled: false, eventRef,
        sourceInstanceId: 'selected-inbox', sourceContractVersion: 1,
        displayLabel: '/files/inbox', sourceConfig: { v: 1, machineId: project.machineId, directoryPath: '/files/inbox' },
        maximumObservationAgeMs: null, filter: null, observationTransport: {
            kind: 'checkpointedPull', watcherMaterializationRef: {
                pluginId: eventRef.pluginId, machineId: project.machineId, materializationId: 'machine-services-installation',
            },
        } } as const;
    const automation = createWorkflowAutomationHttpBoundary();
    const initial = createWorkflowAutomationDetailFixture({ id: automationId, revision: 1, workflowDefinitionId: DEFINITION_ID });
    if (initial.executionRecipe?.v !== 2 || initial.executionRecipe.workflow.t !== 'plain') throw new Error('Expected a plain Workflow fixture');
    const retained = AutomationDefinitionDetailSchema.parse({ ...initial,
        executionRecipe: { ...initial.executionRecipe, workflow: { t: 'plain', v: {
            ...AutomationStoredWorkflowDefinitionV2Schema.parse(initial.executionRecipe.workflow.v), workspace: { directory: project.directory }, inputs: { topic: 'folder' },
        } } },
        triggers: [createWorkflowAutomationTriggerDetailFixture(automationId, { triggerId, trigger })],
    });
    automation.rows.set(automationId, retained);
    // Seed only the persistent HTTP boundary; admission, codecs, editor and approval remain real.
    for (const route of ['POST /v3/automations/query', 'GET /v3/automations',
        `GET /v3/automations/${automationId}`, `PUT /v3/automations/${automationId}`]) {
        home.answer(serverId, route, { select: async (input, request) => {
            const declaration = AutomationTriggerEventDeclarationsRequestSchema.safeParse(input);
            if (route === 'POST /v3/automations/query' && declaration.success) return { body:
                AutomationTriggerEventDeclarationsResponseSchema.parse({ triggerEvents: [{ event: eventRef,
                    payloadSchema: { type: 'object', properties: { relativePath: { type: 'string' } },
                        required: ['relativePath'], additionalProperties: false } }] }) };
            const response = await automation.handle(new URL(request.url), request.init);
            if (!response) throw new Error('Expected an Automation HTTP request');
            return { status: response.status, body: await response.json() };
        } });
    }
    // The existing saved placement is unchanged by this trigger-only Save.
    const memoryRow = { key: buildWorkflowProjectMemoryKeyV1(DEFINITION_ID), revision: 1,
        content: { t: 'plain', v: project } } as const;
    home.answer(serverId, `GET ${AUTHORING_MEMORY_ROUTE_V1}`, {
        body: AuthoringMemoryListResponseV1Schema.parse({ rows: [memoryRow] }),
    });
    home.answer(serverId, `GET ${AUTHORING_MEMORY_ROUTE_V1}/${encodeURIComponent(memoryRow.key)}`, {
        body: { status: 'present', revision: memoryRow.revision, content: memoryRow.content },
    });
    storage.getState().applyAuthoringMemory({ workflowProjectTargetsByDefinitionId: { [DEFINITION_ID]: project } });
    const screen = await renderScreen(<WorkflowEditorHostScreen accountLifetime={lifetime}
        source={{ kind: 'saved', definitionId: DEFINITION_ID }} />, { wrapper: EditorPaneWrapper });
    await waitForHomeGovernance(() => expect(screen.findByType(WorkflowEditorBody).props.draftStore.get().name).toBe('Release check'));
    await act(async () => { screen.findByType(WorkflowEditorBody).props.onChangeView('sentence'); });
    const detailId = `workflow-editor-sentence-trigger:saved:${triggerId}-detail`;
    await waitForHomeGovernance(() => expect(screen.findByTestId(detailId)).not.toBeNull());
    await screen.pressByTestIdAsync(detailId);
    const toggleId = `workflow-editor-trigger:saved:${triggerId}-toggle`;
    const unsavedId = `workflow-editor-trigger:saved:${triggerId}-unsaved`;
    const { t } = await import('@/text');
    const toggle = () => {
        const node = screen.findAll(node => node.props.testID === toggleId && typeof node.props.onValueChange === 'function')[0];
        if (!node) throw new Error('Expected the saved Folder switch');
        return node;
    };
    const expectStagedActivation = () => {
        // The text is adjacent to the real switch, not just the global Save status.
        expect(toggle().parent?.findAll(node => node.props.testID === unsavedId
            && node.props.children === t('workflows.page.saveStatus.unsaved')).length ?? 0).toBeGreaterThan(0);
    };
    const before = await getWorkflowDefinition({ definitionId: DEFINITION_ID });
    home.requests.splice(0);
    expect(toggle().props.value).toBe(false);
    expect(screen.findByTestId(unsavedId)).toBeNull();
    await act(async () => { toggle().props.onValueChange(true); });
    expect(toggle().props.value, 'Folder switch stages activation before Save').toBe(true);
    expectStagedActivation();
    expect(visibleModals()).toEqual([]);
    expect(home.requests.filter(request => request.method !== 'GET'
        && request.path.startsWith(AUTHORING_MEMORY_ROUTE_V1))).toEqual([]);
    expectNoWorkflowWrites();
    await screen.pressByTestIdAsync('workflow-editor-save');
    await waitForHomeGovernance(() => expect(automation.reconciles.length + visibleModals().length).toBeGreaterThan(0));
    expect(visibleModals()).toEqual([]);
    await waitForHomeGovernance(() => expect(screen.findByType(WorkflowEditorBody).props.savePending).toBe(false));
    const status = screen.findByType(WorkflowEditorBody).props.saveStatus;
    expect(status.kind, JSON.stringify({ status, requests: home.requests.map(({ method, path }) => ({ method, path })) }))
        .toBe('saved');
    expect(visibleModals()).toEqual([]);
    expect(home.requests.filter(request => request.method !== 'GET'
        && request.path.startsWith(AUTHORING_MEMORY_ROUTE_V1))).toEqual([]);
    expect(automation.creates).toHaveLength(0);
    expect(automation.patches).toHaveLength(0);
    expect(automation.reconciles).toHaveLength(1);
    expect(automation.rows.get(automationId)?.triggers).toMatchObject([{ id: triggerId, enabled: true, eventRef }]);
    expect(automation.reconciles[0]?.input.triggers).toMatchObject([{ triggerId, enabled: true }]);
    expect(screen.findByType(WorkflowEditorBody).props.saveStatus.kind).toBe('saved');
    expect(screen.findByTestId(unsavedId)).toBeNull();

    const { updateWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
    const { readAccountStoredPluginEventTriggerV1 } = await import('@happier-dev/protocol/actions/executor/workflowTriggerAccountHost');
    const identity = { automationId, triggerId };
    const unattended = { surface: 'ui', interactivePresentation: 'unavailable' } as const;
    const armed = automation.rows.get(automationId)!;
    const { enabled: _enabled, ...definition } = trigger;
    const filterOnly = { ...identity, expectedRevision: armed.templateVersion, patch: { trigger: {
        ...definition, filter: { v: 1, all: [{ field: '/relativePath', op: 'eq', value: 'ready.md' }] },
    } } } satisfies Parameters<typeof updateWorkflowTrigger>[0];
    const filtered = await updateWorkflowTrigger(filterOnly, { accountLifetime: lifetime, context: unattended });
    expect(visibleModals()).toEqual([]);
    expect(automation.reconciles).toHaveLength(2);
    const move = { ...identity, expectedRevision: filtered.set.revision, patch: { trigger: {
        ...filterOnly.patch.trigger, sourceConfig: { ...trigger.sourceConfig, directoryPath: '/files/next' }, displayLabel: '/files/next',
    } } };
    const moved = await updateWorkflowTrigger(move, { accountLifetime: lifetime });
    expect(moved.set.triggers).toMatchObject([{ id: triggerId, enabled: true }]);
    expect(visibleModals()).toEqual([]);
    expect(automation.reconciles).toHaveLength(3);
    const stored = readAccountStoredPluginEventTriggerV1(automation.rows.get(automationId)!, triggerId, {
        kind: 'available', witness: { mode: 'plain', version: 0, contentKeyFingerprint: null },
    });
    expect(stored.definition).toMatchObject({ sourceConfig: move.patch.trigger.sourceConfig, filter: filterOnly.patch.trigger.filter });
    expect(await getWorkflowDefinition({ definitionId: DEFINITION_ID })).toEqual(before);
    await screen.unmount();
});

it('expands a sentence keeping every complete trigger and an unfinished When', async () => {
    const { useWorkflowSentenceDraft } = await import('../authoring/useWorkflowSentenceDraft');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { editWorkflowTriggerDraft } = await import('../triggers/workflowTriggerDraft');
    const { WorkflowTriggerSection } = await import('../triggers/WorkflowTriggerSection');
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the sentence Account');
    const first = { kind: 'schedule', enabled: true,
        schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } } as const;
    const second = { kind: 'action', phase: 'after', actionIds: ['scm.commit.create'], enabled: true } satisfies
        Extract<Parameters<typeof editWorkflowTriggerDraft>[1], { kind: 'add' }>['trigger'];
    const sentence = await renderHook(() => useWorkflowSentenceDraft({ name: 'Several starts',
        definition: savedDefinition().definition, trigger: first }, lifetime));
    await act(async () => {
        sentence.getCurrent().triggers.setDraft(editWorkflowTriggerDraft(sentence.getCurrent().triggers.draft,
            { kind: 'add', clientId: 'second', trigger: second }));
        sentence.getCurrent().triggers.updateIncomplete(current => ({ ...current, pending: [{ clientId: 'unfinished',
            when: { kind: 'action', phase: 'before', actionIds: [], mode: 'wait' } }] }));
    });
    const pending = sentence.getCurrent().triggers.incomplete;
    const entry = sentence.getCurrent().openInEditor();
    if (!entry) throw new Error('Expected the ordinary editor entry');
    await sentence.unmount();
    const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new',
        definitionDraftSeedId: entry.params.definitionDraftSeedId }} />, { wrapper: EditorPaneWrapper });
    const section = screen.findAllByType(WorkflowTriggerSection).find(node => node.props.presentation === 'sentence');
    if (!section) throw new Error('Expected the sentence When clause');
    expect.soft(section.props.draft.adds.map((row: { trigger: unknown }) => row.trigger)).toEqual([first, second]);
    expect.soft(section.props.incomplete.state).toEqual(pending);
    expect(screen.findAllHostsByTestId('workflow-editor-sentence-trigger:new:unfinished')).toHaveLength(1);
    expectNoWorkflowWrites();
});

// 5.2: a step reads a trigger's values only once that trigger is set up, and both empty lists say so.
it.each([
    { state: 'not set up', input: 'workflows.condition.setUpTriggerForValues', values: 'workflows.condition.setUpTriggerForValues' },
    { state: 'set up and gives no values', input: 'workflows.run.stepIo.triggerNoPayload', values: 'common.noMatches' },
    { state: 'absent', input: 'workflows.run.stepIo.noValues', values: 'common.noMatches' },
] as const)('explains a step\'s missing values when its trigger is $state', async ({ state, input, values }) => {
    const { prepareWorkflowSentenceEditorEntry } = await import('../authoring/workflowSentenceAuthoring');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { WorkflowBlockListEditor } = await import('../editor/WorkflowBlockListEditor');
    const { WORKFLOW_CONDITION_UNSET } = await import('../presentation/workflowConditionRules');
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the sentence Account');
    const eventRef = { pluginId: 'acme.reviews', localId: 'review-requested' };
    const entry = prepareWorkflowSentenceEditorEntry({ name: 'Review a pull request', project: { machineId: 'machine-1', directory: '/repo/project' },
        definition: createWorkflowDefinitionFixture({ inputs: [], blocks: [{ kind: 'step', id: 'review', onlyWhen: WORKFLOW_CONDITION_UNSET,
            document: { text: 'Review it', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] }),
        ...(state === 'not set up' ? { eventSeed: { eventRef, setupInput: {} } } : {}),
        ...(state === 'set up and gives no values' ? { payloadSchema: null, trigger: { kind: 'pluginEvent' as const, enabled: true, eventRef,
            sourceInstanceId: 'repository', sourceContractVersion: 1, sourceConfig: {}, displayLabel: 'A review is requested', filter: null,
            maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull' as const,
                watcherMaterializationRef: { pluginId: eventRef.pluginId, machineId: 'machine-1', materializationId: 'reviews-1' } } } } : {}),
    }, lifetime);
    if (!entry) throw new Error('Expected the ordinary editor entry');
    const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new',
        definitionDraftSeedId: entry.params.definitionDraftSeedId }} />, { wrapper: EditorPaneWrapper });
    const steps = screen.findAllByType(WorkflowBlockListEditor)[0];
    if (!steps) throw new Error('Expected the step the sentence shows');
    await act(async () => steps.props.onCustomize('review', React.createRef()));

    // A condition nobody filled in reads as a choice to make, not as "Yes has a value".
    const condition = screen.findAll(node => node.props.testID === 'workflow-editor-inspector-only-when'
        && typeof node.props.accessibilityLabel === 'string')[0]?.props.accessibilityLabel;
    expect(condition).toContain('workflows.condition.unsetSentence');
    await screen.pressByTestIdAsync('workflow-editor-inspector-only-when');
    await screen.pressByTestIdAsync('workflow-editor-inspector-condition-value-trigger');
    // The menu opens on the frame after the press.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(screen.getTextContent()).toContain(values);
    await screen.pressByTestIdAsync('workflow-editor-inspector-condition-value-trigger');

    await screen.pressByTestIdAsync('workflow-editor-step-io-tabs:input');
    expect(screen.findByTestId('workflow-editor-step-io-input-empty')).not.toBeNull();
    expect(screen.getTextContent()).toContain(input);
    expectNoWorkflowWrites();
});

it.each([false, true])('keeps declared inputs visible when trigger values need setup (%s)', async (needsSetup) => {
    const { prepareWorkflowSentenceEditorEntry } = await import('../authoring/workflowSentenceAuthoring');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { WorkflowBlockListEditor } = await import('../editor/WorkflowBlockListEditor');
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the sentence Account');

    const entry = prepareWorkflowSentenceEditorEntry({ name: 'Review a pull request',
        project: { machineId: 'machine-1', directory: '/repo/project' },
        definition: savedDefinition().definition,
        ...(needsSetup ? { eventSeed: { eventRef: { pluginId: 'acme.reviews', localId: 'review-requested' }, setupInput: {} } } : {}),
    }, lifetime);
    if (!entry) throw new Error('Expected the ordinary editor entry');
    const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new',
        definitionDraftSeedId: entry.params.definitionDraftSeedId }} />, { wrapper: EditorPaneWrapper });
    const steps = screen.findAllByType(WorkflowBlockListEditor)[0];
    if (!steps) throw new Error('Expected the step the sentence shows');
    await act(async () => steps.props.onCustomize('review', React.createRef()));
    await screen.pressByTestIdAsync('workflow-editor-step-io-tabs:input');
    const pane = screen.findByTestId('workflow-editor-step-io-input');
    expect(pane).not.toBeNull();
    const topic = JSON.stringify({ kind: 'input', name: 'topic' });
    expect(screen.findByTestId(`workflow-editor-step-io-input-option-${topic}`)).not.toBeNull();
    const note = pane?.findAll(node => node.props.children === 'workflows.condition.setUpTriggerForValues');
    expect((note?.length ?? 0) > 0).toBe(needsSetup);
    expectNoWorkflowWrites();
});

async function answerCaptureDiscussion(runId?: string, extraAnswer = false, postQuestion?: 'plain' | 'artifact reference') {
    const { DiscussionMessageV1Schema, DiscussionSummaryV1Schema } = await import('@happier-dev/protocol/discussions/models');
    const discussionId = 'capture-discussion';
    const actor = { v: 1 as const, accountId: 'account-a', profile: null };
    home.answer(serverId, `/v1/discussions/${discussionId}`, { body: { discussion: DiscussionSummaryV1Schema.parse({
        id: discussionId, ownerAccountId: 'account-a', encryptionMode: 'plain', anchor: null, access: 'owner', keyReadiness: true,
        dataEncryptionKey: null, creationLocalId: null, titleContent: { t: 'plain', v: { v: 1, title: 'Compare the proposals' } },
        latestMessage: { id: 'answer', localId: null, seq: 2, authorAccountId: 'account-a', accountActor: actor,
            producerV1: { v: 1, kind: 'agent', sessionId: 'answerer' }, createdAt: 2 }, messageSeq: 2, lastReadSeq: 0,
        unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: ['account-a'], archivedAt: null,
        capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: true, sendToSession: true, manageAccess: true, leave: false },
    }) } });
    const messages = [
        { id: 'question', discussionId, seq: 1, localId: null, authorAccountId: 'account-a', accountActor: actor, producerV1: null,
            content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Compare the proposals' }] } }, mentionedAccountIds: [], createdAt: 1 },
        { id: 'answer', discussionId, seq: 2, localId: null, authorAccountId: 'account-a', accountActor: actor,
            producerV1: runId ? { v: 1, kind: 'workflow', runId, invocationRecordId: 'captured-answer', invocationAttempt: '0',
                execution: { kind: 'not_started', blockKind: 'step' }, outcome: 'pass' }
                : { v: 1, kind: 'agent', sessionId: 'answerer' }, replyTarget: { kind: 'message', messageId: 'question' },
            content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Private answer prose' }] } }, mentionedAccountIds: [], createdAt: 2 },
        { id: 'unlinked-human', discussionId, seq: 3, localId: null, authorAccountId: 'account-a', accountActor: actor, producerV1: null,
            content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Separate human note' }] } }, mentionedAccountIds: [], createdAt: 3 },
        ...(extraAnswer ? [{ id: 'other-answer', discussionId, seq: 4, localId: null, authorAccountId: 'account-a', accountActor: actor,
            producerV1: { v: 1, kind: 'agent', sessionId: 'other-answerer' }, replyTarget: { kind: 'message', messageId: 'question' },
            content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Other private answer' }] } }, mentionedAccountIds: [], createdAt: 4 }] : []),
    ];
    let postedQuestion: ReturnType<typeof DiscussionMessageV1Schema.parse> | undefined;
    home.answer(serverId, `/v1/discussions/${discussionId}/messages`, { select: (_input, request) => {
        const query = new URL(request.url).searchParams;
        const messageId = query.get('messageId');
        const frontier = extraAnswer ? 4 : 3;
        const messageSeq = Math.min(frontier, Number(query.get('throughSeq') ?? frontier));
        const thread = postedQuestion ? [postedQuestion, ...messages.slice(1)] : messages;
        return { body: { messages: thread.filter(message => message.seq <= messageSeq
            && (messageId === null || message.id === messageId)), hasMoreOlder: false, messageSeq } };
    } });
    if (postQuestion) {
        const { DiscussionPostRequestV1Schema } = await import('@happier-dev/protocol/discussions/api');
        const { createDiscussionClient } = await import('@/sync/api/discussions/discussionActions');
        const { buildDiscussionContent } = await import('@/components/discussions/discussionComposerDocument');
        const { composerStructuredMentionsFromReferences } = await import('@/components/sessions/composer/composerScopeAdapters');
        const { MENTION_KIND_V1, buildMentionRefForKindV1 } = await import('@happier-dev/protocol/runtime/input/mentionRefV1');
        const { formatInlineReferenceTokenV1 } = await import('@happier-dev/protocol/runtime/input/inlineReferenceTokenV1');
        const question = messages[0]!;
        home.answer(serverId, `POST /v1/discussions/${discussionId}/messages`, { select: input => {
            const request = DiscussionPostRequestV1Schema.parse(input);
            postedQuestion = DiscussionMessageV1Schema.parse({ ...question, content: request.content, localId: request.localId,
                mentionedAccountIds: request.mentionedAccountIds });
            return { body: { message: postedQuestion, messageSeq: 1 } };
        } });
        const prefix = 'Compare the proposals';
        const kind = MENTION_KIND_V1.artifact;
        const label = 'Proposal Doc';
        const ref = buildMentionRefForKindV1(kind, 'proposal-doc');
        const token = formatInlineReferenceTokenV1({ label, ref });
        const withReference = postQuestion === 'artifact reference';
        const text = withReference ? `${prefix} ${token}` : prefix;
        const references = withReference ? [{ kind, ref, token, label, start: prefix.length + 1, end: text.length }] : [];
        const content = buildDiscussionContent(text, composerStructuredMentionsFromReferences({ references, existing: [] }));
        const client = createDiscussionClient({ scope: { serverId, accountId: 'account-a' }, availability: 'available' });
        const posted = await client.post({ discussionId, localId: 'capture-question', content });
        expect(posted).toMatchObject({ kind: 'succeeded', value: { message: { id: 'question', content } } });
        if (withReference) expect(content.parts).toContainEqual({ t: 'reference', reference: { kind, ref, token, label } });
    }
    return discussionId;
}

/** The line under the name that says where a workflow came from, while it leads there. */
const originLink = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
    screen.findAll(node => node.props.accessibilityRole === 'link' && typeof node.props.onPress === 'function'
        && String(node.props.accessibilityLabel).startsWith('workflows.start.capture.subtitle'))[0];

describe('WorkflowEditorHostScreen saved-entry intents', () => {
    it('opens a Session capture for review, then saves and reopens it with source attribution', async () => {
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { prepareWorkflowCaptureEditorEntry } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
        const { listWorkflowDefinitions, getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('missing_account_scope');
        const step = savedDefinition().definition.blocks[0]!;
        // Nobody is known for this step: each Run asks for its Agent.
        const definition = createWorkflowDefinitionFixture({ blocks: [{ ...step, execution: { participant: { kind: 'input', name: 'participant_1' } } } as typeof step],
            inputs: [{ name: 'participant_1', valueType: 'json', required: true, inputType: { hostType: 'agentParticipant' } }] });
        const named = { ...definition, inputs: [{ ...definition.inputs[0]!, presentation: { title: 'workflows.start.capture.session.agentFor(number=1)' } }] };
        const source = createSessionFixture({ id: 'original-session', serverId, active: false, archivedAt: 1, encryptionMode: 'plain', access: createSessionAccessFixture(),
            metadata: { path: '/work/app', host: 'devbox', summary: { text: 'Release 3.0', updatedAt: 1 } } });
        storage.getState().applySessions([source]);
        const provenance = { session: { serverId, sessionId: 'original-session' },
            items: [{ id: 'item-1', kind: 'plan_item' as const }] };
        const { WorkflowSessionCaptureResultV1Schema } = await import('@happier-dev/protocol/workflows/actionsV1');
        const captured = WorkflowSessionCaptureResultV1Schema.parse({
            kind: 'session', name: 'Captured Session', status: 'needs_review', definition, provenance,
            steps: [{ id: 'item-1', kind: 'plan_item', role: 'step', text: 'Capture the result', dependsOnIds: [] }],
            inputs: {}, unresolved: [{ id: 'item-1', reason: 'agent_required' }],
        });
        const entry = prepareWorkflowCaptureEditorEntry(captured, lifetime);
        expect(entry?.params.id).toBe('new');
        if (!entry) throw new Error('missing_capture_editor_entry');
        const editor = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId: entry.params.definitionDraftSeedId }} />,
            { wrapper: EditorPaneWrapper });
        expect(editor.findByTestId('workflow-editor-name')?.props.value).toBe('Captured Session');
        // The step says who does it by the words the Run form asks for them with.
        expect(editor.getTextContent()).toContain('workflows.page.blocks.fromInput(name=workflows.start.capture.session.agentFor(number=1))');
        expect(editor.getTextContent()).not.toContain('participant_1');
        await waitForHomeGovernance(() => expect(editor.getTextContent()).toContain('workflows.start.capture.subtitle(title=Release 3.0)'));
        await act(async () => { originLink(editor)?.props.onPress(); });
        expect(pushSpy()).toHaveBeenLastCalledWith(expect.stringMatching(/^\/session\/original-session\?serverId=/));
        expectNoWorkflowWrites();
        await editor.pressByTestIdAsync('workflow-editor-save');
        const saved = (await listWorkflowDefinitions()).definitions.find(row => row.metadata?.title === 'Captured Session');
        if (!saved) throw new Error('missing_saved_capture');
        expect(await getWorkflowDefinition({ definitionId: saved.definitionId })).toMatchObject({
            definition: named, metadata: { title: 'Captured Session', sessionCaptureProvenance: provenance },
        });
        await editor.update(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: saved.definitionId }} />);
        expect(editor.findByTestId('workflow-editor-name')?.props.value).toBe('Captured Session');
        await act(async () => { editor.changeTextByTestId('workflow-editor-name', 'Reused Session'); });
        await editor.pressByTestIdAsync('workflow-editor-save');
        expect(await getWorkflowDefinition({ definitionId: saved.definitionId })).toMatchObject({
            definition: named, metadata: { title: 'Reused Session', sessionCaptureProvenance: provenance },
        });
        expect(originLink(editor)).toBeDefined();
    });
    it.each(['builtin', 'external-plugin'] as const)('reviews, seeds and saves the identical authored %s run definition', async sourceKind => {
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { useDiscussionWorkflowCapture } = await import('@/components/discussions/useDiscussionWorkflowCapture');
        const { DiscussionPatternCapturePanel } = await import('@/components/discussions/DiscussionPatternCapturePanel');
        const { Text } = await import('@/components/ui/text/Text');
        const { projectWorkflowPluginSourceV1, resolveBuiltinWorkflowDefinitionV1, materializeWorkflowAcceptedSnapshotV1 } = await import('@happier-dev/protocol/workflows');
        const { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } = await import('@happier-dev/protocol/actions/actionCatalog');
        const { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } = await import('@happier-dev/protocol/workflows/workflowStoredContentV1');
        const { WorkflowRunRecipientCensusResponseV1Schema } = await import('@happier-dev/protocol/workflows/workflowRunKeyV1');
        const { createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { projectWorkflowFlow } = await import('../flow/workflowFlowProjection');
        const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
        const participants = ['answerer', 'reviewer'].map(sessionId => ({ kind: 'session' as const, session: { serverId, sessionId } }));
        const plugin = projectWorkflowPluginSourceV1({ pluginId: 'com.acme.patterns', pluginVersion: '1.0.0',
            definition: { id: 'opinions', title: 'Independent review', definition: createWorkflowDefinitionFixture({
                version: 1, defaults: {}, inputs: [{ name: 'question', valueType: 'string', required: true },
                    { name: 'participants', valueType: 'json', multiple: true, required: true, inputType: { hostType: 'agentParticipant' } }],
                blocks: [{ kind: 'loop', id: 'plugin-answers', name: 'Independent plugin answers',
                    repetition: { kind: 'items', items: { kind: 'input', name: 'participants' }, execution: 'parallel', failurePolicy: 'collect_outcomes' },
                    body: [{ kind: 'step', id: 'plugin-answer', name: 'Plugin answer',
                        document: { text: 'Answer independently', references: [], attachments: [] },
                        execution: { participant: { kind: 'item', field: 'value' } }, input: [{ kind: 'input', name: 'question' }], result: { kind: 'text' } }] }],
            }) } });
        const catalog = sourceKind === 'builtin' ? resolveBuiltinWorkflowDefinitionV1('fresh-opinions')! : plugin;
        const ref = sourceKind === 'builtin' ? 'builtin:fresh-opinions' : plugin.workflow;
        const run = createWorkflowRunSummaryFixture({ id: 'captured-run', ownerAccountId: 'account-a', origin: { kind: 'direct' } });
        const machineId = run.machineId;
        if (!machineId) throw new Error('Expected the Run fixture to address a Machine');
        const discussionId = await answerCaptureDiscussion(run.id);
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('missing_account_scope');
        const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: catalog.definition, admission: { kind: 'user' },
            context: { source: { kind: 'catalog', ref, version: catalog.version }, inputs: { question: 'Compare', participants },
                machineId, executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
                origin: { kind: 'direct', discussion: { discussion: { serverId, discussionId }, messageId: 'question', throughSeq: 3 } },
                authorization: { principal: { kind: 'host' } } },
            effects: { resolveTargetAvailability: async () => true,
                resolveSessionTarget: async value => typeof value === 'object' && value !== null && !Array.isArray(value)
                    && 'sessionId' in value && typeof value.sessionId === 'string'
                    ? { address: { serverId, sessionId: value.sessionId }, machineId } : null,
                readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(id as Parameters<typeof getActionSpec>[0]))),
            } });
        if (!accepted.ok) throw new Error(`fixture_materialization_failed:${accepted.error.code}`);
        const authored = accepted.snapshot.authoredDefinition;
        const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, purpose: 'accepted_snapshot', accountId: run.ownerAccountId, runId: run.id }, acceptedSnapshot: accepted.snapshot }));
        const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({ runId: run.id, ownerAccountId: run.ownerAccountId,
            access: 'owner', encryptionMode: 'plain', dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [], visibleTeamId: null,
            ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } });
        home.answer(serverId, '/v3/automations/runs/workflow-storage', { select: input => {
            if (!input || typeof input !== 'object' || !('operation' in input)) throw new Error('Expected the real storage request');
            if (input.operation === 'get') return { body: { run, acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null, keyCensus } };
            if (input.operation === 'invocations.list') return { body: { invocations: [], parentRevision: run.revision,
                keyCensus, progressEnvelopesByInvocationId: {} } };
            if (input.operation === 'run-key.census') return { body: keyCensus };
            throw new Error(`Unexpected storage operation:${input.operation}`);
        } });
        let capture: ReturnType<typeof useDiscussionWorkflowCapture> | undefined;
        function Harness() {
            capture = useDiscussionWorkflowCapture({ discussion: { serverId, discussionId }, accountLifetime: lifetime! });
            return <DiscussionPatternCapturePanel capture={capture} anchorRef={React.useRef(null)} discussionTitle="Compare"
                messages={[]} accountLifetime={lifetime!} />;
        }
        const review = await renderScreen(<Harness />);
        await act(async () => { await capture!.open(['question', 'answer']); });
        expect(capture!.state.error).toBeNull();
        expect(capture!.state.draft?.definition).toEqual(authored);
        const assertReviewedBlocks = () => {
            const expected = projectWorkflowFlow(capture!.state.draft!.definition!).nodes;
            for (const node of expected) {
                const row = review.findHostByTestId(`discussion-pattern-capture-step:${node.nodeId}`);
                expect(row).not.toBeNull();
                expect(findTestInstanceByTypeContainingText(row!, Text, node.label)).toBeDefined();
            }
            // Deliberately different message-derived steps must never substitute for the authored body.
            expect(review.findByTestId('discussion-pattern-capture-step:answer:header')).toBeNull();
            expect(review.findByTestId('discussion-pattern-capture-step:question')).toBeNull();
        };
        assertReviewedBlocks();
        expect(review.findByTestId('discussion-pattern-capture-ask:participants')).not.toBeNull();
        expectNoWorkflowWrites();
        await review.pressByTestIdAsync('discussion-pattern-capture-open-editor');
        const route = pushSpy().mock.calls.at(-1)?.[0] as { params: { definitionDraftSeedId: string } };
        expect(readWorkflowDefinitionDraftSeed(route.params.definitionDraftSeedId, lifetime.scope)?.definition).toEqual(authored);
        const editor = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId: route.params.definitionDraftSeedId }} />,
            { wrapper: EditorPaneWrapper });
        await editor.pressByTestIdAsync('workflow-editor-save');
        const { listWorkflowDefinitions, getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const saved = (await listWorkflowDefinitions()).definitions.find(row => row.metadata?.title === 'Compare');
        if (!saved) throw new Error('missing_saved_capture');
        const stored = await getWorkflowDefinition({ definitionId: saved.definitionId });
        expect(stored.definition).toEqual(authored);
        expect(stored.metadata.captureProvenance?.workflow?.source).toMatchObject({ kind: 'catalog', ref, version: catalog.version });
        await editor.update(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: saved.definitionId }} />);
        const { WorkflowBlockListEditor } = await import('../editor/WorkflowBlockListEditor');
        const reopened = editor.findAllByType(WorkflowBlockListEditor).find(row => row.props.list.kind === 'root');
        expect(reopened?.props.blocks).toEqual(authored.blocks);
        expect(reopened?.props.draft.inputs).toEqual(authored.inputs);
    });
    it('reviews an authorized Discussion capture before editor handoff and retains source attribution on save', async () => {
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { useDiscussionWorkflowCapture } = await import('@/components/discussions/useDiscussionWorkflowCapture');
        const { getServerFeaturesSnapshot, primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { tryWriteServerEnabledBitInPlace } = await import('@happier-dev/protocol/features/serverEnabledBit');
        const support = await getServerFeaturesSnapshot({ serverId });
        if (support.status !== 'ready') throw new Error('missing_home_features');
        const features = structuredClone(support.features);
        for (const bit of ['sharing.session', 'sessions.conversations'] as const) expect(tryWriteServerEnabledBitInPlace(features, bit, true)).toBe(true);
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        const discussionId = await answerCaptureDiscussion();
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('missing_account_scope');
        const hook = await renderHook(() => useDiscussionWorkflowCapture({ discussion: { serverId, discussionId }, accountLifetime: lifetime }));
        await act(async () => { await hook.getCurrent().open(['question', 'answer', 'unlinked-human']); });
        expect(hook.getCurrent().state.error).toBeNull();
        expect(hook.getCurrent().state).toMatchObject({ status: 'review', draft: { status: 'needs_review', definition: null,
            unresolved: [{ messageId: 'unlinked-human', reason: 'unlinked_message' }] } });
        expect(hook.getCurrent().canOpenEditor).toBe(false);
        await act(async () => { hook.getCurrent().openEditor(); });
        expect(pushSpy()).not.toHaveBeenCalled();
        expectNoWorkflowWrites();
        await act(async () => { await hook.getCurrent().review({ choices: [{ messageId: 'unlinked-human', role: 'exclude' }] }); });
        expect(hook.getCurrent().state).toMatchObject({ status: 'review', draft: { status: 'ready' } });
        // The name typed in the review panel names the unsaved editor draft; the graph is unchanged.
        await act(async () => { hook.getCurrent().openEditor({ name: '  Retry policy check ' }); });
        const route = pushSpy().mock.calls.at(-1)?.[0] as { pathname: string; params: { definitionDraftSeedId: string } };
        expect(route).toMatchObject({ pathname: '/workflows/[id]', params: { id: 'new' } });
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId: route.params.definitionDraftSeedId }} />,
            { wrapper: EditorPaneWrapper });
        expect(screen.findByTestId('workflow-editor-name')?.props.value).toBe('Retry policy check');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        expect(screen.findByType(WorkflowEditorBody).props.draftStore.get().blocks.map((block: { id: string }) => block.id)).toContain('step_1');
        expectNoWorkflowWrites();
        expect(screen.findByTestId('workflow-editor-save')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-save')?.props.disabled).not.toBe(true);
        // A failed revision retains the last draft for recovery, but reopening
        // must not silently approve it as the newly requested capture.
        home.answer(serverId, `/v1/discussions/${discussionId}/messages`, { status: 403, body: { error: 'discussion_read_denied' } });
        await act(async () => { await hook.getCurrent().review({ name: 'Revised capture' }); });
        expect(hook.getCurrent().state).toMatchObject({ status: 'failed', draft: { status: 'ready' } });
        await act(async () => { hook.getCurrent().close(); });
        await act(async () => { await hook.getCurrent().open(); });
        expect(hook.getCurrent().state.status).toBe('failed');
        expect(hook.getCurrent().canOpenEditor).toBe(false);
        const navigations = pushSpy().mock.calls.length;
        await act(async () => { hook.getCurrent().openEditor(); });
        expect(pushSpy().mock.calls).toHaveLength(navigations);
        const { listWorkflowDefinitions, getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        await screen.pressByTestIdAsync('workflow-editor-save');
        const created = (await listWorkflowDefinitions()).definitions.find(row => row.metadata?.title === 'Retry policy check');
        if (!created) throw new Error('missing_saved_capture');
        const captureProvenance = { discussion: { serverId, discussionId }, messages: expect.arrayContaining([
            expect.objectContaining({ source: { kind: 'discussion', discussion: { serverId, discussionId }, messageId: 'question' }, authorAccountId: 'account-a' }),
            expect.objectContaining({ source: { kind: 'discussion', discussion: { serverId, discussionId }, messageId: 'answer' }, participantSessionId: 'answerer' }),
        ]) };
        const linked = await getWorkflowDefinition({ definitionId: created.definitionId });
        expect(linked.metadata).toMatchObject({ captureProvenance });
        await screen.update(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        await screen.update(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: created.definitionId }} />);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('workflows.start.capture.subtitle(title=Compare the proposals)'));
        await act(async () => { originLink(screen)?.props.onPress(); });
        expect(pushSpy()).toHaveBeenLastCalledWith(expect.stringContaining(`/discussions/${discussionId}`));
        const { useDiscussionSavedWorkflows } = await import('@/components/discussions/useDiscussionSavedWorkflows');
        const readCount = () => home.requests.filter(request => request.path.split('?')[0] === '/v1/artifacts').length;
        const beforeDetails = readCount();
        const details = await renderHook((options: { open: boolean; id: string }) => useDiscussionSavedWorkflows({
            discussion: { serverId, discussionId: options.id }, accountLifetime: lifetime, open: options.open,
        }), { initialProps: { open: false, id: discussionId } });
        expect(details.getCurrent().rows).toEqual([]);
        expect(readCount()).toBe(beforeDetails);
        const { createWorkflowAutomationDetailFixture, createWorkflowAutomationHttpBoundary } =
            await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
        const automationId = '00000000-0000-4000-8000-000000000391';
        const triggerId = '00000000-0000-4000-8000-000000000392';
        const automation = createWorkflowAutomationHttpBoundary();
        const fixture = createWorkflowAutomationDetailFixture({ id: automationId, revision: 1, triggerId, workflowDefinitionId: created.definitionId });
        const recipe = fixture.executionRecipe;
        if (recipe?.v !== 2 || recipe.workflow.t !== 'plain') throw new Error('Expected the plain saved recipe');
        const scheduled = { ...fixture, executionRecipe: { ...recipe, workflow: { t: 'plain' as const, v: {
            ...AutomationStoredWorkflowDefinitionV2Schema.parse(recipe.workflow.v),
            workflowTarget: { workflowDefinitionId: created.definitionId, owner: { kind: 'account' as const, accountId: 'account-a' } },
        } } } };
        const { AutomationDefinitionDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
        const scheduledRow = AutomationDefinitionDetailSchema.parse(scheduled);
        automation.rows.set(automationId, scheduledRow);
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const machine = createMachineFixture({ id: scheduled.assignments[0]!.machineId, accessClass: 'full', active: true, activeAt: Date.now() });
        const machineRow = createPlainMachineRowFixture({ id: machine.id, accountId: lifetime.scope.accountId, machine });
        home.answer(serverId, `GET /v1/machines/${machine.id}`, { body: { machine: machineRow } });
        home.answer(serverId, `GET /v1/machines/${machine.id}/access`, { body: MachineAccessGrantsListResponseV1Schema.parse({
            machineId: machine.id, custodian: machineRow.access.custodian, access: machineRow.access,
            canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
        }) });
        await act(async () => { await publishMachineInventoryForTest(lifetime.scope, [machine]); });
        for (const route of ['POST /v3/automations/query', 'GET /v3/automations',
            `GET /v3/automations/${automationId}`, `PUT /v3/automations/${automationId}`]) {
            home.answer(serverId, route, { select: async (_input, request) => {
                const response = await automation.handle(new URL(request.url), request.init);
                if (!response) throw new Error('unexpected_automation_request');
                return { status: response.status, body: await response.json() };
            } });
        }
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { listWorkflowTriggerPage } = await import('@/sync/domains/workflows/workflowTriggerActions');
        await act(async () => {
            const listed = await listWorkflowTriggerPage({ scope: 'account_all' }, { accountLifetime: lifetime, retainFocusedSettlement: true });
            expect(listed.sets).toMatchObject([{ automationId, target: { kind: 'workflow', ref: created.definitionId } }]);
        });
        await details.rerender({ open: true, id: discussionId });
        await waitForHomeGovernance(() => expect(details.getCurrent().rows.map(row => row.definitionId)).toEqual([created.definitionId]));
        await details.rerender({ open: true, id: 'a-different-discussion' });
        expect(details.getCurrent().rows).toEqual([]);
        await details.rerender({ open: false, id: discussionId });
        expect(details.getCurrent().rows).toEqual([]);
        await details.rerender({ open: true, id: discussionId });
        const saved = await waitForHomeGovernance(() => {
            const row = details.getCurrent().rows[0];
            expect(row).toMatchObject({ definitionId: created.definitionId });
            return row!;
        });
        const { useDiscussionSavedWorkflow } = await import('@/components/discussions/useDiscussionSavedWorkflows');
        const method = await renderHook(() => useDiscussionSavedWorkflow(saved, lifetime, () => {}));
        await act(async () => { publishHomeAccountChange(serverId, undefined, { changeKinds: ['automation'] }); });
        await waitForHomeGovernance(() => expect(method.getCurrent()).toMatchObject({ toggle: { off: false, busy: false } }));
        const row = method.getCurrent();
        if (!row?.unlink) throw new Error('missing_unlink');
        expect(row.href).toContain(created.definitionId);
        const toggle = async (off: boolean) => {
            const control = await waitForHomeGovernance(() => {
                const current = method.getCurrent().toggle;
                expect(current).toMatchObject({ off, busy: false });
                return current;
            });
            await act(async () => { await control?.run(); });
            expect(visibleModals()).toEqual([]);
        };
        await screen.update(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: created.definitionId }} />);
        expect(automation.rows.get(automationId)).toEqual(scheduled);
        // The switch is all that changes: the trigger, what it starts and its name stay.
        const expectSchedule = (enabled: boolean) => expect(automation.rows.get(automationId)).toMatchObject({
            enabled, triggers: scheduled.triggers, executionRecipe: { workflow: { v: {
                display: { name: scheduled.name }, workflowTarget: scheduled.executionRecipe.workflow.v.workflowTarget,
            } } },
        });
        await toggle(false);
        expect(automation.reconciles.map(({ input }) => [input.expectedTemplateVersion, input.enabled]),
            JSON.stringify(home.requests.filter(({ path }) => path.startsWith('/v3/automations')).map(({ method, path }) => [method, path])))
            .toEqual([[1, false]]);
        expectSchedule(false);
        await toggle(true);
        expectSchedule(true);
        const scheduleBeforeUnlink = structuredClone(automation.rows.get(automationId));
        const beforeUnlink = home.requests.length;
        await act(async () => { await row.unlink?.(); });
        const writes = home.requests.slice(beforeUnlink).filter(request => request.method !== 'GET' && request.input !== null);
        expect(automation.rows.get(automationId)).toEqual(scheduleBeforeUnlink);
        expect(home.requests.filter(request => request.path === '/v3/automations/runs/workflow-storage'
            && request.input && typeof request.input === 'object' && 'operation' in request.input
            && !['get', 'invocations.list', 'run-key.census', 'summaries'].includes(String(request.input.operation)))).toEqual([]);
        expect(machineRpc.mock.calls.filter(([request]) => request.method === getActionSpec('workflow.run.start').bindings?.rpcMethod)).toEqual([]);
        expect(writes.filter(request => request.path.startsWith('/v3/automations')
            && request.path !== '/v3/automations/query')).toEqual([]);
        const unlinked = await getWorkflowDefinition({ definitionId: created.definitionId });
        const { captureProvenance: _link, ...unlinkedMetadata } = linked.metadata!;
        expect(unlinked.metadata).toEqual(unlinkedMetadata);
        expect(unlinked.definition).toEqual(linked.definition);
        await act(async () => { publishHomeAccountChange(serverId, undefined, { changeKinds: ['artifact'] }); });
        await waitForHomeGovernance(() => expect(details.getCurrent().rows).toEqual([]));
        await method.unmount();
        await screen.update(<WorkflowEditorHostScreen source={{ kind: 'new' }} />);
        await screen.update(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: created.definitionId }} />);
        await act(async () => { screen.changeTextByTestId('workflow-editor-name', 'Reused exchange'); });
        await screen.pressByTestIdAsync('workflow-editor-save');
        const reopened = await getWorkflowDefinition({ definitionId: created.definitionId });
        expect(reopened.metadata).toEqual({ ...unlinkedMetadata, title: 'Reused exchange' });
        await details.rerender({ open: false, id: discussionId });
        await details.rerender({ open: true, id: discussionId });
        expect(details.getCurrent().rows).toEqual([]);
        expect(JSON.stringify(reopened.definition)).not.toContain(discussionId);
    });

    it('projects a saved Discussion Workflow through the requesting Account admission', async () => {
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { useDiscussionSavedWorkflow, useDiscussionSavedWorkflows } = await import('@/components/discussions/useDiscussionSavedWorkflows');
        const discussionId = await answerCaptureDiscussion();
        const row = await createWorkflowDefinition({ definition: savedDefinition().definition, metadata: {
            title: 'Private pattern', captureProvenance: { discussion: { serverId, discussionId }, messages: [] },
        } });
        await home.switchAccount(serverId, 'account-b', { currentAccount: true });
        storage.setState({ profileScope: { serverId, accountId: 'account-b' }, settingsScope: { serverId, accountId: 'account-b' } });
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        expect(accountLifetime?.scope.accountId).toBe('account-b');
        const details = await renderHook(() => useDiscussionSavedWorkflows({
            discussion: { serverId, discussionId }, accountLifetime, open: true,
        }));
        await waitForHomeGovernance(() => expect(details.getCurrent().status).toBe('loaded'));
        expect(details.getCurrent().rows).toEqual([]);

        home.artifacts(serverId).seedAccountGrant(row.definitionId, 'account-b', 'view');
        await act(async () => { details.getCurrent().retry(); });
        await waitForHomeGovernance(() => expect(details.getCurrent().rows).toMatchObject([
            { definitionId: row.definitionId, title: 'Private pattern' },
        ]));
        if (!accountLifetime) throw new Error('missing_account_scope');
        const method = await renderHook(() => useDiscussionSavedWorkflow(details.getCurrent().rows[0]!, accountLifetime, () => {}));
        await waitForHomeGovernance(() => expect(method.getCurrent()).toMatchObject({ unlink: null, toggle: null }));
        await method.unmount();
        await details.unmount();
    });

    it('shows a saved method in the Details of its Discussion and takes the link away from its menu', async () => {
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { DiscussionWorkGroups } = await import('@/components/discussions/DiscussionWorkGroups');
        const discussionId = await answerCaptureDiscussion();
        const row = await createWorkflowDefinition({ definition: savedDefinition().definition, metadata: {
            title: 'Two opinions', captureProvenance: { discussion: { serverId, discussionId }, messages: [] },
        } });
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('missing_account_scope');
        const work = { tasks: [], sessionAddresses: [], status: 'ready', workflowRuns: [], managedRuns: { runs: [] } } as unknown as React.ComponentProps<typeof DiscussionWorkGroups>['work'];
        const details = (open: boolean) => <DiscussionWorkGroups serverId={serverId} discussionId={discussionId} accountLifetime={accountLifetime}
            open={open} work={work} messages={[]} resolveTaskSource={() => null} onOpenTaskSource={() => {}} onOpenMessage={() => {}} />;
        const screen = await renderScreen(details(true));
        const id = `discussion-details-method-${row.definitionId}`;
        await waitForHomeGovernance(() => expect(screen.findByTestId(id)).not.toBeNull());
        expect(screen.getTextContent()).toContain('Two opinions');
        expect(screen.getTextContent()).toContain('workflows.triggers.summary.manual');
        await screen.pressByTestIdAsync(`discussion-details-method-menu-${row.definitionId}`);
        // Without a trigger there is nothing to turn off.
        expect(screen.findByTestId('toggle')).toBeNull();
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        await screen.pressByTestIdAsync('unlink');
        await waitForHomeGovernance(async () => expect((await getWorkflowDefinition({ definitionId: row.definitionId })).metadata?.captureProvenance).toBeUndefined());
        await act(async () => { publishHomeAccountChange(serverId, undefined, { changeKinds: ['artifact'] }); });
        await waitForHomeGovernance(() => expect(screen.findByTestId(id)).toBeNull());
        await screen.update(details(false));
        await screen.update(details(true));
        expect(screen.findByTestId(id)).toBeNull();
        expect((await getWorkflowDefinition({ definitionId: row.definitionId })).metadata?.title).toBe('Two opinions');
    });

    it('says in Details how each linked method starts, and reads only the linked ones', async () => {
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { DiscussionWorkGroups } = await import('@/components/discussions/DiscussionWorkGroups');
        const { createWorkflowAutomationDetailFixture, createWorkflowAutomationHttpBoundary } =
            await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
        const discussionId = await answerCaptureDiscussion();
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('missing_account_scope');
        const save = (title: string, linkedTo: string) => createWorkflowDefinition({ definition: savedDefinition().definition, metadata: {
            title, captureProvenance: { discussion: { serverId, discussionId: linkedTo }, messages: [] } } });
        const automation = createWorkflowAutomationHttpBoundary();
        for (const route of ['POST /v3/automations/query', 'GET /v3/automations']) home.answer(serverId, route, { select: async (_input, request) => {
            const response = await automation.handle(new URL(request.url), request.init);
            if (!response) throw new Error('unexpected_automation_request');
            return { status: response.status, body: await response.json() };
        } });
        const { AutomationDefinitionDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
        const schedule = (n: number, workflowDefinitionId: string) => {
            const id = `00000000-0000-4000-8000-0000000004${n}0`, triggerId = `00000000-0000-4000-8000-0000000004${n}1`;
            const row = createWorkflowAutomationDetailFixture({ id, revision: 1, triggerId, workflowDefinitionId });
            const recipe = row.executionRecipe;
            if (recipe?.v !== 2 || recipe.workflow.t !== 'plain') throw new Error('Expected the plain saved recipe');
            automation.rows.set(id, AutomationDefinitionDetailSchema.parse({
                ...row, executionRecipe: { ...recipe, workflow: { t: 'plain', v: {
                    ...AutomationStoredWorkflowDefinitionV2Schema.parse(recipe.workflow.v),
                    workflowTarget: { workflowDefinitionId, owner: { kind: 'account', accountId: 'account-a' } },
                } } },
            }));
            return triggerId;
        };
        const work = { tasks: [], sessionAddresses: [], status: 'ready', workflowRuns: [], managedRuns: { runs: [] } } as unknown as React.ComponentProps<typeof DiscussionWorkGroups>['work'];
        const open = async (id: string) => {
            const before = home.requests.length;
            const screen = await renderScreen(<DiscussionWorkGroups serverId={serverId} discussionId={id} accountLifetime={accountLifetime}
                open work={work} messages={[]} resolveTaskSource={() => null} onOpenTaskSource={() => {}} onOpenMessage={() => {}} />);
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
            const requests = home.requests.slice(before);
            return { screen, requests: requests.map(({ method, path }) => `${method} ${path.split('?')[0]}`),
                // The list of definitions brings one short summary of its own; these are the triggers themselves.
                triggers: requests.filter(({ path }) => path.split('?')[0] === '/v3/automations/query').map(({ input }) => JSON.stringify(input))
                    .filter(input => input.includes('"details":true')) };
        };
        const elsewhere = await save('Payroll check', 'somebody-elses-discussion');
        const none = await open(discussionId);
        expect(none.screen.getTextContent()).not.toContain('Payroll check');
        await none.screen.unmount();

        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const changed = () => act(async () => { publishHomeAccountChange(serverId, undefined, { changeKinds: ['artifact', 'automation'] }); });
        const daily = await save('Daily summary', discussionId);
        schedule(1, daily.definitionId);
        await changed();
        const one = await open(discussionId);
        await waitForHomeGovernance(() => expect(one.screen.findByTestId(`discussion-details-method-${daily.definitionId}`)).not.toBeNull());
        await one.screen.unmount();

        const manual = await save('Launch checklist', discussionId);
        const held = await save('Monthly report', discussionId);
        const timer = schedule(2, held.definitionId);
        const heldAutomationId = '00000000-0000-4000-8000-000000000420';
        automation.rows.set(heldAutomationId, AutomationDefinitionDetailSchema.parse({
            ...automation.rows.get(heldAutomationId),
            scheduleHolds: [{ triggerId: timer, reason: 'machine_access_ended' }],
        }));
        schedule(3, elsewhere.definitionId);
        await changed();
        const several = await open(discussionId);
        const lineOf = (id: string) => several.screen.findByTestId(`discussion-details-method-${id}`)?.props;
        await waitForHomeGovernance(() => expect(several.screen.getTextContent()).toContain('workflows.triggers.row.heldByEndedAccessShort'));
        const text = several.screen.getTextContent();
        expect(lineOf(manual.definitionId)).toBeTruthy();
        expect(text).toContain('workflows.triggers.summary.manual');
        expect(text).toMatch(/workflows\.triggers\.row\.heldByEndedAccessShort\s·\sworkflows\.triggers\.summary\.everyHours\(count=24\)/u);
        expect(text).not.toContain('Payroll check');
        const linked = [daily, manual, held].map(({ definitionId }) => definitionId);
        // One method's triggers are asked for by its own address, never the Account's whole list.
        expect(one.triggers).toEqual([expect.stringContaining(daily.definitionId)]);
        expect(several.triggers.every(input => linked.some(id => input.includes(id)))).toBe(true);
        expect(several.triggers).toHaveLength(linked.length);
        await several.screen.unmount();

        // Work that isn't linked here costs these Details nothing.
        for (const n of [4, 5, 6]) schedule(n, (await save(`Unrelated ${n}`, 'somebody-elses-discussion')).definitionId);
        await changed();
        const again = await open(discussionId);
        await waitForHomeGovernance(() => expect(again.screen.getTextContent()).toContain('workflows.triggers.row.heldByEndedAccessShort'));
        expect(again.triggers.slice().sort()).toEqual(several.triggers.slice().sort());
        expect(again.requests.length).toBeLessThanOrEqual(several.requests.length);
        await again.screen.unmount();
    });

    it('says who runs and pays for a linked method, who sees its result and how it ended, and repairs only the part that failed', async () => {
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { DiscussionWorkGroups } = await import('@/components/discussions/DiscussionWorkGroups');
        const { createWorkflowAutomationDetailFixture, createWorkflowAutomationHttpBoundary } =
            await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
        const { createWorkflowRunRecentSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { WORKFLOW_RUN_STRIP_LENGTH } = await import('@/components/workflows/library/workflowRunStrip');
        const discussionId = await answerCaptureDiscussion();
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('missing_account_scope');
        const definition = savedDefinition().definition;
        const { definitionId } = await createWorkflowDefinition({ metadata: {
            title: 'Daily summary', captureProvenance: { discussion: { serverId, discussionId }, messages: [] },
        }, definition: { ...definition, defaults: { ...definition.defaults, connectedServices: null } } });
        const automation = createWorkflowAutomationHttpBoundary();
        let triggersDown = true;
        for (const route of ['POST /v3/automations/query', 'GET /v3/automations']) home.answer(serverId, route, { select: async (_input, request) => {
            if (triggersDown) return { status: 503, body: { error: 'unavailable' } };
            const response = await automation.handle(new URL(request.url), request.init);
            if (!response) throw new Error('unexpected_automation_request');
            return { status: response.status, body: await response.json() };
        } });
        const row = createWorkflowAutomationDetailFixture({ id: '00000000-0000-4000-8000-000000000470', revision: 1,
            triggerId: '00000000-0000-4000-8000-000000000471', workflowDefinitionId: definitionId });
        const recipe = row.executionRecipe;
        if (recipe?.v !== 2 || recipe.workflow.t !== 'plain') throw new Error('Expected the plain saved recipe');
        const { AutomationDefinitionDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
        automation.rows.set(row.id, AutomationDefinitionDetailSchema.parse({
            ...row, executionRecipe: { ...recipe, workflow: { t: 'plain', v: {
                ...AutomationStoredWorkflowDefinitionV2Schema.parse(recipe.workflow.v), visibleTeamId: null,
                workflowTarget: { workflowDefinitionId: definitionId, owner: { kind: 'account', accountId: 'account-a' } },
            } } },
        }));
        let resultsDown = false;
        home.answer(serverId, '/v3/automations/runs/workflow-storage', { select: () => {
            if (resultsDown) return { status: 503, body: { error: 'unavailable' } };
            const failed = createWorkflowRunRecentSummaryFixture({ runId: 'run-newest', state: 'failed' });
            const recent = Array.from({ length: WORKFLOW_RUN_STRIP_LENGTH }, (_, index) => index === 0 ? failed
                : createWorkflowRunRecentSummaryFixture({ runId: `run-failed-${index}`, state: 'failed' }));
            return { body: { summaries: [{ sourceArtifactId: definitionId, recent, lastSuccessfulRunId: 'run-good', needsYouCount: 0, needsYouRunId: null,
                lastRun: { ...failed, canEdit: true, createdAt: '2026-09-08T10:00:00.000Z', startedAt: '2026-09-08T10:00:00.000Z', finishedAt: '2026-09-08T10:05:00.000Z' } }],
                remainingSourceArtifactIds: [] } };
        } });
        const work = { tasks: [], sessionAddresses: [], status: 'ready', workflowRuns: [], managedRuns: { runs: [] } } as unknown as React.ComponentProps<typeof DiscussionWorkGroups>['work'];
        const screen = await renderScreen(<DiscussionWorkGroups serverId={serverId} discussionId={discussionId} accountLifetime={accountLifetime}
            open work={work} messages={[]} resolveTaskSource={() => null} onOpenTaskSource={() => {}} onOpenMessage={() => {}} />);
        const id = `discussion-details-method-${definitionId}`;
        // The trigger read failed: that part says so, the method and its last result stay.
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${id}-triggers-unavailable`)).not.toBeNull());
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${id}-last-run`)).not.toBeNull());
        expect(screen.getTextContent()).toContain('Daily summary');
        expect(screen.getTextContent()).not.toContain('repeatResult.onlyYou');
        triggersDown = false;
        expect(home.requestsFor('/v3/automations/runs/workflow-storage')).toHaveLength(2);
        await screen.pressByTestIdAsync(`${id}-triggers-unavailable-action`);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('repeatResult.onlyYou'));
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${id}-triggers-unavailable`)).toBeNull());
        expect(screen.getTextContent()).toContain('workflows.triggers.summary.everyHours(count=24)');
        expect(home.requestsFor('/v3/automations/runs/workflow-storage')).toHaveLength(2);
        const text = screen.getTextContent();
        expect(text).toContain('repeatResult.worksOn(computer=tester');
        expect(text).toContain('session.collaboration.discussion.controls.startOwnSignIn(agent=Claude');
        expect(text).toMatch(/workflows\.page\.sections\.lastRun\s·\sworkflows\.runState\.failed/u);
        await screen.pressByTestIdAsync(`${id}-last-run`);
        expect(JSON.stringify(pushSpy().mock.lastCall)).toContain('run-newest');
        // The newest one failed, so the last good result has its own way in.
        await screen.pressByTestIdAsync(`${id}-last-good`);
        expect(JSON.stringify(pushSpy().mock.lastCall)).toContain('run-good');
        // Now the results can't be read: the method, its trigger facts and what it last did stay.
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        resultsDown = true;
        await act(async () => { publishHomeAccountChange(serverId, undefined, { changeKinds: ['artifact', 'automation'] }); });
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${id}-runs-unavailable`)).not.toBeNull());
        expect(screen.getTextContent()).toContain('repeatResult.onlyYou');
        expect(screen.findByTestId(`${id}-last-run`)).not.toBeNull();
        resultsDown = false;
        await screen.pressByTestIdAsync(`${id}-runs-unavailable-action`);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${id}-runs-unavailable`)).toBeNull());
        await screen.unmount();
    });

    it('shows who leads linked work, how far a Run is and the question this person can answer, and keeps them beside a failed read', async () => {
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { DiscussionWorkGroups } = await import('@/components/discussions/DiscussionWorkGroups');
        const { createWorkflowRunSummaryFixture, createWorkflowInvocationIndexFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } = await import('@happier-dev/protocol/tasks/entryRefV1');
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('missing_account_scope');
        const ask = (id: string, prompt: string, accountId: string) => createSessionFixture({ id, serverId, active: true, thinking: false,
            metadata: { path: '/repo', host: 'box', flavor: 'claude', summary: { text: `Work of ${id}`, updatedAt: 1 } },
            agentState: { controlledByUser: false, completedRequests: {}, requests: { [`ask-${id}`]: {
                tool: 'AskUserQuestion', kind: 'user_action', createdAt: 1, turnId: 'turn-1',
                currentHandler: { kind: 'person', accountId },
                arguments: { questions: [{ question: prompt, header: 'Pick', multiSelect: false, options: [
                    { label: 'Ship it', description: 'Customers get it today' }, { label: 'Wait', description: 'It goes out on Monday' }] }] },
            } } } as never });
        await act(async () => { storage.getState().applySessions([ask('mine', 'Ship today?', 'account-a'), ask('theirs', 'Which logo?', 'account-b')]); });
        const task = (id: string, sessionId: string | null, responsibleAccountId: string | undefined) => ({
            entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(id) }, title: `Task ${id}`, state: 'started', mine: true, createdAt: 1, fromMessages: 0,
            responsibleAccountId, resultKept: false, statusSessionAddress: null,
            sessions: sessionId ? [{ address: { serverId, sessionId }, title: sessionId, runId: null }] : [] });
        const wait = (runId: string, title: string) => ({ index: createWorkflowInvocationIndexFixture({ id: `wait-${runId}`, runId, lifecycle: 'waiting_for_approval' }),
            progress: { blockKind: 'wait', invocationPath: { blockId: 'ship', scope: [] }, input: { document: { text: title, references: [], attachments: [] }, input: [] } } });
        const running = createWorkflowRunSummaryFixture({ id: 'run-mine', ownerAccountId: 'account-a', origin: { kind: 'direct' } as never,
            stepProgress: { completed: 2, total: 5 } });
        const foreign = createWorkflowRunSummaryFixture({ id: 'run-theirs', ownerAccountId: 'account-b', origin: { kind: 'direct' } as never });
        const retryRuns = vi.fn();
        const work = { tasks: [task('one', 'mine', undefined), task('two', 'theirs', 'account-b')], status: 'unavailable', workflowRuns: [running, foreign],
            sessionAddresses: [{ serverId, sessionId: 'mine' }, { serverId, sessionId: 'theirs' }],
            managedRuns: { phase: 'loaded', refreshFailed: true, retry: retryRuns, runs: [running, foreign], metadataByRunId: {},
                callerAccessByRunId: { 'run-theirs': { canEdit: false } },
                activeWaits: [wait('run-mine', 'Approve the release'), wait('run-theirs', 'Their own approval')] },
        } as unknown as React.ComponentProps<typeof DiscussionWorkGroups>['work'];
        const screen = await renderScreen(<DiscussionWorkGroups serverId={serverId} discussionId="talk" accountLifetime={accountLifetime}
            open work={work} messages={[]} resolveTaskSource={() => null} onOpenTaskSource={() => {}} onOpenMessage={() => {}}
            resolveAccountLabel={id => id === 'account-b' ? 'Nora' : 'You'} personFace={id => <>{`face:${id}`}</>} />);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Ship today?'));
        const text = screen.getTextContent();
        // What each answer leads to stands with it; the question held by the other person is not offered here.
        expect(text).toContain('Customers get it today');
        expect(text).not.toContain('Which logo?');
        await screen.pressByTestIdAsync('discussion-details-question-ask-mine.open');
        expect(JSON.stringify(pushSpy().mock.lastCall)).toContain('mine');
        const two = `discussion-details-task-${internalTaskLocalRefV1('two').entryId}`;
        expect(screen.findByTestId(two)?.props.accessibilityLabel).toContain('Nora');
        expect(text).toContain('face:account-b');
        expect(text).toContain('workflows.list.stepsProgress');
        expect(text).toContain('Approve the release');
        expect(text).not.toContain('Their own approval');
        // Both lists failed to refresh: what was read stays, each says which it is and asks its own owner again.
        expect(text).toContain('session.collaboration.discussion.work.tasksUnavailable');
        expect(screen.findByTestId('discussion-details-tasks-unavailable')?.props.onPress).toBeTypeOf('function');
        await screen.pressByTestIdAsync('discussion-details-runs-unavailable');
        expect(retryRuns).toHaveBeenCalledTimes(1);
        expect(screen.findByTestId('discussion-details-run-run-mine')).not.toBeNull();
        await screen.unmount();
    });

    it('opens and unlinks the Discussion Workflow through sealed Artifact metadata', async () => {
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const { addSealingAccountHomeForTests } = await import('@/dev/testkit/harness/accountResourceRecipient');
        const { encodeBase64 } = await import('@/encryption/base64');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { useDiscussionSavedWorkflow, useDiscussionSavedWorkflows } = await import('@/components/discussions/useDiscussionSavedWorkflows');
        const accountId = 'account-a';
        const fixture = await addSealingAccountHomeForTests(home, { name: 'Encrypted capture',
            serverUrl: 'https://encrypted-capture.test', serverIdentityId: 'srv_12345678901234567890123456789012',
            accountId, credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }),
                secret: encodeBase64(new Uint8Array(32).fill(17), 'base64url') } });
        serverId = fixture.serverId;
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const scope = { serverId, accountId };
        storage.setState({ profileScope: scope, settingsScope: scope, isDataReady: true, isSessionDraftsReady: true });
        home.answer(serverId, '/v3/automations', { body: { automations: [], nextCursor: null } });
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('missing_account_scope');
        const discussion = { serverId, discussionId: 'sealed-discussion' };
        const { definitionId } = await createWorkflowDefinition({ definition: savedDefinition().definition,
            metadata: { title: 'Sealed pattern', captureProvenance: { discussion, messages: [] } }, accountLifetime });
        const before = home.artifacts(serverId).read(definitionId);
        expect(before?.dataEncryptionKey).toBeTruthy();
        const details = await renderHook(() => useDiscussionSavedWorkflows({ discussion, accountLifetime, open: true }));
        await waitForHomeGovernance(() => expect(details.getCurrent().rows).toMatchObject([{ definitionId, title: 'Sealed pattern' }]));
        const saved = details.getCurrent().rows[0]!;
        const method = await renderHook(() => useDiscussionSavedWorkflow(saved, accountLifetime, () => {}));
        const { unlink } = method.getCurrent();
        if (!unlink) throw new Error('missing_unlink');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        await act(async () => { await unlink(); });
        await method.unmount();
        await act(async () => { publishHomeAccountChange(serverId, undefined, { changeKinds: ['artifact'] }); });
        await waitForHomeGovernance(() => expect(details.getCurrent().rows).toEqual([]));
        const after = home.artifacts(serverId).read(definitionId);
        expect(after?.dataEncryptionKey).toEqual(before?.dataEncryptionKey);
        expect(JSON.stringify(after?.header)).not.toContain('Sealed pattern');
        expect(await getWorkflowDefinition({ definitionId, accountLifetime })).toMatchObject({ metadata: { title: 'Sealed pattern' }, definition: savedDefinition().definition });
    });

    it('saves a duplicate without the Review origin and with its own SELF key', async () => {
        const { addSealingAccountHomeForTests } = await import('@/dev/testkit/harness/accountResourceRecipient');
        const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { Encryption } = await import('@/sync/encryption/encryption');
        const { encodeBase64 } = await import('@/encryption/base64');
        const { ARTIFACT_LIBRARY_ITEM_OWN_KEY_PURPOSE_V1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
        const { resolveVerifiedResourceRecipientV1, sealAccountRecipientDataKey } =
            await import('@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1');
        const { readEncryptedDataKeyEnvelopeV1Base64Tag, ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG } =
            await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1');
        const accountId = 'account-a';
        const homeId = 'srv_12345678901234567890123456789012';
        const secret = new Uint8Array(32).fill(17);
        const fixture = await addSealingAccountHomeForTests(home, { name: 'Encrypted editor',
            serverUrl: 'https://encrypted-editor.test', serverIdentityId: homeId, accountId,
            credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }),
                secret: encodeBase64(secret, 'base64url') } });
        serverId = fixture.serverId;
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const scope = { serverId, accountId };
        storage.setState({ profileScope: scope, settingsScope: scope, isDataReady: true, isSessionDraftsReady: true });
        home.answer(serverId, '/v3/automations', { body: { automations: [], nextCursor: null } });
        const saved = savedDefinition();
        const test = { ...saved.definition, purpose: 'test' as const };
        const savedFrom = { reviewId: 'original-review', expectationId: 'a'.repeat(64) };
        const definition = { ...test, savedFrom };
        await createWorkflowDefinition({ definitionId: saved.definitionId, definition, metadata: saved.metadata });
        const stored = home.artifacts(serverId).read(saved.definitionId);
        expect(JSON.stringify(stored?.header)).not.toContain(savedFrom.reviewId);
        if (!stored?.dataEncryptionKey) throw new Error('Expected the original encrypted Workflow');
        const encryption = await Encryption.create(secret);
        const openingScope = { ...scope, dataKeyPurpose: ARTIFACT_LIBRARY_ITEM_OWN_KEY_PURPOSE_V1 } as const;
        const oldKey = await encryption.decryptEncryptionKey(stored.dataEncryptionKey, { ...openingScope, artifactId: saved.definitionId });
        if (!oldKey) throw new Error('Expected the original Workflow key to open');
        const recipient = await resolveVerifiedResourceRecipientV1({ ...fixture.currentness, homeId, accountId });
        if (!recipient) throw new Error('Expected a verified recipient for the predecessor Workflow writer');
        // A pre-upgrade writer uses the recipient envelope for the same well-formed Workflow bytes.
        const oldSeal = await sealAccountRecipientDataKey({ dataKey: oldKey,
            recipient: { kind: 'other', recipient }, purpose: 'artifact',
            randomBytes: size => globalThis.crypto.getRandomValues(new Uint8Array(size)) });
        expect(readEncryptedDataKeyEnvelopeV1Base64Tag(oldSeal.encryptedDataKey)).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
        home.artifacts(serverId).replaceStoredRow({ ...stored, dataEncryptionKey: oldSeal.encryptedDataKey });
        const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        expect((await getWorkflowDefinition({ definitionId: saved.definitionId })).definition).toEqual(definition);

        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: saved.definitionId }} />,
            { wrapper: EditorPaneWrapper });
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const editorBody = await waitForHomeGovernance(() => screen.findByType(WorkflowEditorBody));
        const copyTo = editorBody.props.menuActions.find((action: { id: string }) => action.id === 'copyTo');
        await act(async () => { copyTo.onSelect(); });
        const personalDestination = 'artifact-copy-destination:yours';
        await waitForHomeGovernance(() => expect(screen.findByTestId(personalDestination)).not.toBeNull());
        await screen.pressByTestIdAsync(personalDestination);
        await screen.pressByTestIdAsync('artifact-copy-destination.copy');

        const copied = await waitForHomeGovernance(() => {
            const copies = home.artifacts(serverId).list().filter(row => row.id !== saved.definitionId);
            const reason = visibleModals().find(modal => modal.type === 'alert');
            expect(copies, reason?.message).toHaveLength(1);
            return copies[0];
        });
        if (!copied?.dataEncryptionKey) throw new Error('Expected the encrypted copy');
        expect(readEncryptedDataKeyEnvelopeV1Base64Tag(copied.dataEncryptionKey)).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
        const copyKey = await encryption.decryptEncryptionKey(copied.dataEncryptionKey, { ...openingScope, artifactId: copied.id });
        expect(copyKey).toBeInstanceOf(Uint8Array);
        expect(copyKey).not.toEqual(oldKey);
        expect((await getWorkflowDefinition({ definitionId: copied.id })).definition).toEqual(test);
        expect((await getWorkflowDefinition({ definitionId: saved.definitionId })).definition).toEqual(definition);
        oldKey.fill(0);
        copyKey?.fill(0);
    });

    it('saves a handed-over definition immediately and rejects a missing handoff instead of offering a blank replacement', async () => {
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: DEFINITION_ID }} />,
            { wrapper: EditorPaneWrapper });
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { storeWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
        const optOutSuite = { ...savedDefinition().definition, purpose: 'suite' as const, automaticLocatorRepair: false };
        const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed({ name: 'Release check copy', definition: optOutSuite });

        // Mis-bound producer handle: the real intake must refuse the source,
        // rather than presenting a different draft as the requested copy.
        await screen.update(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId: 'missing-copy-seed' }} />);
        expect(screen.findByTestId('workflow-editor-save')).toBeNull();
        expect(screen.findAllByType(WorkflowEditorBody)).toHaveLength(0);
        expectNoWorkflowWrites();

        await screen.update(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId }} />);
        expect(screen.findByTestId('workflow-editor-save')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-save')?.props.disabled).not.toBe(true);
        expect(screen.findByTestId('workflow-editor-name')?.props.value).toBe('Release check copy');
        await screen.pressByTestIdAsync('workflow-editor-save');
        const { listWorkflowDefinitions, getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const copies = (await listWorkflowDefinitions()).definitions.filter(row => row.definitionId !== DEFINITION_ID);
        expect(copies).toHaveLength(1);
        const copy = await getWorkflowDefinition({ definitionId: copies[0]!.definitionId });
        expect(copy.metadata.title).toBe('Release check copy');
        expect(copy.definition).toEqual(optOutSuite);
    });

    it.each(['artifact reference', 'plain'] as const)('reviews a posted %s question when Ask each run is turned off', async questionKind => {
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { useDiscussionWorkflowCapture } = await import('@/components/discussions/useDiscussionWorkflowCapture');
        const { DiscussionPatternCapturePanel } = await import('@/components/discussions/DiscussionPatternCapturePanel');
        const discussionId = await answerCaptureDiscussion(undefined, false, questionKind);
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('missing_account_scope');
        let capture: ReturnType<typeof useDiscussionWorkflowCapture> | undefined;
        function Harness() {
            capture = useDiscussionWorkflowCapture({ discussion: { serverId, discussionId }, accountLifetime: lifetime! });
            return <DiscussionPatternCapturePanel capture={capture} anchorRef={React.useRef(null)} discussionTitle="Compare the proposals"
                messages={[]} accountLifetime={lifetime!} />;
        }
        const screen = await renderScreen(<Harness />);
        await act(async () => { await capture!.open(['question', 'answer']); });
        const editorButton = () => screen.findByTestId('discussion-pattern-capture-open-editor');
        expect(editorButton()?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('discussion-pattern-capture-ask:question');
        if (questionKind === 'artifact reference') {
            expect(screen.getTextContent()).toContain('workflows.start.capture.reasons.unsupported_content');
            expect(editorButton()?.props.disabled).toBe(true);
            expectNoWorkflowWrites();
            await screen.pressByTestIdAsync('discussion-pattern-capture-ask:question');
            expect(editorButton()?.props.disabled).toBe(false);
            return;
        }
        expect(editorButton()?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('discussion-pattern-capture-open-editor');
        const route = pushSpy().mock.calls.at(-1)?.[0] as { params: { definitionDraftSeedId: string } };
        const editor = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId: route.params.definitionDraftSeedId }} />,
            { wrapper: EditorPaneWrapper });
        await editor.pressByTestIdAsync('workflow-editor-save');
        const { listWorkflowDefinitions, getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const saved = (await listWorkflowDefinitions()).definitions.find(row => row.metadata?.title === 'Compare the proposals');
        if (!saved) throw new Error('missing_saved_capture');
        expect((await getWorkflowDefinition({ definitionId: saved.definitionId })).definition.inputs)
            .toContainEqual({ name: 'question', valueType: 'string', required: false, default: 'Compare the proposals' });
    });

    it('Save as pattern review chooses messages in thread order, keeps each choice, and opens the named draft', async () => {
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { useDiscussionWorkflowCapture } = await import('@/components/discussions/useDiscussionWorkflowCapture');
        const { DiscussionPatternCapturePanel } = await import('@/components/discussions/DiscussionPatternCapturePanel');
        const discussionId = await answerCaptureDiscussion(undefined, true);
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('missing_account_scope');
        const captureRef: { current: ReturnType<typeof useDiscussionWorkflowCapture> | null } = { current: null };
        const messages = [{ id: 'question', author: 'Ana', text: 'Compare the proposals' },
            { id: 'answer', author: 'Reviewer', text: 'Private answer prose' },
            { id: 'unlinked-human', author: 'Ana', text: 'Separate human note' },
            { id: 'other-answer', author: 'Other reviewer', text: 'Other private answer' }];
        function Harness() {
            const capture = useDiscussionWorkflowCapture({ discussion: { serverId, discussionId }, accountLifetime: lifetime! });
            captureRef.current = capture;
            const anchor = React.useRef(null);
            return <DiscussionPatternCapturePanel capture={capture} anchorRef={anchor} discussionTitle="Compare the proposals"
                messages={messages} accountLifetime={lifetime!} />;
        }
        const screen = await renderScreen(<Harness />);
        await act(async () => { await captureRef.current!.open(); });
        for (const id of ['unlinked-human', 'answer', 'question', 'other-answer']) await screen.pressByTestIdAsync(`discussion-pattern-capture-message:${id}`);
        await screen.pressByTestIdAsync('discussion-pattern-capture-review');
        expect(captureRef.current!.state).toMatchObject({ status: 'review', request: { messageIds: ['question', 'answer', 'unlinked-human', 'other-answer'] },
            draft: { status: 'needs_review' } });
        // The answer is settled first; settling the unresolved note must keep that earlier choice.
        await screen.pressByTestIdAsync('discussion-pattern-capture-step:answer:header');
        await screen.pressByTestIdAsync('discussion-pattern-capture-role:answer:step');
        await screen.pressByTestIdAsync('discussion-pattern-capture-role:unlinked-human:exclude');
        expect(captureRef.current!.state.request?.choices).toEqual(expect.arrayContaining([
            expect.objectContaining({ messageId: 'answer', role: 'step' }),
            expect.objectContaining({ messageId: 'unlinked-human', role: 'exclude' })]));
        expect(captureRef.current!.state).toMatchObject({ status: 'review', draft: { status: 'ready' } });
        expectNoWorkflowWrites();
        // The name is an editable, prefilled value (the Discussion's title), not an empty field behind a placeholder.
        expect(screen.findByTestId('discussion-pattern-capture-name')?.props.value).toBe('Compare the proposals');
        // Resolved review reads the executable draft, including its declared per-run inputs.
        expect(screen.findByTestId('discussion-pattern-capture-step:step_1')).not.toBeNull();
        const answerAsked = () => captureRef.current!.state.draft!.definition!.inputs.find(input => input.name === 'participants')!.required;
        const askedBefore = answerAsked();
        await screen.pressByTestIdAsync('discussion-pattern-capture-ask:participants');
        expect(answerAsked()).toBe(!askedBefore);
        expect(captureRef.current!.state.draft!.steps.filter(step => step.role === 'step').map(step => step.perRun))
            .toEqual([false, false]);
        await act(async () => { screen.changeTextByTestId('discussion-pattern-capture-name', 'Proposal check'); });
        await screen.pressByTestIdAsync('discussion-pattern-capture-open-editor');
        const route = pushSpy().mock.calls.at(-1)?.[0] as { pathname: string; params: { definitionDraftSeedId: string } };
        expect(route).toMatchObject({ pathname: '/workflows/[id]', params: { id: 'new' } });
        expect(captureRef.current!.state.status).toBe('closed');
        const editor = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId: route.params.definitionDraftSeedId }} />,
            { wrapper: EditorPaneWrapper });
        expect(editor.findByTestId('workflow-editor-name')?.props.value).toBe('Proposal check');
        expectNoWorkflowWrites();
    });
    it('inserts an example into the current draft as one undoable change without saving or running', async () => {
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { WORKFLOW_STARTER_EXAMPLES_V1 } = await import('@happier-dev/protocol/workflows/builtins/examples');
        const example = WORKFLOW_STARTER_EXAMPLES_V1.find((entry) => entry.key === 'morning-digest')!;
        const firstBlockId = example.definition.blocks[0].id;
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new' }} />, { wrapper: EditorPaneWrapper });
        await screen.pressByTestIdAsync('workflow-editor-add-root-examples');
        await reportCollectionLayout(screen, 'workflow-examples:cards');
        await screen.pressByTestIdAsync('workflow-examples:morning-digest:use');
        expect(screen.findByTestId('workflow-editor-name')?.props.value).toBe('workflows.examples.morningDigest.title');
        expect(screen.findByType(WorkflowEditorBody).props.draftStore.get().blocks).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: firstBlockId }),
        ]));
        // On a phone, Undo stands in the shell's bottom bar, which this harness doesn't draw.
        await act(async () => { screen.findByType(WorkflowEditorBody).props.history.undo(); });
        expect(screen.findByTestId('workflow-editor-name')?.props.value).toBe('');
        expect(screen.findByType(WorkflowEditorBody).props.draftStore.get().blocks).not.toEqual(expect.arrayContaining([
            expect.objectContaining({ id: firstBlockId }),
        ]));
        expectNoWorkflowWrites();
    });
    it('opens a catalog example as an unsaved draft and keeps edits across rerenders', async () => {
        const { WORKFLOW_STARTER_EXAMPLES_V1} = await import('@happier-dev/protocol/workflows/builtins/examples');
        const example = WORKFLOW_STARTER_EXAMPLES_V1.find((entry) => entry.key === 'morning-digest')!;
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'new', exampleKey: example.key }} />,
            { wrapper: EditorPaneWrapper });
        expect(screen.findByTestId('workflow-editor-name')?.props.value).toBe(example.titleKey);
        expectNoWorkflowWrites();
        await act(async () => { screen.changeTextByTestId('workflow-editor-name', 'My morning digest'); });
        await screen.update(<WorkflowEditorHostScreen source={{ kind: 'new', exampleKey: example.key }} />);
        expect(screen.findByTestId('workflow-editor-name')?.props.value).toBe('My morning digest');
    });
    it('opens the definition and triggers nothing when the entry was Edit', async () => {
        const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: DEFINITION_ID }} />, { wrapper: EditorPaneWrapper });
        await act(async () => {});

        expect(screen.findByTestId('workflow-editor-name')?.props.value).toBe('Release check');
        expect(visibleModals()).toHaveLength(0);
        expect(pushSpy()).not.toHaveBeenCalled();
        expectNoWorkflowWrites();
    });

    it('collects declared inputs through the Run-now owner for a Run intent', async () => {
        const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
        const screen = await renderScreen(
            <WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: DEFINITION_ID, intent: 'run' }} />,
            { wrapper: EditorPaneWrapper },
        );
        await act(async () => {});

        // The reviewed revision is what the person sees and runs; the intent does
        // not replace the hydrated draft with a fresh one.
        expect(screen.findByTestId('workflow-editor-name')?.props.value).toBe('Release check');
        const composers = screen.findAllByType(WorkflowRunComposer);
        expect(composers).toHaveLength(1);
        expect(composers[0]?.props.inputs).toMatchObject([{ name: 'topic', required: true }]);
        // A step without a name goes by what it asks for, as on its card.
        expect(composers[0]?.props.preview).toBe('Review the release');
        // A required declared input is blocking, so nothing is admitted yet and
        // no Automation is written.
        expectNoWorkflowWrites();
        expect(pushSpy()).not.toHaveBeenCalled();
    });

    it('keeps Run now on the visible Workflow when a retained editor finishes its Run entry', async () => {
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const releaseId = '00000000-0000-4000-8000-000000000311';
        const buildId = '00000000-0000-4000-8000-000000000312';
        await createWorkflowDefinition({ definitionId: releaseId, definition: savedDefinition().definition, metadata: { title: 'Release check' } });
        await createWorkflowDefinition({ definitionId: buildId, definition: { ...savedDefinition().definition,
            inputs: [{ name: 'branch', valueType: 'string', required: true }] }, metadata: { title: 'Build check' } });
        home.requests.splice(0);

        let queryStarted = false;
        const releaseQuery = createDeferred<void>();
        for (const route of ['GET /v3/automations', 'POST /v3/automations/query']) {
            home.answer(serverId, route, { select: async (input, request) => {
                if (new URL(request.url).searchParams.get('workflowDefinitionId') === releaseId
                    || JSON.stringify(input)?.includes(releaseId)) {
                    queryStarted = true;
                    await releaseQuery.promise;
                }
                return { body: { automations: [], nextCursor: null } };
            } });
        }
        const releaseRef = { kind: 'workflow', params: { id: releaseId, intent: 'run' } };
        const buildRef = { kind: 'workflow', params: { id: buildId } };
        function tabs(showRelease: boolean, buildMounted = true) {
            return <>
                <DestinationInstanceHost tabId="release" ref={releaseRef} pathname={`/workflows/${releaseId}`}
                    focused={showRelease} visible={showRelease} stackOwned>
                    <WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: releaseId, intent: 'run' }} />
                </DestinationInstanceHost>
                <DestinationInstanceHost tabId="build" ref={buildRef} pathname={`/workflows/${buildId}`}
                    focused={!showRelease} visible={!showRelease} stackOwned>
                    {buildMounted ? <WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: buildId }} /> : null}
                </DestinationInstanceHost>
            </>;
        }
        dimensions.width = 1440;
        onTestFinished(() => { dimensions.width = 390; });
        const screen = await renderScreen(tabs(true, false), {
            wrapper: EditorPaneWrapper,
            createNodeMock: node => {
                const child: unknown = node.props.children;
                if (!React.isValidElement<{ testID?: string }>(child) || child.props.testID !== 'workflow-editor-run-now') return null;
                return { getBoundingClientRect: () => ({ left: 600, top: 100, width: 160, height: 40 }),
                    addEventListener: () => {}, removeEventListener: () => {}, focus: () => {} };
            },
        });
        const editor = () => screen.findAllByType(WorkflowEditorBody);
        const openReviews = () => visibleModals().map(modal => 'props' in modal && modal.props?.workflowName);
        try {
            await waitForHomeGovernance(() => expect(queryStarted).toBe(true));
            await waitForHomeGovernance(() => expect(editor()[0]?.props.triggersSection?.props.status).toBe('loading'));
            expect(openReviews()).toEqual([]);
            await screen.update(tabs(false));
            await waitForHomeGovernance(() => expect(editor()).toHaveLength(2));
            await pressTestInstanceAsync(screen.findAllHostsByTestId('workflow-editor-run-now')[1], 'Build check Run now');
            await waitForHomeGovernance(() => expect(openReviews()).toEqual(['Build check']));
            expect(visibleModals()[0]).toMatchObject({ chrome: { anchor: { kind: 'view' } } });
            await act(async () => { releaseQuery.resolve(); });
            await waitForHomeGovernance(() => expect(editor()[0]?.props.triggersSection?.props.status).toBe('ready'));

            expect(openReviews()).toEqual(['Build check']);
            await screen.update(tabs(true));
            await waitForHomeGovernance(() => expect(openReviews()).toEqual(['Release check']));
            await screen.update(tabs(false));
            await waitForHomeGovernance(() => expect(openReviews()).toEqual(['Build check']));
            expectNoWorkflowWrites();
        } finally {
            releaseQuery.resolve();
            await screen.unmount();
        }
    });

    it('starts a Workflow without inputs on the press that opened it, never from its address alone', async () => {
        const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
        const { openWorkflowToRun } = await import('../run/workflowRunPress');
        // A start first asks the Home whether this computer may take it.
        const starts = () => home.requests.filter(request => request.path.startsWith('/v1/machines/machine-1/access'));
        await createWorkflowDefinition({ definitionId: SECOND_DEFINITION_ID, definition: { ...savedDefinition().definition, inputs: [] },
            metadata: { title: 'Second release check' } });
        const source = { kind: 'saved', definitionId: SECOND_DEFINITION_ID, intent: 'run' } as const;

        const linked = await renderScreen(<WorkflowEditorHostScreen source={source} />, { wrapper: EditorPaneWrapper });
        await waitForHomeGovernance(() => expect(linked.findHostByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
        expect(starts()).toEqual([]);
        await linked.unmount();

        openWorkflowToRun({ push: () => {} }, SECOND_DEFINITION_ID);
        const pressed = await renderScreen(<WorkflowEditorHostScreen source={source} />, { wrapper: EditorPaneWrapper });
        await waitForHomeGovernance(() => expect(starts()).toHaveLength(1));
        // Refused, it stays open and says why.
        await waitForHomeGovernance(() => expect(pressed.findHostByTestId('workflow-run-inputs-reason')).not.toBeNull());
        await pressed.unmount();
    });

    it('opens placement from a Home Run command until a Machine and folder are selected', async () => {
        const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
        const { useSavedWorkflowCommands } = await import('../run/useSavedWorkflowCommands');
        storage.setState({ authoringMemory: authoringMemoryDefaults, machines: {} });
        await createWorkflowDefinition({ definitionId: SECOND_DEFINITION_ID, definition: { ...savedDefinition().definition, inputs: [] },
            metadata: { title: 'Second release check' } });
        home.requests.splice(0);
        const commands = await renderHook(() => useSavedWorkflowCommands(false, [`workflow:${SECOND_DEFINITION_ID}`]));
        await act(async () => { await commands.getCurrent().build()[0]!.action(); });
        expect(pushSpy()).toHaveBeenCalledWith({ pathname: '/workflows/[id]', params: { id: SECOND_DEFINITION_ID, intent: 'run' } });
        const screen = await renderScreen(
            <WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SECOND_DEFINITION_ID, intent: 'run' }} />,
            { wrapper: EditorPaneWrapper },
        );
        const chip = (testID: string) => screen.root.findAll((node) => node.props?.testID === testID && typeof node.props?.accessibilityLabel === 'string')[0]?.props;
        await waitForHomeGovernance(() => expect(chip('agent-input-machine-chip')?.expanded).toBe(true));
        expect(chip('agent-input-path-chip')?.disabled).toBe(true);
        expectNoWorkflowWrites();
        expect(home.requests.filter(request => request.path.startsWith('/v1/machines/') && request.path.includes('/access'))).toEqual([]);
    });

    it('opens When it runs for a Schedule intent without creating an Automation', async () => {
        const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
        const source = { kind: 'saved', definitionId: DEFINITION_ID, intent: 'schedule' } as const;
        const screen = await renderScreen(<WorkflowEditorHostScreen source={source} />, { wrapper: EditorPaneWrapper });
        await act(async () => {});

        expect(pushSpy()).not.toHaveBeenCalled();
        expect(whenItRunsOpen(screen)).toBe(true);
        expect(visibleModals()).toEqual([]);
        expectNoWorkflowWrites();

        // A rerender of the same logical source is not a second Schedule.
        await screen.update(<WorkflowEditorHostScreen source={{ ...source }} />);
        await act(async () => {});
        expect(pushSpy()).not.toHaveBeenCalled();
    });

    it('consumes a new saved-row intent when the same mounted route changes definition', async () => {
        const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
        const screen = await renderScreen(
            <WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: DEFINITION_ID, intent: 'schedule' }} />,
            { wrapper: EditorPaneWrapper },
        );
        await act(async () => {});
        expect(whenItRunsOpen(screen)).toBe(true);
        await screen.pressByTestIdAsync('workflow-editor-when-caret');
        expect(whenItRunsOpen(screen)).toBe(false);

        await createWorkflowDefinition({ definitionId: SECOND_DEFINITION_ID, definition: savedDefinition().definition,
            metadata: { title: 'Second release check' } });
        await screen.update(
            <WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: SECOND_DEFINITION_ID, intent: 'schedule' }} />,
        );
        await act(async () => {});

        // A route rerender is not another press, but a different definition is
        // a distinct row action and must reach the Schedule owner once.
        expect(screen.findByTestId('workflow-editor-name')?.props.value).toBe('Second release check');
        expect(whenItRunsOpen(screen)).toBe(true);
        expect(pushSpy()).not.toHaveBeenCalled();
    });

    it('R6b: typing a name validates the draft once per keystroke, in the page body only', async () => {
        const authoringMod = await import('@/sync/domains/workflows/workflowAuthoring');
        const validateSpy = vi.spyOn(authoringMod, 'validateWorkflowEditorDraft');
        const screen = await renderScreen(<WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: DEFINITION_ID }} />,
            { wrapper: EditorPaneWrapper });
        await act(async () => {});

        validateSpy.mockClear();
        for (const nextName of ['Release check a', 'Release check ab', 'Release check abc', 'Release check abcd']) {
            await act(async () => { screen.changeTextByTestId('workflow-editor-name', nextName); });
        }
        expect(validateSpy.mock.calls.filter(([, options]) => options === undefined)).toHaveLength(0);
        expect(validateSpy).toHaveBeenCalledTimes(4);
        validateSpy.mockRestore();
    });
});

it.each([
    { title: 'updates the native GitHub row when the Account links without reading the sources again', placed: false },
    { title: 'reports whether the work computer is held awake while the window is open', placed: true },
])('$title', async ({ placed }) => {
    const { ACTION_INVOKE_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
    const { ActionInvokeInputSchema } = await import('@happier-dev/protocol/actions/actionInvokeInput');
    const { GITHUB_CONNECTED_ACCOUNT_SERVICE } = await import('@happier-dev/plugins-scm-github/connected-account-service');
    const { PLUGIN_MANIFEST: linear } = await import('@happier-dev/plugins-linear/manifest');
    const { QualifiedConnectedAccountProfileV4Schema } = await import('@happier-dev/protocol/connect/qualifiedConnectedAccountsV4');
    const { profileDefaults } = await import('@/sync/domains/profiles/profile');
    const { TRIAGE_LIST_ENTRIES_ACTION_REF_V1, TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1,
        TRIAGE_READ_SESSION_HANDOFF_CHOICES_ACTION_REF_V1, TriageReadSessionHandoffChoicesInputV1Schema } =
        await import('@happier-dev/triage-protocol/v1');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { useAssignmentStartWindow } = await import('@/components/automations/assignment/useAssignmentStartWindow');
    const executor = await import('@/sync/ops/actions/scopedHomeActionExecutor');
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (!accountLifetime) throw new Error('Expected the signed-in Account');
    const { scope } = accountLifetime;
    const machine = createMachineFixture({
        id: 'awake-work-machine', active: true, activeAt: Date.now(), accessClass: 'full', presenceProtocolVersion: 1,
    });
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    let updateGuard: ((keepAwake: 'on' | 'off') => Promise<void>) | undefined;
    if (placed) {
        const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
        const { MachineResourcesPolicyV1Schema } = await import('@happier-dev/protocol/machines/resources/machineResourcesPolicyV1');
        const { createMachineGuardViewFixture } = await import('@/sync/domains/machines/guard/guardViewFixtures');
        const { machineGuardStore } = await import('@/sync/domains/machines/guard/machineGuardStore');
        const row = createPlainMachineRowFixture({ id: machine.id, accountId: scope.accountId, machine });
        home.answer(serverId, `GET /v1/machines/${machine.id}`, { body: { machine: row } });
        home.answer(serverId, `GET /v1/machines/${machine.id}/access`, { body: MachineAccessGrantsListResponseV1Schema.parse({
            machineId: machine.id, custodian: row.access.custodian, access: row.access,
            canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
        }) });
        await publishMachineInventoryForTest(scope, [machine]);
        const baseGuard = createMachineGuardViewFixture();
        let guard = createMachineGuardViewFixture({ policy: { ...baseGuard.policy, keepAwake: 'on' } });
        machineRpc.mockImplementation(async ({ method, payload }) => {
            if (method !== RPC_METHODS.DAEMON_GUARD_WATCH) throw new Error('RPC unavailable in this fixture');
            if (typeof payload === 'object' && payload !== null && 'since' in payload) return new Promise(() => {});
            return { changed: true, since: 0, view: guard };
        });
        onTestFinished(() => {
            machineRpc.mockReset();
        });
        const key = { machineId: machine.id, serverId: scope.serverId, expectedAccountId: scope.accountId };
        let metadataVersion = machine.metadataVersion;
        updateGuard = async keepAwake => {
            const updated = createMachineFixture({
                ...machine, metadataVersion: ++metadataVersion,
                metadata: createMachineMetadataFixture({
                    ...machine.metadata,
                    resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, guard: { keepAwake } }),
                }),
            });
            await act(async () => publishMachineInventoryForTest(scope, [updated]));
            if (guard.keepAwake.holding) return;
            guard = createMachineGuardViewFixture({
                policy: guard.policy,
                state: { ...baseGuard.state, keepAwakeHolding: true },
                keepAwake: { holding: true, workingSessions: 0 },
            });
            await act(async () => machineGuardStore.retryView(key));
        };
    }
    storage.getState().applyProfileForScope(scope, { ...profileDefaults, id: scope.accountId, connectedAccountsV4: [] });
    const github = GITHUB_CONNECTED_ACCOUNT_SERVICE;
    const sourceId = '00000000-0000-4000-8000-000000000428';
    const githubSource = { pluginId: github.pluginId, localId: 'triage' };
    const repository = 'acme/widgets';
    const READ = TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1.localId;
    const LIST = TRIAGE_LIST_ENTRIES_ACTION_REF_V1.localId;
    const FIX = TRIAGE_READ_SESSION_HANDOFF_CHOICES_ACTION_REF_V1.localId;
    const ordinary = executor.scopedHomeActionExecutor(scope);
    const execute = vi.fn(async (...args: Parameters<typeof ordinary>) => {
        if (args[0] !== ACTION_INVOKE_ACTION_ID_V1) return ordinary(...args);
        const { action, input } = ActionInvokeInputSchema.parse(args[1]);
        if (action.localId === READ) return { ok: true as const, result: { kind: 'read', status: 'complete', instances: [
            { v: 1, lifecycle: 'active', configured: { v: 1, instance: { source: githubSource, sourceInstanceId: sourceId },
                localInstanceKey: repository, configuration: { v: 1, token: 'provider-owned' },
                binding: { source: 'native', purpose: 'github-use', service: github } } },
            { v: 1, lifecycle: 'active', configured: { v: 1, instance: {
                source: { pluginId: linear.id, localId: 'triage' }, sourceInstanceId: '00000000-0000-4000-8000-000000000429' },
                localInstanceKey: 'Tools', configuration: { v: 1, token: 'provider-owned' },
                binding: { purpose: 'triage-source', account: { service: { pluginId: linear.id, localId: 'accounts' }, accountId: 'employee' } } } },
        ] } };
        if (action.localId === LIST) return { ok: true as const, result: { v: 1, configuredSources: [{
            sourceInstanceId: sourceId, configurationRowId: 'configured-github', source: githubSource, available: true,
            scope: { unit: { singularLabel: 'Repository', pluralLabel: 'Repositories' },
                projection: { kind: 'page', status: 'complete', selection: { kind: 'selected', unitIds: [repository] },
                    units: [{ id: repository, label: repository }] } },
        }] } };
        if (action.localId === FIX) {
            const { assignmentRepositories } = TriageReadSessionHandoffChoicesInputV1Schema.parse(input);
            return { ok: true as const, result: { v: 1, kind: 'choices', actions: [], defaultActionId: null,
                ...(assignmentRepositories?.length ? { assignment: {
                    placements: placed ? [{ sourceId, serverId: scope.serverId, machineId: machine.id, directory: '/repo/widgets' }] : [],
                    responders: [],
                } } : {}) } };
        }
        throw new Error('Unexpected contributed Action: ' + action.localId);
    });
    const transport = vi.spyOn(executor, 'scopedHomeActionExecutor')
        .mockReturnValue(Object.assign(execute, { confirmed: ordinary.confirmed, prepare: ordinary.prepare }));
    onTestFinished(() => { transport.mockRestore(); });

    const window = await renderHook(() => useAssignmentStartWindow(accountLifetime));
    const present = (you: string | null, kind: string) => expect(window.getCurrent()).toMatchObject({
        status: 'ready', sources: expect.arrayContaining([expect.objectContaining({ id: sourceId, you,
            unavailable: expect.objectContaining({ failure: expect.objectContaining({ kind }) }) })]),
    });
    await waitForHomeGovernance(() => present(null, 'connectedAccountRequired'));
    const readCount = execute.mock.calls.length;
    const profile = QualifiedConnectedAccountProfileV4Schema.parse({
        ref: { service: github, accountId: 'viewer' }, displayName: 'Octavia', status: 'connected',
        authenticationModeId: 'manual', revisionSemantics: 'revisioned', credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz',
        configurationReady: true, configurationRevision: null, scopes: [], providerIdentity: { accountId: 'viewer' },
    });
    await act(async () => storage.getState().applyProfileForScope(scope, { ...storage.getState().profile, connectedAccountsV4: [profile] }));
    if (!updateGuard) {
        await waitForHomeGovernance(() => present('Octavia', 'placeUnclear'));
        expect(window.getCurrent()).toMatchObject({ sources: [expect.objectContaining({ id: sourceId })] });
        expect(execute.mock.calls).toHaveLength(readCount);
    } else {
        const facts = (computerStaysAwake: boolean) => expect(window.getCurrent()).toMatchObject({
            status: 'ready', project: { machineId: machine.id }, computerStaysAwake,
        });
        await waitForHomeGovernance(() => expect(window.getCurrent()).toMatchObject({ status: 'ready', project: { machineId: machine.id } }));
        facts(false);
        await updateGuard('on');
        await waitForHomeGovernance(() => facts(true));
        await updateGuard('off');
        await waitForHomeGovernance(() => facts(false));
        await updateGuard('on');
        await waitForHomeGovernance(() => facts(true));
        await act(async () => publishMachineInventoryForTest(scope, [{ ...machine, active: false, activeAt: machine.activeAt + 1 }]));
        await waitForHomeGovernance(() => facts(false));
    }
    await window.unmount();
});

it('reopens one assignment Automation with both sources and the editor’s saved changes', async () => {
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { createWorkflowAutomationHttpBoundary } = await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
    const { loadAssignmentAutomation, loadAssignmentSource, saveAssignmentAutomation } =
        await import('@/components/automations/editor/assignmentAutomationActions');
    const { addWorkflowTrigger, updateWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (!accountLifetime) throw new Error('Expected the signed-in Account');

    const { applyAssignmentStart, assignmentStartTriggerId } = await import('@/components/automations/assignment/assignmentStartActions');
    const { readOrCreateAssignmentWorkflow } = await import('@/components/automations/editor/readOrCreateAssignmentWorkflow');
    const { useAssignmentStart } = await import('@/components/automations/assignment/useAssignmentStart');
    const { ASSIGNMENT_FIX_RESPONDER_ROLE_ID_V1 } = await import('@happier-dev/protocol/workflows/builtins/examples');
    const { buildAgentTargetKeyV2 } = await import('@happier-dev/plugin-sdk/agents');
    const { AutomationEventSourceStatusV1Schema } = await import('@happier-dev/protocol/automations/automationEventSourceStatusV1');
    const { GITHUB_CONNECTED_ACCOUNT_SERVICE } = await import('@happier-dev/plugins-scm-github/connected-account-service');
    const { WorkflowRoleOverridesV1Schema } = await import('@happier-dev/protocol/workflows/workflowRoleOverridesV1');
    const responderId = buildAgentTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } });
    const roleOverrides = WorkflowRoleOverridesV1Schema.parse([{ roleId: ASSIGNMENT_FIX_RESPONDER_ROLE_ID_V1, engine: { agentTargetKey: responderId } }]);
    const workflowTitle = 'Review assignments';
    const options = { accountLifetime, title: workflowTitle };
    expect(await readOrCreateAssignmentWorkflow(options)).toBeNull();
    const starter = await readOrCreateAssignmentWorkflow({ ...options, create: true });
    if (!starter) throw new Error('Expected the assignment Workflow');
    const { workflow } = starter;
    const project = { machineId: 'machine-1', directory: '/repo/project' };
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const machine = createMachineFixture({
        id: project.machineId, accessClass: 'full', active: true, activeAt: Date.now(), presenceProtocolVersion: 1,
    });
    const row = createPlainMachineRowFixture({ id: machine.id, accountId: accountLifetime.scope.accountId, machine });
    home.answer(serverId, `GET /v1/machines/${machine.id}`, { body: { machine: row } });
    home.answer(serverId, `GET /v1/machines/${machine.id}/access`, { body: MachineAccessGrantsListResponseV1Schema.parse({
        machineId: machine.id, custodian: row.access.custodian, access: row.access,
        canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
    }) });
    await publishMachineInventoryForTest(accountLifetime.scope, [machine]);
    const automation = createWorkflowAutomationHttpBoundary();
    const automationRoutes = ['POST /v3/automations/query', 'GET /v3/automations', 'POST /v3/automations'];
    const answerAutomation = (route: string) => home.answer(serverId, route, { select: async (_input, request) => {
        const response = await automation.handle(new URL(request.url), request.init);
        if (!response) throw new Error('Expected an Automation HTTP request');
        if (route === 'POST /v3/automations' && response.ok) {
            for (const id of automation.rows.keys()) {
                answerAutomation(`GET /v3/automations/${id}`);
                answerAutomation(`PUT /v3/automations/${id}`);
            }
        }
        return { status: response.status, body: await response.json() };
    } });
    for (const route of automationRoutes) answerAutomation(route);

    const editorOptions = { accountLifetime, context: { surface: 'ui', interactivePresentation: 'unavailable' } } as const;
    const source = (id: string, pluginId: string) => {
        const triggerId = assignmentStartTriggerId(workflow, id);
        const eventRef = { pluginId, localId: 'assignment' };
        const materialization = { pluginId, machineId: project.machineId, materializationId: 'local-assignment-plugin' };
        const trigger = {
            kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId: `${pluginId}-inbox`,
            sourceContractVersion: 1, sourceConfig: { team: 'Tools' }, displayLabel: 'Tools',
            observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: materialization },
            filter: null, maximumObservationAgeMs: null,
        } as const;
        return { triggerId, trigger };
    };
    const github = source('github', GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId);
    const tracker = source('tracker', 'example.tracker');
    const initial = await loadAssignmentAutomation(workflow, editorOptions);
    expect(initial.set).toBeNull();

    const choices = { workflow, project, roleOverrides, accountLifetime };
    const windowSources: Parameters<typeof useAssignmentStart>[0]['sources'] = [
        { id: 'github', sourceName: 'GitHub', place: 'Tools', kind: 'unavailable', pluginId: GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId,
            failure: { kind: 'assignmentUnavailable' } },
        { id: 'tracker', sourceName: 'Tracker', place: 'Tools', kind: 'unavailable', pluginId: 'example.tracker',
            failure: { kind: 'assignmentUnavailable' } },
    ];
    const open = () => renderHook(() => useAssignmentStart({
        accountLifetime, workflowTitle, sources: windowSources, computer: { machineId: machine.id, name: 'Watcher' },
        project: null, responders: [], defaultAtOnce: 1,
    }));
    const withoutLimit = await addWorkflowTrigger({
        workflow, project, trigger: github.trigger, roleOverrides,
    }, { ...editorOptions, newTriggerId: github.triggerId });
    expect(withoutLimit.set).not.toHaveProperty('maxActiveRuns');
    const beforeLimit = await open();
    await waitForHomeGovernance(() => expect(beforeLimit.getCurrent()).toMatchObject({
        state: { status: 'ready' }, on: true,
    }));
    expect(beforeLimit.getCurrent().atOnce).toBeNull();
    const disabledWithoutLimit = await beforeLimit.getCurrent().apply({ on: false, atOnce: 1, responderId: null, sources: {} });
    expect(disabledWithoutLimit).toMatchObject({ kind: 'saved', set: { enabled: false, maxActiveRuns: null } });
    if (disabledWithoutLimit.kind !== 'saved' || !disabledWithoutLimit.set) throw new Error('Expected the disabled Automation');
    await beforeLimit.unmount();

    const saved = await saveAssignmentAutomation({
        workflow, previousSet: disabledWithoutLimit.set, enabled: true, project,
        maxActiveRuns: 2, roleOverrides,
        sources: [{ kind: 'add', ...tracker }],
    }, editorOptions);
    expect(saved.kind, JSON.stringify(saved)).toBe('saved');
    if (saved.kind !== 'saved' || !saved.set) throw new Error('Expected the saved Automation');
    expect(automation.rows.size).toBe(1);
    expect(automation.rows.get(saved.set.automationId)?.maxConcurrentRuns).toBe(2);

    const beforeEdit = await open();
    await waitForHomeGovernance(() => expect(beforeEdit.getCurrent()).toMatchObject({
        state: { status: 'ready' }, on: true, atOnce: 2, responderId,
        sources: [{ id: 'github', on: true }, { id: 'tracker', on: true }],
    }));
    expect.soft(beforeEdit.getCurrent()).toMatchObject({ problem: null });
    await act(async () => {
        await publishMachineInventoryForTest(accountLifetime.scope, [{
            ...machine, active: false, activeAt: machine.activeAt + 1,
        }]);
    });
    expect.soft(beforeEdit.getCurrent()).toMatchObject({
        on: true, problem: { kind: 'machine_offline', sentence: expect.any(String) },
    });
    await act(async () => {
        await publishMachineInventoryForTest(accountLifetime.scope, [{
            ...machine, revokedAt: machine.activeAt + 2, active: false, activeAt: machine.activeAt + 2,
        }]);
    });
    expect.soft(beforeEdit.getCurrent()).toMatchObject({
        on: true, problem: { kind: 'machine_unavailable', sentence: expect.any(String) },
    });
    await act(async () => {
        await publishMachineInventoryForTest(accountLifetime.scope, [{ ...machine, activeAt: machine.activeAt + 3 }]);
    });
    expect.soft(beforeEdit.getCurrent()).toMatchObject({ problem: null });

    const savedAutomation = automation.rows.get(saved.set.automationId);
    const savedTrigger = savedAutomation?.triggers.find(row => row.id === github.triggerId);
    if (!savedAutomation || savedTrigger?.kind !== 'pluginEvent') throw new Error('Expected the saved GitHub trigger');
    const sourceStatus = AutomationEventSourceStatusV1Schema.parse({
        automationId: saved.set.automationId, triggerId: savedTrigger.id, triggerRevision: savedTrigger.revision,
        eventRef: savedTrigger.eventRef, sourceSelectorId: savedTrigger.sourceSelectorId,
        reporterMaterializationRef: github.trigger.observationTransport.watcherMaterializationRef,
        reporterSourceCustody: { kind: 'development', registeredRootId: 'assignment-plugin' },
        state: 'attention', code: 'credentialRevoked', revision: 1,
        observedCount: 0, admittedCount: 0, skippedCount: 0, lastObservedAt: null, lastDispositionAt: null, nextRetryAt: null,
    });
    const { createAutomationDefinitionFromDetail } = await import('@/sync/domains/automations/automationDefinitionProjection');
    const { storage } = await import('@/sync/domains/state/storage');
    // Publish the saved observer status to the same catalog the Automation list reads.
    await act(async () => {
        storage.getState().applyAutomations([createAutomationDefinitionFromDetail({
            ...savedAutomation, triggers: savedAutomation.triggers.map(row =>
                row.id === savedTrigger.id ? { ...savedTrigger, sourceStatus } : row),
        })], null);
    });
    expect(beforeEdit.getCurrent()).toMatchObject({
        on: true, problem: { kind: 'credentialRevoked', sentence: expect.any(String),
            remediation: { kind: 'selectAccount', service: GITHUB_CONNECTED_ACCOUNT_SERVICE }, remediationLabel: expect.any(String) },
    });
    await act(async () => {
        storage.getState().applyAutomations([createAutomationDefinitionFromDetail(savedAutomation)], null);
    });
    expect(beforeEdit.getCurrent()).toMatchObject({ on: true, problem: null });
    await beforeEdit.unmount();

    const edited = await updateWorkflowTrigger({
        automationId: saved.set.automationId, triggerId: github.triggerId, expectedRevision: saved.set.revision,
        patch: { enabled: false, maxActiveRuns: 4 },
    }, editorOptions);
    const reopened = await loadAssignmentAutomation(workflow, editorOptions);
    expect(reopened.set).toMatchObject({
        automationId: saved.set.automationId, revision: edited.set.revision, maxActiveRuns: 4,
        triggers: [
            { id: github.triggerId, enabled: false, eventRef: github.trigger.eventRef },
            { id: tracker.triggerId, enabled: true, eventRef: tracker.trigger.eventRef },
        ],
    });
    const first = await open();
    await waitForHomeGovernance(() => expect(first.getCurrent()).toMatchObject({
        state: { status: 'ready' }, workflowRoute: starter.workflowRoute, on: true, atOnce: 4,
        sources: [{ id: 'github', on: false }, { id: 'tracker', on: true }],
    }));
    const off = await first.getCurrent().apply({ on: false, atOnce: 1, responderId: null, sources: {} });
    expect(off).toMatchObject({ kind: 'saved', set: { automationId: saved.set.automationId, enabled: false, maxActiveRuns: 4 } });
    await first.unmount();
    const second = await open();
    await waitForHomeGovernance(() => expect(second.getCurrent()).toMatchObject({
        state: { status: 'ready' }, on: false, atOnce: 4, responderId,
        sources: [{ id: 'github', on: false }, { id: 'tracker', on: true }],
    }));
    const on = await second.getCurrent().apply({ on: true, atOnce: 4, responderId, sources: {} });
    expect(on).toMatchObject({ kind: 'saved', set: { automationId: saved.set.automationId, enabled: true, maxActiveRuns: 4, context: { roleOverrides },
        triggers: [{ id: github.triggerId, enabled: false }, { id: tracker.triggerId, enabled: true }] } });
    const partialOn = await second.getCurrent().apply({ on: true, atOnce: 4, responderId, sources: { github: true } });
    expect(partialOn).toMatchObject({ kind: 'partly', failures: [{ id: 'github', sentence: expect.any(String), remediation: null }] });
    await second.unmount();

    if (on.kind !== 'saved' || !on.set) throw new Error('Expected the same Automation to resume');
    const retryMissing = (set: NonNullable<Parameters<typeof applyAssignmentStart>[0]['set']>) => applyAssignmentStart({
        ...choices, set, input: { on: true, atOnce: 4, responderId: null, sources: { tracker: true, linear: true } },
        sources: [
            { id: 'tracker', sourceName: 'Tracker', place: 'Tools', kind: 'unavailable', pluginId: 'example.tracker',
                failure: { kind: 'assignmentUnavailable' } },
            { id: 'linear', sourceName: 'Linear', place: 'Engineering', kind: 'unavailable', pluginId: 'example.linear',
                failure: { kind: 'unavailable', code: 'webhook_endpoint_unavailable', reason: 'route_unavailable' } },
        ],
    });
    const partial = await retryMissing(on.set);
    expect(partial).toMatchObject({ kind: 'partly', set: { revision: on.set.revision },
        failures: [{ id: 'linear', failure: { reason: 'route_unavailable' } }] });
    if (partial.kind !== 'partly' || !partial.set) throw new Error('Expected the working source to stay saved');
    expect(await retryMissing(partial.set)).toEqual(partial);

    const retained = await loadAssignmentSource(saved.set.automationId, tracker.triggerId, editorOptions);
    expect(retained?.definition).toMatchObject({ sourceInstanceId: tracker.trigger.sourceInstanceId });

    // Both triggers were deleted in Workflows; the set itself stays enabled.
    automation.rows.set(saved.set.automationId, { ...automation.rows.get(saved.set.automationId)!, triggers: [] });
    expect((await loadAssignmentAutomation(workflow, editorOptions)).set).toMatchObject({ enabled: true, triggers: [] });
    const withoutTriggers = await open();
    await waitForHomeGovernance(() => expect(withoutTriggers.getCurrent()).toMatchObject({
        state: { status: 'ready' }, atOnce: 4, responderId,
        sources: [{ id: 'github', on: false }, { id: 'tracker', on: false }],
    }));
    expect(withoutTriggers.getCurrent().on, 'on with every trigger deleted').toBe(false);
    await withoutTriggers.unmount();
});


it('collects only open issues assigned to the viewer from the visible connections', async () => {
    const { collectAssignmentExamples } = await import('@/components/automations/assignment/assignmentWindowSources');
    const github = { pluginId: 'happier.scm.forge.github', localId: 'issues' };
    const linear = { pluginId: 'happier.linear', localId: 'issues' };
    const row = (id: string, kindId: string, sourceInstanceId: string, assigned: boolean) => ({
        entryRef: { source: sourceInstanceId === 'linear' ? linear : github, kindId, collisionScope: 'repo', entryId: id },
        lane: '1-open' as const,
        observation: { sourceInstanceId, outcome: {
            kind: 'present' as const,
            locator: { displayPath: sourceInstanceId === 'linear' ? 'SHOP-' + id : 'octo/shop#' + id },
            snapshot: { title: 'Issue ' + id }, viewer: { involvement: assigned ? ['assignee'] : [] },
        } },
        otherObservations: [],
    });
    const sourceIds = new Set(['github', 'linear']);
    expect(collectAssignmentExamples([
        row('25', 'pull-request', 'github', true), row('23', 'issue', 'other', true),
        row('22', 'issue', 'github', false), row('26', 'issue', 'github', true),
        { ...row('27', 'issue', 'github', true), lane: '2-done' },
        row('18', 'issue', 'linear', true), row('19', 'issue', 'linear', true),
        row('20', 'issue', 'linear', true), row('21', 'issue', 'linear', true),
    ], sourceIds)).toEqual([
        { id: expect.any(String), sourceId: 'github', label: '#26', title: 'Issue 26' },
        { id: expect.any(String), sourceId: 'linear', label: 'SHOP-18', title: 'Issue 18' },
        { id: expect.any(String), sourceId: 'linear', label: 'SHOP-19', title: 'Issue 19' },
        { id: expect.any(String), sourceId: 'linear', label: 'SHOP-20', title: 'Issue 20' },
    ]);
    expect(collectAssignmentExamples([], sourceIds)).toEqual([]);
});

describe('changing a saved Event start', () => {
    const created = { pluginId: 'happier.triage', localId: 'task-created' };
    const labeled = { pluginId: 'happier.triage', localId: 'task-labeled' };
    const ready = { pluginId: 'happier.triage', localId: 'task-ready' };
    const assigned = { pluginId: 'happier.linear', localId: 'automation/issue-assigned-v1' };
    const taskPayload = taskEvents[ready.localId]!.declaration.payloadSchema;
    const labeledPayload = taskEvents[labeled.localId]!.declaration.payloadSchema;
    const issuePayload: PluginJsonSchemaV2 = { type: 'object', properties: { issue: { type: 'object', properties: { id: { type: 'string' } } } } };
    const reference = (event: typeof created, ...path: string[]) => ({ kind: 'trigger_event' as const, event, path });
    const trigger = (eventRef: typeof created) => ({ kind: 'pluginEvent', enabled: true, eventRef,
        sourceInstanceId: 'saved-source', sourceContractVersion: 1, displayLabel: 'Saved source', sourceConfig: { v: 1 },
        maximumObservationAgeMs: null, filter: null, observationTransport: {
            kind: 'checkpointedPull', watcherMaterializationRef: {
                pluginId: eventRef.pluginId, machineId: 'machine-1', materializationId: 'installation',
            },
        } } as const);

    async function open(events: typeof created[], references: ReturnType<typeof reference>[][]) {
        const { createWorkflowAutomationHttpBoundary, createWorkflowAutomationDetailFixture, createWorkflowAutomationTriggerDetailFixture } =
            await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
        const { WorkflowTriggerSentenceLines } = await import('../triggers/WorkflowTriggerSentenceLines');
        const { TriggerPluginEventRows } = await import('../triggers/TriggerPluginEventRows');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the editor Account');
        const machine = createMachineFixture({ id: 'machine-1', accessClass: 'full', active: true, activeAt: Date.now() });
        const machineRow = createPlainMachineRowFixture({ id: machine.id, accountId: lifetime.scope.accountId, machine });
        home.answer(serverId, `GET /v1/machines/${machine.id}`, { body: { machine: machineRow } });
        home.answer(serverId, `GET /v1/machines/${machine.id}/access`, { body: MachineAccessGrantsListResponseV1Schema.parse({
            machineId: machine.id, custodian: machineRow.access.custodian, access: machineRow.access,
            canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
        }) });
        await publishMachineInventoryForTest(lifetime.scope, [machine]);
        const automationId = '00000000-0000-4000-8000-000000000311';
        const ids = events.map((_, i) => AutomationTriggerIdSchema.parse(`00000000-0000-4000-8000-00000000032${i}`));
        const declarations = [
            { event: created, payloadSchema: taskPayload }, { event: ready, payloadSchema: taskPayload },
            { event: labeled, payloadSchema: labeledPayload }, { event: assigned, payloadSchema: issuePayload },
        ];
        const automation = createWorkflowAutomationHttpBoundary();
        const initial = createWorkflowAutomationDetailFixture({ id: automationId, revision: 1, workflowDefinitionId: SECOND_DEFINITION_ID });
        automation.rows.set(automationId, { ...initial,
            triggers: events.map((event, i) => ({
                ...createWorkflowAutomationTriggerDetailFixture(automationId, { triggerId: ids[i]!, trigger: trigger(event) }),
                payloadSchema: declarations.find(declaration => declaration.event === event)?.payloadSchema ?? null,
            })) });
        for (const route of ['POST /v3/automations/query', 'GET /v3/automations', `GET /v3/automations/${automationId}`]) {
            home.answer(serverId, route, { select: async (_input, request) => {
                const response = await automation.handle(new URL(request.url), request.init);
                if (!response) throw new Error('Expected an Automation HTTP request');
                return { status: response.status, body: await response.json() };
            } });
        }
        await createWorkflowDefinition({ definitionId: SECOND_DEFINITION_ID, metadata: { title: 'Event change' },
            definition: createWorkflowDefinitionFixture({ blocks: references.map((input, i) => ({
                kind: 'code', id: `check-${i}`, code: 'return input[0]', input,
            })) }) });
        const screen = await renderScreen(<WorkflowEditorHostScreen accountLifetime={lifetime}
            source={{ kind: 'saved', definitionId: SECOND_DEFINITION_ID }} />, { wrapper: EditorPaneWrapper });
        onTestFinished(async () => { await screen.unmount(); });
        const body = () => screen.findByType<typeof WorkflowEditorBody>(WorkflowEditorBody).props;
        await waitForHomeGovernance(() => expect(body().draftStore.get().name).toBe('Event change'));
        await act(async () => { body().onChangeView('sentence'); });
        const rowKey = `saved:${ids[0]}`;
        const detailId = `workflow-editor-sentence-trigger:${rowKey}-detail`;
        const configId = `workflow-editor-trigger:${rowKey}-configure-event`;
        await waitForHomeGovernance(() => expect(screen.findByTestId(detailId)).not.toBeNull());
        await waitForHomeGovernance(() => expect(body().triggerEvents).toEqual(
            declarations.filter(({ event }) => events.includes(event)),
        ));
        const select = async (event: typeof created) => {
            const lines = screen.findAllByType(WorkflowTriggerSentenceLines).flatMap(node => node.props.lines);
            const row = lines.find(line => line.key === rowKey);
            if (!row) throw new Error('Expected the saved Event sentence');
            await act(async () => { row.onSelectStart(`event:${event.pluginId}/${event.localId}`); });
        };
        const complete = async (event: typeof created, payloadSchema: PluginJsonSchemaV2) => {
            const rows = screen.findAllByType(TriggerPluginEventRows).find(node => node.props.testID === `workflow-editor-trigger:${rowKey}`);
            if (!rows) throw new Error('Expected the trigger detail to be open');
            await act(async () => { rows.props.onChange({ kind: 'pluginEvent', value: trigger(event), payloadSchema }); });
        };
        return { body, screen, select, detailId, configId, complete };
    }

    it('moves Task values to Task ready and undoes the change with the other starts intact', async () => {
        const { body, screen, select, detailId, complete } = await open([created, labeled, assigned], [
            [reference(created, 'task', 'taskId')], [reference(labeled, 'labels')], [reference(assigned, 'issue', 'id')],
        ]);
        const inputs = () => body().draftStore.get().blocks.map(block => block.kind === 'code' ? block.input : null);
        const before = inputs();
        await select(ready);
        await screen.pressByTestIdAsync(detailId);
        await complete(ready, taskPayload);
        expect(inputs()).toEqual([[reference(ready, 'task', 'taskId')], before[1], before[2]]);
        await act(async () => { body().history?.undo(); });
        expect(inputs()).toEqual(before);
    });

    it('marks a value the replacement Event does not provide before Save', async () => {
        const { body, screen, select, detailId, complete } = await open([labeled], [
            [reference(labeled, 'task', 'taskId')], [reference(labeled, 'labels')],
        ]);
        await select(ready);
        await screen.pressByTestIdAsync(detailId);
        await complete(ready, taskPayload);
        await act(async () => { body().onChangeView('flow'); });
        expect(screen.findByTestId('workflow-editor-flow-node-check-0-issue')).toBeNull();
        expect(screen.findByTestId('workflow-editor-flow-node-check-1-issue')?.props.accessibilityRole).toBe('alert');
        expect(screen.getTextContent()).toContain('workflows.issue.triggerFieldMissing(field=Labels)');
        await act(async () => { body().onChangeView('steps'); });
        const { WorkflowBlockListEditor } = await import('../editor/WorkflowBlockListEditor');
        const steps = screen.findAllByType(WorkflowBlockListEditor)[0];
        if (!steps) throw new Error('Expected the Code step list');
        await act(async () => steps.props.onCustomize('check-1', React.createRef()));
        await screen.pressByTestIdAsync('workflow-editor-step-io-tabs:input');
        expect(screen.findByTestId('workflow-editor-step-io-code-0-issue')?.props.children)
            .toBe('workflows.issue.triggerFieldMissing(field=Labels)');
    });

    it('lists the labels declared by the real Task labels changed Event', async () => {
        const { screen, detailId } = await open([labeled], [[reference(labeled, 'labels')]]);
        await screen.pressByTestIdAsync(detailId);
        const inputTab = `${detailId}-step-io-tabs:input`;
        if (screen.findByTestId(inputTab)) await screen.pressByTestIdAsync(inputTab);
        const { Item } = await import('@/components/ui/lists/Item');
        expect(screen.findAllByType(Item).some(item => item.props.title === 'Labels')).toBe(true);
    });

    it('opens fresh Source setup when a saved Event is replaced by another Event', async () => {
        const { PluginEventAutomationEditor } = await import('@/components/automations/editor/PluginEventAutomationEditor');
        const { screen, select, detailId, configId } = await open([created], [[reference(created, 'task', 'taskId')]]);
        await select(ready);
        await screen.pressByTestIdAsync(detailId);
        await screen.pressByTestIdAsync(configId);
        await waitForHomeGovernance(() => expect(screen.findAllByType(PluginEventAutomationEditor).map(node => ({
            event: node.props.initialEventRef, seed: node.props.seed,
        }))).toEqual([{ event: ready, seed: null }]));
    });
});
