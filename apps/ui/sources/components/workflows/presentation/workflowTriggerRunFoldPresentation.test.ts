import { describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key) });
});

import { describeReviewAndConvergeRound, describeWorkflowTriggerRunFold } from './workflowTriggerRunFoldPresentation';

const turnEnd = { kind: 'trigger', triggerId: 't', triggerRevision: 1, triggerKind: 'sessionLifecycle', occurrenceKey: 'o', occurredAt: 1,
    evidence: { event: 'parentTurnCompleted', sourceSessionId: 's', sourceTurnId: 'turn', policy: { kind: 'everyMatch' } } } as const as unknown as
    // Protocol brands its ids; the fixture spells the same wire shape the run summary carries.
    Parameters<typeof describeWorkflowTriggerRunFold>[0]['trigger'];
const settled = (result: unknown, extra: Partial<Parameters<typeof describeWorkflowTriggerRunFold>[0]> = {}) => describeWorkflowTriggerRunFold({
    catalogRef: 'builtin:keep-going', workflowTitle: null, turnCount: 3, run: { state: 'succeeded', workflowCustodyState: 'settled' },
    result, inputs: { maxRounds: 4, strikes: 3 }, secondOpinionDisagreed: false, trigger: turnEnd, ...extra,
});

describe('trigger-run fold presentation (07 S15)', () => {
    it('maps each Keep going stop arm to its neutral outcome', () => {
        expect(settled({ kind: 'stop_condition', arm: 0 })).toMatchObject({ verb: 'workflows.triggerRunFold.keptGoing',
            details: ['workflows.triggerRunFold.turns:{"count":3}', 'workflows.triggerRunFold.goalReached'], icon: 'target',
            meta: 'workflows.triggerRunFold.meta:{"workflow":"workflows.builtins.keepGoing.title","trigger":"workflows.triggers.kind.turnEnds"}' });
        expect(settled({ kind: 'stop_condition', arm: 1 }).details[1]).toBe('workflows.triggerRunFold.outOfBudget');
        expect(settled({ kind: 'stop_condition', arm: 2 }, { inputs: { strikes: 2 } }).details[1])
            .toBe('workflows.triggerRunFold.noProgress:{"count":2}');
        // A round limit is said in rounds alone; a turn count beside it read as a second, disagreeing count (M8).
        expect(settled({ kind: 'exhausted', rounds: 2 }).details).toEqual(['workflows.triggerRunFold.stoppedAfterRounds:{"count":2}']);
        expect(settled({ kind: 'stop_condition', arm: 0 }, { secondOpinionDisagreed: true }).details[1])
            .toBe('workflows.triggerRunFold.secondOpinionDisagreed');
    });

    it('maps Review & converge outcomes and leaves the turn count out of its line', () => {
        const review = (result: unknown, inputs: Record<string, unknown> = { apply: 'fix' }) => settled(result,
            { catalogRef: 'builtin:review-and-converge', turnCount: 2, inputs });
        expect(review({ kind: 'stop_condition', arm: 0 })).toMatchObject({ verb: 'workflows.triggerRunFold.reviewed',
            details: ['workflows.triggerRunFold.convergedInRounds:{"count":3}'], icon: 'shield-check' });
        expect(review({ kind: 'stop_condition', arm: 1 }, { apply: 'report' }).details).toEqual(['workflows.triggerRunFold.findingsReported']);
        expect(review({ kind: 'exhausted', rounds: 3 }).details).toEqual(['workflows.triggerRunFold.reviewDidNotConverge:{"count":3}']);
    });

    it.each([
        { result: { kind: 'decision', value: 'nothing_confirmed' }, turnCount: 2, says: 'reviewImprove.nothingConfirmed' },
        { result: { kind: 'decision', value: 'confirmed_findings_fixed' }, turnCount: 0, says: 'reviewImprove.fixedConfirmed' },
        { result: { kind: 'decision', value: 'unchanged_work' }, turnCount: 1, says: 'reviewImprove.changedNothing' },
        { result: { kind: 'exhausted', rounds: 3 }, turnCount: 2, says: 'workflows.triggerRunFold.stoppedAfterRounds:{"count":3}' },
    ])('says why a Review that fixes and reviews again ended: $says', ({ result, turnCount, says }) => {
        expect(settled(result, { catalogRef: null, workflowTitle: 'Review: sync', turnCount }).details.at(-1)).toBe(says);
        if (result.kind === 'decision') expect(settled(result, { catalogRef: 'builtin:review-and-converge', turnCount }))
            .toMatchObject({ verb: 'workflows.triggerRunFold.reviewed', details: [says] });
    });

    it('says "Reviewed" only for a recorded outcome; a failed or running review reads as its name and state (M1)', () => {
        const review = (state: 'failed' | 'running') => settled(undefined, { catalogRef: 'builtin:review-and-converge', turnCount: 0,
            run: { state, workflowCustodyState: state === 'failed' ? 'settled' : null } });
        const failed = review('failed');
        expect(failed).toMatchObject({ verb: 'workflows.builtins.reviewAndConverge.title', details: ['workflows.runState.failed'],
            meta: 'workflows.triggers.kind.turnEnds', icon: 'shield-check' });
        // The failure is said by the one run-state presenter, which the header draws as the failed mark.
        expect(failed.runState).toMatchObject({ state: 'failed', variant: 'danger' });
        expect(review('running')).toMatchObject({ verb: 'workflows.builtins.reviewAndConverge.title', details: ['workflows.runState.running'] });
        // Keep going says it kept going only once it wrote a turn or recorded an outcome.
        expect(settled(undefined, { turnCount: 0, run: { state: 'failed', workflowCustodyState: 'settled' } }).verb)
            .toBe('workflows.builtins.keepGoing.title');
        expect(settled(undefined, { run: { state: 'failed', workflowCustodyState: 'settled' } }).verb).toBe('workflows.triggerRunFold.keptGoing');
    });

    it('says that a finished Run had failed steps, as its Run page does, unless it recorded its own end', () => {
        const run = { state: 'succeeded', workflowCustodyState: 'settled', hasFailedSteps: true } as const;
        const custom = settled(undefined, { catalogRef: null, workflowTitle: 'Nightly triage', turnCount: 0, run });
        expect(custom.details).toEqual(['workflows.runState.completed_with_failures']);
        expect(custom.runState?.label).toBe('workflows.runState.completed_with_failures');
        // A Goal that changed meanwhile is recorded as a failed step; the fold still says what that means, and stays neutral.
        const goal = settled({ kind: 'stop_condition', arm: 0 }, { completionRefused: true, run });
        expect(goal.details[1]).toBe('goalControl.standing.stillOpen');
        expect(goal.runState?.label).toBe('workflows.runState.succeeded');
    });

    it('names any other workflow by its own title and reads live or unread runs from the run state word', () => {
        const custom = settled(undefined, { catalogRef: null, workflowTitle: 'Nightly triage', run: { state: 'running', workflowCustodyState: null } });
        expect(custom).toMatchObject({ verb: 'Nightly triage', icon: null });
        expect(custom.details).toEqual(['workflows.triggerRunFold.turns:{"count":3}', 'workflows.runState.running']);
        // No turns yet is no fact: a just-started fold says only its state, in the same anatomy (M8).
        expect(settled(undefined, { turnCount: 0, run: { state: 'running', workflowCustodyState: null } }).details).toEqual(['workflows.runState.running']);
        expect(settled(undefined, { catalogRef: null, workflowTitle: 'Nightly triage', turnCount: 0,
            run: { state: 'running', workflowCustodyState: null } }).details).toEqual(['workflows.runState.running']);
        // A settled Keep going whose result is not read yet never guesses an arm.
        expect(settled(undefined).details[1]).not.toMatch(/goalReached|outOfBudget|noProgress|stoppedAfter/);
        expect(settled({ kind: 'stop_condition', arm: 0 }, { run: { state: 'failed', workflowCustodyState: 'settled' } }).details[1])
            .not.toBe('workflows.triggerRunFold.goalReached');
    });

    it('states a running review round against its own limit, and Verify only as one round (cards-T3)', () => {
        expect(describeReviewAndConvergeRound({ maxRounds: 4 }, 2)).toBe('workflows.transcriptCard.reviewRound:{"round":2,"max":4}');
        expect(describeReviewAndConvergeRound(null, 1)).toBe('workflows.transcriptCard.reviewRound:{"round":1,"max":3}');
        expect(describeReviewAndConvergeRound({ apply: 'report', maxRounds: 4 }, 1)).toBe('workflows.transcriptCard.reviewRound:{"round":1,"max":1}');
        expect(describeReviewAndConvergeRound({ maxRounds: 3 }, 0)).toBeNull();
    });
});
