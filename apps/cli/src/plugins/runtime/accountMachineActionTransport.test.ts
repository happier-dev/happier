import { once } from 'node:events';
import { resolve } from 'node:path';
import fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { defineContributionProtocol } from '@happier-dev/plugin-sdk/contributions';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { DaemonPluginUiDeclaredResourceWatchOpenRequestSchema, DaemonPluginUiDeclaredResourceWatchNextRequestSchema,
    DaemonPluginUiTargetedContributionsReadRequestSchema, DaemonPluginUiTargetedContributionsReadResponseSchema,
    DaemonPluginTargetedSourceDeclarationV1Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { DaemonPluginStructuredMessageActionExecuteRequestSchema } from '@happier-dev/protocol/plugins/actions/daemonInvocationV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol';
import { readSignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
import { createRpcCallError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { MachineRpcEncryptionModeMismatchError } from '@/session/transport/rpc/machineRpc';
import { markRpcRequestDisposition } from '@happier-dev/sync-client';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { executeAccountPluginAction } from '@/session/actions/executeAccountPluginAction';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { registerAuthoredAccountActionRelease } from './accountPluginActions.testkit';
import { manifest as admittedSourceManifest } from './accountMachineActionIntent.fixture';
import type { WorkflowActionApprovalContext } from '@/daemon/workflows/actionApproval';
import { invokeAccountMachineSourceAction, resolveAccountMachineSourceActionMachine } from './invocation/actions/accountMachineActionTransport';

const { machineRpc } = vi.hoisted(() => ({ machineRpc: vi.fn() }));
vi.mock('@/session/transport/rpc/machineRpc', async importOriginal => ({
    ...await importOriginal<typeof import('@/session/transport/rpc/machineRpc')>(),
    // The exact Machine RPC transport is the external system boundary. Strict
    // producer/consumer schemas and the whole local invocation stay real.
    callExactMachineRpc: machineRpc,
}));
afterEach(() => vi.restoreAllMocks());

it('keeps the selected Machine for a declared optional Session operand that is absent', async () => {
    expect(await resolveAccountMachineSourceActionMachine({ credentials: { token: 'owner', encryption: null, credentialProvenance: 'stored_session' },
        serverUrl: 'http://unused-home.test', machineId: 'selected-machine',
        declaration: { field: 'sessionId', cardinality: 'one' }, input: { entry: 'account-entry' } }))
        .toEqual({ status: 'available', machineId: 'selected-machine' });
});

const inputSchema = defineProtocolObject({ key: defineProtocolString() }, { policy: 'closed' });
const resultSchema = defineProtocolObject({ key: defineProtocolString(), machine: defineProtocolLiteral(true) }, { policy: 'closed' });
const protocol = defineContributionProtocol({ id: 'account-machine-read', version: 1, operations: {
    read: { required: true, input: { kind: 'protocolDefined', schema: inputSchema }, resultSchema,
        action: { surfaces: ['plugin'], dangerLevel: 'safe' } },
} });
const provider = definePlugin({ id: 'acme.account-source-provider', version: '1.0.0', actions: {
    read: { title: 'Read provider', surfaces: ['plugin'], dangerLevel: 'safe', readOnly: true, inputSchema, resultSchema,
        run: async ({ key }) => ({ key, machine: true as const }) },
}, contributesTo: { 'acme.account-actions': { sources: {
    provider: protocol.contribute({ operations: { read: protocol.operations.read.bind('read') } }),
} }, 'acme.account-admitted': { sources: {
    provider: protocol.contribute({ operations: { read: protocol.operations.read.bind('read') } }),
} } } });

it('keeps an admitted Workflow requester on the installed Machine for its nested tracker Action', async () => {
    const machineId = 'selected-machine';
    const workflowRunId = 'admitted-run';
    const requesterWorkAttributionV1 = {
        serverId: 'account-machine', accountId: 'requester', machineId: 'origin-machine',
        installationId: 'origin-installation',
    };
    const actionCaller = { kind: 'workflowRun', runId: workflowRunId,
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } as const;
    const providerResult = { ok: true, result: { key: 'provider-with-workflow-custody', machine: true } };
    const approvalContext: WorkflowActionApprovalContext = {
        surface: 'agent', authority: 'account_automation', runtimeAccountId: 'installed-account',
        actionCaller, serverId: requesterWorkAttributionV1.serverId, requesterWorkAttributionV1,
        executionRunWorkflowRunId: workflowRunId, executionRunTargetMachineId: machineId,
        workflowActionMachineTransport: {
            machineId, workflowRunId,
            invoke: async (method, request, options) => {
                expect(method).toBe(RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE);
                expect(DaemonPluginStructuredMessageActionExecuteRequestSchema.parse(request)).toMatchObject({
                    executionSurface: 'agent', expectedContributorOccurrenceId: 'provider-machine-occurrence',
                });
                expect(options?.localActionContext).toMatchObject({
                    actionCaller, requesterWorkAttributionV1, authority: 'account_automation',
                    runtimeAccountId: 'installed-account', executionRunWorkflowRunId: workflowRunId,
                });
                return providerResult;
            },
        },
    };
    machineRpc.mockResolvedValue({ ok: true, result: { key: 'host-origin', machine: true } });
    const callerManifest = normalizePluginManifestV2(admittedSourceManifest);
    const callerSourceCustody = { kind: 'account_release', pluginId: callerManifest.id, version: callerManifest.version,
        archiveDigestSha256: `sha256:${'a'.repeat(64)}` } as const;
    expect(await invokeAccountMachineSourceAction({
        credentials: { token: 'installed-account', encryption: null, credentialProvenance: 'stored_session' },
        serverUrl: 'http://unused-home.test', machineId, callerManifest,
        callerSourceCustody,
        source: {
            manifest: normalizePluginManifestV2(provider.manifest), occurrenceId: 'provider-machine-occurrence',
            sourceCustody: { kind: 'managed', immutableGenerationId: 'provider-machine-generation', installSource: 'archive' },
        },
        request: {
            action: { pluginId: provider.manifest.id, localId: 'read' }, input: { key: 'provider' },
            surface: 'plugin', originSurface: 'agent', signal: new AbortController().signal, approvalContext,
            caller: { kind: 'plugin', pluginId: callerManifest.id, occurrenceId: 'caller-occurrence', sourceCustody: callerSourceCustody,
                contribution: { id: 'source', qualifiedId: `${callerManifest.id}/actions/source` } },
        },
    })).toEqual({ status: 'executed', value: providerResult.result });
});

it.each([
    { outcome: 'acknowledged', placement: 'selected' },
    { outcome: 'ui', placement: 'selected' },
    { outcome: 'uiAutomation', placement: 'selected' },
    { outcome: 'lostAck', placement: 'selected' },
    { outcome: 'authoredRefusal', placement: 'selected' },
    { outcome: 'notSent', placement: 'selected' },
    { outcome: 'authorizationRefused', placement: 'selected' },
    { outcome: 'modeMismatch', placement: 'selected' },
    { outcome: 'unclassified', placement: 'selected' },
    { outcome: 'declarationRefusal', placement: 'selected' },
    { outcome: 'declarationRefusalTransport', placement: 'selected' },
    { outcome: 'acknowledged', placement: 'session' },
    { outcome: 'acknowledged', placement: 'sessionLookup' },
] as const)('keeps an authored Account aggregate local and preserves its $placement Machine source outcome ($outcome)', async ({ outcome, placement }) => {
    const presentUi = outcome === 'ui' || outcome === 'authoredRefusal';
    const app = fastify();
    const endpoint = 'http://account-machine.test';
    const features = registerAccountHomeHttp(app, { accountId: 'owner', serverId: 'account-machine' });
    if (placement === 'sessionLookup') app.get('/v2/sessions/bound-session', async () => ({ session: {
        id: 'bound-session', seq: 1, createdAt: 1, updatedAt: 1, active: false, activeAt: 1,
        encryptionMode: 'plain', metadata: JSON.stringify({ machineId: 'selected-machine' }), metadataVersion: 1,
        dataEncryptionKey: null, agentState: null, agentStateVersion: 0, responsibleAccountId: null, responsibleAccount: null,
        effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
    } }));
    const { pluginId } = await registerAuthoredAccountActionRelease(app, 'owner', presentUi || outcome === 'uiAutomation' ? { primary: {
        manifest: admittedSourceManifest, projectRoot: resolve(import.meta.dirname, '../../../../../packages/plugin-sdk/fixtures/account-actions'),
        entryPath: resolve(import.meta.dirname, 'accountMachineActionIntent.fixture.ts'),
    } } : {});
    const manifest = normalizePluginManifestV2(provider.manifest);
    const source = DaemonPluginTargetedSourceDeclarationV1Schema.parse({ manifest: { id: manifest.id, contributes: {
        actions: manifest.contributes.actions, pluginContributionPoints: [],
        targetedPluginContributions: manifest.contributes.targetedPluginContributions.filter(entry => entry.target.pluginId === pluginId), ui: { renderers: [] },
    } }, occurrenceId: 'provider-machine-occurrence', sourceCustody: {
        kind: 'managed', immutableGenerationId: 'provider-machine-generation', installSource: 'archive',
    } });
    let providerEffects = 0;
    const requests: Parameters<typeof import('@/session/transport/rpc/machineRpc').callExactMachineRpc>[0][] = [];
    machineRpc.mockImplementation(async (request: Parameters<typeof import('@/session/transport/rpc/machineRpc').callExactMachineRpc>[0]) => {
        requests.push(request);
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) {
            if ((outcome === 'declarationRefusal' || outcome === 'declarationRefusalTransport') && request.request && typeof request.request === 'object'
                && 'sourcePluginId' in request.request) {
                if (outcome === 'declarationRefusalTransport') throw markRpcRequestDisposition(createRpcCallError({
                    error: 'Machine transport unavailable', errorCode: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE }), 'notSent');
                return { status: 'unavailable', code: 'plugin_targeted_contributions_unavailable' };
            }
            // The Machine answers about the plugin it was asked for: the caller's sources, then the chosen source itself.
            const asked = DaemonPluginUiTargetedContributionsReadRequestSchema.parse(request.request).pluginId;
            return DaemonPluginUiTargetedContributionsReadResponseSchema.parse({ status: 'sourceDeclarations', pluginId: asked,
                sourceDeclarations: [asked === pluginId ? source : { ...source, manifest: { ...source.manifest,
                    contributes: { ...source.manifest.contributes, targetedPluginContributions: [] } } }] });
        }
        if (outcome === 'notSent') throw markRpcRequestDisposition(createRpcCallError({
            error: 'Machine transport unavailable', errorCode: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE }), 'notSent');
        if (outcome === 'authorizationRefused') {
            const refusal = readSignedHomeAuthorizationHttpError(403, {
                error: 'credential_scope_denied', authorizationRefusal: 'effect_family',
            });
            if (!refusal) throw new Error('Expected a signed Home authorization refusal');
            throw markRpcRequestDisposition(refusal, 'notSent');
        }
        if (outcome === 'modeMismatch') throw markRpcRequestDisposition(new MachineRpcEncryptionModeMismatchError('selected-machine'), 'notSent');
        if (outcome === 'unclassified') throw markRpcRequestDisposition(new Error('Unclassified preparation failure'), 'notSent');
        providerEffects++;
        if (outcome === 'lostAck') throw new Error('Machine acknowledgement lost after effect');
        if (outcome === 'authoredRefusal') return { ok: false, code: 'credential_unavailable',
            message: 'Reconnect the selected account.', remediation: { kind: 'retry' } };
        return { ok: true, result: { key: 'provider', machine: true } };
    });
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(features));
    try {
        const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`,
            encryption: null, credentialProvenance: 'stored_session' as const };
        const cli = createCliActionExecutorFromCredentials({ credentials, serverId: 'account-machine',
            serverIdentityId: 'account-machine', serverApiUrl: endpoint,
            ...(placement === 'selected' ? { machineId: 'selected-machine' } : {}) });
        const context: ActionExecutorContext = {
            surface: presentUi || outcome === 'uiAutomation' ? 'ui' : 'cli',
            ...(presentUi ? { authority: 'present_user' as const } : outcome === 'uiAutomation' ? { authority: 'account_automation' as const } : {}),
            actionRequestId: '4d13dc15-d859-4c0e-9abe-d561a12894d5',
            runtimeAccountId: 'owner', serverId: 'account-machine', serverIdentityId: 'account-machine',
            ...(placement !== 'selected' ? { defaultSessionId: 'bound-session' } : {}),
            ...(placement === 'session' ? { defaultSessionMachineId: 'selected-machine' } : {}),
        };
        const input = { action: { pluginId, localId: 'source' }, input: { key: 'provider' } };
        const result = presentUi || outcome === 'uiAutomation'
            ? await (async () => {
                const host = { token: credentials.token, credentials, sessionId: 'cli-global', mode: 'plain' as const, ctx: null,
                    serverHttpBaseUrl: endpoint, runtimeActionMachineId: 'selected-machine',
                    serverId: 'account-machine', serverIdentityId: 'account-machine' };
                const { deps } = createCliActionExecutorHarness(host);
                const attempt = await executeAccountPluginAction({ host, deps, actionId: 'action.invoke', input, context });
                if (!attempt.matched) throw new Error('Expected Account Action placement');
                return attempt.result;
            })()
            : await cli.execute('action.invoke', input, context);
        expect(result, JSON.stringify(result)).toMatchObject(outcome === 'notSent' || outcome === 'declarationRefusalTransport'
            ? { ok: false, errorCode: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE }
            : outcome === 'authorizationRefused' ? { ok: false, errorCode: 'action_forbidden' }
            : outcome === 'modeMismatch' ? { ok: false, errorCode: 'machine_content_mode_mismatch' }
            : outcome === 'unclassified' ? { ok: false, errorCode: 'plugin_action_execution_failed' }
            : outcome === 'declarationRefusal' ? { ok: false, errorCode: 'plugin_targeted_contributions_unavailable' }
            : outcome === 'lostAck' ? { ok: false, errorCode: 'plugin_action_outcome_unknown' }
            : outcome === 'authoredRefusal' ? { ok: false, errorCode: 'credential_unavailable',
                details: { name: 'PluginError', remediation: { kind: 'retry' } } }
            : { ok: true, result: { key: 'provider', machine: true } });
        for (const request of requests) {
            expect(request.machineId).toBe('selected-machine');
            expect(request.requireCurrentMachine).toBe(true);
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) {
                const read = DaemonPluginUiTargetedContributionsReadRequestSchema.parse(request.request);
                expect(read.readMode).toBe('sourceDeclarations');
                expect([pluginId, manifest.id]).toContain(read.pluginId);
            } else {
                expect(request.method).toBe(RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE);
                const input = DaemonPluginStructuredMessageActionExecuteRequestSchema.parse(request.request);
                expect(input).toMatchObject({ qualifiedActionId: `${manifest.id}/read`, expectedContributorOccurrenceId: source.occurrenceId,
                    invocation: { kind: 'clientPluginAction', clientActionBinding: { pluginId, contributionLocalId: 'source',
                        sourceCustody: { kind: 'account_release', pluginId } } } });
                expect(input.invocation?.kind === 'clientPluginAction' && input.invocation.clientActionBinding.materializationRef).toBeUndefined();
                expect(input.executionSurface).toBe(presentUi ? 'ui' : 'cli');
                // A press admits only the pressed Action; the receiving Machine decides this child by its own policy.
                expect(input.presentUserIntent).toBeUndefined();
                expect(input.requestId).toBe(context.actionRequestId);
                expect(request.authorityCeiling).toBe(presentUi ? undefined : 'account_automation');
            }
        }
        expect(providerEffects).toBe(['notSent', 'authorizationRefused', 'modeMismatch', 'unclassified', 'declarationRefusal', 'declarationRefusalTransport'].includes(outcome) ? 0 : 1);
    } finally { restore(); await app.close(); }
});

it('reads and watches Collector B when the Account Action defaults to Session A', async () => {
    const app = fastify();
    const endpoint = 'http://account-collector.test';
    const serverId = 'collector-home';
    const features = registerAccountHomeHttp(app, { accountId: 'owner', serverId });
    const { pluginId } = await registerAuthoredAccountActionRelease(app, 'owner', { primary: {
        manifest: admittedSourceManifest, projectRoot: resolve(import.meta.dirname, '../../../../../packages/plugin-sdk/fixtures/account-actions'),
        entryPath: resolve(import.meta.dirname, 'accountMachineActionIntent.fixture.ts'),
    } });
    const manifest = normalizePluginManifestV2(provider.manifest);
    const reads: string[] = [];
    const watches: string[] = [];
    let delivered = false;
    machineRpc.mockImplementation(async (request: Parameters<typeof import('@/session/transport/rpc/machineRpc').callExactMachineRpc>[0]) => {
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) {
            const { pluginId } = DaemonPluginUiTargetedContributionsReadRequestSchema.parse(request.request);
            return DaemonPluginUiTargetedContributionsReadResponseSchema.parse({ status: 'sourceDeclarations', pluginId,
                sourceDeclarations: [{ manifest: { id: manifest.id, contributes: { actions: manifest.contributes.actions,
                    pluginContributionPoints: [], targetedPluginContributions: [], ui: { renderers: [] } } },
                    occurrenceId: `${request.machineId}-provider-occurrence`, sourceCustody: {
                        kind: 'managed', immutableGenerationId: `${request.machineId}-provider-generation`, installSource: 'archive',
                    } }],
            });
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
            const action = DaemonPluginStructuredMessageActionExecuteRequestSchema.parse(request.request);
            expect(action).toMatchObject({ qualifiedActionId: `${manifest.id}/read`, input: { key: 'series' } });
            reads.push(request.machineId);
            return { ok: true, result: { key: request.machineId, machine: true } };
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN) {
            const watch = DaemonPluginUiDeclaredResourceWatchOpenRequestSchema.parse(request.request);
            expect(watch.resource).toMatchObject({ actionRead: { qualifiedActionId: `${manifest.id}/read`,
                input: { key: 'series' }, requiredReadOnly: true } });
            watches.push(request.machineId);
            return request.machineId === 'collector-b' ? { ok: true, subscriptionId: watch.subscriptionId }
                : { ok: false, code: 'not_found', reason: 'not_found' };
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_NEXT) {
            const { subscriptionId } = DaemonPluginUiDeclaredResourceWatchNextRequestSchema.parse(request.request);
            expect(request.machineId).toBe('collector-b');
            if (delivered) {
                await once(request.signal!, 'abort');
                return { ok: true, status: 'idle' };
            }
            delivered = true;
            return { ok: true, status: 'event', event: { version: 1, subscriptionId, kind: 'readInvalidated' } };
        }
        expect(request.method).toBe(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_CLOSE);
        return { ok: true };
    });
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(features));
    try {
        const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`,
            encryption: null, credentialProvenance: 'stored_session' as const };
        const host = { token: credentials.token, credentials, sessionId: 'cli-global', mode: 'plain' as const, ctx: null,
            serverHttpBaseUrl: endpoint, serverId, serverIdentityId: serverId };
        const { deps } = createCliActionExecutorHarness(host);
        const attempt = await executeAccountPluginAction({ host, deps, actionId: 'action.invoke',
            input: { action: { pluginId, localId: 'read-pinned' }, input: { key: 'collector-b' } },
            context: { surface: 'ui', authority: 'account_automation', runtimeAccountId: 'owner', serverId, serverIdentityId: serverId,
                defaultSessionId: 'session-a', defaultSessionMachineId: 'machine-a' } });
        expect(reads).toEqual(['collector-b']);
        expect(watches).toEqual(['collector-b']);
        expect(attempt).toMatchObject({ matched: true, result: { ok: true,
            result: { read: { key: 'collector-b', machine: true }, invalidations: 1 } } });
    } finally { restore(); await app.close(); }
});
