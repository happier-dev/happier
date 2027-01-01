import { buildTaskAddressKeyV1 } from '@happier-dev/protocol/todos/taskResourceV1';

import { editOwnTask } from '@/components/sessions/work/editOwnTask';
import type { SavedTaskHandoverSelection } from '@/components/sessions/work/sessionWorkTaskItems';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import type { HandOverGood } from './HandOverBoard';

export type SavedJobMoveOutcome = Readonly<{ job: SavedTaskHandoverSelection; error: string | null }>;

/** Gives each saved job to another chat and returns the outcome of that Task's edit. */
export async function moveSavedJobs({ jobs, from, to, scope }: Readonly<{
    jobs: readonly SavedTaskHandoverSelection[]; from: string; to: string; scope: ServerAccountScope;
}>): Promise<readonly SavedJobMoveOutcome[]> {
    const outcomes: SavedJobMoveOutcome[] = [];
    for (const job of jobs) {
        const { error } = await editOwnTask(scope, job, {
            expectedVersion: job.expectedVersion, expectedLeadSessionId: from, fields: { assignee: { kind: 'session', sessionId: to } },
        });
        outcomes.push({ job, error });
    }
    return outcomes;
}

/** The jobs one by one, but only while one of them was refused: otherwise they go over with their pieces. */
export function describeRefusedJobs({ outcomes, moving, onTryAgain }: Readonly<{
    outcomes: readonly SavedJobMoveOutcome[]; moving: boolean; onTryAgain?: (job: SavedTaskHandoverSelection) => void;
}>): readonly HandOverGood[] {
    if (!outcomes.some(({ error }) => error !== null)) return [];
    return outcomes.map(({ job, error }): HandOverGood => ({ key: `job:${buildTaskAddressKeyV1(job)}`, icon: 'list-checks', title: job.title,
        ...(error === null ? { state: 'over' } : moving ? { state: 'moving' }
            : { state: 'failed', line: error, ...(onTryAgain ? { onTryAgain: () => onTryAgain(job) } : {}) }) }));
}
