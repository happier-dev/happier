import * as React from 'react';
import {
    HappierUiPlatformProvider,
    HappierUiThemeProvider,
    HappierUiTypographyProvider,
    HappierUiPaletteProvider,
    type HappierUiLocalization,
    type HappierUiPlatformFacts,
} from '@happier-dev/plugin-ui/environment';
import { useUnistyles } from 'react-native-unistyles';

import { resolveLocalServicePreviewPlatform } from '@/sync/domains/local/services/preview/platform';
import { readPluginUiHostTypography, usePluginUiHostPalette, usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { resolvePluginUiFrameworkTranslations } from '@/components/plugins/surfaces/pluginUiFrameworkTranslations';
import { useResolvedUiTextScale } from '@/components/ui/text/resolvedUiTextScale';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';

/** The platform provider's host-private presentation projection; the author ABI stays unchanged. */
const HostPlatformProvider: React.ComponentType<
    React.ComponentProps<typeof HappierUiPlatformProvider> & Readonly<{
        presentationActive: boolean;
        localization: Pick<HappierUiLocalization, 'locale' | 'direction'> & Readonly<{ translations: Readonly<Record<string, string>> }>;
    }>
> = HappierUiPlatformProvider;

/**
 * The app-root adapter for shared presentation platform, theme, and localization.
 *
 * The platform resolver is the existing app owner for the shared four-platform
 * fact, and the plugin theme projector supplies the prepared native surface table.
 * Core menus and property editors read the same framework translations as
 * plugin surfaces. Locale changes update the localization context independently.
 *
 * It does supply whether anyone can see the host ({@link useHostActivelyViewed}),
 * so shared presentation motion (skeleton pulse, spinners, status dots) holds
 * still in a hidden window. Only this provider renders on that change; its
 * children are the caller's elements and only motion consumers re-render.
 */
export function AppPresentationPlatformProvider(
    props: React.PropsWithChildren,
): React.ReactElement {
    const { theme, rt } = useUnistyles();
    const projectedTheme = usePluginUiTheme(theme);
    const hostTypography = readPluginUiHostTypography(theme);
    // The one place shared charts and rows on Happier's own pages learn the person's text size.
    const textScale = useResolvedUiTextScale();
    const typography = React.useMemo(() => ({ ...hostTypography, textScale }), [hostTypography, textScale]);
    const palette = usePluginUiHostPalette(theme);
    const hostActivelyViewed = useHostActivelyViewed();
    const locale = usePreferredLanguage();
    const translations = React.useMemo(() => resolvePluginUiFrameworkTranslations(), [locale]);
    const localization = React.useMemo(() => ({
        locale,
        direction: rt.rtl ? 'rtl' as const : 'ltr' as const,
        translations,
    }), [locale, rt.rtl, translations]);
    const platform = React.useMemo<HappierUiPlatformFacts>(() => ({
        platform: resolveLocalServicePreviewPlatform(),
        colorScheme: theme.dark ? 'dark' : 'light',
    }), [theme.dark]);

    return (
        <HappierUiThemeProvider theme={projectedTheme}>
            <HostPlatformProvider platform={platform} presentationActive={hostActivelyViewed} localization={localization}>
                <HappierUiTypographyProvider typography={typography}>
                    <HappierUiPaletteProvider palette={palette}>
                        {props.children}
                    </HappierUiPaletteProvider>
                </HappierUiTypographyProvider>
            </HostPlatformProvider>
        </HappierUiThemeProvider>
    );
}
