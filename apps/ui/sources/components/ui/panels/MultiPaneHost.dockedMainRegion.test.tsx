import * as React from 'react';
import renderer, { act } from 'react-test-renderer';
import { PanResponder, type GestureResponderEvent, type PanResponderGestureState } from 'react-native';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { MultiPaneHost } from './MultiPaneHost';
import { MULTI_PANE_MAIN_COLUMN_TEST_ID } from './multiPaneTestIds';
import type { ResolvedPaneLayout } from './paneBreakpoints';
import { PaneMainBodyPresentationContext } from './paneMainComposerAnchor';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';


declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

describe('MultiPaneHost (docked main region)', () => {
    it('keeps one stateful body while main and side selections change independently', async () => {
        const tracker = createMountTracker();
        const tree = (info: 'main' | 'side' | 'hidden', files: 'side' | 'hidden', directPlugin = false, drawer = false) => <MultiPaneHost
            main={<Main />}
            detailsPane={null}
            rightPane={directPlugin ? <DraftEditor tracker={tracker} name="plugin" /> : info === 'side' || files === 'side' ? <Right /> : null}
            rightSurfaces={[
                { id: 'info', placement: info, content: <DraftEditor tracker={tracker} name="info" /> },
                { id: 'files', placement: files, content: <DraftEditor tracker={tracker} name="files" /> },
            ]}
            mirrored
            mainDrawerOpen={drawer}
            layout={{ main: drawer ? 'overlay' : 'docked', kind: 'twoPane', right: 'docked', details: 'hidden' }}
            rightDockWidthPx={360}
            detailsDockWidthPx={520}
            onCloseRight={() => {}}
            onCloseDetails={() => {}}
            onCommitRightDockWidthPx={() => {}}
            onCommitDetailsDockWidthPx={() => {}}
        />;
        const screen = await renderScreen(tree('main', 'side'));
        const editor = (name: string) => screen.root.findAllByType('DraftEditor').find(node => node.props.name === name)!;
        expect(screen.root.findAllByType(Right)).toHaveLength(0);
        expect(screen.root.findAllByType('DraftEditor')).toHaveLength(2);
        expect(screen.root.findByType('Main').props.bodyPresented).toBe(false);
        for (const name of ['info', 'files']) {
            expect(editor(name).props.presented).toBe(true);
            await act(async () => { editor(name).props.onChangeText(`${name} draft`); });
        }
        await screen.update(tree('main', 'side', false, true));
        for (let node = editor('info').parent; node; node = node.parent) {
            expect(node.props.pointerEvents).not.toBe('none');
            expect(node.props.accessibilityElementsHidden).not.toBe(true);
        }
        await screen.update(tree('main', 'hidden'));
        expect(editor('info').props.presented).toBe(true);
        expect(editor('files').props.presented).toBe(false);
        expect(screen.root.findByType('Main').props.bodyPresented).toBe(false);
        await screen.update(tree('side', 'hidden'));
        expect(screen.root.findByType('Main').props.bodyPresented).toBe(true);
        expect(editor('info').props.presented).toBe(true);
        await screen.update(tree('hidden', 'side'));
        expect(editor('info').props.presented).toBe(false);
        expect(editor('files').props.presented).toBe(true);
        for (const name of ['info', 'files']) {
            expect(editor(name).props.value).toBe(`${name} draft`);
            expect(tracker.mounts[name]).toBe(1);
            expect(tracker.unmounts[name] ?? 0).toBe(0);
        }
        expect(screen.root.findAllByType('DraftEditor')).toHaveLength(2);
        await screen.update(tree('main', 'hidden', true));
        expect(editor('plugin').props.presented).toBe(true);
        expect(editor('info').props.value).toBe('info draft');
        expect(editor('info').props.presented).toBe(true);
        expect(tracker.mounts.info).toBe(1);
        expect(tracker.mounts.plugin).toBe(1);
    });
    it('keeps a hidden list page presented while the detail it owns stays docked', async () => {
        // A page's list steps aside for its detail and the detail's companion: the detail on screen belongs to
        // that page, so the page stays presented (its navigation names the companion) though its list is hidden.
        const presented: boolean[] = [];
        function Page() { presented.push(useLayoutPresentationActive()); return null; }
        const tree = (hideMain: boolean, mainOwnsDetails: boolean) => <MultiPaneHost
            main={<Page />}
            detailsPane={<Right />}
            rightPane={<Right />}
            hideMain={hideMain}
            mainOwnsDetails={mainOwnsDetails}
            layout={{ main: 'docked', kind: 'threePane', right: 'docked', details: 'docked' }}
            rightDockWidthPx={380}
            detailsDockWidthPx={750}
            onCloseRight={() => {}}
            onCloseDetails={() => {}}
            onCommitRightDockWidthPx={() => {}}
            onCommitDetailsDockWidthPx={() => {}}
        />;
        const screen = await renderScreen(tree(false, true));
        expect(presented.at(-1)).toBe(true);
        await screen.update(tree(true, false));
        expect(presented.at(-1)).toBe(false);
        await screen.update(tree(true, true));
        expect(presented.at(-1)).toBe(true);
        await screen.unmount();
    });

    it('dismisses the open Session drawer on an outward touch drag', async () => {
        // The host stub does not install responder props. Carry through the OS callback that the drawer attaches.
        const create = vi.spyOn(PanResponder, 'create').mockImplementation(config => ({
            panHandlers: { onMoveShouldSetResponder: config.onMoveShouldSetPanResponder },
            getInteractionHandle: () => null,
        } as ReturnType<typeof PanResponder.create>));
        const close = vi.fn();
        const screen = await renderScreen(<MultiPaneHost
            main={<Main />}
            rightPane={<Right />}
            detailsPane={null}
            mirrored
            mainDrawerOpen
            mainDockWidthPx={360}
            layout={{ main: 'overlay', kind: 'twoPane', right: 'docked', details: 'hidden' }}
            rightDockWidthPx={360}
            detailsDockWidthPx={520}
            onCloseMain={close}
            onCloseRight={() => {}}
            onCloseDetails={() => {}}
            onCommitRightDockWidthPx={() => {}}
            onCommitDetailsDockWidthPx={() => {}}
        />);
        const touch = { nativeEvent: { type: 'touchmove' } } as unknown as GestureResponderEvent;
        const gesture: PanResponderGestureState = {
            stateID: 1, moveX: 0, moveY: 0, x0: 0, y0: 0,
            dx: 160, dy: 0, vx: 0, vy: 0, numberActiveTouches: 1, _accountsForMovesUpTo: 0,
        };
        try {
            const mountedHandler = screen.findHostByTestId(MULTI_PANE_MAIN_COLUMN_TEST_ID)?.props.onMoveShouldSetResponder;
            expect(mountedHandler).toBeTypeOf('function');
            const responder = create.mock.results.findIndex(result => result.type === 'return'
                && result.value.panHandlers.onMoveShouldSetResponder === mountedHandler);
            const drag = create.mock.calls[responder]?.[0];
            expect(drag?.onMoveShouldSetPanResponder?.(touch, gesture)).toBe(true);
            expect(drag?.onMoveShouldSetPanResponder?.(touch, { ...gesture, dx: -160 })).toBe(false);
            expect(drag?.onMoveShouldSetPanResponder?.(touch, { ...gesture, dx: 10, dy: 160 })).toBe(false);
            await act(async () => { drag?.onPanResponderRelease?.(touch, { ...gesture, dx: 40 }); });
            expect(close).not.toHaveBeenCalled();
            await act(async () => { drag?.onPanResponderRelease?.(touch, gesture); });
            expect(close).toHaveBeenCalledOnce();
        } finally {
            await screen.unmount();
            create.mockRestore();
        }
    });

    it('allows the main region to shrink beside a docked right pane on web', async () => {
        const screen = await renderScreen(
            <MultiPaneHost
                main={<Main />}
                rightPane={<Right />}
                detailsPane={null}
                layout={{ main: 'docked', kind: 'twoPane', right: 'docked', details: 'hidden' }}
                rightDockWidthPx={360}
                detailsDockWidthPx={520}
                onCloseRight={() => {}}
                onCloseDetails={() => {}}
                onCommitRightDockWidthPx={() => {}}
                onCommitDetailsDockWidthPx={() => {}}
            />,
        );

        expect(screen.findByTestId('multi-pane-main-column')?.props.style).toEqual(
            expect.objectContaining({
                flex: 1,
                minWidth: 0,
            }),
        );
    });

    it('keeps the main region mounted when a docked right pane opens and closes', async () => {
        const tracker = createMountTracker();
        const main = <Tracked tracker={tracker} name="main" />;

        const screen = await renderScreen(
            <MultiPaneHost
                main={main}
                rightPane={null}
                detailsPane={null}
                layout={{ main: 'docked', kind: 'single', right: 'hidden', details: 'hidden' }}
                rightDockWidthPx={360}
                detailsDockWidthPx={520}
                onCloseRight={() => {}}
                onCloseDetails={() => {}}
                onCommitRightDockWidthPx={() => {}}
                onCommitDetailsDockWidthPx={() => {}}
            />,
        );

        expect(tracker.mounts.main).toBe(1);
        expect(tracker.unmounts.main ?? 0).toBe(0);

        await screen.update(
                <MultiPaneHost
                    main={main}
                    rightPane={<Right />}
                    detailsPane={null}
                    layout={{ main: 'docked', kind: 'twoPane', right: 'docked', details: 'hidden' }}
                    rightDockWidthPx={360}
                    detailsDockWidthPx={520}
                    onCloseRight={() => {}}
                    onCloseDetails={() => {}}
                    onCommitRightDockWidthPx={() => {}}
                    onCommitDetailsDockWidthPx={() => {}}
                />,
        );

        expect(tracker.mounts.main).toBe(1);
        expect(tracker.unmounts.main ?? 0).toBe(0);

        await screen.update(
                <MultiPaneHost
                    main={main}
                    rightPane={null}
                    detailsPane={null}
                    layout={{ main: 'docked', kind: 'single', right: 'hidden', details: 'hidden' }}
                    rightDockWidthPx={360}
                    detailsDockWidthPx={520}
                    onCloseRight={() => {}}
                    onCloseDetails={() => {}}
                    onCommitRightDockWidthPx={() => {}}
                    onCommitDetailsDockWidthPx={() => {}}
                />,
        );

        expect(tracker.mounts.main).toBe(1);
        expect(tracker.unmounts.main ?? 0).toBe(0);
    });

    it('preserves both drafts when a narrow layout parks one pane behind the other', async () => {
        const tracker = createMountTracker();
        const tree = (layout: ResolvedPaneLayout) => <MultiPaneHost
            main={<Tracked tracker={tracker} name="main" />}
            rightPane={<DraftEditor tracker={tracker} name="right" />}
            detailsPane={<DraftEditor tracker={tracker} name="details" />}
            layout={layout}
            rightDockWidthPx={360}
            detailsDockWidthPx={390}
            onCloseRight={() => {}}
            onCloseDetails={() => {}}
            onCommitRightDockWidthPx={() => {}}
            onCommitDetailsDockWidthPx={() => {}}
        />;
        const screen = await renderScreen(tree({ main: 'docked', kind: 'threePane', right: 'docked', details: 'docked' }));
        const editor = (name: string) => screen.root.findAllByType('DraftEditor').find((node) => node.props.name === name)!;
        for (const pane of ['right', 'details']) {
            await act(async () => { editor(pane).props.onChangeText(`${pane} draft`); });
        }
        for (const layout of [
            { main: 'docked', kind: 'twoPane', right: 'docked', details: 'overlay' },
            { main: 'docked', kind: 'overlayStack', right: 'hidden', details: 'overlay' },
            { main: 'docked', kind: 'overlayStack', right: 'overlay', details: 'hidden' },
            { main: 'docked', kind: 'threePane', right: 'docked', details: 'docked' },
        ] satisfies ResolvedPaneLayout[]) {
            await screen.update(tree(layout));
            for (const pane of ['right', 'details'] as const) {
                expect(editor(pane).props.value).toBe(`${pane} draft`);
                expect(tracker.mounts[pane]).toBe(1);
                expect(tracker.unmounts[pane] ?? 0).toBe(0);
                if (layout[pane] === 'hidden') {
                    const parked = screen.findByTestId(`multi-pane-${pane}-parked`);
                    expect(parked?.props.pointerEvents).toBe('none');
                    // The default test platform is native: a parked pane leaves the accessibility tree.
                    expect(parked?.props.accessibilityElementsHidden).toBe(true);
                    expect(parked?.props.importantForAccessibility).toBe('no-hide-descendants');
                }
            }
            expect(tracker.mounts.main).toBe(1);
        }
    });
});

