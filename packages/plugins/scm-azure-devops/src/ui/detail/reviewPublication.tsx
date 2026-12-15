import * as React from 'react';
import type { PluginUiActionControlController } from '@happier-dev/plugin-sdk/ui';
import {
  buildReviewPublicationSummaryV1,
  serializeReviewPublicationSummaryForForgeV1,
  type ReviewCommentPublicationVerdictV1,
} from '@happier-dev/plugin-sdk/reviews';
import {
  Banner,
  Button,
  Form,
  Row,
  Stack,
  Status,
  Text,
  Action,
  projectPluginActionControlExecutionV1,
  useHappierReviewPublicationEvidence,
  useReviewCommentProposalsForEntry,
  usePluginTranslation,
  useReviewPublicationSelection,
  reviewPublicationBlockedReason,
  reviewPublicationFindingTitle,
  type PluginActionExecution,
  type ReviewCommentProposalWithBodyV1,
  type PluginTranslate,
} from '@happier-dev/plugin-ui';
import {
  describeTriageSourceFailureV1 as failureDescription,
  isTriageSourceConnectedAccountInstanceV1,
  type TriageDetailSurfaceInputV1,
} from '@happier-dev/triage-protocol/v1';
import {
  completeTriagePostMutationIfNeeded,
  useTriagePostMutationCompletion,
  useTriageReviewPublicationDraftV1,
} from '@happier-dev/triage-sources/ui';

import { AZURE_DEVOPS_PLUGIN_ID } from '../../azureDevopsContracts.js';
import { AZURE_DEVOPS_TRIAGE_CONTRIBUTION_ID } from '../../triage/descriptor.js';
import { AZURE_DEVOPS_TRIAGE_MUTATION_ACTION_IDS } from '../../triage/mutationActions.js';
import {
  AzureReviewPublicationResultV1Schema,
  AzureSubmitReviewInputV1Schema,
  AzureThreadCommentCreateInputV1Schema,
  AzureThreadReplyInputV1Schema,
  type AzureReviewPublicationResultV1,
  type AzureSubmitReviewInputV1,
  type AzureThreadCommentCreateInputV1,
  type AzureThreadReplyInputV1,
} from '../../triage/mutations/contracts.js';
import type { AzureProjectedThreadRowV1 } from '../../triage/detail/projection.js';

function localRefOf(input: TriageDetailSurfaceInputV1) {
  return {
    kindId: input.observation.entryRef.kindId,
    collisionScope: input.observation.entryRef.collisionScope,
    entryId: input.observation.entryRef.entryId,
  };
}

function publicationTargetOf(
  input: TriageDetailSurfaceInputV1,
  subtarget: Readonly<{ kindId: 'review-thread'; targetId: string }> | null = null,
) {
  if (!isTriageSourceConnectedAccountInstanceV1(input.instance)) return null;
  return {
    providerId: 'azure-devops',
    configuredAccountId: input.instance.binding.account.accountId,
    entryRef: {
      sourceId: `${AZURE_DEVOPS_PLUGIN_ID}/${AZURE_DEVOPS_TRIAGE_CONTRIBUTION_ID}`,
      kindId: input.observation.entryRef.kindId,
      collisionScope: input.observation.entryRef.collisionScope,
      entryId: input.observation.entryRef.entryId,
    },
    subtarget,
  };
}

function publicationEntries(proposals: readonly ReviewCommentProposalWithBodyV1[]) {
  return proposals.map((proposal) => ({
    happierCommentId: proposal.id,
    expectedServerRevision: proposal.serverRevision,
    anchor: proposal.anchor,
    snapshot: proposal.snapshot,
    body: proposal.body,
  }));
}

function mutationTargetOf(input: TriageDetailSurfaceInputV1) {
  return {
    v: 1 as const,
    instance: input.instance,
    localRef: localRefOf(input),
    routingToken: input.observation.locator.routingToken,
  };
}

