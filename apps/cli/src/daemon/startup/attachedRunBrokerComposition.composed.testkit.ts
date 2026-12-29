/**
 * Composition for the attached-Run Team credential journeys
 * (`teams-lane-10/PLAN.md` §2.3). Real owners end to end:
 * `createExecutionRunBridgeRuntime` → Run provider launch → the Session
 * client's Run host adapter → the parent Session's native runtime → the Runner
 * Agent source → the runner's daemon-service client → the daemon's
 * `startDaemonSessionControlRuntime` dispatcher guard.
 *
 * The calling test file owns the boundary module mocks (daemon loopback control
 * server, OS process identity, Home network reads) and hands their hoisted
 * state in. Each journey owns the reload controller for its temporary daemon Home.
 */
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';

import { expect, vi } from 'vitest';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol';

import { reloadConfiguration } from '@/configuration';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { resolveHostSessionRuntimeFactoryResult } from '@/agent/runtime/session/loop/factoryResult';
import { createExecutionRunBridgeRuntime } from '@/agent/runtime/bridges/executionRun/createExecutionRunBridgeRuntime';
import type { ExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/executionRunHostRuntime';
import { createNativeAgentRuntimeSessionPlanFixture as createNativeAgentRuntimeSessionPlan } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession.composed.testkit';
import { projectEngineRuntimeContributionFromAgent } from '@/agent/runtime/registry/engineRegistry/contributions';
import type { NativeAgentSessionHostServiceOwners } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionHostServiceOwners';
import type {
    NativeAgentSessionInteractionHostBinding,
    ResolvedCliEngineRegistry,
} from '@/agent/runtime/registry/engineRegistryTypes';
import { createRunnerAgentSessionRuntimeSource } from '@/agent/runtime/session/process/runnerAgentSessionRuntimeSource';
import {
    AGENT_RUNTIME_DAEMON_SERVICES_PATH,
    AgentRuntimeDaemonServiceRequestV1Schema,
    type AgentRuntimeDaemonServiceRequestV1,
} from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { registerSessionClientRuntimeHandlers } from '@/api/session/client/executionRuns/registerSessionClientRuntimeHandlers';
import { applySessionRuntimeControls } from '@/api/session/sessionRuntimeControls';
import type { SessionRuntimeControls } from '@/rpc/handlers/sessionControls';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { Metadata } from '@/api/types';
import { createAgentRuntimeDaemonServiceAuthorityPath } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { refreshTrackedRunnerAgentRuntimeDaemonServiceAuthority } from '@/daemon/agentRuntime/refreshTrackedRunnerAgentRuntimeDaemonServiceAuthority';
import {
    PUBLIC_HANDOFF_AGENT_ID,
    PUBLIC_HANDOFF_AGENT_PLUGIN_ID,
    PUBLIC_HANDOFF_AGENT_PROVIDER_ENV_KEY,
    writePublicHandoffAgentPluginFixture,
} from '@/daemon/agentRuntime/runnerManagedProviderPublicHandoff.fixture';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import {
    hashProcessCommand,
    updateSessionMarkerAgentRuntimeDaemonServiceAuthorityPath,
    writeSessionMarker,
} from '@/daemon/sessionRegistry';
import type { TrackedSession } from '@/daemon/types';
import { createDaemonPluginChangeService } from '@/plugins/daemon/changeService';
import { createDaemonPathPluginChangePreparer } from '@/plugins/daemon/pathChangePreparer';
import { PLUGIN_MANIFEST_RELATIVE_PATH } from '@/plugins/store/paths';
import { createDaemonPluginRegistryRuntimeLifecycle } from '@/plugins/runtime/reload/registryRuntimeLifecycle';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import type { createEnvKeyScope } from '@/testkit/env/envScope';

import { startDaemonSessionControlRuntime } from './startDaemonSessionControlRuntime';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

export const PARENT_AGENT_ID = `${PUBLIC_HANDOFF_AGENT_PLUGIN_ID}/${PUBLIC_HANDOFF_AGENT_ID}`;
export const RUN_AGENT_ID = 'acme.run-agent/run-agent';
export const PARENT_AGENT_TARGET_KEY = buildBackendTargetKeyV2({ kind: 'backend', backendId: PARENT_AGENT_ID });
export const RUN_AGENT_TARGET_KEY = buildBackendTargetKeyV2({ kind: 'backend', backendId: RUN_AGENT_ID });

export type AttachedRunCompositionTestState = {
    controlInputs: Map<number, unknown>;
    readProcessIdentityByPid: ReturnType<typeof vi.fn>;
    sessionInteractionHosts: unknown[];
    acceptedTeamCredentialBinding: unknown;
};

function createSessionHostServiceOwners(): NativeAgentSessionHostServiceOwners {
    return Object.freeze({
        features: Object.freeze({ isEnabled: () => false }),
        happierTools: Object.freeze({ readPluginToolCatalog: async () => Object.freeze([]) }),
        sessionHooks: Object.freeze({
            observeSessionHook: async () => undefined,
            startServer: async () => Object.freeze({ port: 4312, stop: () => undefined, dispose: async () => undefined }),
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
                follow: async () => Object.freeze({ id: 'follow-1', drainNow: async () => undefined, close: async () => undefined }),
            }),
        }),
        accountUsage: Object.freeze({
            resolveSourceContext: async () => null,
            recordSnapshot: async () => ({ status: 'unavailable' as const, reason: 'daemon_unavailable' as const }),
            adoptProvisionalRecord: async () => ({ status: 'unavailable' as const, reason: 'daemon_unavailable' as const }),
        }),
        auth: Object.freeze({
            services: Object.freeze({
                refreshRuntimeAuth: async () => ({ status: 'unavailable' as const, reason: 'test' }),
            }),
        }),
        mcp: Object.freeze({ resolveForSession: async () => Object.freeze([]) }),
        toolExecution: Object.freeze({
            before: async (request: { input: unknown }) => ({ status: 'continue' as const, input: request.input }),
            observeAfter: async () => undefined,
        }) as NativeAgentSessionHostServiceOwners['toolExecution'],
        dispose: async () => undefined,
    });
}

