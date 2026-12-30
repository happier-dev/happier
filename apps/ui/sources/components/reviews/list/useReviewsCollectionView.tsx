import * as React from 'react';
import { useDestinationPresentation } from '@/components/appShell/workspace/destinationInstanceContext';
import { reviewStateLabel } from './reviewStateLabel';
import { useReviewWaits } from './useReviewWaits';
import type { CollectionConditionBindings, HappierCollectionConditionValuePicker } from '@happier-dev/plugin-ui/components';
import { useHappierSearchDisclosure } from '@happier-dev/plugin-ui/presentation';
import { createDefaultCollectionSpaceV1, getDefaultCollectionSpaceIdV1, type CollectionSpaceV1 } from '@happier-dev/protocol/collections/spaces/collectionSpacesV1';
import type {
  EntityDragScopeV1,
  EntityDropAdmissionV1,
  EntityDropEffectV1,
  EntityDropOutcomeV1,
} from '@happier-dev/protocol/plugins/ui';
import { entityDragScopesEqualV1 } from '@happier-dev/protocol/plugins/ui';
import { isJsonObject, sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
  DEFAULT_REVIEW_LIST_FILTER_V1,
  ReviewListFilterV1Schema,
  reviewListFilterFieldsV1,
  type ReviewListFilterV1,
} from '@happier-dev/protocol/reviews/reviewListFilterV1';
import type {
  ReviewListItemV1,
  ReviewListRequestV1,
} from '@happier-dev/protocol/reviews/reviewListV1';
import { ReviewArtifactHeaderV1Schema, type ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { ResourceSpaceMembershipMutationV1 } from '@happier-dev/protocol/collections/spaces/resourceSpaceMembershipV1';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useArtifactTitleProjections, useOpenedArtifactHeaderProjections } from '@/components/artifacts/useArtifactTitleProjections';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { COLLECTION_SPACE_KIND_PRESENTATION } from '@/components/settings/session/collectionSpaceKindPresentation';
import { projectActionOutcome } from '@/components/sessions/shell/dropPreview/sessionListActionOutcome';
import {
  describeSessionListDropPreview,
  describeSessionListDropReason,
} from '@/components/sessions/shell/dropPreview/sessionListDropPresentation';
import {
  CollectionSpaceTabDropZone,
  type CollectionSpaceDrop,
} from '@/components/ui/lists/collection/CollectionSpaceTabDropZone';
import {
  createCollectionSpaceDraftStore,
  useCollectionSpaceFilter,
} from '@/components/ui/lists/collection/useCollectionSpaceFilter';
import { useCollectionSpaceHeader } from '@/components/ui/lists/collection/useCollectionSpaceHeader';
import { SelectionList } from '@/components/ui/selectionList';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useProjectSourceName, useProjectSources } from '@/components/projects/sources/useProjectSources';
import { presentProjectSourceReadIssue } from '@/components/projects/sources/projectSourceIssue';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { usePluginSurfaceFocusEligibility } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { EntityDropResolveContext } from '@/components/ui/treeDragDrop';
import {
  useActiveServerAccountScope,
  useActiveServerAccountScopeLifetime,
} from '@/sync/store/hooks';
import { t } from '@/text';

import { useReviewList } from '../useReviewList';
import { useObservedReviewListEvidence } from './useObservedReviewListEvidence';
import { reviewSubjectLabel } from './reviewSubjectLabel';

export { reviewSubjectLabel } from './reviewSubjectLabel';

type ReviewSpace = CollectionSpaceV1<'review'>;
const MEMBERSHIP_ACTION = 'collection.space.membership.set';
const REVIEW_DRAG_KINDS = ['artifact'] as const;
const HOME_REVIEWS_PREVIEW_ROWS = 5;
const EMPTY_REVIEW_IDS: readonly string[] = Object.freeze([]);
const REVIEW_SPACE_ICON = createDefaultCollectionSpaceV1('review').icon;
/** One Reviews draft for every mounted Reviews list. */
const reviewsListDraft = createCollectionSpaceDraftStore<'review'>();

