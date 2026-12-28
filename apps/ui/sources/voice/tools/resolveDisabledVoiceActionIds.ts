import { findVoiceExecutionActionSpec, listVoiceActionBlockSpecs, type ActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { getVoiceActionToolName } from '@happier-dev/protocol/actions/actionVoiceToolSummary';
import { isCurrentUiContextActionId, type ActionId } from '@happier-dev/protocol/actions/actionIds';

import type { Settings } from '@/sync/domains/settings/settings';
import { isInventoryPrivacyAction } from '@/sync/domains/settings/actionSettingsPolicy';
import { readVoicePrivacySettings } from '@/sync/domains/settings/readVoicePrivacySettings';
import { resolveLocalFeaturePolicyEnabled } from '@/sync/domains/features/featureLocalPolicy';

/**
 * Voice runtime, feature and privacy availability for catalogs and retained handlers.
 * Actions-settings enablement belongs to the executor’s effective bound-Session
 * policy, including Account policy when the conversation has no owned overlay.
 */
export function isVoiceActionAvailableInState(
  state: Readonly<{ settings?: Readonly<Partial<Settings>> | null }>,
  actionId: ActionId,
): boolean {
  return readVoiceActionAvailability(state)(actionId);
}

/** Read the local Voice policy once for one discovery or tool projection. */
export function readVoiceActionAvailability(
  state: Readonly<{ settings?: Readonly<Partial<Settings>> | null }>,
): (actionId: ActionId) => boolean {
  const settings = state?.settings;
  if (!settings) return () => true;
  if (!resolveLocalFeaturePolicyEnabled('voice', {
    experiments: settings.experiments ?? false,
    featureToggles: settings.featureToggles ?? {},
  })) {
    return () => false;
  }

  const privacy = readVoicePrivacySettings(settings);
  return actionId => !(privacy.currentUiContextMode === 'off'
    && (isCurrentUiContextActionId(actionId) || findVoiceExecutionActionSpec(actionId)?.bindings?.voiceActionById === 'current_ui'))
    && (privacy.shareDeviceInventory || !isInventoryPrivacyAction(actionId));
}

export function resolveEnabledVoiceToolActionSpecsFromState(state: Readonly<{ settings?: Readonly<Partial<Settings>> | null }>): readonly ActionSpec[] {
  const isAvailable = readVoiceActionAvailability(state);
  return listVoiceActionBlockSpecs().filter(spec => getVoiceActionToolName(spec) && isAvailable(spec.id));
}

export function resolveDisabledVoiceActionIdsFromState(state: Readonly<{ settings?: Readonly<Partial<Settings>> | null }>): readonly ActionId[] {
  const isAvailable = readVoiceActionAvailability(state);
  const disabled = listVoiceActionBlockSpecs()
    .filter(spec => !isAvailable(spec.id))
    .map(spec => spec.id)
    .sort((a, b) => String(a).localeCompare(String(b)));
  return disabled;
}
