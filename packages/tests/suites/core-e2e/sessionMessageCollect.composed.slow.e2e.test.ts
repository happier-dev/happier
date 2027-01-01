import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';

import { ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { readSessionMessageCollectV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { readDaemonDiagnostics } from '../../src/testkit/daemon/daemon';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'session-message-collect' });
const collectMinutes = 1;
const collectMs = collectMinutes * 60_000;
const timeoutMs = 60_000;

it('collects with the saved Session choice across reopening and delivers immediately after a Bot edit', { timeout: 660_000 }, async () => {
    const testDir = run.testDir('collect-reopen-bot-edit');
    const home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction' });
    try {
        const owner = await home.createAccount('collect-owner');
        const native = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [], logFullStdin: true, scenario: 'echo-user-text-with-session-mcp' });
        const machine = await home.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: native.executablePath } });
        await owner.withPersonActionClient(async (execute, compose, openSession) => {
            const anchor = 'coordination.sessionMessageCollect';
            expect(await execute('settings.set', { anchor, value: { afterMinutes: collectMinutes } })).toMatchObject({ ok: true });
            expect(await execute('actions.policy.set', { actionId: 'session.message.send', audience: 'agent', mode: 'allowed' }))
                .toMatchObject({ ok: true });
            const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
            const launch = async (chooseModel = false) => {
                const admitted = await execute('session.spawn_new', {
                    executionTarget: machine.target,
                    agentTarget,
                    ...(chooseModel ? { modelSelection: { v: 2, updatedAt: Date.now(),
                        ref: { source: 'native', agentTargetKey: buildBackendTargetKeyV2(agentTarget), modelId: 'claude-sonnet-4-5' },
                    } } : {}),
                    directory: { kind: 'path', path: machine.workspaceDir },
                    terminal: { mode: 'plain' }, permissionMode: 'default', approvalProfileId: null,
                });
                const started = await joinSessionStart({ executeAsPerson: execute }, home.serverId, admitted);
                if (!started.ok) {
                    const diagnostics = await readDaemonDiagnostics(machine.daemon);
                    throw new Error(`Session start refused (${started.errorCode}): ${started.error}\n${JSON.stringify(diagnostics)}`);
                }
                const result = SessionSpawnNewActionResultV1Schema.parse(started.result);
                if (result.type !== 'success') throw new Error(`Session start returned ${result.type}`);
                return result.sessionId;
            };
            const receiver = await launch(true);
            const sender = await launch();
            const secondSender = await launch();
            const source = await launch();
            const followMarker = 'Quiet report from the followed Session';
            const receiverView = await openSession(receiver);
            try {
                const sourceView = await openSession(source);
                try {
                    const followed = await execute('follow.set', {
                        receiver: { kind: 'session', sessionId: receiver }, source: { kind: 'session', sessionId: source },
                        policy: { preset: 'custom', events: { message: { delivery: 'quiet' } } },
                    });
                    if (!followed.ok) {
                        const details = followed.details;
                        const cause = details && typeof details === 'object' && 'reason' in details ? String(details.reason) : '';
                        throw new Error(`Follow setup refused (${followed.errorCode}): ${cause || followed.error || 'no reason reported'}`);
                    }
                } finally {
                    sourceView.close();
                }
            } finally {
                receiverView.close();
            }
            expect(readSessionMessageCollectV1(await owner.readSessionMetadata(receiver))).toBe(collectMinutes);

            const bot = { kind: 'bot' } as const;
            expect(await execute('session.bot.set', { sessionId: receiver, bot })).toMatchObject({ ok: true });
            const send = async (message: string, from = sender) => {
                const requestId = randomUUID();
                const request = { requestId, native: true, actionId: 'session.message.send', input: { sessionId: receiver, message, reply: 'none' } };
                expect(await compose(from, `Send this report.\nSESSION_MCP_ACTION_JSON:${JSON.stringify(request)}`))
                    .toMatchObject({ type: 'success' });
                // Exercise the real Session Action tool, including authenticated Machine admission.
                const readResult = async () => (await readFakeClaudeLogEvents(native.logPath))
                    .find(event => event.type === 'session_mcp_action_result' && event.requestId === requestId);
                await waitFor(async () => Boolean(await readResult()), { context: 'the sender completes its Session Action', timeoutMs });
                expect(ActionExecuteResultSchema.parse((await readResult())?.result)).toMatchObject({ ok: true });
            };
            const readSession = () => owner.readSessionCrypto(receiver, { includeAgentState: true });
            const getDeadline = async () => {
                const { agentState } = await readSession();
                return typeof agentState === 'object' && agentState !== null && 'collectUntilMs' in agentState
                    && typeof agentState.collectUntilMs === 'number' ? agentState.collectUntilMs : undefined;
            };
            const waitForDeadline = () => waitFor(async () => typeof await getDeadline() === 'number', {
                context: 'the receiver publishes its countdown', timeoutMs,
            });
            const readPending = (includeDiscarded = false) => listPendingQueueV2({
                baseUrl: home.server.baseUrl, token: owner.auth.token, sessionId: receiver, includeDiscarded,
            });
            const expectWaitingBefore = async (deadline: number | undefined, count = 2) => {
                expect(deadline, 'Home published the original deadline').toBeGreaterThan(Date.now());
                const pending = await readPending();
                expect(pending.status).toBe(200);
                expect(pending.data.pending?.filter(row => row.status === 'queued')).toHaveLength(count);
                expect(await getDeadline()).toBe(deadline);
            };
            const waitForPair = async (first: string, second: string, follow = false) => {
                const text = await waitForFakeClaudeUserText(native.logPath, value => (value.includes(first) || value.includes(second))
                    && !value.includes('SESSION_MCP_ACTION_JSON:'), { timeoutMs: collectMs + timeoutMs });
                expect([text.includes(first), text.includes(second)], `one provider turn contains ${first} and ${second}`).toEqual([true, true]);
                expect(text.indexOf(first)).toBeLessThan(text.indexOf(second));
                expect(text.split(followMarker)).toHaveLength(follow ? 2 : 1);
                await waitFor(async () => await getDeadline() === undefined, { context: 'the released countdown clears', timeoutMs });
            };

            await send('First design report for the receiving Session');
            await waitForDeadline();
            const firstDeadline = await getDeadline();
            expect(await compose(source, followMarker)).toMatchObject({ type: 'success' });
            await waitFor(async () => (await readPending()).data.pending?.length === 2, {
                context: 'the Follow producer admits its quiet update between the peer messages', timeoutMs,
            });
            const quiet = (await readPending()).data.pending?.sort((a, b) => a.position - b.position)[1];
            if (!quiet) throw new Error('Missing admitted Follow note');
            await waitFor(() => firstDeadline !== undefined && Date.now() >= firstDeadline - 40_000, {
                context: 'twenty seconds have elapsed in the same Collect window', timeoutMs,
            });
            await send('Second test report for the receiving Session', secondSender);
            await expectWaitingBefore(firstDeadline, 3);
            await waitForPair('First design report', 'Second test report', true);
            await waitFor(async () => {
                const state = await readPending(true);
                if (state.status !== 200 || !state.data.pending) return false;
                const note = state.data.pending.find(row => row.localId === quiet.localId);
                return note === undefined || note.discardedReason === 'provider_accepted';
            }, { context: 'the turn settles the original Follow note', timeoutMs });

            await send('First report before the receiver restart');
            await waitForDeadline();
            const previousDeadline = await getDeadline();
            expect(await execute('session.stop', { sessionId: receiver })).toMatchObject({ ok: true });
            await waitFor(async () => !(await readSession()).sessionBefore.active, { context: 'the receiver stops at Home', timeoutMs });
            expect(await execute('session.open', { sessionId: receiver, intent: 'resume' })).toMatchObject({ ok: true });
            await waitForDeadline();
            expect(await getDeadline()).toBe(previousDeadline);
            await send('Second report after the receiver restart');
            await expectWaitingBefore(previousDeadline);
            await waitForPair('First report before the receiver restart', 'Second report after the receiver restart');

            await send('Report waiting for the person with a chosen model');
            await waitForDeadline();
            const personMessage = 'Please use the selected model to answer this';
            expect(await compose(receiver, personMessage)).toMatchObject({ type: 'success' });
            await waitForPair('Report waiting for the person with a chosen model', personMessage);

            await send('Report waiting for Collect to turn Off');
            await waitForDeadline();
            const deadlineBeforeRun = await getDeadline();
            const runStart = await execute('execution.run.start', {
                sessionId: receiver, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                modelSelection: null, connectedServices: null, permissionMode: 'read_only',
                retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
                localInputId: randomUUID(), instructions: 'Reply ready from the attached Run.', notifyParentOnCompletion: true,
            });
            if (!runStart.ok) throw new Error(`Attached Run refused: ${runStart.errorCode}`);
            const { runId } = ExecutionRunStartResponseSchema.parse(runStart.result);
            const runReport = await waitForFakeClaudeUserText(native.logPath, value => value.includes('<worker_update>')
                && value.includes(runId), { timeoutMs: timeoutMs / 2 });
            expect(runReport).not.toContain('Report waiting for Collect to turn Off');
            expect(await getDeadline()).toBe(deadlineBeforeRun);
            expect(await execute('session.bot.set', {
                sessionId: receiver, bot, expectedBot: bot, settings: { sessionMessageCollect: { afterMinutes: null } },
            })).toMatchObject({ ok: true });
            await waitForFakeClaudeUserText(native.logPath, value => value.includes('Report waiting for Collect to turn Off')
                && !value.includes('SESSION_MCP_ACTION_JSON:'), { timeoutMs: timeoutMs / 2 });
            await waitFor(async () => await getDeadline() === undefined, { context: 'the countdown clears after Off', timeoutMs });
        });
    } finally {
        await home.stop();
    }
});
