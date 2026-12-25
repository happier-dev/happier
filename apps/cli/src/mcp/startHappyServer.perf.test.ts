import { describe, expect, it, vi } from 'vitest';
import { accountSettingsParse, ActionsSettingsV1Schema } from '@happier-dev/protocol';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { ProjectedPluginToolCatalogEntry } from '@/plugins/runtime/toolCatalog';
import * as featureBuildPolicy from '@/features/featureBuildPolicy';
import * as featureLocalPolicy from '@/features/featureLocalPolicy';
import * as registerBuiltInTools from '@/mcp/server/registerHappierMcpBuiltInTools';
import * as registerResourcesModule from '@/mcp/resources/registerHappierMcpResources';
import * as sessionToolActionsModule from '@/mcp/runtime/sessionToolActions';
import * as actionHarnessModule from '@/session/actions/createCliActionExecutorHarness';

const daemonCatalogBoundary = vi.hoisted(() => ({ read: vi.fn() }));

vi.mock('@/daemon/controlClient', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/daemon/controlClient')>(),
    readDaemonPluginCatalog: daemonCatalogBoundary.read,
    requestDaemonPluginActionExecution: async () => ({ matched: false }),
}));

import { createSessionMcpToolInventory } from '@/mcp/server/sessionMcpToolInventory';
import { createHappierMcpServer } from '@/mcp/createHappierMcpServer';
import { startHappyServer } from '@/mcp/startHappyServer';
import { registerHappierSessionAgentToolRpc } from '@/mcp/sessionAgentToolRpc';
import { connectSessionMcpClient } from '@/mcp/runtime/sessionMcpLocalClient';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';

function makePluginTool(localId: string): ProjectedPluginToolCatalogEntry {
    return {
        toolId: `acme.plugin/${localId}`,
        actionId: formatQualifiedPluginActionId({ pluginId: 'acme.plugin', localId }),
        name: `acme_${localId}`,
        title: `Acme ${localId}`,
        description: `Tool ${localId}`,
        safety: 'safe',
        surfaces: ['agent'],
        inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
        expectedContributorOccurrenceId: 'occ-1',
    };
}

