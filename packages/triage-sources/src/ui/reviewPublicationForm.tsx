import * as React from 'react';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import {
  buildReviewPublicationSummaryV1,
  serializeReviewPublicationSummaryForForgeV1,
  type ReviewCommentPublicationVerdictV1,
} from '@happier-dev/plugin-sdk/reviews';
import type { PluginUiActionReference } from '@happier-dev/plugin-sdk/ui';
import {
  Action,
  Banner,
  Button,
  Form,
  ReviewPublicationEntry,
  reviewPublicationFindingTitle,
  reviewPublicationPublish,
  ReviewPublicationSheet,
  Stack,
  Status,
  useHappierReviewPublicationPreview,
  usePluginTranslation,
  useReviewPublicationSelection,
  type ReviewCommentProposalReadV1,
  type ReviewCommentProposalWithBodyV1,
  type ReviewPublicationBlockedCause,
} from '@happier-dev/plugin-ui';
import type { TriageDetailSurfaceInputV1 } from '@happier-dev/triage-protocol/v1';

import { readTriageReviewPublicationPlacementV1 } from '../projection/reviewPublicationHeadAnchor.js';
import { useTriageReviewPublicationLaunchV1 } from './detailPanelNavigation.js';
import type { TriageReviewPublicationOpenChangeV1 } from './detailPanelNavigation.js';
import type { TriageReviewPublicationActionV1, TriageReviewPublishedV1 } from './reviewPublicationResult.js';
import { useTriageReviewPublicationDraftV1 } from './sourcePanelActions.js';

const KEY = 'plugins.triage.publication';
const NO_SELECTED_FINDINGS: readonly string[] = Object.freeze([]);
const VERDICTS = ['none', 'comment', 'approve', 'requestChanges'] as const;
type VerdictChoice = (typeof VERDICTS)[number];

/** What the person chose to publish, before a service puts its own target and limits around it. */
export type TriageReviewPublicationContentV1 = Readonly<{
  baseRevision: string;
  headRevision: string;
  proposals: readonly ReviewCommentProposalWithBodyV1[];
  verdict: ReviewCommentPublicationVerdictV1 | null;
}>;

/** The service's exact Action input for this content, or `null` when the service cannot take it. */
export type TriageReviewPublicationInputBuilderV1 = (
  input: TriageDetailSurfaceInputV1,
  content: TriageReviewPublicationContentV1,
) => JsonValue | null;

/** A finding found again has a comment per round under one title: a notice names it once. */
function distinctTitles(proposals: readonly ReviewCommentProposalWithBodyV1[]): string {
  return [...new Set(proposals.map(reviewPublicationFindingTitle))].join(', ');
}

