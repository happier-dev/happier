import type { Href } from 'expo-router';
import { getSettingsDeclarationCatalogV1 } from '@happier-dev/protocol/actions/settings/settingsDeclarationCatalog';

import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { SETTING_ANCHOR_QUERY_PARAM } from '@/components/settings/catalog/settingDeclarations';
import { VOICE_ADVANCED_SETTINGS, VOICE_CONVERSATIONS_SETTINGS } from './voiceSettingsDeclarations';
import type { VoiceRoleReadiness } from '@/voice/registry/readiness';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { projectVoiceProviderSettings } from '@/voice/registry/providerRegistry';
import type { VoiceSettings } from '@/sync/domains/settings/voiceSettings';

type RouteParamValue = string | string[] | undefined;

export const VOICE_SETTINGS_PRIVACY_FOCUS_TARGET = {
  pathname: SETTINGS_ROUTES.voice,
  params: { focus: 'privacy' },
} as const satisfies Href;

export const VOICE_SETTINGS_PROVIDER_FOCUS_TARGET = {
  pathname: SETTINGS_ROUTES.voiceConversations,
  params: { [SETTING_ANCHOR_QUERY_PARAM]: VOICE_CONVERSATIONS_SETTINGS.settings.provider.anchor },
} as const satisfies Href;

/**
 * Choosing the Voice machine as a recovery: Advanced always shows the one execution machine field, whatever
 * runs where (lab v12 removed the page-header chip; Hear, Dictation and Think show it only beside "On a machine").
 */
export const VOICE_SETTINGS_EXECUTION_MACHINE_FOCUS_TARGET = {
  pathname: SETTINGS_ROUTES.voiceAdvanced,
  params: { [SETTING_ANCHOR_QUERY_PARAM]: VOICE_ADVANCED_SETTINGS.settings.executionMachine.anchor },
} as const satisfies Href;

export type VoiceSettingsRouteFocus = 'privacy' | 'provider' | 'execution_machine' | 'local';

export function resolveVoiceSettingsRecoveryFocus(
  action: string,
): Exclude<VoiceSettingsRouteFocus, 'privacy'> | null {
  switch (action) {
    case 'select_execution_machine': return 'execution_machine';
    case 'install_model': return 'local';
    case 'select_provider':
    case 'switch_provider':
    case 'open_provider_settings':
    case 'configure_credential':
    case 'review_credential_access':
    case 'configure_endpoint': return 'provider';
    default: return null;
  }
}

/** The existing feature turn-on destination and section recovery share one route owner. */
type RecoveryReadiness = Pick<VoiceRoleReadiness, 'status' | 'code' | 'recoveryAction'> & Partial<Pick<VoiceRoleReadiness, 'providerId' | 'role'>>;

export function resolveVoiceSettingsRecoveryTarget(readiness: RecoveryReadiness, providerId?: string | null): Href | null;
export function resolveVoiceSettingsRecoveryTarget(action: string, providerId?: string | null, role?: VoiceRoleReadiness['role'], voice?: Pick<VoiceSettings, 'providers'>): Href | null;
export function resolveVoiceSettingsRecoveryTarget(input: string | RecoveryReadiness, providerId?: string | null, role?: VoiceRoleReadiness['role'], voice?: Pick<VoiceSettings, 'providers'>): Href | null {
  // An unsettled observation has no setup destination; its owner will publish the result.
  if (typeof input !== 'string' && (input.status === 'ready'
    || (input.status === 'unavailable' && input.code.endsWith('_unknown')))) return null;
  const action = typeof input === 'string' ? input : input.recoveryAction;
  const selectedProviderId = providerId ?? (typeof input === 'string' ? null : input.providerId);
  if (action === 'open_provider_settings' && selectedProviderId) {
    const registry = createDefaultVoiceProviderRegistry();
    const entry = registry.get(selectedProviderId);
    const agentAction = entry?.presentation?.agentAction;
    // Both create and update are anchored on the same state-selected control.
    // Keep provisioning and confirmation with the contributed settings Action.
    const missingSettingId = voice && entry?.kind === 'voice.conversation-provider.v1' && entry.source.kind === 'external'
      ? projectVoiceProviderSettings(entry, voice.providers[selectedProviderId] ?? null)?.missingSettingId
      : undefined;
    const setting = (agentAction || missingSettingId) ? getSettingsDeclarationCatalogV1(registry).find(row =>
      row.pageId === 'voiceConversations' && (agentAction
        ? row.operation?.owner === 'voiceProviderSettingsAction'
          && row.operation.options?.[0] === selectedProviderId
          && row.operation.options?.[1] === agentAction.createActionId
        : row.storage?.owner === 'voiceProviderFieldBinding'
          && row.storage.options?.[0] === selectedProviderId
          && row.storage.options?.[1] === missingSettingId)) : null;
    if (setting) return { pathname: SETTINGS_ROUTES.voiceConversations,
      params: { [SETTING_ANCHOR_QUERY_PARAM]: setting.anchor } };
  }
  if (action === 'open_features') return SETTINGS_ROUTES.features;
  if (action === 'install_model') {
    const speechRole = typeof input === 'string' ? role : input.role;
    const settings = VOICE_CONVERSATIONS_SETTINGS.settings;
    const asset = speechRole === 'conversation_stt' ? settings.sttAssetId
      : speechRole === 'conversation_tts' ? settings.ttsAssetId : null;
    if (asset) return { pathname: SETTINGS_ROUTES.voiceConversations,
      params: { [SETTING_ANCHOR_QUERY_PARAM]: asset.anchor } };
  }
  const focus = resolveVoiceSettingsRecoveryFocus(action);
  if (focus === 'provider') return VOICE_SETTINGS_PROVIDER_FOCUS_TARGET;
  if (focus === 'execution_machine') return VOICE_SETTINGS_EXECUTION_MACHINE_FOCUS_TARGET;
  return focus ? { pathname: SETTINGS_ROUTES.voiceConversations, params: { focus } } : null;
}

export function resolveVoiceSettingsRouteFocus(
  value: RouteParamValue,
): VoiceSettingsRouteFocus | null {
  const candidate = Array.isArray(value) ? value[0] : value;
  return candidate === 'privacy'
    || candidate === 'provider'
    || candidate === 'execution_machine'
    || candidate === 'local'
    ? candidate
    : null;
}
