import { definePlugin, isRecord } from '@happier-dev/plugin-sdk';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1, createManualTokenConnectedAccount } from '@happier-dev/plugin-sdk/connected-accounts';

import { runOpenRouterBatch } from './provider/batch.js';
import { OPENROUTER_KEY_USAGE_PATH, OPENROUTER_ORIGIN, OPENROUTER_PROVIDER_CONTRIBUTION } from './provider/contribution.js';
import { OPENROUTER_MODEL_CATALOG_FORMAT, parseOpenRouterModelCatalog } from './provider/models.js';
import { OPENROUTER_PRESET_CATALOG_FORMAT, parseOpenRouterPresetCatalog } from './provider/presets.js';
import { parseOpenRouterCredits, parseOpenRouterKeyUsage, parseOpenRouterRequestCost } from './provider/usage/parsers.js';

const connectedApiKey = createManualTokenConnectedAccount({
  name: 'OpenRouter',
  keyDescription: 'an OpenRouter inference API key',
  codePrefix: 'openrouter',
  headers: [{ origin: OPENROUTER_ORIGIN, headerName: 'authorization', scheme: 'bearer' }],
  probe: {
    request: { url: `${OPENROUTER_ORIGIN}${OPENROUTER_KEY_USAGE_PATH}`, method: 'GET' },
    read(value) {
      if (!isRecord(value) || !isRecord(value.data) || typeof value.data.usage !== 'number') return undefined;
      if (value.data.is_management_key === true || value.data.is_provisioning_key === true) {
        return { status: 'rejected', diagnostic: { code: 'openrouter_inference_key_required', severity: 'error',
          message: 'Use an OpenRouter inference API key for model access.' } };
      }
      return { status: 'connected', credentialKind: 'token', displayName: 'OpenRouter API key', scopes: [] };
    },
  },
});

export const { manifest: PLUGIN_MANIFEST, activate } = definePlugin({
  id: 'happier.provider.openrouter',
  version: '0.0.0',
  displayName: 'OpenRouter',
  description: 'Use OpenRouter models with a Provider connection or a managed gateway.',
  brand: { iconResourceId: 'brand-icon', monochrome: true },
  resources: {
    'brand-icon': { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' },
    'service-mark': { kind: 'asset', path: 'assets/brand.svg', contentType: 'image/svg+xml' },
  },
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  hostAccess: { required: [{
    id: 'openrouter-inference-key', capability: 'network', reason: 'Verify the OpenRouter inference API key.',
    scope: { targets: [{ kind: 'fixedOrigin', origin: OPENROUTER_ORIGIN }], methods: ['GET'] },
  }], optional: [] },
  connectedAccountDescriptors: {
    'openrouter-api-key': {
      declaration: {
        title: 'OpenRouter API key',
        ui: { iconResourceId: 'service-mark', shortName: 'OpenRouter' },
        authentication: { defaultModeId: 'token', modes: [{
          id: 'token', kind: 'manual', apiKey: true, outcomeReconciliation: 'none',
          directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
          setup: { url: OPENROUTER_PROVIDER_CONTRIBUTION.credential.keyUrl, checklist: ['Create an inference API key in OpenRouter.'] },
          fields: [{ id: 'token', title: 'API key', secret: true, schema: { type: 'string', minLength: 1 } }],
        }] },
      },
      runtime: connectedApiKey.runtime,
    },
  },
  providers: {
    openrouter: {
      declaration: OPENROUTER_PROVIDER_CONTRIBUTION,
      batch: runOpenRouterBatch,
      catalogParsers: {
        [OPENROUTER_MODEL_CATALOG_FORMAT]: parseOpenRouterModelCatalog,
        [OPENROUTER_PRESET_CATALOG_FORMAT]: parseOpenRouterPresetCatalog,
      },
      requestCostParser: parseOpenRouterRequestCost,
      usageParsers: { 'openrouter-key-usage': parseOpenRouterKeyUsage, 'openrouter-account-credits': parseOpenRouterCredits },
    },
  },
});
