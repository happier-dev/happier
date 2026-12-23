import * as React from 'react';
import { Platform } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { PluginUiHostPresentationScope, type PluginUiPresentationHost } from '@happier-dev/plugin-ui/advanced';
import { projectHappierUiEnvironment } from '@happier-dev/plugin-ui/environment';

import { usePluginSurfaceEnvironment } from './pluginSurfaceContext';
import { resolvePluginUiFrameworkTranslations } from './pluginUiFrameworkTranslations';
import { createPluginUiPrivatePresentationHost } from './pluginUiPrivatePresentationHost';
import { readPluginUiHostTypography, usePluginUiHostPalette } from './pluginUiThemeProjection';
import { usePluginUiMediaStage } from './usePluginUiMediaStage';
import { renderCoreDestinationRow } from '@/components/appShell/workspace/usePluginDestinationRowRenderer';
import { DEFAULT_LANGUAGE, resolveSupportedLanguageFromTag } from '@/text';
import { readLocaleBundle } from '@/text/localeBundlesSync';

/** Core uses the same public presenters and real platform bindings as an installed plugin, without plugin state. */
export function CorePluginUiPresentationScope(props: Readonly<{
  renderPageScroller?: (children: React.ReactNode) => React.ReactNode;
  renderCollectionRowPresentation?: PluginUiPresentationHost['renderCollectionRowPresentation'];
  /**
   * A core page that renders one plugin's public presenters runs the App's own copy of them, so it reads the
   * App's own words for them. The installed plugin's words leave with its Machine: an offline Machine's kept
   * rows would lose their language.
   */
  translationNamespace?: string;
  /** Core modal chrome fills a missing host without replacing a mounted plugin's presentation. */
  inherit?: boolean;
  children: React.ReactNode;
}>) {
  const { theme } = useUnistyles();
  const surface = usePluginSurfaceEnvironment(Platform.OS);
  const { translationNamespace } = props;
  const translations = React.useMemo(() => {
    const framework = resolvePluginUiFrameworkTranslations();
    if (!translationNamespace) return framework;
    const language = resolveSupportedLanguageFromTag(surface.locale) ?? DEFAULT_LANGUAGE;
    const prefix = `${translationNamespace}.`;
    const localized: Record<string, string> = {};
    for (const [key, value] of Object.entries(readLocaleBundle(language)?.plugins ?? {})) {
      if (key.startsWith(prefix) && typeof value === 'string') localized[key] = value;
    }
    return { ...localized, ...framework };
  }, [surface.locale, translationNamespace]);
  const environment = React.useMemo(
    () => projectHappierUiEnvironment({ ...surface, translations }),
    [surface, translations],
  );
  const { renderPageScroller, renderCollectionRowPresentation } = props;
  const mediaStage = usePluginUiMediaStage();
  const palette = usePluginUiHostPalette(theme);
  const typography = readPluginUiHostTypography(theme);
  const presentationHost = React.useMemo((): PluginUiPresentationHost => ({
    ...createPluginUiPrivatePresentationHost(undefined, {
      direction: surface.direction,
      typography,
      palette,
      mediaStage,
      renderDestinationRow: renderCoreDestinationRow,
    }),
    ...(renderPageScroller === undefined ? {} : { renderPageScroller }),
    ...(renderCollectionRowPresentation === undefined ? {} : { renderCollectionRowPresentation }),
  }) as unknown as PluginUiPresentationHost, [mediaStage, palette, renderCollectionRowPresentation, renderPageScroller, surface.direction, typography]);
  return <PluginUiHostPresentationScope environment={environment} presentationHost={presentationHost} inherit={props.inherit}>
    {props.children}
  </PluginUiHostPresentationScope>;
}
