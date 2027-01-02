import { machineMetadataKeysFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import {
    CALLER_PLUGIN_ID,
    CLIENT_ACTION_ARTIFACT_GRAPH,
    CLIENT_ACTION_GENERATION,
    CLIENT_ACTION_HOST_ORIGIN,
    CLIENT_ACTION_ORIGIN,
    CLIENT_ACTION_TARGET,
    COMPOSED_SURFACE,
    EMPTY_PLUGIN_UI_PROJECTION,
    PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY,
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
    createCurrentUiContextVoiceToolPort,
    createHomeGovernanceHarness,
    createPluginActionInputSelectionFactsPublication,
    createPluginReactNativeBundleCache,
    createPluginSurfaceActionHostApi,
    createPluginSurfaceActionHostApiImpl,
    createPluginSurfaceContextFixture,
    createPluginSurfaceHostApi,
    daemonRpc,
    dispatchPluginResolvedSemanticCommand,
    dispatchPluginSurfaceAction,
    dispatchPluginSurfaceActionImpl,
    executeCurrentUiContextContributedAction,
    getInstalledPluginUiClientExecutableComposition,
    getStorage,
    installHomeGovernanceBoundaries,
    loadDaemonMergedProjectionCacheEntry,
    machinePluginStructuredMessageActionExecute,
    mountedCallerBinding,
    nestedActionConfirmation,
    network,
    openerMediaPicker,
    physicalHostApiCarrier,
    publishClientActionAvailabilityFixture,
    publishManageMachine,
    readObservedDaemonMergedProjectionCacheEntry,
    readPluginAccountAvailability,
    registerCurrentUiContextActionPort,
    replacePluginAccountAvailabilityProjection,
    resolveDaemonTargetAction,
    resolveExactClientAction,
    resolveProjectedPluginUiClientExecutables,
    resolveServerProfileScopeIdForIdentifier,
    rpcHomes,
    setActiveServer,
    settleComposed,
    surfaceContext,
    useBoundPluginSurfaceController,
} from '@/dev/testkit/fixtures/pluginSurfaceActionDispatch';

import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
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
import { chooseDropdownMenuItem, dismissDropdownMenu, openDropdownMenu } from '@/dev/testkit/harness/dropdownMenuHarness';
import type { AppShellPluginUiProjectionValue } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createActionAutomationPortV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import type { ActionSettlementV1 } from '@happier-dev/protocol/actions/executor/actionSettlement';
import { projectAutomationSubjectStructuralV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { DATABASE_PLUGIN_ID_V1, DATABASE_TARGETS_FORGET_ACTION_ID_V1, databaseActionLocalIdV1,
    DatabaseTargetsForgetInputV1ProtocolSchema } from '@happier-dev/database-protocol';
import { readAutomationDatabaseSubjectV1 } from '@happier-dev/plugin-sdk/automations';
import { DatabaseConnectionTargetV1Schema } from '@happier-dev/plugin-sdk/database';
import { PluginError, definePlugin } from '@happier-dev/plugin-sdk';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import {
    buildQualifiedPluginContributionKey} from '@happier-dev/protocol/plugins/contribution-key';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import {
    ApprovalRequestV2Schema,
    type ApprovalRequest} from '@happier-dev/protocol/approvals/approvalRequestV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import {
    DaemonPluginStructuredMessageActionExecuteRequestSchema} from '@happier-dev/protocol/plugins/actions/daemonInvocationV1';
import {
    DaemonPluginStructuredMessageActionExecuteResponseSchema,
    PluginProjectionInstalledPackageV2Schema,
    PluginProjectionV2Schema,
    PluginProjectedActionV2Schema,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import {
    normalizeActionsSettingsV1} from '@happier-dev/protocol/actions/actionSettings';
import { getPluginMachineExecutionOriginRef } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import type { PluginClientApi } from '@happier-dev/plugin-sdk';
import type { PluginClientActionHandler, PluginAccountActionHandler } from '@happier-dev/plugin-sdk/actions';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { PluginUiArtifactsManifestEntryV2Schema, PluginUiJsonValueV1, PluginUiSurfaceContextV1 } from '@happier-dev/protocol/plugins/ui';
import { projectedActionToDefinition } from '@/components/appShell/currentUiContext/contributedActionDefinition';
import { createPluginUiProjectedActionResolver, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createExternalWorkItemsPluginFixture } from '@/dev/testkit/fixtures/workItemsPlugin';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { testAccountActionCustody } from '../../../../../cli/src/rpc/handlers/externalAction.testkit';

const { ComposerSnapshotV1Schema } = await import('@happier-dev/protocol/plugins/ui/composer');

const { createComposerPresentationHostHandlers, createComposerPresentationTransactionApplier,
    registerComposerPresentationTarget } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');

it.each([{ retire: true }, { retire: false }])(
    'admits the OS media picker only for a current bound opener (retire $retire)', async ({ retire }) => {
    const home = rpcHomes.get('server-client-action')!;
    const scope = { serverId: home.id, accountId: home.accountId };
    const ref = { kind: 'discussion', discussionId: 'retiring-media-opener' } as const;
    const snapshot = ComposerSnapshotV1Schema.parse({
        revision: 1, ref, text: 'opener', references: [], attachments: [], layout: 'wrap',
        capabilities: { text: true, references: true, attachments: true, submit: true },
        state: { focused: false, editable: true, submittable: true, submitting: false, running: false },
    });
    const unregister = registerComposerPresentationTarget(ref, {
        readScope: () => scope, readSnapshot: () => snapshot,
        readRevision: () => 1, replace: () => 1,
    });
    onTestFinished(unregister);
    const identity = { pluginId: 'acme.media-opener', localId: 'image' };
    const attachment: import('@/sync/domains/plugins/ui/projection').PluginUiComposerAttachmentProjection = {
        id: 'acme.media-opener/image', pluginId: identity.pluginId, identity, occurrenceId: 'media-generation',
        definition: { id: 'image', title: 'Image', icon: 'file', cardinality: 'many', valueSchema: { type: 'object' } },
        valueValidator: () => true,
    };
    const handlers = createComposerPresentationHostHandlers({
        scope, mountedComposer: ref,
        owner: { identity, occurrenceId: 'media-generation', surfaceInstanceKey: 'media-opener' },
        transactionApplier: createComposerPresentationTransactionApplier({ scope, composerAttachmentsById: { [attachment.id]: attachment } }),
        executionTarget: { serverId: home.id, machineId: 'machine-1' },
        isCurrent: () => true,
    });
    onTestFinished(handlers.dispose);
    const surface = { ...surfaceContext(), pluginId: identity.pluginId, contributionId: identity.localId };
    const api = createPluginSurfaceHostApi({ surfaceContext: surface, handlers });
    let finishCapability!: () => void;
    const capabilityReply = new Promise<void>(resolve => { finishCapability = resolve; });
    daemonRpc.mockImplementation(async (request: { method: string }) => {
        if (request.method !== RPC_METHODS.DAEMON_TRANSFER_COMPOSER_MEDIA_CAPABILITY_GET_V1) throw new Error('Unexpected media RPC');
        await capabilityReply;
        return { success: true, available: true, capability: 'composer.mediaContent.v1' };
    });
    openerMediaPicker.getDocumentAsync.mockClear();
    const pending = api.handleRequest({ version: 1, requestId: 'retiring-media', surface,
        method: 'pickComposerMedia', payload: { ref, request: { attachmentLocalId: 'image', kinds: ['image'] } } });
    await network.waitForRpcRequest(request => request.method === RPC_METHODS.DAEMON_TRANSFER_COMPOSER_MEDIA_CAPABILITY_GET_V1);
    if (retire) unregister();
    finishCapability();
    expect(await pending).toMatchObject({ code: 'unavailable' });
    expect(openerMediaPicker.getDocumentAsync).toHaveBeenCalledTimes(retire ? 0 : 1);
    unregister();
    let readsAfterSettlement = 0;
    onTestFinished(registerComposerPresentationTarget(ref, {
        readScope: () => { readsAfterSettlement += 1; return scope; }, readSnapshot: () => snapshot,
        readRevision: () => 1, replace: () => 1,
    }));
    // A settled operation must not observe later document publications.
    expect(readsAfterSettlement).toBe(0);
});

it.each(['cold', 'cold with projection replacement', 'pinned Machine mount', 'Machine Action to Account Tasks',
    'independent Machine Artifact to Account Tasks', 'unavailable', 'already settled', 'published before subscription', 'cancelled while cold'] as const)(
    'settles Tasks draft custody through the client Action and destination (%s)', async mode => {
        const { PLUGIN_MANIFEST } = await import('@happier-dev/plugins-triage/manifest');
        const { activate } = await import('@happier-dev/plugins-triage/happier-plugin-ui/triage-mounted-ui-action-native');
        const { renderSurface } = await import('@happier-dev/plugins-triage/happier-plugin-ui/triage-list-page-native');
        const { TRIAGE_TASKS_OPEN_CREATE_ACTION_LOCAL_ID_V1, TriageTaskDraftLaunchV1Schema } = await import(
            '../../../../../../packages/plugins/triage/src/actions/tasksProtocol');
        const { createPluginClientTestkit, createPluginUiTestkit, createSurfaceContextFixture } = await import('@happier-dev/plugin-sdk/testing');
        const { derivePluginUiEphemeralSharedScopeIdentity, usePluginUiEphemeralSharedScopeBinding } = await import('./pluginUiEphemeralSharedScope');
        const availability = await import('@/sync/domains/plugins/availability/projection');
        const normalized = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!normalized.ok) throw new Error('Expected the Triage manifest to ingest');
        const manifest = normalized.manifest;
        const identity = { pluginId: manifest.id, localId: TRIAGE_TASKS_OPEN_CREATE_ACTION_LOCAL_ID_V1 };
        const declaration = manifest.contributes.actions.find(action => action.id === identity.localId);
        if (declaration?.execution.target !== 'client') throw new Error('Expected the Tasks client Action');
        const client = await createPluginClientTestkit({ manifest: PLUGIN_MANIFEST, activate,
            target: { ...declaration.execution.client, platform: 'web' } });
        onTestFinished(() => client.dispose());
        const registered = client.registration('actions', identity.localId);
        if (!registered) throw new Error('Expected the Tasks handler');
        const handler = vi.fn(registered as PluginClientActionHandler);
        const lifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier(rpcHomes.get('server-client-action')!.id));
        const accountDestination = mode === 'Machine Action to Account Tasks'
            || mode === 'independent Machine Artifact to Account Tasks';
        const accountArtifact = mode === 'independent Machine Artifact to Account Tasks'
            ? { ...CLIENT_ACTION_ARTIFACT_GRAPH, digest: `sha256:${'c'.repeat(64)}` as const } : CLIENT_ACTION_ARTIFACT_GRAPH;
        const pinned = mode === 'pinned Machine mount';
        const machineProjection = pinned || accountDestination;
        const uiSlots = accountDestination ? [{
            contributionId: declaration.id, tier: 'reactNative' as const, platform: 'web' as const,
            artifactId: accountArtifact.artifactId, artifactDigest: accountArtifact.digest,
            hostUiApiRange: accountArtifact.hostUiApiRange, artifactGraph: accountArtifact,
        }] : [];
        // Use the release owner's custody for Account client projections.
        publishClientActionAvailabilityFixture(lifetime.scope, manifest);
        const accountAdmission = readPluginAccountAvailability(lifetime.scope).readCurrentAccountExecution(manifest.id);
        if (accountAdmission.kind !== 'available') throw new Error('Expected fixture Account release custody');
        const settledManifest = mode === 'cold with projection replacement'
            ? { ...manifest, version: `${manifest.version}-replacement` } : manifest;
        publishClientActionAvailabilityFixture(lifetime.scope, settledManifest);
        const settledAdmission = readPluginAccountAvailability(lifetime.scope).readCurrentAccountExecution(manifest.id);
        if (settledAdmission.kind !== 'available') throw new Error('Expected replacement Account release custody');
        clearPluginAccountAvailabilityProjection();
        const activation = createClientActionActivation({ ...identity, pluginVersion: manifest.version,
            accountPlacement: !machineProjection, accountClient: true,
            ...(machineProjection ? {} : { occurrenceId: accountAdmission.custodyId }),
            accountLifetime: lifetime, accountAvailabilityStartsCold: true, handler, inputSchema: declaration.inputSchema });
        const settledHandler = vi.fn(registered as PluginClientActionHandler);
        const replacement = mode === 'cold with projection replacement'
            ? createClientActionActivation({ ...identity, pluginVersion: settledManifest.version,
                accountPlacement: true, accountClient: true,
                accountLifetime: lifetime, accountAvailabilityStartsCold: true, handler: settledHandler,
                inputSchema: declaration.inputSchema, occurrenceId: settledAdmission.custodyId })
            : activation;
        const memory = new AbortController();
        onTestFinished(() => memory.abort());
        const open = vi.fn<import('./openPluginSurface').PluginSurfaceOpenHandler>(async () => ({ ok: true }));
        clearPluginAccountAvailabilityProjection();
        onTestFinished(clearPluginAccountAvailabilityProjection);
        const owner = readPluginAccountAvailability(lifetime.scope);
        expect(owner.readCurrentAccountExecution(manifest.id)).toMatchObject({ code: 'account_availability_not_loaded' });
        if (mode === 'already settled' || accountDestination) {
            publishClientActionAvailabilityFixture(lifetime.scope, manifest, true, uiSlots);
        }
        const subscribed = createDeferred<void>();
        let waits = 0;
        let releases = 0;
        const spy = vi.spyOn(availability, 'readPluginAccountAvailability').mockImplementation(scope => {
            const reader = readPluginAccountAvailability(scope);
            return { ...reader, subscribe(listener, pluginId) {
                if (pluginId !== manifest.id) return reader.subscribe(listener, pluginId);
                if (mode === 'published before subscription') publishClientActionAvailabilityFixture(lifetime.scope, manifest);
                const unsubscribe = reader.subscribe(listener, pluginId);
                waits++;
                subscribed.resolve();
                return () => { releases++; unsubscribe(); };
            } };
        });
        onTestFinished(() => spy.mockRestore());
        await activation.composition.unload();
        onTestFinished(() => activation.composition.unload());
        expect((await activation.composition.reconcile([activation.activation])).map(attempt => attempt.result)).toEqual([{ ok: true }]);
        let publication = activation;
        const dispatch = (expectedOccurrence = pinned ? activation.action.occurrenceId : undefined) => dispatchPluginSurfaceAction({
            action: identity, input: { title: 'Finding from Review', originReview: { reviewId: 'cold-review', findingIds: ['selected-finding'] } },
            signal: memory.signal, invocationSurface: 'ui', clientAction: { openSurface: open },
            actionAccountLifetime: lifetime, pluginUiProjection: publication.projection,
            resolveContributedAction: candidate => resolveExactClientAction(publication.action)(candidate),
            ...(expectedOccurrence ? { expectedContributorOccurrenceId: expectedOccurrence } : {}),
            ...(pinned ? { contributedAction: { machineId: getPluginMachineExecutionOriginRef(activation.activation.executionOrigin!).machineId,
                    serverId: lifetime.scope.serverId, accountLifetime: lifetime } } : {}),
        });
        const invocation = dispatch();
        if (mode === 'cancelled while cold') {
            await expect(Promise.race([invocation, subscribed.promise])).resolves.toBeUndefined();
            memory.abort();
            expect(await invocation).toMatchObject({ ok: false });
            expect(handler).not.toHaveBeenCalled();
            expect(open).not.toHaveBeenCalled();
            expect(waits).toBe(1);
            expect(releases).toBe(1);
            return;
        }
        // On the old dispatch, the synchronous custody snapshot lets the Action finish before
        // Account publication. With the fix, publication releases the one scoped subscription.
        const enabled = mode !== 'unavailable';
        if (mode === 'cold' || mode === 'cold with projection replacement' || mode === 'unavailable' || pinned) {
            await Promise.race([invocation, subscribed.promise]);
            if (replacement !== activation) {
                expect((await activation.composition.reconcile([replacement.activation])).map(attempt => attempt.result)).toEqual([{ ok: true }]);
                publication = replacement;
            }
            publishClientActionAvailabilityFixture(lifetime.scope, settledManifest, enabled, uiSlots);
        }
        const outcome = await invocation;
        const admission = owner.readCurrentAccountExecution(manifest.id);
        if (!enabled) {
            expect(admission.kind).toBe('unavailable');
            if (admission.kind !== 'unavailable') throw new Error('Expected unavailable Account custody');
            expect(outcome).toMatchObject({ ok: false, code: 'unavailable', reason: admission.code });
            expect(handler).not.toHaveBeenCalled();
            expect(open).not.toHaveBeenCalled();
        } else {
            expect(outcome).toEqual({ ok: true, result: { status: 'applied' } });
            if (replacement !== activation) {
                expect(handler).not.toHaveBeenCalled();
                expect(settledHandler).toHaveBeenCalledTimes(1);
                expect(await dispatch(activation.action.occurrenceId)).toMatchObject({
                    ok: false, code: 'stale_surface', reason: 'plugin_action_generation_retired', actionHandlerInvocation: 'notStarted',
                });
                expect(settledHandler).toHaveBeenCalledTimes(1);
            }
            if (admission.kind !== 'available') throw new Error('Expected Account custody after publication');
            expect(open.mock.calls[0]?.[0].destination).toEqual({ pluginId: manifest.id, localId: 'tasks' });
            const launch = TriageTaskDraftLaunchV1Schema.parse(open.mock.calls[0]?.[0].input);
            const fixture = await createPluginUiTestkit({
                identity: { instanceId: 'tasks-from-review', mountNonce: 'launch' },
                authorPlugin: { id: manifest.id, version: settledManifest.version },
                surface: null,
                surfaceContext: createSurfaceContextFixture({ mount: { kind: 'destination',
                    destination: { pluginId: manifest.id, localId: 'tasks' }, container: 'appPage' } }),
                // The destination itself mounts below through the UI testkit's native renderer.
                adapter: { mount: async () => ({
                    snapshot: async () => ({ revision: 0, nodes: [] }),
                    update: async () => {}, invoke: async () => {}, dispose: async () => {},
                }) },
                handlers: { executeAction: () => { throw new Error('Account transport unavailable'); } },
            });
            onTestFinished(() => fixture.dispose());
            function Tasks({ account }: Readonly<{ account: ActiveServerAccountScopeLifetime }>) {
                const machineMount = mode === 'pinned Machine mount';
                const destinationAdmission = readPluginAccountAvailability(account.scope).readCurrentAccountExecution(manifest.id);
                const scopeIdentity = derivePluginUiEphemeralSharedScopeIdentity({
                    accountLifetime: account, pluginId: manifest.id,
                    occurrenceId: machineMount ? activation.action.occurrenceId : admission.custodyId,
                    ...(machineMount ? { executionOrigin: activation.activation.executionOrigin } : {}),
                    artifactDigest: `sha256:${'b'.repeat(64)}`,
                }, machineMount ? undefined : { admission: destinationAdmission, pluginVersion: settledManifest.version });
                const shared = usePluginUiEphemeralSharedScopeBinding({ ...scopeIdentity, mountLifetime: account });
                const node = renderSurface({ ...fixture.context, launchInput: launch });
                if (!React.isValidElement(node)) throw new Error('Expected a Tasks surface');
                return React.cloneElement(node as React.ReactElement<{ ephemeralSharedScope: typeof shared }>, { ephemeralSharedScope: shared });
            }
            const mounted = await renderScreen(React.createElement(Tasks, { account: lifetime }));
            try {
                expect(mounted.getTextContent()).toContain('Where does it belong?');
                expect(mounted.getTextContent()).toContain('From Review');
                if (accountDestination) expect(mounted.getTextContent()).not.toContain('This task draft is no longer available');
            } finally {
                await mounted.unmount();
            }
            if (accountDestination) {
                const other = clientAccountLifetime(lifetime.scope.serverId, 'second-account');
                publishClientActionAvailabilityFixture(other.scope, settledManifest, enabled, uiSlots);
                expect(readPluginAccountAvailability(other.scope).readCurrentAccountExecution(manifest.id))
                    .toMatchObject({ kind: 'available', custodyId: admission.custodyId });
                const isolated = await renderScreen(React.createElement(Tasks, { account: other }));
                try {
                    expect(isolated.getTextContent()).toContain('This task draft is no longer available');
                    expect(isolated.getTextContent()).not.toContain('From Review');
                    expect(isolated.findAll(node => node.props.testID === 'triage-shell-list-region').length).toBeGreaterThan(0);
                } finally {
                    await isolated.unmount();
                }
            }
            if (!machineProjection) {
                expect(await dispatch()).toEqual({ ok: true, result: { status: 'applied' } });
                expect(open).toHaveBeenCalledTimes(2);
            }
        }
        expect(waits).toBe(machineProjection || mode === 'already settled' ? 0 : 1);
        expect(releases).toBe(waits);
    },
);

it.each([
    ['A read-only login', 'confirm', 'collection_contract_inconsistent'],
    ['My own login', 'confirm', 'account_mode_mismatch'],
    ['Stop sharing', 'confirm', 'collection_contract_inconsistent'],
    ['Stop sharing', 'own computer', 'collection_contract_inconsistent'],
    ['A read-only login', 'changed input', 'approval_stale'],
    ['A read-only login', 'decline', 'plugin_action_current_intent_rejected'],
    ['A read-only login', 'bare press', 'approval_canceled'],
] as const)(
    'settles a guest Workbench press through the Account action path: %s (%s)',
    async (choice, decision, errorCode) => {
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/database-workbench/src/manifest');
        const { activate } = await import('../../../../../../packages/plugins/database-workbench/src/accountRuntime');
        const ids = await import('../../../../../../packages/plugins/database-workbench/src/actionIdsDatabaseConnections');
        const { WORKBENCH_PAGE_VIEW_ID } = await import('../../../../../../packages/plugins/database-workbench/src/ui/surface/views');
        const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { createMachineMetadataFixture, createPlainMachineRowFixture, createPlainSharedMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
        const { createMountedPluginUiPresentationHost } = await import('./mountedPluginUiPresentationHost');
        const { PluginUiProvider } = await import('@happier-dev/plugin-ui/advanced');
        const { Action } = await import('@happier-dev/plugin-ui');
        const { databaseConnections, DatabaseConnectionV1Schema } = await import('../../../../../../packages/plugins/database-workbench/src/connectionRecords');
        const { ONE_TIME_CONNECTION_AGENT_ACCESS } = await import('../../../../../../packages/plugins/database-workbench/src/targetIdentity');
        const { normalizePluginAccountCollectionContractV1, PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1 } = await import('@happier-dev/protocol/plugins/data/collectionsV1');
        const { encodePluginCollectionLogicalValueV1 } = await import('@happier-dev/protocol/plugins/data/collectionLogicalCodecV1');
        const { PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1 } = await import('@happier-dev/protocol/plugins/data/collectionSharingV1');
        const { sealOwnResourceDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
        const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { recordAccountStoredContentServerRequirements } = await import('@/sync/http/accountStoredContentCompatibility');
        const { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } = await import('@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1');
        const secret = new Uint8Array(32).fill(18);
        const accountId = 'test-account';
        const serverIdentityId = 'srv_pressshare_guest';
        const machineId = 'pressshare-guest-machine';
        const home = await network.addHome('https://pressshare-guest.test', accountId, {
            serverIdentityId, encryptionMode: 'e2ee',
            credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }),
                secret: Buffer.from(secret).toString('base64url') },
        });
        const compatibility = { v: 1, minimumProtocolVersion: 2,
            currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION.protocolVersion,
            declarationTransport: 'http-header-and-socket-auth-v1' } as const;
        const features = createRootLayoutFeaturesResponse({ capabilities: {
            serverIdentity: { serverIdentityId }, accountStoredContentCompatibility: compatibility,
        } });
        const readFeatures = (path: string) => path === '/v1/features' || path === '/v1/features/authenticated' ? Response.json(features) : null;
        network.setHttpResponder(async (url, init) => {
            const path = new URL(String(url)).pathname;
            return readFeatures(path) ?? createEmptyAccountBootstrapHttpResponse(path, init);
        });
        onTestFinished(() => recordAccountStoredContentServerRequirements({ serverUrl: home.serverUrl, requirements: undefined }));
        await setActiveServer({ serverId: home.id });
        const account = await captureLazyActionAccountContext(home.id);
        const lifetime = account.accountLifetime;
        onTestFinished(account.dispose);
        const machine = decision === 'own computer'
            ? createPlainMachineRowFixture({ id: machineId, accountId })
            : createPlainSharedMachineRowFixture({ id: machineId, custodianAccountId: 'pressshare-custodian', role: 'use' });
        await publishMachineInventoryForTest(lifetime.scope, [{ ...machine, metadata: createMachineMetadataFixture({ displayName: 'Owner laptop' }) }]);

        const pluginId = PLUGIN_MANIFEST.id;
        const localId = choice === 'A read-only login' ? ids.DATABASE_CONNECTION_SHARE_READ_ONLY_IN_APP_ACTION_LOCAL_ID_V1
            : choice === 'My own login' ? ids.DATABASE_CONNECTION_SHARE_LOGIN_IN_APP_ACTION_LOCAL_ID_V1
                : ids.DATABASE_CONNECTION_UNSHARE_IN_APP_ACTION_LOCAL_ID_V1;
        const target = { ownerAccountId: accountId, connectionId: 'guest-connection' };
        const audience = { teamGrants: ['pressshare-team'] };
        const input: PluginUiJsonValueV1 = choice === 'A read-only login' ? { target, machineId, audience }
            : choice === 'My own login' ? { target, id: ids.DATABASE_CONNECTION_SHARED_SECRET_ID, purpose: ids.DATABASE_CONNECTION_SHARED_SECRET_PURPOSE, audience }
                : { target, machineId };

        const normalized = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!normalized.ok) throw new Error('Expected the Workbench manifest');
        const contribution = normalized.manifest.contributes.accountCollections.find(row => row.id === databaseConnections.id);
        if (!contribution) throw new Error('Expected the Workbench connection Collection');
        const contract = normalizePluginAccountCollectionContractV1({ pluginId, contribution });
        const collectionRef = { pluginId, collectionId: contract.collectionId, schemaVersion: contract.schemaVersion,
            contractDigest: contract.contractDigest };
        publishClientActionAvailabilityFixture(lifetime.scope, normalized.manifest, true, [], [collectionRef]);
        onTestFinished(() => clearPluginAccountAvailabilityProjection(lifetime.scope));
        const selected = readPluginAccountAvailability(lifetime.scope).readCurrentAccountExecution(pluginId);
        if (selected.kind !== 'available') throw new Error('Expected Workbench Account execution');
        const artifactGraph = PluginUiArtifactsManifestEntryV2Schema.parse({
            ...CLIENT_ACTION_ARTIFACT_GRAPH, artifactId: 'database-account-runtime', executable: { exports: ['activate'] },
            entry: 'react-native/database-account-runtime/entry.cjs.bundle',
            files: CLIENT_ACTION_ARTIFACT_GRAPH.files.map(file => ({ ...file, relativePath: 'react-native/database-account-runtime/entry.cjs.bundle' })),
        });
        const runtime = createClientActionActivation({ pluginId, localId, accountPlacement: true, personOnly: true,
            accountLifetime: lifetime, accountManifest: PLUGIN_MANIFEST, artifactGraph,
            occurrenceId: selected.custodyId, accountActivate: activate, accountSourceCustody: selected.sourceCustody });
        onTestFinished(() => runtime.composition.unload());
        expect((await runtime.composition.reconcile([runtime.activation])).map(attempt => attempt.result)).toEqual([{ ok: true }]);
        onTestFinished(publishCommittedAppShellPluginUiProjection(() => runtime.projection));
        const resourceId = 'pressshare-personal-login';
        const ref = formatSharedSavedSecretRefV1(resourceId);
        const value = DatabaseConnectionV1Schema.parse({ ...target, label: 'Guest database', engine: 'postgres',
            placement: 'machine', originScope: { kind: 'machine', ...lifetime.scope },
            originMachine: { machineId, installationId: machine.installationId }, savedSecretRef: ref,
            agentAccess: ONE_TIME_CONNECTION_AGENT_ACCESS });
        const rowKey = new Uint8Array(32).fill(25);
        const encoded = encodePluginCollectionLogicalValueV1({ writePolicy: null, contract,
            isValidLogicalValue: candidate => DatabaseConnectionV1Schema.safeParse(candidate).success, value,
            encryptionMode: 'e2ee', material: { type: 'legacy', secret }, resourceDataKey: rowKey, ownerAccountId: accountId,
            randomBytes: length => new Uint8Array(length).fill(31) });
        if (encoded.status !== 'encoded') throw new Error(encoded.reason);
        const encryptedDataKey = Buffer.from(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'collection', dataKey: rowKey,
            contentRoot: deriveAccountContentRootV2(secret), randomBytes: length => new Uint8Array(length).fill(37) })).toString('base64');
        const collectionReads: string[] = [];
        const secretReads: string[] = [];
        if (choice === 'My own login') {
            const { applyTeamProjection, resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
            const { teamSummaryFixture } = await import('@/dev/testkit/fixtures/teamFixtures');
            const teamId = audience.teamGrants[0]!;
            applyTeamProjection({ scope: lifetime.scope, address: { serverId: lifetime.scope.serverId, teamId },
                team: teamSummaryFixture({ id: teamId, name: 'Design team' }), observedAt: Date.now() });
            onTestFinished(resetTeamsSnapshotsForTests);
        }
        network.setHttpResponder(async (url, init) => {
            const route = new URL(String(url));
            if (route.pathname === PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1) {
                return Response.json({ access: 'writable', contract });
            }
            if (route.pathname === '/v1/session-access/principals/resolve') {
                // A Team this App already shows needs no answer from here: the question opens all the same.
                if (choice === 'My own login') return await new Promise<never>(() => {});
                return Response.json({ v: 1, principals: [{ kind: 'team', teamId: audience.teamGrants[0], name: 'Design team' }] });
            }
            if (route.pathname === '/v1/plugins/data/get') {
                collectionReads.push(String(init?.body));
                if (choice !== 'My own login') {
                    return Response.json({ error: 'collection_contract_inconsistent' }, { status: 409 });
                }
                return Response.json({ row: { rowId: target.connectionId, revision: 1,
                    content: encoded.content, projection: encoded.projection, encryptedDataKey }, absenceEpoch: 0 });
            }
            if (route.pathname === PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1.grants) {
                return Response.json({ pluginId, collectionId: contract.collectionId, ownerAccountId: accountId, rowId: target.connectionId, access: 'owner', grants: [] });
            }
            if (route.pathname === '/v1/account/saved-secrets/resources/materials') {
                const id = route.searchParams.get('resourceId') ?? route.searchParams.get('resourceIds') ?? '';
                secretReads.push(id);
                if (id !== resourceId) return Response.json({ error: 'account_mode_mismatch' }, { status: 409 });
                return Response.json({ resources: [{
                    resourceId, encryptionMode: 'plain', recipientEnvelope: null,
                    storedContent: { t: 'plain', v: { v: 1, name: 'Guest database login', kind: 'other',
                        value: 'postgresql://writer:synthetic@database.test/guest' } },
                    entry: { ref, source: 'shared_resource', relationship: 'owner', ownerAccountId: accountId, encryptionMode: 'plain',
                        name: 'Guest database login', kind: 'other', revision: 1, materialStatus: 'ready',
                        audience: { accounts: [], teams: [], groups: [] },
                        capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
                }] });
            }
            return readFeatures(route.pathname) ?? createEmptyAccountBootstrapHttpResponse(route.pathname, init);
        });
        const executionOrigin = { serverIdentityId,
            materializationRef: { pluginId, machineId, materializationId: 'pressshare-mounted-page' } };
        const resolveContributedAction = createPluginUiProjectedActionResolver(runtime.projection.actionsById);
        const hook = await renderHook(() => useBoundPluginSurfaceController({ facts: {
            pluginId, contributionId: WORKBENCH_PAGE_VIEW_ID, surfaceId: 'guest-workbench',
            placement: 'appSurface', platform: 'web', channel: 'internal', rendererKind: 'reactNative',
            machineId, serverId: home.id, occurrenceId: 'pressshare-mounted-page', executionOrigin,
            accountLifetime: lifetime, interactionEnabled: true, daemonInteractionEnabled: true,
            pluginUiProjection: runtime.projection, resolveContributedAction,
            actionInputSelectionFactsKey: createPluginActionInputSelectionFactsPublication().publish({ targetPluginId: pluginId }),
        } }));
        const controller = hook.getCurrent();
        if (!controller.actionControls) throw new Error('Expected the mounted Workbench controls');
        const surface = createPluginSurfaceContextFixture({ accountEncryptionMode: 'e2ee', accountScope: lifetime.scope,
            mount: { kind: 'destination', destination: { pluginId, localId: WORKBENCH_PAGE_VIEW_ID }, container: 'appPage' }, target: { kind: 'app' } });
        const facade = createCanonicalPluginReactNativeHostApiAdapter({ surface, requestSurface: controller.surfaceContext,
            requestIdPrefix: 'pressshare', installedMethods: controller.hostApi.admissionMethods, handleRequest: controller.hostApi.handleRequest });
        onTestFinished(facade.retire);
        const onSettled = vi.fn();
        const confirm = vi.fn((approve: () => void, cancel: () => void, _dialog: string) =>
            decision === 'decline' ? cancel() : approve());
        nestedActionConfirmation.onShow = confirm;
        onTestFinished(() => { nestedActionConfirmation.onShow = null; });
        const screen = await renderScreen(React.createElement(PluginUiProvider, { hostApi: facade.api, context: surface,
            presentationHost: createMountedPluginUiPresentationHost(undefined, { actionControls: controller.actionControls }),
        }, React.createElement(Action.Control, { action: { pluginId, localId }, title: choice,
            reviewedInput: decision === 'bare press' ? undefined : decision === 'changed input'
                ? { ...input, target: { ...target, connectionId: 'earlier-connection' } } : input,
            controller: { prepare: () => ({ input }), onSettled } })));
        await vi.waitFor(() => expect(controller.actionControls!.getSnapshot()).toHaveLength(1));
        recordAccountStoredContentServerRequirements({ serverUrl: home.serverUrl, requirements: compatibility });
        await screen.pressByTestIdAsync(`plugin-surface-action-control:${controller.actionControls.getSnapshot()[0]!.id}`);
        await vi.waitFor(() => expect(onSettled).toHaveBeenCalledOnce());
        const wasAdmitted = decision === 'confirm' || decision === 'own computer';
        expect(onSettled.mock.calls[0]?.[0]).toMatchObject({ ok: false, errorCode });
        expect(confirm).toHaveBeenCalledTimes(decision === 'confirm' || decision === 'decline' ? 1 : 0);
        if (decision === 'confirm') {
            const dialog = confirm.mock.calls[0]![2];
            if (choice !== 'Stop sharing') expect(dialog).toContain('Team: Design team');
            if (choice !== 'My own login') expect(dialog).toContain('Computer: Owner laptop');
            for (const id of [audience.teamGrants[0]!, machineId]) expect(dialog).not.toContain(id);
        }
        expect(collectionReads).toEqual(wasAdmitted ? [expect.stringContaining(target.connectionId)] : []);
        if (choice === 'My own login') {
            // Reviewed sharing looks up its own candidate before it opens the person's private login.
            expect(secretReads).toHaveLength(1);
            expect(secretReads[0]).not.toBe(resourceId);
        } else {
            expect(secretReads).toEqual([]);
        }
    },
);

