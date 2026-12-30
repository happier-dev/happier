import { createFixtureConversationOpener } from '@/testkit/backends/createFixtureConversationOpener';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { installAxiosRequestMethodAdapter } from '@/testkit/http/axiosAdapter';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowListResponseV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { projectAccountRowReadResponse } from '@/testkit/http/projectAccountRows';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityMaterializationsReadActionOutputV1Schema } from '@happier-dev/protocol/plugins/availability/actions';
import { pluginSkillIdV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type {
    AgentRuntime, AgentConversationOpener, AgentExecutionRunOpenRequest, AgentSessionSendRequest,
    AgentExecutionRunConversationEventV1,
    AgentExecutionRunConversationRuntimeV1,
    AgentExecutionRunRuntimeContextV1,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { readAgentInputImageReferences, resolveVerifiedAgentInputImages } from '@happier-dev/plugin-sdk/agents/runtime';
import { createNativeAgentExecutionRunContextLeaseFactory, createNativeAgentExecutionRunHostRuntime, type NativeAgentSessionContextLeaseFactory } from './nativeAgentExecutionRun';
import { resolveExecutionRunInputAuthority } from '@/agent/executionRuns/policy/executionRunPermissionDecision';
import type { CreateCliExecutionRunBackendParams } from '@/agent/runtime/registry/engineRegistryTypes';
import type { AgentMessage } from '@/agent/core/AgentMessage';
import { materializeActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { AgentInvocationTurnAdmissionWitness } from '@/plugins/runtime/invocation/services/types';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createStablePluginExecService, createStableRunnerPluginExecService, captureAgentNativeLaunchAuthorityForHost, admitAgentNativeMcpPlacementForHost, authorizePluginExecLaunchForHost } from '@/plugins/runtime/invocation/services/exec';
import { createPluginInvocationActionsService } from '@/plugins/runtime/invocation/services/actions';
import { createPluginActionCallerMaterializationFixture } from '@/plugins/runtime/invocation/services/actionCaller.testkit';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client } from "@modelcontextprotocol/client";
import { requireSessionHolderExecutablePath } from '@/subprocess/supervision/sessionHolder';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { createAgentIsolationOperationContext } from '@/daemon/agentIsolation/agentIsolationSessionContext';
import { projectAgentIsolationOperationMaterial, type AgentLaunchOperationMaterialization } from '@/daemon/agentIsolation/agentLaunchMaterials';
import { readAgentLaunchFrame } from '@/daemon/agentIsolation/agentLaunchFrame';
import { createMuseAgentRuntime } from '../../../../../../../packages/plugins/muse/src/agent/runtime';
import { createMuseMspProcessFixture } from '../../../../../../../packages/plugins/muse/src/agent/testkit/mspProcess';
import { callSessionMcpTool } from '@/cli/commands/toolsSessionMcp';
import { SESSION_MCP_BEARER_ENV, SESSION_MCP_CONTEXT_FILE_ENV, SessionMcpLocalContextSchema } from '@/mcp/runtime/sessionMcpLocalContext';
import { createLocalScmRepositoryFixture } from '@/testkit/scm/scmBackendContractFixtures';
import { createScmBackendRegistry } from '@/scm/registry';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { executeScmActionOperation } from '@/scm/actions/executeScmActionOperation';
import { createGitScmBackendRuntimeRegistration } from '../../../../../../../packages/plugins/scm-git/src/backend';
import { createScmHostingProviderRuntimeServicesForTest } from '../../../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { TargetedActionRpcRequestV1Schema } from '@happier-dev/protocol/actions/actionRpcTransport';
import { accountSettingsParse, SessionCapabilitySelectionV1Schema } from '@happier-dev/protocol';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { codeModeStdioServer } from '@/mcp/runtime/codeModeMcp.testkit';
import type { AccountSettingsSnapshotResolver, ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createTempDir, removeTempDir, withTempDir } from '@/testkit/fs/tempDir';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resolveRunnerMcpServers } from '@/mcp/runtime/resolveRunnerMcpServers';
import type { HostCurrentSessionUiServices } from '@/agent/runtime/state/currentSessionUiTypes';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { McpServerCatalogV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { logger } from '@/ui/logger';
import { createDaemonControlApp } from '@/daemon/controlServer';
import * as persistence from '@/persistence';
import { createSkillStore } from '@/prompts/skills/store/skillStore';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { createEphemeralTlsServerFixture } from '../../../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { startBridgeRequestAuth, startTestMcpHttpServer } from '@/mcp/bridges/remoteMcpBridge.testkit';

// Executor mounts do not provide native ACL grants. Keep the cross-UID transport
// and real socket, while substituting only the OS grant command.
vi.mock('node:child_process', async original => {
    const actual = await original<typeof import('node:child_process')>();
    return { ...actual, execFile: (...args: unknown[]) => {
        const callback = args.at(-1);
        if (args[0] === 'setfacl' && typeof callback === 'function') {
            callback(null, '', '');
            return undefined;
        }
        return Reflect.apply(actual.execFile, undefined, args);
    } };
});

const detachedMcpProjectCwd = process.cwd();

it.each([
    ['an explicit managed-MCP Off selection', SessionCapabilitySelectionV1Schema.parse({ mcp: { managedServersEnabled: false } }), true],
    ['an Agent without managed-MCP delivery', undefined, false],
] as const)('does no detached MCP catalog or transport preparation for %s', async (_case, capabilitySelection, agentAcceptsUserMcp) => {
    const resolveAccountSettingsSnapshot = vi.fn<AccountSettingsSnapshotResolver>();
    const assertStdioExecution = vi.fn(async () => undefined);
    await expect(resolveRunnerMcpServers({
        kind: 'detached',
        scope: { kind: 'sealed' },
        codeModeDelivery: false,
        capabilitySelection,
        runtimeRegistry: null,
        // This canonical fast path returns before any Session UI service is read.
        currentSession: {} as HostCurrentSessionUiServices,
        executionRunId: 'detached-managed-mcp-off',
        directory: detachedMcpProjectCwd,
        machineId: 'machine',
        agentId: 'codex',
        agentAcceptsUserMcp,
        permissionMode: 'yolo',
        signal: new AbortController().signal,
        authorizeTool: async () => { throw new Error('No tool may be used'); },
        assertStdioExecution,
    })).resolves.toBeNull();
    expect(resolveAccountSettingsSnapshot).not.toHaveBeenCalled();
    expect(assertStdioExecution).not.toHaveBeenCalled();
});

it('starts a background Run without the MCP servers of a person whose settings stay sealed here', async () => {
    const resolveAccountSettingsSnapshot = vi.fn<AccountSettingsSnapshotResolver>(async () => { throw new Error('sealed for this computer'); });
    const operationContext = createInvocationSavedSecretOperationContextV1({ snapshot: null, settingsWithheld: true,
        credentials: { token: 'encrypted-guest', encryption: null }, serverHttpBaseUrl: 'https://guest.test', isCurrent: async () => true });
    const prepare = (forceIncludeServerIds: string[]) => resolveRunnerMcpServers({
        kind: 'detached',
        scope: { kind: 'requester', operationContext, resolveAccountSettingsSnapshot },
        codeModeDelivery: false,
        capabilitySelection: SessionCapabilitySelectionV1Schema.parse({ mcp: { forceIncludeServerIds } }),
        runtimeRegistry: null,
        currentSession: {} as HostCurrentSessionUiServices,
        executionRunId: 'detached-managed-mcp-sealed',
        directory: detachedMcpProjectCwd,
        machineId: 'machine',
        agentId: 'codex',
        agentAcceptsUserMcp: true,
        permissionMode: 'yolo',
        signal: new AbortController().signal,
        authorizeTool: async () => { throw new Error('No tool may be used'); },
        assertStdioExecution: async () => undefined,
    });
    await expect(prepare([])).resolves.toBeNull();
    // Asked for with one of their servers, it says that it can't have it.
    await expect(prepare(['records'])).rejects.toMatchObject({ rpcErrorCode: 'agent_isolation_unavailable' });
    expect(resolveAccountSettingsSnapshot).not.toHaveBeenCalled();
});

it('honors an explicit managed MCP exclusion without opening a native transport', async () => {
    const excluded = codeModeStdioServer('excluded', ['ordinary']);
    const settings = accountSettingsParse({ mcpServersStrictMode: true });
    const snapshot: ActiveAccountSettingsSnapshot = { source: 'network', settings, settingsVersion: 1, loadedAtMs: 1,
        scopeKey: resolveAccountSettingsScopeKeyForToken('excluded-account'), settingsSecretsReadKeys: [], mcpServerCatalog: { status: 'ready', authority: 'active',
            revision: 1, diagnostics: [], catalog: { v: 1, servers: [excluded], bindings: [{ id: 'excluded-binding',
                serverId: excluded.id, enabled: true, target: { t: 'allMachines' }, createdAt: 1, updatedAt: 1 }] } } };
    const requests: Parameters<AccountSettingsSnapshotResolver>[0][] = [];
    const resolveAccountSettingsSnapshot = Object.assign(async (request: Parameters<AccountSettingsSnapshotResolver>[0]) => {
        requests.push(request);
        return snapshot;
    }, {}) satisfies AccountSettingsSnapshotResolver;
    const assertStdioExecution = vi.fn(async () => undefined);
    const operationContext = createInvocationSavedSecretOperationContextV1({ snapshot,
        credentials: { token: 'excluded-account', encryption: null },
        serverHttpBaseUrl: 'https://excluded.test', isCurrent: async () => true,
    });
    const prepared = await resolveRunnerMcpServers({
        kind: 'detached',
        scope: { kind: 'requester', operationContext, resolveAccountSettingsSnapshot },
        codeModeDelivery: false,
        capabilitySelection: SessionCapabilitySelectionV1Schema.parse({ mcp: { forceExcludeServerIds: [excluded.id] } }),
        runtimeRegistry: null,
        currentSession: {} as HostCurrentSessionUiServices,
        executionRunId: 'detached-managed-mcp-excluded',
        directory: detachedMcpProjectCwd,
        machineId: 'machine',
        agentId: 'codex',
        agentAcceptsUserMcp: true,
        permissionMode: 'yolo',
        signal: new AbortController().signal,
        authorizeTool: async () => { throw new Error('No tool may be used'); },
        assertStdioExecution,
    });
    try {
        expect(prepared?.bridge).toBeUndefined();
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({ mcpServerCatalog: true });
        expect(assertStdioExecution).not.toHaveBeenCalled();
    } finally {
        await prepared?.dispose();
    }
});

it.each([false, true])('uses the detached Run requester’s MCP sign-in (on demand: %s)', onDemand =>
    withTempDir('happier-detached-mcp-auth-', async directory => {
        const lifetime = new AbortController();
        const tls = await createEphemeralTlsServerFixture();
        onTestFinished(tls.cleanup);
        const defaultCAs = getCACertificates('default');
        setDefaultCACertificates([...defaultCAs, await readFile(tls.caCertificatePath, 'utf8')]);
        onTestFinished(() => setDefaultCACertificates(defaultCAs));
        const installedAccount = 'installed';
        const authorized = await startTestMcpHttpServer((req, res) => {
            if (req.headers['x-test-account'] === 'requester') return true;
            res.writeHead(401).end();
            return false;
        }, tls);
        onTestFinished(authorized.stop);
        const broker = await startBridgeRequestAuth(directory, authorized.url, { 'x-test-account': 'requester' });
        onTestFinished(broker.stop);
        const entry = { id: 'vendor', name: 'vendor', transport: 'http' as const,
            remote: { url: authorized.url, headers: {}, auth: { kind: 'oauth' as const } },
            env: {}, createdAt: 1, updatedAt: 1,
            ...(onDemand ? { tools: { default: 'allow_all' as const, overrides: {}, loading: 'on_demand' as const } } : {}) };
        const settings = accountSettingsParse({});
        const serverHttpBaseUrl = 'https://detached-run-auth-requester.test';
        const fetch = globalThis.fetch;
        const fetchFeatures = vi.spyOn(globalThis, 'fetch').mockImplementation(async (resource, init) => {
            if (String(resource) !== serverHttpBaseUrl + '/v1/features/authenticated') return await fetch(resource, init);
            return Response.json({ features: { sessions: { enabled: true, codeMode: { enabled: true } } }, capabilities: {} });
        });
        onTestFinished(() => { lifetime.abort(); fetchFeatures.mockRestore(); resetServerFeaturesClientForTests(); });
        const signedInAccounts = new Set(['requester']);
        const prepare = async (accountId: string, hasOpener = true) => {
            const credentials = { token: accountId, encryption: null };
            const snapshot: ActiveAccountSettingsSnapshot = { source: 'network', settings, settingsVersion: 1, loadedAtMs: 1,
                scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token), settingsSecretsReadKeys: [],
                mcpServerCatalog: { status: 'ready', authority: 'active', revision: 1, diagnostics: [], catalog: {
                    v: 1, servers: [entry], bindings: [{ id: 'vendor-binding', serverId: entry.id, enabled: true,
                        target: { t: 'machine', machineId: 'machine' }, createdAt: 1, updatedAt: 1 }],
                } } };
            const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot, serverHttpBaseUrl,
                machineAdmission: { actorAccountId: accountId, custodianAccountId: installedAccount },
                isCurrent: async () => !lifetime.signal.aborted });
            let requests = 0;
            let retired = 0;
            const source = {
                kind: 'requester' as const, operationContext, resolveAccountSettingsSnapshot: async () => operationContext.readSnapshot(),
                // Daemon authority is the boundary here. The selected tool still uses the real broker and upstream MCP server.
                openRequestAuth: hasOpener ? async (request: { resource: string }) => {
                    requests++;
                    if (!signedInAccounts.has(operationContext.credentials.token)) throw new Error('mcp_sign_in_required');
                    return { capability: { capabilityFile: broker.capabilityFile, resource: request.resource }, dispose: async () => { retired++; } };
                } : undefined,
            };
            const run = await resolveRunnerMcpServers({
                kind: 'detached', scope: source, codeModeDelivery: onDemand,
                runtimeRegistry: null, currentSession: {} as HostCurrentSessionUiServices,
                executionRunId: 'detached-oauth-' + accountId, directory, machineId: 'machine',
                agentId: 'codex', agentAcceptsUserMcp: true, permissionMode: 'yolo',
                signal: lifetime.signal, authorizeTool: async () => ({ ok: true }), assertStdioExecution: async () => {},
            });
            if (run) onTestFinished(run.dispose);
            return { run, requests: () => requests, retired: () => retired };
        };
        const signedIn = await prepare('requester');
        expect(signedIn.run?.nativeServerNames.has('vendor')).toBe(!onDemand);
        expect(signedIn.run?.bridge?.codeMode?.onDemandServers ?? []).toEqual(onDemand ? ['vendor'] : []);
        expect(signedIn.requests()).toBe(onDemand ? 0 : 1);
        const call = { source: 'vendor', toolName: 'echo', args: { text: 'public MCP payload' } };
        expect(await signedIn.run?.bridge?.call(call)).toMatchObject({
            ok: true, result: { structuredContent: { echoed: 'public MCP payload' } },
        });
        expect(signedIn.requests()).toBe(1);
        await signedIn.run?.dispose();
        expect(signedIn.retired()).toBe(1);

        const noSignIn = await prepare('another-requester');
        expect(await noSignIn.run?.bridge?.call(call)).toMatchObject({ ok: false, errorCode: 'mcp_sign_in_required' });
        signedInAccounts.add('another-requester');
        expect(await noSignIn.run?.bridge?.call(call)).toMatchObject({
            ok: true, result: { structuredContent: { echoed: 'public MCP payload' } },
        });
        expect(noSignIn.requests()).toBe(onDemand ? 2 : 3);

        const noOpener = await prepare('requester', false);
        const unavailable = await noOpener.run?.bridge?.call(call);
        expect(unavailable).toMatchObject({ ok: false, errorCode: 'mcp_request_auth_unavailable' });
        expect(unavailable).not.toHaveProperty('signInMessage');
    }));

