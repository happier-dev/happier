import { AgentInputSelectionListPopover, type AgentInputSelectionListPopoverProps } from '@/components/sessions/agentInput/components/AgentInputSelectionListPopover';
import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS, RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { PluginProjectionV2Schema, buildDeferredDaemonProjectionSections } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { PROFILE_RECORD_READ_ROUTE_V1, PROFILE_RECORDS_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1, PROFILE_ROWS_ROUTE_V1,
    ProfileRowMutationV1Schema, ProfileRowMutationResponseV1Schema, ProfileRowReadRequestV1Schema,
    ProfileRowReadResponseV1Schema, ProfileRowReadWithTransferV1Schema, ProfileRowsListResponseV1Schema,
    type ProfileRowMutationV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { SessionServerStartSpawnDraftV1Schema, type SessionServerStartSpawnDraftV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { createDeferred, createLegacyAccountEncryptionCurrentnessFixture, createMachineFixture, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineReadBatchResponseFixture, createPlainSharedMachineRowFixture, createReadyMachineAgentInventoryFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { teamCredentialDisplayNameFixture, teamPolicyFixture, teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { TeamCredentialResourceCatalogEntryV1Schema } from '@happier-dev/protocol/teams';
import { projectDiscussionModelParticipantLaunchV1 } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import { readRestrictedSpawnTeamSelectionV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { encodeBase64 } from '@/encryption/base64';
import { createArtifactListHttpResponse } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import type { CustomModalChromeConfig } from '@/modal';
import type { PluginSurfaceHostApiMethodHandler } from '@/components/plugins/surfaces/createPluginSurfaceHostApi';
import type { SessionAuthoringPresentation } from './newSessionSeedNavigation';
import type { SelectionListStep } from '@/components/ui/selectionList';
import type { DropdownMenuProps } from '@/components/ui/forms/dropdown/DropdownMenu';
import { PluginUiExecuteActionRequestV1Schema, PluginUiJsonObjectV1Schema, type PluginUiJsonValueV1, type PluginUiSurfaceContextV1 } from '@happier-dev/protocol/plugins/ui';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { PluginHostApiProvider } from '@happier-dev/plugin-ui/advanced';
import { HappierUiEnvironmentProvider, projectHappierUiEnvironment } from '@happier-dev/plugin-ui/environment';
import {
    useTriageEntrySessionStart,
    type TriageEntrySessionStartPhaseV1,
    type TriageEntrySessionStartRequestV1,
} from '../../../../../../packages/plugins/triage/src/ui/header/useEntrySessionStart';
import { buildTriageEntryAttachmentPresentation } from '../../../../../../packages/plugins/triage/src/composer/mutationPlan';
import {
    TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1,
    TriageStartEntrySessionInputV1Schema,
    type TriageStartEntrySessionInputV1,
    type TriageStartEntrySessionResultV1,
} from '../../../../../../packages/plugins/triage/src/actions/entrySessionProtocol';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key, params) => key === 'connectedServices.authChip.runsThrough'
        ? `${key} ${String(params?.source)}` : key });
});
vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