it('reuses the verified Workbench Action page during a signed invoke', async () => {
    const { DATABASE_ROWS_READ_ACTION_ID_V1 } = await import('@happier-dev/database-protocol');
    const { buildDeferredDaemonProjectionSections, daemonProjectionPluginSectionId,
        DaemonContributionRegistryProjectionDescribeRequestSchema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
    const { DatabaseRowsReadInputV1Schema } = await import('@happier-dev/plugin-sdk/database');
    const { ActionInvokeInputSchema } = await import('@happier-dev/protocol/actions/actionInvokeInput');
    const { socketRpcCodec } = await import('@happier-dev/sync-client');
    const { Encryption } = await import('@/sync/encryption/encryption');
    const { MachineEncryption } = await import('@/sync/encryption/machineEncryption');
    const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const { createMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');

    const secret = new Uint8Array(32).fill(18);
    const encryption = await Encryption.create(secret);
    const accountId = 'test-account';
    const serverIdentityId = 'srv_workbench_signed';
    const home = await network.addHome('https://workbench-signed.test', accountId, {
        serverIdentityId, encryptionMode: 'e2ee',
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: Buffer.from(secret).toString('base64url') },
    });
    await setActiveServer({ serverId: home.id });
    const machineId = 'workbench-signed-machine';
    const installationId = 'workbench-signed-installation';
    await encryption.initializeMachines(new Map([[machineId, null]]));
    const daemonCipher = encryption.getMachineEncryption(machineId);
    if (!daemonCipher) throw new Error('Missing the daemon cipher');
    const content = { mode: 'e2ee' as const, cipher: daemonCipher };
    const decrypt = vi.spyOn(MachineEncryption.prototype, 'decryptRaw');
    onTestFinished(() => decrypt.mockRestore());

    const action = { pluginId: DATABASE_PLUGIN_ID_V1, localId: databaseActionLocalIdV1(DATABASE_ROWS_READ_ACTION_ID_V1) };
    const occurrenceId = 'database:current';
    const unrelated = { pluginId: 'acme.unrelated', localId: 'read' };
    const projection = buildDeferredDaemonProjectionSections({ protocolVersion: 1, projectionDigest: 'e'.repeat(64),
        projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1, actionsById: {
            [buildQualifiedPluginContributionKey(action)]: { ...resolveDaemonTargetAction(action), occurrenceId,
                scopes: ['global'], readOnly: true, executionOrigin: { serverIdentityId,
                    materializationRef: { pluginId: action.pluginId, machineId, materializationId: 'workbench-materialization' } } },
            [buildQualifiedPluginContributionKey(unrelated)]: resolveDaemonTargetAction(unrelated),
        } }),
    });
    const effects: unknown[] = [];
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: home.serverUrl,
        serverIdentityId, machineId, installationId, accountId, actionId: 'action.invoke', tokenEpoch: 0, encryption,
        execute(input, context) {
            expect(context.invocation.caller).toEqual({ kind: 'host' });
            effects.push(ActionInvokeInputSchema.parse(input));
            return { rows: [] };
        },
    });
    accountBrowserRelay.enabled = true;
    onTestFinished(() => { accountBrowserRelay.enabled = false; });
    network.setHttpResponder(async (url, init) => {
        const request = new URL(String(url));
        return await boundary.handle(request, init) ?? createEmptyAccountBootstrapHttpResponse(request.pathname, init);
    });
    await publishMachineInventoryForTest({ serverId: home.id, accountId }, [createMachineFixture({
        id: machineId, storageMode: 'e2ee', dataEncryptionKey: boundary.machine.dataEncryptionKey,
        access: boundary.machine.access, installationId, activeAt: Date.now(),
        metadata: createMachineMetadataFixture(machineMetadataKeysFixture(boundary.machine.installationMlDsa65PublicKey!)),
        installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey,
    })]);
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const account = await captureLazyActionAccountContext(home.id);
    onTestFinished(account.dispose);
    const lifetime = account.accountLifetime;
    network.setRpcAckResponder(async request => {
        if (typeof request.payload !== 'string') throw new Error('Expected encrypted Machine request');
        const decoded = await socketRpcCodec.decodeRequestParams(content, request.payload, machineId + ':' + request.method);
        let reply: unknown;
        switch (request.method) {
            case RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE: {
                const { sectionRead } = DaemonContributionRegistryProjectionDescribeRequestSchema.parse(decoded.params);
                reply = sectionRead ? projection.read(sectionRead.digest, sectionRead.offset, sectionRead.includeDigests) : projection.manifest;
                break;
            }
            case RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ:
                reply = { ok: true, inputSchema: { type: 'object' }, outputSchema: { type: 'object' } };
                break;
            default: throw new Error('Unexpected Machine RPC ' + request.method);
        }
        return { ok: true, result: await socketRpcCodec.encodeResponse(content, reply, decoded.callId) };
    });
    const section = daemonProjectionPluginSectionId('actionsById', action.pluginId);
    const demand = { machineId, serverId: home.id, accountLifetime: lifetime };
    expect(await loadDaemonMergedProjectionCacheEntry({ ...demand, sections: [section] })).toMatchObject({ kind: 'ready' });
    expect(readObservedDaemonMergedProjectionCacheEntry({ ...demand, sections: ['actionsById'] })).toBeNull();

    const execute = createFrontDoorActionExecute(createDefaultActionExecutor({
        presentUserActionConfirmation: async () => true,
    }));
    const input = DatabaseRowsReadInputV1Schema.parse({
        operation: 'rows.read',
        target: { kind: 'connection', ownerAccountId: accountId, connectionId: 'orders-connection' },
        subscriptionId: 'workbench-live', relation: { schema: 'public', name: 'orders' },
        columns: ['id', 'customer_id', 'status', 'total_cents', 'notes'],
        order: [{ column: 'id', direction: 'asc' }], page: { rows: 50 },
    });
    const packetStart = network.requests.length;
    const httpStart = network.httpRequests.length;
    decrypt.mockClear();
    const result = await execute.confirmed('action.invoke', { action, input }, { surface: 'ui', authority: 'present_user',
        actionCaller: { kind: 'host' }, serverId: home.id, expectedAccountId: accountId, serverIdentityId,
        externalActionTarget: { kind: 'machine', machineId }, actionRequestId: 'workbench-signed-rows' });
    expect(result, JSON.stringify(network.httpRequests.slice(httpStart).map(request => [request.method, new URL(request.url).pathname])))
        .toEqual({ ok: true, result: { rows: [] } });
    expect(effects).toEqual([expect.objectContaining({ action, input, expectedContributorOccurrenceId: occurrenceId })]);
    const requests = network.requests.slice(packetStart);
    const describes = requests.filter(request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
    // Schemas have separate admission. Each encrypted request and reply opens once.
    const schemaReads = requests.filter(request => request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ);
    expect({ describes: describes.length, projectionDecrypts: decrypt.mock.calls.length - 2 * schemaReads.length })
        .toEqual({ describes: 0, projectionDecrypts: 0 });
});

it.each(['own active mount', 'foreign mount', 'inactive mount'] as const)(
    'carries the mounted Machine Action effect from a plugin page in front (%s)', async mount => {
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const home = rpcHomes.get('server-client-action')!;
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(home.id);
        onTestFinished(() => account.dispose());
        const lifetime = account.accountLifetime;
        const machineId = 'mounted-artifact-machine';
        const installationId = 'mounted-artifact-installation';
        const identity = { pluginId: CALLER_PLUGIN_ID, localId: 'save-work' };
        const declaration = { ...resolveDaemonTargetAction(identity), scopes: ['global'] as const,
            dangerLevel: 'writesRemote' as const, confirmationWhen: { presentUserUi: false } };
        const caller = mountedCallerBinding({ machineId,
            pluginId: mount === 'foreign mount' ? 'example.other-plugin' : identity.pluginId });
        const mountedBinding = { ...caller, sourceCustody: TARGET_SOURCE_CUSTODY };
        const response = { saved: true };
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: home.serverUrl,
            serverIdentityId: 'srv_client_action', accountId: lifetime.scope.accountId, machineId, installationId,
            actionId: 'action.invoke', tokenEpoch: 0,
            execute(input, context) {
                expect(input).toMatchObject({ action: identity, expectedContributorOccurrenceId: declaration.occurrenceId });
                expect(context.pluginInvocation).toEqual({ kind: 'mountedPluginSurface', mountedBinding });
                expect(context.invocation).toMatchObject({ authority: 'account_automation', mountedHostedUiAction: true,
                    presentUserConfirmation: { actionId: 'action.invoke', requestId: 'mounted-artifact-save',
                        target: { kind: 'machine', machineId } } });
                return response;
            },
        });
        accountBrowserRelay.enabled = true;
        onTestFinished(() => { accountBrowserRelay.enabled = false; });
        network.setHttpResponder(async (url, init) => {
            const request = new URL(String(url));
            return await boundary.handle(request, init) ?? createEmptyAccountBootstrapHttpResponse(request.pathname, init);
        });
        await publishMachineInventoryForTest(lifetime.scope, [createHydratedPlainMachineFixture({
            id: machineId, accountId: lifetime.scope.accountId, machine: {
                activeAt: Date.now(), access: boundary.machine.access, installationId,
                installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey,
            },
        })]);
        daemonRpc.mockImplementation(async request => {
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
                return { ok: true, inputSchema: { type: 'object' }, outputSchema: { type: 'object' } };
            }
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
                return { ok: true, result: { saved: false } };
            }
            throw new Error('Unexpected Machine RPC ' + request.method);
        });
        const outcome = await dispatchPluginSurfaceAction({ action: identity, input: {}, actionRequestId: 'mounted-artifact-save',
            ...(mount === 'inactive mount' ? {} : { activeMountedUi: true }),
            callerPluginId: caller.pluginId, callerContributionLocalId: caller.contributionLocalId, callerBinding: mountedBinding,
            callerPageOrigin: { kind: 'machine', machineId },
            actionAccountLifetime: lifetime, contributedAction: { machineId, serverId: home.id, accountLifetime: lifetime },
            resolveContributedAction: () => declaration,
            requestCurrentIntent: async ({ fingerprint }) => ({ status: 'approved', fingerprint }),
        });
        expect(outcome).toEqual({ ok: true, result: { saved: mount !== 'inactive mount' } });
    });

it.each(['its computer answers', 'its computer is away', 'the issue changed meanwhile'] as const)(
    'asks and runs a write whose listed row has no occurrence yet with the one its computer declares (%s)', async state => {
        const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const home = rpcHomes.get('server-client-action')!;
        const lifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier(home.id));
        const machineId = 'issue-tracker-machine';
        const identity = { pluginId: 'example.tracker', localId: 'issue/close' };
        const declaration = PluginProjectedActionV2Schema.parse({ ...resolveDaemonTargetAction(identity), scopes: ['global'],
            dangerLevel: 'writesRemote', confirmation: { title: 'Close this issue?' }, confirmationWhen: { presentUserUi: true } });
        // Until the App has bound the row to this Machine's running plugin, the row names no occurrence.
        const listed = { ...declaration, occurrenceId: undefined, hostSupplies: [] } as unknown as typeof declaration;
        await publishMachineInventoryForTest(lifetime.scope, [createHydratedPlainMachineFixture({
            id: machineId, accountId: lifetime.scope.accountId, machine: { activeAt: Date.now() } })]);
        const writes: unknown[] = [];
        daemonRpc.mockImplementation(async request => {
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                if (state === 'its computer is away') throw Object.assign(new Error('offline'), { code: 'MACHINE_RPC_TIMEOUT' });
                return { protocolVersion: 1, projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {},
                    actionsById: { [buildQualifiedPluginContributionKey(identity)]: declaration } }) };
            }
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
                expect(request.payload).toMatchObject({ expectedOccurrenceId: declaration.occurrenceId });
                return { ok: true, inputSchema: { type: 'object' } };
            }
            throw new Error('Unexpected Machine RPC ' + request.method);
        });
        const asked: unknown[] = [];
        // What the person saw and pressed goes out as it was; only the plugin's own occurrence is read fresh.
        const pressed = { issue: 41, expectedVersion: 3 };
        const answer = state === 'the issue changed meanwhile' ? { kind: 'refused', reason: 'state_changed' } : { closed: true };
        const outcome = await dispatchPluginSurfaceAction({ action: identity, input: pressed, actionRequestId: 'close-41',
            actionAccountLifetime: lifetime, contributedAction: { machineId, serverId: home.id, accountLifetime: lifetime,
                execute: async (_machineId, request) => { writes.push([request.expectedContributorOccurrenceId, request.input]); return { supported: true, result: { ok: true, result: answer } }; } },
            resolveContributedAction: () => listed,
            requestCurrentIntent: async ({ action, fingerprint }) => { asked.push(action.occurrenceId); return { status: 'approved', fingerprint }; },
        });
        if (state !== 'its computer is away') {
            expect(outcome).toEqual({ ok: true, result: answer });
            expect(asked).toEqual([declaration.occurrenceId]);
            expect(writes).toEqual([[declaration.occurrenceId, pressed]]);
        } else {
            expect(outcome).toMatchObject({ ok: false, reason: 'plugin_surface_action_projection_unavailable', actionHandlerInvocation: 'notStarted' });
            expect({ asked, writes }).toEqual({ asked: [], writes: [] });
        }
    });

it.each([
    { installed: true, retryable: true, reason: 'plugin_activation_failed' },
    { installed: false, retryable: false, reason: 'plugin_surface_action_projection_unavailable' },
])('acquires an unpublished Machine Action with the projection cause (installed $installed)', async ({ installed, retryable, reason }) => {
    const { acquirePluginSurfaceMachineAction } = await import('./pluginSurfaceActionAcquisition');
    const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const home = rpcHomes.get('server-client-action')!;
    const accountLifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier(home.id));
    const machineId = 'unpublished-action-machine';
    const action = { pluginId: 'example.tracker', localId: 'issue/read' };
    await publishMachineInventoryForTest(accountLifetime.scope, [createHydratedPlainMachineFixture({
        id: machineId, accountId: accountLifetime.scope.accountId, machine: { activeAt: Date.now() },
    })]);
    const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {},
        ...(installed ? {
            installedPackagesById: { [action.pluginId]: {
                id: action.pluginId, displayName: 'Issue tracker', version: '0.0.0', enabled: true,
                source: { kind: 'localPath', locator: '/plugins/tracker' },
            } },
            diagnostics: [{ version: 1, id: 'activation-diagnostic',
                data: { code: 'plugin_activation_failed', severity: 'error' },
                plugin: { id: action.pluginId, version: '0.0.0', source: 'development' }, stage: 'activation',
                host: 'daemon', platform: 'linux', occurredAtMs: 1, resolution: { state: 'current' },
            }],
        } : {}),
    });
    daemonRpc.mockImplementation(async request => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return { protocolVersion: 1, projection };
        }
        throw new Error('Unexpected Machine RPC ' + request.method);
    });

    const outcome = await acquirePluginSurfaceMachineAction({ action, input: {} }, action,
        { machineId, serverId: home.id, accountLifetime });
    expect(outcome).toMatchObject({ ok: false, code: 'unavailable', reason, retryable, actionHandlerInvocation: 'notStarted' });
});

it.each(['delivered', 'cut', 'abort', 'lookup lost', 'computer away', 'reachable miss', 'filtered guest miss'] as const)(
    'settles a mounted tracked Start with %s', async delivery => {
    const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { createActionApprovalContinuationObserver } = await import('@/components/approvals/actionApprovalContinuation');
    const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
    const { consumeActionOperationSnapshotPush } = await import('@/sync/domains/actionOperations/consumeActionOperationSnapshotPush');
    const { createActionOperationStore } = await import('../../../../../cli/src/daemon/actionOperations/actionOperationStore');
    const { createActionOperationRunner } = await import('../../../../../cli/src/daemon/actionOperations/actionOperationRunner');
    const { ACTION_OPERATION_RPC_METHODS_V2 } = await import('@happier-dev/protocol/actions/operations/v1');
    const { ActionApprovalRequestCreatedResultSchema } = await import('@happier-dev/protocol/actions/actionExecutionResult');
    const { createRpcCallError, MACHINE_RPC_UNREACHABLE_ERROR_CODE } = await import('@happier-dev/protocol/rpcErrors');
    const { createPluginSurfaceActionDispatchHandler } = await import('./pluginSurfaceActionDispatch');
    const guest = delivery === 'filtered guest miss';
    const manual = delivery === 'lookup lost' || delivery === 'computer away' || delivery === 'reachable miss' || guest;
    const home = rpcHomes.get('server-client-action')!;
    const lifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier(home.id));
    const scope = { accountId: lifetime.scope.accountId, machineId: 'mounted-start-machine' };
    const installationId = 'mounted-start-installation';
    const identity = { pluginId: CALLER_PLUGIN_ID, localId: 'sessions/start-entry-v1' };
    const actionId = buildQualifiedPluginContributionKey(identity);
    const requestId = 'mounted-start-team-pr-42';
    const declaration = PluginProjectedActionV2Schema.parse({ ...resolveDaemonTargetAction(identity),
        scopes: ['global'], dangerLevel: 'writesLocal', confirmation: { title: 'Start a session on this entry?' },
        confirmationWhen: { presentUserUi: true },
        operation: { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'activity' } },
    });
    const caller = mountedCallerBinding({ machineId: scope.machineId });
    const mountedBinding = { ...caller, sourceCustody: TARGET_SOURCE_CUSTODY };
    const approval = ActionApprovalRequestCreatedResultSchema.parse({ kind: 'approval_request_created',
        artifactId: 'materialization-ask-for-pr-42', actionId: 'scm.reviewWorkspace.materializePrepared' });
    const input = { entryId: '42', checkout: '/team/repo' };
    const relation = { entryId: '42', sessionId: 'session-linked-after-checkout' };
    const store = createActionOperationStore();
    const runner = createActionOperationRunner({ store, resolveAction: id => ({ actionId: id,
        title: 'Start a session on an entry', operation: declaration.operation }) });
    let releaseCheckout!: () => void;
    const checkoutDecision = new Promise<void>(resolve => { releaseCheckout = resolve; });
    let observeProgress!: () => void;
    const progressPublished = new Promise<void>(resolve => { observeProgress = resolve; });
    const linked: typeof relation[] = [];
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: home.serverUrl,
        serverIdentityId: 'srv_client_action', accountId: scope.accountId, machineId: scope.machineId, installationId,
        actionId: 'action.invoke', tokenEpoch: 0,
        async execute(value, context) {
            expect(value).toMatchObject({ action: identity, input });
            expect(context.pluginInvocation).toEqual({ kind: 'mountedPluginSurface', mountedBinding });
            expect(context.invocation.presentUserConfirmation).toMatchObject({ actionId: 'action.invoke', requestId });
            const outcome = await runner.observe({ actionId, requestId, input, scope, response: 'terminal', execute: async operation => {
                operation.updateProgress({ phase: 'waiting_for_approval', label: 'Waiting for approval', approval });
                operation.operationAcceptance?.accept(approval);
                observeProgress();
                await checkoutDecision;
                linked.push(relation);
                return { ok: true, result: { type: 'linked', ...relation } };
            } });
            if (!outcome.ok) throw new Error(outcome.errorCode);
            return outcome.result;
        },
    });
    accountBrowserRelay.enabled = true;
    onTestFinished(() => { accountBrowserRelay.enabled = false; });
    const { ACTION_OPERATION_LIST_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/operations/actionIdsV1');
    let guestReads = 0;
    const guestList = guest ? await createExternalActionAccountHttpBoundary({ serverUrl: home.serverUrl,
        serverIdentityId: 'srv_client_action', accountId: scope.accountId, machineId: scope.machineId, installationId,
        actionId: ACTION_OPERATION_LIST_ACTION_ID_V1, tokenEpoch: 0, requesterInvocation: 'none',
        custodian: { accountId: 'shared-custodian', displayName: 'Machine owner' },
        execute(value) {
            guestReads++;
            expect(value).toMatchObject({ requestIdentity: { actionId, requestId } });
            // The requester carrier hides settled receipts once a Machine share is withdrawn.
            return { items: [], nextCursor: null };
        },
    }) : undefined;
    const submitted: Array<RequestInit['body']> = [];
    network.setHttpResponder(async (url, init) => {
        const request = new URL(String(url));
        if (request.pathname === '/v1/actions/action.invoke') {
            submitted.push(init?.body);
            if (delivery === 'reachable miss' && submitted.length === 1) throw new TypeError('Failed to fetch');
            const answer = await boundary.handle(request, init);
            if (guestList && submitted.length === 1) {
                await publishMachineInventoryForTest(lifetime.scope, [createHydratedPlainMachineFixture({
                    id: scope.machineId, accountId: scope.accountId, machine: {
                        activeAt: Date.now(), access: guestList.machine.access, installationId,
                        installationMlDsa65PublicKey: guestList.machine.installationMlDsa65PublicKey,
                    },
                })]);
            }
            if (delivery === 'cut' || delivery === 'lookup lost' || delivery === 'computer away' || guest) {
                throw new TypeError('Failed to fetch');
            }
            if (delivery === 'abort') throw new DOMException('Response aborted before headers', 'AbortError');
            if (answer) return answer;
        }
        return await boundary.handle(request, init) ?? await guestList?.handle(request, init)
            ?? createEmptyAccountBootstrapHttpResponse(request.pathname, init)
            ?? (request.pathname.startsWith('/v1/artifacts/') ? Response.json({}, { status: 404 }) : null);
    });
    await publishMachineInventoryForTest(lifetime.scope, [createHydratedPlainMachineFixture({
        id: scope.machineId, accountId: scope.accountId, machine: {
            activeAt: Date.now(), access: boundary.machine.access, installationId,
            installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey,
        },
    })]);
    let operationReads = 0;
    daemonRpc.mockImplementation(async request => {
        if (request.method === ACTION_OPERATION_RPC_METHODS_V2.list) {
            operationReads++;
            expect(request.payload).toMatchObject({ requestIdentity: { actionId, requestId } });
            if (guest || delivery === 'computer away' || (delivery === 'lookup lost' && operationReads === 1)) {
                throw createRpcCallError({ errorCode: MACHINE_RPC_UNREACHABLE_ERROR_CODE, error: 'computer away' });
            }
            return store.list({ ...scope, ...(request.payload as { requestIdentity?: { actionId: string; requestId: string } }) });
        }
        if (request.method === ACTION_OPERATION_RPC_METHODS_V2.get) {
            const { operationId, waitForTerminal } = request.payload as { operationId: string; waitForTerminal?: boolean };
            const snapshot = waitForTerminal ? await runner.waitForTerminal(scope, operationId) : store.get(scope, operationId);
            return snapshot ? { kind: 'found', operation: snapshot } : { kind: 'not_found' };
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
            expect(request.payload).toMatchObject({ qualifiedActionId: actionId,
                expectedOccurrenceId: declaration.occurrenceId });
            return { ok: true, inputSchema: { type: 'object' } };
        }
        return answerActionSchemasRead(request);
    });
    const pendingApproval = createActionApprovalContinuationObserver({ onExecuted() {} });
    const presented: string[] = [];
    const stopRecording = pendingApproval.subscribe(() => {
        const next = pendingApproval.getSnapshot().approval;
        if (next) presented.push(next.artifactId);
    });
    let confirmations = 0;
    const dispatchAbort = new AbortController();
    const bindings = { callerBinding: mountedBinding,
        callerPageOrigin: { kind: 'machine' as const, machineId: scope.machineId }, actionAccountLifetime: lifetime,
        requestCurrentIntent: async ({ fingerprint }: Parameters<NonNullable<Parameters<typeof dispatchPluginSurfaceAction>[0]['requestCurrentIntent']>>[0]) => {
            expect(store.list(scope).items).toEqual([]);
            confirmations++;
            return { status: 'approved' as const, fingerprint };
        },
        contributedAction: { ...scope, serverId: home.id, accountLifetime: lifetime,
            onApprovalPending: pendingApproval.requestApproval }, resolveContributedAction: () => declaration };
    if (manual) {
        const dispatch = createPluginSurfaceActionDispatchHandler({ ...bindings, pluginId: caller.pluginId,
            contributionId: caller.contributionLocalId });
        const press = () => dispatch({ version: 1, method: 'executeAction',
            surface: surfaceContext(caller.pluginId), requestId, payload: { action: identity, input } },
        { activeMountedUi: true, signal: dispatchAbort.signal });
        try {
            releaseCheckout();
            const unknown = { retryable: true, requestId, diagnostics: ['plugin_ui_action_outcome_unknown'] };
            const first = await press();
            expect(first, JSON.stringify({ submissions: submitted.length, guestReads, operationReads })).toMatchObject(unknown);
            expect(submitted).toHaveLength(1);
            expect(guest ? guestReads : operationReads).toBe(1);
            const recovered = await press();
            if (guest || delivery === 'computer away') {
                expect(recovered).toMatchObject(unknown);
            } else {
                expect(recovered).toEqual({ type: 'linked', ...relation });
                // Losing the retry response at the bridge still keeps this settled press.
                expect(await press()).toEqual(recovered);
            }
            expect(submitted).toHaveLength(delivery === 'reachable miss' ? 2 : 1);
            if (guest) expect(guestReads).toBe(2);
            else expect(operationReads).toBe(2);
            expect(confirmations).toBe(1);
            expect(linked).toEqual([relation]);
            if (delivery === 'reachable miss') expect(submitted[1]).toEqual(submitted[0]);
        } finally {
            stopRecording();
            dispatchAbort.abort();
            lifetime.retire();
            pendingApproval.dispose();
            actionOperationStore.reset();
        }
        return;
    }
    const dispatch = dispatchPluginSurfaceAction({ ...bindings, action: identity, input, actionRequestId: requestId,
        signal: dispatchAbort.signal,
        activeMountedUi: true, callerPluginId: caller.pluginId, callerContributionLocalId: caller.contributionLocalId,
    });
    let dispatchResult: Awaited<typeof dispatch> | undefined;
    let dispatchError: unknown;
    void dispatch.then(result => { dispatchResult = result; }, error => { dispatchError = error; });
    const dispatchEvidence = () => JSON.stringify({ dispatchResult, error: String(dispatchError ?? ''),
        http: network.httpRequests.map(request => [request.method, new URL(request.url).pathname]),
        rpc: network.requests.map(request => request.method) });
    try {
        await Promise.race([progressPublished, dispatch.then(result => {
            throw new Error(`Start settled before publishing the checkout Ask: ${JSON.stringify(result)}`);
        })]);
        expect(store.list(scope).items[0]?.progress, dispatchEvidence()).toMatchObject({ approval });
        expect(confirmations).toBe(1);
        const snapshot = store.list(scope).items[0]!;
        const otherAccountId = 'different-account-on-the-same-home';
        const unrelated = { ...snapshot, operationId: '26f2ec00-4dfa-4c8f-a41b-f577b09a01bb',
            scope: { ...snapshot.scope, accountId: otherAccountId },
            progress: { kind: 'phase' as const, phase: 'waiting_for_approval', label: 'Waiting for approval',
                approval: { ...approval, artifactId: 'ask-for-the-other-account' } },
        };
        await consumeActionOperationSnapshotPush({ accountId: otherAccountId, accountEncryptionMode: 'plain',
            sourceServerId: lifetime.scope.serverId,
            update: { type: 'action-operation-updated', machineId: scope.machineId, content: { t: 'plain', v: unrelated } },
            readSnapshot: async () => ({ kind: 'found', operation: unrelated }),
        });
        expect(pendingApproval.getSnapshot().approval).toBeNull();
        const otherRequest = { ...snapshot, operationId: 'b0f3dfe4-a288-4977-8cb9-555195c4834b',
            requestId: 'different-mounted-start-request',
            progress: { kind: 'phase' as const, phase: 'waiting_for_approval', label: 'Waiting for approval',
                approval: { ...approval, artifactId: 'ask-for-the-other-request' } },
        };
        await consumeActionOperationSnapshotPush({ accountId: scope.accountId, accountEncryptionMode: 'plain',
            sourceServerId: lifetime.scope.serverId,
            update: { type: 'action-operation-updated', machineId: scope.machineId, content: { t: 'plain', v: otherRequest } },
            readSnapshot: async () => ({ kind: 'found', operation: otherRequest }),
        });
        expect(presented).toEqual([]);
        await consumeActionOperationSnapshotPush({ accountId: scope.accountId, accountEncryptionMode: 'plain',
            sourceServerId: lifetime.scope.serverId,
            update: { type: 'action-operation-updated', machineId: scope.machineId, content: { t: 'plain', v: snapshot } },
            readSnapshot: async operationId => {
                const read = store.get(scope, operationId);
                return read ? { kind: 'found', operation: read } : { kind: 'not_found' };
            },
        });
        expect(linked).toEqual([]);
        expect(pendingApproval.getSnapshot().approval?.artifactId).toBe(approval.artifactId);
        releaseCheckout();
        expect(await dispatch, dispatchEvidence()).toEqual({ ok: true, result: { type: 'linked', ...relation } });
        expect(linked).toEqual([relation]);
        expect(submitted).toHaveLength(1);
        expect(presented).toEqual([approval.artifactId]);
    } finally {
        stopRecording();
        releaseCheckout();
        dispatchAbort.abort();
        lifetime.retire();
        pendingApproval.dispose();
        actionOperationStore.reset();
    }
});

