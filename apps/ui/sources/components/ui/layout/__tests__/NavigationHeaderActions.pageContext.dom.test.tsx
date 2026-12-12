// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Dimensions, View } from 'react-native';
import { expect, it, vi } from 'vitest';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const navigation = vi.hoisted(() => ({ setOptions: vi.fn() }));
vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
      navigation,
    }).module,
);
vi.mock('react-native-reanimated', async () => {
  const { createReanimatedModuleMock } =
    await import('@/dev/testkit/mocks/reanimated');
  const { View, ScrollView, Text } =
    await vi.importActual<typeof import('react-native-web')>(
      'react-native-web',
    );
  return createReanimatedModuleMock({
    hostComponents: { View, ScrollView, Text },
  });
});
vi.mock('@/utils/web/radixCjs', async () => {
  const { createRadixCjsRealModule } =
    await import('@/dev/testkit/mocks/radixCjs');
  return createRadixCjsRealModule();
});
vi.mock('@/utils/web/reactDomCjs', async () => {
  const dom = await import('react-dom');
  return { requireReactDOM: () => dom };
});
vi.mock('react-native-keyboard-controller', () => ({
  KeyboardAvoidingView: (
    props: React.PropsWithChildren<Record<string, unknown>>,
  ) => React.createElement('div', props),
}));

const { useNavigationHeaderActions } =
  await import('../NavigationHeaderActions');

// The page's own React context, the way a plugin's Workbench provider sits around its page. The navigation bar is
// mounted by the navigator, outside the page, so it is a second React root here.
const PageContext = React.createContext<string | null>(null);

function PageControl(props: Readonly<{ onChosen: (context: string) => void }>) {
  const context = React.useContext(PageContext);
  if (context === null)
    throw new Error('Page controls require the page provider');
  return (
    <button data-testid="page-control" onClick={() => props.onChosen(context)}>
      Saved queries
    </button>
  );
}

it('keeps the page\'s React context for a control the phone bar keeps in its "More actions" menu', async () => {
  const chosen = vi.fn();
  const actions = (
    <View>
      <PageControl onChosen={chosen} />
    </View>
  );
  function Publisher() {
    const published = useNavigationHeaderActions({
      enabled: true,
      primary: null,
      actions,
    }) as React.ReactNode;
    return <>{published ?? null}</>;
  }
  const pageHost = document.createElement('div');
  const barHost = document.createElement('div');
  document.body.append(pageHost, barHost);
  const page = createRoot(pageHost);
  const bar = createRoot(barHost);
  const rect = vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockReturnValue({
      x: 300,
      y: 10,
      width: 32,
      height: 32,
      top: 10,
      left: 300,
      right: 332,
      bottom: 42,
      toJSON: () => ({}),
    });
  const dimensions = vi
    .spyOn(Dimensions, 'get')
    .mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  try {
    await act(async () =>
      page.render(
        <PageContext.Provider value="workbench">
          <Publisher />
        </PageContext.Provider>,
      ),
    );
    const options = navigation.setOptions.mock.calls.at(-1)?.[0] as {
      headerRight: () => React.ReactElement;
    };
    await act(async () => bar.render(options.headerRight()));
    await act(async () => {
      barHost
        .querySelector<HTMLElement>(
          '[data-testid="page-header-actions.trigger"]',
        )!
        .click();
    });
    const control = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        '[data-testid="page-control"]',
      );
      expect(found).not.toBeNull();
      return found!;
    });
    await act(async () => {
      control.click();
    });
    expect(chosen).toHaveBeenCalledWith('workbench');
  } finally {
    await act(async () => {
      page.unmount();
      bar.unmount();
    });
    rect.mockRestore();
    dimensions.mockRestore();
    pageHost.remove();
    barHost.remove();
  }
});
