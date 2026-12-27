import type { MachineSetupObservationV1 } from '@happier-dev/protocol/machines/setup/machineSetupObservationV1';
import type { MachineSetupObservationReasonV1Schema } from '@happier-dev/protocol/machines/setup/machineSetupObservationReasonV1';
import type { z } from 'zod/mini';
import type { FiniteCommandFailureDetailsV1 } from '@happier-dev/protocol/actions/operations/v1';

import { t } from '@/text';

export type MachineSetupObservationReason = z.infer<typeof MachineSetupObservationReasonV1Schema>;

const REASON_KEYS = {
  required_fact_unavailable: 'machineDetailPage.security.reasons.requiredFactUnavailable',
  needs_admin_to_check: 'machineDetailPage.security.reasons.needsAdminToCheck',
  package_manager_busy: 'machineDetailPage.security.reasons.packageManagerBusy',
  package_lists_missing: 'machineDetailPage.security.reasons.packageListsMissing',
  foreign_effect_conflict: 'machineDetailPage.security.reasons.foreignEffectConflict',
  private_scope_unenforceable: 'machineDetailPage.security.reasons.checkFailed',
  remove_unsupported: 'machineDetailPage.security.reasons.checkFailed',
  plan_changed: 'machineDetailPage.security.reasons.planChanged',
  validation_failed: 'machineDetailPage.security.reasons.checkFailed',
  native_effect_failed: 'machineDetailPage.security.reasons.checkFailed',
  admin_access_unavailable: 'machineDetailPage.security.reasons.adminAccessUnavailable',
} as const satisfies Record<MachineSetupObservationReason, string>;

export function machineSetupRecipeStatusWord(status: MachineSetupObservationV1['recipes'][number]['status'] | null): string {
    switch (status) {
        case 'satisfied': return t('deps.ui.installed');
        case 'drifted': return t('machinePresets.setup.tab.recipeDrifted');
        case 'unsupported': return t('machinePresets.setup.tab.recipeUnsupported');
        default: return t('machinePresets.setup.tab.recipeUnchecked');
    }
}

/** The setup owner's typed reason, in words: one sentence for Security's updates rows and Setup's recipe rows. */
export function describeMachineSetupReason(reason: MachineSetupObservationReason | null | undefined): string {
  return t(reason ? REASON_KEYS[reason] : 'machineDetailPage.security.reasons.checkFailed');
}

export function describeMachineSetupStoppedCommand(step: string, failure: FiniteCommandFailureDetailsV1): string {
  return failure.exitCode === null
    ? t('machinePresets.setup.commandStopped', { step })
    : t('machinePresets.setup.commandStoppedWithExit', { step, code: failure.exitCode });
}

/** A native step's machine-readable cause, in words: the typed reasons keep their sentence, any other cause reads as a failed check. */
export function describeMachineSetupFailureCause(cause: string | undefined): string {
  return describeMachineSetupReason(cause && Object.hasOwn(REASON_KEYS, cause) ? (cause as MachineSetupObservationReason) : null);
}
