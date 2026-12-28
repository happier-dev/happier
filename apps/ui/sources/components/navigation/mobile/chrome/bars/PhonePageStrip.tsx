import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { t } from '@/text';

import type { CockpitTabBarTabDefinition } from './CockpitTabBar';

/**
 * A cockpit phone's top page strip (plan T U1): the shared sideways-scrolling page-tab bar that
 * brings the selected page into view. Session and Project draw their pinned pages here, with tools and
 * the single More left in the bottom bar. Selection and placement belong to the caller's owners.
 */
export function PhonePageStripView(props: Readonly<{
    tabs: readonly CockpitTabBarTabDefinition<string>[];
    activeId: string;
    onSelect: (id: string) => void;
    testID?: string;
}>) {
    const { theme } = useUnistyles();
    const testID = props.testID ?? 'session-phone-page-strip';
    const glyphColor = theme.colors.text.secondary;
    const tabs = React.useMemo(
        () => props.tabs.map(tab => ({
            id: tab.id,
            label: tab.label,
            disabled: tab.disabled,
            ...(tab.unavailableReason ? { unavailableReason: tab.unavailableReason } : {}),
            icon: typeof tab.icon === 'string'
                ? <Icon name={tab.icon} size={ICON_SIZE.sm} color={glyphColor} />
                : tab.icon.render({ active: tab.id === props.activeId, size: ICON_SIZE.sm, tintColor: glyphColor }),
        })),
        [glyphColor, props.activeId, props.tabs],
    );
    const stripStyle = React.useMemo(
        () => [styles.strip, { borderBottomColor: theme.colors.border.subtle }],
        [theme.colors.border.subtle],
    );
    // A tool selected from the bottom bar leaves no page selected in the strip.
    const active = props.tabs.some(tab => tab.id === props.activeId) ? props.activeId : null;
    return <View style={[stripStyle, styles.content]} testID={testID}>
        <SegmentedTabBar
            presentation="plain"
            iconPlacement="leading"
            segmentSizing="content"
            overflow="scroll"
            tabs={tabs}
            activeTabId={active}
            onSelectTab={props.onSelect}
            accessibilityLabel={t('navigationPlacement.pageTabsTitle')}
            testIDPrefix={testID}
        />
    </View>;
}

const styles = StyleSheet.create(theme => ({
    strip: { flexGrow: 0, borderBottomWidth: StyleSheet.hairlineWidth },
    content: { paddingHorizontal: theme.space.s12, paddingBottom: theme.space.s4 },
}));
