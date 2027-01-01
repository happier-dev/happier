import * as React from 'react';

import type { ReturnedResultRow } from '@/components/results/useReturnedResults';
import { useWorkflowRunNowController } from '@/components/workflows/run/useWorkflowRunNowController';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { buildRepeatResultRunRequest, readRepeatResultInputPeriod, type RepeatResultForm, type RepeatResultPeriod } from './repeatResult';

/** Month and trial keep separate intents on the same returned edition. Each can reopen its own pending start. */
export function useRepeatResultStart({ row, sessionId, form, surface }: Readonly<{
    row: ReturnedResultRow;
    sessionId: string;
    form: RepeatResultForm;
    surface: 'month' | 'trial';
}>) {
    const intent = JSON.stringify(['repeat-result', surface, row.serverId, sessionId, row.artifact.id, row.returnedVersion]);
    const controller = useWorkflowRunNowController(useActiveServerAccountScopeLifetime(), intent);
    const { runNow, retainedRequest } = controller;
    const confirm = React.useCallback(async (period: RepeatResultPeriod) => {
        const request = retainedRequest
            ? { ...retainedRequest.input, originSessionId: sessionId, refusal: 'inline' as const }
            : buildRepeatResultRunRequest(form, sessionId, period);
        return request ? runNow(request) : null;
    }, [form, retainedRequest, runNow, sessionId]);
    return {
        confirm,
        canConfirm: retainedRequest !== null || (form.then.kind === 'sendPrompt' && form.then.prompt.trim() !== ''),
        retainedPeriod: readRepeatResultInputPeriod(retainedRequest?.input.inputs),
        pending: controller.pendingRunId !== null && controller.isPending(controller.pendingRunId),
        pendingStop: controller.pendingStop,
        refusal: controller.refusal,
    };
}
