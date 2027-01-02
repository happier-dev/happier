import { ActionFailureDetails } from '../ActionFailureDetails.js';
import { readTriageListSortFieldsV1, selectTriageListSourcesV1 } from '../../projection/listSort.js';
import * as React from 'react';
import { createTriageRowBylinePublication, TriageRowBylinePublication } from '../list/rowBylinePublication.js';
import { createTriageListPublicationV1, type TriageListItemPlannerV1 } from '../list/publication.js';
import { useTriageTaskWriteRow, useTriageTaskWriteState } from '../detail/taskWrite.js';
import { triageTaskStatusGroups } from '../list/taskGroupMembership.js';
import { useTriageTaskGroupDisclosure } from './taskGroupDisclosure.js';
import { readPluginErrorRequestIdV1 } from '@happier-dev/plugin-sdk';
import { planTriageListPreviewDemand, TriageListPreviewBadges } from '../list/previewBadges.js';
import type { TriageListWindowSnapshotV1, TriageListWindowStoreV1 } from '../../projection/listWindowStore.js';
import type { PluginContributionIdentity } from '@happier-dev/plugin-sdk/manifest';
import type { CurrentUiCommandDeclarationV1, RenderContext } from '@happier-dev/plugin-sdk/ui';
import { isTriageTrackerAccessRefusedV1 } from '../../sourceResourceFailure.js';
import type { SavedJobTrackerDestination, TriageLinkedSessionProjectionV1, TriageEntryRefV1, TriageSourceInstanceIdV1, TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';
import { buildTriageActionEditorLaunchInputV1, formatTriageTimestampV1, presentTriageStatusWordV1, TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, type TriageActionEditorLaunchInputV1 } from '@happier-dev/triage-protocol/v1';
import { openTriageActionEditorV1 } from '../actions/openActionEditor.js';
import {
  Banner,
  Button,
  Collection,
  CollectionToolbar,
  ContentInset,
  EmptyState,
  ErrorState,
  Heading,
  Icon,
  IconButton,
  Item,
  ItemGroup,
  LoadingState,
  Menu,
  PageHeader,
  Row,
  RowStatusLine,
  Screen,
  Select,
  Stack,
  Status,
  TaskStatusGlyph,
  Text,
  useHappierCollection,
  useListMultiSelectionController,
  usePluginHostApi,
  usePluginUiDataClientOrNull,
  usePluginUiEphemeralSharedScope,
  usePluginSurfaceActivity,
  usePluginTranslation,
  useSurfaceContext,
  type CollectionDetailRenderContext,
  type CollectionToolbarProps,
} from '@happier-dev/plugin-ui';
import {
  HAPPIER_COLLECTION_WINDOW_COMPLETE,
  type CollectionHeaderSlots,
  type HappierCollectionWindow,
} from '@happier-dev/plugin-ui';

import { TRIAGE_DISPLAY_NAME } from '../../displayName.js';
import { TriageFailureLineAction, readTriageSourceAttention, readTriageSourceAttentionCopy } from './sourceFailure.js';
import { TriageSourceMark } from '../list/sourceMark.js';
import { PullRequestFailureDetails } from '../../sessions/pullRequestGlance/PullRequestReadFailure.js';
import { sameTriageSourceIdentity } from '../../corpus/identity/components.js';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from '../../internalTasks/configuration.js';
import { INTERNAL_TASK_SOURCE_LABEL_V1, isInternalTaskReferenceV1, isOutsideTaskSubjectV1, readInternalTaskSourceNameV1 } from '../../internalTasks/identity.js';
import { findInternalTaskStartActionV1, readInternalTaskStartBlockV1 } from '../../internalTasks/taskStart.js';
import type { TriageTakeTaskV1 } from '../../actions/entrySessionProtocol.js';
import { selectObservationInstance, type CorpusExplicitOpenSelectionV1 } from '../../corpus/selection/selectObservationInstance.js';
import { buildTriageEntryDetailLaunchInput, type TriageEntryDetailLaunchInputV1 } from '../../composer/entryDetailLaunchInput.js';
import { parseCorpusSmartPolicy, type CorpusSmartPolicyV1 } from '../../corpus/query/smartPolicy.js';
import { createTriageListLensMatcherV1, matchesTriageWorkflowReleaseV1,
  triageEntryRowKey,
  type TriageListLensV1,
  type TriageListRowV1,
} from '../../projection/listWindow.js';
import { TriageReadyHiddenFooter } from '../list/readyHiddenFooter.js';
import { resolveTriageEffectiveView } from '../../settings/effectiveView.js';
import type {
  CorpusSavedViewV1,
  CorpusSavedViewsReadV1,
  TriageSavedViewPresentationV1,
} from '../../settings/savedViews.js';
import { projectTriageCurrentUiContextV1 } from '../currentContext.js';
import { useTriageCurrentUiContextPublication } from '../currentContextPublication.js';
import { bindTriageMountedUiActions, executeTriageMountedUiAction } from '../mountedActions.js';
import { stageTriageCreatedTaskStart, stageTriageTaskDraft, takeTriageCreatedTaskStart, type TriageOwnTaskDeleteArrival } from '../taskDraftHandoff.js';
import { useTriageSourcePanelActionsV1 } from '../useSourcePanelActions.js';
import { triageSourcePanelActionIdV1 } from '@happier-dev/triage-sources/ui';
import { TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1, type TriageMountedUiOperationV1, type TriageMountedUiResultV1 } from '../../actions/mountedUiProtocol.js';
import { planTriageDetailTabsV1 } from '../detail/tabs.js';
import type { TriageDetailAvailableTabV1 } from '../detail/body.js';
import { projectTriageDetailHeaderV1, readTriageDetailReadingLineV1, readTriageDetailRouteIdentityV1 } from '../detail/header.js';
import { useTriagePostMutationRow } from '../detail/useTriagePostMutationRow.js';
import { TriageTaskJobReading } from '../detail/taskStory.js';
import { useTriageJob } from '../detail/job/useTriageJob.js';
import { triageJobTaskStatus } from '../detail/job/jobWords.js';
import { INTERNAL_TASK_DATA_UNAVAILABLE_V1 } from '../../internalTasks/failure.js';
import { internalTaskStateV1 } from '../../internalTasks/source.js';
import { readTriageEntryGlyphV1 } from '../window/entryDisplay.js';
import {
  renderTriageDetailHeaderV1,
  TriageDetailReadFailure,
  TriageDetailRouteReading,
  TriageInlineDetailIdentity,
  TriageDetailRegion,
  TriageIssueWorkWithoutTracker,
} from '../detail/region.js';
import { useTriageEntryDetailPrefetch } from '../detail/useTriageEntryDetail.js';
import {
  resolveTriageSourcePrepareReviewWorkspaceOperationV1,
  projectTriageSourceDescriptorsV1,
  projectTriageSourceWorkflowSubjectV1,
} from '../detail/sourceSurface.js';
import {
  readTriageFilterDoneLabelV1, readTriageOrderChoicesV1, readTriageOrderOptionsV1, readTriageTaskAudienceChoices, useTriageFilterV1,
  TriageOrderPlacement, readTriageOrderSelectionV1, readTriageOrderColumnsV1,
} from '../filters/rail.js';
import { planTriageFilterFacetsV1, readTriageRefineCountV1 } from '../filters/plan.js';
import { planTriageTaskViewInventoryV1, TRIAGE_PR_VIEW_INVENTORY_V1 } from '../list/viewInventory.js';
import {
  TRIAGE_LIST_GROUPS_V1,
  planTriageListItemsV1,
  triageReviewGroupAxis,
  readTriageRowHoldsSeveralTasksV1,
  readTriageSharedGroupReasonsV1,
  readTriageTaskBlockerNameV1,
  type TriageListGroupIdV1,
  type TriageListItemV1,
} from '../list/sections.js';
import { isTriageTakeOverV1 } from '../list/bulkSessionOutcome.js';
import { TriageBulkActionBar, TriageBulkActionPicker, planTriageBulkOfferedActionsV1 } from '../list/BulkActionBar.js';
import { useTriageRetainedEntryDetailLaunchV1 } from './retainedComposerOrigin.js';
import {
  projectTriageBulkSelectedEntriesV1,
  type TriageBulkSelectedEntryV1,
} from '../list/bulkSelectionEntries.js';
import { readTriageBulkSelectionScopeKeyV1 } from '../list/bulkSelectionScope.js';
import type { TriageBulkSessionDestinationV1 } from '../list/bulkSessionPlan.js';
import {
  readTriageBulkDestinationUnavailableReasonV1,
  readTriageBulkWorkflowSubjectsV1,
  runTriageConfiguredBulkStartV1,
  useTriageBulkEntrySessions,
  isTriageBulkSessionsPhaseRunningV1,
  canRetryTriageBulkSessionsForSelectionV1,
} from '../list/useBulkEntrySessions.js';
import { planTriageListContinuationV1, readTriageWindowStatementV1, shouldSuppressTriageTaskFoldContinuationV1 } from '../list/continuation.js';
import { useTriageListSessionActivityV1 } from '../list/useListSessionActivity.js';
import { useTriageListSessionActivitySourcesV1 } from '../list/useListSessionActivitySources.js';
import { usePersonalTaskOrder } from '../list/usePersonalTaskOrder.js';
import {
  TriageListRowEnvironmentContext,
  useTriageListAnatomyV1,
  useTriageListRowActions,
} from '../list/rows.js';
import { TRIAGE_ENTRY_DETAIL_DESTINATION_V1 } from '../../composer/openEntryDetails.js';
import {
  indexTriagePinsByEntry,
  projectTriageWindowRow,
  type TriageListDisplayRowV1,
} from '../marks/pinnedRows.js';
import { useTriagePinnedEntries } from '../marks/useTriagePinnedEntries.js';
import {
  buildTriageRouteSubPathV1,
  createTriageRouteWriteQueueV1,
  parseTriageRouteSubPathV1,
  preflightTriageRouteLensV1,
  readTriageRouteLensV1,
  type TriageRouteLensV1,
} from '../navigation/location.js';
import { TriageActionsEditor } from '../actions/ActionsEditor.js';
import type { TriageTaskOriginsV1 } from '../detail/taskDiscussionLink.js';
import { TriageCreateTaskFields, TriageTaskControlsPlacementContext } from '../detail/taskFields.js';
import { createTriageTaskDraftCrumbSlotV1, TriageTaskDraftCrumb, TriageTaskDraftCrumbSlotContext } from '../detail/taskDraftCrumb.js';
import { useTriageTaskInventory } from '../detail/job/useTriageTaskInventory.js';
import { TriageJobNoticePlacement } from '../detail/job/JobNotice.js';
import { useArrivedTaskDeletion, useHeldTaskDeletion } from '../detail/job/useHeldTaskDeletion.js';
import { readTriageSelectedObservationV1 } from '../window/selectedObservation.js';
import {
  admitTriagePageSubPathV1,
  applyTriageSettledSubPathV1,
  canonicalTriageSubPathV1,
  useTriageSettledLocation,
  type TriageRouteRowIndexV1,
  type TriageSettledRouteV1,
} from './settledLocation.js';
import { TriageFirstRun, TriageTasksFirstRun } from './firstRun.js';
import { useTriageActions } from '../actions/useTriageActions.js';
import { useTriageConfiguredSources, type TriageMountedConfiguredSourceV1 } from '../configuration/useTriageConfiguredSources.js';
import { useConnectTriageSource } from '../configuration/useConnectTriageSource.js';
import { TriageAddSourceControl } from './addSourceControl.js';
import { useTriageViewsControl } from '../views/control.js';
import { readTriageSavedViewLensStatusV1, sameTriageSavedViewLensV1 } from '../views/divergence.js';
import {
  triageCreateSavedViewInputV1,
  triageDeleteSavedViewInputV1,
  triageRenameSavedViewInputV1,
  triageUpdateSavedViewInputV1,
} from '../views/savedViewsCommand.js';
import { useTriageSavedViews } from '../views/useTriageSavedViews.js';
import { readTriageActionTitleKeyV1, type TriageActionV1 } from '../../settings/actions.js';
import { resolveTriageActionTargetV1 } from '../state/actionTarget.js';
import { readTriageLensNarrowingV1 } from '../state/narrowing.js';
import {
  TRIAGE_SURFACE_INITIAL_STATE_V1,
  reduceTriageSurfaceV1,
  sameTriageEntryRefV1,
  type TriageFilterFacetValueV1,
  type TriageSurfaceActionV1,
  type TriageSurfaceStateV1,
} from '../state/surface.js';
import { hasConfiguredSourceRosterChanged, subscribeToTriageConfiguredSources } from '../window/mountedWindow.js';
import { useTriageRefreshEligibilityNowV1 } from '../window/refreshEligibilityClock.js';
import { useTriageListWindow } from '../window/useTriageListWindow.js';
import { useTriageListWindowViewDemand } from '../window/useTriageListWindowViewDemand.js';
import {
  planTriageConfigureSourceOffersV1,
  type TriageConfigureSourceOfferV1,
} from './configureSources.js';
import { readTriageListEmptyBelowPinsV1, readTriageListEmptyScene, readTriageListEmptyState, readTriageListEmptyStateKeys, readTriageQuietGroupClaimV1 } from './emptyState.js';
import { retainTriageLastKnownRowV1, type TriageLastKnownRowV1 } from './lastKnownRow.js';
import {
  TRIAGE_BOARD_CARD_MIN_WIDTH_V1,
  TRIAGE_SPLIT_LIST_RATIO_PREFERENCE_V1,
} from './layout.js';
import { useTriagePaneMinimumWidthsV1 } from './usePaneMinimumWidths.js';
import { readTriageWindowLensV1 } from './lens.js';
import {
  readTriageHostMachineReadinessV1,
  readTriageListReadFailureNotice,
  readTriageMachineUnreachableNoticeV1,
  readTriageListFailureLine,
  readTriageRefreshPacingNotice,
  readTriageSourceFailureRowV1,
  resolveTriageListRefreshV1,
  resolveTriageListShellState,
} from './windowState.js';

const EMPTY_WINDOW_ROWS: readonly TriageListRowV1[] = Object.freeze([]);
const NO_LIST_ITEMS: readonly TriageListItemV1[] = Object.freeze([]);
const NO_EXACT_PIN_READS: ReadonlyMap<string, TriageListRowV1> = new Map();
const readTriageListItemKey = (item: TriageListItemV1): string => item.key;

function useTriageReadAgeLabel(
  readAgeAtMs: number | undefined,
  active: boolean,
  locale: string,
  text: ReturnType<typeof usePluginTranslation>,
): string | undefined {
  const nowMs = useTriageRefreshEligibilityNowV1(null, readAgeAtMs, active);
  if (readAgeAtMs === undefined) return undefined;
  return nowMs - readAgeAtMs < 60_000
    ? text('plugins.triage.surface.updatedJustNow', 'Updated just now')
    : text('plugins.triage.surface.updatedAgo', 'Updated {age}', {
      age: formatTriageTimestampV1(locale, readAgeAtMs, 'relative', nowMs),
    });
}

function TriageReadAgeToolbar(props: Omit<CollectionToolbarProps, 'freshness'> & Readonly<{
  freshness: CollectionToolbarProps['freshness'] | 'readAge';
  readAgeAtMs: number | undefined;
  active: boolean;
  locale: string;
  text: ReturnType<typeof usePluginTranslation>;
}>) {
  const { freshness, readAgeAtMs, active, locale, text, ...toolbarProps } = props;
  const label = useTriageReadAgeLabel(freshness === 'readAge' ? readAgeAtMs : undefined, active, locale, text);
  const resolvedFreshness: CollectionToolbarProps['freshness'] = freshness === 'readAge'
    ? label === undefined ? null : {
      tone: 'muted' as const,
      pulsing: false,
      indicator: false,
      label,
    }
    : freshness;
  return <CollectionToolbar {...toolbarProps} freshness={resolvedFreshness} />;
}

function TriageMachineUnreachableReadAgeStatus(props: Readonly<{
  label: string;
  readAgeAtMs: number | undefined;
  active: boolean;
  locale: string;
  text: ReturnType<typeof usePluginTranslation>;
}>) {
  const value = useTriageReadAgeLabel(props.readAgeAtMs, props.active, props.locale, props.text);
  return <Status tone="warning" label={props.label} value={value} />;
}
const readTriageListItemGroup = (item: TriageListItemV1) => item.group;
const readTriageListItemStatusGroup = (item: TriageListItemV1) => item.statusGroup;
const EMPTY_BULK_KEYS: readonly string[] = Object.freeze([]);

/**
 * The mounted PRs & Issues shell.
 *
 * It composes already-projected facts and owns no provider I/O: the one window
 * store owns the passes, the pacing and the last-known-good retention, and this
 * file only decides what the reader is told about them. The two refresh
 * producers it wires are named ones — the mount itself, through the window hook,
 * and the explicit **Refresh** control. There is no timer, no interval and no
 * poller anywhere in this surface.
 *
 * It is also the one place the surface reducer and the route owner are actually
 * consumed. Row focus, keyboard traversal, the roving tab stop
 * and pointer activation all come from the shared `List`'s own selection owner;
 * this file turns the one activation it reports into the reducer's `rowActivated`
 * with the instance the window already qualified, and writes the resulting lens
 * back through the host's same-page replacement.
 *
 * A selection now mounts the detail region, which is what makes this a product
 * rather than a list. On its app page the host places this surface beside the
 * page's app details pane (`shell-extensibility.md` §3.4): the Collection opens
 * the selection there through its one `renderDetail`, the table narrows beneath
 * it, and where the pane is not beside the page (a phone, side panes off) the
 * detail is pushed in the page — `core/SURFACE.md` §2.1's **stacked** rule.
 * Only a mount the host placed in no pane host keeps the measured in-page split.
 * The mount never guesses from a platform label, so switching layouts preserves
 * the one list and one detail lifetime.
 *
 * The producer that was missing is now here: `entries/read-detail-v1` returns
 * the exact configured instance and the entry's Session links, which are the two
 * members of the strict detail input a mounted surface cannot reach on its own.
 * The third, the applied observation, is already in this mount's window.
 */


/** The lens fields a shareable location carries, as reducer seed values. */
function seedFromLocation(subPath: string | undefined): TriageSurfaceStateV1 {
  const lens = parseTriageRouteSubPathV1(subPath);
  return {
    ...TRIAGE_SURFACE_INITIAL_STATE_V1,
    order: lens.order,
    ...(lens.sort === undefined ? {} : { sort: lens.sort }),
    smartPolicy: lens.smartPolicy,
    filters: lens.filters,
    selectedViewId: lens.selectedViewId,
    search: { query: lens.query, composing: null },
  };
}


type TriageSettledLensEditV1 = Readonly<{
  previous: TriageSurfaceStateV1;
  accepted: TriageSettledRouteV1;
}>;

/** A stable empty set, so an unread saved-view answer changes no memo identity. */
const NO_SAVED_VIEWS: readonly CorpusSavedViewV1[] = Object.freeze([]);

/**
 * The measured fill region, as automation identity.
 *
 * It is exported because the platform's own layout observer is the only
 * production producer of the measurement, and a mounted test has to be able to
 * reach the exact box that asked to be measured rather than assert against a
 * width nothing in production would have produced.
 */
export const TRIAGE_SHELL_FILL_TEST_ID_V1 = 'triage-shell-fill';

/**
 * The list region, as automation identity.
 *
 * Exported for the same reason the fill region is: the fact under test is that
 * this box is still MOUNTED while a stacked detail is open, which no semantic
 * query can observe — a subtree the platform has hidden is correctly absent
 * from the accessibility tree, and that absence is the point.
 */
export const TRIAGE_SHELL_LIST_REGION_TEST_ID_V1 = 'triage-shell-list-region';

/** The single responsive container that owns the mounted source detail. */
export const TRIAGE_SHELL_DETAIL_REGION_TEST_ID_V1 = 'triage-shell-detail-region';
/** The Collection key of a new task's draft while it is open in the detail's place; never an entry's key. */
export const TRIAGE_TASK_DRAFT_KEY_V1 = 'triage:task-draft';

const TRIAGE_FILL_STYLE_V1 = Object.freeze({
  flex: 1,
  minWidth: 0,
  minHeight: 0,
  overflow: 'hidden' as const,
});
/** With the surface's own 8, the page's text column: where the band above and every pushed page start. */
const DRAFT_PAGE_STYLE = Object.freeze({ flex: 1, minHeight: 0, paddingHorizontal: 12 });
const TRIAGE_LIST_STYLE_V1 = Object.freeze({ flex: 1, minHeight: 0 });
const NO_REMOVED_TASKS: readonly string[] = Object.freeze([]);

export type TriageListShellProps = Readonly<{
  tasksPage?: boolean;
  savedPlanTrackerCopy?: Readonly<{ jobTaskId: string; destination: SavedJobTrackerDestination }>;
  launchNotice?: React.ReactElement;
  ownDelete?: TriageOwnTaskDeleteArrival | undefined;
  createDraft?: import('../../actions/tasksProtocol.js').TriageTaskDraftV1;
  /** The draft is the whole surface (a details tab beside a conversation): one head line, no list and no way back to one. */
  draftPage?: true;
  createDraftId?: string;
  onCreateDraftClose?: () => void;
  /** A one-shot draft placement opens its result before closing; pages select it in place. */
  onCreateDraftCreated?: (created: Readonly<{ entryRef: TriageEntryRefV1; sourceInstanceId: TriageSourceInstanceIdV1 }>) => Promise<import('../../composer/openEntryDetails.js').TriageEntryDetailOpenOutcomeV1>;
  /**
   * The host-owned plugin-local location this page was opened at. Triage owns
   * no router: this is read once as the reducer's seed and written back through
   * the one route owner.
   */
  subPath?: string;
  /**
   * The entry an opener asked this page to open, already validated by the one
   * launch-input owner (`composer/entryDetailLaunchInput.ts`).
   *
   * It is an argument, not a location: the host delivers one open and retires
   * it as soon as the page's location moves, so this seeds the SAME selection a
   * row press produces and the route owner writes the result. Absent on an
   * ordinary open, which is every launch this page is not the destination of.
   */
  launch?: TriageEntryDetailLaunchInputV1;
  /** An opener asked this page to open the actions editor (Edit action… anywhere), on one record or on the catalog. */
  actionEditor?: TriageActionEditorLaunchInputV1;
  /** The existing host navigation owner's one-shot explicit-open provenance. */
  pageLaunch?: RenderContext['launch'];
}>;

export function indexTriageListItems(items: readonly TriageListItemV1[]): TriageRouteRowIndexV1 {
  const byGroup = new Map<string, TriageListItemV1[]>();
  for (const item of items) {
    let bucket = byGroup.get(item.group);
    if (bucket === undefined) {
      bucket = [];
      byGroup.set(item.group, bucket);
    }
    bucket.push(item);
  }
  const index = new Map<string, Readonly<{ sectionId: string; row: TriageListDisplayRowV1 }>>();
  for (const group of TRIAGE_LIST_GROUPS_V1) {
    const bucket = byGroup.get(group);
    if (bucket === undefined) continue;
    for (const item of bucket) index.set(item.key, { sectionId: group, row: item.row });
  }
  return index;
}

export function resolveEffectiveConfiguredSourcesV1(input: Readonly<{
  configuredSourcesReady: boolean | undefined;
  snapshotConfiguredSources: TriageListWindowSnapshotV1['configuredSources'];
  loaded: boolean;
  sources: readonly Readonly<{
    sourceInstanceId: string;
    configurationRowId: string;
    configured: Readonly<{ instance: Readonly<{ source: PluginContributionIdentity }> }>;
    displayLabel: string;
  }>[];
  builtInTaskBeforeRoster?: TriageMountedConfiguredSourceV1;
  targetedContributions: ReturnType<typeof useSurfaceContext>['targetedContributions'];
  readSourceDescriptor: (source: PluginContributionIdentity) => Readonly<{ kinds: readonly unknown[] }> | null | undefined;
}>): TriageListWindowSnapshotV1['configuredSources'] {
  if (input.configuredSourcesReady) return input.snapshotConfiguredSources;
  const { builtInTaskBeforeRoster } = input;
  const sources = input.loaded ? input.sources : builtInTaskBeforeRoster === undefined ? null : [builtInTaskBeforeRoster];
  if (sources === null) return input.snapshotConfiguredSources;
  return sources.map((source) => ({
    sourceInstanceId: source.sourceInstanceId,
    configurationRowId: source.configurationRowId,
    source: source.configured.instance.source,
    displayLabel: source.displayLabel,
    available: input.targetedContributions === undefined
      ? true
      : (input.readSourceDescriptor(source.configured.instance.source)?.kinds.length ?? 0) > 0,
  }));
}

function TriageListVisibility({ onChange }: Readonly<{ onChange(visible: boolean): void }>): null {
  React.useLayoutEffect(() => {
    onChange(true);
    return () => onChange(false);
  }, [onChange]);
  return null;
}

const NOOP_UNSUBSCRIBE = () => undefined;
const NOOP_SUBSCRIBE = () => NOOP_UNSUBSCRIBE;
const READ_EMPTY_BLOCKERS = () => 'null';

type TriageEntryPublicationV1 = Readonly<{
  store: TriageListWindowStoreV1 | null;
  readItem: (key: string) => TriageListItemV1 | undefined;
  projectPin: (row: TriageListRowV1) => TriageListDisplayRowV1;
}>;

const TriageEntryPublicationContext = React.createContext<TriageEntryPublicationV1 | null>(null);

const TriageHeaderPublicationContext = React.createContext<((key: string, row: TriageListRowV1 | null) => ReturnType<typeof renderTriageDetailHeaderV1>) | null>(null);

function useTriagePublishedEntry(key: string | null): TriageListRowV1 | null {
  return useTriageStoreEntry(React.useContext(TriageEntryPublicationContext)?.store, key);
}

function useTriageStoreEntry(store: TriageListWindowStoreV1 | null | undefined, key: string | null): TriageListRowV1 | null {
  const subscribe = React.useCallback((listener: () => void) => key === null || store == null
    ? NOOP_UNSUBSCRIBE : store.subscribeRow(key, listener), [key, store]);
  const read = React.useCallback(() => key === null ? null : store?.getRow(key) ?? null, [key, store]);
  return React.useSyncExternalStore(subscribe, read, read);
}

function useTriagePublishedListItem(item: TriageListItemV1): TriageListItemV1 {
  const publication = React.useContext(TriageEntryPublicationContext);
  useTriagePublishedEntry(item.key);
  useTriageTaskWriteState(item.task == null ? null : item.row.entryRef);
  const current = publication?.readItem(item.key) ?? item;
  const blockers = current.task?.relations?.blockedBy;
  const hasBlockers = blockers !== undefined && blockers.length > 0;
  // A dependent row reads only its referenced blocker names. A name update does
  // not replace the Collection's anatomy or notify unrelated rows.
  const subscribe = React.useCallback((listener: () => void) => {
    const subscriptions = blockers?.map(ref => publication?.store?.subscribeRow(triageEntryRowKey(ref), listener)) ?? [];
    return () => { for (const unsubscribe of subscriptions) unsubscribe?.(); };
  }, [blockers, publication]);
  const read = React.useCallback(() => JSON.stringify(blockers?.map(ref =>
    readTriageTaskBlockerNameV1(publication?.readItem(triageEntryRowKey(ref)))) ?? null), [blockers, publication]);
  React.useSyncExternalStore(hasBlockers ? subscribe : NOOP_SUBSCRIBE, hasBlockers ? read : READ_EMPTY_BLOCKERS, hasBlockers ? read : READ_EMPTY_BLOCKERS);
  return current;
}

function useTriagePublishedDetailHeader(key: string | null): ReturnType<typeof renderTriageDetailHeaderV1> | undefined {
  const readHeader = React.useContext(TriageHeaderPublicationContext);
  const { accountScope } = useSurfaceContext();
  const row = useTriageTaskWriteRow(useTriagePublishedEntry(key), accountScope?.accountId);
  return key === null ? undefined : readHeader?.(key, row);
}

/** The host draws its details pane outside this page, where no context of the page reaches: the publication is passed in. */
function TriagePublishedDetail({ publication, ...props }: React.ComponentProps<typeof TriageDetailRegion>
  & Readonly<{ publication: TriageEntryPublicationV1 }>): React.ReactElement {
  const canonical = useTriageStoreEntry(publication.store, triageEntryRowKey(props.row.entryRef));
  const row = canonical === null || props.exactReadFailure?.stale === true ? props.row
    : props.row.selected.kind === 'selected'
      && (props.row.selected.reason === 'override'
        || canonical.selected.kind !== 'selected'
        || canonical.selected.sourceInstanceId !== props.row.selected.sourceInstanceId)
    ? { ...canonical, selected: props.row.selected } : canonical;
  return <TriageDetailRegion {...props} row={row}
    lastKnown={canonical === null ? props.lastKnown : false}
    rows={publication.store?.getSnapshot().window?.rows ?? props.rows}
    pin={{ ...props.pin, row: publication.projectPin(row) }} />;
}

/** Two admission failures the reader would be shown identically. */
function sameTriageSourceFailureFacts(a: TriageSourceFailureV1 | undefined, b: TriageSourceFailureV1 | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && a.class === b.class && a.code === b.code
    && a.detail === b.detail && a.requestId === b.requestId && a.requiredPermissions === b.requiredPermissions
    && a.retryNotBeforeMs === b.retryNotBeforeMs);
}

