// @vitest-environment jsdom
import * as React from 'react';
import Color from 'color';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SegmentedTab } from './SegmentedTabBar';
import { installNavigationCommonModuleMocks } from './navigationTestHelpers';
import { renderScreen } from '@/dev/testkit';
import { darkTheme, lightTheme } from '@/theme';
import { HappierMaterialRoleProvider } from '@happier-dev/plugin-ui/presentation';

const materialThemeState = vi.hoisted(() => ({ dark: false }));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installNavigationCommonModuleMocks({
  unistyles: async () => {
    const { createUnistylesMock } =
      await import('@/dev/testkit/mocks/unistyles');
    const boundary = await createUnistylesMock();
    return {
      ...boundary,
      StyleSheet: {
        ...boundary.StyleSheet,
        create: (input: unknown) => {
          if (typeof input !== 'function') return boundary.StyleSheet.create(input);
          const { rt } = boundary.useUnistyles();
          const lightStyles = boundary.StyleSheet.create(input);
          if (typeof lightStyles !== 'object' || lightStyles === null) throw new Error('Expected a stylesheet');
          let darkStyles: Record<PropertyKey, unknown> | undefined;
          return new Proxy(lightStyles, {
            get: (target, key) => {
              if (!materialThemeState.dark) return Reflect.get(target, key);
              darkStyles ??= input(darkTheme, rt);
              return darkStyles?.[key];
            },
          });
        },
      },
      useUnistyles: () => ({
        ...boundary.useUnistyles(),
        theme: materialThemeState.dark ? darkTheme : lightTheme,
      }),
    };
  },
  reactNative: async () => {
    const { createReactNativeWebMock } =
      await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
      View: 'View',
      Pressable: React.forwardRef((props: any, ref: any) =>
        React.createElement('Pressable', { ...props, ref }, props.children),
      ),
    });
  },
});

const { useGlassMaterialColorResolver } =
  await import('@/components/ui/glass/useGlassSurfaceColor');
const { useUnistyles } = await import('react-native-unistyles');

// Collect the real component graph before the interaction-test deadline starts.
await import('./SegmentedTabBar');

const theme = lightTheme;

// Selection, keyboard and overflow semantics are frame-independent: these suites run without a frame clock, where a
// press reaches its owner at once. The press-feedback suite below installs the frame clock and owns the timing.
beforeEach(() => { vi.stubGlobal('requestAnimationFrame', undefined); });
afterEach(() => { vi.unstubAllGlobals(); });

const TABS: ReadonlyArray<SegmentedTab<'alpha' | 'beta' | 'gamma'>> = [
  { id: 'alpha', label: 'Alpha' },
  { id: 'beta', label: 'Beta' },
  { id: 'gamma', label: 'Gamma' },
];

function FloatingSegmentScene(props: Readonly<{ children: React.ReactNode }>) {
  const { theme } = useUnistyles();
  const resolveMaterialColor = useGlassMaterialColorResolver('floating');
  return (
    <HappierMaterialRoleProvider
      role="floating"
      translucentColor={theme.colors.surface.selected}
      resolveMaterialColor={resolveMaterialColor}
    >
      {props.children}
    </HappierMaterialRoleProvider>
  );
}

type RenderedScreen = Awaited<ReturnType<typeof renderScreen>>;

function flattenStyle(style: unknown): Record<string, unknown> {
  if (typeof style === 'function') {
    return flattenStyle(
      style({ pressed: false, hovered: false, focused: false }),
    );
  }
  if (Array.isArray(style)) {
    return style.reduce<Record<string, unknown>>(
      (acc, entry) => ({
        ...acc,
        ...flattenStyle(entry),
      }),
      {},
    );
  }
  return style !== null && typeof style === 'object'
    ? (style as Record<string, unknown>)
    : {};
}

function requireTab(screen: RenderedScreen, testID: string) {
  const tab = screen.findHostByTestId(testID);
  expect(tab).toBeTruthy();
  return tab!;
}

function requireTabLabel(screen: RenderedScreen, testID: string): string {
  const tab = requireTab(screen, testID);
  const labelNode = tab.findByType('Text' as never);
  return labelNode.children
    .filter((child): child is string => typeof child === 'string')
    .join('');
}

/**
 * The drawn segment: the Pressable is the press FRAME (transparent, grown by padding and pulled
 * back by an equal negative margin), and its first child View is the box that actually paints.
 */
function requireTabSurface(screen: RenderedScreen, testID: string) {
  const surface = requireTab(screen, testID).findAllByType('View' as never)[0];
  expect(surface).toBeTruthy();
  return surface!;
}

/** The semantic row owns the accessible name independently of the track paint. */
function requireTabList(screen: RenderedScreen, testID: string) {
  let node = requireTab(screen, testID).parent;
  while (node && node.props?.accessibilityRole !== 'tablist')
    node = node.parent;
  expect(node).toBeTruthy();
  return node!;
}

/** The track the segments sit in. Its padding is the only vertical space the frame may take. */
function requireTrack(screen: RenderedScreen, testID: string) {
  // The painted track owns the root surface; the semantic tab row sits inside it and
  // remains mounted when fit measurement turns on or off.
  let node = requireTab(screen, testID).parent;
  while (node && !(node.props?.dataSet?.surface === 'tab-bar' && node.props?.dataSet?.part === 'root'))
    node = node.parent;
  expect(node).toBeTruthy();
  return node!;
}

/**
 * Every vertical number this component actually renders, read back off the tree.
 *
 * Deliberately NOT a copy of the implementation's constants: a literal mirrored from the source
 * moves with it, so an assertion against that literal can never fail. These are the numbers a
 * browser would see.
 */
function measureSegment(screen: RenderedScreen, testID: string) {
  const frame = flattenStyle(requireTab(screen, testID).props.style);
  const surface = flattenStyle(requireTabSurface(screen, testID).props.style);
  const track = flattenStyle(requireTrack(screen, testID).props.style);
  return {
    framePaddingY: (frame.paddingVertical ?? 0) as number,
    frameMarginY: (frame.marginVertical ?? 0) as number,
    surfacePaddingY: (surface.paddingVertical ?? 0) as number,
    // The segment's own edge is part of what a browser draws (a hairline, 1px on the web).
    surfaceBorderY: (surface.borderWidth ?? 0) as number,
    trackPadding: (track.padding ?? 0) as number,
  };
}

/** The rendered glyph slot of an icon-only bar — the one content box whose height IS in the tree. */
function measureIconSlotHeight(screen: RenderedScreen, testID: string): number {
  const slot = requireTab(screen, testID).findByType('Glyph' as never).parent!;
  return flattenStyle(slot.props.style).height as number;
}

const ICON_TABS: ReadonlyArray<SegmentedTab<'alpha' | 'beta' | 'gamma'>> =
  TABS.map((tab) => ({
    ...tab,
    icon: React.createElement('Glyph', { key: tab.id }),
  }));

/** WCAG 2.2 Level AA, SC 2.5.8 Target Size (Minimum): 24 x 24 CSS px. */
const WCAG_MINIMUM_TARGET_PX = 24;

