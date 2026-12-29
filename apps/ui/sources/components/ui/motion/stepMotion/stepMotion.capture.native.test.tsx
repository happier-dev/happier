import * as React from 'react';
import { act } from 'react';
import { Animated, Dimensions, Pressable, View, type GestureResponderEvent } from 'react-native';
import type { SkImage } from '@shopify/react-native-skia';
import { expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import { UNAUTH_BACK_TEST_ID } from '@/components/onboarding/unauthShell/stepBack';
import { StepRowBackButton } from '@/components/onboarding/unauthShell/stepBack';

import { readNativeStepAnchor } from './capturePressedElement.native';
import { StepFreezeImage } from './StepFreezeImage.native';
import { StepMotionLayer } from './StepMotionLayer';
import { runStepMove, StepMotionStage, useStepMotionStage } from './StepMotionStage';
import { stepMotionTiming } from './stepMotionTiming';
import type { StepMotionLayerHandle } from './stepMotionTypes';
import { useStepFocal } from './useStepFocal';

const capture = vi.hoisted(() => ({
    makeImageFromView: vi.fn(),
    readPixels: vi.fn((width: number, height: number) => new Uint8Array(width * height * 4)),
}));
vi.mock('@shopify/react-native-skia', async () => {
    const skia = (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock();
    return {
        ...skia,
        makeImageFromView: capture.makeImageFromView,
        Skia: {
            ...skia.Skia,
            Surface: { Make: (width: number, height: number) => {
                const surface = skia.Skia.Surface.Make(width, height);
                return {
                    ...surface,
                    getCanvas: () => ({ ...surface.getCanvas(), drawImageRectOptions() {} }),
                    makeImageSnapshot: () => ({
                        ...surface.makeImageSnapshot(),
                        readPixels: () => capture.readPixels(width, height),
                    }),
                };
            } },
        },
    };
});
vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' });
});
// Resolve the real native host implementations as Metro does on iOS.
vi.mock('./capturePressedElementHost', () => vi.importActual('./capturePressedElement.native'));
vi.mock('./freezeLayer', () => vi.importActual<typeof import('./freezeLayer.native')>('./freezeLayer.native'));

it('uses the touch position and keeps the control ID when Fabric cannot measure it', () => {
    const layer = {};
    const event = {
        target: { id: 'method-back', parentElement: layer },
        nativeEvent: { pageX: 140, pageY: 260 },
    } as unknown as GestureResponderEvent;
    expect(readNativeStepAnchor(event, layer)).toEqual({
        testID: 'method-back', rect: { x: 140, y: 260, width: 0, height: 0 },
    });
});

it('releases the native image when its last visible frame clears', async () => {
    const release = vi.fn();
    let complete: () => void = () => { throw new Error('No opacity animation started'); };
    const animate = vi.spyOn(Animated, 'timing').mockImplementation(() => ({
        start: callback => { complete = () => callback?.({ finished: true }); },
        stop() {},
        reset() {},
    }));
    const rect = { x: 100, y: 200, width: 180, height: 380 };
    const image = { dispose: release } as unknown as SkImage;
    try {
        const screen = await renderScreen(<StepFreezeImage freeze={{ rect, image, release }}
            opacity={[1, 0.4, 0, 0, 0]} durationMs={1000} delayMs={0} onCleared={release} />);
        expect(animate).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ duration: 500 }));
        expect(release).not.toHaveBeenCalled();
        await act(async () => { complete(); });
        expect(screen.findAll(node => String(node.type) === 'SkiaImage')).toHaveLength(0);
        expect(release).toHaveBeenCalledOnce();
    } finally {
        standardCleanup();
        animate.mockRestore();
    }
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
// The readiness and clock at the native graphics boundary are driven by the fixture.
vi.mock('@/components/atmosphere/glyph/GlyphSurface', () => ({ GlyphSurface: () => null }));