const standsForOneEntry = (item: TriageListItemV1) => !readTriageRowHoldsSeveralTasksV1(item);

export function TriageListShell(props: TriageListShellProps = {}): React.ReactElement {
  const hostApi = usePluginHostApi();
  const dataClient = usePluginUiDataClientOrNull();
  const sharedScope = usePluginUiEphemeralSharedScope();
  const surfaceContext = useSurfaceContext();
  const surfaceActivity = usePluginSurfaceActivity();
  const takeCreatedTaskStart = React.useCallback((entryRef: TriageEntryRefV1, sourceInstanceId: TriageSourceInstanceIdV1) =>
    takeTriageCreatedTaskStart(sharedScope, entryRef, sourceInstanceId), [sharedScope]);
  const text = usePluginTranslation();
  // One word for one action: the host's retry (its offline band says Retry), from the shared copy, not Triage's own.
  const retryLabel = text('happier.plugin-ui.state.retry', 'Retry');
  // During a host Machine outage, retained rows keep their read age and named source failures.
  const hostMachineUnready = readTriageHostMachineReadinessV1(surfaceContext).unready;
  const listPublication = React.useMemo(createTriageListPublicationV1, []);
  // A New task's destination crumb, published by the open draft into the pane band it leads (polish-1130 §4).
  const draftCrumbSlot = React.useMemo(() => createTriageTaskDraftCrumbSlotV1(props.draftPage), [props.draftPage]);
  const window = useTriageListWindow(listPublication);
  const marks = useTriagePinnedEntries();
  const savedViews = useTriageSavedViews();
  /**
   * The ONE configured-action read for this page.
   *
   * The editor writes it and the detail region's controls are built from it, so
   * a second read would let the two disagree about the same durable Account
   * configuration between two settled writes.
   */
  const configuredActions = useTriageActions();
  const subscribeToConfiguredSourceReads = React.useCallback(
    (listener: Parameters<typeof subscribeToTriageConfiguredSources>[2]) =>
      subscribeToTriageConfiguredSources(hostApi, sharedScope, listener),
    [hostApi, sharedScope],
  );
  const configuredSources = useTriageConfiguredSources(subscribeToConfiguredSourceReads);
  // The editor opens only from its launch, so Configure actions, an entry's Edit action…, the standalone detail and
  // core pages all reach this one editor the same way: by opening this page with it (`openTriageActionEditorV1`).
  const [editingActions, setEditingActions] = React.useState<false | Readonly<{ actionId?: string }>>(false);
  React.useEffect(() => {
    const opened = props.actionEditor;
    if (opened !== undefined) setEditingActions(opened.actionId === undefined ? {} : { actionId: opened.actionId });
  }, [props.actionEditor]);
  const viewerAccountId = surfaceContext.accountScope?.accountId;
  const pageLocation = React.useMemo(() => admitTriagePageSubPathV1(props.subPath, viewerAccountId),
    [props.subPath, viewerAccountId]);
  const launchActionEditor = React.useCallback((actionId?: string) => {
    return openTriageActionEditorV1(hostApi, { ...(actionId === undefined ? {} : { actionId }), subPath: pageLocation ?? '' });
  }, [hostApi, pageLocation]);
  const [creatingTask, setCreatingTask] = React.useState(props.createDraft !== undefined);
  const [localTaskDraft, setLocalTaskDraft] = React.useState<ReturnType<typeof stageTriageTaskDraft>>(null);
  const taskDraftId = props.createDraftId ?? localTaskDraft?.input.draftId;
  const taskDraftWrite = useTriageTaskWriteState(creatingTask && taskDraftId !== undefined ? { draftId: taskDraftId } : null);
  React.useEffect(() => {
    if (props.createDraft !== undefined) setCreatingTask(true);
  }, [props.createDraft]);
  // Closing the pane puts the local draft away. A handed-off draft (a message's Create task) has its own lifecycle.
  const onCreateDraftClose = props.onCreateDraftClose;
  const closeTaskDraft = React.useCallback(() => {
    setCreatingTask(false);
    onCreateDraftClose?.();
  }, [onCreateDraftClose]);
  const discardTaskDraft = React.useCallback(() => {
    if (onCreateDraftClose === undefined) {
      localTaskDraft?.discard();
      setLocalTaskDraft(null);
    }
    closeTaskDraft();
  }, [closeTaskDraft, localTaskDraft, onCreateDraftClose]);
  const [editingSources, setEditingSources] = React.useState(false);
  // The one Manage sources row whose typed cause is open (its ⋯ Details), if any.
  const [openSourceDetails, setOpenSourceDetails] = React.useState<string | null>(null);
  const [organizing, setOrganizing] = React.useState(false);
  // Which configured action a bulk press applies; `null` takes the first one the selection is offered.
  const [bulkActionId, setBulkActionId] = React.useState<string | null>(null);
  const reduceSurface = React.useCallback((state: TriageSurfaceStateV1, action: TriageSurfaceActionV1) =>
    reduceTriageSurfaceV1(state, action, props.tasksPage ? 'mine' : undefined), [props.tasksPage]);
  const [surface, dispatch] = React.useReducer(
    reduceSurface,
    pageLocation,
    (subPath) => {
      const state = seedFromLocation(subPath);
      return reduceSurface(state, { kind: 'settledRouteApplied', state });
    },
  );
  /**
   * The snapshot object is replaced only when the store publishes a new one, so
   * deriving the shell state from it once per snapshot keeps the section plan
   * below — and therefore every `List` section identity — stable across renders
   * this window did not cause. Rebuilding that identity every pass is the exact
   * wrong fix `core/SURFACE.md` §4.3 names.
   */
  const storedViews = savedViews.saved?.value.views ?? NO_SAVED_VIEWS;
  const selectedStoredView = React.useMemo(
    () => storedViews.find((view) => view.viewId === surface.selectedViewId) ?? null,
    [storedViews, surface.selectedViewId],
  );
  /**
   * The view the lens presents through, remembered per saved view (PLAN.md r0.41): List rests as the full-width
   * table, Board as one column per group. Choosing one is a lens change like a filter: it holds for the view the
   * reader chose it on, and only an explicit save or update writes it to the saved view.
   */
  const [viewChoice, setViewChoice] = React.useState<Readonly<{
    viewId: string | null;
    view: TriageSavedViewPresentationV1;
  }> | null>(null);
  const collectionView: TriageSavedViewPresentationV1 = viewChoice !== null && viewChoice.viewId === surface.selectedViewId
    ? viewChoice.view
    : selectedStoredView?.view ?? 'list';
  const groupOf = collectionView === 'board' ? readTriageListItemStatusGroup : readTriageListItemGroup;
  const durableStateReachable = marks.unavailableReason === null;
  const readSourceDescriptor = React.useMemo(() => projectTriageSourceDescriptorsV1(surfaceContext.targetedContributions, text),
    [surfaceContext.targetedContributions, text]);
  const viewInventory = React.useMemo(() => surface.filters.tasks === undefined ? TRIAGE_PR_VIEW_INVENTORY_V1
    : planTriageTaskViewInventoryV1(source => readSourceDescriptor(source)?.kinds),
  [readSourceDescriptor, surface.filters.tasks]);
  const state = React.useMemo(
    () => resolveTriageListShellState(window.snapshot, { durableStateReachable, tasks: surface.filters.tasks !== undefined,
      filters: surface.filters, inventory: viewInventory, readSourceDescriptor }),
    [durableStateReachable, window.snapshot, surface.filters, viewInventory, readSourceDescriptor],
  );
  // The row-bearing facts of the state, by identity. The state wrapper is rebuilt whenever any snapshot member
  // moves (pending, freshness, pacing); the rows only when the window does, so row work keys on these.
  const listWindow = state.kind === 'window' ? state : null;
  const listedWindow = listWindow?.window ?? null;
  const selectedFailureCount = listWindow?.failure?.sources.length ?? 0;
  const sourceMachineUnavailable = listWindow?.sourceMachineUnavailable === true;
  const listedStale = state.kind === 'window' && state.stale;
  const listsItems = state.kind === 'window' || state.kind === 'sourcesUnreachable' || state.kind === 'readFailed' || state.kind === 'configureSources';
  const listedEntryRefs = React.useMemo(
    () => listedWindow === null ? [] : listedWindow.rows.map((row) => row.entryRef),
    [listedWindow],
  );
  const sourceInstanceIds = useTriageListSessionActivitySourcesV1(listedWindow);
  const refresh = React.useCallback(() => window.refresh('manual'), [window.refresh]);
  const [listVisible, setListVisible] = React.useState(false);
  const routeRef = React.useRef<{
    observed: string | undefined;
    settled: TriageSettledRouteV1;
    intent: TriageSettledRouteV1;
  } | null>(null);
  if (routeRef.current === null) {
    const initial = { subPath: canonicalTriageSubPathV1(pageLocation), state: surface };
    routeRef.current = { observed: pageLocation, settled: initial, intent: initial };
  }
  const route = routeRef.current;
  // The location owns which detail is visible before the read owns its connection.
  const detailSubPath = route.observed === pageLocation ? route.intent.subPath : pageLocation;
  const routedEntry = React.useMemo(() => parseTriageRouteSubPathV1(detailSubPath).selection, [detailSubPath]);
  const selectedEntry = surface.selection?.entryRef;
  const movedWithinTasks = route.observed !== pageLocation && selectedEntry !== undefined && routedEntry !== null
    && isInternalTaskReferenceV1(selectedEntry) && isInternalTaskReferenceV1(routedEntry);
  const openEntry = movedWithinTasks ? routedEntry : selectedEntry ?? routedEntry;
  const openInternalTask = openEntry !== null && isInternalTaskReferenceV1(openEntry);
  const selectedKey = surface.selection === null ? null : triageEntryRowKey(surface.selection.entryRef);
  const adoptedLaunchRef = React.useRef<TriageEntryDetailLaunchInputV1 | undefined>(undefined);
  if (props.launch !== undefined && surface.selection !== null
    && sameTriageEntryRefV1(surface.selection.entryRef, props.launch.entryRef)
    && surface.selection.sourceInstanceId === props.launch.sourceInstance.sourceInstanceId) {
    adoptedLaunchRef.current = props.launch;
  }
  const startedReturnedReview = React.useRef<TriageEntryDetailLaunchInputV1 | undefined>(undefined);
  const takeReturnedReview = React.useCallback(() => {
    const launch = adoptedLaunchRef.current;
    if (launch?.returnedTask === undefined || startedReturnedReview.current === launch) return false;
    startedReturnedReview.current = launch;
    return true;
  }, []);
  const hasPendingLaunch = props.launch !== undefined && adoptedLaunchRef.current !== props.launch;
  // A direct route qualifies its connection from the Account roster without pulling
  // the parent list window or list-level session links while the cold detail is open.
  const coldDetailCanQualifyWithoutWindow = window.snapshot.window === undefined && (
    surface.selection !== null
    || hasPendingLaunch
    || (routedEntry !== null && (dataClient !== null || configuredSources.loaded))
  );
  // Pause list-level demand/hydration on cold direct detail open or when pushed detail hides the list.
  const listActive = surfaceActivity.active && !coldDetailCanQualifyWithoutWindow && (openEntry === null || listVisible);
  const matchesClaimEntry = React.useMemo(() => {
    const listed = new Set(listedEntryRefs.map(triageEntryRowKey));
    const pinned = new Set(marks.pins.map(pin => triageEntryRowKey(pin.entryRef)));
    // A held row can enter Ready after Workflow release. Observe only retained
    // candidates that match the other filters, without displaying them yet.
    const matchesPotentialReady = surface.filters.ready === true
      ? createTriageListLensMatcherV1({ query: surface.search.query, filters: surface.filters }, undefined, () => true)
      : undefined;
    return (entryRef: TriageEntryRefV1) => {
      const key = triageEntryRowKey(entryRef);
      if (listed.has(key)) return true;
      if (matchesPotentialReady === undefined && !pinned.has(key)) return false;
      const row = window.readOwner?.getRow(key);
      return row != null && (matchesPotentialReady?.(row) ?? true);
    };
  }, [listedEntryRefs, marks.pins, surface.filters, surface.search.query, window.readOwner]);
  const sessionActivity = useTriageListSessionActivityV1({
    entryRefs: listedEntryRefs,
    sourceInstanceIds,
    taskProjection: window.snapshot.taskProjection,
    refreshList: refresh,
    // One link read per pass that actually read each source: an unrelated source settling does not re-read unchanged sources.
    acquisition: window.snapshot.passes,
    sourceAcquisitions: window.snapshot.sourcePasses,
    active: listActive,
    // Pause new list-level session-link reads while an entry detail is open so detail open
    // does not compete against 60 list rows; already-loaded links stay displayed.
    pauseLinkReads: openEntry !== null,
    withSessionTitle: surface.filters.tasks === 'agents',
    observeClaimRelease: true,
    matchesClaimEntry,
  });
  const workflowReleases = React.useMemo(() => new Map(
    Array.from(sessionActivity.releasedClaims).filter(([, release]) => release.workflowStep === true),
  ), [sessionActivity.releasedClaims]);
  React.useEffect(() => {
    window.readOwner?.setWorkflowReleases(workflowReleases);
  }, [window.readOwner, workflowReleases]);
  const listOwnDelete = openEntry === null && !creatingTask && props.ownDelete?.parent === null ? props.ownDelete : undefined;
  const [removedFromList, setRemovedFromList] = React.useState<readonly string[]>(NO_REMOVED_TASKS);
  const ownDeleteRead = useTriageTaskInventory(listOwnDelete === undefined ? null : triageEntryRowKey(listOwnDelete.task),
    true, undefined, false);
  // Undo stands over the list, so it lasts as long as the list is in view, beside an open entry too.
  const listPresented = listVisible || (openEntry === null && !creatingTask);
  const listDeletion = useHeldTaskDeletion({ entryKey: 'tasks', lastRead: ownDeleteRead.list, onApplied: refresh,
    presented: listPresented, setRemoved: setRemovedFromList });
  useArrivedTaskDeletion(listOwnDelete, null, {
    lastRead: ownDeleteRead.list, pending: ownDeleteRead.pending, firstReadFailure: ownDeleteRead.firstReadFailure,
  }, listDeletion.remove);
  const taskAudience = surface.filters.tasks;
  const taskOrderSorted = taskAudience !== undefined && surface.sort !== undefined;
  const personalTaskOrder = usePersonalTaskOrder(taskAudience !== undefined, window.snapshot.taskProjection, refresh);
  const inOwnOrder = taskAudience !== undefined && personalTaskOrder.value !== null;
  const { doneOpen, collapsedGroups, chooseDoneExpanded } = useTriageTaskGroupDisclosure(taskAudience !== undefined);
  const settledSortSources = window.snapshot.configuredSourcesReady ? window.snapshot.configuredSources : undefined;
  const windowLens = React.useMemo(
    () => readTriageWindowLensV1(surface, undefined, settledSortSources),
    [surface, settledSortSources],
  );
  useTriageWindowLensBinding(window.setLens, windowLens);
  const completedSinceMs = windowLens.tasks?.completedSinceMs;
  // Agents membership needs relationship truth even when no live Session has answered.
  const sessionActivityUnavailable = sessionActivity.unavailable
    || (taskAudience === 'agents' && sessionActivity.linksStatus === 'unavailable');
  // A draft opened beside a Discussion has no list behind it: its way back is the Discussion.
  const pageTitle = props.createDraft?.originDiscussion?.title
    ?? (taskAudience === undefined ? TRIAGE_DISPLAY_NAME : text('plugins.triage.tasks.title', 'Tasks'));
  // Seeded with the location at mount; later host moves reach the queue as adoptions.
  const routeQueue = React.useMemo(() => createTriageRouteWriteQueueV1(hostApi, route.settled.subPath), [hostApi, route]);
  React.useEffect(() => {
    // Publish the opening view through the same writer, retaining any entry
    // the route names before the window can qualify the reducer's selection.
    routeQueue.write({
      ...parseTriageRouteSubPathV1(route.settled.subPath),
      filters: route.settled.state.filters,
    });
    return () => { routeQueue.dispose(); };
  }, [route, routeQueue]);
  // A manual read is one pass, and the list's linked-Session join follows each pass once (`passes`); the Session
  // states themselves are watched live. Asking the join to re-read here as well scanned the links twice per press.
  /**
   * `core/CORPUS.md` §4.2. The coordinator may already be refusing to read, and
   * a Refresh press that silently does nothing is exactly the failure it wants
   * surfaced. It is read at render rather than memoized because the answer ages
   * on its own clock, and the deadline is the coordinator's — never re-derived
   * here from lane health.
   *
   * Ageing on its own clock is only half of it: the page also has to notice the
   * moment it printed arrive, or a reader who waits out the stated deadline is
   * left with a control this render disabled and nothing to re-enable it.
   */
  // The toolbar's resting line states the read's age (lab "Updated just now") from the freshness owner's one
  // completion time. It is shown, and so wakes the clock each minute, only while no other line speaks: not while
  // refreshing, and not while "Showing the last known list" (or the body's own failure) says the window is behind.
  // An unready Machine keeps the age of retained rows visible.
  const readAgeAtMs = state.kind === 'window'
    && (hostMachineUnready ? state.window.rows.length > 0 : (!state.refreshing && !(state.showReadWarning && state.failure == null)))
    ? window.snapshot.completedAtMs
    : undefined;
  // Only refresh-pacing refusal deadlines wake TriageShellRoot; the 60s read-age
  // minute clock lives in the leaf toolbar/status components so settled idle causes 0 root renders.
  const eligibilityNowMs = useTriageRefreshEligibilityNowV1(window.snapshot.refreshBlocked, undefined, surfaceActivity.active);
  const refreshState = resolveTriageListRefreshV1(window.snapshot, eligibilityNowMs);

  const pinHandlers = React.useMemo(() => ({
    busyKey: marks.busyKey,
    subscribeBusyKey: marks.subscribeBusyKey,
    getBusyKey: marks.getBusyKey,
    unavailableReason: marks.unavailableReason,
    onSetPinned: marks.setPinned,
  }), [marks.busyKey, marks.getBusyKey, marks.setPinned, marks.subscribeBusyKey, marks.unavailableReason]);
  // List rows read per-row busy via `subscribeBusyKey`/`getBusyKey`, so pinning 1 row never replaces rowEnvironment.
  const rowPinHandlers = React.useMemo(() => ({
    busyKey: null,
    subscribeBusyKey: marks.subscribeBusyKey,
    getBusyKey: marks.getBusyKey,
    unavailableReason: marks.unavailableReason,
    onSetPinned: marks.setPinned,
  }), [marks.getBusyKey, marks.setPinned, marks.subscribeBusyKey, marks.unavailableReason]);

  /**
   * The window's honesty (COLLECTION.md §2): what the loaded rows cover, said in the Collection's footer line,
   * and each way to read more as its own control there. The lanes append another bounded window from the
   * sources while Pinned walks another page of the reader's own marks, so they are two continuations, not one
   * "load more" that reads the wrong thing.
   */
  const windowLoadMore = state.kind === 'window' ? state.body.loadMore : window.snapshot.loadMore;
  const pinsLoadMore = marks.loadMore;
  const loadMoreEntries = window.loadMore;
  const loadMorePins = marks.loadMorePins;
  const suppressFoldContinuation = shouldSuppressTriageTaskFoldContinuationV1({
    window: window.snapshot.window, lens: windowLens, audience: taskAudience,
  });
  const collectionWindow = React.useMemo<HappierCollectionWindow>(() => {
    const entries = planTriageListContinuationV1({ section: 'entries', state: windowLoadMore, text, suppressAvailable: suppressFoldContinuation });
    const pins = planTriageListContinuationV1({ section: 'pins', state: pinsLoadMore, text });
    const continuations = [
      ...(entries.actionLabel === undefined ? [] : [{
        key: 'entries',
        label: entries.actionLabel,
        busy: entries.busy,
        load: () => { void loadMoreEntries(); },
      }]),
      ...(!(marks.more || pinsLoadMore?.kind === 'failed') || pins.actionLabel === undefined ? [] : [{
        key: 'pins',
        label: pinsLoadMore?.kind === 'failed'
          ? pins.actionLabel
          : text('plugins.triage.surface.loadMorePins', 'Load more pins'),
        busy: pins.busy,
        load: loadMorePins,
      }]),
    ];
    return continuations.length === 0 ? HAPPIER_COLLECTION_WINDOW_COMPLETE : { kind: 'partial', continuations };
  }, [loadMoreEntries, loadMorePins, marks.more, pinsLoadMore, suppressFoldContinuation, text, windowLoadMore]);

  /**
   * The rows and the one grouping axis (`ui/list/sections.ts`).
   *
   * The reader's pins are planned even with no window at all (`core/SURFACE.md` §6.2, reachability state 5):
   * they are Collection state. The active lens matches only their retained facts until a source read answers.
   */
  // Pinned entries this mount has read exactly (their detail was opened): the pin then shows what the source said.
  const [exactPinReads, setExactPinReads] = React.useState<ReadonlyMap<string, TriageListRowV1>>(NO_EXACT_PIN_READS);
  const staleCompletedAtMs = listedStale ? window.snapshot.completedAtMs : undefined;
  const pinsByEntry = React.useMemo(() => indexTriagePinsByEntry(marks.pins), [marks.pins]);
  const readPinnedRows = React.useCallback(() => [
    ...exactPinReads.values(),
    ...marks.pins.flatMap(pin => {
      const retained = window.readOwner?.getRow(triageEntryRowKey(pin.entryRef));
      return retained == null ? [] : [retained];
    }),
  ], [exactPinReads, marks.pins, window.readOwner]);
  const workflowSubjectOf = React.useCallback((entryRef: TriageEntryRefV1) =>
    projectTriageSourceWorkflowSubjectV1(readSourceDescriptor(entryRef.source), entryRef.kindId), [readSourceDescriptor]);
  const { releasedClaims } = sessionActivity;
  const taskProjectionEntries = window.snapshot.taskProjection?.entries;
  const taskEntriesByKey = React.useMemo(() => new Map(taskProjectionEntries
    ?.map(entry => [triageEntryRowKey(entry.entryRef), entry] as const)), [taskProjectionEntries]);
  const planItems = React.useCallback<TriageListItemPlannerV1>((rows, previous = NO_LIST_ITEMS, incremental = false, projectDisplayedRow) => {
    const pins = incremental ? rows.flatMap(row => {
      const pin = pinsByEntry.get(triageEntryRowKey(row.entryRef));
      return pin === undefined ? [] : [pin];
    }) : marks.pins;
    return planTriageListItemsV1({
          rows,
          pins,
          readRows: incremental ? [] : readPinnedRows().map(listPublication.projectTaskRow),
          projectDisplayedRow,
          removedKeys: removedFromList,
          lens: { query: windowLens.query, filters: windowLens.filters, sort: windowLens.sort },
          groupOf,
          locale: surfaceContext.locale,
          workflowSubjectOf,
          agentStatesOf: (key) => sessionActivity.agentStates.get(key) ?? [],
          readStoppedTaskWorker: sessionActivity.readStoppedTaskWorker,
          isTaskClaimReleased: row => matchesTriageWorkflowReleaseV1(row, workflowReleases),
          // One freshness owner, stated per row. `text` is the reader's own catalog for the words this plugin
          // authors; the window's `stale` claim is the same one the page's freshness line reads.
          display: { text, stale: listedStale, ...(staleCompletedAtMs === undefined ? {} : { completedAtMs: staleCompletedAtMs }) },
          ...(taskAudience === undefined ? {} : { tasks: {
            audience: taskAudience,
            outsideWorkOf: key => taskEntriesByKey.get(key),
            isGroupTask: key => taskEntriesByKey.get(key)?.groupTask === true,
            jobTasksOf: key => taskEntriesByKey.get(key)?.jobTasks,
            jobRowOf: key => {
              const job = taskEntriesByKey.get(key)?.job;
              return job === undefined ? null : window.readOwner?.getRow(triageEntryRowKey(job)) ?? null;
            },
            completedSinceMs,
            ...(incremental || personalTaskOrder.value === null ? {} : { personalOrder: personalTaskOrder.value.undoneOrder,
              personalAccountId: personalTaskOrder.value.scope.accountId }),
            isTask: viewInventory.includesKind,
            capabilitiesOf: (entryRef) => readSourceDescriptor(entryRef.source)
              ?.kinds.find((kind) => kind.id === entryRef.kindId)?.taskCapabilities,
            hasSessions: (key) => (sessionActivity.linkedSessions.get(key)?.length ?? 0) > 0,
          } }),
    }, previous);
  },
    [completedSinceMs, groupOf, taskEntriesByKey, listPublication, listedStale, staleCompletedAtMs, marks.pins, pinsByEntry, removedFromList, personalTaskOrder.value, readPinnedRows, readSourceDescriptor, workflowReleases, sessionActivity.agentStates, sessionActivity.linkedSessions, sessionActivity.readStoppedTaskWorker, surfaceContext.locale, taskAudience, text, viewInventory, windowLens.filters, windowLens.query, windowLens.sort, workflowSubjectOf]
  );
  listPublication.setPlanner(planItems);
  const items = listsItems ? listPublication.getItems() : NO_LIST_ITEMS;
  const previewMembers = listedWindow?.previewMembers;
  const previewDemand = React.useMemo(() => listsItems && taskAudience === undefined
    ? planTriageListPreviewDemand(previewMembers ?? [], {
      pins: marks.pins, readRows: readPinnedRows(), workflowSubjectOf,
    }, windowLens.filters)
    : [], [listsItems, marks.pins, readPinnedRows, previewMembers, taskAudience, windowLens.filters, workflowSubjectOf]);
  /**
   * A suggestion every entry of a group shares ("Mentioned" on each of 52) is said once, beside the group's own
   * line, instead of as the same chip on every row; a group whose reasons differ keeps them on the rows.
   */
  const sharedGroupReasonsRef = React.useRef<ReadonlyMap<TriageListGroupIdV1, string> | undefined>(undefined);
  const sharedGroupReasons = React.useMemo(() => {
    const next = readTriageSharedGroupReasonsV1(items, sharedGroupReasonsRef.current);
    sharedGroupReasonsRef.current = next;
    return next;
  }, [items]);
  const groupDescription = React.useCallback((group: TriageListGroupIdV1, description: string) => {
    const shared = sharedGroupReasons.get(group);
    return shared === undefined ? description : `${shared} · ${description}`;
  }, [sharedGroupReasons]);
  // PRs & Issues mode never reads `items` inside `groupAxis`; keep it out of deps so single-row updates
  // do not rebuild `collectionGroups` and re-derive the entire Collection tree.
  const taskGroupItems = taskAudience !== undefined ? items : NO_LIST_ITEMS;
  const groupAxis = React.useMemo(() => ({
    axis: taskAudience !== undefined ? [
      { key: 'pinned', title: text('plugins.triage.surface.section.pinned', 'Pinned') },
      ...triageTaskStatusGroups(taskGroupItems, text, text('plugins.triage.tasks.thisWeek', 'This week')),
      { key: 'everythingElse', title: text('plugins.triage.tasks.unclassified', 'Other states') },
    ] : triageReviewGroupAxis(text).map(group => {
      switch (group.key) {
        case 'pinned': return group;
        case 'needsYou': return { ...group, description: groupDescription(group.key, text('plugins.triage.surface.group.needsYou.description', 'You act next')) };
        case 'withAgent': return { ...group, description: groupDescription(group.key, text('plugins.triage.surface.group.withAgent.description', 'A linked session is working')) };
        case 'inReview': return { ...group, description: groupDescription(group.key, text('plugins.triage.surface.group.inReview.description', 'Waiting on someone else')) };
        case 'everythingElse': {
          if (selectedFailureCount > 0) {
            const { label } = readTriageSourceAttentionCopy({ count: selectedFailureCount, text, locale: surfaceContext.locale });
            return { ...group, description: groupDescription(group.key, label) };
          }
          if (sourceMachineUnavailable) return group;
          return { ...group, description: groupDescription(group.key, text('plugins.triage.surface.group.everythingElse.description', 'Nobody is waiting on you')) };
        }
      }
    }),
    groupOf,
  }), [groupDescription, groupOf, selectedFailureCount, sourceMachineUnavailable, surfaceContext.locale, taskGroupItems, taskAudience, text]);

  /**
   * Every listed entry by its key and the group it is filed under (the reducer's section identity), in the
   * order the reader sees them: group by group along the axis, the window's order inside each.
   */
  const rowsByKey = React.useMemo(() => indexTriageListItems(items), [items]);
  const rowCount = rowsByKey.size;
  const rowsByKeyRef = React.useRef<TriageRouteRowIndexV1>(rowsByKey);
  rowsByKeyRef.current = rowsByKey;
  /**
   * The last edit this surface refused because its route would not fit
   * (`core/SURFACE.md` §3.2), and which kind of edit it was.
   *
   * It is state rather than a thrown-away boolean because a refusal the reader
   * cannot see is the failure itself, and it names the edit because "that entry
   * could not be opened" is the wrong sentence for a reader who pressed a
   * filter.
   */
  const [routeRefused, setRouteRefused] = React.useState<'selection' | 'lens' | null>(null);
  /** A legal location the host itself refused after an optimistic edit. */
  const [routeWriteFailure, setRouteWriteFailure] = React.useState<
    'unavailable' | 'rejected' | null
  >(null);
  /**
   * Whether the reader's own lens is hiding rows, read from the one narrowing
   * owner (`ui/state/narrowing.ts`) rather than measured here.
   *
   * Both causes are carried separately because the two consumers need
   * different halves: the empty slot names the cause so it can name the way out
   * of it, while **Clear filters** clears facets only — a route-carried query
   * narrows the window too, but a button that says it clears filters and leaves
   * the query in place would be a control that does nothing.
   */
  const narrowing = readTriageLensNarrowingV1({
    filters: surface.filters,
    query: surface.search.query,
  });

  const [searchDraft, setSearchDraft] = React.useState<Readonly<{ value: string }> | null>(null);
  /**
   * The one submission and settlement path for an optimistic press, a mounted
   * command that awaits the host, or a saved-view rollback.
   */
  const submitRoute = React.useCallback((
    intent: TriageSettledRouteV1,
    lens: TriageRouteLensV1,
    applyOnSettle: TriageSurfaceActionV1 | null,
    routeOptions?: Readonly<{ omitBackLocation?: boolean }>,
  ): Promise<TriageSettledRouteV1 | null> => {
    route.intent = intent;
    if (intent.subPath === route.settled.subPath && !routeQueue.headingElsewhere(intent.subPath)) {
      route.settled = intent;
      if (applyOnSettle !== null) dispatch(applyOnSettle);
      return Promise.resolve(intent);
    }
    if (routeWriteFailure !== null) setRouteWriteFailure(null);
    return new Promise(resolve => {
      routeQueue.write(lens, ({ result, superseded }) => {
        const previous = route.settled;
        if (result?.kind === 'settled') {
          const subPath = canonicalTriageSubPathV1(result.subPath);
          const answer = subPath === intent.subPath ? intent : {
            subPath,
            state: applyTriageSettledSubPathV1({
              candidate: intent.state, previous: previous.state, subPath, rowsByKey: rowsByKeyRef.current,
            }),
          };
          // A coalesced predecessor is still the rollback base. A host move
          // retires the request entirely, so its callback supplies no result.
          route.settled = answer;
          if (!superseded) {
            route.intent = answer;
            if (answer !== intent) {
              if (answer.state.search.query !== intent.state.search.query) setSearchDraft(null);
              dispatch({ kind: 'settledRouteApplied', state: answer.state });
            } else if (applyOnSettle !== null) {
              dispatch(applyOnSettle);
            }
            resolve(answer === intent ? answer : null);
            return;
          }
        } else if (result?.kind === 'refused' && !superseded) {
          route.intent = previous;
          setRouteWriteFailure(result.reason === 'unavailable' ? 'unavailable' : 'rejected');
          if (applyOnSettle === null) dispatch({ kind: 'settledRouteApplied', state: previous.state });
        }
        resolve(null);
      }, routeOptions);
    });
  }, [route, routeQueue, routeWriteFailure]);

  const requestLensEdit = React.useCallback((
    action: TriageSurfaceActionV1,
    refusal: 'selection' | 'lens',
    optimistic: boolean,
    routeOptions?: Readonly<{ omitBackLocation?: boolean }>,
  ): Promise<TriageSettledRouteV1 | null> | null => {
    const next = reduceSurface(surface, action);
    const nextLens = readTriageRouteLensV1(next);
    const located = nextLens.selection === null ? parseTriageRouteSubPathV1(route.intent.subPath).selection : null;
    // An unrelated lens edit may settle while the route still owns an unqualified entry.
    const lens = refusal === 'lens' && located !== null ? { ...nextLens, selection: located } : nextLens;
    const unchanged = (next === surface && !(action.kind === 'detailDismissed' && located !== null)) || (action.kind === 'savedViewApplied'
      && surface.selectedViewId === next.selectedViewId && surface.search.composing === next.search.composing
      && sameTriageSavedViewLensV1(readTriageRouteLensV1(surface), lens));
    if (unchanged && route.intent === route.settled) {
      if (action.kind === 'savedViewApplied') setSearchDraft(null);
      return Promise.resolve(route.settled);
    }

    const preflight = preflightTriageRouteLensV1(lens);
    if (preflight.kind === 'refused') {
      if (routeRefused !== refusal) setRouteRefused(refusal);
      return null;
    }
    if (routeRefused !== null) setRouteRefused(null);
    if (route.intent === route.settled
      && buildTriageRouteSubPathV1(readTriageRouteLensV1(surface)) === route.settled.subPath) {
      // Keep local section/focus facts for rollback when the host's lens agrees.
      route.settled = { subPath: route.settled.subPath, state: surface };
    }
    if (optimistic && !unchanged) {
      if (action.kind !== 'searchChanged') {
        window.setLens(readTriageWindowLensV1(next, undefined, settledSortSources));
      }
      dispatch(action);
    }
    const settled = submitRoute({ subPath: preflight.subPath, state: unchanged ? surface : next },
      lens, optimistic || unchanged ? null : action, routeOptions);
    if (action.kind === 'savedViewApplied') void settled.then(accepted => {
      if (accepted !== null) setSearchDraft(current => current === searchDraft ? null : current);
    });
    return settled;
  }, [reduceSurface, route, routeRefused, searchDraft, settledSortSources, submitRoute, surface, window.setLens]);

  const applyLensEdit = React.useCallback((
    action: TriageSurfaceActionV1,
    refusal: 'selection' | 'lens',
    routeOptions?: Readonly<{ omitBackLocation?: boolean }>,
  ) => {
    void requestLensEdit(action, refusal, true, routeOptions);
  }, [requestLensEdit]);

  const settleLensEditBeforeDurable = React.useCallback(async (
    action: TriageSurfaceActionV1,
    refusal: 'selection' | 'lens' = 'lens',
  ): Promise<TriageSettledLensEditV1 | null> => {
    const accepted = await requestLensEdit(action, refusal, false);
    return accepted === null || route.intent !== accepted ? null : { previous: surface, accepted };
  }, [requestLensEdit, route, surface]);

  const rollbackSettledLensEdit = React.useCallback(async (
    edit: TriageSettledLensEditV1,
  ): Promise<void> => {
    if (route.intent !== edit.accepted) return;
    const lens = readTriageRouteLensV1(edit.previous);
    const preflight = preflightTriageRouteLensV1(lens);
    if (preflight.kind === 'accepted') {
      await submitRoute({ subPath: preflight.subPath, state: edit.previous }, lens,
        { kind: 'settledRouteApplied', state: edit.previous });
    }
  }, [route, submitRoute]);

  const observeRoute = React.useCallback((
    observed: string | undefined,
    pendingOpen: boolean,
    visible: TriageSurfaceStateV1,
  ): string | undefined => {
    if (route.observed === observed) {
      return route.intent === route.settled ? route.settled.subPath : undefined;
    }
    route.observed = observed;
    const subPath = canonicalTriageSubPathV1(observed);
    if (routeQueue.adoptHostLocation(subPath)) return pendingOpen ? subPath : undefined;
    const previous = route.settled;
    if (subPath === previous.subPath && route.intent === previous) return subPath;
    const state = applyTriageSettledSubPathV1({
      candidate: visible, previous: previous.state, subPath, rowsByKey: rowsByKeyRef.current,
    });
    const answer = { subPath, state };
    route.settled = answer;
    route.intent = answer;
    if (routeWriteFailure !== null) setRouteWriteFailure(null);
    if (state.search.query !== previous.state.search.query) setSearchDraft(null);
    if (pendingOpen) return subPath;
    dispatch({ kind: 'settledRouteApplied', state });
    return undefined;
  }, [route, routeQueue, routeWriteFailure]);

  /**
   * The one activation path. The shared `List` reports pointer, touch and
   * keyboard activation through the same key, and a row the window could not
   * qualify carries no instance. An explicit off-window open admits a current active
   * connection through the retained owner, or the Corpus selector for an unseen entry;
   * rendering pins performs no read.
   */
  const [entryOpenFailure, setEntryOpenFailure] = React.useState<(Extract<CorpusExplicitOpenSelectionV1, { kind: 'none' }> & { entryRef: TriageEntryRefV1; routed: boolean; failure?: TriageSourceFailureV1 }) | null>(null);
  const openAdmission = React.useRef({ configuredSources: window.snapshot.configuredSources, selection: surface.selection, readOwner: window.readOwner, entryOpenFailure, applyLensEdit });
  openAdmission.current = { configuredSources: window.snapshot.configuredSources, selection: surface.selection, readOwner: window.readOwner, entryOpenFailure, applyLensEdit };
  // Read at press time through the ref: a callback rebuilt with every window/session update made the row
  // environment every row reads a new value each time, re-rendering every row for nothing.
  const readEntryActivation = React.useCallback((entryRef: TriageEntryRefV1, routeAdmission?: Readonly<{
    configuredSources: TriageListWindowSnapshotV1['configuredSources'];
    settled: boolean;
  }>) => {
    const key = triageEntryRowKey(entryRef);
    const hit = rowsByKeyRef.current.get(key);
    const current = openAdmission.current;
    const retained = current.readOwner?.getRow(key);
    const existingSelection = current.selection !== null && sameTriageEntryRefV1(current.selection.entryRef, entryRef)
      ? current.selection : null;
    let sourceInstanceId = hit?.row.sourceInstanceId
      ?? (existingSelection === null && retained?.selected.kind === 'selected' ? retained.selected.sourceInstanceId : null);
    let unobservedAlternatives: readonly string[] | undefined;
    if (sourceInstanceId === null) {
      // The list owner already published source admission. A delayed local descriptor
      // catalog cannot withdraw that connection; the source owns entry-kind validation.
      const candidates = (routeAdmission?.configuredSources ?? current.configuredSources)
        .filter(source => sameTriageSourceIdentity(source.source, entryRef.source));
      const active = candidates.filter(source => source.available).map(source => source.sourceInstanceId);
      // A sole available connection needs no row to disambiguate it. Otherwise
      // let the first pass answer before qualifying or refusing the route.
      if (routeAdmission?.settled === false && (candidates.length > 1 || active.length === 0)) return null;
      const selected = selectObservationInstance([], active, null, {
        allowUnobserved: true,
        ...(existingSelection === null ? {} : { overrideSourceInstanceId: existingSelection.sourceInstanceId }),
      });
      if (selected.kind === 'none') {
        const failure = candidates.find(source => source.availabilityFailure !== undefined)?.availabilityFailure;
        // Route settlement asks again whenever its inputs are re-derived. An unchanged refusal sets no
        // state, so asking again renders nothing and cannot feed that effect back into itself.
        const previous = current.entryOpenFailure;
        const routed = routeAdmission !== undefined;
        if (previous === null || previous.reason !== selected.reason || previous.routed !== routed
          || !sameTriageEntryRefV1(previous.entryRef, entryRef) || !sameTriageSourceFailureFacts(previous.failure, failure)) {
          setEntryOpenFailure({ ...selected, entryRef, routed, ...(failure === undefined ? {} : { failure }) });
        }
        return selected;
      }
      sourceInstanceId = selected.sourceInstanceId;
      if (existingSelection === null) {
        unobservedAlternatives = selected.unobservedAlternatives;
      }
    }
    if (sourceInstanceId === null) return null;
    if (current.entryOpenFailure !== null) setEntryOpenFailure(null);
    return {
      kind: 'rowActivated' as const,
      sectionId: hit?.sectionId ?? null,
      entryRef,
      sourceInstanceId,
      ...(unobservedAlternatives === undefined ? {} : { unobservedAlternatives }),
    };
  }, []);
  const readRowActivation = React.useCallback((key: string) => {
    const hit = rowsByKeyRef.current.get(key);
    const action = hit === undefined ? null : readEntryActivation(hit.row.entryRef);
    return action?.kind === 'rowActivated' ? action : null;
  }, [readEntryActivation]);
  const activateRow = React.useCallback((key: string) => {
    const action = readRowActivation(key);
    if (action !== null) applyLensEdit(action, 'selection');
  }, [applyLensEdit, readRowActivation]);

  const openWorkTaskRef = React.useRef<(entryRef: TriageEntryRefV1) => void>(() => {});
  openWorkTaskRef.current = entryRef => {
    const action = readEntryActivation(entryRef);
    if (action?.kind === 'rowActivated') applyLensEdit(action, 'selection');
  };
  const openWorkTask = React.useCallback((entryRef: TriageEntryRefV1) => openWorkTaskRef.current(entryRef), []);

  // The exact Task route has a setup-free Account binding. The stored roster
  // owns other connections and list demand, and may settle after this detail.
  const needsBuiltInTaskBinding = dataClient !== null && !window.snapshot.configuredSourcesReady
    && routedEntry !== null && isInternalTaskReferenceV1(routedEntry);
  const builtInTaskBeforeRoster = React.useMemo<TriageMountedConfiguredSourceV1 | undefined>(() => {
    if (!needsBuiltInTaskBinding || configuredSources.loaded) return undefined;
    const record = INTERNAL_TASK_SOURCE_RECORD_V1;
    const configured = record.value.configured;
    return {
      sourceInstanceId: configured.instance.sourceInstanceId,
      configurationRowId: record.rowId,
      configured,
      displayLabel: readInternalTaskSourceNameV1(configured.instance.source, text) ?? INTERNAL_TASK_SOURCE_LABEL_V1,
    };
  }, [configuredSources.loaded, needsBuiltInTaskBinding, text]);
  const effectiveConfiguredSources = React.useMemo<TriageListWindowSnapshotV1['configuredSources']>(() => (
    resolveEffectiveConfiguredSourcesV1({
      configuredSourcesReady: window.snapshot.configuredSourcesReady,
      snapshotConfiguredSources: window.snapshot.configuredSources,
      loaded: configuredSources.loaded,
      sources: configuredSources.sources,
      ...(builtInTaskBeforeRoster === undefined ? {} : { builtInTaskBeforeRoster }),
      targetedContributions: surfaceContext.targetedContributions,
      readSourceDescriptor,
    })
  ), [builtInTaskBeforeRoster, configuredSources.loaded, configuredSources.sources, readSourceDescriptor, surfaceContext.targetedContributions, window.snapshot.configuredSources, window.snapshot.configuredSourcesReady]);
  const configuredSourcesReady = window.snapshot.configuredSourcesReady || configuredSources.loaded;
  const readRoutedEntryActivation = React.useCallback((entryRef: TriageEntryRefV1, windowSettled: boolean) => {
    // The lens effect can invalidate the rendered roster earlier in this commit.
    const current = window.readOwner?.getSnapshot();
    if (current?.configuredSourcesReady === true) {
      return readEntryActivation(entryRef, { configuredSources: current.configuredSources, settled: windowSettled });
    }
    if (!configuredSources.loaded && (builtInTaskBeforeRoster === undefined || !isInternalTaskReferenceV1(entryRef))) return null;
    return readEntryActivation(entryRef, {
      configuredSources: effectiveConfiguredSources,
      settled: configuredSources.loaded && windowSettled,
    });
  }, [builtInTaskBeforeRoster, configuredSources.loaded, effectiveConfiguredSources, window.readOwner, readEntryActivation]);

  /**
   * The one focus producer (`core/SURFACE.md` §3.1).
   *
   * Movement itself belongs to the shared `List`: only it can traverse the
   * whole flattened order, including the rows its virtualizer has not mounted,
   * so this records where the reader IS rather than deciding where they go. It
   * is deliberately not a lens edit — focus is never routed — so it dispatches
   * directly instead of going through the route preflight. A continuation row
   * names no entry and is absent from `rowsByKey`, so it moves no cursor, which
   * is the same rule selection and activation already follow.
   */
  const focusRow = React.useCallback((key: string) => {
    const hit = rowsByKeyRef.current.get(key);
    if (hit === undefined) return;
    dispatch({ kind: 'rowFocused', sectionId: hit.sectionId, entryRef: hit.row.entryRef });
  }, []);

  const toggleFilterValue = React.useCallback((selection: TriageFilterFacetValueV1) => {
    applyLensEdit({ kind: 'filterValueToggled', ...selection }, 'lens');
  }, [applyLensEdit]);
  const clearFilters = React.useCallback(() => {
    applyLensEdit({ kind: 'filtersCleared' }, 'lens');
  }, [applyLensEdit]);
  const clearFilterFacet = React.useCallback((facet: TriageFilterFacetValueV1['facet']) => {
    applyLensEdit({ kind: 'filterFacetCleared', facet }, 'lens');
  }, [applyLensEdit]);
  const changeOrder = React.useCallback((order: TriageSurfaceStateV1['order']) => {
    applyLensEdit({ kind: 'orderChanged', order }, 'lens');
  }, [applyLensEdit]);
  const sortFields = React.useMemo(() => readTriageListSortFieldsV1(
    selectTriageListSourcesV1(window.snapshot.configuredSources, surface.filters),
  ), [window.snapshot.configuredSources, surface.filters]);
  const orderOptions = React.useMemo(() => readTriageOrderOptionsV1(text, sortFields), [text, sortFields]);
  const orderColumns = React.useMemo(() => readTriageOrderColumnsV1(orderOptions, inOwnOrder), [inOwnOrder, orderOptions]);
  const changeSort = React.useCallback((sort: NonNullable<TriageSurfaceStateV1['sort']>) => {
    applyLensEdit({ kind: 'sortChanged', sort }, 'lens');
  }, [applyLensEdit]);
  const changeCollectionOrder = React.useCallback((key: string) => {
    const order = orderOptions.find((option) => option.key === key);
    if (order?.sort !== undefined) changeSort(order.sort);
    else if (order !== undefined) changeOrder(order.key);
  }, [changeOrder, changeSort, orderOptions]);
  const changeSmartPolicy = React.useCallback((smartPolicy: CorpusSmartPolicyV1) => {
    applyLensEdit({ kind: 'smartPolicyChanged', smartPolicy }, 'lens');
  }, [applyLensEdit]);
  const searchInputValue = searchDraft?.value ?? surface.search.query;
  /** The settled query follows the same preflighted path as every routed lens edit. */
  const changeSearch = React.useCallback((query: string) => {
    // Keep the text the reader typed. An address acknowledgment can arrive
    // before the list query commits, so it cannot retire the input's draft.
    setSearchDraft({ value: query });
    React.startTransition(() => {
      void requestLensEdit({ kind: 'searchChanged', query }, 'lens', true);
    });
  }, [requestLensEdit]);
  /**
   * IME draft text is visible in the shared field but reaches neither the
   * corpus window nor the route. Composition end is followed by the shared
   * owner's one settled `onValueChange`, which clears this reducer arm.
   */
  const changeComposingSearch = React.useCallback((text: string | null) => {
    if (text !== null) dispatch({ kind: 'searchComposing', text });
  }, []);

  const configuredViewSources = window.snapshot.configuredSources;
  /**
   * The stored view the REDUCER names, resolved through the one read-side
   * owner. The reducer's id comes from the device's page location; Account KV
   * holds saved definitions only.
   */
  const effectiveView = React.useMemo(() => {
    const saved = savedViews.saved;
    if (saved === null || saved.kind === 'unreadable') return null;
    return resolveTriageEffectiveView({
      saved,
      selectedViewId: surface.selectedViewId,
      configuredSources: configuredViewSources,
    });
  }, [configuredViewSources, savedViews.saved, surface.selectedViewId]);
  const selectedViewId = surface.selectedViewId;
  const chooseCollectionView = React.useCallback((view: TriageSavedViewPresentationV1) => {
    setViewChoice({ viewId: selectedViewId, view });
  }, [selectedViewId]);

  /**
   * One applied saved-view projection becomes this page's lens.
   *
   * The lens is taken from `settings/effectiveView.ts` rather than from the
   * control's own idea of the view, so there is exactly one place a stored view
   * turns into a lens — the same one the restore path uses.
   */
  const readProjectedSelectionAction = React.useCallback((
    projection: CorpusSavedViewsReadV1,
    viewId: string,
  ): TriageSurfaceActionV1 | null => {
    const effective = resolveTriageEffectiveView({
      saved: projection,
      selectedViewId: viewId,
      configuredSources: configuredViewSources,
    });
    if (effective.viewId === null) return null;
    return {
      kind: 'savedViewApplied',
      viewId: effective.viewId,
      query: effective.query,
      filters: effective.filters,
      order: effective.order,
      ...(effective.sort === undefined ? {} : { sort: effective.sort }),
      smartPolicy: effective.smartPolicy,
    };
  }, [configuredViewSources]);

  const selectView = React.useCallback(async (viewId: string | null, signal: AbortSignal): Promise<TriageMountedUiResultV1> => {
    // A published Action may name a view created or changed by another mount.
    // Resolve this explicit selection through the same Account catalog reader.
    const projection = viewId === null ? null : await savedViews.refresh(signal);
    const action = viewId === null
      ? { kind: 'savedViewSelectionCleared' } as const
      : projection === null
        ? null
        : readProjectedSelectionAction(projection, viewId);
    if (action === null) return { status: 'unavailable' };
    return { status: await settleLensEditBeforeDurable(action) === null ? 'rejected' : 'applied' };
  }, [readProjectedSelectionAction, savedViews.refresh, settleLensEditBeforeDurable]);

  const createView = React.useCallback(async (label: string): Promise<boolean> => {
    const expectedRevision = savedViews.revision;
    if (expectedRevision === null) return false;
    const created = await savedViews.administer(triageCreateSavedViewInputV1(label, {
      query: surface.search.query,
      filters: surface.filters,
      order: surface.order,
      ...(surface.sort === undefined ? {} : { sort: surface.sort }),
      smartPolicy: surface.smartPolicy,
      view: collectionView,
    }, expectedRevision));
    if (created === null || created.viewId === null) return false;
    // The name is durable even if choosing the new view cannot settle.
    // Retrying Create after that point would duplicate an already saved view.
    const action = readProjectedSelectionAction(created.projection, created.viewId);
    if (action === null) return true;
    await settleLensEditBeforeDurable(action);
    return true;
  }, [collectionView, readProjectedSelectionAction, savedViews, settleLensEditBeforeDurable, surface.filters, surface.order, surface.sort, surface.search.query, surface.smartPolicy]);

  const renameView = React.useCallback(async (view: CorpusSavedViewV1, label: string): Promise<boolean> => {
    if (savedViews.revision === null) return false;
    // A rename keeps the stored lens, so nothing on screen changes.
    return await savedViews.administer(triageRenameSavedViewInputV1(view, label, savedViews.revision)) !== null;
  }, [savedViews]);

  const updateView = React.useCallback((view: CorpusSavedViewV1) => {
    if (savedViews.revision === null) return;
    // The one explicit write of the lens the reader is looking at. Nothing is
    // dispatched: the lens is already on screen, and it is the stored view that
    // moves to meet it.
    void savedViews.administer(triageUpdateSavedViewInputV1(view, {
      query: surface.search.query,
      filters: surface.filters,
      order: surface.order,
      ...(surface.sort === undefined ? {} : { sort: surface.sort }),
      smartPolicy: surface.smartPolicy,
      view: collectionView,
    }, savedViews.revision));
  }, [collectionView, savedViews, surface.filters, surface.order, surface.sort, surface.search.query, surface.smartPolicy]);

  const deleteView = React.useCallback((view: CorpusSavedViewV1) => {
    const expectedRevision = savedViews.revision;
    if (expectedRevision === null) return;
    void (async () => {
      const route = view.viewId === surface.selectedViewId
        ? await settleLensEditBeforeDurable({ kind: 'savedViewSelectionCleared' })
        : null;
      if (view.viewId === surface.selectedViewId && route === null) return;
      const deleted = await savedViews.administer(
        triageDeleteSavedViewInputV1(view.viewId, expectedRevision),
      );
      if (deleted === null && route !== null) await rollbackSettledLensEdit(route);
    })();
  }, [rollbackSettledLensEdit, savedViews, settleLensEditBeforeDurable, surface.selectedViewId]);

  const facetCensus = window.snapshot.window?.facetCensus;
  const facets = React.useMemo(
    () => planTriageFilterFacetsV1({
      inventory: viewInventory,
      configuredSources: window.snapshot.configuredSources,
      ...(facetCensus === undefined ? {} : { facetCensus }),
      filters: surface.filters,
      readSourceName: (source) => readSourceDescriptor(source)?.displayName,
      readKindName: (source, kindId) => readSourceDescriptor(source)
        ?.kinds.find((kind) => kind.id === kindId)?.displayName,
    }, text),
    [surface.filters, readSourceDescriptor, text, window.snapshot.configuredSources, facetCensus, viewInventory],
  );

  /**
   * The one aggregate action target, read once for this render.
   *
   * The published surface context already reads it through the same owner
   * (`ui/currentContext.ts`), so resolving it here keeps what an agent is told
   * about the selection and what a press acts on as one answer.
   */
  const actionTarget = React.useMemo(
    () => resolveTriageActionTargetV1(surface),
    [surface],
  );

  const openEntryKey = openEntry === null ? null : triageEntryRowKey(openEntry);

  /**
   * The window row behind the selection.
   *
   * The detail region is composed from the projection row, not the display row:
   * the strict detail input needs the applied observation, and the display
   * projection deliberately keeps only what a list row shows.
   */
  const selectedWindowRow = React.useMemo<TriageListRowV1 | null>(() => {
    const selection = surface.selection;
    if (selection === null || state.kind !== 'window') return null;
    const row = state.window.rows.find(
      (candidate) => sameTriageEntryRefV1(candidate.entryRef, selection.entryRef),
    ) ?? window.readOwner?.getRow(triageEntryRowKey(selection.entryRef));
    if (row == null) return null;
    if (row.selected.kind === 'selected'
      && row.selected.sourceInstanceId === selection.sourceInstanceId) return row;
    // `core/SURFACE.md` §3.1: the selection's `sourceInstanceId` IS the
    // selected-observation override, so it outranks the window's own answer for
    // this row wherever the two differ. The window qualifies every row it lists
    // for a reader who has chosen nothing; a reader who HAS chosen — by
    // pressing **View details** on one of two accounts that both observe this
    // entry — must not have that choice re-decided by a tie break.
    //
    // Nothing is substituted when the chosen connection cannot answer: whether
    // it holds a present observation, and whether it is still configured, stay
    // the detail region's and the detail read's own questions, and both already
    // refuse rather than fall through to another account.
    return {
      ...row,
      selected: {
        kind: 'selected',
        sourceInstanceId: selection.sourceInstanceId,
        reason: 'override',
      },
    };
  }, [state, surface.selection, window.readOwner]);
  const selectedSourceSummary = React.useMemo(() => {
    const selection = surface.selection;
    if (selection === null) return null;
    const summary = effectiveConfiguredSources.find(
      (candidate) => candidate.sourceInstanceId === selection.sourceInstanceId,
    );
    return summary ?? null;
  }, [effectiveConfiguredSources, surface.selection]);
  const [detailRefreshGeneration, setDetailRefreshGeneration] = React.useState(0);
  const bindReadConnection = React.useCallback((alternatives: readonly string[], sourceInstanceId: string) => {
    const { selection, applyLensEdit } = openAdmission.current;
    if (selection?.unobservedAlternatives !== alternatives) return;
    applyLensEdit({ kind: 'rowActivated', sectionId: selection.sectionId, entryRef: selection.entryRef, sourceInstanceId }, 'selection');
  }, []);
  const readConnectionRowId = React.useCallback((sourceInstanceId: string) =>
    effectiveConfiguredSources.find(candidate => candidate.sourceInstanceId === sourceInstanceId)?.configurationRowId,
  [effectiveConfiguredSources]);
  // Explicit opens and restored locations share configured-source admission
  // and the same exact read when their entry is outside the list window.
  const { row: selectedRow, completePostMutation, readFailed, accessRefusal, exactReadFailure, exactRead, taskInventory } = useTriagePostMutationRow(
    selectedWindowRow,
    state.kind === 'window' ? state.window.lanes : [],
    surface.selection,
    window.readOwner,
    selectedSourceSummary?.configurationRowId,
    { observeTaskInventory: true, carryTaskInventory: openInternalTask, readConnectionRowId, bindReadConnection,
      onReadWake: () => setDetailRefreshGeneration(generation => generation + 1) },
  );
  // On direct detail open (before get-entry settles into selectedRow), overlap
  // entries/read-detail-v1 (session links) with get-entry so they do not serialize.
  const detailPrefetchSelection = React.useMemo(
    () => selectedRow === null && surface.selection !== null && surface.selection.unobservedAlternatives === undefined
      ? {
          entryRef: surface.selection.entryRef,
          sourceInstanceId: surface.selection.sourceInstanceId,
          ...(selectedSourceSummary?.configurationRowId === undefined
            ? {}
            : { sourceInstanceRowId: selectedSourceSummary.configurationRowId }),
        }
      : null,
    [selectedRow, selectedSourceSummary?.configurationRowId, surface.selection],
  );
  useTriageEntryDetailPrefetch(detailPrefetchSelection, detailRefreshGeneration);
  // The page's one refresh (lab: "Updated · ⟳"): a press re-reads the list and, once, the open entry through its
  // existing exact read; the generation tells the mounted detail's Activity to re-read its source as well.
  const refreshPage = React.useCallback(() => {
    refresh();
    if (surface.selection === null) return;
    setDetailRefreshGeneration((generation) => generation + 1);
    void completePostMutation().catch(() => undefined);
  }, [completePostMutation, refresh, surface.selection]);
  React.useEffect(() => {
    // Only an off-window pin needs this: a window row already answers its own pin.
    if (selectedRow === null || selectedWindowRow !== null) return;
    const key = triageEntryRowKey(selectedRow.entryRef);
    if (!pinsByEntry.has(key)) return;
    setExactPinReads((current) => current.get(key) === selectedRow ? current : new Map(current).set(key, selectedRow));
  }, [pinsByEntry, selectedRow, selectedWindowRow]);
  const selectedConnectionLabel = selectedSourceSummary?.displayLabel ?? null;
  const selectedConfiguredInstance = React.useMemo(() => {
    const selection = surface.selection;
    if (selection === null || selectedSourceSummary?.available !== true) return undefined;
    return configuredSources.sources.find(candidate => candidate.sourceInstanceId === selection.sourceInstanceId
      && sameTriageSourceIdentity(candidate.configured.instance.source, selection.entryRef.source))?.configured
      ?? (builtInTaskBeforeRoster?.sourceInstanceId === selection.sourceInstanceId ? builtInTaskBeforeRoster.configured : undefined);
  }, [builtInTaskBeforeRoster, configuredSources.sources, selectedSourceSummary?.available, surface.selection]);

  /**
   * The last row this window published for the selection the reader is holding
   * (`ui/shell/lastKnownRow.ts`).
   *
   * It follows canonical publication and is adjusted during render because the render
   * that loses the row is the one that has to draw the header: settling it a
   * commit later would blank the entry for a frame and then bring it back,
   * which reads as the surface losing the entry and finding it again.
   */
  const heldRow = React.useRef<TriageLastKnownRowV1 | null>(null);
  const detailLaunch = useTriageRetainedEntryDetailLaunchV1({
    launch: props.launch,
    selectedEntryRef: surface.selection?.entryRef ?? null,
  });

  const selectedReadFailure = exactReadFailure?.failure;
  const lastKnown = exactReadFailure?.refusal === undefined
    ? retainTriageLastKnownRowV1(heldRow.current, surface.selection, selectedRow) : null;
  heldRow.current = lastKnown;
  const lastKnownPinRow = React.useMemo(() => (
    selectedRow !== null || lastKnown === null
      ? null
      : projectTriageWindowRow(lastKnown.row, pinsByEntry, { text })
  ), [lastKnown, pinsByEntry, selectedRow]);
  /**
   * §2.2's header for a selection the window has stopped listing.
   *
   * The source's own detail is deliberately not read from a retained row: the
   * observation it carries is the one this page last saw, and handing a stale
   * observation to `entries/read-detail-v1` would present it to the source as
   * current. So the two members that only that read can supply — the source's
   * own name for itself and for this kind, and the entry's Session links —
   * arrive as "not known here", which is what the projection's nulls already
   * mean. The lane health is the CURRENT one: it is a fact about the connection
   * rather than about the entry, and it has not gone stale.
   */
  const lastKnownHeader = React.useMemo(() => (
    selectedRow !== null || lastKnown === null
      ? null
      : projectTriageDetailHeaderV1({
          row: lastKnown.row,
          lanes: state.kind === 'window' ? state.window.lanes : [],
          connectionLabel: selectedConnectionLabel,
          sourceDescriptor: null,
          linkedSessions: [],
          linkedSessionsHasMore: false,
        })
  ), [lastKnown, selectedConnectionLabel, selectedRow, state]);

  /**
   * The bulk set — a THIRD independent cursor.
   *
   * `core/SURFACE.md` §3.1 keeps `focus` and `selection` as two independent
   * SINGLE cursors, and that independence is load-bearing: keyboard traversal
   * never opens a detail, and opening a detail never moves the reading cursor.
   * A bulk set is neither of them, so it is NOT folded into the reducer: it is
   * the shared `List`'s own keyed multi-selection, the same owner the sessions
   * list binds (`@happier-dev/plugin-ui`'s collection multi-selection), mounted
   * here as an opt-in capability. Copying that reducer into this plugin would
   * be a second answer to what a modified press means.
   *
   * `rows: 'collection'` hands the visible order to the mounted `List` rather
   * than to this shell: only the List can see the rows its virtualizer has not
   * mounted, and a range extension or select-all measured from this file would
   * disagree with what the reader can actually reach.
   *
   * What counts as "the same list" is decided by its own owner
   * (`ui/list/bulkSelectionScope.ts`) rather than spelled here, so the rule can
   * be falsified directly — which is what caught the transient query being part
   * of it and silently clearing the set on every keystroke.
   */
  const bulkSelectionScopeKey = React.useMemo(
    () => readTriageBulkSelectionScopeKeyV1(surface),
    [surface],
  );
  const bulkSelection = useListMultiSelectionController({
    scopeKey: bulkSelectionScopeKey,
    rows: 'collection',
  });
  const windowRows = state.kind === 'window' ? state.window.rows : EMPTY_WINDOW_ROWS;
  const windowRowsRef = React.useRef(windowRows);
  windowRowsRef.current = windowRows;
  const readOwnerRef = React.useRef(window.readOwner);
  readOwnerRef.current = window.readOwner;

  /**
   * The rows a bulk press can still act on after the list has moved under it.
   *
   * A query narrows the corpus walk UPSTREAM of the shared `List`, so a row the
   * reader selected and then typed past is not filtered out of the List's own
   * dataset — it never reaches the List at all, and its eligibility disappears
   * with it. Two facts are therefore held here for exactly as long as the scope
   * lives: the keys, so the selection owner knows those rows are HIDDEN rather
   * than gone, and the payload each one was selected with, so the press can
   * still start a Session or change a pin for an entry the current window no longer lists.
   * Display rows are retained even when an unread pin supplies no Session payload.
   *
   * It is not a second selection: the set itself stays the shared owner's, and
   * this holds nothing the owner has not been told about.
   */
  const retainedBulkEntries = React.useRef(new Map<string, Readonly<{
    session: TriageBulkSelectedEntryV1 | undefined;
    row: TriageListDisplayRowV1 | undefined;
  }>>());
  const [retainedBulkKeys, setRetainedBulkKeys] = React.useState<readonly string[]>(EMPTY_BULK_KEYS);
  React.useEffect(() => {
    // A new scope is a different list, and the owner has already cleared the
    // set for it. Holding payloads from the previous one would let a later
    // press act on entries this scope never listed.
    retainedBulkEntries.current = new Map();
    setRetainedBulkKeys(EMPTY_BULK_KEYS);
  }, [bulkSelectionScopeKey]);
  React.useEffect(() => bulkSelection.subscribe(() => {
    const selected = bulkSelection.getSnapshot().selectedKeys;
    const missingKeys: string[] = [];
    for (const key of selected) {
      if (!retainedBulkEntries.current.has(key)) missingKeys.push(key);
    }
    if (missingKeys.length === 0) return;
    const readOwner = readOwnerRef.current;
    const projected = projectTriageBulkSelectedEntriesV1({
      rows: readOwner === null
        ? windowRowsRef.current
        : missingKeys.flatMap((key) => {
            const row = readOwner.getRow(key);
            return row === null ? [] : [row];
          }),
      keys: missingKeys,
    });
    const entryByKey = new Map(projected.entries.map((entry) => [entry.key, entry]));
    let grew = false;
    for (const key of missingKeys) {
      const entry = entryByKey.get(key);
      const row = rowsByKeyRef.current.get(key)?.row;
      if (entry === undefined && row === undefined) continue;
      retainedBulkEntries.current.set(key, { session: entry, row });
      grew = true;
    }
    // Only a GROWN set re-renders: a deselection leaves the payload held and
    // the key retained, which costs nothing and keeps a reader who unticks and
    // reticks one row from rebuilding the list twice.
    if (grew) setRetainedBulkKeys([...retainedBulkEntries.current.keys()]);
  }), [bulkSelection]);

  const bulkSessions = useTriageBulkEntrySessions();

  /**
   * The ONE answer to "which entry is this selected key", read by both the bar
   * that offers actions and the press that starts them.
   *
   * The CURRENT window answers first, so a press acts on the freshest facts
   * this mount holds; the retained payload answers only for a row the window no
   * longer lists. A key neither can answer for is reported, never dropped.
   */
  const readSelectedBulkEntries = React.useCallback((keys: readonly string[]): Readonly<{
    entries: readonly TriageBulkSelectedEntryV1[];
    unavailableKeys: readonly string[];
  }> => {
    const projected = projectTriageBulkSelectedEntriesV1({
      rows: window.readOwner === null ? windowRowsRef.current
        : keys.flatMap(key => { const row = window.readOwner!.getRow(key); return row === null ? [] : [row]; }),
      keys,
    });
    const freshByKey = new Map(projected.entries.map((entry) => [entry.key, entry]));
    const entries: TriageBulkSelectedEntryV1[] = [];
    const unavailableKeys: string[] = [];
    for (const key of keys) {
      const entry = freshByKey.get(key) ?? retainedBulkEntries.current.get(key)?.session;
      if (entry === undefined) unavailableKeys.push(key);
      else entries.push(entry);
    }
    return { entries, unavailableKeys };
  }, [window.readOwner]);

  const pinBulkSelection = React.useCallback((pinned: boolean, keys: readonly string[]): void => {
    const rows = keys.flatMap(key => {
      const row = rowsByKeyRef.current.get(key)?.row ?? retainedBulkEntries.current.get(key)?.row;
      return row === undefined ? [] : [row];
    });
    void marks.setSelectedPinned(rows, pinned).then(applied => {
      // The reader may clear or change the set while the admitted writes settle.
      const completed = new Set(applied);
      bulkSelection.setSelectedKeys([...bulkSelection.getSnapshot().selectedKeys].filter(key => !completed.has(key)));
    });
  }, [bulkSelection, marks.setSelectedPinned]);

  /**
   * The distinct subjects the live selection declares, from the exact admitted
   * source contribution each row was projected from. The bar narrows what it
   * offers with this and the press refuses per entry with the same fact, so a
   * control that is offered is a control at least one selected entry can run.
   */
  const readBulkEntriesWithSubjects = React.useCallback((keys: readonly string[]) => {
    const selected = readSelectedBulkEntries(keys);
    return {
      ...selected,
      entries: selected.entries.map((entry) => ({
        ...entry,
        workflowSubject: projectTriageSourceWorkflowSubjectV1(readSourceDescriptor(entry.entryRef.source), entry.entryRef.kindId),
      })),
    };
  }, [readSelectedBulkEntries, readSourceDescriptor]);

  const selectedBulkWorkflowSubjects = React.useCallback((keys: readonly string[]) =>
    readTriageBulkWorkflowSubjectsV1(readBulkEntriesWithSubjects(keys).entries), [readBulkEntriesWithSubjects]);

  /** The Ready row whose Take is the running, or the last, bulk press. */
  const takePress = React.useRef<string | null>(null);
  const runBulkAction = React.useCallback((input: Readonly<{
    action: TriageActionV1;
    destination: TriageBulkSessionDestinationV1;
    keys: readonly string[];
    take?: TriageTakeTaskV1;
  }>) => {
    const takeKey = input.take === undefined ? null : input.keys[0] ?? null;
    takePress.current = takeKey;
    void runTriageConfiguredBulkStartV1({
      configuredActions,
      bulk: bulkSessions,
      action: input.action,
      destination: input.destination,
      subjects: selectedBulkWorkflowSubjects(input.keys),
      readSelection: () => {
        const selected = readBulkEntriesWithSubjects(input.keys);
        return {
          ...selected,
          entries: selected.entries.map((entry) => {
            const configured = configuredSources.sources.find(
              (candidate) => candidate.sourceInstanceId === entry.sourceInstance.sourceInstanceId,
            )?.configured;
            const operation = resolveTriageSourcePrepareReviewWorkspaceOperationV1(
              surfaceContext.targetedContributions,
              entry.entryRef.source,
            );
            return {
              ...entry,
              ...(input.take !== undefined && entry.key === takeKey ? { take: input.take } : {}),
              ...(configured === undefined || operation === undefined || entry.reviewWorkspacePreparation === undefined
                ? {}
                : { reviewWorkspace: {
                    operation,
                    preparation: { ...entry.reviewWorkspacePreparation, instance: configured },
                  } }),
            };
          }),
        };
      },
    });
  }, [bulkSessions, configuredActions, configuredSources.sources, readBulkEntriesWithSubjects, selectedBulkWorkflowSubjects, surfaceContext.targetedContributions]);

  const readBulkDestinationUnavailableReason = React.useCallback((input: Readonly<{
    action: TriageActionV1;
    destination: TriageBulkSessionDestinationV1;
    keys: readonly string[];
  }>) => {
    const selection = readBulkEntriesWithSubjects(input.keys);
    return readTriageBulkDestinationUnavailableReasonV1({
      action: input.action,
      destination: input.destination,
      entries: selection.entries,
      unavailableCount: selection.unavailableKeys.length,
    });
  }, [readBulkEntriesWithSubjects]);

  const dismissBulkSelection = React.useCallback(() => {
    bulkSessions.reset();
    bulkSelection.exit();
  }, [bulkSelection, bulkSessions]);

  // Take on a Ready row is the bulk start for that one Task: the same configured Fix, the same bar with its progress,
  // Stop and result. Only the claim is added, decided by the Task's owner.
  const takeAction = taskAudience === undefined || surface.filters.ready !== true ? undefined
    : findInternalTaskStartActionV1(configuredActions.actions);
  const isSelecting = React.useSyncExternalStore(bulkSelection.subscribe,
    () => bulkSelection.getSnapshot().isSelectionMode, () => bulkSelection.getSnapshot().isSelectionMode);
  const takeTask = React.useCallback((key: string) => {
    const row = window.readOwner === null
      ? windowRowsRef.current.find(candidate => triageEntryRowKey(candidate.entryRef) === key) : window.readOwner.getRow(key);
    const selected = row == null ? null : readTriageSelectedObservationV1(row);
    const expectedVersion = selected?.observation.snapshot.version;
    if (takeAction === undefined || expectedVersion === undefined) return;
    const released = releasedClaims.get(key);
    bulkSelection.setSelectedKeys([key]);
    runBulkAction({ action: takeAction, destination: 'oneSessionPerEntry', keys: [key], take: { expectedVersion,
      ...(released === undefined ? {} : { replaceAttempt: released.attemptBinding }) } });
  }, [bulkSelection, releasedClaims, runBulkAction, takeAction, window.readOwner]);
  React.useEffect(() => {
    if (bulkSessions.phase.kind !== 'settled') return;
    // Each row shows the agent that now works on it; a taken one leaves Ready, or shows who has it.
    refresh();
    if (takePress.current === null) return;
    // Started, or taken by somebody else: the row is let go so the others can be taken, and the bar keeps the result.
    if (isTriageTakeOverV1(bulkSessions.phase)) bulkSelection.exit();
  // Once per settled press: the callbacks change with the list this read replaces.
  }, [bulkSessions.phase]);
  const takenKey = takePress.current;

  /**
   * The Collection model over the rows (COLLECTION.md §2): the one grouping axis, the window's honesty, the peek
   * set and the open item. The open item is this page's route selection — the model never pushes history; an
   * open or a close is answered through the same reducer paths a press and a dismissal take.
   */
  const openChangeRef = React.useRef<(key: string | null) => void>(() => undefined);
  const onCollectionOpenChange = React.useCallback((key: string | null) => { openChangeRef.current(key); }, []);
  // A board is read by position, so it keeps every status lane, an empty one included ("Needs you 0" is the good
  // news). Pinned is the reader's own mark, not a status: on the board a pinned entry stays in its status column
  // and its card carries the pin (owner ruling 2026-10-31); the list keeps Pinned as its first group.
  // In a list, an empty Needs you stays as its band and one quiet line while that is the true answer (lab
  // `merged-quiet`): every source answered and nothing the reader chose narrows it.
  const quietNeedsYou = taskAudience === undefined && collectionView !== 'board' && readTriageQuietGroupClaimV1(state, narrowing);
  const quietNeedsYouStatement = text('plugins.triage.surface.group.needsYou.quiet', 'Nothing needs you right now.');
  const collectionGroups = React.useMemo(() => collectionView !== 'board' ? (!quietNeedsYou ? groupAxis : {
    ...groupAxis,
    axis: groupAxis.axis.map((group) => group.key !== 'needsYou' ? group : { ...group, emptyStatement: quietNeedsYouStatement }),
  }) : {
    ...groupAxis,
    axis: groupAxis.axis.filter((group) => group.key !== 'pinned'),
    retainEmpty: true,
  }, [collectionView, groupAxis, quietNeedsYou, quietNeedsYouStatement]);
  const mount = surfaceContext.mount;
  const viewportScopeKey = taskAudience !== undefined && mount.kind === 'destination' && mount.container === 'appPage'
    ? `tasks:${taskAudience}` : undefined;
  const collection = useHappierCollection({
    items,
    keyOf: readTriageListItemKey,
    ...(viewportScopeKey === undefined ? {} : { retainedViewport: { scope: sharedScope, key: viewportScopeKey } }),
    groups: collectionGroups,
    window: collectionWindow,
    // The route and its qualified selection share the same detail slot.
    openKey: creatingTask ? TRIAGE_TASK_DRAFT_KEY_V1 : openEntryKey,
    onOpenChange: onCollectionOpenChange,
    expandable: true,
  });
  const visibleOrder = React.useMemo(
    () => [...rowsByKey.values()].map((hit) => ({
      sectionId: hit.sectionId,
      entryRef: hit.row.entryRef,
    })),
    [rowsByKey],
  );
  const dismissDetail = React.useCallback(() => {
    applyLensEdit({ kind: 'detailDismissed', visibleOrder }, 'selection');
    setDetailTab(null);
  }, [applyLensEdit, visibleOrder]);
  // Tabs not represented by the canonical route stay mount-local. The same
  // controlled value is consumed by source Tabs and the mounted Action.
  const [detailTab, setDetailTab] = React.useState<Readonly<{ key: string; tab: string; sessionId?: string }> | null>(null);
  const [availableDetailTabs, setAvailableDetailTabs] = React.useState<Readonly<{ key: string; tabs: readonly TriageDetailAvailableTabV1[] }> | null>(null);
  const detailTabs = availableDetailTabs?.key === selectedKey ? availableDetailTabs.tabs : undefined;
  const reportDetailTabs = React.useCallback((tabs: readonly TriageDetailAvailableTabV1[] | null) => {
    setAvailableDetailTabs(tabs === null || selectedKey === null ? null : { key: selectedKey, tabs });
  }, [selectedKey]);
  const [detailSessions, setDetailSessions] = React.useState<Readonly<{ key: string; sessions: readonly TriageLinkedSessionProjectionV1[]; loadMore: (() => void) | null }> | null>(null);
  const [detailFixRetry, setDetailFixRetry] = React.useState<Readonly<{ key: string; retry: () => void }> | null>(null);
  const reportDetailFixRetry = React.useCallback((retry: (() => void) | null) => {
    setDetailFixRetry(retry === null || selectedKey === null ? null : { key: selectedKey, retry });
  }, [selectedKey]);
  const chooseDetailTab = React.useCallback((tab: string) => {
    if (selectedKey !== null) setDetailTab((previous) => ({ ...(previous?.key === selectedKey ? previous : {}), key: selectedKey, tab }));
  }, [selectedKey]);
  const reportDetailSessions = React.useCallback((sessions: readonly TriageLinkedSessionProjectionV1[], loadMore: (() => void) | null) => {
    if (selectedKey !== null) setDetailSessions((previous) => previous?.key === selectedKey
      && previous.loadMore === loadMore
      && previous.sessions.length === sessions.length && previous.sessions.every((session, index) =>
        session.sessionId === sessions[index]?.sessionId && session.displayTitle === sessions[index]?.displayTitle)
      ? previous : { key: selectedKey, sessions, loadMore });
  }, [selectedKey]);
  const mountId = React.useId();
  const viewsUnreachable = savedViews.unavailableReason !== null;
  const pinsUnreachable = marks.unavailableReason !== null;
  const sourcesUnreachable = configuredSources.unavailableReason !== null;
  const retryConfiguredSources = configuredSources.retry;
  const sourcePanel = useTriageSourcePanelActionsV1(sharedScope, mountId, selectedKey, surfaceActivity.active, hostApi);
  const configureOffers = React.useMemo(
    () => (hostApi.version().methods.includes('openSurface')
      ? planTriageConfigureSourceOffersV1(surfaceContext.targetedContributions, { text })
      : []),
    [hostApi, surfaceContext.targetedContributions, text],
  );
  // The trackers the Tasks first run offers: the same destinations, only the sources that bring tasks.
  const taskTrackerOffers = React.useMemo(
    () => (taskAudience !== undefined && hostApi.version().methods.includes('openSurface')
      ? [...planTriageConfigureSourceOffersV1(surfaceContext.targetedContributions, { tasks: true, text })].sort(
        (left, right) => left.displayName.localeCompare(right.displayName, surfaceContext.locale))
      : []),
    [hostApi, surfaceContext.locale, surfaceContext.targetedContributions, taskAudience, text],
  );
  /**
   * The source whose page the host refused to open, if one did.
   *
   * A press that silently does nothing is the failure `core/CORPUS.md` §4.2
   * names for **Refresh** and it is the same failure here: the destination is
   * admitted by the host, not by this page, and a Settings page whose renderer
   * cannot be staged is a real refusal a reader would otherwise read as a dead
   * button.
   */
  const [configureRefused, setConfigureRefused] = React.useState<string | null>(null);
  const openConfigureSource = React.useCallback(async (
    offer: TriageConfigureSourceOfferV1,
  ): Promise<void> => {
    setConfigureRefused(null);
    try {
      // A Settings destination carries no launch input and no sub-path; the
      // host's one resolver refuses both, so neither is supplied.
      await hostApi.openSurface(offer.destination);
    } catch {
      setConfigureRefused(offer.displayName);
    }
  }, [hostApi]);
  const { connect: connectSource, connecting: connectingSource } = useConnectTriageSource({
    add: configuredSources.add, openSettings: openConfigureSource, onAdded: refresh,
  });

  /**
   * The source-owned configuration destinations, wherever this page offers them.
   *
   * `core/SURFACE.md` §1.4 gives this surface two source-administration entry
   * points — the compact **Configure sources** action of the screen with nothing
   * usable configured, and **Manage sources** in the ordinary chrome — and routes
   * BOTH through the same generic Plugin Settings destination. They were not the
   * same offer: the first configured connection removed the only control that
   * could reach a source's own page, so a reader who wanted a second connection,
   * or who had to repair the one they had, could only get the offer back by
   * removing it. One builder, so the two places cannot drift into two answers
   * about which destinations exist or how they are opened.
   */
  const [addSourceOpen, setAddSourceOpen] = React.useState(false);
  const addSourceLabel = text('plugins.triage.surface.sources.add', 'Add a source');
  const addSourceOffers = React.useMemo(
    () => [...configureOffers].sort((left, right) => left.displayName.localeCompare(
      right.displayName,
      surfaceContext.locale,
    )),
    [configureOffers, surfaceContext.locale],
  );
  const configuredActionsRef = React.useRef(configuredActions.actions);
  configuredActionsRef.current = configuredActions.actions;
  const selectedBulkWorkflowSubjectsRef = React.useRef(selectedBulkWorkflowSubjects);
  selectedBulkWorkflowSubjectsRef.current = selectedBulkWorkflowSubjects;
  // Subscribe only to the primitive offered bulk-action-ID signature so checkbox toggles 2..K for
  // same-subject rows trigger 0 TriageListShell renders and 0 current-context N*preflight rebuilds.
  // Cache on `(selectedKeys, actions, selectedBulkWorkflowSubjects)` so repeated `useSyncExternalStore`
  // snapshot reads for the same selection never re-invoke `projectTriageBulkSelectedEntriesV1`.
  const bulkOfferedActionKeyCacheRef = React.useRef<Readonly<{
    selected: ReadonlySet<string>;
    actions: typeof configuredActions.actions;
    subjectsOf: typeof selectedBulkWorkflowSubjects;
    key: string;
  }> | null>(null);
  const readBulkOfferedActionKey = React.useCallback((): string => {
    const selected = bulkSelection.getSnapshot().selectedKeys;
    if (selected.size === 0) return '';
    const actions = configuredActionsRef.current;
    const subjectsOf = selectedBulkWorkflowSubjectsRef.current;
    const cached = bulkOfferedActionKeyCacheRef.current;
    if (cached !== null && cached.selected === selected && cached.actions === actions && cached.subjectsOf === subjectsOf) {
      return cached.key;
    }
    const offered = planTriageBulkOfferedActionsV1(actions, subjectsOf([...selected]));
    const key = offered.length < 2 ? '' : offered.map((action) => action.actionId).join('\0');
    bulkOfferedActionKeyCacheRef.current = { selected, actions, subjectsOf, key };
    return key;
  }, [bulkSelection]);
  const bulkOfferedActionKey = React.useSyncExternalStore(
    bulkSelection.subscribe,
    readBulkOfferedActionKey,
    readBulkOfferedActionKey,
  );
  const bulkOfferedActions = React.useMemo(() => {
    if (bulkOfferedActionKey === '') return [];
    const ids = new Set(bulkOfferedActionKey.split('\0'));
    return configuredActions.actions.filter((action) => ids.has(action.actionId));
  }, [bulkOfferedActionKey, configuredActions.actions]);
  const sourceHealthRows = React.useMemo(() => new Map(
    (listWindow?.wholeScanFailure?.sources ?? []).map(failure => [failure.sourceInstanceId, readTriageSourceFailureRowV1(failure, text, surfaceContext.locale)]),
  ), [listWindow?.wholeScanFailure, text, surfaceContext.locale]);
  const runMountedOperation = React.useCallback(async (
    operation: TriageMountedUiOperationV1, signal: AbortSignal,
  ): Promise<TriageMountedUiResultV1> => {
    if (signal.aborted) return { status: 'unavailable' };
    switch (operation.kind) {
      case 'setSourceManagementOpen': setEditingSources(operation.open); break;
      case 'setSourceDiagnosticExpanded':
        if (!editingSources || sourceHealthRows.get(operation.sourceInstanceId)?.details == null) return { status: 'unavailable' };
        setOpenSourceDetails(operation.expanded ? operation.sourceInstanceId : null);
        break;
      case 'setOrganizing': setOrganizing(operation.organizing); break;
      case 'openActionEditor': await launchActionEditor(operation.launch.actionId); break;
      case 'closeActionEditor': setEditingActions(false); break;
      case 'setAddSourceOpen':
        if (!editingSources || addSourceOffers.length < 2) return { status: 'unavailable' };
        setAddSourceOpen(operation.open);
        break;
      case 'configureSource': {
        const offer = configureOffers.find(candidate => `${candidate.destination.pluginId}/${candidate.destination.localId}` === operation.sourceId);
        if (offer === undefined) return { status: 'unavailable' };
        // The person may take minutes in the connect sheet; the press itself is done once it opens.
        void connectSource(offer);
        break;
      }
      case 'selectBulkAction': {
        const offered = planTriageBulkOfferedActionsV1(
          configuredActions.actions,
          selectedBulkWorkflowSubjects([...bulkSelection.getSnapshot().selectedKeys]),
        );
        if (isTriageBulkSessionsPhaseRunningV1(bulkSessions.phase)
          || !offered.some(action => action.actionId === operation.actionId)) return { status: 'unavailable' };
        setBulkActionId(operation.actionId);
        break;
      }
      case 'selectSourceOccurrence':
      case 'loadMoreSourceItems':
      case 'setSourceItemExpanded':
      case 'setSourceOrdering':
      case 'setPublicationFindingIncluded':
      case 'setPublicationWalkthroughIncluded':
      case 'setPublicationVerdict':
      case 'setPublicationSummary':
      case 'revealSourceUser': return { status: 'unavailable' }; // Dispatched to the bound source before this callback.
      case 'focusRow':
      case 'peekRow': {
        const key = triageEntryRowKey(operation.entryRef);
        if (!collection.keys.includes(key)) return { status: 'unavailable' };
        if (operation.kind === 'focusRow') collection.actions.requestFocus(key);
        else if (collection.expanded.has(key) !== (operation.expanded !== false)) collection.actions.toggleExpanded(key);
        break;
      }
      case 'switchView':
        chooseCollectionView(operation.view); break;
      case 'setGroupExpanded': return chooseDoneExpanded(operation.expanded);
      case 'openDetail': {
        const key = triageEntryRowKey(operation.entryRef);
        const action = readEntryActivation(operation.entryRef);
        if (action === null || action.kind === 'none') return { status: 'unavailable' };
        if (operation.tab !== undefined) {
          const descriptor = readSourceDescriptor(operation.entryRef.source);
          const kind = descriptor?.kinds.find((candidate) => candidate.id === operation.entryRef.kindId);
          const composition = planTriageDetailTabsV1({ workflowSubject: kind?.workflowSubject ?? null, entryTabs: kind?.detailTabs, fixPullRequest: null });
          if (composition.kind !== 'tabs' || !(composition.tabs.some((tab) => tab.frameId === operation.tab)
            || operation.tab === 'session' && composition.sessionTab)) return { status: 'unavailable' };
        }
        if (await settleLensEditBeforeDurable(action) === null) return { status: 'rejected' };
        // A settled selection is an issued effect. Complete its tab intent even
        // when publishing that new selection retires the invoking command.
        setDetailTab({ key, tab: operation.tab ?? 'overview' });
        break;
      }
      case 'closeDetail':
        if (creatingTask) {
          if (taskDraftWrite.busy) return { status: 'unavailable' };
          discardTaskDraft();
          break;
        }
        if (await settleLensEditBeforeDurable({ kind: 'detailDismissed', visibleOrder }, 'selection') === null) return { status: 'rejected' };
        setDetailTab(null);
        break;
      case 'attachEntry':
      case 'removeEntry':
        // Attachment intents address a mounted picker, never this list page.
        return { status: 'unavailable' };
      case 'selectDetailTab':
        if (selectedKey === null || !detailTabs?.some((tab) => tab.value === operation.tab)) return { status: 'unavailable' };
        chooseDetailTab(operation.tab);
        break;
      case 'selectLinkedSession':
        if (selectedKey === null || detailSessions?.key !== selectedKey
          || !detailSessions.sessions.some((session) => session.sessionId === operation.sessionId)) return { status: 'unavailable' };
        setDetailTab({ key: selectedKey, tab: 'session', sessionId: operation.sessionId });
        break;
      case 'setLens': {
        const smartPolicy = operation.smartPolicy === undefined ? surface.smartPolicy : parseCorpusSmartPolicy(operation.smartPolicy);
        if (smartPolicy === null) return { status: 'rejected' };
        // Old Tasks URLs seed Mine when the route omits an audience. Leave that
        // compatibility entrance when choosing PRs, so reload keeps the choice.
        if (props.tasksPage && operation.filters.tasks === undefined) {
          const location = preflightTriageRouteLensV1({ ...readTriageRouteLensV1(surface),
            query: operation.query, filters: operation.filters, order: operation.order, sort: operation.sort, smartPolicy });
          if (location.kind === 'refused') return { status: 'rejected' };
          const selection = surface.selection;
          const launch = selection === null ? undefined : buildTriageEntryDetailLaunchInput({
            entryRef: selection.entryRef,
            sourceInstance: { source: selection.entryRef.source, sourceInstanceId: selection.sourceInstanceId },
            originComposer: detailLaunch?.originComposer,
            fixIssue: detailLaunch?.fixIssue,
          });
          await hostApi.openSurface(TRIAGE_ENTRY_DETAIL_DESTINATION_V1, launch, { subPath: location.subPath, signal });
          break;
        }
        if (await settleLensEditBeforeDurable({ kind: 'savedViewApplied', viewId: surface.selectedViewId,
          query: operation.query, filters: operation.filters, order: operation.order, sort: operation.sort, smartPolicy }) === null) return { status: 'rejected' };
        break;
      }
      case 'selectSavedView': return await selectView(operation.viewId, signal);
      case 'setSelection': {
        const keys = operation.entryRefs.map(triageEntryRowKey);
        if (keys.some((key) => !bulkSelection.getSnapshot().eligibleKeys.has(key))) return { status: 'unavailable' };
        bulkSelection.setSelectedKeys(keys);
        break;
      }
      case 'retryAccountData':
        if (!viewsUnreachable && !pinsUnreachable && !sourcesUnreachable) return { status: 'unavailable' };
        if (viewsUnreachable) savedViews.retry();
        if (pinsUnreachable) marks.retry();
        if (sourcesUnreachable) retryConfiguredSources();
        break;
      case 'retrySessionActivity':
        if (!sessionActivityUnavailable) return { status: 'unavailable' };
        sessionActivity.retry();
        break;
      case 'retryFixPullRequests':
        if (detailFixRetry === null || detailFixRetry.key !== selectedKey) return { status: 'unavailable' };
        detailFixRetry.retry();
        break;
      case 'retryRun':
        if (!canRetryTriageBulkSessionsForSelectionV1(bulkSessions, bulkSelection.getSnapshot().selectedKeys)) return { status: 'unavailable' };
        bulkSessions.retry();
        break;
      case 'cancelRun':
        if (!isTriageBulkSessionsPhaseRunningV1(bulkSessions.phase)) return { status: 'unavailable' };
        bulkSessions.cancel();
        break;
      case 'refresh':
        if (refreshState.kind === 'blocked') return { status: 'unavailable' };
        refreshPage();
        break;
      case 'loadMore': {
        if (operation.section === 'linkedSessions') {
          if (selectedKey === null || detailSessions?.key !== selectedKey || detailSessions.loadMore === null) return { status: 'unavailable' };
          detailSessions.loadMore();
          break;
        }
        const continuation = collectionWindow.kind === 'partial'
          ? collectionWindow.continuations.find((candidate) => candidate.key === operation.section)
          : undefined;
        if (continuation === undefined || continuation.busy) return { status: 'unavailable' };
        if (operation.section === 'entries') await loadMoreEntries();
        else await loadMorePins();
        break;
      }
    }
    return { status: 'applied' };
  }, [creatingTask, taskDraftWrite.busy, discardTaskDraft, configuredActions.actions, selectedBulkWorkflowSubjects, addSourceOffers, configureOffers, editingSources, launchActionEditor, connectSource, sourceHealthRows, retryConfiguredSources, sourcesUnreachable, bulkSelection, bulkSessions, chooseCollectionView, chooseDetailTab, chooseDoneExpanded, collection.actions, collection.expanded, collection.keys, collectionWindow, surfaceContext, detailLaunch, detailTabs, detailSessions, detailFixRetry, hostApi, loadMoreEntries, loadMorePins, marks.retry, pinsUnreachable, props.tasksPage, readEntryActivation, readSourceDescriptor, refreshPage, refreshState.kind, savedViews.retry, selectView, selectedKey, sessionActivity.retry, sessionActivityUnavailable, settleLensEditBeforeDurable, surface, taskAudience, viewsUnreachable, visibleOrder]);
  const mountedOperationRef = React.useRef(runMountedOperation);
  React.useLayoutEffect(() => { mountedOperationRef.current = runMountedOperation; }, [runMountedOperation]);
  React.useLayoutEffect(() => sharedScope === null || !surfaceActivity.active ? undefined : bindTriageMountedUiActions(
    sharedScope, mountId, (operation, signal) => mountedOperationRef.current(operation, signal),
  ), [mountId, sharedScope, surfaceActivity.active]);
  const executeMountedOperation = React.useCallback((operation: TriageMountedUiOperationV1) => {
    executeTriageMountedUiAction(hostApi, mountId, operation, text);
  }, [hostApi, mountId, text]);
  const requestRefresh = () => executeMountedOperation({ kind: 'refresh' });
  const editAction = React.useCallback((actionId?: string) => {
    executeMountedOperation({ kind: 'openActionEditor', launch: buildTriageActionEditorLaunchInputV1(actionId) });
  }, [executeMountedOperation]);
  const configureSource = React.useCallback((offer: TriageConfigureSourceOfferV1) => {
    executeMountedOperation({ kind: 'configureSource', sourceId: `${offer.destination.pluginId}/${offer.destination.localId}` });
  }, [executeMountedOperation]);
  const chooseLinkedSession = React.useCallback((sessionId: string) => {
    executeMountedOperation({ kind: 'selectLinkedSession', sessionId });
  }, [executeMountedOperation]);
  const retryDetailFixPullRequests = React.useCallback(() => {
    executeMountedOperation({ kind: 'retryFixPullRequests' });
  }, [executeMountedOperation]);
  const loadMoreLinkedSessions = React.useCallback(() => {
    executeMountedOperation({ kind: 'loadMore', section: 'linkedSessions' });
  }, [executeMountedOperation]);
  /**
   * The destination's two views (owner ruling Q1): Tasks and PRs & Issues are one lens apart. The page's switch and
   * the agent's commands apply the same mounted operation, so a view chosen either way settles the same location.
   */
  const pageViewOperations = React.useMemo<Record<'tasks' | 'prs', Extract<TriageMountedUiOperationV1, { kind: 'setLens' }>>>(() => {
    // Ready asks about Tasks only; no entry of the other view answers it.
    const { tasks: _tasks, ready: _ready, ...prsFilters } = surface.filters;
    return {
      tasks: { kind: 'setLens', query: surface.search.query, filters: { ...surface.filters, tasks: taskAudience ?? 'mine' },
        order: surface.order, ...(surface.sort === undefined ? {} : { sort: surface.sort }),
        smartPolicy: surface.smartPolicy },
      prs: { kind: 'setLens', query: surface.search.query, filters: prsFilters, order: surface.order,
        ...(surface.sort === undefined ? {} : { sort: surface.sort }),
        smartPolicy: surface.smartPolicy },
    };
  }, [surface.filters, surface.order, surface.sort, surface.search.query, surface.smartPolicy, taskAudience]);
  const mountedCommands = React.useMemo(() => {
    const command = (title: string, operation: TriageMountedUiOperationV1): CurrentUiCommandDeclarationV1 => ({
      title, command: { kind: 'executeAction', action: TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1, input: { mountId, operation } },
    });
    return [
      command(text('plugins.triage.tasks.title', 'Tasks'), pageViewOperations.tasks),
      command(TRIAGE_DISPLAY_NAME, pageViewOperations.prs),
      command(editingSources ? text('plugins.triage.surface.close', 'Close') : text('plugins.triage.surface.sources.manage', 'Manage sources'),
        { kind: 'setSourceManagementOpen', open: !editingSources }),
      ...(editingSources || listWindow?.outsideSourcesAttention == null ? [] : [command(
        text('plugins.triage.surface.sources.outsideAttention.review', 'Review'), { kind: 'setSourceManagementOpen', open: true },
      )]),
      ...(editingSources ? configuredSources.sources.flatMap(source => sourceHealthRows.get(source.sourceInstanceId)?.details == null ? [] : [command(
        `${openSourceDetails === source.sourceInstanceId ? text('plugins.triage.surface.sources.hideDetails', 'Hide details') : text('plugins.triage.surface.detail.tab.details', 'Details')}: ${source.displayLabel}`,
        { kind: 'setSourceDiagnosticExpanded', sourceInstanceId: source.sourceInstanceId, expanded: openSourceDetails !== source.sourceInstanceId },
      )]) : []),
      command(organizing ? text('plugins.triage.sessionLinks.done', 'Done') : text('plugins.triage.surface.organizeList', 'Organize list'),
        { kind: 'setOrganizing', organizing: !organizing }),
      ...(editingActions ? [command(text('plugins.triage.surface.actions.close', 'Done'), { kind: 'closeActionEditor' })]
        : [command(text('plugins.triage.surface.actions.configure', 'Configure actions'), { kind: 'openActionEditor', launch: buildTriageActionEditorLaunchInputV1() })]),
      ...(editingSources && addSourceOffers.length > 1 ? [command(addSourceLabel, { kind: 'setAddSourceOpen', open: !addSourceOpen })] : []),
      ...configureOffers.map(offer => command(offer.displayName, {
        kind: 'configureSource', sourceId: `${offer.destination.pluginId}/${offer.destination.localId}`,
      })),
      ...(organizing || bulkOfferedActions.length < 2 || isTriageBulkSessionsPhaseRunningV1(bulkSessions.phase) ? [] : bulkOfferedActions).map(action => {
        const key = readTriageActionTitleKeyV1(action);
        return command(`${text('plugins.triage.surface.bulk.action', 'Action')}: ${key === null ? action.label : text(key, action.label)}`,
          { kind: 'selectBulkAction', actionId: action.actionId });
      }),
      ...(taskAudience === undefined ? [] : [command(
        `${doneOpen ? text('plugins.triage.tasks.hideDone', 'Hide') : text('plugins.triage.tasks.showDone', 'Show')} ${text('plugins.triage.tasks.completed', 'Done')}`,
        { kind: 'setGroupExpanded', group: 'completed', expanded: !doneOpen },
      )]),
      ...(taskAudience === undefined ? [] : readTriageTaskAudienceChoices(text).map(({ value: audience, label }) => command(
        label,
        { kind: 'setLens', query: surface.search.query, filters: { ...surface.filters, tasks: audience }, order: surface.order,
          ...(surface.sort === undefined ? {} : { sort: surface.sort }), smartPolicy: surface.smartPolicy },
      ))),
      ...(detailSessions?.key !== selectedKey || detailSessions.loadMore === null ? [] : [command(
        `${text('plugins.triage.surface.loadMore', 'Load more')} ${text('plugins.triage.surface.detail.sessions', 'Sessions')}`,
        { kind: 'loadMore', section: 'linkedSessions' },
      )]),
      // Keep continuation reachable before per-row commands fill the host's
      // existing bounded current-context projection.
      ...[...sourcePanel.commands.filter(({ operation }) => operation.kind === 'loadMoreSourceItems'),
        ...sourcePanel.commands.filter(({ operation }) => operation.kind !== 'loadMoreSourceItems')].map(({ title, operation }): CurrentUiCommandDeclarationV1 => ({
        title, command: { kind: 'executeAction', action: triageSourcePanelActionIdV1(operation), input: { mountId, operation } },
      })),
      command(text('plugins.triage.currentContext.board', 'Switch to Board'), { kind: 'switchView', view: 'board' }),
      command(text('plugins.triage.currentContext.list', 'Switch to List'), { kind: 'switchView', view: 'list' }),
      ...(creatingTask
        ? taskDraftWrite.busy ? [] : [command(text('plugins.triage.tasks.cancel', 'Cancel'), { kind: 'closeDetail' })]
        : selectedKey === null ? [] : [command(text('plugins.triage.currentContext.closeDetail', 'Close detail'), { kind: 'closeDetail' })]),
      ...(selectedKey === null || !detailTabs ? [] : detailTabs.map((tab) => command(
        text('plugins.triage.currentContext.selectTab', 'Select {tab} tab', { tab: tab.title }), { kind: 'selectDetailTab', tab: tab.value },
      ))),
      ...(detailSessions?.key !== selectedKey ? [] : detailSessions.sessions.map((session) => command(
        text('plugins.triage.currentContext.selectLinkedSession', 'Select session {title}', { title: session.displayTitle ?? text('session.untitled', 'Untitled session') }),
        { kind: 'selectLinkedSession', sessionId: session.sessionId },
      ))),
      ...(refreshState.kind !== 'blocked' ? [command(text('plugins.triage.currentContext.refresh', 'Refresh PRs & Issues'), { kind: 'refresh' })] : []),
      ...(collectionWindow.kind !== 'partial' ? [] : collectionWindow.continuations.flatMap((continuation) => continuation.busy ? [] : [
        command(continuation.label, { kind: 'loadMore', section: continuation.key === 'pins' ? 'pins' : 'entries' }),
      ])),
      command(text('plugins.triage.currentContext.clearSelection', 'Clear bulk selection'), { kind: 'setSelection', entryRefs: [] }),
      ...(bulkSessions.retryable ? [command(text('plugins.triage.surface.bulk.retry', 'Try again'), { kind: 'retryRun' })] : []),
      ...(viewsUnreachable || pinsUnreachable ? [command(text('plugins.triage.surface.actions.retry', 'Retry'), { kind: 'retryAccountData' })] : []),
      ...(sessionActivityUnavailable ? [command(text('plugins.triage.surface.actions.retry', 'Retry'), { kind: 'retrySessionActivity' })] : []),
      ...(detailFixRetry === null || detailFixRetry.key !== selectedKey ? [] : [command(
        `${text('plugins.triage.surface.actions.retry', 'Retry')}: ${text('plugins.triage.surface.detail.fixPr.title', 'Fix pull request')}`,
        { kind: 'retryFixPullRequests' },
      )]),
      ...(isTriageBulkSessionsPhaseRunningV1(bulkSessions.phase) ? [command(text('plugins.triage.surface.bulk.cancel', 'Stop'), { kind: 'cancelRun' })] : []),
    ];
  }, [creatingTask, taskDraftWrite.busy, bulkOfferedActions, addSourceLabel, addSourceOffers, addSourceOpen, configureOffers, configuredSources.sources, editingActions, editingSources, listWindow?.outsideSourcesAttention, openSourceDetails, organizing, sourceHealthRows, bulkSessions.phase, bulkSessions.retryable, collectionWindow, detailTabs, detailSessions, detailFixRetry, doneOpen, mountId, pageViewOperations, pinsUnreachable, refreshState.kind, selectedKey, sessionActivityUnavailable, sourcePanel.commands, surface.filters, surface.order, surface.sort, surface.search.query, surface.smartPolicy, taskAudience, text, viewsUnreachable]);
  // Focus and IME composition are local reader state, not published context.
  // Keep that producer's inputs stable so moving the cursor does not retire
  // and recreate every host command address for an unchanged selection/lens.
  const currentContextSurface = React.useMemo(() => ({
    selection: surface.selection,
    order: surface.order,
    ...(surface.sort === undefined ? {} : { sort: surface.sort }),
    smartPolicy: surface.smartPolicy,
    filters: surface.filters,
    selectedViewId: surface.selectedViewId,
    search: { query: surface.search.query },
  }), [surface.selection, surface.order, surface.sort, surface.smartPolicy, surface.filters, surface.selectedViewId, surface.search.query]);
  // A failed refresh keeps the read the page still shows, and so its name.
  const publishedDetailRow = openEntryKey !== selectedKey || (readFailed && exactReadFailure?.stale !== true) ? null : selectedRow;
  const detailUsesWindowRow = publishedDetailRow !== null && publishedDetailRow === selectedWindowRow;
  const projectCurrentContext = React.useCallback((
    visibleRows: readonly TriageListRowV1[], currentSelectedRow?: TriageListRowV1,
  ) => projectTriageCurrentUiContextV1({
    surface: currentContextSurface, visibleRows, mountedCommands,
    // Without a read of its own, an outside entry keeps the name the list shows.
    ...(openEntry === null || (!openInternalTask && publishedDetailRow === null) ? {} : { openDetail: {
      entryRef: openEntry,
      row: detailUsesWindowRow && currentSelectedRow?.selected.kind === 'selected'
        && currentSelectedRow.selected.sourceInstanceId === currentContextSurface.selection?.sourceInstanceId
        ? currentSelectedRow : publishedDetailRow,
      ...(openInternalTask ? { fallbackLabel: text('plugins.triage.text.task', 'Task') } : {}),
    } }),
    mountedAction: { action: { pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, localId: TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1 }, mountId },
    ...(detailSessions?.key !== selectedKey ? {} : { linkedSessions: {
      ids: detailSessions.sessions.map((session) => session.sessionId),
      selectedId: detailSessions.sessions.find((session) => session.sessionId === (detailTab?.key === selectedKey ? detailTab.sessionId : null))?.sessionId
        ?? detailSessions.sessions[0]?.sessionId ?? null,
    } }),
    formatOpenEntryTitle: (title) => text('plugins.triage.currentContext.openEntry', 'Open {title}', { title }),
  }), [detailSessions, detailTab, selectedKey, mountId, mountedCommands, currentContextSurface, openEntry, openInternalTask, publishedDetailRow, detailUsesWindowRow, text]);
  const currentUiContext = React.useMemo(() => {
    if (window.readOwner !== null) return null;
    return projectCurrentContext(state.kind === 'window'
      ? state.window.rows.filter(row => rowsByKey.has(triageEntryRowKey(row.entryRef)))
      : EMPTY_WINDOW_ROWS);
  }, [window.readOwner, state, rowsByKey, projectCurrentContext]);
  const contextPublication = React.useMemo(() => window.readOwner === null ? undefined : {
    subscribe: (listener: () => void) => window.readOwner!.subscribe(change => {
      // This layout subscriber can run before the shell's external-store subscriber.
      listPublication.synchronize(window.readOwner!.getSnapshot(), change);
      // Structure/metadata already schedule the shell's layout publication.
      // Only row-local changes bypass that render and need a direct publication.
      if (!change.structureChanged && !change.metadataChanged) listener();
    }),
    read: () => {
      const rows = window.readOwner!.getSnapshot().window?.rows ?? EMPTY_WINDOW_ROWS;
      const currentItems = listPublication.getItems();
      const index = indexTriageListItems(currentItems);
      rowsByKeyRef.current = index;
      windowRowsRef.current = rows;
      const selected = selectedKey === null ? null : window.readOwner!.getRow(selectedKey);
      heldRow.current = retainTriageLastKnownRowV1(heldRow.current, currentContextSurface.selection, selected);
      return projectCurrentContext(rows.filter(row => index.has(triageEntryRowKey(row.entryRef))), selected ?? undefined);
    },
  }, [window.readOwner, state, rowsByKey, listPublication, currentContextSurface.selection, selectedKey, projectCurrentContext]);
  useTriageCurrentUiContextPublication(hostApi, currentUiContext, contextPublication);
  openChangeRef.current = (key) => {
    if (key === TRIAGE_TASK_DRAFT_KEY_V1) return;
    // Opening a row, or closing the pane, puts the draft away: nothing was sent while it was a draft.
    if (creatingTask) {
      closeTaskDraft();
      if (key === null) return;
    }
    if (key === null) dismissDetail();
    else activateRow(key);
  };
  const dismissRemovedRef = React.useRef<(removed: readonly string[]) => void>(() => undefined);
  dismissRemovedRef.current = removed => {
    const selection = route.intent.state.selection;
    if (selection !== null && removed.includes(triageEntryRowKey(selection.entryRef))) dismissDetail();
  };
  React.useEffect(() => { dismissRemovedRef.current(removedFromList); }, [removedFromList]);
  const deleteTaskRef = React.useRef(listDeletion.remove);
  deleteTaskRef.current = listDeletion.remove;
  // Stable: the open Task changes with every letter of a search, and the rows must not be drawn again for it.
  const onDeleteTask = React.useCallback((row: Pick<TriageListItemV1['row'], 'key' | 'entryRef' | 'title'>) => {
    void deleteTaskRef.current({ key: row.key, ref: row.entryRef, title: row.title });
  }, []);
  /** The shared row facts the Collection's rows read: Pin/Unpin, and the one open path (the peek's Open). */
  const rowEnvironment = React.useMemo(
    () => ({ handlers: rowPinHandlers, onOpen: onCollectionOpenChange, openWorkTask, onTaskApplied: refresh, onDeleteTask,
      ...(takeAction === undefined ? {} : { take: { disabled: isSelecting, onTake: takeTask,
        // A Task shared for viewing offers no transitions, so nothing to take.
        canTake: (item: TriageListItemV1) => (item.task?.transitions?.length ?? 0) > 0
          && (item.task?.readiness?.ready === true
            || (releasedClaims.has(item.key) && readInternalTaskStartBlockV1(item.task?.readiness) === undefined)) } }) }),
    [isSelecting, onCollectionOpenChange, onDeleteTask, openWorkTask, refresh, releasedClaims, rowPinHandlers, takeAction, takeTask],
  );
  const itemAnatomy = useTriageListAnatomyV1({
    readSourceDescriptor,
    organizing,
    sortFields,
    sharedGroupReasons,
    tasks: taskAudience !== undefined,
    taskAudience,
    taskItems: taskAudience !== undefined ? items : undefined,
    taskGroupOf: groupOf,
    readBlockerName: listPublication.getBlockerName,
    personalTaskOrder: personalTaskOrder.available ? personalTaskOrder.value : null,
    onTaskOrderOutcome: personalTaskOrder.onDropOutcome,
    sorted: taskOrderSorted,
    onTaskApplied: refresh,
    pinMarks: collectionView === 'board',
  });
  // Every row names its own selection below; the current detail must not
  // replace all row destinations when the rest of the lens is unchanged.
  const routeLens = React.useMemo(() => readTriageRouteLensV1({ ...surface, selection: null }), [
    surface.order, surface.sort, surface.smartPolicy, surface.filters, surface.search.query, surface.selectedViewId,
  ]);
  const destinationCache = React.useMemo(
    () => new WeakMap<TriageListItemV1, Readonly<{ destination: typeof TRIAGE_ENTRY_DETAIL_DESTINATION_V1; subPath: string }> | null>(),
    [routeLens],
  );
  const anatomy = React.useMemo(() => ({
    ...itemAnatomy,
    destination: (item: TriageListItemV1) => {
      if (destinationCache.has(item)) return destinationCache.get(item) ?? null;
      const location = preflightTriageRouteLensV1({ ...routeLens, selection: item.row.entryRef });
      const resolved = location.kind === 'refused' ? null : { destination: TRIAGE_ENTRY_DETAIL_DESTINATION_V1, subPath: location.subPath };
      destinationCache.set(item, resolved);
      return resolved;
    },
  }), [destinationCache, itemAnatomy, routeLens]);

  useTriageSavedViewBinding({
    saved: savedViews.saved,
    selectedViewId: surface.selectedViewId,
    applyLensEdit,
  });
  useTriageSettledLocation({
    observeRoute,
    subPath: pageLocation,
    launch: props.launch,
    pageLaunch: props.pageLaunch,
    configuredSources: effectiveConfiguredSources,
    targetedContributions: surfaceContext.targetedContributions,
    readEntryActivation: readRoutedEntryActivation,
    surface,
    rowsByKey,
    // The store can publish a window while its first source answers are still
    // pending. A listed row can already supply its connection, but an absent
    // row must not be permanently qualified through an unobserved connection
    // before that first pass answers. Consume the store's completion state;
    // an unreadable initial window still cannot answer absence either.
    windowSettled: coldDetailCanQualifyWithoutWindow
      || (window.snapshot.pending !== 'initial'
        && (state.kind === 'window' || state.kind === 'configureSources')),
    applyLensEdit,
  });

  const absentRoute = routedEntry !== null && surface.selection === null && entryOpenFailure?.routed === true
    && sameTriageEntryRefV1(entryOpenFailure.entryRef, routedEntry) ? entryOpenFailure : null;

  const { minListWidth, minDetailWidth } = useTriagePaneMinimumWidthsV1();

  /**
   * The way out of an unconfigured PRs & Issues, or nothing at all.
   *
   * The unconfigured screen named the remedy — "connect a source in Settings" —
   * and could not perform it, so a reader who had installed a source was told to
   * go and find its page themselves. Every source already ships that page; what
   * was missing was a way to NAME it, which the V1 descriptor now carries.
   *
   * Two independent facts gate the offer, and each one absent means the control
   * is simply not rendered rather than rendered dead: whether this mount can
   * navigate at all (`openSurface` is negotiated per mount, exactly as the route
   * owner reads `replacePageLocation`), and whether a given source named a page.
   */
  // The first run offers every source as its own tile (`./firstRun.tsx`); the ordinary chrome's
  // Manage sources keeps this compact control beside the sources already configured.
  const renderConfigureSourceOffers = (): React.ReactElement | null => {
    if (addSourceOffers.length === 0) return null;
    return (
      <TriageAddSourceControl
        offers={addSourceOffers}
        label={addSourceLabel}
        nameOne={(name) => text('plugins.triage.surface.noSources.configure', 'Configure {name}', { name })}
        open={addSourceOpen}
        onOpenChange={(open) => executeMountedOperation({ kind: 'setAddSourceOpen', open })}
        connecting={connectingSource}
        onConnect={configureSource}
      />
    );
  };

  const removeConfiguredSource = React.useCallback(async (
    sourceInstanceId: string,
  ): Promise<void> => {
    if (await configuredSources.remove(sourceInstanceId)) refresh();
  }, [configuredSources, refresh]);

  // Admission already says which sources cannot run here. Their recovery belongs to the list,
  // through the existing source panel and its admitted Remove action, including when no rows remain.
  const sourceManagementAction = window.snapshot.configuredSources.some(source => !source.available) ? (
    <Button titleKey="plugins.triage.surface.sources.manage" title="Manage sources" variant="secondary"
      onPress={() => executeMountedOperation({ kind: 'setSourceManagementOpen', open: true })} />
  ) : undefined;
  /*
    `core/SURFACE.md` §6.5. The compact Views control names the lens the reader
    is looking through; its naming draft and notices sit under the toolbar.
  */
  const views = useTriageViewsControl({
    views: storedViews,
    selectedViewId: surface.selectedViewId,
    status: readTriageSavedViewLensStatusV1({
      selected: selectedStoredView,
      lens: {
        query: surface.search.query,
        filters: surface.filters,
        order: surface.order,
        ...(surface.sort === undefined ? {} : { sort: surface.sort }),
        smartPolicy: surface.smartPolicy,
        view: collectionView,
      },
    }),
    // Only once a pass has answered: before one has, no source is
    // configured as far as this mount knows, and every view would be
    // reported as naming sources that are gone.
    namesUnavailableSources: (state.kind === 'window' || state.kind === 'configureSources')
      && (effectiveView?.unavailableSources.length ?? 0) > 0,
    busy: savedViews.busy || savedViews.revision === null,
    unavailableReason: savedViews.unavailableReason,
    unreadable: savedViews.saved?.kind === 'unreadable',
    notice: savedViews.notice,
    text,
    onSelectView: (viewId) => executeMountedOperation({ kind: 'selectSavedView', viewId }),
    onCreateView: createView,
    onRenameView: renameView,
    onUpdateView: updateView,
    onDeleteView: deleteView,
  });
  /**
   * The one filter (polish lab `filters:menu`): the facets as conditions, the saved views as the menu's last section,
   * what is on said once as tokens under the toolbar, each token removing or editing exactly its own facet values.
   */
  const changeTaskAudience = React.useCallback((audience: NonNullable<typeof taskAudience>) => {
    applyLensEdit({ kind: 'taskAudienceChanged', audience }, 'lens');
  }, [applyLensEdit]);
  const filter = useTriageFilterV1({
    facets,
    ...(taskAudience === undefined ? {} : { taskAudience, onTaskAudienceChange: changeTaskAudience }),
    onToggleFilterValue: toggleFilterValue,
    onClearFacet: clearFilterFacet,
    onClearFilters: clearFilters,
    views: views.menu,
    doneLabel: readTriageFilterDoneLabelV1({ text, resultCount: rowCount, windowState: state }),
  });

  /**
   * One notice for one cause. Pins and saved views are both Account state, so
   * an Account this mount cannot reach is said once — a calm status line, not
   * a card — naming everything it blocks, with one Retry that re-reads both.
   * Pins still on screen stay: they are the last thing the Account said.
   */
  const accountNoticeLabel = viewsUnreachable && pinsUnreachable
    ? text(
        'plugins.triage.surface.account.unreachable',
        'Happier cannot reach your account right now, so pins and saved views cannot be changed.',
      )
    : savedViews.unavailableReason ?? marks.unavailableReason;
  // Manage sources says the same cause with its own banner and Retry: one message while it is open. A whole outage
  // already names the saved views in the list's own place, and its one Retry re-reads the Account too.
  const outageSpeaksForAccount = state.kind === 'unavailable' && state.retryable;
  const accountNotice = accountNoticeLabel === null || (editingSources && sourcesUnreachable) || outageSpeaksForAccount ? null : (
    // A line under the toolbar stands on the page's text edge, as the title and the rows do (every `ContentInset` here).
    <ContentInset><Stack gap="small">
    <Status
      tone="warning"
      label={accountNoticeLabel}
      action={(
        <Button
          titleKey="plugins.triage.surface.actions.retry"
          title="Retry"
          variant="plain"
          size="small"
          onPress={() => executeMountedOperation({ kind: 'retryAccountData' })}
        />
      )}
    />
    {marks.readFailure === null ? null : <ActionFailureDetails code={marks.readFailure.code}
      requestId={readPluginErrorRequestIdV1(marks.readFailure)} detail={marks.readFailure.data.message} showReason={false} />}
    </Stack></ContentInset>
  );

  /**
   * The one calm toolbar row above the list (`core/SURFACE.md` §6): the lens
   * pickers lead — Views, one Filters trigger for the facets, Order — and the page's own controls trail: its freshness, Refresh, and an
   * overflow holding the rare administration actions. The page's name leads the row (`slots.title`), except where
   * the host's navigation already shows it (a phone's header).
   *
   * It is the same toolbar before the first pass has answered, so Refresh and
   * the lens are reachable from the very first frame.
   */
  // At rest the toolbar states the read's age, quietly and without a mark: "Up to date" stops being true the moment
  // the window ages, while "Updated 5 minutes ago" stays true and sits beside the Refresh that renews it.
  // Muted: healthy is quiet, so on a phone it folds under Refresh in ⋯ (lab `merged-list-phone` shows no age).
  const readAge = readAgeAtMs === undefined ? null : ('readAge' as const);
  const sourceFailure = listWindow?.sourceMachineUnavailable || listWindow?.failure == null
    ? null : readTriageListFailureLine(listWindow.failure, text, surfaceContext.locale);
  const freshness = state.kind !== 'window' ? null
    : hostMachineUnready ? (rowCount === 0 ? null : readAge)
    : state.sourceMachineUnavailable
    ? rowCount === 0 ? null
      : { tone: 'warning' as const, pulsing: false, indicator: true,
        label: text('plugins.triage.surface.lastKnown', 'Showing the last known list') }
    : state.refreshing
    ? { tone: 'neutral' as const, pulsing: true, indicator: true, label: text('plugins.triage.surface.refreshing', 'Refreshing') }
    : state.showReadWarning
      // "The last known list" is a claim about rows on screen. With none, the body's failure state is the
      // whole answer, and this line would be false and a second voice for one cause.
      // Over rows, a failed connection's notice already says whose list stopped and why; the line keeps only the
      // read's age, which the notice does not say.
      ? rowCount === 0 ? null : state.failure != null ? readAge
        : { tone: 'warning' as const, pulsing: false, indicator: true, label: text('plugins.triage.surface.lastKnown', 'Showing the last known list') }
      : readAge;
  const viewLabel = text('plugins.triage.surface.view.label', 'View');
  const activeFilterCount = readTriageRefineCountV1(facets) + Number(taskAudience !== undefined && taskAudience !== 'mine');
  /**
   * The page's one header (lab `cbar`), composed by the shared Collection toolbar for the width it is drawn at: the
   * page's name, the search (its filter funnel at its end), the view and Order lead; freshness, Refresh, More and List |
   * Board trail; what is filtered stands on the token line under it. On a phone order, freshness and Refresh fold
   * behind ⋯ and the funnel opens the filters as the sheet. Inside the
   * Collection it receives the Collection's own pieces (`CollectionHeaderSlots`); placing `pageActions` there is what
   * retires the host's separate machine band. Outside a Collection (the page could not be read) it is the same toolbar
   * without them.
   */
  // The destination's two views (owner ruling Q1) as one segmented choice. Where the toolbar draws the page's name it
  // stands in that place, so the selected view is the page's name; where host chrome already shows the name (a
  // phone) it leads the lens, above whose tasks.
  const pageViewSwitch = (
    <Select
      label={text('plugins.triage.pageView', 'Page')}
      presentation="segmented"
      value={taskAudience === undefined ? 'prs' : 'tasks'}
      options={[
        { value: 'tasks', label: text('plugins.triage.tasks.title', 'Tasks') },
        { value: 'prs', label: TRIAGE_DISPLAY_NAME },
      ]}
      // Switching views is a lens change and needs no Action round trip (nor a Machine to run one). The page's own
      // press applies it optimistically; the agent's command settles the same lens through the mounted operation.
      onChange={(value) => {
        const operation = value === 'tasks' && taskAudience === undefined ? pageViewOperations.tasks
          : value === 'prs' && taskAudience !== undefined ? pageViewOperations.prs : null;
        if (operation === null) return;
        // The old Tasks page leaves for the PRs & Issues page through the mounted operation.
        if (props.tasksPage && operation.filters.tasks === undefined) {
          void runMountedOperation(operation, new AbortController().signal);
          return;
        }
        // The page's own switch is a reader lens edit like any other: it shows the chosen view at once and the
        // route follows, so a quick second choice is never pressed on a view that has not rendered yet (QB-82).
        applyLensEdit({ kind: 'savedViewApplied', viewId: surface.selectedViewId, query: operation.query,
          filters: operation.filters, order: operation.order, ...(operation.sort === undefined ? {} : { sort: operation.sort }),
          smartPolicy: surface.smartPolicy }, 'lens');
      }}
    />
  );
  const startNewTask = () => {
    if (creatingTask) return;
    const staged = localTaskDraft ?? stageTriageTaskDraft(sharedScope, {});
    if (staged === null) return;
    setLocalTaskDraft(staged);
    setCreatingTask(true);
  };
  const renderListToolbar = (slots?: CollectionHeaderSlots, orderedByTable = false) => {
    // A first run with nothing listed (lab `merged-connect`): filters, an order and List | Board could change nothing,
    // so the toolbar keeps only the page switch, the saved views and More.
    const tasksFirstRun = empty?.kind === 'taskFirstRun';
    return (
    <TriageReadAgeToolbar
      readAgeAtMs={readAgeAtMs}
      active={surfaceActivity.active}
      locale={surfaceContext.locale}
      text={text}
      {...(slots === undefined ? {} : { slots })}
      sectionSwitch={pageViewSwitch}
      sectionAttention={sourceAttention}
      testID="triage-toolbar"
      statusPlacement="footer"
      {...(tasksFirstRun ? {} : { primary: { label: text('plugins.triage.tasks.new', 'New task'),
        onPress: startNewTask } })}
      {...(nothingToArrange ? {} : { refine: {
        label: text('plugins.triage.surface.filters', 'Filters'),
        activeCount: activeFilterCount,
        conditions: filter,
        ...(orderedByTable ? {} : { foldedChoices: readTriageOrderChoicesV1({
          order: surface.order,
          sort: surface.sort, sortFields, onChangeSort: changeSort, ownOrder: inOwnOrder && surface.sort === undefined,
          smartPolicy: surface.smartPolicy,
          text,
          onChangeOrder: changeOrder,
          onChangeSmartPolicy: changeSmartPolicy,
        }) }),
      } })}
      accessory={organizing ? (
        <Button
          titleKey="plugins.triage.sessionLinks.done"
          title="Done"
          variant="plain"
          onPress={() => executeMountedOperation({ kind: 'setOrganizing', organizing: false })}
        />
      ) : (
        // While rows are selected, which action a bulk press applies is one compact menu beside "Done";
        // the destinations stay in the floating bar, so the list keeps its space.
        <TriageBulkActionPicker
          actions={configuredActions.actions}
          selectedWorkflowSubjects={selectedBulkWorkflowSubjects}
          selectedActionId={bulkActionId}
          disabled={isTriageBulkSessionsPhaseRunningV1(bulkSessions.phase)}
          onChange={(actionId) => executeMountedOperation({ kind: 'selectBulkAction', actionId })}
        />
      )}
      // Freshness is said, never implied by silence, but quietly while the list is current, so the one thing that
      // stands out is a list that is not. Stale is the only warning-toned state.
      freshness={freshness}
      refresh={{
        label: text('plugins.triage.surface.refresh', 'Refresh'),
        busy: refreshState.kind === 'running',
        disabled: refreshState.kind === 'blocked',
        onPress: requestRefresh,
      }}
      more={{
        label: viewLabel,
        items: [
          ...(!organizing || taskOrderSorted ? [{
            id: 'organize-list',
            label: text('plugins.triage.surface.organizeList', 'Organize list'),
            ...(taskOrderSorted ? {
              disabled: true,
              subtitle: text('plugins.triage.tasks.order.sorted', 'Choose Newest, Oldest or Smart to arrange your tasks by hand.'),
            } : {}),
          }] : []),
          { id: 'configure-actions', label: text('plugins.triage.surface.actions.configure', 'Configure actions') },
          { id: 'manage-sources', label: text('plugins.triage.surface.sources.manage', 'Manage sources') },
          ...(hostApi.openAssignmentStart === undefined ? [] : [{
            id: 'start-by-itself', label: text('plugins.triage.surface.actions.startByItself', 'Start by itself…'),
            subtitle: text('plugins.triage.surface.actions.startByItselfWhen', 'When an issue is given to you'),
          }]),
        ],
        onSelect: (id) => {
          if (id === 'organize-list') executeMountedOperation({ kind: 'setOrganizing', organizing: true });
          else if (id === 'configure-actions') editAction();
          else if (id === 'manage-sources') executeMountedOperation({ kind: 'setSourceManagementOpen', open: true });
          else if (id === 'start-by-itself') void hostApi.openAssignmentStart?.().catch(() => {});
        },
      }}
      {...(nothingToArrange ? {} : { views: {
        label: viewLabel,
        value: collectionView,
        options: [
          { value: 'list', label: text('plugins.triage.surface.view.list', 'List'), icon: 'list' },
          { value: 'board', label: text('plugins.triage.surface.view.board', 'Board'), icon: 'board' },
        ],
        onChange: (value) => {
          if (value === 'list' || value === 'board') chooseCollectionView(value);
        },
      } })}
    />
    );
  };

  /**
   * The assembled window, when there is one. The chrome below serves both it
   * and §6.2's reachability state 5, where the reader's pins are the only rows
   * and there is no window to make a freshness claim about.
   */
  const empty = readTriageListEmptyState(state, rowCount, { narrowing, readKinds: source => readSourceDescriptor(source)?.kinds, text, locale: surfaceContext.locale });
  // Pins stay listed under a narrowing (applying the filter to them is a separate product call, left as is), so a
  // narrowing that removed every other row says so below them instead of ending in a blank canvas.
  const pinnedCount = items.reduce((count, item) => item.group === 'pinned' ? count + 1 : count, 0);
  // The Ready lens's set-aside Tasks, in the window's own census (R3 ready:A); "Show them" lifts the Ready filter.
  const readyHiddenFooter = window.snapshot.window?.notReadyReasonCounts === undefined ? null : (
    <TriageReadyHiddenFooter counts={window.snapshot.window.notReadyReasonCounts} onShow={() => clearFilterFacet('ready')} />
  );
  const emptyBelowPins = collectionView !== 'list' ? null
    : readTriageListEmptyBelowPinsV1(state, { pinned: pinnedCount, unpinned: rowCount - pinnedCount }, { narrowing, text, locale: surfaceContext.locale });
  const emptyAnswer = empty ?? emptyBelowPins;
  // A first run with nothing listed (labs `merged-connect`, `tasks-firstrun`) is the page's whole answer: filters, an
  // order (the toolbar's and the table's named order) and List | Board could change nothing, so none is drawn.
  const nothingToArrange = (state.kind === 'configureSources' && rowCount === 0) || empty?.kind === 'taskFirstRun';
  // The empty state owns clearing the lens. The Collection owns the window continuation.
  const emptyNextButtons: React.ReactElement[] = [];
  for (const step of emptyAnswer?.next ?? []) {
    const variant = emptyNextButtons.length === 0 ? 'secondary' : 'plain';
    switch (step) {
      case 'clearSearch':
        emptyNextButtons.push(
          <Button key={step} titleKey="plugins.triage.surface.search.clear" title="Clear search" variant={variant} onPress={() => changeSearch('')} />,
        );
        break;
      case 'clearFilters':
        emptyNextButtons.push(
          <Button key={step} titleKey="plugins.triage.surface.filters.clear" title="Clear filters" variant={variant} onPress={clearFilters} />,
        );
        break;
    }
  }
  const [primaryNext, ...quietNext] = emptyNextButtons;
  const emptyNextControls = {
    ...(primaryNext === undefined ? {} : { action: primaryNext }),
    ...(quietNext.length === 0 ? {} : { secondaryAction: <>{quietNext}</> }),
  };

  /**
   * The ONE detail composition, whichever region ends up holding it.
   *
   * One detail, whichever container holds it: the host's app details pane
   * beside the page, the pushed detail filling the region, or (in no pane host)
   * the in-page split. Building it once here is what keeps that true — a second
   * copy for any container would be two answers to "what does an open entry look
   * like", and they would diverge the first time either changed. The Collection
   * tells it when the host already supplies the identity band and Close.
   */
  const heldDetailRow = selectedRow ?? lastKnown?.row ?? null;
  const detailRow = movedWithinTasks && heldDetailRow !== null && !sameTriageEntryRefV1(heldDetailRow.entryRef, routedEntry)
    ? null : heldDetailRow;
  const readingTaskGraph = useTriageJob({
    entryRef: detailRow === null && openInternalTask && absentRoute === null
      && (!readFailed || selectedReadFailure?.code === INTERNAL_TASK_DATA_UNAVAILABLE_V1.code
        || selectedReadFailure?.code === 'task_storage_unavailable') ? openEntry : null,
    inventory: taskInventory,
    presented: false,
  });
  const taskWhileReading = readingTaskGraph.task;
  const detailRowKey = detailRow === null ? null : triageEntryRowKey(detailRow.entryRef);
  const listedAgent = detailRowKey === null ? undefined : sessionActivity.agentStates.get(detailRowKey)?.[0]?.agent;
  // Keep view demand attached to the shell so the same window and activity survive
  // toolbar moves and pushed detail open/close transitions. On a cold direct detail
  // route, defer parent list acquisition while the detail entry is still loading
  // (`detailRow === null`) so the exact read runs uncontested; once the detail
  // settles, populate a visible desktop `beside` side list immediately (`listVisible`)
  // while keeping narrow `pushed` routes demand-silent until dismissal.
  const coldDetailWaitingForEntry = coldDetailCanQualifyWithoutWindow
    && detailRow === null
    && !readFailed
    && absentRoute === null;
  const listViewDemandActive = surfaceActivity.active
    && (!coldDetailCanQualifyWithoutWindow || (listVisible && !coldDetailWaitingForEntry));
  useTriageListWindowViewDemand(
    listViewDemandActive,
    window.refresh,
    window.readiness,
    window.readOwner,
  );
  // Reconcile pushed source rows and the initial Account read when a retained
  // window returns after its observation was unregistered. Each Account state asks once: an answer that
  // fails or still differs must not ask again by itself.
  const reconciledSources = React.useRef<typeof configuredSources.sources | null>(null);
  React.useEffect(() => {
    if (!surfaceActivity.active) reconciledSources.current = null;
    if (!surfaceActivity.active
      || !configuredSources.loaded
      || configuredSources.unavailableReason !== null
      || window.snapshot.window === undefined
      || !window.snapshot.configuredSourcesReady
      || window.snapshot.pending !== 'idle') {
      return;
    }
    const durableEntries = configuredSources.sources.map(source => ({
      sourceInstanceId: source.sourceInstanceId,
      configurationRowId: source.configurationRowId,
      ...(source.configurationRevision === undefined ? {} : { configurationRevision: source.configurationRevision }),
      source: source.configured.instance.source,
      ...(source.removable === undefined ? {} : { removable: source.removable }),
    }));
    if (hasConfiguredSourceRosterChanged(
      window.snapshot.configuredSources,
      durableEntries,
      { taskScoped: taskAudience !== undefined },
    ) && reconciledSources.current !== configuredSources.sources) {
      reconciledSources.current = configuredSources.sources;
      void window.refresh('view');
    }
  }, [
    surfaceActivity.active,
    configuredSources.loaded,
    configuredSources.sources,
    configuredSources.unavailableReason,
    taskAudience,
    window.refresh,
    window.snapshot.configuredSources,
    window.snapshot.configuredSourcesReady,
    window.snapshot.pending,
    window.snapshot.window,
  ]);
  const routedIdentity = openEntry === null || detailRow !== null ? null
    : readTriageDetailRouteIdentityV1(openEntry, readSourceDescriptor(openEntry.source), text);
  const routeDetailHeader = React.useCallback((entryRef: TriageEntryRefV1, hidePin = false) => {
    const pin = hidePin ? undefined : pinsByEntry.get(triageEntryRowKey(entryRef))?.displayAtMark;
    const { kind, sourceLabel, title } = routedIdentity
      ?? readTriageDetailRouteIdentityV1(entryRef, readSourceDescriptor(entryRef.source), text);
    return {
      title: taskWhileReading?.title ?? (pin?.title === entryRef.entryId ? title : pin?.title ?? title),
      subtitle: sourceLabel ?? text('plugins.triage.surface.detail.source', 'Source'),
      subtitleLeading: <TriageSourceMark source={entryRef.source} />,
      leading: taskWhileReading === null
        ? <Icon name={readTriageEntryGlyphV1(null, kind?.workflowSubject ?? null, kind?.glyph ?? null)} />
        : <TaskStatusGlyph category={triageJobTaskStatus(taskWhileReading)}
          accessibilityLabel={presentTriageStatusWordV1(internalTaskStateV1(taskWhileReading.state).nativeLabel, text)} />,
    };
  }, [pinsByEntry, readSourceDescriptor, routedIdentity, taskWhileReading, text]);
  const routedRosterFailure = routedEntry !== null && surface.selection === null && !configuredSourcesReady
    && window.snapshot.pending === 'idle' ? window.snapshot.error : undefined;
  const manageSourcesFromDetail = React.useCallback(() => {
    dismissDetail();
    executeMountedOperation({ kind: 'setSourceManagementOpen', open: true });
  }, [dismissDetail, executeMountedOperation]);
  const detailTabValue = detailTab?.key === selectedKey ? detailTab.tab : 'overview';
  const detailTabSelection = React.useMemo(
    () => ({ value: detailTabValue, onChange: chooseDetailTab, onAvailableTabsChange: reportDetailTabs }),
    [chooseDetailTab, detailTabValue, reportDetailTabs],
  );
  const detailSessionValue = detailTab?.key === selectedKey ? detailTab.sessionId ?? null : null;
  const detailSessionSelection = React.useMemo(
    () => ({ value: detailSessionValue, onChange: chooseLinkedSession, onAvailableSessionsChange: reportDetailSessions, onLoadMore: loadMoreLinkedSessions }),
    [chooseLinkedSession, detailSessionValue, loadMoreLinkedSessions, reportDetailSessions],
  );
  // Where the open Task came from; its detail reads it, and the header over the detail says it.
  const [detailOrigin, setDetailOrigin] = React.useState<Readonly<{ key: string; origin: TriageTaskOriginsV1 }> | null>(null);
  const reportDetailOrigin = React.useCallback((origin: TriageTaskOriginsV1 | null) => {
    setDetailOrigin(origin === null || selectedKey === null ? null : { key: selectedKey, origin });
  }, [selectedKey]);
  const detailPinAction = React.useMemo(
    () => detailRow === null ? null : {
      row: projectTriageWindowRow(detailRow, pinsByEntry, { text }),
      handlers: pinHandlers,
    },
    [detailRow, pinHandlers, pinsByEntry, text],
  );
  const entryPublication = React.useMemo(() => ({
    store: window.readOwner,
    readItem: listPublication.getItem,
    projectPin: (row: TriageListRowV1) => projectTriageWindowRow(row, pinsByEntry, { text }),
  }), [window.readOwner, listPublication, pinsByEntry, text]);
  const jobBylines = React.useMemo(() => createTriageRowBylinePublication(
    entryPublication.store, effectiveConfiguredSources, entryPublication.projectPin,
  ), [effectiveConfiguredSources, entryPublication]);
  const trackerDescriptor = openEntry === null ? null : readSourceDescriptor(openEntry.source);
  const noTrackerConnection = absentRoute !== null
    && (absentRoute.failure === undefined || isTriageTrackerAccessRefusedV1(absentRoute.failure));
  const trackerReadRefused = accessRefusal !== undefined && !openInternalTask;
  const issueWithoutTracker = openEntry !== null && (trackerReadRefused || noTrackerConnection)
    && isOutsideTaskSubjectV1(workflowSubjectOf(openEntry));
  const trackerSetupOffer = noTrackerConnection && openEntry !== null ? configureOffers.find(offer =>
    offer.destination.pluginId === openEntry.source.pluginId && offer.destination.localId === trackerDescriptor?.settingsPageId) : undefined;
  const trackerSetup = trackerSetupOffer === undefined ? null : <Button
    title={text('plugins.triage.surface.noSources.configure', 'Configure {name}', { name: trackerSetupOffer.displayName })}
    variant="secondary" busy={connectingSource !== null} onPress={() => configureSource(trackerSetupOffer)} />;
  const missingRouteNotice = absentRoute === null ? null : <>
    <Status
      tone="warning"
      label={text('plugins.triage.surface.entryNotLoaded.heading', 'These details are not loaded')}
      value={text('plugins.triage.surface.entryNotLoaded.description', 'This page has not loaded details for this entry.')}
      action={<Button titleKey="plugins.triage.surface.absentRoute.retry" title="Check again" variant="plain" size="small"
        busy={refreshState.kind === 'running'} disabled={refreshState.kind === 'blocked'} onPress={requestRefresh} />}
    />
    {absentRoute.failure === undefined ? null : <ActionFailureDetails code={absentRoute.failure.code}
      detail={absentRoute.failure.detail} requestId={absentRoute.failure.requestId} showReason={false} />}
  </>;
  const trackerRecovery = (brief?: true) => noTrackerConnection ? trackerSetup : <TriageDetailReadFailure failure={selectedReadFailure} sourceFailure={exactReadFailure?.sourceFailure}
    retry={completePostMutation} manageSources={manageSourcesFromDetail} {...(brief === undefined ? {} : { brief })} />;
  const detailContent = (headerHosted: boolean, pushed: boolean): React.ReactNode => openEntry === null ? null : (
    issueWithoutTracker ? <TriageIssueWorkWithoutTracker entryRef={openEntry} narrow={pushed} onClose={dismissDetail}
      recovery={trackerRecovery(true)}
      fallback={<Stack gap="small">
        {headerHosted ? null : <TriageInlineDetailIdentity identity={routeDetailHeader(openEntry, true)}
          controls={<IconButton icon={<Icon name="close" tone="secondary" />}
            accessibilityLabel={text('plugins.triage.surface.close', 'Close')} onPress={dismissDetail} />} />}
        {noTrackerConnection ? missingRouteNotice : null}
        {trackerRecovery()}
      </Stack>} />
    : detailRow !== null && !trackerReadRefused ? (
      <TriagePublishedDetail
        publication={entryPublication}
        takeCreatedTaskStart={takeCreatedTaskStart}
        {...(props.launch?.returnedTask === undefined || hasPendingLaunch || selectedKey !== triageEntryRowKey(props.launch.entryRef)
          || surface.selection?.sourceInstanceId !== props.launch.sourceInstance.sourceInstanceId ? {} : {
          returnedTask: props.launch.returnedTask, takeReturnedReview,
        })}
        exactRead={exactRead}
        listedAgent={listedAgent}
        taskInventory={taskInventory}
        manageSources={manageSourcesFromDetail}
        sourceBinding={selectedSourceSummary ?? undefined}
        admittedInstance={selectedConfiguredInstance}
        exactReadFailure={exactReadFailure}
        sourcePanelActions={sourcePanel.actions}
        onFixPullRequestsRetryChange={reportDetailFixRetry}
        onRetryFixPullRequests={retryDetailFixPullRequests}
        tabSelection={detailTabSelection}
        sessionSelection={detailSessionSelection}
        headerHosted={headerHosted}
        onOriginChange={reportDetailOrigin}
        pushed={pushed}
        row={detailRow}
        trackerDestination={isInternalTaskReferenceV1(detailRow.entryRef)
          && props.savedPlanTrackerCopy?.jobTaskId === detailRow.entryRef.entryId ? props.savedPlanTrackerCopy.destination : undefined}
        lastKnown={selectedRow === null}
        completePostMutation={completePostMutation}
        onTaskGraphChanged={refresh}
        ownDelete={props.ownDelete}
        refreshGeneration={detailRefreshGeneration}
        lanes={listWindow?.window.lanes ?? []}
        rows={windowRows}
        // The rows are still being read: pickers drawn from them say so instead of offering nothing (delta check 35).
        rowsLoading={window.snapshot.pending !== 'idle'}
        connectionLabel={selectedConnectionLabel}
        availabilityFailure={selectedSourceSummary?.availabilityFailure}
        // The ONE aggregate action target (`ui/state/actionTarget.ts`), resolved
        // where the reducer state lives and passed down. The detail region holds
        // the source descriptor a control set needs but no `sectionId`, so
        // resolving it there would be a second target reader for one concept.
        target={actionTarget}
        actions={configuredActions}
        onEditAction={editAction}
        originComposer={detailLaunch?.originComposer ?? null}
        fixIssue={detailLaunch?.fixIssue}
        pin={detailPinAction!}
        onClose={dismissDetail}
      />
    ) : taskWhileReading !== null ? (
      <Stack gap="small">
        {headerHosted ? null : <TriageInlineDetailIdentity identity={routeDetailHeader(openEntry)}
          controls={<IconButton icon={<Icon name="close" tone="secondary" />}
            accessibilityLabel={text('plugins.triage.surface.close', 'Close')} onPress={dismissDetail} />} />}
        {surface.selection === null || !sameTriageEntryRefV1(surface.selection.entryRef, openEntry) ? null
          : <TriageTaskJobReading entryRef={openEntry} sourceInstanceId={surface.selection.sourceInstanceId}
            read={readingTaskGraph} narrow={pushed} />}
        {readFailed ? <TriageDetailReadFailure failure={selectedReadFailure} sourceFailure={exactReadFailure?.sourceFailure}
          retry={completePostMutation} manageSources={manageSourcesFromDetail} />
          : <LoadingState title={readTriageDetailReadingLineV1(text, routedIdentity?.kind?.displayName ?? null, routedIdentity?.sourceLabel ?? null, surfaceContext.locale)} />}
      </Stack>
    ) : headerHosted && absentRoute === null && !readFailed && routedRosterFailure === undefined && routedIdentity?.kind !== undefined ? (
      // A deep link the list has not listed yet keeps the listed detail's geometry from its route (F10).
      <TriageDetailRouteReading
        workflowSubject={routedIdentity.kind.workflowSubject ?? null}
        entryTabs={routedIdentity.kind.detailTabs}
        tabSelection={detailTabSelection}
        reading={readTriageDetailReadingLineV1(text, routedIdentity.kind.displayName, routedIdentity.sourceLabel, surfaceContext.locale)}
        pushed={pushed}
      />
    ) : (
      <Stack gap="small">
        {headerHosted ? null : <TriageInlineDetailIdentity identity={routeDetailHeader(openEntry, trackerReadRefused)}
          controls={<IconButton icon={<Icon name="close" tone="secondary" />}
            accessibilityLabel={text('plugins.triage.surface.close', 'Close')} onPress={dismissDetail} />} />}
        {absentRoute !== null ? missingRouteNotice : readFailed ? <TriageDetailReadFailure failure={selectedReadFailure} sourceFailure={exactReadFailure?.sourceFailure}
          retry={completePostMutation} manageSources={manageSourcesFromDetail} />
          : routedRosterFailure !== undefined ? <TriageDetailReadFailure rosterFailure={routedRosterFailure} retry={requestRefresh} />
          : <LoadingState title={readTriageDetailReadingLineV1(text, routedIdentity?.kind?.displayName ?? null, routedIdentity?.sourceLabel ?? null, surfaceContext.locale)} />}
      </Stack>
    )
  );

  /**
   * The one detail composition, in whichever container the Collection holds it. PRs & Issues leads an issue's detail
   * with the work (lab merged-detail-issue); Tasks with its Status (lab t1). The placement travels with the detail,
   * because the host's details pane draws it outside this page's tree.
   */
  const renderDetail = (key: string, context: CollectionDetailRenderContext): React.ReactNode => (
    <TriageTaskControlsPlacementContext.Provider value={taskAudience === undefined ? 'story' : 'header'}>
      <TriageTaskDraftCrumbSlotContext.Provider value={draftCrumbSlot}>
        <TriageRowBylinePublication.Provider value={jobBylines}>
          {renderDetailContent(key, context)}
        </TriageRowBylinePublication.Provider>
      </TriageTaskDraftCrumbSlotContext.Provider>
    </TriageTaskControlsPlacementContext.Provider>
  );
  const renderDetailContent = (key: string, { headerHosted, pushed }: CollectionDetailRenderContext): React.ReactNode => key === TRIAGE_TASK_DRAFT_KEY_V1
    ? <TriageCreateTaskFields key={props.createDraftId ?? localTaskDraft?.input.draftId ?? 'task-draft'} pushed={pushed}
      draftId={props.createDraftId ?? localTaskDraft?.input.draftId} sources={configuredSources.sources}
      sourcesLoaded={configuredSources.loaded} sourcesUnavailableReason={configuredSources.unavailableReason}
      sourceSnapshot={window.snapshot}
      suggestionRows={listWindow?.window.rows}
      {...(props.createDraft === undefined ? {} : { draft: props.createDraft })}
      onApplied={refresh} onClose={discardTaskDraft}
      onCreated={(created) => {
        const discardStart = stageTriageCreatedTaskStart(sharedScope, created);
        if (props.onCreateDraftCreated) {
          void props.onCreateDraftCreated(created).then(outcome => {
            if (outcome.kind === 'opened') discardTaskDraft();
            else {
              discardStart?.();
              if (outcome.kind === 'refused') setRouteWriteFailure('rejected');
            }
          });
          return;
        }
        discardTaskDraft();
        const opened = requestLensEdit({ kind: 'rowActivated', sectionId: null, entryRef: created.entryRef,
          sourceInstanceId: created.sourceInstanceId }, 'selection', discardStart === undefined);
        if (opened === null) discardStart?.();
        else void opened.then(outcome => { if (outcome === null) discardStart?.(); });
      }} />
    : detailContent(headerHosted, pushed);
  const selectedHeader = detailRow === null ? null : selectedRow === null ? lastKnownHeader : projectTriageDetailHeaderV1({
    row: selectedRow,
    lanes: listWindow?.window.lanes ?? [],
    connectionLabel: selectedConnectionLabel,
    sourceDescriptor: readSourceDescriptor(selectedRow.entryRef.source),
    linkedSessions: [],
    linkedSessionsHasMore: false,
    taskList: taskInventory.list,
    text,
  });
  const detailHeader = React.useCallback((key: string) => {
    if (key === TRIAGE_TASK_DRAFT_KEY_V1) return { title: text('plugins.triage.tasks.new', 'New task'),
      leading: <TriageTaskDraftCrumb slot={draftCrumbSlot} />, titlePresentation: 'crumb' as const };
    if (openEntry !== null && (issueWithoutTracker || trackerReadRefused)) return routeDetailHeader(openEntry, true);
    if (selectedHeader === null) return openEntry === null
      ? { title: text('plugins.triage.surface.entryNotLoaded.heading', 'These details are not loaded') }
      : routeDetailHeader(openEntry);
    const pinRow = selectedRow === null ? lastKnownPinRow : projectTriageWindowRow(selectedRow, pinsByEntry, { text });
    return renderTriageDetailHeaderV1({ header: selectedHeader, host: hostApi, text, locale: surfaceContext.locale, nowMs: Date.now(),
      origin: detailOrigin?.key === key ? detailOrigin.origin : null,
      ...(pinRow === null ? {} : { pin: { row: pinRow, handlers: pinHandlers } }) });
  }, [detailOrigin, draftCrumbSlot, hostApi, issueWithoutTracker, lastKnownPinRow, openEntry, pinHandlers, pinsByEntry, routeDetailHeader, selectedHeader, selectedRow, surfaceContext.locale, text, trackerReadRefused]);
  const readPublishedHeader = React.useCallback((key: string, row: TriageListRowV1 | null) => {
    if (issueWithoutTracker || trackerReadRefused || row === null || key === TRIAGE_TASK_DRAFT_KEY_V1) return detailHeader(key);
    const selected = selectedWindowRow?.selected;
    const detail = selected?.kind === 'selected' && selected.reason === 'override' ? { ...row, selected } : row;
    const header = projectTriageDetailHeaderV1({ row: detail,
      lanes: window.readOwner?.getSnapshot().window?.lanes ?? listWindow?.window.lanes ?? [],
      connectionLabel: selectedConnectionLabel,
      sourceDescriptor: readSourceDescriptor(detail.entryRef.source),
      linkedSessions: [], linkedSessionsHasMore: false, taskList: taskInventory.list, text,
    });
    return renderTriageDetailHeaderV1({ header, host: hostApi, text, locale: surfaceContext.locale, nowMs: Date.now(),
      origin: detailOrigin?.key === key ? detailOrigin.origin : null,
      pin: { row: projectTriageWindowRow(detail, pinsByEntry, { text }), handlers: pinHandlers } });
  }, [detailHeader, detailOrigin, hostApi, issueWithoutTracker, listWindow?.window.lanes, pinHandlers, pinsByEntry, readSourceDescriptor, selectedConnectionLabel, selectedWindowRow?.selected, surfaceContext.locale, taskInventory.list, text, trackerReadRefused, window.readOwner]);
  /** The window-honesty line (COLLECTION.md §2): how many rows are loaded and which connections have more. */
  const windowStatement = readTriageWindowStatementV1({
    loadedCount: rowCount,
    window: listWindow?.body ?? null,
    configuredSources: window.snapshot.configuredSources,
    readSourceName: (source) => readSourceDescriptor(source)?.displayName,
    entries: planTriageListContinuationV1({ section: 'entries', state: windowLoadMore, text, suppressAvailable: suppressFoldContinuation }),
    noVisibleEntries: suppressFoldContinuation,
    pins: marks.more || pinsLoadMore?.kind === 'failed' || pinsLoadMore?.kind === 'unresumable'
      ? planTriageListContinuationV1({ section: 'pins', state: pinsLoadMore, text })
      : null,
    readingSources: state.kind === 'initial' || listWindow?.readingSources === true,
    text,
  });

  const outsideSourcesAttention = listWindow?.outsideSourcesAttention ?? null;
  const coldSourceReadFailure = rowCount === 0 && (state.kind === 'sourcesUnreachable' || state.kind === 'readFailed');
  let listReadFailure: React.ReactNode = null;
  if (state.kind === 'sourcesUnreachable' || state.kind === 'readFailed') {
    const { title, description } = readTriageListReadFailureNotice(state, text);
    listReadFailure = (
      <ContentInset><Stack gap="xsmall" align="flex-start">
        <Status tone="warning" label={title} value={description}
          action={state.retryable ? (
            <TriageFailureLineAction label={retryLabel}
              busy={refreshState.kind === 'running'} disabled={refreshState.kind === 'blocked'} onPress={requestRefresh} />
          ) : <TriageFailureLineAction label={text('plugins.triage.surface.sources.manage', 'Manage sources')}
            onPress={() => executeMountedOperation({ kind: 'setSourceManagementOpen', open: true })} />}
        />
        <PullRequestFailureDetails
          codes={[window.snapshot.error?.code, ...(window.snapshot.error?.diagnostics ?? [])]}
          requestId={window.snapshot.error?.requestId}
        />
      </Stack></ContentInset>
    );
  }
  // The view-health projection partitions the sources. A single toolbar control covers both partitions.
  const attentionCount = selectedFailureCount + (outsideSourcesAttention?.count ?? 0);
  const sourceAttention = editingSources || attentionCount === 0 ? undefined : readTriageSourceAttention({
    count: attentionCount,
    onReview: () => executeMountedOperation({ kind: 'setSourceManagementOpen', open: true }),
    text, locale: surfaceContext.locale,
  });
  const machineFailureStatus = editingSources || (hostMachineUnready && rowCount > 0) || listWindow?.sourceMachineUnavailable !== true
    ? null
    : <TriageMachineUnreachableReadAgeStatus label={readTriageMachineUnreachableNoticeV1(text).title}
      readAgeAtMs={readAgeAtMs} active={surfaceActivity.active} locale={surfaceContext.locale} text={text} />;
  // With no results, name the read failure in the list's own place and keep the way out of the reader's narrowing.
  const renderEmptySourceFailure = (failure: { title: string; description: string }) => {
    const canRetry = !editingSources && sourceFailure?.recovery === 'retry' && refreshState.kind === 'available';
    const line = <Status tone="warning" label={failure.title} value={failure.description}
      action={canRetry ? <TriageFailureLineAction label={retryLabel} onPress={requestRefresh} /> : undefined} />;
    return <ContentInset>{primaryNext === undefined ? line
      : <Stack gap="small" align="flex-start">{line}{primaryNext}</Stack>}</ContentInset>;
  };

  const collectionSort = React.useMemo(() => nothingToArrange ? undefined : {
    // No column carries the arrow while the rows stand as the person arranged them.
    key: inOwnOrder && surface.sort === undefined ? 'own' : readTriageOrderSelectionV1(surface.order, surface.sort),
    direction: surface.sort === undefined ? (surface.order === 'oldest' ? 'ascending' as const : 'descending' as const)
      : surface.sort.direction === 'asc' ? 'ascending' as const : 'descending' as const,
    orders: orderOptions,
    orderColumns,
    onChange: changeCollectionOrder,
  }, [changeCollectionOrder, inOwnOrder, nothingToArrange, orderColumns, orderOptions, surface.order, surface.sort]);

  return (
    <Screen safeArea style={TRIAGE_FILL_STYLE_V1}>
      <Stack gap="small" style={TRIAGE_FILL_STYLE_V1}>
      {props.launchNotice}
      {entryOpenFailure === null || entryOpenFailure.routed ? null : <>
        <Banner tone="warning"
          title={text('plugins.triage.surface.detail.noConnection.title', 'No connection to open this through')}
          description={text('plugins.triage.surface.detail.noActiveConnection', 'No active connection is available for this entry’s source. Configure or reconnect a source, then open the entry again.')}
        />
        {entryOpenFailure.failure === undefined ? null : <ActionFailureDetails
          code={entryOpenFailure.failure.code} detail={entryOpenFailure.failure.detail}
          requestId={entryOpenFailure.failure.requestId} showReason={false} />}
      </>}
      {routeWriteFailure === null ? null : (
        <Banner
          tone="warning"
          title={text(
            'plugins.triage.surface.routeWriteFailed.title',
            'This page could not be updated',
          )}
          description={routeWriteFailure === 'unavailable'
            ? text(
                'plugins.triage.surface.routeWriteFailed.unavailable',
                'This screen cannot update its shareable location, so the last settled view was restored.',
              )
            : text(
                'plugins.triage.surface.routeWriteFailed.rejected',
                'Happier refused the location change, so the last settled view was restored. Try again.',
              )}
        />
      )}
      {props.draftPage === true ? <Stack gap="none" style={DRAFT_PAGE_STYLE}>
        <PageHeader title={text('plugins.triage.tasks.new', 'New task')} titlePresentation="crumb"
          leading={<TriageTaskDraftCrumb slot={draftCrumbSlot} />} />
        {renderDetail(TRIAGE_TASK_DRAFT_KEY_V1, { pushed: true, headerHosted: true })}
      </Stack> :
      <TriageEntryPublicationContext.Provider value={entryPublication}>
      <TriageHeaderPublicationContext.Provider value={readPublishedHeader}>
      <TriageListRowEnvironmentContext.Provider value={rowEnvironment}>
      <TriageListPreviewBadges demand={previewDemand} serverId={taskAudience === undefined ? surfaceContext.accountScope?.serverId ?? null : null}>
        <Collection<TriageListItemV1>
          resizeKey="triage"
          model={collection}
          anatomy={anatomy}
          accessibilityLabel={pageTitle}
          title={pageTitle}
          presentation={collectionView === 'board' ? 'board' : 'table'}
          // Tasks Ready sheet uses the canonical `wide` (944px) page frame (`HAPPIER_PAGE_METRICS.columnMaxWidthPx.wide`).
          {...(taskAudience !== undefined && surface.filters.ready === true && collectionView === 'list' ? { pageColumn: 'wide' as const } : {})}
          // The first run is a page to read, not a list to scan: it scrolls with the page, toolbar included, so the
          // lower sources and the steps stay reachable on a phone. A populated list keeps its one scroller.
          {...(state.kind === 'configureSources' || empty?.kind === 'taskFirstRun' ? { scroll: 'page' as const } : {})}
          {...(collectionSort === undefined ? {} : { sort: collectionSort })}
          detail="auto"
          renderDetail={renderDetail}
          detailHeader={detailHeader}
          useDetailHeader={useTriagePublishedDetailHeader}
          minListWidth={minListWidth}
          minDetailWidth={minDetailWidth}
          preferredListRatio={TRIAGE_SPLIT_LIST_RATIO_PREFERENCE_V1}
          minCardWidth={TRIAGE_BOARD_CARD_MIN_WIDTH_V1}
          useRowItem={useTriagePublishedListItem}
          useRowActions={useTriageListRowActions}
          // Every Ready row ends in its Take, so the table keeps that slot after its last title.
          {...(takeAction === undefined ? {} : { rowActionsAtRest: true })}
          // Done sits collapsed as its band ("Done 6 · This week"): the week's finished tasks, one press away.
          {...(taskAudience === undefined ? {} : {
            collapsedGroups,
            groupAction: (groupKey: string) => groupKey !== 'completed' ? null : {
              label: doneOpen ? text('plugins.triage.tasks.hideDone', 'Hide') : text('plugins.triage.tasks.showDone', 'Show'),
              onPress: () => executeMountedOperation({ kind: 'setGroupExpanded', group: 'completed', expanded: !doneOpen }),
            },
          })}
          testID={TRIAGE_SHELL_FILL_TEST_ID_V1}
          listTestID={TRIAGE_SHELL_LIST_REGION_TEST_ID_V1}
          detailTestID={TRIAGE_SHELL_DETAIL_REGION_TEST_ID_V1}
          windowStatement={windowStatement}
          // New task is also the page's `C` key, named in the key line (lab `tasks-list`: "C new task").
          {...(empty?.kind === 'taskFirstRun' ? {} : {
            create: { hint: text('plugins.triage.tasks.newTaskHint', 'new task'), onPress: startNewTask },
          })}
          // The first read has not answered: the list's own region holds its geometry in skeleton rows, and the
          // toolbar above it stays reachable, so the page does not swap a stand-in tree for the list.
          loading={state.kind === 'initial'}
          header={(slots) => (
            <Stack gap="small">
              {/* Collection mounts this header whenever the parent list is visible. */}
              <TriageListVisibility onChange={setListVisible} />
          <TriageOrderPlacement>{(orderedByTable) => renderListToolbar(slots, orderedByTable)}</TriageOrderPlacement>
              {/* A linked Session problem is a note under the toolbar: the page's name leads. A read in progress says
                  nothing here: each row's Agent cell already holds its place, so no line appears and goes and moves the list. */}
              {listedEntryRefs.length === 0 || (!sessionActivityUnavailable && !sessionActivity.unreachable) ? null : (
                <ContentInset><Status
                  tone={sessionActivityUnavailable ? 'warning' : 'muted'}
                  labelKey={sessionActivityUnavailable
                    ? 'plugins.triage.surface.sessionActivity.unavailable'
                    : 'plugins.triage.surface.sessionActivity.unreachable'}
                  label={sessionActivityUnavailable
                    ? 'Some linked Session activity could not be read.'
                    : 'Some linked Sessions are unavailable.'}
                  // The sentence wraps beside its Retry, as the account notice's does, never above it on a line of its own.
                  action={sessionActivityUnavailable ? (
                    <Button
                      titleKey="plugins.triage.surface.actions.retry"
                      title="Retry"
                      variant="plain"
                      size="small"
                      onPress={() => executeMountedOperation({ kind: 'retrySessionActivity' })}
                    />
                  ) : undefined}
                /></ContentInset>
              )}
          {views.details}
          {accountNotice}

          {state.kind !== 'configureSources' ? null : addSourceOffers.length > 0 ? (
            <TriageFirstRun offers={addSourceOffers} connecting={connectingSource} onConnect={configureSource} />
          ) : (
            <Stack gap="small">
              <EmptyState
                titleKey="plugins.triage.surface.noSources.title"
                title="No sources are configured"
                descriptionKey="plugins.triage.surface.noSources.description"
                description="Connect a source in Settings to see its pull requests, issues and error groups here."
              />
            </Stack>
          )}

          {/*
            One refusal notice for the one destination owner, said wherever the
            press was made. It sits here rather than inside the unconfigured block
            because that block disappears the moment a connection exists, while
            **Manage sources** keeps offering the same destinations — and a press
            that silently does nothing is the failure this notice exists to end.
          */}
          {configureRefused === null ? null : (
            <Banner
              tone="warning"
              title={text(
                'plugins.triage.surface.noSources.openFailed',
                '{name} settings could not be opened',
                { name: configureRefused },
              )}
            />
          )}

          {/*
            The wait, said before the press rather than after one that does
            nothing. It is a notice and not an error: nothing is broken, the next
            read is simply not due yet.
          */}
          {refreshState.kind !== 'blocked' ? null : (
            <Banner
              tone="secondary"
              {...readTriageRefreshPacingNotice(
                refreshState.reason,
                refreshState.nextEligibleAtMs,
                surfaceContext.locale,
                text,
              )}
            />
          )}

          {coldSourceReadFailure ? null : listReadFailure}

          {/*
            The configured actions, edited where they are pressed.
            `triage.actions` is an Account KV catalog because the declarative
            Settings form is not a repeatable record editor. This is the only
            writer of that catalog on this page.
          */}
          {editingActions ? (
            <TriageActionsEditor
              // Remounts per request, so a second "Edit action…" opens that action rather than keeping the first.
              key={editingActions.actionId ?? ''}
              actions={configuredActions}
              {...(editingActions.actionId === undefined ? {} : { initialActionId: editingActions.actionId })}
              onClose={() => executeMountedOperation({ kind: 'closeActionEditor' })}
            />
          ) : null}

          {editingSources ? (
            <Stack gap="small">
              {configuredSources.unavailableReason === null ? null : (
                <Banner
                  tone="warning"
                  title={text('plugins.triage.surface.sources.unavailableTitle', 'Account data is unavailable')}
                  description={configuredSources.unavailableReason}
                  action={<Button titleKey="plugins.triage.surface.actions.retry" title="Retry" variant="plain" size="small"
                    onPress={() => executeMountedOperation({ kind: 'retryAccountData' })} />}
                />
              )}
              {configuredSources.notice === null ? null : (
                <Banner
                  tone="warning"
                  title={configuredSources.notice.kind === 'refused'
                    ? configuredSources.notice.message
                    : text(
                      'plugins.triage.surface.sources.changedTitle',
                      'Configured sources changed',
                    )}
                  description={configuredSources.notice.kind === 'refused' ? undefined : configuredSources.notice.message}
                />
              )}
              {/* Unavailable or still reading is not empty: only a completed read may say there are none. */}
              {/* A titled section (its Close is the section's action), so a phone row moves a long status beneath its name. */}
              <ItemGroup title={text('plugins.triage.surface.sources.title', 'Configured sources')}
                action={<Button titleKey="plugins.triage.surface.close" title="Close" variant="secondary" size="small"
                  onPress={() => executeMountedOperation({ kind: 'setSourceManagementOpen', open: false })} />}>
                {configuredSources.sources.length === 0 ? (!configuredSources.loaded || sourcesUnreachable ? null : (
                  <Status
                    tone="muted"
                    label={text('plugins.triage.surface.sources.none', 'No configured sources')}
                  />
                )) : (
                  configuredSources.sources.map((source) => {
                    // A bare account name ("leeroybrun") does not say what it is: the source's own name does.
                    const sourceName = readSourceDescriptor(source.configured.instance.source)?.displayName;
                    // The connection's own handle tells two accounts of one source apart.
                    const named = sourceName !== undefined && source.displayPath !== undefined && source.displayPath !== source.displayLabel
                      ? `${sourceName} · ${source.displayPath}` : source.displayPath ?? sourceName;
                    // A built-in source is already named by its title ("Happier tasks"): a subtitle never repeats it.
                    const subtitle = named === source.displayLabel ? undefined : named;
                    // Each connection says its own health on its row: a quiet word and its reason, its fix at the end.
                    const health = sourceHealthRows.get(source.sourceInstanceId) ?? null;
                    const completedAtMs = window.snapshot.sourceCompletedAtMs?.[source.sourceInstanceId];
                    // Its own page says which account it reads and what it includes.
                    const settings = configureOffers.find((offer) => offer.destination.pluginId === source.configured.instance.source.pluginId);
                    const repair = health?.fix === 'connection' ? settings : undefined;
                    const fixLabel = health?.fix === 'retry' ? retryLabel
                      : repair === undefined ? null : text('plugins.triage.surface.sources.fix', 'Fix');
                    const detailsOpen = openSourceDetails === source.sourceInstanceId && health?.details != null;
                    return (
                      <Item
                        key={source.sourceInstanceId}
                        title={source.displayLabel}
                        icon={<TriageSourceMark source={source.configured.instance.source} />}
                        {...(subtitle === undefined ? {} : { subtitle })}
                        // The reason is a status sentence, not a short value: it reads under the name and its
                        // subtitle at every width, where a row states its status (TRIAGE-UI-ACCEPT-1119 S3).
                        {...(health !== null ? { children: (
                          <RowStatusLine tone="warn" numberOfLines={3}
                            text={`${text('plugins.triage.surface.sources.notRead', 'Not read')} · ${health.reason}`} />
                        ) } : completedAtMs === undefined ? {} : { children: (
                          <RowStatusLine tone="quiet" text={text('plugins.triage.surface.detail.lastRead', 'Last read {age}.', {
                            age: formatTriageTimestampV1(surfaceContext.locale, completedAtMs, 'absolute', completedAtMs),
                          })} />
                        ) })}
                        {...(fixLabel === null ? {} : { accessory: (
                          <TriageFailureLineAction label={fixLabel} accessibilityLabel={`${fixLabel} ${source.displayLabel}`}
                            busy={health?.fix === 'retry' && refreshState.kind === 'running'}
                            disabled={health?.fix === 'retry' && refreshState.kind === 'blocked'}
                            onPress={repair === undefined ? requestRefresh : () => void openConfigureSource(repair)} />
                        ) })}
                        {...(detailsOpen ? { expanded: true, expandedContent: (
                          <Text variant="micro" tone="secondary" value={health!.details!} />
                        ) } : {})}
                        // Removing is destructive, so it waits in the row's menu
                        // (as on a source's own settings page) instead of standing as a column of Remove buttons.
                        secondaryActions={[...(health?.details == null ? [] : [{
                          id: 'details',
                          label: detailsOpen
                            ? text('plugins.triage.surface.sources.hideDetails', 'Hide details')
                            : text('plugins.triage.surface.detail.tab.details', 'Details'),
                        }]), ...(settings === undefined ? [] : [{
                          id: 'settings',
                          label: text('plugins.triage.surface.sources.change', 'Change what’s included'),
                        }]), ...(source.removable === false ? [] : [{
                          id: 'remove',
                          label: text('plugins.triage.surface.sources.remove', 'Remove'),
                          destructive: true,
                          disabled: configuredSources.unavailableReason !== null
                            || configuredSources.busySourceInstanceId !== null,
                        }])]}
                        secondaryActionAccessibilityLabel={text('plugins.triage.surface.row.moreActions',
                          'More actions for {title}', { title: source.displayLabel })}
                        onSecondaryAction={(id) => {
                          if (id === 'details') {
                            executeMountedOperation({ kind: 'setSourceDiagnosticExpanded', sourceInstanceId: source.sourceInstanceId, expanded: !detailsOpen });
                            return;
                          }
                          if (id === 'settings') {
                            if (settings !== undefined) void openConfigureSource(settings);
                            return;
                          }
                          void removeConfiguredSource(source.sourceInstanceId);
                        }}
                      />
                    );
                  })
                )}
              </ItemGroup>
              {/*
                Adding a connection, and repairing one, are the same source-owned
                form this page never hosts (`core/SURFACE.md` §1.4). They stay
                reachable while sources exist rather than only before the first
                one, and they are the SAME destinations the unconfigured screen
                offers — one builder above, so the two cannot drift.
              */}
              {sourcesUnreachable ? null : renderConfigureSourceOffers()}
            </Stack>
          ) : null}

          {/*
            `core/SURFACE.md` §3.2. The reader pressed a row and nothing opened,
            so the surface says why and says that nothing else changed. Without
            this the refusal is invisible: the list looks like it ignored the
            press, and the only other outcome available — opening the entry
            anyway — would leave the URL naming a different screen.
          */}
          {routeRefused === null ? null : routeRefused === 'selection' ? (
            <Banner
              tone="warning"
              title={text('plugins.triage.surface.routeTooLong.title', 'That entry could not be opened')}
              description={text('plugins.triage.surface.routeTooLong.description', 'Opening it would make this page’s shareable location longer than it can carry, so nothing was changed.')}
            />
          ) : (
            <Banner
              tone="warning"
              title={text('plugins.triage.surface.lensTooLong.title', 'That filter could not be applied')}
              description={text('plugins.triage.surface.lensTooLong.description', 'Applying it would make this page’s shareable location longer than it can carry, so nothing was changed. Clear a filter and try again.')}
            />
          )}

          {rowCount === 0 || emptyBelowPins?.kind === 'sourceFailure' || machineFailureStatus === null ? null
            : <ContentInset>{machineFailureStatus}</ContentInset>}

          {/*
            Pins are durable user intent with no upstream owner, so the way they
            can be quietly lost is said out loud: a store this mount could not
            reach. The other way — a page that does not hold them all — is the
            Collection footer's own Load more pins (`core/SURFACE.md` §4.2).
            Saying it here as well would state one fact twice.
          */}

          {marks.notice === null ? null : (
            <ContentInset><Status tone={marks.notice.tone} label={marks.notice.message} /></ContentInset>
          )}
            </Stack>
          )}
          selection={{
            onFocusedKeyChange: focusRow,
            // The bulk set beside the detail cursor, never instead of it.
            multiple: {
              store: bulkSelection,
              // The rows this page narrowed away are HIDDEN, not gone. The shared owner cannot tell the
              // difference on its own here, because the narrowing happened before a row ever reached it.
              retainedSelectionKeys: retainedBulkKeys,
              isItemSelectable: standsForOneEntry,
            },
          }}
          {...((state.kind === 'configureSources' || empty?.kind === 'taskFirstRun') && rowCount === 0 && surface.search.query === ''
            ? {}
            : {
                search: {
                  label: taskAudience === undefined
                    ? text('plugins.triage.surface.search', 'Search PRs & Issues')
                    : text('plugins.triage.tasks.search', 'Search tasks'),
                  value: searchInputValue,
                  onValueChange: changeSearch,
                  onComposingValueChange: changeComposingSearch,
                  conditions: filter,
                  testID: 'triage-search',
                },
              })}
          footer={(
            <TriageBulkActionBar
              actions={configuredActions.actions}
              selectedWorkflowSubjects={selectedBulkWorkflowSubjects}
              destinationUnavailableReason={readBulkDestinationUnavailableReason}
              phase={bulkSessions.phase}
              selectedActionId={bulkActionId}
              onRun={runBulkAction}
              retryable={bulkSessions.retryable}
              onRetry={bulkSessions.retry}
              {...(takenKey === null || takeAction === undefined ? {} : { takeAgain: { key: takenKey, onPress: () => takeTask(takenKey) } })}
              onCancel={bulkSessions.cancel}
              onDismiss={dismissBulkSelection}
              pins={{ busy: marks.busyKey !== null, unavailableReason: marks.unavailableReason, onRun: pinBulkSelection }}
            />
          )}
          // Nothing about the reader could be read. The page stays the page: the same one header (its name, search,
          // lens, Refresh and Run on) leads, and the failure is said in words in the list's own place. The host's code
          // is a diagnostic behind Details, and a retry is offered only when the host says one can succeed.
          {...(emptyBelowPins === null && readyHiddenFooter === null ? {} : { afterRows: (<>
            {emptyBelowPins === null ? null : emptyBelowPins.kind === 'sourceFailure' ? renderEmptySourceFailure(emptyBelowPins) : <EmptyState
              title={text(readTriageListEmptyStateKeys(emptyBelowPins.kind).title, emptyBelowPins.title)}
              description={text(readTriageListEmptyStateKeys(emptyBelowPins.kind).description, emptyBelowPins.description)}
              {...emptyNextControls}
            />}
            {readyHiddenFooter}
          </>) })}
          empty={coldSourceReadFailure ? listReadFailure : state.kind === 'unavailable' ? (
            <ErrorState
              titleKey="plugins.triage.surface.listFailed"
              title="The list could not be read"
              {...(state.retryable
                ? {
                    descriptionKey: 'plugins.triage.surface.listFailed.retryable',
                    description: 'Happier could not reach your sources or your saved views just now. Try again in a moment.',
                    action: (
                      <Button
                        title={retryLabel}
                        variant="secondary"
                        busy={refreshState.kind === 'running'}
                        disabled={refreshState.kind === 'blocked'}
                        onPress={() => {
                          requestRefresh();
                          executeMountedOperation({ kind: 'retryAccountData' });
                        }}
                      />
                    ),
                  }
                : {
                    descriptionKey: 'plugins.triage.surface.listFailed.permanent',
                    description: 'Trying again will not fix this. The details below can help support find out why.',
                  })}
              {...(state.detail === undefined ? {} : { details: state.detail })}
            />
          ) : empty === null ? null : empty.kind === 'taskFirstRun' ? (
            <TriageTasksFirstRun offers={taskTrackerOffers} connecting={connectingSource} onConnect={configureSource}
              onNewTask={startNewTask} />
          ) : empty.kind === 'sourceFailure' ? renderEmptySourceFailure(empty) : (
            <EmptyState
              scene={readTriageListEmptyScene(empty.kind)}
              title={text(readTriageListEmptyStateKeys(empty.kind).title, empty.title)}
              description={text(readTriageListEmptyStateKeys(empty.kind).description, empty.description)}
              {...emptyNextControls}
            />
          )}
        />
      </TriageListPreviewBadges>
      {listPresented ? <TriageJobNoticePlacement over="list" notice={listDeletion.card} /> : null}
      </TriageListRowEnvironmentContext.Provider>
      </TriageHeaderPublicationContext.Provider>
      </TriageEntryPublicationContext.Provider>}
      </Stack>
    </Screen>
  );
}


