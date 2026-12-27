import { SESSION_RETENTION_LEAVING_DISMISS_ACTION_ID_V1, SESSION_RETENTION_LEAVING_KEEP_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { SessionLeavingKeepPinRefusalV1Schema } from '@happier-dev/protocol/retention/sessionLeavingV1';
import { SESSION_MANAGED_TARGET_BUSY_CODE } from '@happier-dev/protocol/spawnSession';

import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { describeManagedAcquisitionRefusal } from '@/sync/ops/actions/managedAcquisitionFailureCopy';
import { sessionOrganizationBatchRefusalError } from '@/sync/ops/sessionOrganization/sessionOrganizationBatch';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import type { KeepStackKeepResult } from './KeepStack';

const execute = createFrontDoorActionExecute();

export function dismissLeavingNotice(serverId: string, input: { through: number; batchId?: string } | { policyStartsAt: number }): void {
  const actionId = SESSION_RETENTION_LEAVING_DISMISS_ACTION_ID_V1;
  fireAndForget(execute(actionId, input, { surface: 'ui', serverId }).then(result => requireActionSuccess(result, actionId)), {
    tag: 'retention.dismissLeavingNotice',
  });
}

/**
 * The Home keeps a Session in one write, including returning an archived Session to the list.
 */
export async function keepLeavingSession(
  input: Readonly<{
    serverId: string;
    expectedAccountId: string;
    sessionId: string;
    plansAction: Readonly<{ label: string; onPress: () => void }> | null;
  }>,
): Promise<KeepStackKeepResult> {
  try {
    const outcome = await execute(SESSION_RETENTION_LEAVING_KEEP_ACTION_ID_V1, { sessionId: input.sessionId }, {
      surface: 'ui', serverId: input.serverId, expectedAccountId: input.expectedAccountId,
    });
    if (!outcome.ok) {
      if (outcome.errorCode === SESSION_MANAGED_TARGET_BUSY_CODE) {
        return { ok: false, message: describeManagedAcquisitionRefusal(outcome.errorCode) ?? outcome.error };
      }
      const refusal = SessionLeavingKeepPinRefusalV1Schema.safeParse({
        error: outcome.errorCode, details: readRecord(outcome.details).details,
      });
      if (refusal.success) {
        const message = sessionOrganizationBatchRefusalError({ error: refusal.data.error, limit: refusal.data.details.limit }).message;
        return { ok: false, message, ...(input.plansAction ? { action: input.plansAction } : {}) };
      }
    }
    requireActionSuccess(outcome, SESSION_RETENTION_LEAVING_KEEP_ACTION_ID_V1);
    return { ok: true };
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
