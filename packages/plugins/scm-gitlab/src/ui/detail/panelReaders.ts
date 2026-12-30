import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useExecutePluginAction, useTabPanelActivity } from '@happier-dev/plugin-ui';
import { useTriageDetailRequest } from '@happier-dev/triage-sources/ui';
import type {
  TriageDetailSurfaceInputV1,
  TriageSourceFailureV1,
} from '@happier-dev/triage-protocol/v1';

import {
  GITLAB_PLUGIN_ID,
  GITLAB_TRIAGE_DETAIL_ACTION_IDS,
} from '../../triage/contribution.js';
import {
  GitlabActivityEventsResultV1Schema,
  GitlabApprovalsResultV1Schema,
  GitlabChangesResultV1Schema,
  GitlabDiscussionsResultV1Schema,
  GitlabNotesResultV1Schema,
  GitlabPipelinesResultV1Schema,
  GitlabRawDiffResultV1Schema,
} from '../../triage/detail/contracts.js';
import { selectGitlabCurrentPipeline } from '../../triage/detail/projection.js';
import type {
  GitlabProjectedActivityEventRowV1,
  GitlabProjectedApprovalRuleV1,
  GitlabProjectedChangedFileRowV1,
  GitlabProjectedDiscussionRowV1,
  GitlabProjectedNoteRowV1,
  GitlabProjectedPipelineRowV1,
} from '../../triage/detail/projection.js';
import {
  GITLAB_CHANGES_PAGE_SIZE_V1,
  GITLAB_DISCUSSIONS_PAGE_SIZE_V1,
  GITLAB_ISSUE_EVENTS_PAGE_SIZE_V1,
  GITLAB_ISSUE_NOTES_PAGE_SIZE_V1,
  GITLAB_MERGE_REQUEST_EVENTS_PAGE_SIZE_V1,
  GITLAB_MERGE_REQUEST_NOTES_PAGE_SIZE_V1,
  GITLAB_PIPELINES_PAGE_SIZE_V1,
  type GitlabActivityEventSourceV1,
} from '../../triage/detail/routes.js';

import {
  gitlabPagedInitialState,
  gitlabPagedReducer,
  type GitlabPagedPageV1,
  type GitlabPagedStateV1,
  type GitlabReadStateV1,
} from './panelState.js';
import type { GitlabConfirmedDiscussionV1 } from './mutations.js';
import { dispatchFailure, ROUTE_UNAVAILABLE, UNREADABLE_RESULT, useGitlabRoutingToken,
  type ExecuteResult } from './readBoundary.js';
export { useGitlabRoutingToken } from './readBoundary.js';
export { useGitlabOverview, type GitlabOverviewControllerV1, type GitlabOverviewValueV1 } from './overviewReader.js';

/**
 * The panel-owned readers behind the GitLab detail body.
 *
 * Each reader's request lifetime is the active interval of the panel that owns
 * it. Leaving aborts the request and rejects a late result. Retained display
 * state remains source-specific: Overview keeps its settled description, and
 * Changes keeps the parsed per-file page model and the cursor that follows it,
 * while every discarding panel resets through the shared paged reducer.
 *
 * Overview consumes the opening exact read when provided. For other panels,
 * that lifetime is also the rate budget. GitLab involvement scanning already
 * issues real provider work, and the Activity panel alone owns four independent
 * walks. Nothing here fetches on mount of the detail surface: a plane's first
 * request is issued when its tab becomes active and never before.
 *
 * No reader holds a credential, builds a URL, or sees a raw provider body. Each
 * names its exact configured deployment, entry and observed route and invokes
 * one source-owned Action; what comes back has already passed the boundary
 * projector.
 */

/* ------------------------------------------------------------- paged planes */

