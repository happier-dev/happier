import * as React from 'react';
import { t } from '@/text';
import { View, Platform, StatusBar, type ColorValue, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import type { NativeStackHeaderProps } from 'expo-router/build/react-navigation/native-stack/index';
import { useLayoutMaxWidth } from '../ui/layout/layout';
import { useHeaderHeight } from '@/utils/platform/responsive';
import { Typography } from '@/constants/Typography';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS, useHappierMaterialColorResolver } from '@happier-dev/plugin-ui/presentation';
import { shadowLevelStyle } from '@/shadowElevation';
import { Text } from '@/components/ui/text/Text';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { useHorizontalSafeAreaContentPadding } from '@/components/navigation/safeArea/HorizontalSafeArea';
import { SafeIonicons } from '@/components/ui/icons/SafeIonicons';
import { useDesktopWindowDragMouseProps } from '@/components/navigation/desktopWindowChrome/DesktopWindowDragRegion';
import { Icon } from '@/components/ui/icons/Icon';
import { HEADER_BAND_SUBTITLE_TEXT } from '@/components/ui/layout/headerBand';
import { useAppShellColumn } from '@/components/navigation/shell/appRail/appShellColumnContext';
import { useStackHeaderActionsClaimed, useStackHeaderActionsPublisher } from '@/components/navigation/stackHeaderActionsStore';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { useSideChatLauncherReservePx } from '@/components/sessions/sideChat/sideChatLauncherReserve';
import { isModalRoutePresentation } from '@/components/navigation/root/routeModal/routeModalPresentation';


interface HeaderProps {
    title?: React.ReactNode;
    subtitle?: string;
    headerLeft?: (() => React.ReactNode) | null;
    headerRight?: (() => React.ReactNode) | null;
    headerStyle?: any;
    headerContentStyle?: StyleProp<ViewStyle>;
    headerTitleStyle?: any;
    headerSubtitleStyle?: any;
    headerTintColor?: string;
    headerBackgroundColor?: string;
    headerShadowVisible?: boolean;
    headerTransparent?: boolean;
    safeAreaEnabled?: boolean;
}

export const Header = React.memo((props: HeaderProps) => {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const materialColor = useHappierMaterialColorResolver();
    const maxWidth = useLayoutMaxWidth();

    const {
        title,
        subtitle,
        headerLeft,
        headerRight,
        headerStyle,
        headerContentStyle,
        headerTitleStyle,
        headerSubtitleStyle,
        headerTintColor, // Accept but ignore - using theme instead
        headerBackgroundColor, // Accept but ignore - using theme instead
        headerShadowVisible = true,
        headerTransparent = false,
        safeAreaEnabled = true,
    } = props;

    const insets = useChromeSafeAreaInsets();
    const horizontalPadding = useHorizontalSafeAreaContentPadding();
    const paddingTop = safeAreaEnabled ? insets.top : 0;
    const headerHeight = useHeaderHeight();
    const desktopDragProps = useDesktopWindowDragMouseProps();
    // The header stands in the page column's top corner, where the Side Chat launcher floats on a phone: its trailing
    // actions end before the launcher instead of under it (DBW 390: the launcher covered "More actions").
    const launcherReservePx = useSideChatLauncherReservePx();

    const containerStyle = [
        styles.container,
        headerTransparent && styles.containerTransparent,
        !headerTransparent && styles.containerNormal,
        !headerTransparent && { backgroundColor: materialColor(theme.colors.chrome.header.background, 'transparent') },
        {
            minHeight: headerHeight + paddingTop,
            paddingTop,
        },
        headerShadowVisible && styles.shadow,
        headerStyle,
    ];

    const leading = headerLeft ? headerLeft() : null;
    const hasLeading = leading !== null && leading !== undefined && leading !== false;

    return (
        <View
            {...desktopDragProps}
            testID="desktop-route-header-drag-region"
            // A transparent header stands over the page (phone Home's hero and its Look chip). Where no
            // desktop window drags from it, only its own controls take touches; the page keeps the rest.
            pointerEvents={headerTransparent && Object.keys(desktopDragProps).length === 0 ? 'box-none' : undefined}
            style={containerStyle}
        >
            <View
                testID="desktop-route-header-content-wrapper"
                pointerEvents="box-none"
                style={[styles.contentWrapper, horizontalPadding]}
            >
                <View
                    testID="desktop-route-header-content"
                    pointerEvents="box-none"
                    style={[styles.content, { height: headerHeight, maxWidth }, headerContentStyle]}
                >
                    {hasLeading ? (
                        <View pointerEvents="box-none" style={styles.leftContainer}>
                            {leading}
                        </View>
                    ) : null}

                    <View
                        testID="desktop-route-header-center"
                        pointerEvents="box-none"
                        style={[styles.centerContainer, title ? styles.centerContainerNamed : null, !hasLeading && styles.centerContainerAtPageEdge]}
                    >
                        {subtitle ? <HeaderTitleStack title={title} subtitle={subtitle} subtitleStyle={headerSubtitleStyle} /> : title}
                    </View>

                    <View pointerEvents="box-none" style={[styles.rightContainer, title ? null : styles.rightContainerUntitled,
                        launcherReservePx > 0 ? { marginRight: launcherReservePx } : null]}>
                        {headerRight && headerRight()}
                    </View>
                </View>
            </View>
        </View>
    );
});

