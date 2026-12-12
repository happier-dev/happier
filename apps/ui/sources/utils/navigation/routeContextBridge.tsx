import * as React from 'react';
import { ScreenRemovalPreventionSetterContext } from 'expo-router/build/global-state/removalPrevention';
import { NavigationContext, NavigationRouteContext } from 'expo-router/build/react-navigation/native/index';
import { IsFocusedContext } from 'expo-router/build/react-navigation/core/useIsFocused';
import { LocalRouteParamsContext } from 'expo-router/build/Route';

export type RouteContextBridge = (content: React.ReactNode) => React.ReactElement;

/**
 * The route this renders in, for a page its route owns but another host draws: the page keeps the route's navigation,
 * focus, params and removal guard there, also while it outlives the route.
 */
export function useRouteContextBridge(): RouteContextBridge {
    const navigation = React.useContext(NavigationContext);
    const route = React.useContext(NavigationRouteContext);
    const focused = React.useContext(IsFocusedContext);
    const params = React.useContext(LocalRouteParamsContext);
    const preventRemoval = React.useContext(ScreenRemovalPreventionSetterContext);
    return React.useCallback((content) => (
        <NavigationContext.Provider value={navigation}>
            <NavigationRouteContext.Provider value={route}>
                <IsFocusedContext.Provider value={focused}>
                    <LocalRouteParamsContext.Provider value={params}>
                        <ScreenRemovalPreventionSetterContext.Provider value={preventRemoval}>{content}</ScreenRemovalPreventionSetterContext.Provider>
                    </LocalRouteParamsContext.Provider>
                </IsFocusedContext.Provider>
            </NavigationRouteContext.Provider>
        </NavigationContext.Provider>
    ), [focused, navigation, params, preventRemoval, route]);
}
