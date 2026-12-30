import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import type { SessionWorkStateItem } from '@/sync/domains/session/workState/sessionWorkStateTypes';

import { SessionGoalControlContent } from './SessionGoalControlContent';
import { buildSessionGoalConditionViews } from './sessionGoalConditionViews';
import { KEEP_GOING_DEFAULT_INPUTS } from './sessionGoalContinuation';
import type { SessionGoalStanding } from './useSessionGoalStanding';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key: string) => key,
    translateLoose: (key: string) => key,
}));

afterEach(() => { standardCleanup(); });

const GOAL: SessionWorkStateItem = {
    id: 'goal', kind: 'goal', origin: 'happier', status: 'active', title: 'Every checkout test passes', updatedAt: 1,
    goalCapabilities: { canEdit: true, canStop: true, canClear: true },
};

async function renderGoal(input: Readonly<{ goal?: Partial<SessionWorkStateItem>; standing: SessionGoalStanding; native?: boolean }>) {
    const spies = { onStart: vi.fn(), onResume: vi.fn(), onSave: vi.fn(), onOpenRun: vi.fn() };
    const noop = () => {};
    const goal = { ...GOAL, ...input.goal };
    const screen = await renderScreen(
        <SessionGoalControlContent
            goal={goal}
            conditions={goal.conditions ? { ...buildSessionGoalConditionViews(goal, noop), drafts: [], onDraftsChange: noop, onReset: noop, ready: true } : undefined}
            draftObjective={GOAL.title} onDraftObjectiveChange={noop}
            budgetEnabled={false} draftBudget="" budgetChanged={false}
            onBudgetEnabledChange={noop} onDraftBudgetChange={noop} onResetBudget={noop}
            onSave={spies.onSave} onPause={noop} onResume={spies.onResume} onComplete={noop} onClear={noop}
            standing={{ standing: input.standing, othersHere: false, starting: false, error: null, onStart: spies.onStart, onOpenRun: spies.onOpenRun }}
            continuation={{ nativeGoalOwner: input.native === true, agentLabel: 'Claude', keepGoing: {
                phase: 'loaded', attachment: null, inputs: KEEP_GOING_DEFAULT_INPUTS, on: false, busy: false, error: null, setOn: noop, setInputs: noop,
            } }}
        />,
    );
    return { screen, ...spies };
}

describe('where a saved goal stands', () => {
    it.each([
        ['not started', { kind: 'notStarted' }],
        ['stopped short', { kind: 'stopped', reason: { code: 'rounds', rounds: 4, runId: 'run-1' } }],
    ] as const)('goes on from %s with the saved goal, without saving it again', async (_name, standing) => {
        const { screen, onStart, onSave } = await renderGoal({ standing });
        await pressTestInstanceAsync(screen.findByTestId('session-goal-standing-start'));
        expect(onStart).toHaveBeenCalledTimes(1);
        expect(onSave).not.toHaveBeenCalled();
    });

    it('says that a condition is checked again only when nothing else is missing', async () => {
        const words = { name: 'Copy', kind: 'qualitative' as const, words: 'Reads well' };
        const condition = { ...words, id: 'copy', mustStay: false, proof: 'self' as const };
        const answer = { conditionId: 'copy', revision: 'before', verdict: 'met' as const, condition: words,
            invocation: { runId: 'run-1', invocationRecordId: 'check', invocationAttempt: '1' } };
        const read = async (conditions: SessionWorkStateItem['conditions']) => {
            const { screen } = await renderGoal({ goal: { revision: 'now', conditions, conditionAnswers: [answer] },
                standing: { kind: 'stopped', reason: { code: 'goalChanged' } } });
            return [JSON.stringify(screen.findByTestId('session-goal-standing-open')?.props.children), screen.findByTestId('session-goal-standing-missing') !== null];
        };
        expect(await read([condition])).toEqual([expect.stringContaining('goalControl.standing.checkedAgain'), false]);
        expect(await read([condition, { ...condition, id: 'other' }])).toEqual([expect.not.stringContaining('goalControl.standing.checkedAgain'), true]);
    });

    it('opens the run that says why it stopped', async () => {
        const { screen, onOpenRun } = await renderGoal({ standing: { kind: 'stopped', reason: { code: 'secondOpinion', runId: 'run-1' } } });
        await pressTestInstanceAsync(screen.findByTestId('session-goal-standing-open-run'));
        expect(onOpenRun).toHaveBeenCalledWith('run-1');
    });

    it('says that the goal could not be checked, why, and what the person can do', async () => {
        const { screen, onStart } = await renderGoal({ standing: { kind: 'stopped', reason: { code: 'notChecked', cause: 'role_policy_unenforceable', runId: 'run-1' } } });
        expect(screen.findByTestId('session-goal-standing-reason')?.props.children).toBe('goalControl.standing.notChecked');
        expect(screen.findByTestId('session-goal-standing-cause')?.props.children).toBe('errors.rolePolicyUnenforceable');
        expect(screen.findByTestId('session-goal-standing-next')?.props.children).toBe('goalControl.standing.notCheckedNext');
        await pressTestInstanceAsync(screen.findByTestId('session-goal-standing-start'));
        expect(onStart).toHaveBeenCalledTimes(1);
    });

    it('offers the budget instead of another start once the budget is spent', async () => {
        const { screen } = await renderGoal({ goal: { tokenBudget: 10, tokensUsed: 10 }, standing: { kind: 'stopped', reason: { code: 'budget' } } });
        expect(screen.findByTestId('session-goal-standing-start')).toBeNull();
        await pressTestInstanceAsync(screen.findByTestId('session-goal-standing-budget'));
        expect(screen.findByTestId('session-goal-objective-input')).not.toBeNull();
    });

    it.each([
        ['refused it', undefined, 'goalControl.standing.notTaken', 'session.workState.notChangedUnavailableMessage'],
        ['has it, and only the record failed', { phase: 'host_publication_rejected' }, 'session.workState.notRecordedTitle', 'session.workState.notRecordedMessage'],
    ] as const)('says that the agent %s', async (_name, failure, title, message) => {
        const cause = failure ? 'session_goal_control_failed' : 'claude_goal_live_session_unavailable';
        const { screen } = await renderGoal({ goal: { status: 'blocked' }, standing: { kind: 'stopped', reason: { code: 'notTaken', cause, ...(failure ? { failure } : {}) } } });
        expect(screen.findByTestId('session-goal-standing-reason')?.props.children).toBe(title);
        expect(screen.findByTestId('session-goal-standing-refusal')?.props.children).toBe(message);
    });

    it('resumes a paused goal instead of starting it', async () => {
        const { screen, onResume, onStart } = await renderGoal({ goal: { status: 'paused' }, standing: { kind: 'stopped', reason: { code: 'interrupted' } } });
        await pressTestInstanceAsync(screen.findByTestId('session-goal-standing-resume'));
        expect(onResume).toHaveBeenCalledTimes(1);
        expect(onStart).not.toHaveBeenCalled();
    });

    it.each([
        ['is being worked on', {}, { kind: 'working' }, false],
        ['is reached', { status: 'complete' }, { kind: 'reached' }, false],
        ['is paused in the agent’s own mode, whose switch shows it', { status: 'paused' }, { kind: 'unknown' }, true],
    ] as const)('adds nothing while the goal %s', async (_name, goal, standing, native) => {
        const { screen } = await renderGoal({ goal, standing, native });
        expect(screen.findByTestId('session-goal-standing')).toBeNull();
    });
});
