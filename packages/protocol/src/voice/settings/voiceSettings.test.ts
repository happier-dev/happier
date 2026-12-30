import { describe, expect, it } from 'vitest';
import { createVoiceSettingsOwner } from './voiceSettings.js';
import { createVoiceSettingBindingsV1 } from './voiceSettingBindings.js';
import { createExternalVoiceProviderSettingsDescriptor, projectExternalVoiceProviderSettings } from './externalProviderSettings.js';
import { createExternalVoiceProviderSettingsOwner } from './providerSettings.js';
import { VoiceProviderSettingsSchema } from '../../plugins/contributions/voiceProviders.js';
import { parsePredecessorVoiceCredentialBindings } from './voiceCredentialBindingCompatibility.js';
import { VoiceCredentialBindingV1Schema, classifyLegacyVoiceCredentialCandidateV1 } from '../realtime/providerSettings.js';
import { selectVoiceProviderOption } from './providerSelection.js';
import type { VoiceSettingsRegistryEntry } from './providerRegistry.js';
import { VoiceSpeechDiagnosticsSettingsV1Schema } from '../diagnostics.js';
import { VoiceLocalConversationSchema } from './localConversation.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { BoundedLegacyJsonValueSchema } from '../../account/settings/catalog/legacyJson.js';
import { VoiceProviderSettingsEnvelopeV1Schema } from '../realtime/providerSettings.js';
import { BUILT_IN_SETTINGS_METADATA_V1 } from '../../actions/settings/builtInSettingsMetadata.js';

