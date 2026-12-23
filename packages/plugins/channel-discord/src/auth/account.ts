import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountPortableRuntime } from '@happier-dev/plugin-sdk/connected-accounts';

import { DISCORD_BOT_CONNECTED_ACCOUNT_ID } from '../discordPluginConstants.js';
import { discordConnectedAccountRuntime } from './connectedAccountRuntime.js';

export const discordAccountAuthentication: ConnectedAccountPortableRuntime = {
  authentication: discordConnectedAccountRuntime.authentication,
};

export function activate(api: PluginAccountApi): void {
  api.connectedAccounts.register(DISCORD_BOT_CONNECTED_ACCOUNT_ID, discordAccountAuthentication);
}
