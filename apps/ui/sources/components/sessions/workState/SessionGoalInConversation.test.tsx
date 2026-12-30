import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { restoreServerAccountForTest, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { Session } from '@/sync/domains/state/storageTypes';

const boundary = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// The RPC transport is the system boundary; the Action, the Goal reader and storage stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc', () => ({ sessionRpcWithServerScope: boundary.session }));

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { ChatListFooterWithKeyboardInset, ListHeader } = await import('@/components/sessions/transcript/ChatListFrameSlots');
const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
const { registerSessionComposerPresentationTarget } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
const { SESSION_GOAL_CHIP_KEY } = await import('./sessionGoalChipKey');
const { SessionGoalCard } = await import('./SessionGoalInConversation');
const { PlanCard } = await import('@/components/sessions/plans/PlanCard');

const TESTS = { id: 'tests', name: 'All tests pass', kind: 'qualitative', words: 'All tests pass', mustStay: false, proof: 'self' } as const;
const PHONE = { id: 'phone', name: 'It works on an old iPhone', kind: 'qualitative', words: 'It works on an old iPhone', mustStay: false, proof: 'person' } as const;

function workState(goal: Record<string, unknown> = {}) {
    return { v: 1, backendId: 'codex', updatedAt: 60, items: [{
        id: 'goal-1', kind: 'goal', origin: 'happier', title: 'Every test passes', status: 'active', createdAt: 50, updatedAt: 60,
        revision: 'r1', conditions: [TESTS, PHONE], ...goal,
    }] };
}

let account: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
beforeEach(async () => {
    boundary.session.mockReset().mockResolvedValue({ ok: true });
    account = await restoreServerAccountForTest({ serverUrl: 'https://goal-card.test', accountId: 'account-a' });
});
afterEach(async () => { await standardCleanup(); await account.dispose(); });

function session(goal?: Record<string, unknown>, patch: Partial<Session> = {}): Session {
    const base = createSessionFixture({ id: 'goal-session', serverId: account.home.id, active: true });
    return { ...base, agentState: { capabilities: { sessionGoalSetSupported: true, sessionGoalClearSupported: true } },
        metadata: { ...base.metadata!, sessionWorkStateV1: workState(goal) } as Session['metadata'], ...patch };
}

function apply(value: Session) { storage.getState().applySessions([value]); }

async function renderEnds(value: Session) {
    apply(value);
    const address = { sessionId: value.id, serverId: value.serverId ?? null };
    return renderScreen(<AppSessionTranscriptSourceProvider {...address}>
        <ListHeader startOf={address} />
        <ChatListFooterWithKeyboardInset {...address} />
    </AppSessionTranscriptSourceProvider>);
}

/** The message field of somebody who may change this Goal. */
function offerGoalControl(value: Session): () => void {
    return registerSessionComposerPresentationTarget({ serverId: value.serverId!, sessionId: value.id },
        { hasActionChip: (key: string) => key === SESSION_GOAL_CHIP_KEY } as unknown as Parameters<typeof registerSessionComposerPresentationTarget>[1]);
}

describe('a Goal in its conversation', () => {
    it('opens the conversation with the goal as it reads now, and goes when it is cleared', async () => {
        const screen = await renderEnds(session());
        expect(screen.findByTestId('transcript-session-goal')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Every test passes');

        await act(async () => apply(session({ title: 'Every test passes on Safari too', updatedAt: 70 })));
        expect(screen.getTextContent()).toContain('Every test passes on Safari too');

        await act(async () => apply({ ...session(), metadata: createSessionFixture({}).metadata }));
        expect(screen.findByTestId('transcript-session-goal')).toBeNull();
        expect(screen.findByTestId('transcript-session-goal-card')).toBeNull();
    });

    it('has no card for a goal without conditions', async () => {
        const screen = await renderEnds(session({ conditions: undefined }));
        expect(screen.findByTestId('transcript-session-goal')).not.toBeNull();
        expect(screen.findByTestId('transcript-session-goal-card')).toBeNull();
    });

    it('lets whoever may change the goal answer in the card, and somebody else only read it', async () => {
        const value = session();
        const screen = await renderEnds(value);
        expect(screen.findByTestId('transcript-goal-condition-phone')).not.toBeNull();
        expect(screen.findByTestId('transcript-goal-condition-phone-looked')).toBeNull();

        let release = () => {};
        await act(async () => { release = offerGoalControl(value); });
        try {
            await screen.pressByTestIdAsync('transcript-goal-condition-phone-looked');
            await vi.waitFor(() => expect(boundary.session).toHaveBeenCalledTimes(1));
            expect(boundary.session.mock.calls[0]![0]).toMatchObject({
                sessionId: value.id, method: SESSION_RPC_METHODS.SESSION_GOAL_SET_CONDITIONS,
                payload: { conditionAnswer: { conditionId: 'phone', revision: 'r1', answer: 'yes' } },
            });
        } finally { await act(async () => release()); }
    });

    it('lets the person take back the yes that reached the goal, and nothing else', async () => {
        const snapshot = { kind: 'qualitative', name: PHONE.name, words: PHONE.words };
        const value = session({ status: 'complete', conditions: [PHONE], conditionAnswers: [
            { conditionId: 'phone', revision: 'r1', verdict: 'met', person: { accountId: 'account-a', answeredAt: 60, answer: 'yes' }, condition: snapshot },
        ] });
        const screen = await renderEnds(value);
        let release = () => {};
        await act(async () => { release = offerGoalControl(value); });
        try {
            expect(screen.findByTestId('transcript-goal-condition-phone-leave-out')).toBeNull();
            await screen.pressByTestIdAsync('transcript-goal-condition-phone-not-yet');
            await vi.waitFor(() => expect(boundary.session).toHaveBeenCalledTimes(1));
            expect(boundary.session.mock.calls[0]![0]).toMatchObject({
                payload: { conditionAnswer: { conditionId: 'phone', revision: 'r1', answer: 'no' } },
            });
        } finally { await act(async () => release()); }
    });

    it('changes the Goal inside the plan card, and keeps the fields when the save is refused', async () => {
        const cases = { ...TESTS, id: 'cases', name: 'Every service answers', words: 'All of them', caseIds: ['pay', 'mail'] };
        const value = session({ conditions: [TESTS, cases] });
        apply(value);
        const release = offerGoalControl(value);
        const onEdit = vi.fn();
        const screen = await renderScreen(<PlanCard
            model={{ lead: null, primary: 'start', startSaves: false, content: { text: '', steps: [{ id: 's1', title: 'Look at the tests' }], groups: [], watchOut: [], checks: [{ id: 'own', name: 'The plan’s own check' }] },
                options: [], state: { kind: 'waiting' }, onEdit }}
            goalSession={{ sessionId: value.id, serverId: value.serverId! }}
        />);
        try {
            expect(screen.getTextContent()).not.toContain('The plan’s own check');
            // Its name and its words are the same: they are said once.
            expect(screen.getTextContent().split(TESTS.name)).toHaveLength(2);
            await screen.pressByTestIdAsync('plan-goal-condition-tests-edit');
            const target = () => screen.findByTestId('session-goal-condition-edit-tests-target')!;
            expect(target().props.autoFocus).toBe(true);
            await act(async () => { target().props.onChangeText('On Safari too'); });
            await screen.pressByTestIdAsync('session-goal-condition-edit-cases-remove');
            expect(screen.findByTestId('plan-card-edit-done')!.props.disabled).toBe(true);
            await act(async () => { screen.findByTestId('session-goal-condition-reason')!.props.onChangeText('Mail was retired.'); });

            boundary.session.mockResolvedValueOnce({ ok: false, error: 'goal_revision_conflict', errorCode: 'goal_revision_conflict' });
            await screen.pressByTestIdAsync('plan-card-edit-done');
            await vi.waitFor(() => expect(boundary.session).toHaveBeenCalledTimes(1));
            expect(boundary.session.mock.calls[0]![0]).toMatchObject({
                method: SESSION_RPC_METHODS.SESSION_GOAL_SET_CONDITIONS,
                payload: { conditions: [{ ...TESTS, words: 'On Safari too' }], expectedRevision: 'r1', conditionChangeReason: 'Mail was retired.' },
            });
            // The refusal is said, the button is free again, and the words are still there.
            await vi.waitFor(() => expect(screen.findByTestId('plan-card-edit-done')!.props.disabled).not.toBe(true));
            expect(target().props.value).toBe('On Safari too');

            boundary.session.mockResolvedValueOnce({ ok: true, workState: workState({ revision: 'r2', conditions: [{ ...TESTS, words: 'On Safari too' }] }) });
            await screen.pressByTestIdAsync('plan-card-edit-done');
            await vi.waitFor(() => expect(screen.findByTestId('plan-card-edit-done')).toBeNull());
            // Only the Goal changed: the plan has no new version.
            expect(onEdit).not.toHaveBeenCalled();
        } finally { await act(async () => release()); }
    });

    it('leaves its lines to the plan that waits for an answer, until it is answered or something is known', async () => {
        const asks = { requests: { 'plan-1': { tool: 'ExitPlanMode', arguments: { plan: 'Look at the tests' }, createdAt: 60, turnId: 'turn-1' } } };
        const card = (screen: Awaited<ReturnType<typeof renderEnds>>) => screen.findByTestId('transcript-session-goal-card');
        const value = session();
        const waiting = (goal?: Record<string, unknown>) => session(goal, { agentState: { ...value.agentState, ...asks }, latestTurnId: 'turn-1', latestTurnStatus: 'in_progress' });
        const screen = await renderEnds(waiting());
        expect(card(screen)).toBeNull();
        expect(screen.findByTestId('transcript-session-goal')).not.toBeNull();

        await act(async () => apply(waiting({ conditionAnswers: [{ conditionId: 'phone', revision: 'r1', verdict: 'not_met',
            person: { accountId: 'account-a', answeredAt: 60, answer: 'no' }, condition: { kind: 'qualitative', name: PHONE.name, words: PHONE.words } }] })));
        expect(card(screen)).not.toBeNull();

        await act(async () => apply(waiting()));
        expect(card(screen)).toBeNull();
        await act(async () => apply(value));
        expect(card(screen)).not.toBeNull();
    });

    it('only says what will be looked at while the plan waits, and what was found once something was', async () => {
        const plan = (value: Session) => <PlanCard
            model={{ lead: null, primary: 'start', startSaves: false, content: { text: '', steps: [{ id: 's1', title: 'Look at the tests' }], groups: [], watchOut: [], checks: [] }, options: [], state: { kind: 'waiting' } }}
            goalSession={{ sessionId: value.id, serverId: value.serverId! }}
        />;
        const value = session();
        apply(value);
        const release = offerGoalControl(value);
        try {
            const screen = await renderScreen(plan(value));
            expect(screen.findByTestId('plan-goal-condition-phone')).not.toBeNull();
            expect(screen.findByTestId('plan-goal-condition-phone-state')).toBeNull();
            expect(screen.findByTestId('plan-goal-condition-phone-looked')).toBeNull();

            // A plan for work that is already underway doesn't hide what is known.
            const snapshot = { kind: 'qualitative', name: PHONE.name, words: PHONE.words };
            await act(async () => apply(session({ conditionAnswers: [
                { conditionId: 'phone', revision: 'r1', verdict: 'met', person: { accountId: 'account-a', answeredAt: 60, answer: 'yes' }, condition: snapshot },
            ] })));
            expect(screen.findByTestId('plan-goal-condition-phone-state')).not.toBeNull();
            expect(screen.findByTestId('plan-goal-condition-phone-not-yet')).not.toBeNull();
            expect(screen.findByTestId('plan-goal-condition-tests-state')).toBeNull();
        } finally { await act(async () => release()); }
    });

    it('stays still while the Session changes and its Goal does not', async () => {
        const value = session();
        apply(value);
        let commits = 0;
        await renderScreen(<React.Profiler id="card" onRender={() => { commits += 1; }}>
            <SessionGoalCard sessionId={value.id} serverId={value.serverId ?? null} />
        </React.Profiler>);
        const before = commits;
        await act(async () => apply({ ...value, updatedAt: value.updatedAt + 1, seq: value.seq + 1 }));
        await act(async () => apply({ ...value, updatedAt: value.updatedAt + 2, seq: value.seq + 2 }));
        expect(commits).toBe(before);
    });
});
