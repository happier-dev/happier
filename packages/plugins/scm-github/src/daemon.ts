import { githubPlugin } from './definition.js';

export { activate, activateAccount } from './activate.js';
export const { collectionMigrations } = githubPlugin;
export const readManifest = () => githubPlugin.manifest;
export * from './definition.js';
export * from './adapter.js';
export * from './pullRequests/authChain.js';
export * from './pullRequests/checkoutReference.js';
export * from './pullRequests/mapping.js';
export * from './pullRequests/restAdapter.js';
export * from './repositoryProvisioning/index.js';
export * from './remoteUrl.js';
export { GITHUB_REPOSITORY_DIRECTORY_ACTION_ID_V1, GithubRepositoryDirectoryInputV1Schema,
  GithubRepositoryDirectoryResultV1Schema } from './repositories/contracts.js';
export * from './webhookAction.js';
export { GITHUB_AUTOMATION_EVENT_LOCAL_IDS } from './githubAutomationEvents.js';
export { isGithubPullRequestChecksEvent, readGithubPullRequestChecksHead } from './observations/githubChecksSource.js';
export { prepareGithubPreviewSourceRead } from './observations/githubAutomationEventObserver.js';
export { parseGithubRepositorySourceConfig, readGithubCredentialRef } from './observations/githubProviderContracts.js';
export { readGithubManagedRepositoryHookSource, writeGithubManagedRepositoryWebhook } from './githubManagedRepositoryWebhook.js';
export * from './triage/securityAlerts/actionContracts.js';
export { GITHUB_CHECK_PUBLICATION_ACTION_IDS_V1, GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 } from './triage/contribution.js';
export { GithubCheckStatusResultV1Schema, GithubCheckCommentResultV1Schema } from './triage/mutations/contracts.js';
