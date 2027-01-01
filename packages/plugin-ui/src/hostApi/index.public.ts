import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import { REVIEW_PUBLICATION_PREVIEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readReviewPublicationVerdictKindsV1, selectReviewPublicationRoundV1 } from '@happier-dev/protocol/reviews/reviewPublicationPreviewV1';
import { isPluginError } from '@happier-dev/plugin-sdk';
import type { PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import type { ResourceContent } from '@happier-dev/plugin-sdk/ui';
import type { ReviewCommentPublicationVerdictV1, ReviewPrRoundQualityV1, ReviewPublicationWalkthroughStopV1 } from '@happier-dev/plugin-sdk/reviews';
import type { ScmRevisionRangeV1 } from '@happier-dev/plugin-sdk/scm';

import { usePluginHostApi, usePluginHostApiResourceActive, usePluginHostApiResourceStore } from './context.js';
import { useOptionalHappierTabPanelActivityInternal } from '../presentation/navigation/Tabs.js';
import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';
import { usePluginHostReadiness, type PluginUiHostReadiness } from './readiness.public.js';
import { reviewDetailProjection, reviewDetailResourceReference } from './reviewDetailProjection.js';
export { reviewDetailResourceReference } from './reviewDetailProjection.js';
export { usePluginHostReadiness, type PluginUiHostReadiness } from './readiness.public.js';
import type {
  PluginUiResourceEntry,
  PluginUiResourceError,
  PluginUiResourceReference,
  PluginUiResourceSnapshot,
  PluginUiResourceProjection,
  PluginUiResourceProjectionSnapshot,
  PluginUiResourceRefreshOptions,
} from './resourceStore.js';
import {
  pluginUiResourceReferenceKey,
} from './resourceStore.js';

export type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
export { usePublishCurrentUiContext } from './currentUiContext.public.js';
export { readAlwaysOnOffer, type AlwaysOnOfferV1 } from './alwaysOnOffer.public.js';
export { useScmFileViewed, useScmFileViewedFile, useScmFileViewedStatus } from './scmFileViewed.public.js';
export function useScmIncludeCoAuthoredBy(): boolean {
  return useOptionalPluginUiPresentationHost()?.useScmIncludeCoAuthoredBy?.() === true;
}
export { useHostTaskShareSheet, type HostTaskShareRef, type HostTaskShareSheet } from './taskShareSheet.public.js';
export { useHostTaskOwnWork, type HostTaskOwnWork } from './taskOwnWork.public.js';
export { useHostSessionStartReadiness, useHostSessionStartSetupReadiness, type HostSessionStartMachine,
  type HostSessionStartReadiness, type HostSessionStartSetup, type HostSessionStartSetupBlock } from './sessionStartReadiness.public.js';
export { useHostPeopleDirectory, type HostPeopleDirectory, type HostPeopleDirectoryRequest, type HostPerson } from './peopleDirectory.public.js';
export { useHostChangedFilesDisplay, type HostChangedFilesDisplay, type HostChangedFilesTreeRow } from './changedFilesDisplay.public.js';
export { useFindSurfaceRegistration, type FindSurfaceRegistration } from './find.public.js';
export { useWidgetAreaPort, type PluginUiWidgetAreaPortV1 } from './widgetArea.public.js';
export { useHostDatabaseWorkbench, type HostDatabaseWorkbench, type HostDatabaseActivityResource, type HostDatabaseLastLook, type WorktreeServiceDatabaseTarget } from './databaseWorkbench.public.js';
export { useHostDeploymentInsights, type DeploymentInsightsPresentation } from './deploymentInsights.public.js';
export { useProjectRepositoryCatalogChanges } from './projectRepositoryCatalog.public.js';
export { resolveCollectionShownFields } from '../components/collectionColumnChoice.js';

export {
  usePluginHostApi,
  usePluginSurfaceActivity,
  usePluginSurfaceVisible,
  usePluginUiEphemeralSharedScope,
} from './context.js';
export {
  useReviewCommentProposalsForEntry,
  type ReviewCommentProposalQueryV1,
  type ReviewCommentProposalReadV1,
  type ReviewCommentProposalWithBodyV1,
} from './reviewCommentProposals.public.js';
export {
  useSessionState,
  useSessionStates,
  type SessionStateReadV1,
  type SessionStatesReadV1,
} from './sessionState.public.js';
export type {
  PluginUiEphemeralSharedScope,
  PluginUiEphemeralSharedValueLease,
} from './ephemeralSharedScope.public.js';
export {
  type ComposerHandle,
  type ComposerContentService,
  type ComposersService,
  useComposer,
  useComposerView,
} from '../composer/index.js';
export type {
  ComposerDecorationResultV1,
  ComposerDecorationSetV1,
  ComposerContentHandleV1,
  ComposerContentInspectRequestV1,
  ComposerContentInspectResultV1,
  ComposerContentPickMediaRequestV1,
  ComposerFocusResultV1,
  ComposerInputLockRequestV1,
  ComposerObserverV1,
  ComposerReadResultV1,
  ComposerRefV1,
  ComposerRequestOptions,
  ComposerSnapshotV1,
  ComposerTransactionResultV1,
  ComposerTransactionV1,
  ComposerViewStateV1,
} from '../composer/index.js';
export type {
  PluginUiResourceError,
  PluginUiResourceRefreshOptions,
  PluginUiResourceReference,
  PluginUiResourceSnapshot,
  PluginUiResourceProjection,
  PluginUiResourceProjectionSnapshot,
} from './resourceStore.js';
export {
  useExecutePluginAction,
  isPluginActionConfirmationDeclined,
  projectPluginActionRejectionV1,
  projectPluginActionControlExecutionV1,
  type PluginActionExecution,
  type PluginActionExecutionController,
  type PluginActionInput,
  type PluginActionInputFor,
  type PluginActionReference,
  type PluginActionResultFor,
} from './executeAction.js';

/**
 * The result of a plugin Resource read (§3.6).
 *
 * `resource` is the current independent-dimension snapshot. `refresh` re-reads
 * through the same canonical authority without clearing an admitted value,
 * and settles when that owner's refresh completes. Explicit recovery supersedes
 * an unresolved read by default; pass `{ supersede: false }` to queue instead.
 */
export type PluginUiResourceResult = Readonly<{
  resource: PluginUiResourceSnapshot;
  refresh: (options?: PluginUiResourceRefreshOptions) => Promise<void>;
}>;

export type PluginUiResourceOptions = Readonly<{ enabled?: boolean }>;

function usePluginResourceBinding(
  resource: PluginUiResourceReference,
  options?: PluginUiResourceOptions,
) {
  const resourceStore = usePluginHostApiResourceStore();
  const surfaceActive = usePluginHostApiResourceActive();
  const panelActivity = useOptionalHappierTabPanelActivityInternal();
  const active = surfaceActive && (panelActivity?.active ?? true);
  const enabled = options?.enabled !== false;
  const machineBound = typeof resource === 'string' || !('hostRead' in resource);
  const readiness = usePluginHostReadiness(machineBound && (resourceStore.requiresMachine?.(resource) ?? true));
  // The store owns bare-id normalization because it alone knows the mounted
  // plugin identity. The hook only stabilizes the author-facing spelling.
  const resourceKey = pluginUiResourceReferenceKey(resource, null);
  const entry = useMemo<PluginUiResourceEntry>(
    () => resourceStore.getEntry(resource),
    [resourceStore, resourceKey],
  );
  const refresh = useCallback(async (options?: PluginUiResourceRefreshOptions) => {
    if (!enabled || !active || readiness.pending || readiness.ready === false) return;
    await entry.refresh({ ...options, supersede: options?.supersede ?? true });
  }, [entry, enabled, active, readiness.pending, readiness.ready]);
  return { entry, enabled, active, readiness, refresh };
}

function usePluginResourceReadinessPresentation<T>({ pending, ready, cause }: PluginUiHostReadiness) {
  return useMemo(() => {
    let previous: PluginUiResourceProjectionSnapshot<T> | undefined;
    let presented: PluginUiResourceProjectionSnapshot<T> | undefined;
    return (state: PluginUiResourceProjectionSnapshot<T>): PluginUiResourceProjectionSnapshot<T> => {
      // A selector may return the whole snapshot. Repeated external-store reads
      // must retain its presentation identity until a source dimension changes.
      if (state === previous && presented !== undefined) return presented;
      if (pending) {
        const { error: _error, ...retained } = state;
        presented = Object.freeze({ ...retained, pending: state.value === undefined ? 'initial' : 'refresh' });
      } else if (ready === false) {
        presented = Object.freeze({
          ...state,
          pending: 'idle',
          freshness: state.value === undefined ? 'unknown' : 'stale',
          // Preserve the host's method-unavailability classification even when
          // readiness prevents dispatch, so consumers can use their Account read.
          error: Object.freeze({
            code: 'unavailable',
            ...(cause === undefined ? {} : { readinessCause: cause }),
            message: 'Resource execution is unavailable',
            diagnostics: Object.freeze(['host_api_method_unavailable:readResource']),
          }),
        });
      } else {
        presented = state;
      }
      previous = state;
      return presented;
    };
  }, [pending, ready, cause]);
}

function usePluginResourceResult(
  resource: PluginUiResourceReference,
  live: boolean,
  options?: PluginUiResourceOptions,
): PluginUiResourceResult {
  const { entry, enabled, active, readiness, refresh } = usePluginResourceBinding(resource, options);
  const present = usePluginResourceReadinessPresentation<ResourceContent>(readiness);
  const subscribe = useCallback(
    (listener: () => void) => enabled && active && !readiness.pending && readiness.ready !== false ? entry.subscribe(listener, live) : () => {},
    [entry, live, enabled, active, readiness.pending, readiness.ready, readiness.revision],
  );
  const state = useSyncExternalStore(subscribe, entry.getSnapshot, entry.getSnapshot);
  const presented = present(state);

  return useMemo(() => ({ resource: presented, refresh }), [refresh, presented]);
}

export type PluginUiResourceProjectionResult<T> = Readonly<{
  value: T;
  /** Reads the same admitted projection synchronously, without acquiring or subscribing again. */
  getSnapshot(): T;
  refresh(options?: PluginUiResourceRefreshOptions): Promise<void>;
}>;

/**
 * Share one decoded model on admitted snapshot demand, then observe selected facts.
 * Keep the projection descriptor stable across consumers. Select a retained leaf
 * or scalar: selected values use Object.is, including for subscription delivery.
 */
export function useLivePluginResourceProjection<T, Selected>(
  resource: PluginUiResourceReference,
  projection: PluginUiResourceProjection<T>,
  selector: (snapshot: PluginUiResourceProjectionSnapshot<T>) => Selected,
  options?: PluginUiResourceOptions,
): PluginUiResourceProjectionResult<Selected> {
  const { entry, enabled, active, readiness, refresh } = usePluginResourceBinding(resource, options);
  const present = usePluginResourceReadinessPresentation<T>(readiness);
  const selected = useMemo(
    () => entry.select(projection, snapshot => selector(present(snapshot))),
    [entry, projection, present, selector],
  );
  // React compares the current selection on delivery. Keep demand tied to the Resource binding.
  const subscribe = useCallback(
    (listener: () => void) => enabled && active && !readiness.pending && readiness.ready !== false
      ? entry.subscribe(listener, true) : () => {},
    [entry, enabled, active, readiness.pending, readiness.ready, readiness.revision],
  );
  const value = useSyncExternalStore(subscribe, selected.getSnapshot, selected.getSnapshot);
  return useMemo(() => ({ value, getSnapshot: selected.getSnapshot, refresh }), [value, selected, refresh]);
}

type PublicationVerdictKind = ReviewCommentPublicationVerdictV1['kind'];
const FULL_REVIEW_VERDICTS = readReviewPublicationVerdictKindsV1(undefined);

type ReviewPublicationEvidence = Readonly<{ supportedVerdicts: readonly PublicationVerdictKind[] }> & (
  | Readonly<{ status: 'current'; roundOrdinal: number; reviewedHead: string; blockedReason?: undefined;
      quality?: ReviewPrRoundQualityV1; range?: ScmRevisionRangeV1; walkthrough?: readonly ReviewPublicationWalkthroughStopV1[] }>
  | Readonly<{ status: 'moved'; roundOrdinal: number; reviewedHead: string; blockedReason: 'reviewMoved'; quality?: undefined; range?: undefined; walkthrough?: undefined }>
  | Readonly<{ status: 'unknown'; roundOrdinal: number | undefined; reviewedHead?: string; blockedReason?: 'reviewHeadUnknown' | 'reviewRoundUnavailable' | 'selectionUnavailable';
      quality?: undefined; range?: undefined; walkthrough?: undefined }>
);

function useReviewDetailEvidence(reviewId: string | undefined, roundOrdinal: number | undefined, includeWalkthrough?: false) {
  return useLivePluginResourceProjection(
    reviewDetailResourceReference(reviewId ?? '', roundOrdinal, includeWalkthrough),
    reviewDetailProjection,
    snapshot => snapshot.freshness === 'fresh' ? snapshot.value : undefined,
    { enabled: reviewId !== undefined && roundOrdinal !== undefined },
  ).value;
}

/** Use the newest captured round that matches the observed PR head, starting from its admitted binding. */
export function useHappierReviewPublicationEvidence(
  reviewId: string | undefined,
  roundOrdinal: number | undefined,
  observedHead: string | undefined,
  options?: Readonly<{ includeWalkthrough?: false }>,
): ReviewPublicationEvidence {
  const detail = useReviewDetailEvidence(reviewId, roundOrdinal, options?.includeWalkthrough);
  const boundHead = detail?.roundRevision?.reviewedHead;
  const boundRevision = detail?.roundRevision;
  const roundRevisions = detail?.roundRevisions;
  const { match, latest } = useMemo(() => {
    if (!observedHead || roundOrdinal === undefined) return {};
    const rounds = roundRevisions ?? (boundRevision ? [{ ...boundRevision, ordinal: boundRevision.roundOrdinal }] : []);
    return { match: selectReviewPublicationRoundV1(rounds, roundOrdinal, observedHead), latest: selectReviewPublicationRoundV1(rounds, roundOrdinal) };
  }, [boundRevision, observedHead, roundOrdinal, roundRevisions]);
  const matchingOrdinal = match?.ordinal;
  const range = match?.range;
  const newerOrdinal = matchingOrdinal !== roundOrdinal ? matchingOrdinal : undefined;
  // The head list uses the open Review body. Only the matching newer round needs its exact score and saved walkthrough.
  const newerDetail = useReviewDetailEvidence(reviewId, newerOrdinal, options?.includeWalkthrough);
  const evidence = newerOrdinal === undefined ? detail : newerDetail;
  return useMemo(() => {
    if (reviewId === undefined || roundOrdinal === undefined) return { status: 'unknown', roundOrdinal, supportedVerdicts: FULL_REVIEW_VERDICTS };
    const boundVerdicts = readReviewPublicationVerdictKindsV1(boundRevision?.range);
    if (!observedHead) return { status: 'unknown', roundOrdinal, reviewedHead: boundHead, supportedVerdicts: boundVerdicts };
    if (matchingOrdinal !== undefined) return { status: 'current', roundOrdinal: matchingOrdinal, reviewedHead: observedHead,
      supportedVerdicts: readReviewPublicationVerdictKindsV1(range),
      range, quality: evidence?.roundQuality, walkthrough: evidence?.roundWalkthrough?.stops };
    if (latest) return { status: 'moved', roundOrdinal: latest.ordinal, reviewedHead: latest.reviewedHead, blockedReason: 'reviewMoved',
      supportedVerdicts: readReviewPublicationVerdictKindsV1(latest.range) };
    return { status: 'unknown', roundOrdinal, blockedReason: 'reviewHeadUnknown', supportedVerdicts: FULL_REVIEW_VERDICTS };
  }, [reviewId, roundOrdinal, observedHead, matchingOrdinal, latest, boundHead, boundRevision?.range, range, evidence?.roundQuality, evidence?.roundWalkthrough]);
}

type PublicationPreviewResult = PluginActionResultById[typeof REVIEW_PUBLICATION_PREVIEW_ACTION_ID_V1];

/** Publication sheets borrow the same read as headless callers. Draft keystrokes stay local. */
export function useHappierReviewPublicationPreview(
  reviewId: string | undefined,
  roundOrdinal: number | undefined,
  headRevision: string | undefined,
  pullRequestUrl: string | undefined,
  commentIds: readonly string[],
): ReviewPublicationEvidence & Readonly<{ findings?: PublicationPreviewResult['findings']; errorCode?: string }> {
  const host = usePluginHostApi();
  const active = usePluginHostApiResourceActive();
  // The addressed Review observation invalidates this read as its published evidence changes.
  const detail = useReviewDetailEvidence(reviewId, roundOrdinal, false);
  const scope = useMemo(() => active && host && reviewId && roundOrdinal !== undefined && headRevision && pullRequestUrl && detail
    ? { host, reviewId, roundOrdinal, headRevision, pullRequestUrl, detail, commentIds }
    : undefined, [active, host, reviewId, roundOrdinal, headRevision, pullRequestUrl, detail, commentIds]);
  const [read, setRead] = useState<Readonly<{
    scope: NonNullable<typeof scope>;
    outcome: Readonly<{ result: PublicationPreviewResult }> | Readonly<{ errorCode?: string }>;
  }>>();
  useEffect(() => {
    if (!scope) return;
    const controller = new AbortController();
    const { host: actionHost, reviewId: exactReviewId, roundOrdinal: exactRound, headRevision: exactHead, pullRequestUrl: exactUrl } = scope;
    void actionHost.executeAction(REVIEW_PUBLICATION_PREVIEW_ACTION_ID_V1, {
      reviewId: exactReviewId, roundOrdinal: exactRound, headRevision: exactHead, pullRequestUrl: exactUrl, commentIds: [...scope.commentIds],
    }, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setRead({ scope, outcome: { result } });
    }, error => {
      if (!controller.signal.aborted) setRead({ scope, outcome: { errorCode: isPluginError(error) ? error.code : undefined } });
    });
    return () => controller.abort();
  }, [scope]);
  return useMemo(() => {
    const outcome = read?.scope === scope ? read?.outcome : undefined;
    if (outcome && 'result' in outcome) {
      const { result } = outcome;
      return { status: result.status, roundOrdinal: result.roundOrdinal, reviewedHead: result.reviewedHead,
        supportedVerdicts: result.supportedVerdicts, range: result.range, walkthrough: result.walkthrough, findings: result.findings,
        quality: result.quality ? { ...result.quality, roundOrdinal: result.roundOrdinal } : undefined };
    }
    const reviewedHead = detail?.roundRevision?.reviewedHead;
    const supportedVerdicts = readReviewPublicationVerdictKindsV1(detail?.roundRevision?.range);
    const errorCode = outcome?.errorCode;
    if (errorCode === 'review_publication_head_moved' && roundOrdinal !== undefined && reviewedHead) {
      return { status: 'moved', roundOrdinal, reviewedHead, blockedReason: 'reviewMoved', supportedVerdicts, errorCode };
    }
    if (errorCode === 'review_publication_round_unavailable' && reviewedHead) {
      return { status: 'unknown', roundOrdinal, reviewedHead, supportedVerdicts, blockedReason: 'reviewRoundUnavailable', errorCode };
    }
    if (errorCode === 'review_publication_selection_unavailable') {
      return { status: 'unknown', roundOrdinal, reviewedHead, supportedVerdicts, blockedReason: 'selectionUnavailable', errorCode };
    }
    return { status: 'unknown', roundOrdinal, reviewedHead, supportedVerdicts,
      blockedReason: reviewId && headRevision ? 'reviewHeadUnknown' : undefined, errorCode };
  }, [detail, headRevision, read, reviewId, roundOrdinal, scope]);
}

/** Read/refresh the current Resource snapshot without opening a watch. */
export function usePluginResource(resource: PluginUiResourceReference, options?: PluginUiResourceOptions): PluginUiResourceResult {
  return usePluginResourceResult(resource, false, options);
}

/**
 * Read/refresh and observe a dynamic Resource through the mounted host adapter.
 * A host that does not advertise `watchResource` remains a truthful snapshot
 * source (`subscription: 'unsupported'`); this hook never falls back to polling.
 */
export function useLivePluginResource(resource: PluginUiResourceReference, options?: PluginUiResourceOptions): PluginUiResourceResult {
  return usePluginResourceResult(resource, true, options);
}
