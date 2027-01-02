import type {
  VoiceReadinessRequirement,
  VoiceReadinessRole,
  VoiceRuntimePlatform,
} from '@happier-dev/protocol/voice/realtime/capabilities';

import { resolveVoiceDeviceSpeechRolePath } from '@/voice/settings/resolveVoiceProviderAvailability';
import type { UnrecognisedSpeechLanguage } from '@/voice/local/localVoiceSettings';
import type { VoiceProviderLocalAvailability } from '@/voice/settings/voiceProviderLocalAvailability';
import type { VoiceAttemptRecoveryRuntimeTarget } from '@/voice/agent/voiceAgentRecoveryTarget';
import type { VoiceSelectedAgentRuntimeReadiness } from '@/voice/agent/projectVoiceAgentSelection';
import { getBundledDirectSpeech } from './internalContributions';

import {
  type VoiceProviderRegistry,
  type VoiceProviderRegistryEntry,
  type VoiceProviderCredentialReadinessProjection,
} from './providerRegistry';

export type VoiceReadinessFact = 'ready' | 'missing' | 'installing' | 'incompatible' | 'unknown';
export type VoiceRuntimeReadinessFact = VoiceSelectedAgentRuntimeReadiness | 'feature_disabled';
export type VoiceModelReadinessFact = VoiceReadinessFact | 'language_unavailable';
export type VoiceServerFeatureReadinessFact = VoiceReadinessFact | 'policy_disabled';
/** `machine_required`: only a Machine can use this key, and none is reachable. */
export type VoiceCredentialReadinessFact = VoiceReadinessFact | 'approval_required' | 'machine_required';
export type VoiceProviderCredentialSourceKind = 'none' | 'savedSecret' | 'connectedAccount';
export type VoiceSettingsReadinessFact =
  | 'ready'
  | 'missing_required_setting'
  | 'needs_migration'
  | 'invalid'
  | 'unsupported_version'
  | 'unknown';

export type VoiceRoleReadinessFacts = Readonly<{
  settings: VoiceSettingsReadinessFact;
  serverFeature?: VoiceServerFeatureReadinessFact;
  executionMachine?: VoiceReadinessFact;
  credential?: VoiceCredentialReadinessFact;
  /** Canonical endpoint-policy fact, including exact-origin + selected-machine-bound consent. */
  endpoint?: VoiceReadinessFact;
  runtime?: VoiceRuntimeReadinessFact;
  model?: VoiceModelReadinessFact;
}>;

export type VoiceRoleReadiness = Readonly<{
  /** The same selected Agent and Machine used by Start; observation never acquires its runtime. */
  selectedAgent?: Readonly<{ title: string; needsSignIn: boolean; machineLabel?: string | null; runtimeTarget: VoiceAttemptRecoveryRuntimeTarget | null }>;
  /** With `language_unavailable`: what the chosen speech model can't recognise. */
  unrecognisedSpeechLanguage?: UnrecognisedSpeechLanguage;
  role: VoiceReadinessRole;
  providerId: string | null;
  status: 'ready' | 'needs_setup' | 'unavailable' | 'installing' | 'incompatible';
  code: string;
  reasonKey: string;
  recoveryAction: 'open_features' | 'none' | 'retry' | 'select_provider' | 'open_provider_settings' | 'select_execution_machine' | 'configure_credential' | 'review_credential_access' | 'configure_endpoint' | 'install_model' | 'switch_provider';
}>;

export function projectHostedModeAvailabilityReadiness(input: Readonly<{
  providerId: string;
  role: VoiceRoleReadiness['role'];
  modeId: string | null;
  hostedEnabled: boolean;
  unavailableCause?: 'hosted_voice_unconfigured';
}>): VoiceRoleReadiness | null {
  if (input.modeId !== 'happier' || input.hostedEnabled) return null;
  const code = input.unavailableCause ?? 'server_feature_disabled';
  return Object.freeze({ role: input.role, providerId: input.providerId, status: 'unavailable',
    code, reasonKey: `voice.readiness.${code}`, recoveryAction: 'switch_provider' });
}

