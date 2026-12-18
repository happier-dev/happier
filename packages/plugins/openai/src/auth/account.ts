import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountPortableRuntime } from '@happier-dev/plugin-sdk/connected-accounts';

import { openAiConnectedAccountRuntime } from './connectedAccountRuntime.js';
import { OPENAI_CONNECTED_ACCOUNT_SERVICE } from './service.js';

export const openAiAccountAuthentication: ConnectedAccountPortableRuntime = {
  authentication: openAiConnectedAccountRuntime.authentication,
};

export function activate(api: PluginAccountApi): void {
  api.connectedAccounts.register(OPENAI_CONNECTED_ACCOUNT_SERVICE.localId, openAiAccountAuthentication);
}
