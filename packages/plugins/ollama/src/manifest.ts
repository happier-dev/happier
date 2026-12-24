import { definePlugin } from '@happier-dev/plugin-sdk';

import { parseOllamaCloudBalance } from './provider/cloudBalance.js';
import { OLLAMA_CLOUD_PROVIDER_CONTRIBUTION, OLLAMA_PROVIDER_CONTRIBUTION, parseOllamaListTable, parseOllamaTags } from './provider/contribution.js';
import { OLLAMA_PUBLIC_MANAGED_PROVIDER_RUNTIME } from './provider/publicManagedRuntime.js';

export const { manifest: PLUGIN_MANIFEST, activate } = definePlugin({
  id: 'happier.provider.ollama',
  version: '0.0.0',
  displayName: 'Ollama',
  description: { key: 'bundledPlugins.ollama.description', fallback: 'Connect to local Ollama and Ollama Cloud models.' },
  brand: { iconResourceId: 'brand-icon', monochrome: true },
  resources: {
    'brand-icon': { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' },
  },
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  hostAccess: {
    required: [{
      id: 'ollama-process',
      capability: 'process',
      reason: 'Run the declared Ollama executable.',
      scope: {
        executables: [{ kind: 'systemTool', id: 'ollama-cli' }],
        envKeys: ['OLLAMA_HOST'],
      },
    }],
    optional: [],
  },
  providers: {
    ollama: {
      declaration: OLLAMA_PROVIDER_CONTRIBUTION,
      runtime: OLLAMA_PUBLIC_MANAGED_PROVIDER_RUNTIME,
      catalogParsers: { 'ollama-tags': parseOllamaTags, 'ollama-list-table': parseOllamaListTable },
    },
    'ollama-cloud': {
      declaration: OLLAMA_CLOUD_PROVIDER_CONTRIBUTION,
      catalogParsers: { 'ollama-tags': parseOllamaTags },
      usageParsers: { 'ollama-cloud-balance': parseOllamaCloudBalance },
    },
  },
  systemTools: {
    'ollama-cli': {
      title: 'Ollama CLI',
      executableNames: ['ollama'],
    },
  },
});
