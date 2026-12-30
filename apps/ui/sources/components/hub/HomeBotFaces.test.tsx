import * as React from 'react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { storage } from '@/sync/domains/state/storageStore';
import {
  getActiveServerSnapshot,
  removeServerProfile,
  setActiveServerId,
} from '@/sync/domains/server/serverProfiles';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import { BotFaceMarker } from '@/components/sessions/bots/BotFaceMarker';
import {
  BotsRosterRuntimeProvider,
  useOptionalBotsRosterRuntime,
} from '@/components/sessions/bots/BotsRosterRuntime';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import { HomeBotFaces } from './HomeBotFaces';

// Where the router was sent (navigate or push): the route boundary of a face's tap.
const router = vi.hoisted(() => ({ routes: [] as unknown[] }));
// Skia is the native paint boundary: each image made is one raster handed to the GPU.
const skia = vi.hoisted(() => ({ images: 0 }));

const PHONE_WINDOW = { width: 390, height: 844, scale: 3, fontScale: 1 };
const windowBoundary = vi.hoisted(() => ({ width: 390 }));
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ useWindowDimensions: () => ({ ...PHONE_WINDOW, width: windowBoundary.width }) }),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@shopify/react-native-skia', async () => {
  const mock = (
    await import('@/dev/testkit/mocks/reactNativeSkia')
  ).createReactNativeSkiaMock();
  return {
    ...mock,
    AlphaType: { Unpremul: 'unpremul' },
    ColorType: { RGBA_8888: 'rgba' },
    Skia: {
      ...mock.Skia,
      Image: { MakeImage: () => { skia.images += 1; return { dispose() {} }; } },
      Data: { fromBytes: (bytes: Uint8Array) => bytes },
    },
  };
});
vi.mock('expo-router', async () => {
  const mock = (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    router: {
      navigate: (value: unknown) => { router.routes.push(value); },
      push: (value: unknown) => { router.routes.push(value); },
    },
  });
  return mock.module;
});

afterEach(async () => {
  vi.useRealTimers();
  await standardCleanup();
});

async function seedBots(count: number) {
  const before = storage.getState();
  const previousServerId = getActiveServerSnapshot().serverId;
  const home = await upsertAndActivateServer({
    serverUrl: 'https://home-bot-faces.test',
  });
  onTestFinished(async () => {
    if (previousServerId) await setActiveServerId(previousServerId);
    await removeServerProfile(home.id);
    storage.setState(before, true);
  });
  const bots = Array.from({ length: count }, (_, index) =>
    createSessionListRenderableSessionFixture({
      id: `face-bot-${index}`,
      serverId: home.id,
      metadataLayoutVersion: 1,
      metadata: { path: '', bot: { kind: 'bot' }, name: `Helper ${index}` },
      updatedAt: 1000 - index,
    }),
  );
  storage
    .getState()
    .applyServerScopedSessionListRows(home.id, bots, {
      source: 'ordinary',
      mode: 'replace',
    });
  return { serverId: home.id, bots };
}

const row = () => (
  <InjectedAuthProvider credentials={null}>
    <HomeBotFaces />
  </InjectedAuthProvider>
);

it('shows every Bot as a face in one sideways row, and a face opens its Bot', async () => {
  const syncRuntime = await loadSyncSingletonForTests();
  onTestFinished(() => syncRuntime.dispose());
  const { bots, serverId } = await seedBots(9);
  const screen = await renderScreen(row());
  try {
    const strip = screen.findByTestId('home-bot-faces');
    // More faces than a phone holds: all of them are in the one row, reached by swiping it.
    expect(strip?.props.horizontal).toBe(true);
    expect(screen.findAllByType(SessionBotFace)).toHaveLength(bots.length);
    const sessionId = bots[3]!.id;
    await screen.pressByTestIdAsync(`home-bot-faces.${sessionAddressKey({ serverId, sessionId })}`);
    await vi.waitFor(() => expect(router.routes).toContain(`/session/${sessionId}?serverId=${encodeURIComponent(serverId)}`));
  } finally {
    await screen.unmount();
  }
});

