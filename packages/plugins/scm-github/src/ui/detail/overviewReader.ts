import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useExecutePluginAction, usePluginSurfaceVisible, useTabPanelActivity } from '@happier-dev/plugin-ui';
import { useTriageDetailRequest } from '@happier-dev/triage-sources/ui';
import type { TriageDetailSurfaceInputV1, TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';
import { GITHUB_PLUGIN_ID } from '../../observations/githubProviderContracts.js';
import { GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1 } from '../../triage/contribution.js';
import { GithubOverviewResultV1Schema, type GithubOverviewResultV1 } from '../../triage/detail/contracts.js';
import { settleGithubOverviewReadV1, type GithubOverviewReadStateV1 } from './overviewState.js';
import { useGithubOverviewRetention } from './overviewRetention.js';
import { dispatchFailure, ROUTE_UNAVAILABLE, UNREADABLE_RESULT, useGithubRoutingToken } from './readBoundary.js';

export type GithubOverviewValueV1 = Extract<GithubOverviewResultV1, { kind: 'overview' }>;

const noSubscribe = () => () => {};
const noSnapshot = () => null;

export type GithubOverviewControllerV1 = Readonly<{
  /** `null` means the reader is still showing only its launch observation. */
  value: GithubOverviewValueV1 | null;
  refreshing: boolean;
  /** A warm failure sits beside `value`; it never erases a prior exact read. */
  failure: TriageSourceFailureV1 | null;
  /** Last successful native source observation; failed refreshes never advance it. */
  checkedAtMs: number | null;
  /** True only when this exact read installed a successful, non-superseded answer. */
  refresh: () => Promise<boolean>;
  readRequirements: () => Promise<boolean>;
}>;

/**
 * The Overview's one exact entity read.
 *
 * By default no effect invokes it: the launch observation is useful immediately
 * and only pressing Refresh spends a provider call. The story rail (`readWhenActive`)
 * acquires a new native observation once. An active checks consumer can keep that
 * same read current until the provider's checks settle. A completed membership
 * write need not change GitHub's timestamp or head. The host's presentation scope retains a
 * settled Overview across entry mounts; active-interval cancellation and pending
 * work remain with the mounted reader.
 */
export function useGithubOverview(
  input: TriageDetailSurfaceInputV1,
  options: Readonly<{ readWhenActive?: boolean; includePropertyChoices?: boolean; activity?: ReturnType<typeof useTabPanelActivity>;
    initialOverview?: GithubOverviewResultV1; refreshRunningChecks?: boolean }> = {},
): GithubOverviewControllerV1 {
  const action = useMemo(() => ({
    pluginId: GITHUB_PLUGIN_ID,
    localId: GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readOverview,
  }), []);
  const { execute } = useExecutePluginAction(action);
  const request = useTriageDetailRequest(input);
  const { instance, localRef } = request;
  const routingToken = useGithubRoutingToken(input);
  const tabActivity = useTabPanelActivity();
  const { active, activeSignal } = options.activity ?? tabActivity;
  const surfaceVisible = usePluginSurfaceVisible();
  const refreshRunningChecks = options.refreshRunningChecks === true && active && surfaceVisible;
  const includePropertyChoices = options.includePropertyChoices === true;
  const head = input.observation.snapshot.reviewRevision?.headSha;
  // The existing native get completion publishes this observation. Its read
  // stamp admits the same Overview reader even when GitHub's revision is unchanged;
  // it is demand, never part of the retained entry's identity.
  const revision = JSON.stringify([input.observation.sourceUpdatedAtMs, input.observation.observedAtMs]);
  const initialState = useMemo<GithubOverviewReadStateV1>(() => {
    const empty = { value: null, checkedAtMs: null, refreshing: false, failure: null };
    return options.initialOverview === undefined ? empty : settleGithubOverviewReadV1(empty, options.initialOverview);
  }, [options.initialOverview]);
  const opening = useRef<Readonly<{ overview: GithubOverviewResultV1 | undefined; head: typeof head; revision: typeof revision }> | null>(null);
  if (opening.current === null || opening.current.overview !== options.initialOverview) {
    opening.current = { overview: options.initialOverview, head, revision };
  }
  const openingScope = opening.current;
  const initial = useMemo(() => openingScope.overview === undefined ? undefined
    : {
      head: openingScope.head,
      revision: openingScope.revision,
      state: initialState,
      // GitHub Get provides the PR body and list counts. Only the Overview
      // Action can settle Status, Checks and Reviewers for that opening.
      satisfiesRead: initialState.value?.kindId !== 'pull-request' || initialState.value.pullRequestStatus !== undefined,
    }, [initialState, openingScope]);
  const retentionKey = useMemo(() => JSON.stringify([request, routingToken]), [request, routingToken]);
  const retention = useGithubOverviewRetention(retentionKey, initial);
  const retained = retention.kind === 'ready' ? retention.value : null;
  const settled = useSyncExternalStore(active ? retained?.subscribe ?? noSubscribe : noSubscribe,
    retained?.getSnapshot ?? noSnapshot, retained?.getSnapshot ?? noSnapshot);
  const scope = useMemo(() => ({ request, routingToken, head, retained }), [request, routingToken, head, retained]);
  const scopeNow = useRef(scope);
  const changedScope = scopeNow.current !== scope;
  const [state, setState] = useState<GithubOverviewReadStateV1>(initialState);
  const visibleState = changedScope ? initialState : state;
  if (changedScope) {
    scopeNow.current = scope;
    setState(visibleState);
  }
  const readNow = useRef(visibleState);
  readNow.current = visibleState;
  const readLifetime = useRef<Readonly<{ scope: typeof scope; activeSignal: AbortSignal; signal: AbortSignal }> | null>(null);
  const checksLifetime = useRef<AbortSignal | null>(null);
  const readFor = useRef<{ scope: typeof scope; signal: AbortSignal; revision: string; settled: boolean; propertyChoices: boolean } | null>(null);

  useEffect(() => {
    if (!active || activeSignal.aborted) return undefined;
    const controller = new AbortController();
    const abort = () => controller.abort();
    const lifetime = { scope, activeSignal, signal: controller.signal };
    readLifetime.current = lifetime;
    activeSignal.addEventListener('abort', abort, { once: true });
    return () => {
      activeSignal.removeEventListener('abort', abort);
      if (readLifetime.current === lifetime) readLifetime.current = null;
      if (readFor.current?.signal === controller.signal && !readFor.current.settled) readFor.current = null;
      controller.abort();
    };
  }, [active, activeSignal, scope]);

  useEffect(() => {
    if (!refreshRunningChecks) return undefined;
    const controller = new AbortController();
    checksLifetime.current = controller.signal;
    return () => {
      checksLifetime.current = null;
      controller.abort();
    };
  }, [refreshRunningChecks, revision, scope]);

  useEffect(() => {
    if (active) return undefined;
    setState((current) => current.refreshing
      ? Object.freeze({ ...current, refreshing: false })
      : current);
    return undefined;
  }, [active]);

  useEffect(() => {
    const signal = readLifetime.current?.signal;
    if (!settled || settled.head !== head || settled.revision !== revision || !signal || signal.aborted
      || readNow.current.refreshing) return;
    if (settled.satisfiesRead) {
      readFor.current = { scope, signal, revision, settled: true,
        // A source that cannot supply this optional projection still settles the
        // requested read; its missing field must not turn into an automatic retry.
        propertyChoices: settled.state.value?.propertyChoices !== undefined
          || (readFor.current?.scope === scope && readFor.current.revision === revision && readFor.current.propertyChoices) };
    }
    readNow.current = settled.state;
    setState(settled.state);
  }, [active, activeSignal, head, revision, scope, settled, visibleState.refreshing]);

  const refreshOverview = useCallback(async (includeBranchRules: boolean, checksSignal?: AbortSignal): Promise<boolean> => {
    if (!active || activeSignal.aborted || retained === null || scopeNow.current !== scope || readNow.current.refreshing) return false;
    const lifetime = readLifetime.current;
    if (lifetime === null || lifetime.scope !== scope || lifetime.activeSignal !== activeSignal || lifetime.signal.aborted) return false;
    const settle = (next: GithubOverviewReadStateV1) => {
      const settled = retained.settle({ head, revision, state: next, satisfiesRead: true });
      readNow.current = settled.state;
      setState(settled.state);
    };
    if (routingToken === null) {
      settle(Object.freeze({
        ...readNow.current,
        refreshing: false,
        failure: ROUTE_UNAVAILABLE,
      }));
      return false;
    }
    const signal = checksSignal === undefined ? lifetime.signal : AbortSignal.any([lifetime.signal, checksSignal]);
    if (signal.aborted) return false;
    const pending = Object.freeze({ ...readNow.current, refreshing: true });
    readNow.current = pending;
    setState(pending);
    const execution = await execute(
      { v: 1, instance, localRef, routingToken, ...(includeBranchRules ? { includeBranchRules: true } : {}),
        ...(includePropertyChoices ? { includePropertyChoices: true } : {}) },
      { signal },
    );
    if (lifetime.signal.aborted || scopeNow.current !== scope) return false;
    if (signal.aborted) {
      const stopped = Object.freeze({ ...pending, refreshing: false });
      if (readNow.current === pending) readNow.current = stopped;
      setState(current => current === pending ? stopped : current);
      return false;
    }
    if (execution.status !== 'success') {
      settle(Object.freeze({
        ...readNow.current,
        refreshing: false,
        failure: dispatchFailure(
          execution,
          'github-overview-read-failed',
        ),
      }));
      return false;
    }
    const parsed = GithubOverviewResultV1Schema.safeParse(execution.result);
    if (!parsed.success) {
      settle(Object.freeze({
        ...readNow.current,
        refreshing: false,
        failure: UNREADABLE_RESULT,
      }));
    } else if (parsed.data.kind === 'unavailable') {
      const failure = parsed.data.failure;
      settle(Object.freeze({
        ...readNow.current,
        refreshing: false,
        failure,
      }));
    } else {
      const admitted = parsed.data;
      settle({ value: admitted, checkedAtMs: null, refreshing: false, failure: null });
      if (admitted.kindId !== 'pull-request') return true;
      if (admitted.pullRequestStatus === undefined) return false;
      const observedHead = admitted.pullRequestStatus.branch?.headRevision;
      return !(observedHead !== undefined && admitted.headRevision !== undefined && observedHead !== admitted.headRevision)
        && !(head !== undefined && admitted.headRevision !== undefined && head !== admitted.headRevision);
    }
    return false;
  }, [active, activeSignal, execute, head, includePropertyChoices, instance, localRef, retained, revision, routingToken, scope]);
  const refresh = useCallback(() => refreshOverview(false), [refreshOverview]);
  const readRequirements = useCallback(() => refreshOverview(true), [refreshOverview]);

  const readWhenActive = options.readWhenActive === true;
  useEffect(() => {
    const signal = readLifetime.current?.signal;
    // A newer same-head revision remains demand while the current read is
    // busy. Its settlement clears refreshing and admits only the latest one.
    if (!readWhenActive || !active || retained === null || visibleState.refreshing || signal === undefined || signal.aborted
      || (readFor.current?.scope === scope && readFor.current.revision === revision
        && (!includePropertyChoices || readFor.current.propertyChoices))) return;
    const acquisition = { scope, signal, revision, settled: false, propertyChoices: includePropertyChoices };
    readFor.current = acquisition;
    void refresh().then(() => { if (!signal.aborted) acquisition.settled = true; });
  }, [active, activeSignal, includePropertyChoices, readWhenActive, refresh, retained, revision, scope, visibleState.refreshing]);

  useEffect(() => {
    const signal = checksLifetime.current;
    if (!refreshRunningChecks || !signal || signal.aborted || visibleState.refreshing
      || !settled || settled.head !== head || settled.revision !== revision) return undefined;
    const value = settled.state.value;
    const hint = value?.kindId === 'pull-request' ? value.pullRequestStatus?.refreshAfterMs : undefined;
    if (hint === undefined) return undefined;
    const checksFailure = value?.kindId === 'pull-request' ? value.pullRequestStatus?.checks?.failure : undefined;
    const failure = settled.state.failure ?? checksFailure ?? null;
    const retryNotBeforeMs = failure?.retryNotBeforeMs;
    if (failure !== null && (failure.class !== 'rateLimit' || retryNotBeforeMs === undefined)) return undefined;
    const delay = retryNotBeforeMs === undefined ? hint : Math.max(0, retryNotBeforeMs - Date.now());
    const timer = setTimeout(() => { void refreshOverview(false, signal); }, delay);
    return () => clearTimeout(timer);
  }, [head, refreshOverview, refreshRunningChecks, revision, settled, visibleState.refreshing]);

  return useMemo(() => ({ ...visibleState,
    ...(retention.kind === 'unavailable' ? { refreshing: false, failure: retention.failure } : {}),
    refresh, readRequirements }), [refresh, readRequirements, retention, visibleState]);
}
