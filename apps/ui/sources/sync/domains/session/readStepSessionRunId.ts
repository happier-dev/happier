import { SessionAwarenessOriginV1Schema } from '@happier-dev/protocol/sessions/awareness/projectionV1';

/** The Workflow Run a Session says it is a step of. Only the Run's key proves it. */
export function readStepSessionRunId(origin: unknown): string | null {
    const parsed = SessionAwarenessOriginV1Schema.safeParse(origin);
    return parsed.success && parsed.data.kind === 'run_step' ? parsed.data.runId ?? null : null;
}
