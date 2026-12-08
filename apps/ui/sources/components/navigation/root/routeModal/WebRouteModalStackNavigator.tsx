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
  const pageState: StackState = {
    ...state,
    preloadedRoutes: state.preloadedRoutes ?? [],
    routes: pageRoutes,
    index: pageIndex,
  };
  const dismiss = React.useCallback(() => {
    navigation.goBack();
  }, [navigation]);
  return (
    <div style={{ flex: 1, display: 'flex' }}>
      <NativeStackView
        state={pageState}
        navigation={navigation}
        descriptors={descriptors}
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
        requestAnimationFrame(() => {
          if (state.index > 0 && isFocused && !event.defaultPrevented) {
            navigation.dispatch({
              ...StackActions.popToTop(),
              target: state.key,
            });
          }
        });
      }),
    [navigation, state.index, state.key],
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
