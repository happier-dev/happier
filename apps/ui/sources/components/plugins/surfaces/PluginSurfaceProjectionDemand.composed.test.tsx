import * as React from 'react';
import { readFileSync } from 'node:fs';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createRegistryHostV1, createPluginRegistrySourceDescriptorV1, projectPluginRegistrySourceDeclarationV1, RegistryFetchRequestV1Schema } from '@happier-dev/protocol/registries';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { PLUGIN_MANIFEST } from '../../../../../../packages/plugins/deployment-templates/src/manifest';
import { CHANNELS_UI, PLUGIN_MANIFEST as CHANNELS_MANIFEST } from '../../../../../../packages/plugins/channels/src/manifest';
import { createServiceColumnSource } from '../../../../../../packages/plugin-sdk/fixtures/external-targeted-packages/list-extension-source';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { WidgetSetupStep } from '@/components/widgets/add/WidgetSetupStep';
import type { WidgetSetupStepModel } from '@/components/widgets/add/widgetSetupModel';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { NewAppScreen } from '@/components/projects/starters/NewAppScreen';
import { AllDeploymentsView, type AllDeploymentsRead } from '@/components/projects/deployments/AllDeploymentsScreen';
import { ProjectDeploymentsView } from '@/components/projects/deployments/ProjectDeploymentsBody';
import { createDeploymentReadControllerV1 } from '@happier-dev/deployments';
import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SESSION_CONSUMPTION_REPLACE_EVENT, SessionConsumptionReplaceV1Schema,
    SessionConsumptionReplaceAckV1Schema } from '@happier-dev/protocol/sessions/sessionConsumptionV1';
import { buildDeferredDaemonProjectionSections, daemonProjectionPluginSectionId, demandedDaemonProjectionSections,
    DaemonContributionRegistryProjectionDescribeRequestSchema, PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityMaterializationsReadActionOutputV1Schema,
    PluginAvailabilityIntentsListActionInputV1Schema, PluginAvailabilityIntentsListActionOutputV1Schema,
    PLUGIN_ACCOUNT_AVAILABILITY_INTENT_PAGE_SIZE, PluginAccountAvailabilityIntentReadResponseV1Schema,
    PluginMachineMaterializationV1Schema } from '@happier-dev/protocol/plugins/availability';