/** A bar's name over its quiet second line; the iPhone's own bar takes it as its `headerTitle`, having no subtitle. */
export function HeaderTitleStack(props: Readonly<{ title: React.ReactNode; subtitle: string; subtitleStyle?: StyleProp<TextStyle> }>) {
    const styles = stylesheet;
    return <View testID="desktop-route-header-title-stack" style={styles.titleStack}>
        {props.title}
        <Text style={[styles.subtitle, props.subtitleStyle]} numberOfLines={1}>{props.subtitle}</Text>
    </View>;
}

// Extended navigation options to support subtitle
interface ExtendedNavigationOptions extends Partial<NativeStackHeaderProps['options']> {
    headerSubtitle?: string;
    headerSubtitleStyle?: any;
}

/** The Back glyph's drawn size: the phone header's icon size (phone-system lab D1). */
const BACK_GLYPH_SIZE_PX = 24;
/** Beside quiet words the arrow is a mark of the line, not the bar's control. */
const BACK_QUIET_GLYPH_SIZE_PX = 14;

/**
 * How far the Back chevron's ink starts inside its 24 px glyph box (the default family's chevron is drawn
 * from x 8.25 of 24). A page puts Back's ink, not its box, on the line its title starts on (lab D1: ink on 18).
 */
export const BACK_GLYPH_INK_INSET_PX = 8;

/** Where a page draws Back on its own line, this puts the chevron's ink on that line's leading edge. */
export const BACK_INK_ON_EDGE_STYLE: ViewStyle = Object.freeze({ marginLeft: -BACK_GLYPH_INK_INSET_PX });