/**
 * The Run's Agent: the plugin runtime whose `createExecutionRunBackend` launch
 * is the Agent process. It records exactly what that process would receive.
 */
function createRunAgent() {
    const launches: Array<Readonly<{
        runId: string | undefined;
        providerBinding: unknown;
        env: Readonly<Record<string, string>>;
    }>> = [];
    const createExecutionRunBackend = (options: Record<string, unknown>): ExecutionRunHostRuntime => {
        const isolation = options.isolation as { env?: Record<string, string> } | undefined;
        launches.push(Object.freeze({
            runId: options.runId as string | undefined,
            providerBinding: options.providerBinding,
            env: Object.freeze({ ...(isolation?.env ?? {}) }),
        }));
        const lifetime = new AbortController();
        return {
            readResumeSupport: async () => false,
            provisionRuntime: async () => ({ runtimeId: `agent-${String(options.runId)}` }),
            deliverInput: async () => ({ status: 'admitted' as const }),
            getRuntimeLifetimeSignal: () => lifetime.signal,
            cancel: async () => undefined,
            subscribeMessages: () => () => undefined,
            waitForTurnCompletion: async () => undefined,
            dispose: async () => {
                lifetime.abort();
            },
        } as unknown as ExecutionRunHostRuntime;
    };
    // Only the Run Agent's engine resolution is supplied; every host step above
    // and below it is the production owner. A Run may use another Agent or,
    // when it inherits, its parent Session's own Agent.
    const engineRegistry = {
        resolveForBackendId: async (backendId: string) => backendId === RUN_AGENT_ID || backendId === PARENT_AGENT_ID
            ? {
                backendId,
                agentId: backendId,
                provenance: 'external',
                runtimeOwner: { selected: { kind: 'plugin_engine' } },
                backend: { id: backendId, agentId: backendId, provenance: 'external' },
                agent: { id: backendId, provenance: 'external' },
                engineAdapter: { runtimeCore: { createExecutionRunBackend } },
                executionSurfaces: {},
                diagnostics: [],
            }
            : null,
    } as unknown as ResolvedCliEngineRegistry;
    return { launches, engineRegistry };
}

