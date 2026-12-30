import { themeSurfaceDataSet } from '@happier-dev/plugin-ui';
import { useHappierThemeSurfaceOverridesEnabled } from '@happier-dev/plugin-ui/presentation';
import { themeSurfaceStyles } from '@/theme/css/themeSurfaceStyles';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Popover } from '@/components/ui/popover/Popover';
import { Text } from '@/components/ui/text/Text';
import { resolveThemeSurfaceChromeStyle } from '@/components/ui/surfaces/resolveThemeHairlineBorderStyle';
import { resolveThemeRaisedEdge } from '@/components/ui/surfaces/themeRaisedEdge';
import { SurfaceRim } from '@/components/ui/surfaces/SurfaceRim';
import { surfaceUsesRim } from '@/components/ui/surfaces/surfaceEdgeTreatment';
import { Typography } from '@/constants/Typography';
import { shadowLevelStyle } from '@/shadowElevation';
import { GlassSurface } from '@/components/ui/glass/GlassSurface';
import { resolveTooltipPaint } from './tooltipPaint';

const TOOLTIP_RADIUS_PX = 6;
/** Keeps a tooltip off the window's edge when it is clamped there. */
const TOOLTIP_EDGE_PADDING_PX = 8;
/** `edgePadding` insets the boundary; the tooltip's own box carries no extra padding. */
const TOOLTIP_CONTAINER_STYLE = { paddingHorizontal: 0, paddingVertical: 0 } as const;
/** The side a tooltip asks for must hold about three lines, or it opens on the opposite side. */
const TOOLTIP_MAX_HEIGHT_PX = 72;
const TOOLTIP_PORTAL_OPTIONS = Object.freeze({
    web: true,
    matchAnchorWidth: false,
    anchorAlign: 'center' as const,
    sizeToContent: true,
});
const TOOLTIP_ROOT_THEME_SURFACE = Object.freeze({ surface: 'tooltip' as const, part: 'root' as const });
const TOOLTIP_TEXT_THEME_SURFACE = Object.freeze({ surface: 'tooltip' as const, part: 'text' as const });
const TOOLTIP_TEXT_DATA_SET = themeSurfaceDataSet('tooltip', 'text', 'default');

/**
 * Mounted only while its trigger is hovered or keyboard-focused. The Popover owner places it: sized
 * to its label, centred on the anchor's measured rect with one gap, flipped to the opposite side when
 * its own side has no room and clamped inside the window. The window, not the enclosing boundary, is
 * its limit, so a tooltip in the sidebar is never pushed off its button by the sidebar's edge.
 */
export default function AnchoredTooltip(props: Readonly<{
    anchorRef: React.RefObject<View | null>;
    label: string;
    content?: React.ReactNode;
    testID?: string;
    placement?: 'top' | 'bottom' | 'left' | 'right';
}>) {
    // Help belongs to its control: once a scroll takes the control out of view, the bubble goes too, instead of
    // staying pinned at the viewport's edge over the page's header (D309-7). The next hover or focus shows it again.
    const [anchorHidden, setAnchorHidden] = React.useState(false);
    const hide = React.useCallback(() => setAnchorHidden(true), []);
    const renderBubble = React.useCallback(
        () => <AnchoredTooltipBubble label={props.label} content={props.content} testID={props.testID} />,
        [props.content, props.label, props.testID],
    );
    if (anchorHidden) return null;
    return (
        <Popover
            open
            passive
            dismissWhenAnchorHidden
            onRequestClose={hide}
            anchorRef={props.anchorRef}
            backdrop={false}
            boundaryRef={null}
            portal={TOOLTIP_PORTAL_OPTIONS}
            placement={props.placement ?? 'bottom'}
            flip
            gap={6}
            edgePadding={TOOLTIP_EDGE_PADDING_PX}
            containerStyle={TOOLTIP_CONTAINER_STYLE}
            minWidth={0}
            maxWidthCap={240}
            maxHeightCap={TOOLTIP_MAX_HEIGHT_PX}
        >
            {renderBubble}
        </Popover>
    );
}

/** The bubble's semantic body, independent of the Popover's placement lifecycle. */
export const AnchoredTooltipBubble = React.memo(function AnchoredTooltipBubble(props: Readonly<{ label: string; content?: React.ReactNode; testID?: string; singleLine?: boolean }>) {
    const surfaceOverridesEnabled = useHappierThemeSurfaceOverridesEnabled();
    const textStyle = themeSurfaceStyles.surface(surfaceOverridesEnabled ? TOOLTIP_TEXT_THEME_SURFACE : undefined);
    return <GlassSurface themeSurface={TOOLTIP_ROOT_THEME_SURFACE} surfaceGroup="floating" role="tooltip" testID={props.testID} style={styles.bubble}>
        {props.content ?? <Text {...{ dataSet: TOOLTIP_TEXT_DATA_SET }} style={[styles.label, textStyle, props.singleLine ? styles.singleLineLabel : null]}
            numberOfLines={props.singleLine ? 1 : undefined} ellipsizeMode={props.singleLine ? 'tail' : undefined}>{props.label}</Text>}
        <SurfaceRim role="floating" radius={TOOLTIP_RADIUS_PX} border={null} />
    </GlassSurface>;
});

// A tooltip is the smallest floating surface: no hairline of its own, only the rim's top-left light (owner,
// 2026-11-11), and the tooltip step of the elevation ladder.
const styles = StyleSheet.create((theme) => {
    const paint = resolveTooltipPaint(theme);
    return {
    bubble: {
        pointerEvents: 'none',
        paddingHorizontal: theme.space.s8,
        paddingVertical: theme.space.s4,
        borderRadius: TOOLTIP_RADIUS_PX,
        backgroundColor: paint.background.color,
        ...resolveThemeSurfaceChromeStyle({
            borderColor: paint.border.color,
            edge: resolveThemeRaisedEdge(theme, 'modal'),
            rim: surfaceUsesRim('floating', theme.dark),
            shadowStyle: shadowLevelStyle(theme.colors.shadowLevels[2]),
        }),
    },
    singleLineLabel: { writingDirection: 'ltr' },
    label: {

        ...Typography.variant('meta'),

        color: paint.foreground.color,
    },
    };
});
