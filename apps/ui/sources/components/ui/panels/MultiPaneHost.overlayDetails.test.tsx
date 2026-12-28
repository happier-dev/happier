import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import renderer, { act } from 'react-test-renderer';
import { Animated, StyleSheet, View } from 'react-native';
import { MultiPaneHost } from './MultiPaneHost';
import { PaneMainTopAnchor } from './paneMainComposerAnchor';
import { renderScreen } from '@/dev/testkit';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import { registerMountedTabUnsavedChangesGuard, runGuardedTabNavigation } from '@/utils/navigation/runGuardedNavigation';
import type { UnsavedChangesDecision } from '@/utils/ui/promptUnsavedChangesAlert';
import { useLayoutPresentationActive, usePluginSurfaceFocusEligibility } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('MultiPaneHost (overlayDetails)', () => {
    it('renders a scrim for overlay details, exposes a resizer, and closes on scrim press', async () => {
        vi.useFakeTimers();
        const onCloseDetails = vi.fn();

        const screen = await renderScreen(<MultiPaneHost
                main={<Main />}
                rightPane={<Right />}
                detailsPane={<Details />}
                layout={{ main: 'docked', kind: 'twoPane', right: 'docked', details: 'overlay' }}
                rightDockWidthPx={360}
                detailsDockWidthPx={520}
                onCloseRight={() => {}}
                onCloseDetails={onCloseDetails}
                onCommitRightDockWidthPx={() => {}}
                onCommitDetailsDockWidthPx={() => {}}
            />);

        const overlay = screen.tree.findByProps({ testID: 'multi-pane-details-overlay' });
        expect(overlay).toBeTruthy();

        const overlayWrapper = overlay.parent;
        expect(readZIndex(overlayWrapper?.props?.style)).toBeGreaterThan(0);

        await screen.pressByTestIdAsync('multi-pane-details-scrim');
        expect(onCloseDetails).toHaveBeenCalledTimes(1);
        await act(async () => {
            await vi.runAllTimersAsync();
        });
        expect(onCloseDetails).toHaveBeenCalledTimes(1);
    });
});

it('asks before moving a dirty Details pane and animates the exit only after Discard', async () => {
    vi.useFakeTimers();
    setReducedMotionPreferenceOverride(false);
    // Control the native motion driver while the real presence owner settles from its existing timer.
    const timing = vi.spyOn(Animated, 'timing').mockImplementation(() => ({
        start: () => undefined, stop: () => undefined, reset: () => undefined,
    }));
    let answer: ((decision: UnsavedChangesDecision) => void) | undefined;
    const requestDecision = vi.fn(() => new Promise<UnsavedChangesDecision>(resolve => { answer = resolve; }));
    const release = registerMountedTabUnsavedChangesGuard('details-draft', {
        tag: 'details-draft', isDirtyRef: { current: true }, requestDecision,
    });
    function DraftDetailsHost() {
        const [open, setOpen] = React.useState(true);
        return <MultiPaneHost main={<Main />} rightPane={null} detailsPane={open ? <View testID="details-draft" /> : null}
            layout={{ main: 'docked', kind: open ? 'twoPane' : 'single', right: 'hidden', details: open ? 'overlay' : 'hidden' }}
            rightDockWidthPx={360} detailsDockWidthPx={open ? 520 : 0}
            onCloseRight={() => undefined}
            onCloseDetails={() => { void runGuardedTabNavigation(['details-draft'], () => setOpen(false)); }}
            onCommitRightDockWidthPx={() => undefined} onCommitDetailsDockWidthPx={() => undefined}
        />;
    }
    try {
        const screen = await renderScreen(<DraftDetailsHost />);
        await act(async () => { await vi.runAllTimersAsync(); });
        const exitMotions = () => timing.mock.calls.filter(([, options]) => options.toValue === 0);
        await screen.pressByTestIdAsync('multi-pane-details-scrim');
        expect(requestDecision).toHaveBeenCalledTimes(1);
        expect(exitMotions()).toHaveLength(0);

        await act(async () => { answer?.('keepEditing'); await vi.runAllTimersAsync(); });
        expect(screen.findByTestId('details-draft')).toBeTruthy();
        expect(exitMotions()).toHaveLength(0);

        await screen.pressByTestIdAsync('multi-pane-details-scrim');
        expect(requestDecision).toHaveBeenCalledTimes(2);
        expect(exitMotions()).toHaveLength(0);
        await act(async () => { answer?.('discard'); });
        expect(exitMotions()).toHaveLength(1);
        expect(exitMotions()[0]?.[1].duration).toBeGreaterThan(0);
        expect(Boolean(screen.findByTestId('multi-pane-details-parked'))).toBe(false);
        expect(screen.findByTestId('multi-pane-details-overlay')).toBeTruthy();
        expect(screen.findByTestId('details-draft')).toBeTruthy();
        await act(async () => { await vi.runAllTimersAsync(); });
        expect(screen.findByTestId('details-draft')).toBeNull();
    } finally {
        release();
        timing.mockRestore();
        setReducedMotionPreferenceOverride(null);
        vi.useRealTimers();
    }
});

