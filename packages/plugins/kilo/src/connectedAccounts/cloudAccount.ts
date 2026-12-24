import { isRecord, type PluginAccountApi, type PluginConnectedAccountDefinition } from '@happier-dev/plugin-sdk';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1, createManualTokenConnectedAccount } from '@happier-dev/plugin-sdk/connected-accounts';

import { KILO_CLOUD_ACCOUNT, KILO_CLOUD_GATEWAY_ORIGIN, KILO_CLOUD_ORIGIN } from './cloudIdentity.js';

const title = 'Kilo Cloud';
const { runtime, portableRuntime } = createManualTokenConnectedAccount({
  name: title,
  keyDescription: 'a Kilo API key with access to Cloud Agents',
  codePrefix: 'kilo_cloud',
  headers: [KILO_CLOUD_ORIGIN, KILO_CLOUD_GATEWAY_ORIGIN].map(origin => ({ origin, headerName: 'authorization', scheme: 'bearer' })),
  probe: {
    request: {
      url: `${KILO_CLOUD_ORIGIN}/api/cloud-agent-next/token`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: new TextEncoder().encode('{}'),
    },
    read(value) {
      if (!isRecord(value) || typeof value.token !== 'string' || value.token.trim().length === 0
        || typeof value.expiresAt !== 'string' || !(Date.parse(value.expiresAt) > Date.now())) {
        return undefined;
      }
      return { status: 'connected', credentialKind: 'token', displayName: title, scopes: [] };
    },
  },
});

export const kiloCloudAccountDescriptor: PluginConnectedAccountDefinition = {
  declaration: {
    title,
    authentication: {
      account: { artifactId: 'connected-account-authentication', exportName: 'activate' },
      defaultModeId: 'token',
      modes: [{
        id: 'token',
        kind: 'manual',
        apiKey: true,
        // The issuer's browser OPTIONS returns 204 without Access-Control-Allow-Origin.
        browserReachability: 'unreachable',
        title: { key: 'bundledPlugins.kilo.text.kiloApiKey', fallback: 'Kilo API key' },
        outcomeReconciliation: 'none',
        directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
        secretCredentialKeys: ['token'],
        credentialFieldKeys: { token: 'token' },
        fields: [{ id: 'token', title: { key: 'bundledPlugins.kilo.text.kiloApiKey', fallback: 'Kilo API key' }, secret: true, schema: { type: 'string', minLength: 1 } }],
      }],
    },
  },
  accountRuntime: portableRuntime,
  runtime,
};

export function activate(api: PluginAccountApi): void {
  api.connectedAccounts.register(KILO_CLOUD_ACCOUNT.localId, portableRuntime);
}