it.each([false, true])('materializes a Project-default MCP service (on demand: %s)', onDemand =>
    withTempDir('happier-detached-managed-mcp-', async directory => {
        const lifetime = new AbortController();
        const runId = 'detached-managed-mcp';
        const agentId = 'codex';
        const lease = { pluginId: 'happier.builtin.agent.codex', pluginVersion: '1.0.0', agentId, localAgentId: agentId,
            occurrenceId: runId, isCurrent: () => !lifetime.signal.aborted };
        const requesterIdentity = { kind: 'isolated', separationRequired: false, requester: {
            serverId: 'home', accountId: 'requester', machineId: 'machine', installationId: 'install',
        } } as const;
        const calls = join(directory, 'source-calls');
        const spawn = join(directory, 'source-spawn');
        const idleSpawn = join(directory, 'idle-source-spawn');
        const recordSource = codeModeStdioServer('records', ['ordinary', { name: 'app_only', _meta: { ui: { visibility: ['app'] } } }], { calls, spawn });
        const loading = { default: 'allow_all', overrides: {}, loading: 'on_demand' } as const;
        if (!recordSource.stdio) throw new Error('Expected the stdio boundary fixture');
        const selected = onDemand ? {
            ...recordSource, tools: loading, stdio: { ...recordSource.stdio,
                args: ['-e', `if (process.env.CORE_MCP_OWNER || process.env.CORE_MCP_REQUESTER !== 'guest-admitted') process.exit(1);
` + recordSource.stdio.args[1], ...recordSource.stdio.args.slice(2)],
            },
        } : recordSource;
        const idle = { ...codeModeStdioServer('idle', ['unused'], { spawn: idleSpawn }), tools: loading };
        const unselected = codeModeStdioServer('unselected', ['ordinary']);
        const settings = accountSettingsParse({ mcpServersStrictMode: !onDemand,
            actionsSettingsV1: { v: 1, actions: { 'artifact.create': { toolExposureModes: { agent: 'direct' } } } } });
        const requesterCredentials = { token: 'requester-token', encryption: null };
        const snapshot: ActiveAccountSettingsSnapshot = { source: 'network', settings, settingsVersion: 1, loadedAtMs: 1,
            scopeKey: resolveAccountSettingsScopeKeyForToken(requesterCredentials.token),
            settingsSecretsReadKeys: [], mcpServerCatalog: { status: 'ready', authority: 'active', revision: 1, diagnostics: [],
                catalog: { v: 1, servers: [selected, unselected, ...(onDemand ? [idle] : [])], bindings: [{ id: 'records-binding', serverId: selected.id,
                    enabled: true, target: { t: 'project', projectKey: 'project-one' }, createdAt: 1, updatedAt: 1 },
                    ...(onDemand ? [{ id: 'idle-binding', serverId: idle.id, enabled: true,
                        target: { t: 'allMachines' as const }, createdAt: 1, updatedAt: 1 }] : [])] } } };
        const operationContext = createInvocationSavedSecretOperationContextV1({
            credentials: requesterCredentials, snapshot,
            serverHttpBaseUrl: 'https://detached-run-requester.test', isCurrent: async () => true,
        });
        const snapshotRequests: Parameters<AccountSettingsSnapshotResolver>[0][] = [];
        const resolveAccountSettingsSnapshot = Object.assign(async (request: Parameters<AccountSettingsSnapshotResolver>[0]) => {
            snapshotRequests.push(request);
            return snapshot;
        }, { readOperationContext: () => operationContext }) satisfies AccountSettingsSnapshotResolver;
        const unavailable = createUnavailablePluginServices();
        const exec = createStablePluginExecService({ signal: lifetime.signal, isOccurrenceCurrent: lease.isCurrent,
            agentIsolation: { requesterIdentity,
                read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
            async resolveExecutable() { throw new Error('The native process is a test boundary'); },
            async resolvePath() { throw new Error('No filesystem Action is used'); },
        });
        const start = { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable', ioMode: 'streaming' } as const;
        const admitted = resolveExecutionRunInputAuthority({ permissionMode: 'yolo' });
        if (!admitted.ok) throw new Error(admitted.error);
        let nativeOpenCount = 0;
        const native = {
            async openRun(request: AgentExecutionRunOpenRequest) {
                nativeOpenCount += 1;
                if (request.kind === 'fork') throw new Error('No fork');
                const config = request.mcpServers?.records;
                if (onDemand) {
                    expect(config).toBeUndefined();
                    expect(request.mcpServers?.idle).toBeUndefined();
                    await expect(readFile(spawn)).rejects.toMatchObject({ code: 'ENOENT' });
                    await expect(readFile(idleSpawn)).rejects.toMatchObject({ code: 'ENOENT' });
                } else expect(config).toBeDefined();
                expect(request.mcpServers?.unselected).toBeUndefined();
                let listener: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
                let sent = 0;
                return {
                    watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
                    async send(input) {
                        listener?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
                        listener?.({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
                        const first = sent++ === 0;
                        if (first || onDemand) {
                            const client = new Client({ name: 'detached-native-agent', version: '1' });
                            try {
                                const connection = onDemand ? request.mcpServers!.happier! : config!;
                                await client.connect(new StdioClientTransport({ command: connection.command, args: [...(connection.args ?? [])], env: connection.env }));
                                const arguments_ = { namespace: 'main', key: 'first' };
                                if (onDemand) {
                                    // The requester's own choice of tools, read from the settings this Run was admitted with.
                                    expect((await client.listTools()).tools.map(tool => tool.name)).toContain('artifact_create');
                                    const result = await client.callTool({ name: 'tools_call',
                                        arguments: { source: 'records', tool: 'ordinary', args: arguments_ } });
                                    if (first) {
                                        expect(result.isError).toBeFalsy();
                                        expect(JSON.stringify(result)).toContain('first');
                                    } else {
                                        expect(JSON.stringify(result)).toContain('permission_denied');
                                    }
                                    expect(await readFile(spawn, 'utf8')).toBe('spawn\n');
                                    await expect(readFile(idleSpawn)).rejects.toMatchObject({ code: 'ENOENT' });
                                } else {
                                    const toolResult = await client.callTool({ name: 'ordinary', arguments: arguments_ });
                                    expect(toolResult.structuredContent).toEqual({ received: arguments_ });
                                    expect(toolResult.content).toContainEqual({ type: 'text', text: '1' });
                                    await expect(client.readResource({ uri: 'file:///records/schema' })).resolves.toMatchObject({
                                        contents: [{ uri: 'file:///records/schema', text: 'namespace, key' }],
                                    });
                                    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['ordinary']);
                                    await expect(client.listResources()).resolves.toMatchObject({ resources: [{ uri: 'file:///records/schema' }] });
                                    await expect(client.readResource({ uri: 'ui://records/dashboard' })).rejects.toMatchObject({ code: -32602 });
                                    await expect(client.readResource({ uri: 'file:///records/app' })).rejects.toMatchObject({ code: -32602 });
                                    await expect(client.callTool({ name: 'app_only', arguments: arguments_ })).resolves.toMatchObject({ isError: true });
                                }
                                expect(await readFile(calls, 'utf8')).toBe('ordinary\n');
                            } finally { await client.close(); }
                        }
                        listener?.({ kind: 'turn-complete', turnId: input.delivery.turnId });
                        return { status: 'admitted' };
                    },
                    async dispose() {},
                } satisfies AgentExecutionRunConversationRuntimeV1;
            },
        };
        const agent = readAgentCatalogSnapshot({ agentId }).agentDefinitionsById.get(agentId);
        expect(agent?.catalogEntry?.toolDelivery).toBe('native_mcp');
        const host = createNativeAgentExecutionRunHostRuntime({
            runtime: { sessions: { open: createFixtureConversationOpener(native.openRun) } },
            openRun: native.openRun, lease, supportsResume: false,
            services: Promise.resolve({ ...unavailable, exec }),
            options: { cwd: detachedMcpProjectCwd, runId, scope: 'detached', backendId: lease.agentId, permissionMode: 'yolo', start },
            createExecutionRunContext: createNativeAgentExecutionRunContextLeaseFactory({ lease, runId, start, permissionMode: 'yolo',
                controllerOccurrenceId: 'controller', callId: 'call', sidechainId: 'sidechain', runtimeRegistry: null,
                directory: detachedMcpProjectCwd, machineId: 'machine', accountSettings: settings, resolveAccountSettingsSnapshot,
                projectContext: { projectRef: { serverId: 'home', projectKey: 'project-one' } },
                causalPermissionAuthority: admitted.causalPermissionAuthority,
                sourceEnvironment: { CORE_MCP_REQUESTER: 'guest-admitted' },
                agent,
            }),
        });
        vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
        vi.stubEnv('CORE_MCP_OWNER', 'machine-owner-private');
        const originalFetch = globalThis.fetch;
        const fetchFeatures = onDemand ? vi.spyOn(globalThis, 'fetch').mockImplementation(async (resource, init) => {
            if (String(resource) !== 'https://detached-run-requester.test/v1/features/authenticated') return await originalFetch(resource, init);
            expect(new Headers(init?.headers).get('authorization')).toBe('Bearer requester-token');
            return Response.json({ features: { sessions: { enabled: true, codeMode: { enabled: true } } }, capabilities: {} });
        }) : undefined;
        try {
            const { runtimeId } = await host.provisionRuntime();
            await host.deliverInput(runtimeId, { text: 'Read an ordinary MCP record.' }, { localId: 'initial-input',
                actionRequestAttributionV1: materializeActionRequestAttributionV1({ requestRef: 'initial-input',
                    requester: { serverId: 'home', accountId: 'requester' }, persona: { serverId: 'home', sessionId: 'requester-session' }, origin: null }),
                causalPermissionAuthority: admitted.causalPermissionAuthority,
            });
            if (onDemand) {
                const catalog = snapshot.mcpServerCatalog;
                if (catalog?.status !== 'ready') throw new Error('Missing guest MCP catalog');
                expect(await operationContext.commitMcpCatalog({ ...catalog, revision: 2, catalog: {
                    ...catalog.catalog, servers: catalog.catalog.servers.map(server => server.id === selected.id
                        ? { ...server, tools: { ...loading, overrides: { ordinary: 'off' } } }
                        : server),
                } })).toBe(true);
            }
            await host.deliverInput(runtimeId, { text: 'Send again without reopening the launch.' }, { localId: 'warm-input',
                actionRequestAttributionV1: materializeActionRequestAttributionV1({ requestRef: 'warm-input',
                    requester: { serverId: 'home', accountId: 'owner' }, persona: { serverId: 'home', sessionId: 'owner-session' }, origin: null }),
                causalPermissionAuthority: admitted.causalPermissionAuthority,
            });
            expect(snapshotRequests).toHaveLength(1);
            expect(snapshotRequests[0]).toMatchObject({ mcpServerCatalog: true });
            expect(snapshotRequests[0]?.savedSecretReferences).toBeUndefined();
            expect(nativeOpenCount).toBe(1);
        }
        finally { fetchFeatures?.mockRestore(); await host.dispose(); lifetime.abort(); vi.unstubAllEnvs(); }
    }));

it('keeps a different admitted Project’s default MCP service out of the same detached Machine and cwd launch', () =>
    withTempDir('happier-detached-managed-mcp-', async directory => {
        const lifetime = new AbortController();
        const runId = 'detached-managed-mcp-project-two';
        const agentId = 'codex';
        const lease = { pluginId: 'happier.builtin.agent.codex', pluginVersion: '1.0.0', agentId, localAgentId: agentId,
            occurrenceId: runId, isCurrent: () => !lifetime.signal.aborted };
        const requesterIdentity = { kind: 'isolated', separationRequired: false, requester: {
            serverId: 'home', accountId: 'requester', machineId: 'machine', installationId: 'install',
        } } as const;
        const projectOneCalls = join(directory, 'project-one-calls');
        const projectTwoCalls = join(directory, 'project-two-calls');
        const projectOne = codeModeStdioServer('records-project-one', ['ordinary'], { calls: projectOneCalls });
        const projectTwo = codeModeStdioServer('records-project-two', ['ordinary'], { calls: projectTwoCalls });
        const settings = accountSettingsParse({ mcpServersStrictMode: true });
        const requesterCredentials = { token: 'requester-token', encryption: null };
        const snapshot: ActiveAccountSettingsSnapshot = { source: 'network', settings, settingsVersion: 1, loadedAtMs: 1,
            scopeKey: resolveAccountSettingsScopeKeyForToken(requesterCredentials.token), settingsSecretsReadKeys: [],
            mcpServerCatalog: { status: 'ready', authority: 'active', revision: 1, diagnostics: [], catalog: { v: 1,
                servers: [projectOne, projectTwo],
                bindings: [
                    { id: 'project-one-binding', serverId: projectOne.id, enabled: true,
                        target: { t: 'project', projectKey: 'project-one' }, createdAt: 1, updatedAt: 1 },
                    { id: 'project-two-binding', serverId: projectTwo.id, enabled: true,
                        target: { t: 'project', projectKey: 'project-two' }, createdAt: 1, updatedAt: 1 },
                ],
            } },
        };
        const operationContext = createInvocationSavedSecretOperationContextV1({ credentials: requesterCredentials, snapshot,
            serverHttpBaseUrl: 'https://detached-run-requester.test', isCurrent: async () => true });
        const snapshotRequests: Parameters<AccountSettingsSnapshotResolver>[0][] = [];
        const resolveAccountSettingsSnapshot = Object.assign(async (request: Parameters<AccountSettingsSnapshotResolver>[0]) => {
            snapshotRequests.push(request);
            return snapshot;
        }, { readOperationContext: () => operationContext }) satisfies AccountSettingsSnapshotResolver;
        const unavailable = createUnavailablePluginServices();
        const exec = createStablePluginExecService({ signal: lifetime.signal, isOccurrenceCurrent: lease.isCurrent,
            agentIsolation: { requesterIdentity, read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
            async resolveExecutable() { throw new Error('The native process is a test boundary'); },
            async resolvePath() { throw new Error('No filesystem Action is used'); },
        });
        let nativeOpenCount = 0;
        const native = {
            async openRun(request: AgentExecutionRunOpenRequest) {
                nativeOpenCount += 1;
                if (request.kind === 'fork') throw new Error('No fork');
                const customConfigs = Object.entries(request.mcpServers ?? {}).filter(([name]) => name !== 'happier');
                expect(customConfigs).toHaveLength(1);
                const config = customConfigs[0]?.[1];
                expect(config).toBeDefined();
                let publish: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
                return {
                    watch(listener) { publish = listener; return { dispose() {} }; },
                    async send(input) {
                        publish?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
                        publish?.({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
                        const client = new Client({ name: 'detached-native-agent', version: '1' });
                        try {
                            await client.connect(new StdioClientTransport({ command: config!.command, args: [...(config!.args ?? [])], env: config!.env }));
                            await expect(client.callTool({ name: 'ordinary', arguments: { namespace: 'main', key: 'second' } }))
                                .resolves.toMatchObject({ content: [{ type: 'text', text: '1' }] });
                            expect(await readFile(projectTwoCalls, 'utf8')).toBe('ordinary\n');
                            await expect(readFile(projectOneCalls, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
                        } finally { await client.close(); }
                        publish?.({ kind: 'turn-complete', turnId: input.delivery.turnId });
                        return { status: 'admitted' };
                    },
                    async dispose() {},
                } satisfies AgentExecutionRunConversationRuntimeV1;
            },
        };
        const agent = readAgentCatalogSnapshot({ agentId }).agentDefinitionsById.get(agentId);
        const start = { intent: 'delegate' } as const;
        const host = createNativeAgentExecutionRunHostRuntime({
            runtime: { sessions: { open: createFixtureConversationOpener(native.openRun) } },
            openRun: native.openRun, lease, supportsResume: false,
            services: Promise.resolve({ ...unavailable, exec }),
            options: { cwd: detachedMcpProjectCwd, runId, scope: 'detached', backendId: lease.agentId, permissionMode: 'yolo', start },
            createExecutionRunContext: createNativeAgentExecutionRunContextLeaseFactory({ lease, runId, start, permissionMode: 'yolo',
                controllerOccurrenceId: 'controller', callId: 'call', sidechainId: 'sidechain', runtimeRegistry: null,
                directory: detachedMcpProjectCwd, machineId: 'machine', accountSettings: settings, resolveAccountSettingsSnapshot,
                projectContext: { projectRef: { serverId: 'home', projectKey: 'project-two' } }, agent,
            }),
        });
        vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
        try {
            await host.provisionRuntime({ initialPrompt: 'Read the Project two MCP record.' });
            await host.waitForTurnCompletion?.();
            expect(snapshotRequests).toHaveLength(1);
            expect(snapshotRequests[0]).toMatchObject({ mcpServerCatalog: true });
            expect(snapshotRequests[0]?.savedSecretReferences).toBeUndefined();
            expect(nativeOpenCount).toBe(1);
        } finally { await host.dispose(); lifetime.abort(); vi.unstubAllEnvs(); }
    }));

it('records an indexed skill in the starter\'s Account through the detached Run relay and refuses another scope', () =>
    withTempDir('happier-detached-skill-index-', async directory => {
        const lifetime = new AbortController();
        const runId = 'detached-skill-index';
        const agentId = 'opencode';
        const lease = { pluginId: 'happier.builtin.agent.opencode', pluginVersion: '1.0.0', agentId, localAgentId: agentId,
            occurrenceId: runId, isCurrent: () => !lifetime.signal.aborted };
        const requesterCredentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.fixture`, encryption: null };
        const settings = accountSettingsParse({});
        const snapshot: ActiveAccountSettingsSnapshot = { source: 'network', settings, settingsVersion: 1, loadedAtMs: 1,
            scopeKey: resolveAccountSettingsScopeKeyForToken(requesterCredentials.token), settingsSecretsReadKeys: [],
            mcpServerCatalog: { status: 'ready', authority: 'active', revision: 1, diagnostics: [],
                catalog: { v: 1, servers: [], bindings: [] } },
            promptLibraryCatalog: { status: 'ready', diagnostics: [], rows: [{ revision: 1,
                record: { key: 'skill-rules', value: { v: 1, rules: [{ id: 'core-on', skillId: 'happier:happier',
                    target: { t: 'allMachines' }, enabled: true, createdAt: 1, updatedAt: 1 }] } } }], tombstones: [] } };
        const serverHttpBaseUrl = 'https://detached-run-requester.test';
        const operationContext = createInvocationSavedSecretOperationContextV1({ credentials: requesterCredentials, snapshot,
            serverHttpBaseUrl, machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'installed-account', role: 'use' },
            isCurrent: async () => true });
        const restoreAxiosAdapter = installAxiosRequestMethodAdapter();
        const homeReads: string[] = [];
        const usageWrites: Array<{ authorization: unknown; content: unknown }> = [];
        const getHome = vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
            const { origin, pathname } = new URL(url);
            expect(origin).toBe(serverHttpBaseUrl);
            expect(options?.headers?.Authorization).toBe(`Bearer ${requesterCredentials.token}`);
            homeReads.push(pathname);
            if (pathname === PROMPT_LIBRARY_ROWS_ROUTE_V1) {
                const catalog = snapshot.promptLibraryCatalog;
                if (catalog?.status !== 'ready') throw new Error('Missing prompt rows');
                return { status: 200, data: { status: 'listed', rows: [
                    ...catalog.rows.map(({ record, revision }) => ({ key: record.key, revision, content: { t: 'plain', v: record } })),
                    { key: 'skill-usage', revision: usageWrites.length + 1, content: usageWrites.at(-1)?.content
                        ?? { t: 'plain', v: { key: 'skill-usage', value: { v: 1, lastUsedAt: {} } } } },
                ] } };
            }
            if (pathname === '/v1/account/encryption/currentness') {
                return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
            }
            if (pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            throw new Error(`Unexpected Home read: ${pathname}`);
        });
        const postHome = vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
            const { origin, pathname } = new URL(url);
            expect(origin).toBe(serverHttpBaseUrl);
            expect(pathname).toBe(`${PROMPT_LIBRARY_ROWS_ROUTE_V1}/skill-usage`);
            if (!body || typeof body !== 'object' || !('content' in body)) throw new Error('Missing skill usage content');
            usageWrites.push({ authorization: options?.headers?.Authorization, content: body.content });
            return { status: 200, data: { status: 'updated', revision: 2, cursor: 2 } };
        });
        const resolveAccountSettingsSnapshot = Object.assign(async () => snapshot,
            { readOperationContext: () => operationContext }) satisfies AccountSettingsSnapshotResolver;
        const agent = readAgentCatalogSnapshot({ agentId }).agentDefinitionsById.get(agentId);
        expect(agent?.catalogEntry?.skills?.delivery).toBe('none');
        const exec = createStablePluginExecService({ signal: lifetime.signal, isOccurrenceCurrent: lease.isCurrent,
            agentIsolation: { requesterIdentity: { kind: 'isolated', separationRequired: false, requester: {
                serverId: 'home', accountId: 'requester', machineId: 'machine', installationId: 'install',
            } }, read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
            async resolveExecutable() { throw new Error('Provider process is the test boundary'); },
            async resolvePath() { throw new Error('This fixture opens no filesystem Action'); },
        });
        const actualFetch = globalThis.fetch;
        const featureHttp = vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) =>
            new URL(url instanceof Request ? url.url : String(url)).pathname === '/v1/features'
                ? Promise.resolve(Response.json({ features: {}, capabilities: {} }))
                : actualFetch(url, init));
        resetServerFeaturesClientForTests();
        const skillSelection = SessionCapabilitySelectionV1Schema.parse({ skills: { forceIncludeSkillIds: ['happier:happier'] } });
        let opened = 0;
        const reads: unknown[] = [];
        const native = { async openRun(request: AgentExecutionRunOpenRequest) {
            opened++;
            if (request.kind === 'fork') throw new Error('No fork');
            expect(request.skills).toBeUndefined();
            const config = request.mcpServers?.happier;
            if (!config) throw new Error('Missing native Run MCP relay');
            const sessionContext = SessionMcpLocalContextSchema.parse({
                ...JSON.parse(await readFile(config.env?.[SESSION_MCP_CONTEXT_FILE_ENV] ?? '', 'utf8')),
                bearerToken: config.env?.[SESSION_MCP_BEARER_ENV],
            });
            let publish: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
            return { watch(listener) { publish = listener; return { dispose() {} }; }, async send(input) {
                if (reads.length === 0) {
                    expect(input.input.text).toContain('use skills_read');
                    expect(input.input.text).not.toContain('sessionId');
                    expect(input.input.text).toContain('happier:happier');
                }
                publish?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
                publish?.({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
                const selectedRead = await callSessionMcpTool({ source: 'happier', toolName: 'skills_read',
                    args: { skillId: 'happier:happier' }, sessionContext });
                expect(selectedRead).toMatchObject({ ok: true, result: { skillId: 'happier:happier' } });
                reads.push(selectedRead);
                expect(homeReads).toContain(PROMPT_LIBRARY_ROWS_ROUTE_V1);
                const readsForAdmittedSkill = homeReads.length;
                for (const skillInput of [{ skillId: 'unselected' },
                    { skillId: 'happier:happier', sessionId: 'other-persons-session' }]) {
                    reads.push(await callSessionMcpTool({ source: 'happier', toolName: 'action_execute',
                        args: { actionId: 'skills.read', input: skillInput }, sessionContext }));
                }
                expect(homeReads).toHaveLength(readsForAdmittedSkill);
                publish?.({ kind: 'turn-complete', turnId: input.delivery.turnId });
                return { status: 'admitted' as const };
            },
                async dispose() {} } satisfies AgentExecutionRunConversationRuntimeV1;
        } };
        const host = createNativeAgentExecutionRunHostRuntime({
            runtime: { sessions: { open: createFixtureConversationOpener(native.openRun) } },
            openRun: native.openRun, lease, supportsResume: false, services: Promise.resolve({ ...createUnavailablePluginServices(), exec }),
            options: { cwd: directory, runId, scope: 'detached', backendId: lease.agentId, permissionMode: 'yolo',
                start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable' } },
            createExecutionRunContext: createNativeAgentExecutionRunContextLeaseFactory({ lease, runId, start: { intent: 'delegate' },
                permissionMode: 'yolo', controllerOccurrenceId: 'controller', callId: 'call', sidechainId: 'sidechain', runtimeRegistry: null,
                directory, machineId: 'machine', accountSettings: settings, resolveAccountSettingsSnapshot, agent,
                capabilitySelection: skillSelection,
            }),
        });
        vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
        try {
            await host.provisionRuntime({ initialPrompt: 'Read the available skill.' });
            expect(opened).toBe(1);
            expect(usageWrites).toEqual([{
                authorization: `Bearer ${requesterCredentials.token}`,
                content: { t: 'plain', v: { key: 'skill-usage', value: { v: 1, lastUsedAt: {
                    'happier:happier': expect.any(Number),
                } } } },
            }]);
            const admittedSkillReads = [
                expect.objectContaining({ ok: true, result: expect.objectContaining({ skillId: 'happier:happier' }) }),
                expect.objectContaining({ ok: false, errorCode: 'not_found' }),
                expect.objectContaining({ ok: false, errorCode: 'unsupported_action', details: { cause: 'default_session_unavailable' } }),
            ];
            expect(reads).toEqual(admittedSkillReads);
            await host.waitForTurnCompletion?.();
            await expect(host.deliverInput(runId, { text: 'Read it again.' }, { localId: 'owner-followup',
                actionRequestAttributionV1: materializeActionRequestAttributionV1({ requestRef: 'owner-followup',
                    requester: { serverId: 'home', accountId: 'installed-account' },
                    persona: { serverId: 'home', sessionId: 'owner-sender' }, origin: null }),
            })).resolves.toMatchObject({ status: 'admitted' });
            await host.waitForTurnCompletion?.();
            expect(reads.slice(3)).toEqual(admittedSkillReads);
            expect(opened).toBe(1);
        } finally {
            await host.dispose();
            postHome.mockRestore();
            getHome.mockRestore();
            restoreAxiosAdapter();
            featureHttp.mockRestore();
            resetServerFeaturesClientForTests();
            lifetime.abort();
            vi.unstubAllEnvs();
        }
    }));

const removedPluginSkillId = pluginSkillIdV1({ pluginId: 'fixtures.tools', localId: 'removed' });

it.each([
    ['refuses an explicitly selected skill whose admitted Artifact content is unavailable',
        SessionCapabilitySelectionV1Schema.parse({ skills: { forceIncludeSkillIds: ['library'] } }), 'content_unreadable', 0, false, false, undefined],
    ['refuses an explicitly selected skill whose Artifact was deleted',
        SessionCapabilitySelectionV1Schema.parse({ skills: { forceIncludeSkillIds: ['library'] } }), 'content_unreadable', 0, false, false, 'artifact'],
    ['reopens after its explicitly selected Skill Artifact is deleted',
        SessionCapabilitySelectionV1Schema.parse({ skills: { forceIncludeSkillIds: ['library'] } }), undefined, 1, false, false, 'artifact-on-resume'],
    ['refuses an explicitly selected skill no longer supplied by its plugin',
        SessionCapabilitySelectionV1Schema.parse({ skills: { forceIncludeSkillIds: [removedPluginSkillId] } }), 'content_unreadable', 0, false, false, 'plugin'],
    ['keeps a non-explicit unavailable rule as an ordinary best-effort skill fallback', undefined, undefined, 1, false, false, undefined],
    ['keeps a deleted Skill selected by a rule as best effort', undefined, undefined, 1, false, false, 'artifact'],
    ['refuses before native open when its admitted Project Skill rules change', undefined, 'skill_rules_changed', 0, 'changed', false, undefined],
    ['opens a detached Run when its unchanged Project Skill rules catalog reloads during preparation', undefined, undefined, 1, 'reloading', false, undefined],
    ['refuses when native delivery rejects an explicitly selected skill',
        SessionCapabilitySelectionV1Schema.parse({ skills: { forceIncludeSkillIds: ['library'] } }), 'launch_path_unsupported', 1, false, true, undefined],
    ['reports refused native delivery of an automatic skill and starts',
        undefined, undefined, 1, false, true, undefined],
] as const)('detached Run %s', async (_case, capabilitySelection, expectedCode, expectedOpens, rulesTransition, nativeRefusal, missingContent) => {
    if (nativeRefusal) {
        const directory = await createTempDir('happier-detached-skill-native-');
        const store = createSkillStore({ happyHomeDir: directory });
        const controlToken = 'detached-native-skill-fixture';
        const daemon = createDaemonControlApp({
            getChildren: () => [], machineId: 'machine', stopSession: async () => ({ status: 'not_found' }),
            spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
            requestShutdown: () => {}, onHappySessionWebhook: () => {}, controlToken, skillStore: store,
        });
        const url = await daemon.listen({ port: 0, host: '127.0.0.1' });
        const state = vi.spyOn(persistence, 'readDaemonState').mockResolvedValue({
            pid: process.pid, httpPort: Number(new URL(url).port), controlToken,
            startedAt: Date.now(), startedWithCliVersion: 'test',
        });
        onTestFinished(async () => {
            state.mockRestore();
            await daemon.close();
            await store.retire();
            await removeTempDir(directory);
        });
    }
    const lifetime = new AbortController();
    const runId = `detached-skill-${expectedCode ?? 'fallback'}`;
    const agentId = nativeRefusal ? 'claude' : 'opencode';
    const lease = { pluginId: `happier.builtin.agent.${agentId}`, pluginVersion: '1.0.0', agentId, localAgentId: agentId,
        occurrenceId: runId, isCurrent: () => !lifetime.signal.aborted };
    const requesterCredentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.fixture`, encryption: null };
    const settings = accountSettingsParse({});
    const projectRef = { serverId: 'home', projectKey: 'skill-project' };
    const organizationKey = { kind: 'project-organization' as const, ...projectRef };
    const snapshot: ActiveAccountSettingsSnapshot = { source: 'network', settings, settingsVersion: 1, loadedAtMs: 1,
        scopeKey: resolveAccountSettingsScopeKeyForToken(requesterCredentials.token), settingsSecretsReadKeys: [],
        mcpServerCatalog: { status: 'ready', authority: 'active', revision: 1, diagnostics: [], catalog: { v: 1, servers: [], bindings: [] } },
        promptLibraryCatalog: { status: 'ready', diagnostics: [], rows: [{ revision: 1,
            record: { key: 'skill-rules', value: { v: 1, rules: [{ id: 'library-on', skillId: missingContent === 'plugin' ? removedPluginSkillId : 'library',
                target: rulesTransition ? { t: 'project', projectKey: projectRef.projectKey } : { t: 'allMachines' },
                enabled: true, createdAt: 1, updatedAt: 1 }] } } }], tombstones: [] } };
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials: requesterCredentials, snapshot,
        serverHttpBaseUrl: 'https://detached-run-requester.test', isCurrent: async () => true });
    let mcpDemands = 0;
    const resolveAccountSettingsSnapshot = Object.assign(async (request: Parameters<AccountSettingsSnapshotResolver>[0]) => {
        if (request?.mcpServerCatalog) mcpDemands++;
        return snapshot;
    }, { readOperationContext: () => operationContext }) satisfies AccountSettingsSnapshotResolver;
    let skillReadable: boolean = nativeRefusal || missingContent === 'artifact-on-resume';
    const skillMd = '---\nname: library\ndescription: The chosen skill.\n---\nChosen skill body';
    const artifact = { id: 'library', ownerAccountId: 'requester', access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
        header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_bundle.v2', title: 'library', bundleSchemaId: 'skills.skill_md_v1' }),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, createdAtMs: 1, updatedAtMs: 1, entries: [
            { path: 'SKILL.md', contentKind: 'utf8', contentBase64: Buffer.from(skillMd).toString('base64') },
        ] }) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    let skillReads = 0;
    const mcpDemandsWhenReadingSkill: number[] = [];
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        const { pathname } = new URL(url);
        if (pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return { status: 200,
            data: ProjectAccountRowListResponseV1Schema.parse({ status: 'listed', coverage: 'complete', rows: [] }) };
        if (pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`) return projectAccountRowReadResponse([
            { key: organizationKey, revision: 1, content: { t: 'plain', v: { key: organizationKey, value: { label: 'Skill Project' } } } },
        ], body);
        const isPluginRead = pathname === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'];
        if (!isPluginRead && pathname !== '/v1/artifacts/read') throw new Error(`Unexpected Home post: ${pathname}`);
        skillReads += 1;
        mcpDemandsWhenReadingSkill.push(mcpDemands);
        if (isPluginRead) return { status: 200, data: PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse({
            availabilityCursor: 1, inventoryComplete: true, releases: [], snapshots: [],
        }) };
        if (rulesTransition === 'reloading') {
            await operationContext.commitPromptLibraryCatalog({ expectedSettingsVersion: 1, catalog: { status: 'loading' } });
        } else if (rulesTransition === 'changed') {
            await operationContext.commitPromptLibraryCatalog({ expectedSettingsVersion: 1, catalog: {
                status: 'ready', diagnostics: [], tombstones: [],
                rows: [{ revision: 2, record: { key: 'skill-rules', value: { v: 1, rules: [] } } }],
            } });
        } else if (!skillReadable) {
            if (missingContent === 'artifact' || missingContent === 'artifact-on-resume') return artifactReadResponse(body, () => null);
            throw new Error('artifact boundary unavailable');
        }
        return artifactReadResponse(body, id => id === artifact.id ? artifact : null);
    });
    const homeReads = vi.spyOn(axios, 'get').mockImplementation(async url => {
        const { pathname } = new URL(url);
        if (pathname === PROMPT_LIBRARY_ROWS_ROUTE_V1) {
            const catalog = snapshot.promptLibraryCatalog;
            if (catalog?.status !== 'ready') throw new Error('Missing prompt rows');
            return { status: 200, data: { status: 'listed', rows: [
                ...catalog.rows.map(({ record, revision }) => ({ key: record.key, revision, content: { t: 'plain', v: record } })),
                { key: 'skill-usage', revision: 1, content: { t: 'plain', v: { key: 'skill-usage', value: { v: 1, lastUsedAt: {} } } } },
            ] } };
        }
        if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
        if (pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        throw new Error(`Unexpected Home read: ${pathname}`);
    });
    const exec = createStablePluginExecService({ signal: lifetime.signal, isOccurrenceCurrent: lease.isCurrent,
        agentIsolation: { requesterIdentity: { kind: 'isolated', separationRequired: false, requester: {
            serverId: 'home', accountId: 'requester', machineId: 'machine', installationId: 'install',
        } }, read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
        async resolveExecutable() { throw new Error('Provider process is the test boundary'); },
        async resolvePath() { throw new Error('This fixture opens no filesystem Action'); },
    });
    const actualFetch = globalThis.fetch;
    const featureHttp = vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) =>
        new URL(url instanceof Request ? url.url : String(url)).pathname === '/v1/features'
            ? Promise.resolve(Response.json({ features: {}, capabilities: {} }))
            : actualFetch(url, init));
    resetServerFeaturesClientForTests();
    const warn = vi.spyOn(logger, 'warn');
    const opens: AgentExecutionRunOpenRequest[] = [];
    const native = { async openRun(request: AgentExecutionRunOpenRequest) {
        opens.push(request);
        return {
            ...(nativeRefusal ? { skillsDelivered: false } : {}),
            watch() { return { dispose() {} }; },
            async send() { return { status: 'admitted' as const }; },
            async dispose() {},
        } satisfies AgentExecutionRunConversationRuntimeV1;
    } };
    const agent = readAgentCatalogSnapshot({ agentId }).agentDefinitionsById.get(agentId);
    const openRun = (reopeningRetainedRun?: true) => {
        const start = { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable', reopeningRetainedRun } as const;
        return createNativeAgentExecutionRunHostRuntime({
            runtime: { sessions: { open: createFixtureConversationOpener(native.openRun) } },
            openRun: native.openRun, lease, supportsResume: true,
            services: Promise.resolve({ ...createUnavailablePluginServices(), exec }),
            options: { cwd: detachedMcpProjectCwd, runId, scope: 'detached', backendId: lease.agentId, permissionMode: 'yolo', start },
            createExecutionRunContext: createNativeAgentExecutionRunContextLeaseFactory({ lease, runId, start,
                permissionMode: 'yolo', controllerOccurrenceId: 'controller', callId: 'call', sidechainId: 'sidechain', runtimeRegistry: null,
                directory: detachedMcpProjectCwd, machineId: 'machine', accountSettings: settings, resolveAccountSettingsSnapshot,
                ...(capabilitySelection ? { capabilitySelection } : {}),
                ...(rulesTransition ? { projectContext: { projectRef } } : {}), agent,
            }),
        });
    };
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const host = openRun();
    const reopened: ReturnType<typeof openRun>[] = [];
    try {
        const provision = host.provisionRuntime({ initialPrompt: 'Read the admitted library skill.' });
        if (expectedCode) await expect(provision).rejects.toMatchObject({ code: expectedCode });
        else await expect(provision).resolves.toMatchObject({ runtimeId: runId });
        expect(opens).toHaveLength(expectedOpens);
        expect(skillReads).toBe(1);
        if (!rulesTransition) expect.soft(mcpDemandsWhenReadingSkill, 'MCP demand starts before the selected Skill read settles').toEqual([1]);
        if (nativeRefusal) {
            expect(opens[0]?.skills?.items).toContainEqual(expect.objectContaining({ skillId: 'library' }));
            if (!expectedCode) expect(warn).toHaveBeenCalledWith('[EXECUTION RUN] provider failure',
                expect.objectContaining({ runId, code: 'launch_path_unsupported', phase: 'open' }));
            return;
        }
        const attemptOpen = async (readable: boolean, resumeRuntimeId?: string, reopeningRetainedRun?: true) => {
            skillReadable = readable;
            const next = openRun(reopeningRetainedRun);
            reopened.push(next);
            return await next.provisionRuntime(resumeRuntimeId
                ? { resumeRuntimeId }
                : { initialPrompt: 'Read the admitted library skill.' });
        };
        if (missingContent === 'artifact-on-resume') {
            expect(opens[0]).toMatchObject({ kind: 'create', input: { text: expect.stringContaining('The chosen skill.') } });
            await host.dispose();
            await expect(attemptOpen(false, 'native-library-run', true)).resolves.toMatchObject({ runtimeId: runId });
            expect(opens).toMatchObject([{ kind: 'create' }, { kind: 'resume', checkpointId: 'native-library-run' }]);
            return;
        }
        if (missingContent === 'artifact' && expectedCode) {
            // A new Run can open an existing provider session, but still needs to admit its explicit Skills.
            await expect(attemptOpen(false, 'native-library-run')).rejects.toMatchObject({ code: expectedCode });
            expect(opens).toHaveLength(0);
        }
        if (!expectedCode || rulesTransition || missingContent) return;
        // The same choice starts once the skill can be read.
        await expect(attemptOpen(true)).resolves.toMatchObject({ runtimeId: runId });
        expect(opens.map(request => request.kind)).toEqual(['create']);
        // A later reopen refuses again before the agent opens, then works when the skill returns.
        await expect(attemptOpen(false, 'native-library-run', true)).rejects.toMatchObject({ code: expectedCode });
        expect(opens).toHaveLength(1);
        await attemptOpen(true, 'native-library-run', true);
        expect(opens.map(request => request.kind)).toEqual(['create', 'resume']);
    } finally {
        for (const next of reopened) await next.dispose();
        await host.dispose();
        warn.mockRestore();
        post.mockRestore();
        homeReads.mockRestore();
        featureHttp.mockRestore();
        resetServerFeaturesClientForTests();
        lifetime.abort();
        vi.unstubAllEnvs();
    }
});

it('publishes admitted detached Run Action discovery without granting hands-off writes', async () => {
    const lifetime = new AbortController();
    const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-run-actions-' });
    const registration = createGitScmBackendRuntimeRegistration();
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
        definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.backend.git/git',
        executableDefinition: registration.runtime!, registration,
        hostingProviderRuntimeServices: createScmHostingProviderRuntimeServicesForTest(),
    })]);
    const pluginId = 'acme.detached';
    const lease = { pluginId, pluginVersion: '1.0.0', agentId: `${pluginId}/default`, localAgentId: 'default',
        occurrenceId: 'detached-actions', isCurrent: () => !lifetime.signal.aborted };
    const unavailable = createUnavailablePluginServices();
    let directPlacementWithdrawn = false;
    const exec = createStablePluginExecService({ signal: lifetime.signal, isOccurrenceCurrent: lease.isCurrent,
        agentIsolation: { requesterIdentity: { kind: 'isolated', separationRequired: false, accountAutomation: true,
            requester: { serverId: 'home', accountId: 'account', machineId: 'machine-1', installationId: 'installation' } },
            read: () => directPlacementWithdrawn
                ? { enabled: true, status: { kind: 'applying', phase: 'runtime_replacement' }, workspaceRoots: [] }
                : { enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] } },
        async resolveExecutable() { throw new Error('No provider process is launched by this host boundary fixture'); },
        async resolvePath() { throw new Error('No filesystem Action is used'); },
    });
    const createFactory = (runId: string, rootPath: string, selectedExec = exec) => createNativeAgentExecutionRunContextLeaseFactory({ lease, runId,
        controllerOccurrenceId: 'controller', callId: 'call', sidechainId: 'sidechain', runtimeRegistry: null,
        directory: rootPath, machineId: 'machine-1', accountSettings: null,
        permissionMode: 'read_only', workspaceWrites: 'deny', start: { intent: 'delegate' },
        async createInvocationServices({ signal, readActiveTurnAdmissionWitness, actionTarget }) {
            return { ...unavailable, exec: selectedExec, actions: createPluginInvocationActionsService({
                seed: { plugin: { id: pluginId, version: '1.0.0' },
                    contribution: { id: 'default', qualifiedId: `${pluginId}/agents/default` },
                    ...createPluginActionCallerMaterializationFixture(pluginId),
                    occurrenceId: lease.occurrenceId, surface: 'agent', signal, processOwner: { kind: 'run', runId },
                    approvalContext: { externalActionTarget: actionTarget },
                    isOccurrenceCurrent: lease.isCurrent, readActiveTurnAdmissionWitness },
                actionExecutor: createActionExecutor({ ...createUnavailableActionTransportDeps(),
                    scmActionExecute: createCliActionDeps({ token: 'detached-fixture', credentials: { token: 'detached-fixture', encryption: null },
                        sessionId: '', mode: 'plain', ctx: null,
                        // Substitute Machine RPC, keeping its actual targeted envelope,
                        // repository selection, filesystem policy and Git execution real.
                        machineActionDirectTargetTransport: { machineId: 'machine-1', invoke: async (method, request) => {
                            if (method !== 'scm.log.list') throw new Error(`Unexpected Machine RPC: ${method}`);
                            const { input } = TargetedActionRpcRequestV1Schema.parse(request);
                            return executeScmActionOperation({ actionId: 'scm.log.list', input, workingDirectory: rootPath,
                                accessPolicy: { kind: 'restrictedRoots', roots: [rootPath] }, registry });
                        } },
                    }).scmActionExecute,
                }),
                async invokeContributedAction() { throw new Error('No contributed Action is used'); },
            }) };
        },
    });
    const factory = createFactory('detached-actions', repository.rootPath);
    const siblingRepository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-sibling-actions-' });
    const witness = () => ({ turnId: 'turn', inputId: 'input', userMessageSeq: null, userMessageSeqs: [], callerPermissionMode: 'read-only' as const,
        causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'read-only' as const } });
    let bound: Awaited<ReturnType<typeof factory>> | undefined;
    let sibling: Awaited<ReturnType<typeof factory>> | undefined;
    try {
    bound = await factory({ services: unavailable, signal: lifetime.signal,
        readActiveTurnAdmissionWitness: () => ({ turnId: 'turn', inputId: 'input', userMessageSeq: null,
            userMessageSeqs: [], callerPermissionMode: 'read-only',
            causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' } }),
    });
        expect(bound.context).not.toHaveProperty('session');
        expect(bound.mcpServers?.happier).toBeDefined();
        const config = bound.mcpServers!.happier;
        const contextFile = config.env?.[SESSION_MCP_CONTEXT_FILE_ENV];
        expect(contextFile).toBeTypeOf('string');
        const sessionContext = SessionMcpLocalContextSchema.parse({
            ...JSON.parse(await readFile(contextFile!, 'utf8')),
            bearerToken: config.env?.[SESSION_MCP_BEARER_ENV],
        });
        const call = (toolName: string, args: unknown) => callSessionMcpTool({ source: 'happier', toolName, args, sessionContext });
        await expect(call('action_spec_get', { id: 'scm.log.list' })).resolves.toMatchObject({ ok: true });
        const explicitLog = await call('action_execute', { actionId: 'scm.log.list', input: { cwd: repository.rootPath, limit: 1, skip: 0 } });
        expect(explicitLog, JSON.stringify(explicitLog))
            .toMatchObject({ ok: true, result: { success: true, entries: [expect.objectContaining({ sha: repository.headCommit })] } });
        await expect(call('action_execute', { actionId: 'scm.log.list', input: { limit: 20 } }))
            .resolves.toMatchObject({ ok: true, result: { success: true, entries: [expect.objectContaining({ sha: repository.headCommit })] } });
        await expect(call('action_execute', { actionId: 'settings.set', input: { anchor: 'voiceConversations.minSpeechMs', value: 1100 } }))
            .resolves.toMatchObject({ ok: false });
        await expect(callSessionMcpTool({ source: 'happier', toolName: 'action_spec_get', args: { id: 'scm.log.list' },
            sessionContext: { ...sessionContext, bearerToken: 'A'.repeat(43) } })).resolves.toMatchObject({ ok: false, errorCode: 'not_authenticated' });
        sibling = await createFactory('sibling-actions', siblingRepository.rootPath)({ services: unavailable,
            signal: lifetime.signal, readActiveTurnAdmissionWitness: witness });
        const siblingConfig = sibling.mcpServers!.happier;
        const siblingContext = SessionMcpLocalContextSchema.parse({
            ...JSON.parse(await readFile(siblingConfig.env![SESSION_MCP_CONTEXT_FILE_ENV]!, 'utf8')),
            bearerToken: siblingConfig.env![SESSION_MCP_BEARER_ENV],
        });
        await expect(callSessionMcpTool({ source: 'happier', toolName: 'action_execute',
            args: { actionId: 'scm.log.list', input: { limit: 20 } }, sessionContext: siblingContext }))
            .resolves.toMatchObject({ ok: true, result: { success: true, entries: [expect.objectContaining({ sha: siblingRepository.headCommit })] } });
        // A sibling bearer selects sibling authority, even at the shared endpoint.
        await expect(callSessionMcpTool({ source: 'happier', toolName: 'action_execute',
            args: { actionId: 'scm.log.list', input: { cwd: repository.rootPath, limit: 1, skip: 0 } },
            sessionContext: { ...sessionContext, bearerToken: siblingContext.bearerToken } })).resolves.toMatchObject({ ok: true, result: { success: false } });
        const expectedMcpServers: Record<string, JsonValue> = { happier: { transport: 'stdio', command: config.command,
            ...(config.args ? { args: [...config.args] } : {}), ...(config.env ? { env: { ...config.env } } : {}), mode: 'required' } };
        const native = await createMuseMspProcessFixture({ cwd: repository.rootPath, expectedMcpServers,
            recordingPath: fileURLToPath(new URL('../../../../../../../packages/plugins/muse/src/agent/testkit/fixtures/mcp.json', import.meta.url)) });
        const nativeBoundary = createStablePluginExecService({ ...native, signal: lifetime.signal, isOccurrenceCurrent: lease.isCurrent });
        // Substitute only the external native process boundary. Muse's actual MSP
        // initialize/session-start requests consume the produced detached Run descriptor.
        const context = bound.context;
        const open = createMuseAgentRuntime().sessions.open as AgentConversationOpener;
        const conversation = await open({
            kind: 'create', runId: context.executionRun.id, cwd: repository.rootPath,
            profile: { pluginId: lease.pluginId, localId: lease.localAgentId },
            input: { text: 'Inspect the repository' }, mcpServers: bound.mcpServers,
            configuration: { model: { value: null, updatedAtMs: 0 }, mode: { value: null, updatedAtMs: 0 },
                permissionIntent: { value: 'read-only', updatedAtMs: 0 }, workspaceWrites: 'deny', options: {} },
        }, { ...context, services: { ...context.services, exec: { ...context.services.exec, clients: {
            ...context.services.exec.clients,
            spawn: (spec, options) => nativeBoundary.clients.spawn(spec, { signal: options?.signal }),
        } } } });
        await conversation.dispose();
        directPlacementWithdrawn = true;
        // This Run keeps its admitted direct placement, but still requires
        // Project native preparation; a sibling generic launch is not admitted.
        await expect(authorizePluginExecLaunchForHost(exec, {
            executable: { kind: 'systemTool', id: 'fixture.agent' }, cwd: repository.rootPath,
        }, { signal: lifetime.signal, nativeLaunch: bound.context.executionRun.services.nativeLaunch, agentIsolation: null }))
            .rejects.toMatchObject({ code: 'plugin_exec_native_launch_unavailable' });
        await expect(authorizePluginExecLaunchForHost(exec, {
            executable: { kind: 'systemTool', id: 'fixture.agent' }, cwd: repository.rootPath,
        }, { signal: lifetime.signal, agentIsolation: null })).rejects.toMatchObject({ code: 'agent_isolation_unavailable' });
        directPlacementWithdrawn = false;
        // Runner/daemon RPC does not transfer endpoint custody. This optional
        // projection adds no RPC admission; native admission still owns refusal.
        let daemonAdmissionDenied = false;
        const runnerExec = createStableRunnerPluginExecService({ signal: lifetime.signal, isOccurrenceCurrent: lease.isCurrent,
            agentCli: unavailable.exec.agentCli,
            async resolveSystemTool() { throw new Error('No runner system tool is resolved'); },
            async resolveExecutable() { throw new Error('No runner executable is resolved'); },
            async authorizeLaunch() { throw new Error('No runner process is launched'); },
            async admitAgentNativeLaunch() {
                if (daemonAdmissionDenied) throw Object.assign(new Error('Requester authority unavailable'), { code: 'agent_isolation_unavailable' });
            },
        });
        const delegated = await createFactory('delegated-run', repository.rootPath, runnerExec)({ services: unavailable,
            signal: lifetime.signal, readActiveTurnAdmissionWitness: witness });
        try {
            expect(delegated.context.executionRun.id).toBe('delegated-run');
            expect(delegated.mcpServers?.happier).toBeUndefined();
            daemonAdmissionDenied = true;
            await expect(admitAgentNativeMcpPlacementForHost(runnerExec)).resolves.toBeNull();
            await expect(captureAgentNativeLaunchAuthorityForHost(runnerExec, 'exec')!.admit())
                .rejects.toMatchObject({ code: 'agent_isolation_unavailable' });
        } finally { await delegated.dispose(); }
        const unavailablePlacement = createStablePluginExecService({ signal: lifetime.signal, isOccurrenceCurrent: lease.isCurrent,
            agentIsolation: { requesterIdentity: { kind: 'isolated', separationRequired: true,
                requester: { serverId: 'home', accountId: 'guest', machineId: 'machine-1', installationId: 'installation' } },
                read: () => ({ enabled: true, status: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' }, workspaceRoots: [repository.rootPath] }) },
            async resolveExecutable() { throw new Error('No native effect before placement'); },
            async resolvePath() { throw new Error('No path lookup before placement'); },
        });
        await expect(admitAgentNativeMcpPlacementForHost(unavailablePlacement)).rejects.toMatchObject({ code: 'agent_isolation_unavailable' });
        if (process.platform === 'linux') {
            // OS identity is a constructed boundary fact; the real operation,
            // Run qualifier, Exec finalizer and native frame remain composed.
            const nativeIdentity = { agentUid: process.getuid!() + 1, agentGid: process.getgid!() + 1, home: repository.rootPath };
            const holder = requireSessionHolderExecutablePath();
            const payload = join(repository.rootPath, 'selected-payload');
            const selectedHolder = join(payload, 'node_modules', '@happier-dev', 'iroh-native', 'native', basename(holder));
            await mkdir(dirname(selectedHolder), { recursive: true });
            await copyFile(holder, selectedHolder);
            let heldMaterial: AgentLaunchOperationMaterialization | undefined = {
                materializationKey: 'prepared-run', environment: {}, selectedMaterials: [],
            };
            const target = projectAgentIsolationOperationMaterial(nativeIdentity, heldMaterial);
            const operation = createAgentIsolationOperationContext({ signal: lifetime.signal,
                managedHappierBinaryPath: join(payload, 'happier'), nativeIdentity,
                requesterIdentity: { kind: 'isolated', separationRequired: true, homeServerIdentityId: 'home',
                    requester: { serverId: 'home', accountId: 'guest', machineId: 'machine-1', installationId: 'installation' } },
                machine: { read: () => ({ enabled: true, status: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' },
                    workspaceRoots: [repository.rootPath] }) },
                readMaterial: () => heldMaterial, readTarget: () => target,
            });
            const preparedExec = createStablePluginExecService({ signal: lifetime.signal, isOccurrenceCurrent: lease.isCurrent,
                agentIsolation: operation, async prepareAgentNativeLaunch() { return undefined; },
                async resolveExecutable() { return { command: '/fixture/agent' }; },
                async resolvePath() { return repository.rootPath; },
            });
            const prepared = await createFactory('prepared-run', repository.rootPath, preparedExec)({ services: unavailable,
                signal: lifetime.signal, readActiveTurnAdmissionWitness: witness });
            try {
                const preparedConfig = prepared.mcpServers!.happier;
                expect(preparedConfig.env?.[SESSION_MCP_CONTEXT_FILE_ENV]).toBe(join(target.runtimeHome, '.happier/session-mcp.json'));
                const launch = await authorizePluginExecLaunchForHost(preparedExec, {
                    executable: { kind: 'systemTool', id: 'fixture.agent' }, cwd: repository.rootPath,
                }, { signal: lifetime.signal, agentIsolation: operation, nativeLaunch: prepared.context.executionRun.services.nativeLaunch });
                try {
                    const frame = await readAgentLaunchFrame(Readable.from([launch.stdinPreamble!], { objectMode: false }));
                    expect(frame.executable).toBe('/fixture/agent');
                    const material = frame.selectedMaterials.find(file => file.relativePath === '.happier/session-mcp.json');
                    expect(material).toBeDefined();
                    // The published Agent-readable file names the socket only; the bearer rides the MCP config.
                    expect(JSON.parse(Buffer.from(material!.contentBase64, 'base64').toString('utf8')))
                        .toEqual({ v: 1, socketPath: expect.any(String) });
                    const privateContextPath = join(target.runtimeHome, material!.relativePath);
                    expect(frame.environment[SESSION_MCP_CONTEXT_FILE_ENV]).toBe(privateContextPath);
                    expect(JSON.stringify(frame).includes(preparedConfig.env![SESSION_MCP_BEARER_ENV]!)).toBe(false);
                    // Stand in for the privileged shim's file publication. The provider has
                    // its own child environment and passes the received MCP descriptor to it.
                    await mkdir(dirname(privateContextPath), { recursive: true });
                    await writeFile(privateContextPath, Buffer.from(material!.contentBase64, 'base64'), { mode: 0o600 });
                    expect(preparedConfig.command).toBe(selectedHolder);
                    const client = new Client({ name: 'detached-run-provider', version: '1' });
                    try {
                        await client.connect(new StdioClientTransport({ command: preparedConfig.command,
                            args: [...preparedConfig.args ?? []], env: { ...preparedConfig.env }, stderr: 'pipe' }));
                        expect(preparedConfig.env?.[SESSION_MCP_CONTEXT_FILE_ENV]).toBe(privateContextPath);
                        const read = await client.callTool({ name: 'action_execute', arguments: {
                            actionId: 'scm.log.list', input: { limit: 1, skip: 0 },
                        } });
                        expect(read.isError).not.toBe(true);
                        expect(JSON.stringify(read.content)).toContain(repository.headCommit);
                        // A Run's Agent gets the same content-free repair envelope as a Session's Agent.
                        const rejected = 'private-rejected-limit-value';
                        const refused = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute', arguments: {
                            actionId: 'scm.log.list', input: { limit: rejected, skip: 0 },
                        } }));
                        expect(refused.isError).toBe(true);
                        const failure = refused.content.find(item => item.type === 'text');
                        if (failure?.type !== 'text') throw new Error('Missing MCP refusal payload');
                        expect(JSON.parse(failure.text)).toMatchObject({ errorCode: 'invalid_parameters',
                            details: { issues: expect.arrayContaining([expect.objectContaining({ path: ['limit'] })]) } });
                        expect(failure.text).not.toContain(rejected);
                    } finally { await client.close(); }
                } finally { await launch.release(); }
                heldMaterial = undefined;
                await expect(admitAgentNativeMcpPlacementForHost(preparedExec)).rejects.toMatchObject({ code: 'agent_isolation_unavailable' });
                await expect(authorizePluginExecLaunchForHost(preparedExec, {
                    executable: { kind: 'systemTool', id: 'fixture.agent' }, cwd: repository.rootPath,
                }, { signal: lifetime.signal, agentIsolation: operation, nativeLaunch: prepared.context.executionRun.services.nativeLaunch }))
                    .rejects.toMatchObject({ code: 'agent_isolation_unavailable' });
            } finally { await prepared.dispose(); }
        }
        await bound.dispose();
        bound = undefined;
        await expect(call('action_spec_get', { id: 'scm.log.list' })).resolves.toMatchObject({ ok: false });
        await expect(callSessionMcpTool({ source: 'happier', toolName: 'action_spec_get', args: { id: 'scm.log.list' },
            sessionContext: siblingContext })).resolves.toMatchObject({ ok: true });
    } finally {
        lifetime.abort();
        await sibling?.dispose();
        await bound?.dispose();
        await rm(repository.rootPath, { recursive: true, force: true });
        await rm(siblingRepository.rootPath, { recursive: true, force: true });
    }
});

it.each([
    { interaction: 'approval', permissionMode: 'default', intent: 'delegate' },
    { interaction: 'question', permissionMode: 'default', intent: 'delegate' },
    { interaction: 'question', permissionMode: 'read_only', intent: 'delegate' },
    { interaction: 'question', permissionMode: 'default', intent: 'review' },
] as const)('fails a finite $intent $permissionMode run whose native $interaction cannot be presented', async ({ interaction, permissionMode, intent }) => {
    const runId = `unsupported-${interaction}-${permissionMode}`;
    const lease = { pluginId: 'acme.detached', pluginVersion: '1.0.0', agentId: 'acme.detached/default',
        localAgentId: 'default', occurrenceId: runId, isCurrent: () => true };
    const factory = {
        async openRun(request: AgentExecutionRunOpenRequest, context: AgentExecutionRunRuntimeContextV1) {
            if (request.kind === 'fork') throw new Error('No fork');
            // Only the provider-native conversation is a boundary fake. It can
            // finish normally after an unavailable prompt was denied by its SDK.
            let listener: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
            return {
                watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
                async send(input) {
                    listener?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
                    listener?.({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
                    if (interaction === 'approval') await context.services.interactions.requestApproval({
                        kind: 'approval', title: 'Write file',
                        subject: { kind: 'tool', name: 'Write', input: { path: '/repo/a', content: 'changed' } },
                    });
                    else await context.services.interactions.askQuestions({ kind: 'questions', title: 'Choose scope',
                        questions: [{ id: 'scope', prompt: 'Which scope?', type: 'text', required: true }],
                    });
                    listener?.({ kind: 'message-delta', turnId: input.delivery.turnId, channel: 'assistant', text: 'Partial answer' });
                    listener?.({ kind: 'turn-complete', turnId: input.delivery.turnId });
                    return { status: 'admitted' as const };
                },
                async dispose() {},
            } satisfies AgentExecutionRunConversationRuntimeV1;
        },
    };
    const start = { intent, runClass: 'bounded', retentionPolicy: 'ephemeral', ioMode: 'request_response' } as const;
    const host = createNativeAgentExecutionRunHostRuntime({
        runtime: { sessions: { open: createFixtureConversationOpener(factory.openRun) } },
        openRun: factory.openRun, lease, supportsResume: false,
        options: { cwd: '/repo', runId, scope: 'detached', backendId: lease.agentId, permissionMode, start },
        createExecutionRunContext: createNativeAgentExecutionRunContextLeaseFactory({ lease, runId, start, permissionMode,
            controllerOccurrenceId: `${runId}-controller`, callId: `${runId}-call`, sidechainId: `${runId}-sidechain`,
            runtimeRegistry: null, directory: '/repo', machineId: 'machine', accountSettings: null,
        }),
    });
    try {
        await host.provisionRuntime({ initialPrompt: 'Complete the helper task' });
        await expect(host.waitForTurnCompletion?.()).rejects.toMatchObject({ executionRunErrorCode: 'execution_run_interaction_unavailable' });
    } finally { await host.dispose(); }
});

it.each(['finite', 'retained'] as const)('hands a Workflow step’s captured images to a %s detached Agent', async lifetime => {
    const runId = `workflow-images-${lifetime}`;
    const lease = { pluginId: 'acme.detached', pluginVersion: '1.0.0', agentId: 'acme.detached/default',
        localAgentId: 'default', occurrenceId: runId, isCurrent: () => true };
    const image = { id: 'frame', url: 'data:image/png;base64,iVBORw0KGgo=', mimeType: 'image/png' } as const;
    const consumed: unknown[] = [];
    const start = { intent: 'delegate', runClass: lifetime === 'finite' ? 'bounded' : 'long_lived',
        retentionPolicy: lifetime === 'finite' ? 'ephemeral' : 'resumable', ioMode: 'request_response',
        readWorkflowInputImages: (localInputId: string) => localInputId === 'judge-input' ? async () => [image] : undefined,
        recordWorkflowImageConsumption: (localInputId: string, count: number) => { consumed.push([localInputId, count]); },
    } as const;
    const received: unknown[] = [];
    const factory = {
        async openRun(_request: AgentExecutionRunOpenRequest, context: AgentExecutionRunRuntimeContextV1): Promise<AgentExecutionRunConversationRuntimeV1> {
            let listener: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
            return {
                watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
                async send(request) {
                    received.push(...await resolveVerifiedAgentInputImages(
                        readAgentInputImageReferences(request.input.structuredInput), context.executionRun.services.inputFiles));
                    listener?.({ kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
                    listener?.({ kind: 'turn-start', turnId: request.delivery.turnId, startedBy: 'host' });
                    listener?.({ kind: 'turn-complete', turnId: request.delivery.turnId });
                    return { status: 'admitted' };
                },
                async dispose() {},
            };
        },
    };
    const createExecutionRunContext = createNativeAgentExecutionRunContextLeaseFactory({ lease, runId, start, permissionMode: 'read-only',
        controllerOccurrenceId: `${runId}-controller`, callId: `${runId}-call`, sidechainId: `${runId}-sidechain`,
        runtimeRegistry: null, directory: '/repo', machineId: 'machine', accountSettings: null,
    });
    const host = createNativeAgentExecutionRunHostRuntime({
        runtime: { sessions: { open: createFixtureConversationOpener(factory.openRun) } },
        openRun: factory.openRun, lease, supportsResume: false,
        options: { cwd: '/repo', runId, scope: 'detached', backendId: lease.agentId, permissionMode: 'read-only', start },
        createExecutionRunContext, resolveStructuredInputForDispatch: createExecutionRunContext.resolveStructuredInputForDispatch,
    });
    try {
        const { runtimeId } = await host.provisionRuntime();
        await host.deliverInput(runtimeId, { text: 'Compare the frames', structuredInput: { v: 1, workflowImageInputCount: 1 } },
            { localId: 'judge-input' });
        await host.waitForTurnCompletion?.();
        expect(received).toEqual([expect.objectContaining({ url: image.url, mimeType: 'image/png' })]);
        expect(consumed).toEqual([['judge-input', 1]]);
    } finally { await host.dispose(); }
});

it.each(['public', 'narrowed', 'no_tools'] as const)('keeps detached %s native approvals on the active input authority', async source => {
    const runId = `authority-${source}`;
    const permissionMode = source === 'public' ? 'read_only' : source === 'no_tools' ? 'no_tools' : 'yolo';
    const admitted = resolveExecutionRunInputAuthority({ permissionMode,
        ...(source === 'narrowed' ? {
            causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
            effectiveCallerPermissionMode: 'read-only',
        } : source === 'no_tools' ? {
            causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' },
        } : {}),
    });
    if (!admitted.ok) throw new Error(admitted.error);
    const lease = { pluginId: 'acme.detached', pluginVersion: '1.0.0', agentId: 'acme.detached/default',
        localAgentId: 'default', occurrenceId: 'authority-fixture', isCurrent: () => true };
    let context!: AgentExecutionRunRuntimeContextV1;
    let listener: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
    let readWitness: (() => AgentInvocationTurnAdmissionWitness | null) | undefined;
    let expectedAttribution: ReturnType<typeof materializeActionRequestAttributionV1>;
    let suppliedAttribution: typeof expectedAttribution;
    const approve = (name: string, input: { readonly [key: string]: JsonValue } = { path: '/repo/a' }) => context.services.interactions.requestApproval({ kind: 'approval', title: 'Native tool',
        subject: { kind: 'tool', name, input } });
    const factory = {
        async openRun(_request: AgentExecutionRunOpenRequest, current: AgentExecutionRunRuntimeContextV1): Promise<AgentExecutionRunConversationRuntimeV1> {
            context = current;
            return {
                watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
                async send(input, options) {
                    Object.assign(suppliedAttribution.requester ?? {}, { accountId: 'later-caller' });
                    expect(readWitness?.()?.actionRequestAttributionV1).toEqual(expectedAttribution);
                    expect(Object.isFrozen(readWitness?.()?.actionRequestAttributionV1)).toBe(true);
                    expect(input).not.toHaveProperty('actionRequestAttributionV1');
                    expect(options).not.toHaveProperty('actionRequestAttributionV1');
                    expect(options).not.toHaveProperty('effectiveCallerPermissionMode');
                    expect(options).toMatchObject({ permissionIntent: 'read-only' });
                    expect(input.causalPermissionAuthority).toEqual(admitted.causalPermissionAuthority);
                    listener?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
                    listener?.({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
                    await expect(approve('Read')).resolves.toMatchObject({ status: source === 'no_tools' ? 'declined' : 'approved' });
                    await expect(approve('Write')).resolves.toMatchObject({ status: 'declined' });
                    await expect(approve('mcp__happier__settings_get', { anchor: 'voiceConversations.minSpeechMs' }))
                        .resolves.toMatchObject({ status: 'approved' });
                    await expect(approve('mcp__happier__session_stop', { sessionId: 'other-session' }))
                        .resolves.toMatchObject({ status: 'declined' });
                    await expect(approve('mcp__happier__settings_invoke', { anchor: 'voicePrivacy.forgetVoiceAgentMemory' }))
                        .resolves.toMatchObject({ status: 'declined' });
                    await expect(approve('mcp__happier__action_execute', {
                        actionId: 'settings.set', input: { anchor: 'voiceConversations.minSpeechMs', value: 1100 },
                    })).resolves.toMatchObject({ status: 'declined' });
                    listener?.({ kind: 'message-delta', turnId: input.delivery.turnId, channel: 'assistant', text: 'Went on without them' });
                    listener?.({ kind: 'turn-complete', turnId: input.delivery.turnId });
                    return { status: 'admitted' };
                },
                async dispose() {},
            };
        },
    };
    const host = createNativeAgentExecutionRunHostRuntime({
        runtime: { sessions: { open: createFixtureConversationOpener(factory.openRun) } },
        openRun: factory.openRun, lease,
        options: { cwd: '/repo', runId, scope: 'detached', backendId: lease.agentId, permissionMode,
            start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable', ioMode: 'streaming' } },
        supportsResume: false,
        createExecutionRunContext: createNativeAgentExecutionRunContextLeaseFactory({ lease, runId,
            controllerOccurrenceId: 'authority-controller', callId: 'authority-call', sidechainId: 'authority-sidechain',
            runtimeRegistry: null, directory: '/repo', machineId: 'authority-machine', accountSettings: null,
            permissionMode, start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable', ioMode: 'streaming' },
            createInvocationServices: async ({ readActiveTurnAdmissionWitness }) => {
                readWitness = readActiveTurnAdmissionWitness;
                return createUnavailablePluginServices();
            },
        }),
    });
    try {
        await host.provisionRuntime();
        for (const localId of ['first', 'second']) {
            expectedAttribution = materializeActionRequestAttributionV1({ requestRef: localId,
                requester: localId === 'first' ? { serverId: 'home', accountId: 'bob' } : null,
                persona: { serverId: 'home', sessionId: 'bot-session' }, origin: null });
            suppliedAttribution = structuredClone(expectedAttribution);
            await host.deliverInput(runId, { text: localId }, { localId, causalPermissionAuthority: admitted.causalPermissionAuthority,
                effectiveCallerPermissionMode: admitted.effectiveCallerPermissionMode, actionRequestAttributionV1: suppliedAttribution });
            await host.waitForTurnCompletion?.();
            await expect(approve('Read')).resolves.toMatchObject({ status: 'declined' });
        }
    } finally { await host.dispose(); }
});

it.each([
    { custody: 'accepted', diagnosticCode: 'provider_capacity' },
    { custody: 'custody-unknown', diagnosticCode: 'acp_input_custody_unknown' },
    { custody: 'rejected', diagnosticCode: 'acp_input_rejected_before_effect' },
    { custody: 'custody-unknown', diagnosticCode: 'codex_send_outcome_unknown' },
    { custody: 'rejected', diagnosticCode: 'provider_capacity' },
] as const)('recovers a detached native input only after accepted failure ($custody, $diagnosticCode)', async ({ custody, diagnosticCode }) => {
    const providerSessionId = ' detached-native-original ';
    const requests: AgentExecutionRunOpenRequest[] = [];
    const sends: AgentSessionSendRequest[] = [];
    const admissions: (AgentInvocationTurnAdmissionWitness | null)[] = [];
    // Only the provider transport is simulated.
    const openRun = async (request: AgentExecutionRunOpenRequest): Promise<AgentExecutionRunConversationRuntimeV1> => {
        requests.push(request);
                let listener: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
                return {
                    watch(next) { listener = next; next({ kind: 'provider-session-id', providerSessionId }); return { dispose() { listener = undefined; } }; },
                    async send(input) {
                        sends.push(input);
                        admissions.push(host.readActiveTurnAdmissionWitness?.() ?? null);
                        if (sends.length === 1 && custody !== 'accepted') {
                            if (custody === 'custody-unknown') listener?.({ kind: 'input-custody-unknown', inputIds: input.inputIds,
                                issue: { code: diagnosticCode, severity: 'error', details: { requestErrorCode: 429 } } });
                            else listener?.({ kind: 'input-rejected', inputIds: input.inputIds, retryable: true,
                                diagnostic: { code: diagnosticCode, severity: 'error', details: { requestErrorCode: 429 } } });
                            return { status: 'admitted' as const };
                        }
                        listener?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
                        listener?.({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
                        if (sends.length === 1) {
                            listener?.({ kind: 'message-delta', turnId: input.delivery.turnId, channel: 'assistant', text: 'Partial detached work. ' });
                            listener?.({ kind: 'turn-failed', turnId: input.delivery.turnId,
                                diagnostic: { code: 'provider_capacity', severity: 'error' } });
                            // Native process exit can repeat terminal noise after
                            // the correlated turn failure starts host recovery.
                            listener?.({ kind: 'runtime-ended', cause: 'processExited', retryable: true,
                                diagnostic: { code: 'native_process_exited', severity: 'error' } });
                        } else {
                            listener?.({ kind: 'message-delta', turnId: input.delivery.turnId, channel: 'assistant', text: 'Detached continuation.' });
                            listener?.({ kind: 'turn-complete', turnId: input.delivery.turnId });
                        }
                        return { status: 'admitted' as const };
                    },
                    async dispose() {},
                };
    };
    const factory = { openRun };
    const runtime: AgentRuntime = { sessions: { open: createFixtureConversationOpener(openRun) } };
    const recovery = vi.fn<NonNullable<CreateCliExecutionRunBackendParams['prepareRuntimeFailureRecovery']>>(async () => ({
        status: 'continue', input: 'Continue where you left off', async prepareResume() { return undefined; },
    }));
    const host = createNativeAgentExecutionRunHostRuntime({ runtime, openRun: factory.openRun,
        lease: { pluginId: 'happier.builtin.agent.opencode', pluginVersion: '1.0.0', agentId: 'opencode', localAgentId: 'opencode', occurrenceId: 'detached-fixture', isCurrent: () => true },
        options: { cwd: '/repo', runId: 'detached-recovery', scope: 'detached', backendId: 'opencode', permissionMode: 'read_only',
            start: { intent: 'review', runClass: 'bounded', retentionPolicy: 'resumable' }, prepareRuntimeFailureRecovery: recovery },
        supportsResume: true,
    });
    const messages: AgentMessage[] = [];
    host.subscribeMessages(message => messages.push(message));
    try {
        await host.provisionRuntime({ initialPrompt: 'Perform effect once' });
        if (custody !== 'accepted') {
            await expect(host.waitForTurnCompletion?.()).rejects.toThrow(diagnosticCode);
            expect(admissions).toEqual([expect.objectContaining({ inputId: sends[0]!.inputIds[0] })]);
            expect(host.readActiveTurnAdmissionWitness?.()).toBeNull();
            expect(recovery).not.toHaveBeenCalled();
            expect(requests).toHaveLength(1);
            expect(sends).toHaveLength(1);
            return;
        }
        await host.waitForTurnCompletion?.();
        expect(recovery).toHaveBeenCalledOnce();
        expect(requests).toMatchObject([{ kind: 'create' }, { kind: 'resume', checkpointId: providerSessionId }]);
        expect(sends.map(send => send.input.text)).toEqual(['Perform effect once', 'Continue where you left off']);
        expect(sends[1]?.inputIds).not.toEqual(sends[0]?.inputIds);
        expect(admissions).toEqual(sends.map(send => expect.objectContaining({ inputId: send.inputIds[0] })));
        expect(host.readActiveTurnAdmissionWitness?.()).toBeNull();
        expect(admissions.map(admission => admission?.turnId)).toEqual(sends.map(send => send.delivery.turnId));
        expect(sends[1]!.delivery.turnId).not.toBe(sends[0]!.delivery.turnId);
        expect(messages.some(message => message.type === 'status' && message.status === 'error')).toBe(false);
        expect(JSON.stringify(messages)).toContain('Partial detached work. ');
        expect(JSON.stringify(messages)).toContain('Detached continuation.');
    } finally { await host.dispose(); }
});

it.each(['retained', 'finite', 'held-job-wake'] as const)('preserves detached %s conversation lifetime and checkpoint', async kind => {
    const sends: AgentSessionSendRequest[] = [];
    const opens: AgentExecutionRunOpenRequest[] = [];
    let listener: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
    let readWitness: Parameters<NonNullable<NativeAgentSessionContextLeaseFactory['bindInvocationServices']>>[0]['readActiveTurnAdmissionWitness'];
    const dispose = vi.fn(async () => {});
    const conversation: AgentExecutionRunConversationRuntimeV1 = {
        watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
        async send(input, options) {
            sends.push(input);
            expect(options).not.toHaveProperty('effectiveCallerPermissionMode');
            expect(options).toMatchObject({ permissionIntent: 'read-only' });
            expect(readWitness?.()).toMatchObject({
                inputId: input.inputIds[0], turnId: input.delivery.turnId,
                causalPermissionAuthority: input.causalPermissionAuthority,
                callerPermissionMode: 'read-only',
            });
            // A delayed duplicate from the previous turn must not settle this one.
            if (kind === 'retained' && sends.length > 1) listener?.({ kind: 'turn-complete', turnId: sends[0]!.delivery.turnId });
            listener?.({ kind: 'provider-session-id', providerSessionId: 'native-held-job-thread' });
            listener?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
            listener?.({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
            listener?.({ kind: 'message-delta', turnId: input.delivery.turnId, channel: 'assistant', text: `reply-${sends.length}` });
            listener?.({ kind: 'turn-complete', turnId: input.delivery.turnId });
            return { status: 'admitted' };
        },
        dispose,
    };
    const factory = {
        async openRun(request: AgentExecutionRunOpenRequest, context: AgentExecutionRunRuntimeContextV1) {
            expect(context.scope).toEqual({ kind: 'execution_run', executionRunId: 'detached-lifetime' });
            expect('session' in context).toBe(false);
            opens.push(request); return conversation;
        },
    };
    const host = createNativeAgentExecutionRunHostRuntime({
        async bindInvocationServices(input) { readWitness = input.readActiveTurnAdmissionWitness; return input.services; },
        runtime: { sessions: { open: createFixtureConversationOpener(factory.openRun) } },
        openRun: factory.openRun,
        lease: { pluginId: 'acme.detached', pluginVersion: '1.0.0', agentId: 'acme.detached/default', localAgentId: 'default', occurrenceId: 'retained-fixture', isCurrent: () => true },
        options: { cwd: '/repo', runId: 'detached-lifetime', scope: 'detached', backendId: 'acme.detached/default', permissionMode: 'read_only',
            causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' },
            start: { intent: 'delegate', runClass: kind === 'retained' ? 'long_lived' : 'bounded', retentionPolicy: 'resumable',
                ...(kind === 'held-job-wake' ? { prepareHeldChildJobEnvironment: async () => ({}) } : {}) } },
        supportsResume: kind === 'held-job-wake',
    });
    const messages: AgentMessage[] = [];
    host.subscribeMessages(message => messages.push(message));
    try {
        await host.provisionRuntime({ initialPrompt: 'first' });
        await host.waitForTurnCompletion?.();
        if (kind === 'finite') {
            expect(sends.map(send => send.input.text)).toEqual(['first']);
            expect(readWitness?.()).toBeNull();
            expect(dispose).not.toHaveBeenCalled();
        } else if (kind === 'held-job-wake') {
            const wake = { localId: 'job-terminal', managedChildJobWake: true } as const;
            await expect(host.deliverInput('detached-lifetime', {
                text: 'Child succeeded. Log: journalctl --user-unit=job.service',
            }, wake)).resolves.toMatchObject({ status: 'admitted' });
            await host.waitForTurnCompletion?.();
            expect(opens).toMatchObject([{ kind: 'create' }]);
            expect(sends.map(send => send.input.text)).toEqual(['first', 'Child succeeded. Log: journalctl --user-unit=job.service']);
            expect(sends[1]?.inputIds).toEqual(['job-terminal']);
            expect(messages.filter(message => message.type === 'model-output').map(message => message.textDelta)).toEqual(['reply-1', 'reply-2']);
        } else {
            for (const text of ['second', 'third']) {
                await host.deliverInput('detached-lifetime', { text }, { localId: text,
                    effectiveCallerPermissionMode: 'read-only',
                    causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: text === 'second' ? 'read-only' : 'yolo' } });
                await host.waitForTurnCompletion?.();
            }
            expect(sends.map(send => send.input.text)).toEqual(['first', 'second', 'third']);
            expect(new Set(sends.map(send => send.delivery.turnId)).size).toBe(3);
            expect(dispose).not.toHaveBeenCalled();
            expect(readWitness?.()).toBeNull();
            expect(messages.filter(message => message.type === 'model-output').map(message => message.textDelta)).toEqual(['reply-1', 'reply-2', 'reply-3']);
        }
        expect(opens).toHaveLength(1);
    } finally { await host.dispose(); }
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
});

it.each(['unsupported', 'supported', 'pending-custody'] as const)('preserves an idle retained native failure without replaying a completed input (resume=%s)', async resume => {
    let listener: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
    const send = vi.fn<AgentExecutionRunConversationRuntimeV1['send']>(async input => {
        listener?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
        listener?.({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
        listener?.({ kind: 'turn-complete', turnId: input.delivery.turnId });
        return { status: 'admitted' };
    });
    const dispose = vi.fn(async () => {});
    const openRun = vi.fn(async (): Promise<AgentExecutionRunConversationRuntimeV1> => ({
        watch(next) { listener = next; next({ kind: 'provider-session-id', providerSessionId: 'idle-native-original' });
            return { dispose() { listener = undefined; } }; }, send, dispose,
    }));
    const recovery = vi.fn<NonNullable<CreateCliExecutionRunBackendParams['prepareRuntimeFailureRecovery']>>(async () => ({
        status: 'continue', input: 'must not replay completed work', async prepareResume() { return undefined; },
    }));
    const factory = { openRun };
    const lease = { pluginId: 'acme.detached', pluginVersion: '1.0.0', agentId: 'acme.detached/default',
        localAgentId: 'default', occurrenceId: 'idle-fixture', isCurrent: () => true };
    let acknowledgeCustody!: () => void;
    // Durable host persistence is an external boundary; hold its acknowledgement.
    const custody = new Promise<void>(resolve => { acknowledgeCustody = resolve; });
    const contextFactory = Object.assign(createNativeAgentExecutionRunContextLeaseFactory({ lease, runId: 'detached-idle',
        controllerOccurrenceId: 'idle-controller', callId: 'idle-call', sidechainId: 'idle-sidechain',
        runtimeRegistry: null, directory: '/repo', machineId: 'idle-machine', accountSettings: null,
        permissionMode: 'read_only', start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable' },
    }), { onTurnTerminal: () => custody });
    const host = createNativeAgentExecutionRunHostRuntime({
        runtime: { sessions: { open: createFixtureConversationOpener(factory.openRun) } },
        openRun: factory.openRun,
        lease,
        ...(resume === 'pending-custody' ? { createExecutionRunContext: contextFactory } : {}),
        options: { cwd: '/repo', runId: 'detached-idle', scope: 'detached', backendId: 'acme.detached/default', permissionMode: 'read_only',
            start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable' }, prepareRuntimeFailureRecovery: recovery },
        supportsResume: resume !== 'unsupported',
    });
    try {
        await host.provisionRuntime({ initialPrompt: 'first' });
        const completedTurn = host.waitForTurnCompletion?.();
        void completedTurn?.catch(() => undefined);
        if (resume !== 'pending-custody') await completedTurn;
        listener?.({ kind: 'runtime-ended', cause: 'processExited', retryable: true,
            diagnostic: { code: 'native_process_exited', severity: 'error' } });
        expect(recovery).not.toHaveBeenCalled();
        acknowledgeCustody();
        await expect(completedTurn).resolves.toBeUndefined();
        await vi.waitFor(async () => {
            await expect(host.waitForTurnCompletion?.()).rejects.toThrow('native_process_exited');
        });
        await expect(host.deliverInput('detached-idle', { text: 'must not run' }, { localId: 'second' })).rejects.toThrow('already terminated');
        expect(openRun).toHaveBeenCalledOnce();
        expect(send).toHaveBeenCalledOnce();
    } finally { await host.dispose(); }
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
});

it('goes on after a usage limit when the Agent process ends while the failed turn is still being stored', async () => {
    let listener: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
    const sent: string[] = [];
    const openRun = vi.fn(async (): Promise<AgentExecutionRunConversationRuntimeV1> => ({
        watch(next) { listener = next; next({ kind: 'provider-session-id', providerSessionId: 'limited-native' });
            return { dispose() { if (listener === next) listener = undefined; } }; },
        async send(input) {
            sent.push(input.input.text);
            const turnId = input.delivery.turnId;
            listener?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
            listener?.({ kind: 'turn-start', turnId, startedBy: 'host' });
            listener?.(sent.length === 1
                ? { kind: 'turn-failed', turnId, diagnostic: { code: 'provider_usage_exhausted', severity: 'error' } }
                : { kind: 'turn-complete', turnId });
            return { status: 'admitted' };
        },
        async dispose() {},
    }));
    const recovery = vi.fn<NonNullable<CreateCliExecutionRunBackendParams['prepareRuntimeFailureRecovery']>>(async () => ({
        status: 'continue', input: 'go on', async prepareResume() { return undefined; },
    }));
    const lease = { pluginId: 'acme.detached', pluginVersion: '1.0.0', agentId: 'acme.detached/default',
        localAgentId: 'default', occurrenceId: 'limit-exit', isCurrent: () => true };
    const start = { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable' } as const;
    let stored!: () => void;
    // Durable host persistence is an external boundary; hold its acknowledgement.
    const custody = new Promise<void>(resolve => { stored = resolve; });
    const host = createNativeAgentExecutionRunHostRuntime({
        runtime: { sessions: { open: createFixtureConversationOpener(openRun) } }, openRun, lease, supportsResume: true,
        createExecutionRunContext: Object.assign(createNativeAgentExecutionRunContextLeaseFactory({ lease, runId: 'detached-limit',
            controllerOccurrenceId: 'limit-controller', callId: 'limit-call', sidechainId: 'limit-sidechain', runtimeRegistry: null,
            directory: '/repo', machineId: 'limit-machine', accountSettings: null, permissionMode: 'read_only', start,
        }), { onTurnTerminal: () => custody }),
        options: { cwd: '/repo', runId: 'detached-limit', scope: 'detached', backendId: 'acme.detached/default', permissionMode: 'read_only',
            start, prepareRuntimeFailureRecovery: recovery },
    });
    try {
        await host.provisionRuntime({ initialPrompt: 'first' });
        const turn = host.waitForTurnCompletion?.();
        void turn?.catch(() => undefined);
        listener?.({ kind: 'runtime-ended', cause: 'processExited', retryable: true,
            diagnostic: { code: 'native_process_exited', severity: 'error' } });
        stored();
        await expect(turn).resolves.toBeUndefined();
        expect(recovery).toHaveBeenCalledOnce();
        expect(sent).toEqual(['first', 'go on']);
    } finally { await host.dispose(); }
});

it('runs a read-only MCP tool of a detached Run for the owner’s turn and asks for a guest’s', async () => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const lifetime = new AbortController();
    onTestFinished(() => { lifetime.abort(); vi.unstubAllEnvs(); });
    const lease = { pluginId: 'acme.detached', pluginVersion: '1.0.0', agentId: 'acme.detached/default', localAgentId: 'default',
        occurrenceId: 'detached-read-tool', isCurrent: () => !lifetime.signal.aborted };
    const requesterIdentity = { kind: 'isolated' as const, separationRequired: false,
        requester: { serverId: 'home', accountId: 'owner', machineId: 'machine-1', installationId: 'installation' } };
    const unavailable = createUnavailablePluginServices();
    const exec = createStablePluginExecService({ signal: lifetime.signal, isOccurrenceCurrent: lease.isCurrent,
        agentIsolation: { requesterIdentity, read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
        async resolveExecutable() { throw new Error('No provider process is launched by this host boundary fixture'); },
        async resolvePath() { throw new Error('No filesystem Action is used'); },
    });
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`, encryption: null };
    const records = codeModeStdioServer('records', [{ name: 'read', annotations: { readOnlyHint: true } }, 'unmarked']);
    const snapshot: ActiveAccountSettingsSnapshot = { source: 'network', settings: accountSettingsParse({}), rawSettings: {},
        settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token),
        savedSecretCatalogState: 'ready', savedSecretResources: [],
        mcpServerCatalog: { status: 'ready', authority: 'active', revision: 1, diagnostics: [], catalog: { v: 1, servers: [records],
            bindings: [{ id: 'binding', serverId: records.id, enabled: true, target: { t: 'allMachines' }, createdAt: 1, updatedAt: 1 }] } } };
    const operation = createInvocationSavedSecretOperationContextV1({ credentials, snapshot, serverHttpBaseUrl: resolveServerHttpBaseUrl(),
        isCurrent: async () => true });
    const resolveAccountSettingsSnapshot: AccountSettingsSnapshotResolver = Object.assign(async () => operation.readSnapshot(), {
        readOperationContext: () => operation,
        readAgentExecutionContext: async () => ({ requesterIdentity, isolationEnabled: false }),
    });
    const factory = createNativeAgentExecutionRunContextLeaseFactory({ lease, runId: 'detached-read-tool', controllerOccurrenceId: 'controller',
        callId: 'call', sidechainId: 'sidechain', runtimeRegistry: null, directory: detachedMcpProjectCwd, machineId: 'machine-1',
        accountSettings: null, resolveAccountSettingsSnapshot, permissionMode: 'default', start: { intent: 'delegate' },
        agent: { catalogEntry: { toolDelivery: 'native_mcp' } } as never,
        createInvocationServices: async () => ({ ...unavailable, exec }),
    });
    let sender = 'owner';
    const bound = await factory({ services: unavailable, signal: lifetime.signal, readActiveTurnAdmissionWitness: () => ({
        turnId: `turn-${sender}`, inputId: `input-${sender}`, userMessageSeq: null, userMessageSeqs: [], callerPermissionMode: 'default',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
        actionRequestAttributionV1: materializeActionRequestAttributionV1({ requestRef: `input-${sender}`, origin: null,
            requester: { serverId: 'home', accountId: sender }, persona: { serverId: 'home', sessionId: 'session' } }),
    }) });
    onTestFinished(() => bound.dispose());
    const config = bound.mcpServers!.records;
    const client = new Client({ name: 'detached-native-agent', version: '1' });
    onTestFinished(() => client.close());
    await client.connect(new StdioClientTransport({ command: config.command, args: [...(config.args ?? [])], env: config.env }));
    await expect(client.callTool({ name: 'read', arguments: { key: 'mine' } })).resolves.toMatchObject({ structuredContent: { received: { key: 'mine' } } });
    // This background Run has nobody to answer, so a question ends as a refusal.
    await expect(client.callTool({ name: 'unmarked', arguments: {} })).resolves.toMatchObject({ isError: true });
    sender = 'guest';
    await expect(client.callTool({ name: 'read', arguments: { key: 'theirs' } })).resolves.toMatchObject({ isError: true });
});

it.each([
    { operation: 'the custodian’s admission', accountId: 'owner', machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner' }, custodian: true },
    { operation: 'a guest’s admission', accountId: 'guest', machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'owner' }, custodian: false },
    { operation: 'no admission', accountId: 'guest', machineAdmission: undefined, custodian: false },
])('fills a detached Run’s MCP definition from the Machine environment only for the custodian ($operation)', async ({ accountId, machineAdmission, custodian }) => {
    vi.stubEnv('HAPPIER_TEST_MACHINE_ONLY', 'synthetic-machine-value');
    const lifetime = new AbortController();
    onTestFinished(() => { lifetime.abort(); vi.unstubAllEnvs(); });
    const pluginId = 'acme.detached';
    const lease = { pluginId, pluginVersion: '1.0.0', agentId: `${pluginId}/default`, localAgentId: 'default',
        occurrenceId: 'detached-mcp', isCurrent: () => !lifetime.signal.aborted };
    const requesterIdentity = { kind: 'isolated' as const, separationRequired: accountId !== 'owner',
        requester: { serverId: 'home', accountId, machineId: 'machine-1', installationId: 'installation' } };
    const unavailable = createUnavailablePluginServices();
    const exec = createStablePluginExecService({ signal: lifetime.signal, isOccurrenceCurrent: lease.isCurrent,
        agentIsolation: { requesterIdentity, read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
        async resolveExecutable() { throw new Error('No provider process is launched by this host boundary fixture'); },
        async resolvePath() { throw new Error('No filesystem Action is used'); },
    });
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
    const snapshot: ActiveAccountSettingsSnapshot = { source: 'network', settings: accountSettingsParse({}), rawSettings: {},
        settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token),
        savedSecretCatalogState: 'ready', savedSecretResources: [],
        mcpServerCatalog: { status: 'ready', authority: 'active', revision: 1, diagnostics: [], catalog: McpServerCatalogV1Schema.parse({ v: 1,
            servers: [{ id: 'child_ref', name: 'child_ref', transport: 'stdio', stdio: { command: process.execPath, args: ['--version'] },
                env: { COPIED: { t: 'literal', v: '${HAPPIER_TEST_MACHINE_ONLY}' } }, createdAt: 1, updatedAt: 1 }],
            bindings: [{ id: 'binding', serverId: 'child_ref', enabled: true, target: { t: 'allMachines' }, createdAt: 1, updatedAt: 1 }] }) } };
    const operation = createInvocationSavedSecretOperationContextV1({ credentials, snapshot, serverHttpBaseUrl: resolveServerHttpBaseUrl(),
        isCurrent: async () => true, ...(machineAdmission ? { machineAdmission } : {}) });
    const resolveAccountSettingsSnapshot: AccountSettingsSnapshotResolver = Object.assign(async () => operation.readSnapshot(), {
        readOperationContext: () => operation,
        readAgentExecutionContext: async () => ({ requesterIdentity, isolationEnabled: false }),
    });
    const factory = createNativeAgentExecutionRunContextLeaseFactory({ lease, runId: 'detached-mcp', controllerOccurrenceId: 'controller',
        callId: 'call', sidechainId: 'sidechain', runtimeRegistry: null, directory: process.cwd(), machineId: 'machine-1',
        accountSettings: null, resolveAccountSettingsSnapshot, permissionMode: 'read_only', workspaceWrites: 'deny', start: { intent: 'delegate' },
        capabilitySelection: { mcp: { v: 1, managedServersEnabled: true, forceIncludeServerIds: [], forceExcludeServerIds: [] } },
        // Only the Agent's declared MCP delivery matters here.
        agent: { catalogEntry: { toolDelivery: 'native_mcp' } } as never,
        createInvocationServices: async () => ({ ...unavailable, exec }),
    });
    const opened = await Promise.resolve(factory({ services: unavailable, signal: lifetime.signal }))
        .then(bound => ({ bound }), (error: unknown) => ({ error }));
    if ('bound' in opened) onTestFinished(() => opened.bound.dispose());
    if (custodian) expect(opened).toMatchObject({ bound: { mcpServers: { child_ref: expect.any(Object) } } });
    else {
        expect(opened).toMatchObject({ error: { executionRunErrorCode: 'mcp_server_value_unavailable', message: expect.stringContaining('env:COPIED') } });
        expect(String('error' in opened && opened.error)).not.toContain('synthetic-machine-value');
    }
});
