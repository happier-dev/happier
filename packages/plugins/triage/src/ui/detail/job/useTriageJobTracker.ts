import { useState } from 'react';
import { useSurfaceContext, usePluginTranslation } from '@happier-dev/plugin-ui';
import { useExecutePluginAction } from '@happier-dev/plugin-ui/hostApi';
import {
    isSavedJobTrackerCopyDestination, mergeSavedJobTrackerCopy, projectSavedJobTrackerCopy, readSavedJobTrackerSource, TRIAGE_TASKS_COPY_JOB_ACTION_REF_V1, TriageCopyJobResultV1Schema,
    type SavedJobTrackerDestination, type SavedJobTrackerPress, type TriageCopyJobResultV1, type TriageEntryRefV1,
} from '@happier-dev/triage-protocol/v1';

import { sameTriageSourceIdentity } from '../../../corpus/identity/components.js';
import { triageEntryRowKey } from '../../../projection/listWindow.js';
import { internalTaskOwnerAccountIdV1 } from '../../../internalTasks/identity.js';
import { readTriageJobProgressPieces, type TriageJobModel } from './jobModel.js';
import { readTriageSourceDescriptorV1 } from '../sourceSurface.js';
import type { useTriageJobIssueDetails } from './jobIssues.js';
import type { TriageTaskInventory } from './useTriageTaskInventory.js';

export function useTriageJobTracker(
    job: TriageJobModel | null,
    list: TriageTaskInventory['list'],
    retryDestination?: SavedJobTrackerDestination,
) {
    const { execution, execute, pendingApproval } = useExecutePluginAction(TRIAGE_TASKS_COPY_JOB_ACTION_REF_V1);
    const surface = useSurfaceContext();
    const text = usePluginTranslation();
    const [pressed, setPressed] = useState<{
        accountId: string; serverId: string; jobTaskId: string; destination: SavedJobTrackerDestination;
        previous?: TriageCopyJobResultV1; targets: readonly string[];
    }>();
    if (!job || !list || internalTaskOwnerAccountIdV1(job.root.ref, list.scope.accountId) !== list.scope.accountId) return undefined;
    const jobTaskId = job.root.ref.entryId;
    const { accountId, serverId } = list.scope;
    const ownerTasks = new Map(list.todos.filter(task => (task.ownerAccountId ?? accountId) === accountId).map(task => [task.id, task]));
    const current = pressed?.accountId === accountId && pressed.serverId === serverId && pressed.jobTaskId === jobTaskId ? pressed : undefined;
    const savedPlan = ownerTasks.get(jobTaskId)?.savedPlanJobTaskId === jobTaskId;
    const tasks = [job.root, ...readTriageJobProgressPieces(job)].flatMap(piece => {
        const task = ownerTasks.get(piece.ref.entryId);
        return task && (task.id === jobTaskId || (!task.group && (!savedPlan || task.savedPlanJobTaskId === jobTaskId))) ? [{ ...task, taskId: task.id, title: piece.title }] : [];
    });
    const saved = readSavedJobTrackerSource(tasks);
    const destination = current?.destination ?? retryDestination;
    const source = saved.source ?? destination;
    if (!source) return undefined;

    let press: SavedJobTrackerPress | undefined;
    if (current) {
        const { previous, targets } = current;
        const progress = { previous, targets, repeat: true };
        const settle = (result: TriageCopyJobResultV1): SavedJobTrackerPress => ({
            kind: 'settled', result: mergeSavedJobTrackerCopy(previous, result, { jobTaskId, targets }),
        });
        if (execution.status === 'pending') press = { kind: pendingApproval ? 'waiting' : 'making', ...progress };
        else if (execution.status === 'success') {
            const result = TriageCopyJobResultV1Schema.safeParse(execution.result);
            press = result.success ? settle(result.data) : { kind: 'unknown', ...progress };
        } else if (execution.status === 'error' && execution.effectAttempted === false) {
            press = settle({ kind: 'refused', reason: execution.code });
        } else if (execution.status !== 'idle') press = { kind: 'unknown', ...progress };
    }
    const retry = destination && destination.kindId === source.kindId
        && sameTriageSourceIdentity(destination.source, source.source)
        && (!saved.attempt || destination.sourceInstanceId === saved.attempt.sourceInstanceId)
        ? destination : undefined;
    const place = readTriageSourceDescriptorV1(surface, source.source, text)?.displayName ?? '';
    const needsTrackerLink = tasks.some(task =>
        task.about === undefined && task.trackerCopyAttempt !== undefined && !task.trackerCopyAttempt.refused);
    const issueRefs = needsTrackerLink ? tasks.flatMap(task => task.about && task.trackerCopyAttempt && !task.trackerCopyAttempt.refused
        && isSavedJobTrackerCopyDestination(task.trackerCopyAttempt, source) ? [task.about] : []) : undefined;
    return {
        place, pluginId: source.source.pluginId, issueRefs,
        project: (details: ReturnType<typeof useTriageJobIssueDetails>) => projectSavedJobTrackerCopy({
            destination: source, place, job: job.root.title,
            tasks: needsTrackerLink ? tasks.map(task => ({
                ...task,
                url: task.about === undefined ? undefined : details.get(triageEntryRowKey(task.about))?.url,
            })) : tasks,
            press,
            ...(retry && job.complete ? { send: (taskIds: readonly string[]) => {
                if (execution.status === 'pending') return;
                setPressed({ accountId, serverId, jobTaskId, destination: retry, targets: taskIds,
                    previous: press?.kind === 'settled' ? press.result : press?.previous });
                void execute({ v: 1, jobTaskId, destination: retry, taskIds });
            } } : {}),
        }),
    };
}