import { createMachineFixture, createSessionFixture, flushHookEffects, renderScreen } from '@/dev/testkit';
import { renderWithAppProviders } from '@/dev/testkit/render/renderWithAppProviders';
import { createPlainMachineRowFixture, createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { widgetProjectionEntry } from '@/dev/testkit/fixtures/pluginWidgetProjectionFixtures';
import { installRealActionExecutorModuleLoader, serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { PluginPagePresentation } from '@/components/plugins/pages/PluginPagePresentation';
import { type AppShellPluginUiProjectionValue, AppShellPluginUiProjectionProvider, AppShellPluginUiProjectionValueProvider, useAppShellPluginUiProjection,
    useProjectedConnectedServicesRegistry } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { useConnectedServicesAgents } from '@/components/settings/connectedServices/model/useConnectedServicesAgents';
import PluginStoreKindSurface from '@/components/store/StorePluginKindSurface';
import { StoreDiscover, STORE_DISCOVER_SECTIONS } from '@/components/store/StoreDiscover';
import { listStoreKindContributions } from '@/components/store/catalog/storeKindContributions';
import { projectPluginStoreKindDeclarationV1 } from '@happier-dev/protocol/plugins/contributions/storeKinds';
import { PluginSurfaceProjectionDemand } from './PluginSurfaceProjectionDemand';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { DISCUSSION_HTTP_PATHS_V1, DiscussionListResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { DiscussionsList } from '@/components/discussions/DiscussionsList';
import { SessionConversationsBody } from '@/components/sessions/conversations/SessionConversationsBody';
import { SessionsList } from '@/components/sessions/shell/SessionsList';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { CommandPaletteProvider } from '@/components/appShell/commandPalette/CommandPaletteProvider';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { WorkflowsColumn } from '@/components/workflows/column/WorkflowsColumn';
import { WorkflowRunsViewMenu } from '@/components/workflows/library/WorkflowsViewMenu';
import { SkillsSettingsLayout } from '@/components/settings/skills/SkillsSettingsLayout';
import { MountedPluginActionControls } from './MountedPluginActionControls';
import { createPluginSurfaceActionControls } from './pluginSurfaceActionControls';
import { readPluginUiContributionOrigin, readPluginUiContributionSupplies } from '@/sync/domains/plugins/ui/projectionUnion';
import type { PluginUiSurfaceContextV1 } from '@happier-dev/protocol/plugins/ui';
import { usePluginSurfaceExecutionOrigin } from './pluginSurfaceExecutionOrigin';
import { PluginMachineExecutionOriginSelectorView, usePluginMachineExecutionOriginPagePickerState } from '@/components/settings/machines/PluginMachineExecutionOriginSelector';
import { SettingsCatalogOverviewGroup } from '@/components/settings/SettingsCatalogOverviewGroup';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { t } from '@/text';
import { InputTypePickerHostProvider } from '@/components/sessions/actions/InputTypePickerHostProvider';
import { ScmComparisonScopePicker } from '@/components/sessions/files/comparison/ScmComparisonScopePicker';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { HappierInputField, useHappierInputPickerPort, type HappierInputPickerPort } from '@happier-dev/plugin-ui/presentation';
import { normalizePluginUiProjection } from '@/sync/domains/plugins/ui/projection';
import { Modal, ModalProvider } from '@/modal';
import { showStoreAppPreparation } from '@/components/store/StoreAppPreparation';
import { describeRegistrySourceFailure } from '@/registries/describeRegistrySourceStatus';
import { PluginPresentedExecutionOriginProjectionDemand, readPluginPresentedExecutionOriginProjectionTargets } from '@/sync/domains/machines/administration/usePluginExecutionOriginProjectionDemand';
import { isPluginMachineExecutionOriginCandidateSelectable } from '@/sync/domains/machines/administration/pluginExecutionOrigin';
import {
    readCurrentAppShellPluginUiExecutionOriginCandidates,
    readCurrentAppShellPluginUiProjection,
    subscribeCommittedAppShellPluginUiExecutionOriginCandidates,
    subscribeCommittedAppShellPluginUiProjection,
} from '@/components/appShell/plugins/committedPluginUiProjection';
import { WidgetSurface } from '@/components/widgets/surface/WidgetSurface';
import { readWidgetDescriptor } from '@/components/widgets/widgetCatalog';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { usePluginUiProjectionCurrentness, PLUGIN_UI_SECTIONS } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import { mountedPluginUiSections, pluginUiSections, REGISTRY_SOURCE_PROJECTION_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';
import { clearDaemonMergedProjectionCacheForTests, loadDaemonMergedProjectionCacheEntry,
    readCachedDaemonMergedProjectionCacheEntry } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 } from '@happier-dev/triage-protocol/v1';
import { ReviewFindingRow } from '@/components/sessions/reviews/findings/ReviewFindingRow';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { ReviewDetailHost } from '@/components/reviews/detail/ReviewDetailHost';
import { buildReviewCommentFixture, storePlainReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { Dimensions } from 'react-native';
import { machineAdministrationTargetPreferencesFixture, readMachineAdministrationTargetPreferencesFixture, setPluginMachineExecutionOriginPreferenceFixture } from '@/dev/testkit/fixtures/machineAdministrationFixture';

/** A page presentation whose page owns its Machine picker, as the page screens do. */
function ColdPagePresentation(props: Omit<React.ComponentProps<typeof PluginPagePresentation>, 'picker' | 'actions'>) {
    const picker = usePluginMachineExecutionOriginPagePickerState(props.pluginId, `${props.pluginId}/${props.localId}`);
    return <PluginPagePresentation {...props} picker={picker} actions={null} />;
}

vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));

const viewport = vi.hoisted(() => ({ showDiscussionRows: false }));

vi.mock(import('react-native'), async original => {
    const native = await original();
    const { createCapturingFlatListMock } = await import('@/dev/testkit/mocks/virtualizedList');
    const { FlatList } = createCapturingFlatListMock({ renderItemLimit: 8 }).module;
    return { ...native, FlatList: (props: React.ComponentProps<typeof native.FlatList>) =>
        viewport.showDiscussionRows ? React.createElement(FlatList, props) : React.createElement(native.FlatList, props) };
});

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');

afterEach(async () => {
    viewport.showDiscussionRows = false;
    vi.useRealTimers();
    clearDaemonMergedProjectionCacheForTests();
    const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
    await serverScopedRpcSocketPool.stopAll();
    installDisconnectedServerSocketBoundary();
});

const storeKindSections = ['familiesById.storeKinds'] as const;

it.each(['page', 'widget', 'store', 'store-directory', 'store-declared-directory', 'store-scoped-directory', 'starter', 'starter-warm', 'collector-preparation', 'skills', 'services', 'services-phone', 'services-project', 'workflow-row-details', 'session-row-mark', 'discussion-home', 'discussion-people'] as const)('shows Machine-installed contributions for a presented %s, with no closed or settled reads', async surface => {
    const accountId = 'presented-demand-account';
    const serverIdentityId = `srv_presented_demand_${surface}`;
    const starterSurface = surface === 'starter' || surface === 'starter-warm';
    const collectorPreparation = surface === 'collector-preparation';
    const registrySurface = starterSurface || collectorPreparation;
    const skillsSurface = surface === 'skills';
    const servicesPhone = surface === 'services-phone';
    const servicesProject = surface === 'services-project';
    const coldServices = servicesPhone || servicesProject;
    const servicesSurface = surface === 'services' || coldServices;
    const serviceItems = [{
        environment: createDeploymentEnvironmentHeaderV1({ id: 'busy', projectSourceId: 'shop' }),
        title: 'Production', currentDeployment: null,
    }];
    const workflowSurface = surface === 'workflow-row-details';
    const sessionsSurface = surface === 'session-row-mark';
    const discussionSurface = surface === 'discussion-home' || surface === 'discussion-people';
    viewport.showDiscussionRows = discussionSurface;
    const sessionId = 'discussion-parent';
    const discussionId = 'cold-discussion';
    const serviceManifest = servicesSurface ? PluginManifestV2Schema.parse(createServiceColumnSource().manifest) : null;
    const machine = createMachineFixture({
        id: 'presented-machine',
        activeAt: registrySurface || skillsSurface || servicesSurface || workflowSurface || sessionsSurface || discussionSurface ? Date.now() : 0,
        storageMode: 'plain',
        ...(collectorPreparation ? { installationId: 'collector-guest-installation' } : {}),
        access: { custodian: { accountId, displayName: 'Test Account' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
    });
    const row = createPlainMachineRowFixture({ id: machine.id, accountId, machine });
    const shippedManifest = PluginManifestV2Schema.parse(PLUGIN_MANIFEST);
    const pluginId = registrySurface ? shippedManifest.id : serviceManifest?.id ?? 'acme.preview';
    const pluginVersion = starterSurface ? shippedManifest.version : '1.0.0';
    const registrySources = registrySurface ? (shippedManifest.contributes.registrySources ?? []).map(definition => ({
        ...projectPluginRegistrySourceDeclarationV1({ pluginId, pluginVersion: shippedManifest.version,
            definition }),
        occurrenceId: `${pluginId}#1`,
    })) : [];
    const registryHost = createRegistryHostV1({ host: 'node',
        http: { getJson: async () => { throw new Error('Packaged catalog must not use HTTP'); },
            getText: async () => { throw new Error('Packaged catalog must not use HTTP'); },
            getBytes: async () => { throw new Error('Packaged catalog must not use HTTP'); } },
        readSources: async () => registrySources.map((entry: ReturnType<typeof projectPluginRegistrySourceDeclarationV1> & { occurrenceId: string }) =>
            createPluginRegistrySourceDescriptorV1({ ...entry, suppliers: [machine.id] })),
        packageContent: { read: async source => ({ text: readFileSync(new URL(
            `../../../../../../packages/plugins/deployment-templates/${source.packageContent.path}`, import.meta.url), 'utf8'), fetchedAt: 1 }) },
    });
    let materialization = PluginMachineMaterializationV1Schema.parse({ serverIdentityId, machineId: machine.id,
        materializationId: 'preview-install', pluginId, version: pluginVersion, sourceClass: 'localPath',
        portableRelease: false, uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: 1 });
    const widget = widgetProjectionEntry({ pluginId, localId: 'conversations', target: 'app' });
    const skillId = `${pluginId}/fixture-skill`;
    // A Machine-local installation reports its runtime occurrence: Administration selects it from these facts.
    const { PluginMachineExecutionOriginV1Schema } = await import('@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1');
    const sourceCustody = { kind: 'development', registeredRootId: 'preview-root' } as const;
    const executionOrigin = PluginMachineExecutionOriginV1Schema.parse({ serverIdentityId,
        sourceRef: { machineId: machine.id, pluginId, sourceCustody } });
    const serviceEntries = serviceManifest ? Object.fromEntries(Object.entries(projectPluginPortableUiDeclarationsV1(serviceManifest))
        .map(([id, entry]) => [id, { ...entry, executionOrigin, occurrenceId: widget.occurrenceId }])) : null;
    const rowDetailsManifest = workflowSurface ? PluginManifestV2Schema.parse({
        schemaVersion: 2, id: pluginId, version: pluginVersion, displayName: 'Local row details',
        engines: { happier: '^1.0.0' }, contributes: { ui: { listExtensions: [
            { id: 'workflow-fields', entity: 'workflow', filterFields: [{
                id: 'step-count', title: 'Steps', source: { factKey: 'stepCount' }, value: { kind: 'number', unit: '{step}' },
            }], rowMark: { fieldId: 'step-count', slot: 'context' } },
            { id: 'run-fields', entity: 'workflowRun', filterFields: [{
                id: 'run-result', title: 'Result detail', source: { factKey: 'result' }, value: { kind: 'set' },
            }], rowMark: { fieldId: 'run-result', slot: 'context' } },
        ] } },
    }) : sessionsSurface ? PluginManifestV2Schema.parse({
        schemaVersion: 2, id: pluginId, version: pluginVersion, displayName: 'Local row details',
        engines: { happier: '^1.0.0' }, contributes: { ui: { listExtensions: [{
            id: 'session-branch', entity: 'sessionWork', filterFields: [{
                id: 'branch', title: 'Release branch', source: { factKey: 'branch' }, value: { kind: 'set' },
            }], rowMark: { fieldId: 'branch', slot: 'mark' },
        }] } },
    }) : discussionSurface ? PluginManifestV2Schema.parse({
        schemaVersion: 2, id: pluginId, version: pluginVersion, displayName: 'Local row details',
        engines: { happier: '^1.0.0' }, contributes: { ui: { listExtensions: [{
            id: 'discussion-messages', entity: 'discussion', filterFields: [{
                id: 'messages', title: 'Conversation length', source: { factKey: 'messageSeq' }, value: { kind: 'number', unit: 'messages' },
            }], rowMark: { fieldId: 'messages', slot: 'context' },
        }] } },
    }) : null;
    const rowDetailsEntries = rowDetailsManifest ? Object.fromEntries(Object.entries(projectPluginPortableUiDeclarationsV1(rowDetailsManifest))
        .map(([id, entry]) => [id, { ...entry, executionOrigin, occurrenceId: widget.occurrenceId }])) : {};
    const storeKind = projectPluginStoreKindDeclarationV1({ pluginId, pluginVersion: '1.0.0', definition: {
        id: 'theme', title: 'Themes', viewId: 'store', operations: {
            list: 'list', read: 'read', installed: 'installed', prepare: 'prepare', acquire: 'acquire', manage: 'manage',
        },
    } });
    const scopedDirectory = surface === 'store-scoped-directory';
    const declaredDirectory = surface === 'store-declared-directory' || scopedDirectory;
    if (declaredDirectory) materialization = PluginMachineMaterializationV1Schema.parse({ ...materialization,
        // Directory metadata does not depend on acquiring renderer declarations.
        declaredManifest: {
            schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Preview', engines: { happier: '^1.0.0' },
            contributes: { ui: { renderers: [{ id: 'body', kind: 'reactNative', artifact: 'body' }],
                views: [{ id: 'store', container: 'appPage', target: { kind: 'app' }, renderer: 'body', title: 'Store' }] },
            storeKinds: [storeKind.definition], actions: Object.values(storeKind.definition.operations).map(id => ({
                id, title: id, scopes: ['global'], surfaces: ['ui'], placementBindings: [], dangerLevel: 'safe',
                execution: { target: 'daemon' },
            })) },
        },
    });
    // The cold Add census saw four Machines with 76/62/58/33 contributions.
    // Store discovery acquires live occurrences for packaged catalog reads,
    // including installations whose directory declarations are already known.
    const fleet = declaredDirectory ? [machine, ...Array.from({ length: 3 }, (_, index) =>
        createMachineFixture({ id: `directory-machine-${index}`, activeAt: 0, storageMode: 'plain' }))] : [machine];
    const rows = fleet.map(entry => entry.id === machine.id ? row
        : createPlainMachineRowFixture({ id: entry.id, accountId, machine: entry }));
    const counts = [76, 62, 58, 33];
    const fleetMaterializations = fleet.map((entry, machineIndex) => Array.from({ length: declaredDirectory ? counts[machineIndex]! : 1 }, (_, index) => {
        if (machineIndex === 0 && index === 0) return materialization;
        const id = `acme.directory-${machineIndex}-${index}`;
        return PluginMachineMaterializationV1Schema.parse({ ...materialization, machineId: entry.id,
            pluginId: id, materializationId: `install-${machineIndex}-${index}`,
            declaredManifest: { schemaVersion: 2, id, version: '1.0.0', displayName: id,
                engines: { happier: '^1.0.0' }, contributes: {} } });
    }));
    const deferred = buildDeferredDaemonProjectionSections({ protocolVersion: 1, projectionDigest: 'e'.repeat(64),
        projection: PluginProjectionV2Schema.parse({ v: 2, generation: 41,
            installedPackagesById: { [pluginId]: { id: pluginId, displayName: 'Preview', version: pluginVersion,
                enabled: true, source: { kind: 'localPath', locator: 'preview-install' }, occurrenceId: widget.occurrenceId,
                executionOrigin, sourceCustody } },
            familiesById: {
                ...(registrySurface ? { registrySources: { family: 'registrySources', entriesById: Object.fromEntries(registrySources.map((entry: { id: string }) => [entry.id, { ...entry, executionOrigin }])) } } : {}),
                storeKinds: { family: 'storeKinds', entriesById: { [storeKind.id]: storeKind } },
                pluginUi: { family: 'pluginUi', entriesById: serviceEntries ?? { [widget.id]: widget, ...rowDetailsEntries } },
                skills: { family: 'skills', entriesById: skillsSurface ? { [skillId]: {
                    id: skillId, pluginId, pluginVersion,
                    definition: { id: 'fixture-skill', directory: 'skills/fixture-skill' },
                    executionOrigin, occurrenceId: widget.occurrenceId,
                } } : { 'acme.unopened/unopened': {
                    id: 'acme.unopened/unopened', pluginId: 'acme.unopened', pluginVersion: '1.0.0',
                    definition: { id: 'unopened', directory: 'skills/unopened' },
                } } },
            },
        }) });
    const requests: ReturnType<typeof DaemonContributionRegistryProjectionDescribeRequestSchema.parse>[] = [];
    const suppliedSectionDigests: string[] = [];
    // Only the Socket transport is substituted. Admission, cache, section
    // hydration, Account publication, currentness and mounted consumers are real.
    installDisconnectedServerSocketBoundary(socket => {
        configureConnectedServerSocketBoundary(socket);
        vi.spyOn(socket, 'timeout').mockReturnValue(socket);
        vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event, packet) => {
            if (event === SESSION_CONSUMPTION_REPLACE_EVENT) return SessionConsumptionReplaceAckV1Schema.parse({
                ok: true, ...SessionConsumptionReplaceV1Schema.parse(packet),
            });
            if (event !== 'rpc-call') throw new Error(`Unexpected fixture Socket event: ${event}`);
            if (!packet || typeof packet !== 'object' || !('method' in packet)
                || typeof packet.method !== 'string' || !('params' in packet)) throw new Error('Invalid fixture RPC');
            const content = { mode: 'plain' as const };
            const decoded = await socketRpcCodec.decodeRequestParams(content, packet.params, packet.method);
            if (packet.method === `${machine.id}:daemon.registries.fetch`) {
                const result = await registryHost.fetchRequest(RegistryFetchRequestV1Schema.parse(decoded.params));
                return { ok: true, result: await socketRpcCodec.encodeResponse(content, result, decoded.callId) };
            }
            expect(fleet.some(entry => packet.method === `${entry.id}:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`)).toBe(true);
            const request = DaemonContributionRegistryProjectionDescribeRequestSchema.parse(decoded.params);
            requests.push(request);
            const result = request.sectionRead ? deferred.read(request.sectionRead.digest, request.sectionRead.offset,
                request.sectionRead.includeDigests) : deferred.manifest;
            if (scopedDirectory && result && 'sectionBody' in result) {
                suppliedSectionDigests.push(result.digest, ...(result.bodies?.map(body => body.digest) ?? []));
            }
            return { ok: true, result: await socketRpcCodec.encodeResponse(content, result, decoded.callId) };
        });
    });
    const promptCatalog = createPromptLibraryCatalogBoundary();
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } });
    if (discussionSurface) {
        expect(tryWriteServerEnabledBitInPlace(features, 'sharing.session', true)).toBe(true);
        expect(tryWriteServerEnabledBitInPlace(features, 'sessions.conversations', true)).toBe(true);
    }
    let availabilityCursor = 1;
    let serviceInstalled = coldServices;
    let serviceEnabled = coldServices;
    const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: `https://presented-${surface}.test`,
        serverIdentityId, accountId, accountMode: 'plain', currentAccount: registrySurface || skillsSurface || servicesSurface || workflowSurface || sessionsSurface || discussionSurface }], route: async request => {
        if ((workflowSurface || discussionSurface) && (request.path === '/v1/features' || request.path === '/v1/features/authenticated')) {
            return Response.json(features);
        }
        if (discussionSurface && request.path === DISCUSSION_HTTP_PATHS_V1.collection) {
            const archived = request.url.searchParams.get('state') === 'archived';
            return Response.json(DiscussionListResponseV1Schema.parse({ nextCursor: null, discussions: archived ? [] : [{
                id: discussionId, ownerAccountId: accountId, encryptionMode: 'plain', anchor: { kind: 'session', sessionId },
                access: 'owner', keyReadiness: true, dataEncryptionKey: null, creationLocalId: null,
                titleContent: { t: 'plain', v: { v: 1, title: 'Anchored discussion' } }, latestMessage: {
                    id: 'latest-message', localId: null, seq: 17, authorAccountId: accountId,
                    accountActor: { v: 1, accountId, profile: null }, producerV1: null, createdAt: 17,
                },
                messageSeq: 17, lastReadSeq: 17, unreadCount: 0, unreadMentionCount: 0, openCommentCount: null,
                recentAuthorAccountIds: [], archivedAt: null, capabilities: { postMessages: true, rename: true,
                    archive: true, restore: false, askAgent: false, sendToSession: false, manageAccess: false, leave: false },
            }] }));
        }
        if (registrySurface && request.path.startsWith('/v1/actions/')) {
            // The Home HTTP boundary keeps the real Action envelope and registry host.
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(request.body);
            const actionId = request.path.split('/')[3];
            if (actionId !== 'registries.items.list' && actionId !== 'registries.items.read') throw new Error('Unexpected catalog Action');
            return Response.json(ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId, requestId: envelope.requestId,
                execution: { ok: true, result: await registryHost.execute(actionId, envelope.input) } }));
        }
        const promptResponse = await promptCatalog.handle(request.path, { method: request.method });
        if (promptResponse) return promptResponse;
        if (request.path === '/v1/machines') return Response.json(rows);
        if (request.path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(request.body,
            id => rows.find(entry => entry.id === id) ?? null);
        if (request.path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'])
            return Response.json(PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse({ availabilityCursor,
                snapshots: fleet.map((entry, index) => ({ serverIdentityId, machineId: entry.id,
                    materializations: servicesSurface && !serviceInstalled ? []
                        : index === 0 ? [materialization, ...fleetMaterializations[index]!.slice(1)] : fleetMaterializations[index]! })) }));
        if (request.path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) {
            const input = PluginAvailabilityIntentsListActionInputV1Schema.parse(request.body);
            const known = input.knownPluginIds ?? input.pluginIds ?? [];
            const page = known.slice(0, PLUGIN_ACCOUNT_AVAILABILITY_INTENT_PAGE_SIZE);
            return Response.json(PluginAvailabilityIntentsListActionOutputV1Schema.parse({ availabilityCursor, pluginIds: [],
                ...(known.length > page.length ? { nextCursor: page.at(-1) } : {}),
                intentReads: page.map(id => ({ pluginId: id, response: PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ availabilityCursor,
                    hostingCapability: { enabled: false },
                    intent: serviceEnabled && id === pluginId ? { pluginId, enabled: true, desiredVersion: null,
                        offlineUiHosting: 'disabled', writableCollections: [], revision: '1' } : null,
                    release: null, packageAssets: [], uiArtifacts: [] }) })), failedPluginIds: [] }));
        }
        return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method, headers: request.headers }) ?? undefined;
    } });
    const dimensions = servicesPhone
        ? vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 }) : undefined;
    let tree: Awaited<ReturnType<typeof renderWithAppProviders>> | undefined;
    let projectController: ReturnType<typeof createDeploymentReadControllerV1> | undefined;
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        const serverId = home.homes.home!.id;
        if (discussionSurface) primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        storage.getState().applyMachines(fleet, true, { sourceServerId: serverId });
        const { sync } = await import('@/sync/sync');
        await sync.refreshPluginAccountAvailability();
        const sessionListCredentials = sessionsSurface ? await TokenStorage.getCredentialsForServerUrl(home.homes.home!.serverUrl) : null;
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const servicesCredentials = coldServices ? await TokenStorage.getCredentialsForServerUrl(home.homes.home!.serverUrl) : null;
        if (servicesProject) {
            const items = serviceItems.map(item => ({ ...item, environment: { ...item.environment, serverId } }));
            const unavailable = async () => ({ ok: false, failure: { code: 'deployment_unavailable', retryable: false } }) as const;
            projectController = createDeploymentReadControllerV1({
                scope: { ...lifetime.scope, projectSourceId: 'shop' },
                transport: {
                    listEnvironments: async () => ({ ok: true, value: { items, nextCursor: null } }),
                    readEnvironment: unavailable, listHistory: unavailable, readReceipt: unavailable,
                },
            });
        }
        const installedDirectory = readPluginAccountAvailability(lifetime.scope).readInstalledPlugins();
        if (declaredDirectory) {
            expect(installedDirectory.kind).toBe('available');
            if (installedDirectory.kind !== 'available') throw new Error('Expected directory declarations');
            expect(installedDirectory.plugins).toHaveLength(229);
            expect(installedDirectory.plugins.find(entry => entry.pluginId === pluginId)).toMatchObject({
            pluginId, installations: [{ declarationState: 'known',
                contributorDeclaration: { contributes: { storeKinds: [storeKind.definition] } },
                uiModel: { storeKindsById: { [storeKind.id]: { id: storeKind.id } } } }],
            });
        }
        const target = { machineId: machine.id, serverId, accountLifetime: lifetime };
        const partial = declaredDirectory || coldServices ? null : await loadDaemonMergedProjectionCacheEntry({ ...target, sections: [] });
        if (!declaredDirectory && !coldServices) expect(partial).toMatchObject({ kind: 'ready' });
        if (surface === 'starter-warm') {
            // A prior process admitted this Machine's whole UI; only its presentation snapshot (installed packages and
            // plugin UI, never registry sources) survives the reload. Starters must not wait on the rest of the catalogue.
            const { prepareWarmCacheEncryptionKey } = await import('@/sync/domains/state/warmCacheEncryptionKey');
            await prepareWarmCacheEncryptionKey();
            expect(await loadDaemonMergedProjectionCacheEntry({ ...target, sections: PLUGIN_UI_SECTIONS })).toMatchObject({ kind: 'ready' });
            const { readPluginUiProjectionAdmissionSnapshot, pluginUiProjectionAdmissionTargetKey } = await import('@/sync/domains/plugins/ui/projectionWarmCache');
            const restored = readPluginUiProjectionAdmissionSnapshot({ scope: lifetime.scope, machineId: target.machineId,
                targetKey: pluginUiProjectionAdmissionTargetKey(target) });
            expect(Object.keys(restored?.surfacePlacementsById ?? {})).not.toEqual([]);
            expect(restored?.registrySourcesById).toEqual({});
            clearDaemonMergedProjectionCacheForTests();
            expect(await loadDaemonMergedProjectionCacheEntry({ ...target, sections: [] })).toMatchObject({ kind: 'ready' });
        }
        requests.length = 0;
        let current: ReturnType<typeof usePluginUiProjectionCurrentness> | undefined;
        function DeclaredDirectoryKinds() {
            const projection = useAppShellPluginUiProjection(value => value);
            return <>{listStoreKindContributions(projection.pluginUiProjection).filter(kind => kind.key === storeKind.id)
                .map(kind => React.createElement('StoreKind', { key: kind.key, testID: kind.key }))}</>;
        }
        const definition = { kind: 'installed', surface: { pluginId, localId: 'conversations' } } as const;
        const servicesRead: AllDeploymentsRead = {
            snapshot: { status: 'ready', failure: null, value: { items: serviceItems, nextCursor: null } },
            refresh: async () => {}, hasNextPage: false, hasPreviousPage: false, nextPage: () => {}, previousPage: () => {},
        };
        function Presented({ visible }: Readonly<{ visible: boolean }>) {
            current = usePluginUiProjectionCurrentness({ ...target, load: false });
            if (collectorPreparation) return <AppShellPluginUiProjectionProvider><ModalProvider>{null}</ModalProvider></AppShellPluginUiProjectionProvider>;
            if (starterSurface) return <AppShellPluginUiProjectionProvider>{visible ? <NewAppScreen onClose={() => {}} /> : null}</AppShellPluginUiProjectionProvider>;
            if (skillsSurface) return <AppShellPluginUiProjectionProvider>{visible ? <SkillsSettingsLayout /> : null}</AppShellPluginUiProjectionProvider>;
            if (coldServices) return <InjectedAuthProvider credentials={servicesCredentials}><AppShellPluginUiProjectionProvider>
                {visible && (projectController
                    ? <ProjectDeploymentsView controller={projectController} accountId={accountId} serverId={serverId}
                        sourceId="shop" lifetime={lifetime} demand={{ mounted: true, visible: true, focused: true }} />
                    : <AllDeploymentsView read={servicesRead} serverId={serverId} lifetime={lifetime} presented />)}
            </AppShellPluginUiProjectionProvider></InjectedAuthProvider>;
            if (servicesSurface) return <AppShellPluginUiProjectionProvider>{visible ? <AllDeploymentsView read={servicesRead}
                serverId={serverId} lifetime={lifetime} presented /> : null}</AppShellPluginUiProjectionProvider>;
            if (workflowSurface) return <AppShellPluginUiProjectionProvider>
                {visible ? <WorkflowsColumn /> : null}
            </AppShellPluginUiProjectionProvider>;
            if (sessionsSurface) return <AppShellPluginUiProjectionProvider>
                {visible ? <InjectedAuthProvider credentials={sessionListCredentials}>
                    <AppPaneProvider><CommandPaletteProvider><SessionsList /></CommandPaletteProvider></AppPaneProvider>
                </InjectedAuthProvider> : null}
            </AppShellPluginUiProjectionProvider>;
            if (discussionSurface) return <AppShellPluginUiProjectionProvider>
                {visible && (surface === 'discussion-home'
                    ? <DiscussionsList address={{ serverId }} scope={lifetime.scope} presentation="column" />
                    : <SessionConversationsBody address={{ serverId, sessionId }} scope={lifetime.scope} />)}
            </AppShellPluginUiProjectionProvider>;
            if (declaredDirectory) return <AppShellPluginUiProjectionProvider>
                <StoreDiscover demand={{ presented: visible }} project={null} sections={scopedDirectory ? storeKindSections : undefined}>
                    {() => <DeclaredDirectoryKinds />}
                </StoreDiscover>
            </AppShellPluginUiProjectionProvider>;
            if (surface === 'store') return <AppShellPluginUiProjectionProvider>
                <PluginStoreKindSurface kind={storeKind.id} input={{ mode: 'browse', presented: visible }} />
                <DeclaredDirectoryKinds />
            </AppShellPluginUiProjectionProvider>;
            if (surface === 'store-directory') return <AppShellPluginUiProjectionValueProvider
                value={{ ...current, reloadConnectedAccountProjection: () => {}, clientExecutableActivation: { status: 'ready' },
                    reloadClientExecutables: () => {} }}>
                <PluginSurfaceProjectionDemand accountScope={lifetime.scope} enabled={visible} />
                {listStoreKindContributions(current.pluginUiProjection).filter(kind => kind.key === storeKind.id)
                    .map(kind => React.createElement('StoreKind', { key: kind.key, testID: kind.key }))}
            </AppShellPluginUiProjectionValueProvider>;
            // A presented page or widget shows one Administration-selected origin; the app shell owns that selection.
            return <AppShellPluginUiProjectionProvider>{surface === 'page' ? <ColdPagePresentation pluginId={pluginId} localId="channels"
                accountScope={lifetime.scope} visible={visible} demandProjection /> : <ColdWidget visible={visible} />}</AppShellPluginUiProjectionProvider>;
        }
        // A widget reads the App's own value, which presents its plugin's slices before the whole catalogue is read.
        function ColdWidget({ visible }: Readonly<{ visible: boolean }>) {
            const runtime = useAppShellPluginUiProjection(value => value);
            return <WidgetSurface scope={{ ...lifetime.scope, owner: { kind: 'home' } }}
                instance={{ v: 1, id: 'cold-widget', definition, bindings: {} }}
                descriptor={readWidgetDescriptor(runtime.pluginUiProjection, definition)} appRuntime={runtime}
                providedContext={{}} enabled={visible} recordRevision="cold:1" presentation="content" testID="cold-widget"
                reference={React.createElement('ReadyWidgetReference', { testID: 'cold-widget-ready' })} />;
        }
        tree = await renderWithAppProviders(<Presented visible={false} />);
        expect(current?.phase).toBe('establishing');
        expect(requests).toEqual([]);
        if (surface === 'store' || surface === 'store-directory') expect(tree.tree.root.findAllByProps({ testID: storeKind.id })).toHaveLength(0);
        await tree.update(<Presented visible />);
        if (sessionsSurface) {
            await waitForHomeGovernance(() => {
                const extension = readCurrentAppShellPluginUiProjection({ scope: lifetime.scope, declarationsOnly: true })
                    ?.listExtensionsById[`listExtension:${pluginId}:session-branch`];
                expect(readPluginUiContributionSupplies(extension)).toMatchObject([{ machineId: machine.id, occurrenceId: widget.occurrenceId }]);
            });
            // The Session list reads only the list extensions, never the whole plugin UI family.
            const listExtensionsDigest = deferred.manifest.listExtensions;
            expect(listExtensionsDigest).toBeDefined();
            expect(requests.filter(request => request.sectionRead?.digest === listExtensionsDigest)).toHaveLength(1);
            const unrelated = new Set(Object.entries(deferred.manifest.sections)
                .filter(([section]) => !['base', 'installedPackagesById'].includes(section)).map(([, digest]) => digest));
            expect(requests.filter(request => unrelated.has(request.sectionRead?.digest ?? ''))).toEqual([]);
            const settledReads = requests.length;
            await tree.update(<Presented visible={false} />);
            await flushHookEffects();
            expect(requests).toHaveLength(settledReads);
            return;
        }
        if (discussionSurface) {
            const row = () => tree!.tree.root.findAllByProps({ testID: `session-discussion-row-${discussionId}` })
                .find(node => typeof node.props.accessibilityLabel === 'string');
            await waitForHomeGovernance(() => expect(row()?.props.accessibilityLabel).toEqual(expect.stringContaining('Anchored discussion')));
            await waitForHomeGovernance(() => expect(row()?.props.accessibilityLabel).toContain('Conversation length: 17 messages'));
            expect(tree.tree.root.findAll(node => node.children.includes('Conversation length: 17 messages')).length).toBeGreaterThan(0);
            const listExtensionsDigest = deferred.manifest.listExtensions;
            expect(listExtensionsDigest).toBeDefined();
            expect(requests.some(({ sectionRead }) => sectionRead?.digest === listExtensionsDigest
                || sectionRead?.includeDigests?.includes(listExtensionsDigest!))).toBe(true);
            const settledReads = requests.length;
            await tree.update(<Presented visible={false} />);
            await flushHookEffects();
            expect(requests).toHaveLength(settledReads);
            return;
        }
        if (servicesSurface) {
            const column = `all-deployments.columns.column:${pluginId}/requests`;
            const find = (testID: string) => tree!.tree.root.findAllByProps({ testID });
            const rowId = servicesProject ? 'project-deployments.project.environments.row.busy' : 'all-deployments.row.busy';
            await waitForHomeGovernance(() => expect(find(rowId).length).toBeGreaterThan(0));
            if (coldServices) {
                expect(installedDirectory.kind === 'available' && installedDirectory.plugins.find(entry => entry.pluginId === pluginId))
                    .toMatchObject({ installations: [{ contributorDeclaration: null }] });
                expect(find('all-deployments.columns')).toHaveLength(0);
                await waitForHomeGovernance(() => {
                    const extensions = readCurrentAppShellPluginUiProjection({ scope: lifetime.scope, declarationsOnly: true })?.listExtensionsById;
                    expect(Object.values(extensions ?? {})).toContainEqual(expect.objectContaining({ pluginId }));
                });
                return;
            }
            await act(async () => { find('all-deployments.columns').find(node => typeof node.props.onPress === 'function')!.props.onPress(); });
            await waitForHomeGovernance(() => expect(find('all-deployments.columns.menu').length).toBeGreaterThan(0));
            expect(find(column)).toHaveLength(0);
            expect(requests).toEqual([]);
            serviceInstalled = true;
            serviceEnabled = true;
            availabilityCursor += 1;
            await act(async () => { await sync.refreshPluginAccountAvailability(); });
            await waitForHomeGovernance(() => expect(find(column).length).toBeGreaterThan(0));
            const settledReads = requests.length;
            await tree.update(<Presented visible={false} />);
            await flushHookEffects();
            expect(requests).toHaveLength(settledReads);
            return;
        }
        if (workflowSurface) {
            const viewMenu = 'workflows-column:view-menu';
            const find = (testID: string) => tree!.tree.root.findAllByProps({ testID });
            const trigger = await waitForHomeGovernance(() => {
                const button = find(viewMenu).find(node => typeof node.props.onPress === 'function');
                expect(button).toBeDefined();
                return button!;
            });
            await act(async () => { trigger.props.onPress(); });
            await waitForHomeGovernance(() => {
                expect(find(`${viewMenu}:detail:steps`).length).toBeGreaterThan(0);
                expect(find(`${viewMenu}:detail:${pluginId}/step-count`).length).toBeGreaterThan(0);
            });
            await act(async () => {
                const runs = tree!.tree.root.findAllByProps({ testID: 'workflows-column:view:runs' })
                    .find(node => typeof node.props.onPress === 'function');
                expect(runs).toBeDefined();
                runs!.props.onPress();
            });
            await waitForHomeGovernance(() => {
                expect(tree!.tree.root.findByType(WorkflowRunsViewMenu).props.rows.details)
                    .toEqual(expect.arrayContaining([expect.objectContaining({ id: `${pluginId}/run-result` })]));
            });
            const extension = readCurrentAppShellPluginUiProjection({ scope: lifetime.scope, declarationsOnly: true })
                ?.listExtensionsById[`listExtension:${pluginId}:workflow-fields`];
            expect(readPluginUiContributionSupplies(extension)).toMatchObject([{ machineId: machine.id, occurrenceId: widget.occurrenceId }]);
            const unrelated = new Set(Object.entries(deferred.manifest.sections)
                .filter(([section]) => !['base', 'installedPackagesById', 'familiesById.pluginUi'].includes(section)).map(([, digest]) => digest));
            expect(requests.length).toBeGreaterThan(0);
            expect(requests.filter(request => unrelated.has(request.sectionRead?.digest ?? ''))).toEqual([]);
            const settledReads = requests.length;
            await tree.update(<Presented visible={false} />);
            await flushHookEffects();
            expect(requests).toHaveLength(settledReads);
            return;
        }
        if (skillsSurface) {
            await waitForHomeGovernance(() => {
                const skill = readCurrentAppShellPluginUiProjection({ scope: lifetime.scope, declarationsOnly: true })?.skillsById[skillId];
                expect(readPluginUiContributionSupplies(skill)).toMatchObject([{ machineId: machine.id, occurrenceId: widget.occurrenceId }]);
            });
            const unrelated = new Set(Object.entries(deferred.manifest.sections)
                .filter(([section]) => !['base', 'installedPackagesById', 'familiesById.skills'].includes(section))
                .map(([, digest]) => digest));
            expect(requests.filter(request => unrelated.has(request.sectionRead?.digest ?? ''))).toEqual([]);
            const settledReads = requests.length;
            await tree.update(<Presented visible={false} />);
            await flushHookEffects();
            expect(requests).toHaveLength(settledReads);
            return;
        }
        if (declaredDirectory) {
            await waitForHomeGovernance(() => expect(tree!.tree.root.findAllByProps({ testID: storeKind.id })).toHaveLength(1));
            if (scopedDirectory) {
                await waitForHomeGovernance(() => expect(current?.currentPresentationSections).toContain(storeKindSections[0]));
                await flushHookEffects();
                expect(current?.phase).toBe('establishing');
                const families = Object.entries(deferred.manifest.sections)
                    .filter(([section, digest]) => section.startsWith('familiesById.')
                        && suppliedSectionDigests.includes(digest))
                    .map(([section]) => section);
                expect(families).toEqual(storeKindSections);
                const settledFrames = suppliedSectionDigests.length;
                await tree.update(<Presented visible={false} />);
                await tree.update(<Presented visible />);
                await flushHookEffects();
                expect(suppliedSectionDigests).toHaveLength(settledFrames);
                return;
            }
            await waitForHomeGovernance(() => {
                // Store reads its own sections (b3e103adc8f), so the App's whole plugin UI stays establishing.
                expect(current?.currentPresentationSections).toEqual(expect.arrayContaining(['familiesById.storeKinds', 'familiesById.pluginUi', 'resourcesById']));
                // This Store demand presents every Machine. The selected Machine can settle first.
                for (const entry of fleet) {
                    expect(readCachedDaemonMergedProjectionCacheEntry({
                        ...target, machineId: entry.id, sections: STORE_DISCOVER_SECTIONS,
                    })?.kind).toBe('ready');
                }
            });
            await flushHookEffects();
            // StoreDiscover intentionally requests allInstallations (35e95d33bdc).
            expect(requests.length).toBeGreaterThan(0);
            const settledReads = requests.length;
            await tree.update(<Presented visible={false} />);
            await tree.update(<Presented visible />);
            await flushHookEffects();
            expect(requests).toHaveLength(settledReads);
            // Losing directory declarations must retain the acquired live kind.
            materialization = PluginMachineMaterializationV1Schema.parse({ ...materialization,
                declaredManifest: undefined, declaredUiEntries: undefined, observedAt: 2 });
            availabilityCursor += 1;
            await act(async () => { await sync.refreshPluginAccountAvailability(); });
            await flushHookEffects();
            expect(requests.length).toBeGreaterThan(0);
            await waitForHomeGovernance(() => expect(tree!.tree.root.findAllByProps({ testID: storeKind.id })).toHaveLength(1));
            return;
        }
        if (collectorPreparation) {
            const source = registrySources.find(entry => entry.definition.kinds.includes('app'))!;
            const selection = { sourceId: source.id, itemId: 'telemetry-collector' };
            expect(await registryHost.execute('registries.items.read', { kind: 'app', ...selection })).toMatchObject({
                item: { payload: { kind: 'app', state: 'ready' } },
            });
            expect(requests).toEqual([]);
            let modalId: string | undefined;
            try {
                await act(async () => {
                    modalId = showStoreAppPreparation({ selection, lifetime, projectSourceId: 'shop', name: 'Collector' });
                });
                const find = (testID: string) => tree!.tree.root.findAllByProps({ testID });
                await waitForHomeGovernance(() => {
                    const unavailable = find('store.app.prepare.listing-state').some(node => node.props.kind === 'unavailable');
                    expect(unavailable, 'The daemon returned ready for this exact App, but Store preparation rendered Unavailable').toBe(false);
                    expect(find('store.app.prepare.machine').length).toBeGreaterThan(0);
                });
                const loaded = readCachedDaemonMergedProjectionCacheEntry({ ...target, sections: REGISTRY_SOURCE_PROJECTION_SECTIONS })
                    ?.deferredProjection?.loadedSections ?? [];
                expect(loaded.filter(section => section.startsWith('familiesById.'))).toEqual([...REGISTRY_SOURCE_PROJECTION_SECTIONS]);
                await act(async () => {
                    Modal.hide(modalId!);
                    modalId = showStoreAppPreparation({
                        selection: { ...selection, sourceId: 'absent-source' }, lifetime, projectSourceId: 'shop', name: 'Collector',
                    });
                });
                await waitForHomeGovernance(() => {
                    expect(find('store.app.prepare.listing-state').some(node => node.props.diagnosticCode === 'invalid_source')).toBe(true);
                    expect(JSON.stringify(tree!.tree.toJSON())).toContain(describeRegistrySourceFailure({ state: 'invalid_source' }));
                    expect(find('store.app.prepare.machine')).toHaveLength(0);
                });
            } finally {
                if (modalId) await act(async () => Modal.hide(modalId!));
            }
            return;
        }
        if (starterSurface) {
            // Starters join the first step once its search names them (lab dt10-what-repo).
            const search = () => tree!.tree.root.findAllByProps({ testID: 'newApp.code.address' })
                .find(node => typeof node.props.onChangeText === 'function');
            await waitForHomeGovernance(() => expect(search()).toBeDefined());
            await act(async () => { search()!.props.onChangeText('e'); });
            await waitForHomeGovernance(() => expect(tree!.tree.root.findAllByProps({ testID: 'newApp.starter:static-website' }).length).toBeGreaterThan(0));
            const starterIds = new Set(tree.tree.root.findAll(node => typeof node.props.testID === 'string' && /^newApp\.starter:[^:]+$/.test(node.props.testID)).map(node => node.props.testID));
            // Whole-repository starters replaced subdirectory examples (3dbb310bf51); a workspace template is not an app starter.
            expect(starterIds).toEqual(new Set(['newApp.starter:static-website', 'newApp.starter:expo-blank']));
            await act(async () => { tree!.tree.root.findAllByProps({ testID: 'newApp.starter:static-website' })[0]!.props.onPress(); });
            const continueButton = tree.tree.root.findAllByProps({ testID: 'newApp.continue' })[0]!;
            expect(continueButton.props.disabled).toBeFalsy();
            await act(async () => { continueButton.props.onPress(); });
            expect(tree.tree.root.findAllByProps({ testID: 'newApp.description' }).length).toBeGreaterThan(0);
            // Deploy an app presents starter sources, not every plugin's UI: a cold open read the whole
            // catalogue in ~75 serial describe frames before its first starter (PFC-BUILD-1113, 2026-11-15).
            // The starters path issues zero describe frames for any other section.
            const unrelated = new Set(Object.entries(deferred.manifest.sections)
                .filter(([section]) => !['base', 'installedPackagesById', ...REGISTRY_SOURCE_PROJECTION_SECTIONS].includes(section))
                .map(([, digest]) => digest));
            // Warm, the starters' own section was read before the reload and is kept by its digest: nothing is asked again.
            if (surface === 'starter-warm') expect(requests).toEqual([]);
            else expect(requests.length).toBeGreaterThan(0);
            expect(requests.filter(request => unrelated.has(request.sectionRead?.digest ?? ''))).toEqual([]);
            const loaded = readCachedDaemonMergedProjectionCacheEntry({ ...target, sections: REGISTRY_SOURCE_PROJECTION_SECTIONS })
                ?.deferredProjection?.loadedSections ?? [];
            expect(loaded).toContain('familiesById.registrySources');
            for (const unpresented of PLUGIN_UI_SECTIONS.filter(section => section !== 'familiesById.registrySources'))
                expect(loaded.filter(section => section.split('#')[0] === unpresented)).toEqual([]);
            const settledReads = requests.length;
            if (surface === 'starter-warm') {
                // The restored presentation stays published beside the starters (its plugin UI placements).
                expect(Object.keys(readCurrentAppShellPluginUiProjection({ scope: lifetime.scope, declarationsOnly: true })
                    ?.surfacePlacementsById ?? {})).not.toEqual([]);
            }
            await tree.update(<Presented visible={false} />);
            await flushHookEffects();
            expect(requests).toHaveLength(settledReads);
            return;
        }
        // A page and a widget read their plugin's mounted slices; a Store kind reads its plugin's whole presentation;
        // a demand that names no plugin reads the whole catalogue.
        const demand = surface === 'store-directory' ? PLUGIN_UI_SECTIONS
            : surface === 'store' ? pluginUiSections(pluginId) : mountedPluginUiSections(pluginId);
        await waitForHomeGovernance(() => surface === 'store-directory' ? expect(current?.phase).toBe('current')
            : expect(current?.mountedPresentationPluginIds?.has(pluginId) || current?.presentedPluginIds?.has(pluginId)).toBe(true));
        expect(requests.length).toBeGreaterThan(0);
        // The ready target manifest is reused. Framing remains the section
        // owner's concern; every needed digest/page is acquired at most once.
        expect(requests.every(request => request.sectionRead !== undefined)).toBe(true);
        expect(new Set(requests.map(request => JSON.stringify([request.sectionRead?.digest, request.sectionRead?.offset]))).size)
            .toBe(requests.length);
        const complete = readCachedDaemonMergedProjectionCacheEntry({ ...target, sections: demand });
        expect(complete).toMatchObject({ kind: 'ready' });
        expect(complete?.deferredProjection?.loadedSections).toEqual(expect.arrayContaining([
            ...(partial?.deferredProjection?.loadedSections ?? []), ...demandedDaemonProjectionSections(deferred.manifest, demand),
        ]));
        expect(complete?.deferredProjection?.loadedSections).not.toContain('familiesById.skills');
        const drawn = surface === 'widget' ? 'cold-widget-ready' : surface === 'page' ? null : storeKind.id;
        if (drawn) await waitForHomeGovernance(() => expect(tree!.tree.root.findAllByProps({ testID: drawn })).toHaveLength(1));
        const settledReads = requests.length;
        await tree.update(<Presented visible />);
        await tree.update(<Presented visible={false} />);
        vi.useFakeTimers();
        await flushHookEffects({ cycles: 1, advanceTimersMs: 180_000 });
        expect(requests).toHaveLength(settledReads);
    } finally {
        vi.useRealTimers();
        if (tree) await act(async () => tree.unmount());
        dimensions?.mockRestore();
        projectController?.retire();
        await home.dispose();
    }
});

