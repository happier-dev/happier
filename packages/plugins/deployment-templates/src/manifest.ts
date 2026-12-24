import { definePlugin } from '@happier-dev/plugin-sdk';

export const plugin = definePlugin({
  id: 'happier.deployment.templates',
  version: '0.0.0',
  displayName: { key: 'bundledPlugins.deploymentTemplates.name', fallback: 'Deployment templates' },
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  activation: { events: [] },
  hostAccess: { required: [], optional: [] },
  registrySources: {
    'data-services': {
      title: { key: 'bundledPlugins.deploymentTemplates.text.dataServices', fallback: 'Data services' },
      format: 'happier-catalog',
      kinds: ['app'],
      packageContent: { path: 'resources/registry/apps.json' },
    },
    starters: {
      title: { key: 'bundledPlugins.deploymentTemplates.text.projectStarters', fallback: 'Project starters' },
      format: 'happier-catalog',
      kinds: ['starter'],
      packageContent: { path: 'resources/registry/starters.json' },
    },
  },
});

export const PLUGIN_MANIFEST = plugin.manifest;
export const manifest = PLUGIN_MANIFEST;
