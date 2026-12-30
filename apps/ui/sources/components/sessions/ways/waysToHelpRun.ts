import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import type { QualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { createJoinedSessionWorkSuggestionWorkflowV1, createSessionWorkSuggestionWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/sessionWorkSuggestion';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import type { WorkflowRunNowRequest } from '@/components/workflows/run/useWorkflowRunNowController';
import type { WayToHelpRead } from './wayToHelp';

/** A connected place exactly as its owner names it: the read it allows, and what that read is given. */
export type WaysSource = Readonly<{ actionId: QualifiedPluginActionId; sourceRead: JsonValue }>;

/** The fixed reads of one look, for a Run now and for a schedule alike. */
export function buildWaysToHelpTarget(input: Readonly<{ sessionId: string; itemId: string; source: WaysSource | null }>) {
    const { sessionId, itemId, source } = input;
    return {
        definition: source ? createJoinedSessionWorkSuggestionWorkflowV1(source.actionId) : createSessionWorkSuggestionWorkflowV1(),
        inputs: { sessionId, itemId, ...(source ? { sourceRead: source.sourceRead } : {}) },
    };
}

export function buildWaysToHelpRunRequest(input: Parameters<typeof buildWaysToHelpTarget>[0], again: boolean): WorkflowRunNowRequest {
    const { definition, inputs } = buildWaysToHelpTarget(input);
    return { source: { kind: 'inline', definition }, inputs, originSessionId: input.sessionId, refusal: 'inline',
        observationComparison: again ? 'bypass' : 'compare' };
}

export type WaysToHelpOutcome =
    | Readonly<{ kind: 'found'; artifactId: string }>
    | Readonly<{ kind: 'nothing'; why: 'unchanged' | 'no_work'; read: WayToHelpRead['coverage'] | null }>
    | Readonly<{ kind: 'failed'; resumable: boolean }>;

/** What one look came to, as its Run recorded it. A look with a place it couldn't read isn't "nothing" by itself: it says so. */
export function readWaysToHelpOutcome({ run, result }: Pick<WorkflowRunGetResultV1, 'run' | 'result'>): WaysToHelpOutcome {
    const value = isJsonObject(result) ? result : null;
    const coverage = value && isJsonObject(value.sourceCoverage) ? value.sourceCoverage.kind : null;
    const read = coverage === 'complete' || coverage === 'partial' || coverage === 'refused' ? coverage : null;
    if (run.state === 'skipped') return { kind: 'nothing', why: run.skippedReason === 'unchanged' ? 'unchanged' : 'no_work', read };
    if (run.state !== 'succeeded') return { kind: 'failed', resumable: run.state === 'interrupted' };
    const card = value && isJsonObject(value.workSuggestion) ? value.workSuggestion.artifactId : null;
    return typeof card === 'string' ? { kind: 'found', artifactId: card } : { kind: 'nothing', why: 'no_work', read };
}
