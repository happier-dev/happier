import { isJsonObject, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { buildSessionWorkSuggestionTargetV1, type WorkSuggestionSourceSelectionV1 } from '@happier-dev/protocol/workflows/builtins/sessionWorkSuggestion';

import type { WorkflowRunNowRequest } from '@/components/workflows/run/useWorkflowRunNowController';
import type { WayToHelpRead } from './wayToHelp';

export type WaysSource = WorkSuggestionSourceSelectionV1;
export const buildWaysToHelpTarget = buildSessionWorkSuggestionTargetV1;

/** What a chosen source is called, from the read its owner prepared; nothing where it has no name. */
export function readWaysSourceLabel(sourceRead: JsonValue): string | undefined {
    const instance = isJsonObject(sourceRead) ? sourceRead.instance : undefined;
    const locator = isJsonObject(instance) ? instance.locator : undefined;
    return isJsonObject(locator) && typeof locator.displayLabel === 'string' ? locator.displayLabel : undefined;
}

export function buildWaysToHelpRunRequest(
    input: Parameters<typeof buildWaysToHelpTarget>[0], originSessionId: string, again: boolean,
): WorkflowRunNowRequest {
    const { definition, inputs } = buildWaysToHelpTarget(input);
    return { source: { kind: 'inline', definition }, inputs, originSessionId, refusal: 'inline',
        observationComparison: again ? 'bypass' : 'compare' };
}

type Coverage = Readonly<{ kind: WayToHelpRead['coverage']; reason?: string }>;
type Suggestion = Readonly<{ sessionId: string; itemId: string; artifactId: string }>;
type Reads = Readonly<{
    sources: ReadonlyArray<Coverage & { sourceInstanceId: string }>;
    sessions: ReadonlyArray<Coverage & { sessionId: string }>;
}>;

export type WaysToHelpOutcome =
    | (Reads & Readonly<{ kind: 'found'; suggestions: readonly [Suggestion, ...Suggestion[]] }>)
    | (Reads & Readonly<{ kind: 'nothing'; why: 'unchanged' | 'no_work' }>)
    | Readonly<{ kind: 'failed'; resumable: boolean }>;

function readCoverage(value: JsonValue): Coverage | undefined {
    if (!isJsonObject(value) || (value.kind !== 'complete' && value.kind !== 'partial' && value.kind !== 'refused')) return undefined;
    return { kind: value.kind, ...(typeof value.reason === 'string' ? { reason: value.reason } : {}) };
}

/** The Run holds each selected place's outcome separately, including places it could not read. */
export function readWaysToHelpOutcome({ run, result }: Pick<WorkflowRunGetResultV1, 'run' | 'result'>): WaysToHelpOutcome {
    if (run.state !== 'succeeded' && run.state !== 'skipped') return { kind: 'failed', resumable: run.state === 'interrupted' };
    const value = isJsonObject(result) ? result : null;
    const sources = (Array.isArray(value?.sourceCoverage) ? value.sourceCoverage : []).flatMap(entry => {
        const coverage = readCoverage(entry);
        return coverage && isJsonObject(entry) && typeof entry.sourceInstanceId === 'string'
            ? [{ ...coverage, sourceInstanceId: entry.sourceInstanceId }] : [];
    });
    const sessions = (Array.isArray(value?.sessionCoverage) ? value.sessionCoverage : []).flatMap(entry => {
        const coverage = readCoverage(entry);
        return coverage && isJsonObject(entry) && typeof entry.sessionId === 'string'
            ? [{ ...coverage, sessionId: entry.sessionId }] : [];
    });
    const [first, ...others] = (Array.isArray(value?.workSuggestions) ? value.workSuggestions : []).flatMap(entry =>
        isJsonObject(entry) && typeof entry.sessionId === 'string' && typeof entry.itemId === 'string' && typeof entry.artifactId === 'string'
            ? [{ sessionId: entry.sessionId, itemId: entry.itemId, artifactId: entry.artifactId }] : []);
    if (first) return { kind: 'found', suggestions: [first, ...others], sources, sessions };
    return { kind: 'nothing', why: run.state === 'skipped' && run.skippedReason === 'unchanged' ? 'unchanged' : 'no_work', sources, sessions };
}