/** A space a Review can be added to or removed from: its definition keeps manual members. */
export function reviewSpaceTakesMembers(
  space: ReviewSpace | null | undefined,
): space is ReviewSpace & {
  membership: NonNullable<ReviewSpace['membership']>;
} {
  return Boolean(space?.membership);
}

/** A smart match can still be added as a manual member of the space being viewed. */
export function resolveReviewSpaceAddEligibility(
  space: ReviewSpace,
  activeSpaceId: string | null,
): 'allowed' | 'unavailable' | 'already-placed' {
  if (!reviewSpaceTakesMembers(space)) return 'unavailable';
  if (space.membership.mode === 'manual_only' && space.id === activeSpaceId) return 'already-placed';
  return 'allowed';
}

/** Search the loaded row's opened title and its server-readable metadata. */
export function reviewRowWords(item: ReviewListItemV1, title: string | null | undefined): string {
  return [
    title ?? '',
    reviewSubjectLabel(item.subjectKind),
    reviewStateLabel(item.state),
  ].join(' ');
}

/**
 * The Reviews collection's saved views (plan 04 U3): the selected space and its conditions become the server's
 * Review query (filters are server-readable metadata; manual members are the Account's own associations). Search
 * narrows only the loaded rows, and says so.
 */
export function useReviewsCollectionView(
  focused: boolean,
  commandOwner = true,
  { openLatest = false, homePreview = false }: Readonly<{ openLatest?: boolean; homePreview?: boolean }> = {},
) {
  const presented = useDestinationPresentation();
  const lifetime = useActiveServerAccountScopeLifetime();
  const binding = useCollectionSpaceFilter('review', {
    lifetime,
    defaultName: t(COLLECTION_SPACE_KIND_PRESENTATION.review.defaultNameKey),
    defaultFilter: DEFAULT_REVIEW_LIST_FILTER_V1,
    draft: reviewsListDraft,
  });
  const activeSpace = binding.activeSpace as ReviewSpace | null;
  const filtersActive = !sameStrictJsonValue(binding.filters, DEFAULT_REVIEW_LIST_FILTER_V1)
    || (activeSpace !== null && activeSpace.id !== getDefaultCollectionSpaceIdV1('review'));
  const request = React.useMemo(
    (): ReviewListRequestV1 => ({
      ...(binding.filters as ReviewListFilterV1),
      limit: 50,
      ...(!homePreview ? { includeRoundEvidence: true as const } : {}),
      ...(reviewSpaceTakesMembers(activeSpace)
        ? {
            spaceId: activeSpace.id,
            spaceMembershipMode: activeSpace.membership.mode,
          }
        : {}),
    }),
    [activeSpace, binding.filters, homePreview],
  );
  // The default query stands until a saved space binds; a bound non-default space then asks once for its own rows.
  const list = useReviewList(request, { enabled: presented });
  // Only a complete unqueried default response is first run. A saved view, a continuation, a local query, or a list
  // still loading keeps its recovery controls available even when that view has no rows.
  const isFirstRun = list.status === 'ready' && list.items?.length === 0 && list.cursor === null
    && !filtersActive && !binding.searchQuery.trim();
  const setMembership = useReviewSpaceMembership();
  const { searchQuery, setSearchQuery } = binding;
  const needle = searchQuery.trim().toLowerCase();
  const waits = useReviewWaits(homePreview ? list.scope : null);
  const candidates = React.useMemo(() => {
    const loaded = list.items;
    if (!loaded || !homePreview) return loaded;
    // What waits on the person leads (a decision, or a running Review's question), then the ones at work, in the list's order.
    const needsPerson = (item: typeof loaded[number]) => item.needsYou.needsYou || waits(item) === true;
    return [
      ...loaded.filter(needsPerson),
      ...loaded.filter(item => !needsPerson(item) && item.state === 'running'),
    ];
  }, [homePreview, list.items, waits]);
  const titleRows = React.useMemo(() => homePreview && !needle
    ? candidates?.slice(0, HOME_REVIEWS_PREVIEW_ROWS) : candidates, [candidates, homePreview, needle]);
  const missingTitleIds = React.useMemo(() => titleRows?.filter(item => item.openedTitle === undefined)
    .map(item => item.reviewId) ?? EMPTY_REVIEW_IDS, [titleRows]);
  const openedTitles = useArtifactTitleProjections(list.scope, missingTitleIds, presented,
    openLatest ? titleRows?.[0]?.reviewId : undefined);
  const openedSubjects = useOpenedArtifactHeaderProjections(list.scope, missingTitleIds, artifact => {
    const subject = ReviewArtifactHeaderV1Schema.shape.comparisonSubjectKind.safeParse(artifact.rawHeader?.comparisonSubjectKind);
    return subject.success ? subject.data : undefined;
  });
  const titles = React.useMemo(() => {
    const byId = new Map<string, string | null | undefined>(missingTitleIds.map((id, index) => [id, openedTitles[index]]));
    for (const row of titleRows ?? []) {
      if (row.openedTitle !== undefined) byId.set(row.reviewId, row.openedTitle);
    }
    return byId;
  }, [titleRows, missingTitleIds, openedTitles]);
  const comparisonSubjects = React.useMemo(() => {
    const subjects = new Map<string, NonNullable<ReviewArtifactV1['comparisonSubjectKind']>>();
    missingTitleIds.forEach((id, index) => {
      const subject = openedSubjects[index];
      if (subject) subjects.set(id, subject);
    });
    for (const row of titleRows ?? []) {
      if (row.comparisonSubjectKind) subjects.set(row.reviewId, row.comparisonSubjectKind);
    }
    return subjects;
  }, [titleRows, missingTitleIds, openedSubjects]);
  useCurrentUiContextLocalCommands(focused && commandOwner ? [{
    key: 'reviews.view',
    title: t('sessionsList.filterButton'),
    description: 'reviews.view — Replace this Review collection view with a ReviewListFilterV1 object.',
    invoke: input => {
      const filters = ReviewListFilterV1Schema.safeParse(input);
      return filters.success && binding.setFilters(filters.data);
    },
  }] : []);
  const filtered = React.useMemo(() =>
    candidates && needle ? candidates.filter(item =>
      reviewRowWords(item, titles.get(item.reviewId)).toLowerCase().includes(needle),
    ) : candidates,
  [candidates, needle, titles]);
  const visible = React.useMemo(() => homePreview && filtered
    ? filtered.slice(0, HOME_REVIEWS_PREVIEW_ROWS) : filtered, [filtered, homePreview]);
  const items = useObservedReviewListEvidence(presented && !homePreview ? list.scope?.serverId : undefined, visible);
  const matchingCount = filtered?.length ?? 0;
  return React.useMemo(() => ({
    focused,
    presented,
    list,
    items,
    matchingCount,
    titles,
    comparisonSubjects,
    searchQuery,
    setSearchQuery,
    filters: binding.filters,
    isFirstRun,
    setFilters: binding.setFilters,
    spaces: binding.spaces as readonly ReviewSpace[],
    selectedSpaceId: binding.selectedSpaceId,
    selectedSpace: binding.selectedSpace as ReviewSpace | null,
    activeSpace,
    spacesEnabled: binding.spacesEnabled,
    spacesReady: binding.spacesReady,
    spaceSettingsScope: binding.spaceSettingsScope,
    setMembership,
  }), [focused, presented, list, items, matchingCount, titles, comparisonSubjects, searchQuery, setSearchQuery, binding.filters, isFirstRun, binding.setFilters,
    binding.spaces, binding.selectedSpaceId, binding.selectedSpace, activeSpace, binding.spacesEnabled,
    binding.spacesReady, binding.spaceSettingsScope, setMembership]);
}

