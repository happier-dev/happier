/** Id-only dependency: Action census construction must not evaluate Workflow schemas. */
export const WORKFLOW_DISCUSSION_ROUND_PROJECT_ACTION_ID_V1 = 'workflow.discussion.round.project';
export const WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1 = 'workflow.experiment.evaluate';
export const WORKFLOW_EFFECT_ACTION_IDS_V1 = ['webhooks.call', 'machines.command.run', WORKFLOW_DISCUSSION_ROUND_PROJECT_ACTION_ID_V1, WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1] as const;
export type WorkflowEffectActionIdV1 = typeof WORKFLOW_EFFECT_ACTION_IDS_V1[number];

export const TRIAGE_RESOLVE_RESOURCE_ACTION_ID_V1 = 'happier.triage/actions/entries/resolve-resource-v1';
export const TRIAGE_READ_ENTRY_DETAIL_ACTION_ID_V1 = 'happier.triage/actions/entries/read-detail-v1';

export const PULL_REQUEST_REVIEW_TRIAGE_ACTION_IDS = {
  resolve: TRIAGE_RESOLVE_RESOURCE_ACTION_ID_V1,
  reobserve: 'happier.triage/actions/entries/reobserve-v1',
  prepare: 'happier.triage/actions/entries/prepare-pull-request-review-v1',
  review: 'happier.triage/actions/sessions/start-pull-request-review-v1',
} as const;

export const GITHUB_CONVERSATION_COMMENT_CREATE_ACTION_ID_V1 = 'happier.scm.forge.github/actions/github/comment/create';
