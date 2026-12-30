import * as React from 'react';
import { buildReviewCommentPublicationEntryV1 } from '@happier-dev/plugin-sdk/reviews';
import {
  Action,
  Form,
  Stack,
  Text,
  usePluginTheme,
  usePluginTranslation,
  type PluginActionExecution,
  type PluginTranslate,
  type ReviewCommentProposalReadV1,
  type ReviewCommentProposalWithBodyV1,
} from '@happier-dev/plugin-ui';
import {
  isTriageSourceConnectedAccountInstanceV1,
  type TriageDetailSurfaceInputV1,
} from '@happier-dev/triage-protocol/v1';
import {
  TriageReviewProposalReadState,
  TriageReviewPublicationStep,
  useTriageReviewPublicationActionV1,
  useTriageReviewPublicationFormV1,
  type TriageReviewPublicationAnswerV1,
  type TriageReviewPublicationContentV1,
} from '@happier-dev/triage-sources/ui';

import {
  GITLAB_PLUGIN_ID,
  GITLAB_TRIAGE_MUTATION_ACTION_IDS,
} from '../../triage/contribution.js';
import {
  GitlabIssueCommentInputV1Schema,
  GitlabMergeRequestReviewCommentCreateInputV1Schema,
  GitlabMergeRequestReviewPublicationInputV1Schema,
  GitlabMergeRequestThreadReplyInputV1Schema,
  GitlabReviewPublicationResultV1Schema,
  type GitlabMergeRequestReviewPublicationInputV1,
} from '../../triage/mutations/contracts.js';

export type GitlabStringReviewProposalV1 = ReviewCommentProposalWithBodyV1;
export type GitlabReviewProposalReadV1 = ReviewCommentProposalReadV1;

function localRefOf(input: TriageDetailSurfaceInputV1) {
  return {
    kindId: input.observation.entryRef.kindId,
    collisionScope: input.observation.entryRef.collisionScope,
    entryId: input.observation.entryRef.entryId,
  };
}

function publicationTargetOf(
  input: TriageDetailSurfaceInputV1,
  subtarget: null | Readonly<{ kindId: 'review-thread'; targetId: string }>,
) {
  if (!isTriageSourceConnectedAccountInstanceV1(input.instance)) return null;
  return {
    providerId: 'gitlab',
    configuredAccountId: input.instance.binding.account.accountId,
    entryRef: {
      sourceId: `${GITLAB_PLUGIN_ID}/gitlab-forge`,
      kindId: input.observation.entryRef.kindId,
      collisionScope: input.observation.entryRef.collisionScope,
      entryId: input.observation.entryRef.entryId,
    },
    subtarget,
  };
}

function mutationTargetOf(input: TriageDetailSurfaceInputV1) {
  return {
    v: 1 as const,
    instance: input.instance,
    localRef: localRefOf(input),
    routingToken: input.observation.locator.routingToken,
  };
}

export function buildGitlabMergeRequestReviewPublicationInputV1(
  input: TriageDetailSurfaceInputV1,
  proposals: readonly GitlabStringReviewProposalV1[],
  verdict: GitlabMergeRequestReviewPublicationInputV1['publicationPlan']['verdict'],
  acknowledgedPreexistingDraftIds?: readonly string[],
) {
  const revision = input.observation.snapshot.reviewRevision;
  if (revision === undefined || (proposals.length === 0 && verdict === null)) return null;
  const parsed = GitlabMergeRequestReviewPublicationInputV1Schema.safeParse({
    ...mutationTargetOf(input),
    publicationPlan: {
      target: publicationTargetOf(input, null),
      baseRevision: revision.baseSha,
      headRevision: revision.headSha,
      entries: proposals.map(buildReviewCommentPublicationEntryV1),
      verdict,
    },
    ...(acknowledgedPreexistingDraftIds === undefined
      ? {}
      : { acknowledgedPreexistingDraftIds }),
  });
  return parsed.success ? parsed.data : null;
}

