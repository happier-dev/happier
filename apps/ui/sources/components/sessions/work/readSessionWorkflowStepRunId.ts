import type { Session } from '@/sync/domains/state/storageTypes';

/** The workflow run a Session is a step of (`origin.kind === 'run_step'`), or `null` for every other Session. */
export function readSessionWorkflowStepRunId(session: Pick<Session, 'origin'> | null | undefined): string | null {
    const origin = session?.origin;
    return origin?.kind === 'run_step' && origin.runId ? origin.runId : null;
}

/**
 * Whether the person can restart this Session: a Workflow step's Session is retried through its Run, so its
 * failures carry no advice to restart it. Transcript sources and readers holding a Session read this one answer.
 */
export function readSessionRestart(session: Pick<Session, 'origin'> | null | undefined): 'unavailable' | undefined {
    return readSessionWorkflowStepRunId(session) === null ? undefined : 'unavailable';
}