it.each(['home', 'column'] as const)('paints hover immediately with reduced motion in the %s faces', async presentation => {
  const { serverId, bots } = await seedBots(2);
  setReducedMotionPreferenceOverride(true);
  try {
    const screen = await renderScreen(
      <InjectedAuthProvider credentials={null}>
        <HomeBotFaces presentation={presentation} />
      </InjectedAuthProvider>,
    );
    try {
      const sessionId = bots[0]!.id;
      const face = screen.findByTestId(`home-bot-faces.${sessionAddressKey({ serverId, sessionId })}`)!;
      for (const hovered of [true, false]) {
        const styles: unknown[] = face.props.style({ pressed: false, hovered, focused: false });
        const transitions = styles.flat().flatMap(style => style && typeof style === 'object'
          && 'transitionProperty' in style ? String(style.transitionProperty).split(/,\s*/) : []);
        expect(transitions).not.toContain('background-color');
        expect(transitions).not.toContain('transform');
      }
    } finally { await screen.unmount(); }
  } finally { setReducedMotionPreferenceOverride(null); }
});

it('marks a Bot that needs you with the attention dot on its face, as every row of Bot faces does (lab mnBots B)', async () => {
  const { serverId, bots } = await seedBots(2);
  const waiting = createSessionListRenderableSessionFixture({
    id: 'face-bot-waiting',
    serverId,
    metadataLayoutVersion: 1,
    metadata: { path: '', bot: { kind: 'bot' }, name: 'Gardener' },
    active: true,
    activeAt: Date.now(),
    hasPendingPermissionRequests: true,
    pendingRequestObservedAt: Date.now(),
    updatedAt: 2000,
  });
  storage.getState().applyServerScopedSessionListRows(serverId, [...bots, waiting], { source: 'ordinary', mode: 'replace' });
  const screen = await renderScreen(row());
  try {
    const markers = screen.findAllByType(BotFaceMarker);
    expect(markers.map((marker) => marker.props.activity).filter((activity) => activity === 'needsYou')).toHaveLength(1);
    expect(markers.filter((marker) => marker.props.activity !== 'needsYou')).toHaveLength(2);
  } finally {
    await screen.unmount();
  }
});

function RegisterRosterOpener(props: Readonly<{ onOpen: () => void }>) {
  const runtime = useOptionalBotsRosterRuntime();
  React.useEffect(() => runtime?.registerAnchoredOpener(props.onOpen), [runtime, props.onOpen]);
  return null;
}

it('ends the session list rail in All Bots, which opens the one Bots roster (lab list L1)', async () => {
  const { bots } = await seedBots(7);
  const opened: string[] = [];
  const onOpen = () => { opened.push('roster'); };
  const screen = await renderScreen(
    <InjectedAuthProvider credentials={null}>
      <BotsRosterRuntimeProvider>
        <RegisterRosterOpener onOpen={onOpen} />
        <HomeBotFaces presentation="column" />
      </BotsRosterRuntimeProvider>
    </InjectedAuthProvider>,
  );
  try {
    expect(screen.findByTestId('home-bot-faces')?.props.horizontal).toBe(true);
    const markers = screen.findAllByType(BotFaceMarker);
    expect(markers).toHaveLength(bots.length);
    expect(new Set(markers.map((marker) => marker.props.size)).size).toBe(1);
    expect(markers[0]!.props.size).toBeLessThan(44);
    const all = screen.findByTestId('home-bot-faces.all');
    expect(all).not.toBeNull();
    // React Native Web resolves this during render, but the host stub leaves it unevaluated.
    expect(() => all!.props.style({ pressed: false, hovered: false, focused: false })).not.toThrow();
    await act(async () => {
      all!.props.onPress();
    });
    expect(opened).toEqual(['roster']);
  } finally {
    await screen.unmount();
  }
});

// A phone-wide strip: its own layout is the window the faces are counted against.
const PHONE_STRIP_LAYOUT = { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 80 } } };
const stripScroll = (x: number) => ({ nativeEvent: {
  contentOffset: { x, y: 0 }, layoutMeasurement: { width: 390, height: 80 }, contentSize: { width: 103 * 80, height: 80 },
  contentInset: { top: 0, bottom: 0, left: 0, right: 0 }, zoomScale: 1,
} });
const faceKeys = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
  screen.findAllByType(BotFaceMarker).map((marker) => String(marker.props.testID));