/** The measured 20-Machine cold fleet; only the Socket and HTTP transports are substituted. */
async function serveSourceFleet(options: Readonly<{ refuseProjection?: boolean; machineOnly?: boolean;
    channels?: boolean; writeAction?: boolean; reviewTask?: boolean; inventoryGate?: Promise<void>; projectionGate?: Promise<void>;
    unrelatedStoreCatalog?: boolean; widgetPlacement?: boolean; firstMachineOffline?: boolean; browseMachines?: 1 | 2 }> = {}) {
    const { PluginMachineExecutionOriginV1Schema } = await import('@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1');
    const accountId = 'source-fleet-account';
    const reviewRoot = buildReviewCommentFixture({ id: 'cold-task-root', threadId: 'cold-task-root',
        reviewId: 'cold-task-review', accountId, roundOrdinal: 1, findingIdentity: 'a'.repeat(64),
        finding: { id: 'engine-local', title: 'A saved finding', summary: 'A defect', severity: 'medium', category: 'correctness' } });
    const serverIdentityId = 'srv_source_fleet';
    const pluginId = options.channels ? CHANNELS_MANIFEST.id : options.reviewTask ? TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 : 'acme.triage';
    const pluginVersion = options.channels ? CHANNELS_MANIFEST.version : '1.0.0';
    const channelUiEntries = options.channels
        ? projectPluginPortableUiDeclarationsV1(PluginManifestV2Schema.parse(CHANNELS_MANIFEST)) : {};
    const serverUrl = 'https://source-fleet.test';
    const optionsReads: string[] = [];
    const machines = Array.from({ length: options.browseMachines ?? (options.widgetPlacement ? 1 : 20) }, (_, index) => createMachineFixture({ id: `fleet-${String(index).padStart(2, '0')}`,
        activeAt: options.browseMachines ? Date.now() - index * 1000 : options.channels ? Date.now() : 0, storageMode: 'plain',
        ...(options.browseMachines ? { presenceProtocolVersion: 1 } : {}),
        ...(options.firstMachineOffline && index === 0 ? { active: false } : {}) }));
    const optionsBoundary = options.browseMachines ? await createExternalActionAccountHttpBoundary({
        serverUrl, serverIdentityId, accountId, machineId: machines[0]!.id,
        machine: machines[0], actionId: 'action.options.resolve', tokenEpoch: 0,
        execute: (_input, context) => {
            optionsReads.push(context.target.machineId);
            return { actionId: null, optionsSourceId: null, fieldPath: 'comparison',
                options: [{ value: { pullRequest: 17 }, label: 'Pull request 17' }] };
        },
    }) : undefined;
    const rows = machines.map(machine => machine.id === optionsBoundary?.machine.id
        ? optionsBoundary.machine : createPlainMachineRowFixture({ id: machine.id, accountId, machine }));
    // The Channels keeper consumes the shipped declaration, through the same
    // canonical fixture projector as every installed widget host test.
    const channelWidget = CHANNELS_UI.views.find(view => view.container === 'widget' && view.target.kind === 'app')!;
    const widget = widgetProjectionEntry(options.channels ? { pluginId, localId: channelWidget.id, target: 'app',
        title: channelWidget.title.fallback, resources: channelWidget.resources, sizeDeclaration: channelWidget.sizeDeclaration,
        homeDefault: 'available' } : { pluginId, localId: 'inbox', target: 'app', ...(options.browseMachines ? {
            title: 'Review status', inputs: { fields: [reviewStatusComparisonField(pluginId)] },
            inputSchema: { type: 'object', properties: { comparison: { type: 'object' } }, required: ['comparison'] },
        } : {}) });
    const projectionsByMachineId = new Map<string, ReturnType<typeof PluginProjectionV2Schema.parse>>();
    const rememberProjection = (id: string, projection: ReturnType<typeof PluginProjectionV2Schema.parse>) => {
        projectionsByMachineId.set(id, projection);
        return projection;
    };
    // Each Machine runs its own source checkout, so its section bodies are its own (no shared digests).
    const deferredByMachineId = new Map(machines.map(machine => {
        const sourceCustody = { kind: 'development', registeredRootId: `root-${machine.id}` } as const;
        const executionOrigin = PluginMachineExecutionOriginV1Schema.parse({ serverIdentityId,
            sourceRef: { machineId: machine.id, pluginId, sourceCustody } });
        return [machine.id, buildDeferredDaemonProjectionSections({ protocolVersion: 1,
            projectionDigest: machine.id.padEnd(64, '0').slice(0, 64).replace(/[^0-9a-f]/g, 'a'),
            projection: rememberProjection(machine.id, PluginProjectionV2Schema.parse({ v: 2, generation: 7,
                installedPackagesById: { [pluginId]: { id: pluginId, displayName: options.channels ? resolvePluginLocalizedStringV2Text(CHANNELS_MANIFEST.displayName) : `Triage on ${machine.id}`, version: pluginVersion,
                    enabled: true, source: { kind: 'localPath', locator: `/src/${machine.id}/triage` }, occurrenceId: widget.occurrenceId, executionOrigin, sourceCustody } },
                ...(options.reviewTask ? { actionsById: { [`${pluginId}/tasks/open-create-v1`]: {
                    id: 'tasks/open-create-v1', pluginId, title: 'Create task', executionOrigin, occurrenceId: widget.occurrenceId,
                    execution: { target: 'client', client: { artifactId: 'triage-mounted-ui-action-native', exportName: 'activate' },
                        platforms: ['web', 'ios', 'android'] },
                    scopes: ['global', 'session', 'message'], surfaces: ['ui'], dangerLevel: 'safe', available: true,
                } } } : options.writeAction ? { actionsById: { [`${pluginId}/write`]: { id: 'write', pluginId, title: 'Write',
                    executionOrigin, occurrenceId: widget.occurrenceId, execution: { target: 'daemon' },
                    scopes: ['global'], surfaces: ['ui'], dangerLevel: 'writesRemote', confirmation: { title: 'Review write' }, available: true } } } : {}),
                familiesById: options.channels ? { pluginUi: { family: 'pluginUi', entriesById: Object.fromEntries(
                    Object.entries(channelUiEntries).map(([id, entry]) => [id, { ...entry, occurrenceId: widget.occurrenceId, executionOrigin,
                        ...(entry.contributionKind === 'settingsPage' ? {
                            runtime: { resourceCapability: { readable: true, dynamic: true } },
                        } : {}),
                    }]),
                ) } } : { ...(options.unrelatedStoreCatalog ? { storeKinds: { family: 'storeKinds', entriesById: {
                    'acme.unopened/catalog': projectPluginStoreKindDeclarationV1({
                        pluginId: 'acme.unopened', pluginVersion: '1.0.0', definition: {
                            id: 'catalog', title: 'Unopened catalog', viewId: 'catalog',
                            operations: { list: 'list', read: 'read', installed: 'installed', prepare: 'prepare', acquire: 'acquire', manage: 'manage' },
                        },
                    }),
                } } } : {}), ...(options.machineOnly ? { connectedAccounts: { family: 'connectedAccounts', entriesById: {
                    [`${pluginId}/source`]: { id: 'source', serviceId: 'source', pluginId,
                        title: 'Machine-only source', provenance: 'external', sourceKind: 'installed',
                        authentication: { defaultModeId: 'manual', modes: [{ id: 'manual', kind: 'manual', title: 'Source credentials',
                            outcomeReconciliation: 'none', fields: [] }] }, capabilities: [],
                        availability: { state: 'available', reason: 'resolved' }, diagnostics: [] },
                } } } : {}), pluginUi: { family: 'pluginUi', entriesById: { [widget.id]: { ...widget, executionOrigin,
                    title: options.channels ? channelWidget.title.fallback : `Inbox on ${machine.id}` } } }, inputTypes: { family: 'inputTypes', entriesById: {
                    [`${pluginId}/comparison`]: { id: `${pluginId}/comparison`, pluginId, pluginVersion: '1.0.0',
                        occurrenceId: widget.occurrenceId, executionOrigin,
                        definition: { id: 'comparison', title: 'Pull request', semantic: 'scmPullRequestComparison',
                            valueSchema: { type: 'object' }, picker: 'browse' },
                        pickerSurface: { contribution: { pluginId, localId: 'comparison' }, occurrenceId: widget.occurrenceId,
                            projectionGeneration: 7, rendererChain: [{ pluginId, localId: 'browse' }],
                            selectedRenderer: { identity: { pluginId, localId: 'browse' },
                                renderer: { kind: 'declarative', contributionId: 'browse' },
                                availability: { state: 'available', reason: 'available', diagnostics: [] } },
                            executionOrigin, resourceCapability: { readable: false, dynamic: false },
                            contributorTargetedContributions: { target: { pluginId, occurrenceId: widget.occurrenceId, sourceCustody }, points: [] } },
                    },
                } } },
            })) })] as const;
    }));
    const sectionReadsByMachineId = new Map<string, string[]>();
    let unrelatedStoreReadCount = 0;
    const requestsByMachineId = new Map<string, number>();
    const manifestReadsByMachineId = new Map<string, number>();
    installDisconnectedServerSocketBoundary(socket => {
        configureConnectedServerSocketBoundary(socket);
        vi.spyOn(socket, 'timeout').mockReturnValue(socket);
        vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event, packet) => {
            if (event !== 'rpc-call') return { v: 1, ok: true, admittedSessionIds: [] };
            if (!packet || typeof packet !== 'object' || !('method' in packet)
                || typeof packet.method !== 'string' || !('params' in packet)) throw new Error('Invalid fixture RPC');
            const [machineId, method] = packet.method.split(/:(.*)/s);
            const deferred = deferredByMachineId.get(machineId!);
            if (!deferred || method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                return { ok: false, error: 'Daemon method unavailable', errorCode: 'RPC_METHOD_NOT_FOUND' };
            }
            requestsByMachineId.set(machineId!, (requestsByMachineId.get(machineId!) ?? 0) + 1);
            if (options.refuseProjection) return { ok: false, error: 'Daemon method unavailable', errorCode: 'RPC_METHOD_NOT_FOUND' };
            await options.projectionGate;
            const content = { mode: 'plain' as const };
            const decoded = await socketRpcCodec.decodeRequestParams(content, packet.params, packet.method);
            const request = DaemonContributionRegistryProjectionDescribeRequestSchema.parse(decoded.params);
            const sectionRead = 'sectionRead' in request ? request.sectionRead : undefined;
            const sectionDemand = 'sectionDemand' in request ? request.sectionDemand : undefined;
            if (!sectionRead) manifestReadsByMachineId.set(machineId!, (manifestReadsByMachineId.get(machineId!) ?? 0) + 1);
            if (sectionDemand?.includes('familiesById.storeKinds')) unrelatedStoreReadCount++;
            if (sectionRead) {
                const storeDigests = [deferred.manifest.sections['familiesById.storeKinds'],
                    deferred.manifest.bindingSections?.['familiesById.storeKinds']].filter(Boolean);
                if ([sectionRead.digest, ...(sectionRead.includeDigests ?? [])]
                    .some(digest => storeDigests.includes(digest))) unrelatedStoreReadCount++;
                const reads = sectionReadsByMachineId.get(machineId!) ?? [];
                reads.push(sectionRead.digest);
                sectionReadsByMachineId.set(machineId!, reads);
            }
            const result = sectionRead ? deferred.read(sectionRead.digest, sectionRead.offset, sectionRead.includeDigests) : deferred.manifest;
            return { ok: true, result: await socketRpcCodec.encodeResponse(content, result, decoded.callId) };
        });
    });
    const materializations = machines.map(machine => PluginMachineMaterializationV1Schema.parse({ serverIdentityId, machineId: machine.id,
        materializationId: `triage-${machine.id}`, pluginId, version: pluginVersion, sourceClass: 'localPath',
        portableRelease: false, uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: 1,
        ...(options.channels ? { declaredUiEntries: channelUiEntries } : {}),
    }));
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
    const reviewArtifact: DecryptedArtifact = { id: reviewRoot.reviewId!, title: 'Cold finding task', isDecrypted: true,
        header: { kind: 'review.v1', v: 1, reviewId: reviewRoot.reviewId!, title: 'Cold finding task' },
        body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] }] }),
        ownerAccountId: accountId, access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    artifacts.replaceStoredRow(createPlainArtifactHttpFixture(reviewArtifact, accountId));
    const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl,
        serverIdentityId, accountId, accountMode: 'plain', currentAccount: !!optionsBoundary }], route: async request => {
        if (optionsBoundary && request.path !== '/v1/machines' && request.path !== '/v1/machines/read-batch') {
            const response = await optionsBoundary.handle(request.url, { method: request.method, headers: request.headers,
                ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) });
            if (response) return response;
        }
        const artifactResponse = options.browseMachines || options.reviewTask || options.widgetPlacement ? artifacts.handle(request.url.pathname + request.url.search, {
            method: request.method, ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
        }) : null;
        if (artifactResponse) return artifactResponse;
        if (options.reviewTask && request.path === '/v1/reviews/comments')
            return Response.json({ items: [storePlainReviewCommentFixture(reviewRoot)], cursor: null });
        if (request.path === '/v1/machines' || request.path === '/v1/machines/read-batch') {
            await options.inventoryGate;
            return request.path === '/v1/machines' ? Response.json(rows)
                : createMachineReadBatchResponseFixture(request.body, id => rows.find(row => row.id === id) ?? null);
        }
        if (request.path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'])
            return Response.json(PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse({ availabilityCursor: 1,
                snapshots: (options.machineOnly ? [] : materializations).map(materialization => ({ serverIdentityId, machineId: materialization.machineId,
                    materializations: [materialization] })) }));
        if (request.path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'])
            return Response.json(PluginAvailabilityIntentsListActionOutputV1Schema.parse({ availabilityCursor: 1, pluginIds: [],
                intentReads: [{ pluginId, response: PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ availabilityCursor: 1,
                    hostingCapability: { enabled: false }, intent: null, release: null, packageAssets: [], uiArtifacts: [] }) }], failedPluginIds: [] }));
        return undefined;
    } });
    return { accountId, pluginId, machines, home, sectionReadsByMachineId, requestsByMachineId, manifestReadsByMachineId,
        projectionsByMachineId, deferredByMachineId, widget, reviewRoot, optionsReads, getUnrelatedStoreReadCount: () => unrelatedStoreReadCount };
}