it('names the other daemon Action and its visible input on a shared computer page', async () => {
    const { createPluginSurfaceActionControls } = await import('./pluginSurfaceActionControls');
    const home = rpcHomes.get('server-client-action')!;
    const lifetime = clientAccountLifetime(home.id);
    const identity = { pluginId: 'example.preview', localId: 'refresh-index' };
    const action = PluginProjectedActionV2Schema.parse({
        ...resolveDaemonTargetAction(identity),
        title: 'Refresh workspace index',
        dangerLevel: 'writesLocal',
        secretInputPaths: ['token'],
        confirmation: { title: 'Review index refresh', inputFields: [{ path: 'workspace', title: 'Workspace' }, { path: 'token', title: 'Token' }] },
    });
    const describeDialog = vi.fn<(dialog: string) => void>();
    nestedActionConfirmation.onShow = (_confirm, cancel, dialog) => {
        describeDialog(dialog);
        queueMicrotask(cancel);
    };
    onTestFinished(() => { nestedActionConfirmation.onShow = null; });
    const confirmed = vi.fn();
    const controls = createPluginSurfaceActionControls({
        pluginId: identity.pluginId, surfaceId: 'guest-workspace-index',
        hostAction: { execute: Object.assign(vi.fn(), { confirmed }),
            context: { serverId: home.id, runtimeAccountId: lifetime.scope.accountId } },
        resolveContributedAction: resolveExactClientAction(action),
        readMountedActionMachineId: () => 'teammate-computer',
        accountLifetime: lifetime, projectionScope: lifetime.scope,
        signal: new AbortController().signal, isPageFromOwnComputer: () => false,
        isCurrent: lifetime.isCurrent, captureCurrentBinding: () => lifetime.isCurrent,
    });
    onTestFinished(controls.dispose);

    const result = await controls.commit({
        action: identity,
        prepare: () => ({ input: { workspace: 'frontend', token: 'private-index-token' } }),
        onSettled: execution => execution,
    }, undefined);

    expect(result).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
    expect(confirmed).not.toHaveBeenCalled();
    expect(describeDialog).toHaveBeenCalledTimes(1);
    const dialog = describeDialog.mock.calls[0]![0];
    expect(JSON.parse(dialog)).toMatchObject({
        props: { preview: { actionArgs: { input: { workspace: 'frontend' } },
            contributedAction: { title: 'Refresh workspace index', fields: [{ path: 'workspace', title: 'Workspace' }] } } },
    });
    expect(dialog).not.toContain('private-index-token');
});

it.each([
    { operation: 'edits', guest: true, decision: 'approve', questions: 1 },
    { operation: 'edits', guest: true, decision: 'decline', questions: 1 },
    { operation: 'edits', guest: true, decision: 'changed', questions: 0 },
    { operation: 'edits', guest: false, decision: 'approve', questions: 0 },
    { operation: 'write', guest: true, decision: 'approve', questions: 1 },
    { operation: 'write', guest: true, decision: 'decline', questions: 1 },
    { operation: 'write', guest: false, decision: 'approve', questions: 0 },
    { operation: 'read', guest: true, decision: 'approve', questions: 0 },
] as const)('settles a mounted Database $operation press (guest=$guest, $decision)', async ({ operation, guest, decision, questions }) => {
    const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/database-workbench/src/manifest');
    const { WORKBENCH_PAGE_VIEW_ID } = await import('../../../../../../packages/plugins/database-workbench/src/ui/surface/views');
    const { DATABASE_EDITS_APPLY_ACTION_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1,
        DatabaseEditsApplyInputV1Schema, DatabaseStatementRunInputV1Schema } = await import('@happier-dev/plugin-sdk/database');
    const { databaseActionLocalIdV1 } = await import('@happier-dev/plugin-sdk/actions');
    const { ActionInvokeInputSchema } = await import('@happier-dev/protocol/actions/actionInvokeInput');
    const { computeActionInputApprovalDigestV1 } = await import('@happier-dev/protocol/actions/decisionAuthority');
    const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
    const { createMountedPluginUiPresentationHost } = await import('./mountedPluginUiPresentationHost');
    const { PluginUiProvider } = await import('@happier-dev/plugin-ui/advanced');
    const { Action } = await import('@happier-dev/plugin-ui');

    const home = rpcHomes.get('server-client-action')!;
    const lifetime = clientAccountLifetime(home.id);
    const machineId = 'workbench-database-machine';
    const installationId = 'workbench-database-installation';
    const occurrenceId = 'workbench-database-current';
    const pluginId = PLUGIN_MANIFEST.id;
    const localId = databaseActionLocalIdV1(operation === 'edits' ? DATABASE_EDITS_APPLY_ACTION_ID_V1 : DATABASE_STATEMENT_RUN_ACTION_ID_V1);
    const identity = { pluginId, localId };
    const qualifiedId = buildQualifiedPluginContributionKey(identity);
    const declaration = PLUGIN_MANIFEST.contributes.actions.find(action => action.id === localId)!;
    const origin = clientActionExecutionOrigin(pluginId);
    const executionOrigin = { ...origin, materializationRef: { ...origin.materializationRef, machineId } };
    const target = { kind: 'managed_deployment', environment: { serverId: 'srv_client_action',
        environmentId: 'billing-environment', projectSourceId: 'billing-project' }, targetLinkId: 'billing-database',
        contribution: { pluginId: 'happier.deploy.railway-data', contributionId: 'postgresql' },
        platformProjectId: 'billing', branchId: 'staging', database: 'billing_db' } as const;
    const relation = { schema: 'public', name: 'invoice_items' };
    const sql = 'UPDATE invoice_items SET paid = true';
    const input = operation === 'edits'
        ? DatabaseEditsApplyInputV1Schema.parse({ operation: 'edits.apply', target, relation,
            changes: [{ kind: 'insert', values: [{ column: 'paid', value: { kind: 'default' } }] }] })
        : DatabaseStatementRunInputV1Schema.parse(operation === 'write'
            ? { operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [{ sql, parameters: [] }] }
            : { operation: 'statement.run', target, mode: 'read', statement: { sql: 'SELECT 1', parameters: [] } });
    const describeDialog = vi.fn<(dialog: string) => void>();
    nestedActionConfirmation.onShow = (approve, cancel, dialog) => {
        describeDialog(dialog);
        queueMicrotask(decision === 'decline' ? cancel : approve);
    };
    onTestFinished(() => { nestedActionConfirmation.onShow = null; });
    const received = vi.fn<(input: unknown, digest: string | undefined, priorQuestions: number) => void>();
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: home.serverUrl,
        serverIdentityId: 'srv_client_action', accountId: lifetime.scope.accountId, machineId, installationId,
        ...(guest ? { custodian: { accountId: 'database-owner', displayName: 'Database owner' }, sharedMachineRole: 'use' } : {}),
        actionId: 'action.invoke', tokenEpoch: 0,
        execute(value, context) {
            const action = ActionInvokeInputSchema.parse(value);
            received(action, context.invocation.presentUserConfirmation?.inputDigest, describeDialog.mock.calls.length);
            return {};
        },
        failure: () => ({ errorCode: 'target_unavailable', error: 'target_unavailable', effectAttempted: false }),
    });
    const previous = getStorage().getState();
    onTestFinished(() => { accountBrowserRelay.enabled = false; getStorage().setState(previous); });
    accountBrowserRelay.enabled = true;
    network.setHttpResponder(async (url, init) => {
        const request = new URL(String(url));
        return await boundary.handle(request, init) ?? createEmptyAccountBootstrapHttpResponse(request.pathname, init);
    });
    await publishMachineInventoryForTest(lifetime.scope, [createHydratedPlainMachineFixture({
        id: machineId, accountId: lifetime.scope.accountId, machine: {
            activeAt: Date.now(), access: boundary.machine.access, installationId,
            installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey,
        },
    })]);
    const daemonAction = PluginProjectedActionV2Schema.parse({
        id: localId, pluginId, occurrenceId, available: true, title: declaration.title,
        scopes: declaration.scopes, approvalScope: declaration.approvalScope,
        surfaces: declaration.surfaces, execution: declaration.execution, dangerLevel: declaration.dangerLevel,
        confirmation: declaration.confirmation, confirmationWhen: declaration.confirmationWhen, readOnly: declaration.readOnly,
        secretInputPaths: declaration.secretInputPaths,
    });
    const action = { ...daemonAction, executionOrigin,
        [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: { ...CLIENT_ACTION_HOST_ORIGIN, serverId: home.id, machineId, executionOrigin } };
    const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1, actionsById: { [qualifiedId]: action },
        installedPackagesById: { [pluginId]: PluginProjectionInstalledPackageV2Schema.parse({ id: pluginId,
            displayName: 'Database Workbench', version: PLUGIN_MANIFEST.version, enabled: true,
            source: { kind: 'localPath', locator: pluginId }, occurrenceId, executionOrigin }) },
    };
    clientActionSchemasByQualifiedId.set(qualifiedId, { inputSchema: declaration.inputSchema!, outputSchema: declaration.resultSchema! });
    onTestFinished(() => { clientActionSchemasByQualifiedId.delete(qualifiedId); });
    daemonRpc.mockImplementation(async request => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return { protocolVersion: 1, projection: PluginProjectionV2Schema.parse({
                v: 2, generation: 1, familiesById: {}, actionsById: { [qualifiedId]: daemonAction },
            }) };
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
            throw new Error('Mounted Database presses require signed Action admission');
        }
        return answerActionSchemasRead(request);
    });
    onTestFinished(publishCommittedAppShellPluginUiProjection(() => projection));
    const hook = await renderHook(() => useBoundPluginSurfaceController({ facts: {
        pluginId, contributionId: WORKBENCH_PAGE_VIEW_ID, surfaceId: 'workbench-database-press',
        placement: 'appSurface', platform: 'web', channel: 'internal', machineId, serverId: home.id,
        occurrenceId, executionOrigin, accountLifetime: lifetime, interactionEnabled: true, daemonInteractionEnabled: true,
        actionInputSelectionFactsKey: createPluginActionInputSelectionFactsPublication().publish({ targetPluginId: pluginId }),
        pluginUiProjection: projection, resolveContributedAction: createPluginUiProjectedActionResolver(projection.actionsById),
    } }));
    const controller = hook.getCurrent();
    if (!controller.actionControls) throw new Error('Expected mounted Database controls');
    const surface = createPluginSurfaceContextFixture({ mount: { kind: 'destination',
        destination: { pluginId, localId: WORKBENCH_PAGE_VIEW_ID }, container: 'appPage' }, target: { kind: 'app' } });
    const facade = createCanonicalPluginReactNativeHostApiAdapter({ surface, requestSurface: controller.surfaceContext,
        requestIdPrefix: 'workbench-database-press', installedMethods: controller.hostApi.admissionMethods,
        handleRequest: controller.hostApi.handleRequest });
    onTestFinished(facade.retire);
    const onSettled = vi.fn();
    const screen = await renderScreen(React.createElement(PluginUiProvider, { hostApi: facade.api, context: surface,
        presentationHost: createMountedPluginUiPresentationHost(undefined, { actionControls: controller.actionControls }),
    }, React.createElement(Action.Control, { action: identity, title: 'Run',
        reviewedInput: operation === 'edits' ? decision === 'changed' ? { ...input, relation: { ...relation, name: 'other_table' } } : input : undefined,
        controller: { prepare: () => ({ input }), onSettled },
    })));
    await vi.waitFor(() => expect(controller.actionControls!.getSnapshot()).toHaveLength(1));
    await screen.pressByTestIdAsync(`plugin-surface-action-control:${controller.actionControls.getSnapshot()[0]!.id}`);
    await vi.waitFor(() => expect(onSettled).toHaveBeenCalledOnce());
    if (decision === 'approve') {
        expect(onSettled.mock.calls[0]?.[0], JSON.stringify({ outcome: onSettled.mock.calls[0]?.[0], dialogs: describeDialog.mock.calls.length, requests: received.mock.calls.length })).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
        expect(received).toHaveBeenCalledOnce();
        const [request, digest, priorQuestions] = received.mock.calls[0]!;
        expect(request).toMatchObject({ action: identity, expectedContributorOccurrenceId: occurrenceId, input });
        expect({ digest, priorQuestions }).toEqual({
            digest: operation === 'edits' || guest && operation === 'write'
                ? computeActionInputApprovalDigestV1('action.invoke', request) : undefined,
            priorQuestions: questions,
        });
    } else {
        expect(onSettled.mock.calls[0]?.[0], JSON.stringify({ outcome: onSettled.mock.calls[0]?.[0], dialogs: describeDialog.mock.calls.length, requests: received.mock.calls.length })).toMatchObject({ ok: false,
            errorCode: decision === 'changed' ? 'approval_stale' : 'approval_canceled' });
        expect(received).not.toHaveBeenCalled();
    }
    expect(describeDialog).toHaveBeenCalledTimes(questions);
    if (questions) {
        expect(describeDialog.mock.calls[0]![0]).toContain('billing_db');
        expect(describeDialog.mock.calls[0]![0]).toContain(operation === 'edits' ? relation.name : sql);
        const dialog = JSON.parse(describeDialog.mock.calls[0]![0]);
        expect(dialog.props.preview.contributedAction.fields).toEqual(expect.arrayContaining([
            expect.objectContaining({ path: operation === 'edits' ? 'changes.[].kind' : 'statements.[].sql' }),
        ]));
    }
});

it.each(['own', 'foreign', 'foreign cold', 'disabled', 'undeclared', 'enclosing-machine'] as const)(
  'settles a mounted Workbench read-only login setup through the Action front door (%s)', async mount => {
    const [
        { ReadAccessSetup }, { PLUGIN_MANIFEST }, { WORKBENCH_PAGE_VIEW_ID },
        { DATABASE_READ_ACCESS_CREATE_ACTION_ID_V1, DatabaseReadAccessCreateInputV1Schema, DatabaseReadAccessSetupResultV1Schema },
        { databaseActionLocalIdV1 }, { ActionInvokeInputSchema }, { createExternalActionAccountHttpBoundary },
        { createHydratedPlainMachineFixture }, { publishMachineInventoryForTest },
        { publishCommittedAppShellPluginUiProjection }, { createMountedPluginUiPresentationHost },
        { PluginUiProvider }, { Action },
    ] = await Promise.all([
        import('../../../../../../packages/plugins/database-workbench/src/ui/surface/ReadAccessSetup'),
        import('../../../../../../packages/plugins/database-workbench/src/manifest'),
        import('../../../../../../packages/plugins/database-workbench/src/ui/surface/views'),
        import('@happier-dev/plugin-sdk/database'),
        import('@happier-dev/plugin-sdk/actions'),
        import('@happier-dev/protocol/actions/actionInvokeInput'),
        import('@/dev/testkit/harness/externalActionAccountHttpBoundary'),
        import('@/dev/testkit/fixtures/machineFixtures'),
        import('@/dev/testkit/harness/machinePresence'),
        import('@/components/appShell/plugins/committedPluginUiProjection'),
        import('./mountedPluginUiPresentationHost'),
        import('@happier-dev/plugin-ui/advanced'),
        import('@happier-dev/plugin-ui'),
    ]);
    const home = rpcHomes.get('server-client-action')!;
    const useAccountDeclaration = mount === 'foreign cold' || mount === 'disabled' || mount === 'undeclared';
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const lifetime = clientAccountLifetime(useAccountDeclaration ? resolveServerProfileScopeIdForIdentifier(home.id) : home.id);
    const machineId = 'database-placement';
    const installationId = 'database-placement-installation';
    const pluginId = PLUGIN_MANIFEST.id;
    const enclosingMachineId = CLIENT_ACTION_HOST_ORIGIN.machineId;
    const boundaryMachineId = mount === 'enclosing-machine' ? enclosingMachineId : machineId;
    const localId = databaseActionLocalIdV1(DATABASE_READ_ACCESS_CREATE_ACTION_ID_V1);
    const qualifiedId = buildQualifiedPluginContributionKey({ pluginId, localId });
    const declaration = PLUGIN_MANIFEST.contributes.actions.find(action => action.id === localId)!;
    const occurrenceId = 'database-placement-current';
    const origin = clientActionExecutionOrigin(pluginId);
    const executionOrigin = { ...origin, materializationRef: { ...origin.materializationRef, machineId } };
    const target = { kind: 'managed_deployment', environment: { serverId: 'srv_client_action',
        environmentId: 'billing-environment', projectSourceId: 'billing-project' }, targetLinkId: 'billing-database',
        contribution: { pluginId: 'happier.deploy.railway-data', contributionId: 'postgresql' },
        platformProjectId: 'billing', branchId: 'staging', database: 'railway' } as const;
    const statements = ['CREATE ROLE fixture_reader LOGIN', 'GRANT SELECT ON ALL TABLES IN SCHEMA public TO fixture_reader'];
    const preview = DatabaseReadAccessSetupResultV1Schema.parse({ ok: true, status: 'review', role: 'fixture_reader', statements });
    let received: unknown;
    let receivedAuthority: unknown;
    let refusePreview = true;
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: home.serverUrl,
        serverIdentityId: 'srv_client_action', accountId: lifetime.scope.accountId, machineId: boundaryMachineId, installationId,
        actionId: 'action.invoke', tokenEpoch: 0,
        execute(value, context) {
            const action = ActionInvokeInputSchema.parse(value);
            receivedAuthority = { caller: context.invocation.caller, pluginInvocation: context.pluginInvocation,
                contributedActionId: context.authorization.binding.contributedActionId,
                requester: context.authorization.binding.accountId };
            received = { action: action.action, input: DatabaseReadAccessCreateInputV1Schema.parse(action.input),
                occurrenceId: action.expectedContributorOccurrenceId, target: context.target,
                installationId: context.authorization.binding.installationId, authority: context.invocation.authority };
            return mount === 'own' ? { ok: true, status: 'configured' } : preview;
        },
        failure: () => refusePreview ? { errorCode: 'target_unavailable', error: 'target_unavailable' } : null,
    });
    const previous = getStorage().getState();
    onTestFinished(() => { accountBrowserRelay.enabled = false; getStorage().setState(previous); });
    if (useAccountDeclaration) {
        const { activateStorageAccountScope } = await import('@/dev/testkit/runtime/storageRuntime');
        const active = await activateStorageAccountScope(lifetime.scope);
        onTestFinished(active.dispose);
    }
    accountBrowserRelay.enabled = true;
    network.setHttpResponder(async (url, init) => {
        const request = new URL(String(url));
        return await boundary.handle(request, init) ?? createEmptyAccountBootstrapHttpResponse(request.pathname, init);
    });
    await publishMachineInventoryForTest(lifetime.scope, [createHydratedPlainMachineFixture({
        id: boundaryMachineId, accountId: lifetime.scope.accountId, machine: {
            activeAt: Date.now(), access: boundary.machine.access,
            installationId, installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey,
        },
    }), ...(boundaryMachineId === enclosingMachineId ? [] : [createHydratedPlainMachineFixture({
        id: enclosingMachineId, accountId: lifetime.scope.accountId,
    })])]);
    const daemonAction = PluginProjectedActionV2Schema.parse({
        id: localId, pluginId, occurrenceId, available: true,
        title: declaration.title, scopes: declaration.scopes, approvalScope: declaration.approvalScope,
        surfaces: declaration.surfaces, execution: declaration.execution, dangerLevel: declaration.dangerLevel,
        confirmation: declaration.confirmation, confirmationWhen: declaration.confirmationWhen, readOnly: declaration.readOnly,
    });
    const action = { ...daemonAction, executionOrigin,
        [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: { ...CLIENT_ACTION_HOST_ORIGIN, serverId: home.id, machineId, executionOrigin } };
    const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1, actionsById: { [qualifiedId]: action },
        installedPackagesById: { [pluginId]: PluginProjectionInstalledPackageV2Schema.parse({ id: pluginId,
            displayName: 'Database Workbench', version: PLUGIN_MANIFEST.version, enabled: true,
            source: { kind: 'localPath', locator: pluginId }, occurrenceId, executionOrigin }) },
    };
    clientActionSchemasByQualifiedId.set(qualifiedId, {
        inputSchema: declaration.inputSchema!,
        outputSchema: declaration.resultSchema!,
    });
    onTestFinished(() => { clientActionSchemasByQualifiedId.delete(qualifiedId); });
    daemonRpc.mockImplementation(async (request: { method: string }) => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return { protocolVersion: 1, projection: PluginProjectionV2Schema.parse({
                v: 2, generation: 1, familiesById: {}, actionsById: { [qualifiedId]: daemonAction },
            }) };
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
            throw new Error('Workbench Preview requires signed Action admission');
        }
        return answerActionSchemasRead(request);
    });
    // The foreign mount has the contributor's scoped declaration before AppShell discovers it.
    if (mount === 'own') onTestFinished(publishCommittedAppShellPluginUiProjection(() => projection));
    const contributorCandidates = {
        establishingTargets: [], declaredDefaultOrigins: [], machineRejections: [], autoPick: true,
        sourceCandidates: [{ source: { origin: executionOrigin, version: PLUGIN_MANIFEST.version,
            occurrenceId, serverId: home.id }, releaseContent: 'matched', validation: { kind: 'admitted' } }],
    } as const;
    if (useAccountDeclaration) onTestFinished(publishCommittedAppShellPluginUiProjection(() => null,
        candidate => candidate === pluginId ? contributorCandidates : null));
    const mountPluginId = mount === 'own' ? pluginId : CALLER_PLUGIN_ID;
    const mountMachineId = mount === 'own' ? machineId : CLIENT_ACTION_HOST_ORIGIN.machineId;
    const mountOrigin = mount === 'own' ? executionOrigin : CLIENT_ACTION_ORIGIN;
    if (useAccountDeclaration) {
        const manifest = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!manifest.ok) throw new Error('Expected the Workbench manifest to be valid');
        publishClientActionAvailabilityFixture(lifetime.scope, manifest.manifest, mount !== 'disabled');
        onTestFinished(() => clearPluginAccountAvailabilityProjection(lifetime.scope));
    }
    // The enclosing Machine is signed and reachable, but owns no projected origin for this Action.
    const mountedProjection = mount === 'disabled' || mount === 'foreign cold' ? EMPTY_PLUGIN_UI_PROJECTION : mount === 'enclosing-machine'
        ? { ...projection, actionsById: { [qualifiedId]: daemonAction } } : projection;
    const resolveMountedAction = createPluginUiProjectedActionResolver(mountedProjection.actionsById);
    const hook = await renderHook(() => useBoundPluginSurfaceController({ facts: {
        pluginId: mountPluginId, contributionId: WORKBENCH_PAGE_VIEW_ID, surfaceId: 'workbench-read-setup',
        placement: 'appSurface', platform: 'web', channel: 'internal', machineId: mountMachineId, serverId: home.id,
        occurrenceId: mount === 'own' ? occurrenceId : 'enclosing-occurrence', executionOrigin: mountOrigin,
        accountLifetime: lifetime, interactionEnabled: true, daemonInteractionEnabled: true,
        actionInputSelectionFactsKey: createPluginActionInputSelectionFactsPublication().publish({ targetPluginId: pluginId }),
        pluginUiProjection: mountedProjection, resolveContributedAction: resolveMountedAction,
    } }));
    const controller = hook.getCurrent();
    if (!controller.actionControls) throw new Error('Expected the mounted Workbench Action controls');
    const surface = createPluginSurfaceContextFixture({ mount: { kind: 'destination',
        destination: { pluginId: mountPluginId, localId: WORKBENCH_PAGE_VIEW_ID }, container: 'appPage' }, target: { kind: 'app' } });
    const facade = createCanonicalPluginReactNativeHostApiAdapter({ surface, requestSurface: controller.surfaceContext,
        requestIdPrefix: 'workbench-read-setup', installedMethods: controller.hostApi.admissionMethods,
        handleRequest: controller.hostApi.handleRequest });
    onTestFinished(facade.retire);
    const configure = vi.fn();
    const onSettled = vi.fn();
    const reference = { pluginId, localId: mount === 'undeclared' ? 'undeclared' : localId };
    const screen = await renderScreen(React.createElement(PluginUiProvider, { hostApi: facade.api, context: surface,
        presentationHost: createMountedPluginUiPresentationHost(undefined, { actionControls: controller.actionControls }),
    }, mount === 'own' ? React.createElement(ReadAccessSetup, { target, onConfigured: configure })
        : React.createElement(Action.Control, { action: reference, title: 'Preview', controller: {
            prepare: () => ({ input: { target, mode: 'preview' } }), onSettled,
        } })));
    await vi.waitFor(() => expect(controller.actionControls!.getSnapshot()).toHaveLength(1));
    const pressPreview = () => screen.pressByTestIdAsync(
        `plugin-surface-action-control:${controller.actionControls!.getSnapshot()[0]!.id}`,
    );
    const assertSignedTarget = () => expect(received).toEqual({
        action: { pluginId, localId }, input: { target, mode: mount === 'own' ? 'apply' : 'preview' }, occurrenceId,
        target: { kind: 'machine', machineId }, installationId, authority: 'present_user',
    });
    if (mount !== 'own') {
        refusePreview = false;
        await pressPreview();
        if (mount === 'foreign' || mount === 'foreign cold') {
            await vi.waitFor(() => expect(onSettled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ok: true, result: preview })));
            assertSignedTarget();
            // SECURITY-1202-B31: the enclosing plugin lends no caller authority or mount binding.
            // Home signs the contributor for the present requester.
            expect(receivedAuthority).toEqual({ caller: { kind: 'host' }, pluginInvocation: undefined,
                contributedActionId: formatQualifiedPluginActionId({ pluginId, localId }), requester: lifetime.scope.accountId });
        } else {
            await vi.waitFor(() => expect(onSettled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                ok: false, errorCode: 'plugin_surface_action_projection_unavailable',
            })));
            expect(received).toBeUndefined();
        }
        return;
    }
    await pressPreview();
    await vi.waitFor(() => {
        const refusal = screen.tree.findAllByType(Action.Failure)[0]?.props.execution as { code?: string } | undefined;
        expect(refusal?.code).toBe('target_unavailable');
        assertSignedTarget();
    });
    expect(configure).not.toHaveBeenCalled();

    refusePreview = false;
    received = undefined;
    await pressPreview();
    await vi.waitFor(assertSignedTarget);
    // The person's one press is the yes: the login is created without a second question.
    await vi.waitFor(() => expect(configure).toHaveBeenCalledTimes(1));
});

it('settles Viewed writes through the native mount without an AppShell Action origin', async () => {
    const { ScmComparisonSchema } = await import('@happier-dev/protocol/scm/comparison');
    const { PluginHostApiProvider, PluginUiHostPresentationScope } = await import('@happier-dev/plugin-ui/advanced');
    const { projectHappierUiEnvironment } = await import('@happier-dev/plugin-ui/environment');
    const { useScmFileViewed } = await import('@happier-dev/plugin-ui/hostApi');
    const { createMountedPluginUiPresentationHost } = await import('./mountedPluginUiPresentationHost');
    const lifetime = clientAccountLifetime();
    let viewed = false;
    const activation = createClientActionActivation({ localId: 'file-viewed', accountLifetime: lifetime,
        handler: async input => {
            if (input !== null && typeof input === 'object' && !Array.isArray(input) && input.kind === 'set') {
                viewed = input.viewed === true;
                return { kind: 'ready', path: 'a.ts', state: viewed ? 'viewed' : 'unviewed' };
            }
            return { kind: 'ready', headOid: 'head', files: [{ path: 'a.ts', state: viewed ? 'viewed' : 'unviewed' }] };
        } });
    const identity = { pluginId: activation.action.pluginId, localId: activation.action.id };
    const comparison = ScmComparisonSchema.parse({ id: 'mounted-viewed-pr', repository: { rootPath: '/repo' },
        source: { kind: 'pullRequest', locator: { providerId: identity.pluginId, repository: 'example/repo', number: 17,
            fileViewedActions: { read: { action: identity, input: { kind: 'read' } }, set: { action: identity, input: { kind: 'set' } } } } },
        endpoints: { after: 'head' }, freshness: 'current', inventory: { state: 'complete', reasons: [], files: [] } });
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({}));
    const host = createPluginSurfaceActionHostApi({ surfaceContext: surfaceContext(),
        callerBinding: mountedCallerBinding({ machineId: 'machine-client-action' }), callerSourceCustody: TARGET_SOURCE_CUSTODY,
        hostAction: { execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: {
            serverId: lifetime.scope.serverId, runtimeAccountId: lifetime.scope.accountId,
            authority: 'present_user', actionCaller: { kind: 'host' },
        } },
        pluginUiProjection: activation.projection,
        resolveContributedAction: resolveExactClientAction(activation.action), clientAction: {}, actionAccountLifetime: lifetime,
        contributedAction: { machineId: 'machine-client-action', serverId: lifetime.scope.serverId, accountLifetime: lifetime } });
    const surface = createPluginSurfaceContextFixture({ accountScope: lifetime.scope, target: { kind: 'app' } });
    const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface, requestSurface: surfaceContext(),
        installedMethods: host.installedMethods, handleRequest: host.handleRequest, isCurrent: lifetime.isCurrent });
    let source: import('@happier-dev/plugin-sdk/scm').ScmFileViewedSource | null = null;
    function Files() {
        source = useScmFileViewed({ comparison, serverId: lifetime.scope.serverId, host: null });
        return null;
    }
    await activation.composition.reconcile([activation.activation]);
    await expect(adapter.api.executeAction(identity, { kind: 'read' })).resolves.toMatchObject({ kind: 'ready' });
    const screen = await renderScreen(React.createElement(PluginHostApiProvider,
        { hostApi: adapter.api, surfaceActivity: { active: true } },
        React.createElement(PluginUiHostPresentationScope, { environment: projectHappierUiEnvironment(surface),
            presentationHost: createMountedPluginUiPresentationHost(undefined) }, React.createElement(Files))));
    try {
        await vi.waitFor(() => expect({ status: source?.getSnapshot(), file: source?.getFile('a.ts') }).toEqual({
            status: { status: 'ready', headOid: 'head', errorCode: null },
            file: { state: 'unviewed', pending: false, errorCode: null },
        }));
        await act(async () => { expect(await source?.setViewed('a.ts', true)).toBe(true); });
        expect(viewed).toBe(true);
        expect(source?.getFile('a.ts')).toEqual({ state: 'viewed', pending: false, errorCode: null });
        await act(async () => { expect(await source?.setViewed('a.ts', false)).toBe(true); });
        expect(viewed).toBe(false);
        expect(source?.getFile('a.ts')).toEqual({ state: 'unviewed', pending: false, errorCode: null });
    } finally {
        await screen.unmount(); adapter.dispose(); host.dispose?.(); await activation.composition.unload();
    }
});

// Collect the cross-package source graph before timing the mounted gesture.
await Promise.all([
    import('@/sync/ops/actions/defaultActionExecutor'),
    import('@/dev/testkit/harness/externalActionAccountHttpBoundary'),
    import('../../../../../cli/src/daemon/externalActions/externalActionRuntime.testkit'),
    import('../../../../../cli/src/daemon/externalActions/createDaemonExternalActionContributedInvoker'),
    import('../../../../../cli/src/daemon/externalActions/executeExternalAction'),
    import('../../../../../cli/src/session/actions/approvals/targetActionCurrentIntent'),
]);

