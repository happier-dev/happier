import * as React from 'react';
import { TRIAGE_TASKS_COPY_JOB_ACTION_REF_V1, mergeSavedJobTrackerCopy, TriageCopyJobResultV1Schema, type SavedJobTrackerPress, type TriageCopyJobInputV1, type TriageCopyJobResultV1 } from '@happier-dev/triage-protocol/v1';
import type { TriageTaskCreationDestinationV1 } from '@happier-dev/protocol/tasks/entryRefV1';

import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readMachineTargetForSession } from '@/sync/ops/sessionMachineTarget';

type Press = Readonly<{ account: ServerAccountScopeLifetime; jobTaskId: string; destination: TriageTaskCreationDestinationV1; state: SavedJobTrackerPress }>;
type Confirmations = readonly { taskId: string; expectedVersion: number }[];
type AutomaticTasks = NonNullable<Extract<TriageCopyJobInputV1, { jobTaskId: string }>['automaticTasks']>;
type Send = Readonly<{ automatic: readonly AutomaticTasks[number][] }> | Readonly<{ confirmed: Confirmations; taskIds: readonly string[] }>;

export function readPlanTrackerPress(press: Press | null, account: ServerAccountScopeLifetime | null, jobTaskId: string): Press | undefined {
    return press?.jobTaskId === jobTaskId && press.account.isCurrent()
        && areServerAccountScopesEqual(press.account.scope, account?.scope) ? press : undefined;
}

export function usePlanTrackerPress(execute: ReturnType<typeof useMountedActionExecution>['executeCaptured'], sessionId: string) {
    const [press, setPress] = React.useState<Press | null>(null);
    const latest = React.useRef<Press | null>(null);
    const send = React.useCallback((account: ServerAccountScopeLifetime, jobTaskId: string, destination: TriageTaskCreationDestinationV1, selection: Send) => {
        if (!account.isCurrent()) return;
        const earlier = readPlanTrackerPress(latest.current, account, jobTaskId)?.state;
        if (earlier?.kind === 'making' || earlier?.kind === 'waiting') return;
        const previous = earlier?.kind === 'settled' ? earlier.result : earlier?.previous;
        const targets = 'automatic' in selection ? selection.automatic.map(task => task.taskId) : selection.taskIds;
        const progress = { previous, targets, repeat: 'taskIds' in selection };
        const current: Press = { account, jobTaskId, destination, state: { kind: 'making', ...progress } };
        latest.current = current;
        setPress(current);
        const publish = (state: SavedJobTrackerPress) => {
            if (account.isCurrent() && latest.current?.account === account && latest.current.jobTaskId === jobTaskId) {
                latest.current = { ...current, state };
                setPress(latest.current);
            }
        };
        const settle = (result: TriageCopyJobResultV1) => publish({
            kind: 'settled', result: mergeSavedJobTrackerCopy(previous, result, { jobTaskId, targets }),
        });
        // The App makes the copy itself, but a tracker is reached through a computer: the one this chat runs on.
        const machineId = readMachineTargetForSession({ ...account.scope, sessionId })?.machineId;
        void execute(account, 'action.invoke', {
            action: TRIAGE_TASKS_COPY_JOB_ACTION_REF_V1,
            input: { v: 1, jobTaskId, destination, ...('automatic' in selection
                ? { automaticTasks: selection.automatic }
                : { taskIds: selection.taskIds, ...(selection.confirmed.length ? { confirmMissingTasks: selection.confirmed } : {}) }) },
        }, { retainEffectResult: true, ...(machineId ? { executionRunTargetMachineId: machineId } : {}), onApprovalPending: () => publish({ kind: 'waiting', ...progress }) }).then(result => {
            if (!result.ok) {
                if (result.effectAttempted === false) settle({ kind: 'refused', reason: result.errorCode ?? 'task_tracker_copy_unavailable' });
                else publish({ kind: 'unknown', ...progress });
                return;
            }
            const parsed = TriageCopyJobResultV1Schema.safeParse(result.result);
            if (parsed.success) settle(parsed.data);
            else publish({ kind: 'unknown', ...progress });
        }, () => publish({ kind: 'unknown', ...progress }));
    }, [execute, sessionId]);
    return { press, send };
}