describe('SegmentedTabBar', () => {
  it('measures a compact value row at the size it draws, so a row that fits is not turned into a select', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const screen = await renderScreen(<SegmentedTabBar role="radiogroup" compact tabs={TABS} activeTabId="alpha"
      onSelectTab={() => {}} testIDPrefix="seg" overflow={{ label: 'More' }} />);
    const sizes = screen.root.findAll((node) => node.children?.[0] === TABS[1]!.label && node.props.style !== undefined)
      .map((node) => flattenStyle(node.props.style).fontSize);
    // Off-screen measuring copies plus the drawn segment; one size, or the fit decides on a wider row than it paints.
    expect(sizes.length).toBeGreaterThan(1);
    expect(new Set(sizes).size).toBe(1);
    await screen.unmount();
  });

  it('keeps Customize reachable when every page fits and no page is in overflow', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
    const customize = vi.fn();
    const screen = await renderScreen(<SegmentedTabBar tabs={TABS} activeTabId="alpha" onSelectTab={() => {}}
      overflow={{ label: 'More', actions: [{ id: 'customize', label: 'Customize', onPress: customize }] }} />);
    const menu = screen.findAllByType(DropdownMenu)[0];
    expect(menu).toBeDefined();
    expect(menu!.props.items).toHaveLength(1);
    await act(async () => menu!.props.onSelect(menu!.props.items[0].id));
    expect(customize).toHaveBeenCalledTimes(1);
  });

  it('keeps a page that needs the person visible on More when it moves there', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const screen = await renderScreen(<SegmentedTabBar tabs={TABS} activeTabId="alpha" onSelectTab={() => {}} testIDPrefix="pages"
      overflow={{ label: 'More', items: [{ id: 'security' as 'alpha', label: 'Security', count: '3', countTone: 'warning' }] }} />);
    const more = screen.root.find((node) => node.props.testID === 'pages:more' && node.props.accessibilityRole === 'button');
    expect(more.props.accessibilityLabel).toContain('Security 3');
    const { TabBadge } = await import('@/components/ui/navigation/tabBadge/TabBadge');
    expect(more.findAllByType(TabBadge)).toHaveLength(1);
    await screen.unmount();
  });

  it('marks More in the worst tone behind it: a failure is rose, a wait is amber', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const { TabBadge } = await import('@/components/ui/navigation/tabBadge/TabBadge');
    const failing = { id: 'services' as 'alpha', label: 'Services', count: '2', countTone: 'danger' as const };
    const waiting = { id: 'security' as 'alpha', label: 'Security', count: '3', countTone: 'warning' as const };
    for (const [items, tone] of [[[waiting, failing], 'danger'], [[waiting], 'attention']] as const) {
      const screen = await renderScreen(<SegmentedTabBar tabs={TABS} activeTabId="alpha" onSelectTab={() => {}} testIDPrefix="pages"
        overflow={{ label: 'More', items }} />);
      const more = screen.root.find((node) => node.props.testID === 'pages:more' && node.props.accessibilityRole === 'button');
      expect(more.findAllByType(TabBadge).map((badge) => badge.props.tone)).toEqual([tone]);
      await screen.unmount();
    }
  });

  it('keeps More quiet when nothing behind it needs the person', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const screen = await renderScreen(<SegmentedTabBar tabs={TABS} activeTabId="alpha" onSelectTab={() => {}} testIDPrefix="pages"
      overflow={{ label: 'More', items: [{ id: 'logs' as 'alpha', label: 'Logs', count: '12' }] }} />);
    const more = screen.root.find((node) => node.props.testID === 'pages:more' && node.props.accessibilityRole === 'button');
    expect(more.props.accessibilityLabel).toBe('More');
    const { TabBadge } = await import('@/components/ui/navigation/tabBadge/TabBadge');
    expect(more.findAllByType(TabBadge)).toHaveLength(0);
    await screen.unmount();
  });

  it('keeps More beside the tablist, never inside it: a tablist owns only tabs (axe aria-required-children)', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
    const screen = await renderScreen(<SegmentedTabBar tabs={TABS} activeTabId="alpha" onSelectTab={() => {}}
      accessibilityLabel="Pages" overflow={{ label: 'More', actions: [{ id: 'customize', label: 'Customize', onPress: () => {} }] }} />);
    const tablists = screen.root.findAll((node) => node.props.accessibilityRole === 'tablist');
    expect(new Set(tablists.map((node) => node.props.accessibilityLabel))).toEqual(new Set(['Pages']));
    expect(screen.findAllByType(DropdownMenu)).toHaveLength(1);
    for (const tablist of tablists) {
      expect(tablist.findAllByType(DropdownMenu)).toHaveLength(0);
      expect(tablist.findAll((node) => node.props.accessibilityRole === 'tab').length).toBeGreaterThan(0);
    }
    await screen.unmount();
  });

  it.each([false, true])(
    'keeps the selected thumb and its gradient solid inside floating material (dark=%s)',
    async (dark) => {
      const { SegmentedTabBar } = await import('./SegmentedTabBar');
      const activeTheme = dark ? darkTheme : lightTheme;
      materialThemeState.dark = dark;
      try {
        // Before its segment is measured the chosen segment paints itself; after, the shared thumb does.
        for (const measured of [false, true]) {
          const screen = await renderScreen(
            <FloatingSegmentScene>
              <SegmentedTabBar
                tabs={TABS}
                activeTabId="beta"
                onSelectTab={() => {}}
                testIDPrefix="material-seg"
              />
            </FloatingSegmentScene>,
          );
          if (measured) {
            await act(async () => {
              requireTab(screen, 'material-seg:beta').props.onLayout({
                nativeEvent: { layout: { x: 46, width: 44, y: 2, height: 24 } },
              });
            });
          }
          const thumb = measured
            ? screen.findByTestId('material-seg:thumb')!
            : requireTabSurface(screen, 'material-seg:beta');
          expect(flattenStyle(thumb.props.style).backgroundColor).toBe(
            activeTheme.colors.segmentedControl.activeBackground,
          );
          const gradient = flattenStyle(thumb.props.style);
          for (const color of activeTheme.colors.segmentedControl.activeGradient
            ?.colors ?? []) {
            expect(gradient?.backgroundImage).toContain(color);
          }
          await screen.unmount();
        }
      } finally {
        materialThemeState.dark = false;
      }
    },
  );

  it.each([false, true])(
    'keeps the selected pill fill paired with its label in floating material (dark=%s)',
    async (dark) => {
      const { SegmentedTabBar } = await import('./SegmentedTabBar');
      const activeTheme = dark ? darkTheme : lightTheme;
      materialThemeState.dark = dark;
      try {
        const screen = await renderScreen(
          <FloatingSegmentScene>
            <SegmentedTabBar
              tabs={TABS}
              activeTabId="beta"
              onSelectTab={() => {}}
              presentation="pills"
              testIDPrefix="material-pills"
            />
          </FloatingSegmentScene>,
        );
        const selected = requireTabSurface(screen, 'material-pills:beta');
        const fill = flattenStyle(selected.props.style);
        const label = flattenStyle(selected.findByType('Text' as never).props.style);
        expect(label.color).toBe(activeTheme.colors.button.primary.tint);
        expect(fill.backgroundColor).toBe(activeTheme.colors.button.primary.background);
        await screen.unmount();
      } finally {
        materialThemeState.dark = false;
      }
    },
  );

  it.each([false, true])(
    'keeps the track a recess inside floating material on the web, so the chosen segment stands above it (dark=%s)',
    async (dark) => {
      const { SegmentedTabBar } = await import('./SegmentedTabBar');
      const { Platform } = await import('react-native');
      const activeTheme = dark ? darkTheme : lightTheme;
      const previousPlatform = Platform.OS;
      materialThemeState.dark = dark;
      (Platform as { OS: string }).OS = 'web';
      try {
        const screen = await renderScreen(
          <FloatingSegmentScene>
            <SegmentedTabBar tabs={TABS} activeTabId="beta" onSelectTab={() => {}} compact testIDPrefix="material-track" />
          </FloatingSegmentScene>,
        );
        // The track is the one painted through the plane's nested colour mix.
        const trackPaints = screen
          .findAllByType('View' as never)
          .map((node) => flattenStyle(node.props.style).backgroundColor)
          .filter((paint): paint is string => typeof paint === 'string' && paint.includes('color-mix'));
        expect(trackPaints).toHaveLength(1);
        // The plane's control fill is for fields and chips; a recess painted with it rises to or above the thumb.
        expect(trackPaints[0]).toContain(activeTheme.colors.segmentedControl.trackBackground);
        expect(trackPaints[0]).not.toContain(activeTheme.colors.surface.selected);
        await screen.unmount();
      } finally {
        (Platform as { OS: string }).OS = previousPlatform;
        materialThemeState.dark = false;
      }
    },
  );

  it.each([false, true])(
    'draws the chosen segment of a glass track as a tint of ink over the glass, never a solid island (owner 11-11 #11, dark=%s)',
    async (dark) => {
      const { SegmentedTabBar } = await import('./SegmentedTabBar');
      const activeTheme = dark ? darkTheme : lightTheme;
      materialThemeState.dark = dark;
      try {
        for (const measured of [false, true]) {
          const screen = await renderScreen(
            <SegmentedTabBar
              tabs={TABS}
              activeTabId="beta"
              onSelectTab={() => {}}
              presentation="segmented"
              glassTrack
              testIDPrefix="glass-seg"
            />,
          );
          if (measured) {
            await act(async () => {
              requireTab(screen, 'glass-seg:beta').props.onLayout({
                nativeEvent: { layout: { x: 46, width: 44, y: 2, height: 24 } },
              });
            });
          }
          const thumb = measured
            ? screen.findByTestId('glass-seg:thumb')!
            : requireTabSurface(screen, 'glass-seg:beta');
          expect(flattenStyle(thumb.props.style).backgroundColor).toBe(
            activeTheme.colors.surface.selectedFocused,
          );
          const gradient = thumb
            .findAllByType('View' as never)
            .map((node) => flattenStyle(node.props.style))
            .find((style) => typeof style.backgroundImage === 'string');
          expect(gradient).toBeUndefined();
          await screen.unmount();
        }
      } finally {
        materialThemeState.dark = false;
      }
    },
  );

  it('renders all tab labels', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const screen = await renderScreen(
      <SegmentedTabBar
        tabs={TABS}
        activeTabId="alpha"
        onSelectTab={() => {}}
        testIDPrefix="seg"
      />,
    );

    expect(requireTabLabel(screen, 'seg:alpha')).toBe('Alpha');
    expect(requireTabLabel(screen, 'seg:beta')).toBe('Beta');
    expect(requireTabLabel(screen, 'seg:gamma')).toBe('Gamma');
  });

  it('draws a tab shortcut as one keycap per key beside its label, and names it', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const screen = await renderScreen(
      <SegmentedTabBar
        tabs={[{ id: 'alpha', label: 'Screenshot', shortcut: 'Cmd+Shift+2' }, { id: 'beta', label: 'Recording' }]}
        activeTabId="alpha"
        onSelectTab={() => {}}
        testIDPrefix="seg"
      />,
    );

    // The label stays the name alone: the keys are keycaps after it, not words run into it.
    const texts = requireTab(screen, 'seg:alpha')
      .findAllByType('Text' as never)
      .map((node) => node.children.filter((child): child is string => typeof child === 'string').join(''));
    expect(texts).toEqual(['Screenshot', '⇧', '⌘', '2']);
    expect(requireTab(screen, 'seg:alpha').props.accessibilityLabel).toBe('Screenshot Cmd+Shift+2');
  });

  it('calls onSelectTab with the tab id when a tab is pressed', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const onSelectTab = vi.fn();

    const screen = await renderScreen(
      <SegmentedTabBar
        tabs={TABS}
        activeTabId="alpha"
        onSelectTab={onSelectTab}
        testIDPrefix="seg"
      />,
    );

    screen.pressByTestId('seg:beta');
    expect(onSelectTab).toHaveBeenCalledTimes(1);
    expect(onSelectTab).toHaveBeenCalledWith('beta');

    screen.pressByTestId('seg:gamma');
    expect(onSelectTab).toHaveBeenCalledTimes(2);
    expect(onSelectTab).toHaveBeenCalledWith('gamma');
  });

  it('sets testIDs when testIDPrefix is provided', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const screen = await renderScreen(
      <SegmentedTabBar
        tabs={TABS}
        activeTabId="alpha"
        onSelectTab={() => {}}
        testIDPrefix="seg"
      />,
    );

    expect(screen.findByTestId('seg:alpha')?.props.testID).toBe('seg:alpha');
    expect(screen.findByTestId('seg:beta')?.props.testID).toBe('seg:beta');
    expect(screen.findByTestId('seg:gamma')?.props.testID).toBe('seg:gamma');
  });

  it('does not set testIDs when testIDPrefix is omitted', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const screen = await renderScreen(
      <SegmentedTabBar
        tabs={TABS}
        activeTabId="alpha"
        onSelectTab={() => {}}
      />,
    );

    for (const tabId of ['alpha', 'beta', 'gamma'] as const) {
      expect(screen.findByTestId(tabId)).toBeNull();
    }
  });

  // The visible control is padding-driven, exactly as it was before a `minHeight: 44` was added
  // to buy a web target: that inflated the DRAWN box by ~15px in every consumer. The target now
  // comes from the press frame, which is invisible because its padding is cancelled by an equal
  // negative margin.
  it('draws each segment at its padding-driven height, not at the platform target', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');

    const regular = await renderScreen(
      <SegmentedTabBar
        tabs={TABS}
        activeTabId="alpha"
        onSelectTab={() => {}}
        testIDPrefix="seg"
      />,
    );
    const regularFrame = flattenStyle(
      requireTab(regular, 'seg:alpha').props.style,
    );
    const regularSurface = flattenStyle(
      requireTabSurface(regular, 'seg:alpha').props.style,
    );
    expect((regularSurface.paddingVertical as number) + (regularSurface.borderWidth as number)).toBe(6);
    expect(regularSurface.minHeight).toBeUndefined();
    expect(regularFrame.minHeight).toBeUndefined();

    const compact = await renderScreen(
      <SegmentedTabBar
        tabs={TABS}
        activeTabId="alpha"
        onSelectTab={() => {}}
        testIDPrefix="seg"
        compact
      />,
    );
    const compactSurface = flattenStyle(
      requireTabSurface(compact, 'seg:alpha').props.style,
    );
    expect((compactSurface.paddingVertical as number) + (compactSurface.borderWidth as number)).toBe(4);
    expect(compactSurface.minHeight).toBeUndefined();
    expect(
      flattenStyle(requireTab(compact, 'seg:alpha').props.style).minHeight,
    ).toBeUndefined();

    // Compact stays meaningfully shorter than the default.
    expect(
      flattenStyle(requireTabSurface(compact, 'seg:alpha').props.style)
        .paddingVertical as number,
    ).toBeLessThan(
      flattenStyle(requireTabSurface(regular, 'seg:alpha').props.style)
        .paddingVertical as number,
    );
  });

  // A01 owner ruling: 44 px vertically, own width horizontally; drawn geometry stays fixed.
  it('reaches the vertical target without overlapping flush siblings or changing the drawing', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const { Platform } = await import('react-native');
    const { HappierUiPlatformProvider } =
      await import('@happier-dev/plugin-ui/environment');
    const { HAPPIER_SEGMENTED_METRICS } =
      await import('@happier-dev/plugin-ui/presentation');
    const { readHitArea } = await import('@/dev/testkit/harness/hitFrameReach');
    const previousPlatform = Platform.OS;

    for (const [platform, target] of [
      ['ios', 44],
      ['android', 48],
    ] as const) {
      (Platform as { OS: string }).OS = platform;
      try {
        for (const compact of [false, true] as const) {
          const screen = await renderScreen(
            <HappierUiPlatformProvider
              platform={{ platform, colorScheme: 'light' }}
            >
              <SegmentedTabBar
                tabs={TABS}
                activeTabId="alpha"
                onSelectTab={() => {}}
                testIDPrefix="seg"
                compact={compact}
              />
            </HappierUiPlatformProvider>,
          );
          const drawn = { width: 80, height: compact ? 20 : 28 };
          await act(async () => {
            TABS.forEach((tab, index) => requireTab(screen, `seg:${tab.id}`).props.onLayout?.({
              nativeEvent: { layout: { x: index * drawn.width, y: 0, ...drawn } },
            }));
          });
          const frame = flattenStyle(
            requireTab(screen, 'seg:alpha').props.style,
          );
          // Nothing drawn or laid out for the target: no padding, no compensating margin.
          expect(frame.paddingVertical ?? 0).toBe(0);
          expect(frame.marginVertical ?? 0).toBe(0);
          const area = readHitArea(requireTab(screen, 'seg:alpha'), drawn);
          const trackPadding = HAPPIER_SEGMENTED_METRICS.trackPaddingPx;
          const context = `${platform}/${compact ? 'compact' : 'regular'}`;
          expect(`${context}: ${area.insets.top}`).toBe(
            `${context}: ${(target - drawn.height) / 2}`,
          );
          expect(`${context}: ${area.insets.bottom}`).toBe(
            `${context}: ${area.insets.top}`,
          );
          // Segments are flush siblings: the horizontal budget is zero.
          expect(area.insets.left).toBe(0);
          expect(area.insets.right).toBe(0);
          for (const tab of TABS) {
            const segment = readHitArea(requireTab(screen, `seg:${tab.id}`), drawn);
            expect(segment.height).toBeGreaterThanOrEqual(44);
            expect(segment.width).toBeGreaterThanOrEqual(24);
            expect(segment.insets.left + segment.insets.right).toBe(0);
          }
          expect(trackPadding).toBeGreaterThan(0);
        }
      } finally {
        (Platform as { OS: string }).OS = previousPlatform;
      }
    }
  });

  it('reaches 44 vertically and at least 24 horizontally on the icon-only path', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const { Platform } = await import('react-native');
    const { readHitArea } = await import('@/dev/testkit/harness/hitFrameReach');
    const previousPlatform = Platform.OS;

    for (const platform of ['web', 'android'] as const) {
      (Platform as { OS: string }).OS = platform;
      try {
        for (const compact of [false, true] as const) {
          const screen = await renderScreen(
            <SegmentedTabBar
              tabs={ICON_TABS}
              activeTabId="alpha"
              onSelectTab={() => {}}
              testIDPrefix="seg"
              compact={compact}
            />,
          );
          const measured = measureSegment(screen, 'seg:alpha');
          const drawnHeight =
            measureIconSlotHeight(screen, 'seg:alpha') +
            (measured.surfacePaddingY + measured.surfaceBorderY) * 2;
          const drawn = { width: 40, height: drawnHeight };
          await act(async () => {
            requireTab(screen, 'seg:alpha').props.onLayout?.({
              nativeEvent: { layout: { x: 0, y: 0, ...drawn } },
            });
          });
          const context = `${platform}/${compact ? 'compact' : 'regular'}`;
          // An icon bar is as tall as a label bar (the lab's 28, 20 compact), drawn the same under every pointer;
          // invisible vertical reach supplies the 44 px target.
          expect(`${context}: ${drawnHeight}`).toBe(
            `${context}: ${compact ? 20 : 28}`,
          );
          const area = readHitArea(requireTab(screen, 'seg:alpha'), drawn);
          expect(`${context}: ${area.height >= WCAG_MINIMUM_TARGET_PX}`).toBe(
            `${context}: true`,
          );
          expect(area.height).toBeGreaterThanOrEqual(44);
        }
      } finally {
        (Platform as { OS: string }).OS = previousPlatform;
      }
    }
  });

  // Segments sit flush inside the track (no gap), so the horizontal budget is zero: any sideways
  // growth would put two tab targets on top of each other, which DESIGN.md forbids outright.
  it('never widens a segment press frame into its flush neighbour', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const screen = await renderScreen(
      <SegmentedTabBar
        tabs={TABS}
        activeTabId="alpha"
        onSelectTab={() => {}}
        testIDPrefix="seg"
      />,
    );

    for (const tabId of ['alpha', 'beta', 'gamma'] as const) {
      const frame = flattenStyle(
        requireTab(screen, `seg:${tabId}`).props.style,
      );
      expect(frame.marginHorizontal ?? 0).toBe(0);
      expect(frame.marginLeft ?? 0).toBe(0);
      expect(frame.marginRight ?? 0).toBe(0);
      expect(frame.paddingHorizontal ?? 0).toBe(0);
    }
  });

  // A 44px per-segment floor multiplies: six effort segments needed 6x44 + 4 = 268px of track,
  // and `minWidth` beats `flexShrink`, so a narrower card overflowed instead of sharing the row.
  // WCAG 2.2 AA SC 2.5.8's 24px is the floor that actually governs a dense flush row.
  it('caps the per-segment width floor at the WCAG target size so a many-segment bar still fits', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const screen = await renderScreen(
      <SegmentedTabBar
        tabs={TABS}
        activeTabId="alpha"
        onSelectTab={() => {}}
        testIDPrefix="seg"
        compact
      />,
    );

    const frame = flattenStyle(requireTab(screen, 'seg:alpha').props.style);
    expect(frame.minWidth).toBe(24);
    expect((frame.minWidth as number) * 6 + 4).toBeLessThanOrEqual(148);
  });

  it('draws a segment at its design size under every pointer: a precise pointer keeps the dense 28px control, a finger only reaches past it', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const { Platform } = await import('react-native');
    const previousPlatform = Platform.OS;
    try {
      for (const platform of ['ios', 'android', 'web'] as const) {
        (Platform as { OS: string }).OS = platform;
        const screen = await renderScreen(
          <SegmentedTabBar
            tabs={TABS}
            activeTabId="alpha"
            onSelectTab={() => {}}
            testIDPrefix="seg"
          />,
        );
        const frame = flattenStyle(requireTab(screen, 'seg:alpha').props.style);
        const surface = flattenStyle(
          requireTabSurface(screen, 'seg:alpha').props.style,
        );
        expect(frame.minWidth).toBe(24);
        expect(frame.minHeight).toBeUndefined();
        expect(surface.minHeight).toBeUndefined();
        // The padding-driven 28px segment inside the 2px track (32 tall), never a 44px phone target.
        expect(((surface.paddingVertical as number) + (surface.borderWidth as number)) * 2 + 16 + 4).toBe(32);
      }
    } finally {
      (Platform as { OS: string }).OS = previousPlatform;
    }
  });

  it("draws an icon bar and a label bar at one height: the lab's 28px segment in a 32px track", async () => {
    const { SegmentedTabBar, SEGMENTED_TAB_ICON_SIZE_PX } =
      await import('./SegmentedTabBar');
    const drawn = async (tabs: typeof TABS, prefix: string) => {
      const screen = await renderScreen(
        <SegmentedTabBar
          tabs={tabs}
          activeTabId="alpha"
          onSelectTab={() => {}}
          testIDPrefix={prefix}
        />,
      );
      const surface = flattenStyle(
        requireTabSurface(screen, `${prefix}:alpha`).props.style,
      );
      const label = requireTab(screen, `${prefix}:alpha`).findAllByType(
        'Text' as never,
      )[0];
      const content = label
        ? (flattenStyle(label.props.style).lineHeight as number)
        : measureIconSlotHeight(screen, `${prefix}:alpha`);
      return ((surface.paddingVertical as number) + (surface.borderWidth as number)) * 2 + content;
    };
    const labelled = await drawn(TABS, 'txt');
    const iconic = await drawn(ICON_TABS, 'ico');
    expect(labelled).toBe(28);
    expect(iconic).toBe(labelled);
    expect(SEGMENTED_TAB_ICON_SIZE_PX).toBe(16);
  });

  // Icons replace labels only when EVERY tab supplies one. A mixed bar keeps all labels,
  // including identity marks beside the named dashboard they identify.
  it('renders an icon-only bar with the label as its accessible name, and keeps mixed bars textual', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const { SEGMENTED_TAB_ICON_SIZE_PX } = await import('./SegmentedTabBar');

    const iconic = await renderScreen(
      <SegmentedTabBar
        tabs={ICON_TABS}
        activeTabId="alpha"
        onSelectTab={() => {}}
        testIDPrefix="seg"
      />,
    );
    const alpha = requireTab(iconic, 'seg:alpha');
    expect(alpha.findAllByType('Text' as never)).toHaveLength(0);
    expect(alpha.findAllByType('Glyph' as never)).toHaveLength(1);
    expect(alpha.props.accessibilityLabel).toBe('Alpha');
    // The glyph slot is sized to the glyph, not to the 16px label it replaces.
    expect(measureIconSlotHeight(iconic, 'seg:alpha')).toBe(
      SEGMENTED_TAB_ICON_SIZE_PX,
    );

    const mixed = await renderScreen(
      <SegmentedTabBar
        tabs={[ICON_TABS[0]!, TABS[1]!, TABS[2]!]}
        activeTabId="alpha"
        onSelectTab={() => {}}
        testIDPrefix="mix"
      />,
    );
    expect(requireTabLabel(mixed, 'mix:alpha')).toBe('Alpha');
    expect(
      requireTab(mixed, 'mix:alpha').findAllByType('Glyph' as never),
    ).toHaveLength(1);
    expect(requireTabLabel(mixed, 'mix:beta')).toBe('Beta');
    expect(
      requireTab(mixed, 'mix:beta').findAllByType('Glyph' as never),
    ).toHaveLength(0);
    expect(requireTabLabel(mixed, 'mix:gamma')).toBe('Gamma');
    expect(
      (requireTab(mixed, 'mix:alpha').props as { title?: string }).title,
    ).toBeUndefined();
  });

  // Selection still works through an icon-only bar: the glyph is the only thing to press.
  it('selects through an icon-only segment', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const onSelectTab = vi.fn();
    const screen = await renderScreen(
      <SegmentedTabBar
        tabs={ICON_TABS}
        activeTabId="alpha"
        onSelectTab={onSelectTab}
        testIDPrefix="seg"
      />,
    );

    screen.pressByTestId('seg:gamma');
    expect(onSelectTab).toHaveBeenCalledTimes(1);
    expect(onSelectTab).toHaveBeenCalledWith('gamma');
  });

  it('applies active styles only to the active tab', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const screen = await renderScreen(
      <SegmentedTabBar
        tabs={TABS}
        activeTabId="beta"
        onSelectTab={() => {}}
        testIDPrefix="seg"
      />,
    );

    // Tabs should expose the selected state for accessibility (web: aria-selected).
    expect(screen.findByTestId('seg:beta')?.props.accessibilityRole).toBe(
      'tab',
    );
    expect(screen.findByTestId('seg:beta')?.props.accessibilityState).toEqual({
      selected: true,
      disabled: false,
    });
    expect(screen.findByTestId('seg:beta')?.props['aria-selected']).toBe(true);
    expect(screen.findByTestId('seg:alpha')?.props.accessibilityRole).toBe(
      'tab',
    );
    expect(screen.findByTestId('seg:alpha')?.props.accessibilityState).toEqual({
      selected: false,
      disabled: false,
    });
    expect(screen.findByTestId('seg:alpha')?.props['aria-selected']).toBe(
      false,
    );
    expect(screen.findByTestId('seg:gamma')?.props.accessibilityRole).toBe(
      'tab',
    );
    expect(screen.findByTestId('seg:gamma')?.props.accessibilityState).toEqual({
      selected: false,
      disabled: false,
    });
    expect(screen.findByTestId('seg:gamma')?.props['aria-selected']).toBe(
      false,
    );

    // The active tab ("beta") should include the tabActive background color — on the DRAWN
    // surface, never on the press frame, which would paint the enlarged target.
    const activeFlat = flattenStyle(
      requireTabSurface(screen, 'seg:beta').props.style,
    );
    expect(Color(activeFlat.backgroundColor as string).hex()).toBe(Color(theme.colors.segmentedControl.activeBackground).hex());
    expect(
      flattenStyle(screen.findByTestId('seg:beta')?.props.style)
        .backgroundColor,
    ).toBeUndefined();
    const gradientPaint = screen
      .findByTestId('seg:beta')
      ?.findAllByType('View' as never)
      .map((node) => flattenStyle(node.props.style))
      .find((style) => typeof style.backgroundImage === 'string');
    for (const color of theme.colors.segmentedControl.activeGradient?.colors ??
      []) {
      expect(gradientPaint?.backgroundImage).toContain(color);
    }

    // Inactive tabs should NOT have the active background color.
    for (const testID of ['seg:alpha', 'seg:gamma'] as const) {
      expect(
        flattenStyle(requireTabSurface(screen, testID).props.style)
          .backgroundColor,
      ).not.toBe(theme.colors.surface.base);
    }

    // The active tab's label should use the active text color.
    const activeLabelFlat = flattenStyle(
      screen.findByTestId('seg:beta')?.findByType('Text' as never).props.style,
    );
    expect(activeLabelFlat.color).toBe(theme.colors.text.primary);
    // The chosen label is drawn in the semibold face itself. A numeric weight over the regular
    // Inter face (registered at normal weight) makes the browser synthesize bold (U1 review).
    const { Typography } = await import('@/constants/Typography');
    expect(activeLabelFlat.fontFamily).toBe(
      Typography.default('semiBold').fontFamily,
    );
    expect(activeLabelFlat.fontWeight).toBeUndefined();
    // Segment labels are control text: the body role, like a select's value.
    const { resolveHappierTypeScale } =
      await import('@happier-dev/plugin-ui/presentation');
    expect(activeLabelFlat.fontSize).toBe(
      resolveHappierTypeScale('body', 'web').fontSize,
    );

    // Inactive labels should use the secondary text color.
    for (const testID of ['seg:alpha', 'seg:gamma'] as const) {
      expect(
        flattenStyle(
          screen.findByTestId(testID)?.findByType('Text' as never).props.style,
        ).color,
      ).toBe(theme.colors.text.secondary);
    }
  });

  it('slides one shared thumb between segments by default, and paints the chosen segment until it is measured (D-R3-5)', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const screen = await renderScreen(
      <SegmentedTabBar
        tabs={TABS}
        activeTabId="beta"
        onSelectTab={() => {}}
        testIDPrefix="seg"
      />,
    );

    // First paint: the selection is visible at once (no frame without a chosen segment).
    expect(screen.findByTestId('seg:thumb')).toBeFalsy();
    expect(
      flattenStyle(requireTabSurface(screen, 'seg:beta').props.style)
        .backgroundColor,
    ).toBe(theme.colors.segmentedControl.activeBackground);
    // Selection state + label emphasis still apply.
    expect(screen.findByTestId('seg:beta')?.props.accessibilityState).toEqual({
      selected: true,
      disabled: false,
    });
    const activeLabelFlat = flattenStyle(
      screen.findByTestId('seg:beta')?.findByType('Text' as never).props.style,
    );
    expect(activeLabelFlat.color).toBe(theme.colors.text.primary);
    // Thumb mounts once the active tab reports a layout rect.
    const { act } = await import('react');
    const beta = screen.findByTestId('seg:beta');
    expect(typeof beta?.props.onLayout).toBe('function');
    await act(async () => {
      beta!.props.onLayout({
        nativeEvent: { layout: { x: 46, width: 44, y: 2, height: 24 } },
      });
    });
    expect(screen.findByTestId('seg:thumb')).toBeTruthy();
    // Measured: the thumb owns the chosen surface, the segment no longer paints its own.
    expect(
      flattenStyle(requireTabSurface(screen, 'seg:beta').props.style)
        .backgroundColor,
    ).not.toBe(theme.colors.segmentedControl.activeBackground);
  });

  it('content sizing hugs labels instead of splitting the row equally (D-R3-3)', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const screen = await renderScreen(
      <SegmentedTabBar
        tabs={TABS}
        activeTabId="alpha"
        onSelectTab={() => {}}
        testIDPrefix="seg"
        segmentSizing="content"
      />,
    );

    const tabFlat = flattenStyle(screen.findByTestId('seg:alpha')?.props.style);
    const surfaceFlat = flattenStyle(
      requireTabSurface(screen, 'seg:alpha').props.style,
    );
    // Segments hug their label (label-sized, no equal stretch) so a short
    // label never ellipsizes into "Tok…". Must be expressed as
    // `flexBasis: 'auto'` + grow 0 and NEVER the `flex: 0` shorthand:
    // on react-native-web `flex: 0` forces `flex-basis: 0%`, which — with the
    // tab's `overflow: 'hidden'` — collapses the segment to padding-only
    // width and clips the label to nothing (the "naked Switch" regression).
    expect(tabFlat.flex).toBeUndefined();
    expect(tabFlat.flexBasis).toBe('auto');
    expect(tabFlat.flexGrow).toBe(0);
    // A bounded slot may shrink the intrinsic widths; value-choice labels wrap
    // there rather than sending the final strategy outside the viewport.
    expect(tabFlat.flexShrink).toBe(1);
    // The horizontal breathing room belongs to the DRAWN surface: on the press frame it would
    // inset the active background by 12px on each side.
    expect(surfaceFlat.paddingHorizontal).toBe(12);
  });

  it('roves focus across tabs and supports Arrow, Home, End, Space, and single-fire Enter', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const onSelectTab = vi.fn();
    // Counted per tab, not per mock: an unmeasured test row may remount its last tab (fit keying) between renders.
    const focusCalls = new Map<string, number>();
    const screen = await renderScreen(
      <SegmentedTabBar
        tabs={TABS}
        activeTabId="beta"
        onSelectTab={onSelectTab}
        testIDPrefix="seg"
        compact
        accessibilityLabel="Thinking effort"
      />,
      {
        createNodeMock: (element) => {
          const testID = (element.props as { testID?: string }).testID;
          if (typeof testID !== 'string' || !testID.startsWith('seg:'))
            return {};
          return { focus: () => { focusCalls.set(testID, (focusCalls.get(testID) ?? 0) + 1); } };
        },
      },
    );

    const alpha = requireTab(screen, 'seg:alpha');
    const beta = requireTab(screen, 'seg:beta');
    const gamma = requireTab(screen, 'seg:gamma');
    expect(beta.props.tabIndex).toBe(0);
    expect(alpha.props.tabIndex).toBe(-1);
    expect(gamma.props.tabIndex).toBe(-1);
    expect(requireTabList(screen, 'seg:beta').props.accessibilityLabel).toBe(
      'Thinking effort',
    );

    const keyEvent = (key: string) => ({
      key,
      nativeEvent: { key },
      preventDefault: vi.fn(),
    });
    await act(async () => {
      beta.props.onKeyDown(keyEvent('ArrowRight'));
    });
    expect(onSelectTab).toHaveBeenLastCalledWith('gamma');
    expect(focusCalls.get('seg:gamma')).toBe(1);

    await act(async () => {
      beta.props.onKeyDown(keyEvent('ArrowLeft'));
      beta.props.onKeyDown(keyEvent('Home'));
      beta.props.onKeyDown(keyEvent('End'));
      beta.props.onKeyDown(keyEvent(' '));
    });
    expect(onSelectTab.mock.calls.map(([id]) => id)).toEqual([
      'gamma',
      'alpha',
      'alpha',
      'gamma',
      'beta',
    ]);

    // React Native Web's Pressable owns Enter and dispatches `onPress` on
    // keyup. The tab's supplemental key handler must not also select on
    // keydown, otherwise one Enter activation fires twice.
    await act(async () => {
      beta.props.onKeyDown(keyEvent('Enter'));
    });
    screen.pressByTestId('seg:beta');
    expect(onSelectTab.mock.calls.map(([id]) => id)).toEqual([
      'gamma',
      'alpha',
      'alpha',
      'gamma',
      'beta',
      'beta',
    ]);
  });

  it('follows visual ArrowLeft and ArrowRight order in RTL layouts', async () => {
    const { I18nManager } = await import('react-native');
    const previousIsRTL = I18nManager.isRTL;
    (I18nManager as { isRTL: boolean }).isRTL = true;
    try {
      const { SegmentedTabBar } = await import('./SegmentedTabBar');
      const onSelectTab = vi.fn();
      const screen = await renderScreen(
        <SegmentedTabBar
          tabs={TABS}
          activeTabId="beta"
          onSelectTab={onSelectTab}
          testIDPrefix="seg"
        />,
      );
      const beta = requireTab(screen, 'seg:beta');
      beta.props.onKeyDown({
        key: 'ArrowRight',
        nativeEvent: { key: 'ArrowRight' },
        preventDefault: vi.fn(),
      });
      beta.props.onKeyDown({
        key: 'ArrowLeft',
        nativeEvent: { key: 'ArrowLeft' },
        preventDefault: vi.fn(),
      });
      expect(onSelectTab.mock.calls.map(([id]) => id)).toEqual([
        'alpha',
        'gamma',
      ]);
    } finally {
      (I18nManager as { isRTL: boolean }).isRTL = previousIsRTL;
    }
  });

  it('paints a visible web focus ring without changing the selected tab state', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const screen = await renderScreen(
      <SegmentedTabBar
        tabs={TABS}
        activeTabId="alpha"
        onSelectTab={() => {}}
        testIDPrefix="seg"
      />,
    );

    // The ring rides the DRAWN surface, not the taller press frame — a ring around the frame
    // would outline a box ~16px taller than the control the user can see.
    const beta = requireTab(screen, 'seg:beta');
    expect(
      flattenStyle(requireTabSurface(screen, 'seg:beta').props.style)
        .outlineStyle,
    ).toBeUndefined();
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }),
    );
    await act(async () => {
      beta.props.onFocus?.({
        target: {
          matches: (selector: string) => selector === ':focus-visible',
        },
      });
    });
    const focusedStyle = flattenStyle(
      requireTabSurface(screen, 'seg:beta').props.style,
    );
    expect(focusedStyle.outlineStyle).toBe('solid');
    expect(focusedStyle.outlineWidth).toBeGreaterThanOrEqual(2);
    expect(focusedStyle.outlineColor).toBe(theme.colors.border.focus);
    // The shared ring stands off the segment: the page shows through the gap.
    expect(focusedStyle.outlineOffset).toBe(2);
    expect(requireTab(screen, 'seg:beta').props.accessibilityState).toEqual({
      selected: false,
      disabled: false,
    });

    await act(async () => {
      requireTab(screen, 'seg:beta').props.onBlur?.({});
    });
    expect(
      flattenStyle(requireTabSurface(screen, 'seg:beta').props.style)
        .outlineStyle,
    ).toBeUndefined();
  });

  it('shows the focus ring for keyboard focus only, never for the focus a pointer press leaves', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const screen = await renderScreen(
      <SegmentedTabBar
        tabs={TABS}
        activeTabId="alpha"
        onSelectTab={() => {}}
        testIDPrefix="seg"
      />,
    );
    // The browser's own verdict on the focused element (`:focus-visible`) is the boundary:
    // a click leaves focus that does not match it, Tab moves focus that does.
    const focusedElement = (focusVisible: boolean) => ({
      matches: (selector: string) =>
        selector === ':focus-visible' && focusVisible,
    });

    document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await act(async () => {
      requireTab(screen, 'seg:beta').props.onFocus?.({
        target: focusedElement(false),
      });
    });
    expect(
      flattenStyle(requireTabSurface(screen, 'seg:beta').props.style)
        .outlineStyle,
    ).toBeUndefined();

    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }),
    );
    await act(async () => {
      requireTab(screen, 'seg:beta').props.onBlur?.({});
      requireTab(screen, 'seg:gamma').props.onFocus?.({
        target: focusedElement(true),
      });
    });
    expect(
      flattenStyle(requireTabSurface(screen, 'seg:gamma').props.style)
        .outlineStyle,
    ).toBe('solid');
  });

  // A `pointerEvents: 'none'` wrapper silences the pointer but leaves every segment announcing
  // as an enabled tab and reachable by keyboard. `disabled` has to reach the rendered segments.
  it('announces every segment as disabled, dims the track, and refuses selection when disabled', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const onSelectTab = vi.fn();
    const screen = await renderScreen(
      <SegmentedTabBar
        tabs={TABS}
        activeTabId="beta"
        onSelectTab={onSelectTab}
        testIDPrefix="seg"
        disabled
      />,
    );

    for (const tabId of ['alpha', 'beta', 'gamma'] as const) {
      const tab = requireTab(screen, `seg:${tabId}`);
      expect(tab.props.accessibilityState).toEqual({
        selected: tabId === 'beta',
        disabled: true,
      });
      expect(tab.props['aria-disabled']).toBe(true);
      expect(tab.props.disabled).toBe(true);
      // Never focusable while disabled — not even the selected segment.
      expect(tab.props.tabIndex).toBe(-1);
    }

    // The dim comes from the bar's own themed track style, not a caller-side opacity wrapper.
    const track = requireTrack(screen, 'seg:beta');
    expect(flattenStyle(track.props.style).opacity).toBe(0.5);

    screen.pressByTestId('seg:gamma');
    expect(onSelectTab).not.toHaveBeenCalled();
  });

  // A value the options do not name (a custom schedule, a retired choice) leaves no active tab; the
  // tablist must still take keyboard focus somewhere, or it drops out of the tab order entirely.
  it('keeps the first enabled segment focusable when the value matches no tab', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const screen = await renderScreen(
      <SegmentedTabBar
        tabs={TABS}
        activeTabId={'custom' as 'alpha'}
        onSelectTab={() => {}}
        testIDPrefix="seg"
      />,
    );

    expect(requireTab(screen, 'seg:alpha').props.tabIndex).toBe(0);
    expect(requireTab(screen, 'seg:beta').props.tabIndex).toBe(-1);
    expect(requireTab(screen, 'seg:gamma').props.tabIndex).toBe(-1);
  });

  it('disables one segment on its own: announced, not pressable, skipped by the keyboard', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const onSelectTab = vi.fn();
    const tabs: ReadonlyArray<SegmentedTab<'alpha' | 'beta' | 'gamma'>> = [
      { id: 'alpha', label: 'Alpha' },
      { id: 'beta', label: 'Beta', disabled: true },
      { id: 'gamma', label: 'Gamma' },
    ];
    const screen = await renderScreen(
      <SegmentedTabBar
        tabs={tabs}
        activeTabId="alpha"
        onSelectTab={onSelectTab}
        testIDPrefix="seg"
      />,
    );

    const beta = requireTab(screen, 'seg:beta');
    expect(beta.props.accessibilityState).toEqual({
      selected: false,
      disabled: true,
    });
    expect(beta.props.disabled).toBe(true);
    expect(requireTab(screen, 'seg:alpha').props.accessibilityState).toEqual({
      selected: true,
      disabled: false,
    });

    screen.pressByTestId('seg:beta');
    expect(onSelectTab).not.toHaveBeenCalled();

    await act(async () => {
      requireTab(screen, 'seg:alpha').props.onKeyDown({
        key: 'ArrowRight',
        nativeEvent: { key: 'ArrowRight' },
        preventDefault: vi.fn(),
      });
    });
    expect(onSelectTab).toHaveBeenLastCalledWith('gamma');
  });

  it('stays interactive and undimmed when disabled is not set', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const onSelectTab = vi.fn();
    const screen = await renderScreen(
      <SegmentedTabBar
        tabs={TABS}
        activeTabId="beta"
        onSelectTab={onSelectTab}
        testIDPrefix="seg"
      />,
    );

    const track = requireTrack(screen, 'seg:beta');
    expect(flattenStyle(track.props.style).opacity).toBeUndefined();
    expect(requireTab(screen, 'seg:beta').props.tabIndex).toBe(0);

    screen.pressByTestId('seg:gamma');
    expect(onSelectTab).toHaveBeenCalledWith('gamma');
  });
});