export function buildAzureSubmitReviewInputV1(
  input: TriageDetailSurfaceInputV1,
  proposals: readonly ReviewCommentProposalWithBodyV1[],
  verdict: ReviewCommentPublicationVerdictV1 | null,
): AzureSubmitReviewInputV1 | null {
  const revision = input.observation.snapshot.reviewRevision;
  if (revision === undefined) return null;
  const parsed = AzureSubmitReviewInputV1Schema.safeParse({
    ...mutationTargetOf(input),
    publicationPlan: {
      target: publicationTargetOf(input),
      baseRevision: revision.baseSha,
      headRevision: revision.headSha,
      entries: publicationEntries(proposals),
      verdict,
    },
  });
  return parsed.success ? parsed.data : null;
}

export function buildAzureThreadCommentCreateInputV1(
  input: TriageDetailSurfaceInputV1,
  proposal: ReviewCommentProposalWithBodyV1,
): AzureThreadCommentCreateInputV1 | null {
  const revision = input.observation.snapshot.reviewRevision;
  if (revision === undefined) return null;
  const parsed = AzureThreadCommentCreateInputV1Schema.safeParse({
    ...mutationTargetOf(input),
    publicationPlan: {
      target: publicationTargetOf(input),
      baseRevision: revision.baseSha,
      headRevision: revision.headSha,
      entries: publicationEntries([proposal]),
      verdict: null,
    },
  });
  return parsed.success ? parsed.data : null;
}

export function buildAzureThreadReplyInputV1(
  input: TriageDetailSurfaceInputV1,
  proposal: ReviewCommentProposalWithBodyV1,
  threadId: string,
  parentCommentId: string,
): AzureThreadReplyInputV1 | null {
  const parsed = AzureThreadReplyInputV1Schema.safeParse({
    ...mutationTargetOf(input),
    threadId: Number(threadId),
    parentCommentId: Number(parentCommentId),
    publicationPlan: {
      target: publicationTargetOf(input, {
        kindId: 'review-thread',
        targetId: threadId,
      }),
      baseRevision: null,
      headRevision: null,
      entries: publicationEntries([proposal]),
      verdict: null,
    },
  });
  return parsed.success ? parsed.data : null;
}

function publicationMayHaveChanged(execution: PluginActionExecution<unknown>): boolean {
  if (execution.status !== 'success') return false;
  const parsed = AzureReviewPublicationResultV1Schema.safeParse(execution.result);
  // A success envelope with an unreadable provider result cannot prove that no remote effect
  // happened. Re-observe the target just as we do for an explicit uncertain result.
  if (!parsed.success) return true;
  if (parsed.data.kind !== 'settled') return false;
  const effects = parsed.data.publication.entries.map((entry) => entry.outcome);
  const verdict = 'outcome' in parsed.data.publication.verdict
    ? parsed.data.publication.verdict.outcome
    : null;
  return effects.some((effect) => effect.kind === 'published' || effect.kind === 'uncertain')
    || verdict?.kind === 'published'
    || verdict?.kind === 'uncertain'
    // For Azure's compound verdict, a failed markerless vote can still follow a confirmed,
    // user-visible summary thread. The canonical verdict result preserves that thread reference.
    || (verdict !== null && 'externalRef' in verdict && verdict.externalRef !== undefined);
}

function publicationRequiresReload(execution: PluginActionExecution<unknown>): boolean {
  if (execution.status === 'outcomeUnknown') return true;
  if (execution.status !== 'success') return false;
  const parsed = AzureReviewPublicationResultV1Schema.safeParse(execution.result);
  if (!parsed.success) return true;
  if (parsed.data.kind !== 'settled') return false;
  return parsed.data.publication.entries.some((entry) => entry.outcome.kind === 'uncertain')
    || ('outcome' in parsed.data.publication.verdict
      && parsed.data.publication.verdict.outcome.kind === 'uncertain');
}

