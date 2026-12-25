import * as React from 'react';
import { StyleSheet } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { renderScreen } from '@/dev/testkit';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { PageHeader } from '@/components/ui/layout/PageHeader';

vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@expo/vector-icons', async () =>
  (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock(),
);
vi.mock('expo-router/build/react-navigation/native/index', async () =>
  (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock(),
);

type Screen = Awaited<ReturnType<typeof renderScreen>>;
let screen: Screen | null = null;

afterEach(async () => {
  await screen?.unmount();
  screen = null;
});

function drawnHeights(button: NonNullable<ReturnType<Screen['findByTestId']>>): number[] {
  return button
    .findAll((node) => typeof node.type === 'string')
    .map((node) => StyleSheet.flatten(node.props.style)?.minHeight)
    .filter((height): height is number => typeof height === 'number');
}

// A chip and a field beside it are the page control's height, so a button that takes its size from the
// header stands level with them, whatever its fill: the header decides, no page does.
it('draws every button in a page header at the page control height', async () => {
  screen = await renderScreen(
    <PageHeader
      testID="header"
      title="Artifacts"
      alwaysShowTitle
      actions={(
        <>
          <RoundButton testID="primary" title="New document" />
          <RoundButton testID="secondary" display="secondary" title="Invite people" />
        </>
      )}
    />,
  );

  expect(drawnHeights(screen.findByTestId('primary')!)).toContain(HAPPIER_PAGE_METRICS.controlHeightPx);
  expect(drawnHeights(screen.findByTestId('secondary')!)).toContain(HAPPIER_PAGE_METRICS.controlHeightPx);
});

it('draws the page\'s declared primary action at the same height', async () => {
  screen = await renderScreen(
    <PageHeader
      testID="header"
      title="Artifacts"
      alwaysShowTitle
      primaryAction={{ title: 'New document', onPress: () => {}, testID: 'declared-primary' }}
    />,
  );

  expect(drawnHeights(screen.findByTestId('declared-primary')!)).toContain(HAPPIER_PAGE_METRICS.controlHeightPx);
});

// The menu draws a checked row's check; a header menu that passed its own glyph as well showed two.
it('leaves a checked header menu row\'s check to the menu', async () => {
  const { PageHeaderMenu } = await import('@/components/ui/layout/PageHeaderEntityParts');
  screen = await renderScreen(
    <PageHeaderMenu actions={[{ id: 'pause', title: 'Don\'t pause', checked: true, onSelect: () => {} }]} />,
  );
  const menu = screen.root.findAll((node) => Array.isArray(node.props.items) && typeof node.props.onSelect === 'function')[0]!;
  expect(menu.props.items).toEqual([expect.objectContaining({ id: 'pause', checked: true })]);
  expect(menu.props.items[0].rightElement).toBeUndefined();
});

// A phone recomposes the header (controls on a row below the name) without remounting the name's
// field, so its focus, caret and selection survive the breakpoint (owner 11-15 H2).
it('keeps the title editor mounted when the actions move between the title row and a row below', async () => {
  const header = (actionsLayout: 'inline' | 'wrap') => (
    <PageHeader
      testID="header"
      title="Release check"
      alwaysShowTitle
      actionsLayout={actionsLayout}
      titleEditor={{ value: 'Release check', placeholder: 'Name', onChangeText: () => {}, accessibilityLabel: 'Name', testID: 'name' }}
      actions={<RoundButton testID="run" title="Run now" />}
    />
  );
  screen = await renderScreen(header('inline'));
  const name = screen.findHostByTestId('name');
  expect(name).not.toBeNull();
  await screen.update(header('wrap'));
  expect(screen.findHostByTestId('name') === name).toBe(true);
  await screen.update(header('inline'));
  expect(screen.findHostByTestId('name') === name).toBe(true);
});

// A page that draws its own title row stands in the page column's top trailing corner, where a phone's Side Chat
// launcher floats: its controls end before the launcher rather than under it (Q1-D4: Settings search and the launcher
// drew two glyphs in one 28 px target and a click reached only the launcher).
it('ends a self-titled page header\'s controls before the Side Chat launcher\'s corner', async () => {
  const { SideChatLauncherReserveContext } = await import('@/components/sessions/sideChat/sideChatLauncherReserve');
  const { NavigationTitleChromeProvider } = await import('@/components/ui/layout/navigationTitleChrome');
  const reserveAfterSearch = async (reservePx: number, chromeShowsTitle: boolean) => {
    screen = await renderScreen(
      <SideChatLauncherReserveContext.Provider value={reservePx}>
        <NavigationTitleChromeProvider showsTitle={chromeShowsTitle} pageTopOpen={!chromeShowsTitle}>
          <PageHeader testID="header" title="Settings" actionsPlacement="page" actionsLayout="inline"
            actions={<RoundButton testID="search" title="Search" />} />
        </NavigationTitleChromeProvider>
      </SideChatLauncherReserveContext.Provider>,
    );
    const reserve = screen.findByTestId('header-side-chat-reserve');
    const width = reserve ? (StyleSheet.flatten(reserve.props.style) as { width?: number }).width ?? 0 : 0;
    await screen.unmount();
    screen = null;
    return width;
  };

  expect(await reserveAfterSearch(30, false)).toBeGreaterThan(0);
  // No launcher (desktop, or no Side Chat host): no room is kept.
  expect(await reserveAfterSearch(0, false)).toBe(0);
  // A navigation bar above the page owns the corner and reserves it itself.
  expect(await reserveAfterSearch(30, true)).toBe(0);
});

// R4-11 (UISYS-R4-SHARED-PARTS-1213, FIRST-OPEN ORCH 12-13 15:23Z option 2): on a phone page with no bar the launcher
// floated over the page as it scrolled (the Machine page's "104 GiB"). Its own title row now holds it at its trailing
// controls, so it scrolls away with the title; under a bar it stays the bar's.
it('stands the Side Chat launcher in a self-titled page header\'s trailing controls, and leaves it to a bar', async () => {
  const { SideChatInFlowLauncherContext, SideChatLauncherReserveContext, useSideChatTitleRowClaims } = await import('@/components/sessions/sideChat/sideChatLauncherReserve');
  const { NavigationTitleChromeProvider } = await import('@/components/ui/layout/navigationTitleChrome');
  const { View } = await import('react-native');
  // SideChatHost's own claim record, providing the in-flow launcher as the host does (SideChatHost itself is not mounted).
  const LauncherHost = (props: Readonly<{ children: React.ReactNode }>) => {
    const { claim, claimant } = useSideChatTitleRowClaims(true);
    const value = React.useMemo(() => ({ claim, claimant, launcher: claimant === null ? null : <View testID="launcher" /> }), [claim, claimant]);
    return <SideChatInFlowLauncherContext.Provider value={value}>{props.children}</SideChatInFlowLauncherContext.Provider>;
  };
  const launcherIn = async (chromeShowsTitle: boolean, withActions: boolean, inSurface = false) => {
    const header = <PageHeader testID="header" title="NLDW3" actionsPlacement="page" actionsLayout="inline"
      {...(withActions ? { actions: <RoundButton testID="start" title="Start session" /> } : {})} />;
    screen = await renderScreen(
      <SideChatLauncherReserveContext.Provider value={30}>
        <LauncherHost>
          <NavigationTitleChromeProvider showsTitle={chromeShowsTitle} pageTopOpen={!chromeShowsTitle}>
            {/* A dialog and a details pane each name their own chrome this way (`CustomModal`, `DetailsTabGroupPanel`). */}
            {inSurface ? <NavigationTitleChromeProvider showsTitle={false}>{header}</NavigationTitleChromeProvider> : header}
          </NavigationTitleChromeProvider>
        </LauncherHost>
      </SideChatLauncherReserveContext.Provider>,
    );
    const drawn = screen.findByTestId('launcher') !== null;
    if (!drawn) expect(screen.findByTestId('header-side-chat-reserve')).toBeNull();
    await screen.unmount();
    screen = null;
    return drawn;
  };

  expect(await launcherIn(false, true)).toBe(true);
  // A title row with no controls of its own still holds it.
  expect(await launcherIn(false, false)).toBe(true);
  // A navigation bar above the page keeps it.
  expect(await launcherIn(true, true)).toBe(false);
  // A dialog's page over a barless page (the Add dialog's pushed preview) takes none, and keeps no empty row for it.
  expect(await launcherIn(false, false, true)).toBe(false);
  // Nor does a listing in a details pane whose own bar names only its kind ("Plugin").
  expect(await launcherIn(true, false, true)).toBe(false);
});