/** Six page tabs; Context is last, so a narrow pane puts it behind More (D44). */
const PAGE_TABS: ReadonlyArray<
  SegmentedTab<
    'overview' | 'code' | 'changes' | 'scripts' | 'services' | 'context'
  >
> = [
  { id: 'overview', label: 'Overview', icon: React.createElement('Glyph') },
  { id: 'code', label: 'Code', icon: React.createElement('Glyph') },
  {
    id: 'changes',
    label: 'Changes',
    count: '3',
    icon: React.createElement('Glyph'),
  },
  { id: 'scripts', label: 'Scripts', icon: React.createElement('Glyph') },
  { id: 'services', label: 'Services', icon: React.createElement('Glyph') },
  { id: 'context', label: 'Context', icon: React.createElement('Glyph') },
];

/** Feeds the measured boxes a browser would report: the row, each tab with and without its glyph, and More. */
function layOut(screen: RenderedScreen, rowWidth: number) {
  const layoutEvent = (width: number) => ({
    nativeEvent: { layout: { x: 0, y: 0, width, height: 30 } },
  });
  act(() => {
    const measurers = screen.root.findAll(
      (node) =>
        typeof node.type === 'string' &&
        typeof node.props.onLayout === 'function',
    );
    for (const node of measurers) {
      // The outermost layout owner is the row; every other one is a measured caption or a live tab.
      const text = node.findAll(
        (child) =>
          typeof child.type === 'string' && String(child.type) === 'Text',
      );
      const label = text
        .flatMap((child) =>
          child.children.filter(
            (entry): entry is string => typeof entry === 'string',
          ),
        )
        .join('');
      const hasGlyph =
        node.findAll((child) => String(child.type) === 'Glyph').length > 0;
      const width =
        node === measurers[0]
          ? rowWidth
          : label.length * 8 + (hasGlyph ? 22 : 0) + 22;
      node.props.onLayout(layoutEvent(width));
    }
  });
}

