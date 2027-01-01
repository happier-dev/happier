import * as React from 'react';
import { View } from 'react-native';
import type { PluginUiPresentationHost } from '@happier-dev/plugin-ui/advanced';
import { HappierColumnEdgeContext } from '@happier-dev/plugin-ui/presentation';

import { detailsPaneSubtitleSegments } from '@/components/appShell/panes/details/DetailsPaneSlot';
import { PaneHeader } from '@/components/appShell/panes/PaneHeader';
import { useClaimedStackHeaderActions, useLentHeaderMenuRows } from '@/components/navigation/stackHeaderActions';
import { HEADER_BAND_TITLE_TEXT } from '@/components/ui/layout/headerBand';
import { useNavigationTitleChromeShowsTitle } from '@/components/ui/layout/navigationTitleChrome';
import { useSurfaceStateCardSize } from '@/components/ui/surfaces/surfaceStateSize';

type PageChrome = NonNullable<PluginUiPresentationHost['pageChrome']>;
type PaneTabHeader = Parameters<NonNullable<PageChrome['renderPaneTabHeader']>>[0];

/**
 * The one title line of an item that fills a pane's tab. It takes the pane's own controls (its Close), so a pane with
 * one tab folds its strip; the strip's other rows go to the page's own `⋯` (`paneTabMenu`), never to a second one.
 */
const PluginPaneTabHeader = React.memo(function PluginPaneTabHeader(props: PaneTabHeader) {
    const paneControls = useClaimedStackHeaderActions({ scopeOnly: true, drawsMenuRows: true });
    // The line spans the pane, while the page under it stands on its column's edge.
    const columnEdgePx = React.useContext(HappierColumnEdgeContext);
    return (
        <View style={{ marginHorizontal: -columnEdgePx }}>
            <PaneHeader
                testID={props.testID === undefined ? 'plugin-pane-tab.header' : `${props.testID}:header`}
                size="large"
                titleTextStyle={HEADER_BAND_TITLE_TEXT}
                titleNumberOfLines={2}
                title={props.title}
                leading={props.leading}
                line={{
                    ...(props.subtitleLeading === undefined ? {} : { leading: props.subtitleLeading }),
                    ...(props.subtitleAttention === undefined ? {} : { attention: props.subtitleAttention }),
                    segments: detailsPaneSubtitleSegments(props.subtitle),
                }}
                actions={<>{props.actions}{paneControls}</>}
            />
        </View>
    );
});

const renderPaneTabHeader = (header: PaneTabHeader) => <PluginPaneTabHeader {...header} />;
const NO_PANE_TAB: Pick<PageChrome, 'renderPaneTabHeader' | 'paneTabMenu'> = Object.freeze({});

/**
 * What a plugin page is told when it fills a pane's Details tab beside other content. A phone's Details covers the
 * page instead: its bar has the way back, so nothing is told there.
 */
export function usePluginPaneTabChrome(fillsDetailsTab: boolean): Pick<PageChrome, 'renderPaneTabHeader' | 'paneTabMenu'> {
    const coversPage = useNavigationTitleChromeShowsTitle();
    const phone = useSurfaceStateCardSize() === 'phone';
    const rows = useLentHeaderMenuRows();
    const active = fillsDetailsTab && !coversPage && !phone;
    return React.useMemo(() => !active ? NO_PANE_TAB : {
        renderPaneTabHeader,
        ...(rows === null || rows.length === 0 ? {} : { paneTabMenu: {
            items: rows.map(row => ({ id: row.id, label: row.title, ...(row.disabled === true ? { disabled: true } : {}) })),
            onSelect: (id: string) => { rows.find(row => row.id === id)?.onSelect(); },
        } }),
    }, [active, rows]);
}