describe('Live Session MCP hot path cost contracts (CM-B5)', () => {
    it('hoists static env policies and skips deep walks in steady-state createSessionMcpToolInventory reads while rebuilding on real changes', () => {
        const session = createMutableApiSessionClientFixture({ sessionId: 'mcp-inv-perf', metadata: createTestMetadata() });
        const rawActionsSettings = ActionsSettingsV1Schema.parse({ v: 1, actions: {} });
        let actionsSettingsReads = 0;
        const trackedActionsSettings = { ...rawActionsSettings };
        Object.defineProperty(trackedActionsSettings, 'actions', {
            enumerable: true,
            get() {
                actionsSettingsReads += 1;
                return rawActionsSettings.actions;
            },
        });
        let currentActionsSettings = trackedActionsSettings;

        const baseTool = makePluginTool('alpha');
        let catalogDeepReads = 0;
        const trackedTool = { ...baseTool };
        Object.defineProperty(trackedTool, 'description', {
            enumerable: true,
            get() {
                catalogDeepReads += 1;
                return baseTool.description;
            },
        });
        const trackedCatalog: readonly ProjectedPluginToolCatalogEntry[] = [trackedTool];

        const buildPolicySpy = vi.spyOn(featureBuildPolicy, 'readCliFeatureBuildPolicyInputs');
        const localPolicySpy = vi.spyOn(featureLocalPolicy, 'readCliLocalFeaturePolicySnapshot');
        const prepareInventorySpy = vi.spyOn(registerBuiltInTools, 'prepareHappierMcpToolInventory');

        try {
            const readInventory = createSessionMcpToolInventory({
                client: session,
                actionSettingsProvider: { getActionsSettings: () => currentActionsSettings },
                hasAuthenticatedRuntime: false,
            });

            const first = readInventory(trackedCatalog);
            expect(first.tools.some((tool) => tool.name === 'change_title')).toBe(true);
            expect(buildPolicySpy).toHaveBeenCalledTimes(1);
            expect(localPolicySpy).toHaveBeenCalledTimes(1);
            expect(prepareInventorySpy).toHaveBeenCalledTimes(1);

            // Reset deep-walk counters after the initial cold build.
            actionsSettingsReads = 0;
            catalogDeepReads = 0;

            for (let i = 0; i < 5; i += 1) {
                const repeated = readInventory(trackedCatalog);
                expect(repeated).toBe(first);
            }

            // Static env policies computed once at construction; steady-state calls do 0 deep walks.
            expect(buildPolicySpy).toHaveBeenCalledTimes(1);
            expect(localPolicySpy).toHaveBeenCalledTimes(1);
            expect(prepareInventorySpy).toHaveBeenCalledTimes(1);
            expect(actionsSettingsReads).toBe(0);
            expect(catalogDeepReads).toBe(0);

            // Real-change control: disabling an action in settings invalidates and rebuilds inventory.
            currentActionsSettings = ActionsSettingsV1Schema.parse({
                v: 1,
                actions: { 'session.title.set': { enabled: false } },
            });
            const updated = readInventory(trackedCatalog);
            expect(updated).not.toBe(first);
            expect(updated.tools.some((tool) => tool.name === 'change_title')).toBe(false);
            expect(prepareInventorySpy).toHaveBeenCalledTimes(2);

            readInventory.dispose();
        } finally {
            buildPolicySpy.mockRestore();
            localPolicySpy.mockRestore();
            prepareInventorySpy.mockRestore();
        }
    });

    it('memoizes bindSessionToolActions once per createHappierMcpServer instance across repeated Code Mode tool calls', async () => {
        const session = Object.assign(createMutableApiSessionClientFixture({ sessionId: 'mcp-tools-actions-memo', metadata: createTestMetadata() }), {
            getWorkDepth: () => 0,
            getActiveTurnPermissionWitness: () => ({
                turnId: 'memo-turn',
                workDepth: 0,
                causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'yolo' as const },
            }),
        });
        const bindSpy = vi.spyOn(sessionToolActionsModule, 'bindSessionToolActions');

        try {
            const server = createHappierMcpServer(session, {
                sessionCredentials: { token: 'perf-memo-fixture', encryption: null },
                accountSettings: accountSettingsParse({}),
                sessionToolsBridge: {
                    codeMode: { bootstrap: true, scriptRunner: true },
                    list: async () => ({
                        tools: [{ source: 'custom', name: 'ping', description: 'Ping', inputSchema: { type: 'object' } }],
                        warnings: [],
                    }),
                    describe: async (_source, name) => (
                        name === 'ping'
                            ? { source: 'custom', name: 'ping', description: 'Ping', inputSchema: { type: 'object' } }
                            : undefined
                    ),
                    call: async () => ({ ok: true, result: { content: [{ type: 'text', text: 'pong' }] } }),
                },
            });

            try {
                const search1 = await server.executeTool({ toolName: 'tools_search', args: { query: 'ping' } });
                expect(search1, JSON.stringify(search1)).toMatchObject({ ok: true });
                const describe1 = await server.executeTool({ toolName: 'tools_describe', args: { source: 'custom', tool: 'ping' } });
                expect(describe1, JSON.stringify(describe1)).toMatchObject({ ok: true });
                const call1 = await server.executeTool({ toolName: 'tools_call', args: { source: 'custom', tool: 'ping', args: {} } });
                expect(call1, JSON.stringify(call1)).toMatchObject({ ok: true });

                expect(bindSpy).toHaveBeenCalledTimes(1);
            } finally {
                await Promise.resolve(server.mcp.close());
            }
        } finally {
            bindSpy.mockRestore();
            await session.close();
        }
    });

    it('reuses a lightweight action executor in registerHappierSessionAgentToolRpc without rebuilding McpServer per RPC while honoring per-request abort signals and catalog changes', async () => {
        daemonCatalogBoundary.read.mockReset();
        let currentTools: ProjectedPluginToolCatalogEntry[] = [];
        let revision = 1;
        let onCatalogChange: ((projection: { runtimeId: string; contributionRegistryProjectionRevision: number }) => void) | undefined;
        daemonCatalogBoundary.read.mockImplementation(async () => ({
            kind: 'available',
            plugins: [],
            tools: currentTools,
            projection: { runtimeId: 'rt-1', contributionRegistryProjectionRevision: revision },
        }));

        const session = Object.assign(createMutableApiSessionClientFixture({ sessionId: 'mcp-rpc-perf', metadata: createTestMetadata() }), {
            getWorkDepth: () => 0,
            getActiveTurnPermissionWitness: () => ({
                turnId: 'rpc-perf-turn',
                workDepth: 0,
                causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'yolo' as const },
            }),
        });
        session.getEphemeralStreamConnectionEpoch = () => 1;
        session.isDaemonPluginCatalogSignalReady = () => true;
        Object.assign(session, { subscribeDaemonPluginCatalogChanges: ((listener) => {
            onCatalogChange = listener;
            return () => { onCatalogChange = undefined; };
        }) satisfies typeof session.subscribeDaemonPluginCatalogChanges });

        const registerBuiltInSpy = vi.spyOn(registerBuiltInTools, 'registerHappierMcpBuiltInTools');
        const prepareInventorySpy = vi.spyOn(registerBuiltInTools, 'prepareHappierMcpToolInventory');
        const createHarnessSpy = vi.spyOn(actionHarnessModule, 'createCliActionExecutorHarness');

        let settings = accountSettingsParse({});
        try {
            registerHappierSessionAgentToolRpc(session, {
                sessionCredentials: { token: 'perf-rpc-fixture', encryption: null },
                getAccountSettings: () => settings,
            });

            for (let i = 0; i < 5; i += 1) {
                const res = await session.rpcHandlerManager.invokeLocal(
                    SESSION_RPC_METHODS.SESSION_AGENT_TOOL_CALL_V1,
                    { toolName: 'action_spec_get', args: { id: 'browser.view.open' } },
                );
                expect(res, JSON.stringify(res)).toMatchObject({ ok: true });
            }

            // No McpServer tool registration on RPC calls; <=1 inventory build (0 if shared cache hit) + 1 harness across 5 calls.
            expect(registerBuiltInSpy).toHaveBeenCalledTimes(0);
            const preparesAfterWarm = prepareInventorySpy.mock.calls.length;
            expect(preparesAfterWarm).toBeLessThanOrEqual(1);
            expect(createHarnessSpy).toHaveBeenCalledTimes(1);

            // Per-request abort signal must cancel only the aborted request, not the shared executor.
            const abortedController = new AbortController();
            abortedController.abort(new Error('turn-cancelled'));
            await expect(session.rpcHandlerManager.invokeLocal(
                SESSION_RPC_METHODS.SESSION_AGENT_TOOL_CALL_V1,
                { toolName: 'action_spec_get', args: { id: 'browser.view.open' } },
                { signal: abortedController.signal },
            )).rejects.toThrow('turn-cancelled');

            // Subsequent non-aborted request still succeeds on the cached executor.
            const afterAbort = await session.rpcHandlerManager.invokeLocal(
                SESSION_RPC_METHODS.SESSION_AGENT_TOOL_CALL_V1,
                { toolName: 'action_spec_get', args: { id: 'browser.view.open' } },
            );
            expect(afterAbort).toMatchObject({ ok: true });
            expect(prepareInventorySpy).toHaveBeenCalledTimes(preparesAfterWarm);
            expect(createHarnessSpy).toHaveBeenCalledTimes(1);

            // Real-change control: changing actionsSettings invalidates the cached executor cleanly.
            settings = {
                ...settings,
                actionsSettingsV1: ActionsSettingsV1Schema.parse({
                    v: 1,
                    actions: { 'session.title.set': { enabled: false } },
                }),
            };
            currentTools = [makePluginTool('gamma')];
            revision = 2;
            onCatalogChange?.({ runtimeId: 'rt-1', contributionRegistryProjectionRevision: 2 });

            const afterChange = await session.rpcHandlerManager.invokeLocal(
                SESSION_RPC_METHODS.SESSION_AGENT_TOOL_CALL_V1,
                { toolName: 'action_spec_get', args: { id: 'browser.view.open' } },
            );
            expect(afterChange).toMatchObject({ ok: true });
            expect(createHarnessSpy).toHaveBeenCalledTimes(2);
            expect(registerBuiltInSpy).toHaveBeenCalledTimes(0);
        } finally {
            registerBuiltInSpy.mockRestore();
            prepareInventorySpy.mockRestore();
            createHarnessSpy.mockRestore();
            await session.close();
        }
    });

    it('caches ListTools response per toolInventory identity across stateless HTTP POST requests and invalidates on real catalog changes', async () => {
        daemonCatalogBoundary.read.mockReset();
        let currentTools: ProjectedPluginToolCatalogEntry[] = [];
        let revision = 1;
        let onCatalogChange: ((projection: { runtimeId: string; contributionRegistryProjectionRevision: number }) => void) | undefined;
        daemonCatalogBoundary.read.mockImplementation(async () => ({
            kind: 'available',
            plugins: [],
            tools: currentTools,
            projection: { runtimeId: 'rt-http-1', contributionRegistryProjectionRevision: revision },
        }));

        const session = createMutableApiSessionClientFixture({ sessionId: 'mcp-http-list-perf', metadata: createTestMetadata() });
        session.getEphemeralStreamConnectionEpoch = () => 1;
        session.isDaemonPluginCatalogSignalReady = () => true;
        Object.assign(session, { subscribeDaemonPluginCatalogChanges: ((listener) => {
            onCatalogChange = listener;
            return () => { onCatalogChange = undefined; };
        }) satisfies typeof session.subscribeDaemonPluginCatalogChanges });

        let settings = accountSettingsParse({});
        const prepareInventorySpy = vi.spyOn(registerBuiltInTools, 'prepareHappierMcpToolInventory');
        const registerBuiltInSpy = vi.spyOn(registerBuiltInTools, 'registerHappierMcpBuiltInTools');

        const server = await startHappyServer(session, {
            getAccountSettings: () => settings,
        });
        try {
            if (!server.localContext) throw new Error('missing_local_context');
            const { client, close } = await connectSessionMcpClient(server.localContext);
            try {
                // Warm the initial ListTools response (populates the per-inventory cache),
                // then clear the spy so we measure pure steady-state cache hits.
                const firstList = await client.listTools();
                expect(firstList.tools.some((t) => t.name === 'change_title')).toBe(true);
                registerBuiltInSpy.mockClear();

                for (let i = 0; i < 5; i += 1) {
                    const nextList = await client.listTools();
                    expect(nextList.tools.map((t) => t.name)).toEqual(firstList.tools.map((t) => t.name));
                }

                // <=1 inventory build total (0 if shared cache hit); 0 built-in tool registrations across 5 steady-state listTools POSTs.
                const preparesAfterWarm = prepareInventorySpy.mock.calls.length;
                expect(preparesAfterWarm).toBeLessThanOrEqual(1);
                expect(registerBuiltInSpy).toHaveBeenCalledTimes(0);

                // Real-change control: catalog/settings change invalidates cached ListTools response.
                settings = {
                    ...settings,
                    actionsSettingsV1: ActionsSettingsV1Schema.parse({
                        v: 1,
                        actions: { 'session.title.set': { enabled: false } },
                    }),
                };
                currentTools = [makePluginTool('delta')];
                revision = 2;
                onCatalogChange?.({ runtimeId: 'rt-http-1', contributionRegistryProjectionRevision: 2 });

                const updatedList = await client.listTools();
                expect(updatedList.tools.some((t) => t.name === 'change_title')).toBe(false);
                expect(registerBuiltInSpy).toHaveBeenCalledTimes(1);

                // Subsequent listTools hits the cache for the new inventory.
                const updatedRepeat = await client.listTools();
                expect(updatedRepeat.tools.some((t) => t.name === 'change_title')).toBe(false);
                expect(registerBuiltInSpy).toHaveBeenCalledTimes(1);
            } finally {
                await close();
            }
        } finally {
            prepareInventorySpy.mockRestore();
            registerBuiltInSpy.mockRestore();
            await server.stop();
            await session.close();
        }
    });

    it('shares immutable tool presentation metadata across two distinct Sessions (2 -> 1) while keeping execution authority, client calls, and settings strictly isolated', async () => {
        daemonCatalogBoundary.read.mockReset();
        daemonCatalogBoundary.read.mockResolvedValue({
            kind: 'available',
            plugins: [],
            tools: [],
            projection: { runtimeId: 'rt-two-session', contributionRegistryProjectionRevision: 1 },
        });

        const makeSession = (sessionId: string) => {
            const base = createMutableApiSessionClientFixture({ sessionId, metadata: createTestMetadata() });
            const listRunsSpy = vi.fn(async () => ({ ok: true as const, runs: [] }));
            const session = Object.assign(base, {
                executionRuns: {
                    start: vi.fn(async () => ({ ok: false as const, error: 'unused', errorCode: 'unused' })),
                    list: listRunsSpy,
                    get: vi.fn(async () => ({ ok: false as const, error: 'unused', errorCode: 'unused' })),
                    send: vi.fn(async () => ({ ok: false as const, error: 'unused', errorCode: 'unused' })),
                    stop: vi.fn(async () => ({ ok: false as const, error: 'unused', errorCode: 'unused' })),
                    action: vi.fn(async () => ({ ok: false as const, error: 'unused', errorCode: 'unused' })),
                },
                getCurrentSessionLocation: () => ({ machineId: `machine-${sessionId}`, path: `/workspace/${sessionId}` }),
                getEphemeralStreamConnectionEpoch: () => 1,
                isDaemonPluginCatalogSignalReady: () => true,
                subscribeDaemonPluginCatalogChanges: () => () => undefined,
                getWorkDepth: () => 0,
                getActiveTurnPermissionWitness: () => ({
                    turnId: `turn-${sessionId}`,
                    workDepth: 0,
                    causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'yolo' as const },
                }),
            });
            return { session, listRunsSpy };
        };

        const { session: sessionA, listRunsSpy: listRunsSpyA } = makeSession('two-session-alpha');
        const { session: sessionB, listRunsSpy: listRunsSpyB } = makeSession('two-session-beta');
        let settingsA = accountSettingsParse({});
        let settingsB = accountSettingsParse({});

        const prepareInventorySpy = vi.spyOn(registerBuiltInTools, 'prepareHappierMcpToolInventory');

        try {
            registerHappierSessionAgentToolRpc(sessionA, {
                sessionCredentials: { token: 'token-alpha', encryption: null },
                getAccountSettings: () => settingsA,
            });
            registerHappierSessionAgentToolRpc(sessionB, {
                sessionCredentials: { token: 'token-beta', encryption: null },
                getAccountSettings: () => settingsB,
            });

            const resA = await sessionA.rpcHandlerManager.invokeLocal(
                SESSION_RPC_METHODS.SESSION_AGENT_TOOL_CALL_V1,
                { toolName: 'action_execute', args: { actionId: 'execution.run.list', input: {} } },
            );
            expect(resA, JSON.stringify(resA)).toMatchObject({ ok: true, result: { runs: [] } });
            expect(listRunsSpyA).toHaveBeenCalledTimes(1);
            expect(listRunsSpyB).toHaveBeenCalledTimes(0);

            const resB = await sessionB.rpcHandlerManager.invokeLocal(
                SESSION_RPC_METHODS.SESSION_AGENT_TOOL_CALL_V1,
                { toolName: 'action_execute', args: { actionId: 'execution.run.list', input: {} } },
            );
            expect(resB, JSON.stringify(resB)).toMatchObject({ ok: true, result: { runs: [] } });
            expect(listRunsSpyA).toHaveBeenCalledTimes(1);
            expect(listRunsSpyB).toHaveBeenCalledTimes(1);

            // Two equivalent Sessions reuse the shared immutable built-in presentation metadata (2 -> 1).
            expect(prepareInventorySpy).toHaveBeenCalledTimes(1);

            // Settings isolation: disabling execution.run.list and session.title.set on Session B
            // affects only Session B (both execution policy and direct tool inventory), never Session A.
            settingsB = {
                ...settingsB,
                actionsSettingsV1: ActionsSettingsV1Schema.parse({
                    v: 1,
                    actions: {
                        'execution.run.list': { enabled: false },
                        'session.title.set': { enabled: false },
                    },
                }),
            };

            const deniedB = await sessionB.rpcHandlerManager.invokeLocal(
                SESSION_RPC_METHODS.SESSION_AGENT_TOOL_CALL_V1,
                { toolName: 'action_execute', args: { actionId: 'execution.run.list', input: {} } },
            );
            expect(deniedB, JSON.stringify(deniedB)).toMatchObject({ ok: false });
            expect(listRunsSpyB).toHaveBeenCalledTimes(1);

            const allowedA = await sessionA.rpcHandlerManager.invokeLocal(
                SESSION_RPC_METHODS.SESSION_AGENT_TOOL_CALL_V1,
                { toolName: 'action_execute', args: { actionId: 'execution.run.list', input: {} } },
            );
            expect(allowedA, JSON.stringify(allowedA)).toMatchObject({ ok: true, result: { runs: [] } });
            expect(listRunsSpyA).toHaveBeenCalledTimes(2);

            // Session B's distinct settings subset prepared a second immutable definition table without disturbing Session A.
            expect(prepareInventorySpy).toHaveBeenCalledTimes(2);
        } finally {
            prepareInventorySpy.mockRestore();
            await sessionA.close();
            await sessionB.close();
        }
    });

    it('preserves first-party static metadata sharing across two Sessions when plugin tools are present while keeping plugin tools isolated per Session', () => {
        const sessionA = createMutableApiSessionClientFixture({ sessionId: 'plugin-share-alpha', metadata: createTestMetadata() });
        const sessionB = createMutableApiSessionClientFixture({ sessionId: 'plugin-share-beta', metadata: createTestMetadata() });
        // Use a unique direct-tool actionsSettings subset so Session A cold-populates the shared built-in cache.
        const uniqueActionsSettings = ActionsSettingsV1Schema.parse({
            v: 1,
            actions: {
                'session.title.set': { enabled: false },
                'execution.run.get': { enabled: false },
            },
        });
        const pluginToolA: ProjectedPluginToolCatalogEntry = { ...makePluginTool('onlyalpha'), toolExposure: { agent: 'direct' } };
        const pluginToolB: ProjectedPluginToolCatalogEntry = { ...makePluginTool('onlybeta'), toolExposure: { agent: 'direct' } };

        const prepareInventorySpy = vi.spyOn(registerBuiltInTools, 'prepareHappierMcpToolInventory');
        try {
            const readA = createSessionMcpToolInventory({
                client: sessionA,
                actionSettingsProvider: { getActionsSettings: () => uniqueActionsSettings },
                hasAuthenticatedRuntime: true,
            });
            const readB = createSessionMcpToolInventory({
                client: sessionB,
                actionSettingsProvider: { getActionsSettings: () => uniqueActionsSettings },
                hasAuthenticatedRuntime: true,
            });

            const invA = readA([pluginToolA]);
            const invB = readB([pluginToolB]);

            const builtInRegsA = invA.registrations.filter((reg) => !reg.tool.toolId);
            const builtInRegsB = invB.registrations.filter((reg) => !reg.tool.toolId);
            expect(builtInRegsA.length).toBeGreaterThan(0);
            expect(builtInRegsB.length).toBe(builtInRegsA.length);

            // Session B must reuse the exact shared first-party registration objects and prepare ONLY its plugin tool(s).
            expect(prepareInventorySpy).toHaveBeenCalledTimes(2);
            const sessionBPreparedTools = prepareInventorySpy.mock.calls[1]![0].inventory.tools;
            expect(sessionBPreparedTools.map((t) => t.name)).toEqual([pluginToolB.name]);
            for (let i = 0; i < builtInRegsA.length; i += 1) {
                expect(builtInRegsB[i]).toBe(builtInRegsA[i]);
            }

            // Plugin tools stay strictly isolated per Session.
            expect(invA.tools.some((t) => t.name === pluginToolA.name)).toBe(true);
            expect(invA.tools.some((t) => t.name === pluginToolB.name)).toBe(false);
            expect(invB.tools.some((t) => t.name === pluginToolB.name)).toBe(true);
            expect(invB.tools.some((t) => t.name === pluginToolA.name)).toBe(false);

            readA.dispose();
            readB.dispose();
        } finally {
            prepareInventorySpy.mockRestore();
        }
    });
});

