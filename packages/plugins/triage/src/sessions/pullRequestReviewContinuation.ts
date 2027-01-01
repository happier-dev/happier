import { REVIEW_START_ACTION_ID } from '../actions/actionIdsReview.js';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { JsonValue, PluginCancellationOptions } from '@happier-dev/plugin-sdk';
import type { ReviewStartInput } from '@happier-dev/plugin-sdk/reviews';
import type { SelectActionInputRequest, SelectActionInputResult } from '@happier-dev/plugin-sdk/ui';
import {
    TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1,
    TriageStartPullRequestReviewResultV1Schema,
    type TriagePullRequestReviewChoiceV1,
    type TriageStartPullRequestReviewResultV1,
} from '../actions/entrySessionProtocol.js';
import type { TriageFixIssueRefV1 } from '../composer/entryDetailLaunchInput.js';
import type { TriagePendingPullRequestReviewV1 } from './entrySessionStartController.js';
import { projectTriageNewSessionFailureV1, type TriageNewSessionFailureV1 } from '../ui/header/newSessionSeedCommand.js';
import { resolveTriageConfiguredActionForExecutionV1 } from './actionResolution.js';

export type TriagePullRequestReviewContinuationHostV1 = Readonly<{
    executeAction(action: string, input: JsonValue, options?: PluginCancellationOptions): Promise<unknown>;
    selectActionInput(request: SelectActionInputRequest, options?: PluginCancellationOptions): Promise<SelectActionInputResult>;
}>;
export type TriagePullRequestReviewContinuationOutcomeV1 =
    | Readonly<{ kind: 'cancelled' }>
    | Readonly<{ kind: 'unavailable' | 'unknown'; failure?: TriageNewSessionFailureV1 }>
    | Readonly<{ kind: 'settled'; result: TriageStartPullRequestReviewResultV1 }>;

export type TriagePreparedPullRequestReviewContinuationV1 = Readonly<{ draft?: ReviewStartInput }> & (
    | Readonly<{ kind: 'cancelled' }>
    | Readonly<{ kind: 'unavailable'; failure?: TriageNewSessionFailureV1 }>
    | Readonly<{ kind: 'ready'; input: JsonValue }>);

/** Selection and current catalog resolution prepare one exact Review operand without starting it. */
export async function prepareTriagePullRequestReviewContinuationV1(
    host: TriagePullRequestReviewContinuationHostV1,
    pending: TriagePendingPullRequestReviewV1,
    choice: TriagePullRequestReviewChoiceV1 | undefined,
    options?: PluginCancellationOptions & Readonly<{ isCurrent?: () => boolean; draft?: ReviewStartInput; fixIssue?: TriageFixIssueRefV1 }>,
): Promise<TriagePreparedPullRequestReviewContinuationV1> {
    const current = () => options?.signal?.aborted !== true && options?.isCurrent?.() !== false;
    const cancellation = options?.signal === undefined ? undefined : { signal: options.signal };
    if (!current()) return { kind: 'cancelled' };
    let draft: ReviewStartInput | undefined;
    try {
        let operand: Readonly<Record<string, unknown>>;
        if (choice === undefined) {
            const selected = await host.selectActionInput({
                hostAction: { action: REVIEW_START_ACTION_ID, projection: 'composition' },
                sessionId: pending.sessionId, serverId: pending.review.workspace.serverId,
                capturedSubjectLabel: pending.review.lastKnownLocator.displayPath?.trim() || pending.review.entryRef.entryId,
                // Review inputs are objects; the canonical transport projection preserves that root kind.
                draft: projectNativeJsonValueForTransport(options?.draft ?? { instructions: pending.instructions,
                    // The Session was just made for this review, with the Agent, model and folder the person chose.
                    reviewers: [{ kind: 'session', session: { serverId: pending.review.workspace.serverId, sessionId: pending.sessionId } }] }) as Readonly<Record<string, JsonValue>>,
            }, cancellation);
            if (!current() || selected.kind === 'cancelled') return { kind: 'cancelled' };
            if (selected.kind !== 'reviewComposition') return { kind: 'unavailable' };
            draft = selected.input;
            operand = { reviewInput: selected.input,
                ...(pending.comparisonSource === undefined ? {} : { comparisonSource: pending.comparisonSource }) };
        } else {
            operand = {
                ...choice,
                ...(choice.comparisonSource === undefined && pending.comparisonSource !== undefined
                    ? { comparisonSource: pending.comparisonSource } : {}),
            };
        }
        if (!current()) return { kind: 'cancelled' };
        // Selection can remain open while the configured row changes elsewhere.
        const resolved = await resolveTriageConfiguredActionForExecutionV1(host, pending.actionId, 'pullRequest', cancellation);
        if (!current()) return { kind: 'cancelled' };
        if (resolved.status !== 'resolved' || resolved.action.target.kind !== 'reviewStart'
            || resolved.action.workspaceMode !== 'pull_request') {
            return { kind: 'unavailable', ...(draft === undefined ? {} : { draft }) };
        }
        return { kind: 'ready', ...(draft === undefined ? {} : { draft }), input: projectNativeJsonValueForTransport({
                v: 1, sessionId: pending.sessionId, review: pending.review,
                ...operand,
                ...(options?.fixIssue === undefined ? {} : { fixIssue: options.fixIssue }),
                ...(pending.owningTask !== undefined && operand.reviewInput && typeof operand.reviewInput === 'object'
                    && !Array.isArray(operand.reviewInput)
                    ? { reviewInput: { ...operand.reviewInput, owningTask: pending.owningTask } } : {}),
            }) };
    } catch (error) {
        if (!current()) return { kind: 'cancelled' };
        const failure = projectTriageNewSessionFailureV1(error);
        return { kind: 'unavailable', ...(draft === undefined ? {} : { draft }), ...(failure === undefined ? {} : { failure }) };
    }
}

export function settleTriagePullRequestReviewContinuationV1(raw: unknown): TriagePullRequestReviewContinuationOutcomeV1 {
    const parsed = TriageStartPullRequestReviewResultV1Schema.safeParse(raw);
    return parsed.success ? { kind: 'settled', result: parsed.data } : { kind: 'unavailable' };
}

/** Raw callers retain automation authority; the UI consumes preparation through its host control. */
export async function continueTriagePullRequestReviewV1(
    host: TriagePullRequestReviewContinuationHostV1,
    pending: TriagePendingPullRequestReviewV1,
    choice: TriagePullRequestReviewChoiceV1,
    options?: PluginCancellationOptions & Readonly<{ isCurrent?: () => boolean; fixIssue?: TriageFixIssueRefV1 }>,
): Promise<TriagePullRequestReviewContinuationOutcomeV1> {
    const prepared = await prepareTriagePullRequestReviewContinuationV1(host, pending, choice, options);
    if (prepared.kind !== 'ready') return prepared;
    try {
        return settleTriagePullRequestReviewContinuationV1(await host.executeAction(
            TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1, prepared.input,
            options?.signal === undefined ? undefined : { signal: options.signal },
        ));
    } catch (error) {
        const failure = projectTriageNewSessionFailureV1(error);
        return { kind: 'unknown', ...(failure === undefined ? {} : { failure }) };
    }
}
