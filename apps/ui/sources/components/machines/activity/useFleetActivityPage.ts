import * as React from 'react';
import type {
  DeploymentActivityItemV1,
  DeploymentActivityPageV1,
} from '@happier-dev/deployments';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { DeploymentActivityQueryV1 } from '@happier-dev/protocol/deployments/deploymentActivityPageV1';
import { useMachinePresenceMembership } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { withActionAccountRequestSignal } from '@/sync/ops/actions/actionAccountContext';
import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

/** One screen of history; the page asks for the next one only when the person does. */
const ACTIVITY_PAGE_SIZE = 30;
const NO_ITEMS: readonly DeploymentActivityItemV1[] = Object.freeze([]);

export type FleetActivityState = Readonly<{
  status: 'loading' | 'ready' | 'failed';
  items: readonly DeploymentActivityItemV1[];
  nextCursor: DeploymentActivityPageV1['nextCursor'];
  coverage: DeploymentActivityPageV1['coverage'];
  unavailableSources: DeploymentActivityPageV1['unavailableSources'];
  failureCode: string | null;
  loadingMore: boolean;
}>;

const INITIAL: FleetActivityState = {
  status: 'loading',
  items: NO_ITEMS,
  nextCursor: null,
  coverage: 'complete',
  unavailableSources: [],
  failureCode: null,
  loadingMore: false,
};

const codeOf = (error: unknown) =>
  error &&
  typeof error === 'object' &&
  'code' in error &&
  typeof error.code === 'string'
    ? error.code
    : 'activity_unavailable';

const execute = createFrontDoorActionExecute();

function readFleetActivityPage(
  accountLifetime: ServerAccountScopeLifetime,
  query: DeploymentActivityQueryV1,
  signal: AbortSignal,
) {
  const { serverId, accountId } = accountLifetime.scope;
  return withActionAccountRequestSignal({ accountLifetime }, signal, async (requestSignal) => {
    const result = await execute('machines.activity.list', { ...query, serverId }, {
      surface: 'ui', serverId, expectedAccountId: accountId, signal: requestSignal,
    });
    requireActionSuccess(result);
    requestSignal?.throwIfAborted();
    // The Action owner validates the declared Activity page output.
    return result.result as DeploymentActivityPageV1;
  });
}

/** What the read itself narrows by; the page never filters rows it already holds. */
export type FleetActivityFilter = Readonly<{ machineId: string | null } & Pick<DeploymentActivityQueryV1,
  'actorAccountId' | 'kind' | 'requestedAtFromMs' | 'requestedAtToMs'>>;
const NO_FILTER: FleetActivityFilter = Object.freeze({ machineId: null });

export function useFleetActivityPage(
  lifetime: ServerAccountScopeLifetime | null,
  machineIds: readonly string[],
  presented: boolean,
  filter: FleetActivityFilter = NO_FILTER,
) {
  const [state, setState] = React.useState<FleetActivityState>(INITIAL);
  const [generation, setGeneration] = React.useState(0);
  const pageAbort = React.useRef<AbortController | null>(null);
  const machineKey = machineIds.join('\n');
  const membership = useMachinePresenceMembership(lifetime?.scope.serverId ?? null, lifetime);
  const onlineMachineKey = membership.onlineMachineIds.join('\n');
  const filterMachineId = filter.machineId;
  const { actorAccountId, kind, requestedAtFromMs, requestedAtToMs } = filter;
  const filterQuery = React.useMemo(() => ({
    ...(filterMachineId ? { machineId: filterMachineId } : {}),
    actorAccountId, kind, requestedAtFromMs, requestedAtToMs,
  }), [filterMachineId, actorAccountId, kind, requestedAtFromMs, requestedAtToMs]);
  // Another filter is another history: its first read starts over rather than showing the previous rows under it.
  const [readFilter, setReadFilter] = React.useState(filterQuery);
  if (readFilter !== filterQuery) {
    setReadFilter(filterQuery);
    setState(INITIAL);
  }

  React.useEffect(() => {
    if (!presented || !lifetime) return;
    const controller = new AbortController();
    pageAbort.current?.abort();
    readFleetActivityPage(
      lifetime,
      { limit: ACTIVITY_PAGE_SIZE, ...filterQuery },
      controller.signal,
    )
      .then((page) => {
        if (controller.signal.aborted) return;
        setState({
          status: 'ready',
          items: page.items,
          nextCursor: page.nextCursor,
          coverage: page.coverage,
          unavailableSources: page.unavailableSources,
          failureCode: null,
          loadingMore: false,
        });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        // A failed read keeps what was shown; only a first read has nothing to keep.
        setState((previous) => ({
          ...previous,
          status: previous.items.length > 0 ? 'ready' : 'failed',
          failureCode: codeOf(error),
          loadingMore: false,
        }));
      });
    return () => controller.abort();
  }, [filterQuery, generation, lifetime, machineKey, onlineMachineKey, presented]);

  const loadMore = React.useCallback(() => {
    if (!lifetime || !state.nextCursor || state.loadingMore) return;
    const controller = new AbortController();
    pageAbort.current = controller;
    const cursor = state.nextCursor;
    setState((previous) => ({ ...previous, loadingMore: true }));
    readFleetActivityPage(
      lifetime,
      { limit: ACTIVITY_PAGE_SIZE, cursor, ...filterQuery },
      controller.signal,
    )
      .then((page) => {
        if (controller.signal.aborted) return;
        setState((previous) => ({
          ...previous,
          items: [...previous.items, ...page.items],
          nextCursor: page.nextCursor,
          coverage: previous.coverage === 'partial' ? 'partial' : page.coverage,
          unavailableSources: [
            ...previous.unavailableSources,
            ...page.unavailableSources,
          ],
          failureCode: null,
          loadingMore: false,
        }));
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState((previous) => ({
          ...previous,
          failureCode: codeOf(error),
          loadingMore: false,
        }));
      });
  }, [filterQuery, lifetime, state.loadingMore, state.nextCursor]);

  React.useEffect(() => () => pageAbort.current?.abort(), []);
  const retry = React.useCallback(
    () => setGeneration((value) => value + 1),
    [],
  );
  return { state, loadMore, retry };
}
