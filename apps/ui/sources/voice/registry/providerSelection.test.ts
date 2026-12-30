import { HAPPIER_HOSTED_VOICE_PROVIDER_ID } from '@happier-dev/protocol/voice/settings/providerSettings';
import { describe, expect, it } from 'vitest';
import { PluginContributesV2Schema } from '@happier-dev/protocol/plugins/contributions/v2';

import { applyVoiceConversationsMode, resolveVoiceDictationSttSource } from '@happier-dev/protocol/voice/settings/providerSelection';
import { voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';
import { createDefaultVoiceProviderRegistry } from './defaultRegistry';
import { createVoiceProviderRegistry } from './providerRegistry';
import {
  projectVoiceProviderSelectionRows,
  resolveSelectedVoiceProviderTitleKey,
  selectVoiceProviderOption,
} from './providerSelection';

const ELEVENLABS_PROVIDER_ID = 'happier.voice.elevenlabs/realtime-elevenlabs';
const OPENAI_PROVIDER_ID = 'happier.voice.openai/realtime-openai';
const CODEX_PROVIDER_ID = 'happier.agent.codex/realtime-codex';

describe('voice registry provider selection', () => {
  it('chooses the first compatible external service without changing future settings', () => {
    const registry = createDefaultVoiceProviderRegistry({
      enabledPluginIds: new Set(['happier.voice.elevenlabs', 'happier.voice.openai']),
    });
    const future = { schemaVersion: 999, config: { futurePreference: 'keep' } };
    const settings = voiceSettingsParse({ providerId: null, providers: { [ELEVENLABS_PROVIDER_ID]: future } });
    const selected = applyVoiceConversationsMode(settings, registry, 'external');
    expect(selected?.providerId).toBe(OPENAI_PROVIDER_ID);
    expect(selected?.providers[ELEVENLABS_PROVIDER_ID]).toEqual(future);
    expect(applyVoiceConversationsMode({
      ...settings, providers: { ...settings.providers, [OPENAI_PROVIDER_ID]: future },
    }, registry, 'external')).toBeNull();
  });

  it('can select paid Happier Voice and linked dictation with OpenAI disabled', () => {
    const registry = createDefaultVoiceProviderRegistry({ enabledPluginIds: new Set() });
    const defaults = voiceSettingsParse({});
    const settings = { ...defaults, dictation: { ...defaults.dictation, sttBinding: 'same_as_local' as const } };
    const rows = projectVoiceProviderSelectionRows(settings, registry);
    expect(rows.map(row => row.titleKey)).toContain('settingsVoice.mode.happier');
    const hosted = applyVoiceConversationsMode(settings, registry, 'hosted');
    expect(hosted).not.toBeNull();
    expect(resolveSelectedVoiceProviderTitleKey(hosted!, registry)).toBe('settingsVoice.mode.happier');
    expect(resolveVoiceDictationSttSource(hosted!, registry)).toBe('hosted');
    expect(registry.get(OPENAI_PROVIDER_ID)).toBeNull();
    expect(selectVoiceProviderOption(settings, registry, OPENAI_PROVIDER_ID, 'byo')).toBeNull();
  });

  it('reopens a saved paid conversation without reinterpreting a BYOK or future OpenAI envelope', () => {
    const defaults = voiceSettingsParse({}).providers[OPENAI_PROVIDER_ID]!;
    const read = (billingMode: string, schemaVersion: number) => voiceSettingsParse({
      providerId: OPENAI_PROVIDER_ID,
      providers: { [OPENAI_PROVIDER_ID]: {
        schemaVersion, config: { ...defaults.config as object, billingMode, voice: 'cedar' },
      } },
    });
    const paid = read('happier', 1);
    expect(paid.providerId).toBe(HAPPIER_HOSTED_VOICE_PROVIDER_ID);
    expect(paid.providers[HAPPIER_HOSTED_VOICE_PROVIDER_ID]?.config).toMatchObject({ voice: 'cedar' });
    expect(voiceSettingsParse(paid)).toEqual(paid);
    expect(read('byo', 1).providerId).toBe(OPENAI_PROVIDER_ID);
    expect(read('happier', 2).providerId).toBe(OPENAI_PROVIDER_ID);
  });

  it('projects deterministic provider-owned selection rows', () => {
    const settings = voiceSettingsParse({ providerId: null });
    const rows = projectVoiceProviderSelectionRows(settings, createDefaultVoiceProviderRegistry());
    // Lab C1: Local voice (Happier's own, nothing leaves your computers) leads the gallery.
    expect(rows.map((row) => `${row.providerId}:${row.optionId}`)).toEqual([
      'local_conversation:local',
      `${HAPPIER_HOSTED_VOICE_PROVIDER_ID}:happier`,
      'happier.voice.elevenlabs/realtime-elevenlabs:byo',
      'happier.voice.openai/realtime-openai:byo',
      'happier.voice.xai/realtime-grok:byo',
      'happier.voice.openai/realtime-openai:custom',
      'happier.agent.codex/realtime-codex:experimental',
    ]);
    expect(rows.map((row) => row.titleKey)).toEqual([
      'settingsVoice.mode.local',
      'settingsVoice.mode.happier',
      'settingsVoice.mode.byo',
      'settingsVoice.mode.openaiRealtime',
      'settingsVoice.mode.grokRealtime',
      'settingsVoice.mode.openaiRealtimeCustom',
      'settingsVoice.mode.codexRealtime',
    ]);
  });

  it('selects a mode through a bounded config patch and provider-owned validator', () => {
    const settings = voiceSettingsParse({ providerId: null });
    const registry = createDefaultVoiceProviderRegistry();
    const selected = selectVoiceProviderOption(settings, registry, ELEVENLABS_PROVIDER_ID, 'byo');
    expect(selected).toMatchObject({
      providerId: ELEVENLABS_PROVIDER_ID,
      providers: { [ELEVENLABS_PROVIDER_ID]: { schemaVersion: 2, config: { billingMode: 'byo' } } },
    });
    expect(projectVoiceProviderSelectionRows(selected!, registry).find((row) => row.optionId === 'byo')?.selected).toBe(true);
  });

  it('uses the provider-owned schema version when selecting a provider without a saved envelope', () => {
    const declaration = PluginContributesV2Schema.parse({
      voiceProviders: [{
        id: 'conversation',
        title: 'External Voice',
        kind: 'conversation',
        roles: ['realtime_conversation'],
        platforms: ['web'],
        capabilities: {
          turn: { cancelResponse: true, bargeIn: false },
        },
        settings: {
          schemaVersion: 2,
          fields: [{
            id: 'profile',
            title: 'Profile',
            schema: { type: 'string', enum: ['balanced'] },
            default: 'balanced',
            presentation: {
              control: 'select',
              options: [{ value: 'balanced', title: 'Balanced' }],
            },
          }],
        },
        client: {
          artifactId: 'voice-runtime-web',
          exportName: 'activate',
        },
      }],
    }).voiceProviders[0]!;
    if (declaration.kind !== 'conversation') {
      throw new Error('expected conversation declaration');
    }
    const registry = createVoiceProviderRegistry({
      bundledContributions: [{
        pluginId: 'acme.external-voice',
        providerId: 'acme.external-voice/conversation',
        declaration,
      }],
      bundledPresentations: [{
        providerId: 'acme.external-voice/conversation',
        settingsSectionId: 'acme.external-voice/conversation',
        selectionOptions: [{
          id: 'default',
          modeId: 'default',
          order: 10,
          titleKey: 'External Voice',
          subtitleKey: 'acme.external-voice',
          configPatch: { profile: 'balanced' },
        }],
      }],
    });

    const selected = selectVoiceProviderOption(
      voiceSettingsParse({ providerId: null }),
      registry,
      'acme.external-voice/conversation',
      'default',
    );

    expect(selected).toMatchObject({
      providerId: 'acme.external-voice/conversation',
      providers: {
        'acme.external-voice/conversation': {
          schemaVersion: 2,
          config: {
            profile: 'balanced',
          },
        },
      },
    });
  });

  it('repairs invalid current-version bundled settings from the provider defaults when selected', () => {
    const settings = voiceSettingsParse({
      providerId: null,
      providers: {
        [CODEX_PROVIDER_ID]: {
          schemaVersion: 2,
          config: {
            globalConnectedServices: null,
            staleInvalidField: 'preserved-until-explicit-repair',
          },
        },
      },
    });
    const registry = createDefaultVoiceProviderRegistry();

    const selected = selectVoiceProviderOption(
      settings,
      registry,
      CODEX_PROVIDER_ID,
      'experimental',
    );

    expect(selected?.providerId).toBe(CODEX_PROVIDER_ID);
    expect(selected?.providers[CODEX_PROVIDER_ID]).toEqual({
      schemaVersion: 2,
      config: {
        globalConnectedServices: null,
      },
    });
  });

  it('does not rewrite an unsupported future provider settings envelope when selected', () => {
    const settings = voiceSettingsParse({
      providerId: null,
      providers: {
        [CODEX_PROVIDER_ID]: {
          schemaVersion: 3,
          config: {
            globalConnectedServices: null,
            futureField: 'preserved',
          },
        },
      },
    });
    const before = JSON.stringify(settings);

    expect(selectVoiceProviderOption(
      settings,
      createDefaultVoiceProviderRegistry(),
      CODEX_PROVIDER_ID,
      'experimental',
    )).toBeNull();
    expect(JSON.stringify(settings)).toBe(before);
  });

  it('removes disabled-package rows while preserving the inert settings envelope', () => {
    const settings = voiceSettingsParse({
      providerId: ELEVENLABS_PROVIDER_ID,
      providers: { [ELEVENLABS_PROVIDER_ID]: { schemaVersion: 1, config: { billingMode: 'byo', future: 'preserved' } } },
    });
    const before = JSON.stringify(settings);
    const registry = createDefaultVoiceProviderRegistry({ enabledPluginIds: new Set(['happier.voice.google']) });
    expect(projectVoiceProviderSelectionRows(settings, registry).some((row) => row.providerId === ELEVENLABS_PROVIDER_ID)).toBe(false);
    expect(JSON.stringify(settings)).toBe(before);
    expect(selectVoiceProviderOption(settings, registry, ELEVENLABS_PROVIDER_ID, 'byo')).toBeNull();
  });

  it('resolves descriptor-owned display metadata for a fake second provider without host edits', () => {
    const providerId = 'happier.voice.second/conversation';
    const settings = voiceSettingsParse({
      providerId,
      providers: {
        [providerId]: { schemaVersion: 1, config: { mode: 'live' } },
      },
    });
    const declaration = PluginContributesV2Schema.parse({
      voiceProviders: [{
        id: 'conversation',
        title: 'Second Voice',
        kind: 'conversation',
        roles: ['realtime_conversation'],
        platforms: ['web'],
        capabilities: { turn: { cancelResponse: false, bargeIn: false } },
        settings: {
          schemaVersion: 1,
          fields: [{
            id: 'mode',
            title: 'Mode',
            schema: { type: 'string', enum: ['live'] },
            default: 'live',
            presentation: {
              control: 'select',
              options: [{ value: 'live', title: 'Live' }],
            },
          }],
        },
        client: {
          artifactId: 'voice-runtime-web',
          exportName: 'activate',
        },
      }],
    }).voiceProviders[0]!;
    if (declaration.kind !== 'conversation') throw new Error('expected conversation declaration');
    const registry = createVoiceProviderRegistry({
      bundledContributions: [{
        pluginId: 'happier.voice.second',
        providerId,
        declaration,
      }],
      bundledPresentations: [{
        providerId,
        settingsSectionId: 'voice.provider.second',
        selectionOptions: [{
          id: 'live',
          modeId: 'live',
          order: 10,
          titleKey: 'settingsVoice.second.live',
          subtitleKey: 'settingsVoice.second.liveSubtitle',
          configPatch: { mode: 'live' },
        }],
      }],
    });

    expect(resolveSelectedVoiceProviderTitleKey(settings, registry)).toBe('settingsVoice.second.live');
  });

  it('returns null display metadata for a disabled or unready contribution', () => {
    const settings = voiceSettingsParse({
      providerId: ELEVENLABS_PROVIDER_ID,
      providers: { [ELEVENLABS_PROVIDER_ID]: { schemaVersion: 1, config: { billingMode: 'byo' } } },
    });
    const disabled = createDefaultVoiceProviderRegistry({ enabledPluginIds: new Set(['happier.voice.google']) });
    expect(resolveSelectedVoiceProviderTitleKey(settings, disabled)).toBeNull();

    const enabled = createDefaultVoiceProviderRegistry();
    const hosted = applyVoiceConversationsMode(settings, enabled, 'hosted');
    expect(hosted?.providerId).toBe(HAPPIER_HOSTED_VOICE_PROVIDER_ID);
    expect(resolveSelectedVoiceProviderTitleKey(hosted!, enabled)).toBe('settingsVoice.mode.happier');
    const byo = selectVoiceProviderOption(hosted!, enabled, OPENAI_PROVIDER_ID, 'byo');
    expect(byo).toMatchObject({ providers: { [OPENAI_PROVIDER_ID]: { config: { billingMode: 'byo' } } } });
    expect(resolveSelectedVoiceProviderTitleKey(byo!, enabled)).toBe('settingsVoice.mode.openaiRealtime');
  });
});