export type GitlabPagedControllerV1<TRow> = Readonly<{
  state: GitlabPagedStateV1<TRow>;
  loadMore: () => void;
  /**
   * Restarts the walk at the first page.
   *
   * Refresh in a detail panel is explicit and reader-initiated; there is no
   * automatic poll inside a tab, because a tab that re-reads on its own spends
   * GitLab's rate budget for a reader who is not looking.
   */
  refresh: () => void;
}>;

type PageReader<TRow> = (
  continuation: string | null,
  signal: AbortSignal,
) => Promise<Readonly<{ kind: 'page'; page: GitlabPagedPageV1<TRow> }>
| Readonly<{ kind: 'failed'; failure: TriageSourceFailureV1 }>>;

/**
 * Drives one paged walk for one mounted panel.
 *
 * The walk refuses to request a position it has already requested in this
 * interval. A provider that kept advertising the same page would otherwise make
 * the panel read it forever, and the read module's own non-advancing guard only
 * sees one response at a time.
 */
function useGitlabPagedWalk<TRow>(
  readPage: PageReader<TRow>,
  enabled: boolean,
  disabledFailure: TriageSourceFailureV1,
  options: Readonly<{ retainOnRefresh?: boolean; retainAcrossLeave?: boolean; active?: boolean }> = {},
): GitlabPagedControllerV1<TRow> & Readonly<{
  updateRows: (update: (rows: readonly TRow[]) => readonly TRow[]) => void;
}> {
  const [state, dispatch] = useReducer(
    gitlabPagedReducer<TRow>,
    undefined,
    gitlabPagedInitialState<TRow>,
  );
  const { active, activeSignal } = useTabPanelActivity();
  const interval = useRef<AbortSignal | null>(null);
  const requested = useRef<Set<string>>(new Set());
  /**
   * Monotonic across the panel's whole life, never derived from the reducer.
   *
   * A refresh resets the reducer, so a token read back from state would restart
   * at a value an in-flight request already holds — and that request's result
   * would then be accepted into the walk it was meant to replace.
   */
  const nextToken = useRef(0);
  /**
   * Whether this panel holds settled pages its next active interval may keep.
   *
   * It describes the WALK, not the request in flight over it. A later page that
   * failed, or one abandoned when the reader left, says nothing about the pages
   * already read; only a cold restart discards them. Conflating the two threw
   * away every accepted page as soon as one continuation went wrong.
   */
  const settledWalk = useRef(false);
  /**
   * The continuation of the request in flight, when it has one.
   *
   * A position that was requested but never read must be released — from the
   * admission set and from the reducer's `pending` — or the reader is left
   * looking at a control that can no longer reach it.
   */
  const inFlightContinuation = useRef<string | null>(null);

  const runPage = useCallback(async (
    token: number,
    continuation: string | null,
    pageSignal: AbortSignal,
    startKind: 'requestStarted' | 'refreshStarted' = 'requestStarted',
  ): Promise<void> => {
    inFlightContinuation.current = continuation;
    dispatch({ kind: startKind, token });
    const outcome = await readPage(continuation, pageSignal);
    if (pageSignal.aborted) return;
    inFlightContinuation.current = null;
    if (outcome.kind === 'failed') {
      // Only a position this walk actually consumed may be refused a second
      // time. A page that failed was never read, and the reader is looking at an
      // enabled control for it.
      if (continuation !== null) requested.current.delete(continuation);
      dispatch({ kind: 'pageFailed', token, failure: outcome.failure });
      return;
    }
    settledWalk.current = true;
    dispatch({ kind: 'pageSettled', token, page: outcome.page });
  }, [readPage]);

  const startWalk = useCallback((
    pageSignal: AbortSignal,
    retainLastKnownGood: boolean,
  ): void => {
    requested.current = new Set();
    inFlightContinuation.current = null;
    if (!retainLastKnownGood) {
      settledWalk.current = false;
      dispatch({ kind: 'panelLeft' });
    }
    nextToken.current += 1;
    if (enabled) {
      void runPage(
        nextToken.current,
        null,
        pageSignal,
        retainLastKnownGood ? 'refreshStarted' : 'requestStarted',
      );
      return;
    }
    // A plane with nothing to address settles as unavailable NAMING itself,
    // never as an idle or empty panel: the reader is owed the difference between
    // "no rows" and "we had no route to ask".
    const token = nextToken.current;
    dispatch({ kind: retainLastKnownGood ? 'refreshStarted' : 'requestStarted', token });
    dispatch({ kind: 'pageFailed', token, failure: disabledFailure });
  }, [disabledFailure, enabled, runPage]);

  useEffect(() => {
    // A plane's first request is issued here — when its tab becomes active — and
    // never on mount of the detail surface.
    if (!active || options.active === false) return undefined;
    interval.current = activeSignal;
    const retained = options.retainAcrossLeave === true && settledWalk.current;
    // A retaining panel returns to the pages the reader already loaded and to
    // the cursor that follows them. Re-reading page one here would discard the
    // later files §4.6 says this tab keeps, and would repeat provider work.
    if (!retained) startWalk(activeSignal, false);
    return () => {
      interval.current = null;
      if (options.retainAcrossLeave === true && settledWalk.current) {
        // The interval's signal aborted whatever was in flight, so its result
        // can never arrive: release the position it was reading and stop the
        // walk waiting for it, without touching the pages that settled.
        const abandoned = inFlightContinuation.current;
        if (abandoned !== null) requested.current.delete(abandoned);
        inFlightContinuation.current = null;
        dispatch({ kind: 'walkAbandoned' });
        return;
      }
      requested.current = new Set();
      inFlightContinuation.current = null;
      dispatch({ kind: 'panelLeft' });
    };
  }, [active, activeSignal, options.active, options.retainAcrossLeave, startWalk]);

  const loadMore = useCallback(() => {
    const pageSignal = interval.current;
    const next = state.continuation;
    if (!state.canLoadMore || state.pending || next === null || pageSignal === null) return;
    if (requested.current.has(next)) return;
    requested.current.add(next);
    nextToken.current += 1;
    void runPage(nextToken.current, next, pageSignal);
  }, [runPage, state.canLoadMore, state.continuation, state.pending]);

  const refresh = useCallback(() => {
    const pageSignal = interval.current;
    if (pageSignal === null || state.pending) return;
    startWalk(pageSignal, options.retainOnRefresh === true);
  }, [options.retainOnRefresh, startWalk, state.pending]);

  const updateRows = useCallback((update: (rows: readonly TRow[]) => readonly TRow[]) => {
    dispatch({ kind: 'updateRows', update });
  }, []);
  return useMemo(() => ({ state, loadMore, refresh, updateRows }), [loadMore, refresh, state, updateRows]);
}