it.each(['home', 'usage', 'gallery'] as const)('places an installed outside-author widget on %s from a cold declaration', async target => {
    const { accountId, pluginId, machines, home, requestsByMachineId, manifestReadsByMachineId } =
        await serveSourceFleet({ widgetPlacement: true });
    let tree: Awaited<ReturnType<typeof renderWithAppProviders>> | undefined;
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        const serverId = home.homes.home!.id;
        storage.getState().applyMachines(machines, true, { sourceServerId: serverId });
        const { sync } = await import('@/sync/sync');
        await sync.refreshPluginAccountAvailability();
        const scope = { serverId, accountId };
        const surface = { ...scope, owner: target === 'home' ? { kind: 'home' as const }
            : { kind: 'corePage' as const, pageId: 'usage', area: 'main', layoutId: 'overview' } };
        const { useAccountWidgetAddSections } = await import('@/components/widgets/add/accountWidgetAddSections');
        let openGallery: (() => void) | undefined;
        let galleryOffersWidget = false;
        function Gallery() {
            const { sections } = useAccountWidgetAddSections({ scope: surface, instances: [], addInstance: async () => {},
                labels: { count: String, submit: 'Add' }, testID: 'outside-author-gallery' });
            galleryOffersWidget = sections.some(section => section.pluginId === pluginId && section.entries.length === 1);
            return null;
        }
        function OpenGallery() {
            const [opened, setOpened] = React.useState(false);
            openGallery = () => setOpened(true);
            return opened ? <Gallery /> : null;
        }
        tree = await renderWithAppProviders(
            <AppShellPluginUiProjectionProvider><OpenGallery /></AppShellPluginUiProjectionProvider>);
        await flushHookEffects({ cycles: 3 });
        expect(requestsByMachineId.size).toBe(0);
        expect(readPluginAccountAvailability(scope).readInstalledPlugins()).toMatchObject({ kind: 'available', plugins: [{ pluginId }] });
        const definition = { kind: 'installed' as const, surface: { pluginId, localId: 'inbox' } };
        expect(readWidgetDescriptor(readCurrentAppShellPluginUiProjection(), definition)).toBeNull();
        const instance = { v: 1, id: 'outside-author-widget', definition, bindings: {} };
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const execute = createFrontDoorActionExecute();
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId, expectedAccountId: accountId, bypassApprovals: true };
        // Exercise both discovery and exact placement as the first demand.
        const list = () => execute('widgets.catalog.list', { surface }, context);
        const add = () => execute('widgets.item.add', { surface, instance, size: 'medium' }, context);
        const assertListed = (result: Awaited<ReturnType<typeof list>>) => expect(result).toMatchObject({ ok: true,
            result: { entries: expect.arrayContaining([expect.objectContaining({ definition, availability: 'available' })]) } });
        if (target === 'gallery') {
            await act(async () => openGallery!());
            await waitForHomeGovernance(() => expect(galleryOffersWidget).toBe(true));
        }
        if (target === 'usage') assertListed(await list());
        const added = await add();
        expect(added).toMatchObject({ ok: true });
        if (target === 'home') assertListed(await list());
        expect(await execute('widgets.item.list', { surface }, context)).toMatchObject({ ok: true,
            result: { instances: expect.arrayContaining([expect.objectContaining({ instance })]) } });
        expect(manifestReadsByMachineId.get(machines[0]!.id)).toBe(1);
    } finally {
        if (tree) await act(async () => tree?.unmount());
        await home.dispose();
    }
});