/**
 * Clear a page-local selected id that the saved catalog no longer answers to.
 * A deleted or cross-Account id clears without an Account write. The valid
 * route facets, order and policy survive; restoration belongs to the host's
 * device-local page location, not this Account catalog reader.
 *
 * A set this build cannot read clears nothing. "I cannot parse this" is not
 * "your view is gone", and acting on the second would drop a live selection on
 * the say-so of a value written by a newer client.
 */
function useTriageSavedViewBinding(input: Readonly<{
  saved: CorpusSavedViewsReadV1 | null;
  selectedViewId: string | null;
  applyLensEdit: (action: TriageSurfaceActionV1, refusal: 'selection' | 'lens') => void;
}>): void {
  const {
    applyLensEdit,
    saved,
    selectedViewId,
  } = input;
  React.useEffect(() => {
    // `null` is "not read yet", which is neither an empty set nor an unknown
    // view: clearing on it would drop a location-carried selection every time.
    if (saved === null) return;

    if (selectedViewId === null || saved.kind === 'unreadable') return;
    if (saved.value.views.some((view) => view.viewId === selectedViewId)) return;
    applyLensEdit({ kind: 'savedViewSelectionCleared' }, 'lens');
  }, [
    applyLensEdit,
    saved,
    selectedViewId,
  ]);
}