export function buildGitlabMergeRequestReviewCommentCreateInputV1(
  input: TriageDetailSurfaceInputV1,
  proposal: GitlabStringReviewProposalV1,
) {
  const revision = input.observation.snapshot.reviewRevision;
  if (revision === undefined) return null;
  const parsed = GitlabMergeRequestReviewCommentCreateInputV1Schema.safeParse({
    ...mutationTargetOf(input),
    publicationPlan: {
      target: publicationTargetOf(input, null),
      baseRevision: revision.baseSha,
      headRevision: revision.headSha,
      entries: [buildReviewCommentPublicationEntryV1(proposal)],
      verdict: null,
    },
  });
  return parsed.success ? parsed.data : null;
}

export function buildGitlabMergeRequestThreadReplyInputV1(
  input: TriageDetailSurfaceInputV1,
  proposal: GitlabStringReviewProposalV1,
  discussionId: string,
) {
  const parsed = GitlabMergeRequestThreadReplyInputV1Schema.safeParse({
    ...mutationTargetOf(input),
    discussionId,
    publicationPlan: {
      target: publicationTargetOf(input, { kindId: 'review-thread', targetId: discussionId }),
      baseRevision: null,
      headRevision: null,
      entries: [buildReviewCommentPublicationEntryV1(proposal)],
      verdict: null,
    },
  });
  return parsed.success ? parsed.data : null;
}

export function buildGitlabIssueCommentPublicationInputV1(
  input: TriageDetailSurfaceInputV1,
  proposal: GitlabStringReviewProposalV1,
) {
  const parsed = GitlabIssueCommentInputV1Schema.safeParse({
    ...mutationTargetOf(input),
    publicationPlan: {
      target: publicationTargetOf(input, null),
      baseRevision: null,
      headRevision: null,
      entries: [buildReviewCommentPublicationEntryV1(proposal)],
      verdict: null,
    },
  });
  return parsed.success ? parsed.data : null;
}

const buildPublicationInput = (input: TriageDetailSurfaceInputV1, content: TriageReviewPublicationContentV1) =>
  buildGitlabMergeRequestReviewPublicationInputV1(input, content.proposals, content.verdict);

function readPublicationAnswer(value: unknown, text: PluginTranslate): TriageReviewPublicationAnswerV1 | null {
  const parsed = GitlabReviewPublicationResultV1Schema.safeParse(value);
  if (!parsed.success) return null;
  const result = parsed.data;
  if (result.kind === 'settled') {
    return result.preexistingDraftCount === 0 ? result : { ...result, note: text(
      'plugins.gitlab.ui.publication.existingDraftsRemain',
      '{count} existing GitLab draft(s) remain unpublished.',
      { count: result.preexistingDraftCount },
    ).trim() };
  }
  switch (result.reason) {
    case 'preexisting_drafts':
      return {
        ...result,
        title: text('plugins.gitlab.ui.publication.preexistingDrafts', 'GitLab already has unpublished drafts on this merge request'),
        description: result.preexistingDraftCount === undefined
          ? text(
            'plugins.gitlab.ui.publication.preexistingDrafts.descriptionWithoutCount',
            'Happier left the existing drafts pending and published nothing. Continue only if you want to publish this Happier review without those drafts.',
          )
          : text(
            'plugins.gitlab.ui.publication.preexistingDrafts.description',
            'Happier left {count} existing draft(s) pending and published nothing. Continue only if you want to publish this Happier review without those drafts.',
            { count: result.preexistingDraftCount },
          ),
      };
    case 'base_advanced':
    case 'head_advanced':
    case 'start_advanced':
      return { ...result, title: text('plugins.gitlab.ui.publication.changed', 'Nothing was published because the merge request changed') };
    default:
      return result;
  }
}

/** The drafts GitLab found, which the person must decide about before a second press may publish. */
function readPreexistingDraftIds(execution: PluginActionExecution<unknown>): readonly string[] | null {
  const parsed = execution.status === 'success' ? GitlabReviewPublicationResultV1Schema.safeParse(execution.result) : null;
  return parsed?.success && parsed.data.kind === 'rejected' && parsed.data.reason === 'preexisting_drafts'
    ? parsed.data.preexistingDraftIds ?? null : null;
}

