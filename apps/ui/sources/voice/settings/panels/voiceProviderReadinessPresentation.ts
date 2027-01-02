import type { VoiceRoleReadiness } from '@/voice/registry/readiness';
import { getLanguageDisplayNameForCode } from '@/constants/Languages';
import { getPreferredLanguage, t, tLoose } from '@/text';
import type { UnrecognisedSpeechLanguage } from '@/voice/local/localVoiceSettings';

/** The one sentence for a speech model that can't recognise the chosen language, wherever it is refused. */
export function presentUnrecognisedSpeechLanguage({ model, language }: UnrecognisedSpeechLanguage): string {
  return t('voice.readiness.language_unavailable_named', { model,
    language: getLanguageDisplayNameForCode(language, getPreferredLanguage()) });
}

export function translateVoiceReadiness(key: string, params?: { service: string; machine?: string }): string {
  if (key === 'voice.readiness.runtime_unknown' && params?.service) {
    return t('voice.readiness.runtime_unknown_named', params);
  }
  if (key === 'voice.readiness.voice_feature_policy_disabled') {
    return t('settingsVoice.pages.conversations.agentFeatureRequired', { feature: t('settingsFeatures.voice') });
  }
  if (key === 'voice.readiness.feature_policy_disabled') {
    return t('settingsVoice.pages.conversations.agentFeatureRequired', { feature: t('settingsFeatures.expVoiceAgent') });
  }
  if (key === 'settingsVoice.local.machineErrors.provider_agent_unavailable') {
    return t('settingsVoice.local.machineErrors.provider_agent_unavailable', { service: params?.service ?? t('voicePresence.title') });
  }
  return key === 'voice.readiness.settings_missing_required_setting'
    ? t('voice.readiness.settings_missing_required_setting', { service: params?.service ?? t('voicePresence.title') })
    : tLoose(key);
}

export type VoiceProviderReadinessPresentation = Readonly<{
  checking?: true;
  summary: string;
  reason: string | null;
  action: string | null;
  /** One short status for a choice in a list (a gallery tile); `reason` stays the full sentence. */
  short: string | null;
}>;

type VoiceReadinessShort =
  | 'needsSetup' | 'needsKey' | 'needsApproval' | 'offOnServer' | 'needsComputer' | 'needsAddress'
  | 'needsModel' | 'installing' | 'notInstalled' | 'unavailableHere' | 'needsUpdate' | 'cantCheck';

function resolveVoiceReadinessShort(code: string): VoiceReadinessShort {
  if (code.endsWith('_installing')) return 'installing';
  if (code.endsWith('_unknown') || code === 'device_stt_availability_unknown') return 'cantCheck';
  if (code === 'credential_approval_required') return 'needsApproval';
  if (code.startsWith('credential_')) return 'needsKey';
  if (code === 'server_feature_disabled') return 'offOnServer';
  if (code === 'feature_policy_disabled' || code === 'voice_feature_policy_disabled') return 'needsSetup';
  if (code.startsWith('execution_machine_') || code.startsWith('daemon_')) return 'needsComputer';
  if (code.startsWith('endpoint_')) return 'needsAddress';
  if (code === 'model_missing') return 'needsModel';
  if (code === 'runtime_missing') return 'notInstalled';
  if (code === 'settings_unsupported_version' || code === 'settings_needs_migration' || code.endsWith('_incompatible')) return 'needsUpdate';
  if (code.startsWith('settings_') || code === 'provider_mode_unknown' || code === 'provider_unselected') return 'needsSetup';
  return 'unavailableHere';
}

/**
 * A check that ran and could not observe its fact (a runtime, a model, the machine): one fact for every
 * consumer, said "Couldn't check" with Check again as its one remedy, never "not checked yet" or
 * "choose another provider".
 */
export function isVoiceReadinessCouldNotCheck(
  readiness: Pick<VoiceRoleReadiness, 'status' | 'reasonKey' | 'recoveryAction'>,
): boolean {
  return readiness.status === 'unavailable' && readiness.recoveryAction === 'retry' && readiness.reasonKey.endsWith('_unknown');
}

export function resolveVoiceProviderReadinessPresentation(
  readiness: Pick<VoiceRoleReadiness, 'status' | 'code' | 'reasonKey' | 'recoveryAction' | 'selectedAgent' | 'unrecognisedSpeechLanguage'>,
  translate: (key: string, params?: { service: string; machine?: string }) => string,
  service?: string,
  context?: Readonly<{ resolving?: boolean; machineName?: string }>,
): VoiceProviderReadinessPresentation {
  if (readiness.code === 'credential_unknown' && context?.resolving) {
    const checking = translate('profiles.requirements.checking');
    return { checking: true, summary: checking, reason: checking, action: null, short: checking };
  }
  const summary = readiness.code === 'agent_signed_out' && readiness.selectedAgent
    ? t('settingsVoice.local.machineErrors.agent_signed_out', { agent: readiness.selectedAgent.title,
      machine: readiness.selectedAgent.machineLabel ?? readiness.selectedAgent.runtimeTarget?.machineId ?? '' })
    : readiness.unrecognisedSpeechLanguage ? presentUnrecognisedSpeechLanguage(readiness.unrecognisedSpeechLanguage)
    : translate(readiness.reasonKey, {
      service: (readiness.code === 'runtime_unknown' ? readiness.selectedAgent?.title : undefined) ?? service ?? t('voicePresence.title'),
      machine: readiness.selectedAgent?.machineLabel ?? context?.machineName,
    });
  if (readiness.status === 'ready') {
    return { summary, reason: null, action: null, short: null };
  }
  return {
    summary,
    reason: summary,
    action: readiness.selectedAgent?.runtimeTarget && readiness.recoveryAction === 'open_provider_settings'
      && (readiness.code === 'agent_signed_out' || readiness.code.startsWith('runtime_'))
      ? t('voiceSurface.setUpAgent', { agent: readiness.selectedAgent.title }) : readiness.recoveryAction === 'none'
      ? null
      : translate(
        // A check that could not complete is checked again; any other Retry stays Retry.
        readiness.recoveryAction === 'retry' ? isVoiceReadinessCouldNotCheck(readiness) ? 'voice.readiness.actions.check_again' : 'common.retry'
        : `voice.readiness.actions.${readiness.recoveryAction}`),
    // Device speech still being asked about has not been checked yet; any other unknown is a check that could not complete.
    short: isVoiceReadinessCouldNotCheck(readiness) ? translate('voice.readiness.short.cantCheck')
      : readiness.code === 'device_stt_availability_unknown' ? translate('settingsVoice.pages.pipeline.notChecked')
      : readiness.code === 'runtime_feature_disabled' ? summary
      : translate(`voice.readiness.short.${readiness.selectedAgent?.needsSignIn ? 'needsSetup' : resolveVoiceReadinessShort(readiness.code)}`),
  };
}