/**
 * Composes the parent Session, the real daemon dispatcher and the Session
 * client's Run host exactly as production does, with the parent Session on
 * resource A over `parentDeliveryMode`.
 */
export async function composeAttachedRunJourney(params: Readonly<{
    cleanups: Array<() => void | Promise<void>>;
    parentDeliveryMode: 'brokered' | 'direct';
    /** The calling test file's hoisted boundary state, which its module mocks read. */
    testState: AttachedRunCompositionTestState;
    envScope: ReturnType<typeof createEnvKeyScope>;
    withOptionalPromptAsset?: boolean;
}>) {
    const { cleanups, parentDeliveryMode, testState, envScope } = params;
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-attached-run-broker-'));
    const agentPluginRoot = await mkdtemp(join(tmpdir(), 'happier-attached-run-agent-plugin-'));
    cleanups.push(async () => {
        const options = { recursive: true, force: true, maxRetries: 5, retryDelay: 25 } as const;
        await rm(happyHomeDir, options);
        await rm(agentPluginRoot, options);
    });
    // --- The parent Session's Agent: a real managed plugin generation. ---
    await writePublicHandoffAgentPluginFixture({ pluginRoot: agentPluginRoot, version: '1.0.0', generation: 'G' });
    if (params.withOptionalPromptAsset) {
        const entrypointPath = join(agentPluginRoot, 'index.ts');
        const entrypoint = await readFile(entrypointPath, 'utf8');
        const insertionPoint = '  systemTools: {';
        if (!entrypoint.includes(insertionPoint)) throw new Error('Expected the fixture Agent declaration');
        // AUTO selection must retain the available asset and omit its disabled peer.
        await writeFile(entrypointPath, entrypoint.replace(insertionPoint, [
            '  resources: {',
            "    'startup-text': { kind: 'prompt', path: 'agentRuntime.ts', contentType: 'text/plain' },",
            '  },',
            '  promptAssets: {',
            "    'available-startup': { kind: 'context', resource: 'startup-text',",
            `      target: { kind: 'agent', agent: ${JSON.stringify(PUBLIC_HANDOFF_AGENT_ID)} } },`,
            "    'optional-disabled-startup': { kind: 'guidelines', resource: 'startup-text',",
            `      target: { kind: 'agent', agent: ${JSON.stringify(PUBLIC_HANDOFF_AGENT_ID)} },`,
            "      availability: { disabledWhen: { fact: 'plugin.enabled', operator: 'equals', value: true }, disabledReason: 'Optional fixture is disabled' } },",
            '  },',
            insertionPoint,
        ].join('\n')), 'utf8');
    }
    // The Run journey starts with a published Agent generation. Stage the shared
    // fixture with the workspace SDK so installation stays local and offline.
    const pluginRoot = join(agentPluginRoot, 'portable');
    const manifestPath = join(pluginRoot, PLUGIN_MANIFEST_RELATIVE_PATH);
    const daemonPath = join(pluginRoot, 'dist', 'index.js');
    await build({
        entryPoints: [join(agentPluginRoot, 'index.ts'), join(agentPluginRoot, 'agentRuntime.ts')],
        outdir: join(pluginRoot, 'dist'),
        bundle: true,
        platform: 'node',
        format: 'esm',
        conditions: ['happier-source'],
        alias: {
            '@happier-dev/plugin-sdk': fileURLToPath(new URL(
                '../../../../../packages/plugin-sdk/src/definePlugin.ts', import.meta.url,
            )),
        },
    });
    await writeFile(join(pluginRoot, 'package.json'), JSON.stringify({ type: 'module' }));
    const { manifest } = await import(pathToFileURL(daemonPath).href);
    await mkdir(dirname(manifestPath), { recursive: true });
    await writeFile(manifestPath, JSON.stringify(manifest));
    if (params.withOptionalPromptAsset) {
        await copyFile(join(agentPluginRoot, 'agentRuntime.ts'), join(pluginRoot, 'agentRuntime.ts'));
    }

    envScope.patch({ HAPPIER_HOME_DIR: happyHomeDir });
    reloadConfiguration();
    const reloadController = createPluginReloadController({ happyHomeDir });
    cleanups.push(async () => {
        await reloadController.shutdown({ timeoutMs: 5_000 });
    });
    const changeService = createDaemonPluginChangeService({
        prepare: createDaemonPathPluginChangePreparer({
            happyHomeDir,
            runtimeLifecycle: createDaemonPluginRegistryRuntimeLifecycle({ happyHomeDir, reloadController }),
        }),
    });
    cleanups.push(async () => await changeService.shutdown());
    const review = await changeService.requestPluginChange({ kind: 'installPath', locator: pluginRoot });
    if (review.kind !== 'reviewRequired') {
        throw new Error(`Expected the parent Agent installation review, received ${JSON.stringify(review)}`);
    }
    const installed = await changeService.decidePluginChange({
        pendingChangeId: review.pendingChangeId,
        decision: 'installAndTrust',
    });
    expect(installed, JSON.stringify(installed)).toMatchObject({
        kind: 'committed',
        pluginId: PUBLIC_HANDOFF_AGENT_PLUGIN_ID,
    });
    const registryLease = await reloadController.acquireRuntimeRegistry();
    cleanups.push(async () => await registryLease.release());
    const registry = registryLease.registry;
    const retainedAgent = registry.agentRuntimesByAgentId.get(PARENT_AGENT_ID)?.sessionRunnerFactoryBinding;
    const parentAgent = registry.contributes.agentDefinitionsById.get(PARENT_AGENT_ID);
    if (!retainedAgent || !parentAgent) throw new Error('Expected the committed parent Agent runner binding');

    // --- The parent Session on resource A, tracked by the daemon. ---
    const sessionId = 'session-attached-run-broker';
    const machineId = 'machine-attached-run-broker';
    const runnerProcessStartTimeMs = 1_717_171_717_000;
    const runnerProcessCommand = [
        process.execPath,
        '/opt/happier/versions/attached-run-broker/package-dist/index.mjs',
        PARENT_AGENT_ID,
    ].map((value) => JSON.stringify(value)).join(' ');
    testState.readProcessIdentityByPid.mockImplementation(async (pid: number) => pid === process.pid
        ? { pid, processStartTimeMs: runnerProcessStartTimeMs, command: runnerProcessCommand }
        : null);
    const runner = Object.freeze({
        pid: process.pid,
        processStartTimeMs: runnerProcessStartTimeMs,
        processCommandHash: hashProcessCommand(runnerProcessCommand),
    });
    const parentModelSelection = Object.freeze({
        v: 1 as const,
        updatedAt: 2,
        ref: Object.freeze({ agentTargetKey: PARENT_AGENT_TARGET_KEY, providerConnectionId: null, modelId: 'model-a' }),
    });
    const parentTeamCredentialBinding = Object.freeze({
        v: 1 as const,
        slot: Object.freeze({ kind: 'provider_model' as const }),
        resourceId: 'resource-a',
        expectedResourceRevision: 3,
        deliveryMode: parentDeliveryMode,
        teamId: 'team-a',
    });
    testState.acceptedTeamCredentialBinding = Object.freeze({
        ...parentTeamCredentialBinding,
        providerModelSelection: {
            agentTargetKey: parentModelSelection.ref.agentTargetKey,
            modelId: parentModelSelection.ref.modelId,
        },
    });
    const tracked: TrackedSession = {
        trackingKey: legacyPidSessionTrackingKey(process.pid),
        pid: process.pid,
        sessionRunnerPid: process.pid,
        startedBy: 'daemon',
        happySessionId: sessionId,
        processStartTimeMs: runner.processStartTimeMs,
        processCommandHash: runner.processCommandHash,
        spawnOptions: {
            directory: happyHomeDir,
            backendTarget: { kind: 'backend', backendId: PARENT_AGENT_ID },
            modelSelection: parentModelSelection,
            teamCredentialBindings: [parentTeamCredentialBinding],
        },
        runnerAgentInvocationContext: { cwd: happyHomeDir, environment: {}, providerBindingActive: false },
        runnerAgentBootstrapIdentity: { agentId: PARENT_AGENT_ID, backendId: PARENT_AGENT_ID },
    };
    await writeSessionMarker({
        trackingKey: tracked.trackingKey,
        pid: runner.pid,
        happySessionId: sessionId,
        startedBy: 'daemon',
        processStartTimeMs: runner.processStartTimeMs,
        processCommandHash: runner.processCommandHash,
    });

    // --- Home broker open: the network boundary behind the daemon guard. ---
    const homeCleanups: Array<ReturnType<typeof vi.fn>> = [];
    const openTeamCredentialProviderBinding = vi.fn(async (input: Readonly<{
        resourceId: string;
        modelId: string;
        deliveryMode: string;
    }>) => {
        const cleanup = vi.fn(async () => undefined);
        homeCleanups.push(cleanup);
        return {
            providerBinding: {
                source: { kind: 'team_resource' as const, resourceId: input.resourceId, resourceRevision: 5 },
                model: { id: input.modelId, name: input.modelId },
                upstream: {
                    protocol: 'openai-responses' as const,
                    normalizedUrl: 'http://127.0.0.1:43123/v1',
                    credential: 'apiKey' as const,
                },
                materialization: { v: 1 as const, kind: 'spawnEnv' as const },
            },
            environmentOverlay: [{
                name: PUBLIC_HANDOFF_AGENT_PROVIDER_ENV_KEY,
                value: `scoped-${input.deliveryMode}-${input.resourceId}`,
                source: 'provider' as const,
            }],
            additionalRedactionValues: [`scoped-${input.deliveryMode}-${input.resourceId}`],
            cleanup,
        };
    });

    // --- The real daemon dispatcher. ---
    const trackedSessionsByKey = new Map([[tracked.trackingKey, tracked]]);
    const daemon = await startDaemonSessionControlRuntime({
        pluginRuntimeController: reloadController,
        machineId,
        serverId: 'server-attached-run-broker',
        serverBaseUrl: 'https://account.example.test',
        credentials: {
            token: 'token-attached-run-broker',
            encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
        },
        daemonSessionMutationCustody: {
            stageTranscriptMessage: async () => { throw new Error('Unexpected recording attachment in this fixture'); },
            stageTranscriptEvent: async () => ({ persisted: true, delivered: true }),
        },
        api: {} as never,
        openTeamCredentialProviderBinding,
        connectedServicesMaterializationBaseDir: join(happyHomeDir, 'connected-services'),
        getConnectedServiceRefreshCoordinator: () => null,
        getConnectedServiceQuotasCoordinator: () => null,
        trackedSessionsByKey,
        spawnAwaiterByKey: new Map(),
        spawnResultResolverByKey: new Map(),
        spawnWebhookTimeoutByKey: new Map(),
        getApiMachineForSessions: () => null,
        spawnResourceCleanupByKey: new Map(),
        sessionAttachCleanupByKey: new Map(),
        connectedServicesRestartRequestedSessions: new Set(),
        beforeShutdown: vi.fn(),
        onHappySessionWebhook: vi.fn(),
        requestShutdown: vi.fn(),
        processEnv: {},
    });
    cleanups.push(async () => await daemon.stopControlServer());
    const controlInput = testState.controlInputs.get(daemon.controlPort) as
        Parameters<typeof startDaemonControlServer>[0] | undefined;
    const daemonServices = controlInput?.agentRuntimeDaemonServices;
    if (!daemonServices) throw new Error('Expected the daemon Agent-runtime service dispatcher');

    const authorityFilePath = await createAgentRuntimeDaemonServiceAuthorityPath({
        happyHomeDir,
        publicReleaseRing: 'stable',
    });
    tracked.agentRuntimeDaemonServiceAuthorityFilePath = authorityFilePath;
    await expect(updateSessionMarkerAgentRuntimeDaemonServiceAuthorityPath({
        trackingKey: tracked.trackingKey, pid: runner.pid,
        sessionId,
        processCommandHash: runner.processCommandHash,
        processStartTimeMs: runner.processStartTimeMs,
        authorityFilePath,
    })).resolves.toBe(true);
    // --- Loopback HTTP boundary: runner requests reach the real dispatcher.
    // The runner's client owns its own dispatcher, so it needs a real listener. ---
    const daemonRequests: AgentRuntimeDaemonServiceRequestV1[] = [];
    const loopback = createServer(async (incoming, outgoing) => {
        const reply = (status: number, body: unknown) =>
            outgoing.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
        try {
            if (incoming.url !== AGENT_RUNTIME_DAEMON_SERVICES_PATH) return reply(404, {});
            const cancellation = new AbortController();
            outgoing.once('close', () => { if (!outgoing.writableEnded) cancellation.abort(); });
            const chunks: Buffer[] = [];
            for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
            const request = AgentRuntimeDaemonServiceRequestV1Schema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
            if (incoming.headers['x-happier-daemon-token'] !== authority.document.capability
                || request.context.token !== authority.document.capability) {
                return reply(403, { ok: false, error: { code: 'agent_runtime_daemon_service_forbidden', message: 'forbidden' } });
            }
            daemonRequests.push(request);
            const response = await daemonServices.dispatch(request, {
                sessionId,
                runner: authority.document.runner,
                retainedAgent: authority.document.retainedAgent,
                invocationContext: tracked.runnerAgentInvocationContext!,
                trackedSession: tracked,
                isCurrent: async () => trackedSessionsByKey.get(tracked.trackingKey) === tracked,
                signal: cancellation.signal,
            });
            return reply(200, response);
        } catch {
            return reply(500, {});
        }
    });
    await new Promise<void>((resolve, reject) => {
        loopback.once('error', reject);
        loopback.listen(0, '127.0.0.1', resolve);
    });
    cleanups.push(async () => {
        loopback.closeAllConnections();
        await new Promise<void>(resolve => loopback.close(() => resolve()));
    });
    const loopbackAddress = loopback.address();
    if (!loopbackAddress || typeof loopbackAddress === 'string') throw new Error('Expected the daemon loopback listener');
    const authority = await refreshTrackedRunnerAgentRuntimeDaemonServiceAuthority({
        happyHomeDir,
        publicReleaseRing: 'stable',
        httpPort: loopbackAddress.port,
        sessionId,
        tracked,
        resolveCurrentRetainedAgent: () => retainedAgent,
        readProcessIdentityByPidFn: testState.readProcessIdentityByPid,
    });

    // No other HTTP leaves this fixture.
    vi.stubGlobal('fetch', vi.fn(async () =>
        new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })));

    // --- The runner: its Agent source and the parent Session's native runtime. ---
    const source = await createRunnerAgentSessionRuntimeSource({
        happyHomeDir,
        publicReleaseRing: 'stable',
        authorityFilePath,
        expectedSessionId: sessionId,
    });
    if (!source) throw new Error('Expected the current Runner Agent runtime source');
    cleanups.push(async () => await source.retire?.());

    const parentMetadata = {
        ...createTestMetadata({ path: happyHomeDir, machineId }),
        modelSelectionIntentV2: {
            v: 2,
            updatedAt: 2,
            ref: {
                source: 'team_resource',
                resourceId: 'resource-a',
                teamId: 'team-a',
                expectedResourceRevision: 3,
                deliveryMode: parentDeliveryMode,
                agentTargetKey: PARENT_AGENT_TARGET_KEY,
                modelId: 'model-a',
            },
        },
    } as Metadata;
    // The offline Session transport retains the real Run manager, just as the
    // live client does; worker reads delegate to that owner rather than a stub.
    let workerUpdateSource: Parameters<ApiSessionClient['setExecutionRunWorkerUpdateSource']>[0] | undefined;
    const session = createMutableApiSessionClientFixture<Metadata>({
        sessionId,
        metadata: parentMetadata,
        overrides: {
            setExecutionRunWorkerUpdateSource: (source) => { workerUpdateSource = source; },
            takeExecutionRunWorkerUpdate: async (signal) => await workerUpdateSource?.takeWorkerUpdate(sessionId, signal) ?? null,
        },
    });
    const plan = await createNativeAgentRuntimeSessionPlan({
        createRuntime: source.createRuntime,
        identity: source.identity,
        backend: projectEngineRuntimeContributionFromAgent(parentAgent, PARENT_AGENT_ID),
        agent: parentAgent,
        createSessionHostServiceOwners: () => createSessionHostServiceOwners(),
        prepareTeamCredentialProviderBinding: source.prepareTeamCredentialProviderBinding,
        createInvocationServices: (input) => source.createInvocationServices({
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
        sessionInput: buildPluginSessionBindingInput({
            credentials: {
                token: 'token-attached-run-broker',
                encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
            },
            directory: happyHomeDir,
            backendTarget: { kind: 'backend', backendId: PARENT_AGENT_ID },
            modelSelection: parentModelSelection,
            teamCredentialBindings: [parentTeamCredentialBinding],
        }),
    });
    if (!plan.config.createSessionRuntime) throw new Error('Expected the native Session runtime factory');
    const parentRuntime = await plan.config.createSessionRuntime({
        directory: happyHomeDir,
        metadata: parentMetadata,
        machineId,
        session,
        transcriptSession: session,
        messageBuffer: {},
        messageQueue: new MessageQueue2<{ permissionMode: string }, { text: string }>((mode) => mode.permissionMode),
        mcpServers: {},
        permissionHandler: { cancelByPlugin: vi.fn(async () => undefined) },
        getPermissionMode: () => 'default',
        memoryRecallGuidanceEnabled: false,
    } as never);
    // The host Session loop's own projection of the created runtime.
    const { nativeRuntime } = resolveHostSessionRuntimeFactoryResult(parentRuntime);
    cleanups.push(async () => await (parentRuntime.operations as unknown as Readonly<{
        resetOrDisposeRuntime(): Promise<void>;
    }>).resetOrDisposeRuntime());

    // The parent Session itself opened A for its retained Agent.
    expect(openTeamCredentialProviderBinding).toHaveBeenCalledTimes(1);
    expect(openTeamCredentialProviderBinding).toHaveBeenLastCalledWith(expect.objectContaining({
        sessionId,
        teamId: 'team-a',
        resourceId: 'resource-a',
        deliveryMode: parentDeliveryMode,
        agentId: retainedAgent.agentId,
        modelId: 'model-a',
    }));
    expect(openTeamCredentialProviderBinding.mock.calls[0]?.[0]).not.toHaveProperty('consumer');

    // --- The Session client's Run host, exactly as production composes it. ---
    // `runHostSessionRuntime` installs the Run preparer from this exact
    // `nativeRuntime` projection; without it every attached Run's own Team
    // selection has no opener.
    const nativeParent = nativeRuntime as Readonly<{
        prepareRunTeamCredentialProviderBinding?: (...args: never[]) => Promise<unknown>;
        readAppliedTeamCredentialModel?: () => TeamCredentialProviderModelSelectionV1 | null | undefined;
    }> | null;
    const prepareRunBinding = nativeParent?.prepareRunTeamCredentialProviderBinding;
    expect(typeof prepareRunBinding, 'the host Session nativeRuntime exposes the Run Team credential preparer')
        .toBe('function');
    if (!prepareRunBinding) throw new Error('Expected the Run Team credential preparer');
    const sessionRuntimeControls: Partial<SessionRuntimeControls> = {};
    applySessionRuntimeControls(sessionRuntimeControls, {
        prepareRunTeamCredentialProviderBinding: prepareRunBinding.bind(nativeParent) as NonNullable<SessionRuntimeControls['prepareRunTeamCredentialProviderBinding']>,
    });
    registerSessionClientRuntimeHandlers({
        serverId: 'server-attached-run-broker',
        serverUrl: 'https://account.example.test',
        readOwnerAccountCredentials: async () => null,
        rpcHandlerManager: session.rpcHandlerManager,
        token: 'token-attached-run-broker',
        metadataPath: happyHomeDir,
        metadata: parentMetadata,
        sessionId,
        session: session as never,
        getSessionMetadata: () => session.getMetadataSnapshot(),
        // `runHostSessionRuntime` binds the native runtime's preparer exactly so.
        sessionRuntimeControls,
        enqueueSessionUserMessage: vi.fn(),
        enqueueUserTextMessageCommitted: vi.fn(async () => ({ persisted: true, delivered: false })),
        enqueueAgentMessageCommitted: vi.fn(async () => ({ persisted: true, delivered: false })),
        enqueueVoiceAgentTranscriptTurnCommitted: vi.fn(async () => ({ persisted: true, delivered: true })),
        sendAgentMessageEphemeral: vi.fn(),
        getTranscriptQueryContext: () => ({ encryptionMode: 'plain' as const }),
        persistVoiceAgentRunMetadataFromPublicRun: vi.fn(),
        socketEmitExecutionRunUpdated: vi.fn(),
    });
    const sessionInteractionHost = testState.sessionInteractionHosts.at(-1) as
        NativeAgentSessionInteractionHostBinding | undefined;
    if (!sessionInteractionHost?.prepareRunTeamCredentialProviderBinding) {
        throw new Error('Expected the Session client Run host binding');
    }

    const runAgent = createRunAgent();
    const startRun = async (
        runId: string,
        // Omitted: the Run selected nothing and inherits its parent Session's.
        selection?: TeamCredentialProviderModelSelectionV1,
        backendId: string = RUN_AGENT_ID,
    ) => {
        const runtime = createExecutionRunBridgeRuntime({
            launchAuthority: 'installed_account',
            cwd: happyHomeDir,
            scope: 'session_owned',
            runId,
            backendId,
            backendTarget: { kind: 'backend', backendId },
            permissionMode: 'default',
            ...(selection ? { teamCredentialModel: selection } : {}),
            sessionInteractionHost,
            engineRegistry: runAgent.engineRegistry,
            happyHomeDir,
            machineId,
            happierSessionId: sessionId,
        });
        await runtime.provisionRuntime({ initialPrompt: 'delegate' });
        return runtime;
    };
    const runOpenOperations = (): Array<Extract<AgentRuntimeDaemonServiceRequestV1['operation'], { kind: 'provider_broker.binding.open' }>> => daemonRequests
        .map((request) => request.operation)
        .filter((operation): operation is Extract<AgentRuntimeDaemonServiceRequestV1['operation'], { kind: 'provider_broker.binding.open' }> =>
            operation.kind === 'provider_broker.binding.open' && operation.consumer !== undefined);
    return {
        sessionId,
        session,
        tracked,
        homeCleanups,
        openTeamCredentialProviderBinding,
        runAgent,
        startRun,
        runOpenOperations,
        readAppliedTeamCredentialModel: () => nativeParent?.readAppliedTeamCredentialModel?.(),
        promptBridge: source.daemonTurnContributionsBridge,
        daemonRequests,
    };
}
