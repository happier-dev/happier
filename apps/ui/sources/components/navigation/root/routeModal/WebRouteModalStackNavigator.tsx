import { getStackRoutes } from 'expo-router/build/react-navigation/routers/StackRouter';
import { useRoutesWithRemovalPrevented } from 'expo-router/build/global-state/removalPrevention';
import { makePopAction } from 'expo-router/build/react-navigation/native-stack/utils/makePopAction';
import * as React from 'react';
import {
  createNavigatorFactory,
  StackActions,
  StackRouter,
  useNavigationBuilder,
  useTheme,
  type DefaultNavigatorOptions,
  type ParamListBase,
  type NavigationHelpers,
  type StackActionHelpers,
  type StackNavigationState,
  type StackRouterOptions,
} from 'expo-router/build/react-navigation/native/index';
import {
  NativeStackView,
  type NativeStackNavigationEventMap,
  type NativeStackNavigationOptions,
} from 'expo-router/build/react-navigation/native-stack/index';

import { useOptionalWorkspaceNavigation, type WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { useGlassNavigationTheme } from '@/components/ui/glass/GlassNavigationThemeProvider';
import { PluginSurfaceFocusEligibilityPortalSibling } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

import { splitWebRouteModalState } from './routeModalPresentation';
import {
  WebRouteModalPresenter,
  type WebRouteModalOptions,
} from './WebRouteModalPresenter';

type StackState = StackNavigationState<ParamListBase>;
type StackViewProps = React.ComponentProps<typeof NativeStackView>;
type StackNavigation = NavigationHelpers<ParamListBase, NativeStackNavigationEventMap>;
type StackDescriptors = StackViewProps['descriptors'];

const MemoizedNativeStackView = React.memo(NativeStackView);
const selectWorkspaceOwnsRoute = (workspace: WorkspaceNavigationContextValue | null) => workspace?.ownsRoute === true;

function arraysShallowEqual<T>(left: readonly T[], right: readonly T[]): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function shallowEqualRecords(left: object, right: object): boolean {
  if (left === right) return true;
  const leftEntries = Object.entries(left);
  if (leftEntries.length !== Object.keys(right).length) return false;
  return leftEntries.every(([key, value]) => Object.hasOwn(right, key)
    && Object.is(value, (right as Record<string, unknown>)[key]));
}

/**
 * Expo Router rebuilds every descriptor on each navigator render, so identity alone cannot tell a page
 * that changed from one that did not. The same route, navigation and options draw the same page.
 */
function descriptorsDrawTheSamePage(left: StackDescriptors[string], right: StackDescriptors[string]): boolean {
  return left === right
    || (left.route === right.route
      && left.navigation === right.navigation
      && left.routeSource === right.routeSource
      && shallowEqualRecords(left.options, right.options));
}

/**
 * The web view of a stack: its pages in the native-stack view, and every route declared with a modal
 * presentation lifted over them into the route-modal presenter. Dismissing a presented route pops it,
 * so Back, the URL and the history stay with the router.
 */
export function WebRouteModalStackView(
  props: Readonly<{
    state: StackState;
    navigation: StackNavigation;
    descriptors: StackDescriptors;
    screens: React.ReactNode;
  }>,
) {
  const { state, navigation, descriptors, screens } = props;
  const { colors } = useGlassNavigationTheme();
  const navigationTheme = useTheme();
  const preventedRoutes = useRoutesWithRemovalPrevented();
  // The workspace can push a hosted page without moving its parked Expo scene.
  const workspaceOwnsRoute = useOptionalWorkspaceNavigation(selectWorkspaceOwnsRoute);
  const optionsOf = (route: Readonly<{ key: string }>) =>
    descriptors[route.key].options;
  const { activeRoutes, preloadedRoutes } = getStackRoutes(state);
  const { pageRoutes, pageIndex, modalRoutes } = splitWebRouteModalState(
    { routes: activeRoutes, index: state.index },
    optionsOf,
  );
  const prevPageStateRef = React.useRef<StackViewProps['state'] | null>(null);
  const prevPageState = prevPageStateRef.current;
  const routes = pageRoutes === activeRoutes ? state.routes : [...pageRoutes, ...preloadedRoutes];
  // The web stack draws the projected routes and index. Router bookkeeping can settle during a modal pop.
  const pageState = prevPageState && prevPageState.index === pageIndex
    && arraysShallowEqual(prevPageState.routes, routes) ? prevPageState : { routes, index: pageIndex };
  prevPageStateRef.current = pageState;

  const prevPageDescriptorsRef = React.useRef<Readonly<{
    descriptors: StackDescriptors;
    screens: React.ReactNode;
    theme: typeof navigationTheme;
  }> | null>(null);
  const previous = prevPageDescriptorsRef.current;
  const prevPageDescriptors = previous && previous.screens === screens && previous.theme === navigationTheme
    ? previous.descriptors : null;
  const nextPageDescriptors: Record<string, StackDescriptors[string]> = {};
  let reusable = prevPageDescriptors !== null
    && Object.keys(prevPageDescriptors).length === pageState.routes.length;
  for (const [index, route] of pageState.routes.entries()) {
    const next = descriptors[route.key];
    if (next === undefined) {
      reusable = false;
      continue;
    }
    const previousDescriptor = prevPageDescriptors?.[route.key];
    // The descriptor's route comes from the SDK cache. Its render closes over the raw child state.
    const previousRoute = prevPageState?.routes[index];
    const kept = previousDescriptor !== undefined && previousRoute?.key === route.key
      && previousRoute.state === route.state && descriptorsDrawTheSamePage(previousDescriptor, next)
      ? previousDescriptor : next;
    if (kept !== previousDescriptor) reusable = false;
    nextPageDescriptors[route.key] = kept;
  }
  const pageDescriptors = reusable && prevPageDescriptors
    ? prevPageDescriptors
    : nextPageDescriptors as StackDescriptors;
  prevPageDescriptorsRef.current = { descriptors: pageDescriptors, screens, theme: navigationTheme };

  // The memoized page view only isolates the pages when every prop it receives is stable.
  const isPreloaded = React.useMemo(() => {
    const keys = new Set(pageState.routes.slice(pageState.index + 1).map(route => route.key));
    return (key: string) => keys.has(key);
  }, [pageState]);
  const isRemovalPrevented = React.useCallback((key: string) => preventedRoutes.has(key), [preventedRoutes]);
  const pop = React.useMemo(
    () => makePopAction(navigation.dispatchSync, state.key),
    [navigation.dispatchSync, state.key],
  );

  const dismiss = React.useCallback(() => {
    navigation.goBack();
  }, [navigation]);
  return (
    <div style={{ flex: 1, display: 'flex' }}>
      <MemoizedNativeStackView
        state={pageState}
        emit={navigation.emit}
        isPreloaded={isPreloaded}
        isRemovalPrevented={isRemovalPrevented}
        pop={pop}
        descriptors={pageDescriptors}
      />
      {workspaceOwnsRoute || modalRoutes.length === 0 ? null : (
        <PluginSurfaceFocusEligibilityPortalSibling>
          {modalRoutes.map((route) => (
            <WebRouteModalPresenter
              key={route.key}
              routeKey={route.key}
              options={descriptors[route.key].options as WebRouteModalOptions}
              renderScreen={descriptors[route.key].render}
              onDismiss={dismiss}
              dismissible={
                preventedRoutes.has(route.key) ? false : undefined
              }
              background={colors.background}
            />
          ))}
        </PluginSurfaceFocusEligibilityPortalSibling>
      )}
    </div>
  );
}

export type WebRouteModalStackNavigatorProps = DefaultNavigatorOptions<
  ParamListBase,
  string | undefined,
  StackState,
  NativeStackNavigationOptions,
  NativeStackNavigationEventMap,
  StackNavigation
> &
  StackRouterOptions &
  Readonly<{
    UNSTABLE_router?: Parameters<
      typeof useNavigationBuilder
    >[1]['UNSTABLE_router'];
  }>;

// Expo Router 58 retains this custom-navigator API; page rendering follows its vendored native-stack adapter.
function WebRouteModalStackNavigator({
  initialRouteName,
  children,
  layout,
  screenLayout,
  screenOptions,
  UNSTABLE_router,
}: WebRouteModalStackNavigatorProps) {
  const { state, navigation, descriptors, NavigationContent } =
    useNavigationBuilder<
      StackState,
      StackRouterOptions,
      StackActionHelpers<ParamListBase>,
      NativeStackNavigationOptions,
      NativeStackNavigationEventMap
    >(StackRouter, {
      initialRouteName,
      children,
      layout,
      screenLayout,
      screenOptions,
      UNSTABLE_router,
    });

  const latestStateRef = React.useRef({ index: state.index, key: state.key });
  latestStateRef.current = { index: state.index, key: state.key };
  // Pressing the focused tab again returns its stack to the top, as the native stack does.
  React.useEffect(
    () =>
      (
        navigation as {
          addListener?: (
            event: 'tabPress',
            listener: (event: { defaultPrevented?: boolean }) => void,
          ) => () => void;
        }
      ).addListener?.('tabPress', (event) => {
        const isFocused = navigation.isFocused();
        const { index, key } = latestStateRef.current;
        requestAnimationFrame(() => {
          if (index > 0 && isFocused && !event.defaultPrevented) {
            navigation.dispatch({
              ...StackActions.popToTop(),
              target: key,
            });
          }
        });
      }),
    [navigation],
  );

  return (
    <NavigationContent>
      <WebRouteModalStackView
        state={state}
        navigation={navigation as StackNavigation}
        descriptors={descriptors as StackDescriptors}
        screens={children}
      />
    </NavigationContent>
  );
}

/**
 * A React Navigation stack for the web whose modal-presented routes render in the route-modal
 * presenter. `WebRouteModalStack` binds it to Expo Router; uses Expo Router's SDK 58 custom-navigator and removal-prevention owners.
 */
export const createWebRouteModalStackNavigator = createNavigatorFactory(WebRouteModalStackNavigator);
