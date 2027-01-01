import { formatQualifiedPluginActionId } from '@happier-dev/plugin-sdk/actions';
import { GITHUB_PLUGIN_ID } from './observations/githubProviderContracts.js';

export const GITHUB_REGISTER_PUSH_WEBHOOK_LOCAL_ID = 'repository/register-push-webhook';
export const GITHUB_REGISTER_PUSH_WEBHOOK_ACTION_ID = formatQualifiedPluginActionId({
  pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_REGISTER_PUSH_WEBHOOK_LOCAL_ID,
});