/** The proposed comments' read state and their continuation, wherever comments are published. */
export function TriageReviewProposalReadState({ read, onLoadMore = read.loadMore }: Readonly<{
  read: ReviewCommentProposalReadV1;
  onLoadMore?: () => void;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  if (read.status === 'ready' && read.proposals.length > 0 && read.loadMore === undefined) return null;
  return (
    <Stack gap="small">
      {read.status === 'loading'
        ? <Status tone="muted" label={text(`${KEY}.proposals.loading`, 'Reading proposed review comments…')} />
        : read.status === 'failed'
          ? <Banner tone="danger" title={text(`${KEY}.proposals.failed`, 'Proposed review comments are unavailable')} />
          : read.proposals.length === 0
            ? <Status tone="muted" label={text(`${KEY}.proposals.empty`, 'No proposed review comment is linked to this entry yet.')} />
            : null}
      {read.loadMore === undefined || onLoadMore === undefined ? null : (
        <Button title={text('plugins.triage.detailStory.showMore', 'Read more')} variant="secondary"
          busy={read.status === 'loading'} onPress={onLoadMore} />
      )}
    </Stack>
  );
}

export type TriageReviewPublicationFormV1 = Readonly<{
  open: boolean;
  onOpenChange: TriageReviewPublicationOpenChangeV1;
  /** The account this entry's connection posts with, as its exact read named it. */
  accountName?: string;
  read: ReviewCommentProposalReadV1;
  draft: ReturnType<typeof useTriageReviewPublicationDraftV1<VerdictChoice>>;
  blocked: ReviewPublicationBlockedCause | null;
  publishTitle: string;
  selectedIds: readonly string[];
  /** The checked proposals, in reading order. */
  selected: readonly ReviewCommentProposalWithBodyV1[];
  verdict: VerdictChoice;
  verdictOptions: readonly Readonly<{ value: VerdictChoice; label: string }>[];
  summary: string;
  setSummary: (summary: string) => void;
  walkthrough: Readonly<{ included: boolean; onChange: (included: boolean) => void; stopCount: number }> | null;
  preview: ReturnType<typeof buildReviewPublicationSummaryV1> | null;
  /** The Action input for exactly what the sheet shows, or `null` while it cannot be published. */
  prepareInput: (build?: TriageReviewPublicationInputBuilderV1) => JsonValue | null;
  /** What is published leaves the draft; when nothing asked for is left, the step ends. */
  onPublished: (published: TriageReviewPublishedV1) => void;
  /** Checked comments without a line on this change: published all the same, in the summary or on the whole pull request. */
  unplaced: readonly ReviewCommentProposalWithBodyV1[];
  /** Checked answers to an earlier comment, which the service posts in that comment's thread. */
  answers: readonly ReviewCommentProposalWithBodyV1[];
  /** The one checked comment on its own, when the service can post it that way. */
  singleComment: JsonValue | null;
}>;

/**
 * The Publish step's draft and the one plan it makes: summary, verdict, checked findings, walkthrough, why Publish
 * cannot run, and the preview. A service supplies only its input builders (module functions) and whether it always posts a
 * verdict. Checking the plan never runs per summary keystroke, and nothing is read or built while the step is closed.
 */
export function useTriageReviewPublicationFormV1({
  input, proposals: read, open, onOpenChange, verdictRequired, linesOnly = false, buildInput, buildSingleComment,
}: Readonly<{
  input: TriageDetailSurfaceInputV1;
  proposals: ReviewCommentProposalReadV1;
  open: boolean;
  onOpenChange: TriageReviewPublicationOpenChangeV1;
  verdictRequired: boolean;
  /** The service places comments on single lines only, never on a range or a whole file. */
  linesOnly?: boolean;
  buildInput: TriageReviewPublicationInputBuilderV1;
  /** For the services that can also post one checked comment without a review; a module function too. */
  buildSingleComment?: TriageReviewPublicationInputBuilderV1;
}>): TriageReviewPublicationFormV1 {
  const text = usePluginTranslation();
  const { proposals } = read;
  const revision = input.observation.snapshot.reviewRevision;
  const { initialCommentIds, initialReviewId, initialRoundOrdinal, initialVerdict } = useTriageReviewPublicationLaunchV1() ?? {};
  const reviewIdMismatch = initialReviewId !== undefined && initialReviewId !== input.admittedReview?.reviewId;
  const review = reviewIdMismatch ? undefined : input.admittedReview;
  const [checkedIds, setSelectedIds, uncheck] = useReviewPublicationSelection(proposals, initialCommentIds);
  const [requestedVerdict, setVerdict] = React.useState<VerdictChoice>(initialVerdict ?? (verdictRequired ? 'comment' : 'none'));
  const [summary, setSummary] = React.useState('');
  const [includeWalkthrough, setIncludeWalkthrough] = React.useState(true);
  const evidence = useHappierReviewPublicationPreview(
    open ? review?.reviewId : undefined,
    open ? review?.roundOrdinal : undefined,
    revision?.headSha,
    input.observation.locator.webUrl,
    checkedIds,
  );
  const publishableRound = evidence.status === 'current' ? evidence.roundOrdinal : review?.roundOrdinal;
  const reviewMismatch = reviewIdMismatch || (initialRoundOrdinal !== undefined && initialRoundOrdinal !== publishableRound);
  const selectedIds = reviewMismatch ? NO_SELECTED_FINDINGS : checkedIds;
  const { quality, range, walkthrough, findings, supportedVerdicts } = evidence;
  const verdictOptions = React.useMemo(() => {
    const labels: Record<VerdictChoice, string> = {
      none: text(`${KEY}.verdict.none`, 'No verdict'),
      comment: text(`${KEY}.verdict.comment`, 'Comment'),
      approve: text(`${KEY}.verdict.approve`, 'Approve'),
      requestChanges: text(`${KEY}.verdict.requestChanges`, 'Request changes'),
    };
    return VERDICTS.filter((value) => value === 'none' ? !verdictRequired : supportedVerdicts.includes(value))
      .map((value) => ({ value, label: labels[value] }));
  }, [supportedVerdicts, text, verdictRequired]);
  const verdict = requestedVerdict === 'none' || supportedVerdicts.includes(requestedVerdict)
    ? requestedVerdict : verdictRequired ? 'comment' : 'none';

  const selection = React.useMemo(() => ({
    findings: proposals.map((proposal) => ({ id: proposal.id, title: reviewPublicationFindingTitle(proposal) })),
    selectedIds,
    setSelectedIds,
  }), [proposals, selectedIds, setSelectedIds]);
  const stopCount = verdict === 'none' ? 0 : walkthrough?.length ?? 0;
  const draftWalkthrough = React.useMemo(
    () => stopCount > 0 ? { included: includeWalkthrough, setIncluded: setIncludeWalkthrough } : null,
    [includeWalkthrough, stopCount],
  );
  const draft = useTriageReviewPublicationDraftV1({
    open,
    continuation: {
      title: text('plugins.triage.detailStory.showMore', 'Read more'),
      pending: read.status === 'loading',
      ...(read.loadMore ? { loadMore: read.loadMore } : {}),
    },
    selection,
    walkthrough: draftWalkthrough,
    verdictOptions,
    setVerdict,
    setSummary,
  });

  const selected = React.useMemo(() => {
    const chosen = new Set(selectedIds);
    return proposals.filter((proposal) => chosen.has(proposal.id));
  }, [proposals, selectedIds]);
  const selectedFindings = React.useMemo(
    () => review ? findings ?? [] : selected.flatMap((proposal) =>
      proposal.finding ? [{ ...proposal.finding, happierCommentId: proposal.id }] : []),
    [findings, review, selected],
  );
  const body = summary.trim();
  const reviewBlocked = reviewMismatch ? 'reviewReplaced' as const
    : verdict === 'none' ? undefined : evidence.blockedReason;
  // The posted review already lists its findings and an approval says itself; anything else needs words.
  const summaryMissing = body === '' && selected.length === 0 && (verdict === 'comment' || verdict === 'requestChanges');
  const preview = React.useMemo(() => {
    if (!open || reviewBlocked || read.status !== 'ready' || revision === undefined || verdict === 'none' || summaryMissing) return null;
    return buildReviewPublicationSummaryV1({
      verdict: { kind: verdict, body },
      headRevision: revision.headSha,
      findings: selectedFindings,
      ...(review ? { reviewId: review.reviewId } : {}),
      ...(quality ? { quality } : {}),
      ...(range ? { range } : {}),
      ...(includeWalkthrough && walkthrough ? { walkthrough } : {}),
    });
  }, [body, includeWalkthrough, open, quality, range, read.status, review?.reviewId, reviewBlocked, revision, selectedFindings, summaryMissing, verdict, walkthrough]);

  const contentWith = (chosenVerdict: ReviewCommentPublicationVerdictV1 | null): TriageReviewPublicationContentV1 | null =>
    revision === undefined ? null
      : { baseRevision: revision.baseSha, headRevision: revision.headSha, proposals: selected, verdict: chosenVerdict };
  const nothingChosen = selected.length === 0 && verdict === 'none';
  const planAccepted = React.useMemo(() => {
    if (!open || reviewMismatch || nothingChosen) return false;
    const content = contentWith(verdict === 'none' ? null : { kind: verdict, body: 'summary' });
    return content !== null && buildInput(input, content) !== null;
  }, [buildInput, input, nothingChosen, open, reviewMismatch, revision, selected, verdict]);
  const answers = React.useMemo(() => planAccepted ? selected.filter((proposal) => proposal.parentCommentId !== undefined) : [],
    [planAccepted, selected]);
  const unplaced = React.useMemo(() => !planAccepted || revision === undefined ? [] : selected.filter((proposal) => !answers.includes(proposal) &&
    readTriageReviewPublicationPlacementV1(proposal, { baseRevision: revision.baseSha, headRevision: revision.headSha }, linesOnly).kind === 'none'),
  [answers, linesOnly, planAccepted, revision, selected]);
  const singleComment = React.useMemo(() => {
    // On its own, a comment is posted on its line or not at all.
    const content = open && !reviewMismatch && selected.length === 1 && unplaced.length === 0 && answers.length === 0 ? contentWith(null) : null;
    return content === null ? null : buildSingleComment?.(input, content) ?? null;
  }, [answers, buildSingleComment, input, open, reviewMismatch, revision, selected, unplaced]);
  const publish = reviewPublicationPublish(text, { entryCount: selected.length });
  const blocked: ReviewPublicationBlockedCause | null = reviewBlocked
    ?? (read.status === 'loading' ? 'proposalsLoading'
      : read.status === 'failed' ? 'proposalsFailed'
        : revision === undefined ? 'revisionUnknown'
          : summaryMissing ? 'summaryMissing'
            : nothingChosen ? (proposals.length > 0 ? 'noFindingChecked' : 'nothingToPublish')
              : planAccepted ? null : 'planRejected');

  return {
    open,
    onOpenChange,
    ...(input.observation.viewer.accountName === undefined ? {} : { accountName: input.observation.viewer.accountName }),
    read,
    draft,
    blocked,
    publishTitle: publish.title,
    selectedIds,
    selected,
    verdict,
    verdictOptions,
    summary,
    setSummary,
    walkthrough: stopCount > 0 ? { included: includeWalkthrough, onChange: draft.setWalkthroughIncluded, stopCount } : null,
    preview,
    prepareInput: (build = buildInput) => {
      if (blocked !== null) return null;
      const content = contentWith(preview === null || verdict === 'none'
        ? null : { kind: verdict, body: serializeReviewPublicationSummaryForForgeV1(preview) });
      return content === null ? null : build(input, content);
    },
    onPublished: ({ commentIds, verdict: verdictPublished, complete, report }) => {
      uncheck(commentIds);
      read.refresh?.();
      if (verdictPublished) {
        setVerdict(verdictRequired ? 'comment' : 'none');
        setSummary('');
      }
      if (complete) onOpenChange(false, report);
    },
    unplaced,
    answers,
    singleComment,
  };
}

/**
 * The entry's Publish step, the same for every service. Closed, it is one row among the entry's other changes; open,
 * its sheet replaces them. Keep it mounted either way, so the draft survives.
 */
export function TriageReviewPublicationStep({
  form, action, forgeName, submit, testID, description, blocked: serviceBlocked = null, notices, extraActions, children,
}: Readonly<{
  form: TriageReviewPublicationFormV1;
  action: TriageReviewPublicationActionV1;
  forgeName: string;
  /** The service's Publish Action, or what stands in its place while the service cannot offer it. */
  submit: Readonly<{ action: PluginUiActionReference; onSettled?: Parameters<TriageReviewPublicationActionV1['controllerFor']>[1] }>
    | Readonly<{ unavailable: React.ReactElement }>;
  testID: string;
  description?: string;
  /** A reason only this service has (GitLab's existing drafts). */
  blocked?: ReviewPublicationBlockedCause | null;
  notices?: React.ReactNode;
  extraActions?: React.ReactNode;
  /** What follows the result, such as the service's second step. */
  children?: React.ReactNode;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const { proposals } = form.read;
  const { onOpenChange } = form;
  if (!form.open) {
    return (
      <Stack gap="small">
        <ReviewPublicationEntry forgeName={forgeName} proposalCount={proposals.length} selectedCount={form.selected.length}
          onPress={() => onOpenChange(true)} testID={`${testID}-entry`} />
        {action.outcome}
      </Stack>
    );
  }
  const blocked = form.blocked ?? serviceBlocked;
  const offLine = [...form.unplaced, ...form.answers];
  const unplacedTitles = distinctTitles(form.unplaced);
  return (
    <Stack gap="medium">
      <ReviewPublicationSheet
        forgeName={forgeName}
        {...(form.accountName === undefined ? {} : { accountName: form.accountName })}
        testID={testID}
        {...(description === undefined ? {} : { description })}
        blocked={blocked}
        onCancel={() => onOpenChange(false)}
        verdict={{ options: form.verdictOptions, value: form.verdict, onChange: form.draft.setVerdict }}
        // Only a verdict posts a summary.
        summary={form.verdict === 'none' ? null : <Form.TextField presentation="field" multiline minLines={2}
          label={text(`${KEY}.summary`, 'Review summary')} value={form.summary} onChange={form.setSummary} />}
        notices={<>
          <TriageReviewProposalReadState read={form.read} {...(form.draft.loadMore ? { onLoadMore: form.draft.loadMore } : {})} />
          {form.unplaced.length === 0 ? null : <Status tone="muted" label={form.verdict === 'none'
            ? text(`${KEY}.unplaced.pullRequest`, 'No line on this change, posted as a comment on the whole pull request: {comments}', { comments: unplacedTitles })
            : text(`${KEY}.unplaced.summary`, 'No line on this change, posted in the review summary: {comments}', { comments: unplacedTitles })} />}
          {form.answers.length === 0 ? null : <Status tone="muted" label={text(`${KEY}.answers`,
            'Posted in the finding’s thread on {forge} when it has one: {comments}',
            { forge: forgeName, comments: distinctTitles(form.answers) })} />}
          {notices}
        </>}
        proposals={proposals}
        selectedIds={form.selectedIds}
        unplacedIds={offLine.map(proposal => proposal.id)}
        onSelectedIdsChange={form.draft.setSelectedIds}
        walkthrough={form.walkthrough}
        preview={form.preview}
        inlineCommentCount={form.selected.length - offLine.length}
        result={action.outcome}
        // One publish action, named for what the plan posts (UI refinements 2026-11-26 09:26Z).
        actions={<>
          {'unavailable' in submit ? submit.unavailable : <Action.Control title={form.publishTitle} variant="primary"
            disabled={blocked !== null || action.mustReload} action={submit.action}
            controller={action.controllerFor(() => blocked === null ? form.prepareInput() : null, submit.onSettled,
              form.verdict === 'none' ? undefined : form.verdict)} />}
          {extraActions}
        </>}
      />
      {children}
    </Stack>
  );
}
