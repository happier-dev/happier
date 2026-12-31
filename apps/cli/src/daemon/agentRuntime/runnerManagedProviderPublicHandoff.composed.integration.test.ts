import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import {
    chmod,
    mkdir,
    mkdtemp,
    readFile,
    readdir,
    realpath,
    rm,
    writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import axios from 'axios';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import cliDistBuildManifest from '@happier-dev/cli-common/cliDistBuildManifest';
import type {
    AgentRuntime,
    AgentSessionOpenRequest,
    AgentSessionRuntime,
    AgentSessionRuntimeEvent,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type {
    PluginProcessHandle,
    PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import type {
    PluginServices,
} from '@happier-dev/plugin-sdk';
import {
    accountSettingsParse,
    applySessionProviderBindingMetadataV1,
    buildBackendTargetKeyV2,
    DEFAULT_PROVIDER_SETTINGS_V1,
    ProviderConnectionIdSchema,
    splitProviderSettingsV1,
    ProviderSettingsV1Schema,
    type ProviderModelDescriptorV1,
} from '@happier-dev/protocol';

import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { resolveCliHomeStoragePaths } from '@/configuration/homeStoragePaths';
import { CANONICAL_DAEMON_STATE_BASENAME } from '@/daemon/ownership/daemonOwnershipPaths';
import { ApiClient } from '@/api/api';
import { ApiMachineClient } from '@/api/apiMachine';
import {
    createNativeAgentRuntimeSessionPlanFixture as createNativeAgentRuntimeSessionPlan,
} from '@/agent/runtime/registry/engineRegistry/nativeAgentSession.composed.testkit';
import {
    projectEngineRuntimeContributionFromAgent,
} from '@/agent/runtime/registry/engineRegistry/contributions';
import type {
    NativeAgentSessionHostServiceOwners,
} from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionHostServiceOwners';
import {
    createRunnerAgentSessionRuntimeBootstrap,
    createRunnerAgentSessionRuntimeSource,
} from '@/agent/runtime/session/process/runnerAgentSessionRuntimeSource';
import {
    RUNNER_MANAGED_SERVICES_CUSTODY_RPC_METHOD,
    RunnerManagedServicesCustodyRequestV1Schema,
} from '@/agent/runtime/session/process/runnerManagedServicesCustody';
import {
    AGENT_RUNTIME_DAEMON_SERVICES_PATH,
    AgentRuntimeDaemonServiceRequestV1Schema,
} from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { AgentRuntimeRunnerBootstrapV1Schema } from '@/agent/runtime/session/process/agentRuntimeRunnerProtocol';
import {
    createAgentRuntimeDaemonServiceAuthorityPath,
} from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import {
    refreshTrackedRunnerAgentRuntimeDaemonServiceAuthority,
} from '@/daemon/agentRuntime/refreshTrackedRunnerAgentRuntimeDaemonServiceAuthority';
import { emptyAccountSettingsHistoryCaptureResponse } from '@/settings/accountSettings/emptyAccountSettingsHistoryCapture.testkit';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { startDaemonControlServer } from '@/daemon/controlServer';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { writePrivateBearerFile } from '@/daemon/privateBearerFile';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { createInstalledProjectFiniteRuntime } from '@/daemon/startup/createInstalledProjectFiniteRuntime';
import {
    startDaemonSessionControlRuntime,
} from '@/daemon/startup/startDaemonSessionControlRuntime';
import {
    hashProcessCommand,
    listSessionMarkers,
    updateSessionMarkerAgentRuntimeDaemonServiceAuthorityPath,
    writeSessionMarker,
} from '@/daemon/sessionRegistry';
import type { TrackedSession } from '@/daemon/types';
import {
    createDaemonPluginRegistryRuntimeLifecycle,
} from '@/plugins/runtime/reload/registryRuntimeLifecycle';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import {
    readLeasedAgentProviderBindingAdapter,
} from '@/plugins/runtime/providerBindings/adapter';
import {
    buildPluginSessionBindingInput,
} from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import {
    readCurrentCommittedPluginGenerations,
    readPreparedImmutablePluginGeneration,
} from '@/plugins/store/registry/generationStore';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import {
    resolveProviderConnectionForMachine,
} from '@/providers/registry';
import {
    createPublicManagedProviderRuntimeStartOperation,
} from '@/providers/connections/publicManagedRuntimeStart';
import {
} from '@/providers/catalog/compatibility';
import {
    createRuntimeProviderSpawnAuthorizationAttempt,
} from '@/providers/spawn/authorize';
import {
    commitActiveProviderConnectionsCatalog,
    getActiveAccountSettingsSnapshotLifetimeToken,
    resetActiveAccountSettingsSnapshotForTests,
    setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import {
    createAccountEncryptionCurrentnessFixture,
    createMutableApiSessionClientFixture,
    createSessionRecordFixture,
} from '@/testkit/backends/sessionFixtures';
import { createPlainPublishedMachineFixture } from '@/testkit/apiMachineTransport';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { writeExecutableShim } from '@/testkit/fs/executableShim';
import { writeManagedJavaScriptRuntimeFixture } from '@/testkit/process/managedJavaScriptRuntimeFixture';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { readStoredCredentialsForServerId, writeStoredCredentialsForServerId } from '@/persistence';
import { createProjectWorkerAdmission } from '@/workspaces/execution/projectWorkerAdmission';
import { projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { createProjectNativeIo } from '@/workspaces/projectSetup/projectNativeIo';
import type { Metadata } from '@/api/types';
import { callSessionRpc } from '@/session/transport/rpc/sessionRpc';
import {
    spawnSupervisedPluginProcess,
} from '@/plugins/runtime/exec/processSupervisor';
import {
    commitPackedPublicHandoffFixture,
    createPublicHandoffArchiveChangeService,
    packPublicHandoffFixture,
    PUBLIC_HANDOFF_AGENT_EXECUTABLE_NAME,
    PUBLIC_HANDOFF_AGENT_SYSTEM_TOOL_ID,
    type PackedPublicHandoffFixture,
    writePublicHandoffAgentPluginFixture as writeExternalPublicHandoffAgentPluginFixture,
    writePublicHandoffProviderPluginFixture as writeExternalPublicHandoffProviderPluginFixture,
} from './runnerManagedProviderPublicHandoff.fixture';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

const FIXTURE_AGENT_PLUGIN_ID = 'acme.public-handoff-agent';
const FIXTURE_PROVIDER_PLUGIN_ID = 'acme.public-provider-handoff';
const FIXTURE_AGENT_ID = 'public-handoff-agent';
const FIXTURE_AGENT_ROUTING_ID =
    `${FIXTURE_AGENT_PLUGIN_ID}/${FIXTURE_AGENT_ID}`;
const FIXTURE_PROVIDER_ID = 'gateway';
const FIXTURE_PROVIDER_CONTRIBUTION_KEY =
    `${FIXTURE_PROVIDER_PLUGIN_ID}/${FIXTURE_PROVIDER_ID}`;
const FIXTURE_AGENT_PROVIDER_ENV_KEY = 'PUBLIC_PROVIDER_TOKEN';
const FIXTURE_PROVIDER_BEARER_ENV_KEY =
    'PUBLIC_PROVIDER_DOWNSTREAM_BEARER';
const FIXTURE_PROVIDER_SERVICE_ID = 'public-provider-managed';
const FIXTURE_PROVIDER_BINARY_NAME = 'happier-public-provider-fixture';
const FIXTURE_PROVIDER_ENDPOINT_ID = 'responses';

const ACCOUNT_ID = 'account-public-p-composed';
const SERVER_ID = 'server-public-p-composed';
const HOME_ID = 'srv_public_p_composed';
const SERVER_URL = 'https://account.example.test';
const ACCOUNT_TOKEN = `e30.${Buffer.from(JSON.stringify({ sub: ACCOUNT_ID, session: 'terminal', tokenEpoch: 1,
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;

const testState = vi.hoisted(() => ({
    happyHomeDir: '/tmp/happier-public-p-composed-unconfigured',
    packagedRuntimeRoot: '/tmp/happier-public-p-composed-unconfigured',
    controlInputs: new Map<
        number,
        Parameters<typeof startDaemonControlServer>[0]
    >(),
    startDaemonControlServer: vi.fn(async (
        input: Parameters<typeof startDaemonControlServer>[0],
    ) => {
        // Runner clients own their HTTP dispatcher, so the daemon needs a real address.
        const { createServer } = await import('node:http');
        const server = createServer(async (incoming, outgoing) => {
            const chunks: Buffer[] = [];
            for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
            const cancellation = new AbortController();
            outgoing.once('close', () => { if (!outgoing.writableEnded) cancellation.abort(); });
            const response = await globalThis.fetch(`http://${incoming.headers.host}${incoming.url}`, {
                method: incoming.method, body: Buffer.concat(chunks).toString('utf8'), signal: cancellation.signal,
                headers: { 'x-happier-daemon-token': String(incoming.headers['x-happier-daemon-token'] ?? '') },
            });
            outgoing.writeHead(response.status, { 'content-type': 'application/json' }).end(await response.text());
        });
        await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Expected the daemon control address');
        const { port } = address;
        testState.controlInputs.set(port, input);
        return {
            port,
            stop: vi.fn(async () => {
                testState.controlInputs.delete(port);
                server.closeAllConnections();
                await new Promise(resolve => { server.close(resolve); });
            }),
        };
    }),
    callSessionRpc: vi.fn(),
    readSessionMetadata: (() => null) as () => Readonly<Record<string, unknown>> | null,
    readProcessIdentityByPid: vi.fn(),
    acquireRuntimeLease: vi.fn(),
    openPluginReloadController: () => {},
    hostProcessIds: new WeakMap<object, number | null>(),
    spawnSupervisedPluginProcess: vi.fn(),
    resolveFirstPartyVersionInstallPath: vi.fn(() =>
        testState.packagedRuntimeRoot
    ),
    // The fixture brings its own tools; everything else lies beside this CLI.
    resolveCliRuntimeAssetPath: vi.fn((...segments: string[]) => join(segments[0] === 'tools'
        ? testState.packagedRuntimeRoot : fileURLToPath(new URL('../../../', import.meta.url)), ...segments)),
}));

// The fixture's own folders and waits over the real configuration.
vi.mock('@/configuration', async importOriginal => {
    const actual = await importOriginal<typeof import('@/configuration')>();
    const activeServerDir = () => join(resolveCliHomeStoragePaths(testState.happyHomeDir).serversDir, SERVER_ID);
    const readFixtureValue: Readonly<Record<string, () => unknown>> = {
        happyHomeDir: () => testState.happyHomeDir,
        serversDir: () => resolveCliHomeStoragePaths(testState.happyHomeDir).serversDir,
        activeServerDir,
        daemonStateFile: () => join(activeServerDir(), CANONICAL_DAEMON_STATE_BASENAME),
        installationIdentityFile: () => join(testState.happyHomeDir, 'installation-identity.json'),
        logsDir: () => resolveCliHomeStoragePaths(testState.happyHomeDir).logsDir,
        settingsFile: () => resolveCliHomeStoragePaths(testState.happyHomeDir).settingsFile,
        daemonSpawnExistingSessionWaitForExitMs: () => 0,
        daemonSpawnExistingSessionWaitForExitPollIntervalMs: () => 5,
        daemonStopSessionWaitForExitMs: () => 0,
        daemonStopSessionWaitForExitPollIntervalMs: () => 5,
        apiServerUrl: () => SERVER_URL,
        activeServerId: () => SERVER_ID,
        organizationPolicy: () => ({ status: 'absent' }),
    };
    return { ...actual, configuration: new Proxy(actual.configuration, {
        get: (target, key, receiver) => typeof key === 'string' && Object.hasOwn(readFixtureValue, key)
            ? readFixtureValue[key]!() : Reflect.get(target, key, receiver),
    }) };
});

vi.mock('@/daemon/controlServer', () => ({
    startDaemonControlServer: testState.startDaemonControlServer,
}));