type PagedResultShape<TRow> = Readonly<{
  rows: readonly TRow[];
  omittedRowCount: number;
  projectionTruncated: boolean;
  incomplete?: 'pagination';
  continuation?: string;
}>;

function toPage<TRow>(result: PagedResultShape<TRow>): GitlabPagedPageV1<TRow> {
  return {
    rows: result.rows,
    omittedRowCount: result.omittedRowCount,
    projectionTruncated: result.projectionTruncated,
    continuation: result.continuation ?? null,
    incomplete: result.incomplete ?? null,
  };
}

/* --------------------------------------------------------------------- notes */

/**
 * The notes walk of whichever kind is mounted.
 *
 * The window differs by kind because the two tabs declare different windows: a
 * merge request's Activity mounts 36 notes beside its event sources, and an
 * issue's Comments tab mounts 32. That is a declared reader window, not a
 * provider difference, so it is chosen here rather than inside the Action.
 */
export function useGitlabNotes(
  input: TriageDetailSurfaceInputV1,
): GitlabPagedControllerV1<GitlabProjectedNoteRowV1> {
  const action = useMemo(
    () => ({ pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_TRIAGE_DETAIL_ACTION_IDS.listNotes }),
    [],
  );
  const { execute } = useExecutePluginAction(action);
  const { instance, localRef } = useTriageDetailRequest(input);
  const routingToken = useGitlabRoutingToken(input);
  const limit = localRef.kindId === 'issue'
    ? GITLAB_ISSUE_NOTES_PAGE_SIZE_V1
    : GITLAB_MERGE_REQUEST_NOTES_PAGE_SIZE_V1;

  const readPage: PageReader<GitlabProjectedNoteRowV1> = useCallback(async (
    continuation,
    signal,
  ) => {
    const execution = await execute({
      v: 1,
      instance,
      localRef,
      routingToken: routingToken ?? '',
      limit,
      ...(continuation === null ? {} : { continuation }),
    }, { signal }) as ExecuteResult;
    if (execution.status !== 'success') {
      return {
        kind: 'failed' as const,
        failure: dispatchFailure(execution, 'gitlab-detail-read-failed'),
      };
    }
    const parsed = GitlabNotesResultV1Schema.safeParse(execution.result);
    if (!parsed.success) return { kind: 'failed' as const, failure: UNREADABLE_RESULT };
    if (parsed.data.kind === 'unavailable') {
      return { kind: 'failed' as const, failure: dispatchFailure(execution, 'gitlab-detail-read-failed', parsed.data.failure) };
    }
    return { kind: 'page' as const, page: toPage(parsed.data) };
  }, [execute, instance, limit, localRef, routingToken]);

  return useGitlabPagedWalk(readPage, routingToken !== null, ROUTE_UNAVAILABLE);
}

