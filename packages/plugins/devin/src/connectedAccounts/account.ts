import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountPortableRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { DEVIN_CLOUD_ACCOUNT } from '../agent/cloud/selection.js';
import { devinCloudAccountAuthentication } from './cloudAccount.js';
import { readDevinAccountQuota } from './quota.js';
import { devinConnectedAccountRuntime, testDevinConnection } from './runtime.js';

export const devinAccountAuthentication: ConnectedAccountPortableRuntime = {
  authentication: devinConnectedAccountRuntime.authentication,
  testConnection: testDevinConnection,
  quota: readDevinAccountQuota,
};

export function activate(api: PluginAccountApi): void {
  api.connectedAccounts.register('devin-account', devinAccountAuthentication);
  api.connectedAccounts.register(DEVIN_CLOUD_ACCOUNT, devinCloudAccountAuthentication);
}
