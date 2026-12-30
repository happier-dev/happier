import { definePlugin } from '@happier-dev/plugin-sdk';

import { ZAI_PROVIDER_CONTRIBUTION } from './provider/contribution.js';
import { accountParsers, usageParsers } from './accountProviderParsers.js';

export const { manifest: PLUGIN_MANIFEST, activate } = definePlugin({
  id: 'happier.provider.zai',
  version: '0.0.0',
  displayName: 'Z.AI',
  description: { key: 'bundledPlugins.zai.description', fallback: 'Use Z.AI Coding Plan models through compatible agents.' },
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  brand: { iconResourceId: 'brand-icon', monochrome: true },
  resources: {
    'brand-icon': { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' },
  },
  hostAccess: { required: [], optional: [] },
  providers: {
    zai: { declaration: { ...ZAI_PROVIDER_CONTRIBUTION, accountParsers }, usageParsers },
  },
});