export function resolveVoiceProviderCredentialFact(input: Readonly<{
  sourceKind: 'built_in' | 'bundled' | 'external';
  projectedCredential: Pick<VoiceProviderCredentialReadinessProjection, 'status'> | null;
  hasAccountCredentialSlot: boolean;
  hasAccountCredentialReference: boolean;
}>): VoiceCredentialReadinessFact {
  // Only an absent projection admits the external Account fallback. An explicit
  // unknown must remain unknown even when a last-known reference exists.
  if (input.projectedCredential) return input.projectedCredential.status;
  if (input.sourceKind !== 'external') return 'unknown';
  return input.hasAccountCredentialSlot ? input.hasAccountCredentialReference ? 'ready' : 'missing' : 'unknown';
}

export function isVoiceRoleSelectableForConfiguration(input: Readonly<{
  readiness: VoiceRoleReadiness;
  credentialConfigurationAvailable: boolean;
  passiveRuntimeCheckAvailable: boolean;
}>): boolean {
  if (input.readiness.status === 'ready' || input.readiness.status === 'needs_setup') return true;
  if (input.readiness.status === 'unavailable'
    && input.readiness.code === 'runtime_unknown'
    && input.passiveRuntimeCheckAvailable) {
    // Selection is required to expose the passive setup check that can refine
    // this unknown fact; runnable readiness remains unavailable until then.
    return true;
  }
  return input.readiness.status === 'unavailable'
    && input.readiness.recoveryAction === 'configure_credential'
    && input.credentialConfigurationAvailable;
}

function result(
  role: VoiceReadinessRole,
  providerId: string | null,
  status: VoiceRoleReadiness['status'],
  code: string,
  recoveryAction: VoiceRoleReadiness['recoveryAction'],
  reasonKey = `voice.readiness.${code}`,
): VoiceRoleReadiness {
  return Object.freeze({
    role,
    providerId,
    status,
    code,
    reasonKey,
    recoveryAction,
  });
}

const FACT_FIELD_BY_REQUIREMENT = {
  server_feature: 'serverFeature',
  execution_machine: 'executionMachine',
  credential: 'credential',
  endpoint: 'endpoint',
  runtime: 'runtime',
  model: 'model',
} as const satisfies Record<VoiceReadinessRequirement, keyof VoiceRoleReadinessFacts>;

const RECOVERY_BY_REQUIREMENT = {
  server_feature: 'switch_provider',
  execution_machine: 'select_execution_machine',
  credential: 'configure_credential',
  endpoint: 'configure_endpoint',
  runtime: 'switch_provider',
  model: 'install_model',
} as const satisfies Record<VoiceReadinessRequirement, VoiceRoleReadiness['recoveryAction']>;

export function projectVoiceReadinessRequirement(
  role: VoiceReadinessRole,
  providerId: string,
  requirement: VoiceReadinessRequirement,
  fact: VoiceModelReadinessFact | VoiceCredentialReadinessFact | VoiceServerFeatureReadinessFact | VoiceRuntimeReadinessFact | undefined,
): VoiceRoleReadiness | null {
  if (fact === 'ready') return null;
  if (requirement === 'server_feature' && fact === 'policy_disabled') {
    return result(role, providerId, 'needs_setup', 'feature_policy_disabled', 'open_features');
  }
  if (requirement === 'runtime' && fact === 'feature_disabled') {
    return result(role, providerId, 'unavailable', 'runtime_feature_disabled', 'none', 'common.disabled');
  }
  if (requirement === 'credential' && fact === 'approval_required') {
    return result(role, providerId, 'needs_setup', 'credential_approval_required', 'review_credential_access');
  }
  // This historical Machine fact means unreachable, not incompatible software.
  if (requirement === 'execution_machine' && fact === 'incompatible') {
    return result(role, providerId, 'unavailable', 'execution_machine_incompatible', 'select_execution_machine');
  }
  if (fact === 'installing') {
    return result(role, providerId, 'installing', `${requirement}_installing`, RECOVERY_BY_REQUIREMENT[requirement]);
  }
  if (fact === 'missing') {
    if (requirement === 'server_feature') {
      return result(role, providerId, 'unavailable', 'server_feature_disabled', RECOVERY_BY_REQUIREMENT[requirement]);
    }
    return result(role, providerId, 'needs_setup', `${requirement}_missing`, RECOVERY_BY_REQUIREMENT[requirement]);
  }
  if (requirement === 'model' && fact === 'language_unavailable') {
    return result(role, providerId, 'incompatible', fact, 'switch_provider');
  }
  if (fact === 'incompatible') {
    return result(role, providerId, 'incompatible', `${requirement}_incompatible`, RECOVERY_BY_REQUIREMENT[requirement]);
  }
  // A machine-side fact that could not be observed is checked again; switching provider does not answer it.
  return result(role, providerId, 'unavailable', `${requirement}_unknown`,
    requirement === 'execution_machine' || requirement === 'runtime' || requirement === 'model' ? 'retry' : RECOVERY_BY_REQUIREMENT[requirement]);
}