describe('mounted picker approval through the Account relay to the daemon', () => {
    it.each(['source', 'account'] as const)('retires an unbound raw confirmation with its mounted %s lifetime', async change => {
        const lifetime = clientAccountLifetime();
        const definition = definePlugin({ id: 'acme.confirmed-surface', version: '1.2.3' });
        const parsed = ingestPluginManifestV2(definition.manifest);
        if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
        const publish = (digest: string, cursor: number) => replacePluginAccountAvailabilityProjection({ scope: lifetime.scope,
            snapshot: { availabilityCursor: cursor, materializations: [], snapshots: [], intentReads: [{ pluginId: parsed.manifest.id,
                response: { availabilityCursor: cursor, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
                    intent: { pluginId: parsed.manifest.id, desiredVersion: parsed.manifest.version, enabled: true,
                        offlineUiHosting: 'disabled', writableCollections: [], revision: String(cursor) },
                    release: { ref: { pluginId: parsed.manifest.id, version: parsed.manifest.version }, archiveDigestSha256: digest,
                        normalizedManifest: parsed.manifest, collectionContracts: [], uiSlots: [],
                        packageAssetArchive: { archiveDigestSha256: `sha256:${'c'.repeat(64)}`, resources: [] } },
                } }] } });
        publish(`sha256:${'a'.repeat(64)}`, 1);
        const selected = readPluginAccountAvailability(lifetime.scope).readCurrentAccountExecution(parsed.manifest.id);
        if (selected.kind !== 'available') throw new Error('Expected admitted Account surface custody');
        const controller = createBoundPluginSurfaceController({ facts: {
            pluginId: parsed.manifest.id, contributionId: 'panel', surfaceId: 'confirmed-account-surface', placement: 'appSurface',
            platform: 'web', channel: 'internal', serverId: lifetime.scope.serverId, occurrenceId: selected.custodyId,
            accountExecutionOrigin: { ...lifetime.scope, custodyId: selected.custodyId, sourceCustody: selected.sourceCustody },
            accountLifetime: lifetime, interactionEnabled: true, daemonInteractionEnabled: false,
            actionInputSelectionFactsKey: createPluginActionInputSelectionFactsPublication().publish({ targetPluginId: parsed.manifest.id }),
        } });
        nestedActionConfirmation.onShow = confirm => {
            if (change === 'source') publish(`sha256:${'b'.repeat(64)}`, 2);
            else lifetime.retire();
            queueMicrotask(confirm);
        };
        try {
            const result = await controller.hostApi.handleRequest({ version: 1, requestId: 'admitted-account-confirmation',
                surface: controller.surfaceContext, method: 'confirm', payload: { message: 'Apply the reviewed change?' } });
            expect(result).toMatchObject({ code: 'stale_surface' });
        } finally { nestedActionConfirmation.onShow = null; controller.dispose(); lifetime.retire(); }
    });

    const pickerCases = [
        { name: 'executes the exact approved mutation once without another approval Artifact', change: 'none' },
        { name: 'executes the exact bundled approved mutation once', change: 'bundled' },
        { name: 'honors the hosted UI confirmation default through the Account relay', change: 'hosted-web' },
        { name: 'keeps the person who pressed a hosted card control as the requester of its Session Action', change: 'hosted-session' },
        { name: 'keeps the press on a hosted card whose plugin code is not loaded in the App', change: 'hosted-session-unloaded' },
        { name: 'honors the mounted React Native UI confirmation default through the Account relay', change: 'react-native' },
        { name: 'prompts for a contributed control whose Action does not declare a mounted review', change: 'contributed-control' },
        { name: 'runs a contributed Action with its declared exact mounted review and no second prompt', change: 'reviewed-control' },
        { name: 'refuses a declared mounted review when preparation changes the reviewed input', change: 'changed-control' },
        { name: 'addressed daemon default review', change: 'addressed-default' },
        { name: 'addressed daemon Ask first review', change: 'addressed-ask' },
        { name: 'COORD R2 confirms an explicitly Ask-gated Account Action through the runtime relay', change: 'ask-control' },
        { name: 'cancels a mounted daemon Action after its carried Ask', change: 'ask-stop' },
        { name: 'COORD R2 leaves a declined carried review editable without executing the Action', change: 'ask-cancel' },
        { name: 'delivers the carried receipt when the mount retires after the approved write commits', change: 'ask-retired' },
        { name: 'retains the acquired declaration when the mounted Account row is cold', change: 'cold-declaration' },
        { name: 'does not execute a declined picker mutation', change: 'decline' },
        { name: 'executes the approved operands after the trusted Account source changes', change: 'source' },
        { name: 'retains the host repair confirmation through the same Account relay', change: 'raw-host' },
        { name: 'refuses host repair consent after its projected target occurrence changes', change: 'raw-host-target' },
        { name: 'does not reuse consent after the normalized input changes', change: 'input' },
        { name: 'does not reuse consent for another Action', change: 'action' },
        { name: 'does not reuse consent for another Account', change: 'account' },
        { name: 'does not reuse consent for another Home', change: 'home' },
        { name: 'does not reuse consent for another request', change: 'request' },
        { name: 'does not reuse consent for another selected Machine', change: 'machine' },
    ] as const;

    async function runPicker(change: (typeof pickerCases)[number]['change'] | 'programmatic-ask') {
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
        const { createExternalActionRuntime, publishAccountExternalActionRuntime } = await import('../../../../../cli/src/daemon/externalActions/externalActionRuntime.testkit');
        const { createCommittedContributedActionDefinitionLister } = await import('../../../../../cli/src/plugins/runtime/invocation/actions/createCommittedContributedActionDeps');
        const { createDaemonExternalActionContributedInvoker } = await import('../../../../../cli/src/daemon/externalActions/createDaemonExternalActionContributedInvoker');
        const { executeExternalAction } = await import('../../../../../cli/src/daemon/externalActions/executeExternalAction');
        const { createTargetActionCurrentIntentAdapter } = await import('../../../../../cli/src/session/actions/approvals/targetActionCurrentIntent');
        const { createMountedPluginUiPresentationHost } = await import('./mountedPluginUiPresentationHost');
        const home = rpcHomes.get('server-client-action')!;
        const lifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier(home.id));
        const addressed = change === 'addressed-default' || change === 'addressed-ask';
        const askStop = change === 'ask-stop';
        const programmaticAsk = change === 'programmatic-ask';
        const mountedReview = change === 'reviewed-control' || change === 'changed-control';
        const machineExecution = mountedReview || askStop || addressed || programmaticAsk;
        const usesInlineReview = mountedReview || change === 'contributed-control';
        const pluginId = 'acme.reviewed-picker';
        const localId = 'assign';
        const hostedSession = change === 'hosted-session' || change === 'hosted-session-unloaded';
        const sessionTarget = hostedSession ? { field: 'sessionId', cardinality: 'one' as const } : undefined;
        const input = { issue: 'ISSUE-42', assignee: 'alice', ...(hostedSession ? { sessionId: 'linked-session' } : {}) };
        const carriedReview = addressed || change === 'ask-control' || change === 'ask-cancel' || change === 'ask-retired' || askStop;
        const isControl = change === 'contributed-control' || (carriedReview && !addressed) || mountedReview;
        const previous = getStorage().getState();
        let effects = 0;
        let secondArtifacts = 0;
        type StoredApproval = import('@happier-dev/protocol').TargetActionApprovalRequestV1;
        let publishRequest!: (request: StoredApproval) => void;
        const storedRequest = new Promise<StoredApproval>(resolve => { publishRequest = resolve; });
        let stored: StoredApproval | null = null;
        let receivedCaller: unknown;
        let receivedAuthority: unknown;
        let receivedRequester: unknown;
        let receivedMountedPress: unknown;
        let receivedConfirmation: unknown;
        const carriedRequests: { requestId: string; reviewDigest: string | undefined; result: unknown }[] = [];
        let boundaryFailure: unknown;
        let dispatches = 0;
        let retireMount: (() => void) | undefined;
        const accountSource = change === 'bundled' || hostedSession || machineExecution
            ? { kind: 'bundled_first_party' as const, packagedRuntime: { kind: 'cli_version_root' as const, versionRootId: 'fixture-cli-root' } }
            : { kind: 'account_release' as const, pluginId, version: '1.2.3', archiveDigestSha256: `sha256:${'a'.repeat(64)}` };
        const runtimeOptions = { localId, surfaces: ['ui', 'plugin'] as const, placementBindings: ['detailsPanel'] as const,
            ...(machineExecution ? { approvalInputCustody: 'live_only' as const } : { executionTarget: 'account' as const }),
            pluginVersion: '1.2.3', sourceCustody: accountSource, onInput: (value: unknown) => expect(value).toEqual(input),
            ...(mountedReview ? { confirmation: { title: 'Assign reviewer?', mountedReview: 'exact_input' as const } } : {}),
            ...(askStop ? { operation: { version: 1 as const, cancellation: 'supported' as const, visibility: 'activity' as const,
                    progress: 'indeterminate' as const, presentation: { onStart: 'activity' as const } } } : {}),
            ...(change === 'addressed-default' || change === 'ask-cancel' ? { confirmation: { title: 'Assign reviewer?' } } : {}),
            ...((carriedReview && change !== 'addressed-default') || change === 'hosted-web' || hostedSession || change === 'react-native' || programmaticAsk
                ? { confirmationWhen: { presentUserUi: false } } : {}),
            ...(sessionTarget ? { sessionTarget, inputSchema: { type: 'object', additionalProperties: false,
                properties: { issue: { type: 'string' }, assignee: { type: 'string' }, sessionId: { type: 'string' } },
                required: ['issue', 'assignee', 'sessionId'] } } : {}),
        };
        const stop = new AbortController();
        const nativeCompletion = new AbortController();
        const operationScope = { accountId: lifetime.scope.accountId, machineId: 'machine-local' };
        const { ACTION_OPERATION_RPC_METHODS_V2, ActionOperationCancelV1RequestSchema } = await import('@happier-dev/protocol/actions/operations/v1');
        const { ACTION_OPERATION_CANCEL_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/operations/actionIdsV1');
        const { createHostActionOperationRuntime } = await import('../../../../../cli/src/daemon/actionOperations/createHostActionOperationRuntime');
        const operationHost = askStop ? createHostActionOperationRuntime({ ...operationScope,
            serverId: home.id, resolveAccountId: async () => operationScope.accountId }) : undefined;
        const runtime = createExternalActionRuntime('global', pluginId, async context => {
            effects++;
            if (!askStop) return;
            await new Promise<void>(resolve => {
                if (context.signal.aborted || nativeCompletion.signal.aborted) resolve();
                else {
                    context.signal.addEventListener('abort', () => resolve(), { once: true });
                    nativeCompletion.signal.addEventListener('abort', () => resolve(), { once: true });
                }
            });
            if (context.signal.aborted) {
                const { PluginError } = await import('@happier-dev/plugin-sdk/errors');
                throw new PluginError({ code: 'cancelled', message: 'cancelled' });
            }
        }, machineExecution ? () => ({
            serverIdentityId: 'srv_client_action', materializationRef: { pluginId, machineId: 'machine-local', materializationId: 'fixture-materialization' },
        }) : undefined, programmaticAsk ? () => ({ serverId: home.id, machineId: 'machine-local' }) : undefined,
            undefined, undefined, 'writesRemote', undefined, runtimeOptions);
        const published = machineExecution ? undefined : await publishAccountExternalActionRuntime(runtime);
        onTestFinished(() => published ? published.dispose() : runtime.dispose());
        let selectedColdOccurrence: string | undefined;
        if (change === 'cold-declaration') {
            replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
                availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId, response: {
                    availabilityCursor: 1, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
                    intent: { pluginId, desiredVersion: runtime.manifest.version, enabled: true, offlineUiHosting: 'disabled',
                        writableCollections: [], revision: 'reviewed' },
                    release: { ref: { pluginId, version: runtime.manifest.version }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                        normalizedManifest: runtime.manifest, collectionContracts: [], uiSlots: [],
                        packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
                } }],
            } });
            const selected = readPluginAccountAvailability(lifetime.scope).readCurrentAccountExecution(pluginId);
            if (selected.kind !== 'available') throw new Error('Expected the canonical acquired Account declaration');
            selectedColdOccurrence = selected.custodyId;
        }
        const declaration = runtime.contributes.actions.find(action => action.definition.id === localId)?.admittedTarget?.declaration;
        if (!declaration) throw new Error('Expected the canonical admitted Account declaration');
        const changedRuntime = change === 'source' || change === 'raw-host-target'
            ? createExternalActionRuntime('global', pluginId, () => { effects++; }, undefined, undefined,
                undefined, undefined, 'writesRemote', undefined, { ...runtimeOptions,
                    ...(change === 'source' ? { sourceCustody: { kind: 'account_release', pluginId,
                        version: '1.2.3', archiveDigestSha256: `sha256:${'b'.repeat(64)}` } }
                        : {}) }) : runtime;
        const rawHost = change === 'raw-host' || change === 'raw-host-target';
        const invoke = createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease: published?.acquire ?? (async () => ({
            registry: runtime, source: 'ephemeral', durableRevision: runtime.durableRevision ?? -1, release: async () => {},
        })),
            ...(operationHost ? { observePluginExecution: operationHost.observePluginExecution } : {}),
            requestCurrentIntent: createTargetActionCurrentIntentAdapter({
                create: async request => {
                    secondArtifacts++;
                    if (!programmaticAsk) throw new Error('A second approval Artifact was requested');
                    stored = request;
                    publishRequest(request);
                    return { artifactId: 'mounted-plugin-approval', request };
                },
                read: async () => stored,
                update: async ({ request }) => { stored = request; return { ok: true }; },
            }) });
        const askSettings = normalizeActionsSettingsV1({ v: 1, actions: {
            'action.invoke': { approvalRequiredSurfaces: ['ui'] },
        } });
        const { createSessionMembershipReadFixture } = await import('../../../../../../packages/protocol/src/sessions/read/sessionReadBatchV1.testkit');
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            invokeContributedAction: request => {
                receivedRequester = request.context.actionRequestAttributionV1?.requester;
                return invoke(request);
            },
            ...(hostedSession ? {
                resolveSessionReference: async ({ sessionId }) => ({ kind: 'unique', address: { serverId: home.id, sessionId: sessionId! } }),
                sessionRead: async ({ sessionIds }) => createSessionMembershipReadFixture(sessionIds),
            } : {}),
            // Trigger the receiving executor's real carried review. This models
            // an Ask discovered after the originating UI has dispatched.
            ...(carriedReview && change !== 'addressed-default' ? { readActionsSettings: () => askSettings } : {}),
            ...(addressed || hostedSession ? { listContributedActionDefinitions: createCommittedContributedActionDefinitionLister({
                tryAcquireRuntimeRegistryLease: () => ({ registry: runtime, source: 'ephemeral', durableRevision: -1, release: async () => {} }),
            }) } : {}),
        }));
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://server-client-action',
            serverIdentityId: 'srv_client_action', accountId: lifetime.scope.accountId, machineId: 'machine-local',
            actionId: 'action.invoke', tokenEpoch: 0, failure: value => {
                const failure = ActionExecuteFailureSchema.safeParse(value);
                return failure.success ? failure.data : null;
            }, execute: async (value, context) => {
                dispatches++;
                if (changedRuntime !== runtime) await published?.adopt(changedRuntime, change === 'source' ? `sha256:${'b'.repeat(64)}` : undefined);
                receivedCaller = context.invocation.caller;
                receivedAuthority = context.invocation.authority;
                receivedMountedPress = context.invocation.mountedHostedUiAction;
                receivedConfirmation = context.invocation.presentUserConfirmation;
                if (carriedReview || programmaticAsk) {
                    // The Home fixture opened the actual requester box. Use the
                    // receiving executor with the test host's signing boundary.
                    const result = await executor.execute('action.invoke', value, {
                        surface: 'ui', actionCaller: context.invocation.caller, authority: context.invocation.authority,
                        actionRequestId: context.authorization.binding.requestId,
                        runtimeAccountId: lifetime.scope.accountId, serverId: home.id, serverIdentityId: 'srv_client_action',
                        externalActionTarget: context.target, externalActionExecutionAuthorization: context.authorization,
                        presentUserConfirmation: context.invocation.presentUserConfirmation,
                        ...(programmaticAsk ? {
                            signal: nativeCompletion.signal,
                            signExternalActionApprovalInput: ({ authorization, ...approval }) => boundary.signApprovalInput({
                                ...approval, authorizationToken: authorization.token,
                            }),
                        } : { signExternalActionApprovalInput: () => 'fixture-receiver-signature' }),
                    });
                    carriedRequests.push({ requestId: context.authorization.binding.requestId,
                        reviewDigest: context.invocation.presentUserConfirmation?.reviewDigest, result });
                    if (change === 'ask-retired' && result.ok) retireMount?.();
                    return result.ok ? result.result : result;
                }
                // Mutate only the opened transport payload, then enter the real
                // outer Action executor and target gate with the stale consent.
                const confirmation = context.invocation.presentUserConfirmation;
                if (confirmation) {
                    if (change === 'input' || change === 'action') {
                        const { fingerprintPluginAccountActionConfirmation } = await import('@happier-dev/protocol/plugins/actions/invocation');
                        confirmation.inputDigest = fingerprintPluginAccountActionConfirmation({ pluginId, pluginVersion: '1.2.3',
                            sourceCustody: accountSource, declaration, input: {
                                action: { pluginId, localId: change === 'action' ? 'another-action' : localId },
                                input: { ...input, assignee: change === 'input' ? 'bob' : input.assignee },
                            } })!;
                    }
                    if (change === 'account') confirmation.accountId = 'another-account';
                    if (change === 'home') confirmation.serverId = 'another-home';
                    if (change === 'request') confirmation.requestId = 'another-request';
                    if (change === 'machine') confirmation.target = { kind: 'machine', machineId: 'another-machine' };
                }
                const result = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId: 'action.invoke', envelope: context.envelope,
                    principal: { accountId: lifetime.scope.accountId, authentication: { kind: 'account', tokenEpoch: 0 }, authority: 'present_user' },
                    currentMachineId: 'machine-local', currentAccountId: lifetime.scope.accountId, currentServerId: home.id,
                    currentInstallationId: context.authorization.binding.installationId,
                    externalActionMachineRequestPrivateKey: boundary.installationPrivateKey,
                    executionAuthorization: context.authorization, verifyExecutionAuthorization: async () => true,
                    prepareRequesterAccountContext: async () => ({ authorization: context.authorization, executor,
                        invocation: context.invocation, resolveTarget: async ({ target }) => target ?? null,
                        resolveEncryption: async () => null, dispose: async () => {} }),
                    resolveTarget: async ({ target }) => target ?? null, executor,
                });
                if (result.kind !== 'response' || !('execution' in result.response)) throw new Error(JSON.stringify(result));
                if (!result.response.execution.ok) return result.response.execution;
                return result.response.execution.result;
            } });
        const machine = boundary.machine;
        const cancelBoundary = operationHost ? await createExternalActionAccountHttpBoundary({
            serverUrl: 'https://server-client-action', serverIdentityId: 'srv_client_action', accountId: lifetime.scope.accountId,
            machineId: machine.id, installationId: machine.installationId, actionId: ACTION_OPERATION_CANCEL_ACTION_ID_V1,
            tokenEpoch: 0, requesterInvocation: 'optional',
            execute: input => {
                if (typeof input !== 'object' || input === null || !('operationId' in input)) throw new Error('Invalid Stop input');
                const { operationId } = ActionOperationCancelV1RequestSchema.parse({ operationId: input.operationId });
                return operationHost.runner.cancel(operationScope, operationId);
            },
        }) : undefined;
        const callerOrigin = await runtime.resolveCurrentPluginExecutionOrigin!(pluginId);
        if (!callerOrigin) throw new Error('Expected the fixture runtime caller origin');
        const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const visible = createHydratedPlainMachineFixture({ id: machine.id, accountId: lifetime.scope.accountId,
            machine: { activeAt: Date.now(), access: machine.access } });
        getStorage().getState().applyMachines([visible], true, { sourceServerId: home.id });
        if (hostedSession) await import('@/sync/syncEngine');
        const { createSessionFixture, createPlainSessionByIdResponseFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { createSessionReadBatchFetchBoundary } = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
        const linkedSession = createSessionFixture({ id: 'linked-session', encryptionMode: 'plain',
            metadata: { machineId: machine.id, path: '/example/repository' } });
        const readSession = createSessionReadBatchFetchBoundary(async (url, init) => new URL(String(url)).pathname === '/v2/sessions/linked-session'
            ? Response.json(createPlainSessionByIdResponseFixture(linkedSession))
            : createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init));
        network.setHttpResponder(async (url, init) => {
            try {
                const route = new URL(String(url));
                if (hostedSession && route.pathname.startsWith('/v2/sessions')) return await readSession(url, init);
                return await boundary.handle(route, init) ?? await cancelBoundary?.handle(route, init)
                    ?? createEmptyAccountBootstrapHttpResponse(route.pathname, init);
            } catch (error) {
                boundaryFailure = error && typeof error === 'object' ? {
                    name: 'name' in error ? error.name : undefined,
                    code: 'code' in error ? error.code : undefined,
                    frames: 'stack' in error && typeof error.stack === 'string'
                        ? error.stack.split('\n').slice(1, 5) : undefined,
                    issues: 'issues' in error && Array.isArray(error.issues) ? error.issues.map((issue: unknown) =>
                        issue && typeof issue === 'object' ? {
                            path: 'path' in issue ? issue.path : undefined,
                            code: 'code' in issue ? issue.code : undefined,
                        } : null) : undefined,
                } : null;
                throw error;
            }
        });
        const activation = machineExecution ? null : createClientActionActivation({ pluginId, localId, accountPlacement: true, accountLifetime: lifetime,
            dangerLevel: 'writesRemote', surfaces: ['ui', 'plugin'], accountActionDeclaration: declaration,
            confirmationWhen: runtimeOptions.confirmationWhen, sessionTarget,
            ...(sessionTarget ? { inputSchema: runtimeOptions.inputSchema } : {}),
            omitProjectedAccountDeclaration: change === 'cold-declaration', occurrenceId: selectedColdOccurrence ?? published!.selection.custodyId,
            accountSourceCustody: accountSource, artifactGraph: PluginUiArtifactsManifestEntryV2Schema.parse({
                ...CLIENT_ACTION_ARTIFACT_GRAPH, artifactId: 'portable', executable: { exports: ['activate'] },
                entry: 'react-native/portable/entry.cjs.bundle', files: CLIENT_ACTION_ARTIFACT_GRAPH.files.map(file => ({
                    ...file, relativePath: 'react-native/portable/entry.cjs.bundle',
                })),
            }), accountHandler: () => { throw new Error('Browser must relay'); } });
        const qualifiedId = buildQualifiedPluginContributionKey({ pluginId, localId });
        const daemonAction = activation?.daemonAction ?? PluginProjectedActionV2Schema.parse({
            id: localId, pluginId, occurrenceId: runtime.readPluginOccurrenceId!(pluginId), available: true, approvalScope: 'environment',
            title: declaration.title, scopes: declaration.scopes, surfaces: declaration.surfaces, execution: declaration.execution,
            dangerLevel: declaration.dangerLevel, confirmation: declaration.confirmation, operation: declaration.operation,
        });
        const action = activation?.action ?? {
            ...daemonAction, executionOrigin: callerOrigin,
            [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: { ...CLIENT_ACTION_HOST_ORIGIN, machineId: machine.id, executionOrigin: callerOrigin },
        };
        const projection = activation?.projection ?? { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1,
            actionsById: { [qualifiedId]: action },
            installedPackagesById: { [pluginId]: PluginProjectionInstalledPackageV2Schema.parse({ id: pluginId,
                displayName: 'Reviewed picker', version: '1.2.3', enabled: true, source: { kind: 'localPath', locator: pluginId },
                sourceCustody: accountSource, occurrenceId: daemonAction.occurrenceId, executionOrigin: callerOrigin }) },
        };
        if (activation) {
            await activation.composition.unload();
            if (change !== 'hosted-session-unloaded') await activation.composition.reconcile([activation.activation]);
        }
        if (isControl) daemonRpc.mockImplementation(async (request: { method: string; payload?: unknown }) => {
            if (operationHost && request.method === ACTION_OPERATION_RPC_METHODS_V2.list) {
                const { requestIdentity } = request.payload as { requestIdentity: { actionId: string; requestId: string } };
                return operationHost.store.list({ ...operationScope, requestIdentity });
            }
            return request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
                ? { protocolVersion: 1, projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {},
                    actionsById: { [qualifiedId]: daemonAction } }) }
                : answerActionSchemasRead(request);
        });
        let confirmations = 0;
        nestedActionConfirmation.onShow = (confirm, cancel) => {
            confirmations++;
            queueMicrotask(change === 'decline' || change === 'ask-cancel' ? cancel : confirm);
        };
        accountBrowserRelay.enabled = true;
        const withdrawProjection = isControl || addressed ? publishCommittedAppShellPluginUiProjection(() => projection) : () => {};
        onTestFinished(withdrawProjection);
        if (addressed) {
            const { createFrontDoorUiActionExecutor } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
            const execute = createFrontDoorUiActionExecutor(undefined, {
                serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId,
            });
            try {
                const refusal = await execute('action.invoke', { action: { pluginId, localId }, input }, {
                    externalActionTarget: { kind: 'machine', machineId: machine.id },
                }).then(() => null, (error: unknown) => error);
                expect(receivedAuthority).toBe('present_user');
                expect(carriedRequests).toHaveLength(2);
                expect(carriedRequests[0]?.result).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
                expect(carriedRequests[1]?.reviewDigest).toEqual(expect.any(String));
                expect({ confirmations, effects, secondArtifacts }).toEqual({ confirmations: 1, effects: 1, secondArtifacts: 0 });
                expect(refusal).toBeNull();
            } finally {
                accountBrowserRelay.enabled = false;
                nestedActionConfirmation.onShow = null;
                lifetime.retire();
                getStorage().setState(previous, true);
            }
            return;
        }
        if (askStop) {
            const { createPluginSurfaceActionControls } = await import('./pluginSurfaceActionControls');
            const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
            const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
            const requestSurface = { ...surfaceContext(), pluginId };
            const controls = createPluginSurfaceActionControls({ pluginId, surfaceId: requestSurface.surfaceId,
                hostAction: { execute: scopedHomeActionExecutor(lifetime.scope),
                    context: { serverId: home.id, runtimeAccountId: lifetime.scope.accountId } },
                resolveContributedAction: resolveExactClientAction(PluginProjectedActionV2Schema.parse(daemonAction)),
                readMountedActionMachineId: () => machine.id, projectionScope: lifetime.scope,
                signal: nativeCompletion.signal, isPageFromOwnComputer: () => true, isCurrent: lifetime.isCurrent, captureCurrentBinding: () => lifetime.isCurrent });
            const host = createPluginSurfaceHostApi({ surfaceContext: requestSurface, handlers: { actionControl: controls.handleRequest } });
            const carrier = await physicalHostApiCarrier('react-native', host, lifetime.isCurrent, 'plain', requestSurface);
            const onSettled = vi.fn();
            let pressed: Promise<void> | undefined;
            try {
                await carrier.api.actionControl({ action: { pluginId, localId }, presentation: { title: 'Run' } },
                    { prepare: () => ({ input }), onSettled }, { signal: stop.signal });
                pressed = controls.press(controls.getSnapshot()[0]!.id);
                const operation = () => operationHost!.store.list(operationScope).items[0];
                await vi.waitFor(() => expect(operation()?.state,
                    JSON.stringify({ carriedRequests, confirmations })).toBe('running'));
                expect(operation()?.requestId).not.toBe(carriedRequests[0]?.requestId);
                stop.abort();
                await vi.waitFor(() => expect(operation()?.state, JSON.stringify({ requestId: operation()?.requestId,
                    carriedRequests, methods: network.requests.map(request => request.method) })).toBe('cancelled'));
                await pressed;
                expect(onSettled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ok: false, errorCode: 'cancelled' }));
                expect(confirmations).toBe(1);
                expect(effects).toBe(1);
            } finally {
                nativeCompletion.abort();
                await pressed;
                controls.dispose(); host.dispose?.(); await carrier.dispose(); actionOperationStore.reset();
                accountBrowserRelay.enabled = false;
                nestedActionConfirmation.onShow = null;
                getStorage().setState(previous, true);
            }
            return;
        }
        const hook = await renderHook(() => useBoundPluginSurfaceController({ facts: {
            pluginId, contributionId: 'issue-assignee-picker', surfaceId: 'approved-picker', placement: 'appSurface', platform: 'web', channel: 'internal',
            machineId: machine.id, serverId: home.id, occurrenceId: runtime.readPluginOccurrenceId!(pluginId)!,
            // A bundled plugin's card names its packaged source, not a materialization.
            executionOrigin: hostedSession ? { serverIdentityId: callerOrigin.serverIdentityId,
                sourceRef: { pluginId, machineId: machine.id, sourceCustody: accountSource } } : callerOrigin,
            accountLifetime: lifetime, interactionEnabled: true, daemonInteractionEnabled: true,
            actionInputSelectionFactsKey: createPluginActionInputSelectionFactsPublication().publish({ targetPluginId: pluginId }),
            pluginUiProjection: projection, resolveContributedAction: resolveExactClientAction(action),
        } }));
        const { Action, PropertyList, useExecutePluginAction } = await import('@happier-dev/plugin-ui');
        const { PluginUiProvider } = await import('@happier-dev/plugin-ui/advanced');
        const controller = hook.getCurrent();
        if (change === 'hosted-web' || hostedSession || change === 'react-native' || programmaticAsk) {
            const unregisterSessionPort = hostedSession
                ? registerCurrentUiContextActionPort((invocationSurface, hostAction) => createCurrentUiContextVoiceToolPort({
                    invocationSurface, hostAction, readProjection: () => projection, readNavigationBinding: () => null,
                    reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
                })) : () => {};
            const carrier = await physicalHostApiCarrier(programmaticAsk ? 'react-native' : hostedSession ? 'hosted-web' : change, controller.hostApi, lifetime.isCurrent,
                'plain', controller.surfaceContext, true);
            try {
                if (programmaticAsk) {
                    const lifetimeOfCall = new AbortController();
                    const call = settleComposed(carrier.api.executeAction({ pluginId, localId }, input, {
                        signal: lifetimeOfCall.signal, externalActionTarget: { kind: 'machine', machineId: machine.id },
                    }));
                    try {
                        const request = await Promise.race([storedRequest, call.then(result => {
                            throw new Error(`Plugin settled before storing its Ask: ${JSON.stringify({ result, boundaryFailure,
                                dispatches, secondArtifacts, confirmations, receivedCaller, receivedAuthority,
                                rpcMethods: network.requests.map(request => request.method), carriedRequests })}`);
                        })]);
                        expect(receivedCaller).toMatchObject({ kind: 'plugin', pluginId });
                        expect(receivedAuthority).toBe('account_automation');
                        // Nobody pressed this, so what it starts on the computer is nobody's own start.
                        expect(receivedCaller).not.toHaveProperty('startedBy');
                        expect(request).toMatchObject({ status: 'open', requestedSurface: 'ui' });
                        expect(request.executionOriginV1).toBeUndefined();
                        expect({ confirmations, effects, secondArtifacts }).toEqual({ confirmations: 0, effects: 0, secondArtifacts: 1 });
                        const { readApprovalRequesterSurface } = await import('@/components/approvals/approvalRequesterLabels');
                        expect(readApprovalRequesterSurface(request, false)).toBe('');
                    } finally {
                        lifetimeOfCall.abort();
                        nativeCompletion.abort();
                        await call;
                    }
                    return;
                }
                const settled = await settleComposed(carrier.api.executeAction({ pluginId, localId }, input));
                if (hostedSession) expect(receivedRequester, JSON.stringify({ settled, boundaryFailure, dispatches, receivedMountedPress, receivedCaller })).toEqual({
                    serverId: 'srv_client_action', accountId: lifetime.scope.accountId,
                });
                expect({ effects, dispatches, secondArtifacts }).toEqual({ effects: 1, dispatches: 1, secondArtifacts: 0 });
                if (!hostedSession) expect(confirmations).toBe(0);
                expect(receivedAuthority).toBe('account_automation');
                // The computer runs this Action: a Workflow that it starts there is the person's own start.
                expect(receivedCaller).toMatchObject({ kind: 'plugin', pluginId, startedBy: 'user' });
            } finally {
                await carrier.dispose();
                unregisterSessionPort();
                accountBrowserRelay.enabled = false;
                nestedActionConfirmation.onShow = null;
                await hook.unmount();
                await activation?.composition.unload();
                lifetime.retire();
                getStorage().setState(previous, true);
            }
            return;
        }
        const surface = createPluginSurfaceContextFixture({ mount: { kind: 'destination',
            destination: { pluginId, localId: 'issue-assignee-picker' }, container: 'rightPane' }, target: { kind: 'app' } });
        const facade = createCanonicalPluginReactNativeHostApiAdapter({ surface, requestSurface: controller.surfaceContext,
            requestIdPrefix: 'picker-consent', installedMethods: controller.hostApi.admissionMethods,
            handleRequest: controller.hostApi.handleRequest });
        retireMount = facade.retire;
        let settledStatus = 'idle';
        let settledExecution: unknown;
        const unregisterControlPort = isControl
            ? registerCurrentUiContextActionPort((invocationSurface, hostAction) => createCurrentUiContextVoiceToolPort({
                invocationSurface, hostAction, readProjection: () => projection, readNavigationBinding: () => null,
                reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
            })) : () => {};
        function AssignmentPicker() {
            const action = useExecutePluginAction({ pluginId, localId });
            settledStatus = action.execution.status;
            settledExecution = action.execution;
            return React.createElement(PropertyList, { items: [{ id: 'assignee', label: 'Assignee', value: 'Unassigned',
                editor: { kind: 'choice', value: null, choices: [{ id: 'alice', label: 'Alice' }],
                    onCommit: async selected => { await action.execute({ ...input, assignee: selected }); } } }] });
        }
        function ContributedControl() {
            return React.createElement(Action.Control, { action: { pluginId, localId }, title: mountedReview ? 'Apply' : 'Assign reviewer',
                ...(usesInlineReview ? { reviewedInput: change === 'changed-control' ? { ...input, assignee: 'bob' } : input } : {}),
                controller: { prepare: () => ({ input }), onSettled: execution => {
                    settledExecution = execution;
                    settledStatus = execution.ok ? 'success' : 'error';
                } } });
        }
        const screen = await renderScreen(React.createElement(PluginUiProvider, { hostApi: facade.api, context: surface,
            ...(usesInlineReview && controller.actionControls ? { presentationHost: createMountedPluginUiPresentationHost(undefined, {
                actionControls: controller.actionControls,
            }) } : {}),
        },
            React.createElement(isControl ? ContributedControl : AssignmentPicker)));
        try {
            if (usesInlineReview) {
                await vi.waitFor(() => expect(controller.actionControls?.getSnapshot()).toHaveLength(1));
                const id = controller.actionControls!.getSnapshot()[0]!.id;
                await screen.pressByTestIdAsync(`plugin-surface-action-control:${id}`);
                await vi.waitFor(() => expect(settledStatus).not.toBe('idle'));
            } else await act(async () => {
                if (rawHost) {
                    const result = await machinePluginStructuredMessageActionExecute(machine.id, {
                        qualifiedActionId: buildQualifiedPluginContributionKey({ pluginId, localId }), input,
                        expectedContributorOccurrenceId: runtime.readPluginOccurrenceId!(pluginId)!, executionSurface: 'ui',
                        serverId: home.id, accountLifetime: lifetime, presentUserIntent: 'confirmed',
                    });
                    expect(result).toMatchObject({ supported: true, result: { ok: change === 'raw-host' } });
                } else if (isControl) {
                    const controls = controller.actionControls;
                    if (!controls) throw new Error('Mounted host Action controls missing');
                    expect(controls.getSnapshot()).toHaveLength(1);
                    await controls.press(controls.getSnapshot()[0]!.id);
                } else {
                    const editor = screen.root.findByType(PropertyList).props.items[0].editor;
                    await editor.onCommit('alice');
                }
            });
            if (change === 'changed-control') {
                expect(settledExecution).toMatchObject({ ok: false, errorCode: 'approval_stale', effectAttempted: false });
                expect(dispatches).toBe(0);
                expect({ confirmations, effects, secondArtifacts }).toEqual({ confirmations: 0, effects: 0, secondArtifacts: 0 });
                return;
            }
            if (change === 'ask-retired') {
                expect({ confirmations, effects, secondArtifacts }).toEqual({ confirmations: 1, effects: 1, secondArtifacts: 0 });
                expect(carriedRequests).toHaveLength(2);
                expect(carriedRequests[1]?.result).toMatchObject({ ok: true });
                // A submitted control keeps its receipt past mount retirement (3486c532d85), so the
                // author sees the carried success, never an unknown outcome or a second effect.
                expect(settledExecution).toMatchObject({ ok: true });
                expect(settledExecution).not.toHaveProperty('errorCode');
                return;
            }
            if (change === 'ask-cancel') {
                expect(settledExecution, JSON.stringify(carriedRequests)).toMatchObject({ ok: false, errorCode: 'approval_canceled', effectAttempted: false });
                expect(carriedRequests).toEqual([expect.objectContaining({ reviewDigest: undefined,
                    result: expect.objectContaining({ errorCode: 'action_interactive_review_required', details: expect.objectContaining({ reviewDigest: expect.any(String) }) }) })]);
                expect(controller.actionControls?.getSnapshot()[0]).toMatchObject({ busy: false });
                // The computer's review doesn't carry the author's question; the App reads it from its own declaration.
                expect(vi.mocked((await import('@/modal')).Modal.show).mock.calls.at(-1)?.[0]).toMatchObject({ chrome: { title: 'Assign reviewer?' } });
                expect({ confirmations, effects, secondArtifacts }).toEqual({ confirmations: 1, effects: 0, secondArtifacts: 0 });
                return;
            }
            if (change === 'none' || change === 'cold-declaration' || change === 'bundled' || change === 'source' || isControl) {
                const receiver = readObservedDaemonMergedProjectionCacheEntry({ machineId: machine.id, serverId: home.id,
                    accountLifetime: lifetime, sections: ['actionsById'] });
                expect(settledExecution, JSON.stringify({ confirmations, effects, secondArtifacts, receivedCaller, receivedAuthority, boundaryFailure, carriedRequests,
                    receiver: receiver && { kind: receiver.kind, reason: receiver.kind === 'error' ? receiver.reason : undefined },
                    daemonRequests: network.requests.map(request => ({ method: request.method, machineId: request.targetId })),
                    requests: network.httpRequests.map(request => ({ method: request.method, path: new URL(request.url).pathname })),
                    execution: settledExecution })).toMatchObject(isControl ? { ok: true } : { status: 'success' });
            }
            if (carriedReview) {
                expect(carriedRequests).toHaveLength(2);
                const [first, confirmed] = carriedRequests;
                expect(first!.result).toMatchObject({ errorCode: 'action_interactive_review_required', details: { reviewDigest: confirmed!.reviewDigest } });
                expect(confirmed!.reviewDigest).toEqual(expect.any(String));
                expect(confirmed!.requestId).not.toBe(first!.requestId);
            }
            expect({ settledStatus, effects, secondArtifacts }).toEqual(change === 'none' || change === 'cold-declaration' || change === 'bundled' || change === 'source' || change === 'raw-host' || isControl
                ? { settledStatus: change === 'raw-host' ? 'idle' : 'success', effects: 1, secondArtifacts: 0 }
                : { settledStatus: rawHost ? 'idle' : 'error', effects: 0, secondArtifacts: 0 });
            expect({ confirmations, execution: settledExecution }).toMatchObject({ confirmations: rawHost || mountedReview ? 0 : 1 });
            // Without the reviewed decision the serving Machine asks the person again.
            if (mountedReview) expect(receivedConfirmation).toMatchObject({ inputDigest: expect.any(String) });
            if (rawHost || isControl) {
                expect(receivedCaller).toEqual({ kind: 'host' });
                expect(receivedAuthority).toBe('present_user');
            } else if (change !== 'decline') {
                expect(receivedCaller).toMatchObject({ kind: 'plugin', pluginId, contributionLocalId: 'issue-assignee-picker' });
                expect(receivedAuthority).toBe('account_automation');
            }
        } finally {
            accountBrowserRelay.enabled = false;
            nestedActionConfirmation.onShow = null;
            unregisterControlPort();
            await screen.unmount(); await hook.unmount(); await activation?.composition.unload(); lifetime.retire(); getStorage().setState(previous, true);
        }
    }

    it.each(pickerCases)('$name', ({ change }) => runPicker(change));
    it('attributes the stored approval requested by a mounted plugin page without a press', () => runPicker('programmatic-ask'));
});

