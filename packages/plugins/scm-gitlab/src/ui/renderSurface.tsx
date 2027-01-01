/**
 * The GitLab Triage detail surface artifact entry.
 *
 * Triage mounts this renderer inside its own detail pane and hands it exactly one value: the
 * published `TriageDetailSurfaceInputV1` launch input. This file admits that value through the
 * published closed schema rather than casting it — a mount that hands over something else is a
 * contract break the surface reports, not one it renders around.
 *
 * It begins directly below Triage's permanently mounted common header and renders none of that
 * header's facts. The title, kind, state, scope, provider link, attention and Session
 * relationship belong to the aggregate (`CONTRACT.md` §7, `core/SURFACE.md` §2.2); repeating them
 * here is a second renderer of one header, and the copy that drifts is the one the user is
 * looking at.
 *
 * What it does own are GitLab's own facts: the note/event activity of an item, the files a merge
 * request changes, its pipelines, and its review discussions and approval state. Every one of them
 * is a real read with its own active-panel lifetime. The initially selected Overview performs its
 * first acquisition on that initial active mount; unselected panels do not prefetch, and later reads
 * remain explicit or activation-owned. GitLab involvement scanning already spends real provider
 * budget, and the Activity panel alone owns four independent walks.
 *
 * Two compositions, not one with disabled entries. A merge request shows `Overview · Activity ·
 * Changes · Pipelines · Reviews`; an issue shows `Overview · Activity · Comments · Work Sessions`.
 * An issue has no pipelines at all, and an empty Pipelines tab would state that nothing ran.
 *
 * Rich structured diffs are not rendered here. The rich diff body is held at the shared component
 * catalog under `B6`, so the Changes panel presents the changed-file LIST through the approved
 * `List` family with GitLab's own per-file truncation evidence. GitLab's separate raw-text evidence
 * is shown only after an explicit user request; it neither wraps an app-private diff component nor
 * pretends that raw text is the structured file model.
 */

import * as React from 'react';
import { useTriageDetailFilesCount } from '@happier-dev/triage-sources/ui';
import { TriageHappierReviewSummary, TriageSourceReadFailureDetails, useTriageReviewPublicationOpenV1 } from '@happier-dev/triage-sources/ui';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { createReviewCommentLinkedIssueIdV1 } from '@happier-dev/plugin-sdk/reviews';
import { splitUnifiedDiffByFile } from '@happier-dev/plugin-sdk/scm';
import { parseScmPatchPaths } from '@happier-dev/plugin-sdk/scm';
import {
  Action,
  Badge,
  Banner,
  Button,
  EmptyState,
  ErrorState,
  HappierBodyEdgeContext,
  HappierReviewRoundChanges,
  Item,
  ItemGroup,
  List,
  LoadingState,
  Metadata,
  Row,
  Screen,
  ScrollArea,
  Stack,
  Status,
  Tabs,
  Text,
  defineUiSurface,
  usePluginTranslation,
  useExecutePluginAction,
  useReviewCommentProposalsForEntry,
  useSurfaceContext,
  useTabPanelActivity,
  type PluginTranslate,
  type ReviewCommentProposalReadV1,
  type MetadataEntry,
} from '@happier-dev/plugin-ui';
import {
  TriageDetailSurfaceInputV1Schema,
  type TriageDetailSurfaceInputV1,
  type TriageLinkedSessionProjectionV1,
  type TriageSourceFailureV1,
} from '@happier-dev/triage-protocol/v1';
// The presentation rules used below are projections of the Triage contract's own
// closed fact and failure vocabularies, so they are consumed from the one published
// owner rather than re-spelled here: six copies is how one declared `compact` number
// could start meaning two things in one list. They are aliased to this file's local
// vocabulary so the call sites read as the panel language they already are.
import {
  resolveTriageRowFactStatusToneV1,
  describeTriageSourceFailureV1 as failureDescription,
  formatTriageTimestampV1 as formatTimestamp,
  presentTriageStatusWordV1,
  projectTriageDetailFieldTextV1 as fieldValueText,
} from '@happier-dev/triage-protocol/v1';

import { GITLAB_MERGE_STATUS_FACT_ID } from '../triage/mapping/gitlabEntry.js';
import { GITLAB_TRIAGE_SOURCE_DESCRIPTOR_V1, readGitlabTriageKindId } from '../triage/contribution.js';
import { projectGitlabApprovalDecision } from '../triage/detail/projection.js';
import type {
  GitlabProjectedActivityEventRowV1,
  GitlabProjectedChangedFileRowV1,
  GitlabProjectedDiscussionRowV1,
  GitlabProjectedNoteRowV1,
} from '../triage/detail/projection.js';
import { GITLAB_ACTIVITY_EVENT_SOURCES_V1 } from '../triage/detail/routes.js';
import type { GitlabKindId } from '../triage/types.js';

import {
  projectGitlabDetailBody,
  type GitlabDetailFieldV1,
} from './detail/model.js';
import {
  useGitlabActivityEvents,
  useGitlabApprovals,
  useGitlabChanges,
  useGitlabDiscussions,
  type GitlabDiscussionsControllerV1,
  useGitlabNotes,
  useGitlabOverview,
  useGitlabPipelines,
  useGitlabRawDiff,
  type GitlabApprovalsControllerV1,
  type GitlabApprovalsViewV1,
  type GitlabOverviewControllerV1,
  type GitlabPipelinesControllerV1,
  type GitlabRawDiffStateV1,
  type GitlabPagedControllerV1,
} from './detail/panelReaders.js';
import type { GitlabPagedStateV1, GitlabReadStateV1 } from './detail/panelState.js';
import {
  TriageSourcePartialReadBanner,
  TriageActivityTimeline,
  TriageChangedFileDiff,
  TriageChangedFilesList,
  TriageChangedFilesLoading,
  indexTriageRawDiffFilesV1,
  type TriageChangedFileV1,
  type TriageRawDiffFilesV1,
  TriageDetailChangeSummary,
  TriageDetailChecks,
  TriageDetailInstance,
  TriageDetailPanel,
  TriageDetailStory,
  type TriageActivityEventV1,
  type TriageActivityKindV1,
  useTriagePageRefresh,
  useTriageEvidenceDisclosure,
  type TriageDetailSourceStatusV1,
  useTriageSourcePanelIntentV1,
  useTriageSourcePanelPagingV1,
  type TriageSourcePanelCommandV1,
} from '@happier-dev/triage-sources/ui';
import { GitlabDiscussionResolutionControl, GitlabMutationControls } from './detail/mutationControls.js';
import {
  GitlabActivityHeaderSection,
  GitlabIssueCommentPublicationControl,
  GitlabMergeRequestPublicationControls,
  GitlabThreadReplyProposalNotice,
  GitlabThreadReplyPublicationControl,
} from './detail/reviewPublicationControls.js';
import { projectGitlabActivityTimelineV1 } from './detail/activityTimeline.js';
import {
  GITLAB_DISCUSSION_REPLY_WINDOW_V1,
  earlierGitlabDiscussionReplyCountV1,
  expandGitlabDiscussionRepliesV1,
  projectGitlabDiscussionRepliesV1,
} from './detail/discussionReplies.js';
import { gitlabChangesEvidenceUrlV1 } from './detail/changeEvidence.js';
import { gitlabPipelineToneV1 } from './detail/rowTone.js';
import {
  GITLAB_DEFAULT_DETAIL_TAB_V1,
  gitlabResolveSelectedTab,
  gitlabVisibleDetailTabs,
  type GitlabDetailTabIdV1,
} from './detail/tabDeclarations.js';


const GITLAB_MERGE_REQUEST_PANELS_WITHOUT_REVIEW: readonly string[] = Object.freeze(
  GITLAB_TRIAGE_SOURCE_DESCRIPTOR_V1.kinds.find((kind) => kind.id === 'merge-request')?.detailTabs
    ?.map((tab) => tab.id).filter((id) => id !== 'review') ?? []);

/**
 * The sentence a walk owes its reader when it stopped without finishing.
 *
 * GitLab documents no collection ceiling on these resources, so the only reason a walk here stops
 * short is a next page this build refused to follow — and it says exactly that rather than
 * inventing a provider cap.
 */
function incompleteDescription(incomplete: 'pagination' | null): string | null {
  return incomplete === null
    ? null
    : 'GitLab offered another page in a form this build will not follow, so this list stops here.';
}

/**
 * The banner a later-page failure owes its reader.
 *
 * It appears only over rows that already arrived. A first-page failure is a different
 * presentation entirely — the panel says it could not look.
 */
