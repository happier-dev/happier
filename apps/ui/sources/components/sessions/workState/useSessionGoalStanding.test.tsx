import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getBuiltinWorkflowCatalogV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import { WorkflowRunGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowInvocationDetailV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { AutomationOccurrenceKeyV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceKeyV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { deriveActionRequestPendingLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSessionActionFixture } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import type { SessionWorkStateItem } from '@/sync/domains/session/workState/sessionWorkStateTypes';
import type { Session } from '@/sync/domains/state/storageTypes';
import { sessionWorkflowRunListFilterId, workflowRunListWindowStoreKey } from '@/sync/store/domains/workflowRuns';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
await loadSyncSingletonForTests();
const { getStorage } = await import('@/sync/domains/state/storageStore');
const { useSessionGoalStanding } = await import('./useSessionGoalStanding');
const { publishOpenedWorkflowRunDetail } = await import('@/sync/engine/workflows/refreshWorkflowRun');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot }
    = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');

const goal: SessionWorkStateItem = {
    id: 'goal-1', kind: 'goal', origin: 'vendor', title: 'Prove the exit condition',
    status: 'active', createdAt: 50, updatedAt: 50,
};
/** A Goal of an older runner: only when it was read is known, never when it was set. */
const { createdAt: _createdAt, ...undatedGoal } = { ...goal, updatedAt: 90 };
const sessionId = 'session-1';
const scope = { serverId: 'goal-home', accountId: 'goal-owner' };
let previous = getStorage().getState();
let previousHome = getAppliedActiveServerSnapshot();
let previousAvailability = isAppliedActiveServerRuntimeAvailable();

beforeEach(() => {
    previous = getStorage().getState();
    previousHome = getAppliedActiveServerSnapshot();
    previousAvailability = isAppliedActiveServerRuntimeAvailable();
});

afterEach(async () => {
    await standardCleanup();
    getStorage().setState(previous, true);
    publishAppliedActiveServerSnapshot(previousHome, previousAvailability);
});

async function readStanding(session?: Partial<Session>, saved = goal, enabled = true) {
    if (session) getStorage().setState({ sessions: { [sessionId]: createSessionFixture({ id: sessionId, ...session }) } });
    return renderHook(() => useSessionGoalStanding({ sessionId, goal: saved, enabled }));
}

const definition = getBuiltinWorkflowCatalogV1().find(entry => entry.id === 'builtin:keep-going')!.definition;
const runId = 'retained-keep-going';
const finishedTurn = {
    latestTurnId: 'goal-turn', latestTurnStatus: 'completed', latestTurnStatusObservedAt: 60,
    sessionTurns: { v: 1, sessionId, latestTurnId: 'goal-turn', updatedAt: 60, turns: [{
        turnId: 'goal-turn', status: 'completed', startedAt: 55, updatedAt: 60, terminalAt: 60,
        workflowInvocation: { runId, invocationRecordId: 'retained-turn' },
    }] },
} as const satisfies Partial<Session>;

function activateGoalHome() {
    getStorage().getState().activateProfileScope(scope);
    publishAppliedActiveServerSnapshot({ ...scope, serverUrl: 'https://goal-home.test', generation: 1 });
}

function publishKeepGoing(result: unknown, outcome?: 'disagreed' | 'goal_revision_conflict' | 'currentness_conflict' | 'target_unavailable' | 'goal_conditions_open',
    state: 'succeeded' | 'failed' = 'succeeded') {
    activateGoalHome();
    const run = createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: scope.accountId,
        state, origin: { kind: 'direct', originSessionId: sessionId },
        ...(state === 'failed' ? { errorCode: 'workflow_step_failed' } : {}),
    });
    publishOpenedWorkflowRunDetail(WorkflowRunGetResultV1Schema.parse({
        run, definition, authoredDefinition: definition, callerAccess: { canEdit: true }, checkpoint: null,
        ...(result === undefined ? {} : { result, finalOutputInvocationId: `${runId}-turns` }),
        acceptedContext: {
            startedBy: 'user', source: { kind: 'catalog', ref: 'builtin:keep-going', version: 1 }, inputs: { secondOpinion: true, strikes: 5 },
            machineId: 'machine-1', executionTarget: { kind: 'session' }, materializedLeaves: [], frozenChildren: {},
            workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct', originSessionId: sessionId },
        },
    }), scope);
    if (outcome === undefined) return;
    const root = createWorkflowInvocationIndexFixture({ runId, id: 'root', lifecycle: 'completed' });
    const decision = createWorkflowInvocationIndexFixture({ runId, id: 'decision', parentRecordId: root.id, sequence: '1', lifecycle: 'completed' });
    const disagreed = outcome === 'disagreed';
    const invocationDetails = [WorkflowInvocationDetailV1Schema.parse({ index: decision, parentRevision: run.revision,
        progress: { kind: 'happier.workflow-progress.v1', logicalInvocationRecordId: decision.id,
            invocationPath: { blockId: 'second-opinion-disagreed', scope: [] }, attempt: '0',
            blockKind: 'if', container: { kind: 'if', selected: disagreed ? 'then' : 'otherwise', nextBlockOrdinal: '1' },
        },
    })];
    const invocations = [root, decision];
    if (!disagreed) {
        const complete = createWorkflowInvocationIndexFixture({ runId, id: 'complete', parentRecordId: decision.id, sequence: '2', lifecycle: 'failed' });
        invocations.push(complete);
        invocationDetails.push(WorkflowInvocationDetailV1Schema.parse({ index: complete, parentRevision: run.revision,
            progress: { kind: 'happier.workflow-progress.v1', logicalInvocationRecordId: complete.id,
                invocationPath: { blockId: 'complete-goal', scope: [] }, attempt: '0', blockKind: 'action', reason: { code: outcome },
            },
        }));
    }
    getStorage().getState().applyWorkflowRunInvocationPage({ scope, runId,
        invocations, invocationDetails, nextCursor: null, parentRevision: run.revision, mode: 'replace',
    });
}

