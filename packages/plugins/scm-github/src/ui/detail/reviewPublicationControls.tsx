import * as React from 'react';
import {
  Action, Form, Stack, usePluginTranslation, useSurfaceContext, type PluginTranslate, type ReviewCommentProposalReadV1,
} from '@happier-dev/plugin-ui';
import { buildReviewCommentPublicationEntryV1, type ReviewCommentPublicationPlanV1 } from '@happier-dev/plugin-sdk/reviews';
import type { TriageDetailSurfaceInputV1 } from '@happier-dev/triage-protocol/v1';
import {
  TriageReviewProposalReadState, TriageReviewPublicationStep, useTriageReviewPublicationActionV1,
  useTriageReviewPublicationFormV1, type TriageReviewPublicationAnswerV1, type TriageReviewPublicationContentV1,
  type TriageReviewPublishedV1,
} from '@happier-dev/triage-sources/ui';
import { GITHUB_PLUGIN_ID } from '../../observations/githubProviderContracts.js';
import { GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1 } from '../../triage/contribution.js';
import {
  githubReviewPublicationCredential, GithubPullRequestReviewPublicationResultV1Schema,
} from '../../triage/mutations/contracts.js';
import type { GithubRepositoryCapabilitiesV1 } from '../../triage/capabilities.js';
import {
  buildGithubIssueCommentInputV1, buildGithubPullRequestTargetInputV1, buildGithubPullRequestThreadReplyInputV1,
  buildGithubPullRequestReviewPublicationInputV1,
} from './mutations.js';
import type { GithubReadStateV1 } from './panelState.js';
import { describeGithubWriteFailure, githubOperationCapabilityReason, UnavailableOperationWrite } from './writeFeedback.js';

const SUBMIT_REVIEW_ACTION = Object.freeze({
  pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestSubmitReview,
});

/** Whether the proposals' read has something to say on its own: it failed, or another page may hold one. */
function proposalReadSpeaks(read: ReviewCommentProposalReadV1): boolean {
  return read.status === 'failed' || read.loadMore !== undefined;
}

/** Whether an issue's publication has anything to show: a proposal to post, or a read with something to say. */
export function singleProposalPublicationApplies(read: ReviewCommentProposalReadV1): boolean {
  return read.proposals.length > 0 || proposalReadSpeaks(read);
}

/** The proposed replies' read, said once above the conversations instead of in each of them. */
export function GithubThreadReplyProposalNotice({ proposals }: Readonly<{
  proposals: ReviewCommentProposalReadV1;
}>): React.ReactElement | null {
  return proposalReadSpeaks(proposals) ? <TriageReviewProposalReadState read={proposals} /> : null;
}

function publicationPlan(
  input: TriageDetailSurfaceInputV1,
  subtarget: ReviewCommentPublicationPlanV1['target']['subtarget'],
  { baseRevision, headRevision, proposals, verdict }: Pick<TriageReviewPublicationContentV1, 'proposals' | 'verdict'>
    & Readonly<{ baseRevision: string | null; headRevision: string | null }>,
): ReviewCommentPublicationPlanV1 {
  const { kindId, collisionScope, entryId } = input.observation.entryRef;
  return {
    target: {
      providerId: 'github',
      ...githubReviewPublicationCredential(input.instance.binding),
      subtarget,
      entryRef: { sourceId: `${GITHUB_PLUGIN_ID}/github-forge`, kindId, collisionScope, entryId },
    },
    baseRevision,
    headRevision,
    entries: proposals.map(buildReviewCommentPublicationEntryV1),
    verdict,
  };
}

const buildReviewInput = (input: TriageDetailSurfaceInputV1, content: TriageReviewPublicationContentV1) =>
  buildGithubPullRequestTargetInputV1(input) === null
    ? null : buildGithubPullRequestReviewPublicationInputV1(input, publicationPlan(input, null, content));

