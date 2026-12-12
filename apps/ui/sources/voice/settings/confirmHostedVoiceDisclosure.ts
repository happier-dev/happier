import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SETTINGS_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/settingsDeclarationActionIdsV1';
import { acceptHostedVoiceProcessing, hasAcceptedHostedVoiceProcessing } from '@happier-dev/protocol/voice/settings/providerSelection';
import type { VoiceSettingsPreparationContextV1 } from '@happier-dev/protocol/voice/settings/voiceSettingBindings';

import { Modal } from '@/modal';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areAccountSettingsScopesEqual } from '@/sync/domains/settings/scope/accountSettingsScope';
import { getStorage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';

/** Persistent presentation reads the same notice as the first-use prompt. */
export function hostedVoiceProcessingNotice() {
  return t('settingsVoice.pages.privacy.hostedProcessingNotice');
}

async function requestHostedVoiceDisclosure(context?: VoiceSettingsPreparationContextV1): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (context?.actionContext?.surface !== 'ui' || context.signal?.aborted || !context.isCurrent()) return 'unavailable';
  const accepted = await Modal.confirm(t('settingsVoice.pages.privacy.hostedProcessingTitle'), hostedVoiceProcessingNotice(), {
    confirmText: t('common.continue'),
  });
  if (!context.isCurrent() || context.signal?.aborted) return 'unavailable';
  return accepted ? 'accepted' : 'dismissed';
}

export async function confirmHostedVoiceSettingWrite(context?: VoiceSettingsPreparationContextV1): Promise<boolean> {
  const decision = await requestHostedVoiceDisclosure(context);
  if (decision === 'dismissed') {
    throw createActionExecuteFailureError({ ok: false, errorCode: 'approval_canceled', error: 'approval_canceled', effectAttempted: false });
  }
  return decision === 'accepted';
}

/** Retained hosted selections pass the same disclosure before the first provider effect. */
export async function ensureHostedVoiceDisclosure(signal: AbortSignal): Promise<boolean> {
  const scope = captureActiveServerAccountScopeLifetime();
  if (!scope?.isCurrent() || signal.aborted) return false;
  const { settingsScope, settings } = getStorage().getState();
  if (!areAccountSettingsScopesEqual(settingsScope, scope.scope)) return false;
  const before = settings.voice;
  if (hasAcceptedHostedVoiceProcessing(before)) return true;
  const actionContext = { surface: 'ui', serverId: scope.scope.serverId, expectedAccountId: scope.scope.accountId, signal } as const;
  if (await requestHostedVoiceDisclosure({ signal, isCurrent: scope.isCurrent, actionContext }) !== 'accepted') return false;
  const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
  if (!scope.isCurrent() || signal.aborted) return false;
  const executor = createDefaultActionExecutor({ voiceSettingsEdit: {
    before, next: acceptHostedVoiceProcessing(before), isLanguageOwnerCurrent: () => true,
  } });
  const result = await executor.execute(SETTINGS_SET_ACTION_ID_V1, { anchor: 'voiceConversations.edit', value: null }, actionContext);
  return result.ok && scope.isCurrent() && !signal.aborted;
}
