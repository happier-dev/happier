import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { readHappierVisibleLayoutWidth } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { StyleSheet } from 'react-native-unistyles';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup, ItemGroupDefaultSurfaceProvider } from '@/components/ui/lists/ItemGroup';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import type { LocalSettings } from '@/sync/domains/settings/localSettings';
import { t } from '@/text';

/** One settings section drawn by the real section and rows in the given style, at a fixed width scaled to its tile. */
export const PageSectionSurfacePreview = React.memo(function PageSectionSurfacePreview(props: Readonly<{
    surface: LocalSettings['uiPageSectionSurface'];
}>) {
    const [scale, setScale] = React.useState<number | null>(null);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const width = readHappierVisibleLayoutWidth(event.nativeEvent.layout.width);
        if (width !== null) setScale((current) => (current === width / PREVIEW_WIDTH_PX ? current : width / PREVIEW_WIDTH_PX));
    }, []);
    return (
        <View
            style={styles.viewport}
            onLayout={onLayout}
            pointerEvents="none"
            aria-hidden
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
        >
            <View style={[styles.page, props.surface === 'flat' ? styles.pageFlat : null, scale === null ? styles.unmeasured : { transform: [{ scale }] }]}>
                <ItemGroupDefaultSurfaceProvider value={props.surface}>
                    <ItemGroup title={t('settingsAppearance.text')}>
                        <Item title={t('settingsAppearance.itemDensity')} subtitle={t('settingsAppearance.itemDensityDescription')} subtitleLines={1} mode="info" />
                        <Item title={t('settingsAppearance.contentWidth')} subtitle={t('settingsAppearance.contentWidthDescription')} subtitleLines={1} mode="info" />
                    </ItemGroup>
                </ItemGroupDefaultSurfaceProvider>
            </View>
        </View>
    );
});

/** The width the section is laid out at before it is scaled to the tile. */
const PREVIEW_WIDTH_PX = 360;

const styles = StyleSheet.create((theme) => ({
    viewport: {
        flex: 1,
        overflow: 'hidden',
        backgroundColor: theme.colors.background.canvas,
    },
    page: {
        width: PREVIEW_WIDTH_PX,
        paddingHorizontal: theme.space.s24,
        transformOrigin: 'top left',
    },
    // The tile stands in the page's own section, whose row inset an open section nested there already adds.
    pageFlat: {
        paddingHorizontal: theme.space.s24 - PAGE_LIST_METRICS.rowPaddingHorizontalPx,
    },
    unmeasured: {
        opacity: 0,
    },
}));
