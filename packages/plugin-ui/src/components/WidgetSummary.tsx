import type { ReactElement } from 'react';

import { HappierWidgetSummary, type HappierWidgetSummaryProps } from '../presentation/layout/WidgetSummary.js';
import { usePluginTheme } from './PluginUiProvider.js';

/** Public author adapter of the summary Happier's own widget bodies lead with: figure, unit, one sentence, hairline. */
export type WidgetSummaryProps = Omit<HappierWidgetSummaryProps, 'theme'>;

export function WidgetSummary(props: WidgetSummaryProps): ReactElement {
  return <HappierWidgetSummary {...props} theme={usePluginTheme()} />;
}
