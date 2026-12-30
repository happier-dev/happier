import { Platform } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { resolveFloatingTabBarHeight } from '@happier-dev/plugin-ui';

import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { resolveTabBarMetrics } from '@/components/ui/navigation/tabBarMetrics';
import { useSetting } from '@/sync/domains/state/storage';
import { Typography } from '@/constants/Typography';
import { resolveGlassRimStyle } from '@/shadowElevation';

/**
 * The height this bar draws at, known before it draws: a tab's padding and glyph, and its label when labels show,
 * in the floating surface. The chrome host reserves it where a Session's bar will stand but has not drawn yet.
 */
export function useCockpitTabBarHeight(): number {
    const insets = useChromeSafeAreaInsets();
    const metrics = resolveTabBarMetrics(useSetting('tabBarSize'), useSetting('tabBarShowLabels'));
    const { theme } = useUnistyles();
    return resolveCockpitTabBarHeight({ metrics, bottomInset: insets.bottom, platformOS: Platform.OS, theme });
}

/** A tab's height: its padding and glyph, and its one-line label when labels show. The "+" beside the bar is as wide. */
export function resolveCockpitTabHeight(input: Readonly<{
    metrics: Readonly<{ tabPaddingVertical: number; iconSize: number; showLabels: boolean }>;
    theme: Readonly<{ space: Readonly<{ s4: number }> }>;
}>): number {
    const label = input.metrics.showLabels ? input.theme.space.s4 + (Typography.variant('micro').lineHeight ?? 0) : 0;
    return input.metrics.tabPaddingVertical * 2 + input.metrics.iconSize + label;
}

/**
 * The bar's drawn height: its row (a tab's padding and glyph, and its label when labels show), the floating surface
 * around it, and the glass edge its capsule draws (`GlassPanel`: one line above and below on dark, none on light).
 * A browser draws a border of a pixel or more at whole CSS pixels (dark's 1.5 px edge draws 1 px), so on web the
 * edge counts as drawn.
 */
export function resolveCockpitTabBarHeight(input: Readonly<{
    metrics: Readonly<{ tabPaddingVertical: number; iconSize: number; showLabels: boolean }>;
    bottomInset: number;
    platformOS: string;
    theme: Parameters<typeof resolveGlassRimStyle>[0] & Readonly<{ space: Readonly<{ s4: number }> }>;
}>): number {
    const rim = resolveGlassRimStyle(input.theme).borderWidth ?? 0;
    const edge = input.platformOS === 'web' && rim >= 1 ? Math.floor(rim) : rim;
    return resolveFloatingTabBarHeight({
        rowHeight: resolveCockpitTabHeight(input) + edge * 2,
        bottomInset: input.bottomInset,
        isIos: input.platformOS === 'ios',
    });
}