describe('action.invoke target occurrence through the real current-UI owner', () => {
    it.each(['exact', 'retired', 'conflict'] as const)('honors the wrapper occurrence expectation (%s)', async scenario => {
        const lifetime = clientAccountLifetime(rpcHomes.get('server-client-action')!.id);
        let effects = 0;
        const activation = createClientActionActivation({ pluginId: 'acme.exact-target', localId: 'read',
            accountPlacement: true, accountLifetime: lifetime, surfaces: ['ui'], accountHandler: () => { effects++; return { ok: true }; } });
        await activation.composition.unload();
        await activation.composition.reconcile([activation.activation]);
        const unregister = registerCurrentUiContextActionPort((surface, hostAction) => createCurrentUiContextVoiceToolPort({
            invocationSurface: surface, hostAction, readProjection: () => activation.projection, readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => ({ navigation: { area: 'settings', screen: 'plugins' }, commands: [] }),
                resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
        }));
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({ invokeContributedAction: request =>
            executeCurrentUiContextContributedAction(request, { execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: request.context }) }));
        try {
            const result = await executor.execute('action.invoke', { action: { pluginId: 'acme.exact-target', localId: 'read' },
                input: { issue: 'ISSUE-42' }, expectedContributorOccurrenceId: scenario === 'retired' ? 'retired-target' : activation.action.occurrenceId },
            { surface: 'ui', authority: 'present_user', serverId: lifetime.scope.serverId,
                ...(scenario === 'conflict' ? { expectedContributedActionOccurrenceId: 'different-host-target' } : {}) });
            expect({ ok: result.ok, effects }).toEqual({ ok: scenario === 'exact', effects: scenario === 'exact' ? 1 : 0 });
            if (!result.ok) expect(result.errorCode).toBe('plugin_action_generation_retired');
        } finally { unregister(); await activation.composition.unload(); lifetime.retire(); }
    });
});

