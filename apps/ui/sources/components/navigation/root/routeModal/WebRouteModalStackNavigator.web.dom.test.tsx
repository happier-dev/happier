/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// React Native is the platform boundary: the real web adapter renders below it.
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).loadActualExpoRouterModule('expo-router/build/index'));
vi.mock(
  'expo-router/build/react-navigation/native/index',
  async () => await vi.importActual('expo-router/build/react-navigation/native/index'),
);
// The SDK's page view (react-native-screens on the web) is the boundary: it shows the focused page.
// The real stack router, descriptors, Vaul and Radix stay below and around it.
vi.mock('expo-router/build/react-navigation/native-stack/index', () => ({
  NativeStackView: (
    props: Readonly<{
      state: Readonly<{
        index: number;
        routes: readonly Readonly<{ key: string }>[];
      }>;
      descriptors: Readonly<
        Record<string, Readonly<{ render: () => React.ReactNode }>>
      >;
    }>,
  ) => (
    <div data-testid="page-stack">
      {props.descriptors[props.state.routes[props.state.index]!.key]!.render()}
    </div>
  ),
}));

const {
  usePreventRemove,
  useNavigation,
} = await import('expo-router/build/react-navigation/native/index');
const { ExpoRoot, Stack, router } = await import('expo-router');
const { getMockContext } = await import('expo-router/build/testing-library/mock-config');
const { getStackRoutes } = await import('expo-router/build/react-navigation/routers/StackRouter');
const { WebRouteModalStack } = await import('./WebRouteModalStack');
import type { WebRouteModalOptions } from './WebRouteModalPresenter';
import type { Href } from 'expo-router';
import type { NativeStackNavigationProp } from 'expo-router/build/react-navigation/native-stack/index';
const { WebRouteModalPresenter } = await import('./WebRouteModalPresenter');
const { createNewSessionStackScreenOptions, createRootStackRouteOptions } = await import('../rootStackRouteOptions');
const { useMachinePickerRouteOptions } = await import('@/components/sessions/new/navigation/machinePickerRouteOptions');
const { useLeaveConnectLink } = await import('@/components/connectFamily/useConnectFamilyGoHome');
const { t } = await import('@/text');
const { lightTheme } = await import('@/theme');
const { AppShellContentPaneContext, useAppShellContentPane } = await import('@/components/navigation/shell/appShellContentPane');

function MachinePickerRoute() {
  const navigation = useNavigation();
  const noop = React.useCallback(() => {}, []);
  const options = useMachinePickerRouteOptions({
    title: t('newSession.selectMachineTitle'), cancelTestID: 'cancel',
    onBack: noop, onRefresh: noop, isRefreshing: false,
  });
  React.useLayoutEffect(() => { navigation.setOptions(options); }, [navigation, options]);
  return <input aria-label={t('newSession.selectMachineTitle')} />;
}

function expectNamedDialogWithValidReferences(expectedName: string) {
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog).not.toBeNull();
  const titleId = dialog!.getAttribute('aria-labelledby');
  expect(titleId ? document.getElementById(titleId)?.textContent?.trim() : null).toBe(expectedName);
  expect(expectedName.trim()).not.toBe('');
  for (const element of [dialog!, ...dialog!.querySelectorAll('[aria-labelledby], [aria-describedby]')]) {
    for (const attribute of ['aria-labelledby', 'aria-describedby']) {
      for (const id of element.getAttribute(attribute)?.split(/\s+/).filter(Boolean) ?? []) {
        expect(document.getElementById(id), `${attribute}=${id}`).not.toBeNull();
      }
    }
  }
}

type Routes = { home: undefined; picker: undefined; browse: undefined; 'new/pick/machine': undefined };
let navigation: NativeStackNavigationProp<Routes>;
function HomeRoute() {
  const mountedNavigation = useNavigation<NativeStackNavigationProp<Routes>>();
  React.useLayoutEffect(() => { navigation = mountedNavigation; }, [mountedNavigation]);
  return <Home open={(route) => router.push(`/${route}` as Href)} />;
}
function currentRoute() {
  const state = navigation.getState();
  return state.routes[state.index];
}

function installViewport(width: number) {
  vi.stubGlobal('matchMedia', (query: string): MediaQueryList => {
    const minimum = /min-width:\s*(\d+)px/.exec(query);
    const target = new EventTarget();
    return Object.assign(target, {
      media: query,
      matches: !minimum || width >= Number(minimum[1]),
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
    }) satisfies MediaQueryList;
  });
}

