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

/** Core uses the same public presenters and real platform bindings as an installed plugin, without plugin state. */
export function CorePluginUiPresentationScope(props: Readonly<{
  renderPageScroller?: (children: React.ReactNode) => React.ReactNode;
  renderCollectionRowPresentation?: PluginUiPresentationHost['renderCollectionRowPresentation'];
  /** Core modal chrome fills a missing host without replacing a mounted plugin's presentation. */
  inherit?: boolean;
  children: React.ReactNode;
}>) {
  const { theme } = useUnistyles();
  const surface = usePluginSurfaceEnvironment(Platform.OS);
  const translations = React.useMemo(() => resolvePluginUiFrameworkTranslations(), [surface.locale]);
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