describe('cold mounted caller Actions through the executable dispatcher', () => {
    it.each(['connectionDelete', 'bindingDelete'] as const)('acquires an unprojected same-plugin mutation before confirmation (%s)', async mutation => {
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/channels/src/manifest');
        const { CONVERSATION_MANAGEMENT_ACTION_IDS_V1, ConversationBindingDeleteInputV1Schema, ConversationBindingDeleteResultV1Schema,
            ConversationConnectionDeleteInputV1Schema, ConversationConnectionDeleteResultV1Schema } = await import('@happier-dev/channels-protocol/v1');
        const { normalizePluginUiProjection } = await import('@/sync/domains/plugins/ui/projection');
        const normalized = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!normalized.ok) throw new Error('Channels manifest must ingest');
        const identity = { pluginId: PLUGIN_MANIFEST.id, localId: CONVERSATION_MANAGEMENT_ACTION_IDS_V1[mutation] };
        const declaration = normalized.manifest.contributes.actions.find(action => action.id === identity.localId)!;
        const accountLifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier(rpcHomes.get('server-client-action')!.id));
        await publishManageMachine(accountLifetime.scope, 'machine-1');
        const executionOrigin = { ...clientActionExecutionOrigin(identity.pluginId), materializationRef: {
            ...clientActionExecutionOrigin(identity.pluginId).materializationRef, machineId: 'machine-1' } };
        const action = PluginProjectedActionV2Schema.parse({ ...resolveDaemonTargetAction(identity),
            title: declaration.title, scopes: declaration.scopes, surfaces: declaration.surfaces,
            execution: declaration.execution, dangerLevel: declaration.dangerLevel,
            confirmation: declaration.confirmation, confirmationWhen: declaration.confirmationWhen,
            readOnly: declaration.readOnly, sessionTarget: declaration.sessionTarget,
            occurrenceId: 'channels:71', executionOrigin });
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            actionsById: { [buildQualifiedPluginContributionKey(identity)]: action } });
        const mountedProjection = normalizePluginUiProjection(PluginProjectionV2Schema.parse({ v: 2, generation: 1 }), 'web');
        const rowId = '9d2a6b1e-6c1a-4b7d-9f31-1d4a6c8b2e70';
        const [value, result] = mutation === 'connectionDelete'
            ? [ConversationConnectionDeleteInputV1Schema.parse({ connectionId: rowId, expectedRevision: 1 }),
                ConversationConnectionDeleteResultV1Schema.parse({ kind: 'deletePending', connectionId: rowId, revision: 2, authorityEpoch: 1, acceptedPossibleLoss: false })]
            : [ConversationBindingDeleteInputV1Schema.parse({ bindingId: rowId, expectedRevision: 1 }),
                ConversationBindingDeleteResultV1Schema.parse({ kind: 'deletionPending' })];
        clientActionSchemasByQualifiedId.set(buildQualifiedPluginContributionKey(identity), {
            inputSchema: declaration.inputSchema, outputSchema: declaration.resultSchema });
        const writes: unknown[] = [];
        let describes = 0;
        daemonRpc.mockImplementation(async (request: { method: string; payload: unknown }) => {
            const schemas = answerActionSchemasRead(request);
            if (schemas !== undefined) return schemas;
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                describes++;
                return { protocolVersion: 1, projection };
            }
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
                const wire = DaemonPluginStructuredMessageActionExecuteRequestSchema.parse(request.payload);
                expect(wire.qualifiedActionId).toBe(buildQualifiedPluginContributionKey(identity));
                expect(wire.expectedContributorOccurrenceId).toBe('channels:71');
                writes.push(wire.input);
                return { ok: true, result };
            }
            throw new Error(`Unexpected RPC: ${request.method}`);
        });
        const controller = await renderHook(() => useBoundPluginSurfaceController({ facts: {
            pluginId: identity.pluginId, contributionId: 'channels', surfaceId: 'channels-page',
            placement: 'appSurface', platform: 'web', channel: 'internal', machineId: 'machine-1',
            serverId: accountLifetime.scope.serverId, occurrenceId: 'channels:71', executionOrigin, accountLifetime,
            actionInputSelectionFactsKey: createPluginActionInputSelectionFactsPublication().publish({ targetPluginId: identity.pluginId }),
            interactionEnabled: true, daemonInteractionEnabled: true, pluginUiProjection: mountedProjection,
            resolveContributedAction: createPluginUiProjectedActionResolver(mountedProjection.actionsById),
        } }));
        onTestFinished(() => controller.unmount());
        const mounted = controller.getCurrent();
        const confirmations: unknown[] = [];
        nestedActionConfirmation.onShow = confirm => { confirmations.push('confirmed'); confirm(); };
        onTestFinished(() => { nestedActionConfirmation.onShow = null; });
        const outcome = await mounted.hostApi.handleRequest({ version: 1, requestId: `source-${mutation}`,
            surface: mounted.surfaceContext, method: 'executeAction', payload: { action: identity, input: value } });
        expect(outcome).toEqual(result);
        expect(confirmations).toHaveLength(1);
        expect(writes).toEqual([value]);
        // A later operation at the same projection revision acquires from the
        // held answer; an advanced revision describes again.
        const execute = async (requestId: string) => await mounted.hostApi.handleRequest({ version: 1, requestId,
            surface: mounted.surfaceContext, method: 'executeAction', payload: { action: identity, input: value } });
        await expect(execute(`source-${mutation}-again`)).resolves.toEqual(result);
        expect({ describes, writes: writes.length }).toEqual({ describes: 1, writes: 2 });
        const { publishMachineContributionRegistryProjectionInvalidation } = await import('@/sync/ops/machineContributionRegistryProjectionRevision');
        publishMachineContributionRegistryProjectionInvalidation({ machineId: 'machine-1', serverId: accountLifetime.scope.serverId }, 'refresh');
        await expect(execute(`source-${mutation}-revised`)).resolves.toEqual(result);
        expect({ describes, writes: writes.length }).toEqual({ describes: 2, writes: 3 });
    });
    it.each(['delayed', 'pending', 'read-unavailable', 'absent', 'invalid'] as const)('settles the %s Channels attach projection for a createdHere SCM card without replaying attach', async readiness => {
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/channels/src/manifest');
        const { TriageScmPullRequestCard } = await import('../../../../../../packages/plugins/triage/src/ui/scmPullRequestCard');
        const { PluginUiProvider } = await import('../../../../../../packages/plugin-ui/src/components/PluginUiProvider');
        const { normalizePluginUiProjection } = await import('@/sync/domains/plugins/ui/projection');
        const identity = { pluginId: PLUGIN_MANIFEST.id, localId: 'session-pull-request-binding-v1' };
        const ingested = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!ingested.ok) throw new Error('Channels manifest must ingest');
        const declaration = ingested.manifest.contributes.actions!.find(action => action.id === identity.localId)!;
        clientActionSchemasByQualifiedId.set(`${identity.pluginId}/${identity.localId}`, {
            inputSchema: declaration.inputSchema, outputSchema: declaration.outputSchema,
        });
        const action = PluginProjectedActionV2Schema.parse({ ...resolveDaemonTargetAction(identity),
            surfaces: declaration.surfaces, dangerLevel: declaration.dangerLevel, readOnly: declaration.readOnly,
            confirmation: declaration.confirmation, confirmationWhen: declaration.confirmationWhen, sessionTarget: declaration.sessionTarget });
        const machineProjection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            actionsById: { [`${identity.pluginId}/${identity.localId}`]: action } });
        const machineUiProjection = normalizePluginUiProjection(machineProjection, 'web');
        const { projectedActionToDefinition } = await import('@/components/appShell/currentUiContext/contributedActionDefinition');
        let finishProjection!: () => void;
        const projectionReady = new Promise<void>(resolve => { finishProjection = resolve; });
        onTestFinished(finishProjection);
        const requests: string[] = [];
        const projectionUnavailable = readiness === 'absent' || readiness === 'invalid';
        let connectionPending = readiness === 'pending' || projectionUnavailable;
        daemonRpc.mockImplementation(async (request: { method: string; payload: unknown }) => {
            const schemas = answerActionSchemasRead(request);
            if (schemas !== undefined) return schemas;
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                requests.push('projection');
                if (readiness === 'pending' && connectionPending) throw new Error('Machine connection pending');
                await projectionReady;
                if (readiness === 'invalid') return { protocolVersion: 1, projection: { v: 'invalid' } };
                return { protocolVersion: 1, projection: readiness === 'absent'
                    ? PluginProjectionV2Schema.parse({ v: 2, generation: 1 }) : machineProjection };
            }
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
                requests.push('attach');
                const wire = DaemonPluginStructuredMessageActionExecuteRequestSchema.parse(request.payload);
                expect(wire.qualifiedActionId).toBe(`${identity.pluginId}/${identity.localId}`);
                expect(wire.input).toEqual({ kind: 'attach', sessionId: 'created-session', pullRequestUrl: 'https://github.com/acme/widgets/pull/60' });
                return { ok: true, result: { kind: 'attached', bindingId: 'binding-60' } };
            }
            throw new Error(`Unexpected RPC: ${request.method}`);
        });
        const accountLifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier(rpcHomes.get('server-client-action')!.id));
        const projection = normalizePluginUiProjection(PluginProjectionV2Schema.parse({ v: 2, generation: 1 }), 'web');
        const surface = createPluginSurfaceContextFixture({ mount: { kind: 'destination',
            destination: { pluginId: 'happier.triage', localId: 'scm-pull-request' }, container: 'rightPane' },
            target: { kind: 'session', sessionId: 'created-session' }, accountScope: accountLifetime.scope });
        const requestSurface = {
            pluginId: 'happier.triage', contributionId: 'scm-pull-request', surfaceId: 'created-scm-card',
            placement: 'sessionPane', platform: 'web', channel: 'internal', sessionId: 'created-session', resourceScope: [], diagnostics: [],
        } as const satisfies PluginUiSurfaceContextV1;
        let admittedInvocations = 0;
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            listContributedActionDefinitions: () => [projectedActionToDefinition(
                machineUiProjection.actionsById[`${identity.pluginId}/${identity.localId}`]!, machineUiProjection)],

            resolveSessionReference: async ({ sessionId }) => ({ kind: 'unique',
                address: { serverId: accountLifetime.scope.serverId, sessionId: sessionId! } }),
            invokeContributedAction: request => {
                expect(++admittedInvocations).toBe(1);
                expect(request.context.sessionTargetsV1).toBeDefined();
                return executeCurrentUiContextContributedAction(request, {
                    execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: request.context,
                });
            },
        }));
        const api = createPluginSurfaceActionHostApiImpl({ surfaceContext: requestSurface,
            isConnectionPending: () => connectionPending,
            callerSourceCustody: { kind: 'development', registeredRootId: 'triage-root' },
            hostAction: { execute: Object.assign(executor.execute, { prepare: executor.prepare }),
                context: { serverId: accountLifetime.scope.serverId, defaultSessionId: 'created-session' } },
            callerBinding: mountedCallerBinding({ pluginId: 'happier.triage', contributionLocalId: 'scm-pull-request' }),
            contributedAction: { machineId: 'machine-1', serverId: accountLifetime.scope.serverId, accountLifetime },
            resolveContributedAction: createPluginUiProjectedActionResolver(projection.actionsById) });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface,
            requestSurface,
            installedMethods: api.installedMethods, handleRequest: api.handleRequest });
        onTestFinished(() => { adapter.dispose(); api.dispose?.(); });
        const { createSessionGitPullRequest } = await import('@/components/sessions/panes/git/pullRequest/createSessionGitPullRequest');
        const { resolveGitPullRequestFormAfterCreate } = await import('@/components/sessions/panes/git/pullRequest/gitPullRequestFormState');
        const { projectManager } = await import('@/sync/runtime/orchestration/projectManager');
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const scm = await import('@/sync/ops/sessionScm');
        // Only the SCM RPC is replaced. Creation, form result, mounted card,
        // automatic effect and contributed Action admission all remain real.
        const createRpc = vi.spyOn(scm, 'sessionScmPullRequestOpenOrReuse').mockResolvedValue({
            success: true, reused: false, nextAction: { kind: 'none' }, pullRequest: {
                provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com', nameWithOwner: 'acme/widgets' },
                number: 60, url: 'https://github.com/acme/widgets/pull/60', title: 'Created PR', baseBranch: 'main', headBranch: 'topic', state: 'open',
            } });
        projectManager.addSession(createSessionFixture({ id: 'created-session', metadata: {
            machineId: 'machine-1', path: '/repo', host: 'fixture', version: '1' } }));
        onTestFinished(() => { createRpc.mockRestore(); projectManager.removeSession('created-session'); });
        const outcome = await createSessionGitPullRequest({ sessionId: 'created-session', machineReachable: true, draftSupported: true,
            request: { base: 'main', head: 'topic', title: 'Created PR', body: '', draft: false }, state: {
                beginSessionProjectScmOperation: (sessionId, operation) => projectManager.beginSessionProjectScmOperation(sessionId, operation),
                finishSessionProjectScmOperation: (sessionId, operationId) => projectManager.finishSessionProjectScmOperation(sessionId, operationId),
                updateSessionProjectScmOperationProgress: (sessionId, operationId, progress) => projectManager.updateSessionProjectScmOperationProgress(sessionId, operationId, progress),
                appendSessionProjectScmOperation: (sessionId, entry) => projectManager.appendSessionProjectScmOperation(sessionId, entry),
            } });
        const created = resolveGitPullRequestFormAfterCreate(outcome).created;
        expect(created).not.toBeNull();
        expect(createRpc).toHaveBeenCalledTimes(1);
        const failures: unknown[] = [];
        const results: unknown[] = [];
        const hostApi: PluginUiHostApi = { ...adapter.api,
            executeAction: async (action, value, options) => {
                try {
                    const result = await adapter.api.executeAction(action, value, options);
                    results.push(result);
                    return result;
                }
                catch (error) { failures.push(error); throw error; }
            },
            // Resource and Session transport ports are genuine host boundaries.
            readResource: async () => {
                if (readiness === 'read-unavailable') throw new PluginError({ code: 'unavailable', retryable: false,
                    details: { requestId: 'r110-resource-read' },
                    diagnostics: [{ code: 'plugin_resource_transport_unavailable', severity: 'error' }] });
                return { contentType: 'application/json', digest: `sha256:${'a'.repeat(64)}`,
                    bytes: new TextEncoder().encode(JSON.stringify({ kind: 'ready', sessionId: 'created-session', pullRequests: [] })) };
            },
            watchResource: async () => ({ dispose() {} }),
            readSession: async () => null, watchSession: async () => ({ dispose() {} }),
        };
        const render = () => React.createElement(PluginUiProvider, { hostApi, context: surface },
            React.createElement(TriageScmPullRequestCard, { signal: new AbortController().signal,
                launchInput: { homeServerId: accountLifetime.scope.serverId, origin: 'createdHere', pullRequest: created! } }));
        const screen = await renderScreen(render());
        onTestFinished(() => screen.unmount());
        await vi.waitFor(() => expect(requests).toEqual(['projection']));
        if (readiness === 'pending') {
            // The connection owner pushes readiness. No author retry and no
            // already-entered attach is replayed at this boundary.
            connectionPending = false;
            api.notifyConnectionSettled?.();
            await vi.waitFor(() => expect(requests).toEqual(['projection', 'projection']));
        }
        finishProjection();
        if (projectionUnavailable) {
            // An empty section or malformed answer is settled unavailable even
            // while an unrelated Machine prerequisite still reports loading.
            await vi.waitFor(() => expect(failures).toHaveLength(1));
            expect(failures[0]).toMatchObject({ code: 'unavailable', details: { requestId: expect.any(String) },
                diagnostics: [{ code: 'plugin_surface_action_projection_unavailable', severity: 'error' }] });
            expect(results).toEqual([]);
            expect(requests).toEqual(['projection']);
            expect(admittedInvocations).toBe(0);
            return;
        }
        await vi.waitFor(() => {
            expect(failures).toEqual([]);
            expect(results).toEqual([{ kind: 'attached', bindingId: 'binding-60' }]);
        });
        await screen.update(render());
        expect(failures).toEqual([]);
        expect(admittedInvocations).toBe(1);
        expect(requests).toEqual(readiness === 'pending' ? ['projection', 'projection', 'attach'] : ['projection', 'attach']);
    });
    it('settles the actual Triage PR54 link and Resource refresh through mounted Account and Machine dispatch', async () => {
        const { Session } = await import('node:inspector/promises');
        await import('@/sync/syncEngine');
        const { createSessionReadBatchFetchBoundary } = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/triage/src/manifest');
        const { activate } = await import('../../../../../../packages/plugins/triage/src/accountRuntime');
        const { PLUGIN_MANIFEST: githubManifest } = await import('../../../../../../packages/plugins/scm-github/src/manifest');
        const { GITHUB_TRIAGE_ACTION_IDS_V1 } = await import('../../../../../../packages/plugins/scm-github/src/triage/contribution');
        const { githubNativeReadActionId } = await import('../../../../../../packages/plugins/scm-github/src/triage/readActions');
        const sourceReadAction = githubNativeReadActionId(GITHUB_TRIAGE_ACTION_IDS_V1.readSessionLinks);
        const { GITHUB_CONNECTED_ACCOUNT_PURPOSE, GITHUB_CONNECTED_ACCOUNT_ID } = await import('../../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts');
        const { encodeGithubTriageConfiguration } = await import('../../../../../../packages/plugins/scm-github/src/triage/configuration');
        const { CORPUS_SOURCE_INSTANCE_LIFECYCLE, CORPUS_IDENTITY_TAG_LENGTH } = await import('../../../../../../packages/plugins/triage/src/corpus/collections/ids');
        const { normalizePluginUiProjection } = await import('@/sync/domains/plugins/ui/projection');
        const { DaemonPluginUiTargetedContributionsReadResponseSchema, DaemonContributionRegistryProjectionDescribeResponseSchema,
            DaemonPluginActionSchemasReadResponseSchema, DaemonPluginUiResourceWatchOpenResponseSchema,
            DaemonPluginUiResourceWatchNextResponseSchema, DaemonPluginUiResourceWatchCloseResponseSchema,
        } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
        const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
        const { TriageConfiguredSourceInstanceV1Schema, TriageSourceReadSessionLinksResultV1Schema,
            TriageSourceLinkSessionResultV1Schema } = await import('@happier-dev/triage-protocol/v1');
        const { normalizePluginAccountCollectionContractsV1, PluginCollectionQueryRequestV1Schema,
            PluginCollectionQueryResultV1Schema, PluginCollectionGetResultV1Schema,
            PluginCollectionContractReadRequestV1Schema, PluginCollectionContractReadResultV1Schema } = await import('@happier-dev/protocol/plugins/data/collectionsV1');
        const { encodePluginCollectionLogicalValueV1 } = await import('@happier-dev/protocol/plugins/data/collectionLogicalCodecV1');
        const { compilePluginJsonSchema } = await import('@happier-dev/protocol/plugins/actions/json-schema-validation');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } = await import('@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1');
        const { createSessionFixture, createPlainSessionByIdResponseFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { createPlainMachineRowFixture, createMachineReadBatchResponseFixture, createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const pluginId = PLUGIN_MANIFEST.id;
        const localId = 'sessions/link-entry-v1';
        const sessionId = 'cmvwnqhz7008hmczhhd7ns2hi';
        const sourceInstanceId = 'e8be844f-e132-4f0c-97bd-da5b749fc44b';
        const input = { v: 1, sessionId, entryRef: { source: { pluginId: githubManifest.id, localId: 'github-forge' },
            kindId: 'pull-request', collisionScope: 'github:1424792902', entryId: '54' }, sourceInstanceId,
            display: { locator: { v: 1, displayPath: 'happier-dev/triage-qa-sandbox#54', routingToken: 'happier-dev/triage-qa-sandbox' },
                scopeLabel: 'happier-dev/triage-qa-sandbox' } };
        const accountLifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier(rpcHomes.get('server-client-action')!.id));
        const previous = getStorage().getState();
        const normalized = ingestPluginManifestV2(PLUGIN_MANIFEST);
        const normalizedGithub = ingestPluginManifestV2(githubManifest);
        if (!normalized.ok || !normalizedGithub.ok) throw new Error('Canonical manifests must ingest');
        const contracts = normalizePluginAccountCollectionContractsV1({ pluginId,
            contributions: normalized.manifest.contributes.accountCollections });
        const refs = contracts.map(({ pluginId, collectionId, schemaVersion, contractDigest }) => ({ pluginId, collectionId, schemaVersion, contractDigest }));
        const availability = { scope: accountLifetime.scope, snapshot: {
            availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId, response: {
                availabilityCursor: 1, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
                intent: { pluginId, desiredVersion: PLUGIN_MANIFEST.version, enabled: true,
                    offlineUiHosting: 'disabled', writableCollections: refs, revision: 'one' },
                release: { ref: { pluginId, version: PLUGIN_MANIFEST.version }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                    normalizedManifest: normalized.manifest, collectionContracts: refs, uiSlots: [],
                    packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
            } }],
        } } satisfies Parameters<typeof replacePluginAccountAvailabilityProjection>[0];
        replacePluginAccountAvailabilityProjection(availability);
        const selected = readPluginAccountAvailability(accountLifetime.scope).readCurrentAccountExecution(pluginId);
        if (selected.kind !== 'available') throw new Error('Expected declared Triage Account occurrence');
        const declaration = normalized.manifest.contributes.actions.find(action => action.id === localId)!;
        if (declaration.execution.target !== 'account') throw new Error('Expected portable link Action');
        const artifactGraph = PluginUiArtifactsManifestEntryV2Schema.parse({ ...CLIENT_ACTION_ARTIFACT_GRAPH,
            artifactId: declaration.execution.account.artifactId, executable: { exports: [declaration.execution.account.exportName] },
            entry: `react-native/${declaration.execution.account.artifactId}/entry.cjs.bundle`,
            files: CLIENT_ACTION_ARTIFACT_GRAPH.files.map(file => ({ ...file,
                relativePath: `react-native/${declaration.execution.account.artifactId}/entry.cjs.bundle` })) });
        const activation = createClientActionActivation({ pluginId, localId, accountPlacement: true,
            accountLifetime, accountManifest: normalized.manifest, occurrenceId: selected.custodyId,
            artifactGraph, accountActivate: activate });
        const origin = clientActionExecutionOrigin(githubManifest.id);
        const executionOrigin = { ...origin, materializationRef: { ...origin.materializationRef, machineId: 'provider-machine' } };
        // The daemon fixture exposes the native implementation as the source
        // role, with the role's public surfaces instead of the relay leaf's.
        const sourceReadSurfaces = normalizedGithub.manifest.contributes.actions
            .find(action => action.id === GITHUB_TRIAGE_ACTION_IDS_V1.readSessionLinks)!.surfaces;
        const githubDeclarations = normalizedGithub.manifest.contributes.actions.map(action =>
            action.id === sourceReadAction ? { ...action, surfaces: sourceReadSurfaces }
                // The Account runs GitHub's link itself; here the Machine owns the write as it owns the read above.
                : action.id === GITHUB_TRIAGE_ACTION_IDS_V1.linkSession ? { ...action, execution: { target: 'daemon' as const } } : action);
        const githubActions = Object.fromEntries(githubDeclarations.filter(action =>
            action.id === GITHUB_TRIAGE_ACTION_IDS_V1.linkSession || action.id === sourceReadAction).map(action => {
            const projected = PluginProjectedActionV2Schema.parse({ ...resolveDaemonTargetAction({ pluginId: githubManifest.id, localId: action.id }),
                title: action.title, scopes: action.scopes, surfaces: action.surfaces, execution: action.execution,
                dangerLevel: action.dangerLevel, confirmation: action.confirmation, readOnly: action.readOnly, sessionTarget: action.sessionTarget,
                occurrenceId: 'pr54-github-current', executionOrigin });
            clientActionSchemasByQualifiedId.set(`${githubManifest.id}/${action.id}`, {
                inputSchema: action.inputSchema, ...(action.resultSchema ? { outputSchema: action.resultSchema } : {}),
            });
            return [`${githubManifest.id}/${action.id}`, projected];
        }));
        const published = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            installedPackagesById: { [githubManifest.id]: { id: githubManifest.id, displayName: 'GitHub',
                version: githubManifest.version, enabled: true, source: { kind: 'local', locator: '/plugins/github' },
                occurrenceId: 'pr54-github-current', executionOrigin, declaresContributionPoints: false } },
            actionsById: githubActions, familiesById: {},
        });
        // Privacy-projected r3 records contain request methods, IDs and timing,
        // but no response bodies; this is not a recorded-response replay.
        // These are explicitly CONSTRUCTED schema-valid HTTP/RPC fixtures;
        // the production Account handler, admission, schemas and Resource stay real.
        const configured = TriageConfiguredSourceInstanceV1Schema.parse({ v: 1,
            instance: { source: input.entryRef.source, sourceInstanceId },
            binding: { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: { service: { pluginId: githubManifest.id, localId: GITHUB_CONNECTED_ACCOUNT_ID }, accountId: 'pr54-fixture' } },
            localInstanceKey: 'github.com', configuration: { v: 1,
                token: encodeGithubTriageConfiguration({ v: 1, scope: { kind: 'repository', repositoryKey: 'happier-dev/triage-qa-sandbox' } }) } });
        const contract = contracts.find(contract => contract.collectionId === 'source-instances')!;
        const encoded = encodePluginCollectionLogicalValueV1({ writePolicy: null, contract, isValidLogicalValue: compilePluginJsonSchema(contract.schema),
            value: { instanceTag: 'a'.repeat(CORPUS_IDENTITY_TAG_LENGTH), sourceQualifiedId: `${githubManifest.id}/github-forge`,
                lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 1, configured }, encryptionMode: 'plain', material: null,
            randomBytes: length => new Uint8Array(length) });
        if (encoded.status !== 'encoded') throw new Error(`Configured source fixture: ${encoded.reason}`);
        const sourceRow = { rowId: encoded.rowId, revision: 1, content: encoded.content, projection: encoded.projection };
        const features = createRootLayoutFeaturesResponse({ capabilities: {
            serverIdentity: { serverIdentityId: accountLifetime.scope.serverId },
            accountStoredContentCompatibility: { v: 1, minimumProtocolVersion: 2,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION.protocolVersion,
                declarationTransport: 'http-header-and-socket-auth-v1' },
        } });
        // A Home's stored Session carries its Home; the exact Session Machine target resolves only through it.
        const session = createSessionFixture({ id: sessionId, encryptionMode: 'plain',
            metadata: { machineId: 'provider-machine', path: '/repos/triage-qa-sandbox' } });
        getStorage().setState({ profileScope: accountLifetime.scope, sessionLocalStateScope: accountLifetime.scope,
            sessions: { ...previous.sessions, [sessionId]: session } });
        // The Session's Machine target resolves through the Home's published Machine inventory.
        await publishMachineInventoryForTest(accountLifetime.scope, [createHydratedPlainMachineFixture({
            id: 'provider-machine', accountId: accountLifetime.scope.accountId, machine: { activeAt: Date.now() } })]);
        const counts = new Map<string, number>();
        const count = (key: string) => { counts.set(key, (counts.get(key) ?? 0) + 1); };
        let failRepeatedMachineAdmission: (error: Error) => void = () => {};
        const repeatedMachineAdmission = new Promise<never>((_, reject) => { failRepeatedMachineAdmission = reject; });
        const machineRows = new Map<string, ReturnType<typeof createPlainMachineRowFixture>>();
        network.setHttpResponder(createSessionReadBatchFetchBoundary(async (url, init) => {
            const path = new URL(String(url)).pathname;
            count(`http:${path}`);
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
            if (path === `/v2/sessions/${sessionId}`) return Response.json(createPlainSessionByIdResponseFixture(session));
            if (path === '/v1/machines/read-batch') {
                // Test-only escape for the reproduced pre-source admission recursion
                // (2,019 reads in 8.8 seconds), not a product read budget.
                if (counts.get(`http:${path}`) === 32 && !counts.get(`rpc:${RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE}`)) {
                    console.info('PR54 repeated Session admission', JSON.stringify(Object.fromEntries(counts)));
                    failRepeatedMachineAdmission(new Error('Session admission did not converge before the source operation: 32 physical Machine reads'));
                }
                return createMachineReadBatchResponseFixture(init?.body, id => {
                    let row = machineRows.get(id);
                    if (!row) { row = createPlainMachineRowFixture({ id, accountId: accountLifetime.scope.accountId }); machineRows.set(id, row); }
                    return row;
                });
            }
            if (path === '/v1/plugins/data/contract') {
                const { ref } = PluginCollectionContractReadRequestV1Schema.parse(JSON.parse(String(init?.body)));
                const contract = contracts.find(contract => contract.collectionId === ref.collectionId);
                return Response.json(PluginCollectionContractReadResultV1Schema.parse({ access: 'writable', contract }));
            }
            if (path === '/v1/plugins/data/query') {
                const request = PluginCollectionQueryRequestV1Schema.parse(JSON.parse(String(init?.body)));
                count(`collection:${request.collectionId}:${request.indexId}`);
                return Response.json(PluginCollectionQueryResultV1Schema.parse({ rows: request.collectionId === 'source-instances' ? [sourceRow] : [], changeCursor: 1 }));
            }
            if (path === '/v1/plugins/data/get') return Response.json(PluginCollectionGetResultV1Schema.parse({ row: null, absenceEpoch: 0 }));
            return createEmptyAccountBootstrapHttpResponse(path, init);
        }));
        let linked = false;
        let changed: (() => void) | undefined;
        const pendingWatchers = new Map<string, () => void>();
        // This transport fixture contributes the real native reader directly.
        // The portable GitHub Account relay is exercised by its placement suite.
        const githubContributions = normalizedGithub.manifest.contributes.targetedPluginContributions
            .filter(contribution => contribution.target.pluginId === pluginId)
            .map(contribution => contribution.operations.readSessionLinks
                ? { ...contribution, operations: { ...contribution.operations, readSessionLinks: sourceReadAction } }
                : contribution);
        const targetedActionIds = new Set(githubContributions.flatMap(contribution => Object.values(contribution.operations)));
        const targetedRendererIds = new Set(githubContributions.flatMap(contribution => Object.values(contribution.surfaces ?? {})
            .flatMap(surface => [surface.renderer, ...(surface.fallbackRenderers ?? [])])));
        // Match the daemon producer's requested-target slice, including referenced declarations.
        const targetedResponse = DaemonPluginUiTargetedContributionsReadResponseSchema.parse({
            status: 'sourceDeclarations', pluginId, sourceDeclarations: [{ occurrenceId: 'pr54-github-current',
                sourceCustody: { kind: 'development', registeredRootId: 'pr54-github-root' },
                manifest: { id: githubManifest.id, contributes: {
                    actions: githubDeclarations.filter(action => targetedActionIds.has(action.id)),
                    pluginContributionPoints: [], targetedPluginContributions: githubContributions,
                    ui: { renderers: normalizedGithub.manifest.contributes.ui.renderers.filter(renderer => targetedRendererIds.has(renderer.id)) } } } },
                { occurrenceId: 'pr54-triage-machine-current', sourceCustody: { kind: 'development', registeredRootId: 'pr54-triage-root' },
                    manifest: { id: pluginId, contributes: { actions: [], pluginContributionPoints: [], targetedPluginContributions: [], ui: { renderers: [] } } } }],
        });
        const describeResponse = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection: published });
        const schemasResponses = new Map([...clientActionSchemasByQualifiedId].map(([id, schemas]) => [id,
            DaemonPluginActionSchemasReadResponseSchema.parse({ ok: true, ...schemas })]));
        const closedResponse = DaemonPluginUiResourceWatchCloseResponseSchema.parse({ ok: true, closed: true });
        daemonRpc.mockImplementation(async (request: { method: string; payload: unknown }) => {
            count(`rpc:${request.method}`);
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return describeResponse;
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) return targetedResponse;
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) return schemasResponses.get(
                (request.payload as { qualifiedActionId: string }).qualifiedActionId);
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN) return DaemonPluginUiResourceWatchOpenResponseSchema.parse({ ok: true,
                subscriptionId: (request.payload as { subscriptionId: string }).subscriptionId });
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_NEXT) {
                const subscriptionId = (request.payload as { subscriptionId: string }).subscriptionId;
                return await new Promise(resolve => {
                    const publish = () => resolve(DaemonPluginUiResourceWatchNextResponseSchema.parse({
                        ok: true, status: 'event', event: { version: 1, subscriptionId, kind: 'readInvalidated' } }));
                    pendingWatchers.set(subscriptionId, publish);
                    changed = () => { for (const publish of pendingWatchers.values()) publish(); pendingWatchers.clear(); };
                });
            }
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_CLOSE) return closedResponse;
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
                const action = DaemonPluginStructuredMessageActionExecuteRequestSchema.parse(request.payload);
                count(`source:${action.qualifiedActionId}`);
                if (action.qualifiedActionId === `${githubManifest.id}/${GITHUB_TRIAGE_ACTION_IDS_V1.linkSession}`) {
                    linked = true; changed?.();
                    return DaemonPluginStructuredMessageActionExecuteResponseSchema.parse({ ok: true,
                        result: TriageSourceLinkSessionResultV1Schema.parse({ status: 'linked' }) });
                }
                if (action.qualifiedActionId === `${githubManifest.id}/${sourceReadAction}`) {
                    expect(action.input).toMatchObject({ sessionIds: [sessionId] });
                    return DaemonPluginStructuredMessageActionExecuteResponseSchema.parse({
                        ok: true, result: TriageSourceReadSessionLinksResultV1Schema.parse({
                            kind: 'sessionSet', slices: [{ sessionId, result: { kind: 'complete', links: linked ? [{
                                localRef: { kindId: input.entryRef.kindId, collisionScope: input.entryRef.collisionScope, entryId: input.entryRef.entryId },
                                sessionId, linkedAtMs: 1, displayPath: input.display.locator.displayPath, locator: input.display.locator,
                            }] : [] } }],
                        }),
                    });
                }
                throw new Error(`Unexpected source Action ${action.qualifiedActionId}`);
            }
            throw new Error(`Unexpected physical RPC ${request.method}`);
        });
        await activation.composition.unload();
        await activation.composition.reconcile([activation.activation]);
        expect(await getServerFeaturesSnapshot({ serverId: accountLifetime.scope.serverId, force: true })).toMatchObject({ status: 'ready' });
        const projection = activation.projection;
        const withdrawProjection = publishCommittedAppShellPluginUiProjection(() => projection);
        // Match the Session SCM mount: Account renderer custody and the
        // Session's Machine describe, whose Resource rows have no Account stamp.
        const triageOrigin = { ...executionOrigin, materializationRef: { ...executionOrigin.materializationRef, pluginId } };
        const machineProjection = normalizePluginUiProjection(PluginProjectionV2Schema.parse({
            ...published,
            installedPackagesById: { ...published.installedPackagesById, [pluginId]: {
                id: pluginId, displayName: resolvePluginLocalizedStringV2Text(PLUGIN_MANIFEST.displayName), version: PLUGIN_MANIFEST.version,
                enabled: true, source: { kind: 'local', locator: '/plugins/triage' },
                occurrenceId: 'pr54-triage-machine-current', executionOrigin: triageOrigin,
            } },
            resourcesById: Object.fromEntries(normalized.manifest.contributes.resources.map(resource => [
                `${pluginId}/${resource.id}`, { id: resource.id, pluginId, resourceKind: resource.kind,
                    occurrenceId: 'pr54-triage-machine-current', executionOrigin: triageOrigin,
                    ...('path' in resource ? { path: resource.path } : {}),
                    ...('scope' in resource ? { scope: resource.scope } : {}),
                    contentType: resource.contentType, execution: resource.execution },
            ])),
        }), 'web', undefined, { resourceDeclarations: 'complete' });
        const accountProjection = readPluginAccountAvailability(accountLifetime.scope).readAccountUiProjection();
        const resourceDeclarations = { ...machineProjection.resourcesById, ...accountProjection?.resourcesById };
        expect(resourceDeclarations[`${pluginId}/session-links-v1`]).toMatchObject({
            occurrenceId: selected.custodyId, execution: { target: 'account' },
        });
        const controller = createBoundPluginSurfaceController({ facts: {
            pluginId, contributionId: 'scm-pull-request', surfaceId: 'surfacePlacement:happier.triage:scm-pull-request',
            placement: 'sessionPane', platform: 'web', channel: 'internal', sessionId,
            machineId: 'provider-machine', serverId: accountLifetime.scope.serverId,
            occurrenceId: selected.custodyId,
            accountExecutionOrigin: { ...accountLifetime.scope, custodyId: selected.custodyId, sourceCustody: selected.sourceCustody },
            accountLifetime, interactionEnabled: true, daemonInteractionEnabled: true,
            resourceCapability: { readable: false, dynamic: false }, pluginUiProjection: machineProjection, resourceDeclarations,
        } });
        onTestFinished(() => controller.dispose());
        const resourceStore = controller.resourceStore;
        if (!resourceStore) throw new Error('Expected declared Account Resource store');
        const entry = resourceStore.getEntry('session-links-v1');
        let snapshotPublications = 0;
        let renders = 0;
        const subscribe = (listener: () => void) => entry.subscribe(() => { snapshotPublications++; listener(); }, true);
        const decode = () => {
            const snapshot = entry.getSnapshot();
            if (!snapshot.value) return { error: snapshot.error, pending: snapshot.pending };
            return JSON.parse(new TextDecoder().decode(snapshot.value.bytes));
        };
        const inspector = new Session();
        inspector.connect();
        await inspector.post('Profiler.enable');
        await inspector.post('Profiler.start');
        let unmount = async () => {};
        try {
            await Promise.race([repeatedMachineAdmission, (async () => {
                console.info('PR54 composed phase: Resource.mount');
                const hook = await renderHook(() => { renders++; return React.useSyncExternalStore(subscribe, entry.getSnapshot); });
                unmount = hook.unmount;
                await act(async () => {
                    await vi.waitFor(() => expect(decode(), JSON.stringify(Object.fromEntries(counts))).toMatchObject({ links: [] }));
                    await vi.waitFor(() => expect(entry.getSnapshot().subscription).toBe('live'));
                });
                console.info('PR54 composed observation admission', JSON.stringify({
                    subscription: entry.getSnapshot().subscription, error: entry.getSnapshot().error,
                    baseline: decode(), counts: Object.fromEntries(counts),
                }));
                console.info('PR54 composed phase: link.dispatch');
                await act(async () => {
                    expect(await dispatchPluginResolvedSemanticCommand({ projection, callerPluginId: pluginId,
                        command: { kind: 'executeAction', action: { pluginId, localId }, input },
                        scopedLaunchFacts: { serverId: accountLifetime.scope.serverId, machineId: null, interactionEnabled: true },
                        accountLifetime, scopeIsCurrent: accountLifetime.isCurrent,
                    })).toEqual({ ok: true, result: { v: 1, status: 'linked' } });
                    console.info('PR54 composed phase: Resource.awaitAutomaticRefresh');
                    await vi.waitFor(() => expect(decode(), JSON.stringify({ snapshot: decode(), counts: Object.fromEntries(counts) })).toMatchObject({ links: [{ entryRef: input.entryRef, sessionId, sourceInstanceId }] }));
                    await vi.waitFor(() => expect(entry.getSnapshot().pending).toBe('idle'));
                });
                const settled = Object.fromEntries(counts);
                await new Promise(resolve => setImmediate(resolve));
                await new Promise(resolve => setImmediate(resolve));
                expect(Object.fromEntries(counts)).toEqual(settled);
                expect(counts.get(`source:${githubManifest.id}/${GITHUB_TRIAGE_ACTION_IDS_V1.linkSession}`)).toBe(1);
                expect(counts.get(`source:${githubManifest.id}/${sourceReadAction}`)).toBe(2);
                console.info('PR54 composed settled counts', JSON.stringify({ counts: settled,
                    fixtureBasis: 'constructed schema-valid HTTP/RPC responses; r3 request input preserved' }));
                const stablePublications = snapshotPublications;
                const stableRenders = renders;
                await act(async () => {
                    for (let cursor = 2; cursor <= 25; cursor++) replacePluginAccountAvailabilityProjection({
                        ...availability, snapshot: { ...availability.snapshot, availabilityCursor: cursor },
                    });
                    await new Promise(resolve => setImmediate(resolve));
                    await new Promise(resolve => setImmediate(resolve));
                });
                console.info('PR54 composed cursor-only churn', JSON.stringify({ publications: snapshotPublications - stablePublications,
                    renders: renders - stableRenders, counts: Object.fromEntries(counts) }));
                expect(Object.fromEntries(counts)).toEqual(settled);
                expect(snapshotPublications).toBe(stablePublications);
                expect(renders).toBe(stableRenders);
            })()]);
        } finally {
            await act(async () => { controller.dispose(); await unmount(); });
            const { profile } = await inspector.post('Profiler.stop');
            if (process.env.UNION_CHURN_PROFILE_PATH) {
                const { writeFile } = await import('node:fs/promises');
                await writeFile(process.env.UNION_CHURN_PROFILE_PATH, JSON.stringify(profile));
            }
            inspector.disconnect(); withdrawProjection();
            await activation.composition.unload(); accountLifetime.retire();
            clearPluginAccountAvailabilityProjection();
            getStorage().setState({ sessions: previous.sessions, profileScope: previous.profileScope,
                sessionLocalStateScope: previous.sessionLocalStateScope });
        }
    });

    it.each(['admitted', 'refused'] as const)('reads a cold forge Entry Review once when %s', async visibility => {
        const { TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1, TriageReadEntryDetailInputV1Schema,
            TriageReadEntryDetailResultV1Schema } = await import('../../../../../../packages/plugins/triage/src/actions/entryDetailProtocol');
        const { createTriageReadEntryDetailActionHandler } = await import('../../../../../../packages/plugins/triage/src/actions/readEntryDetail');
        const { createContext, detailInput, ENTRY_REF, INSTANCE_A, seedTwoConnections } = await import(
            '../../../../../../packages/plugins/triage/src/actions/readEntryDetail.test-support');
        const { setAdmittedReview } = await import('../../../../../../packages/plugins/triage/src/corpus/marks/setPinned');
        const { createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow } = await import('@/dev/testkit/harness/artifactStoreBoundary');
        const { createPluginReviewDetailHostReadStore } = await import('./pluginReviewDetailHostRead');
        const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
        const home = rpcHomes.get('server-client-action')!;
        const lifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier(home.id));
        await publishManageMachine(lifetime.scope);
        const pluginId = 'happier.triage';
        const localId = TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1;
        const reviewId = `triage-cold-${visibility}`;
        const { collections } = await seedTwoConnections();
        await setAdmittedReview({ collections, entryRef: ENTRY_REF, admittedReview: { reviewId, roundOrdinal: 1 },
            displayAtMark: { title: 'example/repository#17', scopeLabel: 'example/repository' }, nowMs: 2_000 });
        const action = createTriageReadEntryDetailActionHandler();
        const activation = createClientActionActivation({ pluginId, localId, accountPlacement: true, invokingUi: true, accountLifetime: lifetime, readOnly: true, surfaces: ['ui', 'plugin'],
            inputSchema: TriageReadEntryDetailInputV1Schema.jsonSchema, outputSchema: TriageReadEntryDetailResultV1Schema.jsonSchema,
            accountHandler: (value, context) => {
                // The two in-memory boundaries supply storage and the installed source catalog.
                // The production Entry handler uses the real dispatch for its nested Review Get.
                const fixture = createContext({ collections });
                return action(TriageReadEntryDetailInputV1Schema.parse(value), { ...context, services: {
                    ...context.services, storage: fixture.services.storage, targetedContributions: fixture.services.targetedContributions,
                } });
            } });
        const artifact = createPlainArtifactHttpFixture({ id: reviewId, title: 'Exact PR', isDecrypted: true,
            header: { kind: 'review.v1', v: 1, reviewId, title: 'Exact PR' },
            body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2,
                reviewerIds: ['reviewer'], runs: [], reviewerQuality: [{ reviewerId: 'reviewer', displayName: 'Reviewer', score: 4, rationale: 'Ready' }] }] }),
            ownerAccountId: lifetime.scope.accountId, access: 'owner', storageMode: 'plain',
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 2 }, lifetime.scope.accountId);
        const reviewReads: string[] = [];
        network.setHttpResponder(async (url, init) => {
            const endpoint = new URL(String(url));
            if (endpoint.pathname !== '/v1/reviews/get') return createEmptyAccountBootstrapHttpResponse(endpoint.pathname, init);
            reviewReads.push(endpoint.search);
            if (visibility === 'refused') return Response.json({ error: 'review_not_found' }, { status: 404 });
            return Response.json({ review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'pull_request',
                sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2,
                createdAt: 1, updatedAt: 2, counts: { total: 0, needsDecision: 0 } },
                human: { reviewId, roundOrdinal: 1, requests: [], verdicts: [], needsYou: { reviewId, roundOrdinal: 1,
                    reason: 'review_needs_you', needsYou: false, requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } },
                ...(endpoint.searchParams.get('includeContentArtifact') === 'true' ? { contentArtifact: projectArtifactBoundaryReadRow(artifact) } : {}),
            });
        });
        const mount = new AbortController();
        const store = createPluginReviewDetailHostReadStore({ lifetime });
        let release: (() => void) | undefined;
        try {
            await activation.composition.unload();
            expect((await activation.composition.reconcile([activation.activation])).map(attempt => attempt.result)).toEqual([{ ok: true }]);
            const execute = scopedHomeActionExecutor(lifetime.scope);
            const result = await dispatchPluginSurfaceActionImpl({ action: { pluginId, localId }, input: detailInput(INSTANCE_A),
                activeMountedUi: true, mountedSelectionSignal: mount.signal, invocationSurface: 'ui', originSurface: 'ui',
                callerPluginId: pluginId, callerContributionLocalId: 'entry-details',
                callerBinding: mountedCallerBinding({ pluginId, contributionLocalId: 'entry-details' }),
                actionAccountLifetime: lifetime, clientAction: {}, signal: mount.signal, pluginUiProjection: activation.projection,
                resolveContributedAction: resolveExactClientAction(activation.action),
                hostAction: { execute, context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                    serverId: lifetime.scope.serverId, serverIdentityId: home.serverIdentityId,
                    expectedAccountId: lifetime.scope.accountId, runtimeAccountId: lifetime.scope.accountId } },
            });
            if (!result.ok) throw new Error(`Entry dispatch: ${JSON.stringify(result)}`);
            const entry = TriageReadEntryDetailResultV1Schema.parse(result.result);
            if (entry.kind !== 'read') throw new Error('Expected the exact Entry');
            if (visibility === 'refused') {
                expect(entry).not.toHaveProperty('admittedReview');
            } else {
                expect(entry.admittedReview).toEqual({ reviewId, roundOrdinal: 1 });
                const selected = store.getEntry({ hostRead: 'review.get', input: entry.admittedReview! }).select({
                    decode: content => JSON.parse(new TextDecoder().decode(content.bytes)) as unknown,
                }, value => value);
                release = selected.subscribe(() => {}, true);
                await vi.waitFor(() => expect(selected.getSnapshot().value).toMatchObject({ review: { reviewId },
                    roundQuality: { roundOrdinal: 1, score: 4 } }));
            }
            expect(reviewReads).toHaveLength(1);
        } finally { mount.abort(); release?.(); store.dispose(); await activation.composition.unload(); lifetime.retire(); }
    });

    it.each(['Account', 'daemon'] as const)('compiles only the selected Triage link schemas once across mounted %s dispatches', async placement => {
        const { Session } = await import('node:inspector/promises');
        const { compilePluginJsonSchema } = await import('@happier-dev/protocol/plugins/actions/json-schema-validation');
        const { TriageLinkEntryToSessionInputV1Schema, TriageLinkEntryToSessionActionResultV1Schema,
            TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1 } = await import('../../../../../../packages/plugins/triage/src/actions/sessionLinksProtocol');
        const { testkitEntryRef, testkitLocator } = await import('../../../../../../packages/plugins/triage/src/corpus/testkit/observations.test-support');
        const lifetime = clientAccountLifetime();
        await publishManageMachine(lifetime.scope);
        const pluginId = 'happier.triage';
        const localId = TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1;
        // Real authoring, registration and invocation; the artifact loader is
        // the existing system boundary. No Account storage write is needed to
        // exercise the mounted input/result schema preparation contract.
        const execution = { target: 'account' as const, invokingUi: true as const, account: {
            artifactId: CLIENT_ACTION_TARGET.artifactId, exportName: CLIENT_ACTION_TARGET.exportName,
        } };
        const received: unknown[] = [];
        const plugin = definePlugin({ id: pluginId, version: '1.2.3', actions: {
            [localId]: { title: 'Link entry', surfaces: ['ui', 'plugin'], dangerLevel: 'safe', execution,
                inputSchema: TriageLinkEntryToSessionInputV1Schema,
                resultSchema: TriageLinkEntryToSessionActionResultV1Schema,
                run: async value => { received.push(value); return { v: 1 as const, status: 'linked' as const }; },
            },
            unrelated: { title: 'Unrelated', surfaces: ['ui'], dangerLevel: 'safe', execution,
                inputSchema: defineProtocolObject({ mountedUnrelatedSchemaProbe: defineProtocolString() }, { policy: 'closed' }),
                run: async () => null,
            },
        } });
        const activation = createClientActionActivation({ pluginId, localId, accountPlacement: true,
            accountLifetime: lifetime, accountManifest: plugin.manifest,
            accountActivate: plugin.activateAccount,
        });
        await activation.composition.unload();
        expect((await activation.composition.reconcile([activation.activation])).map(attempt => attempt.result)).toEqual([{ ok: true }]);
        if (placement === 'daemon') {
            // The app entry owns loading the real sync runtime; its public
            // facade no longer initializes it as an import side effect.
            await import('@/sync/syncEngine');
            const { createSessionFixture, createPlainSessionByIdResponseFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
            const { createSessionReadBatchFetchBoundary } = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
            const session = createSessionFixture({ id: 'linked-session', encryptionMode: 'plain',
                metadata: { machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId, path: '/example/repository' } });
            network.setHttpResponder(createSessionReadBatchFetchBoundary(async (url, init) => new URL(String(url)).pathname === '/v2/sessions/linked-session'
                ? Response.json(createPlainSessionByIdResponseFixture(session))
                : createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init)));
            clientActionSchemasByQualifiedId.set(`${pluginId}/${localId}`, {
                // Keep this cold probe distinct from the preceding Account
                // schema: the compiler now reuses equal-content validators.
                inputSchema: { ...TriageLinkEntryToSessionInputV1Schema.jsonSchema, title: 'Mounted daemon Triage link cold probe' },
                outputSchema: TriageLinkEntryToSessionActionResultV1Schema.jsonSchema,
            });
            daemonRpc.mockImplementation(async request => answerActionSchemasRead(request) ?? {
                ok: true, result: { v: 1, status: 'linked' },
            });
        }
        let unrelatedSchemaReads = 0;
        const unrelated = activation.projection.actionsById[`${pluginId}/unrelated`]!;
        const unrelatedDeclaration = unrelated.accountActionDeclaration!;
        const selectedAction = placement === 'Account' ? activation.action : {
            ...resolveDaemonTargetAction({ pluginId, localId }),
            sessionTarget: { field: 'sessionId', cardinality: 'one' as const },
        };
        const projection = { ...activation.projection, actionsById: { ...activation.projection.actionsById,
            [`${pluginId}/${localId}`]: selectedAction,
            [`${pluginId}/unrelated`]: { ...unrelated, accountActionDeclaration: new Proxy(unrelatedDeclaration, {
                get(target, property, receiver) {
                    if (property === 'inputSchema' || property === 'resultSchema') unrelatedSchemaReads += 1;
                    return Reflect.get(target, property, receiver);
                },
            }) },
        } };
        const hook = await renderHook(() => useBoundPluginSurfaceController({ facts: {
            pluginId, contributionId: 'session-links', surfaceId: 'link-schema-cost',
            placement: 'appSurface', platform: 'web', channel: 'internal',
            machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId, serverId: lifetime.scope.serverId,
            occurrenceId: 'requester-current', executionOrigin: clientActionExecutionOrigin(pluginId),
            accountLifetime: lifetime, interactionEnabled: true, daemonInteractionEnabled: placement === 'daemon',
            actionInputSelectionFactsKey: createPluginActionInputSelectionFactsPublication().publish({ targetPluginId: pluginId }),
            pluginUiProjection: projection,
            resolveContributedAction: identity => projection.actionsById[`${identity.pluginId}/${identity.localId}`] ?? null,
        } }));
        const inspector = new Session();
        const scripts = new Set<string>();
        inspector.connect();
        inspector.on('Debugger.scriptParsed', ({ params }) => scripts.add(params.scriptId));
        const compilationCounts: number[] = [];
        const schemaCompilationCounts: { input: number; result: number; unrelated: number }[] = [];
        const inputPreparationMs: number[] = [];
        const dispatchMs: number[] = [];
        try {
            await inspector.post('Debugger.enable');
            await inspector.post('Profiler.enable');
            await inspector.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
            unrelatedSchemaReads = 0;
            for (const entryId of ['54', '55', '56']) {
                await inspector.post('Profiler.takePreciseCoverage');
                scripts.clear();
                await inspector.post('Profiler.start');
                const started = performance.now();
                const result = await hook.getCurrent().dispatchAction({ pluginId, localId }, {
                    v: 1, sessionId: 'linked-session', entryRef: testkitEntryRef({ entryId }),
                    display: { locator: testkitLocator(), scopeLabel: 'example/repository' },
                });
                dispatchMs.push(performance.now() - started);
                expect(result).toEqual({ v: 1, status: 'linked' });
                const { profile } = await inspector.post('Profiler.stop');
                const byId = new Map(profile.nodes.map(node => [node.id, node]));
                const parents = new Map(profile.nodes.flatMap(node => (node.children ?? []).map(child => [child, node.id] as const)));
                inputPreparationMs.push((profile.samples ?? []).reduce((total, sample, index) => {
                    for (let id: number | undefined = sample; id !== undefined; id = parents.get(id)) {
                        const frame = byId.get(id)?.callFrame;
                        if (frame?.functionName === 'prepareInputSchemas') {
                            return total + (profile.timeDeltas?.[index] ?? 0) / 1000;
                        }
                    }
                    return total;
                }, 0));
                const coverage = await inspector.post('Profiler.takePreciseCoverage');
                const compiler = coverage.result.find(script => script.functions.some(fn => fn.functionName === 'compileJsonSchemaEngine'));
                compilationCounts.push(compiler?.functions.filter(fn => fn.functionName === 'compileJsonSchemaEngine')
                    .reduce((total, fn) => total + (fn.ranges[0]?.count ?? 0), 0) ?? 0);
                const generatedSources = await Promise.all([...scripts].map(async scriptId => (
                    await inspector.post('Debugger.getScriptSource', { scriptId })
                ).scriptSource));
                schemaCompilationCounts.push({
                    input: generatedSources.filter(source => source.includes('function validate')
                        && source.includes('entryRef') && source.includes('sessionId') && source.includes('sourceInstanceId')).length,
                    result: generatedSources.filter(source => source.includes('function validate')
                        && source.includes('data.status') && !source.includes('entryRef')).length,
                    unrelated: generatedSources.filter(source => source.includes('function validate')
                        && source.includes('mountedUnrelatedSchemaProbe')).length,
                });
            }
            console.info('mounted Triage link schema cost', JSON.stringify({ placement, compilationCounts, schemaCompilationCounts,
                inputPreparationMs, dispatchMs, unrelatedSchemaReads }));
            await inspector.post('Profiler.takePreciseCoverage');
            expect(await hook.getCurrent().dispatchAction({ pluginId, localId }, {
                v: 2, sessionId: 'linked-session', entryRef: testkitEntryRef({ entryId: '57' }),
                display: { locator: testkitLocator(), scopeLabel: 'example/repository' },
            })).toMatchObject({ code: 'plugin_action_input_schema_invalid', diagnostics: ['plugin_action_input_schema_invalid'] });
            const invalidInputCoverage = await inspector.post('Profiler.takePreciseCoverage');
            expect(invalidInputCoverage.result.flatMap(script => script.functions).filter(fn => fn.functionName === 'compileJsonSchemaEngine')
                .reduce((total, fn) => total + (fn.ranges[0]?.count ?? 0), 0)).toBe(0);
            // V8 omits unexecuted scripts. A genuine fresh compile outside the
            // measured dispatches proves that zero is an observed cost rather
            // than a broken detector or an unrelated script URL convention.
            await inspector.post('Profiler.takePreciseCoverage');
            expect(compilePluginJsonSchema({ type: 'null', title: `Fresh mounted schema cost control: ${placement}` })(null)).toBe(true);
            const control = await inspector.post('Profiler.takePreciseCoverage');
            expect(control.result.flatMap(script => script.functions).filter(fn => fn.functionName === 'compileJsonSchemaEngine')
                .reduce((total, fn) => total + (fn.ranges[0]?.count ?? 0), 0)).toBeGreaterThan(0);
            if (placement === 'Account') expect(received).toHaveLength(3);
            else expect(network.requests.filter(request => request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE)).toHaveLength(3);
            expect(unrelatedSchemaReads).toBe(0);
            expect(schemaCompilationCounts.reduce((total, counts) => total + counts.input, 0)).toBeLessThanOrEqual(1);
            expect(schemaCompilationCounts.reduce((total, counts) => total + counts.result, 0)).toBeLessThanOrEqual(1);
            expect(schemaCompilationCounts.map(counts => counts.unrelated)).toEqual([0, 0, 0]);
            expect(compilationCounts.slice(1)).toEqual([0, 0]);
            expect(compilationCounts[0]).toBeLessThanOrEqual(1);
        } finally {
            await inspector.post('Profiler.stopPreciseCoverage');
            await inspector.post('Profiler.disable');
            await inspector.post('Debugger.disable');
            inspector.disconnect();
            await hook.unmount();
            await activation.composition.unload();
            lifetime.retire();
        }
    });

    it('matches the selected Database operand through the client dispatcher', async () => {
        const home = rpcHomes.get('server-client-action')!;
        const lifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier(home.id));
        const target = DatabaseConnectionTargetV1Schema.parse({ kind: 'connection', ownerAccountId: lifetime.scope.accountId,
            connectionId: 'selected-connection' });
        const selected = readAutomationDatabaseSubjectV1(home.serverIdentityId, target);
        const neighbor = readAutomationDatabaseSubjectV1(home.serverIdentityId, { ...target, connectionId: 'neighbor-connection' });
        if (!selected.ok || !neighbor.ok) throw new Error('Canonical Database subject unavailable');
        let effects = 0;
        const settled: string[][] = [];
        const activation = createClientActionActivation({ pluginId: DATABASE_PLUGIN_ID_V1,
            localId: databaseActionLocalIdV1(DATABASE_TARGETS_FORGET_ACTION_ID_V1), accountLifetime: lifetime,
            dangerLevel: 'writesLocal', confirmationWhen: { presentUserUi: false }, surfaces: ['ui'],
            inputSchema: DatabaseTargetsForgetInputV1ProtocolSchema.jsonSchema,
            handler: async () => { effects++; return { ok: true }; } });
        const port = createActionAutomationPortV1({ accountId: lifetime.scope.accountId,
            seed: async () => ({ v: 1, rows: [selected.subject, neighbor.subject].map((subject, index) => ({
                automationId: index === 0 ? 'selected-database' : 'neighbor-database', triggerId: 'after', triggerRevision: 1,
                workflowId: 'workflow', workflowRevision: 1, ownerAccountId: lifetime.scope.accountId,
                actionIds: [DATABASE_TARGETS_FORGET_ACTION_ID_V1], phase: 'after' as const,
                ...projectAutomationSubjectStructuralV1(subject),
            })) }),
            settle: async ({ selection }) => { settled.push(selection.after.map(row => row.automationId)); } });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({}));
        try {
            expect((await activation.composition.reconcile([activation.activation])).map(attempt => attempt.result)).toEqual([{ ok: true }]);
            const outcome = await dispatchPluginSurfaceAction({
                action: { pluginId: DATABASE_PLUGIN_ID_V1, localId: activation.action.id }, input: { target },
                clientAction: {}, pluginUiProjection: activation.projection,
                resolveContributedAction: resolveExactClientAction(activation.action), actionAccountLifetime: lifetime,
                hostAction: { execute: executor.execute, context: {
                    surface: 'ui', authority: 'present_user', serverId: lifetime.scope.serverId,
                    serverIdentityId: home.serverIdentityId, runtimeAccountId: lifetime.scope.accountId,
                    defaultSessionMachineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId,
                    actionRequestId: 'database-forget', actionAutomationPort: port,
                } },
            });
            expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true, result: { ok: true } });
            expect(effects).toBe(1);
            expect(settled).toEqual([['selected-database']]);
        } finally { port.dispose(); await activation.composition.unload(); lifetime.retire(); }
    });

    it('settles an Agent-originated client effect on the resolved contributor Machine', async () => {
        const home = rpcHomes.get('server-client-action')!;
        const lifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier(home.id));
        const activation = createClientActionActivation({ accountLifetime: lifetime, surfaces: ['agent'],
            readOnly: false, handler: async input => input });
        const action = { pluginId: activation.action.pluginId, localId: activation.action.id };
        const actionId = formatQualifiedPluginActionId(action);
        const occurrences: ActionSettlementV1[] = [];
        const port = createActionAutomationPortV1({ accountId: lifetime.scope.accountId,
            seed: async () => ({ v: 1, rows: [{ automationId: 'automation', triggerId: 'after', triggerRevision: 1,
                workflowId: 'workflow', workflowRevision: 1, ownerAccountId: lifetime.scope.accountId,
                actionIds: [actionId], phase: 'after' }] }),
            settle: async ({ event }) => { occurrences.push(event); } });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({}));
        try {
            expect((await activation.composition.reconcile([activation.activation])).map(attempt => attempt.result)).toEqual([{ ok: true }]);
            const result = await dispatchPluginSurfaceAction({ action, input: { mode: 'save' }, clientAction: {},
                invocationSurface: 'agent', pluginUiProjection: activation.projection,
                resolveContributedAction: resolveExactClientAction(activation.action), actionAccountLifetime: lifetime,
                hostAction: { execute: executor.execute, context: {
                    surface: 'agent', authority: 'account_automation', serverId: lifetime.scope.serverId,
                    serverIdentityId: home.serverIdentityId, runtimeAccountId: lifetime.scope.accountId,
                    actionRequestId: 'reverse-save', actionAutomationPort: port,
                } } });
            expect(result).toMatchObject({ ok: true, result: { mode: 'save' } });
            expect(occurrences).toMatchObject([{ actionId, machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId,
                requestId: 'reverse-save', status: 'succeeded' }]);
        } finally { port.dispose(); await activation.composition.unload(); lifetime.retire(); }
    });

    it.each([
        { name: 'conditional', readOnly: { op: 'eq', path: 'mode', value: 'preview' } as const, modes: ['preview', 'save'], expected: 1 },
        { name: 'read', readOnly: true as const, modes: ['save'], expected: 0 },
        { name: 'effect', readOnly: false as const, modes: ['save'], expected: 1 },
        { name: 'recursive', readOnly: false as const, modes: ['outer'], expected: 2 },
    ])('settles actual UI-hosted $name plugin effects from the admitted prepared input', async ({ name, readOnly, modes, expected }) => {
        const home = rpcHomes.get('server-client-action')!;
        const lifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier(home.id));
        const events: ActionSettlementV1[] = [];
        let effects = 0;
        const activation = createClientActionActivation({ pluginId: `acme.ui-effect-${name}`, localId: 'effect',
            accountPlacement: true, invokingUi: true, accountLifetime: lifetime, readOnly, surfaces: ['ui', 'plugin'],
            inputSchema: { type: 'object', properties: { mode: { type: 'string' } }, additionalProperties: false },
            accountHandler: async (input, context) => {
                effects += 1;
                if (name === 'recursive' && input && typeof input === 'object' && !Array.isArray(input) && input.mode === 'outer') {
                    await context.services.actions.execute({ pluginId: `acme.ui-effect-${name}`, localId: 'effect' }, { mode: 'inner' });
                }
                return input;
            } });
        const identity = { pluginId: activation.action.pluginId, localId: activation.action.id };
        const actionId = formatQualifiedPluginActionId(identity);
        const notice = { code: 'action_automation_skipped', reason: 'machineRequired', automationId: 'automation',
            triggerId: 'after', workflowId: 'workflow' } as const;
        const port = createActionAutomationPortV1({ accountId: lifetime.scope.accountId,
            seed: async () => ({ v: 1, rows: [{ automationId: 'automation', triggerId: 'after', triggerRevision: 1,
                workflowId: 'workflow', workflowRevision: 1, ownerAccountId: lifetime.scope.accountId,
                actionIds: [actionId], phase: 'after' }] }),
            settle: async request => { events.push(request.event); return [notice]; } });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({}));
        try {
            expect((await activation.composition.reconcile([activation.activation])).map(attempt => attempt.result)).toEqual([{ ok: true }]);
            for (const mode of modes) {
                const result = await dispatchPluginSurfaceAction({ action: identity, input: { mode }, clientAction: {},
                    pluginUiProjection: activation.projection, resolveContributedAction: resolveExactClientAction(activation.action),
                    actionAccountLifetime: lifetime, hostAction: { execute: executor.execute, context: {
                        surface: 'ui', authority: 'present_user', serverId: lifetime.scope.serverId,
                        serverIdentityId: home.serverIdentityId, runtimeAccountId: lifetime.scope.accountId,
                        defaultSessionMachineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId,
                        actionRequestId: `${name}-${mode}`, actionAutomationPort: port,
                    } } });
                expect(result).toMatchObject({ ok: true, result: { mode } });
                if (name !== 'read' && mode !== 'preview') expect(result).toMatchObject({ automationNotices: [notice] });
            }
            expect(effects).toBe(name === 'recursive' ? 2 : modes.length);
            expect(events).toHaveLength(expected);
            expect(events.every(event => event.actionId === actionId && event.status === 'succeeded')).toBe(true);
            if (name === 'recursive') expect(new Set(events.map(event => event.requestId)).size).toBe(2);
        } finally { port.dispose(); await activation.composition.unload(); lifetime.retire(); }
    });

    it.each([
        { state: 'failed', entry: 'UI' }, { state: 'succeeded', entry: 'UI' },
        { state: 'failed', entry: 'Voice' }, { state: 'succeeded', entry: 'Voice' },
        { state: 'failed', entry: 'Plugin' }, { state: 'succeeded', entry: 'Plugin' },
        { state: 'shared', entry: 'Plugin' },
    ] as const)('honors a $state admitted before-wait for a $entry-hosted contributed effect', async ({ state, entry }) => {
        const fromPlugin = entry === 'Plugin';
        const home = fromPlugin ? await network.addHome(`https://warm-check-${state}.test`, 'test-account', {
            serverIdentityId: `srv_plugin_before_${state}`,
        })
            : rpcHomes.get('server-client-action')!;
        const lifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier(home.id));
        let effects = 0;
        const events: ActionSettlementV1[] = [];
        let stored: ApprovalRequest | null = null;
        const pluginId = `acme.ui-before-${entry.toLowerCase()}-${state}`;
        const activation = createClientActionActivation({ pluginId, localId: 'effect',
            accountPlacement: true, invokingUi: true, accountLifetime: lifetime, readOnly: false, surfaces: ['ui', 'voice'],
            ...(home.serverIdentityId ? { machineExecutionOrigin: { ...clientActionExecutionOrigin(pluginId),
                serverIdentityId: home.serverIdentityId } } : {}),
            inputSchema: { type: 'object', additionalProperties: false },
            accountHandler: async () => { effects++; return { applied: true }; } });
        const identity = { pluginId: activation.action.pluginId, localId: activation.action.id };
        const actionId = formatQualifiedPluginActionId(identity);
        const workflowId = '00000000-0000-4000-8000-000000000091';
        const machineId = CLIENT_ACTION_ORIGIN.materializationRef.machineId;
        const rows = [{ automationId: 'automation', triggerId: 'before', triggerRevision: 1,
                workflowId, workflowRevision: 1, ownerAccountId: lifetime.scope.accountId,
                actionIds: [actionId], phase: 'before', mode: 'wait', onFailure: 'refuse' },
                { automationId: 'automation', triggerId: 'after', triggerRevision: 1, workflowId: 'workflow',
                    workflowRevision: 1, ownerAccountId: lifetime.scope.accountId, actionIds: [actionId], phase: 'after' }] as const;
        const { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } = await import('@happier-dev/protocol/actions/executor/actionAutomationAdmission');
        const { AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1, AutomationActionAdmitRequestV1Schema } =
            await import('@happier-dev/protocol/automations/automationActionOccurrenceV1');
        const { sealAutomationTriggerDefinitionStoredEnvelopeV1 } =
            await import('@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent');
        const { automationSubjectKeyV1 } = await import('@happier-dev/protocol/automations/automationSubjectV1');
        const { AutomationDefinitionDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
        const { createPlainArtifactHttpFixture } = await import('@/dev/testkit/harness/artifactStoreBoundary');
        const { FeaturesResponseSchema } = await import('@happier-dev/protocol/features/payload/featuresResponseSchema');
        const shared = state === 'shared';
        const before = rows[0];
        const subject = { kind: 'machine', serverId: home.serverIdentityId ?? lifetime.scope.serverId, machineId } as const;
        const consent = { automationId: 'actor-consent', triggerId: 'consent', triggerRevision: 1, workflowId, workflowRevision: 1,
            ownerAccountId: lifetime.scope.accountId, consentFor: { automationId: before.automationId, triggerId: before.triggerId },
            consentedWorkflowRevision: 1 };
        const triggerDefinition = sealAutomationTriggerDefinitionStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, automationId: before.automationId, triggerId: before.triggerId,
                triggerRevision: 1, triggerKind: 'action' },
            definition: { kind: 'action', phase: before.phase, mode: before.mode, onFailure: before.onFailure, actionIds: [actionId],
                ...(shared ? { subject } : {}) },
        });
        const sharedTrigger = { ...before, ownerAccountId: 'check-author', reachesOthers: true,
            subjectKind: subject.kind, subjectKey: automationSubjectKeyV1(subject, workflowId),
            sharedDefinitionEnvelope: triggerDefinition };
        const definition = fromPlugin ? AutomationDefinitionDetailSchema.parse({
            id: shared ? consent.automationId : before.automationId,
            name: 'Before check', description: null, enabled: true,
            targetType: null, existingSessionId: null, templateVersion: 1, workflowDefinitionId: workflowId,
            scopeSessionId: null, lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [],
            executionRecipe: {
                v: 2, templateVersion: 1, triggerEvidence: null, visibleTeamId: null,
                workflow: { t: 'plain', v: {
                    workspace: { directory: '/repo' }, executionTarget: { kind: 'detached_run' },
                    ...(shared ? {
                        actorConsent: { actionIds: [actionId], phase: before.phase, subject, agentSteps: [], childRevisions: [] },
                        actionApprovals: [{ triggerId: consent.triggerId, operation: {
                            parent: { actionId: 'workflow.trigger.add', input: {} },
                            approvedBy: { accountId: consent.ownerAccountId }, steps: [],
                        } }],
                    } : {}),
                } },
            },
            triggers: [{
                id: shared ? consent.triggerId : before.triggerId, revision: 1, enabled: true, createdAt: 1, updatedAt: 1,
                kind: 'action', ...(shared
                    ? { consentFor: consent.consentFor, consentedWorkflowRevision: 1, triggerDefinitionEnvelope: null }
                    : { actionIds: [actionId], phase: before.phase, mode: before.mode, onFailure: before.onFailure,
                        triggerDefinitionEnvelope: JSON.stringify(triggerDefinition) }),
            }],
        }) : null;
        const beforeRun = state === 'failed' ? 'failed' : 'succeeded';
        let indexReads = 0;
        const admissions: unknown[] = [];
        network.setHttpResponder(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) {
                indexReads++;
                return Response.json({ v: 1, rows: shared ? [sharedTrigger, consent] : fromPlugin ? [before] : rows });
            }
            if (fromPlugin && (path === '/v1/features' || path === '/v1/features/authenticated')) {
                return Response.json(FeaturesResponseSchema.parse({ features: { workflows: { enabled: true } } }));
            }
            if (shared && path === `/v1/artifacts/${workflowId}`) {
                const artifact = createPlainArtifactHttpFixture({ id: workflowId, isDecrypted: true, rawHeader: {
                    kind: 'workflow-definition.v1', definitionId: workflowId, revision: { headerVersion: 1, bodyVersion: 1 },
                    metadata: { title: 'Shared before check' },
                }, title: 'Shared before check', body: null, access: 'view', ownerAccountId: 'check-author', seq: 1, createdAt: 1,
                    updatedAt: 1, headerVersion: 1, bodyVersion: 1 }, 'check-author');
                return Response.json(artifact);
            }
            if (definition && path === `/v3/automations/${definition.id}`) return Response.json(definition);
            if (fromPlugin && path === AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1) {
                const admitted = AutomationActionAdmitRequestV1Schema.parse(JSON.parse(String(init?.body)));
                admissions.push(admitted);
                return Response.json({ results: admitted.triggers.map(trigger => ({
                    automationId: trigger.automationId, triggerId: trigger.triggerId,
                    kind: 'admitted', runId: `${state}-run`,
                })) });
            }
            return createEmptyAccountBootstrapHttpResponse(path, init);
        });
        const port = createActionAutomationPortV1({ accountId: lifetime.scope.accountId,
            seed: async () => ({ v: 1, rows }),
            start: async ({ selected }) => ({ runs: selected.map(row => ({ automationId: row.automationId,
                triggerId: row.triggerId, runId: `${state}-run` })), notices: [] }),
            settle: async ({ event }) => { events.push(event); } });
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { createUiActionAutomationPortV1 } = await import('@/sync/ops/actions/actionAutomations');
        const { createUiWorkflowAction } = await import('@/sync/ops/actions/workflowActionDeps');
        const account = fromPlugin ? await captureLazyActionAccountContext(lifetime.scope.serverId) : null;
        const appPort = account ? createUiActionAutomationPortV1(account, createUiWorkflowAction({ account }).actionAutomationChecks) : port;
        const actionAutomations = { ...appPort, wait: async () => ({ state: beforeRun,
            ...(state === 'failed' ? { errorCode: 'step_failed' } : {}) }) };
        const unregister = registerCurrentUiContextActionPort((invocationSurface, hostAction) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction, readProjection: () => activation.projection, readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
        }));
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({ actionAutomations,
            listContributedActionDefinitions: () => [projectedActionToDefinition(activation.action, activation.projection)],
            invokeContributedAction: request => executeCurrentUiContextContributedAction(request, {
                execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: request.context,
            }),
            approvalsCreate: async ({ request, prepareNewRequest }) => {
                stored = await prepareNewRequest?.('before-ui-approval') ?? request;
                return { artifactId: 'before-ui-approval', request: stored };
            },
            approvalsGet: async () => stored,
            approvalsUpdate: async ({ request }) => { stored = request; return { ok: true }; },
            isApprovalExecutionOriginCurrent: async () => true,
        }));
        try {
            expect((await activation.composition.reconcile([activation.activation])).map(attempt => attempt.result)).toEqual([{ ok: true }]);
            if (fromPlugin) {
                expect(await appPort.select({ actionId: 'session.open', input: {}, context: {} }))
                    .toMatchObject({ status: 'ready', notices: [] });
                expect(indexReads).toBe(1);
            }
            const hostAction = { execute: Object.assign(executor.execute, { prepare: executor.prepare }), context: {
                surface: entry === 'Voice' ? 'voice' as const : 'ui' as const,
                authority: entry === 'Voice' ? 'account_automation' as const : 'present_user' as const,
                externalActionTarget: { kind: 'machine' as const, machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId },
                serverId: lifetime.scope.serverId, serverIdentityId: home.serverIdentityId,
                runtimeAccountId: lifetime.scope.accountId, actionRequestId: 'ui-before-original',
                ...(fromPlugin ? {} : { actionAutomationPort: actionAutomations }),
            } };
            const { createAppShellPluginUiInvocationHost } = await import('@/components/appShell/plugins/pluginUiInvocationHost');
            const operation = entry !== 'Voice'
                ? dispatchPluginSurfaceAction({ action: identity, input: {}, clientAction: {},
                    pluginUiProjection: activation.projection, resolveContributedAction: resolveExactClientAction(activation.action),
                    actionAccountLifetime: lifetime, hostAction })
                : createAppShellPluginUiInvocationHost({ pluginId: identity.pluginId, contributionId: 'conversation',
                    occurrenceId: activation.action.occurrenceId, machineId: 'machine-client-action', serverId: lifetime.scope.serverId,
                    signal: new AbortController().signal, isCurrent: () => true, pluginUiProjection: activation.projection,
                    resolveContributedAction: resolveExactClientAction(activation.action), hostAction,
                }).executeAction(identity, {});
            if (entry === 'Voice' && state === 'failed') {
                await expect(operation).rejects.toMatchObject({ code: 'action_interception_rejected' });
                expect(effects).toBe(0);
                // After events publish only for a succeeded Action (5ee8fd8e031); a refused Before check settles nothing.
                expect(events).toEqual([]);
                return;
            }
            const result = await operation;
            if (fromPlugin) {
                expect(indexReads, 'Plugin matching must reuse the warm App index').toBe(1);
                expect(admissions, JSON.stringify(result)).toMatchObject([{
                    evidence: { actionId, phase: 'before' }, triggers: [{
                        automationId: shared ? consent.automationId : before.automationId,
                        triggerId: shared ? consent.triggerId : before.triggerId,
                    }],
                }]);
            }
            if (state === 'failed') {
                expect(effects, 'A failed before check must refuse the UI handler before its native effect').toBe(0);
                expect(result, JSON.stringify(result)).toMatchObject({ ok: false, reason: 'action_interception_rejected', effectAttempted: false });
                if (!fromPlugin) expect(events, 'A refused Before check publishes no After settlement').toEqual([]);
            } else {
                expect(result, JSON.stringify(result)).toMatchObject(entry !== 'Voice' ? { ok: true, result: { applied: true } } : { applied: true });
                expect(effects, 'A successful before check must resume the admitted UI handler once').toBe(1);
                if (!fromPlugin) expect(events).toMatchObject([{ actionId, status: 'succeeded' }]);
            }
        } finally { account?.dispose(); unregister(); port.dispose(); await activation.composition.unload(); lifetime.retire(); }
    });

    it('dispatches ordinary daemon and client Actions from the real caller-scoped producer', async () => {
        const { normalizePluginManifestV2 } = await import('../../../../../cli/src/plugins/manifest/normalize');
        const { projectLoadedPluginContributes } = await import('../../../../../cli/src/plugins/projection/registry/fullProjection');
        const { createResolvedContributionRegistry } = await import('../../../../../cli/src/plugins/projection/registry/createResolvedContributionRegistry');
        const { buildPluginMountedActionsProjectionV2 } = await import('../../../../../cli/src/plugins/projection/registry/projection/v2');
        const { createPluginRuntimeOccurrenceId } = await import('../../../../../cli/src/plugins/runtime/runtimeSlots');
        const { DaemonContributionRegistryProjectionDescribeResponseSchema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
        const pluginId = 'acme.cold-mounted';
        const occurrenceId = createPluginRuntimeOccurrenceId(pluginId);
        const clientHandler = vi.fn(async () => ({ selectedView: 'A' }));
        const activation = createClientActionActivation({ pluginId, localId: 'select-view', occurrenceId, handler: clientHandler });
        const manifest = normalizePluginManifestV2({ schemaVersion: 2, id: pluginId, version: '1.2.3', displayName: 'Cold caller',
            engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: { actions: [
                { id: 'inspect', title: 'Inspect', scopes: ['global'], surfaces: ['ui'], placementBindings: [],
                    dangerLevel: 'safe', execution: { target: 'daemon' } },
                { id: activation.action.id, title: 'Select view', scopes: ['global'], surfaces: ['ui'], placementBindings: [],
                    dangerLevel: 'safe', execution: activation.action.execution },
            ] } });
        const resolved = projectLoadedPluginContributes({ provenance: 'external', loadResult: { diagnosticsByPluginId: {}, loadedPlugins: [{
            pluginId, manifest, pluginRootPath: `/plugins/${pluginId}`, manifestPath: `/plugins/${pluginId}/.happier-plugin/plugin.json`,
            daemonEntryPath: null, devDaemonEntryPath: null,
            sourceSpec: { kind: 'path', locator: `/plugins/${pluginId}`, trustPolicy: 'local_trusted', installPolicy: 'link' },
        }] } });
        const registry = createResolvedContributionRegistry({ ...resolved, occurrenceIdsByPluginId: { [pluginId]: occurrenceId } });
        const produced = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1,
            projection: buildPluginMountedActionsProjectionV2({ registry, generation: CLIENT_ACTION_GENERATION,
                actions: [], callerPluginIds: [pluginId] }),
        }).projection;
        expect(Object.keys(produced.actionsById)).toEqual([`${pluginId}/inspect`, `${pluginId}/select-view`]);
        // Keep the harness's admitted Machine/policy and installed-byte custody,
        // but take every Action declaration from the real cold producer.
        const actionsById = Object.fromEntries(Object.entries(produced.actionsById).map(([key, declaration]) => [key, {
            ...activation.projection.actionsById[`${pluginId}/select-view`], ...declaration,
        }]));
        const projection = { ...activation.projection, actionsById };
        await activation.composition.unload();
        try {
            expect((await activation.composition.reconcile([activation.activation])).map(attempt => attempt.result)).toEqual([{ ok: true }]);
            const dispatch = (localId: string) => dispatchPluginSurfaceAction({ action: { pluginId, localId }, input: {},
                clientAction: {}, pluginUiProjection: projection,
                resolveContributedAction: identity => projection.actionsById[`${identity.pluginId}/${identity.localId}`] ?? null,
                contributedAction: { machineId: 'machine-client-action', serverId: 'server-client-action',
                    execute: async () => ({ supported: true, result: { ok: true, result: { inspected: true } } }) },
            });
            expect(await dispatch('select-view')).toEqual({ ok: true, result: { selectedView: 'A' } });
            expect(clientHandler).toHaveBeenCalledTimes(1);
            expect(await dispatch('inspect')).toEqual({ ok: true, result: { inspected: true } });
        } finally { await activation.composition.unload(); }
    });
});

