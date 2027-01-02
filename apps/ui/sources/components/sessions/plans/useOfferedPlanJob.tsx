import * as React from 'react';

import { InstalledPluginMarkById } from '@/components/plugins/shared/InstalledPluginMarkById';
import { readBundledPluginName } from '@/sync/domains/plugins/ui/installedPluginText';
import { useSessionDisplayNameSource } from '@/sync/store/hooks';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';
import { readSessionOwnTitle } from '@/utils/sessions/sessionUtils';
import type { PlanSavedJob, PlanTrackerCopy } from './planCardModel';
import { useOpenSavedPlanTasks, usePlanPageNavigation } from './OfferedPlanTasks';
import { useSavedPlanJob } from './useSavedPlanJob';
import type { usePlanTaskSave } from './usePlanTaskSave';

const MARK_PX = 16;
type SavedPlanJob = NonNullable<ReturnType<typeof useSavedPlanJob>>;

/** A tracker as the card names it, with its own mark. */
function trackerPlace(pluginId: string): Pick<PlanTrackerCopy, 'place' | 'mark'> {
    return { place: readBundledPluginName(pluginId) ?? pluginId, mark: <InstalledPluginMarkById pluginId={pluginId} size={MARK_PX} /> };
}

/**
 * Before the save: the line that says which tracker gets the plan's issues, with the destination a press beside it
 * hands in. Where the line isn't drawn, nothing may be handed in.
 */
export function usePlannedTracker({ sessionId, serverId, destination, tasks, parts = tasks.length }: Readonly<{
    sessionId: string;
    serverId: string | null | undefined;
    destination: ReturnType<typeof usePlanTaskSave>['trackerDestination'];
    tasks: readonly Readonly<{ title: string }>[];
    /** How many of them this press would send. */
    parts?: number;
}>): Readonly<{ copy: PlanTrackerCopy; destination: NonNullable<typeof destination> }> | undefined {
    const session = useSessionDisplayNameSource(sessionId, serverId);
    // The Home names a job the same way when its Session has no title.
    const job = (session && readSessionOwnTitle(session)) ?? tasks[0]?.title;
    return React.useMemo(() => destination && job && parts > 0
        ? { copy: { ...trackerPlace(destination.source.pluginId), job, total: parts + 1 }, destination } : undefined, [destination, job, parts]);
}

/** The job a plan was saved as, for the cards in its chat. Undefined until the chat's own Tasks hold it. */
export function useOfferedPlanJob(sessionId: string, save: Pick<ReturnType<typeof usePlanTaskSave>,
    'account' | 'openHref' | 'saved' | 'state' | 'trackerDestination' | 'trackerPress'>): PlanSavedJob | undefined {
    const navigate = usePlanPageNavigation();
    const openJob = useOpenSavedPlanTasks(save, navigate);
    const { account, saved, state, trackerDestination, trackerPress } = save;
    const job = useSavedPlanJob({
        sessionId, account, trackerDestination, trackerPress,
        jobTaskId: state.kind === 'saved' ? saved?.jobTaskId ?? saved?.tasks[0]?.taskId : undefined,
    });
    return React.useMemo(() => {
        if (!job) return undefined;
        const opens = (href: string | null | undefined) => href && navigate ? () => navigate(href) : undefined;
        const project = (job: Omit<SavedPlanJob, 'issueRead'>): PlanSavedJob => ({
            title: job.job.title, issue: job.job.issue, onOpen: openJob,
            tracker: job.tracker && { ...job.tracker, ...trackerPlace(job.tracker.pluginId),
                news: job.tracker.news?.map(news => {
                    const url = news.kind === 'unknown' ? news.url : undefined;
                    return url ? { ...news, onOpenPlace: () => { void requestOpenExternalUrl(url); } } : news;
                }) },
            parts: job.parts.map(({ taskId, title, issue, workState, statusLine, href }) => ({
                taskId, title, issue, state: workState ?? undefined, line: statusLine, onOpen: opens(href),
            })),
        });
        const issueRead = job.issueRead;
        return { ...project(job), issueRead: issueRead && { ...issueRead, project: answers => project(issueRead.project(answers)) } };
    }, [job, navigate, openJob]);
}