/* ------------------------------------------------------------ activity events */

/**
 * One activity event source's own walk.
 *
 * The Activity panel mounts three of these plus the notes walk, and each holds
 * its own cursor. Sharing one would advance label events because the reader
 * asked for more state events, and the union would then be missing rows nobody
 * skipped on purpose.
 */
export function useGitlabActivityEvents(
  input: TriageDetailSurfaceInputV1,
  source: GitlabActivityEventSourceV1,
): GitlabPagedControllerV1<GitlabProjectedActivityEventRowV1> {
  const action = useMemo(
    () => ({
      pluginId: GITLAB_PLUGIN_ID,
      localId: GITLAB_TRIAGE_DETAIL_ACTION_IDS.listActivityEvents,
    }),
    [],
  );
  const { execute } = useExecutePluginAction(action);
  const { instance, localRef } = useTriageDetailRequest(input);
  const routingToken = useGitlabRoutingToken(input);
  const limit = localRef.kindId === 'issue'
    ? GITLAB_ISSUE_EVENTS_PAGE_SIZE_V1
    : GITLAB_MERGE_REQUEST_EVENTS_PAGE_SIZE_V1;

  const readPage: PageReader<GitlabProjectedActivityEventRowV1> = useCallback(async (
    continuation,
    signal,
  ) => {
    const execution = await execute({
      v: 1,
      instance,
      localRef,
      routingToken: routingToken ?? '',
      eventSource: source,
      limit,
      ...(continuation === null ? {} : { continuation }),
    }, { signal }) as ExecuteResult;
    if (execution.status !== 'success') {
      return {
        kind: 'failed' as const,
        failure: dispatchFailure(execution, 'gitlab-detail-read-failed'),
      };
    }
    const parsed = GitlabActivityEventsResultV1Schema.safeParse(execution.result);
    if (!parsed.success) return { kind: 'failed' as const, failure: UNREADABLE_RESULT };
    if (parsed.data.kind === 'unavailable') {
      return { kind: 'failed' as const, failure: dispatchFailure(execution, 'gitlab-detail-read-failed', parsed.data.failure) };
    }
    return { kind: 'page' as const, page: toPage(parsed.data) };
  }, [execute, instance, limit, localRef, routingToken, source]);

  return useGitlabPagedWalk(readPage, routingToken !== null, ROUTE_UNAVAILABLE);
}

/* --------------------------------------------------------------- discussions */

