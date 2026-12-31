import type { WorkflowTriggerFixedReadReviewV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { readWorkSuggestionSourceInstanceIdV1 } from '@happier-dev/protocol/workflows/builtins/sessionWorkSuggestion';

import { buildWaysToHelpTarget } from './waysToHelpRun';

export type WaysChoice = Parameters<typeof buildWaysToHelpTarget>[0];
type WaysTarget = ReturnType<typeof buildWaysToHelpTarget>;
/** What was looked at: everything the Home lets this look read, and each place it refuses, by its Session or source id. */
export type WaysReview = Readonly<{ target: WaysTarget; review: WorkflowTriggerFixedReadReviewV1; refused: ReadonlyMap<string, unknown> }>;

/** The Home answers for a whole look, so one refused place would close all of them: then each is asked for on its own, and the rest is reviewed without it. */
export async function reviewWaysChoice(choice: WaysChoice, ask: (target: WaysTarget) => Promise<WorkflowTriggerFixedReadReviewV1>): Promise<WaysReview> {
    const whole = buildWaysToHelpTarget(choice);
    try {
        return { target: whole, review: await ask(whole), refused: new Map() };
    } catch (error) {
        const [first, ...others] = choice.sessions;
        if (!first) throw error;
        const places = [
            ...others.map(session => ({ id: session.sessionId, only: { sessions: [first, session], sources: [] } })),
            ...choice.sources.map(source => ({ id: readWorkSuggestionSourceInstanceIdV1(source.sourceRead) ?? '', only: { sessions: [first], sources: [source] } })),
        ];
        const refused = new Map<string, unknown>(places.length === 1 ? [[places[0]!.id, error]] : (await Promise.all(places.map(async ({ id, only }): Promise<[string, unknown][]> => {
            try { await ask(buildWaysToHelpTarget(only)); return []; } catch (refusal) { return [[id, refusal]]; }
        }))).flat());
        if (!refused.size) throw error;
        const target = buildWaysToHelpTarget({ sessions: choice.sessions.filter(({ sessionId }) => !refused.has(sessionId)),
            sources: choice.sources.filter(({ sourceRead }) => !refused.has(readWorkSuggestionSourceInstanceIdV1(sourceRead) ?? '')) });
        return { target, review: await ask(target), refused };
    }
}
