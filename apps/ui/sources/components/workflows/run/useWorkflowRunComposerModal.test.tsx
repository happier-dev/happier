import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { View } from 'react-native';

import { renderScreen, standardCleanup, withPopoverWebGlobals } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

import { findExperimentStarter } from '@/components/experiments/experimentStarter';
import { localizeWorkflowBuiltinDefinition } from '../presentation/workflowBuiltinInputPresentation';
import type { WorkflowRunComposerModalProps } from './useWorkflowRunComposerModal';

const viewport = vi.hoisted(() => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }));

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ useWindowDimensions: () => viewport });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
// Radix owns the DOM boundary; modal custody, chrome and composer logic stay real.
vi.mock('@/utils/web/radixCjs', async () => {
    const { createRadixCjsModuleMock } = await import('@/dev/testkit/mocks/radixCjs');
    return createRadixCjsModuleMock();
});

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
const { ModalProvider, useModal } = await import('@/modal/ModalProvider');
const { ModalCardFrame } = await import('@/modal/components/card/ModalCardFrame');
const { Popover } = await import('@/components/ui/popover/Popover');
const { WorkflowRunComposer } = await import('./WorkflowRunComposer');
const { useWorkflowRunComposerModal } = await import('./useWorkflowRunComposerModal');

type PresenterParams = Parameters<typeof useWorkflowRunComposerModal>[0];
type ModalEntries = ReturnType<typeof useModal>['state']['modals'];
const retirePresenters: Array<() => Promise<void>> = [];

function ObserveModals({ observe }: Readonly<{ observe: (entries: ModalEntries) => void }>) {
    observe(useModal().state.modals);
    return null;
}

function Presenter({ params, mountAnchor }: Readonly<{ params: PresenterParams; mountAnchor: boolean }>) {
    const presentation = useWorkflowRunComposerModal(params);
    return <>
        {mountAnchor ? <View ref={params.anchorRef} testID="workflow-start-opener" /> : null}
        {presentation}
    </>;
}

async function present(params: PresenterParams, mountAnchor = false) {
    let entries: ModalEntries = [];
    const observe = (next: ModalEntries) => { entries = next; };
    const element = (next: PresenterParams, mounted = true) => <ModalProvider>
        <ObserveModals observe={observe} />
        {mounted ? <Presenter params={next} mountAnchor={mountAnchor} /> : null}
    </ModalProvider>;
    // Mount the real owner before opening, as the application shell does.
    const screen = await renderScreen(element({ ...params, open: false }), {
        createNodeMock: (node) => node.props.testID === 'workflow-start-opener'
            ? { getBoundingClientRect: () => ({ left: 900, top: 100, width: 120, height: 40 }), focus: () => {} }
            : null,
    });
    await screen.update(element(params));
    const unmountPresenter = () => screen.update(element(params, false));
    retirePresenters.push(unmountPresenter);
    return {
        screen,
        visible: () => entries.filter((entry) => 'visible' in entry && entry.visible === true),
        update: (next: PresenterParams) => screen.update(element(next)),
        unmountPresenter,
    };
}

function sheetProps(overrides: Partial<WorkflowRunComposerModalProps> = {}): WorkflowRunComposerModalProps {
    return {
        inputs: [],
        values: {},
        onChangeValues: () => {},
        onRun: () => {},
        onCancel: () => {},
        pending: false,
        ...overrides,
    };
}

