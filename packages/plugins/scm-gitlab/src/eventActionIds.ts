export const GITLAB_EVENT_LOCAL_IDS = {
  push: 'automation/repository-pushed-v1',
  merge: 'automation/pull-request-merged-v1',
  pullRequestLifecycle: 'automation/pull-request-lifecycle-v1',
} as const;

export const GITLAB_EVENT_ACTION_IDS = {
  setup: 'gitlab/setup-repository-event',
  webhook: 'gitlab/accept-webhook',
  webhookVersionRead: 'gitlab/read-webhook-version',
} as const;
