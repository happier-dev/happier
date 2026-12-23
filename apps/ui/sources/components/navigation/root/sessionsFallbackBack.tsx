import * as React from 'react';
import type { StackScreenOptions } from '@/components/navigation/root/rootStackRouteOptions';
import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';

import { DefaultBackButton } from '@/components/navigation/Header';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';

type ScreenNavigation = Parameters<typeof safeRouterBack>[0]['navigation'];

export function RouteFallbackBackButton(props: Readonly<{
  testID: string;
  fallbackHref: Href;
  tintColor?: React.ComponentProps<typeof DefaultBackButton>['tintColor'];
  navigation?: ScreenNavigation;
}>) {
  const router = useRouter();
  return (
    <DefaultBackButton testID={props.testID} tintColor={props.tintColor}
      onPress={() => safeRouterBack({ router, navigation: props.navigation, fallbackHref: props.fallbackHref })} />
  );
}

/**
 * A pushed phone page reloaded on the web rebuilds with nothing below it, so the stack reports no `back`.
 * Such a page names its own way back, returning to Sessions and its bottom bar when nothing is behind it.
 */
export function withSessionsFallbackBack(
  base: StackScreenOptions,
  testID: string,
) {
  return ({
    navigation,
  }: {
    navigation: ScreenNavigation;
  }): StackScreenOptions => ({
    ...base,
    headerLeft: ({ tintColor }) => (
      <RouteFallbackBackButton testID={testID} fallbackHref="/" tintColor={tintColor} navigation={navigation} />
    ),
  });
}
