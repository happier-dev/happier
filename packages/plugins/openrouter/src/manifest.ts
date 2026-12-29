import { definePlugin } from '@happier-dev/plugin-sdk';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';

import { openRouterAccountAuthentication } from './auth/account.js';
import { connectedApiKey, OPENROUTER_CONNECTED_ACCOUNT_ID } from './auth/connectedAccountRuntime.js';
import { runOpenRouterBatch } from './provider/batch.js';
import { OPENROUTER_ORIGIN, OPENROUTER_PROVIDER_CONTRIBUTION } from './provider/contribution.js';
import { accountParsers, catalogParsers, usageParsers } from './accountProviderParsers.js';
import { parseOpenRouterRequestCost } from './provider/usage/parsers.js';

export const { manifest: PLUGIN_MANIFEST, activate } = definePlugin({
  id: 'happier.provider.openrouter',
  version: '0.0.0',
  displayName: 'OpenRouter',
  description: { key: 'bundledPlugins.openrouter.description', fallback: 'Use OpenRouter models with a Provider connection or a managed gateway.' },
  brand: { iconResourceId: 'brand-icon', monochrome: true },
  resources: {
    'brand-icon': { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' },
    'service-mark': { kind: 'asset', path: 'assets/brand.svg', contentType: 'image/svg+xml' },
  },
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  hostAccess: { required: [{
    id: 'openrouter-inference-key', capability: 'network', reason: 'Sign in to OpenRouter and verify the inference API key.',
    scope: { targets: [{ kind: 'fixedOrigin', origin: OPENROUTER_ORIGIN }], methods: ['GET', 'POST'] },
  }], optional: [] },
  connectedAccountDescriptors: {
    [OPENROUTER_CONNECTED_ACCOUNT_ID]: {
      declaration: {
        title: { key: 'bundledPlugins.openrouter.text.openrouterApiKey', fallback: 'OpenRouter API key' },
        ui: { iconResourceId: 'service-mark', shortName: 'OpenRouter' },
        capabilities: ['usage'],
        accountQuota: true,
        authentication: { account: { artifactId: 'connected-account-authentication', exportName: 'activate' }, defaultModeId: 'oauth', modes: [{
          id: 'oauth', kind: 'oauthAuthorizationCode', credentialKind: 'token', pkce: 'required', outcomeReconciliation: 'none',
          directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
        }, {
          id: 'token', kind: 'manual', apiKey: true, outcomeReconciliation: 'none',
          directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
          setup: { url: OPENROUTER_PROVIDER_CONTRIBUTION.credential.keyUrl, checklist: [{ key: 'bundledPlugins.openrouter.text.createAnInferenceApiKeyInOpenrouter', fallback: 'Create an inference API key in OpenRouter.' }] },
          fields: [{ id: 'token', title: { key: 'bundledPlugins.shared.apiKey', fallback: 'API key' }, secret: true, schema: { type: 'string', minLength: 1 } }],
          credentialFieldKeys: { token: 'token' },
        }] },
      },
      runtime: connectedApiKey.runtime,
      accountRuntime: openRouterAccountAuthentication,
    },
  },
  providers: {
    openrouter: {
      declaration: { ...OPENROUTER_PROVIDER_CONTRIBUTION, accountParsers },
      batch: runOpenRouterBatch,
      catalogParsers,
      requestCostParser: parseOpenRouterRequestCost,
      usageParsers,
    },
  },
});