export type GitlabDiscussionsControllerV1 = GitlabPagedControllerV1<GitlabProjectedDiscussionRowV1> & Readonly<{
  applyConfirmedResolution: (discussion: GitlabConfirmedDiscussionV1) => void;
}>;

export function useGitlabDiscussions(
  input: TriageDetailSurfaceInputV1,
): GitlabDiscussionsControllerV1 {
  const action = useMemo(
    () => ({
      pluginId: GITLAB_PLUGIN_ID,
      localId: GITLAB_TRIAGE_DETAIL_ACTION_IDS.listDiscussions,
    }),
    [],
  );
  const { execute } = useExecutePluginAction(action);
  const { instance, localRef } = useTriageDetailRequest(input);
  const routingToken = useGitlabRoutingToken(input);

  const readPage: PageReader<GitlabProjectedDiscussionRowV1> = useCallback(async (
    continuation,
    signal,
  ) => {
    const execution = await execute({
      v: 1,
      instance,
      localRef,
      routingToken: routingToken ?? '',
      limit: GITLAB_DISCUSSIONS_PAGE_SIZE_V1,
      ...(continuation === null ? {} : { continuation }),
    }, { signal }) as ExecuteResult;
    if (execution.status !== 'success') {
      return {
        kind: 'failed' as const,
        failure: dispatchFailure(execution, 'gitlab-detail-read-failed'),
      };
    }
    const parsed = GitlabDiscussionsResultV1Schema.safeParse(execution.result);
    if (!parsed.success) return { kind: 'failed' as const, failure: UNREADABLE_RESULT };
    if (parsed.data.kind === 'unavailable') {
      return { kind: 'failed' as const, failure: dispatchFailure(execution, 'gitlab-detail-read-failed', parsed.data.failure) };
    }
    return { kind: 'page' as const, page: toPage(parsed.data) };
  }, [execute, instance, localRef, routingToken]);

  const { state, loadMore, refresh, updateRows } = useGitlabPagedWalk(readPage, routingToken !== null, ROUTE_UNAVAILABLE);
  const applyConfirmedResolution = useCallback(({ id, resolved }: GitlabConfirmedDiscussionV1) => {
    updateRows(rows => {
      const row = rows.find(row => row.id === id);
      return row === undefined || row.resolved === resolved
        ? rows
        : rows.map(candidate => candidate === row ? { ...candidate, resolved } : candidate);
    });
  }, [updateRows]);
  return useMemo(() => ({ state, loadMore, refresh, applyConfirmedResolution }), [state, loadMore, refresh, applyConfirmedResolution]);
}

/* ------------------------------------------------------------------- changes */

export type GitlabChangesControllerV1 = GitlabPagedControllerV1<GitlabProjectedChangedFileRowV1>;

/** The `/diffs` walk: each row carries GitLab's own per-file evidence (and its line counts where the patch is whole). */
export function useGitlabChanges(
  input: TriageDetailSurfaceInputV1,
): GitlabChangesControllerV1 {
  const action = useMemo(
    () => ({ pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_TRIAGE_DETAIL_ACTION_IDS.listChanges }),
    [],
  );
  const { execute } = useExecutePluginAction(action);
  const { instance, localRef } = useTriageDetailRequest(input);
  const routingToken = useGitlabRoutingToken(input);

  const readPage: PageReader<GitlabProjectedChangedFileRowV1> = useCallback(async (
    continuation,
    signal,
  ) => {
    const execution = await execute({
      v: 1,
      instance,
      localRef,
      routingToken: routingToken ?? '',
      limit: GITLAB_CHANGES_PAGE_SIZE_V1,
      ...(continuation === null ? {} : { continuation }),
    }, { signal }) as ExecuteResult;
    if (execution.status !== 'success') {
      return {
        kind: 'failed' as const,
        failure: dispatchFailure(execution, 'gitlab-detail-read-failed'),
      };
    }
    const parsed = GitlabChangesResultV1Schema.safeParse(execution.result);
    if (!parsed.success) return { kind: 'failed' as const, failure: UNREADABLE_RESULT };
    if (parsed.data.kind === 'unavailable') {
      return { kind: 'failed' as const, failure: dispatchFailure(execution, 'gitlab-detail-read-failed', parsed.data.failure) };
    }
    if (parsed.data.kind !== 'changes') return { kind: 'failed' as const, failure: UNREADABLE_RESULT };
    return { kind: 'page' as const, page: toPage(parsed.data) };
  }, [execute, instance, localRef, routingToken]);

  return useGitlabPagedWalk(
    readPage,
    routingToken !== null,
    ROUTE_UNAVAILABLE,
    { retainOnRefresh: true, retainAcrossLeave: true },
  );
}

