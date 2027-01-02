import * as React from 'react';
import { Platform, useWindowDimensions, View } from 'react-native';
import { HappierBreadcrumb, HappierPressable, type HappierDetailPlaceItem } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet } from 'react-native-unistyles';

import { usePluginPageBackStep } from '@/components/plugins/shared/PluginPageBackStep';
import { PluginPageNavigationContext } from '@/components/plugins/pages/pluginPageNavigationContext';
import { DefaultBackButton } from '@/components/navigation/Header';
import { PageHeadFoldedChrome } from '@/components/navigation/mobile/chrome/PageBarFoldedChrome';
import { useNavigationTitleChromePublisher, useNavigationTitleChromeShowsTitle } from '@/components/ui/layout/navigationTitleChrome';
import { Text } from '@/components/ui/text/Text';
import { useSideChatLauncherReservePx } from '@/components/sessions/sideChat/sideChatLauncherReserve';
import { Typography } from '@/constants/Typography';

/** A phone's own bar gives its left item the width it asks for: this stays for the item's buttons, 44 each for its pin and "…", and the edges. */
const NATIVE_BAR_REST_PX = 2 * 44 + 2 * 16;

/**
 * The way back and what the open item stands inside, on one line: "← Tasks / New checkout", deeper "← New checkout /
 * Build" (the two nearest). The nearest reads strongest, and only names give way to a narrow bar.
 */
export function DetailPlaceBack(props: Readonly<{ press: () => void; label: string | undefined; place: readonly HappierDetailPlaceItem[]; namesPage?: boolean }>) {
    const windowWidth = useWindowDimensions().width;
    const launcherPx = useSideChatLauncherReservePx();
    if (props.place.length === 0) return <DefaultBackButton onPress={props.press} label={props.label} {...(props.namesPage ? { labelRole: 'title' as const } : {})} />;
    const separator = <Text style={[Typography.variant('reading'), styles.quiet]}>/</Text>;
    return (
        <View style={[styles.line, Platform.OS === 'web' ? null : { maxWidth: windowWidth - launcherPx - NATIVE_BAR_REST_PX }]}>
            {/* The arrow keeps its room: only names give way. */}
            <View style={styles.back}><DefaultBackButton onPress={props.press} accessibilityLabel={props.label} /></View>
            <HappierBreadcrumb
                style={styles.path}
                linkStyle={styles.link}
                separator={separator}
                // The page's own short name stays whole; the item's name after it ends in "…".
                leading={props.place.length > 1 || !props.label ? undefined : <>
                    <HappierPressable accessibilityRole="link" accessibilityLabel={props.label} onPress={props.press} style={styles.link}>
                        <Text numberOfLines={1} style={[Typography.variant('reading'), styles.quiet]}>{props.label}</Text>
                    </HappierPressable>
                    {separator}
                </>}
                items={props.place.slice(-2)}
                renderLabel={item => <Text numberOfLines={1} style={[Typography.variant('reading'), item === props.place.at(-1) ? styles.nearest : styles.quiet]}>{item.label}</Text>}
            />
        </View>
    );
}

/**
 * What a plugin page hands the phone's bar: its title, and the way back out of a detail it pushed over itself.
 *
 * While a pushed detail holds the way back, the bar says only where Back goes. The detail's title stands right under
 * it, so the bar repeats neither the page behind it nor the plugin's own name. A header inside the detail that names
 * itself still does.
 */
export function usePluginPageBar(): Readonly<{
    publishBack?: (press: (() => void) | null, label?: string) => void;
    publishPlace?: (place: readonly HappierDetailPlaceItem[] | null) => void;
    publishTitle?: (title: string | undefined) => void;
}> {
    const showsTitle = useNavigationTitleChromeShowsTitle();
    const publisher = useNavigationTitleChromePublisher();
    const setBack = publisher?.setBack;
    const setTitle = publisher?.setTitle;
    const namesPage = publisher?.namesPage === true;
    // A page opened over another one leads the bar with its own Back, which returns there: it says the place too.
    const { publishPlace: publishPagePlace, publishTitle: publishPageTitle } = usePluginPageBackStep();
    return React.useMemo(() => {
        // A phone's own stack draws the bar and takes neither title nor Back from here: its page names the bar, and that
        // page's Back still says the place.
        const nameBar = setTitle ?? (showsTitle ? publishPageTitle : undefined);
        if (!showsTitle || setBack === undefined) return {
            ...(nameBar === undefined ? {} : { publishTitle: nameBar }),
            ...(setBack === undefined && publishPagePlace !== undefined ? { publishPlace: publishPagePlace } : {}),
        };
        let title: string | undefined;
        let back: Readonly<{ press: () => void; label?: string }> | null = null;
        let place: readonly HappierDetailPlaceItem[] = [];
        const drawTitle = () => setTitle?.(title === undefined && back !== null ? null : title);
        const drawBack = () => setBack(back === null ? null
            : <DetailPlaceBack press={back.press} label={back.label} place={place} namesPage={namesPage} />);
        return {
            publishBack: (press, label) => {
                back = press === null ? null : { press, label };
                // The page behind the detail named the bar: that name returns with the page.
                drawBack();
                setTitle?.(back === null ? title : null);
            },
            publishPlace: (next) => {
                place = next ?? [];
                if (back !== null) drawBack();
                publishPagePlace?.(next);
            },
            publishTitle: (next: string | undefined) => {
                title = next;
                drawTitle();
            },
        };
    }, [namesPage, publishPagePlace, publishPageTitle, setBack, setTitle, showsTitle]);
}

/** The way between the page's own pages (ⓘ), then the item's `⋯`, which stays last. */
const renderCoveringPageMenu = (menu: React.ReactNode) => <><PageHeadFoldedChrome />{menu}</>;

/**
 * An item opened over a phone's page draws its buttons in the one line above it (`PhoneDetailsBand`). Where its `⋯`
 * stands there, so does what the bar at the phone's foot would hold; a page that keeps its actions at its foot has it
 * there (`PagePinnedBar`).
 */
export function usePluginCoveringPageMenu(): ((menu: React.ReactNode) => React.ReactNode) | undefined {
    const bandTakesButtons = useNavigationTitleChromePublisher()?.setTrailing !== undefined;
    const publishesPages = React.useContext(PluginPageNavigationContext) !== null;
    return bandTakesButtons && publishesPages ? renderCoveringPageMenu : undefined;
}

const styles = StyleSheet.create((theme) => ({
    line: { flexDirection: 'row', alignItems: 'center', flexShrink: 1, minWidth: 0 },
    back: { flexShrink: 0 },
    path: { flexShrink: 1, gap: theme.space.s6, marginLeft: theme.space.s8 },
    link: { minHeight: 44, justifyContent: 'center' },
    quiet: { color: theme.colors.text.secondary },
    nearest: { color: theme.colors.chrome.header.foreground },
}));
