
/** Action identity leaf: schema modules and the registry share these constants. */
export const MANAGED_GITHUB_APP_CLONE_SOURCES_LIST_ACTION_ID_V1 = 'identity.githubApps.cloneSources.list';
export const MANAGED_GITHUB_APP_ACTION_IDS_V1 = [
  'identity.githubApps.list',
  MANAGED_GITHUB_APP_CLONE_SOURCES_LIST_ACTION_ID_V1,
  'identity.githubApps.create',
  'identity.githubApps.manifestSetup.start',
  'identity.githubApps.update',
  'identity.githubApps.verifyInstallation',
  'identity.githubApps.remove',
] as const;

export const GITHUB_CHANNEL_ACTION_IDS = Object.freeze({
  setup: 'github/prepare-repository',
  connectionTest: 'github/inspect-connection',
  endpointResolve: 'github/choose-thread',
  principalResolve: 'github/inspect-principal',
  observationsPoll: 'github/read-comments',
  messageDeliver: 'github/create-comment',
});

export const GITHUB_WEBHOOK_ACTION_ID = 'github/accept-webhook';
export const GITHUB_WEBHOOK_COMMENT_PERMISSION_ACTION_ID = 'github/check-webhook-comment-permission';
