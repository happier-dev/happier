import * as React from 'react';
import { buildReviewCommentPublicationEntryV1, type ReviewCommentPublicationVerdictV1 } from '@happier-dev/plugin-sdk/reviews';
import {
  Action,
  Form,
  Stack,
  Text,
  usePluginTranslation,
  useReviewCommentProposalsForEntry,
  type PluginTranslate,
  type ReviewCommentProposalWithBodyV1,
} from '@happier-dev/plugin-ui';
import { isTriageSourceConnectedAccountInstanceV1, type TriageDetailSurfaceInputV1 } from '@happier-dev/triage-protocol/v1';
import {
  TriageReviewProposalReadState,
  TriageReviewPublicationStep,
  useTriageReviewPublicationActionV1,
  useTriageReviewPublicationFormV1,
  type TriageReviewPublicationAnswerV1,
  type TriageReviewPublicationContentV1,
} from '@happier-dev/triage-sources/ui';

import { AZURE_DEVOPS_PLUGIN_ID } from '../../azureDevopsContracts.js';
import { AZURE_DEVOPS_TRIAGE_CONTRIBUTION_ID } from '../../triage/descriptor.js';
import { AZURE_DEVOPS_TRIAGE_MUTATION_ACTION_IDS } from '../../triage/mutationActions.js';
import {
  AzureReviewPublicationResultV1Schema,
  AzureSubmitReviewInputV1Schema,
  AzureThreadCommentCreateInputV1Schema,
  AzureThreadReplyInputV1Schema,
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
      entries: proposals.map(buildReviewCommentPublicationEntryV1),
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
      entries: [buildReviewCommentPublicationEntryV1(proposal)],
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
      entries: [buildReviewCommentPublicationEntryV1(proposal)],
      verdict: null,
    },
  });
  return parsed.success ? parsed.data : null;
}

/**
 * Mirrors the public Reviews routing owner: file-scoped proposals stay provider-preflighted; anything without a file
 * belongs in the real user-authored verdict summary.
 */
function needsVerdict(proposals: readonly ReviewCommentProposalWithBodyV1[]): boolean {
  return proposals.some((proposal) => !('filePath' in proposal.anchor));
}

const buildPublicationInput = (input: TriageDetailSurfaceInputV1, content: TriageReviewPublicationContentV1) =>
  content.verdict === null && needsVerdict(content.proposals)
    ? null : buildAzureSubmitReviewInputV1(input, content.proposals, content.verdict);

const buildSingleThreadInput = (input: TriageDetailSurfaceInputV1, { proposals: [proposal] }: TriageReviewPublicationContentV1) =>
  proposal === undefined ? null : buildAzureThreadCommentCreateInputV1(input, proposal);

function readPublicationAnswer(value: unknown, text: PluginTranslate): TriageReviewPublicationAnswerV1 | null {
  const parsed = AzureReviewPublicationResultV1Schema.safeParse(value);
  if (!parsed.success) return null;
  if (parsed.data.kind === 'settled' && parsed.data.settlement === 'unrecorded') {
    return { ...parsed.data, unrecorded: {
      title: text('plugins.azureDevops.ui.publication.settlementUnrecorded', 'Published on Azure DevOps, but Happier could not record it.'),
      description: text('plugins.triage.publication.reload', 'Reload this entry before deciding whether to try again.'),
    } };
  }
  return parsed.data.kind === 'rejected' && parsed.data.reason === 'thread-not-found'
    ? { ...parsed.data, title: text('plugins.azureDevops.ui.publication.threadMissing', 'Nothing was published because this thread no longer exists.') }
    : parsed.data;
}

function useProposals(input: TriageDetailSurfaceInputV1) {
  return useReviewCommentProposalsForEntry({
    reviewId: input.admittedReview?.reviewId,
    linkedSessionIds: input.linkedSessions.map((session) => session.sessionId),
    entry: { kind: 'pullRequest', url: input.observation.locator.webUrl },
  });
}

/** The pull request's Publish step, with Azure DevOps' own way to post one comment as a new thread. */
export function AzureReviewPublicationControls({ input, open, onOpenChange }: Readonly<{
  input: TriageDetailSurfaceInputV1;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const form = useTriageReviewPublicationFormV1({
    input, proposals: useProposals(input), open, onOpenChange, verdictRequired: false,
    buildInput: buildPublicationInput, buildSingleComment: buildSingleThreadInput,
  });
  const action = useTriageReviewPublicationActionV1({
    forgeName: 'Azure DevOps', readAnswer: readPublicationAnswer, onPublished: form.onPublished,
  });
  return (
    <TriageReviewPublicationStep
      form={form}
      action={action}
      forgeName="Azure DevOps"
      submit={{ action: { pluginId: AZURE_DEVOPS_PLUGIN_ID, localId: AZURE_DEVOPS_TRIAGE_MUTATION_ACTION_IDS.submitReview } }}
      testID="azure-devops-review-publication"
      notices={form.verdict === 'none' && needsVerdict(form.selected)
        ? <Text variant="micro" tone="warning" valueKey="plugins.azureDevops.ui.publication.diffLessNeedsVerdict"
          fallback="Submitting comments without a file as a review requires a verdict and summary." /> : null}
      extraActions={<Action.Control title={text('plugins.azureDevops.ui.publication.createThread', 'Publish as new thread')}
        variant="secondary" disabled={form.singleComment === null || action.mustReload}
        action={{ pluginId: AZURE_DEVOPS_PLUGIN_ID, localId: AZURE_DEVOPS_TRIAGE_MUTATION_ACTION_IDS.threadCommentCreate }}
        controller={action.controllerFor(() => form.singleComment)} />}
    />
  );
}

export function AzureThreadReplyPublicationControl({ input, thread, onReplyPublished }: Readonly<{
  input: TriageDetailSurfaceInputV1;
  thread: AzureProjectedThreadRowV1;
  onReplyPublished: () => void;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const read = useProposals(input);
  const { proposals } = read;
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const action = useTriageReviewPublicationActionV1({
    forgeName: 'Azure DevOps',
    readAnswer: readPublicationAnswer,
    onPublished: ({ commentIds, complete }) => {
      if (complete) setSelectedId(null);
      if (commentIds.length > 0) onReplyPublished();
    },
  });
  const selected = proposals.find((proposal) => proposal.id === selectedId) ?? null;
  const parent = thread.comments.at(-1);
  const payload = selected === null || parent === undefined
    ? null
    : buildAzureThreadReplyInputV1(input, selected, thread.id, parent.id);
  return (
    <Stack gap="small">
      <Text variant="label" valueKey="plugins.azureDevops.ui.publication.reply.title" fallback="Publish a proposed reply" />
      <TriageReviewProposalReadState read={read} />
      {proposals.length > 0 ? (
        <Form.Select
          label={text('plugins.azureDevops.ui.publication.reply.proposal', 'Proposed reply')}
          options={proposals.map((proposal) => ({ value: proposal.id, label: proposal.body }))}
          {...(selectedId === null ? {} : { value: selectedId })}
          onChange={(value) => setSelectedId(typeof value === 'string' ? value : null)}
        />
      ) : null}
      <Action.Control
        title={text('plugins.azureDevops.ui.publication.reply.publish', 'Publish reply')}
        variant="secondary"
        disabled={payload === null || action.mustReload}
        action={{ pluginId: AZURE_DEVOPS_PLUGIN_ID, localId: AZURE_DEVOPS_TRIAGE_MUTATION_ACTION_IDS.threadReply }}
        controller={action.controllerFor(() => payload)}
      />
      {action.outcome}
    </Stack>
  );
}