function Home(props: Readonly<{ open: (route: 'picker' | 'browse') => void }>) {
  return (
    <>
      <button data-testid="open-picker" onClick={() => props.open('picker')}>
        Select machine
      </button>
      <button data-testid="open-browse" onClick={() => props.open('browse')}>
        Browse
      </button>
    </>
  );
}

let continuePendingRemoval: (() => void) | undefined;
function Picker(props: Readonly<{ guard?: boolean }>) {
  const [guard, setGuard] = React.useState(props.guard === true);
  usePreventRemove(guard, ({ repeat }) => { continuePendingRemoval = () => { setGuard(false); repeat(); }; });
  return <input data-testid="picker-search" aria-label="Search machines" />;
}

describe('web route-modal stack', () => {
  let root: ReturnType<typeof createRoot>;
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.append(container);
    continuePendingRemoval = undefined;
    window.history.replaceState(null, '', '/home');
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const mount = async (guard = false, screenLayout?: React.ComponentProps<typeof WebRouteModalStack>['screenLayout']) => {
    const pickerOptions = {
      presentation: 'modal' as const, title: 'Select machine',
      webModalStyle: { height: 'var(--happier-route-modal-max-height)' },
    } satisfies WebRouteModalOptions;
    const context = getMockContext({
      _layout: () => (
        <WebRouteModalStack initialRouteName="home" screenLayout={screenLayout}>
          <Stack.Screen name="home" />
          <Stack.Screen name="picker" options={pickerOptions} />
          <Stack.Screen name="browse" options={{
            presentation: 'transparentModal', gestureEnabled: true,
            headerTitle: t('externalSessions.browseTitle'),
          }} />
          <Stack.Screen name="new/pick/machine" options={createRootStackRouteOptions('auto')['new/pick/machine']} />
        </WebRouteModalStack>
      ),
      home: HomeRoute,
      picker: () => <Picker guard={guard} />,
      browse: () => <div data-testid="browse-scene" />,
      'new/pick/machine': MachinePickerRoute,
    });
    await act(async () => { root.render(<ExpoRoot context={context} location={new URL(window.location.href)} />); });
    await vi.waitFor(() => { expect(currentRoute()?.name).toBe('home'); });
  };
  const open = async (testId: string) => {
    const trigger = document.querySelector<HTMLButtonElement>(
      `[data-testid="${testId}"]`,
    )!;
    trigger.focus();
    await act(async () => {
      trigger.click();
    });
    return trigger;
  };
  const pressEscape = async () => {
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    // The presentation plays its exit before the route is popped.
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    // Focus returns once the closed layer has unmounted.
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
  };

  it('wraps an Expo-owned page in the screen layout once', async () => {
    installViewport(1440);
    await mount(false, ({ children }: React.PropsWithChildren) => (
      <div data-testid="screen-frame" style={{ paddingLeft: 44, paddingRight: 21 }}>{children}</div>
    ));
    const stack = document.querySelector('[data-testid="page-stack"]');
    const frames = stack?.querySelectorAll('[data-testid="screen-frame"]');
    expect(frames).toHaveLength(1);
    expect(frames?.[0]?.querySelector('[data-testid="open-picker"]')).not.toBeNull();
  });

  it('keeps preloaded modal routes out of the presenter and preserves their URL and browser history on activation and Back', async () => {
    installViewport(1440);
    await mount();
    const historyLength = window.history.length;
    await act(async () => { router.prefetch('/picker' as Href); });
    await vi.waitFor(() => { expect(getStackRoutes(navigation.getState()).preloadedRoutes.map((route) => route.name)).toContain('picker'); });
    const preloaded = getStackRoutes(navigation.getState()).preloadedRoutes.find((route) => route.name === 'picker')!;
    expect(preloaded.isPreloaded).toBe(true);
    expect(currentRoute()?.name).toBe('home');
    expect(window.location.pathname).toBe('/home');
    expect(window.history.length).toBe(historyLength);
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    await act(async () => { router.push('/picker' as Href); });
    await vi.waitFor(() => { expect(window.location.pathname).toBe('/picker'); });
    expect(currentRoute()?.key).toBe(preloaded.key);
    expect(currentRoute()?.isPreloaded).not.toBe(true);
    expectNamedDialogWithValidReferences('Select machine');
    expect(window.history.length).toBe(historyLength + 1);

    const traverse = async (direction: 'back' | 'forward', pathname: string) => {
      await act(async () => {
        const changed = new Promise<void>((resolve) => window.addEventListener('popstate', () => resolve(), { once: true }));
        window.history[direction]();
        await changed;
      });
      await vi.waitFor(() => { expect(window.location.pathname).toBe(pathname); });
    };
    await traverse('back', '/home');
    expect(currentRoute()?.name).toBe('home');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await traverse('forward', '/picker');
    expect(currentRoute()?.name).toBe('picker');
    expectNamedDialogWithValidReferences('Select machine');
    await act(async () => { router.back(); });
    await vi.waitFor(() => { expect(window.location.pathname).toBe('/home'); });
    expect(currentRoute()?.name).toBe('home');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('restores a guarded modal URL after browser Back and continues the admitted Back when confirmed', async () => {
    installViewport(1440);
    await mount(true);
    await open('open-picker');
    await vi.waitFor(() => { expect(window.location.pathname).toBe('/picker'); });
    const modalKey = currentRoute()?.key;
    await act(async () => {
      const changed = new Promise<void>((resolve) => window.addEventListener('popstate', () => resolve(), { once: true }));
      window.history.back();
      await changed;
    });
    await vi.waitFor(() => { expect(continuePendingRemoval).toBeTypeOf('function'); });
    await vi.waitFor(() => { expect(window.location.pathname).toBe('/picker'); });
    expect(currentRoute()?.key).toBe(modalKey);
    expectNamedDialogWithValidReferences('Select machine');
    await act(async () => { continuePendingRemoval!(); });
    await vi.waitFor(() => { expect(window.location.pathname).toBe('/home'); });
    expect(currentRoute()?.name).toBe('home');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('presents a modal route as a titled card over the page, and Escape pops it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    installViewport(1440);
    await mount();
    await open('open-picker');

    const dialog = document.querySelector('[role="dialog"]');
    const card = dialog?.querySelector<HTMLElement>('[data-presentation]');
    expect(card?.getAttribute('data-presentation')).toBe('modal');
    expect(card?.querySelector('[data-testid="picker-search"]')).not.toBeNull();
    // A page lies behind the card, so its ground is the theme's solid canvas, also while the page's own ground is clear.
    const ground = document.createElement('div');
    ground.style.backgroundColor = lightTheme.colors.background.canvas;
    expect(card?.style.backgroundColor).toBe(ground.style.backgroundColor);
    expect(card?.style.getPropertyValue('--expo-router-modal-height')).toBe(
      'var(--happier-route-modal-max-height)',
    );
    const titleId = dialog?.getAttribute('aria-labelledby');
    expect(titleId ? document.getElementById(titleId)?.textContent : null).toBe(
      'Select machine',
    );
    // Focus moves into the presented route (Radix's focus scope holds it there).
    expect(dialog?.contains(document.activeElement)).toBe(true);
    // The page stays mounted under the card; the modal route is not a page.
    expect(
      document.querySelector(
        '[data-testid="page-stack"] [data-testid="open-picker"]',
      ),
    ).not.toBeNull();
    expect(
      document.querySelector(
        '[data-testid="page-stack"] [data-testid="picker-search"]',
      ),
    ).toBeNull();
    expect(currentRoute()?.name).toBe('picker');

    await pressEscape();
    expect(currentRoute()?.name).toBe('home');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it.each([
    ['all-tabs', createRootStackRouteOptions('modal')['all-tabs'], t('phoneNav.allTabs.title')],
    ['new', createNewSessionStackScreenOptions({ mode: 'modal', variant: 'simple', platformOs: 'web', floating: true }), t('newSession.title')],
  ] as const)('names the headerless %s dialog', async (route, options, name) => {
    installViewport(1440);
    await act(async () => root.render(<WebRouteModalPresenter
      routeKey={route} options={options} background="white"
      renderScreen={() => <button>Close</button>} onDismiss={() => {}}
    />));
    expectNamedDialogWithValidReferences(name);
  });

  it.each([['modal', null], ['transparentModal', 'shell']] as const)('tells the screen of a %s route whose sheet it is on', async (presentation, expected) => {
    installViewport(1440);
    const shellPane = { ref: { current: null }, radius: 12, subscribeLayout: () => () => {} };
    let seen: string | null = 'unread';
    function Probe() { seen = useAppShellContentPane() === null ? null : 'shell'; return <button>Content</button>; }
    await act(async () => root.render(<AppShellContentPaneContext.Provider value={shellPane}>
      <WebRouteModalPresenter routeKey="new" options={{ presentation, title: 'New' }} background="white"
        onDismiss={() => {}} renderScreen={() => <Probe />} />
    </AppShellContentPaneContext.Provider>));
    expect(seen).toBe(expected);
  });

  it('names the real machine picker from its mounted route options and keeps aria references valid', async () => {
    installViewport(1440);
    await mount();
    await act(async () => { router.push('/new/pick/machine'); });
    expectNamedDialogWithValidReferences(t('newSession.selectMachineTitle'));
  });

  it.each(['modal', 'transparentModal'])('uses the declared header name when title is empty (%s)', async (presentation) => {
    installViewport(1440);
    const { WebRouteModalPresenter } = await import('./WebRouteModalPresenter');
    const options = createRootStackRouteOptions('auto')['zen/new'];
    await act(async () => {
      root.render(<WebRouteModalPresenter routeKey="zen-new" options={{ ...options, title: '', presentation }}
        background="white" onDismiss={() => {}} renderScreen={() => <button>Content</button>} />);
    });
    expectNamedDialogWithValidReferences(t('navigation.zenNewTask'));
  });

  it('presents the same route as a bottom sheet on a phone-width window', async () => {
    installViewport(390);
    await mount();
    await open('open-picker');
    const card = document.querySelector<HTMLElement>(
      '[role="dialog"] [data-presentation]',
    );
    expect(card?.getAttribute('data-presentation')).toBe('formSheet');
    // A sheet takes its corners from the route (Expo's default 24) and never its desktop size.
    expect(card?.style.borderTopLeftRadius).toBe('24px');
    expect(card?.style.getPropertyValue('--expo-router-modal-height')).toBe('');
  });

  it('keeps a route that prevents its removal open on Escape', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    installViewport(1440);
    await mount(true);
    await open('open-picker');
    await pressEscape();
    expect(currentRoute()?.name).toBe('picker');
    expect(
      document.querySelector('[role="dialog"] [data-testid="picker-search"]'),
    ).not.toBeNull();
  });

  it('presents a transparent route as a bare layer with no card, closing on Escape when its gesture allows', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    installViewport(1440);
    await mount();
    await open('open-browse');
    const dialog = document.querySelector('[role="dialog"]');
    expect(
      dialog?.querySelector('[data-testid="browse-scene"]'),
    ).not.toBeNull();
    expect(dialog?.querySelector('[data-presentation]')).toBeNull();
    expectNamedDialogWithValidReferences(t('externalSessions.browseTitle'));
    await pressEscape();
    expect(currentRoute()?.name).toBe('home');
  });

  it.each([
    ['share/[token]', '/share/secret-token'],
    ['join/[token]', '/join/secret-token?target=home-target'],
    ['terminal/connect', '/terminal/connect#key=secret-token'],
  ] as const)('asks a %s link over Home, and leaving it takes the link out of the address and history', async (name, address) => {
    installViewport(1440);
    window.history.replaceState(null, '', address);
    const historyLength = window.history.length;
    function Question() {
      const leave = useLeaveConnectLink();
      return <button data-testid="link-question" onClick={leave}>Don’t open</button>;
    }
    const context = getMockContext({
      _layout: {
        unstable_settings: { anchor: 'index' },
        default: () => (
          <WebRouteModalStack>
            <Stack.Screen name={name} options={createRootStackRouteOptions('auto')[name]} />
          </WebRouteModalStack>
        ),
      },
      index: HomeRoute,
      [name]: Question,
    });
    await act(async () => { root.render(<ExpoRoot context={context} location={new URL(window.location.href)} />); });
    await vi.waitFor(() => { expect(document.querySelector('[role="dialog"] [data-testid="link-question"]')).not.toBeNull(); });
    expect(document.querySelector('[data-testid="page-stack"] [data-testid="open-picker"]')).not.toBeNull();
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(address);

    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="link-question"]')!.click(); });
    await vi.waitFor(() => { expect(window.location.pathname).toBe('/'); });
    expect(window.location.href).toBe(new URL('/', window.location.origin).href);
    expect(window.history.length).toBe(historyLength);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(JSON.stringify([navigation.getState(), window.history.state])).not.toContain('secret-token');
  });
});
