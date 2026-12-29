import * as React from 'react';
import { Platform, View, type ViewStyle } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { appShellColumnPlanePaint } from '@/components/navigation/shell/appRail/sidebarPaint';
import { useContainingGlassSurfaceGroup } from '@/components/ui/glass/GlassSurface';
import { glassSurfacePlaneCoverStyle } from '@/components/ui/glass/glassSurfacePaint';
import { useGlassSurfaceColor } from '@/components/ui/glass/useGlassSurfaceColor';
import { ConstrainedScreenContent } from '@/components/ui/layout/ConstrainedScreenContent';
import { parseThemeColor } from '@/theme/parseThemeColor';

import { usePageContentBackgroundColor } from './usePageContentBackgroundColor';

export type StickyHeadBlock = Readonly<{
    key: string;
    content: React.ReactNode;
    /** A section's label: it stays at the top of the scroller while that section's rows pass beneath it. */
    head?: boolean;
    /** Room above a head that scrolls away, so the pinned band is only as tall as its label. */
    gapAbovePx?: number;
}>;

/** What a pinned label covers at the top, so a row reached with Shift+Tab stops below it. */
const PINNED_HEAD_SCROLL_STYLE = Platform.OS === 'web' ? ({ scrollPaddingTop: 44 } as unknown as ViewStyle) : null;

/**
 * Section labels that stay in view in a scrolling list of a few short sections. A ScrollView pins only its direct
 * children, so the list is handed over as flat blocks, each in the reading column. A label is pinned only where it can
 * hide what passes beneath it: on the web its plane frosts, on a phone the page's ground must be solid.
 */
export function useStickySectionHeads() {
    const { theme } = useUnistyles();
    const onNavigationPlane = useContainingGlassSurfaceGroup() === 'sidebar';
    const group = onNavigationPlane ? 'sidebar' : 'content';
    const plane = onNavigationPlane ? appShellColumnPlanePaint(theme.colors).color : theme.colors.surface.base;
    const pageGround = usePageContentBackgroundColor(plane);
    const nativeGround = useGlassSurfaceColor(plane, group, true, false, true);
    const web = Platform.OS === 'web';
    const pins = web || parseThemeColor(nativeGround)?.alpha() === 1;
    const headStyle = React.useMemo((): ViewStyle | null => {
        if (!web) return pins ? { backgroundColor: nativeGround } : null;
        const cover = glassSurfacePlaneCoverStyle(plane, group);
        return onNavigationPlane ? cover : { ...cover, backgroundColor: pageGround };
    }, [group, nativeGround, onNavigationPlane, pageGround, pins, plane, web]);

    const layout = React.useCallback((blocks: readonly (StickyHeadBlock | null)[]) => {
        const children: React.ReactElement[] = [];
        const stickyHeaderIndices: number[] = [];
        for (const block of blocks) {
            if (block === null) continue;
            if (block.gapAbovePx) children.push(<View key={`${block.key}:gap`} style={{ height: block.gapAbovePx }} />);
            if (block.head && pins) stickyHeaderIndices.push(children.length);
            children.push(
                <View key={block.key} style={block.head ? headStyle : null}>
                    <ConstrainedScreenContent>{block.content}</ConstrainedScreenContent>
                </View>,
            );
        }
        return { children, stickyHeaderIndices };
    }, [headStyle, pins]);

    return { layout, scrollStyle: PINNED_HEAD_SCROLL_STYLE };
}
