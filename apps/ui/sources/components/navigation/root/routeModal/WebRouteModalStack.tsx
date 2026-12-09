import * as React from 'react';
import { withLayoutContext } from 'expo-router';
import { stackRouterOverride } from 'expo-router/build/layouts/StackClient';
import { mapProtectedScreen } from 'expo-router/build/layouts/stack-utils/mapProtectedScreen';

import { createWebRouteModalStackNavigator } from './WebRouteModalStackNavigator';

// Expo Router binding (SDK 58 legacy custom-navigator API): its layout context, singular-route router and Stack.Screen children.
const RouterWebRouteModalStack = withLayoutContext(createWebRouteModalStackNavigator().Navigator);

/**
 * The root stack on the web: Expo Router's stack contract (screens, protected groups, singular routes)
 * with modal-presented routes in the app's route-modal presenter. Native platforms keep Expo's stack.
 */
export function WebRouteModalStack({ children, ...props }: React.ComponentProps<typeof RouterWebRouteModalStack>) {
    const screens = React.useMemo(() => mapProtectedScreen({ guard: true, children }).children, [children]);
    return <RouterWebRouteModalStack {...props} UNSTABLE_router={stackRouterOverride}>{screens}</RouterWebRouteModalStack>;
}
