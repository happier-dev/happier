import type { MachineSetupPresetContributionV1 } from '@happier-dev/plugin-sdk';

type SecurityPreset = Omit<MachineSetupPresetContributionV1, 'id'>;

/**
 * Inputs belong to each recipe's review, which starts from the recipe's own defaults; a bundle selects pinned recipes in
 * order and states only what makes it this bundle (a web host opens 80 and 443 beside SSH).
 */
function recipeSetup(recipeIds: readonly string[], inputs: Readonly<Record<string, Record<string, unknown>>> = {}): SecurityPreset['setup'] {
  return { items: recipeIds.map(recipeId => ({ kind: 'setupRecipe' as const, selection: {
    ref: { pluginId: 'happier.machine.recipes', recipeId, revision: '1' }, inputs: inputs[recipeId] ?? {},
  } })) };
}

export const securityPresets: Readonly<Record<string, SecurityPreset>> = {
  'secure-web-host-v1': {
    revision: '1', title: 'Secure web host',
    description: 'Security updates, SSH hardening, bounded logs, Docker, Caddy and a firewall. Review the setup options before applying.',
    setup: recipeSetup([
      'automatic-security-updates', 'ssh-hardening', 'ssh-fail2ban', 'audit-logging',
      'bounded-journal', 'docker-engine', 'caddy', 'firewall',
    ], { firewall: { open: { tcp: ['22', '80', '443'] } } }),
  },
  'private-box-v1': {
    revision: '1', title: 'Private box',
    description: 'Security updates, SSH hardening, bounded logs, Tailscale and a firewall. Review the setup options and choose a saved Tailscale key before applying.',
    setup: recipeSetup(['automatic-security-updates', 'ssh-hardening', 'bounded-journal', 'tailscale-server', 'firewall']),
  },
};