describe('useWorkflowRunComposerModal', () => {
    let restorePopoverGlobals: (() => void) | undefined;
    beforeEach(() => {
        restorePopoverGlobals = withPopoverWebGlobals();
    });
    afterEach(async () => {
        for (const retire of retirePresenters.splice(0)) await retire();
        await standardCleanup();
        restorePopoverGlobals?.();
        await home.reset();
        viewport.width = 1440;
    });

    it('uses one canonical phone sheet rather than a button-sized anchored popup', async () => {
        viewport.width = 390;
        const anchorRef = React.createRef<View>();
        const mounted = await present({ open: true, props: sheetProps(), anchorRef }, true);
        expect(anchorRef.current).not.toBeNull();
        expect(mounted.visible()).toHaveLength(1);
        expect(mounted.visible()[0]).toMatchObject({
            focusReturnRef: anchorRef,
            // The card's body scrolls, so Start stays reachable under a long preview at large text (FIN-QA-LARGETEXT F7).
            chrome: { phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto' },
        });
        expect(mounted.screen.findByType(ModalCardFrame).props.presentation).toBe('sheet');
        expect(mounted.screen.findAllByType(Popover)).toHaveLength(0);
        expect(mounted.screen.findHostByTestId('workflow-run-inputs-run')).not.toBeNull();
    });

    it('hosts a wide anchored start in the shared returning sheet chrome', async () => {
        const anchorRef = React.createRef<View>();
        const mounted = await present({
            open: true, props: sheetProps(), anchorRef,
        }, true);
        expect(anchorRef.current).not.toBeNull();
        expect(mounted.visible()).toHaveLength(1);
        expect(mounted.visible()[0]).toMatchObject({ focusReturnRef: anchorRef,
            chrome: { phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
                anchor: { kind: 'view', ref: anchorRef } } });
        expect(mounted.screen.findHostByTestId('workflow-run-inputs-run')).not.toBeNull();
    });

    it('opens at the control that was pressed, and at the save line only where that control is not drawn', async () => {
        const anchorRef = React.createRef<View>();
        const placementRef = { current: {} as View };
        const pressed = await present({ open: true, props: sheetProps(), anchorRef, placementRef }, true);
        expect(pressed.visible()[0]).toMatchObject({ chrome: { anchor: { kind: 'view', ref: anchorRef } } });
        await pressed.unmountPresenter();
        const undrawn = await present({ open: true, props: sheetProps(), anchorRef: React.createRef<View>(), placementRef });
        expect(undrawn.visible()[0]).toMatchObject({ chrome: { anchor: { kind: 'view', ref: placementRef } } });
    });

    it('uses the canonical modal when the anchoring trigger is not on screen', async () => {
        const anchorRef = React.createRef<View>();
        const mounted = await present({
            open: true, props: sheetProps(), anchorRef,
        });
        expect(anchorRef.current).toBeNull();
        expect(mounted.visible()).toHaveLength(1);
        expect(mounted.screen.findAllByType(Popover)).toHaveLength(0);
        expect(mounted.screen.findHostByTestId('workflow-run-inputs-run')).not.toBeNull();
    });

    it('presents through the canonical modal owner and updates in place instead of stacking', async () => {
        const mounted = await present({ open: true, props: sheetProps() });
        expect(mounted.visible()).toHaveLength(1);
        const id = mounted.visible()[0].id;
        expect(mounted.screen.findHostByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false);
        // A changed value must not open a second sheet over the first.
        await mounted.update({ open: true, props: sheetProps({ pending: true }) });
        expect(mounted.visible().map((entry) => entry.id)).toEqual([id]);
        expect(mounted.screen.findAllByType(WorkflowRunComposer)).toHaveLength(1);
        // Pending is busy, while declared-disabled keeps the unavailable visual (05c48b40fc3).
        expect(mounted.screen.findHostByTestId('workflow-run-inputs-run')?.props.accessibilityState.busy).toBe(true);
    });

    it('starts on the press that opened it when there is nothing to fill in or choose', async () => {
        const onRun = vi.fn();
        const known = { machineId: 'machine-1', directory: '/repo', onRun };
        const topic = { name: 'topic', valueType: 'string', required: false } as const;
        const opened = async (params: Partial<PresenterParams>, props: Partial<WorkflowRunComposerModalProps> = {}) => {
            onRun.mockClear();
            const mounted = await present({ open: true, props: sheetProps({ ...known, ...props }), ...params });
            // A later draw is not a second press.
            await mounted.update({ open: true, props: sheetProps({ ...known, ...props }), ...params });
            await mounted.unmountPresenter();
            return onRun.mock.calls.length;
        };
        expect(await opened({})).toBe(1);
        expect(await opened({ waitForStart: true })).toBe(0);
        expect(await opened({}, { inputs: [topic] })).toBe(0);
        expect(await opened({}, { directory: null })).toBe(0);
        expect(await opened({}, { machineId: null })).toBe(0);
        expect(await opened({}, { notice: 'This repeats what it did' })).toBe(0);
    });

    it('asks for an experiment only when its starter is unchanged; a copy with its own steps or inputs asks for those', async () => {
        const starter = findExperimentStarter()!;
        const read = async (definition: typeof starter.definition, testRun = false) => {
            const presented = await present({ open: true, props: sheetProps({ definition, testRun }) });
            const shown = presented.visible();
            expect(shown).toHaveLength(1);
            const { chrome } = shown[0] as Readonly<{ chrome?: Readonly<{ testID?: string }> }>;
            await presented.unmountPresenter();
            return chrome?.testID;
        };
        expect(await read(starter.definition)).toBe('experiment-start-window');
        expect(await read(localizeWorkflowBuiltinDefinition(starter.id, starter.definition))).toBe('experiment-start-window');
        expect(await read({ ...starter.definition, blocks: starter.definition.blocks.slice(1) })).toBe('workflow-run-inputs-modal');
        expect(await read({ ...starter.definition, inputs: [...starter.definition.inputs!, { name: 'shop', valueType: 'string', required: true }] })).toBe('workflow-run-inputs-modal');
        expect(await read(starter.definition, true)).toBe('workflow-run-inputs-modal');
    });

    it('opens the repeat question and its choices when a finished experiment is used again', async () => {
        const { definition } = findExperimentStarter()!;
        const mounted = await present({
            open: true,
            waitForStart: true,
            testID: 'workflow-run-again-inputs-modal',
            props: sheetProps({
                definition,
                workflowName: 'Improve checkout',
                reuseReview: {
                    choice: 'repeat', onChangeChoice: () => {}, repeatAvailable: true, changedSteps: null,
                    runId: 'finished-experiment', ranAt: Date.UTC(2026, 2, 5),
                    acceptedInputs: {}, acceptedAudience: { visibleTeamId: null, teamLabel: null, discussion: undefined, sessionIds: [] },
                    changedSessionIds: () => [], effects: [], artifactReplacements: {}, onReplaceArtifacts: () => {},
                    replacementsRefusal: null, fileInputNames: () => [], omittedBlocks: [],
                    privateStart: { kind: 'ready', omittedBlockIds: [], omittedBlocks: [], acceptedFileEditions: [], liveFiles: [] },
                },
            }),
        });
        expect(mounted.visible()).toHaveLength(1);
        expect(mounted.visible()[0]).toMatchObject({
            chrome: { header: 'question', testID: 'workflow-run-again-inputs-modal' },
        });
        expect(mounted.screen.getTextContent()).toContain('repeatResult.reuse.repeatTitle');
        expect(mounted.screen.findHostByTestId('workflow-run-reuse-again')).not.toBeNull();
        expect(mounted.screen.findHostByTestId('workflow-run-inputs-run')).not.toBeNull();
    });

    it('asks for a suite in its own titled window, which Cancel leaves without a start; another Workflow stays at its button', async () => {
        const block = { kind: 'workflow', id: 'checkout', name: 'Checkout', workflowRef: '00000000-0000-4000-8000-000000000501', input: {} } as const;
        const ordinary = createWorkflowDefinitionFixture({ blocks: [block] });
        const onRun = vi.fn();
        const onCancel = vi.fn();
        const open = (definition: typeof ordinary) => present({ open: true, waitForStart: true, props: sheetProps({
            definition, workflowName: 'Nightly', machineId: 'machine-1', directory: '/repo', onRun, onCancel }) });
        const plain = await open(ordinary);
        expect(plain.visible()[0]).toMatchObject({ chrome: { header: 'none' } });
        expect(plain.screen.findHostByTestId('workflow-run-inputs-cancel')).toBeNull();
        await plain.unmountPresenter();

        const suite = await open({ ...ordinary, purpose: 'suite' });
        expect(suite.visible()[0]).toMatchObject({ chrome: { header: 'question' } });
        expect(suite.screen.getTextContent()).toContain('workflowSuites.runWindow.title');
        expect(suite.screen.getTextContent()).toContain('workflowSuites.runWindow.thisRunOnly');
        expect(suite.screen.findAllHostsByTestId('workflow-run-inputs-run')).toHaveLength(1);
        await suite.screen.pressByTestIdAsync('workflow-run-inputs-run');
        expect(onRun).toHaveBeenCalledTimes(1);
        await suite.screen.pressByTestIdAsync('workflow-run-inputs-cancel');
        expect(onCancel).toHaveBeenCalledTimes(1);
        expect(onRun).toHaveBeenCalledTimes(1);
    });

    it('presents nothing until the caller has both intent and a read definition', async () => {
        const mounted = await present({ open: false, props: sheetProps() });
        expect(mounted.visible()).toHaveLength(0);
        expect(mounted.screen.findHostByTestId('workflow-run-inputs-run')).toBeNull();
        await mounted.update({ open: true, props: null });
        expect(mounted.visible()).toHaveLength(0);
        expect(mounted.screen.findHostByTestId('workflow-run-inputs-run')).toBeNull();
    });

    it('hides the sheet when the caller closes it and when the surface unmounts', async () => {
        const mounted = await present({ open: true, props: sheetProps() });
        expect(mounted.visible()).toHaveLength(1);
        const initialId = mounted.visible()[0].id;
        await mounted.update({ open: false, props: sheetProps() });
        expect(mounted.visible()).toHaveLength(0);
        // Reopening presents again rather than reusing a hidden id.
        await mounted.update({ open: true, props: sheetProps() });
        expect(mounted.visible()).toHaveLength(1);
        expect(mounted.visible()[0].id).not.toBe(initialId);
        await mounted.unmountPresenter();
        expect(mounted.visible()).toHaveLength(0);
    });
});
