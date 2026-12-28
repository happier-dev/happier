import { describe, expect, it } from 'vitest';
import type { FeatureAvailabilityArm } from '@/hooks/server/resolveFeatureAvailabilityArm';

import { settingsParse, type Settings } from '@/sync/domains/settings/settings';
import {
  readLocalConversationVoiceSettings,
  voiceSettingsDefaults,
  writeLocalConversationVoiceSettings,
  writeVoiceProviderSettingsConfig,
} from '@/sync/domains/settings/voiceSettings';
import {
  saveAndUseAccountVoiceCredential,
  upsertAccountVoiceCredential,
} from '@/voice/credentials/accountVoiceCredential';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';

import {
  resolveVoiceProviderAvailability,
  type ResolveVoiceProviderAvailabilityInput,
} from './resolveVoiceProviderAvailability';
import { projectLocalConversationProviderReadiness, projectLocalConversationReadinessFacts } from './projectLocalConversationReadinessFacts';
import { buildVoiceConversationsPipeline } from './pipeline/voicePipelineSteps';
import { projectVoiceConfiguredAgentTarget } from '@/voice/agent/projectVoiceConfiguredAgentTarget';
import { getResolvedBackendCatalogEntries } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { projectVoiceProviderSettings } from '@/voice/registry/providerRegistry';
import { resolveVoiceRoleReadiness } from '@/voice/registry/readiness';
import { deriveVoiceSetupFacts } from './setup/voiceSetupFacts';
import { resolveVoiceReadinessTone } from './pipeline/presentVoicePipeline';

const registry = createDefaultVoiceProviderRegistry();
const executionMachineId = 'machine-a';
const localInput = {
  browserSpeech: { support: 'cloud_only' as const, onDevice: 'unsupported' as const },
  daemon: {
    featureEnabled: true,
    route: 'direct' as const,
    modelState: 'ready' as const,
    runtimeState: 'available' as const,
    pcmCapture: 'available' as const,
  },
  nativeDevice: { requested: false },
};
const local = resolveVoiceProviderAvailability({
  happierVoiceSupported: true,
  platformOs: 'web',
  local: localInput,
}).local;

function createLocalSettings(sttProvider: string, ttsProvider: string): Settings {
  const defaults = readLocalConversationVoiceSettings(voiceSettingsDefaults);
  const voice = writeLocalConversationVoiceSettings(
    {
      ...voiceSettingsDefaults,
      providerId: 'local_conversation',
    },
    {
      ...defaults,
      stt: { ...defaults.stt, provider: sttProvider },
      tts: { ...defaults.tts, provider: ttsProvider },
    },
  );
  return settingsParse({ voice });
}

function addCredential(
  settings: Settings,
  providerId: string,
  credentialSlotId: string,
  machineId: string | null = executionMachineId,
): Settings {
  const contribution = providerId === 'happier.voice.google/gemini-stt'
    ? { pluginId: 'happier.voice.google', localId: 'gemini-stt' }
    : providerId === 'happier.voice.google/google-cloud-tts'
      ? { pluginId: 'happier.voice.google', localId: 'google-cloud-tts' }
      : { pluginId: 'happier.voice.openai-compat', localId: 'stt' };
  const entry = registry.get(providerId);
  if (entry?.kind !== 'voice.speech-engine.v1' || entry.declaration?.kind !== 'speech') {
    throw new Error(`Expected speech fixture ${providerId}`);
  }
  return saveAndUseAccountVoiceCredential({
    settings,
    contribution,
    credentialSlotId: 'api_key',
    expectedSettingsVersion: 0,
    currentDeclaration: entry.declaration,
    machineId,
    value: `${providerId}-${credentialSlotId}`,
    generateId: () => `${providerId}-${credentialSlotId}-${machineId ?? 'account'}`,
    now: 1,
    expectedSecretId: null,
    expectedSecretUpdatedAt: null,
  }).settings;
}

