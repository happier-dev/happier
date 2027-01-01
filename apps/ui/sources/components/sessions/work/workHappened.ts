import * as React from 'react';
import { InternalTaskListOutputAnswerSchema } from '@happier-dev/protocol/actions/internalTaskActions';

import { resolveCurrentGoalItem } from '@/components/sessions/workState/sessionGoalSelectors';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionWorkStateFromMetadata } from '@/sync/domains/session/workState/readSessionWorkState';
import type { Session } from '@/sync/domains/state/storageTypes';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { startOfLocalDayMs } from '@/utils/time/localDay';

import type { SessionWorkSources } from './sessionWorkSources';
import type { WorkPiece } from './workPieces';
import type { WorkProjection } from './workProjection';

const executeAction = createFrontDoorActionExecute();
/** Days a weekday names without doubt. */
const NAMED_DAYS_MS = 6 * 86_400_000;

export function hasOpenGoal(session: Session | null): boolean {
    return session !== null && resolveCurrentGoalItem(readSessionWorkStateFromMetadata(readSessionOwnerMetadataView(session))) !== null;
}

/** A job of several pieces came to its end: every piece is done and nobody works on it or waits for the person. */
export function isWorkJobDone(sources: Pick<SessionWorkSources, 'projection' | 'leadStatus'>): boolean {
    const { projection, leadStatus } = sources;
    return projection.pieces.length > 1 && projection.pieces.every(piece => piece.group === 'done')
        && projection.summary.outstanding === 0 && leadStatus?.bucket !== 'working' && leadStatus?.bucket !== 'needs_you';
}

function readLastMoment({ sessions, workflows, backgroundRuns, agents }: WorkProjection): number | null {
    const moments = [...sessions, ...workflows, ...backgroundRuns, ...agents]
        .flatMap(item => item.timelineEndedAtMs ?? item.outcomeAtMs ?? item.atMs ?? []);
    return moments.length > 0 ? Math.max(...moments) : null;
}

/** "What happened on Thursday", when all of it was on one day. */
export function describeWorkHappened(projection: WorkProjection, startedAtMs: number | null, nowMs: number): Readonly<{ title: string; line: string }> {
    const lastMs = readLastMoment(projection);
    const day = lastMs === null ? null : startOfLocalDayMs(lastMs);
    if (day === null || startedAtMs === null || startOfLocalDayMs(startedAtMs) !== day) return { title: t('stepIn.happened.title'), line: t('stepIn.happened.wholeJob') };
    const today = startOfLocalDayMs(nowMs);
    return {
        title: day === today ? t('stepIn.happened.today') : today - day <= NAMED_DAYS_MS
            ? t('stepIn.happened.onDay', { day: formatWithCachedDateTimeFormatter(day, undefined, { weekday: 'long' }) }) : t('stepIn.happened.title'),
        line: t('stepIn.happened.wholeDay'),
    };
}

export type WorkDeployTarget = Readonly<{ projectSourceId: string; environmentId: string; online: boolean }>;

/** The one place the job's Tasks say it goes online, read from their owner; null while unknown, for none and for several. */
export function useWorkDeployTarget(lifetime: ServerAccountScopeLifetime | undefined, pieces: readonly WorkPiece[]): WorkDeployTarget | null {
    const tasks = JSON.stringify(pieces.flatMap(({ ref }) => ref.kind === 'task' ? [{ ownerAccountId: ref.ownerAccountId, taskId: ref.taskId }] : []));
    const [read, setRead] = React.useState<Readonly<{ tasks: string; target: WorkDeployTarget | null }> | null>(null);
    React.useEffect(() => {
        if (tasks === '[]' || !lifetime?.isCurrent()) return;
        let active = true;
        const { serverId, accountId } = lifetime.scope;
        void executeAction('tasks.internal.list', { selection: { kind: 'ids', tasks: JSON.parse(tasks) } },
            { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, expectedAccountId: accountId }).then(response => {
            const list = response.ok ? InternalTaskListOutputAnswerSchema.safeParse(response.result) : null;
            if (!active || !lifetime.isCurrent() || !list?.success || list.data.status !== 'ok') return;
            const going = list.data.todos.flatMap(({ handoff }) => handoff?.deployTo ? [{ ...handoff.deployTo, online: handoff.deploymentOutcome === 'clean' }] : []);
            const [first] = going;
            setRead({ tasks, target: first && going.every(({ environmentId, projectSourceId }) => environmentId === first.environmentId && projectSourceId === first.projectSourceId)
                ? { ...first, online: going.every(({ online }) => online) } : null });
        }, () => {});
        return () => { active = false; };
    }, [lifetime, tasks]);
    return read?.tasks === tasks ? read.target : null;
}
