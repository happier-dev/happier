import { SESSION_PIN_LIMIT_EXCEEDED_ACTION_CODE } from '@happier-dev/protocol/sessions/organization/mutations';

import { sessionOrganizationActions } from '@/sync/ops/sessionOrganization/sessionOrganizationActions';
import { t } from '@/text';

import type { KeepStackKeepResult } from './KeepStack';

/**
 * Keep = pin, through the one pin Action an agent reaches too. At the limit the owner's own message
 * names the limit; the card returns with it, plus a way to a plan only where the server shows plans.
 */
export async function keepLeavingSession(
  input: Readonly<{
    serverId: string;
    sessionId: string;
    plansAction: Readonly<{ label: string; onPress: () => void }> | null;
  }>,
): Promise<KeepStackKeepResult> {
  try {
    const outcome = await sessionOrganizationActions.setPin(input.sessionId, true, { serverId: input.serverId });
    if (outcome.ok) return { ok: true };
    const message = outcome.error || t('errors.unknownError');
    return outcome.errorCode === SESSION_PIN_LIMIT_EXCEEDED_ACTION_CODE && input.plansAction
      ? { ok: false, message, action: input.plansAction }
      : { ok: false, message };
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error && error.message
          ? error.message
          : t('errors.unknownError'),
    };
  }
}