describe('Relay, HTTP tools/call, and forwardingMcpServer cost contracts (CM2-B1)', () => {
    it('reuses per-inventory cached tool executor on HTTP POST tools/call without full-catalog tool or resource registration (10 -> 0)', async () => {
        daemonCatalogBoundary.read.mockReset();
        daemonCatalogBoundary.read.mockResolvedValue({
            kind: 'available',
            plugins: [],
            tools: [],
            projection: { runtimeId: 'rt-http-call', contributionRegistryProjectionRevision: 1 },
        });

        const session = Object.assign(
            createMutableApiSessionClientFixture({ sessionId: 'mcp-http-call-perf', metadata: createTestMetadata() }),
            {
                getWorkDepth: () => 0,
                getActiveTurnPermissionWitness: () => ({
                    turnId: 'http-call-turn',
                    workDepth: 0,
                    causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'yolo' as const },
                }),
            },
        );
        session.getEphemeralStreamConnectionEpoch = () => 1;
        session.isDaemonPluginCatalogSignalReady = () => true;
        Object.assign(session, { subscribeDaemonPluginCatalogChanges: () => () => undefined });

        const registerBuiltInSpy = vi.spyOn(registerBuiltInTools, 'registerHappierMcpBuiltInTools');
        const registerResourcesSpy = vi.spyOn(registerResourcesModule, 'registerHappierMcpResources');
        const createHarnessSpy = vi.spyOn(actionHarnessModule, 'createCliActionExecutorHarness');

        const server = await startHappyServer(session, {
            sessionCredentials: { token: 'perf-http-call-fixture', encryption: null },
            accountSettings: accountSettingsParse({}),
        });
        try {
            if (!server.localContext) throw new Error('missing_local_context');
            const { client, close } = await connectSessionMcpClient(server.localContext);
            try {
                // Warm one tools/call so initialize, notifications/initialized, and the standalone GET SSE
                // notification stream have settled before counting steady-state tools/call registrations.
                const warm = await client.callTool({
                    name: 'action_spec_get',
                    arguments: { id: 'browser.view.open' },
                });
                expect(warm.isError).not.toBe(true);
                registerBuiltInSpy.mockClear();
                registerResourcesSpy.mockClear();

                for (let i = 0; i < 10; i += 1) {
                    const res = await client.callTool({
                        name: 'action_spec_get',
                        arguments: { id: 'browser.view.open' },
                    });
                    expect(res.isError).not.toBe(true);
                }

                // 10 steady-state tools/call HTTP POSTs must perform 0 full-catalog tool/resource registrations
                // and reuse the single cached action executor harness (1 across all 11 calls).
                expect(registerBuiltInSpy).toHaveBeenCalledTimes(0);
                expect(registerResourcesSpy).toHaveBeenCalledTimes(0);
                expect(createHarnessSpy).toHaveBeenCalledTimes(1);
            } finally {
                await close();
            }
        } finally {
            registerBuiltInSpy.mockRestore();
            registerResourcesSpy.mockRestore();
            createHarnessSpy.mockRestore();
            await server.stop();
            await session.close();
        }
    });

    it('caches projectedName -> originalName in forwardingMcpServer across aliased tools/call (20 -> 10) and tags tools/list with list_tools kind', async () => {
        const { Client } = await import('@modelcontextprotocol/client');
        const { InMemoryTransport } = await import('@modelcontextprotocol/server');
        const { McpServer } = await import('@modelcontextprotocol/server');
        const { createForwardingMcpServer } = await import('@/mcp/bridges/forwardingMcpServer');

        const longToolName = 'very_long_plugin_namespace_tool_name_that_exceeds_budget_significantly';
        const upstreamKinds: string[] = [];
        let listToolsCalls = 0;
        let callToolCalls = 0;

        const forwarding = createForwardingMcpServer({
            toolNameMaxLength: 32,
            forwardResources: false,
            upstream: async (operation, kind) => {
                upstreamKinds.push(kind);
                const upstreamServer = new McpServer({ name: 'upstream', version: '1.0.0' });
                upstreamServer.server.registerCapabilities({ tools: { listChanged: false } });
                upstreamServer.server.setRequestHandler('tools/list', () => {
                    listToolsCalls += 1;
                    return {
                        tools: [{
                            name: longToolName,
                            description: 'Long tool',
                            inputSchema: { type: 'object' as const, properties: {} },
                        }],
                    };
                });
                upstreamServer.server.setRequestHandler('tools/call', (req) => {
                    callToolCalls += 1;
                    return {
                        content: [{ type: 'text' as const, text: JSON.stringify({ called: req.params.name }) }],
                    };
                });
                const [sSide, cSide] = InMemoryTransport.createLinkedPair();
                const upstreamClient = new Client({ name: 'upstream-client', version: '1.0.0' });
                try {
                    await upstreamServer.connect(sSide);
                    await upstreamClient.connect(cSide);
                    return await operation(upstreamClient);
                } finally {
                    await upstreamClient.close();
                    await upstreamServer.close();
                }
            },
        });

        const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
        const agentClient = new Client({ name: 'agent-client', version: '1.0.0' });
        await forwarding.connect(serverSide);
        await agentClient.connect(clientSide);
        try {
            const listed = await agentClient.listTools();
            expect(listed.tools).toHaveLength(1);
            const aliasName = listed.tools[0]!.name;
            expect(aliasName).not.toBe(longToolName);
            expect(upstreamKinds[0]).toBe('list_tools');

            upstreamKinds.length = 0;
            listToolsCalls = 0;
            callToolCalls = 0;

            for (let i = 0; i < 10; i += 1) {
                const res = await agentClient.callTool({ name: aliasName, arguments: {} });
                const text = (res.content as Array<{ text: string }>)[0]?.text;
                expect(JSON.parse(text ?? '{}')).toEqual({ called: longToolName });
            }

            // 10 aliased tools/call must issue 10 upstream calls (0 redundant tools/list round-trips).
            expect(callToolCalls).toBe(10);
            expect(listToolsCalls).toBe(0);
            expect(upstreamKinds).toHaveLength(10);
            expect(upstreamKinds.every((k) => k === 'call')).toBe(true);
        } finally {
            await agentClient.close();
            await forwarding.close();
        }
    });
});
