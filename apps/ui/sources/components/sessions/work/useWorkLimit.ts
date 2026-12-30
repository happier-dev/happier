import { SESSION_WORK_CAPACITY_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import type { SelectedWorkStopLead } from './selectedWorkStop';
import { useLastWrite } from './useLastWrite';

/** How many of a job's agents may work at once (null: as many as the computers carry). */
export function useWorkLimit(lead: SelectedWorkStopLead | null, saved: number | null) {
    const { value: limit, problem, set } = useLastWrite<number | null>(saved, lead && (async limit => {
        const result = await createFrontDoorActionExecute()(SESSION_WORK_CAPACITY_SET_ACTION_ID_V1, { sessionId: lead.sessionId, limit },
            { surface: 'ui', serverId: lead.serverId, expectedAccountId: lead.expectedAccountId });
        return result.ok ? null : resolveActionExecutionFailureMessage(result, t('errors.operationFailed')) ?? t('errors.operationFailed');
    }));
    return { limit, problem, set };
}
