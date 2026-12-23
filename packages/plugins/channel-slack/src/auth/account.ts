import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountPortableRuntime } from '@happier-dev/plugin-sdk/connected-accounts';

import { SLACK_CONNECTED_ACCOUNT_ID } from '../slackPluginConstants.js';
import { slackConnectedAccountRuntime } from './connectedAccountRuntime.js';

export const slackAccountAuthentication: ConnectedAccountPortableRuntime = {
  authentication: slackConnectedAccountRuntime.authentication,
};

export function activate(api: PluginAccountApi): void {
  api.connectedAccounts.register(SLACK_CONNECTED_ACCOUNT_ID, slackAccountAuthentication);
}
