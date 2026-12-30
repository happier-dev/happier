import * as React from 'react';

import { SESSION_WORK_CAPACITY_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import type { SelectedWorkStopLead } from './selectedWorkStop';

/**
 * How many of a job's agents may work at once (null: as many as the computers carry). A press shows at once; while one
 * number is on its way the next presses wait and only the last of them is sent.
 */
export function useWorkLimit(lead: SelectedWorkStopLead | null, saved: number | null) {
    // What was asked for stands until the Session itself says a number.
    const [asked, setAsked] = React.useState<Readonly<{ limit: number | null; saved: number | null }> | null>(null);
    const [problem, setProblem] = React.useState<string | null>(null);
    const wanted = React.useRef<number | null>(null);
    const sending = React.useRef(false);
    const send = async (target: SelectedWorkStopLead) => {
        sending.current = true;
        try {
            for (let sent: number | null | undefined; sent !== wanted.current;) {
                sent = wanted.current;
                const result = await createFrontDoorActionExecute()(SESSION_WORK_CAPACITY_SET_ACTION_ID_V1, { sessionId: target.sessionId, limit: sent },
                    { surface: 'ui', serverId: target.serverId, expectedAccountId: target.expectedAccountId });
                if (result.ok) continue;
                setAsked(null);
                setProblem(resolveActionExecutionFailureMessage(result, t('errors.operationFailed')) ?? t('errors.operationFailed'));
                return;
            }
        } finally {
            sending.current = false;
        }
    };
    return {
        limit: asked !== null && asked.saved === saved ? asked.limit : saved,
        problem,
        set: lead === null ? undefined : (limit: number | null) => {
            wanted.current = limit;
            setAsked({ limit, saved });
            setProblem(null);
            if (!sending.current) fireAndForget(send(lead), {
                tag: 'useWorkLimit.set', onError: () => { setAsked(null); setProblem(t('errors.operationFailed')); },
            });
        },
    };
}
