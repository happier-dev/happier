import * as React from 'react';
import { EmptyState, usePluginHostApi, usePluginTranslation, useSurfaceContext } from '@happier-dev/plugin-ui';
import { useHostDeploymentInsights, type DeploymentInsightsPresentation } from '@happier-dev/plugin-ui/hostApi';

import { TELEMETRY_INSIGHTS_PAGE_ID } from './insights.js';

export function InsightsSurface({ placement, subPath }: Pick<DeploymentInsightsPresentation, 'placement' | 'subPath'>): React.ReactNode {
  const context = useSurfaceContext();
  const hostApi = usePluginHostApi();
  const text = usePluginTranslation();
  const present = useHostDeploymentInsights();
  const open = React.useCallback((subPath: string) => {
    void hostApi.openSurface(TELEMETRY_INSIGHTS_PAGE_ID, undefined, { subPath }).catch(() => undefined);
  }, [hostApi]);

  return present ? present({
    placement,
    subPath,
    columnVisible: context.page?.columnVisible === true,
    open,
  }) : <EmptyState title={text('plugins.telemetry.insights.unavailable', 'Insights is unavailable')} />;
}
