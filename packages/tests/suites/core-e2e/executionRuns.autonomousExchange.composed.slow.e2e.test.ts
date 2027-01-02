import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';

import { ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { AutonomousExchangeStatusV1Schema, type AutonomousExchangeControlRequestV1 } from '@happier-dev/protocol/sessions/messages/autonomousExchangeV1';

import { resolveCliAccountScopedCryptoMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { upsertEncryptedAccountSettingsV2, upsertPlainAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents, waitForFakeClaudeUserText, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { createRunDirs } from '../../src/testkit/runDir';
import { addFriend, setUsername } from '../../src/testkit/socialFriends';
import { waitFor, waitForApi } from '../../src/testkit/timing';

const dirs = createRunDirs({ runLabel: 'core' });

it.each([
    { afterTurns: 2, encryption: 'e2ee', mixed: false },
    { afterTurns: 5, encryption: 'plain', mixed: false },
    { afterTurns: 2, encryption: 'e2ee', mixed: true },
    { afterTurns: 2, encryption: 'plain', mixed: false, sharedMachine: true },
    { afterTurns: null, encryption: 'e2ee', mixed: false },
] as const)('counts accepted runtime messages at $afterTurns ($encryption, mixed=$mixed)', async (scenario) => {
    const { afterTurns, encryption, mixed } = scenario;
    const sharedMachine = 'sharedMachine' in scenario;
    if (sharedMachine) onTestFinished(installPersonFirstUseAnswerBoundary());
    const testDir = dirs.testDir(`execution-run-exchange-${encryption}-${afterTurns}-${mixed}${sharedMachine ? '-guest' : ''}`);
    const native = await createIsolatedFakeClaudeControlShim({
        testDir, scenario: 'echo-user-text-with-session-mcp', captureEnvironmentKeys: [], logFullStdin: true,
    });
    const home = await startProjectDaemonFixture({
        testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
        serverEnv: encryption === 'plain' ? {
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
        } : {},
    });
    try {
        const owner = await home.createAccount('exchange-owner', encryption === 'plain' ? { encryptionMode: 'plain' } : {});
        expect((await home.claimHomeOwner(owner)).result.status).toBe('claimed');
        const baseUrl = home.server.baseUrl;
        const guest = sharedMachine ? await home.createAccount('exchange-guest', { encryptionMode: 'plain' }) : undefined;
        const requester = guest ?? owner;
        const token = requester.auth.token;
        const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
        const settings = { coordinationAutonomousCheckIn: { afterTurns } };
        if (encryption === 'plain') {
            await upsertPlainAccountSettingsV2({ baseUrl, token, settings });
            if (guest) await upsertPlainAccountSettingsV2({
                baseUrl, token: owner.auth.token, settings: { coordinationAutonomousCheckIn: { afterTurns: 5 } },
            });
        } else {
            const material = resolveCliAccountScopedCryptoMaterial(owner.credentials);
            if (!material?.contentRoot) throw new Error('Expected the encrypted Account material');
            await upsertEncryptedAccountSettingsV2({ baseUrl, token, material, settings });
        }
        expect(await requester.executeAsPerson('actions.policy.set', {
            actionId: 'session.message.send', audience: 'agent', mode: 'allowed',
        })).toMatchObject({ ok: true });

        const machine = await home.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: native.executablePath } });
        if (guest) {
            const ownerId = readAccountIdFromToken(owner.auth.token);
            const guestId = readAccountIdFromToken(guest.auth.token);
            if (!ownerId || !guestId || guestId === ownerId) throw new Error('Distinct Accounts required');
            await setUsername(baseUrl, owner.auth.token, 'exchange_owner');
            await setUsername(baseUrl, guest.auth.token, 'exchange_guest');
            await addFriend(baseUrl, owner.auth.token, guestId);
            await addFriend(baseUrl, guest.auth.token, ownerId);
            expect(await owner.executeAsPerson('machines.access.grant.set', {
                ...machine.target, level: 'view', accessClass: 'full', principal: { kind: 'account', accountId: guestId },
            })).toMatchObject({ ok: true, result: { kind: 'saved' } });
        }
        const { sessionId } = await home.assertKnownGoodSessionControl(requester, machine, { permissionMode: 'default' });
        const executeOnMachine = await home.resolveSessionControlExecute(requester, machine);
        const runExchange = async (execute: typeof executeOnMachine) => {
            const runContext = guest ? { executionRunTargetMachineId: machine.target.machineId } : undefined;
            const observeInput = (runId: string, localId: string) => waitForApi(async () => {
                const result = await execute('execution.run.get', { sessionId, runId }, runContext);
                if (!result.ok) throw new Error(`The Run input could not be read (${result.errorCode})`);
                const turn = ExecutionRunGetResponseSchema.parse(result.result).run.inputTurns?.last;
                return turn?.state === 'completed' && turn.inputIds.includes(localId);
            }, { context: `Run input ${localId} finishes`, timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
            const start = async () => {
                const localInputId = randomUUID();
                const result = await execute('execution.run.start', {
                    sessionId, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                    permissionMode: 'default', retentionPolicy: 'resumable', runClass: 'long_lived',
                    ioMode: 'request_response', instructions: 'Wait for a message.', localInputId,
                    notifyParentOnCompletion: false,
                    ...(guest ? { modelSelection: null, connectedServices: null } : {}),
                }, runContext);
                if (!result.ok) throw new Error(`The attached Run could not start (${result.errorCode})`);
                const { runId } = ExecutionRunStartResponseSchema.parse(result.result);
                await observeInput(runId, localInputId);
                return runId;
            };
            const send = async (localId: string, message: string, runId?: string) => {
                const result = await execute('session.message.send', {
                    sessionId, localId, message, reply: 'none',
                    ...(runId ? { recipient: { kind: 'execution_run', runId } } : {}),
                });
                if (!result.ok) throw new Error(`Person send to ${runId ? 'Run' : 'Session'} failed (${result.errorCode})`);
                const delivery = SessionMessageSendResultV1Schema.parse(result.result);
                expect(delivery).toMatchObject({ localId, status: expect.stringMatching(/^(queued|accepted|alreadyAccepted)$/) });
                return delivery.status;
            };

            if (mixed) {
                const message = 'Start the lead Session and wait for an agent message.';
                await send(randomUUID(), message);
                await waitForFakeClaudeUserText(native.logPath, text => text.includes(message));
            }
            const a = await start();
            const b = mixed ? undefined : await start();
            const unrelated = afterTurns === 2 && !mixed ? await start() : undefined;
            // The person starts a turn in A. Each provider calls the real session.message.send tool once,
            // starting a turn at the other recipient. The last tool sends a recognizable plain message.
            const originInputLocalId = randomUUID();
            const automaticStarts = (afterTurns ?? 5) + 1;
            const lastMessage = `Last automatic input ${randomUUID()}`;
            const steps = Array.from({ length: automaticStarts }, (_, index) => ({
                runId: index % 2 === 0 ? b : a,
                localId: randomUUID(),
                requestId: randomUUID(),
            }));
            let message = lastMessage;
            for (const step of [...steps].reverse()) {
                message = 'SESSION_MCP_ACTION_JSON:' + JSON.stringify({
                    requestId: step.requestId, actionRequestId: step.requestId, native: true, actionId: 'session.message.send',
                    input: {
                        sessionId, localId: step.localId, message, reply: 'none',
                        ...(step.runId ? { recipient: { kind: 'execution_run', runId: step.runId } } : {}),
                    },
                });
            }
            const queued = steps.at(-1)!;
            const statusUrl = `${baseUrl}/v2/sessions/${sessionId}/exchanges/${originInputLocalId}`;
            const readStatus = async () => {
                const response = await fetchJson<unknown>(statusUrl, { headers });
                if (response.status === 404) return undefined;
                expect(response.status).toBe(200);
                return AutonomousExchangeStatusV1Schema.parse(response.data);
            };

            const readPending = async (runId?: string) => {
                const recipient = runId ? `/execution-runs/${runId}` : '';
                const response = await fetchJson<{ pending: Array<{
                    localId: string;
                    deliveryState?: string;
                    deliveryBlockedReason?: string;
                    autonomousExchangeRoot?: { sessionId: string; localId: string };
                }> }>(`${baseUrl}/v2/sessions/${sessionId}${recipient}/pending`, { headers });
                expect(response.status).toBe(200);
                return response.data.pending;
            };
            const readCommitted = (localId: string) => fetchJson<{
                message?: { acceptedTurnId?: string; sidechainId?: string };
                inputDisposition?: { result?: { code?: string } };
            }>(`${baseUrl}/v2/sessions/${sessionId}/messages/by-local-id/${localId}`, { headers });
            const expectAccepted = async (step: { localId: string; runId?: string }, name: string, status: string, personText?: string) => {
                try {
                    await waitForApi(async () => {
                        const { data } = await readCommitted(step.localId);
                        return typeof data.message?.acceptedTurnId === 'string';
                    }, { context: `Home records acceptance for ${name}`, timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
                } catch (error) {
                    const [committed, pending] = await Promise.all([readCommitted(step.localId), readPending(step.runId)]);
                    const row = pending.find(item => item.localId === step.localId);
                    const db = new DatabaseSync(join(home.server.dataDir, 'happier-server-light.sqlite'), { readOnly: true });
                    let stored: unknown;
                    try {
                        const pendingInput = db.prepare(`
                            SELECT status, "deliveryState", "deliveryBlockedReason", "discardedReason",
                                "providerAction", "messageRole", "targetExecutionRunId" IS ? AS "exactRecipient",
                                json_extract("requestedAction", '$.kind') AS "requestedActionKind",
                                json_extract("inputAdmissionReceipt", '$.issuer') AS "issuer",
                                json_extract("inputAdmissionReceipt", '$.verifiedPresentUser') AS "verifiedPresentUser",
                                json_extract("inputAdmissionReceipt", '$.followDeliveryV1.kind') IS NOT NULL AS "hasFollowDelivery",
                                json_extract("inputAdmissionReceipt", '$.followSources') IS NOT NULL AS "hasFollowSources",
                                json_extract("inputAdmissionReceipt", '$.followRelations') IS NOT NULL AS "hasFollowRelations"
                            FROM "SessionPendingMessage" WHERE "sessionId" = ? AND "localId" = ?
                        `).get(step.runId ?? null, sessionId, step.localId);
                        const acceptedInput = db.prepare(`
                            SELECT "acceptedTurnKind", "targetExecutionRunId" IS ? AS "exactRecipient"
                            FROM "SessionMessage" WHERE "sessionId" = ? AND "localId" = ?
                        `).get(step.runId ?? null, sessionId, step.localId);
                        stored = { pendingInput, acceptedInput };
                    } finally {
                        db.close();
                    }
                    const providerReceipt = personText && (await readFakeClaudeLogEvents(native.logPath))
                        .some(event => event.type === 'sdk_stdin' && typeof event.userText === 'string' && event.userText.includes(personText));
                    throw new Error(`${name}: tool=${status}, Home=${committed.status}, `
                        + `accepted=${Boolean(committed.data.message?.acceptedTurnId)}, `
                        + `pending=${row ? row.deliveryState ?? 'queued' : 'absent'}, reason=${row?.deliveryBlockedReason ?? committed.data.inputDisposition?.result?.code ?? 'none'}, `
                        + `stored=${JSON.stringify(stored)}, providerReceipt=${providerReceipt ?? 'not queried'}`, { cause: error });
                }
            };

            await send(originInputLocalId, message, a);
            for (const [index, step] of steps.entries()) {
                const readSend = async () => (await readFakeClaudeLogEvents(native.logPath))
                    .find(event => event.type === 'session_mcp_action_result' && event.requestId === step.requestId);
                let recorded = await readSend();
                try {
                    await waitFor(async () => {
                        recorded ??= await readSend();
                        return recorded !== undefined;
                    }, {
                        context: `automatic send ${index + 1} reaches the Session tool`,
                        timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS,
                    });
                } catch (error) {
                    const events = await readFakeClaudeLogEvents(native.logPath);
                    const inputs = events.filter(event => event.type === 'sdk_stdin' && typeof event.userText === 'string'
                        && event.userText.includes(step.requestId) && (index === 0 || !event.userText.includes(steps[index - 1]!.requestId)));
                    const tool = events.find(event => event.type === 'session_mcp_tool_outcome' && event.commandId === step.requestId);
                    const frames = inputs.map(event => typeof event.userText === 'string'
                        && /<happier_session_message v="1">/u.test(event.userText));
                    throw new Error(`Automatic send ${index + 1}: provider inputs=${inputs.length}, frames=${frames}, `
                        + `relay=${tool?.phase ?? (tool?.result ? 'responded' : 'not called')}`, { cause: error });
                }
                const outcome = ActionExecuteResultSchema.parse(recorded?.result);
                if (!outcome.ok) throw new Error(`Automatic send ${index + 1} failed (${outcome.errorCode})`);
                const delivery = SessionMessageSendResultV1Schema.parse(outcome.result);
                expect(delivery, `Automatic send ${index + 1}`).toMatchObject({
                    localId: step.localId, status: expect.stringMatching(/^(queued|accepted|alreadyAccepted|held)$/),
                });
                if (afterTurns === null || index < afterTurns) await expectAccepted(step, `automatic send ${index + 1}`, delivery.status);
            }
            if (afterTurns === null) {
                await waitForFakeClaudeUserText(native.logPath, text => text.includes(lastMessage) && !text.includes('SESSION_MCP_ACTION_JSON:'));
                await observeInput(queued.runId!, queued.localId);
                expect((await readStatus())?.state).toMatchObject({ afterTurns: null, observedStarts: automaticStarts });
                return;
            }

            const readHeld = async () => (await readPending(queued.runId))
                .find(row => row.localId === queued.localId && row.deliveryBlockedReason === 'autonomous_check_in');
            await waitForApi(async () => !!(await readHeld()), {
                context: 'the next automatic message is held at the person’s check-in number',
                timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS,
            });
            expect((await readHeld())?.autonomousExchangeRoot).toEqual({ sessionId, localId: originInputLocalId });
            expect((await readStatus())?.state).toMatchObject({ afterTurns, observedStarts: afterTurns });
            const control = async (kind: AutonomousExchangeControlRequestV1['control']) => {
                const status = await readStatus();
                if (!status) throw new Error('Expected a controllable exchange');
                const response = await fetchJson<unknown>(statusUrl, {
                    headers, method: 'POST', body: JSON.stringify({ control: kind, observedRevision: status.observedRevision }),
                });
                expect(response.status).toBe(200);
                return AutonomousExchangeStatusV1Schema.parse(response.data);
            };
            if (unrelated && queued.runId) {
                const personId = randomUUID();
                const unrelatedId = randomUUID();
                const leadMessage = `Independent lead turn ${randomUUID()}`;
                const personMessage = 'Person message into the paused Run.';
                const unrelatedMessage = 'Person message into the other Run.';
                const unrelatedStatus = await send(unrelatedId, unrelatedMessage, unrelated);
                await expectAccepted({ localId: unrelatedId, runId: unrelated }, 'person send into the other Run', unrelatedStatus, unrelatedMessage);
                await waitForFakeClaudeUserText(native.logPath, text => text.includes(unrelatedMessage));
                await send(randomUUID(), leadMessage);
                await waitForFakeClaudeUserText(native.logPath, text => text.includes(leadMessage));
                const personStatus = await send(personId, personMessage, queued.runId);
                await expectAccepted({ localId: personId, runId: queued.runId }, 'person send into the paused Run', personStatus, personMessage);
                await waitForFakeClaudeUserText(native.logPath, text => text.includes(personMessage));
                expect((await readHeld())?.localId).toBe(queued.localId);
                expect((await readStatus())?.state.observedStarts).toBe(afterTurns);
            }
            expect((await control('continue')).state.pauseAtStarts).toBe(afterTurns * 2);
            await waitForFakeClaudeUserText(native.logPath, text => text.includes(lastMessage) && !text.includes('SESSION_MCP_ACTION_JSON:'));
            await expectAccepted(queued, 'the released automatic send', 'continued');
            await waitForApi(async () => (await readStatus())?.state.observedStarts === automaticStarts,
                { context: 'the held message starts after Continue' });
            expect((await control('stop')).state.stopped).toBe(true);
        };
        if (guest) {
            await guest.withPersonActionClient(async (execute, _compose, openSession) => {
                const session = await openSession(sessionId);
                try { await runExchange(execute); } finally { session.close(); }
            });
        } else {
            await runExchange(executeOnMachine);
        }
    } finally {
        await home.stop();
    }
});