/* --------------------------------------------------------------- raw diff */

export type GitlabRawDiffStateV1 =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{ kind: 'loading' }>
  | Readonly<{ kind: 'ready'; text: string; truncated: boolean }>
  | Readonly<{ kind: 'unavailable'; failure: TriageSourceFailureV1 }>;

/**
 * The explicit raw-evidence reader. Unlike the structured `/diffs` walk it does
 * nothing when the panel activates; `load` is the named user request §4.6a
 * requires. The active panel signal supplies cancellation on tab leave, and
 * refreshing releases the shared result so the open file can request it again.
 */
export function useGitlabRawDiff(
  input: TriageDetailSurfaceInputV1,
): Readonly<{ state: GitlabRawDiffStateV1; load: () => void; reset: () => void }> {
  const action = useMemo(
    () => ({ pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_TRIAGE_DETAIL_ACTION_IDS.readRawDiff }),
    [],
  );
  const { execute } = useExecutePluginAction(action);
  const { instance, localRef } = useTriageDetailRequest(input);
  const routingToken = useGitlabRoutingToken(input);
  const { active, activeSignal } = useTabPanelActivity();
  const [state, setState] = useState<GitlabRawDiffStateV1>({ kind: 'idle' });
  const inFlight = useRef<AbortController | null>(null);
  const reset = useCallback(() => {
    inFlight.current?.abort();
    inFlight.current = null;
    setState({ kind: 'idle' });
  }, []);

  useEffect(() => {
    if (!active) reset();
  }, [active, reset]);

  const load = useCallback(() => {
    if (!active || activeSignal.aborted || inFlight.current !== null) return;
    if (routingToken === null) {
      setState({ kind: 'unavailable', failure: ROUTE_UNAVAILABLE });
      return;
    }
    const request = new AbortController();
    const leave = () => request.abort();
    inFlight.current = request;
    activeSignal.addEventListener('abort', leave, { once: true });
    setState({ kind: 'loading' });
    void (async () => {
      const execution = await execute({
        v: 1,
        instance,
        localRef,
        routingToken,
      }, { signal: request.signal }) as ExecuteResult;
      activeSignal.removeEventListener('abort', leave);
      if (inFlight.current === request) inFlight.current = null;
      if (request.signal.aborted) return;
      if (execution.status !== 'success') {
        setState({
          kind: 'unavailable',
          failure: dispatchFailure(execution, 'gitlab-raw-diff-read-failed'),
        });
        return;
      }
      const parsed = GitlabRawDiffResultV1Schema.safeParse(execution.result);
      if (!parsed.success) {
        setState({ kind: 'unavailable', failure: UNREADABLE_RESULT });
        return;
      }
      if (parsed.data.kind === 'unavailable') {
        setState({ kind: 'unavailable', failure: dispatchFailure(execution, 'gitlab-detail-read-failed', parsed.data.failure) });
        return;
      }
      setState({
        kind: 'ready',
        text: parsed.data.text,
        truncated: parsed.data.truncated,
      });
    })();
  }, [active, activeSignal, execute, instance, localRef, routingToken]);

  return useMemo(() => ({ state, load, reset }), [load, reset, state]);
}

