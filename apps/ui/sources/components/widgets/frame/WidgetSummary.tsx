import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';
import {
  HappierWidgetSummary,
  resolveHappierWidgetSummaryHeightPx,
  type HappierWidgetSummaryProps,
} from '@happier-dev/plugin-ui/presentation';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { useResolvedUiTextScale } from '@/components/ui/text/resolvedUiTextScale';

export type WidgetSummaryProps = Omit<HappierWidgetSummaryProps, 'theme'>;

/** A core widget body's summary: the one plugin-ui owner every card leads with, in the app's theme. */
export function WidgetSummary(props: WidgetSummaryProps) {
  const { theme } = useUnistyles();
  const pluginTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
  return (
    <CorePluginUiPresentationScope>
      <HappierWidgetSummary {...props} theme={pluginTheme} />
    </CorePluginUiPresentationScope>
  );
}

export function useWidgetSummaryHeightPx(
  input: Omit<Parameters<typeof resolveHappierWidgetSummaryHeightPx>[0], 'textScale' | 'widthPx'> | null,
): number {
  const textScale = useResolvedUiTextScale();
  const widthPx = useWidgetPresentation()?.geometry?.width;
  return input === null ? 0 : resolveHappierWidgetSummaryHeightPx({ ...input, widthPx, textScale });
}