describe('SegmentedTabBar measured overflow', () => {
  it('retains the resolved menu items when only the overflow configuration carrier is rebuilt', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const { DropdownMenu } =
      await import('@/components/ui/forms/dropdown/DropdownMenu');
    const tabs = PAGE_TABS.slice(0, 2);
    const items = [
      { id: 'actions', label: 'Actions', count: 'Running 2 · Failed 1' },
    ];
    const orderedIds = ['overview', 'code', 'actions'];
    const onSelectTab = vi.fn();
    const scene = () => (
      <SegmentedTabBar
        presentation="plain"
        tabs={tabs}
        activeTabId="overview"
        onSelectTab={onSelectTab}
        overflow={{ label: 'More', items, orderedIds }}
        testIDPrefix="page"
      />
    );
    const screen = await renderScreen(scene());
    layOut(screen, 1200);
    const baseline = screen.root.findByType(DropdownMenu).props.items;
    await screen.update(scene());
    expect(screen.root.findByType(DropdownMenu).props.items).toBe(baseline);
  });

  it('offers explicit overflow when pinned pages fit and keeps its count and disabled reason accessible', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const { DropdownMenu } =
      await import('@/components/ui/forms/dropdown/DropdownMenu');
    const onSelectTab = vi.fn();
    const customize = vi.fn();
    const screen = await renderScreen(
      <SegmentedTabBar
        presentation="plain"
        tabs={PAGE_TABS.slice(0, 2)}
        activeTabId="overview"
        onSelectTab={onSelectTab}
        overflow={{
          label: 'More',
          actions: [
            { id: 'customize', label: 'Customize tabs…', onPress: customize },
          ],
          items: [
            {
              id: 'actions',
              label: 'Actions',
              count: 'Running 2 · Failed 1',
              disabled: true,
              unavailableReason: 'Permission required',
            },
          ],
        }}
        testIDPrefix="page"
      />,
    );
    layOut(screen, 1200);
    const more = requireTab(screen, 'page:more');
    expect(more.props.accessibilityLabel).toBe('More');
    // The overflow trigger is the glyph alone: the word is its accessible name, never drawn or measured.
    expect(screen.root.findAll((node) => node.children?.[0] === 'More')).toHaveLength(0);
    const menu = screen.root.findByType(DropdownMenu);
    // The name leads and the count stands apart in the row's meta; Customize is an operation past the pages.
    expect(menu.props.separateCategories).toBe(true);
    expect(menu.props.items).toMatchObject([
      {
        id: 'actions',
        title: 'Actions',
        accessibilityLabel: 'Actions Running 2 · Failed 1',
        subtitle: 'Permission required',
        disabled: true,
      },
      { title: 'Customize tabs…' },
    ]);
    expect(menu.props.items[0].category).not.toBe(menu.props.items[1].category);
    await act(async () => {
      menu.props.onSelect(menu.props.items[1].id);
    });
    expect(customize).toHaveBeenCalledTimes(1);
    expect(onSelectTab).not.toHaveBeenCalled();
  });

  it('unites fit and explicit overflow once in catalog order while preserving descriptors across a resize', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const { DropdownMenu } =
      await import('@/components/ui/forms/dropdown/DropdownMenu');
    const onSelectTab = vi.fn();
    const screen = await renderScreen(
      <SegmentedTabBar
        presentation="plain"
        tabs={PAGE_TABS}
        activeTabId="overview"
        onSelectTab={onSelectTab}
        overflow={{
          label: 'More',
          items: [
            { id: 'actions', label: 'Actions' },
            PAGE_TABS[5]!,
            PAGE_TABS[0]!,
          ],
          orderedIds: [
            'actions',
            'context',
            'overview',
            'code',
            'changes',
            'scripts',
            'services',
          ],
        }}
        testIDPrefix="page"
      />,
    );
    layOut(screen, 260);
    const menu = () => screen.root.findByType(DropdownMenu);
    const ids = () => menu().props.items.map((item: { id: string }) => item.id);
    expect(ids()).toEqual([
      'actions',
      'context',
      ...PAGE_TABS.slice(1, 5)
        .filter((tab) => screen.findHostByTestId(`page:${tab.id}`) === null)
        .map((tab) => tab.id),
    ]);
    expect(new Set(ids()).size).toBe(ids().length);
    layOut(screen, 1200);
    expect(ids()).toEqual(['actions']);
    act(() => menu().props.onSelect('actions'));
    expect(onSelectTab).toHaveBeenCalledTimes(1);
    expect(onSelectTab).toHaveBeenCalledWith('actions');
  });

  it('shows the selected explicit page in the row, keeps other explicit pages reachable, and removes More for an empty catalog', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const { DropdownMenu } =
      await import('@/components/ui/forms/dropdown/DropdownMenu');
    const onSelectTab = vi.fn();
    const scene = (
      activeTabId: string,
      items: ReadonlyArray<SegmentedTab<string>>,
    ) => (
      <SegmentedTabBar
        presentation="plain"
        tabs={PAGE_TABS.slice(0, 2)}
        activeTabId={activeTabId}
        onSelectTab={onSelectTab}
        overflow={{ label: 'More', items }}
        testIDPrefix="page"
      />
    );
    const actions = { id: 'actions', label: 'Actions' };
    const releases = { id: 'releases', label: 'Releases' };
    const screen = await renderScreen(scene('actions', [actions, releases]));
    layOut(screen, 1200);
    // The page the route opened stays a visible, selected tab; More holds only the others.
    expect(
      requireTab(screen, 'page:actions').props.accessibilityState,
    ).toMatchObject({ selected: true });
    expect(
      requireTab(screen, 'page:more').props.accessibilityState.selected,
    ).not.toBe(true);
    expect(
      screen.root
        .findByType(DropdownMenu)
        .props.items.map((item: { id: string }) => item.id),
    ).toEqual(['releases']);
    // Its only explicit page selected, nothing is left behind More.
    await screen.update(scene('actions', [actions]));
    layOut(screen, 1200);
    expect(screen.findHostByTestId('page:actions')).toBeTruthy();
    expect(screen.findHostByTestId('page:more')).toBeNull();
    await screen.update(scene('overview', [actions]));
    layOut(screen, 1200);
    expect(screen.findHostByTestId('page:actions')).toBeNull();
    expect(requireTab(screen, 'page:more')).toBeTruthy();
    await screen.update(scene('overview', []));
    expect(screen.findHostByTestId('page:more')).toBeNull();
  });

  it('keeps keyboard roving on the visible tabs, including a selected explicit page, while the others stay in the menu', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const onSelectTab = vi.fn();
    const screen = await renderScreen(
      <SegmentedTabBar
        presentation="plain"
        tabs={PAGE_TABS.slice(0, 2)}
        activeTabId="actions"
        onSelectTab={onSelectTab}
        overflow={{
          label: 'More',
          items: [
            { id: 'actions', label: 'Actions' },
            { id: 'releases', label: 'Releases' },
          ],
        }}
        testIDPrefix="page"
      />,
    );
    layOut(screen, 1200);
    const selected = requireTab(screen, 'page:actions');
    expect(selected.props.tabIndex).toBe(0);
    expect(requireTab(screen, 'page:overview').props.tabIndex).toBe(-1);
    act(() =>
      selected.props.onKeyDown({ key: 'Home', preventDefault: vi.fn() }),
    );
    expect(onSelectTab).toHaveBeenCalledTimes(1);
    expect(onSelectTab).toHaveBeenCalledWith('overview');
    expect(requireTab(screen, 'page:more').props.accessibilityRole).toBe(
      'button',
    );
  });

  it('keeps the selected page in the row after the tabs that fit, its thumb on its own place across route and width changes', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const onSelectTab = vi.fn();
    const scene = (activeTabId: (typeof PAGE_TABS)[number]['id']) => (
      <SegmentedTabBar
        presentation="plain"
        overflow={{ label: 'More' }}
        tabs={PAGE_TABS}
        activeTabId={activeTabId}
        onSelectTab={onSelectTab}
        testIDPrefix="page"
      />
    );
    const screen = await renderScreen(scene('context'));
    const layoutEvent = (x: number, width: number) => ({
      nativeEvent: { layout: { x, y: 0, width, height: 30 } },
    });
    // Read the geometry passed to the native animation boundary; its spring is not
    // simulated by the host renderer, but it must receive the currently selected box.
    const selectedRect = () =>
      screen.root.findAll(
        (node) =>
          node.props.testID === 'page:thumb' && node.props.rect !== undefined,
      )[0]?.props.rect;
    const visibleIds = () =>
      PAGE_TABS.filter(
        (tab) => screen.findHostByTestId(`page:${tab.id}`) !== null,
      ).map((tab) => tab.id);

    layOut(screen, 228);
    // Code gives way so the selected Context keeps its own place before More.
    expect(visibleIds()).toEqual(['overview', 'context']);
    expect(
      requireTab(screen, 'page:context').props.accessibilityState.selected,
    ).toBe(true);
    expect(
      requireTab(screen, 'page:more').props.accessibilityState.selected,
    ).not.toBe(true);
    act(() =>
      requireTab(screen, 'page:context').props.onLayout(layoutEvent(90, 78)),
    );
    expect(selectedRect()).toEqual({ x: 90, width: 78 });

    // Another route: the row is the plain fitting prefix again.
    await screen.update(scene('overview'));
    expect(visibleIds()).toEqual(['overview', 'code']);
    act(() =>
      requireTab(screen, 'page:overview').props.onLayout(layoutEvent(0, 86)),
    );
    expect(selectedRect()).toEqual({ x: 0, width: 86 });

    await screen.update(scene('context'));
    layOut(screen, 1200);
    expect(visibleIds()).toEqual(PAGE_TABS.map((tab) => tab.id));
    expect(screen.findHostByTestId('page:more')).toBeNull();
    act(() =>
      requireTab(screen, 'page:context').props.onLayout(layoutEvent(620, 100)),
    );
    expect(selectedRect()).toEqual({ x: 620, width: 100 });

    // The narrowest row still holds the selected page; everything else is behind More.
    layOut(screen, 140);
    expect(visibleIds()).toEqual(['context']);
    expect(requireTab(screen, 'page:more')).toBeTruthy();
    expect(onSelectTab).not.toHaveBeenCalled();
  });

  it.each(['danger', 'warning'] as const)('keeps a needs-you (%s) count with its tab when the names no longer fit with their counts; a quiet count gives way', async (countTone) => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const tabs = [
      { id: 'apps', label: 'Apps', count: '15', countTone },
      { id: 'databases', label: 'Databases', count: '2' },
      { id: 'domains', label: 'Domains' },
      { id: 'checks', label: 'Checks' },
      { id: 'watched', label: 'Watched' },
    ];
    const screen = await renderScreen(
      <SegmentedTabBar presentation="plain" overflow={{ label: 'More' }} tabs={tabs} activeTabId="apps"
        onSelectTab={() => {}} testIDPrefix="services" />,
    );
    layOut(screen, 300);
    const apps = screen.findHostByTestId('services:apps')!;
    const text = (node: typeof apps) => node.findAll((child) => String(child.type) === 'Text')
      .flatMap((child) => child.children.filter((entry): entry is string => typeof entry === 'string')).join('');
    expect(text(apps)).toContain('15');
    const databases = screen.findHostByTestId('services:databases');
    if (databases) expect(text(databases)).not.toContain('2');
  });

  it.each(['danger', 'warning'] as const)('draws a needs-you (%s) count as the number alone, its tone saying it needs you', async (countTone) => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const screen = await renderScreen(
      <SegmentedTabBar presentation="plain" tabs={[{ id: 'apps', label: 'Apps', count: '2', countTone }, { id: 'domains', label: 'Domains' }]}
        activeTabId="domains" onSelectTab={() => {}} testIDPrefix="services" />,
    );
    const apps = screen.findHostByTestId('services:apps')!;
    const counts = apps.findAll((child) => String(child.type) === 'Text')
      .flatMap((child) => child.children.filter((entry): entry is string => typeof entry === 'string'))
      .filter((entry) => entry.includes('2'));
    expect(counts.map((entry) => entry.trim())).toEqual(['2']);
  });

  it('paints no row before the first fit, and keeps the last fit while a count arriving is measured', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const withoutCount: typeof PAGE_TABS = PAGE_TABS.map((tab) =>
      tab.id === 'changes'
        ? { id: tab.id, label: tab.label, icon: tab.icon }
        : tab,
    );
    const scene = (tabs: typeof PAGE_TABS) => (
      <SegmentedTabBar
        presentation="plain"
        overflow={{ label: 'More' }}
        tabs={tabs}
        activeTabId="overview"
        onSelectTab={() => {}}
        testIDPrefix="page"
      />
    );
    const painted = (screen: RenderedScreen) => {
      const tablist = screen.root.findAll(
        (node) => node.props.accessibilityRole === 'tablist',
      )[0]!;
      const flat = (style: unknown): Array<{ opacity?: number }> =>
        Array.isArray(style)
          ? style.flatMap(flat)
          : style
            ? [style as { opacity?: number }]
            : [];
      // The track paints the row; with More the tablist is the tabs' own row inside it.
      for (let node: typeof tablist | null = tablist; node; node = node.parent) {
        if (flat(node.props?.style).some((entry) => entry.opacity === 0)) return false;
      }
      return true;
    };
    const screen = await renderScreen(scene(withoutCount));
    // Unmeasured, every tab would squeeze into the row: it is laid out but not painted.
    expect(painted(screen)).toBe(false);
    layOut(screen, 260);
    expect(painted(screen)).toBe(true);
    expect(screen.findHostByTestId('page:overview')).toBeTruthy();
    expect(screen.findHostByTestId('page:context')).toBeNull();
    // The count arrives: its copy is not measured yet, but the row keeps its fit instead of drawing all tabs.
    await screen.update(scene(PAGE_TABS));
    expect(screen.findHostByTestId('page:context')).toBeNull();
    expect(screen.findHostByTestId('page:more')).toBeTruthy();
    expect(painted(screen)).toBe(true);
  });

  it('keeps every page tab in a wide row and offers no More', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const screen = await renderScreen(
      <SegmentedTabBar
        presentation="plain"
        overflow={{ label: 'More' }}
        tabs={PAGE_TABS}
        activeTabId="overview"
        onSelectTab={() => {}}
        testIDPrefix="page"
      />,
    );
    layOut(screen, 1200);
    for (const tab of PAGE_TABS)
      expect(screen.findHostByTestId(`page:${tab.id}`)).toBeTruthy();
    expect(screen.findHostByTestId('page:more')).toBeNull();
  });

  it('moves the tabs that no longer fit behind More, keeps the selected tab in the row, and selects through the same owner', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const { DropdownMenu } =
      await import('@/components/ui/forms/dropdown/DropdownMenu');
    const onSelectTab = vi.fn();
    const screen = await renderScreen(
      <SegmentedTabBar
        presentation="plain"
        overflow={{ label: 'More' }}
        tabs={PAGE_TABS}
        activeTabId="context"
        onSelectTab={onSelectTab}
        testIDPrefix="page"
      />,
    );
    layOut(screen, 260);
    expect(screen.findHostByTestId('page:overview')).toBeTruthy();
    expect(
      requireTab(screen, 'page:context').props.accessibilityState,
    ).toMatchObject({ selected: true });
    const more = requireTab(screen, 'page:more');
    expect(more.props.accessibilityLabel).toBe('More');
    expect(more.props.accessibilityState.selected).not.toBe(true);
    const menu = screen.root.findByType(DropdownMenu);
    const ids = menu.props.items.map((item: { id: string }) => item.id);
    expect(ids).not.toContain('context');
    expect(ids).toContain('services');
    act(() => {
      menu.props.onSelect('services');
    });
    expect(onSelectTab).toHaveBeenCalledWith('services');
  });
});