/* ----------------------------------------------------------------- pipelines */

export type GitlabPipelinesRollupV1 = Readonly<{
  failingCount?: number;
  runningCount?: number;
  passingCount?: number;
  rollupPipelineId?: string;
}>;

export type GitlabPipelinesControllerV1 = GitlabPagedControllerV1<GitlabProjectedPipelineRowV1>
  & Readonly<{ rollup: GitlabPipelinesRollupV1; currentRollup: GitlabPipelinesRollupV1 | 'empty' | null }>;

/**
 * The pipeline walk plus the rollup of its newest pipeline.
 *
 * The rollup belongs to the FIRST page: it describes the newest pipeline, and a
 * later page holds older ones. A page appended by `Show more` therefore never
 * overwrites it — doing so would relabel the tab's headline with the rollup of a
 * pipeline from last week.
 */
export function useGitlabPipelines(
  input: TriageDetailSurfaceInputV1,
  mounted?: Readonly<{ active: boolean; headSha: string | null }>,
): GitlabPipelinesControllerV1 {
  const action = useMemo(
    () => ({ pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_TRIAGE_DETAIL_ACTION_IDS.listPipelines }),
    [],
  );
  const { execute } = useExecutePluginAction(action);
  const { instance, localRef } = useTriageDetailRequest(input);
  const routingToken = useGitlabRoutingToken(input);
  const [first, setFirst] = useState<Readonly<{
    rollup: GitlabPipelinesRollupV1;
    page: GitlabPagedPageV1<GitlabProjectedPipelineRowV1> | null;
  }>>({ rollup: {}, page: null });
  const headSha = mounted?.headSha ?? null;

  const readPage: PageReader<GitlabProjectedPipelineRowV1> = useCallback(async (
    continuation,
    signal,
  ) => {
    const execution = await execute({
      v: 1,
      instance,
      localRef,
      routingToken: routingToken ?? '',
      limit: GITLAB_PIPELINES_PAGE_SIZE_V1,
      ...(continuation !== null ? { continuation } : headSha === null ? {} : { headSha }),
    }, { signal }) as ExecuteResult;
    if (execution.status !== 'success') {
      return {
        kind: 'failed' as const,
        failure: dispatchFailure(execution, 'gitlab-detail-read-failed'),
      };
    }
    const parsed = GitlabPipelinesResultV1Schema.safeParse(execution.result);
    if (!parsed.success) return { kind: 'failed' as const, failure: UNREADABLE_RESULT };
    if (parsed.data.kind === 'unavailable') {
      return { kind: 'failed' as const, failure: dispatchFailure(execution, 'gitlab-detail-read-failed', parsed.data.failure) };
    }
    const page = toPage(parsed.data);
    if (continuation === null && !signal.aborted) {
      const { failingCount, runningCount, passingCount, rollupPipelineId } = parsed.data;
      setFirst({ page, rollup: {
        ...(failingCount === undefined ? {} : { failingCount }),
        ...(runningCount === undefined ? {} : { runningCount }),
        ...(passingCount === undefined ? {} : { passingCount }),
        ...(rollupPipelineId === undefined ? {} : { rollupPipelineId }),
      } });
    }
    return { kind: 'page' as const, page };
  }, [execute, headSha, instance, localRef, routingToken]);

  const controller = useGitlabPagedWalk(readPage, routingToken !== null, ROUTE_UNAVAILABLE, mounted === undefined
    ? {} : { active: mounted.active, retainAcrossLeave: true });
  return useMemo(() => {
    const { page, rollup } = first;
    const pipeline = controller.state.kind !== 'ready' || page === null ? null : selectGitlabCurrentPipeline({
      rows: page.rows, omittedRowCount: page.omittedRowCount, hasMore: page.continuation !== null || page.incomplete !== null,
    }, headSha);
    const currentRollup: GitlabPipelinesControllerV1['currentRollup'] = pipeline === 'empty' ? 'empty'
      : pipeline !== null && pipeline.id === rollup.rollupPipelineId ? rollup : null;
    return { ...controller, rollup, currentRollup };
  }, [controller, first, headSha]);
}