it('asks a ready shared Machine what it has installed when a plugin page opens without a chosen Machine', async () => {
    const { pluginId, machines, home, requestsByMachineId, manifestReadsByMachineId } = await serveSourceFleet({ machineOnly: true });
    let tree: Awaited<ReturnType<typeof renderWithAppProviders>> | undefined;
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        const serverId = home.homes.home!.id;
        const { sync } = await import('@/sync/sync');
        await sync.refreshPluginAccountAvailability();
        const access = (accessState: 'ready' | 'pending') => ({ role: 'use' as const, resourceMode: 'plain' as const, accessState,
            custodian: { accountId: 'custodian', displayName: 'Owner' } });
        const [ready, waiting, ...own] = machines;
        const share = (state: 'ready' | 'pending') => storage.getState().applyMachines([{ ...ready!, isShared: true, access: access(state) },
            { ...waiting!, isShared: true, access: access('pending') }, ...own], true, { sourceServerId: serverId });
        share('pending');
        const readShared = () => readCachedDaemonMergedProjectionCacheEntry({ machineId: ready!.id, serverId, sections: [] });
        tree = await renderWithAppProviders(<AppShellPluginUiProjectionProvider>
            <PluginSurfaceProjectionDemand pluginId={pluginId} accountScope={captureActiveServerAccountScopeLifetime()!.scope} />
        </AppShellPluginUiProjectionProvider>);
        await flushHookEffects({ cycles: 3 });
        expect(readShared()).toBeNull();
        await act(async () => share('ready'));
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(readShared()).toMatchObject({ kind: 'ready', inputs: { pluginUiProjection: {
                installedPackagesById: { [pluginId]: { enabled: true } } } } });
        });
        expect([...requestsByMachineId.keys()]).toEqual([ready!.id]);
        expect(manifestReadsByMachineId.get(ready!.id)).toBe(1);
    } finally {
        if (tree) await act(async () => tree.unmount());
        await home.dispose();
    }
});

it('discovers a Machine-only source from the presented Connect target with no Account installation census', async () => {
    const { accountId, pluginId, machines, home, requestsByMachineId, manifestReadsByMachineId } = await serveSourceFleet({ machineOnly: true });
    let tree: Awaited<ReturnType<typeof renderWithAppProviders>> | undefined;
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        const serverId = home.homes.home!.id;
        storage.getState().applyMachines(machines, true, { sourceServerId: serverId });
        const { sync } = await import('@/sync/sync');
        await sync.refreshPluginAccountAvailability();
        expect(readPluginAccountAvailability(captureActiveServerAccountScopeLifetime()!.scope)?.readInstalledPlugins())
            .toMatchObject({ kind: 'available', plugins: [] });
        const target = { serverIdentityId: 'srv_source_fleet', machineId: machines[0]!.id };
        let current: AppShellPluginUiProjectionValue | undefined;
        let registry: ReturnType<typeof useProjectedConnectedServicesRegistry> | undefined;
        function PresentedConnect() {
            useConnectedServicesAgents({ agents: 'load', initialMachineTarget: target });
            current = useAppShellPluginUiProjection(value => value);
            registry = useProjectedConnectedServicesRegistry();
            return null;
        }
        tree = await renderWithAppProviders(<AppShellPluginUiProjectionProvider><PresentedConnect /></AppShellPluginUiProjectionProvider>);
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(readCachedDaemonMergedProjectionCacheEntry({ machineId: target.machineId, serverId, sections: [] })
                ?.deferredProjection?.loadedSections).toContain('familiesById.connectedAccounts');
        });
        expect([...requestsByMachineId.keys()]).toEqual([target.machineId]);
        expect(manifestReadsByMachineId.get(target.machineId)).toBe(1);
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(registry?.entries).toContainEqual(expect.objectContaining({ service: { pluginId, localId: 'source' } }));
            expect(readWidgetDescriptor(current?.pluginUiProjection, { pluginId, localId: 'inbox' })).not.toBeNull();
            expect(current?.pluginUiProjection?.inputTypesById[`${pluginId}/comparison`]).toBeDefined();
        });
        expect([...requestsByMachineId.keys()]).toEqual([target.machineId]);
        expect(manifestReadsByMachineId.get(target.machineId)).toBe(1);
    } finally {
        if (tree) await act(async () => tree.unmount());
        await home.dispose();
    }
});