export type ReviewsCollectionView = ReturnType<typeof useReviewsCollectionView>;

/** The visible Reviews toolbar offers its own search controls through the mounted command. */
export function useReviewsSearch(
  { focused, searchQuery, setSearchQuery }: ReviewsCollectionView,
  { commandOwner = true, held = false, disclosureAvailable = true }: Readonly<{
    commandOwner?: boolean;
    held?: boolean;
    disclosureAvailable?: boolean;
  }> = {},
) {
  const clear = React.useCallback(() => setSearchQuery(''), [setSearchQuery]);
  const disclosure = useHappierSearchDisclosure(searchQuery, clear, held);
  useCurrentUiContextLocalCommands(focused && commandOwner ? [{
    key: 'reviews.query',
    title: t('common.search'),
    description: disclosureAvailable
      ? 'reviews.query — Search the loaded Review rows with {value: string}, or set the search disclosure with {disclosure: "open" | "close"}.'
      : 'reviews.query — Search the loaded Review rows with {value: string}.',
    invoke: input => {
      if (!isJsonObject(input)) return false;
      if (typeof input.value === 'string') return setSearchQuery(input.value);
      if (!disclosureAvailable) return false;
      if (input.disclosure === 'open') return disclosure.show();
      if (input.disclosure !== 'close') return false;
      if (disclosure.open) disclosure.close();
    },
  }] : []);
  return disclosure;
}

