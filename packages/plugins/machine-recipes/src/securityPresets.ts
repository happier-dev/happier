import { DOCKER_ENGINE_RECIPE_REF_V1, type MachineSetupPresetContributionV1 } from '@happier-dev/plugin-sdk';
import { machineRecipes } from './machineRecipes.js';

type SecurityPreset = Omit<MachineSetupPresetContributionV1, 'id'>;

/**
 * Inputs belong to each recipe's review, which starts from the recipe's own defaults; a bundle selects pinned recipes in
 * order and states only what makes it this bundle (a web host opens 80 and 443 beside SSH).
 */
type RecipeInputs = Extract<NonNullable<SecurityPreset['setup']['items']>[number], { kind: 'setupRecipe' }>['selection']['inputs'];
function recipeSetup(recipeIds: readonly (keyof typeof machineRecipes)[], inputs: Readonly<Record<string, RecipeInputs>> = {}): SecurityPreset['setup'] {
  return { items: recipeIds.map(recipeId => ({ kind: 'setupRecipe' as const, selection: {
    ref: { pluginId: DOCKER_ENGINE_RECIPE_REF_V1.pluginId, recipeId, revision: machineRecipes[recipeId].revision },
    inputs: inputs[recipeId] ?? {},
  } })) };
}

const secureWebHostSetup = recipeSetup([
  'automatic-security-updates', 'ssh-hardening', 'ssh-fail2ban', 'audit-logging',
  'bounded-journal', 'docker-engine', 'caddy', 'firewall',
], { firewall: { open: { tcp: ['22', '80', '443'] } } });

export const securityPresets: Readonly<Record<string, SecurityPreset>> = {
  'secure-web-host-v1': {
    revision: '1', title: { key: 'bundledPlugins.machineRecipes.recipes.secureWebHostV1.title', fallback: 'Secure web host' },
    description: { key: 'bundledPlugins.machineRecipes.recipes.secureWebHostV1.description', fallback: 'Security updates, key-only SSH with bans, audit and bounded logs, Docker, Caddy, and a firewall open for SSH and the web.' },
    setup: secureWebHostSetup,
  },
  'private-box-v1': {
    revision: '1', title: { key: 'bundledPlugins.machineRecipes.recipes.privateBoxV1.title', fallback: 'Private box' },
    description: { key: 'bundledPlugins.machineRecipes.recipes.privateBoxV1.description', fallback: 'Security updates, key-only SSH, bounded logs, Tailscale with a saved key you choose, and a firewall open only for SSH.' },
    setup: recipeSetup(['automatic-security-updates', 'ssh-hardening', 'bounded-journal', 'tailscale-server', 'firewall'],
      { firewall: { open: { tcp: ['22'] } } }),
  },
};

export const productionWebServerPreset = {
  revision: '1', title: { key: 'bundledPlugins.machineRecipes.recipes.productionWebServerV1.title', fallback: 'Production web server' },
  description: { key: 'bundledPlugins.machineRecipes.recipes.productionWebServerV1.description', fallback: 'Set up Docker and Caddy on a secure web host. Add Uptime Kuma from the app catalog if you want to run your own monitors.' },
  setup: secureWebHostSetup,
} satisfies SecurityPreset;