it.each([false, true])('selects the native presentation in layout order (capture ready: %s)', async (early) => {
    type Stage = NonNullable<ReturnType<typeof useStepMotionStage>>;
    const current = { stage: null as Stage | null };
    function NativeHostFixture() {
        current.stage = useStepMotionStage();
        return <StepRowBackButton onPress={() => {}} />;
    }
    const screen = await renderScreen(<StepMotionStage><NativeHostFixture /></StepMotionStage>);
    const stage = current.stage;
    if (!stage) throw new Error('The root must mount its motion stage');

    const rect = { x: 100, y: 200, width: 180, height: 380 };
    // Fabric's measurable native view is the screenshot boundary in this test.
    const nativeView = { getBoundingClientRect: () => rect } as unknown as View;
    const dispose = vi.fn();
    const makeImage = capture.makeImageFromView.mockReset();
    let completeCapture: () => void = () => { throw new Error('No outgoing capture was started'); };
    makeImage.mockImplementation(() => new Promise(resolve => {
        completeCapture = () => { resolve({ dispose }); };
    }));
    const fadeIn = vi.fn(() => () => {});
    const layer = (): StepMotionLayerHandle => ({
        key: 'workflow', compact: false, warmOnMount: true,
        webElement: () => null, nativeElement: () => nativeView, focal: () => null,
        focus: () => true, paintOpacity: () => () => {}, fadeIn,
    });
    const outgoing = layer();
    const incoming = layer();
    let detach: (() => void) | undefined;
    try {
        await act(async () => {
            detach = stage.attach(outgoing);
            await vi.dynamicImportSettled();
        });
        stage.glyphReadiness('ready');
        const committed = vi.fn(() => {
            detach?.();
            stage.attach(incoming);
            stage.commit(incoming);
        });
        await act(async () => { runStepMove({ kind: 'step', layer: 'workflow', commit: committed }); });
        expect(committed).toHaveBeenCalledOnce();
        expect(makeImage).toHaveBeenCalledExactlyOnceWith({ current: nativeView });
        expect(fadeIn).not.toHaveBeenCalled();

        if (early) await act(async () => { completeCapture(); });
        await act(async () => { stage.laidOut(incoming); });
        expect(fadeIn).toHaveBeenCalledTimes(early ? 0 : 1);
        if (!early) await act(async () => { completeCapture(); });
        expect(dispose).toHaveBeenCalledTimes(early ? 0 : 1);

        if (early) {
            const detachBack = stage.attach({ ...layer(), key: 'method', backTestID: UNAUTH_BACK_TEST_ID });
            const app = screen.findAll(node => typeof node.props.onTouchStart === 'function')[0];
            expect(app?.props.onTouchStart).toBeTypeOf('function');
            const control = screen.findAllHostsByTestId(UNAUTH_BACK_TEST_ID)[0];
            // Fabric projects the native view's nativeID to the event target's public id.
            const back = {
                target: { id: control?.props.nativeID },
                nativeEvent: { pageX: 24, pageY: 200 },
            } as unknown as GestureResponderEvent;
            await act(async () => {
                // The outer view also sees this touch as it bubbles from the method form.
                stage.nativeTouch(back, nativeView);
                app.props.onTouchStart(back);
            });
            expect(dispose).not.toHaveBeenCalled();
            detachBack();

            // The footer is outside the outgoing motion layer but still inside the app.
            await act(async () => app.props.onTouchStart({
                target: { id: 'preauth-updates-entry' },
                nativeEvent: { pageX: 24, pageY: 440 },
            }));
            expect(dispose).toHaveBeenCalledOnce();
        }

        await act(async () => { stage.settle(); });
        expect(dispose).toHaveBeenCalledOnce();
        expect(makeImage).toHaveBeenCalledOnce();
    } finally {
        standardCleanup();
    }
});

it.each([false, true])('focuses a late native heading only if the user has not touched elsewhere (%s)', async (interrupted) => {
    setReducedMotionPreferenceOverride(true);
    const focus = vi.fn();
    let finishLoading = () => {};
    const chunk = new Promise<void>(resolve => { finishLoading = resolve; });
    const LateStep = React.lazy(async () => {
        await chunk;
        return { default: Heading };
    });
    function Heading() {
        const heading = useStepFocal('heading');
        return <View ref={heading} testID="cold-heading" accessibilityRole="header" />;
    }
    function Journey() {
        const [opened, open] = React.useState(false);
        return <StepMotionStage>
            <StepMotionLayer layerKey="workflow" stepKey={opened ? 'restore' : 'welcome'} testID="workflow">
                {opened ? <React.Suspense fallback={null}><StepMotionLayer layerKey="restore-way" shareFocalWithParent>
                    <LateStep />
                </StepMotionLayer></React.Suspense> : <StepRowBackButton onPress={() => runStepMove({
                    layer: 'workflow', kind: 'step', commit: () => open(true),
                })} />}
            </StepMotionLayer>
        </StepMotionStage>;
    }
    try {
        const screen = await renderScreen(<Journey />, {
            createNodeMock: ({ props }) => props.testID === 'cold-heading' ? { focus } : {},
        });
        await screen.pressByTestIdAsync(UNAUTH_BACK_TEST_ID);
        expect(screen.findHostByTestId('cold-heading')).toBeNull();
        if (interrupted) await act(async () => screen.findHostByTestId('workflow')?.props.onTouchStart({
            nativeEvent: { pageX: 24, pageY: 400 },
        }));
        await act(async () => finishLoading());
        expect(screen.findHostByTestId('cold-heading')).toBeTruthy();
        expect(focus).toHaveBeenCalledTimes(interrupted ? 0 : 1);
    } finally {
        standardCleanup();
        setReducedMotionPreferenceOverride(null);
    }
});