/** The canonical membership Action for one Review; the server decides the Account's association. */
export function useReviewSpaceMembership() {
  const scope = useActiveServerAccountScope();
  const { execute } = useMountedActionExecution(scope);
  return React.useCallback(
    (mutation: ResourceSpaceMembershipMutationV1) =>
      execute(MEMBERSHIP_ACTION, mutation),
    [execute],
  );
}

/**
 * Whether a carried item can join a Review space, and the membership Action that does it. Only a loaded Review of
 * this Account, onto a space that can take a manual association.
 */
export function resolveReviewSpaceDrop(input: Readonly<{
  item: EntityDropResolveContext['item'];
  scope: EntityDragScopeV1 | null;
  loadedReviewIds: ReadonlySet<string>;
  spaces: readonly ReviewSpace[];
  activeSpaceId: string | null;
  spaceId: string;
}>): EntityDropAdmissionV1 {
  const refuse = (code: string): EntityDropAdmissionV1 => ({ status: 'refused', reason: describeSessionListDropReason(code) });
  if (!input.scope || !entityDragScopesEqualV1(input.item.scope, input.scope)) return refuse('scope-mismatch');
  if (input.item.kind !== 'artifact') return refuse('unsupported-item');
  const reviewId = input.item.artifactId;
  if (!input.loadedReviewIds.has(reviewId)) return refuse('source-missing');
  const target = input.spaces.find((space) => space.id === input.spaceId);
  if (!target) return refuse('unavailable');
  const eligibility = resolveReviewSpaceAddEligibility(target, input.activeSpaceId);
  if (eligibility !== 'allowed') return refuse(eligibility);
  const mutation: ResourceSpaceMembershipMutationV1 = { resourceKind: 'artifact', resourceId: reviewId, operation: 'add', spaceId: input.spaceId };
  return { status: 'allowed', effect: { actionId: MEMBERSHIP_ACTION, input: mutation,
    preview: describeSessionListDropPreview({ kind: 'space-membership', spaceName: target.name, operation: 'add' }) } };
}

