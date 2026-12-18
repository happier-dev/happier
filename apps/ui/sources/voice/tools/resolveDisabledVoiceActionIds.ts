import { listVoiceActionBlockSpecs, listVoiceToolActionSpecs, type ActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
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
  if (state?.settings) {
    if (!resolveLocalFeaturePolicyEnabled('voice', state.settings as any)) {
      return false;
    }
    const privacy = readVoicePrivacySettings(state.settings);
    if (privacy.currentUiContextMode === 'off' && isCurrentUiContextActionId(actionId)) {
      return false;
    }
    if (!privacy.shareDeviceInventory && isInventoryPrivacyAction(actionId)) {
      return false;
    }
  }
  return true;
}

export function resolveEnabledVoiceToolActionSpecsFromState(state: Readonly<{ settings?: Readonly<Partial<Settings>> | null }>): readonly ActionSpec[] {
  return listVoiceToolActionSpecs().filter((spec) => isVoiceActionAvailableInState(state, spec.id as ActionId));
}

export function resolveDisabledVoiceActionIdsFromState(state: Readonly<{ settings?: Readonly<Partial<Settings>> | null }>): readonly ActionId[] {
  const disabled = listVoiceActionBlockSpecs()
    .filter((spec) => !isVoiceActionAvailableInState(state, spec.id as ActionId))
    .map((spec) => spec.id as ActionId)
    .sort((a, b) => String(a).localeCompare(String(b)));
  return disabled;
}