function Main() {
    return React.createElement('Main', { bodyPresented: React.useContext(PaneMainBodyPresentationContext) });
}

function Right() {
    return React.createElement('Right');
}

type MountTracker = {
    mounts: Record<string, number>;
    unmounts: Record<string, number>;
};

function createMountTracker(): MountTracker {
    return { mounts: {}, unmounts: {} };
}

function Tracked(props: Readonly<{ tracker: MountTracker; name: string }>) {
    React.useEffect(() => {
        props.tracker.mounts[props.name] = (props.tracker.mounts[props.name] ?? 0) + 1;
        return () => {
            props.tracker.unmounts[props.name] = (props.tracker.unmounts[props.name] ?? 0) + 1;
        };
    }, [props.name, props.tracker]);
    return React.createElement(props.name);
}

function DraftEditor(props: Readonly<{ tracker: MountTracker; name: string }>) {
    const [value, onChangeText] = React.useState('');
    const presented = useLayoutPresentationActive();
    React.useEffect(() => {
        props.tracker.mounts[props.name] = (props.tracker.mounts[props.name] ?? 0) + 1;
        return () => {
            props.tracker.unmounts[props.name] = (props.tracker.unmounts[props.name] ?? 0) + 1;
        };
    }, [props.name, props.tracker]);
    return React.createElement('DraftEditor', { name: props.name, value, onChangeText, presented });
}
