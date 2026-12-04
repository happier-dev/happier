import type {
  VoiceProviderSettingsEnvelopeV1} from '@happier-dev/protocol/voice/realtime/providerSettings';
import type {
  VoiceRuntimePlatform,
} from '@happier-dev/protocol/voice/realtime/capabilities';

import {
  resolveLocalVoiceAdapterSettingsFromVoice,
} from '@/voice/local/localVoiceSettings';
import {
  projectVoiceProviderRequirements,
  projectVoiceReadinessRequirement,
  resolveVoiceRoleReadiness,
  type VoiceReadinessFact,
  type VoiceRoleReadiness,
} from '@/voice/registry/readiness';
import {
  projectVoiceProviderSettings,
  type VoiceProviderRegistry,
  type VoiceProviderRegistryEntry,
  type VoiceProviderSettingsProjection,
} from '@/voice/registry/providerRegistry';
import { projectVoiceSpeechCredentialReadiness } from '@/voice/registry/speechCredentialReadiness';
import { projectVoiceSpeechEndpointReadiness } from '@/voice/registry/speechEndpointReadiness';
import type {
  VoiceProviderLocalAvailability,
} from '@/voice/settings/voiceProviderLocalAvailability';
import type { SavedSecretReferenceResolution } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { projectVoiceExecutionMachineReadiness, type VoiceExecutionMachineSelection } from '@/voice/settings/executionMachine';
import {
  projectVoiceDaemonModelReadinessFact,
  projectVoiceDaemonRuntimeReadinessFact,
  resolveVoiceDaemonHeavyAudioReadiness,
} from '@/voice/settings/voiceProviderLocalAvailability';
import {
  resolveLocalNeuralExecutionPolicy,
} from '@/voice/runtime/daemonInference/daemonVoiceInferencePolicy';

import {
  projectVoiceDictationRuntimeSettings,
} from './voiceDictationRuntimeSettings';

type VoiceDictationProviderProjection = Readonly<{
  providerId: string;
  providerEnvelope: VoiceProviderSettingsEnvelopeV1 | null;
  entry: VoiceProviderRegistryEntry | null;
  settingsProjection: VoiceProviderSettingsProjection | null;
  usesDaemonLocalNeural: boolean;
  nativeLocalNeuralPackId: string | null;
}>;

export type VoiceDictationNativeLocalNeuralModelSelection = Readonly<{
  providerId: string;
  packId: string | null;
}>;

function projectVoiceDictationProvider(input: Readonly<{
  registry: VoiceProviderRegistry;
  settings: any;
  platform: VoiceRuntimePlatform | 'unknown';
}>): VoiceDictationProviderProjection {
  const { source, settings: runtimeSettings } = projectVoiceDictationRuntimeSettings(input.settings, input.registry);
  if (source === 'hosted') return {
    providerId: 'hosted', providerEnvelope: null, entry: null, settingsProjection: null,
    usesDaemonLocalNeural: false, nativeLocalNeuralPackId: null,
  };
  const localStt = resolveLocalVoiceAdapterSettingsFromVoice(runtimeSettings.voice).config.stt;
  const providerId = localStt.provider;
  const providerEnvelope = runtimeSettings.voice.providers[providerId] ?? null;
  const entry = input.registry.get(providerId);
  const settingsProjection = entry
    ? projectVoiceProviderSettings(entry, providerEnvelope)
    : null;
  const usesDaemonLocalNeural = providerId === 'local_neural'
    && resolveLocalNeuralExecutionPolicy({
      requestedExecution: localStt.localNeural.execution,
      platformOs: input.platform,
    }).preferredExecution === 'daemon';
  return Object.freeze({
    providerId,
    providerEnvelope,
    entry,
    settingsProjection,
    usesDaemonLocalNeural,
    nativeLocalNeuralPackId: providerId === 'local_neural' && !usesDaemonLocalNeural
      ? localStt.localNeural.assetId
      : null,
  });
}

/**
 * Resolves the exact native pack consumed by the Dictation runtime snapshot.
 * This deliberately follows the same explicit/same-as-local selection owner
 * as capture and readiness instead of consulting a settings-row-local choice.
 */
export function resolveVoiceDictationNativeLocalNeuralPackId(input: Readonly<{
  registry: VoiceProviderRegistry;
  settings: any;
  platform: VoiceRuntimePlatform | 'unknown';
}>): string | null {
  return resolveVoiceDictationNativeLocalNeuralModelSelection(input).packId;
}

export function resolveVoiceDictationNativeLocalNeuralModelSelection(input: Readonly<{
  registry: VoiceProviderRegistry;
  settings: any;
  platform: VoiceRuntimePlatform | 'unknown';
}>): VoiceDictationNativeLocalNeuralModelSelection {
  const projection = projectVoiceDictationProvider(input);
  return Object.freeze({
    providerId: projection.providerId,
    packId: projection.nativeLocalNeuralPackId,
  });
}

/**
 * Sole Dictation projection for whether its selected STT path needs the shared
 * execution-machine setting. Provider declarations own static requirements;
 * Local Neural adds the canonical device/daemon execution policy.
 */