// Default back button component; also the explicit back of a route whose stack reports no `back`.
// The one Back of a phone: the Settings bar, a destination's own line and a Session's header all draw this
// (a bare chevron, with the parent's name where the bar names it). It paints no backing; a finger reaches
// 44 through the shared pressable's hit area, never a bigger drawn box.
export const DefaultBackButton: React.FC<{
    tintColor?: ColorValue;
    onPress: () => void;
    testID?: string;
    label?: string;
    /**
     * `title`: the words are the bar's only name and stand in its title's type. `quiet`: a small line above a page's
     * title. Absent: the parent's name beside a bar's own title.
     */
    labelRole?: 'title' | 'quiet';
    accessibilityLabel?: string;
    /** A neighbour flush after Back (an identity mark): Back's reach on that side stops at half the gap to it. */
    trailingReachPx?: number;
}> = ({ tintColor, onPress, testID, label, labelRole, accessibilityLabel, trailingReachPx }) => {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    // A Back drawn without a tint (a plugin's pushed detail publishing its way back to the band) takes the band's
    // own ink, so it reads in both themes rather than staying black on a dark band.
    const ink = tintColor ?? theme.colors.chrome.header.foreground;
    const bounded = trailingReachPx !== undefined;
    if (label && labelRole === 'quiet') return (
        <HappierPressable onPress={onPress} accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? t('common.back')} testID={testID} style={styles.backButtonTarget}>
            {({ hovered }) => {
                const quietInk = hovered ? theme.colors.text.primary : theme.colors.text.secondary;
                return <>
                    <Icon name={Platform.OS === 'ios' ? 'caret-left' : 'arrow-left'} size={BACK_QUIET_GLYPH_SIZE_PX} color={quietInk} />
                    <Text numberOfLines={1} style={[Typography.variant('body', 'medium'), styles.backButtonQuietLabel, { color: quietInk }]}>{label}</Text>
                </>;
            }}
        </HappierPressable>
    );
    return (
        <HappierPressable onPress={onPress} accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? t('common.back')} testID={testID}
            style={bounded ? [styles.backButtonTarget, styles.backButtonTargetBoundedTrailing] : styles.backButtonTarget}
            {...(bounded ? { hitReach: { right: trailingReachPx } } : {})}>
            <Icon
                name={Platform.OS === 'ios' ? 'caret-left' : 'arrow-left'}
                size={BACK_GLYPH_SIZE_PX}
                color={typeof ink === 'string' ? ink : theme.colors.chrome.header.foreground}
            />
            {label ? <Text numberOfLines={1} style={[Typography.variant(labelRole === 'title' ? 'heading' : 'reading'), styles.backButtonLabel, labelRole === 'title' ? styles.backButtonTitleLabel : null, { color: ink }]}>{label}</Text> : null}
        </HappierPressable>
    );
};

// Component wrapper for navigation header
export function NavigationHeaderTitle(props: Readonly<{ title: string; tintColor?: ColorValue; style?: NativeStackHeaderProps['options']['headerTitleStyle'] }>) {
    return <Text numberOfLines={1} ellipsizeMode="tail" style={[
        { textAlign: Platform.OS === 'ios' ? 'center' : 'left', color: props.tintColor || '#000', flexShrink: 1, minWidth: 0 },
        Typography.variant('heading'), props.style,
    ]}>{props.title}</Text>;
}

const NavigationHeaderComponent: React.FC<NativeStackHeaderProps> = React.memo((props) => {
    const { options, route, back, navigation } = props;
    return (
        <StackOptionsHeader
            options={options}
            routeName={route.name}
            canGoBack={!!back}
            onBack={() => navigation.goBack()}
        />
    );
});

/**
 * The bar a stack route declares through its options (title, leading Back or Cancel, trailing actions).
 * The navigator draws it through `createHeader`; a host that drops navigator headers (Expo Router's web
 * route drawer) draws the same bar from the same options, so the route's chrome has one owner.
 */
export const StackOptionsHeader = React.memo(function StackOptionsHeader(props: Readonly<{
    options: NativeStackHeaderProps['options'];
    routeName: string;
    canGoBack: boolean;
    onBack: () => void;
    /** A contained host (a route card) spans its bar across the card instead of the window's content column. */
    contentStyle?: StyleProp<ViewStyle>;
}>) {
    const { options, routeName, onBack } = props;
    const back = props.canGoBack;
    const extendedOptions = options as ExtendedNavigationOptions;
    const transparent = typeof options.headerTransparent === 'boolean'
        ? options.headerTransparent
        : options.headerTransparent && Platform.select(options.headerTransparent);

    // Extract title - handle both string and function types
    let title: React.ReactNode | null = null;
    if (typeof options.headerTitle === 'string') {
        // An empty name is a bar whose page names itself: it has no title, so it keeps no room for one.
        title = options.headerTitle
            ? <NavigationHeaderTitle title={options.headerTitle} tintColor={options.headerTintColor} style={options.headerTitleStyle} />
            : null;
    } else if (typeof options.headerTitle === 'function') {
        title = options.headerTitle({ children: routeName, tintColor: options.headerTintColor });
    } else if (typeof options.title === 'string') {
        title = <NavigationHeaderTitle title={options.title} tintColor={options.headerTintColor} style={options.headerTitleStyle} />;
    }

    // Determine header left content
    let headerLeftContent: (() => React.ReactNode) | undefined | null = null;
    if (options.headerLeft) {
        // Use custom headerLeft if provided
        headerLeftContent = () => options.headerLeft!({ canGoBack: !!back, tintColor: options.headerTintColor });
    } else if (back && options.headerBackVisible !== false) {
        // Show default back button if can go back and not explicitly hidden
        headerLeftContent = () => (
            <DefaultBackButton
                tintColor={options.headerTintColor}
                onPress={onBack}
            />
        );
    }

    return (
        <Header
            title={title}
            subtitle={extendedOptions.headerSubtitle}
            headerLeft={headerLeftContent}
            headerRight={options.headerRight ?
                () => options.headerRight!({ canGoBack: !!back, tintColor: options.headerTintColor }) :
                undefined
            }
            headerStyle={options.headerStyle}
            headerContentStyle={props.contentStyle}
            headerTitleStyle={options.headerTitleStyle}
            headerSubtitleStyle={extendedOptions.headerSubtitleStyle}
            headerShadowVisible={options.headerShadowVisible}
            headerTransparent={transparent}
        />
    );
});

