import { isRecord, type PluginAccountApi, type PluginConnectedAccountDefinition } from '@happier-dev/plugin-sdk';
import { createManualTokenConnectedAccount, CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';

import { DROID_NATIVE_AUTH_ENV_KEY } from '../agent/providerBinding/settings.js';
import { FACTORY_CLOUD_ACCOUNT, FACTORY_CLOUD_ORIGIN } from './cloudIdentity.js';

const title = 'Factory Cloud';
const { runtime, portableRuntime } = createManualTokenConnectedAccount({
  name: title,
  keyDescription: 'a Factory API key with access to hosted environments',
  codePrefix: 'factory_cloud',
  headers: [{ origin: FACTORY_CLOUD_ORIGIN, headerName: 'authorization', scheme: 'bearer' }],
  environment: [DROID_NATIVE_AUTH_ENV_KEY],
  probe: {
    testConnection: true,
    request: { url: `${FACTORY_CLOUD_ORIGIN}/api/v0/environments`, method: 'GET' },
    read: value => isRecord(value) && Array.isArray(value.environments)
      ? { status: 'connected', credentialKind: 'token', displayName: title, scopes: [] }
      : undefined,
  },
});

export const factoryCloudAccountDescriptor: PluginConnectedAccountDefinition = {
  declaration: {
    title,
    authentication: {
      account: { artifactId: 'connected-account-authentication', exportName: 'activate' },
      defaultModeId: 'token',
      modes: [{ id: 'token', kind: 'manual', apiKey: true, title: { key: 'plugins.droid.text.factoryApiKey', fallback: 'Factory API key' }, outcomeReconciliation: 'none',
        // The authenticated environments endpoint does not allow the App origin on preflight.
        browserReachability: 'unreachable',
        directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
        secretCredentialKeys: ['token'], credentialFieldKeys: { token: 'token' },
        fields: [{ id: 'token', title: { key: 'plugins.droid.text.factoryApiKey', fallback: 'Factory API key' }, secret: true, schema: { type: 'string', minLength: 1 } }],
      }],
    },
  },
  accountRuntime: portableRuntime,
  runtime,
};

export function activate(api: PluginAccountApi): void {
  api.connectedAccounts.register(FACTORY_CLOUD_ACCOUNT.localId, portableRuntime);
}