function PageFailureBanner({
  state,
}: Readonly<{ state: GitlabPagedStateV1<unknown> }>): React.ReactElement | null {
  const text = usePluginTranslation();
  return <TriageSourcePartialReadBanner failure={state.failure}
    readFailed={text('plugins.gitlab.ui.readFailed', 'GitLab could not complete this read.')} />;
}

/**
 * The explicit refresh every panel offers, and the only one it offers.
 *
 * There is no automatic poll inside a detail tab: a panel that re-read on its own would spend
 * GitLab rate budget for a reader who is not looking at it.
 */
function RefreshRow({
  onRefresh,
  pending,
  accessibilityLabel,
  accessibilityLabelKey,
}: Readonly<{
  onRefresh: () => void;
  /** A walk already in flight; the control stays mounted and inert rather than vanishing. */
  pending: boolean;
  accessibilityLabel: string;
  accessibilityLabelKey?: string;
}>): React.ReactElement {
  return (
    <Row gap="small">
      <Action.Refresh
        onRefresh={onRefresh}
        disabled={pending}
        variant="plain"
        accessibilityLabel={accessibilityLabel}
        accessibilityLabelKey={accessibilityLabelKey}
      />
    </Row>
  );
}

/** What a paged collection could not show, said once and only when true, however many walks it merges. */
function ReadNotices({
  states,
}: Readonly<{ states: readonly GitlabPagedStateV1<unknown>[] }>): React.ReactElement | null {
  const unreadable = states.reduce((count, state) => count + state.omittedRowCount, 0);
  const incomplete = incompleteDescription(states.find((state) => state.incomplete !== null)?.incomplete ?? null);
  if (unreadable === 0 && incomplete === null) return null;
  return (
    <Stack gap="small">
      {unreadable === 0 ? null : (
        <Text
          variant="micro"
          tone="neutral"
          valueKey="plugins.gitlab.ui.rowsUnreadable"
          fallback="Entries that couldn’t be shown: {count}."
          values={{ count: unreadable }}
        />
      )}
      {incomplete === null ? null : (
        <Text
          variant="micro"
          tone="neutral"
          valueKey="plugins.gitlab.ui.paginationUnfollowable"
          fallback={incomplete}
        />
      )}
    </Stack>
  );
}

/** The footer every paged panel shares: what could not be shown, and how to ask for more. */
function PagedFooter({
  state,
  loadMoreTitle,
  onLoadMore,
  onRefresh,
  refreshLabel,
}: Readonly<{
  state: GitlabPagedStateV1<unknown>;
  loadMoreTitle: string;
  onLoadMore: () => void;
  /** Absent where the page's one refresh re-reads this panel (`useTriagePageRefresh`). */
  onRefresh?: () => void;
  refreshLabel?: string;
}>): React.ReactElement {
  return (
    <Stack gap="small">
      <ReadNotices states={[state]} />
      {state.canLoadMore
        ? (
          <Button
            title={loadMoreTitle}
            variant="secondary"
            busy={state.pending}
            onPress={onLoadMore}
          />
        )
        : null}
      {onRefresh === undefined || refreshLabel === undefined ? null
        : <RefreshRow onRefresh={onRefresh} pending={state.pending} accessibilityLabel={refreshLabel} />}
    </Stack>
  );
}

/* --------------------------------------------------------------------- Overview */

/**
 * The mounted input with the latest overview read applied, so the write
 * controls dispatch against the observation the reader is looking at.
 */
function gitlabEffectiveInput(
  input: TriageDetailSurfaceInputV1,
  value: ReturnType<typeof useGitlabOverview>['value'],
): TriageDetailSurfaceInputV1 {
  const fresh = value?.observation.kind === 'present'
    ? value.observation
    : null;
  const {
    nativeRevision: _launchNativeRevision,
    sourceUpdatedAtMs: _launchSourceUpdatedAtMs,
    ...stableLaunchObservation
  } = input.observation;
  return fresh === null || value === null ? input : {
    ...input,
    observation: {
      ...stableLaunchObservation,
      locator: fresh.locator,
      snapshot: fresh.snapshot,
      viewer: fresh.viewer,
      observedAtMs: value.observedAtMs,
      ...(fresh.nativeRevision === undefined ? {} : { nativeRevision: fresh.nativeRevision }),
      ...(fresh.sourceUpdatedAtMs === undefined
        ? {}
        : { sourceUpdatedAtMs: fresh.sourceUpdatedAtMs }),
    },
  };
}

function GitlabStoryChanges({ input }: Readonly<{ input: TriageDetailSurfaceInputV1 }>): React.ReactElement {
  const text = usePluginTranslation();
  const controller = useGitlabChanges(input);
  const { state } = controller;
  // Line counts where GitLab's patch for a file is whole; elsewhere the shared step lists the file with GitLab's own
  // word for the change.
  const rows = React.useMemo(() => state.rows.map((row) => {
    const note = changedFileSubtitle(text, row);
    return { path: row.path, ...(row.lines === undefined ? {} : { lines: row.lines }), ...(note === undefined ? {} : { note }) };
  }), [state.rows, text]);
  return <TriageDetailChangeSummary rows={state.kind === 'ready' ? rows : []}
    more={state.canLoadMore || state.incomplete !== null}>
    {state.kind === 'idle' || state.kind === 'loading' ? <LoadingState title="Reading changed files" titleKey="plugins.gitlab.ui.readingFiles" />
      : state.kind === 'unavailable' ? <><ErrorState title="The changed files are unavailable" titleKey="plugins.gitlab.ui.filesUnavailable"
        description={failureDescription(state.failure, text('plugins.gitlab.ui.readFailed', 'GitLab could not complete this read.'), text)} />
        <TriageSourceReadFailureDetails failures={[state.failure]} /></>
      : <PageFailureBanner state={state} />}
  </TriageDetailChangeSummary>;
}

type GitlabStoryChecksProps = Pick<GitlabPipelinesControllerV1, 'state' | 'currentRollup'>;

function GitlabStoryChecks({ state, currentRollup }: GitlabStoryChecksProps): React.ReactElement | null {
  return <TriageDetailChecks title="Pipelines" titleKey="plugins.gitlab.ui.tabs.pipelines" rollup={currentRollup === 'empty' ? null : currentRollup}>
    <PageFailureBanner state={state} />
  </TriageDetailChecks>;
}

function StandaloneOverviewPanel(props: Readonly<{ input: TriageDetailSurfaceInputV1; locale: string; nowMs: number }>): React.ReactElement {
  const controller = useGitlabOverview(props.input);
  const input = gitlabEffectiveInput(props.input, controller.value);
  return <OverviewPanel {...props} input={input} controller={controller} body={projectGitlabDetailBody(input)} />;
}

