import { GITHUB_HOSTING_OPERATION_ACTIONS_V1 } from './actions/hosting.js';
import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import { githubAccountCredentialRuntime } from './auth/credentialMaterialization.js';
import { GITHUB_CONNECTED_ACCOUNT_ID } from './observations/githubProviderContracts.js';
import { GITHUB_ACCOUNT_TRIAGE_WRITE_ACTIONS_V1 } from './triage/accountWrites.js';
import { GITHUB_ACCOUNT_READ_ACTIONS } from './triage/readActions.js';
import { disposeGithubAccountRequestLifetimeV1 } from './observations/githubApiClient.js';
import { GITHUB_OVERVIEW_TARGET_ACTIONS_V1 } from './actions/overview.js';
import { GITHUB_PROJECT_READINESS_ACTIONS_V1 } from './actions/projectReadiness.js';
import { GITHUB_ACCOUNT_CI_ACTIONS_V1 } from './actions/contribution.js';
import { GITHUB_ACCOUNT_DEPLOYMENT_ACTIONS_V1 } from './actions/deploymentReviews.js';
import { GITHUB_ACCOUNT_RELEASE_ACTIONS_V1 } from './releases/contribution.js';
import { GITHUB_REPOSITORY_DIRECTORY_ACTIONS_V1 } from './repositories/directory.js';

export function activate(api: PluginAccountApi): () => void {
  const githubRequestLifetime = {};
  api.connectedAccounts.register(GITHUB_CONNECTED_ACCOUNT_ID, githubAccountCredentialRuntime);
  for (const [id, action] of Object.entries(GITHUB_HOSTING_OPERATION_ACTIONS_V1)) {
    api.actions.register(id, (input, context) => action.run!(input, context));
  }
  for (const [id, action] of Object.entries(GITHUB_ACCOUNT_READ_ACTIONS)) {
    api.actions.register(id, (input, context) => {
      const invocation = { ...context, githubRequestLifetime };
      return action.run(input, invocation);
    }, action.observeRead ? { observeRead: action.observeRead } : undefined);
  }
  for (const [id, action] of Object.entries({ ...GITHUB_OVERVIEW_TARGET_ACTIONS_V1, ...GITHUB_PROJECT_READINESS_ACTIONS_V1,
    ...GITHUB_REPOSITORY_DIRECTORY_ACTIONS_V1 })) {
    api.actions.register(id, (input, context) => action.run(input, { ...context, githubRequestLifetime }));
  }
  for (const [id, action] of Object.entries({ ...GITHUB_ACCOUNT_RELEASE_ACTIONS_V1, ...GITHUB_ACCOUNT_CI_ACTIONS_V1,
    ...GITHUB_ACCOUNT_DEPLOYMENT_ACTIONS_V1, ...GITHUB_ACCOUNT_TRIAGE_WRITE_ACTIONS_V1 })) {
    api.actions.register(id, (input, context) => {
      const invocation = { ...context, githubRequestLifetime };
      return action.run(input, invocation);
    }, action.observeRead ? { observeRead: action.observeRead } : undefined);
  }
  return () => disposeGithubAccountRequestLifetimeV1(githubRequestLifetime);
}
