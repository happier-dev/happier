/** Bundled forge Actions that consume the selected-comment publication transport. */
export const FORGE_REVIEW_PUBLICATION_ACTIONS_V1 = {
  github: {
    pluginId: 'happier.scm.forge.github',
    ids: {
      pullRequestSubmitReview: 'github/pull-request/submit-review',
      pullRequestReviewCommentCreate: 'github/pull-request/review-comment-create',
      pullRequestThreadReply: 'github/pull-request/thread-reply',
      issueComment: 'github/issue/comment',
    },
  },
  gitlab: {
    pluginId: 'happier.scm.forge.gitlab',
    ids: {
      mergeRequestSubmitReview: 'gitlab/merge-request/submit-review',
      mergeRequestReviewCommentCreate: 'gitlab/merge-request/review-comment-create',
      mergeRequestThreadReply: 'gitlab/merge-request/thread-reply',
      issueComment: 'gitlab/issue/comment',
    },
  },
  bitbucket: {
    pluginId: 'happier.scm.forge.bitbucket',
    ids: {
      submitReview: 'pull-request-submit-review',
      createReviewComment: 'pull-request-review-comment-create',
      replyToReviewComment: 'pull-request-thread-reply',
    },
  },
  azureDevOps: {
    pluginId: 'happier.scm.forge.azure-devops',
    ids: {
      submitReview: 'pull-request-submit-review',
      threadCommentCreate: 'pull-request-thread-comment-create',
      threadReply: 'pull-request-thread-reply',
    },
  },
} as const;
