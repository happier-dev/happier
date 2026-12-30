import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, type ReactTestRenderer } from 'react-test-renderer';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { layoutHitArea } from '@/dev/testkit/harness/hitFrameReach';
import { HappierUiPlatformProvider } from '@happier-dev/plugin-ui/environment';
import { makeMutable } from 'react-native-reanimated';
import { storage } from '@/sync/domains/state/storage';

const themeBoundary = vi.hoisted(() => ({ link: '#1E778E', warningForeground: '#C47F00', dangerForeground: '#FF291D' }));

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock({ theme: { colors: { text: { link: themeBoundary.link },
        state: { warning: { foreground: themeBoundary.warningForeground }, danger: { foreground: themeBoundary.dangerForeground } } } } });
});

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock({ reactiveReactions: true });
});

import { ContextGauge } from './ContextGauge';
import { ringGeometry } from './gaugeMath';
import { GAUGE_RING_STROKE_WIDTH } from './GaugeRing';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const initialStorageState = storage.getState();

function setMotionLevel(visualEffectsLevel: 'subtle' | 'minimal') {
    storage.setState({ settings: { ...storage.getState().settings, visualEffectsLevel, animatedNumbers: true, contextGaugeStyle: 'gauge' } });
}

async function render(element: React.ReactElement) {
    return await renderScreen(element);
}

function findSweepProps(tree: Pick<ReactTestRenderer, 'root'>): Record<string, unknown> {
    // The animated progress circle carries `animatedProps` (identity-mocked
    // createAnimatedComponent passes it straight to the Circle host).
    const circles = tree.root.findAll((node) => String(node.type) === 'Circle' && node.props.animatedProps != null);
    expect(circles).toHaveLength(1);
    return circles[0]!.props.animatedProps;
}

