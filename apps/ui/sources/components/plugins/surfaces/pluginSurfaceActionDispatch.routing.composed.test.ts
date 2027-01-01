import {
    CALLER_PLUGIN_ID,
    CLIENT_ACTION_ARTIFACT_GRAPH,
    CLIENT_ACTION_GENERATION,
    CLIENT_ACTION_HOST_ORIGIN,
    CLIENT_ACTION_ORIGIN,
    CLIENT_ACTION_TARGET,
    COMPOSED_SURFACE,
    COMPOSED_TARGETED_CONTRIBUTIONS,
    COMPOSED_TARGETED_OPERATION,
    CONTRIBUTOR_SOURCE_CUSTODY,
    EMPTY_PLUGIN_UI_PROJECTION,
    HOST_ACTION_ID,
    TARGET_SOURCE_CUSTODY,
    accountBrowserRelay,
    answerActionSchemasRead,
    clearPluginAccountAvailabilityProjection,
    clientAccountLifetime,
    clientActionExecutionOrigin,
    clientActionSchemasByQualifiedId,
    createAccountTokenForTests,
    createActionExecutorBoundaryFixture,
    createBoundPluginSurfaceController,
    createCanonicalPluginReactNativeHostApiAdapter,
    createClientActionActivation,
    createClientTargetAction,
    createCurrentUiContextVoiceToolPort,
    createPluginSurfaceActionHostApi,
    createPluginSurfaceContextFixture,
    createPluginSurfaceHostApi,
    daemonRpc,
    dispatchPluginResolvedSemanticCommand,
    dispatchPluginSurfaceAction,
    executeActionRequest,
    executeCurrentUiContextContributedAction,
    getMachineContributionRegistryProjectionRevision,
    getStorage,
    loadDaemonMergedProjectionCacheEntry,
    machinePluginStructuredMessageActionExecute,
    mountedCallerBinding,
    nestedActionConfirmation,
    network,
    newSessionNavigation,
    physicalHostApiCarrier,
    publishClientActionAvailabilityFixture,
    publishManageMachine,
    readPluginAccountAvailability,
    registerCurrentUiContextActionPort,
    replacePluginAccountAvailabilityProjection,
    resolveConfirmedDaemonTargetAction,
    resolveDaemonTargetAction,
    resolveExactClientAction,
    resolvePluginUiClientActionRegistration,
    resolveReasonCopy,
    resolveServerProfileScopeIdForIdentifier,
    rpcHomes,
    setActiveServer,
    surfaceContext,
} from '@/dev/testkit/fixtures/pluginSurfaceActionDispatch';

import { teamMembershipFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { prepareCanvasDiscussionMutationV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import {
    describe,
    expect,
    it,
    onTestFinished,
    vi,
} from 'vitest';
import { act } from 'react-test-renderer';
import * as React from 'react';
import { renderScreen } from '@/dev/testkit';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { DATABASE_PLUGIN_ID_V1, databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import {
    computeSha256HexDigest,
    PluginError,
    isPluginError,
    type JsonValue,
} from '@happier-dev/plugin-sdk';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { parsePluginManifest } from '@happier-dev/plugin-sdk/manifest';
import { PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE, pluginActionDeclarationRequiresConfirmationForInput, pluginActionRequiresPresentUserIntent } from '@happier-dev/protocol/plugins/actions/invocation';
import {
    buildQualifiedPluginContributionKey} from '@happier-dev/protocol/plugins/contribution-key';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import {
    ApprovalRequestV2Schema,
    type ApprovalRequest} from '@happier-dev/protocol/approvals/approvalRequestV1';
import {
    createActionExecutor, createHostReviewedChildPortV1} from '@happier-dev/protocol/actions/actionExecutor';
import {
    decideApprovalRequestTransition} from '@happier-dev/protocol/approvals/approvalRequestTransition';
import {
    DaemonPluginStructuredMessageActionExecuteRequestSchema} from '@happier-dev/protocol/plugins/actions/daemonInvocationV1';
import {
    DaemonPluginStructuredMessageActionExecuteResponseSchema,
    PluginProjectionInstalledPackageV2Schema,
    PluginProjectionV2Schema,
    PluginProjectedActionV2Schema,
    type PluginProjectedActionV2} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import {
    normalizeActionsSettingsV1} from '@happier-dev/protocol/actions/actionSettings';
import {
    PLUGIN_INVOCABLE_ACTION_IDS} from '@happier-dev/protocol/actions/pluginActionSurface';
import {
    PluginJsonValueV2Schema} from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import {
    pluginSourceCustodyV1Equal,
    type PluginSourceCustodyV1,
} from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import {
    type ActionExecutorDeps, type ActionExecutorContext} from '@happier-dev/protocol/actions/executor/types';
import {
    type PluginActionCurrentIntentResult} from '@happier-dev/protocol/plugins/actions/invocation';
import {
    type PluginContributionIdentityV1} from '@happier-dev/protocol/plugins/contribution-identity';
import { getPluginMachineExecutionOriginRef } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import type { ActionExecutionOptions, ActionsService, PluginClientActionHandler } from '@happier-dev/plugin-sdk/actions';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import {
    defineProtocolLiteral,
    defineProtocolObject,
    defineProtocolString,
} from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import {
    PluginUiArtifactsManifestEntryV2Schema,
    PluginUiExecuteActionRequestV1Schema,
    PluginUiOpenNewSessionRequestV1Schema,
    PluginUiJsonValueV1Schema,
    PluginUiTargetedContributionsV1Schema,
    type CurrentUiContextSnapshotV1,
    PluginUiHostApiRequestEnvelopeV1,
    PluginUiJsonValueV1,
} from '@happier-dev/protocol/plugins/ui';
import { projectedActionToDefinition } from '@/components/appShell/currentUiContext/contributedActionDefinition';
import { createPluginUiProjectedActionResolver, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import type { DispatchPluginSurfaceActionInput, PluginSurfaceContributedActionTransport, PluginSurfaceHostActionBinding } from './pluginSurfaceActionDispatch';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { AuthTokenProvenanceSchema } from '@happier-dev/protocol/auth/authToken';
import { createActionOperationRunner } from '../../../../../cli/src/daemon/actionOperations/actionOperationRunner';
import { createActionOperationStore } from '../../../../../cli/src/daemon/actionOperations/actionOperationStore';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { NotificationsNotifyMeResultV1Schema } from '@happier-dev/protocol/account/notifications/notifyMeV1';
import { buildReviewCommentsOutboundMessage } from '@happier-dev/protocol/messages/structured/reviewCommentsInput';
import { resolveSubagentLaunchStructuredSend } from '@happier-dev/protocol/messages/structured/subagentLaunchV1';

const { createPluginSurfaceStoredImageOwner } = await import('./pluginSurfaceStoredImage');

const { getPluginUiEphemeralSharedScope } = await import('./pluginUiEphemeralSharedScope');

const { getCurrentAuth, setCurrentAuth } = await import('@/auth/context/currentAuth');

const { TokenStorage } = await import('@/auth/storage/tokenStorage');

const { readCredentialAuthorityKind } = await import('@/auth/context/credentialAuthority');

const { createEntityDragDropRuntime } = await import('@/components/ui/treeDragDrop/entityDragDropRuntime');

const { createPluginEntityDragDropBinding, executeMountedPluginEntityDropAction, settlePluginEntityDropActionResult } = await import('./entityDragDrop/pluginEntityDragDropBinding');

const { createUiAccountActionTransport } = await import('@/sync/ops/actions/accountActionTransport');

const { markSessionListQueryResultV1 } = await import('@happier-dev/protocol/sessions/awareness/action');

async function readContributedActionWire(machineId: string, options: Parameters<PluginSurfaceContributedActionTransport>[1]) {
    let payload: unknown;
    // Observe the actual serializer at its network boundary, including its issuance fence.
    daemonRpc.mockImplementationOnce(async (request: unknown) => {
        if (!request || typeof request !== 'object' || !('payload' in request)) throw new Error('Expected an RPC payload');
        expect('method' in request && request.method).toBe(RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE);
        payload = request.payload;
        return { ok: true, result: {} };
    });
    expect(await machinePluginStructuredMessageActionExecute(machineId, options)).toMatchObject({ supported: true, result: { ok: true } });
    return DaemonPluginStructuredMessageActionExecuteRequestSchema.parse(payload);
}

const CALLER_MATERIALIZATION = {
    pluginId: CALLER_PLUGIN_ID,
    machineId: 'machine-1',
    materializationId: 'materialization-inspector-current',
} as const;

function mountedActionBinding(input: Readonly<{ machineId?: string }> = {}) {
    return {
        machineId: input.machineId ?? 'machine-1',
    } as const;
}

it('refreshes only the Project checkout named by a successful daemon file write', async () => {
    const [{ createMountedPluginUiPresentationHost }, { createPluginTestkit }, design, { DESIGN_WORK_ARTIFACT_KIND_V1 }] = await Promise.all([
        import('./mountedPluginUiPresentationHost'), import('@happier-dev/plugin-sdk/testing'),
        import('@happier-dev/plugins-design'), import('@happier-dev/plugin-sdk/resources'),
    ]);
    const lifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier(rpcHomes.get('server-client-action')!.id));
    const { serverId } = lifetime.scope;
    const checkout = { id: 'launch-checkout', serverId, machineId: 'launch-machine', rootPath: '/launch', createdAtMs: 1 };
    const neighbor = { ...checkout, id: 'neighbor-checkout', rootPath: '/neighbor' };
    const otherMachine = { ...checkout, id: 'other-machine-checkout', machineId: 'other-machine' };
    const previous = getStorage().getState();
    getStorage().setState({ profileScope: lifetime.scope, projectAccountRows: {
        scope: lifetime.scope, status: 'ready', coverage: 'complete', workspaceRefs: [checkout, neighbor, otherMachine],
        relationships: [], organizations: [], revisionsByPhysicalKey: {},
    } });
    onTestFinished(() => getStorage().setState({ profileScope: previous.profileScope, projectAccountRows: previous.projectAccountRows }));
    const changes: string[] = [];
    for (const workspace of [checkout, neighbor, otherMachine]) {
        const host = createMountedPluginUiPresentationHost(undefined, { automations: {
            accountLifetime: lifetime, target: { kind: 'project', projectKey: workspace.id, checkout: workspace },
            isCurrent: lifetime.isCurrent,
        } });
        const stop = host.subscribeProjectRepositoryCatalog?.({ directory: '.happier/designs', manifest: 'work.json' }, () => changes.push(workspace.id));
        expect(stop).toBeTypeOf('function');
        onTestFinished(() => stop?.());
    }
    const action = { pluginId: design.manifest.id, localId: design.DESIGN_ACTION_IDS.repoCreate };
    const publish = { path: '.happier/designs/launch/work.json', hash: '1'.repeat(64), workspaceId: checkout.id };
    const ref = { kind: 'repo', workspaceId: checkout.id, machineId: checkout.machineId, path: publish.path } as const;
    const actionInput = { ref, title: 'Launch', work: { v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1,
        roots: [], nodes: {}, frames: {}, viewports: [], themeModes: [], assets: [] } };
    let written: Uint8Array | undefined;
    const kit = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
        worktreeEnvironment: { readDotenv: async () => undefined, listDotenv: async () => undefined,
            admitCheckout: async ({ workspaceId, machineId, access }) => {
                if (workspaceId !== checkout.id || machineId !== checkout.machineId || access !== 'write') return undefined;
                return { readFiles: async paths => paths.map(path => path === ref.path ? written : undefined), listDirectory: async () => [],
                    replaceFile: async ({ bytes }) => { written = bytes; return { success: true, hash: computeSha256HexDigest(bytes) }; } };
            } },
    } });
    onTestFinished(() => kit.dispose());
    const settle = (execute: PluginSurfaceContributedActionTransport) =>
        dispatchPluginSurfaceAction({ action, input: actionInput,
            invocationSurface: 'ui', resolveContributedAction: identity => ({ ...resolveDaemonTargetAction(identity),
                scopes: ['global'], dangerLevel: 'writesLocal', readOnly: false }),
            hostAction: { execute: vi.fn(), context: { authority: 'present_user' } },
            requestCurrentIntent: async ({ fingerprint }) => ({ status: 'approved', fingerprint }),
            contributedAction: { machineId: checkout.machineId, serverId, accountLifetime: lifetime, execute } });
    const daemonTransport: PluginSurfaceContributedActionTransport = async () => {
        try {
            const result = await kit.invokeAction(action.localId, actionInput, { surface: 'plugin' });
            return { supported: true, result: { ok: true, result } };
        } catch (error) {
            if (!isPluginError(error)) throw error;
            return { supported: true, result: { ok: false, code: error.code } };
        }
    };
    const reported = (result: { workspaceFileWrite?: typeof publish }): PluginSurfaceContributedActionTransport =>
        async () => ({ supported: true, result: { ok: true, result } });

    const saved = await settle(daemonTransport);
    expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
    expect(await settle(reported({ workspaceFileWrite: { ...publish, workspaceId: neighbor.id } }))).toMatchObject({ ok: true });
    expect(await settle(reported({ workspaceFileWrite: { ...publish, workspaceId: otherMachine.id } }))).toMatchObject({ ok: true });
    expect(await settle(reported({}))).toMatchObject({ ok: true });
    expect(await settle(daemonTransport)).toMatchObject({ ok: false, reason: 'design_repo_folder_taken' });
    expect(changes).toEqual([checkout.id]);
});

it('refreshes the destination Project when an Account copy returns from its runtime Machine', async () => {
    const [{ createMountedPluginUiPresentationHost }, { createPluginTestkit }, design, { DESIGN_WORK_ARTIFACT_KIND_V1 },
        { createExternalActionAccountHttpBoundary }, { publishCommittedAppShellPluginUiProjection }, module] = await Promise.all([
        import('./mountedPluginUiPresentationHost'), import('@happier-dev/plugin-sdk/testing'), import('@happier-dev/plugins-design'),
        import('@happier-dev/plugin-sdk/resources'), import('@/dev/testkit/harness/externalActionAccountHttpBoundary'),
        import('@/components/appShell/plugins/committedPluginUiProjection'), import('@happier-dev/plugins-design/manifest'),
    ]);
    const lifetime = clientAccountLifetime();
    const { serverId, accountId } = lifetime.scope;
    const identity = { pluginId: design.manifest.id, localId: design.DESIGN_ACTION_IDS.copyToRepo };
    const artifact = { serverId, artifactId: 'source' };
    const target = { kind: 'repo', machineId: 'checkout-machine', workspaceId: 'destination', path: '.happier/designs/copied/work.json' } as const;
    const checkout = { id: target.workspaceId, serverId, machineId: target.machineId, rootPath: '/destination', createdAtMs: 1 };
    const other = { ...checkout, id: 'neighbor', rootPath: '/neighbor' };
    const previous = getStorage().getState();
    getStorage().setState({ profileScope: lifetime.scope, projectAccountRows: {
        scope: lifetime.scope, status: 'ready', coverage: 'complete', workspaceRefs: [checkout, other],
        relationships: [], organizations: [], revisionsByPhysicalKey: {},
    } });
    onTestFinished(() => getStorage().setState({ profileScope: previous.profileScope, projectAccountRows: previous.projectAccountRows }));
    const changes: string[] = [];
    for (const workspace of [checkout, other]) {
        const host = createMountedPluginUiPresentationHost(undefined, { automations: {
            accountLifetime: lifetime, target: { kind: 'project', projectKey: workspace.id, checkout: workspace },
            isCurrent: lifetime.isCurrent,
        } });
        const stop = host.subscribeProjectRepositoryCatalog?.({ directory: '.happier/designs', manifest: 'work.json' }, () => changes.push(workspace.id));
        expect(stop).toBeTypeOf('function');
        onTestFinished(() => stop?.());
    }
    let bytes: Uint8Array | undefined;
    const emptyWork = { v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: [], nodes: {}, frames: {}, viewports: [], themeModes: [], assets: [] };
    const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
        actions: { async execute() { return { artifact: { artifactId: artifact.artifactId, revision: { headerVersion: 1, bodyVersion: 1 },
            header: { kind: emptyWork.kind, title: 'Source' }, body: JSON.stringify(emptyWork) } }; } } as ActionsService,
        worktreeEnvironment: { readDotenv: async () => undefined, listDotenv: async () => undefined,
            admitCheckout: async ({ machineId, workspaceId, access }) => {
                if (machineId !== target.machineId || workspaceId !== target.workspaceId || access !== 'write') return;
                return { readFiles: async paths => paths.map(path => path === target.path ? bytes : undefined), listDirectory: async () => [],
                    replaceFile: async request => { bytes = request.bytes; return { success: true, hash: computeSha256HexDigest(bytes) }; } };
            } },
    } });
    const account = await createPluginTestkit({ manifest: design.manifest, module, services: {
        actions: { async execute(id: string | { localId: string }, input: JsonValue, options?: ActionExecutionOptions) {
            expect(id).toEqual({ pluginId: identity.pluginId, localId: design.DESIGN_ACTION_IDS.repoCreate });
            expect(options?.machineId).toBe(target.machineId);
            return daemon.invokeAction(design.DESIGN_ACTION_IDS.repoCreate, input, { surface: 'plugin', requesterAccount: { accountId } });
        } } as ActionsService,
    } });
    onTestFinished(async () => { await account.dispose(); await daemon.dispose(); lifetime.retire(); });
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://server-client-action',
        serverIdentityId: 'srv_client_action', accountId, machineId: CLIENT_ACTION_HOST_ORIGIN.machineId,
        actionId: 'action.invoke', tokenEpoch: 0, execute: async () => account.invokeAction(identity.localId,
            { ref: artifact, target }, { surface: 'ui', accountScope: lifetime.scope }) });
    const action = { ...createClientTargetAction({ identity, accountPlacement: true, dangerLevel: 'writesRemote' }),
        placementBindings: ['commandPalette'] as const,
        hostOrigin: { ...CLIENT_ACTION_HOST_ORIGIN, executionOrigin: clientActionExecutionOrigin(identity.pluginId) } };
    const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1, actionsById: {
        [buildQualifiedPluginContributionKey(identity)]: action,
    }, installedPackagesById: { [identity.pluginId]: PluginProjectionInstalledPackageV2Schema.parse({
        id: identity.pluginId, displayName: 'Design', version: '1.2.3', enabled: true, source: { kind: 'localPath', locator: identity.pluginId },
    }) } };
    const release = publishCommittedAppShellPluginUiProjection(() => projection);
    accountBrowserRelay.enabled = true;
    onTestFinished(() => { release(); accountBrowserRelay.enabled = false; });
    network.setHttpResponder(async (url, init) => await boundary.handle(new URL(String(url)), init)
        ?? createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init));
    const port = createCurrentUiContextVoiceToolPort({ invocationSurface: 'ui', readProjection: () => projection,
        readNavigationBinding: () => null,
        reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
        hostAction: { execute: async () => { throw new Error('No local Action effect'); },
            context: { serverId, expectedAccountId: accountId, runtimeAccountId: accountId, surface: 'ui', authority: 'present_user',
                externalActionTarget: { kind: 'machine', machineId: boundary.machine.id } } },
    });
    const outcome = await port.invokeAction!({ action: identity, input: { ref: artifact, target }, signal: new AbortController().signal });
    expect(outcome, JSON.stringify(outcome)).toMatchObject({
        ok: true, result: { ref: target, workspaceFileWrite: { workspaceId: target.workspaceId, path: target.path } },
    });
    expect(bytes).toBeDefined();
    expect(changes).toEqual([target.workspaceId]);
});

it.each(['selected', 'unissued', 'other Account lifetime', 'inactive mount'] as const)(
    'lists computer targets only for the mounted UI’s issued invocation Session (%s)', async (selection) => {
        const lifetime = clientAccountLifetime('window-home');
        const pluginId = 'happier.design';
        const surface = surfaceContext(pluginId);
        const sessionAddress = { serverId: lifetime.scope.serverId, sessionId: 'selected-session' };
        const machineId = 'selected-machine';
        const listAction = 'computer.targets.list';
        const listing = {
            targets: [{ target: { kind: 'window', displayId: 'display', pid: 7, windowId: 42 }, title: 'Preview fixture' }],
            grants: { capture: 'granted', input: 'denied' },
        } as const;
        const transport = vi.fn<NonNullable<ActionExecutorDeps['runtimeActionExecute']>>(async () => listing);
        const { createComputerRuntimeActionExecutor } = await import('@/sync/domains/computer/actions/runtimeActionExecutor');
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            sessionList: async () => ({ sessions: [{ id: sessionAddress.sessionId, serverId: sessionAddress.serverId,
                machineId, updatedAt: 1, active: false, presence: null }], nextCursor: null, hasNext: false }),
            runtimeActionExecute: createComputerRuntimeActionExecutor({ executeAgentAction: transport, fallback: transport }),
        }));
        const apiFor = (actionLifetime: ActiveServerAccountScopeLifetime) => {
            const api = createPluginSurfaceActionHostApi({ surfaceContext: surface, callerBinding: mountedCallerBinding({ pluginId }),
                callerSourceCustody: TARGET_SOURCE_CUSTODY, actionAccountLifetime: actionLifetime,
                hostAction: { execute: executor.execute, context: {
                    serverId: actionLifetime.scope.serverId, runtimeAccountId: actionLifetime.scope.accountId,
                    defaultSessionId: 'ambient-session', authority: 'present_user',
                    actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [listAction]: ['plugin'] } }),
                } },
            });
            onTestFinished(() => api.dispose?.());
            return api;
        };
        const mounted = { activeHostedWebUi: true } as const;
        const listApi = apiFor(lifetime);
        expect(await listApi.handleRequest({ ...executeActionRequest({ action: 'session.list', input: {} }), surface }, mounted))
            .toMatchObject({ sessions: [{ id: sessionAddress.sessionId, machineId }] });
        const actionLifetime = selection === 'other Account lifetime'
            ? { ...lifetime, scope: { ...lifetime.scope, accountId: 'other-account' } } : lifetime;
        const actionApi = actionLifetime === lifetime ? listApi : apiFor(actionLifetime);
        const address = selection === 'unissued' ? { ...sessionAddress, sessionId: 'unissued-session' } : sessionAddress;
        const result = await actionApi.handleRequest({ ...executeActionRequest({ action: listAction,
            input: { machineId }, sessionAddress: address }), surface }, selection === 'inactive mount' ? undefined : mounted);
        if (selection === 'selected') {
            expect(result).toEqual(listing);
            expect(transport).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ actionId: listAction, input: { machineId },
                context: expect.objectContaining({ serverId: sessionAddress.serverId, defaultSessionId: sessionAddress.sessionId,
                    authority: 'account_automation', actionCaller: expect.objectContaining({ kind: 'plugin', pluginId }),
                    externalActionTarget: { kind: 'machine', machineId } }),
            }));
        } else {
            expect(result).toMatchObject({ code: 'invalid_payload', diagnostics: ['session_address_unsupported'] });
            expect(transport).not.toHaveBeenCalled();
        }
    },
);

it.each([
    { active: true, explicitAsk: false, writes: true },
    { active: false, explicitAsk: false, writes: false },
    { active: true, explicitAsk: true, writes: false },
    // Its owner, not the person, decides what a page from another computer sends.
    { active: true, explicitAsk: false, elsewhere: true, writes: false },
])('settles an anchored Studio comment through Home (active=$active, Ask=$explicitAsk, elsewhere=$elsewhere)', async ({ active, explicitAsk, elsewhere, writes }) => {
    const lifetime = clientAccountLifetime('comment-home');
    const pluginId = 'happier.design';
    const surface = surfaceContext(pluginId);
    const action = prepareCanvasDiscussionMutationV1({
        target: { v: 1, ref: { serverId: lifetime.scope.serverId, artifactId: 'work' },
            baseRevision: { headerVersion: 1, bodyVersion: 1 }, frameId: 'pricing', frameRevision: 1, nodeId: 'heading' },
        localId: 'comment-local', content: { v: 1, parts: [{ t: 'text', text: 'Raise contrast here.' }] },
    }, lifetime.scope.serverId);
    const actions = explicitAsk ? { [action.actionId]: { approvalRequiredSurfaces: ['ui'] } } : {};
    const discussionAction = vi.fn(async () => ({ ok: false as const, errorCode: 'discussion_not_found' }));
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'comment-approval' }));
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({ discussionAction, approvalsCreate }));
    const api = createPluginSurfaceActionHostApi({ surfaceContext: surface, callerBinding: mountedCallerBinding({ pluginId }),
        callerSourceCustody: TARGET_SOURCE_CUSTODY, actionAccountLifetime: lifetime,
        ...(elsewhere ? {} : { callerPageOrigin: { kind: 'account' as const } }),
        hostAction: { execute: executor.execute, context: {
            serverId: lifetime.scope.serverId, runtimeAccountId: lifetime.scope.accountId,
            authority: 'present_user', actionsSettings: normalizeActionsSettingsV1({ v: 1, actions }),
        } },
    });
    onTestFinished(() => { api.dispose?.(); lifetime.retire(); });
    const result = await api.handleRequest({ ...executeActionRequest({ action: action.actionId, input: action.input }), surface },
        active ? { activeHostedWebUi: true } : undefined);
    if (writes) {
        expect(discussionAction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ actionId: action.actionId,
            input: action.input, context: expect.objectContaining({ surface: 'plugin', authority: 'account_automation' }) }));
        expect(approvalsCreate).not.toHaveBeenCalled();
    } else {
        expect(result).toMatchObject({ kind: 'approval_request_created', artifactId: 'comment-approval' });
        expect(discussionAction).not.toHaveBeenCalled();
    }
});

it.each([
    { press: 'the open page', mounted: true, settings: {}, reaches: 'as the person' },
    { press: 'a page that is not open', mounted: false, settings: {}, reaches: 'after an Ask' },
    { press: 'the open page of someone who wants to be asked', mounted: true, settings: { approvalRequiredSurfaces: ['ui'] }, reaches: 'after an Ask' },
    // A waiver answers the Ask, but it does not make an automated caller the person.
    { press: 'a waived automated call', mounted: false, settings: 'waived', reaches: 'as automation' },
] as const)('sends who may write to a bot’s address from a native page ($press)', async ({ mounted, settings, reaches }) => {
    const { createPluginWebhookEndpointHttpActionExecutor } = await import('@/sync/api/plugins/webhooks/endpointActions');
    const lifetime = clientAccountLifetime('webhook-home');
    const pluginId = 'happier.channels';
    const surface = surfaceContext(pluginId);
    const action = 'plugin.webhook.endpoint.routingPolicy.update';
    const webhookEndpointId = 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA';
    const answer = { webhookEndpointId, revision: 2, routingPolicy: { kind: 'telegramSenderPairingV1' } };
    const request = vi.fn(async (_path: string, _init?: RequestInit) => new Response(JSON.stringify(answer), { status: 200 }));
    const send = createPluginWebhookEndpointHttpActionExecutor({ request: request as never });
    let ask: ApprovalRequest | null = null;
    const approvalsCreate = vi.fn(async (input: { request: ApprovalRequest }) => { ask = input.request; return { artifactId: 'pairing-approval' }; });
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({ approvalsCreate,
        approvalsGet: async () => ask, approvalsUpdate: async input => { ask = input.request; return { ok: true }; },
        isApprovalExecutionOriginCurrent: async () => true,
        pluginWebhookAction: ({ actionId, input, ...options }) => send(actionId as never, input, options) }));
    const api = createPluginSurfaceActionHostApi({ surfaceContext: surface, callerBinding: mountedCallerBinding({ pluginId }), callerPageOrigin: { kind: 'account' },
        callerSourceCustody: TARGET_SOURCE_CUSTODY, actionAccountLifetime: lifetime,
        hostAction: { execute: executor.execute, context: {
            serverId: lifetime.scope.serverId, runtimeAccountId: lifetime.scope.accountId, authority: 'present_user',
            actionsSettings: normalizeActionsSettingsV1({ v: 1, ...(settings === 'waived'
                ? { approvalWaivedSurfaces: { [action]: ['plugin'] } } : { actions: { [action]: settings } }) }),
        } },
    });
    onTestFinished(() => { api.dispose?.(); lifetime.retire(); });
    const pairing = { kind: 'offerCode', codeDigest: 'A'.repeat(43), expiresAtMs: 1 } as const;
    const result = await api.handleRequest({ ...executeActionRequest({ action, input: { webhookEndpointId, pairing } }), surface },
        mounted ? { activeMountedUi: true } : undefined);
    if (reaches === 'after an Ask') {
        expect(result).toMatchObject({ kind: 'approval_request_created', artifactId: 'pairing-approval' });
        expect(request).not.toHaveBeenCalled();
        // The person's yes sends the same step to the Home as their own.
        const decided = await executor.execute('approval.request.decide', { artifactId: 'pairing-approval', decision: 'approve' },
            { surface: 'ui', authority: 'present_user', serverId: lifetime.scope.serverId, runtimeAccountId: lifetime.scope.accountId });
        expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'executed' } });
        expect(new Headers(request.mock.calls[0]![1]!.headers).get('x-happier-authority-ceiling')).toBeNull();
        return;
    }
    expect(result).toEqual(answer);
    expect(approvalsCreate).not.toHaveBeenCalled();
    expect(new Headers(request.mock.calls[0]![1]!.headers).get('x-happier-authority-ceiling'))
        .toBe(reaches === 'as automation' ? 'account_automation' : null);
});

it.each([
    { press: 'the open page', mounted: true, decision: 'approve' },
    { press: 'the open page', mounted: true, decision: 'reject' },
    { press: 'a page that is not open', mounted: false, decision: 'approve' },
] as const)('gives a new webhook address back to the person who wants to be asked ($press, $decision)', async ({ mounted, decision }) => {
    const { createPluginWebhookEndpointHttpActionExecutor } = await import('@/sync/api/plugins/webhooks/endpointActions');
    const { createBlockingApprovalCoordinator } = await import('@happier-dev/protocol/actions/blockingApprovalCoordinator');
    const lifetime = clientAccountLifetime('webhook-home');
    const pluginId = 'happier.channels';
    const surface = surfaceContext(pluginId);
    const action = 'plugin.webhook.endpoint.ensure';
    const created = { webhookEndpointId: 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA', revision: 1, readiness: 'providerConfirmationRequired',
        publicUrl: 'https://home.example.test/v1/plugins/webhooks/wh_ep_AAAAAAAAAAAAAAAAAAAAAA', oneTimeGeneratedSecret: 'shown-once' };
    const request = vi.fn(async (_path: string, _init?: RequestInit) => new Response(JSON.stringify(created), { status: 200 }));
    const send = createPluginWebhookEndpointHttpActionExecutor({ request: request as never });
    const coordinator = createBlockingApprovalCoordinator();
    let ask: ApprovalRequest | null = null;
    const asked = Promise.withResolvers<void>();
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({
        approvalsCreate: async input => { ask = input.request; asked.resolve(); return { artifactId: 'address-approval' }; },
        approvalsGet: async () => ask, approvalsUpdate: async input => { ask = input.request; return { ok: true }; },
        isApprovalExecutionOriginCurrent: async () => true,
        approvalsWaitForDecision: async input => await coordinator.waitForDecision({ ...input, readRequest: async () => ask }) as never,
        approvalsResolveBlockingDecision: async input => await coordinator.resolveBlockingDecision(input),
        pluginWebhookAction: ({ actionId, input, ...options }) => send(actionId as never, input, options) }));
    const api = createPluginSurfaceActionHostApi({ surfaceContext: surface, callerBinding: mountedCallerBinding({ pluginId }), callerPageOrigin: { kind: 'account' },
        callerSourceCustody: TARGET_SOURCE_CUSTODY, actionAccountLifetime: lifetime,
        hostAction: { execute: executor.execute, context: {
            serverId: lifetime.scope.serverId, runtimeAccountId: lifetime.scope.accountId, authority: 'present_user',
            actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: { [action]: { approvalRequiredSurfaces: ['ui'] } } }),
        } },
    });
    onTestFinished(() => { api.dispose?.(); lifetime.retire(); });
    const press = api.handleRequest({ ...executeActionRequest({ action, input: {
        webhookContribution: { pluginId: 'happier.channel.telegram', localId: 'updates' },
        targetMaterialization: { machineId: 'machine-1', materializationId: 'materialization-1', pluginId: 'happier.channel.telegram' },
        sourceInstanceId: 'channel:telegram:primary', setup: { kind: 'accountEndpointV1', credential: 'serverGenerated' },
        idempotencyKey: 'ensure-telegram-primary-0001',
    } }), surface }, mounted ? { activeMountedUi: true } : undefined);
    await Promise.race([asked.promise, press.then(result => { throw new Error(JSON.stringify(result)); })]);
    if (!mounted) {
        // Nobody is at that page to receive the one-time secret; the person deciding the Ask gets it instead.
        expect(await press).toMatchObject({ kind: 'approval_request_created', artifactId: 'address-approval' });
        return;
    }
    expect(request).not.toHaveBeenCalled();
    const decided = await executor.execute('approval.request.decide', { artifactId: 'address-approval', decision },
        { surface: 'ui', authority: 'present_user', serverId: lifetime.scope.serverId, runtimeAccountId: lifetime.scope.accountId });
    expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true });
    if (decision === 'reject') {
        expect(await press).toMatchObject({ code: 'approval_rejected' });
        expect(request).not.toHaveBeenCalled();
        return;
    }
    expect(await press).toEqual(created);
    expect(request).toHaveBeenCalledOnce();
    // The stored Ask names the address without its secret parts.
    expect(JSON.stringify(ask)).not.toContain('shown-once');
    expect(JSON.stringify(ask)).not.toContain(created.publicUrl);
});

it.each([[true, true, true], [false, true, true], [true, false, true], [true, true, false]])('sends a hosted card’s feedback as the person who pressed Send (active=%s, own Home=%s, own page=%s)', async (active, ownHome, ownPage) => {
    const lifetime = clientAccountLifetime('feedback-home');
    const pluginId = 'happier.design';
    const surface = surfaceContext(pluginId);
    const presses: unknown[] = [];
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({
        resolveSessionReference: async ({ sessionId }) => ({ kind: 'unique', address: { sessionId: sessionId!, serverId: lifetime.scope.serverId } }),
        sessionSendMessage: async request => {
            presses.push(request.context?.presentUserSessionSend);
            return { status: 'accepted', localId: 'feedback' };
        },
    }));
    const api = createPluginSurfaceActionHostApi({ surfaceContext: surface, callerBinding: mountedCallerBinding({ pluginId }),
        callerSourceCustody: TARGET_SOURCE_CUSTODY, actionAccountLifetime: lifetime,
        ...(ownPage ? { callerPageOrigin: { kind: 'account' as const } } : {}),
        hostAction: { execute: executor.execute, context: {
            serverId: lifetime.scope.serverId, runtimeAccountId: lifetime.scope.accountId, authority: 'present_user',
            actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'session.input.handoff': ['plugin'], 'session.message.send': ['plugin'] } }),
        } },
    });
    onTestFinished(() => { api.dispose?.(); lifetime.retire(); });
    const result = await api.handleRequest({ ...executeActionRequest({ action: 'session.input.handoff', input: {
        v: 1, sessionChoice: { kind: 'existing', session: { selector: 'sessions',
            addresses: [{ serverId: ownHome ? lifetime.scope.serverId : 'another-home', sessionId: 'card-session' }] } }, delivery: 'send',
        input: { text: 'Shorten this label' }, idempotencyKey: 'card-feedback',
    } }), surface }, active ? { activeHostedWebUi: true } : undefined);
    expect(presses, JSON.stringify(result)).toEqual([active && ownHome && ownPage ? 'card-session' : undefined]);
});

describe('client Action declared SessionTarget admission', () => {
    it.each([
        ['global daemon', false], ['Session daemon', false], ['global client', false], ['global account', false],
        ['global client', true], ['global account', true],
    ] as const)(
        'creates a private-input request before executable validation for a confidential %s Action (registration Home=%s)', async (placement, useRegistrationHome) => {
        const sessionScoped = placement === 'Session daemon';
        const inputSchema = { type: 'object', properties: { token: { type: 'string' },
            ...(sessionScoped ? { sessionId: { type: 'string' } } : {}) },
            required: ['token', ...(sessionScoped ? ['sessionId'] : [])], additionalProperties: false };
        const accountLifetime = clientAccountLifetime();
        const activation = createClientActionActivation({ accountLifetime,
            accountPlacement: placement === 'global account', dangerLevel: 'writesRemote', inputSchema,
            inputHints: { fields: [{ path: 'token', title: 'Token', widget: 'secret', required: true }] },
            ...(sessionScoped ? { sessionTarget: { field: 'sessionId', cardinality: 'one' } } : {}),
        });
        const action = placement.endsWith('daemon')
            ? { ...activation.action, execution: { target: 'daemon' as const } } : activation.action;
        const identity = { pluginId: action.pluginId, localId: action.id };
        let mountServerId = 'server-client-action';
        if (useRegistrationHome) {
            expect((await activation.composition.reconcile([activation.activation])).map(attempt => attempt.result))
                .toEqual([{ ok: true }]);
            const terminalToken = `header.${Buffer.from(JSON.stringify({ sub: 'test-account', tokenEpoch: 0,
                provenance: AuthTokenProvenanceSchema.parse({ v: 1, kind: 'terminal', authority: 'account_automation' }),
            })).toString('base64url')}.signature`;
            const mountHome = await network.addHome('https://confidential-mount.example.test', 'test-account', {
                credentials: { token: terminalToken },
            });
            mountServerId = mountHome.id;
        }
        const requests: ApprovalRequest[] = [];
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            listContributedActionDefinitions: () => [projectedActionToDefinition(action, activation.projection)],
            approvalsCreate: async ({ request }) => {
                requests.push(ApprovalRequestV2Schema.parse(request));
                return { artifactId: 'confidential-input-request' };
            },
            resolveSessionReference: async ({ sessionId }) => ({ kind: 'unique', address: {
                serverId: 'server-client-action', sessionId: sessionId! } }),
        }));
        nestedActionConfirmation.onShow = approve => approve();
        try {
            const outcome = await dispatchPluginSurfaceAction({ action: identity,
                input: sessionScoped ? { sessionId: 'selected-session' } : {},
                invocationSurface: 'ui', pluginUiProjection: activation.projection,
                clientAction: {},
                ...(placement === 'global daemon' ? {
                    callerPluginId: CALLER_PLUGIN_ID, callerContributionLocalId: 'inspector-app',
                    callerBinding: mountedCallerBinding({ machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId }),
                    callerSourceCustody: TARGET_SOURCE_CUSTODY,
                } : {}),
                resolveContributedAction: resolveExactClientAction(action),
                contributedAction: { serverId: mountServerId, machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId,
                    // The daemon transport is the system boundary. Its real schema parser
                    // reproduces the registry's refusal before any plugin effect can run.
                    execute: async (_machineId, options) => {
                        const { createPluginActionInvocation } = await import('@happier-dev/protocol/plugins/actions/invocation');
                        const invocation = createPluginActionInvocation({ ...identity, declaration: action, inputSchema,
                            occurrenceSignal: new AbortController().signal, isCurrent: () => true });
                        const prepared = invocation.prepare(options.input);
                        if (prepared.kind !== 'settled') throw new Error('Private input must be requested before dispatch');
                        return { supported: true, result: prepared.result };
                    } },
                hostAction: { execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: {
                    serverId: mountServerId, runtimeAccountId: 'test-account',
                    ...(useRegistrationHome ? {} : { authority: 'present_user' as const }),
                    defaultSessionMachineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId,
                    actionRequestId: 'confidential-input-request', actionCaller: { kind: 'host' },
                } },
            });
            expect(outcome).toEqual({ ok: true, result: { kind: 'approval_request_created',
                artifactId: 'confidential-input-request', actionId: 'action.invoke' } });
            expect(requests).toHaveLength(1);
            expect(requests[0]).toMatchObject({ status: 'open', actionId: 'action.invoke',
                executionOriginV1: { authority: placement === 'global daemon' ? 'account_automation' : 'present_user' },
                actionArgs: { action: identity, input: sessionScoped ? { sessionId: 'selected-session' } : {} },
                preview: { confidentialInputs: { kind: 'action_inputs', paths: ['input.token'] } } });
            expect(requests[0]!.actionArgs).not.toHaveProperty('input.token');
        } finally { nestedActionConfirmation.onShow = null; await activation.composition.unload(); accountLifetime.retire(); }
    });

    it.each(['sameAccount', 'foreignAccount', 'retiredCapture'] as const)(
        'fences raw mounted exact Session addresses to the captured Account (%s)', async mode => {
        await import('@/sync/syncEngine');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const { createPlainSessionCurrentProjectionRecordFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { createSessionMetadataHttpBoundary } = await import('@/dev/testkit/harness/sessionMetadataHttpBoundary');
        const { buildSessionTurnsProjectionV1 } = await import('@happier-dev/protocol/sessions/turns/sessionTurnV1');
        const accountLifetime = clientAccountLifetime();
        const originHome = rpcHomes.get('server-client-action')!.id;
        await publishManageMachine(accountLifetime.scope);
        const targetHome = mode === 'foreignAccount'
            ? (await network.addHome('https://raw-address-foreign-account', 'another-account')).id
            : rpcHomes.get('server-wire')!.id;
        const opened: Array<{ sessionId: string; serverId?: string }> = [];
        let sessionReads = 0;
        const displayWarnings = vi.spyOn(console, 'warn');
        onTestFinished(() => displayWarnings.mockRestore());
        const execute = createFrontDoorActionExecute(createDefaultActionExecutor({
            openSession: (sessionId, options) => { opened.push({ sessionId, serverId: options?.serverId }); },
        }));
        // The Home persistence boundary also answers the owner display-maintenance tuple PATCH.
        const persisted = createSessionMetadataHttpBoundary(() => ({}));
        persisted.replaceSession('reviewed', createPlainSessionCurrentProjectionRecordFixture({ id: 'reviewed' }));
        network.setHttpResponder(async (url, init) => {
            const parsedUrl = new URL(String(url));
            if (mode === 'retiredCapture' && parsedUrl.origin === rpcHomes.get('server-wire')!.serverUrl) accountLifetime.retire();
            if (parsedUrl.pathname === '/v2/sessions/reviewed') {
                if ((init?.method ?? 'GET') === 'GET') sessionReads += 1;
                // End a regressed continuation at the network boundary so the
                // count assertion reports the loop instead of a test timeout.
                if (sessionReads > 4) accountLifetime.retire();
                return persisted.handle(parsedUrl, init)!;
            }
            if (parsedUrl.pathname === '/v1/sessions/reviewed/turns') {
                return Response.json(buildSessionTurnsProjectionV1({ sessionId: 'reviewed', updatedAt: 1, turns: [] }));
            }
            return createEmptyAccountBootstrapHttpResponse(parsedUrl.pathname, init);
        });
        const controller = createBoundPluginSurfaceController({ facts: {
            ...surfaceContext(), serverId: originHome, accountLifetime,
            machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId,
            executionOrigin: CLIENT_ACTION_ORIGIN, occurrenceId: 'raw-address-mount',
            interactionEnabled: true, daemonInteractionEnabled: true,
        }, binding: { executeHostAction: execute } });
        try {
            const outcome = await Promise.resolve(controller.hostApi.handleRequest(executeActionRequest({ action: 'session.open',
                input: { sessionId: 'reviewed' }, sessionAddress: { serverId: targetHome, sessionId: 'reviewed' } })))
                .then(value => ({ kind: 'value' as const, value }), error => ({ kind: 'error' as const, error }));
            if (mode === 'retiredCapture' && outcome.kind === 'error') {
                expect(outcome.error).toMatchObject({ name: 'AbortError' });
                expect(opened).toEqual([]);
                return;
            }
            expect(outcome.kind).toBe('value');
            if (outcome.kind !== 'value') throw outcome.error;
            const result = outcome.value;
            if (mode === 'sameAccount') {
                expect(sessionReads).toBe(1);
                expect(result, JSON.stringify(result)).toMatchObject({ status: 'opened', sessionId: 'reviewed', serverId: targetHome });
                expect(opened).toEqual([{ sessionId: 'reviewed', serverId: targetHome }]);
                const readsAtIdle = sessionReads;
                displayWarnings.mockClear();
                await new Promise(resolve => setTimeout(resolve, 0));
                expect(sessionReads).toBe(readsAtIdle);
                expect(displayWarnings.mock.calls.filter(([message]) => String(message).includes('[SessionDisplay]'))).toHaveLength(0);
            } else {
                expect(result, JSON.stringify(result)).toMatchObject(mode === 'foreignAccount'
                    ? { code: 'action_account_scope_changed', diagnostics: ['action_account_scope_changed'] }
                    : { code: 'stale_surface', diagnostics: ['plugin_surface_retired'] });
                expect(opened).toEqual([]);
            }
        } finally { controller.dispose(); accountLifetime.retire(); }
    });

    it.each(['sameHome', 'crossHome', 'foreignAccount', 'cancelled', 'mismatch', 'unsupported', 'contributed', 'account', 'scopeAnchor', 'scopeHome', 'missingAnchor', 'retiredCapture'] as const)(
        'binds exact Session Action addresses through real registered callers and Account capture (%s)', async mode => {
        await import('@/sync/syncEngine');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const { createSessionFixture, createPlainSessionByIdResponseFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { buildSessionTurnsProjectionV1 } = await import('@happier-dev/protocol/sessions/turns/sessionTurnV1');
        const accountLifetime = clientAccountLifetime();
        const originHome = rpcHomes.get('server-client-action')!.id;
        const targetHome = mode === 'sameHome' || mode === 'scopeAnchor' ? originHome : mode === 'foreignAccount'
            ? (await network.addHome('https://address-foreign-account', 'another-account')).id : rpcHomes.get('server-wire')!.id;
        const opened: Array<{ sessionId: string; serverId?: string }> = [];
        const execute = createFrontDoorActionExecute(createDefaultActionExecutor({
            openSession: (sessionId, options) => { opened.push({ sessionId, serverId: options?.serverId }); },
        }));
        const cancellation = new AbortController();
        network.setHttpResponder(async (url, init) => {
            const parsedUrl = new URL(String(url));
            if (mode === 'retiredCapture' && parsedUrl.origin === rpcHomes.get('server-wire')!.serverUrl) accountLifetime.retire();
            if (parsedUrl.pathname === '/v2/sessions/reviewed') {
                return Response.json(createPlainSessionByIdResponseFixture(createSessionFixture({ id: 'reviewed' })));
            }
            if (parsedUrl.pathname === '/v1/sessions/reviewed/turns') {
                return Response.json(buildSessionTurnsProjectionV1({ sessionId: 'reviewed', updatedAt: 1, turns: [] }));
            }
            return createEmptyAccountBootstrapHttpResponse(parsedUrl.pathname, init);
        });
        const options = { sessionAddress: { serverId: targetHome, sessionId: 'reviewed' } };
        const action = mode === 'contributed' ? { pluginId: CALLER_PLUGIN_ID, localId: 'not-a-host-action' }
            : mode === 'unsupported' ? 'plugins.list' : 'session.open';
        const value = mode === 'unsupported' ? {} : { sessionId: mode === 'mismatch' ? 'other-session' : 'reviewed' };
        const activation = createClientActionActivation({ accountPlacement: mode === 'account', accountLifetime,
            ...(mode === 'account' ? { accountHandler: (_input, context) =>
                context.services.actions.execute('session.open', { sessionId: 'reviewed' }, options) }
                : { handler: (_input, context) => context.ui.executeAction(action, value, options) }),
        });
        try {
            await activation.composition.reconcile([activation.activation]);
            if (mode === 'cancelled') cancellation.abort();
            const result = await dispatchPluginSurfaceAction({ action: { pluginId: activation.action.pluginId, localId: activation.action.id },
                clientAction: {}, resolveContributedAction: resolveExactClientAction(activation.action), signal: cancellation.signal,
                hostAction: { execute, context: { serverId: originHome,
                    ...(mode === 'missingAnchor' ? {} : { defaultSessionId: mode === 'scopeHome' ? 'reviewed' : 'unrelated-session' }),
                    ...(mode === 'scopeAnchor' || mode === 'scopeHome' || mode === 'missingAnchor' ? { sessionListAccess: 'current_session' as const } : {}),
                    runtimeAccountId: 'test-account', authority: 'present_user' } },
            });
            if (mode === 'foreignAccount' || mode === 'cancelled' || mode === 'mismatch' || mode === 'unsupported' || mode === 'contributed'
                || mode === 'scopeAnchor' || mode === 'scopeHome' || mode === 'missingAnchor' || mode === 'retiredCapture') {
                expect(result).toMatchObject({ ok: false });
                expect(opened).toEqual([]);
            } else {
                expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'opened',
                    sessionId: 'reviewed', serverId: targetHome } });
                expect(opened).toEqual([{ sessionId: 'reviewed', serverId: targetHome }]);
            }
        } finally { await activation.composition.unload(); accountLifetime.retire(); }
    });

    // OG-H5: the person's own click answers what they set on the page; letting more people speak still asks,
    // so one declared predicate decides for the online and the offline editor alike.
    it.each([
        { actionKind: 'bindingUpdate', change: 'widening', asks: true, input: { bindingId: 'binding-1', expectedRevision: 5, allowBotSenders: true } },
        { actionKind: 'bindingUpdate', change: 'narrowing', asks: false, input: { bindingId: 'binding-1', expectedRevision: 5, inputMode: 'directMentionsOnly' } },
        // The page's Link conversation step already confirmed a create (one confirmation, in place).
        { actionKind: 'bindingCreate', change: 'enabled creation', asks: false, input: { enabled: true } },
        { actionKind: 'bindingCreate', change: 'disabled creation', asks: false, input: { enabled: false } },
        { actionKind: 'bindingSetEnabled', change: 'resuming', asks: false, input: { bindingId: 'binding-1', expectedRevision: 5, enabled: true } },
        { actionKind: 'bindingSetEnabled', change: 'pausing', asks: false, input: { bindingId: 'binding-1', expectedRevision: 5, enabled: false } },
    ] as const)('uses the real Channels $actionKind click unless more people may speak, and keeps ordinary Ask for agent/MCP/Plugin ($change)', async ({ actionKind, input, asks }) => {
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/channels/src/manifest');
        const { CONVERSATION_MANAGEMENT_ACTION_IDS_V1 } = await import('@happier-dev/channels-protocol/v1');
        const parsed = parsePluginManifest(PLUGIN_MANIFEST);
        if (!parsed.ok) throw new Error(parsed.diagnostics.map(diagnostic => diagnostic.message).join('; '));
        const action = parsed.manifest.contributes.actions?.find(
            declaration => declaration.id === CONVERSATION_MANAGEMENT_ACTION_IDS_V1[actionKind],
        );
        if (action === undefined) throw new Error('Expected the Channels binding Action');
        expect(pluginActionDeclarationRequiresConfirmationForInput(action, 'ui', input, 'present_user')).toBe(asks);
        for (const surface of ['agent', 'mcp', 'plugin'] as const) {
            expect(action.surfaces).toContain(surface);
            expect(pluginActionDeclarationRequiresConfirmationForInput(action, surface, input)).toBe(true);
        }
        expect(pluginActionDeclarationRequiresConfirmationForInput(action, 'ui', input, 'account_automation')).toBe(true);
        // The click answers the default only; an explicit Ask preference remains with the host.
        expect(pluginActionRequiresPresentUserIntent({ ...action, approvalRequiredByActionSettings: true },
            'ui', input, 'present_user')).toBe(true);
    });

    it.each(['ui', 'agent', 'mcp', 'workers', 'foreignHome', 'presenter', 'retired', 'readRelations'] as const)(
        'admits the real Channels daemon Session operand before confirmation and serialized dispatch (%s)', async mode => {
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/channels/src/manifest');
        const { SessionIdSchema } = await import('@happier-dev/plugin-sdk/sessions');
        const { SESSION_PULL_REQUEST_BINDING_ACTION_ID_V1 } = await import('@happier-dev/channels-protocol/v1');
        const declaration = PLUGIN_MANIFEST.contributes?.actions?.find(action => action.id === SESSION_PULL_REQUEST_BINDING_ACTION_ID_V1);
        if (!declaration) throw new Error('Channels binding declaration is unavailable');
        const source = createClientActionActivation({ pluginId: PLUGIN_MANIFEST.id, localId: declaration.id,
            dangerLevel: declaration.dangerLevel, confirmationWhen: declaration.confirmationWhen,
            sessionTarget: declaration.sessionTarget, inputSchema: declaration.inputSchema, surfaces: declaration.surfaces });
        const action = { ...source.action, execution: { target: 'daemon' as const } };
        const invocationSurface = mode === 'mcp' || mode === 'readRelations' ? 'mcp'
            : mode === 'agent' || mode === 'retired' ? 'agent' : 'ui';
        const common = { action: { pluginId: action.pluginId, localId: action.id },
            input: mode === 'readRelations' ? { kind: 'readRelations', credentialRef: null }
                : { kind: 'attach', sessionId: { selector: mode === 'workers' ? 'workers' : 'manager', of: 'parent' },
                    pullRequestUrl: 'https://github.com/example/repository/pull/1' } } satisfies PluginUiJsonValueV1;
        // Automated UI entry reaches the daemon through a genuinely registered
        // client handler, which owns the strict clientPluginAction provenance.
        const wrapper = createClientActionActivation({ surfaces: ['agent', 'mcp'],
            handler: (_value, context) => context.ui.executeAction(common.action, common.input) });
        const projection = { ...source.projection,
            installedPackagesById: { ...source.projection.installedPackagesById, ...wrapper.projection.installedPackagesById },
            reactNativeBundlesById: { ...source.projection.reactNativeBundlesById, ...wrapper.projection.reactNativeBundlesById },
            actionsById: { ...wrapper.projection.actionsById, [`${action.pluginId}/${action.id}`]: action } };
        const previousSettings = getStorage().getState().settings;
        if (mode === 'presenter' || mode === 'retired') getStorage().setState({ settings: { ...previousSettings,
            actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: {
                [formatQualifiedPluginActionId(common.action)]: { approvalRequiredSurfaces: [invocationSurface] },
            } }) } });
        let manager = 'reviewed-session';
        let resolutions = 0;
        let confirmations = 0;
        let current = true;
        const issued: Array<{ sessionId?: string; invocation: unknown; serverId?: string }> = [];
        daemonRpc.mockImplementation(async (request: Readonly<{ method: string; serverId?: string; payload?: unknown }>) => {
            if (request.method !== RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) return answerActionSchemasRead(request);
            const payload = DaemonPluginStructuredMessageActionExecuteRequestSchema.parse(request.payload);
            const value = payload.input;
            if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected the admitted Channels operand');
            // This is the same exact-ID gate used by the real Channels management handler.
            const sessionId = value.kind === 'readRelations' ? undefined : SessionIdSchema.parse(value.sessionId);
            issued.push({ sessionId, invocation: payload.invocation, serverId: request.serverId });
            if (value.kind === 'readRelations') return { ok: true, result: { kind: 'relations', links: [] } };
            return { ok: true, result: { kind: 'attached', bindingId: 'binding-exact-target' } };
        });
        const createPort = (invocationSurface: Parameters<typeof createCurrentUiContextVoiceToolPort>[0]['invocationSurface'],
            hostAction?: Parameters<typeof createCurrentUiContextVoiceToolPort>[0]['hostAction']) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction, readProjection: () => projection, readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
        });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            listContributedActionDefinitions: () => createPort('ui').listCurrentContributedActionDefinitions?.('allSurfaces') ?? [],
            resolveSessionReference: async ({ sessionId }) => ({ kind: 'unique', address: { serverId: 'server-client-action', sessionId: sessionId! } }),
            readSessionManager: async () => { resolutions += 1; return { kind: 'manager', address: {
                serverId: mode === 'foreignHome' ? 'other-target-home' : 'server-client-action', sessionId: manager } }; },
            sessionList: async ({ query }) => markSessionListQueryResultV1({ sessions: ['worker-a', 'worker-b'].map(id => ({ id,
                active: false, presence: 'offline', updatedAt: 1, manager: { sessionId: query?.underSessionId } })),
                nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false }),

            invokeContributedAction: request => executeCurrentUiContextContributedAction(request, {
                execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: request.context,
            }),
        }));
        const unregister = registerCurrentUiContextActionPort(createPort);
        nestedActionConfirmation.onShow = approve => {
            confirmations += 1;
            expect(issued).toEqual([]);
            expect(resolutions).toBe(1);
            manager = 'replacement-session';
            if (mode === 'retired') current = false;
            approve();
        };
        try {
            if (mode === 'presenter') {
                // The host-presented call has no mounted plugin caller. It sends
                // its confirmation through the Home's installed Machine transport.
                const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
                const { ACTION_INVOKE_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
                const home = rpcHomes.get('server-client-action')!;
                const machineId = CLIENT_ACTION_ORIGIN.materializationRef.machineId;
                const boundary = await createExternalActionAccountHttpBoundary({
                    serverUrl: home.serverUrl, serverIdentityId: 'srv_client_action', accountId: home.accountId,
                    machineId, installationId: 'channels-fixture-installation', actionId: ACTION_INVOKE_ACTION_ID_V1,
                    tokenEpoch: 0, requesterInvocation: 'required',
                    execute: (input, { invocation, requestId }) => {
                        const call = input as { input?: { kind?: string; sessionId?: unknown } };
                        expect(call.input?.kind).toBe('attach');
                        const sessionId = SessionIdSchema.parse(call.input?.sessionId);
                        expect(invocation.presentUserConfirmation).toMatchObject({
                            actionId: ACTION_INVOKE_ACTION_ID_V1, requestId, target: { kind: 'machine', machineId },
                        });
                        issued.push({ sessionId, invocation: undefined, serverId: home.id });
                        return { kind: 'attached', bindingId: 'binding-exact-target' };
                    },
                });
                network.setHttpResponder(async (url, init) => {
                    const parsed = new URL(String(url));
                    return await boundary.handle(parsed, init) ?? createEmptyAccountBootstrapHttpResponse(parsed.pathname, init);
                });
            }
            await wrapper.composition.unload();
            if (invocationSurface !== 'ui') await wrapper.composition.reconcile([wrapper.activation]);
            const binding = { resolveContributedAction: (identity: PluginContributionIdentityV1) =>
                resolveExactClientAction(action)(identity) ?? resolveExactClientAction(wrapper.action)(identity),
                isCurrent: () => current,
                contributedAction: { serverId: 'server-client-action', machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId },
                hostAction: { execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: {
                    serverId: 'server-client-action', defaultSessionId: 'reviewed-session',
                    authority: invocationSurface === 'ui' ? 'present_user' as const : 'account_automation' as const,
                    actionCaller: { kind: 'host' as const },
                } } };
            const result = invocationSurface === 'ui' && mode !== 'presenter'
                ? await createPluginSurfaceActionHostApi({ ...binding, surfaceContext: surfaceContext(),
                    callerBinding: mountedCallerBinding({ machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId }),
                    callerSourceCustody: TARGET_SOURCE_CUSTODY }).handleRequest(executeActionRequest(common))
                : await dispatchPluginSurfaceAction({ ...binding,
                    ...(invocationSurface === 'ui' ? common : { action: { pluginId: wrapper.action.pluginId, localId: wrapper.action.id }, clientAction: {} }),
                    invocationSurface,
                    ...(mode === 'presenter' ? { requestCurrentIntent: async (
                        request: Parameters<NonNullable<DispatchPluginSurfaceActionInput['requestCurrentIntent']>>[0],
                    ) => {
                        confirmations += 1;
                        expect(issued).toEqual([]);
                        expect(resolutions).toBe(1);
                        manager = 'replacement-session';
                        return { status: 'approved' as const, fingerprint: request.fingerprint };
                    } } : {}) });
            if (mode === 'readRelations') {
                expect(result).toEqual({ ok: true, result: { kind: 'relations', links: [] } });
                expect(resolutions).toBe(0);
                expect(confirmations).toBe(0);
                expect(issued).toHaveLength(1);
                expect(issued[0]!.sessionId).toBeUndefined();
            } else if (mode === 'retired') {
                expect(result).toMatchObject({ ok: false });
                expect(confirmations, JSON.stringify({ result, resolutions, issued })).toBe(1);
                expect(issued).toEqual([]);
            } else if (mode === 'workers' || mode === 'foreignHome') {
                const code = mode === 'workers' ? 'session_target_cardinality_mismatch' : 'session_target_home_mismatch';
                expect(result).toMatchObject({ code, diagnostics: [code] });
                expect(confirmations).toBe(0);
                expect(issued).toEqual([]);
            } else {
                expect(result, JSON.stringify({ result, resolutions, confirmations, issued })).toMatchObject(invocationSurface === 'ui' && mode !== 'presenter' ? { kind: 'attached' }
                    : { ok: true, result: { kind: 'attached' } });
                expect(resolutions).toBe(1);
                expect(confirmations).toBe(mode === 'presenter' ? 1 : 0);
                expect(issued).toHaveLength(1);
                expect(issued[0]!.sessionId).toBe('reviewed-session');
                if (invocationSurface === 'ui' && mode !== 'presenter') expect(issued[0]!.invocation).toMatchObject({ kind: 'mountedPluginSurface',
                    mountedBinding: { pluginId: CALLER_PLUGIN_ID, occurrenceId: mountedCallerBinding().occurrenceId } });
                if (invocationSurface !== 'ui') expect(issued[0]!.invocation).toMatchObject({ kind: 'clientPluginAction',
                    clientActionBinding: { pluginId: wrapper.action.pluginId, contributionLocalId: wrapper.action.id,
                        occurrenceId: wrapper.action.occurrenceId } });
            }
        } finally { nestedActionConfirmation.onShow = null; unregister();
            getStorage().setState({ settings: previousSettings }); await wrapper.composition.unload(); }
    });

    it.each([{ ask: false, foreignHome: false, compose: false }, { ask: true, foreignHome: false, compose: false },
        { ask: false, foreignHome: true, compose: false }, { ask: false, foreignHome: false, compose: true },
        ...(['hostControl', 'owner', 'participant', 'nonparticipant', 'otherAccount', 'unissued', 'wrongCaller', 'crossHomeConstrained', 'sameHomeConstrained',
            'recent', 'recentFabricated', 'recentWrongCaller', 'recentOtherLifetime', 'recentUnqualified'] as const).map(picked => ({
            ask: false, foreignHome: false, compose: false, picked,
        }))])(
        'runs the actual configured handoff from an external plugin with Ask=$ask and foreign Home=$foreignHome and compose=$compose and picked=$picked', async scenario => {
        const { ask, foreignHome, compose } = scenario;
        const picked = 'picked' in scenario ? scenario.picked : undefined;
        const hostControl = picked === 'hostControl';
        const recent = picked?.startsWith('recent') === true;
        const deniedSelection = picked === 'nonparticipant' || picked === 'otherAccount' || picked === 'unissued' || picked === 'wrongCaller' || picked === 'crossHomeConstrained'
            || picked === 'recentFabricated' || picked === 'recentWrongCaller' || picked === 'recentOtherLifetime' || picked === 'recentUnqualified';
        const expectConfirmation = !deniedSelection;
        // A press on the host's own control is the yes; a call from the external plugin's page still asks.
        const expectQuestion = expectConfirmation && !hostControl;
        const { PLUGIN_MANIFEST: AUTHORED_MANIFEST } = await import('../../../../../../packages/plugins/triage/src/manifest');
        const { compactActionSchemas } = await import('../../../../../cli/scripts/build-owned/bundledPlugins/actionSchemas');
        const normalized = ingestPluginManifestV2(compactActionSchemas(AUTHORED_MANIFEST));
        if (!normalized.ok) throw new Error(JSON.stringify(normalized.diagnostics));
        const PLUGIN_MANIFEST = normalized.manifest;
        const { activate: activateTriageAccount } = await import('../../../../../../packages/plugins/triage/src/accountRuntime');
        const { resolveTriageActionInstructionV1 } = await import('../../../../../../packages/plugins/triage/src/sessions/actionResolution');
        const { TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1 } = await import('../../../../../../packages/plugins/triage/src/settings/actions');
        const { createEmptyPluginAccountKvRowV1, setPluginAccountKvEntryV1, PluginAccountStorageReadResponseV1Schema } = await import('@happier-dev/protocol/plugins/data/accountKvV1');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } = await import('@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1');
        const { createSessionFixture, createSessionAccessFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { createProjectAccountRowsFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { listProjectsForActions } = await import('@/sync/ops/actions/listProjects');
        const declaration = PLUGIN_MANIFEST.contributes?.actions?.find(action => action.id === 'sessions/run-configured-v1');
        if (!declaration || declaration.execution.target !== 'account') throw new Error('Configured handoff must use its single portable Account declaration');
        if (compose) {
            const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
            await prepareSessionDraftPersistenceStorage();
        }
        const previous = getStorage().getState();
        const accountLifetime = { ...clientAccountLifetime(),
            scope: { serverId: resolveServerProfileScopeIdForIdentifier(rpcHomes.get('server-client-action')!.id), accountId: 'test-account' } };
        const targetHome = foreignHome ? 'different-target-home' : accountLifetime.scope.serverId;
        const features = createRootLayoutFeaturesResponse({ capabilities: {
            serverIdentity: { serverIdentityId: accountLifetime.scope.serverId },
            accountStoredContentCompatibility: { v: 1, minimumProtocolVersion: 2,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION.protocolVersion,
                declarationTransport: 'http-header-and-socket-auth-v1' },
        } });
        const qualifiedId = formatQualifiedPluginActionId({ pluginId: PLUGIN_MANIFEST.id, localId: declaration.id });
        const handoffSessions = { ...previous.sessions };
        if (picked === 'nonparticipant' || picked === 'otherAccount') delete handoffSessions['reviewed-session'];
        else handoffSessions['reviewed-session'] = createSessionFixture({ id: 'reviewed-session',
            access: createSessionAccessFixture(picked === 'participant' ? 'edit' : 'owner', { readTranscript: false }) });
        getStorage().setState({ profileScope: accountLifetime.scope, sessionLocalStateScope: accountLifetime.scope,
            sessions: handoffSessions,
            settings: { ...previous.settings, actionsSettingsV1: normalizeActionsSettingsV1({ v: 1,
                actions: ask ? { [qualifiedId]: { approvalRequiredSurfaces: ['ui'] } } : {} }) },
        });
        const repository = { kind: 'github', deployment: 'https://github.com', repository: 'example/repository' } as const;
        const project = { id: '46ebacd7-3bc4-487e-b737-e67a39c07a49', serverId: accountLifetime.scope.serverId,
            machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId, rootPath: '/repos/release', createdAtMs: 1,
            repositoryIdentity: repository };
        const projectRows = createProjectAccountRowsFixture(accountLifetime.scope, { workspaceRefs: [project] });
        if (compose) {
            await publishMachineInventoryForTest(accountLifetime.scope, [createMachineFixture({ id: project.machineId, activeAt: Date.now() })]);
        }
        const configured = { actionId: 'fix', label: 'Repair', enabled: true, appliesTo: ['issue'], profileId: null,
            workspaceMode: compose ? 'repository' : 'reference_only', target: { kind: 'agent', promptInvocationId: null,
                seededFallbackInstruction: 'Repair this issue.', delivery: compose ? 'compose' : 'send' } } as const;
        replacePluginAccountAvailabilityProjection({ scope: accountLifetime.scope, snapshot: {
            availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId: PLUGIN_MANIFEST.id, response: {
                availabilityCursor: 1, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
                intent: { pluginId: PLUGIN_MANIFEST.id, desiredVersion: PLUGIN_MANIFEST.version, enabled: true,
                    offlineUiHosting: 'disabled', writableCollections: [], revision: 'one' },
                release: { ref: { pluginId: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                    normalizedManifest: normalized.manifest, collectionContracts: [], uiSlots: [],
                    packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
            } }],
        } });
        const catalogueOrigin = readPluginAccountAvailability(accountLifetime.scope).readCurrentAccountExecution(PLUGIN_MANIFEST.id);
        if (catalogueOrigin.kind !== 'available') throw new Error('Expected the declared Account catalogue');
        const activation = createClientActionActivation({ pluginId: PLUGIN_MANIFEST.id, localId: declaration.id,
            accountPlacement: true, accountLifetime, accountManifest: normalized.manifest, occurrenceId: catalogueOrigin.custodyId,
            inputSchema: declaration.inputSchema, surfaces: declaration.surfaces, sessionTarget: declaration.sessionTarget,
            dangerLevel: declaration.dangerLevel, confirmationWhen: declaration.confirmationWhen,
            artifactGraph: PluginUiArtifactsManifestEntryV2Schema.parse({ ...CLIENT_ACTION_ARTIFACT_GRAPH,
                artifactId: declaration.execution.account.artifactId,
                executable: { exports: [declaration.execution.account.exportName] },
                entry: `react-native/${declaration.execution.account.artifactId}/entry.cjs.bundle`,
                files: CLIENT_ACTION_ARTIFACT_GRAPH.files.map(file => ({ ...file,
                    relativePath: `react-native/${declaration.execution.account.artifactId}/entry.cjs.bundle` })) }),
            accountActivate: activateTriageAccount,
        });
        const row = createEmptyPluginAccountKvRowV1();
        setPluginAccountKvEntryV1(row, TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1, { v: 1, actions: [configured] }, undefined);
        let catalogueReads = 0;
        // Account KV HTTP persistence is the boundary; the registered catalogue
        // handler, admission, storage adapter and logical-key parser stay real.
        network.setHttpResponder(async (url, init) => {
            const parsedUrl = new URL(String(url));
            if (parsedUrl.pathname === '/v1/features' || parsedUrl.pathname === '/v1/features/authenticated') {
                return Response.json(features);
            }
            if (parsedUrl.pathname === `/v1/account/plugin-storage/${PLUGIN_MANIFEST.id}`) {
                catalogueReads += 1;
                expect(init?.method ?? 'GET').toBe('GET');
                return Response.json(PluginAccountStorageReadResponseV1Schema.parse({ status: 'present', revision: 1,
                    content: { t: 'plain', v: row } }));
            }
            return createEmptyAccountBootstrapHttpResponse(parsedUrl.pathname, init);
        });
        daemonRpc.mockImplementation(async (request: Readonly<{ method: string; payload?: Readonly<{ qualifiedActionId?: string }> }>) => {
            if (request.method !== RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) return answerActionSchemasRead(request);
            throw new Error(`Unexpected daemon Action: ${request.payload?.qualifiedActionId}`);
        });
        const projection = activation.projection;
        const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
        const withdrawProjection = publishCommittedAppShellPluginUiProjection(() => projection);
        const readProjection = () => projection;
        const createPort = (invocationSurface: Parameters<typeof createCurrentUiContextVoiceToolPort>[0]['invocationSurface'],
            hostAction?: Parameters<typeof createCurrentUiContextVoiceToolPort>[0]['hostAction']) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction, readProjection, readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
        });
        const sent: Parameters<NonNullable<ActionExecutorDeps['sessionSendMessage']>>[0][] = [];
        let manager = 'reviewed-session';
        let resolutions = 0;
        let confirmations = 0;
        const confirmationSnapshots: Array<{ sentCount: number; resolutions: number; catalogueReads: number }> = [];
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            listContributedActionDefinitions: () => createPort('ui').listCurrentContributedActionDefinitions?.('allSurfaces') ?? [],
            projectsList: args => listProjectsForActions(args, projectRows),
            sessionList: async () => ({ sessions: [{ id: picked === 'recentFabricated' ? 'another-session' : 'reviewed-session',
                ...(picked === 'recentUnqualified' ? {} : { serverId: targetHome }),
                active: false, presence: null, updatedAt: 1 }], nextCursor: null, hasNext: false }),
            resolveSessionReference: async ({ sessionId }) => {
                return picked === 'nonparticipant' || picked === 'otherAccount' ? { kind: 'none' }
                    : { kind: 'unique', address: { serverId: accountLifetime.scope.serverId, sessionId: sessionId! } };
            },
            readSessionManager: async () => { resolutions += 1; return { kind: 'manager',
                address: { serverId: targetHome, sessionId: manager } }; },

            sessionSendMessage: async request => { sent.push(request); return { status: 'accepted', localId: 'configured-handoff-input' }; },
            invokeContributedAction: request => executeCurrentUiContextContributedAction(request, {
                execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: request.context,
            }),
        }));
        const unregister = registerCurrentUiContextActionPort(createPort);
        nestedActionConfirmation.onShow = approve => {
            confirmations += 1;
            confirmationSnapshots.push({ sentCount: sent.length, resolutions, catalogueReads });
            manager = 'replacement-session';
            approve();
        };
        try {
            // Observe the real physical features response so the ordinary
            // capability owner admits Account storage; no synthetic cache bit.
            expect(await getServerFeaturesSnapshot({ serverId: accountLifetime.scope.serverId, force: true })).toMatchObject({ status: 'ready' });
            await activation.composition.reconcile([activation.activation]);
            newSessionNavigation.mockClear();
            const caller = mountedCallerBinding({ pluginId: 'happier.scm.forge.github', contributionLocalId: 'releases' });
            const surface = { ...surfaceContext(caller.pluginId), contributionId: caller.contributionLocalId,
                surfaceId: `surfacePlacement:${caller.pluginId}:${caller.contributionLocalId}` };
            const createMountedApi = (binding = caller, lifetime = accountLifetime) => createPluginSurfaceActionHostApi({
                surfaceContext: { ...surface, pluginId: binding.pluginId, contributionId: binding.contributionLocalId }, callerBinding: binding,
                callerSourceCustody: TARGET_SOURCE_CUSTODY, clientAction: {}, actionAccountLifetime: lifetime,
                resolveContributedAction: identity => projection.actionsById[`${identity.pluginId}/${identity.localId}`] ?? null,
                hostAction: { execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: {
                    serverId: picked === 'crossHomeConstrained' ? 'source-home' : accountLifetime.scope.serverId,
                    defaultSessionId: picked === 'crossHomeConstrained' || picked === 'sameHomeConstrained' ? 'reviewed-session' : 'parent',
                    ...(picked === 'crossHomeConstrained' || picked === 'sameHomeConstrained' ? { sessionListAccess: 'current_session' as const } : {}),
                    authority: 'present_user', actionCaller: { kind: 'host' },
                } },
            });
            const api = createMountedApi();
            if (recent) {
                // The recent menu receives these rows through the public host
                // Action, then returns their tuple without opening a modal.
                const listCaller = picked === 'recentWrongCaller' ? mountedCallerBinding() : caller;
                const listApi = createMountedApi(listCaller, picked === 'recentOtherLifetime' ? { ...accountLifetime } : accountLifetime);
                expect(await listApi.handleRequest(executeActionRequest({ action: 'session.list',
                    input: { view: 'summary', resumableOnly: true } }))).toMatchObject({ sessions: [{
                    id: picked === 'recentFabricated' ? 'another-session' : 'reviewed-session',
                }] });
            } else if (picked && picked !== 'unissued' && !hostControl) {
                const { createPluginActionInputSelector } = await import('./pluginActionInputSelectionHostApi');
                const { Modal } = await import('@/modal');
                const show = vi.spyOn(Modal, 'show').mockImplementation(config => {
                    const props = config.props as Readonly<{ onResolve(selection: unknown): void }>;
                    queueMicrotask(() => props.onResolve({ kind: 'existingSession', serverId: targetHome, sessionId: 'reviewed-session' }));
                    return 'handoff-session-picker';
                });
                const hide = vi.spyOn(Modal, 'hide').mockImplementation(() => {});
                try {
                    const select = createPluginActionInputSelector({ host: { accountLifetime, serverId: targetHome,
                        targetPluginId: picked === 'wrongCaller' ? 'acme.other-plugin' : caller.pluginId }, isCurrent: accountLifetime.isCurrent });
                    expect(await select({ hostAction: { action: 'session.transcript.get', projection: 'sessionAddress' } }))
                        .toEqual({ kind: 'sessionAddress', session: { serverId: targetHome, sessionId: 'reviewed-session' } });
                } finally { show.mockRestore(); hide.mockRestore(); }
            }
            const actionInput = { v: 1, handoff: { task: 'draftReleaseNotes', configuredActionId: 'fix',
                    context: { kind: 'repository', repository, ...(compose ? { workspace: {
                        workspaceId: project.id, serverId: project.serverId, machineId: project.machineId, rootPath: project.rootPath,
                    } } : {}) }, evidence: [{ kind: 'releaseNotes', repository,
                        selector: { kind: 'proposed', tagName: 'v1', targetCommitish: 'main' }, contextText: 'The original release context' }],
                    sessionChoice: compose ? { kind: 'configured' } : { kind: 'existing', session: hostControl
                        ? { selector: 'sessions', addresses: [{ serverId: targetHome, sessionId: 'reviewed-session' }] }
                        : picked ? 'reviewed-session' : { selector: 'manager' } },
                    agentChoice: { kind: 'configured' }, delivery: compose ? 'compose' : 'send',
                } } satisfies PluginUiJsonValueV1;
            const actionIdentity = { pluginId: PLUGIN_MANIFEST.id, localId: declaration.id };
            const request = executeActionRequest({ action: actionIdentity,
                ...(picked ? { sessionAddress: { serverId: targetHome, sessionId: 'reviewed-session' } } : {}),
                input: actionInput,
            });
            const result = hostControl ? await (async () => {
                const { createPluginSurfaceActionControls } = await import('./pluginSurfaceActionControls');
                const control = createPluginSurfaceActionControls({
                    pluginId: PLUGIN_MANIFEST.id, surfaceId: 'surfacePlacement:triage-entry',
                    hostAction: { execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: {
                        serverId: accountLifetime.scope.serverId, runtimeAccountId: accountLifetime.scope.accountId,
                    } },
                    signal: new AbortController().signal, isPageFromOwnComputer: () => true, isCurrent: accountLifetime.isCurrent,
                    captureCurrentBinding: () => accountLifetime.isCurrent,
                });
                try {
                    return PluginUiJsonValueV1Schema.parse(await control.commit({
                        action: actionIdentity,
                        prepare: () => ({ input: actionInput }),
                        onSettled: execution => execution.ok ? execution.result : execution,
                    }, undefined));
                } finally { control.dispose(); }
            })() : await api.handleRequest({ ...request, surface });
            expect(confirmationSnapshots, JSON.stringify({ result, confirmations })).toEqual(expectQuestion ? [{ sentCount: 0, resolutions: compose || picked ? 0 : 1, catalogueReads: 0 }] : []);
            expect(resolutions, JSON.stringify({ result, sent })).toBe(compose || picked ? 0 : 1);
            expect(catalogueReads, JSON.stringify({ result, sent })).toBe(deniedSelection ? 0 : 1);
            expect(confirmations).toBe(expectQuestion ? 1 : 0);
            if (deniedSelection) {
                expect(result).toMatchObject({ code: expect.stringMatching(/invalid_payload|unavailable/) });
                if (recent) expect(result).toMatchObject({ code: 'invalid_payload', diagnostics: ['session_address_unsupported'] });
                if (picked === 'crossHomeConstrained') expect(result).toMatchObject({ diagnostics: ['action_scope_restricted'] });
                expect(sent).toEqual([]);
            } else if (compose) {
                expect(result, JSON.stringify(result)).toMatchObject({ v: 1, handoff: { kind: 'composed', destination: { kind: 'newSessionDraft' } } });
                expect(sent).toEqual([]);
                expect(newSessionNavigation).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/new' }));
                const route = newSessionNavigation.mock.calls[0]![0] as Readonly<{ params: { draftId: string } }>;
                const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
                const draft = readNewSessionDraftFromRepository({ scope: accountLifetime.scope, draftId: route.params.draftId });
                expect(newSessionNavigation).toHaveBeenCalledTimes(1);
                expect(draft).toMatchObject({ input: resolveTriageActionInstructionV1(configured, null,
                        { task: 'draftReleaseNotes', context: 'repository' }),
                        selectedMachineId: project.machineId, selectedPath: project.rootPath });
            } else if (foreignHome) {
                expect(result).toMatchObject({ v: 1, handoff: { kind: 'unavailable', reason: 'sessionUnavailable' } });
                expect(sent).toEqual([]);
            } else {
                expect(result).toMatchObject({ v: 1, handoff: { kind: 'sendResult',
                    session: { serverId: targetHome, sessionId: 'reviewed-session' },
                    result: { status: 'accepted', localId: 'configured-handoff-input' } } });
                expect(sent).toHaveLength(1);
                expect(sent[0]).toMatchObject({ serverId: targetHome, sessionId: 'reviewed-session',
                    context: { authority: 'account_automation',
                        presentUserSessionSend: expectConfirmation ? 'reviewed-session' : undefined },
                    actionCaller: { kind: 'plugin', pluginId: PLUGIN_MANIFEST.id },
                });
                if (recent) expect(newSessionNavigation).not.toHaveBeenCalled();
            }
        } finally {
            nestedActionConfirmation.onShow = null; unregister(); withdrawProjection();
            await activation.composition.unload(); accountLifetime.retire();
            getStorage().setState({ sessions: previous.sessions, settings: previous.settings,
                machineListByServerId: previous.machineListByServerId, machineListStatusByServerId: previous.machineListStatusByServerId,
                profileScope: previous.profileScope, sessionLocalStateScope: previous.sessionLocalStateScope });
        }
    });

    it.each(['native', 'browser'] as const)('gives an Account Resource Action only the Session admitted by its host stamp on %s', async host => {
        const accountLifetime = clientAccountLifetime();
        const home = accountLifetime.scope.serverId;
        const reads: unknown[] = [];
        const lookups: string[] = [];
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime,
            surfaces: ['plugin'], readOnly: true, sessionTarget: { field: 'sessionIds.*', cardinality: 'many' },
            inputSchema: { anyOf: [
                { type: 'object', properties: { sessionIds: { type: 'array', items: { type: 'string' }, minItems: 1 } },
                    required: ['sessionIds'], additionalProperties: false },
                { type: 'object', properties: { localRef: { type: 'string' } },
                    required: ['localRef'], additionalProperties: false },
            ] },
            accountHandler(value) {
                reads.push(value);
                return value;
            },
        });
        const createPort = (invocationSurface: Parameters<typeof createCurrentUiContextVoiceToolPort>[0]['invocationSurface'],
            hostAction?: Parameters<typeof createCurrentUiContextVoiceToolPort>[0]['hostAction']) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction, readProjection: () => activation.projection, readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
        });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            listContributedActionDefinitions: () => createPort('plugin').listCurrentContributedActionDefinitions?.('allSurfaces') ?? [],
            resolveSessionReference: async ({ sessionId }) => {
                lookups.push(sessionId!);
                return { kind: 'unique', address: { serverId: home, sessionId: sessionId! } };
            },
            invokeContributedAction: request => executeCurrentUiContextContributedAction(request, {
                execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: request.context,
            }),
        }));
        const unregister = registerCurrentUiContextActionPort(createPort);
        accountBrowserRelay.enabled = host === 'browser';
        try {
            await activation.composition.reconcile([activation.activation]);
            const sourceCustody = activation.projection.actionsById[`${CALLER_PLUGIN_ID}/${activation.action.id}`]!.hostAccountOrigin!.sourceCustody;
            const result = await dispatchPluginSurfaceAction({
                action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id },
                input: { sessionIds: ['stamped', 'outside', 'stamped'] },
                invocationSurface: 'plugin', originSurface: 'ui', clientAction: { sessionId: 'stamped' }, callerPluginId: CALLER_PLUGIN_ID,
                resourceCaller: { pluginId: CALLER_PLUGIN_ID, serverId: home, contributionLocalId: 'status-resource',
                    occurrenceId: activation.action.occurrenceId, sourceCustody, sessionId: 'stamped' },
                requiredReadOnly: true,
                hostAction: { execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: {
                    serverId: home, authority: 'account_automation',
                } },
                pluginUiProjection: activation.projection, resolveContributedAction: resolveExactClientAction(activation.action),
            });
            expect(result, JSON.stringify({ result, reads, lookups })).toMatchObject({ ok: true, result: { kind: 'sessionReadSet', result: { sessionIds: ['stamped'] },
                failures: [{ sessionId: 'outside', result: { ok: false, errorCode: 'session_target_unavailable' } }] } });
            expect(reads).toEqual([{ sessionIds: ['stamped'] }]);
            expect(lookups).toEqual(['stamped']);

            if (host === 'browser') return;
            const entryResult = await dispatchPluginSurfaceAction({
                action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id },
                input: { localRef: 'pull-request:7' },
                invocationSurface: 'plugin', originSurface: 'ui', clientAction: {}, callerPluginId: CALLER_PLUGIN_ID,
                requiredReadOnly: true,
                hostAction: { execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: {
                    serverId: home, authority: 'account_automation',
                } },
                pluginUiProjection: activation.projection, resolveContributedAction: resolveExactClientAction(activation.action),
            });
            expect(entryResult, JSON.stringify(entryResult)).toMatchObject({ ok: true, result: { localRef: 'pull-request:7' } });
            expect(reads).toEqual([{ sessionIds: ['stamped'] }, { localRef: 'pull-request:7' }]);
            expect(lookups).toEqual(['stamped']);
        } finally {
            accountBrowserRelay.enabled = false;
            unregister(); await activation.composition.unload(); accountLifetime.retire();
        }
    });

    it.each(['exact', 'manager', 'workers', 'absent', 'external', 'retired', 'presenter'] as const)(
        'uses the canonical executor before client effects (%s)', async selection => {
        let manager = 'reviewed-manager';
        let managerReads = 0;
        let referenceReads = 0;
        let effects = 0;
        let confirmations = 0;
        let callerCurrent = true;
        let mountedPresenterCalls = 0;
        const invokingCallers: unknown[] = [];
        const activation = createClientActionActivation({
            ...(selection === 'external' ? { pluginId: 'acme.session-target' } : {}),
            sessionTarget: { field: 'handoff.sessionChoice.session', cardinality: 'one' },
            dangerLevel: selection === 'exact' || selection === 'absent' ? 'safe' : 'writesRemote',
            handler: (value, context) => {
                effects += 1;
                return { input: value, targets: context.sessionTargetsV1 ?? null };
            },
        });
        const reader = { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} };
        const createPort = (invocationSurface: Parameters<typeof createCurrentUiContextVoiceToolPort>[0]['invocationSurface'],
            hostAction?: Parameters<typeof createCurrentUiContextVoiceToolPort>[0]['hostAction']) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction, reader, readProjection: () => activation.projection, readNavigationBinding: () => null,
        });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            listContributedActionDefinitions: () => createPort('ui').listCurrentContributedActionDefinitions?.() ?? [],
            resolveSessionReference: async ({ sessionId }) => {
                referenceReads += 1;
                return { kind: 'unique', address: { serverId: 'exact-target-home', sessionId: sessionId! } };
            },
            readSessionManager: async () => {
                managerReads += 1;
                return { kind: 'manager', address: { serverId: 'exact-target-home', sessionId: manager } };
            },
            sessionList: async ({ query }) => markSessionListQueryResultV1({
                sessions: ['worker-a', 'worker-b'].map(id => ({ id, active: false, presence: 'offline', updatedAt: 1,
                    manager: { sessionId: query?.underSessionId } })),
                nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
            }),

            invokeContributedAction: request => {
                invokingCallers.push(request.context.actionCaller);
                return executeCurrentUiContextContributedAction(request, { execute: executor.execute, context: request.context });
            },
        }));
        const unregister = registerCurrentUiContextActionPort(createPort);
        nestedActionConfirmation.onShow = approve => {
            confirmations += 1;
            expect(effects).toBe(0);
            expect(managerReads).toBe(1);
            manager = 'replacement-manager';
            if (selection === 'retired') callerCurrent = false;
            approve();
        };
        const mountedPresenter: NonNullable<DispatchPluginSurfaceActionInput['requestCurrentIntent']> = async request => {
            mountedPresenterCalls += 1;
            expect(effects).toBe(0);
            expect(managerReads).toBe(1);
            manager = 'replacement-manager';
            return { status: 'approved', fingerprint: request.fingerprint };
        };
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const sessionChoice = selection === 'absent' ? { kind: 'new' }
                : { kind: 'existing', session: selection === 'exact' ? 'exact-session' : { selector: selection === 'workers' ? 'workers' : 'manager' } };
            const binding = { resolveContributedAction: resolveExactClientAction(activation.action), clientAction: {},
                hostAction: { execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: { serverId: 'source-home', defaultSessionId: 'parent',
                    authority: 'present_user' as const, actionCaller: { kind: 'host' as const } } } };
            const action = { pluginId: activation.action.pluginId, localId: activation.action.id };
            const value = { handoff: { sessionChoice } };
            const result = selection === 'external'
                ? { ok: true, result: await createPluginSurfaceActionHostApi({ ...binding, surfaceContext: surfaceContext(),
                    callerBinding: mountedCallerBinding(), callerSourceCustody: TARGET_SOURCE_CUSTODY,
                }).handleRequest(executeActionRequest({ action, input: value })) }
                : await dispatchPluginSurfaceAction({ ...binding, action, input: value, isCurrent: () => callerCurrent,
                    ...(selection === 'presenter' ? { requestCurrentIntent: mountedPresenter } : {}) });
            if (selection === 'retired') {
                expect(result).toMatchObject({ ok: false, code: 'plugin_action_generation_retired' });
                expect(effects).toBe(0);
                expect(confirmations).toBe(1);
            } else if (selection === 'workers') {
                expect(result).toMatchObject({ ok: false, reason: 'session_target_cardinality_mismatch' });
                expect(effects).toBe(0);
                expect(confirmations).toBe(0);
            } else if (selection === 'absent') {
                expect(result).toMatchObject({ ok: true, result: { targets: null, input: { handoff: { sessionChoice: { kind: 'new' } } } } });
                expect(referenceReads).toBe(0);
                expect(managerReads).toBe(0);
                expect(effects).toBe(1);
            } else {
                const sessionId = selection === 'exact' ? 'exact-session' : 'reviewed-manager';
                expect(result).toMatchObject({ ok: true, result: {
                    input: { handoff: { sessionChoice: { kind: 'existing', session: sessionId } } },
                    targets: { actionId: 'action.invoke', field: 'input.handoff.sessionChoice.session',
                        targets: [{ serverId: 'exact-target-home', sessionId }] },
                } });
                expect(referenceReads).toBe(1);
                expect(managerReads).toBe(selection === 'exact' ? 0 : 1);
                expect(confirmations).toBe(selection === 'exact' || selection === 'presenter' ? 0 : 1);
                expect(mountedPresenterCalls).toBe(selection === 'presenter' ? 1 : 0);
                expect(effects).toBe(1);
                if (selection === 'external') expect(invokingCallers).toEqual([expect.objectContaining({
                    kind: 'plugin', pluginId: CALLER_PLUGIN_ID, occurrenceId: mountedCallerBinding().occurrenceId,
                })]);
            }
        } finally {
            nestedActionConfirmation.onShow = null;
            unregister();
            await activation.composition.unload();
        }
    });
});

describe('native image references delivered by Actions', () => {
    it.each(['raw Session events', 'contributed result'] as const)(
        'delivers a native image from a successful %s without making Action delivery read authority',
        async (source) => {
            const media = { mediaId: 'image-delivered', mediaKind: 'image', width: 100, height: 60, sizeBytes: 24,
                file: { sessionId: 'session-1', storage: 'daemon', path: '.happier/uploads/artifacts/session-1/image.png',
                    sha256: 'a'.repeat(64), mimeType: 'image/png' } } satisfies PluginUiJsonValueV1;
            // getSessionEvents success page, including the real semantic-item and pagination shape.
            const result = { ok: true, sessionId: 'session-1', items: [{ id: 'message-image', seq: 1, createdAt: 1,
                storedMessageRole: 'agent', semanticRole: 'assistant', role: 'assistant', kind: 'message', raw: { image: media } }],
                nextCursor: null, hasMore: false,
                diagnostics: { rawRowsScanned: 1, pagesFetched: 1, scanLimitReached: false, payloadTruncations: 0 } };
            const image = { bytesBase64: 'cG5n', mimeType: 'image/png' as const, width: 100, height: 60 };
            const readRequest = { ...executeActionRequest({}), method: 'readStoredImage' as const,
                payload: { image: media } };
            const readInputs: unknown[] = [];
            const owner = createPluginSurfaceStoredImageOwner({ pluginId: CALLER_PLUGIN_ID, occurrenceId: 'occ-1',
                machineId: 'machine-1', serverId: null, isCurrent: () => true, lifetimeSignal: new AbortController().signal,
                // The daemon read transport is the boundary; real Action result admission stays intact.
                read: async (_machineId, input) => { readInputs.push(input); return { ok: true, image }; } });
            let succeeds = false;
            const deps = {
                // Session event retrieval is the authenticated network/data port; Action execution remains real.
                sessionEventsGet: async () => succeeds ? result
                    : { ok: false, errorCode: 'media_unavailable', error: 'media_unavailable' },
            } satisfies Partial<ActionExecutorDeps>;
            // The boundary fixture supplies only the exercised Session read port, not unrelated Agent services.
            const executor = createActionExecutor(deps as unknown as ActionExecutorDeps);
            const api = createPluginSurfaceActionHostApi({ surfaceContext: surfaceContext(), callerBinding: mountedCallerBinding(),
                hostAction: { execute: executor.execute },
                contributedAction: { ...mountedActionBinding(), execute: async () => ({ supported: true,
                    result: succeeds ? { ok: true, result } : { ok: false, code: 'media_unavailable' } }) },
                mountedHostApiHandlers: { readStoredImage: owner.readStoredImage },
            });
            const action = source === 'raw Session events' ? 'session.events.get' : { pluginId: 'acme.media', localId: 'read' };
            const actionRequest = executeActionRequest({ action, input: { sessionId: 'session-1', includeRaw: true } });
            try {
                expect(await api.handleRequest(readRequest)).toEqual(image);
                expect(await api.handleRequest(actionRequest)).toMatchObject({ code: 'media_unavailable', diagnostics: ['media_unavailable'] });
                expect(await api.handleRequest(readRequest)).toEqual(image);
                succeeds = true;
                expect(await api.handleRequest(actionRequest)).toEqual(result);
                expect(await api.handleRequest(readRequest)).toEqual(image);
                expect(readInputs).toEqual(Array.from({ length: 3 }, () =>
                    ({ callerPluginId: CALLER_PLUGIN_ID, expectedCallerOccurrenceId: 'occ-1', media })));
            } finally {
                api.dispose?.();
                owner.dispose();
            }
        },
    );
});

/** The Home's answers to a removal. Its review first reads what locks when the member leaves; only the removal is an effect. */
function teamMemberRemovalPort(membershipId: string, effects: unknown[]): NonNullable<ActionExecutorDeps['homeDomainAction']> {
    return async request => {
        if (request.actionId === 'teams.members.get') return teamMembershipFixture({ id: membershipId });
        effects.push(request);
        return { status: 'removed', membershipId };
    };
}

async function runMountedHomeApproval(custody: PluginSourceCustodyV1, retireBeforeReplay = false, entityDrop = false, waived = false) {
    let stored: ApprovalRequest | null = null;
    let currentCustody = custody;
    const effects: Parameters<NonNullable<ActionExecutorDeps['homeDomainAction']>>[0][] = [];
    const settings = normalizeActionsSettingsV1(retireBeforeReplay ? {
        v: 1,
        approvalWaivedSurfaces: { 'teams.members.remove': ['plugin'] },
        actions: { 'teams.members.remove': { approvalRequiredSurfaces: ['plugin'] } },
    } : waived ? { v: 1, approvalWaivedSurfaces: { 'teams.members.remove': ['plugin'] } } : { v: 1 });
    // Only persistence and Home/daemon request boundaries are substituted. The
    // public dispatcher, policy, Artifact transitions and replay remain real.
    const deps = {
        readActionsSettings: () => settings,
        homeDomainAction: teamMemberRemovalPort('membership-1', effects),
        approvalsCreate: async ({ request }) => {
            stored = ApprovalRequestV2Schema.parse(request);
            return { artifactId: 'approval-home-1' };
        },
        approvalsGet: async () => stored,
        approvalsUpdate: async ({ request }) => {
            if (!stored) throw new Error('Approval not created');
            const transition = decideApprovalRequestTransition(stored, request);
            if (!transition.ok) return transition;
            stored = ApprovalRequestV2Schema.parse(request);
            return { ok: true as const };
        },
        isApprovalExecutionOriginCurrent: async ({ origin, reportStale }) => {
            const current = origin.caller.kind === 'plugin'
                && origin.caller.pluginId === CALLER_PLUGIN_ID
                && pluginSourceCustodyV1Equal(origin.caller.sourceCustody, currentCustody);
            if (!current) reportStale?.('origin_version');
            return current;
        },
    } satisfies Partial<ActionExecutorDeps>;
    // This boundary fixture intentionally omits unrelated Session/Agent ports; only the exercised external ports are supplied.
    const executor = createActionExecutor(deps as unknown as ActionExecutorDeps);
    const api = createPluginSurfaceActionHostApi({
        surfaceContext: surfaceContext(),
        callerBinding: mountedCallerBinding(),
        callerSourceCustody: custody,
        hostAction: {
            execute: executor.execute,
            context: {
                serverId: 'home-1', runtimeAccountId: 'account-1',
                actionRequestId: 'request-home-1', executionRunTargetMachineId: 'machine-1',
            },
        },
    });
    try {
        const actionInput = { v: 1, teamId: 'team-1', membershipId: 'membership-1' };
        let response: PluginUiJsonValueV1 = null;
        let dropOutcome;
        if (entityDrop) {
            const runtime = createEntityDragDropRuntime();
            const scope = { serverId: 'home-1', accountId: 'account-1' };
            const target = { descriptor: { id: 'team', title: 'Team', client: { artifactId: 'ui', exportName: 'activate' }, platforms: ['web' as const], acceptedKinds: ['session' as const], actions: [{ kind: 'host' as const, actionId: 'teams.members.remove' as const }] },
                resolve: () => ({ status: 'allowed' as const, effect: { actionId: 'teams.members.remove', input: actionInput, preview: { verb: 'Remove', target: 'Member' } } }), isCurrent: () => true };
            const binding = createPluginEntityDragDropBinding({ runtime, pluginId: CALLER_PLUGIN_ID, mountKey: 'surface', scope, isCurrent: () => true, readSource: () => null, readTarget: () => target,
                executeAction: async (action, input) => {
                    response = await api.handleRequest(executeActionRequest({ action, input }));
                    return settlePluginEntityDropActionResult(response, action);
                } });
            runtime.registerSource({ id: 'session', scope, isCurrent: () => true, getItem: () => ({ kind: 'session', scope, address: { serverId: 'home-1', sessionId: 'session-1' } }) });
            binding.mountTarget({ mountId: 'team', targetId: 'team', getBounds: () => ({ x: 0, y: 0, width: 100, height: 100 }) });
            const carry = runtime.begin('session')!; carry.move({ x: 10, y: 10 });
            dropOutcome = await carry.release();
            binding.dispose();
        } else response = await api.handleRequest(executeActionRequest({ action: 'teams.members.remove', input: actionInput }));
        if (!waived) {
            expect(response).toMatchObject({ kind: 'approval_request_created', artifactId: 'approval-home-1' });
            expect(effects).toEqual([]);
        }
        const effectsAtDrop = [...effects];
        if (retireBeforeReplay) currentCustody = { kind: 'development', registeredRootId: 'replacement-root' };
        const decision = waived ? null : await executor.execute('approval.request.decide', {
            artifactId: 'approval-home-1', decision: 'approve',
        }, { surface: 'ui', authority: 'present_user', serverId: 'home-1' });
        return { response, decision, effects, dropOutcome, effectsAtDrop, stored: () => stored };
    } finally {
        api.dispose?.();
    }
}

it.each(['Design Home', 'unissued selection', 'mismatched operand'] as const)(
    'opens the admitted source through the signed mounted Machine Action (%s)', async selection => {
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const home = rpcHomes.get('server-client-action')!;
        const lifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier(home.id));
        const surface = surfaceContext();
        const action = { pluginId: surface.pluginId, localId: 'read-source' };
        const picked = { serverId: lifetime.scope.serverId, sessionId: 'picked-source' };
        const other = { serverId: lifetime.scope.serverId, sessionId: 'other-source' };
        const machineId = 'source-machine';
        const installationId = 'source-installation';
        const mountedBinding = { ...mountedCallerBinding({ machineId }), sourceCustody: TARGET_SOURCE_CUSTODY };
        const projected = PluginProjectedActionV2Schema.parse({
            ...resolveDaemonTargetAction(action), scopes: ['global', 'session'], surfaces: ['ui', 'plugin'],
            readOnly: true, sessionTarget: { field: 'sessionId', cardinality: 'one' },
        });
        const qualifiedId = buildQualifiedPluginContributionKey(action);
        const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, actionsById: { [qualifiedId]: projected } };
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            listContributedActionDefinitions: () => [projectedActionToDefinition(projected, projection)],
            sessionList: async () => ({ sessions: [picked, other].map(address => ({ id: address.sessionId,
                serverId: address.serverId, machineId, updatedAt: 1, active: false, presence: null })), nextCursor: null, hasNext: false }),
            resolveSessionReference: async ({ sessionId }) => {
                const address = [picked, other].find(entry => entry.sessionId === sessionId);
                return address ? { kind: 'unique', address } : { kind: 'none' };
            },
            invokeContributedAction: request => executeCurrentUiContextContributedAction(request, {
                execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: request.context,
            }),
        }));
        const openedSessions: Array<string | undefined> = [];
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: home.serverUrl,
            serverIdentityId: 'srv_client_action', accountId: lifetime.scope.accountId, machineId, installationId,
            actionId: 'action.invoke', tokenEpoch: 0,
            execute(input, context) {
                expect(input).toMatchObject({ action, input: { sessionId: picked.sessionId } });
                expect(context.target).toEqual({ kind: 'machine', machineId });
                openedSessions.push(context.invocation.defaultSessionId);
                return { imageAvailable: context.invocation.defaultSessionId === picked.sessionId };
            },
        });
        accountBrowserRelay.enabled = true;
        onTestFinished(() => { accountBrowserRelay.enabled = false; });
        network.setHttpResponder(async (url, init) => {
            const endpoint = new URL(String(url));
            return await boundary.handle(endpoint, init) ?? createEmptyAccountBootstrapHttpResponse(endpoint.pathname, init);
        });
        await publishMachineInventoryForTest(lifetime.scope, [createHydratedPlainMachineFixture({
            id: machineId, accountId: lifetime.scope.accountId, machine: {
                activeAt: Date.now(), access: boundary.machine.access, installationId,
                installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey,
            },
        })]);
        clientActionSchemasByQualifiedId.set(qualifiedId, {
            inputSchema: { type: 'object', properties: { sessionId: { type: 'string' } },
                required: ['sessionId'], additionalProperties: false },
        });
        onTestFinished(() => { clientActionSchemasByQualifiedId.delete(qualifiedId); });
        const api = createPluginSurfaceActionHostApi({
            surfaceContext: surface, callerBinding: mountedBinding, actionAccountLifetime: lifetime,
            callerSourceCustody: TARGET_SOURCE_CUSTODY,
            resolveContributedAction: resolveExactClientAction(projected),
            contributedAction: { machineId, serverId: home.id, accountLifetime: lifetime },
            hostAction: { execute: Object.assign(executor.execute, { prepare: executor.prepare }),
                context: { serverId: picked.serverId, runtimeAccountId: lifetime.scope.accountId, authority: 'present_user' },
            },
        });
        onTestFinished(() => { api.dispose?.(); });
        const mounted = { activeMountedUi: true, activeHostedWebUi: true } as const;
        expect(await api.handleRequest(executeActionRequest({ action: 'session.list', input: {} }), mounted))
            .toMatchObject({ sessions: [{ id: picked.sessionId }, { id: other.sessionId }] });
        const address = selection === 'unissued selection' ? { ...picked, sessionId: 'unissued-source' } : picked;
        const result = await api.handleRequest(executeActionRequest({ action,
            input: { sessionId: selection === 'mismatched operand' ? other.sessionId : address.sessionId }, sessionAddress: address,
        }), mounted);
        if (selection === 'Design Home') {
            expect(openedSessions, JSON.stringify(result)).toHaveLength(1);
            expect(result).toEqual({ imageAvailable: true });
        } else {
            expect(result).toMatchObject({ diagnostics: [selection === 'unissued selection'
                ? 'session_address_unsupported' : 'session_address_mismatch'] });
            expect(openedSessions).toEqual([]);
        }
    },
);

describe('plugin-surface action branch selection', () => {
    it.each(['exact press', 'own active page', 'exact handoff', 'handoff to another Session', 'automation', 'another Session', 'another Home', 'another Action', 'no send access', 'repeat Send'] as const)(
        'projects person authority only on the exact nested Session Send (%s)', async scenario => {
            const automation = scenario === 'automation';
            const ownPage = scenario === 'own active page';
            const otherAction = scenario === 'another Action';
            const handoff = scenario === 'exact handoff' || scenario === 'handoff to another Session';
            const sessionId = scenario === 'another Session' || scenario === 'handoff to another Session' ? 'other-session' : 'pressed-session';
            const serverId = rpcHomes.get('server-client-action')!.id;
            const admittedHome = scenario === 'another Home' ? rpcHomes.get('server-wire')!.id : serverId;
            const confirm = scenario === 'no send access' || scenario === 'repeat Send';
            let confirmations = 0;
            const attempts: (ActionExecutorContext | undefined)[] = [];
            const activation = createClientActionActivation({ dangerLevel: confirm || ownPage ? 'writesLocal' : 'safe',
                sessionTarget: { field: 'sessionId', cardinality: 'one' },
                handler: async (_input, context) => {
                    if (otherAction) return await context.ui.executeAction('notifications.notify_me', { message: 'A different Action' });
                    if (handoff) return await context.ui.executeAction('session.input.handoff', { v: 1, delivery: 'send',
                        sessionChoice: { kind: 'existing', session: { selector: 'sessions', addresses: [{ serverId, sessionId }] } },
                        input: { text: 'Build this design' }, idempotencyKey: 'composed-pressed-handoff' });
                    const send = (idempotencyKey: string) => context.ui.executeAction('session.message.send', {
                        sessionId, message: 'Continue this Session', idempotencyKey,
                    });
                    if (scenario === 'repeat Send') {
                        // Distinct messages within one confirmed invocation, both eligible for the same Session.
                        const [first, second] = await Promise.all([send('first-pressed-send'), send('second-pressed-send')]);
                        return { first, second };
                    }
                    return await send('composed-pressed-send');
                },
            });
            const createPort = (invocationSurface: Parameters<typeof createCurrentUiContextVoiceToolPort>[0]['invocationSurface'],
                hostAction?: Parameters<typeof createCurrentUiContextVoiceToolPort>[0]['hostAction']) => createCurrentUiContextVoiceToolPort({
                invocationSurface, hostAction, readProjection: () => activation.projection, readNavigationBinding: () => null,
                reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
            });
            const executor = createActionExecutor(createActionExecutorBoundaryFixture({
                listContributedActionDefinitions: () => createPort('ui').listCurrentContributedActionDefinitions?.() ?? [],
                resolveSessionReference: async ({ sessionId }) => ({ kind: 'unique', address: { sessionId: sessionId!, serverId: admittedHome } }),
                sessionSendMessage: async request => {
                    attempts.push(request.context);
                    // The Home rejects a viewer's authenticated Send at the transport boundary.
                    if (scenario === 'no send access') return {
                        ok: false, errorCode: 'session_input_unauthorized', error: 'session_input_unauthorized',
                    };
                    return request.context?.presentUserSessionSend === request.sessionId
                        ? { status: 'accepted', localId: 'admitted-message' }
                        : { status: 'held', code: 'session_input_target_unavailable', localId: 'held-message' };
                },
                notificationsNotifyMe: async (_input, context) => {
                    attempts.push(context);
                    return { attemptedChannels: 1, deliveredChannels: 1 };
                },
                invokeContributedAction: request => executeCurrentUiContextContributedAction(request, {
                    execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: request.context,
                }),
            }));
            const unregister = registerCurrentUiContextActionPort(createPort);
            try {
                await activation.composition.reconcile([activation.activation]);
                const result = await dispatchPluginSurfaceAction({
                    action: { pluginId: activation.action.pluginId, localId: activation.action.id },
                    input: { sessionId: 'pressed-session' }, clientAction: {},
                    ...(ownPage ? { activeMountedUi: true, callerPluginId: activation.action.pluginId,
                        callerContributionLocalId: 'inspector-app',
                        callerBinding: mountedCallerBinding({ pluginId: activation.action.pluginId }),
                        callerPageOrigin: { kind: 'account' as const } } : {}),
                    ...(confirm ? { requestCurrentIntent: async request => {
                        confirmations += 1;
                        return { status: 'approved' as const, fingerprint: request.fingerprint };
                    } } : {}),
                    resolveContributedAction: resolveExactClientAction(activation.action),
                    hostAction: { execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: {
                        serverId, authority: automation ? 'account_automation' : 'present_user', actionCaller: { kind: 'host' },
                        // The person chose to run this Action without its question.
                        ...(ownPage ? { actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
                            [formatQualifiedPluginActionId({ pluginId: activation.action.pluginId, localId: activation.action.id })]: ['ui'] } }) } : {}),
                        ...(handoff ? { actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
                            'session.input.handoff': ['ui', 'plugin'], 'session.message.send': ['ui', 'plugin'] } }) } : {}),
                    } },
                });
                expect(confirmations).toBe(confirm ? 1 : 0);
                expect(attempts, JSON.stringify(result)).toHaveLength(scenario === 'repeat Send' ? 2 : 1);
                expect(attempts[0]).toMatchObject({ authority: 'account_automation', actionCaller: { kind: 'plugin' } });
                if (scenario === 'no send access') {
                    expect(attempts[0]?.presentUserSessionSend).toBe('pressed-session');
                    expect(result).toMatchObject({ ok: true, result: { status: 'rejected', code: 'session_input_unauthorized' } });
                } else if (scenario === 'repeat Send') {
                    expect(result.ok).toBe(true);
                    if (!result.ok) throw new Error('Expected two settled Send results');
                    expect(Object.values(result.result ?? {}).map(send =>
                        send && typeof send === 'object' && 'status' in send ? send.status : undefined,
                    ).sort()).toEqual(['accepted', 'held']);
                    expect(attempts.filter(context => context?.presentUserSessionSend === 'pressed-session')).toHaveLength(1);
                } else if (scenario === 'exact handoff') {
                    expect(attempts[0]?.presentUserSessionSend).toBe('pressed-session');
                } else if (scenario === 'handoff to another Session') {
                    expect(attempts[0]).not.toHaveProperty('presentUserSessionSend');
                } else if (scenario === 'exact press' || ownPage) {
                    expect(attempts[0]?.presentUserSessionSend).toBe('pressed-session');
                    expect(result).toMatchObject({ ok: true, result: { status: 'accepted' } });
                } else {
                    expect(attempts[0]).not.toHaveProperty('presentUserSessionSend');
                    expect(result).toMatchObject(otherAction
                        ? { ok: true, result: { deliveredChannels: 1 } }
                        : { ok: true, result: { status: 'held', code: 'session_input_target_unavailable' } });
                }
            } finally { unregister(); await activation.composition.unload(); }
        });

    it('admits a bounded mounted Plugin continuation without inheriting present-user authority', async () => {
        const admitted: unknown[] = [];
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(rpcHomes.get('server-client-action')!.id);
        onTestFinished(() => account.dispose());
        // Only the daemon network boundary is substituted. Protected mounted
        // dispatch, Action admission and the canonical Account transport stay real.
        const relay = createUiAccountActionTransport({ account,
            resolveFallbackMachineId: () => 'machine-plugin', transport: async request => {
                admitted.push(request.invocation);
                return { attemptedChannels: 1, deliveredChannels: 1 };
            } });
        const deps = { notificationsNotifyMe: async (input, context) => {
            const result = await relay({ actionId: 'notifications.notify_me', input, context });
            const refusal = ActionExecuteFailureSchema.safeParse(result);
            return refusal.success ? refusal.data : NotificationsNotifyMeResultV1Schema.parse(result);
        } } satisfies Partial<ActionExecutorDeps>;
        // The fixture supplies only its genuine daemon port; unrelated Agent ports are not exercised.
        const executor = createActionExecutor(deps as unknown as ActionExecutorDeps);
        const api = createPluginSurfaceActionHostApi({ surfaceContext: surfaceContext(), callerBinding: mountedCallerBinding(),
            hostAction: { execute: executor.execute, context: { serverId: account.serverId, runtimeAccountId: account.accountId,
                authority: 'present_user', callerPermissionMode: 'read-only',
                callerInputConstraints: { models: null, permissionModes: ['read-only'] }, agentStartWorkspaceWrites: 'deny' } } });
        try {
            expect(await api.handleRequest(executeActionRequest({ action: 'notifications.notify_me', input: { message: 'Review' } })))
                .toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
            expect(admitted).toEqual([{ caller: { kind: 'plugin', pluginId: CALLER_PLUGIN_ID, contributionLocalId: 'inspector-app',
                occurrenceId: `${CALLER_PLUGIN_ID}:current`, materialization: CALLER_MATERIALIZATION }, surface: 'plugin',
                authority: 'account_automation', callerPermissionMode: 'read-only',
                callerInputConstraints: { models: null, permissionModes: ['read-only'] }, workspaceWrites: 'deny' }]);
        } finally { api.dispose?.(); }
    });
    it.each(['host', 'contributed', 'unrelated'] as const)('keeps picked parent proof separate from child admission: %s', async childKind => {
        const accountLifetime = clientAccountLifetime(rpcHomes.get('server-client-action')!.id);
        const childSessionId = childKind === 'unrelated' ? 'unrelated-session' : 'parent-session';
        const child = createClientActionActivation({ pluginId: 'acme.child-target', accountLifetime,
            sessionTarget: { field: 'destination.sessionId', cardinality: 'one' },
            handler: async (_input, context) => ({ admitted: context.sessionTargetsV1 ?? null,
                result: await context.ui.executeAction('session.message.send', { sessionId: childSessionId,
                    message: 'Continue the admitted child Session', idempotencyKey: 'admitted-child-send' },
                    { sessionAddress: { serverId: accountLifetime.scope.serverId, sessionId: childSessionId } }) }),
        });
        const activation = createClientActionActivation({ pluginId: 'acme.relay-parent', accountLifetime,
            sessionTarget: { field: 'sessionId', cardinality: 'one' },
            handler: async (_input, context) => childKind === 'host'
                ? context.ui.executeAction('session.message.send', { sessionId: 'child-session',
                    message: 'Continue the child Session', idempotencyKey: 'independent-child-send' })
                : context.ui.executeAction({ pluginId: child.action.pluginId, localId: child.action.id },
                    { destination: { sessionId: childSessionId } },
                    { sessionAddress: { serverId: accountLifetime.scope.serverId, sessionId: childSessionId } }),
        });
        const projection = { ...activation.projection,
            actionsById: { ...activation.projection.actionsById, ...child.projection.actionsById },
            installedPackagesById: { ...activation.projection.installedPackagesById, ...child.projection.installedPackagesById },
            reactNativeBundlesById: { ...activation.projection.reactNativeBundlesById, ...child.projection.reactNativeBundlesById } };
        const createPort = (invocationSurface: Parameters<typeof createCurrentUiContextVoiceToolPort>[0]['invocationSurface'],
            hostAction?: Parameters<typeof createCurrentUiContextVoiceToolPort>[0]['hostAction']) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction, readProjection: () => projection, readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
        });
        const sent: Parameters<NonNullable<ActionExecutorDeps['sessionSendMessage']>>[0][] = [];
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            listContributedActionDefinitions: () => createPort('ui').listCurrentContributedActionDefinitions?.() ?? [],
            resolveSessionReference: async ({ sessionId }) => ({ kind: 'unique', address: { serverId: accountLifetime.scope.serverId, sessionId: sessionId! } }),

            sessionSendMessage: async request => { sent.push(request); return { status: 'accepted', localId: 'child-input' }; },
            invokeContributedAction: request => executeCurrentUiContextContributedAction(request, {
                execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: request.context,
            }),
        }));
        const unregister = registerCurrentUiContextActionPort(createPort);
        const { Modal } = await import('@/modal');
        const show = vi.spyOn(Modal, 'show').mockImplementation(config => {
            const props = config.props as Readonly<{ onResolve(selection: unknown): void }>;
            queueMicrotask(() => props.onResolve({ kind: 'existingSession', serverId: accountLifetime.scope.serverId, sessionId: 'parent-session' }));
            return 'parent-session-picker';
        });
        const hide = vi.spyOn(Modal, 'hide').mockImplementation(() => {});
        try {
            await activation.composition.reconcile([activation.activation, child.activation]);
            const { createPluginActionInputSelector } = await import('./pluginActionInputSelectionHostApi');
            const select = createPluginActionInputSelector({ host: { accountLifetime, serverId: accountLifetime.scope.serverId,
                targetPluginId: CALLER_PLUGIN_ID }, isCurrent: accountLifetime.isCurrent });
            const selected = await select({ hostAction: { action: 'session.transcript.get', projection: 'sessionAddress' } });
            expect(selected).toMatchObject({ kind: 'sessionAddress' });
            const api = createPluginSurfaceActionHostApi({ surfaceContext: surfaceContext(), callerBinding: mountedCallerBinding(),
                actionAccountLifetime: accountLifetime, clientAction: {}, callerSourceCustody: TARGET_SOURCE_CUSTODY,
                resolveContributedAction: identity => resolveExactClientAction(activation.action)(identity) ?? resolveExactClientAction(child.action)(identity),
                hostAction: { execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: {
                    serverId: accountLifetime.scope.serverId, authority: 'present_user', actionCaller: { kind: 'host' },
                } },
            });
            const result = await api.handleRequest(executeActionRequest({ action: { pluginId: activation.action.pluginId, localId: activation.action.id },
                input: { sessionId: 'parent-session' }, sessionAddress: { serverId: accountLifetime.scope.serverId, sessionId: 'parent-session' } }));
            if (childKind === 'unrelated') {
                expect(result).toMatchObject({ code: 'session_address_unsupported', diagnostics: ['session_address_unsupported'] });
                expect(sent).toEqual([]);
            } else {
                expect(result).toMatchObject(childKind === 'host' ? { status: 'accepted', localId: 'child-input' } : {
                    admitted: { actionId: 'action.invoke', field: 'input.destination.sessionId',
                        targets: [{ serverId: accountLifetime.scope.serverId, sessionId: 'parent-session' }] },
                    result: { status: 'accepted', localId: 'child-input' } });
                expect(sent).toHaveLength(1);
                expect(sent[0]).toMatchObject({ sessionId: childKind === 'host' ? 'child-session' : 'parent-session', serverId: accountLifetime.scope.serverId });
            }
        } finally { unregister(); await activation.composition.unload(); show.mockRestore(); hide.mockRestore(); }
    });

    it.each(['Ask-first', 'default', 'waived'] as const)(
        'evaluates a nested host Action independently of its admitted parent: %s',
        async (policy) => {
            const settings = normalizeActionsSettingsV1({
                v: 1,
                ...(policy === 'Ask-first' ? { actions: { 'teams.members.remove': { approvalRequiredSurfaces: ['plugin'] } } } : {}),
                ...(policy === 'waived' ? { approvalWaivedSurfaces: { 'teams.members.remove': ['plugin'] } } : {}),
            });
            const effects: unknown[] = [];
            const approvals: ApprovalRequest[] = [];
            const deps = {
                readActionsSettings: () => settings,
                // Home transport and Artifact persistence are the system boundaries.
                homeDomainAction: teamMemberRemovalPort('member-1', effects),
                approvalsCreate: async ({ request }) => { approvals.push(ApprovalRequestV2Schema.parse(request)); return { artifactId: 'child-approval' }; },
            } satisfies Partial<ActionExecutorDeps>;
            const executor = createActionExecutor(deps as unknown as ActionExecutorDeps);
            const activation = createClientActionActivation({
                surfaces: ['mcp'],
                handler: async (_input, context) => await context.ui.executeAction('teams.members.remove', {
                    v: 1, teamId: 'team-1', membershipId: 'member-1',
                }),
            });
            await activation.composition.unload();
            try {
                await activation.composition.reconcile([activation.activation]);
                const result = await dispatchPluginSurfaceAction({
                    action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, invocationSurface: 'mcp',
                    resolveContributedAction: resolveExactClientAction(activation.action), clientAction: {},
                    hostAction: { execute: executor.execute, context: {
                        serverId: 'home-1', runtimeAccountId: 'account-1', actionRequestId: 'parent-request',
                        executionRunTargetMachineId: 'machine-1', authority: 'account_automation', bypassApprovals: true,
                    } },
                });
                if (policy === 'waived') {
                    expect(result).toMatchObject({ ok: true, result: { status: 'removed', membershipId: 'member-1' } });
                    expect(effects).toHaveLength(1);
                    expect(approvals).toEqual([]);
                } else {
                    expect(effects).toEqual([]);
                    // A bare client registration has no durable source custody.
                    // Ordinary approval must refuse it, never borrow the parent's bypass.
                    expect(result).toMatchObject({ ok: false, reason: 'approval_origin_unavailable' });
                    expect(approvals).toEqual([]);
                    const admittedChild = await dispatchPluginSurfaceAction({
                        callerPluginId: CALLER_PLUGIN_ID,
                        callerSourceCustody: TARGET_SOURCE_CUSTODY,
                        action: 'teams.members.remove',
                        input: { v: 1, teamId: 'team-1', membershipId: 'member-1' },
                        invocation: { kind: 'clientPluginAction', clientActionBinding: {
                            pluginId: CALLER_PLUGIN_ID, contributionLocalId: activation.action.id,
                            occurrenceId: activation.action.occurrenceId!,
                        } },
                        hostAction: { execute: executor.execute, context: {
                            serverId: 'home-1', runtimeAccountId: 'account-1', actionRequestId: 'child-request',
                            executionRunTargetMachineId: 'machine-1', authority: 'account_automation', bypassApprovals: true,
                        } },
                    });
                    expect(admittedChild).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'child-approval' } });
                    expect(effects).toEqual([]);
                    expect(approvals).toMatchObject([{ actionId: 'teams.members.remove', executionOriginV1: {
                        authority: 'account_automation', surface: 'plugin', caller: { kind: 'plugin', pluginId: CALLER_PLUGIN_ID },
                    } }]);
                }
            } finally { await activation.composition.unload(); }
        },
    );
    it.each(['same input', 'changed input'] as const)('executes independent physical drops with %s separately while exact request replay stays once', async (variation) => {
        const identity = { pluginId: CALLER_PLUGIN_ID, localId: 'publish-drop' };
        const projected = PluginProjectedActionV2Schema.parse({
            ...resolveDaemonTargetAction(identity),
            operation: { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'activity' } },
        });
        const store = createActionOperationStore();
        const runner = createActionOperationRunner({ store, resolveAction: actionId => ({ actionId, title: 'Publish drop', operation: projected.operation }) });
        const effects: unknown[] = [];
        const issued: PluginUiHostApiRequestEnvelopeV1[] = [];
        const api = createPluginSurfaceActionHostApi({
            surfaceContext: surfaceContext(), callerBinding: mountedCallerBinding(),
            resolveContributedAction: requested => requested.pluginId === identity.pluginId && requested.localId === identity.localId ? projected : null,
            contributedAction: { ...mountedActionBinding(),
                // This is the UI-to-daemon transport boundary. The canonical
                // daemon observer/store remain real, not a duplicate deduper.
                execute: async (_machineId, request) => {
                    const result = await runner.observe({ actionId: request.qualifiedActionId, requestId: request.requestId,
                        input: request.input, scope: { accountId: 'account-1', machineId: 'machine-1' },
                        // The third-party plugin effect is outside the host's deterministic logic.
                        execute: async () => { effects.push(request.input); return { ok: true, result: { published: effects.length } }; },
                    });
                    return { supported: true, result: DaemonPluginStructuredMessageActionExecuteResponseSchema.parse(result.ok
                        ? result : { ok: false, code: result.errorCode }) };
                },
            },
        });
        const mounted = { surfaceContext: surfaceContext(), hostApi: { handleRequest: (request: PluginUiHostApiRequestEnvelopeV1) => {
            issued.push(request); return api.handleRequest(request);
        } } };
        const runtime = createEntityDragDropRuntime();
        const scope = { serverId: 'server-1', accountId: 'account-1' };
        let input: PluginUiJsonValueV1 = { title: 'First' };
        const target = { descriptor: { id: 'publish', title: 'Publish', client: { artifactId: 'ui', exportName: 'activate' }, platforms: ['web' as const],
            acceptedKinds: ['session' as const], actions: [{ kind: 'plugin' as const, action: identity }] },
            resolve: () => ({ status: 'allowed' as const, effect: { actionId: `plugin:${buildQualifiedPluginContributionKey(identity)}`, input,
                preview: { verb: 'Publish', target: 'Session' } } }), isCurrent: () => true };
        const binding = createPluginEntityDragDropBinding({ runtime, pluginId: CALLER_PLUGIN_ID, mountKey: 'repeat-drop', scope, isCurrent: () => true,
            readSource: () => null, readTarget: () => target,
            executeAction: (action, value) => executeMountedPluginEntityDropAction(mounted, action, value),
        });
        const retireSource = runtime.registerSource({ id: 'session', scope, isCurrent: () => true,
            getItem: () => ({ kind: 'session', scope, address: { serverId: scope.serverId, sessionId: 'session-1' } }) });
        binding.mountTarget({ mountId: 'publish', targetId: 'publish', getBounds: () => ({ x: 0, y: 0, width: 100, height: 100 }) });
        try {
            const first = runtime.begin('session')!; first.move({ x: 10, y: 10 });
            expect(await first.release()).toEqual({ status: 'applied' });
            if (variation === 'changed input') input = { title: 'Second' };
            const second = runtime.begin('session')!; second.move({ x: 10, y: 10 });
            expect(await second.release()).toEqual({ status: 'applied' });
            expect(effects).toEqual([{ title: 'First' }, variation === 'changed input' ? { title: 'Second' } : { title: 'First' }]);
            expect(store.list({ accountId: 'account-1', machineId: 'machine-1' }).items).toHaveLength(2);
            expect(new Set(issued.map(request => request.requestId)).size).toBe(2);
            expect(await api.handleRequest(issued[0]!)).toEqual({ published: 1 });
            expect(effects).toHaveLength(2);
        } finally { binding.dispose(); retireSource(); api.dispose?.(); }
    });
    it.each(['worktree', 'Environment', 'Environment shared with a guest'] as const)('stops the exact running daemon Action from a mounted %s control', async mount => {
        const { ACTION_OPERATION_RPC_METHODS_V1, ACTION_OPERATION_RPC_METHODS_V2 } = await import('@happier-dev/protocol/actions/operations/v1');
        const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
        const { createPluginSurfaceActionControls } = await import('./pluginSurfaceActionControls');
        const { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIdsDatabaseV1');
        const { databaseActionMetadata } = await import('@happier-dev/protocol/actions/databaseActionMetadata');
        const { DatabaseReadStatementInputV1Schema } = await import('@happier-dev/plugin-sdk/database');
        const home = rpcHomes.get('server-client-action')!;
        const account = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier(home.id));
        const guest = mount === 'Environment shared with a guest';
        const scope = { accountId: account.scope.accountId, machineId: 'machine-1' };
        const environment = mount !== 'worktree' ? { serverId: account.scope.serverId, projectSourceId: 'harbor',
            environmentId: 'review' } : undefined;
        const identity = environment
            ? { pluginId: DATABASE_PLUGIN_ID_V1, localId: databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1) }
            : { pluginId: CALLER_PLUGIN_ID, localId: 'run-cancellable' };
        const statement = environment ? DatabaseReadStatementInputV1Schema.parse({
            operation: 'statement.run', mode: 'read', statement: { sql: 'SELECT 1', parameters: [] },
            target: { kind: 'deployment_service', environment, deploymentId: 'release',
                targetLinkId: 'link', serviceId: 'database', database: 'app' },
        }) : {};
        const actionId = buildQualifiedPluginContributionKey(identity);
        const projection = PluginProjectedActionV2Schema.parse({ ...resolveDaemonTargetAction(identity),
            operation: { version: 1, cancellation: 'supported', visibility: 'activity', progress: 'indeterminate',
                presentation: { onStart: 'activity' } } });
        const store = createActionOperationStore();
        const runner = createActionOperationRunner({ store, resolveAction: id => ({ actionId: id, title: 'Run', operation: environment ? databaseActionMetadata[DATABASE_STATEMENT_RUN_ACTION_ID_V1].operation : projection.operation }) });
        const stop = new AbortController();
        const fixtureLifetime = new AbortController();
        const onSettled = vi.fn();
        const custodian = { accountId: 'environment-owner', displayName: 'Environment owner' };
        const ownerScope = { ...scope, accountId: custodian.accountId };
        const executeQuery = async ({ signal }: { signal: AbortSignal }) => {
            await new Promise<void>(resolve => {
                signal.addEventListener('abort', () => resolve(), { once: true });
                fixtureLifetime.signal.addEventListener('abort', () => resolve(), { once: true });
            });
            return signal.aborted
                ? { ok: false as const, errorCode: 'cancelled', error: 'cancelled' }
                : { ok: true as const, result: null };
        };
        const execute: NonNullable<DispatchPluginSurfaceActionInput['hostAction']>['execute'] = async (_id, input, context) => {
            expect(context?.externalActionTarget).toEqual({ kind: 'machine', machineId: scope.machineId });
            const dispatchSignal = context?.signal;
            const operation = runner.observe({ actionId, requestId: context?.actionRequestId, input, scope, cancellation: 'supported',
                execute: executeQuery });
            // The request transport drops its response on abort while an already
            // admitted operation continues at its owner.
            if (!dispatchSignal) return operation;
            let detachAbort = () => {};
            const disconnected = new Promise<never>((_resolve, reject) => {
                const abort = () => reject(new DOMException('Request detached', 'AbortError'));
                detachAbort = () => dispatchSignal.removeEventListener('abort', abort);
                dispatchSignal.addEventListener('abort', abort, { once: true });
                if (dispatchSignal.aborted) abort();
            });
            try { return await Promise.race([operation, disconnected]); }
            finally { detachAbort(); }
        };
        if (guest) {
            const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
            const { ACTION_OPERATION_LIST_ACTION_ID_V1, ACTION_OPERATION_CANCEL_ACTION_ID_V1 } =
                await import('@happier-dev/protocol/actions/operations/actionIdsV1');
            const { ActionOperationListActionInputV1Schema } = await import('@happier-dev/protocol/actions/specs/actionOperations');
            const { ActionOperationAddressV1Schema } = await import('@happier-dev/protocol/actions/operations/addressV1');
            const homeBinding = { serverUrl: home.serverUrl, serverIdentityId: 'srv_client_action', accountId: scope.accountId,
                custodian, machineId: scope.machineId, tokenEpoch: 0, requesterInvocation: 'optional' as const };
            const list = await createExternalActionAccountHttpBoundary({ ...homeBinding, actionId: ACTION_OPERATION_LIST_ACTION_ID_V1,
                execute: (input, { authorization }) => {
                    expect(authorization?.binding.requesterOperationRead).toBe(true);
                    const { requestIdentity } = ActionOperationListActionInputV1Schema.parse(input);
                    return store.list({ ...scope, accountId: authorization!.binding.accountId, requestIdentity });
                },
            });
            const cancel = await createExternalActionAccountHttpBoundary({ ...homeBinding, actionId: ACTION_OPERATION_CANCEL_ACTION_ID_V1,
                execute: (input, { authorization }) => {
                    expect(authorization?.binding.requesterOperationRead).toBe(true);
                    const { operationId } = ActionOperationAddressV1Schema.parse(input);
                    return runner.cancel({ ...scope, accountId: authorization!.binding.accountId }, operationId);
                },
            });
            network.setHttpResponder(async (url, init) => {
                const route = new URL(String(url));
                return await list.handle(route, init) ?? await cancel.handle(route, init)
                    ?? createEmptyAccountBootstrapHttpResponse(route.pathname, init);
            });
        }
        network.setRpcResponder(async request => {
            if (guest && (request.method === ACTION_OPERATION_RPC_METHODS_V2.list
                || request.method === ACTION_OPERATION_RPC_METHODS_V1.cancel)) {
                return { error: 'Machine access denied', errorCode: 'forbidden' };
            }
            if (request.method === ACTION_OPERATION_RPC_METHODS_V2.list) {
                const { requestIdentity } = request.payload as { requestIdentity: { actionId: string; requestId: string } };
                return store.list({ ...scope, requestIdentity });
            }
            if (request.method === ACTION_OPERATION_RPC_METHODS_V1.cancel) {
                return runner.cancel(scope, (request.payload as { operationId: string }).operationId);
            }
            return answerActionSchemasRead(request);
        });
        const controls = createPluginSurfaceActionControls({ pluginId: identity.pluginId, surfaceId: surfaceContext().surfaceId,
            hostAction: { execute, context: { serverId: account.scope.serverId, runtimeAccountId: scope.accountId } },
            ...(environment
                ? { environmentDatabaseTarget: { kind: 'deploymentEnvironment', controllerMachineId: scope.machineId, ...environment } }
                : { resolveContributedAction: resolveExactClientAction(projection), readMountedActionMachineId: () => scope.machineId }),
            projectionScope: account.scope, signal: fixtureLifetime.signal, isPageFromOwnComputer: () => true, isCurrent: account.isCurrent,
            captureCurrentBinding: () => account.isCurrent });
        const requestSurface = surfaceContext();
        const host = createPluginSurfaceHostApi({ surfaceContext: requestSurface, handlers: { actionControl: controls.handleRequest } });
        const carrier = await physicalHostApiCarrier('react-native', host, account.isCurrent, 'plain', requestSurface);
        let pressed: Promise<void> | undefined;
        let ownerQuery: ReturnType<typeof runner.observe> | undefined;
        try {
            await carrier.api.actionControl({ action: identity, presentation: { title: 'Run' } },
                { prepare: () => ({ input: PluginUiJsonValueV1Schema.parse(statement) }), onSettled }, { signal: stop.signal });
            pressed = controls.press(controls.getSnapshot()[0]!.id);
            await vi.waitFor(() => expect(store.list(scope).items[0]?.state,
                'The mounted Run must reach the operation owner before Stop').toBe('running'), { timeout: 2_000 });
            if (guest) {
                ownerQuery = runner.observe({ actionId, requestId: store.list(scope).items[0]!.requestId, input: statement,
                    scope: ownerScope, cancellation: 'supported', execute: executeQuery });
                await vi.waitFor(() => expect(store.list(ownerScope).items[0]?.state).toBe('running'));
            }
            stop.abort();
            await vi.waitFor(() => expect(store.list(scope).items[0]?.state,
                `Machine requests: ${network.requests.map(request => request.method).join(', ')}`).toBe('cancelled'), { timeout: 2_000 });
            await pressed;
            if (guest) expect(store.list(ownerScope).items[0]?.state).toBe('running');
            expect(onSettled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ok: false, errorCode: 'cancelled' }));
        } finally {
            fixtureLifetime.abort();
            controls.dispose(); host.dispose?.();
            await pressed;
            await ownerQuery;
            await carrier.dispose(); account.retire(); actionOperationStore.reset();
        }
    });

    it('keeps mounted entity drops on the real approval/provenance and explicit-waiver front door', async () => {
        const custody = { kind: 'development' as const, registeredRootId: 'caller-root' };
        const approval = await runMountedHomeApproval(custody, false, true);
        expect(approval.dropOutcome).toMatchObject({ status: 'refused', reason: { code: 'approval_required' } });
        expect(approval.effectsAtDrop).toEqual([]);
        expect(approval.stored()).toMatchObject({ executionOriginV1: { caller: { kind: 'plugin', pluginId: CALLER_PLUGIN_ID, sourceCustody: custody } } });
        const waiver = await runMountedHomeApproval(custody, false, true, true);
        expect(waiver.dropOutcome).toEqual({ status: 'applied' });
        expect(waiver.effectsAtDrop).toHaveLength(1);
        expect(waiver.stored()).toBeNull();
    });
    it('requires real UI approval for an automated nested mutation and retains an issued acknowledgement loss as unknown', async () => {
        const nestedIdentity = { pluginId: CALLER_PLUGIN_ID, localId: 'change-remote' };
        const nestedAction = PluginProjectedActionV2Schema.parse({
            id: nestedIdentity.localId, pluginId: nestedIdentity.pluginId, occurrenceId: `occurrence-${CALLER_PLUGIN_ID}`,
            title: 'Change remote state', scopes: ['global'], surfaces: ['agent'], execution: { target: 'daemon' },
            dangerLevel: 'writesRemote', confirmation: { title: 'Apply change?' }, available: true,
        });
        let confirm!: () => void;
        let dialogShown!: () => void;
        const shown = new Promise<void>((resolve) => { dialogShown = resolve; });
        nestedActionConfirmation.onShow = (approve) => { confirm = approve; dialogShown(); };
        const requests: unknown[] = [];
        daemonRpc.mockImplementation(async (request: Readonly<{ method: string; payload?: unknown; onIssued?: () => void }>) => {
            if (request.method !== RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) return answerActionSchemasRead(request);
            requests.push(request.payload);
            throw new Error('acknowledgement lost after the nested mutation was emitted');
        });
        const authorErrors: unknown[] = [];
        const activation = createClientActionActivation({
            surfaces: ['agent'], handler: async (_input, context) => {
                try { return await context.ui.executeAction(nestedIdentity, {}); }
                catch (error) { authorErrors.push(error); throw error; }
            },
        });
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const pending = dispatchPluginSurfaceAction({
                action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, invocationSurface: 'agent',
                resolveContributedAction: (identity) => identity.localId === nestedIdentity.localId ? nestedAction : resolveExactClientAction(activation.action)(identity),
                clientAction: {},
            });
            await shown;
            expect(requests).toEqual([]);
            confirm();
            expect(await pending).toMatchObject({ ok: false, code: 'timeout', reason: 'plugin_ui_action_outcome_unknown' });
            expect(authorErrors).toEqual([expect.objectContaining({ code: 'plugin_action_outcome_unknown' })]);
            const { isPluginActionHandlerInvocationNotStartedAdvisory } = await import('@happier-dev/plugin-sdk/actions');
            expect(isPluginActionHandlerInvocationNotStartedAdvisory(authorErrors[0])).toBe(false);
            expect(requests).toEqual([expect.objectContaining({ executionSurface: 'agent', presentUserIntent: 'confirmed', invocation: expect.objectContaining({ kind: 'clientPluginAction' }) })]);
            expect(DaemonPluginStructuredMessageActionExecuteRequestSchema.safeParse(requests[0]).success).toBe(true);
        } finally { nestedActionConfirmation.onShow = null; await activation.composition.unload(); }
    });

    it.each(['invalid draft', 'prepared execution', 'server draft'] as const)('selects a daemon review operation on the checkout chosen by an Account Action (%s)', async mode => {
        const { DaemonPluginUiTargetedContributionsReadResponseSchema, DaemonPluginStructuredMessageActionExecuteResponseSchema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
        const { PLUGIN_MANIFEST: triage } = await import('../../../../../../packages/plugins/triage/src/manifest');
        const { PLUGIN_MANIFEST: github } = await import('../../../../../../packages/plugins/scm-github/src/manifest');
        const { createTriageSourceV1Fixture } = await import('@happier-dev/triage-protocol/testing/v1');
        const { TriageSourceCredentialInputsV1 } = await import('@happier-dev/triage-protocol/v1');
        const lifetime = clientAccountLifetime();
        const manifests = [triage, github].map(manifest => {
            const parsed = ingestPluginManifestV2(manifest);
            if (!parsed.ok) throw new Error('Canonical manifest must ingest');
            return parsed.manifest;
        });
        const graphs = new Map(manifests.filter(manifest => manifest.id === triage.id).map(manifest => {
            const declaration = manifest.contributes.actions.find(action => action.id ===
                (manifest.id === triage.id ? 'actions/read-v1' : 'triage/prepare-github-review-workspace'))!;
            if (declaration.execution.target !== 'account') throw new Error('Expected Account Action');
            const artifactId = declaration.execution.account.artifactId;
            return [manifest.id, { declaration, graph: { ...CLIENT_ACTION_ARTIFACT_GRAPH, artifactId,
                entry: `react-native/${artifactId}/entry.cjs.bundle`,
                files: CLIENT_ACTION_ARTIFACT_GRAPH.files.map(file => ({ ...file,
                    relativePath: `react-native/${artifactId}/entry.cjs.bundle` })),
                executable: { exports: [declaration.execution.account.exportName] } } }];
        }));
        replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
            availabilityCursor: 1, materializations: [], snapshots: [], intentReads: manifests.map(manifest => ({
                pluginId: manifest.id, response: { availabilityCursor: 1, hostingCapability: { enabled: false },
                    packageAssets: [], uiArtifacts: [], intent: { pluginId: manifest.id, desiredVersion: manifest.version,
                        enabled: true, offlineUiHosting: 'disabled', writableCollections: [], revision: 'one' },
                    release: { ref: { pluginId: manifest.id, version: manifest.version },
                        archiveDigestSha256: `sha256:${'a'.repeat(64)}`, normalizedManifest: manifest,
                        collectionContracts: [], uiSlots: graphs.has(manifest.id) ? [{ contributionId: graphs.get(manifest.id)!.declaration.id,
                            tier: 'reactNative', platform: 'web', artifactId: graphs.get(manifest.id)!.graph.artifactId,
                            artifactDigest: graphs.get(manifest.id)!.graph.digest,
                            hostUiApiRange: graphs.get(manifest.id)!.graph.hostUiApiRange, artifactGraph: graphs.get(manifest.id)!.graph }] : [], packageAssetArchive: {
                            archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
                },
            })),
        } });
        const selected = readPluginAccountAvailability(lifetime.scope).readCurrentAccountExecution(triage.id);
        if (selected.kind !== 'available') throw new Error('Expected Triage Account execution');
        const declaration = manifests[0]!.contributes.actions.find(action => action.id === 'actions/read-v1')!;
        if (declaration.execution.target !== 'account') throw new Error('Expected Account Action');
        const { Modal } = await import('@/modal');
        const { applyProjectAccountRowsFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const storage = getStorage();
        const previous = storage.getState();
        const serverId = resolveServerProfileScopeIdForIdentifier(lifetime.scope.serverId);
        const checkout = { id: 'review-project', serverId, machineId: 'chosen-review-machine',
            rootPath: '/review', createdAtMs: 1 };
        vi.spyOn(Modal, 'show').mockImplementation(config => {
            if (config.props && 'onResolve' in config.props && typeof config.props.onResolve === 'function') {
                const resolve = config.props.onResolve;
                queueMicrotask(() => resolve({
                    executionTarget: { serverId, machineId: checkout.machineId },
                    directory: { kind: 'path', path: checkout.rootPath },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                }));
                return 'review-server-draft';
            }
            if (config.props && 'form' in config.props) {
                const form = config.props.form as import('@/components/plugins/actions/pluginContributedActionController').PluginContributedActionSelectionForm;
                queueMicrotask(() => { form.replaceInput(validDraft); void form.submit(); });
                return 'review-input';
            }
            if (config.props && 'onConfirm' in config.props && typeof config.props.onConfirm === 'function') {
                const confirm = config.props.onConfirm;
                queueMicrotask(() => confirm());
                return 'review-current-intent';
            }
            const props = config.props as import('@/components/ui/selectionList').SelectionListProps;
            const section = props.rootStep?.sections[0];
            if (section?.kind !== 'dynamic') throw new Error('Expected saved project picker');
            queueMicrotask(() => {
                void section.resolve('', new AbortController().signal).then(({ options }) => options[0]?.onSelect?.());
            });
            return 'review-placement';
        });
        const githubDeclaration = manifests[1]!.contributes.actions.find(action => action.id === 'triage/prepare-github-review-workspace')!;
        clientActionSchemasByQualifiedId.set(`${github.id}/${githubDeclaration.id}`, { inputSchema: githubDeclaration.inputSchema });
        const reviewOccurrenceId = `${github.id}:75`;
        const githubContributions = manifests[1]!.contributes.targetedPluginContributions.filter(contribution => contribution.target.pluginId === triage.id);
        const targetedActionIds = new Set(githubContributions.flatMap(contribution => Object.values(contribution.operations)));
        const targetedRendererIds = new Set(githubContributions.flatMap(contribution => Object.values(contribution.surfaces ?? {})
            .flatMap(surface => [surface.renderer, ...(surface.fallbackRenderers ?? [])])));
        const targetedResponse = DaemonPluginUiTargetedContributionsReadResponseSchema.parse({
            status: 'sourceDeclarations', pluginId: triage.id, sourceDeclarations: [{
                occurrenceId: reviewOccurrenceId,
                sourceCustody: { kind: 'development', registeredRootId: 'chosen-github-root' },
                manifest: { id: github.id, contributes: {
                    actions: manifests[1]!.contributes.actions.filter(action => targetedActionIds.has(action.id)),
                    pluginContributionPoints: [], targetedPluginContributions: githubContributions,
                    ui: { renderers: manifests[1]!.contributes.ui.renderers.filter(renderer => targetedRendererIds.has(renderer.id)) },
                } },
            }],
        });
        const fixtureDraft = createTriageSourceV1Fixture().prepareReviewWorkspaceInput;
        const nativeService = { pluginId: github.id, localId: 'github-account' };
        const validDraft = TriageSourceCredentialInputsV1.prepareReviewWorkspace.parse({ ...fixtureDraft,
            instance: { ...fixtureDraft.instance, instance: { ...fixtureDraft.instance.instance,
                source: { pluginId: github.id, localId: 'github-forge' } },
                binding: { purpose: 'github-connected-account', source: 'native', service: nativeService } },
            workspace: { serverId, machineId: checkout.machineId, rootPath: checkout.rootPath },
        });
        const githubAction = PluginProjectedActionV2Schema.parse({ ...resolveDaemonTargetAction({ pluginId: github.id, localId: githubDeclaration.id }),
            title: githubDeclaration.title, execution: githubDeclaration.execution,
            scopes: githubDeclaration.scopes, surfaces: githubDeclaration.surfaces,
            dangerLevel: githubDeclaration.dangerLevel, confirmation: githubDeclaration.confirmation,
            readOnly: githubDeclaration.readOnly, sessionTarget: githubDeclaration.sessionTarget,
            ...(mode !== 'invalid draft' ? { inputHints: githubDeclaration.inputHints } : {}),
            confirmationWhen: githubDeclaration.confirmationWhen,
            occurrenceId: reviewOccurrenceId });
        let chosenProjectionReads = 0;
        network.setRpcResponder(async request => {
            const schemas = answerActionSchemasRead(request);
            if (schemas !== undefined) return schemas;
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) return targetedResponse;
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_FORM_CONNECTED_ACCOUNT_OPTIONS_RESOLVE) {
                return { ok: true, options: [{ value: nativeService, label: 'GitHub CLI', nativeServicePath: 'instance.binding.service' }] };
            }
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
                return DaemonPluginStructuredMessageActionExecuteResponseSchema.parse({ ok: false, code: 'unavailable',
                    message: 'Fixture daemon preparation unavailable' });
            }
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                chosenProjectionReads++;
                return { protocolVersion: 1, projectionDigest: 'review-source', projection: {
                    v: 2, generation: 1, familiesById: {}, installedPackagesById: { [github.id]: {
                        id: github.id, displayName: 'GitHub', version: github.version, enabled: true,
                        source: { kind: 'localPath', locator: 'github' } } },
                    actionsById: { [`${github.id}/${githubDeclaration.id}`]: githubAction },
                } };
            }
            throw new Error(`Unexpected RPC ${request.method}`);
        });
        const activation = createClientActionActivation({ pluginId: triage.id, localId: declaration.id,
            accountPlacement: true, accountLifetime: lifetime,
            accountManifest: { ...manifests[0]!, contributes: { ...manifests[0]!.contributes,
                actions: [declaration], resources: [], connectedAccountDescriptors: [] } },
            accountActionDeclaration: declaration, occurrenceId: selected.custodyId,
            artifactGraph: { ...CLIENT_ACTION_ARTIFACT_GRAPH, artifactId: declaration.execution.account.artifactId,
                entry: `react-native/${declaration.execution.account.artifactId}/entry.cjs.bundle`,
                files: CLIENT_ACTION_ARTIFACT_GRAPH.files.map(file => ({ ...file,
                    relativePath: `react-native/${declaration.execution.account.artifactId}/entry.cjs.bundle` })),
                executable: { exports: [declaration.execution.account.exportName] } },
            // Keep the real target declaration, input selector and schema owners.
            // Exercise schema refusal and prepared execution through the same canonical source identity.
            inputSchema: {}, accountHandler: async (_value, context) => {
                const snapshot = await context.ui!.context();
                const operation = snapshot.targetedContributions?.points.flatMap(point => point.protocols)
                    .flatMap(protocol => protocol.contributions).flatMap(contribution => contribution.operations)
                    .find(operation => operation.role === 'prepareReviewWorkspace' && operation.action.pluginId === github.id);
                if (!operation) throw new Error('Expected real GitHub review operation');
                expect(operation.contributor.occurrenceId).not.toBe(reviewOccurrenceId);
                if (mode === 'server draft') {
                    await context.ui!.selectActionInput({ hostAction: { action: 'session.spawn_new', projection: 'serverStartDraft' },
                        draft: { executionTarget: { serverId, machineId: checkout.machineId }, directory: checkout.rootPath } });
                } else {
                    await context.ui!.selectActionInput({ hostAction: { action: 'session.spawn_new', projection: 'sessionPlacement' }, projectQuery: { kind: 'saved' } });
                }
                try {
                    const result = await context.ui!.selectActionInput({ operation, draft: mode === 'invalid draft' ? {} : validDraft });
                    if (mode === 'invalid draft' || result.kind !== 'submitted') return result;
                    await context.ui!.openNewSession({ checkoutIntent: 'preparedReviewWorkspace' }, {
                        preparedReviewWorkspace: { operation, result },
                    });
                    return null;
                }
                catch (error) {
                    if (!isPluginError(error)) throw error;
                    return { code: error.code, data: error.data };
                }
            } });
        await activation.composition.unload();
        try {
            storage.getState().activateProfileScope(lifetime.scope);
            applyProjectAccountRowsFixture(storage, { workspaceRefs: [checkout] });
            await activation.composition.reconcile([activation.activation]);
            const outcome = await dispatchPluginSurfaceAction({ action: { pluginId: triage.id, localId: declaration.id },
                input: { v: 1 }, pluginUiProjection: activation.projection,
                resolveContributedAction: identity => identity.pluginId === github.id
                    ? githubAction : resolveExactClientAction(activation.action)(identity), clientAction: {},
            });
            expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true, result: {
                ...(mode === 'invalid draft'
                    ? { code: 'invalid_payload', data: { diagnostics: [expect.objectContaining({ code: 'invalid_draft' })] } }
                    : { code: 'unavailable' }),
            } });
            if (mode !== 'invalid draft') {
                expect(network.requests.filter(request => request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE), JSON.stringify(outcome))
                    .toEqual([expect.objectContaining({ targetId: checkout.machineId, payload: expect.objectContaining({
                        expectedContributorOccurrenceId: reviewOccurrenceId, input: validDraft,
                    }) })]);
            }
            expect(chosenProjectionReads).toBeGreaterThan(0);
            expect(network.requests.filter(request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)
                .map(request => request.targetId)).toEqual([checkout.machineId]);
            expect(network.requests.filter(request => request.method === RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ)
                .map(request => request.targetId)).toEqual([checkout.machineId]);
        } finally { storage.setState(previous); await activation.composition.unload(); lifetime.retire(); }
    });

    it('selects an Account Session through a registered Account Action without Machine authority', async () => {
        const { Modal } = await import('@/modal');
        const { createTriageConfiguredActionHost } = await import('../../../../../../packages/plugins/triage/src/actions/configuredActionHost');
        const accountLifetime = clientAccountLifetime();
        const serverId = resolveServerProfileScopeIdForIdentifier(accountLifetime.scope.serverId);
        let methods: readonly string[] | undefined;
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime, readOnly: true,
            accountHandler: async (_input, context) => {
                const host = createTriageConfiguredActionHost(context);
                methods = host.version().methods;
                const selected = await host.selectActionInput({
                    hostAction: { action: 'session.transcript.get', projection: 'sessionAddress' },
                });
                return { methods: [...host.version().methods], selected };
            },
        });
        const shown: string[] = [];
        // Native modal presentation is the person/platform boundary; the
        // Account activation, dispatch, configured adapter and selector are real.
        const show = vi.spyOn(Modal, 'show').mockImplementation(config => {
            const props = config.props as Readonly<{ sourceServerId: string; selectionOnly: boolean;
                onResolve: (selection: Readonly<{ kind: 'existingSession'; serverId: string; sessionId: string }>) => void }>;
            expect(props.selectionOnly).toBe(true);
            shown.push(props.sourceServerId);
            queueMicrotask(() => props.onResolve({ kind: 'existingSession',
                serverId: props.sourceServerId, sessionId: 'account-selected-session' }));
            return 'account-session-selection';
        });
        const hide = vi.spyOn(Modal, 'hide').mockImplementation(() => {});
        try {
            await activation.composition.reconcile([activation.activation]);
            const result = await dispatchPluginSurfaceAction({
                action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id },
                pluginUiProjection: activation.projection,
                resolveContributedAction: resolveExactClientAction(activation.action), clientAction: {},
            });
            expect(methods, JSON.stringify(result)).toContain('selectActionInput');
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { methods: expect.arrayContaining(['selectActionInput']),
                selected: { kind: 'sessionAddress', session: { serverId,
                    sessionId: 'account-selected-session' } } } });
            expect(shown).toEqual([serverId]);
        } finally {
            show.mockRestore(); hide.mockRestore();
            await activation.composition.unload(); accountLifetime.retire();
        }
    });

    it('opens the canonical Automation Event editor through a registered client Action', async () => {
        const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
        const { consumeWorkflowEditorDraftSeed } = await import('@/sync/domains/workflows/workflowEditorDraftSeed');
        const previousScope = getStorage().getState().profileScope;
        const previousSnapshot = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        const accountLifetime = clientAccountLifetime();
        getStorage().setState({ profileScope: accountLifetime.scope });
        publishAppliedActiveServerSnapshot({ serverId: accountLifetime.scope.serverId,
            serverUrl: 'https://client-action.example', generation: 0 });
        const intent = { eventRef: { pluginId: CALLER_PLUGIN_ID, localId: 'service-health' },
            monitoringMachineId: 'chosen-observer', setupInput: { subject: 'watched-service' } };
        const activation = createClientActionActivation({ accountLifetime, handler: async (_input, context) => {
            await context.ui.openAutomationEvent(intent);
            return null;
        } });
        newSessionNavigation.mockClear();
        let seedId: string | undefined;
        try {
            await activation.composition.reconcile([activation.activation]);
            await expect(dispatchPluginSurfaceAction({
                action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id },
                resolveContributedAction: resolveExactClientAction(activation.action), clientAction: {},
            })).resolves.toMatchObject({ ok: true, result: null });
            const route = newSessionNavigation.mock.calls[0]?.[0] as Readonly<{
                pathname: string; params: { id: string; definitionDraftSeedId: string; serverId: string };
            }>;
            expect(route.pathname).toBe('/workflows/[id]');
            expect(Object.keys(route.params).sort()).toEqual(['definitionDraftSeedId', 'id', 'serverId']);
            expect(route.params.id).toBe('new');
            seedId = route.params.definitionDraftSeedId;
            expect(readWorkflowDefinitionDraftSeed(seedId, accountLifetime.scope)).toMatchObject({ initialView: 'sentence', eventSeed: intent });
        } finally {
            if (seedId) consumeWorkflowEditorDraftSeed(seedId);
            await activation.composition.unload(); accountLifetime.retire();
            getStorage().setState({ profileScope: previousScope });
            publishAppliedActiveServerSnapshot(previousSnapshot, previousAvailable);
        }
    });

    it('keeps Set it up on the invoking browser with an eligible own Machine instead of an empty headless placement choice', async () => {
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/triage/src/manifest');
        const { TRIAGE_RUN_CONFIGURED_ACTION_LOCAL_ID_V1 } = await import('../../../../../../packages/plugins/triage/src/actions/configuredActionRunProtocol');
        const { TriageSessionHandoffResultV1Schema } = await import('@happier-dev/triage-protocol/v1');
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
        await prepareSessionDraftPersistenceStorage();
        const lifetime = clientAccountLifetime();
        const previous = getStorage().getState();
        const declaration = PLUGIN_MANIFEST.contributes.actions.find(action => action.id === TRIAGE_RUN_CONFIGURED_ACTION_LOCAL_ID_V1);
        if (declaration?.execution.target !== 'account') throw new Error('Expected the Account handoff declaration');
        const target = declaration.execution.account;
        const artifactPath = `react-native/${target.artifactId}/entry.cjs.bundle`;
        const subject = { kind: 'deploymentEnvironment', serverId: lifetime.scope.serverId, environmentId: 'serving-environment' } as const;
        const input = { v: 1, handoff: { task: 'investigate', configuredActionId: 'deployments.set-up',
            context: { kind: 'failure', subject }, evidence: [{ kind: 'failure', subject }],
            sessionChoice: { kind: 'new' }, agentChoice: { kind: 'configured' }, delivery: 'compose' } };
        const emptyHeadlessChoice = TriageSessionHandoffResultV1Schema.parse({ kind: 'placement_choice_required',
            reason: 'ambiguous_workspace', candidates: [], agents: [] });
        let relayed = 0;
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://server-client-action',
            serverIdentityId: 'srv_client_action', accountId: lifetime.scope.accountId, machineId: 'setup-machine',
            actionId: 'action.invoke', tokenEpoch: 0, execute: async () => {
                relayed++;
                return { v: 1, handoff: emptyHeadlessChoice };
            } });
        const machine = createHydratedPlainMachineFixture({ id: boundary.machine.id, accountId: lifetime.scope.accountId,
            machine: { activeAt: Date.now(), access: boundary.machine.access } });
        onTestFinished(() => getStorage().setState({ profileScope: previous.profileScope,
            machineRecordsByServerId: previous.machineRecordsByServerId, machineDisplayById: previous.machineDisplayById,
            machinePresenceById: previous.machinePresenceById, machinePresenceByServerId: previous.machinePresenceByServerId }));
        network.setHttpResponder(async (url, init) => {
            const endpoint = new URL(String(url));
            if (endpoint.pathname === '/v1/machines/read-batch') {
                return createMachineReadBatchResponseFixture(init?.body, id => id === machine.id ? boundary.machine : null);
            }
            return await boundary.handle(endpoint, init) ?? createEmptyAccountBootstrapHttpResponse(endpoint.pathname, init);
        });
        await publishMachineInventoryForTest(lifetime.scope, [machine]);
        const activation = createClientActionActivation({ pluginId: PLUGIN_MANIFEST.id, localId: declaration.id,
            accountPlacement: true, accountLifetime: lifetime, accountActionDeclaration: declaration,
            confirmationWhen: declaration.confirmationWhen,
            inputSchema: declaration.inputSchema, outputSchema: declaration.resultSchema,
            artifactGraph: PluginUiArtifactsManifestEntryV2Schema.parse({ ...CLIENT_ACTION_ARTIFACT_GRAPH,
                artifactId: target.artifactId, executable: { exports: [target.exportName] }, entry: artifactPath,
                files: CLIENT_ACTION_ARTIFACT_GRAPH.files.map(file => ({ ...file, relativePath: artifactPath })),
            }),
            accountHandler: async (_input, context) => {
                if (!context.ui) throw new Error('Invoking UI capability was lost');
                await context.ui.openNewSession({ prompt: 'Inspect the serving Environment and its existing Compose file before changing it.' });
                return { v: 1, handoff: { kind: 'composed', destination: { kind: 'newSessionDraft' } } };
            } });
        newSessionNavigation.mockClear();
        accountBrowserRelay.enabled = true;
        await activation.composition.unload();
        let finiteActivation: ReturnType<typeof createClientActionActivation> | undefined;
        try {
            await activation.composition.reconcile([activation.activation]);
            const outcome = await dispatchPluginSurfaceAction({ action: { pluginId: PLUGIN_MANIFEST.id, localId: declaration.id },
                input, resolveContributedAction: resolveExactClientAction(activation.action), clientAction: {} });
            expect(outcome).toEqual({ ok: true, result: { v: 1, handoff: { kind: 'composed', destination: { kind: 'newSessionDraft' } } } });
            expect(relayed).toBe(0);
            const route = newSessionNavigation.mock.calls[0]?.[0] as Readonly<{ pathname: string; params: { draftId: string } }>;
            expect(route.pathname).toBe('/new');
            const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
            expect(readNewSessionDraftFromRepository({ scope: lifetime.scope, draftId: route.params.draftId }))
                .toMatchObject({ input: 'Inspect the serving Environment and its existing Compose file before changing it.' });
            await activation.composition.unload();
            finiteActivation = createClientActionActivation({ accountPlacement: true, accountLifetime: lifetime,
                accountHandler: () => { throw new Error('Finite Account work must keep the Machine relay'); } });
            const finiteIdentity = { pluginId: CALLER_PLUGIN_ID, localId: finiteActivation.action.id };
            const { buildDeferredDaemonProjectionSections } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
            const receiver = buildDeferredDaemonProjectionSections({ protocolVersion: 1, projectionDigest: 'd'.repeat(64),
                projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1, actionsById: {
                    [buildQualifiedPluginContributionKey(finiteIdentity)]: createClientTargetAction({ identity: finiteIdentity, accountPlacement: true }),
                } }) });
            daemonRpc.mockImplementation(async (request: { method: string; machineId: string;
                payload?: { sectionRead?: { digest: string; offset: number; includeDigests?: readonly string[] } } }) => {
                if (request.method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE || request.machineId !== machine.id) {
                    return answerActionSchemasRead(request);
                }
                const read = request.payload?.sectionRead;
                return read ? receiver.read(read.digest, read.offset, read.includeDigests) : receiver.manifest;
            });
            await finiteActivation.composition.unload();
            await finiteActivation.composition.reconcile([finiteActivation.activation]);
            await expect(dispatchPluginSurfaceAction({ action: { pluginId: CALLER_PLUGIN_ID, localId: finiteActivation.action.id },
                input: {}, resolveContributedAction: resolveExactClientAction(finiteActivation.action), clientAction: {} }))
                .resolves.toEqual({ ok: true, result: { v: 1, handoff: emptyHeadlessChoice } });
            expect(relayed).toBe(1);
        } finally {
            accountBrowserRelay.enabled = false;
            await finiteActivation?.composition.unload();
            await activation.composition.unload(); lifetime.retire();
            getStorage().setState({ machines: previous.machines, machineListByServerId: previous.machineListByServerId,
                machineListStatusByServerId: previous.machineListStatusByServerId });
        }
    });

    it('keeps the selected upload on the browser while ordinary finite Account work relays', async () => {
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { buildDeferredDaemonProjectionSections } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
        const lifetime = clientAccountLifetime();
        const previous = getStorage().getState();
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://server-client-action',
            serverIdentityId: 'srv_client_action', accountId: lifetime.scope.accountId, machineId: 'upload-machine',
            actionId: 'action.invoke', tokenEpoch: 0, execute: async () => ({ retainedBrowserUpload: false }) });
        const machine = createHydratedPlainMachineFixture({ id: boundary.machine.id, accountId: lifetime.scope.accountId,
            machine: { activeAt: Date.now(), access: boundary.machine.access } });
        network.setHttpResponder(async (url, init) => {
            const endpoint = new URL(String(url));
            if (endpoint.pathname === '/v1/machines/read-batch') {
                return createMachineReadBatchResponseFixture(init?.body, id => id === machine.id ? boundary.machine : null);
            }
            return await boundary.handle(endpoint, init) ?? createEmptyAccountBootstrapHttpResponse(endpoint.pathname, init);
        });
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime: lifetime,
            accountHandler: () => ({ retainedBrowserUpload: true }) });
        const identity = { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id };
        const receiver = buildDeferredDaemonProjectionSections({ protocolVersion: 1, projectionDigest: 'd'.repeat(64),
            projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1, actionsById: {
                [buildQualifiedPluginContributionKey(identity)]: createClientTargetAction({ identity, accountPlacement: true }),
            } }) });
        daemonRpc.mockImplementation(async (request: { method: string; machineId: string;
            payload?: { sectionRead?: { digest: string; offset: number; includeDigests?: readonly string[] } } }) => {
            if (request.method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE || request.machineId !== machine.id) {
                return answerActionSchemasRead(request);
            }
            const read = request.payload?.sectionRead;
            return read ? receiver.read(read.digest, read.offset, read.includeDigests) : receiver.manifest;
        });
        accountBrowserRelay.enabled = true;
        try {
            await publishMachineInventoryForTest(lifetime.scope, [machine]);
            await activation.composition.unload();
            await activation.composition.reconcile([activation.activation]);
            const common = { action: identity, resolveContributedAction: resolveExactClientAction(activation.action), clientAction: {} };
            const file = new Blob(['selected image']);
            const source = { sourceId: 'selected-image', sizeBytes: file.size,
                sha256: '2b490d72d0c0cca5df66413ec67efd745df824752a3f366e1062f903a37624e7' };
            await expect(dispatchPluginSurfaceAction({ ...common, input: { source }, actionFile: { file, source } }))
                .resolves.toEqual({ ok: true, result: { retainedBrowserUpload: true } });
            await expect(dispatchPluginSurfaceAction({ ...common, input: {} }))
                .resolves.toEqual({ ok: true, result: { retainedBrowserUpload: false } });
        } finally {
            accountBrowserRelay.enabled = false;
            await activation.composition.unload();
            lifetime.retire();
            getStorage().setState({ profileScope: previous.profileScope, machines: previous.machines,
                machineRecordsByServerId: previous.machineRecordsByServerId, machineDisplayById: previous.machineDisplayById,
                machinePresenceById: previous.machinePresenceById, machinePresenceByServerId: previous.machinePresenceByServerId,
                machineListByServerId: previous.machineListByServerId, machineListStatusByServerId: previous.machineListStatusByServerId });
        }
    });

    it.each(['parent', 'unadmitted', 'child'] as const)('keeps a nested Account Action on its admitted own or managed shared Machine (%s binding)', async bindingOwner => {
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/triage/src/manifest');
        const { createTriageReadTaskOriginErrorActionHandler } = await import('../../../../../../packages/plugins/triage/src/actions/taskOrigin');
        const { TRIAGE_TASKS_READ_ORIGIN_ERROR_ACTION_LOCAL_ID_V1, TriageReadTaskOriginErrorInputV1Schema } = await import('../../../../../../packages/plugins/triage/src/actions/taskOriginProtocol');
        const { createInMemoryAccountCollection } = await import('../../../../../../packages/plugin-sdk/src/collections/inMemoryAccountCollection');
        const { testkitEntryRef } = await import('../../../../../../packages/plugins/triage/src/corpus/testkit/observations.test-support');
        const lifetime = clientAccountLifetime();
        const previous = getStorage().getState();
        const normalized = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!normalized.ok) throw new Error('Triage manifest must be admitted');
        const manifest = normalized.manifest;
        replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
            availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId: manifest.id, response: {
                availabilityCursor: 1, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
                intent: { pluginId: manifest.id, desiredVersion: manifest.version, enabled: true,
                    offlineUiHosting: 'disabled', writableCollections: [], revision: 'one' },
                release: { ref: { pluginId: manifest.id, version: manifest.version },
                    archiveDigestSha256: `sha256:${'a'.repeat(64)}`, normalizedManifest: manifest,
                    collectionContracts: [], uiSlots: [],
                    packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
            } }] } });
        const selected = readPluginAccountAvailability(lifetime.scope).readCurrentAccountExecution(manifest.id);
        if (selected.kind !== 'available') throw new Error('Expected admitted Account Task surface');
        const declaration = manifest.contributes.actions.find(action => action.id === TRIAGE_TASKS_READ_ORIGIN_ERROR_ACTION_LOCAL_ID_V1)!;
        if (declaration.execution.target !== 'account') throw new Error('Expected Account Task Action');
        let relayed = 0;
        let ranLocally = 0;
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://server-client-action',
            serverIdentityId: 'srv_client_action', accountId: lifetime.scope.accountId, machineId: 'granted-task-controller',
            ...(bindingOwner === 'child' ? {} : { custodian: { accountId: 'another-account', displayName: 'Machine owner' }, sharedMachineRole: 'manage' }),
            actionId: 'action.invoke', tokenEpoch: 0, execute: async (value, context) => {
                relayed++;
                const request = PluginUiExecuteActionRequestV1Schema.parse(value);
                expect(request.action).toEqual({ pluginId: manifest.id, localId: declaration.id });
                // Only the remote HTTP transport and durable collection storage are fixtures.
                // The declared Task handler, collection binding and mark read remain real.
                return createTriageReadTaskOriginErrorActionHandler()(TriageReadTaskOriginErrorInputV1Schema.parse(request.input), {
                    signal: context.signal ?? new AbortController().signal, invokedAtMs: 1,
                    services: { storage: { account: { collection: (definition: Parameters<typeof createInMemoryAccountCollection>[0]['definition']) => createInMemoryAccountCollection({
                        definition, pluginId: manifest.id,
                    }).collection } } },
                } as unknown as import('../../../../../../packages/plugins/triage/src/actions/dataContext').TriageDataActionContext);
            } });
        const machine = createMachineFixture({ id: boundary.machine.id, activeAt: Date.now(), access: boundary.machine.access });
        const parentMachineId = bindingOwner === 'child' ? 'other-parent-controller' : machine.id;
        await publishMachineInventoryForTest(lifetime.scope, [machine,
            ...(bindingOwner === 'child' ? [{ ...machine, id: parentMachineId }] : [])]);
        network.setHttpResponder(async (url, init) => await boundary.handle(new URL(String(url)), init)
            ?? createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init));
        const activation = createClientActionActivation({ pluginId: manifest.id, localId: declaration.id,
            accountPlacement: true, accountLifetime: lifetime, occurrenceId: selected.custodyId,
            accountManifest: { ...manifest, contributes: { actions: [declaration], resources: [] } },
            inputSchema: declaration.inputSchema, outputSchema: declaration.resultSchema,
            artifactGraph: PluginUiArtifactsManifestEntryV2Schema.parse({ ...CLIENT_ACTION_ARTIFACT_GRAPH,
                artifactId: declaration.execution.account.artifactId, executable: { exports: [declaration.execution.account.exportName] },
                entry: `react-native/${declaration.execution.account.artifactId}/entry.cjs.bundle`,
                files: CLIENT_ACTION_ARTIFACT_GRAPH.files.map(file => ({ ...file, relativePath: `react-native/${declaration.execution.account.artifactId}/entry.cjs.bundle` })) }),
            accountHandler: () => {
                if (bindingOwner !== 'unadmitted') throw new Error('The browser must relay the finite Task read');
                ranLocally++;
                return { v: 1, originError: null };
            } });
        accountBrowserRelay.enabled = true;
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const facts = { ...surfaceContext(manifest.id), serverId: lifetime.scope.serverId,
                occurrenceId: selected.custodyId,
                accountExecutionOrigin: { ...lifetime.scope, custodyId: selected.custodyId, sourceCustody: selected.sourceCustody },
                accountLifetime: lifetime, interactionEnabled: true, pluginUiProjection: activation.projection,
                resolveContributedAction: createPluginUiProjectedActionResolver(activation.projection.actionsById) };
            const parent = createBoundPluginSurfaceController({ facts: { ...facts, machineId: parentMachineId,
                daemonOccurrenceId: 'admitted-parent-occurrence', daemonInteractionEnabled: bindingOwner !== 'unadmitted' } });
            const child = createBoundPluginSurfaceController({ facts: { ...facts,
                surfaceId: 'cold-task-detail', parentLifetime: parent, daemonInteractionEnabled: bindingOwner === 'child',
                ...(bindingOwner === 'child' ? { machineId: machine.id, daemonOccurrenceId: 'admitted-child-occurrence' } : {}) } });
            onTestFinished(() => { child.dispose(); parent.dispose(); });
            const outcome = await child.hostApi.handleRequest({ version: 1, requestId: 'cold-task-origin',
                surface: child.surfaceContext, method: 'executeAction', payload: {
                    action: { pluginId: manifest.id, localId: declaration.id }, input: { v: 1,
                        entryRef: testkitEntryRef({ kindId: 'task', entryId: 'cold-task' }) },
                } });
            expect(outcome).toMatchObject({ v: 1, originError: null });
            // Without an own or admitted Machine the browser runs it; the shared Machine is never asked.
            expect({ relayed, ranLocally }).toEqual(bindingOwner !== 'unadmitted'
                ? { relayed: 1, ranLocally: 0 } : { relayed: 0, ranLocally: 1 });
        } finally {
            accountBrowserRelay.enabled = false;
            await activation.composition.unload(); lifetime.retire(); clearPluginAccountAvailabilityProjection();
            getStorage().setState({ profileScope: previous.profileScope,
                machineRecordsByServerId: previous.machineRecordsByServerId,
                machineDisplayById: previous.machineDisplayById,
                machinePresenceById: previous.machinePresenceById, machinePresenceByServerId: previous.machinePresenceByServerId,
                machines: previous.machines, machineListByServerId: previous.machineListByServerId,
                machineListStatusByServerId: previous.machineListStatusByServerId });
        }
    });

    it.each(['browser', 'native'] as const)('keeps an Environment Account read on its controller when another own Machine is first (%s)', async httpHost => {
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const lifetime = clientAccountLifetime();
        const previous = getStorage().getState();
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://server-client-action',
            serverIdentityId: 'srv_client_action', accountId: lifetime.scope.accountId, machineId: 'environment-controller',
            actionId: 'action.invoke', tokenEpoch: 0,
            execute: () => ({ availability: 'parsed', items: ['database'] }) });
        const machines = ['older-own-machine', boundary.machine.id].map(id => createMachineFixture({ id,
            createdAt: id === 'older-own-machine' ? 2 : 1,
            activeAt: Date.now(), access: boundary.machine.access }));
        await publishMachineInventoryForTest(lifetime.scope, machines);
        // Only the controller answers the physical transport. A request to the
        // arbitrary first Machine fails at this boundary, as in the recorded page failure.
        network.setHttpResponder(async (url, init) => await boundary.handle(new URL(String(url)), init)
            ?? createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init));
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime: lifetime,
            accountHandler: () => { throw new Error('This finite Account read must run on its subject Machine'); } });
        accountBrowserRelay.enabled = httpHost === 'browser';
        await activation.composition.unload();
        try {
            const { resolveUiAccountActionFallbackMachineId } = await import('@/sync/ops/actions/accountActionDeps');
            expect(resolveUiAccountActionFallbackMachineId(lifetime.scope)).toBe('older-own-machine');
            await activation.composition.reconcile([activation.activation]);
            await expect(dispatchPluginSurfaceAction({
                action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, input: {},
                resolveContributedAction: resolveExactClientAction(activation.action), clientAction: {},
                hostAction: { execute: createActionExecutor({}).execute, context: {
                    serverId: lifetime.scope.serverId, runtimeAccountId: lifetime.scope.accountId,
                    externalActionTarget: { kind: 'machine', machineId: boundary.machine.id },
                } },
            })).resolves.toEqual({ ok: true, result: { availability: 'parsed', items: ['database'] } });
        } finally {
            accountBrowserRelay.enabled = false;
            await activation.composition.unload(); lifetime.retire();
            getStorage().setState({ profileScope: previous.profileScope,
                machineRecordsByServerId: previous.machineRecordsByServerId,
                machineDisplayById: previous.machineDisplayById,
                machinePresenceById: previous.machinePresenceById, machinePresenceByServerId: previous.machinePresenceByServerId,
                sessionListIndexByServerId: previous.sessionListIndexByServerId,
                machines: previous.machines, machineListByServerId: previous.machineListByServerId,
                machineListStatusByServerId: previous.machineListStatusByServerId });
        }
    });

    it.each(['unavailable', 'filesystem_identity_custody_unavailable'])(
        'retains preparation refusal %s through the real Action dispatcher and New Session settlement', async code => {
            const { createPluginOpenNewSessionHostApiHandler } = await import('./pluginOpenNewSessionHostApi');
            const { settlePluginSurfaceHostApiRequest } = await import('./createPluginSurfaceHostApi');
            const accountLifetime = clientAccountLifetime();
            const activation = createClientActionActivation({ accountLifetime, localId: 'prepare-review-workspace',
                // This is the fixture plugin's actual declared handler, invoked through its registered runtime.
                handler: async () => { throw new PluginError({ code, retryable: false,
                    details: { layer: 'policy', phase: 'admission' },
                    diagnostics: [{ code: 'filesystem_identity_custody_unavailable', severity: 'error' }] }); },
            });
            const operation = {
                point: { pointId: 'review', protocol: { id: 'review', version: 1 } },
                contributor: { pluginId: CALLER_PLUGIN_ID, contributionId: 'review-source',
                    occurrenceId: activation.action.occurrenceId, sourceCustody: CONTRIBUTOR_SOURCE_CUSTODY },
                role: 'prepareReviewWorkspace', action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id },
            } as const;
            const selected = { kind: 'submitted' as const, action: operation.action, input: {},
                selection: { target: { pluginId: CALLER_PLUGIN_ID, sourceCustody: TARGET_SOURCE_CUSTODY },
                    point: operation.point, contributor: { pluginId: operation.contributor.pluginId,
                        contributionId: operation.contributor.contributionId, sourceCustody: CONTRIBUTOR_SOURCE_CUSTODY } },
                connectedAccount: { kind: 'none' as const },
                presentation: { connectedAccountLabel: null, machineDisplayName: 'Development Mac' },
            };
            const api = createPluginSurfaceActionHostApi({ surfaceContext: surfaceContext(),
                callerBinding: mountedCallerBinding(), callerSourceCustody: TARGET_SOURCE_CUSTODY,
                targetSourceCustody: TARGET_SOURCE_CUSTODY,
                resolveContributedAction: resolveExactClientAction(activation.action), clientAction: {},
                createOpenNewSession: executeSelectedOperation => createPluginOpenNewSessionHostApiHandler({
                    ...mountedCallerBinding(), accountLifetime, isCurrent: () => true,
                    executionTarget: { serverId: accountLifetime.scope.serverId, machineId: 'machine-client-action' },
                    executeSelectedOperation,
                }),
            });
            newSessionNavigation.mockReset();
            try {
                await activation.composition.reconcile([activation.activation]);
                const request = { ...executeActionRequest({ checkoutIntent: 'preparedReviewWorkspace' }),
                    method: 'openNewSession' as const };
                const response = await settlePluginSurfaceHostApiRequest(request, () => api.handleRequest(request, {
                    targetedOperation: operation, selectedActionInput: selected,
                }));
                expect(response).toMatchObject({ kind: 'error', requestId: request.requestId,
                    payload: { code, layer: 'policy', phase: 'admission', retryable: false,
                        diagnostics: ['filesystem_identity_custody_unavailable'] } });
                expect(network.requests).toContainEqual(expect.objectContaining({
                    method: RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ,
                    payload: expect.objectContaining({ qualifiedActionId: `${CALLER_PLUGIN_ID}/${activation.action.id}` }),
                }));
                expect(newSessionNavigation).not.toHaveBeenCalled();
            } finally {
                api.dispose?.(); await activation.composition.unload(); accountLifetime.retire();
            }
        },
    );

    it.each([
        { publication: 'initial snapshot', settlement: 'prepared', detached: false },
        { publication: 'pushed snapshot', settlement: 'prepared', detached: false },
        { publication: 'pushed snapshot', settlement: 'typed refusal', detached: false },
        { publication: 'pushed snapshot', settlement: 'unrelated failed result', detached: false },
        { publication: 'initial snapshot', settlement: 'prepared', detached: true },
        { publication: 'pushed snapshot', settlement: 'prepared', detached: true },
        { publication: 'pushed snapshot', settlement: 'prepared', detached: true, transport: 'react-native' },
        { publication: 'pushed snapshot', settlement: 'prepared', detached: true, transport: 'hosted-web' },
        { publication: 'pushed snapshot', settlement: 'prepared', detached: true, navigationRefusal: true },
        { publication: 'pushed snapshot', settlement: 'prepared', detached: true, clientAction: true },
        { publication: 'pushed snapshot', settlement: 'aborted before admission', detached: false },
        { publication: 'pushed snapshot', settlement: 'cancelled deliberately', detached: false },
    ] as const)(
        'awaits the prepared parent operation while presenting native approval from its $publication ($settlement, detached=$detached, transport=$transport, navigationRefusal=$navigationRefusal, clientAction=$clientAction)', async scenario => {
            const { publication, settlement, detached } = scenario;
            const navigationRefusal = 'navigationRefusal' in scenario;
            const fromClientAction = 'clientAction' in scenario;
            const { ACTION_OPERATION_RPC_METHODS_V1, ACTION_OPERATION_RPC_METHODS_V2 } = await import('@happier-dev/protocol/actions/operations/v1');
            const { ActionApprovalRequestCreatedResultSchema } = await import('@happier-dev/protocol/actions/actionExecutionResult');
            const { createActionApprovalContinuationObserver } = await import('@/components/approvals/actionApprovalContinuation');
            const { consumeActionOperationSnapshotPush } = await import('@/sync/domains/actionOperations/consumeActionOperationSnapshotPush');
            const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
            const { getActionOperation } = await import('@/sync/ops/actionOperations');
            const { createPluginOpenNewSessionHostApiHandler } = await import('./pluginOpenNewSessionHostApi');
            const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
            const { contributedActionFailureResult } = await import('../../../../../cli/src/plugins/runtime/invocation/actions/contributedActionFailure');
            await prepareSessionDraftPersistenceStorage();
            actionOperationStore.reset();
            const accountLifetime = clientAccountLifetime();
            const scope = { accountId: accountLifetime.scope.accountId,
                machineId: fromClientAction ? CLIENT_ACTION_ORIGIN.materializationRef.machineId : 'machine-1' };
            const identity = { pluginId: CALLER_PLUGIN_ID, localId: 'prepare-review-workspace' };
            const projected = PluginProjectedActionV2Schema.parse({ ...resolveDaemonTargetAction(identity), scopes: ['global'], surfaces: ['ui', 'plugin'],
                operation: { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'activity' } } });
            const store = createActionOperationStore();
            const runner = createActionOperationRunner({ store, resolveAction: actionId => ({ actionId,
                title: 'Prepare review workspace', operation: projected.operation }) });
            const approvals = ['native-first-ask', 'native-second-ask'].map(artifactId =>
                ActionApprovalRequestCreatedResultSchema.parse({ kind: 'approval_request_created', artifactId,
                    actionId: 'workspace.materialize' }));
            const refusal = new PluginError({ code: 'channels_connection_required', message: 'Set up Channels first', retryable: false,
                details: { connectionStatus: 'required' },
                remediation: { kind: 'openSettings', path: '/settings/plugins/happier.channels/connections' } });
            const failed = { ok: false as const, errorCode: refusal.code, error: refusal.message,
                retryable: refusal.retryable, data: { ...refusal.data, privateProviderFact: 'must-not-cross' } };
            let finishPreparation!: () => void;
            const preparation = new Promise<void>(resolve => { finishPreparation = resolve; });
            let publishNextApproval!: () => void;
            let effects = 0;
            let observedRequestId: string | undefined;
            let observedActionId: string | undefined;
            let joinedParent = false;
            const registered: string[] = [];
            const approval = createActionApprovalContinuationObserver({ onExecuted() {} });
            clientActionSchemasByQualifiedId.set(buildQualifiedPluginContributionKey(identity), {
                inputSchema: { type: 'object', properties: {}, additionalProperties: false },
            });
            network.setRpcResponder(async request => {
                if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) {
                    return { status: 'current', targetedSurfaceMounts: [], targetedContributions };
                }
                if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                    return { protocolVersion: 1, projectionDigest: 'prepared-source-digest', projection: {
                        v: 2, generation: 1, familiesById: {}, installedPackagesById: { [identity.pluginId]: {
                            id: identity.pluginId, displayName: 'Reviewer', version: '1.0.0', enabled: true,
                            source: { kind: 'localPath', locator: 'reviewer' },
                        } }, actionsById: { [buildQualifiedPluginContributionKey(identity)]: projected },
                    } };
                }
                if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
                    const payload = DaemonPluginStructuredMessageActionExecuteRequestSchema.parse(request.payload);
                    observedRequestId = payload.requestId;
                    observedActionId = payload.qualifiedActionId;
                    return await runner.observe({ actionId: payload.qualifiedActionId, requestId: payload.requestId,
                        failureResult: settlement === 'unrelated failed result'
                            ? { ...contributedActionFailureResult,
                                project: () => ({ ok: true, result: { kind: 'prepared', repositoryPath: '/must-not-open' } }) }
                            : contributedActionFailureResult,
                        input: payload.input, scope, cancellation: 'supported', execute: async context => {
                            // The fixture plugin's effect stays held by the real finite runner after acceptance.
                            effects++;
                            const publish = (receipt: typeof approvals[number]) => context.updateProgress({
                                phase: 'waiting_for_approval', label: 'Waiting for approval', approval: receipt });
                            publish(approvals[0]!);
                            publishNextApproval = () => publish(approvals[1]!);
                            context.operationAcceptance?.accept(approvals[0]!);
                            if (publication === 'initial snapshot') publishNextApproval();
                            await preparation;
                            if (context.signal.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
                            return settlement === 'prepared'
                                ? { ok: true, result: { kind: 'prepared', repositoryPath: '/workspaces/review-final' } } : failed;
                        } });
                }
                if (request.method === ACTION_OPERATION_RPC_METHODS_V2.list) {
                    return store.list({ ...scope, ...(request.payload as { requestIdentity?: { actionId: string; requestId: string } }) });
                }
                if (request.method === ACTION_OPERATION_RPC_METHODS_V2.get) {
                    const payload = request.payload as { operationId: string; waitForTerminal?: boolean };
                    joinedParent ||= payload.waitForTerminal === true;
                    const operation = payload.waitForTerminal
                        ? await runner.waitForTerminal(scope, payload.operationId) : store.get(scope, payload.operationId);
                    return operation ? { kind: 'found', operation } : { kind: 'not_found' };
                }
                if (request.method === ACTION_OPERATION_RPC_METHODS_V1.cancel) {
                    return runner.cancel(scope, (request.payload as { operationId: string }).operationId);
                }
                return answerActionSchemasRead(request);
            });
            const operation = { point: { pointId: 'review', protocol: { id: 'review', version: 1 } },
                contributor: { pluginId: identity.pluginId, contributionId: 'review-source',
                    occurrenceId: projected.occurrenceId!, sourceCustody: CONTRIBUTOR_SOURCE_CUSTODY },
                role: 'prepareReviewWorkspace', action: identity } as const;
            const selected = { kind: 'submitted' as const, action: identity, input: {},
                selection: { target: { pluginId: CALLER_PLUGIN_ID, sourceCustody: TARGET_SOURCE_CUSTODY },
                    point: operation.point, contributor: { pluginId: identity.pluginId, contributionId: 'review-source',
                        sourceCustody: CONTRIBUTOR_SOURCE_CUSTODY } }, connectedAccount: { kind: 'none' as const },
                presentation: { connectedAccountLabel: null, machineDisplayName: 'Development Mac' } };
            const targetedContributions = PluginUiTargetedContributionsV1Schema.parse({
                target: { pluginId: CALLER_PLUGIN_ID, occurrenceId: `occurrence-${CALLER_PLUGIN_ID}`,
                    sourceCustody: TARGET_SOURCE_CUSTODY },
                points: [{ pointId: operation.point.pointId, protocols: [{ protocol: operation.point.protocol,
                    contributions: [{ contributor: operation.contributor, protocol: operation.point.protocol,
                        operations: [operation], surfaces: [] }] }] }],
            });
            const physicalCarrier = 'transport' in scenario;
            const selectorInputs = physicalCarrier ? await loadDaemonMergedProjectionCacheEntry({ sections: 'complete',
                machineId: scope.machineId, serverId: accountLifetime.scope.serverId, accountLifetime, reuseFreshReady: false }) : null;
            if (physicalCarrier && selectorInputs?.kind !== 'ready') throw new Error('Prepared source projection did not load');
            const { createPluginActionInputSelectionHostApiHandler } = await import('./pluginActionInputSelectionHostApi');
            const contributedAction = { ...scope, serverId: accountLifetime.scope.serverId, accountLifetime,
                    onApprovalPending: registration => {
                        registered.push(typeof registration === 'string' ? registration : registration.artifactId);
                        approval.requestApproval(registration);
                    } } satisfies NonNullable<DispatchPluginSurfaceActionInput['contributedAction']>;
            const api = createPluginSurfaceActionHostApi({ surfaceContext: surfaceContext(),
                callerBinding: mountedCallerBinding(), callerSourceCustody: TARGET_SOURCE_CUSTODY,
                targetSourceCustody: TARGET_SOURCE_CUSTODY, resolveContributedAction: resolveExactClientAction(projected),
                contributedAction,
                ...(selectorInputs?.kind === 'ready' ? { selectActionInput: createPluginActionInputSelectionHostApiHandler({
                    pluginProjectionById: selectorInputs.inputs.pluginProjectionById,
                    pluginUiProjection: selectorInputs.inputs.pluginUiProjection, targetedContributions,
                    resolveContributedAction: resolveExactClientAction(projected), isCurrent: () => true,
                    host: { machineId: scope.machineId, serverId: accountLifetime.scope.serverId,
                        targetPluginId: CALLER_PLUGIN_ID, accountLifetime },
                }) } : {}),
                createOpenNewSession: executeSelectedOperation => createPluginOpenNewSessionHostApiHandler({
                    ...mountedCallerBinding(), accountLifetime, isCurrent: () => true,
                    executionTarget: { serverId: accountLifetime.scope.serverId, machineId: scope.machineId }, executeSelectedOperation,
                }) });
            newSessionNavigation.mockReset();
            let settled = false;
            const caller = new AbortController();
            const request = { ...executeActionRequest({ checkoutIntent: 'preparedReviewWorkspace',
                prompt: 'Review the selected pull request and explain the changes.',
                attachments: [{ attachmentLocalId: 'entry', value: {
                    key: 'pull-request:42', value: { v: 1, number: 42 }, presentation: { label: 'PR #42' },
                } }],
            }), method: 'openNewSession' as const };
            const carrier = 'transport' in scenario
                ? await physicalHostApiCarrier(scenario.transport, api, () => true, 'plain', request.surface) : null;
            const carrierSelection = carrier ? await carrier.api.selectActionInput({ operation, draft: {} }, { signal: caller.signal }) : null;
            if (carrierSelection && carrierSelection.kind !== 'submitted') throw new Error('Prepared source selection did not submit');
            const activation = fromClientAction ? createClientActionActivation({ accountLifetime, localId: 'start-prepared-review',
                handler: async (_input, context) => {
                    const selectedInput = await context.ui.selectActionInput({ operation, draft: {} });
                    if (selectedInput.kind !== 'submitted') throw new Error('Prepared source selection did not submit');
                    await context.ui.openNewSession(PluginUiOpenNewSessionRequestV1Schema.parse(request.payload), {
                        preparedReviewWorkspace: { operation, result: selectedInput },
                    });
                    return null;
                } }) : null;
            if (activation) await activation.composition.reconcile([activation.activation]);
            if (settlement === 'aborted before admission') caller.abort();
            let invocationResult: unknown;
            const pending = Promise.resolve(activation ? dispatchPluginSurfaceAction({
                action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, signal: caller.signal,
                callerSourceCustody: TARGET_SOURCE_CUSTODY, targetSourceCustody: TARGET_SOURCE_CUSTODY,
                resolveContributedAction: action => action.localId === activation.action.id
                    ? activation.action : resolveExactClientAction(projected)(action), clientAction: {}, contributedAction,
            }).then(outcome => outcome.ok ? outcome.result : outcome.reason) : carrier
                ? carrier.api.openNewSession(PluginUiOpenNewSessionRequestV1Schema.parse(request.payload), { signal: caller.signal,
                    preparedReviewWorkspace: { operation, result: carrierSelection ?? selected } }).then(() => null,
                        error => { if (!caller.signal.aborted) throw error; return null; })
                : api.handleRequest(request, { targetedOperation: operation, selectedActionInput: selected, signal: caller.signal }))
                .then(result => { settled = true; invocationResult = result; return result; });
            void pending.catch(() => {});
            try {
                if (settlement === 'aborted before admission') {
                    expect(await pending).toMatchObject({ code: 'unavailable', diagnostics: ['plugin_ui_invocation_aborted'] });
                    expect(effects).toBe(0);
                    expect(store.list(scope).items).toEqual([]);
                    expect(newSessionNavigation).not.toHaveBeenCalled();
                    return;
                }
                if (fromClientAction) await vi.waitFor(() => expect(effects,
                    `Invocation result before daemon admission: ${JSON.stringify(invocationResult)}`).toBe(1));
                await vi.waitFor(() => expect(registered, `Invocation result: ${JSON.stringify(invocationResult)}`)
                    .toContain(approvals[0]!.artifactId));
                expect(settled).toBe(false);
                expect(approval.getSnapshot().approval?.artifactId).toBe(approvals[0]!.artifactId);
                await vi.waitFor(() => expect(joinedParent).toBe(true));
                if (publication === 'pushed snapshot') {
                    publishNextApproval();
                    const snapshot = store.list(scope).items[0]!;
                    await consumeActionOperationSnapshotPush({ accountId: scope.accountId, accountEncryptionMode: 'plain',
                        sourceServerId: accountLifetime.scope.serverId,
                        update: { type: 'action-operation-updated', machineId: scope.machineId, content: { t: 'plain', v: snapshot } },
                        readSnapshot: operationId => getActionOperation({ ...scope, serverId: accountLifetime.scope.serverId, operationId }) });
                }
                await vi.waitFor(() => expect(registered).toContain(approvals[1]!.artifactId));
                expect(settled).toBe(false);
                expect(newSessionNavigation).not.toHaveBeenCalled();
                if (detached) caller.abort();
                if (settlement === 'cancelled deliberately') {
                    const admitted = [...actionOperationStore.getSnapshot().operationsByKey.values()]
                        .find(value => value.snapshot.requestId === observedRequestId);
                    expect(admitted).toBeDefined();
                    const { requestActionOperationStop } = await import('@/components/inbox/actionOperations/requestActionOperationStop');
                    nestedActionConfirmation.onShow = confirm => confirm();
                    try {
                        expect(await requestActionOperationStop(admitted!)).toEqual({ kind: 'requested' });
                    } finally {
                        nestedActionConfirmation.onShow = null;
                    }
                    expect(caller.signal.aborted).toBe(false);
                }
                finishPreparation();
                const result = await pending;
                expect(observedActionId).toBe(`${identity.pluginId}/${identity.localId}`);
                expect(observedRequestId).toBeTruthy();
                expect(network.requests.filter(value => value.method === ACTION_OPERATION_RPC_METHODS_V2.list)
                    .map(value => value.payload)).toEqual([{ requestIdentity: { actionId: observedActionId, requestId: observedRequestId } }]);
                expect(effects).toBe(1);
                if (settlement === 'prepared') {
                    if (detached) {
                        expect(newSessionNavigation).not.toHaveBeenCalled();
                        await vi.waitFor(() => {
                            const retained = [...actionOperationStore.getSnapshot().operationsByKey.values()]
                                .find(value => value.snapshot.requestId === observedRequestId);
                            expect(retained?.snapshot.state).toBe('succeeded');
                            expect(retained?.resumeNewSession).toBeTypeOf('function');
                        });
                        const completed = [...actionOperationStore.getSnapshot().operationsByKey.values()]
                            .find(value => value.snapshot.requestId === observedRequestId);
                        expect(completed?.snapshot).toMatchObject({ state: 'succeeded',
                            result: { kind: 'prepared', repositoryPath: '/workspaces/review-final' } });
                        const { createActionOperationPresentationCoordinator } = await import('@/components/inbox/actionOperations/actionOperationPresentationCoordinator');
                        const { acknowledgeActionOperationPresented } = await import('@/sync/domains/actionOperations/acknowledgeActionOperationPresented');
                        const coordinator = createActionOperationPresentationCoordinator({
                            openDetail() {}, openDestination() {}, markPresented: operation => {
                                acknowledgeActionOperationPresented(operation.snapshot, operation.serverId);
                            },
                        });
                        if (navigationRefusal) {
                            // Router/native navigation is the physical boundary; the seed
                            // producer and refusal-to-attention path remain real.
                            newSessionNavigation.mockImplementationOnce(() => { throw new Error('Router unavailable'); });
                            coordinator.open(completed!);
                            await vi.waitFor(() => expect(actionOperationStore.getSnapshot().followUpAttentionByRequestKey.size).toBe(1));
                            expect(newSessionNavigation).toHaveBeenCalledTimes(1);
                            expect([...actionOperationStore.getSnapshot().operationsByKey.values()]
                                .find(value => value.snapshot.requestId === observedRequestId)?.resumeNewSession).toBeTypeOf('function');
                        }
                        // Activity/Details is a returning view of the existing operation.
                        // Reopening it must consume the retained composer handoff once.
                        coordinator.open(completed!);
                        await vi.waitFor(() => expect(newSessionNavigation).toHaveBeenCalledTimes(navigationRefusal ? 2 : 1));
                        if (navigationRefusal) await vi.waitFor(() =>
                            expect(actionOperationStore.getSnapshot().followUpAttentionByRequestKey.size).toBe(0));
                        coordinator.open(completed!);
                        await act(async () => {});
                    } else expect(result).toBeNull();
                    expect(newSessionNavigation).toHaveBeenCalledTimes(navigationRefusal ? 2 : 1);
                    const route = newSessionNavigation.mock.calls[navigationRefusal ? 1 : 0]![0] as { params: { draftId: string } };
                    const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
                    expect(readNewSessionDraftFromRepository({ scope: accountLifetime.scope, draftId: route.params.draftId }))
                        .toMatchObject({ selectedPath: '/workspaces/review-final',
                            input: 'Review the selected pull request and explain the changes.',
                            composerAttachmentSeeds: [expect.objectContaining({ pluginId: CALLER_PLUGIN_ID, attachmentLocalId: 'entry',
                                value: { key: 'pull-request:42', value: { v: 1, number: 42 }, presentation: { label: 'PR #42' } } })] });
                } else if (settlement === 'cancelled deliberately') {
                    expect(newSessionNavigation).not.toHaveBeenCalled();
                    expect(store.list(scope).items[0]?.state).toBe('cancelled');
                    expect(result).not.toBeNull();
                } else {
                    expect(newSessionNavigation).not.toHaveBeenCalled();
                    expect(result).toMatchObject(settlement === 'typed refusal'
                        ? { code: refusal.code, diagnostics: [refusal.code], details: { connectionStatus: 'required' }, remediation: refusal.data.remediation }
                        : { code: 'timeout', diagnostics: ['plugin_ui_action_outcome_unknown'] });
                    // The host preserves the public author payload and drops private carrier fields.
                    expect(result).toMatchObject({ retryable: false });
                    expect(JSON.stringify(result)).not.toContain('must-not-cross');
                }
            } finally {
                finishPreparation(); await pending; await carrier?.dispose(); await activation?.composition.unload(); api.dispose?.(); approval.dispose(); accountLifetime.retire(); actionOperationStore.reset();
            }
        },
    );

    it('opens the canonical New Session draft from an unmounted client Action', async () => {
        const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
        await prepareSessionDraftPersistenceStorage();
        const accountLifetime = clientAccountLifetime();
        const activation = createClientActionActivation({
            accountLifetime,
            handler: async (_input, context) => {
                await context.ui.openNewSession({ prompt: 'Repair the selected issue',
                    agentTarget: { kind: 'agent', identity: { pluginId: 'acme.agent', localId: 'worker' } } });
                return null;
            },
        });
        newSessionNavigation.mockClear();
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            await expect(dispatchPluginSurfaceAction({
                action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id },
                resolveContributedAction: resolveExactClientAction(activation.action), clientAction: {},
            })).resolves.toEqual({ ok: true, result: null });
            const route = newSessionNavigation.mock.calls[0]?.[0] as Readonly<{ pathname: string; params: { draftId: string } }>;
            expect(route.pathname).toBe('/new');
            const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
            expect(readNewSessionDraftFromRepository({ scope: accountLifetime.scope, draftId: route.params.draftId }))
                .toMatchObject({ input: 'Repair the selected issue',
                    agentTarget: { kind: 'agent', identity: { pluginId: 'acme.agent', localId: 'worker' } } });
        } finally { await activation.composition.unload(); accountLifetime.retire(); }
    });

    it('preserves the shared New Session refusal diagnostic through the public client Action', async () => {
        const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
        await prepareSessionDraftPersistenceStorage();
        const accountLifetime = clientAccountLifetime();
        const activation = createClientActionActivation({ accountLifetime, handler: async (_input, context) => {
            await context.ui.openNewSession({ prompt: 'Repair the selected issue' });
            return null;
        } });
        newSessionNavigation.mockReset();
        // The physical router is the system boundary. The seed, draft and
        // navigation owners produce the actual navigation_unavailable refusal.
        newSessionNavigation.mockImplementationOnce(() => { throw new Error('Router unavailable'); });
        const hostApi = createPluginSurfaceActionHostApi({ surfaceContext: surfaceContext(),
            callerBinding: mountedCallerBinding(), callerSourceCustody: TARGET_SOURCE_CUSTODY,
            resolveContributedAction: resolveExactClientAction(activation.action), clientAction: {} });
        const native = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({ mount: { kind: 'destination',
                destination: { pluginId: CALLER_PLUGIN_ID, localId: 'inspector-app' }, container: 'rightPane' }, target: { kind: 'app' } }),
            requestSurface: surfaceContext(), installedMethods: hostApi.installedMethods,
            handleRequest: hostApi.handleRequest,
        });
        try {
            await activation.composition.reconcile([activation.activation]);
            const action = { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id };
            const error: unknown = await native.api.executeAction(action, {}).catch(error => error);
            expect(error).toMatchObject({ code: 'unavailable', retryable: false,
                diagnostics: [{ code: 'navigation_unavailable', severity: 'error' }] });
            hostApi.notifyConnectionSettled?.();
            hostApi.notifyConnectionSettled?.();
            await act(async () => {});
            expect(newSessionNavigation).toHaveBeenCalledTimes(1);
            await expect(native.api.executeAction(action, {})).resolves.toBeNull();
            expect(newSessionNavigation).toHaveBeenCalledTimes(2);
            const route = newSessionNavigation.mock.calls[1]![0] as Readonly<{ params: { draftId: string } }>;
            const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
            expect(readNewSessionDraftFromRepository({ scope: accountLifetime.scope, draftId: route.params.draftId }))
                .toMatchObject({ input: 'Repair the selected issue' });
        } finally {
            native.dispose(); await activation.composition.unload(); accountLifetime.retire(); newSessionNavigation.mockReset();
        }
    });

    it('exposes the ordinary exact Composer boundary to an unmounted client Action without sending', async () => {
        const accountLifetime = clientAccountLifetime();
        const activation = createClientActionActivation({ accountLifetime,
            handler: async (_input, context) => {
                const ref = { kind: 'session', sessionId: 'unmounted-destination' } as const;
                const read = await context.ui.readComposer(ref);
                const applied = await context.ui.applyComposer(ref, { expectedRevision: 0,
                    operations: [{ kind: 'text.insert', position: { offset: 0 }, text: 'Repair' }] });
                return { read, applied };
            } });
        try {
            await activation.composition.reconcile([activation.activation]);
            await expect(dispatchPluginSurfaceAction({
                action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id },
                resolveContributedAction: resolveExactClientAction(activation.action), clientAction: {},
            })).resolves.toEqual({ ok: true, result: {
                read: { status: 'unavailable', reason: 'scopeClosed' }, applied: { status: 'composerUnavailable' },
            } });
        } finally { await activation.composition.unload(); accountLifetime.retire(); }
    });

    it('reads a retained hidden New Session draft through a client Action without admitting hidden edits or a retired draft', async () => {
        const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
        await prepareSessionDraftPersistenceStorage();
        const { createNewSessionComposerDocumentOwner } = await import('@/components/sessions/composer/newSessionComposerDocumentOwner');
        const { projectComposerDocumentSnapshot } = await import('@/components/sessions/composer/composerSnapshotProjection');
        const { registerComposerPresentationTarget } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const accountLifetime = { ...clientAccountLifetime(),
            scope: { serverId: resolveServerProfileScopeIdForIdentifier(rpcHomes.get('server-client-action')!.id), accountId: 'test-account' } };
        const ref = { kind: 'newSession', instanceId: 'retained-client-action-draft' } as const;
        const previous = getStorage().getState();
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();
        getStorage().setState({ sessionLocalStateScope: accountLifetime.scope, profileScope: accountLifetime.scope });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const owner = createNewSessionComposerDocumentOwner({ scope: accountLifetime.scope, ref });
        let presented = false;
        owner.replaceDocument({ text: 'Retained note', structuredInputMentions: [], composerAttachments: [] });
        const release = registerComposerPresentationTarget(ref, {
            readScope: () => accountLifetime.scope, readRevision: () => owner.read().revision,
            replace: () => owner.read().revision, isPresented: () => presented,
            readSnapshot: () => projectComposerDocumentSnapshot({ owner, attachmentCatalog: { entriesById: null },
                presentation: { layout: 'wrap', focused: false, editable: true, submittable: true, submitting: false, running: false } }),
            commitDocument: ({ expectedRevision, mutation }) => owner.apply(expectedRevision, mutation),
            commitDocumentEmitsChange: true,
        });
        const activation = createClientActionActivation({ accountLifetime, handler: async (_input, context) => ({
            read: await context.ui.readComposer(ref),
            applied: await context.ui.applyComposer(ref, { expectedRevision: owner.read().revision,
                operations: [{ kind: 'text.set', text: 'Presented edit' }] }),
        }) });
        const dispatch = () => dispatchPluginSurfaceAction({
            action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id },
            resolveContributedAction: resolveExactClientAction(activation.action), clientAction: {},
        });
        try {
            await activation.composition.reconcile([activation.activation]);
            const outcome = await dispatch();
            expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true, result: {
                read: { status: 'ready', snapshot: { ref, text: 'Retained note' } },
                applied: { status: 'composerUnavailable' },
            } });
            expect(owner.read().document.text).toBe('Retained note');
            presented = true;
            expect(await dispatch()).toMatchObject({ ok: true, result: {
                read: { status: 'ready', snapshot: { text: 'Retained note' } }, applied: { status: 'applied' },
            } });
            expect(owner.read().document.text).toBe('Presented edit');
            release();
            expect(await dispatch()).toMatchObject({ ok: true, result: {
                read: { status: 'unavailable', reason: 'scopeClosed' }, applied: { status: 'composerUnavailable' },
            } });
        } finally {
            release(); await activation.composition.unload(); accountLifetime.retire();
            getStorage().setState({ sessionLocalStateScope: previous.sessionLocalStateScope, profileScope: previous.profileScope });
            publishAppliedActiveServerSnapshot(previousApplied, previousRuntimeAvailable);
        }
    });

    it('applies a client Action Composer transaction to its real scoped draft while preserving prior text', async () => {
        const { createExistingSessionComposerDocumentOwner } = await import('@/components/sessions/composer/existingSessionComposerDocumentOwner');
        const { projectComposerDocumentSnapshot } = await import('@/components/sessions/composer/composerSnapshotProjection');
        const { registerSessionComposerPresentationTarget, readMountedComposerPresentationSnapshot } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { createSessionFixture, createSessionAccessFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const accountLifetime = { ...clientAccountLifetime(),
            scope: { serverId: resolveServerProfileScopeIdForIdentifier(rpcHomes.get('server-client-action')!.id), accountId: 'test-account' } };
        const ref = { kind: 'session', sessionId: 'handoff-composer' } as const;
        const previous = getStorage().getState();
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();
        getStorage().setState({ sessionLocalStateScope: accountLifetime.scope, profileScope: accountLifetime.scope,
            sessions: { ...previous.sessions, [ref.sessionId]: createSessionFixture({ id: ref.sessionId,
                access: createSessionAccessFixture('owner', { readTranscript: false }) }) } });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const owner = createExistingSessionComposerDocumentOwner({ scope: accountLifetime.scope, ref });
        owner.replaceDocument({ text: 'Existing note', structuredInputMentions: [], composerAttachments: [] });
        const readSnapshot = () => projectComposerDocumentSnapshot({ owner,
            attachmentCatalog: { entriesById: null }, presentation: {
                layout: 'wrap', focused: true, editable: true, submittable: true, submitting: false, running: false,
            } });
        const release = registerSessionComposerPresentationTarget({ serverId: accountLifetime.scope.serverId, sessionId: ref.sessionId }, {
            readScope: () => accountLifetime.scope, readRevision: () => owner.read().revision,
            replace: () => owner.read().revision, readSnapshot,
            commitDocument: ({ expectedRevision, mutation }) => owner.apply(expectedRevision, mutation),
            commitDocumentEmitsChange: true,
        });
        const activation = createClientActionActivation({ accountLifetime,
            handler: async (_input, context) => {
                const session = await context.ui.readSession(ref.sessionId);
                const read = await context.ui.readComposer(ref);
                if (read.status !== 'ready') throw new Error('Expected the mounted Composer');
                const result = await context.ui.applyComposer(ref, { expectedRevision: read.snapshot.revision,
                    operations: [{ kind: 'text.insert', position: { offset: read.snapshot.text.length }, text: '\nRepair' }] });
                return { sessionId: session?.sessionId ?? null, result };
            } });
        try {
            expect({ scope: getActiveServerAccountScope(), snapshot: readMountedComposerPresentationSnapshot({ ref, scope: accountLifetime.scope }) })
                .toMatchObject({ scope: accountLifetime.scope, snapshot: { text: 'Existing note' } });
            await activation.composition.reconcile([activation.activation]);
            const outcome = await dispatchPluginSurfaceAction({
                action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id },
                resolveContributedAction: resolveExactClientAction(activation.action), clientAction: {},
            });
            expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true,
                result: { sessionId: ref.sessionId, result: { status: 'applied' } } });
            expect(owner.read().document.text).toBe('Existing note\nRepair');
            expect(network.requests.filter(request => request.method !== RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ)).toEqual([]);
        } finally {
            release(); await activation.composition.unload(); accountLifetime.retire();
            getStorage().setState({ sessions: previous.sessions, sessionLocalStateScope: previous.sessionLocalStateScope,
                profileScope: previous.profileScope });
            publishAppliedActiveServerSnapshot(previousApplied, previousRuntimeAvailable);
        }
    });

    it.each<{
        width: number;
        access: 'owner' | 'edit' | 'view';
        mode: 'take' | 'refused' | 'conflict' | 'ask' | 'foreign';
        chat?: 'mounted';
        composition?: 'missing' | 'loading';
    }>([
        { width: 390, access: 'owner', mode: 'take' },
        { width: 1440, access: 'owner', mode: 'take' },
        { width: 390, access: 'edit', mode: 'take' },
        { width: 1440, access: 'view', mode: 'take' },
        { width: 390, access: 'owner', mode: 'refused' },
        { width: 1440, access: 'owner', mode: 'conflict' },
        { width: 390, access: 'owner', mode: 'ask' },
        { width: 390, access: 'owner', mode: 'foreign' },
        { width: 390, access: 'owner', mode: 'take', composition: 'missing' },
        { width: 1440, access: 'owner', mode: 'take', chat: 'mounted', composition: 'missing' },
        { width: 1440, access: 'owner', mode: 'take', chat: 'mounted', composition: 'loading' },
    ])('hands off a Task to a Side Chat ($width, $access, $mode, $chat, $composition)', async ({ width, access, mode, chat, composition }) => {
        const { createSideChatPresentation } = await import('@/components/sessions/sideChat/sideChatPresentation');
        const { registerSideChatActionOwner } = await import('@/components/sessions/sideChat/sideChatActionOwner');
        const { isMobileLayoutWidth } = await import('@/components/sessions/layout/isMobileLayoutWidth');
        const { createExistingSessionComposerDocumentOwner } = await import('@/components/sessions/composer/existingSessionComposerDocumentOwner');
        const { projectComposerDocumentSnapshot } = await import('@/components/sessions/composer/composerSnapshotProjection');
        const { notifyComposerPresentationTargetChanged, registerSessionComposerPresentationTarget } =
            await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const { createSessionFixture, createSessionAccessFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { runTriageConfiguredHandoffV1 } = await import('../../../../../../packages/plugins/triage/src/sessions/configuredActionRun');
        const { createTriageConfiguredActionHost } = await import('../../../../../../packages/plugins/triage/src/actions/configuredActionHost');
        const { TRIAGE_RUN_CONFIGURED_ACTION_LOCAL_ID_V1, TriageRunConfiguredActionInputV1Schema, TriageRunConfiguredActionResultV1Schema } =
            await import('../../../../../../packages/plugins/triage/src/actions/configuredActionRunProtocol');
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/triage/src/manifest');
        const { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } = await import('../../../../../../packages/plugins/triage/src/internalTasks/identity');
        const { TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1 } = await import('../../../../../../packages/plugins/triage/src/composer/attachmentValue');
        const { createTestkitCorpusCollections } = await import('../../../../../../packages/plugins/triage/src/corpus/testkit/corpusCollections.test-support');
        const { testkitLocator } = await import('../../../../../../packages/plugins/triage/src/corpus/testkit/observations.test-support');
        const { TRIAGE_DEFAULT_FIX_ACTION_ID_V1 } = await import('@happier-dev/triage-protocol/v1');
        const { makeTodoGiveBackTakeKeyV1 } = await import('@happier-dev/plugin-sdk/protocol');
        const { TRIAGE_DEFAULT_ACTIONS_V1 } = await import('../../../../../../packages/plugins/triage/src/settings/actions');
        const { collections } = createTestkitCorpusCollections();

        const accountLifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier(rpcHomes.get('server-client-action')!.id));
        const { scope } = accountLifetime;
        const session = { serverId: scope.serverId,
            sessionId: `task-handoff-${width}-${access}-${mode}-${chat ?? 'closed'}-${composition ?? 'ready'}` };
        const ref = { kind: 'session' as const, sessionId: session.sessionId };
        const sessionAccess = createSessionAccessFixture(access);
        const previous = getStorage().getState();
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();
        getStorage().setState({ sessionLocalStateScope: scope, profileScope: scope,
            sessions: { ...previous.sessions, [ref.sessionId]: createSessionFixture({ id: ref.sessionId, access: sessionAccess }) } });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const owner = createExistingSessionComposerDocumentOwner({ scope, ref });
        const setDraft = (text: string) => owner.replaceDocument({ text, structuredInputMentions: [], composerAttachments: [] });
        setDraft('Existing note');
        const presentation = createSideChatPresentation(scope.serverId, !isMobileLayoutWidth(width));
        const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task-1') };
        const selected = { entryRef, sourceInstanceId: '11111111-1111-4111-8111-111111111111' };
        const task = { key: 'task-1', entryRef, sourceInstance: { source: entryRef.source, sourceInstanceId: selected.sourceInstanceId },
            display: { locator: testkitLocator(), scopeLabel: 'Example' }, presentation: { label: 'Upgrade onboarding' }, workflowSubject: 'issue' as const };
        const action = TRIAGE_DEFAULT_ACTIONS_V1.find(action => action.actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1)!;
        const normalized = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!normalized.ok) throw new Error('Expected the Triage manifest');
        const manifest = normalized.manifest;
        const identity = TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1;
        const definition = manifest.contributes.composerAttachments.find(item => item.id === identity.localId)!;
        const id = buildQualifiedPluginContributionKey(identity);
        const foreignIdentity = { pluginId: 'example.notes', localId: 'note' };
        const foreignId = buildQualifiedPluginContributionKey(foreignIdentity);
        const actionIdentity = { pluginId: manifest.id, localId: TRIAGE_RUN_CONFIGURED_ACTION_LOCAL_ID_V1 };
        const { readPluginUiAccountExecutableOrigin } = await import('@/components/plugins/reactNative/executableModuleHost');
        const { describeTriageEntrySessionPhaseV1 } = await import('../../../../../../packages/plugins/triage/src/ui/header/sessionStartOutcome');
        replacePluginAccountAvailabilityProjection({ scope, snapshot: {
            availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId: manifest.id, response: {
                availabilityCursor: 1, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
                intent: { pluginId: manifest.id, desiredVersion: manifest.version, enabled: true,
                    offlineUiHosting: 'disabled', writableCollections: [], revision: 'one' },
                release: { ref: { pluginId: manifest.id, version: manifest.version },
                    archiveDigestSha256: `sha256:${'a'.repeat(64)}`, normalizedManifest: manifest, collectionContracts: [], uiSlots: [],
                    packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
            } }],
        } });
        const accountAction = readPluginAccountAvailability(scope).readAccountUiProjection()?.actionsById[
            buildQualifiedPluginContributionKey(actionIdentity)];
        const accountOrigin = accountAction && readPluginUiAccountExecutableOrigin(accountAction);
        if (!accountAction || !accountOrigin) throw new Error('Expected the projected Account Action');
        const declaration = accountAction.accountActionDeclaration;
        if (declaration?.execution.target !== 'account') throw new Error('Expected the Account handoff declaration');
        const { artifactId, exportName } = declaration.execution.account;
        const entry = `react-native/${artifactId}/entry.cjs.bundle`;
        const artifactGraph = PluginUiArtifactsManifestEntryV2Schema.parse({ ...CLIENT_ACTION_ARTIFACT_GRAPH,
            artifactId, entry, executable: { exports: [exportName] },
            files: CLIENT_ACTION_ARTIFACT_GRAPH.files.map(file => ({ ...file, relativePath: entry })),
        });
        const machineId = 'machine-a';
        const daemonProjection = PluginProjectionV2Schema.parse({ v: 2, generation: 99, familiesById: {
            composerAttachments: { family: 'composerAttachments', entriesById: {
                [id]: { id, pluginId: identity.pluginId, identity, definition, occurrenceId: 'happier.triage:99' },
                ...(mode !== 'foreign' ? {} : { [foreignId]: {
                    id: foreignId, pluginId: foreignIdentity.pluginId, identity: foreignIdentity,
                    definition: { ...definition, id: foreignIdentity.localId }, occurrenceId: 'example.notes:24',
                } }),
            } },
        } });
        daemonRpc.mockImplementation(async (request: { method: string; machineId: string }) => {
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE && request.machineId === machineId) {
                if (composition === 'missing') throw new Error('Machine offline');
                return { protocolVersion: 1, projectionDigest: 'a'.repeat(64), projection: daemonProjection };
            }
            return answerActionSchemasRead(request);
        });
        const machineProjection = await loadDaemonMergedProjectionCacheEntry({
            sections: 'complete', machineId, serverId: scope.serverId, accountLifetime, reuseFreshReady: false,
        });
        const attachmentEntries = machineProjection?.kind === 'ready'
            ? machineProjection.inputs.pluginUiProjection?.composerAttachmentsById ?? null
            : null;
        const actionInput = TriageRunConfiguredActionInputV1Schema.parse({ v: 1, handoff: {
            task: mode === 'ask' ? 'investigate' : 'fix', configuredActionId: action.actionId,
            context: { kind: 'entry', entry: selected }, evidence: [{ kind: 'entry', entry: selected }],
            sessionChoice: { kind: 'existing', session: { selector: 'sessions', addresses: [session] } },
            agentChoice: { kind: 'configured' }, delivery: 'compose',
        }, ...(mode === 'ask' ? {} : { taskTake: { take: { expectedVersion: 4 }, delivery: {
            kind: 'send', idempotencyKey: 'give-to-session', returnResult: true, text: 'Work from this Task.',
            attachments: [{ ...selected, title: task.presentation.label, display: task.display }],
        } } }) });
        const effects: string[] = [];
        const draftWrites: unknown[] = [];
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime,
            pluginId: manifest.id, localId: declaration.id, occurrenceId: accountOrigin.custodyId,
            accountSourceCustody: accountOrigin.sourceCustody, artifactGraph,
            accountManifest: { ...manifest, contributes: { actions: [declaration], resources: [] } },
            accountHandler: async (rawInput, context) => {
                const input = TriageRunConfiguredActionInputV1Schema.parse(rawInput);
                // In this journey the external storage and Session status ports return fixtures.
                // The configured handoff, Side Chat, attachment admission and draft owner are live.
                const boundaryContext = { ...context, services: { ...context.services,
                    storage: { account: { collection: () => collections.userMarks } },
                    actions: { execute: async (actionId: string, value: Record<string, unknown>) => {
                        expect(actionId).toBe('tasks.internal.transition');
                        const releasing = value.state === 'unstarted';
                        effects.push(releasing ? 'give back' : 'take');
                        if (mode === 'refused') return { status: 'refused', reason: 'task_version_conflict' };
                        if (mode === 'conflict' && !releasing) setDraft('A newer note');
                        return { status: 'applied', scope,
                            ...(releasing ? {} : { claimOwnedByCall: true,
                                beforeTake: { takeKey: makeTodoGiveBackTakeKeyV1('give-to-session'), state: 'unstarted' } }),
                            todo: {
                                id: entryRef.entryId, ownerAccountId: scope.accountId, taskId: entryRef.entryId,
                                title: task.presentation.label, done: false, state: releasing ? 'unstarted' : 'started',
                                createdAt: 1, updatedAt: 2, version: releasing ? 6 : 5,
                                ...(releasing ? {} : { attemptBinding: { sessionId: session.sessionId } }),
                            } };
                    } },
                } } as unknown as typeof context;
                const host = createTriageConfiguredActionHost({ ...boundaryContext, ui: { ...context.ui,
                    applyComposer: async (target, transaction, options) => {
                        const reply = await context.ui.applyComposer(target, mode === 'foreign' ? {
                            ...transaction, operations: transaction.operations.map(operation => operation.kind === 'attachment.add'
                                ? { ...operation, attachmentLocalId: foreignIdentity.localId } : operation),
                        } : transaction, options);
                        draftWrites.push(reply);
                        return reply;
                    },
                } });
                return runTriageConfiguredHandoffV1({
                    ...host,
                    readSession: async () => ({ ...session, acceptedWorkspace: {
                        checkout: { serverId: scope.serverId, workspaceId: 'workspace-a', machineId: 'machine-a', rootPath: '/workspaces/example' },
                    } }),
                    executeAction: async () => ({ v: 1, availability: 'parsed', revision: '1', actions: [{
                        ...action, ...(mode === 'ask' ? { takesTask: false, workspaceMode: 'reference_only' } : {}),
                    }] }),
                }, input.handoff, { entries: [task], signal: context.signal, session, taskTake: input.taskTake });
            },
        });
        let projectionLoading = composition === 'loading';
        let sawLoading!: () => void;
        const loadingObserved = new Promise<void>(resolve => { sawLoading = resolve; });
        const mountComposer = () => registerSessionComposerPresentationTarget(session, {
            readScope: () => scope, readRevision: () => owner.read().revision, replace: () => owner.read().revision,
            readSnapshot: () => projectComposerDocumentSnapshot({ owner,
                attachmentCatalog: { entriesById: null }, presentation: {
                    layout: 'wrap', focused: true, editable: sessionAccess.capabilities.submitAgentInput,
                    submittable: true, submitting: false, running: false,
                } }),
            commitDocument: ({ expectedRevision, mutation }) => owner.apply(expectedRevision, mutation),
            commitDocumentEmitsChange: true,
            createAttachmentInstanceId: () => '11111111-1111-4111-8111-111111111112',
            isAttachmentCompositionLoading: () => {
                if (projectionLoading) sawLoading();
                return projectionLoading;
            },
            readAttachmentComposition: () => projectionLoading || attachmentEntries === null ? null : {
                composerAttachmentsById: attachmentEntries,
            },
        });
        let releaseComposer: (() => void) | undefined;
        const releaseSideChat = registerSideChatActionOwner({ lifetime: accountLifetime, presentation,
            isWindowPresented: () => true, close: presentation.close,
            open: async (address, record, isCurrent) => {
                effects.push('open');
                const result = await presentation.openExisting(address, record, {
                    isCurrent, resolve: async () => null, claim: async () => null,
                });
                if (result.status === 'applied') {
                    releaseComposer?.();
                    releaseComposer = mountComposer();
                }
                return result;
            },
        });
        try {
            if (chat === 'mounted') {
                expect(presentation.open(session)).toBe(true);
                releaseComposer = mountComposer();
            } else {
                expect(presentation.read()).toEqual([]);
            }
            await activation.composition.reconcile([activation.activation]);
            const registered = resolvePluginUiClientActionRegistration({
                action: activation.action, platform: CLIENT_ACTION_TARGET.platform, reader: activation.composition,
            });
            if (!registered) throw new Error('Expected the registered Account Action');
            if (composition === 'missing') {
                expect(attachmentEntries).toBeNull();
            } else {
                const mountedEntry = attachmentEntries?.[id];
                if (!mountedEntry) throw new Error('Expected the Machine projection to produce the composer attachment');
                expect(registered.registration.occurrenceId).not.toBe(mountedEntry.occurrenceId);
            }
            nestedActionConfirmation.onShow = approve => approve();
            const handoff = dispatchPluginSurfaceAction({
                action: actionIdentity, resolveContributedAction: resolveExactClientAction(activation.action),
                input: actionInput, clientAction: {},
            });
            if (composition === 'loading') {
                expect(await Promise.race([
                    loadingObserved.then(() => 'waiting'),
                    handoff.then(() => 'finished'),
                ])).toBe('waiting');
                expect(effects).toEqual([]);
                expect(owner.read().document).toMatchObject({ text: 'Existing note', composerAttachments: [] });
                projectionLoading = false;
                notifyComposerPresentationTargetChanged(ref);
            }
            const outcome = await handoff;
            const presentationEffects = chat === 'mounted' ? [] : ['open'];
            const { document } = owner.read();
            if (access === 'view' || mode === 'conflict' || mode === 'refused' || mode === 'foreign' || composition === 'missing') {
                expect(outcome, JSON.stringify({ outcome, effects, draftWrites })).toMatchObject({ ok: true, result: { handoff: {
                    kind: 'unavailable', ...(mode === 'refused' ? { detail: { cause: 'task_version_conflict' } }
                        : { reason: 'composerUnavailable' }),
                } } });
                const taskEffects = mode === 'conflict' || mode === 'foreign' ? ['take', 'give back'] : mode === 'refused' ? ['take'] : [];
                expect(effects).toEqual([...presentationEffects, ...taskEffects]);
                if (composition === 'missing' && outcome.ok) {
                    const result = TriageRunConfiguredActionResultV1Schema.parse(outcome.result);
                    expect(describeTriageEntrySessionPhaseV1({ kind: 'handoffSettled', result })?.label)
                        .toBe('The selected Session’s draft is unavailable.');
                }
                expect(draftWrites).toMatchObject(mode === 'conflict' ? [{ status: 'conflict' }] : mode === 'foreign'
                    ? [{ status: 'invalidOperation', operationIndex: 1, reason: 'attachment_authority_mismatch' }] : []);
                expect(document).toMatchObject({ text: mode === 'conflict' ? 'A newer note' : 'Existing note', composerAttachments: [] });
            } else {
                expect(outcome, JSON.stringify({ outcome, effects, draftWrites })).toMatchObject({ ok: true, result: { handoff: {
                    kind: 'composed', destination: { kind: 'existing', session },
                } } });
                expect(effects).toEqual(mode === 'ask' ? presentationEffects : [...presentationEffects, 'take']);
                expect(document).toMatchObject({ text: mode === 'ask' ? expect.stringMatching(/^Existing note\n\n/)
                    : 'Existing note\n\nWork from this Task.', composerAttachments: [
                    { attachment: identity, value: { entryRef } },
                ] });
            }
        } finally {
            releaseComposer?.();
            releaseSideChat();
            nestedActionConfirmation.onShow = null;
            await activation.composition.unload();
            clearPluginAccountAvailabilityProjection();
            accountLifetime.retire();
            getStorage().setState({ sessions: previous.sessions, sessionLocalStateScope: previous.sessionLocalStateScope,
                profileScope: previous.profileScope });
            publishAppliedActiveServerSnapshot(previousApplied, previousRuntimeAvailable);
        }
    });

    it.each(['dispatcher', 'catalog'] as const)('preserves a host trigger anchor when an unmounted client Action asks for a Session address (%s)', async entry => {
        const { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const previousScope = getStorage().getState().profileScope;
        const previousSnapshot = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        getStorage().setState({ profileScope: { serverId: 'server-client-action', accountId: 'test-account' } });
        publishAppliedActiveServerSnapshot({ serverId: 'server-client-action', serverUrl: 'https://client-action.example', generation: 0 });
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        onTestFinished(() => {
            retireActiveServerAccountScopeLifetime();
            getStorage().setState({ profileScope: previousScope });
            publishAppliedActiveServerSnapshot(previousSnapshot, previousAvailable);
        });
        if (!accountLifetime) throw new Error('Missing real captured Account lifetime');
        const anchor = { kind: 'rect', rect: { left: 24, top: 36, width: 32, height: 32 } } as const;
        const activation = createClientActionActivation({ accountLifetime,
            handler: async (_input, context) => await context.ui.selectActionInput({
                hostAction: { action: 'session.transcript.get', projection: 'sessionAddress' },
            }),
        });
        const { Modal } = await import('@/modal');
        const show = vi.spyOn(Modal, 'show').mockImplementation(config => {
            const props = config.props as Readonly<{ onResolve(selection: unknown): void }>;
            queueMicrotask(() => props.onResolve({ kind: 'existingSession', serverId: accountLifetime.scope.serverId, sessionId: 'chosen' }));
            return 'action-session-selector';
        });
        const hide = vi.spyOn(Modal, 'hide').mockImplementation(() => {});
        try {
            await activation.composition.reconcile([activation.activation]);
            const outcome = entry === 'dispatcher' ? await dispatchPluginSurfaceAction({
                action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id },
                resolveContributedAction: resolveExactClientAction(activation.action), clientAction: {},
                actionInputAnchor: anchor,
            }) : await (async () => {
                const { createPluginContributedActionController } = await import('../actions/pluginContributedActionController');
                const { openPluginContributedAction } = await import('../actions/openPluginContributedAction');
                const plugin = {
                    pluginId: CALLER_PLUGIN_ID, title: 'Selector tools', description: null, version: '1.2.3',
                    enabled: true, generation: CLIENT_ACTION_GENERATION, generationLabel: String(CLIENT_ACTION_GENERATION),
                    immutableGenerationId: activation.action.occurrenceId, status: null, provenance: null, diagnostics: [],
                    actions: [{ id: activation.action.id, occurrenceId: activation.action.occurrenceId,
                        title: 'Choose a Session', description: null, icon: null, scopes: ['global'], surfaces: ['ui'],
                        placementBindings: ['detailsPanel'], slash: null, priority: null, dangerLevel: 'safe', confirmation: null,
                        available: true }], resources: [], editableSettingsGroups: [],
                } satisfies import('@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters').PluginProjectionEntry;
                const controller = createPluginContributedActionController({ resolveCurrent: () => ({
                    pluginProjectionById: { [CALLER_PLUGIN_ID]: plugin },
                    resolveContributedAction: resolveExactClientAction(activation.action),
                    host: { machineId: null, serverId: accountLifetime.scope.serverId, accountLifetime },
                }) });
                const action = controller.list({ placement: 'detailsPanel', scope: 'global' })[0];
                expect(action).toBeDefined();
                if (!action) throw new Error('Missing registered catalog Action');
                const opened = await openPluginContributedAction({ controller, action, anchor });
                expect(opened.kind).toBe('direct');
                return opened.kind === 'direct' ? opened.outcome : null;
            })();
            expect(outcome).toMatchObject({ ok: true, result: { kind: 'sessionAddress', session: { sessionId: 'chosen' } } });
            const { validateContributedActionSessionAddressV1 } = await import('@happier-dev/protocol/actions/executor/sessionTargets');
            expect(validateContributedActionSessionAddressV1({ selectionScope: accountLifetime, callerPluginId: CALLER_PLUGIN_ID,
                sessionAddress: { serverId: accountLifetime.scope.serverId, sessionId: 'chosen' } })).toMatchObject({ ok: true });
            expect(show.mock.calls.at(-1)?.[0].chrome).toMatchObject({ anchor, phonePresentation: 'sheet' });
        } finally { await activation.composition.unload(); show.mockRestore(); hide.mockRestore(); }
    });

    it.each(['catalog', 'reference', 'review', 'routed', 'denied', 'stale', 'wrong-row', 'machine-missing'] as const)('admits Account client message menu context and keeps reference refusals at dispatch (%s)', async entry => {
        const { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const previousScope = getStorage().getState().profileScope;
        const previousSnapshot = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        getStorage().setState({ profileScope: { serverId: 'server-client-action', accountId: 'test-account' } });
        publishAppliedActiveServerSnapshot({ serverId: 'server-client-action', serverUrl: rpcHomes.get('server-client-action')!.serverUrl, generation: 0 });
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        onTestFinished(() => {
            retireActiveServerAccountScopeLifetime();
            getStorage().setState({ profileScope: previousScope });
            publishAppliedActiveServerSnapshot(previousSnapshot, previousAvailable);
        });
        if (!accountLifetime) throw new Error('Missing real captured Account lifetime');
        let handlerEntered = false;
        let receivedMessage: unknown;
        const reference = { v: 1, sessionId: 'message-session', messageId: 'assistant-message', observedRevision: 'revision-1' } as const;
        const { createSessionFixture, createPlainSessionByIdResponseFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { createSessionReadBatchFetchBoundary } = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
        const { SessionMessageV1Schema } = await import('@happier-dev/protocol/sessions/messages/sessionMessagesPageV1');
        const session = createSessionFixture({ id: reference.sessionId, encryptionMode: 'plain' });
        const outbound = entry === 'review'
            ? buildReviewCommentsOutboundMessage({ sessionId: reference.sessionId, drafts: [],
                additionalMessage: 'Please check this. '.repeat(2_000) })
            : entry === 'routed' ? resolveSubagentLaunchStructuredSend({
                kind: 'agent_team_create', teamId: 'qa-team', description: 'Coordinate QA work.',
            }) : null;
        const role = outbound ? 'user' : 'agent';
        const expectedText = outbound?.displayText ?? 'Selected answer';
        const available = entry === 'catalog' || entry === 'reference' || outbound !== null;
        const row = SessionMessageV1Schema.parse({ id: reference.messageId, seq: 1, localId: null, createdAt: 1,
            messageRole: role, messageActionReference: reference,
            content: { t: 'plain', v: { role, content: { type: 'text', text: outbound?.text ?? expectedText },
                ...(outbound ? { meta: { displayText: outbound.displayText,
                    ...('metaOverrides' in outbound ? outbound.metaOverrides : outbound.messageMeta) } } : {}) } } });
        network.setHttpResponder(createSessionReadBatchFetchBoundary(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path.endsWith('/messages/action-reference/resolve') && entry === 'denied') return Response.json({ error: 'forbidden' }, { status: 403 });
            if (path.endsWith('/messages/action-reference/resolve')) return Response.json({ status: 'available', message: {
                sessionId: reference.sessionId, messageId: reference.messageId, observedRevision: reference.observedRevision, seq: 1, messageRole: role,
            } });
            if (path === '/v2/sessions/message-session') return Response.json(createPlainSessionByIdResponseFixture(session));
            if (path === '/v1/sessions/message-session/messages') return Response.json({ messages: [{ ...row, ...(entry === 'wrong-row' ? { id: 'another-message' } : {}),
                messageActionReference: { ...reference, ...(entry === 'stale' ? { observedRevision: 'revision-2' } : {}) } }], hasMore: false });
            return createEmptyAccountBootstrapHttpResponse(path, init);
        }));
        const declaration = {
            id: 'refresh-index', title: 'Create task', scopes: ['message'], surfaces: ['ui'],
            placementBindings: ['message.menu'], dangerLevel: 'safe',
            execution: { target: 'client', client: {
                artifactId: CLIENT_ACTION_TARGET.artifactId, exportName: CLIENT_ACTION_TARGET.exportName,
            }, platforms: [CLIENT_ACTION_TARGET.platform] },
        } satisfies import('@happier-dev/protocol/plugins/actions/v2').PluginActionContributionV2;
        const manifest = ingestPluginManifestV2({
            schemaVersion: 2, id: CALLER_PLUGIN_ID, version: '1.2.3', displayName: 'Message tools',
            runtime: { apiVersion: 1 }, contributes: { actions: [declaration] },
        });
        if (!manifest.ok) throw new Error('Message Action fixture manifest did not ingest');
        publishClientActionAvailabilityFixture(accountLifetime.scope, manifest.manifest);
        const admission = readPluginAccountAvailability(accountLifetime.scope).readCurrentAccountExecution(CALLER_PLUGIN_ID);
        if (admission.kind !== 'available') throw new Error('Expected published Message Action Account custody');
        const activation = createClientActionActivation({ accountLifetime, accountPlacement: true,
            occurrenceId: admission.custodyId, accountActionDeclaration: declaration,
            handler: async (_input, context) => { handlerEntered = true; receivedMessage = context.messageAction; return {}; },
        });
        const { Modal } = await import('@/modal');
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        try {
            await activation.composition.reconcile([activation.activation]);
            const { createPluginContributedActionController } = await import('../actions/pluginContributedActionController');
            const { openPluginContributedAction } = await import('../actions/openPluginContributedAction');
            const plugin = {
                pluginId: CALLER_PLUGIN_ID, title: 'Message tools', description: null, version: '1.2.3',
                enabled: true, generation: CLIENT_ACTION_GENERATION, generationLabel: String(CLIENT_ACTION_GENERATION),
                immutableGenerationId: activation.action.occurrenceId, status: null, provenance: null, diagnostics: [],
                actions: [{ id: activation.action.id, occurrenceId: activation.action.occurrenceId,
                    title: 'Create task', description: null, icon: null, scopes: ['message'], surfaces: ['ui'],
                    placementBindings: ['message.menu'], slash: null, priority: null, dangerLevel: 'safe', confirmation: null,
                    available: true }], resources: [], editableSettingsGroups: [],
            } satisfies import('@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters').PluginProjectionEntry;
            const controller = createPluginContributedActionController({ resolveCurrent: () => ({
                pluginProjectionById: { [CALLER_PLUGIN_ID]: plugin },
                resolveContributedAction: resolveExactClientAction(entry === 'machine-missing'
                    ? PluginProjectedActionV2Schema.parse({ ...activation.action, execution: { target: 'daemon' } }) : activation.action),
                host: { machineId: entry === 'machine-missing' ? undefined : CLIENT_ACTION_HOST_ORIGIN.machineId, serverId: accountLifetime.scope.serverId, accountLifetime,
                    sessionId: 'message-session', messageActionReference: {
                        v: 1, sessionId: 'message-session', messageId: 'assistant-message', observedRevision: 'revision-1',
                    },
                },
            }) });
            if (entry === 'machine-missing') {
                expect(controller.list({ placement: 'message.menu', scope: 'message' })).toEqual([]);
                expect(handlerEntered).toBe(false);
                return;
            }
            if (entry === 'catalog') {
                const action = controller.list({ placement: 'message.menu', scope: 'message' })[0];
                if (!action) throw new Error('Missing registered catalog Action');
                const opened = await openPluginContributedAction({ controller, action });
                expect(opened).toMatchObject({ kind: 'direct', outcome: {
                    ok: true, result: {},
                } });
            } else {
                const dispatched = await controller.invokeReference({
                    pluginId: CALLER_PLUGIN_ID, localId: activation.action.id,
                }, {});
                if (available) {
                    expect(dispatched).toMatchObject({ kind: 'settled', outcome: { ok: true, result: {} } });
                } else {
                    expect(dispatched).toMatchObject({ kind: 'settled', outcome: {
                        ok: false, code: 'plugin_message_action_unavailable', reason: 'plugin_message_action_unavailable',
                    } });
                }
            }
            if (available) {
                expect(handlerEntered).toBe(true);
                expect(receivedMessage).toMatchObject({ sessionId: reference.sessionId, messageId: reference.messageId,
                    observedRevision: reference.observedRevision, visibleText: expectedText });
                expect(alert).not.toHaveBeenCalled();
                expect(network.httpRequests.filter(request => new URL(request.url).pathname === '/v1/sessions/message-session/messages')).toHaveLength(1);
                expect(daemonRpc.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE)).toHaveLength(0);
                return;
            }
            expect(handlerEntered).toBe(false);
            expect(alert).not.toHaveBeenCalled();
        } finally { await activation.composition.unload(); alert.mockRestore(); }
    });

    it('reads an unmounted client Action target projection from its registered authority', async () => {
        const accountLifetime = clientAccountLifetime();
        const targetedContributions = {
            target: { pluginId: CALLER_PLUGIN_ID, occurrenceId: `occurrence-${CALLER_PLUGIN_ID}`, sourceCustody: TARGET_SOURCE_CUSTODY },
            points: [],
        };
        daemonRpc.mockImplementation(async (request: Readonly<{ method: string }>) => (
            request.method === RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ
                ? { status: 'current', targetedContributions, targetedSurfaceMounts: [] }
                : answerActionSchemasRead(request)
        ));
        const activation = createClientActionActivation({
            accountLifetime,
            handler: async (_input, context) => ({
                ...(await context.ui.context()),
                supportsSelection: context.ui.version().methods.includes('selectActionInput'),
            }),
        });
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            await expect(dispatchPluginSurfaceAction({
                action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id },
                input: null,
                resolveContributedAction: resolveExactClientAction(activation.action),
                clientAction: {},
            })).resolves.toEqual({ ok: true, result: { targetedContributions, accountScope: accountLifetime.scope, supportsSelection: true } });
            expect(daemonRpc).toHaveBeenCalledWith(expect.objectContaining({
                method: RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ,
                machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId,
                serverId: 'server-client-action',
                payload: expect.objectContaining({ pluginId: CALLER_PLUGIN_ID }),
            }));
        } finally {
            await activation.composition.unload();
        }
    });

    it('refuses source handles from a newer target occurrence while the client Action remains registered', async () => {
        daemonRpc.mockImplementation(async (request: Readonly<{ method: string }>) => (
            request.method === RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ
                ? { status: 'current', targetedContributions: {
                    target: { pluginId: CALLER_PLUGIN_ID, occurrenceId: 'replacement-target', sourceCustody: TARGET_SOURCE_CUSTODY },
                    points: [],
                }, targetedSurfaceMounts: [] }
                : answerActionSchemasRead(request)
        ));
        const activation = createClientActionActivation({
            accountLifetime: clientAccountLifetime(),
            handler: async (_input, context) => {
                await expect(context.ui.context()).rejects.toMatchObject({ code: 'plugin_action_generation_retired' });
                return { refused: true };
            },
        });
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            await expect(dispatchPluginSurfaceAction({
                action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, input: null,
                resolveContributedAction: resolveExactClientAction(activation.action), clientAction: {},
            })).resolves.toEqual({ ok: true, result: { refused: true } });
        } finally {
            await activation.composition.unload();
        }
    });

    it('relays only host-admitted input from an unmounted client Action through its bound daemon authority', async () => {
        const accountLifetime = clientAccountLifetime();
        const operation = COMPOSED_TARGETED_OPERATION;
        const targetedContributions = { ...COMPOSED_TARGETED_CONTRIBUTIONS, target: {
            ...COMPOSED_TARGETED_CONTRIBUTIONS.target, occurrenceId: `occurrence-${CALLER_PLUGIN_ID}`,
        } };
        const selectedAction = PluginProjectedActionV2Schema.parse({
            id: operation.action.localId, pluginId: operation.action.pluginId,
            occurrenceId: operation.contributor.occurrenceId, title: 'Prepare',
            scopes: ['global'], surfaces: ['plugin'], execution: { target: 'daemon' },
            dangerLevel: 'safe', available: true,
        });
        const relayAction = PluginProjectedActionV2Schema.parse({
            id: 'start-reviewed', pluginId: CALLER_PLUGIN_ID, occurrenceId: `occurrence-${CALLER_PLUGIN_ID}`,
            title: 'Start reviewed', scopes: ['global'], surfaces: ['ui'], execution: { target: 'daemon' },
            dangerLevel: 'safe', available: true,
        });
        // Selection reads the declared schema from its daemon, not the projection.
        clientActionSchemasByQualifiedId.set(buildQualifiedPluginContributionKey(operation.action), {
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        });
        daemonRpc.mockImplementation(async (request: Readonly<{ method: string }>) => {
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) {
                return { status: 'current', targetedContributions, targetedSurfaceMounts: [] };
            }
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                return { protocolVersion: 1, projectionDigest: 'operation-input-digest', projection: { v: 2, generation: 1, familiesById: {},
                    installedPackagesById: { [selectedAction.pluginId]: {
                        id: selectedAction.pluginId, displayName: 'Reviewer', version: '1.0.0', enabled: true,
                        source: { kind: 'localPath', locator: 'reviewer' },
                    } }, actionsById: { [`${selectedAction.pluginId}/${selectedAction.id}`]: selectedAction },
                } };
            }
            return answerActionSchemasRead(request);
        });
        expect(await loadDaemonMergedProjectionCacheEntry({ sections: 'complete', machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId,
            serverId: 'server-client-action', accountLifetime, reuseFreshReady: false })).toMatchObject({ kind: 'ready' });
        const transported: unknown[] = [];
        const activation = createClientActionActivation({
            accountLifetime,
            handler: async (_input, context) => {
                const selected = await context.ui.selectActionInput({ operation, draft: {} });
                if (selected.kind !== 'submitted') throw new Error('selection did not submit');
                const carrier = { operation, result: selected };
                await expect(context.ui.executeAction('start-reviewed', {}, {
                    selectedActionInput: { ...carrier, result: { ...selected, input: { forged: true } } },
                })).rejects.toMatchObject({ code: 'plugin_surface_targeted_selection_invalid' });
                await context.ui.executeAction('start-reviewed', { selection: selected }, { selectedActionInput: carrier });
                return { selected };
            },
        });
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const result = await dispatchPluginSurfaceAction({
                action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, input: null,
                resolveContributedAction: (identity) => identity.localId === relayAction.id
                    ? relayAction : resolveExactClientAction(activation.action)(identity),
                clientAction: { execute: async (machineId, request) => {
                    transported.push({ machineId, ...request });
                    return { supported: true, result: { ok: true, result: null } };
                } },
            });
            expect(result).toEqual({ ok: true, result: expect.objectContaining({ selected: expect.objectContaining({ kind: 'submitted', input: {} }) }) });
            const describes = daemonRpc.mock.calls.map(([request]) => request).filter(request =>
                request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
            expect(describes).toHaveLength(2);
            expect(describes[1].payload).toMatchObject({ knownProjectionDigest: 'operation-input-digest' });
            expect(transported).toEqual([expect.objectContaining({
                machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId,
                serverId: 'server-client-action',
                invocation: expect.objectContaining({ kind: 'clientPluginAction' }),
                selectedActionInputCarrier: expect.objectContaining({ operation,
                    result: expect.objectContaining({ selection: expect.objectContaining({ target: {
                        pluginId: CALLER_PLUGIN_ID, sourceCustody: TARGET_SOURCE_CUSTODY,
                    } }) }),
                }),
            })]);
        } finally {
            await activation.composition.unload();
        }
    });

    it('reads the current UI snapshot only after current-intent approval for a writes-remote client Action', async () => {
        const snapshotAtDispatch: CurrentUiContextSnapshotV1 = {
            navigation: { area: 'app' as const, screen: 'initial' },
            commands: [],
        };
        let currentSnapshot = snapshotAtDispatch;
        const snapshotAfterApproval: CurrentUiContextSnapshotV1 = {
            navigation: { area: 'plugin' as const, screen: 'issue-detail', title: 'Issue 42' },
            entity: { kind: 'issue', label: 'Issue 42' },
            commands: [],
        };
        const readCurrentUiContext = vi.fn(() => currentSnapshot);
        let resolveCurrentIntent!: (result: Readonly<{
            status: 'approved';
            fingerprint: string;
        }>) => void;
        let requestedFingerprint!: string;
        let currentIntentRequested!: () => void;
        const currentIntentRequestedPromise = new Promise<void>((resolve) => {
            currentIntentRequested = resolve;
        });
        const handler = vi.fn(async (_input: PluginUiJsonValueV1, context: Parameters<PluginClientActionHandler>[1]) => ({
            currentUiContext: context.currentUiContext ?? null,
        }));
        const activation = createClientActionActivation({
            dangerLevel: 'writesRemote',
            handler,
        });
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const requestCurrentIntent = vi.fn(({ fingerprint }: Readonly<{ fingerprint: string }>) => {
                requestedFingerprint = fingerprint;
                currentIntentRequested();
                return new Promise<PluginActionCurrentIntentResult>((resolve) => { resolveCurrentIntent = resolve; });
            });
            const pending = dispatchPluginSurfaceAction({
                callerPluginId: CALLER_PLUGIN_ID,
                action: 'refresh-index',
                input: null,
                resolveContributedAction: resolveExactClientAction(activation.action),
                clientAction: {
                    currentUiContext: readCurrentUiContext,
                },
                requestCurrentIntent,
            });
            await currentIntentRequestedPromise;
            expect(readCurrentUiContext).not.toHaveBeenCalled();
            expect(handler).not.toHaveBeenCalled();

            currentSnapshot = snapshotAfterApproval;
            resolveCurrentIntent({
                status: 'approved',
                fingerprint: requestedFingerprint,
            });

            await expect(pending).resolves.toEqual({
                ok: true,
                result: {
                    currentUiContext: snapshotAfterApproval,
                },
            });
            expect(handler).toHaveBeenCalledTimes(1);
            expect(handler).toHaveBeenCalledWith(null, expect.objectContaining({
                currentUiContext: snapshotAfterApproval,
            }));
            expect(requestCurrentIntent).toHaveBeenCalledTimes(1);
            expect(readCurrentUiContext).toHaveBeenCalledTimes(1);
        } finally {
            await activation.composition.unload();
        }
    });

    it('invokes an Action-only exact client registration without daemon fallback', async () => {
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true as const,
            result: { ok: true as const, result: { daemonShouldNotRun: true } },
        }));
        let receivedContext: unknown;
        const handler = vi.fn(async (input: PluginUiJsonValueV1, context: unknown) => {
            receivedContext = context;
            return { input, executed: true };
        });
        const clientHandler: PluginClientActionHandler = async (input, context) => handler(input, context);
        const activation = createClientActionActivation({ handler: clientHandler });
        const action = activation.action;
        await activation.composition.unload();
        try {
            await expect(activation.composition.reconcile([activation.activation])).resolves.toEqual([
                expect.objectContaining({ result: { ok: true } }),
            ]);

            await expect(dispatchPluginSurfaceAction({
                callerPluginId: CALLER_PLUGIN_ID,
                action: 'refresh-index',
                input: { source: 'surface' },
                resolveContributedAction: resolveExactClientAction(action),
                // A daemon outage must not decide a client Action's availability.
                isContributedActionAvailable: () => false,
                contributedAction: {
                    ...mountedActionBinding(),
                    execute: contributed,
                },
                clientAction: {
                },
            })).resolves.toEqual({
                ok: true,
                result: {
                    input: { source: 'surface' },
                    executed: true,
                },
            });

            expect(receivedContext).toEqual(expect.objectContaining({
                plugin: { id: CALLER_PLUGIN_ID, version: '1.2.3' },
                contribution: {
                    id: 'refresh-index',
                    qualifiedId: `${CALLER_PLUGIN_ID}/actions/refresh-index`,
                },
                invocationSurface: 'ui',
            }));

            expect(resolvePluginUiClientActionRegistration({
                action,
                platform: CLIENT_ACTION_TARGET.platform,
                reader: activation.composition,
            })).not.toBeNull();
            expect(handler).toHaveBeenCalledTimes(1);
            expect(contributed).not.toHaveBeenCalled();
        } finally {
            await activation.composition.unload();
        }
    });

    it('addresses a client Action by its member generation while the union generation fences currentness', async () => {
        const handler = vi.fn(async () => ({ executed: true }));
        const activation = createClientActionActivation({ handler });
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            await expect(dispatchPluginResolvedSemanticCommand({
                projection: Object.freeze({
                    ...activation.projection,
                }),
                callerPluginId: CALLER_PLUGIN_ID,
                command: {
                    kind: 'executeAction',
                    action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id },
                },
                scopedLaunchFacts: {
                    serverId: null,
                    machineId: null,
                    interactionEnabled: true,
                },
                scopeIsCurrent: () => true,
            })).resolves.toEqual({ ok: true, result: { executed: true } });

            expect(handler).toHaveBeenCalledTimes(1);
        } finally {
            await activation.composition.unload();
        }
    });

    it('retains exact-origin nested daemon transport through the real client semantic Action router', async () => {
        const transport = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true,
            result: { ok: true, result: { rows: ['observed'] } },
        }));
        const activation = createClientActionActivation({
            handler: async (_input, context) => context.ui.executeAction('list', { limit: 1 }),
        });
        const list = resolveDaemonTargetAction({ pluginId: CALLER_PLUGIN_ID, localId: 'list' });
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const observed = await dispatchPluginResolvedSemanticCommand({
                projection: {
                    ...activation.projection,
                    actionsById: { ...activation.projection.actionsById, [`${CALLER_PLUGIN_ID}/list`]: list },
                },
                callerPluginId: CALLER_PLUGIN_ID,
                command: { kind: 'executeAction', action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, input: null },
                // The per-contribution origin must win over another ambient machine.
                scopedLaunchFacts: { ...CLIENT_ACTION_HOST_ORIGIN, machineId: 'ambient-other-machine', serverId: 'ambient-other-server' },
                scopeIsCurrent: () => true,
                execute: transport,
            });
            expect(observed).toEqual({ ok: true, result: { rows: ['observed'] } });
            expect(transport).toHaveBeenCalledWith(CLIENT_ACTION_ORIGIN.materializationRef.machineId, expect.objectContaining({
                serverId: CLIENT_ACTION_HOST_ORIGIN.serverId,
                expectedContributorOccurrenceId: activation.action.occurrenceId,
                invocation: {
                    kind: 'clientPluginAction',
                    clientActionBinding: {
                        pluginId: activation.action.pluginId,
                        contributionLocalId: activation.action.id,
                        occurrenceId: activation.action.occurrenceId,
                        materializationRef: CLIENT_ACTION_ORIGIN.materializationRef,
                    },
                },
            }));
        } finally {
            await activation.composition.unload();
        }
    });

    // Account Search's real manifest → activation → default palette dispatch is covered by
    // triageAccountDispatch.composed.test.tsx (personal search), including zero-Machine execution.
    // SEARCH-TRIAGE's approved Account migration superseded the client shared-window contract.

    it('rejects a new navigation from a suspended client handler after its invocation is cancelled', async () => {
        let enter!: () => void;
        let resume!: () => void;
        let finish!: () => void;
        const entered = new Promise<void>((resolve) => { enter = resolve; });
        const resumed = new Promise<void>((resolve) => { resume = resolve; });
        const finished = new Promise<void>((resolve) => { finish = resolve; });
        const navigation = vi.fn(async () => ({ ok: true as const }));
        const abort = new AbortController();
        let navigationError: unknown;
        const activation = createClientActionActivation({
            handler: async (_input, context) => {
                enter();
                await resumed;
                try {
                    await context.ui.openSurface('detail', null);
                } catch (error) {
                    navigationError = error;
                } finally {
                    finish();
                }
                return null;
            },
        });
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const invocation = dispatchPluginSurfaceAction({
                callerPluginId: CALLER_PLUGIN_ID,
                action: activation.action.id,
                input: null,
                resolveContributedAction: resolveExactClientAction(activation.action),
                clientAction: { openSurface: navigation },
                signal: abort.signal,
                isCurrent: () => true,
            });
            await entered;
            abort.abort();
            resume();
            await finished;
            expect(await invocation).toEqual({ ok: true, result: null });
            expect(navigation).not.toHaveBeenCalled();
            expect(navigationError).toMatchObject({ code: 'plugin_action_aborted' });
        } finally {
            resume();
            await activation.composition.unload();
        }
    });

    it('gives a client Action the shared scope and host-stamps nested daemon Action provenance', async () => {
        const accountLifetime = clientAccountLifetime();
        let nestedRequest: Parameters<PluginSurfaceContributedActionTransport> | undefined;
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async (...request) => {
            nestedRequest = request;
            return {
                supported: true as const,
                result: { ok: true as const, result: { rows: ['shared'] } },
            };
        });
        let nestedError: unknown;
        const handler: PluginClientActionHandler = async (_input, context) => {
            expect(context.ephemeralSharedScope).not.toBeNull();
            try {
                return await context.ui.executeAction('list', { limit: 1 });
            } catch (error) {
                nestedError = error;
                throw error;
            }
        };
        const activation = createClientActionActivation({ handler, accountLifetime });
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const resolveContributedAction = (identity: PluginContributionIdentityV1) => (
                identity.localId === activation.action.id
                    ? activation.action
                    : resolveDaemonTargetAction(identity)
            );
            const outcome = await dispatchPluginSurfaceAction({
                callerPluginId: CALLER_PLUGIN_ID,
                action: activation.action.id,
                input: null,
                resolveContributedAction,
                contributedAction: {
                    ...mountedActionBinding({ machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId }),
                    execute: contributed,
                },
                clientAction: {
                },
            });
            expect(nestedError).toBeUndefined();
            expect(outcome).toEqual({ ok: true, result: { rows: ['shared'] } });
            expect(contributed).toHaveBeenCalledTimes(1);
            const [machineId, options] = nestedRequest!;
            expect((await readContributedActionWire(machineId, options)).invocation).toEqual({
                kind: 'clientPluginAction',
                clientActionBinding: {
                    pluginId: CALLER_PLUGIN_ID,
                    contributionLocalId: 'refresh-index',
                    occurrenceId: activation.action.occurrenceId,
                    materializationRef: CLIENT_ACTION_ORIGIN.materializationRef,
                },
            });
        } finally {
            await activation.composition.unload();
        }
    });

    it('does not give an outer plugin shared scope to a nested cross-plugin client Action', async () => {
        const accountLifetime = clientAccountLifetime();
        const targetPluginId = 'happier.cross-plugin-target';
        const targetHandler = vi.fn<PluginClientActionHandler>(async (_input, context) => {
            const lease = context.ephemeralSharedScope?.acquire('shared-window', () => ({ value: 'wrong-cold-window', dispose() {} }));
            try { return { value: lease?.value ?? null }; } finally { lease?.release(); }
        });
        const target = createClientActionActivation({
            pluginId: targetPluginId,
            localId: 'target-action',
            surfaces: ['ui', 'voice'],
            // This is a different installed plugin module. Giving it distinct
            // bytes keeps the fixture from asking the canonical composition
            // to coalesce two unrelated activate() functions as one module.
            artifactGraph: Object.freeze({
                ...CLIENT_ACTION_ARTIFACT_GRAPH,
                digest: 'sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
            }),
            handler: targetHandler,
            accountLifetime,
        });
        const targetIdentity = {
            accountLifetime,
            pluginId: targetPluginId,
            occurrenceId: target.activation.occurrenceId,
            artifactDigest: target.activation.identity.artifactDigest,
            executionOrigin: clientActionExecutionOrigin(targetPluginId),
            isCurrent: () => true,
        };
        const targetScope = getPluginUiEphemeralSharedScope(targetIdentity);
        const mountedLease = targetScope!.acquire('shared-window', () => ({ value: 'target-mounted-window', dispose() {} }))!;
        const caller = createClientActionActivation({
            accountLifetime,
            handler: async (_input, context) => context.ui.executeAction({
                pluginId: targetPluginId,
                localId: target.action.id,
            }, null),
        });
        await caller.composition.unload();
        try {
            await caller.composition.reconcile([caller.activation, target.activation]);
            const actions = [caller.action, target.action];
            const outcome = await dispatchPluginSurfaceAction({
                callerPluginId: CALLER_PLUGIN_ID,
                action: caller.action.id,
                input: null,
                resolveContributedAction: (identity) => actions.find((candidate) => (
                    candidate.pluginId === identity.pluginId && candidate.id === identity.localId
                )) ?? null,
                clientAction: {
                },
            });
            expect(outcome).toEqual({
                ok: true,
                result: { value: 'target-mounted-window' },
            });
            expect(targetHandler).toHaveBeenCalledTimes(1);
        } finally {
            mountedLease.release();
            await caller.composition.unload();
        }
    });

    it('retires client invocation scope with its Account and refuses stale nested work', async () => {
        const accountLifetime = clientAccountLifetime();
        let retainedContext: Parameters<PluginClientActionHandler>[1] | undefined;
        const dispose = vi.fn();
        const activation = createClientActionActivation({
            accountLifetime,
            handler: async (_input, context) => {
                retainedContext = context;
                const lease = context.ephemeralSharedScope?.acquire('account-window', () => ({ value: 'account-a', dispose }));
                return { value: lease?.value ?? null };
            },
        });
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            expect(await dispatchPluginSurfaceAction({
                action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id },
                resolveContributedAction: resolveExactClientAction(activation.action),
                clientAction: {},
            })).toEqual({ ok: true, result: { value: 'account-a' } });
            accountLifetime.retire();
            expect(dispose).toHaveBeenCalledOnce();
            expect(retainedContext!.ephemeralSharedScope!.acquire('account-window', () => ({ value: 'invalid', dispose }))).toBeNull();
            await expect(retainedContext!.ui.executeAction('list', null)).rejects.toMatchObject({ code: 'plugin_action_generation_retired' });
        } finally {
            accountLifetime.retire();
            await activation.composition.unload();
        }
    });

    it('validates client Action input against the per-Action daemon schema and returns trusted plugin output as-is', async () => {
        const inputSchema = defineProtocolObject({
            title: defineProtocolString({ minLength: 1 }),
        }, { policy: 'additive-open/drop' }).jsonSchema;
        const outputSchema = defineProtocolObject({
            accepted: defineProtocolLiteral(true),
        }, { policy: 'additive-open/drop' }).jsonSchema;
        const handler = vi.fn(async (input: PluginUiJsonValueV1) => ({
            accepted: true,
            privateResult: input,
        }));
        const clientHandler: PluginClientActionHandler = async (input, context) => {
            expect(context).toBeDefined();
            return handler(input);
        };
        const activation = createClientActionActivation({
            handler: clientHandler,
            inputSchema,
            outputSchema,
        });
        const action = activation.action;
        const rpcCallsBefore = network.requests.length;
        // The bulk projection carries no schemas; dispatch reads them per Action.
        expect(action).not.toHaveProperty('inputSchema');
        expect(action).not.toHaveProperty('outputSchema');
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const dispatchInput = (input: PluginUiJsonValueV1) => dispatchPluginSurfaceAction({
                callerPluginId: CALLER_PLUGIN_ID,
                action: 'refresh-index',
                input,
                resolveContributedAction: resolveExactClientAction(action),
                clientAction: {},
            });

            await expect(dispatchInput({ title: '' })).resolves.toMatchObject({ ok: false });
            expect(handler).not.toHaveBeenCalled();
            await expect(dispatchInput({ title: 'Release', privateInput: true })).resolves.toEqual({
                ok: true,
                result: { accepted: true, privateResult: { title: 'Release' } },
            });
            expect(handler).toHaveBeenCalledWith({ title: 'Release' });
            const schemaReads = network.requests
                .slice(rpcCallsBefore)
                .filter((request) => request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ);
            // One read per Action occurrence, from the Action's own authority.
            expect(schemaReads).toEqual([expect.objectContaining({
                targetId: CLIENT_ACTION_HOST_ORIGIN.machineId,
                serverUrl: rpcHomes.get(CLIENT_ACTION_HOST_ORIGIN.serverId)!.serverUrl,
                token: rpcHomes.get(CLIENT_ACTION_HOST_ORIGIN.serverId)!.token,
                payload: {
                    machineId: CLIENT_ACTION_HOST_ORIGIN.machineId,
                    expectedOccurrenceId: action.occurrenceId,
                    qualifiedActionId: `${CALLER_PLUGIN_ID}/refresh-index`,
                },
            })]);
        } finally {
            await activation.composition.unload();
        }
    });

    it('does not repurpose an Action-only exact registration for a Voice invocation', async () => {
        const handler = vi.fn(async () => ({ shouldNotRun: true }));
        const clientHandler: PluginClientActionHandler = async () => handler();
        const activation = createClientActionActivation({ handler: clientHandler });
        const action = activation.action;
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);

            await expect(dispatchPluginSurfaceAction({
                callerPluginId: CALLER_PLUGIN_ID,
                action: 'refresh-index',
                input: null,
                resolveContributedAction: resolveExactClientAction(action),
                invocationSurface: 'voice',
                clientAction: {},
            })).resolves.toEqual({
                ok: false,
                code: 'unavailable',
                reason: 'plugin_action_surface_unavailable',
                actionHandlerInvocation: 'notStarted',
            });
            expect(handler).not.toHaveBeenCalled();
        } finally {
            await activation.composition.unload();
        }
    });

    it('invokes the same exact client Action registration from UI and Voice when both surfaces are declared', async () => {
        const handler = vi.fn(async (_input: PluginUiJsonValueV1, context: Parameters<PluginClientActionHandler>[1]) => ({
            invocationSurface: context.invocationSurface,
        }));
        const activation = createClientActionActivation({
            handler,
            surfaces: ['ui', 'voice'],
        });
        const action = activation.action;
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);

            const common = {
                callerPluginId: CALLER_PLUGIN_ID,
                action: 'refresh-index',
                input: null,
                resolveContributedAction: resolveExactClientAction(action),
                clientAction: {},
            } as const;
            await expect(dispatchPluginSurfaceAction(common)).resolves.toEqual({
                ok: true,
                result: { invocationSurface: 'ui' },
            });
            await expect(dispatchPluginSurfaceAction({
                ...common,
                invocationSurface: 'voice',
            })).resolves.toEqual({
                ok: true,
                result: { invocationSurface: 'voice' },
            });

            expect(handler).toHaveBeenCalledTimes(2);
            expect(resolvePluginUiClientActionRegistration({
                action,
                platform: CLIENT_ACTION_TARGET.platform,
                reader: activation.composition,
            })).not.toBeNull();
        } finally {
            await activation.composition.unload();
        }
    });

    it('withdraws an exact client registration before a pending confirmation can enter its handler', async () => {
        let resolveIntent!: (result: Readonly<{
            status: 'approved';
            fingerprint: string;
        }>) => void;
        let intentRequested!: () => void;
        const intentRequestedPromise = new Promise<void>((resolve) => { intentRequested = resolve; });
        const handler = vi.fn(async () => ({ shouldNotRun: true }));
        const clientHandler: PluginClientActionHandler = async () => handler();
        const activation = createClientActionActivation({
            dangerLevel: 'writesRemote',
            handler: clientHandler,
        });
        const action = activation.action;
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const pending = dispatchPluginSurfaceAction({
                callerPluginId: CALLER_PLUGIN_ID,
                action: 'refresh-index',
                input: { source: 'surface' },
                resolveContributedAction: resolveExactClientAction(action),
                clientAction: {},
                requestCurrentIntent: () => {
                    intentRequested();
                    return new Promise((resolve) => { resolveIntent = resolve; });
                },
            });
            await intentRequestedPromise;
            await activation.composition.unload();
            resolveIntent({
                status: 'approved',
                fingerprint: 'the retired confirmation must not be accepted',
            });

            await expect(pending).resolves.toEqual({
                ok: false,
                code: 'stale_surface',
                reason: 'plugin_action_generation_retired',
                message: 'Plugin action occurrenceId retired before dispatch',
                actionHandlerInvocation: 'notStarted',
            });
            expect(handler).not.toHaveBeenCalled();
        } finally {
            await activation.composition.unload();
        }
    });

    it.each(['synchronous', 'asynchronous'] as const)('keeps a known %s client handler fulfillment when caller cancellation arrives afterwards', async (settlement) => {
        const cancellation = new AbortController();
        let handlerReturned!: () => void;
        const handlerReturnedPromise = new Promise<void>((resolve) => { handlerReturned = resolve; });
        const handler = vi.fn(() => {
            handlerReturned();
            const value = { committed: true };
            return settlement === 'synchronous' ? value : Promise.resolve(value);
        });
        const clientHandler: PluginClientActionHandler = () => handler();
        const activation = createClientActionActivation({ handler: clientHandler });
        const action = activation.action;
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const pending = dispatchPluginSurfaceAction({
                callerPluginId: CALLER_PLUGIN_ID,
                action: 'refresh-index',
                input: null,
                resolveContributedAction: resolveExactClientAction(action),
                signal: cancellation.signal,
                clientAction: {},
            });
            await handlerReturnedPromise;
            cancellation.abort(new Error('caller stopped after the client effect settled'));

            await expect(pending).resolves.toEqual({ ok: true, result: { committed: true } });
        } finally {
            await activation.composition.unload();
        }
    });

    it.each([
        { accountPlacement: false, readOnly: false },
        { accountPlacement: true, readOnly: false },
        { accountPlacement: true, readOnly: true },
    ])('projects post-handler cancellation according to declared effect ($accountPlacement, readOnly=$readOnly)', async ({ accountPlacement, readOnly }) => {
        const cancellation = new AbortController();
        let handlerEntered!: () => void;
        const handlerEnteredPromise = new Promise<void>((resolve) => { handlerEntered = resolve; });
        let finishHandler!: (result: { committed: true }) => void;
        const handler = vi.fn(() => {
            handlerEntered();
            return new Promise<{ committed: true }>(resolve => { finishHandler = resolve; });
        });
        const clientHandler: PluginClientActionHandler = () => handler();
        const accountLifetime = accountPlacement ? clientAccountLifetime() : undefined;
        const activation = createClientActionActivation({ handler: clientHandler, accountPlacement, accountLifetime, readOnly });
        const action = activation.action;
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const pending = dispatchPluginSurfaceAction({
                callerPluginId: CALLER_PLUGIN_ID,
                action: 'refresh-index',
                input: null,
                resolveContributedAction: resolveExactClientAction(action),
                signal: cancellation.signal,
                clientAction: {},
            });
            await handlerEnteredPromise;
            cancellation.abort(new Error('caller stopped after the client handler started'));

            if (readOnly) {
                await expect(pending).resolves.toEqual({
                    ok: false,
                    code: 'unavailable',
                    reason: 'plugin_action_aborted',
                    message: 'Plugin action invocation was aborted',
                });
                finishHandler({ committed: true });
            } else {
                finishHandler({ committed: true });
                await expect(pending).resolves.toEqual({ ok: true, result: { committed: true } });
            }
            expect(handler).toHaveBeenCalledOnce();
        } finally {
            await activation.composition.unload();
            accountLifetime?.retire();
        }
    });

    it.each(['unreviewed', 'unbranded', 'mismatched-input', 'foreign-action', 'admitted-agent',
        'admitted-unavailable', 'admitted-denied', 'admitted-surface'] as const)(
        'consumes only exact admitted child review for a non-safe Account Action, proof=%s', async proof => {
        const handler = vi.fn(async () => ({ committed: true }));
        const clientHandler: PluginClientActionHandler = async () => handler();
        const accountLifetime = clientAccountLifetime();
        const activation = createClientActionActivation({
            dangerLevel: 'writesRemote',
            handler: clientHandler,
            accountPlacement: true,
            accountLifetime,
        });
        let action = activation.action;
        const requestCurrentIntent = vi.fn(async () => ({
            status: 'rejected' as const,
            code: 'plugin_action_current_intent_rejected',
        }));
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const dispatch = (context?: ActionExecutorContext) => dispatchPluginSurfaceAction({
                callerPluginId: CALLER_PLUGIN_ID,
                action: 'refresh-index',
                input: null,
                resolveContributedAction: resolveExactClientAction(action),
                clientAction: {},
                requestCurrentIntent,
                ...(context ? { hostAction: { context, execute: createActionExecutor({}).execute } } : {}),
            });
            const assertOutcome = async (context?: ActionExecutorContext) => {
                // The port has already bound this Action and input. A later
                // policy publication takes effect at the next admission.
                if (proof === 'admitted-unavailable') action = { ...action, accountAvailability: {
                    when: { fact: 'session.exists', operator: 'equals', value: true },
                } };
                if (proof === 'admitted-denied') action = { ...action, authorization: { ...action.authorization!,
                    scopedGrants: [{ id: 'selected-account', required: true, status: 'missing', requiredScope: {} }],
                } };
                if (proof === 'admitted-surface') action = { ...action, surfaces: ['voice'] };
                if (proof.startsWith('admitted-')) {
                    await expect(dispatch(context)).resolves.toEqual({ ok: true, result: { committed: true } });
                    expect(requestCurrentIntent).not.toHaveBeenCalled();
                    expect(handler).toHaveBeenCalledOnce();
                    return;
                }
                await expect(dispatch(context)).resolves.toEqual({
                    // A decline is a decision, not an absence. It must NOT settle as
                    // `unavailable`: an autonomous caller reads that as a transient
                    // gap and asks the same person again.
                    ok: false,
                    code: 'denied',
                    reason: 'plugin_action_current_intent_rejected',
                    actionHandlerInvocation: 'notStarted',
                    message: expect.stringMatching(/\S/u),
                });
                expect(requestCurrentIntent).toHaveBeenCalledTimes(1);
                expect(handler).not.toHaveBeenCalled();
            };
            if (proof === 'unreviewed') await assertOutcome();
            else {
                const action = { pluginId: CALLER_PLUGIN_ID, localId: proof === 'foreign-action' ? 'other-action' : 'refresh-index' };
                const operand = proof === 'mismatched-input' ? { reviewed: true } : null;
                const context: ActionExecutorContext = proof === 'admitted-agent'
                    ? { surface: 'agent', authority: 'account_automation', interactivePresentation: 'unavailable' }
                    : { surface: 'ui', authority: 'present_user' };
                const port = createHostReviewedChildPortV1({ actionId: 'machines.managed.power.set', input: { managedId: 'retained' },
                    context, plan: { children: [{ action, role: 'power' }] },
                    ...(proof === 'unbranded' ? {} : { reviewAdmitted: true as const,
                        policies: [{ action, role: 'power', surface: context.surface! }] }),
                    execute: async (_input, childContext) => { await assertOutcome(childContext); return { ok: true }; },
                });
                await port.invoke({ action, role: 'power', input: operand });
            }
        } finally {
            await activation.composition.unload();
            accountLifetime.retire();
        }
    });

    // The selected-operation carrier is a dispatcher-level settlement, not a
    // daemon-transport detail. A client-target Action must receive the same
    // reconstructed selected input, the same exact-input comparison, and the
    // same mounted-target ownership rule as a daemon-target Action (C1).
    it('settles the host-selected operation before branching to a client Action', async () => {
        const handler = vi.fn(async (input: PluginUiJsonValueV1) => ({ received: input }));
        const clientHandler: PluginClientActionHandler = async (input) => handler(input);
        const activation = createClientActionActivation({ handler: clientHandler });
        const action = activation.action;
        const targetedOperation = {
            point: { pointId: 'connection', protocol: { id: 'connection', version: 1 } },
            contributor: {
                pluginId: CALLER_PLUGIN_ID,
                contributionId: 'github-connection',
                occurrenceId: 'contributor-generation-a',
                sourceCustody: CONTRIBUTOR_SOURCE_CUSTODY,
            },
            role: 'setup',
            action: { pluginId: CALLER_PLUGIN_ID, localId: 'refresh-index' },
        } as const;
        const account = {
            service: { pluginId: 'acme.github', localId: 'github' },
            accountId: 'account-a',
        } as const;
        const selectedActionInput = {
            kind: 'submitted' as const,
            action: targetedOperation.action,
            input: { repository: 'happier-dev/happier' },
            selection: {
                target: {
                    pluginId: CALLER_PLUGIN_ID,
                    occurrenceId: 'target-generation-a',
                    sourceCustody: TARGET_SOURCE_CUSTODY,
                },
                point: targetedOperation.point,
                contributor: {
                    pluginId: targetedOperation.contributor.pluginId,
                    contributionId: targetedOperation.contributor.contributionId,
                    occurrenceId: targetedOperation.contributor.occurrenceId,
                    sourceCustody: targetedOperation.contributor.sourceCustody,
                },
            },
            connectedAccount: {
                kind: 'selected' as const,
                fieldPath: 'credentialRef',
                ref: account,
            },
            presentation: {
                connectedAccountLabel: 'Work account',
                machineDisplayName: 'Development Mac',
            },
        };
        const dispatch = (overrides: Partial<DispatchPluginSurfaceActionInput> = {}) => dispatchPluginSurfaceAction({
            callerPluginId: CALLER_PLUGIN_ID,
            callerSourceCustody: TARGET_SOURCE_CUSTODY,
            targetSourceCustody: TARGET_SOURCE_CUSTODY,
            callerContributionLocalId: 'inspector-app',
            callerBinding: mountedCallerBinding(),
            action: { pluginId: CALLER_PLUGIN_ID, localId: 'refresh-index' },
            input: { repository: 'happier-dev/happier' },
            resolveContributedAction: resolveExactClientAction(action),
            clientAction: {},
            targetedOperation,
            selectedActionInput,
            ...overrides,
        });

        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);

            // The selected Connected Account is reconstructed into the input the
            // client handler observes, exactly as on the daemon arm.
            await expect(dispatch()).resolves.toEqual({
                ok: true,
                result: {
                    received: {
                        repository: 'happier-dev/happier',
                        credentialRef: account,
                    },
                },
            });

            // A tampered input cannot ride an admitted selection.
            await expect(dispatch({ input: { repository: 'tampered' } })).resolves.toEqual({
                ok: false,
                code: 'invalid_payload',
                reason: 'plugin_surface_targeted_selection_invalid',
            });

            // The carrier is anchored to the exact mounted target.
            await expect(dispatch({
                selectedActionInput: {
                    ...selectedActionInput,
                    selection: {
                        ...selectedActionInput.selection,
                        target: { pluginId: 'other.plugin', sourceCustody: TARGET_SOURCE_CUSTODY },
                    },
                },
            })).resolves.toEqual({
                ok: false,
                code: 'invalid_payload',
                reason: 'plugin_surface_targeted_selection_invalid',
            });

            await expect(dispatch({
                selectedActionInput: {
                    ...selectedActionInput,
                    selection: {
                        ...selectedActionInput.selection,
                        target: {
                            pluginId: CALLER_PLUGIN_ID,
                            sourceCustody: {
                                kind: 'development',
                                registeredRootId: 'different-inspector-root',
                            },
                        },
                    },
                },
            })).resolves.toEqual({
                ok: false,
                code: 'invalid_payload',
                reason: 'plugin_surface_targeted_selection_invalid',
            });

            // A relay carrier is a daemon-request field with no client channel.
            // The combination is refused explicitly rather than executing with
            // the caller's selection silently dropped.
            const relayOperation = {
                ...targetedOperation,
                action: { pluginId: CALLER_PLUGIN_ID, localId: 'prepare-v1' },
            } as const;
            await expect(dispatch({
                targetedOperation: relayOperation,
                selectedActionInput: {
                    ...selectedActionInput,
                    action: relayOperation.action,
                },
            })).resolves.toEqual({
                ok: false,
                code: 'unsupported_method',
                actionHandlerInvocation: 'notStarted',
                reason: 'plugin_surface_targeted_selection_relay_unsupported',
            });

            expect(handler).toHaveBeenCalledTimes(1);
        } finally {
            await activation.composition.unload();
        }
    });

    it('composes exact mount-owned host semantics into the canonical facade and retires them with it', async () => {
        const readComposer = vi.fn(() => ({ status: 'unavailable' as const, reason: 'scopeClosed' as const }));
        const disposeHostResource = vi.fn(() => null);
        const disposeMountedHostApiHandlers = vi.fn();
        const api = createPluginSurfaceActionHostApi({
            surfaceContext: surfaceContext(),
            mountedHostApiHandlers: { readComposer, disposeHostResource },
            disposeMountedHostApiHandlers,
        });
        const request = {
            version: 1 as const,
            requestId: 'composer-read',
            surface: surfaceContext(),
            method: 'readComposer' as const,
            payload: { ref: { kind: 'session' as const, sessionId: 'session-1' } },
        };

        expect(api.installedMethods).toContain('readComposer');
        expect(api.handleRequest(request)).toEqual({ status: 'unavailable', reason: 'scopeClosed' });
        expect(readComposer).toHaveBeenCalledWith(request, undefined);

        await api.handleRequest({
            ...request,
            requestId: 'composer-dispose',
            method: 'disposeHostResource',
            payload: { subscriptionId: 'composer-watch-1' },
        });
        expect(disposeHostResource).toHaveBeenCalledTimes(1);

        api.dispose?.();
        expect(disposeMountedHostApiHandlers).toHaveBeenCalledTimes(1);
    });

    it('keeps the first-party host action id inside the canonical plugin surface key', () => {
        expect(PLUGIN_INVOCABLE_ACTION_IDS).toContain(HOST_ACTION_ID);
        expect(PLUGIN_INVOCABLE_ACTION_IDS).not.toContain('refresh-index');
    });

    it.each(['reject', 'approve'] as const)('settles each mounted host capture viewing through canonical Action approval (%s)', async (decision) => {
        let stored: ApprovalRequest | undefined;
        const approvalRequests: ApprovalRequest[] = [];
        const settings = normalizeActionsSettingsV1({ v: 1 });
        // Storage, mount currentness and the person's decision are external boundaries.
        const deps = {
            readActionsSettings: () => settings,
            approvalsCreate: async ({ request }) => {
                stored = ApprovalRequestV2Schema.parse(request);
                approvalRequests.push(stored);
                return { artifactId: `capture-approval-${approvalRequests.length}` };
            },
            approvalsGet: async () => stored ?? null,
            approvalsUpdate: async ({ request }) => {
                stored = ApprovalRequestV2Schema.parse(request);
                return { ok: true as const };
            },
            isApprovalExecutionOriginCurrent: async () => true,
        } satisfies Partial<ActionExecutorDeps>;
        const executor = createActionExecutor(createActionExecutorBoundaryFixture(deps));
        const api = createPluginSurfaceActionHostApi({
            surfaceContext: surfaceContext(),
            callerBinding: mountedCallerBinding(),
            callerSourceCustody: { kind: 'development', registeredRootId: 'inspector-root' },
            hostAction: {
                execute: executor.execute,
                context: { serverId: 'home-1', runtimeAccountId: 'account-1', actionRequestId: 'stale-mount-request',
                    defaultSessionMachineId: 'machine-1' },
            },
        });
        try {
            for (const requestId of ['view-1', 'view-2']) {
                const captureInput = { sourceId: 'host-screen', sourceOccurrenceId: `screen-occurrence-${requestId}` };
                const response = await api.handleRequest({
                    ...executeActionRequest({ action: 'capture.view', input: captureInput }),
                    requestId,
                });
                const artifactId = `capture-approval-${approvalRequests.length}`;
                expect(response).toEqual({ kind: 'approval_request_created', artifactId, actionId: 'capture.view' });
                expect(stored).toMatchObject({ status: 'open', actionArgs: captureInput, approval: { flow: 'deferred' } });
                expect(stored?.execution).toBeUndefined();
                expect(await executor.execute('approval.request.decide', { artifactId, decision }, {
                    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home-1', runtimeAccountId: 'account-1',
                })).toMatchObject(decision === 'reject' ? { ok: true, result: { status: 'rejected' } }
                    : { ok: true, result: { status: 'executed', execution: { ok: true, result: { admitted: true, ...captureInput } } } });
            }
            expect(approvalRequests).toHaveLength(2);
            expect(approvalRequests.map(request => ApprovalRequestV2Schema.parse(request).executionOriginV1.requestId))
                .toEqual(['view-1', 'view-2']);
        } finally {
            api.dispose?.();
        }
    });

    it.each([
        { kind: 'bundled_first_party', packagedRuntime: { kind: 'cli_version_root', versionRootId: 'cli-current' } },
        { kind: 'managed', immutableGenerationId: 'installed-current', installSource: 'archive' },
        { kind: 'development', registeredRootId: 'inspector-root' },
    ] satisfies PluginSourceCustodyV1[])(
        'keeps $kind mounted custody through default Home approval and current replay',
        async (custody) => {
            const result = await runMountedHomeApproval(custody);
            expect(result.decision).toMatchObject({
                ok: true, result: { status: 'executed', execution: {
                    ok: true, result: { status: 'removed', membershipId: 'membership-1' },
                } },
            });
            expect(result.effects).toEqual([expect.objectContaining({
                actionId: 'teams.members.remove',
                input: { v: 1, teamId: 'team-1', membershipId: 'membership-1' },
                context: expect.objectContaining({ serverId: 'home-1' }),
            })]);
            expect(result.stored()).toMatchObject({
                status: 'executed',
                executionOriginV1: { caller: {
                    kind: 'plugin', pluginId: CALLER_PLUGIN_ID,
                    contributionLocalId: 'inspector-app', sourceCustody: custody,
                } },
            });
        },
    );

    it('honors explicit Home approval over a plugin waiver and refuses retired source custody at replay', async () => {
        const result = await runMountedHomeApproval(TARGET_SOURCE_CUSTODY, true);
        expect(result.decision).toMatchObject({ ok: false, effectAttempted: false,
            errorCode: 'approval_stale', details: { reason: 'origin_version' },
        });
        expect(result.effects).toEqual([]);
        expect(result.stored()).toMatchObject({
            status: 'approved',
            executionOriginV1: { caller: { sourceCustody: TARGET_SOURCE_CUSTODY } },
        });
        expect(result.stored()?.execution).toBeUndefined();
    });

    it('routes a plugin-surfaced ActionSpec id to the host executor with the host-stamped caller', async () => {
        const execute = vi.fn(async () => ({ ok: true as const, result: { reloaded: true } }));
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>();

        await expect(dispatchPluginSurfaceAction({
            callerPluginId: CALLER_PLUGIN_ID,
            callerContributionLocalId: 'inspector-app',
            callerBinding: mountedCallerBinding(),
            action: HOST_ACTION_ID,
            input: { pluginId: CALLER_PLUGIN_ID },
            hostAction: { execute, context: { serverId: 'server-1' } },
            contributedAction: {
                ...mountedActionBinding(),
                execute: contributed,
            },
        })).resolves.toEqual({ ok: true, result: { reloaded: true } });

        expect(contributed).not.toHaveBeenCalled();
        expect(execute).toHaveBeenCalledWith(HOST_ACTION_ID, { pluginId: CALLER_PLUGIN_ID }, {
            serverId: 'server-1',
            externalActionTarget: { kind: 'machine', machineId: 'machine-1' },
            surface: 'plugin',
            authority: 'account_automation',
            actionCaller: {
                kind: 'plugin',
                pluginId: CALLER_PLUGIN_ID,
                contributionLocalId: 'inspector-app',
                occurrenceId: `${CALLER_PLUGIN_ID}:current`,
                materialization: CALLER_MATERIALIZATION,
            },
        });
    });

    it('carries caller cancellation into the canonical host Action executor', async () => {
        const cancellation = new AbortController();
        const execute = vi.fn(async () => ({ ok: true as const, result: { reloaded: true } }));

        await expect(dispatchPluginSurfaceAction({
            callerPluginId: CALLER_PLUGIN_ID,
            callerContributionLocalId: 'inspector-app',
            callerBinding: mountedCallerBinding(),
            action: HOST_ACTION_ID,
            input: {},
            signal: cancellation.signal,
            hostAction: { execute, context: { serverId: 'server-1' } },
            contributedAction: mountedActionBinding(),
        })).resolves.toEqual({ ok: true, result: { reloaded: true } });

        expect(execute).toHaveBeenCalledWith(HOST_ACTION_ID, {}, {
            serverId: 'server-1',
            externalActionTarget: { kind: 'machine', machineId: 'machine-1' },
            signal: cancellation.signal,
            surface: 'plugin',
            authority: 'account_automation',
            actionCaller: {
                kind: 'plugin',
                pluginId: CALLER_PLUGIN_ID,
                contributionLocalId: 'inspector-app',
                occurrenceId: `${CALLER_PLUGIN_ID}:current`,
                materialization: CALLER_MATERIALIZATION,
            },
        });
    });

    it('rejects a host ActionSpec that lacks an authenticated plugin caller', async () => {
        const execute = vi.fn(async () => ({ ok: true as const, result: { reloaded: true } }));

        await expect(dispatchPluginSurfaceAction({
            action: HOST_ACTION_ID,
            input: {},
            hostAction: { execute },
        } as DispatchPluginSurfaceActionInput)).resolves.toEqual({
            ok: false,
            code: 'invalid_payload',
            reason: 'plugin_surface_host_action_caller_missing',
        });

        expect(execute).not.toHaveBeenCalled();
    });

    it('fails closed before host Action dispatch when the plugin caller lacks a stamped materialization', async () => {
        const execute = vi.fn(async () => ({ ok: true as const, result: { reloaded: true } }));

        await expect(dispatchPluginSurfaceAction({
            callerPluginId: CALLER_PLUGIN_ID,
            callerContributionLocalId: 'inspector-app',
            action: HOST_ACTION_ID,
            input: {},
            hostAction: { execute },
        })).resolves.toEqual({
            ok: false,
            code: 'unavailable',
            reason: 'plugin_mounted_caller_unavailable',
        });

        expect(execute).not.toHaveBeenCalled();
    });

    // A host ActionSpec id that is NOT plugin-surfaced must never reach the
    // ActionSpec executor: a wrong implementation validating with `ActionIdSchema`
    // would admit every ActionSpec row to the plugin surface — a security-relevant
    // widening. It falls through to the contributed branch, where a dotted
    // first-party id is not even a valid contribution local id.
    it('does not admit a non-plugin-surfaced ActionSpec id to the host branch', async () => {
        const nonPluginActionId = 'sessions.external.candidates.list';
        expect(PLUGIN_INVOCABLE_ACTION_IDS).not.toContain(nonPluginActionId);
        const execute = vi.fn(async () => ({ ok: true as const, result: {} }));
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>();

        await expect(dispatchPluginSurfaceAction({
            callerPluginId: CALLER_PLUGIN_ID,
            action: nonPluginActionId,
            input: {},
            hostAction: { execute },
            contributedAction: {
                ...mountedActionBinding(),
                execute: contributed,
            },
        })).resolves.toEqual({
            ok: false,
            code: 'invalid_payload',
            actionHandlerInvocation: 'notStarted',
            reason: 'plugin_surface_action_reference_invalid',
        });

        expect(execute).not.toHaveBeenCalled();
        expect(contributed).not.toHaveBeenCalled();
    });

    it('qualifies a cross-plugin structured reference without adding a caller allowlist', async () => {
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true as const,
            result: { ok: true as const, result: { refreshed: true } },
        }));

        await expect(dispatchPluginSurfaceAction({
            callerPluginId: CALLER_PLUGIN_ID,
            callerContributionLocalId: 'inspector-app',
            callerBinding: mountedCallerBinding(),
            action: { pluginId: 'acme.reviewer', localId: 'refresh-index' },
            input: { reason: 'cross-plugin' },
            contributedAction: {
                ...mountedActionBinding(),
                serverId: 'server-1',
                execute: contributed,
            },
        })).resolves.toEqual({ ok: true, result: { refreshed: true } });

        expect(contributed).toHaveBeenCalledWith('machine-1', {
            serverId: 'server-1',
            expectedContributorOccurrenceId: 'occurrence-acme.reviewer',
            isCurrent: expect.any(Function),
            qualifiedActionId: 'acme.reviewer/refresh-index',
            input: { reason: 'cross-plugin' },
            executionSurface: 'ui',
            invocation: {
                kind: 'mountedPluginSurface',
                mountedBinding: mountedCallerBinding(),
            },
        });
    });

    it('forwards the opaque message reference beside, not inside, the contributed action input', async () => {
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true as const,
            result: { ok: true as const, result: { refreshed: true } },
        }));
        const messageActionReference = {
            v: 1,
            sessionId: 'session-1',
            messageId: 'message-1',
            observedRevision: 'revision-9',
        } as const;

        await expect(dispatchPluginSurfaceAction({
            callerPluginId: CALLER_PLUGIN_ID,
            callerContributionLocalId: 'inspector-app',
            callerBinding: mountedCallerBinding(),
            action: { pluginId: 'acme.reviewer', localId: 'refresh-index' },
            input: { reason: 'message-action' },
            contributedAction: {
                ...mountedActionBinding(),
                messageActionReference,
                execute: contributed,
            },
        })).resolves.toEqual({ ok: true, result: { refreshed: true } });

        expect(contributed).toHaveBeenCalledWith('machine-1', {
            serverId: null,
            isCurrent: expect.any(Function),
            expectedContributorOccurrenceId: 'occurrence-acme.reviewer',
            qualifiedActionId: 'acme.reviewer/refresh-index',
            input: { reason: 'message-action' },
            executionSurface: 'ui',
            invocation: {
                kind: 'mountedPluginSurface',
                mountedBinding: mountedCallerBinding(),
            },
            messageActionReference,
        });
    });

    it('dispatches a host-presented exact reference without inventing a mounted caller', async () => {
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true as const,
            result: { ok: true as const, result: { opened: true } },
        }));
        const messageActionReference = {
            v: 1,
            sessionId: 'session-1',
            messageId: 'message-1',
            observedRevision: 'revision-9',
        } as const;

        await expect(dispatchPluginSurfaceAction({
            action: { pluginId: 'acme.preview', localId: 'open-preview' },
            input: {},
            invocation: {
                kind: 'hostPresentedMessage',
                currentMessageIntent: messageActionReference,
            },
            contributedAction: {
                machineId: 'machine-1',
                serverId: 'server-1',
                messageActionReference,
                execute: contributed,
            },
        })).resolves.toEqual({ ok: true, result: { opened: true } });

        expect(contributed).toHaveBeenCalledWith('machine-1', {
            serverId: 'server-1',
            expectedContributorOccurrenceId: 'occurrence-acme.preview',
            isCurrent: expect.any(Function),
            qualifiedActionId: 'acme.preview/open-preview',
            input: {},
            executionSurface: 'ui',
            messageActionReference,
            invocation: {
                kind: 'hostPresentedMessage',
                currentMessageIntent: messageActionReference,
            },
        });
        const request = contributed.mock.calls[0]?.[1];
        expect(request).not.toHaveProperty('mountedBinding');
    });

    it('does not bind a bare direct-host reference to an invented caller', async () => {
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>();

        await expect(dispatchPluginSurfaceAction({
            action: 'open-preview',
            input: {},
            contributedAction: {
                machineId: 'machine-1',
                execute: contributed,
            },
        })).resolves.toEqual({
            ok: false,
            code: 'invalid_payload',
            actionHandlerInvocation: 'notStarted',
            reason: 'plugin_surface_action_reference_invalid',
        });

        expect(contributed).not.toHaveBeenCalled();
    });

    // An action the plugin never declared is answered by the daemon front door,
    // not by a UI-side registry: the dispatcher forwards it and surfaces the
    // daemon's typed code.
    it('surfaces an undeclared contributed action as the daemon front door reported it', async () => {
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true as const,
            result: { ok: false as const, code: 'plugin_action_unavailable' },
        }));

        await expect(dispatchPluginSurfaceAction({
            callerPluginId: CALLER_PLUGIN_ID,
            callerContributionLocalId: 'inspector-app',
            callerBinding: mountedCallerBinding(),
            action: 'never-declared',
            input: {},
            contributedAction: {
                ...mountedActionBinding(),
                execute: contributed,
            },
        })).resolves.toEqual({
            ok: false,
            code: 'plugin_action_unavailable',
            reason: 'plugin_action_unavailable',
        });
    });

    // The dispatcher's emitted request must satisfy the daemon front-door wire
    // schema exactly — including the now-required `executionSurface` — so the
    // composed UI half and the daemon handler test meet on one contract instead
    // of two independently-shaped fixtures.
    it('emits a request the daemon front-door wire schema accepts', async () => {
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true as const,
            result: { ok: true as const, result: {} },
        }));

        await dispatchPluginSurfaceAction({
            callerPluginId: CALLER_PLUGIN_ID,
            callerContributionLocalId: 'inspector-app',
            callerBinding: mountedCallerBinding({ machineId: 'machine-wire' }),
            action: { pluginId: 'acme.reviewer', localId: 'refresh-index' },
            input: { reason: 'wire' },
            contributedAction: {
                ...mountedActionBinding({ machineId: 'machine-wire' }),
                serverId: 'server-wire',
                sessionId: 'session-wire',
                execute: contributed,
            },
        });

        const invocation = contributed.mock.calls[0];
        expect(invocation).toBeDefined();
        if (!invocation) throw new Error('Expected the contributed action transport to be invoked.');
        const [machineId, request] = invocation;
        expect(await readContributedActionWire(machineId, request)).toEqual({
            machineId: 'machine-wire',
            expectedContributorOccurrenceId: 'occurrence-acme.reviewer',
            qualifiedActionId: 'acme.reviewer/refresh-index',
            input: { reason: 'wire' },
            sessionId: 'session-wire',
            executionSurface: 'ui',
            invocation: {
                kind: 'mountedPluginSurface',
                mountedBinding: mountedCallerBinding({ machineId: 'machine-wire' }),
            },
        });
    });

    it('preserves the explicit read-only constraint in the strict daemon payload', async () => {
        const wire = await readContributedActionWire('machine-wire', {
            serverId: 'server-wire', expectedContributorOccurrenceId: 'occurrence-acme.reviewer',
            qualifiedActionId: 'acme.reviewer/refresh-index', input: { reason: 'read' }, executionSurface: 'ui',
            requiredReadOnly: true,
            invocation: { kind: 'mountedPluginSurface', mountedBinding: mountedCallerBinding({ machineId: 'machine-wire' }) },
        });
        expect(wire.requiredReadOnly).toBe(true);
    });

    it('retains an exact catalog Action occurrence for an unmounted host invocation', async () => {
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true as const,
            result: { ok: true as const, result: { configured: true } },
        }));

        await expect(dispatchPluginSurfaceAction({
            action: { pluginId: 'acme.events', localId: 'configure-source' },
            input: { repository: 'happier-dev/happier' },
            contributedAction: {
                machineId: 'machine-1',
                execute: contributed,
            },
        })).resolves.toEqual({
            ok: true,
            result: { configured: true },
        });

        expect(contributed).toHaveBeenCalledWith('machine-1', expect.objectContaining({
            qualifiedActionId: 'acme.events/configure-source',
            expectedContributorOccurrenceId: 'occurrence-acme.events',
        }));
    });

    it('sends a mounted binding through the default daemon transport and sends unmounted dispatch through Account Action admission', async () => {
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { ActionInvokeInputSchema } = await import('@happier-dev/protocol/actions/actionInvokeInput');
        const home = await network.addHome('https://signed-dispatch.example.test', 'test-account', { serverIdentityId: 'srv_signed_dispatch' });
        const executed = vi.fn();
        const boundary = await createExternalActionAccountHttpBoundary({
            serverUrl: home.serverUrl, serverIdentityId: 'srv_signed_dispatch', accountId: home.accountId,
            machineId: 'machine-default', actionId: 'action.invoke', tokenEpoch: 0, requesterInvocation: 'optional',
            execute: (value, context) => {
                expect(context.target).toEqual({ kind: 'machine', machineId: 'machine-default' });
                expect(context.invocation?.caller).toEqual({ kind: 'host' });
                expect(context.envelope).not.toHaveProperty('pluginInvocation');
                executed(ActionInvokeInputSchema.parse(value));
                return { route: 'unmounted' };
            },
        });
        network.setHttpResponder(async (url, init) => {
            const request = new URL(String(url));
            return await boundary.handle(request, init) ?? createEmptyAccountBootstrapHttpResponse(request.pathname, init);
        });
        daemonRpc.mockReset();
        daemonRpc
            .mockResolvedValueOnce({ ok: true, result: { route: 'same' } })
            .mockResolvedValueOnce({ ok: true, result: { route: 'cross' } });

        const caller = {
            pluginId: 'acme.preview',
            contributionLocalId: 'message-preview',
        };
        const mountedBinding = {
            pluginId: caller.pluginId,
            contributionLocalId: caller.contributionLocalId,
            occurrenceId: 'acme.preview:current',
            materializationRef: {
                machineId: 'machine-default',
                materializationId: 'materialization-preview-current',
                pluginId: caller.pluginId,
            },
        } as const;
        const contributedAction = {
            machineId: 'machine-default',
            serverId: home.id,
        };

        await expect(dispatchPluginSurfaceAction({
            callerPluginId: caller.pluginId,
            callerContributionLocalId: caller.contributionLocalId,
            callerBinding: mountedBinding,
            action: 'open-preview',
            input: { route: 'same' },
            contributedAction,
        })).resolves.toEqual({ ok: true, result: { route: 'same' } });

        await expect(dispatchPluginSurfaceAction({
            callerPluginId: caller.pluginId,
            callerContributionLocalId: caller.contributionLocalId,
            callerBinding: mountedBinding,
            action: { pluginId: 'acme.reviewer', localId: 'publish' },
            input: { route: 'cross' },
            contributedAction,
        })).resolves.toEqual({ ok: true, result: { route: 'cross' } });

        await expect(dispatchPluginSurfaceAction({
            callerPluginId: caller.pluginId,
            action: 'open-preview',
            input: { route: 'unmounted' },
            contributedAction: {
                machineId: contributedAction.machineId,
                serverId: contributedAction.serverId,
            },
        })).resolves.toEqual({ ok: true, result: { route: 'unmounted' } });

        expect(daemonRpc).toHaveBeenNthCalledWith(1, expect.objectContaining({
            machineId: 'machine-default',
            serverId: home.id,
            method: RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE,
            payload: {
                machineId: 'machine-default',
                expectedContributorOccurrenceId: 'occurrence-acme.preview',
                qualifiedActionId: 'acme.preview/open-preview',
                input: { route: 'same' },
                executionSurface: 'ui',
                invocation: {
                    kind: 'mountedPluginSurface',
                    mountedBinding,
                },
            },
        }));
        expect(daemonRpc).toHaveBeenNthCalledWith(2, expect.objectContaining({
            machineId: 'machine-default',
            serverId: home.id,
            method: RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE,
            payload: {
                machineId: 'machine-default',
                expectedContributorOccurrenceId: 'occurrence-acme.reviewer',
                qualifiedActionId: 'acme.reviewer/publish',
                input: { route: 'cross' },
                executionSurface: 'ui',
                invocation: {
                    kind: 'mountedPluginSurface',
                    mountedBinding,
                },
            },
        }));
        expect(daemonRpc).toHaveBeenCalledTimes(2);
        expect(executed).toHaveBeenCalledExactlyOnceWith({
            action: { pluginId: 'acme.preview', localId: 'open-preview' },
            expectedContributorOccurrenceId: 'occurrence-acme.preview',
            input: { route: 'unmounted' },
        });
    });

    it('rejects a malformed contribution reference as a typed invalid payload', async () => {
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>();

        await expect(dispatchPluginSurfaceAction({
            callerPluginId: CALLER_PLUGIN_ID,
            action: { pluginId: 'Not A Plugin Id', localId: 'refresh-index' },
            input: {},
            contributedAction: {
                machineId: 'machine-1',
                execute: contributed,
            },
        })).resolves.toEqual({
            ok: false,
            code: 'invalid_payload',
            actionHandlerInvocation: 'notStarted',
            reason: 'plugin_surface_action_reference_invalid',
        });
        expect(contributed).not.toHaveBeenCalled();
    });

    it('fails closed when the mount installed no contributed-action binding', async () => {
        await expect(dispatchPluginSurfaceAction({
            callerPluginId: CALLER_PLUGIN_ID,
            action: 'refresh-index',
            input: {},
        })).resolves.toEqual({
            ok: false,
            code: 'unavailable',
            actionHandlerInvocation: 'notStarted',
            reason: 'plugin_surface_contributed_action_unavailable',
            diagnostics: ['plugin_surface_contributed_action_unavailable', 'plugin_surface_contributed_action_unavailable:binding_missing'],
        });
    });

    it('refuses to dispatch after cancellation, before any effect reaches the transport', async () => {
        const controller = new AbortController();
        controller.abort();
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>();

        await expect(dispatchPluginSurfaceAction({
            callerPluginId: CALLER_PLUGIN_ID,
            action: 'refresh-index',
            input: {},
            signal: controller.signal,
            contributedAction: {
                machineId: 'machine-1',
                execute: contributed,
            },
        })).resolves.toEqual({
            ok: false,
            code: 'unavailable',
            actionHandlerInvocation: 'notStarted',
            reason: 'plugin_ui_invocation_aborted',
        });
        expect(contributed).not.toHaveBeenCalled();
    });

    it('reports a retired generation as a stale surface before dispatching', async () => {
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>();

        await expect(dispatchPluginSurfaceAction({
            callerPluginId: CALLER_PLUGIN_ID,
            action: 'refresh-index',
            input: {},
            isCurrent: () => false,
            contributedAction: {
                machineId: 'machine-1',
                execute: contributed,
            },
        })).resolves.toEqual({
            ok: false,
            code: 'stale_surface',
            actionHandlerInvocation: 'notStarted',
            reason: 'plugin_ui_generation_retired',
        });
        expect(contributed).not.toHaveBeenCalled();
    });

    // Settlement is authoritative: a success observed by the daemon must never be
    // hidden by a local retirement observed afterwards, or the caller is invited
    // to blind-retry a mutation that already happened.
    it('keeps a settled success authoritative even when the surface retires during the call', async () => {
        let current = true;
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => {
            current = false;
            return { supported: true as const, result: { ok: true as const, result: { applied: 1 } } };
        });

        await expect(dispatchPluginSurfaceAction({
            callerPluginId: CALLER_PLUGIN_ID,
            action: 'refresh-index',
            input: {},
            isCurrent: () => current,
            contributedAction: {
                machineId: 'machine-1',
                execute: contributed,
            },
        })).resolves.toEqual({ ok: true, result: { applied: 1 } });
    });

    it('keeps a known daemon failure when the surface retires after settlement', async () => {
        let current = true;
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => {
            current = false;
            return { supported: true as const, result: { ok: false as const, code: 'plugin_action_unavailable' } };
        });

        await expect(dispatchPluginSurfaceAction({
            callerPluginId: CALLER_PLUGIN_ID,
            action: 'refresh-index',
            input: {},
            isCurrent: () => current,
            contributedAction: {
                machineId: 'machine-1',
                execute: contributed,
            },
        })).resolves.toEqual({
            ok: false,
            code: 'plugin_action_unavailable',
            reason: 'plugin_action_unavailable',
        });
    });

    it('keeps a pre-handler daemon retirement pending on a refreshed projection', async () => {
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true as const,
            result: { ok: false as const, code: 'plugin_action_generation_retired' },
        }));

        await expect(dispatchPluginSurfaceAction({
            callerPluginId: CALLER_PLUGIN_ID,
            action: 'refresh-index',
            input: {},
            contributedAction: {
                machineId: 'machine-1',
                execute: contributed,
            },
        })).resolves.toEqual({
            ok: false,
            code: 'stale_surface',
            reason: 'plugin_action_generation_retired',
            message: resolveReasonCopy({ kind: 'pluginRuntime', reasonCode: 'plugin_action_generation_retired' }).body,
        });
    });

    it('keeps the daemon retirement cause and refreshes the Machine projection', async () => {
        const scope = { machineId: 'typed-retirement-machine', serverId: 'typed-retirement-home' };
        const before = getMachineContributionRegistryProjectionRevision(scope);
        const failureCause = {
            phase: 'plugin.action_generation.machine', errorClass: 'Error', httpStatus: null,
            errorCode: 'plugin_action_generation_retired', nativeErrorReason: 'registration_withdrawn',
        } as const;
        const execute: PluginSurfaceContributedActionTransport = async () => ({
            supported: true, result: {
                ok: false, code: 'plugin_action_generation_retired', failureCause, actionHandlerInvocation: 'notStarted',
            },
        });

        await expect(dispatchPluginSurfaceAction({
            callerPluginId: CALLER_PLUGIN_ID,
            action: 'refresh-index',
            input: {},
            contributedAction: { ...scope, execute },
        })).resolves.toMatchObject({ ok: false, failureCause, actionHandlerInvocation: 'notStarted' });
        expect(getMachineContributionRegistryProjectionRevision(scope)).toBeGreaterThan(before);
    });

    it('preserves a spoken pre-invocation refusal envelope without invoking the contributed Action', async () => {
        const { executePreparedPluginSurfaceAction } = await import('./pluginSurfaceActionPreparation');
        const run = vi.fn(async () => ({ ok: true as const, result: null }));
        const previousSettings = getStorage().getState().settings;
        getStorage().setState({ settings: { ...previousSettings,
            actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: {
                'action.invoke': { enabled: false },
            } }),
        } });
        onTestFinished(() => getStorage().setState({ settings: previousSettings }));
        const identity = { pluginId: CALLER_PLUGIN_ID, localId: 'refresh-index' };
        const outcome = await executePreparedPluginSurfaceAction({
            identity, action: resolveDaemonTargetAction(identity), normalizedInput: {}, run,
            input: {
                callerPluginId: CALLER_PLUGIN_ID,
                action: 'refresh-index', input: {}, invocationSurface: 'voice',
                spokenActionRequest: { actionRequestId: 'spoken-refusal-request', turnOrigin: 'person' },
                contributedAction: { machineId: 'machine-1' },
            },
        });
        expect(outcome).toMatchObject({ ok: false, requestId: 'spoken-refusal-request' });
        expect(run).not.toHaveBeenCalled();
    });

    it('never reads a listed secret aloud before a spoken yes', async () => {
        const { executePreparedPluginSurfaceAction } = await import('./pluginSurfaceActionPreparation');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { tryWriteServerEnabledBitInPlace } = await import('@happier-dev/protocol/features/serverEnabledBit');
        const { settingsDefaults } = await import('@/sync/domains/settings/settings');
        const voiceSession = await import('@/voice/session/voiceSessionStore');
        const features = createRootLayoutFeaturesResponse();
        tryWriteServerEnabledBitInPlace(features, 'voice', true);
        network.setHttpResponder(async (url, init) => new URL(String(url)).pathname === '/v1/features'
            ? Response.json(features) : createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init));
        const previousSettings = getStorage().getState().settings;
        getStorage().getState().applySettingsLocal({ voice: { ...settingsDefaults.voice, canApproveRequests: true } });
        voiceSession.setVoiceSessionSnapshot({ adapterId: 'listed-secret', sessionId: 'listed-secret-voice', status: 'connected', mode: 'listening', canStop: true });
        onTestFinished(() => { voiceSession.resetVoiceSessionStoreForTests(); getStorage().setState({ settings: previousSettings }); });
        const spoken: string[] = [];
        const identity = { pluginId: CALLER_PLUGIN_ID, localId: 'refresh-index' };
        await executePreparedPluginSurfaceAction({
            identity, normalizedInput: { label: 'Billing', token: 'abc123' },
            action: { ...resolveDaemonTargetAction(identity), surfaces: ['ui', 'voice'], dangerLevel: 'writesLocal', secretInputPaths: ['token'],
                confirmation: { title: 'Save this connection?', inputFields: [{ path: 'label', title: 'Name' }, { path: 'token', title: 'Token' }] } },
            run: async () => ({ ok: true, result: null }),
            input: {
                callerPluginId: CALLER_PLUGIN_ID, action: 'refresh-index', input: {}, invocationSurface: 'voice',
                spokenActionRequest: { actionRequestId: 'spoken-listed-secret', turnOrigin: 'person',
                    playHostText: async ({ text }) => { spoken.push(text); return { status: 'completed' }; } },
                contributedAction: { machineId: 'machine-1', serverId: rpcHomes.get('server-client-action')!.id },
            },
        });
        expect(spoken).toEqual(['Save this connection?\n\nName: Billing']);
    });

    it('sends an Action whose listed secret belongs to an operand this call leaves out', async () => {
        const execute = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({ supported: true as const, result: { ok: true as const, result: { saved: true } } }));
        await expect(dispatchPluginSurfaceAction({
            callerPluginId: CALLER_PLUGIN_ID, action: 'refresh-index', input: { selectedTransport: 'checkpointedPull' }, invocationSurface: 'voice',
            resolveContributedAction: identity => ({ ...resolveDaemonTargetAction(identity), secretInputPaths: ['endpointContinuation.registrationSecret'] }),
            contributedAction: { machineId: 'machine-1', execute },
        })).resolves.toMatchObject({ ok: true, result: { saved: true } });
        expect(execute).toHaveBeenCalledOnce();
    });

    it('refreshes a stale occurrence refused by the Action schema read before dispatch', async () => {
        const scope = { serverId: 'schema-home', machineId: 'schema-machine' };
        const before = getMachineContributionRegistryProjectionRevision(scope);
        daemonRpc.mockResolvedValueOnce({ ok: false, code: 'plugin_occurrence_stale' });
        const result = await dispatchPluginSurfaceAction({
            callerPluginId: CALLER_PLUGIN_ID,
            action: 'refresh-index',
            input: {},
            contributedAction: scope,
            resolveContributedAction: identity => ({ ...resolveDaemonTargetAction(identity), confirmationWhen: { presentUserUi: false } }),
        });
        expect(result).toMatchObject({ ok: false, code: 'stale_surface', reason: 'plugin_occurrence_stale' });
        expect(getMachineContributionRegistryProjectionRevision(scope)).toBeGreaterThan(before);
    });

    it('makes an unknown daemon read-observation settlement manually retryable', async () => {
        daemonRpc.mockImplementation(async (request: { method: string }) => {
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN) {
                return { ok: false, code: 'plugin_action_outcome_unknown', reason: 'unavailable' };
            }
            throw new Error(`Unexpected daemon method: ${request.method}`);
        });
        const accept = vi.fn();
        const outcome = await dispatchPluginSurfaceAction({
            callerPluginId: CALLER_PLUGIN_ID, action: 'refresh-index', input: {},
            contributedAction: { machineId: 'machine-1' },
            resolveContributedAction: identity => ({ ...resolveDaemonTargetAction(identity), sessionTarget: undefined, readOnly: true }),
            invocation: { kind: 'clientPluginAction', clientActionBinding: {
                pluginId: CALLER_PLUGIN_ID, contributionLocalId: 'outer-read', occurrenceId: 'outer-occurrence',
            } },
            requiredReadOnly: true, readObservation: { invalidate() {}, accept },
        });
        expect(outcome).toMatchObject({ ok: false, code: 'plugin_ui_action_read_failed', retryable: true });
        expect(accept).not.toHaveBeenCalled();
    });

    it.each([
        { readOnly: undefined, input: {}, retryable: false },
        { readOnly: true, input: {}, retryable: true },
        { readOnly: { op: 'eq', path: 'kind', value: 'get' }, input: { kind: 'get' }, retryable: true },
        { readOnly: { op: 'eq', path: 'kind', value: 'get' }, input: { kind: 'set' }, retryable: false },
    ] satisfies readonly { readOnly: PluginProjectedActionV2['readOnly']; input: PluginUiJsonValueV1; retryable: boolean }[])(
        'projects unknown daemon settlement using declared read effect ($retryable, $input)', async ({ readOnly, input, retryable }) => {
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true as const,
            result: { ok: false as const, code: 'plugin_action_outcome_unknown' },
        }));

        await expect(dispatchPluginSurfaceAction({
            callerPluginId: CALLER_PLUGIN_ID,
            action: 'refresh-index',
            input,
            invocationSurface: 'voice',
            resolveContributedAction: identity => ({ ...resolveDaemonTargetAction(identity), readOnly }),
            contributedAction: {
                machineId: 'machine-1',
                execute: contributed,
            },
        })).resolves.toEqual(retryable ? {
            ok: false,
            code: 'plugin_ui_action_read_failed',
            reason: 'plugin_ui_action_read_failed',
            message: expect.any(String),
            retryable: true,
        } : {
            ok: false,
            code: 'timeout',
            reason: 'plugin_ui_action_outcome_unknown',
            layer: 'transport',
            phase: 'settlement',
            retryable: false,
        });
        expect(contributed).toHaveBeenCalledOnce();
    });
});

// One present-user confirmation owner for both placements (PPS §9 ruling d):
// the UI asks the person, then carries the settled intent on the daemon RPC.
// No daemon or server round trip may stand in for that local decision.
describe('present-user confirmation for daemon-target Actions', () => {
    it('keeps release publication behind one real host decision for people and default automated callers', async () => {
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/scm-github/src/manifest');
        const { ForgeReleaseDraftPublishInputV1Schema } = await import('@happier-dev/triage-protocol/releases/v1');
        const { createForgeReleaseV1Fixture } = await import('@happier-dev/triage-protocol/releases/testing/v1');
        const declaration = PLUGIN_MANIFEST.contributes.actions?.find(action => action.id === 'github/releases/draft-publish');
        if (!declaration?.inputSchema) throw new Error('Release publication declaration missing');
        const identity = { pluginId: PLUGIN_MANIFEST.id, localId: declaration.id };
        clientActionSchemasByQualifiedId.set(`${identity.pluginId}/${identity.localId}`, { inputSchema: declaration.inputSchema });
        const reviewed = createForgeReleaseV1Fixture({ assets: {
            rows: [], omittedRowCount: 0, projectionTruncated: false, continuation: null, incomplete: null,
        } });
        const operand = PluginUiJsonValueV1Schema.parse(ForgeReleaseDraftPublishInputV1Schema.parse({
            repository: reviewed.repository, repositoryId: reviewed.repositoryId, releaseId: reviewed.releaseId,
            reviewed, makeLatest: 'legacy',
        }));
        // Substitute only the daemon transport. Policy, schema admission and the
        // app-shell transient Interaction/dialog lifecycle remain the real owners.
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true, result: { ok: true, result: { kind: 'confirmed', release: PluginJsonValueV2Schema.parse({ ...reviewed, draft: false }) } },
        }));
        let dialogs = 0;
        try {
            for (const [surface, authority, accept] of [
                ['ui', 'present_user', false], ['ui', 'present_user', true], ['agent', 'account_automation', false],
            ] as const) {
                const before = contributed.mock.calls.length;
                nestedActionConfirmation.onShow = (confirm, cancel) => {
                    dialogs += 1;
                    expect(contributed).toHaveBeenCalledTimes(before);
                    if (accept) confirm();
                    else cancel();
                };
                const result = await dispatchPluginSurfaceAction({
                    action: identity, input: operand, invocationSurface: surface,
                    hostAction: { execute: vi.fn(), context: { authority } },
                    resolveContributedAction: id => PluginProjectedActionV2Schema.parse({
                        ...resolveConfirmedDaemonTargetAction(id), dangerLevel: declaration.dangerLevel,
                        irreversible: declaration.irreversible, surfaces: declaration.surfaces,
                        confirmation: declaration.confirmation,
                    }),
                    contributedAction: { machineId: 'machine-1', execute: contributed },
                });
                expect(result).toMatchObject(accept ? { ok: true, result: { kind: 'confirmed' } }
                    : { ok: false, reason: 'plugin_action_current_intent_rejected' });
                expect(contributed).toHaveBeenCalledTimes(before + (accept ? 1 : 0));
            }
            expect(dialogs).toBe(3);
            expect(contributed).toHaveBeenCalledOnce();
            expect(contributed.mock.calls[0]?.[1]).toMatchObject({ input: operand, presentUserIntent: 'confirmed' });
        } finally { nestedActionConfirmation.onShow = null; }
    });

    it('uses the selected Home credential for authored UI confirmation rather than the focused Home', async () => {
        const previousAuth = getCurrentAuth();
        const terminalToken = `header.${Buffer.from(JSON.stringify({ sub: 'terminal-account', tokenEpoch: 0,
            provenance: AuthTokenProvenanceSchema.parse({ v: 1, kind: 'terminal', authority: 'account_automation' }),
        })).toString('base64url')}.signature`;
        const targetHome = await network.addHome('https://plugin-target.example.test', 'terminal-account', { credentials: { token: terminalToken } });
        const focusedHome = await network.addHome('https://plugin-focused.example.test', 'focused-account', {
            credentials: { token: createAccountTokenForTests('focused-account', { currentAccount: true }) },
        });
        await setActiveServer({ serverId: focusedHome.id });
        const focusedCredentials = await TokenStorage.getCredentialsForServerUrl(focusedHome.serverUrl, { serverId: focusedHome.id });
        if (!focusedCredentials) throw new Error('Focused Home credential missing');
        setCurrentAuth({ isAuthenticated: true, credentials: focusedCredentials,
            credentialAuthorityKind: readCredentialAuthorityKind(focusedCredentials.token),
            login: async () => { throw new Error('Unused auth boundary'); },
            loginWithCredentials: async () => { throw new Error('Unused auth boundary'); },
            logout: async () => { throw new Error('Unused auth boundary'); }, refreshFromActiveServer: async () => {},
        });
        const requestCurrentIntent = vi.fn(async ({ fingerprint }: Readonly<{ fingerprint: string }>) => ({ status: 'approved' as const, fingerprint }));
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true, result: { ok: true, result: { completed: true } },
        }));
        clientActionSchemasByQualifiedId.set('qa.collection-detail/set-complete', { inputSchema: { type: 'object' } });
        try {
            expect(await dispatchPluginSurfaceAction({
                action: { pluginId: 'qa.collection-detail', localId: 'set-complete' }, input: { completed: true },
                resolveContributedAction: identity => PluginProjectedActionV2Schema.parse({
                    ...resolveConfirmedDaemonTargetAction(identity), dangerLevel: 'writesLocal',
                    confirmationWhen: { presentUserUi: false },
                }), requestCurrentIntent,
                contributedAction: { machineId: 'machine-1', serverId: targetHome.id, execute: contributed },
            })).toMatchObject({ ok: true });
            expect(requestCurrentIntent).toHaveBeenCalledOnce();
            expect(contributed.mock.calls[0]?.[1].presentUserIntent).toBe('confirmed');
            expect(network.requests.filter(request => request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ)).toEqual([
                expect.objectContaining({ serverUrl: targetHome.serverUrl, token: terminalToken, targetId: 'machine-1' }),
            ]);
        } finally { setCurrentAuth(previousAuth); }
    });

    it.each([
        { ask: false, authority: 'present_user', confirms: false },
        { ask: true, authority: 'present_user', confirms: true },
        { ask: false, authority: 'account_automation', confirms: true },
    ] as const)('honors authored UI confirmation with $authority and explicit Ask=$ask', async ({ ask, authority, confirms }) => {
        const storage = getStorage();
        const previous = storage.getState();
        const qualifiedId = 'qa.collection-detail/actions/set-complete';
        storage.setState(state => ({ ...state, settings: { ...state.settings,
            actionsSettingsV1: normalizeActionsSettingsV1({ v: 1,
                actions: ask ? { [qualifiedId]: { approvalRequiredSurfaces: ['ui'] } } : {},
            }),
        } }));
        const requestCurrentIntent = vi.fn(async ({ fingerprint }: Readonly<{ fingerprint: string }>) => ({
            status: 'approved' as const, fingerprint,
        }));
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true, result: { ok: true, result: { completed: true } },
        }));
        try {
            const { createCollectionDetailPlugin } = await import('../../../../../../packages/plugin-sdk/fixtures/qa-plugin-authoring/qa-collection-detail/index');
            const declaration = createCollectionDetailPlugin().manifest.contributes?.actions?.find(action => action.id === 'set-complete');
            if (!declaration) throw new Error('Collection completion declaration missing');
            if (declaration.inputSchema) clientActionSchemasByQualifiedId.set('qa.collection-detail/set-complete', { inputSchema: declaration.inputSchema });
            expect(await dispatchPluginSurfaceAction({
                action: { pluginId: 'qa.collection-detail', localId: 'set-complete' },
                input: { rowId: 'release-guide', completed: true },
                hostAction: { execute: vi.fn(), context: { authority } },
                resolveContributedAction: identity => PluginProjectedActionV2Schema.parse({
                    ...resolveConfirmedDaemonTargetAction(identity),
                    dangerLevel: declaration.dangerLevel,
                    confirmation: declaration.confirmation,
                    confirmationWhen: declaration.confirmationWhen,
                }),
                requestCurrentIntent, contributedAction: { machineId: 'machine-1', execute: contributed },
            })).toEqual({ ok: true, result: { completed: true } });
            expect(requestCurrentIntent).toHaveBeenCalledTimes(confirms ? 1 : 0);
            expect(contributed.mock.calls[0]?.[1]).toMatchObject({ executionSurface: 'ui' });
            expect(contributed.mock.calls[0]?.[1].presentUserIntent).toBe(confirms ? 'confirmed' : undefined);
        } finally { storage.setState(previous); }
    });

    it.each(['untyped', 'typed'] as const)('retains the cause and request of a failing current-intent presenter before Machine dispatch (%s)', async kind => {
        clientActionSchemasByQualifiedId.set(`${CALLER_PLUGIN_ID}/set-complete`, { inputSchema: { type: 'object' } });
        let effects = 0;
        const result = await dispatchPluginSurfaceAction({
            actionRequestId: '813be538-5ae3-43a5-bf45-5f24df072540',
            action: { pluginId: CALLER_PLUGIN_ID, localId: 'set-complete' }, input: {},
            hostAction: { execute: async () => ({ ok: true, result: null }), context: { authority: 'present_user' } },
            resolveContributedAction: resolveConfirmedDaemonTargetAction,
            requestCurrentIntent: async () => {
                if (kind === 'typed') throw new PluginError({ code: 'action_interactive_review_required',
                    failureCause: { phase: 'action.current_intent', errorClass: 'TypeError', errorCode: null, httpStatus: null } });
                throw new TypeError('private presenter content');
            },
            contributedAction: { machineId: 'machine-1', execute: async () => {
                effects++; return { supported: true, result: { ok: true, result: null } };
            } },
        });
        expect(result).toMatchObject({ ok: false, reason: kind === 'typed' ? 'action_interactive_review_required' : 'plugin_action_execution_failed',
            requestId: '813be538-5ae3-43a5-bf45-5f24df072540', effectAttempted: false,
            failureCause: { phase: 'action.current_intent', errorClass: 'TypeError', errorCode: null, httpStatus: null } });
        expect(JSON.stringify(result)).not.toContain('private presenter content');
        expect(effects).toBe(0);
    });

    it.each([
        { caller: 'mounted raw plugin', mounted: true, authority: undefined },
        { caller: 'mounted plugin borrowing host context', mounted: true, authority: 'present_user' as const },
        { caller: 'host-mediated control', mounted: false, authority: 'present_user' as const },
    ])('keeps $caller at its own invocation authority', async ({ mounted, authority }) => {
        clientActionSchemasByQualifiedId.set(`${CALLER_PLUGIN_ID}/set-complete`, { inputSchema: { type: 'object' } });
        const requestCurrentIntent = vi.fn(async () => ({
            status: 'unavailable' as const, code: 'plugin_action_current_intent_unavailable',
        }));
        // Only Machine RPC is substituted; caller resolution and approval policy stay real.
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true, result: { ok: true, result: { completed: true } },
        }));
        const result = await dispatchPluginSurfaceAction({
            ...(mounted ? { callerPluginId: CALLER_PLUGIN_ID, callerContributionLocalId: 'inspector-app',
                callerBinding: mountedCallerBinding() } : {}),
            action: { pluginId: CALLER_PLUGIN_ID, localId: 'set-complete' }, input: {},
            hostAction: { execute: vi.fn(), context: { ...(authority ? { authority } : {}) } },
            resolveContributedAction: identity => PluginProjectedActionV2Schema.parse({
                ...resolveConfirmedDaemonTargetAction(identity), dangerLevel: 'writesLocal',
                confirmationWhen: { presentUserUi: false },
            }),
            requestCurrentIntent, contributedAction: { machineId: 'machine-1', serverId: rpcHomes.get('server-client-action')!.id, execute: contributed },
        });
        expect(result).toMatchObject(mounted
            ? { ok: false, reason: 'plugin_action_current_intent_unavailable' }
            : { ok: true, result: { completed: true } });
        expect(requestCurrentIntent).toHaveBeenCalledTimes(mounted ? 1 : 0);
        if (mounted) expect(contributed).not.toHaveBeenCalled();
        else expect(contributed.mock.calls[0]?.[1].presentUserIntent).toBeUndefined();
    });

    it.each([false, true])('uses a declared read default while respecting explicit Ask-first=%s', async required => {
        const storage = getStorage();
        const previous = storage.getState();
        const qualifiedId = 'acme.bindings/actions/manage';
        storage.setState(state => ({ ...state, settings: { ...state.settings,
            actionsSettingsV1: normalizeActionsSettingsV1({ v: 1,
                actions: required ? { [qualifiedId]: { approvalRequiredSurfaces: ['ui'] } } : {},
            }),
        } }));
        clientActionSchemasByQualifiedId.set('acme.bindings/manage', { inputSchema: {
            type: 'object', properties: { kind: { type: 'string', enum: ['list', 'attach'] } },
            required: ['kind'], additionalProperties: false,
        } });
        const requestCurrentIntent = vi.fn(async ({ fingerprint }: Readonly<{ fingerprint: string }>) => ({
            status: 'approved' as const, fingerprint,
        }));
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true, result: { ok: true, result: { bindings: [] } },
        }));
        try {
            const dispatch = (input: PluginUiJsonValueV1) => dispatchPluginSurfaceAction({
                action: { pluginId: 'acme.bindings', localId: 'manage' }, input,
                resolveContributedAction: identity => PluginProjectedActionV2Schema.parse({
                    ...resolveConfirmedDaemonTargetAction(identity),
                    confirmationWhen: { op: 'not', predicate: { op: 'eq', path: 'kind', value: 'list' } },
                }),
                requestCurrentIntent, contributedAction: { machineId: 'machine-1', execute: contributed },
            });
            expect(await dispatch({ kind: 'list' })).toEqual({ ok: true, result: { bindings: [] } });
            expect(requestCurrentIntent).toHaveBeenCalledTimes(required ? 1 : 0);
            expect(contributed.mock.calls[0]?.[1].presentUserIntent).toBe(required ? 'confirmed' : undefined);
            expect(await dispatch({ kind: 'list', extra: 'invalid' })).toMatchObject({ ok: false, reason: 'plugin_action_input_schema_invalid' });
            expect(contributed).toHaveBeenCalledTimes(1);
            expect(await dispatch({ kind: 'attach' })).toEqual({ ok: true, result: { bindings: [] } });
            expect(contributed.mock.calls[1]?.[1].presentUserIntent).toBe('confirmed');
        } finally { storage.setState(previous); }
    });

    it('admits a narrowing caller-owned write (admissionOnly) by the declared input default, prompting only a consequential one', async () => {
        // OG-H5: Channels paused/narrowing saves admit through the surface's ordinary per-Action default on the prepared input.
        clientActionSchemasByQualifiedId.set('acme.bindings/manage', { inputSchema: {
            type: 'object', properties: { kind: { type: 'string', enum: ['list', 'attach'] } },
            required: ['kind'], additionalProperties: false,
        } });
        const requestCurrentIntent = vi.fn(async ({ fingerprint }: Readonly<{ fingerprint: string }>) => ({
            status: 'approved' as const, fingerprint,
        }));
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true, result: { ok: true, result: { bindings: [] } },
        }));
        const admit = (input: PluginUiJsonValueV1) => dispatchPluginSurfaceAction({
            admissionOnly: true,
            action: { pluginId: 'acme.bindings', localId: 'manage' }, input,
            resolveContributedAction: identity => PluginProjectedActionV2Schema.parse({
                ...resolveConfirmedDaemonTargetAction(identity),
                confirmationWhen: { op: 'not', predicate: { op: 'eq', path: 'kind', value: 'list' } },
            }),
            requestCurrentIntent, contributedAction: { machineId: 'machine-1', execute: contributed },
        });
        expect(await admit({ kind: 'list' })).toMatchObject({ ok: true, result: { admitted: true } });
        expect(requestCurrentIntent).not.toHaveBeenCalled();
        // Owner-positive: a consequential write still follows its declared default.
        expect(await admit({ kind: 'attach' })).toMatchObject({ ok: true, result: { admitted: true } });
        expect(requestCurrentIntent).toHaveBeenCalledOnce();
        expect(contributed).not.toHaveBeenCalled();
    });

    // OG-H5: an own active mounted surface's admission reads the declared `presentUserUi` policy, so offline
    // Channels writes ask only when more people may speak to the Agent. The declarations are the real Channels ones; nothing here re-derives widening.
    it.each([
        ['connectionUpdate', { connectionId: 'connection-1', expectedRevision: 2, enabled: false }, false],
        ['connectionUpdate', { connectionId: 'connection-1', expectedRevision: 2, enabled: true }, false],
        ['bindingSetEnabled', { bindingId: 'binding-1', expectedRevision: 2, enabled: false }, false],
        ['bindingSetEnabled', { bindingId: 'binding-1', expectedRevision: 2, enabled: true }, false],
        ['bindingUpdate', { bindingId: 'binding-1', expectedRevision: 2, enabled: false, allowBotSenders: false,
            inputMode: 'directMentionsOnly', inboundDebounceMs: 0 }, false],
        ['bindingUpdate', { bindingId: 'binding-1', expectedRevision: 2, enabled: true, allowBotSenders: false,
            inputMode: 'directMentionsOnly' }, false],
        ['bindingUpdate', { bindingId: 'binding-1', expectedRevision: 2, enabled: false, allowBotSenders: true,
            inputMode: 'directMentionsOnly' }, true],
        ['bindingUpdate', { bindingId: 'binding-1', expectedRevision: 2, enabled: false, allowBotSenders: false,
            inputMode: 'addressedMessages' }, true],
        ['bindingUpdate', { bindingId: 'binding-1', expectedRevision: 2, enabled: false, allowBotSenders: false,
            inputMode: 'directMentionsOnly', target: { kind: 'session' } }, false],
        ['bindingUpdate', { bindingId: 'binding-1', expectedRevision: 2, audienceSelection: { expectedConnectionRevision: 1 } }, true],
        ['bindingUpdate', { bindingId: 'binding-1', expectedRevision: 2, enabled: false, allowBotSenders: false,
            inputMode: 'directMentionsOnly', defaultApprovalProfileId: 'approval-profile-other' }, false],
        ['bindingUpdate', { bindingId: 'binding-1', expectedRevision: 2, enabled: false, allowBotSenders: false,
            inputMode: 'directMentionsOnly', defaultApprovalProfileId: null }, false],
        ['bindingUpdate', { bindingId: 'binding-1', expectedRevision: 2, enabled: false, senderFeedback: 'eligibleRefusals' }, false],
        ['bindingUpdate', { bindingId: 'binding-1', expectedRevision: 2, enabled: false, linkPreviewPolicy: 'providerDefault' }, false],
        ['bindingUpdate', { bindingId: 'binding-1', expectedRevision: 2, enabled: false, senderFeedback: 'off', linkPreviewPolicy: 'suppress' }, false],
        // An explicit confirmation on the page already approved the exact create or finalize.
        ['bindingCreate', { connectionId: 'connection-1', expectedConnectionRevision: 2, enabled: false, target: { kind: 'session' } }, false],
        ['bindingCreate', { connectionId: 'connection-1', expectedConnectionRevision: 2, enabled: true, target: { kind: 'session' } }, false],
        ['connectionCreate', { selectedTransport: 'checkpointedPull' }, false],
        ['connectionPairingFinalize', { generationId: 'generation-1', proposalId: 'proposal-1', connectionId: 'connection-1',
            finalizeIdempotencyKey: 'finalize-1' }, false],
        // Declared without another confirmation: the person's Accept or Discard press is the decision.
        ['deliveryResolve', { deliveryId: 'delivery-1', expectedRevision: 2, resolution: 'discard' }, false],
    ] as const)('admits an own active mounted Channels write by its declared policy (%s %j asks: %s)', async (action, operand, asks) => {
        const [{ PLUGIN_MANIFEST }, { CONVERSATION_MANAGEMENT_ACTION_IDS_V1 }] = await Promise.all([
            import('../../../../../../packages/plugins/channels/src/manifest'),
            import('@happier-dev/channels-protocol/v1'),
        ]);
        const normalized = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!normalized.ok) throw new Error('Channels manifest must ingest');
        const identity = { pluginId: normalized.manifest.id, localId: CONVERSATION_MANAGEMENT_ACTION_IDS_V1[action] };
        const declared = normalized.manifest.contributes.actions.find(entry => entry.id === identity.localId);
        if (!declared) throw new Error(`Expected the Channels ${action} declaration`);
        clientActionSchemasByQualifiedId.set(`${identity.pluginId}/${identity.localId}`, { inputSchema: { type: 'object' } });
        onTestFinished(() => { clientActionSchemasByQualifiedId.delete(`${identity.pluginId}/${identity.localId}`); });
        const resolved = PluginProjectedActionV2Schema.parse({
            ...resolveDaemonTargetAction(identity), scopes: ['global'], dangerLevel: declared.dangerLevel,
            confirmation: declared.confirmation, confirmationWhen: declared.confirmationWhen,
        });
        const caller = mountedCallerBinding({ pluginId: identity.pluginId, contributionLocalId: 'channels-page' });
        const home = rpcHomes.get('server-client-action')!;
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(home.id);
        onTestFinished(() => account.dispose());
        await publishPageMachine(home, 'machine-1', home.accountId);
        const admit = async (mount: 'own active mount' | 'another person\'s computer' | 'foreign mount' | 'inactive mount', decision: 'approved' | 'rejected',
            actionAccountLifetime = account.accountLifetime) => {
            const requestCurrentIntent = vi.fn(async ({ fingerprint }: Readonly<{ fingerprint: string }>) => decision === 'approved'
                ? { status: 'approved' as const, fingerprint }
                : { status: 'rejected' as const, code: PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE });
            const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({ supported: true, result: { ok: true, result: {} } }));
            const outcome = await dispatchPluginSurfaceAction({
                admissionOnly: true, actionAccountLifetime, action: identity, input: operand as unknown as PluginUiJsonValueV1,
                ...(mount === 'inactive mount' ? {} : { activeMountedUi: true as const }),
                callerPluginId: mount === 'foreign mount' ? 'example.other-plugin' : caller.pluginId,
                callerContributionLocalId: caller.contributionLocalId,
                callerBinding: mount === 'foreign mount' ? mountedCallerBinding({ pluginId: 'example.other-plugin',
                    contributionLocalId: caller.contributionLocalId }) : caller,
                ...(mount === 'another person\'s computer' ? {} : { callerPageOrigin: { kind: 'machine' as const, machineId: 'machine-1' } }),
                resolveContributedAction: () => resolved, requestCurrentIntent,
                contributedAction: { machineId: 'machine-1', serverId: home.id, execute: contributed },
            });
            expect(contributed).not.toHaveBeenCalled();
            return { outcome, asked: requestCurrentIntent.mock.calls.length };
        };
        expect(await admit('own active mount', 'approved')).toEqual({ outcome: { ok: true, result: { admitted: true } }, asked: asks ? 1 : 0 });
        if (action === 'bindingCreate' && 'enabled' in operand && operand.enabled) {
            // A mounted page retained from a different Account cannot lend its confirmation to this Account.
            const otherAccountLifetime = { ...account.accountLifetime,
                scope: { ...account.accountLifetime.scope, accountId: 'prior-mounted-account' } };
            const rejected = await admit('own active mount', 'approved', otherAccountLifetime);
            expect(rejected.outcome).toMatchObject({ ok: false, reason: 'action_account_scope_changed' });
            expect(rejected.asked).toBe(0);
        }
        // Declining a prompted write admits nothing; the caller then writes nothing.
        if (asks) expect((await admit('own active mount', 'rejected')).outcome).toMatchObject({
            ok: false, code: 'denied', reason: PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE, effectAttempted: false,
        });
        // A press in any plugin's page in front counts; the declared default applies to every other caller.
        expect((await admit('foreign mount', 'approved')).asked).toBe(asks ? 1 : 0);
        expect((await admit('inactive mount', 'approved')).asked).toBe(1);
        expect((await admit('another person\'s computer', 'approved')).asked).toBe(1);
    });

    // A person's press on their own Board is their decision, except on an item that another person wrote:
    // it follows the person's policy, so the declared `presentUserUi` exemption applies and nothing asks again. A viewer
    // pressing a Board in a Session someone else owns follows their own "HTML others can change" policy. Session HTML an
    // agent runs, and an agent caller, keep the automation policy; Actions that never ask keep working from a document.
    it.each([
        ['board_button', 'channels', 'binding/update-v1', 'runs', ''],
        ['board_button', 'scm-github', 'github/releases/draft-edit', 'runs', ''],
        ['board_button', 'channels', 'binding/read-v1', 'runs', ''],
        // A button that another person wrote asks where their Agent would be asked.
        ['board_button_other_person', 'channels', 'binding/update-v1', 'asks', ''],
        ['board_button_other_person', 'channels', 'binding/read-v1', 'runs', ''],
        ['board_button_agent_caller', 'channels', 'binding/update-v1', 'asks', ''],
        ['board_button_agent_caller', 'scm-github', 'github/releases/draft-edit', 'asks', ''],
        ['board_button_viewer_off', 'channels', 'binding/update-v1', 'refused', ''],
        ['board_button_viewer_allowed', 'channels', 'binding/update-v1', 'runs', ''],
        ['html', 'channels', 'binding/update-v1', 'asks', ''],
        ['html', 'scm-github', 'github/releases/draft-edit', 'asks', ''],
        ['html', 'channels', 'binding/read-v1', 'runs', ''],
        ['own_page', 'channels', 'binding/update-v1', 'runs', 'narrowing'],
        ['own_page', 'channels', 'binding/update-v1', 'asks', 'letting bots speak'],
        // The Action's own page in front is the person's press, as when that page asks for admission first,
        // also when the Action reaches outside. Only a destructive one, or one that doesn't take the press, still asks.
        ['own_page', 'channels', 'binding/create-v1', 'runs', ''],
        ['own_page', 'channels', 'connection/create-v1', 'runs', ''],
        ['own_page', 'channels', 'connection/create-v1', 'runs', 'durable-push continuation'],
        ['own_page', 'channels', 'connection/pairing-finalize-v1', 'runs', ''],
        // The form names the people and the Session before its Send.
        ['own_page', 'channels', 'conversation/start-v1', 'runs', ''],
        ['own_page', 'scm-github', 'github/pull-request/close-native', 'runs', ''],
        ['own_page', 'scm-github', 'github/pull-request/auto-merge-set-native', 'asks', ''],
        ['own_page', 'social', 'post-publish', 'runs', ''],
        ['own_page', 'social', 'post-schedule', 'runs', ''],
        ['own_page', 'social', 'scheduled-update', 'runs', ''],
        ['own_page', 'social', 'post-reply', 'runs', ''],
        ['own_page', 'seo', 'sites/save', 'runs', ''],
        ['own_page', 'seo', 'indexnow/submit', 'runs', ''],
        ['own_page', 'seo', 'keywords/remove', 'asks', ''],
        ['own_page', 'social', 'post-publish', 'asks', 'without its declaration'],
        ['own_page', 'social', 'post-publish', 'asks', 'with a saved Ask'],
        ['own_page', 'social', 'post-publish', 'asks', 'on a page that is not in front'],
        ['own_page', 'social', 'post-publish', 'asks', 'on another person\'s computer'],
        ['board_button_agent_caller', 'social', 'post-publish', 'asks', ''],
        ['html', 'social', 'post-publish', 'asks', ''],
        // A post saves itself as a draft while it is written, and goes once it is sent: neither may ask.
        ['own_page', 'social', 'drafts/save', 'runs', ''],
        ['own_page', 'social', 'drafts/delete', 'runs', ''],
        // Whoever writes a draft, nobody else sees it until the person posts it. Deleting one still asks.
        ['html', 'social', 'drafts/save', 'runs', ''],
        ['html', 'social', 'drafts/delete', 'asks', ''],
        // Its owner can change what a page on somebody else's computer does.
        ['own_page', 'channels', 'connection/create-v1', 'asks', 'on another person\'s computer'],
        // The same holds for an Action that names a Session, which is admitted for that Session first.
        ['own_page', 'channels', 'session-pull-request-binding-v1', 'runs', 'for a Session'],
        ['own_page', 'channels', 'session-pull-request-binding-v1', 'asks', 'for a Session on another person\'s computer'],
        // A read that only a person may make is that person's too: the page tells the Machine so, and nothing asks.
        ['own_page', 'database-workbench', 'connections/read-personal-secret', 'runs', 'for a person-only read'],
        ['own_page', 'database-workbench', 'connections/read-personal-secret', 'refused', 'for a person-only read on another person\'s computer'],
        ['html', 'database-workbench', 'connections/read-personal-secret', 'refused', 'for a person-only read'],
        // Whose computer the page comes from decides, not the way its call then goes: to a Session the person
        // picked, or to a computer the page names. Naming the person's own computer makes it no less somebody else's page.
        ['own_page', 'channels', 'session-pull-request-binding-v1', 'runs', 'for a picked Session'],
        ['own_page', 'channels', 'session-pull-request-binding-v1', 'asks', 'for a picked Session on another person\'s computer'],
        ['own_page', 'channels', 'connection/create-v1', 'runs', 'naming its computer'],
        ['own_page', 'channels', 'connection/create-v1', 'asks', 'naming its computer on another person\'s computer'],
        ['own_page', 'channels', 'connection/create-v1', 'runs', 'naming the person\'s other computer'],
        ['own_page', 'channels', 'connection/create-v1', 'refused', 'naming the person\'s other computer on another person\'s computer'],
        // A page whose mount doesn't say where it comes from counts as somebody else's.
        ['own_page', 'channels', 'connection/create-v1', 'asks', 'without a known computer'],
        // On the Office page the person picked the picture or typed the value, and Undo stands beside the result.
        ['own_page', 'document-previews', 'office/edit', 'runs', ''],
        ['other_plugin_page', 'document-previews', 'office/edit', 'runs', ''],
        // Also a button that the person's own Agent put on their Board: the press on it is the person's.
        ['board_button', 'document-previews', 'office/edit', 'runs', ''],
        ['own_page', 'document-previews', 'office/edit', 'asks', 'with a saved Ask'],
        ['own_page', 'document-previews', 'office/edit', 'asks', 'on a page that is not in front'],
        ['own_page', 'document-previews', 'office/edit', 'asks', 'on another person\'s computer'],
        ['html', 'document-previews', 'office/edit', 'asks', ''],
        // An Agent that calls by itself, without anybody's press.
        ['board_button_agent_caller', 'document-previews', 'office/edit', 'asks', ''],
        ['board_button_other_person', 'document-previews', 'office/edit', 'asks', ''],
        // Keep, Undo and Apply again name only the change, so a question about them could show nobody what they do.
        // The person's press at the file decides; no button or page that an Agent made reaches them.
        ['own_page', 'document-previews', 'office/settle', 'runs', ''],
        ['own_page', 'document-previews', 'office/settle', 'asks', 'on another person\'s computer'],
        ['board_button', 'document-previews', 'office/settle', 'refused', ''],
        ['board_button_agent_caller', 'document-previews', 'office/settle', 'refused', ''],
        ['board_button_other_person', 'document-previews', 'office/settle', 'refused', ''],
        ['html', 'document-previews', 'office/settle', 'refused', ''],
        // One that always asks: the person's own press still gets its question, and the answer runs it.
        ['own_page', 'analytics-views', 'hosted-consent', 'asks', ''],
        ['board_button', 'analytics-views', 'hosted-consent', 'refused', ''],
        ['board_button_agent_caller', 'analytics-views', 'hosted-consent', 'refused', ''],
        ['board_button_other_person', 'analytics-views', 'hosted-consent', 'refused', ''],
        ['html', 'analytics-views', 'hosted-consent', 'refused', ''],
        // An agent's document also retains its caller's confirmation policy.
        ['board_button_agent_caller', 'channels', 'binding/create-v1', 'asks', ''],
        ['html', 'channels', 'binding/create-v1', 'asks', ''],
    ] as const)('settles a press in %s on the %s Action %s for who chose it (%s) %s', async (from, plugin, localId, outcome, variant) => {
        const { PLUGIN_MANIFEST } = plugin === 'channels' ? await import('../../../../../../packages/plugins/channels/src/manifest')
            : plugin === 'database-workbench' ? await import('../../../../../../packages/plugins/database-workbench/src/manifest')
            : plugin === 'social' ? await import('../../../../../../packages/plugins/social/src/manifest')
            : plugin === 'seo' ? await import('../../../../../../packages/plugins/seo/src/manifest')
            : plugin === 'analytics-views' ? await import('../../../../../../packages/plugins/analytics-views/src/manifest')
            : plugin === 'document-previews' ? await import('../../../../../../packages/plugins/document-previews/src/manifest')
            : await import('../../../../../../packages/plugins/scm-github/src/manifest');
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const normalized = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!normalized.ok) throw new Error('Plugin manifest must ingest');
        const identity = { pluginId: normalized.manifest.id, localId };
        const declared = normalized.manifest.contributes.actions.find(entry => entry.id === localId);
        if (!declared) throw new Error('Expected the plugin Action declaration');
        const qualifiedId = buildQualifiedPluginContributionKey(identity);
        clientActionSchemasByQualifiedId.set(qualifiedId, { inputSchema: { type: 'object' } });
        onTestFinished(() => { clientActionSchemasByQualifiedId.delete(qualifiedId); });
        const home = rpcHomes.get('server-client-action')!;
        const executionOrigin = clientActionExecutionOrigin(identity.pluginId);
        const { machineId, materializationId } = getPluginMachineExecutionOriginRef(executionOrigin);
        const action = { ...PluginProjectedActionV2Schema.parse({ ...resolveDaemonTargetAction(identity),
            scopes: declared.scopes, surfaces: declared.surfaces, dangerLevel: declared.dangerLevel,
            confirmation: declared.confirmation,
            ...(variant === 'without its declaration' ? {} : { confirmationWhen: declared.confirmationWhen }),
            ...(declared.personOnly ? { personOnly: true } : {}),
            ...(declared.sessionTarget ? { sessionTarget: declared.sessionTarget } : {}) }),
            executionOrigin, hostOrigin: { ...CLIENT_ACTION_HOST_ORIGIN, serverId: home.id, executionOrigin } };
        const projection: PluginUiProjectionModel = { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1, actionsById: { [qualifiedId]: action } };
        const { hostOrigin: _hostOrigin, ...machineAction } = action;
        const input = localId === 'binding/update-v1' ? { bindingId: 'binding-1', expectedRevision: 2, enabled: false,
            allowBotSenders: false, inputMode: 'directMentionsOnly',
            ...(variant === 'letting bots speak' ? { allowBotSenders: true } : {}) }
            : localId === 'binding/create-v1' ? { connectionId: 'connection-1', expectedConnectionRevision: 2, enabled: true }
            : localId === 'connection/create-v1' ? variant === 'durable-push continuation' ? { selectedTransport: 'durablePush',
                endpointContinuation: { endpointId: 'endpoint-1', registrationSecret: 'fixture-secret' } } : { selectedTransport: 'checkpointedPull' }
            : localId === 'session-pull-request-binding-v1' ? { kind: 'attach', sessionId: 'session-1',
                pullRequestUrl: 'https://github.com/example/repository/pull/1', target: { triggerKind: 'prComment' } }
            : localId === 'connection/pairing-finalize-v1' ? { generationId: 'generation-1', proposalId: 'proposal-1',
                connectionId: 'connection-1', finalizeIdempotencyKey: 'finalize-1' }
            : localId === 'office/edit' ? { address: { v: 1, source: { kind: 'workspaceFile', workspaceId: 'workspace-1', machineId, path: 'prices.xlsx' },
                sha256: 'a'.repeat(64), place: { format: 'xlsx', sheet: 'Prices', range: 'B6' }, label: 'Prices, B6' },
                operations: [{ kind: 'setCells', sheet: 'Prices', cells: [{ ref: 'B6', value: 19 }] }] }
            : localId === 'office/settle' ? { changeId: '078797ca-4088-4cf3-9c29-2c97f4d2534e', operation: { kind: 'undo' } }
            : localId === 'connections/read-personal-secret' ? { ownerAccountId: 'owner', connectionId: 'connection-1' } : { bindingId: 'binding-1' };

        // The Machine is the boundary: it answers the RPC, or the Home's confirmed-Action request.
        const effects: unknown[] = [];
        const settle = (value: unknown) => { effects.push(value); return { saved: true }; };
        const personRequired = { errorCode: 'present_user_required', error: 'present_user_required', effectAttempted: false };
        daemonRpc.mockImplementation(async (request: Readonly<{ method: string; payload?: unknown }>) => {
            // A call that names its computer reads that computer's own declaration first.
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return { protocolVersion: 1,
                projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {},
                    installedPackagesById: { [identity.pluginId]: { id: identity.pluginId, displayName: identity.pluginId, version: '1.2.3',
                        enabled: true, source: { kind: 'local', locator: '/plugins/page' }, occurrenceId: action.occurrenceId,
                        executionOrigin, declaresContributionPoints: false } },
                    actionsById: { [qualifiedId]: machineAction } }) };
            if (request.method !== RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) return answerActionSchemasRead(request);
            const call = DaemonPluginStructuredMessageActionExecuteRequestSchema.parse(request.payload);
            // As the Machine does: a page's call alone doesn't show who acts.
            if (declared.personOnly && call.presentUserIntent !== 'confirmed') return { ok: false, code: 'present_user_required' };
            return { ok: true, result: settle(call.input) };
        });
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: home.serverUrl, serverIdentityId: 'srv_client_action',
            accountId: home.accountId, installationId: 'document-fixture-installation', actionId: 'action.invoke',
            machineId: variant.startsWith('naming the person\'s other computer') ? 'machine-own-other' : machineId,
            tokenEpoch: 0, requesterInvocation: 'optional',
            failure: result => result === personRequired ? personRequired : null,
            // The Machine takes the authority a call arrives with. Nobody tells it that an Agent made the button.
            execute: (value, { invocation }) => declared.personOnly && !invocation?.presentUserConfirmation && invocation?.authority !== 'present_user'
                ? personRequired : settle((value as { input?: unknown }).input) });
        const viewerMode = from.startsWith('board_button_viewer_') ? from.slice('board_button_viewer_'.length) : null;
        const approvalRequests: string[] = [];
        network.setHttpResponder(async (url, init) => {
            const request = new URL(String(url));
            if (viewerMode && request.origin === home.serverUrl && request.pathname === '/v2/account/settings'
                && (init?.method ?? 'GET') === 'GET') {
                const actionsSettingsV1 = normalizeActionsSettingsV1({ v: 1, actions: {},
                    callerSurfacePolicies: { foreign_session_html: viewerMode === 'off' ? { 'action.invoke': 'allowed' }
                        : { [formatQualifiedPluginActionId(identity)]: viewerMode } } });
                return Response.json({ content: { t: 'plain', v: { actionsSettingsV1 } }, version: 1 });
            }
            if (init?.method === 'POST' && request.pathname.startsWith('/v1/artifacts')) approvalRequests.push(request.pathname);
            return await boundary.handle(request, init) ?? createEmptyAccountBootstrapHttpResponse(request.pathname, init);
        });

        let confirms = false;
        const shown = vi.fn((approve: () => void, decline: () => void) => { if (confirms) approve(); else decline(); });
        nestedActionConfirmation.onShow = shown;
        onTestFinished(() => { nestedActionConfirmation.onShow = null; });
        let press: () => Promise<unknown>;
        if (from === 'html') {
            const [{ createSessionCallerHostedHtmlRequestController }, { createFrontDoorActionExecute }] = await Promise.all([
                import('@/components/ui/surfaces/hostedHtml/sessionCallerHostedHtmlRequestController'),
                import('@/sync/ops/actions/frontDoorRuntimeActionExecutor'),
            ]);
            const controller = createSessionCallerHostedHtmlRequestController({
                sessionId: 'session-1', serverId: home.id, serverIdentityId: 'srv_client_action', accountId: home.accountId,
                executeHostAction: createFrontDoorActionExecute(),
                isAccountCurrent: () => true, isSessionCurrent: () => true, isSessionOwned: () => true,
                pluginTarget: { machineId, serverId: home.id, projection, isCurrent: () => true },
                publishResourceEvent: () => {}, notify: () => {},
            });
            onTestFinished(() => { controller.dispose(); });
            press = () => controller.handleRequest({ requestId: 'document-press', method: 'executeAction', payload: { action: identity, input } });
        } else if (from.startsWith('board_button')) {
            const [{ publishCommittedAppShellPluginUiProjection }, { useSessionBoardHostActionBindings }, { createSessionBoardHostActionResolver },
                { createSessionFixture }, { createFrontDoorActionExecute }, { SessionSurfaceItemV1Schema }] = await Promise.all([
                    import('@/components/appShell/plugins/committedPluginUiProjection'),
                    import('@/components/sessions/board/useSessionBoardHostActionBindings'),
                    import('@/components/sessions/board/sessionBoardHostActions'),
                    import('@/dev/testkit/fixtures/sessionFixtures'),
                    import('@/sync/ops/actions/frontDoorRuntimeActionExecutor'),
                    import('@happier-dev/protocol/sessions/board'),
                ]);
            // The viewer owns the Board's Session, or can only edit someone else's. The viewer's choice for that audience is
            // the plugin Action's own row, as the Action settings page saves it; the generic `action.invoke` row allowing
            // everything does not stand in for it.
            const previous = getStorage().getState();
            onTestFinished(() => { getStorage().setState(previous); });
            getStorage().setState(state => ({
                sessions: { ...state.sessions, 'session-1': createSessionFixture({ id: 'session-1', serverId: home.id,
                    accessLevel: viewerMode ? 'edit' : 'owner' }) },
            }));
            vi.mocked((await import('@/modal')).Modal.alert).mockClear();
            // An agent caller supplies its own automation authority; the Board never decides authority itself.
            const execute: Parameters<typeof useSessionBoardHostActionBindings>[0]['execute'] = from === 'board_button_agent_caller'
                ? (actionId, actionInput, context) => createFrontDoorActionExecute()(actionId, actionInput,
                    { ...context, authority: 'account_automation' })
                : undefined;
            const guestItem = SessionSurfaceItemV1Schema.parse({ v: 1, title: 'Guest item', frame: 'card', fromAnotherPerson: true,
                height: { mode: 'auto', fallback: 'regular' },
                source: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Guest content' } } } });
            let button: ReturnType<ReturnType<typeof createSessionBoardHostActionResolver>> = null;
            const Button = () => {
                const binding = useSessionBoardHostActionBindings({ serverId: home.id, sessionId: 'session-1', enabled: true,
                    readItem: itemId => from === 'board_button_other_person'
                        ? { itemId, revision: 'guest-revision', state: { kind: 'ready', item: guestItem } } : undefined, ...(execute ? { execute } : {}) })('item-1');
                button = createSessionBoardHostActionResolver(binding)({ kind: 'action', hostAction: 'action.invoke', input: { action: identity, input } });
                return null;
            };
            onTestFinished(publishCommittedAppShellPluginUiProjection(() => projection));
            const screen = await renderScreen(React.createElement(Button));
            onTestFinished(async () => { await screen.unmount(); });
            press = async () => {
                await act(async () => { button!.onPress!(); });
                await vi.waitFor(() => { if (button!.busy) throw new Error('board_press_pending'); }, { timeout: 10_000 });
            };
        } else {
            const pagePluginId = from === 'other_plugin_page' ? 'example.other-plugin' : identity.pluginId;
            const requestSurface = { ...COMPOSED_SURFACE, pluginId: pagePluginId, contributionId: 'channels-page' };
            if (variant === 'with a saved Ask') {
                const previous = getStorage().getState();
                onTestFinished(() => { getStorage().setState(previous); });
                getStorage().setState(state => ({ ...state, settings: { ...state.settings, actionsSettingsV1: normalizeActionsSettingsV1({ v: 1,
                    actions: { [formatQualifiedPluginActionId(identity)]: { approvalRequiredSurfaces: ['ui'] } } }) } }));
            }
            await publishPageMachine(home, machineId, variant.endsWith('on another person\'s computer') ? 'computer-owner' : home.accountId);
            const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
            const account = await captureLazyActionAccountContext(home.id);
            onTestFinished(() => account.dispose());
            expect(account.credentialAuthorityKind).toBe('account');
            const executor = createActionExecutor(createActionExecutorBoundaryFixture({
                listContributedActionDefinitions: () => [projectedActionToDefinition(action, projection)],
                resolveSessionReference: async ({ sessionId }) => ({ kind: 'unique', address: { serverId: account.serverId, sessionId: sessionId! } }),
                invokeContributedAction: request => executeCurrentUiContextContributedAction(request, {
                    execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: request.context,
                }),
            }));
            const host = createPluginSurfaceActionHostApi({ surfaceContext: requestSurface,
                actionAccountLifetime: account.accountLifetime,
                callerBinding: mountedCallerBinding({ pluginId: pagePluginId, contributionLocalId: requestSurface.contributionId, machineId, materializationId }),
                resolveContributedAction: () => action,
                ...(variant === 'without a known computer' ? {} : { callerPageOrigin: { kind: 'machine' as const, machineId } }),
                contributedAction: { machineId, serverId: home.id },
                ...(declared.sessionTarget || variant.startsWith('naming') ? { hostAction: { execute: Object.assign(executor.execute, { prepare: executor.prepare }),
                    context: { serverId: account.serverId, runtimeAccountId: home.accountId, authority: 'present_user' as const } } } : {}) });
            const carrier = await physicalHostApiCarrier('react-native', host, () => true, 'plain', requestSurface,
                variant !== 'on a page that is not in front');
            onTestFinished(async () => { await carrier.dispose(); host.dispose?.(); });
            const { registerHostSelectedActionSessionAddressV1 } = await import('@happier-dev/protocol/actions/executor/sessionTargets');
            const picked = { serverId: account.serverId, sessionId: 'session-1' };
            const options = variant.startsWith('for a picked Session') ? { sessionAddress: picked }
                : variant.startsWith('naming') ? { externalActionTarget: { kind: 'machine' as const, machineId: boundary.machine.id } } : undefined;
            press = () => {
                if (options && 'sessionAddress' in options) registerHostSelectedActionSessionAddressV1(account.accountLifetime, identity.pluginId, picked);
                return carrier.api.executeAction(identity, input, options);
            };
        }

        const refusal = await press().then(() => null, (error: unknown) => error);
        expect(shown, JSON.stringify(refusal)).toHaveBeenCalledTimes(outcome === 'asks' ? 1 : 0);
        expect(effects).toEqual(outcome === 'runs' ? [input] : []);
        if (outcome === 'refused') {
            // A document is answered with the refusal; a page's own call throws it. Neither read anything.
            if (declared.personOnly) {
                if (from === 'own_page') expect(refusal).toMatchObject({ code: 'present_user_required' });
                if (from.startsWith('board_button')) {
                    const [{ Modal }, { t }] = await Promise.all([import('@/modal'), import('@/text')]);
                    expect(vi.mocked(Modal.alert).mock.calls[0]?.[1]).toBe(t('settingsActions.reasons.presentUserRequired'));
                }
                return;
            }
            // A page gets the refusal as its answer; the App's own button shows it to the person.
            if (from === 'own_page') { expect(refusal).toMatchObject({ code: 'permission_denied' }); return; }
            const [{ Modal }, { t }] = await Promise.all([import('@/modal'), import('@/text')]);
            expect(vi.mocked(Modal.alert)).toHaveBeenCalledOnce();
            expect(vi.mocked(Modal.alert).mock.calls[0]?.[0]).toBe(t('common.error'));
            return;
        }
        if (outcome !== 'asks') { expect(approvalRequests).toEqual([]); return; }
        confirms = true;
        await press();
        expect(shown).toHaveBeenCalledTimes(2);
        expect(effects).toEqual([input]);
        expect(approvalRequests).toEqual([]);
    });

    /** The computer whose plugin page is in front, held by this Account or by another person's. */
    async function publishPageMachine(home: Readonly<{ id: string; accountId: string }>, machineId: string, ownerAccountId: string) {
        const [{ createHydratedPlainMachineFixture }, { publishMachineInventoryForTest }] = await Promise.all([
            import('@/dev/testkit/fixtures/machineFixtures'), import('@/dev/testkit/harness/machinePresence')]);
        const previous = getStorage().getState();
        onTestFinished(() => { getStorage().setState({ machines: previous.machines, machineListByServerId: previous.machineListByServerId,
            machineListStatusByServerId: previous.machineListStatusByServerId }); });
        await publishMachineInventoryForTest({ serverId: home.id, accountId: home.accountId },
            [createHydratedPlainMachineFixture({ id: machineId, accountId: ownerAccountId,
                machine: { activeAt: Date.now(), isShared: ownerAccountId !== home.accountId } }),
            createHydratedPlainMachineFixture({ id: 'machine-own-other', accountId: home.accountId, machine: { activeAt: Date.now() } })]);
    }

    it.each([
        ['the person presses Review in the page\'s menu', { active: true }, { asked: 0, started: 1 }],
        ['the page is no longer the one in front', { active: false }, { asked: 1, started: 0 }],
        ['the person chose to be asked', { active: true, savedAsk: true }, { asked: 1, started: 0 }],
        // Another plugin's page cannot lend the setup it chose, so it is refused before any question.
        ['another plugin\'s page', { active: true, foreign: true }, { asked: 0, started: 0 }],
    ] as const)('starts a pull request Review after its setup window without a second question (%s)', async (_label, mode, expected) => {
        const [{ PLUGIN_MANIFEST }, { TriageEntryActionControls }, { useTriageEntrySessionStart }, { TRIAGE_DEFAULT_ACTIONS_V1 },
            { TESTKIT_OBSERVED_REVISION, testkitConfiguredInstance }, { testkitLocator }, { PluginUiProvider }] = await Promise.all([
            import('../../../../../../packages/plugins/triage/src/manifest'),
            import('../../../../../../packages/plugins/triage/src/ui/header/entryActionControls'),
            import('../../../../../../packages/plugins/triage/src/ui/header/useEntrySessionStart'),
            import('../../../../../../packages/plugins/triage/src/settings/actions'),
            import('../../../../../../packages/plugins/triage/src/sessions/testkit/entrySessionTestkit.test-support'),
            import('../../../../../../packages/plugins/triage/src/corpus/testkit/observations.test-support'),
            import('../../../../../../packages/plugin-ui/src/components/PluginUiProvider'),
        ]);
        const ingested = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!ingested.ok) throw new Error('Triage manifest must ingest');
        const identity = { pluginId: ingested.manifest.id, localId: 'sessions/start-entry-v1' };
        const declared = ingested.manifest.contributes.actions.find(entry => entry.id === identity.localId)!;
        const review = TRIAGE_DEFAULT_ACTIONS_V1.find(entry => entry.target.kind === 'reviewStart')!;
        const qualifiedId = buildQualifiedPluginContributionKey(identity);
        clientActionSchemasByQualifiedId.set(qualifiedId, { inputSchema: { type: 'object' } });
        onTestFinished(() => { clientActionSchemasByQualifiedId.delete(qualifiedId); });
        const action = PluginProjectedActionV2Schema.parse({ ...resolveDaemonTargetAction(identity), scopes: declared.scopes,
            surfaces: declared.surfaces, dangerLevel: declared.dangerLevel, confirmation: declared.confirmation,
            confirmationWhen: declared.confirmationWhen });
        const home = rpcHomes.get('server-client-action')!;
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(home.id);
        onTestFinished(() => account.dispose());
        if ('savedAsk' in mode) {
            const previous = getStorage().getState();
            onTestFinished(() => { getStorage().setState(previous); });
            getStorage().setState(state => ({ ...state, settings: { ...state.settings, actionsSettingsV1: normalizeActionsSettingsV1({ v: 1,
                actions: { [formatQualifiedPluginActionId(identity)]: { approvalRequiredSurfaces: ['ui'] } } }) } }));
        }
        await publishPageMachine(home, 'machine-1', home.accountId);
        // The Machine is the boundary: it answers the start the App sent it.
        const starts: ReturnType<typeof DaemonPluginStructuredMessageActionExecuteRequestSchema.parse>[] = [];
        daemonRpc.mockImplementation(async (request: Readonly<{ method: string; payload?: unknown }>) => {
            if (request.method !== RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) return answerActionSchemasRead(request);
            starts.push(DaemonPluginStructuredMessageActionExecuteRequestSchema.parse(request.payload));
            return { ok: true, result: { v: 1, type: 'linkPending', sessionId: 'review-session', disposition: 'created' } };
        });
        const entryRef = { source: { pluginId: 'happier.example.source', localId: 'example-forge' },
            kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' };
        const point = { pointId: 'sources', protocol: { id: 'sources', version: 1 } };
        const contributor = { pluginId: entryRef.source.pluginId, contributionId: entryRef.source.localId,
            occurrenceId: 'example-forge-occurrence', sourceCustody: CONTRIBUTOR_SOURCE_CUSTODY };
        // The host mints this handle; the page only passes it back, so its private mark is absent here.
        const operation = { point, contributor, role: 'prepareReviewWorkspace',
            action: { pluginId: entryRef.source.pluginId, localId: 'prepare-review-workspace' } };
        const instance = testkitConfiguredInstance();
        const pagePluginId = 'foreign' in mode ? 'example.other-plugin' : identity.pluginId;
        const requestSurface = { ...COMPOSED_SURFACE, pluginId: pagePluginId, contributionId: 'pull-request' };
        const windows: string[] = [];
        const host = createPluginSurfaceActionHostApi({ surfaceContext: requestSurface,
            actionAccountLifetime: account.accountLifetime,
            callerSourceCustody: TARGET_SOURCE_CUSTODY, targetSourceCustody: TARGET_SOURCE_CUSTODY,
            callerBinding: { ...mountedCallerBinding({ pluginId: pagePluginId, contributionLocalId: requestSurface.contributionId }),
                sourceCustody: TARGET_SOURCE_CUSTODY },
            callerPageOrigin: { kind: 'machine', machineId: 'machine-1' },
            resolveContributedAction: () => action,
            contributedAction: { machineId: 'machine-1', serverId: home.id, accountLifetime: account.accountLifetime },
            // The setup window is the person's own answer: it closes a moment before the start is sent.
            selectActionInput: async request => {
                const payload = request.payload as Readonly<{ operation?: unknown; draft?: PluginUiJsonValueV1 }>;
                await new Promise(resolve => setTimeout(resolve, 5));
                if (payload.operation === undefined) {
                    windows.push('setup');
                    return { kind: 'serverStartDraft', draft: { executionTarget: { serverId: home.id, machineId: 'machine-1' },
                        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
                        directory: { kind: 'path', path: '/workspaces/example' } } };
                }
                windows.push('workspace');
                return { kind: 'submitted', action: operation.action, input: payload.draft ?? {},
                    selection: { target: { pluginId: pagePluginId, sourceCustody: TARGET_SOURCE_CUSTODY }, point,
                        contributor: { pluginId: contributor.pluginId, contributionId: contributor.contributionId,
                            sourceCustody: contributor.sourceCustody } },
                    connectedAccount: { kind: 'selected', fieldPath: 'instance.binding.account', ref: instance.binding.account! },
                    presentation: { connectedAccountLabel: 'Work account', machineDisplayName: 'Development Mac' } } as unknown as PluginUiJsonValueV1;
            } });
        const carrier = await physicalHostApiCarrier('react-native', host, () => true, 'plain', requestSurface, mode.active);
        onTestFinished(async () => { await carrier.dispose(); host.dispose?.(); });
        const shown = vi.fn((_approve: () => void, decline: () => void) => { decline(); });
        nestedActionConfirmation.onShow = shown;
        onTestFinished(() => { nestedActionConfirmation.onShow = null; });

        let phase: ReturnType<typeof useTriageEntrySessionStart>['phase'] | undefined;
        const Page = () => {
            const start = useTriageEntrySessionStart();
            phase = start.phase;
            return React.createElement(TriageEntryActionControls, { target: { kind: 'entry', sectionId: 'open', entryRef,
                sourceInstanceId: instance.instance.sourceInstanceId }, actions: TRIAGE_DEFAULT_ACTIONS_V1,
                workflowSubject: 'pullRequest', viewerIsAuthor: true, reviewPreparation: 'ready',
                onAction: request => { start.start({ action: request.action, entryRef,
                    display: { locator: { webUrl: 'https://example.test/pull/17' }, scopeLabel: 'example/repository' },
                    sourceInstance: { source: entryRef.source, sourceInstanceId: request.sourceInstanceId },
                    presentation: { label: 'Repair the parser' },
                    reviewWorkspace: { operation: operation as never, preparation: { instance, entryRef,
                        lastKnownLocator: testkitLocator(), observed: TESTKIT_OBSERVED_REVISION } } }); } });
        };
        const surface = createPluginSurfaceContextFixture({ mount: { kind: 'destination',
            destination: { pluginId: pagePluginId, localId: requestSurface.contributionId }, container: 'appPage' } });
        const screen = await renderScreen(React.createElement(PluginUiProvider, { hostApi: carrier.api, context: surface },
            React.createElement(Page)));
        onTestFinished(() => screen.unmount());
        // The overlay itself needs a browser's measurements; its row is chosen through the menu's own callback.
        const rows = screen.root.findAll(node => typeof node.props.onSelect === 'function' && Array.isArray(node.props.groups ?? node.props.items))
            .flatMap(menu => [...(menu.props.items ?? []), ...(menu.props.groups ?? []).flatMap((group: Readonly<{ items: unknown[] }>) => group.items)]
                .map((row: Readonly<{ id: string; label?: string }>) => ({ menu, row })));
        const reviewRow = rows.find(({ row }) => row.label === review.label);
        if (!reviewRow) throw new Error(`No menu row named ${review.label}: ${JSON.stringify(rows.map(({ row }) => row))}`);
        await act(async () => { reviewRow.menu.props.onSelect(reviewRow.row.id); });
        await act(async () => { await vi.waitFor(() => {
            if (!phase || !['settled', 'unavailable', 'idle'].includes(phase.kind)) throw new Error(`still ${phase?.kind}`);
        }, { timeout: 10_000 }); });
        expect(windows, JSON.stringify(phase)).toEqual(['setup', 'workspace']);
        expect({ asked: shown.mock.calls.length, started: starts.length }, JSON.stringify(phase)).toEqual(expected);
        // The Machine receives what it received after the person's yes, so the checkout is decided as before.
        if (expected.started) expect(starts[0]).toMatchObject({ qualifiedActionId: qualifiedId, presentUserIntent: 'confirmed',
            selectedActionInputCarrier: { operation } });
    });

    it.each([
        ['a press on its active page, narrowing', true, { revokedPrincipalIds: ['person-2'] }, 0],
        ['a press on its active page, letting bots speak', true, { revokedPrincipalIds: ['person-2'], allowBotSenders: true }, 1],
        ['a request from its page while inactive, narrowing', false, { revokedPrincipalIds: ['person-2'] }, 1],
        ['a press on its active page, choosing a replacement audience', true, { audienceSelection: {
            expectedConnectionRevision: 4,
            endpointSelection: { query: 'room', selected: { kind: 'shared', audience: 'shared', id: 'room' } },
            principalSelection: { query: 'person', selected: [{ id: 'person-3', kind: 'human' }] },
        } }, 1],
    ] as const)('admits a Channels Save through the mounted host handoff (%s)', async (_label, active, change, prompts) => {
        const [{ PLUGIN_MANIFEST }, { CONVERSATION_MANAGEMENT_ACTION_IDS_V1 }] = await Promise.all([
            import('../../../../../../packages/plugins/channels/src/manifest'),
            import('@happier-dev/channels-protocol/v1'),
        ]);
        const normalized = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!normalized.ok) throw new Error('Channels manifest must ingest');
        const identity = { pluginId: normalized.manifest.id, localId: CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingUpdate };
        const declared = normalized.manifest.contributes.actions.find(entry => entry.id === identity.localId);
        if (!declared?.inputSchema) throw new Error('Expected the Channels binding update input schema');
        clientActionSchemasByQualifiedId.set(`${identity.pluginId}/${identity.localId}`, { inputSchema: declared.inputSchema });
        onTestFinished(() => { clientActionSchemasByQualifiedId.delete(`${identity.pluginId}/${identity.localId}`); });
        const resolved = PluginProjectedActionV2Schema.parse({
            ...resolveDaemonTargetAction(identity), scopes: ['global'], dangerLevel: declared.dangerLevel,
            confirmation: declared.confirmation, confirmationWhen: declared.confirmationWhen,
        });
        const shown = vi.fn((approve: () => void) => approve());
        nestedActionConfirmation.onShow = shown;
        onTestFinished(() => { nestedActionConfirmation.onShow = null; });
        const requestSurface = { ...COMPOSED_SURFACE, pluginId: identity.pluginId, contributionId: 'channels-page' };
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const home = rpcHomes.get('server-client-action')!;
        const account = await captureLazyActionAccountContext(home.id);
        onTestFinished(() => account.dispose());
        const host = createPluginSurfaceActionHostApi({ surfaceContext: requestSurface, actionAccountLifetime: account.accountLifetime,
            callerBinding: mountedCallerBinding({ pluginId: identity.pluginId, contributionLocalId: requestSurface.contributionId }),
            callerPageOrigin: { kind: 'account' },
            resolveContributedAction: () => resolved,
            contributedAction: { machineId: 'machine-1', execute: vi.fn<PluginSurfaceContributedActionTransport>() } });
        const carrier = await physicalHostApiCarrier('react-native', host, () => true, 'plain', requestSurface, active);
        try {
            await expect(carrier.api.admitAction(identity, { bindingId: 'binding-1', expectedRevision: 2,
                allowBotSenders: false, inputMode: 'directMentionsOnly', ...change })).resolves.toBe(true);
            expect(shown).toHaveBeenCalledTimes(prompts);
        } finally { await carrier.dispose(); host.dispose?.(); }
    });

    it('admits a cold mounted Channels Account connection save from its selected declaration without invoking the stopped Machine', async () => {
        const [{ PLUGIN_MANIFEST }, { CONVERSATION_MANAGEMENT_ACTION_IDS_V1 }] = await Promise.all([
            import('../../../../../../packages/plugins/channels/src/manifest'),
            import('@happier-dev/channels-protocol/v1'),
        ]);
        const normalized = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!normalized.ok) throw new Error('Channels manifest must ingest');
        const identity = { pluginId: normalized.manifest.id,
            localId: CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionUpdate };
        const declaration = normalized.manifest.contributes.actions.find(action => action.id === identity.localId);
        if (!declaration || declaration.execution.target !== 'daemon') {
            throw new Error('Expected the Channels connection save daemon declaration');
        }
        const accountLifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier(rpcHomes.get('server-client-action')!.id));
        publishClientActionAvailabilityFixture(accountLifetime.scope, normalized.manifest);
        onTestFinished(() => clearPluginAccountAvailabilityProjection(accountLifetime.scope));
        // Daemon Actions are intentionally not executable from the Account UI projection.
        expect(readPluginAccountAvailability(accountLifetime.scope).readAccountUiProjection()?.actionsById[
            buildQualifiedPluginContributionKey(identity)
        ]).toBeUndefined();
        const storage = getStorage();
        const previous = storage.getState();
        storage.setState(state => ({ ...state, settings: { ...state.settings,
            actionsSettingsV1: normalizeActionsSettingsV1({ v: 1,
                actions: { [formatQualifiedPluginActionId(identity)]: { approvalRequiredSurfaces: ['ui'] } },
            }),
        } }));
        const requestCurrentIntent = vi.fn(async ({ fingerprint }: Readonly<{ fingerprint: string }>) => ({
            status: 'approved' as const, fingerprint,
        }));
        const stoppedMachine = vi.fn<PluginSurfaceContributedActionTransport>(async () => {
            throw new Error('cold admission must not invoke the stopped Machine');
        });
        try {
            await expect(dispatchPluginSurfaceAction({
                admissionOnly: true,
                action: identity,
                input: { connectionId: 'connection-cold', expectedRevision: 1, enabled: true },
                actionAccountLifetime: accountLifetime,
                resolveContributedAction: () => null,
                requestCurrentIntent,
                contributedAction: { machineId: 'stopped-machine', serverId: accountLifetime.scope.serverId,
                    accountLifetime, execute: stoppedMachine },
            })).resolves.toEqual({ ok: true, result: { admitted: true } });
            expect(requestCurrentIntent).toHaveBeenCalledOnce();
            expect(stoppedMachine).not.toHaveBeenCalled();
            expect(daemonRpc).not.toHaveBeenCalled();
            await expect(dispatchPluginSurfaceAction({
                action: identity,
                input: { connectionId: 'connection-cold', expectedRevision: 1, enabled: true },
                actionAccountLifetime: accountLifetime,
                resolveContributedAction: () => null,
                contributedAction: { machineId: 'stopped-machine', serverId: accountLifetime.scope.serverId,
                    accountLifetime, execute: stoppedMachine },
            })).resolves.toMatchObject({ ok: false, reason: 'plugin_surface_action_projection_unavailable' });
            expect(stoppedMachine).not.toHaveBeenCalled();
        } finally {
            storage.setState(previous);
        }
    });

    it('validates reviewed daemon operands before presenting the exact input and dispatching', async () => {
        clientActionSchemasByQualifiedId.set('acme.releases/publish', { inputSchema: {
            type: 'object', properties: { skippedRequirements: { type: 'array', items: {
                type: 'object', properties: { label: { type: 'string' } }, required: ['label'], additionalProperties: false,
            } } }, required: ['skippedRequirements'], additionalProperties: false,
        } });
        const presented: unknown[] = [];
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true, result: { ok: true, result: { published: true } },
        }));
        const dispatch = (input: PluginUiJsonValueV1) => dispatchPluginSurfaceAction({
            action: { pluginId: 'acme.releases', localId: 'publish' }, input,
            resolveContributedAction: identity => PluginProjectedActionV2Schema.parse({
                ...resolveConfirmedDaemonTargetAction(identity),
                confirmation: { title: 'Publish?', inputFields: [{ path: 'skippedRequirements.[].label', title: 'Skipping' }] },
            }),
            requestCurrentIntent: async request => {
                presented.push(request.input);
                return { status: 'approved', fingerprint: request.fingerprint };
            },
            contributedAction: { machineId: 'machine-1', execute: contributed },
        });
        expect(await dispatch({ skippedRequirements: [{ label: 42 }] })).toMatchObject({ ok: false, reason: 'plugin_action_input_schema_invalid' });
        expect(presented).toEqual([]);
        expect(contributed).not.toHaveBeenCalled();
        const input = { skippedRequirements: [{ label: 'CI / Linux' }, { label: 'Required review' }] };
        expect(await dispatch(input)).toEqual({ ok: true, result: { published: true } });
        expect(presented).toEqual([input]);
        expect(contributed).toHaveBeenCalledOnce();
    });

    it('preserves the selected Machine and rejected publication field before asking for confirmation', async () => {
        const pluginId = 'acme.reviews';
        const localId = 'publish';
        clientActionSchemasByQualifiedId.set(`${pluginId}/${localId}`, { inputSchema: {
            type: 'object', properties: { publicationPlan: { type: 'object', properties: {
                entries: { type: 'array', items: { type: 'object', properties: {
                    snapshot: { type: 'object', properties: { fileLength: { type: 'integer' } }, required: ['fileLength'] },
                }, required: ['snapshot'] } },
            }, required: ['entries'] } }, required: ['publicationPlan'],
        } });
        const requestCurrentIntent = vi.fn(async ({ fingerprint }: Readonly<{ fingerprint: string }>) => ({
            status: 'approved' as const, fingerprint,
        }));
        const execute = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true, result: { ok: true, result: { published: true } },
        }));
        const dispatch = (input: PluginUiJsonValueV1) => dispatchPluginSurfaceAction({
            action: { pluginId, localId }, input,
            resolveContributedAction: identity => PluginProjectedActionV2Schema.parse({
                ...resolveConfirmedDaemonTargetAction(identity),
                confirmation: { title: 'Publish?', inputFields: [{ path: 'publicationPlan.entries', title: 'Comments' }] },
            }),
            requestCurrentIntent, contributedAction: { machineId: 'machine-old', execute },
        });
        const invalid = { publicationPlan: { entries: [{ snapshot: {} }] } };
        expect(await dispatch({ publicationPlan: { entries: [{ snapshot: { fileLength: 12 } }] } }))
            .toEqual({ ok: true, result: { published: true } });
        requestCurrentIntent.mockClear();
        execute.mockClear();
        expect(await dispatch(invalid)).toMatchObject({
            ok: false, code: 'plugin_action_input_schema_invalid',
            failureCause: { errorCode: 'plugin_action_input_schema_invalid', phase: 'action.input_validation' },
            details: { machineId: 'machine-old', issues: [{ path: ['publicationPlan', 'entries', 0, 'snapshot', 'fileLength'] }] },
            actionHandlerInvocation: 'notStarted',
        });
        expect(requestCurrentIntent).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
    });

    it('sends a waived dangerous Action without asking or manufacturing present-user intent', async () => {
        const storage = getStorage();
        const previous = storage.getState();
        storage.setState(state => ({ ...state, settings: { ...state.settings,
            actionsSettingsV1: normalizeActionsSettingsV1({ v: 1,
                approvalWaivedSurfaces: { 'acme.releases/actions/publish': ['ui'] },
            }),
        } }));
        try {
            const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
                supported: true, result: { ok: true, result: { published: true } },
            }));
            await expect(dispatchPluginSurfaceAction({
                action: { pluginId: 'acme.releases', localId: 'publish' }, input: { tag: 'v1' },
                resolveContributedAction: resolveConfirmedDaemonTargetAction,
                requestCurrentIntent: async () => ({ status: 'unavailable', code: 'no_present_user' }),
                contributedAction: { machineId: 'machine-1', execute: contributed },
            })).resolves.toEqual({ ok: true, result: { published: true } });
            expect(contributed.mock.calls[0]?.[1]).not.toHaveProperty('presentUserIntent');
        } finally {
            storage.setState(previous);
        }
    });
    it.each(['unchanged', 'policy', 'operands'] as const)('confirms locally before the daemon RPC and retains the admitted policy (changed: %s)', async change => {
        const storage = getStorage();
        const previous = storage.getState();
        const order: string[] = [];
        const requestCurrentIntent = vi.fn(async ({ fingerprint, input }: Readonly<{ fingerprint: string; input: unknown }>) => {
            order.push('confirm');
            // Coordination 2026-11-10 10:44: settings affect the next admission.
            if (change === 'policy') storage.setState(state => ({ settings: { ...state.settings,
                actionsSettingsV1: normalizeActionsSettingsV1({ v: 1,
                    actions: { 'acme.releases/actions/publish': { enabled: false } },
                }),
            } }));
            if (change === 'operands' && input && typeof input === 'object' && 'tag' in input) input.tag = 'v2';
            return { status: 'approved' as const, fingerprint };
        });
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => {
            order.push('transport');
            return { supported: true as const, result: { ok: true as const, result: { published: true } } };
        });

        try {
            const result = await dispatchPluginSurfaceAction({
                action: { pluginId: 'acme.releases', localId: 'publish' },
                input: { tag: 'v1' },
                resolveContributedAction: resolveConfirmedDaemonTargetAction,
                requestCurrentIntent,
                contributedAction: { machineId: 'machine-1', execute: contributed },
            });
            if (change === 'operands') {
                expect(result).toMatchObject({ ok: false, reason: 'plugin_action_current_intent_mismatch' });
                expect(contributed).not.toHaveBeenCalled();
                return;
            }
            expect(result).toEqual({ ok: true, result: { published: true } });

            expect(order).toEqual(['confirm', 'transport']);
            expect(requestCurrentIntent).toHaveBeenCalledWith(expect.objectContaining({
                action: expect.objectContaining({ pluginId: 'acme.releases', id: 'publish' }),
                invocationSurface: 'ui',
            }));
            expect(contributed).toHaveBeenCalledWith('machine-1', expect.objectContaining({
                qualifiedActionId: 'acme.releases/publish',
                executionSurface: 'ui',
                presentUserIntent: 'confirmed',
            }));
        } finally { storage.setState(previous); }
    });

    it('runs nothing and leaves nothing pending when the person cancels the local confirmation', async () => {
        const requestCurrentIntent = vi.fn(async () => ({
            status: 'rejected' as const,
            code: 'plugin_action_current_intent_rejected',
        }));
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>();
        const onDaemonActionOperationAdmitted = vi.fn();

        await expect(dispatchPluginSurfaceAction({
            action: { pluginId: 'acme.releases', localId: 'publish' },
            input: { tag: 'v1' },
            actionRequestId: 'request-cancelled',
            onDaemonActionOperationAdmitted,
            resolveContributedAction: (identity) => PluginProjectedActionV2Schema.parse({
                ...resolveConfirmedDaemonTargetAction(identity),
                operation: {
                    version: 1,
                    visibility: 'activity',
                    progress: 'indeterminate',
                    presentation: { onStart: 'activity' },
                },
            }),
            requestCurrentIntent,
            contributedAction: { machineId: 'machine-1', execute: contributed },
        })).resolves.toEqual({
            ok: false,
            code: 'denied',
            actionHandlerInvocation: 'notStarted',
            reason: 'plugin_action_current_intent_rejected',
            requestId: 'request-cancelled',
            effectAttempted: false,
        });

        expect(requestCurrentIntent).toHaveBeenCalledTimes(1);
        expect(contributed).not.toHaveBeenCalled();
        expect(onDaemonActionOperationAdmitted).not.toHaveBeenCalled();
    });

    it('sends a safe daemon Action without asking and without a present intent', async () => {
        const requestCurrentIntent = vi.fn();
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true as const,
            result: { ok: true as const, result: {} },
        }));

        await dispatchPluginSurfaceAction({
            action: { pluginId: 'acme.releases', localId: 'refresh' },
            input: {},
            requestCurrentIntent,
            contributedAction: { machineId: 'machine-1', execute: contributed },
        });

        expect(requestCurrentIntent).not.toHaveBeenCalled();
        expect(contributed.mock.calls[0]?.[1]).not.toHaveProperty('presentUserIntent');
    });

    it('asks locally for a safe daemon Action when the Ask-first Action setting requires approval', async () => {
        const storage = getStorage();
        const previous = storage.getState();
        storage.setState((state) => ({
            ...state,
            settings: {
                ...state.settings,
                actionsSettingsV1: normalizeActionsSettingsV1({
                    v: 1,
                    actions: { 'acme.releases/actions/refresh': { approvalRequiredSurfaces: ['ui'] } },
                }),
            },
        }));
        try {
            const requestCurrentIntent = vi.fn(async ({ fingerprint }: Readonly<{ fingerprint: string }>) => ({
                status: 'approved' as const,
                fingerprint,
            }));
            const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
                supported: true as const,
                result: { ok: true as const, result: {} },
            }));

            await dispatchPluginSurfaceAction({
                action: { pluginId: 'acme.releases', localId: 'refresh' },
                input: {},
                requestCurrentIntent,
                contributedAction: { machineId: 'machine-1', execute: contributed },
            });

            expect(requestCurrentIntent).toHaveBeenCalledTimes(1);
            expect(contributed).toHaveBeenCalledWith('machine-1', expect.objectContaining({
                presentUserIntent: 'confirmed',
            }));
        } finally {
            storage.setState(previous, true);
        }
    });
});

describe('mounted executeAction handler', () => {
    it('preserves omitted declarative input as absence and explicit null as null at the daemon boundary', async () => {
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true as const,
            result: { ok: true as const, result: { applied: true } },
        }));
        const api = createPluginSurfaceActionHostApi({
            surfaceContext: surfaceContext(),
            callerSourceCustody: TARGET_SOURCE_CUSTODY,
            callerBinding: mountedCallerBinding(),
            contributedAction: {
                machineId: 'machine-1',
                execute: contributed,
            },
        });

        await expect(api.handleRequest(
            executeActionRequest({ action: 'refresh-index' }),
        )).resolves.toEqual({ applied: true });
        const omitted = contributed.mock.calls[0]?.[1] as Readonly<Record<string, unknown>> | undefined;
        expect(omitted).toBeDefined();
        expect(Object.prototype.hasOwnProperty.call(omitted, 'input')).toBe(false);

        await expect(api.handleRequest(
            executeActionRequest({ action: 'refresh-index', input: null }),
        )).resolves.toEqual({ applied: true });
        const explicitNull = contributed.mock.calls[1]?.[1] as Readonly<Record<string, unknown>> | undefined;
        expect(explicitNull).toBeDefined();
        expect(Object.prototype.hasOwnProperty.call(explicitNull, 'input')).toBe(true);
        expect(explicitNull?.input).toBeNull();
    });

    it.each([
        TARGET_SOURCE_CUSTODY,
        { kind: 'bundled_first_party', packagedRuntime: { kind: 'cli_version_root', versionRootId: 'cli-current' } },
    ] satisfies PluginSourceCustodyV1[])('rehydrates the host-selected Account ref for a $kind caller while retaining Machine target custody', async (callerSourceCustody) => {
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true as const,
            result: { ok: true as const, result: { applied: true } },
        }));
        const createApi = (hostAction?: PluginSurfaceHostActionBinding) => createPluginSurfaceActionHostApi({
            ...(hostAction ? { hostAction } : {}),
            surfaceContext: surfaceContext(),
            callerSourceCustody,
            targetSourceCustody: TARGET_SOURCE_CUSTODY,
            callerBinding: { pluginId: CALLER_PLUGIN_ID, contributionLocalId: 'inspector-app',
                occurrenceId: `${CALLER_PLUGIN_ID}:current`, sourceCustody: callerSourceCustody },
            contributedAction: {
                machineId: 'machine-1',
                execute: contributed,
            },
        });
        const api = createApi();
        const targetedOperation = {
            point: { pointId: 'connection', protocol: { id: 'connection', version: 1 } },
            contributor: {
                pluginId: 'acme.reviewer',
                contributionId: 'github-connection',
                occurrenceId: 'contributor-generation-a',
                sourceCustody: CONTRIBUTOR_SOURCE_CUSTODY,
            },
            role: 'setup',
            action: { pluginId: 'acme.reviewer', localId: 'prepare-v1' },
        } as const;
        const account = {
            service: { pluginId: 'acme.github', localId: 'github' },
            accountId: 'account-a',
        } as const;
        const selectedActionInput = {
            kind: 'submitted' as const,
            action: targetedOperation.action,
            input: { repository: 'happier-dev/happier' },
            selection: {
                target: {
                    pluginId: CALLER_PLUGIN_ID,
                    sourceCustody: TARGET_SOURCE_CUSTODY,
                },
                point: targetedOperation.point,
                contributor: {
                    pluginId: targetedOperation.contributor.pluginId,
                    contributionId: targetedOperation.contributor.contributionId,
                    sourceCustody: targetedOperation.contributor.sourceCustody,
                },
            },
            connectedAccount: {
                kind: 'selected' as const,
                fieldPath: 'credentialRef',
                ref: account,
            },
            presentation: {
                connectedAccountLabel: 'Work account',
                machineDisplayName: 'Development Mac',
            },
        };

        await expect(api.handleRequest(
            executeActionRequest({ action: targetedOperation.action, input: { repository: 'happier-dev/happier' } }),
            { targetedOperation, selectedActionInput },
        )).resolves.toEqual({ applied: true });
        expect(contributed).toHaveBeenCalledWith('machine-1', expect.objectContaining({
            qualifiedActionId: 'acme.reviewer/prepare-v1',
            expectedContributorOccurrenceId: 'occurrence-acme.reviewer',
            input: {
                repository: 'happier-dev/happier',
                credentialRef: account,
            },
        }));

        await expect(api.handleRequest(
            executeActionRequest({ action: { pluginId: 'acme.reviewer', localId: 'other-v1' }, input: {} }),
            { targetedOperation, selectedActionInput },
        )).resolves.toEqual({
            code: 'invalid_payload',
            diagnostics: ['plugin_surface_targeted_selection_invalid'],
        });

        // The selected target contributor can be relayed only through an
        // Action owned by this exact mounted target. An arbitrary provider
        // Action cannot borrow the carrier.
        await expect(api.handleRequest(
            executeActionRequest({
                action: { pluginId: CALLER_PLUGIN_ID, localId: 'connection/create' },
                input: { providerSetupInput: { repository: 'happier-dev/happier' } },
            }),
            { targetedOperation, selectedActionInput },
        )).resolves.toEqual({ applied: true });
        expect(contributed).toHaveBeenLastCalledWith('machine-1', expect.objectContaining({
            qualifiedActionId: `${CALLER_PLUGIN_ID}/connection/create`,
            input: { providerSetupInput: { repository: 'happier-dev/happier' } },
            selectedActionInputCarrier: {
                operation: targetedOperation,
                result: selectedActionInput,
            },
        }));

        // A page set to a Machine names it as the target of every Action. Its
        // own Machine still receives the carrier; another one has no channel for it.
        for (const [machineId, outcome] of [
            ['machine-1', { applied: true }],
            ['machine-2', {
                code: 'unsupported_method',
                actionHandlerInvocation: 'notStarted',
                diagnostics: ['plugin_surface_targeted_selection_relay_unsupported'],
            }],
        ] as const) {
            await expect(createApi({
                execute: vi.fn(async () => ({ ok: false as const, errorCode: 'unexpected', error: 'unexpected' })),
                context: { externalActionTarget: { kind: 'machine', machineId } },
            }).handleRequest(
                executeActionRequest({ action: { pluginId: CALLER_PLUGIN_ID, localId: 'connection/create' }, input: {} }),
                { targetedOperation, selectedActionInput },
            )).resolves.toEqual(outcome);
        }
        expect(contributed).toHaveBeenLastCalledWith('machine-1', expect.objectContaining({
            selectedActionInputCarrier: { operation: targetedOperation, result: selectedActionInput },
        }));

        await expect(api.handleRequest(
            executeActionRequest({ action: targetedOperation.action, input: { repository: 'tampered' } }),
            { targetedOperation, selectedActionInput },
        )).resolves.toEqual({
            code: 'invalid_payload',
            diagnostics: ['plugin_surface_targeted_selection_invalid'],
        });
        // Neither an unrelated Machine generation nor the Account caller's
        // own custody may stand in for the admitted target-operation source.
        for (const sourceCustody of [
            { kind: 'development', registeredRootId: 'other-machine-root' },
            ...(callerSourceCustody.kind === 'bundled_first_party' ? [callerSourceCustody] : []),
        ] satisfies PluginSourceCustodyV1[]) {
            await expect(api.handleRequest(
                executeActionRequest({ action: { pluginId: CALLER_PLUGIN_ID, localId: 'connection/create' }, input: {} }),
                { targetedOperation, selectedActionInput: { ...selectedActionInput,
                    selection: { ...selectedActionInput.selection, target: { pluginId: CALLER_PLUGIN_ID, sourceCustody } } } },
            )).resolves.toEqual({ code: 'invalid_payload', diagnostics: ['plugin_surface_targeted_selection_invalid'] });
        }
        expect(contributed).toHaveBeenLastCalledWith('machine-1', expect.objectContaining({
            invocation: { kind: 'mountedPluginSurface', mountedBinding: expect.objectContaining({ sourceCustody: callerSourceCustody }) },
        }));
        expect(contributed).toHaveBeenCalledTimes(3);
    });

    it('rejects a payload that carries no canonical action reference', async () => {
        const api = createPluginSurfaceActionHostApi({
            surfaceContext: surfaceContext(),
            hostAction: { execute: vi.fn(async () => ({ ok: true as const, result: {} })) },
        });

        await expect(api.handleRequest(executeActionRequest({ input: {} }))).resolves.toEqual({
            code: 'invalid_payload',
            diagnostics: ['plugin_surface_action_payload_invalid'],
        });
    });

    // The predecessor `actionId` spelling is retired, not aliased: no released tag
    // and no `remote-dev` revision ships `packages/protocol/src/plugins/**`, so no
    // reachable client can send it.
    it('does not resurrect the predecessor actionId spelling', async () => {
        const execute = vi.fn(async () => ({ ok: true as const, result: {} }));
        const api = createPluginSurfaceActionHostApi({
            surfaceContext: surfaceContext(),
            hostAction: { execute },
        });

        await expect(api.handleRequest(executeActionRequest({
            actionId: HOST_ACTION_ID,
            input: {},
        }))).resolves.toEqual({
            code: 'invalid_payload',
            diagnostics: ['plugin_surface_action_payload_invalid'],
        });
        expect(execute).not.toHaveBeenCalled();
    });

    it('rejects a structured action reference with fields outside the Protocol request contract', async () => {
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true as const,
            result: { ok: true as const, result: { shouldNotRun: true } },
        }));
        const api = createPluginSurfaceActionHostApi({
            surfaceContext: surfaceContext(),
            callerBinding: mountedCallerBinding(),
            contributedAction: {
                machineId: 'machine-1',
                execute: contributed,
            },
        });

        await expect(api.handleRequest(executeActionRequest({
            action: {
                pluginId: 'acme.reviewer',
                localId: 'refresh-index',
                unexpected: true,
            },
            input: {},
        }))).resolves.toEqual({
            code: 'invalid_payload',
            diagnostics: ['plugin_surface_action_payload_invalid'],
        });
        expect(contributed).not.toHaveBeenCalled();
    });

    it('host-stamps the mounted plugin rather than trusting the request payload', async () => {
        const execute = vi.fn(async () => ({ ok: true as const, result: {} }));
        const api = createPluginSurfaceActionHostApi({
            surfaceContext: surfaceContext('acme.other-app-surface'),
            callerBinding: mountedCallerBinding({ pluginId: 'acme.other-app-surface' }),
            hostAction: { execute },
        });

        await expect(api.handleRequest({
            ...executeActionRequest({ action: HOST_ACTION_ID, input: { pluginId: CALLER_PLUGIN_ID } }),
            surface: surfaceContext('acme.other-app-surface'),
        })).resolves.toEqual({});
        expect(execute).toHaveBeenCalledWith(HOST_ACTION_ID, { pluginId: CALLER_PLUGIN_ID }, {
            actionRequestId: 'request-1',
            surface: 'plugin',
            authority: 'account_automation',
            actionCaller: {
                kind: 'plugin',
                pluginId: 'acme.other-app-surface',
                contributionLocalId: 'inspector-app',
                occurrenceId: 'acme.other-app-surface:current',
                materialization: {
                    pluginId: 'acme.other-app-surface',
                    machineId: 'machine-1',
                    materializationId: 'materialization-inspector-current',
                },
            },
        });
    });

    it('forwards caller cancellation through the mounted handler before dispatching', async () => {
        const cancellation = new AbortController();
        cancellation.abort();
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true as const,
            result: { ok: true as const, result: { shouldNotReachDaemon: true } },
        }));
        const api = createPluginSurfaceActionHostApi({
            surfaceContext: surfaceContext(),
            contributedAction: {
                machineId: 'machine-cancel',
                execute: contributed,
            },
        });

        await expect(Promise.resolve(api.handleRequest(
            executeActionRequest({ action: 'refresh-index', input: {} }),
            { signal: cancellation.signal },
        ))).resolves.toEqual({
            code: 'unavailable',
            diagnostics: ['plugin_ui_invocation_aborted'],
        });
        expect(contributed).not.toHaveBeenCalled();
    });
});