/**
 * The one rule for stack headers inside the desktop app shell (R1): a page there draws no stack
 * header. It renders its own page header, and the way back is the rail, the column and the title
 * strip's history arrows. Outside the shell (phones) the header and its back button stay. Modals keep
 * theirs everywhere.
 */
const AppStackHeader = React.memo(function AppStackHeader(props: NativeStackHeaderProps) {
    const shell = useAppShellColumn();
    // Presentations that sit over the app rather than in it keep their own bar, shell or not.
    const hidden = shell.present && !isModalRoutePresentation(props.options as { presentation?: string });
    return hidden ? <ShellPageHeaderActions {...props} /> : <NavigationHeaderComponent {...props} />;
});

/**
 * The trailing actions a route put in its stack header, where that header is not drawn: handed to the page's
 * own header (`PageHeader` claims them), or, on a page without one, kept in a slim actions-only bar
 * so nothing a route offers is lost.
 */
const ShellPageHeaderActions = React.memo(function ShellPageHeaderActions(props: NativeStackHeaderProps) {
    const { headerRight, headerTintColor } = props.options;
    const canGoBack = Boolean(props.back);
    // Only the trailing actions are lent. `headerLeft` is the undrawn header's way back; in the shell the page
    // header's Back, the rail and the history arrows are that way, so lending it would add a second Back.
    const render = React.useMemo(() => {
        if (!headerRight) return null;
        return () => headerRight({ tintColor: headerTintColor, canGoBack }) ?? null;
    }, [canGoBack, headerRight, headerTintColor]);
    return <PageHeaderActionsHost scopeKey={props.route.key} render={render} />;
});

/** Both stack and retained destinations lend actions through the same page-header owner. */
export function PageHeaderActionsHost(props: Readonly<{ scopeKey: string; render: (() => React.ReactNode) | null }>) {
    const styles = stylesheet;
    const { render } = props;
    useStackHeaderActionsPublisher(props.scopeKey, render);
    const claimed = useStackHeaderActionsClaimed(props.scopeKey);
    if (!render || claimed) return null;
    return <View testID="app-stack-header-actions" style={styles.shellActionsBar}>{render()}</View>;
}

// Export a render function for React Navigation
export const createHeader = (props: NativeStackHeaderProps) => {
    if (props.options.headerShown === false) {
        return null;
    }
    return <AppStackHeader {...props} />;
};

const HEADER_CONTENT_PADDING_PX = Platform.select({ ios: 8, default: 16 });

