import { definePlugin } from '@happier-dev/plugin-sdk';

import { OPENAI_PROVIDER_CONTRIBUTION, OPENAI_PROVIDER_IDENTITY } from './provider/contribution.js';

export const { manifest: PLUGIN_MANIFEST, activate } = definePlugin({
  id: OPENAI_PROVIDER_IDENTITY.pluginId,
  version: '0.0.0',
  displayName: 'OpenAI',
  description: { key: 'bundledPlugins.openaiModels.description', fallback: 'Use OpenAI API models through a SavedSecret-backed provider connection.' },
  brand: { iconResourceId: 'brand-icon', monochrome: true },
  resources: {
    'brand-icon': { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' },
  },
  hostAccess: { required: [], optional: [] },
  providers: {
    [OPENAI_PROVIDER_IDENTITY.localId]: { declaration: OPENAI_PROVIDER_CONTRIBUTION },
  },
});
