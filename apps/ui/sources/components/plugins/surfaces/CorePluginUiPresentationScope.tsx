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
import { useAppShellPluginUiDeclarationProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { usePluginUiTranslationBundle } from '@/sync/domains/plugins/ui/i18n';

type CorePluginUiPresentationScopeProps = Readonly<{
  renderPageScroller?: (children: React.ReactNode) => React.ReactNode;
  renderCollectionRowPresentation?: PluginUiPresentationHost['renderCollectionRowPresentation'];
  /** The plugin whose public presenters this core page renders: they read its own copy, as on its surfaces. */
  translationPluginId?: string;
  /** Core modal chrome fills a missing host without replacing a mounted plugin's presentation. */
  inherit?: boolean;
  children: React.ReactNode;
}>;

const NO_PLUGIN_TRANSLATIONS: Readonly<Record<string, string>> = Object.freeze({});

/** Core uses the same public presenters and real platform bindings as an installed plugin, without plugin state. */
export function CorePluginUiPresentationScope(props: CorePluginUiPresentationScopeProps) {
  // Only a page that renders a plugin's presenters follows that plugin's declarations.
  return props.translationPluginId === undefined
    ? <PresentationScope {...props} pluginTranslations={NO_PLUGIN_TRANSLATIONS} />
    : <PluginTranslatedPresentationScope {...props} translationPluginId={props.translationPluginId} />;
}

function PluginTranslatedPresentationScope(props: CorePluginUiPresentationScopeProps & Readonly<{ translationPluginId: string }>) {
  const projection = useAppShellPluginUiDeclarationProjection();
  const pluginTranslations = usePluginUiTranslationBundle({ projection, pluginId: props.translationPluginId });
  return <PresentationScope {...props} pluginTranslations={pluginTranslations} />;
}

function PresentationScope(props: CorePluginUiPresentationScopeProps & Readonly<{ pluginTranslations: Readonly<Record<string, string>> }>) {
  const { theme } = useUnistyles();
  const surface = usePluginSurfaceEnvironment(Platform.OS);
  const { pluginTranslations } = props;
  // Framework words come last, so a plugin's own key can't replace a fixed host action.
  const translations = React.useMemo(() => ({ ...pluginTranslations, ...resolvePluginUiFrameworkTranslations() }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the framework words follow the surface's locale.
    [pluginTranslations, surface.locale]);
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
