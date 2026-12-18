import * as React from 'react';
import type { HomeEconomicsAnalysisV1 } from '@happier-dev/protocol/home/economics';

import { fetchHomeEconomicsAnalysis } from '@/sync/api/home/apiHomeEconomics';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import type { HomeEconomicsMonth } from './homeEconomicsStatement';
import { useHomeEconomicsRead, type HomeEconomicsPeriodRequest, type HomeEconomicsRead } from './useHomeEconomicsRead';

export type HomeEconomicsAnalysisView = HomeEconomicsAnalysisV1['view'];
export type HomeEconomicsAnalysisOf<V extends HomeEconomicsAnalysisView> =
  Extract<HomeEconomicsAnalysisV1, { view: V }>;
export type HomeEconomicsAnalysisRead<V extends HomeEconomicsAnalysisView> =
  HomeEconomicsRead<HomeEconomicsAnalysisOf<V>>;

export function useHomeEconomicsAnalysis<V extends HomeEconomicsAnalysisView>(
  scope: ServerAccountScope,
  month: HomeEconomicsMonth,
  view: V,
  enabled: boolean,
  refreshCalendar: () => void,
): HomeEconomicsAnalysisRead<V> {
  const request = React.useCallback(async (params: HomeEconomicsPeriodRequest) => {
    const result = await fetchHomeEconomicsAnalysis({ ...params, period: { ...params.period, view } });
    if (result.kind !== 'ready') return result;
    if (result.period.view !== view) return { kind: 'failed' as const };
    return { kind: 'ready' as const, period: result.period as HomeEconomicsAnalysisOf<V> };
  }, [view]);
  return useHomeEconomicsRead(scope, month, enabled, request, { refreshCalendar });
}