/** Settings and Start share the Machine requirement for plugin-delivered adapters. */
export function resolveVoiceConversationAdapterMachineReadiness(input: Readonly<{
  entry: VoiceProviderRegistryEntry | null;
  role: VoiceReadinessRole;
  executionMachine: VoiceReadinessFact | undefined;
  credentialSourceKind?: VoiceProviderCredentialSourceKind | null;
  modeId?: string | null;
  settingsRequirements?: readonly VoiceReadinessRequirement[];
}>): VoiceRoleReadiness | null {
  if (!input.entry || !projectVoiceProviderRequirements(
    input.entry, input.modeId, input.credentialSourceKind, input.settingsRequirements ?? [],
  )?.includes('execution_machine')) return null;
  return projectVoiceReadinessRequirement(input.role, input.entry.providerId, 'execution_machine', input.executionMachine);
}

/** Sole owner for descriptor and selected-mode requirement projection. */
export function projectVoiceProviderRequirements(
  entry: VoiceProviderRegistryEntry,
  modeId: string | null | undefined,
  credentialSourceKind?: VoiceProviderCredentialSourceKind | null,
  settingsRequirements?: readonly VoiceReadinessRequirement[],
): readonly VoiceReadinessRequirement[] | null {
  const declaredRequirements = settingsRequirements ?? (!entry.requirementsByMode
    ? entry.requirements
    : !modeId || !Object.prototype.hasOwnProperty.call(entry.requirementsByMode, modeId)
      ? null
      : entry.requirementsByMode[modeId] ?? null);
  // A bundled client can prepare directly with an admitted SavedSecret. The
  // credential owner still enforces the recipient, policy and actual use route.
  const preparesWithOwnKey = credentialSourceKind === 'savedSecret'
    && entry.source.kind === 'bundled' && entry.kind === 'voice.conversation-provider.v1'
    && entry.declaration?.kind === 'conversation'
    && entry.declaration.credentials?.sources.some(source => source.kind === 'savedSecret'
      && source.operationProjections?.some(operation =>
        operation.kind === 'recipientCredential' && operation.phase === 'prepare'));
  // A bundled client can use the mode's own connection when its official
  // credential requirement is inactive. A dormant binding cannot choose placement.
  const usesModeConnection = entry.source.kind === 'bundled' && entry.kind === 'voice.conversation-provider.v1'
    && entry.declaration?.credentials?.requirement.kind === 'when_setting_equals'
    && Boolean(modeId && declaredRequirements && !declaredRequirements.includes('credential'));
  if (usesModeConnection) return declaredRequirements;
  const requiresMachine = credentialSourceKind === 'connectedAccount'
    || (entry.kind === 'voice.conversation-provider.v1' && entry.source.kind !== 'built_in' && !preparesWithOwnKey);
  if (!requiresMachine && declaredRequirements?.includes('execution_machine') && getBundledDirectSpeech(entry)) {
    return declaredRequirements.filter(requirement => requirement !== 'execution_machine');
  }
  if (!declaredRequirements || !requiresMachine) {
    return declaredRequirements;
  }
  return declaredRequirements.includes('execution_machine')
    ? declaredRequirements
    : Object.freeze([...declaredRequirements, 'execution_machine']);
}