it('mounts only the faces near the strip on a large Account, and scrolling moves them while every Bot keeps its cell', async () => {
  const { bots, serverId } = await seedBots(103);
  const keyOf = (index: number) => sessionAddressKey({ serverId, sessionId: bots[index]!.id });
  const screen = await renderScreen(row());
  try {
    await act(async () => { screen.findByTestId('home-bot-faces')!.props.onLayout(PHONE_STRIP_LAYOUT); });
    const first = faceKeys(screen);
    console.info('BOTFACE_MOUNTED_FACES', JSON.stringify({ bots: bots.length, atStart: first.length }));
    // A phone holds about six faces; the strip builds one viewport behind and two ahead, never the whole roster.
    expect(first.length).toBeGreaterThan(0);
    expect(first.length).toBeLessThan(30);
    expect(first).toContain(`home-bot-faces.${keyOf(0)}.face`);
    expect(first).not.toContain(`home-bot-faces.${keyOf(102)}.face`);
    // Every Bot stays reachable (and announced) by its cell, mounted or not.
    for (let index = 0; index < bots.length; index++) expect(screen.findByTestId(`home-bot-faces.${keyOf(index)}`)).not.toBeNull();
    await act(async () => { screen.findByTestId('home-bot-faces')!.props.onScroll(stripScroll(4000)); });
    const scrolled = faceKeys(screen);
    expect(scrolled.length).toBeLessThan(30);
    expect(scrolled).not.toContain(`home-bot-faces.${keyOf(0)}.face`);
    expect(scrolled.some((key) => bots.slice(45, 70).some((_, offset) => key === `home-bot-faces.${keyOf(45 + offset)}.face`))).toBe(true);
  } finally {
    await screen.unmount();
  }
});

it('moves only the faces inside the strip, and nothing moves or paints while the surface is covered', async () => {
  await seedBots(103);
  const strip = (animate: boolean) => (
    <InjectedAuthProvider credentials={null}>
      <HomeBotFaces animate={animate} />
    </InjectedAuthProvider>
  );
  const screen = await renderScreen(strip(true));
  try {
    await act(async () => { screen.findByTestId('home-bot-faces')!.props.onLayout(PHONE_STRIP_LAYOUT); });
    const markers = screen.findAllByType(BotFaceMarker);
    const moving = markers.filter((marker) => marker.props.visible !== false).length;
    console.info('BOTFACE_MOVING_FACES', JSON.stringify({ mounted: markers.length, moving }));
    // Built ahead, but only the faces inside the strip's own window move.
    expect(moving).toBeGreaterThan(0);
    expect(moving).toBeLessThan(markers.length);
    expect(moving).toBeLessThanOrEqual(8);
    // Covered (a sheet or screen over it): the faces stay painted and still; no attention clock, no raster.
    await screen.update(strip(false));
    expect(screen.findAllByType(BotFaceMarker).filter((marker) => marker.props.visible !== false)).toHaveLength(0);
    vi.useFakeTimers();
    const painted = skia.images;
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    console.info('BOTFACE_COVERED_PAINTS', JSON.stringify({ paintsIn20s: skia.images - painted, timers: vi.getTimerCount() }));
    expect(skia.images - painted).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await screen.unmount();
  }
});

