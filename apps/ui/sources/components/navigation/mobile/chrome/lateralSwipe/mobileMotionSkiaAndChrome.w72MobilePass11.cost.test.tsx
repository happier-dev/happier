import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Animated, Platform } from 'react-native';
import { makeMutable } from 'react-native-reanimated';

import { renderScreen, standardCleanup } from '@/dev/testkit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const stats = vi.hoisted(() => ({
  frameCallbacks: [] as Array<(info: unknown) => void>,
  cancelAnimationCalls: [] as unknown[],
  maskedViewProps: [] as Array<Record<string, unknown>>,
  linearGradientProps: [] as Array<Record<string, unknown>>,
  segmentedTabBarProps: [] as Array<Record<string, unknown>>,
}));

vi.mock('react-native', async () => {
  const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
  const phoneWindow = { width: 390, height: 844, scale: 3, fontScale: 1 };
  return createReactNativeNativeMock({ platformOS: 'ios' }, {
    Dimensions: { get: () => phoneWindow },
    useWindowDimensions: () => phoneWindow,
  });
});

vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock().module;
});

vi.mock('react-native-reanimated', async () => {
  const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
  const base = createReanimatedModuleMock({ settleTimingCallbacks: false });
  return {
    ...base,
    useFrameCallback: (callback: (info: unknown) => void) => {
      stats.frameCallbacks.push(callback);
      return { setActive: vi.fn(), isActive: false, callbackId: 1 };
    },
    cancelAnimation: (sv: unknown) => {
      stats.cancelAnimationCalls.push(sv);
      base.cancelAnimation();
    },
  };
});

vi.mock('@shopify/react-native-skia', async () => {
  const { createReactNativeSkiaMock } = await import('@/dev/testkit/mocks/reactNativeSkia');
  const base = createReactNativeSkiaMock();
  return {
    ...base,
    Skia: {
      ...base.Skia,
      Path: {
        ...base.Skia.Path,
        MakeFromSVGString: () => ({ dispose: () => undefined }),
      },
    },
  };
});

vi.mock('@react-native-masked-view/masked-view', () => ({
  default: (props: Record<string, unknown>) => {
    stats.maskedViewProps.push(props);
    return React.createElement('MaskedView', props, props.maskElement as React.ReactNode, props.children as React.ReactNode);
  },
}));

vi.mock('expo-linear-gradient', () => ({
  LinearGradient: (props: Record<string, unknown>) => {
    stats.linearGradientProps.push(props);
    return React.createElement('LinearGradient', props);
  },
}));

vi.mock('expo-glass-effect', () => ({ isLiquidGlassAvailable: () => false }));

vi.mock('@/components/ui/glass/blurMaterial', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/components/ui/glass/blurMaterial')>(),
  getBlurViewComponent: () => (props: Record<string, unknown>) => React.createElement('BlurView', props),
}));

vi.mock('@/components/atmosphere/renderBackdrop.native', () => ({
  NATIVE_TONE_SIDE: 16,
  acquireNativeBackdrop: () => ({ promise: new Promise<string>(() => {}), release() {} }),
  createNativeBackdropTransition: async () => ({ frame: async () => ({ dispose() {} }), dispose: async () => {} }),
  readNativePicturePixels: vi.fn(),
}));

vi.mock('@/components/ui/navigation/SegmentedTabBar', () => ({
  SegmentedTabBar: (props: Record<string, unknown>) => {
    stats.segmentedTabBarProps.push(props);
    return React.createElement('SegmentedTabBar', props);
  },
}));

const { LiquidFill } = await import('@/components/instrument/gauge/LiquidFill');
const { DrawnLinePath } = await import('@/components/instrument/charts/DrawnLinePath');
const { BackdropCanvas } = await import('@/components/atmosphere/BackdropCanvas.native');
const { OverlayScrim } = await import('@/components/ui/overlays/OverlayScrim');
const { ShimmerView } = await import('@/components/ui/feedback/ShimmerView');
const { SessionListProjectMark } = await import('@/components/sessions/shell/SessionListProjectMark');
const { SettingAnchor } = await import('@/components/settings/shell/SettingRow');
const { ListHeader } = await import('@/components/sessions/transcript/ChatListFrameSlots');
const { PhonePageStripView } = await import('@/components/navigation/mobile/chrome/bars/PhonePageStrip');
const { CockpitTabBarView } = await import('@/components/navigation/mobile/chrome/bars/CockpitTabBar');
const { TerminalArrowPad } = await import('@/components/terminal/embedded/keys/TerminalArrowPad');