/* ----------------------------------------------------------------- approvals */

export type GitlabApprovalRulesViewV1 =
  | Readonly<{
    kind: 'available';
    rules: readonly GitlabProjectedApprovalRuleV1[];
    omittedRuleCount: number;
  }>
  | Readonly<{ kind: 'editionUnsupported' }>
  | Readonly<{ kind: 'unavailable'; failure: TriageSourceFailureV1 }>;

export type GitlabApprovalsViewV1 = Readonly<{
  approvalsRequired?: number;
  approvalsLeft?: number;
  approvedBy: readonly string[];
  userHasApproved?: boolean;
  userCanApprove?: boolean;
  rules: GitlabApprovalRulesViewV1;
  projectionTruncated: boolean;
}>;

export type GitlabApprovalsControllerV1 = Readonly<{
  state: GitlabReadStateV1<GitlabApprovalsViewV1>;
  refresh: () => void;
}>;

/**
 * Reads the approval surface for exactly as long as its panel is active.
 *
 * The two provider collections settle together because their rendered answer is
 * one state, so this plane is a single read rather than a walk. Leaving aborts
 * it and returns the panel to `loading`; a late result cannot publish into a
 * panel nobody is looking at.
 */
export function useGitlabApprovals(
  input: TriageDetailSurfaceInputV1,
  mounted?: Readonly<{ active: boolean }>,
): GitlabApprovalsControllerV1 {
  const action = useMemo(
    () => ({ pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_TRIAGE_DETAIL_ACTION_IDS.readApprovals }),
    [],
  );
  const { execute } = useExecutePluginAction(action);
  const { active, activeSignal } = useTabPanelActivity();
  const { instance, localRef } = useTriageDetailRequest(input);
  const routingToken = useGitlabRoutingToken(input);
  const [state, setState] = useState<GitlabReadStateV1<GitlabApprovalsViewV1>>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!active || mounted?.active === false) return undefined;
    // `attempt` is the reader's explicit refresh. It re-enters this effect,
    // which is the same code path the first read takes — there is no second read
    // owner and no automatic poll.
    void attempt;
    setState({ kind: 'loading' });
    if (routingToken === null) {
      setState({ kind: 'unavailable', failure: ROUTE_UNAVAILABLE });
      return undefined;
    }
    let left = false;
    void (async () => {
      const execution = await execute({
        v: 1,
        instance,
        localRef,
        routingToken,
      }, { signal: activeSignal }) as ExecuteResult;
      if (left || activeSignal.aborted) return;
      if (execution.status !== 'success') {
        setState({
          kind: 'unavailable',
          failure: dispatchFailure(execution, 'gitlab-detail-read-failed'),
        });
        return;
      }
      const parsed = GitlabApprovalsResultV1Schema.safeParse(execution.result);
      if (!parsed.success) {
        setState({ kind: 'unavailable', failure: UNREADABLE_RESULT });
        return;
      }
      if (parsed.data.kind === 'unavailable') {
        setState({ kind: 'unavailable', failure: dispatchFailure(execution, 'gitlab-detail-read-failed', parsed.data.failure) });
        return;
      }
      const { kind: _kind, ...view } = parsed.data;
      setState({ kind: 'ready', value: view as GitlabApprovalsViewV1 });
    })();
    return () => {
      left = true;
      if (mounted === undefined) setState({ kind: 'loading' });
    };
  }, [active, activeSignal, attempt, mounted?.active, execute, instance, localRef, routingToken, input.observation.sourceUpdatedAtMs]);

  const refresh = useCallback(() => {
    setAttempt((current) => current + 1);
  }, []);

  return useMemo(() => ({ state, refresh }), [refresh, state]);
}