function PublicationOutcome({ execution }: Readonly<{
  execution: PluginActionExecution<unknown>;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  if (execution.status === 'idle' || execution.status === 'pending') return null;
  if (execution.status === 'outcomeUnknown') {
    return <Banner tone="warning" title={text('plugins.azureDevops.ui.publication.unknown', 'Publication outcome unknown')} description={text('plugins.azureDevops.ui.publication.unknown.description', 'Reload the pull request before deciding whether to try again.')} />;
  }
  if (execution.status === 'error') {
    return <Banner tone="danger" title={text('plugins.azureDevops.ui.publication.failed', 'Review publication did not complete')} />;
  }
  const parsed = AzureReviewPublicationResultV1Schema.safeParse(execution.result);
  if (!parsed.success) {
    return <Banner tone="danger" title={text('plugins.azureDevops.ui.publication.unreadable', 'This build could not read what Azure DevOps answered.')} />;
  }
  return <PublicationResult result={parsed.data} text={text} />;
}

function PublicationResult({ result, text }: Readonly<{
  result: AzureReviewPublicationResultV1;
  text: PluginTranslate;
}>): React.ReactElement {
  if (result.kind === 'rejected') {
    const title = result.reason === 'base-advanced' || result.reason === 'head-advanced'
      ? text('plugins.azureDevops.ui.publication.stale', 'Nothing was published because the pull request changed.')
      : result.reason === 'unsupported-anchor'
        ? text('plugins.azureDevops.ui.publication.unsupportedAnchor', 'Nothing was published because Azure DevOps cannot place one of these comments safely.')
        : result.reason === 'thread-not-found'
          ? text('plugins.azureDevops.ui.publication.threadMissing', 'Nothing was published because this thread no longer exists.')
          : text('plugins.azureDevops.ui.publication.rejected', 'Nothing was published because the review no longer passed its preflight checks.');
    return (
      <Banner
        tone="warning"
        title={title}
        {...(result.failure === undefined
          ? {}
          : { description: failureDescription(result.failure, '', text) })}
      />
    );
  }
  const outcomes = result.publication.entries.map((entry) => entry.outcome);
  const published = outcomes.filter((outcome) => outcome.kind === 'published').length;
  const uncertain = outcomes.filter((outcome) => outcome.kind === 'uncertain').length;
  const failed = outcomes.filter((outcome) => outcome.kind === 'failed').length;
  const skipped = outcomes.filter((outcome) => outcome.kind === 'skippedPriorFailure').length;
  const verdict = 'outcome' in result.publication.verdict
    ? result.publication.verdict.outcome.kind
    : 'notRequested';
  const verdictSummaryPublished = 'outcome' in result.publication.verdict
    && 'externalRef' in result.publication.verdict.outcome
    && result.publication.verdict.outcome.externalRef !== undefined
    && result.publication.verdict.outcome.kind !== 'published';
  const complete = published === outcomes.length
    && uncertain === 0
    && failed === 0
    && (verdict === 'published' || verdict === 'notRequested');
  const counts = text(
    'plugins.azureDevops.ui.publication.result',
    '{published}/{total} comments published; {uncertain} unconfirmed; {failed} failed; {skipped} not attempted. Verdict: {verdict}.',
    { published, total: outcomes.length, uncertain, failed, skipped, verdict },
  );
  const detail = verdictSummaryPublished
    ? `${counts} ${text('plugins.azureDevops.ui.publication.summaryPublished', 'The review summary was published.')}`
    : counts;
  return (
    <Banner
      tone={complete ? 'secondary' : 'warning'}
      title={complete
        ? text('plugins.azureDevops.ui.publication.complete', 'Review published')
        : uncertain > 0 || verdict === 'uncertain'
          ? text('plugins.azureDevops.ui.publication.unknown', 'Publication outcome unknown')
          : text('plugins.azureDevops.ui.publication.partial', 'Review partially published')}
      description={result.failure === undefined
        ? detail
        : `${detail} ${failureDescription(result.failure, '', text)}`.trim()}
    />
  );
}

const VERDICTS = Object.freeze(['none', 'comment', 'approve', 'requestChanges'] as const);
type VerdictChoice = (typeof VERDICTS)[number];

export function AzureReviewPublicationControls({ input }: Readonly<{
  input: TriageDetailSurfaceInputV1;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const proposals = useReviewCommentProposalsForEntry({
    reviewId: input.admittedReview?.reviewId,
    linkedSessionIds: input.linkedSessions.map((session) => session.sessionId),
    entry: { kind: 'pullRequest', url: input.observation.locator.webUrl },
  });
  const completion = useTriagePostMutationCompletion();
  const [submitExecution, setSubmitExecution] = React.useState<PluginActionExecution<unknown>>({ status: 'idle' });
  const [createExecution, setCreateExecution] = React.useState<PluginActionExecution<unknown>>({ status: 'idle' });
  // The shared publication owner decides the default selection and keeps the person's choices across pages.
  const [selectedIds, setSelectedIds] = useReviewPublicationSelection(proposals.proposals);
  const [verdict, setVerdict] = React.useState<VerdictChoice>('none');
  const [summary, setSummary] = React.useState('');
  const [includeWalkthrough, setIncludeWalkthrough] = React.useState(true);
  const headRevision = input.observation.snapshot.reviewRevision?.headSha;
  const { quality, range, walkthrough, blockedReason } = useHappierReviewPublicationEvidence(
    input.admittedReview?.reviewId, input.admittedReview?.roundOrdinal, headRevision,
  );
  const verdictBlocked = verdict === 'none' ? undefined : blockedReason;
  const verdictOptions = React.useMemo(() => VERDICTS.map((value) => ({
    value,
    label: value === 'none' ? text('plugins.azureDevops.ui.publication.verdict.none', 'No verdict')
      : value === 'requestChanges' ? text('plugins.azureDevops.ui.publication.verdict.requestChanges', 'Request changes')
        : value === 'approve' ? text('plugins.azureDevops.ui.publication.verdict.approve', 'Approve')
          : text('plugins.azureDevops.ui.publication.verdict.comment', 'Comment'),
  })), [text]);
  const draftFindings = React.useMemo(
    () => proposals.proposals.map((proposal) => ({ id: proposal.id, title: reviewPublicationFindingTitle(proposal) })),
    [proposals.proposals],
  );
  const draftSelection = React.useMemo(
    () => ({ findings: draftFindings, selectedIds, setSelectedIds }),
    [draftFindings, selectedIds, setSelectedIds],
  );
  const walkthroughOffered = verdict !== 'none' && (walkthrough?.length ?? 0) > 0;
  const draftWalkthrough = React.useMemo(
    () => walkthroughOffered ? { included: includeWalkthrough, setIncluded: setIncludeWalkthrough } : null,
    [includeWalkthrough, walkthroughOffered],
  );
  const draft = useTriageReviewPublicationDraftV1({
    continuation: { title: text('plugins.triage.detailStory.showMore', 'Read more'),
      pending: proposals.status === 'loading', loadMore: proposals.loadMore }, selection: draftSelection, walkthrough: draftWalkthrough, verdictOptions, setVerdict, setSummary,
  });
  const selected = React.useMemo(() => {
    if (selectedIds.length === 0) return [];
    const idSet = new Set(selectedIds);
    return proposals.proposals.filter((proposal) => idSet.has(proposal.id));
  }, [proposals.proposals, selectedIds]);
  const body = summary.trim();
  const selectedFindings = React.useMemo(
    () => selected.flatMap((proposal) => proposal.finding ? [{ ...proposal.finding, happierCommentId: proposal.id }] : []),
    [selected],
  );
  // Validate the invariant target/entries/revision once per selection/verdict change — never per Summary keystroke.
  const baseSubmitValid = React.useMemo(
    () => buildAzureSubmitReviewInputV1(input, selected, verdict === 'none' ? null : { kind: verdict, body: 'summary' }) !== null,
    [input, selected, verdict],
  );
  // Mirrors the public Reviews routing owner: file-scoped proposals stay provider-preflighted;
  // anything without a file belongs in the real user-authored verdict summary.
  const selectedRequiresVerdict = React.useMemo(
    () => selected.some((proposal) => !('filePath' in proposal.anchor)),
    [selected],
  );
  const createPayload = React.useMemo(
    () => (selected.length === 1 ? buildAzureThreadCommentCreateInputV1(input, selected[0]!) : null),
    [input, selected],
  );
  const submitControl: PluginUiActionControlController = {
    prepare() {
      if (!baseSubmitValid || verdictBlocked) return null;
      // The shared summary formatter: the person's words, the findings it posts and the round's evidence.
      const verdictValue: ReviewCommentPublicationVerdictV1 | null = verdict === 'none' || body === '' || !headRevision
        ? null
        : { kind: verdict, body: serializeReviewPublicationSummaryForForgeV1(buildReviewPublicationSummaryV1({
          verdict: { kind: verdict, body },
          headRevision,
          findings: selectedFindings,
          reviewId: input.admittedReview?.reviewId,
          quality,
          range,
          walkthrough: includeWalkthrough ? walkthrough : undefined,
        })) };
      const submitPayload = buildAzureSubmitReviewInputV1(input, selected, verdictValue);
      if (submitPayload === null) return null;
      setSubmitExecution({ status: 'pending' });
      return { input: submitPayload };
    },
    onSettled(execution) {
      const settled = projectPluginActionControlExecutionV1(execution, text);
      setSubmitExecution(settled);
      void completeTriagePostMutationIfNeeded(completion, settled, publicationMayHaveChanged);
    },
  };
  const createControl: PluginUiActionControlController = {
    prepare() {
      if (createPayload === null) return null;
      setCreateExecution({ status: 'pending' });
      return { input: createPayload };
    },
    onSettled(execution) {
      const settled = projectPluginActionControlExecutionV1(execution, text);
      setCreateExecution(settled);
      void completeTriagePostMutationIfNeeded(completion, settled, publicationMayHaveChanged);
    },
  };
  const verdictNeedsBody = verdict !== 'none' && body === '';
  return (
    <Stack gap="small">
      <Text variant="label" valueKey="plugins.azureDevops.ui.publication.title" fallback="Publish review" />
      {proposals.status === 'loading' ? <Status tone="muted" label={text('plugins.azureDevops.ui.publication.loading', 'Reading proposed review comments…')} /> : null}
      {proposals.status === 'failed' ? <Banner tone="danger" title={text('plugins.azureDevops.ui.publication.proposalsFailed', 'Proposed review comments are unavailable')} /> : null}
      {proposals.status === 'ready' && proposals.proposals.length === 0 ? <Status tone="muted" label={text('plugins.azureDevops.ui.publication.empty', 'No proposed review comment is linked to this pull request yet.')} /> : null}
      {proposals.loadMore === undefined || draft.loadMore === undefined ? null : (
        <Button title={text('plugins.triage.detailStory.showMore', 'Read more')}
          variant="secondary" busy={proposals.status === 'loading'} onPress={draft.loadMore} />
      )}
      {proposals.proposals.length === 0 ? null : (
        <Form.Select
          label={text('plugins.azureDevops.ui.publication.comments', 'Review comments')}
          options={proposals.proposals.map((proposal) => ({ value: proposal.id, label: proposal.body }))}
          value={selectedIds}
          multiple
          onChange={(value) => {
            if (Array.isArray(value)) draft.setSelectedIds(value.filter((item): item is string => typeof item === 'string'));
          }}
        />
      )}
      <Form.Select
        label={text('plugins.azureDevops.ui.publication.verdict', 'Review verdict')}
        options={verdictOptions}
        value={verdict}
        onChange={(value) => {
          if (typeof value === 'string') draft.setVerdict(value);
        }}
      />
      <Form.TextField label={text('plugins.azureDevops.ui.publication.summary', 'Review summary')} value={summary} onChange={setSummary} />
      {walkthroughOffered ? (
        <Form.Toggle
          label={text('happier.plugin-ui.reviewPublication.includeWalkthrough', 'Include the walkthrough')}
          value={includeWalkthrough}
          onChange={draft.setWalkthroughIncluded}
        />
      ) : null}
      {verdictNeedsBody ? <Text variant="micro" tone="warning" valueKey="plugins.azureDevops.ui.publication.summaryRequired" fallback="Add a summary before publishing this verdict." /> : null}
      {verdictBlocked ? <Text variant="micro" tone="warning" value={reviewPublicationBlockedReason(text, verdictBlocked, 'Azure DevOps')} /> : null}
      {selectedRequiresVerdict && verdict === 'none' ? (
        <Text
          variant="micro"
          tone="warning"
          valueKey="plugins.azureDevops.ui.publication.diffLessNeedsVerdict"
          fallback="Submitting comments without a file as a review requires a verdict and summary."
        />
      ) : null}
      <Row gap="small">
        <Action.Control title={text('plugins.azureDevops.ui.publication.submit', 'Submit review')} variant="primary" disabled={!baseSubmitValid || Boolean(verdictBlocked) || verdictNeedsBody || (selectedRequiresVerdict && verdict === 'none') || publicationRequiresReload(submitExecution)} action={{ pluginId: AZURE_DEVOPS_PLUGIN_ID, localId: AZURE_DEVOPS_TRIAGE_MUTATION_ACTION_IDS.submitReview }} controller={submitControl} />
        <Action.Control title={text('plugins.azureDevops.ui.publication.createThread', 'Publish as new thread')} variant="secondary" disabled={createPayload === null || publicationRequiresReload(createExecution)} action={{ pluginId: AZURE_DEVOPS_PLUGIN_ID, localId: AZURE_DEVOPS_TRIAGE_MUTATION_ACTION_IDS.threadCommentCreate }} controller={createControl} />
      </Row>
      <PublicationOutcome execution={submitExecution} />
      <PublicationOutcome execution={createExecution} />
    </Stack>
  );
}

export function AzureThreadReplyPublicationControl({ input, thread }: Readonly<{
  input: TriageDetailSurfaceInputV1;
  thread: AzureProjectedThreadRowV1;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const proposals = useReviewCommentProposalsForEntry({
    reviewId: input.admittedReview?.reviewId,
    linkedSessionIds: input.linkedSessions.map((session) => session.sessionId),
    entry: { kind: 'pullRequest', url: input.observation.locator.webUrl },
  });
  const completion = useTriagePostMutationCompletion();
  const [replyExecution, setReplyExecution] = React.useState<PluginActionExecution<unknown>>({ status: 'idle' });
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const selected = proposals.proposals.find((proposal) => proposal.id === selectedId) ?? null;
  const parent = thread.comments.at(-1);
  const payload = selected === null || parent === undefined
    ? null
    : buildAzureThreadReplyInputV1(input, selected, thread.id, parent.id);
  return (
    <Stack gap="small">
      <Text variant="label" valueKey="plugins.azureDevops.ui.publication.reply.title" fallback="Publish a proposed reply" />
      {proposals.status === 'loading' ? <Status tone="muted" label={text('plugins.azureDevops.ui.publication.loading', 'Reading proposed review comments…')} /> : null}
      {proposals.status === 'failed' ? <Banner tone="danger" title={text('plugins.azureDevops.ui.publication.proposalsFailed', 'Proposed review comments are unavailable')} /> : null}
      {proposals.proposals.length > 0 ? (
        <Form.Select
          label={text('plugins.azureDevops.ui.publication.reply.proposal', 'Proposed reply')}
          options={proposals.proposals.map((proposal) => ({ value: proposal.id, label: proposal.body }))}
          {...(selectedId === null ? {} : { value: selectedId })}
          onChange={(value) => setSelectedId(typeof value === 'string' ? value : null)}
        />
      ) : null}
      <Action.Control
        title={text('plugins.azureDevops.ui.publication.reply.publish', 'Publish reply')}
        variant="secondary"
        disabled={payload === null || publicationRequiresReload(replyExecution)}
        action={{ pluginId: AZURE_DEVOPS_PLUGIN_ID, localId: AZURE_DEVOPS_TRIAGE_MUTATION_ACTION_IDS.threadReply }}
        controller={{
          prepare() {
            if (payload === null) return null;
            setReplyExecution({ status: 'pending' });
            return { input: payload };
          },
          onSettled(execution) {
            const settled = projectPluginActionControlExecutionV1(execution, text);
            setReplyExecution(settled);
            void completeTriagePostMutationIfNeeded(completion, settled, publicationMayHaveChanged);
          },
        }}
      />
      <PublicationOutcome execution={replyExecution} />
    </Stack>
  );
}
