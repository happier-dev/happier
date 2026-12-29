import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { resolveCollectionSpacesV1 } from '@happier-dev/protocol/collections/spaces/collectionSpacesV1';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installShippedNativeFrameScheduler } from '@/dev/testkit/legend/shippedNativeLegendRuntime';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { authoringMemoryDefaults } from '@/sync/store/domains/authoringMemory';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

/** Run now in the Workflow library: the start sheet over the page. An accepted start is WorkflowSavedStart's test. */

const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
vi.mock('expo-crypto', async () => ({ randomUUID: (await import('node:crypto')).randomUUID }));
const windowSize = vi.hoisted(() => ({ width: 800, height: 900, scale: 1, fontScale: 1 }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' },
    { Dimensions: { get: () => windowSize }, useWindowDimensions: () => windowSize }));
// No host layout: the page's own tracker places the windowed library at the top of its viewport, and the native list draws its rows.
vi.mock('@/components/widgets/nearViewport', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/components/widgets/nearViewport')>();
    return { ...original, createScrollViewNearViewportTracker: (...args: Parameters<typeof original.createScrollViewNearViewportTracker>) => ({
        ...original.createScrollViewNearViewportTracker(...args), measureSpan: async () => ({ top: 0 }) }) };
});
vi.mock('@legendapp/list/react-native', async (original) => (await import('@/dev/testkit/mocks/legendList'))
    .createCapturingLegendListMock({ original: await original<Record<string, unknown>>() }).module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
// The DOM menu SDK is outside the native renderer; Modal state stays real.
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
// Leave the start's own decisions real; only the computer's RPC is unavailable.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>(),
    machineRpcWithServerScope: async () => { throw new Error('Machine RPC unavailable in this fixture'); },
}));
// React Test Renderer has no DOM anchor or portal.
vi.mock('@/components/ui/popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal,
        { maxHeight: 800, maxWidth: 520, placement: 'bottom' }));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
beforeAll(loadSyncSingletonForTests);
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { selectCollectionSpace } = await import('@/sync/domains/session/listing/sessionListSpaces');
const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { ModalProvider, useModal } = await import('@/modal/ModalProvider');
const { WorkflowRunComposer } = await import('../run/WorkflowRunComposer');
const { WorkflowsLibraryHome } = await import('./WorkflowsLibraryHome');

const WITH_INPUT = '00000000-0000-4000-8000-000000000401';
const WITHOUT_INPUT = '00000000-0000-4000-8000-000000000402';
let previousAppliedSnapshot = getAppliedActiveServerSnapshot();
let previousRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();
let modal: ReturnType<typeof useModal>;
function ObserveModals() { modal = useModal(); return null; }
const sheets = () => modal.state.modals.filter(entry => 'visible' in entry && entry.visible === true);
function Wrapper({ children }: React.PropsWithChildren) {
    return <AppPaneProvider><ModalProvider><ObserveModals />{children}</ModalProvider></AppPaneProvider>;
}
/** A start first asks the Home whether this computer may take it. */
const starts = () => home.requests.filter(request => request.path.startsWith('/v1/machines/machine-1/access'));