describe('shared Voice settings owner', () => {
  const owner = createVoiceSettingsOwner({ bundledContributions: [] });

  it.each(['local_direct', 'local_conversation'] as const)('reopens the exact current Hear preferences in %s', providerId => {
    const voice = owner.voiceSettingsParse({ providerId });
    const read = providerId === 'local_direct' ? owner.readLocalDirectVoiceSettings : owner.readLocalConversationVoiceSettings;
    for (const endpointing of [{ silenceMs: 450, minSpeechMs: 120 }, { silenceMs: 451, minSpeechMs: 119 }]) {
      const handsFree = { enabled: true, endpointing };
      const saved = providerId === 'local_direct'
        ? owner.writeLocalDirectVoiceSettings(voice, { ...owner.readLocalDirectVoiceSettings(voice), handsFree })
        : owner.writeLocalConversationVoiceSettings(voice, { ...owner.readLocalConversationVoiceSettings(voice), handsFree });
      expect(read(owner.voiceSettingsParse(JSON.parse(JSON.stringify(saved)))).handsFree).toEqual(handsFree);
    }
  });

  it.each(['local_direct', 'local_conversation'] as const)('migrates only the released default Hear preferences in %s', providerId => {
    const read = providerId === 'local_direct' ? owner.readLocalDirectVoiceSettings : owner.readLocalConversationVoiceSettings;
    const reopen = (silenceMs: number, minSpeechMs: number) => read(owner.voiceSettingsParse({
      providerId, adapters: { [providerId]: { handsFree: { enabled: true, endpointing: { silenceMs, minSpeechMs } } } },
    })).handsFree.endpointing;
    expect(reopen(450, 120)).toEqual({ silenceMs: 5000, minSpeechMs: 1000 });
    expect(reopen(451, 119)).toEqual({ silenceMs: 451, minSpeechMs: 119 });
  });

  it('defaults visual settings for fresh Voice and Voice settings saved before visual preferences', () => {
    const defaults = { summonShare: 'none', defaultAccess: 'see', observationMode: 'auto' };
    expect(owner.CanonicalVoiceSettingsSchema.parse({}).visual).toEqual(defaults);
    expect(owner.voiceSettingsParse({}).visual).toEqual(defaults);
    const predecessor = owner.voiceSettingsParse({
      providerId: 'local_conversation', adapters: { local_conversation: { agent: { permissionPolicy: 'read_only' } } },
    });
    expect(predecessor.visual).toEqual(defaults);
    expect(predecessor.providerId).toBe('local_conversation');
  });

  it('round-trips explicit visual preferences and recovers malformed fields individually', () => {
    const visual = { summonShare: 'whole_display', defaultAccess: 'use', observationMode: 'live_watch' };
    const canonical = owner.CanonicalVoiceSettingsSchema.parse({ visual });
    expect(canonical.visual).toEqual(visual);
    expect(owner.voiceSettingsParse(JSON.parse(JSON.stringify(canonical))).visual).toEqual(visual);
    expect(owner.voiceSettingsParse({ visual: { ...visual, defaultAccess: 'invalid' } }).visual)
      .toEqual({ ...visual, defaultAccess: 'see' });
    expect(owner.CanonicalVoiceSettingsSchema.safeParse({ visual: { defaultAccess: 'invalid' } }).success).toBe(false);
  });

  it('exposes and validates visual preferences through the shared settings Action binding', () => {
    const { voiceSettingBinding } = createVoiceSettingBindingsV1({
      owner, registry: { get: () => null, list: () => [] }, unavailableValue: null,
    });
    const settings = { voice: owner.voiceSettingsParse({ visual: { summonShare: 'active_browser_tab' } }) };
    const binding = voiceSettingBinding('visual.observationMode');
    expect(binding.read(settings)).toBe('auto');
    expect(binding.parse('unknown')).toEqual({ success: false });
    const legacy = { voice: { ...settings.voice, visual: { ...settings.voice.visual, observationMode: 'turn_snapshot' as const } } };
    expect(binding.read(legacy)).toBe('auto');
    expect(binding.parse('turn_snapshot')).toEqual({ success: false });
    const next = binding.mutate(legacy, 'live_watch');
    if (!next) throw new Error('The binding did not apply visual observation');
    expect(binding.read(next)).toBe('live_watch');
    expect(next.voice.visual).toEqual({ summonShare: 'active_browser_tab', defaultAccess: 'see', observationMode: 'live_watch' });
  });

  it('uses normal approval policy for a new Voice Agent and keeps released Voice Agents read-only', () => {
    const fresh = owner.readLocalConversationVoiceSettings(owner.voiceSettingsParse({}));
    expect(fresh.agent.permissionIntent).toBe('default');
    const retained = owner.voiceSettingsParse({ providers: { local_conversation: { schemaVersion: 1,
      config: { agent: { permissionIntent: 'read-only' } } } } });
    expect(owner.readLocalConversationVoiceSettings(retained).agent.permissionIntent).toBe('read-only');
    // The released 0.2 schema defaulted permissionPolicy to read_only.
    for (const permissionPolicy of ['read_only', 'no_tools', 'default', undefined]) {
      const legacy = owner.voiceSettingsParse({
        providerId: 'local_conversation',
        adapters: { local_conversation: { agent: { permissionPolicy } } },
      });
      expect(owner.readLocalConversationVoiceSettings(legacy).agent.permissionIntent).toBe('read-only');
    }
  });

  it('projects a released direct selection without a stored adapter config', () => {
    const voice = owner.voiceSettingsParse({ providerId: 'local_direct' });
    expect(voice.providerId).toBe('local_conversation');
    expect(owner.readLocalConversationVoiceSettings(voice).conversationMode).toBe('direct_session');
  });

  it('projects active 0.2 direct speech into the conversation pipeline and keeps the configured Agent', () => {
    const voice = owner.voiceSettingsParse({
      providerId: 'local_direct',
      adapters: {
        local_direct: { stt: { provider: 'device' }, handsFree: { enabled: true }, networkTimeoutMs: 42_000 },
        local_conversation: { conversationMode: 'agent', agent: { chatModelId: 'configured-model', permissionPolicy: 'no_tools' } },
      },
    });
    expect(voice.providerId).toBe('local_conversation');
    expect(owner.readLocalConversationVoiceSettings(voice)).toMatchObject({
      conversationMode: 'direct_session', networkTimeoutMs: 42_000, stt: { provider: 'device' },
      handsFree: { enabled: true }, agent: { chatModelId: 'configured-model', permissionIntent: 'read-only' },
    });
  });

  it('keeps the 0.2 choice to insert spoken words into the composer', () => {
    // Released 0.2 wrote this choice at adapters.local_conversation.transcriptDelivery (0.2 commit 7b4cef527d8).
    const adapters = { local_conversation: { conversationMode: 'direct_session', transcriptDelivery: 'composer' } };
    const read = (raw: object) => owner.readLocalConversationVoiceSettings(owner.voiceSettingsParse(raw)).transcriptDelivery;
    expect(read({})).toBe('send');
    expect(read({ providerId: 'local_conversation', adapters })).toBe('composer');
    // Direct speech had no such choice and always sent, whatever the inactive conversation setup says.
    expect(read({ providerId: 'local_direct', adapters: { ...adapters, local_direct: {} } })).toBe('send');
  });

  it('plays the waiting sound only for a person who switched it on; the default that was stored in between is no choice', () => {
    expect(owner.voiceSettingsParse({}).audibleWaitingCue).toBe(false);
    expect(owner.voiceSettingsParse({ waitingSound: true }).audibleWaitingCue).toBe(false);
    for (const audibleWaitingCue of [true, false]) {
      const voice = owner.voiceSettingsParse({ audibleWaitingCue });
      expect(owner.voiceSettingsParse(JSON.parse(JSON.stringify(voice))).audibleWaitingCue).toBe(audibleWaitingCue);
    }
  });

  it('uses one conversation lifetime preference and migrates both retained warm policies to continuity', () => {
    // ui-web-v0.2.19 (63829e3cd6a8f1f48b10891af0c8b2313e51ac7e),
    // apps/ui/sources/sync/domains/settings/voiceSettings.ts:177-178.
    expect(owner.readLocalConversationVoiceSettings(owner.voiceSettingsParse({})).agent.rootSessionPolicy).toBe('continue');
    expect(owner.readLocalConversationVoiceSettings(owner.voiceSettingsParse({})).agent).not.toHaveProperty('maxWarmRoots');
    for (const rootSessionPolicy of ['single', 'keep_warm', 'continue', 'new']) {
      const voice = owner.voiceSettingsParse({ providers: { local_conversation: { schemaVersion: 1,
        config: { agent: { rootSessionPolicy, maxWarmRoots: 5, idleTtlSeconds: 99 } } } } });
      const config = owner.readLocalConversationVoiceSettings(voice);
      expect(config.agent.rootSessionPolicy).toBe(rootSessionPolicy === 'new' ? 'new' : 'continue');
      expect(config.agent.idleTtlSeconds).toBe(99);
      expect(config.agent).not.toHaveProperty('maxWarmRoots');
      expect(voice.providers.local_conversation?.config).toMatchObject({ agent: { idleTtlSeconds: 99 } });
      expect(voice.providers.local_conversation?.config).not.toHaveProperty('agent.maxWarmRoots');
      expect(owner.readLocalConversationVoiceSettings(owner.voiceSettingsParse(JSON.parse(JSON.stringify(voice))))
        .agent.rootSessionPolicy).toBe(rootSessionPolicy === 'new' ? 'new' : 'continue');
      if (rootSessionPolicy === 'single' || rootSessionPolicy === 'keep_warm') {
        const migrated = owner.voiceSettingsParse({ adapters: { local_conversation: {
          agent: { rootSessionPolicy, maxWarmRoots: 5, idleTtlSeconds: 99 },
        } } });
        expect(owner.readLocalConversationVoiceSettings(migrated).agent).toMatchObject({
          rootSessionPolicy: 'continue', idleTtlSeconds: 99,
        });
        expect(migrated.providers.local_conversation?.config).not.toHaveProperty('agent.maxWarmRoots');
      }
    }
  });

  it('omits the retired warm-root limit from analytics and portable preference discovery', () => {
    const analytics = owner.projectVoiceSettingsAnalytics({ providers: { local_conversation: {
      schemaVersion: 1, config: { agent: { rootSessionPolicy: 'keep_warm', maxWarmRoots: 5 } },
    } } });
    expect(analytics.localConversationAgentRootSessionPolicy).toBe('continue');
    expect(analytics).not.toHaveProperty('localConversationAgentMaxWarmRootsBucket');
    const anchors = BUILT_IN_SETTINGS_METADATA_V1.map(setting => setting.anchor);
    expect(anchors).not.toContain('voiceConversations.maxWarmRoots');
    expect(anchors).toContain('voiceConversations.rootSessionPolicy');
  });

  it('defaults Voice request decisions on and preserves an explicit opt-out', () => {
    expect(owner.voiceSettingsParse({}).canApproveRequests).toBe(true);
    for (const canApproveRequests of [true, false]) {
      const stored = owner.voiceSettingsParse({ canApproveRequests });
      expect(stored.canApproveRequests).toBe(canApproveRequests);
      expect(owner.voiceSettingsParse(JSON.parse(JSON.stringify(stored))).canApproveRequests).toBe(canApproveRequests);
    }
  });

  it('retains June for Conversations and waits for a Dictation execution choice before selecting a neural model', () => {
    const june = 'sherpa-onnx-streaming-zipformer-en-2023-06-26';
    const fresh = owner.voiceSettingsParse({});
    expect(owner.readLocalConversationVoiceSettings(fresh).stt.localNeural.assetId).toBe(june);
    expect(fresh.dictation.stt.localNeural.assetId).toBeNull();
    for (const assetId of ['sherpa-onnx-streaming-zipformer-en-20M-2023-02-17',
      'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8', null]) {
      const stored = owner.voiceSettingsParse({
        providers: { local_conversation: { schemaVersion: 1, config: {
          stt: { provider: 'local_neural', localNeural: { assetId } },
        } } },
        dictation: { sttBinding: 'same_as_local', stt: {
          provider: 'local_neural', localNeural: { assetId },
        } },
      });
      expect(owner.readLocalConversationVoiceSettings(stored).stt.localNeural.assetId).toBe(assetId);
      expect(stored.dictation.stt.localNeural.assetId).toBe(assetId ?? june);
      expect(stored.dictation.sttBinding).toBe('same_as_local');
    }
  });

  it('validates declaration-selected config patches strictly after reading stored preferences', () => {
    const descriptor = createExternalVoiceProviderSettingsDescriptor(VoiceProviderSettingsSchema.parse({
      schemaVersion: 1, fields: [{ id: 'voice', title: 'Voice', schema: { type: 'string', maxLength: 32 }, default: 'default', presentation: { control: 'text' } }],
    }));
    const providerId = 'example.voice/provider';
    const entry = { providerId, kind: 'voice.conversation-provider.v1', roles: ['realtime_conversation'],
      providerSettings: descriptor,
      projectSettings: (envelope: Readonly<{ schemaVersion: number; config: unknown }> | null) => projectExternalVoiceProviderSettings(envelope, descriptor),
      selectionOptions: [
        { id: 'valid', modeId: 'default', order: 1, titleKey: 'fixture', subtitleKey: 'fixture', configPatch: { voice: 'selected' } },
        { id: 'invalid', modeId: 'default', order: 2, titleKey: 'fixture', subtitleKey: 'fixture', configPatch: { retired: true } },
      ],
    } satisfies VoiceSettingsRegistryEntry;
    const registry = { get: (id: string) => id === providerId ? entry : null, list: () => [entry] };
    const settings = owner.voiceSettingsParse({ providers: { [providerId]: { schemaVersion: 1, config: { voice: 'stored', retired: true } } } });
    expect(selectVoiceProviderOption(settings, registry, providerId, 'valid')?.providers[providerId]?.config).toEqual({ voice: 'selected' });
    expect(selectVoiceProviderOption(settings, registry, providerId, 'invalid')).toBeNull();
  });

  it('projects retired fields from stored external provider settings without admitting them in edits', () => {
    const descriptor = createExternalVoiceProviderSettingsDescriptor(VoiceProviderSettingsSchema.parse({
      schemaVersion: 2,
      fields: [{ id: 'profile', title: 'Profile', schema: {
        type: 'object', properties: { voice: { type: 'string' } }, required: ['voice'], additionalProperties: false,
      }, default: { voice: 'default' }, presentation: { control: 'json' } }],
    }));
    const providerId = 'example.voice/provider';
    const providerOwner = createExternalVoiceProviderSettingsOwner(providerId, descriptor);
    const externalOwner = createVoiceSettingsOwner({ bundledContributions: [],
      resolveExternalProviderSettingsOwner: id => id === providerId ? providerOwner : null });
    const rawConfig = { profile: { voice: 'retained', retired: true }, retired: { active: true } };
    const accessorConfig = Object.defineProperty({}, 'profile', {
      enumerable: true, get: () => ({ voice: 'retained' }),
    });
    expect(descriptor.parseConfig(accessorConfig)).toBeNull();
    const settings = externalOwner.voiceSettingsParse({ providers: { [providerId]: { schemaVersion: 2, config: rawConfig, retired: true } } });
    expect(settings.providers[providerId]?.config).toEqual({ profile: { voice: 'retained' } });
    expect(externalOwner.readVoiceProviderSettingsConfig(settings, providerId)).toEqual({ profile: { voice: 'retained' } });
    expect(() => externalOwner.writeVoiceProviderSettingsConfig(settings, providerId, rawConfig)).toThrow();
    expect(externalOwner.readVoiceProviderSettingsConfig(externalOwner.voiceSettingsParse({ providers: {
      [providerId]: { schemaVersion: 2, config: { profile: { voice: 42, retired: true } } },
    } }), providerId)).toBeNull();
  });

  it('retains stored local conversation selections while dropping nested retired fields', () => {
    const settings = owner.voiceSettingsParse({ providers: { local_conversation: { schemaVersion: 1, config: {
      agent: { agentIdentity: { pluginId: 'example.agent', localId: 'agent', retired: true },
        providerChat: { status: 'configured', retired: true,
          chat: { agentTargetKey: 'agent:codex', providerConnectionId: null, modelId: 'chat', retired: true },
          commit: { agentTargetKey: 'agent:codex', providerConnectionId: null, modelId: 'commit', retired: true } } },
    } } } });
    const local = owner.readLocalConversationVoiceSettings(settings);
    expect(local.agent.agentIdentity).toEqual({ pluginId: 'example.agent', localId: 'agent' });
    expect(local.agent.providerChat).toEqual({ status: 'configured',
      chat: { agentTargetKey: 'agent:codex', providerConnectionId: null, modelId: 'chat' },
      commit: { agentTargetKey: 'agent:codex', providerConnectionId: null, modelId: 'commit' } });
  });

  it('retains known stored credential bindings without assigning retired fields credential meaning', () => {
    const binding = { contribution: { pluginId: 'example.voice', localId: 'provider', retired: true },
      credentialSlotId: 'api_key', credentialSource: { kind: 'savedSecret', retired: true },
      credentialBindings: { account: { api_key: 'secret-id' }, retired: true }, retired: true };
    expect(owner.voiceSettingsParse({ credentialBindings: [binding] }).credentialBindings).toEqual([{
      contribution: { pluginId: 'example.voice', localId: 'provider' }, credentialSlotId: 'api_key',
      credentialSource: { kind: 'savedSecret' }, credentialBindings: { account: { api_key: 'secret-id' } },
    }]);
    expect(VoiceCredentialBindingV1Schema.safeParse(binding).success).toBe(false);
    expect(owner.voiceSettingsParse({ credentialBindings: [{ ...binding, credentialSource: { kind: 'retired' } }] }).credentialBindings).toEqual([]);
  });

  it('reads all 65 predecessor credential carriers with retired fields', () => {
    const bindings = Array.from({ length: 65 }, (_, index) => ({
      providerId: `example.voice/provider-${index}`,
      credentialBindings: { account: { chat_api_key: `secret-${index}` } },
    }));
    expect(parsePredecessorVoiceCredentialBindings({ credentialBindings: bindings.map(binding => ({
      ...binding, credentialBindings: { ...binding.credentialBindings, retired: true }, retired: true,
    })) })).toEqual(bindings);
  });

  it('classifies retained legacy credential material through the same tolerant binding projection', () => {
    const secret = { _isSecretValue: true, encryptedValue: { t: 'enc-v1', c: 'encrypted' } };
    expect(classifyLegacyVoiceCredentialCandidateV1({
      candidate: { providerId: 'realtime_elevenlabs', slotId: 'api_key', path: ['realtime_elevenlabs', 'byo', 'apiKey'] },
      rawAdapters: { realtime_elevenlabs: { byo: { apiKey: secret } } },
      personalSources: [{ id: 'existing-personal', encryptedValue: { ...secret, retired: true } }],
      credentialBindings: [{ providerId: 'realtime_elevenlabs', credentialBindings: {
        account: { api_key: 'existing-personal' }, retired: true,
      }, retired: true }],
    })).toMatchObject({ kind: 'existing-personal', secretId: 'existing-personal',
      binding: { providerId: 'realtime_elevenlabs', credentialBindings: { account: { api_key: 'existing-personal' } } } });
  });

  it('preserves stored diagnostics consent without enabling invalid capture settings', () => {
    const diagnostics = { v: 1, enabled: true, consentVersion: 1, captureSttInput: true, retired: true };
    const settings = owner.voiceSettingsParse({ diagnostics });
    expect(owner.readVoiceDiagnosticsSettings(settings)).toMatchObject({ enabled: true, consentVersion: 1, captureSttInput: true });
    const written = owner.writeVoiceDiagnosticsSettings(settings, owner.readVoiceDiagnosticsSettings(settings));
    const stored = owner.voiceSettingsParse(JSON.parse(JSON.stringify(written)));
    expect(VoiceSpeechDiagnosticsSettingsV1Schema.parse(stored.diagnostics)).toEqual(owner.readVoiceDiagnosticsSettings(settings));
    expect(stored.providers).toEqual(settings.providers);
    expect(Reflect.get(settings.diagnostics, 'retired')).toBeUndefined();
    expect(owner.voiceSettingsParse({ diagnostics: { ...diagnostics, consentVersion: 2 } }).diagnostics.enabled).toBe(false);
    const diagnosticsWithRetiredFields = { ...settings.diagnostics, retired: true };
    expect(() => owner.writeVoiceDiagnosticsSettings(settings, diagnosticsWithRetiredFields)).toThrow();
  });

  it('preserves forward provider envelopes and unknown roots while recovering malformed known preferences', () => {
    const future = { schemaVersion: 2, config: { futureMode: true } };
    const settings = owner.voiceSettingsParse({
      privacy: { shareFilePaths: 'invalid' },
      providers: { 'example.voice.future/conversation': future },
      futurePreference: { enabled: true },
    });
    expect(settings.privacy.shareFilePaths).toBe(false);
    expect(settings.providers['example.voice.future/conversation']).toEqual(future);
    expect(Reflect.get(settings, 'futurePreference')).toEqual({ enabled: true });
  });

  it('preserves catalog-admitted stored Voice data without a second size or cardinality policy', () => {
    const future = { entries: Array.from({ length: 4097 }, (_, index) => `retained preference ${index}`) };
    const raw = createStoredReadSchema(BoundedLegacyJsonValueSchema).parse({
      futurePreference: future,
      providers: { 'example.voice.future/conversation': { schemaVersion: 2, config: future } },
    });
    const settings = owner.voiceSettingsParse(raw);
    expect(Reflect.get(settings, 'futurePreference')).toEqual(future);
    expect(settings.providers['example.voice.future/conversation']).toEqual({ schemaVersion: 2, config: future });
    expect(owner.voiceSettingsParse(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
  });

  it('delegates opaque Voice JSON admission to the strict JSON owner without invoking accessors', () => {
    let reads = 0;
    const unsafe = Object.defineProperty({}, 'value', { enumerable: true, get: () => { reads += 1; return 'unsafe'; } });
    const settings = owner.voiceSettingsParse({ futurePreference: unsafe });
    expect(Reflect.has(settings, 'futurePreference')).toBe(false);
    expect(VoiceProviderSettingsEnvelopeV1Schema.safeParse({ schemaVersion: 2, config: unsafe }).success).toBe(false);
    expect(reads).toBe(0);
  });

  it('uses the same local conversation schema and writer without changing other Voice owners', () => {
    const settings = owner.voiceSettingsParse({ assistantLanguage: 'fr', welcome: { enabled: false } });
    const conversation = owner.readLocalConversationVoiceSettings(settings);
    const written = owner.writeLocalConversationVoiceSettings(settings, {
      ...conversation, handsFree: { ...conversation.handsFree, enabled: true },
      agent: { ...conversation.agent, idleTtlSeconds: 999999 },
    });
    const stored = owner.voiceSettingsParse(JSON.parse(JSON.stringify(written)));
    const envelope = stored.providers.local_conversation;
    if (!envelope) throw new Error('Missing persisted local conversation envelope');
    const consumer = VoiceLocalConversationSchema.parse(envelope.config);
    expect(consumer).toMatchObject({ handsFree: { enabled: true }, agent: { idleTtlSeconds: 999999 } });
    const restored = owner.readLocalConversationVoiceSettings(stored);
    expect(restored.agent.idleTtlSeconds).toBe(999999);
    expect(restored).toEqual(owner.readLocalConversationVoiceSettings(written));
    expect(written.welcome).toEqual(settings.welcome);
    expect(written.assistantLanguage).toBe('fr');
    expect(owner.readLocalDirectVoiceSettings(written)).toEqual(owner.readLocalDirectVoiceSettings(settings));
  });
});