function OverviewPanel({
  input,
  locale,
  nowMs,
  controller,
  body,
  pipelines,
  headerOwnsStatus,
}: Readonly<{
  /**
   * The mounted input, carried alongside the projected body for one reason: the
   * write controls dispatch against the exact observation the user is reading —
   * its instance, its entry ref and its revision pin — and the display projection
   * deliberately drops all three.
   */
  input: TriageDetailSurfaceInputV1;
  locale: string;
  nowMs: number;
  controller: GitlabOverviewControllerV1;
  body: ReturnType<typeof projectGitlabDetailBody>;
  pipelines?: GitlabStoryChecksProps;
  headerOwnsStatus?: boolean;
}>): React.ReactElement {
  const text = usePluginTranslation();
  // The story draws the facts without standalone write controls or empty-state chrome.
  const story = pipelines !== undefined;
  const { failure } = controller;
  const description = controller.value?.description ?? input.observation.snapshot.summary;
  const fields = headerOwnsStatus ? body.fields.filter(field =>
    field.id !== GITLAB_MERGE_STATUS_FACT_ID && field.id !== 'gitlab/checks') : body.fields;
  const statusFields = fields.filter(
    (field): field is Extract<GitlabDetailFieldV1, { kind: 'status' }> => field.kind === 'status',
  );
  const pendingFields = fields.filter((field) => field.kind === 'pending');
  const entries: readonly MetadataEntry[] = fields.flatMap((field) => {
    if (field.kind === 'pending' || field.kind === 'status') return [];
    const value = fieldValueText(field, locale, nowMs);
    return value === null ? [] : [{
      label: text(`plugins.gitlab.ui.field.${field.id.replace('gitlab/', '')}`, field.label),
      value,
    }];
  });

  return (
      <TriageDetailStory kind={!story ? undefined : input.observation.entryRef.kindId === 'issue' ? 'report' : 'ask'}
        lead={input.observation.entryRef.kindId === 'merge-request' && (input.admittedReview || input.reviewSkip)
          ? <TriageHappierReviewSummary admittedReview={input.admittedReview} reviewSkip={input.reviewSkip} requestKind="mergeRequest"
              observedHead={input.observation.snapshot.reviewRevision?.headSha} publish={{ forgeName: 'GitLab', panel: 'actions', entryUrl: input.observation.locator.webUrl }} />
          : null}
        changes={!story || input.observation.entryRef.kindId === 'issue' ? null : <GitlabStoryChanges input={input} />}
        checks={pipelines === undefined || input.observation.entryRef.kindId === 'issue' ? null : <GitlabStoryChecks {...pipelines} />}>
        {failure === null ? null : (
          <ErrorState
            kind="unavailable"
            layout="line"
            title={controller.value === null
              ? 'Showing the launch observation'
              : 'Showing the last overview read'}
            titleKey={controller.value === null
              ? 'plugins.gitlab.ui.overview.showingLaunchObservation'
              : 'plugins.gitlab.ui.overview.showingLastRead'}
            description={failureDescription(
              failure,
              text('plugins.gitlab.ui.readFailed', 'GitLab could not complete this read.'), text,
            )}
            details={[...new Set([
              failure.code,
              ...(failure.diagnostics?.map(diagnostic => diagnostic.code) ?? []),
              failure.retryable === undefined ? undefined : `retryable=${failure.retryable}`,
              failure.detail,
              failure.requestId,
            ].filter(Boolean))].join('\n')}
            onRetry={controller.refresh}
          />
        )}
        {statusFields.length === 0 ? null : (
          <Row gap="small">
            {statusFields.map((field) => (
              <Status key={field.id} tone={resolveTriageRowFactStatusToneV1(field.tone)} label={`${text(`plugins.gitlab.ui.field.${field.id.replace('gitlab/', '')}`, field.label)}: ${presentTriageStatusWordV1(field.value, text)}`} />
            ))}
          </Row>
        )}
        {entries.length === 0
          ? story ? null : <EmptyState title="No projected facts" titleKey="plugins.gitlab.ui.noFacts" description="This observation carried no displayable GitLab facts." descriptionKey="plugins.gitlab.ui.noFacts.description" />
          : <Metadata title="GitLab" titleKey="plugins.gitlab.ui.facts" entries={entries} />}
        {story || pendingFields.length === 0 ? null : (
          <Stack gap="small">
            <Text
              variant="micro"
              tone="neutral"
              valueKey="plugins.gitlab.ui.pendingPanels.description"
              fallback="Answered in the panels beside this one, not on the list row:"
            />
            <Row gap="small">
              {pendingFields.map((field) => <Badge key={field.id} value={text(`plugins.gitlab.ui.field.${field.id.replace('gitlab/', '')}`, field.label)} />)}
            </Row>
          </Stack>
        )}
        {description === undefined || description === '' ? null : (
            <Stack gap="small">
              <Text
                variant="micro"
                tone="neutral"
                valueKey="plugins.gitlab.ui.overview.description"
                fallback="Description"
              />
              <Text value={description} />
              {!controller.value?.descriptionTruncated ? null : (
                <Text
                  variant="micro"
                  tone="neutral"
                  valueKey="plugins.gitlab.ui.overview.descriptionShortened"
                  fallback="The GitLab description was shortened to fit the Action response."
                />
              )}
            </Stack>
          )}
        {story ? null : <GitlabActionsPanel input={input} />}
        {story || failure !== null ? null : (
          <RefreshRow
            onRefresh={() => { void controller.refresh(); }}
            pending={controller.refreshing}
            accessibilityLabel="Re-read this overview from GitLab"
            accessibilityLabelKey="plugins.gitlab.ui.overview.reread"
          />
        )}
      </TriageDetailStory>
  );
}

/* --------------------------------------------------------------------- Activity */

/** Who wrote a reply, and that it was edited. */
function noteHeadline(
  text: ReturnType<typeof usePluginTranslation>,
  row: GitlabProjectedNoteRowV1,
): string {
  const author = row.author ?? text('plugins.gitlab.ui.someone', 'Someone');
  return row.editedAtMs === undefined ? author : `${author} · ${text('plugins.gitlab.ui.edited', 'edited')}`;
}

const EVENT_SOURCE_TITLES: Readonly<Record<string, string>> = Object.freeze({
  state: 'State changes',
  label: 'Label changes',
  milestone: 'Milestone changes',
});

const EVENT_KIND: Readonly<Record<string, TriageActivityKindV1>> = Object.freeze({
  state: 'state',
  label: 'label',
  milestone: 'other',
});

type GitlabEventWalksV1 = readonly GitlabPagedControllerV1<GitlabProjectedActivityEventRowV1>[];
const NO_EVENT_WALKS: GitlabEventWalksV1 = Object.freeze([]);

/** GitLab's own words as a sentence of the rail: they start with a capital and are otherwise untouched. */
function gitlabSentence(words: string): string {
  const [first = ''] = words;
  return `${first.toUpperCase()}${words.slice(first.length)}`;
}

/**
 * What happened, as one finished phrase after the actor's name, worded like the same event from GitHub.
 * GitLab's action words are closed lists; one this build does not know stays as GitLab says it.
 */
function activityEventSentence(
  text: PluginTranslate,
  { source, action, subject }: GitlabProjectedActivityEventRowV1,
): Pick<TriageActivityEventV1, 'summary' | 'detail'> {
  if (source === 'state') {
    switch (action) {
      case 'opened': return { summary: text('plugins.gitlab.ui.event.opened', 'Opened') };
      case 'closed': return { summary: text('plugins.gitlab.ui.event.closed', 'Closed') };
      case 'reopened': return { summary: text('plugins.gitlab.ui.event.reopened', 'Reopened') };
      case 'merged': return { summary: text('plugins.gitlab.ui.event.merged', 'Merged') };
    }
  }
  // GitLab keeps the event of a label or milestone that was deleted since, without its name.
  if (source === 'label' && action === 'add') {
    return { summary: subject === undefined ? text('plugins.gitlab.ui.event.labeled', 'Added a label')
      : text('plugins.gitlab.ui.event.labeledNamed', 'Added the label {label}', { label: subject }) };
  }
  if (source === 'label' && action === 'remove') {
    return { summary: subject === undefined ? text('plugins.gitlab.ui.event.unlabeled', 'Removed a label')
      : text('plugins.gitlab.ui.event.unlabeledNamed', 'Removed the label {label}', { label: subject }) };
  }
  if (source === 'milestone' && action === 'add') {
    return { summary: subject === undefined ? text('plugins.gitlab.ui.event.milestoned', 'Added to a milestone')
      : text('plugins.gitlab.ui.event.milestonedNamed', 'Added to the milestone {milestone}', { milestone: subject }) };
  }
  if (source === 'milestone' && action === 'remove') {
    return { summary: subject === undefined ? text('plugins.gitlab.ui.event.demilestoned', 'Removed from a milestone')
      : text('plugins.gitlab.ui.event.demilestonedNamed', 'Removed from the milestone {milestone}', { milestone: subject }) };
  }
  return { summary: gitlabSentence(action), detail: subject ?? null };
}

/** A remark quotes its words; a system note is GitLab's own record, never somebody's remark. */
function noteEvent(
  text: PluginTranslate,
  id: string,
  note: GitlabProjectedNoteRowV1 | undefined,
  remark: string,
  kind: TriageActivityKindV1,
): TriageActivityEventV1 {
  const edited = note?.editedAtMs === undefined ? null : text('plugins.gitlab.ui.edited', 'edited');
  if (note?.system === true && note.body !== '') {
    // GitLab's own sentence, never parsed or translated; what follows its first paragraph (a push's commits) is quoted.
    const [sentence = note.body, ...rest] = note.body.split('\n\n');
    return {
      id, atMs: note.atMs ?? null, kind: 'other', actor: note.author ?? null,
      summary: gitlabSentence(sentence), quote: rest.length === 0 ? null : rest.join('\n\n'),
    };
  }
  return {
    id, atMs: note?.atMs ?? null, kind,
    actor: note?.author ?? text('plugins.gitlab.ui.someone', 'Someone'),
    summary: remark, detail: edited, quote: note?.body ?? null,
  };
}

/**
 * Every walk this composition reads, drawn as one Activity stream.
 *
 * Reading only notes loses every state change, and reading only events loses the conversation.
 * All are read, each keeps its own cursor and its own continuation, and the merge reads each
 * GitLab record once (`projectGitlabActivityTimelineV1`).
 */
