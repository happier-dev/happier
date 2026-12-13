import * as React from 'react';
import type { HomeEconomicsAnalysisV1 } from '@happier-dev/protocol/home/economics';

import {
  fetchHomeEconomicsAnalysis,
  type HomeEconomicsReadResult,
} from '@/sync/api/home/apiHomeEconomics';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import type { HomeEconomicsMonth } from './homeEconomicsStatement';

export type HomeEconomicsAnalysisView = HomeEconomicsAnalysisV1['view'];
export type HomeEconomicsAnalysisOf<V extends HomeEconomicsAnalysisView> =
  Extract<HomeEconomicsAnalysisV1, { view: V }>;
export type HomeEconomicsAnalysisRead<V extends HomeEconomicsAnalysisView> = Readonly<{
  read: HomeEconomicsReadResult<HomeEconomicsAnalysisOf<V>> | null;
  loading: boolean;
  retry: () => void;
}>;

type AnalysisState<V extends HomeEconomicsAnalysisView> = Readonly<{
  key: string;
  loading: boolean;
  read: HomeEconomicsReadResult<HomeEconomicsAnalysisOf<V>> | null;
}>;

/**
 * One analysis view of one month (`home.economics.analysis.read`), read when the view opens or the month changes;
 * nothing polls. A view read before keeps its answer while it is read again (Retry), so its rows never flash away;
 * another month waits for its own answer.
 */
export function useHomeEconomicsAnalysis<V extends HomeEconomicsAnalysisView>(
  scope: ServerAccountScope,
  month: HomeEconomicsMonth,
  view: V,
  enabled = true,
): HomeEconomicsAnalysisRead<V> {
  const key = JSON.stringify([scope.serverId, scope.accountId, view, month.key]);
  const [state, setState] = React.useState<AnalysisState<V> | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  const { fromDay, toDay } = month;
  React.useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    setState((previous) => ({
      key,
      loading: true,
      read: previous?.key === key ? previous.read : null,
    }));
    void fetchHomeEconomicsAnalysis({
      scope,
      period: { fromDay, toDay, view },
      signal: controller.signal,
    })
      .catch((): HomeEconomicsReadResult<HomeEconomicsAnalysisV1> => ({
        kind: 'failed',
      }))
      .then((result) => {
        if (controller.signal.aborted) return;
        const read =
          result.kind === 'ready' && result.period.view !== view
            ? { kind: 'failed' as const }
            : (result as HomeEconomicsReadResult<HomeEconomicsAnalysisOf<V>>);
        setState((previous) => ({
          key,
          loading: false,
          // A failed re-read keeps the rows already shown.
          read:
            read.kind === 'failed' &&
            previous?.key === key &&
            previous.read?.kind === 'ready'
              ? previous.read
              : read,
        }));
      });
    return () => controller.abort();
  }, [enabled, scope, fromDay, toDay, view, key, attempt]);
  const retry = React.useCallback(() => setAttempt((value) => value + 1), []);
  const current = state?.key === key ? state : null;
  return {
    read: current?.read ?? null,
    loading: current ? current.loading : enabled,
    retry,
  };
}
