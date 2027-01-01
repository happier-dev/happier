import * as React from 'react';
import { StyleSheet, View } from 'react-native';
import {
    BottomTabView,
    type BottomTabNavigationEventMap,
    type BottomTabNavigationOptions,
    type BottomTabNavigationProp,
    type BottomTabNavigatorProps,
} from '@react-navigation/bottom-tabs';
import {
    createNavigatorFactory,
    TabRouter,
    useNavigationBuilder,
    type NavigatorTypeBagBase,
    type ParamListBase,
    type StaticConfig,
    type TabActionHelpers,
    type TabNavigationState,
    type TabRouterOptions,
    type TypedNavigator,
} from '@react-navigation/native';

import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import { FloatingChromeClearanceReservedContext } from '@/components/ui/layout/useFloatingChromeClearance';
import { PhoneComposerDockContext, type PhoneComposerDock } from '@/components/sessions/composer/phoneAsk/phoneComposerDock';

export const SESSION_COCKPIT_TAB_SCREEN_OPTIONS = {
    headerShown: false,
    animation: 'none',
    lazy: true,
    // Visited scenes can hold plugin documents. Suspending their layout
    // effects retires the bridge and closes its transferred document port.
    // Presentation/focus providers withdraw interaction while keeping it live.
    freezeOnBlur: false,
    tabBarHideOnKeyboard: false,
} as const;

/**
 * A scene the cockpit hosts beside the tab view rather than inside it, so the scene can rise over the focused one
 * (the phone Ask sheet raises Chat over the File page) without leaving its parent: its node, state and draft
 * survive every switch. `Frame` is one stable component whose presentation follows `raised`.
 */
export type SessionCockpitRaisedScene = Readonly<{
    routeName: string;
    raised: boolean;
    dockedUnder?: string;
    /** What the docked scene shows; `hidden` keeps it live but out of sight. The whole composer when left out. */
    dock?: PhoneComposerDock;
    Frame: React.ComponentType<React.PropsWithChildren<Readonly<{
        raised: boolean;
        docked: boolean;
        onDockedHeightChange: (height: number) => void;
    }>>>;
}>;

type SessionCockpitTabsProps = BottomTabNavigatorProps & Readonly<{ raisedScene?: SessionCockpitRaisedScene }>;

const renderNothing = (): React.JSX.Element => <React.Fragment />;

function SessionCockpitTabsNavigator({
    id, initialRouteName, backBehavior, UNSTABLE_routeNamesChangeBehavior, children, layout,
    screenListeners, screenOptions, screenLayout, UNSTABLE_router, raisedScene, ...rest
}: SessionCockpitTabsProps) {
    const { state, descriptors, navigation, NavigationContent } = useNavigationBuilder<
        TabNavigationState<ParamListBase>,
        TabRouterOptions,
        TabActionHelpers<ParamListBase>,
        BottomTabNavigationOptions,
        BottomTabNavigationEventMap
    >(TabRouter, {
        id, initialRouteName, backBehavior, UNSTABLE_routeNamesChangeBehavior, children, layout,
        screenListeners, screenOptions, screenLayout, UNSTABLE_router,
    });
    const hostedKey = raisedScene ? state.routes.find((route) => route.name === raisedScene.routeName)?.key : undefined;
    const focused = hostedKey !== undefined && state.routes[state.index]?.key === hostedKey;
    const docked = hostedKey !== undefined && !focused && raisedScene?.dockedUnder !== undefined
        && raisedScene.dockedUnder === state.routes[state.index]?.name;
    const raised = hostedKey !== undefined && !focused && !docked && raisedScene?.raised === true;
    const visible = focused || raised || docked;
    const shown = visible && (!docked || raisedScene?.dock !== 'hidden');
    const [dockedHeight, setDockedHeight] = React.useState(0);
    const chromeReserved = React.useContext(FloatingChromeClearanceReservedContext);
    // Lazy like the tab view's own scenes: mounted once first shown (or preloaded), then kept.
    const [hostedLoaded, setHostedLoaded] = React.useState(false);
    const hosted = hostedKey ? descriptors[hostedKey] : undefined;
    if (hosted && !hostedLoaded && (visible || hosted.options.lazy === false || state.preloadedRouteKeys.includes(hostedKey!))) {
        setHostedLoaded(true);
    }
    // The tab view keeps the hosted route (focus, history, Back) but draws nothing for it.
    const tabDescriptors = hostedKey && hosted
        ? { ...descriptors, [hostedKey]: { ...hosted, render: renderNothing } }
        : descriptors;
    const Frame = raisedScene?.Frame;
    return (
        <NavigationContent>
            <View style={styles.root}>
                <View style={[styles.root, docked && shown ? { marginBottom: dockedHeight } : null]}>
                    {/* The docked composer stands on the tab bar, so a page that ends above it has already cleared both. */}
                    <FloatingChromeClearanceReservedContext.Provider value={chromeReserved || (docked && shown && dockedHeight > 0)}>
                        <BottomTabView {...rest} state={state} navigation={navigation} descriptors={tabDescriptors} />
                    </FloatingChromeClearanceReservedContext.Provider>
                </View>
                {hosted && Frame && hostedLoaded ? (
                    <View
                        style={[StyleSheet.absoluteFill, shown ? null : styles.hidden]}
                        pointerEvents={shown ? 'box-none' : 'none'}
                    >
                        <Frame raised={raised} docked={docked} onDockedHeightChange={setDockedHeight}>
                            {/* Withdraws the scene's presentation before freezing it, so what the scene presented (a
                                sheet portaled out of it) leaves with it instead of staying over the next scene. */}
                            <RetainedPanelSurface isActive={visible} suspendWhenHidden={hosted.options.freezeOnBlur === true}>
                                <PhoneComposerDockContext.Provider value={docked && (raisedScene?.dock ?? 'composer')}>
                                    {hosted.render()}
                                </PhoneComposerDockContext.Provider>
                            </RetainedPanelSurface>
                        </Frame>
                    </View>
                ) : null}
            </View>
        </NavigationContent>
    );
}

export function createSessionCockpitTabNavigator<
    const ParamList extends ParamListBase,
    const NavigatorID extends string | undefined = string | undefined,
    const TypeBag extends NavigatorTypeBagBase = {
        ParamList: ParamList;
        NavigatorID: NavigatorID;
        State: TabNavigationState<ParamList>;
        ScreenOptions: BottomTabNavigationOptions;
        EventMap: BottomTabNavigationEventMap;
        NavigationList: {
            [RouteName in keyof ParamList]: BottomTabNavigationProp<ParamList, RouteName, NavigatorID>;
        };
        Navigator: typeof SessionCockpitTabsNavigator;
    },
    const Config extends StaticConfig<TypeBag> = StaticConfig<TypeBag>,
>(config?: Config): TypedNavigator<TypeBag, Config> {
    return createNavigatorFactory(SessionCockpitTabsNavigator)(config);
}

const styles = StyleSheet.create({
    root: { flex: 1 },
    hidden: { display: 'none' },
});