const SUBMIT_REVIEW_ACTION = Object.freeze({
  pluginId: GITLAB_PLUGIN_ID,
  localId: GITLAB_TRIAGE_MUTATION_ACTION_IDS.mergeRequestSubmitReview,
});

/** The merge request's Publish step, with GitLab's own second step for the drafts it already holds. */
export function GitlabMergeRequestPublicationControls({
  input,
  proposals,
  open,
  onOpenChange,
}: Readonly<{
  input: TriageDetailSurfaceInputV1;
  proposals: GitlabReviewProposalReadV1;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const [acknowledgement, setAcknowledgement] = React.useState<readonly string[] | null>(null);
  const form = useTriageReviewPublicationFormV1({
    input, proposals, open, onOpenChange, verdictRequired: false, buildInput: buildPublicationInput,
  });
  const action = useTriageReviewPublicationActionV1({
    forgeName: 'GitLab', readAnswer: readPublicationAnswer, onPublished: form.onPublished,
  });
  // The person accepted these drafts for this exact review; any change to it asks again.
  React.useEffect(() => {
    setAcknowledgement(null);
  }, [input.observation.snapshot.reviewRevision?.headSha, form.preview, form.selected, form.verdict]);
  const onSettled = (execution: PluginActionExecution<unknown>) => { setAcknowledgement(readPreexistingDraftIds(execution)); };
  return (
    <TriageReviewPublicationStep
      form={form}
      action={action}
      forgeName="GitLab"
      submit={{ action: SUBMIT_REVIEW_ACTION, onSettled }}
      testID="gitlab-review-publication"
      description={text('plugins.gitlab.ui.publication.description',
        'Publish proposed comments linked to this merge request. GitLab’s unrelated drafts stay pending.')}
      blocked={acknowledgement === null ? null : 'pendingDrafts'}
    >
      {acknowledgement === null || form.blocked !== null ? null : (
        <Action.Control
          title={text(
            'plugins.gitlab.ui.publication.continueWithoutDrafts',
            'Continue without publishing existing drafts',
          )}
          variant="secondary"
          action={SUBMIT_REVIEW_ACTION}
          controller={action.controllerFor(() => form.prepareInput((entry, content) =>
            buildGitlabMergeRequestReviewPublicationInputV1(entry, content.proposals, content.verdict, acknowledgement)), onSettled,
            form.verdict === 'none' ? undefined : form.verdict)}
        />
      )}
    </TriageReviewPublicationStep>
  );
}

/** What stands above Activity's first event, followed by the page's own pause between sections. */
export function GitlabActivityHeaderSection({ children }: Readonly<{ children: React.ReactNode }>): React.ReactElement {
  const theme = usePluginTheme();
  return <Stack gap="large" style={{ paddingBottom: theme.spacing.large }}>{children}</Stack>;
}

/** Whether the proposals' read has something to say on its own: it failed, or another page may hold one. */
function proposalReadSpeaks(read: GitlabReviewProposalReadV1): boolean {
  return read.status === 'failed' || read.loadMore !== undefined;
}

/** The proposed replies' read, said once above the conversations instead of in each of them. */
export function GitlabThreadReplyProposalNotice({ proposals }: Readonly<{
  proposals: GitlabReviewProposalReadV1;
}>): React.ReactElement | null {
  return proposalReadSpeaks(proposals) ? <TriageReviewProposalReadState read={proposals} /> : null;
}

/**
 * One proposed comment, chosen and published on its own. Without a proposal there is nothing to publish and no
 * control; what the last publication answered stays, because the proposal it posted leaves the list.
 */
function SingleProposalPublication({ proposals, buildInput, localId, title, selectLabel, publishTitle, variant, notice = null, section = false }: Readonly<{
  proposals: readonly GitlabStringReviewProposalV1[];
  buildInput: (proposal: GitlabStringReviewProposalV1) => ReturnType<
    typeof buildGitlabMergeRequestThreadReplyInputV1 | typeof buildGitlabIssueCommentPublicationInputV1
  >;
  localId: string;
  title: React.ReactElement;
  selectLabel: string;
  publishTitle: string;
  variant: 'primary' | 'secondary';
  /** What the proposals' read itself has to say here, shown without a proposal too. */
  notice?: React.ReactElement | null;
  /** It opens the Activity rather than closing a conversation. */
  section?: boolean;
}>): React.ReactElement | null {
  const [answered, setAnswered] = React.useState(false);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const action = useTriageReviewPublicationActionV1({
    forgeName: 'GitLab', readAnswer: readPublicationAnswer, onPublished: ({ complete }) => { if (complete) setSelectedId(null); },
  });
  const selected = proposals.find((proposal) => proposal.id === selectedId) ?? null;
  const payload = selected === null ? null : buildInput(selected);
  const offered = proposals.length > 0;
  if (!offered && !answered && notice === null) return null;
  const publication = (
    <Stack gap="small">
      {offered ? title : null}
      {notice}
      {offered ? (
        <Form.Select
          label={selectLabel}
          options={proposals.map((proposal) => ({ value: proposal.id, label: proposal.body }))}
          {...(selectedId === null ? {} : { value: selectedId })}
          onChange={(value) => setSelectedId(typeof value === 'string' ? value : null)}
        />
      ) : null}
      {offered ? (
        <Action.Control
          title={publishTitle}
          variant={variant}
          disabled={payload === null || action.mustReload}
          action={{ pluginId: GITLAB_PLUGIN_ID, localId }}
          controller={action.controllerFor(() => payload, () => setAnswered(true))}
        />
      ) : null}
      {offered || answered ? action.outcome : null}
    </Stack>
  );
  return section ? <GitlabActivityHeaderSection>{publication}</GitlabActivityHeaderSection> : publication;
}

export function GitlabThreadReplyPublicationControl({ input, discussionId, proposals }: Readonly<{
  input: TriageDetailSurfaceInputV1;
  discussionId: string;
  proposals: GitlabReviewProposalReadV1;
}>): React.ReactElement {
  const text = usePluginTranslation();
  return (
    <SingleProposalPublication
      proposals={proposals.proposals}
      buildInput={(proposal) => buildGitlabMergeRequestThreadReplyInputV1(input, proposal, discussionId)}
      localId={GITLAB_TRIAGE_MUTATION_ACTION_IDS.mergeRequestThreadReply}
      title={<Text variant="label" valueKey="plugins.gitlab.ui.publication.reply.title" fallback="Publish a proposed reply" />}
      selectLabel={text('plugins.gitlab.ui.publication.reply.proposal', 'Proposed reply')}
      publishTitle={text('plugins.gitlab.ui.publication.reply.publish', 'Publish reply')}
      variant="secondary"
    />
  );
}

export function GitlabIssueCommentPublicationControl({ input, proposals }: Readonly<{
  input: TriageDetailSurfaceInputV1;
  proposals: GitlabReviewProposalReadV1;
}>): React.ReactElement {
  const text = usePluginTranslation();
  return (
    <SingleProposalPublication
      proposals={proposals.proposals}
      buildInput={(proposal) => buildGitlabIssueCommentPublicationInputV1(input, proposal)}
      localId={GITLAB_TRIAGE_MUTATION_ACTION_IDS.issueComment}
      title={<Text variant="label" valueKey="plugins.gitlab.ui.publication.issue.title" fallback="Publish a proposed comment" />}
      notice={proposalReadSpeaks(proposals) ? <TriageReviewProposalReadState read={proposals} /> : null}
      section
      selectLabel={text('plugins.gitlab.ui.publication.issue.proposal', 'Proposed comment')}
      publishTitle={text('plugins.gitlab.ui.publication.issue.publish', 'Publish comment')}
      variant="primary"
    />
  );
}
