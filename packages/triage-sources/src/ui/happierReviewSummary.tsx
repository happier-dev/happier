import * as React from 'react';
import { presentActionFailure } from '@happier-dev/plugin-sdk/ui';
import { projectPluginActionRejectionV1 } from '@happier-dev/plugin-ui/hostApi';
import { Stack, usePluginHostApi, useReviewCommentProposalsForEntry, useSurfaceContext } from '@happier-dev/plugin-ui';
import {
  Button,
  HAPPIER_PAGE_METRICS,
  HappierPageSheet,
  HappierReviewSummary,
  HappierReviewSummaryHost,
  resolveHappierWorkTheme,
  usePluginTheme,
  usePluginTranslation,
  type HappierReviewSummaryHandle,
} from '@happier-dev/plugin-ui/components';
import { useTriagePageRefresh } from './activityAgent.js';
import {
  usePublishTriageDetailReviewShown,
  useTriageDetailReviewAnyway, useTriageDetailReviewTask,
  useTriageReviewPublicationOpenerV1,
  useTriageReviewPublicationReportV1,
} from './detailPanelNavigation.js';
import { ReviewPublicationOutcome } from './reviewPublicationResult.js';
import type { TriageDetailSurfaceInputV1 } from '@happier-dev/triage-protocol/v1';

type TriageReviewSkipSummaryV1 = NonNullable<TriageDetailSurfaceInputV1['reviewSkip']>;
type TriageReviewPublishPlaceV1 = Readonly<{ forgeName: string; panel: string; entryUrl: string | undefined }>;
const NO_SESSIONS: readonly string[] = [];
type Translate = ReturnType<typeof usePluginTranslation>;

/**
 * A pull or merge request's Review region, shared by every forge: the latest skip Triage recorded for the
 * observed head, then the admitted Review it superseded, if any. An unbound request opens no Review reader and
 * draws nothing. A recorded draft skip steps aside once the forge says the request is no longer a draft.
 */
export function TriageHappierReviewSummary({ admittedReview, observedHead, reviewSkip, draft, requestKind = 'pullRequest', publish }: Readonly<{
  admittedReview?: TriageDetailSurfaceInputV1['admittedReview'];
  observedHead?: string;
  reviewSkip?: TriageReviewSkipSummaryV1;
  draft?: boolean;
  /** What the forge calls the request, for the skip sentence that names it (GitLab: merge requests). */
  requestKind?: 'pullRequest' | 'mergeRequest';
  /** Where this service publishes a Review, given only while the person may publish there. */
  publish?: TriageReviewPublishPlaceV1;
}>): React.ReactElement | null {
  const skip = reviewSkip?.reason === 'draft' && draft === false ? undefined : reviewSkip;
  if (admittedReview === undefined && skip === undefined) return null;
  return (
    <>
      {skip === undefined ? null : <SkippedReviewSummary skip={skip} requestKind={requestKind} />}
      {admittedReview === undefined ? null : <AdmittedReviewSummary key={admittedReview.reviewId}
        reviewId={admittedReview.reviewId} roundOrdinal={admittedReview.roundOrdinal}
        {...(observedHead === undefined ? {} : { observedHead })} {...(publish === undefined ? {} : { publish })} />}
    </>
  );
}