/** Add to space by dragging a loaded Review onto a space tab: admission from the list, effect through the Action. */
function useReviewSpaceDrop(view: ReviewsCollectionView): () => CollectionSpaceDrop | null {
  const scope = useActiveServerAccountScope();
  const { execute } = useMountedActionExecution(scope);
  const latest = React.useRef({ view, scope, execute });
  latest.current = { view, scope, execute };
  const drop = React.useMemo((): CollectionSpaceDrop => ({
    resolve: (context: EntityDropResolveContext, spaceId: string): EntityDropAdmissionV1 => {
      const { view: current, scope: currentScope } = latest.current;
      return resolveReviewSpaceDrop({ item: context.item, scope: currentScope ?? null,
        loadedReviewIds: new Set(current.list.items?.map((item) => item.reviewId) ?? []),
        spaces: current.spaces, activeSpaceId: current.activeSpace?.id ?? null, spaceId });
    },
    execute: async (effect: EntityDropEffectV1): Promise<EntityDropOutcomeV1> =>
      projectActionOutcome(effect.actionId, await latest.current.execute(MEMBERSHIP_ACTION, effect.input)),
  }), []);
  return React.useCallback(() => drop, [drop]);
}

/**
 * The Reviews saved-view header (plan 04 U3, lab list-strip/list-search/list-drag): the shared title chevron (view
 * menu), spaces strip with + New space, condition tokens, filter button and editor of Sessions and Workflows, bound to
 * the Reviews view. Each space tab takes a dragged Review through the shared tab drop target.
 */
export function useReviewsSpaceHeader(
  view: ReviewsCollectionView,
  testIDPrefix: string,
  /** `page`: the saved view is the page's title (a phone); `section`: a heading under the page's own title. */
  titleScale: 'page' | 'section' = 'section',
) {
  const focusEligible = usePluginSurfaceFocusEligibility();
  const spaceDrop = useReviewSpaceDrop(view);
  const lifetime = useActiveServerAccountScopeLifetime();
  const selectedProject = useProjectSourceName(lifetime, view.presented ? view.filters.projectSourceId ?? null : null);
  const bindings = React.useMemo(
    (): CollectionConditionBindings => ({
      fields: {
        projectSourceId: {
          label: t('projects.title'),
          icon: 'board',
          valueOptions: view.filters.projectSourceId
            ? [{ value: view.filters.projectSourceId, label: selectedProject ?? t('projects.title') }] : [],
        },
        subjectKind: {
          label: t('reviewWalkthrough.collection.fieldSubject'),
          icon: 'review',
          valueOptions: (
            ['comparison', 'pull_request', 'repository'] as const
          ).map((value) => ({ value, label: reviewSubjectLabel(value) })),
        },
        state: {
          label: t('reviewWalkthrough.collection.fieldState'),
          icon: 'neutral',
          valueOptions: (
            ['running', 'completed', 'partial', 'failed', 'cancelled'] as const
          ).map((value) => ({ value, label: reviewStateLabel(value) })),
        },
        sourceKind: {
          label: t('reviewWalkthrough.collection.fieldSource'),
          icon: 'list',
          valueOptions: [
            {
              value: 'direct',
              label: t('reviewWalkthrough.collection.sourceDirect'),
            },
            {
              value: 'workflow',
              label: t('reviewWalkthrough.collection.sourceWorkflow'),
            },
          ],
        },
        needsDecision: {
          label: t('reviewWalkthrough.collection.fieldPending'),
          icon: 'attention',
        },
        updated: { label: t('sessionsList.conditionUpdated'), icon: 'waiting' },
      },
    }),
    [selectedProject, view.filters.projectSourceId],
  );
  const addableFieldIds = React.useMemo(() => new Set(Object.keys(bindings.fields ?? {})), [bindings]);
  const renderValuePicker = React.useCallback<HappierCollectionConditionValuePicker>(
    ({ field, close, maxHeight }) => field.id === 'projectSourceId' && view.spaceSettingsScope
      ? <ReviewProjectFilterPicker scope={view.spaceSettingsScope} value={view.filters.projectSourceId}
          onSelect={projectSourceId => { view.setFilters({ ...view.filters, projectSourceId }); close(); }}
          onClose={close} maxHeight={maxHeight} />
      : null,
    [view.filters, view.setFilters, view.spaceSettingsScope],
  );
  // What people narrow Reviews by most, one press in the title menu: the ones waiting on their decision.
  const facets = React.useMemo(
    () => [
      {
        fieldId: 'needsDecision',
        value: true,
        label: t('reviewWalkthrough.collection.pendingFacet'),
      },
    ],
    [],
  );
  const wrapTabTarget = React.useCallback(
    (spaceId: string, tab: React.ReactElement) => (
      <CollectionSpaceTabDropZone
        spaceId={spaceId}
        acceptedKinds={REVIEW_DRAG_KINDS}
        spaceDrop={spaceDrop}
        testID={`${testIDPrefix}-drop:${spaceId}`}
      >
        {tab}
      </CollectionSpaceTabDropZone>
    ),
    [spaceDrop, testIDPrefix],
  );
  return useCollectionSpaceHeader({
    entityKind: 'review',
    keyboardEnabled: focusEligible && view.focused,
    testIDPrefix,
    defaultName: t(COLLECTION_SPACE_KIND_PRESENTATION.review.defaultNameKey),
    view,
    registry: reviewListFilterFieldsV1,
    bindings,
    addableFieldIds,
    renderValuePicker,
    facets,
    // A loaded page is partial while the server supplies a continuation cursor.
    result: {
      matchedCount: view.list.items?.length ?? 0,
      coverage: view.list.items ? (view.list.cursor ? 'partial' : 'complete') : 'unavailable',
    },
    defaultIcon: REVIEW_SPACE_ICON,
    titleScale,
    wrapTabTarget,
  });
}

