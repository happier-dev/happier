/** ChatGPT service identity shared by the producer and native account receivers. */
import { OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';

export { OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE };

export const CODEX_CLOUD_ORIGIN = 'https://codex-cloud-backend.chatgpt.com';
export const CODEX_CLOUD_ENVIRONMENT_ACTION = {
  pluginId: OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE.pluginId,
  localId: 'cloud-environments',
  fieldPath: 'savedEnvironment',
} as const;