function GitlabActivityStream({
  input,
  locale,
  nowMs,
  proposals,
  notes,
  discussions,
  events,
  header,
}: Readonly<{
  input: TriageDetailSurfaceInputV1;
  locale: string;
  nowMs: number;
  proposals: ReviewCommentProposalReadV1;
  notes: GitlabPagedControllerV1<GitlabProjectedNoteRowV1> | null;
  discussions: GitlabDiscussionsControllerV1 | null;
  events: GitlabEventWalksV1;
  header?: React.ReactNode;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const walks = [
    ...(notes === null ? [] : [{
      key: 'notes', controller: notes as GitlabPagedControllerV1<unknown>,
      loadMoreTitle: text('plugins.gitlab.ui.showEarlierNotes', 'Show earlier notes'),
      // Notes are read newest first (`sort=desc`), so the next page is earlier remarks.
      reads: 'earlier' as const,
    }]),
    ...(discussions === null ? [] : [{
      key: 'discussions', controller: discussions as GitlabPagedControllerV1<unknown>,
      // Deliberately not "earlier": the Discussions API documents pagination but no temporal
      // order control, so claiming the next page is older would be a fact this product invented.
      loadMoreTitle: text('plugins.gitlab.ui.showMoreDiscussions', 'Show more discussions'),
    }]),
    ...events.map((controller, index) => {
      const source = GITLAB_ACTIVITY_EVENT_SOURCES_V1[index] ?? 'state';
      return {
        key: `events:${source}`, controller: controller as GitlabPagedControllerV1<unknown>,
        loadMoreTitle: text('plugins.gitlab.ui.showMoreEvents', 'Show more {event}', {
          event: text(`plugins.gitlab.ui.eventSource.${source}`, EVENT_SOURCE_TITLES[source] ?? 'Activity')
            .toLocaleLowerCase(locale),
        }),
      };
    }),
  ];
  const timeline: readonly TriageActivityEventV1[] = projectGitlabActivityTimelineV1({
    notes: notes?.state.kind === 'ready' ? notes.state.rows : [],
    discussions: discussions?.state.kind === 'ready' ? discussions.state.rows : [],
    events: events.flatMap((controller) => controller.state.kind === 'ready' ? controller.state.rows : []),
  }).map((row): TriageActivityEventV1 => {
    if (row.kind === 'note') {
      return noteEvent(text, `note:${row.id}`, row.row, text('plugins.gitlab.ui.discussion.comment', 'Commented'), 'comment');
    }
    if (row.kind === 'discussion') {
      const event = noteEvent(
        text,
        `discussion:${row.id}`,
        row.row.notes[0],
        row.row.individualNote
          ? text('plugins.gitlab.ui.discussion.comment', 'Commented')
          : text('plugins.gitlab.ui.discussion.thread', 'Started a thread'),
        row.row.individualNote ? 'comment' : 'review',
      );
      return { ...event, inset: discussions === null ? null : (
        <DiscussionThread input={input} row={row.row} proposals={proposals}
          onDiscussionConfirmed={discussions.applyConfirmedResolution} />
      ) };
    }
    return {
      id: `event:${row.row.source}:${row.id}`, atMs: row.row.atMs ?? null,
      kind: EVENT_KIND[row.row.source] ?? 'other',
      actor: row.row.actor ?? null, ...activityEventSentence(text, row.row),
    };
  });

  if (walks.some(({ controller }) => controller.state.kind === 'idle' || controller.state.kind === 'loading')) {
    return <LoadingState title="Reading activity from GitLab" titleKey="plugins.gitlab.ui.readingActivity" />;
  }
  const readFailed = text('plugins.gitlab.ui.readFailed', 'GitLab could not complete this read.');
  const readStates = walks.map(({ controller }) => controller.state).filter((state) => state.kind === 'ready');
  return (
    // The stream's header, notices and empty line stand on the title's edge, beside the rail's own markers.
    <HappierBodyEdgeContext.Provider value>
    <TriageActivityTimeline
      events={timeline}
      locale={locale}
      nowMs={nowMs}
      accessibilityLabel={text(
        'plugins.gitlab.ui.activityLabel',
        'Chronological activity GitLab recorded for this entry',
      )}
      header={(
        <Stack gap="small">
          {header}
          <TriageSourceReadFailureDetails failures={walks.map(({ controller }) => controller.state.failure)} />
          {walks.map(({ key, controller }) => controller.state.kind === 'unavailable'
            ? (
              <Banner
                key={key}
                tone="warning"
                title="Part of the activity is unavailable"
                titleKey="plugins.gitlab.ui.activityUnavailable"
                description={failureDescription(controller.state.failure, readFailed, text)}
              />
            )
            : <PageFailureBanner key={key} state={controller.state} />)}
        </Stack>
      )}
      empty={walks.every(({ controller }) => controller.state.kind === 'ready') ? (
        <EmptyState
          title="No activity"
          titleKey="plugins.gitlab.ui.noActivity"
          description="GitLab has recorded no activity on this entry yet."
          descriptionKey="plugins.gitlab.ui.noActivity.description"
        />
      ) : null}
      continuations={walks.flatMap((walk) => walk.controller.state.kind === 'ready'
        && walk.controller.state.canLoadMore
        ? [{
          key: walk.key, title: walk.loadMoreTitle, pending: walk.controller.state.pending,
          onLoadMore: walk.controller.loadMore, ...('reads' in walk ? { reads: walk.reads } : {}),
        }]
        : [])}
      footer={(
        <ReadNotices states={readStates} />
      )}
      refresh={{
        label: text('plugins.gitlab.ui.rereadActivity', 'Re-read activity from GitLab'),
        pending: walks.some(({ controller }) => controller.state.kind === 'ready' && controller.state.pending),
        onRefresh: () => { for (const { controller } of walks) controller.refresh(); },
      }}
    />
    </HappierBodyEdgeContext.Provider>
  );
}

/** The three resource-event walks, each with its own cursor. */
function useGitlabEventWalks(input: TriageDetailSurfaceInputV1): GitlabEventWalksV1 {
  const state = useGitlabActivityEvents(input, 'state');
  const label = useGitlabActivityEvents(input, 'label');
  const milestone = useGitlabActivityEvents(input, 'milestone');
  return [state, label, milestone];
}

function MergeRequestActivityPanel(props: Readonly<{ input: TriageDetailSurfaceInputV1; locale: string; nowMs: number; approvals?: GitlabApprovalsControllerV1 }>): React.ReactElement {
  const proposals = useReviewCommentProposalsForEntry({
    reviewId: props.input.admittedReview?.reviewId,
    linkedSessionIds: props.input.linkedSessions.map((session) => session.sessionId),
    entry: { kind: 'pullRequest', url: props.input.observation.locator.webUrl },
  });
  const notes = useGitlabNotes(props.input);
  const discussions = useGitlabDiscussions(props.input);
  const events = useGitlabEventWalks(props.input);
  return (
    <GitlabActivityStream
      {...props}
      proposals={proposals}
      notes={notes}
      discussions={discussions}
      events={events}
      header={<MergeRequestReviewHeader input={props.input} proposals={proposals} approvals={props.approvals} />}
    />
  );
}

function useIssueCommentProposals(input: TriageDetailSurfaceInputV1): ReviewCommentProposalReadV1 {
  return useReviewCommentProposalsForEntry({
    linkedSessionIds: input.linkedSessions.map((session) => session.sessionId),
    entry: {
      kind: 'issue',
      id: createReviewCommentLinkedIssueIdV1(input.observation.entryRef),
    },
  });
}

function IssueActivityPanel(props: Readonly<{ input: TriageDetailSurfaceInputV1; locale: string; nowMs: number }>): React.ReactElement {
  const proposals = useIssueCommentProposals(props.input);
  const notes = useGitlabNotes(props.input);
  const events = useGitlabEventWalks(props.input);
  return (
    <GitlabActivityStream
      {...props}
      proposals={proposals}
      notes={notes}
      discussions={null}
      events={events}
      header={<GitlabIssueCommentPublicationControl input={props.input} proposals={proposals} />}
    />
  );
}

/* --------------------------------------------------------------------- Comments */

/** The non-host Comments tab: the issue's notes walk, on the shared stream. */
function CommentsPanel(props: Readonly<{
  input: TriageDetailSurfaceInputV1;
  locale: string;
  nowMs: number;
}>): React.ReactElement {
  const proposals = useIssueCommentProposals(props.input);
  const notes = useGitlabNotes(props.input);
  return (
    <GitlabActivityStream
      {...props}
      proposals={proposals}
      notes={notes}
      discussions={null}
      events={NO_EVENT_WALKS}
      header={<GitlabIssueCommentPublicationControl input={props.input} proposals={proposals} />}
    />
  );
}

/* ---------------------------------------------------------------------- Changes */

/** A row's second line speaks only when it says something: a plain modification is one line. */
function changedFileSubtitle(
  text: PluginTranslate,
  row: GitlabProjectedChangedFileRowV1,
): string | undefined {
  if (row.tooLarge === true) {
    return text('plugins.gitlab.ui.files.tooLarge', 'Too large for GitLab to return a diff.');
  }
  if (row.deletedFile) return text('plugins.gitlab.ui.files.deleted', 'Deleted');
  if (row.newFile) return text('plugins.gitlab.ui.files.added', 'Added');
  if (row.renamedFile && row.previousPath !== undefined) {
    return text('plugins.gitlab.ui.files.renamed', 'Renamed from {previous}', {
      previous: row.previousPath,
    });
  }
  return undefined;
}

/** A GitLab file as the shared Files frame reads it, keeping the GitLab row its diff lookup needs. */
type GitlabFilesRowV1 = TriageChangedFileV1 & Readonly<{ gitlab: GitlabProjectedChangedFileRowV1 }>;

/**
 * The merge request's one diff read, shared by every open file: the first file opened reads it, and each file shows
 * its own part. A file past the end of a shortened diff says the rest is on GitLab.
 */
type GitlabFilesDiffV1 = Readonly<{
  state: GitlabRawDiffStateV1;
  load: () => void;
  files: TriageRawDiffFilesV1 | null;
}>;

const GitlabFilesDiffContext = React.createContext<GitlabFilesDiffV1 | null>(null);

function splitGitlabDiffByFile(state: GitlabRawDiffStateV1): TriageRawDiffFilesV1 | null {
  if (state.kind !== 'ready') return null;
  return indexTriageRawDiffFilesV1(
    splitUnifiedDiffByFile(state.text, { preserveText: true }).map((diff) => ({ diff, paths: parseScmPatchPaths(diff) })), state.truncated);
}

function GitlabFileBody({ row }: Readonly<{ row: GitlabFilesRowV1 }>): React.ReactElement {
  const text = usePluginTranslation();
  const diff = React.useContext(GitlabFilesDiffContext);
  const kind = diff?.state.kind ?? 'idle';
  const load = diff?.load;
  // Opening a file is the request for the diff; every later file reuses that one read.
  React.useEffect(() => { if (kind === 'idle') load?.(); }, [kind, load]);
  if (diff?.state.kind === 'unavailable') {
    return <Stack gap="small">
      <ErrorState layout="line" title="This file's diff is unavailable" titleKey="plugins.gitlab.ui.fileDiffUnavailable"
        description={failureDescription(diff.state.failure,
          text('plugins.gitlab.ui.readFailed', 'GitLab could not complete this read.'), text)} />
      <TriageSourceReadFailureDetails failures={[diff.state.failure]} />
    </Stack>;
  }
  if (diff === null || diff.files === null) {
    return <LoadingState title="Reading this file's diff from GitLab…" titleKey="plugins.gitlab.ui.readingFileDiff" />;
  }
  return <TriageChangedFileDiff path={row.path} diff={diff.files}
    {...(row.gitlab.previousPath === undefined ? {} : { previousPath: row.gitlab.previousPath })}
    labels={{
      shortened: text('plugins.gitlab.ui.fileDiffShortened', 'This diff is too long to show here. The rest is on GitLab.'),
      none: text('plugins.gitlab.ui.fileDiffNone', 'GitLab has no diff for this file.'),
    }} />;
}

/** A file GitLab says is too large has no diff to open; every other file opens onto its part of the diff. */
function gitlabFileOpenable(row: GitlabProjectedChangedFileRowV1): boolean {
  return row.tooLarge !== true;
}

const renderGitlabFileBody = (row: GitlabFilesRowV1): React.ReactNode => <GitlabFileBody row={row} />;

function ChangesPanel({ input }: Readonly<{ input: TriageDetailSurfaceInputV1 }>): React.ReactElement {
  const text = usePluginTranslation();
  const controller = useGitlabChanges(input);
  const rawDiff = useGitlabRawDiff(input);
  const { state } = controller;
  const { active } = useTabPanelActivity();
  const [focusPath, setFocusPath] = React.useState<string | null>(null);
  const loadMore = useTriageSourcePanelPagingV1('files', text('plugins.gitlab.ui.showMoreFiles', 'Show more files'),
    state.canLoadMore, state.pending, controller.loadMore);
  const changesUrl = gitlabChangesEvidenceUrlV1(input.observation.locator.webUrl);
  // The page's one refresh re-reads these files; the panel draws no refresh of its own.
  useTriagePageRefresh(() => {
    rawDiff.reset();
    controller.refresh();
  });
  // Leaving Files closes its open file (and the diff read is released with the panel).
  React.useEffect(() => { if (!active) setFocusPath(null); }, [active]);
  const openCommands = React.useMemo<readonly TriageSourcePanelCommandV1[]>(() => state.rows.filter(gitlabFileOpenable)
    .map(row => ({ title: row.path,
      operation: { kind: 'setSourceItemExpanded', list: 'files', itemId: row.path, expanded: true } })), [state.rows]);
  useTriageSourcePanelIntentV1({ kind: 'setSourceItemExpanded', list: 'files' }, async (operation) => {
    if (operation.kind !== 'setSourceItemExpanded'
      || !state.rows.some(row => row.path === operation.itemId && gitlabFileOpenable(row))) return { status: 'unavailable' };
    setFocusPath(operation.expanded ? operation.itemId : null);
    return { status: 'applied' };
  }, openCommands);
  // One frame row per GitLab row, kept while that row is, so a later page does not re-key the rows already drawn.
  const framed = React.useMemo(() => new WeakMap<GitlabProjectedChangedFileRowV1, GitlabFilesRowV1>(), [text, changesUrl]);
  const sections = React.useMemo(() => [{ key: 'files', title: '', data: state.rows.map((row) => {
    const existing = framed.get(row);
    if (existing !== undefined) return existing;
    const note = changedFileSubtitle(text, row);
    const next: GitlabFilesRowV1 = {
      path: row.path,
      diffAvailable: gitlabFileOpenable(row),
      ...(row.lines === undefined ? {} : { lines: row.lines }),
      ...(note === undefined ? {} : { note }),
      ...(changesUrl === null ? {} : { webUrl: changesUrl }),
      gitlab: row,
    };
    framed.set(row, next);
    return next;
  }) }], [state.rows, framed, text, changesUrl]);
  useTriageDetailFilesCount(state);
  const files = React.useMemo(() => splitGitlabDiffByFile(rawDiff.state), [rawDiff.state]);
  const diff = React.useMemo<GitlabFilesDiffV1>(() => ({ state: rawDiff.state, load: rawDiff.load, files }),
    [rawDiff.state, rawDiff.load, files]);

  if (state.kind === 'idle' || state.kind === 'loading') {
    return <TriageChangedFilesLoading title="Reading the changed files from GitLab" titleKey="plugins.gitlab.ui.readingFiles"
      progress={false} />;
  }
  if (state.kind === 'unavailable') {
    return (
      <Stack gap="small">
      <ErrorState
        title="The changed files are unavailable"
        titleKey="plugins.gitlab.ui.filesUnavailable"
        description={failureDescription(
          state.failure,
          text('plugins.gitlab.ui.readFailed', 'GitLab could not complete this read.'), text,
        )}
      />
        <TriageSourceReadFailureDetails failures={[state.failure]} />
      </Stack>
    );
  }
  if (state.rows.length === 0) {
    return (
      <Stack gap="small">
        <PageFailureBanner state={state} />
        <EmptyState
          title="No changed files"
          titleKey="plugins.gitlab.ui.noFiles"
          description="GitLab reports that this merge request changes no files."
          descriptionKey="plugins.gitlab.ui.noFiles.description"
        />
      </Stack>
    );
  }
  return (
    <GitlabFilesDiffContext.Provider value={diff}>
      <TriageChangedFilesList
        accessibilityLabel="Files this GitLab merge request changes"
        accessibilityLabelKey="plugins.gitlab.ui.filesLabel"
        sections={sections}
        focusPath={focusPath}
        onFocusPath={setFocusPath}
        active={active}
        viewed={null}
        renderBody={renderGitlabFileBody}
        header={<PageFailureBanner state={state} />}
        endContent={(
          <PagedFooter
            state={state}
            loadMoreTitle={text('plugins.gitlab.ui.showMoreFiles', 'Show more files')}
            onLoadMore={loadMore}
          />
        )}
      />
    </GitlabFilesDiffContext.Provider>
  );
}

/* -------------------------------------------------------------------- Pipelines */

function StandalonePipelinesPanel(props: Readonly<{ input: TriageDetailSurfaceInputV1; locale: string; nowMs: number }>): React.ReactElement {
  return <PipelinesPanel locale={props.locale} nowMs={props.nowMs} controller={useGitlabPipelines(props.input)} />;
}

function PipelinesPanel({
  controller,
  locale,
  nowMs,
}: Readonly<{
  controller: GitlabPipelinesControllerV1;
  locale: string;
  nowMs: number;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const { rollup, state } = controller;
  const loadMore = useTriageSourcePanelPagingV1('pipelines', text('plugins.gitlab.ui.showOlderPipelines', 'Show older pipelines'),
    state.canLoadMore, state.pending, controller.loadMore);

  if (state.kind === 'idle' || state.kind === 'loading') {
    return <LoadingState title="Reading the pipelines from GitLab" titleKey="plugins.gitlab.ui.readingPipelines" />;
  }
  if (state.kind === 'unavailable') {
    return (
      <Stack gap="small">
      <ErrorState
        title="The pipelines are unavailable"
        titleKey="plugins.gitlab.ui.pipelinesUnavailable"
        description={failureDescription(
          state.failure,
          text('plugins.gitlab.ui.readFailed', 'GitLab could not complete this read.'), text,
        )}
      />
        <TriageSourceReadFailureDetails failures={[state.failure]} />
      </Stack>
    );
  }

  // Every count is present or every count is absent. A partial rollup would be a
  // number the reader cannot interpret, and a zeroed one is a number they trust.
  const rollupEntries: readonly MetadataEntry[] = rollup.failingCount === undefined
    ? []
    : [
      { label: text('plugins.gitlab.ui.status.failing', 'Failing'), value: String(rollup.failingCount) },
      { label: text('plugins.gitlab.ui.status.running', 'Running'), value: String(rollup.runningCount ?? 0) },
      { label: text('plugins.gitlab.ui.status.passing', 'Passing'), value: String(rollup.passingCount ?? 0) },
    ];

  return (
    <List
      accessibilityLabel="Pipelines GitLab ran for this merge request"
      accessibilityLabelKey="plugins.gitlab.ui.pipelinesLabel"
      items={state.rows}
      keyForItem={(row) => row.id}
      header={(
        <Stack gap="small">
          <PageFailureBanner state={state} />
          {rollupEntries.length > 0
            ? <Metadata title="Newest pipeline jobs" titleKey="plugins.gitlab.ui.newestPipelineJobs" entries={rollupEntries} />
            : state.rows.length === 0
              ? null
              : (
                // `no breakdown` and `nothing failing` are different answers, and
                // a rendered `0 failing` over a job list nobody could read is the
                // fabrication a reviewer acts on.
              <Text
                variant="micro"
                tone="neutral"
                valueKey="plugins.gitlab.ui.pipelineJobsUnavailable.description"
                fallback="GitLab did not return a per-job breakdown for the newest pipeline, so no job counts are shown."
              />
              )}
        </Stack>
      )}
      empty={(
        <EmptyState
          title="No pipelines"
          titleKey="plugins.gitlab.ui.noPipelines"
          description="GitLab has run no pipeline for this merge request."
          descriptionKey="plugins.gitlab.ui.noPipelines.description"
        />
      )}
      footer={(
        <PagedFooter
          state={state}
          loadMoreTitle={text('plugins.gitlab.ui.showOlderPipelines', 'Show older pipelines')}
          onLoadMore={loadMore}
          onRefresh={controller.refresh}
          refreshLabel={text('plugins.gitlab.ui.rereadPipelines', 'Re-read the pipelines from GitLab')}
        />
      )}
      renderItem={(row) => (
        <Item
          title={`#${row.id} · ${row.status}`}
          {...(row.ref === undefined ? {} : { subtitle: row.ref })}
          tone={gitlabPipelineToneV1(row)}
          {...(row.updatedAtMs === undefined
            ? {}
            : { detail: formatTimestamp(locale, row.updatedAtMs, 'relative', nowMs) })}
          {...(row.webUrl === undefined
            ? {}
            : {
              accessory: (
                <Action.OpenExternal
                  url={row.webUrl}
                  variant="plain"
                  accessibilityLabel={text(
                    'plugins.gitlab.ui.openOnGitlab',
                    'Open {item} on GitLab',
                    { item: row.id },
                  )}
                />
              ),
            })}
        />
      )}
    />
  );
}

/* ---------------------------------------------------------------------- Reviews */

/**
 * The approval half of the Reviews tab.
 *
 * Approve is `Tier: Free, Premium, Ultimate`. Only the rule-aware detail is Premium, so a Free
 * account sees working approval state with one explanatory line — not a tab that reports the whole
 * feature as unavailable, which is what a coarse "approvals are Premium" reading would produce.
 */
function StandaloneApprovalsSection({ input }: Readonly<{ input: TriageDetailSurfaceInputV1 }>): React.ReactElement {
  return <ApprovalsSection controller={useGitlabApprovals(input)} />;
}

function ApprovalsSection({ controller }: Readonly<{ controller: GitlabApprovalsControllerV1 }>): React.ReactElement {
  const text = usePluginTranslation();
  const state: GitlabReadStateV1<GitlabApprovalsViewV1> = controller.state;

  if (state.kind === 'loading') {
    return <LoadingState title="Reading the approvals from GitLab" titleKey="plugins.gitlab.ui.readingApprovals" />;
  }
  if (state.kind === 'unavailable') {
    return (
      <Stack gap="small">
      <ErrorState
        title="The approvals are unavailable"
        titleKey="plugins.gitlab.ui.approvalsUnavailable"
        description={failureDescription(
          state.failure,
          text('plugins.gitlab.ui.readFailed', 'GitLab could not complete this read.'), text,
        )}
      />
        <TriageSourceReadFailureDetails failures={[state.failure]} />
      </Stack>
    );
  }

  const view = state.value;
  const entries: readonly MetadataEntry[] = [
    ...(view.approvalsRequired === undefined
      ? []
      : [{ label: text('plugins.gitlab.ui.status.required', 'Required'), value: String(view.approvalsRequired) }]),
    ...(view.approvalsLeft === undefined
      ? []
      : [{ label: text('plugins.gitlab.ui.status.stillNeeded', 'Still needed'), value: String(view.approvalsLeft) }]),
    ...(view.approvedBy.length === 0
      ? []
      : [{ label: text('plugins.gitlab.ui.status.approvedBy', 'Approved by'), value: view.approvedBy.join(', ') }]),
    ...(view.userHasApproved === undefined
      ? []
      : [{
        label: text('plugins.gitlab.ui.status.youApproved', 'You approved'),
        value: view.userHasApproved
          ? text('plugins.gitlab.ui.status.yes', 'Yes')
          : text('plugins.gitlab.ui.status.no', 'No'),
      }]),
  ];

  return (
    <Stack gap="small">
      <Metadata title="Approvals" titleKey="plugins.gitlab.ui.approvals" entries={entries} />
      {view.rules.kind === 'available'
        ? (
          <Metadata
            title="Approval rules"
            titleKey="plugins.gitlab.ui.approvalRules"
            entries={view.rules.rules.map((rule) => ({
              label: rule.name,
              value: rule.approved === true
                ? text('plugins.gitlab.ui.status.satisfied', 'Satisfied')
                : rule.approvalsRequired === undefined
                  ? text('plugins.gitlab.ui.status.notSatisfied', 'Not satisfied')
                  : text('plugins.gitlab.ui.status.approvalsNeeded', 'Approvals required: {count}', { count: rule.approvalsRequired }),
            }))}
          />
        )
        : view.rules.kind === 'editionUnsupported'
          ? (
              <Text
                variant="micro"
                tone="neutral"
                valueKey="plugins.gitlab.ui.approvalRulesUnavailable.description"
                fallback="Approval rules are a paid GitLab tier feature and are not available on this deployment. The approval state above is complete."
              />
          )
          : (<>
            <Banner
              tone="warning"
              title="The approval rules could not be read"
              titleKey="plugins.gitlab.ui.approvalRulesUnavailable"
        description={failureDescription(
          view.rules.failure,
          text('plugins.gitlab.ui.readFailed', 'GitLab could not complete this read.'), text,
        )}
            />
            <TriageSourceReadFailureDetails failures={[view.rules.failure]} />
          </>)}
      <RefreshRow
        onRefresh={controller.refresh}
        pending={false}
        accessibilityLabel="Re-read the approvals from GitLab"
        accessibilityLabelKey="plugins.gitlab.ui.rereadApprovals"
      />
    </Stack>
  );
}

/**
 * A discussion's replies and its controls, under the remark that opened it.
 *
 * Each discussion opens its latest four returned replies. The window is client-local over the
 * notes the boundary already published: GitLab documents no per-discussion note cursor, so
 * inventing a nested HTTP page would be a request nobody offered.
 */
function DiscussionThread({ input, row, proposals, onDiscussionConfirmed }: Readonly<{
  input: TriageDetailSurfaceInputV1;
  row: GitlabProjectedDiscussionRowV1;
  proposals: ReviewCommentProposalReadV1;
  onDiscussionConfirmed: GitlabDiscussionsControllerV1['applyConfirmedResolution'];
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const replies = row.notes.slice(1);
  const [visibleCount, setVisibleCount] = React.useState(GITLAB_DISCUSSION_REPLY_WINDOW_V1);
  const earlierCount = earlierGitlabDiscussionReplyCountV1(replies, visibleCount);
  const shown = projectGitlabDiscussionRepliesV1(replies, visibleCount);
  const addedCount = Math.min(GITLAB_DISCUSSION_REPLY_WINDOW_V1, earlierCount);
  const list = `discussion-replies:${row.id}`;
  const title = text('plugins.gitlab.ui.discussion.showEarlier', 'Show {count} earlier replies', { count: addedCount });
  const expand = React.useCallback(() => {
    setVisibleCount((current) => expandGitlabDiscussionRepliesV1(current, replies.length));
  }, [replies.length]);
  const commands = React.useMemo<readonly TriageSourcePanelCommandV1[]>(() => earlierCount === 0 ? [] : [{ title,
    operation: { kind: 'setSourceItemExpanded', list, itemId: row.id, expanded: true } }], [earlierCount, list, row.id, title]);
  useTriageSourcePanelIntentV1({ kind: 'setSourceItemExpanded', list }, async operation => {
    if (operation.kind !== 'setSourceItemExpanded' || operation.itemId !== row.id || !operation.expanded || earlierCount === 0) return { status: 'unavailable' };
    expand();
    return { status: 'applied' };
  }, commands);
  if (row.individualNote && replies.length === 0 && row.omittedNoteCount === 0) return null;
  return (
    <Stack gap="small">
      {/* The control sits where the replies it reveals will appear: above the
          ones already on screen, which keeps the thread chronological. */}
      {earlierCount === 0 ? null : (
        <Button
          title={title}
          variant="plain"
          onPress={expand}
        />
      )}
      {/* Each reply keeps its own author and body: a thread concatenated into
          one line cannot be read as a conversation. */}
      {shown.map((note) => (
        <Item
          key={note.id}
          title={noteHeadline(text, note)}
          {...(note.body === '' ? {} : { subtitle: note.body })}
        />
      ))}
      {row.omittedNoteCount === 0 ? null : (
        <Item
          title={text(
            'plugins.gitlab.ui.discussion.omittedReplies',
            '({count} further reply/replies were not published)',
            { count: row.omittedNoteCount },
          )}
        />
      )}
      {row.individualNote ? null : (
        <GitlabDiscussionResolutionControl
          input={input}
          discussionId={row.id}
          resolved={row.resolved}
          onDiscussionConfirmed={onDiscussionConfirmed}
        />
      )}
      {row.individualNote ? null : (
        <GitlabThreadReplyPublicationControl
          input={input}
          discussionId={row.id}
          proposals={proposals}
        />
      )}
    </Stack>
  );
}

/** What the person can change on GitLab: publishing a review is one task, so its open step replaces the other changes. */
function GitlabActionsPanel({ input }: Readonly<{ input: TriageDetailSurfaceInputV1 }>): React.ReactElement {
  return input.observation.entryRef.kindId === 'merge-request'
    ? <MergeRequestActionsPanel input={input} /> : <GitlabMutationControls input={input} />;
}

function MergeRequestActionsPanel({ input }: Readonly<{ input: TriageDetailSurfaceInputV1 }>): React.ReactElement {
  const [publishing, setPublishing] = useTriageReviewPublicationOpenV1(true);
  const proposals = useReviewCommentProposalsForEntry({
    reviewId: input.admittedReview?.reviewId,
    linkedSessionIds: input.linkedSessions.map((session) => session.sessionId),
    entry: { kind: 'pullRequest', url: input.observation.locator.webUrl },
  });
  return (
    <Stack gap="small">
      {publishing ? null : <GitlabMutationControls input={input} />}
      <GitlabMergeRequestPublicationControls input={input} proposals={proposals} open={publishing} onOpenChange={setPublishing} />
    </Stack>
  );
}

/** The merge request's review state above its Activity. */
function MergeRequestReviewHeader({ input, proposals, approvals }: Readonly<{
  input: TriageDetailSurfaceInputV1;
  proposals: ReviewCommentProposalReadV1;
  approvals?: GitlabApprovalsControllerV1;
}>): React.ReactElement {
  return (
    <GitlabActivityHeaderSection>
      {input.admittedReview ? <TriageHappierReviewSummary admittedReview={input.admittedReview}
        observedHead={input.observation.snapshot.reviewRevision?.headSha} /> : null}
      {approvals === undefined
        ? <StandaloneApprovalsSection input={input} /> : <ApprovalsSection controller={approvals} />}
      <GitlabThreadReplyProposalNotice proposals={proposals} />
    </GitlabActivityHeaderSection>
  );
}

/** The non-host Reviews tab: the approvals and the discussions walk, on the shared stream. */
function ReviewsPanel({ input, locale, nowMs }: Readonly<{
  input: TriageDetailSurfaceInputV1;
  locale: string;
  nowMs: number;
}>): React.ReactElement {
  const proposals = useReviewCommentProposalsForEntry({
    reviewId: input.admittedReview?.reviewId,
    linkedSessionIds: input.linkedSessions.map((session) => session.sessionId),
    entry: { kind: 'pullRequest', url: input.observation.locator.webUrl },
  });
  const discussions = useGitlabDiscussions(input);
  return (
    <GitlabActivityStream
      input={input}
      locale={locale}
      nowMs={nowMs}
      proposals={proposals}
      notes={null}
      discussions={discussions}
      events={NO_EVENT_WALKS}
      header={<MergeRequestReviewHeader input={input} proposals={proposals} />}
    />
  );
}

/* ----------------------------------------------------------------- Work Sessions */

/**
 * The issue composition's `Work Sessions` panel: the exact bounded projection the input carried,
 * rendered read-only. It performs no Session-store read and owns no Session.
 */
function WorkSessionsPanel({
  sessions,
}: Readonly<{ sessions: readonly TriageLinkedSessionProjectionV1[] }>): React.ReactElement {
  const text = usePluginTranslation();
  const { execute } = useExecutePluginAction('session.open');
  const [pendingSessionId, setPendingSessionId] = React.useState<string | null>(null);
  const [failedSessionId, setFailedSessionId] = React.useState<string | null>(null);
  if (sessions.length === 0) {
    return (
      <EmptyState
        title="No linked sessions"
        titleKey="plugins.gitlab.ui.noSessions"
        description="Sessions started from this issue will be listed here."
        descriptionKey="plugins.gitlab.ui.noSessions.description"
      />
    );
  }
  return (
    <List accessibilityLabel="Sessions linked to this GitLab issue" accessibilityLabelKey="plugins.gitlab.ui.sessionsLabel">
      <ItemGroup>
        {sessions.map((session) => (
          <Item
            key={session.sessionId}
            title={session.displayTitle ?? text(
              'plugins.gitlab.ui.session.untitled',
              'Untitled session',
            )}
            subtitle={session.displayTitle === undefined
              ? text(
                'plugins.gitlab.ui.session.detailsUnavailable',
                'Session details are unavailable',
              )
              : failedSessionId === session.sessionId
                ? text('plugins.gitlab.ui.session.openFailed', 'This Session could not be opened.')
                : undefined}
            accessoryOutsidePressable
            accessory={<Button
              title={session.displayTitle === undefined
                ? text('plugins.gitlab.ui.session.openUntitled', 'Open session')
                : text(
                  'plugins.gitlab.ui.session.open',
                  'Open {session}',
                  { session: session.displayTitle },
                )}
              variant="plain"
              busy={pendingSessionId === session.sessionId}
              disabled={pendingSessionId !== null}
              onPress={() => {
                setPendingSessionId(session.sessionId);
                setFailedSessionId(null);
                void execute({ sessionId: session.sessionId }).then((settled) => {
                  setPendingSessionId(null);
                  if (settled.status !== 'success') setFailedSessionId(session.sessionId);
                });
              }}
            />}
          />
        ))}
      </ItemGroup>
    </List>
  );
}

/* ------------------------------------------------------------------------ shell */

function GitlabDetailBody({
  input,
  kindId,
}: Readonly<{
  input: TriageDetailSurfaceInputV1;
  kindId: GitlabKindId;
}>): React.ReactElement {
  const { locale } = useSurfaceContext();
  const text = usePluginTranslation();
  const [selected, setSelected] = React.useState<GitlabDetailTabIdV1>(
    GITLAB_DEFAULT_DETAIL_TAB_V1,
  );
  // One render-time read, passed down as data, so no child owns a hidden clock.
  const nowMs = Date.now();
  const mountedPanel = input.panel;
  const offerStatus = useTriageEvidenceDisclosure().primaryWrite?.offerStatus;
  const publishesStatus = offerStatus !== undefined && kindId === 'merge-request'
    && mountedPanel !== undefined && mountedPanel !== 'actions';
  const overview = useGitlabOverview(input, mountedPanel !== undefined);
  const effectiveInput = React.useMemo(() => gitlabEffectiveInput(input, overview.value), [input, overview.value]);
  const body = React.useMemo(() => projectGitlabDetailBody(effectiveInput), [effectiveInput]);
  const pipelines = useGitlabPipelines(input, {
    active: kindId === 'merge-request' && (overview.value !== null || overview.failure !== null)
      && (publishesStatus || mountedPanel === 'overview' || mountedPanel === 'checks'),
    headSha: effectiveInput.observation.nativeRevision ?? null,
  });
  const merge = body.fields.find((field) => field.kind === 'status' && field.id === GITLAB_MERGE_STATUS_FACT_ID);
  const mergeValue = merge?.kind === 'status' ? merge.value : undefined;
  const mergeTone = merge?.kind === 'status' ? merge.tone : undefined;
  const approvals = useGitlabApprovals(input, { active: publishesStatus });
  const review = React.useMemo((): TriageDetailSourceStatusV1['review'] => {
    if (approvals.state.kind === 'loading') return 'reading';
    if (approvals.state.kind !== 'ready') return undefined;
    const { value } = approvals.state;
    const kind = projectGitlabApprovalDecision(value);
    return kind === null ? undefined : { kind, people: kind === 'approved' ? value.approvedBy : [] };
  }, [approvals.state]);
  const { state: pipelineState, currentRollup } = pipelines;
  const checksRead = pipelineState.kind;
  React.useLayoutEffect(() => {
    if (!publishesStatus || offerStatus === undefined) return;
    const checks: TriageDetailSourceStatusV1['checks'] = checksRead === 'idle' || checksRead === 'loading'
      ? 'reading' : currentRollup === 'empty' ? 'empty' : currentRollup === null ? null : { rollup: currentRollup };
    offerStatus({ kind: 'detail', merge: mergeValue === undefined || mergeTone === undefined ? null
      : { value: mergeValue, tone: mergeTone }, checks, ...(review === undefined ? {} : { review }) });
    return () => offerStatus(null);
  }, [checksRead, currentRollup, mergeTone, mergeValue, offerStatus, publishesStatus, review]);

  const admittedReview = kindId === 'merge-request' ? input.admittedReview : undefined;
  const visible = gitlabVisibleDetailTabs(kindId, { admittedReview: admittedReview !== undefined });
  const tab = gitlabResolveSelectedTab(selected, visible);

  const panels: Readonly<Record<GitlabDetailTabIdV1, React.ReactNode>> = {
    overview: <StandaloneOverviewPanel input={input} locale={locale} nowMs={nowMs} />,
    activity: kindId === 'merge-request'
      ? <MergeRequestActivityPanel input={input} locale={locale} nowMs={nowMs} />
      : <IssueActivityPanel input={input} locale={locale} nowMs={nowMs} />,
    changes: <ChangesPanel input={input} />,
    pipelines: <StandalonePipelinesPanel input={input} locale={locale} nowMs={nowMs} />,
    reviews: <ReviewsPanel input={input} locale={locale} nowMs={nowMs} />,
    comments: <CommentsPanel input={input} locale={locale} nowMs={nowMs} />,
    'work-sessions': <WorkSessionsPanel sessions={body.linkedSessions} />,
    review: admittedReview ? <HappierReviewRoundChanges reviewId={admittedReview.reviewId}
      roundOrdinal={admittedReview.roundOrdinal} observedHead={input.observation.snapshot.reviewRevision?.headSha}
      testID="gitlab-detail:review" /> : null,
  };

  // The Triage detail asked for one panel (r0.42): its frame draws the tabs.
  // Reviews and comments fold into Activity; pipelines are this source's
  // Checks; the linked Sessions are Triage's own agent step.
  if (input.panel !== undefined) {
    return (
      <Screen safeArea>
        <TriageDetailPanel
          scrollOwner={input.panelScrollOwner}
          panel={input.panel}
          {...(kindId === 'merge-request' && admittedReview === undefined
            ? { visiblePanels: GITLAB_MERGE_REQUEST_PANELS_WITHOUT_REVIEW } : {})}
          ariaLabel={text('plugins.gitlab.ui.detailLabel', 'GitLab entry detail')}
          retention={Object.fromEntries(visible
            .filter((declaration) => ['overview', 'activity', 'changes', 'pipelines', 'review'].includes(declaration.id))
            .map((declaration) => [declaration.id === 'changes' ? 'files' : declaration.id === 'pipelines' ? 'checks' : declaration.id, declaration.retention]))}
          panels={{
            overview: <OverviewPanel input={effectiveInput} locale={locale} nowMs={nowMs} controller={overview} body={body} pipelines={pipelines} headerOwnsStatus={publishesStatus} />,
            activity: publishesStatus
              ? <MergeRequestActivityPanel input={input} locale={locale} nowMs={nowMs} approvals={approvals} /> : panels.activity,
            ...(kindId === 'merge-request' ? { files: panels.changes, checks: <PipelinesPanel locale={locale} nowMs={nowMs} controller={pipelines} />, review: panels.review } : {}),
            actions: <GitlabActionsPanel input={effectiveInput} />,
          }}
        />
      </Screen>
    );
  }

  return (
    <Screen safeArea>
      <Tabs
        value={tab}
        onValueChange={(next) => {
          // The visible declarations are the only tab identities this body renders, so a value
          // that is not one of them selects nothing rather than becoming a tab id by assertion.
          const declared = visible.find((candidate) => candidate.id === next);
          if (declared !== undefined) setSelected(declared.id);
        }}
        ariaLabel={text('plugins.gitlab.ui.detailLabel', 'GitLab entry detail')}
      >
        {visible.map((declaration) => (
          <Tabs.Item
            key={declaration.id}
            value={declaration.id}
            title={text(declaration.titleKey, declaration.title)}
            // Stated, never inherited: the shared primitive would otherwise discard a panel this
            // source means to keep, or keep one it means to discard.
            retention={declaration.retention}
            {...(declaration.id === 'work-sessions' && body.linkedSessions.length > 0
              ? { badge: String(body.linkedSessions.length) }
              : {})}
          >
            {panels[declaration.id]}
          </Tabs.Item>
        ))}
      </Tabs>
    </Screen>
  );
}

function GitlabDetailSurface(context: RenderContext): React.ReactElement {
  const admitted = React.useMemo(() => {
    const parsed = TriageDetailSurfaceInputV1Schema.safeParse(context.launchInput);
    if (!parsed.success) return { ok: false as const };
    const kindId = readGitlabTriageKindId(parsed.data.observation.entryRef.kindId);
    // A kind this source never declared cannot select a composition, and guessing one would render
    // a merge request's panels over an entry that is not one.
    return kindId === null
      ? { ok: false as const }
      : { ok: true as const, input: parsed.data, kindId };
  }, [context.launchInput]);

  if (!admitted.ok) {
    return (
      <Screen safeArea>
        <ErrorState
          title="This entry cannot be shown"
          titleKey="plugins.gitlab.ui.invalidInput"
          description="Triage supplied a detail input this GitLab build does not accept."
          descriptionKey="plugins.gitlab.ui.invalidInput.description"
        />
      </Screen>
    );
  }

  return <TriageDetailInstance scrollOwner={admitted.input.panelScrollOwner}>
    <GitlabDetailBody input={admitted.input} kindId={admitted.kindId} />
  </TriageDetailInstance>;
}

/**
 * The manifest names this exact universal CommonJS export.
 */
export const renderSurface: ReturnType<typeof defineUiSurface> = defineUiSurface(GitlabDetailSurface);
