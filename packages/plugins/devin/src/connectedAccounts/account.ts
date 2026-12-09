import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountPortableRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { devinConnectedAccountRuntime, testDevinConnection } from './runtime.js';

export const devinAccountAuthentication: ConnectedAccountPortableRuntime = {
  authentication: devinConnectedAccountRuntime.authentication,
  testConnection: testDevinConnection,
};

export function activate(api: PluginAccountApi): void {
  api.connectedAccounts.register('devin-account', devinAccountAuthentication);
}
