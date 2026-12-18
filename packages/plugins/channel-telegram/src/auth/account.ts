import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountPortableRuntime } from '@happier-dev/plugin-sdk/connected-accounts';

import { telegramConnectedAccountRuntime } from './connectedAccountRuntime.js';
import { TELEGRAM_BOT_CONNECTED_ACCOUNT_ID } from '../constants.js';

export const telegramAccountAuthentication: ConnectedAccountPortableRuntime = {
  authentication: telegramConnectedAccountRuntime.authentication,
};

export function activate(api: PluginAccountApi): void {
  api.connectedAccounts.register(TELEGRAM_BOT_CONNECTED_ACCOUNT_ID, telegramAccountAuthentication);
}
