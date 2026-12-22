import { projectReusableSessionConfigurationV1 } from '../profiles/v2/authoringPreferences.js';
import { isStandalonePortableWorkflowDefinitionV1 } from '../registries/registryWorkflowPublicationV1.js';
import { parseWorkflowDefinitionRefV1 } from '../workflows/workflowDefinitionRefV1.js';
import type { SessionInitialTriggerV1 } from '../workflows/triggers/workflowTriggerActionsV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import type { LaunchProfileV2 } from '../profiles/v2/schema.js';
import type { RoleArtifactV1 } from '../prompts/roles/roleArtifactV1.js';

export const PortableStartOmissionV1Schema = lazyZodSchema(() => z.enum([
  'placement', 'model', 'environment', 'accounts', 'approval', 'instructions', 'secrets', 'tools', 'automations',
]));
export type PortableStartOmissionV1 = z.infer<typeof PortableStartOmissionV1Schema>;

/** Keep an already portable Automation intact. Scoped selectors and private bindings
 * cannot be removed individually without changing what the Automation matches or runs. */
function isPortableStartAutomation({
  target, trigger, display: _display, executionTarget: _executionTarget, onComplete: _onComplete,
  approvalProfileId, inputs, ...context
}: SessionInitialTriggerV1): boolean {
  if (approvalProfileId || Object.keys(inputs ?? {}).length > 0) return false;
  if (Object.values(context).some(value => value !== undefined)) return false;
  if (trigger.kind !== 'schedule' && (trigger.kind !== 'sessionLifecycle' || trigger.filter !== undefined)) return false;
  if (target.kind === 'inline') return isStandalonePortableWorkflowDefinitionV1(target.definition);
  const ref = parseWorkflowDefinitionRefV1(target.ref);
  return ref?.kind === 'builtin' || ref?.kind === 'plugin';
}

function projectPortableStartAutomations(
  start: Pick<LaunchProfileV2, 'automations'>,
  removed: PortableStartOmissionV1[],
) {
  const { automations } = start;
  if (!automations?.length) return;
  const portable = automations.filter(isPortableStartAutomation);
  if (portable.length === automations.length) return;
  start.automations = portable;
  removed.push('automations');
}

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
  projectPortableStartAutomations(preset, removed);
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
  projectPortableStartAutomations(role, removed);
  return { role, removed };
}
