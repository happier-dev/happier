import { expect, it } from 'vitest';
import { MachineSetupPresetContributionV1Schema } from '@happier-dev/protocol/plugins/contributions/machineSetupPresets';
import { normalizePluginActionInputHintsV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { seedInputByFieldHints } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import { compilePluginJsonSchema, describePluginJsonSchemaValueIssues, isValidPluginJsonSchemaValue } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { mergeMachineSetupsV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';
import { MACHINE_RECIPES_PLUGIN } from './manifest.js';
import { securityPresets } from './securityPresets.js';

const expected = {
  'secure-web-host-v1': ['automatic-security-updates', 'ssh-hardening', 'ssh-fail2ban', 'audit-logging', 'bounded-journal', 'docker-engine', 'caddy', 'firewall'],
  'private-box-v1': ['automatic-security-updates', 'ssh-hardening', 'bounded-journal', 'tailscale-server', 'firewall'],
};

it('offers ordered setup-only security presets that state only what makes each bundle, never a machine-specific input', () => {
  expect(Object.keys(securityPresets)).toEqual(Object.keys(expected));
  for (const [id, recipeIds] of Object.entries(expected)) {
    const preset = MachineSetupPresetContributionV1Schema.parse({ id, ...securityPresets[id] });
    expect(preset.setup.items?.map(item => item.kind === 'app' ? 'app' : item.selection.ref.recipeId)).toEqual(recipeIds);
    for (const item of preset.setup.items ?? []) {
      if (item.kind === 'app') continue;
      // Both presets explicitly open their SSH port. A web host also opens HTTP and HTTPS.
      expect(item.selection.inputs).toEqual(item.selection.ref.recipeId === 'firewall'
        ? { open: { tcp: id === 'secure-web-host-v1' ? ['22', '80', '443'] : ['22'] } } : {});
    }
  }
});

/** What a preset's review still has to ask once each recipe starts from its declared defaults. */
function questionsLeft(presetId: keyof typeof expected): string[] {
  const recipes = MACHINE_RECIPES_PLUGIN.manifest.contributes.machineRecipes ?? [];
  return (securityPresets[presetId]!.setup.items ?? []).flatMap((item) => {
    if (item.kind === 'app') return [];
    const ref = item.selection.ref;
    const recipe = recipes.find(entry => entry.id === ref.recipeId && entry.revision === ref.revision);
    if (!recipe) throw new Error(`Preset ${presetId} references an unavailable recipe revision: ${ref.recipeId}@${ref.revision}`);
    const hints = normalizePluginActionInputHintsV2(recipe.inputHints, recipe.inputSchema);
    const seeded = seedInputByFieldHints({ inputHints: hints }, item.selection.inputs as Record<string, unknown>);
    const validate = compilePluginJsonSchema(recipe.inputSchema);
    if (isValidPluginJsonSchemaValue(validate, seeded)) return [];
    return describePluginJsonSchemaValueIssues(validate).map(issue => `${recipe.id}${issue.pointer}`);
  });
}

it('starts every security recipe from decided defaults, so a web host asks only who keeps SSH access', () => {
  expect(questionsLeft('secure-web-host-v1')).toEqual(['ssh-hardening/administrator']);
  // A private box also needs the machine's distribution and a saved Tailscale key, which only the person can name.
  expect(questionsLeft('private-box-v1')).toEqual(['ssh-hardening/administrator', 'tailscale-server/distribution', 'tailscale-server/joinCredential']);
});

it('offers Production web server as setup only and resolves its shared Secure web host selections once', () => {
  const presets = MACHINE_RECIPES_PLUGIN.manifest.contributes.machineSetupPresets ?? [];
  const production = presets.find(preset => preset.id === 'production-web-server-v1');
  expect(production).toBeDefined();
  if (!production) return;
  const secure = presets.find(preset => preset.id === 'secure-web-host-v1')!;
  expect(mergeMachineSetupsV1([secure.setup, production.setup])).toEqual({ ok: true, setup: secure.setup });
  expect(production.setup.items).toEqual(secure.setup.items);
});
