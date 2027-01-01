import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';

export const GITHUB_COMMENT_CREATE_ACTION_LOCAL_ID_V1 = 'github/comment/create';
export const GITHUB_COMMENT_CREATE_ACTION_REF_V1 = {
  pluginId: GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId,
  localId: GITHUB_COMMENT_CREATE_ACTION_LOCAL_ID_V1,
} as const;