type ResolveVoiceRoleReadinessInput = Readonly<{
  registry: VoiceProviderRegistry;
  role: VoiceReadinessRole;
  providerId: string | null;
  platform: VoiceRuntimePlatform | 'unknown';
  modeId?: string | null;
  settingsRequirements?: readonly VoiceReadinessRequirement[];
  credentialSourceKind?: VoiceProviderCredentialSourceKind | null;
  localAvailability?: VoiceProviderLocalAvailability;
  passiveSetupUnavailable?: boolean;
  facts: VoiceRoleReadinessFacts;
}>;

function resolveVoiceRoleReadinessInternal(
  input: ResolveVoiceRoleReadinessInput,
  includePassiveSetupRequirements: boolean,
): VoiceRoleReadiness {
  if (!input.providerId) {
    return result(input.role, null, 'needs_setup', 'provider_unselected', 'select_provider');
  }
  const entry = input.registry.get(input.providerId);
  if (!entry) {
    return result(input.role, input.providerId, 'unavailable', 'contribution_unavailable', 'select_provider');
  }
  if (!entry.roles.includes(input.role)) {
    return result(input.role, input.providerId, 'incompatible', 'role_unsupported', 'switch_provider');
  }
  if (input.platform === 'unknown'
    || !entry.supportedPlatforms.includes(input.platform)) {
    return result(input.role, input.providerId, 'incompatible', 'platform_unsupported', 'switch_provider');
  }
  if (input.facts.settings !== 'ready') {
    if (input.facts.settings === 'unsupported_version') {
      return result(input.role, input.providerId, 'incompatible', 'settings_unsupported_version', 'open_provider_settings');
    }
    if (input.facts.settings === 'unknown') {
      return result(input.role, input.providerId, 'unavailable', 'settings_unknown', 'open_provider_settings');
    }
    return result(input.role, input.providerId, 'needs_setup', `settings_${input.facts.settings}`, 'open_provider_settings');
  }
  const declaredRequirements = projectVoiceProviderRequirements(
    entry, input.modeId, input.credentialSourceKind, input.settingsRequirements,
  );
  if (!declaredRequirements) {
    return result(input.role, input.providerId, 'needs_setup', 'provider_mode_unknown', 'open_provider_settings');
  }
  const requirements = includePassiveSetupRequirements
    ? Object.freeze(Array.from(new Set<VoiceReadinessRequirement>([
        ...declaredRequirements,
        ...(entry.providerSettings?.connectedServicesBinding ? ['credential'] as const : []),
      ])))
    : declaredRequirements;
  for (const declared of requirements) {
    const requirement = declared === 'credential' && input.facts.credential === 'machine_required'
      ? 'execution_machine' : declared;
    const projected = projectVoiceReadinessRequirement(
      input.role,
      input.providerId,
      requirement,
      input.facts[FACT_FIELD_BY_REQUIREMENT[requirement]],
    );
    if (projected) return projected;
  }
  if (entry.localReadiness?.kind === 'device_speech') {
    const path = resolveVoiceDeviceSpeechRolePath({
      role: input.role,
      platformOs: input.platform,
      local: input.localAvailability,
    });
    if (path && !path.runnable) {
      const code = path.readiness === 'unknown'
        ? 'device_stt_availability_unknown'
        : 'device_stt_unavailable';
      return result(input.role, input.providerId, 'unavailable', code, 'switch_provider');
    }
  }
  return result(input.role, input.providerId, 'ready', 'ready', 'none');
}

export function resolveVoiceRoleReadiness(
  input: ResolveVoiceRoleReadinessInput,
): VoiceRoleReadiness {
  return resolveVoiceRoleReadinessInternal(input, false);
}

export function resolveVoicePassiveSetupReadiness(
  input: ResolveVoiceRoleReadinessInput,
): VoiceRoleReadiness {
  const readiness = resolveVoiceRoleReadinessInternal(input, true);
  return input.passiveSetupUnavailable
    && readiness.code === 'runtime_unknown'
    && readiness.recoveryAction === 'retry'
    ? Object.freeze({ ...readiness, recoveryAction: 'none' as const })
    : readiness;
}