describe('SegmentedTabBar value choice that no longer fits', () => {
  const STRATEGIES: ReadonlyArray<
    SegmentedTab<'order' | 'balance' | 'least' | 'most'>
  > = [
    { id: 'order', label: 'In order' },
    { id: 'balance', label: 'Balance' },
    { id: 'least', label: 'Least used' },
    { id: 'most', label: 'Most left' },
  ];

  it('retains explicit choices and the chosen value in the field select', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const { DropdownMenu } =
      await import('@/components/ui/forms/dropdown/DropdownMenu');
    const screen = await renderScreen(
      <SegmentedTabBar
        role="radiogroup"
        tabs={STRATEGIES.slice(0, 2)}
        activeTabId="most"
        onSelectTab={() => {}}
        overflow={{ label: 'More', items: STRATEGIES.slice(2) }}
        testIDPrefix="strategy"
      />,
    );
    layOut(screen, 1200);
    expect(requireTab(screen, 'strategy:select').props.accessibilityLabel).toBe(
      'Most left',
    );
    expect(
      screen.root
        .findByType(DropdownMenu)
        .props.items.map((item: { id: string }) => item.id),
    ).toEqual(STRATEGIES.map((tab) => tab.id));
  });

  it('becomes one field select of every option, showing the chosen value, instead of hiding options behind More', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const { DropdownMenu } =
      await import('@/components/ui/forms/dropdown/DropdownMenu');
    const onSelectTab = vi.fn();
    const screen = await renderScreen(
      <SegmentedTabBar
        role="radiogroup"
        segmentSizing="content"
        overflow={{ label: 'More' }}
        tabs={STRATEGIES}
        activeTabId="balance"
        onSelectTab={onSelectTab}
        testIDPrefix="strategy"
        accessibilityLabel="Strategy"
      />,
    );
    layOut(screen, 240);
    for (const tab of STRATEGIES)
      expect(screen.findHostByTestId(`strategy:${tab.id}`)).toBeNull();
    expect(screen.findHostByTestId('strategy:more')).toBeNull();
    const select = requireTab(screen, 'strategy:select');
    expect(select.props.accessibilityLabel).toBe('Strategy, Balance');
    const menu = screen.root.findByType(DropdownMenu);
    expect(menu.props.items.map((item: { id: string }) => item.id)).toEqual([
      'order',
      'balance',
      'least',
      'most',
    ]);
    expect(menu.props.selectedId).toBe('balance');
    act(() => {
      menu.props.onSelect('least');
    });
    expect(onSelectTab).toHaveBeenCalledWith('least');

    layOut(screen, 1200);
    for (const tab of STRATEGIES)
      expect(screen.findHostByTestId(`strategy:${tab.id}`)).toBeTruthy();
    expect(screen.findHostByTestId('strategy:select')).toBeNull();
  });

  it('keeps the three Kimi setup methods as tabs at the 560px setup popover width', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const methods = [
      { id: 'device', label: 'Sign in with Kimi' },
      { id: 'api-key', label: 'API key' },
      { id: 'native-import', label: 'Import Kimi login' },
    ];
    const screen = await renderScreen(
      <SegmentedTabBar
        role="radiogroup"
        segmentSizing="content"
        overflow={{ label: 'More' }}
        tabs={methods}
        activeTabId="device"
        onSelectTab={() => {}}
        testIDPrefix="kimi-method"
        accessibilityLabel="Kimi setup method"
      />,
    );
    layOut(screen, 560);
    for (const method of methods) {
      expect(screen.findHostByTestId(`kimi-method:${method.id}`)).toBeTruthy();
    }
    expect(screen.findHostByTestId('kimi-method:more')).toBeNull();
    expect(screen.findHostByTestId('kimi-method:select')).toBeNull();
  });

  it('keeps an equal-width row only while its widest choice fits its share', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const screen = await renderScreen(
      <SegmentedTabBar role="radiogroup" overflow={{ label: 'More' }} tabs={STRATEGIES} activeTabId="balance"
        onSelectTab={() => {}} testIDPrefix="strategy" />,
    );
    // The widest label needs 102 of each of four equal shares: 408 plus the track's padding.
    layOut(screen, 420);
    expect(screen.findHostByTestId('strategy:least')).toBeTruthy();
    // 380 holds the labels' sum (360), but a quarter of it would wrap "Least used".
    layOut(screen, 380);
    expect(screen.findHostByTestId('strategy:least')).toBeNull();
    expect(screen.findHostByTestId('strategy:select')).toBeTruthy();
    await screen.unmount();
  });
});