/** Mounted by the filter menu only while its Project choices are presented. */
function ReviewProjectFilterPicker(props: Readonly<{
  scope: ServerAccountScope;
  value: string | undefined;
  onSelect: (projectSourceId: string) => void;
  onClose: () => void;
  maxHeight?: number;
}>) {
  const { state, controller } = useProjectSources(props.scope);
  const issue = presentProjectSourceReadIssue(state.issue,
    resolveHomeDisplayLabel(getServerProfileById(props.scope.serverId), props.scope.serverId));
  const retry = () => { void controller.load(); };
  return <SelectionList
    testID="reviews-project-filter"
    listAccessibilityLabel={t('projects.title')}
    rootStep={{ id: 'projects', inputPlaceholder: t('common.search'), disableInputFilter: true,
      emptyStateLabel: t('sessionsList.filtersNoOptions'),
      sections: [{ kind: 'static', id: 'projects', options: state.rows.map(source => ({ id: source.id, label: source.name })) }] }}
    inputValue={state.query}
    onChangeInputValue={query => { void controller.load(query); }}
    selectedOptionId={props.value}
    onSelect={props.onSelect}
    onRequestClose={props.onClose}
    autoFocusInputOnWeb
    autoFocusInputOnNative={false}
    maxHeight={props.maxHeight}
    heightBehavior="content"
    contentState={!state.hasLoaded && (state.status === 'initial' || state.status === 'loading')
      ? <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} />
      : issue && state.rows.length === 0
        ? <SurfaceStateCard kind="error" size="line" title={issue.title} reason={issue.description}
            diagnosticCode={state.issue} action={{ label: t('common.retry'), onPress: retry }} /> : undefined}
    pagination={{ hasMore: state.coverage.nextCursor !== null, loadingMore: state.status === 'loading' && state.hasLoaded,
      requestKey: state.coverage.nextCursor, error: issue?.title,
      onEndReached: () => { if (state.coverage.nextCursor) void controller.load(state.query, state.coverage.nextCursor); },
      onRetry: retry, loadingLabel: t('common.loading'), moreLabel: t('common.more'), retryLabel: t('common.retry'),
      endReachedLabel: t('session.access.allLoaded') }}
  />;
}
