import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS, HAPPIER_SEARCH_FIELD_METRICS, HappierColumnEdgeContext } from '@happier-dev/plugin-ui/presentation';

import { useClaimedStackHeaderActions } from '@/components/navigation/stackHeaderActions';
import type { IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useNavigationTitleChromeShowsTitle } from '@/components/ui/layout/navigationTitleChrome';
import { DetailsPaneSlotHost, useDetailsPaneSlotBinding } from '@/components/appShell/panes/details/DetailsPaneSlot';
import { useDetailsPaneAvailable } from '@/components/appShell/panes/details/detailsPaneAvailability';
import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { PluginMark } from '@/components/settings/plugins/PluginMark';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { PagePinnedBarGutterContext } from '@/components/ui/layout/PagePinnedBar';

import { PluginSurfaceFallback } from '@/components/sessions/panes/PluginSurfaceFallback';

import { PluginSurfacePageHeaderContext, type PluginSurfacePageIdentity } from './pluginSurfaceInteractionAvailability';
import { pluginCanvasPageFrameStyle, pluginPageContentFrameStyle } from './pluginPageColumn';

export { pluginCanvasPageFrameStyle, pluginPageContentFrameStyle } from './pluginPageColumn';

/**
 * A plugin page's column: an App page, and a Details tab beside the Session, pad its body by the column gutter and
 * publish it as the column's edge. A plain block the plugin composes (a toolbar, a banner, a facts strip, a card)
 * stands on it, and the self-insetting anatomy (sheets, section titles, the page header, states, a Collection's text)
 * subtracts it, so sheets stay on the sheet edge and text on the content inset. A pinned bar still spans the whole
 * column. A canvas page has no column: its edge is the pane's own.
 */
export function PluginPageColumnEdges(props: Readonly<{ canvas?: boolean; children: React.ReactNode }>): React.ReactElement {
    const gutter = (props.canvas ? pluginCanvasPageFrameStyle : pluginPageContentFrameStyle).paddingHorizontal;
    return (
        <HappierColumnEdgeContext.Provider value={gutter}>
            <PagePinnedBarGutterContext.Provider value={gutter}>
                {props.children}
            </PagePinnedBarGutterContext.Provider>
        </HappierColumnEdgeContext.Provider>
    );
}

/** Reserve the App page toolbar while its declaration and title are still loading. */
export function PluginAppPageLoadingFrame(props: Readonly<{ testID: string; entryDismissHref?: string | null }>): React.ReactElement {
    const slot = useDetailsPaneSlotBinding();
    const beside = useDetailsPaneAvailable();
    const { entryDismissHref, testID } = props;
    const entryDetail = entryDismissHref != null;
    const headerValue = React.useMemo<PluginSurfacePageIdentity>(() => ({
        header: <PluginPageIdentityToolbarRow testID={`${testID}-toolbar`} entryDetail={entryDetail} />,
        loadingFrame: entryDetail ? 'collection-detail' : 'collection',
        entryDismissHref,
    }), [entryDetail, entryDismissHref, testID]);
    const frame = <View style={pluginPageContentFrameStyle}>
        <PluginSurfacePageHeaderContext.Provider value={headerValue}>
            <PluginSurfaceFallback testID={props.testID} state="loading" />
        </PluginSurfacePageHeaderContext.Provider>
    </View>;
    // The chunk and workspace-hydration fallbacks run before the page has installed its slot.
    return entryDetail && beside && slot === null ? <DetailsPaneSlotHost>{frame}</DetailsPaneSlotHost> : frame;
}

/**
 * A plugin page route's identity (its title and the package's mark, with the route's own controls such
 * as Run on) for the moment its surface has loaded nothing: a live page draws its own header, a page
 * that never loaded keeps this one above its cold state (`PluginSurfaceInteractionBoundary`).
 */
