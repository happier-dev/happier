import { describe, expect, it } from 'vitest';
import { projectVoiceReadinessRequirement } from '@/voice/registry/readiness';

import {
  VOICE_SETTINGS_EXECUTION_MACHINE_FOCUS_TARGET,
  VOICE_SETTINGS_PRIVACY_FOCUS_TARGET,
  VOICE_SETTINGS_PROVIDER_FOCUS_TARGET,
  resolveVoiceSettingsRecoveryFocus,
  resolveVoiceSettingsRouteFocus,
  resolveVoiceSettingsRecoveryTarget,
} from './voiceSettingsRouteFocus';

describe('voice settings route focus', () => {
  it('routes an unreachable speech Machine to Choose a machine and leaves transient unknowns informational', () => {
    const unreachable = projectVoiceReadinessRequirement('conversation_tts', 'local_neural', 'execution_machine', 'incompatible')!;
    expect(resolveVoiceSettingsRecoveryTarget(unreachable)).toEqual(VOICE_SETTINGS_EXECUTION_MACHINE_FOCUS_TARGET);
    const unknown = projectVoiceReadinessRequirement('conversation_tts', 'local_neural', 'runtime', 'unknown')!;
    expect(resolveVoiceSettingsRecoveryTarget(unknown)).toBeNull();
  });
  it.each([
    ['conversation_stt', 'sttAssetId'],
    ['conversation_tts', 'ttsAssetId'],
  ] as const)('opens the model control for %s', (role, anchor) => {
    const missing = projectVoiceReadinessRequirement(role, 'local_neural', 'model', 'missing')!;
    expect(resolveVoiceSettingsRecoveryTarget(missing)).toEqual({
      pathname: '/settings/voice/conversations', params: { setting: `voiceConversations.${anchor}` },
    });
  });
  it('opens Features without focusing a Voice settings control', () => {
    expect(resolveVoiceSettingsRecoveryTarget('open_features')).toBe('/settings/features');
    expect(resolveVoiceSettingsRecoveryFocus('open_features')).toBeNull();
    expect(resolveVoiceSettingsRecoveryTarget('configure_credential')).toEqual(VOICE_SETTINGS_PROVIDER_FOCUS_TARGET);
    expect(resolveVoiceSettingsRecoveryTarget('select_execution_machine')).toEqual(VOICE_SETTINGS_EXECUTION_MACHINE_FOCUS_TARGET);
    expect(resolveVoiceSettingsRecoveryTarget('install_model')).toEqual({
      pathname: '/settings/voice/conversations', params: { focus: 'local' },
    });
  });
  it('keeps provider disclosure and context-sharing focus as separate destinations', () => {
    expect(VOICE_SETTINGS_PROVIDER_FOCUS_TARGET).toMatchObject({
      pathname: '/settings/voice/conversations',
      params: { setting: 'voiceConversations.provider' },
    });
    expect(VOICE_SETTINGS_PRIVACY_FOCUS_TARGET).toMatchObject({
      params: { focus: 'privacy' },
    });
    expect(VOICE_SETTINGS_PROVIDER_FOCUS_TARGET).not.toEqual(
      VOICE_SETTINGS_PRIVACY_FOCUS_TARGET,
    );
    expect(VOICE_SETTINGS_EXECUTION_MACHINE_FOCUS_TARGET).toMatchObject({
      pathname: '/settings/voice/advanced',
      params: { setting: 'voiceAdvanced.executionMachine' },
    });
  });

  it('accepts canonical Voice section focus and fails closed for other values', () => {
    expect(resolveVoiceSettingsRouteFocus('provider')).toBe('provider');
    expect(resolveVoiceSettingsRouteFocus(['privacy', 'provider'])).toBe('privacy');
    expect(resolveVoiceSettingsRouteFocus('execution_machine')).toBe('execution_machine');
    expect(resolveVoiceSettingsRouteFocus('local')).toBe('local');
    expect(resolveVoiceSettingsRouteFocus('disclosure')).toBeNull();
    expect(resolveVoiceSettingsRouteFocus(undefined)).toBeNull();
  });

  it('maps readiness recovery through the existing settings section focus owner', () => {
    expect(resolveVoiceSettingsRecoveryFocus('select_execution_machine')).toBe('execution_machine');
    expect(resolveVoiceSettingsRecoveryFocus('install_model')).toBe('local');
    expect(resolveVoiceSettingsRecoveryFocus('configure_credential')).toBe('provider');
    expect(resolveVoiceSettingsRecoveryFocus('switch_provider')).toBe('provider');
    expect(resolveVoiceSettingsRecoveryFocus('none')).toBeNull();
    expect(resolveVoiceSettingsRecoveryFocus('retry')).toBeNull();
  });
});