describe('ContextGauge (tier 2 ring)', () => {
    beforeEach(() => {
        storage.setState(initialStorageState, true);
        setMotionLevel('subtle');
    });
    afterEach(async () => {
        await standardCleanup();
        storage.setState(initialStorageState, true);
    });

    it('renders an empty sweep at 0% with the calm accent tone', async () => {
        const tree = await render(<ContextGauge usedPct={0} size={20} testID="cg" />);
        const { circumference } = ringGeometry(20, GAUGE_RING_STROKE_WIDTH);
        const sweep = findSweepProps(tree);
        expect(sweep.strokeDashoffset).toBeCloseTo(circumference);
        expect(sweep.stroke).toBe(themeBoundary.link);
        expect(tree.root.findAll((n) => typeof n.type === 'string' && n.props.testID === 'cg')[0]!.props.accessibilityLabel)
            .toBe('Context 0% used');
    });

    it('announces numeric usage as it changes, including near capacity', async () => {
        const tree = await render(<ContextGauge usedPct={98} testID="cg" />);
        const label = () => tree.findHostByTestId('cg')?.props.accessibilityLabel;
        expect(label()).toBe('Context 98% used');
        await tree.update(<ContextGauge usedPct={99.9} testID="cg" />);
        expect(label()).toBe('Context 99.9% used');
        await tree.update(<ContextGauge usedPct={100} testID="cg" />);
        expect(label()).toBe('Context 100% used');
    });

    it('announces full usage only at capacity without rendering for changes within a live bucket', async () => {
        const usedPct = makeMutable(98);
        const onRender = vi.fn();
        const tree = await render(<React.Profiler id="gauge" onRender={onRender}>
            <ContextGauge usedPct={usedPct} testID="cg" />
        </React.Profiler>);
        const label = () => tree.findHostByTestId('cg')?.props.accessibilityLabel;
        expect(label()).toBe('Context 95% used');
        onRender.mockClear();
        await act(async () => { usedPct.value = 99.9; });
        expect(label()).toBe('Context 95% used');
        expect(onRender).not.toHaveBeenCalled();
        await act(async () => { usedPct.value = 100; });
        expect(label()).toBe('Context 100% used');
        await tree.update(<React.Profiler id="gauge" onRender={onRender}>
            <ContextGauge usedPct={usedPct} stale testID="cg" />
        </React.Profiler>);
        expect(label()).toBe('Context usage unavailable after model change');
    });

    it('renders a half sweep at 50%', async () => {
        const tree = await render(<ContextGauge usedPct={50} size={20} testID="cg" />);
        const { circumference } = ringGeometry(20, GAUGE_RING_STROKE_WIDTH);
        expect(findSweepProps(tree).strokeDashoffset).toBeCloseTo(circumference / 2);
    });

    it('shifts to the danger tone at 95%', async () => {
        const tree = await render(<ContextGauge usedPct={95} size={20} testID="cg" />);
        expect(findSweepProps(tree).stroke).toBe(themeBoundary.dangerForeground);
    });

    it('honors an explicit tone override instead of the low-usage accent', async () => {
        const tree = await render(<ContextGauge usedPct={10} tone="warn" size={20} testID="cg" />);
        expect(findSweepProps(tree).stroke).toBe(themeBoundary.warningForeground);
    });

    it('stale: renders track + dot, no sweep, and the unavailable label', async () => {
        const tree = await render(<ContextGauge usedPct={42} stale size={20} testID="cg" />);
        expect(tree.root.findAll((node) => String(node.type) === 'Circle' && node.props.animatedProps != null)).toHaveLength(0);
        // Track circle + the small filled dot.
        const dots = tree.root.findAll((node) => String(node.type) === 'Circle' && node.props.fill && node.props.fill !== 'none');
        expect(dots).toHaveLength(1);
        const host = tree.root.findAll((n) => typeof n.type === 'string' && n.props.testID === 'cg')[0]!;
        expect(host.props.accessibilityLabel).toBe('Context usage unavailable after model change');
    });

    it('press: wraps in a pressable whose hit area reaches a finger without growing the ring, and fires onPress', async () => {
        const onPress = vi.fn();
        const tree = await render(
            <HappierUiPlatformProvider platform={{ platform: 'ios', colorScheme: 'light' }}>
                <ContextGauge usedPct={30} size={20} onPress={onPress} testID="cg" />
            </HappierUiPlatformProvider>,
        );
        const findPressable = () => tree.root.findAll((node) => String(node.type) === 'Pressable')[0]!;
        const area = await layoutHitArea(findPressable, { width: 20, height: 20 });
        expect(area.drawn).toEqual({ width: 20, height: 20 });
        expect(area.width).toBe(44);
        expect(area.height).toBe(44);
        const pressable = findPressable();
        expect(pressable.props.accessibilityRole).toBe('button');
        act(() => {
            pressable.props.onPress();
        });
        expect(onPress).toHaveBeenCalledTimes(1);
    });

    it('press: the host bounds the hit area to the free space it declares, without growing the ring', async () => {
        const tree = await render(
            <HappierUiPlatformProvider platform={{ platform: 'ios', colorScheme: 'light' }}>
                <ContextGauge usedPct={30} size={16} onPress={() => {}} hitReach={{ left: 5, right: 5, top: 6, bottom: 6 }} testID="cg" />
            </HappierUiPlatformProvider>,
        );
        const area = await layoutHitArea(() => tree.root.findAll((node) => String(node.type) === 'Pressable')[0]!, { width: 16, height: 16 });
        expect(area.insets).toEqual({ top: 6, bottom: 6, left: 5, right: 5 });
    });

    it('press: minimal motion acknowledges with opacity only, never a scale', async () => {
        setMotionLevel('minimal');
        const element = () => <ContextGauge usedPct={30} size={20} onPress={() => {}} testID="cg" />;
        const tree = await render(element());
        const pressable = () => tree.root.findAll((node) => String(node.type) === 'Pressable')[0]!;
        act(() => {
            pressable().props.onPressIn();
        });
        await tree.update(element());
        // The outermost animated frame is the press frame; the ring animates inside it.
        const frames = pressable().findAll((node) => String(node.type) === 'Animated.View');
        const style = [frames[0]!.props.style].flat(Infinity).reduce<Record<string, unknown>>(
            (result, entry) => Object.assign(result, entry ?? {}),
            {},
        );
        expect(style.opacity).toBeCloseTo(0.7);
        expect(style.transform).toBeUndefined();
    });

    it('minimal level still renders the ring statically (no liquid tier)', async () => {
        setMotionLevel('minimal');
        const tree = await render(<ContextGauge usedPct={50} size={20} testID="cg" />);
        const { circumference } = ringGeometry(20, GAUGE_RING_STROKE_WIDTH);
        expect(findSweepProps(tree).strokeDashoffset).toBeCloseTo(circumference / 2);
    });
});