const stylesheet = StyleSheet.create((theme, runtime) => ({
    // The actions of a page with no page header, above it at the trailing edge, in no header chrome.
    shellActionsBar: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: theme.space.s8,
        paddingHorizontal: theme.space.s16,
        paddingTop: theme.space.s8,
    },
    container: {
        position: 'relative',
        zIndex: 100,
    },
    containerTransparent: {
        backgroundColor: 'transparent',
    },
    containerNormal: {
        backgroundColor: theme.colors.chrome.header.background,
    },
    contentWrapper: {
        width: '100%',
        alignItems: 'center',
        position: 'relative',
        zIndex: 1,
    },
    content: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: HEADER_CONTENT_PADDING_PX,
        width: '100%',
    },
    // In a narrow bar the title gives up its room first, down to a readable part of it. A control as wide as its words
    // can't: narrowed, it ran out of its box and under the Side Chat launcher. Only then do Back's parent name and a
    // long control shorten (phone 390: "← PRs & Issues  f.  [machine chip]").
    leftContainer: {
        flexGrow: 0,
        flexShrink: 1,
        // Back's arrow stays whole.
        minWidth: BACK_GLYPH_SIZE_PX,
        // A row, so Back itself shortens with the bar rather than overflowing a narrowed column.
        flexDirection: 'row',
        alignItems: 'center',
    },
    centerContainer: {
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 'auto',
        minWidth: 0,
        alignSelf: 'stretch',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: Platform.OS === 'ios' ? 'center' : 'flex-start',
        paddingLeft: theme.space.s12,
        paddingRight: theme.space.s12,
    },
    centerContainerNamed: {
        flexShrink: 1000,
        minWidth: '30%',
    },
    // With nothing before it (a deep link with no Back), a leading-aligned title starts on the page's own
    // text edge, the line its purpose and sections start on, not a back button's width in.
    centerContainerAtPageEdge: Platform.OS === 'ios' ? {} : {
        paddingLeft: HAPPIER_PAGE_METRICS.pageTextInsetPx - HEADER_CONTENT_PADDING_PX,
    },
    // The page title is the page's identity; its trailing controls are secondary. They take what they
    // need up to three fifths of the bar (a page's one filled action, its overflow and a glyph chip
    // side by side) and shrink their own text beyond that, so a long control (a machine name) never
    // squeezes the title down to its first letters.
    rightContainer: {
        flexGrow: 0,
        flexShrink: 1,
        minWidth: 0,
        maxWidth: '60%',
        alignItems: 'flex-end',
    },
    // A bar whose page draws its own large title (a Project on a phone) has no title to protect: its controls
    // (a Machine chip, ⋯) take the room Back leaves and shrink their own text past it.
    rightContainerUntitled: {
        maxWidth: '100%',
    },
    title: {
        ...Typography.variant('heading'),
        textAlign: 'center',
        color: theme.colors.chrome.header.foreground,
    },
    // A name with its qualifier under it (a Project and its repository): one stack, the name above.
    titleStack: {
        flexShrink: 1,
        minWidth: 0,
        alignItems: Platform.OS === 'ios' ? 'center' : 'flex-start',
    },
    subtitle: {
        ...HEADER_BAND_SUBTITLE_TEXT,
        textAlign: Platform.OS === 'ios' ? 'center' : 'left',
        color: theme.colors.text.secondary,
    },
    shadow: {
        ...shadowLevelStyle(theme.colors.shadowLevels[3]),
    },
    backButton: {
        color: theme.colors.chrome.header.foreground,
    },
    // A finger-sized target whose glyph still starts on the bar's edge: the padding is taken back in margin.
    backButtonTarget: {
        flexDirection: 'row',
        alignItems: 'center',
        // Its parent's name shortens with the bar; the chevron keeps its size.
        flexShrink: 1,
        minWidth: 0,
        padding: theme.space.s8,
        margin: -theme.space.s8,
    },
    // The trailing side draws to the glyph and reaches only as far as the caller allows.
    backButtonTargetBoundedTrailing: {
        paddingRight: 0,
        marginRight: 0,
    },
    backButtonLabel: {
        marginLeft: theme.space.s4,
        flexShrink: 1,
    },
    // Where a bar's title would start: Back's box and the title's own distance from it.
    backButtonTitleLabel: {
        marginLeft: theme.space.s12,
    },
    backButtonQuietLabel: {
        marginLeft: theme.space.s6,
        flexShrink: 1,
    },
}));