function project(settings: Settings, voiceAvailability: FeatureAvailabilityArm = 'available') {
  return projectLocalConversationReadinessFacts({
    registry,
    voice: settings.voice,
    voiceSettingsV1: settings.voiceSettingsV1,
    secrets: settings.secrets,
    connectedPurposes: { v: 1, bindings: [] },
    platform: 'web',
    local,
    localInput,
    executionMachineId,
    voiceAgentAvailability: 'available',
    voiceAvailability,
    rawCredentialAuthorizationByContribution: Object.fromEntries(([
      ['happier.voice.google/gemini-stt', { pluginId: 'happier.voice.google', localId: 'gemini-stt' }],
      ['happier.voice.google/google-cloud-tts', { pluginId: 'happier.voice.google', localId: 'google-cloud-tts' }],
      ['happier.voice.openai-compat/stt', { pluginId: 'happier.voice.openai-compat', localId: 'stt' }],
    ] as const).map(([providerId, contribution]) => [providerId, {
      contribution,
      machineId: executionMachineId,
      realm: 'daemon' as const,
      phase: 'speech' as const,
      status: 'ready' as const,
    }])),
  });
}

describe('projectLocalConversationReadinessFacts credential readiness', () => {
  it.each(['missing', 'unknown'] as const)('keeps Same as session Agent readiness %s instead of reporting Ready', (voiceAgentRuntime) => {
    const settings = createLocalSettings('device', 'device');
    const current = readLocalConversationVoiceSettings(settings.voice);
    const voice = writeLocalConversationVoiceSettings(settings.voice, { ...current,
      conversationMode: 'agent', agent: { ...current.agent, agentSource: 'session' },
    });
    const facts = projectLocalConversationReadinessFacts({ registry, voice,
      voiceSettingsV1: settings.voiceSettingsV1, secrets: settings.secrets, connectedPurposes: { v: 1, bindings: [] },
      platform: 'web', local, localInput, executionMachineId, voiceAgentAvailability: 'available', voiceAgentRuntime,
    });
    expect(facts.thinkReadiness.status).not.toBe('ready');
    expect(facts.runtime).toBe(voiceAgentRuntime);
  });
  it.each([
    { runtimeState: 'available', modelState: 'ready', status: 'ready', code: 'ready' },
    { runtimeState: 'unavailable', modelState: 'ready', status: 'needs_setup', code: 'runtime_missing' },
    { runtimeState: 'available', modelState: 'missing', status: 'needs_setup', code: 'model_missing' },
  ] as const)('projects selected Kokoro Speak from its own admitted engine facts: $code', (scenario) => {
    const settings = createLocalSettings('local_neural', 'local_neural');
    const config = readLocalConversationVoiceSettings(settings.voice);
    const voice = writeLocalConversationVoiceSettings(settings.voice, {
      ...config,
      tts: { ...config.tts, localNeural: { ...config.tts.localNeural, model: 'kokoro', execution: 'daemon' } },
    });
    // Recognition is unavailable; it cannot disable independently runnable speech.
    const input = { ...localInput, daemon: { ...localInput.daemon,
      runtimeState: 'unavailable' as const, modelState: 'missing' as const,
      speech: { tts: { runtimeState: scenario.runtimeState, modelState: scenario.modelState } },
    } };
    const facts = projectLocalConversationReadinessFacts({
      registry, voice, voiceSettingsV1: settings.voiceSettingsV1, secrets: settings.secrets,
      connectedPurposes: null, platform: 'web', executionMachineId, voiceAgentAvailability: 'available',
      localInput: input,
      local: resolveVoiceProviderAvailability({ happierVoiceSupported: true, platformOs: 'web', local: input }).local,
    });
    expect(facts.speechReadiness.speak).toMatchObject({
      providerId: 'local_neural', status: scenario.status, code: scenario.code,
      reasonKey: `voice.readiness.${scenario.code}`,
    });
    const pipeline = buildVoiceConversationsPipeline({ voice, registry, serviceTitle: 'Local',
      machine: { machineId: executionMachineId, machineLabel: 'Computer' }, readiness: null,
      localSpeechReadiness: facts.speechReadiness, localThinkReadiness: facts.thinkReadiness });
    expect(pipeline?.pipeline.steps[2]?.readiness).toEqual(facts.speechReadiness.speak);
  });

  it.each([
    { arm: 'policy_disabled', code: 'feature_policy_disabled', tone: 'needs_setup', recovery: 'open_features' },
    { arm: 'server_disabled', code: 'server_feature_disabled', tone: 'waiting', recovery: 'switch_provider' },
    { arm: 'checking', code: 'server_feature_unknown', tone: 'unknown', recovery: 'switch_provider' },
    { arm: 'available', code: 'ready', tone: 'ready', recovery: 'none' },
  ] as const)('preserves the $arm feature arm across the shared hub and Think pipeline', ({ arm, code, tone, recovery }) => {
    const settings = createLocalSettings('device', 'device');
    const config = readLocalConversationVoiceSettings(settings.voice);
    const voice = writeLocalConversationVoiceSettings(settings.voice, {
      ...config, conversationMode: 'agent', agent: { ...config.agent, agentSource: 'session' },
    });
    const facts = projectLocalConversationReadinessFacts({
      registry, voice, voiceSettingsV1: settings.voiceSettingsV1, secrets: settings.secrets,
      connectedPurposes: null, platform: 'web', local, localInput, executionMachineId,
      voiceAgentAvailability: arm, voiceAgentRuntime: 'ready',
    });
    expect(facts.thinkReadiness).toMatchObject({ code, recoveryAction: recovery });
    expect(resolveVoiceReadinessTone(facts.thinkReadiness)).toBe(tone);
    const pipeline = buildVoiceConversationsPipeline({ voice, registry, serviceTitle: 'Local',
      machine: { machineId: executionMachineId, machineLabel: 'Computer' }, readiness: null,
      localSpeechReadiness: facts.speechReadiness, localThinkReadiness: facts.thinkReadiness });
    expect(pipeline?.pipeline.steps[1]?.readiness).toEqual(facts.thinkReadiness);
    // Dictation consumes the same speech facts; a Think policy never disables hearing.
    expect(facts.speechReadiness.hear?.status).toBe('ready');
  });

  it.each([
    { name: 'missing Agent selection', agentId: ' ', enabled: true, selectionKind: 'resolved', code: 'settings_missing_required_setting', recoveryAction: 'open_provider_settings' },
    { name: 'Voice Agent feature disabled', agentId: 'claude', enabled: false, selectionKind: 'resolved', code: 'server_feature_disabled', recoveryAction: 'switch_provider' },
    { name: 'selected computer offline', agentId: 'claude', enabled: true, selectionKind: 'selected_unreachable', code: 'execution_machine_incompatible', recoveryAction: 'select_execution_machine' },
    { name: 'all prerequisites ready', agentId: 'claude', enabled: true, selectionKind: 'resolved', code: 'ready', recoveryAction: 'none' },
  ] as const)('projects Think readiness and its recovery independently of speech: $name', (scenario) => {
    const settings = createLocalSettings('device', 'device');
    const config = readLocalConversationVoiceSettings(settings.voice);
    const voice = writeLocalConversationVoiceSettings(settings.voice, {
      ...config, conversationMode: 'agent',
      agent: { ...config.agent, agentSource: 'agent', agentId: scenario.agentId },
    });
    const facts = projectLocalConversationReadinessFacts({
      registry, voice, voiceSettingsV1: settings.voiceSettingsV1, secrets: settings.secrets,
      connectedPurposes: { v: 1, bindings: [] }, platform: 'web', local, localInput,
      executionMachineId, executionMachineSelectionKind: scenario.selectionKind,
      voiceAgentAvailability: scenario.enabled ? 'available' : 'server_disabled',
      voiceAgentRuntime: 'ready',
    });
    expect(facts).toMatchObject({ thinkReadiness: { code: scenario.code, recoveryAction: scenario.recoveryAction } });
    const pipeline = buildVoiceConversationsPipeline({
      voice, registry, serviceTitle: 'Local', machine: { machineId: executionMachineId, machineLabel: 'Computer' },
      readiness: null, localSpeechReadiness: facts.speechReadiness, localThinkReadiness: facts.thinkReadiness,
    });
    expect(pipeline?.pipeline.steps.map(step => step.readiness)).toEqual([
      facts.speechReadiness.hear, facts.thinkReadiness, facts.speechReadiness.speak,
    ]);
  });

  it.each(['unknown', 'incompatible'] as const)('keeps %s Agent runtime availability separate from ready device speech', (runtime) => {
    const settings = createLocalSettings('device', 'device');
    const config = readLocalConversationVoiceSettings(settings.voice);
    const voice = writeLocalConversationVoiceSettings(settings.voice, {
      ...config, conversationMode: 'agent', agent: { ...config.agent, agentSource: 'agent' },
    });
    const facts = projectLocalConversationReadinessFacts({
      registry, voice, voiceSettingsV1: settings.voiceSettingsV1, secrets: settings.secrets,
      connectedPurposes: null, platform: 'web', local, localInput, executionMachineId,
      voiceAgentAvailability: 'available', voiceAgentRuntime: runtime,
    });
    // A runtime that could not be checked is checked again; an incompatible one needs another provider.
    expect(facts.thinkReadiness).toMatchObject({ code: `runtime_${runtime}`, recoveryAction: runtime === 'unknown' ? 'retry' : 'switch_provider' });
    expect(facts.runtime).toBe(runtime);
    expect(facts.speechReadiness).toMatchObject({ hear: { status: 'ready' }, speak: { status: 'ready' } });
  });

  it.each([
    { runtimeState: 'available', runtime: 'ready', code: 'ready', canTry: true },
    { runtimeState: 'unknown', runtime: 'unknown', code: 'runtime_unknown', canTry: false },
  ] as const)('uses current speech runtime for a session-sourced Voice Agent: $runtimeState', (scenario) => {
    const settings = createLocalSettings('local_neural', 'local_neural');
    const config = readLocalConversationVoiceSettings(settings.voice);
    const voice = writeLocalConversationVoiceSettings(settings.voice, {
      ...config,
      conversationMode: 'agent',
      agent: { ...config.agent, agentSource: 'session' },
      stt: { ...config.stt, localNeural: { ...config.stt.localNeural, execution: 'daemon' } },
      tts: { ...config.tts, localNeural: { ...config.tts.localNeural, execution: 'daemon' } },
    });
    const input = { ...localInput, daemon: { ...localInput.daemon, runtimeState: scenario.runtimeState } };
    const facts = projectLocalConversationReadinessFacts({
      registry, voice, voiceSettingsV1: settings.voiceSettingsV1, secrets: settings.secrets,
      connectedPurposes: null, platform: 'web', executionMachineId, voiceAgentAvailability: 'available',
      localInput: input,
      local: resolveVoiceProviderAvailability({ happierVoiceSupported: true, platformOs: 'web', local: input }).local,
      voiceAgentRuntime: 'ready',
    });
    expect(facts.thinkReadiness).toMatchObject({ status: 'ready' });
    expect(facts.runtime).toBe(scenario.runtime);
    const entry = registry.get('local_conversation')!;
    const projection = projectVoiceProviderSettings(entry, voice.providers.local_conversation ?? null);
    const readiness = resolveVoiceRoleReadiness({
      registry, role: entry.roles[0]!, providerId: 'local_conversation', platform: 'web',
      modeId: projection?.modeId, settingsRequirements: projection?.requirements, facts,
    });
    expect(readiness.code).toBe(scenario.code);
    expect(deriveVoiceSetupFacts({ providerId: voice.providerId, readiness,
      microphonePermission: 'granted', messages: [] }).canTry).toBe(scenario.canTry);
  });

  it('projects exact, disabled, unknown and legacy Agent selections from incumbent catalog facts', () => {
    const selection = { agentId: 'claude', agentTargetKey: 'backend:claude', agentIdentity: null };
    const entries = getResolvedBackendCatalogEntries({ enabledAgentIds: ['claude'] });
    expect(projectVoiceConfiguredAgentTarget({ selection, entries, backendEnabledByTargetKey: null })).toMatchObject({
      ok: true, kind: 'catalog', backendTarget: { kind: 'backend', backendId: 'claude' },
    });
    expect(projectVoiceConfiguredAgentTarget({ selection, entries: null, backendEnabledByTargetKey: null })).toBeNull();
    expect(projectVoiceConfiguredAgentTarget({ selection, entries: null, backendEnabledByTargetKey: { 'backend:claude': false } })).toMatchObject({ ok: false });
    expect(projectVoiceConfiguredAgentTarget({ selection: { agentId: 'custom-agent', agentTargetKey: null, agentIdentity: null },
      entries: null, backendEnabledByTargetKey: null })).toMatchObject({ ok: true, kind: 'legacy', agentId: 'custom-agent' });
  });

  it.each([null, 'off'] as const)('keeps device setup capability but requires explicit Voice selection for read-aloud (%s)', providerId => {
    const facts = project(settingsParse({ voice: { ...voiceSettingsDefaults, providerId } }));
    expect(facts.speechReadiness.speak).toMatchObject({ status: 'ready' });
    expect(facts.readAloudReadiness).toMatchObject({
      status: 'needs_setup', code: 'provider_unselected', recoveryAction: 'select_provider',
    });
  });

  it.each([
    ['available', 'ready', 'ready', 'none'],
    ['server_disabled', 'unavailable', 'server_feature_disabled', 'none'],
    ['policy_disabled', 'needs_setup', 'voice_feature_policy_disabled', 'open_features'],
    ['unknown', 'unavailable', 'server_feature_unknown', 'none'],
    ['checking', 'unavailable', 'server_feature_unknown', 'none'],
  ] as const)('admits configured device read-aloud only when global Voice is available (%s)', (availability, status, code, recoveryAction) => {
    const facts = project(createLocalSettings('device', 'device'), availability);
    expect(facts.speechReadiness.speak).toMatchObject({ status: 'ready' });
    expect(facts.readAloudReadiness).toMatchObject({ status, code, recoveryAction });
  });

  it('makes fresh device defaults runnable where recognition exists and reports setup when it does not', () => {
    const settings = settingsParse({ voice: { ...voiceSettingsDefaults, providerId: 'local_conversation' } });
    expect(project(settings)).toMatchObject({ runtime: 'ready', endpoint: 'ready', credential: 'ready' });
    const unavailableInput = {
      ...localInput, browserSpeech: { support: 'unavailable' as const, onDevice: 'unsupported' as const },
    };
    expect(projectLocalConversationReadinessFacts({
      registry, voice: settings.voice, voiceSettingsV1: settings.voiceSettingsV1,
      secrets: settings.secrets, connectedPurposes: { v: 1, bindings: [] },
      platform: 'web', executionMachineId, voiceAgentAvailability: 'available', localInput: unavailableInput,
      local: resolveVoiceProviderAvailability({ happierVoiceSupported: true, platformOs: 'web', local: unavailableInput }).local,
    })).toMatchObject({
      runtime: 'missing', endpoint: 'ready', credential: 'ready',
      speechReadiness: {
        hear: { status: 'unavailable', code: 'device_stt_unavailable' },
        speak: { status: 'ready' },
      },
    });
  });
  it('requires voice.agent only for Agent-backed Local Voice', () => {
    const direct = createLocalSettings('device', 'device');
    expect(projectLocalConversationReadinessFacts({
      registry,
      voice: direct.voice,
      voiceSettingsV1: direct.voiceSettingsV1,
      connectedPurposes: { v: 1, bindings: [] },
      secrets: direct.secrets,
      platform: 'web',
      local,
      localInput,
      executionMachineId,
      voiceAgentAvailability: 'server_disabled',
    })).toMatchObject({ serverFeature: 'ready', thinkReadiness: { status: 'ready' } });

    const current = readLocalConversationVoiceSettings(direct.voice);
    const agentVoice = writeLocalConversationVoiceSettings(direct.voice, {
      ...current,
      conversationMode: 'agent',
    });
    expect(projectLocalConversationReadinessFacts({
      registry,
      voice: agentVoice,
      voiceSettingsV1: direct.voiceSettingsV1,
      connectedPurposes: { v: 1, bindings: [] },
      secrets: direct.secrets,
      platform: 'web',
      local,
      localInput,
      executionMachineId,
      voiceAgentAvailability: 'server_disabled',
    }).serverFeature).toBe('missing');
  });

  it('requires every selected credentialed STT/TTS leaf and accepts selected-machine credentials', () => {
    const defaults = createLocalSettings('happier.voice.google/gemini-stt', 'happier.voice.google/google-cloud-tts');
    const missing = settingsParse({ voice: writeVoiceProviderSettingsConfig(defaults.voice, 'happier.voice.google/google-cloud-tts', {
      voiceName: 'en-US-Wavenet-D', languageCode: 'en-US', format: 'mp3', speakingRate: 1, pitch: 0,
    }) });
    expect(project(missing).credential).toBe('missing');

    const sttReady = addCredential(missing, 'happier.voice.google/gemini-stt', 'api_key');
    expect(project(sttReady).credential).toBe('missing');
    expect(project(sttReady)).toMatchObject({
      speechReadiness: {
        hear: { role: 'conversation_stt', providerId: 'happier.voice.google/gemini-stt', status: 'ready' },
        speak: { role: 'conversation_tts', providerId: 'happier.voice.google/google-cloud-tts', code: 'credential_missing' },
      },
    });

    const bothReady = addCredential(sttReady, 'happier.voice.google/google-cloud-tts', 'api_key');
    expect(project(bothReady).credential).toBe('ready');
  });

  it('keeps an unselected optional credential ready and validates it once selected', () => {
    const missing = createLocalSettings('happier.voice.openai-compat/stt', 'device');
    expect(project(missing).credential).toBe('ready');

    const ready = addCredential(missing, 'happier.voice.openai-compat/stt', 'api_key');
    expect(project(ready).credential).toBe('ready');

    const rotated = upsertAccountVoiceCredential({
      settings: ready,
      contribution: { pluginId: 'happier.voice.openai-compat', localId: 'stt' },
      credentialSlotId: 'api_key',
      machineId: executionMachineId,
      value: 'rotated-openai-key',
      generateId: () => 'openai-rotated-machine-key',
      now: 2,
      expectedSecretId: 'happier.voice.openai-compat/stt-api_key-machine-a',
      expectedSecretUpdatedAt: 1,
    }).settings;
    expect(project(rotated).credential).toBe('ready');
    expect(project(settingsParse({
      ...rotated,
      secrets: ready.secrets,
    })).credential).toBe('missing');

    const removed = settingsParse({
      ...rotated,
      secrets: [],
    });
    expect(project(removed).credential).toBe('missing');
  });

  it('keeps Device and local inference credential-neutral', () => {
    expect(project(createLocalSettings('device', 'local_neural')).credential).toBe('ready');
    expect(project(createLocalSettings('device', 'local_neural'))).toMatchObject({
      speechReadiness: { hear: { status: 'ready' }, speak: null },
    });
  });

  it('applies heavy-audio route readiness only when the selected Local Voice leaves require daemon execution', () => {
    const relayDisabledInput = {
      ...localInput,
      daemon: {
        ...localInput.daemon,
        route: 'relay_disabled' as const,
      },
    };
    const relayDisabledLocal = resolveVoiceProviderAvailability({
      happierVoiceSupported: true,
      platformOs: 'web',
      local: relayDisabledInput,
    }).local;
    const projectWithRelayDisabled = (settings: Settings) => (
      projectLocalConversationReadinessFacts({
        registry,
        voice: settings.voice,
        voiceSettingsV1: settings.voiceSettingsV1,
        connectedPurposes: { v: 1, bindings: [] },
        secrets: settings.secrets,
        platform: 'web',
        local: relayDisabledLocal,
        localInput: relayDisabledInput,
        executionMachineId,
        voiceAgentAvailability: 'available',
      })
    );

    expect(projectWithRelayDisabled(
      createLocalSettings('local_neural', 'device'),
    ).daemonRouteReadiness).toMatchObject({
      status: 'unavailable',
      code: 'daemon_relay_disabled',
    });
    expect(projectWithRelayDisabled(
      createLocalSettings('device', 'device'),
    ).daemonRouteReadiness).toBeNull();
  });

  it('prioritizes exact daemon prerequisites over unknown model and runtime catalog facts', () => {
    const settings = createLocalSettings('local_neural', 'device');
    const projectDaemon = (
      daemon: NonNullable<NonNullable<ResolveVoiceProviderAvailabilityInput['local']>['daemon']>,
      machineId: string | null,
    ) => {
      const input = { ...localInput, daemon };
      return projectLocalConversationReadinessFacts({
        registry,
        voice: settings.voice,
        voiceSettingsV1: settings.voiceSettingsV1,
        connectedPurposes: { v: 1, bindings: [] },
        secrets: settings.secrets,
        platform: 'web',
        local: resolveVoiceProviderAvailability({
          happierVoiceSupported: true,
          platformOs: 'web',
          local: input,
        }).local,
        localInput: input,
        executionMachineId: machineId,
        voiceAgentAvailability: 'available',
      });
    };

    expect(projectDaemon({
      ...localInput.daemon,
      modelState: 'unknown',
      runtimeState: 'unknown',
    }, null).daemonRouteReadiness).toMatchObject({
      status: 'needs_setup',
      code: 'execution_machine_missing',
      recoveryAction: 'select_execution_machine',
    });
    expect(projectDaemon({
      ...localInput.daemon,
      featureEnabled: false,
      modelState: 'unknown',
      runtimeState: 'unknown',
    }, executionMachineId).daemonRouteReadiness).toMatchObject({
      status: 'unavailable',
      code: 'server_feature_disabled',
      recoveryAction: 'switch_provider',
    });
    const accountDisabled = projectDaemon({
      ...localInput.daemon,
      featureEnabled: false,
      featureAvailability: 'policy_disabled',
      modelState: 'unknown',
      runtimeState: 'unknown',
    }, executionMachineId).daemonRouteReadiness;
    expect(accountDisabled).toMatchObject({
      status: 'needs_setup',
      code: 'feature_policy_disabled',
      recoveryAction: 'open_features',
    });
    const unknownModel = {
      role: 'conversation_stt', providerId: 'local_conversation', status: 'unavailable',
      code: 'model_unknown', reasonKey: 'voice.readiness.model_unknown', recoveryAction: 'switch_provider',
    } as const;
    expect(projectLocalConversationProviderReadiness({ daemonRouteReadiness: accountDisabled,
      thinkReadiness: unknownModel }, unknownModel)).toMatchObject({
      code: 'feature_policy_disabled', recoveryAction: 'open_features',
    });
    const checking = projectDaemon({
      ...localInput.daemon,
      featureEnabled: false,
      featureAvailability: 'checking',
      modelState: 'unknown',
      runtimeState: 'unknown',
    }, executionMachineId);
    expect(checking.speechReadiness.hear).toMatchObject({ code: 'server_feature_unknown' });
    expect(projectLocalConversationProviderReadiness({ daemonRouteReadiness: checking.daemonRouteReadiness,
      thinkReadiness: unknownModel }, unknownModel)).toMatchObject({ code: 'server_feature_unknown' });
  });
});
