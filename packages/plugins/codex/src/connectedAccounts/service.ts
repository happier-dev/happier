/** ChatGPT service identity shared by the producer and native account receivers. */
import { OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';

export { OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE };

export function requiresExplicitCodexChatGptModel(input: Readonly<{
  usesChatGptAccount: boolean;
  hasExplicitModel: boolean;
}>): boolean {
  // App-server model/list can expose the startup provider's cached list.
  // This route has no model default verified for the selected ChatGPT account.
  return input.usesChatGptAccount && !input.hasExplicitModel;
}

export const CODEX_CLOUD_ORIGIN = 'https://codex-cloud-backend.chatgpt.com';
export const CODEX_CLOUD_ENVIRONMENT_ACTION = {
  pluginId: OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE.pluginId,
  localId: 'cloud-environments',
  fieldPath: 'savedEnvironment',
} as const;
