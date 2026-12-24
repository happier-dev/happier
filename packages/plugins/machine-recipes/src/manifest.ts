import { definePlugin, DOCKER_ENGINE_RECIPE_REF_V1 } from '@happier-dev/plugin-sdk';
import { browserBot } from './browserBot.js';
import { machineRecipes } from './machineRecipes.js';
import { productionWebServerPreset, securityPresets } from './securityPresets.js';

/** Cold recipe declarations; native support and effects remain host-owned. */
export const MACHINE_RECIPES_PLUGIN = definePlugin({
  id: DOCKER_ENGINE_RECIPE_REF_V1.pluginId,
  version: '0.0.0',
  displayName: { key: 'bundledPlugins.machineRecipes.name', fallback: 'Machine recipes' },
  description: { key: 'bundledPlugins.machineRecipes.description', fallback: 'Declarative software choices for machine setup.' },
  machineRecipes,
  machineSetupPresets: { 'browser-bot-v1': browserBot, ...securityPresets, 'production-web-server-v1': productionWebServerPreset },
});

export const PLUGIN_MANIFEST = MACHINE_RECIPES_PLUGIN.manifest;
export const manifest = PLUGIN_MANIFEST;
