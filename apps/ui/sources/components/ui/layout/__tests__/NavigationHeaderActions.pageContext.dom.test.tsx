// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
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
vi.mock('react-native-keyboard-controller', () => ({
  KeyboardAvoidingView: (
    props: React.PropsWithChildren<Record<string, unknown>>,
  ) => React.createElement('div', props),
}));

const { useNavigationHeaderActions } =
  await import('../NavigationHeaderActions');
const { PageHeaderMenu } = await import('../PageHeaderEntityParts');
const { Button: PluginButton } = await import('../../../../../../../packages/plugin-ui/src/components/Button');

// The page's own React context, the way a plugin's Workbench provider sits around its page. The navigator mounts the
// phone bar outside the page, so what the bar draws never sees it.
const PageContext = React.createContext<string | null>(null);

// The bar's menu is drawn outside the page on every platform, and React Native has no portal that keeps the page's
// context. A page's controls reach the phone bar as rows that call back into the page tree.
it('folds a page\'s plain controls into rows that call back with the page\'s context and mounts nothing in the bar', async () => {
    const chosen = vi.fn();
    function PageActions() {
        const context = React.useContext(PageContext);
        // Built in the page tree: the closure carries the page's context.
        useNavigationHeaderActions({ enabled: true, primary: null, actions: (
            <View><PluginButton variant="plain" title="New query" onPress={() => chosen(context)} /></View>
        ) });
        return null;
    }
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
        await act(async () => root.render(<PageContext.Provider value="workbench"><PageActions /></PageContext.Provider>));
        const options = navigation.setOptions.mock.calls.at(-1)?.[0] as { headerRight: () => React.ReactElement<{ children: React.ReactNode }> };
        const row = options.headerRight().props.children as React.ReactElement<{ children: React.ReactNode }>;
        const menu = React.Children.toArray(row.props.children).flatMap(child => React.isValidElement(child)
            ? React.Children.toArray((child.props as { children?: React.ReactNode }).children) : [])
            .find((child): child is React.ReactElement<React.ComponentProps<typeof PageHeaderMenu>> => React.isValidElement(child) && child.type === PageHeaderMenu);
        expect(menu).toBeDefined();
        expect(menu!.props.content).toBeUndefined();
        await act(async () => { await menu!.props.actions.find(action => action.title === 'New query')!.onSelect(); });
        expect(chosen).toHaveBeenCalledWith('workbench');
    } finally {
        await act(async () => root.unmount());
    }
});