function AdmittedReviewSummary({ reviewId, roundOrdinal, observedHead, publish }: Readonly<{
  reviewId: string; roundOrdinal: number; observedHead?: string; publish?: TriageReviewPublishPlaceV1;
}>): React.ReactElement {
  const summary = React.useRef<HappierReviewSummaryHandle>(null);
  const refresh = React.useCallback(async () => { await summary.current?.refresh(); }, []);
  useTriagePageRefresh(refresh);
  usePublishTriageDetailReviewShown(reviewId);
  const task = useTriageDetailReviewTask();
  const text = usePluginTranslation();
  const openPublish = useTriageReviewPublicationOpenerV1(publish?.panel ?? '');
  const published = useTriageReviewPublicationReportV1();
  // The Review's one comment window, which the page's findings and Publish step read too.
  const proposals = useReviewCommentProposalsForEntry({
    ...(publish === undefined ? {} : { reviewId }), linkedSessionIds: NO_SESSIONS,
    entry: { kind: 'pullRequest', ...(publish?.entryUrl === undefined ? {} : { url: publish.entryUrl }) },
  });
  const unposted = publish === undefined || (proposals.status !== 'ready' && proposals.proposals.length === 0) ? undefined : {
    count: proposals.proposals.filter(({ parentCommentId, published: posted }) => parentCommentId === undefined && !posted).length,
    more: proposals.loadMore !== undefined,
  };
  const card = <HappierReviewSummaryHost ref={summary} reviewId={reviewId}
    {...(task === undefined ? {} : { task })} pullRequest={{
    roundOrdinal,
    ...(observedHead === undefined ? {} : { observedHead }),
    ...(publish === undefined || openPublish === undefined ? {} : { publish: {
      title: text('plugins.triage.publication.publishTo', 'Publish to {forge}…', { forge: publish.forgeName }), onPress: openPublish,
      ...(unposted === undefined ? {} : { unposted }),
    } }),
  }} />;
  return (
    <Stack gap="small">
      {card}
      {published === undefined ? null : (
        <ReviewPublicationOutcome reading={published.answer} requestedVerdict={published.requestedVerdict} forgeName={published.forgeName} />
      )}
    </Stack>
  );
}

/**
 * Lab ideas-1118-reviews `rules/skipped`: the shared Review summary with the skip as its verdict and the
 * recorded reason as its one fact. Skipping is not a failure, so the sentence stays quiet. Review anyway is
 * the frame's own manual Review start; Edit the automation opens the Automation whose run asked.
 */
function SkippedReviewSummary({ skip, requestKind }: Readonly<{ skip: TriageReviewSkipSummaryV1; requestKind: 'pullRequest' | 'mergeRequest' }>): React.ReactElement {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const { locale } = useSurfaceContext();
  const { palette } = resolveHappierWorkTheme(usePluginTheme());
  const reviewAnyway = useTriageDetailReviewAnyway();
  const automationId = skip.automationId;
  const editAutomation = React.useCallback(async () => {
    if (automationId === undefined) return;
    try { await host.openResource({ kind: 'automation', automationId }); }
    catch (error) {
      const failure = projectPluginActionRejectionV1(error, text);
      if (failure.status !== 'error' && failure.status !== 'outcomeUnknown') return;
      const presentation = await presentActionFailure(host, {
        ok: false, errorCode: failure.code, message: failure.message,
        ...(failure.requestId === undefined ? {} : { requestId: failure.requestId }),
      });
      await host.notify([presentation.reason, presentation.nextStep,
        ...presentation.technicalDetails.map(detail => `${detail.label}: ${detail.value}`)]
        .filter(Boolean).join('\n'), { severity: 'error' });
    }
  }, [automationId, host, text]);
  const actions = reviewAnyway === null && automationId === undefined ? undefined : (
    <>
      {reviewAnyway === null ? null : (
        <Button size="small" variant="secondary" onPress={reviewAnyway}
          title={text('plugins.triage.reviewSkip.reviewAnyway', 'Review anyway')} />
      )}
      {automationId === undefined ? null : (
        <Button size="small" variant="plain" onPress={() => { void editAutomation(); }}
          title={text('plugins.triage.reviewSkip.editAutomation', 'Edit the automation')} />
      )}
    </>
  );
  return (
    <HappierPageSheet colors={palette} rowDividers={false}>
      <Stack gap="small" style={{ paddingHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx,
        paddingVertical: HAPPIER_PAGE_METRICS.rowPaddingVerticalPx }}>
        <HappierReviewSummary heading={text('happier.plugin-ui.review.heading', 'Review')} subject={null}
          glance={{ sentence: text('plugins.triage.reviewSkip.title', 'Review skipped'), tone: 'quiet',
            facts: [describeReviewSkip(skip, text, locale, requestKind)] }}
          rows={[]} reviewers="" actions={actions} />
      </Stack>
    </HappierPageSheet>
  );
}

