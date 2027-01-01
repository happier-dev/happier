import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { readSessionMessageCollectV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { WorkflowInvocationListResultV1Schema, WorkflowRunListResultV1Schema, WorkflowRunStartResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const dirs = createRunDirs({ runLabel: 'work-settings-handoff' });
const features = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
const work = { coordinationBigWork: 'show_plan_first', coordinationSaveAsTasks: 'always' } as const;
const collect = { afterMinutes: 2 };
const timeoutMs = 60_000;

async function startFixture() {
    const testDir = dirs.testDir('handoff');
    const home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
        serverEnv: { ...features, HAPPIER_API_RATE_LIMITS_ENABLED: '0' } });
    try {
        const owner = await home.createAccount('work-settings-owner');
        await home.claimHomeOwner(owner);
        const native = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [],
            logFullStdin: true, scenario: 'session-mcp-tool' });
        const machine = await home.enrollDaemon(owner, { env: { ...features, HAPPIER_CLAUDE_PATH: native.executablePath } });
        const project = { machineId: machine.target.machineId, directory: machine.workspaceDir };
        await owner.withPersonActionClient(async execute => {
            for (const [anchor, value] of [
                ['coordination.bigWork', 'start_right_away'],
                ['coordination.saveAsTasks', 'only_when_i_ask'],
                ['coordination.sessionMessageCollect', { afterMinutes: null }],
            ] as const) {
                const result = await execute('settings.set', { anchor, value });
                expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
            }
            expect(await execute('actions.policy.set', { actionId: 'session.message.send', audience: 'agent', mode: 'allowed' }))
                .toMatchObject({ ok: true });
        });
        return { home, owner, native, machine, project };
    } catch (error) {
        await home.stop();
        throw error;
    }
}

let fixture: Awaited<ReturnType<typeof startFixture>>;
beforeAll(async () => { fixture = await startFixture(); }, 180_000);
afterAll(async () => { await fixture?.home.stop(); });

type PersonClient = Parameters<NonNullable<Awaited<ReturnType<typeof startFixture>>['owner']['withPersonActionClient']>>[0];
type Execute = Parameters<PersonClient>[0];

async function launch(execute: Execute) {
    const { home, machine } = fixture;
    const admitted = await execute('session.spawn_new', {
        executionTarget: machine.target, agentTarget,
        directory: { kind: 'path', path: machine.workspaceDir },
        terminal: { mode: 'plain' }, permissionMode: 'default', approvalProfileId: null,
    });
    const started = await joinSessionStart({ executeAsPerson: execute }, home.serverId, admitted);
    if (!started.ok) throw new Error(`Session start refused: ${started.errorCode}`);
    const result = SessionSpawnNewActionResultV1Schema.parse(started.result);
    if (result.type !== 'success') throw new Error(`Session start returned ${result.type}`);
    return result.sessionId;
}

async function expectProviderChoices(prompt: string) {
    const text = await waitForFakeClaudeUserText(fixture.native.logPath, value => value.includes(prompt), { timeoutMs });
    expect.soft(text).toMatch(/For big work, (?:enter Plan mode|the user wants to see the plan first)/);
    expect.soft(text).toContain('pass its existing Task ID as taskId');
    expect.soft(text).not.toContain('Offer or save Tasks only when the person asks.');
}

function definition(text: string, authoredInStep: boolean) {
    return { version: 1, defaults: { agentTarget, conversation: { kind: 'fresh' }, permissionMode: 'default',
        terminal: { mode: 'plain' } },
    blocks: [{ kind: 'step', id: 'work', document: { text, references: [], attachments: [] }, input: [],
        ...(authoredInStep ? { execution: { settings: { ...work, sessionMessageCollect: collect } } } : {}),
        result: { kind: 'text' } }] };
}

function workflowAction(execute: Execute) {
    const { project } = fixture;
    return async (actionId: ActionId, input: unknown) => {
        const result = await execute(actionId, input, { externalActionTarget: { kind: 'machine', machineId: project.machineId, project } });
        if (!result.ok) throw new Error(`${actionId} refused: ${result.errorCode} ${JSON.stringify(result.details)}`);
        return result.result;
    };
}