beforeEach(async () => {
    previousAppliedSnapshot = getAppliedActiveServerSnapshot();
    previousRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();
    await home.reset();
    const serverId = await home.addHome({ name: 'Library starts', serverUrl: 'https://library-starts.test', accountId: 'account-a' });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    installShippedNativeFrameScheduler();
    storage.setState({ profileScope: { serverId, accountId: 'account-a' }, settingsScope: { serverId, accountId: 'account-a' },
        settingsVersion: 1, isDataReady: true, isSessionDraftsReady: true, settings: settingsDefaults,
        authoringMemory: { ...authoringMemoryDefaults, recentMachinePaths: [{ machineId: 'machine-1', path: '/repo/project' }] },
        machines: { 'machine-1': createMachineFixture({ id: 'machine-1' }) }, machineListByServerId: {} });
    // The page lists nothing before the person's space is known.
    const defaultSpace = resolveCollectionSpacesV1(storage.getState().settings.collectionSpacesV1, 'workflow')[0]!;
    await selectCollectionSpace({ serverId, accountId: 'account-a' }, 'workflow', defaultSpace.id);
    home.answer(serverId, '/v3/automations', { body: { automations: [], nextCursor: null } });
    const definition = createWorkflowDefinitionFixture({
        inputs: [{ name: 'topic', valueType: 'string', required: true }],
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
        blocks: [{ kind: 'step', id: 'review', document: { text: 'Review the release', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
    });
    await createWorkflowDefinition({ definitionId: WITH_INPUT, definition, metadata: { title: 'Release check' } });
    await createWorkflowDefinition({ definitionId: WITHOUT_INPUT, definition: { ...definition, inputs: [] }, metadata: { title: 'Nightly check' } });
    home.requests.splice(0);
    router.spies.push.mockClear();
});
afterEach(async () => {
    await standardCleanup();
    await home.reset();
    publishAppliedActiveServerSnapshot(previousAppliedSnapshot, previousRuntimeAvailable);
});

async function pressRunNow(definitionId: string) {
    const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
    const row = () => screen.findAll(node => node.props.testID === `workflows-home:row:${definitionId}` && Array.isArray(node.props.secondaryActions))[0];
    await waitForHomeGovernance(() => expect(row()).toBeDefined());
    const anchor = { getBoundingClientRect: () => ({ left: 600, top: 100, width: 28, height: 28 }), isConnected: true, focus: () => {} };
    const press = () => act(async () => { row()!.props.onSecondaryAction('run', { anchorRef: { current: anchor } }); });
    await press();
    return { screen, press, anchor };
}

it('asks for the inputs in a sheet at the pressed control and starts nothing when it is closed', async () => {
    const { screen, press, anchor } = await pressRunNow(WITH_INPUT);
    await waitForHomeGovernance(() => expect(screen.findAllByType(WorkflowRunComposer)).toHaveLength(1));
    expect(screen.findByType(WorkflowRunComposer).props).toMatchObject({ workflowName: 'Release check', inputs: [{ name: 'topic' }],
        machineId: 'machine-1', directory: '/repo/project' });
    expect(sheets()).toHaveLength(1);
    expect(sheets()[0]).toMatchObject({ chrome: { anchor: { kind: 'view', ref: { current: anchor } } } });
    expect(router.spies.push).not.toHaveBeenCalled();

    await act(async () => { modal.hideModal(sheets()[0]!.id); });
    await waitForHomeGovernance(() => expect(sheets()).toEqual([]));
    expect(starts()).toEqual([]);
    expect(router.spies.push).not.toHaveBeenCalled();
    expect(screen.findByTestId(`workflows-home:row:${WITH_INPUT}`)).not.toBeNull();

    await press();
    await waitForHomeGovernance(() => expect(sheets()).toHaveLength(1));
});

it('starts on the press when nothing is left to choose, and keeps a refused start in the sheet to repeat', async () => {
    const { screen } = await pressRunNow(WITHOUT_INPUT);
    await waitForHomeGovernance(() => expect(starts()).toHaveLength(1));
    await waitForHomeGovernance(() => expect(screen.findHostByTestId('workflow-run-inputs-reason')).not.toBeNull());
    expect(sheets()).toHaveLength(1);
    expect(router.spies.push).not.toHaveBeenCalled();
    // It never starts by itself again; the person repeats it.
    expect(starts()).toHaveLength(1);
    await waitForHomeGovernance(() => expect(screen.findHostByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync('workflow-run-inputs-run');
    await waitForHomeGovernance(() => expect(starts()).toHaveLength(2));
    expect(router.spies.push).not.toHaveBeenCalled();
});

it('opens the same sheet for a Workflow of a named Home, as a Board card presses it', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const { useWorkflowPressedStart } = await import('../run/useWorkflowPressedStart');
    let pressed!: ReturnType<typeof useWorkflowPressedStart>;
    function Card() { pressed = useWorkflowPressedStart(); return <>{pressed.startSheet}</>; }
    const screen = await renderScreen(<Card />, { wrapper: Wrapper });
    let settled = false;
    await act(async () => { void pressed.start({ workflow: { kind: 'saved', definitionId: WITH_INPUT }, serverId }).then(() => { settled = true; }); });
    await waitForHomeGovernance(() => expect(screen.findAllByType(WorkflowRunComposer)).toHaveLength(1));
    expect(screen.findByType(WorkflowRunComposer).props).toMatchObject({ workflowName: 'Release check', serverId });
    expect(settled).toBe(true);
});

it('opens a built-in at its own Start', async () => {
    const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
    const start = 'workflow-builtins:builtin:plan-with-a-panel:start';
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(start)).not.toBeNull());
    await screen.pressByTestIdAsync(start);
    await waitForHomeGovernance(() => expect(screen.findAllByType(WorkflowRunComposer)).toHaveLength(1));
    expect(router.spies.push).not.toHaveBeenCalled();
    expect(starts()).toEqual([]);
});