/** The recorded reason in words, naming the rule field and where it was set; never a raw id. */
function describeReviewSkip(skip: TriageReviewSkipSummaryV1, text: Translate, locale: string, requestKind: 'pullRequest' | 'mergeRequest'): string {
  const { rules, occurrence } = skip;
  const source = (field: keyof TriageReviewSkipSummaryV1['rules']['provenance']) =>
    rules.provenance[field] === 'projectAutomation'
      ? text('plugins.triage.reviewSkip.source.projectAutomation', 'this automation')
      : text('plugins.triage.reviewSkip.source.baseCommit', 'the repository’s review rules');
  switch (skip.reason) {
    case 'baseRef': {
      const values = { patterns: formatDisjunction(rules.baseRefs ?? [], locale), source: source('baseRefs') };
      return occurrence.baseRef === undefined
        ? text('plugins.triage.reviewSkip.reason.baseRefUnknown', 'The base branch isn’t {patterns}, the branches reviewed under {source}.', values)
        : text('plugins.triage.reviewSkip.reason.baseRef', 'The base branch {base} isn’t {patterns}, the branches reviewed under {source}.',
          { ...values, base: occurrence.baseRef });
    }
    case 'authorKind': {
      const allowed = formatDisjunction((rules.authorKinds ?? []).map(kind => authorsWord(kind, text)), locale);
      const values = { allowed, source: source('authorKinds') };
      // GitLab can leave an author unclassified; the sentence says so instead of describing the account.
      if (requestKind === 'mergeRequest' && occurrence.authorKind === 'unsupported') {
        return text('plugins.triage.reviewSkip.reason.authorKindUnreportedMergeRequest',
          'GitLab did not report this author’s account type, and only merge requests by {allowed} are reviewed under {source}.', values);
      }
      if (requestKind === 'mergeRequest') return occurrence.authorKind === undefined
        ? text('plugins.triage.reviewSkip.reason.authorKindUnknownMergeRequest', 'Only merge requests by {allowed} are reviewed under {source}.', values)
        : text('plugins.triage.reviewSkip.reason.authorKindMergeRequest', 'The author is {actual}, and only merge requests by {allowed} are reviewed under {source}.',
          { ...values, actual: authorWord(occurrence.authorKind, text) });
      return occurrence.authorKind === undefined
        ? text('plugins.triage.reviewSkip.reason.authorKindUnknown', 'Only pull requests by {allowed} are reviewed under {source}.', values)
        : text('plugins.triage.reviewSkip.reason.authorKind', 'The author is {actual}, and only pull requests by {allowed} are reviewed under {source}.',
          { ...values, actual: authorWord(occurrence.authorKind, text) });
    }
    case 'draft':
      return text('plugins.triage.reviewSkip.reason.draft', 'It’s a draft, and drafts are skipped under {source}.', { source: source('skipDrafts') });
    case 'noReviewablePaths':
      return text('plugins.triage.reviewSkip.reason.noReviewablePaths', 'Every changed file matches a path ignored under {source}.',
        { source: source('ignorePaths') });
  }
}

type AuthorKind = NonNullable<TriageReviewSkipSummaryV1['occurrence']['authorKind']>;
function authorWord(kind: AuthorKind, text: Translate): string {
  switch (kind) {
    case 'human': return text('plugins.triage.reviewSkip.author.human', 'a person');
    case 'bot': return text('plugins.triage.reviewSkip.author.bot', 'a bot');
    case 'unsupported': return text('plugins.triage.reviewSkip.author.unsupported', 'an account Happier can’t classify');
  }
}
function authorsWord(kind: AuthorKind, text: Translate): string {
  switch (kind) {
    case 'human': return text('plugins.triage.reviewSkip.authors.human', 'people');
    case 'bot': return text('plugins.triage.reviewSkip.authors.bot', 'bots');
    case 'unsupported': return text('plugins.triage.reviewSkip.authors.unsupported', 'other accounts');
  }
}

/** "main or release/*" in the reader's locale where the runtime can say it; a plain list otherwise. */
function formatDisjunction(values: readonly string[], locale: string): string {
  const ListFormat = (Intl as { ListFormat?: new (locale?: string, options?: { type: 'disjunction' }) => { format(items: readonly string[]): string } }).ListFormat;
  return ListFormat === undefined ? values.join(', ') : new ListFormat(locale, { type: 'disjunction' }).format(values);
}
