import { describe, expect, it } from 'vitest';

import { readLocalConversationVoiceSettings, voiceSettingsDefaults, voiceSettingsParse, writeLocalConversationVoiceSettings, writeVoiceDiagnosticsSettings } from '@/sync/domains/settings/voiceSettings';
import { t } from '@/text';
import { OPENAI_REALTIME_DEFAULT_SETTINGS } from '../../../../../packages/plugins/openai/src/protocol/voice/settings';
import { HAPPIER_HOSTED_VOICE_PROVIDER_ID } from '@happier-dev/protocol/voice/settings/hostedConversation';
import { projectVoicePrivacyPath, projectVoiceStackPrivacy, type VoicePrivacyRow } from './projectVoicePrivacyPath';
import { buildLocalVoiceConversationSteps } from './pipeline/voicePipelineSteps';

const MACHINE = { machineId: 'm1', machineLabel: 'devbox' };

function row(rows: readonly VoicePrivacyRow[], key: VoicePrivacyRow['key']) {
  return rows.find((entry) => entry.key === key);
}

function stops(entry: VoicePrivacyRow | undefined) {
  return entry?.stops.map((stop) => stop.label);
}

function localVoice(stt: Record<string, unknown>, tts: Record<string, unknown>, conversation?: Record<string, unknown>) {
  const config = readLocalConversationVoiceSettings(voiceSettingsDefaults);
  return writeLocalConversationVoiceSettings({ ...voiceSettingsDefaults, providerId: 'local_conversation' }, {
    ...config, ...conversation, stt: { ...config.stt, ...stt }, tts: { ...config.tts, ...tts },
  } as typeof config);
}