/**
 * Publish the reducer's lens to the one mounted window.
 *
 * Without this the whole lens layer is decorative: the reducer would hold an
 * order and five facets, the location would name them, and the rows on screen
 * would be whatever the window's own default lens produced. That is the failure
 * this binding exists to close — a URL that asserts a lens the list never
 * applied.
 *
 * The lens is destructured so the effect depends on its parts rather than on a
 * new object each render. Every part is either a primitive or a reducer value
 * whose identity changes exactly when the reader changed it, so a settled corpus
 * result — or a focus move — cannot make this look like a lens edit and mark the
 * window stale.
 */
function useTriageWindowLensBinding(
  setLens: (lens: TriageListLensV1) => void,
  lens: TriageListLensV1,
): void {
  const { filters, limit, order, query, sort, smartPolicy } = lens;
  const completedSinceMs = lens.tasks?.completedSinceMs;

  // Called before the page-view demand and after the window subscription.
  // Binding a cold window is not itself a materialization producer.
  React.useEffect(() => {
    setLens({ filters, limit, order, query, smartPolicy, ...(sort === undefined ? {} : { sort }),
      ...(completedSinceMs === undefined ? {} : { tasks: { completedSinceMs } }) });
  }, [completedSinceMs, filters, limit, order, query, setLens, sort, smartPolicy]);
}

/** A connection that could not be read while others still list rows: its name and why, and the fix beside them. */