it.each([
  { width: 390, covered: true },
  { width: 1440, covered: false },
])('pauses Home faces when the dock covers them at width $width', async ({ width, covered }) => {
  await seedBots(103);
  const before = storage.getState();
  storage.setState({ settings: { ...before.settings, newSessionPresentationModeV1: 'docked' } });
  const { NewSessionShellHostProvider, useNewSessionShellHost } = await import('@/components/sessions/new/navigation/newSessionEntry');
  const shell: { current: ReturnType<typeof useNewSessionShellHost> } = { current: null };
  function ShellProbe() { shell.current = useNewSessionShellHost(); return null; }
  windowBoundary.width = width;
  const screen = await renderScreen(
    <InjectedAuthProvider credentials={null}>
      <NewSessionShellHostProvider>
        <ShellProbe />
        <HomeBotFaces presentation="phoneList" />
      </NewSessionShellHostProvider>
    </InjectedAuthProvider>,
  );
  const moving = () => screen.findAllByType(BotFaceMarker).filter((marker) => marker.props.visible !== false).length;
  try {
    await act(async () => { screen.findByTestId('home-bot-faces')!.props.onLayout(PHONE_STRIP_LAYOUT); });
    expect(moving()).toBeGreaterThan(0);
    await act(async () => { shell.current!.open(); });
    expect(shell.current?.visible).toBe(true);
    expect(moving() > 0).toBe(!covered);
    expect(screen.findAllByType(BotFaceMarker).length).toBeGreaterThan(0);
    await act(async () => { shell.current!.close(); });
    expect(moving()).toBeGreaterThan(0);
  } finally {
    await screen.unmount();
    storage.setState(before, true);
    windowBoundary.width = PHONE_WINDOW.width;
  }
});

it('wraps on the Sessions list when Grid is selected and keeps phone Home sideways', async () => {
  await seedBots(9);
  const settings = { ...storage.getState().settings, botFacesLayout: 'grid' as const };
  storage.setState({ settings });
  const screen = await renderScreen(
    <InjectedAuthProvider credentials={null}>
      <HomeBotFaces presentation="phoneList" />
    </InjectedAuthProvider>,
  );
  expect(screen.findByTestId('home-bot-faces')?.props.horizontal).toBeUndefined();
  expect(screen.findAllByType(BotFaceMarker)).toHaveLength(9);
  await screen.update(row());
  expect(screen.findByTestId('home-bot-faces')?.props.horizontal).toBe(true);
});

it('shows faces only in the sidebar Row, each name in its tooltip, and keeps the names in Grid (owner, 2026-12-01)', async () => {
  await seedBots(3);
  const { Tooltip } = await import('@/components/ui/overlays/Tooltip');
  const column = () => (
    <InjectedAuthProvider credentials={null}>
      <HomeBotFaces presentation="column" />
    </InjectedAuthProvider>
  );
  const screen = await renderScreen(column());
  // Row: the faces alone; a face's name is its tooltip and its accessible name.
  expect(screen.getTextContent()).not.toContain('Helper 0');
  const tips = screen.findAllByType(Tooltip).map((tip) => tip.props.label);
  expect(tips).toEqual(expect.arrayContaining(['Helper 0', 'Helper 1', 'Helper 2']));
  expect(screen.root.findAll((node) => typeof node.props.accessibilityLabel === 'string' && node.props.accessibilityLabel.includes('Helper 0')).length).toBeGreaterThan(0);
  // Grid is the opt-in for names.
  storage.setState({ settings: { ...storage.getState().settings, botFacesLayout: 'grid' as const } });
  await screen.update(column());
  expect(screen.getTextContent()).toContain('Helper 0');
});

it.each(['home', 'phoneList', 'column'] as const)(
  'keeps a Bot caption to one line in %s, so a long name ends in an ellipsis instead of breaking inside a word',
  async (presentation) => {
    await seedBots(3);
    storage.setState({ settings: { ...storage.getState().settings, botFacesLayout: 'grid' as const } });
    const screen = await renderScreen(
      <InjectedAuthProvider credentials={null}>
        <HomeBotFaces presentation={presentation} />
      </InjectedAuthProvider>,
    );
    try {
      const captions = screen.root.findAll(
        (node) => node.props.variant === 'micro' && typeof node.props.children === 'string',
      );
      expect(captions.map((node) => node.props.children)).toEqual(expect.arrayContaining(['Helper 0', 'Helper 1', 'Helper 2']));
      expect(captions.every((node) => node.props.numberOfLines === 1)).toBe(true);
    } finally {
      await screen.unmount();
    }
  },
);

it('draws nothing when the person turns Bot faces on Home off', async () => {
  await seedBots(3);
  const before = storage.getState();
  storage.setState({
    settings: { ...before.settings, botFacesLayout: 'off' },
  });
  const screen = await renderScreen(row());
  try {
    expect(screen.findByTestId('home-bot-faces')).toBeNull();
    expect(screen.findAllByType(SessionBotFace)).toHaveLength(0);
  } finally {
    await screen.unmount();
  }
});
