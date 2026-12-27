import { parseBackendTargetKeyV2, readBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import type { SessionSetupBodyV1 } from '../sessions/creation/sessionSetupBodyV1.js';
import { projectReusableSessionConfigurationV1 } from '../profiles/v2/authoringPreferences.js';
import { parseSessionPermissionToolIdentifier } from '../runtime/permissionIntentV1.js';
import { isStandalonePortableWorkflowDefinitionV1 } from '../registries/registryWorkflowPublicationV1.js';
import { parseWorkflowDefinitionRefV1 } from '../workflows/workflowDefinitionRefV1.js';
import type { SessionInitialTriggerV1 } from '../workflows/triggers/workflowTriggerActionsV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import type { LaunchProfileV2 } from '../profiles/v2/schema.js';
import type { RoleArtifactV1 } from '../prompts/roles/roleArtifactV1.js';

export const PortableStartOmissionV1Schema = lazyZodSchema(() => z.enum([
  'placement', 'agent', 'model', 'environment', 'accounts', 'approval', 'instructions', 'secrets', 'tools', 'automations', 'crew', 'role', 'preset',
]));
export type PortableStartOmissionV1 = z.infer<typeof PortableStartOmissionV1Schema>;

/** Keep an already portable Automation intact. Scoped selectors and private bindings
 * cannot be removed individually without changing what the Automation matches or runs. */
export function isPortableStartAutomation({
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

export function isPersonalTarget(key: string) {
  const canonical = readBackendTargetKeyV2(key);
  if (!canonical) return false;
  const target = parseBackendTargetKeyV2(canonical);
  return target.kind === 'agent' ? target.definitionId !== undefined : target.configuredBackendId !== undefined;
}

function withoutPersonalTargets<T>(targets: Record<string, T>, removed: PortableStartOmissionV1[]) {
  if (!Object.keys(targets).some(isPersonalTarget)) return targets;
  if (!removed.includes('agent')) removed.push('agent');
  return Object.fromEntries(Object.entries(targets).filter(([key]) => !isPersonalTarget(key)));
}

export function projectPortableSessionSetupV1<T extends SessionSetupBodyV1>(source: T) {
  const setup = { ...source };
  const removed: PortableStartOmissionV1[] = [];
  if (setup.placement && typeof setup.placement === 'object' && 'fixed' in setup.placement) {
    const { directoryIntent } = setup.placement;
    if (directoryIntent?.kind === 'managed') setup.placement = directoryIntent;
    else delete setup.placement;
    removed.push('placement');
  }
  if (setup.preferredAgentTargetKey && isPersonalTarget(setup.preferredAgentTargetKey)) {
    delete setup.preferredAgentTargetKey;
    delete setup.configuration;
    removed.push('agent');
  }
  setup.defaultPermissionModeByTargetKey = withoutPersonalTargets(setup.defaultPermissionModeByTargetKey, removed);
  setup.defaultPersistenceModeByTargetKey = withoutPersonalTargets(setup.defaultPersistenceModeByTargetKey, removed);
  const model = setup.preferredModelSelection?.ref;
  const privateModel = model && (isPersonalTarget(model.agentTargetKey) || ('source' in model
    ? model.source === 'account_provider_connection' || model.source === 'team_resource'
    : model.providerConnectionId !== null));
  if (privateModel) {
    delete setup.preferredModelSelection;
    removed.push('model');
  }
  const configuration = projectReusableSessionConfigurationV1(setup.configuration);
  const providerSetup = configuration !== setup.configuration;
  // A scoped tool permission can carry the author's path or shell operands in its identifier.
  const allowedTools = configuration?.allowedTools?.filter(identifier =>
    parseSessionPermissionToolIdentifier(identifier).spec === undefined);
  const removedScopedTools = allowedTools?.length !== configuration?.allowedTools?.length;
  if (configuration && (privateModel || providerSetup || removedScopedTools)) {
    setup.configuration = {
      ...configuration,
      ...(privateModel ? { model: { value: null, updatedAtMs: configuration.model.updatedAtMs } } : {}),
      ...(removedScopedTools ? { allowedTools } : {}),
    };
  }
  if (providerSetup) removed.push('environment');
  if (setup.connectedAccounts?.some(entry => entry.choice.account !== 'own')) {
    setup.connectedAccounts = setup.connectedAccounts.map(({ purpose }) => ({ purpose, choice: { account: 'own' } }));
    removed.push('accounts');
  }
  if (setup.approvalProfileId) {
    delete setup.approvalProfileId;
    removed.push('approval');
  }
  const { mcp, skills } = setup.capabilitySelection ?? {};
  const removedScopedCapabilities = mcp?.forceIncludeServerIds.length || mcp?.forceExcludeServerIds.length
    || skills?.forceIncludeSkillIds.length || skills?.forceExcludeSkillIds.length;
  if (removedScopedCapabilities) {
    setup.capabilitySelection = {
      ...(mcp ? { mcp: { ...mcp, forceIncludeServerIds: [], forceExcludeServerIds: [] } } : {}),
      ...(skills?.excludeNativeSkillNames.length
        ? { skills: { ...skills, forceIncludeSkillIds: [], forceExcludeSkillIds: [] } }
        : {}),
    };
    if (!setup.capabilitySelection.mcp && !setup.capabilitySelection.skills) delete setup.capabilitySelection;
  }
  if (removedScopedTools || removedScopedCapabilities) removed.push('tools');
  return { setup, removed };
}

export function projectPortablePresetV1(source: LaunchProfileV2, bundledRoleId?: string) {
  const { setup: preset, removed } = projectPortableSessionSetupV1(source);
  preset.compatibilityByTargetKey = withoutPersonalTargets(preset.compatibilityByTargetKey, removed);
  if (preset.startsAs) {
    if (preset.startsAs.kind === 'role' && bundledRoleId) {
      preset.startsAs = { kind: 'role', roleId: bundledRoleId };
    } else {
      removed.push(preset.startsAs.kind);
      delete preset.startsAs;
    }
  }
  if (preset.extraEnvironmentVariables.length) {
    preset.extraEnvironmentVariables = [];
    if (!removed.includes('environment')) removed.push('environment');
  }
  projectPortableStartAutomations(preset, removed);
  return { preset, removed };
}

export function projectPortableRoleV1(source: RoleArtifactV1) {
  const role = { ...source };
  const removed: PortableStartOmissionV1[] = [];
  if (role.engine && isPersonalTarget(role.engine.agentTargetKey)) {
    delete role.engine;
    removed.push('agent');
  } else if (role.engine?.providerConnectionId) {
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
