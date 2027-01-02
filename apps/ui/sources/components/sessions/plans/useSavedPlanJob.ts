import type { BoardTaskItems } from '@/components/boards/model/boardTaskItems';
import * as React from 'react';
import { buildWorkBoardItemKeyV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { buildTaskAddressKeyV1 } from '@happier-dev/protocol/todos/taskResourceV1';
import { resolvePieceGroup } from '@happier-dev/plugin-ui/presentation';
import {
    isSavedJobTrackerCopyDestination, projectSavedJobTrackerCopy, readSavedJobTrackerSource, readTriageEntryRouteSegmentV1, type SavedJobTrackerDestination,
} from '@happier-dev/triage-protocol/v1';

import { projectSessionWorkTaskPiece, readSavedJobTaskKeys, readWorkItemTaskHref, useSharedSessionTaskItems } from '@/components/sessions/work/sessionWorkTaskItems';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { readPlanTrackerPress, type usePlanTrackerPress } from './usePlanTrackerPress';

type Input = Readonly<{
    sessionId: string;
    account: ServerAccountScopeLifetime | null;
    jobTaskId: string | undefined;
    trackerDestination?: SavedJobTrackerDestination;
    trackerPlace?: string;
    trackerPress: ReturnType<typeof usePlanTrackerPress>;
}>;

/** The chat's saved job and its parts, from the same authorized Work read. */
export function useSavedPlanJob({ sessionId, account, jobTaskId, trackerDestination, trackerPlace, trackerPress }: Input) {
    const work = useSharedSessionTaskItems(account?.scope, sessionId);
    const { press, send } = trackerPress;
    return React.useMemo(() => {
        if (!work || !jobTaskId) return null;
        const { items, linkedRefs } = work.items;
        const rows = linkedRefs.flatMap(ref => {
            if (ref.kind !== 'task') return [];
            const item = items.get(buildWorkBoardItemKeyV1(ref));
            return item?.task ? [{ ref, item, task: item.task }] : [];
        });
        const job = rows.find(row => row.task.address.taskId === jobTaskId && row.task.address.ownerAccountId === work.scope.accountId)
            ?? rows.find(row => row.task.address.taskId === jobTaskId);
        if (!job) return null;
        const members = readSavedJobTaskKeys(work, job.task.address);
        const parts = rows.filter(row => row !== job && !row.task.group && members.has(buildTaskAddressKeyV1(row.task.address)));
        const projectTask = ({ ref, task, item }: (typeof rows)[number]) => {
            const sourceRef = task.sourceItemId === undefined ? undefined : {
                ...ref, qualifiedId: { ...ref.qualifiedId, id: task.sourceItemId },
            };
            const sourceKey = sourceRef && buildWorkBoardItemKeyV1(sourceRef);
            const source = sourceKey === undefined ? undefined : items.get(sourceKey)?.source;
            return {
                taskId: task.address.taskId, title: item.title,
                about: task.sourceItemId === undefined ? undefined : readTriageEntryRouteSegmentV1(task.sourceItemId) ?? undefined,
                designation: source?.designation, url: source?.url, trackerCopyAttempt: task.trackerCopyAttempt, creationIntent: task.creationIntent,
                trackerLabel: source?.tracker, savedPlanJobTaskId: task.savedPlanJobTaskId, sourceRef, sourceKey, source,
                workState: resolvePieceGroup(projectSessionWorkTaskPiece({
                    ...task, title: item.title, state: task.state ?? item.category ?? undefined,
                }, sessionId, work.scope.accountId).classification),
                statusLine: item.categoryLabel,
                href: item.page && readWorkItemTaskHref(ref.pluginId, item.page),
            };
        };
        const jobFacts = projectTask(job);
        const partFacts = parts.map(projectTask);
        const facts = [jobFacts, ...partFacts.filter(part => jobFacts.savedPlanJobTaskId === undefined
            || part.savedPlanJobTaskId === jobTaskId)];
        const ownsJob = job.task.address.ownerAccountId === work.scope.accountId;
        const currentPress = readPlanTrackerPress(press, account, jobTaskId);
        const saved = readSavedJobTrackerSource(facts);
        const offered = trackerDestination && (!saved.attempt || isSavedJobTrackerCopyDestination(saved.attempt, trackerDestination))
            ? trackerDestination : undefined;
        const retryDestination = currentPress?.destination ?? offered;
        const trackerSource = ownsJob ? retryDestination ?? trackerDestination ?? saved.source : undefined;
        const projectTracker = (tasks: typeof facts) => trackerSource && account ? projectSavedJobTrackerCopy({
            destination: trackerSource, job: job.item.title,
            place: trackerPlace ?? tasks.find(task => task.trackerLabel !== undefined)?.trackerLabel ?? '',
            tasks, press: currentPress?.state,
            ...(retryDestination ? { send: taskIds => send(account, jobTaskId, retryDestination, { taskIds }) } : {}),
        }) : undefined;
        const project = (tracker: ReturnType<typeof projectTracker>) => {
            const projectRow = ({ taskId, title, workState, statusLine, href }: typeof jobFacts) => ({
                taskId, title, workState, statusLine, href, issue: tracker?.issues.get(taskId),
            });
            return { jobTaskId, job: projectRow(jobFacts), parts: partFacts.map(projectRow), tracker: tracker?.copy, complete: work.items.complete };
        };
        const tracker = projectTracker(facts);
        const making = currentPress?.state.kind === 'making' || currentPress?.state.kind === 'waiting';
        const issueRead = tracker && account ? {
            account, jobTaskId, sessionId,
            refs: making ? [] : facts.flatMap(task => task.about && task.sourceRef && !task.source
                && tracker.issues.get(task.taskId)?.kind !== 'made' ? [task.sourceRef] : []),
            project: (answers: BoardTaskItems['items']) => project(projectTracker(facts.map(task => {
                const source = task.source ?? (task.sourceKey === undefined ? undefined : answers.get(task.sourceKey)?.source);
                return source ? { ...task, designation: source.designation, url: source.url, trackerLabel: source.tracker } : task;
            }))),
        } : undefined;
        return { ...project(tracker), issueRead };
    }, [account, jobTaskId, press, send, sessionId, trackerDestination, trackerPlace, work]);
}