vi.mock('@/daemon/processIdentity', async importOriginal => ({
    ...await importOriginal<typeof import('@/daemon/processIdentity')>(),
    readProcessIdentityByPid: testState.readProcessIdentityByPid,
}));

vi.mock('@/session/transport/rpc/sessionRpc', () => ({
    callSessionRpc: testState.callSessionRpc,
}));

vi.mock('@/session/transport/http/sessionsHttp', async (importOriginal) => {
    const actual = await importOriginal<
        typeof import('@/session/transport/http/sessionsHttp')
    >();
    return {
        ...actual,
        fetchSessionById: vi.fn(async ({ sessionId }: { sessionId: string }) => createSessionRecordFixture({
            id: sessionId,
            ownerAccountId: ACCOUNT_ID,
            share: null,
            encryptionMode: 'plain',
            metadata: JSON.stringify(testState.readSessionMetadata()),
        })),
        fetchSessionByIdCompat: vi.fn(async () => null),
        fetchSessionsPage: vi.fn(async () => ({
            sessions: [],
            nextCursor: null,
            hasNext: false,
        })),
    };
});

// Each case shuts its controller down, and a controller never opens again.
vi.mock('@/plugins/runtime/reload/singleton', async () => {
    const { createPluginReloadController } = await import('@/plugins/runtime/reload/controller');
    const open = () => createPluginReloadController({
        invalidateCaches: async () => {
            const { invalidateDaemonContributionRegistryProjectionCache } =
                await import('@/rpc/handlers/daemonContributionRegistryProjection');
            invalidateDaemonContributionRegistryProjectionCache();
        },
    });
    let current = open();
    testState.openPluginReloadController = () => { current = open(); };
    return { get pluginReloadController() { return current; } };
});

vi.mock('@/plugins/runtime/reload/runtimeLease', async importOriginal => ({
    ...await importOriginal<typeof import('@/plugins/runtime/reload/runtimeLease')>(),
    acquireAuthoritativePluginRuntimeRegistryLease:
        testState.acquireRuntimeLease,
}));

vi.mock('@/packagedRuntime/assets/resolveCliRuntimeAssetPath', () => ({
    resolveCliRuntimeAssetPath: testState.resolveCliRuntimeAssetPath,
}));

vi.mock(
    '@happier-dev/cli-common/firstPartyRuntime',
    async (importOriginal) => {
        const actual = await importOriginal<
            typeof import('@happier-dev/cli-common/firstPartyRuntime')
        >();
        return {
            ...actual,
            resolveManagedCliReleaseChannel: vi.fn(async () => ({
                ringId: 'stable' as const,
            })),
            resolveFirstPartyVersionInstallPath:
                testState.resolveFirstPartyVersionInstallPath,
        };
    },
);

// The test supervises fixture children in memory, without a host user service manager.
vi.mock('@/daemon/platform/linux/linuxProcessLaunchScope', async importOriginal => ({
    ...await importOriginal<typeof import('@/daemon/platform/linux/linuxProcessLaunchScope')>(),
    prepareCgroupProcessLaunchScope: async () => null,
}));

vi.mock('@/plugins/runtime/exec/processSupervisor', async importOriginal => ({
    ...await importOriginal<typeof import('@/plugins/runtime/exec/processSupervisor')>(),
    associateSupervisedPluginProcessHandleForHost: (
        handle: object,
        child: Readonly<{ pid?: number }>,
    ) => testState.hostProcessIds.set(handle, child.pid ?? null),
    readSupervisedPluginProcessIdForHost: (handle: object) =>
        testState.hostProcessIds.get(handle) ?? null,
    spawnSupervisedPluginProcess:
        testState.spawnSupervisedPluginProcess,
}));

vi.mock('@/ui/logger', () => ({
    logger: {
        debug: vi.fn(),
        info: vi.fn(),
        infoFile: vi.fn(),
        warn: vi.fn(),
        warnLocalFile: vi.fn(),
    },
}));

function createSessionHostServiceOwners(): NativeAgentSessionHostServiceOwners {
    const toolExecution: NativeAgentSessionHostServiceOwners['toolExecution'] =
        Object.freeze({
            before: async (request) => ({
                status: 'continue' as const,
                input: request.input,
            }),
            observeAfter: async () => undefined,
        });
    return Object.freeze({
        features: Object.freeze({ isEnabled: () => false }),
        happierTools: Object.freeze({ readPluginToolCatalog: async () => Object.freeze([]) }),
        sessionHooks: Object.freeze({
            observeSessionHook: async () => undefined,
            startServer: async () => Object.freeze({
                port: 4312,
                stop: () => undefined,
                dispose: async () => undefined,
            }),
            resolveForwarderAssets: async () => Object.freeze({
                nodeExecutable: '/runtime/node',
                sessionForwarderScript: '/runtime/session-forwarder.cjs',
                permissionForwarderScript: '/runtime/permission-forwarder.cjs',
            }),
            createPluginDir: async () => '/tmp/plugin-dir',
            disposePluginDir: async () => undefined,
            publishProviderTranscript: async () => undefined,
        }),
        transcripts: Object.freeze({
            fileFollow: Object.freeze({
                follow: async () => Object.freeze({
                    id: 'follow-1',
                    drainNow: async () => undefined,
                    close: async () => undefined,
                }),
            }),
        }),
        accountUsage: Object.freeze({
            resolveSourceContext: async () => null,
            recordSnapshot: async () => ({
                status: 'unavailable' as const,
                reason: 'daemon_unavailable' as const,
            }),
            adoptProvisionalRecord: async () => ({
                status: 'unavailable' as const,
                reason: 'daemon_unavailable' as const,
            }),
        }),
        auth: Object.freeze({
            services: Object.freeze({
                refreshRuntimeAuth: async () => ({
                    status: 'unavailable' as const,
                    reason: 'test',
                }),
            }),
        }),
        mcp: Object.freeze({
            resolveForSession: async () => Object.freeze([]),
        }),
        toolExecution,
        dispose: async () => undefined,
    });
}

function createFixtureProcess(
    onDispose: () => void,
    exitOnSpawn?: number,
): ReturnType<typeof spawnSupervisedPluginProcess> {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const child = Object.assign(new EventEmitter(), { pid: process.pid, stdout, stderr, stdin: new PassThrough() });
    let resolveWait!: (result: PluginProcessResult) => void;
    const wait = new Promise<PluginProcessResult>((resolve) => {
        resolveWait = resolve;
    });
    let ended = false;
    const finish = (exitCode: number, requestedBy: PluginProcessResult['termination']['requestedBy']) => {
        if (ended) return;
        ended = true;
        child.emit('exit', exitCode, null);
        resolveWait(Object.freeze({
            termination: Object.freeze({
                observed: Object.freeze({ kind: 'exit' as const, exitCode }),
                requestedBy,
            }),
            stdout: new Uint8Array(),
            stderr: new Uint8Array(),
            stdoutTruncated: false,
            stderrTruncated: false,
        }));
    };
    if (exitOnSpawn !== undefined) queueMicrotask(() => finish(exitOnSpawn, { kind: 'none' }));
    const dispose = vi.fn(async () => {
        if (ended) return;
        onDispose();
        finish(0, { kind: 'dispose', reason: 'caller' });
    });
    const handle = Object.freeze({
        write: vi.fn(async () => undefined),
        closeStdin: vi.fn(async () => undefined),
        async waitForExit() { return (await this.wait()).termination; },
        wait: () => wait,
        onOutput: vi.fn(() => Object.freeze({ dispose() {} })),
        dispose,
    }) satisfies PluginProcessHandle;
    testState.hostProcessIds.set(handle, process.pid);
    return Object.freeze({
        child: child as never,
        handle,
        readBufferedStderr: () => new Uint8Array(),
        requestTermination: async () => await dispose(),
        dispose,
        waitForSettlement: async () => { await wait; return { status: 'ended' as const }; },
        onOutcomeUncertain: () => () => {},
    });
}

function expectDesiredCurrentProviderRuntimeResolutionCount(
    expected: number,
): void {
    expect(testState.resolveCliRuntimeAssetPath.mock.calls.filter(
        (segments) => segments.some((segment) =>
            segment.includes(FIXTURE_PROVIDER_BINARY_NAME)
        ),
    )).toHaveLength(expected);
}

