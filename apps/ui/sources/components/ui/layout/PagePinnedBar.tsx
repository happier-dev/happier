import * as React from 'react';
import { View, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useHappierMaterialColorResolver } from '@happier-dev/plugin-ui/presentation';

import { FloatingChromeClearedFrame } from './FloatingChromeClearedFrame';
import { useAppShellBottomInset, useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { FloatingChromeClearanceReservedContext, useFloatingChromeClearanceReservation } from '@/components/ui/layout/useFloatingChromeClearance';
import { PageBarFoldedChrome, useClaimPhoneBottomForPageBar, usePageBarOnScreen } from '@/components/navigation/mobile/chrome/PageBarFoldedChrome';
import { resolveTabBarMetrics } from '@/components/ui/navigation/tabBarMetrics';
import { useDestinationPathname } from '@/components/appShell/workspace/DestinationInstanceHost';
import { usePageOwnedNewSessionPath } from '@/components/sessions/new/navigation/pageOwnedNewSessionPath';
import { useBottomFooterReport } from '@/modal/components/card/bottomFooterExtent';
import { VisibleModalIdContext } from '@/modal/context/ModalContentIdContext';
import { useSetting } from '@/sync/domains/state/storage';
import { useDeviceType } from '@/utils/platform/responsive';

/**
 * The page gutter a pinned bar stands in (a plugin page's frame pads its content by it): the bar spans it, so it
 * meets the window edges like a core page's bar, and its contents keep the bar's own inset.
 */
export const PagePinnedBarGutterContext = React.createContext(0);

/** Whether this page's own message field is open over it: until it closes, the field is the page's one place to act. */
export function usePageFieldOpen(): boolean {
    return usePageOwnedNewSessionPath() === useDestinationPathname();
}

/**
 * A page's pinned action bar: a sibling below the page's scroll, never scrolled off, on the page's
 * material under a hairline. It owns how that bar clears the bottom of the screen, so no page does the
 * arithmetic itself:
 * - the phone's floating tab bar overlays the page, so the bar reserves its measured height (the same
 *   reservation `ItemList` makes for its last rows), unless the bar is inside a modal that covers it;
 * - with no such chrome the bar clears the system safe area instead.
 * Consumers pass the bar's contents, and `style` for a horizontal inset their surface calls for.
 * On a phone it is the one bottom chrome while on screen: the shell's bar folds, and a detail page's way
 * between its pages comes along as one More beside the contents.
 * A notice stands above it, never over its actions: the bar reports how far it reaches up.
 */
type PagePinnedBarProps = Readonly<Pick<ViewProps, 'testID' | 'children'> & {
    style?: StyleProp<ViewStyle>;
    /** `none`: what stands on the page above the bar already ends itself (a card), so the bar draws no hairline and no ground of its own. */
    edge?: 'hairline' | 'none';
    /** A pane's bar keeps its own appearance and lives alongside the shell's navigation. */
    appearance?: 'page' | 'embedded';
}>;

export function PagePinnedBar({ appearance, edge, ...props }: PagePinnedBarProps) {
    if (appearance === 'embedded') {
        return <EmbeddedPinnedBar {...props} />;
    }
    return <PageNavigationPinnedBar {...props} edge={edge} />;
}

/** Behind a dialog nobody can use the page's bar, so it doesn't lift a notice over what is being read there. */
function useReportPageBarReach(shown: boolean, belowPx: number) {
    const onScreen = usePageBarOnScreen(shown);
    const behindDialog = React.useContext(VisibleModalIdContext) !== null;
    const shellBottomInset = useAppShellBottomInset();
    return useBottomFooterReport(onScreen && !behindDialog ? belowPx + shellBottomInset : null);
}

function EmbeddedPinnedBar(props: Omit<PagePinnedBarProps, 'appearance' | 'edge'>) {
    // On a phone the pane is the whole page; on a wide window it can end anywhere.
    const phone = useDeviceType() === 'phone';
    const reportReach = useReportPageBarReach(phone, useFloatingChromeClearanceReservation().cover);
    return <FloatingChromeClearedFrame>
        <View {...props} onLayout={reportReach} />
    </FloatingChromeClearedFrame>;
}

function PageNavigationPinnedBar(props: Omit<PagePinnedBarProps, 'appearance'>) {
    const { theme } = useUnistyles();
    // The bar stands on the page's material: clear under glass, the page surface without it (never its own band).
    const materialColor = useHappierMaterialColorResolver();
    const insets = useChromeSafeAreaInsets();
    const { clearance, reserved, cover } = useFloatingChromeClearanceReservation();
    const covered = usePageFieldOpen();
    const claimsBottom = useClaimPhoneBottomForPageBar(true, covered);
    const hidden = claimsBottom && covered;
    // What the bar reserves itself is part of its own height.
    const reportReach = useReportPageBarReach(!hidden, cover - clearance);
    const gutter = React.useContext(PagePinnedBarGutterContext);
    // The folded tab's widest ink (its label, "Overview") starts on the page gutter, as the contents' own inset does:
    // the tab's padding is taken back from that gutter, so a label wider than its tab's floor never reaches the edge.
    const foldedTabPadding = resolveTabBarMetrics(useSetting('tabBarSize'), false).tabPaddingHorizontal;
    const paddingBottom = reserved
        ? theme.space.s12 + clearance
        : Math.max(theme.space.s12, insets.bottom);
    return (
        <View testID={props.testID} onLayout={reportReach} accessibilityElementsHidden={hidden || undefined}
            importantForAccessibility={hidden ? 'no-hide-descendants' : undefined}
            aria-hidden={hidden || undefined} style={[styles.bar, hidden ? { display: 'none' } : null, { paddingBottom, backgroundColor: props.edge === 'none' ? 'transparent' : materialColor(theme.colors.surface.base, 'transparent') },
            props.edge === 'none' ? styles.noEdge : null, gutter === 0 ? null : { marginHorizontal: -gutter }]}>
            <View style={styles.row}>
                {claimsBottom ? <PageBarFoldedChrome style={[styles.folded, { paddingLeft: theme.space.s16 - foldedTabPadding }]} /> : null}
                <View style={[styles.content, props.style]}>
                    <FloatingChromeClearanceReservedContext.Provider value={reserved}>
                        {props.children}
                    </FloatingChromeClearanceReservedContext.Provider>
                </View>
            </View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    bar: {
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.subtle,
    },
    noEdge: { borderTopWidth: 0 },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
    },
    // The folded More stands one gap from the contents, not that gap plus their own leading inset: it reaches into
    // that inset, so a phone's primary keeps its whole label beside it (360, owner 2026-11-11). Its leading inset is
    // set where it is drawn, from the tab's own padding.
    folded: {
        paddingTop: theme.space.s12,
        marginRight: -theme.space.s8,
    },
    // The bar's own insets sit with its contents, where a consumer's `style` can change them.
    content: {
        flex: 1,
        minWidth: 0,
        paddingTop: theme.space.s12,
        paddingHorizontal: theme.space.s16,
    },
}));
