import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import * as personActionClient from '@happier-tests/ui-action-client';
import { SESSION_TURN_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { readFakeCodexAppServerRequestLog, writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

it('Stops a claimed input in a running Session, on cold attach, and on the first input of a new Session', async () => {
    const testDir = createRunDirs({ runLabel: 'core' }).testDir(`turn-cancel-claimed-${randomUUID()}`);
    const holdBackground = 'BACKGROUND_RUN_TO_KEEP';
    const warmMessage = 'CANCEL_ON_RUNNING_SESSION';
    const coldMessage = 'CANCEL_AFTER_COLD_ATTACH';
    const firstMessage = 'CANCEL_FIRST_INPUT';
    const requestLogPath = join(testDir, 'codex-requests.jsonl');
    const backgroundRelease = join(testDir, 'release-background');
    const executable = await writeFakeCodexAppServerScript({
        dir: testDir, requestLogPath, distinctThreadStarts: true, persistThreadRollouts: true,
        holdTurn: { text: holdBackground, untilFile: backgroundRelease },
    });
    const nativeBoundary = await readFile(executable, 'utf8');
    const counterAnchor = '    turnCounter += 1;\n    const turnIndex = turnCounter;';
    expect(nativeBoundary.split('    const turnId = `turn-${turnCounter}`;')).toHaveLength(2);
    await writeFile(executable, nativeBoundary
        .replace('    turnCounter += 1;', counterAnchor)
        .replace('`turn-${turnCounter}`', '`turn-${turnIndex}`')
        .replace('`msg_${turnCounter}`', '`msg_${turnIndex}`')
        .replace('await mkdir(dirname(socketPath), { recursive: true })', 'await mkdir(dirname(socketPath), { mode: 0o700, recursive: true })'));

    // Delay the real Home ACK between its committed claim and the host receiving it.
    let expectedClaim: {
        sessionId?: string;
        arrived: (claim: { sessionId: string; localId: string }) => void;
        released: Promise<void>;
    } | undefined;
    const gate = createServer(async (request, response) => {
        const [, sessionId, encodedLocalId] = (request.url ?? '').split('/');
        const claim = expectedClaim;
        if (claim && (claim.sessionId === undefined || claim.sessionId === sessionId)) {
            expectedClaim = undefined;
            claim.arrived({ sessionId, localId: decodeURIComponent(encodedLocalId) });
            await claim.released;
        }
        response.end();
    });
    gate.listen(0, '127.0.0.1');
    await once(gate, 'listening');
    const address = gate.address();
    if (!address || typeof address === 'string') throw new Error('Claim gate has no address');
    const cliRequire = createRequire(new URL('../../../../apps/cli/package.json', import.meta.url));
    const socketManifest = cliRequire.resolve('socket.io-client/package.json');
    const socketUrl = pathToFileURL(resolve(dirname(socketManifest), cliRequire(socketManifest).exports['.'].import.node)).href;
    const claimPreload = join(testDir, 'hold-home-claim.mjs');
    await writeFile(claimPreload, `
        import { Socket } from ${JSON.stringify(socketUrl)};
        const emitWithAck = Socket.prototype.emitWithAck;
        Socket.prototype.emitWithAck = async function (event, ...args) {
            const answer = await emitWithAck.call(this, event, ...args);
            const localId = answer?.localId ?? answer?.message?.localId;
            if (event === 'pending-materialize-next' && answer?.ok === true && answer.didMaterialize === true && localId) {
                const sessionId = args[0].sid;
                const gateUrl = 'http://127.0.0.1:${address.port}';
                await fetch(gateUrl + '/' + encodeURIComponent(sessionId) + '/' + encodeURIComponent(localId));
            }
            return answer;
        };
    `);

    const home = await startProjectDaemonFixture({
        testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal', personActionSurface: 'coreAction',
        personActionClient,
        serverEnv: {
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
        },
    }).catch(error => { gate.close(); throw error; });
    try {
        const name = (await readdir(home.server.dataDir, { recursive: true })).find(name => name.endsWith('.sqlite'));
        if (!name) throw new Error('Missing fixture database');
        const db = new DatabaseSync(join(home.server.dataDir, name), { readOnly: true });
        try {
            const codexHome = join(testDir, 'codex-home');
            await mkdir(codexHome, { mode: 0o700, recursive: true });
            const account = await home.createAccount('person', { encryptionMode: 'plain' });
            const machine = await home.enrollDaemon(account, { env: {
                NODE_OPTIONS: [home.sourceOptions, '--import', pathToFileURL(claimPreload).href].join(' '),
                CODEX_HOME: codexHome, HAPPIER_CODEX_APP_SERVER_BIN: executable, HAPPIER_CODEX_PATH: executable,
                HAPPIER_CODEX_BACKEND_MODE: 'appServer', HAPPIER_CODEX_EXECUTION_RUN_TRANSPORT: 'appServer',
                HAPPIER_CODEX_APP_SERVER_RPC_TIMEOUT_MS: '60000',
            } });
            const readSession = db.prepare('select active, latestTurnId as turnId, latestTurnStatus as turn from Session where id = ?');
            const readPending = db.prepare(
                "select deliveryState as state, deliveryBlockedReason as reason from SessionPendingMessage where sessionId = ? and localId = ? and status = 'queued' and messageRole = 'user' and targetExecutionRunId is null",
            );
            const readInputTurn = db.prepare(
                'select acceptedTurnId, turnStartWitnessId from SessionMessage where sessionId = ? and localId = ?',
            );
            const until = (context: string, predicate: () => boolean | Promise<boolean>) =>
                waitFor(predicate, { context, timeoutMs: 65_000 });
            await account.withPersonActionClient(async (execute, compose, openSession) => {
                const act = async (id: Parameters<typeof execute>[0], input: unknown) => {
                    const result = await execute(id, input);
                    if (!result.ok) throw new Error(`${id}: ${JSON.stringify(result)}`);
                    return result.result;
                };
                const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
                const spawn = async (text?: string) => {
                    const updatedAtMs = Date.now();
                    const opened = SessionSpawnNewActionResultV1Schema.parse(await act('session.spawn_new', {
                        executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
                        agentTarget, permissionMode: 'default', approvalProfileId: null,
                        configuration: { mode: { value: null, updatedAtMs }, model: { value: null, updatedAtMs },
                            permissionIntent: { value: 'default', updatedAtMs }, options: {} },
                        connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
                        ...(text === undefined ? {} : { initialInput: { text } }),
                    }));
                    if (opened.type !== 'success') throw new Error(JSON.stringify(opened));
                    return opened;
                };
                const send = async (id: string, message: string) => {
                    const result = await compose(id, message);
                    expect(result.type).toBe('success');
                    if (!result.localId) throw new Error(`Missing App input id for ${message}`);
                    return result.localId;
                };
                const providerStarts = async (message: string) => (await readFakeCodexAppServerRequestLog(requestLogPath))
                    .filter(request => request.method === 'turn/start' && JSON.stringify(request.params).includes(message)).length;
                const cancelClaim = async (options: {
                    sessionId?: string;
                    message: string;
                    doubleStop?: boolean;
                    survivor?: () => Promise<void>;
                }) => {
                    const { message, sessionId: existingSessionId } = options;
                    const previousTurn = existingSessionId ? readSession.get(existingSessionId)?.turnId ?? null : null;
                    const release = Promise.withResolvers<void>();
                    let claimed: { sessionId: string; localId: string } | undefined;
                    expectedClaim = { sessionId: existingSessionId, arrived: input => { claimed = input; }, released: release.promise };
                    try {
                        const input = existingSessionId
                            ? { sessionId: existingSessionId, localId: await send(existingSessionId, message) }
                            : await spawn(message).then(result => {
                                if (!('localId' in result.initialInput) || !result.initialInput.localId) {
                                    throw new Error(`Missing App identity for first input: ${JSON.stringify(result.initialInput)}`);
                                }
                                return { sessionId: result.sessionId, localId: result.initialInput.localId };
                            });
                        const { sessionId, localId } = input;
                        await until(`${message}: Home committed the claim but the host has not seen its answer`, () => claimed !== undefined);
                        expect(claimed).toEqual(input);

                        const page = await openSession(sessionId);
                        try {
                            await until(`${message}: the App has an active Session with a delivering input`, async () => {
                                const status = await page.status();
                                return status.active && (!existingSessionId || status.stop) && readPending.get(sessionId, localId)?.state === 'delivering';
                            });
                            expect(readSession.get(sessionId)?.turnId ?? null).toBe(previousTurn);
                            expect(await providerStarts(message), 'native starts before Stop').toBe(0);
                            const nextMessage = `QUEUED_BEHIND_STOP_${randomUUID()}`;
                            const nextInputId = await send(sessionId, nextMessage);
                            expect(readPending.get(sessionId, nextInputId)).toMatchObject({ state: null });

                            await act(SESSION_TURN_CANCEL_ACTION_ID_V1, { sessionId });
                            if (options.doubleStop) await act(SESSION_TURN_CANCEL_ACTION_ID_V1, { sessionId });
                            expect(await providerStarts(message), 'native starts before Stop acknowledgement').toBe(0);
                            release.resolve();

                            await until(`${message}: Home settles the stopped input`, () =>
                                readPending.get(sessionId, localId)?.state === 'blocked');
                            expect(readPending.get(sessionId, localId)?.reason).toBe('provider_rejected_before_acceptance');
                            await options.survivor?.();
                            const waitForTurn = async (id: string, text: string, previous: unknown) =>
                                await until(`${text}: next message completes`, async () => {
                                    const current = readSession.get(sessionId);
                                    const accepted = readInputTurn.get(sessionId, id);
                                    return current?.turn === 'completed' && current.turnId !== previous
                                        && accepted?.turnStartWitnessId === current.turnId && await providerStarts(text) === 1;
                                });
                            await waitForTurn(nextInputId, nextMessage, previousTurn);
                            expect(await providerStarts(message), 'native starts after Stop acknowledgement').toBe(0);
                            const stopped = readInputTurn.get(sessionId, localId);
                            expect(stopped?.acceptedTurnId ?? null).toBeNull();
                            expect(stopped?.turnStartWitnessId ?? null).toBeNull();

                            if (options.doubleStop) {
                                const lastTurn = readSession.get(sessionId)?.turnId;
                                const sentAgainId = await send(sessionId, message);
                                expect(sentAgainId).not.toBe(localId);
                                await waitForTurn(sentAgainId, message, lastTurn);
                                expect(readPending.get(sessionId, localId)?.state).toBe('blocked');
                            }
                            expect(readSession.get(sessionId)?.active, 'Session still active').toBe(1);
                            await options.survivor?.();
                        } finally {
                            page.close();
                        }
                    } finally {
                        expectedClaim = undefined;
                        release.resolve();
                    }
                };

                const { sessionId } = await spawn();
                await send(sessionId, 'INITIAL_TURN');
                await until('first turn completed', () => readSession.get(sessionId)?.turn === 'completed');
                const { runId } = ExecutionRunStartResponseSchema.parse(await act('execution.run.start', {
                    sessionId, intent: 'agent', backendTarget: agentTarget, instructions: holdBackground, permissionMode: 'read_only',
                    retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', localInputId: randomUUID(),
                }));
                await until('background Run has reached the provider', async () => await providerStarts(holdBackground) === 1);
                const runStatus = async () => ExecutionRunGetResponseSchema.parse(
                    await act('execution.run.get', { sessionId, runId })).run.status;
                expect(await runStatus()).toBe('running');

                const failures: Error[] = [];
                try {
                    await cancelClaim({ sessionId, message: warmMessage, survivor: async () => {
                        expect(await runStatus(), 'background Run still running').toBe('running');
                    } });
                } catch (error) {
                    failures.push(new Error(`Running Session: ${String(error)}`, { cause: error }));
                } finally {
                    await writeFile(backgroundRelease, '');
                }

                const { sessionId: coldSessionId } = await spawn();
                await act('session.stop', { sessionId: coldSessionId });
                await until('cold Session detached', () => readSession.get(coldSessionId)?.active === 0);
                try {
                    await cancelClaim({ sessionId: coldSessionId, message: coldMessage, doubleStop: true });
                } catch (error) {
                    failures.push(new Error(`Cold attach: ${String(error)}`, { cause: error }));
                }
                try {
                    await cancelClaim({ message: firstMessage });
                } catch (error) {
                    failures.push(new Error(`First input: ${String(error)}`, { cause: error }));
                }
                if (failures.length) throw new AggregateError(failures, failures.map(failure => failure.message).join('\n'));
            });
        } finally {
            db.close();
        }
    } finally {
        try {
            await home.stop();
        } finally {
            gate.close();
        }
    }
}, 420_000);
