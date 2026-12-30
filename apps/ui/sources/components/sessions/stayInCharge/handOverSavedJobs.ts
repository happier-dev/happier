import { editOwnTask } from '@/components/sessions/work/editOwnTask';
import type { SavedTaskHandoverSelection } from '@/components/sessions/work/sessionWorkTaskItems';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

/** Gives the saved jobs this chat leads to another chat, one after the other. The first refusal ends it, in words. */
export async function moveSavedJobs({ jobs, from, to, scope }: Readonly<{
    jobs: readonly SavedTaskHandoverSelection[]; from: string; to: string; scope: ServerAccountScope;
}>): Promise<string | null> {
    for (const job of jobs) {
        const refusal = await editOwnTask(scope, job, {
            expectedVersion: job.expectedVersion, expectedLeadSessionId: from, fields: { assignee: { kind: 'session', sessionId: to } },
        });
        if (refusal !== null) return refusal;
    }
    return null;
}