describe('SegmentedTabBar value row sized by its labels', () => {
  const STEPS: ReadonlyArray<SegmentedTab<'order' | 'balance' | 'least' | 'most'>> = [
    { id: 'order', label: 'In order' },
    { id: 'balance', label: 'Balance' },
    { id: 'least', label: 'Least used' },
    { id: 'most', label: 'Most left' },
  ];

  it('keeps a scale segmented while its labels fit, even when an equal share would not', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const screen = await renderScreen(
      <SegmentedTabBar role="radiogroup" segmentSizing="equal-or-label" overflow={{ label: 'More' }} tabs={STEPS}
        activeTabId="balance" onSelectTab={() => {}} testIDPrefix="step" />,
    );
    // The widest label needs 102 of each of four equal shares: 408 plus the track's padding.
    layOut(screen, 420);
    expect(flattenStyle(requireTab(screen, 'step:least').props.style).flexBasis).toBe(0);
    // 380 holds the labels' sum (360) though not four equal shares: each segment takes its own label's width.
    layOut(screen, 380);
    expect(screen.findHostByTestId('step:select')).toBeNull();
    expect(flattenStyle(requireTab(screen, 'step:least').props.style).flexBasis).toBe('auto');
    // Too narrow even for the labels' sum: the one field select.
    layOut(screen, 300);
    expect(screen.findHostByTestId('step:least')).toBeNull();
    expect(screen.findHostByTestId('step:select')).toBeTruthy();
    await screen.unmount();
  });
});

