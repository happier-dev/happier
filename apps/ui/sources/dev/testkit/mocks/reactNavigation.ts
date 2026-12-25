import * as React from 'react';
import { getFocusedRouteNameFromRoute } from 'expo-router/build/react-navigation/core/getFocusedRouteNameFromRoute';
import type { ParamListBase } from 'expo-router/build/react-navigation/core/index';
import type { NativeStackNavigationProp } from 'expo-router/build/react-navigation/native-stack/index';

type NavigationPropFixture = NativeStackNavigationProp<ParamListBase>;

/**
 * Complete installed-SDK navigation port for a header or NavigationContext.
 * Focus/state reads have concrete defaults; unconfigured commands fail loudly
 * instead of pretending to perform navigation. Product route owners stay real.
 */
export function createNavigationPropMock(
    overrides: Partial<NavigationPropFixture> = {},
): NavigationPropFixture {
    const state: ReturnType<NavigationPropFixture['getState']> = {
        key: 'test-stack',
        routeKeySeq: 1,
        type: 'stack',
        stale: false,
        index: 0,
        routeNames: ['test-route'],
        routes: [{ key: 'test-route-1', name: 'test-route' }],
    };
    const unsupported = (): never => {
        throw new Error('Configure the navigation SDK port used by this test');
    };
    return {
        addListener: () => () => undefined,
        removeListener: () => undefined,
        isFocused: () => true,
        canGoBack: () => false,
        getId: () => undefined,
        getState: () => state,
        getParent: unsupported,
        dispatch: unsupported,
        dispatchSync: unsupported,
        navigate: unsupported,
        preload: unsupported,
        reset: unsupported,
        goBack: unsupported,
        setOptions: unsupported,
        setParams: unsupported,
        replaceParams: unsupported,
        replace: unsupported,
        push: unsupported,
        pop: unsupported,
        popToTop: unsupported,
        popTo: unsupported,
        ...overrides,
    };
}

export type CreateReactNavigationNativeMockOptions = Readonly<{
    isFocused?: boolean;
    navigation?: Readonly<Record<string, unknown>>;
    /** Render the initial SDK scene when a composed shell test needs the real screen subtree. */
    renderInitialNavigatorScreen?: boolean;
    usePreventRemove?: (
        preventRemove: boolean,
        callback: (event: { data: { action: unknown }; repeat?: () => void }) => void,
    ) => void | (() => void);
}>;

export function createReactNavigationNativeMock(options: CreateReactNavigationNativeMockOptions = {}) {
    const isFocused = options.isFocused ?? true;
    const navigation = {
        isFocused: () => isFocused,
        addListener: () => () => undefined,
        canGoBack: () => false,
        dispatch: () => undefined,
        dispatchSync: () => undefined,
        getState: () => ({ index: 0, routes: [] }),
        goBack: () => undefined,
        navigate: () => undefined,
        setOptions: () => undefined,
        setParams: () => undefined,
        ...options.navigation,
    };
    const passThrough = ({ children }: React.PropsWithChildren) =>
        React.createElement(React.Fragment, null, children);
    const Navigator = ({ children, initialRouteName }: React.PropsWithChildren<{ initialRouteName?: string }>) => {
        const screens = React.Children.toArray(children).filter(React.isValidElement);
        const initial = screens.find(screen => (screen.props as { name?: string }).name === initialRouteName) ?? screens[0];
        return React.createElement(React.Fragment, null, initial);
    };
    const Screen = ({ children }: Readonly<{ children?: React.ReactNode | ((input: { navigation: typeof navigation }) => React.ReactNode) }>) =>
        React.createElement(React.Fragment, null, typeof children === 'function' ? children({ navigation }) : children);
    const defaultColors = {
        primary: '#0a84ff',
        background: '#ffffff',
        card: '#ffffff',
        text: '#000000',
        border: '#d1d1d6',
        notification: '#ff3b30',
    };
    const defaultTheme = { dark: false, colors: defaultColors, fonts: {} };
    // The real library hands the nearest provider's theme to `useTheme`.
    const ThemeContext = React.createContext<unknown>(null);
    const NavigationContext = React.createContext<Readonly<Record<string, unknown>> | undefined>(undefined);

    return {
        getFocusedRouteNameFromRoute,
        CommonActions: {
            setParams: (params: Record<string, unknown>) => ({ type: 'SET_PARAMS', payload: { params } }),
        },
        DarkTheme: {
            dark: true,
            colors: { ...defaultColors, background: '#000000', card: '#000000', text: '#ffffff' },
            fonts: {},
        },
        DefaultTheme: defaultTheme,
        NavigationContext,
        NavigationRouteContext: React.createContext<Readonly<{ key?: string; name?: string }> | undefined>(undefined),
        NavigationContainer: passThrough,
        NavigationIndependentTree: passThrough,
        // Installed SDK's no-config factory returns these three native containers.
        createNavigatorFactory: (_Navigator: unknown) => () => ({
            Navigator: options.renderInitialNavigatorScreen ? Navigator : passThrough,
            Screen: options.renderInitialNavigatorScreen ? Screen : passThrough,
            Group: passThrough,
        }),
        ThemeProvider: ({ children, value }: { children?: React.ReactNode; value: unknown }) =>
            React.createElement(ThemeContext.Provider, { value }, children),
        useTheme: () => React.useContext(ThemeContext) ?? defaultTheme,
        useIsFocused: () => {
            const screenNavigation = React.useContext(NavigationContext);
            return typeof screenNavigation?.isFocused === 'function' ? screenNavigation.isFocused() === true : navigation.isFocused();
        },
        useFocusEffect: (effect: () => void | (() => void)) => {
            React.useEffect(() => effect(), [effect]);
        },
        useNavigation: () => navigation,
        usePreventRemove: options.usePreventRemove ?? (() => undefined),
    };
}
