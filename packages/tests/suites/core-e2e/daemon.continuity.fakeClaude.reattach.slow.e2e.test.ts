import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createTestAuth } from '../../src/testkit/auth';
import { startHttpRequestRecordingProxy, type HttpRequestRecordingProxy } from '../../src/testkit/httpRequestRecordingProxy';
import { fetchMachineIdentity } from '../../src/testkit/machineIdentity';
import { readDaemonState, replaceTestDaemonWithoutStoppingSessions, startTestDaemon, stopDaemonFromHomeDir, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { seedCliAuthForServer } from '../../src/testkit/cliAuth';
import { fakeClaudeFixturePath, waitForFakeClaudeInvocation } from '../../src/testkit/fakeClaude';
import { waitFor } from '../../src/testkit/timing';
import { enqueueSessionPromptForScenario, waitForAssistantMessageContaining } from '../../src/testkit/providers/scenarios/sessionRuntime';
import { assertPidAlive, readFakeClaudeSdkInvocationCount, readFakeClaudeSessionId } from '../../src/testkit/providers/fakeClaudeContinuity';

const run = createRunDirs({ runLabel: 'core' });

describe('core e2e: daemon continuity reattaches the existing fake Claude session without provider restart', () => {
    let server: StartedServer | null = null;
    let daemon: StartedDaemon | null = null;
    let daemonHomeDir: string | null = null;
    let recoveryProxy: HttpRequestRecordingProxy | null = null;
    let releaseRecovery: (() => void) | null = null;

    afterEach(async () => {
        releaseRecovery?.();
        releaseRecovery = null;
        if (daemonHomeDir) {
            await stopDaemonFromHomeDir(daemonHomeDir).catch(() => {});
            daemonHomeDir = null;
        }
        await daemon?.stop().catch(() => {});
        daemon = null;
        await server?.stop().catch(() => {});
        server = null;
        await recoveryProxy?.stop();
        recoveryProxy = null;
    });

    afterAll(async () => {
        releaseRecovery?.();
        await recoveryProxy?.stop();
        if (daemonHomeDir) {
            await stopDaemonFromHomeDir(daemonHomeDir).catch(() => {});
        }
        await daemon?.stop().catch(() => {});
        await server?.stop().catch(() => {});
    });

    it('keeps the same fake Claude session id and does not spawn a new provider process after daemon restart', async () => {
        const testDir = run.testDir(`daemon-continuity-${randomUUID()}`);
        server = await startServerLight({ testDir, dbProvider: 'sqlite' });
        const auth = await createTestAuth(server.baseUrl);
        let blockedRecoveryPath: string | null = null;
        let blockedRecoveryStartedAt: number | null = null;
        let releaseRecoveryRequest: () => void = () => undefined;
        const recoveryRequestGate = new Promise<void>((resolveGate) => { releaseRecoveryRequest = resolveGate; });
        releaseRecovery = releaseRecoveryRequest;
        recoveryProxy = await startHttpRequestRecordingProxy({
            targetBaseUrl: server.baseUrl,
            delayRequestMs: async (request) => {
                if (request.method === 'GET' && request.path === blockedRecoveryPath) {
                    blockedRecoveryStartedAt ??= request.startedAtMs;
                    await recoveryRequestGate;
                }
                return 0;
            },
        });
        const daemonServerUrl = recoveryProxy.baseUrl;

        daemonHomeDir = resolve(join(testDir, 'daemon-home'));
        const workspaceDir = resolve(join(testDir, 'workspace'));
        await mkdir(daemonHomeDir, { recursive: true });
        await mkdir(workspaceDir, { recursive: true });

        const secret = Uint8Array.from(randomBytes(32));
        const { machineId } = await seedCliAuthForServer({ cliHome: daemonHomeDir, serverUrl: daemonServerUrl, token: auth.token, secret });

        const fakeClaudePath = fakeClaudeFixturePath();
        const fakeLogPath = resolve(join(testDir, 'fake-claude.jsonl'));
        const daemonEnv = {
            ...process.env,
            CI: '1',
            HAPPIER_VARIANT: 'dev',
            HAPPIER_DISABLE_CAFFEINATE: '1',
            HAPPIER_HOME_DIR: daemonHomeDir,
            HAPPIER_SERVER_URL: daemonServerUrl,
            HAPPIER_WEBAPP_URL: server.baseUrl,
            HAPPIER_CLAUDE_PATH: fakeClaudePath,
            HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeLogPath,
            HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
        };

        daemon = await startTestDaemon({
            testDir,
            happyHomeDir: daemonHomeDir,
            env: daemonEnv,
            cleanupDescendantsOnExit: false,
        });
        const originalDaemonPid = daemon.state.pid;

        const spawnRes = await daemonControlPostJson({
            port: daemon.state.httpPort,
            path: '/spawn-session',
            controlToken: daemon.state.controlToken,
            body: {
                directory: workspaceDir,
                terminal: { mode: 'plain' },
                environmentVariables: daemonEnv,
            },
        });
        expect(spawnRes.status).toBe(200);
        expect(spawnRes.data.success).toBe(true);
        const sessionId = spawnRes.data.sessionId;
        expect(typeof sessionId).toBe('string');
        if (typeof sessionId !== 'string' || sessionId.length === 0) {
            throw new Error('Missing sessionId from daemon spawn-session');
        }

        const firstPrompt = `DAEMON_CONTINUITY_FIRST_${randomUUID()}`;
        await enqueueSessionPromptForScenario({
            baseUrl: server.baseUrl,
            token: auth.token,
            sessionId,
            secret,
            text: firstPrompt,
        });

        const firstSdkInvocation = await waitForFakeClaudeInvocation(fakeLogPath, (invocation) => invocation.mode === 'sdk', { timeoutMs: 60_000 });
        await waitForAssistantMessageContaining({
            baseUrl: server.baseUrl,
            token: auth.token,
            sessionId,
            secret,
            requiredSubstring: 'FAKE_CLAUDE_OK_1',
            timeoutMs: 120_000,
        });

        const claudeSessionIdBefore = await readFakeClaudeSessionId({
            baseUrl: server.baseUrl,
            token: auth.token,
            sessionId,
            secret,
        });
        expect(typeof claudeSessionIdBefore).toBe('string');
        expect(claudeSessionIdBefore).toBeTruthy();
        expect(await readFakeClaudeSdkInvocationCount(fakeLogPath)).toBe(1);
        const firstSdkPid = firstSdkInvocation.pid;
        if (typeof firstSdkPid !== 'number') {
            throw new Error('Expected fake Claude SDK invocation to record a numeric PID');
        }
        assertPidAlive(firstSdkPid);

        const listedBeforeRestart = await daemonControlPostJson({
            port: daemon.state.httpPort,
            path: '/list',
            controlToken: daemon.state.controlToken,
        });
        expect(listedBeforeRestart.status).toBe(200);
        const originalDaemonSession = listedBeforeRestart.data.children.find((child: { happySessionId?: string }) => child.happySessionId === sessionId);
        expect(originalDaemonSession).toEqual(expect.objectContaining({
            happySessionId: sessionId,
            startedBy: 'daemon',
        }));
        const originalRunnerPid = originalDaemonSession?.pid;
        if (typeof originalRunnerPid !== 'number') {
            throw new Error('Expected daemon /list to expose the original runner PID');
        }
        expect(originalRunnerPid).toBeGreaterThan(0);

        recoveryProxy.clear();
        blockedRecoveryPath = `/v1/access-keys/${encodeURIComponent(sessionId)}/${encodeURIComponent(machineId)}`;
        const restartedDaemonState = await replaceTestDaemonWithoutStoppingSessions({
            testDir,
            happyHomeDir: daemonHomeDir,
            env: daemonEnv,
            originalDaemon: daemon,
        });
        expect(restartedDaemonState.pid).not.toBe(originalDaemonPid);
        await waitFor(() => blockedRecoveryStartedAt !== null, {
            timeoutMs: 30_000,
            context: 'reattached session machine-access recovery reaches the network boundary',
        });
        // The old daemon has exited. Require a new heartbeat while recovery is
        // still blocked, rather than accepting its retained active flag.
        // Heartbeats come every 20 s; the server stores one once the last is over 30 s old, in 5 s batches.
        const heartbeatAfter = Date.now();
        await waitFor(async () => {
            const machine = await fetchMachineIdentity({ baseUrl: server!.baseUrl, token: auth.token, machineId });
            return machine.active === true && typeof machine.activeAt === 'number' && machine.activeAt >= heartbeatAfter;
        }, { timeoutMs: 60_000, context: 'replacement daemon heartbeats before recovered-session access binding settles' });
        expect(recoveryProxy.entries().some((request) => request.path === blockedRecoveryPath && request.endedAtMs === null)).toBe(true);
        blockedRecoveryPath = null;
        releaseRecoveryRequest();
        releaseRecovery = null;
        expect(await readDaemonState(daemonHomeDir)).toEqual(expect.objectContaining({
            pid: restartedDaemonState.pid,
            httpPort: restartedDaemonState.httpPort,
        }));

        await waitFor(async () => {
            const listed = await daemonControlPostJson({
                port: restartedDaemonState.httpPort,
                path: '/list',
                controlToken: restartedDaemonState.controlToken,
            });
            expect(listed.status).toBe(200);
            expect(Array.isArray(listed.data.children)).toBe(true);
            expect(listed.data.children).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        happySessionId: sessionId,
                        startedBy: 'daemon',
                        pid: originalRunnerPid,
                    }),
                ]),
            );
            return true;
        }, { timeoutMs: 30_000 });
        assertPidAlive(firstSdkPid);

        const secondPrompt = `DAEMON_CONTINUITY_SECOND_${randomUUID()}`;
        await enqueueSessionPromptForScenario({
            baseUrl: server.baseUrl,
            token: auth.token,
            sessionId,
            secret,
            text: secondPrompt,
        });

        await waitForAssistantMessageContaining({
            baseUrl: server.baseUrl,
            token: auth.token,
            sessionId,
            secret,
            requiredSubstring: 'FAKE_CLAUDE_OK_2',
            timeoutMs: 120_000,
        });

        await waitFor(async () => {
            expect(await readFakeClaudeSdkInvocationCount(fakeLogPath)).toBe(1);
            const activeServer = server;
            if (!activeServer) {
                throw new Error('Expected server to be running for final daemon continuity assertion');
            }
            expect(
                await readFakeClaudeSessionId({
                    baseUrl: activeServer.baseUrl,
                    token: auth.token,
                    sessionId,
                    secret,
                }),
            ).toBe(claudeSessionIdBefore);
            return true;
        }, { timeoutMs: 30_000 });
    }, 240_000);
});