describe('SegmentedTabBar measured overflow on the track', () => {
  it('fits the segments inside the track padding, dropping glyphs before any label is cut short', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const screen = await renderScreen(
      <SegmentedTabBar
        presentation="segmented"
        iconPlacement="leading"
        segmentSizing="content"
        overflow={{ label: 'More' }}
        tabs={PAGE_TABS}
        activeTabId="overview"
        onSelectTab={() => {}}
        testIDPrefix="page"
      />,
    );
    // The row is exactly as wide as the six segments with their glyphs (layOut's caption widths sum to 608),
    // so only the track's own padding is left over: with glyphs the labels would be squeezed ("Overvi…").
    layOut(screen, 608);
    for (const tab of PAGE_TABS) {
      const node = requireTab(screen, `page:${tab.id}`);
      expect(
        node.findAll((child) => String(child.type) === 'Glyph'),
      ).toHaveLength(0);
    }
    expect(screen.findHostByTestId('page:more')).toBeNull();
  });
});

describe('SegmentedTabBar plain labels', () => {
  it('draws only the glyphs when labels are "none", and every tab keeps its accessible name', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const tabs = PAGE_TABS.slice(0, 2);
    const screen = await renderScreen(
      <SegmentedTabBar
        presentation="plain"
        labels="none"
        tabs={tabs}
        activeTabId="overview"
        onSelectTab={() => {}}
        testIDPrefix="page"
      />,
    );
    for (const tab of tabs) {
      const node = requireTab(screen, `page:${tab.id}`);
      expect(
        node.findAll((child) => String(child.type) === 'Text'),
      ).toHaveLength(0);
      expect(
        node.findAll((child) => String(child.type) === 'Glyph'),
      ).toHaveLength(1);
      expect(node.props.accessibilityLabel).toBe(tab.label);
    }
  });
});

