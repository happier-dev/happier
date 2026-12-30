import type { FeatureAvailabilityArm } from '@/hooks/server/resolveFeatureAvailabilityArm';
import { resolveStoredVoiceProviderId, resolveVoiceProviderId } from './resolveVoiceProviderId';
import type { Settings } from '@/sync/domains/settings/settings';
import type { ConnectedPurposeCatalogV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import type { VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import {
  parseLocalVoiceSttSettings,
  parseLocalVoiceTtsSettings,
  resolveLocalVoiceAdapterSettingsFromVoice,
} from '@/voice/local/localVoiceSettings';
import type {
  VoiceCredentialReadinessFact,
  VoiceModelReadinessFact,
  VoiceReadinessFact,
  VoiceRoleReadiness,
  VoiceSettingsReadinessFact,
  VoiceServerFeatureReadinessFact,
} from '@/voice/registry/readiness';
import { resolveVoiceRoleReadiness } from '@/voice/registry/readiness';
import type { VoiceSelectedAgentRuntimeReadiness } from '@/voice/agent/projectVoiceAgentSelection';
import { VOICE_AGENT_SELECTION_UNAVAILABLE_ERROR_CODE } from '@/voice/agent/projectVoiceConfiguredAgentTarget';
import { resolveVoiceMachineErrorTranslationKey } from '@/voice/runtime/machine/voiceMachineErrorCopy';
import { projectVoiceProviderSettings, type VoiceProviderRegistry } from '@/voice/registry/providerRegistry';
import type { SavedSecretReferenceResolution } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { projectVoiceSpeechCredentialReadiness } from '@/voice/registry/speechCredentialReadiness';
import { projectVoiceSpeechEndpointReadiness } from '@/voice/registry/speechEndpointReadiness';
import { resolveLocalNeuralExecutionPolicy } from '@/voice/runtime/daemonInference/daemonVoiceInferencePolicy';
import { projectVoiceExecutionMachineReadiness, type VoiceExecutionMachineSelection } from './executionMachine';

import {
  resolveVoiceDeviceSpeechRolePath,
  type ResolveVoiceProviderAvailabilityInput,
  type VoiceLocalProviderModeAvailability,
} from './resolveVoiceProviderAvailability';
import {
  isVoiceDaemonFeatureOrMachineReadiness,
  projectVoiceDaemonExecutionMachineReadinessFact,
  projectVoiceDaemonModelReadinessFact,
  projectVoiceDaemonRuntimeReadinessFact,
  projectVoiceServerFeatureReadinessFact,
  resolveVoiceDaemonHeavyAudioReadiness,
} from './voiceProviderLocalAvailability';

type VoiceReadinessPlatform = 'web' | 'ios' | 'android' | 'macos' | 'windows' | 'linux' | 'unknown';

export type LocalVoiceSpeechReadiness = Readonly<{
  hear: VoiceRoleReadiness | null;
  speak: VoiceRoleReadiness | null;
}>;

/** The card preserves exact daemon feature/target recovery ahead of aggregate unknowns. */
export function projectLocalConversationProviderReadiness(
  facts: Pick<ReturnType<typeof projectLocalConversationReadinessFacts>, 'daemonRouteReadiness' | 'thinkReadiness'>,
  projected: VoiceRoleReadiness,
): VoiceRoleReadiness {
  const daemon = facts.daemonRouteReadiness;
  return daemon && (isVoiceDaemonFeatureOrMachineReadiness(daemon) || projected.code === 'execution_machine_missing')
    ? daemon : projected.code.startsWith('runtime_') && facts.thinkReadiness.status !== 'ready'
      && (facts.thinkReadiness.selectedAgent || facts.thinkReadiness.code === VOICE_AGENT_SELECTION_UNAVAILABLE_ERROR_CODE) ? facts.thinkReadiness : projected;
}

function projectPathFact(
  path: VoiceLocalProviderModeAvailability['paths'][keyof VoiceLocalProviderModeAvailability['paths']],
): VoiceReadinessFact {
  if (path.runnable) return 'ready';
  if (path.readiness === 'installing') return 'installing';
  if (path.readiness === 'installable') return 'missing';
  if (path.readiness === 'unknown') return 'unknown';
  if (path.readiness === 'error') return 'incompatible';
  return 'missing';
}

function projectUnselectedRuntimeFact(
  local: VoiceLocalProviderModeAvailability,
): VoiceReadinessFact {
  if (local.runnable) return 'ready';
  if (Object.values(local.paths).some((path) => path.readiness === 'installing')) return 'installing';
  if (local.enabled) return 'missing';
  if (Object.values(local.paths).some((path) => path.readiness === 'unknown')) return 'unknown';
  return 'incompatible';
}

/** Read aloud is an admitted Voice action; raw Speak remains available for setup previews. */
export function projectVoiceReadAloudAdmissionReadiness(input: Readonly<{
  voice: Pick<VoiceSettings, 'providerId'>;
  registry?: VoiceProviderRegistry;
  voiceAvailability: FeatureAvailabilityArm;
}>): VoiceRoleReadiness | null {
  const providerId = resolveStoredVoiceProviderId(input.voice.providerId);
  const failure = (status: VoiceRoleReadiness['status'], code: string,
    recoveryAction: VoiceRoleReadiness['recoveryAction']): VoiceRoleReadiness => Object.freeze({
      role: 'conversation_tts', providerId, status, code, reasonKey: `voice.readiness.${code}`, recoveryAction,
    });
  if (!providerId) return failure('needs_setup', 'provider_unselected', 'select_provider');
  if (!resolveVoiceProviderId(providerId, input.registry)) return failure('unavailable', 'contribution_unavailable', 'select_provider');
  if (input.voiceAvailability === 'available') return null;
  if (input.voiceAvailability === 'policy_disabled') return failure('needs_setup', 'voice_feature_policy_disabled', 'open_features');
  if (input.voiceAvailability === 'server_disabled') return failure('unavailable', 'server_feature_disabled', 'none');
  if (input.voiceAvailability === 'unsupported' || input.voiceAvailability === 'unsupported_context') {
    return failure('unavailable', 'platform_unsupported', 'none');
  }
  return failure('unavailable', 'server_feature_unknown', 'none');
}

export function projectLocalConversationReadinessFacts(input: Readonly<{
  registry: VoiceProviderRegistry;
  voice: VoiceSettings;
  voiceSettingsV1: Settings['voiceSettingsV1'];
  secrets: Settings['secrets'];
  connectedPurposes: ConnectedPurposeCatalogV1 | null;
  platform: VoiceReadinessPlatform;
  local: VoiceLocalProviderModeAvailability;
  localInput: ResolveVoiceProviderAvailabilityInput['local'];
  executionMachineId: string | null | undefined;
  executionMachineSelectionKind?: VoiceExecutionMachineSelection['kind'];
  voiceAgentAvailability: FeatureAvailabilityArm;
  voiceAvailability?: FeatureAvailabilityArm;
  /** Selected Agent's observed inventory readiness; never a speech runtime fact. */
  voiceAgentRuntime?: VoiceSelectedAgentRuntimeReadiness;
  agentSelectionErrorCode?: typeof VOICE_AGENT_SELECTION_UNAVAILABLE_ERROR_CODE;
  selectedAgent?: VoiceRoleReadiness['selectedAgent'];
  rawCredentialAuthorizationByContribution?: Readonly<Record<string, Readonly<{
    contribution: Readonly<{ pluginId: string; localId: string }>;
    machineId: string | null;
    realm: 'daemon';
    phase: 'speech';
    status: 'ready' | 'approval_required' | 'unknown';
  }>>>;
  resolveSavedSecret?: (ref: string) => SavedSecretReferenceResolution;
}>): Readonly<{
  settings: VoiceSettingsReadinessFact;
  serverFeature: VoiceServerFeatureReadinessFact;
  executionMachine: VoiceReadinessFact;
  runtime: VoiceSelectedAgentRuntimeReadiness;
  model: VoiceModelReadinessFact;
  endpoint: VoiceReadinessFact;
  credential: VoiceCredentialReadinessFact;
  daemonRouteReadiness: VoiceRoleReadiness | null;
  speechReadiness: LocalVoiceSpeechReadiness;
  readAloudReadiness: VoiceRoleReadiness | null;
  thinkReadiness: VoiceRoleReadiness;
}> {
  const local = resolveLocalVoiceAdapterSettingsFromVoice(input.voice);
  const stt = parseLocalVoiceSttSettings(local.config.stt);
  const tts = parseLocalVoiceTtsSettings(local.config.tts);
  const endpointFacts = [
    projectVoiceSpeechEndpointReadiness({
      registry: input.registry,
      role: 'conversation_stt',
      providerId: stt.provider,
      providerEnvelope: input.voice.providers[stt.provider] ?? null,
    }),
    projectVoiceSpeechEndpointReadiness({
      registry: input.registry,
      role: 'conversation_tts',
      providerId: tts.provider,
      providerEnvelope: input.voice.providers[tts.provider] ?? null,
    }),
  ] as const;
  const endpoint: VoiceReadinessFact = endpointFacts.includes('missing')
    ? 'missing'
    : endpointFacts.includes('incompatible')
      ? 'incompatible'
      : endpointFacts.includes('unknown')
        ? 'unknown'
        : 'ready';
  const credentialFacts = [
    projectVoiceSpeechCredentialReadiness({
      registry: input.registry,
      role: 'conversation_stt',
      providerId: stt.provider,
      settings: {
        voiceSettingsV1: input.voiceSettingsV1,
        secrets: input.secrets,
      },
      connectedPurposes: input.connectedPurposes,
      executionMachineId: input.executionMachineId,
      providerEnvelope: input.voice.providers[stt.provider] ?? null,
      rawAuthorization: input.rawCredentialAuthorizationByContribution?.[stt.provider] ?? null,
      resolveSavedSecret: input.resolveSavedSecret,
    }),
    projectVoiceSpeechCredentialReadiness({
      registry: input.registry,
      role: 'conversation_tts',
      providerId: tts.provider,
      settings: {
        voiceSettingsV1: input.voiceSettingsV1,
        secrets: input.secrets,
      },
      connectedPurposes: input.connectedPurposes,
      executionMachineId: input.executionMachineId,
      providerEnvelope: input.voice.providers[tts.provider] ?? null,
      rawAuthorization: input.rawCredentialAuthorizationByContribution?.[tts.provider] ?? null,
      resolveSavedSecret: input.resolveSavedSecret,
    }),
  ] as const;
  const credential: VoiceCredentialReadinessFact = credentialFacts.includes('missing')
    ? 'missing'
    : credentialFacts.includes('machine_required')
      ? 'machine_required'
    : credentialFacts.includes('approval_required')
      ? 'approval_required'
    : credentialFacts.includes('unknown')
      ? 'unknown'
      : 'ready';
  const conversation = local.adapterId === 'local_conversation' ? local.config : null;
  const serverFeature = conversation?.conversationMode !== 'agent'
    ? 'ready'
    : projectVoiceServerFeatureReadinessFact(input.voiceAgentAvailability);
  const adapterEntry = input.registry.get(local.adapterId);
  const adapterSettings = adapterEntry
    ? projectVoiceProviderSettings(adapterEntry, input.voice.providers[local.adapterId] ?? null)
    : null;
  const needsAgent = conversation?.conversationMode === 'agent';
  const thinkSettings: VoiceSettingsReadinessFact = adapterSettings?.status !== 'ready'
    ? adapterSettings?.status ?? 'unknown'
    : needsAgent && conversation.agent.agentSource === 'agent' && !conversation.agent.agentId.trim()
      ? 'missing_required_setting'
      : 'ready';
  const agentRuntime = input.agentSelectionErrorCode ? 'unknown' : input.voiceAgentRuntime ?? 'unknown';
  const agentReadiness = resolveVoiceRoleReadiness({
    registry: input.registry,
    role: 'conversation_stt',
    providerId: local.adapterId,
    platform: input.platform,
    settingsRequirements: needsAgent ? ['server_feature', 'execution_machine', 'runtime'] : [],
    facts: {
      settings: thinkSettings,
      serverFeature,
      executionMachine: projectVoiceExecutionMachineReadiness(input.executionMachineSelectionKind, input.executionMachineId),
      runtime: agentRuntime === 'pending' || agentRuntime === 'unavailable' ? 'unknown' : agentRuntime,
    },
  });
  const thinkReadiness: VoiceRoleReadiness = {
    ...agentReadiness,
    ...(agentReadiness.code === 'runtime_unknown' && input.agentSelectionErrorCode
      ? {
          status: 'needs_setup' as const,
          code: input.agentSelectionErrorCode,
          reasonKey: resolveVoiceMachineErrorTranslationKey('provider_setup_required', input.agentSelectionErrorCode),
          recoveryAction: 'open_provider_settings' as const,
        }
      : agentReadiness.code === 'runtime_unknown' && agentRuntime === 'unavailable'
        ? { code: 'runtime_unavailable', recoveryAction: 'retry' as const } : {}),
    ...(needsAgent && input.selectedAgent ? { selectedAgent: input.selectedAgent } : {}),
    ...(needsAgent && agentReadiness.code.startsWith('runtime_') && agentReadiness.code !== 'runtime_unknown'
      && input.selectedAgent ? {
        ...(input.selectedAgent.runtimeTarget ? { recoveryAction: 'open_provider_settings' as const } : {}),
        ...(input.selectedAgent.needsSignIn ? { code: 'agent_signed_out', reasonKey: 'settingsVoice.local.machineErrors.agent_signed_out' } : {}),
      } : {}),
  };
  const projectSpeechReadiness = (
    role: 'conversation_stt' | 'conversation_tts',
    providerId: string,
    roleEndpoint: VoiceReadinessFact,
    roleCredential: VoiceCredentialReadinessFact,
  ) => {
    const entry = input.registry.get(providerId);
    const settings = entry
      ? projectVoiceProviderSettings(entry, input.voice.providers[providerId] ?? null)
      : null;
    const settingsStatus: VoiceSettingsReadinessFact = adapterSettings?.status !== 'ready'
      ? adapterSettings?.status ?? 'unknown'
      : settings?.status ?? (entry?.projectSettings ? 'unknown' : 'ready');
    const speechRole = role === 'conversation_stt' ? 'stt' : 'tts';
    const requiresDaemonSpeech = providerId === 'local_neural' && resolveLocalNeuralExecutionPolicy({
      requestedExecution: speechRole === 'stt' ? stt.localNeural.execution : tts.localNeural.execution,
      platformOs: input.platform,
    }).preferredExecution === 'daemon';
    const daemonSpeech = requiresDaemonSpeech ? input.localInput?.daemon?.speech?.[speechRole] : undefined;
    const nativeModel = providerId === 'local_neural' && !requiresDaemonSpeech
      ? input.localInput?.nativeDevice?.speechModels?.[speechRole] : undefined;
    const daemonReadiness = requiresDaemonSpeech ? resolveVoiceDaemonHeavyAudioReadiness({
      role, providerId, daemon: input.localInput?.daemon,
      executionMachineId: input.executionMachineId,
      executionMachineSelectionKind: input.executionMachineSelectionKind,
    }) : null;
    const readiness = daemonReadiness ?? resolveVoiceRoleReadiness({
      registry: input.registry,
      role,
      providerId,
      platform: input.platform,
      localAvailability: input.localInput,
      modeId: settings?.modeId,
      settingsRequirements: settings?.requirements,
      facts: {
        settings: settingsStatus,
        executionMachine: projectVoiceExecutionMachineReadiness(input.executionMachineSelectionKind, input.executionMachineId),
        endpoint: roleEndpoint,
        credential: roleCredential,
        runtime: nativeModel === undefined ? projectVoiceDaemonRuntimeReadinessFact(daemonSpeech) : 'ready',
        model: nativeModel ?? projectVoiceDaemonModelReadinessFact(daemonSpeech),
      },
    });
    return { settings: settingsStatus, readiness: readiness.code.endsWith('_unknown')
      && readiness.code !== 'server_feature_unknown' ? null : readiness };
  };
  const hear = projectSpeechReadiness('conversation_stt', stt.provider, endpointFacts[0], credentialFacts[0]);
  const speak = projectSpeechReadiness('conversation_tts', tts.provider, endpointFacts[1], credentialFacts[1]);
  // Preserve the aggregate's exact endpoint repair before a leaf's generic
  // missing-setting result. Other required leaf settings still block readiness.
  const speechSettings = endpoint === 'missing' && adapterSettings?.status === 'ready'
    ? 'ready'
    : [hear.settings, speak.settings].find((fact) => fact !== 'ready') ?? 'ready';
  const settings = thinkSettings !== 'ready' ? thinkSettings : speechSettings;
  const speechReadiness: LocalVoiceSpeechReadiness = {
    hear: hear.readiness,
    speak: speak.readiness,
  };

  const readAloudReadiness = input.voiceAvailability === undefined ? null
    : projectVoiceReadAloudAdmissionReadiness({
      voice: input.voice, registry: input.registry, voiceAvailability: input.voiceAvailability,
    }) ?? speechReadiness.speak;

  if (input.voice.providerId !== 'local_conversation') {
    return {
      settings,
      serverFeature,
      executionMachine: input.executionMachineId != null ? 'ready' : 'missing',
      runtime: projectUnselectedRuntimeFact(input.local),
      model: 'ready',
      endpoint: 'ready',
      credential,
      daemonRouteReadiness: null,
      speechReadiness,
      readAloudReadiness,
      thinkReadiness,
    };
  }

  const selectedExecutions = [
    stt.provider === 'local_neural' ? stt.localNeural.execution : null,
    tts.provider === 'local_neural' ? tts.localNeural.execution : null,
  ].filter((execution): execution is NonNullable<typeof execution> => execution !== null);
  const requiresDaemon = selectedExecutions.some((execution) => (
    resolveLocalNeuralExecutionPolicy({
      requestedExecution: execution,
      platformOs: input.platform,
    }).preferredExecution === 'daemon'
  ));
  const executionMachine: VoiceReadinessFact = input.executionMachineSelectionKind === 'selected_unknown' ? 'unknown'
    : needsAgent && input.executionMachineSelectionKind === 'selected_unreachable'
    ? 'incompatible' : requiresDaemon
    ? input.executionMachineSelectionKind === 'selected_unreachable'
      ? 'incompatible'
      : projectVoiceDaemonExecutionMachineReadinessFact(
        input.localInput?.daemon,
        input.executionMachineId,
      )
    : input.executionMachineId != null ? 'ready' : 'missing';
  const daemonRouteReadiness = requiresDaemon
    ? resolveVoiceDaemonHeavyAudioReadiness({
        role: 'conversation_stt',
        providerId: 'local_conversation',
        daemon: input.localInput?.daemon,
        executionMachineId: input.executionMachineId,
        executionMachineSelectionKind: input.executionMachineSelectionKind,
      })
    : null;

  let runtime: VoiceReadinessFact;
  if (requiresDaemon) {
    runtime = projectVoiceDaemonRuntimeReadinessFact(input.localInput?.daemon);
  } else if (stt.provider === 'device') {
    const path = resolveVoiceDeviceSpeechRolePath({
      role: 'conversation_stt',
      platformOs: input.platform,
      local: input.localInput,
    });
    runtime = path ? projectPathFact(path) : 'unknown';
  } else {
    runtime = projectUnselectedRuntimeFact(input.local);
  }

  const nativeModels = input.localInput?.nativeDevice?.speechModels;
  const modelFacts: (VoiceModelReadinessFact | undefined)[] = [nativeModels?.stt, nativeModels?.tts];
  if (requiresDaemon) modelFacts.push(projectVoiceDaemonModelReadinessFact(input.localInput?.daemon));
  const model: VoiceModelReadinessFact = modelFacts.find(fact => fact === 'language_unavailable')
    ?? modelFacts.find(fact => fact && fact !== 'ready' && fact !== 'unknown')
    ?? (modelFacts.includes('unknown') || (selectedExecutions.length > 0 && modelFacts.every(fact => fact === undefined))
      ? 'unknown' : 'ready');

  return {
    settings,
    serverFeature,
    executionMachine,
    runtime: needsAgent && agentRuntime !== 'ready' ? agentRuntime : runtime,
    model,
    endpoint,
    credential,
    daemonRouteReadiness,
    speechReadiness,
    readAloudReadiness,
    thinkReadiness,
  };
}
