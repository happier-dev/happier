import { formatQualifiedPluginActionId } from '@happier-dev/plugin-sdk/actions';
import { GITLAB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';

export const GITLAB_REGISTER_PUSH_WEBHOOK_LOCAL_ID = 'repository/register-push-webhook';
export const GITLAB_REGISTER_PUSH_WEBHOOK_ACTION_ID = formatQualifiedPluginActionId({
  pluginId: GITLAB_CONNECTED_ACCOUNT_SERVICE.pluginId, localId: GITLAB_REGISTER_PUSH_WEBHOOK_LOCAL_ID,
});

export const GITLAB_READ_PUSH_WEBHOOK_SIGNING_LOCAL_ID = 'repository/read-push-webhook-signing';
export const GITLAB_READ_PUSH_WEBHOOK_SIGNING_ACTION_ID = formatQualifiedPluginActionId({
  pluginId: GITLAB_CONNECTED_ACCOUNT_SERVICE.pluginId, localId: GITLAB_READ_PUSH_WEBHOOK_SIGNING_LOCAL_ID,
});
