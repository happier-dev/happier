import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';
import type { Href } from 'expo-router';

import { useDestinationFocus, useDestinationInstanceKey } from '@/components/appShell/workspace/destinationInstanceContext';
import { useOptionalWorkspaceNavigation } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { BACK_GLYPH_INK_INSET_PX, DefaultBackButton } from '@/components/navigation/Header';
import { usePathname, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { resolveAppDestinationRoot } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { useCompactAppDestinations, useIsAppDestinationRootPath, usePhoneLauncherDestinationPinned } from '@/components/appShell/destinations/useCompactAppDestinations';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import { useDeviceType } from '@/utils/platform/responsive';
import type { NavigationBackControl } from './NavigationBackChrome';
import { useChromeSafeAreaInsets } from './useChromeSafeAreaInsets';

const styles = StyleSheet.create(() => ({
    // The small arrow stands on the title's edge itself; it has no wide glyph box to pull back.
    quiet: { marginLeft: 0 },
    // Long words shorten with the line they stand on.
    words: { flexShrink: 1, minWidth: 0 },
}));

function PageBackControl(props: Readonly<{ style: React.ComponentProps<NavigationBackControl>['style']; testID: string; words: string | undefined; onBackRef: React.RefObject<() => void> }>) {
    const { theme } = useUnistyles();
    // A retained destination that is not in front must not draw (or publish) a Back of its own.
    const focused = useDestinationFocus();
    const phone = useDeviceType() === 'phone';
    return focused ? (
        <View style={[props.style, props.words ? styles.words : null, props.words && !phone ? styles.quiet : null]}>
            <DefaultBackButton testID={props.testID} tintColor={theme.colors.text.primary} onPress={() => props.onBackRef.current()}
                {...(props.words ? { label: props.words, labelRole: phone ? 'title' : 'quiet', accessibilityLabel: props.words } : {})} />
        </View>
    ) : null;
}

/**
 * The Back a hosted page hands to `NavigationBackChromeProvider`. A web workspace body has no native
 * header, so the page header draws this on the title line (and the phone's retained bar takes it when
 * it shows the title). The control keeps its identity across renders; `onBack` is read when pressed.
 * `words` name the place the press leads to, seen and spoken; without them Back is the bare arrow.
 */
export function usePageBackControl(testID: string, onBack: () => void, words?: string): NavigationBackControl {
    const onBackRef = React.useRef(onBack);
    onBackRef.current = onBack;
    return React.useMemo(() => Object.assign(
        ({ style }: React.ComponentProps<NavigationBackControl>) => <PageBackControl style={style} testID={testID} words={words} onBackRef={onBackRef} />,
        words ? { words } : {},
    ), [testID, words]);
}

/**
 * The Back of a phone page that hides the native header: its page head is the way out, and a direct load with
 * no history goes to `fallbackHref` (Home unless the page names the thing it belongs to). Only a pinned
 * destination relies on the bar alone, unless it was pushed over a
 * retained destination, such as Settings over the Session Wizard.
 * Null on wider hosts, which keep whatever Back they inherit.
 */
export function usePhoneDestinationBack(testID: string, fallbackHref: Href = '/'): NavigationBackControl | null {
    return usePhoneDestinationBackActions(testID, fallbackHref)?.control ?? null;
}

export function usePhoneDestinationBackActions(testID: string, fallbackHref: Href = '/') {
    const router = useRouter();
    const phone = useDeviceType() === 'phone';
    const hosted = useDestinationInstanceKey() !== null;
    const pathname = usePathname();
    const catalog = useCompactAppDestinations();
    const mainScreen = phone && pathname ? resolveAppDestinationRoot(catalog, pathname) : null;
    const pinned = usePhoneLauncherDestinationPinned(mainScreen);
    const canReturnToRetained = useOptionalWorkspaceNavigation(workspace =>
        Boolean(workspace && mainScreen && router.canReturnToRetained?.()));
    const onBack = () => {
        if (canReturnToRetained) router.returnToRetained?.();
        else safeRouterBack({ router, fallbackHref });
    };
    const control = usePageBackControl(testID, onBack);
    // Wider hosted pages inherit their header, but their body actions still use the tab's router.
    if (!phone) return hosted ? { control: null, onBack } : null;
    return !pinned || canReturnToRetained ? { control, onBack } : null;
}

/**
 * The Back of a page that heads with the main-screen head: that head carries its own on a main screen
 * (`PhoneMainTabLine`), so this one is only for a page pushed under it.
 */
export function usePhonePushedPageBack(testID: string, fallbackHref?: Href): NavigationBackControl | null {
    const mainScreen = useIsAppDestinationRootPath(usePathname());
    const back = usePhoneDestinationBack(testID, fallbackHref);
    return mainScreen ? null : back;
}

const backLineStyles = StyleSheet.create(() => ({
    // The same line a pushed page's bar gives its Back: the chevron's ink on the page's text edge, its target past it.
    line: {
        flexDirection: 'row',
        alignItems: 'center',
        height: HAPPIER_PAGE_METRICS.paneHeaderUnderNativeChromeHeightPx,
        paddingLeft: HAPPIER_PAGE_METRICS.pageTextInsetPx - BACK_GLYPH_INK_INSET_PX,
    },
}));

/** A phone destination's Back on its own line, above a page that has no page header to carry it. */
export function PhoneDestinationBackLine(props: Readonly<{ control: NavigationBackControl | null }>) {
    const Control = props.control;
    return Control ? <Control style={backLineStyles.line} /> : null;
}

/**
 * The head line of a whole phone page with no native bar above it (Discussions, Boards): it stands under the
 * status bar, in every state the page shows (its list, or a whole-page state in the list's place). A page it pushes
 * carries its Back there. A main screen's Back is its head's (`PhoneMainTabLine`), so it keeps no empty line (owner 11-11:
 * the title sits right under the status bar); only the safe area stays. `page` false (a column beside a page) draws nothing.
 */
export function PhonePageBackLine(props: Readonly<{ control: NavigationBackControl | null; page?: boolean }>) {
    const topInset = useChromeSafeAreaInsets().top;
    const phone = useDeviceType() === 'phone';
    if (!props.control && !(props.page && phone)) return null;
    return (
        <View style={{ paddingTop: topInset }}>
            {props.control ? <PhoneDestinationBackLine control={props.control} /> : null}
        </View>
    );
}