function readPublicationAnswer(value: unknown): TriageReviewPublicationAnswerV1 | null {
  const parsed = GithubPullRequestReviewPublicationResultV1Schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** GitHub words its own rate limit and its refusal of a review on the person's own pull request. */
function useGithubPublicationAction(onPublished: (published: TriageReviewPublishedV1) => void) {
  const text: PluginTranslate = usePluginTranslation();
  const { locale } = useSurfaceContext();
  return useTriageReviewPublicationActionV1({
    forgeName: 'GitHub',
    readAnswer: readPublicationAnswer,
    describeFailure: (failure) => describeGithubWriteFailure(failure, text, locale, ''),
    onPublished,
  });
}

/**
 * Publishes exactly one already-canonical Review Comment. This is intentionally
 * fed by the consuming view’s public proposal reader: issue and thread writes
 * never invent project/comment identity and never mount another cache lifecycle.
 */
export function SingleProposalPublicationWrite({
  input,
  publicationProposals,
  kind,
  threadId,
  capabilities,
}: Readonly<{
  input: TriageDetailSurfaceInputV1;
  publicationProposals: ReviewCommentProposalReadV1;
  kind: 'issue-comment' | 'thread-reply';
  threadId?: string;
  capabilities: GithubReadStateV1<GithubRepositoryCapabilitiesV1>;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const { proposals, status: proposalRead } = publicationProposals;
  const [answered, setAnswered] = React.useState(false);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const action = useGithubPublicationAction(({ complete }) => { if (complete) setSelectedId(null); });
  React.useEffect(() => {
    if (proposalRead !== 'ready') return;
    setSelectedId((selected) => (
      selected !== null && proposals.some((proposal) => proposal.id === selected)
        ? selected
        : proposals[0]?.id ?? null
    ));
  }, [proposalRead, proposals]);

  const payload = React.useMemo(() => {
    const proposal = proposalRead === 'ready' ? proposals.find((candidate) => candidate.id === selectedId) : undefined;
    if (proposal === undefined || typeof proposal.body !== 'string') return null;
    const content = { baseRevision: null, headRevision: null, proposals: [proposal], verdict: null };
    return kind === 'thread-reply' && threadId !== undefined
      ? buildGithubPullRequestThreadReplyInputV1(
        input, publicationPlan(input, { kindId: 'review-thread', targetId: threadId }, content), threadId)
      : buildGithubIssueCommentInputV1(input, publicationPlan(input, null, content));
  }, [input, kind, proposalRead, proposals, selectedId, threadId]);
  const reply = kind === 'thread-reply';
  const title = reply ? 'Post selected reply' : 'Post selected issue comment';
  const titleKey = reply
    ? 'plugins.github.mutations.threadReply.confirmation.confirmLabel'
    : 'plugins.github.mutations.issueComment.confirmation.confirmLabel';
  const unavailable = githubOperationCapabilityReason(text, capabilities, reply ? 'pullRequestThreadReply' : 'issueComment');

  // Without a proposal there is nothing to post and no control. What the last post answered stays, because the
  // proposal it posted leaves the list; a conversation leaves the read's own state to the notice above them all.
  const offered = proposals.length > 0;
  if (reply && !offered) return answered ? <>{action.outcome}</> : null;
  return (
    <Stack gap="small">
      {reply ? null : <TriageReviewProposalReadState read={publicationProposals} />}
      {proposalRead === 'ready' && proposals.length > 0
        ? (
          <Form.Select
            label={text('plugins.github.ui.mutations.review.proposal', 'Review comment')}
            options={proposals.map((proposal) => ({
              value: proposal.id,
              label: typeof proposal.body === 'string' ? proposal.body : '',
            }))}
            {...(selectedId === null ? {} : { value: selectedId })}
            required
            onChange={(value) => { if (typeof value === 'string') setSelectedId(value); }}
          />
        )
        : null}
      {!offered ? null : unavailable !== null ? <UnavailableOperationWrite title={title} titleKey={titleKey} reason={unavailable} /> : <Action.Control
        action={{ pluginId: GITHUB_PLUGIN_ID, localId: reply
          ? GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestThreadReply : GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueComment }}
        controller={action.controllerFor(() => payload, () => setAnswered(true))} title={title} titleKey={titleKey} variant="secondary"
        disabled={payload === null || action.mustReload} />}
      {action.outcome}
    </Stack>
  );
}

/**
 * The pull request's Publish step. Closed, it is one entry row among the pull request's changes; open, its sheet
 * replaces them (`open` belongs to the section that hides them). It stays mounted either way, so the draft survives.
 */
export function PullRequestReviewPublicationWrite({ input, publicationProposals, capabilities, open, onOpenChange }: Readonly<{
  input: TriageDetailSurfaceInputV1;
  publicationProposals: ReviewCommentProposalReadV1;
  capabilities: GithubReadStateV1<GithubRepositoryCapabilitiesV1>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const form = useTriageReviewPublicationFormV1({
    input, proposals: publicationProposals, open, onOpenChange, verdictRequired: true, buildInput: buildReviewInput,
  });
  const action = useGithubPublicationAction(form.onPublished);
  const unavailable = githubOperationCapabilityReason(text, capabilities, 'pullRequestSubmitReview');
  return (
    <TriageReviewPublicationStep
      form={form}
      action={action}
      forgeName="GitHub"
      submit={unavailable === null ? { action: SUBMIT_REVIEW_ACTION }
        : { unavailable: <UnavailableOperationWrite title={form.publishTitle} reason={unavailable} variant="primary" /> }}
      testID="github-review-publication"
    />
  );
}
