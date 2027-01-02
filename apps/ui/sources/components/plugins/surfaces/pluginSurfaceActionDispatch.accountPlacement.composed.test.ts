import {
    CALLER_PLUGIN_ID,
    CLIENT_ACTION_ARTIFACT_GRAPH,
    CLIENT_ACTION_HOST_ORIGIN,
    CLIENT_ACTION_ORIGIN,
    CLIENT_ACTION_TARGET,
    EMPTY_PLUGIN_UI_PROJECTION,
    TARGET_SOURCE_CUSTODY,
    accountBrowserRelay,
    answerActionSchemasRead,
    clearPluginAccountAvailabilityProjection,
    clientAccountLifetime,
    clientActionExecutionOrigin,
    clientActionSchemasByQualifiedId,
    createActionExecutorBoundaryFixture,
    createBoundPluginSurfaceController,
    createCanonicalPluginReactNativeHostApiAdapter,
    createClientActionActivation,
    createClientTargetAction,
    createCurrentUiContextVoiceToolPort,
    createPluginActionInputSelectionFactsPublication,
    createPluginSurfaceActionHostApi,
    createPluginSurfaceContextFixture,
    daemonRpc,
    dispatchPluginResolvedSemanticCommand,
    dispatchPluginSurfaceAction,
    dispatchPluginSurfaceActionImpl,
    executeActionRequest,
    executeCurrentUiContextContributedAction,
    getStorage,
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
    resolveProjectedPluginUiClientExecutables,
    resolveReasonCopy,
    resolveServerProfileScopeIdForIdentifier,
    rpcHomes,
    setActiveServer,
    surfaceContext,
    useBoundPluginSurfaceController,
} from '@/dev/testkit/fixtures/pluginSurfaceActionDispatch';

import { applyAccountSettingsSavedSecretMutation } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { usePluginMachineExecutionOriginSelection } from '@/sync/domains/machines/administration/usePluginExecutionOriginSelection';
import {
    describe,
    expect,
    it,
    onTestFinished,
    vi,
} from 'vitest';
import { act } from 'react-test-renderer';
import * as React from 'react';
import { renderHook, renderScreen } from '@/dev/testkit';
import type { AppShellPluginUiProjectionValue, AppShellClientExecutableActivationState,
} from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DATABASE_PLUGIN_ID_V1, databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import {
    PluginError,
    isPluginError,
    definePlugin,
    type JsonValue,
} from '@happier-dev/plugin-sdk';
import { defineContributionProtocol } from '@happier-dev/plugin-sdk/contributions';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE, pluginActionRequiresPresentUserIntent } from '@happier-dev/protocol/plugins/actions/invocation';
import {
    buildQualifiedPluginContributionKey} from '@happier-dev/protocol/plugins/contribution-key';
import {
    formatQualifiedPluginActionId, parseQualifiedPluginActionId} from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import {
    DaemonPluginStructuredMessageActionExecuteRequestSchema} from '@happier-dev/protocol/plugins/actions/daemonInvocationV1';
import {
    PluginProjectionInstalledPackageV2Schema,
    PluginProjectionV2Schema,
    PluginProjectedActionV2Schema,
    type PluginProjectedActionV2,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import {
    normalizeActionsSettingsV1} from '@happier-dev/protocol/actions/actionSettings';
import { type ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import {
    type PluginContributionIdentityV1} from '@happier-dev/protocol/plugins/contribution-identity';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { PluginUiArtifactsManifestEntryV2Schema, PluginUiJsonValueV1Schema, PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import type { PluginReactNativeExecutableExport } from '@/components/plugins/reactNative/loader';
import { createPluginUiProjectedActionResolver, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import type { DispatchPluginSurfaceActionInput, PluginSurfaceContributedActionTransport, PluginSurfaceHostActionExecute } from './pluginSurfaceActionDispatch';
import type { PluginPage } from '@/components/plugins/pages/pluginPages';
import { isPluginSurfaceMachineConnectionPending } from '@/components/plugins/shared/pluginSurfaceInteractionAvailability';
import { ActionExecuteFailureSchema, ActionFailureCauseV1Schema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ReviewCommentV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import { SessionTargetV1ProtocolSchema } from '@happier-dev/protocol/actions/sessionTargetV1';
import { manifest as authoredAccountManifest } from '../../../../../../packages/plugin-sdk/fixtures/account-actions/src/accountRuntime';
import { buildV2PluginProjectionById } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import { testAccountActionCustody } from '../../../../../cli/src/rpc/handlers/externalAction.testkit';

const { observePluginSurfaceActionRead } = await import('./pluginSurfaceActionReadObservation');

const { dispatchPluginPageHeaderAction: dispatchPluginAppPageHeaderAction } = await import('@/components/plugins/pages/pluginPageHeaderActions');

/** The daemon entry plus the files Design declares as its own, such as its translations. */
async function designDaemonFiles(manifest: Parameters<typeof ingestPluginManifestV2>[0]) {
    const { readFile } = await import('node:fs/promises');
    const normalized = ingestPluginManifestV2(manifest);
    if (!normalized.ok) throw new Error('Expected the authored Design manifest to ingest');
    const files: Record<string, string | Uint8Array> = { '.happier-plugin-build/daemon.js': 'export function activate() {}' };
    for (const resource of normalized.manifest.contributes.resources) {
        if ('path' in resource && typeof resource.path === 'string') files[resource.path] =
            await readFile(new URL(`../../../../../../packages/plugins/design/${resource.path}`, import.meta.url));
    }
    return files;
}

async function installDispatcherAccountActionRelay(
    machineId: string,
    receive: (request: import('@happier-dev/protocol/actions/actionInvokeInput').ActionInvokeInput, machineId: string,
        signedTarget: import('@happier-dev/protocol/actions/externalActionApi').ExternalActionTargetV1) =>
        ReturnType<typeof dispatchPluginSurfaceAction>,
) {
    const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const { ACTION_INVOKE_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
    const { ActionInvokeInputSchema } = await import('@happier-dev/protocol/actions/actionInvokeInput');
    const home = rpcHomes.get('server-client-action')!;
    const targets: string[] = [];
    const relay = await createExternalActionAccountHttpBoundary({
        serverUrl: home.serverUrl, serverIdentityId: 'srv_client_action', accountId: home.accountId,
        machineId, actionId: ACTION_INVOKE_ACTION_ID_V1, tokenEpoch: 0,
        execute: async (value, { target, invocation, authorization }) => {
            expect(invocation.surface).toBe('ui');
            targets.push(target.machineId);
            // The HTTP receiver stands in for the installed daemon's Account handler.
            // The handler still enters the real dispatcher for its nested Action.
            const result = await receive(ActionInvokeInputSchema.parse(value), target.machineId, authorization.binding.target);
            if (!result.ok) throw new Error(`Receiver fixture could not dispatch the Account Action: ${result.reason}`);
            return result.result;
        },
    });
    network.setHttpResponder(async (url, init) => {
        const endpoint = new URL(String(url));
        return await relay.handle(endpoint, init) ?? createEmptyAccountBootstrapHttpResponse(endpoint.pathname, init);
    });
    return targets;
}

describe('Account Action placement through the executable dispatcher', () => {
    it('opens an exact Triage pull request and can retain and remove its Session link with zero Machines', async () => {
        const { executeContributedActionAtRuntimeHost } = await import('./accountActionPlacement');
        const { TRIAGE_PLUGIN } = await import('../../../../../../packages/plugins/triage/src/definition');
        const { TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, TriageResolveResourceActionResultV1Schema } =
            await import('../../../../../../packages/plugins/triage/src/actions/resolveResourceProtocol');
        const { TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1, TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1,
            TriageReadSourceSessionLinksResultV1Schema } = await import('../../../../../../packages/plugins/triage/src/actions/sessionLinksProtocol');
        const { TRIAGE_UNLINK_ENTRY_FROM_SESSION_ACTION_LOCAL_ID_V1 } = await import('../../../../../../packages/plugins/triage/src/actions/entrySessionProtocol');
        const { createTriagePullRequestReviewActionTestkit } = await import('../../../../../../packages/plugins/triage/src/sessions/testkit/entrySessionTestkit.test-support');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const normalized = ingestPluginManifestV2(JSON.parse(JSON.stringify(TRIAGE_PLUGIN.manifest)));
        if (!normalized.ok) throw new Error(JSON.stringify(normalized.diagnostics));
        const source = await createTriagePullRequestReviewActionTestkit({ manualCheckout: {} });
        const lifetime = clientAccountLifetime();
        const previous = getStorage().getState();
        const signal = new AbortController().signal;
        const context = { serverId: lifetime.scope.serverId, runtimeAccountId: lifetime.scope.accountId,
            surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
        const dispatch = async (localId: string, input: JsonValue): Promise<unknown> => {
            const declaration = normalized.manifest.contributes.actions.find(action => action.id === localId);
            if (declaration?.execution.target !== 'account') throw new Error('Expected the Triage Account Action');
            return await executeContributedActionAtRuntimeHost({ accountScope: lifetime.scope,
                action: { pluginId: normalized.manifest.id, localId }, execution: declaration.execution, input, context, signal,
                executeLocal: () => source.invoke(localId, input, { surface: 'ui', signal }),
            });
        };
        accountBrowserRelay.enabled = true;
        try {
            await publishMachineInventoryForTest(lifetime.scope, []);
            const opened = dispatch(TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, {
                v: 1, resource: { kind: 'pullRequest', url: 'https://github.com/example/repository/pull/17' },
            });
            await expect(opened).resolves.toMatchObject({ kind: 'resolved', entryRef: { entryId: '17' } });
            const resolved = TriageResolveResourceActionResultV1Schema.parse(await opened);
            if (resolved.kind !== 'resolved') throw new Error('Expected the exact pull request');
            const sessionId = source.savedInput.sessionId;
            const link = { v: 1, sessionId, entryRef: resolved.entryRef, sourceInstanceId: resolved.sourceInstance.sourceInstanceId };
            await expect(dispatch(TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1, {
                ...link, display: { locator: resolved.locator, scopeLabel: 'example/repository' },
            })).resolves.toMatchObject({ status: 'linked' });
            const readLinks = async () => TriageReadSourceSessionLinksResultV1Schema.parse(
                await dispatch(TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1, { v: 1, sessionId }));
            expect((await readLinks()).links).toMatchObject([{ entryRef: resolved.entryRef, sessionId }]);
            await expect(dispatch(TRIAGE_UNLINK_ENTRY_FROM_SESSION_ACTION_LOCAL_ID_V1, link)).resolves.toMatchObject({ status: 'unlinked' });
            expect((await readLinks()).links).toEqual([]);
        } finally {
            accountBrowserRelay.enabled = false;
            lifetime.retire();
            getStorage().setState({ machines: previous.machines, machineListByServerId: previous.machineListByServerId,
                machineListStatusByServerId: previous.machineListStatusByServerId });
        }
    });

    it('lists the selected GitHub Account repositories in a browser with zero Machines', async () => {
        const { executeContributedActionAtRuntimeHost } = await import('./accountActionPlacement');
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/scm-github/src/manifest');
        const { GITHUB_TRIAGE_ACTION_IDS_V1 } = await import('../../../../../../packages/plugins/scm-github/src/triage/contribution');
        const { GITHUB_CONNECTED_ACCOUNT_PURPOSE } = await import('../../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts');
        const { buildGithubTriageAccountDraft } = await import('../../../../../../packages/plugins/scm-github/src/triage/configuration');
        const { listGithubTriageScopeUnits } = await import('../../../../../../packages/plugins/scm-github/src/triage/operations');
        const { createStubGithubTransport, GITHUB_TEST_ACCOUNT } = await import('../../../../../../packages/plugins/scm-github/src/triage/testkit/githubTriage.test-support');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const lifetime = clientAccountLifetime();
        const previous = getStorage().getState();
        const normalized = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!normalized.ok) throw new Error('GitHub manifest must ingest');
        const localId = GITHUB_TRIAGE_ACTION_IDS_V1.listScopeUnits;
        const declaration = normalized.manifest.contributes.actions.find(action => action.id === localId);
        if (declaration?.execution.target !== 'account') throw new Error('Expected the GitHub Account repository picker');
        const draft = buildGithubTriageAccountDraft({ purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: GITHUB_TEST_ACCOUNT },
            { v: 1, displayLabel: 'GitHub fixture' });
        if (!draft) throw new Error('Expected a valid GitHub Account draft');
        const query = 'repo:org/app';
        const input = { v: 1, draft, query };
        const github = createStubGithubTransport({ respond: request => {
            const url = new URL(request.url);
            if (url.pathname !== '/search/repositories' || url.searchParams.get('q') !== query) return undefined;
            return { status: 200, body: { total_count: 1, incomplete_results: false, items: [{ id: 11, full_name: 'org/app' }] } };
        } });
        accountBrowserRelay.enabled = true;
        try {
            await publishMachineInventoryForTest(lifetime.scope, []);
            await expect(executeContributedActionAtRuntimeHost({ accountScope: lifetime.scope,
                action: { pluginId: PLUGIN_MANIFEST.id, localId }, execution: declaration.execution, input,
                context: { serverId: lifetime.scope.serverId, runtimeAccountId: lifetime.scope.accountId,
                    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } },
                signal: new AbortController().signal, executeLocal: () => listGithubTriageScopeUnits(input, github.context),
            })).resolves.toMatchObject({ kind: 'page', status: 'complete',
                units: [{ id: 'org/app', label: 'org/app', collisionScope: 'github:11' }] });
        } finally {
            accountBrowserRelay.enabled = false;
            lifetime.retire();
            getStorage().setState({ machines: previous.machines, machineListByServerId: previous.machineListByServerId,
                machineListStatusByServerId: previous.machineListStatusByServerId });
        }
    });

    it('reports the existing no-computer reason for GitHub job logs in a browser', async () => {
        const { executeContributedActionAtRuntimeHost } = await import('./accountActionPlacement');
        const { createFetchPluginHttpRuntime } = await import('@happier-dev/cli-common/plugins/http');
        const { createPluginHttpFixture } = await import('@happier-dev/plugin-sdk/testing');
        const { createForgeCiAdapterV1 } = await import('../../../../../../packages/forge-ci/src/runtime/adapter');
        const { GITHUB_CI_ACTION_REFS_V1 } = await import('../../../../../../packages/plugins/scm-github/src/ui/actions/model');
        const { t } = await import('@/text');
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/scm-github/src/manifest');
        const { GITHUB_CI_ACTION_IDS_V1 } = await import('../../../../../../packages/plugins/scm-github/src/actions/actionIds');
        const { createStubGithubTransport, createTestGithubApiClient } =
            await import('../../../../../../packages/plugins/scm-github/src/triage/testkit/githubTriage.test-support');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const lifetime = clientAccountLifetime();
        const previous = getStorage().getState();
        const normalized = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!normalized.ok) throw new Error('GitHub manifest must ingest');
        const localId = GITHUB_CI_ACTION_IDS_V1.readJobLog;
        const declaration = normalized.manifest.contributes.actions.find(action => action.id === localId);
        if (declaration?.execution.target !== 'account') throw new Error('Expected the GitHub Account log reader');
        const logUrl = 'https://api.github.com/repos/octo-org/example-app/actions/jobs/91/logs';
        const fetchLog = vi.fn(async (url: string, init?: RequestInit) => {
            if (url !== logUrl) throw new Error('Unexpected GitHub request');
            if (init?.redirect === 'follow') throw new TypeError('Failed to fetch');
            expect(init?.redirect).toBe('manual');
            return Object.defineProperties(new Response(null), {
                status: { value: 0 }, type: { value: 'opaqueredirect' },
            });
        });
        const transport = createStubGithubTransport({ respond: () => undefined });
        const http = createFetchPluginHttpRuntime(fetchLog);
        const client = await createTestGithubApiClient({ ...transport, context: { ...transport.context,
            services: { ...transport.context.services, http: createPluginHttpFixture({ request: http.request }) },
        } });
        accountBrowserRelay.enabled = true;
        try {
            await publishMachineInventoryForTest(lifetime.scope, []);
            const invoke = async () => executeContributedActionAtRuntimeHost({ accountScope: lifetime.scope,
                action: { pluginId: PLUGIN_MANIFEST.id, localId }, execution: declaration.execution, input: {},
                context: { serverId: lifetime.scope.serverId, runtimeAccountId: lifetime.scope.accountId,
                    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } },
                signal: new AbortController().signal, definition: undefined,
                executeLocal: () => client.requestMedia({ url: logUrl, media: 'json' }),
            });
            await expect(invoke()).rejects.toMatchObject({
                code: 'target_unavailable', details: { diagnostic: { reason: 'own_reachable_machine_absent' } },
            });
            const adapter = createForgeCiAdapterV1({ actionRefs: GITHUB_CI_ACTION_REFS_V1, invoke });
            await expect(adapter.readJobLog({
                repository: { kind: 'github', deployment: 'https://github.com', repository: 'octo-org/example-app' },
                runId: '81', jobId: '91', selection: { kind: 'all' },
            })).resolves.toMatchObject({
                kind: 'unavailable', failure: { code: 'target_unavailable', detail: t('pluginRuntime.machineTargetUnavailable') },
            });
            expect(fetchLog).not.toHaveBeenCalled();
        } finally {
            accountBrowserRelay.enabled = false;
            lifetime.retire();
            getStorage().setState({ machines: previous.machines, machineListByServerId: previous.machineListByServerId,
                machineListStatusByServerId: previous.machineListStatusByServerId });
        }
    });

    it('opens the Growth Sites and Keywords lists in a browser Account with zero Machines', async () => {
        const { executeContributedActionAtRuntimeHost } = await import('./accountActionPlacement');
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/seo/src/manifest');
        const { SEO_ACTION_IDS } = await import('../../../../../../packages/plugins/seo/src/seoActionIds');
        const { listSites } = await import('../../../../../../packages/plugins/seo/src/sites');
        const { listKeywords } = await import('../../../../../../packages/plugins/seo/src/keywords');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const lifetime = clientAccountLifetime();
        const previous = getStorage().getState();
        const normalized = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!normalized.ok) throw new Error('SEO manifest must ingest');
        const signal = new AbortController().signal;
        // Supply empty Home collections at the storage boundary. The shipped handlers
        // still read those collections and produce the ordinary paged results.
        const handlerContext = { signal, services: { storage: { account: {
            collection: () => ({ query: async () => ({ rows: [], nextCursor: null }) }),
        } } } } as unknown as Parameters<typeof listSites>[1];
        accountBrowserRelay.enabled = true;
        try {
            await publishMachineInventoryForTest(lifetime.scope, []);
            for (const [localId, read] of [[SEO_ACTION_IDS.sitesList, listSites],
                [SEO_ACTION_IDS.keywordsList, listKeywords]] as const) {
                const declaration = normalized.manifest.contributes.actions.find(action => action.id === localId);
                if (declaration?.execution.target !== 'account') throw new Error('Expected an Account Growth read');
                await expect(executeContributedActionAtRuntimeHost({ accountScope: lifetime.scope,
                    action: { pluginId: PLUGIN_MANIFEST.id, localId }, execution: declaration.execution, input: {},
                    context: { serverId: lifetime.scope.serverId, runtimeAccountId: lifetime.scope.accountId,
                        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } },
                    signal, executeLocal: () => read({}, handlerContext),
                })).resolves.toEqual({ items: [], nextCursor: null });
            }
        } finally {
            accountBrowserRelay.enabled = false;
            lifetime.retire();
            getStorage().setState({ machines: previous.machines, machineListByServerId: previous.machineListByServerId,
                machineListStatusByServerId: previous.machineListStatusByServerId });
        }
    });

    it('reads and persists the Triage Action catalog in a browser Account with zero Machines', async () => {
        const { executeContributedActionAtRuntimeHost } = await import('./accountActionPlacement');
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/triage/src/manifest');
        const { readTriageActionsForSurface, administerTriageAction } =
            await import('../../../../../../packages/plugins/triage/src/actions/actionsCatalog');
        const { TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1: readId, TRIAGE_ADMINISTER_ACTION_ACTION_LOCAL_ID_V1: saveId,
            TriageAdministerActionInputV1Schema } = await import('../../../../../../packages/plugins/triage/src/actions/actionsCatalogProtocol');
        const { TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1 } = await import('../../../../../../packages/plugins/triage/src/settings/actions');
        const { createTestkitAccountKv } = await import('../../../../../../packages/plugins/triage/src/settings/testkit/accountKv.test-support');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const lifetime = clientAccountLifetime();
        const previous = getStorage().getState();
        const normalized = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!normalized.ok) throw new Error('Triage manifest must ingest');
        const kv = createTestkitAccountKv();
        const catalog = kv.catalog(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1);
        const execute = (localId: string, input: unknown, executeLocal: () => unknown) => {
            const declaration = normalized.manifest.contributes.actions.find(action => action.id === localId);
            if (declaration?.execution.target !== 'account') throw new Error('Expected a portable Triage catalog');
            return executeContributedActionAtRuntimeHost({ accountScope: lifetime.scope,
                action: { pluginId: PLUGIN_MANIFEST.id, localId }, execution: declaration.execution, input,
                context: { serverId: lifetime.scope.serverId, runtimeAccountId: lifetime.scope.accountId,
                    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } },
                signal: new AbortController().signal, executeLocal,
            });
        };
        const read = () => execute(readId, { v: 1 }, () => readTriageActionsForSurface({ v: 1 }, { catalog }));
        const draft = TriageAdministerActionInputV1Schema.parse({ v: 1, kind: 'create', expectedRevision: 'absent',
            label: 'Disposable review', enabled: true, appliesTo: ['pullRequest'], profileId: null, workspaceMode: 'pull_request',
            target: { kind: 'reviewStart', promptInvocationId: 'review-prompt' },
        });
        accountBrowserRelay.enabled = true;
        try {
            await publishMachineInventoryForTest(lifetime.scope, []);
            await expect(read()).resolves.toMatchObject({ availability: 'absent', revision: 'absent' });
            await expect(execute(saveId, draft, () => administerTriageAction(draft, {
                catalog, mintActionId: () => 'disposable-review',
            }))).resolves.toMatchObject({ status: 'applied' });
            await expect(read()).resolves.toMatchObject({ availability: 'parsed', actions: expect.arrayContaining([
                expect.objectContaining({ label: 'Disposable review' }),
            ]) });
        } finally {
            accountBrowserRelay.enabled = false;
            lifetime.retire();
            getStorage().setState({ machines: previous.machines, machineListByServerId: previous.machineListByServerId,
                machineListStatusByServerId: previous.machineListStatusByServerId });
        }
    });

    it('opens native Review proposals across the strict plugin result boundary', async () => {
        const comment = ReviewCommentV1Schema.parse({
            v: 1, id: 'proposal-1', accountId: 'account-1', projectId: undefined,
            workspace: { machineId: 'machine-1', path: '/repo' }, sessionId: 'session-1',
            anchor: { kind: 'file', filePath: 'src/gateway.ts' }, snapshot: { kind: 'none', capturedAt: 1 },
            body: 'Proposed reply', bodyVersion: 1, edits: [], author: { kind: 'user', userId: 'account-1' },
            state: 'proposed', flags: {}, dispositions: {}, threadId: 'proposal-1', transitions: [],
            createdAt: 1, updatedAt: 1, serverRevision: 1,
        });
        // Substitute only the Reviews HTTP port; Action parsing, dispatch and both host envelopes remain real.
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            reviewCommentAction: async () => ({ items: [comment], cursor: null }),
        }));
        const api = createPluginSurfaceActionHostApi({ surfaceContext: surfaceContext(),
            callerBinding: mountedCallerBinding(),
            hostAction: { execute: executor.execute, context: { serverId: 'home-1', runtimeAccountId: 'account-1' } },
        });
        try {
            const { settlePluginSurfaceHostApiRequest } = await import('./createPluginSurfaceHostApi');
            const invocation = executeActionRequest({ action: 'reviews.comments.list', input: { sessionId: 'session-1' } });
            const result = await settlePluginSurfaceHostApiRequest(invocation, () => api.handleRequest(invocation));
            expect(result).toMatchObject({ kind: 'result', payload: { cursor: null,
                items: [{ id: comment.id, body: comment.body, snapshot: comment.snapshot }] } });
        } finally { api.dispose?.(); }
    });
    it('retains an entered Account read across an equivalent declaration publication', async () => {
        const accountLifetime = clientAccountLifetime();
        let enter!: () => void;
        const entered = new Promise<void>(resolve => { enter = resolve; });
        let release!: () => void;
        const blocked = new Promise<void>(resolve => { release = resolve; });
        const activation = createClientActionActivation({ pluginId: 'acme.external-account-reader', accountPlacement: true, accountLifetime,
            accountHandler: async (_value, context) => {
                enter();
                await blocked;
                // This reads the same currentness fence as Account storage,
                // through the real public services facade and nested dispatcher.
                try { return await context.services.actions.execute('wait', {}); }
                catch (error) { if (isPluginError(error)) return { code: error.code }; throw error; }
            } });
        let currentAction = activation.action;
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const executor = createActionExecutor(createActionExecutorBoundaryFixture({}));
            const pending = dispatchPluginSurfaceAction({
                action: { pluginId: activation.action.pluginId, localId: activation.action.id }, input: {}, clientAction: {},
                pluginUiProjection: activation.projection,
                resolveContributedAction: identity => resolveExactClientAction(currentAction)(identity),
                hostAction: { execute: executor.execute, context: {
                    serverId: accountLifetime.scope.serverId, runtimeAccountId: accountLifetime.scope.accountId,
                } },
            });
            await entered;
            currentAction = { ...activation.action };
            release();
            // The host Action still receives and validates its own input.
            await expect(pending).resolves.toMatchObject({ ok: true, result: { code: 'invalid_parameters' } });
        } finally { release(); await activation.composition.unload(); accountLifetime.retire(); }
    });

    it.each(['account', 'client'] as const)('collects and validates omitted %s Action input while daemon execution is unavailable', async target => {
        const accountLifetime = clientAccountLifetime();
        await publishManageMachine(accountLifetime.scope);
        const activation = createClientActionActivation({ accountPlacement: target === 'account', invokingUi: true, accountLifetime,
            inputHints: { fields: [{ path: 'name', title: 'Name', widget: 'text', required: true }] },
            inputSchema: { type: 'object', properties: { name: { type: 'string', minLength: 1 } }, required: ['name'], additionalProperties: false },
            ...(target === 'account' ? { accountHandler: async value => value } : { handler: async value => value }),
        });
        await activation.composition.unload();
        await activation.composition.reconcile([activation.activation]);
        const { Modal } = await import('@/modal');
        type Form = import('@/components/plugins/actions/pluginContributedActionController').PluginContributedActionSelectionForm;
        let form: Form | undefined;
        const show = vi.spyOn(Modal, 'show').mockImplementation(config => {
            form = (config.props as Readonly<{ form: Form }>).form;
            return 'placement-aware-action-input';
        });
        const hide = vi.spyOn(Modal, 'hide').mockImplementation(() => {});
        const hook = await renderHook(() => useBoundPluginSurfaceController({ facts: {
            pluginId: CALLER_PLUGIN_ID, contributionId: 'panel', surfaceId: 'placement-aware-form',
            placement: 'appSurface', platform: 'web', channel: 'internal',
            machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId,
            serverId: accountLifetime.scope.serverId, occurrenceId: 'requester-current',
            executionOrigin: CLIENT_ACTION_ORIGIN,
            accountLifetime, actionInputSelectionFactsKey: createPluginActionInputSelectionFactsPublication().publish({ targetPluginId: CALLER_PLUGIN_ID }),
            interactionEnabled: true, daemonInteractionEnabled: false,
            pluginUiProjection: activation.projection, pluginProjectionById: buildV2PluginProjectionById(activation.projection),
            resolveContributedAction: resolveExactClientAction(activation.action),
        } }));
        try {
            const pending = hook.getCurrent().dispatchAction({ pluginId: CALLER_PLUGIN_ID, localId: activation.action.id });
            await vi.waitFor(() => expect(form).toBeDefined());
            form!.replaceInput({ name: '' });
            expect(await form!.submit()).toMatchObject({ kind: 'unavailable' });
            form!.replaceInput({ name: 'Research' });
            await form!.submit();
            await expect(pending).resolves.toEqual({ name: 'Research' });
            if (target === 'account') expect(network.requests.filter(request => request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ)).toEqual([]);
        } finally {
            form?.cancel(); await hook.unmount(); await activation.composition.unload(); accountLifetime.retire(); show.mockRestore(); hide.mockRestore();
        }
    });

    it('waits for the declared client executable before a cold UI Action on the addressed Machine', async () => {
        const { publishCommittedAppShellPluginUiProjection, subscribeCommittedAppShellPluginUiProjection } =
            await import('@/components/appShell/plugins/committedPluginUiProjection');
        const lifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier('server-client-action'));
        await publishManageMachine(lifetime.scope);
        const handler = vi.fn(async () => ({ actions: [] }));
        const fixture = createClientActionActivation({ accountLifetime: lifetime, handler });
        await fixture.composition.unload();
        const read = () => fixture.projection;
        const unpublish = publishCommittedAppShellPluginUiProjection(read);
        const unregister = registerCurrentUiContextActionPort((invocationSurface, hostAction) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction, readProjection: read, readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
            clientExecutableAdmission: {
                read: () => ({ projection: read(), accountLifetime: lifetime, platform: 'web', activation: { status: 'establishing' } }),
                subscribe: subscribeCommittedAppShellPluginUiProjection,
            },
        }));
        const context = { surface: 'ui', authority: 'present_user', serverId: lifetime.scope.serverId,
            expectedAccountId: lifetime.scope.accountId, externalActionTarget: {
                kind: 'machine', machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId,
            } } as const;
        const controller = new AbortController();
        let outcome: Awaited<ReturnType<typeof executeCurrentUiContextContributedAction>> | undefined;
        const result = executeCurrentUiContextContributedAction({
            action: { pluginId: fixture.action.pluginId, localId: fixture.action.id }, input: {}, context, signal: controller.signal,
        }, { execute: async () => { throw new Error('Unexpected child Action'); }, context }, lifetime)
            .then(answer => { outcome = answer; return answer; });
        try {
            await act(async () => {});
            expect(outcome).toBeUndefined();
            expect(handler).not.toHaveBeenCalled();
            expect((await fixture.composition.reconcile([fixture.activation])).map(attempt => attempt.result)).toEqual([{ ok: true }]);
            await expect(result).resolves.toEqual({ ok: true, result: { actions: [] } });
            expect(handler).toHaveBeenCalledTimes(1);
        } finally {
            controller.abort();
            await result;
            unregister();
            unpublish();
            await fixture.composition.unload();
            lifetime.retire();
        }
    });

    it.each([
        { origin: 'Machine', settlement: 'registered' },
        { origin: 'Machine', settlement: 'absent' },
        { origin: 'Account', settlement: 'registered' },
        { origin: 'Account', settlement: 'absent' },
    ] as const)('settles a cold captured-scope $origin client Action when its lazy executable is $settlement', async ({ origin, settlement }) => {
        const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
        const lifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier('server-client-action'));
        await publishManageMachine(lifetime.scope);
        const handler = vi.fn(async () => ({ actions: [] }));
        const fixture = createClientActionActivation({ accountLifetime: lifetime, handler,
            accountPlacement: origin === 'Account', accountClient: origin === 'Account' });
        const action = { pluginId: fixture.action.pluginId, localId: fixture.action.id };
        const machineId = CLIENT_ACTION_ORIGIN.materializationRef.machineId;
        const machineProjection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            actionsById: { [buildQualifiedPluginContributionKey(action)]: fixture.daemonAction } });
        daemonRpc.mockImplementation(async request =>
            request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
                ? { protocolVersion: 1, projection: machineProjection } : answerActionSchemasRead(request));
        const value: AppShellPluginUiProjectionValue = {
            pluginUiProjection: fixture.projection, pluginBrowserProjection: null,
            phase: 'current', interactionEnabled: true, machineId, serverId: lifetime.scope.serverId,
            platform: 'web', accountLifetime: lifetime, clientExecutableActivation: { status: 'establishing' },
            reloadConnectedAccountProjection: () => {}, reloadClientExecutables: () => {},
        };
        let activationState = value.clientExecutableActivation;
        function Owner(props: React.PropsWithChildren) {
            return React.createElement(AppShellPluginUiProjectionValueProvider, { value: { ...value,
                clientExecutableActivation: activationState } }, props.children);
        }
        const hook = await renderHook(() => null, { wrapper: Owner });
        const controller = new AbortController();
        const context = { surface: 'ui', authority: 'present_user', serverId: lifetime.scope.serverId,
            expectedAccountId: lifetime.scope.accountId, externalActionTarget: { kind: 'machine', machineId } } as const;
        const invoke = () => executeCurrentUiContextContributedAction({ action, input: {}, context, signal: controller.signal },
            { execute: async () => { throw new Error('Unexpected child Action'); }, context }, lifetime);
        let releaseChunk!: () => void;
        const lazyChunk = new Promise<void>(resolve => { releaseChunk = resolve; });
        const loadInstalledBundle = vi.fn(async () => {
            await lazyChunk;
            return fixture.activate as PluginReactNativeExecutableExport;
        });
        const activation = { ...fixture.activation, backend: { ...fixture.activation.backend, loadInstalledBundle } };
        let registration: ReturnType<typeof fixture.composition.reconcile> | undefined;
        let read: ReturnType<typeof invoke> | undefined;
        try {
            await fixture.composition.unload();
            await fixture.composition.reconcile([fixture.activation]);
            await expect(invoke()).resolves.toEqual({ ok: true, result: { actions: [] } });
            handler.mockClear();
            await fixture.composition.unload();
            if (settlement === 'registered') registration = fixture.composition.reconcile([activation]);
            let outcome: Awaited<ReturnType<typeof invoke>> | undefined;
            read = invoke().then(answer => { outcome = answer; return answer; });
            await act(async () => {});
            expect(outcome, JSON.stringify(outcome)).toBeUndefined();
            expect(handler).not.toHaveBeenCalled();

            if (registration) {
                expect(loadInstalledBundle).toHaveBeenCalledOnce();
                releaseChunk();
                expect((await registration).map(attempt => attempt.result)).toEqual([{ ok: true }]);
                await expect(read).resolves.toEqual({ ok: true, result: { actions: [] } });
                expect(handler).toHaveBeenCalledOnce();
            } else {
                activationState = { status: 'ready' };
                await hook.rerender();
                await expect(read).resolves.toMatchObject({ ok: false, errorCode: 'plugin_surface_client_action_unavailable' });
                expect(handler).not.toHaveBeenCalled();
            }
        } finally {
            controller.abort();
            releaseChunk();
            await registration;
            await read;
            await hook.unmount();
            await fixture.composition.unload();
            lifetime.retire();
        }
    });

    it.each(['missing', 'other Machine', 'direct Account launch'] as const)('waits when the Account Action declaration reaches AppShell after a cold invocation (%s)', async initialDeclaration => {
        const direct = initialDeclaration === 'direct Account launch';
        const { launchPluginSurfaceAction } = await import('./launchPluginSurfaceAction');
        const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
        const { createAppShellPluginUiProjectionPublication } = await import('@/components/appShell/plugins/appShellPluginUiProjectionPublication');
        const { readCommittedAppShellClientActionAdmission, readCurrentAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
        const lifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier('server-client-action'));
        await publishManageMachine(lifetime.scope);
        if (direct) {
            const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } =
                await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
            const previousSnapshot = getAppliedActiveServerSnapshot();
            const previousAvailable = isAppliedActiveServerRuntimeAvailable();
            onTestFinished(() => publishAppliedActiveServerSnapshot(previousSnapshot, previousAvailable));
            publishAppliedActiveServerSnapshot({ serverId: lifetime.scope.serverId,
                serverUrl: rpcHomes.get('server-client-action')!.serverUrl, generation: 0 });
            const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
            expect(getActiveServerAccountScope()).toEqual(lifetime.scope);
        }
        const machineId = CLIENT_ACTION_ORIGIN.materializationRef.machineId;
        const action = { pluginId: 'acme.cold-environment-catalog', localId: 'read' };
        const { execution, title, scopes, surfaces, placementBindings } = createClientTargetAction({ identity: action, accountPlacement: true, accountClient: !direct, ...(direct ? { invokingUi: true } : {}) });
        const manifest = ingestPluginManifestV2({ schemaVersion: 2, id: action.pluginId, version: '1.2.3',
            displayName: 'Environment catalog fixture', runtime: { apiVersion: 1 }, contributes: { actions: [{
                id: action.localId, execution, title, scopes, surfaces, placementBindings, dangerLevel: 'safe', inputSchema: {},
            }] } });
        if (!manifest.ok) throw new Error(JSON.stringify(manifest.diagnostics));
        const graph = CLIENT_ACTION_ARTIFACT_GRAPH;
        replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: { availabilityCursor: 1,
            snapshots: [], materializations: [], intentReads: [{ pluginId: action.pluginId, response: {
                availabilityCursor: 1, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
                intent: { pluginId: action.pluginId, desiredVersion: manifest.manifest.version, enabled: true,
                    offlineUiHosting: 'disabled', writableCollections: [], revision: 'one' },
                release: { ref: { pluginId: action.pluginId, version: manifest.manifest.version }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                    normalizedManifest: manifest.manifest, collectionContracts: [], packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] },
                    uiSlots: [{ contributionId: action.localId, tier: 'reactNative', platform: 'web', artifactId: graph.artifactId,
                        artifactDigest: graph.digest, hostUiApiRange: graph.hostUiApiRange, artifactGraph: graph }],
                },
            } }] } });
        const availability = readPluginAccountAvailability(lifetime.scope);
        const accountProjection = availability.readAccountUiProjection();
        const availabilityInputs = availability.readUiProjectionInputs();
        const qualifiedId = buildQualifiedPluginContributionKey(action);
        const declaration = accountProjection?.actionsById[qualifiedId];
        if (!availabilityInputs || !accountProjection || !declaration?.hostAccountOrigin) throw new Error('Missing the Account-owned client Action');
        const handler = vi.fn(async () => ({ actions: [] }));
        const fixture = createClientActionActivation({ pluginId: action.pluginId, localId: action.localId, accountLifetime: lifetime,
            ...(direct ? { accountHandler: handler } : { handler }), accountPlacement: true, accountClient: !direct, ...(direct ? { invokingUi: true } : {}), occurrenceId: declaration.occurrenceId });
        const otherMachine = initialDeclaration === 'other Machine'
            ? createClientActionActivation({ pluginId: action.pluginId, localId: action.localId, accountLifetime: lifetime }) : null;
        const publication = createAppShellPluginUiProjectionPublication();
        onTestFinished(() => publication.dispose());
        const sources = { accountLifetime: lifetime, availabilityInputs: { ...availabilityInputs, accountUiProjection: null }, hostBundledUiEnabled: true,
            activeServerId: lifetime.scope.serverId, serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: otherMachine ? [machineId] : [], selectableMachineIds: otherMachine ? [machineId] : [] };
        publication.publishSources(sources);
        let value: AppShellPluginUiProjectionValue = { pluginUiProjection: otherMachine?.projection ?? null,
            pluginBrowserProjection: null, phase: 'establishing',
            interactionEnabled: true, machineId, serverId: lifetime.scope.serverId, platform: 'web', accountLifetime: lifetime,
            accountCensusPending: false, clientExecutableActivation: { status: 'ready' },
            reloadConnectedAccountProjection: () => {}, reloadClientExecutables: () => {},
        };
        if (otherMachine) {
            publication.publishMachineCurrentness(machineId, lifetime, { ...value, phase: 'current' });
            const origin = clientActionExecutionOrigin(action.pluginId);
            publication.publishExecutionOrigin(action.pluginId, lifetime, origin, [origin]);
        }
        function Owner(props: React.PropsWithChildren) {
            return React.createElement(AppShellPluginUiProjectionValueProvider, { value, publication }, props.children);
        }
        await fixture.composition.unload();
        const hook = await renderHook(() => null, { wrapper: Owner });
        const committed = readCurrentAppShellPluginUiProjection({ scope: lifetime.scope, declarationsOnly: true });
        expect(committed?.actionsById[qualifiedId]?.occurrenceId).toBe(otherMachine?.action.occurrenceId);
        const unregister = registerCurrentUiContextActionPort((invocationSurface, hostAction) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction, readProjection: () => value.pluginUiProjection, readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
            clientExecutableAdmission: readCommittedAppShellClientActionAdmission(),
        }));
        const controller = new AbortController();
        const context = { surface: 'ui', authority: 'present_user', serverId: lifetime.scope.serverId,
            expectedAccountId: lifetime.scope.accountId,
            externalActionTarget: { kind: 'machine', machineId: otherMachine ? 'environment-controller' : machineId } } as const;
        let outcome: unknown;
        const hostAction = { execute: async () => { throw new Error('Unexpected child Action'); }, context };
        const read = (direct ? launchPluginSurfaceAction({ action, input: {}, hostAction: {
            ...hostAction, context: { surface: 'ui', authority: 'present_user' },
        }, clientAction: {}, actionAccountLifetime: lifetime, signal: controller.signal }).then(launched => launched.outcome)
            : executeCurrentUiContextContributedAction({ action, input: {}, context, signal: controller.signal }, hostAction, lifetime))
            .then(answer => { outcome = answer; return answer; });
        try {
            await act(async () => {});
            expect(outcome, JSON.stringify(outcome)).toBeUndefined();
            publication.publishSources({ ...sources, availabilityInputs });
            value = { ...value, pluginUiProjection: accountProjection, phase: 'current', clientExecutableActivation: { status: 'establishing' } };
            await hook.rerender();
            expect(outcome, JSON.stringify(outcome)).toBeUndefined();
            expect(handler).not.toHaveBeenCalled();
            expect((await fixture.composition.reconcile([fixture.activation])).map(attempt => attempt.result)).toEqual([{ ok: true }]);
            await expect(read).resolves.toEqual({ ok: true, result: { actions: [] } });
            expect(handler).toHaveBeenCalledOnce();
        } finally {
            controller.abort();
            await read;
            unregister();
            await hook.unmount();
            await fixture.composition.unload();
            lifetime.retire();
        }
    });

    it('maps an unreachable client Artifact refusal to the selected offline Machine', async () => {
        const accountLifetime = clientAccountLifetime();
        await publishManageMachine(accountLifetime.scope);
        const activation = createClientActionActivation({ accountPlacement: true, accountClient: true, accountLifetime, accountHandler: async () => {
            throw new Error('A refused target must not execute');
        } });
        await activation.composition.unload();
        const attempts = await activation.composition.reconcile([activation.activation]);
        expect(attempts[0]?.result).toEqual({ ok: true });
        await activation.composition.invalidateActivation(activation.activation, {
            ok: false, code: 'artifact_source_unavailable', diagnostics: ['artifact_source_unavailable'],
            layer: 'artifact', phase: 'preparation', retryable: false,
        });
        const hook = await renderHook(() => useBoundPluginSurfaceController({ facts: {
            pluginId: CALLER_PLUGIN_ID, contributionId: 'panel', surfaceId: 'offline-client-artifact', placement: 'appSurface',
            platform: 'web', channel: 'internal', machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId,
            serverId: accountLifetime.scope.serverId, occurrenceId: activation.action.occurrenceId,
            executionOrigin: CLIENT_ACTION_ORIGIN, accountLifetime, actionInputSelectionFactsKey:
                createPluginActionInputSelectionFactsPublication().publish({ targetPluginId: CALLER_PLUGIN_ID }),
            interactionEnabled: true, daemonInteractionEnabled: false, daemonReachable: false,
            homeMachineOutage: { kind: 'offline', sentence: 'Studio Mac is offline.' }, machineDisplayName: 'Studio Mac',
            pluginUiProjection: activation.projection, resolveContributedAction: resolveExactClientAction(activation.action),
            readClientExecutableAdmission: () => ({ projection: activation.projection, platform: 'web', activation: { status: 'ready' }, accountLifetime }),
        } }));
        const controller = hook.getCurrent();
        try {
            const invocation = {
                version: 1 as const, requestId: 'offline-client-artifact', surface: controller.surfaceContext,
                method: 'executeAction' as const,
                payload: { action: { pluginId: activation.action.pluginId, localId: activation.action.id }, input: {} },
            };
            await expect((await import('./createPluginSurfaceHostApi')).settlePluginSurfaceHostApiRequest(
                invocation, () => controller.hostApi.handleRequest(invocation),
            )).resolves.toMatchObject({
                kind: 'error', payload: {
                    code: 'machine_offline', diagnostics: expect.arrayContaining(['artifact_source_unavailable']),
                    message: 'Studio Mac is offline.',
                },
            });
        } finally {
            await hook.unmount();
            await activation.composition.unload();
            accountLifetime.retire();
        }
    });

    it('delivers a real Artifact refusal through the mounted dispatcher and native author API while peer activation is pending', async () => {
        const { createPluginAccountAvailabilityReaderStore } = await import('@/sync/domains/plugins/availability/reader');
        const { reconcileProjectedPluginUiClientExecutables } = await import('@/components/plugins/reactNative/clientExecutableActivation');
        const accountLifetime = clientAccountLifetime();
        await publishManageMachine(accountLifetime.scope);
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime, accountHandler: async () => {
            throw new Error('A refused target must not execute');
        } });
        await activation.composition.unload();
        const store = createPluginAccountAvailabilityReaderStore();
        store.replace({ scope: accountLifetime.scope, snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
        const hook = await renderHook(() => useBoundPluginSurfaceController({ facts: { pluginId: CALLER_PLUGIN_ID,
            contributionId: 'panel', surfaceId: 'terminal-artifact-refusal', placement: 'appSurface', platform: 'web', channel: 'internal',
            machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId, serverId: accountLifetime.scope.serverId,
            occurrenceId: 'requester-current', executionOrigin: CLIENT_ACTION_ORIGIN, accountLifetime,
            actionInputSelectionFactsKey: createPluginActionInputSelectionFactsPublication().publish({ targetPluginId: CALLER_PLUGIN_ID }),
            interactionEnabled: true, daemonInteractionEnabled: false,
            pluginUiProjection: activation.projection, resolveContributedAction: resolveExactClientAction(activation.action),
            readClientExecutableAdmission: () => ({ projection: activation.projection, platform: 'web',
                activation: { status: 'establishing' }, accountLifetime }),
        } }));
        const controller = hook.getCurrent();
        const native = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({ mount: { kind: 'destination',
                destination: { pluginId: CALLER_PLUGIN_ID, localId: 'panel' }, container: 'rightPane' }, target: { kind: 'app' } }),
            requestSurface: controller.surfaceContext, requestIdPrefix: 'terminal-artifact',
            installedMethods: controller.hostApi.admissionMethods, handleRequest: controller.hostApi.handleRequest,
        });
        try {
            let settled = false;
            const pending = native.api.executeAction({ pluginId: activation.action.pluginId, localId: activation.action.id }, {}).catch(error => error);
            void pending.then(() => { settled = true; });
            await act(async () => {});
            expect(settled).toBe(false);
            await act(async () => {
                await reconcileProjectedPluginUiClientExecutables({ actionProjection: { projection: activation.projection },
                    platform: 'web', accountLifetime, reader: store.bind(accountLifetime.scope) });
            });
            const error: unknown = await pending;
            expect(error).toMatchObject({ code: 'artifact_not_current', retryable: false,
                details: { layer: 'artifact', phase: 'preparation' },
                message: resolveReasonCopy({ kind: 'pluginRuntime', reasonCode: 'artifact_not_current' }).body });
            controller.hostApi.notifyConnectionSettled?.();
            controller.hostApi.notifyConnectionSettled?.();
            expect(activation.activate).not.toHaveBeenCalled();
            expect(network.requests.filter(request => request.method === RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE)).toEqual([]);
        } finally { native.dispose(); await hook.unmount(); await activation.composition.unload(); accountLifetime.retire(); }
    });

    it.each(['ready', 'routed-ready', 'routed-unavailable', 'routed-cancelled', 'foreign-account', 'retired-owner', 'unavailable', 'nonparticipating', 'already-registered', 'cancelled', 'replaced', 'abandoned', 'scoped-replaced', 'scoped-withdrawn', 'scoped-unavailable'] as const)(
        'settles only its expected cold Account executable through the mounted admission owner (%s)', async settlement => {
        const { AppShellPluginUiProjectionValueProvider, useAppShellPluginUiProjection } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
        const accountLifetime = clientAccountLifetime();
        await publishManageMachine(accountLifetime.scope);
        // The physical Host binds routed credentials independently from the
        // AppShell active Account owner, even when both scopes are current.
        const mountedLifetime = settlement.startsWith('routed-') ? Object.freeze({ ...accountLifetime }) : accountLifetime;
        const ownerLifetime = settlement === 'foreign-account'
            ? Object.freeze({ ...accountLifetime, scope: { ...accountLifetime.scope, accountId: 'another-account' } })
            : settlement === 'retired-owner' ? Object.freeze({ ...accountLifetime, isCurrent: () => false }) : accountLifetime;
        let entered = 0;
        const activation = createClientActionActivation({ accountPlacement: true, invokingUi: true, accountLifetime,
            accountHandler: async () => { entered += 1; return { read: true }; } });
        let currentAction: PluginProjectedActionV2 | null = activation.action;
        let scopedProjection = activation.projection;
        let ownerProjection = activation.projection;
        let candidateRendered = false;
        const suspended = new Promise<void>(() => {});
        await activation.composition.unload();
        if (settlement === 'already-registered') await activation.composition.reconcile([activation.activation]);
        let activationState: AppShellClientExecutableActivationState = { status: 'establishing' };
        const actionInputSelectionFactsKey = createPluginActionInputSelectionFactsPublication().publish({ targetPluginId: CALLER_PLUGIN_ID });
        function Owner(props: React.PropsWithChildren) {
            const value: AppShellPluginUiProjectionValue = { pluginUiProjection: settlement === 'nonparticipating'
                ? EMPTY_PLUGIN_UI_PROJECTION : ownerProjection, pluginBrowserProjection: null,
                phase: 'current', interactionEnabled: true, machineId: null, serverId: accountLifetime.scope.serverId,
                platform: 'web', accountLifetime: ownerLifetime, clientExecutableActivation: activationState,
                reloadConnectedAccountProjection: () => {}, reloadClientExecutables: () => {} };
            return React.createElement(React.Suspense, { fallback: null },
                React.createElement(AppShellPluginUiProjectionValueProvider, { value }, props.children));
        }
        const hook = await renderHook((candidate: boolean) => {
            const owner = useAppShellPluginUiProjection(value => value);
            const selectedAction = currentAction;
            const facts = { pluginId: CALLER_PLUGIN_ID, contributionId: 'panel', surfaceId: 'cold-account-executable',
                placement: 'appSurface' as const, platform: 'web' as const, channel: 'internal' as const,
                machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId, serverId: accountLifetime.scope.serverId,
                occurrenceId: 'requester-current', executionOrigin: CLIENT_ACTION_ORIGIN, accountLifetime: mountedLifetime, actionInputSelectionFactsKey,
                interactionEnabled: true, daemonInteractionEnabled: true, isDaemonConnectionPending: () => false,
                pluginUiProjection: scopedProjection,
                resolveContributedAction: selectedAction ? resolveExactClientAction(selectedAction) : () => null,
                readClientExecutableAdmission: () => ({ projection: owner.pluginUiProjection, platform: owner.platform,
                    activation: owner.clientExecutableActivation, accountLifetime: owner.accountLifetime }),
            };
            const controller = useBoundPluginSurfaceController({ facts });
            if (candidate) { candidateRendered = true; throw suspended; }
            return controller;
        }, { wrapper: Owner, initialProps: false });
        try {
            const controller = hook.getCurrent();
            expect(controller.isRequesterAdmitted()).toBe(true);
            expect(controller.canInteractWithDaemon()).toBe(true);
            const cancellation = new AbortController();
            let settled = false;
            const read = Promise.resolve(controller.hostApi.handleRequest({ version: 1, requestId: 'cold-account-read',
                surface: controller.surfaceContext, method: 'executeAction',
                payload: { action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, input: {} },
            }, { signal: cancellation.signal }));
            void read.then(() => { settled = true; }, () => { settled = true; });
            await act(async () => {});
            if (settlement === 'nonparticipating' || settlement === 'foreign-account' || settlement === 'retired-owner') {
                await expect(read).resolves.toMatchObject({ code: 'unavailable', diagnostics: ['plugin_surface_client_action_unavailable'] });
                expect(entered).toBe(0);
                return;
            }
            if (settlement === 'already-registered') {
                await expect(read).resolves.toEqual({ read: true });
                expect(entered).toBe(1);
                return;
            }
            expect(settled, 'positive exact-target establishment must not publish a pre-handler unavailable result').toBe(false);
            expect(entered).toBe(0);
            if (settlement === 'scoped-replaced' || settlement === 'scoped-withdrawn' || settlement === 'scoped-unavailable') {
                if (settlement === 'scoped-replaced') {
                    const replacement = createClientActionActivation({ accountPlacement: true, accountLifetime,
                        occurrenceId: 'replacement-scoped-account-custody', accountHandler: async () => null });
                    currentAction = replacement.action;
                    scopedProjection = replacement.projection;
                } else if (settlement === 'scoped-unavailable') {
                    currentAction = { ...activation.action, available: false };
                    scopedProjection = { ...activation.projection,
                        actionsById: { [`${CALLER_PLUGIN_ID}/${activation.action.id}`]: currentAction } };
                } else {
                    currentAction = null;
                    scopedProjection = { ...activation.projection, actionsById: {} };
                }
                expect(await hook.rerender(false)).toBe(controller);
                expect(settled, 'the committed scoped declaration must still authorize the waiting request').toBe(true);
                await expect(read).resolves.toMatchObject({ code: settlement === 'scoped-replaced' ? 'stale_surface' : 'unavailable', diagnostics: [settlement === 'scoped-replaced'
                    ? 'plugin_ui_generation_retired' : 'plugin_surface_action_projection_unavailable'] });
                expect(entered).toBe(0);
                return;
            }
            if (settlement === 'replaced' || settlement === 'abandoned') {
                currentAction = { ...activation.action, execution: { target: 'account',
                    account: { artifactId: 'replacement-account-runtime', exportName: CLIENT_ACTION_TARGET.exportName } } };
                if (settlement === 'replaced') {
                    const replacement = createClientActionActivation({ accountPlacement: true, accountLifetime,
                        occurrenceId: 'replacement-account-custody', accountHandler: async () => null });
                    currentAction = replacement.action;
                    ownerProjection = replacement.projection;
                    expect(resolveProjectedPluginUiClientExecutables({ actionProjection: { projection: ownerProjection }, platform: 'web' }))
                        .toMatchObject([{ occurrenceId: 'replacement-account-custody' }]);
                    expect(await hook.rerender(false)).toBe(controller);
                    expect(settled, 'withdrawn A must not wait for replacement B to establish').toBe(true);
                    await expect(read).resolves.toMatchObject({ code: 'stale_surface', diagnostics: ['plugin_ui_generation_retired'] });
                    expect(entered).toBe(0);
                } else {
                    const child: unknown = hook.tree.root.findByType(Owner).props.children;
                    if (!React.isValidElement<{ hookProps: boolean }>(child)) throw new Error('Expected canonical hook harness');
                    await act(async () => { React.startTransition(() => {
                        hook.tree.update(React.createElement(Owner, null, React.cloneElement(child, { hookProps: true })));
                    }); });
                    expect(candidateRendered).toBe(true);
                    const peer = createClientActionActivation({ pluginId: 'acme.unrelated-callee', accountPlacement: true,
                        accountLifetime, accountHandler: async () => null });
                    await peer.composition.reconcile([peer.activation]);
                    await act(async () => {});
                    expect(settled, 'an unrelated index publication must not expose an uncommitted resolver').toBe(false);
                    await activation.composition.reconcile([activation.activation]);
                    await expect(read).resolves.toEqual({ read: true });
                    expect(entered).toBe(1);
                    currentAction = activation.action;
                    await hook.rerender(false);
                }
                return;
            }
            if (settlement === 'ready' || settlement === 'routed-ready') {
                // The requested registration can commit before the whole set
                // settles. Its existing publication must wake this one read.
                await activation.composition.reconcile([activation.activation]);
                await expect(read).resolves.toEqual({ read: true });
                expect(activationState.status).toBe('establishing');
                expect(entered).toBe(1);
            } else if (settlement === 'unavailable' || settlement === 'routed-unavailable') {
                activationState = { status: 'unavailable', failures: [{ pluginId: CALLER_PLUGIN_ID,
                    target: activation.activation.target, executionOrigin: null,
                    occurrenceId: activation.action.occurrenceId, code: 'activation_failed' }] };
                expect(await hook.rerender()).toBe(controller);
                await expect(read).resolves.toMatchObject({ code: 'unavailable', diagnostics: ['plugin_surface_client_action_unavailable'] });
                expect(entered).toBe(0);
            } else {
                cancellation.abort();
                await expect(read).resolves.toMatchObject({ code: 'unavailable', diagnostics: ['plugin_ui_invocation_aborted'] });
                expect(entered).toBe(0);
            }
        } finally { await hook.unmount(); await activation.composition.unload(); accountLifetime.retire(); }
    });

    it.each(['client', 'account'] as const)('uses the preview template approval once and retains admission after policy changes (%s)', async target => {
        const storage = getStorage();
        const previous = storage.getState();
        const home = rpcHomes.get('server-client-action')!;
        const template = createDeploymentEnvironmentHeaderV1({ serverId: 'srv_client_action' });
        const child = createDeploymentEnvironmentHeaderV1({ id: 'preview-child', serverId: 'srv_client_action',
            purpose: 'preview', previewTemplateEnvironmentId: template.id, previewRepositoryId: 'source-app',
            previewPullRequestId: 'pr-42', previewTargetLinkId: 'template-link' });
        const actionId = 'acme.releases/actions/publish';
        const scope = { kind: 'environment', environmentId: template.id } as const;
        let reads = 0;
        network.setHttpResponder(async (url, init) => {
            if (new URL(String(url)).pathname === `/v1/deployments/environments/${child.id}`) {
                reads++;
                return Response.json({ ok: true, environment: child, targetLinks: [] });
            }
            return createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init);
        });
        const handler = vi.fn(async () => ({ published: true }));
        const accountLifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier(home.id));
        const activation = createClientActionActivation({ pluginId: 'acme.releases', localId: 'publish',
            approvalScope: 'environment', dangerLevel: 'writesRemote', accountLifetime,
            accountPlacement: target === 'account', handler, accountHandler: handler, inputSchema: {
            type: 'object', properties: { serverId: { type: 'string' }, environmentId: { type: 'string' } },
            required: ['serverId', 'environmentId'], additionalProperties: false,
        } });
        await activation.composition.reconcile([activation.activation]);
        const requestCurrentIntent = vi.fn(async ({ fingerprint }: Readonly<{ fingerprint: string }>) => {
            storage.setState(state => ({ settings: { ...state.settings,
                actionsSettingsV1: normalizeActionsSettingsV1({ v: 1,
                    actions: { [actionId]: { enabled: false } },
                }),
            } }));
            return { status: 'approved' as const, fingerprint };
        });
        const dispatch = () => dispatchPluginSurfaceAction({
            action: { pluginId: 'acme.releases', localId: 'publish' },
            input: { serverId: home.id, environmentId: child.id },
            clientAction: {},
            pluginUiProjection: activation.projection,
            resolveContributedAction: resolveExactClientAction(activation.action),
            requestCurrentIntent,
        });
        try {
            storage.setState(state => ({ settings: { ...state.settings, actionsSettingsV1: normalizeActionsSettingsV1({
                v: 1, scopedApprovalPreferences: [{ actionId, scope,
                    approvalRequiredSurfaces: [], approvalWaivedSurfaces: ['ui'] }],
            }) } }));
            const waived = await dispatch();
            expect(waived, JSON.stringify(waived)).toMatchObject({ ok: true, result: { published: true } });
            expect(requestCurrentIntent).not.toHaveBeenCalled();
            expect(reads).toBe(1);
            storage.setState(state => ({ settings: { ...state.settings, actionsSettingsV1: normalizeActionsSettingsV1({
                v: 1, scopedApprovalPreferences: [{ actionId, scope,
                    approvalRequiredSurfaces: ['ui'], approvalWaivedSurfaces: [] }],
            }) } }));
            expect(await dispatch()).toMatchObject({ ok: true, result: { published: true } });
            expect(requestCurrentIntent).toHaveBeenCalledOnce();
            expect(reads).toBe(2);
            expect(handler).toHaveBeenCalledTimes(2);
        } finally { storage.setState(previous); await activation.composition.unload(); accountLifetime.retire(); }
    });

    it('reports signed-out Account admission instead of an unavailable deployment for an Environment-scoped Account Action', async () => {
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const home = rpcHomes.get('server-client-action')!;
        const accountLifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier(home.id));
        const handler = vi.fn(async () => ({ published: true }));
        const activation = createClientActionActivation({ pluginId: 'acme.releases', localId: 'publish',
            approvalScope: 'environment', dangerLevel: 'writesRemote', accountLifetime,
            accountPlacement: true, handler, accountHandler: handler, inputSchema: {
                type: 'object', properties: { serverId: { type: 'string' }, environmentId: { type: 'string' } },
                required: ['serverId', 'environmentId'], additionalProperties: false,
            } });
        await activation.composition.reconcile([activation.activation]);
        // Persistent credential storage is the system boundary. Account capture,
        // Environment admission and the dispatcher remain real.
        const credentials = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue(null);
        try {
            const result = await dispatchPluginSurfaceAction({ action: { pluginId: 'acme.releases', localId: 'publish' },
                input: { serverId: home.id, environmentId: 'preview-child' }, clientAction: {},
                pluginUiProjection: activation.projection,
                resolveContributedAction: resolveExactClientAction(activation.action),
            });
            expect(result, JSON.stringify(result)).toMatchObject({ ok: false, reason: 'action_home_signed_out' });
            expect(handler).not.toHaveBeenCalled();
        } finally { credentials.mockRestore(); await activation.composition.unload(); accountLifetime.retire(); }
    });

    it.each([
        { placement: 'declaration', explicitTarget: false, refuses: false },
        { placement: 'explicit target', explicitTarget: true, refuses: false },
        { placement: 'typed refusal', explicitTarget: false, refuses: true },
        { placement: 'before dispatch', explicitTarget: false, refuses: true },
        { placement: 'global catalog form', explicitTarget: false, refuses: false },
    ])('submits a global catalog Account Action form or direct Machine-hosted request through its public owner ($placement)', async ({ placement, explicitTarget, refuses }) => {
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
        const lifetime = clientAccountLifetime();
        const identity = { pluginId: 'acme.placement', localId: 'read' };
        const beforeDispatch = placement === 'before dispatch';
        const action = { ...createClientTargetAction({ identity, accountPlacement: true }),
            ...(beforeDispatch ? { readOnly: true as const } : {}),
            placementBindings: ['commandPalette'] as const,
            inputHints: { fields: [{ path: 'subject', title: 'Subject', widget: 'text' as const, required: true }] },
            hostOrigin: { ...CLIENT_ACTION_HOST_ORIGIN, executionOrigin: clientActionExecutionOrigin(identity.pluginId) } };
        const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1,
            installedPackagesById: { [identity.pluginId]: PluginProjectionInstalledPackageV2Schema.parse({
                id: identity.pluginId, displayName: 'Account placement', version: '1.2.3', enabled: true,
                source: { kind: 'localPath', locator: identity.pluginId },
            }) },
            actionsById: { 'acme.placement/read': action } };
        const release = publishCommittedAppShellPluginUiProjection(() => projection);
        const payload = { choices: [{ id: 'investigate', startable: true }], linkedSessionId: 'retained-finding' };
        const failureCause = ActionFailureCauseV1Schema.parse({ phase: 'dispatch', errorClass: 'ManagedMachineControllerError',
            errorCode: 'admission_unavailable', httpStatus: null });
        const received: unknown[] = [];
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://server-client-action',
            serverIdentityId: 'srv_client_action', accountId: lifetime.scope.accountId, machineId: CLIENT_ACTION_HOST_ORIGIN.machineId,
            actionId: 'action.invoke', tokenEpoch: 0, execute: request => { received.push(request); return payload; },
            failure: () => refuses ? { errorCode: 'admission_unavailable', error: 'admission_unavailable', details: { failureCause } } : null });
        network.setHttpResponder(async (url, init) => await boundary.handle(new URL(String(url)), init)
            ?? createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init));
        accountBrowserRelay.enabled = true;
        const controller = new AbortController();
        if (beforeDispatch) {
            const previous = getStorage().getState();
            getStorage().setState({ machines: {}, machineListByServerId: { [lifetime.scope.serverId]: [] },
                machineListStatusByServerId: { [lifetime.scope.serverId]: 'idle' } });
            onTestFinished(() => getStorage().setState({ machines: previous.machines,
                machineListByServerId: previous.machineListByServerId, machineListStatusByServerId: previous.machineListStatusByServerId }));
        }
        const port = createCurrentUiContextVoiceToolPort({ invocationSurface: 'ui', readProjection: () => projection,
            readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
            hostAction: { execute: async () => { throw new Error('No local Action effect'); }, context: {
                serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId,
                runtimeAccountId: lifetime.scope.accountId, surface: 'ui', authority: 'present_user',
                ...(refuses ? { actionRequestId: 'account-form-request-1' } : {}),
                ...(explicitTarget ? { externalActionTarget: { kind: 'machine' as const, machineId: boundary.machine.id } } : {}),
            } },
        });
        try {
            const outcome = placement === 'global catalog form' ? await (async () => {
                const { createPluginContributedActionController } = await import('../actions/pluginContributedActionController');
                const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
                const previous = getStorage().getState();
                const machine = createHydratedPlainMachineFixture({ id: boundary.machine.id, accountId: lifetime.scope.accountId,
                    machine: { access: boundary.machine.access } });
                getStorage().setState({ machines: { [machine.id]: machine },
                    machineListByServerId: { [lifetime.scope.serverId]: [machine] },
                    machineListStatusByServerId: { [lifetime.scope.serverId]: 'idle' } });
                onTestFinished(() => getStorage().setState({ machines: previous.machines,
                    machineListByServerId: previous.machineListByServerId,
                    machineListStatusByServerId: previous.machineListStatusByServerId }));
                const catalog = createPluginContributedActionController({ resolveCurrent: () => ({
                    pluginProjectionById: buildV2PluginProjectionById(projection), pluginUiProjection: projection,
                    resolveContributedAction: resolveExactClientAction(action),
                    host: { machineId: boundary.machine.id, serverId: lifetime.scope.serverId, accountLifetime: lifetime },
                }) });
                const descriptor = catalog.list({ placement: 'commandPalette', scope: 'global' })[0];
                expect(descriptor).toBeDefined();
                if (!descriptor) throw new Error('Missing catalog Account Action');
                const opened = await catalog.open(descriptor);
                expect(opened.kind).toBe('form');
                if (opened.kind !== 'form') throw new Error('Missing catalog Account form');
                opened.form.replaceInput({ subject: 'receipt' });
                const submitted = await opened.form.submit();
                expect(submitted.kind).toBe('settled');
                if (submitted.kind !== 'settled') throw new Error('Account form did not settle');
                return submitted.outcome;
            })() : await port.invokeAction!({ action: identity, input: { subject: 'receipt' }, signal: controller.signal });
            if (refuses) {
                expect(outcome).toMatchObject({ ok: false, requestId: 'account-form-request-1',
                    ...(beforeDispatch ? { errorCode: 'target_unavailable' } : { errorCode: 'admission_unavailable', failureCause }) });
                const { projectCurrentUiContextActionOutcome } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
                expect(projectCurrentUiContextActionOutcome(outcome)).toMatchObject({ requestId: 'account-form-request-1' });
            }
            else expect(outcome).toEqual({ ok: true, result: payload });
            expect(received).toHaveLength(beforeDispatch ? 0 : 1);
        } finally { controller.abort(); release(); accountBrowserRelay.enabled = false; }
    });

    it.each([
        { asks: 'any host', invokingUi: undefined },
        { asks: 'the invoking App', invokingUi: true as const },
    ])('runs an Account Action that only the page\'s own computer describes ($asks)', async ({ invokingUi }) => {
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineActivityForTest } = await import('@/dev/testkit/harness/machinePresence');
        const lifetime = clientAccountLifetime();
        const identity = { pluginId: 'acme.placement', localId: 'read' };
        // A computer's own projection names its origin and carries no stamp of the App.
        const action = { ...createClientTargetAction({ identity, accountPlacement: true, invokingUi }),
            executionOrigin: clientActionExecutionOrigin(identity.pluginId) };
        const received: unknown[] = [];
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://server-client-action',
            serverIdentityId: 'srv_client_action', accountId: lifetime.scope.accountId, machineId: CLIENT_ACTION_HOST_ORIGIN.machineId,
            actionId: 'action.invoke', tokenEpoch: 0, execute: request => { received.push(request); return { rows: ['task'] }; } });
        network.setHttpResponder(async (url, init) => await boundary.handle(new URL(String(url)), init)
            ?? createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init));
        const previous = getStorage().getState();
        const machine = createMachineFixture({ id: boundary.machine.id, active: true, activeAt: Date.now(), access: boundary.machine.access });
        publishMachineActivityForTest([machine]);
        getStorage().setState({ machines: { [machine.id]: machine }, machineListByServerId: { [lifetime.scope.serverId]: [machine] },
            machineListStatusByServerId: { [lifetime.scope.serverId]: 'idle' } });
        accountBrowserRelay.enabled = true;
        const binding = { machineId: machine.id, serverId: lifetime.scope.serverId, accountLifetime: lifetime };
        try {
            expect(await dispatchPluginSurfaceAction({
                action: identity, input: { subject: 'receipt' }, clientAction: {},
                resolveContributedAction: resolveExactClientAction(action),
                contributedAction: binding, settleContributedAction: async () => ({ ok: true, binding }),
                hostAction: { execute: async () => { throw new Error('No local Action effect'); }, context: { serverId: lifetime.scope.serverId } },
            })).toEqual({ ok: true, result: { rows: ['task'] } });
            expect(received).toHaveLength(1);
        } finally {
            accountBrowserRelay.enabled = false; lifetime.retire();
            getStorage().setState({ machines: previous.machines, machineListByServerId: previous.machineListByServerId,
                machineListStatusByServerId: previous.machineListStatusByServerId });
        }
    });

    it.each([['manage', 'page-machine'], ['use', undefined], [undefined, undefined]] as const)('sends the App\'s Account work to the page\'s Machine only when the person is known to manage it (%s)', async (role, expected) => {
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const lifetime = clientAccountLifetime();
        const previous = getStorage().getState();
        onTestFinished(() => { lifetime.retire(); getStorage().setState({ machineListByServerId: previous.machineListByServerId,
            machineListStatusByServerId: previous.machineListStatusByServerId }); });
        const { serverId } = lifetime.scope;
        getStorage().setState({ machineListByServerId: { [serverId]: role ? [createMachineFixture({ id: 'page-machine', access: { role, accessState: 'ready',
            resourceMode: 'plain', custodian: { accountId: 'otto', displayName: 'Otto' } } })] : [] }, machineListStatusByServerId: { [serverId]: role ? 'idle' : 'loading' } });
        const places: unknown[] = [];
        const execute: PluginSurfaceHostActionExecute = async (_actionId, _input, context) => {
            places.push([context?.serverId, context?.externalActionTarget?.kind === 'machine' ? context.externalActionTarget.machineId : undefined, context?.executionRunTargetMachineId]);
            return { ok: true, result: null };
        };
        const ask = (action: string, input: PluginUiJsonValueV1, chosen?: string) => dispatchPluginSurfaceAction({ action, input, callerPluginId: 'acme.page', callerContributionLocalId: 'page',
            callerPageOrigin: { kind: 'account' }, callerBinding: { pluginId: 'acme.page', contributionLocalId: 'page', occurrenceId: 'page-occurrence' },
            actionAccountLifetime: lifetime, contributedAction: { machineId: 'page-machine', serverId, accountLifetime: lifetime },
            hostAction: { execute, context: { serverId, executionRunTargetMachineId: 'page-machine',
                ...(chosen ? { externalActionTarget: { kind: 'machine', machineId: chosen } } : {}) } } });
        await ask('notifications.notify_me', { message: 'News' });
        await ask('notifications.notify_me', { message: 'News' }, 'page-machine');
        await ask('projects.compute.exec', {});
        await ask('workflow.run.summaries', { automationIds: ['daily-sync'] });
        await ask('workflow.run.summaries', { automationIds: ['daily-sync'] }, 'page-machine');
        const repositoryHistory = { projection: 'membership', repositoryWorkflows: [
            { projectIdentity: 'acme/shop', branch: 'main', normalizedRef: 'repo:.happier/workflows/cart.yaml' },
        ] };
        await ask('workflow.run.list', repositoryHistory);
        await ask('workflow.run.list', repositoryHistory, 'page-machine');
        await ask('workflow.run.list', { projection: 'membership' });
        expect(places).toEqual([
            [serverId, expected, expected], [serverId, 'page-machine', 'page-machine'], [serverId, 'page-machine', 'page-machine'],
            [serverId, undefined, undefined], [serverId, 'page-machine', 'page-machine'],
            [serverId, undefined, undefined], [serverId, 'page-machine', 'page-machine'],
            [serverId, expected, expected],
        ]);
    });

    it.each(['missing', 'unavailable', 'offline', 'no-computers', 'none', 'unreadable', 'offers-action', 'cold', 'lost-answer', 'explicit', 'explicit-offline', 'guest-read', 'guest-explicit-read', 'guest-write', 'account-projection', 'account-projection-explicit',
        'account-projection-chosen', 'account-projection-chosen-unavailable', 'account-projection-use-page', 'account-projection-use-page-write', 'account-projection-manage-page'] as const)('places Account Actions using receiver runtime availability (%s)', async state => {
        const { executeContributedActionAtRuntimeHost } = await import('./accountActionPlacement');
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { createMachineFixture, createMachineReadBatchResponseFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineActivityForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { loadDaemonMergedProjectionCacheEntry } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { buildDeferredDaemonProjectionSections } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
        const { ActionInvokeInputSchema } = await import('@happier-dev/protocol/actions/actionInvokeInput');
        const lifetime = clientAccountLifetime();
        const account = await captureLazyActionAccountContext(lifetime.scope.serverId);
        const previous = getStorage().getState();
        const identity = { pluginId: 'acme.placement', localId: 'read' };
        const action = createClientTargetAction({ identity, accountPlacement: true });
        const guest = state === 'guest-read' || state === 'guest-explicit-read' || state === 'guest-write';
        // The mounted pane runs on a chosen Machine: a read stays there while that Machine offers the Action.
        // A page open on somebody else's Machine: a person who may only use it has their Account work run by their own.
        const pageWrite = state === 'account-projection-use-page-write';
        const pageRole = state === 'account-projection-use-page' || pageWrite ? 'use' : state === 'account-projection-manage-page' ? 'manage' : undefined;
        const chosenMachineId = state === 'account-projection-chosen' ? 'usable'
            : state === 'account-projection-chosen-unavailable' || pageRole ? 'fixture' : undefined;
        const expectedMachineId = pageRole === 'manage' ? 'fixture' : 'usable';
        const placementPress = state === 'no-computers' || state === 'none' || state === 'unreadable' || state === 'offers-action';
        const accountProjection = state === 'account-projection' || state === 'account-projection-explicit' || chosenMachineId !== undefined;
        const receiverOccurrence = 'happier.scm.forge.github:79';
        const accountCustody = JSON.stringify(['fixture-package', identity.pluginId, '1.2.3']);
        const artifactFailure = { errorCode: 'artifact_source_unavailable', error: 'artifact_source_unavailable' };
        let effects = 0;
        let localEffects = 0;
        let receivedOccurrenceId: string | undefined;
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://server-client-action',
            serverIdentityId: 'srv_client_action', accountId: lifetime.scope.accountId, machineId: 'usable',
            actionId: 'action.invoke', tokenEpoch: 0, execute: request => {
                if (state === 'guest-read') expect(request).not.toHaveProperty('expectedContributorOccurrenceId', 'placement-fixture');
                if (accountProjection) receivedOccurrenceId = ActionInvokeInputSchema.parse(request).expectedContributorOccurrenceId;
                effects++;
                if (state === 'lost-answer') throw new Error('Machine response lost after the effect');
                return { selected: 'usable' };
            } });
        const fixtureBoundary = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://server-client-action',
            serverIdentityId: 'srv_client_action', accountId: lifetime.scope.accountId, machineId: 'fixture',
            actionId: 'action.invoke', tokenEpoch: 0, execute: () => ({ selected: 'fixture' }),
            ...(pageRole ? { custodian: { accountId: 'otto', displayName: 'Otto' }, sharedMachineRole: pageRole } : {}),
            ...(guest ? { failure: () => artifactFailure } : {}) });
        const offline = state === 'offline' || state === 'explicit-offline';
        const machineIds = state === 'no-computers' ? []
            : state === 'none' ? ['fixture'] : state === 'offers-action' ? ['usable'] : ['fixture', 'usable'];
        const machines = machineIds.map(id => createMachineFixture({ id, createdAt: id === 'fixture' ? 2 : 1,
            active: !offline || id !== 'fixture', activeAt: id === 'fixture' && offline ? 0 : Date.now(),
            access: (pageRole && id === 'fixture' ? fixtureBoundary : boundary).machine.access }));
        publishMachineActivityForTest(machines);
        getStorage().setState({ machines: Object.fromEntries(machines.map(machine => [machine.id, machine])),
            machineListByServerId: { [lifetime.scope.serverId]: machines }, machineListStatusByServerId: { [lifetime.scope.serverId]: 'idle' } });
        daemonRpc.mockImplementation(async (request: { method: string; machineId: string; payload?: { sectionRead?: { digest: string; offset: number; includeDigests?: readonly string[] } } }) => {
            if (request.method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return undefined;
            if (state === 'unreadable' && request.machineId === 'usable') throw new Error('Projection transport unavailable');
            const usable = request.machineId === 'usable';
            const snapshot = buildDeferredDaemonProjectionSections({ protocolVersion: 1, projectionDigest: (usable ? 'a' : 'b').repeat(64), projection: {
                v: 2, generation: 1, installedPackagesById: {}, agentsById: {}, resourcesById: {}, settingsById: {}, familiesById: {}, diagnostics: [],
                actionsById: usable || state === 'unavailable' || state === 'offline' || state === 'account-projection-chosen' || guest
                    ? { 'acme.placement/read': { ...action, available: usable || state === 'offline' || state === 'account-projection-chosen',
                        ...(accountProjection ? { occurrenceId: receiverOccurrence } : {}),
                        ...(guest ? { occurrenceId: `placement-${request.machineId}`, readOnly: state !== 'guest-write' } : {}) } } : {},
            } });
            const read = request.payload?.sectionRead;
            return read ? snapshot.read(read.digest, read.offset, read.includeDigests) : snapshot.manifest;
        });
        network.setHttpResponder(async (url, init) => {
            const endpoint = new URL(String(url));
            if (endpoint.pathname === '/v1/machines/read-batch') {
                return createMachineReadBatchResponseFixture(init?.body, id =>
                    [boundary, fixtureBoundary].find(item => item.machine.id === id)?.machine ?? null);
            }
            const addressed = endpoint.pathname.startsWith('/v1/actions/') && typeof init?.body === 'string'
                ? JSON.parse(init.body) : null;
            const receiver = (addressed?.envelope?.target ?? addressed?.target)?.machineId === 'fixture'
                ? fixtureBoundary : boundary;
            return await receiver.handle(endpoint, init)
                ?? await fixtureBoundary.handle(endpoint, init)
                ?? createEmptyAccountBootstrapHttpResponse(endpoint.pathname, init);
        });
        accountBrowserRelay.enabled = true;
        const accountActivation = accountProjection || placementPress ? createClientActionActivation({
            pluginId: identity.pluginId, localId: identity.localId, accountPlacement: true, accountLifetime: lifetime,
            occurrenceId: accountCustody, readOnly: !pageWrite,
            ...(placementPress || pageWrite ? {} : { sessionTarget: { field: 'sessionIds.*', cardinality: 'many' as const } }),
            accountHandler: () => {
                if (!placementPress) throw new Error('Browser read set must use the Machine');
                localEffects++;
                return { selected: 'app' };
            },
        }) : undefined;
        try {
            if (accountActivation && !pageWrite) await accountActivation.composition.reconcile([accountActivation.activation]);
            for (const machine of machines) {
                if (!machine.active || placementPress || state === 'cold' || state === 'explicit' || state === 'explicit-offline'
                    || state === 'account-projection-explicit') continue;
                const answer = await loadDaemonMergedProjectionCacheEntry({ machineId: machine.id, serverId: account.serverId,
                    accountLifetime: account.accountLifetime, sections: ['actionsById'], reuseFreshReady: true });
                expect(answer, JSON.stringify(answer)).toMatchObject({ kind: 'ready' });
            }
            const reads = network.requests.length;
            if (accountActivation) {
                const outcome = await dispatchPluginSurfaceAction({
                    action: identity, input: placementPress ? {} : { sessionIds: ['session-1'] }, clientAction: {},
                    resolveContributedAction: resolveExactClientAction(accountActivation.action),
                    pluginUiProjection: accountActivation.projection,
                    ...(chosenMachineId ? { contributedAction: { machineId: chosenMachineId, serverId: lifetime.scope.serverId, accountLifetime: lifetime } } : {}),
                    ...(pageRole ? { callerPluginId: identity.pluginId, callerContributionLocalId: 'page', actionAccountLifetime: lifetime,
                        callerPageOrigin: { kind: 'account' as const },
                        callerBinding: { pluginId: identity.pluginId, contributionLocalId: 'page', occurrenceId: accountCustody } } : {}),
                    hostAction: { execute: async () => { throw new Error('No local Action effect'); }, context: {
                        serverId: lifetime.scope.serverId,
                        ...(state === 'account-projection-explicit'
                            ? { externalActionTarget: { kind: 'machine', machineId: 'usable' } } : {}),
                    } },
                });
                if (placementPress) {
                    if (state === 'unreadable') {
                        expect(outcome).toMatchObject({ ok: false, code: 'target_unavailable', reason: 'target_unavailable' });
                        expect(localEffects).toBe(0);
                    } else {
                        const expected = state === 'offers-action' ? 'usable' : 'app';
                        expect(outcome).toEqual({ ok: true, result: { selected: expected } });
                        expect(localEffects).toBe(expected === 'app' ? 1 : 0);
                    }
                    expect(effects).toBe(state === 'offers-action' ? 1 : 0);
                    return;
                }
                expect(outcome).toEqual({ ok: true, result: { selected: expectedMachineId } });
                expect(receivedOccurrenceId).toBe(expectedMachineId === 'usable' && !pageWrite ? accountCustody : undefined);
                expect(effects).toBe(expectedMachineId === 'usable' ? 1 : 0);
                if (pageRole === 'manage') return;
                expect(network.requests.filter(request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
                    && !(request.payload as { sectionRead?: unknown }).sectionRead)).toHaveLength(state === 'account-projection-explicit' ? 0 : 2);
                return;
            }
            const local = vi.fn(() => 'local replay');
            const result = executeContributedActionAtRuntimeHost({ accountScope: lifetime.scope, action: identity,
                execution: { target: 'account', account: { artifactId: 'fixture', exportName: 'activate' } }, input: {},
                ...(guest ? { sourceMachineId: 'fixture', expectedContributorOccurrenceId: 'placement-fixture',
                    readOnly: state !== 'guest-write' } : {}),
                context: { serverId: lifetime.scope.serverId, runtimeAccountId: lifetime.scope.accountId, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                    ...(state === 'explicit' || state === 'explicit-offline' || state === 'guest-explicit-read'
                        ? { externalActionTarget: { kind: 'machine' as const, machineId: state === 'explicit' ? 'usable' : 'fixture' } } : {}) },
                signal: new AbortController().signal, executeLocal: local });
            if (state === 'explicit-offline') await expect(result).rejects.toMatchObject({ code: 'machine_unreachable' });
            else if (state === 'guest-explicit-read' || state === 'guest-write') await expect(result).rejects.toMatchObject({ code: artifactFailure.errorCode });
            else if (state === 'lost-answer') await expect(result).rejects.toMatchObject({ code: 'outcome_unknown' });
            else await expect(result).resolves.toEqual({ selected: 'usable' });
            expect(local).not.toHaveBeenCalled();
            expect(effects).toBe(state === 'explicit-offline' || state === 'guest-explicit-read' || state === 'guest-write' ? 0 : 1);
            if (state === 'cold') {
                expect(network.requests.filter(request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
                    && !(request.payload as { sectionRead?: unknown }).sectionRead)).toHaveLength(2);
            } else expect(network.requests.length).toBe(reads);
        } finally {
            accountBrowserRelay.enabled = false; await accountActivation?.composition.unload(); account.dispose(); lifetime.retire();
            getStorage().setState({ machines: previous.machines, machineListByServerId: previous.machineListByServerId,
                machineListStatusByServerId: previous.machineListStatusByServerId });
        }
    });

    it.each([
        { action: 'tasks.internal.create', fields: { title: 'Keep my draft' } },
        { action: 'tasks.internal.edit', fields: { title: 'Keep my edit' }, taskId: 'draft-target', expectedVersion: 1 },
    ] as const)('reports an offline Home before $action can write', async ({ action, ...draft }) => {
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const { createPluginSurfaceActionFailureError, projectPluginActionFailure } = await import('./actionFailure');
        const { triageTaskWriteInvocationFailureV1 } = await import('../../../../../../packages/plugins/triage/src/actions/taskWriteFailure');
        const { presentActionExecutionFailure } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
        const { t } = await import('@/text');
        const home = rpcHomes.get('server-client-action')!;
        const execute = createFrontDoorActionExecute();
        const press = () => execute.confirmed(action, draft, {
            serverId: home.id, expectedAccountId: home.accountId, surface: 'ui', authority: 'present_user',
        });
        const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
        network.setHttpResponder(async url => {
            const address = new URL(String(url));
            if (address.origin === home.serverUrl && address.pathname === '/v2/account/settings') {
                throw new TypeError('Failed to fetch', { cause: refused });
            }
            return null;
        });
        const outcome = await press();
        expect(outcome).toMatchObject({ ok: false, errorCode: 'server_unreachable' });
        if (outcome.ok) throw new Error('Expected the Home connection to fail');
        const failure = projectPluginActionFailure({ ...outcome, code: outcome.errorCode, message: outcome.error });
        const result = triageTaskWriteInvocationFailureV1(createPluginSurfaceActionFailureError(failure));
        expect(result).toMatchObject({ kind: 'failed', failure: { class: 'transient', code: 'server_unreachable' } });
        if (result.kind !== 'failed') throw new Error('Expected a retryable failure before dispatch');
        expect(presentActionExecutionFailure({ ok: false, errorCode: result.failure.code }).reason)
            .toBe(t('settingsPlugins.targetSelection.unreachableThisHome'));
        expect(network.httpRequests.filter(request => request.url.includes('/v1/tasks') || request.url.includes('/v1/kv'))).toEqual([]);

        if (action !== 'tasks.internal.create') return;
        const { decodeBase64StoredJsonContentEnvelope } = await import('@/sync/encryption/base64StoredJsonContent');
        const rows = new Map<string, { key: string; version: number; value: string }>();
        network.setHttpResponder(async (url, init) => {
            const { pathname } = new URL(String(url));
            if (pathname === '/v1/kv/bulk') {
                const { keys } = JSON.parse(String(init?.body)) as { keys: string[] };
                return Response.json({ values: keys.flatMap(key => rows.get(key) ?? []) });
            }
            if (pathname === '/v1/kv' && init?.method === 'POST') {
                const { mutations } = JSON.parse(String(init.body)) as import('@/sync/api/account/apiKv').KvMutateRequest;
                const results = mutations.map(({ key, value, version }) => {
                    expect(version).toBe(rows.get(key)?.version ?? -1);
                    if (value === null) throw new Error('Did not expect to delete a Task');
                    const row = { key, value, version: version + 1 };
                    rows.set(key, row);
                    return { key, version: row.version };
                });
                return Response.json({ success: true, results });
            }
            return createEmptyAccountBootstrapHttpResponse(pathname, init);
        });
        expect(await press()).toMatchObject({ ok: true, result: { status: 'applied', todo: draft.fields } });
        const tasks = [...rows.values()].filter(row => row.key.startsWith('todo.') && row.key !== 'todo.index');
        expect(tasks.map(row => decodeBase64StoredJsonContentEnvelope(row.value)))
            .toEqual([expect.objectContaining({ t: 'plain', v: expect.objectContaining(draft.fields) })]);
    });

    it('names an offline Home when only the Task request finds out', async () => {
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const home = rpcHomes.get('server-client-action')!;
        const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
        network.setHttpResponder(async (url, init) => {
            const { pathname } = new URL(String(url));
            if (pathname.startsWith('/v1/kv') || pathname.startsWith('/v1/tasks')) throw new TypeError('Failed to fetch', { cause: refused });
            return createEmptyAccountBootstrapHttpResponse(pathname, init);
        });
        expect(await createFrontDoorActionExecute().confirmed('tasks.internal.edit',
            { fields: { title: 'Keep my edit' }, taskId: 'draft-target', expectedVersion: 1 },
            { serverId: home.id, expectedAccountId: home.accountId, surface: 'ui', authority: 'present_user' },
        )).toMatchObject({ ok: true, result: { status: 'failed', reason: 'server_unreachable' } });
    });

    it('retains the Account refusal proof through the HTTP carrier and client invocation', async () => {
        const { executeContributedActionAtRuntimeHost } = await import('./accountActionPlacement');
        const { createPluginSurfaceActionFailureError, projectClientActionInvocationFailure } = await import('./actionFailure');
        const { triageTaskWriteInvocationFailureV1 } = await import('../../../../../../packages/plugins/triage/src/actions/taskWriteFailure');
        const { createPluginActionInvocation } = await import('@happier-dev/protocol/plugins/actions/invocation');
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const home = rpcHomes.get('server-client-action')!;
        const lifetime = clientAccountLifetime(home.id);
        const code = 'plugin_action_current_intent_mismatch';
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://server-client-action',
            serverIdentityId: 'srv_client_action', accountId: lifetime.scope.accountId, machineId: 'machine-local',
            actionId: 'action.invoke', tokenEpoch: 0, failure: () => ({ errorCode: code, error: code,
                details: { name: 'PluginError', code, message: code, actionHandlerInvocation: 'notStarted' } }),
            execute: () => ({ ok: false, errorCode: code, error: code,
                details: { name: 'PluginError', code, message: code, actionHandlerInvocation: 'notStarted' } }),
        });
        network.setHttpResponder(async (url, init) => await boundary.handle(new URL(String(url)), init)
            ?? createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init));
        try {
            const declaration = { readOnly: false };
            const invocation = createPluginActionInvocation({ pluginId: 'acme.releases', localId: 'publish', declaration,
                occurrenceSignal: new AbortController().signal, isCurrent: () => true });
            const result = await invocation.invoke({}, { handler: () => executeContributedActionAtRuntimeHost({
                accountScope: lifetime.scope, action: { pluginId: 'acme.releases', localId: 'publish' },
                execution: { target: 'account', account: { artifactId: 'fixture', exportName: 'publish' } }, input: {},
                context: { surface: 'plugin', authority: 'account_automation', actionRequestId: 'account-refusal-request-1',
                    externalActionTarget: { kind: 'machine', machineId: boundary.machine.id } },
                signal: new AbortController().signal, executeLocal: () => { throw new Error('Expected relay'); },
            }) });
            expect(result.status).toBe('failed');
            if (result.status === 'executed') throw new Error('Expected refusal');
            const outcome = projectClientActionInvocationFailure(result, declaration, {});
            expect(outcome).toMatchObject({ requestId: 'account-refusal-request-1' });
            expect(triageTaskWriteInvocationFailureV1(createPluginSurfaceActionFailureError(outcome)))
                .toMatchObject({ kind: 'refused', reason: code, requestId: 'account-refusal-request-1' });
        } finally { lifetime.retire(); }
    });

    it('keeps a deferred approval out of the selected Machine Action result', async () => {
        const { executeContributedActionAtRuntimeHost } = await import('./accountActionPlacement');
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const home = rpcHomes.get('server-client-action')!;
        const lifetime = clientAccountLifetime(home.id);
        const action = { pluginId: 'acme.releases', localId: 'publish' };
        const requestId = 'account-pending-request-1';
        const execute = vi.fn(() => ({
            kind: 'approval_request_created', artifactId: 'pending-approval', actionId: 'action.invoke',
        }));
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://server-client-action',
            serverIdentityId: 'srv_client_action', accountId: lifetime.scope.accountId, machineId: 'machine-local',
            actionId: 'action.invoke', tokenEpoch: 0, execute,
        });
        network.setHttpResponder(async (url, init) => await boundary.handle(new URL(String(url)), init)
            ?? createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init));
        try {
            await expect(executeContributedActionAtRuntimeHost({ accountScope: lifetime.scope, action,
                execution: { target: 'account', account: { artifactId: 'fixture', exportName: 'publish' } }, input: {},
                context: { surface: 'plugin', authority: 'account_automation', actionRequestId: requestId,
                    externalActionTarget: { kind: 'machine', machineId: boundary.machine.id } },
                signal: new AbortController().signal, executeLocal: () => { throw new Error('Expected relay'); },
            })).rejects.toMatchObject({ code: 'approval_request_created', details: { artifactId: 'pending-approval', requestId } });
            expect(execute).toHaveBeenCalledOnce();
        } finally { lifetime.retire(); }
    });

    it.each([
        { label: 'mounted page', activeOwnHostedUi: true as const, surface: 'ui' as const },
        { label: 'non-mounted caller', activeOwnHostedUi: undefined, surface: 'plugin' as const },
    ])('returns a nested approval receipt to the $label caller', async ({ activeOwnHostedUi, surface }) => {
        const { executeContributedActionAtRuntimeHost } = await import('./accountActionPlacement');
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const home = rpcHomes.get('server-client-action')!;
        const lifetime = clientAccountLifetime(home.id);
        const action = { pluginId: 'acme.releases', localId: 'publish' };
        const requestId = `account-nested-handoff-${surface}`;
        const execute = vi.fn(() => ({
            kind: 'approval_request_created', artifactId: 'pending-handoff-approval', actionId: 'session.input.handoff',
        }));
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://server-client-action',
            serverIdentityId: 'srv_client_action', accountId: lifetime.scope.accountId, machineId: 'machine-local',
            actionId: 'action.invoke', tokenEpoch: 0, execute,
        });
        network.setHttpResponder(async (url, init) => await boundary.handle(new URL(String(url)), init)
            ?? createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init));
        try {
            await expect(executeContributedActionAtRuntimeHost({ accountScope: lifetime.scope, action,
                execution: { target: 'account', account: { artifactId: 'fixture', exportName: 'handoff' } }, input: {},
                ...(activeOwnHostedUi === undefined ? {} : { activeOwnHostedUi }),
                context: { surface, authority: 'account_automation', actionRequestId: requestId, actionCaller: { kind: 'plugin', pluginId: action.pluginId, contributionLocalId: action.localId },
                    externalActionTarget: { kind: 'machine', machineId: boundary.machine.id } },
                signal: new AbortController().signal, executeLocal: () => { throw new Error('Expected relay'); },
            })).resolves.toEqual({ kind: 'approval_request_created', artifactId: 'pending-handoff-approval', actionId: 'session.input.handoff' });
            expect(execute).toHaveBeenCalledOnce();
        } finally { lifetime.retire(); }
    });

    it('returns a nested approval receipt from direct local placement', async () => {
        const { executeContributedActionAtRuntimeHost } = await import('./accountActionPlacement');
        const home = rpcHomes.get('server-client-action')!;
        const lifetime = clientAccountLifetime(home.id);
        try {
            const result = executeContributedActionAtRuntimeHost({ accountScope: lifetime.scope,
                action: { pluginId: 'acme.releases', localId: 'publish' },
                execution: { target: 'account', invokingUi: true, account: { artifactId: 'fixture', exportName: 'publish' } }, input: {},
                context: { surface: 'plugin', authority: 'account_automation' },
                signal: new AbortController().signal, executeLocal: () => ({
                    kind: 'approval_request_created', artifactId: 'direct-nested-approval', actionId: 'session.input.handoff',
                }),
            });
            expect(result).toEqual({ kind: 'approval_request_created', artifactId: 'direct-nested-approval', actionId: 'session.input.handoff' });
        } finally { lifetime.retire(); }
    });

    it.each([
        { code: 'plugin_action_current_intent_unavailable', actionHandlerInvocation: 'notStarted', kind: 'refused' },
        { code: 'plugin_action_outcome_unknown', actionHandlerInvocation: undefined, kind: 'uncertain' },
    ] as const)('retains the daemon dispatch evidence for a nested source refusal ($kind)', async ({ code, actionHandlerInvocation, kind }) => {
        const { createPluginSurfaceActionFailureError } = await import('./actionFailure');
        const { triageTaskWriteInvocationFailureV1 } = await import('../../../../../../packages/plugins/triage/src/actions/taskWriteFailure');
        // The daemon RPC is a process boundary; the real dispatcher, error
        // projection and Triage outcome owner remain underneath this response.
        const requestId = 'nested-source-transport-refusal';
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true, result: { ok: false, code, requestId,
                ...(actionHandlerInvocation ? { actionHandlerInvocation } : {}) },
        }));
        const outcome = await dispatchPluginSurfaceAction({ action: { pluginId: 'acme.releases', localId: 'publish' },
            input: {},
            hostAction: { execute: vi.fn(), context: { authority: 'present_user' } },
            resolveContributedAction: resolveConfirmedDaemonTargetAction,
            requestCurrentIntent: async ({ fingerprint }) => ({ status: 'approved', fingerprint }),
            contributedAction: { machineId: 'machine-1', execute: contributed },
        });
        expect(contributed).toHaveBeenCalledExactlyOnceWith('machine-1', expect.objectContaining({ presentUserIntent: 'confirmed' }));
        expect(outcome.ok).toBe(false);
        if (outcome.ok) throw new Error('Expected source refusal');
        expect(triageTaskWriteInvocationFailureV1(createPluginSurfaceActionFailureError(outcome)))
            .toMatchObject(kind === 'refused' ? { kind, reason: code, retryable: false, requestId }
                : { kind, failure: { class: 'unknown', code, requestId } });
    });

    it('preserves the Source refusal for addressed Capture Detail without a collector Machine grant', async () => {
        const { DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1, DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1 } =
            await import('@happier-dev/protocol/actions/actionIdsDatabaseV1');
        const { ExternalActionExecutionAuthorizationRequestV1Schema } =
            await import('@happier-dev/protocol/actions/externalActionApi');
        const home = rpcHomes.get('server-client-action')!;
        const source = { kind: 'environment', serverId: home.serverIdentityId, environmentId: 'source-only-environment' } as const;
        const lifetime = clientAccountLifetime(home.id);
        const machineId = 'collector-without-machine-grant';
        const authorizations: unknown[] = [];
        network.setHttpResponder(async (url, init) => {
            const endpoint = new URL(String(url));
            if (endpoint.pathname === '/v1/actions/action.invoke/execution-authorization') {
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
                const { envelope } = request;
                authorizations.push({ machineId: request.machineId, admission: envelope.v === 2 ? envelope.deploymentReadAdmission : null });
                return Response.json({ error: 'credential_scope_denied', requestId: envelope.requestId }, { status: 403 });
            }
            return createEmptyAccountBootstrapHttpResponse(endpoint.pathname, init);
        });
        const reads = [
            { actionId: DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1, input: { source, id: 'query-id' } },
            { actionId: DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1, input: { source, id: 'log-id', kind: 'log' } },
            { actionId: DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1, input: { source, traceId: 'trace-id' } },
        ] as const;
        for (const { actionId, input } of reads) {
            const outcome = await dispatchPluginSurfaceActionImpl({
                action: parseQualifiedPluginActionId(actionId)!,
                input,
                invocationSurface: 'ui',
                actionAccountLifetime: lifetime,
                contributedAction: { machineId, serverId: home.id },
                hostAction: { execute: async () => { throw new Error('No local Action effect'); }, context: {
                    serverId: home.id, serverIdentityId: home.serverIdentityId, runtimeAccountId: home.accountId,
                    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                } },
            });
            expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: false, code: 'credential_scope_denied' });
        }
        expect(authorizations).toEqual(reads.map(({ actionId }) => ({ machineId, admission: {
            actionId: 'action.invoke', action: parseQualifiedPluginActionId(actionId),
            telemetryCollector: { serverId: source.serverId, environmentIds: [source.environmentId] },
        } })));
    });

    async function mountCollectorIssueAccount(
        home: Awaited<ReturnType<typeof network.addHome>>,
        definition: Parameters<typeof ingestPluginManifestV2>[0],
        contributionId: string,
    ) {
        await setActiveServer({ serverId: home.id });
        const lifetime = clientAccountLifetime(home.id, home.accountId);
        const parsed = ingestPluginManifestV2(definition);
        if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
        publishClientActionAvailabilityFixture(lifetime.scope, parsed.manifest);
        const selected = readPluginAccountAvailability(lifetime.scope).readCurrentAccountExecution(parsed.manifest.id);
        if (selected.kind !== 'available') throw new Error('Expected the Account renderer to be admitted');
        const controller = createBoundPluginSurfaceController({ facts: {
            pluginId: parsed.manifest.id, contributionId, surfaceId: 'environment-member-issue',
            placement: 'appSurface', platform: 'web', rendererKind: 'reactNative',
            serverId: home.id, occurrenceId: selected.custodyId,
            accountExecutionOrigin: { ...lifetime.scope, custodyId: selected.custodyId, sourceCustody: selected.sourceCustody },
            accountLifetime: lifetime, interactionEnabled: true, daemonInteractionEnabled: false,
        } });
        onTestFinished(() => {
            controller.dispose();
            clearPluginAccountAvailabilityProjection(lifetime.scope);
        });
        expect(controller.isRequesterAdmitted()).toBe(true);
        expect(controller.canInteractWithDaemon()).toBe(false);
        return controller;
    }

    it('sends a mounted issue member’s occurrence, trace and full log reads to the addressed collector as the viewer', async () => {
        const { DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1, DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1,
            TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1 } =
            await import('@happier-dev/protocol/actions/actionIdsDatabaseV1');
        const { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationRequestV1Schema } =
            await import('@happier-dev/protocol/actions/externalActionApi');
        const home = await network.addHome('https://mounted-issue.test', 'environment-viewer', { serverIdentityId: 'srv_mounted_issue' });
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/telemetry/src/manifest');
        const controller = await mountCollectorIssueAccount(home, PLUGIN_MANIFEST, 'exception-detail');
        const carrier = await physicalHostApiCarrier('react-native', controller.hostApi, controller.isCurrent,
            'plain', controller.surfaceContext, true);
        onTestFinished(carrier.dispose);
        const action = parseQualifiedPluginActionId(TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1)!;
        const { AUTHORITY_CEILING_HEADER_V1 } = await import('@happier-dev/protocol/actions/invocationAuthority');
        const mintPath = bindExternalActionExecutionAuthorizationHttpPathV1('action.invoke');
        const admissions: unknown[] = [];
        network.setHttpResponder(async (url, init) => {
            const endpoint = new URL(String(url));
            if (endpoint.pathname !== mintPath) return createEmptyAccountBootstrapHttpResponse(endpoint.pathname, init);
            const { machineId, envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
            admissions.push({ machineId, ceiling: new Headers(init?.headers).get(AUTHORITY_CEILING_HEADER_V1),
                admission: envelope.v === 2 ? envelope.deploymentReadAdmission : null });
            return Response.json({ error: 'credential_scope_denied', requestId: envelope.requestId }, { status: 403 });
        });

        const source = { kind: 'environment', serverId: home.id, environmentId: 'environment' };
        const reads = [
            { action, input: { serverId: home.id, environmentId: source.environmentId, issueId: 'exact-issue',
                page: { limit: 1 }, window: { since: 0, until: 3000, bucketMs: 1000 } } },
            { action, input: { serverId: home.id, environmentId: source.environmentId, issueId: 'exact-issue',
                page: { limit: 1 }, occurrenceId: 'exact-occurrence', detailOnly: true } },
            { action: parseQualifiedPluginActionId(DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1)!,
                input: { source, traceId: 'request-trace', page: { limit: 1 } } },
            { action: parseQualifiedPluginActionId(DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1)!,
                input: { source, id: 'request-log', kind: 'log' } },
        ];
        const results = [];
        for (const read of reads) {
            results.push(await carrier.api.executeAction(read.action, {
                ...read.input, memberCollectorId: 'environment-collector',
            }).catch(error => error));
        }

        expect(admissions, JSON.stringify(results)).toEqual(reads.map(read => ({ machineId: 'environment-collector', ceiling: 'account_automation', admission: {
            actionId: 'action.invoke', action: read.action,
            telemetryCollector: { serverId: home.serverIdentityId, environmentIds: [source.environmentId] },
        } })));
        expect(network.httpRequests.filter(entry => new URL(entry.url).pathname === mintPath))
            .toEqual(reads.map(() => ({ url: new URL(mintPath, home.serverUrl).href, token: `Bearer ${home.token}`, method: 'POST' })));
        expect(results).toMatchObject(reads.map(() => ({ code: 'credential_scope_denied' })));
        expect(daemonRpc).not.toHaveBeenCalled();
    });

    it('sends a mounted Environment deployer’s pressed status control to its collector', async () => {
        const { TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1 } =
            await import('@happier-dev/protocol/actions/actionIdsDatabaseV1');
        const { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationRequestV1Schema } =
            await import('@happier-dev/protocol/actions/externalActionApi');
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/triage/src/manifest');
        const home = await network.addHome('https://mounted-issue-status.test', 'environment-deployer',
            { serverIdentityId: 'srv_mounted_issue_status' });
        const controller = await mountCollectorIssueAccount(home, PLUGIN_MANIFEST, 'entry-detail');
        const controls = controller.actionControls;
        if (!controls) throw new Error('Expected mounted Action controls');
        const action = parseQualifiedPluginActionId(TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1)!;
        const collectorId = 'environment-status-collector';
        const environment = createDeploymentEnvironmentHeaderV1({ id: 'environment', serverId: home.serverIdentityId,
            projectSourceId: 'project', contentArtifactId: 'environment-artifact',
            owner: { kind: 'account', accountId: 'environment-owner' }, telemetryMachineId: collectorId, deployerMode: 'chosen',
            capabilities: { role: 'deployer', read: true, deploy: true, editData: false, manage: false,
                manageBindings: false, manageTargets: false, delete: false } });
        const { AUTHORITY_CEILING_HEADER_V1 } = await import('@happier-dev/protocol/actions/invocationAuthority');
        const mintPath = bindExternalActionExecutionAuthorizationHttpPathV1('action.invoke');
        const admissions: unknown[] = [];
        network.setHttpResponder(async (url, init) => {
            const endpoint = new URL(String(url));
            if (endpoint.pathname === '/v1/deployments/environments') return Response.json({
                ok: true, items: [environment], nextCursor: null, coverage: 'complete',
            });
            if (endpoint.pathname !== mintPath) return createEmptyAccountBootstrapHttpResponse(endpoint.pathname, init);
            const { machineId, envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
            admissions.push({ machineId, ceiling: new Headers(init?.headers).get(AUTHORITY_CEILING_HEADER_V1), target: envelope.target,
                contributedAction: envelope.v === 2 ? envelope.contributedAction : undefined,
                telemetryCollectorCodec: envelope.v === 2 ? envelope.telemetryCollectorCodec : undefined,
                payloadType: envelope.v === 2 ? envelope.payload.t : undefined,
                admission: envelope.v === 2 ? envelope.deploymentReadAdmission : undefined });
            return Response.json({ error: 'credential_scope_denied', requestId: envelope.requestId }, { status: 403 });
        });
        const onSettled = vi.fn();
        const input = { serverId: home.id, environmentId: environment.id,
            issueId: 'exact-issue', action: 'resolve' };
        await controls.commit({ action, prepare: () => ({ input }), onSettled }, 'resolve');

        expect(admissions, JSON.stringify({ settled: onSettled.mock.calls, http: network.httpRequests,
            rpc: daemonRpc.mock.calls })).toEqual([{ machineId: collectorId, ceiling: null,
            target: { kind: 'machine', machineId: collectorId }, contributedAction: action,
            telemetryCollectorCodec: true, payloadType: 'encrypted', admission: {
                actionId: 'action.invoke', action,
                telemetryCollector: { serverId: home.serverIdentityId, environmentIds: [environment.id] },
            } }]);
        expect(network.httpRequests.filter(entry => new URL(entry.url).pathname === mintPath))
            .toEqual([{ url: new URL(mintPath, home.serverUrl).href, token: `Bearer ${home.token}`, method: 'POST' }]);
        expect(onSettled).toHaveBeenCalledOnce();
        expect(onSettled.mock.calls[0]?.[0]).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
        expect(daemonRpc).not.toHaveBeenCalled();
    });

    it('lets the daemon Environment admission request UI confirmation without a second UI policy read', async () => {
        let approvalRequired = false;
        let environmentReads = 0;
        network.setHttpResponder(async (url, init) => {
            if (new URL(String(url)).pathname.includes('/deployments/environments/')) environmentReads++;
            return createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init);
        });
        const contributed = vi.fn<PluginSurfaceContributedActionTransport>(async (_machine, options) => {
            if (approvalRequired && options.presentUserIntent !== 'confirmed') return {
                supported: true, result: { ok: false, code: 'plugin_action_current_intent_unavailable',
                    actionHandlerInvocation: 'notStarted' },
            };
            return { supported: true, result: { ok: true, result: { published: true } } };
        });
        const requestCurrentIntent = vi.fn(async ({ fingerprint }: Readonly<{ fingerprint: string }>) => ({
            status: 'approved' as const, fingerprint,
        }));
        const dispatch = () => dispatchPluginSurfaceAction({ action: { pluginId: 'acme.releases', localId: 'publish' },
            input: { serverId: 'server-composed', environmentId: 'preview-child' },
            resolveContributedAction: identity => ({ ...resolveConfirmedDaemonTargetAction(identity), approvalScope: 'environment' as const }),
            requestCurrentIntent, contributedAction: { machineId: 'machine-1', serverId: 'server-composed', execute: contributed },
        });
        expect(await dispatch()).toMatchObject({ ok: true, result: { published: true } });
        expect(requestCurrentIntent).not.toHaveBeenCalled();
        approvalRequired = true;
        expect(await dispatch()).toMatchObject({ ok: true, result: { published: true } });
        expect(requestCurrentIntent).toHaveBeenCalledOnce();
        expect(contributed).toHaveBeenCalledTimes(3);
        expect(environmentReads).toBe(0);
    });

    it.each([true, false])('lets a Home Environment Action ask for confirmation only with handler refusal proof (%s)', async hasProof => {
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const home = rpcHomes.get('server-client-action')!;
        const code = 'plugin_action_current_intent_unavailable';
        const action = { pluginId: 'acme.releases', localId: 'publish' };
        const input = { environmentId: 'preview-child' };
        let publications = 0;
        const boundary = await createExternalActionAccountHttpBoundary({
            serverUrl: home.serverUrl, serverIdentityId: 'srv_client_action', accountId: home.accountId,
            machineId: 'machine-local', actionId: 'action.invoke', tokenEpoch: 0, requesterInvocation: 'optional',
            execute: (_value, context) => {
                if (!context.invocation?.presentUserConfirmation) return { refused: true };
                publications++;
                return { published: true };
            },
            failure: result => result && typeof result === 'object' && 'refused' in result ? {
                errorCode: code, error: code, effectAttempted: false,
                details: { name: 'PluginError', code, message: code, ...(hasProof ? { actionHandlerInvocation: 'notStarted' } : {}) },
            } : null,
        });
        network.setHttpResponder(async (url, init) => await boundary.handle(new URL(String(url)), init)
            ?? createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init));
        const requestCurrentIntent = vi.fn(async ({ fingerprint }: Readonly<{ fingerprint: string }>) => {
            expect(publications).toBe(0);
            return { status: 'approved' as const, fingerprint };
        });
        const outcome = await dispatchPluginSurfaceAction({ action, input,
            resolveContributedAction: identity => ({ ...resolveConfirmedDaemonTargetAction(identity), approvalScope: 'environment' as const }),
            requestCurrentIntent, contributedAction: { machineId: boundary.machine.id, serverId: home.id },
        });
        if (hasProof) {
            expect(outcome).toEqual({ ok: true, result: { published: true } });
            expect(requestCurrentIntent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ input }));
            expect(publications).toBe(1);
        } else {
            expect(outcome).toMatchObject({ ok: false, code, effectAttempted: false });
            expect(requestCurrentIntent).not.toHaveBeenCalled();
            expect(publications).toBe(0);
        }
    });

    it.each([
        { coldBinding: false, settlement: 'ready' },
        { coldBinding: true, settlement: 'ready' },
        { coldBinding: true, settlement: 'ready-with-account-caller' },
        { coldBinding: true, settlement: 'auto-inventory' },
        { coldBinding: true, settlement: 'auto-presence' },
        { coldBinding: true, settlement: 'auto-projection' },
        { coldBinding: true, settlement: 'auto-none' },
        { coldBinding: true, settlement: 'auto-multiple' },
        { coldBinding: true, settlement: 'auto-late-page' },
        { coldBinding: true, settlement: 'auto-computer-gone' },
        { coldBinding: true, settlement: 'auto-page-closed' },
        { coldBinding: true, settlement: 'current' },
        { coldBinding: false, settlement: 'current' },
        { coldBinding: true, settlement: 'offline' },
        { coldBinding: true, settlement: 'unavailable' },
        { coldBinding: true, settlement: 'withdrawn' },
        { coldBinding: true, settlement: 'retargeted' },
        { coldBinding: true, settlement: 'declaration-withdrawn' },
        { coldBinding: true, settlement: 'declaration-replaced' },
    ] as const)('waits for the mounted Machine settlement before nested Account continuation dispatch ($settlement, cold binding=$coldBinding)', async ({ coldBinding, settlement }) => {
        const auto = settlement.startsWith('auto-');
        const accountLifetime = auto ? clientAccountLifetime(rpcHomes.get('server-client-action')!.id) : clientAccountLifetime();
        const scope = accountLifetime.scope;
        const fleet = [1, 2].map(index => createMachineFixture({
            id: `machine-${settlement}-${index}`, activeAt: Date.now(), presenceProtocolVersion: 1,
        }));
        const autoSources = (settlement === 'auto-multiple' ? fleet : fleet.slice(0, 1)).map(row => ({
            source: { origin: { serverIdentityId: CLIENT_ACTION_ORIGIN.serverIdentityId,
                sourceRef: { machineId: row.id, pluginId: CALLER_PLUGIN_ID, sourceCustody: TARGET_SOURCE_CUSTODY } },
                serverId: scope.serverId, occurrenceId: 'machine-lease-current', version: '1.2.3' },
            releaseContent: 'matched' as const, validation: { kind: 'admitted' as const },
        }));
        if (auto) {
            const storage = getStorage();
            const { profileScope, machines, machineRecordsByServerId, machineDisplayById, machinePresenceById,
                machinePresenceByServerId, machineListByServerId, machineListStatusByServerId } = storage.getState();
            onTestFinished(() => storage.setState({ profileScope, machines, machineRecordsByServerId, machineDisplayById,
                machinePresenceById, machinePresenceByServerId, machineListByServerId, machineListStatusByServerId }));
            if (settlement === 'auto-multiple' || settlement === 'auto-none' || settlement === 'auto-projection' || settlement === 'auto-late-page') {
                await publishMachineInventoryForTest(scope, settlement === 'auto-multiple' ? fleet
                    : settlement === 'auto-none' ? [] : fleet.slice(0, 1));
            } else {
                // App hydration can publish a list before its first authoritative presence answer.
                storage.setState({ profileScope: scope, machines: {},
                    machineListByServerId: { [scope.serverId]: settlement === 'auto-presence' ? fleet.slice(0, 1) : [] },
                    machineListStatusByServerId: { [scope.serverId]: 'loading' } });
            }
        } else {
            await publishManageMachine(scope);
        }
        const currentRead = auto || settlement === 'current' || settlement === 'offline';
        const sourceId = 'acme.provider-source';
        let provider = PluginProjectedActionV2Schema.parse({ ...resolveDaemonTargetAction({ pluginId: sourceId, localId: 'list' }), surfaces: ['plugin'], readOnly: true });
        let providerCurrent = true;
        const machine = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({ supported: true,
            result: { ok: true, result: { rows: ['provider'] } } }));
        let entered = 0;
        let enteredSignal: AbortSignal | undefined;
        const target = definePlugin({ id: CALLER_PLUGIN_ID, version: '1.2.3', actions: {
            'refresh-index': { title: 'Account entry', scopes: ['global'], surfaces: ['ui'], dangerLevel: 'safe', readOnly: true,
                execution: { target: 'account', invokingUi: true, account: { artifactId: CLIENT_ACTION_TARGET.artifactId,
                    exportName: CLIENT_ACTION_TARGET.exportName } }, run: async () => null },
        } });
        const parsed = ingestPluginManifestV2(target.manifest);
        if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
        replacePluginAccountAvailabilityProjection({ scope: accountLifetime.scope, snapshot: { availabilityCursor: 1,
            materializations: [], snapshots: [], intentReads: [{ pluginId: parsed.manifest.id, response: {
                availabilityCursor: 1, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
                intent: { pluginId: parsed.manifest.id, desiredVersion: parsed.manifest.version, enabled: true,
                    offlineUiHosting: 'disabled', writableCollections: [], revision: 'one' },
                release: { ref: { pluginId: parsed.manifest.id, version: parsed.manifest.version },
                    archiveDigestSha256: `sha256:${'a'.repeat(64)}`, normalizedManifest: parsed.manifest,
                    collectionContracts: [], uiSlots: [], packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
            } }] } });
        const selected = readPluginAccountAvailability(accountLifetime.scope).readCurrentAccountExecution(CALLER_PLUGIN_ID);
        if (selected.kind !== 'available') throw new Error('Expected current Account requester custody');
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime,
            accountManifest: target.manifest, occurrenceId: selected.custodyId,
            accountHandler: async (_value, context) => {
                entered += 1;
                enteredSignal = context.signal;
                try {
                    return await context.services.actions.execute({ pluginId: sourceId, localId: 'list' }, {},
                        currentRead ? { machineAvailability: 'current' } : undefined);
                } catch (error) {
                    if ((!auto && settlement !== 'current') || !isPluginError(error)) throw error;
                    return { unavailable: error.code };
                }
            } });
        await activation.composition.unload();
        await activation.composition.reconcile([activation.activation]);
        const actionInputSelectionFactsKey = createPluginActionInputSelectionFactsPublication().publish({ targetPluginId: CALLER_PLUGIN_ID });
        const facts = { pluginId: CALLER_PLUGIN_ID, contributionId: 'panel', surfaceId: 'nested-pending-panel',
            placement: 'appSurface' as const, platform: 'web' as const, channel: 'internal' as const,
            machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId, serverId: accountLifetime.scope.serverId, occurrenceId: selected.custodyId,
            accountExecutionOrigin: { serverId: accountLifetime.scope.serverId, accountId: accountLifetime.scope.accountId,
                custodyId: selected.custodyId, sourceCustody: selected.sourceCustody },
            executionOrigin: CLIENT_ACTION_ORIGIN, accountLifetime, actionInputSelectionFactsKey,
            interactionEnabled: true, pluginUiProjection: activation.projection,
            resolveContributedAction: (identity: PluginContributionIdentityV1) => identity.pluginId === sourceId
                ? (providerCurrent ? provider : null) : resolveExactClientAction(activation.action)(identity) };
        type Admission = { daemonReady: boolean; originCurrent: boolean; pending: boolean; bound: boolean; machineId?: string;
            targetSourceCustody?: typeof selected.sourceCustody | typeof TARGET_SOURCE_CUSTODY };
        const cancellation = new AbortController();
        let projectionReady = settlement !== 'auto-projection';
        const establishingTargets = [{ serverIdentityId: CLIENT_ACTION_ORIGIN.serverIdentityId, machineId: fleet[0]!.id }];
        let selection: ReturnType<typeof usePluginMachineExecutionOriginSelection> | undefined;
        const hook = await renderHook((admission: Admission) => {
            const offline = settlement === 'offline' && !admission.daemonReady;
            const originSelection = usePluginMachineExecutionOriginSelection({ pluginId: CALLER_PLUGIN_ID, accountLifetime,
                enabled: auto, includeMachineCandidates: false, sourceCandidates: projectionReady ? autoSources : undefined,
                establishingTargets: projectionReady ? undefined : establishingTargets, autoPick: settlement !== 'auto-multiple' });
            selection = originSelection;
            const autoMachine = originSelection.selectedOrigin?.sourceRef?.machineId ?? null;
            const daemonReady = auto ? autoMachine !== null : admission.daemonReady;
            return useBoundPluginSurfaceController({
                facts: { ...facts, daemonOccurrenceId: (auto ? daemonReady : admission.bound) ? 'machine-lease-current' : undefined,
                    executionOrigin: offline || auto || settlement === 'ready-with-account-caller' ? null : facts.executionOrigin,
                    targetSourceCustody: admission.targetSourceCustody ?? selected.sourceCustody,
                    machineId: auto ? autoMachine : offline ? null : admission.machineId ?? facts.machineId,
                    ...(offline ? { homeMachineOutage: { kind: 'offline' as const, machineId: facts.machineId,
                        sentence: 'The source computer is offline.' } }
                        : !auto ? { daemonConnectionFailure: { code: 'timeout', reasonCode: 'plugin_machine_unreachable' } as const } : {}),
                    daemonReachable: daemonReady && admission.originCurrent,
                    daemonInteractionEnabled: daemonReady,
                    isDaemonConnectionPending: () => auto ? isPluginSurfaceMachineConnectionPending({
                        needsMachineExecution: true, executionLoading: originSelection.loading, targetReadRequired: false,
                        targetReadReady: false, targetReadLoading: false, machineId: autoMachine,
                    }) : admission.pending },
                binding: { executeContributedAction: machine, isExecutionOriginCurrent: () => admission.originCurrent },
            });
        }, { initialProps: { daemonReady: false, originCurrent: true, pending: settlement !== 'offline', bound: !coldBinding } });
        let unmounted = false;
        try {
            const controller = hook.getCurrent();
            if (settlement === 'auto-late-page') {
                // App Shell and Auto are ready before the page bundle opens its own
                // client and sends its first Action through the hosted bridge.
                expect(selection).toMatchObject({ loading: false, state: { kind: 'selected', selectionSource: 'auto' } });
                expect(controller.canInteractWithDaemon()).toBe(true);
                expect(entered).toBe(0);
                const { createPluginHostedWebHostApiBridgeHandler } = await import('../hostApi/hostedWebAdapter');
                const { createPluginUiHostApiClientFromTransport } = await import(
                    '../../../../../../packages/plugin-sdk/src/ui/clientTransport');
                const identity = { instanceId: 'auto-late-page', mountNonce: 'late-page-renderer' };
                const bridge = createPluginHostedWebHostApiBridgeHandler({
                    identity, surface: controller.surfaceContext, requestIdPrefix: 'late-page',
                    handleRequest: controller.hostApi.handleRequest,
                    canonicalHostApi: { identity, methods: controller.hostApi.admissionMethods,
                        surface: createPluginSurfaceContextFixture({ mount: { kind: 'destination',
                            destination: { pluginId: CALLER_PLUGIN_ID, localId: 'panel' }, container: 'rightPane' },
                            target: { kind: 'app' } }) },
                });
                let sequence = 1;
                let receive: ((reply: unknown) => void) | undefined;
                const send = (kind: Parameters<typeof bridge>[0]['kind'], payload: Parameters<typeof bridge>[0]['payload']) =>
                    bridge({ version: 1, identity, sequence: sequence++, kind, payload });
                try {
                    await send('ready', { ready: true });
                    const client = await createPluginUiHostApiClientFromTransport({ identity, signal: cancellation.signal,
                        transport: {
                            subscribe: listener => { receive = listener; return { dispose() { receive = undefined; } }; },
                            send: async payload => {
                                const response = await send('hostApi', payload);
                                if (response.kind === 'result') receive?.(response.payload);
                            },
                        },
                    });
                    await expect(client.executeAction!({ pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, {}))
                        .resolves.toEqual({ rows: ['provider'] });
                    expect(entered).toBe(1);
                    expect(machine).toHaveBeenCalledTimes(1);
                    expect(machine.mock.calls[0]?.[0]).toBe(fleet[0]!.id);
                } finally { bridge.dispose(); }
                return;
            }
            expect(controller.isRequesterAdmitted()).toBe(true);
            expect(controller.interactive).toBe(true);
            expect(controller.canInteractWithDaemon()).toBe(false);
            if (settlement === 'offline') {
                const { createNoPersistenceTriageFixture, NO_PERSISTENCE_EXTERNAL_INSTANCE_IDS } = await import(
                    '../../../../../../packages/plugins/triage/src/projection/noPersistence.test-support');
                const { createTriageListWindowStore } = await import(
                    '../../../../../../packages/plugins/triage/src/projection/listWindowStore');
                const sourceInstanceId = NO_PERSISTENCE_EXTERNAL_INSTANCE_IDS[0];
                const fixture = createNoPersistenceTriageFixture({ externalOnly: true, sourceInstanceIds: [sourceInstanceId] });
                fixture.setScan(async (...args) => {
                    const mounted = hook.getCurrent();
                    const native = createCanonicalPluginReactNativeHostApiAdapter({
                        surface: createPluginSurfaceContextFixture({ mount: { kind: 'destination',
                            destination: { pluginId: CALLER_PLUGIN_ID, localId: 'panel' }, container: 'rightPane' }, target: { kind: 'app' } }),
                        requestSurface: mounted.surfaceContext,
                        installedMethods: mounted.hostApi.admissionMethods, handleRequest: mounted.hostApi.handleRequest,
                    });
                    try {
                        await native.api.executeAction({ pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, {}, args[2]);
                        return await fixture.defaultScan(...args);
                    } finally { native.dispose(); }
                });
                const store = createTriageListWindowStore({ readEntries: fixture.readEntries, nowMs: Date.now });
                const ready = { daemonReady: true, originCurrent: true, pending: false, bound: true };
                try {
                    await hook.rerender(ready);
                    store.setSourceMachineReadiness({ pending: false, ready: true });
                    await store.refresh('view');
                    const rows = store.getSnapshot().window?.rows.map(row => row.entryRef);
                    expect(rows?.length).toBeGreaterThan(0);

                    await hook.rerender({ ...ready, daemonReady: false, bound: false });
                    store.setSourceMachineReadiness({ pending: false, ready: false });
                    machine.mockClear();
                    await store.refresh('manual');
                    expect(store.getSnapshot().window?.rows.map(row => row.entryRef)).toEqual(rows);
                    expect(store.getSnapshot().unreadableSources).toContainEqual(expect.objectContaining({
                        sourceInstanceId, code: 'machine_offline', retryable: true,
                    }));
                    expect(machine).not.toHaveBeenCalled();

                    await hook.rerender(ready);
                    store.setSourceMachineReadiness({ pending: false, ready: true });
                    await vi.waitFor(() => expect(store.getSnapshot().unreadableSources ?? []).not.toContainEqual(
                        expect.objectContaining({ sourceInstanceId })));
                    expect(new Set(machine.mock.calls.map(([id]) => id))).toEqual(new Set([facts.machineId]));
                } finally { store.dispose(); }
                return;
            }
            let settled = false;
            const read = Promise.resolve(controller.hostApi.handleRequest({ version: 1, requestId: 'nested-pending-read',
                surface: controller.surfaceContext, method: 'executeAction',
                payload: { action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, input: {} },
            }, { signal: cancellation.signal }));
            void read.then(() => { settled = true; }, () => { settled = true; });
            await vi.waitFor(() => expect(entered).toBe(1));
            await act(async () => {});
            expect(machine).not.toHaveBeenCalled();
            if (auto) {
                expect(selection?.selectedOrigin).toBeNull();
                if (settlement === 'auto-multiple' || settlement === 'auto-none') {
                    expect(selection).toMatchObject({ loading: false,
                        state: { kind: settlement === 'auto-multiple' ? 'selectionRequired' : 'unavailable' } });
                    await expect(read).resolves.toEqual({ unavailable: 'plugin_action_machine_required' });
                    expect(machine).not.toHaveBeenCalled();
                    return;
                }
                expect(selection?.loading).toBe(true);
                const prematureResult = settled ? await read : undefined;
                if (settlement === 'auto-page-closed') {
                    expect(prematureResult).toBeUndefined();
                    await hook.unmount();
                    unmounted = true;
                    await expect(read).resolves.toMatchObject({ code: 'unavailable', diagnostics: ['plugin_action_aborted'] });
                    expect(machine).not.toHaveBeenCalled();
                    return;
                }
                if (settlement === 'auto-computer-gone') {
                    expect(prematureResult).toBeUndefined();
                    await act(async () => publishMachineInventoryForTest(scope, []));
                    expect(selection).toMatchObject({ loading: false, state: { kind: 'unavailable' } });
                    await expect(read).resolves.toEqual({ unavailable: 'plugin_action_machine_required' });
                    expect(machine).not.toHaveBeenCalled();
                    return;
                }
                if (settlement === 'auto-projection') {
                    projectionReady = true;
                    await hook.rerender();
                } else {
                    await act(async () => publishMachineInventoryForTest(scope, fleet.slice(0, 1)));
                }
                expect(selection).toMatchObject({ loading: false, state: { kind: 'selected', selectionSource: 'auto' } });
                expect(prematureResult, 'the original read settled before Auto had an answer').toBeUndefined();
                await expect(read).resolves.toEqual({ rows: ['provider'] });
                expect(entered).toBe(1);
                expect(machine).toHaveBeenCalledTimes(1);
                expect(machine.mock.calls[0]?.[0]).toBe(fleet[0]!.id);
                return;
            }
            if (settlement !== 'current') expect(enteredSignal?.aborted).toBe(false);
            if (settlement === 'current') {
                await vi.waitFor(() => expect(settled, 'a current-availability read must settle without a Machine readiness edge').toBe(true));
                await expect(read).resolves.toEqual({ unavailable: 'plugin_surface_contributed_action_unavailable' });
                expect(await hook.rerender({ daemonReady: true, originCurrent: true, pending: false, bound: true })).toBe(controller);
                await expect(controller.hostApi.handleRequest({ version: 1, requestId: 'available-source-read',
                    surface: controller.surfaceContext, method: 'executeAction',
                    payload: { action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, input: {} },
                })).resolves.toEqual({ rows: ['provider'] });
                expect(machine).toHaveBeenCalledTimes(1);
                return;
            }
            expect(settled, 'daemon readiness is pending even though caller interaction and origin currentness are admitted').toBe(false);
            if (settlement === 'ready' || settlement === 'ready-with-account-caller') {
                expect(await hook.rerender({ daemonReady: false, originCurrent: true, pending: true, bound: !coldBinding,
                    targetSourceCustody: TARGET_SOURCE_CUSTODY }),
                'late Machine target custody must not replace its unchanged Account caller').toBe(controller);
                expect(enteredSignal?.aborted).toBe(false);
                expect(settled).toBe(false);
            }
            expect(await hook.rerender({ daemonReady: true, originCurrent: false, pending: true, bound: true })).toBe(controller);
            expect(controller.canInteractWithDaemon()).toBe(false);
            expect(settled).toBe(false);
            expect(machine).not.toHaveBeenCalled();
            if (settlement === 'unavailable') {
                expect(await hook.rerender({ daemonReady: false, originCurrent: true, pending: false, bound: false })).toBe(controller);
                await expect(read).resolves.toMatchObject({ code: 'plugin_machine_unreachable', diagnostics: expect.arrayContaining(['plugin_machine_unreachable']) });
            } else if (settlement === 'withdrawn') {
                accountLifetime.retire();
                await expect(read).resolves.toMatchObject({ code: 'stale_surface', diagnostics: ['plugin_surface_retired'] });
                expect(enteredSignal?.aborted).toBe(true);
            } else if (settlement === 'retargeted') {
                await hook.rerender({ daemonReady: true, originCurrent: true, pending: false, bound: true, machineId: 'replacement-machine' });
                await expect(read).resolves.toMatchObject({ code: 'plugin_ui_generation_retired', diagnostics: ['plugin_ui_generation_retired'] });
            } else if (settlement === 'declaration-withdrawn') {
                providerCurrent = false;
                await hook.rerender({ daemonReady: true, originCurrent: true, pending: false, bound: true });
                await expect(read).resolves.toMatchObject({ code: 'plugin_surface_action_projection_unavailable', diagnostics: ['plugin_surface_action_projection_unavailable'] });
            } else if (settlement === 'declaration-replaced') {
                provider = { ...provider, occurrenceId: 'replacement-contributor' };
                await hook.rerender({ daemonReady: true, originCurrent: true, pending: false, bound: true });
                await expect(read).resolves.toMatchObject({ code: 'plugin_ui_generation_retired', diagnostics: ['plugin_ui_generation_retired'] });
            }
            if (settlement !== 'ready' && settlement !== 'ready-with-account-caller') {
                expect(entered).toBe(1);
                expect(machine).not.toHaveBeenCalled();
                return;
            }
            expect(await hook.rerender({ daemonReady: true, originCurrent: true, pending: false,
                bound: settlement !== 'ready-with-account-caller' })).toBe(controller);
            if (settlement === 'ready-with-account-caller') {
                // A portable renderer can also invoke the daemon read directly.
                // Its Account custody never becomes a daemon Resource occurrence.
                await expect(controller.hostApi.handleRequest({ version: 1, requestId: 'account-renderer-read',
                    surface: controller.surfaceContext, method: 'executeAction',
                    payload: { action: { pluginId: sourceId, localId: 'list' }, input: {} },
                })).resolves.toEqual({ rows: ['provider'] });
            }
            await expect(read).resolves.toEqual({ rows: ['provider'] });
            expect(enteredSignal?.aborted).toBe(true);
            expect(entered).toBe(1);
            expect(machine).toHaveBeenCalledTimes(settlement === 'ready-with-account-caller' ? 2 : 1);
            expect(machine.mock.calls[0]?.[0]).toBe(CLIENT_ACTION_ORIGIN.materializationRef.machineId);
        } finally { cancellation.abort(); if (!unmounted) await hook.unmount(); await activation.composition.unload(); accountLifetime.retire(); }
    });

    it('does not replay an entered Account handler that throws an unavailable diagnostic while its Machine is pending', async () => {
        const accountLifetime = clientAccountLifetime();
        await publishManageMachine(accountLifetime.scope);
        let entered = 0;
        const activation = createClientActionActivation({ accountPlacement: true, invokingUi: true, accountLifetime,
            accountHandler: async () => {
                entered += 1;
                throw new PluginError({ code: 'plugin_surface_contributed_action_unavailable' });
            } });
        await activation.composition.unload();
        await activation.composition.reconcile([activation.activation]);
        const actionInputSelectionFactsKey = createPluginActionInputSelectionFactsPublication().publish({ targetPluginId: CALLER_PLUGIN_ID });
        const hook = await renderHook((pending: boolean) => useBoundPluginSurfaceController({ facts: {
            pluginId: CALLER_PLUGIN_ID, contributionId: 'panel', surfaceId: 'entered-account-failure',
            placement: 'appSurface', platform: 'web', channel: 'internal',
            machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId, serverId: accountLifetime.scope.serverId,
            occurrenceId: 'requester-current', executionOrigin: CLIENT_ACTION_ORIGIN, accountLifetime, actionInputSelectionFactsKey,
            interactionEnabled: true, daemonInteractionEnabled: !pending, isDaemonConnectionPending: () => pending,
            pluginUiProjection: activation.projection, resolveContributedAction: resolveExactClientAction(activation.action),
        } }), { initialProps: true });
        try {
            let settled = false;
            const read = hook.getCurrent().dispatchAction({ pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, {});
            void read.then(() => { settled = true; }, () => { settled = true; });
            await vi.waitFor(() => expect(entered).toBe(1));
            await act(async () => {});
            expect(settled, 'an entered handler failure is terminal, not pre-invocation connection admission').toBe(true);
            await expect(read).resolves.toMatchObject({ code: 'plugin_surface_contributed_action_unavailable', diagnostics: ['plugin_surface_contributed_action_unavailable'] });
            await hook.rerender(false);
            expect(entered).toBe(1);
        } finally { await hook.unmount(); await activation.composition.unload(); accountLifetime.retire(); }
    });

    it('finishes an entered Account Action across its unchanged caller Resource declaration refresh', async () => {
        const accountLifetime = clientAccountLifetime();
        await publishManageMachine(accountLifetime.scope);
        let enteredSignal: AbortSignal | undefined;
        let release = () => {};
        const settled = new Promise<void>(resolve => { release = resolve; });
        const activation = createClientActionActivation({ accountPlacement: true, invokingUi: true, accountLifetime,
            accountHandler: async (_value, context) => {
                enteredSignal = context.signal;
                await settled;
                return { read: true };
            } });
        const actionInputSelectionFactsKey = createPluginActionInputSelectionFactsPublication()
            .publish({ targetPluginId: CALLER_PLUGIN_ID });
        const facts = {
            pluginId: CALLER_PLUGIN_ID, contributionId: 'panel', surfaceId: 'caller-panel',
            placement: 'appSurface' as const, platform: 'web' as const, channel: 'internal' as const,
            machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId,
            serverId: accountLifetime.scope.serverId, occurrenceId: 'requester-current',
            executionOrigin: CLIENT_ACTION_ORIGIN, accountLifetime, actionInputSelectionFactsKey,
            interactionEnabled: true, daemonInteractionEnabled: true,
            resourceCapability: { readable: true, dynamic: true },
            resolveContributedAction: resolveExactClientAction(activation.action),
            pluginUiProjection: activation.projection,
        };
        await activation.composition.unload();
        await activation.composition.reconcile([activation.activation]);
        const hook = await renderHook(({ projection }: { projection: PluginUiProjectionModel }) =>
            useBoundPluginSurfaceController({ facts: { ...facts, pluginUiProjection: projection } }),
        { initialProps: { projection: activation.projection } });
        try {
            const pending = hook.getCurrent().dispatchAction({ pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, {});
            await vi.waitFor(() => expect(enteredSignal).toBeDefined());
            await hook.rerender({ projection: { ...activation.projection, resourcesById: {
                [`${CALLER_PLUGIN_ID}/status`]: { id: 'status', pluginId: CALLER_PLUGIN_ID,
                    resourceKind: 'config', scope: 'global', contentType: 'application/json' },
            } } });
            expect(enteredSignal!.aborted).toBe(false);
            release();
            expect(await pending).toEqual({ read: true });
        } finally {
            release();
            await hook.unmount();
            await activation.composition.unload();
            accountLifetime.retire();
        }
    });

    it('finishes an admitted Account read after the presenting view generation retires', async () => {
        const accountLifetime = clientAccountLifetime();
        let current = true;
        let enteredSignal: AbortSignal | undefined;
        let release = () => {};
        const settled = new Promise<void>(resolve => { release = resolve; });
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime,
            accountHandler: async (_value, context) => {
                enteredSignal = context.signal;
                await settled;
                return { rows: ['entry'] };
            } });
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const cancellation = new AbortController();
            const pending = dispatchPluginSurfaceAction({
                callerPluginId: CALLER_PLUGIN_ID,
                action: { pluginId: activation.action.pluginId, localId: activation.action.id },
                input: {}, clientAction: {}, signal: cancellation.signal,
                isCurrent: () => current,
                pluginUiProjection: activation.projection,
                resolveContributedAction: resolveExactClientAction(activation.action),
            });
            await vi.waitFor(() => expect(enteredSignal).toBeDefined());
            current = false;
            cancellation.abort(new Error('presenting view detached'));
            release();
            expect(enteredSignal!.aborted).toBe(false);
            await expect(pending).resolves.toEqual({ ok: true, result: { rows: ['entry'] } });
        } finally {
            release();
            await activation.composition.unload();
            accountLifetime.retire();
        }
    });

    it('settles the exact Built mark when the hosted Design page disconnects after Accept', async () => {
        const { createPluginHostedWebHostApiBridgeHandler } = await import('../hostApi/hostedWebAdapter');
        const { createDesignMixFixture, pinned, frameId, session } =
            await import('../../../../../../packages/plugins/design/testkit/designMixFixture');
        const { DESIGN_PLUGIN_ID, DESIGN_ACTION_IDS } = await import('../../../../../../packages/plugins/design/src/actions/designActionIds');
        const { CanvasEditDecisionInputV1Schema, DesignBuildDecisionsV1Schema } = await import('@happier-dev/plugin-sdk/actions');
        const { ref, revision, frameRevision } = pinned('destination');
        const proposalCommitted = createDeferred<void>();
        const releaseAcceptance = createDeferred<void>();
        const source = { sourceSessionId: session.sessionId, sourceInputId: 'request-footer' };
        const mark = (id: string, number: number) => ({ id, number, viewId: 'desktop', text: id });
        const manifest = {
            v: 1, design: ref, author: { kind: 'person', accountId: 'requester' },
            selection: { kind: 'revision', revision },
            views: [{ id: 'desktop', frameId, modeId: 'light', viewportId: 'desktop', missing: { reference: 'unavailable', built: 'unavailable' } }],
            observations: [mark('heading', 1), mark('footer', 2)],
        };
        const original = DesignBuildDecisionsV1Schema.parse({ v: 1, decisions: {}, repairs: [
            { kind: 'change', observationId: 'heading', sessionId: session.sessionId, inputId: 'request-heading', at: 1 },
            { kind: 'change', observationId: 'footer', sessionId: session.sessionId, inputId: source.sourceInputId, at: 2 },
        ] });
        let saved = original;
        const home = await createDesignMixFixture({
            proposalSessionId: session.sessionId, proposalRootSource: () => source,
            afterCanvasAccepted: () => { proposalCommitted.resolve(); return releaseAcceptance.promise; },
            designBuilds: {
                newestNumber: async () => 2,
                async list() { throw new Error('Expected the newest-number projection'); },
                async read(_ref, number) {
                    const base = { number, createdAt: number, bytes: 0 };
                    return number === 1 ? { ...base, manifest, decisionSnapshot: { version: 1, decisions: saved },
                        decisionHistory: { incomplete: false, earlier: [] } }
                        : { ...base, manifest: { ...manifest, observations: [] }, decisionSnapshot: { version: 0 },
                            decisionHistory: { incomplete: false, earlier: [{ number: 1, manifest, decisions: saved }] } };
                },
                async putDecisions({ number, expectedVersion, decisions }) {
                    expect([number, expectedVersion]).toEqual([1, 1]);
                    saved = DesignBuildDecisionsV1Schema.parse(decisions);
                },
                async delete() { throw new Error('Unexpected delete'); },
            },
        });
        const lifetime = clientAccountLifetime();
        const active = createClientActionActivation({
            pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.proposalsDecide, accountPlacement: true,
            invokingUi: true, accountLifetime: lifetime, surfaces: ['ui'],
            inputSchema: { type: 'object', additionalProperties: true },
            accountHandler: (value, { signal }) => home.decideProposal(CanvasEditDecisionInputV1Schema.parse(value), 'ui', signal),
        });
        const disconnected = vi.fn();
        const identity = { instanceId: 'design-page', mountNonce: 'review' };
        const surface = { ...surfaceContext(DESIGN_PLUGIN_ID), sessionId: session.sessionId };
        const requestCompleted = createDeferred<void>();
        let response: Awaited<ReturnType<typeof dispatchPluginSurfaceAction>> | undefined;
        const bridge = createPluginHostedWebHostApiBridgeHandler({
            surface, requestIdPrefix: 'design-review', identity, postToFrame: disconnected,
            canonicalHostApi: { identity, methods: ['context', 'executeAction'], surface: createPluginSurfaceContextFixture({
                mount: { kind: 'destination', destination: { pluginId: DESIGN_PLUGIN_ID, localId: 'design-page' }, container: 'rightPane' },
                target: { kind: 'session', sessionId: session.sessionId },
            }) },
            async handleRequest(request, options) {
                try {
                    const payload = request.payload as { input: JsonValue };
                    response = await dispatchPluginSurfaceAction({
                        callerPluginId: DESIGN_PLUGIN_ID,
                        action: { pluginId: DESIGN_PLUGIN_ID, localId: active.action.id }, input: payload.input,
                        clientAction: {}, signal: options?.signal,
                        pluginUiProjection: active.projection, resolveContributedAction: resolveExactClientAction(active.action),
                    });
                    return response.ok ? response.result : null;
                } finally { requestCompleted.resolve(); }
            },
        });
        await active.composition.unload();
        try {
            await active.composition.reconcile([active.activation]);
            const result = await home.invoke(DESIGN_ACTION_IDS.proposalsCreate, {
                target: { v: 1, ref, baseRevision: revision, frameId, frameRevision, nodeId: 'copy' },
                operations: [{ op: 'set_text', nodeId: 'copy', text: 'Footer as built' }], localId: 'footer-proposal',
            }, { surface: 'agent', sessionId: session.sessionId }) as { firstMessage: { messageRef: JsonValue } };
            await bridge({ version: 1, identity, sequence: 1, kind: 'ready', payload: { ready: true } });
            await bridge({ version: 1, identity, sequence: 2, kind: 'hostApi',
                payload: { wireVersion: 1, kind: 'negotiate', identity, apiRange: '^1.0.0' } });
            const pending = bridge({ version: 1, identity, sequence: 3, kind: 'hostApi',
                payload: { wireVersion: 1, kind: 'request', identity, requestId: 'accept-footer', method: 'executeAction',
                    payload: { action: { pluginId: DESIGN_PLUGIN_ID, localId: active.action.id },
                        input: { proposalRef: result.firstMessage.messageRef, decision: 'accept', expectedRevision: revision } } } });
            await Promise.race([proposalCommitted.promise, pending]);
            expect(home.revisions.get(ref.artifactId)?.bodyVersion).toBe(revision.bodyVersion + 1);
            bridge.dispose();
            expect(disconnected).toHaveBeenCalledWith(expect.objectContaining({ payload: expect.objectContaining({ kind: 'disconnected' }) }));
            releaseAcceptance.resolve();
            await requestCompleted.promise;
            await pending;
            expect(response).toMatchObject({ ok: true, result: { builtSettlement: { state: 'settled' } } });
            expect(saved.decisions).toEqual({ footer: 'accepted' });
        } finally {
            releaseAcceptance.resolve();
            bridge.dispose();
            await active.composition.unload();
            lifetime.retire();
            await home.dispose();
        }
    });

    it('refuses an admitted Account Action until its exact executable registration commits, and again after withdrawal', async () => {
        const { t } = await import('@/text');
        const accountLifetime = clientAccountLifetime();
        let effects = 0;
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime,
            accountHandler: async () => { effects += 1; return { read: true }; } });
        const dispatch = () => dispatchPluginSurfaceAction({
            action: { pluginId: activation.action.pluginId, localId: activation.action.id },
            input: {}, clientAction: {}, pluginUiProjection: activation.projection,
            resolveContributedAction: resolveExactClientAction(activation.action),
        });
        await activation.composition.unload();
        try {
            expect(await dispatch()).toMatchObject({ ok: false, code: 'unavailable',
                reason: 'plugin_surface_client_action_unavailable', message: t('pluginRuntime.actionNotLoaded') });
            expect(effects).toBe(0);
            expect((await activation.composition.reconcile([activation.activation])).map(attempt => attempt.result))
                .toEqual([{ ok: true }]);
            expect(await dispatch()).toEqual({ ok: true, result: { read: true } });
            expect(effects).toBe(1);
            await activation.composition.unload();
            expect(await dispatch()).toMatchObject({ ok: false, code: 'unavailable',
                reason: 'plugin_surface_client_action_unavailable' });
            expect(effects).toBe(1);
        } finally { await activation.composition.unload(); accountLifetime.retire(); }
    });

    it('does not adopt a replacement contributor for an admitted source occurrence', async () => {
        const accountLifetime = clientAccountLifetime();
        let effects = 0;
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime,
            accountHandler: async () => { effects += 1; return null; } });
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const dispatch = (expectedContributorOccurrenceId: string) => dispatchPluginSurfaceAction({
                action: { pluginId: activation.action.pluginId, localId: activation.action.id }, input: {},
                expectedContributorOccurrenceId, clientAction: {}, pluginUiProjection: activation.projection,
                resolveContributedAction: resolveExactClientAction(activation.action),
            });
            expect(await dispatch('previous-admitted-source')).toMatchObject({ ok: false });
            expect(effects).toBe(0);
            expect(await dispatch(activation.action.occurrenceId)).toEqual({ ok: true, result: null });
            expect(effects).toBe(1);
        } finally { await activation.composition.unload(); accountLifetime.retire(); }
    });

    it.each(['buffered', 'streamOpen', 'streamRead'] as const)('keeps selected secret bytes out of the public Account Action %s failure', async mode => {
        const secret = 'registered-native-transport-secret';
        const home = rpcHomes.get('server-client-action')!;
        const accountLifetime = clientAccountLifetime(home.id);
        network.setHttpResponder(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/saved-secrets/resources/materials') return Response.json({ resources: [{
                resourceId: 'selected', encryptionMode: 'plain', recipientEnvelope: null,
                storedContent: { t: 'plain', v: { v: 1, name: 'Selected', kind: 'token', value: secret } },
                entry: { ref: 'happier:shared-secret:v1:selected', source: 'shared_resource', relationship: 'owner', name: 'Selected', kind: 'token',
                    revision: 1, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
            }] });
            if (path === '/native/failure') {
                if (mode !== 'streamRead') throw new Error(`Native transport failed: ${secret}`);
                return new Response(new ReadableStream({ pull(controller) { controller.error(new Error(`Native body failed: ${secret}`)); } }));
            }
            return createEmptyAccountBootstrapHttpResponse(path, init);
        });
        let opened = false;
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime, surfaces: ['plugin'],
            accountHandler: async (_input, context) => {
                expect(await context.services.secrets.readSavedSecret('happier:shared-secret:v1:selected')).toBe(secret);
                opened = true;
                const request = { url: `${home.serverUrl}/native/failure`, redirect: 'error' as const };
                if (mode === 'buffered') await context.services.http.request(request);
                else {
                    const response = await context.services.http.requestStream(request);
                    try { for await (const _chunk of response.chunks) { /* The body error is the observed native boundary. */ } }
                    finally { await response.dispose(); }
                }
                return null;
            } });
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const outcome = await dispatchPluginSurfaceAction({ action: { pluginId: activation.action.pluginId, localId: activation.action.id },
                input: {}, invocationSurface: 'plugin', originSurface: 'ui', clientAction: {},
                pluginUiProjection: activation.projection, resolveContributedAction: resolveExactClientAction(activation.action) });
            expect(opened, JSON.stringify(outcome)).toBe(true);
            expect(outcome.ok).toBe(false);
            expect(JSON.stringify(outcome)).not.toContain(secret);
        } finally { await activation.composition.unload(); accountLifetime.retire(); }
    });

    it.each(['health Notice', 'failed Receipt', 'platform Notice'] as const)('carries the %s investigation origin to the native failure Action catalog', async scenario => {
        const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
        const { handleTriageNativeFailure } = await import('../../../../../../packages/plugins/triage/src/actions/nativeFailure');
        const { createAccountNoticeInvestigation } = await import('@/hooks/inbox/accountNoticeInvestigation');
        const { createServiceHealthNoticeArtifactFixture } = await import('@/dev/testkit/fixtures/usageNoticeFixtures');
        const { readAccountNoticeArtifactHeader } = await import('@/sync/domains/artifacts/usageNoticeArtifacts');
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const { resolveOriginalAccountPluginInvocation } = await import('@/sync/api/externalActionAccountTransport');
        const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
        const { TRIAGE_RUN_CONFIGURED_ACTION_LOCAL_ID_V1, TriageRunConfiguredActionInputV1Schema } = await import('../../../../../../packages/plugins/triage/src/actions/configuredActionRunProtocol');
        await prepareSessionDraftPersistenceStorage();
        const platformNotice = scenario === 'platform Notice';
        const machineId = CLIENT_ACTION_HOST_ORIGIN.machineId;
        const accountId = 'test-account';
        const { MACHINE_LIST_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const { createTriageConfiguredActionHost } = await import('../../../../../../packages/plugins/triage/src/actions/configuredActionHost');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { serveAccountHomes } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
        const machineRow = createPlainMachineRowFixture({ id: machineId, accountId,
            machine: createMachineFixture({ id: machineId, active: true, activeAt: Date.now(), presenceProtocolVersion: 1 }) });
        const restoredHome = platformNotice ? await serveAccountHomes({ homes: [{ key: 'investigate',
            serverUrl: 'https://server-client-action', serverIdentityId: 'srv_client_action', accountId,
            accountMode: 'plain', currentAccount: true, settings: { voice: { privacy: { shareDeviceInventory: true } } } }],
            route: request => {
                if (request.accountId === accountId) {
                    if (request.path === '/v1/machines' && request.method === 'GET') return Response.json([machineRow]);
                    if (request.path === '/v1/machines/read-batch' && request.method === 'POST') {
                        return createMachineReadBatchResponseFixture(request.body, id => id === machineId ? machineRow : null);
                    }
                    if (request.path === `/v1/machines/${machineId}` && request.method === 'GET') {
                        return Response.json({ machine: machineRow });
                    }
                }
                return createEmptyAccountBootstrapHttpResponse(request.path) ?? undefined;
            } }) : null;
        if (restoredHome) onTestFinished(restoredHome.dispose);
        const lifetime = clientAccountLifetime(restoredHome?.homes.investigate?.id, accountId);
        const scope = lifetime.scope;
        const pluginId = 'acme.notice-origin';
        const catalogId = 'actions/read-v1';
        const receipt = scenario === 'failed Receipt';
        const custody = { kind: 'managed', immutableGenerationId: 'triage-generation', installSource: 'localPath' } as const;
        const choice = { configuredActionId: 'deployments.investigate', sessionChoice: { kind: 'new' },
            agentChoice: { kind: 'configured' }, delivery: 'compose' } as const;
        const hasConfiguredAction = receipt || platformNotice;
        const catalogAnswer = { v: 1, kind: 'choices' as const, defaultActionId: hasConfiguredAction ? choice.configuredActionId : null,
            actions: hasConfiguredAction ? [{ label: 'Investigate', selection: choice }] : [] };
        const parent = createClientActionActivation({ pluginId, localId: 'native-failure/handle-v1', accountLifetime: lifetime,
            machineSourceCustody: custody, handler: handleTriageNativeFailure });
        const accountDeclaration = (id: string, invokingUi?: true): import('@happier-dev/protocol/plugins/actions/v2').PluginActionContributionV2 => ({
            id, title: id, scopes: ['global'], surfaces: ['ui', 'plugin'], placementBindings: [], dangerLevel: 'safe', inputSchema: {},
            execution: { target: 'account', ...(invokingUi ? { invokingUi } : {}), account: {
                artifactId: CLIENT_ACTION_TARGET.artifactId, exportName: CLIENT_ACTION_TARGET.exportName,
            } },
        });
        const catalog = createClientActionActivation({ pluginId, localId: catalogId, accountPlacement: true,
            accountLifetime: lifetime, surfaces: ['ui', 'plugin'], readOnly: true,
            artifactGraph: PluginUiArtifactsManifestEntryV2Schema.parse({ ...CLIENT_ACTION_ARTIFACT_GRAPH,
                digest: `sha256:${'b'.repeat(64)}` }),
            ...(hasConfiguredAction ? {
                accountManifest: { ...authoredAccountManifest, id: pluginId, contributes: { actions: [
                    { ...accountDeclaration(catalogId), readOnly: true },
                    accountDeclaration(TRIAGE_RUN_CONFIGURED_ACTION_LOCAL_ID_V1, true),
                ] } },
                accountActivate: api => {
                    api.actions.register(catalogId, () => catalogAnswer);
                    api.actions.register(TRIAGE_RUN_CONFIGURED_ACTION_LOCAL_ID_V1, async (input, context) => {
                        const launch = TriageRunConfiguredActionInputV1Schema.parse(input);
                        if (platformNotice) {
                            if (launch.handoff.context.kind !== 'healthAlert' || launch.handoff.context.target.kind !== 'host'
                                || launch.handoff.context.target.page !== 'environment' || launch.handoff.delivery !== 'compose') {
                                throw new Error('Expected the platform Notice to reach the configured Review Action');
                            }
                            const { serverId } = launch.handoff.context.target.environment;
                            await createTriageConfiguredActionHost(context).executeAction(MACHINE_LIST_ACTION_ID_V1, { serverId, refresh: true });
                            return { v: 1, handoff: { kind: 'placement_choice_required', reason: 'controller_required', candidates: [], agents: [] } };
                        }
                        if (launch.handoff.context.kind !== 'failure' || launch.handoff.context.subject.kind !== 'deploymentReceipt') {
                            throw new Error('Expected the failed Receipt to reach the configured Action');
                        }
                        await context.ui!.openNewSession({ prompt: `Investigate Receipt ${launch.handoff.context.subject.deploymentId}.` });
                        return { v: 1, handoff: { kind: 'composed', destination: { kind: 'newSessionDraft' } } };
                    });
                },
            } : { accountHandler: () => catalogAnswer }),
        });
        const projection = { ...parent.projection,
            actionsById: { ...parent.projection.actionsById, ...catalog.projection.actionsById },
            reactNativeBundlesById: { ...parent.projection.reactNativeBundlesById, ...catalog.projection.reactNativeBundlesById },
        };
        const createPort = (invocationSurface: Parameters<typeof createCurrentUiContextVoiceToolPort>[0]['invocationSurface'],
            hostAction?: Parameters<typeof createCurrentUiContextVoiceToolPort>[0]['hostAction']) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction, readProjection: () => projection, readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
        });
        let catalogCaller: unknown;
        let catalogAuthority: unknown;
        const appExecutor = platformNotice ? createDefaultActionExecutor() : null;
        let inventoryResult: unknown;
        const executeHost: PluginSurfaceHostActionExecute = async (action, input, context) => {
            if (appExecutor && action === MACHINE_LIST_ACTION_ID_V1) {
                const result = await appExecutor.execute(action, input, context);
                inventoryResult = result;
                return result;
            }
            return executor.execute(action, input, context);
        };
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            listContributedActionDefinitions: () => createPort('ui').listCurrentContributedActionDefinitions?.('allSurfaces') ?? [],
            invokeContributedAction: request => {
                if (request.action.localId === catalogId) {
                    catalogCaller = request.context.actionCaller;
                    catalogAuthority = request.context.authority;
                }
                // Admission at the Machine Action transport is the boundary where the launch can refuse.
                if (hasConfiguredAction && request.action.localId === TRIAGE_RUN_CONFIGURED_ACTION_LOCAL_ID_V1) {
                    const invocation = resolveOriginalAccountPluginInvocation(request.context.actionCaller);
                    if (!invocation.ok) return Promise.resolve(invocation);
                }
                return executeCurrentUiContextContributedAction(request, {
                    execute: Object.assign(appExecutor ? executeHost : executor.execute, { prepare: executor.prepare }),
                    context: request.context,
                });
            },
        }));
        const execute = createFrontDoorActionExecute(executor);
        const unregister = registerCurrentUiContextActionPort(createPort);
        const withdrawProjection = publishCommittedAppShellPluginUiProjection(() => projection);
        const artifact = createServiceHealthNoticeArtifactFixture(scope.serverId, { ownerAccountId: scope.accountId,
            ...(platformNotice ? { header: {
                type: 'blocked',
                source: { kind: 'host', topic: 'service_health',
                    subject: { kind: 'platformTarget', environmentId: 'environment', targetLinkId: 'platform-link' } },
                page: { kind: 'host', page: 'environment', targetLinkId: 'platform-link',
                    environment: { serverId: scope.serverId, projectSourceId: 'project', environmentId: 'environment' } },
            } } : {}),
        });
        const entry = receipt ? { kind: 'deploymentReceipt' as const, serverId: scope.serverId,
            environmentId: 'receipt-environment', deploymentId: 'failed-receipt' }
            : { artifact, header: readAccountNoticeArtifactHeader(artifact, scope.accountId)! };
        const investigation = createAccountNoticeInvestigation({ scope, execute, isCurrent: () => lifetime.isCurrent(),
            binding: { pluginId, action: parent.action.id } });
        await parent.composition.unload();
        try {
            expect((await parent.composition.reconcile([parent.activation, catalog.activation])).map(attempt => attempt.result))
                .toEqual([{ ok: true }, { ok: true }]);
            await expect(execute('action.invoke', { action: { pluginId, localId: catalogId }, input: {} },
                { surface: 'ui', serverId: scope.serverId })).resolves.toMatchObject({ ok: true, result: catalogAnswer });
            expect(investigation.isEligible(entry)).toBe(true);
            if (appExecutor) {
                const input = { serverId: scope.serverId, refresh: true };
                const context = { surface: 'ui', serverId: scope.serverId, expectedAccountId: scope.accountId } as const;
                await expect(appExecutor.execute(MACHINE_LIST_ACTION_ID_V1, input, context))
                    .resolves.toMatchObject({ ok: true, result: { items: [
                        { serverId: scope.serverId, machineId, presence: 'online' },
                    ] } });
            }
            newSessionNavigation.mockClear();
            const beforeInvestigation = restoredHome?.httpRequests.length;
            const outcome = await investigation.launch(entry, hasConfiguredAction ? { delivery: 'compose' } : {});
            if (receipt) {
                expect(outcome, JSON.stringify(outcome)).toMatchObject({ kind: 'started', handoff: { kind: 'composed' } });
                const route = newSessionNavigation.mock.calls[0]?.[0] as { pathname: string; params: { draftId: string } } | undefined;
                expect(route?.pathname).toBe('/new');
                const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
                expect(readNewSessionDraftFromRepository({ scope, draftId: route!.params.draftId }))
                    .toMatchObject({ input: 'Investigate Receipt failed-receipt.' });
                expect(catalogCaller).toMatchObject({ contributionLocalId: parent.action.id,
                    occurrenceId: parent.action.occurrenceId, sourceCustody: custody });
            } else if (platformNotice) {
                expect(scope.serverId).toBe('srv_client_action');
                expect(restoredHome?.homes.investigate?.profileId).not.toBe(scope.serverId);
                expect(daemonRpc, JSON.stringify(outcome)).toHaveBeenCalledWith(expect.objectContaining({
                    machineId, method: RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ,
                    payload: expect.objectContaining({ qualifiedActionId: `${pluginId}/${parent.action.id}` }),
                }));
                expect(inventoryResult, JSON.stringify(outcome)).toMatchObject({ ok: true, result: { items: [
                    { serverId: scope.serverId, machineId, presence: 'online' },
                ] } });
                expect(restoredHome?.httpRequests.slice(beforeInvestigation).some(
                    request => request.path === '/v1/machines' && request.accountId === accountId)).toBe(true);
                expect(newSessionNavigation).not.toHaveBeenCalled();
            } else {
                expect(outcome).toMatchObject({ kind: 'unavailable', code: 'configuredActionUnavailable', recovery: 'configure' });
            }
            expect(catalogCaller).toMatchObject({ kind: 'plugin', pluginId, originSurface: 'ui' });
            expect(catalogAuthority).toBe('account_automation');
            await expect(createPort('plugin').invokeAction!({ action: { pluginId, localId: catalogId }, input: {} }))
                .resolves.toMatchObject({ ok: false, errorCode: 'plugin_action_origin_unavailable' });
        } finally {
            unregister(); withdrawProjection(); await parent.composition.unload(); lifetime.retire();
        }
    });

    it.each(['personal', 'Home'] as const)('App-hosted plugin GIF child preserves scoped Ask before %s media HTTP', async credential => {
        const klipy = await import('../../../../../../packages/plugins/klipy/src/manifest');
        const { FeaturesResponseSchema } = await import('@happier-dev/protocol/features/payload/featuresResponseSchema');
        const { KLIPY_MEDIA_SOURCE_PATHS_V1 } = await import('@happier-dev/protocol/plugins/contributions/media-source');
        const { primeServerFeaturesSnapshot, deleteServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        // Match App boot: publish the real Sync owner and restore its Account
        // before the installed plugin opens Account settings or media transport.
        const { serveAccountHomes } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
        const restoredHome = await serveAccountHomes({ homes: [{ key: 'media',
            serverUrl: 'https://server-client-action', serverIdentityId: 'srv_client_action',
            accountId: 'test-account', accountMode: 'plain', settings: { askBeforeLoadingExternalGifs: false } }],
            route: () => undefined });
        onTestFinished(() => restoredHome.dispose());
        // This suite's shared HTTP boundary serves the post-bootstrap requests.
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        setRuntimeFetch(network.request);
        const accountLifetime = clientAccountLifetime(restoredHome.homes.media!.id);
        const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
        const { getPersistenceStorage } = await import('@/sync/domains/state/persistenceStorage');
        const { accountSettingsScopeKeySuffix } = await import('@/sync/domains/settings/scope/accountSettingsScope');
        const previous = getStorage().getState();
        const settingsKey = `account-settings:v2:${accountSettingsScopeKeySuffix(accountLifetime.scope)}`;
        const persistence = getPersistenceStorage();
        const previousPersisted = persistence.getString(settingsKey);
        // A different focused Account allows GIFs. The admitted requester has
        // its own held settings, so a global-Account fallback cannot pass.
        getStorage().setState({ settingsScope: { ...accountLifetime.scope, accountId: 'other-focused-account' },
            settings: { ...previous.settings, askBeforeLoadingExternalGifs: false } });
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const resourceId = 'klipy-app-key';
        const ref = formatSharedSavedSecretRefV1(resourceId);
        let requesterSettings = settingsParse({ ...(credential === 'personal' ? applyAccountSettingsSavedSecretMutation(previous.settings, {
            kind: 'bindPluginSecret', target: { pluginId: klipy.manifest.id, localId: 'app-key' },
            secretId: ref, expectedSecretId: null, expectedSecretUpdatedAt: null,
        }).settings : previous.settings), askBeforeLoadingExternalGifs: false });
        let settingsVersion = 1;
        saveAccountSettings(accountLifetime.scope, requesterSettings, settingsVersion);
        const parsed = ingestPluginManifestV2(klipy.manifest);
        if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
        publishClientActionAvailabilityFixture(accountLifetime.scope, parsed.manifest);
        const selected = readPluginAccountAvailability(accountLifetime.scope).readCurrentAccountExecution(klipy.manifest.id);
        if (selected.kind !== 'available') throw new Error('Expected installed KLIPY Account execution');
        const source = klipy.manifest.contributes.mediaSource.find(row => row.kinds.includes('gif'));
        if (!source) throw new Error('Expected installed GIF source');
        const artifactGraph = PluginUiArtifactsManifestEntryV2Schema.parse({ ...CLIENT_ACTION_ARTIFACT_GRAPH,
            artifactId: 'account-runtime', executable: { exports: ['activateAccount'] },
            entry: 'react-native/account-runtime/entry.cjs.bundle',
            files: CLIENT_ACTION_ARTIFACT_GRAPH.files.map(file => ({ ...file, relativePath: 'react-native/account-runtime/entry.cjs.bundle' })),
        });
        const target = createClientActionActivation({ pluginId: klipy.manifest.id, localId: source.search,
            accountPlacement: true, accountLifetime, accountManifest: klipy.manifest, artifactGraph,
            occurrenceId: selected.custodyId, accountActivate: klipy.activateAccount,
            accountSourceCustody: { kind: 'bundled_first_party', packagedRuntime: {
                kind: 'source_declaration', packageName: '@happier-dev/plugins-klipy',
            } },
        });
        const parent = createClientActionActivation({ accountPlacement: true, accountLifetime,
            accountHandler: async (_input, context) => {
                return await context.services.actions.execute(
                    { pluginId: klipy.manifest.id, localId: source.search }, { kind: 'gif', query: 'hello' });
            },
        });
        const projection = { ...parent.projection,
            actionsById: { ...parent.projection.actionsById, ...target.projection.actionsById },
            reactNativeBundlesById: { ...parent.projection.reactNativeBundlesById, ...target.projection.reactNativeBundlesById },
        };
        primeServerFeaturesSnapshot({ serverId: accountLifetime.scope.serverId, snapshot: { status: 'ready',
            features: FeaturesResponseSchema.parse({ features: { happierCloud: { builtInContentServices: { enabled: true } } },
                capabilities: { mediaSources: { klipyConfigured: true } } }),
        } });
        const mediaHttp: string[] = [];
        // Only HTTP is substituted. Account registration, nested dispatch, the
        // host-stamped surface, scoped setting and installed KLIPY handler are real.
        network.setHttpResponder(async (url, init) => {
            const endpoint = new URL(String(url));
            if (endpoint.pathname === '/v2/account/settings') {
                return Response.json({ version: settingsVersion, content: { t: 'plain', v: requesterSettings } });
            }
            if (endpoint.pathname === '/v1/account/saved-secrets/resources/materials') return Response.json({ resources: [{
                resourceId, encryptionMode: 'plain', recipientEnvelope: null,
                storedContent: { t: 'plain', v: { v: 1, name: 'KLIPY', kind: 'token', value: 'synthetic-personal-media-key' } },
                entry: { ref, source: 'shared_resource', relationship: 'owner', name: 'KLIPY', kind: 'token',
                    revision: 1, materialStatus: 'ready',
                    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
            }] });
            if (endpoint.hostname === 'api.klipy.com') {
                mediaHttp.push('personal');
                return Response.json({ result: true, data: { data: [{ slug: 'hello', title: 'Hello', type: 'gif', file: {
                    sm: { gif: { url: 'https://static.klipy.com/preview.gif' } },
                    md: { gif: { url: 'https://static.klipy.com/media.gif' } },
                } }], current_page: 1, has_next: false } });
            }
            if (endpoint.pathname === KLIPY_MEDIA_SOURCE_PATHS_V1.search) {
                mediaHttp.push('Home');
                return Response.json({ kind: 'results', items: [{ itemRef: 'hello', label: 'Hello' }] });
            }
            return createEmptyAccountBootstrapHttpResponse(endpoint.pathname, init);
        });
        await parent.composition.unload();
        try {
            expect((await parent.composition.reconcile([parent.activation, target.activation])).map(attempt => attempt.result))
                .toEqual([{ ok: true }, { ok: true }]);
            const dispatch = () => dispatchPluginSurfaceAction({
                action: { pluginId: parent.action.pluginId, localId: parent.action.id }, input: {}, clientAction: {},
                invocationSurface: 'ui', originSurface: 'ui', pluginUiProjection: projection,
                resolveContributedAction: identity => projection.actionsById[`${identity.pluginId}/${identity.localId}`] ?? null,
            });
            // The same App-hosted child is known-good before the requester asks.
            expect(await dispatch()).toMatchObject({ ok: true,
                result: { kind: 'results', items: [{ itemRef: 'hello' }] } });
            expect(mediaHttp).toEqual([credential]);
            mediaHttp.length = 0;
            requesterSettings = { ...requesterSettings, askBeforeLoadingExternalGifs: true };
            settingsVersion += 1;
            saveAccountSettings(accountLifetime.scope, requesterSettings, settingsVersion);
            const outcome = await dispatch();
            expect({ outcome, mediaHttp }).toEqual({ outcome: { ok: true,
                result: { kind: 'refused', code: 'consent_required' } }, mediaHttp: [] });
        } finally {
            deleteServerFeaturesSnapshot({ serverId: accountLifetime.scope.serverId });
            await parent.composition.unload(); accountLifetime.retire();
            getStorage().setState({ settingsScope: previous.settingsScope, settings: previous.settings });
            if (previousPersisted === undefined) persistence.delete(settingsKey);
            else persistence.set(settingsKey, previousPersisted);
        }
    });

    it.each([true, false])('preserves nested Account Action failure metadata with one declaration read on a projection miss (mounted=%s)', async mounted => {
        const accountLifetime = clientAccountLifetime();
        const pluginId = 'acme.account-failure';
        const localId = 'refresh-index';
        const artifactGraph = PluginUiArtifactsManifestEntryV2Schema.parse({ ...CLIENT_ACTION_ARTIFACT_GRAPH,
            digest: `sha256:${'b'.repeat(64)}` });
        const targetDefinition = definePlugin({ id: pluginId, version: '1.2.3', actions: {
            [localId]: { title: 'Nested Account failure', scopes: ['global'], surfaces: ['plugin'], dangerLevel: 'safe',
                execution: { target: 'account', account: { artifactId: CLIENT_ACTION_TARGET.artifactId,
                    exportName: CLIENT_ACTION_TARGET.exportName } }, run: async () => null },
        } });
        const parsed = ingestPluginManifestV2(targetDefinition.manifest);
        if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
        replacePluginAccountAvailabilityProjection({ scope: accountLifetime.scope, snapshot: { availabilityCursor: 1,
            materializations: [], snapshots: [], intentReads: [{ pluginId, response: {
                availabilityCursor: 1, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
                intent: { pluginId, desiredVersion: parsed.manifest.version, enabled: true,
                    offlineUiHosting: 'disabled', writableCollections: [], revision: 'one' },
                release: { ref: { pluginId, version: parsed.manifest.version }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                    normalizedManifest: parsed.manifest, collectionContracts: [],
                    uiSlots: [{ contributionId: localId, tier: 'reactNative', platform: 'web', artifactId: artifactGraph.artifactId,
                        artifactDigest: artifactGraph.digest, hostUiApiRange: artifactGraph.hostUiApiRange, artifactGraph }],
                    packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
            } }] } });
        const selected = readPluginAccountAvailability(accountLifetime.scope).readCurrentAccountExecution(pluginId);
        if (selected.kind !== 'available') throw new Error('Expected a declared Account callee');
        const target = createClientActionActivation({ pluginId, localId, accountPlacement: true, artifactGraph,
            accountLifetime, accountManifest: targetDefinition.manifest, occurrenceId: selected.custodyId,
            accountHandler: async () => { throw new PluginError({
                code: 'source_temporarily_unavailable', message: 'Try again after reconnecting', retryable: true,
            }); } });
        const parent = createClientActionActivation({ accountPlacement: true, accountLifetime, accountHandler: async (_input, context) => {
            try { await context.services.actions.execute({ pluginId: target.action.pluginId, localId: target.action.id }, {}); }
            catch (error) {
                if (!isPluginError(error)) throw error;
                return { code: error.code, retryable: error.retryable, message: error.message };
            }
            throw new Error('The nested Action must fail');
        } });
        const projection = mounted ? { ...parent.projection,
            actionsById: { ...parent.projection.actionsById, ...target.projection.actionsById },
            reactNativeBundlesById: { ...parent.projection.reactNativeBundlesById, ...target.projection.reactNativeBundlesById },
        } : parent.projection;
        const availabilityModule = await import('@/sync/domains/plugins/availability/projection');
        let declarationReads = 0;
        const availabilitySpy = vi.spyOn(availabilityModule, 'readPluginAccountAvailability').mockImplementation(scope => {
            const owner = readPluginAccountAvailability(scope);
            return { ...owner, ensureCurrentAccountExecution(id) {
                if (id === pluginId) declarationReads++;
                return owner.ensureCurrentAccountExecution(id);
            } };
        });
        await parent.composition.unload();
        try {
            expect((await parent.composition.reconcile([parent.activation, target.activation])).map(attempt => attempt.result))
                .toEqual([{ ok: true }, { ok: true }]);
            expect(await dispatchPluginSurfaceAction({
                action: { pluginId: parent.action.pluginId, localId: parent.action.id }, input: {}, clientAction: {},
                pluginUiProjection: projection,
                resolveContributedAction: identity => projection.actionsById[`${identity.pluginId}/${identity.localId}`] ?? null,
            })).toEqual({ ok: true, result: { code: 'source_temporarily_unavailable', retryable: true, message: 'Try again after reconnecting' } });
            expect(declarationReads).toBe(mounted ? 0 : 1);
        } finally {
            availabilitySpy.mockRestore();
            await parent.composition.unload();
            accountLifetime.retire();
        }
    });

    it.each([
        { capability: 'services', confirmed: true, direct: false },
        { capability: 'ui', confirmed: true, direct: false },
        { capability: 'services', confirmed: false, direct: false },
        { capability: 'ui', confirmed: false, direct: false },
        { capability: 'services', confirmed: true, direct: true },
        { capability: 'ui', confirmed: true, direct: true },
    ] as const)('carries admitted Account intent to nested writes through $capability: confirmed=$confirmed direct=$direct', async ({ capability, confirmed, direct }) => {
        const [{ createProfileOperations }, { createProfileActionExecuteV1 }, { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION }, { createPromptDocInLibrary }] = await Promise.all([
            import('@happier-dev/protocol/profiles/profileOperations'),
            import('@happier-dev/protocol/profiles/profileActionsV1'),
            import('@happier-dev/protocol/profiles/v2/schema'),
            import('@happier-dev/protocol/prompts/library/promptLibraryActionOperations'),
        ]);
        const accountLifetime = clientAccountLifetime();
        const profiles: import('@happier-dev/protocol/profiles/profileRecordV1').ProfileRecordV1[] = [];
        const contexts: ActionExecutorContext[] = [];
        const documents = new Map<string, import('@happier-dev/protocol/prompts/library/promptLibraryActionOperations').PromptLibraryStoredArtifact>();
        const store: import('@happier-dev/protocol/prompts/library/promptLibraryActionOperations').PromptLibraryArtifactStore = {
            read: async id => documents.get(id) ?? null,
            update: async ({ artifactId, header, body }) => { documents.set(artifactId, { id: artifactId, header, body,
                revision: { headerVersion: 1, bodyVersion: 2 } }); },
            create: async ({ header, body }) => {
                const artifactId = 'saved-prompt';
                documents.set(artifactId, { id: artifactId, header, body, revision: { headerVersion: 1, bodyVersion: 1 } });
                return artifactId;
            },
        };
        let confirmations = 0;
        let approvals = 0;
        const actionsSettings = normalizeActionsSettingsV1({ v: 1,
            actions: { 'launch_profiles.create': { approvalRequiredSurfaces: ['plugin'] },
                [formatQualifiedPluginActionId({ pluginId: CALLER_PLUGIN_ID, localId: 'refresh-index' })]: { approvalRequiredSurfaces: direct ? ['plugin'] : ['plugin', 'ui'] } } });
        // Only persistent Profile/approval storage and the native dialog are
        // substituted; registration, nested dispatch and Profile policy stay real.
        const operations = createProfileOperations({
            readCatalog: () => ({ source: 'destination', authority: 'active', controlRevision: 1,
                control: { revision: 1, record: { v: 1, phase: 'active', sourceSettingsVersion: 0, migratedLogicalRevision: 0, inventory: [] } },
                status: 'ready', records: profiles.map(record => ({ record, revision: 1 })), diagnostics: [], referenceGuardRevision: 1 }),
            artifactsById: () => new Map(),
            writeRecord: async ({ record }) => { profiles.push(record); return { status: 'updated', id: record.id, revision: 1 }; },
            deleteRecord: async () => { throw new Error('Unexpected Profile deletion'); },
        });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            readActionsSettings: () => actionsSettings,
            profileActionExecute: async (request, context) => {
                contexts.push(context);
                return createProfileActionExecuteV1({ operations })(request, context);
            },
            promptDocCreate: async (request, context) => {
                if (context) contexts.push(context);
                return createPromptDocInLibrary({ store, request });
            },
            approvalsCreate: async () => { approvals++; return { artifactId: 'nested-profile-approval' }; },
        }));
        const profileInput = { expectedRevision: 'absent', profile: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'reviewed-default', name: 'Reviewed default',
            extraEnvironmentVariables: [], defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {},
            compatibilityByTargetKey: {}, createdAt: 1, updatedAt: 1 }) };
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime,
            dangerLevel: 'writesRemote', surfaces: ['ui', 'plugin'],
            confirmationWhen: { presentUserUi: false },
            accountHandler: async (_input, context) => {
                if (capability === 'services') {
                    await context.services.actions.execute('launch_profiles.create', profileInput);
                    return context.services.actions.execute('prompt_doc.create', { title: 'Saved default', markdown: 'Fix it carefully.' });
                }
                await context.ui!.executeAction('launch_profiles.create', profileInput);
                return context.ui!.executeAction('prompt_doc.create', { title: 'Saved default', markdown: 'Fix it carefully.' });
            },
        });
        nestedActionConfirmation.onShow = approve => { confirmations++; approve(); };
        await activation.composition.unload();
        try {
            expect((await activation.composition.reconcile([activation.activation])).map(attempt => attempt.result)).toEqual([{ ok: true }]);
            const outcome = await dispatchPluginSurfaceAction({
                action: { pluginId: activation.action.pluginId, localId: activation.action.id }, input: {},
                invocationSurface: confirmed ? 'ui' : 'plugin', clientAction: {},
                originSurface: confirmed ? 'ui' : 'agent',
                pluginUiProjection: activation.projection, resolveContributedAction: resolveExactClientAction(activation.action),
                hostAction: { execute: executor.execute, context: {
                    serverId: accountLifetime.scope.serverId, runtimeAccountId: accountLifetime.scope.accountId,
                    actionsSettings,
                    authority: confirmed ? 'present_user' : 'account_automation',
                    ...(confirmed ? {} : { interactivePresentation: 'unavailable' as const }),
                } },
            });
            if (confirmed) {
                expect(outcome, JSON.stringify({ outcome, confirmations, approvals })).toMatchObject({ ok: true, result: { ok: true, artifactId: 'saved-prompt' } });
                expect(profiles.map(record => record.id)).toEqual(['reviewed-default']);
                expect(documents.get('saved-prompt')?.body).toContain('Fix it carefully.');
                expect(contexts).toHaveLength(2);
                for (const context of contexts) expect(context).toEqual(expect.objectContaining({ surface: 'plugin', authority: 'account_automation',
                    actionCaller: expect.objectContaining({ kind: 'plugin', pluginId: activation.action.pluginId,
                        contributionLocalId: activation.action.id, occurrenceId: activation.action.occurrenceId }) }));
            } else {
                expect(outcome).toMatchObject({ ok: false, reason: 'action_interactive_review_required' });
                expect(profiles).toEqual([]);
                expect(contexts).toEqual([]);
                expect(documents.size).toBe(0);
            }
            expect(confirmations).toBe(confirmed && !direct ? 1 : 0);
            expect(approvals).toBe(0);
        } finally { nestedActionConfirmation.onShow = null; await activation.composition.unload(); accountLifetime.retire(); }
    });

    it.each(['account', 'materialized Machine', 'source-backed Machine'] as const)('retains %s client-executable custody through the nested Account host transport', async placement => {
        const [{ projectExternalActionRequesterInvocationContextV1 }, { resolveOriginalAccountPluginInvocation }] = await Promise.all([
            import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1'), import('@/sync/api/externalActionAccountTransport'),
        ]);
        const accountLifetime = clientAccountLifetime(rpcHomes.get('server-client-action')!.id);
        const accountSourceCustody = { kind: 'account_release' as const, pluginId: CALLER_PLUGIN_ID,
            version: '1.2.3', archiveDigestSha256: `sha256:${'a'.repeat(64)}` };
        const developmentSource = { kind: 'development' as const, registeredRootId: 'client-action-root' };
        const materializedSource = { kind: 'managed' as const, immutableGenerationId: 'client-generation', installSource: 'localPath' as const };
        const sourceCustody = placement === 'account' ? accountSourceCustody
            : placement === 'materialized Machine' ? materializedSource : developmentSource;
        const issued: unknown[] = [];
        const callers: unknown[] = [];
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            notificationsNotifyMe: async (_input, context) => {
                const caller = resolveOriginalAccountPluginInvocation(context.actionCaller);
                if (!caller.ok) return caller;
                callers.push(caller.pluginInvocation);
                issued.push(projectExternalActionRequesterInvocationContextV1(context));
                return { attemptedChannels: 1, deliveredChannels: 1 };
            },
        }));
        const activation = createClientActionActivation({ accountLifetime, ...(placement === 'account'
            ? { accountPlacement: true, accountSourceCustody,
                accountHandler: async (_input, context) => context.ui!.executeAction('notifications.notify_me', { message: 'Review ready' }) }
            : { ...(placement === 'materialized Machine' ? { machineSourceCustody: materializedSource }
                : { machineExecutionOrigin: { serverIdentityId: CLIENT_ACTION_ORIGIN.serverIdentityId, sourceRef: {
                    machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId, pluginId: CALLER_PLUGIN_ID, sourceCustody: developmentSource,
                } } }),
                handler: async (_input, context) => context.ui.executeAction('notifications.notify_me', { message: 'Review ready' }) }) });
        await activation.composition.unload();
        try {
            expect((await activation.composition.reconcile([activation.activation])).map(attempt => attempt.result)).toEqual([{ ok: true }]);
            const outcome = await dispatchPluginSurfaceAction({
                action: { pluginId: activation.action.pluginId, localId: activation.action.id }, input: {},
                invocationSurface: 'ui', originSurface: 'ui', clientAction: {},
                pluginUiProjection: activation.projection, resolveContributedAction: resolveExactClientAction(activation.action),
                hostAction: { execute: executor.execute, context: {
                    serverId: accountLifetime.scope.serverId, runtimeAccountId: accountLifetime.scope.accountId, authority: 'present_user',
                } },
            });
            expect(outcome, JSON.stringify(outcome)).toEqual({ ok: true, result: { attemptedChannels: 1, deliveredChannels: 1 } });
            expect(callers).toEqual([{ kind: 'clientPluginAction', clientActionBinding: {
                pluginId: CALLER_PLUGIN_ID, contributionLocalId: activation.action.id, occurrenceId: activation.action.occurrenceId,
                sourceCustody,
                ...(placement === 'account' ? { pluginVersion: accountSourceCustody.version }
                    : placement === 'materialized Machine' ? { materializationRef: CLIENT_ACTION_ORIGIN.materializationRef } : {}),
            } }]);
            expect(issued).toEqual([expect.objectContaining({ surface: 'plugin', authority: 'account_automation',
                caller: expect.objectContaining({ kind: 'plugin', pluginId: CALLER_PLUGIN_ID,
                    contributionLocalId: activation.action.id, occurrenceId: activation.action.occurrenceId, sourceCustody }) })]);
        } finally { await activation.composition.unload(); accountLifetime.retire(); }
    });

    it('keeps Account execution local when an optional Machine transport is present', async () => {
        const accountLifetime = clientAccountLifetime();
        const machine = vi.fn<PluginSurfaceContributedActionTransport>(async () => { throw new Error('Account handler must not be sent to a Machine'); });
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime,
            accountHandler: async (_input, context) => ({ host: 'invoking-process', invocationId: context.invocationId ?? null,
                requestId: context.requestId ?? null }) });
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            expect(await dispatchPluginSurfaceAction({
                actionRequestId: 'optional-machine-read-request',
                action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, input: {},
                clientAction: {}, contributedAction: { machineId: 'optional-provider-machine', serverId: 'server-client-action', execute: machine },
                pluginUiProjection: activation.projection, resolveContributedAction: resolveExactClientAction(activation.action),
            })).toEqual({ ok: true, result: { host: 'invoking-process', invocationId: 'optional-machine-read-request',
                requestId: 'optional-machine-read-request' } });
            expect(machine).not.toHaveBeenCalled();
        } finally { await activation.composition.unload(); accountLifetime.retire(); }
    });

    it.each([false, true])('preserves the host Action branch before an identically named local daemon Action: explicit=%s', async (explicit) => {
        const accountLifetime = clientAccountLifetime();
        const target = definePlugin({ id: CALLER_PLUGIN_ID, version: '1.2.3', actions: {
            'refresh-index': { title: 'Account entry', scopes: ['global'], surfaces: ['ui'], dangerLevel: 'safe',
                execution: { target: 'account', account: { artifactId: CLIENT_ACTION_TARGET.artifactId,
                    exportName: CLIENT_ACTION_TARGET.exportName } }, run: async () => null },
            wait: { title: 'Local wait', surfaces: ['plugin'], dangerLevel: 'safe', execution: { target: 'daemon' }, run: async () => null },
        } });
        const parsed = ingestPluginManifestV2(target.manifest);
        if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
        replacePluginAccountAvailabilityProjection({ scope: accountLifetime.scope, snapshot: { availabilityCursor: 1,
            materializations: [], snapshots: [], intentReads: [{ pluginId: parsed.manifest.id, response: {
                availabilityCursor: 1, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
                intent: { pluginId: parsed.manifest.id, desiredVersion: parsed.manifest.version, enabled: true,
                    offlineUiHosting: 'disabled', writableCollections: [], revision: 'one' },
                release: { ref: { pluginId: parsed.manifest.id, version: parsed.manifest.version },
                    archiveDigestSha256: `sha256:${'a'.repeat(64)}`, normalizedManifest: parsed.manifest,
                    collectionContracts: [], uiSlots: [], packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
            } }] } });
        const selected = readPluginAccountAvailability(accountLifetime.scope).readCurrentAccountExecution(CALLER_PLUGIN_ID);
        if (selected.kind !== 'available') throw new Error('Expected current Account execution');
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime,
            accountManifest: target.manifest, occurrenceId: selected.custodyId, accountHandler: async (_value, context) => {
                try { return await context.services.actions.execute(explicit ? { pluginId: CALLER_PLUGIN_ID, localId: 'wait' } : 'wait', {}); }
                catch (error) { if (isPluginError(error)) return { code: error.code }; throw error; }
            } });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({}));
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            expect(await dispatchPluginSurfaceAction({ action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, input: {},
                clientAction: {}, pluginUiProjection: activation.projection, resolveContributedAction: resolveExactClientAction(activation.action),
                hostAction: { execute: executor.execute, context: { serverId: accountLifetime.scope.serverId, runtimeAccountId: accountLifetime.scope.accountId } },
            })).toEqual({ ok: true, result: { code: explicit ? 'plugin_action_machine_required' : 'invalid_parameters' } });
        } finally { await activation.composition.unload(); accountLifetime.retire(); }
    });

    it.each(['mounted', 'host', 'host Session', 'host Run', 'host cold', 'Session operand', 'Session unavailable', 'Session outer unavailable', 'Session projection unavailable', 'exact Machine', 'exact offline Machine', 'exact cold offline Machine'] as const)('routes or refuses a nested Account Action using the selected Machine and UI origin (%s)', async placement => {
        const accountLifetime = clientAccountLifetime();
        const sessionOperand = placement.startsWith('Session ');
        const sourceSessionId = `source-session-${placement.replaceAll(' ', '-').toLowerCase()}`;
        const explicitTarget = placement === 'host' || placement === 'host cold';
        const exactMachine = placement.startsWith('exact ');
        const providerMachineId = 'provider-machine';
        const sourceId = 'acme.provider-source';
        const provider = PluginProjectedActionV2Schema.parse({ ...resolveDaemonTargetAction({ pluginId: sourceId, localId: 'list' }), surfaces: ['plugin'],
            ...(sessionOperand ? { sessionTarget: { field: 'sessionId', cardinality: 'one' } } : {}) });
        clientActionSchemasByQualifiedId.set(`${sourceId}/list`, { inputSchema: {} });
        const origin = clientActionExecutionOrigin(sourceId);
        const executionOrigin = { ...origin, materializationRef: { ...origin.materializationRef, machineId: providerMachineId } };
        const published = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            installedPackagesById: { [sourceId]: { id: sourceId, displayName: 'Source', version: '1.2.3', enabled: true,
                source: { kind: 'local', locator: '/plugins/source' }, occurrenceId: provider.occurrenceId,
                executionOrigin, declaresContributionPoints: false } },
            actionsById: { [`${sourceId}/list`]: { ...provider, executionOrigin } }, familiesById: {},
        });
        const requests: ReturnType<typeof DaemonPluginStructuredMessageActionExecuteRequestSchema.parse>[] = [];
        const machine: PluginSurfaceContributedActionTransport = async (machineId, request) => {
            requests.push(DaemonPluginStructuredMessageActionExecuteRequestSchema.parse({
                machineId, qualifiedActionId: request.qualifiedActionId,
                expectedContributorOccurrenceId: request.expectedContributorOccurrenceId,
                executionSurface: request.executionSurface, invocation: request.invocation,
                input: request.input, sessionId: request.sessionId,
            }));
            return { supported: true, result: { ok: true, result: { rows: ['provider'] } } };
        };
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime,
            ...(placement === 'Session outer unavailable' ? { sessionTarget: { field: 'sessionId', cardinality: 'one' as const } } : {}),
            accountHandler: async (_value, context) => context.services.actions.execute({ pluginId: sourceId, localId: 'list' },
                sessionOperand ? { sessionId: sourceSessionId } : {},
                exactMachine ? { machineId: providerMachineId, machineAvailability: 'current' } : undefined) });
        daemonRpc.mockImplementation(async request => {
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                if (placement === 'Session projection unavailable') throw new Error('Machine projection transport is unavailable');
                return { protocolVersion: 1, projection: published };
            }
            if (request.method !== RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) return answerActionSchemasRead(request);
            const reply = await machine(request.machineId, request.payload);
            if (!reply.supported) throw new Error('Expected the Machine boundary to support the Action');
            return reply.result;
        });
        if (placement === 'exact cold offline Machine') network.setRpcAckResponder(async request => {
            expect(request.targetId).toBe(providerMachineId);
            expect(request.method).toBe(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
            return { ok: false, error: 'target_unavailable', errorCode: 'target_unavailable',
                details: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } };
        });
        const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
        const executor = sessionOperand ? { execute: scopedHomeActionExecutor(accountLifetime.scope) }
            : createActionExecutor(createActionExecutorBoundaryFixture({}));
        if (sessionOperand) {
            // The app entry installs the Sync implementation used by the real
            // scoped executor's exact Session-address hydration.
            await import('@/sync/syncEngine');
            const { createSessionFixture, createPlainSessionByIdResponseFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
            const { createSessionReadBatchFetchBoundary } = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
            const previous = getStorage().getState();
            onTestFinished(() => getStorage().setState(previous, true));
            const session = createSessionFixture({ id: sourceSessionId, encryptionMode: 'plain',
                metadata: { ...(placement === 'Session unavailable' || placement === 'Session outer unavailable' ? {} : { machineId: providerMachineId }), path: '/source-project' } });
            network.setHttpResponder(createSessionReadBatchFetchBoundary(async (url, init) => new URL(String(url)).pathname === `/v2/sessions/${sourceSessionId}`
                ? Response.json(createPlainSessionByIdResponseFixture(session))
                : createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init)));
        }
        const selectedAction = { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id };
        const hostContext = { serverId: accountLifetime.scope.serverId, runtimeAccountId: accountLifetime.scope.accountId };
        const resolveContributedAction = (identity: PluginContributionIdentityV1) => identity.pluginId === sourceId && placement !== 'host cold'
            ? (sessionOperand || exactMachine ? { ...provider, occurrenceId: 'ambient-source-occurrence' } : provider)
            : resolveExactClientAction(activation.action)(identity);
        const relayedTargets = explicitTarget ? await installDispatcherAccountActionRelay(providerMachineId, (request, machineId) => {
            expect(request.action).toEqual(selectedAction);
            expect(requests).toHaveLength(0);
            return dispatchPluginSurfaceAction({
                action: request.action, input: request.input, invocationSurface: 'ui',
                clientAction: {}, pluginUiProjection: activation.projection, resolveContributedAction,
                hostAction: { execute: executor.execute, context: { ...hostContext, defaultSessionMachineId: machineId } },
            });
        }) : [];
        await activation.composition.unload();
        if (placement === 'exact offline Machine') {
            const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
            const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
            const previous = getStorage().getState();
            onTestFinished(() => getStorage().setState(previous, true));
            const machine = createHydratedPlainMachineFixture({ id: providerMachineId, accountId: accountLifetime.scope.accountId,
                machine: { active: false, activeAt: Date.now(), presenceProtocolVersion: 1 } });
            await publishMachineInventoryForTest(accountLifetime.scope, [machine]);
        }
        try {
            await activation.composition.reconcile([activation.activation]);
            const settleContributedAction: NonNullable<DispatchPluginSurfaceActionInput['settleContributedAction']> = async (_identity, options) => options.placement === 'daemon'
                ? { ok: false, code: 'unavailable', reason: 'plugin_surface_contributed_action_unavailable' }
                : { ok: true, binding: undefined };
            const outcome = await dispatchPluginSurfaceAction({
                action: selectedAction,
                input: placement === 'Session outer unavailable' ? { sessionId: sourceSessionId } : {},
                ...(placement === 'Session outer unavailable' ? { settleContributedAction } : {}),
                invocationSurface: 'ui', clientAction: {},
                ...(placement === 'mounted' ? {
                    contributedAction: { machineId: providerMachineId, serverId: 'server-client-action', execute: machine },
                } : { hostAction: { execute: executor.execute, context: {
                    ...hostContext,
                    ...(explicitTarget ? { externalActionTarget: { kind: 'machine' as const, machineId: providerMachineId } }
                        : placement === 'host Session' || exactMachine ? {
                            defaultSessionMachineId: exactMachine ? 'ambient-machine' : providerMachineId,
                            ...(exactMachine ? { defaultSessionId: 'containing-session' } : {}),
                        }
                            : placement === 'host Run' ? { executionRunTargetMachineId: providerMachineId }
                                : { defaultSessionMachineId: 'other-machine' }),
                } } }),
                pluginUiProjection: activation.projection,
                resolveContributedAction,
            });
            if (placement === 'exact offline Machine' || placement === 'exact cold offline Machine') {
                expect(outcome).toMatchObject({ ok: false, reason: placement === 'exact offline Machine' ? 'machine_unreachable' : 'machine_offline' });
                expect(requests).toHaveLength(0);
                return;
            }
            if (placement === 'Session unavailable' || placement === 'Session outer unavailable' || placement === 'Session projection unavailable') {
                expect(outcome).toMatchObject({ ok: false, reason: placement !== 'Session projection unavailable'
                    ? 'plugin_action_machine_required' : 'plugin_surface_action_projection_unavailable' });
                expect(requests).toHaveLength(0);
                return;
            }
            expect(outcome).toEqual({ ok: true, result: { rows: ['provider'] } });
            expect(relayedTargets).toEqual(explicitTarget ? [providerMachineId] : []);
            expect(requests).toHaveLength(1);
            expect(requests[0]).toMatchObject({ machineId: providerMachineId, expectedContributorOccurrenceId: provider.occurrenceId,
                executionSurface: 'ui', invocation: { kind: 'clientPluginAction' },
                ...(exactMachine ? { sessionId: 'containing-session' } : {}) });
        } finally { await activation.composition.unload(); accountLifetime.retire(); }
    });

    it.each([false, true])('signs the selected Machine before dispatch (with Project: %s)', async withProject => {
        const accountLifetime = clientAccountLifetime();
        const pickerMachine = 'picked-runner';
        const defaultMachine = 'ambient-runner';
        const project = { machineId: pickerMachine, directory: '/work/selected', workspaceRefId: 'selected-project' };
        const externalActionTarget = { kind: 'machine' as const, machineId: pickerMachine, ...(withProject ? { project } : {}) };
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime,
            accountHandler: async () => ({ received: true }) });
        const action = { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id };
        const resolveContributedAction = resolveExactClientAction(activation.action);
        const execute = createActionExecutor(createActionExecutorBoundaryFixture({})).execute;
        const context = { serverId: accountLifetime.scope.serverId, runtimeAccountId: accountLifetime.scope.accountId,
            defaultSessionMachineId: defaultMachine };
        const received = await installDispatcherAccountActionRelay(pickerMachine, async (request, _machineId, signedTarget) => {
            expect(signedTarget).toEqual(externalActionTarget);
            expect(request.action).toEqual(action);
            return { ok: true, result: { received: true } };
        });
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const api = createPluginSurfaceActionHostApi({ surfaceContext: surfaceContext(),
                callerBinding: mountedCallerBinding({ machineId: defaultMachine }), callerSourceCustody: TARGET_SOURCE_CUSTODY,
                clientAction: {}, pluginUiProjection: activation.projection, resolveContributedAction,
                hostAction: { execute, context },
            });
            await expect(api.handleRequest(executeActionRequest({ action, input: {}, externalActionTarget })))
                .resolves.toEqual({ received: true });
            expect(received).toEqual([pickerMachine]);
        } finally { await activation.composition.unload(); accountLifetime.retire(); }
    });

    it.each(['cancel', 'detach', 'approve', 'reject'] as const)('settles real Design background removal after Inspector %s', async mode => {
        const { JSDOM } = await import('jsdom');
        const { act: domAct } = await import('react');
        const { mkdtemp, rm } = await import('node:fs/promises');
        const { tmpdir } = await import('node:os');
        const { join } = await import('node:path');
        const configurationModule = await import('../../../../../cli/src/configuration');
        const { createHeldBackgroundRemovalBoundary, BACKGROUND_REMOVAL_INPUT_PNG, BACKGROUND_REMOVAL_OUTPUT_PNG } = await import('../../../../../cli/src/daemon/inference/backgroundRemovalBoundary.testkit');
        const { createPlainAccountArtifactHttpBoundary } = await import('../../../../../cli/src/api/artifacts/accountArtifactStore.testkit');
        const { createCredentialedAccountArtifactStore } = await import('../../../../../cli/src/api/artifacts/accountArtifactStore');
        const { runWithServerHttpBaseUrl } = await import('../../../../../cli/src/api/client/serverHttpBaseUrl');
        const { createActionOperationSnapshotPublisher, emitActionOperationSnapshotV1 } = await import('../../../../../cli/src/api/machine/actionOperationSnapshotPublisher');
        const { consumeActionOperationSnapshotPush } = await import('@/sync/domains/actionOperations/consumeActionOperationSnapshotPush');
        const { getActionOperation } = await import('@/sync/ops/actionOperations');
        const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
        const { actionOperationSelectors } = await import('@/sync/domains/actionOperations/actionOperationSelectors');
        const { createHostActionOperationRuntime } = await import('../../../../../cli/src/daemon/actionOperations/createHostActionOperationRuntime');
        const { ACTION_OPERATION_RPC_METHODS_V1, ACTION_OPERATION_RPC_METHODS_V2, ActionOperationRevisionEphemeralV1Schema } = await import('@happier-dev/protocol/actions/operations/v1');
        const { activate, manifest } = await import('../../../../../../packages/plugins/design/src/manifest');
        const { DESIGN_ACTION_IDS } = await import('../../../../../../packages/plugins/design/src/actions/designActionIds');
        const { createAuthoredAdmittedPluginRuntimeFixture } = await import('../../../../../cli/src/plugins/testkit/admittedRuntime');
        const { resolvePluginMachineExecutionOrigin } = await import('../../../../../cli/src/plugins/runtime/resolvePluginMachineExecutionOrigin');
        const { createActionSettingsProvider } = await import('../../../../../cli/src/settings/actionsSettingsProvider');
        const { loadInstalledPlugins } = await import('../../../../../cli/src/plugins/discovery/load/installed');
        const { projectLoadedPluginContributes } = await import('../../../../../cli/src/plugins/projection/registry/fullProjection');
        const { createResolvedContributionRegistry } = await import('../../../../../cli/src/plugins/projection/registry/createResolvedContributionRegistry');
        const { createDaemonExternalActionContributedInvoker } = await import('../../../../../cli/src/daemon/externalActions/createDaemonExternalActionContributedInvoker');
        const { executeExternalAction } = await import('../../../../../cli/src/daemon/externalActions/executeExternalAction');
        const { createDaemonExternalActionTargetResolver } = await import('../../../../../cli/src/daemon/externalActions/daemonExternalActionTargetResolver');
        const { createCliActionExecutorFromCredentials } = await import('../../../../../cli/src/session/actions/createCliActionExecutorFromCredentials');
        const { AccountSettingsSchema } = await import('@happier-dev/protocol');
        const { decodeStoredCredentials } = await import('../../../../../cli/src/persistence');
        const { projectRequesterAccountActionAuthorization } = await import('../../../../../cli/src/daemon/sessionEncryption/requesterAccountActionProjection');
        const { projectActionFailureCauseV1, readActionFailureCauseV1 } = await import('@happier-dev/protocol/actions/actionExecutionResult');
        const { resolveCurrentUiActionMachineId } = await import('@/sync/ops/actions/accountActionDeps');
        const { buildPluginMountedActionsProjectionV2 } = await import('../../../../../cli/src/plugins/projection/registry/projection/v2');
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { createPricingWork } = await import('../../../../../../packages/plugins/design/src/testkit/pricingWork');
        const { importDesignHtml } = await import('../../../../../../packages/plugins/design/src/artifacts/designMarkup');
        const { createDesignPackageAssetV1, encodeDesignPackageV1, decodeDesignPackageV1, DESIGN_PACKAGE_MIME_V1 } = await import('../../../../../../packages/plugins/design/src/artifacts/designPackageV1');
        const { DesignWorkV1Schema } = await import('../../../../../../packages/plugins/design/src/artifacts/designWorkV1');
        const { DESIGN_STUDIO_ID } = await import('../../../../../../packages/plugins/design/src/ui/designPage');
        const { artifactReadResponse } = await import('../../../../../cli/src/testkit/http/artifactHome');
        const { DiscussionListResponseV1Schema } = await import('@happier-dev/protocol/discussions/api');
        const home = rpcHomes.get('server-client-action')!;
        const accountContext = await captureLazyActionAccountContext(home.id);
        const lifetime = accountContext.accountLifetime;
        onTestFinished(() => accountContext.dispose());
        const homeIdentity = 'srv_client_action';
        const mountedMachineId = 'offline-design-mount';
        const selectedMachineId = 'selected-design-runner';
        const identity = { pluginId: manifest.id, localId: DESIGN_ACTION_IDS.assetsRemoveBackground };
        const asks = mode === 'approve' || mode === 'reject';
        const installedAccountId = asks ? 'design-runner-custodian' : lifetime.scope.accountId;
        const settings = normalizeActionsSettingsV1({ v: 1, actions: asks
            ? { [formatQualifiedPluginActionId(identity)]: { approvalRequiredSurfaces: ['ui'] } } : {} });
        const requesterSettings = createActionSettingsProvider({
            getAccountSettings: () => AccountSettingsSchema.parse({ actionsSettingsV1: settings }),
        });
        if (asks) {
            const previous = getStorage().getState().settings.actionsSettingsV1;
            getStorage().setState(state => ({ settings: { ...state.settings, actionsSettingsV1: settings } }));
            onTestFinished(() => getStorage().setState(state => ({ settings: { ...state.settings, actionsSettingsV1: previous } })));
        }
        const shown = createDeferred<{ approve: () => void; reject: () => void }>();
        const prompt = vi.fn((approve: () => void, reject: () => void) => shown.resolve({ approve, reject }));
        if (asks) {
            nestedActionConfirmation.onShow = prompt;
            onTestFinished(() => { nestedActionConfirmation.onShow = null; });
        }
        const temp = await mkdtemp(join(tmpdir(), 'design-cancel-inspector-'));
        const previousHome = process.env.HAPPIER_HOME_DIR;
        process.env.HAPPIER_HOME_DIR = temp;
        configurationModule.reloadConfiguration();
        onTestFinished(async () => {
            if (previousHome === undefined) delete process.env.HAPPIER_HOME_DIR; else process.env.HAPPIER_HOME_DIR = previousHome;
            configurationModule.reloadConfiguration(); await rm(temp, { recursive: true, force: true });
        });
        const inference = await createHeldBackgroundRemovalBoundary();
        onTestFinished(() => inference.dispose());
        const artifacts = createPlainAccountArtifactHttpBoundary(lifetime.scope.accountId);
        const { default: axios } = await import('axios');
        const { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } =
            await import('@happier-dev/protocol/automations/automationActionTriggerV1');
        const indexUrl = new URL(AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, home.serverUrl).href;
        const originalRequest = axios.request.bind(axios);
        const automationIndex = vi.spyOn(axios, 'request').mockImplementation(async config => {
            if (config.method === 'GET' && config.url === indexUrl) {
                return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
            }
            return await originalRequest(config);
        });
        onTestFinished(() => automationIndex.mockRestore());
        const work = createPricingWork();
        const frame = work.frames['pricing-page']!;
        frame.layerTree = importDesignHtml('<img alt="Cutout portrait">');
        const nodeId = frame.layerTree.roots[0]!;
        const node = frame.layerTree.nodes[nodeId]!;
        if (node.kind !== 'element') throw new Error('Expected fixture image');
        const original = createDesignPackageAssetV1('image/png', BACKGROUND_REMOVAL_INPUT_PNG);
        frame.layerTree.nodes[nodeId] = { ...node, assetId: original.assetId };
        work.assets.push(original.assetId);
        const packageBytes = encodeDesignPackageV1({ snapshot: JSON.stringify(work), assets: [original], fontFaces: [] });
        // Seed through the actual Artifact writer, not a row or a pack receipt.
        const seedStore = createCredentialedAccountArtifactStore(artifacts.credentials);
        const seed = await runWithServerHttpBaseUrl(home.serverUrl, () => seedStore.create({
            header: { kind: work.kind, title: 'Inspector cancellation Work' },
            binary: { bytes: packageBytes, mime: DESIGN_PACKAGE_MIME_V1 },
        }));
        // Every reopen creates a separate store and consumes the persisted binary carrier.
        const reopen = () => runWithServerHttpBaseUrl(home.serverUrl, async () => {
            const reader = createCredentialedAccountArtifactStore(artifacts.credentials);
            const artifact = await reader.read(seed.artifactId);
            if (!artifact?.body || artifact.access !== 'owner') throw new Error('Expected independently reopened owned Work');
            const media = decodeDesignPackageV1(await reader.readBinary({ artifactId: seed.artifactId, body: artifact.body }));
            return { artifactId: artifact.artifactId, revision: artifact.revision,
                title: 'Inspector cancellation Work', canEdit: true, work: DesignWorkV1Schema.parse(JSON.parse(media.snapshot)), media };
        });
        const opened = await reopen();
        const operationScope = { accountId: lifetime.scope.accountId, machineId: selectedMachineId };
        const reportStage = (stage: string) => console.log('INSPECTOR_STAGE', mode, stage);
        const pendingPushes = new Set<Promise<void>>();
        let tracking = true;
        let guestRequestId: string | undefined;
        let watchOutcome: string | undefined;
        let readOutcome: string | undefined;
        const safeOutcome = (error: unknown) => isPluginError(error)
            ? [error.code, ...(error.diagnostics?.map(({ code }) => code) ?? [])].join('/')
            : error instanceof Error ? error.name : typeof error;
        const pushErrors: unknown[] = [];
        const publishSnapshot = createActionOperationSnapshotPublisher({
            readAccountId: () => lifetime.scope.accountId, serverBaseUrl: home.serverUrl,
            readCredentials: async () => artifacts.credentials,
            publishContent: content => emitActionOperationSnapshotV1({ machineId: selectedMachineId, content,
                // The socket/network boundary transports the producer's actual
                // envelope; no test writes or fabricates a UI operation snapshot.
                socket: { emit: vi.fn().mockImplementation((_event, wire: unknown) => {
                    const update = ActionOperationRevisionEphemeralV1Schema.parse(wire);
                    reportStage('daemon_published');
                    const pending = consumeActionOperationSnapshotPush({ update,
                        accountId: lifetime.scope.accountId, accountEncryptionMode: 'plain', sourceServerId: lifetime.scope.serverId,
                        readSnapshot: async operationId => {
                            reportStage('qualified_read_started');
                            try {
                                const result = await getActionOperation({ operationId, machineId: selectedMachineId,
                                    serverId: home.id, accountId: lifetime.scope.accountId, requireCurrentDomainFacts: true });
                                reportStage('qualified_read_' + result.kind);
                                return result;
                            } catch (error) {
                                reportStage('qualified_read_refused');
                                throw error;
                            }
                        },
                        shouldContinue: () => tracking,
                        onSnapshot: () => { reportStage('ui_snapshot_admitted'); },
                    });
                    pendingPushes.add(pending);
                    void pending.catch(error => { pushErrors.push(error); }).finally(() => pendingPushes.delete(pending));
                }) },
            }),
        });
        const operationHost = createHostActionOperationRuntime({ ...operationScope, serverId: home.id,
            resolveAccountId: async () => lifetime.scope.accountId, publishSnapshot });
        const boundaryStages: string[] = [];
        const fixtureFailures: unknown[] = [];
        const recordFixtureFailure = (error: unknown, stage: string) => {
            const fixtureReason = error instanceof Error && [
                'Unexpected external Action fixture Account mode', 'Unexpected external Action fixture target',
                'Expected an external Action authorization request', 'Invalid external Action request binding',
                'Invalid encrypted external Action fixture request', 'Expected an authorized private requester Account carrier',
                'Invalid private requester Account carrier', 'Missing private requester invocation',
                'Expected opened requester credentials', 'Expected the receiving requester Account projection',
            ].find(reason => reason === error.message);
            fixtureFailures.push({ stage, fixtureReason: fixtureReason || undefined,
                cause: projectActionFailureCauseV1(error, 'fixture') });
        };
        const receivedContexts: ActionExecutorContext[] = [];
        const outsiderResponses: unknown[] = [];
        const receiverFailures: { errorCode: string; failureCause: unknown }[] = [];
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: home.serverUrl,
            serverIdentityId: homeIdentity, accountId: lifetime.scope.accountId, machineId: selectedMachineId,
            actionId: 'action.invoke', tokenEpoch: 0,
            custodian: { accountId: installedAccountId, displayName: 'Installed Account' }, sharedMachineRole: 'manage',
            failure: value => { const result = ActionExecuteFailureSchema.safeParse(value); return result.success ? result.data : null; },
            execute: async (value, context) => {
                reportStage('requester_opened');
                boundaryStages.push('requester_opened');
                const credentials = decodeStoredCredentials(context.requesterAccountContext);
                if (!credentials) throw new Error('Expected opened requester credentials');
                // The verified HTTP receiver supplies the captured Account to
                // the same projection owner used by nested daemon Actions.
                const authorization = await projectRequesterAccountActionAuthorization({
                    authorization: context.authorization, invocation: context.invocation, serverIdentityId: homeIdentity,
                    bootstrap: { credentials, serverHttpBaseUrl: home.serverUrl, isCurrent: async () => true,
                        ...(asks ? { readAccountSettings: async () => ({ actionsSettingsV1: settings }) } : {}),
                        attribution: { accountId: lifetime.scope.accountId, serverId: asks ? home.id : homeIdentity, machineId: selectedMachineId,
                            installationId: boundary.machine.installationId! } },
                });
                if (!authorization) throw new Error('Expected the receiving requester Account projection');
                boundaryStages.push('requester_projected');
                if (asks) {
                    const cli = createCliActionExecutorFromCredentials({
                        credentials, readCredentials: async () => credentials,
                        resolveAuthenticatedAccountId: async () => lifetime.scope.accountId,
                        admittedAccountEncryptionMode: 'plain', actionsSettingsProvider: requesterSettings,
                        serverId: home.id, serverIdentityId: homeIdentity, serverApiUrl: home.serverUrl,
                        machineId: selectedMachineId, pluginActionExecutionOwner: 'current_process',
                        runActionOperation: operationHost.runActionOperation,
                        invokeContributedAction: request => invoke(request, credentials),
                    });
                    const executor = { execute: (...args: Parameters<typeof cli.execute>) => {
                        if (args[2]) receivedContexts.push(args[2]);
                        return cli.execute(...args);
                    } };
                    const requesterPrincipal = { authority: 'present_user' as const, accountId: lifetime.scope.accountId,
                        authentication: { kind: 'account' as const, tokenEpoch: 0 } };
                    const resolveRequesterTarget = createDaemonExternalActionTargetResolver({ credentials, serverApiUrl: home.serverUrl });
                    const receive = (accountId: string) => executeExternalAction({
                        receivingCustody: testAccountActionCustody,
                        actionId: 'action.invoke', envelope: context.envelope, principal: { ...requesterPrincipal, accountId },
                        currentMachineId: selectedMachineId, currentAccountId: installedAccountId, currentServerId: home.id,
                        currentInstallationId: context.authorization.binding.installationId,
                        externalActionMachineRequestPrivateKey: boundary.installationPrivateKey,
                        executionAuthorization: context.authorization, verifyExecutionAuthorization: async () => true,
                        prepareRequesterAccountContext: async () => ({ authorization, executor,
                            invocation: context.invocation, actionsSettings: settings,
                            resolveTarget: resolveRequesterTarget, resolveEncryption: async () => null, dispose: async () => {} }),
                        resolveTarget: async ({ target }) => target ?? null, executor,
                        acquirePluginRuntimeRegistryLease: async () => {
                            const lease = fixture.controller.tryAcquireRuntimeRegistry();
                            if (!lease) throw new Error('Expected the receiving Design registry');
                            return lease;
                        },
                        resolvePluginExecutionOriginContext: () => ({ serverIdentityId: homeIdentity, machineId: selectedMachineId }),
                        ...(context.signal ? { signal: context.signal } : {}),
                    });
                    if (context.invocation.presentUserConfirmation) {
                        outsiderResponses.push(await receive('outsider'));
                    }
                    const result = await receive(lifetime.scope.accountId);
                    if (result.kind !== 'response' || !('execution' in result.response)) {
                        if ('errorCode' in result) receiverFailures.push({ errorCode: result.errorCode, failureCause: result.failureCause });
                        return { ok: false, errorCode: 'invalid_envelope', error: 'invalid_envelope' };
                    }
                    const execution = result.response.execution;
                    if (!execution.ok) receiverFailures.push({ errorCode: execution.errorCode, failureCause: execution.failureCause });
                    return execution.ok ? execution.result : execution;
                }
                const receiver = createActionExecutor(createActionExecutorBoundaryFixture({ invokeContributedAction: request => invoke(request, credentials) }));
                const result = await runWithServerHttpBaseUrl(home.serverUrl, () => receiver.execute('action.invoke', value, {
                    surface: 'ui', actionCaller: context.invocation.caller, authority: context.invocation.authority,
                    actionRequestId: context.authorization.binding.requestId, runtimeAccountId: lifetime.scope.accountId,
                    serverId: home.id, serverIdentityId: homeIdentity, externalActionTarget: context.target,
                    externalActionExecutionAuthorization: authorization,
                    presentUserConfirmation: context.invocation.presentUserConfirmation,
                    mountedHostedUiAction: context.invocation.mountedHostedUiAction,
                    ...(context.signal ? { signal: context.signal } : {}),
                    signExternalActionApprovalInput: ({ authorization, ...approval }) => boundary.signApprovalInput({ ...approval, authorizationToken: authorization.token }),
                }));
                boundaryStages.push('receiver_settled');
                if (!result.ok) receiverFailures.push({ errorCode: result.errorCode,
                    failureCause: readActionFailureCauseV1(result.failureCause) });
                return result.ok ? result.result : result;
            } });
        const fixture = await runWithServerHttpBaseUrl(home.serverUrl, async () => createAuthoredAdmittedPluginRuntimeFixture({
            plugins: [{ manifest: { ...manifest, contributes: { ...manifest.contributes, workflows: [] } },
                files: await designDaemonFiles(manifest),
                instantiateCommittedModule: () => ({ activate }) }],
            async resolveContributes(happyHomeDir) {
                return createResolvedContributionRegistry(projectLoadedPluginContributes({
                    loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external' }));
            },
            runtimeOptions: { localInference: inference.service,
                scopedActionRuntime: { credentials: artifacts.credentials, actionsSettingsProvider: asks ? requesterSettings : createActionSettingsProvider() },
                externalActionHomeBinding: { serverId: homeIdentity, serverIdentityId: homeIdentity,
                    externalActionMachineRequestPrivateKey: boundary.installationPrivateKey,
                    externalActionMachineInstallationId: boundary.machine.installationId! },
                resolveCurrentMachineId: () => selectedMachineId,
                resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeIdentity, machineId: selectedMachineId }) },
        }));
        onTestFinished(() => fixture.dispose());
        const occurrenceId = fixture.registry.readPluginOccurrenceId(manifest.id);
        const sourceCustody = fixture.registry.readPluginSourceCustody(manifest.id);
        const executionOrigin = await fixture.registry.resolveCurrentPluginExecutionOrigin?.(manifest.id);
        if (!occurrenceId || !sourceCustody || !executionOrigin) throw new Error('Expected admitted Design source');
        const projection = PluginProjectionV2Schema.parse(buildPluginMountedActionsProjectionV2({
            registry: fixture.registry.contributes, generation: fixture.registry.generation,
            actions: [identity], callerPluginIds: [manifest.id], pluginExecutionOriginsByPluginId: { [manifest.id]: executionOrigin },
            resolveActionPresentUserGatePolicy: fixture.registry.resolveActionPresentUserGatePolicy,
            pluginFinalPolicyCurrentRuntimesById: fixture.registry.pluginFinalPolicyCurrentRuntimesById,
        }));
        const normalized = ingestPluginManifestV2(manifest);
        if (!normalized.ok) throw new Error('Expected Design manifest');
        const declaration = normalized.manifest.contributes.actions.find(action => action.id === identity.localId)!;
        const invoke = createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease: async () => fixture.lease,
            observePluginExecution: operationHost.observePluginExecution });
        network.setHttpResponder(async (url, init) => {
            const route = new URL(String(url));
            let response: Response | null;
            try {
                response = await boundary.handle(route, init);
                if (response) {
                    const routeKind = route.pathname.endsWith('/verify') ? 'home_verify'
                        : route.pathname.includes('authorization') ? 'home_mint'
                        : route.pathname.startsWith('/v1/actions/') ? 'home_execute' : 'home_machine_read';
                    boundaryStages.push(routeKind + ':' + response.status);
                }
            } catch (error) {
                recordFixtureFailure(error, 'external_action_http');
                throw error;
            }
            if (response) return response;
            if (route.pathname === '/v1/artifacts/read') return Response.json(artifactReadResponse(
                JSON.parse(String(init?.body)), id => { const row = artifacts.rows.get(id); return row ? { ...row, id } : null; }).data);
            if (route.pathname.startsWith('/v1/artifacts/')) {
                const row = artifacts.rows.get(route.pathname.split('/')[3]!);
                return Response.json(route.pathname.includes('/blobs/') ? row?.blob : row, { status: row ? 200 : 404 });
            }
            if (route.pathname === '/v1/discussions') return Response.json(DiscussionListResponseV1Schema.parse({ discussions: [], nextCursor: null }));
            return createEmptyAccountBootstrapHttpResponse(route.pathname, init);
        });
        // No fabricated UI operation publication: the real machine observer
        // issues its scoped read to the receiving runtime's real handlers.
        daemonRpc.mockImplementation(async request => {
            if (request.machineId !== selectedMachineId) boundaryStages.push(request.machineId === mountedMachineId
                ? 'rpc_to_offline_mount' : 'rpc_to_unexpected_machine');
            expect(request.machineId).toBe(selectedMachineId);
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return { protocolVersion: 1, projection };
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) return { ok: true, inputSchema: declaration.inputSchema, outputSchema: declaration.resultSchema };
            if (request.method === ACTION_OPERATION_RPC_METHODS_V2.list) return operationHost.handlers.listV2(request.payload);
            if (request.method === ACTION_OPERATION_RPC_METHODS_V2.get) {
                reportStage('selected_b_get');
                return operationHost.handlers.getV2(request.payload);
            }
            if (request.method === ACTION_OPERATION_RPC_METHODS_V1.cancel) {
                reportStage('selected_b_stop');
                return operationHost.handlers.cancel(request.payload);
            }
            boundaryStages.push('unhandled_selected_machine_rpc');
            throw new Error('Unexpected selected-Machine RPC ' + request.method);
        });
        const offlineMountMachine = createHydratedPlainMachineFixture({
            id: mountedMachineId, accountId: lifetime.scope.accountId, machine: { active: false },
        });
        await publishManageMachine(lifetime.scope, selectedMachineId, { activeAt: Date.now(),
            ...(asks ? { access: boundary.machine.access } : {}) }, [offlineMountMachine]);
        expect(resolveCurrentUiActionMachineId(lifetime.scope, mountedMachineId)).toMatchObject({ errorCode: 'machine_unreachable' });
        expect(resolveCurrentUiActionMachineId(lifetime.scope, selectedMachineId)).toBe(selectedMachineId);
        // A retained mount and the newly selected receiver represent two
        // installations of the same source. Keep their Machine origins distinct.
        const mountedExecutionOrigin = resolvePluginMachineExecutionOrigin({ pluginId: manifest.id,
            context: { serverIdentityId: homeIdentity, machineId: mountedMachineId }, sourceCustody });
        if (!mountedExecutionOrigin) throw new Error('Expected the retained Design mount origin');
        const controller = createBoundPluginSurfaceController({ facts: {
            ...surfaceContext(manifest.id), platform: 'web', contributionId: DESIGN_STUDIO_ID, machineId: mountedMachineId,
            serverId: home.id, accountLifetime: lifetime, occurrenceId, executionOrigin: mountedExecutionOrigin,
            targetSourceCustody: sourceCustody, interactionEnabled: true, daemonInteractionEnabled: false, daemonReachable: false,
            resolveContributedAction: action => projection.actionsById[buildQualifiedPluginContributionKey(action)] ?? null,
        }, binding: { executeHostAction: createFrontDoorActionExecute(createDefaultActionExecutor({ presentUserActionConfirmation: async () => true })) } });
        onTestFinished(() => controller.dispose());
        const pluginSurface = createPluginSurfaceContextFixture({
            accountEncryptionMode: 'plain', accountScope: lifetime.scope, target: { kind: 'app' },
            mount: { kind: 'destination', destination: { pluginId: manifest.id, localId: DESIGN_STUDIO_ID }, container: 'appPage' },
        });
        const dom = new JSDOM('<main></main>', { url: home.serverUrl });
        Object.defineProperty(dom.window, 'innerWidth', { value: 1440 });
        for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Element', 'Node', 'ShadowRoot', 'MouseEvent', 'CustomEvent', 'DOMParser', 'XMLSerializer', 'HTMLImageElement', 'HTMLButtonElement', 'HTMLDivElement', 'SVGElement', 'MutationObserver', 'getComputedStyle'] as const) {
            vi.stubGlobal(key, key === 'getComputedStyle' ? dom.window.getComputedStyle.bind(dom.window) : dom.window[key]);
        }
        vi.stubGlobal('innerWidth', 1440); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const view = new AbortController();
        let detach: (() => void) | undefined;
        let disposeCarrier: (() => void | Promise<void>) | undefined;
        try {
            const carrier = await physicalHostApiCarrier('hosted-web', controller.hostApi, controller.isCurrent,
                'plain', controller.surfaceContext, true, pluginSurface);
            const unwatch = controller.subscribeResourceInvalidations(carrier.publishResourceSubscriptionEvent);
            disposeCarrier = async () => { unwatch(); await carrier.dispose(); };
            // Let the mounted editor use jsdom. The SDK captured its separate
            // hosted guest realm during bootstrap and owns that channel.
            Reflect.set(globalThis, 'window', dom.window);
            const { mountDesignEditor } = await import('../../../../../../packages/plugins/design/src/ui/mountDesignEditor');
            const { createDesignBackgroundRemovalWatcher } = await import('../../../../../../packages/plugins/design/src/ui/mountDesignPage');
            const element = document.querySelector<HTMLElement>('main')!;
            let issued: Promise<unknown> | undefined;
            let observerSignal: AbortSignal | undefined;
            const watchRemoval = createDesignBackgroundRemovalWatcher({
                ...carrier.api,
                async watchResource(...args) {
                    reportStage('hosted_watch_started');
                    try {
                        const watch = await carrier.api.watchResource(...args);
                        watchOutcome = 'admitted';
                        reportStage('hosted_watch_admitted');
                        return watch;
                    } catch (error) {
                        watchOutcome = safeOutcome(error);
                        reportStage('hosted_watch_' + watchOutcome);
                        throw error;
                    }
                },
                async readResource(...args) {
                    reportStage('hosted_read_started');
                    try {
                        const value = await carrier.api.readResource(...args);
                        readOutcome = 'settled';
                        reportStage('hosted_read_settled');
                        return value;
                    } catch (error) {
                        readOutcome = safeOutcome(error);
                        reportStage('hosted_read_' + readOutcome);
                        throw error;
                    }
                },
            }, lifetime.scope.serverId);
            const status: string[] = [];
            await domAct(async () => { detach = mountDesignEditor({ element, signal: view.signal,
                serverId: homeIdentity, chrome: 'studio', opened, reopen,
                // B is the explicit request input. Only the receiver produces its
                // operationId/scope/cancellation metadata consumed by the watcher.
                executeAction: (id, value, options) => {
                    const target = { kind: 'machine' as const, machineId: selectedMachineId };
                    const execute = () => carrier.api.executeAction(id, value, id === identity.localId
                        ? { ...options, externalActionTarget: target } : options);
                    const result = mode === 'reject' && id === identity.localId
                        ? (async () => {
                            const forged = executeActionRequest({ action: identity, input: PluginUiJsonValueV1Schema.parse(value),
                                externalActionTarget: target, presentUserIntent: 'confirmed' });
                            await expect(controller.hostApi.handleRequest({ ...forged, surface: controller.surfaceContext }))
                                .resolves.toMatchObject({ code: 'invalid_payload' });
                            expect(receivedContexts).toEqual([]);
                            expect(prompt).not.toHaveBeenCalled();
                            expect(inference.signal()).toBeUndefined();
                            return await execute();
                        })()
                        : execute();
                    if (id === identity.localId) {
                        reportStage('guest_action_issued');
                        issued = result;
                    }
                    return result;
                },
                watchBackgroundRemoval: (requestId, listener, options) => {
                    guestRequestId = requestId;
                    observerSignal = options.signal;
                    return watchRemoval(requestId, listener, options);
                },
                onStatus: message => { status.push(message); },
            }); });
            const image = element.querySelector(`[data-dce-placement="${frame.frameId}:mobile"]`)?.shadowRoot?.querySelector('img[data-sc-layer]');
            expect(image).toBeTruthy();
            await domAct(async () => image!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true, buttons: 1 })));
            const button = (label: string) => [...element.querySelectorAll<HTMLButtonElement>('button')]
                .find(item => (item.getAttribute('aria-label') ?? item.textContent?.trim())?.startsWith(label));
            const remove = button('Remove background');
            expect(remove, 'The owned image layer exposes Remove background in the Inspector').toBeDefined();
            await domAct(async () => remove!.click());
            await vi.waitFor(() => expect(issued).toBeDefined());
            const stoppedBeforeModel = (error?: unknown) => {
                const refusal = isPluginError(error) ? { code: error.code,
                    diagnostics: error.diagnostics?.map(({ code }) => code),
                    ...(error.data.failureCause ? { failureCause: readActionFailureCauseV1(error.data.failureCause) } : {}),
                } : null;
                throw new Error('Design settled before entering external model: ' + JSON.stringify({ refusal, receiverFailures, boundaryStages, fixtureFailures }));
            };
            if (asks) {
                const beforeDecision = await Promise.race([
                    shown.promise.then(decision => ({ kind: 'review' as const, decision })),
                    inference.entered.then(() => ({ kind: 'effect' as const })),
                    issued!.then(
                        result => ({ kind: 'success' as const, result }),
                        (error: unknown) => ({ kind: 'refusal' as const, code: safeOutcome(error) }),
                    ),
                ]);
                expect(beforeDecision, JSON.stringify({
                    receiverFailures, boundaryStages, fixtureFailures, artifactKinds: [...artifacts.rows.values()].map(row => row.kind),
                })).toMatchObject({ kind: 'review' });
                if (beforeDecision.kind !== 'review') throw new Error('Expected a person decision');
                expect(receivedContexts).toEqual([]);
                expect(inference.signal()).toBeUndefined();
                expect((await reopen()).revision).toEqual(opened.revision);
                await domAct(() => mode === 'approve' ? beforeDecision.decision.approve() : beforeDecision.decision.reject());
                if (mode === 'reject') {
                    await expect(issued).rejects.toMatchObject({
                        code: 'denied',
                        diagnostics: expect.arrayContaining([expect.objectContaining({ code: PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE })]),
                        data: expect.objectContaining({ effectAttempted: false }),
                    });
                    expect(prompt).toHaveBeenCalledTimes(1);
                    expect(receivedContexts).toEqual([]);
                    expect(inference.signal()).toBeUndefined();
                    expect((await reopen()).revision).toEqual(opened.revision);
                    return;
                }
                await Promise.race([inference.entered, issued!.then(() => stoppedBeforeModel(), stoppedBeforeModel)]);
                const operation = operationHost.store.list(operationScope).items.find(item => item.actionId === buildQualifiedPluginContributionKey(identity));
                await vi.waitFor(() => expect(guestRequestId).toBeDefined());
                expect(operation).toMatchObject({
                    requestId: expect.stringContaining(guestRequestId!),
                    scope: { accountId: lifetime.scope.accountId, machineId: selectedMachineId },
                });
                inference.release();
                await expect(issued).resolves.toBeDefined();
                expect(prompt).toHaveBeenCalledTimes(1);
                expect(receivedContexts.map(({ surface, authority, actionCaller, runtimeAccountId,
                    presentUserConfirmation, mountedHostedUiAction, externalActionExecutionAuthorization }) => ({
                    surface, authority, runtimeAccountId, presentUserConfirmation, mountedHostedUiAction,
                    callerKind: actionCaller?.kind,
                    callerPluginId: actionCaller?.kind === 'plugin' ? actionCaller.pluginId : undefined,
                    requesterAccountId: externalActionExecutionAuthorization?.binding.accountId,
                    custodianAccountId: externalActionExecutionAuthorization?.binding.custodianAccountId,
                }))).toEqual([{
                    surface: 'ui', authority: 'account_automation', mountedHostedUiAction: true,
                    callerKind: 'plugin', callerPluginId: identity.pluginId,
                    runtimeAccountId: lifetime.scope.accountId,
                    requesterAccountId: lifetime.scope.accountId, custodianAccountId: installedAccountId,
                    presentUserConfirmation: expect.objectContaining({
                        inputDigest: expect.any(String), requestId: operation?.requestId,
                        target: { kind: 'machine', machineId: selectedMachineId },
                    }),
                }]);
                expect(outsiderResponses).toEqual([expect.objectContaining({ kind: 'invalid_request', errorCode: 'invalid_envelope',
                    failureCause: expect.objectContaining({ nativeErrorReason: 'authorization_principal' }),
                })]);
                const reopened = await reopen();
                expect(reopened.revision).toEqual({
                    headerVersion: opened.revision.headerVersion + 1, bodyVersion: opened.revision.bodyVersion + 1,
                });
                const cutout = createDesignPackageAssetV1('image/png', BACKGROUND_REMOVAL_OUTPUT_PNG);
                expect(reopened.work.frames[frame.frameId]!.layerTree.nodes[nodeId]).toMatchObject({ assetId: cutout.assetId });
                return;
            }
            await Promise.race([inference.entered, issued!.then(() => stoppedBeforeModel(), stoppedBeforeModel)]);
            reportStage('engine_entered');
            const admitted = operationHost.store.list(operationScope).items.find(item => item.actionId === buildQualifiedPluginContributionKey(identity));
            expect(admitted).toBeDefined();
            if (!admitted) throw new Error('Expected actual admitted Design operation');
            expect(admitted.scope.machineId).toBe(selectedMachineId);
            const waitForMountedStop = () => vi.waitFor(() => {
                if (!admitted.requestId) throw new Error('Expected the receiving Action request identity');
                const snapshot = actionOperationSelectors.selectSnapshotByRequestId(actionOperationStore.getSnapshot(),
                    admitted.requestId, lifetime.scope.serverId, lifetime.scope.accountId);
                const stages = JSON.stringify({ watchOutcome, readOutcome, retained: snapshot?.state, cancellation: snapshot?.cancellation });
                expect(guestRequestId, stages).toBeDefined();
                expect(admitted.requestId, stages).toEqual(expect.stringContaining(guestRequestId!));
                expect(snapshot, stages).toMatchObject({ actionId: admitted.actionId, operationId: admitted.operationId });
                expect(button('Cancel background removal')?.disabled, stages).toBe(false);
            });
            try {
                if (mode === 'cancel') {
                    // Real producer behavior must fail RED as an assertion before waiting for a button.
                    expect(admitted.cancellation).toBe('supported');
                    // First acknowledged snapshot must enable Stop: no second artificial progress push.
                    await waitForMountedStop();
                    reportStage('stop_enabled');
                    await domAct(async () => button('Cancel background removal')!.click());
                    await vi.waitFor(() => expect(inference.signal()?.aborted).toBe(true));
                    reportStage('engine_aborted');
                } else {
                    await waitForMountedStop();
                    reportStage('stop_enabled');
                    expect(observerSignal?.aborted).toBe(false);
                    await domAct(async () => { detach?.(); detach = undefined; });
                    expect(view.signal.aborted).toBe(false);
                    expect(observerSignal?.aborted).toBe(true);
                    await expect(issued).rejects.toMatchObject({ code: 'aborted' });
                    expect(inference.signal()?.aborted).toBe(false);
                    reportStage('guest_detached');
                }
                // Let the external engine finish if Stop failed; an unchanged revision
                // must never be explained by a model still held by the test.
                inference.release();
                await inference.exited;
                const terminal = await operationHost.runner.waitForTerminal(operationScope, admitted.operationId);
                expect(terminal?.state, JSON.stringify({
                    terminalCode: terminal?.error?.errorCode, receiverFailures, fixtureFailures, boundaryStages,
                })).toBe(mode === 'cancel' ? 'cancelled' : 'succeeded');
                reportStage('receiver_terminal');
                if (mode === 'cancel') {
                    await expect(issued).rejects.toMatchObject({ code: 'cancelled' });
                }
                await Promise.all([...pendingPushes]);
                expect(pushErrors).toEqual([]);
                const reopened = await reopen();
                const expectedCutout = createDesignPackageAssetV1('image/png', BACKGROUND_REMOVAL_OUTPUT_PNG);
                const reopenedNode = reopened.work.frames[frame.frameId]!.layerTree.nodes[nodeId]!;
                expect(reopenedNode.kind === 'element' && reopenedNode.assetId).toBe(mode === 'cancel' ? original.assetId : expectedCutout.assetId);
                expect(reopened.revision).toEqual(mode === 'cancel' ? opened.revision : {
                    headerVersion: opened.revision.headerVersion + 1, bodyVersion: opened.revision.bodyVersion + 1,
                });
                expect(reopened.media.assets.has(expectedCutout.assetId)).toBe(mode === 'detach');
            } catch (error) {
                reportStage('mounted_assertion_failed');
                console.error(error instanceof Error ? error.message : safeOutcome(error));
                throw error;
            }
        } finally {
            // Release the engine and retire the actual view before dismantling
            // the hosted realm. A failed assertion must not await its own live
            // hosted Action before giving that Action a retirement signal.
            tracking = false;
            inference.release();
            try {
                await domAct(() => { detach?.(); view.abort(); });
            } finally {
                try { await disposeCarrier?.(); }
                finally {
                    dom.window.close();
                    vi.unstubAllGlobals();
                }
            }
        }
    });

    it('reaches the real Design daemon on an explicitly selected Machine for ordinary same-Account retargeting while the mounted Machine is offline', async () => {
        const { activate, manifest } = await import('../../../../../../packages/plugins/design/src/manifest');
        const { DESIGN_ACTION_IDS } = await import('../../../../../../packages/plugins/design/src/actions/designActionIds');
        const { createAuthoredAdmittedPluginRuntimeFixture } = await import('../../../../../cli/src/plugins/testkit/admittedRuntime');
        const { createActionSettingsProvider } = await import('../../../../../cli/src/settings/actionsSettingsProvider');
        const { loadInstalledPlugins } = await import('../../../../../cli/src/plugins/discovery/load/installed');
        const { projectLoadedPluginContributes } = await import('../../../../../cli/src/plugins/projection/registry/fullProjection');
        const { createResolvedContributionRegistry } = await import('../../../../../cli/src/plugins/projection/registry/createResolvedContributionRegistry');
        const { createDaemonExternalActionContributedInvoker } = await import('../../../../../cli/src/daemon/externalActions/createDaemonExternalActionContributedInvoker');
        const { decodeStoredCredentials } = await import('../../../../../cli/src/persistence');
        const { readActionFailureCauseV1 } = await import('@happier-dev/protocol/actions/actionExecutionResult');
        const { buildPluginMountedActionsProjectionV2 } = await import('../../../../../cli/src/plugins/projection/registry/projection/v2');
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const home = rpcHomes.get('server-client-action')!;
        const lifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier(home.id));
        const mountedMachineId = 'offline-design-mount';
        const selectedMachineId = 'selected-design-runner';
        const identity = { pluginId: manifest.id, localId: DESIGN_ACTION_IDS.assetsRemoveBackground };
        const normalized = ingestPluginManifestV2(manifest);
        if (!normalized.ok) throw new Error('Expected the authored Design manifest to ingest');
        const declaration = normalized.manifest.contributes.actions.find(action => action.id === identity.localId);
        if (!declaration || declaration.execution.target !== 'daemon') throw new Error('Expected the real Design daemon Action');
        // The committed-source and activation owners produce the receiving
        // runtime. No Action response, inference service or domain service is mocked.
        const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
            plugins: [{ manifest: { ...manifest, contributes: { ...manifest.contributes, workflows: [] } },
                files: await designDaemonFiles(manifest),
                instantiateCommittedModule: () => ({ activate }) }],
            async resolveContributes(happyHomeDir) {
                return createResolvedContributionRegistry(projectLoadedPluginContributes({
                    loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external' }));
            },
            runtimeOptions: { scopedActionRuntime: { credentials: null, actionsSettingsProvider: createActionSettingsProvider() }, resolveCurrentMachineId: () => selectedMachineId,
                resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_client_action', machineId: selectedMachineId }) },
        });
        onTestFinished(async () => { await fixture.dispose(); lifetime.retire(); });
        const occurrenceId = fixture.registry.readPluginOccurrenceId(manifest.id);
        const sourceCustody = fixture.registry.readPluginSourceCustody(manifest.id);
        if (!occurrenceId || !sourceCustody) throw new Error('Expected admitted Design caller custody');
        // The real daemon projection owner separates discovery metadata from
        // on-demand schemas; spreading the full manifest declaration is invalid.
        const executionOrigin = await fixture.registry.resolveCurrentPluginExecutionOrigin?.(manifest.id);
        if (!executionOrigin) throw new Error('Expected the admitted Design execution origin');
        const projection = PluginProjectionV2Schema.parse(buildPluginMountedActionsProjectionV2({
            registry: fixture.registry.contributes, generation: fixture.registry.generation,
            actions: [identity], callerPluginIds: [manifest.id],
            pluginExecutionOriginsByPluginId: { [manifest.id]: executionOrigin },
            resolveActionPresentUserGatePolicy: fixture.registry.resolveActionPresentUserGatePolicy,
            pluginFinalPolicyCurrentRuntimesById: fixture.registry.pluginFinalPolicyCurrentRuntimesById,
        }));
        const projectedDeclaration = projection.actionsById[buildQualifiedPluginContributionKey(identity)];
        if (!projectedDeclaration) throw new Error('Expected the real Design Action projection');
        const invoke = createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease: async () => fixture.lease });
        const received: string[] = [];
        const receiverFailures: unknown[] = [];
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: home.serverUrl,
            serverIdentityId: 'srv_client_action', accountId: lifetime.scope.accountId, machineId: selectedMachineId,
            custodian: { accountId: lifetime.scope.accountId, displayName: 'Test Account' },
            actionId: 'action.invoke', tokenEpoch: 0,
            failure: value => { const result = ActionExecuteFailureSchema.safeParse(value); return result.success ? result.data : null; },
            execute: async (value, context) => {
                expect(context.authorization.binding.accountId).toBe(lifetime.scope.accountId);
                expect(context.authorization.binding.custodianAccountId).toBe(lifetime.scope.accountId);
                expect(context.target).toEqual({ kind: 'machine', machineId: selectedMachineId });
                expect(context.invocation.caller).toMatchObject({ kind: 'plugin', pluginId: manifest.id });
                received.push(context.target.machineId);
                // The real receiver decodes the opened requester's credentials
                // and binds its current-intent producer to that Account.
                const credentials = decodeStoredCredentials(context.requesterAccountContext);
                if (!credentials) throw new Error('Expected the opened Design requester credentials');
                const receiver = createActionExecutor(createActionExecutorBoundaryFixture({
                    invokeContributedAction: request => invoke(request, credentials),
                }));
                // Home's actual opened requester box and signed target enter
                // the real receiving executor and contributed Action invoker.
                const result = await receiver.execute('action.invoke', value, {
                    surface: 'ui', actionCaller: context.invocation.caller, authority: context.invocation.authority,
                    actionRequestId: context.authorization.binding.requestId, runtimeAccountId: lifetime.scope.accountId,
                    serverId: home.id, serverIdentityId: 'srv_client_action', externalActionTarget: context.target,
                    externalActionExecutionAuthorization: context.authorization,
                    presentUserConfirmation: context.invocation.presentUserConfirmation,
                    mountedHostedUiAction: context.invocation.mountedHostedUiAction,
                    // The receiving Machine owns this process-local signer; use
                    // the HTTP boundary's real installation key, as production does.
                    signExternalActionApprovalInput: ({ authorization, ...approval }) => boundary.signApprovalInput({
                        ...approval, authorizationToken: authorization.token,
                    }),
                });
                if (!result.ok) receiverFailures.push({
                    errorCode: result.errorCode,
                    failureCause: readActionFailureCauseV1(result.failureCause),
                    callerKind: context.invocation.caller.kind,
                    authority: context.invocation.authority,
                    hasMountedHostedUiAction: context.invocation.mountedHostedUiAction !== undefined,
                    hasPresentUserConfirmation: context.invocation.presentUserConfirmation !== undefined,
                });
                return result.ok ? result.result : result;
            } });
        network.setHttpResponder(async (url, init) => await boundary.handle(new URL(String(url)), init)
            ?? createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init));
        daemonRpc.mockImplementation(async request => {
            expect(request.machineId).toBe(selectedMachineId);
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                return { protocolVersion: 1, projection };
            }
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
                return { ok: true, inputSchema: declaration.inputSchema, outputSchema: declaration.resultSchema };
            }
            throw new Error('Unexpected selected-Machine RPC ' + request.method);
        });
        const { DESIGN_STUDIO_ID } = await import('../../../../../../packages/plugins/design/src/ui/designPage');
        const requestSurface = { ...surfaceContext(manifest.id), contributionId: DESIGN_STUDIO_ID };
        const host = createPluginSurfaceActionHostApi({ surfaceContext: requestSurface,
            callerBinding: { pluginId: manifest.id, contributionLocalId: requestSurface.contributionId,
                occurrenceId, pluginVersion: manifest.version, sourceCustody }, callerSourceCustody: sourceCustody,
            callerPageOrigin: { kind: 'account' },
            actionAccountLifetime: lifetime, resolveContributedAction: action => action.pluginId === manifest.id
                && action.localId === identity.localId ? projectedDeclaration : null,
            contributedAction: { machineId: mountedMachineId, serverId: home.id, accountLifetime: lifetime },
            isMachineAvailable: () => false, isContributedActionAvailable: () => false,
            hostAction: { execute: createFrontDoorActionExecute(createDefaultActionExecutor({ presentUserActionConfirmation: async () => true })),
                context: { serverId: home.id, runtimeAccountId: lifetime.scope.accountId, defaultSessionMachineId: mountedMachineId } },
        });
        onTestFinished(() => host.dispose?.());
        const carrier = await physicalHostApiCarrier('react-native', host, () => true, 'plain', requestSurface, true);
        onTestFinished(() => carrier.dispose());
        const result = await carrier.api.executeAction(identity,
            { ref: { serverId: 'srv_client_action', artifactId: 'cutout-work' },
                expectedRevision: { headerVersion: 1, bodyVersion: 1 }, frameId: 'frame', nodeId: 'image' },
            { externalActionTarget: { kind: 'machine', machineId: selectedMachineId } })
            .then(() => null, (error: unknown) => error);
        // The actual Design handler owns this refusal on a runtime with no ML
        // service. This proves target ingress, not successful background removal.
        expect(result).toSatisfy(isPluginError);
        if (!isPluginError(result)) throw result;
        expect(result.data, JSON.stringify({ receiverFailures })).toMatchObject({ code: 'local_inference_unavailable' });
        // An interactive review may re-press the same target; every receiving
        // invocation must still use the explicitly selected Machine.
        expect([...new Set(received)]).toEqual([selectedMachineId]);
    });

    it('keeps an explicit Project target and requester when a database page has a different Environment controller', async () => {
        const { DATABASE_DESCRIBE_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIdsDatabaseV1');
        const { DatabaseDescribeInputV1Schema } = await import('@happier-dev/plugin-sdk/database');
        const { resolveEnvironmentDatabaseSurfaceActionTarget } = await import('./environmentDatabaseSurfaceCarrier');
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { ActionInvokeInputSchema } = await import('@happier-dev/protocol/actions/actionInvokeInput');
        const accountLifetime = clientAccountLifetime();
        const action = { pluginId: DATABASE_PLUGIN_ID_V1, localId: databaseActionLocalIdV1(DATABASE_DESCRIBE_ACTION_ID_V1) };
        const pickerMachine = 'explicit-project-runner';
        const externalActionTarget = { kind: 'machine' as const, machineId: pickerMachine,
            project: { machineId: pickerMachine, directory: '/work/selected', workspaceRefId: 'selected-project' } };
        const environment = { serverId: accountLifetime.scope.serverId, projectSourceId: 'harbor', environmentId: 'review' };
        const environmentDatabaseTarget = { kind: 'deploymentEnvironment' as const, ...environment, controllerMachineId: 'environment-controller' };
        const input = DatabaseDescribeInputV1Schema.parse({ operation: 'describe', target: {
            kind: 'deployment_service', environment, deploymentId: 'release', targetLinkId: 'link', serviceId: 'database', database: 'app',
        } });
        // The real classifier must match: without !addressed, the Environment branch replaces the explicit target.
        expect(resolveEnvironmentDatabaseSurfaceActionTarget(environmentDatabaseTarget, action, input, 'pageRead'))
            .toEqual({ kind: 'machine', machineId: environmentDatabaseTarget.controllerMachineId });
        const activation = createClientActionActivation({ pluginId: action.pluginId, localId: action.localId,
            accountPlacement: true, accountLifetime, readOnly: true, accountHandler: async () => ({ received: true }) });
        const received: unknown[] = [];
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://server-client-action',
            serverIdentityId: 'srv_client_action', accountId: accountLifetime.scope.accountId, machineId: pickerMachine,
            custodian: { accountId: 'installed-custodian', displayName: 'Machine owner' }, sharedMachineRole: 'manage',
            actionId: 'action.invoke', tokenEpoch: 0, execute: (value, context) => {
                expect(context.authorization.binding.target).toEqual(externalActionTarget);
                expect(context.authorization.binding.accountId).toBe(accountLifetime.scope.accountId);
                expect(context.authorization.binding.accountId).not.toBe('installed-custodian');
                const invocation = ActionInvokeInputSchema.parse(value);
                expect(invocation).toMatchObject({ action, input });
                received.push(invocation);
                return { received: true };
            } });
        network.setHttpResponder(async (url, init) => await boundary.handle(new URL(String(url)), init)
            ?? createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init));
        const execute = createActionExecutor(createActionExecutorBoundaryFixture({})).execute;
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const api = createPluginSurfaceActionHostApi({ surfaceContext: surfaceContext(action.pluginId),
                callerBinding: mountedCallerBinding({ pluginId: action.pluginId, machineId: environmentDatabaseTarget.controllerMachineId }),
                callerSourceCustody: TARGET_SOURCE_CUSTODY, actionAccountLifetime: accountLifetime,
                environmentDatabaseTarget, clientAction: {}, pluginUiProjection: activation.projection,
                resolveContributedAction: resolveExactClientAction(activation.action),
                hostAction: { execute, context: { serverId: accountLifetime.scope.serverId,
                    runtimeAccountId: accountLifetime.scope.accountId, defaultSessionMachineId: environmentDatabaseTarget.controllerMachineId } },
            });
            try {
                await expect(api.handleRequest({ ...executeActionRequest({ action, input, externalActionTarget }), surface: surfaceContext(action.pluginId) }))
                    .resolves.toEqual({ received: true });
                expect(received).toHaveLength(1);
            } finally { api.dispose?.(); }
        } finally { await activation.composition.unload(); accountLifetime.retire(); }
    });

    it('acquires a mounted daemon Action from its readiness-bound Machine when the cold mount projection settles without it', async () => {
        // F5d cold editor Console: the mount resolver held the Action at dispatch; once the host settled during readiness
        // the editor's mount projection no longer named it. The bound Machine's projection still does (occurrence :29).
        const machineId = 'controller-machine';
        const sourceId = 'acme.cold-source';
        const provider = PluginProjectedActionV2Schema.parse({ ...resolveDaemonTargetAction({ pluginId: sourceId, localId: 'list' }),
            surfaces: ['plugin'] });
        const origin = clientActionExecutionOrigin(sourceId);
        const executionOrigin = { ...origin, materializationRef: { ...origin.materializationRef, machineId } };
        const published = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            installedPackagesById: { [sourceId]: { id: sourceId, displayName: 'Source', version: '1.2.3', enabled: true,
                source: { kind: 'local', locator: '/plugins/source' }, occurrenceId: provider.occurrenceId,
                executionOrigin, declaresContributionPoints: false } },
            actionsById: { [`${sourceId}/list`]: { ...provider, executionOrigin } }, familiesById: {},
        });
        const requests: string[] = [];
        const machine: PluginSurfaceContributedActionTransport = async (target, request) => {
            requests.push(`${target}:${request.qualifiedActionId}:${request.expectedContributorOccurrenceId}`);
            return { supported: true, result: { ok: true, result: { rows: ['cold'] } } };
        };
        daemonRpc.mockImplementation(async request => {
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return { protocolVersion: 1, projection: published };
            if (request.method !== RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) return answerActionSchemasRead(request);
            const reply = await machine(request.machineId, request.payload);
            return reply.supported ? reply.result : null;
        });
        let settled = false;
        const binding = { machineId, serverId: 'server-client-action', execute: machine };
        const outcome = await dispatchPluginSurfaceAction({
            action: { pluginId: sourceId, localId: 'list' }, input: {}, invocationSurface: 'ui',
            contributedAction: binding,
            resolveContributedAction: identity => !settled && identity.pluginId === sourceId ? provider : null,
            settleContributedAction: async () => { settled = true; return { ok: true, binding }; },
        });
        expect(outcome).toEqual({ ok: true, result: { rows: ['cold'] } });
        expect(requests).toEqual([`${machineId}:${sourceId}/list:${provider.occurrenceId}`]);
    });

    it.each(['link', 'unlink', 'attach', 'remove'] as const)(
        'dispatches the declared Session PR %s through a mounted Account caller with zero confirmation dialogs', async operation => {
        const { PLUGIN_MANIFEST: github, GITHUB_TRIAGE_ACTION_IDS_V1 } = await import('../../../../../../packages/plugins/scm-github/src/manifest');
        const { PLUGIN_MANIFEST: channels } = await import('../../../../../../packages/plugins/channels/src/manifest');
        const manifest = operation === 'link' || operation === 'unlink' ? github : channels;
        const id = manifest === github ? GITHUB_TRIAGE_ACTION_IDS_V1.linkSession : 'session-pull-request-binding-v1';
        const declaration = manifest.contributes.actions?.find(action => action.id === id);
        if (!declaration) throw new Error('Expected the Session PR relationship declaration');
        // Exercise the declaration's approval facts through production dispatch;
        // exact Session operand admission has its separate composed coverage below.
        const provider = PluginProjectedActionV2Schema.parse({
            ...resolveDaemonTargetAction({ pluginId: manifest.id, localId: id }),
            surfaces: declaration.surfaces, dangerLevel: declaration.dangerLevel,
            confirmation: declaration.confirmation, confirmationWhen: declaration.confirmationWhen,
        });
        const value = manifest === github ? { sessionId: 'session-a', linked: operation === 'link' }
            : { sessionId: 'session-a', kind: operation === 'attach' ? 'attach' : 'unlink' };
        // This boundary fixture carries only approval-relevant operands; the
        // owning plugin suites exercise the complete relationship input schema.
        clientActionSchemasByQualifiedId.set(buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId: id }), {
            inputSchema: { type: 'object' },
        });
        const result = { status: operation === 'link' || operation === 'attach' ? 'linked' : 'unlinked' };
        const accountLifetime = clientAccountLifetime();
        const machineId = 'provider-machine';
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const previous = getStorage().getState();
        onTestFinished(() => getStorage().setState({ machineListByServerId: previous.machineListByServerId, machineListStatusByServerId: previous.machineListStatusByServerId }));
        getStorage().setState({ machineListByServerId: { [accountLifetime.scope.serverId]: [createMachineFixture({ id: machineId, access: { role: 'manage',
            accessState: 'ready', resourceMode: 'plain', custodian: { accountId: 'otto', displayName: 'Otto' } } })] },
            machineListStatusByServerId: { [accountLifetime.scope.serverId]: 'idle' } });
        let confirmations = 0;
        let writes = 0;
        nestedActionConfirmation.onShow = (_approve, reject) => { confirmations += 1; reject(); };
        // Machine transport is the system boundary. Keep the daemon's shared
        // physical-origin policy real; no fabricated confirmed intent is accepted.
        const machine: PluginSurfaceContributedActionTransport = async (_machineId, request) => {
            if (pluginActionRequiresPresentUserIntent(provider, request.executionSurface, request.input, 'account_automation')
                && request.presentUserIntent !== 'confirmed') {
                return { supported: true, result: { ok: false, code: 'plugin_action_current_intent_unavailable' } };
            }
            expect(request.executionSurface).toBe('ui');
            expect(request.presentUserIntent).toBeUndefined();
            writes += 1;
            return { supported: true, result: { ok: true, result } };
        };
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime,
            accountHandler: async (_value, context) => context.services.actions.execute({ pluginId: manifest.id, localId: id }, value) });
        const action = { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id };
        const resolveContributedAction = (identity: PluginContributionIdentityV1) =>
            identity.pluginId === manifest.id ? provider : resolveExactClientAction(activation.action)(identity);
        const relayedTargets = await installDispatcherAccountActionRelay(machineId, (request, receiverMachineId) => {
            expect(request.action).toEqual(action);
            expect(writes).toBe(0);
            return dispatchPluginSurfaceAction({
                action: request.action, input: request.input, invocationSurface: 'ui',
                clientAction: {}, pluginUiProjection: activation.projection, resolveContributedAction,
                contributedAction: { machineId: receiverMachineId, serverId: accountLifetime.scope.serverId, execute: machine },
            });
        });
        await activation.composition.unload();
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        let outcome: unknown;
        try {
            await activation.composition.reconcile([activation.activation]);
            const api = createPluginSurfaceActionHostApi({ surfaceContext: surfaceContext(),
                callerBinding: mountedCallerBinding({ machineId }), callerSourceCustody: TARGET_SOURCE_CUSTODY,
                clientAction: {}, contributedAction: { machineId, serverId: accountLifetime.scope.serverId, execute: machine },
                pluginUiProjection: activation.projection,
                resolveContributedAction,
            });
            screen = await renderScreen(React.createElement('button', { testID: 'link-direct', onPress: async () => {
                outcome = await api.handleRequest(executeActionRequest({ action, input: {} }));
            } }));
            await screen.pressByTestIdAsync('link-direct');
            expect(confirmations).toBe(0);
            expect(outcome).toEqual(result);
            expect(relayedTargets).toEqual([machineId]);
            expect(writes).toBe(1);
        } finally {
            screen?.unmount();
            nestedActionConfirmation.onShow = null;
            await activation.composition.unload(); accountLifetime.retire();
        }
    });

    it.each(['executed', 'presenterUnavailable'] as const)('carries a bound inline gesture through the registered Account Action entry (%s)', async settlement => {
        const { createPluginSurfaceActionControls } = await import('./pluginSurfaceActionControls');
        const { Modal } = await import('@/modal');
        const accountLifetime = clientAccountLifetime();
        const publicationPlan = {
            target: { providerId: 'github', configuredAccountId: 'account-1', subtarget: null,
                entryRef: { sourceId: 'happier.scm.github/github-forge', kindId: 'pull-request', collisionScope: 'github:4210', entryId: '1284' } },
            baseRevision: 'b'.repeat(40), headRevision: 'a'.repeat(40), verdict: null,
            entries: [{ happierCommentId: 'one', expectedServerRevision: 1,
                anchor: { kind: 'line', filePath: 'src/a.ts', line: 3, side: 'after' },
                snapshot: { kind: 'text', selectedLines: ['a'], beforeContext: [], afterContext: [], selectedLinesHash: 'selected',
                    contextWindowHash: 'context', capturedAt: 1, fileLength: 20, source: 'committed', isUncommitted: false, isUntracked: false,
                    truncated: false, hasBidiControls: false, likelyMinified: false,
                    diffContext: { side: 'after', baseSha: 'b'.repeat(40), headSha: 'a'.repeat(40) } },
                body: '**Blocker · The total is wrong**' }],
        };
        let writes = 0;
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime,
            dangerLevel: 'writesLocal', confirmationWhen: { presentUserUi: settlement === 'presenterUnavailable' },
            confirmation: { title: 'Submit this review?', inputFields: [{ path: 'publicationPlan.entries.[].body', title: 'Comments' }] },
            accountHandler: async (_input, context) => { writes++; return { status: 'updated', requestId: context.requestId ?? null }; } });
        await activation.composition.unload();
        const createPort = (invocationSurface: Parameters<typeof createCurrentUiContextVoiceToolPort>[0]['invocationSurface'],
            hostAction?: Parameters<typeof createCurrentUiContextVoiceToolPort>[0]['hostAction']) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction, readProjection: () => activation.projection, readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
        });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            listContributedActionDefinitions: () => createPort('ui').listCurrentContributedActionDefinitions?.('allSurfaces') ?? [],
            invokeContributedAction: request => executeCurrentUiContextContributedAction(request, {
                execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: request.context,
            }),
        }));
        const unregister = registerCurrentUiContextActionPort(createPort);
        const bound = createPluginSurfaceActionControls({ pluginId: CALLER_PLUGIN_ID, surfaceId: 'surfacePlacement:test',
            hostAction: { execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: {
                serverId: accountLifetime.scope.serverId, runtimeAccountId: accountLifetime.scope.accountId,
            } }, signal: new AbortController().signal,
            isPageFromOwnComputer: () => true, isCurrent: () => true, captureCurrentBinding: () => () => true });
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        let outcome: unknown;
        const asked: unknown[] = [];
        const show = settlement === 'presenterUnavailable' ? vi.spyOn(Modal, 'show').mockImplementation(config => {
            asked.push(config.props);
            queueMicrotask(() => config.onHostUnmount?.());
            return 'unmounted-inline-confirmation';
        }) : undefined;
        try {
            await activation.composition.reconcile([activation.activation]);
            screen = await renderScreen(React.createElement('button', { testID: 'inline-write', onPress: async () => {
                outcome = await bound.commit({ action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id },
                    prepare: () => ({ input: { publicationPlan } }), onSettled: value => value }, undefined);
            } }));
            await screen.pressByTestIdAsync('inline-write');
            const uuid = expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
            if (settlement === 'executed') expect(outcome).toMatchObject({ ok: true, result: { status: 'updated', requestId: uuid } });
            else expect(outcome).toMatchObject({ ok: false, errorCode: 'plugin_action_current_intent_unavailable', requestId: uuid,
                details: { details: { currentIntentPresentation: { status: 'unavailable', requestId: uuid } } } });
            expect(writes).toBe(settlement === 'executed' ? 1 : 0);
            // The person wrote this review in the form whose button they pressed: the question counts its comments.
            if (settlement === 'presenterUnavailable') expect(asked).toEqual([expect.objectContaining({ description: 'Comments: 1' })]);
        } finally { show?.mockRestore(); screen?.unmount(); bound.dispose(); unregister(); await activation.composition.unload(); accountLifetime.retire(); }
    });

    it('sends a native GitHub review from an Account-rendered PR to its mounted source Machine', async () => {
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/scm-github/src/manifest');
        const { GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1 } = await import('../../../../../../packages/plugins/scm-github/src/triage/contribution');
        const { GITHUB_CONNECTED_ACCOUNT_PURPOSE, GITHUB_CONNECTED_ACCOUNT_SERVICE } =
            await import('../../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts');
        const { buildTriageDetailSurfaceInputV1 } = await import('../../../../../../packages/plugins/triage/src/ui/detail/input');
        const { buildGithubPullRequestReviewPublicationInputV1 } =
            await import('../../../../../../packages/plugins/scm-github/src/ui/detail/mutations');
        const home = await network.addHome('https://mounted-github-review.test', 'github-reviewer');
        const machineId = 'repository-source-machine';
        await setActiveServer({ serverId: home.id });
        const lifetime = clientAccountLifetime(home.id, home.accountId);
        await publishManageMachine(lifetime.scope, machineId);
        const parsed = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
        publishClientActionAvailabilityFixture(lifetime.scope, parsed.manifest);
        const availability = readPluginAccountAvailability(lifetime.scope);
        const selected = availability.readCurrentAccountExecution(parsed.manifest.id);
        if (selected.kind !== 'available') throw new Error('Expected the Account renderer to be admitted');

        const localId = GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestSubmitReview;
        const action = { pluginId: parsed.manifest.id, localId };
        const projection = availability.readAccountUiProjection();
        const declaration = projection?.actionsById[buildQualifiedPluginContributionKey(action)];
        if (declaration?.execution.target !== 'account') throw new Error('Expected the Account publication Action');
        const { GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 } =
            await import('../../../../../../packages/plugins/scm-github/src/triage/contribution');
        const source = { pluginId: action.pluginId, localId: GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 };
        const entryRef = { source, kindId: 'pull-request', collisionScope: 'github:1296269', entryId: '1284' };
        const sourceInstanceId = '9d2a6b1e-6c1a-4b7d-9f31-1d4a6c8b2e70';
        const baseRevision = 'b'.repeat(40);
        const headRevision = 'a'.repeat(40);
        const detail = buildTriageDetailSurfaceInputV1({
            selection: { entryRef, sourceInstanceId },
            instance: { v: 1, instance: { source, sourceInstanceId }, localInstanceKey: 'github.com',
                binding: { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, source: 'native', service: GITHUB_CONNECTED_ACCOUNT_SERVICE },
                configuration: { v: 1, token: 'github-configuration-token-v1' } },
            observation: { entryRef, observedAtMs: 1,
                locator: { v: 1, webUrl: 'https://github.com/acme/repo/pull/1284', displayPath: 'acme/repo#1284', routingToken: 'acme/repo' },
                snapshot: { v: 1, title: 'Review under test', scopeLabel: 'acme/repo',
                    state: { presentation: 'active', nativeLabel: 'Open' }, facts: [],
                    reviewRevision: { baseSha: baseRevision, headSha: headRevision, nativeRevision: headRevision } },
                viewer: { involvement: ['reviewRequested'] } },
            linkedSessions: [],
        });
        if (detail.kind !== 'admitted') throw new Error('Expected the opened PR input');
        const { githubReviewPublicationCredential } = await import('../../../../../../packages/plugins/scm-github/src/triage/mutations/contracts');
        const binding = detail.input.instance.binding;
        if (!('service' in binding)) throw new Error('Expected the opened PR to use native sign-in');
        const input = buildGithubPullRequestReviewPublicationInputV1(detail.input, {
            target: { providerId: 'github', ...githubReviewPublicationCredential(binding), subtarget: null,
                entryRef: { sourceId: buildQualifiedPluginContributionKey(source), kindId: entryRef.kindId,
                    collisionScope: entryRef.collisionScope, entryId: entryRef.entryId } },
            baseRevision, headRevision, verdict: { kind: 'requestChanges', body: 'Please fix the finding.' },
            entries: [{ happierCommentId: 'finding-1', expectedServerRevision: 1, anchor: { kind: 'file', filePath: 'src/a.ts' },
                snapshot: { kind: 'none', capturedAt: 1 }, body: 'Compute the total before rendering.' }],
        });
        if (!input) throw new Error('Expected a valid GitHub publication input');

        const execute = vi.fn<PluginSurfaceHostActionExecute>().mockResolvedValue({ ok: true, result: null });
        const controller = createBoundPluginSurfaceController({ facts: {
            ...surfaceContext(action.pluginId), contributionId: 'entry-detail', machineId, serverId: home.id,
            occurrenceId: selected.custodyId,
            accountExecutionOrigin: { ...lifetime.scope, custodyId: selected.custodyId, sourceCustody: selected.sourceCustody },
            accountLifetime: lifetime, interactionEnabled: true, daemonInteractionEnabled: true, daemonReachable: true,
            pluginUiProjection: projection,
            resolveContributedAction: createPluginUiProjectedActionResolver(projection?.actionsById),
        }, binding: { executeHostAction: execute } });
        onTestFinished(() => {
            controller.dispose();
            lifetime.retire();
            clearPluginAccountAvailabilityProjection(lifetime.scope);
        });
        const controls = controller.actionControls;
        if (!controls) throw new Error('Expected mounted source Action controls');
        const request = (payload: PluginUiJsonValueV1) => ({
            ...executeActionRequest(payload), surface: controller.surfaceContext, method: 'actionControl' as const,
        });
        await controls.handleRequest(request({
            kind: 'bind', subscriptionId: 'publication', action, presentation: { title: 'Send review' },
        }), { actionControlSubscription: { retain: () => {}, publish: event => {
            if (event.kind === 'prepare') void controls.handleRequest(request({
                kind: 'prepared', subscriptionId: 'publication', requestId: event.requestId, preparation: { input },
            }));
        } } });

        await controls.press('publication');

        expect(execute).toHaveBeenCalledOnce();
        expect(execute.mock.calls[0]?.[1]).toEqual({ action, input });
        expect(execute.mock.calls[0]?.[2]?.executionRunTargetMachineId).toBe(machineId);
    });

    it.each(['approved', 'rejected'] as const)('settles UI current intent before an Account Action invokes a nested Machine mutation (%s)', async decision => {
        const accountLifetime = clientAccountLifetime();
        const sourceId = 'acme.provider-source';
        const provider = PluginProjectedActionV2Schema.parse({
            ...resolveDaemonTargetAction({ pluginId: sourceId, localId: 'link-session' }),
            surfaces: ['plugin'], dangerLevel: 'writesLocal', confirmation: { title: 'Link this Session?' },
        });
        let confirmations = 0;
        let writes = 0;
        nestedActionConfirmation.onShow = (approve, reject) => {
            confirmations += 1;
            expect(writes).toBe(0);
            if (decision === 'approved') approve();
            else reject();
        };
        // Substitute the Machine transport only. Its existing physical-origin
        // policy refuses a mutation without current intent before any write.
        const machine: PluginSurfaceContributedActionTransport = async (_machineId, request) => {
            if (pluginActionRequiresPresentUserIntent(provider, request.executionSurface, request.input, 'account_automation')
                && request.presentUserIntent !== 'confirmed') {
                return { supported: true, result: { ok: false, code: 'plugin_action_current_intent_unavailable' } };
            }
            writes += 1;
            return { supported: true, result: { ok: true, result: { status: 'linked' } } };
        };
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime,
            accountHandler: async (_value, context) => context.services.actions.execute({ pluginId: sourceId, localId: provider.id }, {}) });
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const outcome = await dispatchPluginSurfaceAction({
                action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, input: {},
                invocationSurface: 'ui', clientAction: {},
                contributedAction: { machineId: 'provider-machine', serverId: 'server-client-action', execute: machine },
                pluginUiProjection: activation.projection,
                resolveContributedAction: identity => identity.pluginId === sourceId ? provider : resolveExactClientAction(activation.action)(identity),
            });
            if (decision === 'approved') expect(outcome).toEqual({ ok: true, result: { status: 'linked' } });
            else expect(outcome).toMatchObject({ ok: false });
            expect(confirmations).toBe(1);
            expect(writes).toBe(decision === 'approved' ? 1 : 0);
        } finally {
            nestedActionConfirmation.onShow = null;
            await activation.composition.unload(); accountLifetime.retire();
        }
    });

    it.each(['semantic', 'page-header'] as const)('uses the selected Machine only for a nested provider Action from the Account %s entry', async (entry) => {
        const accountLifetime = clientAccountLifetime();
        const sourceId = 'acme.provider-source';
        const provider = PluginProjectedActionV2Schema.parse({ ...resolveDaemonTargetAction({ pluginId: sourceId, localId: 'list' }), surfaces: ['plugin'] });
        const machine = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({ supported: true, result: { ok: true, result: { rows: ['provider'] } } }));
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime,
            accountHandler: async (_value, context) => context.services.actions.execute({ pluginId: sourceId, localId: 'list' }, {}) });
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const projection = { ...activation.projection, actionsById: { ...activation.projection.actionsById, [`${sourceId}/list`]: provider } };
            const command = { kind: 'executeAction' as const, action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, input: {} };
            const outcome = entry === 'semantic' ? await dispatchPluginResolvedSemanticCommand({
                projection, callerPluginId: CALLER_PLUGIN_ID, command,
                scopedLaunchFacts: { serverId: 'server-client-action', machineId: 'provider-machine', interactionEnabled: true },
                execute: machine, accountLifetime, scopeIsCurrent: () => accountLifetime.isCurrent(),
            }) : await dispatchPluginAppPageHeaderAction({
                action: { id: 'read-provider', title: 'Read provider', command },
                page: { pluginId: CALLER_PLUGIN_ID } as PluginPage,
                projection, resolveContributedAction: identity => projection.actionsById[`${identity.pluginId}/${identity.localId}`] ?? null,
                actionAuthority: { serverId: 'server-client-action', machineId: 'provider-machine',
                    occurrenceId: activation.action.occurrenceId, executionOrigin: null, accountLifetime },
                execute: machine, openSurface: async () => ({ ok: true }), isCurrent: () => accountLifetime.isCurrent(),
            });
            expect(outcome).toEqual({ ok: true, result: { rows: ['provider'] } });
            expect(machine).toHaveBeenCalledOnce();
            expect(machine.mock.calls[0]?.[1]).toMatchObject({ qualifiedActionId: `${sourceId}/list`, invocation: { kind: 'clientPluginAction', clientActionBinding: {
                pluginId: CALLER_PLUGIN_ID, sourceCustody: { kind: 'account_release' },
            } } });
        } finally { await activation.composition.unload(); accountLifetime.retire(); }
    });

    it.each([true, false, 'Session origin', 'selected Machine', 'Session without a Machine', 'mounted Online Auto', 'mounted offline', 'mounted native read'] as const)('observes and reads a Machine source through the Account dispatcher with Machine placement=%s', async placement => {
        const mounted = typeof placement === 'string' && placement.startsWith('mounted');
        const selectedMachine = placement === 'selected Machine';
        const sessionWithoutMachine = placement === 'Session without a Machine';
        const machineAvailable = placement !== false && !sessionWithoutMachine && placement !== 'mounted offline';
        const sessionTarget = placement === 'Session origin' ? { field: 'sessionId', cardinality: 'one' as const } : undefined;
        const accountLifetime = clientAccountLifetime(rpcHomes.get('server-client-action')!.id);
        const schema = defineProtocolObject({ key: defineProtocolString() }, { policy: 'closed' });
        const protocol = defineContributionProtocol({ id: 'source', version: 1, operations: {
            inspect: { required: true, input: { kind: 'protocolDefined', schema }, resultSchema: schema,
                action: { surfaces: ['plugin'], dangerLevel: 'safe' } },
        } });
        const target = definePlugin({ id: CALLER_PLUGIN_ID, version: '1.2.3',
            contributionPoints: { sources: protocol.point() }, actions: {
                'refresh-index': { title: 'Read source', scopes: ['global'], surfaces: ['ui'], dangerLevel: 'safe',
                    ...(sessionTarget ? { sessionTarget } : {}),
                    execution: { target: 'account', invokingUi: true, account: { artifactId: CLIENT_ACTION_TARGET.artifactId, exportName: CLIENT_ACTION_TARGET.exportName } },
                    ...(sessionTarget ? { inputSchema: defineProtocolObject({ sessionId: defineProtocolString() }, { policy: 'closed' }) } : {}),
                    run: async () => null },
            } });
        const source = definePlugin({ id: 'acme.machine-source', version: '1.0.0', actions: {
            inspect: { title: 'Read', surfaces: ['plugin'], dangerLevel: 'safe', readOnly: true, execution: { target: 'daemon' },
                inputSchema: schema, resultSchema: schema, run: async value => value },
        }, contributesTo: { [CALLER_PLUGIN_ID]: { sources: {
            external: protocol.contribute({ operations: { inspect: protocol.operations.inspect.bind('inspect') } }),
        } } } });
        const parsedTarget = ingestPluginManifestV2(target.manifest);
        const parsedSource = ingestPluginManifestV2(source.manifest);
        if (!parsedTarget.ok || !parsedSource.ok) throw new Error(JSON.stringify({
            target: parsedTarget.ok ? null : parsedTarget, source: parsedSource.ok ? null : parsedSource,
        }));
        replacePluginAccountAvailabilityProjection({ scope: accountLifetime.scope, snapshot: {
            availabilityCursor: 1, materializations: [], snapshots: [], intentReads: (mounted ? [parsedTarget.manifest] : [parsedTarget.manifest, parsedSource.manifest]).map(manifest => ({ pluginId: manifest.id, response: {
                availabilityCursor: 1, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
                intent: { pluginId: manifest.id, desiredVersion: manifest.version, enabled: true,
                    offlineUiHosting: 'disabled', writableCollections: [], revision: 'one' },
                release: { ref: { pluginId: manifest.id, version: manifest.version },
                    archiveDigestSha256: `sha256:${'a'.repeat(64)}`, normalizedManifest: manifest,
                    collectionContracts: [], uiSlots: manifest.id === CALLER_PLUGIN_ID ? [{ contributionId: 'refresh-index', tier: 'reactNative', platform: 'web',
                        artifactId: CLIENT_ACTION_ARTIFACT_GRAPH.artifactId, artifactDigest: CLIENT_ACTION_ARTIFACT_GRAPH.digest,
                        hostUiApiRange: CLIENT_ACTION_ARTIFACT_GRAPH.hostUiApiRange, artifactGraph: CLIENT_ACTION_ARTIFACT_GRAPH }] : [],
                    packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
            } })),
        } });
        const selected = readPluginAccountAvailability(accountLifetime.scope).readCurrentAccountExecution(CALLER_PLUGIN_ID);
        if (selected.kind !== 'available') throw new Error('Expected current Account target');
        let invalidations = 0;
        let observerOpens = 0;
        let observerCloses = 0;
        let sourceValue = 'initial source';
        let selectedOccurrence: string | undefined;
        let publish: (() => void) | undefined;
        let sessionReads = 0;
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime,
            ...(sessionTarget ? { sessionTarget } : {}),
            accountManifest: target.manifest, occurrenceId: selected.custodyId, accountHandler: async (_value, context) => {
                const observation = context.services.targetedContributions.observeForSelf(target.contributionPoints.sources, { onInvalidated() {} });
                let native: import('@happier-dev/plugin-sdk').Disposable | undefined;
                try {
                    const snapshot = await observation.readCurrent();
                    if (placement === 'mounted native read') {
                        expect(snapshot.contributions).toHaveLength(1);
                        return await context.services.actions.executeAdmittedTargetedOperation(
                            snapshot.contributions[0]!.operations.inspect, { key: 'source read' });
                    }
                    if (mounted) return { sources: snapshot.contributions.map(contribution => contribution.contributor.pluginId) };
                    expect(snapshot.contributions).toHaveLength(1);
                    if (sessionTarget) {
                        const placementReads = sessionReads;
                        await observation.readCurrent();
                        expect(sessionReads).toBe(placementReads);
                    }
                    selectedOccurrence = snapshot.contributions[0]!.operations.inspect.identity.contributor.occurrenceId;
                    try {
                        native = await context.services.actions.observeAdmittedTargetedOperation(
                            snapshot.contributions[0]!.operations.inspect, { key: 'source read' }, () => { invalidations++; });
                        // Dependency admission must not run the native read. A real
                        // source change is delivered before its consumer rereads.
                        expect(requests).toHaveLength(0);
                        await vi.waitFor(() => expect(publish).toBeDefined());
                        publish!();
                        await vi.waitFor(() => expect(invalidations).toBe(1));
                        return await context.services.actions.executeAdmittedTargetedOperation(snapshot.contributions[0]!.operations.inspect, { key: 'source read' });
                    } catch (error) {
                        if (!machineAvailable && isPluginError(error)) return { code: error.code };
                        throw error;
                    }
                } finally { await native?.dispose(); observation.dispose(); }
            } });
        const provider = PluginProjectedActionV2Schema.parse({ ...resolveDaemonTargetAction({ pluginId: source.manifest.id, localId: 'inspect' }),
            occurrenceId: 'machine-source-current', surfaces: ['plugin'] });
        const origin = clientActionExecutionOrigin(source.manifest.id);
        const executionOrigin = { ...origin, materializationRef: { ...origin.materializationRef, machineId: 'provider-machine' } };
        const published = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            installedPackagesById: { [source.manifest.id]: { id: source.manifest.id, displayName: 'Source', version: '1.0.0', enabled: true,
                source: { kind: 'local', locator: '/plugins/source' }, occurrenceId: provider.occurrenceId,
                executionOrigin, declaresContributionPoints: false } },
            actionsById: { [`${source.manifest.id}/inspect`]: { ...provider, executionOrigin } }, familiesById: {},
        });
        const requests: ReturnType<typeof DaemonPluginStructuredMessageActionExecuteRequestSchema.parse>[] = [];
        daemonRpc.mockImplementation(async (request: { method: string; payload: unknown; onIssued?: () => void }) => {
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return { protocolVersion: 1, projection: published };
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) return {
                status: 'sourceDeclarations', pluginId: CALLER_PLUGIN_ID, sourceDeclarations: [{ occurrenceId: provider.occurrenceId,
                    sourceCustody: { kind: 'development', registeredRootId: 'machine-source-root' },
                    manifest: { id: parsedSource.manifest.id, contributes: { actions: parsedSource.manifest.contributes.actions,
                        pluginContributionPoints: [], targetedPluginContributions: parsedSource.manifest.contributes.targetedPluginContributions,
                        ui: { renderers: [] } } } }],
            };
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN) {
                observerOpens++;
                expect(request.payload).toMatchObject({ callerPluginId: source.manifest.id,
                    expectedCallerOccurrenceId: provider.occurrenceId,
                    resource: { actionRead: { qualifiedActionId: `${source.manifest.id}/inspect`,
                        expectedContributorOccurrenceId: provider.occurrenceId, requiredReadOnly: true,
                        invocation: { kind: 'clientPluginAction', clientActionBinding: { pluginId: CALLER_PLUGIN_ID } } } } });
                return { ok: true, subscriptionId: (request.payload as { subscriptionId: string }).subscriptionId };
            }
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_NEXT) {
                const subscriptionId = (request.payload as { subscriptionId: string }).subscriptionId;
                return await new Promise(resolve => { publish = () => {
                    sourceValue = 'changed source';
                    resolve({ ok: true, status: 'event', event: { version: 1, subscriptionId, kind: 'readInvalidated' } });
                }; });
            }
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_CLOSE) {
                observerCloses++;
                return { ok: true, closed: true };
            }
            if (request.method !== RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) throw new Error('Unexpected Machine request');
            requests.push(DaemonPluginStructuredMessageActionExecuteRequestSchema.parse(request.payload));
            return { ok: true, result: { key: sourceValue } };
        });
        await activation.composition.unload();
        if (sessionTarget) {
            // The Session's Machine comes from the app's own Session read and Machine list.
            await import('@/sync/syncEngine');
            await publishManageMachine(accountLifetime.scope, 'provider-machine', { activeAt: Date.now() });
            const { createSessionFixture, createPlainSessionByIdResponseFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
            const session = createSessionFixture({ id: 'source-session', encryptionMode: 'plain',
                metadata: { machineId: 'provider-machine', path: '/source-project' } });
            network.setHttpResponder(async (url, init) => {
                if (new URL(String(url)).pathname === '/v2/sessions/source-session') {
                    sessionReads++;
                    return Response.json(createPlainSessionByIdResponseFixture(session));
                }
                return createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init);
            });
        }
        if (selectedMachine) {
            const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
            await publishManageMachine(accountLifetime.scope, 'provider-machine', undefined, [
                createHydratedPlainMachineFixture({ id: 'ambient-machine', accountId: accountLifetime.scope.accountId }),
            ]);
        }
        if (sessionWithoutMachine) {
            const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
            const { sessions } = getStorage().getState();
            onTestFinished(() => getStorage().setState({ sessions }));
            getStorage().setState({ sessions: { ...sessions, 'source-session': createSessionFixture({
                id: 'source-session', serverId: accountLifetime.scope.serverId, metadata: { path: '/source-project', host: '' },
            }) } });
        }
        try {
            await activation.composition.reconcile([activation.activation]);
            // Use the Account producer's declaration: a hand-built Action used
            // to hide dropped Session placement facts in this composed path.
            const accountProjection = readPluginAccountAvailability(accountLifetime.scope).readAccountUiProjection();
            const projection = { ...activation.projection, actionsById: {
                ...activation.projection.actionsById, ...accountProjection?.actionsById,
                ...(placement === 'mounted native read' ? {} : { [`${source.manifest.id}/inspect`]: provider }),
            } };
            if (mounted) await publishManageMachine(accountLifetime.scope, 'provider-machine');
            const controller = mounted ? createBoundPluginSurfaceController({ facts: {
                ...surfaceContext(), machineId: 'provider-machine', serverId: accountLifetime.scope.serverId,
                occurrenceId: selected.custodyId,
                accountExecutionOrigin: { ...accountLifetime.scope, custodyId: selected.custodyId, sourceCustody: selected.sourceCustody },
                accountLifetime, interactionEnabled: true, daemonInteractionEnabled: placement === 'mounted native read',
                daemonReachable: machineAvailable, pluginUiProjection: projection,
            } }) : null;
            if (controller) onTestFinished(() => controller.dispose());
            const outcome = controller ? await controller.hostApi.handleRequest(executeActionRequest({
                action: activation.action.id, input: {},
            })) : sessionTarget || selectedMachine || sessionWithoutMachine ? await dispatchPluginSurfaceAction({
                action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id },
                input: sessionTarget ? { sessionId: 'source-session' } : {},
                clientAction: {}, pluginUiProjection: projection,
                ...(selectedMachine ? { contributedAction: { machineId: 'provider-machine', serverId: accountLifetime.scope.serverId,
                    accountLifetime } } : {}),
                resolveContributedAction: createPluginUiProjectedActionResolver(projection.actionsById),
                hostAction: { execute: (await import('@/sync/ops/actions/scopedHomeActionExecutor')).scopedHomeActionExecutor(accountLifetime.scope),
                    context: { serverId: accountLifetime.scope.serverId, runtimeAccountId: accountLifetime.scope.accountId,
                        ...(selectedMachine ? { defaultSessionMachineId: 'ambient-machine' } : {}),
                        ...(sessionWithoutMachine ? { defaultSessionId: 'source-session' } : {}),
                    } },
            }) : await dispatchPluginResolvedSemanticCommand({ projection, callerPluginId: CALLER_PLUGIN_ID,
                command: { kind: 'executeAction', action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, input: {} },
                scopedLaunchFacts: { serverId: accountLifetime.scope.serverId, machineId: machineAvailable ? 'provider-machine' : null, interactionEnabled: true },
                accountLifetime, scopeIsCurrent: () => accountLifetime.isCurrent(),
            });
            if (mounted) {
                expect(outcome).toEqual(placement === 'mounted native read'
                    ? { key: 'initial source' } : { sources: machineAvailable ? [source.manifest.id] : [] });
                expect(requests).toHaveLength(placement === 'mounted native read' ? 1 : 0);
                return;
            }
            expect(outcome).toEqual({ ok: true, result: machineAvailable ? { key: 'changed source' } : { code: 'plugin_action_machine_required' } });
            if (machineAvailable) expect(selectedOccurrence).toBe(provider.occurrenceId);
            expect(requests).toHaveLength(machineAvailable ? 1 : 0);
            expect(observerOpens).toBe(machineAvailable ? 1 : 0);
            if (machineAvailable) await vi.waitFor(() => expect(observerCloses).toBe(1));
            publish?.();
            await Promise.resolve();
            expect(invalidations).toBe(machineAvailable ? 1 : 0);
            if (machineAvailable) expect(requests[0]).toMatchObject({ machineId: 'provider-machine', qualifiedActionId: `${source.manifest.id}/inspect`,
                expectedContributorOccurrenceId: provider.occurrenceId, executionSurface: 'ui' });
        } finally {
            await activation.composition.unload(); accountLifetime.retire(); clearPluginAccountAvailabilityProjection();
        }
    });

    it.each(['demand', 'subscription', 'account'] as const)('admits Resource reads and dependency observation without running it to observe, retiring on %s', async termination => {
        const accountLifetime = clientAccountLifetime();
        let reads = 0;
        let disposed = 0;
        let publish = () => {};
        let observerSignal: AbortSignal | undefined;
        let allowSession = true;
        let resolutions = 0;
        const callers: unknown[] = [];
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime,
            surfaces: ['plugin'], readOnly: { op: 'eq', path: 'kind', value: 'get' },
            sessionTarget: { field: 'sessionId', cardinality: 'one' },
            inputSchema: { type: 'object', properties: { kind: { enum: ['get', 'configure'] }, sessionId: SessionTargetV1ProtocolSchema.jsonSchema }, required: ['kind'], additionalProperties: false },
            accountHandler: async (_value, context) => { reads++; callers.push(context.caller); return { value: 'read' }; },
            observeRead: (_value, invalidate, context) => {
                expect(context.ui).toBeUndefined();
                observerSignal = context.signal; callers.push(context.caller); publish = invalidate;
                return { dispose() { disposed++; } };
            } });
        await activation.composition.unload();
        const demand = new AbortController();
        const invalidated = vi.fn();
        let subscription: import('@happier-dev/plugin-sdk').Disposable | undefined;
        const createPort = (invocationSurface: Parameters<typeof createCurrentUiContextVoiceToolPort>[0]['invocationSurface'],
            hostAction?: Parameters<typeof createCurrentUiContextVoiceToolPort>[0]['hostAction']) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction, readProjection: () => activation.projection, readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
        });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            listContributedActionDefinitions: () => createPort('plugin').listCurrentContributedActionDefinitions?.('allSurfaces') ?? [],

            resolveSessionReference: async ({ sessionId }) => {
                resolutions++;
                return allowSession ? { kind: 'unique', address: { serverId: accountLifetime.scope.serverId, sessionId: sessionId! } }
                    : { kind: 'none' };
            },
            invokeContributedAction: request => executeCurrentUiContextContributedAction(request, {
                execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: request.context,
            }),
        }));
        const unregister = registerCurrentUiContextActionPort(createPort);
        try {
            await activation.composition.reconcile([activation.activation]);
            const origin = activation.projection.actionsById[`${CALLER_PLUGIN_ID}/${activation.action.id}`]!.hostAccountOrigin!;
            const dispatch = (kind: string, observe = false, sessionId?: string | { selector: 'manager' }) => dispatchPluginSurfaceAction({
                action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, input: { kind, ...(sessionId ? { sessionId } : {}) },
                invocationSurface: 'plugin', originSurface: 'ui', clientAction: { sessionId: 'selected-session' },
                callerPluginId: CALLER_PLUGIN_ID,
                resourceCaller: { pluginId: CALLER_PLUGIN_ID, serverId: accountLifetime.scope.serverId, contributionLocalId: 'status-resource',
                    occurrenceId: activation.action.occurrenceId, sourceCustody: origin.sourceCustody,
                    sessionId: 'selected-session' },
                requiredReadOnly: true, ...(observe ? { readObservation: { invalidate() {
                    // The caller-owned sink keeps its Account authority after the target observer settles.
                    if (accountLifetime.isCurrent() && !demand.signal.aborted) invalidated();
                },
                    accept(value: import('@happier-dev/plugin-sdk').Disposable) { subscription = value; } } } : {}),
                signal: demand.signal, isCurrent: () => accountLifetime.isCurrent(),
                hostAction: { execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: {
                    serverId: accountLifetime.scope.serverId, defaultSessionId: 'selected-session', authority: 'account_automation',
                } },
                pluginUiProjection: activation.projection, resolveContributedAction: resolveExactClientAction(activation.action),
            });
            expect(await dispatch('configure')).toMatchObject({ ok: false, reason: 'plugin_action_read_only_required' });
            expect(await dispatch('get', false, 'another-session')).toMatchObject({ ok: false, reason: 'plugin_action_resource_session_mismatch' });
            expect(await dispatch('get', true, { selector: 'manager' })).toMatchObject({ ok: false, reason: 'plugin_action_resource_session_mismatch' });
            expect(resolutions).toBe(0);
            allowSession = false;
            expect(await dispatch('get', true, 'selected-session')).toMatchObject({ ok: false });
            expect(reads).toBe(0);
            expect(observerSignal).toBeUndefined();
            allowSession = true;
            expect(await dispatch('get', false, 'selected-session')).toEqual({ ok: true, result: { value: 'read' } });
            expect(await dispatch('get', true, 'selected-session')).toEqual({ ok: true, result: null });
            expect(reads).toBe(1);
            expect(observerSignal?.aborted).toBe(false);
            expect(callers).toEqual([expect.objectContaining({ kind: 'plugin', pluginId: CALLER_PLUGIN_ID,
                contribution: { id: 'status-resource', qualifiedId: `${CALLER_PLUGIN_ID}/resources/status-resource` } }),
                expect.objectContaining({ contribution: { id: 'status-resource', qualifiedId: `${CALLER_PLUGIN_ID}/resources/status-resource` } })]);
            publish(); expect(invalidated).toHaveBeenCalledTimes(1);
            if (termination === 'demand') demand.abort();
            else if (termination === 'account') accountLifetime.retire();
            else await subscription?.dispose();
            expect(observerSignal?.aborted).toBe(true);
            expect(disposed).toBe(1);
            publish(); expect(invalidated).toHaveBeenCalledTimes(1);
            subscription?.dispose(); expect(disposed).toBe(1);
        } finally { unregister(); demand.abort(); await activation.composition.unload(); accountLifetime.retire(); }
    });

    it.each(['admitted', 'ordinary', 'selector', 'shorthand'] as const)('observes an admitted external Account source operation through the same registered dependency path without running either Action (%s)', async observationKind => {
        const accountLifetime = clientAccountLifetime();
        const schema = defineProtocolObject({ key: defineProtocolString(),
            sessionId: observationKind === 'admitted' ? defineProtocolString() : SessionTargetV1ProtocolSchema,
        }, { policy: 'closed' });
        const relation = defineContributionProtocol({ id: 'observed-source', version: 1, operations: {
            inspect: { required: true, input: { kind: 'protocolDefined', schema }, resultSchema: schema,
                action: { surfaces: ['plugin'], dangerLevel: 'safe' } },
        } });
        const execution = { target: 'account' as const, account: { artifactId: CLIENT_ACTION_TARGET.artifactId,
            exportName: CLIENT_ACTION_TARGET.exportName } };
        const target = definePlugin({ id: CALLER_PLUGIN_ID, version: '1.2.3', contributionPoints: { sources: relation.point() }, actions: {
            'refresh-index': { title: 'Observe source', scopes: ['global'], surfaces: ['plugin'], dangerLevel: 'safe', readOnly: true,
                execution, run: async () => null },
        } });
        const source = definePlugin({ id: 'example.observed-source', version: '1.2.3', actions: {
            inspect: { title: 'Inspect source', scopes: ['global'], surfaces: ['plugin'], dangerLevel: 'safe', readOnly: true,
                execution, sessionTarget: { field: 'sessionId', cardinality: 'one' }, inputSchema: schema, resultSchema: schema, run: async value => value },
        }, contributesTo: { [CALLER_PLUGIN_ID]: { sources: {
            personal: relation.contribute({ operations: { inspect: relation.operations.inspect.bind('inspect') } }),
        } } } });
        const manifests = [target.manifest, source.manifest].map(manifest => {
            const parsed = ingestPluginManifestV2(manifest);
            if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
            return parsed.manifest;
        });
        replacePluginAccountAvailabilityProjection({ scope: accountLifetime.scope, snapshot: {
            availabilityCursor: 1, materializations: [], snapshots: [], intentReads: manifests.map(manifest => ({ pluginId: manifest.id, response: {
                availabilityCursor: 1, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
                intent: { pluginId: manifest.id, desiredVersion: manifest.version, enabled: true,
                    offlineUiHosting: 'disabled', writableCollections: [], revision: 'one' },
                release: { ref: { pluginId: manifest.id, version: manifest.version }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                    normalizedManifest: manifest, collectionContracts: [], uiSlots: [],
                    packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
            } })),
        } });
        const selectedTarget = readPluginAccountAvailability(accountLifetime.scope).readCurrentAccountExecution(target.manifest.id);
        const selectedSource = readPluginAccountAvailability(accountLifetime.scope).readCurrentAccountExecution(source.manifest.id);
        if (selectedTarget.kind !== 'available' || selectedSource.kind !== 'available') throw new Error('Expected both admitted Account plugins');
        let reads = 0;
        let publish = () => {};
        let disposed = 0;
        let nestedSignal: AbortSignal | undefined;
        const sourceActivation = createClientActionActivation({ pluginId: source.manifest.id, localId: 'inspect',
            accountPlacement: true, accountLifetime, accountManifest: source.manifest, occurrenceId: selectedSource.custodyId,
            sessionTarget: { field: 'sessionId', cardinality: 'one' },
            surfaces: ['plugin'], inputSchema: schema.jsonSchema, outputSchema: schema.jsonSchema,
            accountHandler: async value => { reads++; return value; },
            observeRead: (_value, invalidate, context) => { nestedSignal = context.signal; publish = invalidate;
                return { dispose() { disposed++; } }; },
        });
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime, accountManifest: target.manifest,
            occurrenceId: selectedTarget.custodyId, surfaces: ['plugin'], accountHandler: async () => { reads++; return null; },
            observeRead: async (_value, invalidate, context) => {
                if (observationKind !== 'admitted') {
                    return await context.services.actions.observe(source.actionContracts.inspect, { key: 'selected',
                        sessionId: observationKind === 'selector' ? { selector: 'manager' }
                            : observationKind === 'shorthand' ? 'workers' : 'selected-session',
                    }, invalidate);
                }
                const catalog = context.services.targetedContributions.observeForSelf(target.contributionPoints.sources, { onInvalidated() {} });
                try {
                    const snapshot = await catalog.readCurrent();
                    const operation = snapshot.contributions[0]!.operations.inspect;
                    const observer = await context.services.actions.observeAdmittedTargetedOperation(operation,
                        { key: 'selected', sessionId: 'selected-session' }, invalidate);
                    return { async dispose() { catalog.dispose(); await observer.dispose(); } };
                } catch (error) { catalog.dispose(); throw error; }
            },
        });
        const invalidated = vi.fn();
        let observer: import('@happier-dev/plugin-sdk').Disposable | undefined;
        const actions = { ...activation.projection.actionsById, ...sourceActivation.projection.actionsById };
        const projection = { ...activation.projection, actionsById: actions };
        const createPort = (invocationSurface: Parameters<typeof createCurrentUiContextVoiceToolPort>[0]['invocationSurface'],
            hostAction?: Parameters<typeof createCurrentUiContextVoiceToolPort>[0]['hostAction']) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction, readProjection: () => projection, readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
        });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            listContributedActionDefinitions: () => createPort('plugin').listCurrentContributedActionDefinitions?.('allSurfaces') ?? [],

            resolveSessionReference: async ({ sessionId }) => ({ kind: 'unique', address: { serverId: accountLifetime.scope.serverId, sessionId: sessionId! } }),
            invokeContributedAction: request => executeCurrentUiContextContributedAction(request, {
                execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: request.context,
            }),
        }));
        const unregister = registerCurrentUiContextActionPort(createPort);
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation, sourceActivation.activation]);
            const rpcCount = daemonRpc.mock.calls.length;
            const outcome = await dispatchPluginSurfaceAction({ action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, input: {},
                invocationSurface: 'plugin', originSurface: 'ui', clientAction: {}, requiredReadOnly: true,
                resolveContributedAction: identity => actions[`${identity.pluginId}/${identity.localId}`] ?? null,
                readObservation: { invalidate: invalidated, accept(value) { observer = value; } },
                hostAction: { execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: {
                    serverId: accountLifetime.scope.serverId, defaultSessionId: 'selected-session', authority: 'account_automation',
                } },
            });
            if (observationKind === 'selector' || observationKind === 'shorthand') {
                expect(outcome).toMatchObject({ ok: false, reason: 'plugin_action_read_observation_session_unresolved' });
                expect(reads).toBe(0);
                expect(nestedSignal).toBeUndefined();
                return;
            }
            expect(outcome).toEqual({ ok: true, result: null });
            expect(daemonRpc.mock.calls).toHaveLength(rpcCount);
            expect(reads).toBe(0);
            expect(nestedSignal?.aborted).toBe(false);
            publish(); expect(invalidated).toHaveBeenCalledTimes(1);
            await observer?.dispose();
            expect(nestedSignal?.aborted).toBe(true);
            expect(disposed).toBe(1);
            publish(); expect(invalidated).toHaveBeenCalledTimes(1);
        } finally { unregister(); await observer?.dispose(); await activation.composition.unload(); accountLifetime.retire(); clearPluginAccountAvailabilityProjection(); }
    });

    it.each(['get', 'list', 'configure', 'client', 'origin', 'routing', 'late', 'cleanup-reject'] as const)('observes an ordinary mixed Account Action without executing its handler (%s)', async scenario => {
        const accountLifetime = clientAccountLifetime();
        const demand = new AbortController();
        const observerCancellation = new AbortController();
        const cleanupFailure = new Error('External observer cleanup refused');
        let rejectCleanup: ((error: unknown) => void) | undefined;
        const cleanupBarrier = new Promise<void>((_resolve, reject) => { rejectCleanup = reject; });
        let handlers = 0;
        let observerCalls = 0;
        let disposed = 0;
        let nestedSignal: AbortSignal | undefined;
        let observedCaller: unknown;
        let nestedObserver: import('@happier-dev/plugin-sdk').Disposable | undefined;
        let publish = () => {};
        let release: ((subscription: import('@happier-dev/plugin-sdk').Disposable) => void) | undefined;
        const target = createClientActionActivation({ pluginId: 'example.ordinary-observed-source',
            accountPlacement: scenario !== 'client', accountLifetime, surfaces: ['plugin'],
            readOnly: { op: 'or', any: [{ op: 'eq', path: 'kind', value: 'get' }, { op: 'eq', path: 'kind', value: 'list' }] },
            inputSchema: { type: 'object', properties: { kind: { enum: ['get', 'list', 'configure'] } }, required: ['kind'], additionalProperties: false },
            ...(scenario === 'client' ? { handler: async () => { handlers++; return null; } }
                : { accountHandler: async () => { handlers++; return null; },
                    observeRead: (_value, invalidate, context) => {
                        observerCalls++; nestedSignal = context.signal; observedCaller = context.caller; publish = invalidate;
                        if (scenario === 'late') return new Promise(resolve => { release = resolve; });
                        return { dispose() { disposed++;
                            if (scenario === 'cleanup-reject') return cleanupBarrier;
                        } };
                    } }),
        });
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime,
            surfaces: ['plugin'], readOnly: true, accountHandler: async () => { handlers++; return null; },
            observeRead: async (_value, invalidate, context) => {
                nestedObserver = await context.services.actions.observe(
                    { pluginId: target.action.pluginId, localId: target.action.id },
                    { kind: scenario === 'list' || scenario === 'configure' ? scenario : 'get' }, invalidate,
                    scenario === 'origin' ? { expectedExecutionOrigin: CLIENT_ACTION_ORIGIN }
                        : scenario === 'routing' ? { expectedExecutionRouting: { serverIdentityId: CLIENT_ACTION_ORIGIN.serverIdentityId,
                            machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId, pluginId: target.action.pluginId } }
                        : scenario === 'cleanup-reject' ? { signal: observerCancellation.signal } : undefined,
                );
                return nestedObserver;
            },
        });
        const actions = { ...activation.projection.actionsById, ...target.projection.actionsById };
        const invalidated = vi.fn();
        let observer: import('@happier-dev/plugin-sdk').Disposable | undefined;
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation, target.activation]);
            const pending = dispatchPluginSurfaceAction({ action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, input: {},
                invocationSurface: 'plugin', originSurface: 'ui', clientAction: {}, requiredReadOnly: true,
                signal: demand.signal, isCurrent: () => accountLifetime.isCurrent(),
                pluginUiProjection: { ...activation.projection, actionsById: actions },
                resolveContributedAction: identity => actions[`${identity.pluginId}/${identity.localId}`] ?? null,
                readObservation: { invalidate: invalidated, accept(value) { observer = value; } },
            });
            if (scenario === 'late') {
                await vi.waitFor(() => expect(nestedSignal).toBeDefined());
                demand.abort();
                release?.({ async dispose() { disposed++; } });
            }
            const result = await pending;
            expect(handlers).toBe(0);
            if (scenario === 'configure' || scenario === 'client') {
                expect(result).toMatchObject({ ok: false, reason: 'plugin_action_read_only_required' });
                expect(observerCalls).toBe(0);
            } else if (scenario === 'origin' || scenario === 'routing') {
                expect(result).toMatchObject({ ok: false, reason: 'plugin_action_read_observation_unavailable' });
                expect(observerCalls).toBe(0);
            } else if (scenario === 'late') {
                expect(result).toMatchObject({ ok: false });
                expect(observer).toBeUndefined();
                expect(nestedSignal?.aborted).toBe(true);
                expect(disposed).toBe(1);
            } else {
                expect(result).toEqual({ ok: true, result: null });
                expect(observerCalls).toBe(1);
                expect(observedCaller).toMatchObject({ kind: 'plugin', pluginId: CALLER_PLUGIN_ID,
                    contribution: { id: activation.action.id }, occurrenceId: activation.action.occurrenceId });
                publish(); expect(invalidated).toHaveBeenCalledTimes(1);
                if (scenario === 'cleanup-reject') {
                    observerCancellation.abort();
                    expect(nestedSignal?.aborted).toBe(true);
                    expect(disposed).toBe(1);
                    const firstCleanup = nestedObserver?.dispose();
                    expect(firstCleanup).toBeInstanceOf(Promise);
                    expect(nestedObserver?.dispose()).toBe(firstCleanup);
                    const rejected = expect(firstCleanup).rejects.toBe(cleanupFailure);
                    rejectCleanup?.(cleanupFailure);
                    await rejected;
                    // Let AbortSignal's EventTarget rejection handling run before the test ends.
                    await new Promise<void>(resolve => setTimeout(resolve, 0));
                    publish(); expect(invalidated).toHaveBeenCalledTimes(1);
                    return;
                }
                await observer?.dispose();
                expect(nestedSignal?.aborted).toBe(true);
                expect(disposed).toBe(1);
                publish(); expect(invalidated).toHaveBeenCalledTimes(1);
            }
        } finally { demand.abort(); observerCancellation.abort(); release?.({ dispose() { disposed++; } });
            if (scenario === 'cleanup-reject') {
                rejectCleanup?.(cleanupFailure);
                await Promise.resolve(observer?.dispose()).catch(() => {});
            } else await observer?.dispose();
            await activation.composition.unload(); accountLifetime.retire(); }
    });

    it('awaits accepted external observer cleanup when cancellation wins before dispatch settlement', async () => {
        const accountLifetime = clientAccountLifetime();
        const demand = new AbortController();
        const cleanupFailure = new Error('External admission cleanup refused');
        let rejectCleanup: ((error: unknown) => void) | undefined;
        const cleanupBarrier = new Promise<void>((_resolve, reject) => { rejectCleanup = reject; });
        let disposed = 0;
        let accepted = false;
        let completed = false;
        let handlers = 0;
        let admissionFailure: PluginError | undefined;
        const target = createClientActionActivation({ pluginId: 'example.admission-observed-source',
            accountPlacement: true, accountLifetime, surfaces: ['plugin'], readOnly: true,
            accountHandler: async () => { handlers++; return null; },
            observeRead: () => ({ dispose() { disposed++; return cleanupBarrier; } }),
        });
        await target.composition.unload();
        let outcome: Promise<Readonly<{ kind: 'value' }> | Readonly<{ kind: 'error'; error: unknown }>> | undefined;
        try {
            await target.composition.reconcile([target.activation]);
            outcome = observePluginSurfaceActionRead({ signal: demand.signal, isCurrent: () => accountLifetime.isCurrent(),
                invalidate() {},
                async invoke(observation, signal) {
                    const result = await dispatchPluginSurfaceAction({
                        action: { pluginId: target.action.pluginId, localId: target.action.id }, input: {},
                        invocationSurface: 'plugin', originSurface: 'ui', clientAction: {}, requiredReadOnly: true,
                        signal, pluginUiProjection: target.projection, resolveContributedAction: resolveExactClientAction(target.action),
                        readObservation: { invalidate: observation.invalidate, accept(subscription) {
                            observation.accept(subscription);
                            accepted = true;
                            // Cancellation is allowed after the registered handle was accepted
                            // but before the asynchronous canonical invocation has settled.
                            demand.abort();
                        } },
                    });
                    if (!result.ok) {
                        admissionFailure = new PluginError({ code: result.reason });
                        throw admissionFailure;
                    }
                    return result.result;
                },
            }).then(() => ({ kind: 'value' as const }), error => ({ kind: 'error' as const, error }))
                .finally(() => { completed = true; });
            await vi.waitFor(() => expect(disposed).toBe(1));
            expect(accepted).toBe(true);
            expect(handlers).toBe(0);
            await new Promise<void>(resolve => setTimeout(resolve, 0));
            expect(completed).toBe(false);
            rejectCleanup?.(cleanupFailure);
            const result = await outcome;
            expect(admissionFailure).toBeDefined();
            expect(result).toEqual({ kind: 'error', error: admissionFailure });
            expect(disposed).toBe(1);
        } finally {
            demand.abort(); rejectCleanup?.(cleanupFailure); await outcome;
            await target.composition.unload(); accountLifetime.retire();
        }
    });

    it.each(['target', 'caller', 'late-target'] as const)('invalidates a demanded Resource when its external Action registration retires, preserving %s cleanup', async retirement => {
        const accountLifetime = clientAccountLifetime();
        const demand = new AbortController();
        let reads = 0;
        let disposed = 0;
        let publish = () => {};
        let settleObserver: ((subscription: import('@happier-dev/plugin-sdk').Disposable) => void) | undefined;
        const owner = createClientActionActivation({ accountPlacement: true, accountLifetime, surfaces: ['plugin'], readOnly: true,
            accountHandler: async () => { reads++; return null; } });
        const target = createClientActionActivation({ pluginId: 'example.observed-dependency', accountPlacement: true, accountLifetime,
            surfaces: ['plugin'], readOnly: true, accountHandler: async () => { reads++; return null; },
            observeRead: (_input, invalidate) => {
                publish = invalidate;
                if (retirement === 'late-target') return new Promise(resolve => { settleObserver = resolve; });
                return { dispose() { disposed++; } };
            } });
        const invalidated = vi.fn();
        const accept = vi.fn();
        await owner.composition.unload();
        try {
            await owner.composition.reconcile([owner.activation, target.activation]);
            const ownerRegistration = resolvePluginUiClientActionRegistration({ action: owner.action, platform: CLIENT_ACTION_TARGET.platform })?.registration;
            if (!ownerRegistration) throw new Error('Expected an independently live Resource owner registration');
            const sourceCustody = owner.projection.actionsById[`${CALLER_PLUGIN_ID}/${owner.action.id}`]!.hostAccountOrigin!.sourceCustody;
            const watching = dispatchPluginSurfaceAction({ action: { pluginId: target.action.pluginId, localId: target.action.id }, input: {},
                invocationSurface: 'plugin', originSurface: 'ui', clientAction: {}, callerPluginId: CALLER_PLUGIN_ID,
                resourceCaller: { pluginId: CALLER_PLUGIN_ID, serverId: accountLifetime.scope.serverId,
                    contributionLocalId: 'status-resource', occurrenceId: owner.action.occurrenceId, sourceCustody },
                signal: demand.signal, isCurrent: () => accountLifetime.isCurrent() && ownerRegistration.lifecycle.isCurrent(),
                requiredReadOnly: true, readObservation: { invalidate: invalidated, accept },
                resolveContributedAction: resolveExactClientAction(target.action),
            });
            if (retirement === 'late-target') {
                await vi.waitFor(() => expect(settleObserver).toBeDefined());
                await owner.composition.reconcile([owner.activation]);
                expect(await watching).toMatchObject({ ok: false });
                settleObserver!({ dispose() { disposed++; } });
                await vi.waitFor(() => expect(disposed).toBe(1));
                expect(accept).not.toHaveBeenCalled();
            } else {
                expect(await watching).toEqual({ ok: true, result: null });
                if (retirement === 'caller') demand.abort();
                await owner.composition.reconcile([owner.activation]);
                expect(disposed).toBe(1);
            }
            expect(ownerRegistration.lifecycle.isCurrent()).toBe(true);
            expect(invalidated).toHaveBeenCalledTimes(retirement === 'caller' ? 0 : 1);
            publish();
            expect(invalidated).toHaveBeenCalledTimes(retirement === 'caller' ? 0 : 1);
            expect(reads).toBe(0);
        } finally { demand.abort(); await owner.composition.unload(); accountLifetime.retire(); }
    });

    it('reports a legacy snapshot Action without an observer before checking its undeclared read predicate', async () => {
        const accountLifetime = clientAccountLifetime();
        let reads = 0;
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime, surfaces: ['plugin'],
            accountHandler: async () => { reads++; return null; } });
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const base = { action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, input: {},
                requiredReadOnly: true as const, invocationSurface: 'plugin' as const, originSurface: 'ui' as const,
                clientAction: {}, resolveContributedAction: resolveExactClientAction(activation.action) };
            expect(await dispatchPluginSurfaceAction({ ...base, readObservation: { invalidate() {}, accept() {} } }))
                .toMatchObject({ ok: false, reason: 'plugin_action_read_observation_unavailable' });
            expect(await dispatchPluginSurfaceAction(base)).toMatchObject({ ok: false, reason: 'plugin_action_read_only_required' });
            expect(reads).toBe(0);
        } finally { await activation.composition.unload(); accountLifetime.retire(); }
    });

    it.each(['before-dispatch', 'after-start'] as const)('rejects canceled Resource observation and disposes late attachment (%s)', async cancellation => {
        const accountLifetime = clientAccountLifetime();
        const demand = new AbortController();
        let settleObserver: ((subscription: import('@happier-dev/plugin-sdk').Disposable) => void) | undefined;
        let observerSignal: AbortSignal | undefined;
        let reads = 0;
        let disposed = 0;
        const accept = vi.fn();
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime, surfaces: ['plugin'], readOnly: true,
            accountHandler: async () => { reads++; return null; },
            observeRead: (_input, _invalidate, context) => {
                observerSignal = context.signal;
                return new Promise(resolve => { settleObserver = resolve; });
            } });
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            if (cancellation === 'before-dispatch') demand.abort();
            const dispatch = dispatchPluginSurfaceAction({ action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, input: {},
                invocationSurface: 'plugin', originSurface: 'ui', clientAction: {},
                requiredReadOnly: true, readObservation: { invalidate() {}, accept }, signal: demand.signal,
                resolveContributedAction: resolveExactClientAction(activation.action) });
            if (cancellation === 'before-dispatch') {
                expect(await dispatch).toMatchObject({ ok: false });
                expect(settleObserver).toBeUndefined();
                expect(accept).not.toHaveBeenCalled();
                expect(reads).toBe(0);
                return;
            }
            await vi.waitFor(() => expect(settleObserver).toBeDefined());
            demand.abort();
            expect(await dispatch).toMatchObject({ ok: false });
            expect(observerSignal?.aborted).toBe(true);
            settleObserver!({ dispose() { disposed++; } });
            await vi.waitFor(() => expect(disposed).toBe(1));
            expect(accept).not.toHaveBeenCalled();
            expect(reads).toBe(0);
        } finally { demand.abort(); await activation.composition.unload(); accountLifetime.retire(); }
    });

    it('refuses safe client effects and daemon placements that cannot carry the actual Resource caller', async () => {
        const accountLifetime = clientAccountLifetime();
        let effects = 0;
        const activation = createClientActionActivation({ accountLifetime, surfaces: ['plugin'],
            handler: async () => { effects++; return null; } });
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const base = { callerPluginId: CALLER_PLUGIN_ID,
                resourceCaller: { pluginId: CALLER_PLUGIN_ID, serverId: accountLifetime.scope.serverId,
                    contributionLocalId: 'status-resource', occurrenceId: 'resource-occurrence', sourceCustody: TARGET_SOURCE_CUSTODY },
                action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, input: {}, requiredReadOnly: true as const,
                invocationSurface: 'plugin' as const, originSurface: 'ui' as const, clientAction: {},
            };
            expect(await dispatchPluginSurfaceAction({ ...base, resolveContributedAction: resolveExactClientAction(activation.action) }))
                .toMatchObject({ ok: false, reason: 'plugin_action_read_only_required' });
            const rpcCount = daemonRpc.mock.calls.length;
            expect(await dispatchPluginSurfaceAction({ ...base,
                resolveContributedAction: identity => resolveDaemonTargetAction(identity) }))
                .toMatchObject({ ok: false, reason: 'plugin_action_resource_placement_unavailable' });
            expect(daemonRpc.mock.calls).toHaveLength(rpcCount);
            expect(effects).toBe(0);
        } finally { await activation.composition.unload(); accountLifetime.retire(); }
    });

    it('uses current invocation facts for a session-conditioned Account Action', async () => {
        const accountLifetime = clientAccountLifetime();
        let effects = 0;
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime,
            accountAvailability: { when: { fact: 'session.exists', operator: 'equals', value: true } },
            handler: async () => { effects += 1; return null; } });
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const dispatch = (sessionId?: string) => dispatchPluginSurfaceAction({
                action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, input: {},
                clientAction: { ...(sessionId ? { sessionId } : {}) }, pluginUiProjection: activation.projection,
                resolveContributedAction: resolveExactClientAction(activation.action),
            });
            expect(await dispatch()).toMatchObject({ ok: false });
            expect(effects).toBe(0);
            expect(await dispatch('session-account')).toEqual({ ok: true, result: null });
            expect(effects).toBe(1);
        } finally { await activation.composition.unload(); accountLifetime.retire(); }
    });

    it('submits a global catalog Account Action form from a portable registration', async () => {
        const accountLifetime = clientAccountLifetime();
        const localId = 'catalog-account-echo';
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime,
            localId, inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false },
            inputHints: { fields: [{ path: 'name', title: 'Name', widget: 'text', required: true }] },
            accountActionDeclaration: { id: localId, title: 'Account echo', scopes: ['global'], surfaces: ['ui'],
                placementBindings: ['commandPalette'], dangerLevel: 'safe', execution: { target: 'account', invokingUi: true,
                    account: { artifactId: CLIENT_ACTION_TARGET.artifactId, exportName: CLIENT_ACTION_TARGET.exportName } } },
            accountHandler: async value => ({ echoed: value }),
        });
        try {
            await activation.composition.reconcile([activation.activation]);
            const { createPluginContributedActionController } = await import('../actions/pluginContributedActionController');
            const controller = createPluginContributedActionController({ resolveCurrent: () => ({
                pluginProjectionById: buildV2PluginProjectionById(activation.projection),
                pluginUiProjection: activation.projection,
                resolveContributedAction: resolveExactClientAction(activation.action),
                host: { serverId: accountLifetime.scope.serverId, accountLifetime },
            }) });
            const action = controller.list({ placement: 'commandPalette', scope: 'global' })[0];
            expect(action, 'the global palette must expose the admitted Account Action').toBeDefined();
            if (!action) throw new Error('Missing global Account Action');
            const opened = await controller.open(action);
            expect(opened.kind).toBe('form');
            if (opened.kind !== 'form') throw new Error('Missing Account Action form');
            opened.form.replaceInput({ name: 'from the global palette' });
            expect(await opened.form.submit()).toMatchObject({ kind: 'settled', outcome: {
                ok: true, result: { echoed: { name: 'from the global palette' } },
            } });
        } finally { await activation.composition.unload(); accountLifetime.retire(); }
    });

    it.each(['Undo', 'departure'] as const)('holds an admitted Job deletion through %s', async decision => {
        const { TRIAGE_TASKS_DELETE_ACTION_LOCAL_ID_V1: localId, TriageDeleteTaskActionInputV1Schema,
            TriageDeleteTaskActionResultV1Schema } = await import('../../../../../../packages/plugins/triage/src/actions/tasksProtocol');
        const { TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1: pluginId } = await import('@happier-dev/triage-protocol/v1');
        const home = rpcHomes.get('server-client-action')!;
        const lifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier(home.id));
        const mount = new AbortController();
        const value = { v: 1 as const, taskId: 'phase', expected: { revision: 'reviewed', children: 1, released: [] } };
        const run = vi.fn(async (_input: unknown) => ({ status: 'refused', reason: 'task_graph_changed' }));
        const activation = createClientActionActivation({
            pluginId, localId, accountPlacement: true, invokingUi: true, accountLifetime: lifetime,
            dangerLevel: 'destructive', confirmation: { title: 'Delete this phase?' }, surfaces: ['ui'],
            inputSchema: TriageDeleteTaskActionInputV1Schema.jsonSchema, outputSchema: TriageDeleteTaskActionResultV1Schema.jsonSchema,
            accountHandler: run,
        });
        const onHeld = vi.fn<NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiActionExecutionOptions['onHeld']>>();
        const ask = vi.fn(async ({ fingerprint }: { fingerprint: string }) => ({ status: 'approved' as const, fingerprint }));
        try {
            expect((await activation.composition.reconcile([activation.activation])).map(attempt => attempt.result))
                .toEqual([{ ok: true }]);
            const outcome = dispatchPluginSurfaceAction({
                action: { pluginId, localId }, input: value, actionRequestId: 'delete-phase', originSurface: 'ui',
                activeMountedUi: true, callerPageOrigin: { kind: 'account' }, callerPluginId: pluginId,
                callerContributionLocalId: 'entry-details', callerBinding: mountedCallerBinding({ pluginId, contributionLocalId: 'entry-details' }),
                clientAction: {}, actionAccountLifetime: lifetime, pluginUiProjection: activation.projection,
                resolveContributedAction: resolveExactClientAction(activation.action),
                hostAction: { execute: vi.fn(), context: { surface: 'ui', authority: 'present_user',
                    serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId,
                    runtimeAccountId: lifetime.scope.accountId, serverIdentityId: home.serverIdentityId } },
                requestCurrentIntent: ask, onHeld, mountedDepartureSignal: mount.signal, signal: mount.signal,
            });
            await vi.waitFor(() => expect(onHeld).toHaveBeenCalledOnce());
            expect(ask).toHaveBeenCalledWith(expect.objectContaining({ input: value }), { heldWithUndo: true });
            expect(run).not.toHaveBeenCalled();
            const [held] = onHeld.mock.calls[0]!;
            if (decision === 'Undo') held.drop();
            mount.abort();
            if (decision === 'departure') {
                held.send();
                await expect(outcome).resolves.toMatchObject({ ok: true, result: { status: 'refused', reason: 'task_graph_changed' } });
                expect(run).toHaveBeenCalledOnce();
                expect(run.mock.lastCall?.[0]).toEqual(value);
            } else {
                await expect(outcome).resolves.toMatchObject({ ok: false });
                expect(run).not.toHaveBeenCalled();
            }
        } finally { mount.abort(); await activation.composition.unload(); lifetime.retire(); }
    });

    it('saves a real Triage view once in the browser when the only own Machine is offline', async () => {
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/triage/src/manifest');
        const { TRIAGE_ADMINISTER_SAVED_VIEW_ACTION_LOCAL_ID_V1: localId, TriageAdministerSavedViewInputV1Schema } =
            await import('../../../../../../packages/plugins/triage/src/actions/savedViewsProtocol');
        const { TRIAGE_LIST_NO_FILTERS_V1 } = await import('../../../../../../packages/plugins/triage/src/projection/listWindow');
        const { administerTriageSavedView } = await import('../../../../../../packages/plugins/triage/src/actions/savedViews');
        const { TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1 } = await import('../../../../../../packages/plugins/triage/src/settings/savedViews');
        const { createTestkitAccountKv } = await import('../../../../../../packages/plugins/triage/src/settings/testkit/accountKv.test-support');
        const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const accountLifetime = clientAccountLifetime();
        const previous = getStorage().getState();
        onTestFinished(() => { accountBrowserRelay.enabled = false; getStorage().setState(previous); });
        accountBrowserRelay.enabled = true;
        await publishMachineInventoryForTest(accountLifetime.scope, [createHydratedPlainMachineFixture({
            id: 'my-offline-machine', accountId: accountLifetime.scope.accountId, machine: { active: false, activeAt: 0 },
        })]);
        const manifest = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!manifest.ok) throw new Error('Expected the shipped Triage manifest');
        const declaration = manifest.manifest.contributes.actions.find(action => action.id === localId)!;
        if (declaration.execution.target !== 'account' || !declaration.execution.invokingUi) throw new Error('Expected an Account Action the App may run itself');
        const target = declaration.execution.account;
        const entry = `react-native/${target.artifactId}/entry.cjs.bundle`;
        const catalog = createTestkitAccountKv().catalog(TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1);
        const run = vi.fn(input => administerTriageSavedView(TriageAdministerSavedViewInputV1Schema.parse(input), {
            catalog, mintViewId: () => 'saved-browser-view',
        }));
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime,
            pluginId: PLUGIN_MANIFEST.id, localId, accountActionDeclaration: declaration,
            confirmationWhen: declaration.confirmationWhen, inputSchema: declaration.inputSchema, accountHandler: run,
            artifactGraph: PluginUiArtifactsManifestEntryV2Schema.parse({ ...CLIENT_ACTION_ARTIFACT_GRAPH,
                artifactId: target.artifactId, entry, executable: { exports: [target.exportName] },
                files: CLIENT_ACTION_ARTIFACT_GRAPH.files.map(file => ({ ...file, relativePath: entry })),
            }),
        });
        await activation.composition.unload();
        try {
            expect((await activation.composition.reconcile([activation.activation])).map(attempt => attempt.result))
                .toEqual([{ ok: true }]);
            const dispatch = (input: PluginUiJsonValueV1) => dispatchPluginSurfaceAction({
                action: { pluginId: PLUGIN_MANIFEST.id, localId }, input, invocationSurface: 'ui', clientAction: {},
                pluginUiProjection: activation.projection, resolveContributedAction: resolveExactClientAction(activation.action),
                actionAccountLifetime: accountLifetime, requestCurrentIntent: async request => ({ status: 'approved', fingerprint: request.fingerprint }),
            });
            expect(await dispatch({ v: 1, kind: 'create' })).toMatchObject({ ok: false, reason: 'plugin_action_input_schema_invalid' });
            expect(run).not.toHaveBeenCalled();
            const saved = await dispatch({ v: 1, kind: 'create', expectedRevision: 'absent', label: 'Browser view',
                query: '', filters: TRIAGE_LIST_NO_FILTERS_V1, order: 'smart', smartPolicy: { v: 1, precedence: ['attention', 'activity'] },
            });
            expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true, result: { status: 'applied', views: [{ label: 'Browser view' }] } });
            expect(run).toHaveBeenCalledOnce();
        } finally { await activation.composition.unload(); }
    });

    it('invokes the separately authored public Account plugin in a browser without a Machine', async () => {
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const accountLifetime = clientAccountLifetime();
        const previous = getStorage().getState();
        accountBrowserRelay.enabled = true;
        await publishMachineInventoryForTest(accountLifetime.scope, []);
        onTestFinished(() => {
            accountBrowserRelay.enabled = false;
            getStorage().setState(previous);
        });
        const activation = createClientActionActivation({ accountPlacement: true, authoredAccount: true, localId: 'echo',
            accountLifetime, handler: async () => { throw new Error('Author implementation must be used'); } });
        await activation.composition.unload();
        try {
            const attempts = await activation.composition.reconcile([activation.activation]);
            expect({ results: attempts.map(attempt => attempt.result),
                activation: activation.activate.mock.results.map(result => result.type === 'throw' && result.value instanceof Error
                    ? { type: result.type, name: result.value.name, message: result.value.message }
                    : { type: result.type }) }, 'the real Account Artifact must commit before testing input admission')
                .toEqual({ results: [{ ok: true }], activation: [{ type: 'return' }] });
            const registration = activation.composition.read({ family: 'actions', pluginId: authoredAccountManifest.id,
                localId: 'echo', target: activation.activation.target,
                executionOrigin: activation.activation.executionOrigin, occurrenceId: activation.action.occurrenceId });
            expect({ indexed: registration !== null, accountCurrent: accountLifetime.isCurrent(),
                registrationCurrent: registration?.lifecycle.isCurrent(), signalAborted: registration?.lifecycle.signal.aborted,
                projectedRegistration: resolvePluginUiClientActionRegistration({ action: activation.action, platform: 'web' }) !== null },
            'exact current Account registration is a fixture precondition')
                .toEqual({ indexed: true, accountCurrent: true, registrationCurrent: true, signalAborted: false, projectedRegistration: true });
            daemonRpc.mockClear();
            const dispatch = (value: PluginUiJsonValueV1) => dispatchPluginSurfaceAction({
                action: { pluginId: authoredAccountManifest.id, localId: 'echo' }, input: value,
                invocationSurface: 'ui', clientAction: {}, pluginUiProjection: activation.projection,
                resolveContributedAction: resolveExactClientAction(activation.action),
            });
            expect(await dispatch({ key: 42 })).toMatchObject({
                ok: false, code: 'plugin_action_input_schema_invalid', reason: 'plugin_action_input_schema_invalid',
            });
            expect(await dispatchPluginResolvedSemanticCommand({
                projection: activation.projection, callerPluginId: authoredAccountManifest.id,
                command: { kind: 'executeAction', action: { pluginId: authoredAccountManifest.id, localId: 'echo' }, input: { key: 'public path' } },
                scopedLaunchFacts: { machineId: null, serverId: 'server-client-action', interactionEnabled: true },
                accountLifetime, scopeIsCurrent: () => accountLifetime.isCurrent(),
            })).toEqual({ ok: true, result: { key: 'public path', surface: 'ui' } });
            expect(daemonRpc).not.toHaveBeenCalled();
        } finally { await activation.composition.unload(); accountLifetime.retire(); }
    });

    it.each(['decline', 'disable', 'release-retired'] as const)('consumes admitted Account consent after %s without rechecking policy', async (decision) => {
        const storage = getStorage();
        const previous = storage.getState();
        const accountLifetime = clientAccountLifetime();
        let effects = 0;
        const activation = createClientActionActivation({ accountPlacement: true, accountLifetime, dangerLevel: 'writesRemote',
            handler: async () => { effects += 1; return { applied: true }; } });
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            const result = await dispatchPluginSurfaceAction({
                action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, input: {},
                invocationSurface: 'ui', clientAction: {}, pluginUiProjection: activation.projection,
                resolveContributedAction: resolveExactClientAction(activation.action),
                requestCurrentIntent: async ({ fingerprint }) => {
                    if (decision === 'decline') return { status: 'unavailable', code: 'plugin_action_current_intent_rejected' };
                    if (decision === 'disable') storage.setState(state => ({ ...state, settings: { ...state.settings,
                        actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: {
                            [`${CALLER_PLUGIN_ID}/actions/${activation.action.id}`]: { enabled: false },
                        } }),
                    } }));
                    else await activation.composition.unload();
                    return { status: 'approved', fingerprint };
                },
            });
            expect(result).toMatchObject({ ok: decision === 'disable' });
            expect(effects).toBe(decision === 'disable' ? 1 : 0);
        } finally { storage.setState(previous); await activation.composition.unload(); accountLifetime.retire(); }
    });

    it.each(['ui', 'agent', 'mcp', 'cli'] as const)('validates and preserves an uncertain result without a Machine on %s', async (surface) => {
        let effects = 0;
        const accountLifetime = clientAccountLifetime();
        const activation = createClientActionActivation({
            accountPlacement: true, accountLifetime, surfaces: ['ui', 'agent', 'mcp', 'cli'],
            inputSchema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false },
            handler: async (value, context) => {
                expect(context).toHaveProperty('surface', surface);
                expect(context).toHaveProperty('services.storage.account');
                expect(context).not.toHaveProperty('services.fs');
                effects += 1;
                return { kind: 'uncertain', value };
            },
        });
        await activation.composition.unload();
        try {
            await activation.composition.reconcile([activation.activation]);
            daemonRpc.mockClear();
            const dispatch = (value: PluginUiJsonValueV1) => dispatchPluginSurfaceAction({
                action: { pluginId: CALLER_PLUGIN_ID, localId: activation.action.id }, input: value,
                invocationSurface: surface, clientAction: {}, pluginUiProjection: activation.projection,
                resolveContributedAction: resolveExactClientAction(activation.action),
            });
            expect(await dispatch({ value: 1 })).toMatchObject({ ok: false });
            expect(effects).toBe(0);
            expect(await dispatch({ value: 'one write' })).toEqual({ ok: true, result: { kind: 'uncertain', value: { value: 'one write' } } });
            expect(effects).toBe(1);
            expect(daemonRpc).not.toHaveBeenCalled();
            accountLifetime.retire();
            expect(await dispatch({ value: 'retired' })).toMatchObject({ ok: false });
            expect(effects).toBe(1);
        } finally { await activation.composition.unload(); accountLifetime.retire(); }
    });
});
