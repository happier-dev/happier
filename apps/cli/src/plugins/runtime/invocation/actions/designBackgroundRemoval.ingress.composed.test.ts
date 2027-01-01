import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol';
import { setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { dispatchBuiltInHappierTool } from '@/agent/tools/happierTools/dispatchBuiltInHappierTool';
import { createHappierToolInventory } from '@/agent/tools/happierTools/listBuiltInHappierTools';
import { handleActionsCommand } from '@/cli/commands/actions';
import { createDaemonControlApp } from '@/daemon/controlServer';
import {
    createDaemonExternalActionContributedDefinitionLister,
    createDaemonExternalActionContributedInvoker,
} from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import { prepareHappierMcpToolInventory, registerHappierMcpBuiltInTools } from '@/mcp/server/registerHappierMcpBuiltInTools';
import {
    executeAppliedDaemonPluginActionWithController,
    PLUGIN_ACTION_EXECUTE_PATH,
} from '@/plugins/daemon/controlRoutes';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginActionExecutor } from '@/session/actions/createDaemonPluginActionExecutor';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { publishAccountActionSettings } from '@/testkit/accountActionSettings';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';

import { activate, manifest } from '../../../../../../../packages/plugins/design/src/manifest';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../../../../../../../packages/plugins/design/src/actions/designActionIds';
import { createCommittedContributedActionSchemaReader } from './createCommittedContributedActionDeps';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