it('paints a returning step through the one opacity its view already holds', async () => {
    const handles: StepMotionLayerHandle[] = [];
    function LayerProbe() {
        const stage = useStepMotionStage();
        // Runs before the enclosing layer's own layout effect attaches it.
        React.useLayoutEffect(() => {
            if (!stage) return;
            const attach = stage.attach.bind(stage);
            const spy = vi.spyOn(stage, 'attach').mockImplementation(handle => { handles.push(handle); return attach(handle); });
            return () => spy.mockRestore();
        }, [stage]);
        return null;
    }
    const timing = vi.spyOn(Animated, 'timing');
    try {
        const screen = await renderScreen(<StepMotionStage>
            <StepMotionLayer layerKey="workflow" stepKey="welcome" testID="step"><LayerProbe /></StepMotionLayer>
        </StepMotionStage>);
        const opacity = () => {
            const style: unknown = screen.findHostByTestId('step')?.props.style;
            return [style].flat(3).reverse().find((entry: unknown): entry is { opacity: unknown } => !!entry && typeof entry === 'object' && 'opacity' in entry)?.opacity;
        };
        const standing = opacity();
        const [layer] = handles;
        if (!layer) throw new Error('The step must attach to its stage');
        timing.mockClear();
        let stop: () => void = () => {};
        await act(async () => { stop = layer.paintOpacity([0, 0.25, 1], 400, 0); });
        // A native view keeps the last frame of a value that is taken off it, so the move may not swap it.
        expect(opacity()).toBe(standing);
        const [value, config] = timing.mock.calls[0] ?? [];
        expect(value).toBe(standing);
        expect([0, 0.5, 1].map(at => config?.easing?.(at))).toEqual([0, 0.25, 1]);
        await act(async () => { stop(); });
        expect(opacity()).toBe(standing);
    } finally {
        standardCleanup();
        timing.mockRestore();
    }
});

/** Mounts the real stage over plain layers: Fabric's measurable view is the boundary, as above. */
async function renderNativeStage(control?: React.ReactNode) {
    const current = { stage: null as ReturnType<typeof useStepMotionStage> };
    function StageProbe() {
        current.stage = useStepMotionStage();
        return null;
    }
    const screen = await renderScreen(<StepMotionStage><StageProbe />{control}</StepMotionStage>);
    const { stage } = current;
    if (!stage) throw new Error('The root must mount its motion stage');
    const view = { getBoundingClientRect: () => ({ x: 0, y: 0, width: 390, height: 800 }) } as unknown as View;
    const layer = (key: string, focus: StepMotionLayerHandle['focus'] = () => true): StepMotionLayerHandle => ({
        key, compact: true, warmOnMount: true, webElement: () => null, nativeElement: () => view,
        focal: () => null, focus, paintOpacity: () => () => {}, fadeIn: () => () => {},
    });
    const touch = (pageY: number, id?: string) => ({
        target: { id }, currentTarget: view, nativeEvent: { pageX: 100, pageY },
    }) as unknown as GestureResponderEvent;
    return { screen, stage, layer, touch };
}

it('reverses native Back using saved focal geometry and one bitmap read', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
    setReducedMotionPreferenceOverride(false);
    const image = { width: () => 390, height: () => 800, dispose: vi.fn() };
    capture.makeImageFromView.mockReset().mockResolvedValue(image);
    capture.readPixels.mockClear();
    try {
        const { stage, layer } = await renderNativeStage();
        const measureFocal = vi.fn(() => ({ x: 40, y: 170, width: 130, height: 45 }));
        const focal = { getBoundingClientRect: measureFocal, focus() {} };
        const before = layer('workflow');
        const after = { ...layer('workflow'), focal: () => focal };
        const returned = layer('workflow');
        let detach = stage.attach(before);
        const commit = (next: StepMotionLayerHandle) => () => {
            detach();
            detach = stage.attach(next);
            stage.commit(next);
        };
        await act(async () => { await vi.dynamicImportSettled(); });
        stage.glyphReadiness('ready');
        await act(async () => { runStepMove({ layer: 'workflow', kind: 'step', commit: commit(after) }); });
        await act(async () => { stage.laidOut(after); });
        expect(measureFocal).toHaveBeenCalledOnce();
        expect(capture.readPixels).toHaveBeenCalledOnce();

        measureFocal.mockClear();
        capture.readPixels.mockClear();
        clock.mockReturnValue(1000 + stepMotionTiming.forwardS * 500);
        await act(async () => { runStepMove({ layer: 'workflow', kind: 'back', commit: commit(returned) }); });
        await act(async () => { stage.laidOut(returned); });
        expect.soft(measureFocal).not.toHaveBeenCalled();
        expect.soft(capture.readPixels).toHaveBeenCalledOnce();
        await act(async () => { stage.settle(); });
    } finally {
        standardCleanup();
        capture.makeImageFromView.mockReset();
        clock.mockRestore();
        setReducedMotionPreferenceOverride(null);
    }
});