it.each(['surface', 'Action control', 'Review New Task control', 'Review selection task', 'Review finding page task'] as const)('asks only the presented %s origin for packages and UI in a cold 20-Machine source fleet', async presentation => {
    const reviewTask = presentation.startsWith('Review ');
    const reviewHost = presentation === 'Review selection task' || presentation === 'Review finding page task';
    const dimensions = presentation === 'Review finding page task'
        ? vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 }) : undefined;
    const { accountId, pluginId, machines, home, sectionReadsByMachineId, requestsByMachineId, reviewRoot,
        manifestReadsByMachineId, getUnrelatedStoreReadCount } = await serveSourceFleet({
        writeAction: !reviewTask, reviewTask, unrelatedStoreCatalog: presentation === 'surface',
    });
    let tree: Awaited<ReturnType<typeof renderScreen>> | undefined;
    const controlLifetime = new AbortController();
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        const serverId = home.homes.home!.id;
        storage.getState().applyMachines(machines, true, { sourceServerId: serverId });
        const { sync } = await import('@/sync/sync');
        await sync.refreshPluginAccountAvailability();
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const sections = presentation === 'surface' ? mountedPluginUiSections(pluginId) : pluginUiSections(pluginId);
        const uiSectionsLoaded = () => machines.filter(machine => readCachedDaemonMergedProjectionCacheEntry({
            machineId: machine.id, serverId, sections })?.kind === 'ready');
        const packagesLoaded = () => machines.filter(machine => readCachedDaemonMergedProjectionCacheEntry({
            machineId: machine.id, serverId, sections: [] })?.deferredProjection?.loadedSections.includes('installedPackagesById'));
        const surface: PluginUiSurfaceContextV1 = {
            pluginId: 'acme.target-host', contributionId: 'detail', surfaceId: 'detail', placement: 'appSurface',
            platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [],
        };
        const controls = createPluginSurfaceActionControls({
            pluginId: surface.pluginId, surfaceId: surface.surfaceId,
            projectionScope: lifetime.scope,
            hostAction: { execute: async () => ({ ok: false, errorCode: 'unavailable', error: 'unavailable' }) },
            signal: controlLifetime.signal, isPageFromOwnComputer: () => true, isCurrent: lifetime.isCurrent, captureCurrentBinding: () => lifetime.isCurrent,
        });
        // An embedded control can call another contributor whose catalogue the parent never presented.
        // While preparing a press, the plugin disables the presented control but still needs its Action.
        await controls.handleRequest({ version: 1, requestId: 'bind-write', surface, method: 'actionControl',
            payload: { kind: 'bind', subscriptionId: 'write', action: { pluginId, localId: 'write' },
                presentation: { title: 'Write', disabled: true } },
        }, { actionControlSubscription: { retain() {}, publish() {} } });
        const artifact: DecryptedArtifact = { id: reviewRoot.reviewId!, sourceServerId: serverId,
            title: 'Cold finding task', isDecrypted: true, header: { kind: 'review.v1', v: 1, reviewId: reviewRoot.reviewId!, title: 'Cold finding task' },
            body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] }] }),
            ownerAccountId: accountId, access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        tree = await renderScreen(<AppShellPluginUiProjectionProvider>
            {reviewHost ? <ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}}
                focusThreadId={presentation === 'Review finding page task' ? reviewRoot.id : undefined} />
                : presentation === 'Action control' ? <MountedPluginActionControls controls={controls} />
                : reviewTask ? <ReviewFindingRow taskScope={lifetime.scope} onCreateTask={async () => {}} density="page" rowId="saved-finding"
                    finding={{ id: 'finding', title: 'A defect', summary: 'A finding', category: 'correctness', severity: 'high' }}
                    attribution={null} reviewers={[]} original={null} divided={false} decision={null}
                    decisionDisabled={false} decisionNote={null} onDecide={() => {}} followUp={null} threadEntries={[]}
                    pendingQuestion={null} expanded onToggleExpanded={() => {}} askContext={null} onAsk={async () => false} />
                : <ColdPagePresentation pluginId={pluginId} localId="detail" accountScope={lifetime.scope}
                    demandProjection />}
        </AppShellPluginUiProjectionProvider>);
        if (reviewHost) {
            await waitForHomeGovernance(() => expect(tree!.getTextContent()).toContain(reviewRoot.finding!.title));
            if (presentation === 'Review selection task') {
                await flushHookEffects({ cycles: 8 });
                const requestsBeforeSelecting = requestsByMachineId.size;
                await tree.pressByTestIdAsync('review-findings:select-mode');
                await tree.pressByTestIdAsync(`review-findings:select:${reviewRoot.id}`);
                expect(tree.findHostByTestId('review-detail:selection')).not.toBeNull();
                expect(requestsBeforeSelecting).toBe(0);
            } else expect(tree.findHostByTestId('review-detail:finding-page')).not.toBeNull();
        }
        const actionId = `${pluginId}/${reviewTask ? 'tasks/open-create-v1' : 'write'}`;
        // Account descriptors rank placement intent before exact runtime admission.
        // Unopened alternative origins do not acquire Machine projections.
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            const projection = readCurrentAppShellPluginUiProjection({ scope: lifetime.scope, declarationsOnly: true });
            expect(readPluginUiContributionOrigin(projection?.actionsById[actionId]))
                .toMatchObject({ phase: 'current', interactionEnabled: true });
        });
        await flushHookEffects({ cycles: 3 });
        expect(packagesLoaded()).toHaveLength(1);
        const selected = uiSectionsLoaded().map(machine => machine.id);
        const reads = [...sectionReadsByMachineId].map(([id, digests]) => [id, digests.length] as const);
        expect({ selected: selected.length, reads: Object.fromEntries(reads) }).toMatchObject({ selected: 1 });
        if (presentation === 'surface') {
            expect(manifestReadsByMachineId.get(selected[0]!)).toBe(1);
            expect(getUnrelatedStoreReadCount()).toBe(0);
        }
        // Non-selected installations remain entirely cold.
        for (const machine of machines) if (machine.id !== selected[0]) {
            expect(sectionReadsByMachineId.get(machine.id)?.length ?? 0).toBe(0);
            expect(requestsByMachineId.get(machine.id) ?? 0).toBe(0);
        }
    } finally {
        if (tree) await act(async () => tree.unmount());
        dimensions?.mockRestore();
        controlLifetime.abort();
        await home.dispose();
    }
});

it.each([false, true])('settles a cold contributed Action after its demanded Machine declaration read (absent=%s)', async absent => {
    const { acquireCurrentContributedAction } = await import('@/components/appShell/currentUiContext/contributedActionInvocation');
    const { useAppShellPluginUiProjectionSubscription } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
    const { resolvePluginUiClientExecutablePlatform } = await import('@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness');
    let releaseProjection!: () => void;
    const projectionGate = new Promise<void>(resolve => { releaseProjection = resolve; });
    const { accountId, pluginId, machines, home, requestsByMachineId } = await serveSourceFleet({
        writeAction: true, projectionGate,
    });
    let tree: Awaited<ReturnType<typeof renderWithAppProviders>> | undefined;
    let subscription: ReturnType<typeof useAppShellPluginUiProjectionSubscription> | undefined;
    const controller = new AbortController();
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        const serverId = home.homes.home!.id;
        storage.getState().applyMachines(machines, true, { sourceServerId: serverId });
        const { sync } = await import('@/sync/sync');
        await sync.refreshPluginAccountAvailability();
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        function Probe() { subscription = useAppShellPluginUiProjectionSubscription(); return null; }
        tree = await renderWithAppProviders(<AppShellPluginUiProjectionProvider>
            <PluginSurfaceProjectionDemand pluginId={pluginId} accountScope={lifetime.scope} />
            <Probe />
        </AppShellPluginUiProjectionProvider>);
        await waitForHomeGovernance(() => {
            expect(requestsByMachineId.size).toBe(1);
            expect(readCurrentAppShellPluginUiExecutionOriginCandidates(pluginId, {
                scope: lifetime.scope, declarationsOnly: true,
            }).establishingTargets).toHaveLength(machines.length);
        });
        if (!subscription) throw new Error('Expected AppShell subscription');
        const publication = subscription;
        const readProjection = () => readCurrentAppShellPluginUiProjection({ scope: lifetime.scope, declarationsOnly: true });
        expect(readProjection()?.actionsById[`${pluginId}/write`]).toBeUndefined();
        const admission = {
            read: () => {
                const value = publication.getSnapshot();
                return { projection: value.pluginUiProjection, platform: resolvePluginUiClientExecutablePlatform(),
                    accountCensusPending: false, activation: value.clientExecutableActivation,
                    mountedActionProjections: value.mountedActionProjections, accountLifetime: value.accountLifetime };
            },
            subscribe: publication.subscribe,
        };
        // Another plugin's read is not a reason to hold an unknown Action.
        expect(await acquireCurrentContributedAction({ readProjection, admission, scope: lifetime.scope,
            identity: { pluginId: 'unknown.plugin', localId: 'write' }, isCurrent: lifetime.isCurrent })).toBeNull();
        let outcome: Awaited<ReturnType<typeof acquireCurrentContributedAction>> | undefined;
        const pending = acquireCurrentContributedAction({ readProjection, admission, scope: lifetime.scope,
            identity: { pluginId, localId: absent ? 'absent' : 'write' }, signal: controller.signal,
            isCurrent: lifetime.isCurrent }).then(value => { outcome = value; });
        await flushHookEffects({ cycles: 3 });
        expect(outcome).toBeUndefined();
        releaseProjection();
        await pending;
        if (absent) expect(outcome).toBeNull();
        else expect(outcome?.action).toMatchObject({ pluginId, id: 'write' });
        expect(requestsByMachineId.size).toBe(1);
    } finally {
        controller.abort();
        releaseProjection();
        if (tree) await act(async () => tree.unmount());
        await home.dispose();
    }
});

it('repopulates the shipped Channels Settings catalog from a restored stale origin after a cold reload', async () => {
    const { accountId, pluginId, machines, home, requestsByMachineId, manifestReadsByMachineId } = await serveSourceFleet({ machineOnly: true, channels: true });
    let tree: Awaited<ReturnType<typeof renderWithAppProviders>> | undefined;
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        const serverId = home.homes.home!.id;
        storage.getState().applyMachines(machines, true, { sourceServerId: serverId });
        const { sync } = await import('@/sync/sync');
        await sync.refreshPluginAccountAvailability();
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const target = { machineId: machines[0]!.id, serverId, accountLifetime: lifetime };
        const { prepareWarmCacheEncryptionKey } = await import('@/sync/domains/state/warmCacheEncryptionKey');
        await prepareWarmCacheEncryptionKey();
        // A prior process admitted this exact source. Only its presentation
        // snapshot survives reload; live loader authority must be acquired again.
        expect(await loadDaemonMergedProjectionCacheEntry({ ...target, sections: PLUGIN_UI_SECTIONS })).toMatchObject({ kind: 'ready' });
        const { readPluginUiProjectionAdmissionSnapshot, pluginUiProjectionAdmissionTargetKey } = await import('@/sync/domains/plugins/ui/projectionWarmCache');
        expect(readPluginUiProjectionAdmissionSnapshot({ scope: lifetime.scope, machineId: target.machineId,
            targetKey: pluginUiProjectionAdmissionTargetKey(target) })?.installedPackagesById[pluginId]).toBeDefined();
        clearDaemonMergedProjectionCacheForTests();
        requestsByMachineId.clear();
        manifestReadsByMachineId.clear();
        let facts: ReturnType<typeof readCurrentAppShellPluginUiExecutionOriginCandidates> | undefined;
        let current: AppShellPluginUiProjectionValue | undefined;
        function PublishedSource() {
            const read = React.useCallback(() => readCurrentAppShellPluginUiExecutionOriginCandidates(pluginId), []);
            facts = React.useSyncExternalStore(subscribeCommittedAppShellPluginUiProjection, read, read);
            current = useAppShellPluginUiProjection(value => value);
            const router = useRouter();
            return <SettingsCatalogOverviewGroup groupId="groupSessionsBehavior" router={router} />;
        }
        function Presented({ visible }: Readonly<{ visible: boolean }>) {
            return <AppShellPluginUiProjectionProvider>
                <PublishedSource />
                <PluginSurfaceProjectionDemand pluginId={pluginId} accountScope={lifetime.scope} enabled={visible} />
            </AppShellPluginUiProjectionProvider>;
        }
        tree = await renderWithAppProviders(<Presented visible={false} />);
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(facts?.sourceCandidates).toHaveLength(1);
            expect(facts?.sourceCandidates[0]).toMatchObject({
                source: { origin: { sourceRef: { machineId: target.machineId, pluginId } } },
                // Nothing asked for it since the reload, so it is still being established, not stale.
                validation: { kind: 'rejected', reason: 'source_not_ready' },
            });
        });
        expect(requestsByMachineId.size).toBe(0);
        await tree.update(<Presented visible />);
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(facts?.sourceCandidates[0]?.validation).toEqual({ kind: 'admitted' });
            expect(readCachedDaemonMergedProjectionCacheEntry({ ...target, sections: [] })
                ?.deferredProjection?.loadedSections)
                .toContain(daemonProjectionPluginSectionId('familiesById.pluginUi', pluginId));
            expect(tree!.tree.root.findAll(node => typeof node.props.testID === 'string'
                && node.props.testID.startsWith('settings-plugin-page-item.') && node.props.title === 'Channels').length)
                .toBeGreaterThan(0);
            expect(Object.values(current?.pluginUiProjection?.settingsPagesById ?? {}))
                .toContainEqual(expect.objectContaining({ pluginId }));
        });
        await flushHookEffects({ cycles: 3 });
        expect([...requestsByMachineId.keys()]).toEqual([target.machineId]);
        expect(manifestReadsByMachineId.get(target.machineId)).toBe(1);
    } finally {
        if (tree) await act(async () => tree.unmount());
        await home.dispose();
    }
});

it('keeps Channels pending through held inventory HTTP until named origins populate the catalog', async () => {
    let releaseInventory!: () => void;
    const inventoryGate = new Promise<void>(resolve => { releaseInventory = resolve; });
    let releaseProjection!: () => void;
    const projectionGate = new Promise<void>(resolve => { releaseProjection = resolve; });
    const { accountId, pluginId, machines, home, requestsByMachineId } = await serveSourceFleet({ channels: true,
        inventoryGate, projectionGate });
    let tree: Awaited<ReturnType<typeof renderWithAppProviders>> | undefined;
    let execution: ReturnType<typeof usePluginSurfaceExecutionOrigin> | undefined;
    try {
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const { sync } = await import('@/sync/sync');
        await sync.refreshPluginAccountAvailability();
        function PresentedChannels() {
            const projection = useAppShellPluginUiProjection(value => value);
            execution = usePluginSurfaceExecutionOrigin({ pluginId, projection: projection.pluginUiProjection,
                entry: projection.pluginUiProjection?.settingsPagesById[`settingsPage:${pluginId}:connections`],
                enabled: true, includeMachineCandidates: true });
            const router = useRouter();
            return <>
                <PluginMachineExecutionOriginSelectorView pluginId={pluginId} selection={execution.selection}
                    machineCandidates={execution.selection.machineCandidates} testIDPrefix="channels-cold-origin" />
                <SettingsCatalogOverviewGroup groupId="groupSessionsBehavior" router={router} />
            </>;
        }
        tree = await renderWithAppProviders(<AppShellPluginUiProjectionProvider>
            <PluginSurfaceProjectionDemand pluginId={pluginId} accountScope={lifetime.scope} enabled />
            <PresentedChannels />
        </AppShellPluginUiProjectionProvider>);
        await flushHookEffects({ cycles: 3 });
        const originRow = () => tree!.tree.root.findAllByProps({ testID: 'channels-cold-origin.current' })[0]!;
        await waitForHomeGovernance(() => expect(home.httpRequests).toContainEqual(expect.objectContaining({ path: '/v1/machines' })));
        expect(originRow().props.title).toBe(t('common.loading'));
        expect(execution?.loading).toBe(true);
        releaseInventory();
        await waitForHomeGovernance(() => expect(storage.getState().machineListByServerId[home.homes.home!.id]).toHaveLength(machines.length));
        await waitForHomeGovernance(() => expect(requestsByMachineId.size).toBeGreaterThan(0));
        await flushHookEffects({ cycles: 3 });
        expect(originRow().props.title).toBe(t('common.loading'));
        expect(execution?.loading).toBe(true);
        releaseProjection();
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(execution?.loading).toBe(false);
            expect(execution?.selection.state.kind).toBe('selected');
            expect(execution?.selectedSupply).toMatchObject({ phase: 'current', interactionEnabled: true,
                resourceCapability: { readable: true, dynamic: true } });
            expect(execution?.isExecutionOriginCurrent()).toBe(true);
            expect(originRow().props.title).toContain('tester.local');
            expect(tree!.tree.root.findAll(node => typeof node.props.testID === 'string'
                && node.props.testID.startsWith('settings-plugin-page-item.') && node.props.title === 'Channels').length)
                .toBeGreaterThan(0);
        });
    } finally {
        releaseInventory();
        releaseProjection();
        if (tree) await act(async () => tree.unmount());
        await home.dispose();
    }
});