describe('MultiPaneHost (presentation under an overlay)', () => {
    it('keeps the docked panes presented while the details overlay is open; only the main column it covers stops taking input', async () => {
        const seen: Record<string, { presented: boolean; focusable: boolean }> = {};
        const Probe = (props: { name: string }) => {
            seen[props.name] = { presented: useLayoutPresentationActive(), focusable: usePluginSurfaceFocusEligibility() };
            return React.createElement(props.name);
        };
        const screen = await renderScreen(<MultiPaneHost
                main={<Probe name="main" />}
                rightPane={<Probe name="right" />}
                detailsPane={<Probe name="details" />}
                layout={{ main: 'docked', kind: 'twoPane', right: 'docked', details: 'overlay' }}
                rightDockWidthPx={360}
                detailsDockWidthPx={520}
                onCloseRight={() => {}}
                onCloseDetails={() => {}}
                onCommitRightDockWidthPx={() => {}}
                onCommitDetailsDockWidthPx={() => {}}
            />);
        // The drawer is inset by the docked side column's width: it covers the main column only, so
        // the column beside it (Problems, References) stays live (T-INTEL H-T1).
        expect(seen).toEqual({
            main: { presented: true, focusable: false },
            right: { presented: true, focusable: true },
            details: { presented: true, focusable: true },
        });
        const rightBoundary = screen.tree.findByProps({ testID: 'multi-pane-right-docked' }).parent!;
        expect(rightBoundary.props.pointerEvents).not.toBe('none');
        expect(rightBoundary.props.inert).toBeUndefined();
        const mainUnderlay = screen.tree.findByProps({ testID: 'multi-pane-main-underlay' });
        expect(mainUnderlay.props.pointerEvents).toBe('none');
    });
});

describe('MultiPaneHost (details over the page)', () => {
    // The page's top band reports 64 px; every other node fills the 800 px column from its top.
    const nodeMock = (element: Readonly<{ props: Record<string, unknown> }>) => {
        const children = React.Children.toArray(element.props?.children as React.ReactNode);
        const isBand = children.some((child) => React.isValidElement(child) && (child.props as { testID?: string }).testID === 'top-band');
        return {
            style: {},
            getAnimations: () => [],
            animate: () => ({ cancel: () => undefined, onfinish: null }),
            measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(0, 0, 900, isBand ? 64 : 800),
        };
    };
    const detailsColumnTop = async (overPage: boolean) => {
        const screen = await renderScreen(<MultiPaneHost
                main={<PaneMainTopAnchor><View testID="top-band" /></PaneMainTopAnchor>}
                rightPane={null}
                detailsPane={<Details />}
                layout={{ main: 'docked', kind: 'twoPane', right: 'docked', details: 'overlay' }}
                rightDockWidthPx={360}
                detailsDockWidthPx={520}
                detailsOverPage={overPage}
                onCloseRight={() => {}}
                onCloseDetails={() => {}}
                onCommitRightDockWidthPx={() => {}}
                onCommitDetailsDockWidthPx={() => {}}
            />, { createNodeMock: nodeMock });
        const band = screen.tree.findByProps({ testID: 'top-band' }).parent!;
        await act(async () => { band.props.onLayout?.(); });
        // The details column is the overlay's nearest ancestor that places itself.
        let column = screen.tree.findByProps({ testID: 'multi-pane-details-overlay' }).parent;
        while (column && StyleSheet.flatten(column.props.style)?.position !== 'absolute') column = column.parent;
        return StyleSheet.flatten(column?.props.style)?.top;
    };

    it('starts a drawer over the page under the page\'s top band, so its header stays in view', async () => {
        expect(await detailsColumnTop(true)).toBe(64);
    });

    it('keeps a modal details overlay at the top of the window', async () => {
        expect(await detailsColumnTop(false)).toBe(0);
    });
});

function readZIndex(style: unknown): number {
    if (Array.isArray(style)) return Math.max(0, ...style.map(readZIndex));
    if (!style || typeof style !== 'object') return 0;
    const asAny = style as any;
    const value = asAny?.zIndex;
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function Main() {
    return React.createElement('Main');
}

function Right() {
    return React.createElement('Right');
}

function Details() {
    return React.createElement('Details');
}
