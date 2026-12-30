import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SETTINGS_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/settingsDeclarationActionIdsV1';
import { acceptHostedVoiceProcessing, hasAcceptedHostedVoiceProcessing } from '@happier-dev/protocol/voice/settings/providerSelection';
import type { VoiceSettingsPreparationContextV1 } from '@happier-dev/protocol/voice/settings/voiceSettingBindings';

import { Modal } from '@/modal';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areAccountSettingsScopesEqual } from '@/sync/domains/settings/scope/accountSettingsScope';
import { getStorage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { getVoiceSessionLifecycleController } from '@/voice/session/voiceSessionLifecycleControllerStore';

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

/** Admit hosted processing and follow the acknowledgement for the lifetime of that use. */
export async function ensureHostedVoiceDisclosure(
  signal: AbortSignal,
  options?: Readonly<{ attemptSignal: AbortSignal; onWithdraw?: () => Promise<void> }>,
): Promise<boolean> {
  const scope = captureActiveServerAccountScopeLifetime();
  if (!scope?.isCurrent() || signal.aborted) return false;
  const storage = getStorage();
  const { settingsScope, settings } = storage.getState();
  if (!areAccountSettingsScopesEqual(settingsScope, scope.scope)) return false;
  const before = settings.voice;
  if (!hasAcceptedHostedVoiceProcessing(before)) {
    const actionContext = { surface: 'ui', serverId: scope.scope.serverId, expectedAccountId: scope.scope.accountId, signal } as const;
    if (await requestHostedVoiceDisclosure({ signal, isCurrent: scope.isCurrent, actionContext }) !== 'accepted') return false;
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    if (!scope.isCurrent() || signal.aborted) return false;
    const executor = createDefaultActionExecutor({ voiceSettingsEdit: {
      before, next: acceptHostedVoiceProcessing(before), isLanguageOwnerCurrent: () => true,
    } });
    const result = await executor.execute(SETTINGS_SET_ACTION_ID_V1, { anchor: 'voiceConversations.edit', value: null }, actionContext);
    if (!result.ok || !scope.isCurrent() || signal.aborted) return false;
    const current = storage.getState();
    if (!areAccountSettingsScopesEqual(current.settingsScope, scope.scope)
        || !hasAcceptedHostedVoiceProcessing(current.settings.voice)) return false;
  }

  const attemptSignal = options?.attemptSignal ?? signal;
  if (attemptSignal.aborted) return false;
  const conversation = getVoiceSessionLifecycleController();
  const end = options?.onWithdraw ?? (conversation ? () => conversation.stop('') : undefined);
  if (end) {
    const detach = () => {
      unsubscribe();
      accountRetirement.dispose();
      attemptSignal.removeEventListener('abort', detach);
    };
    const unsubscribe = storage.subscribe(state => {
      if (!areAccountSettingsScopesEqual(state.settingsScope, scope.scope)) return;
      if (hasAcceptedHostedVoiceProcessing(state.settings.voice)) return;
      detach();
      fireAndForget(end(), { tag: 'Voice.hostedProcessingWithdrawn' });
    }, { settings: ['voice'] });
    const accountRetirement = scope.onRetire(detach);
    attemptSignal.addEventListener('abort', detach, { once: true });
  }
  return true;
}