export function PluginPageIdentityHeaderProvider(props: Readonly<{
    pluginId: string;
    title: string;
    /** The glyph the page's rail entry and tab show; its mark when the plugin has no artwork. */
    icon?: IconName;
    description?: string;
    /** The header the loaded page draws (`PluginAppPage.headerStyle`); the identity is said the same way. */
    headerStyle?: 'toolbar';
    /**
     * The navigation leaves the page's name to its large title (a phone's toolbar page, `PluginPageContent`): the
     * identity is that large title, where the loaded Collection draws it.
     */
    largeTitle?: boolean;
    entryDismissHref?: string | null;
    /**
     * `host`: the page is a tab of a host page whose own header already names it (a Machine page), so a page that
     * has not loaded draws no second identity above its state. Default `page`.
     */
    identityOwner?: 'page' | 'host';
    children: React.ReactNode;
}>): React.ReactElement {
    const app = useAppShellPluginUiProjection(value => ({
        machineId: value.machineId,
        serverId: value.serverId,
        installedPackage: value.pluginUiProjection?.installedPackagesById[props.pluginId] ?? null,
    }));
    // Where navigation chrome already shows the title (a phone) the page header is the one identity, as for every page.
    const chromeShowsTitle = useNavigationTitleChromeShowsTitle();
    const installedPackage = app.installedPackage;
    const identity = React.useMemo<PluginSurfacePageIdentity | null>(() => {
        if (props.identityOwner === 'host') return null;
        const entryLoading = props.entryDismissHref != null ? {
            loadingFrame: 'collection-detail' as const,
            entryDismissHref: props.entryDismissHref,
            loadingHeader: <PluginPageIdentityToolbarRow testID={`plugin-page-identity-toolbar:${props.pluginId}`} title={props.title} entryDetail />,
        } : {};
        if (props.largeTitle === true) {
            return {
                header: <PageHeader testID={`plugin-page-identity-large-title:${props.pluginId}`} title={props.title} alwaysShowTitle />,
                loadingFrame: 'collection',
                ...entryLoading,
            };
        }
        if (props.headerStyle === 'toolbar' && !chromeShowsTitle) {
            return { header: <PluginPageIdentityToolbarRow testID={`plugin-page-identity-toolbar:${props.pluginId}`} title={props.title} />,
                loadingFrame: 'collection', ...entryLoading };
        }
        return {
            header: (
                <PageHeader
                    testID={`plugin-page-identity-header:${props.pluginId}`}
                    title={props.title}
                    description={props.description}
                    // The route's Run on chip arrives with the plugin, after this header: the title line already
                    // holds its height, so the loaded header carries the same title in the same place.
                    leading={<PluginMark title={props.title} pluginId={props.pluginId} size="page" pageIcon={props.icon}
                        installedPackage={installedPackage} machineId={app.machineId} serverId={app.serverId} />}
                />
            ),
            loadingFrame: 'column',
            ...entryLoading,
        };
    }, [app.machineId, app.serverId, chromeShowsTitle, installedPackage, props.description, props.headerStyle, props.icon, props.identityOwner, props.entryDismissHref, props.largeTitle, props.pluginId, props.title]);
    return <PluginSurfacePageHeaderContext.Provider value={identity}>{props.children}</PluginSurfacePageHeaderContext.Provider>;
}

/**
 * A page that draws a Collection toolbar as its own header leads that row with its name, and the route's controls
 * (Run on) trail it. Its identity is that row, in that place, while the page loads, so the title keeps its size and
 * position when the surface arrives, and its loading frame is the Collection's own (the full content area, not the
 * page column).
 */
function PluginPageIdentityToolbarRow(props: Readonly<{ testID: string; title?: string; entryDetail?: boolean }>): React.ReactElement {
    // The toolbar owns the route's header slot even while the catalog has neither a title nor controls.
    const routeActions = useClaimedStackHeaderActions();
    return (
        <View testID={props.testID} style={[stylesheet.toolbar, props.entryDetail && stylesheet.entryToolbar]}>
            {props.title === undefined ? null : (
                <Text variant="heading" accessibilityRole="header" numberOfLines={1} style={stylesheet.title}>{props.title}</Text>
            )}
            {routeActions}
        </View>
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    toolbar: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.space.s8,
        minHeight: HAPPIER_SEARCH_FIELD_METRICS.heightPx,
        // The same top space the loaded Collection page opens with (plugin-ui `Collection`), so the title stays put.
        marginTop: HAPPIER_PAGE_METRICS.pageHeaderUnderChromePaddingTopPx,
    },
    entryToolbar: { marginTop: 0 },
    title: {
        flexShrink: 1,
        minWidth: 0,
        color: theme.colors.text.primary,
    },
}));