describe('projectVoicePrivacyPath', () => {
  it('shows the hosted audio destination when Dictation is the only active voice service', () => {
    const voice = voiceSettingsParse({ providerId: null, dictation: { sttBinding: 'hosted' } });
    const path = projectVoicePrivacyPath({ voice, machine: MACHINE });
    expect(row(path.rows, 'audio')).toBeUndefined();
    expect(stops(row(path.rows, 'dictation'))).toEqual([
      t('settingsVoice.pages.privacy.pathThisDevice'),
      t('settingsVoice.pages.dictation.hostedTitle'),
    ]);
  });

  it('names the actual path for local speech on the Voice computer, and only says so once', () => {
    const base = readLocalConversationVoiceSettings(voiceSettingsDefaults);
    const voice = localVoice(
      { provider: 'local_neural', localNeural: { ...base.stt.localNeural, execution: 'daemon' } },
      { provider: 'local_neural', localNeural: { ...base.tts.localNeural, execution: 'daemon' } },
    );
    const path = projectVoicePrivacyPath({ voice, machine: MACHINE });
    const audio = row(path.rows, 'audio');
    expect(stops(audio)).toEqual([t('settingsVoice.pages.privacy.pathThisDevice'), 'devbox']);
    expect(audio?.note).toContain(t('settingsVoice.pages.privacy.staysLocal'));
    expect(row(path.rows, 'replies')).toBeUndefined();
    expect(row(path.rows, 'recordings')?.stops[0]?.label).toBe(t('settingsVoice.pages.privacy.recordingOff'));
  });

  it('keeps local speech on the device when it runs there', () => {
    const base = readLocalConversationVoiceSettings(voiceSettingsDefaults);
    const voice = localVoice(
      { provider: 'local_neural', localNeural: { ...base.stt.localNeural, execution: 'device' } },
      { provider: 'local_neural', localNeural: { ...base.tts.localNeural, execution: 'device' } },
    );
    expect(stops(row(projectVoicePrivacyPath({ voice, machine: MACHINE }).rows, 'audio'))).toEqual([t('settingsVoice.pages.privacy.pathThisDevice')]);
  });

  it('routes a realtime service through its declared processing facts and terms', () => {
    const path = projectVoicePrivacyPath({
      voice: voiceSettingsParse({
        providerId: 'happier.voice.openai/realtime-openai',
        providers: { 'happier.voice.openai/realtime-openai': { schemaVersion: 1, config: OPENAI_REALTIME_DEFAULT_SETTINGS } },
      }),
      machine: MACHINE,
    });
    expect(stops(row(path.rows, 'audio'))).toEqual([t('settingsVoice.pages.privacy.pathThisDevice'), 'OpenAI or the selected custom Provider connection']);
    expect(row(path.rows, 'audio')?.note).toBe(t('settingsVoice.pages.privacy.servicePolicy'));
    expect(stops(row(path.rows, 'reads'))).toEqual(['OpenAI or the selected custom Provider']);
    expect(row(path.rows, 'replies')).toBeUndefined();
  });

  it('does not claim Happier Voice audio stays on this device', () => {
    const path = projectVoicePrivacyPath({ voice: voiceSettingsParse({ providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID }), machine: MACHINE });
    const hosted = t('settingsVoice.pages.dictation.hostedTitle');
    expect(stops(row(path.rows, 'audio'))).toEqual([t('settingsVoice.pages.privacy.pathThisDevice'), hosted]);
    expect(row(path.rows, 'audio')?.note).toBe(t('settingsVoice.pages.privacy.servicePolicy'));
    expect(stops(row(path.rows, 'reads'))).toEqual([hosted]);
  });

  it('says separately where reply text goes when speech leaves differently from audio', () => {
    const base = readLocalConversationVoiceSettings(voiceSettingsDefaults);
    const voice = localVoice({ provider: 'local_neural', localNeural: { ...base.stt.localNeural, execution: 'daemon' } }, { provider: 'device' });
    const path = projectVoicePrivacyPath({ voice, machine: MACHINE });
    expect(stops(row(path.rows, 'audio'))).toEqual([t('settingsVoice.pages.privacy.pathThisDevice'), 'devbox']);
    expect(row(path.rows, 'replies')?.stops[0]?.label).toBe(t('settingsVoice.pages.privacy.pathReplyText'));
  });

  it('leaves Dictation out when it hears in the same place as the conversation', () => {
    const sameDevice = localVoice({ provider: 'device' }, { provider: 'device' });
    expect(row(projectVoicePrivacyPath({ voice: sameDevice, machine: MACHINE }).rows, 'dictation')).toBeUndefined();
    expect(projectVoiceStackPrivacy(buildLocalVoiceConversationSteps(sameDevice, MACHINE))).toEqual({ kind: 'device_speech' });
  });

  it.each([
    { hear: 'happier.voice.google/gemini-stt', speak: 'device', service: 'Gemini' },
    { hear: 'device', speak: 'happier.voice.google/google-cloud-tts', service: 'Google Cloud' },
  ])('summarizes both speech policies with $service and Device speech', ({ hear, speak, service }) => {
    const voice = localVoice({ provider: hear }, { provider: speak });
    const steps = buildLocalVoiceConversationSteps(voice, MACHINE);
    expect(projectVoiceStackPrivacy(steps)).toEqual({ kind: 'device_speech', cloudService: expect.stringContaining(service) });
  });

  it('summarizes Your own stack as hybrid while audio stays on your machines, naming where it stays', () => {
    const base = readLocalConversationVoiceSettings(voiceSettingsDefaults);
    const onMachine = localVoice(
      { provider: 'local_neural', localNeural: { ...base.stt.localNeural, execution: 'daemon' } },
      { provider: 'local_neural', localNeural: { ...base.tts.localNeural, execution: 'daemon' } },
    );
    expect(projectVoiceStackPrivacy(buildLocalVoiceConversationSteps(onMachine, MACHINE))).toEqual({ kind: 'hybrid', audioPlace: 'devbox' });
    const onDevice = localVoice(
      { provider: 'local_neural', localNeural: { ...base.stt.localNeural, execution: 'device' } },
      { provider: 'local_neural', localNeural: { ...base.tts.localNeural, execution: 'device' } },
    );
    expect(projectVoiceStackPrivacy(buildLocalVoiceConversationSteps(onDevice, MACHINE))).toEqual({ kind: 'hybrid', audioPlace: t('settingsVoice.pages.privacy.pathThisDevice') });
  });

  it('reflects diagnostic recording from the settings owner', () => {
    const on = writeVoiceDiagnosticsSettings(voiceSettingsDefaults, { ...voiceSettingsParse(voiceSettingsDefaults).diagnostics, enabled: true, consentVersion: 1, captureSttInput: true } as never);
    expect(row(projectVoicePrivacyPath({ voice: on, machine: MACHINE }).rows, 'recordings')?.stops[0]?.label).toBe(t('settingsVoice.pages.privacy.recordingOn'));
  });
});
