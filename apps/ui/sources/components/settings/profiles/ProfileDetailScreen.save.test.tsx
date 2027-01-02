import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { z } from 'zod/mini';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createDeferred, invokeTestInstanceHandler, renderScreen, teamCapabilitiesFixture, teamSummaryFixture } from '@/dev/testkit';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createArtifactListHttpResponse, createArtifactStoreBoundary, createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow, type ArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createLockedArtifactHttpHandler } from '@/dev/testkit/harness/lockedArtifactBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import {
    createMachineFixture, createMachineMetadataFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture,
} from '@/dev/testkit/fixtures/machineFixtures';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { prepareLegacyProfileRecordsV1 } from '@happier-dev/protocol/profiles/read';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { projectOrganizationPolicyMachineSummaryV1 } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { parseOrganizationPolicyV1 } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { ProfileRowMutationV1Schema, ProfileRowReadWithTransferV1Schema, PROFILE_ROWS_ROUTE_V1, PROFILE_RECORD_READ_ROUTE_V1, PROFILE_RECORDS_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { CREW_CREATE_ACTION_ID_V1, CrewActionOutputSchemasV1 } from '@happier-dev/protocol/sessions';
import { listBuiltInSessionPresets } from '@happier-dev/protocol/profiles/visibilityV1';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import type { AlertButton } from '@/modal/types';
import { chooseDropdownMenuItem } from '@/dev/testkit/harness/dropdownMenuHarness';
import { HeaderHeightContext } from 'expo-router/build/react-navigation/elements/index';
import type { ProfileRecordV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { t } from '@/text';
import { portableSetupOmissionLabel } from '@/components/profiles/portableSetupOmissionLabel';
import { SessionInitialTriggerV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { formatTriggerSetSummary } from '@/components/workflows/triggers/formatTriggerSummary';
import { Modal } from '@/modal';
import { getPermissionModeLabel } from '@/sync/domains/permissions/permissionModeOptions';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { buildLaunchProfileArtifactHeaderV1 } from '@happier-dev/protocol/launchProfiles/launchProfileArtifactV1';
import { ArtifactOwnerV1Schema } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { CREW_ARTIFACT_KIND_V1, LAUNCH_PROFILE_ARTIFACT_KIND_V1, ROLE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), dismissTo: vi.fn(), back: vi.fn(), dispatch: vi.fn(), dirty: false,
    beforeRemove: null as ((event: { data: { action: unknown } }) => void) | null,
    composerOnStack: true,
}));
const alerts = vi.hoisted(() => vi.fn<(title: string, message?: string, buttons?: AlertButton[]) => void>());
const routeParams = vi.hoisted(() => ({ agentType: 'claude', cloneFromProfileId: undefined as string | undefined,
    newProfile: undefined as Record<string, string> | undefined,
}));
// Platform navigation, native styling and modal presentation are external boundaries.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => ({ width: 1440, height: 1000, scale: 1, fontScale: 1 }),
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    params: (): Record<string, string | undefined> => {
        const { newProfile, ...params } = routeParams;
        return newProfile ?? params;
    },
    router: { push: navigation.push, replace: navigation.replace, dismissTo: navigation.dismissTo, back: navigation.back, canGoBack: () => true },
    navigation: { dispatch: navigation.dispatch, setOptions: () => undefined, canGoBack: () => true,
        getState: () => navigation.composerOnStack
            ? { index: 1, routes: [{ key: 'composer', name: 'new' }, { key: 'editor', name: 'new/pick/profile-edit' }] }
            : { index: 0, routes: [{ key: 'editor', name: 'settings/profiles/new' }] },
    },
}).module);
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock({
    usePreventRemove: (enabled, callback) => { navigation.dirty = enabled; navigation.beforeRemove = callback; },
}));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { alert: alerts } }).module);

installDisconnectedServerSocketBoundary();

const { storage } = await import('@/sync/domains/state/storageStore');
const { refreshProfileCatalog, resetProfileCatalogEngineForTests } = await import('@/sync/engine/settings/profileCatalogEngine');
const { getProfileCatalogSnapshot, resetProfileCatalogSnapshotsForTests } = await import('@/sync/store/settings/profileCatalogSnapshot');
const { ProfileDetailScreen } = await import('./ProfileDetailScreen');
const { PageHeaderMenu } = await import('@/components/ui/layout/PageHeaderEntityParts');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { discardMountedProfileDraft } = await import('./profileEditorActionRuntime');
const { ProfileCollectionRail } = await import('./ProfileCollectionList');
const { PresetMark } = await import('@/components/profiles/PresetMark');
const { Icon } = await import('@/components/ui/icons/Icon');
const { Item } = await import('@/components/ui/lists/Item');
const { ProfileSettingsIndex } = await import('./ProfileSettingsIndex');
const { CollectionList } = await import('@/components/ui/lists/collection/CollectionList');
const { default: ProfileEditScreen } = await import('@/app/(app)/new/pick/profile-edit');
const { LaunchProfileEditForm } = await import('@/components/profiles/edit');
const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
const { createEmptyCustomProfile } = await import('@/sync/domains/profiles/profileMutations');

/** A Preset's page lists what it sets; the rest comes in through its one "Add a setting" line. */
const addPresetSetting = (screen: Awaited<ReturnType<typeof renderScreen>>, setting: string) =>
    chooseDropdownMenuItem(screen, 'profile-slim-settings-add', setting);

async function setupAcknowledgedSave(options: Readonly<{
    artifacts?: Pick<ArtifactStoreBoundary, 'handle'>;
    emptyAgentCatalog?: boolean;
    initialRecord?: ProfileRecordV1 | ((homeId: string) => ProfileRecordV1);
    holdInitialCatalog?: boolean;
    wrapChatCodeBlocks?: boolean;
    teams?: boolean;
    publishTurnedOff?: boolean;
    machines?: readonly ReturnType<typeof createPlainMachineRowFixture>[];
    /** Answers a Session's full read. */
    readSession?: (id: string) => Promise<Response>;
}> = {}) {
        await loadSyncSingletonForTests();
        const initial = storage.getState();
        navigation.push.mockClear();
        navigation.replace.mockClear();
        navigation.dismissTo.mockClear();
        navigation.back.mockClear();
        navigation.dispatch.mockClear();
        alerts.mockClear();
        routeParams.cloneFromProfileId = undefined;
        let acknowledgement = createDeferred<Response>();
        const catalogRelease = createDeferred<void>();
        const displayRefreshStarted = createDeferred<void>();
        const displayRefreshRelease = createDeferred<void>();
        let holdNextCatalogRead = false;
        let holdCatalog = options.holdInitialCatalog ?? false;
        let catalogFailed = false;
        let catalogRequests = 0;
        const rows: Array<{ id: string; revision: number; content: unknown }> = [];
        let writtenId: string | null = null;
        let writtenRecord: ProfileRecordV1 | null = null;
        let writtenRevision = 1;
        const connection = await restoreServerAccountForTest({
            serverUrl: options.teams ? `https://profile-team-${crypto.randomUUID()}.example.test` : 'https://profile-save.example.test',
            accountId: 'alice',
            ...(typeof options.initialRecord === 'function' ? { serverIdentityId: 'srv_profile_save_inventory_test' } : {}),
            prepareHome: async (home) => {
                const record = typeof options.initialRecord === 'function'
                    ? options.initialRecord(home.id) : options.initialRecord;
                if (record) rows.push({ id: record.id, revision: 1, content: { t: 'plain', v: record } });
            },
            ...(options.machines ? { configureSocket: (socket: Parameters<typeof configureConnectedServerSocketBoundary>[0]) => {
                configureConnectedServerSocketBoundary(socket);
                socket.emitWithAck = vi.fn(async (event: string) => event === SOCKET_RPC_EVENTS.CALL
                    ? { ok: false, error: 'Machine catalog is not served by this fixture', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND }
                    : {});
            } } : {}),
            request: createSessionReadBatchFetchBoundary(async (url, init) => {
            const path = new URL(String(url)).pathname;
            const readSessionId = /^\/v2\/sessions\/([^/]+)$/.exec(path)?.[1];
            if (readSessionId && options.readSession) return options.readSession(readSessionId);
            if (path === '/v1/machines') return Response.json(options.machines ?? []);
            if (options.machines) {
                const findMachine = (id: string) => options.machines?.find(machine => machine.id === id) ?? null;
                if (path === '/v1/machines/read-batch' && init?.method === 'POST') {
                    return createMachineReadBatchResponseFixture(init.body, findMachine);
                }
                const id = /^\/v1\/machines\/([^/]+)$/.exec(path)?.[1];
                const machine = id === undefined ? null : findMachine(decodeURIComponent(id));
                if (machine && (init?.method ?? 'GET') === 'GET') return Response.json({ machine });
            }
            if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({
                ...(options.teams ? { features: { teams: { enabled: true } } } : {}),
            }));
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v2/account/settings') return Response.json({ version: 1, content: { t: 'plain',
                v: {
                    ...(options.wrapChatCodeBlocks === undefined ? {} : { wrapChatCodeBlocks: options.wrapChatCodeBlocks }),
                    ...(options.teams || options.publishTurnedOff ? { actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
                        ...(options.teams ? { approvalWaivedSurfaces: { 'launch_profiles.create': ['ui'] } } : {}),
                        ...(options.publishTurnedOff ? { actions: { 'launch_profiles.publish': { enabled: false } } } : {}),
                    }) } : {}),
                } } });
            if (path === ACP_CATALOG_ROWS_ROUTE_V1 && options.emptyAgentCatalog) {
                return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [] } } });
            }
            const artifactResponse = options.artifacts?.handle(`${path}${new URL(String(url)).search}`, init);
            if (artifactResponse) return artifactResponse;
            // An exact-kind read (shared launch Profiles) answers the filtered envelope.
            if (path === '/v1/artifacts') return createArtifactListHttpResponse(new URL(String(url)), []);
            if (path === '/v1/account/authoring-memory') return Response.json({ rows: [] });
            if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return Response.json({ status: 'listed', rows: [], coverage: 'complete' });
            if (path === PROFILE_TRANSFER_ROUTE_V1) return Response.json({ status: 'absent' });
            if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: 3 });
            if (path === PROFILE_ROWS_ROUTE_V1) {
                catalogRequests++;
                if (holdNextCatalogRead) {
                    holdNextCatalogRead = false;
                    displayRefreshStarted.resolve();
                    await displayRefreshRelease.promise;
                }
                if (holdCatalog) await catalogRelease.promise;
                if (catalogFailed) return new Response(null, { status: 503 });
                return Response.json({ status: 'listed', rows, nextCursor: null, complete: true,
                    diagnostics: [], referenceGuardRevision: 3, transferControl: { status: 'absent' } });
            }
            if (path === PROFILE_RECORD_READ_ROUTE_V1) {
                const { id } = JSON.parse(String(init?.body)) as { id: string };
                const row = rows.find(entry => entry.id === id);
                return Response.json(ProfileRowReadWithTransferV1Schema.parse({
                    transferControl: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, phase: 'active',
                        sourceSettingsVersion: 1, migratedLogicalRevision: 1, inventory: [] } } },
                    row: row ? { status: 'present', revision: row.revision, content: row.content } : { status: 'absent' } }));
            }
            if (path === PROFILE_RECORDS_ROUTE_V1) {
                const mutation = ProfileRowMutationV1Schema.parse(JSON.parse(String(init?.body)));
                writtenId = mutation.id;
                writtenRecord = mutation.content?.t === 'plain' ? mutation.content.v : null;
                writtenRevision = (rows.find(row => row.id === mutation.id)?.revision ?? 0) + 1;
                const stored = rows.find(row => row.id === mutation.id);
                if (stored && mutation.expectedRevision !== stored.revision) {
                    return Response.json({ status: 'conflict', revision: stored.revision });
                }
                const response = await acknowledgement.promise;
                const outcome: unknown = await response.clone().json();
                if (typeof outcome === 'object' && outcome !== null && 'status' in outcome && outcome.status === 'updated') {
                    const index = rows.findIndex(row => row.id === mutation.id);
                    const row = { id: mutation.id, revision: writtenRevision, content: mutation.content };
                    if (index === -1) rows.push(row);
                    else rows[index] = row;
                }
                return response;
            }
            return new Response(null, { status: 404 });
        }) });
        onTestFinished(async () => {
            catalogRelease.resolve();
            displayRefreshRelease.resolve();
            acknowledgement.resolve(Response.json({ status: 'conflict', revision: 1 }));
            await connection.dispose();
            resetProfileCatalogEngineForTests();
            resetProfileCatalogSnapshotsForTests();
            storage.setState(initial, true);
        });
        const scope = { serverId: connection.home.id, accountId: 'alice' };
        storage.getState().activateProfileScope(scope);
        if (!options.holdInitialCatalog) await refreshProfileCatalog(scope);
        return {
            scope,
            catalogRequests: () => catalogRequests,
            loadCatalog: () => { holdCatalog = false; catalogRelease.resolve(); },
            failCatalog: () => { catalogFailed = true; holdCatalog = false; catalogRelease.resolve(); },
            recoverCatalog: () => { catalogFailed = false; },
            retire: () => connection.dispose(),
            refreshWhilePending: () => { holdCatalog = true; return refreshProfileCatalog(scope); },
            holdDisplayRefresh: () => {
                holdNextCatalogRead = true;
                return { started: displayRefreshStarted.promise, completed: refreshProfileCatalog(scope),
                    release: () => displayRefreshRelease.resolve() };
            },
            catalog: () => getProfileCatalogSnapshot(scope),
            writtenId: () => writtenId,
            writtenRecord: () => writtenRecord,
            acknowledge: () => {
                acknowledgement.resolve(Response.json({ status: 'updated', revision: writtenRevision, cursor: 1, referenceGuardRevision: 3 }));
                acknowledgement = createDeferred<Response>();
            },
            refuse: () => acknowledgement.resolve(Response.json({ status: 'conflict', revision: 1 })),
            /** Another window saved first: the row the Home holds moves on, and so does its revision. */
            changeElsewhere: (record: ProfileRecordV1) => {
                const row = rows.find(entry => entry.id === record.id)!;
                row.revision += 1;
                row.content = { t: 'plain', v: record };
            },
            removeElsewhere: (id: string) => rows.splice(rows.findIndex(row => row.id === id), 1),
        };
}

/** Starts, then reads what the opened New Session draft really holds: a docked composer reads its draft, never the route's Preset. */
async function presetInStartedDraft(screen: Awaited<ReturnType<typeof renderScreen>>, scope: { serverId: string; accountId: string }) {
    const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
    const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
    await prepareSessionDraftPersistenceStorage();
    navigation.push.mockClear();
    await screen.pressByTestIdAsync('settings.profiles.detail.start');
    let presetId: string | null | undefined;
    await vi.waitFor(() => {
        const opened = navigation.push.mock.lastCall?.[0] as { params?: { draftId?: string } } | undefined;
        presetId = opened?.params?.draftId ? readNewSessionDraftFromRepository({ scope, draftId: opened.params.draftId })?.selectedProfileId : undefined;
        expect(presetId).toBeTruthy();
    });
    return presetId;
}

function teamPresetArtifactBoundary(team: ReturnType<typeof teamSummaryFixture>, owners: unknown[]) {
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'alice', encryptionMode: 'plain' });
    return { ...artifacts, handle: (path: string, init?: RequestInit) => {
        const { pathname } = new URL(path, 'https://profile-save.example.test');
        if (pathname === '/v1/teams/list') return Promise.resolve(Response.json({ items: [team], nextCursor: null }));
        if (pathname === '/v1/artifacts' && init?.method === 'POST') {
            const request = z.object({ id: z.string(), owner: z.optional(ArtifactOwnerV1Schema) }).parse(JSON.parse(String(init.body)));
            const owner = request.owner;
            if (owner?.kind === 'team') {
                owners.push(owner);
                return (async () => {
                    const response = await artifacts.handle(path, init);
                    if (!response?.ok) return response ?? new Response(null, { status: 500 });
                    const { ownerAccountId: _ownerAccountId, ...stored } = artifacts.read(request.id)!;
                    const row = { ...stored, owner, ownerDisplayName: team.name, access: 'admin' as const,
                        canManageGrants: true, canDelete: true, sharedTeamIds: [team.id], sharedWithTeamScope: 'team' as const };
                    artifacts.replaceStoredRow(row);
                    artifacts.seedAccountGrant(row.id, 'alice', 'admin');
                    return Response.json({ ...projectArtifactBoundaryReadRow(row), created: true });
                })();
            }
        }
        return artifacts.handle(path, init);
    } };
}

