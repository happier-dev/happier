import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isPresentUserHostInvocation } from '@happier-dev/protocol/actions/invocationAuthority';
import { createMcpServerActionExecuteV1, projectMcpServerActionFailureV1,
    MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/mcp/servers/serverActionsV1';
import { MCP_SERVER_TOOLS_SET_ACTION_ID_V1 } from '@happier-dev/protocol/mcp/servers/serverActionIdsV1';
import { McpServerCatalogSnapshotV1Schema, type McpServerCatalogSnapshotV1 } from '@happier-dev/protocol/mcp/servers/serverCatalogV1';
import type { McpPluginItemMetadataV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import type { DaemonMcpServersDetectResponse } from '@happier-dev/protocol/mcp/servers/daemonRpcV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { readRpcRequestDisposition } from '@happier-dev/sync-client';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { parseMcpPluginItemIdV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { readMcpPluginItemMetadataFromProjectionV1 } from '@happier-dev/protocol/mcp/servers/pluginItemsV1';
import { randomUUID } from '@/platform/randomUUID';
import { readMcpServerCatalogInContext, mutateMcpServerCatalogInContext, classifyMcpServerCatalogReadFailure } from '@/sync/api/account/apiMcpServerCatalog';
import { observeMcpServerCatalog, refreshMcpServerCatalog } from '@/sync/engine/settings/mcpServerCatalogEngine';
import { getMcpServerCatalogSnapshot } from '@/sync/store/settings/mcpServerCatalogSnapshot';
import { resolveAccountStorageContextForDisclosure } from '@/sync/encryption/accountStorageContext';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import type { LazyActionAccountContext } from './actionAccountContext';
import { createUiConnectedServiceAction } from './connectedServiceActionDeps';
import { resolveMcpServerAdministrationMachineId } from './mcpServerAdministrationTarget';
import { storage } from '@/sync/domains/state/storageStore';
import { readMcpServerToolAgentFacts } from './mcpServerToolAgentFacts';
import { readInstalledMachineAgentIds } from '@/sync/domains/capabilities/reach/installedMachineAgents';
import { machineAgentInventoryStore } from '@/agents/machineAgents/machineAgentInventoryStore';
import { serverAccountScopedResourceKey } from '@/sync/domains/scope/serverAccountScope';
import { resolveVisibleMachinesForActiveServerFromState } from '@/sync/store/domains/machines/resolveMachinesForActiveServerFromState';
import { resolveWebappUrlFromServerUrl } from '@/sync/domains/server/url/resolveWebappUrlFromServerUrl';
import { AsyncLock } from '@/utils/system/lock';

// An Account's catalog is one row: a second tool set before the first is saved would be refused as a conflict.
const toolEditLocks = new Map<string, AsyncLock>();

/** Reuse the catalog and RPC owners within the Action host's captured Account lifetime. */
export function createUiMcpServerActionExecuteV1(account: LazyActionAccountContext,
    connectedServiceAction = createUiConnectedServiceAction(account), dependencies: Pick<ActionExecutorDeps,
        'registryActionExecute' | 'personalSavedSecretActionExecute'> = {}): NonNullable<ActionExecutorDeps['mcpServerAction']> {
    const execute: NonNullable<ActionExecutorDeps['mcpServerAction']> = async request => {
        const { context } = request;
        const useObservedCatalog = isPresentUserHostInvocation(context);
        const retired = new AbortController();
        const subscription = account.accountLifetime.onRetire(() => retired.abort());
        const cancellation = mergeAbortSignals([retired.signal, context.signal]);
        const assertCurrent = () => { account.assertCurrent(); cancellation.signal.throwIfAborted(); };
        let releaseCatalog: (() => void) | undefined;
        try {
            assertCurrent();
            const resolveAdministrationMachine = async () => {
                assertCurrent();
                return resolveMcpServerAdministrationMachineId(account.accountLifetime.scope, {
                    target: context.externalActionTarget,
                    ...(request.actionId === 'mcp.servers.signIn.start' ? { intent: 'retry' as const } : {}),
                });
            };
            let allPluginItems: Promise<readonly McpPluginItemMetadataV1[] | null> | undefined;
            const readPluginItems = async (selection?: Readonly<{ serverId: string; machineId?: string }>) => {
                if (!selection) {
                    allPluginItems ??= (async () => {
                        assertCurrent();
                        const machineId = await resolveAdministrationMachine();
                        if (!machineId) return null;
                        const { loadDaemonMergedProjectionInputs } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
                        // Only the MCP family (with the always-loaded packages) feeds the item metadata; the full
                        // catalogue would hydrate every section of the Machine's projection for one list.
                        const inputs = await loadDaemonMergedProjectionInputs({ machineId, serverId: account.serverId, accountLifetime: account.accountLifetime,
                            signal: cancellation.signal, sections: ['familiesById.mcp'] });
                        assertCurrent();
                        if (!inputs?.pluginProjectionV2) return null;
                        return readMcpPluginItemMetadataFromProjectionV1(inputs.pluginProjectionV2);
                    })();
                    const items = await allPluginItems;
                    assertCurrent();
                    return items;
                }
                assertCurrent();
                const machineId = selection.machineId ?? await resolveAdministrationMachine();
                if (!machineId) return null;
                const mcpServer = parseMcpPluginItemIdV1(selection.serverId);
                if (!mcpServer) return [];
                const response = await machineRpcWithServerScope({
                    machineId, serverId: account.serverId, accountId: account.accountId,
                    authorization: context.rpcSessionAuthorization, signal: cancellation.signal,
                    method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
                    payload: { machineId, selection: 'mcpServer', mcpServer },
                });
                assertCurrent();
                const projection = DaemonContributionRegistryProjectionDescribeResponseSchema.safeParse(response);
                if (!projection.success || !projection.data.projection.familiesById.mcp) return null;
                return readMcpPluginItemMetadataFromProjectionV1(projection.data.projection, selection.serverId);
            };
            let admittedCatalog: Promise<McpServerCatalogSnapshotV1> | undefined;
            const readCatalog = async (): Promise<McpServerCatalogSnapshotV1> => {
                admittedCatalog ??= (async () => {
                    if (useObservedCatalog && (request.actionId === 'mcp.servers.tools.list' || request.actionId === 'mcp.servers.list')) {
                        // Borrow only authority maintained by the existing observed catalog owner.
                        // First demand after missing wakes synchronously withdraws retained freshness.
                        const scope = account.accountLifetime.scope;
                        releaseCatalog ??= observeMcpServerCatalog(scope);
                        try {
                            const { encryption } = await account.resolveAccountEncryption();
                            const admitted = await resolveAccountStorageContextForDisclosure(account.credentials, { encryption, request: account.request });
                            assertCurrent();
                            let snapshot = getMcpServerCatalogSnapshot(scope);
                            if ((snapshot.status !== 'ready' && snapshot.status !== 'partial') || snapshot.stale || !snapshot.value) {
                                await refreshMcpServerCatalog(scope);
                                const checked = await resolveAccountStorageContextForDisclosure(account.credentials, { encryption, request: account.request });
                                assertCurrent();
                                if (checked.mode !== admitted.mode) return { status: 'unavailable', reason: 'account-mode-mismatch' };
                                snapshot = getMcpServerCatalogSnapshot(scope);
                            }
                            if ((snapshot.status !== 'ready' && snapshot.status !== 'partial') || snapshot.stale || !snapshot.value) {
                                if (snapshot.status === 'loading') return { status: 'loading' };
                                if (snapshot.status === 'unavailable') return McpServerCatalogSnapshotV1Schema.parse({
                                    status: 'unavailable', reason: snapshot.reason ?? 'authority-not-confirmed',
                                });
                                return { status: 'unavailable', reason: 'authority-not-confirmed' };
                            }
                            // Lists retain incomplete/inactive neighbors; the Protocol tools consumer
                            // still requires ready, active authority before disclosing tool settings.
                            const opened = { catalog: snapshot.value, revision: snapshot.revision,
                                authority: snapshot.authority, diagnostics: snapshot.diagnostics,
                                ...(snapshot.cleanup ? { cleanup: snapshot.cleanup } : {}) };
                            return snapshot.status === 'ready' ? { status: 'ready', ...opened } : { status: 'partial', ...opened };
                        } catch (cause) { return classifyMcpServerCatalogReadFailure(cause, cancellation.signal); }
                    }
                    const snapshot = await readMcpServerCatalogInContext(account, cancellation.signal);
                    assertCurrent();
                    return snapshot;
                })();
                const snapshot = await admittedCatalog;
                assertCurrent();
                return snapshot;
            };
            return await createMcpServerActionExecuteV1({
                resolveWebappUrl: () => { assertCurrent(); return resolveWebappUrlFromServerUrl(account.endpointUrl); },
                registryActionExecute: dependencies.registryActionExecute,
                personalSavedSecretActionExecute: dependencies.personalSavedSecretActionExecute,
                readImportLink: async url => {
                    assertCurrent();
                    const target = new URL(url);
                    if (target.protocol !== 'https:' || target.username || target.password) throw Object.assign(new Error('Invalid config URL'), { code: 'invalid_registry_input' });
                    const { runtimeFetch } = await import('@/utils/system/runtimeFetch');
                    const response = await runtimeFetch(target.href, { signal: cancellation.signal, redirect: 'error' });
                    if (!response.ok) throw Object.assign(new Error('Config link unavailable'), { code: 'registry_unavailable' });
                    const text = await response.text(); assertCurrent(); return text;
                },
                readPluginItems: (_context, selection) => readPluginItems(selection),
                connectedServiceAction,
                resolveAdministrationMachine,
                describeConnectedService: async (machineId, command) => {
                    const { createUiConnectedAccountAuthenticationHost } = await import('@/sync/ops/connectedAccounts/connectedAccountAuthenticationHost');
                    assertCurrent();
                    return await createUiConnectedAccountAuthenticationHost(
                        { ...account, assertCurrent },
                        cancellation.signal,
                        context.actionRequestId ?? undefined,
                    ).controlCommand(machineId, command);
                },
                ruleWriteContext: () => ({ nowMs: Date.now(), newId: randomUUID }),
                readToolAgentFacts: async () => {
                    assertCurrent();
                    const machineId = await resolveAdministrationMachine();
                    if (!machineId) return null;
                    const { loadDaemonMergedProjectionInputs } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
                    assertCurrent();
                    const inputs = await loadDaemonMergedProjectionInputs({ machineId, serverId: account.serverId,
                        accountLifetime: account.accountLifetime, signal: cancellation.signal, sections: ['agentsById'] });
                    assertCurrent();
                    const projection = inputs?.pluginProjectionV2;
                    if (!projection) return null;
                    const installedAgentIds = resolveVisibleMachinesForActiveServerFromState(storage.getState(), { serverId: account.serverId })
                        .flatMap(machine => readInstalledMachineAgentIds(machine.metadata?.agentInventory,
                            machineAgentInventoryStore.read(serverAccountScopedResourceKey(account.accountLifetime.scope, 'machine-agents', machine.id))));
                    const agents = readMcpServerToolAgentFacts(projection, installedAgentIds);
                    assertCurrent();
                    return { machineId, agents };
                },
                readCatalog,
                mutate: async (change, expectedRevision) => {
                    const pluginAdmissionNeeded = change.kind === 'plugin-defaults'
                        || change.kind === 'rules-change' && change.serverIds.some(id => id.startsWith('plugin:'))
                        || change.kind === 'tools-change' && change.serverId.startsWith('plugin:');
                    const plugins = pluginAdmissionNeeded ? await readPluginItems() : [];
                    if (plugins === null) throw Object.assign(new Error('Plugin MCP catalog is unavailable'), { code: 'mcp_catalog_unavailable' });
                    const capturedSnapshot = admittedCatalog ? await admittedCatalog : undefined;
                    assertCurrent();
                    return mutateMcpServerCatalogInContext(account,
                        { change, expectedRevision, pluginItemIds: plugins.map(item => item.id), capturedSnapshot }, cancellation.signal);
                },
                machine: async ({ actionId, input, machineId }) => {
                    assertCurrent();
                    // On another person's Machine only this Account's Home-signed Action carries its
                    // own MCP catalog and secrets; that transport decides custody and returns null for an own Machine.
                    const { executeOriginalAccountMachineAction } = await import('@/sync/api/externalActionAccountTransport');
                    const foreign = await executeOriginalAccountMachineAction({ account, actionId, input, machineId,
                        requestId: context.actionRequestId ?? randomUUID(), authority: context.authority,
                        actionCaller: context.actionCaller, signal: cancellation.signal, foreignTargetOnly: true });
                    assertCurrent();
                    if (foreign && !foreign.ok) throw createActionExecuteFailureError(foreign);
                    let response: unknown = foreign?.result;
                    if (!foreign) try {
                        response = await machineRpcWithServerScope({ machineId, serverId: account.serverId,
                            accountId: account.accountId, preferScoped: true, requestId: context.actionRequestId ?? undefined,
                            method: actionId === 'mcp.servers.test' ? RPC_METHODS.DAEMON_MCP_SERVERS_TEST : RPC_METHODS.DAEMON_MCP_SERVERS_DETECT,
                            payload: input, authorization: context.rpcSessionAuthorization, signal: cancellation.signal,
                            operationTimeoutMs: null, onDispatched: assertCurrent });
                    } catch (cause) {
                        const refusal = projectMcpServerActionFailureV1(cause);
                        const disposition = readRpcRequestDisposition(cause);
                        if (actionId === 'mcp.servers.test' && (disposition === 'outcomeUnknown'
                            || refusal.errorCode === 'mcp_catalog_operation_failed')) {
                            throw Object.assign(new Error('MCP test disposition'), {
                                code: disposition === 'notSent' ? 'machine_unreachable' : 'outcome_unknown' });
                        }
                        throw cause;
                    }
                    const parsed = MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1[actionId].safeParse(response);
                    if (!parsed.success) throw Object.assign(new Error('Invalid MCP Machine receipt'), {
                        code: actionId === 'mcp.servers.test' ? 'outcome_unknown' : 'invalid_action_output' });
                    // The RPC owner retains consumed ACKs; only read disclosure
                    // depends on the invocation remaining current afterwards.
                    if (actionId === 'mcp.found.list') {
                        assertCurrent();
                        // Like `skills.found.list`, the ingress keeps each machine's last whole-machine
                        // result in the device-local warm cache, so every Found reader shows it on return.
                        // `parsed` used this Action's own output schema, so it is a Found result.
                        const found = parsed.data as DaemonMcpServersDetectResponse;
                        const directory = typeof input === 'object' && input !== null ? Reflect.get(input, 'directory') : undefined;
                        if (found.ok && !directory) {
                            const { saveFoundWarmCacheEntry } = await import('@/sync/domains/state/warmCachePersistence');
                            saveFoundWarmCacheEntry(account.serverId, account.accountId,
                                { kind: 'mcp_server', machineId, observedAt: Date.now(), result: found });
                        }
                    }
                    return parsed.data;
                },
            })(request);
        } catch (cause) { return projectMcpServerActionFailureV1(cause,
            request.actionId === 'mcp.servers.signIn.start' ? 'host_admission' : undefined); }
        finally { releaseCatalog?.(); subscription.dispose(); cancellation.dispose(); }
    };
    return async request => {
        if (request.actionId !== MCP_SERVER_TOOLS_SET_ACTION_ID_V1) return execute(request);
        const key = serverAccountScopedResourceKey(account.accountLifetime.scope);
        const lock = toolEditLocks.get(key) ?? new AsyncLock();
        toolEditLocks.set(key, lock);
        return lock.inLock(() => execute(request));
    };
}