export function resolveVoiceDictationExecutionMachineRequirement(input: Readonly<{
  registry: VoiceProviderRegistry;
  settings: any;
  platform: VoiceRuntimePlatform | 'unknown';
}>): boolean {
  const projection = projectVoiceDictationProvider(input);
  if (projection.usesDaemonLocalNeural) return true;
  if (!projection.entry) return false;
  if (projection.settingsProjection !== null && projection.settingsProjection.status !== 'ready') return false;
  return projectVoiceProviderRequirements(
    projection.entry,
    projection.settingsProjection?.modeId ?? null,
  )?.includes('execution_machine') === true;
}

/**
 * Passive readiness projection. It reads only already-loaded settings,
 * machine, runtime, and model facts; it never opens a microphone, sends audio,
 * or starts a provider operation.
 */
export function resolveVoiceDictationReadiness(input: Readonly<{
  connectedPurposes: Parameters<typeof projectVoiceSpeechCredentialReadiness>[0]['connectedPurposes'];
  registry: VoiceProviderRegistry;
  settings: any;
  platform: VoiceRuntimePlatform | 'unknown';
  executionMachineId: string | null;
  hostedVoiceEnabled?: boolean;
  executionMachineSelectionKind?: VoiceExecutionMachineSelection['kind'];
  localAvailability: VoiceProviderLocalAvailability;
  /** Passive installed-pack fact for the exact native Local Neural STT selection. */
  nativeLocalNeuralModel?: VoiceReadinessFact;
  rawCredentialAuthorization?: NonNullable<Parameters<
    typeof projectVoiceSpeechCredentialReadiness
  >[0]['rawAuthorization']>;
  resolveSavedSecret?: (ref: string) => SavedSecretReferenceResolution;
}>): VoiceRoleReadiness {
  const projection = projectVoiceDictationProvider(input);
  const { providerId, providerEnvelope, settingsProjection } = projection;
  if (providerId === 'hosted') {
    const enabled = input.hostedVoiceEnabled ?? input.localAvailability.hostedVoiceEnabled;
    return projectVoiceReadinessRequirement('dictation_stt', providerId, 'server_feature',
      enabled === true ? 'ready' : enabled === false ? 'missing' : 'unknown')
      ?? { role: 'dictation_stt', providerId, status: 'ready', code: 'ready', reasonKey: 'voice.readiness.ready', recoveryAction: 'none' };
  }
  const daemonPrerequisiteReadiness = projection.usesDaemonLocalNeural
    ? resolveVoiceDaemonHeavyAudioReadiness({
        role: 'dictation_stt',
        providerId,
        daemon: input.localAvailability.daemon,
        executionMachineId: input.executionMachineId,
        executionMachineSelectionKind: input.executionMachineSelectionKind,
      })
    : null;
  if (
    daemonPrerequisiteReadiness?.code === 'server_feature_disabled'
    || daemonPrerequisiteReadiness?.code === 'execution_machine_missing'
    || daemonPrerequisiteReadiness?.code === 'execution_machine_incompatible'
    || daemonPrerequisiteReadiness?.code === 'execution_machine_unknown'
  ) {
    return daemonPrerequisiteReadiness;
  }
  const readiness = resolveVoiceRoleReadiness({
    registry: input.registry,
    role: 'dictation_stt',
    providerId,
    platform: input.platform,
    modeId: settingsProjection?.modeId ?? null,
    settingsRequirements: settingsProjection?.requirements,
    localAvailability: input.localAvailability,
    facts: {
      settings: settingsProjection?.status ?? 'ready',
      executionMachine: projectVoiceExecutionMachineReadiness(input.executionMachineSelectionKind, input.executionMachineId),
      endpoint: projectVoiceSpeechEndpointReadiness({
        registry: input.registry,
        role: 'dictation_stt',
        providerId,
        providerEnvelope,
        executionMachineId: input.executionMachineId,
      }),
      runtime: projection.usesDaemonLocalNeural
        ? projectVoiceDaemonRuntimeReadinessFact(input.localAvailability.daemon)
        : 'ready',
      model: projection.usesDaemonLocalNeural
        ? projectVoiceDaemonModelReadinessFact(input.localAvailability.daemon)
        : providerId === 'local_neural'
          ? input.nativeLocalNeuralModel ?? 'unknown'
          : 'ready',
      credential: projectVoiceSpeechCredentialReadiness({
        registry: input.registry,
        role: 'dictation_stt',
        providerId,
        settings: {
          voiceSettingsV1: input.settings.voiceSettingsV1,
          secrets: Array.isArray(input.settings?.secrets) ? input.settings.secrets : [],
        },
        connectedPurposes: input.connectedPurposes,
        executionMachineId: input.executionMachineId,
        providerEnvelope,
        rawAuthorization: input.rawCredentialAuthorization ?? null,
        resolveSavedSecret: input.resolveSavedSecret,
      }),
    },
  });
  if (readiness.status === 'ready' && daemonPrerequisiteReadiness) {
    return daemonPrerequisiteReadiness;
  }
  return readiness;
}