it.each([
    { interruption: 'resize', moment: 'during', returns: true },
    { interruption: 'resize', moment: 'before', returns: true },
    { interruption: 'touch', moment: 'during', returns: false },
    { interruption: 'touch', moment: 'before', returns: false },
] as const)('Back interrupted by a $interruption $moment its fade returns focus: $returns', async ({ interruption, moment, returns }) => {
    setReducedMotionPreferenceOverride(true);
    const resizes = new Set<() => void>();
    const listen = vi.spyOn(Dimensions, 'addEventListener').mockImplementation((_event, receive) => {
        const notify = () => receive({ window: Dimensions.get('window'), screen: Dimensions.get('screen') });
        resizes.add(notify);
        return { remove: () => { resizes.delete(notify); } } as ReturnType<typeof Dimensions.addEventListener>;
    });
    try {
        const { stage, layer, touch } = await renderNativeStage();
        const focus = vi.fn<StepMotionLayerHandle['focus']>(() => true);
        const welcome = layer('workflow');
        const approve = layer('workflow');
        const returned = layer('workflow', focus);
        const show = (next: StepMotionLayerHandle, detach?: () => void) => {
            detach?.();
            const leave = stage.attach(next);
            stage.commit(next);
            return leave;
        };
        const interrupt = () => {
            if (interruption === 'touch') stage.nativeTouch(touch(300, 'another-control'), welcome.nativeElement() ?? undefined);
            else for (const notify of [...resizes]) notify();
        };
        await act(async () => {
            let detach = show(welcome);
            stage.nativeTouch(touch(200, 'open-approve'), welcome.nativeElement() ?? undefined);
            runStepMove({ kind: 'step', layer: 'workflow', commit: () => { detach = show(approve, detach); } });
            stage.laidOut(approve);
            // A route can commit after the press that asked for it.
            runStepMove({ kind: 'back', layer: 'workflow', commit: () => {} });
            if (moment === 'before') interrupt();
            show(returned, detach);
            stage.laidOut(returned);
        });
        if (moment === 'during') {
            expect(focus).not.toHaveBeenCalled();
            await act(async () => interrupt());
        }
        expect(focus.mock.calls.map(([testID]) => testID)).toEqual(returns ? ['open-approve'] : []);
        await act(async () => stage.settle());
        expect(focus).toHaveBeenCalledTimes(returns ? 1 : 0);
    } finally {
        standardCleanup();
        listen.mockRestore();
        setReducedMotionPreferenceOverride(null);
    }
});

it.each([
    { place: 'covered at the glyph front', pageY: 550, claimed: true },
    { place: 'revealed', pageY: 790, claimed: false },
])('a touch on the $place part of an arriving Home respects the cover', async ({ pageY, claimed }) => {
    setReducedMotionPreferenceOverride(false);
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
    capture.makeImageFromView.mockReset().mockResolvedValue({ dispose() {} });
    try {
        const open = vi.fn();
        const { screen, stage, layer, touch } = await renderNativeStage(<Pressable testID="open-session" onPress={open} />);
        const settled = vi.fn();
        const focus = vi.fn<StepMotionLayerHandle['focus']>(() => true);
        const signIn = layer('workflow');
        const home = layer('home', focus);
        await act(async () => {
            stage.attach(signIn);
            await vi.dynamicImportSettled();
        });
        await act(async () => {
            stage.glyphReadiness('ready');
            runStepMove({ kind: 'home', layer: 'workflow', onSettled: settled, commit: () => { stage.attach(home); stage.commit(home); } });
        });
        await act(async () => stage.laidOut(home));
        // Half-way up, the drawn front still covers the cell at y=550.
        clock.mockReturnValue(1000 + stepMotionTiming.homeS * 500);
        const app = screen.findAll(node => typeof node.props.onTouchStart === 'function')[0];
        const press = touch(pageY, 'open-session');
        const claim = app?.props.onStartShouldSetResponderCapture?.(press) ?? false;
        await act(async () => app?.props.onTouchStart(press));
        if (!claim) await screen.pressByTestIdAsync('open-session');
        expect(open).toHaveBeenCalledTimes(claimed ? 0 : 1);
        expect(settled).toHaveBeenCalledExactlyOnceWith('skipped');
        // Home keeps its own default focus.
        expect(focus).not.toHaveBeenCalled();
    } finally {
        standardCleanup();
        clock.mockRestore();
        setReducedMotionPreferenceOverride(null);
    }
});