it.each(['picker', 'captured-session'] as const)('keeps a closed %s comparison picker cold and discovers its current contributed picker when opened', async surface => {
    const { accountId, machines, home, requestsByMachineId, manifestReadsByMachineId } = await serveSourceFleet();
    let tree: Awaited<ReturnType<typeof renderWithAppProviders>> | undefined;
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        const serverId = home.homes.home!.id;
        storage.getState().applyMachines(machines, true, { sourceServerId: serverId });
        const machineId = machines[0]!.id;
        const picker = <InputTypePickerHostProvider enabled requiresPluginTypes={false}
            machineId={machineId} serverId={serverId}>
            <ScmComparisonScopePicker current={{ kind: 'workingTree' }} currentLabel="Working tree" fileCount={null}
                options={[{ comparison: null, sourceKind: 'pullRequest', group: 'explainOnly', label: 'Pull request',
                    subtitle: 'Select source evidence', fileCount: null }]} onSelect={() => {}} />
        </InputTypePickerHostProvider>;
        const { SessionScmReviewDetailsView } = await import('@/components/sessions/files/views/SessionScmReviewDetailsView');
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const session = createSessionFixture({ id: 'captured-picker-session', serverId, active: true,
            metadata: { path: '/repo', machineId, host: 'source-fleet', flavor: 'codex' } });
        storage.setState({ sessions: { ...storage.getState().sessions, [session.id]: session } });
        tree = await renderWithAppProviders(surface === 'picker' ? picker
            : <AppPaneProvider><SessionScmReviewDetailsView sessionId={session.id} serverId={serverId}
                scopeId={`session:${session.id}`} target={{ comparison: { kind: 'session' }, view: 'files' }} /></AppPaneProvider>);
        const menu = () => tree!.tree.root.find(node => node.type === Reflect.get(ScmComparisonScopePicker, 'type')).findByType(DropdownMenu);
        if (surface === 'captured-session') {
            // The first page of files is asked for once the review knows how many rows it can show; its answer draws the bar.
            const { WorkspaceScmReviewBody } = await import('@/components/projects/scm/WorkspaceScmReviewBody');
            const body = () => tree!.tree.root.find(node => node.type === Reflect.get(WorkspaceScmReviewBody, 'type'));
            await waitForHomeGovernance(() => expect(body()).toBeTruthy());
            await act(async () => body().findAll(node => typeof node.props.onLayout === 'function')[0]!.props
                .onLayout({ nativeEvent: { layout: { width: 1200, height: 800 } } }));
        }
        // The picker is drawn first: a closed one has read nothing.
        await waitForHomeGovernance(() => expect(menu()).toBeTruthy());
        await flushHookEffects({ cycles: 3 });
        expect([...requestsByMachineId.values()]).toHaveLength(0);
        await act(async () => menu().props.onOpenChange(true));
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(menu().props.items).toContainEqual(expect.objectContaining({ id: 'pullRequest' }));
        });
        expect(requestsByMachineId.get(machineId)).toBeGreaterThan(0);
        expect(manifestReadsByMachineId.get(machineId)).toBe(1);
        expect(requestsByMachineId.size).toBe(1);
        await act(async () => menu().props.onOpenChange(false));
        await flushHookEffects({ cycles: 3 });
        expect(menu().props.items).toContainEqual(expect.objectContaining({ id: 'pullRequest' }));
        const settled = requestsByMachineId.get(machineId);
        await flushHookEffects({ cycles: 3 });
        expect(requestsByMachineId.get(machineId)).toBe(settled);
    } finally {
        if (tree) await act(async () => tree.unmount());
        await home.dispose();
    }
});

it('describes a supplied cold picker and opens its exact producer with current data', async () => {
    const { accountId, pluginId, machines, home, projectionsByMachineId, deferredByMachineId, requestsByMachineId } = await serveSourceFleet();
    let tree: Awaited<ReturnType<typeof renderWithAppProviders>> | undefined;
    const controller = new AbortController();
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        const serverId = home.homes.home!.id;
        storage.getState().applyMachines(machines, true, { sourceServerId: serverId });
        const machineId = machines[0]!.id;
        const supplied = normalizePluginUiProjection(projectionsByMachineId.get(machineId)!);
        let port: HappierInputPickerPort | null = null;
        function PickerProbe() { port = useHappierInputPickerPort(); return null; }
        const field = { path: 'comparison', title: 'Pull request', inputType: { pluginId, localId: 'comparison' } };
        tree = await renderWithAppProviders(<ModalProvider><InputTypePickerHostProvider enabled
            machineId={machineId} serverId={serverId} pluginUiProjection={supplied} pluginUiMachineId={machineId}>
            <PickerProbe />
        </InputTypePickerHostProvider></ModalProvider>);
        expect(port!.describe(field)).not.toBeNull();
        expect(requestsByMachineId.size).toBe(0);
        const old = projectionsByMachineId.get(machineId)!;
        const oldType = old.familiesById.inputTypes!.entriesById[`${pluginId}/comparison`]!;
        const fresh = PluginProjectionV2Schema.parse({ ...old, generation: 8, familiesById: { ...old.familiesById,
            inputTypes: { family: 'inputTypes', entriesById: { [oldType.id]: { ...oldType,
                pickerSurface: { ...oldType.pickerSurface!, projectionGeneration: 8 } } } } } });
        deferredByMachineId.set(machineId, buildDeferredDaemonProjectionSections({ protocolVersion: 1,
            projectionDigest: 'b'.repeat(64), projection: fresh }));
        const result = port!.pick({ field, value: undefined, signal: controller.signal });
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(tree!.tree.root.findAll(node => node.props.surface?.projectionGeneration === 8
                && typeof node.props.onSettle === 'function')).toHaveLength(1);
        });
        expect(requestsByMachineId.size).toBe(1);
        const modal = tree.tree.root.find(node => node.props.surface?.projectionGeneration === 8
            && typeof node.props.onSettle === 'function');
        await act(async () => modal.props.onSettle({ kind: 'completed', input: { pullRequest: 17 } }));
        await expect(result).resolves.toEqual({ status: 'selected', value: { pullRequest: 17 } });
    } finally {
        controller.abort();
        if (tree) await act(async () => tree.unmount());
        await home.dispose();
    }
});

function reviewStatusComparisonField(pluginId: string) {
    return { path: 'comparison', title: 'Pull request', widget: 'select', required: true,
        inputType: { pluginId, localId: 'comparison' } } as const;
}

it.each([1, 2] as const)('keeps Widget setup Browse open when the shell selects its installation with %i Computers', async count => {
    const { accountId, pluginId, machines, home, optionsReads } = await serveSourceFleet({ browseMachines: count });
    const serverId = home.homes.home!.id;
    const definition = { kind: 'installed', surface: { pluginId, localId: 'inbox' } } as const;
    const surface = { serverId, accountId, owner: { kind: 'home' } } as const;
    const typeId = `${pluginId}/comparison`;
    const field = reviewStatusComparisonField(pluginId);
    const setup: WidgetSetupStepModel = {
        title: 'Review status', submitLabel: 'Add', fields: [{ field }], initial: { bindings: {} },
        optionsContext: draft => {
            const draftInput: Record<string, JsonValue> = {};
            const comparison = draft.bindings.comparison;
            if (comparison?.kind === 'value') draftInput.comparison = comparison.value;
            return { consumer: { kind: 'widget', surface, definition }, draftInput };
        },
        resolve: () => ({ status: 'ready', input: {} }), submit: async () => ({ ok: true }),
    };
    let tree: Awaited<ReturnType<typeof renderWithAppProviders>> | undefined;
    let selectedMachineId: string | undefined;
    const disposeModuleLoader = await installRealActionExecutorModuleLoader();
    function CatalogReader({ machineId }: { machineId: string }) {
        usePluginUiProjectionCurrentness({ machineId, serverId });
        return null;
    }
    function Setup() {
        const origin = useAppShellPluginUiProjection(value =>
            readPluginUiContributionOrigin(value.pluginUiProjection?.inputTypesById[typeId]));
        React.useEffect(() => { selectedMachineId = origin?.machineId ?? selectedMachineId; }, [origin]);
        return <WidgetSetupStep setup={setup} phone={false} serverId={serverId} onDone={() => {}} testID="widget-browse" />;
    }
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        storage.getState().applyMachines(machines, true, { sourceServerId: serverId });
        const { sync } = await import('@/sync/sync');
        await sync.refreshPluginAccountAvailability();
        tree = await renderWithAppProviders(<AppShellPluginUiProjectionProvider><ModalProvider>
            {machines.map(machine => <CatalogReader key={machine.id} machineId={machine.id} />)}
        </ModalProvider></AppShellPluginUiProjectionProvider>);
        await waitForHomeGovernance(() => expect(readCurrentAppShellPluginUiProjection({ scope: surface, declarationsOnly: true })?.inputTypesById[typeId]).toBeDefined());
        await tree.update(<AppShellPluginUiProjectionProvider><ModalProvider>
            {machines.map(machine => <CatalogReader key={machine.id} machineId={machine.id} />)}
            <Setup />
        </ModalProvider></AppShellPluginUiProjectionProvider>);
        const readField = () => tree!.tree.root.findAllByType(HappierInputField)
            .find(node => node.props.field.path === field.path)!;
        const browse = () => tree!.tree.root.findAllByProps({ testID: 'widget-browse.field.comparison.control-picker' })
            .find(node => typeof node.props.onPress === 'function');
        await waitForHomeGovernance(() => {
            expect(readField().props.options).toEqual([expect.objectContaining({ label: 'Pull request 17' })]);
            expect(browse()?.props.disabled).toBe(false);
        });
        expect(optionsReads).toEqual([machines[0]!.id]);
        if (count === 1) expect(selectedMachineId).toBeUndefined();
        let press: Promise<void> | undefined;
        await act(async () => { press = browse()!.props.onPress(); });
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(selectedMachineId).toBe(machines[0]!.id);
        });
        const picker = tree.tree.root.findAll(node => node.props.surface?.occurrenceId
            && node.props.surface?.contribution?.localId === 'comparison'
            && typeof node.props.onSettle === 'function');
        expect(picker).toHaveLength(1);
        expect(optionsReads).toEqual([machines[0]!.id]);
        await act(async () => picker[0]!.props.onSettle({ kind: 'completed', input: { pullRequest: 17 } }));
        await press;
        await waitForHomeGovernance(() => expect(readField().props.value).toEqual({ pullRequest: 17 }));
        const said = () => tree!.tree.root.findAll(node => node.props.message === t('inputPicker.retired')).length;
        expect(said()).toBe(0);
        await act(async () => { press = browse()!.props.onPress(); });
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(tree!.tree.root.findAll(node => node.props.surface?.contribution?.localId === 'comparison'
                && typeof node.props.onSettle === 'function')).toHaveLength(1);
        });
        // The computers go away while the window is open: the field says so, and keeps its value.
        await act(async () => { storage.getState().applyMachineActivityUpdates(
            machines.map(machine => ({ id: machine.id, active: false, activeAt: Date.now() })), { sourceServerId: serverId }); });
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(said()).toBeGreaterThan(0);
        });
        expect(readField().props.value).toEqual({ pullRequest: 17 });
    } finally {
        await act(async () => { tree?.unmount(); });
        disposeModuleLoader();
        await home.dispose();
    }
});

it('keeps a refused target visible in a cold 20-Machine fleet without discovering unopened origins', async () => {
    const { accountId, pluginId, machines, home, requestsByMachineId } = await serveSourceFleet({ refuseProjection: true });
    let tree: Awaited<ReturnType<typeof renderWithAppProviders>> | undefined;
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        const serverId = home.homes.home!.id;
        storage.getState().applyMachines(machines, true, { sourceServerId: serverId });
        const { sync } = await import('@/sync/sync');
        await sync.refreshPluginAccountAvailability();
        let current: ReturnType<typeof usePluginSurfaceExecutionOrigin> | undefined;
        function PresentedSource() {
            current = usePluginSurfaceExecutionOrigin({ pluginId, projection: null, enabled: true, includeMachineCandidates: false });
            return null;
        }
        tree = await renderWithAppProviders(<AppShellPluginUiProjectionProvider><PresentedSource /></AppShellPluginUiProjectionProvider>);
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(requestsByMachineId.size).toBe(1);
            expect(current?.selection.state).toMatchObject({ kind: 'unavailable', reasons: expect.arrayContaining(['daemon_unsupported']) });
        });
        await flushHookEffects({ cycles: 3 });
        expect(requestsByMachineId.size).toBe(1);
        expect(current?.selection.selectedOrigin).toBeNull();
    } finally {
        if (tree) await act(async () => tree.unmount());
        await home.dispose();
    }
});

it('admits opened origin rows in a cold 20-Machine fleet without acquiring their unopened UI families', async () => {
    const { accountId, pluginId, machines, home, requestsByMachineId } = await serveSourceFleet();
    let tree: Awaited<ReturnType<typeof renderWithAppProviders>> | undefined;
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        const serverId = home.homes.home!.id;
        storage.getState().applyMachines(machines, true, { sourceServerId: serverId });
        const { sync } = await import('@/sync/sync');
        await sync.refreshPluginAccountAvailability();
        let facts: ReturnType<typeof readCurrentAppShellPluginUiExecutionOriginCandidates> | undefined;
        function PublishedCandidates() {
            const read = React.useCallback(() => readCurrentAppShellPluginUiExecutionOriginCandidates(pluginId), []);
            const subscribe = React.useCallback((listener: () => void) =>
                subscribeCommittedAppShellPluginUiExecutionOriginCandidates(pluginId, listener), []);
            facts = React.useSyncExternalStore(subscribe, read, read);
            return null;
        }
        const targets = machines.slice(0, 2).map(machine => ({ serverIdentityId: 'srv_source_fleet', machineId: machine.id }));
        tree = await renderWithAppProviders(<AppShellPluginUiProjectionProvider>
            <PublishedCandidates />
            <PluginPresentedExecutionOriginProjectionDemand targets={targets} />
        </AppShellPluginUiProjectionProvider>);
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(facts?.sourceCandidates.filter(isPluginMachineExecutionOriginCandidateSelectable)).toHaveLength(targets.length);
        });
        expect(requestsByMachineId.size).toBe(targets.length);
        for (const target of targets) {
            const cached = readCachedDaemonMergedProjectionCacheEntry({ machineId: target.machineId, serverId, sections: [] });
            expect(cached?.deferredProjection?.loadedSections).toContain('installedPackagesById');
            expect(cached?.deferredProjection?.loadedSections).not.toContain('familiesById.pluginUi');
            expect(cached?.deferredProjection?.loadedSections).not.toContain('familiesById.inputTypes');
        }
    } finally {
        if (tree) await act(async () => tree.unmount());
        await home.dispose();
    }
});

