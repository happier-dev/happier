import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveCollectionSpacesV1 } from '@happier-dev/protocol/collections/spaces/collectionSpacesV1';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createWorkflowSuiteRunFixture } from '@/dev/testkit/fixtures/workflowSuiteRunFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installShippedNativeFrameScheduler } from '@/dev/testkit/legend/shippedNativeLegendRuntime';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { authoringMemoryDefaults } from '@/sync/store/domains/authoringMemory';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

/** Choosing which tests of a suite a start runs. */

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
const { WorkflowRunComposer } = await import('./WorkflowRunComposer');
const { WorkflowsLibraryHome } = await import('../library/WorkflowsLibraryHome');

const { createWorkflowTestChoiceChip } = await import('./workflowTestChoiceChip');

const SUITE = '00000000-0000-4000-8000-000000000501';
const ORDINARY = '00000000-0000-4000-8000-000000000502';
const AGENT = { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } as const;
const recorded = createWorkflowSuiteRunFixture({ id: 'run-last', state: 'failed', tests: [
    { id: 'search', name: 'Search', outcome: 'passed' },
    { id: 'checkout', name: 'Checkout', outcome: 'failed' },
    { id: 'pay', name: 'Pay', outcome: 'failed', rows: [{ outcome: 'passed' }, { outcome: 'failed' }] },
    { id: 'profile', name: 'Checkout', outcome: 'not_set_up' },
] });
const suite = { ...recorded.definition, defaults: AGENT };
const { purpose: _suite, ...ordinary } = suite;
let previousAppliedSnapshot = getAppliedActiveServerSnapshot();
let previousRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();
let modal: ReturnType<typeof useModal>;
function ObserveModals() { modal = useModal(); return null; }
function Wrapper({ children }: React.PropsWithChildren) {
    return <AppPaneProvider><ModalProvider><ObserveModals />{children}</ModalProvider></AppPaneProvider>;
}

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
    await createWorkflowDefinition({ definitionId: SUITE, definition: suite, metadata: { title: 'Nightly' } });
    await createWorkflowDefinition({ definitionId: ORDINARY, definition: ordinary, metadata: { title: 'Release check' } });
    home.requests.splice(0);
});
afterEach(async () => {
    await standardCleanup();
    await home.reset();
    publishAppliedActiveServerSnapshot(previousAppliedSnapshot, previousRuntimeAvailable);
});

const RUN = 'workflow-run-inputs-run';
const CHIP = 'workflow-run-inputs-tests-chip';
const option = (id: string) => `${CHIP}:${id}`;

async function openStart(definition: React.ComponentProps<typeof WorkflowRunComposer>['definition']) {
    const onRun = vi.fn();
    const screen = await renderScreen(<WorkflowRunComposer inputs={[]} values={{}} definition={definition} workflowName="Nightly"
        machineId="machine-1" directory="/repo/project" onChangeValues={() => {}} onRun={onRun} onCancel={() => {}} />, { wrapper: Wrapper });
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(RUN)?.props.disabled).toBe(false));
    return { screen, onRun };
}

