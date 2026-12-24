import { isExternalTaskDiscussionId } from '@happier-dev/protocol/discussions/references';
import { SessionInputSourceSessionV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';

export const INTERNAL_DISCUSSION_REPLY_REQUIRED = 'discussion_internal_reply_required';
export const INTERNAL_DISCUSSION_REPLY_MESSAGE = 'Reply in the Internal Discussion.';

/** Caller-supplied Action operands never establish the Discussion origin. */
export function readActionSourceDiscussionId(source: unknown): string | undefined {
  if (source == null) return undefined;
  const parsed = SessionInputSourceSessionV1Schema.safeParse(source);
  return parsed.success ? parsed.data.discussionAddressing?.discussionId : undefined;
}

export async function blocksPublicProviderComment(
  discussionId: string | undefined,
  action: PluginContributionIdentityV1 | null,
): Promise<boolean> {
  return !!discussionId && isExternalTaskDiscussionId(discussionId) && action !== null
    && await isPublicProviderCommentAction(action);
}

/**
 * Use the provider-owned Action identities, including routes that publish review replies.
 * Only the Action's own provider is loaded: another one may be missing from this build.
 */
async function isPublicProviderCommentAction(action: PluginContributionIdentityV1): Promise<boolean> {
  const localId = action.localId;
  switch (action.pluginId) {
    case 'happier.scm.forge.github': {
      const { GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1: ids } = await import('@happier-dev/plugins-scm-github/manifest');
      return localId === ids.commentCreate || localId === ids.commentEdit || localId === ids.issueComment
        || localId === ids.pullRequestReviewCommentCreate || localId === ids.pullRequestThreadReply
        || localId === ids.pullRequestSubmitReview || localId === ids.pendingReviewCreate || localId === ids.pendingReviewSubmit;
    }
    case 'happier.scm.forge.gitlab': {
      const { GITLAB_TRIAGE_MUTATION_ACTION_IDS: ids } = await import('@happier-dev/plugins-scm-gitlab');
      return localId === ids.issueComment || localId === ids.mergeRequestSubmitReview
        || localId === ids.mergeRequestReviewCommentCreate || localId === ids.mergeRequestThreadReply;
    }
    case 'happier.scm.forge.bitbucket': {
      const { BITBUCKET_TRIAGE_MUTATION_ACTION_IDS: ids } = await import('@happier-dev/plugins-scm-bitbucket');
      return localId === ids.submitReview || localId === ids.createReviewComment || localId === ids.replyToReviewComment;
    }
    case 'happier.scm.forge.azure-devops': {
      const { AZURE_DEVOPS_TRIAGE_MUTATION_ACTION_IDS: ids } = await import('@happier-dev/plugins-scm-azure-devops');
      return localId === ids.submitReview || localId === ids.threadCommentCreate || localId === ids.threadReply;
    }
    case 'happier.linear': return localId === (await import('@happier-dev/plugins-linear')).LINEAR_ACTIONS.comment;
    case 'happier.jira': return localId === (await import('@happier-dev/plugins-jira')).JIRA_ACTIONS.comment;
    default: return false;
  }
}
