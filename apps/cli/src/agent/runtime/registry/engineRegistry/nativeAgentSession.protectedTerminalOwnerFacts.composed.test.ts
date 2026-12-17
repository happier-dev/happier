import { spawn, type ChildProcess } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import axios from 'axios';
import nacl from 'tweetnacl';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { SessionMetadataTuplePatchSuccessV1Schema, SessionMetadataTuplePatchV1Schema } from '@happier-dev/protocol';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { configuration, reloadConfiguration } from '@/configuration';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import * as daemonHttp from '@/daemon/controlHttp';
import * as processIdentity from '@/daemon/processIdentity';
import { hashProcessCommand, writeSessionMarker } from '@/daemon/sessionRegistry';
import { resolveSessionRunnerEntrypointIdentityFromProcessCommand } from '@/daemon/sessionRunnerRuntime/resolveRunnerEntrypointIdentity';
import { createAgentRuntimeDaemonServiceAuthorityPath, publishAgentRuntimeDaemonServiceAuthority } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { createRunnerAgentProjectLaunchInvocation } from '@/daemon/agentRuntime/runnerAgentProjectLaunch';
import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { AgentRuntimeDaemonServiceRequestV1Schema, AGENT_RUNTIME_DAEMON_SERVICES_PATH } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { createRunnerAgentSessionRuntimeSource } from '@/agent/runtime/session/process/runnerAgentSessionRuntimeSource';
import { createProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/createHandler';
import { runTerminalRemoteSessionModeLoop } from '@/agent/runtime/session/loop/runTerminalRemoteSessionModeLoop';
import { createEmptyBackendExecutionSurfaces } from '@/agent/runtime/registry/engineRegistryTypes';
import { withHerdrApi } from '@/integrations/herdr/herdrApi.testkit';
import { bindRequesterSessionCredentialScope } from '@/persistence';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import { createProviderCliAttachSurface } from '@/session/attach/providerCliAttach';
import { createCurrentSessionPresentationHost } from '@/session/presentation/currentSessionPresentationService';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { decryptStoredSessionPayload, tryOpenSessionOwnerMetadata } from '@/session/transport/encryption/sessionEncryptionContext';
import { readTerminalHostAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';
import { createAccountEncryptionCurrentnessFixture, createMutableApiSessionClientFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { createNativeAgentRuntimeSessionPlan } from './nativeAgentSession';
import { createExternalContributionFixtures, createLease, createSessionHostServiceOwners } from './nativeAgentSession.composed.testkit';

const boundary = vi.hoisted(() => ({ control: null as unknown }));
// Substitute only the OS listener; retain the actual daemon startup and private dispatcher.
vi.mock('@/daemon/controlServer', async original => {
    const actual = await original<typeof import('@/daemon/controlServer')>();
    return { ...actual, startDaemonControlServer: async (input: Parameters<typeof actual.startDaemonControlServer>[0]) => {
        boundary.control = input;
        const app = actual.createDaemonControlApp(input);
        return { port: 46313, stop: async () => { await app.close(); } };
    } };
});

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); reloadConfiguration(); });

