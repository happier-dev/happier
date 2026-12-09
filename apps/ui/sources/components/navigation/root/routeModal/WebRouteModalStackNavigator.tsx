import * as React from 'react';
import {
  createNavigatorFactory,
  StackActions,
  StackRouter,
  useNavigationBuilder,
  usePreventRemoveContext,
  useTheme,
  type DefaultNavigatorOptions,
  type ParamListBase,
  type StackActionHelpers,
  type StackNavigationState,
  type StackRouterOptions,
} from '@react-navigation/native';
import {
  NativeStackView,
  type NativeStackNavigationEventMap,
  type NativeStackNavigationOptions,
} from '@react-navigation/native-stack';

import { splitWebRouteModalState } from './routeModalPresentation';
import {
  WebRouteModalPresenter,
  type WebRouteModalOptions,
} from './WebRouteModalPresenter';

type StackState = StackNavigationState<ParamListBase>;
type StackViewProps = React.ComponentProps<typeof NativeStackView>;
type StackNavigation = StackViewProps['navigation'];
type StackDescriptors = StackViewProps['descriptors'];

const EMPTY_PRELOADED_ROUTES: StackState['preloadedRoutes'] = [];
const MemoizedNativeStackView = React.memo(NativeStackView);

function arraysShallowEqual<T>(left: readonly T[], right: readonly T[]): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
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
    describe: StackViewProps['describe'];
  }>,
) {
  const { state, navigation, descriptors } = props;
  const { colors } = useTheme();
  const { preventedRoutes } = usePreventRemoveContext();
  const optionsOf = (route: Readonly<{ key: string }>) =>
    descriptors[route.key].options;
  const { pageRoutes, pageIndex, modalRoutes } = splitWebRouteModalState(
    state,
    optionsOf,
  );
  const prevPageStateRef = React.useRef<StackState | null>(null);
  const preloadedRoutes = state.preloadedRoutes ?? EMPTY_PRELOADED_ROUTES;
  const prevPageState = prevPageStateRef.current;
  let pageState: StackState;
  if (
    prevPageState !== null &&
    prevPageState.key === state.key &&
    prevPageState.type === state.type &&
    prevPageState.stale === state.stale &&
    prevPageState.index === pageIndex &&
    arraysShallowEqual(prevPageState.routeNames, state.routeNames) &&
    arraysShallowEqual(prevPageState.preloadedRoutes ?? EMPTY_PRELOADED_ROUTES, preloadedRoutes) &&
    arraysShallowEqual(prevPageState.routes, pageRoutes)
  ) {
    pageState = prevPageState;
  } else if (modalRoutes.length === 0 && state.preloadedRoutes !== undefined && state.index === pageIndex) {
    pageState = state;
  } else {
    pageState = {
      ...state,
      preloadedRoutes,
      routes: pageRoutes,
      index: pageIndex,
    };
  }
  prevPageStateRef.current = pageState;

  const prevPageDescriptorsRef = React.useRef<StackDescriptors | null>(null);
  const prevPageDescriptors = prevPageDescriptorsRef.current;
  let pageDescriptors: StackDescriptors;
  if (modalRoutes.length === 0 && prevPageDescriptors === null) {
    pageDescriptors = descriptors;
  } else {
    const neededCount = pageState.routes.length + preloadedRoutes.length;
    let reusable = prevPageDescriptors !== null && Object.keys(prevPageDescriptors).length === neededCount;
    if (reusable && prevPageDescriptors) {
      for (const route of pageState.routes) {
        if (prevPageDescriptors[route.key] !== descriptors[route.key]) {
          reusable = false;
          break;
        }
      }
      if (reusable) {
        for (const route of preloadedRoutes) {
          if (prevPageDescriptors[route.key] !== descriptors[route.key]) {
            reusable = false;
            break;
          }
        }
      }
    }
    if (reusable && prevPageDescriptors) {
      pageDescriptors = prevPageDescriptors;
    } else if (modalRoutes.length === 0) {
      pageDescriptors = descriptors;
    } else {
      const nextDescriptors: Record<string, StackDescriptors[string]> = {};
      for (const route of pageState.routes) {
        if (descriptors[route.key] !== undefined) nextDescriptors[route.key] = descriptors[route.key];
      }
      for (const route of preloadedRoutes) {
        if (descriptors[route.key] !== undefined) nextDescriptors[route.key] = descriptors[route.key];
      }
      pageDescriptors = nextDescriptors as StackDescriptors;
    }
  }
  prevPageDescriptorsRef.current = pageDescriptors;

  const dismiss = React.useCallback(() => {
    navigation.goBack();
  }, [navigation]);
  return (
    <div style={{ flex: 1, display: 'flex' }}>
      <MemoizedNativeStackView
        state={pageState}
        navigation={navigation}
        descriptors={pageDescriptors}
        describe={props.describe}
      />
      {modalRoutes.map((route) => (
        <WebRouteModalPresenter
          key={route.key}
          routeKey={route.key}
          options={descriptors[route.key].options as WebRouteModalOptions}
          renderScreen={descriptors[route.key].render}
          onDismiss={dismiss}
          dismissible={
            preventedRoutes[route.key]?.preventRemove ? false : undefined
          }
          background={colors.background}
        />
      ))}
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

// Forwards exactly what the SDK 55 web stack forwarded: its screens, layout, options and router.
function WebRouteModalStackNavigator({
  initialRouteName,
  children,
  layout,
  screenOptions,
  UNSTABLE_router,
}: WebRouteModalStackNavigatorProps) {
  const { state, navigation, descriptors, NavigationContent, describe } =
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
        describe={describe as StackViewProps['describe']}
      />
    </NavigationContent>
  );
}

/**
 * A React Navigation stack for the web whose modal-presented routes render in the route-modal
 * presenter. `WebRouteModalStack` binds it to Expo Router; this file has no Expo Router dependency.
 */
export const createWebRouteModalStackNavigator = createNavigatorFactory(WebRouteModalStackNavigator);
