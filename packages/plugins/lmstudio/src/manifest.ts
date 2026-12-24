import { definePlugin } from '@happier-dev/plugin-sdk';

import { LMSTUDIO_PROVIDER_CONTRIBUTION, parseLmStudioModels } from './provider/contribution.js';

export const { manifest: PLUGIN_MANIFEST, activate } = definePlugin({
  id: 'happier.provider.lmstudio',
  version: '0.0.0',
  displayName: 'LM Studio',
  description: { key: 'bundledPlugins.lmstudio.description', fallback: 'Use models served locally by LM Studio 0.4.1 or newer.' },
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  brand: { iconResourceId: 'brand-icon', monochrome: true },
  resources: {
    'brand-icon': { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' },
  },
  hostAccess: { required: [], optional: [] },
  providers: {
    lmstudio: { declaration: LMSTUDIO_PROVIDER_CONTRIBUTION,
      catalogParsers: { 'lmstudio-native-models': parseLmStudioModels } },
  },
});