// Blocker 23: a protected runner holds only the Session key, so the terminal binding it attaches and the
// host it retires reach the owner record only through its daemon. The producers, the runner's owner-facts
// publisher, its daemon-service client and the daemon's applier are real; only Home HTTP, the runner→daemon
// HTTP transport, the runner's OS process identity, the Herdr socket and the native process are boundaries.
it.skipIf(process.platform === 'win32')('seals a protected runner\'s hosted terminal binding and its retirement through the daemon into the owner record only', async () => {
    await withHerdrApi(async api => {
        const token = `e30.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.fixture`;
        const machineKeys = nacl.box.keyPair();
        const contentRoot = nacl.randomBytes(32);
        const daemonCredentials = { token, encryption: {
            type: 'dataKey' as const, machineKey: machineKeys.secretKey, publicKey: machineKeys.publicKey, contentRoot,
        } };
        const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
        const currentness = createAccountEncryptionCurrentnessFixture({
            mode: 'e2ee', accountScopedWriteV2At: 1, settingsVersion: 1,
            contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(machineKeys.publicKey),
        });
        const settings = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
            writePolicy, kind: 'account_settings', material: { type: 'contentRoot', contentRoot },
            payload: {}, randomBytes: nacl.randomBytes,
        }) };
        const sessionId = 'project-session';
        // The runner is this source-tree CLI process, so its retained bundled Codex source is attested against it.
        const cliRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
        const runnerCommand = `${process.execPath} ${join(cliRoot, 'src/index.ts')} codex --started-by daemon`;
        const runnerEntrypoint = resolveSessionRunnerEntrypointIdentityFromProcessCommand(runnerCommand);
        if (runnerEntrypoint.status !== 'known') throw new Error('Missing the runner entrypoint identity');
        let row: ReturnType<typeof createSessionRecordFixture> | undefined;
        const fixture = await createInstalledProjectAgentDaemonFixture(
            () => boundary.control as Parameters<typeof startDaemonControlServer>[0],
            'codex', true, undefined, undefined, {
                requesterCredentials: daemonCredentials,
                machineAccess: { custodianAccountId: 'requester', role: 'manage' },
                freshRequesterCustody: true,
                runnerIdentity: () => ({ pid: process.pid, processStartTimeMs: 1,
                    processCommandHash: hashProcessCommand(runnerCommand), snapshotIdentity: runnerEntrypoint.comparableId }),
                homeServerIdentityId: 'srv_protected_terminal',
                resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: 'srv_protected_terminal' }),
                readAdditionalHttpResponse: async (url, request) => {
                    if (request?.headers?.Authorization !== `Bearer ${token}`) return undefined;
                    const path = new URL(url).pathname;
                    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
                    if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
                    if (path === '/v2/account/settings') return { status: 200, data: { content: settings, version: 1 } };
                    if (row && path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: { ...row } } };
                    return undefined;
                },
            });
        expect(fixture.sessionId).toBe(sessionId);
        const { tracked, runner, retainedAgent } = fixture;
        const authorityPath = await createAgentRuntimeDaemonServiceAuthorityPath({ happyHomeDir: fixture.f.directory,
            publicReleaseRing: configuration.publicReleaseRing });
        tracked.agentRuntimeDaemonServiceAuthorityFilePath = authorityPath;
        tracked.hostedSession = { end: async () => true, observed: Promise.resolve() };
        await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: tracked.pid, happySessionId: sessionId,
            startedBy: 'daemon', processStartTimeMs: runner.processStartTimeMs, processCommandHash: runner.processCommandHash,
            runnerAgentSourceCustodyV1: retainedAgent.sourceCustody, agentRuntimeDaemonServiceAuthorityFilePath: authorityPath });
        await publishAgentRuntimeDaemonServiceAuthority({ happyHomeDir: fixture.f.directory, publicReleaseRing: configuration.publicReleaseRing,
            path: authorityPath, sessionId, runner, retainedAgent, httpPort: 46313 });
        const readProcessIdentity = processIdentity.readProcessIdentityByPid;
        vi.spyOn(processIdentity, 'readProcessIdentityByPid').mockImplementation(async (pid, dependencies) => pid === runner.pid
            ? { pid, processStartTimeMs: runner.processStartTimeMs, command: runnerCommand }
            : await readProcessIdentity(pid, dependencies));
        // The runner→daemon HTTP transport: the request the runner's client actually sends reaches the real
        // daemon service dispatcher, including its session.open.attest handler and owner-metadata applier.
        const readDaemonHttp = daemonHttp.readDaemonControlHttpResponse;
        vi.spyOn(daemonHttp, 'readDaemonControlHttpResponse').mockImplementation(async input => {
            if (input.httpPort !== 46313 || input.path !== AGENT_RUNTIME_DAEMON_SERVICES_PATH) return await readDaemonHttp(input);
            const request = AgentRuntimeDaemonServiceRequestV1Schema.parse(input.body);
            const response = await fixture.dispatch(request.operation, request.context.executionRunSnapshotId);
            return { ok: true, status: 200, body: JSON.stringify(response) };
        });
        const source = await createRunnerAgentSessionRuntimeSource({ happyHomeDir: fixture.f.directory,
            publicReleaseRing: configuration.publicReleaseRing, authorityFilePath: authorityPath, expectedSessionId: sessionId,
            occurrenceId: 'protected-terminal-runner' });
        if (!source?.attestSessionOpen) throw new Error('Missing the runner\'s daemon-service source');
        onTestFinished(() => source.retire?.());

        // The Home row of the person's encrypted Session: Session-key shared layer plus owner-key owner layer.
        const admission = await createResourceDataKey({ credentials: daemonCredentials, mode: 'e2ee', suite: 'self', purpose: 'session' });
        if (admission.mode !== 'e2ee') throw new Error('Expected an encrypted Session key');
        const fields = buildSessionMetadataEnvelopeFields({
            credentials: daemonCredentials, writePolicy, accountEncryptionMode: 'e2ee', storedContentMode: 'e2ee',
            encryptionKey: admission.dataKey, encryptionVariant: 'dataKey',
            metadata: createTestMetadata({ flavor: 'codex', path: fixture.cwd }), agentState: null,
        });
        row = createSessionRecordFixture({ id: sessionId, encryptionMode: 'e2ee', metadataLayoutVersion: 1,
            metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata,
            agentState: fields.agentState, dataEncryptionKey: admission.dataEncryptionKey, share: null });
        vi.spyOn(axios, 'patch').mockImplementation(async (url, body) => {
            expect(new URL(url).pathname).toBe(`/v2/sessions/${sessionId}`);
            const patch = SessionMetadataTuplePatchV1Schema.parse(body);
            if (!row || patch.mode !== 'owner') throw new Error('Expected a layout-1 owner update');
            row.ownerMetadata = patch.ownerMetadata;
            row.metadata = patch.sharedMetadata.ciphertext;
            row.metadataVersion += 1;
            row.agentState = patch.agentState.ciphertext;
            return { status: 200, data: SessionMetadataTuplePatchSuccessV1Schema.parse({
                success: true, metadataLayoutVersion: 1, sharedMetadata: { version: row.metadataVersion },
                agentState: { version: row.agentStateVersion },
            }) };
        });
        // This working directory is in no Project of the Account; the Home lists no Project rows for it.
        const homePost = vi.mocked(axios.post).getMockImplementation();
        if (!homePost) throw new Error('Home write boundary unavailable');
        vi.mocked(axios.post).mockImplementation(async (url, ...args) => String(url).endsWith('/project-rows/list')
            ? { status: 200, data: { status: 'listed', coverage: 'complete', rows: [] } }
            : await homePost(url, ...args));
        const ownerRecord = () => tryOpenSessionOwnerMetadata({ credentials: daemonCredentials, accountEncryptionMode: 'e2ee', rawSession: row! });
        const sharedLayer = () => JSON.stringify(decryptStoredSessionPayload({
            mode: 'e2ee', ctx: { encryptionVariant: 'dataKey', encryptionKey: admission.dataKey }, value: row!.metadata as string,
        }));

        // The protected runner: Session key only, scoped to this requester Session.
        const runnerCredentials = bindRequesterSessionCredentialScope({ token, encryption: {
            type: 'dataKey', machineKey: machineKeys.secretKey, publicKey: machineKeys.publicKey,
        } }, { serverId: configuration.activeServerId, serverHttpBaseUrl: configuration.apiServerUrl,
            requesterSession: { sessionId, homeServerIdentityId: 'srv_protected_terminal', attribution: fixture.f.bootstrap.attribution } });
        const session = createMutableApiSessionClientFixture({ sessionId, metadata: createTestMetadata({ path: fixture.cwd }),
            overrides: { canWriteOwnerMetadata: () => false } });
        const generation = new AbortController();
        const native = { child: null as ChildProcess | null };
        let loop: ReturnType<typeof runTerminalRemoteSessionModeLoop> | null = null;
        vi.stubEnv('HERDR_BIN_PATH', process.execPath);
        const script = join(fixture.f.directory, 'native.cjs');
        await writeFile(script, 'setInterval(() => {}, 1000);');
        // Herdr's process boundary executes the submitted native launcher.
        api.beforeResponse.set('layout.apply', () => {
            const root = api.requests.at(-1)?.params.root as { command: string[] };
            // Herdr's pane runs the launcher that production stages as a bundle; from a source tree its
            // workspace imports need the repository's source loader.
            const [executable, runner, ...rest] = root.command;
            native.child = spawn(executable!, ['--conditions=happier-source',
                `--import=${join(runner!, '../../../../packages/cli-common/registerSourceRuntime.mjs')}`, runner!, ...rest],
                { stdio: 'ignore' });
        });
        api.beforeResponse.set('pane.close', () => { native.child?.kill('SIGTERM'); });
        const attach = createProviderCliAttachSurface({ agentId: 'codex',
            resolveTarget: () => ({ ok: true, value: { threadId: 'protected-native-thread' } }),
            createArgs: target => ['resume', target.threadId],
            resolveLaunchSpec: () => ({ source: 'managed', resolvedPath: process.execPath, command: process.execPath, args: [script] }),
        });
        const projectLaunch = (cwd: string, signal: AbortSignal) => {
            const invocation = createRunnerAgentProjectLaunchInvocation({ cwd, signal,
                requester: { bootstrap: fixture.f.bootstrap, isCurrent: fixture.f.bootstrap.isCurrent },
                isCurrent: fixture.f.isHomeCurrent,
                resolveRuntime: ingress => fixture.machine.resolveProjectFiniteRuntime(ingress) });
            onTestFinished(() => invocation.disposeProjectAgentLaunch());
            return invocation.prepareAgentNativeLaunch;
        };
        const requesterIdentity = selectHostRequesterExecutionIdentity({
            sessionRequester: fixture.f.bootstrap.attribution,
            sessionRequesterHomeServerIdentityId: fixture.f.bootstrap.homeServerIdentityId,
            hostHomeServerIdentityId: fixture.f.bootstrap.homeServerIdentityId,
            sessionCustodianAccountId: 'requester',
        });
        const external = createExternalContributionFixtures('codex');
        try {
            const plan = await createNativeAgentRuntimeSessionPlan({
                runtime: { sessions: { open: async () => ({
                    send: async () => ({ status: 'admitted' as const }),
                    watch: () => ({ dispose: () => undefined }),
                    dispose: async () => undefined,
                    prepareTerminalPresentation: async () => ({ kind: 'provider_attach' as const, metadata: { path: fixture.cwd } }),
                    runtimeCapabilities: { localControl: { supported: true, topology: 'shared' as const,
                        attachStrategy: 'provider_attach' as const, remoteWritable: true } },
                }) } },
                lease: { ...createLease('codex'), pluginId: 'happier.agent.codex' },
                backend: { ...external.backend, provenance: 'first_party', source: { kind: 'bundled' }, pluginId: 'happier.agent.codex' },
                agent: { ...external.agent, provenance: 'first_party', source: { kind: 'bundled' }, pluginId: 'happier.agent.codex' },
                executionSurfaces: { ...createEmptyBackendExecutionSurfaces(), attach },
                createSessionHostServiceOwners: () => createSessionHostServiceOwners(),
                createInvocationServices: async ({ signal }) => ({ ...createUnavailablePluginServices(),
                    exec: createStablePluginExecService({ signal, requesterIdentity, isOccurrenceCurrent: () => !signal.aborted,
                        resolveExecutable: async () => { throw new Error('Native attach already resolved its executable'); },
                        resolvePath: async () => fixture.cwd, prepareAgentNativeLaunch: projectLaunch(fixture.cwd, signal),
                    }),
                }),
                // The runner's local webhook to its daemon; the owner facts take the attestation path below.
                reportSessionMetadataToDaemon: async () => undefined,
                // The runner's own attestation adapter and daemon-service client carry the owner facts.
                attestSessionOpen: source.attestSessionOpen,
                generationSignal: generation.signal,
                sessionInput: buildPluginSessionBindingInput({ credentials: runnerCredentials, directory: fixture.cwd,
                    startedBy: 'daemon', startingMode: 'local',
                    terminalRuntime: { mode: 'plain', requested: 'herdr', herdrSessionName: 'work', herdrSocketPath: api.socketPath },
                    backendTarget: { kind: 'backend', backendId: 'codex' } }),
            });
            const created = await plan.config.createSessionRuntime!({
                directory: fixture.cwd, metadata: session.getMetadataSnapshot()!, machineId: 'machine',
                agentTargetKey: 'agent:happier.agent.codex/codex', session, transcriptSession: session,
                currentSessionPresentation: createCurrentSessionPresentationHost({ session, signal: generation.signal }).bindCurrentSession,
                messageBuffer: new MessageBuffer(), mcpServers: {},
                permissionHandler: createProviderEnforcedPermissionHandler({ session, logPrefix: '[protected-terminal]' }),
                getPermissionMode: () => 'default', memoryRecallGuidanceEnabled: false,
                runnerProcessIdentity: null, startupModelSelection: null,
                runWithTerminalModelSelection: async effect => ({
                    status: 'completed',
                    value: await effect(null, async local => ({ status: 'completed', value: await local() })),
                }),
            });
            expect(created.daemonOpenIdentityPublication).toBe('create');
            loop = runTerminalRemoteSessionModeLoop(created.terminalRemoteModeLoop!);

            // Attach: the hosted native client starts in a Herdr pane the runner binds.
            await vi.waitFor(() => expect(api.requests.some(request => request.method === 'layout.apply')).toBe(true), { timeout: 30_000 });
            await vi.waitFor(() => expect(session.getAgentStateSnapshot()?.localControl).toMatchObject({ attached: true }), { timeout: 30_000 });
            const attachment = await readTerminalHostAttachmentInfo({ happyHomeDir: configuration.happyHomeDir, sessionId });
            if (!attachment || attachment.version === 1) throw new Error('The hosted presentation did not record its attachment');
            const attachmentId = attachment.attachmentId;
            expect(ownerRecord()?.ownerMetadata.runtime).toMatchObject({ terminal: { mode: 'herdr',
                controlServiceabilityV1: { attachmentId } } });
            expect(sharedLayer()).not.toContain(attachmentId);
            // The runner could not write the binding itself.
            expect(session.getMetadataSnapshot()).not.toHaveProperty('terminal');

            // Retirement: detaching destroys the runner's own host, and the daemon seals that retirement.
            await expect(session.rpcHandlerManager.invokeLocal('switch', { to: 'remote' })).resolves.toBe(true);
            await vi.waitFor(() => expect(ownerRecord()?.ownerMetadata.runtime).toMatchObject({ terminal: {
                controlServiceabilityV1: { attachmentId, retired: true } } }), { timeout: 30_000 });
            await vi.waitFor(() => expect(session.getAgentStateSnapshot()?.localControl).toMatchObject({
                attached: false, canDetach: false,
            }), { timeout: 30_000 });
            expect(api.requests.filter(request => request.method === 'pane.close')).toHaveLength(1);
            expect(sharedLayer()).not.toContain(attachmentId);
            expect(session.getMetadataSnapshot()).not.toHaveProperty('terminal');
        } finally {
            generation.abort();
            native.child?.kill('SIGTERM');
            await loop;
        }
    });
}, 120_000);