describe('choosing which tests of a suite a start runs', () => {
    it('starts every test unless the person asks for less, and names each choice it sends', async () => {
        const { screen, onRun } = await openStart(suite);
        await screen.pressByTestIdAsync(RUN);
        expect(onRun.mock.lastCall).toEqual([undefined, []]);

        await screen.pressByTestIdAsync(CHIP);
        await screen.pressByTestIdAsync(option('["checkout"]'));
        await screen.pressByTestIdAsync(option('["pay"]'));
        await screen.pressByTestIdAsync(RUN);
        expect(onRun.mock.lastCall?.[4]).toEqual({ kind: 'exact', tests: [{ blockId: 'checkout' }, { blockId: 'pay' }] });

        // Nothing ticked is nothing to start; "all" brings the ordinary start back.
        await screen.pressByTestIdAsync(option('["checkout"]'));
        await screen.pressByTestIdAsync(option('["pay"]'));
        expect(screen.findHostByTestId(RUN)?.props.disabled).toBe(true);
        expect(screen.getTextContent()).toContain('workflows.start.addToStart');
        await screen.pressByTestIdAsync(option('all'));
        await screen.pressByTestIdAsync(RUN);
        expect(onRun.mock.lastCall).toEqual([undefined, []]);
        expect(screen.findHostByTestId(option('failed'))).toBeNull();
    });

    it('leaves the start of an ordinary Workflow as it was', async () => {
        const { screen, onRun } = await openStart(ordinary);
        expect(screen.findHostByTestId(CHIP)).toBeNull();
        await screen.pressByTestIdAsync(RUN);
        expect(onRun.mock.calls).toEqual([[undefined, []]]);
    });

    it('names the two size choices for one test in the Tests chip', () => {
        const { definition, memberResults } = createWorkflowSuiteRunFixture({
            state: 'failed', tests: [{ id: 'pay', name: 'Pay', outcome: 'failed', rows: [{ outcome: 'passed' }, { outcome: 'failed' }] }],
        });
        const blocks = definition.blocks.map(block => block.kind === 'loop' && block.repetition.kind === 'items'
            ? { ...block, repetition: { ...block.repetition, items: { kind: 'literal' as const, value: [
                { name: 'Phone', emulation: { kind: 'custom', width: 390, height: 844 } },
                { name: 'Desktop', emulation: { kind: 'custom', width: 900, height: 700 } },
            ] } }, body: block.body.map(member => member.kind === 'workflow' ? { ...member, input: {
                ...member.input, browser_size: { kind: 'item' as const, field: 'value' as const, path: ['emulation'] },
            } } : member) } : block);
        const popover = createWorkflowTestChoiceChip({
            definition: { ...definition, blocks }, lastRun: { results: memberResults, failedRowDefinitions: new Map() }, calledNames: {},
            choice: undefined, onChange: () => {}, locked: false, testID: CHIP,
        }).collapsedOptionsPopover;
        if (popover?.presentation !== 'list' || !popover.rootStep) throw new Error('Expected a list of tests');
        const sizedOptions = popover.rootStep.sections.flatMap(section => section.kind === 'static' ? section.options : [])
            .filter(option => option.id === '["pay",["pay-rows",0]]' || option.id === '["pay",["pay-rows",1]]');
        expect(sizedOptions.map(({ label, accessibilityLabel }) => [label, accessibilityLabel])).toEqual([
            ['Phone', 'Pay, Phone'], ['Desktop', 'Pay, Desktop'],
        ]);
    });

    it('offers what failed or could not be set up last time, and single data rows, by name', () => {
        const onChange = vi.fn();
        const read = (choice: Parameters<typeof createWorkflowTestChoiceChip>[0]['choice'], lastRun: Parameters<typeof createWorkflowTestChoiceChip>[0]['lastRun']) => {
            const popover = createWorkflowTestChoiceChip({ definition: suite, calledNames: {}, choice, lastRun, onChange, locked: false, testID: CHIP }).collapsedOptionsPopover;
            if (popover?.presentation !== 'list' || !popover.rootStep) throw new Error('Expected a list of tests');
            return { label: popover.label, selection: popover.selection,
                options: popover.rootStep.sections.flatMap(section => section.kind === 'static' ? section.options : []) };
        };
        const lastRun = { results: recorded.memberResults,
            failedRowDefinitions: new Map(recorded.memberResults.map(member => [member, recorded.definition])) };
        const { options } = read(undefined, lastRun);
        expect(options.map(entry => entry.id)).toEqual(['all', 'failed', '["search"]', '["checkout"]', '["pay"]',
            '["pay",["pay-rows",0]]', '["pay",["pay-rows",1]]', '["profile"]']);
        // Two tests with one name stay apart.
        expect(options.find(entry => entry.id === 'failed')?.subtitle).toBe('Checkout, Pay, Checkout (2)');
        const press = (id: string) => { options.find(entry => entry.id === id)?.onSelect?.(); return onChange.mock.lastCall?.[0]; };
        const failed = press('failed');
        expect(failed).toEqual({ kind: 'exact', tests: [{ blockId: 'checkout' },
            { blockId: 'pay', scope: [{ kind: 'iteration', blockId: 'pay-rows', index: 1 }] }, { blockId: 'profile' }] });
        if (failed?.kind !== 'exact') throw new Error('Expected an exact choice');
        const reversed = { ...failed, tests: [...failed.tests].reverse() };
        expect(read(reversed, lastRun).selection).toEqual({ kind: 'multiple',
            selectedIds: new Set(['["checkout"]', '["pay",["pay-rows",1]]', '["profile"]', 'failed']) });
        const row = press('["pay",["pay-rows",1]]');
        expect(row).toEqual({ kind: 'exact', tests: [{ blockId: 'pay', scope: [{ kind: 'iteration', blockId: 'pay-rows', index: 1 }] }] });
        // The whole test takes the place of its single row.
        read(row, lastRun).options.find(entry => entry.id === '["pay"]')?.onSelect?.();
        expect(onChange.mock.lastCall?.[0]).toEqual({ kind: 'exact', tests: [{ blockId: 'pay' }] });
        const passed = { ...lastRun, results: recorded.memberResults.map(result => ({ ...result, outcome: 'passed' as const })) };
        expect(read(undefined, passed).options.some(entry => entry.id === 'failed')).toBe(false);
    });

    it('opens the choice from a suite in the library, which an ordinary Workflow does not offer', async () => {
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        const row = (id: string) => screen.findAll(node => node.props.testID === `workflows-home:row:${id}` && Array.isArray(node.props.secondaryActions))[0];
        await waitForHomeGovernance(() => expect(row(SUITE)).toBeDefined());
        const offers = (id: string) => row(id)!.props.secondaryActions.some((action: { id: string }) => action.id === 'chooseTests');
        expect([offers(SUITE), offers(ORDINARY)]).toEqual([true, false]);
        const anchor = { getBoundingClientRect: () => ({ left: 600, top: 100, width: 28, height: 28 }), isConnected: true, focus: () => {} };
        await act(async () => { row(SUITE)!.props.onSecondaryAction('chooseTests', { anchorRef: { current: anchor } }); });
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(option('["checkout"]'))).not.toBeNull());
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(RUN)?.props.disabled).toBe(false));
        expect(starts()).toEqual([]);
    });
});