describe('the open saved Goal standing', () => {
    it('says not started after the saved sentence when only an older turn ended', async () => {
        const hook = await readStanding({ latestTurnStatus: 'completed', latestTurnStatusObservedAt: 40 });
        expect(hook.getCurrent().standing).toEqual({ kind: 'notStarted' });
    });

    it.each(['failed', 'cancelled', 'completed'] as const)('says nothing of an undated Goal after a %s turn, which may be older', async (latestTurnStatus) => {
        activateGoalHome();
        const hook = await readStanding({ latestTurnStatus, latestTurnStatusObservedAt: 60 }, undatedGoal);
        expect(hook.getCurrent().standing).toEqual({ kind: 'unknown' });
    });

    it('says not started of an undated Goal when no turn has finished', async () => {
        const hook = await readStanding({ latestTurnStatus: null, latestTurnStatusObservedAt: null }, undatedGoal);
        expect(hook.getCurrent().standing).toEqual({ kind: 'notStarted' });
    });

    it('keeps a finished turn finished when usage or a budget change touches the Goal later', async () => {
        activateGoalHome();
        const hook = await readStanding({ latestTurnStatus: 'completed', latestTurnStatusObservedAt: 60 },
            { ...goal, createdAt: 50, updatedAt: 90 });
        expect(hook.getCurrent().standing).not.toEqual({ kind: 'notStarted' });
    });

    it('says others are here before a Goal is set, to the Session owner too', async () => {
        getStorage().setState({ sessions: { [sessionId]: createSessionFixture({ id: sessionId, hasOtherNamedCollaborator: true }) } });
        const hook = await renderHook(() => useSessionGoalStanding({ sessionId, goal: null, enabled: true }));
        expect(hook.getCurrent()).toMatchObject({ standing: { kind: 'unknown' }, othersHere: true });
    });

    it('shows a live turn working even while its first response is pending', async () => {
        const hook = await readStanding({ active: true, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: 60 });
        expect(hook.getCurrent().standing).toEqual({ kind: 'working' });
    });

    it.each([
        [{ status: 'pending' }, { kind: 'notStarted', waitsForStart: true }],
        [{ status: 'refused', errorCode: 'claude_goal_live_session_unavailable' },
            { kind: 'stopped', reason: { code: 'notTaken', cause: 'claude_goal_live_session_unavailable' } }],
        [{ status: 'refused', errorCode: 'session_goal_control_failed', goalControlFailure: { phase: 'host_publication_rejected' } },
            { kind: 'stopped', reason: { code: 'notTaken', cause: 'session_goal_control_failed', failure: { phase: 'host_publication_rejected' } } }],
    ] as const)('says where a Goal saved for a stopped Agent stands (%j)', async (goalApplication, standing) => {
        const hook = await readStanding({ latestTurnStatus: 'completed', latestTurnStatusObservedAt: 60 },
            { ...goal, status: goalApplication.status === 'pending' ? 'pending' : 'blocked', goalApplication });
        expect(hook.getCurrent().standing).toEqual(standing);
    });

    it.each([
        ['stays open', {}, { kind: 'stopped', reason: { code: 'agentFinished' } }],
        ['is worked on again', { active: true, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: 60 }, { kind: 'working' }],
    ] as const)('a Goal whose agent says it is done, with a condition open, %s', async (_name, session, standing) => {
        const hook = await readStanding(session, { ...goal, providerStatus: 'complete' });
        expect(hook.getCurrent().standing).toEqual(standing);
    });

    it('shows reached when the Goal owner records completion', async () => {
        const hook = await readStanding({}, { ...goal, status: 'complete' });
        expect(hook.getCurrent().standing).toEqual({ kind: 'reached' });
    });

    it.each([
        ['paused', 'interrupted', 'interrupted'],
        ['blocked', 'budgetLimited', 'budget'],
    ] as const)('shows a saved %s Goal with the owner’s %s cause', async (status, statusReason, code) => {
        const hook = await readStanding({}, { ...goal, status, statusReason });
        expect(hook.getCurrent().standing).toEqual({ kind: 'stopped', reason: { code } });
    });

    it('leaves unavailable facts unknown', async () => {
        const hook = await renderHook(() => useSessionGoalStanding({ sessionId: 'unloaded-session', goal, enabled: true }));
        expect(hook.getCurrent()).toMatchObject({ standing: { kind: 'unknown' }, othersHere: false });
    });

    it('says the agent finished when a turn ends with the Goal still open', async () => {
        activateGoalHome();
        const windowId = workflowRunListWindowStoreKey(sessionWorkflowRunListFilterId(sessionId, 'origin'), scope);
        getStorage().getState().applyWorkflowRunListPage({ scope, windowId,
            runs: [], nextCursor: null, mode: 'replace' });
        const hook = await readStanding({ latestTurnStatus: 'completed', latestTurnStatusObservedAt: 60 });
        expect(hook.getCurrent().standing).toEqual({ kind: 'stopped', reason: { code: 'agentFinished' } });
    });

    it('says the Goal could not be checked when the check was refused before it started', async () => {
        activateGoalHome();
        const automationId = 'keep-going-trigger';
        const windowId = workflowRunListWindowStoreKey(sessionWorkflowRunListFilterId(sessionId, 'origin'), scope);
        getStorage().getState().applyWorkflowRunListPage({ scope, windowId, runs: [], nextCursor: null, mode: 'replace' });
        // The Home never attaches a refused Run to the Session, so only its trigger leads to it.
        const refused = createWorkflowRunSummaryFixture({ id: 'refused-check', ownerAccountId: scope.accountId, state: 'failed',
            errorCode: 'role_policy_unenforceable', automationScopeSessionId: sessionId,
            origin: { kind: 'automation', automationId, cause: { kind: 'trigger', triggerId: AutomationTriggerIdSchema.parse('trigger-1'), triggerRevision: 0,
                triggerKind: 'sessionLifecycle', occurrenceKey: AutomationOccurrenceKeyV1Schema.parse('dWfJSk3BkxqFyxK1a3UzySsmnmAHS58Rcvz60Bsgtl0'), occurredAt: 60,
                evidence: { event: 'parentTurnCompleted', sourceSessionId: sessionId, sourceTurnId: 'goal-turn', policy: { kind: 'everyMatch' } } } },
            availability: { pause: false, cancel: false, inspectExecution: false,
                disabledReasons: [{ operation: 'inspect_execution', code: 'execution_not_admitted' }] },
        });
        getStorage().getState().applyWorkflowRunListPage({ scope, windowId: workflowRunListWindowStoreKey(`automation:${automationId}`, scope),
            runs: [refused], nextCursor: null, mode: 'replace' });
        const { workflowInvocation: _none, ...turn } = finishedTurn.sessionTurns.turns[0];
        getStorage().setState({ sessions: { [sessionId]: createSessionFixture({ id: sessionId, ...finishedTurn,
            sessionTurns: { ...finishedTurn.sessionTurns, turns: [turn] } }) } });
        const hook = await renderHook(() => useSessionGoalStanding({ sessionId, goal, enabled: true, keepGoingAutomationId: automationId }));
        expect(hook.getCurrent().standing).toEqual({ kind: 'stopped',
            reason: { code: 'notChecked', cause: 'role_policy_unenforceable', runId: refused.id } });
    });

    it('retains a failed turn as the cause of the stop', async () => {
        const hook = await readStanding({ latestTurnStatus: 'failed', latestTurnStatusObservedAt: 60 });
        expect(hook.getCurrent().standing).toEqual({ kind: 'stopped', reason: { code: 'failed', cause: 'failed' } });
    });

    it.each([
        [{ kind: 'exhausted', rounds: 4 }, { code: 'rounds', rounds: 4 }],
        [{ kind: 'stop_condition', arm: 1 }, { code: 'budget' }],
        [{ kind: 'stop_condition', arm: 2 }, { code: 'noProgress', checks: 5 }],
        [{ kind: 'stop_condition', arm: 3 }, { code: 'goalChanged' }],
    ] as const)('shows the signed-in Run’s recorded %j result', async (result, reason) => {
        publishKeepGoing(result);
        const hook = await readStanding(finishedTurn);
        expect(hook.getCurrent().standing).toEqual({ kind: 'stopped', reason: { ...reason, runId } });
    });

    it('keeps failure attached to the exact Run even without a loop result', async () => {
        publishKeepGoing(undefined, undefined, 'failed');
        const hook = await readStanding(finishedTurn);
        expect(hook.getCurrent().standing).toEqual({ kind: 'stopped', reason: { code: 'failed', cause: 'workflow_step_failed', runId } });
    });

    it.each([
        ['disagreed', 'secondOpinion', 'active'],
        ['goal_revision_conflict', 'goalChanged', 'complete'],
        ['currentness_conflict', 'goalChanged', 'complete'],
    ] as const)('reads the retained %s rather than inferring completion from the loop', async (outcome, code, status) => {
        publishKeepGoing({ kind: 'stop_condition', arm: 0 }, outcome);
        const hook = await readStanding(finishedTurn, { ...goal, status });
        expect(hook.getCurrent().standing).toEqual({ kind: 'stopped', reason: { code, runId } });
    });

    it('passes through an ordinary complete-goal failure', async () => {
        publishKeepGoing({ kind: 'stop_condition', arm: 0 }, 'target_unavailable');
        const hook = await readStanding(finishedTurn);
        expect(hook.getCurrent().standing).toEqual({ kind: 'stopped', reason: { code: 'failed', cause: 'target_unavailable', runId } });
    });

    it('says the agent finished, not that its run failed, when a condition kept the Goal open', async () => {
        publishKeepGoing({ kind: 'stop_condition', arm: 0 }, 'goal_conditions_open');
        const hook = await readStanding(finishedTurn);
        expect(hook.getCurrent().standing).toEqual({ kind: 'stopped', reason: { code: 'agentFinished', runId } });
    });

    it('rejoins a lost Start after reopening the saved Goal and admits a different saved Goal separately', async () => {
        const serverUrl = 'https://goal-start.test';
        const serverIdentityId = 'srv_goal_start';
        const accountId = 'goal-start-account';
        const token = createAccountTokenForTests(accountId, { currentAccount: true });
        const serverId = await home.addHome({ name: 'Goal Start', serverUrl, accountId, credentials: { token }, active: true });
        const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } });
        features.capabilities.session.pendingInput = { protocolVersion: 1 };
        home.answer(serverId, 'GET /v1/features', { body: features });
        home.answer(serverId, 'GET /v1/features/authenticated', { body: features });
        home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        const socket = installDisconnectedServerSocketBoundary();
        try {
            const connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId, credentials: { token },
                request: createSessionReadBatchFetchBoundary(home.request) });
            try {
                const machineId = 'goal-computer';
                installSessionActionFixture({ homes: home, storage: getStorage(), serverId: connection.serverId,
                    session: { id: sessionId, ownerAccountId: accountId, encryptionMode: 'plain',
                        metadata: { path: '/repo', host: 'tester.local', homeDir: '/home/goal', machineId, flavor: 'claude' } } });
                await publishMachineInventoryForTest({ serverId: connection.serverId, accountId },
                    [createMachineFixture({ id: machineId, active: true, activeAt: Date.now(), presenceProtocolVersion: 1 })]);
                const { sync } = await import('@/sync/sync');
                await sync.awaitBootstrapForegroundAcquisition();
                const { machine } = await answerExternalActionAccountForHome(home, serverId, {
                    machineId, actionId: 'action.spec.get', tokenEpoch: 0,
                    execute: () => ({ actionSpec: actionSpecToActionDefinitionV1(getActionSpec(SESSION_MESSAGE_SEND_ACTION_ID_V1), {
                        surface: 'ui', includeOutputSchema: false,
                    }) }),
                });
                home.answer(serverId, 'GET /v1/machines', { body: [machine] });
                home.answer(serverId, 'GET /v1/machines?includeRevoked=true', { body: [machine] });
                const admitted = new Set<string>();
                let loseReply = true;
                await answerExternalActionAccountForHome(home, serverId, {
                    machineId, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, tokenEpoch: 0,
                    execute(input, { requestId }) {
                        const localId = input && typeof input === 'object' && 'localId' in input && typeof input.localId === 'string'
                            ? input.localId : deriveActionRequestPendingLocalId(requestId ?? '');
                        const status = admitted.has(localId) ? 'alreadyAccepted' : 'accepted';
                        admitted.add(localId);
                        if (loseReply) throw new TypeError('Failed to fetch');
                        return { status, localId };
                    },
                });
                const open = (saved: SessionWorkStateItem) => renderHook(
                    () => useSessionGoalStanding({ sessionId, goal: saved, enabled: true }));
                const first = await open(goal);
                expect(first.getCurrent().standing).toEqual({ kind: 'notStarted' });
                const message = 'Start the saved Goal';
                expect(await first.getCurrent().start(message)).toMatchObject({ ok: false });
                expect(admitted.size).toBe(1);
                await first.unmount();

                loseReply = false;
                const reopened = await open({ ...goal, updatedAt: 55 });
                expect(await reopened.getCurrent().start(message)).toMatchObject({ ok: true, result: { status: 'alreadyAccepted' } });
                expect(admitted.size).toBe(1);
                await reopened.unmount();

                const revised = await open({ ...goal, title: 'Verify the replacement Goal', createdAt: 56, updatedAt: 56 });
                expect(await revised.getCurrent().start(message)).toMatchObject({ ok: true, result: { status: 'accepted' } });
                expect(admitted.size).toBe(2);
                await revised.unmount();
            } finally {
                await connection.dispose();
            }
        } finally {
            socket.dispose();
            await home.reset();
        }
    });

    it('joins a second Start to the first pending Action', async () => {
        const hook = await readStanding({});
        const first = hook.getCurrent().start('Start the saved Goal');
        expect(hook.getCurrent().start('Start the saved Goal')).toBe(first);
        await first;
    });

    it('joins a Start from the Goal overlay to the Start from the empty transcript', async () => {
        activateGoalHome();
        const transcript = await readStanding({});
        const overlay = await readStanding();
        const first = transcript.getCurrent().start('Start the saved Goal');
        const second = overlay.getCurrent().start('Start the saved Goal');
        // This projection fixture has no Action Home. Settle both requests even when RED.
        await Promise.allSettled([first, second]);
        expect(second).toBe(first);
    });

    it('does not inspect a Session or send a start while disabled', async () => {
        const session = createSessionFixture({ id: sessionId });
        const touched: PropertyKey[] = [];
        const observed = new Proxy(session, {
            get(target, key, receiver) {
                touched.push(key);
                return Reflect.get(target, key, receiver);
            },
        });
        getStorage().setState({ sessions: { [sessionId]: observed } });
        touched.length = 0;
        const hook = await readStanding(undefined, { ...goal, status: 'complete' }, false);
        expect(hook.getCurrent()).toMatchObject({ standing: { kind: 'unknown' }, othersHere: false });
        await expect(hook.getCurrent().start('Continue')).resolves.toBeNull();
        expect(touched).toEqual([]);
    });
});