// Only network/device/native boundaries are replaced. The modal, catalog,
// organization hook, shared controls and strict draft-edit adapter stay real.
const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
const { createPluginSurfaceContextFixture } = await import('@/dev/testkit/fixtures/pluginSurfaceContextFixture');
const { storage } = await import('@/sync/domains/state/storage');
const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
const { resolveServerProfileScopeIdForIdentifier, setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');
const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
const { resetScopedMachineTransportCacheForTests } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool');
const { createAuthoringMemoryHttpBoundary } = await import('@/dev/testkit/mocks/authoringMemoryHttp');
const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { applyConnectedAccountCatalogSnapshot } = await import('@/sync/store/settings/connectedAccountCatalogSnapshot');
const { SessionServerStartDraftComposerModal } = await import('./SessionServerStartDraftComposerModal');
const { SessionServerStartDraftRecipeEditor } = await import('./SessionServerStartDraftRecipeEditor');
const { SessionServerStartDraftComposerBody } = await import('./SessionServerStartDraftComposerBody');
const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
const { ItemLoadStateRows } = await import('@/components/ui/lists/ItemLoadStateRows');
const { useDaemonMergedProjectionInputs } = await import('@/agents/backendCatalog/useDaemonMergedProjectionInputs');
const { useNewSessionOrganizationPlacement } = await import('./organization/useNewSessionOrganizationPlacement');
const { SessionAuthoringControls } = await import('@/components/sessions/authoring/controls/SessionAuthoringControls');
const { NewSessionPathSelectionContent } = await import('./components/NewSessionPathSelectionContent');
const { SessionPlacementChips } = await import('./placement/SessionPlacementChips');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { APPROVAL_PROFILE_ACCOUNT_OPTION_ID, APPROVAL_PROFILE_INHERIT_OPTION_ID } = await import('@/components/approvals/ApprovalProfileSelect');
const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
const { Item } = await import('@/components/ui/lists/Item');
const { Modal } = await import('@/modal');
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { createPluginActionInputSelectionHostApiHandler } = await import('@/components/plugins/surfaces/pluginActionInputSelectionHostApi');
const { createPluginSurfaceHostApi } = await import('@/components/plugins/surfaces/createPluginSurfaceHostApi');
const { createCanonicalPluginReactNativeHostApiAdapter } = await import('@/components/plugins/reactNative/hostApi');
const { createPluginOpenNewSessionHostApiHandler } = await import('@/components/plugins/surfaces/pluginOpenNewSessionHostApi');
const { openOrdinaryNewSessionSeed } = await import('./newSessionSeedNavigation');
const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
const { resetSessionDraftRepositoryForTests } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');

/** The recipe's folder is New Session's folder chip and picker (owner 2026-11-12: two chips everywhere). */
async function chooseRecipeFolder(screen: Awaited<ReturnType<typeof renderScreen>>, path: string) {
    await screen.pressByTestIdAsync('agent-input-path-chip');
    const picker = screen.findByType(NewSessionPathSelectionContent);
    await act(async () => { picker.props.onChangeSelectedPath(path); picker.props.onSubmitSelectedPath(path); });
}

function fixtureAccountLifetime() {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Missing fixture Account');
    return lifetime;
}

function RecipeRequestingPlugin({ api, request }: Readonly<{ api: PluginUiHostApi; request(): void }>) {
    return <RoundButton title="Choose recipe" onPress={request} disabled={!api.version().methods.includes('selectActionInput')} />;
}

function TriageRecipeRequestingPlugin(props: Readonly<{
    request: TriageEntrySessionStartRequestV1;
    observe(phase: TriageEntrySessionStartPhaseV1): void;
}>) {
    const controller = useTriageEntrySessionStart();
    React.useLayoutEffect(() => { props.observe(controller.phase); }, [controller.phase, props.observe]);
    return <RoundButton title="Walk through" onPress={() => controller.start(props.request)} />;
}

afterAll(async () => {
    await disconnectActiveServerConnection();
    await network.dispose();
});
afterEach(async () => {
    standardCleanup();
    clearDaemonMergedProjectionCacheForTests();
    await disconnectActiveServerConnection();
    await serverScopedRpcSocketPool.stopAll();
    serverScopedRpcSocketPool.resetForTests();
    resetScopedMachineTransportCacheForTests();
});

describe('mounted Session server-start recipe composer', () => {
    let home: Awaited<ReturnType<typeof network.addHome>>;
    let serverId: string;
    let serverAlias: string;
    let otherServerId: string;
    let foldersEnabled = true;
    let homeSequence = 0;
    let readAcpCatalog: (() => Promise<Response>) | undefined;
    let answerTeamAccount: ((pathname: string, init?: RequestInit) => Response | null) | undefined;
    let profileRequests: ReturnType<typeof ProfileRowMutationV1Schema.parse>[];
    let refuseFirstPresetWrite: boolean;
    beforeEach(async () => {
        foldersEnabled = true;
        readAcpCatalog = undefined;
        answerTeamAccount = undefined;
        profileRequests = [];
        refuseFirstPresetWrite = false;
        network.resetRequests();
        storage.setState(storage.getInitialState(), true);
        const profilesByOrigin = new Map<string, ReturnType<typeof AccountProfileSchema.parse>>();
        const savedRowsByOrigin = new Map<string, {
            id: string;
            revision: number;
            content: NonNullable<ProfileRowMutationV1['content']>;
        }>();
        const authoringMemory = createAuthoringMemoryHttpBoundary();
        network.setHttpResponder(async (input, init) => {
            const memoryResponse = await authoringMemory.handle(input, init);
            if (memoryResponse) return memoryResponse;
            const url = new URL(String(input));
            const saved = savedRowsByOrigin.get(url.origin);
            const guardRevision = saved?.revision ?? 3;
            const transferControl = { status: 'absent' } as const;
            if (url.pathname === ACP_CATALOG_ROWS_ROUTE_V1 && readAcpCatalog) return readAcpCatalog();
            const teamAnswer = answerTeamAccount?.(url.pathname, init);
            if (teamAnswer) return teamAnswer;
            if (url.pathname === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({
                features: { sessions: { folders: { enabled: foldersEnabled } } },
            }));
            if (url.pathname === '/v1/artifacts' && (init?.method ?? 'GET') === 'GET') return createArtifactListHttpResponse(url, []);
            if (url.pathname === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: guardRevision });
            if (url.pathname === PROFILE_TRANSFER_ROUTE_V1) return Response.json(transferControl);
            if (url.pathname === PROFILE_ROWS_ROUTE_V1) return Response.json(ProfileRowsListResponseV1Schema.parse({
                status: 'listed', rows: saved ? [saved] : [], nextCursor: null, complete: true,
                diagnostics: [], referenceGuardRevision: guardRevision, transferControl,
            }));
            if (url.pathname === PROFILE_RECORD_READ_ROUTE_V1 && init?.method === 'POST') {
                const { id, includeTransferControl } = ProfileRowReadRequestV1Schema.parse(JSON.parse(String(init.body)));
                const row = ProfileRowReadResponseV1Schema.parse(saved?.id === id
                    ? { status: 'present', content: saved.content, revision: saved.revision } : { status: 'absent' });
                return Response.json(includeTransferControl ? ProfileRowReadWithTransferV1Schema.parse({ row, transferControl }) : row);
            }
            if (url.pathname === PROFILE_RECORDS_ROUTE_V1 && init?.method === 'POST') {
                const mutation = ProfileRowMutationV1Schema.parse(JSON.parse(String(init.body)));
                profileRequests.push(mutation);
                if (refuseFirstPresetWrite && profileRequests.length === 1) {
                    return Response.json(ProfileRowMutationResponseV1Schema.parse({ status: 'conflict', revision: 1 }));
                }
                if (!mutation.content) throw new Error('Expected the mounted Save to write Preset content');
                const revision = guardRevision + 1;
                savedRowsByOrigin.set(url.origin, { id: mutation.id, revision, content: mutation.content });
                return Response.json(ProfileRowMutationResponseV1Schema.parse({
                    status: 'updated', revision, cursor: revision, referenceGuardRevision: revision,
                }));
            }
            // This fixture restores the real Sync singleton. Its core bootstrap
            // must settle before a later restoration can acquire Machine data.
            if (url.pathname === '/v2/account/settings') return Response.json(AccountSettingsV2GetResponseSchema.parse({
                content: { t: 'plain', v: { experiments: true, featureToggles: { 'sessions.folders': true } } }, version: 1,
            }));
            if (url.pathname === '/v1/artifacts/read' && typeof init?.body === 'string') {
                const request = JSON.parse(init.body);
                if (request.projection === 'headers' && request.artifactIds?.length === 1 && request.artifactIds[0] === 'custom:removed') {
                    return Response.json({ projection: 'headers', items: [{
                        artifactId: 'custom:removed', ok: false, error: 'artifact_not_found', status: 404, retryable: false,
                    }] });
                }
            }
            const profile = profilesByOrigin.get(url.origin);
            return url.pathname === '/v1/account/profile' && profile ? Response.json(profile) : null;
        });
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, agentsById: {
            'acme.recipe/agent': { id: 'acme.recipe/agent', identity: { pluginId: 'acme.recipe', localId: 'agent' },
                title: 'Recipe Agent', capabilities: { surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } },
        } });
        network.setRpcAckResponder(async request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
            ? { ok: true, result: { protocolVersion: 1, projection } }
            : { ok: false, error: 'Not available in fixture', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });
        homeSequence += 1;
        home = await network.addHome(`https://recipe-composer-${homeSequence}.example.test`, 'recipe-account');
        const other = await network.addHome(`https://recipe-other-${homeSequence}.example.test`, 'other-account');
        profilesByOrigin.set(new URL(home.serverUrl).origin, AccountProfileSchema.parse({ id: home.accountId }));
        profilesByOrigin.set(new URL(other.serverUrl).origin, AccountProfileSchema.parse({ id: other.accountId }));
        serverAlias = home.id;
        await setServerProfileIdentityForUrl(home.serverUrl, `srv_recipe_composer_${homeSequence}`);
        serverId = resolveServerProfileScopeIdForIdentifier(serverAlias);
        otherServerId = other.id;
        await upsertAndActivateServer({ serverUrl: home.serverUrl });
        await restoreConnectionToActiveServer({ token: home.token });
        await waitForHomeGovernance(() => {
            expect(storage.getState().machines['machine-1']).toBeDefined();
            expect(storage.getState().accountSettingsSyncStatus.state).toBe('synced');
            expect(storage.getState().profile.id).toBe(home.accountId);
        });
        // Keep the Home-served row (its plain content mode is what admits Machine reads); only refresh its presence.
        const served = storage.getState().machines['machine-1']!;
        storage.getState().applyMachines([{ ...createMachineFixture({ id: 'machine-1' }), ...served, active: true, activeAt: Date.now() }], true, { sourceServerId: serverId });
        storage.getState().upsertSessionOrganizationFolderOptimistic(serverId, {
            folderId: 'delivery', folderKey: 'delivery', parentFolderId: null, parentFolderKey: null,
            sortKey: null, archivedAt: null, createdAt: 1, updatedAt: 1,
            display: { t: 'plain', v: { name: 'Delivery' } },
            displayState: { status: 'available', value: { name: 'Delivery' } },
        });
        storage.getState().upsertSessionOrganizationFolderOptimistic(serverId, {
            folderId: 'intake', folderKey: 'intake', parentFolderId: 'delivery', parentFolderKey: 'delivery',
            sortKey: null, archivedAt: null, createdAt: 1, updatedAt: 1,
            display: { t: 'plain', v: { name: 'Intake' } },
            displayState: { status: 'available', value: { name: 'Intake' } },
        });
        clearDaemonMergedProjectionCacheForTests();
    });

    it('shows an empty agent choice for a reachable Machine with no eligible review agents', async () => {
        const onResolve = vi.fn();
        const screen = await renderScreen(<SessionServerStartDraftRecipeEditor
            seed={{ directory: '/repo' }}
            target={{ serverId, machineId: 'machine-1' }} accountLifetime={fixtureAccountLifetime()}
            requireWorkspaceWriteDenial
            onResolve={onResolve}
        />);
        await waitForHomeGovernance(() => expect(screen.findByType(SessionServerStartDraftComposerBody).props.model.machineReady).toBe(true));

        const add = screen.findAllByType(RoundButton).find(button => button.props.testID === 'participant-recipe.use');
        expect(add?.props.disabled).toBe(true);
        expect(screen.findAllByProps({ children: 'errors.daemonUnavailableBody' })).toHaveLength(0);
        await waitForHomeGovernance(() => {
            const status = screen.findAllByType(SurfaceStateCard).find(card => card.props.testID === 'server-start-draft-agents-status');
            expect(status?.props.kind).toBe('empty');
        });
        expect(onResolve).not.toHaveBeenCalled();
    });

    it('waits for the Home ACP catalog and lets the person retry an unreachable read before showing empty', async () => {
        const firstRead = createDeferred<Response>();
        const retryRead = createDeferred<Response>();
        const read = vi.fn<() => Promise<Response>>()
            .mockReturnValueOnce(firstRead.promise).mockReturnValue(retryRead.promise);
        readAcpCatalog = read;
        const screen = await renderScreen(<SessionServerStartDraftRecipeEditor
            seed={{ directory: '/repo' }} target={{ serverId, machineId: 'machine-1' }} accountLifetime={fixtureAccountLifetime()}
            requireWorkspaceWriteDenial onResolve={vi.fn()}
        />);
        const status = () => screen.findAllByType(SurfaceStateCard)
            .find(card => card.props.testID === 'server-start-draft-agents-status');
        try {
            await waitForHomeGovernance(() => {
                expect(read).toHaveBeenCalledTimes(1);
                const model = screen.findByType(SessionServerStartDraftComposerBody).props.model;
                expect(model.machineReady).toBe(true);
                expect(model.facts.agentTargets).toEqual([]);
            });
            const loadingBeforeFailure = screen.findAllByType(ItemLoadStateRows)
                .some(row => row.props.state.kind === 'loading') && !status();
            await act(async () => firstRead.resolve(Response.json({ error: 'unavailable' }, { status: 503 })));
            await waitForHomeGovernance(() => {
                expect(status()?.props).toMatchObject({
                    kind: 'error', title: 'settings.acpCatalogUnavailable', diagnosticCode: 'unreachable',
                });
            });
            expect(loadingBeforeFailure).toBe(true);
            await screen.pressByTestIdAsync('server-start-draft-agents-retry');
            await waitForHomeGovernance(() => expect(read).toHaveBeenCalledTimes(2));
            await act(async () => retryRead.resolve(Response.json({ status: 'deleted', revision: 1 })));
            await waitForHomeGovernance(() => expect(status()?.props.kind).toBe('empty'));
            expect(screen.findAllByType(RoundButton).find(button => button.props.testID === 'participant-recipe.use')?.props.disabled).toBe(true);
        } finally {
            await act(async () => {
                firstRead.resolve(Response.json({ status: 'deleted', revision: 1 }));
                retryRead.resolve(Response.json({ status: 'deleted', revision: 1 }));
            });
        }
    });

    it('shows the projection access refusal without claiming the Machine is disconnected', async () => {
        network.setRpcAckResponder(async request => ({
            ok: false,
            error: 'Not available in fixture',
            errorCode: request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
                ? RPC_ERROR_CODES.FORBIDDEN
                : RPC_ERROR_CODES.METHOD_NOT_FOUND,
        }));
        const onResolve = vi.fn();
        const screen = await renderScreen(<SessionServerStartDraftRecipeEditor
            seed={{ directory: '/repo' }} target={{ serverId, machineId: 'machine-1' }} accountLifetime={fixtureAccountLifetime()} onResolve={onResolve}
        />);
        await waitForHomeGovernance(() => expect(screen.findByType(SessionServerStartDraftComposerBody).props.model.machineReady).toBe(true));

        expect(screen.findAllByProps({ children: 'errors.daemonUnavailableBody' })).toHaveLength(0);
        await waitForHomeGovernance(() => {
            const status = screen.findAllByType(SurfaceStateCard).find(card => card.props.testID === 'server-start-draft-agents-status');
            expect(status?.props).toMatchObject({ kind: 'error', diagnosticCode: 'access-denied' });
        });
        expect(onResolve).not.toHaveBeenCalled();
    });

    it('keeps the agent choice loading after the Machine summary settles while Agent sections are pending', async () => {
        const sections = createDeferred<void>();
        const sectionRequested = vi.fn();
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, agentsById: {
            'acme.recipe/agent': { id: 'acme.recipe/agent', identity: { pluginId: 'acme.recipe', localId: 'agent' },
                title: 'Recipe Agent', capabilities: { surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } },
        } });
        const snapshot = buildDeferredDaemonProjectionSections({ protocolVersion: 1, projectionDigest: 'a'.repeat(64), projection });
        const agentSection = snapshot.manifest.sections.agentsById;
        if (!agentSection) throw new Error('Fixture must contain the Agent section');
        network.setRpcAckResponder(async request => {
            if (request.method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                return { ok: false, error: 'Unavailable in fixture', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
            }
            const read = (request.payload as Readonly<{ sectionRead?: { digest: string; offset: number; includeDigests?: readonly string[] } }>).sectionRead;
            if (!read) return { ok: true, result: snapshot.manifest };
            if (read.digest === agentSection || read.includeDigests?.includes(agentSection)) {
                sectionRequested();
                await sections.promise;
            }
            return { ok: true, result: snapshot.read(read.digest, read.offset, read.includeDigests) };
        });
        const summary = await renderHook(() => useDaemonMergedProjectionInputs({ sections: [], machineId: 'machine-1', serverId }));
        try {
            await waitForHomeGovernance(() => expect(summary.getCurrent().phase).toBe('ready'));
            const screen = await renderScreen(<SessionServerStartDraftRecipeEditor
                seed={{ directory: '/repo' }} target={{ serverId, machineId: 'machine-1' }} accountLifetime={fixtureAccountLifetime()}
                requireWorkspaceWriteDenial onResolve={vi.fn()}
            />);
            await waitForHomeGovernance(() => expect(sectionRequested).toHaveBeenCalled());
            expect(screen.findAllByType(ItemLoadStateRows).some(row => row.props.state.kind === 'loading')).toBe(true);
            expect(screen.findAllByType(SurfaceStateCard).filter(card => card.props.testID === 'server-start-draft-agents-status')).toHaveLength(0);
            expect(screen.findAllByType(RoundButton).find(button => button.props.testID === 'participant-recipe.use')?.props.disabled).toBe(true);
        } finally {
            await act(async () => sections.resolve());
        }
    });

    it.each([
        ['MACHINE_RPC_TIMEOUT', 'timeout', 'newSession.daemonRpcUnavailableBody'],
        ['plugin_projection_section_stale', 'projection-stale', 'settings.acpCatalogUnavailable'],
        ['target_unavailable', 'machine_stopped', 'errors.machineStopped'],
    ])('shows the typed %s failure with working catalog Retry', async (errorCode, diagnosticCode, title) => {
        let failure = true;
        network.setRpcAckResponder(async request => {
            if (request.method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                return { ok: false, error: 'Unavailable in fixture', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
            }
            if (!failure) return { ok: true, result: { protocolVersion: 1, projection: PluginProjectionV2Schema.parse({ v: 2, generation: 2 }) } };
            return { ok: false, error: 'Projection read failed', errorCode,
                ...(errorCode === 'target_unavailable' ? {
                    machineAvailabilityDiagnostic: { reason: 'machine_stopped', requiredFact: 'machine_online', remedy: 'reconnect_machine' },
                } : {}) };
        });
        const screen = await renderScreen(<SessionServerStartDraftRecipeEditor
            seed={{ directory: '/repo' }} target={{ serverId, machineId: 'machine-1' }} accountLifetime={fixtureAccountLifetime()} onResolve={vi.fn()}
        />);
        const readStatus = () => screen.findAllByType(SurfaceStateCard).find(card => card.props.testID === 'server-start-draft-agents-status');
        await waitForHomeGovernance(() => expect(readStatus()?.props).toMatchObject({ kind: 'error', diagnosticCode, title }));
        failure = false;
        await screen.pressByTestIdAsync('server-start-draft-agents-retry');
        await waitForHomeGovernance(() => expect(readStatus()?.props.kind).toBe('empty'));
    });

    function recipe(configuration = false): SessionServerStartSpawnDraftV1 {
        return SessionServerStartSpawnDraftV1Schema.parse({
            executionTarget: { serverId, machineId: 'machine-1' }, directory: { kind: 'path', path: '/repo' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            title: 'Intake', roleId: 'intake', profileId: 'work', permissionMode: 'read-only',
            allowedTools: ['mcp__intake__*'], unlistedTools: 'deny',
            organizationPlacement: { folderId: 'intake', tagIds: ['mail'] },
            capabilitySelection: { mcp: { v: 1, managedServersEnabled: false, forceIncludeServerIds: ['intake'], forceExcludeServerIds: [] } },
            ...(configuration ? { configuration: { mode: { value: null, updatedAtMs: 1 },
                model: { value: null, updatedAtMs: 2 }, permissionIntent: { value: 'read-only', updatedAtMs: 3 },
                options: { reasoning: { value: 'low', updatedAtMs: 4 } },
                providerSessionResume: { kind: 'provider_session.v1', providerSessionId: 'native-resume' } } } : {}),
        });
    }
    async function mount(draft: SessionServerStartSpawnDraftV1, target = draft.executionTarget) {
        let chrome: CustomModalChromeConfig | null = null;
        const onResolve = vi.fn();
        const screen = await renderScreen(<SessionServerStartDraftComposerModal
            seed={{ existingDraft: draft }} target={target} onResolve={onResolve} onClose={() => {}}
            setChrome={value => { chrome = value; }} />);
        function submitButton() {
            if (chrome?.kind !== 'card') throw new Error('Missing card');
            const footer = chrome.footer as React.ReactElement<{ children: React.ReactNode }>;
            const button = React.Children.toArray(footer.props.children).find(child =>
                React.isValidElement<{ title: string }>(child) && child.type === RoundButton && child.props.title === 'common.continue');
            if (!React.isValidElement<{ disabled: boolean }>(button)) throw new Error('Missing submit');
            return button;
        }
        async function submit() {
            await waitForHomeGovernance(() => {
                expect(submitButton().props.disabled).toBe(false);
            });
            if (chrome?.kind !== 'card') throw new Error('Missing card');
            const footer = await renderScreen(<>{chrome.footer}</>);
            await act(async () => { footer.findAllByType(RoundButton).find(node => node.props.title === 'common.continue')!.props.onPress(); });
            await footer.unmount();
            expect(onResolve).toHaveBeenCalledTimes(1);
            return SessionServerStartSpawnDraftV1Schema.parse(onResolve.mock.calls[0]![0]);
        }
        return { screen, submit, submitButton };
    }

    it('starts a new recipe on the Session\'s own Agent, not on the first one of the catalog', async () => {
        const agent = (agentId: string, title: string) => ({ id: agentId, identity: { pluginId: `happier.agent.${agentId}`, localId: agentId }, title,
            capabilities: { surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true, workspaceWrites: 'deny' } } });
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 2, agentsById: {
            claude: agent('claude', 'Claude'), opencode: agent('opencode', 'OpenCode'),
        } });
        network.setRpcAckResponder(async request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
            ? { ok: true, result: { protocolVersion: 1, projection } }
            : { ok: false, error: 'Not available in fixture', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });
        const screen = await renderScreen(<SessionServerStartDraftRecipeEditor
            seed={{ directory: '/repo', agentTarget: { kind: 'backend', backendId: 'opencode' } }}
            target={{ serverId, machineId: 'machine-1' }} accountLifetime={fixtureAccountLifetime()}
            requireWorkspaceWriteDenial onResolve={vi.fn()} />);
        await waitForHomeGovernance(() => expect(screen.findByType(SessionServerStartDraftComposerBody).props.model.selection.agentTarget)
            .toMatchObject({ kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } }));
    });

    it('starts a recipe that names no folder in the folder last used on that Machine', async () => {
        await act(async () => storage.setState(state => ({ ...state, authoringMemory: { ...state.authoringMemory,
            recentMachinePaths: [{ machineId: 'another', path: '/elsewhere' }, { machineId: 'machine-1', path: '/work/repo' }] } })));
        const screen = await renderScreen(<SessionServerStartDraftRecipeEditor seed={{}}
            target={{ serverId, machineId: 'machine-1' }} accountLifetime={fixtureAccountLifetime()} onResolve={vi.fn()} />);
        await waitForHomeGovernance(() => expect(screen.findByType(SessionServerStartDraftComposerBody).props.model.directory).toBe('/work/repo'));
    });

    it('defaults a recipe on a shared Machine to the requester workspace', async () => {
        await act(async () => {
            const machine = storage.getState().machines['machine-1']!;
            storage.getState().applyMachines([{
                ...machine, isShared: true, metadataVersion: machine.metadataVersion + 1,
                metadata: { ...machine.metadata!, platform: 'linux', homeDir: '/custodian/private',
                    agentIsolation: { enabled: true, memberProvisioning: 'linuxUsersV1' } },
            }], true, { sourceServerId: serverId });
        });
        network.setRpcAckResponder(async request => request.method === RPC_METHODS.MACHINES_AGENT_ISOLATION_STATUS
            ? { ok: true, result: { protection: 'member_separated', status: { kind: 'effective', platform: 'linux' },
                directories: { home: '/member/home', workspace: '/member/workspace' } } }
            : { ok: false, error: 'Not available in fixture', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });
        const screen = await renderScreen(<SessionServerStartDraftRecipeEditor seed={{}}
            target={{ serverId, machineId: 'machine-1' }} accountLifetime={fixtureAccountLifetime()} onResolve={vi.fn()} />);
        try {
            await waitForHomeGovernance(() => expect(screen.findByType(SessionServerStartDraftComposerBody)
                .props.model.directory).toBe('/member/workspace'));
        } finally { await screen.unmount(); }
    });

    it("names the model of a Provider connection as the connection does", async () => {
        const modelId = 'deepseek/deepseek-v4.1-flash';
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 2, agentsById: { opencode: { id: 'opencode',
            identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' }, title: 'OpenCode',
            capabilities: { surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } } });
        network.setRpcAckResponder(async request => {
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                return { ok: true, result: { protocolVersion: 1, projection } };
            }
            if (request.method === RPC_METHODS.DAEMON_PROVIDERS_MODELS) return { ok: true, result: {
                status: 'success', connectionId: 'pc_vercel', connectionRevision: 1, manualModelPolicy: 'catalog-only', modelLoadAction: 'descriptor_absent',
                models: [{ id: modelId, source: 'probe', stale: false, loadState: 'unknown', visibility: 'visible',
                    descriptor: { id: modelId, name: 'DeepSeek V4.1 Flash' } }],
            } };
            return { ok: false, error: 'Not available in fixture', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
        });
        const { screen } = await mount(SessionServerStartSpawnDraftV1Schema.parse({
            executionTarget: { serverId, machineId: 'machine-1' }, directory: { kind: 'path', path: '/repo' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
            modelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey: 'agent:happier.agent.opencode/opencode', providerConnectionId: 'pc_vercel', modelId } },
        }));
        try {
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('DeepSeek V4.1 Flash'));
            expect(screen.getTextContent()).not.toContain(modelId);
        } finally { await screen.unmount(); }
    });

    it('asks the Machine which Agents can run and starts a new recipe on one, without asking the person to choose', async () => {
        const { projection, capabilities } = createReadyMachineAgentInventoryFixture([{ agentId: 'codex', title: 'Codex' }]);
        readAcpCatalog = async () => Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [] } } });
        const answered = createDeferred<void>();
        network.setRpcAckResponder(async request => {
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                return { ok: true, result: { protocolVersion: 1, projection } };
            }
            if (request.method !== RPC_METHODS.CAPABILITIES_DETECT) {
                return { ok: false, error: 'Not available in fixture', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
            }
            await answered.promise;
            return { ok: true, result: capabilities };
        });
        const screen = await renderScreen(<SessionServerStartDraftRecipeEditor seed={{ directory: '/repo' }}
            target={{ serverId, machineId: 'machine-1' }} accountLifetime={fixtureAccountLifetime()} onResolve={vi.fn()} />);
        try {
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('machineAgents.checking'));
            expect(screen.getTextContent()).not.toContain('agentInput.agent.unselected');
            expect(screen.getTextContent()).not.toContain('newSession.chooseAgentFirst');
        } finally {
            await act(async () => answered.resolve());
        }
        await waitForHomeGovernance(() => {
            const model = screen.findByType(SessionServerStartDraftComposerBody).props.model;
            expect(model.selection.agentTarget).toMatchObject({ kind: 'agent', identity: { localId: 'codex' } });
            expect(model.canSubmit).toBe(true);
        });
    });

    it.each([
        { name: 'signed out', status: 'signedOut' as const, state: 'logged_out' as const },
        { name: 'signed in', status: 'signedIn' as const, state: 'logged_in' as const },
    ])('says whether the Agent it opens on is $name on the chosen computer', async ({ status, state }) => {
        const { projection, capabilities } = createReadyMachineAgentInventoryFixture([{ agentId: 'codex', title: 'Codex' }]);
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        const withAccounts = PluginProjectionV2Schema.parse({ ...projection, agentsById: { codex: { ...projection.agentsById.codex,
            identity: { pluginId: 'happier.agent.codex', localId: 'codex' }, connectedAccounts: [{ purpose: 'primary', service }] } } });
        const answer = capabilities.results['cli.codex'];
        if (!answer?.ok) throw new Error('Expected the ready Codex answer');
        const data = { ...(answer.data as Record<string, unknown>), signIn: { status, loginSupport: 'login_terminal' },
            isLoggedIn: status === 'signedIn', authStatus: { state, checkedAt: 1 } };
        readAcpCatalog = async () => Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [] } } });
        let asked = 0;
        applyConnectedAccountCatalogSnapshot(fixtureAccountLifetime().scope, 'purposes', { status: 'ready', revision: 1, record: { key: 'purposes', value: { v: 1, bindings: [] } } }, true);
        network.setRpcAckResponder(async request => {
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                return { ok: true, result: { protocolVersion: 1, projection: withAccounts } };
            }
            if (request.method !== RPC_METHODS.CAPABILITIES_DETECT) {
                return { ok: false, error: 'Not available in fixture', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
            }
            asked += 1;
            return { ok: true, result: { ...capabilities, results: { 'cli.codex': { ...answer, data } } } };
        });
        const screen = await renderScreen(<SessionServerStartDraftRecipeEditor
            seed={{ directory: '/repo', agentTarget: { kind: 'backend', backendId: 'codex' } }}
            target={{ serverId, machineId: 'machine-1' }} accountLifetime={fixtureAccountLifetime()} onResolve={vi.fn()} />);
        try {
            await waitForHomeGovernance(() => {
                expect(asked).toBeGreaterThan(0);
                expect(screen.findByType(SessionServerStartDraftComposerBody).props.model.facts.agentTargets[0]?.machineAgent?.signIn.native?.status).toBe(status);
            });
            if (status === 'signedOut') await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('machineAgents.blockSignedOutShort'));
            else expect(screen.getTextContent()).not.toContain('machineAgents.blockSignedOutShort');
            expect(screen.findByTestId('new-session-agent-blocker.action') !== null).toBe(status === 'signedOut');
        } finally { await screen.unmount(); }
    });

    it.each([
        { name: "an encrypted person's reviewer on another person's computer brings it", encrypted: true, shared: true, then: 'use' },
        { name: 'their own choice of no account brings none', encrypted: true, shared: true, then: 'none' },
        { name: 'another Agent brings none', encrypted: true, shared: true, then: 'other-agent' },
        { name: 'their own computer reads it itself', encrypted: true, shared: false, then: 'use' },
        { name: 'a plain person keeps the general rule', encrypted: false, shared: true, then: 'use' },
    ] as const)("a Team's account shown as the default: $name", async ({ encrypted, shared, then }) => {
        const { projection, capabilities } = createReadyMachineAgentInventoryFixture([{ agentId: 'codex', title: 'Codex' }]);
        const identity = { pluginId: 'happier.agent.codex', localId: 'codex' };
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        const other = { pluginId: 'acme.recipe', localId: 'agent' };
        const withAccounts = PluginProjectionV2Schema.parse({ ...projection, agentsById: {
            codex: { ...projection.agentsById.codex, identity, connectedAccounts: [{ purpose: 'primary', service }] },
            'acme.recipe/agent': { id: 'acme.recipe/agent', identity: other, title: 'Recipe Agent',
                capabilities: { surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } },
        } });
        const direct = { source: 'team_resource', resourceId: 'team-codex', deliveryMode: 'direct', disclosedMember: { service, accountId: 'studio' } } as const;
        const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({ id: 'team-codex', teamId: 'engineering',
            displayName: teamCredentialDisplayNameFixture('Team Codex'), resourceRevision: 4, readiness: { kind: 'available' }, recoveryAction: null,
            mayBroker: true, mayReceiveDirect: true, directMaterialState: 'current', sessionUsePolicy: 'personal_allowed', providerModels: [],
            connectedServiceSelections: [direct], sourcePresentation: { kind: 'connected_service', service } });
        const purpose = { consumer: identity, purpose: 'primary' };
        const features = createRootLayoutFeaturesResponse({ features: { sessions: { folders: { enabled: true } },
            teams: { enabled: true, credentialResources: { enabled: true, externalApi: { enabled: false } } } },
            capabilities: { connectedServices: { qualifiedAccounts: { protocolVersion: 4 }, credentialDelete: { revisionGuard: false } } } });
        const colleagueMachine = createPlainSharedMachineRowFixture({ id: 'machine-1', custodianAccountId: 'colleague' });
        answerTeamAccount = (pathname, init) => pathname === '/v1/features' || pathname === '/v1/features/authenticated' ? Response.json(features)
            : encrypted && pathname === '/v1/account/encryption' ? Response.json({ mode: 'e2ee', updatedAt: 1 })
            : encrypted && pathname === '/v1/account/encryption/currentness'
                ? Response.json(createLegacyAccountEncryptionCurrentnessFixture({ secret: new Uint8Array(32).fill(7) }))
            : encrypted && pathname === '/v1/machines' ? Response.json([colleagueMachine])
            : encrypted && pathname === '/v1/machines/machine-1' ? Response.json({ machine: colleagueMachine })
            : encrypted && pathname === '/v1/machines/read-batch' ? createMachineReadBatchResponseFixture(init?.body, () => colleagueMachine)
            : encrypted && pathname === '/v2/account/settings' ? Response.json({ content: null, version: 0 })
            : pathname === '/v1/teams/list' ? Response.json({ items: [teamSummaryFixture({ id: 'engineering' })], nextCursor: null })
            : pathname === '/v1/teams/get' ? Response.json(teamSummaryFixture({ id: 'engineering', policy: teamPolicyFixture({ managedDefaults: { groups: {}, team: {
                connectedServicesByAgentTargetKey: { 'agent:happier.agent.codex/codex': [{ purpose, service, target: null, teamResource: { teamId: 'engineering', selection: direct } }] },
            } } }) }))
            : pathname === '/v1/teams/credential-resources/entitled/discover' ? Response.json({ resources: [resource], nextCursor: null, failures: [] }) : null;
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        readAcpCatalog = async () => Response.json({ status: 'absent' });
        network.setRpcAckResponder(async request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
            ? { ok: true, result: { protocolVersion: 1, projection: withAccounts } }
            : request.method === RPC_METHODS.CAPABILITIES_DETECT ? { ok: true, result: capabilities }
            : { ok: false, error: 'Not available in fixture', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });
        if (encrypted) {
            const secret = new Uint8Array(32).fill(7);
            const credentials = { token: home.token, secret: encodeBase64(secret, 'base64url') };
            await network.addHome(home.serverUrl, home.accountId, { credentials });
            await disconnectActiveServerConnection();
            await restoreConnectionToActiveServer(credentials);
            await waitForHomeGovernance(() => expect(storage.getState().accountSettingsSyncStatus.state).toBe('synced'));
        }
        applyConnectedAccountCatalogSnapshot(fixtureAccountLifetime().scope, 'purposes', { status: 'ready', revision: 1, record: { key: 'purposes', value: { v: 1, bindings: [] } } }, true);
        await act(async () => {
            const machine = storage.getState().machines['machine-1']!;
            storage.getState().applyMachines([{ ...machine, active: true, activeAt: Date.now(), isShared: shared, metadataVersion: machine.metadataVersion + 1 }], true, { sourceServerId: serverId });
        });
        const onResolve = vi.fn<(draft: SessionServerStartSpawnDraftV1 | null) => void>();
        const existingDraft = SessionServerStartSpawnDraftV1Schema.parse({ executionTarget: { serverId, machineId: 'machine-1' }, primaryTeamId: 'engineering',
            directory: { kind: 'path', path: '/repo' }, permissionMode: 'read-only', agentTarget: { kind: 'agent', identity } });
        const screen = await renderScreen(<SessionServerStartDraftRecipeEditor seed={{ existingDraft }}
            target={existingDraft.executionTarget} accountLifetime={fixtureAccountLifetime()} onResolve={onResolve} />);
        try {
            const model = () => screen.findByType(SessionServerStartDraftComposerBody).props.model;
            await waitForHomeGovernance(() => {
                expect(screen.getTextContent()).toContain('Team Codex');
                expect(model().facts.connectedServices.sessionDefaults.onTeamAccount !== undefined).toBe(encrypted && shared);
                expect(model().canSubmit).toBe(true);
            });
            if (then === 'none') await act(async () => model().changeField('connectedServices', null));
            if (then === 'other-agent') await act(async () => model().changeFields({ agentTarget: { kind: 'agent', identity: other } }));
            await flushHookEffects();
            await screen.pressByTestIdAsync('participant-recipe.use');
            const draft = onResolve.mock.calls[0]?.[0];
            if (!draft) throw new Error('Expected the settled setup');
            const goesAlong = encrypted && shared && then === 'use';
            expect(draft.connectedServices?.bindingsByServiceId['happier.agent.codex/openai-codex']).toEqual(goesAlong ? direct : undefined);
            expect(draft.teamCredentialBindings).toEqual(goesAlong ? [{ v: 1, slot: { kind: 'connected_service_purpose', purpose }, resourceId: 'team-codex',
                teamId: 'engineering', expectedResourceRevision: 4, deliveryMode: 'direct' }] : undefined);
            // What the start on that computer reads: the one account to bring, sealed for this start.
            const launch = projectDiscussionModelParticipantLaunchV1(draft);
            expect(readRestrictedSpawnTeamSelectionV1({ connectedServices: launch.connectedServices, teamCredentialBindings: launch.teamCredentialBindings,
                modelSelection: launch.modelSelection })?.map(({ direct: grant }) => grant?.credential)).toEqual(goesAlong
                ? [{ kind: 'teamCredential', teamId: 'engineering', resourceId: 'team-codex', resourceRevision: 4 }] : []);
        } finally { await screen.unmount(); }
    });

    it.each([false, true])('keeps the name and Custom agent setup after a refused Preset save, then selects the acknowledged Preset (with a tool list no Preset keeps: %s)', async toolList => {
        refuseFirstPresetWrite = true;
        const { allowedTools, unlistedTools, ...presetable } = recipe();
        const draft = toolList ? { ...presetable, allowedTools, unlistedTools } : presetable;
        const accountLifetime = fixtureAccountLifetime();
        const onResolve = vi.fn();
        const accountScope = { accountLifetime };
        const screen = await renderScreen(<SessionServerStartDraftRecipeEditor seed={{ existingDraft: draft }}
            target={draft.executionTarget} {...accountScope} onResolve={onResolve} />);
        const save = 'participant-recipe.use';
        const saveButton = () => screen.findAllByType(RoundButton).find(button => button.props.testID === save);
        const refusalCode = () => screen.findAllByType(AttentionBanner)
            .find(card => card.props.testID === 'participant-recipe-preset-refusal')?.props.details?.[0];
        await waitForHomeGovernance(() => expect(saveButton()?.props.disabled).toBe(false));
        expect(saveButton()?.props.title).toBe('crews.useHere');
        await screen.pressByTestIdAsync('participant-recipe.keep');
        await act(async () => screen.changeTextByTestId('participant-recipe.name', 'Release checks'));
        expect(screen.findByTestId('participant-recipe.name')?.props.value).toBe('Release checks');
        expect(saveButton()?.props.disabled).toBe(false);
        const beforeSave = network.httpRequests.length;
        vi.mocked(Modal.alert).mockClear();
        vi.mocked(Modal.confirm).mockClear();
        await screen.pressByTestIdAsync(save);
        const saveOutcome = () => ({
            writes: profileRequests.length,
            refusal: refusalCode(),
            draftInvalid: screen.findByType(SessionServerStartDraftComposerBody).props.model.error,
            alerts: vi.mocked(Modal.alert).mock.calls.map(([, message]) => message),
            confirmationRequests: vi.mocked(Modal.confirm).mock.calls.length,
            routes: [...new Set(network.httpRequests.slice(beforeSave)
                .map(request => `${request.method} ${new URL(request.url).pathname}`))],
        });
        await waitForHomeGovernance(() => expect(saveOutcome()).toMatchObject({
            writes: 1, refusal: 'profile_revision_conflict', draftInvalid: false, alerts: [], routes: expect.any(Array),
            confirmationRequests: expect.any(Number),
        }));
        expect(screen.findByTestId('participant-recipe.name')?.props.value).toBe('Release checks');
        expect(onResolve).not.toHaveBeenCalled();
        await waitForHomeGovernance(() => expect(saveButton()?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync(save);
        await waitForHomeGovernance(() => expect(onResolve).toHaveBeenCalledTimes(1));
        expect(profileRequests).toHaveLength(2);
        const written = profileRequests[1]!;
        expect(written.content).toMatchObject({ t: 'plain', v: { definition: { kind: 'inline', profile: {
            name: 'Release checks',
            defaultPermissionModeByTargetKey: { 'agent:happier.agent.claude/claude': 'read-only' },
            capabilitySelection: draft.capabilitySelection,
        } } } });
        expect(onResolve).toHaveBeenCalledWith(expect.objectContaining({
            profileId: written.id, directory: draft.directory, permissionMode: draft.permissionMode,
            capabilitySelection: draft.capabilitySelection,
        }), toolList ? undefined : { presetId: written.id, presetName: 'Release checks' });
        await screen.unmount();
    });

    it('shows a saved Team recipe model and carries a replacement binding out of the chooser', async () => {
        const teamBinding = { v: 1 as const, slot: { kind: 'provider_model' as const },
            teamId: 'team-a', resourceId: 'resource-a', expectedResourceRevision: 2, deliveryMode: 'brokered' as const,
            providerModelSelection: { agentTargetKey: 'agent:happier.agent.claude/claude', modelId: 'team-recipe-model' } };
        const draft = { ...recipe(true), teamCredentialBindings: [teamBinding] };
        const { screen, submit } = await mount(draft);
        try {
            await waitForHomeGovernance(() => {
                expect(screen.findAllByType(SessionAuthoringControls)[0]?.props.values.teamCredentialBindings).toEqual([teamBinding]);
            });
            const replacement = { ...teamBinding, resourceId: 'resource-b',
                providerModelSelection: { ...teamBinding.providerModelSelection, modelId: 'team-recipe-model-b' } };
            await act(async () => {
                screen.findAllByType(SessionAuthoringControls)[0]!.props.onChangeFields({
                    modelSelection: null, teamCredentialBindings: [replacement],
                });
            });
            expect(await submit()).toMatchObject({ teamCredentialBindings: [replacement],
                configuration: { model: { value: replacement.providerModelSelection.modelId },
                    providerSessionResume: draft.configuration?.providerSessionResume } });
        } finally { await screen.unmount(); }
    });

    it('keeps Account section placement before a Machine is selected and after same-Home placement changes', async () => {
        const draft = recipe();
        const initialProps: Pick<Parameters<typeof useNewSessionOrganizationPlacement>[0], 'executionTarget' | 'directory'> = {
            executionTarget: null, directory: '',
        };
        const hook = await renderHook((props: typeof initialProps) => useNewSessionOrganizationPlacement({
            serverId,
            ...props,
            initialPlacement: draft.organizationPlacement,
        }), { initialProps });

        await waitForHomeGovernance(() => {
            expect(hook.getCurrent().folderTargets.find(target => target.folderId === 'intake')).toMatchObject({ depth: 1 });
            expect(hook.getCurrent().valid).toBe(true);
        });
        expect(hook.getCurrent().placement).toEqual(draft.organizationPlacement);
        expect(hook.getCurrent().selectedSectionAddress).toEqual({ serverId, sectionId: 'intake' });

        await hook.rerender({ executionTarget: { serverId, machineId: 'machine-2' }, directory: '/another-project' });
        expect(hook.getCurrent().placement).toEqual(draft.organizationPlacement);
        expect(hook.getCurrent().valid).toBe(true);
        await hook.unmount();
    });

    it('does not bind a retained placement to another Account during same-Home hydration', async () => {
        const draft = recipe();
        const hook = await renderHook(() => useNewSessionOrganizationPlacement({
            serverId,
            executionTarget: null,
            directory: '',
            initialPlacement: draft.organizationPlacement,
            initialPlacementScope: { serverId, accountId: 'retired-account' },
        }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().folderTargets.some(target => target.folderId === 'intake')).toBe(true));
        expect(hook.getCurrent().placement).toEqual(draft.organizationPlacement);
        expect(hook.getCurrent().valid).toBe(false);
        expect(hook.getCurrent().sectionSelectionValid).toBe(false);
        expect(hook.getCurrent().sections.some(section => section.address.serverId === serverId
            && section.address.sectionId === 'intake')).toBe(true);

        await act(async () => { hook.getCurrent().setSectionAddress({ serverId: otherServerId, sectionId: 'intake' }); });
        expect(hook.getCurrent().placement).toEqual(draft.organizationPlacement);
        expect(hook.getCurrent().selectedSectionAddress).toEqual({ serverId, sectionId: 'intake' });
        expect(hook.getCurrent().valid).toBe(false);

        await act(async () => { hook.getCurrent().setSectionAddress({ serverId, sectionId: 'intake' }); });
        expect(hook.getCurrent().placement).toEqual({ folderId: 'intake', tagIds: [] });
        expect(hook.getCurrent().valid).toBe(true);
        expect(hook.getCurrent().sectionSelectionValid).toBe(true);
        await hook.unmount();
    });

    it.each([
        { name: 'canonical Home', aliasHost: false, aliasRecipe: false, fresh: false, managed: false, previous: null },
        { name: 'saved recipe Home alias', aliasHost: false, aliasRecipe: true, fresh: false, managed: false, previous: null },
        { name: 'mounted and saved Home aliases', aliasHost: true, aliasRecipe: true, fresh: false, managed: false, previous: null },
        { name: 'fresh connected Codex recipe without a launch profile', aliasHost: false, aliasRecipe: false, fresh: true, managed: false, previous: null },
        { name: 'fresh managed directory seed', aliasHost: false, aliasRecipe: false, fresh: true, managed: true, previous: null },
        { name: 'prior Agent and model for a fresh checkout', aliasHost: false, aliasRecipe: false, fresh: true, managed: false, previous: 'same-home' },
        { name: 'prior Agent and model from another Home', aliasHost: false, aliasRecipe: false, fresh: true, managed: false, previous: 'other-home' },
    ])('composes a mounted external plugin recipe with $name and all authoring controls', async ({ aliasHost, aliasRecipe, fresh, managed, previous }) => {
        const previousAgentChoice = {
            serverId: previous === 'other-home' ? otherServerId : serverAlias,
            agentTarget: { kind: 'agent', identity: { pluginId: 'acme.recipe', localId: 'agent' } },
            modelSelection: { v: 1, updatedAt: 12, ref: {
                agentTargetKey: 'agent:acme.recipe/agent', providerConnectionId: null, modelId: 'chosen-model',
            } },
        };
        if (previous) {
            await act(async () => storage.setState(state => ({ ...state, authoringMemory: { ...state.authoringMemory,
                recentMachinePaths: [{ machineId: 'machine-1', path: '/different-checkout' }] } })));
        }
        const draft = recipe();
        const requestedDraft = aliasRecipe
            ? { ...draft, executionTarget: { ...draft.executionTarget, serverId: serverAlias } }
            : draft;
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Missing Home lifetime');
        const requestSurface: PluginUiSurfaceContextV1 = {
            pluginId: 'example.recipe', contributionId: 'settings', surfaceId: 'recipe-settings',
            placement: 'appSurface', platform: 'ios', channel: 'internal', resourceScope: [], diagnostics: [],
        };
        const selector = createPluginActionInputSelectionHostApiHandler({
            host: { machineId: 'machine-1', serverId: aliasHost ? serverAlias : serverId,
                targetPluginId: requestSurface.pluginId, accountLifetime: lifetime },
            isCurrent: lifetime.isCurrent,
        });
        const host = createPluginSurfaceHostApi({ surfaceContext: requestSurface, handlers: { selectActionInput: selector } });
        const surface = createPluginSurfaceContextFixture({ platform: 'ios', target: { kind: 'app' },
            accountEncryptionMode: 'plain', targetedContributions: undefined, mount: { kind: 'destination',
                destination: { pluginId: requestSurface.pluginId, localId: 'settings' }, container: 'appPage' } });
        const request = { hostAction: { action: 'session.spawn_new', projection: 'serverStartDraft' },
            draft: PluginUiJsonObjectV1Schema.parse({ ...(previous
                ? { previousAgentChoice, ...(previous === 'other-home' ? { agentId: 'codex' } : {}) }
                : fresh
                ? { ...(managed ? { directoryIntent: { kind: 'managed' } } : { directory: '/tmp' }), agentId: 'codex', permissionMode: 'default' }
                : { existingDraft: requestedDraft }),
                candidates: [{ projectKey: { id: 'project-intake' }, serverId: aliasRecipe ? serverAlias : serverId,
                    machineId: 'machine-1', rootPath: '/repo', reachable: true, worktrees: [] }] }) } as const;
        // Removing the real host registration must refuse before any dialog opens.
        vi.mocked(Modal.show).mockClear();
        const unwiredHost = createPluginSurfaceHostApi({ surfaceContext: requestSurface });
        const unwired = createCanonicalPluginReactNativeHostApiAdapter({ surface, requestSurface,
            handleRequest: unwiredHost.handleRequest, installedMethods: unwiredHost.installedMethods });
        try {
            await expect(unwired.api.selectActionInput(request)).rejects.toMatchObject({ code: 'unsupported_method' });
            expect(Modal.show).not.toHaveBeenCalled();
        } finally { unwired.dispose(); }
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface,
            requestSurface, handleRequest: host.handleRequest, installedMethods: host.installedMethods,
        });
        let selection: ReturnType<PluginUiHostApi['selectActionInput']> | undefined;
        let earlySettlement: unknown = null;
        const plugin = await renderScreen(<RecipeRequestingPlugin api={adapter.api} request={() => {
            selection = adapter.api.selectActionInput(request);
            void selection.then(value => { earlySettlement = value; }, error => { earlySettlement = error; });
        }} />);
        try {
            vi.mocked(Modal.show).mockClear();
            await act(async () => { plugin.findByType(RoundButton).props.onPress(); });
            await waitForHomeGovernance(() => expect(vi.mocked(Modal.show).mock.calls.length > 0 || earlySettlement !== null).toBe(true));
            expect(earlySettlement).toBeNull();
            expect(Modal.show).toHaveBeenCalledTimes(1);
            const config = vi.mocked(Modal.show).mock.calls[0]![0];
            expect(config.component).toBe(SessionServerStartDraftComposerModal);
            expect(config.props?.target).toEqual({ serverId, machineId: 'machine-1' });
            // Modal.show is the actual UI presentation boundary; its selected component and props are mounted unchanged.
            const chrome: { current: CustomModalChromeConfig | null } = { current: null };
            const dialog = await renderScreen(React.createElement(config.component, { ...config.props, onClose: () => {},
                setChrome: (value: CustomModalChromeConfig) => { chrome.current = value; } }));
            try {
                await dialog.pressByTestIdAsync('server-start-draft-tools-header');
                await waitForHomeGovernance(() => expect(dialog.findAllByType(SessionAuthoringControls).length,
                    dialog.getTextContent()).toBe(2));
                const facts = dialog.findAllByType(SessionAuthoringControls)[0]!.props.facts;
                expect(facts.agentPickerContext).toMatchObject({ serverId, machineId: 'machine-1' });
                expect(facts.agentTargets).toEqual(expect.arrayContaining([expect.objectContaining({
                    label: 'Recipe Agent', target: { kind: 'agent', identity: { pluginId: 'acme.recipe', localId: 'agent' } },
                })]));
                const fields = dialog.findAllByType(SessionAuthoringControls).flatMap(node => node.props.fields);
                expect(fields).toEqual(expect.arrayContaining(['modelSelection', 'sessionConfigOptionOverrides', 'allowedTools', 'unlistedTools']));
                for (const field of ['agentTarget', 'allowedTools', 'unlistedTools']) {
                    expect(dialog.findHostByTestId(`server-start-draft-control-${field}-row`)).not.toBeNull();
                }
                if (!fresh) expect(dialog.findByTestId('server-start-draft-folder')).not.toBeNull();
                await dialog.pressByTestIdAsync('agent-input-path-chip');
                const picker = dialog.findByType(NewSessionPathSelectionContent);
                expect(picker.props.machineBrowse).toEqual({ enabled: true, machineId: 'machine-1', serverId });
                expect(picker.props.selectedPath).toBe(previous ? '/different-checkout' : managed ? '' : fresh ? '/tmp' : '/repo');
                expect(picker.props.noFolderOption?.selected).toBe(managed);
                if (fresh && !previous) {
                    await act(async () => {
                        dialog.findAllByType(SessionAuthoringControls)[0]!.props.onChangeFields({
                            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                            modelSelection: { v: 1, updatedAt: 12, ref: {
                                agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'gpt-6.1-sol',
                            } },
                            sessionConfigOptionOverrides: { v: 1, updatedAt: 12, overrides: {
                                reasoning_effort: { value: 'low', updatedAt: 12 },
                            } },
                            connectedServices: { v: 2, bindingsByServiceId: {
                                'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: '97bd5614-8970-4068-87f2-1447de69d604' },
                            } },
                        });
                    });
                }
                if (chrome.current?.kind !== 'card') throw new Error('Missing composer card');
                const footer = await renderScreen(<>{chrome.current.footer}</>);
                try {
                    const submit = footer.findAllByType(RoundButton).find(node => node.props.title === 'common.continue')!;
                    expect(submit.props.disabled).toBe(false);
                    await act(async () => { submit.props.onPress(); });
                } finally { await footer.unmount(); }
                if (previous) {
                    const settled = await selection;
                    expect(settled).toMatchObject({ kind: 'serverStartDraft', draft: {
                        executionTarget: { serverId, machineId: 'machine-1' },
                        directory: { kind: 'path', path: '/different-checkout' },
                        agentTarget: previous === 'same-home' ? previousAgentChoice.agentTarget
                            : { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                    } });
                    if (!settled || settled.kind !== 'serverStartDraft') throw new Error('Missing recipe settlement');
                    if (previous === 'same-home') {
                        expect(settled.draft.modelSelection).toEqual(previousAgentChoice.modelSelection);
                    } else {
                        expect(settled.draft).not.toHaveProperty('modelSelection');
                    }
                } else if (fresh) {
                    const settled = await selection;
                    expect(settled).toMatchObject({ kind: 'serverStartDraft', draft: {
                        executionTarget: { serverId, machineId: 'machine-1' },
                        directory: managed ? { kind: 'managed' } : { kind: 'path', path: '/tmp' },
                        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                        modelSelection: { ref: { modelId: 'gpt-6.1-sol' } },
                        configuration: { options: { reasoning_effort: { value: 'low' } } },
                        connectedServices: { bindingsByServiceId: {
                            'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: '97bd5614-8970-4068-87f2-1447de69d604' },
                        } },
                    } });
                    if (!settled || settled.kind !== 'serverStartDraft') throw new Error('Missing recipe settlement');
                    expect(settled.draft).not.toHaveProperty('profileId');
                    expect(PluginUiJsonObjectV1Schema.safeParse(settled.draft).success).toBe(true);
                    expect(SessionServerStartSpawnDraftV1Schema.safeParse(settled.draft).success).toBe(true);
                } else {
                    await expect(selection).resolves.toEqual({ kind: 'serverStartDraft', draft });
                }
            } finally { await dialog.unmount(); }
        } finally { adapter.dispose(); await plugin.unmount(); }
    });

    it.each([false, true])('opens the ordinary draft through its mounted Triage owner (owner retired=%s)', async (retireOwner) => {
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Missing Home lifetime');
        const requestSurface: PluginUiSurfaceContextV1 = {
            pluginId: 'happier.triage', contributionId: 'list', surfaceId: 'triage-list',
            placement: 'appSurface', platform: 'ios', channel: 'internal', resourceScope: [], diagnostics: [],
        };
        const comparison = { kind: 'pullRequest', locator: { providerId: 'forge', repository: 'example/repository',
            number: 17, baseOid: 'a'.repeat(40), headOid: 'b'.repeat(40) } } as const;
        const entryRef = { source: { pluginId: 'example.forge', localId: 'pull-requests' },
            kindId: 'pull-request', collisionScope: 'example/repository', entryId: '17' };
        const request = {
            action: { actionId: 'walk-comparison', label: 'Walk through', enabled: true, appliesTo: ['pullRequest'],
                profileId: null, workspaceMode: 'reference_only',
                target: { kind: 'agent', promptInvocationId: null, delivery: 'compose' } },
            entryRef, sourceInstance: { source: entryRef.source, sourceInstanceId: '11111111-1111-4111-8111-111111111111' },
            display: { locator: { v: 1, webUrl: 'https://example.test/pull/17' }, scopeLabel: 'example/repository' },
            presentation: buildTriageEntryAttachmentPresentation({ entryRef, title: 'Repair the parser', scopeLabel: 'example/repository' }),
            comparisonDestination: { kind: 'scmReview', comparison, view: 'walkthrough' },
        } satisfies TriageEntrySessionStartRequestV1;
        const starts: TriageStartEntrySessionInputV1[] = [];
        const opens: unknown[] = [];
        const selections: PluginUiJsonValueV1[] = [];
        const navigations: Parameters<NonNullable<SessionAuthoringPresentation['navigateToNewSession']>>[0][] = [];
        const outcomes: Awaited<ReturnType<typeof openOrdinaryNewSessionSeed>>[] = [];
        const selector = createPluginActionInputSelectionHostApiHandler({
            host: { machineId: 'machine-1', serverId, targetPluginId: requestSurface.pluginId, accountLifetime: lifetime },
            isCurrent: lifetime.isCurrent,
        });
        const executeAction: PluginSurfaceHostApiMethodHandler = async (envelope): Promise<PluginUiJsonValueV1> => {
            const action = PluginUiExecuteActionRequestV1Schema.parse(envelope.payload);
            if (action.action === 'projects.list') return { items: [], truncated: false };
            if (action.action === TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1) {
                starts.push(TriageStartEntrySessionInputV1Schema.parse(action.input));
                return { v: 1, type: 'linked', sessionId: 'recipe-session', disposition: 'created',
                    delivery: 'none', finalOpen: 'deferred' } satisfies TriageStartEntrySessionResultV1;
            }
            if (action.action === 'session.open') { opens.push(action.input); return null; }
            throw new Error(`Unexpected Action: ${String(action.action)}`);
        };
        const openNewSession = createPluginOpenNewSessionHostApiHandler({
            pluginId: requestSurface.pluginId, contributionLocalId: requestSurface.contributionId,
            accountLifetime: lifetime, isCurrent: lifetime.isCurrent,
            executeSelectedOperation: executeAction,
            openNewSession: async params => {
                // Retire the asking surface at the navigation boundary, before
                // the real producer admits the seed or writes a draft.
                if (retireOwner) await plugin.unmount();
                const outcome = await openOrdinaryNewSessionSeed({ ...params, presentation: {
                    navigateToNewSession: entry => { navigations.push(entry); },
                } });
                outcomes.push(outcome);
                return outcome;
            },
        });
        const host = createPluginSurfaceHostApi({ surfaceContext: requestSurface, handlers: {
            selectActionInput: async (envelope, options) => {
                const outcome = await selector(envelope, options);
                if (outcome !== undefined) selections.push(outcome);
                return outcome;
            },
            executeAction,
            openNewSession,
        } });
        const surface = createPluginSurfaceContextFixture({ platform: 'ios', target: { kind: 'app' },
            accountEncryptionMode: 'plain', targetedContributions: undefined, mount: { kind: 'destination',
                destination: { pluginId: requestSurface.pluginId, localId: 'list' }, container: 'appPage' } });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface, requestSurface,
            handleRequest: host.handleRequest, installedMethods: host.installedMethods });
        let phase: TriageEntrySessionStartPhaseV1 = { kind: 'idle' };
        const observe = (next: TriageEntrySessionStartPhaseV1) => { phase = next; };
        const plugin = await renderScreen(<HappierUiEnvironmentProvider environment={projectHappierUiEnvironment(surface)}><PluginHostApiProvider hostApi={adapter.api}>
            <TriageRecipeRequestingPlugin request={request} observe={observe} />
        </PluginHostApiProvider></HappierUiEnvironmentProvider>);
        try {
            vi.mocked(Modal.show).mockClear();
            vi.mocked(Modal.hide).mockClear();
            await act(async () => { plugin.findByType(RoundButton).props.onPress(); });
            await waitForHomeGovernance(() => expect(outcomes).toHaveLength(1));
            await flushHookEffects();
            expect(selections).toEqual([]);
            expect(Modal.show).not.toHaveBeenCalled();
            expect(starts).toEqual([]);
            expect(opens).toEqual([]);
            if (retireOwner) {
                expect(outcomes).toEqual([{ kind: 'unavailable', reason: 'aborted' }]);
                expect(navigations).toEqual([]);
                return;
            }
            expect(outcomes[0]?.kind).toBe('opened');
            expect(navigations).toHaveLength(1);
            const retained = readNewSessionDraftFromRepository({ scope: lifetime.scope, draftId: navigations[0]!.draftId });
            expect(retained).toMatchObject({
                composerAttachmentSeeds: [expect.objectContaining({ pluginId: requestSurface.pluginId, attachmentLocalId: 'entry' })],
                postCreateAction: { pluginId: requestSurface.pluginId, contributionLocalId: requestSurface.contributionId,
                    authoringScope: lifetime.scope, intent: { input: { entryRef } } },
            });
            expect(phase).toEqual({ kind: 'idle' });
        } finally {
            adapter.dispose();
            await plugin.unmount();
            resetSessionDraftRepositoryForTests();
        }
    });

    it.each(['custom:removed', null, undefined] as const)('preserves the inherited approval profile %s through the mounted configured recipe', async approvalProfileId => {
        const draft = SessionServerStartSpawnDraftV1Schema.parse({ ...recipe(),
            ...(approvalProfileId !== undefined ? { approvalProfileId } : {}),
        });
        const mounted = await mount(draft);
        try {
            await waitForHomeGovernance(() => expect(mounted.screen.findAllByType(DropdownMenu).some(node =>
                node.props.testID === 'server-start-draft-control-approvalProfileId')).toBe(true));
            const picker = mounted.screen.findAllByType(DropdownMenu).find(node =>
                node.props.testID === 'server-start-draft-control-approvalProfileId')!;
            const items: DropdownMenuProps['items'] = picker.props.items;
            expect(picker.props.selectedId).toBe(approvalProfileId === undefined ? APPROVAL_PROFILE_INHERIT_OPTION_ID
                : approvalProfileId === null ? APPROVAL_PROFILE_ACCOUNT_OPTION_ID : approvalProfileId);
            if (approvalProfileId === undefined || approvalProfileId === null) {
                expect(items?.find(item => item.id === picker.props.selectedId)?.title).toBe(
                    approvalProfileId === undefined ? 'common.default' : 'workflows.triggers.guided.profile.applies.yourSettings',
                );
            }
            if (approvalProfileId === 'custom:removed') {
                await waitForHomeGovernance(() => expect(mounted.screen.tree.root.findAllByProps({
                    testID: 'server-start-draft-control-approvalProfileId-missing',
                }).length).toBeGreaterThan(0));
            } else {
                expect(mounted.screen.tree.root.findAllByProps({
                    testID: 'server-start-draft-control-approvalProfileId-missing',
                })).toHaveLength(0);
            }
            expect(await mounted.submit()).toEqual(draft);
        } finally { await mounted.screen.unmount(); }
    });

    it('retains section, configuration and tool policy through save/reopen and refuses foreign same-id substitution', async () => {
        const draft = recipe();
        const mounted = await mount(draft);
        await waitForHomeGovernance(() => expect(mounted.screen.findAllByType(AgentInputSelectionListPopover).some(node => {
            const rootStep: AgentInputSelectionListPopoverProps['rootStep'] = node.props.rootStep;
            return rootStep.sections.some(section => section.kind === 'static' && section.options.some(item => item.id === 'intake'));
        })).toBe(true));
        expect(await mounted.submit()).toEqual(draft);
        await mounted.screen.unmount();
        const changed = await mount(draft);
        await chooseRecipeFolder(changed.screen, '/elsewhere ');
        expect(await changed.submit()).toEqual({ ...draft, directory: { kind: 'path', path: '/elsewhere' } });
        await changed.screen.unmount();
        for (const existing of [false, true]) {
            const configurationDraft = recipe(existing);
            const editing = await mount(configurationDraft);
            await waitForHomeGovernance(() => expect(editing.screen.findAllByType(SessionAuthoringControls).length).toBeGreaterThan(0));
            await act(async () => { editing.screen.findAllByType(SessionAuthoringControls)[0]!.props.onChangeField(
                'sessionConfigOptionOverrides', { v: 1, updatedAt: 12, overrides: { reasoning: { value: 'high', updatedAt: 12 } } },
            ); });
            const emitted = await editing.submit();
            expect(emitted.configuration?.options).toEqual({ reasoning: { value: 'high', updatedAtMs: 12 } });
            if (existing) expect(emitted.configuration?.providerSessionResume).toEqual(configurationDraft.configuration?.providerSessionResume);
            await editing.screen.unmount();
            const reopened = await mount(emitted);
            await waitForHomeGovernance(() => expect(reopened.screen.findAllByType(SessionAuthoringControls).length).toBeGreaterThan(0));
            expect(reopened.screen.findAllByType(SessionAuthoringControls)[0]!.props.values.sessionConfigOptionOverrides.overrides.reasoning.value).toBe('high');
            expect(await reopened.submit()).toEqual(emitted);
            await reopened.screen.unmount();
        }

        storage.getState().applyMachines([createMachineFixture({ id: 'machine-1', active: true, activeAt: Date.now() })], true, { sourceServerId: otherServerId });
        storage.getState().upsertSessionOrganizationFolderOptimistic(otherServerId, {
            folderId: 'intake', folderKey: 'foreign-intake', parentFolderId: null, parentFolderKey: null,
            sortKey: null, archivedAt: null, createdAt: 1, updatedAt: 1,
            display: { t: 'plain', v: { name: 'Other Account intake' } },
            displayState: { status: 'available', value: { name: 'Other Account intake' } },
        });
        const otherHome = await mount(draft, { serverId: otherServerId, machineId: 'machine-1' });
        await waitForHomeGovernance(() => expect(otherHome.screen.findAllByType(SessionAuthoringControls).length).toBeGreaterThan(0));
        await waitForHomeGovernance(() => expect(otherHome.screen.findAllByType(AgentInputSelectionListPopover).some(node => {
            const rootStep: AgentInputSelectionListPopoverProps['rootStep'] = node.props.rootStep;
            return rootStep.sections.some(section => section.kind === 'static' && section.options.some(item => item.id === 'intake'));
        })).toBe(true));
        expect(otherHome.submitButton().props.disabled).toBe(true);
        await act(async () => {
            otherHome.screen.findAllByType(AgentInputSelectionListPopover).find(node => node.props.testID === 'server-start-draft-folder-options')!.props.onSelect('root');
        });
        expect((await otherHome.submit()).organizationPlacement).toEqual({ folderId: null, tagIds: [] });
        await otherHome.screen.unmount();
    });

    it.each(['cold', 'retired folders gate', 'legacy workspace'] as const)(
        'roundtrips an unchanged managed recipe when its Folder projection is %s', async (projectionState) => {
            const draft = SessionServerStartSpawnDraftV1Schema.parse({
                ...recipe(), directory: { kind: 'managed' },
            });
            if (projectionState === 'cold') storage.getState().clearSessionOrganizationForServer(serverId);
            if (projectionState === 'retired folders gate') {
                foldersEnabled = false;
                storage.getState().applySettingsLocal({ featureToggles: { 'sessions.folders': false } });
            }
            // A no-invoke recipe retains its authored placement. Retired workspace
            // eligibility and Folder opt-in cannot narrow the Account's choices.
            const mounted = await mount(draft);
            const emitted = await mounted.submit();
            expect(emitted).toEqual(draft);
            // The retained Folder stays in view and never reads as the workspace root.
            const trigger = mounted.screen.findAllByType(Item)
                .find(node => node.props.testID === 'server-start-draft-folder')?.props;
            if (projectionState === 'cold') {
                expect(trigger?.detail).toBe('common.unavailable');
                expect(trigger?.subtitle).toBe('newSession.recipeComposerFolderRetained');
            } else {
                expect(trigger?.detail).toContain('Intake');
            }
            await mounted.screen.unmount();
            const reopened = await mount(emitted);
            expect(await reopened.submit()).toEqual(draft);
            await reopened.screen.unmount();
        },
    );

    it.each(['fields', 'chips'] as const)('saves and reopens No folder through the %s presentation', async (presentation) => {
        const draft = recipe();
        async function open(savedDraft: SessionServerStartSpawnDraftV1) {
            if (presentation === 'fields') return await mount(savedDraft);
            const onResolve = vi.fn<(value: SessionServerStartSpawnDraftV1 | null) => void>();
            const screen = await renderScreen(<SessionServerStartDraftRecipeEditor
                seed={{ existingDraft: savedDraft }} target={savedDraft.executionTarget}
                accountLifetime={fixtureAccountLifetime()} onResolve={onResolve} />);
            return { screen, submit: async () => {
                await waitForHomeGovernance(() => expect(
                    screen.findByTestId('participant-recipe.use')?.props.disabled,
                ).toBe(false));
                await screen.pressByTestIdAsync('participant-recipe.use');
                expect(onResolve).toHaveBeenCalledOnce();
                return SessionServerStartSpawnDraftV1Schema.parse(onResolve.mock.calls[0]![0]);
            } };
        }
        const updateHome = async (homeDir: string) => {
            await act(async () => {
                const machine = storage.getState().machines['machine-1']!;
                storage.getState().applyMachines([{
                    ...machine, metadata: { ...machine.metadata!, homeDir }, metadataVersion: machine.metadataVersion + 1,
                }], true, { sourceServerId: serverId });
            });
        };
        await updateHome('');
        const editing = await open(draft);
        await waitForHomeGovernance(() => expect(editing.screen.findByTestId('agent-input-path-chip')).not.toBeNull());
        await editing.screen.pressByTestIdAsync('agent-input-path-chip');
        await editing.screen.pressByTestIdAsync('path-selection-list:path-root:option:no-folder');
        await updateHome('/home/late');
        await waitForHomeGovernance(() => expect(editing.screen.findByType(SessionServerStartDraftComposerBody)
            .props.model.machine.metadata.homeDir).toBe('/home/late'));
        const saved = await editing.submit();
        expect(saved.directory).toEqual({ kind: 'managed' });
        await editing.screen.unmount();

        const reopened = await open(saved);
        await waitForHomeGovernance(() => expect(reopened.screen.findByTestId('agent-input-path-chip')).not.toBeNull());
        await reopened.screen.pressByTestIdAsync('agent-input-path-chip');
        const picker = reopened.screen.findByType(NewSessionPathSelectionContent);
        expect(picker.props.noFolderOption?.selected).toBe(true);
        expect(picker.props.selectedPath).toBe('');
        await act(async () => { picker.props.onChangeSelectedPath('/elsewhere'); picker.props.onSubmitSelectedPath('/elsewhere'); });
        expect((await reopened.submit()).directory).toEqual({ kind: 'path', path: '/elsewhere' });
        await reopened.screen.unmount();
    });

    it('applies explicit Folder removal and directory changes to a managed recipe', async () => {
        const draft = SessionServerStartSpawnDraftV1Schema.parse({ ...recipe(), directory: { kind: 'managed' } });
        const editingFolder = await mount(draft);
        await waitForHomeGovernance(() => expect(editingFolder.screen.findAllByType(SessionAuthoringControls).length).toBeGreaterThan(0));
        // The same tree as New Session's: a search covers all of it and says where each match sits.
        const folderStep = editingFolder.screen.findAllByType(AgentInputSelectionListPopover)
            .find(node => node.props.testID === 'server-start-draft-folder-options')!.props.rootStep as SelectionListStep;
        const folderMatches = folderStep.sections.flatMap(section => section.kind === 'static' ? section.searchOptions ?? [] : []);
        expect(folderStep.searchAcrossSections).toBe(true);
        expect(folderMatches.find(match => match.id === 'intake')).toMatchObject({ label: 'Intake', titleQualifier: 'Delivery' });
        await act(async () => {
            editingFolder.screen.findAllByType(AgentInputSelectionListPopover).find(node => node.props.testID === 'server-start-draft-folder-options')!.props.onSelect('root');
        });
        expect(await editingFolder.submit()).toEqual({ ...draft, organizationPlacement: { folderId: null, tagIds: ['mail'] } });
        await editingFolder.screen.unmount();

        const editingDirectory = await mount(draft);
        await chooseRecipeFolder(editingDirectory.screen, '/elsewhere');
        expect(await editingDirectory.submit()).toEqual({
            ...draft, directory: { kind: 'path', path: '/elsewhere' },
        });
        await editingDirectory.screen.unmount();
    });
});