describe('Profile editor acknowledged save', () => {
    it('shows the pinned Machine’s Organization permission ceiling and offers a lower Preset choice', async () => {
        const organizationPolicy = parseOrganizationPolicyV1(JSON.stringify({
            schemaVersion: 3, organization: 'Acme', limits: { permissionCeiling: 'default' },
        }));
        const managedMachine = createMachineFixture({
            id: 'acme-devbox',
            active: false,
            metadata: createMachineMetadataFixture({
                organizationPolicySummaryV1: projectOrganizationPolicyMachineSummaryV1(organizationPolicy),
            }),
        });
        const profile = { ...createEmptyCustomProfile(), name: 'Release prep' };
        const save = await setupAcknowledgedSave({
            machines: [
                createPlainMachineRowFixture({
                    id: 'personal-devbox', accountId: 'alice',
                    machine: createMachineFixture({ id: 'personal-devbox', active: false }),
                }),
                createPlainMachineRowFixture({ id: managedMachine.id, accountId: 'alice', machine: managedMachine }),
            ],
            initialRecord: (homeId) => ({
                v: 1, id: profile.id, definition: { kind: 'inline', profile: {
                    ...profile, placement: { fixed: { serverId: homeId, machineId: managedMachine.id }, directory: '/work/release' },
                } },
                enabled: true, promptStack: [], skillSeeds: [], secretBindings: {},
            }),
        });
        await vi.waitFor(() => expect(resolveServerScopedMachine(storage.getState(), save.scope.serverId, managedMachine.id)
            ?.metadata?.organizationPolicySummaryV1).toMatchObject({ status: 'managed', organization: 'Acme' }));
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: profile.id }} />);
        await addPresetSetting(screen, 'perAgent');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(
            t('profilesPage.permissionLimit', { organization: 'Acme', mode: getPermissionModeLabel('default') })));
        await screen.pressByTestIdAsync('profile-routing.permissions.header');
        const menus = screen.findAllByType(DropdownMenu)
            .map(node => node.props.items.map((item: { id: string }) => item.id))
            .filter(ids => ids.includes('read-only'));
        expect(menus.length).toBeGreaterThan(0);
        for (const offered of menus) {
            expect(offered).toContain('default');
            expect(offered).not.toContain('yolo');
        }
        expect(save.writtenRecord()).toBeNull();
    });

    it.each([
        { selected: 'old-machine', keepsDirectory: true },
        { selected: 'new-machine', keepsDirectory: false },
    ])('saves the Preset pin after choosing $selected', async ({ selected, keepsDirectory }) => {
        const profile = { ...createEmptyCustomProfile(), name: 'Release prep' };
        const save = await setupAcknowledgedSave({ initialRecord: () => ({
            v: 1, id: profile.id, definition: { kind: 'inline', profile: {
                ...profile, placement: { fixed: { serverId: 'srv_profile_save_inventory_test', machineId: 'old-machine' }, directory: '/work/release' },
            } },
            enabled: true, promptStack: [], skillSeeds: [], secretBindings: {},
        }), machines: keepsDirectory ? [
            createPlainMachineRowFixture({ id: 'old-machine', accountId: 'alice' }),
        ] : [] });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: profile.id }} />);
        vi.mocked(Modal.show).mockClear();
        const start = () => screen.findHostByTestId('settings.profiles.detail.start');
        if (!keepsDirectory) {
            await vi.waitFor(() => expect(start()?.props.accessibilityHint ?? start()?.props['aria-description'])
                .toBe(t('machine.removedMachine')));
        }
        await screen.pressByTestIdAsync('profile-slim-placement');
        await vi.waitFor(() => expect(screen.findHostByTestId('profile-slim-placement:choose-machine')).not.toBeNull());
        await screen.pressByTestIdAsync('profile-slim-placement:choose-machine');
        await vi.waitFor(() => expect(Modal.show).toHaveBeenCalled());
        const opened = vi.mocked(Modal.show).mock.lastCall?.[0];
        expect(opened).toBeDefined();
        if (!opened) throw new Error('Expected the shared Machine picker');
        const picker = await renderScreen(React.createElement(opened.component, {
            ...opened.props, onClose: () => undefined, setChrome: () => undefined,
        }));
        expect(picker.findByTestId('new-session-machine-list')).not.toBeNull();
        expect(navigation.push).not.toHaveBeenCalled();
        expect(save.writtenRecord()).toBeNull();

        // The picker answers with the Machine's name beside its identity.
        const target = { serverId: save.scope.serverId, machineId: selected };
        await act(async () => { opened.props!.onSelect({ ...target, machineDisplayName: 'Selected Mac' }); });
        expect(screen.findByTestId('profile-slim-placement-directory')?.props.value ?? '').toBe(
            keepsDirectory ? '/work/release' : '',
        );
        await act(async () => { screen.tree.changeTextByTestId('profile-slim-name', 'Release preparation'); });
        await act(async () => { screen.tree.pressByTestId('settings.profiles.detail.save'); });
        await vi.waitFor(() => expect(save.writtenRecord()).not.toBeNull());
        expect(alerts).not.toHaveBeenCalled();
        const written = save.writtenRecord()?.definition;
        const placement = written?.kind === 'inline' ? written.profile.placement : null;
        expect(placement).toEqual(keepsDirectory
            ? { fixed: { serverId: 'srv_profile_save_inventory_test', machineId: selected }, directory: '/work/release' }
            : { fixed: target });
    });

    it('disables Start when the Preset pin is absent from the settled Home inventory', async () => {
        const profile = { ...createEmptyCustomProfile(), name: 'Release prep' };
        const save = await setupAcknowledgedSave({ initialRecord: () => ({
            v: 1, id: profile.id, definition: { kind: 'inline', profile: {
                ...profile, placement: { fixed: { serverId: 'srv_profile_save_inventory_test', machineId: 'old-machine' }, directory: '/work/release' },
            } },
            enabled: true, promptStack: [], skillSeeds: [], secretBindings: {},
        }) });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: profile.id }} />);

        const start = () => screen.findHostByTestId('settings.profiles.detail.start');
        expect(start()).toBeTruthy();
        expect(screen.findByTestId('profile-slim-placement-directory')).not.toBeNull();
        await vi.waitFor(() => expect(start()?.props.accessibilityHint ?? start()?.props['aria-description'])
            .toBe(t('machine.removedMachine')));
        await screen.pressByTestIdAsync('settings.profiles.detail.start');
        expect(navigation.push).not.toHaveBeenCalled();
        expect(save.writtenRecord()).toBeNull();
    });

    it('shows Last used for the saved Preset from authoring memory', async () => {
        const profile = { ...createEmptyCustomProfile(), name: 'Release prep' };
        const save = await setupAcknowledgedSave({ initialRecord: {
            v: 1, id: profile.id, definition: { kind: 'inline', profile },
            enabled: true, promptStack: [], skillSeeds: [], secretBindings: {},
        } });
        storage.getState().applyAuthoringMemory({ lastUsedProfile: profile.id });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: profile.id }} />);

        expect(screen.findByTestId('settings.profiles.detail.lastUsed')).not.toBeNull();
        expect(save.writtenRecord()).toBeNull();
    });

    it('offers Add Registry Agent on a Preset transferred from 0.2 with Goose', async () => {
        const profile = { id: 'release-with-goose', name: 'Release with Goose', defaultBackendTargetKey: 'agent:goose',
            createdAt: 1, updatedAt: 2 };
        const transfer = prepareLegacyProfileRecordsV1({ profiles: [profile] });
        if (transfer.status !== 'complete') throw new Error('Expected the predecessor Preset to transfer');
        await setupAcknowledgedSave({ initialRecord: transfer.records[0], emptyAgentCatalog: true });

        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: profile.id }} />);

        expect(screen.findHostByTestId('settings.profiles.detail.start')).not.toBeNull();
        await vi.waitFor(() => expect(screen.findByTestId('missing-registry-agent-add')).not.toBeNull());
    });

    it('opens the ordinary composer with the saved Preset without editing the record', async () => {
        const profile = { ...createEmptyCustomProfile(), name: 'Release prep' };
        const save = await setupAcknowledgedSave({ initialRecord: {
            v: 1, id: profile.id, definition: { kind: 'inline', profile },
            enabled: true, promptStack: [], skillSeeds: [], secretBindings: {},
        } });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: profile.id }} />);

        expect(await presetInStartedDraft(screen, save.scope)).toBe(profile.id);
        expect(save.writtenRecord()).toBeNull();
    });

    it('keeps a saved Preset readable offline and opens its existing Start entry point', async () => {
        const profile = { ...createEmptyCustomProfile(), name: 'Release prep' };
        const save = await setupAcknowledgedSave({ initialRecord: {
            v: 1, id: profile.id, definition: { kind: 'inline', profile },
            enabled: true, promptStack: [], skillSeeds: [], secretBindings: {},
        } });
        const changeConnectivity = (status: 'online' | 'offline') => act(() => {
            storage.getState().setEndpointConnectivity({
                status, reason: null, attempt: 1, nextRetryAt: null, lastConnectedAt: 1_000,
                lastDisconnectedAt: status === 'offline' ? 2_000 : null, lastErrorMessage: null,
            });
        });
        changeConnectivity('online');
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: profile.id }} />);

        const name = () => screen.findByTestId('profile-slim-name');
        expect(name()?.props.value).toBe(profile.name);
        changeConnectivity('offline');
        expect(screen.findByTestId('settings.profiles.detail.offline'),
            'the mounted editor reacts to the Home becoming offline').not.toBeNull();
        expect(screen.getTextContent()).toContain(profile.name);
        expect(name() === null || name()?.props.editable === false).toBe(true);
        expect(screen.findHostByTestId('settings.profiles.detail.save')).toBeNull();
        expect(await presetInStartedDraft(screen, save.scope)).toBe(profile.id);
        expect(save.writtenId()).toBeNull();

        changeConnectivity('online');
        expect(screen.findByTestId('settings.profiles.detail.offline')).toBeNull();
        expect(name()?.props.value).toBe(profile.name);
        expect(name()?.props.editable).not.toBe(false);

        act(() => {
            screen.changeTextByTestId('profile-slim-name', 'Unsaved release setup');
            screen.changeTextByTestId('profile-slim-description', 'Unsaved release description');
        });
        changeConnectivity('offline');
        expect(screen.findHostByTestId('settings.profiles.detail.save')).toBeNull();
        changeConnectivity('online');
        expect(name()?.props.value).toBe('Unsaved release setup');
        expect(screen.findByTestId('profile-slim-description')?.props.value).toBe('Unsaved release description');
        expect(save.writtenId()).toBeNull();
    });

    it('offers the shared Tools control for a Preset pinned to a Machine and directory', async () => {
        const save = await setupAcknowledgedSave();
        const profile = { ...createEmptyCustomProfile(), preferredAgentTargetKey: 'agent:happier.agent.claude/claude',
            placement: { fixed: { serverId: save.scope.serverId, machineId: 'tools-machine' }, directory: '/work/repo' } };
        const screen = await renderScreen(<LaunchProfileEditForm profile={profile} machineId={null} scope={save.scope}
            onSave={() => true} onCancel={() => {}} />);

        expect(screen.findByTestId('profile-slim-placement-directory')).not.toBeNull();
        await addPresetSetting(screen, 'tools');
        expect(screen.findByTestId('profile-slim-tools')).not.toBeNull();
        expect(screen.findByTestId('profile-skill-seeds:add')).toBeNull();
    });

    it('starts with who and what runs, adds each other setting by name, and lets a checkout go again', async () => {
        const save = await setupAcknowledgedSave();
        const saveRef: React.ComponentProps<typeof LaunchProfileEditForm>['saveRef'] = { current: null };
        const saved: unknown[] = [];
        const screen = await renderScreen(<LaunchProfileEditForm profile={{ ...createEmptyCustomProfile(), name: 'Release prep' }} machineId={null}
            scope={save.scope} saveRef={saveRef} onSave={profile => { saved.push(profile); return true; }} onCancel={() => {}} />);
        const parts = ['profile-slim-placement', 'profile-slim-checkout', 'settings.presets.detail.automations.open', 'profile-prompt-title-updates-trigger'];
        for (const part of parts) expect(screen.findHostByTestId(part), part).toBeNull();

        await addPresetSetting(screen, 'checkout');
        expect(screen.findHostByTestId('profile-slim-placement')).toBeNull();
        await screen.pressByTestIdAsync('profile-slim-checkout:create_worktree');
        await act(async () => { await saveRef.current?.(); });
        expect(saved.at(-1)).toMatchObject({ checkout: 'create_worktree' });

        await screen.pressByTestIdAsync('profile-slim-checkout.takeOut');
        expect(screen.findHostByTestId('profile-slim-checkout')).toBeNull();
        await act(async () => { await saveRef.current?.(); });
        expect(saved.at(-1)).toHaveProperty('checkout', undefined);

        await addPresetSetting(screen, 'machine');
        expect(screen.findHostByTestId('profile-slim-placement')).not.toBeNull();
    });

    it('names what a Preset changes about the Tools and lets all of it go with one press', async () => {
        const save = await setupAcknowledgedSave();
        const saveRef: React.ComponentProps<typeof LaunchProfileEditForm>['saveRef'] = { current: null };
        const saved: unknown[] = [];
        const profile = { ...createEmptyCustomProfile(), name: 'Release prep', preferredAgentTargetKey: 'agent:happier.agent.claude/claude',
            capabilitySelection: { mcp: { v: 1 as const, managedServersEnabled: true, forceIncludeServerIds: ['linear'], forceExcludeServerIds: ['browser', 'files'] } } };
        const screen = await renderScreen(<LaunchProfileEditForm profile={profile} machineId={null} scope={save.scope} saveRef={saveRef}
            onSave={next => { saved.push(next); return true; }} onCancel={() => {}} />);
        // Until the catalog names them, the row says how many.
        expect(screen.getTextContent()).toContain(t('profilesPage.toolsAdds', { names: '1' }));
        expect(screen.getTextContent()).toContain(t('profilesPage.toolsLeavesOut', { names: '2' }));

        await screen.pressByTestIdAsync('profile-slim-tools:all');
        expect(screen.findHostByTestId('profile-slim-tools.changes')).toBeNull();
        await act(async () => { await saveRef.current?.(); });
        expect(saved.at(-1)).toHaveProperty('capabilitySelection', undefined);
    });

    it('opens a cold built-in Work Preset without loading Account catalog rows until Duplicate opens the editor', async () => {
        const save = await setupAcknowledgedSave({ holdInitialCatalog: true });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: 'builtin:work' }} />);
        expect(save.catalogRequests()).toBe(0);
        // Read only, it says so and names each thing it sets, plus the Agent it leaves to the person.
        for (const id of ['builtInNote', 'startsAs', 'agent', 'folder', 'toolCalls']) {
            expect(screen.findByTestId(`settings.profiles.detail.${id}`), id).not.toBeNull();
        }
        expect(screen.findByTestId('profile-slim-name')).toBeNull();
        expect(screen.findByTestId('settings.profiles.detail.save')).toBeNull();
        await screen.pressByTestIdAsync('settings.profiles.detail.duplicate');
        expect(navigation.replace).toHaveBeenCalledWith('/settings/profiles/new?cloneFrom=builtin%3Awork');
        await act(async () => { screen.unmount(); });
        const duplicate = await renderScreen(<ProfileDetailScreen target={{ kind: 'draft', cloneFrom: 'builtin:work' }} />);
        await vi.waitFor(() => expect(save.catalogRequests()).toBe(1));
        await act(async () => { save.loadCatalog(); });
        await vi.waitFor(() => expect(duplicate.findByTestId('profile-slim-name')).not.toBeNull());
        expect(save.catalogRequests()).toBe(1);
        expect(save.writtenRecord()).toBeNull();
    });

    it('retries a failed first Account catalog read from the rail beside a built-in Preset', async () => {
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { profileRoute } = await import('./profileCollectionRoutes');
        const { router } = await import('expo-router');
        const save = await setupAcknowledgedSave({ holdInitialCatalog: true });
        const profileId = 'builtin:work';
        const screen = await renderScreen(
            <DestinationInstanceHost tabId="builtin-work" ref={{ kind: 'settings', params: { pageId: `profiles/${profileId}` } }}
                pathname={profileRoute(profileId)} navigation={router} focused visible>
                <ProfileCollectionRail />
                <ProfileDetailScreen target={{ kind: 'profile', profileId }} />
            </DestinationInstanceHost>,
        );
        await vi.waitFor(() => expect(save.catalogRequests()).toBe(1));
        await act(async () => { save.failCatalog(); });
        await vi.waitFor(() => expect(screen.findByTestId('settings.profiles.rail.readFailed')).not.toBeNull());
        expect(screen.findByTestId('settings.profiles.detail.header')).not.toBeNull();
        expect(screen.findByTestId('settings.profiles.rail.readFailed.retry')).not.toBeNull();

        save.recoverCatalog();
        await screen.pressByTestIdAsync('settings.profiles.rail.readFailed.retry');
        await vi.waitFor(() => expect(screen.findByTestId('settings.profiles.rail.readFailed')).toBeNull());
        expect(screen.findByTestId('settings.profiles.detail.header')).not.toBeNull();
    });

    it.each(['saved detail', 'wide collection rail'] as const)('loads the cold Account catalog for %s', async surface => {
        const profile = { ...createEmptyCustomProfile(), name: 'Research' };
        const save = await setupAcknowledgedSave({ holdInitialCatalog: true, initialRecord: {
            v: 1, id: profile.id, definition: { kind: 'inline', profile },
            enabled: true, promptStack: [], skillSeeds: [], secretBindings: {},
        } });
        const screen = await renderScreen(surface === 'saved detail'
            ? <ProfileDetailScreen target={{ kind: 'profile', profileId: profile.id }} />
            : <ProfileCollectionRail />);
        await vi.waitFor(() => expect(save.catalogRequests()).toBe(1));
        await act(async () => { save.loadCatalog(); });
        const visibleId = surface === 'saved detail' ? 'settings.profiles.detail.header' : `settings.profiles.row.${profile.id}`;
        await vi.waitFor(() => expect(screen.findByTestId(visibleId)).not.toBeNull());
        expect(save.catalogRequests()).toBe(1);
    });

    it('opens the finished Session start as an unsaved Preset and saves its setup', async () => {
        const save = await setupAcknowledgedSave();
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { buildSessionCreationCorrespondence } = await import('@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1');
        const { buildCommittedLaunchMetadata } = await import('../../../../../cli/src/agent/runtime/createSessionMetadata');
        const { NewProfileRoute } = await import('@/app/(app)/settings/profiles/new');
        const { ProviderConnectionIdSchema } = await import('@happier-dev/protocol/providers/ids');
        const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
        const targetKey = 'agent:happier.agent.claude/claude';
        const directory = '/work/releases';
        const modelSelection = { v: 2, updatedAt: 12, ref: {
            source: 'account_provider_connection', agentTargetKey: targetKey,
            providerConnectionId: ProviderConnectionIdSchema.parse('release-provider'), modelId: 'release-model',
        } } as const;
        const configuration = {
            model: { value: 'release-model', updatedAtMs: 12 }, mode: { value: null, updatedAtMs: 12 },
            permissionIntent: { value: null, updatedAtMs: 12 }, options: { effort: { value: 'high', updatedAtMs: 12 } },
        };
        const approvalProfileId = 'release-review';
        const correspondence = buildSessionCreationCorrespondence({
            identity: { callerCreationNamespace: 'fixture', creationKey: 'finished-release-session' },
            recipe: { agentTarget, execution: { machineId: 'original-home-machine', directory: { kind: 'path', path: directory } },
                organization: { folderId: null, tagIds: [] }, requestedPermissionMode: 'read-only',
                modelSelection, configuration, approvalProfileId,
                checkout: { kind: 'git_worktree', finalDirectory: directory, baseRef: 'main', branchMode: 'new' } },
        });
        const metadata = buildCommittedLaunchMetadata({
            options: { sessionCreationCorrespondence: correspondence }, directory,
        });
        const session = createSessionFixture({
            id: 'finished-release-session', serverId: save.scope.serverId, active: false,
            metadata: { ...metadata, host: 'dev', homeDir: '/home/alice', path: '/work/moved',
                summary: { text: 'Private Session conversation', updatedAt: 1 } },
        });
        await act(async () => storage.getState().applySessions([session]));
        const { projectSessionStartPresetEditorSetup } = await import('@/components/profiles/edit/projectPresetEditorSetup');
        expect(projectSessionStartPresetEditorSetup(session, save.scope.serverId)).toMatchObject({
            status: 'ready', removed: ['placement', 'model'],
        });
        const { newProfileFromSessionRoute } = await import('./profileCollectionRoutes');
        const route = new URL(newProfileFromSessionRoute(session.id, save.scope), 'https://app.example.test');
        routeParams.newProfile = Object.fromEntries(route.searchParams);
        onTestFinished(() => { routeParams.newProfile = undefined; });

        const screen = await renderScreen(<NewProfileRoute />);
        await vi.waitFor(() => expect(screen.findByTestId('profile-slim-name')).not.toBeNull());
        const setup = {
            preferredAgentTargetKey: targetKey, approvalProfileId, checkout: 'create_worktree',
            configuration: { ...configuration, model: { value: null, updatedAtMs: 12 } },
            defaultPermissionModeByTargetKey: { [targetKey]: 'read-only' },
        };
        const draftProfile = screen.findByType(LaunchProfileEditForm).props.profile;
        expect(draftProfile).not.toHaveProperty('placement');
        expect(draftProfile).not.toHaveProperty('preferredModelSelection');
        expect(draftProfile).toMatchObject(setup);
        expect(screen.findByTestId('settings.profiles.draft.staysBehind')).not.toBeNull();
        for (const removed of ['placement', 'model'] as const) expect(screen.getTextContent()).toContain(portableSetupOmissionLabel(removed));
        // The page names the Session it was made from and leads back to it.
        const link = screen.find(node => node.props.testID === 'settings.profiles.detail.fromSession'
            && node.findAll(child => typeof child.props.onPress === 'function').length > 0);
        await act(async () => { link!.findAll(child => typeof child.props.onPress === 'function')[0]!.props.onPress(); });
        expect(navigation.push.mock.lastCall?.[0]).toContain(`/session/${session.id}`);
        expect(save.writtenRecord()).toBeNull();

        await act(async () => { screen.tree.changeTextByTestId('profile-slim-name', 'Release work'); });
        await act(async () => { screen.tree.pressByTestId('settings.profiles.detail.save'); });
        await vi.waitFor(() => expect(save.writtenRecord()?.definition).toMatchObject({
            kind: 'inline', profile: { ...setup, name: 'Release work' },
        }));
        const serialized = JSON.stringify(save.writtenRecord());
        for (const privateValue of [directory, 'original-home-machine', 'release-provider', 'release-model', 'Private Session conversation']) {
            expect(serialized).not.toContain(privateValue);
        }
        await act(async () => { save.acknowledge(); });
        const savedId = save.writtenId();
        await vi.waitFor(() => expect(save.catalog()?.data?.some(row => row.record.id === savedId)).toBe(true));
        const { readAiLaunchProfileRecords } = await import('@happier-dev/protocol/profiles/read');
        const { projectSessionSpawnStartV1 } = await import('@happier-dev/protocol/sessions/creation/projectSessionSpawnStartV1');
        const preset = readAiLaunchProfileRecords(save.catalog()?.data?.filter(row => row.record.id === savedId)
            .map(row => row.record) ?? []).entries.flatMap(entry => entry.kind === 'opaque' ? [] : [entry.profile])[0];
        expect(preset?.id).toBe(savedId);
        const newDirectory = { kind: 'path', path: '/work/reviewer' } as const;
        const newPlacement = { kind: 'machine', target: { serverId: save.scope.serverId, machineId: 'reviewer-machine' } } as const;
        const restarted = projectSessionSpawnStartV1({ directory: newDirectory, sessionPlacement: newPlacement }, {
            documents: { preset }, managed: {},
            routingFor: candidate => candidate === targetKey ? { target: agentTarget, key: targetKey } : undefined,
        });
        expect(restarted).toMatchObject({ ok: true, fields: {
            agentTarget, configuration: setup.configuration, approvalProfileId, permissionMode: 'read-only',
            checkout: 'create_worktree', directory: newDirectory, sessionPlacement: newPlacement,
        } });
        expect(restarted.ok && restarted.input.modelSelection).toBeUndefined();
        expect(restarted.ok && restarted.input.checkoutCreationDraft).toMatchObject({ kind: 'git_worktree', automatic: true });
    });

    it.each(['recorded', 'unrecorded', 'gone'] as const)('waits after a reload for the whole Session before it says anything about its start (%s)', async start => {
        const { createPlainSessionByIdResponseFixture, createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { buildSessionCreationCorrespondence } = await import('@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1');
        const { buildCommittedLaunchMetadata } = await import('../../../../../cli/src/agent/runtime/createSessionMetadata');
        const { NewProfileRoute } = await import('@/app/(app)/settings/profiles/new');
        const directory = '/work/releases';
        const metadata = { host: 'dev', homeDir: '/home/alice', path: directory, ...(start === 'recorded' ? buildCommittedLaunchMetadata({ options: {
            sessionCreationCorrespondence: buildSessionCreationCorrespondence({
                identity: { callerCreationNamespace: 'fixture', creationKey: 'reloaded-session' },
                recipe: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                    execution: { machineId: 'original-home-machine', directory: { kind: 'path', path: directory } },
                    organization: { folderId: null, tagIds: [] } },
            }) }, directory }) : {}) };
        const answer = createDeferred<Response>();
        const save = await setupAcknowledgedSave({ readSession: () => answer.promise });
        routeParams.newProfile = { fromSession: 'reloaded-session', draftServerId: save.scope.serverId, draftAccountId: save.scope.accountId };
        onTestFinished(() => { routeParams.newProfile = undefined; });
        const screen = await renderScreen(<NewProfileRoute />);
        expect(screen.findByTestId('settings.profiles.detail.loading')).not.toBeNull();
        await act(async () => { answer.resolve(start === 'gone' ? Response.json({ error: 'Session not found' }, { status: 404 })
            : Response.json(createPlainSessionByIdResponseFixture(createSessionFixture({ id: 'reloaded-session', active: false, metadata })))); });
        await vi.waitFor(() => expect(screen.findByTestId('settings.profiles.detail.loading')).toBeNull());
        const said = screen.getTextContent();
        if (start === 'recorded') expect(screen.findByTestId('settings.profiles.draft.staysBehind')).not.toBeNull();
        else expect(screen.findByTestId('settings.profiles.detail.unavailable')).not.toBeNull();
        expect(said.includes(t('crews.useAgainPresetUnavailable'))).toBe(start === 'unrecorded');
    });

    it('retains managed placement when drafting a Preset without retaining its resolved computer', async () => {
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { buildSessionCreationCorrespondence } = await import('@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1');
        const { buildCommittedLaunchMetadata } = await import('../../../../../cli/src/agent/runtime/createSessionMetadata');
        const { projectSessionStartPresetEditorSetup } = await import('@/components/profiles/edit/projectPresetEditorSetup');
        const serverId = 'profile-save.example.test';
        const directory = '/managed/original';
        const correspondence = buildSessionCreationCorrespondence({
            identity: { callerCreationNamespace: 'fixture', creationKey: 'finished-managed-session' },
            recipe: {
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                execution: { machineId: 'original-pool-machine', directory: { kind: 'managed' } },
                organization: { folderId: null, tagIds: [] },
            },
        });
        const metadata = buildCommittedLaunchMetadata({
            options: { sessionCreationCorrespondence: correspondence }, directory,
        });
        const session = createSessionFixture({
            id: 'finished-managed-session', serverId, active: false,
            metadata: { ...metadata, host: 'dev', homeDir: '/home/alice', path: directory },
        });
        const projected = projectSessionStartPresetEditorSetup(session, serverId);
        expect(projected).toMatchObject({ status: 'ready', removed: ['placement'] });
        expect(projected.status === 'ready' && projected.setup.placement).toEqual({ kind: 'managed' });
    });

    it('saves the composer setup through the collection and selects it without changing the message', async () => {
        const save = await setupAcknowledgedSave();
        const { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
        const draftId = 'c5dbb2a7-6d3e-4e8d-a6bf-165ca6a3d8d1';
        await prepareSessionDraftPersistenceStorage();
        writeNewSessionDraftToRepository({ scope: save.scope, draftId, draft: {
            input: 'Keep this composer message private',
            agentType: 'claude', agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            permissionMode: 'read-only', permissionModeExplicit: true,
            selectedProfileId: null, selectedMachineId: null, selectedPath: null, selectedSecretId: null,
            directoryKind: 'managed', placementExplicit: true,
            acpSessionModeId: null, updatedAt: 1,
        }, materializationIntent: 'userEdit' });
        const target = { kind: 'draft' as const, cloneFrom: null, fromDraftId: draftId, fromDraftScope: save.scope };
        const screen = await renderScreen(<ProfileDetailScreen target={target} />);
        await vi.waitFor(() => expect(screen.findByTestId('profile-slim-name')).not.toBeNull());
        expect(screen.findByType(LaunchProfileEditForm).props.profile).toMatchObject({
            defaultPermissionModeByTargetKey: { 'agent:happier.agent.claude/claude': 'read-only' },
            placement: { kind: 'managed' },
        });
        expect(screen.findByTestId('profile-slim-placement-directory')).toBeNull();
        await act(async () => { screen.tree.changeTextByTestId('profile-slim-name', 'Docs work'); });
        await act(async () => { screen.tree.pressByTestId('settings.profiles.detail.save'); });
        await vi.waitFor(() => expect(save.writtenRecord()?.definition).toMatchObject({ kind: 'inline', profile: {
            name: 'Docs work', defaultPermissionModeByTargetKey: { 'agent:happier.agent.claude/claude': 'read-only' },
            placement: { kind: 'managed' },
        } }));
        expect(JSON.stringify(save.writtenRecord())).not.toContain('Keep this composer message private');
        await act(async () => { save.acknowledge(); });
        await vi.waitFor(() => expect(readNewSessionDraftFromRepository({ scope: save.scope, draftId })).toMatchObject({
            input: 'Keep this composer message private', selectedProfileId: save.writtenId(),
        }));
        expect(navigation.back).toHaveBeenCalledOnce();
    });

    it('saves and returns through the originating Account while another Home is focused', async () => {
        const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
        const { newProfileFromComposerRoute } = await import('./profileCollectionRoutes');
        const { default: NewProfileRoute } = await import('@/app/(app)/settings/profiles/new');
        const initial = storage.getState();
        const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
        onTestFinished(await installRealActionExecutorModuleLoader());
        const { BUILT_IN_ROLES_V1 } = await import('@happier-dev/protocol/prompts/roles/builtInRolesV1');
        const { PROMPT_LIBRARY_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryRowsV1');
        const { createPromptLibraryCatalogBoundary } = await import('@/dev/testkit/harness/promptLibraryCatalogBoundary');
        const makeRole = (id: string, name: string, accountId: string) => {
            const header = { kind: ROLE_ARTIFACT_KIND_V1, title: name };
            return createPlainArtifactHttpFixture({
                id, header, title: name, isDecrypted: true,
                body: JSON.stringify({ ...BUILT_IN_ROLES_V1.builder, name }),
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
            }, accountId);
        };
        const originRole = makeRole('23ee1e6e-1ba5-4ca0-8502-3cb4dbbd11d6', 'Origin reviewer', 'draft-author');
        const focusedRole = makeRole('d7f69424-54e6-40cf-941a-27c80213af59', 'Focused reviewer', 'focused-user');
        const originArtifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'draft-author', encryptionMode: 'plain' });
        const focusedArtifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'focused-user', encryptionMode: 'plain' });
        originArtifacts.replaceStoredRow(originRole);
        focusedArtifacts.replaceStoredRow(focusedRole);
        const { SavedSecretCatalogEntryV1Schema } = await import('@happier-dev/protocol/account/settings/savedSecretCatalogV1');
        const { SecretRequirementModal } = await import('@/components/secrets/requirements');
        const makeSecret = (resourceId: string, name: string, ownerAccountId: string) => SavedSecretCatalogEntryV1Schema.parse({
            ref: `happier:shared-secret:v1:${resourceId}`,
            source: 'shared_resource', relationship: 'owner', name, kind: 'token',
            encryptionMode: 'plain', ownerAccountId, revision: 3, materialStatus: 'ready',
            capabilities: { use: true, reveal: true, rename: true, rotate: true, manageAccess: true, delete: true },
        });
        const originSecret = makeSecret('origin-token', 'Origin token', 'draft-author');
        const focusedSecret = makeSecret('focused-token', 'Focused token', 'focused-user');
        const promptLibrary = createPromptLibraryCatalogBoundary();
        const writes: Array<Readonly<{ home: string; accountId: string | null; id: string }>> = [];
        let savedRecord: ProfileRecordV1 | undefined;
        const homes = await serveAccountHomes({
            homes: [
                { key: 'origin', serverUrl: 'https://preset-origin.test', accountId: 'draft-author',
                    settings: { codingPromptBehaviorV1: { sessionTitleUpdates: 'session_agent', responseOptions: 'disabled' } } },
                { key: 'focused', serverUrl: 'https://preset-focused.test', accountId: 'focused-user',
                    settings: { codingPromptBehaviorV1: { sessionTitleUpdates: 'disabled', responseOptions: 'agent' } } },
            ],
            route: async ({ home, accountId, method, path, body, url }) => {
                if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
                if (path === '/v1/machines') return Response.json([]);
                if (path === '/v1/account/saved-secrets/resources') {
                    return Response.json({ resources: [home === 'origin' ? originSecret : focusedSecret] });
                }
                if (path.startsWith('/v1/artifacts')) {
                    const artifacts = home === 'origin' ? originArtifacts : focusedArtifacts;
                    return await artifacts.handle(`${path}${url.search}`, {
                        method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                    }) ?? undefined;
                }
                if (path.startsWith(PROMPT_LIBRARY_ROWS_ROUTE_V1)) return await promptLibrary.handle(path) ?? undefined;
                if (path === '/v1/account/authoring-memory') return Response.json({ rows: [] });
                if (path === PROFILE_TRANSFER_ROUTE_V1) return Response.json({ status: 'absent' });
                if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: 3 });
                if (path === PROFILE_ROWS_ROUTE_V1) return Response.json({ status: 'listed', rows: [],
                    nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 3,
                    transferControl: { status: 'absent' } });
                if (path === PROFILE_RECORDS_ROUTE_V1) {
                    const mutation = ProfileRowMutationV1Schema.parse(body);
                    writes.push({ home, accountId, id: mutation.id });
                    if (mutation.content?.t === 'plain') savedRecord = mutation.content.v;
                    return Response.json({ status: 'updated', revision: 1, cursor: 1, referenceGuardRevision: 3 });
                }
            },
        });
        onTestFinished(async () => {
            await homes.dispose();
            resetProfileCatalogEngineForTests();
            resetProfileCatalogSnapshotsForTests();
            storage.setState(initial, true);
            routeParams.newProfile = undefined;
            navigation.composerOnStack = true;
        });
        navigation.composerOnStack = false;
        navigation.replace.mockClear();
        const scope = { serverId: homes.homes.origin!.id, accountId: 'draft-author' };
        const focusedScope = { serverId: homes.homes.focused!.id, accountId: 'focused-user' };
        const { setActiveServer } = await import('@/sync/domains/server/serverRuntime');
        const { switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        const { loadAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
        await setActiveServer({ serverId: homes.homes.origin!.profileId });
        await switchConnectionToActiveServer();
        await vi.waitFor(() => expect(loadAccountSettings(scope).settings).toMatchObject({
            codingPromptBehaviorV1: { sessionTitleUpdates: 'session_agent', responseOptions: 'disabled' },
        }));
        await setActiveServer({ serverId: homes.homes.focused!.profileId });
        await switchConnectionToActiveServer();
        await vi.waitFor(() => expect(getActiveServerAccountScope()).toEqual(focusedScope));
        await prepareSessionDraftPersistenceStorage();
        const draftId = '40153ff5-8ac3-4ad9-8488-923ff06cf8a8';
        writeNewSessionDraftToRepository({ scope, draftId, draft: {
            input: 'Originating draft',
            agentType: 'claude', agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            permissionMode: 'read-only', permissionModeExplicit: true,
            selectedProfileId: null, selectedMachineId: null, selectedPath: null, selectedSecretId: null,
            directoryKind: 'managed', placementExplicit: true, acpSessionModeId: null, updatedAt: 1,
        }, materializationIntent: 'userEdit' });
        routeParams.newProfile = Object.fromEntries(new URL(newProfileFromComposerRoute(draftId, scope), 'https://app.test').searchParams);
        const screen = await renderScreen(<NewProfileRoute />);
        await vi.waitFor(() => expect(screen.findByTestId('profile-slim-name')).not.toBeNull());
        expect(screen.findByType(LaunchProfileEditForm).props.scope).toEqual(scope);
        await addPresetSetting(screen, 'promptBehavior');
        const promptDefault = (testID: string) => screen.findAllByType(DropdownMenu)
            .find(node => node.props.itemTrigger?.itemProps?.testID === testID)?.props.itemTrigger?.subtitle;
        await vi.waitFor(() => {
            expect(promptDefault('profile-prompt-title-updates-trigger')).toBe(t('profiles.defaultPermissions.accountDefaultSubtitle', {
                label: t('settingsBackgroundTasks.titleGeneratorAgent'),
            }));
            expect(promptDefault('profile-prompt-response-options-trigger')).toBe(t('profiles.defaultPermissions.accountDefaultSubtitle', {
                label: t('common.disabled'),
            }));
        });
        await act(async () => { screen.tree.changeTextByTestId('profile-slim-name', 'Origin Preset'); });
        const menu = () => screen.findAll(node => node.type === DropdownMenu
            && node.props.itemTrigger?.itemProps?.testID === 'profile-slim-starts-as').at(0);
        await screen.pressByTestIdAsync('profile-slim-starts-as');
        await vi.waitFor(() => expect(menu()?.props.open).toBe(true));
        const choice = `role:${originRole.id}`;
        const openedPaths = () => homes.httpRequests.filter(request => request.path.includes('artifact')
            || request.path.startsWith(PROMPT_LIBRARY_ROWS_ROUTE_V1)).map(({ home, path }) => [home, path]);
        await vi.waitFor(() => expect(menu()?.props.items, JSON.stringify(openedPaths())).toContainEqual(
            expect.objectContaining({ id: choice, title: 'Origin reviewer' }),
        ));
        expect(menu()?.props.items).not.toContainEqual(expect.objectContaining({ id: `role:${focusedRole.id}` }));
        await act(async () => menu()?.props.onSelect(choice));
        await addPresetSetting(screen, 'environment');
        await screen.pressByTestIdAsync('profile-environment-add');
        await act(async () => screen.changeTextByTestId('profile-environment-add-name', 'ORIGIN_TOKEN'));
        await act(async () => screen.findByTestId('profile-environment-add-vault')!.props.onValueChange(true));
        await screen.pressByTestIdAsync('profile-environment-add-secret');
        const picker = vi.mocked(Modal.show).mock.lastCall?.[0].props as Omit<
            import('@/components/secrets/requirements').SecretRequirementModalProps, 'onClose'
        >;
        expect(picker.accountScope).toEqual(scope);
        const pickerScreen = await renderScreen(<SecretRequirementModal {...picker} onClose={() => {}} />);
        const originSecretRow = `saved-secret:${originSecret.ref}`;
        await vi.waitFor(() => expect(pickerScreen.findByTestId(originSecretRow)).not.toBeNull());
        expect(pickerScreen.findByTestId(`saved-secret:${focusedSecret.ref}`)).toBeNull();
        await pickerScreen.pressByTestIdAsync(originSecretRow);
        await act(async () => pickerScreen.unmount());
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(originSecret.name));
        await screen.pressByTestIdAsync('profile-environment-add-save');
        await act(async () => { screen.tree.pressByTestId('settings.profiles.detail.save'); });
        await vi.waitFor(() => expect(readNewSessionDraftFromRepository({ scope, draftId })?.selectedProfileId).toBeTruthy());
        const presetId = readNewSessionDraftFromRepository({ scope, draftId })!.selectedProfileId;
        expect(writes).toEqual([{ home: 'origin', accountId: scope.accountId, id: presetId }]);
        expect(savedRecord).toMatchObject({
            definition: { kind: 'inline', profile: { startsAs: { kind: 'role', roleId: originRole.id } } },
            secretBindings: { ORIGIN_TOKEN: originSecret.ref },
        });
        expect(navigation.replace).toHaveBeenCalledWith(expect.objectContaining({
            pathname: '/new', params: expect.objectContaining({ draftId, profileId: presetId,
                draftServerId: scope.serverId, draftAccountId: scope.accountId }),
        }), undefined);
        expect(getActiveServerAccountScope()).toEqual(focusedScope);
    });

    it('isolates draft title publication and retirement between profile destinations', async () => {
        await setupAcknowledgedSave({});
        const { ProfileSettingsLayout } = await import('./ProfileSettingsLayout');
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { WorkspaceRouteOutlet } = await import('@/components/appShell/workspace/WorkspaceRouteOutlet');
        const { router } = await import('expo-router');
        storage.setState(state => ({ settings: { ...state.settings } }));
        const renderDestination = async (id: string) => {
            const screen = await renderScreen(<DestinationInstanceHost tabId={id} ref={{ kind: 'settings', params: {} }}
                pathname="/settings/profiles/new" navigation={router} focused visible>
                <WorkspaceRouteOutlet.Provider value={<ProfileDetailScreen target={{ kind: 'draft', cloneFrom: null }} />}>
                    <ProfileSettingsLayout />
                </WorkspaceRouteOutlet.Provider>
            </DestinationInstanceHost>);
            await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('settings-profiles-layout'), 'onLayout', {
                nativeEvent: { layout: { x: 0, y: 0, width: 1440, height: 1000 } },
            }); });
            return screen;
        };
        const first = await renderDestination('first-profile');
        await act(async () => { first.changeTextByTestId('profile-slim-name', 'First profile'); });
        const second = await renderDestination('second-profile');
        await act(async () => { second.changeTextByTestId('profile-slim-name', 'Second profile'); });
        const titles = (screen: typeof first) => screen.findAll(node => node.props.testID === 'settings.profiles.rail.draft'
            && typeof node.props.title === 'string').map(node => node.props.title);
        expect(titles(first)).toContain('First profile');
        expect(titles(first)).not.toContain('Second profile');
        expect(titles(second)).toContain('Second profile');
        await act(async () => { second.unmount(); });
        expect(titles(first)).toContain('First profile');
    });

    it('keeps the collection rail loading before inventory arrives and retains it during refresh', async () => {
        const source = { ...createEmptyCustomProfile(), name: 'Research' };
        const save = await setupAcknowledgedSave({ holdInitialCatalog: true, initialRecord: { v: 1, id: source.id,
            definition: { kind: 'inline', profile: source }, enabled: true, promptStack: [], skillSeeds: [], secretBindings: {} } });
        const screen = await renderScreen(<ProfileCollectionRail />);
        expect(screen.tree.findByTestId('settings.profiles.rail.loading')).not.toBeNull();
        expect(screen.tree.findByType(CollectionList).props.count).toBeUndefined();
        expect(screen.tree.findByTestId(`settings.profiles.row.${source.id}`)).toBeNull();
        await act(async () => { save.loadCatalog(); });
        await vi.waitFor(() => expect(screen.tree.findByTestId(`settings.profiles.row.${source.id}`)).not.toBeNull());
        expect(screen.tree.findByTestId('settings.profiles.rail.loading')).toBeNull();
        const count = screen.tree.findByType(CollectionList).props.count;
        let refresh: Promise<void> = Promise.resolve();
        await act(async () => { refresh = save.refreshWhilePending(); });
        expect(screen.tree.findByTestId(`settings.profiles.row.${source.id}`)).not.toBeNull();
        expect(screen.tree.findByType(CollectionList).props.count).toBe(count);
        await act(async () => { save.loadCatalog(); await refresh; });
    });

    it('renders the standalone collection loading, then the default environment and built-ins for an empty Account', async () => {
        const save = await setupAcknowledgedSave({ holdInitialCatalog: true });
        storage.setState(state => ({ settings: { ...state.settings } }));
        const page = await renderScreen(<ProfileSettingsIndex />);
        const rail = await renderScreen(<ProfileCollectionRail />);
        expect(page.tree.findHostByTestId('settings.profiles.collection.loading'), page.getTextContent()).not.toBeNull();
        expect(rail.tree.findHostByTestId('settings.profiles.row.defaultEnvironment')).toBeNull();
        await act(async () => { save.loadCatalog(); });
        await vi.waitFor(() => expect(rail.tree.findHostByTestId('settings.profiles.row.defaultEnvironment')).not.toBeNull());
        expect(page.tree.findHostByTestId('settings.profiles.collection.loading')).toBeNull();
        const builtInPresets = listBuiltInSessionPresets();
        for (const preset of builtInPresets) {
            expect(rail.findByTestId(`settings.profiles.row.${preset.id}`)).not.toBeNull();
        }
        expect(rail.tree.findByType(CollectionList).props.count).toBe(1 + builtInPresets.length);
        // Each of Happier's own Presets is told apart by its mark, and the one a new Session starts with says so.
        const iconOf = (id: string) => rail.findByTestId(`settings.profiles.row.${id}`)?.findByType(PresetMark).findByType(Icon).props.name;
        expect([iconOf('builtin:code'), iconOf('builtin:work')]).toEqual(['code', 'briefcase']);
        expect(rail.findAllByType(Item).filter(row => row.props.titleQualifier).map(row => row.props.testID))
            .toEqual(['settings.profiles.row.builtin:code']);
    });

    it('opens and restores Action-created Presets whose IDs also name static Settings pages', async () => {
        const { PROFILE_CREATE_ACTION_ID_V1 } = await import('@happier-dev/protocol/profiles/profileActionIdsV1');
        const { resolveCompactAppDestinations, resolveDestinationRefFromHref, hrefForDestinationRef } =
            await import('@/components/appShell/destinations/compactAppDestinationCatalog');
        const { matchWorkspaceDestinationRoute } = await import('@/components/appShell/workspace/workspaceRoutes');
        const { WorkspaceRouteBody: QualifiedProfileDetailRoute } = await import('@/app/(app)/settings/profiles/detail/[profileId]');
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { profileRoute, resolveProfileCollectionSelection } = await import('./profileCollectionRoutes');
        const { router } = await import('expo-router');
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: true, workflows: false, friends: false,
        } });
        const save = await setupAcknowledgedSave({ teams: true });
        const execute = createFrontDoorActionExecute();
        const rail = await renderScreen(<ProfileCollectionRail />);
        for (const [id, name, staticSelection] of [
            ['new', 'Release review', { kind: 'draft' }],
            ['default-environment', 'Documentation review', { kind: 'defaultEnvironment' }],
        ] as const) {
            const profile = { ...createEmptyCustomProfile(), id, name };
            const created = execute(PROFILE_CREATE_ACTION_ID_V1, { profile, expectedRevision: 'absent' }, {
                surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                serverId: save.scope.serverId, expectedAccountId: save.scope.accountId,
            });
            await vi.waitFor(() => expect(save.writtenId()).toBe(id));
            await act(async () => { save.acknowledge(); });
            expect(await created).toMatchObject({ ok: true, result: { status: 'updated', id } });
            await act(async () => { await refreshProfileCatalog(save.scope); });
            await rail.pressByTestIdAsync(`settings.profiles.row.${id}`);
            const href = navigation.push.mock.lastCall?.[0] as string;
            expect(matchWorkspaceDestinationRoute(href)?.params.profileId).toBe(id);
            expect(resolveProfileCollectionSelection(href)).toEqual({ kind: 'profile', profileId: id });

            const ref = resolveDestinationRefFromHref(catalog, href);
            expect(ref).not.toBeNull();
            const restoredRef = JSON.parse(JSON.stringify(ref));
            const restored = hrefForDestinationRef(catalog, restoredRef);
            expect(restored).toBe(href);
            const detail = await renderScreen(
                <DestinationInstanceHost tabId={id} ref={restoredRef} pathname={restored!} navigation={router} focused visible>
                    <QualifiedProfileDetailRoute />
                </DestinationInstanceHost>,
            );
            expect(detail.findByTestId('profile-slim-name')?.props.value).toBe(name);

            const staticHref = `/settings/profiles/${id}`;
            expect(resolveProfileCollectionSelection(staticHref)).toEqual(staticSelection);
            expect(matchWorkspaceDestinationRoute(staticHref)?.routeKey).toBe(`settings/profiles/${id}`);
        }

        for (const id of ['detail', 'release review']) {
            const href = `/settings/profiles/${encodeURIComponent(id)}`;
            expect(profileRoute(id)).toBe(href);
            expect(resolveProfileCollectionSelection(href)).toEqual({ kind: 'profile', profileId: id });
            expect(hrefForDestinationRef(catalog, { kind: 'settings', params: { pageId: `profiles/${id}` } })).toBe(href);
        }
    });

    it('opens a favorite from both Settings layouts with its only Agent disabled', async () => {
        const { readAgentUniverseBackendTargetKey } = await import('@/agents/catalog/agentUniverse');
        const { listSelectableBundledAgentExecutionTargets } = await import('@happier-dev/agents/definitions');
        const { profileRoute } = await import('./profileCollectionRoutes');
        const gemini = readAgentUniverseBackendTargetKey('gemini')!;
        const compatibilityByTargetKey = Object.fromEntries(listSelectableBundledAgentExecutionTargets().flatMap(({ agentId }) => {
            const key = readAgentUniverseBackendTargetKey(agentId);
            return key ? [[key, key === gemini]] : [];
        }));
        const source = { ...createEmptyCustomProfile(), name: 'Gemini review', compatibilityByTargetKey };
        const { scope } = await setupAcknowledgedSave({ initialRecord: { v: 1, id: source.id,
            definition: { kind: 'inline', profile: source }, enabled: true, promptStack: [], skillSeeds: [], secretBindings: {} } });
        storage.setState(state => ({ settings: { ...state.settings,
            backendEnabledByTargetKey: { [gemini]: false }, favoriteProfiles: [source.id],
        } }));
        const page = await renderScreen(<ProfileSettingsIndex />);
        const rail = await renderScreen(<ProfileCollectionRail />);
        await vi.waitFor(() => expect(page.findByTestId(`profiles-list-row:${source.id}`), page.getTextContent()).not.toBeNull());
        await page.pressByTestIdAsync(`profiles-list-row:${source.id}`);
        expect(navigation.push).toHaveBeenLastCalledWith(profileRoute(source.id));
        navigation.push.mockClear();
        await rail.pressByTestIdAsync(`settings.profiles.row.${source.id}`);
        expect(navigation.push).toHaveBeenLastCalledWith(profileRoute(source.id));

        const detail = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: source.id }} />);
        expect(detail.findByTestId('profile-slim-name')).not.toBeNull();

        const { renderHook } = await import('@/dev/testkit');
        const { useStartAsPresetSource } = await import('@/components/sessions/new/startAs/useStartAsPresetSource');
        const { DEFAULT_SESSION_PRESET_ID } = await import('@happier-dev/protocol/profiles/visibilityV1');
        const { projectAiLaunchProfileForLegacyUi } = await import('@/sync/domains/profiles/aiLaunchProfileCollection');
        const picker = await renderHook(() => useStartAsPresetSource({
            profiles: [projectAiLaunchProfileForLegacyUi(source)], favoriteProfileIds: [source.id], machineId: null,
            serverId: scope.serverId, defaultPresetId: DEFAULT_SESSION_PRESET_ID,
        }));
        await vi.waitFor(() => {
            const launch = picker.getCurrent().source;
            expect(launch.status).toBe('ready');
            const ids = launch.rows?.map(row => row.id);
            expect(ids).toContain(DEFAULT_SESSION_PRESET_ID);
            expect(ids).not.toContain(source.id);
        });
    });

    it('keeps the header to Save and the menu: whether pickers offer the profile is a menu action', async () => {
        const source = { ...createEmptyCustomProfile(), name: 'Research' };
        const record: ProfileRecordV1 = { v: 1, id: source.id, definition: { kind: 'inline', profile: source },
            enabled: true, promptStack: [], skillSeeds: [], secretBindings: {} };
        await setupAcknowledgedSave({ initialRecord: record });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: source.id }} />);
        await vi.waitFor(() => expect(screen.findAll((node) => node.props.testID === 'settings.profiles.detail.menu').length).toBeGreaterThan(0));
        expect(screen.findAll((node) => node.props.testID === 'settings.profiles.detail.enabled' && 'onValueChange' in node.props)).toHaveLength(0);
        const menu = screen.findAll((node) => node.props.testID === 'settings.profiles.detail.menu' && Array.isArray(node.props.actions)).at(0);
        expect(menu?.props.actions.map((action: { id: string }) => action.id)).toContain('enabled');
    });

    it('keeps Save disabled on a new draft until it has a name, instead of refusing the press with an alert', async () => {
        await setupAcknowledgedSave();
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'draft', cloneFrom: null }} />);
        const saveDisabled = () => screen.findAll((node) => node.props.testID === 'settings.profiles.detail.save'
            && typeof node.props.disabled === 'boolean').at(0)?.props.disabled;
        expect(saveDisabled()).toBe(true);
        await act(async () => { screen.tree.changeTextByTestId('profile-slim-name', '   '); });
        expect(saveDisabled()).toBe(true);
        await act(async () => { screen.tree.changeTextByTestId('profile-slim-name', 'Research'); });
        expect(saveDisabled()).toBe(false);
        expect(alerts).not.toHaveBeenCalled();
    });

    it('counts an unfinished variable as an unsaved change of the Preset', async () => {
        const source = { ...createEmptyCustomProfile(), name: 'Research' };
        const record: ProfileRecordV1 = { v: 1, id: source.id, definition: { kind: 'inline', profile: source },
            enabled: true, promptStack: [], skillSeeds: [], secretBindings: {} };
        const save = await setupAcknowledgedSave({ initialRecord: record });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: source.id }} />);
        await vi.waitFor(() => expect(screen.findByTestId('profile-slim-settings-add')).not.toBeNull());
        await addPresetSetting(screen, 'environment');
        await screen.pressByTestIdAsync('profile-environment-add');
        expect(navigation.dirty).toBe(false);
        await act(async () => screen.changeTextByTestId('profile-environment-add-name', 'RELEASE_CHANNEL'));
        expect(navigation.dirty).toBe(true);

        await screen.pressByTestIdAsync('settings.profiles.detail.save');
        expect(alerts).toHaveBeenCalledWith(t('profiles.environmentVariables.addVariable'),
            t('profiles.environmentVariables.saveOrCancelVariableFirst'));
        expect(screen.findByTestId('profile-environment-add-name')?.props.value).toBe('RELEASE_CHANNEL');
        expect(save.writtenRecord()).toBeNull();

        await act(async () => screen.changeTextByTestId('profile-environment-add-name', ''));
        expect(navigation.dirty).toBe(false);
    });

    it('keeps an unfinished variable in the editor when pressing the page Save', async () => {
        const save = await setupAcknowledgedSave();
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'draft', cloneFrom: null }} />);
        await act(async () => screen.changeTextByTestId('profile-slim-name', 'Release setup'));
        await addPresetSetting(screen, 'environment');
        await screen.pressByTestIdAsync('profile-environment-add');
        await act(async () => screen.changeTextByTestId('profile-environment-add-name', 'RELEASE_CHANNEL'));

        await screen.pressByTestIdAsync('settings.profiles.detail.save');

        expect(alerts).toHaveBeenCalledWith(t('profiles.environmentVariables.addVariable'),
            t('profiles.environmentVariables.saveOrCancelVariableFirst'));
        expect(screen.findByTestId('profile-environment-add-name')?.props.value).toBe('RELEASE_CHANNEL');
        expect(save.writtenRecord()).toBeNull();

        await screen.pressByTestIdAsync('profile-environment-add-save');
        await screen.pressByTestIdAsync('settings.profiles.detail.save');
        await vi.waitFor(() => expect(save.writtenRecord()).toMatchObject({
            definition: { kind: 'inline', profile: { extraEnvironmentVariables: [{ name: 'RELEASE_CHANNEL', value: '' }] } },
        }));
        await act(async () => save.acknowledge());
    });

    it('saves a named requirement for the Team selected in the draft without a private default', async () => {
        const team = teamSummaryFixture({ id: 'release-team', name: 'Release Team',
            capabilities: teamCapabilitiesFixture({ manageSettings: true }) });
        const createOwners: unknown[] = [];
        const artifacts = teamPresetArtifactBoundary(team, createOwners);
        const save = await setupAcknowledgedSave({ teams: true, artifacts });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'draft', cloneFrom: null }} />);
        await act(async () => { screen.tree.changeTextByTestId('profile-slim-name', 'Release setup'); });
        await addPresetSetting(screen, 'environment');
        await screen.pressByTestIdAsync('profile-environment-add');
        await act(async () => screen.changeTextByTestId('profile-environment-add-name', 'DEPLOY_TOKEN'));
        await act(async () => screen.findByTestId('profile-environment-add-vault')!.props.onValueChange(true));
        await screen.pressByTestIdAsync('profile-environment-add-secret');
        const picker = vi.mocked(Modal.show).mock.lastCall?.[0].props as {
            onSetDefaultSecretId: (ref: string | null) => void;
        };
        await act(async () => picker.onSetDefaultSecretId('happier:shared-secret:v1:release-token'));
        await screen.pressByTestIdAsync('profile-environment-add-save');
        await screen.pressByTestIdAsync('settings.profiles.draft.owner.trigger');
        await vi.waitFor(() => expect(screen.findHostByTestId(`settings.profiles.draft.owner:${team.id}`)).not.toBeNull());
        await screen.pressByTestIdAsync(`settings.profiles.draft.owner:${team.id}`);
        await vi.waitFor(() => {
            expect(screen.findHostByTestId(`settings.profiles.draft.owner:${team.id}`)).toBeNull();
            expect(screen.getTextContent()).toContain(team.name);
        });
        expect(screen.findByTestId('profile-requirement-secret-DEPLOY_TOKEN')).toBeNull();
        await screen.pressByTestIdAsync('profile-environment-add');
        await act(async () => screen.changeTextByTestId('profile-environment-add-name', 'OTHER_TOKEN'));
        await act(async () => screen.findByTestId('profile-environment-add-vault')!.props.onValueChange(true));
        expect(screen.findByTestId('profile-environment-add-secret')).toBeNull();
        await screen.pressByTestIdAsync('profile-environment-add-cancel');
        const { PageHeader } = await import('@/components/ui/layout/PageHeader');
        const saveButton = screen.findByType(PageHeader).props.primaryAction;
        expect(saveButton?.disabled).toBe(false);
        let settled: unknown;
        await act(async () => { void Promise.resolve(saveButton?.onPress()).then(value => { settled = value; }); });
        await vi.waitFor(() => expect(createOwners, JSON.stringify({ settled, alerts: alerts.mock.calls, text: screen.getTextContent() }))
            .toEqual([{ kind: 'team', teamId: team.id }]));
        await vi.waitFor(() => expect(navigation.replace).toHaveBeenCalled());
        const created = artifacts.list().map(row => JSON.parse(artifacts.readPlainBody(row.id) ?? 'null'))
            .filter(body => body?.kind === LAUNCH_PROFILE_ARTIFACT_KIND_V1);
        expect(created).toEqual([expect.objectContaining({
            profile: expect.objectContaining({
                name: 'Release setup', envVarRequirements: [{ name: 'DEPLOY_TOKEN', kind: 'secret', required: true }],
            }),
            secretBindings: {},
        })]);
        expect(save.writtenId()).toBeNull();
        await refreshProfileCatalog(save.scope);
        const reopened = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: created[0].profile.id }} />);
        await vi.waitFor(() => expect(reopened.findByTestId('profile-requirement-secret-DEPLOY_TOKEN'), reopened.getTextContent()).not.toBeNull());
    });

    it('dismisses the new preset editor to Session presets on Cancel', async () => {
        await setupAcknowledgedSave();
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'draft', cloneFrom: null }} />);
        await vi.waitFor(() => expect(screen.findByTestId('settings.profiles.detail.cancel')).not.toBeNull());

        await screen.pressByTestIdAsync('settings.profiles.detail.cancel');

        expect(navigation.dismissTo).toHaveBeenCalledWith('/settings/profiles');
        expect(navigation.replace).not.toHaveBeenCalled();
    });

    it('returns to the Team Presets after canceling or saving a Team-origin draft on its Home', async () => {
        const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { WorkspaceRouteBody: NewProfileRoute } = await import('@/app/(app)/settings/profiles/new');
        const { teamArtifactCreatePath, teamSharedKindPath } = await import('@/components/settings/teams/teamsRoutes');
        const team = teamSummaryFixture({ id: 'release-team', name: 'Origin Release Team',
            capabilities: teamCapabilitiesFixture({ manageSettings: true }) });
        const owners: unknown[] = [];
        const artifacts = teamPresetArtifactBoundary(team, owners);
        const initial = storage.getState();
        const homes = await serveAccountHomes({
            homes: [
                { key: 'origin', serverUrl: 'https://team-preset-origin.test', accountId: 'alice', currentAccount: true,
                    settings: { actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
                        approvalWaivedSurfaces: { 'launch_profiles.create': ['ui'] },
                    }) } },
                { key: 'focused', serverUrl: 'https://team-preset-focused.test', accountId: 'bob', currentAccount: true },
            ],
            route: ({ home, method, path, body, url }) => {
                if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({ features: { teams: { enabled: true } } }));
                if (path === '/v1/machines') return Response.json([]);
                if (home === 'origin') {
                    const response = artifacts.handle(`${path}${url.search}`, { method,
                        body: body === undefined ? undefined : JSON.stringify(body) });
                    if (response) return response;
                }
                if (path === '/v1/artifacts' && method === 'GET') return createArtifactListHttpResponse(url, []);
                if (path === '/v1/account/authoring-memory') return Response.json({ rows: [] });
                if (path === PROFILE_TRANSFER_ROUTE_V1) return Response.json({ status: 'absent' });
                if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: 3 });
                if (path === PROFILE_ROWS_ROUTE_V1) return Response.json({ status: 'listed', rows: [],
                    nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 3,
                    transferControl: { status: 'absent' } });
            },
        });
        onTestFinished(async () => {
            routeParams.newProfile = undefined;
            await homes.dispose();
            resetProfileCatalogEngineForTests();
            resetProfileCatalogSnapshotsForTests();
            storage.setState(initial, true);
        });
        const address = { serverId: homes.homes.origin!.id, teamId: team.id };
        const focusedScope = { serverId: homes.homes.focused!.id, accountId: 'bob' };
        await vi.waitFor(() => expect(getActiveServerAccountScope()).toEqual(focusedScope));
        navigation.replace.mockClear();
        const returnHref = teamSharedKindPath(address, 'presets');
        routeParams.newProfile = Object.fromEntries(new URL(teamArtifactCreatePath('/settings/profiles/new', address), 'https://app.test').searchParams);

        const canceled = await renderScreen(<NewProfileRoute />);
        await vi.waitFor(() => expect(canceled.findByTestId('settings.profiles.detail.cancel')).not.toBeNull());
        await canceled.pressByTestIdAsync('settings.profiles.detail.cancel');
        expect(navigation.dismissTo).toHaveBeenCalledWith(returnHref);
        expect(artifacts.list()).toEqual([]);
        await canceled.unmount();
        navigation.replace.mockClear();

        const screen = await renderScreen(<NewProfileRoute />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(team.name));
        await act(async () => { screen.tree.changeTextByTestId('profile-slim-name', 'Release setup'); });
        await act(async () => { screen.tree.pressByTestId('settings.profiles.detail.save'); });
        await vi.waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(returnHref, undefined));
        expect(owners).toEqual([{ kind: 'team', teamId: team.id }]);
        expect(artifacts.list().map(row => JSON.parse(artifacts.readPlainBody(row.id) ?? 'null'))).toEqual([
            expect.objectContaining({ kind: LAUNCH_PROFILE_ARTIFACT_KIND_V1, profile: expect.objectContaining({ name: 'Release setup' }) }),
        ]);
        expect(getActiveServerAccountScope()).toEqual(focusedScope);
    });

    it('groups the loaded Team and personal Presets and filters them without another Home read', async () => {
        const personal = { ...createEmptyCustomProfile(), name: 'Private setup' };
        const team = teamSummaryFixture({ id: 'release-team', name: 'Release Team',
            capabilities: teamCapabilitiesFixture({ manageSettings: true }) });
        const artifacts = teamPresetArtifactBoundary(team, []);
        const shared = { ...createEmptyCustomProfile(), name: 'Team setup' };
        const content = { kind: LAUNCH_PROFILE_ARTIFACT_KIND_V1, profile: shared, secretBindings: {} } as const;
        const header = buildLaunchProfileArtifactHeaderV1(content);
        const { ownerAccountId: _ownerAccountId, ...stored } = createPlainArtifactHttpFixture({
            id: 'release-team-preset', header: { title: shared.name, ...header }, rawHeader: header, title: shared.name,
            body: JSON.stringify(content), isDecrypted: true, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        }, 'alice');
        artifacts.replaceStoredRow({ ...stored, owner: { kind: 'team', teamId: team.id }, ownerDisplayName: team.name,
            access: 'admin', canManageGrants: true, canDelete: true, sharedTeamIds: [team.id], sharedWithTeamScope: 'team' });
        artifacts.seedAccountGrant(stored.id, 'alice', 'admin');
        let reads = 0;
        await setupAcknowledgedSave({ teams: true, initialRecord: { v: 1, id: personal.id,
            definition: { kind: 'inline', profile: personal }, enabled: true, promptStack: [], skillSeeds: [], secretBindings: {} },
            artifacts: { handle: (path, init) => {
                if (path.startsWith('/v1/artifacts?')) reads++;
                return artifacts.handle(path, init);
            } } });
        const rail = await renderScreen(<ProfileCollectionRail />);
        expect(rail.getTextContent()).toContain(personal.name);
        expect(rail.getTextContent()).toContain(shared.name);
        expect(rail.getTextContent()).toContain(t('crews.fromTeam', { name: team.name }));
        const captions = rail.findAll(node => node.props.title === shared.name);
        expect(captions.length).toBeGreaterThan(0);
        expect(captions.every(node => typeof node.props.subtitle !== 'string' || !node.props.subtitle.includes(team.name))).toBe(true);
        const before = reads;
        await rail.pressByTestIdAsync('settings.profiles.ownerFilter');
        await rail.pressByTestIdAsync(`settings.profiles.ownerFilter:team:${team.id}`);
        expect(rail.getTextContent()).toContain('Team setup');
        expect(rail.getTextContent()).not.toContain(personal.name);
        expect(reads).toBe(before);
    });

    it('hides a Team Preset privately for a member who cannot edit it', async () => {
        const team = teamSummaryFixture({ id: 'release-team', name: 'Release Team' });
        const artifacts = teamPresetArtifactBoundary(team, []);
        const shared = { ...createEmptyCustomProfile(), name: 'Team setup' };
        const content = { kind: LAUNCH_PROFILE_ARTIFACT_KIND_V1, profile: shared, secretBindings: {} } as const;
        const header = buildLaunchProfileArtifactHeaderV1(content);
        const { ownerAccountId: _ownerAccountId, ...stored } = createPlainArtifactHttpFixture({
            id: 'release-team-preset', header: { title: shared.name, ...header }, rawHeader: header, title: shared.name,
            body: JSON.stringify(content), isDecrypted: true, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        }, 'another-member');
        artifacts.replaceStoredRow({ ...stored, owner: { kind: 'team', teamId: team.id }, ownerDisplayName: team.name,
            access: 'view', canManageGrants: false, canDelete: false, sharedTeamIds: [team.id], sharedWithTeamScope: 'team' });
        artifacts.seedAccountGrant(stored.id, 'alice', 'view');
        const save = await setupAcknowledgedSave({ teams: true, artifacts });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: shared.id }} />);
        const readEnablement = () => {
            const actions: React.ComponentProps<typeof PageHeaderMenu>['actions'] = screen.findByType(PageHeaderMenu).props.actions;
            return actions.find(action => action.id === 'enabled');
        };
        expect(readEnablement()?.title).toBe(t('profilesPage.hideFromPickers'));
        let pending: Promise<unknown> | undefined;
        await act(async () => { pending = Promise.resolve(readEnablement()!.onSelect()); });
        await vi.waitFor(() => expect(save.writtenRecord()).toMatchObject({
            id: shared.id, enabled: false, definition: { kind: 'artifact', artifactId: stored.id },
        }));
        await act(async () => { save.acknowledge(); await pending; });
        expect(readEnablement()?.title).toBe(t('profilesPage.showInPickers'));
        expect(JSON.parse(artifacts.readPlainBody(stored.id)!)).toEqual(content);
    });

    it.each(['secret', 'config'] as const)('saves and reopens a named %s requirement on a Team Preset', async (kind) => {
        const team = teamSummaryFixture({ id: 'release-team', name: 'Release Team' });
        const artifacts = teamPresetArtifactBoundary(team, []);
        const shared = { ...createEmptyCustomProfile(), name: 'Team setup' };
        const content = { kind: LAUNCH_PROFILE_ARTIFACT_KIND_V1, profile: shared, secretBindings: {} } as const;
        const header = buildLaunchProfileArtifactHeaderV1(content);
        const { ownerAccountId: _ownerAccountId, ...stored } = createPlainArtifactHttpFixture({
            id: 'release-team-preset', header: { title: shared.name, ...header }, rawHeader: header, title: shared.name,
            body: JSON.stringify(content), isDecrypted: true, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        }, 'alice');
        artifacts.replaceStoredRow({ ...stored, owner: { kind: 'team', teamId: team.id }, ownerDisplayName: team.name,
            access: 'admin', canManageGrants: true, canDelete: true, sharedTeamIds: [team.id], sharedWithTeamScope: 'team' });
        artifacts.seedAccountGrant(stored.id, 'alice', 'admin');
        await setupAcknowledgedSave({ teams: true, artifacts });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: shared.id }} />);
        await addPresetSetting(screen, 'environment');
        await screen.pressByTestIdAsync('profile-environment-add');
        const requirementName = kind === 'secret' ? 'DEPLOY_TOKEN' : 'RELEASE_CHANNEL';
        await act(async () => screen.changeTextByTestId('profile-environment-add-name', requirementName));
        const switchId = kind === 'secret' ? 'profile-environment-add-vault' : 'profile-environment-add-required';
        await act(async () => screen.findByTestId(switchId)!.props.onValueChange(true));
        await screen.pressByTestIdAsync('profile-environment-add-save');
        await screen.pressByTestIdAsync('settings.profiles.detail.save');

        await vi.waitFor(() => {
            const saved = JSON.parse(artifacts.readPlainBody(stored.id) ?? 'null');
            expect(saved.profile.envVarRequirements, JSON.stringify(alerts.mock.calls))
                .toEqual([{ name: requirementName, kind, required: true }]);
        });
        const saved = JSON.parse(artifacts.readPlainBody(stored.id) ?? 'null');
        expect(saved.profile.extraEnvironmentVariables ?? []).toEqual([]);
        expect(saved.secretBindings).toEqual({});

        const reopened = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: shared.id }} />);
        const { Item } = await import('@/components/ui/lists/Item');
        await vi.waitFor(() => expect(reopened.findAllByType(Item).some(row => row.props.title === requirementName)).toBe(true));
        if (kind === 'config') {
            await reopened.pressByTestIdAsync('profile-environment-add');
            await act(async () => reopened.changeTextByTestId('profile-environment-add-name', 'RELEASE_CHANNEL_OVERRIDE'));
            const input = reopened.findAll(node => node.props.placeholder === t('profiles.environmentVariables.card.valueInputPlaceholder')
                && typeof node.props.onChangeText === 'function').at(0)!;
            await act(async () => input.props.onChangeText('preview'));
            await reopened.pressByTestIdAsync('profile-environment-add-save');
            await reopened.pressByTestIdAsync('settings.profiles.detail.save');
            await vi.waitFor(() => expect(reopened.findByTestId('settings.profiles.detail.saveRefusal')).not.toBeNull());
            expect(JSON.parse(artifacts.readPlainBody(stored.id)!)).toEqual(saved);
        }
        await reopened.unmount();

        vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        const actions: React.ComponentProps<typeof PageHeaderMenu>['actions'] = screen.findByType(PageHeaderMenu).props.actions;
        const remove = actions.find(action => action.id === 'delete');
        if (!remove) throw new Error('Expected the Team manager to have Delete');
        await act(async () => { await remove.onSelect(); });
        expect(artifacts.read(stored.id)).toBeNull();
    });

    it('keeps a named requirement after None and removes it after Remove', async () => {
        const name = 'DEPLOY_TOKEN';
        const source = {
            ...createEmptyCustomProfile(), name: 'Release setup',
            envVarRequirements: [{ name, kind: 'secret' as const, required: true }],
        };
        const target = { kind: 'profile', profileId: source.id } as const;
        const save = await setupAcknowledgedSave({ initialRecord: {
            v: 1, id: source.id, definition: { kind: 'inline', profile: source },
            enabled: true, promptStack: [], skillSeeds: [],
            secretBindings: { [name]: 'happier:shared-secret:v1:release-token' },
        } });
        const first = await renderScreen(<ProfileDetailScreen target={target} />);
        const row = `profile-requirement-secret-${name}`;
        await first.pressByTestIdAsync(row);
        const picker = vi.mocked(Modal.show).mock.lastCall?.[0].props as {
            onSetDefaultSecretId: (ref: string | null) => void;
        };
        await act(async () => picker.onSetDefaultSecretId(null));
        await first.pressByTestIdAsync('settings.profiles.detail.save');
        await vi.waitFor(() => expect(save.writtenRecord()).toMatchObject({
            definition: { profile: { envVarRequirements: source.envVarRequirements } },
        }));
        expect(save.writtenRecord()?.secretBindings[name] ?? null).toBeNull();
        await act(async () => save.acknowledge());
        await vi.waitFor(() => expect(save.catalog()?.data?.find(entry => entry.record.id === source.id)?.revision).toBe(2));
        await first.unmount();

        const second = await renderScreen(<ProfileDetailScreen target={target} />);
        expect(second.findByTestId(row)).not.toBeNull();
        await second.pressByTestIdAsync(`profile-requirement-remove-${name}`);
        await second.pressByTestIdAsync('settings.profiles.detail.save');
        await vi.waitFor(() => expect(save.writtenRecord()).toMatchObject({
            definition: { profile: { envVarRequirements: [] } },
        }));
        await act(async () => save.acknowledge());
        await vi.waitFor(() => expect(save.catalog()?.data?.find(entry => entry.record.id === source.id)?.revision).toBe(3));
        await second.unmount();

        const reopened = await renderScreen(<ProfileDetailScreen target={target} />);
        expect(reopened.findByTestId(row)).toBeNull();
    });

    it('keeps a Team Preset readable and copyable for a member with view access', async () => {
        const team = teamSummaryFixture({ id: 'release-team', name: 'Release Team' });
        const artifacts = teamPresetArtifactBoundary(team, []);
        const shared = { ...createEmptyCustomProfile(), name: 'Team setup' };
        const content = { kind: LAUNCH_PROFILE_ARTIFACT_KIND_V1, profile: shared, secretBindings: {} } as const;
        const header = buildLaunchProfileArtifactHeaderV1(content);
        const { ownerAccountId: _ownerAccountId, ...stored } = createPlainArtifactHttpFixture({
            id: 'release-team-preset', header: { title: shared.name, ...header }, rawHeader: header, title: shared.name,
            body: JSON.stringify(content), isDecrypted: true, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        }, 'alice');
        artifacts.replaceStoredRow({ ...stored, owner: { kind: 'team', teamId: team.id }, ownerDisplayName: team.name,
            access: 'view', canManageGrants: false, canDelete: false, sharedTeamIds: [team.id], sharedWithTeamScope: 'team' });
        artifacts.seedAccountGrant(stored.id, 'alice', 'view');
        await setupAcknowledgedSave({ teams: true, artifacts });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: shared.id }} />);
        expect(screen.getTextContent()).toContain(shared.name);
        expect(screen.findHostByTestId('settings.profiles.detail.save')).toBeNull();
        expect(screen.findHostByTestId('profile-slim-name')).toBeNull();
        expect(screen.findHostByTestId('settings.profiles.detail.menu.trigger')).not.toBeNull();
        expect(screen.findByType(PageHeaderMenu).props.actions).not.toContainEqual(expect.objectContaining({ id: 'delete' }));
    });

    it('says why an Account with Home-managed storage cannot open a Team Preset, and opens it when the Home serves it', async () => {
        const team = teamSummaryFixture({ id: 'release-team', name: 'Release Team' });
        const artifacts = teamPresetArtifactBoundary(team, []);
        const shared = { ...createEmptyCustomProfile(), name: 'Team setup' };
        const content = { kind: LAUNCH_PROFILE_ARTIFACT_KIND_V1, profile: shared, secretBindings: {} } as const;
        const header = buildLaunchProfileArtifactHeaderV1(content);
        const { ownerAccountId: _ownerAccountId, ...stored } = createPlainArtifactHttpFixture({
            id: 'release-team-preset', header: { title: shared.name, ...header }, rawHeader: header, title: shared.name,
            body: JSON.stringify(content), isDecrypted: true, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        }, 'alice');
        artifacts.replaceStoredRow({ ...stored, owner: { kind: 'team', teamId: team.id }, ownerDisplayName: team.name,
            access: 'view', canManageGrants: false, canDelete: false, sharedTeamIds: [team.id], sharedWithTeamScope: 'team' });
        artifacts.seedAccountGrant(stored.id, 'alice', 'view');
        // The page's address holds the Preset's own id; the Home only knows the item that contains it.
        let locked: ReturnType<typeof createLockedArtifactHttpHandler> | null = createLockedArtifactHttpHandler({ id: stored.id, kindHint: LAUNCH_PROFILE_ARTIFACT_KIND_V1 });
        const { scope } = await setupAcknowledgedSave({ teams: true, artifacts: { handle: (path, init) => {
            const answer = locked && path.split('?')[0] === '/v1/artifacts' ? Response.json({ items: [locked.row], hasUnclassified: false,
                coverage: { status: 'complete', unclassifiedCount: 0 } }) : locked?.handle(path, init);
            return answer ? Promise.resolve(answer) : artifacts.handle(path, init);
        } } });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: shared.id }} />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('artifacts.browser.locked.plainTitle')));
        expect(screen.getTextContent()).toContain(t('artifacts.browser.locked.plainBody'));
        expect(screen.findByTestId('settings.profiles.detail.notFound')).toBeNull();

        locked = null;
        await act(async () => { publishHomeAccountChange(scope.serverId, [stored.id], { changeKinds: ['artifact'] }); });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(shared.name));
        expect(screen.getTextContent()).not.toContain(t('artifacts.browser.locked.plainTitle'));
    });

    it('saves a Team Preset with a whole-Team Role from the first review page', async () => {
        const team = teamSummaryFixture({ id: 'release-team', name: 'Release Team',
            capabilities: teamCapabilitiesFixture({ manageSettings: true }) });
        const owners: unknown[] = [];
        const artifacts = teamPresetArtifactBoundary(team, owners);
        const reviewCursors: Array<string | null> = [];
        let saving = false;
        const artifact = (id: string, header: Readonly<Record<string, unknown>>) => createPlainArtifactHttpFixture({
            id, header: { title: id, ...header }, rawHeader: header, title: id, isDecrypted: true,
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        }, 'alice');
        const role = artifact('team-role', { kind: ROLE_ARTIFACT_KIND_V1, name: 'Team reviewer' });
        const groupRole = artifact('group-role', { kind: ROLE_ARTIFACT_KIND_V1, name: 'Group reviewer' });
        const crew = artifact('team-crew', { kind: CREW_ARTIFACT_KIND_V1, title: 'Release Crew', v: 1, marks: [], startable: true });
        const personalRole = artifact('personal-role', { kind: ROLE_ARTIFACT_KIND_V1, name: 'Personal reviewer' });
        await setupAcknowledgedSave({ teams: true, artifacts: { handle: (path, init) => {
            const url = new URL(path, 'https://profile-save.example.test');
            if (url.pathname !== '/v1/artifacts' || (init?.method ?? 'GET') !== 'GET') return artifacts.handle(path, init);
            if (url.searchParams.get('sharedWithTeamId') !== team.id) {
                return Promise.resolve(createArtifactListHttpResponse(url, [personalRole]));
            }
            if (saving && url.searchParams.get('kinds') === JSON.stringify([ROLE_ARTIFACT_KIND_V1])) {
                const cursor = url.searchParams.get('cursor');
                reviewCursors.push(cursor);
                if (cursor) return Promise.resolve(new Response(null, { status: 503 }));
                const limit = Number(url.searchParams.get('limit'));
                const unrelatedRoles = Array.from({ length: limit - 1 }, (_, index) => ({
                    ...artifact(`other-role-${index}`, { kind: ROLE_ARTIFACT_KIND_V1, name: `Unrelated role ${index}` }),
                    sharedWithTeamScope: 'team',
                }));
                // The HTTP adapter derives a continuation from a full page.
                return Promise.resolve(Response.json({
                    items: [{ ...role, sharedWithTeamScope: 'team' }, ...unrelatedRoles],
                    hasUnclassified: false, coverage: { status: 'complete', unclassifiedCount: 0 },
                }));
            }
            return Promise.resolve(Response.json({ items: [
                { ...role, sharedWithTeamScope: 'team' }, { ...groupRole, sharedWithTeamScope: 'group' },
                { ...crew, sharedWithTeamScope: 'team_and_group' },
            ], hasUnclassified: false, coverage: { status: 'complete', unclassifiedCount: 0 } }));
        } } });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'draft', cloneFrom: null }} />);
        await screen.pressByTestIdAsync('settings.profiles.draft.owner.trigger');
        const teamOption = `settings.profiles.draft.owner:${team.id}`;
        await vi.waitFor(() => expect(screen.findHostByTestId(teamOption)).not.toBeNull());
        await screen.pressByTestIdAsync(teamOption);
        await screen.pressByTestIdAsync('profile-slim-starts-as');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Team reviewer'));
        expect(screen.getTextContent()).toContain('Release Crew');
        expect(screen.getTextContent()).not.toContain('Personal reviewer');
        expect(screen.getTextContent()).not.toContain('Group reviewer');

        const menu = screen.findAll(node => node.type === DropdownMenu
            && node.props.itemTrigger?.itemProps?.testID === 'profile-slim-starts-as').at(0);
        await act(async () => menu?.props.onSelect(`role:${role.id}`));
        await act(async () => { screen.tree.changeTextByTestId('profile-slim-name', 'Release setup'); });
        const { PageHeader } = await import('@/components/ui/layout/PageHeader');
        saving = true;
        await act(async () => { await screen.findByType(PageHeader).props.primaryAction?.onPress(); });

        expect(reviewCursors).toEqual([null]);
        expect(owners).toEqual([{ kind: 'team', teamId: team.id }]);
        const saved = artifacts.list().map(row => JSON.parse(artifacts.readPlainBody(row.id) ?? 'null'));
        expect(saved).toContainEqual(expect.objectContaining({
            kind: LAUNCH_PROFILE_ARTIFACT_KIND_V1,
            profile: expect.objectContaining({ startsAs: { kind: 'role', roleId: role.id } }),
        }));
    });

    it.each(['clean', 'dirty', 'rail', 'page'] as const)('copies the saved Preset from %s without updating its source', async state => {
        const source = { ...createEmptyCustomProfile(), name: 'Release prep', description: 'Release checklist' };
        const team = teamSummaryFixture({ id: 'release-team', name: 'Release Team',
            capabilities: teamCapabilitiesFixture({ manageSettings: true }) });
        const owners: unknown[] = [];
        const artifacts = teamPresetArtifactBoundary(team, owners);
        const save = await setupAcknowledgedSave({ teams: true, initialRecord: { v: 1, id: source.id,
            definition: { kind: 'inline', profile: source }, enabled: true, promptStack: [], skillSeeds: [], secretBindings: {} },
            artifacts });
        const fromRail = state === 'rail';
        const fromPage = state === 'page';
        const screen = await renderScreen(fromRail ? <ProfileCollectionRail /> : fromPage ? <ProfileSettingsIndex />
            : <ProfileDetailScreen target={{ kind: 'profile', profileId: source.id }} />);
        vi.mocked(Modal.show).mockClear();
        if (fromRail || fromPage) {
            const menuId = fromRail ? `settings.profiles.row.${source.id}.menu` : `profiles-list-row:${source.id}.menu`;
            await vi.waitFor(() => expect(screen.findByTestId(menuId)).toBeTruthy());
            await screen.pressByTestIdAsync(menuId);
            await screen.pressByTestIdAsync(`${menuId}.copyTo`);
        } else {
            const menu = await vi.waitFor(() => {
                const node = screen.findAll((candidate) => candidate.props.testID === 'settings.profiles.detail.menu'
                    && Array.isArray(candidate.props.actions)).at(0);
                expect(node).toBeDefined();
                return node!;
            });
            if (state === 'dirty') {
                await act(async () => { screen.tree.changeTextByTestId('profile-slim-description', 'Local release notes'); });
                expect(navigation.dirty).toBe(true);
            }
            await act(async () => { await menu.props.actions.find((action: { id: string }) => action.id === 'copyTo')?.onSelect(); });
        }
        const sheet = await vi.waitFor(() => {
            const opened = vi.mocked(Modal.show).mock.lastCall?.[0];
            expect(opened?.chrome?.testID).toBe('artifact-copy-destination');
            return opened;
        });
        if (!sheet?.component) throw new Error('Copy to must open the destination sheet');
        const destination = await renderScreen(React.createElement(sheet.component, { ...sheet.props, onClose: () => {} }));
        const option = `artifact-copy-destination:${team.id}`;
        await vi.waitFor(() => expect(destination.findByTestId(option)).toBeTruthy());
        await destination.pressByTestIdAsync(option);
        await destination.pressByTestIdAsync('artifact-copy-destination.copy');
        await vi.waitFor(() => expect(owners).toEqual([{ kind: 'team', teamId: team.id }]));
        const copied = await vi.waitFor(() => {
            const bodies = artifacts.list().map(row => JSON.parse(artifacts.readPlainBody(row.id) ?? 'null'))
                .filter(body => body?.kind === LAUNCH_PROFILE_ARTIFACT_KIND_V1);
            expect(bodies).toHaveLength(1);
            return bodies[0].profile;
        });
        expect(copied.id).not.toBe(source.id);
        expect(copied.description).toBe(source.description);
        if (state === 'dirty') {
            const keepEditing = await vi.waitFor(() => {
                const button = alerts.mock.calls.at(-1)?.[2]?.find(entry => entry.text === t('common.keepEditing'));
                expect(button).toBeDefined();
                return button!;
            });
            await act(async () => { keepEditing.onPress?.(); });
            expect(navigation.replace).not.toHaveBeenCalled();
            expect(navigation.dirty).toBe(true);
            expect(screen.findByTestId('profile-slim-description')?.props.value).toBe('Local release notes');
        } else if (fromRail || fromPage) {
            expect(navigation.push.mock.lastCall?.[0]).toBe(`/settings/profiles/${copied.id}`);
        } else {
            expect(navigation.replace).toHaveBeenCalledWith(`/settings/profiles/${copied.id}`, undefined);
        }
        expect(save.writtenId()).toBeNull();
    });

    it.each(['Preset detail', 'Crew linked offer'] as const)('explains why Publish preset is turned off in %s', async presentation => {
        const source = { ...createEmptyCustomProfile(), name: 'Release prep' };
        const { scope } = await setupAcknowledgedSave({ publishTurnedOff: true, initialRecord: {
            v: 1, id: source.id, definition: { kind: 'inline', profile: source },
            enabled: true, promptStack: [], skillSeeds: [], secretBindings: {},
        } });
        const message = t('actionConfirmations.turnedOffUnnamedMessage');
        if (presentation === 'Preset detail') {
            const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: source.id }} />);
            const menu = await vi.waitFor(() => {
                const node = screen.findAll(candidate => candidate.props.testID === 'settings.profiles.detail.menu'
                    && Array.isArray(candidate.props.actions)).at(0);
                expect(node).toBeDefined();
                return node!;
            });
            const share = menu.props.actions.find((action: { id: string }) => action.id === 'share');
            expect(share).toBeDefined();
            await act(async () => { await share.onSelect(); });
            expect(alerts).toHaveBeenCalledWith(t('roles.profiles.shareFailedTitle'), message);
            return;
        }

        const { useLinkedDocumentShareOffer } = await import('@/components/sharing/documents/useLinkedDocumentShareOffer');
        const linked = {
            status: 'ready',
            rows: [{ ref: source.id, kind: LAUNCH_PROFILE_ARTIFACT_KIND_V1, presetId: source.id, title: source.name }],
            audience: [{ kind: 'account', accountId: 'bob' }],
            nextCursor: null,
            dismiss: () => {}, retry: () => {}, loadMore: () => {},
        } satisfies NonNullable<Parameters<typeof useLinkedDocumentShareOffer>[0]['linked']>;
        let observed: ReturnType<typeof useLinkedDocumentShareOffer>['offer'];
        function LinkedOffer() {
            const { offer, run } = useLinkedDocumentShareOffer({ scope, kind: CREW_ARTIFACT_KIND_V1, linked, grants: [] });
            observed = offer;
            return run;
        }
        await renderScreen(<LinkedOffer />);
        await act(async () => { observed?.choices[0]?.share?.(); });
        await vi.waitFor(() => expect(observed?.choices[0]?.issue).toMatchObject({
            code: 'action_disabled', message, actionFailure: { errorCode: 'action_disabled' },
        }));
    });

    // A disabled Save says why, from the same decision that disables it.
    const saveHint = (screen: Awaited<ReturnType<typeof renderScreen>>) => {
        const button = screen.findHostByTestId('settings.profiles.detail.save');
        return button?.props.accessibilityHint ?? button?.props['aria-description'] ?? null;
    };

    it('tells a new draft its disabled Save needs a name, and drops the reason once it has one', async () => {
        await setupAcknowledgedSave();
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'draft', cloneFrom: null }} />);
        expect(saveHint(screen)).toBe(t('profilesPage.saveNeedsName'));
        await act(async () => { screen.tree.changeTextByTestId('profile-slim-name', 'Research'); });
        expect(saveHint(screen)).toBeNull();
    });

    it('tells a saved profile its disabled Save has no changes to save', async () => {
        const source = { ...createEmptyCustomProfile(), name: 'Research' };
        const record: ProfileRecordV1 = { v: 1, id: source.id, definition: { kind: 'inline', profile: source },
            enabled: true, promptStack: [], skillSeeds: [], secretBindings: {} };
        await setupAcknowledgedSave({ initialRecord: record });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: source.id }} />);
        await vi.waitFor(() => expect(saveHint(screen)).toBe(t('profilesPage.saveNoChanges')));
    });

    it('awaits the pending catalog through the canonical save owner without refusing the new draft', async () => {
        const save = await setupAcknowledgedSave({ holdInitialCatalog: true });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'draft', cloneFrom: null }} />);
        await act(async () => { screen.tree.changeTextByTestId('profile-slim-name', 'Research'); });
        await act(async () => { screen.tree.pressByTestId('settings.profiles.detail.save'); });
        expect(save.writtenId()).toBeNull();
        expect(alerts).not.toHaveBeenCalled();
        await act(async () => { save.loadCatalog(); });
        await vi.waitFor(() => expect(save.writtenId()).not.toBeNull());
        await act(async () => { save.acknowledge(); });
        await vi.waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(`/settings/profiles/${save.writtenId()}`, undefined));
        expect(alerts).not.toHaveBeenCalled();
    });

    it('names the Crews that use a Preset on its detail page before deletion', async () => {
        const source = { ...createEmptyCustomProfile(), name: 'Release prep' };
        const target = { kind: 'profile', profileId: source.id } as const;
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'alice', encryptionMode: 'plain' });
        const save = await setupAcknowledgedSave({ artifacts, initialRecord: {
            v: 1, id: source.id, definition: { kind: 'inline', profile: source },
            enabled: true, promptStack: [], skillSeeds: [], secretBindings: {},
        } });
        const execute = createFrontDoorActionExecute();
        const caller = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: save.scope.serverId, expectedAccountId: save.scope.accountId } as const;
        for (const [name, usesPreset] of [['Release Crew', true], ['Research Crew', false]] as const) {
            const result = await execute(CREW_CREATE_ACTION_ID_V1, { crew: { name, members: [
                { rowId: 'review', as: 'session', label: 'Reviewer', job: '',
                    ...(usesPreset ? { setup: { kind: 'preset', presetId: source.id, presetName: source.name } } : {}) },
            ] } }, caller);
            if (!result.ok) throw new Error(`Crew create was refused: ${result.errorCode}`);
        }
        const screen = await renderScreen(<ProfileDetailScreen target={target} />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(
            t('roles.settings.usedByCrews', { count: 1, names: 'Release Crew' }),
        ));
        expect(screen.getTextContent()).not.toContain('Research Crew');
        await screen.unmount();
    });

    it('saves and reopens a Crew selected from the Preset Starts as catalog', async () => {
        const source = { ...createEmptyCustomProfile(), name: 'Release prep' };
        const target = { kind: 'profile', profileId: source.id } as const;
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'alice', encryptionMode: 'plain' });
        const save = await setupAcknowledgedSave({ artifacts, initialRecord: {
            v: 1, id: source.id, definition: { kind: 'inline', profile: source },
            enabled: true, promptStack: [], skillSeeds: [], secretBindings: {},
        } });
        const execute = createFrontDoorActionExecute();
        const name = 'Release Crew';
        const result = await execute(CREW_CREATE_ACTION_ID_V1, {
            crew: { name, lead: { rowId: 'lead', as: 'session', label: 'Coordinator', job: '' }, members: [] },
        }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: save.scope.serverId, expectedAccountId: save.scope.accountId });
        if (!result.ok) throw new Error(`Crew create was refused: ${result.errorCode}`);
        const { crewId } = CrewActionOutputSchemasV1[CREW_CREATE_ACTION_ID_V1].parse(result.result);

        const screen = await renderScreen(<ProfileDetailScreen target={target} />);
        await screen.pressByTestIdAsync('profile-slim-starts-as');
        const option = `profile-slim-starts-as:crew:${crewId}`;
        await vi.waitFor(() => expect(screen.findHostByTestId(option)).not.toBeNull());
        await screen.pressByTestIdAsync(option);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(name));
        expect(save.writtenId()).toBeNull();

        await act(async () => { screen.tree.pressByTestId('settings.profiles.detail.save'); });
        await vi.waitFor(() => expect(save.writtenId()).toBe(source.id));
        expect(save.writtenRecord()?.definition).toMatchObject({ kind: 'inline',
            profile: { startsAs: { kind: 'crew', crewId } } });
        await act(async () => { save.acknowledge(); });
        await vi.waitFor(() => expect(save.catalog()?.data?.find(row => row.record.id === source.id)).toMatchObject({ revision: 2 }));
        await screen.unmount();

        const reopened = await renderScreen(<ProfileDetailScreen target={target} />);
        await vi.waitFor(() => expect(reopened.getTextContent()).toContain(name));
        expect(save.writtenId()).toBe(source.id);
    });

    it('saves one Automation through the Preset draft and reopens it after the Home acknowledgement', async () => {
        const source = { ...createEmptyCustomProfile(), name: 'Release prep' };
        const target = { kind: 'profile', profileId: source.id } as const;
        const save = await setupAcknowledgedSave({ initialRecord: {
            v: 1, id: source.id, definition: { kind: 'inline', profile: source },
            enabled: true, promptStack: [], skillSeeds: [], secretBindings: {},
        } });
        const screen = await renderScreen(<ProfileDetailScreen target={target} />);
        const openAutomation = 'settings.presets.detail.automations.open';
        expect(screen.findHostByTestId(openAutomation)).toBeNull();
        await addPresetSetting(screen, 'automations');
        expect(screen.findHostByTestId(openAutomation)).not.toBeNull();
        await screen.pressByTestIdAsync(openAutomation);
        const prompt = 'Summarize what changed';
        await act(async () => { screen.tree.changeTextByTestId('new-session-automation-then', prompt); });
        await screen.pressByTestIdAsync('new-session-automation-add');
        expect(save.writtenRecord()).toBeNull();

        await act(async () => { screen.tree.pressByTestId('settings.profiles.detail.save'); });
        await vi.waitFor(() => expect(save.writtenRecord()?.definition).toMatchObject({
            kind: 'inline', profile: { automations: [{
                trigger: { kind: 'sessionLifecycle', enabled: true },
                target: { kind: 'inline' },
            }] },
        }));
        const savedBody = save.writtenRecord()?.definition;
        if (savedBody?.kind !== 'inline') throw new Error('Expected the saved inline Preset');
        const automations = 'automations' in savedBody.profile ? savedBody.profile.automations : undefined;
        const savedTriggers = z.array(SessionInitialTriggerV1Schema).parse(automations);
        const savedTrigger = savedTriggers[0]!.trigger;
        expect(JSON.stringify(savedTriggers)).toContain(prompt);
        expect(save.writtenId()).toBe(source.id);
        await act(async () => { save.acknowledge(); });
        await vi.waitFor(() => expect(save.catalog()?.data?.find(row => row.record.id === source.id)).toMatchObject({ revision: 2 }));
        await screen.unmount();

        const reopened = await renderScreen(<ProfileDetailScreen target={target} />);
        await vi.waitFor(() => expect(reopened.getTextContent()).toContain(formatTriggerSetSummary([savedTrigger])));
        expect(save.writtenId()).toBe(source.id);
    });

    it.each(['pristine', 'dirty'] as const)('refreshes an open Preset from peer changes while the editor is %s', async state => {
        const source = { ...createEmptyCustomProfile(), name: 'Before', description: 'Original text' };
        const record = (profile: typeof source): ProfileRecordV1 => ({ v: 1, id: source.id, definition: { kind: 'inline', profile },
            enabled: true, promptStack: [], skillSeeds: [], secretBindings: {} });
        const save = await setupAcknowledgedSave({ initialRecord: record(source) });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: source.id }} />);
        expect(screen.findByTestId('profile-slim-name')?.props.value).toBe('Before');
        if (state === 'dirty') await act(async () => { screen.tree.changeTextByTestId('profile-slim-description', 'My draft'); });
        save.changeElsewhere(record({ ...source, name: 'Peer title', description: 'Peer text' }));
        await act(async () => { await refreshProfileCatalog(save.scope); });
        expect(screen.findByTestId('profile-slim-name')?.props.value).toBe(state === 'pristine' ? 'Peer title' : 'Before');
        expect(screen.findByTestId('profile-slim-description')?.props.value).toBe(state === 'pristine' ? 'Peer text' : 'My draft');
        save.removeElsewhere(source.id);
        await act(async () => { await refreshProfileCatalog(save.scope); });
        expect(screen.findByTestId('settings.profiles.detail.notFound')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('profilesPage.notFoundDescription'));
        if (state === 'dirty') {
            expect(screen.findByTestId('profile-slim-description')?.props.value).toBe('My draft');
            expect(save.writtenId()).toBeNull();
        } else {
            expect(screen.findByTestId('profile-slim-name')).toBeNull();
        }
    });

    it.each(['keep mine', 'discard'] as const)('offers a way on after the Preset was changed elsewhere: %s', async choice => {
        const source = { ...createEmptyCustomProfile(), name: 'Release prep', description: 'First' };
        const record = (profile: typeof source): ProfileRecordV1 => ({ v: 1, id: source.id, definition: { kind: 'inline', profile },
            enabled: true, promptStack: [], skillSeeds: [], secretBindings: {} });
        const save = await setupAcknowledgedSave({ initialRecord: record(source) });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: source.id }} />);
        await act(async () => { screen.tree.changeTextByTestId('profile-slim-description', 'Typed by me'); });
        save.changeElsewhere(record({ ...source, name: 'Renamed elsewhere', description: 'Changed elsewhere' }));
        await act(async () => { screen.tree.pressByTestId('settings.profiles.detail.save'); });

        const refusal = 'settings.profiles.detail.saveRefusal';
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('profilesPage.saveConflictTitle')));
        expect(screen.findByTestId('profile-slim-description')?.props.value).toBe('Typed by me');
        if (choice === 'discard') {
            await screen.pressByTestIdAsync(`${refusal}.secondaryAction`);
            await vi.waitFor(() => expect(screen.findByTestId('profile-slim-description')?.props.value).toBe('Changed elsewhere'));
            expect(screen.findByTestId('profile-slim-name')?.props.value).toBe('Renamed elsewhere');
        } else {
            await screen.pressByTestIdAsync(`${refusal}.action`);
            await act(async () => { save.acknowledge(); });
            await vi.waitFor(() => expect(save.catalog()?.data?.find(row => row.record.id === source.id)).toMatchObject({ revision: 3 }));
            // Only what was typed here is written; the name changed elsewhere stays.
            expect(save.writtenRecord()?.definition).toMatchObject({ kind: 'inline',
                profile: { name: 'Renamed elsewhere', description: 'Typed by me' } });
        }
        await vi.waitFor(() => expect(screen.findByTestId(refusal)).toBeNull());
    });

    it('acknowledges the edited Profile while its display catalog HTTP refresh remains held', async () => {
        const source = { ...createEmptyCustomProfile(), name: 'Research' };
        const record: ProfileRecordV1 = { v: 1, id: source.id, definition: { kind: 'inline', profile: source },
            enabled: true, promptStack: [], skillSeeds: [], secretBindings: { MASKED: null } };
        const save = await setupAcknowledgedSave({ initialRecord: record });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: source.id }} />);
        await act(async () => { screen.tree.changeTextByTestId('profile-slim-description', 'Reads papers'); });
        const refresh = save.holdDisplayRefresh();
        let refreshSettled = false;
        void refresh.completed.then(() => { refreshSettled = true; });
        try {
            await act(async () => { await refresh.started; });
            expect(save.catalog()).toMatchObject({ catalog: { status: 'loading' }, stale: true, dataComplete: true });
            await act(async () => { screen.tree.pressByTestId('settings.profiles.detail.save'); });
            await waitForHomeGovernance(() => expect(save.writtenId()).toBe(source.id));
            expect(save.writtenRecord()).toMatchObject({ secretBindings: { MASKED: null },
                definition: { profile: { name: 'Research', description: 'Reads papers' } } });
            expect(refreshSettled).toBe(false);
            await act(async () => { save.acknowledge(); });
            await vi.waitFor(() => expect(screen.tree.findByTestId('profile-slim-description')?.props.value).toBe('Reads papers'));
            await vi.waitFor(() => expect(navigation.dirty).toBe(false));
            expect(save.catalog()?.data?.find(row => row.record.id === source.id)).toMatchObject({ revision: 2,
                record: { secretBindings: { MASKED: null }, definition: { profile: { name: 'Research', description: 'Reads papers' } } } });
            expect(refreshSettled).toBe(false);
            expect(alerts).not.toHaveBeenCalled();
        } finally {
            await act(async () => { refresh.release(); await refresh.completed; });
        }
    });

    it('preserves the draft without writing when pending catalog hydration fails', async () => {
        const save = await setupAcknowledgedSave({ holdInitialCatalog: true });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'draft', cloneFrom: null }} />);
        await act(async () => { screen.tree.changeTextByTestId('profile-slim-name', 'Research'); });
        await act(async () => { screen.tree.pressByTestId('settings.profiles.detail.save'); });
        await act(async () => { save.failCatalog(); });
        // The editor explains a refused save in place, beside the draft it keeps.
        await vi.waitFor(() => expect(screen.tree.findByTestId('settings.profiles.detail.saveRefusal')).not.toBeNull());
        expect(alerts).not.toHaveBeenCalled();
        expect(save.writtenId()).toBeNull();
        expect(navigation.replace).not.toHaveBeenCalled();
        expect(screen.tree.findByTestId('profile-slim-name')?.props.value).toBe('Research');
        expect(navigation.dirty).toBe(true);
    });

    it('does not admit a pending save after its Account lifetime retires', async () => {
        const save = await setupAcknowledgedSave({ holdInitialCatalog: true });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'draft', cloneFrom: null }} />);
        await act(async () => { screen.tree.changeTextByTestId('profile-slim-name', 'Research'); });
        await act(async () => { screen.tree.pressByTestId('settings.profiles.detail.save'); });
        await act(async () => { await save.retire(); save.loadCatalog(); });
        // The editor leaves with its Account.
        await waitForHomeGovernance(() => expect(screen.tree.findByTestId('settings.profiles.detail.save')).toBeNull());
        expect(save.writtenId()).toBeNull();
        expect(navigation.replace).not.toHaveBeenCalled();
    });

    it.each(['detail', 'composer'] as const)('waits for the clone source on first hydration in the %s editor', async editor => {
        const source = createEmptyCustomProfile();
        source.name = 'Research';
        const record: ProfileRecordV1 = { v: 1, id: source.id, definition: { kind: 'inline', profile: source },
            enabled: false, promptStack: [], skillSeeds: [], secretBindings: { API_KEY: null } };
        const save = await setupAcknowledgedSave({ initialRecord: record, holdInitialCatalog: true });
        routeParams.cloneFromProfileId = source.id;
        const screen = await renderScreen(editor === 'detail'
            ? <ProfileDetailScreen target={{ kind: 'draft', cloneFrom: source.id }} />
            : <HeaderHeightContext.Provider value={0}><ProfileEditScreen /></HeaderHeightContext.Provider>);
        expect(screen.tree.findByTestId('profile-slim-name') === null).toBe(true);
        expect(screen.tree.findByTestId('settings.profiles.detail.notFound') === null).toBe(true);
        await act(async () => { save.loadCatalog(); });
        await vi.waitFor(() => expect(screen.tree.findByTestId('profile-slim-name')?.props.value).toBe('Research (Copy)'));
        const form = screen.tree.findByType(LaunchProfileEditForm);
        const copiedId: string = form.props.profile.id;
        expect(copiedId).not.toBe(source.id);
        expect(form.props.profile.enabled).toBe(false);
        expect(form.props.profile.artifactId).toBeUndefined();
        await act(async () => { screen.tree.changeTextByTestId('profile-slim-name', 'My research'); });
        let refresh: Promise<void> = Promise.resolve();
        await act(async () => { refresh = save.refreshWhilePending(); });
        expect(screen.tree.findByTestId('profile-slim-name')?.props.value).toBe('My research');
        await act(async () => { save.loadCatalog(); await refresh; });
        expect(screen.tree.findByType(LaunchProfileEditForm).props.profile.id).toBe(copiedId);
        expect(screen.tree.findByTestId('profile-slim-name')?.props.value).toBe('My research');
    });

    it('initializes a clone from the retained source after its pending refresh settles', async () => {
        const source = { ...createEmptyCustomProfile(), name: 'Research' };
        const save = await setupAcknowledgedSave({ initialRecord: { v: 1, id: source.id,
            definition: { kind: 'inline', profile: source }, enabled: true, promptStack: [], skillSeeds: [], secretBindings: {} } });
        const refresh = save.refreshWhilePending();
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'draft', cloneFrom: source.id }} />);
        expect(screen.tree.findByTestId('settings.profiles.detail.notFound') === null).toBe(true);
        await act(async () => { save.loadCatalog(); await refresh; });
        await vi.waitFor(() => expect(screen.tree.findByTestId('profile-slim-name')?.props.value).toBe('Research (Copy)'));
    });

    it('uses the shared access copy for a Preset link this Account has never been able to open', async () => {
        const save = await setupAcknowledgedSave({ holdInitialCatalog: true });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: 'private-preset' }} />);
        await act(async () => { save.loadCatalog(); });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('artifacts.browser.locked.goneTitle')));
        expect(screen.getTextContent()).toContain(t('artifacts.browser.locked.goneBody'));
        expect(screen.getTextContent()).not.toContain(t('profilesPage.notFoundDescription'));
    });

    it('reports a genuinely missing clone after hydration and never offers an empty copy', async () => {
        const save = await setupAcknowledgedSave({ holdInitialCatalog: true });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'draft', cloneFrom: 'missing-profile' }} />);
        expect(screen.tree.findByTestId('profile-slim-name')).toBeNull();
        expect(screen.tree.findByTestId('settings.profiles.detail.notFound')).toBeNull();
        await act(async () => { save.loadCatalog(); });
        await vi.waitFor(() => expect(screen.tree.findByTestId('settings.profiles.detail.notFound')).not.toBeNull());
        expect(screen.tree.findByTestId('profile-slim-name')).toBeNull();
    });

    it.each(['profile', 'clone'] as const)('keeps a failed %s read distinct from absence and retries the same source', async kind => {
        const source = { ...createEmptyCustomProfile(), name: 'Research' };
        const save = await setupAcknowledgedSave({ holdInitialCatalog: true, initialRecord: { v: 1, id: source.id,
            definition: { kind: 'inline', profile: source }, enabled: true, promptStack: [], skillSeeds: [], secretBindings: {} } });
        const screen = await renderScreen(<ProfileDetailScreen target={kind === 'profile'
            ? { kind: 'profile', profileId: source.id } : { kind: 'draft', cloneFrom: source.id }} />);
        expect(screen.tree.findByTestId('settings.profiles.detail.loading')).not.toBeNull();
        await act(async () => { save.failCatalog(); });
        await vi.waitFor(() => expect(screen.tree.findByTestId('settings.profiles.detail.unavailable')).not.toBeNull());
        expect(screen.tree.findByTestId('settings.profiles.detail.notFound')).toBeNull();
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const failure = screen.tree.findByType(SurfaceStateCard);
        // Keep the reader's typed HTTP503 reason intact through the refusal presenter.
        expect(failure.props.diagnosticCode).toBe('unreachable');
        expect(failure.props.action).toMatchObject({ label: expect.any(String), onPress: expect.any(Function) });
        save.recoverCatalog();
        await act(async () => { await failure.props.action.onPress(); });
        await vi.waitFor(() => expect(screen.tree.findByTestId('profile-slim-name')?.props.value)
            .toBe(kind === 'profile' ? 'Research' : 'Research (Copy)'));
        expect(screen.tree.findByTestId('settings.profiles.detail.unavailable')).toBeNull();
    });

    it('keeps a saved-profile lookup loading until hydration can prove whether it exists', async () => {
        const source = { ...createEmptyCustomProfile(), name: 'Research' };
        const save = await setupAcknowledgedSave({ holdInitialCatalog: true, initialRecord: { v: 1, id: source.id,
            definition: { kind: 'inline', profile: source }, enabled: true, promptStack: [], skillSeeds: [], secretBindings: {} } });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'profile', profileId: source.id }} />);
        expect(screen.tree.findByTestId('settings.profiles.detail.loading')).not.toBeNull();
        expect(screen.tree.findByTestId('settings.profiles.detail.notFound') === null).toBe(true);
        await act(async () => { save.loadCatalog(); });
        await vi.waitFor(() => expect(screen.tree.findByTestId('profile-slim-name')?.props.value).toBe('Research'));
    });

    it('does not recreate an intentionally discarded draft on a later catalog publication', async () => {
        const save = await setupAcknowledgedSave();
        const draftId = 'discarded-by-an-agent';
        routeParams.newProfile = { draftId };
        onTestFinished(() => { routeParams.newProfile = undefined; });
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'draft', cloneFrom: null }} />);
        await act(async () => { screen.tree.changeTextByTestId('profile-slim-name', 'Research'); });
        await act(async () => { expect(await discardMountedProfileDraft(save.scope, draftId)).toEqual({ status: 'discarded', draftId }); });
        expect(navigation.replace).toHaveBeenCalledWith('/settings/profiles', undefined);
        let refresh: Promise<void> = Promise.resolve();
        await act(async () => { refresh = save.refreshWhilePending(); });
        await act(async () => { save.loadCatalog(); await refresh; });
        expect(screen.tree.findByTestId('profile-slim-name')).toBeNull();
    });

    it.each([
        { kind: 'new', laterDescription: 'Reads papers and books' },
        { kind: 'composer', laterDescription: 'Reads papers and books' },
        { kind: 'saved', laterDescription: 'Reads papers and books' },
        { kind: 'saved', laterDescription: '' },
    ])('keeps edits made during a $kind Preset save (later description: "$laterDescription")', async ({ kind, laterDescription }) => {
        const source = { ...createEmptyCustomProfile(), name: 'Research' };
        const save = await setupAcknowledgedSave(kind === 'saved' ? { initialRecord: {
            v: 1, id: source.id, definition: { kind: 'inline', profile: source },
            enabled: true, promptStack: [], skillSeeds: [], secretBindings: {},
        } } : {});
        const screen = await renderScreen(kind === 'composer'
            ? <HeaderHeightContext.Provider value={0}><ProfileEditScreen /></HeaderHeightContext.Provider>
            : <ProfileDetailScreen target={kind === 'saved'
                ? { kind: 'profile', profileId: source.id } : { kind: 'draft', cloneFrom: null }} />);
        const saveButton = kind === 'composer' ? 'profile-edit-save' : 'settings.profiles.detail.save';
        await act(async () => {
            screen.tree.changeTextByTestId('profile-slim-name', 'Research');
            screen.tree.changeTextByTestId('profile-slim-description', 'Reads papers');
        });
        await act(async () => { screen.tree.pressByTestId(saveButton); });
        await vi.waitFor(() => expect(save.writtenRecord()?.definition).toMatchObject({
            kind: 'inline', profile: { description: 'Reads papers' },
        }));
        const id = save.writtenId()!;
        await act(async () => { screen.tree.changeTextByTestId('profile-slim-description', laterDescription); });
        await act(async () => { save.acknowledge(); });
        await vi.waitFor(() => expect(save.catalog()?.data?.find(row => row.record.id === id)?.revision)
            .toBe(kind === 'saved' ? 2 : 1));
        expect(navigation.replace).not.toHaveBeenCalled();
        expect(navigation.back).not.toHaveBeenCalled();
        expect(navigation.dispatch).not.toHaveBeenCalled();
        expect(screen.findByTestId('profile-slim-description')?.props.value).toBe(laterDescription);
        expect(navigation.dirty).toBe(true);
        await act(async () => { navigation.beforeRemove?.({ data: { action: { type: 'GO_BACK' } } }); });
        await act(async () => {
            alerts.mock.calls.at(-1)?.[2]?.find(button => button.text === t('common.keepEditing'))?.onPress?.();
        });
        expect(navigation.dispatch).not.toHaveBeenCalled();
        await act(async () => { screen.tree.pressByTestId(saveButton); });
        await vi.waitFor(() => {
            const definition = save.writtenRecord()?.definition;
            expect(definition?.kind).toBe('inline');
            if (definition?.kind !== 'inline') throw new Error('Expected the written inline Preset');
            expect(definition.profile.id).toBe(id);
            expect(definition.profile.description ?? '').toBe(laterDescription);
        });
        await act(async () => { save.acknowledge(); });
        await vi.waitFor(() => expect(save.catalog()?.data?.find(row => row.record.id === id)?.revision)
            .toBe(kind === 'saved' ? 3 : 2));
        expect(navigation.dirty).toBe(false);
    });

    it('keeps the real detail draft dirty until its row HTTP acknowledgement, then selects the created profile', async () => {
        const save = await setupAcknowledgedSave();
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'draft', cloneFrom: null }} />);
        await act(async () => { screen.tree.changeTextByTestId('profile-slim-name', 'Research'); });
        await act(async () => { screen.tree.pressByTestId('settings.profiles.detail.save'); });
        await vi.waitFor(() => expect(save.writtenId()).not.toBeNull());
        expect(save.writtenRecord()).toMatchObject({ id: save.writtenId(), definition: { kind: 'inline', profile: { name: 'Research' } } });
        expect(screen.tree.findByTestId('profile-slim-name')?.props.value).toBe('Research');
        expect(navigation.dirty).toBe(true);
        expect(navigation.replace).not.toHaveBeenCalled();
        await act(async () => { save.acknowledge(); });
        await vi.waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(`/settings/profiles/${save.writtenId()}`, undefined));
        expect(alerts).not.toHaveBeenCalled();
    });

    it('returns the acknowledged Profile row to the existing New Session composer without replacing its route', async () => {
        const save = await setupAcknowledgedSave();
        const screen = await renderScreen(<HeaderHeightContext.Provider value={0}><ProfileEditScreen /></HeaderHeightContext.Provider>);
        await act(async () => { screen.tree.changeTextByTestId('profile-slim-name', 'Research'); });
        await act(async () => { screen.tree.pressByTestId('profile-edit-save'); });
        await vi.waitFor(() => expect(save.writtenId()).not.toBeNull());
        expect(save.writtenRecord()).toMatchObject({ id: save.writtenId(), definition: { kind: 'inline', profile: { name: 'Research' } } });
        expect(navigation.dirty).toBe(true);
        expect(navigation.dispatch).not.toHaveBeenCalled();
        expect(navigation.back).not.toHaveBeenCalled();
        await act(async () => { save.acknowledge(); });
        await vi.waitFor(() => expect(navigation.dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: 'SET_PARAMS', source: 'composer', payload: { params: expect.objectContaining({ profileId: save.writtenId() }) },
        })));
        expect(navigation.back).toHaveBeenCalled();
        expect(navigation.replace).not.toHaveBeenCalled();
        expect(alerts).not.toHaveBeenCalled();
    });

    it('retains the detail draft and guard when the canonical row owner refuses the save', async () => {
        const save = await setupAcknowledgedSave();
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'draft', cloneFrom: null }} />);
        await act(async () => { screen.tree.changeTextByTestId('profile-slim-name', 'Research'); });
        await act(async () => { screen.tree.pressByTestId('settings.profiles.detail.save'); });
        await vi.waitFor(() => expect(save.writtenId()).not.toBeNull());
        await act(async () => { save.refuse(); });
        await vi.waitFor(() => expect(screen.tree.findByTestId('settings.profiles.detail.saveRefusal')).not.toBeNull());
        expect(alerts).not.toHaveBeenCalled();
        expect(screen.tree.findByTestId('profile-slim-name')?.props.value).toBe('Research');
        expect(navigation.dirty).toBe(true);
        expect(navigation.replace).not.toHaveBeenCalled();
    });

    it('awaits Save on exit and continues the original removal instead of selecting the new profile', async () => {
        const save = await setupAcknowledgedSave();
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'draft', cloneFrom: null }} />);
        await act(async () => { screen.tree.changeTextByTestId('profile-slim-name', 'Research'); });
        const action = { type: 'GO_BACK', source: 'editor' };
        await act(async () => { navigation.beforeRemove?.({ data: { action } }); });
        const saveButton = alerts.mock.calls.at(-1)?.[2]?.find(button => button.style === 'default');
        expect(saveButton).toBeDefined();
        await act(async () => { saveButton?.onPress?.(); });
        await vi.waitFor(() => expect(save.writtenId()).not.toBeNull());
        expect(navigation.dispatch).not.toHaveBeenCalled();
        expect(navigation.replace).not.toHaveBeenCalled();
        await act(async () => { save.acknowledge(); });
        await vi.waitFor(() => expect(navigation.dispatch).toHaveBeenCalledWith(action));
        expect(navigation.replace).not.toHaveBeenCalled();
    });

    it('does not navigate an editor that unmounted before the HTTP acknowledgement', async () => {
        const save = await setupAcknowledgedSave();
        const screen = await renderScreen(<ProfileDetailScreen target={{ kind: 'draft', cloneFrom: null }} />);
        await act(async () => { screen.tree.changeTextByTestId('profile-slim-name', 'Research'); });
        let completion: Promise<unknown> = Promise.resolve();
        await act(async () => {
            const saveRef: React.MutableRefObject<(() => boolean | Promise<boolean>) | null> = screen.tree.findByType(LaunchProfileEditForm).props.saveRef;
            completion = Promise.resolve(saveRef.current?.());
        });
        await vi.waitFor(() => expect(save.writtenId()).not.toBeNull());
        await act(async () => { screen.tree.unmount(); });
        await act(async () => { save.acknowledge(); expect(await completion).toBe(false); });
        expect(navigation.replace).not.toHaveBeenCalled();
    });
});
