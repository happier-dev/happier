import * as React from 'react';
import type { HomeEconomicsOverviewInputV1 } from '@happier-dev/protocol/home/economics';

import type { HomeEconomicsReadResult } from '@/sync/api/home/apiHomeEconomics';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

type ReadState<T> = Readonly<{
  read: HomeEconomicsReadResult<T> | null;
  loading: boolean;
  refreshFailed: boolean;
}>;

export type HomeEconomicsRead<T> = ReadState<T> & Readonly<{ retry: () => void }>;

export type HomeEconomicsPeriodRequest = Readonly<{
  scope: ServerAccountScope;
  period: HomeEconomicsOverviewInputV1;
  signal: AbortSignal;
}>;

/** Preserve an answer during refresh only for the same scope and exact period. */
export function useHomeEconomicsRead<T>(
  scope: ServerAccountScope,
  period: HomeEconomicsOverviewInputV1,
  enabled: boolean,
  request: (params: HomeEconomicsPeriodRequest) => Promise<HomeEconomicsReadResult<T>>,
  options: Readonly<{ revision?: number; subject?: string; refreshCalendar?: () => void }> = {},
): HomeEconomicsRead<T> {
  const { fromDay, toDay } = period;
  const { revision, subject, refreshCalendar } = options;
  const key = JSON.stringify([scope.serverId, scope.accountId, fromDay, toDay, subject]);
  const [results, setResults] = React.useState<ReadonlyMap<string, ReadState<T>>>(() => new Map());
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setResults(previous => {
      const current = previous.get(key);
      return new Map(previous).set(key, {
        read: current?.read ?? null,
        refreshFailed: current?.refreshFailed ?? false,
        loading: true,
      });
    });
    void request({ scope, period: { fromDay, toDay }, signal: controller.signal })
      .catch((): HomeEconomicsReadResult<T> => ({ kind: 'failed' }))
      .then(read => {
        if (controller.signal.aborted) return;
        setResults(previous => {
          const last = previous.get(key)?.read;
          const refreshFailed = read.kind === 'failed' && last?.kind === 'ready';
          return new Map(previous).set(key, { read: refreshFailed ? last : read, loading: false, refreshFailed });
        });
      });
    return () => controller.abort();
  }, [enabled, scope, fromDay, toDay, key, request, attempt, revision]);

  const retry = React.useCallback(() => {
    refreshCalendar?.();
    setAttempt(value => value + 1);
  }, [refreshCalendar]);
  return {
    ...(results.get(key) ?? { read: null, loading: enabled, refreshFailed: false }),
    retry,
  };
}
