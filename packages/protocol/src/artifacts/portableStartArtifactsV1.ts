import { projectReusableSessionConfigurationV1 } from '../profiles/v2/authoringPreferences.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import type { LaunchProfileV2 } from '../profiles/v2/schema.js';
import type { RoleArtifactV1 } from '../prompts/roles/roleArtifactV1.js';

export const PortableStartOmissionV1Schema = lazyZodSchema(() => z.enum([
  'placement', 'model', 'environment', 'accounts', 'approval', 'instructions', 'secrets', 'tools',
]));
export type PortableStartOmissionV1 = z.infer<typeof PortableStartOmissionV1Schema>;

export function projectPortablePresetV1(source: LaunchProfileV2) {
  const preset = { ...source };
  const removed: PortableStartOmissionV1[] = [];
  if (preset.placement && typeof preset.placement === 'object' && 'fixed' in preset.placement) {
    const { directoryIntent } = preset.placement;
    if (directoryIntent?.kind === 'managed') preset.placement = directoryIntent;
    else delete preset.placement;
    removed.push('placement');
  }
  const model = preset.preferredModelSelection?.ref;
  const privateModel = model && ('source' in model
    ? model.source === 'account_provider_connection' || model.source === 'team_resource'
    : model.providerConnectionId !== null);
  if (privateModel) {
    delete preset.preferredModelSelection;
    removed.push('model');
  }
  const configuration = projectReusableSessionConfigurationV1(preset.configuration);
  const providerSetup = configuration !== preset.configuration;
  if (configuration && (privateModel || providerSetup)) {
    preset.configuration = {
      ...configuration,
      ...(privateModel ? { model: { value: null, updatedAtMs: configuration.model.updatedAtMs } } : {}),
    };
  }
  if (preset.extraEnvironmentVariables.length || providerSetup) {
    preset.extraEnvironmentVariables = [];
    removed.push('environment');
  }
  if (preset.connectedAccounts?.some(entry => entry.choice.account !== 'own')) {
    preset.connectedAccounts = preset.connectedAccounts.map(({ purpose }) => ({ purpose, choice: { account: 'own' } }));
    removed.push('accounts');
  }
  if (preset.approvalProfileId) {
    delete preset.approvalProfileId;
    removed.push('approval');
  }
  const { mcp, skills } = preset.capabilitySelection ?? {};
  if (mcp?.forceIncludeServerIds.length || mcp?.forceExcludeServerIds.length
      || skills?.forceIncludeSkillIds.length || skills?.forceExcludeSkillIds.length) {
    preset.capabilitySelection = skills?.excludeNativeSkillNames.length
      ? { skills: { ...skills, forceIncludeSkillIds: [], forceExcludeSkillIds: [] } }
      : undefined;
    removed.push('tools');
  }
  return { preset, removed };
}

export function projectPortableRoleV1(source: RoleArtifactV1) {
  const role = { ...source };
  const removed: PortableStartOmissionV1[] = [];
  if (role.engine?.providerConnectionId) {
    const { providerConnectionId: _connection, modelId: _model, ...engine } = role.engine;
    role.engine = engine;
    removed.push('model');
  }
  if (role.instructions.some(instruction => instruction.kind === 'reference')) {
    role.instructions = role.instructions.filter(instruction => instruction.kind === 'inline');
    removed.push('instructions');
  }
  return { role, removed };
}
