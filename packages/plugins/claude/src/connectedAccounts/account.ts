import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountPortableRuntime } from '@happier-dev/plugin-sdk/connected-accounts';

import { anthropicConnectedAccountRuntime } from './anthropicRuntime.js';
import { claudeSubscriptionConnectedAccountRuntime, claudeSubscriptionPortableQuota } from './claudeSubscriptionRuntime.js';
import { ANTHROPIC_CONNECTED_ACCOUNT_SERVICE, CLAUDE_CONNECTED_ACCOUNT_SERVICE } from './service.js';

export const claudeSubscriptionAccountAuthentication: ConnectedAccountPortableRuntime = {
  authentication: claudeSubscriptionConnectedAccountRuntime.authentication,
  ...claudeSubscriptionPortableQuota,
};

export const anthropicAccountAuthentication: ConnectedAccountPortableRuntime = {
  authentication: anthropicConnectedAccountRuntime.authentication,
};

export function activate(api: PluginAccountApi): void {
  api.connectedAccounts.register(CLAUDE_CONNECTED_ACCOUNT_SERVICE.localId, claudeSubscriptionAccountAuthentication);
  api.connectedAccounts.register(ANTHROPIC_CONNECTED_ACCOUNT_SERVICE.localId, anthropicAccountAuthentication);
}