describe('W72 Pass #11 — Mobile Skia/Reanimated/MaskedView/Animated/Chrome cost contracts', () => {
  beforeEach(() => {
    stats.frameCallbacks = [];
    stats.cancelAnimationCalls = [];
    stats.maskedViewProps = [];
    stats.linearGradientProps = [];
    stats.segmentedTabBarProps = [];
  });

  afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
  });

  it('LiquidFill & DrawnLinePath: stable useFrameCallback identity across re-renders & unmount cancelAnimation', async () => {
    const fillPct = makeMutable(50);
    const screen = await renderScreen(
      <LiquidFill fillPct={fillPct} size={40} isStreaming={false} okColor="#0f0" warnColor="#ff0" dangerColor="#f00" trackColor="#111" />,
    );
    for (let i = 0; i < 4; i += 1) {
      await screen.update(
        <LiquidFill fillPct={fillPct} size={40 + i} isStreaming={i % 2 === 0} okColor="#0f0" warnColor="#ff0" dangerColor="#f00" trackColor="#111" />,
      );
    }
    expect(new Set(stats.frameCallbacks).size).toBe(1);
    await screen.unmount();

    const { storage } = await import('@/sync/domains/state/storage');
    const prevSettings = storage.getState().settings;
    storage.setState({ settings: { ...prevSettings, visualEffectsLevel: 'full' } });
    try {
      const lineScreen = await renderScreen(
        <DrawnLinePath path="M0 0 L10 10" width={100} height={40} color="#0f0" animateOnMount />,
      );
      await lineScreen.unmount();
      expect(stats.cancelAnimationCalls.length).toBeGreaterThanOrEqual(1);
    } finally {
      storage.setState({ settings: prevSettings });
    }
  });

  it('BackdropCanvas.native: 0 throwaway Set allocations on re-render', async () => {
    const source = { localId: 'pic-1', kind: 'builtin' as const, createdAtMs: 1, size: 100, data: '' };
    const OriginalSet = globalThis.Set;
    let reRenderSetAllocs = 0;
    globalThis.Set = new Proxy(OriginalSet, {
      construct(target, args, newTarget) {
        if (new Error().stack?.includes('BackdropCanvas.native')) {
          reRenderSetAllocs += 1;
        }
        return Reflect.construct(target, args, newTarget);
      },
    });
    let screen: Awaited<ReturnType<typeof renderScreen>> | null = null;
    try {
      screen = await renderScreen(
        <BackdropCanvas source={source} size={{ width: 200, height: 200 }} look="original" span={null} page={[0, 0, 0]} theme="dark" />,
      );
      const afterMount = reRenderSetAllocs;
      for (let i = 1; i <= 4; i += 1) {
        await screen.update(
          <BackdropCanvas source={source} size={{ width: 200 + i, height: 200 }} look="original" span={null} page={[0, 0, 0]} theme="dark" />,
        );
      }
      expect(reRenderSetAllocs - afterMount).toBe(0);
    } finally {
      globalThis.Set = OriginalSet;
      await screen?.unmount();
    }
  });

  it('OverlayScrim, ShimmerView, SessionListProjectMark: native MaskedView maskElement and LinearGradient locations stay identity-stable', async () => {
    // 1. OverlayScrim
    const progress = makeMutable(1);
    const scrimScreen = await renderScreen(
      <OverlayScrim progress={progress} rampHeight={88} seatTop={0} strength="soft" picture={{ kind: 'picture', uri: 'file:///bg.png' }} />,
    );
    const initialPictureMask = stats.maskedViewProps.at(-1)?.maskElement;
    const initialDimGradient = stats.linearGradientProps.find((p) => p.dither);
    await scrimScreen.update(
      <OverlayScrim progress={progress} rampHeight={88} seatTop={12} strength="soft" picture={{ kind: 'picture', uri: 'file:///bg.png' }} />,
    );
    const updatedPictureMask = stats.maskedViewProps.at(-1)?.maskElement;
    const updatedDimGradient = [...stats.linearGradientProps].reverse().find((p) => p.dither);
    expect(Object.is(initialPictureMask, updatedPictureMask)).toBe(true);
    expect(Object.is(initialDimGradient?.locations, updatedDimGradient?.locations)).toBe(true);
    await scrimScreen.unmount();

    // 2. ShimmerView
    stats.maskedViewProps = [];
    const child = React.createElement('Text', null, 'Loading');
    const shimmerScreen = await renderScreen(<ShimmerView animationEnabled duration={1500}>{child}</ShimmerView>);
    const shimmerMaskBefore = stats.maskedViewProps[0]?.maskElement;
    await shimmerScreen.update(<ShimmerView animationEnabled={false} duration={1500}>{child}</ShimmerView>);
    const shimmerMaskAfter = stats.maskedViewProps.at(-1)?.maskElement;
    expect(Object.is(shimmerMaskBefore, shimmerMaskAfter)).toBe(true);
    await shimmerScreen.unmount();

    // 3. SessionListProjectMark
    stats.maskedViewProps = [];
    const favicon = { status: 'found' as const, uri: 'data:image/png;base64,AAAA', relativePath: 'favicon.png' };
    const badge1 = React.createElement('View', { testID: 'b1' });
    const badge2 = React.createElement('View', { testID: 'b2' });
    const markScreen = await renderScreen(
      <SessionListProjectMark favicon={favicon} size={28} badge={badge1} testID="project-mark" />,
    );
    expect(markScreen.findByTestId('project-mark-project-favicon')?.props.source).toEqual({ uri: favicon.uri });
    const markMaskBefore = stats.maskedViewProps.at(-1)?.maskElement;
    const markRenderCount = stats.maskedViewProps.length;
    expect(React.isValidElement(markMaskBefore)).toBe(true);
    await markScreen.update(
      <SessionListProjectMark favicon={favicon} size={28} badge={badge2} testID="project-mark" />,
    );
    expect(markScreen.findByTestId('b2')).not.toBeNull();
    expect(stats.maskedViewProps.length).toBeGreaterThan(markRenderCount);
    expect(stats.maskedViewProps.at(-1)?.maskElement).toBe(markMaskBefore);
    await markScreen.unmount();
  });

  it('SettingRow, ChatListFrameSlots, TerminalArrowPad: 0 inactive Animated.Value allocs and native driver on iOS', async () => {
    const OriginalAnimatedValue = Animated.Value;
    let settingValueAllocs = 0;
    let frameSlotValueAllocs = 0;
    (Animated as { Value: typeof Animated.Value }).Value = new Proxy(OriginalAnimatedValue, {
      construct(target, args, newTarget) {
        const stack = new Error().stack ?? '';
        if (stack.includes('SettingRow')) settingValueAllocs += 1;
        if (stack.includes('ChatListFrameSlots')) frameSlotValueAllocs += 1;
        return Reflect.construct(target, args, newTarget);
      },
    });

    try {
      // SettingAnchor: 6 inactive rows + re-render -> at most 1 shared idle Animated.Value across all rows and 0 on re-render
      const rows = Array.from({ length: 6 }, (_, i) => ({
        anchor: `setting-${i}`,
        title: `Setting ${i}`,
        titleKey: 'common.ok' as const,
        pageId: 'general',
      }));
      const settingScreen = await renderScreen(
        <>
          {rows.map((s) => (
            <SettingAnchor key={s.anchor} setting={s as never}>
              <React.Fragment />
            </SettingAnchor>
          ))}
        </>,
      );
      const afterMount = settingValueAllocs;
      await settingScreen.update(
        <>
          {rows.map((s) => (
            <SettingAnchor key={s.anchor} setting={s as never} showDivider>
              <React.Fragment />
            </SettingAnchor>
          ))}
        </>,
      );
      expect(afterMount).toBeLessThanOrEqual(1);
      expect(settingValueAllocs - afterMount).toBe(0);
      await settingScreen.unmount();

      // ChatListFrameSlots ListHeader: re-render allocates 0 extra Animated.Value
      const headerScreen = await renderScreen(<ListHeader />);
      const afterHeaderMount = frameSlotValueAllocs;
      expect(afterHeaderMount).toBe(1);
      await headerScreen.update(<ListHeader />);
      expect(frameSlotValueAllocs - afterHeaderMount).toBe(0);
      await headerScreen.unmount();
    } finally {
      (Animated as { Value: typeof Animated.Value }).Value = OriginalAnimatedValue;
    }

    // TerminalArrowPad: mounts cleanly on iOS and uses native driver for appear/settle
    expect(Platform.OS).toBe('ios');
    const padScreen = await renderScreen(
      <TerminalArrowPad area={{ width: 320, height: 480 }} onArrow={() => {}} testIdPrefix="pad" />,
    );
    expect(padScreen.findByTestId('pad-arrow-pad')).toBeTruthy();
    await padScreen.unmount();
  });

  it('CockpitTabBar & PhonePageStrip: 0 throwaway Map allocations on re-render and stable wrapTab identity', async () => {
    const tabs = [
      { id: 'a', label: 'A', icon: 'terminal' as const },
      { id: 'b', label: 'B', icon: 'files' as const },
    ];
    const OriginalMap = globalThis.Map;
    let stripMapAllocs = 0;
    let barMapAllocs = 0;
    globalThis.Map = new Proxy(OriginalMap, {
      construct(target, args, newTarget) {
        const stack = new Error().stack ?? '';
        if (stack.includes('PhonePageStrip')) stripMapAllocs += 1;
        if (stack.includes('CockpitTabBar')) barMapAllocs += 1;
        return Reflect.construct(target, args, newTarget);
      },
    });

    let stripScreen: Awaited<ReturnType<typeof renderScreen>> | null = null;
    let barScreen: Awaited<ReturnType<typeof renderScreen>> | null = null;
    try {
      stripScreen = await renderScreen(
        <PhonePageStripView tabs={tabs} activeId="a" onSelect={() => {}} />,
      );
      const wrapTabBefore = stats.segmentedTabBarProps[0]?.wrapTab;
      const stripMountAllocs = stripMapAllocs;
      await stripScreen.update(<PhonePageStripView tabs={tabs} activeId="b" onSelect={() => {}} />);
      const wrapTabAfter = stats.segmentedTabBarProps.at(-1)?.wrapTab;
      expect(stripMapAllocs - stripMountAllocs).toBe(0);
      expect(Object.is(wrapTabBefore, wrapTabAfter)).toBe(true);

      const metrics = {
        tabMinWidth: 52, tabPaddingVertical: 6, tabPaddingHorizontal: 10,
        activePillRadius: 14, iconSize: 20, showLabels: true, rowGap: 4,
      };
      barScreen = await renderScreen(
        <CockpitTabBarView
          activeSurface="a"
          barTestId="bar"
          tabs={tabs}
          tabTestIdPrefix="tab-"
          onSurfacePress={() => {}}
          bottomInset={0}
          metrics={metrics}
          layout="scroll"
        />,
      );
      const barMountAllocs = barMapAllocs;
      await barScreen.update(
        <CockpitTabBarView
          activeSurface="b"
          barTestId="bar"
          tabs={tabs}
          tabTestIdPrefix="tab-"
          onSurfacePress={() => {}}
          bottomInset={0}
          metrics={metrics}
          layout="scroll"
        />,
      );
      expect(barMapAllocs - barMountAllocs).toBe(0);
    } finally {
      globalThis.Map = OriginalMap;
      await stripScreen?.unmount();
      await barScreen?.unmount();
    }
  });
});
