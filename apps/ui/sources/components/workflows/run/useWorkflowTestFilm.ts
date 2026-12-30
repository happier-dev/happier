import * as React from 'react';
import type { WorkflowProgressEnvelopeV1, WorkflowRunInvocationIndexV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { createTryItPlayback, type TryItPlayback } from '@/components/reviews/tryIt/tryItPlayback';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';

import type { WorkflowInvocationStructureEntry } from './workflowInvocationStructure';
import { readWorkflowTestFilmMoment, readWorkflowTestFilmParts, readWorkflowTestFilmPlace, readWorkflowTestFilmSteps, type WorkflowTestFilm } from './workflowTestFilm';

const NO_STEPS: ReturnType<typeof readWorkflowTestFilmSteps> = new Map();
const NO_PARTS: ReturnType<typeof readWorkflowTestFilmParts> = [];

export type WorkflowTestFilmReading = Readonly<{ film: WorkflowTestFilm; playback: TryItPlayback; parts: typeof NO_PARTS }>;

/**
 * The film of the test whose step is open. It is read once for a test, and again while it is still being saved and
 * the Run changes; all steps of the test share it, and the place in it. Only the film's own player fetches its bytes.
 */
export function useWorkflowTestFilm(input: Readonly<{
    runId: string | null;
    definition: WorkflowDefinitionV1 | null;
    invocations: readonly WorkflowRunInvocationIndexV1[];
    structure: ReadonlyMap<string, WorkflowInvocationStructureEntry>;
    progressById: ReadonlyMap<string, WorkflowProgressEnvelopeV1>;
    selectedInvocationId: string | null;
    actions: Pick<WorkflowRunDetailActions, 'getInvocation'>;
    lifetime: ServerAccountScopeLifetime | null;
    enabled: boolean;
    /** Changes whenever the Run may have moved on. */
    revision: string;
}>): WorkflowTestFilmReading | null {
    const { actions, definition, enabled, invocations, lifetime, progressById, runId, selectedInvocationId, structure } = input;
    const place = React.useMemo(() => readWorkflowTestFilmPlace({ definition, invocations, structure, selectedInvocationId }),
        [definition, invocations, selectedInvocationId, structure]);
    const invocationId = place?.invocationId ?? null;
    const [held, setHeld] = React.useState<Readonly<{ invocationId: string; lifetime: ServerAccountScopeLifetime; film: WorkflowTestFilm | undefined }> | null>(null);
    const film = held !== null && held.invocationId === invocationId && held.lifetime === lifetime ? held.film : undefined;
    const settled = film !== undefined && film.status !== 'saving';
    const { revision } = input;
    React.useEffect(() => {
        if (!enabled || settled || runId === null || invocationId === null || !lifetime?.isCurrent()) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        actions.getInvocation({ runId, invocationId }, controller.signal).then((answer) => {
            if (!controller.signal.aborted) setHeld({ invocationId, lifetime, film: answer.film });
        // The step's own read says when the Home can't be reached; the next change of the Run asks again.
        }, () => undefined);
        return () => { controller.abort(); retirement.dispose(); };
    }, [actions, enabled, invocationId, lifetime, revision, runId, settled]);

    const playback = React.useMemo(() => createTryItPlayback(), [invocationId]);
    const kept = film?.status === 'kept' ? film : null;
    const steps = React.useMemo(() => kept === null || place === null ? NO_STEPS
        : readWorkflowTestFilmSteps({ film: kept, place, invocations, progressById }), [invocations, kept, place, progressById]);
    const momentMs = React.useMemo(() => selectedInvocationId === null ? null : readWorkflowTestFilmMoment(steps, invocations, selectedInvocationId),
        [invocations, selectedInvocationId, steps]);
    // An open step takes the film to its moment. One the film can't be matched to leaves it where it stands.
    React.useEffect(() => { if (momentMs !== null) playback.open(momentMs, { play: false }); }, [momentMs, playback, selectedInvocationId]);
    const parts = React.useMemo(() => kept === null ? NO_PARTS : readWorkflowTestFilmParts(kept, steps, invocations), [invocations, kept, steps]);
    return React.useMemo(() => film === undefined ? null : { film, playback, parts }, [film, parts, playback]);
}
