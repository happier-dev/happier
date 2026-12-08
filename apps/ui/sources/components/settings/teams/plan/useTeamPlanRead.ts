import * as React from 'react';

import type {
  HomeDomainFailure,
  TeamActionOutcome,
} from '@/sync/ops/teams/teamActionClient';
import {
  isTeamHomeAccountChange,
  subscribeHomeAccountChange,
} from '@/sync/runtime/orchestration/homeAccountChange';

import type { TeamSectionContext } from '../teamSectionContext';

export type TeamPlanRead<TValue> = Readonly<{
  /** The last answer the Home gave; kept through a failed refresh so the page never empties. */
  value: TValue | null;
  /** The latest read's refusal; with `value` set, the page shows its last-known numbers under a freshness line. */
  failure: HomeDomainFailure | null;
  /** When `value` was read, for "as of" on a stale page. */
  readAt: number | null;
  loading: boolean;
  reload: () => void;
}>;

/**
 * One Team plan read (seats, usage) for a Team page: read on open and again when a content-free Team change wakes
 * this Home, the last answer kept through a failed refresh. The Home's typed refusal is carried, never reinterpreted.
 * `enabled: false` (a viewer the Home would refuse) reads nothing and wakes on nothing.
 */
export function useTeamPlanRead<TValue>(
  context: TeamSectionContext,
  read: (
    params: Readonly<{
      scope: TeamSectionContext['scope'];
      address: TeamSectionContext['address'];
      signal: AbortSignal;
    }>,
  ) => Promise<TeamActionOutcome<TValue>>,
  enabled = true,
): TeamPlanRead<TValue> {
  const { scope, address } = context;
  const [state, setState] = React.useState<
    Omit<TeamPlanRead<TValue>, 'reload'>
  >({ value: null, failure: null, readAt: null, loading: enabled });
  const readRef = React.useRef(read);
  readRef.current = read;
  const request = React.useRef<AbortController | null>(null);
  const reload = React.useCallback(() => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setState((current) =>
      current.loading ? current : { ...current, loading: true },
    );
    void readRef.current({ scope, address, signal: controller.signal }).then(
      (outcome) => {
        if (controller.signal.aborted) return;
        setState((current) =>
          outcome.kind === 'succeeded'
            ? {
                value: outcome.value,
                failure: null,
                readAt: Date.now(),
                loading: false,
              }
            : { ...current, failure: outcome.failure, loading: false },
        );
      },
      () => {
        if (controller.signal.aborted) return;
        setState((current) => ({
          ...current,
          failure: { kind: 'unknown', code: null, retryable: true },
          loading: false,
        }));
      },
    );
  }, [scope, address]);
  React.useEffect(() => {
    if (!enabled) return undefined;
    reload();
    return () => request.current?.abort();
  }, [enabled, reload]);
  React.useEffect(
    () =>
      !enabled ? undefined : subscribeHomeAccountChange((event) => {
        if (
          event.serverId !== address.serverId ||
          !isTeamHomeAccountChange(event, address.teamId)
        )
          return;
        reload();
      }),
    [address.serverId, address.teamId, enabled, reload],
  );
  return React.useMemo(() => ({ ...state, reload }), [state, reload]);
}