describe('representative public Provider-to-SVC09 handoff', () => {
    const cleanups: Array<{ name: string; dispose: () => void | Promise<void> }> = [];
    let archivesDir: string | undefined;
    let agentGPacked: PackedPublicHandoffFixture;
    let providerPPacked: PackedPublicHandoffFixture;
    let agentHPacked: PackedPublicHandoffFixture;
    let providerQPacked: PackedPublicHandoffFixture;
    let composedPhase = 'not started';
    let composedStartedAt = 0;

    beforeAll(async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-public-handoff-archives-'));
        archivesDir = directory;
        vi.stubEnv('HAPPIER_HOME_DIR', directory);
        vi.stubEnv('HAPPIER_JS_RUNTIME_PATH', await writeManagedJavaScriptRuntimeFixture(directory));
        const pack = async <Generation extends string>(fixture: Readonly<{
            name: string;
            pluginId: string;
            version: string;
            generation: Generation;
            write(input: { pluginRoot: string; version: string; generation: Generation }): Promise<void>;
        }>) => {
            const pluginRoot = join(directory, fixture.name);
            await fixture.write({ pluginRoot, version: fixture.version, generation: fixture.generation });
            return await packPublicHandoffFixture({
                archivePath: join(directory, `${fixture.name}.tgz`),
                pluginId: fixture.pluginId,
                pluginRoot,
            });
        };
        try {
            // Both handoffs admit the same immutable bytes into independent stores.
            // Prepare the archives before either handoff starts.
            const agent = { pluginId: FIXTURE_AGENT_PLUGIN_ID, write: writeExternalPublicHandoffAgentPluginFixture };
            const provider = { pluginId: FIXTURE_PROVIDER_PLUGIN_ID, write: writeExternalPublicHandoffProviderPluginFixture };
            agentGPacked = await pack({ ...agent, name: 'agent-g', version: '1.0.0', generation: 'G' });
            providerPPacked = await pack({ ...provider, name: 'provider-p', version: '1.0.0', generation: 'P' });
            agentHPacked = await pack({ ...agent, name: 'agent-h', version: '2.0.0', generation: 'H' });
            providerQPacked = await pack({ ...provider, name: 'provider-q', version: '2.0.0', generation: 'Q' });
        } finally {
            vi.unstubAllEnvs();
        }
    }, 1_200_000);

    afterAll(async () => {
        if (archivesDir) await rm(archivesDir, { recursive: true, force: true });
    });

    afterEach(async () => {
        if (composedPhase !== 'complete') {
            console.info(
                `[public-handoff] incomplete phase=${composedPhase} elapsedMs=${Date.now() - composedStartedAt}`,
            );
        }
        while (cleanups.length > 0) {
            const cleanup = cleanups.pop()!;
            await cleanup.dispose();
        }
        resetActiveAccountSettingsSnapshotForTests();
        testState.controlInputs.clear();
        testState.startDaemonControlServer.mockClear();
        testState.callSessionRpc.mockReset();
        testState.readSessionMetadata = () => null;
        testState.readProcessIdentityByPid.mockReset();
        testState.acquireRuntimeLease.mockReset();
        testState.spawnSupervisedPluginProcess.mockReset();
        testState.resolveFirstPartyVersionInstallPath.mockClear();
        testState.resolveCliRuntimeAssetPath.mockClear();
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
        composedPhase = 'not started';
        composedStartedAt = 0;
    });

    it.each([false, true])('keeps direct-retained G/P authority through native replacement or daemon rotation (replace native: %s)', async (replaceNativeRuntime) => {
        testState.openPluginReloadController();
        composedStartedAt = Date.now();
        composedPhase = 'P/G fixture package and generation admission';
        const happyHomeDir = await mkdtemp(
            join(tmpdir(), 'happier-public-p-composed-'),
        );
        const packagedRuntimeRoot = await mkdtemp(
            join(tmpdir(), 'happier-public-p-runtime-'),
        );
        cleanups.push({ name: 'fixture directories', dispose: async () => {
            const options = {
                recursive: true,
                force: true,
                maxRetries: 5,
                retryDelay: 25,
            } as const;
            await rm(happyHomeDir, options);
            await rm(packagedRuntimeRoot, options);
        } });
        const machineClients: ApiMachineClient[] = [];
        cleanups.push({ name: 'Machine clients', dispose: async () => {
            for (const machine of machineClients.reverse()) await machine.shutdown();
        } });
        testState.happyHomeDir = happyHomeDir;
        testState.packagedRuntimeRoot = packagedRuntimeRoot;
        vi.stubEnv('HAPPIER_HOME_DIR', happyHomeDir);
        vi.stubEnv('HAPPIER_JS_RUNTIME_PATH', await writeManagedJavaScriptRuntimeFixture(happyHomeDir));
        const packagedBinary = join(
            packagedRuntimeRoot,
            'tools',
            'unpacked',
            process.platform === 'win32'
                ? `${FIXTURE_PROVIDER_BINARY_NAME}.exe`
                : FIXTURE_PROVIDER_BINARY_NAME,
        );
        const packagedEntrypoint = join(
            packagedRuntimeRoot,
            'package-dist',
            'index.mjs',
        );
        await mkdir(join(packagedRuntimeRoot, 'tools', 'unpacked'), {
            recursive: true,
        });
        await mkdir(dirname(packagedEntrypoint), { recursive: true });
        await writeFile(packagedEntrypoint, 'export default true;\n', 'utf8');
        await writeFile(packagedBinary, '#!/bin/sh\nexit 0\n', 'utf8');
        await chmod(packagedBinary, 0o755);
        cliDistBuildManifest.writeCliDistBuildManifest(packagedEntrypoint);
        cliDistBuildManifest.writeCliRuntimeAssetBuildManifest({
            runtimeRoot: packagedRuntimeRoot,
            entrypoint: packagedEntrypoint,
            relativePath: [
                'tools',
                'unpacked',
                basename(packagedBinary),
            ].join('/'),
        });
        const canonicalCliPackagedBinary = await realpath(packagedBinary);
        const isFixtureProviderChild = (entry: Readonly<{ command: string }>) =>
            basename(entry.command) === basename(canonicalCliPackagedBinary);

        const agentExecutable = await writeExecutableShim({
            dir: join(happyHomeDir, 'bin'),
            fileName: PUBLIC_HANDOFF_AGENT_EXECUTABLE_NAME,
            contents: process.platform === 'win32' ? '@exit /b 0\r\n' : '#!/bin/sh\nexit 0\n',
        });
        vi.stubEnv('PATH', [dirname(agentExecutable), process.env.PATH].filter(Boolean).join(delimiter));
        const isFixtureAgentChild = (entry: Readonly<{ command: string }>) => entry.command === agentExecutable;

        const fixtureChangeService =
            createPublicHandoffArchiveChangeService(
                happyHomeDir,
                createDaemonPluginRegistryRuntimeLifecycle({
                    happyHomeDir,
                    reloadController: pluginReloadController,
                }),
            );
        cleanups.push({ name: 'plugin reload controller', dispose: async () => {
            await pluginReloadController.shutdown({ timeoutMs: 5_000 });
        } });
        composedPhase = 'P/G Agent archive admission';
        await commitPackedPublicHandoffFixture({
            changeService: fixtureChangeService,
            packed: agentGPacked,
        });
        composedPhase = 'P/G Provider archive admission';
        await commitPackedPublicHandoffFixture({
            changeService: fixtureChangeService,
            packed: providerPPacked,
        });
        composedPhase = 'P/G generation admission and initial registry';
        const generationAuthority = await readCurrentCommittedPluginGenerations(
            resolvePluginStorePaths({ happyHomeDir }),
            {},
        );
        if (!generationAuthority) {
            throw new Error(
                'Expected the committed external fixture generation',
            );
        }
        const agentGeneration = generationAuthority.generations.get(
            FIXTURE_AGENT_PLUGIN_ID,
        );
        const providerGeneration = generationAuthority.generations.get(
            FIXTURE_PROVIDER_PLUGIN_ID,
        );
        if (!agentGeneration || !providerGeneration) {
            throw new Error(
                'Expected separate committed Agent and Provider generations',
            );
        }
        if (!agentGeneration.installation || !providerGeneration.installation) {
            throw new Error(
                'Expected archive installation records for Agent and Provider',
            );
        }
        expect(agentGeneration.installation.source.distribution)
            .toMatchObject({ kind: 'archive' });
        expect(providerGeneration.installation.source.distribution)
            .toMatchObject({ kind: 'archive' });
        expect(agentGeneration.record).toMatchObject({
            t: 'happier_plugin_generation_v1',
            schemaVersion: 1,
            pluginId: FIXTURE_AGENT_PLUGIN_ID,
            immutableGenerationId:
                agentGeneration.immutableGenerationId,
            manifestRelativePath: '.happier-plugin/plugin.json',
        });
        expect(providerGeneration.record).toMatchObject({
            t: 'happier_plugin_generation_v1',
            schemaVersion: 1,
            pluginId: FIXTURE_PROVIDER_PLUGIN_ID,
            immutableGenerationId:
                providerGeneration.immutableGenerationId,
            manifestRelativePath: '.happier-plugin/plugin.json',
        });
        expect(providerGeneration.immutableGenerationId).not.toBe(
            agentGeneration.immutableGenerationId,
        );
        expect(providerGeneration.rootPath).not.toBe(
            agentGeneration.rootPath,
        );
        const fixtureProviderRuntimeBinaryName = process.platform === 'win32'
            ? `${FIXTURE_PROVIDER_BINARY_NAME}.exe`
            : FIXTURE_PROVIDER_BINARY_NAME;
        const fixtureProviderRuntimeRelativePath = [
            'tools',
            'unpacked',
            fixtureProviderRuntimeBinaryName,
        ].join('/');
        expect(providerGeneration.record.files).toEqual(expect.arrayContaining([
            expect.objectContaining({
                relativePath: fixtureProviderRuntimeRelativePath,
            }),
        ]));
        const canonicalProviderPBinary = await realpath(join(
            providerGeneration.rootPath,
            ...fixtureProviderRuntimeRelativePath.split('/'),
        ));
        expect(canonicalProviderPBinary).not.toBe(canonicalCliPackagedBinary);
        const agentManifest = JSON.parse(await readFile(join(
            agentGeneration.rootPath,
            '.happier-plugin',
            'plugin.json',
        ), 'utf8')) as Readonly<{
            contributes?: Readonly<Record<string, unknown>>;
        }>;
        const providerManifest = JSON.parse(await readFile(join(
            providerGeneration.rootPath,
            '.happier-plugin',
            'plugin.json',
        ), 'utf8')) as Readonly<{
            contributes?: Readonly<Record<string, unknown>>;
        }>;
        expect(agentManifest.contributes).toHaveProperty('agents');
        expect(agentManifest.contributes).toHaveProperty('providers', []);
        expect(providerManifest.contributes).toHaveProperty('providers');
        expect(providerManifest.contributes).toHaveProperty('agents', []);

        const initialRegistryLease =
            await pluginReloadController.acquireRuntimeRegistry();
        let initialRegistryLeaseReleased = false;
        cleanups.push({ name: 'initial registry lease', dispose: async () => {
            if (initialRegistryLeaseReleased) return;
            initialRegistryLeaseReleased = true;
            await initialRegistryLease.release();
        } });
        const registry = initialRegistryLease.registry;
        if (!registry.agentRuntimesByAgentId.has(FIXTURE_AGENT_ROUTING_ID)) {
            throw new Error(
                `External Agent fixture did not publish its runtime: ${JSON.stringify({ facts: registry.targetActivationFacts })}`,
            );
        }
        const retainedAgent = registry.agentRuntimesByAgentId.get(
            FIXTURE_AGENT_ROUTING_ID,
        )?.sessionRunnerFactoryBinding;
        if (!retainedAgent) {
            throw new Error(
                'Expected the external fixture Agent direct runner binding',
            );
        }
        expect(registry.agentRuntimesByAgentId.get(FIXTURE_AGENT_ROUTING_ID)).toMatchObject({
            pluginId: FIXTURE_AGENT_PLUGIN_ID,
            sessionRunnerFactoryBinding: expect.any(Object),
        });
        expect(registry.agentRuntimesByAgentId.get(FIXTURE_AGENT_ROUTING_ID))
            .not.toHaveProperty('issueRunnerExecutionGrant');
        expect(retainedAgent).toMatchObject({
            v: 1,
            pluginId: FIXTURE_AGENT_PLUGIN_ID,
            agentId: FIXTURE_AGENT_ROUTING_ID,
            localAgentId: FIXTURE_AGENT_ID,
            sourceCustody: {
                kind: 'managed',
                immutableGenerationId: agentGeneration.immutableGenerationId,
                installSource: 'archive',
            },
            locator: {
                module: './agentRuntime.js',
                export: 'publicHandoffAgentRuntimeFactory',
                runtimeApiVersion: 1,
            },
        });
        expect(registry.targetActivationFacts).toEqual(expect.arrayContaining([
            expect.objectContaining({
                pluginId: FIXTURE_AGENT_PLUGIN_ID,
                status: 'active',
                required: [{
                    family: 'agents',
                    localId: FIXTURE_AGENT_ID,
                }],
                bound: [{
                    family: 'agents',
                    localId: FIXTURE_AGENT_ID,
                }],
            }),
            expect.objectContaining({
                pluginId: FIXTURE_PROVIDER_PLUGIN_ID,
                status: 'active',
                required: [{
                    family: 'providers',
                    localId: FIXTURE_PROVIDER_ID,
                }],
                bound: [{
                    family: 'providers',
                    localId: FIXTURE_PROVIDER_ID,
                }],
            }),
        ]));
        expect([...registry.agentRuntimesByAgentId.values()].some(
            (runtime) => runtime.pluginId === FIXTURE_PROVIDER_PLUGIN_ID,
        )).toBe(false);

        const leaseReleases: ReturnType<typeof vi.fn>[] = [];
        testState.acquireRuntimeLease.mockImplementation(async () => {
            const acquired =
                await pluginReloadController.acquireRuntimeRegistry();
            const release = vi.fn(async () => undefined);
            leaseReleases.push(release);
            return {
                registry: acquired.registry,
                source: 'active' as const,
                release: vi.fn(async () => {
                    release();
                    await acquired.release();
                }),
            };
        });
        const lease = initialRegistryLease;

        const sessionId = 'session-public-p-composed';
        const machineId = 'machine-public-p-composed';
        await seedTestServerProfile({ id: SERVER_ID, homeId: HOME_ID, serverUrl: SERVER_URL });
        await writeStoredCredentialsForServerId(SERVER_ID, { token: ACCOUNT_TOKEN, encryption: null });
        const credentials = await readStoredCredentialsForServerId(SERVER_ID);
        if (!credentials) throw new Error('Expected the installed Account sign-in');
        const installation = await readOrCreateInstallationIdentity();
        const publishedMachine = createPlainPublishedMachineFixture({
            id: machineId,
            installationId: installation.installationId,
            access: {
                custodian: { accountId: ACCOUNT_ID, displayName: 'Fixture Account' },
                role: 'manage',
                resourceMode: 'plain',
                accessState: 'ready',
            },
        });
        const resolveMachineOrigin = async () => ({ machineId, serverIdentityId: HOME_ID });
        // The Agent opens on the Account's installed Machine, without an associated Project.
        const api = await ApiClient.create(credentials);
        const createProjectFiniteRuntime = createInstalledProjectFiniteRuntime({
            api,
            credentials,
            externalActionAccountId: ACCOUNT_ID,
            finiteServerId: SERVER_ID,
            finiteServerHttpBaseUrl: SERVER_URL,
            registeredMachineId: machineId,
            admission: createProjectWorkerAdmission({
                machineId,
                admissionDrain: createDaemonAdmissionDrain(),
                readPolicy: async () => ({
                    status: 'ready',
                    policy: { accepting: true, runAtMost: 1 },
                    source: 'default',
                    metadataVersion: 1,
                }),
            }),
            nativeIo: createProjectNativeIo(),
            successHomeDir: join(happyHomeDir, 'project-setup'),
            isCurrent: async () => true,
            prepareBetween: async () => { throw new Error('Unexpected Project worker routing'); },
            resolveCurrentMachineExecutionOriginContext: resolveMachineOrigin,
        });
        const createMachineClient = () => {
            const machine = new ApiMachineClient(credentials.token, {
                id: machineId,
                encryptionMode: 'plain',
                metadata: null,
                metadataVersion: 1,
                daemonState: null,
                daemonStateVersion: 0,
            }, undefined, {
                installedCredentials: credentials,
                createProjectFiniteRuntime,
                resolveCurrentServerIdentityId: () => HOME_ID,
            });
            machine.setRPCHandlers({
                spawnSession: async () => { throw new Error('Unexpected Machine RPC spawn'); },
                stopSession: async () => true,
                requestShutdown() {},
            });
            return machine;
        };
        const connectionId = ProviderConnectionIdSchema.parse(
            'pc_public_handoff_gateway',
        );
        const contributionKey = FIXTURE_PROVIDER_CONTRIBUTION_KEY;
        const agentTargetKey = buildBackendTargetKeyV2({
            kind: 'backend',
            backendId: FIXTURE_AGENT_ROUTING_ID,
        });
        const model: ProviderModelDescriptorV1 = Object.freeze({
            id: 'gpt-public-p-composed',
            name: 'GPT public P composed',
            capabilities: Object.freeze({
                toolRoundTrips: 'supported',
                reasoningControls: 'supported',
            }),
        });
        const providerRegistry = {
            providersByContributionKey:
                registry.contributes.providersByContributionKey ?? new Map(),
        };
        const initialSettings = ProviderSettingsV1Schema.parse({
            ...DEFAULT_PROVIDER_SETTINGS_V1,
            connections: [{
                v: 1,
                id: connectionId,
                source: { kind: 'contribution', contributionKey },
                deployment: { kind: 'managedLocal' },
                role: 'default',
                displayName: 'Public handoff gateway',
                displayNameMode: 'custom',
                revision: 1,
                createdAt: 1,
                updatedAt: 1,
            }],
        });
        const resolution = resolveProviderConnectionForMachine({
            connectionId,
            machineId,
            providerSettings: initialSettings,
            registry: providerRegistry,
            dnsEvidenceByEndpointUrl: new Map(),
        });
        if (resolution.status !== 'resolved') {
            throw new Error(
                `Expected managed external Provider connection, received ${resolution.status}`,
            );
        }
        let providerSettings = ProviderSettingsV1Schema.parse({
            ...initialSettings,
            machineGrants: [{
                v: 1,
                machineId,
                connectionId,
                endpointSetFingerprint:
                    resolution.record.endpointSetFingerprint,
                connectionSecurityFingerprint:
                    resolution.record.connectionSecurityFingerprint,
                confirmedAt: 2,
            }],
        });
        const providerAdapter = readLeasedAgentProviderBindingAdapter({
            lease,
            agentId: FIXTURE_AGENT_ROUTING_ID,
        });
        if (!providerAdapter) {
            throw new Error(
                'Expected the external fixture Provider adapter',
            );
        }
        const accountSettings = accountSettingsParse({});
        // Connections and the computers they may be used on are kept as their own records.
        const providerConnections = (settings: typeof providerSettings, revision: number) => ({
            status: 'ready' as const, revision, catalog: splitProviderSettingsV1(settings).catalog });
        setActiveAccountSettingsSnapshot({
            source: 'network',
            settings: accountSettings,
            providerConnectionsCatalog: providerConnections(providerSettings, 1),
            settingsVersion: 1,
            loadedAtMs: 1,
            settingsSecretsReadKeys: [],
            scopeKey: resolveAccountSettingsScopeKey({ token: ACCOUNT_TOKEN }),
        });

        const selection = Object.freeze({
            agentTargetKey,
            providerConnectionId: connectionId,
            modelId: model.id,
        });
        const initialAuthorization =
            await createRuntimeProviderSpawnAuthorizationAttempt({
                selection: { v: 1, updatedAt: 2, ref: selection },
                runtimeModelDescriptor: model,
                machineId,
                agentTargetKey,
                agentId: FIXTURE_AGENT_ROUTING_ID,
                lease,
                getAccountSettingsSnapshot: () => ({
                    source: 'network',
                    settings: accountSettings,
                    providerConnectionsCatalog: providerConnections(providerSettings, 1),
                    settingsVersion: 1,
                    loadedAtMs: 1,
                    settingsSecretsReadKeys: [],
                    scopeKey: resolveAccountSettingsScopeKey({ token: ACCOUNT_TOKEN }),
                }),
                materializationBaseDir: join(
                    happyHomeDir,
                    'providers',
                    'materialized',
                ),
                managedPurposeBindingSnapshot: { v: 1, bindings: [] },
                sessionId,
            });
        if (!initialAuthorization.ok) {
            throw new Error(initialAuthorization.error.code);
        }
        const sessionBindingMetadata =
            initialAuthorization.attempt.authorization
                .sessionBindingMetadata;
        initialAuthorization.attempt.cleanupOnFailure();

        const retainedVersionId = 'public-p-composed';
        const { readProcessIdentityByPid } =
            await vi.importActual<typeof import('@/daemon/processIdentity')>('@/daemon/processIdentity');
        const runnerProcessStartTimeMs = (await readProcessIdentityByPid(process.pid))?.processStartTimeMs;
        if (runnerProcessStartTimeMs === undefined) {
            throw new Error('Expected the live fixture Runner process identity');
        }
        const runnerProcessCommand = [
            process.execPath,
            `/opt/happier/versions/${retainedVersionId}/package-dist/index.mjs`,
            FIXTURE_AGENT_ROUTING_ID,
        ].map((value) => JSON.stringify(value)).join(' ');
        testState.readProcessIdentityByPid.mockImplementation(
            async (pid: number) => pid === process.pid
                ? {
                    pid,
                    processStartTimeMs: runnerProcessStartTimeMs,
                    command: runnerProcessCommand,
                }
                : null,
        );
        const runner = Object.freeze({
            pid: process.pid,
            processStartTimeMs: runnerProcessStartTimeMs,
            processCommandHash: hashProcessCommand(runnerProcessCommand),
        });
        const tracked: TrackedSession = {
            trackingKey: legacyPidSessionTrackingKey(process.pid), pid: process.pid,
            sessionRunnerPid: process.pid,
            startedBy: 'daemon',
            happySessionId: sessionId,
            processStartTimeMs: runner.processStartTimeMs,
            processCommandHash: runner.processCommandHash,
            spawnOptions: {
                directory: happyHomeDir,
                backendTarget: {
                    kind: 'backend',
                    backendId: FIXTURE_AGENT_ROUTING_ID,
                },
                modelSelection: {
                    v: 1,
                    updatedAt: 2,
                    ref: selection,
                },
                providerBindingMetadataV1: sessionBindingMetadata,
            },
            runnerAgentInvocationContext: {
                cwd: happyHomeDir,
                environment: {},
                providerBindingActive: true,
            },
            runnerAgentBootstrapIdentity: {
                agentId: FIXTURE_AGENT_ROUTING_ID,
                backendId: FIXTURE_AGENT_ROUTING_ID,
            },
        };
        await writeSessionMarker({
            trackingKey: legacyPidSessionTrackingKey(runner.pid), pid: runner.pid,
            happySessionId: sessionId,
            startedBy: 'daemon',
            processStartTimeMs: runner.processStartTimeMs,
            processCommandHash: runner.processCommandHash,
        });
        const trackedSessionsByKey = new Map([[tracked.trackingKey, tracked]]);
        type DaemonRuntime = Awaited<ReturnType<typeof startDaemonSessionControlRuntime>>;
        const daemonRuntimes: DaemonRuntime[] = [];
        const stoppedDaemonRuntimes = new Set<
            Awaited<ReturnType<typeof startDaemonSessionControlRuntime>>
        >();
        const startDaemonAuthorityHost = async () => {
            const machine = createMachineClient();
            machineClients.push(machine);
            const runtime = await startDaemonSessionControlRuntime({
                machineId,
                serverId: SERVER_ID,
                serverBaseUrl: SERVER_URL,
                credentials,
                daemonSessionMutationCustody: {
                    stageTranscriptMessage: async () => { throw new Error('Unexpected recording attachment in this fixture'); },
                    stageTranscriptEvent: async () => ({ persisted: true, delivered: true }),
                },
                api,
                connectedServicesMaterializationBaseDir: join(
                    happyHomeDir,
                    'connected-services',
                ),
                getConnectedServiceRefreshCoordinator: () => null,
                getConnectedServiceQuotasCoordinator: () => null,
                trackedSessionsByKey,
                spawnAwaiterByKey: new Map(),
                spawnResultResolverByKey: new Map(),
                spawnWebhookTimeoutByKey: new Map(),
                getApiMachineForSessions: () => machine,
                resolveCurrentMachineExecutionOriginContext: resolveMachineOrigin,
                spawnResourceCleanupByKey: new Map(),
                sessionAttachCleanupByKey: new Map(),
                connectedServicesRestartRequestedSessions: new Set(),
                beforeShutdown: vi.fn(),
                onHappySessionWebhook: vi.fn(),
                requestShutdown: vi.fn(),
                processEnv: {},
            });
            daemonRuntimes.push(runtime);
            return runtime;
        };
        const stopDaemonRuntime = async (
            runtime: Awaited<
                ReturnType<typeof startDaemonSessionControlRuntime>
            >,
        ) => {
            if (stoppedDaemonRuntimes.has(runtime)) return;
            stoppedDaemonRuntimes.add(runtime);
            await runtime.stopControlServer();
        };
        cleanups.push({ name: 'daemon control listeners', dispose: async () => {
            for (const runtime of [...daemonRuntimes].reverse()) {
                await stopDaemonRuntime(runtime);
            }
        } });

        composedPhase = 'A authority setup';
        const daemonRuntimeA = await startDaemonAuthorityHost();
        const controlInputA = testState.controlInputs.get(
            daemonRuntimeA.controlPort,
        );
        if (!controlInputA?.agentRuntimeDaemonServices) {
            throw new Error('Expected daemon Agent-runtime service authority');
        }

        const authorityFilePath =
            await createAgentRuntimeDaemonServiceAuthorityPath({
                happyHomeDir,
                publicReleaseRing: 'stable',
            });
        tracked.agentRuntimeDaemonServiceAuthorityFilePath =
            authorityFilePath;
        await expect(
            updateSessionMarkerAgentRuntimeDaemonServiceAuthorityPath({
                trackingKey: legacyPidSessionTrackingKey(runner.pid), pid: runner.pid,
                sessionId,
                processCommandHash: runner.processCommandHash,
                processStartTimeMs: runner.processStartTimeMs,
                authorityFilePath,
            }),
        ).resolves.toBe(true);
        const rotateDaemonAuthority = async (httpPort: number) =>
            await refreshTrackedRunnerAgentRuntimeDaemonServiceAuthority({
                happyHomeDir,
                publicReleaseRing: 'stable',
                httpPort,
                sessionId,
                tracked,
                resolveCurrentRetainedAgent: ({ agentId }) => {
                    if (agentId !== FIXTURE_AGENT_ROUTING_ID) {
                        throw new Error(
                            `Unexpected retained Agent id: ${agentId}`,
                        );
                    }
                    return retainedAgent;
                },
                readProcessIdentityByPidFn:
                    testState.readProcessIdentityByPid,
            });
        const authorityA = await rotateDaemonAuthority(
            daemonRuntimeA.controlPort,
        );
        const authorityAMarker = (await listSessionMarkers()).find(
            (marker) => marker.pid === runner.pid,
        );
        expect(authorityAMarker).toMatchObject({
            agentRuntimeDaemonServiceAuthorityFilePath:
                authorityA.path,
            runnerAgentSourceCustodyV1: retainedAgent.sourceCustody,
            runnerManagedDependencyRetentionV1: {
                sourceCustodies: [],
                qualifiedDependencyIds: [],
            },
        });
        expect(authorityA.document).toMatchObject({
            v: 2,
            sessionId,
            runner: {
                pid: runner.pid,
                processStartTimeMs: runner.processStartTimeMs,
                processCommandHash: runner.processCommandHash,
                snapshotIdentity: `version:${retainedVersionId}`,
            },
            retainedAgent,
            httpPort: daemonRuntimeA.controlPort,
            capability: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u),
        });
        expect(authorityA.document).not.toHaveProperty('agentExecutionGrant');
        expect(tracked).toMatchObject({
            agentRuntimeDaemonServiceCapabilityHash:
                authorityA.capabilityDigest,
            runnerAgentSourceCustodyV1: retainedAgent.sourceCustody,
        });
        expect(tracked.runnerAgentBootstrapIdentity).toBeUndefined();
        expect(JSON.stringify(authorityAMarker))
            .not.toContain(authorityA.document.capability);
        let currentDaemonAuthority = authorityA;

        const initialSessionMetadata: Metadata =
            applySessionProviderBindingMetadataV1(
                createTestMetadata({ path: happyHomeDir }),
                sessionBindingMetadata,
            );
        const updateMetadataAsCurrentPublisher = vi.fn(async (
            updater: (metadata: Metadata) => Metadata,
        ) => {
            session.updateMetadata((current) =>
                updater(current ?? initialSessionMetadata)
            );
        });
        const session = createMutableApiSessionClientFixture<Metadata>({
            sessionId,
            metadata: initialSessionMetadata,
            overrides: { updateMetadataAsCurrentPublisher },
        });
        testState.readSessionMetadata = () => session.getMetadataSnapshot();
        const custodyRequests: Array<
            ReturnType<
                typeof RunnerManagedServicesCustodyRequestV1Schema.parse
            >
        > = [];
        testState.callSessionRpc.mockImplementation(async (request: {
            method: string;
            request: unknown;
        }) => {
            expect(request.method).toBe(
                `${sessionId}:${RUNNER_MANAGED_SERVICES_CUSTODY_RPC_METHOD}`,
            );
            const custodyRequest =
                RunnerManagedServicesCustodyRequestV1Schema.parse(
                    request.request,
            );
            custodyRequests.push(custodyRequest);
            return await session.rpcHandlerManager.invokeLocal(
                RUNNER_MANAGED_SERVICES_CUSTODY_RPC_METHOD,
                custodyRequest,
            );
        });

        // The Home answers for the Account; every other request to it is a mistake.
        const accountModeRead = vi.fn();
        const answerHome = (method: string, url: unknown, body?: unknown) => {
            const { pathname } = new URL(String(url));
            if (method === 'get' && pathname === `/v1/machines/${machineId}`) {
                return { status: 200, data: { machine: publishedMachine } };
            }
            if (method === 'get' && pathname === '/v1/account/encryption/currentness') {
                accountModeRead();
                return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
            }
            const empty = method === 'get' ? emptyAccountSettingsHistoryCaptureResponse(pathname) : undefined;
            if (empty) return empty;
            if (method === 'post' && pathname.startsWith('/v1/account/project-rows/')) {
                return projectAccountRowsReadHttpResponse([], pathname, body);
            }
            throw new Error(`Unexpected Home request: ${method} ${pathname}`);
        };
        vi.spyOn(axios, 'get').mockImplementation(async url => answerHome('get', url));
        vi.spyOn(axios, 'post').mockImplementation(async (url, body) => answerHome('post', url, body));
        vi.spyOn(axios, 'request').mockImplementation(async config => answerHome(String(config.method).toLowerCase(), config.url, config.data));

        const daemonRequests: Array<
            ReturnType<typeof AgentRuntimeDaemonServiceRequestV1Schema.parse>
        > = [];
        const originalFetch = globalThis.fetch;
        vi.stubGlobal('fetch', vi.fn(async (
            input: string | URL | Request,
            init?: RequestInit,
        ) => {
            const url = input instanceof Request
                ? input.url
                : input.toString();
            if (url.endsWith(AGENT_RUNTIME_DAEMON_SERVICES_PATH)) {
                const daemonServiceUrl = new URL(url);
                expect(daemonServiceUrl.hostname).toBe('127.0.0.1');
                const controlInput = testState.controlInputs.get(
                    Number(daemonServiceUrl.port),
                );
                if (!controlInput?.agentRuntimeDaemonServices) {
                    return new Response(JSON.stringify({
                        ok: false,
                        error: {
                            code: 'agent_runtime_daemon_service_authority_unavailable',
                            message:
                                'The addressed daemon control runtime is unavailable',
                        },
                    }), {
                        status: 409,
                        headers: { 'content-type': 'application/json' },
                    });
                }
                const body = typeof init?.body === 'string'
                    ? JSON.parse(init.body) as unknown
                    : null;
                const request =
                    AgentRuntimeDaemonServiceRequestV1Schema.parse(body);
                const suppliedCapability = new Headers(
                    init?.headers ?? (
                        input instanceof Request ? input.headers : undefined
                    ),
                ).get('x-happier-daemon-token');
                if (
                    suppliedCapability !== request.context.token
                    || request.context.token
                        !== currentDaemonAuthority.document.capability
                    || Number(daemonServiceUrl.port)
                        !== currentDaemonAuthority.document.httpPort
                ) {
                    return new Response(JSON.stringify({
                        ok: false,
                        error: {
                            code: 'agent_runtime_daemon_service_forbidden',
                            message:
                                'The private daemon-service capability is stale or invalid',
                        },
                    }), {
                        status: 403,
                        headers: { 'content-type': 'application/json' },
                    });
                }
                daemonRequests.push(request);
                const invocationContext =
                    tracked.runnerAgentInvocationContext;
                if (!invocationContext) {
                    throw new Error(
                        'Expected retained runner invocation context',
                    );
                }
                const directDispatchContext = {
                    sessionId,
                    runner: currentDaemonAuthority.document.runner,
                    retainedAgent:
                        currentDaemonAuthority.document.retainedAgent,
                    invocationContext,
                    trackedSession: tracked,
                    signal: init?.signal ?? undefined,
                    // This transport fixture admits retained non-Action provider operations.
                    isCurrent: async () => true,
                };
                if (
                    request.operation.kind
                        === 'managed_server.supervision.authorize'
                    && request.operation.contributionId.includes(
                        '/providers/',
                    )
                ) {
                    await expect(
                        controlInput.agentRuntimeDaemonServices!.dispatch(
                            AgentRuntimeDaemonServiceRequestV1Schema.parse({
                                ...request,
                                operation: {
                                    ...request.operation,
                                    requestId:
                                        'tampered-provider-executable',
                                    executable: {
                                        kind:
                                            'packaged-runtime-binary',
                                        directorySegments: [
                                            'tools',
                                            'unpacked',
                                        ],
                                        executableBaseName:
                                            'another-safe-runtime',
                                    },
                                },
                            }),
                            directDispatchContext,
                        ),
                    ).rejects.toMatchObject({
                        code: 'plugin_managed_server_launch_denied',
                    });
                    await expect(
                        controlInput.agentRuntimeDaemonServices!.dispatch(
                            AgentRuntimeDaemonServiceRequestV1Schema.parse({
                                ...request,
                                operation: {
                                    ...request.operation,
                                    requestId:
                                        'tampered-provider-environment',
                                    environmentKeys: [
                                        ...request.operation.environmentKeys,
                                        'ARBITRARY_RUNNER_KEY',
                                    ],
                                },
                            }),
                            directDispatchContext,
                        ),
                    ).rejects.toMatchObject({
                        code: 'plugin_managed_server_launch_denied',
                    });
                }
                try {
                    const response =
                        await controlInput.agentRuntimeDaemonServices.dispatch(
                            request,
                            directDispatchContext,
                        );
                    if (
                        request.operation.kind
                            === 'turn.admission.authorize'
                        && response.ok
                        && response.result.kind === 'turn.admission'
                        && response.result.status === 'admitted'
                    ) {
                        tracked.activeTurnId = request.operation.witness.turnId;
                        tracked.agentRuntimeDaemonServiceAdmittedTurnId =
                            request.operation.witness.turnId;
                        tracked.agentRuntimeDaemonServiceAdmittedInputId =
                            request.operation.witness.inputId;
                        tracked.agentRuntimeDaemonServiceAdmittedUserMessageSeq =
                            request.operation.witness.userMessageSeq;
                        tracked.agentRuntimeDaemonServiceAdmittedUserMessageSeqs = [
                            ...request.operation.witness.userMessageSeqs,
                        ];
                    }
                    return new Response(JSON.stringify(response), {
                        status: 200,
                        headers: { 'content-type': 'application/json' },
                    });
                } catch (error) {
                    const code = error && typeof error === 'object'
                        && typeof Reflect.get(error, 'code') === 'string'
                        ? Reflect.get(error, 'code') as string
                        : 'agent_runtime_daemon_service_authority_unavailable';
                    const message = error instanceof Error
                        ? error.message
                        : 'Daemon Agent-runtime service dispatch failed';
                    return new Response(JSON.stringify({
                        ok: false,
                        error: { code, message },
                    }), {
                        status: 409,
                        headers: { 'content-type': 'application/json' },
                    });
                }
            }
            if (new URL(url).pathname === '/healthz') {
                expect(new URL(url).hostname).toBe('127.0.0.1');
                return new Response('{}', {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                });
            }
            return new Response('{}', {
                status: 404,
                headers: { 'content-type': 'application/json' },
            });
        }));
        cleanups.push({ name: 'fetch fixture', dispose: () => {
            vi.stubGlobal('fetch', originalFetch);
        } });

        const spawned: Array<Readonly<{
            command: string;
            env: Readonly<Record<string, string>>;
            disposed: ReturnType<typeof vi.fn>;
        }>> = [];
        testState.spawnSupervisedPluginProcess.mockImplementation((input: {
            command: string;
            env?: Readonly<Record<string, string>>;
        }) => {
            if (!isFixtureAgentChild(input) && !isFixtureProviderChild(input)) {
                // Machine infrastructure probes finish with unavailable tools on the fixture host.
                return createFixtureProcess(() => {}, 1);
            }
            const disposed = vi.fn();
            spawned.push(Object.freeze({
                command: input.command,
                env: Object.freeze({ ...(input.env ?? {}) }),
                disposed,
            }));
            return createFixtureProcess(disposed);
        });

        const initialSource = await createRunnerAgentSessionRuntimeSource({
            happyHomeDir,
            publicReleaseRing: 'stable',
            authorityFilePath,
            expectedSessionId: sessionId,
        });
        if (!initialSource) {
            throw new Error('Expected the current Runner Agent runtime source');
        }
        let source = initialSource;
        expect(source.identity).toMatchObject({
            pluginId: FIXTURE_AGENT_PLUGIN_ID,
            agentId: FIXTURE_AGENT_ROUTING_ID,
            sourceCustody: {
                kind: 'managed',
                immutableGenerationId:
                    agentGeneration.immutableGenerationId,
                installSource: 'archive',
            },
        });
        if (replaceNativeRuntime) {
            const bootstrapFilePath = join(happyHomeDir, 'runtime-bootstrap.json');
            const bootstrapDocument = AgentRuntimeRunnerBootstrapV1Schema.parse({
                v: 1,
                descriptor: {
                    v: 1,
                    pluginId: source.identity.pluginId,
                    pluginVersion: source.identity.pluginVersion,
                    agentId: source.identity.agentId,
                    backendId: source.identity.backendId,
                    occurrenceId: source.identity.occurrenceId,
                    sourceCustody: source.identity.sourceCustody,
                    agentDeclaration: {
                        provenance: source.agentContribution.provenance,
                        source: { kind: 'archive' },
                        definition: source.agentContribution.richDefinition?.definition,
                    },
                },
            });
            await writePrivateBearerFile({ path: bootstrapFilePath, contents: JSON.stringify(bootstrapDocument) });
            await source.retire?.();
            const bootstrap = await createRunnerAgentSessionRuntimeBootstrap({
                happyHomeDir, publicReleaseRing: 'stable', authorityFilePath, bootstrapFilePath,
            });
            if (!bootstrap) throw new Error('Expected the exact runner bootstrap');
            source = bootstrap;
        }
        const managedServicesCustodyPort =
            source.managedServicesCustodyPort;
        if (!managedServicesCustodyPort) {
            throw new Error(
                'Expected the Runner managed-services custody port',
            );
        }
        expect(testState.readProcessIdentityByPid)
            .toHaveBeenCalledWith(process.pid);
        cleanups.push({ name: 'Runner runtime source', dispose: async () => await source.retire?.() });

        const observedOpenRequest: {
            current: AgentSessionOpenRequest | null;
        } = { current: null };
        const observedPluginServices: {
            current: PluginServices | null;
        } = { current: null };
        let childHandle: PluginProcessHandle | null = null;
        const runtimeSend = vi.fn();
        const createObservedRuntime = async (input: {
            signal: AbortSignal;
        }): Promise<AgentRuntime> => {
            const loaded = await source.createRuntime(input);
            if ('executionRuns' in loaded) {
                throw new Error(
                    'Expected a sessions AgentRuntime from the runner source, not an executionRuns runtime',
                );
            }
            const sessionsFactory: NonNullable<AgentRuntime['sessions']> = {
                async open(request, context) {
                    observedOpenRequest.current = request;
                    observedPluginServices.current = context.services;
                    const listeners = new Set<
                        (event: AgentSessionRuntimeEvent) => void
                    >();
                    const runtime: AgentSessionRuntime = {
                        async send() {
                            runtimeSend();
                            childHandle ??=
                                await context.services.exec.spawn({
                                    executable: {
                                        kind: 'systemTool',
                                        id: PUBLIC_HANDOFF_AGENT_SYSTEM_TOOL_ID,
                                    },
                                    env: {
                                        ...(request.launchEnvironment
                                            ?.values ?? {}),
                                    },
                                });
                            return { status: 'admitted' as const };
                        },
                        async cancel(request) {
                            return { status: 'requested' as const, turnId: request.turnId };
                        },
                        watch(listener) {
                            listeners.add(listener);
                            return Object.freeze({
                                dispose() {
                                    listeners.delete(listener);
                                },
                            });
                        },
                        async dispose() {
                            await childHandle?.dispose();
                        },
                    };
                    return Object.freeze(runtime);
                },
            };
            const sessions = Object.freeze(sessionsFactory);
            return Object.freeze({
                ...loaded,
                sessions,
            });
        };

        const agent =
            registry.contributes.agentDefinitionsById.get(FIXTURE_AGENT_ROUTING_ID);
        if (!agent) {
            throw new Error(
                'Expected the external fixture Agent contribution projection',
            );
        }
        const backend = projectEngineRuntimeContributionFromAgent(
            agent,
            FIXTURE_AGENT_ROUTING_ID,
        );
        const plan = await createNativeAgentRuntimeSessionPlan({
            createRuntime: createObservedRuntime,
            prepareRuntimeSource: source.prepareForSession,
            identity: source.identity,
            backend,
            agent,
            createSessionHostServiceOwners: () =>
                createSessionHostServiceOwners(),
            prepareManagedProviderBinding:
                source.prepareManagedProviderBinding,
            createInvocationServices: (input) =>
                source.createInvocationServices({
                    pluginId: source.identity.pluginId,
                    pluginVersion: source.identity.pluginVersion,
                    agentId: source.identity.agentId,
                    occurrenceId: source.identity.occurrenceId,
                    ...input,
                    isOccurrenceCurrent: source.identity.isCurrent,
                }),
            authorizeNewTurn: source.authorizeNewTurn,
            attestSessionOpen: source.attestSessionOpen,
            retireRuntimeSource: source.retire,
            managedServiceEndpointReadPort:
                source.managedServiceEndpointReadPort,
            managedServicesCustodyPort:
                managedServicesCustodyPort,
            sessionInput: buildPluginSessionBindingInput({
                credentials,
                startedBy: 'daemon',
                directory: happyHomeDir,
                backendTarget: {
                    kind: 'backend',
                    backendId: FIXTURE_AGENT_ROUTING_ID,
                },
                modelSelection: {
                    v: 1,
                    updatedAt: 2,
                    ref: selection,
                },
                environmentVariables: {
                    RUNNER_PROFILE_TOKEN: 'sealed-profile-secret',
                },
                resolveLateEnvironment: async () => ({
                    environmentVariables: {},
                    unsetEnvironmentVariables: [],
                    sensitiveEnvironmentVariableNames: [],
                }),
            }),
        });
        if (!plan.config.createSessionRuntime) {
            throw new Error('Expected Native Session runtime factory');
        }
        const metadata = initialSessionMetadata;
        composedPhase = 'A/P composed launch';
        const composed = await plan.config.createSessionRuntime({
            directory: happyHomeDir,
            metadata,
            machineId,
            session,
            transcriptSession: session,
            messageBuffer: {},
            messageQueue: new MessageQueue2<
                { permissionMode: string },
                { text: string }
            >((mode) => mode.permissionMode),
            mcpServers: {},
            permissionHandler: {
                cancelByPlugin: vi.fn(async () => undefined),
            },
            getPermissionMode: () => 'default',
            memoryRecallGuidanceEnabled: false,
        } as never);
        cleanups.push({ name: 'native Session', dispose: async () => {
            await composed.operations.resetOrDisposeRuntime();
        } });
        expect(updateMetadataAsCurrentPublisher).not.toHaveBeenCalled();
        expect((composed as Readonly<{
            admittedProviderBindingHandoff?: Readonly<{
                sessionBindingMetadata: unknown;
            }>;
        }>).admittedProviderBindingHandoff?.sessionBindingMetadata).toEqual(
            sessionBindingMetadata,
        );
        if (replaceNativeRuntime) {
            const firstRequest = observedOpenRequest.current;
            const oldLifetime = composed.operations.getRuntimeLifetimeSignal?.();
            // Recovery reopens the admitted route. A new pick is applied by the model transition on Send.
            await composed.operations.resetOrDisposeRuntime('runtime_recovery', { kind: 'create' });
            expect(oldLifetime?.aborted).toBe(true);
            expect(source.identity.isCurrent()).toBe(true);
            expect(observedOpenRequest.current).not.toBe(firstRequest);
            expect(observedOpenRequest.current).toMatchObject({
                configuration: { model: { value: selection.modelId } },
                providerBinding: { model: { id: selection.modelId } },
            });
            expect(daemonRequests.filter(request => request.operation.kind
                === 'plugin_services.managed_provider.materialize_agent_binding_v1')).toHaveLength(2);
            composedPhase = 'complete';
            return;
        }

        const nativeOpenRequest = observedOpenRequest.current;
        if (!nativeOpenRequest) {
            throw new Error('Expected the observed Agent Session to open');
        }
        const openJson = JSON.stringify(nativeOpenRequest);
        expect(nativeOpenRequest.launchEnvironment?.values.RUNNER_PROFILE_TOKEN)
            .toBe('sealed-profile-secret');
        const providerChild = spawned.find(isFixtureProviderChild);
        expect(providerChild).toBeDefined();
        expect(await realpath(providerChild!.command)).toBe(
            canonicalProviderPBinary,
        );
        expect(providerChild?.env.FIXTURE_PROVIDER_GENERATION).toBe('P');
        const rawBearer =
            providerChild?.env[FIXTURE_PROVIDER_BEARER_ENV_KEY];
        expect(rawBearer).toEqual(expect.any(String));
        expect(openJson).not.toContain(rawBearer!);
        expect(openJson).toContain(FIXTURE_AGENT_PROVIDER_ENV_KEY);
        const placeholder = nativeOpenRequest.launchEnvironment?.values
            [FIXTURE_AGENT_PROVIDER_ENV_KEY];
        expect(placeholder).toEqual(expect.any(String));
        expect(placeholder).not.toBe(rawBearer);
        expect(JSON.stringify(daemonRequests)).not.toContain(rawBearer!);
        expect(JSON.stringify(custodyRequests)).not.toContain(rawBearer!);
        expect(accountModeRead).toHaveBeenCalled();
        expect(JSON.stringify(testState.callSessionRpc.mock.calls))
            .not.toContain(rawBearer!);
        expect(JSON.stringify(tracked)).not.toContain(rawBearer!);
        expect(testState.resolveFirstPartyVersionInstallPath)
            .not.toHaveBeenCalled();
        expectDesiredCurrentProviderRuntimeResolutionCount(0);
        const daemonOperationKinds = daemonRequests.map(
            (request) => request.operation.kind,
        );
        const providerStartRequest = daemonRequests.find((request) =>
            request.operation.kind
                === 'plugin_services.managed_provider.start_v1'
        );
        if (
            !providerStartRequest
            || providerStartRequest.operation.kind
                !== 'plugin_services.managed_provider.start_v1'
        ) {
            throw new Error('Expected exact initial public P start request');
        }
        expect(providerStartRequest?.operation).toMatchObject({
            retained: {
                scope: {
                    pluginId: FIXTURE_PROVIDER_PLUGIN_ID,
                    providerLocalId: FIXTURE_PROVIDER_ID,
                    manifestAuthority: 'external',
                },
            },
        });
        expect(daemonOperationKinds.filter((kind) =>
            kind === 'plugin_services.managed_provider.start_v1'
        )).toHaveLength(1);
        expect(daemonOperationKinds.filter((kind) =>
            kind
                === 'plugin_services.managed_provider.materialize_agent_binding_v1'
        )).toHaveLength(1);
        const providerMaterializationRequest = daemonRequests.find(
            (request) => request.operation.kind
                === 'plugin_services.managed_provider.materialize_agent_binding_v1',
        );
        if (
            !providerMaterializationRequest
            || providerMaterializationRequest.operation.kind
                !== 'plugin_services.managed_provider.materialize_agent_binding_v1'
        ) {
            throw new Error(
                'Expected exact initial public P Agent materialization',
            );
        }
        expect(providerMaterializationRequest?.operation).toMatchObject({
            credentialPlaceholder: placeholder,
            endpointUrl: expect.stringMatching(
                /^http:\/\/127\.0\.0\.1:\d+\/v1$/u,
            ),
        });
        const custodyOperationKinds = custodyRequests.map(
            (request) => request.kind,
        );
        const runnerSuperviseRequest = custodyRequests.find(
            (request) => request.kind === 'supervise',
        );
        expect(runnerSuperviseRequest).toMatchObject({
            scope: {
                pluginId: FIXTURE_PROVIDER_PLUGIN_ID,
                providerLocalId: FIXTURE_PROVIDER_ID,
            },
            spec: {
                id: FIXTURE_PROVIDER_SERVICE_ID,
                mode: {
                    kind: 'spawn',
                    endpoint: {
                        kind: 'assignAndInject',
                        host: '127.0.0.1',
                    },
                },
                clientAccess: {
                    kind: 'hostBearer',
                    injectEnvironmentKey:
                        FIXTURE_PROVIDER_BEARER_ENV_KEY,
                },
            },
        });
        expect(custodyOperationKinds.filter((kind) =>
            kind === 'supervise'
        )).toHaveLength(1);
        expect(custodyOperationKinds.filter((kind) =>
            kind === 'projectEndpointAccess'
        )).toHaveLength(1);
        expect(custodyOperationKinds.filter((kind) =>
            kind === 'commitAdoption'
        )).toHaveLength(1);
        const commitAdoptionRequest = custodyRequests.find(
            (request) => request.kind === 'commitAdoption',
        );
        if (
            !commitAdoptionRequest
            || commitAdoptionRequest.kind !== 'commitAdoption'
        ) {
            throw new Error('Expected exact initial public P adoption');
        }
        if (
            !runnerSuperviseRequest
            || runnerSuperviseRequest.kind !== 'supervise'
        ) {
            throw new Error('Expected exact initial public P supervision');
        }
        expect(commitAdoptionRequest.claim).toEqual(
            providerStartRequest.operation.retained.scope,
        );
        expect(commitAdoptionRequest.claim).toMatchObject({
            pluginId: FIXTURE_PROVIDER_PLUGIN_ID,
            providerLocalId: FIXTURE_PROVIDER_ID,
            sourceCustody: {
                kind: 'managed',
                immutableGenerationId:
                    providerGeneration.immutableGenerationId,
            },
        });
        expect(runnerSuperviseRequest.scope).toEqual(
            commitAdoptionRequest.claim,
        );
        const retainedMarker = (await listSessionMarkers()).find(
            (marker) => marker.pid === runner.pid,
        );
        expect(retainedMarker?.runnerManagedDependencyRetentionV1)
            .toMatchObject({
                adoptedManagedProviderAuthority: {
                    pluginId: FIXTURE_PROVIDER_PLUGIN_ID,
                    sourceCustody:
                        commitAdoptionRequest.claim.sourceCustody,
                    manifestAuthority: 'external',
                    hardRevocationRevisionAtAdmission:
                        expect.any(Number),
                },
            });
        if (!retainedMarker?.runnerManagedDependencyRetentionV1) {
            throw new Error(
                'Expected canonical marker to retain exact public P authority',
            );
        }
        const turnId = 'turn-public-p-composed';
        const inputId = 'input-public-p-composed';
        await expect(composed.operations.sendTurnPrompt('prove public P', {
            turnId,
            localId: inputId,
            userMessageSeq: 17,
        })).resolves.toBeUndefined();
        const initialTurnAdmission = daemonRequests.find((request) =>
            request.operation.kind === 'turn.admission.authorize'
            && request.operation.witness.turnId === turnId
        );
        expect(initialTurnAdmission).toMatchObject({
            context: {
                sessionId,
                token: authorityA.document.capability,
            },
            operation: {
                kind: 'turn.admission.authorize',
                witness: {
                    turnId,
                    inputId,
                    userMessageSeq: 17,
                    userMessageSeqs: [],
                },
            },
        });
        expect(tracked).toMatchObject({
            agentRuntimeDaemonServiceAdmittedTurnId: turnId,
            agentRuntimeDaemonServiceAdmittedInputId: inputId,
            agentRuntimeDaemonServiceAdmittedUserMessageSeq: 17,
            agentRuntimeDaemonServiceAdmittedUserMessageSeqs: [],
        });

        composedPhase = 'A/P retained continuity';
        initialRegistryLeaseReleased = true;
        await initialRegistryLease.release();

        composedPhase = 'G/H and P/Q replacement admission';
        await commitPackedPublicHandoffFixture({
            changeService: fixtureChangeService,
            packed: agentHPacked,
        });
        await commitPackedPublicHandoffFixture({
            changeService: fixtureChangeService,
            packed: providerQPacked,
        });
        const currentGenerationAuthority =
            await readCurrentCommittedPluginGenerations(
                resolvePluginStorePaths({ happyHomeDir }),
                {},
            );
        const agentHGeneration = currentGenerationAuthority?.generations.get(
            FIXTURE_AGENT_PLUGIN_ID,
        );
        const providerQGeneration =
            currentGenerationAuthority?.generations.get(
                FIXTURE_PROVIDER_PLUGIN_ID,
            );
        if (
            !currentGenerationAuthority?.commit
            || !agentHGeneration
            || !providerQGeneration
        ) {
            throw new Error('Expected current committed H/Q generations');
        }
        composedPhase = 'G/H and P/Q current-generation continuity';
        expect(agentHGeneration.immutableGenerationId).not.toBe(
            agentGeneration.immutableGenerationId,
        );
        expect(providerQGeneration.immutableGenerationId).not.toBe(
            providerGeneration.immutableGenerationId,
        );
        expect(agentHGeneration.record).toMatchObject({
            pluginId: FIXTURE_AGENT_PLUGIN_ID,
            immutableGenerationId: agentHGeneration.immutableGenerationId,
            manifestRelativePath: '.happier-plugin/plugin.json',
        });
        expect(providerQGeneration.record).toMatchObject({
            pluginId: FIXTURE_PROVIDER_PLUGIN_ID,
            immutableGenerationId: providerQGeneration.immutableGenerationId,
            manifestRelativePath: '.happier-plugin/plugin.json',
        });
        expect(providerQGeneration.record.files).toEqual(expect.arrayContaining([
            expect.objectContaining({
                relativePath: fixtureProviderRuntimeRelativePath,
            }),
        ]));
        const canonicalProviderQBinary = await realpath(join(
            providerQGeneration.rootPath,
            ...fixtureProviderRuntimeRelativePath.split('/'),
        ));
        expect(canonicalProviderQBinary).not.toBe(canonicalProviderPBinary);

        const currentRegistryLease =
            await pluginReloadController.acquireRuntimeRegistry();
        const currentRegistry = currentRegistryLease.registry;
        expect(currentRegistry.agentRuntimesByAgentId.get(FIXTURE_AGENT_ROUTING_ID))
            .toMatchObject({
                pluginId: FIXTURE_AGENT_PLUGIN_ID,
                immutableGenerationId:
                    agentHGeneration.immutableGenerationId,
                sessionRunnerFactoryBinding: {
                    pluginId: FIXTURE_AGENT_PLUGIN_ID,
                    sourceCustody: {
                        kind: 'managed',
                        immutableGenerationId:
                            agentHGeneration.immutableGenerationId,
                        installSource: 'archive',
                    },
                    agentId: FIXTURE_AGENT_ROUTING_ID,
                    localAgentId: FIXTURE_AGENT_ID,
                    locator: {
                        module: './agentRuntime.js',
                        export: 'publicHandoffAgentRuntimeFactory',
                        runtimeApiVersion: 1,
                    },
                },
            });
        const currentProviderRuntime =
            await currentRegistry.acquireManagedProviderRuntime?.({
                pluginId: FIXTURE_PROVIDER_PLUGIN_ID,
                localId: FIXTURE_PROVIDER_ID,
            });
        expect(currentProviderRuntime).toMatchObject({
            sourceCustody: {
                kind: 'managed',
                immutableGenerationId:
                    providerQGeneration.immutableGenerationId,
                installSource: 'archive',
            },
        });
        await currentRegistryLease.release();

        await expect(composed.operations.sendTurnPrompt(
            'prove retained G after H/Q',
            {
                turnId: 'turn-public-g-retained-after-hq',
                localId: 'input-public-g-retained-after-hq',
                userMessageSeq: 18,
            },
        )).resolves.toBeUndefined();
        expect(daemonRequests).toEqual(expect.arrayContaining([
            expect.objectContaining({
                operation: expect.objectContaining({
                    kind: 'turn.admission.authorize',
                    witness: {
                        turnId: 'turn-public-g-retained-after-hq',
                        inputId: 'input-public-g-retained-after-hq',
                        userMessageSeq: 18,
                        userMessageSeqs: [],
                    },
                }),
            }),
        ]));

        const agentChild = spawned.find(isFixtureAgentChild);
        expect(agentChild?.env[FIXTURE_AGENT_PROVIDER_ENV_KEY])
            .toBe(rawBearer);
        expect(agentChild?.env[FIXTURE_AGENT_PROVIDER_ENV_KEY])
            .not.toBe(placeholder);
        expect(spawned.filter(isFixtureProviderChild))
            .toHaveLength(1);
        expect(spawned.filter(isFixtureAgentChild))
            .toHaveLength(1);
        expect(spawned.flatMap((entry) =>
            Object.entries(entry.env)
                .filter(([, value]) => value === rawBearer)
                .map(([key]) => ({ command: entry.command, key })),
        )).toEqual([
            {
                command: canonicalProviderPBinary,
                key: FIXTURE_PROVIDER_BEARER_ENV_KEY,
            },
            {
                command: agentExecutable,
                key: FIXTURE_AGENT_PROVIDER_ENV_KEY,
            },
        ]);
        composedPhase = 'P/Q stale-artifact fence and current-Q launch';
        const startCurrentProvider =
            createPublicManagedProviderRuntimeStartOperation({
                machineId,
                happyHomeDir,
                controller: pluginReloadController,
            });
        const providerQBinaryBytes = await readFile(canonicalProviderQBinary);
        await rm(canonicalProviderQBinary);
        const spawnCountBeforeStaleArtifactProbe = spawned.length;
        await expect(startCurrentProvider({
            contributionKey,
            identity: {
                pluginId: FIXTURE_PROVIDER_PLUGIN_ID,
                localId: FIXTURE_PROVIDER_ID,
            },
            request: {
                reason: 'explicitStartLocal',
                endpointTemplateIds: [FIXTURE_PROVIDER_ENDPOINT_ID],
            },
            purposeBindings: { v: 1, bindings: [] },
            isAuthorizationCurrent: () => true,
            revalidateAuthorization: async () => true,
        })).rejects.toMatchObject({
            code: 'provider_endpoint_unavailable',
        });
        expect(spawned).toHaveLength(spawnCountBeforeStaleArtifactProbe);
        await writeFile(canonicalProviderQBinary, providerQBinaryBytes, {
            mode: 0o755,
        });
        if (process.platform !== 'win32') {
            await chmod(canonicalProviderQBinary, 0o755);
        }
        const spawnCountBeforeCurrentProviderStart = spawned.length;
        await expect(startCurrentProvider({
            contributionKey,
            identity: {
                pluginId: FIXTURE_PROVIDER_PLUGIN_ID,
                localId: FIXTURE_PROVIDER_ID,
            },
            request: {
                reason: 'explicitStartLocal',
                endpointTemplateIds: [FIXTURE_PROVIDER_ENDPOINT_ID],
            },
            purposeBindings: { v: 1, bindings: [] },
            isAuthorizationCurrent: () => true,
            revalidateAuthorization: async () => true,
        })).resolves.toEqual({ status: 'running' });
        expect(spawned).toHaveLength(
            spawnCountBeforeCurrentProviderStart + 1,
        );
        const currentProviderChild =
            spawned[spawnCountBeforeCurrentProviderStart];
        if (!currentProviderChild) {
            throw new Error('Expected current Q managed Provider child');
        }
        expect(await realpath(currentProviderChild.command))
            .toBe(canonicalProviderQBinary);
        expect(currentProviderChild).not.toBe(providerChild);
        expect(currentProviderChild.env.FIXTURE_PROVIDER_GENERATION).toBe('Q');
        expect(providerChild?.disposed).not.toHaveBeenCalled();
        expect(spawned.filter(isFixtureProviderChild)).toHaveLength(2);
        composedPhase = 'P/Q continuity assertions';
        const hardRevocationRevision =
            currentGenerationAuthority.commit.revision + 1;
        const postHardRevocationRetainRevision =
            hardRevocationRevision + 1;
        expect(providerChild?.disposed).not.toHaveBeenCalled();
        expectDesiredCurrentProviderRuntimeResolutionCount(0);
        expect(spawned.filter(isFixtureProviderChild))
            .toHaveLength(2);
        await expect(readPreparedImmutablePluginGeneration({
            paths: resolvePluginStorePaths({ happyHomeDir }),
            immutableGenerationId:
                agentGeneration.immutableGenerationId,
        })).resolves.toMatchObject({
            record: {
                pluginId: FIXTURE_AGENT_PLUGIN_ID,
            },
        });

        composedPhase = 'B authority rotation continuity';
        const daemonRuntimeB = await startDaemonAuthorityHost();
        const controlInputB = testState.controlInputs.get(
            daemonRuntimeB.controlPort,
        );
        const daemonServicesB =
            controlInputB?.agentRuntimeDaemonServices;
        if (!daemonServicesB) {
            throw new Error(
                'Expected rotated daemon B Agent-runtime service authority',
            );
        }
        const authorityB = await rotateDaemonAuthority(
            daemonRuntimeB.controlPort,
        );
        expect(authorityB.capabilityDigest).not.toBe(
            authorityA.capabilityDigest,
        );
        expect(authorityB.document.capability).not.toBe(
            authorityA.document.capability,
        );
        expect(authorityB.document.capability).not.toBe(rawBearer);
        expect(authorityB.document.httpPort).toBe(
            daemonRuntimeB.controlPort,
        );
        expect(authorityB.document.runner).toEqual(
            authorityA.document.runner,
        );
        expect(authorityB.document.retainedAgent).toEqual(
            authorityA.document.retainedAgent,
        );
        currentDaemonAuthority = authorityB;
        const staleAuthorityAResponse = await fetch(
            `http://127.0.0.1:${daemonRuntimeB.controlPort}${AGENT_RUNTIME_DAEMON_SERVICES_PATH}`,
            {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'x-happier-daemon-token': authorityA.document.capability,
                },
                body: JSON.stringify({
                    ...providerStartRequest,
                    context: {
                        sessionId,
                        token: authorityA.document.capability,
                    },
                }),
            },
        );
        expect(staleAuthorityAResponse.status).toBe(403);
        const invocationServices = observedPluginServices.current;
        if (!invocationServices) {
            throw new Error(
                'Expected the runner invocation PluginServices',
            );
        }
        await expect(
            invocationServices.storage.daemonSession.get(
                'daemon-b-retained-public-p-probe',
            ),
        ).resolves.toBeNull();

        const adoptedPublicP =
            await managedServicesCustodyPort.dispatch({
                v: 1,
                kind: 'readAdoptedPublicOutcome',
                claim: commitAdoptionRequest.claim,
            });
        expect(adoptedPublicP).toMatchObject({
            kind: 'adoptedPublicOutcome',
            outcome: {
                operationClaimId:
                    commitAdoptionRequest.claim.operationClaimId,
                endpoints: [{
                    endpointUrl:
                        providerMaterializationRequest.operation.endpointUrl,
                }],
            },
        });
        expect(daemonRequests.filter((request) =>
            request.operation.kind
                === 'plugin_services.managed_provider.start_v1'
        )).toHaveLength(2);
        expect(custodyRequests.filter((request) =>
            request.kind === 'supervise'
        )).toHaveLength(1);
        expect(custodyRequests.filter((request) =>
            request.kind === 'commitAdoption'
        )).toHaveLength(1);
        const physicalPublicPStarts = custodyRequests.filter((request) =>
            request.kind === 'supervise'
            && request.scope.operationClaimId
                === commitAdoptionRequest.claim.operationClaimId
        );
        const physicalNonPStarts = custodyRequests.filter((request) =>
            request.kind === 'supervise'
            && request.scope.operationClaimId
                !== commitAdoptionRequest.claim.operationClaimId
        );
        expect(physicalPublicPStarts).toHaveLength(1);
        expect(physicalNonPStarts).toHaveLength(0);
        expect(spawned.filter(isFixtureProviderChild))
            .toHaveLength(2);
        expectDesiredCurrentProviderRuntimeResolutionCount(0);
        await stopDaemonRuntime(daemonRuntimeA);
        expect(providerChild?.disposed).not.toHaveBeenCalled();

        composedPhase = 'B admitted invocation after grant withdrawal';
        const scopeKey = resolveAccountSettingsScopeKey({ token: ACCOUNT_TOKEN });
        const publishProviderConnections = (settings: typeof providerSettings, revision: number) => {
            expect(commitActiveProviderConnectionsCatalog({
                scopeKey,
                lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
                catalog: providerConnections(settings, revision),
            })).toBe(true);
        };
        publishProviderConnections(ProviderSettingsV1Schema.parse({
            ...providerSettings,
            machineGrants: [],
        }), 2);
        await expect(
            invocationServices.storage.daemonSession.get('admitted-services-after-grant-withdrawal'),
        ).resolves.toBeNull();

        const preparedInB = daemonRequests.findLast((request) =>
            request.operation.kind === 'plugin_services.prepare_v1'
        );
        if (!preparedInB) throw new Error('Expected the retained invocation preparation in daemon B');

        const dispatchRetainedRequest = async (
            request: typeof providerStartRequest | typeof preparedInB,
            authority: typeof authorityA,
            requestId: string,
        ): Promise<unknown> => {
            const response = await fetch(
                `http://127.0.0.1:${authority.document.httpPort}${AGENT_RUNTIME_DAEMON_SERVICES_PATH}`,
                {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/json',
                        'x-happier-daemon-token': authority.document.capability,
                    },
                    body: JSON.stringify({
                        ...request,
                        context: { sessionId, token: authority.document.capability },
                        operation: { ...request.operation, requestId },
                    }),
                },
            );
            return await response.json();
        };
        await expect(dispatchRetainedRequest(
            providerStartRequest,
            authorityB,
            'admitted-provider-after-grant-withdrawal',
        )).resolves.toMatchObject({ ok: true });
        expect(providerChild?.disposed).not.toHaveBeenCalled();

        composedPhase = 'C authority rotation continuity';
        const daemonRuntimeC = await startDaemonAuthorityHost();
        const controlInputC = testState.controlInputs.get(
            daemonRuntimeC.controlPort,
        );
        const daemonServicesC =
            controlInputC?.agentRuntimeDaemonServices;
        if (!daemonServicesC) {
            throw new Error(
                'Expected policy-restored daemon Agent-runtime authority',
            );
        }
        const authorityC = await rotateDaemonAuthority(
            daemonRuntimeC.controlPort,
        );
        expect(authorityC.capabilityDigest).not.toBe(
            authorityB.capabilityDigest,
        );
        expect(authorityC.document.capability).not.toBe(
            authorityB.document.capability,
        );
        expect(authorityC.document.capability).not.toBe(rawBearer);
        expect(authorityC.document.runner).toEqual(
            authorityA.document.runner,
        );
        expect(authorityC.document.retainedAgent).toEqual(
            authorityA.document.retainedAgent,
        );
        currentDaemonAuthority = authorityC;
        const staleAuthorityBResponse = await fetch(
            `http://127.0.0.1:${daemonRuntimeC.controlPort}${AGENT_RUNTIME_DAEMON_SERVICES_PATH}`,
            {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'x-happier-daemon-token': authorityB.document.capability,
                },
                body: JSON.stringify({
                    ...providerStartRequest,
                    context: {
                        sessionId,
                        token: authorityB.document.capability,
                    },
                }),
            },
        );
        expect(staleAuthorityBResponse.status).toBe(403);
        composedPhase = 'C fresh admission after grant withdrawal';
        await expect(dispatchRetainedRequest(
            preparedInB,
            authorityC,
            'fresh-admission-after-grant-withdrawal',
        )).resolves.toMatchObject({
            ok: false,
            error: { code: 'plugin_services_managed_provider_authority_unavailable' },
        });
        expect(providerChild?.disposed).not.toHaveBeenCalled();
        publishProviderConnections(providerSettings, 3);
        await expect(dispatchRetainedRequest(
            preparedInB,
            authorityC,
            'fresh-admission-after-grant-restoration',
        )).resolves.toMatchObject({ ok: true });
        expect(providerChild?.disposed).not.toHaveBeenCalled();
        expect(custodyRequests.filter((request) =>
            request.kind === 'supervise'
        )).toHaveLength(1);

        await stopDaemonRuntime(daemonRuntimeB);

        composedPhase = 'C hard-revocation continuity';
        pluginReloadController.publishDurableRunningSessionDisposition({
            durableRevision: hardRevocationRevision,
            changedPluginIds: [FIXTURE_PROVIDER_PLUGIN_ID],
            runningSessionDisposition: 'revokeRunningSessions',
            runningSessionRevocationScope: {
                kind: 'immutableGeneration',
                pluginId: FIXTURE_PROVIDER_PLUGIN_ID,
                immutableGenerationId:
                    providerGeneration.immutableGenerationId,
            },
        });
        await vi.waitFor(() => {
            expect(providerChild?.disposed).toHaveBeenCalledOnce();
            expect(tracked.agentRuntimeRunnerRestartDisposition)
                .toBeUndefined();
            expect(tracked.runnerAgentSourceCustodyV1)
                .toEqual(authorityC.document.retainedAgent.sourceCustody);
            expect(tracked.agentRuntimeDaemonServiceCapabilityHash)
                .toBe(authorityC.capabilityDigest);
        });
        expect(tracked).not.toHaveProperty(
            'agentRuntimeDaemonServiceExecutionGrant',
        );
        await vi.waitFor(() => {
            expect(custodyRequests.filter((request) =>
                request.kind === 'fenceHardRevocation'
            )).toHaveLength(1);
        });
        expect(currentProviderChild?.disposed).not.toHaveBeenCalled();
        await vi.waitFor(async () => {
            const markerAfterHardRevocation =
                (await listSessionMarkers()).find(
                    (marker) => marker.pid === runner.pid,
                );
            expect(markerAfterHardRevocation).toBeDefined();
            expect(markerAfterHardRevocation
                ?.runnerManagedDependencyRetentionV1)
                .toBeDefined();
            expect(markerAfterHardRevocation
                ?.runnerManagedDependencyRetentionV1
                ?.adoptedManagedProviderAuthority)
                .toBeUndefined();
        });
        await expect(
            managedServicesCustodyPort.dispatch({
                v: 1,
                kind: 'readAdoptedPublicOutcome',
                claim: commitAdoptionRequest.claim,
            }),
        ).resolves.toMatchObject({
            kind: 'adoptedPublicOutcome',
            outcome: null,
        });
        await vi.waitFor(async () => {
            expect(JSON.parse(await readFile(authorityFilePath, 'utf8')))
                .toEqual(authorityC.document);
            const authorityLockPrefix =
                `${basename(authorityFilePath)}.lock`;
            const remainingAuthorityLockArtifacts = (
                await readdir(dirname(authorityFilePath))
            ).filter((entry) => entry.startsWith(authorityLockPrefix));
            expect(remainingAuthorityLockArtifacts).toEqual([]);
        });
        pluginReloadController.publishDurableRunningSessionDisposition({
            durableRevision: postHardRevocationRetainRevision,
            changedPluginIds: [FIXTURE_PROVIDER_PLUGIN_ID],
            runningSessionDisposition: 'retainRunningSessions',
        });
        expect(tracked.runnerAgentSourceCustodyV1)
            .toEqual(authorityC.document.retainedAgent.sourceCustody);
        expect(tracked.agentRuntimeDaemonServiceCapabilityHash)
            .toBe(authorityC.capabilityDigest);
        await expect(dispatchRetainedRequest(
            providerStartRequest,
            authorityC,
            'post-hard-revoke-resurrection-probe',
        )).resolves.toMatchObject({
            ok: false,
            error: {
                code:
                    'plugin_services_managed_provider_authority_unavailable',
            },
        });
        expect(spawned.filter(isFixtureProviderChild))
            .toHaveLength(2);
        expect(spawned.filter(isFixtureAgentChild))
            .toHaveLength(1);
        expect(custodyRequests.filter((request) =>
            request.kind === 'supervise'
        )).toHaveLength(1);
        expect(custodyRequests.filter((request) =>
            request.kind === 'commitAdoption'
        )).toHaveLength(1);
        expect(custodyRequests.filter((request) =>
            request.kind === 'supervise'
            && request.scope.operationClaimId
                !== commitAdoptionRequest.claim.operationClaimId
        )).toHaveLength(0);
        expectDesiredCurrentProviderRuntimeResolutionCount(0);
        await stopDaemonRuntime(daemonRuntimeC);

        await composed.operations.resetOrDisposeRuntime();
        expect(providerChild?.disposed).toHaveBeenCalledOnce();
        expect(agentChild?.disposed).toHaveBeenCalledOnce();
        expect(currentProviderChild?.disposed).not.toHaveBeenCalled();
        await pluginReloadController.shutdown({ timeoutMs: 5_000 });
        expect(currentProviderChild?.disposed).toHaveBeenCalledOnce();
        expect(leaseReleases.length).toBeGreaterThan(0);
        expect(leaseReleases.every((release) =>
            release.mock.calls.length === 1
        )).toBe(true);
        expect(runtimeSend).toHaveBeenCalledTimes(2);
        expect(callSessionRpc).toHaveBeenCalled();
        composedPhase = 'complete';
    }, 180_000);
});