describe('Board task controls through the contributed Action front door', () => {
    it('resolves a Work Item through its Account-scoped read Action services', async () => {
        const { readBoardTaskItems } = await import('@/components/boards/model/boardTaskItems');
        const { createPluginUiClientExecutableRegistrationIndex } = await import('@/components/plugins/reactNative/clientExecutableContributions');
        const [{ PluginContributesV2Schema}, { buildWorkBoardItemKeyV1}] = await Promise.all([import('@happier-dev/protocol/plugins/contributions/v2'), import('@happier-dev/protocol/boards/workBoardV1')]);
        const lifetime = clientAccountLifetime();
        const pluginId = 'acme.work-item-context';
        const client = { artifactId: 'work-items', exportName: 'activate' };
        const plugin = definePlugin({ id: pluginId, version: '1.2.3',
            workItems: { 'work-items': { client, platforms: ['web'] } },
            actions: { 'read-task': { title: 'Read task', surfaces: ['plugin'], dangerLevel: 'safe', readOnly: true,
                execution: { target: 'account', account: { artifactId: CLIENT_ACTION_TARGET.artifactId,
                    exportName: CLIENT_ACTION_TARGET.exportName } },
                inputSchema: defineProtocolObject({}, { policy: 'closed' }),
                run: async () => ({ title: 'Account-owned task' }),
            } },
        });
        let reads = 0;
        const account = createClientActionActivation({ pluginId, localId: 'read-task', accountPlacement: true,
            accountLifetime: lifetime, accountManifest: plugin.manifest, surfaces: ['plugin'], readOnly: true,
            accountHandler: async () => { reads += 1; return { title: 'Account-owned task' }; } });
        await account.composition.unload();
        const activation = await account.composition.reconcile([account.activation]);
        expect(activation.map(attempt => attempt.result)).toEqual([{ ok: true }]);
        const index = createPluginUiClientExecutableRegistrationIndex();
        const contributes = PluginContributesV2Schema.parse(plugin.manifest.contributes);
        const executionOrigin = clientActionExecutionOrigin(pluginId);
        const controller = new AbortController();
        const scope = index.createScope({ pluginId, contributes, target: { ...client, platform: 'web' },
            executionOrigin, occurrenceId: 'current', pluginVersion: '1.2.3', accountLifetime: lifetime,
            authority: { serverId: lifetime.scope.serverId, machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId },
            lifecycle: { signal: controller.signal, isCurrent: lifetime.isCurrent } });
        const failures: unknown[] = [];
        scope.api.workItems.register('work-items', {
            async resolve({ itemIds }, context) {
                try {
                    expect(context.accountScope).toEqual(lifetime.scope);
                    const value: unknown = await context.services.actions.execute({ pluginId, localId: 'read-task' }, {});
                    if (!value || typeof value !== 'object' || !('title' in value) || typeof value.title !== 'string') {
                        throw new Error('Account read returned no task title');
                    }
                    const title = value.title;
                    return Object.fromEntries(itemIds.map(id => [id, { title, category: 'unstarted' as const, linkedSessions: [] }]));
                } catch (error) { failures.push(error); throw error; }
            },
        });
        scope.commit();
        const source = { id: `${pluginId}/work-items`, pluginId, pluginVersion: '1.2.3', occurrenceId: 'current',
            definition: contributes.workItems[0]!, executionOrigin };
        const ref = { kind: 'task' as const, pluginId, qualifiedId: { serverId: lifetime.scope.serverId, id: 'task' } };
        try {
            const result = await readBoardTaskItems({ serverId: lifetime.scope.serverId, refs: [ref], sessions: [],
                sources: [source], platform: 'web', reader: index, signal: controller.signal, pluginUiProjection: account.projection });
            expect(failures).toEqual([]);
            expect(result.complete).toBe(true);
            expect(result.items.get(buildWorkBoardItemKeyV1(ref))?.title).toBe('Account-owned task');
            expect(reads).toBe(1);
        } finally {
            controller.abort(); await scope.unwind(); await account.composition.unload(); lifetime.retire();
        }
    });

    it('renders an external live item and dispatches its declared transition as the viewer under normal policy', async () => {
        const { renderScreen, standardCleanup } = await import('@/dev/testkit');
        const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
        const { createSessionListRenderableSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { BoardCardView } = await import('@/components/boards/cards/BoardCardView');
        const { useBoardTaskItems, BoardTaskRefreshContext } = await import('@/components/boards/model/useBoardTaskItems');
        const { buildBoardCards } = await import('@/components/boards/model/boardCards');
        const [{ PluginContributesV2Schema}, { buildWorkBoardItemKeyV1}] = await Promise.all([import('@happier-dev/protocol/plugins/contributions/v2'), import('@happier-dev/protocol/boards/workBoardV1')]);
        const home = rpcHomes.get('server-client-action')!;
        const serverId = home.id;
        const sessionRef = (id: string) => ({ kind: 'session' as const, qualifiedId: { serverId, id } });
        const lead = sessionRef('lead');
        const helper = sessionRef('helper');
        const fixture = createExternalWorkItemsPluginFixture({
            issue: { title: 'Fix checkout', category: 'unstarted', linkedSessions: [],
                transitions: [{ id: 'start', label: 'Start work', category: 'started' }] },
            leadTask: { title: 'Check the logs', category: 'started', linkedSessions: [{ serverId, sessionId: 'lead' }] },
            helperTask: { title: 'Compare traces', category: 'started', linkedSessions: [{ serverId, sessionId: 'helper' }] },
        });
        const producer = await createPluginTestkit({ manifest: fixture.plugin.manifest, module: fixture.plugin });
        const pluginId = fixture.plugin.manifest.id;
        const lifetime = clientAccountLifetime(serverId);
        const executionOrigin = clientActionExecutionOrigin(pluginId);
        const contributes = PluginContributesV2Schema.parse(fixture.plugin.manifest.contributes);
        const hostOrigin = { ...CLIENT_ACTION_HOST_ORIGIN, serverId, executionOrigin };
        const source = { id: `${pluginId}/work-items`, pluginId, pluginVersion: '1.0.0', occurrenceId: 'current',
            definition: contributes.workItems[0]!, executionOrigin, hostOrigin };
        const declaration = fixture.plugin.manifest.contributes!.actions![0]!;
        clientActionSchemasByQualifiedId.set(`${pluginId}/transition`, { inputSchema: declaration.inputSchema ?? {} });
        const action = { ...PluginProjectedActionV2Schema.parse({ id: declaration.id, title: declaration.title,
            scopes: declaration.scopes, surfaces: declaration.surfaces, execution: declaration.execution,
            dangerLevel: declaration.dangerLevel, confirmation: declaration.confirmation, confirmationWhen: declaration.confirmationWhen,
            pluginId, occurrenceId: 'current', available: true }),
            executionOrigin, hostOrigin: { ...CLIENT_ACTION_HOST_ORIGIN, serverId, executionOrigin } };
        const path = 'react-native/tasks/entry.cjs.bundle';
        const graph = PluginUiArtifactsManifestEntryV2Schema.parse({ ...CLIENT_ACTION_ARTIFACT_GRAPH,
            artifactId: fixture.client.artifactId, executable: { exports: [fixture.client.exportName] }, entry: path,
            files: CLIENT_ACTION_ARTIFACT_GRAPH.files.map(file => ({ ...file, relativePath: path })) });
        const bundleId = `reactNativeBundle:${pluginId}:workItems/work-items`;
        const projection: PluginUiProjectionModel = { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1,
            installedPackagesById: { [pluginId]: PluginProjectionInstalledPackageV2Schema.parse({ id: pluginId,
                displayName: 'External tasks', version: '1.0.0', enabled: true, source: { kind: 'localPath', locator: pluginId } }) },
            workItemsById: { [source.id]: source }, actionsById: { [`${pluginId}/transition`]: action },
            reactNativeBundlesById: { [bundleId]: { id: bundleId, pluginId, occurrenceId: 'current',
                contributionKind: 'reactNativeBundle', contributionId: 'workItems/work-items', generatedOwnerKind: 'clientContribution',
                artifactGraph: graph, hostOrigin, runtime: { decision: { state: 'load' }, loadPolicy: { source: 'installedArtifact' },
                    cacheIdentity: { artifactDigest: graph.digest } } } } };
        const composition = getInstalledPluginUiClientExecutableComposition();
        const cache = createPluginReactNativeBundleCache();
        // Work-item executables activate only on mounted consumer demand (6491558166f); the
        // Board consumer owns that demand, so acquire it through its owner before resolving.
        const { acquirePluginUiExecutableConsumerDemand, readPluginUiExecutableConsumerDemand } =
            await import('@/components/plugins/reactNative/clientExecutableConsumerDemand');
        onTestFinished(acquirePluginUiExecutableConsumerDemand(lifetime.scope, 'workItems', source.id));
        const resolved = resolveProjectedPluginUiClientExecutables({ actionProjection: { projection }, platform: 'web',
            consumerDemand: readPluginUiExecutableConsumerDemand(lifetime.scope) });
        expect(resolved).toHaveLength(1);
        for (const entry of resolved) cache.putInstalledArtifact({ identity: entry.cacheIdentity,
            bytes: new Uint8Array([47, 47, 32, 102, 105, 120, 116, 117, 114, 101]), format: 'plainJs' });
        let finishDiscovery: (() => void) | undefined;
        let holdDiscovery = false;
        const activations = await composition.reconcile(resolved.map(entry => ({ ...entry, cache, identity: entry.cacheIdentity,
            accountLifetime: lifetime, isCurrent: lifetime.isCurrent, backend: { backendId: 'commonJs' as const, available: true,
                // Installed bytes are the external loader boundary; real source registration stays below it.
                loadInstalledBundle: async () => (api: PluginClientApi) => api.workItems.register('work-items', {
                    resolve: fixture.runtime.resolve,
                    findLinked: async request => {
                        if (holdDiscovery) await new Promise<void>(resolve => { finishDiscovery = resolve; });
                        return fixture.runtime.findLinked(request);
                    },
                }),
            } })));
        expect(activations.map(attempt => attempt.result)).toEqual([{ ok: true }]);
        const ref = { kind: 'task' as const, pluginId, qualifiedId: { serverId, id: 'issue' } };
        const refs = [ref];
        const key = buildWorkBoardItemKeyV1(ref);
        const sessionRows = new Map([lead, helper].map(({ qualifiedId: { id } }) => [id,
            createSessionListRenderableSessionFixture({ id, serverId, active: true, activeAt: Date.now() })]));
        function LiveTask({ filtered }: { filtered: readonly ReturnType<typeof sessionRef>[] }) {
            const result = useBoardTaskItems(serverId, refs, filtered);
            const cards = buildBoardCards(result.refs.map(ref => ({ key: buildWorkBoardItemKeyV1(ref), ref,
                available: true, picked: ref.qualifiedId.id === 'issue', sourced: ref.qualifiedId.id !== 'issue' })), {
                nowMs: Date.now(), task: ref => result.items.get(buildWorkBoardItemKeyV1(ref)) ?? null,
                session: ref => sessionRows.get(ref.qualifiedId.id) ?? null, workflow: () => null, workflowRun: () => null, machine: () => null,
                accountScopedHome: () => true, machineSessionCounts: new Map() });
            return React.createElement(BoardTaskRefreshContext.Provider, { value: result.refresh },
                cards.map(card => React.createElement(BoardCardView, { key: card.key, card })));
        }
        const owner: AppShellPluginUiProjectionValue = { pluginUiProjection: projection, pluginBrowserProjection: null,
            phase: 'current', interactionEnabled: true, machineId: null, serverId, platform: 'web', accountLifetime: lifetime,
            clientExecutableActivation: { status: 'ready' }, reloadConnectedAccountProjection: () => {}, reloadClientExecutables: () => {} };
        const render = (value = owner, filtered = [lead]) => React.createElement(AppShellPluginUiProjectionValueProvider, { value },
            React.createElement(LiveTask, { filtered }));
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { ActionInvokeInputSchema } = await import('@happier-dev/protocol/actions/actionInvokeInput');
        const machineId = getPluginMachineExecutionOriginRef(executionOrigin).machineId;
        const requests: ReturnType<typeof ActionInvokeInputSchema.parse>[] = [];
        let answer: Readonly<{ kind: string; artifactId: string; actionId: string }> | null = null;
        const boundary = await createExternalActionAccountHttpBoundary({
            serverUrl: home.serverUrl, serverIdentityId: 'srv_client_action', accountId: home.accountId, machineId,
            actionId: 'action.invoke', tokenEpoch: 0, requesterInvocation: 'optional',
            execute: (value, context) => {
                expect(context.target).toEqual({ kind: 'machine', machineId });
                expect(context.invocation).toMatchObject({ caller: { kind: 'host' }, surface: 'ui', authority: 'present_user' });
                expect(context.envelope).not.toHaveProperty('pluginInvocation');
                const request = ActionInvokeInputSchema.parse(value);
                requests.push(request);
                return answer ?? producer.invokeAction(request.action.localId, request.input, { surface: 'ui' });
            },
        });
        network.setHttpResponder(async (url, init) => {
            const request = new URL(String(url));
            return await boundary.handle(request, init) ?? createEmptyAccountBootstrapHttpResponse(request.pathname, init);
        });
        const previous = getStorage().getState();
        const [{ Modal }, { t }] = await Promise.all([import('@/modal'), import('@/text')]);
        const said = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        try {
            const screen = await renderScreen(render());
            const transitionId = `board-card:${key}:transition:start`, menuId = `board-card:${key}:menu`;
            /** What the card's menu offered; the menu is closed again, as it is once a row is pressed. */
            const offered = async () => {
                const menu = await openDropdownMenu(screen, menuId);
                await dismissDropdownMenu(screen, menuId);
                return menu;
            };
            const offers = async () => (await offered()).items.map(item => item.id);
            await vi.waitFor(async () => expect(await offers()).toContain(transitionId));
            expect(screen.getTextContent()).toContain('Check the logs');
            holdDiscovery = true;
            await screen.update(render(owner, [lead, helper]));
            await vi.waitFor(() => expect(finishDiscovery).toBeDefined());
            expect.soft(screen.getTextContent()).toContain('Fix checkout');
            expect.soft(screen.getTextContent()).toContain('Check the logs');
            expect(screen.getTextContent()).not.toContain('Compare traces');
            holdDiscovery = false;
            await act(async () => finishDiscovery?.());
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Compare traces'));

            finishDiscovery = undefined;
            holdDiscovery = true;
            await screen.update(render());
            await vi.waitFor(() => expect(finishDiscovery).toBeDefined());
            expect.soft(screen.getTextContent()).toContain('Fix checkout');
            expect.soft(screen.getTextContent()).toContain('Check the logs');
            expect(screen.getTextContent()).not.toContain('Compare traces');
            holdDiscovery = false;
            await act(async () => finishDiscovery?.());
            await vi.waitFor(async () => expect(await offers()).toContain(transitionId));
            await chooseDropdownMenuItem(screen, menuId, transitionId);
            await vi.waitFor(() => expect(requests).toHaveLength(1));
            expect(requests[0]).toEqual({ action: { pluginId, localId: 'transition' }, expectedContributorOccurrenceId: 'current',
                input: { serverId, itemId: 'issue', transitionId: 'start' } });
            expect(network.requests.map(request => request.method)).not.toContain(RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE);
            expect(screen.findHostByTestId(`board-card:${key}:word`)?.props.children).toBe('Start work');
            expect(screen.findHostByTestId(menuId)?.props.disabled).not.toBe(true);
            const { transitionAction: _transitionAction, ...readOnly } = source.definition;
            await screen.update(render({ ...owner, pluginUiProjection: { ...projection,
                workItemsById: { [source.id]: { ...source, definition: readOnly } } } }));
            // Without a Session or a move there is nothing to offer, so the card has no menu.
            expect(screen.findHostByTestId(menuId)).toBeNull();
            expect(screen.getTextContent()).toContain('Fix checkout');
            await screen.update(render());
            getStorage().setState(state => ({ settings: { ...state.settings, actionsSettingsV1: normalizeActionsSettingsV1({ v: 1,
                actions: { [`${pluginId}/actions/transition`]: { approvalRequiredSurfaces: ['ui'] } } }) } }));
            // The existing native confirmation boundary cancels; no provider write follows.
            await chooseDropdownMenuItem(screen, menuId, transitionId);
            expect(requests).toHaveLength(1);
            // The question names the Task and the state as the card does, never by their ids.
            expect(vi.mocked(Modal.show).mock.calls.at(-1)?.[0]).toMatchObject({ props: { description: 'Item: Fix checkout\nNew status: Start work' } });
            // A saved approval of the same change reads the same way; the exact ids stay in Technical details.
            const [{ useTargetActionApprovalPresentation }, { resolveApprovalRequestApproveAdmission }, { TargetActionApprovalRequestV1Schema }] = await Promise.all([
                import('@/components/approvals/useTargetActionApprovalPresentation'), import('@/components/approvals/approvalFieldValues'),
                import('@happier-dev/protocol/approvals/targetActionApprovalRequestV1')]);
            const saved = (itemId: string) => TargetActionApprovalRequestV1Schema.parse({ v: 1, kind: 'plugin_target_action', status: 'open',
                createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'agent' }, requestedSurface: 'agent',
                qualifiedActionId: `${pluginId}/actions/transition`, input: { serverId, itemId, transitionId: 'start' }, secretInputPaths: [],
                inputFields: declaration.confirmation!.inputFields, sourceCustody: { kind: 'development', registeredRootId: 'root' },
                policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), summary: 'Change task status?' });
            let shown: unknown[] = [];
            const Approval = ({ request }: { request: ReturnType<typeof saved> }) => {
                const { fieldPresentation } = useTargetActionApprovalPresentation(request, lifetime);
                shown = resolveApprovalRequestApproveAdmission(request, fieldPresentation).presentation.rows
                    .flatMap(row => row.kind === 'value' && !row.technical ? [row.value] : []);
                return null;
            };
            for (const [itemId, words] of [['issue', ['Fix checkout', 'Start work']],
                ['gone', [t('approvals.referenceNameUnavailable'), t('approvals.referenceNameUnavailable')]]] as const) {
                const request = saved(itemId);
                const review = await renderScreen(React.createElement(AppShellPluginUiProjectionValueProvider, { value: owner },
                    React.createElement(Approval, { request })));
                await vi.waitFor(() => expect(shown).toEqual(words));
                await review.unmount();
            }
            expect(screen.findHostByTestId(menuId)?.props.disabled).not.toBe(true);
            getStorage().setState(state => ({ settings: { ...state.settings, actionsSettingsV1: normalizeActionsSettingsV1({ v: 1,
                actions: { [`${pluginId}/actions/transition`]: { enabled: false } } }) } }));
            said.mockClear();
            await chooseDropdownMenuItem(screen, menuId, transitionId);
            expect(requests).toHaveLength(1);
            // The refusal says who can change it and where; a change that still waits for approval says that, not nothing.
            await vi.waitFor(() => expect(said).toHaveBeenCalledWith(t('actionConfirmations.turnedOffTitle', { action: t('workflows.page.blocks.menuAction') }),
                t('actionConfirmations.turnedOffMessage'), [expect.anything(), expect.objectContaining({ text: t('actionConfirmations.openActionSettings') })]));
            said.mockClear();
            getStorage().setState(state => ({ settings: { ...state.settings,
                actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: {} }) } }));
            answer = { kind: 'approval_request_created', artifactId: 'board-review', actionId: 'action.invoke' };
            await chooseDropdownMenuItem(screen, menuId, transitionId);
            await vi.waitFor(() => expect(requests).toHaveLength(2));
            await vi.waitFor(() => expect(said).toHaveBeenCalledWith(t('toolView.approvalRequested.title'), t('toolView.approvalRequested.description')));
            // The plugin listing is read again while a press is on its way: the same Action, so the press goes through.
            await vi.waitFor(() => expect(screen.findHostByTestId(menuId)?.props.disabled).not.toBe(true));
            said.mockClear();
            const pressing = await offered();
            pressing.onSelect(transitionId);
            await screen.update(render({ ...owner, pluginUiProjection: { ...projection,
                actionsById: { [`${pluginId}/transition`]: { ...action } } } }));
            await vi.waitFor(() => expect(said).toHaveBeenCalledOnce());
            expect(said).toHaveBeenCalledWith(t('toolView.approvalRequested.title'), t('toolView.approvalRequested.description'));
            expect(requests).toHaveLength(3);
            lifetime.retire();
            await act(async () => pressing.onSelect(transitionId));
            expect(requests).toHaveLength(3);
            const nextLifetime = clientAccountLifetime(serverId, 'different-account');
            onTestFinished(nextLifetime.retire);
            await screen.update(render({ ...owner, accountLifetime: nextLifetime }, [lead, helper]));
            expect(screen.getTextContent()).not.toContain('Fix checkout');
            expect(screen.getTextContent()).not.toContain('Check the logs');
        } finally {
            said.mockRestore();
            await standardCleanup(); await composition.unload(); await producer.dispose();
            getStorage().setState(previous);
        }
    });

    it.each([
        ['Cancel', 'default settings'],
        ['Cancel', 'saved Ask'],
        ['Cancel', 'Agent'],
        ['Cancel', 'changes approval policy'],
        ['Edit schedule', 'default settings'],
        ['Edit schedule', 'saved Ask'],
    ] as const)('executes Social %s through the Account Action front door (%s)', async (operation, mode) => {
        const ask = mode === 'saved Ask';
        const agent = mode === 'Agent';
        const edits = operation === 'Edit schedule';
        const [{ PLUGIN_MANIFEST }, { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID, SOCIAL_POSTS_PAGE }, { socialAccountActions },
            { installPortableAccountPluginReleaseForTest }, { scopedHomeActionExecutor }, { WORKFLOW_TRIGGER_UPDATE_ACTION_ID },
            { isPluginActionApprovalRequestCreated }, { createWorkflowAutomationDetailFixture, createWorkflowAutomationHttpBoundary },
            { answerExternalActionAccountForHome }, { executeExternalAction },
            { scheduledWorkflow }, { WorkflowDefinitionV1Schema }, { AutomationStoredWorkflowDefinitionV2Schema },
            externalActionApi, { encodeExternalActionResolvedTargetV1 }, { signExternalActionMachineRequestV1 }] = await Promise.all([
            import('../../../../../../packages/plugins/social/src/manifest'),
            import('@happier-dev/plugins-social/action-ids'),
            import('../../../../../../packages/plugins/social/src/socialAccountActions'),
            import('@/dev/testkit/harness/portableAccountPlugin'),
            import('@/sync/ops/actions/scopedHomeActionExecutor'),
            import('@happier-dev/protocol/actions/workflowTriggerActionIds'),
            import('@happier-dev/plugin-sdk/actions'),
            import('@/dev/testkit/harness/workflowAutomationHttpBoundary'),
            import('@/dev/testkit/harness/externalActionAccountHttpBoundary'),
            import('../../../../../cli/src/daemon/externalActions/executeExternalAction'),
            import('../../../../../../packages/plugins/social/src/scheduleAuthoring'),
            import('@happier-dev/protocol/workflows/workflowV1'),
            import('@happier-dev/protocol/automations/automationWorkflowRecipeV2'),
            import('@happier-dev/protocol/actions/externalActionApi'),
            import('@happier-dev/protocol/actions/externalActionExecutionAuthorization'),
            import('@happier-dev/protocol/actions/externalActionMachineSignature'),
        ]);
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        await homes.reset();
        const accountId = 'test-account';
        const serverId = await homes.addHome({ name: 'Social cancellation', serverUrl: 'https://social-cancel.test',
            serverIdentityId: 'srv_social_cancel', accountId, currentAccount: true, accountEncryptionMode: 'plain', hostedEscrowEnabled: true });
        const lifetime = clientAccountLifetime(serverId);
        const automationId = 'social-cancel-automation';
        const triggerId = 'social-cancel-trigger';
        const machineId = 'machine-1';
        const automations = createWorkflowAutomationHttpBoundary();
        const timer = createWorkflowAutomationDetailFixture({ id: automationId, revision: 1, triggerId,
            definition: WorkflowDefinitionV1Schema.parse(scheduledWorkflow('contributedAccount')) });
        const recipe = timer.executionRecipe;
        if (recipe?.v !== 2 || recipe.workflow.t !== 'plain') throw new Error('Expected the saved Social timer recipe');
        automations.rows.set(automationId, { ...timer,
            executionRecipe: { ...recipe, workflow: { t: 'plain', v: AutomationStoredWorkflowDefinitionV2Schema.parse({
                ...AutomationStoredWorkflowDefinitionV2Schema.parse(recipe.workflow.v),
                inputs: { scheduledPostId: 'social-post',
                    contributedAccount: { service: { pluginId: 'fixture.publisher', localId: 'publish' }, accountId: 'publisher' } },
            }) } },
            triggers: timer.triggers.map(trigger => trigger.kind !== 'schedule' ? trigger : {
                ...trigger, schedule: { kind: 'once', scheduledAt: Date.now() + 60_000 },
            }),
        });
        for (const route of ['/v3/automations', '/v3/automations/query']) {
            homes.answer(serverId, `POST ${route}`, { select: async (_raw, http) => {
                const response = await automations.handle(new URL(http.url), http.init);
                if (!response) throw new Error('Missing Automation HTTP boundary');
                return { status: response.status, body: await response.json() };
            } });
        }
        const computerApproval = createDeferred<void>();
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            actionAutomations: createActionAutomationPortV1({ accountId,
                seed: async () => ({ v: 1, rows: [] }), settle: async () => {} }),
            approvalsCreate: async ({ request }) => {
                expect(request.actionId).toBe(WORKFLOW_TRIGGER_UPDATE_ACTION_ID);
                computerApproval.resolve();
                return { artifactId: 'computer-cancel-approval' };
            },
            workflowAction: async () => { throw new Error('Unapproved schedule change reached persistence'); },
        }));
        const machine = await answerExternalActionAccountForHome(homes, serverId, {
            actionId: WORKFLOW_TRIGGER_UPDATE_ACTION_ID, machineId, installationId: 'cancel-installation', tokenEpoch: 0,
            failure: value => {
                const parsed = ActionExecuteFailureSchema.safeParse(value);
                return parsed.success ? parsed.data : null;
            },
            async execute(_input, received) {
                const authorization = received.authorization;
                expect(received.invocation.mountedHostedUiAction).toBeUndefined();
                const resolveTarget = async () => received.target;
                const result = await executeExternalAction({
                    receivingCustody: testAccountActionCustody, actionId: WORKFLOW_TRIGGER_UPDATE_ACTION_ID,
                    envelope: received.envelope,
                    principal: { accountId, authentication: { kind: 'account', tokenEpoch: 0 }, authority: 'present_user' },
                    currentMachineId: machineId, currentAccountId: accountId, currentServerId: serverId,
                    currentInstallationId: authorization.binding.installationId,
                    externalActionMachineRequestPrivateKey: machine.installationPrivateKey,
                    executionAuthorization: authorization,
                    ...(received.signal ? { signal: received.signal } : {}),
                    verifyExecutionAuthorization: async ({ authorization, effectActionId, target, signal }) => {
                        const { binding, token } = authorization;
                        const path = externalActionApi.bindExternalActionExecutionAuthorizationVerifyHttpPathV1(binding.actionId);
                        const body = { v: 1 as const, binding };
                        const signature = signExternalActionMachineRequestV1({
                            authorizationToken: token, effectActionId, target,
                            installationId: binding.installationId, requestId: binding.requestId,
                            method: 'POST', path, body, privateKey: machine.installationPrivateKey,
                        });
                        const response = await machine.handle(new URL(path, 'https://social-cancel.test'), {
                            method: 'POST', body: JSON.stringify(body), signal,
                            headers: {
                                [externalActionApi.EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: token,
                                [externalActionApi.EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
                                [externalActionApi.EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                                [externalActionApi.EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signature,
                            },
                        });
                        return response?.ok === true;
                    },
                    executor, resolveTarget,
                    prepareRequesterAccountContext: async () => ({ authorization, executor, resolveTarget,
                        invocation: received.invocation, resolveEncryption: async () => null, dispose: async () => {} }),
                });
                if (result.kind !== 'response' || !('execution' in result.response)) throw new Error(JSON.stringify(result));
                return result.response.execution.ok ? result.response.execution.result : result.response.execution;
            },
        });
        await publishManageMachine(lifetime.scope, machineId, { activeAt: Date.now(),
            access: machine.machine.access, installationId: 'cancel-installation', installationMlDsa65PublicKey: machine.machine.installationMlDsa65PublicKey });
        for (const method of ['GET', 'PATCH', 'PUT'] as const) {
            homes.answer(serverId, `${method} /v3/automations/${automationId}`, { select: async (_raw, http) => {
                const response = await automations.handle(new URL(http.url), http.init);
                if (!response) throw new Error('Missing Automation HTTP boundary');
                return { status: response.status, body: await response.json() };
            } });
        }
        const action = { pluginId: SOCIAL_PLUGIN_ID, localId: edits ? SOCIAL_ACTIONS.scheduledUpdate : SOCIAL_ACTIONS.scheduledCancel };
        const scheduledAt = Date.now() + 120_000;
        const display = { name: 'Publish scheduled social post', description: 'Edited' };
        const change: PluginAccountActionHandler = async (_input, context) => {
            const result = await context.services.actions.execute(WORKFLOW_TRIGGER_UPDATE_ACTION_ID, {
                automationId, ...(edits || mode === 'changes approval policy' ? { triggerId } : {}),
                expectedRevision: 1, patch: edits ? {
                    enabled: true, display,
                    trigger: { kind: 'schedule', schedule: { kind: 'once', scheduledAt }, advanceRevision: true },
                } : {
                    enabled: false, ...(mode === 'changes approval policy' ? { actionApproval: 'automatic' } : {}),
                },
            }, { signal: context.signal });
            if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required' });
            return edits ? { scheduledPostId: 'social-post', automationId, scheduledAt } : { scheduledPostId: 'social-post', cancelled: true };
        };
        const { activateAccount } = definePlugin({ id: SOCIAL_PLUGIN_ID, version: PLUGIN_MANIFEST.version, displayName: 'Social',
            actions: { ...socialAccountActions, [action.localId]: { ...socialAccountActions[action.localId], run: change } } });
        const installed = await installPortableAccountPluginReleaseForTest({ manifest: PLUGIN_MANIFEST,
            activate: activateAccount, accountLifetime: lifetime });
        const projection = readPluginAccountAvailability(lifetime.scope).readAccountUiProjection();
        const resolveContributedAction = createPluginUiProjectedActionResolver(projection?.actionsById);
        const declaration = resolveContributedAction(action);
        if (!declaration?.available) throw new Error('Expected the installed Social schedule Action');
        const requestSurface = { ...COMPOSED_SURFACE, pluginId: SOCIAL_PLUGIN_ID, contributionId: SOCIAL_POSTS_PAGE };
        const surface = createPluginSurfaceContextFixture({ accountEncryptionMode: 'plain', mount: { kind: 'destination',
            destination: { pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_POSTS_PAGE }, container: 'appPage' }, target: { kind: 'app' } });
        const accountContext = { serverId, expectedAccountId: accountId, authority: 'present_user' as const,
            surface: 'ui' as const, actionCaller: { kind: 'host' as const } };
        const hostAction = { execute: scopedHomeActionExecutor(lifetime.scope, {}), context: accountContext };
        const host = createPluginSurfaceActionHostApi({ surfaceContext: requestSurface,
            callerBinding: { pluginId: SOCIAL_PLUGIN_ID, contributionLocalId: SOCIAL_POSTS_PAGE,
                occurrenceId: declaration.occurrenceId, pluginVersion: PLUGIN_MANIFEST.version },
            callerPageOrigin: { kind: 'account' }, actionAccountLifetime: lifetime, clientAction: {}, resolveContributedAction,
            hostAction,
        });
        const previous = getStorage().getState();
        if (ask) await homes.requireUiApproval(serverId, WORKFLOW_TRIGGER_UPDATE_ACTION_ID);
        const artifacts = homes.artifacts(serverId);
        const approval = createDeferred<string>();
        const stop = homes.subscribe(() => {
            for (const artifact of artifacts.list()) {
                const parsed = ApprovalRequestV2Schema.safeParse(JSON.parse(artifacts.readPlainBody(artifact.id) ?? 'null'));
                if (parsed.success && parsed.data.actionId === WORKFLOW_TRIGGER_UPDATE_ACTION_ID && parsed.data.status === 'open') approval.resolve(artifact.id);
            }
        });
        accountBrowserRelay.enabled = true;
        nestedActionConfirmation.onShow = approve => approve();
        try {
            const carrier = await physicalHostApiCarrier('hosted-web', host, lifetime.isCurrent, 'plain', requestSurface, true, surface);
            try {
                const caller = new AbortController();
                const input = { scheduledPostId: 'social-post', ...(edits ? { parts: [{ text: 'Edited' }], scheduledAt } : {}) };
                const pending = settleComposed(agent
                    ? dispatchPluginSurfaceAction({ action, input, invocationSurface: 'agent', signal: caller.signal,
                        actionAccountLifetime: lifetime, clientAction: {}, resolveContributedAction,
                        hostAction: { ...hostAction, context: { ...accountContext, surface: 'agent', authority: 'account_automation' } },
                    }).then(result => {
                        if (!result.ok) throw new PluginError({ code: result.code });
                        return result.result;
                    })
                    : carrier.api.executeAction(action, input, { signal: caller.signal }));
                const outcome = await Promise.race([
                    pending,
                    approval.promise.then(() => ({ settled: 'app-asked' })),
                    computerApproval.promise.then(() => ({ settled: 'computer-asked' })),
                ]).finally(() => caller.abort());
                const schedule = automations.rows.get(automationId);
                if (mode !== 'default settings') {
                    expect(outcome).toEqual({ settled: 'app-asked' });
                    expect(await pending).toMatchObject({ settled: 'rejected' });
                    expect(schedule?.enabled).toBe(true);
                } else if (edits) {
                    expect(outcome).toMatchObject({ settled: 'fulfilled', result: { scheduledAt } });
                    if (!schedule) throw new Error('Expected the saved Social schedule');
                    expect(schedule).toMatchObject({ enabled: true,
                        triggers: [{ id: triggerId, schedule: { kind: 'once', scheduledAt } }] });
                    const { readAutomationDefinitionDisplayV1 } = await import('@happier-dev/protocol/automations/automationDefinitionDisplayReaderV1');
                    expect(readAutomationDefinitionDisplayV1({ definition: schedule,
                        encryption: { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } },
                    })).toEqual({ kind: 'available', source: 'workflowDefinition', display });
                    expect(artifacts.list()).toHaveLength(0);
                } else {
                    expect(outcome).toMatchObject({ settled: 'fulfilled', result: { cancelled: true } });
                    expect(schedule?.enabled).toBe(false);
                    expect(artifacts.list()).toHaveLength(0);
                }
            } finally { await carrier.dispose(); }
        } finally {
            stop(); accountBrowserRelay.enabled = false; nestedActionConfirmation.onShow = null;
            getStorage().setState(previous); host.dispose?.(); await installed.dispose(); clearPluginAccountAvailabilityProjection(); lifetime.retire(); await homes.reset();
        }
    });
});

