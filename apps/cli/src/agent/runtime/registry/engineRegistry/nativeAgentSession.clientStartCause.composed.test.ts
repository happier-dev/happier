import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { RequestError } from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';
import { resolveSessionHolderExecutablePath } from '@happier-dev/iroh-native/node';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createStablePluginExecService, issueAgentNativeLaunchQualifierForHost } from '@/plugins/runtime/invocation/services/exec';
import { SESSION_RUNTIME_ISSUE_PREVIEW_MAX_LENGTH } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { spawnSupervisedPluginProcess } from '@/plugins/runtime/exec/processSupervisor';
import { prepareTargetAgentLaunch } from '@/subprocess/supervision/sessionTargetRelay';
import type { SessionHolderTarget } from '@/subprocess/supervision/sessionHolder';
import { awaitTrackedRunnerAgentSessionOpen } from '@/daemon/agentRuntime/runnerAgentSessionOpenAttestation';
import { AgentRuntimeDaemonServiceSessionOpenAttestationV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '@/daemon/types';
import { AcpBackend } from '@/agent/acp/AcpBackend';
import { createAcpTestTransportHandler } from '@/agent/acp/testkit/subprocessHarness';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { createRuntimeFailureTranscriptProjector } from '@/agent/runtime/session/transcripts/runtimeFailureTranscript';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { readWorkflowSessionStartupError } from '@/daemon/workflows/workflowSessionStartupFailure';
import { WorkflowSessionCompositionError } from '@/daemon/workflows/workflowConversation';
import { projectWorkflowRuntimeIssueFact } from '@/daemon/workflows/production';
import { createSessionStartupProjectSpawn } from '@/session/actions/lifecycle/sessionStartupProjectOperation';
import { createExternalContributionFixtures, createLease, createNativeAgentRuntimeSessionPlanFixture,
    createNativeSessionClientTestPort, createSessionHostServiceOwners } from './nativeAgentSession.composed.testkit';

const holderExecutable = resolveSessionHolderExecutablePath();

describe.skipIf(process.platform === 'win32')('placed client-start failure cause', () => {
    it.each(['ENOENT', 'EACCES', 'exit', 'refusal', 'acp-exit', 'held-acp-exit', 'held-acp-exit-with-inherited-stderr'] as const)('retains a real holder %s through native open, observation and retirement', async errno => {
        // A missing artifact must fail this fixture, rather than silently skip its proof.
        expect(holderExecutable).toBeTruthy();
        const directory = await mkdtemp('/tmp/mach04-');
        const binary = join(directory, 'mach04-agent');
        if (errno === 'EACCES') await writeFile(binary, '#!/bin/sh\nexit 0\n', { mode: 0o600 });
        const acpStderr = 'AFTERNOON-2 fixture exited deliberately';
        const inheritedStderr = errno === 'held-acp-exit-with-inherited-stderr';
        const heldAcp = errno === 'held-acp-exit' || inheritedStderr;
        const acpExit = errno === 'acp-exit' || heldAcp;
        const descendantPidPath = join(directory, 'stderr-holder.pid');
        const holdStderr = inheritedStderr
            ? `sleep 60 </dev/null >/dev/null &\nprintf '%s\\n' "$!" > "$PWD/stderr-holder.pid"\n`
            : '';
        const environment = createEnvKeyScope(['HAPPIER_SUBPROCESS_ARTIFACTS_ENABLED', 'HAPPIER_DEBUG_ARTIFACTS_DIR']);
        if (acpExit) {
            await writeFile(binary, `#!/bin/sh\nprintf '%s\\n' '${acpStderr}' >&2\n${holdStderr}exit 23\n`, { mode: 0o700 });
            environment.patch({ HAPPIER_SUBPROCESS_ARTIFACTS_ENABLED: '1',
                HAPPIER_DEBUG_ARTIFACTS_DIR: join(directory, 'artifacts') });
        }
        const target: SessionHolderTarget = {
            id: 'mach04-target', holderPath: holderExecutable!, socketDirectory: directory,
            // Only the remote provider transport is replaced by local OS operations.
            exec: command => new Promise((resolve, reject) => {
                const child = spawn('sh', ['-c', command], { stdio: ['ignore', 'pipe', 'pipe'] });
                let stdout = ''; let stderr = '';
                child.stdout.on('data', chunk => { stdout += String(chunk); });
                child.stderr.on('data', chunk => { stderr += String(chunk); });
                child.once('error', reject);
                child.once('close', status => resolve({ status: status ?? 1, stdout, stderr }));
            }),
            openChannel: argv => {
                const child = spawn(argv[0]!, argv.slice(1), { stdio: ['pipe', 'pipe', 'ignore'] });
                const channel = Duplex.from({ readable: child.stdout!, writable: child.stdin! });
                child.once('close', () => channel.destroy());
                return channel;
            },
            prepareLaunch: async request => prepareTargetAgentLaunch({
                executables: { 'fixture-agent': binary }, env: { MACH04_SECRET: 'mach04-private-env-value' },
                runtimeHome: directory, workspace: { hostRoot: directory, targetRoot: directory },
            }, request),
        };
        const sessionId = 'mach04-startup';
        const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(process.pid),
            startedBy: 'daemon', pid: process.pid, happySessionId: sessionId,
            agentRuntimeDaemonServiceAuthorityFilePath: join(directory, 'authority') };
        let sessions = [tracked];
        let retired = false;
        const contributions = createExternalContributionFixtures('mach04-fixture');
        let nativeFailure: unknown;
        const plan = await createNativeAgentRuntimeSessionPlanFixture({
            runtime: { sessions: { open: async () => {
                if (errno === 'refusal') {
                    // What an ACP Agent without a model provider answers to session/new.
                    nativeFailure = new RequestError(-32603, 'Internal error',
                        'Configuration value not found: GOOSE_PROVIDER token=mach04-private-env-value');
                    throw nativeFailure;
                }
                if (acpExit) {
                    const backend = new AcpBackend({ agentName: 'mach04-fixture', cwd: directory,
                        command: binary, transportHandler: createAcpTestTransportHandler(),
                        ...(heldAcp ? { hostFinalizedLaunch: true, sessionHolderRole: 'primary',
                            sessionHolderTranscriptCredit: true } : {}),
                    });
                    try {
                        await backend.startSession();
                        throw new Error('The exited program unexpectedly initialized');
                    } finally {
                        await backend.dispose();
                    }
                }
                if (errno === 'exit') {
                    const launch = prepareTargetAgentLaunch({ executables: { 'fixture-agent': process.execPath },
                        env: { MACH04_SECRET: 'mach04-private-env-value' },
                        workspace: { hostRoot: directory, targetRoot: directory },
                    }, { command: 'fixture-agent', args: ['-e',
                        'process.stderr.write("diagnostic token=" + process.env.MACH04_SECRET + " " + "x".repeat(8000), () => process.exit(23))'], cwd: directory });
                    const exec = createStablePluginExecService({ environment: launch.env as Record<string, string>,
                        signal: new AbortController().signal, isOccurrenceCurrent: () => true,
                        prepareAgentNativeLaunch: async () => {},
                        resolveExecutable: async () => ({ command: launch.command }), resolvePath: async () => directory });
                    const client = await exec.clients.spawn({ kind: 'jsonRpc', launch: {
                        executable: { kind: 'systemTool', id: 'fixture.agent' }, args: [...launch.args],
                    } }, { nativeLaunch: issueAgentNativeLaunchQualifierForHost(exec) });
                    try { await client.client.request('initialize'); }
                    catch (error) { nativeFailure = error; throw error; }
                    finally { await client.dispose(); }
                    throw new Error('The exited binary unexpectedly initialized');
                }
                const supervised = spawnSupervisedPluginProcess({ command: 'fixture-agent', args: [], cwd: directory,
                    sessionHolder: { kind: 'spawn', executablePath: holderExecutable!,
                        socketPath: join(directory, 'agent.sock'), role: 'primary', target } });
                try {
                    await new Promise<void>((resolve, reject) => {
                        supervised.child.once('spawn', resolve);
                        supervised.child.once('error', reject);
                    });
                    throw new Error('The invalid binary unexpectedly started');
                } catch (error) { nativeFailure = error; throw error; }
                finally { await supervised.handle.wait(); }
            } } },
            lease: createLease('mach04-fixture'), backend: contributions.backend, agent: contributions.agent,
            createSessionHostServiceOwners, createInvocationServices: async () => createUnavailablePluginServices(),
            attestSessionOpen: async input => {
                if (input.phase === 'refused') tracked.agentRuntimeDaemonServiceSessionOpenAttestation =
                    AgentRuntimeDaemonServiceSessionOpenAttestationV1Schema.parse({
                        request: input.request, providerSessionId: input.providerSessionId, failure: input.failure });
            },
            sessionInput: buildPluginSessionBindingInput({ credentials: {
                token: 'fixture-token', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
                directory, backendTarget: { kind: 'backend', backendId: 'mach04-fixture' } }),
        });
        const storedSessionRows: unknown[] = [];
        const session = {
            sessionId,
            enqueueAgentMessageCommitted: async (_provider: unknown, body: unknown, options: { meta?: unknown }) => {
                storedSessionRows.push({ body, meta: options.meta });
                return { persisted: true, delivered: true, committedSequence: storedSessionRows.length };
            },
            enqueueSessionTurnMutation: async () => {},
        };
        try {
            const start = createSessionStartupProjectSpawn({ context: undefined,
                spawnSession: async () => {
                    const opening = plan.config.createSessionRuntime({ directory, metadata: {}, machineId: 'mach04-machine',
                        session: createNativeSessionClientTestPort(sessionId), transcriptSession: {}, messageBuffer: {},
                        mcpServers: {}, permissionHandler: {}, getPermissionMode: () => 'default',
                        setThinking: () => undefined, memoryRecallGuidanceEnabled: false,
                    } as never);
                    if (acpExit) {
                        const failure = await opening.then(() => { throw new Error('Expected the Agent to fail'); }, error => error);
                        const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: 'client_start', error: failure });
                        const projectFailure = createRuntimeFailureTranscriptProjector({
                            provider: 'codex', providerName: 'Fixture Agent', session,
                        });
                        const lifecycle = createSessionTurnLifecycle({ session,
                            onAcceptedTurnFailure: async (event, accepted) => { await projectFailure(event, { issue: accepted }); },
                        });
                        await lifecycle.failTurn({ issue, allocateWhenIdle: true });
                    } else {
                        await expect(opening).rejects.toBeDefined();
                    }
                    return { type: 'success', sessionId };
                },
                awaitAgentSessionOpen: input => awaitTrackedRunnerAgentSessionOpen({ ...input,
                    getTrackedSessions: () => sessions, subscribeChanges: () => () => {} }),
                stopSession: async () => { retired = true; sessions = []; return true; },
            });
            const startup = start({ directory, existingSessionId: sessionId });
            if (inheritedStderr) {
                let settled = false;
                void startup.then(() => { settled = true; }, () => { settled = true; });
                let descendantPid: number | undefined;
                try {
                    await expect.poll(async () => {
                        descendantPid = Number(await readFile(descendantPidPath, 'utf8'));
                        return descendantPid;
                    }).toBeGreaterThan(0);
                    await expect.poll(() => settled, { timeout: 3_000 }).toBe(true);
                } finally {
                    if (descendantPid) {
                        try { process.kill(descendantPid, 'SIGKILL'); }
                        catch (error) {
                            if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error;
                        }
                    }
                    await startup;
                }
            }
            const result = await startup;
            if (acpExit) {
                expect(result.type).toBe('error');
                if (result.type !== 'error') throw new Error('Expected a failed Session startup');
                const workflowFailure = readWorkflowSessionStartupError({ version: 1, operationId: 'operation',
                    revision: 1, actionId: 'session.spawn_new', state: 'failed',
                    scope: { accountId: 'account', machineId: 'machine' }, title: 'Spawn',
                    createdAt: 1, settledAt: 2, cancellation: 'supported', result: projectSessionSpawnFailure(result) });
                if (!(workflowFailure instanceof WorkflowSessionCompositionError) || !workflowFailure.runtimeIssueV1) throw workflowFailure;
                const fact = projectWorkflowRuntimeIssueFact(workflowFailure.runtimeIssueV1, workflowFailure.message);
                // These are the protected Session transcript and Workflow step facts the App reads.
                expect.soft(storedSessionRows).toContainEqual(expect.objectContaining({
                    body: { type: 'message', message: expect.stringContaining(`process exit: Exit code: 23; recent stderr: ${acpStderr}`) },
                    meta: expect.objectContaining({ runtimeIssueHasNativeReason: true,
                        runtimeIssueV1: expect.objectContaining({ code: 'agent_startup_transport_failed',
                            failureCause: expect.objectContaining({ providerErrorCode: 23 }) }) }),
                }));
                expect.soft(fact.reasonMessage).toContain(`process exit: Exit code: 23; recent stderr: ${acpStderr}`);
                expect(fact.runtimeIssueV1).toMatchObject({ code: 'agent_startup_transport_failed',
                    failureCause: { providerErrorCode: 23 } });
                expect(fact.runtimeIssueV1.failureCause).not.toHaveProperty('providerErrorMessage');
                return;
            }
            if (errno === 'refusal') {
                expect(result).toMatchObject({ type: 'error', errorMessage: expect.stringContaining('Configuration value not found: GOOSE_PROVIDER') });
                expect(JSON.stringify(result)).not.toContain('mach04-private-env-value');
                return;
            }
            expect(nativeFailure).toMatchObject(errno === 'exit'
                ? { code: 'PLUGIN_EXEC_CLIENT_EXITED' } : { code: errno, syscall: 'spawn' });
            expect(retired).toBe(true);
            expect(result).toMatchObject({ type: 'error', errorDetail: { kind: 'launch_error',
                failureCause: { phase: 'client_start', providerErrorCode: errno === 'exit' ? 'PLUGIN_EXEC_CLIENT_EXITED' : errno,
                    providerErrorMessage: expect.any(String) } } });
            if (result.type !== 'error') throw new Error('Expected projected startup error');
            expect(result.errorMessage).toContain(errno === 'exit' ? 'exit code 23' : errno);
            if (errno === 'exit' && result.errorDetail?.kind === 'launch_error') {
                expect(result.errorDetail.failureCause?.providerErrorMessage).toContain('diagnostic');
                expect(result.errorDetail.failureCause?.providerErrorMessage?.length)
                    .toBeLessThanOrEqual(SESSION_RUNTIME_ISSUE_PREVIEW_MAX_LENGTH);
            }
            expect(JSON.stringify(result)).not.toContain('mach04-private-env-value');
        } finally {
            environment.restore();
            await rm(directory, { recursive: true, force: true });
        }
    });
});