describe('SegmentedTabBar press feedback (P03-TAB-SWITCH)', () => {
  /** The browser's frame clock: the one boundary that decides when a selection can paint. */
  function installFrameClock() {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames[id - 1] = () => {}; });
    return {
      /** Paint one frame, then let the tasks queued during it run. */
      async paint() {
        await act(async () => {
          for (const callback of frames.splice(0)) callback(0);
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
      },
    };
  }

  type Id = 'alpha' | 'beta' | 'gamma';
  /** A controlled bar whose owner builds a surface for each tab, as a page's tabs do. */
  async function renderOwnedBar() {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const built: Id[] = [];
    function Surface(props: Readonly<{ id: Id }>) {
      React.useLayoutEffect(() => { built.push(props.id); }, [props.id]);
      return null;
    }
    function Owner() {
      const [active, setActive] = React.useState<Id>('alpha');
      return <>
        <SegmentedTabBar tabs={TABS} activeTabId={active} onSelectTab={setActive} testIDPrefix="seg" />
        <Surface key={active} id={active} />
      </>;
    }
    const screen = await renderScreen(<Owner />);
    built.length = 0;
    const selected = (id: Id) => requireTab(screen, `seg:${id}`).props['aria-selected'];
    return { screen, built, selected };
  }

  // The press commits to its owner at once; only the owner's surface build defers (a transition), and it is built once.
  it('shows the pressed tab, commits it to its owner at once, and builds the owner\'s surface once', async () => {
    const clock = installFrameClock();
    try {
      const { screen, built, selected } = await renderOwnedBar();
      act(() => { screen.pressByTestId('seg:beta'); });
      expect({ beta: selected('beta'), alpha: selected('alpha'), built: [...built] })
        .toEqual({ beta: true, alpha: false, built: ['beta'] });
      await clock.paint();
      expect({ beta: selected('beta'), built: [...built] }).toEqual({ beta: true, built: ['beta'] });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('leaves the owner on the last of two quick presses', async () => {
    const clock = installFrameClock();
    try {
      const { screen, built, selected } = await renderOwnedBar();
      act(() => { screen.pressByTestId('seg:beta'); });
      act(() => { screen.pressByTestId('seg:gamma'); });
      expect(selected('gamma')).toBe(true);
      await clock.paint();
      expect({ gamma: selected('gamma'), beta: selected('beta'), last: built.at(-1) })
        .toEqual({ gamma: true, beta: false, last: 'gamma' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // UI refinements ruling 2026-11-15 08:53Z: a press commits at once, so the next action (a Save) sees the new value.
  it('commits a press to its owner before any frame paints', async () => {
    const clock = installFrameClock();
    try {
      const { SegmentedTabBar } = await import('./SegmentedTabBar');
      const committed = vi.fn();
      const screen = await renderScreen(<SegmentedTabBar tabs={TABS} activeTabId="alpha" onSelectTab={committed} testIDPrefix="seg" />);
      act(() => { screen.pressByTestId('seg:beta'); });
      expect(committed.mock.calls).toEqual([['beta']]);
      await clock.paint();
      expect(committed.mock.calls).toEqual([['beta']]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('returns to the owner\'s tab when the owner does not take the pressed one', async () => {
    const clock = installFrameClock();
    try {
      const { SegmentedTabBar } = await import('./SegmentedTabBar');
      const refused = vi.fn();
      const screen = await renderScreen(<SegmentedTabBar tabs={TABS} activeTabId="alpha" onSelectTab={refused} testIDPrefix="seg" />);
      act(() => { screen.pressByTestId('seg:beta'); });
      await clock.paint();
      expect({ called: refused.mock.calls, alpha: requireTab(screen, 'seg:alpha').props['aria-selected'],
        beta: requireTab(screen, 'seg:beta').props['aria-selected'] })
        .toEqual({ called: [['beta']], alpha: true, beta: false });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // The chosen icon steps up with the chosen label (Git "Show as": the chosen glyph read fainter than the other one).
  // Icon-only, label-only and icon-plus-label bars each keep their own shape.
  it.each([
    ['icon-only', false],
    ['icon plus label', true],
  ] as const)('draws the chosen icon in the chosen label ink in an %s bar', async (_name, withLabel) => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const { Icon } = await import('@/components/ui/icons/Icon');
    const quiet = lightTheme.colors.text.secondary;
    const tabs = TABS.map((tab) => ({ ...tab, icon: <Icon key={tab.id} name="list" size={14} color={quiet} /> }));
    const screen = await renderScreen(
      <SegmentedTabBar tabs={tabs} activeTabId="beta" onSelectTab={() => undefined} testIDPrefix="seg"
        {...(withLabel ? { iconPlacement: 'leading' as const } : {})} />,
    );
    const inkOf = (id: string) => screen.findByTestId(`seg:${id}`)?.findByType(Icon as never).props.color;
    expect({ chosen: inkOf('beta'), other: inkOf('alpha') })
      .toEqual({ chosen: lightTheme.colors.text.primary, other: quiet });
  });

  it('keeps a deliberately toned chosen icon in its own tone', async () => {
    const { SegmentedTabBar } = await import('./SegmentedTabBar');
    const { Icon } = await import('@/components/ui/icons/Icon');
    const tone = lightTheme.colors.state.danger.foreground;
    const tabs = TABS.map((tab) => ({ ...tab, icon: <Icon key={tab.id} name="list" size={14} color={tone} /> }));
    const screen = await renderScreen(<SegmentedTabBar tabs={tabs} activeTabId="beta" onSelectTab={() => undefined} testIDPrefix="seg" />);
    expect(screen.findByTestId('seg:beta')?.findByType(Icon as never).props.color).toBe(tone);
  });
});

it('fades only the end of a segmented track with more tabs beyond it', async () => {
  const { SegmentedTabBar } = await import('./SegmentedTabBar');
  const screen = await renderScreen(<SegmentedTabBar tabs={TABS} activeTabId="alpha"
    onSelectTab={() => {}} overflow="scroll" testIDPrefix="scroll-tabs" />);
  try {
    const scroller = () => screen.findByType('ScrollView');
    const mask = () => flattenStyle(scroller().props.style).maskImage;
    const layout = (width: number) => scroller().props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 32 } } });
    await act(async () => {
      layout(300);
      scroller().props.onContentSizeChange(300, 32);
    });
    expect(mask()).toBeUndefined();

    await act(async () => layout(200));
    expect(mask()).toEqual(expect.stringContaining('transparent 100%'));
    expect(mask()).not.toEqual(expect.stringContaining('transparent 0px'));

    await act(async () => scroller().props.onScroll({
      nativeEvent: { contentOffset: { x: 100, y: 0 }, layoutMeasurement: { width: 200, height: 32 }, contentSize: { width: 300, height: 32 } },
    }));
    expect(mask()).toEqual(expect.stringContaining('transparent 0px'));
    expect(mask()).not.toEqual(expect.stringContaining('transparent 100%'));
    expect(requireTabLabel(screen, 'scroll-tabs:gamma')).toBe('Gamma');
  } finally {
    await screen.unmount();
  }
});