async function expectReceiverCollect(execute: Execute, compose: Parameters<PersonClient>[1], runId: string) {
    const { home, owner, native } = fixture;
    const act = workflowAction(execute);
    const history = WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list', { runId, includeContent: true }));
    const step = history.invocationDetails?.find(row => row.progress.invocationPath.blockId === 'work')?.progress;
    const execution = step?.execution;
    if (execution?.kind !== 'session' && execution?.kind !== 'session_ready') throw new Error(`No receiving Session: ${step?.reason?.code}`);
    const receiver = execution.sessionId;
    expect(readSessionMessageCollectV1(await owner.readSessionMetadata(receiver))).toBe(collect.afterMinutes);

    const sender = await launch(execute);
    const requestId = randomUUID();
    const message = `Collect this Workflow report ${randomUUID()}`;
    const request = { requestId, native: true, actionId: 'session.message.send', input: { sessionId: receiver, message, reply: 'none' } };
    expect(await compose(sender, `Send this report.\nSESSION_MCP_ACTION_JSON:${JSON.stringify(request)}`))
        .toMatchObject({ type: 'success' });
    const readResult = async () => (await readFakeClaudeLogEvents(native.logPath))
        .find(event => event.type === 'session_mcp_action_result' && event.requestId === requestId);
    await waitFor(async () => Boolean(await readResult()), { context: 'the sender completes its Session Action', timeoutMs });
    expect(ActionExecuteResultSchema.parse((await readResult())?.result)).toMatchObject({ ok: true });
    await waitFor(async () => {
        const { agentState } = await owner.readSessionCrypto(receiver, { includeAgentState: true });
        return typeof agentState === 'object' && agentState !== null && 'collectUntilMs' in agentState
            && typeof agentState.collectUntilMs === 'number' && agentState.collectUntilMs > Date.now();
    }, { context: 'the receiving Workflow Session publishes its Collect countdown', timeoutMs });
    const pending = await listPendingQueueV2({ baseUrl: home.server.baseUrl, token: owner.auth.token, sessionId: receiver });
    expect(pending.status).toBe(200);
    expect(pending.data.pending).toEqual(expect.arrayContaining([expect.objectContaining({ status: 'queued' })]));
}

it('uses the Bot work choices in the provider turn', async () => {
    await fixture.owner.withPersonActionClient(async (execute, compose) => {
        const sessionId = await launch(execute);
        const bot = { kind: 'bot' } as const;
        expect(await execute('session.bot.set', { sessionId, bot })).toMatchObject({ ok: true });
        for (const [id, value] of Object.entries(work)) {
            const saved = await execute('session.bot.set', { sessionId, bot, expectedBot: bot, settings: { [id]: value } });
            expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
        }
        const prompt = `Do the Bot work ${randomUUID()}`;
        expect(await compose(sessionId, prompt)).toMatchObject({ type: 'success' });
        await expectProviderChoices(prompt);
    });
});

it('carries the Workflow step choices into the receiving Session and provider turn', async () => {
    await fixture.owner.withPersonActionClient(async (execute, compose) => {
        const prompt = `Do the Workflow step ${randomUUID()}`;
        const act = workflowAction(execute);
        const { run } = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', {
            runId: randomUUID(), executionTarget: { kind: 'session' }, source: { kind: 'inline', definition: definition(prompt, true) },
        }));
        await expectProviderChoices(prompt);
        expect(await act('workflow.run.wait', { runId: run.id, conditions: ['terminal', 'attention'] }))
            .toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
        await expectReceiverCollect(execute, compose, run.id);
    });
});

it('carries the kept schedule choices into the receiving Session and provider turn', async () => {
    onTestFinished(installPersonFirstUseAnswerBoundary());
    onTestFinished(installPersonTransientConfirmationBoundary());
    await fixture.owner.withPersonActionClient(async (execute, compose) => {
        const prompt = `Do the scheduled work ${randomUUID()}`;
        const act = workflowAction(execute);
        const { triggerId, set } = WorkflowTriggerWriteResultV1Schema.parse(await act('workflow.trigger.add', {
            project: fixture.project, executionTarget: { kind: 'session' },
            target: { kind: 'inline', definition: definition(prompt, false) },
            settings: { ...work, sessionMessageCollect: collect },
            trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'interval', scheduleExpr: null, everyMs: 30_000, timezone: null } },
        }));
        expect(triggerId).toBeTruthy();
        await expectProviderChoices(prompt);
        let run: ReturnType<typeof WorkflowRunListResultV1Schema.parse>['runs'][number] | undefined;
        await waitFor(async () => {
            const { runs } = WorkflowRunListResultV1Schema.parse(await act('workflow.run.list', { automationId: set.automationId, triggerId }));
            run = runs[0];
            return run !== undefined;
        }, { context: 'the scheduled Workflow publishes its Run', timeoutMs });
        if (!run) throw new Error('The kept schedule did not publish its Run');
        expect(await act('workflow.run.wait', { runId: run.id, conditions: ['terminal', 'attention'] }))
            .toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
        await expectReceiverCollect(execute, compose, run.id);
    });
});