it('offers another Machine when the chosen one is offline, and opens there after the choice', async () => {
    const { accountId, pluginId, machines, home, requestsByMachineId, projectionsByMachineId, widget } = await serveSourceFleet({ firstMachineOffline: true });
    const [offline, next] = machines;
    const priorTargets = readMachineAdministrationTargetPreferencesFixture();
    const choose = (machineId: string) => storage.setState({ settings: { ...storage.getState().settings,
        ...machineAdministrationTargetPreferencesFixture(setPluginMachineExecutionOriginPreferenceFixture(priorTargets, pluginId,
            projectionsByMachineId.get(machineId)!.installedPackagesById[pluginId]!.executionOrigin!)) } });
    let tree: Awaited<ReturnType<typeof renderWithAppProviders>> | undefined;
    let execution: ReturnType<typeof usePluginSurfaceExecutionOrigin> | undefined;
    let openPicker: ((open: boolean) => void) | undefined;
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        const serverId = home.homes.home!.id;
        storage.getState().applyMachines(machines, true, { sourceServerId: serverId });
        const { sync } = await import('@/sync/sync');
        await sync.refreshPluginAccountAvailability();
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        choose(offline!.id);
        function OpenedSurface() {
            const [open, setOpen] = React.useState(false);
            openPicker = setOpen;
            const read = React.useCallback(() => readCurrentAppShellPluginUiProjection({ scope: lifetime.scope, declarationsOnly: true }), []);
            const projection = React.useSyncExternalStore(subscribeCommittedAppShellPluginUiProjection, read, read);
            execution = usePluginSurfaceExecutionOrigin({ pluginId, projection, enabled: true,
                entry: projection?.surfacePlacementsById[widget.id] ?? null });
            // The Machine selector asks the Machines it lists only while it is open.
            return open ? <PluginPresentedExecutionOriginProjectionDemand
                targets={readPluginPresentedExecutionOriginProjectionTargets(execution.selection.candidates)} /> : null;
        }
        tree = await renderWithAppProviders(<AppShellPluginUiProjectionProvider>
            <PluginSurfaceProjectionDemand pluginId={pluginId} accountScope={lifetime.scope} />
            <OpenedSurface />
        </AppShellPluginUiProjectionProvider>);
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(execution?.selection.state).toMatchObject({ kind: 'unavailable', reasons: ['offline'] });
        });
        await flushHookEffects({ cycles: 3 });
        // The Account's installations name the other Machines; none of them had to be asked.
        expect(execution!.selection.candidates).toHaveLength(machines.length);
        expect([...requestsByMachineId.keys()]).toEqual([]);

        await act(async () => openPicker!(true));
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(execution!.selection.candidates.filter(isPluginMachineExecutionOriginCandidateSelectable)).toHaveLength(machines.length - 1);
        });
        choose(next!.id);
        await act(async () => openPicker!(false));
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(execution).toMatchObject({ loading: false, selectedSupply: { phase: 'current', interactionEnabled: true } });
            expect(execution!.selection.selectedOrigin).toEqual(projectionsByMachineId.get(next!.id)!.installedPackagesById[pluginId]!.executionOrigin);
        });
    } finally {
        storage.setState({ settings: { ...storage.getState().settings, ...machineAdministrationTargetPreferencesFixture(priorTargets) } });
        if (tree) await act(async () => tree.unmount());
        await home.dispose();
    }
});

it('wakes no per-Machine demand while its acquisition settles', async () => {
    const { accountId, machines, home } = await serveSourceFleet();
    let tree: Awaited<ReturnType<typeof renderWithAppProviders>> | undefined;
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        const serverId = home.homes.home!.id;
        storage.getState().applyMachines(machines, true, { sourceServerId: serverId });
        const { sync } = await import('@/sync/sync');
        await sync.refreshPluginAccountAvailability();
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const loaded = () => machines.filter(machine => readCachedDaemonMergedProjectionCacheEntry({
            machineId: machine.id, serverId, sections: [] })?.deferredProjection?.loadedSections.includes('familiesById.pluginUi'));
        let updates = 0;
        tree = await renderWithAppProviders(<React.Profiler id="demand" onRender={(_id, phase) => { if (phase === 'update') updates += 1; }}>
            <PluginSurfaceProjectionDemand accountScope={lifetime.scope} enabled />
        </React.Profiler>);
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(loaded()).toHaveLength(machines.length);
        });
        await flushHookEffects({ cycles: 3 });
        // Machine facts the demand does not gate on (a renamed Machine) wake nothing; losing a Machine does.
        updates = 0;
        await act(async () => { storage.getState().applyMachines(machines.map(machine => ({ ...machine, metadataVersion: machine.metadataVersion + 1,
            metadata: { ...machine.metadata!, displayName: `Renamed ${machine.id}` } })), false, { sourceServerId: serverId }); });
        await flushHookEffects({ cycles: 2 });
        expect(updates).toBe(0);
        await act(async () => { storage.getState().applyMachines([{ ...machines[0]!, metadataVersion: machines[0]!.metadataVersion + 2,
            revokedAt: Date.now() }], false, { sourceServerId: serverId }); });
        await flushHookEffects({ cycles: 2 });
        expect(updates).toBeGreaterThan(0);
    } finally {
        if (tree) await act(async () => tree.unmount());
        await home.dispose();
    }
});

it.each(['automatic', 'pinned'] as const)('advances the selected Machine to current or a settled refusal through every candidate transition (%s selection)', async choice => {
    const { PluginMachineExecutionOriginV1Schema } = await import('@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1');

    const { usePluginSurfaceExecutionOrigin } = await import('./pluginSurfaceExecutionOrigin');
    const { readCurrentAppShellPluginUiProjection, subscribeCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
    const { publishMachineContributionRegistryProjectionInvalidation } = await import('@/sync/ops/machineContributionRegistryProjectionRevision');
    const { getPluginMachineExecutionOriginRef } = await import('@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1');
    const accountId = `seam-avail-${choice}`;
    const serverIdentityId = `srv_seam_avail_${choice}`;
    const pluginId = 'acme.triage';
    const machines = ['seam-a', 'seam-b'].map(id => createMachineFixture({ id, activeAt: 0, storageMode: 'plain' }));
    const rows = machines.map(machine => createPlainMachineRowFixture({ id: machine.id, accountId, machine }));
    const widget = widgetProjectionEntry({ pluginId, localId: 'inbox', target: 'app' });
    const originsByMachineId = new Map(machines.map(machine => [machine.id, PluginMachineExecutionOriginV1Schema.parse({ serverIdentityId,
        sourceRef: { machineId: machine.id, pluginId, sourceCustody: { kind: 'development', registeredRootId: `root-${machine.id}` } } })]));
    const deferredByMachineId = new Map(machines.map(machine => {
        const sourceCustody = { kind: 'development', registeredRootId: `root-${machine.id}` } as const;
        const executionOrigin = originsByMachineId.get(machine.id)!;
        return [machine.id, buildDeferredDaemonProjectionSections({ protocolVersion: 1,
            projectionDigest: machine.id.padEnd(64, '0').slice(0, 64).replace(/[^0-9a-f]/g, 'b'),
            projection: PluginProjectionV2Schema.parse({ v: 2, generation: 7,
                installedPackagesById: { [pluginId]: { id: pluginId, displayName: `Triage on ${machine.id}`, version: '1.0.0',
                    enabled: true, source: { kind: 'localPath', locator: `/src/${machine.id}/triage` }, occurrenceId: widget.occurrenceId, executionOrigin, sourceCustody } },
                familiesById: { pluginUi: { family: 'pluginUi', entriesById: { [widget.id]: { ...widget, executionOrigin,
                    title: `Inbox on ${machine.id}` } } } },
            }) })] as const;
    }));
    // Socket boundary only. A Machine's daemon can be held (answer ordering) or refuse (invalid answer).
    const gates = new Map<string, Promise<void>>();
    const releases = new Map<string, () => void>();
    const hold = (machineId: string) => { gates.set(machineId, new Promise(resolve => releases.set(machineId, resolve))); };
    const release = (machineId: string) => { releases.get(machineId)?.(); gates.delete(machineId); };
    const refusing = new Set<string>();
    installDisconnectedServerSocketBoundary(socket => {
        configureConnectedServerSocketBoundary(socket);
        vi.spyOn(socket, 'timeout').mockReturnValue(socket);
        vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event, packet) => {
            if (event !== 'rpc-call') return { v: 1, ok: true, admittedSessionIds: [] };
            if (!packet || typeof packet !== 'object' || !('method' in packet)
                || typeof packet.method !== 'string' || !('params' in packet)) throw new Error('Invalid fixture RPC');
            const [machineId, method] = packet.method.split(/:(.*)/s);
            const deferred = deferredByMachineId.get(machineId!);
            if (!deferred || method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                return { ok: false, error: 'Daemon method unavailable', errorCode: 'RPC_METHOD_NOT_FOUND' };
            }
            await gates.get(machineId!);
            const content = { mode: 'plain' as const };
            const decoded = await socketRpcCodec.decodeRequestParams(content, packet.params, packet.method);
            const request = DaemonContributionRegistryProjectionDescribeRequestSchema.parse(decoded.params);
            const result = refusing.has(machineId!) ? { unexpected: true } : request.sectionRead
                ? deferred.read(request.sectionRead.digest, request.sectionRead.offset, request.sectionRead.includeDigests) : deferred.manifest;
            return { ok: true, result: await socketRpcCodec.encodeResponse(content, result, decoded.callId) };
        });
    });
    const materializations = machines.map(machine => PluginMachineMaterializationV1Schema.parse({ serverIdentityId, machineId: machine.id,
        materializationId: `triage-${machine.id}`, pluginId, version: '1.0.0', sourceClass: 'localPath',
        portableRelease: false, uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: 1 }));
    const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: `https://seam-avail-${choice}.test`,
        serverIdentityId, accountId, accountMode: 'plain' }], route: request => {
        if (request.path === '/v1/machines') return Response.json(rows);
        if (request.path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(request.body,
            id => rows.find(row => row.id === id) ?? null);
        if (request.path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'])
            return Response.json(PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse({ availabilityCursor: 1,
                snapshots: materializations.map(materialization => ({ serverIdentityId, machineId: materialization.machineId,
                    materializations: [materialization] })) }));
        if (request.path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'])
            return Response.json(PluginAvailabilityIntentsListActionOutputV1Schema.parse({ availabilityCursor: 1, pluginIds: [],
                intentReads: [{ pluginId, response: PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ availabilityCursor: 1,
                    hostingCapability: { enabled: false }, intent: null, release: null, packageAssets: [], uiArtifacts: [] }) }], failedPluginIds: [] }));
        return undefined;
    } });
    const priorTargets = readMachineAdministrationTargetPreferencesFixture();
    const pin = (machineId: string) => storage.setState({ settings: { ...storage.getState().settings,
        ...machineAdministrationTargetPreferencesFixture(setPluginMachineExecutionOriginPreferenceFixture(priorTargets, pluginId, originsByMachineId.get(machineId)!))} });
    type Observed = Readonly<{ state: string; reasons: string; loading: boolean; machine: string | null; supply: string | null; supplyReason: string | null }>;
    let observed: Observed | undefined;
    let tree: Awaited<ReturnType<typeof renderWithAppProviders>> | undefined;
    try {
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        const serverId = home.homes.home!.id;
        storage.getState().applyMachines(machines, true, { sourceServerId: serverId });
        const { sync } = await import('@/sync/sync');
        await sync.refreshPluginAccountAvailability();
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        // Pinned: the selection is known before the Machine's candidate-only answer arrives.
        if (choice === 'pinned') { pin('seam-b'); hold('seam-b'); }
        function SelectedSurface() {
            const read = React.useCallback(() => readCurrentAppShellPluginUiProjection({ scope: lifetime.scope, declarationsOnly: true }), []);
            const projection = React.useSyncExternalStore(subscribeCommittedAppShellPluginUiProjection, read, read);
            const entry = projection?.surfacePlacementsById[widget.id] ?? null;
            const execution = usePluginSurfaceExecutionOrigin({ pluginId, projection, entry, enabled: true });
            const state = execution.selection.state;
            observed = { state: state.kind, reasons: state.kind === 'unavailable' || state.kind === 'conflict' ? state.reasons.join(',') : '',
                loading: execution.loading,
                machine: execution.selection.selectedOrigin ? getPluginMachineExecutionOriginRef(execution.selection.selectedOrigin).machineId : null,
                supply: execution.selectedSupply?.phase ?? null, supplyReason: execution.selectedSupply?.unavailableReasonCode ?? null };
            return null;
        }
        tree = await renderWithAppProviders(<AppShellPluginUiProjectionProvider>
            <PluginSurfaceProjectionDemand pluginId={pluginId} accountScope={lifetime.scope} enabled />
            <SelectedSurface />
        </AppShellPluginUiProjectionProvider>);
        // Presentation always advances: to the selected Machine's current supply, or a settled typed refusal.
        const settles = async (step: string, expected: (value: Observed) => boolean) => {
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                const actual = { step, ...observed, ok: observed !== undefined && !observed.loading && expected(observed) };
                expect(actual).toEqual({ ...actual, ok: true });
            });
        };
        const currentOn = (machineId?: string) => (value: Observed) => value.state === 'selected' && value.supply === 'current'
            && (machineId === undefined || value.machine === machineId);
        if (choice === 'pinned') {
            await flushHookEffects({ cycles: 3 });
            release('seam-b');
        }
        await settles('initial', currentOn(choice === 'pinned' ? 'seam-b' : undefined));
        let selected = observed!.machine!;
        let other = machines.map(machine => machine.id).find(id => id !== selected)!;
        // A same-authority refresh re-reads while the supply stays current.
        publishMachineContributionRegistryProjectionInvalidation({ machineId: selected, serverId }, 'refresh');
        await settles('refresh', currentOn(selected));
        // An authority invalidation re-establishes, then becomes current again.
        // Auto may re-rank to another current installation while the incumbent re-establishes.
        publishMachineContributionRegistryProjectionInvalidation({ machineId: selected, serverId }, 'authority');
        await settles('authority', currentOn(choice === 'pinned' ? selected : undefined));
        selected = observed!.machine!;
        other = machines.map(machine => machine.id).find(id => id !== selected)!;
        // The selected Machine changes: the new selection hydrates its UI sections and becomes current.
        pin(other);
        await settles('reselect', currentOn(other));
        // The selected candidate becomes invalid: its daemon now refuses the projection.
        refusing.add(other);
        publishMachineContributionRegistryProjectionInvalidation({ machineId: other, serverId }, 'authority');
        // A failed re-read settles (the held answer or a typed refusal); it never stays establishing.
        await settles('refusal', () => true);
        // Inventory ineligibility: the pinned Machine leaves the Home's Machine inventory.
        refusing.delete(other);
        storage.getState().applyMachines(machines.filter(machine => machine.id === selected), true, { sourceServerId: serverId });
        await settles('ineligible', value => !(value.machine === other && value.supply === 'current'));
        // Unpinned again, Auto falls back to the remaining eligible Machine and it becomes current.
        storage.setState({ settings: { ...storage.getState().settings, ...machineAdministrationTargetPreferencesFixture(priorTargets)} });
        await settles('fallback', currentOn(selected));
    } finally {
        storage.setState({ settings: { ...storage.getState().settings, ...machineAdministrationTargetPreferencesFixture(priorTargets)} });
        for (const id of releases.keys()) release(id);
        if (tree) await act(async () => tree.unmount());
        await home.dispose();
    }
});
