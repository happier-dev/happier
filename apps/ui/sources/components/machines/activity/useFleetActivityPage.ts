import * as React from 'react';
import type {
  DeploymentActivityItemV1,
  DeploymentActivityPageV1,
} from '@happier-dev/deployments';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { DeploymentActivityQueryV1 } from '@happier-dev/protocol/deployments/deploymentActivityPageV1';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';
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
  failedPage: 'head' | 'older' | null;
  loadingMore: boolean;
}>;

const INITIAL: FleetActivityState = {
  status: 'loading',
  items: NO_ITEMS,
  nextCursor: null,
  coverage: 'complete',
  unavailableSources: [],
  failureCode: null,
  failedPage: null,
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
type PendingPage = Readonly<{ cursor: DeploymentActivityPageV1['nextCursor'] }>;
type ActivityRead = { pending: PendingPage | null; controller: AbortController | null };

export function useFleetActivityPage(
  lifetime: ServerAccountScopeLifetime | null,
  presented: boolean,
  filter: FleetActivityFilter = NO_FILTER,
) {
  const [generation, setGeneration] = React.useState(0);
  const hostViewed = useHostActivelyViewed();
  const active = presented && hostViewed;
  const filterMachineId = filter.machineId;
  const { actorAccountId, kind, requestedAtFromMs, requestedAtToMs } = filter;
  const filterQuery = React.useMemo(() => ({
    ...(filterMachineId ? { machineId: filterMachineId } : {}),
    actorAccountId, kind, requestedAtFromMs, requestedAtToMs,
  }), [filterMachineId, actorAccountId, kind, requestedAtFromMs, requestedAtToMs]);
  const query = React.useMemo(() => ({ lifetime, filterQuery }), [lifetime, filterQuery]);
  const [snapshot, setSnapshot] = React.useState({ query, state: INITIAL });
  // Rows belong to the exact Account and filter that admitted them, including while hidden.
  const state = snapshot.query === query ? snapshot.state : INITIAL;
  const update = React.useCallback((next: (previous: FleetActivityState) => FleetActivityState) => {
    setSnapshot(previous => ({ query, state: next(previous.query === query ? previous.state : INITIAL) }));
  }, [query]);
  // A new query or explicit Retry starts at the head. Visibility only pauses its pending request.
  const read = React.useMemo<ActivityRead>(() => ({ pending: { cursor: null }, controller: null }), [query, generation]);
  const readPending = React.useCallback(() => {
    if (!active || !query.lifetime || !read.pending || read.controller) return;
    const { cursor } = read.pending;
    const controller = new AbortController();
    read.controller = controller;
    readFleetActivityPage(
      query.lifetime,
      { limit: ACTIVITY_PAGE_SIZE, ...query.filterQuery, ...(cursor ? { cursor } : {}) },
      controller.signal,
    )
      .then((page) => {
        if (controller.signal.aborted) return;
        read.pending = null;
        read.controller = null;
        update(previous => ({
          status: 'ready',
          items: cursor ? [...previous.items, ...page.items] : page.items,
          nextCursor: page.nextCursor,
          coverage: cursor && previous.coverage === 'partial' ? 'partial' : page.coverage,
          unavailableSources: cursor ? [...previous.unavailableSources, ...page.unavailableSources] : page.unavailableSources,
          failureCode: null,
          failedPage: null,
          loadingMore: false,
        }));
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        read.pending = null;
        read.controller = null;
        update(previous => ({
          ...previous,
          status: cursor || previous.items.length > 0 ? 'ready' : 'failed',
          failureCode: codeOf(error),
          failedPage: cursor ? 'older' : 'head',
          loadingMore: false,
        }));
      });
  }, [active, query, read, update]);

  React.useEffect(() => {
    readPending();
    return () => {
      read.controller?.abort();
      read.controller = null;
    };
  }, [read, readPending]);

  const loadMore = React.useCallback(() => {
    if (!active || !query.lifetime || !state.nextCursor || read.pending) return;
    read.pending = { cursor: state.nextCursor };
    update(previous => ({ ...previous, loadingMore: true }));
    readPending();
  }, [active, query, read, readPending, state.nextCursor, update]);

  const retry = React.useCallback(
    () => setGeneration((value) => value + 1),
    [],
  );
  return { state, active, loadMore, retry, retryFailed: state.failedPage === 'older' ? loadMore : retry };
}