it('reaches the admitted Design cutout handler and preserves its typed unavailable result through CLI, Agent and MCP ingress', async () => {
    const actionId = formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.assetsRemoveBackground });
    let settings = ActionsSettingsV1Schema.parse({ v: 1, actions: {} });
    for (const surface of ['cli', 'mcp', 'agent'] as const) {
        settings = setActionApprovalOverride({ settings, actionId, surface, approvalRequired: false });
    }
    // The daemon ingress reads the same Account Action settings as the scoped runtime.
    publishAccountActionSettings('cutout-account-token', settings);
    onTestFinished(resetActiveAccountSettingsSnapshotForTests);
    // No inference result or Action response is supplied. The actual Design
    // handler produces its unavailable refusal on a host without that service.
    // The imported SDK activation supplies callback bodies, not package-byte proof.
    // Leave the unrelated Design Panel Workflow to its own composition tests.
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
        plugins: [{ manifest: { ...manifest, contributes: { ...manifest.contributes, workflows: [] } }, files: { '.happier-plugin-build/daemon.js': 'export function activate() {}',
                // Its translations and illustrations are read from the installed package.
                ...Object.fromEntries(await Promise.all([
                    ...(manifest.contributes?.resources ?? []).flatMap(resource => resource.source === 'dynamic' ? [] : [resource.path]),
                    'src/registry/illustrations.json',
                ].map(async path => [path, await readFile(resolve(import.meta.dirname, '../../../../../../../packages/plugins/design', path))] as const))) },
            instantiateCommittedModule: () => ({ activate }) }],
        async resolveContributes(happyHomeDir) {
            return createResolvedContributionRegistry(projectLoadedPluginContributes({
                loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external',
            }));
        },
        runtimeOptions: {
            scopedActionRuntime: { credentials: null, actionsSettingsProvider: { getActionsSettings: () => settings } },
            resolveCurrentMachineId: () => 'cutout-machine',
            resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'cutout-home', machineId: 'cutout-machine' }),
        },
    });
    const listDefinitions = createDaemonExternalActionContributedDefinitionLister({
        tryAcquireRuntimeRegistryLease: () => fixture.controller.tryAcquireRuntimeRegistry(),
    });
    const base = createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        listContributedActionDefinitions: listDefinitions,
        readContributedActionSchemas: createCommittedContributedActionSchemaReader(listDefinitions),
        invokeContributedAction: createDaemonExternalActionContributedInvoker({
            acquireRuntimeRegistryLease: () => fixture.controller.acquireRuntimeRegistry(),
        }),
    });
    const controlToken = 'cutout-fixture-control';
    const control = createDaemonControlApp({
        getChildren: () => [],
        machineId: 'cutout-machine',
        controlToken,
        stopSession: async () => ({ status: 'not_found' }),
        spawnSession: async () => { throw new Error('Unexpected Session spawn'); },
        requestShutdown() {},
        onHappySessionWebhook() {},
        pluginChangeService: {
            requestPluginChange: async () => { throw new Error('Unexpected plugin change'); },
            decidePluginChange: async () => { throw new Error('Unexpected plugin decision'); },
            statusPluginChange: async () => ({ kind: 'expired' }),
            listPendingPluginChanges: async () => ({ changes: [] }),
            shutdown: async () => {},
        },
        externalActionApi: {
            receivingCustody: testAccountActionCustody,
            currentServerId: 'cutout-home',
            currentAccountId: 'cutout-account',
            executor: base,
            verifyPat: async () => { throw new Error('Unexpected PAT verification'); },
            resolveTarget: async () => { throw new Error('Unexpected remote target resolution'); },
        },
    });
    const executor = createPluginActionExecutor({ base, requestPluginActionExecution: async request => {
        if (request.actionId === 'action.spec.get'
            || request.actionId === ACTION_INVOKE_ACTION_ID_V1) {
            // The public wrapper crosses the daemon control route before the contributed
            // invoker translates its typed Action identity for the runtime dispatcher.
            const response = await control.inject({ method: 'POST', url: PLUGIN_ACTION_EXECUTE_PATH,
                payload: request, headers: { 'x-happier-daemon-token': controlToken } });
            expect(response.statusCode).toBe(200);
            return response.json();
        }
        // Direct tool calls enter the applied controller for this isolated daemon.
        return executeAppliedDaemonPluginActionWithController(request, fixture.controller);
    } });
    const input = { ref: { serverId: 'cutout-home', artifactId: 'cutout-work' },
        expectedRevision: { headerVersion: 1, bodyVersion: 1 }, frameId: 'frame', nodeId: 'image' };
    try {
        const bridge = createActionToolExecutorBridge({ surface: 'agent', executor,
            pluginToolCatalog: [], getActionsSettings: () => settings });
        const agent = await dispatchBuiltInHappierTool({ toolName: 'action_execute', args: { actionId, input },
            sessionId: 'cutout-session', surface: 'agent', pluginToolCatalog: [], getActionsSettings: () => settings,
            deps: { changeTitle: async () => { throw new Error('Unexpected title change'); }, executeActionByToolName: bridge.executeActionByToolName } });
        expect(agent).toMatchObject({ ok: false, errorCode: 'local_inference_unavailable' });

        const output = captureConsoleJsonOutput();
        try {
            await handleActionsCommand(['invoke', actionId, '--input-json', JSON.stringify(input), '--json'], {
                readCredentialsFn: async () => ({ token: 'cutout-account-token', encryption: null }),
                createExecutorFn: async () => executor,
            });
            expect(output.json()).toMatchObject({ ok: false, error: { code: 'local_inference_unavailable' } });
        } finally { output.restore(); }

        const mcpBridge = createActionToolExecutorBridge({ surface: 'mcp', executor,
            pluginToolCatalog: [], getActionsSettings: () => settings });
        const inventory = createHappierToolInventory({ surface: 'mcp', actionsSettings: settings });
        const server = new McpServer({ name: 'design-cutout-ingress', version: '1' });
        registerHappierMcpBuiltInTools(server, { sessionId: 'cutout-session', surface: 'mcp',
            getActionsSettings: () => settings,
            toolInventory: prepareHappierMcpToolInventory({ sessionId: 'cutout-session', inventory: {
                ...inventory, tools: inventory.tools.filter(tool => tool.name === 'action_execute'),
            } }), deps: { ...mcpBridge, changeTitle: async () => ({ success: true }),
                resolveActionOptions: args => mcpBridge.resolveActionOptions(args, 'cutout-session') },
        });
        const client = new Client({ name: 'design-cutout-caller', version: '1' });
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        try {
            await server.connect(serverTransport);
            await client.connect(clientTransport);
            const result = await client.callTool({ name: 'action_execute', arguments: { actionId, input } });
            expect(result.isError).toBe(true);
            if (!Array.isArray(result.content) || result.content[0]?.type !== 'text') throw new Error('Expected MCP text result');
            expect(JSON.parse(result.content[0].text)).toMatchObject({ errorCode: 'local_inference_unavailable' });
        } finally { await client.close(); await server.close(); }
    } finally {
        try { await control.close(); }
        finally { await fixture.dispose(); }
    }
});
