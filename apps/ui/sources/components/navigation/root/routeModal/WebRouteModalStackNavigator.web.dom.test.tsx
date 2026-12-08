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
vi.mock(
  '@react-navigation/native',
  async () => await vi.importActual('@react-navigation/native'),
);
// The SDK's page view (react-native-screens on the web) is the boundary: it shows the focused page.
// The real stack router, descriptors, Vaul and Radix stay below and around it.
vi.mock('@react-navigation/native-stack', () => ({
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
  BaseNavigationContainer,
  DefaultTheme,
  createNavigationContainerRef,
  usePreventRemove,
  useNavigation,
} = await import('@react-navigation/native');
const { createWebRouteModalStackNavigator } =
  await import('./WebRouteModalStackNavigator');
const Stack = createWebRouteModalStackNavigator();
const { createRootStackRouteOptions } = await import('../rootStackRouteOptions');
const { useMachinePickerRouteOptions } = await import('@/components/sessions/new/navigation/machinePickerRouteOptions');
const { t } = await import('@/text');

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

type Routes = { home: undefined; picker: undefined; browse: undefined };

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

function Picker(props: Readonly<{ guard?: boolean }>) {
  usePreventRemove(props.guard === true, () => {});
  return <input data-testid="picker-search" aria-label="Search machines" />;
}

describe('web route-modal stack', () => {
  let root: ReturnType<typeof createRoot>;
  let container: HTMLDivElement;
  const navigation = createNavigationContainerRef<Routes>();

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.append(container);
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

  const mount = async (guard = false) => {
    await act(async () => {
      root.render(
        <BaseNavigationContainer ref={navigation} theme={DefaultTheme}>
          <Stack.Navigator initialRouteName="home">
            <Stack.Screen name="home">
              {() => <Home open={(route) => navigation.navigate(route)} />}
            </Stack.Screen>
            <Stack.Screen
              name="picker"
              options={
                {
                  presentation: 'modal',
                  title: 'Select machine',
                  webModalStyle: {
                    height: 'var(--happier-route-modal-max-height)',
                  },
                } as object
              }
            >
              {() => <Picker guard={guard} />}
            </Stack.Screen>
            <Stack.Screen
              name="browse"
              options={{
                presentation: 'transparentModal',
                gestureEnabled: true,
                headerTitle: t('externalSessions.browseTitle'),
              }}
            >
              {() => <div data-testid="browse-scene" />}
            </Stack.Screen>
          </Stack.Navigator>
        </BaseNavigationContainer>,
      );
    });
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

  it('presents a modal route as a titled card over the page, and Escape pops it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    installViewport(1440);
    await mount();
    await open('open-picker');

    const dialog = document.querySelector('[role="dialog"]');
    const card = dialog?.querySelector<HTMLElement>('[data-presentation]');
    expect(card?.getAttribute('data-presentation')).toBe('modal');
    expect(card?.querySelector('[data-testid="picker-search"]')).not.toBeNull();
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
    expect(navigation.getCurrentRoute()?.name).toBe('picker');

    await pressEscape();
    expect(navigation.getCurrentRoute()?.name).toBe('home');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('names the real machine picker from its mounted route options and keeps aria references valid', async () => {
    installViewport(1440);
    const routes = createRootStackRouteOptions('auto');
    const pickerNavigation = createNavigationContainerRef<{ home: undefined; 'new/pick/machine': undefined }>();
    await act(async () => {
      root.render(
        <BaseNavigationContainer ref={pickerNavigation} theme={DefaultTheme}>
          <Stack.Navigator initialRouteName="home">
            <Stack.Screen name="home">{() => <button data-testid="real-picker" onClick={() => pickerNavigation.navigate('new/pick/machine')}>Open</button>}</Stack.Screen>
            <Stack.Screen name="new/pick/machine" options={routes['new/pick/machine']} component={MachinePickerRoute} />
          </Stack.Navigator>
        </BaseNavigationContainer>,
      );
    });
    await open('real-picker');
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
    expect(navigation.getCurrentRoute()?.name).toBe('picker');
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
    expect(navigation.getCurrentRoute()?.name).toBe('home');
  });
});