it('names the item and its new state of a connected source in the question and saved request', async () => {
    const { PLUGIN_MANIFEST: firstSource } = await import('../../../../../../packages/plugins/linear/src/manifest');
    const { PLUGIN_MANIFEST: secondSource } = await import('../../../../../../packages/plugins/jira/src/manifest');
    const { PLUGIN_MANIFEST: thirdSource, GITHUB_TRIAGE_ACTION_IDS_V1 } =
        await import('../../../../../../packages/plugins/scm-github/src/manifest');
    const { LINEAR_ACTIONS } = await import('../../../../../../packages/plugins/linear/src/contracts');
    const { JIRA_ACTIONS } = await import('../../../../../../packages/plugins/jira/src/contracts');
    const { createTriageSourceV1Fixture } = await import('@happier-dev/triage-protocol/testing/v1');
    const { TargetActionApprovalRequestV1Schema } = await import('@happier-dev/protocol/approvals/targetActionApprovalRequestV1');
    const { preparePluginActionConfirmation } = await import('./pluginSurfaceFeedback');
    const { useTargetActionApprovalPresentation } = await import('@/components/approvals/useTargetActionApprovalPresentation');
    const { resolveApprovalRequestApproveAdmission } = await import('@/components/approvals/approvalFieldValues');
    const { t } = await import('@/text');
    const fixture = createTriageSourceV1Fixture();

    for (const [manifest, localId, transitionId, stateName, entryId, designation] of [
        [firstSource, LINEAR_ACTIONS.transition, 'opaque-workflow-state', `${t('common.unknown')} (opaque-workflow-state)`, 'opaque-source-entry', 'ENG-12'],
        [secondSource, JIRA_ACTIONS.transition, '47', `${t('common.unknown')} (47)`, '10045', 'SHOP-12'],
        [thirdSource, GITHUB_TRIAGE_ACTION_IDS_V1.transition, 'not_planned', 'Not planned', '312', 'acme/widgets#312'],
        // Without the item's designation its own number is still the best name the request carries.
        [thirdSource, GITHUB_TRIAGE_ACTION_IDS_V1.transition, 'not_planned', 'Not planned', '312', null],
    ] as const) {
        const declaration = manifest.contributes.actions?.find(action => action.id === localId);
        if (!declaration?.confirmation?.inputFields) throw new Error('Expected declared transition operands');
        const action = PluginProjectedActionV2Schema.parse({
            id: localId, pluginId: manifest.id, occurrenceId: 'current', available: true,
            title: declaration.title, scopes: declaration.scopes, surfaces: declaration.surfaces,
            execution: declaration.execution, dangerLevel: declaration.dangerLevel, confirmation: declaration.confirmation,
        });
        const input = {
            v: 1,
            instance: { ...fixture.configuredInstance, instance: { ...fixture.configuredInstance.instance,
                source: { ...fixture.configuredInstance.instance.source, pluginId: manifest.id } } },
            localRef: { ...fixture.getInput.localRef, kindId: 'issue', entryId },
            ...(designation ? { lastKnownLocator: { v: 1, displayPath: designation } } : {}),
            transitionId,
        };
        const question = await preparePluginActionConfirmation({ isCurrent: () => true }, { action, input });
        const itemName = designation ?? entryId;
        expect(question?.message).toContain(`Item: ${itemName}\nNew status: ${stateName}`);

        const request = TargetActionApprovalRequestV1Schema.parse({ v: 1, kind: 'plugin_target_action', status: 'open',
            createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'agent' }, requestedSurface: 'agent',
            qualifiedActionId: `${manifest.id}/actions/${localId}`, input, secretInputPaths: [],
            inputFields: declaration.confirmation.inputFields, sourceCustody: { kind: 'development', registeredRootId: 'root' },
            policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), summary: 'Change task status?' });
        const review = await renderHook(() => useTargetActionApprovalPresentation(request, null));
        const values = resolveApprovalRequestApproveAdmission(request, review.getCurrent().fieldPresentation).presentation.rows
            .flatMap(row => row.kind === 'value' && !row.technical ? [row.value] : []);
        expect(values.slice(-2)).toEqual([itemName, stateName]);
        await review.unmount();
    }
});
