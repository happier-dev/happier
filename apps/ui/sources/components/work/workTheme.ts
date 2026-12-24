import * as React from 'react';
import type { StyleProp, TextStyle, ViewStyle } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { HappierWorkHost, HappierWorkTextProps, HappierWorkTheme, HappierWorkUpdateCardSurface } from '@happier-dev/plugin-ui/presentation';

import { projectPluginUiHostPalette, projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { InlineCode } from '@/components/ui/text/InlineCode';
import { Text } from '@/components/ui/text/Text';
import { projectWorkColors } from '@/components/work/status/workStatusTreatment';
import { workTextStyle } from '@/components/work/workTextStyle';
import type { Theme } from '@/theme';

/** Happier core's Work theme: its snapshot, page palette, Work colours and the user's density and radii. */
function projectWorkTheme(theme: Theme): HappierWorkTheme {
    return Object.freeze({
        base: projectPluginUiTheme(theme),
        palette: projectPluginUiHostPalette(theme),
        colors: projectWorkColors(theme),
        spacing: Object.freeze({ xsmall: theme.space.s4, small: theme.space.s8 }),
        radii: Object.freeze({ control: theme.borderRadius.md, inset: theme.borderRadius.lg, card: theme.borderRadius.xl }),
    });
}

/** The shared Work primitives' theme, from the theme the app is rendering with. */
export function useWorkTheme(): HappierWorkTheme {
    const { theme } = useUnistyles();
    // Like usePluginUiTheme, depend on resolved fields: Unistyles replaces the outer Proxy each render.
    return React.useMemo(() => projectWorkTheme(theme), [
        theme.colors, theme.dark, theme.space, theme.borderRadius, theme.finish, theme.parts, theme.typography,
    ]);
}

/** The shared primitives pass colour and layout only; core's text owner keeps the user's font scale. */
function WorkText(props: HappierWorkTextProps) {
    return React.createElement(Text, {
        style: [workTextStyle(props.role, props.strong), props.style as StyleProp<TextStyle>],
        ...(props.numberOfLines === undefined ? {} : { numberOfLines: props.numberOfLines }),
        ...(props.accessibilityRole === undefined ? {} : { accessibilityRole: props.accessibilityRole }),
        ...(props.testID === undefined ? {} : { testID: props.testID }),
    }, props.children);
}

/** Core's host primitives for the shared Work primitives: the app's own text owner and code chip. */
export const WORK_HOST: HappierWorkHost = Object.freeze({ Text: WorkText, InlineCode });

/** Every Work update card stands on core's inset card material; the frame hands it the tone's ring and tint. */
export function renderWorkUpdateCardSurface(surface: HappierWorkUpdateCardSurface) {
    return React.createElement(SurfaceCard, {
        testID: surface.testID, tone: 'muted', padding: 'none', style: surface.toneStyle as StyleProp<ViewStyle>,
        children: surface.children,
    });
}
