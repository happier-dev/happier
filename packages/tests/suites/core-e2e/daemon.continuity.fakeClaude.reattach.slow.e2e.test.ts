import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createTestAuth } from '../../src/testkit/auth';
import { startHttpRequestRecordingProxy, type HttpRequestRecordingProxy } from '../../src/testkit/httpRequestRecordingProxy';
import { fetchMachineIdentity } from '../../src/testkit/machineIdentity';
import { readDaemonState, replaceTestDaemonWithoutStoppingSessions, startTestDaemon, stopDaemonFromHomeDir, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { fakeClaudeFixturePath, waitForFakeClaudeInvocation } from '../../src/testkit/fakeClaude';
import { inspectOwnedProcess } from '../../src/testkit/process/processOwnershipLease';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { runLoggedCommandWithOutcome } from '../../src/testkit/process/spawnProcess';
import { waitFor } from '../../src/testkit/timing';
import { readDecryptedSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';
import { enqueueSessionPromptForScenario, waitForAssistantMessageContaining } from '../../src/testkit/providers/scenarios/sessionRuntime';

const run = createRunDirs({ runLabel: 'core' });

type FakeClaudeLogEntry = {
    type?: unknown;
    mode?: unknown;
};

function parseJsonl(raw: string): FakeClaudeLogEntry[] {
    return raw
        .split('\n')
        .map((line: string) => line.trim())
        .filter(Boolean)
        .flatMap((line: string) => {
            try {
                return [JSON.parse(line) as FakeClaudeLogEntry];
            } catch {
                return [];
            }
        });
}

async function readSdkInvocationCount(logPath: string): Promise<number> {
    const raw = await readFile(logPath, 'utf8').catch(() => '');
    return parseJsonl(raw).filter((entry: FakeClaudeLogEntry) => entry.type === 'invocation' && entry.mode === 'sdk').length;
}

function expectPidAlive(pid: number): void {
    expect(typeof pid).toBe('number');
    expect(pid).toBeGreaterThan(0);
    try {
        process.kill(pid, 0);
    } catch (error) {
        throw new Error(`Expected PID ${pid} to still be alive: ${error instanceof Error ? error.message : String(error)}`);
    }
}

describe('core e2e: daemon continuity reattaches the existing fake Claude session without provider restart', () => {
    let server: StartedServer | null = null;
    let daemon: StartedDaemon | null = null;
    let retiredDaemon: StartedDaemon | null = null;
    let daemonHomeDir: string | null = null;
    let recoveryProxy: HttpRequestRecordingProxy | null = null;
    let releaseRecovery: (() => void) | null = null;

    afterEach(async () => {
        releaseRecovery?.();
        releaseRecovery = null;
        const cleanupErrors: Error[] = [];
        await daemon?.stop().catch((error: unknown) => {
            cleanupErrors.push(error instanceof Error ? error : new Error(String(error)));
        });
        daemon = null;
        await retiredDaemon?.proc.stop().catch((error: unknown) => {
            cleanupErrors.push(error instanceof Error ? error : new Error(String(error)));
        });
        retiredDaemon = null;
        if (daemonHomeDir) {
            await stopDaemonFromHomeDir(daemonHomeDir).catch(() => {});
            daemonHomeDir = null;
        }
        await server?.stop().catch(() => {});
        server = null;
        await recoveryProxy?.stop();
        recoveryProxy = null;
        if (cleanupErrors.length === 1) throw cleanupErrors[0];
        if (cleanupErrors.length > 1) throw new AggregateError(cleanupErrors, 'Daemon reattach teardown failed');
    });

    afterAll(async () => {
        releaseRecovery?.();
        await recoveryProxy?.stop();
        if (daemonHomeDir) {
            await stopDaemonFromHomeDir(daemonHomeDir).catch(() => {});
        }
        await daemon?.stop().catch(() => {});
        await retiredDaemon?.proc.stop().catch(() => {});
        await server?.stop().catch(() => {});
    });

    it('keeps the same fake Claude session id and does not spawn a new provider process after daemon restart', async () => {
        const testDir = run.testDir(`daemon-continuity-${randomUUID()}`);
        server = await startServerLight({ testDir, dbProvider: 'sqlite' });
        const auth = await createTestAuth(server.baseUrl);
        let blockedRecoveryPath: string | null = null;
        let blockedRecoveryStarted = false;
        let releaseRecoveryRequest: () => void = () => undefined;
        const recoveryGate = new Promise<void>(resolveGate => { releaseRecoveryRequest = resolveGate; });
        releaseRecovery = releaseRecoveryRequest;
        recoveryProxy = await startHttpRequestRecordingProxy({
            targetBaseUrl: server.baseUrl,
            delayRequestMs: async request => {
                if (request.method === 'GET' && request.path === blockedRecoveryPath) {
                    blockedRecoveryStarted = true;
                    await recoveryGate;
                }
                return 0;
            },
        });
        const daemonServerUrl = recoveryProxy.baseUrl;

        daemonHomeDir = resolve(join(testDir, 'daemon-home'));
        const workspaceDir = resolve(join(testDir, 'workspace'));
        await mkdir(daemonHomeDir, { recursive: true });
        await mkdir(workspaceDir, { recursive: true });

        const { machineId } = await seedCliAuthForTestAccount({ cliHome: daemonHomeDir, serverUrl: daemonServerUrl, auth, mode: 'legacy' });

        const fakeClaudePath = fakeClaudeFixturePath();
        const fakeLogPath = resolve(join(testDir, 'fake-claude.jsonl'));
        const daemonEnv = {
            ...process.env,
            CI: '1',
            HOME: daemonHomeDir,
            HAPPIER_E2E_CLI_SNAPSHOT_NODE_MODULES_MODE: '',
            HAPPIER_VARIANT: 'dev',
            HAPPIER_DISABLE_CAFFEINATE: '1',
            HAPPIER_HOME_DIR: daemonHomeDir,
            HAPPIER_SERVER_URL: daemonServerUrl,
            HAPPIER_WEBAPP_URL: server.baseUrl,
            HAPPIER_CLAUDE_PATH: fakeClaudePath,
            HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeLogPath,
            HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
        };

        const launch = await resolveCliTestLaunchSpec({ testDir, env: daemonEnv }, { preferSourceEntrypoint: true });
        daemon = await startTestDaemon({
            testDir,
            happyHomeDir: daemonHomeDir,
            env: daemonEnv,
            cliLaunchSpec: launch,
            cleanupDescendantsOnExit: false,
        });
        const originalDaemonPid = daemon.state.pid;

        const spawnRes = await daemonControlPostJson({
            port: daemon.state.httpPort,
            path: '/spawn-session',
            controlToken: daemon.state.controlToken,
            body: {
                directory: workspaceDir,
                backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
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

        const serverBaseUrl = server.baseUrl;
        const readSession = () => readDecryptedSessionMetadataV2({
            baseUrl: serverBaseUrl,
            token: auth.token,
            sessionId,
            credentials: {
                token: auth.token,
                encryption: { type: 'legacy', secret: auth.accountSigningSeed },
            },
        });
        const { selectedSecret: secret, selectedUsesDataKeyVariant } = await readSession();
        if (!secret || !selectedUsesDataKeyVariant) throw new Error('Expected the committed Session content key');

        const firstPrompt = `DAEMON_CONTINUITY_FIRST_${randomUUID()}`;
        await enqueueSessionPromptForScenario({
            baseUrl: server.baseUrl,
            token: auth.token,
            sessionId,
            secret,
            encryptionVariant: 'dataKey',
            text: firstPrompt,
        });

        const firstSdkInvocation = await waitForFakeClaudeInvocation(fakeLogPath, (invocation) => invocation.mode === 'sdk', { timeoutMs: 60_000 });
        await waitForAssistantMessageContaining({
            baseUrl: server.baseUrl,
            token: auth.token,
            sessionId,
            secret,
            encryptionVariant: 'dataKey',
            requiredSubstring: 'FAKE_CLAUDE_OK_1',
            timeoutMs: 120_000,
        });

        const claudeSessionIdBefore = (await readSession()).metadata.claudeSessionId;
        expect(typeof claudeSessionIdBefore).toBe('string');
        expect(claudeSessionIdBefore).toBeTruthy();
        expect(await readSdkInvocationCount(fakeLogPath)).toBe(1);
        const firstSdkPid = firstSdkInvocation.pid;
        if (typeof firstSdkPid !== 'number') {
            throw new Error('Expected fake Claude SDK invocation to record a numeric PID');
        }
        expectPidAlive(firstSdkPid);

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
        const originalTrackedPid = originalDaemonSession?.pid;
        if (typeof originalTrackedPid !== 'number') {
            throw new Error('Expected daemon /list to expose the original tracked session PID');
        }
        expect(originalTrackedPid).toBeGreaterThan(0);

        const host = inspectOwnedProcess(originalTrackedPid);
        expect(host.ok && host.command).toContain('session-host');
        if (!host.ok) throw new Error('Expected the original shared Session host process');
        console.info('Session host before restart', { pid: originalTrackedPid, startedAt: host.startTime });
        const secondSession = await daemonControlPostJson({
            port: daemon.state.httpPort,
            path: '/spawn-session',
            controlToken: daemon.state.controlToken,
            body: {
                directory: workspaceDir,
                backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                terminal: { mode: 'plain' },
                environmentVariables: daemonEnv,
            },
        });
        expect(secondSession.status).toBe(200);
        expect(secondSession.data).toMatchObject({ success: true, sessionId: expect.any(String) });
        expect(secondSession.data.sessionId).not.toBe(sessionId);

        blockedRecoveryPath = `/v1/access-keys/${encodeURIComponent(sessionId)}/${encodeURIComponent(machineId)}`;
        const restartedDaemonState = await replaceTestDaemonWithoutStoppingSessions({
            testDir,
            happyHomeDir: daemonHomeDir,
            env: daemonEnv,
            cliLaunchSpec: launch,
            originalDaemon: daemon,
        });
        retiredDaemon = daemon;
        daemon = restartedDaemonState;
        expect(restartedDaemonState.state.pid).not.toBe(originalDaemonPid);
        await waitFor(() => blockedRecoveryStarted, { timeoutMs: 30_000 });
        const heartbeatAfter = Date.now();
        await waitFor(async () => {
            const machine = await fetchMachineIdentity({ baseUrl: server!.baseUrl, token: auth.token, machineId });
            return machine.active === true && typeof machine.activeAt === 'number' && machine.activeAt >= heartbeatAfter;
        }, { timeoutMs: 30_000, context: 'replacement daemon remains online while recovered-session access binding is blocked' });
        expect(recoveryProxy.entries().some(request => request.path === blockedRecoveryPath && request.endedAtMs === null)).toBe(true);
        blockedRecoveryPath = null;
        releaseRecoveryRequest();
        releaseRecovery = null;
        expect(await readDaemonState(daemonHomeDir)).toEqual(expect.objectContaining({
            pid: restartedDaemonState.state.pid,
            httpPort: restartedDaemonState.state.httpPort,
        }));

        await waitFor(async () => {
            const listed = await daemonControlPostJson({
                port: restartedDaemonState.state.httpPort,
                path: '/list',
                controlToken: restartedDaemonState.state.controlToken,
            });
            expect(listed.status).toBe(200);
            expect(Array.isArray(listed.data.children)).toBe(true);
            expect(listed.data.children).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        happySessionId: sessionId,
                        startedBy: 'daemon',
                        pid: originalTrackedPid,
                    }),
                    expect.objectContaining({ happySessionId: secondSession.data.sessionId, pid: originalTrackedPid }),
                ]),
            );
            return true;
        }, { timeoutMs: 30_000 });
        expectPidAlive(firstSdkPid);

        const secondPrompt = `DAEMON_CONTINUITY_SECOND_${randomUUID()}`;
        await enqueueSessionPromptForScenario({
            baseUrl: server.baseUrl,
            token: auth.token,
            sessionId,
            secret,
            encryptionVariant: 'dataKey',
            text: secondPrompt,
        });

        await waitForAssistantMessageContaining({
            baseUrl: server.baseUrl,
            token: auth.token,
            sessionId,
            secret,
            encryptionVariant: 'dataKey',
            requiredSubstring: 'FAKE_CLAUDE_OK_2',
            timeoutMs: 120_000,
        });

        await waitFor(async () => {
            expect(await readSdkInvocationCount(fakeLogPath)).toBe(1);
            expect((await readSession()).metadata.claudeSessionId).toBe(claudeSessionIdBefore);
            return true;
        }, { timeoutMs: 30_000 });

        const stdoutPath = join(testDir, 'stop-kill-sessions.stdout.log');
        const stderrPath = join(testDir, 'stop-kill-sessions.stderr.log');
        const outcome = await runLoggedCommandWithOutcome({
            command: launch.command, args: [...launch.args, 'daemon', 'stop', '--kill-sessions'],
            cwd: launch.cwd ?? workspaceDir, env: { ...daemonEnv, ...launch.env }, stdoutPath, stderrPath,
        });
        console.info('Daemon stop after restart', {
            originalDaemonPid, replacementDaemonPid: restartedDaemonState.state.pid, hostPid: originalTrackedPid,
            stdout: await readFile(stdoutPath, 'utf8'), stderr: await readFile(stderrPath, 'utf8'),
        });
        expect(outcome).toMatchObject({ exitCode: 0 });
        await waitFor(async () => {
            expect(inspectOwnedProcess(originalTrackedPid)).toEqual({ ok: false, reason: 'not_found' });
            expect(inspectOwnedProcess(restartedDaemonState.state.pid)).toEqual({ ok: false, reason: 'not_found' });
            expect(inspectOwnedProcess(firstSdkPid)).toEqual({ ok: false, reason: 'not_found' });
            return true;
        }, { timeoutMs: 30_000, context: 'shared host, daemon and provider exit after daemon stop --kill-sessions' });
    }, 240_000);
});
