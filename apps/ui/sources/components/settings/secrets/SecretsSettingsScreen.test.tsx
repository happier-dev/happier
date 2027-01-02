import * as React from 'react';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBrowserClipboardBoundary, installPressBoundClipboardBoundary } from '@/dev/testkit';
import type { SavedSecretCatalogEntryV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { parseSavedSecretCatalogReferenceV1, type SavedSecretResourceMaterialV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { SavedSecretResourceEnvelopeRepairInputV1Schema, SharedSavedSecretCreateInputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { MachinePresetActionOutputSchemasV1, machinePresetActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { ManagedMachinePresetV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { ManagedMachinePresetContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { ManagedListOutputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { ProfileRowsListResponseV1Schema, PROFILE_ROWS_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { REMOTE_HOST_ROWS_ROUTE_V1, RemoteHostCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, McpServerCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, ProviderConnectionsRowReadResponseV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1, ConnectedAccountCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { NOTIFICATION_CHANNELS_ROUTE_V1, NotificationChannelCatalogReadResponseV1Schema } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryRowReadResponseV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import type { IModal } from '@/modal';
import { createManagedResourceDependencyFixture } from '@/dev/testkit/fixtures/managedResourceDependencyFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { readActionFailureDetails } from '@/dev/testkit/fixtures/actionFailureDetails';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { applySavedSecretCatalogPage, resetSavedSecretCatalogSnapshotsForTests } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { clearActiveUnsavedChangesGuard, runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const alert = vi.hoisted(() => vi.fn());
const confirm = vi.hoisted(() => vi.fn<IModal['confirm']>(async () => false));
const writeClipboard = vi.hoisted(() => vi.fn(async (_value: string) => true));
vi.mock('expo-clipboard', () => ({ setStringAsync: writeClipboard }));
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return createReactNavigationNativeMock();
});
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: {
    alert: (...args) => alert(...args), confirm: (...args) => confirm(...args),
} }).module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    router: { canGoBack: vi.fn(() => false) },
}).module);
vi.mock('@/text', async () => {
    const { en } = await import('@/text/translations/en');
    return (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key, params) => {
        if (key === 'secrets.catalog.unavailableName') return en.secrets.catalog.unavailableName;
        if (params && typeof params === 'object') {
            if (key === 'secretsSettings.deleteConfirmTitle' && 'name' in params) return `${key}:${String(params.name)}`;
            if (key === 'secrets.catalog.provenance.sharedBy' && 'owner' in params) return en.secrets.catalog.provenance.sharedBy({ owner: String(params.owner) });
            if ('presets' in params) return `${key}:${String(params.presets)}`;
        }
        return key;
    } });
});
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
await loadSyncSingletonForTests();
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;

function entry(id: string): SavedSecretCatalogEntryV1 {
    return {
        ref: `happier:shared-secret:v1:${id}`, source: 'shared_resource', relationship: 'owner',
        name: id, kind: 'apiKey', encryptionMode: 'plain', owner: null, accessSources: [],
        audience: { accounts: [{ kind: 'account', accountId: 'recipient', name: 'Recipient', firstName: 'Recipient', lastName: null, username: null, avatarUrl: null }], teams: [], groups: [] },
        ownerAccountId: 'account-owner', revision: 3, materialStatus: 'ready', deploymentReferenceState: 'unreferenced',
        capabilities: { use: true, reveal: true, rename: true, rotate: true, manageAccess: true, delete: true },
    };
}

function materialFor(entry: SavedSecretCatalogEntryV1): SavedSecretResourceMaterialV1 {
    const ref = parseSavedSecretCatalogReferenceV1(entry.ref);
    if (ref?.kind !== 'shared_resource') throw new Error('The fixture must name a shared resource');
    return { resourceId: ref.id, encryptionMode: 'plain', entry,
        storedContent: { t: 'plain', v: { v: 1, name: entry.name ?? ref.id, kind: 'apiKey', value: 'test-secret' } },
        recipientEnvelope: null };
}

beforeEach(async () => {
    await harness.reset();
    const { resetSavedSecretCatalogEngineForTests } = await import('@/sync/engine/settings/savedSecretCatalogEngine');
    const { resetTeamActionClientForTests } = await import('@/sync/ops/teams/teamActionClient');
    resetSavedSecretCatalogEngineForTests();
    resetSavedSecretCatalogSnapshotsForTests();
    resetTeamActionClientForTests();
    clearActiveUnsavedChangesGuard();
    alert.mockReset();
    confirm.mockReset().mockResolvedValue(false);
    // A secret's page is the route's `secret`; no test inherits the previous one's.
    (await import('expo-router')).router.setParams({ secret: undefined, add: undefined, serverId: undefined });
    writeClipboard.mockClear();
    installBrowserClipboardBoundary(async text => { await writeClipboard(text); });
    const { Modal } = await import('@/modal');
    vi.mocked(Modal.confirm).mockImplementation(confirm);
    vi.mocked(Modal.alert).mockImplementation(alert);
});
afterEach(async () => { await connection?.dispose(); connection = null; standardCleanup(); clearActiveUnsavedChangesGuard(); });

function answerDeletionCensus(serverId: string): void {
    harness.answer(serverId, machinePresetActionEndpointPathV1('machines.presets.list'), {
        body: MachinePresetActionOutputSchemasV1['machines.presets.list'].parse({ kind: 'listed', presets: [] }),
    });
    harness.answer(serverId, '/v1/machines/managed/actions/list', { body: ManagedListOutputV1Schema.parse({ machines: [] }) });
    harness.answer(serverId, PROFILE_ROWS_ROUTE_V1, { body: ProfileRowsListResponseV1Schema.parse({
        status: 'listed', rows: [], nextCursor: null, complete: true, referenceGuardRevision: 'absent',
        transferControl: { status: 'absent' }, diagnostics: [],
    }) });
    harness.answer(serverId, PROFILE_REFERENCE_GUARD_ROUTE_V1, { body: { status: 'ready', revision: 'absent' } });
    harness.answer(serverId, PROFILE_TRANSFER_ROUTE_V1, { body: { status: 'absent' } });
    harness.answer(serverId, REMOTE_HOST_ROWS_ROUTE_V1, {
        body: RemoteHostCatalogRowReadResponseV1Schema.parse({ status: 'absent' }),
    });
    for (const [route, body] of [
        [NOTIFICATION_CHANNELS_ROUTE_V1, NotificationChannelCatalogReadResponseV1Schema.parse({ status: 'absent' })],
        [MCP_SERVER_CATALOG_ROWS_ROUTE_V1, McpServerCatalogRowReadResponseV1Schema.parse({ status: 'absent' })],
        [ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRowReadResponseV1Schema.parse({ status: 'absent' })],
        [PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, ProviderConnectionsRowReadResponseV1Schema.parse({ status: 'absent' })],
        [`${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/configurations`, ConnectedAccountCatalogRowReadResponseV1Schema.parse({ status: 'absent' })],
        [`${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`, ConnectedAccountCatalogRowReadResponseV1Schema.parse({ status: 'absent' })],
        [`${PROMPT_LIBRARY_ROWS_ROUTE_V1}/registry-sources`, PromptLibraryRowReadResponseV1Schema.parse({ status: 'absent' })],
    ] as const) harness.answer(serverId, route, { body });
}

async function mount(editAccess = true, initializeSync = false, beforeRender?: (scope: ServerAccountScope) => Promise<void>,
    additionalRequestOrigins?: readonly string[]) {
    const serverId = await harness.addHome({ name: 'Secrets Home', serverUrl: 'https://secret-editor.test',
        serverIdentityId: 'srv_secret_editor', accountId: 'account-owner', teamsEnabled: true, currentAccount: true });
    await harness.selectHomes([serverId]);
    if (initializeSync) {
        connection = await restoreServerAccountForTest({ serverUrl: 'https://secret-editor.test', serverIdentityId: 'srv_secret_editor', accountId: 'account-owner',
            credentials: { token: createAccountTokenForTests('account-owner', { currentAccount: true }) },
            additionalRequestOrigins,
            request: (input, init) => harness.request(input, init),
        });
    }
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'account-owner' };
    const entries = [entry('secret-a'), entry('secret-b')];
    const { storage } = await import('@/sync/domains/state/storage');
    if (initializeSync) {
        storage.getState().activateProfileScope(scope);
        await storage.getState().activateSettingsScope(scope);
        storage.getState().applySettings(storage.getState().settings, 1);
    } else storage.setState({ settingsScope: scope, profileScope: scope, settingsVersion: 1 });
    // These continuity cases exercise settled writers. The Account's explicit
    // waiver is persisted at the real policy boundary; it is not a local bypass.
    const settings = { ...storage.getState().settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
        v: 1, approvalWaivedSurfaces: { 'secrets.shared.update': ['ui'], 'secrets.shared.grants.set': ['ui'] },
    }) };
    storage.setState({ settings });
    harness.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 1 } });
    harness.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 1 }) });
    answerDeletionCensus(serverId);
    // The Account's own catalog read lands after the rows applied below, so it answers the same rows.
    harness.answer(serverId, '/v1/account/saved-secrets/resources', { body: { resources: entries } });
    harness.answer(serverId, '/v1/account/saved-secrets/resources/materials', { body: { resources: entries.map(materialFor) } });
    // 55453a58a6a: the page reads metadata; only an explicit value reader asks for materials.
    harness.answer(serverId, '/v1/account/saved-secrets/resources', { body: { resources: entries } });
    await beforeRender?.(scope);
    if (initializeSync) {
        const { readRemoteHostCatalog } = await import('@/sync/api/account/apiRemoteHostCatalog');
        const remoteHosts = await readRemoteHostCatalog(scope);
        expect(remoteHosts, JSON.stringify(remoteHosts)).toMatchObject({ status: 'ready', hosts: [], revision: 'absent' });
    }
    applySavedSecretCatalogPage({ scope, entries, observedAt: 1 });
    const { SecretsSettingsScreen } = await import('./SecretsSettingsScreen');
    const commits = vi.fn<React.ProfilerOnRenderCallback>();
    const screen = await renderScreen(<React.Profiler id="saved-secrets" onRender={commits}><SecretsSettingsScreen /></React.Profiler>);
    if (editAccess) {
        await openSecretPage(entries[0]!.ref);
        await screen.pressByTestIdAsync(`saved-secret:${entries[0]!.ref}:manageAccess`);
        // Removing the recipient from the draft makes the editor dirty; nothing is written yet.
        await screen.pressByTestIdAsync('saved-secret-access-grant-account:recipient');
        await screen.pressByTestIdAsync('saved-secret-access-remove:account:recipient');
    }
    return { screen, scope, entries, commits };
}

async function initializeRemovalSettings(scope: ServerAccountScope, waiveApproval: boolean, waiveWriterApprovals = false, requireDeletionApproval = false) {
    const { storage } = await import('@/sync/domains/state/storage');
    const settings = { ...storage.getState().settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
        v: 1, ...(requireDeletionApproval ? { actions: { 'secrets.shared.delete': { approvalRequiredSurfaces: ['ui'] } } } : {}),
        approvalWaivedSurfaces: {
            ...(waiveApproval ? { 'secrets.shared.delete': ['ui'] } : {}),
            ...(waiveWriterApprovals ? { 'secrets.shared.update': ['ui'], 'secrets.shared.grants.set': ['ui'] } : {}),
        },
    }) };
    storage.setState({ settings });
    let serverContent: unknown = { t: 'plain', v: settings };
    let serverVersion = 1;
    harness.answer(scope.serverId, '/v2/account/settings', { select: input => {
        if (input !== null) {
            const write = AccountSettingsV2UpdateRequestSchema.parse(input);
            expect(write.expectedVersion).toBe(serverVersion);
            serverContent = write.content;
            return { body: { success: true, version: ++serverVersion } };
        }
        return { body: { content: serverContent, version: serverVersion } };
    } });
    harness.answer(scope.serverId, '/v1/account/encryption/currentness', { select: () => ({
        body: createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: serverVersion }),
    }) });
    const { readProfileCatalog } = await import('@/sync/api/account/apiProfileCatalog');
    expect(await readProfileCatalog(scope)).toMatchObject({ status: 'ready' });
    const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
    await act(async () => {
        // Initial Sync normalization can conflict with this fixture's baseline.
        // The actual deletion always uses the settled version without rebasing.
        expect(await getSyncSingleton().mutateAccountSettingsOnce({
            expectedSettingsScope: scope, expectedSettingsVersion: serverVersion, rebaseOnConflict: true,
            // A setState-only policy does not change the real writer's captured
            // Settings baseline. Persist the setup intent through that writer.
            mutate: raw => ({ settings: { ...raw, actionsSettingsV1: settings.actionsSettingsV1 }, value: undefined }),
        })).toMatchObject({ status: 'applied' });
    });
}

describe('Shared Saved Secret person disclosure controller', () => {
    it('shows a permission refusal when the Home refuses disclosure history', async () => {
        const { scope } = await mount(false);
        const { SharedSavedSecretHistory } = await import('@/components/secrets/SharedSavedSecretHistory');
        harness.answer(scope.serverId, '/v1/account/saved-secrets/resources/activity/read', { status: 403, body: { error: 'forbidden' } });
        const history = await renderScreen(<PluginSurfaceFocusEligibilityProvider active={false} presentationActive>
            <SharedSavedSecretHistory scope={scope} resourceId="secret-a" enabled testID="history-refusal" />
        </PluginSurfaceFocusEligibilityProvider>);
        await vi.waitFor(() => expect(history.getTextContent()).toContain('errors.permissionDenied'));
        await history.unmount();
    });

    it.each([false, true])('reads visible disclosure history and pauses while retained hidden (initially presented: %s)', async initiallyPresented => {
        const { scope } = await mount(false);
        const { useSharedSavedSecretActivity } = await import('@/components/secrets/useSharedSavedSecretActivity');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { savedSecretDisclosureActivityEntityIdV1 } = await import('@happier-dev/protocol/account/settings/savedSecretReferenceV1');
        const path = '/v1/account/saved-secrets/resources/activity/read';
        harness.answer(scope.serverId, path, { body: { items: [], nextCursor: null } });
        let presented = initiallyPresented;
        function Wrapper({ children }: React.PropsWithChildren) {
            return <PluginSurfaceFocusEligibilityProvider active={false} presentationActive={presented}>{children}</PluginSurfaceFocusEligibilityProvider>;
        }
        const hook = await renderHook(() => useSharedSavedSecretActivity({ scope, resourceId: 'secret-a', enabled: true }), { wrapper: Wrapper });
        const initialReads = initiallyPresented ? 1 : 0;
        if (initiallyPresented) {
            await vi.waitFor(() => expect(hook.getCurrent().state.status).toBe('ready'));
            presented = false;
            await hook.rerender();
        }
        expect(harness.requestsFor(path)).toHaveLength(initialReads);
        const push = () => publishHomeAccountChange(scope.serverId, [savedSecretDisclosureActivityEntityIdV1('secret-a')],
            { source: 'socket', changeKinds: ['account'] });
        await act(async () => { for (let index = 0; index < 5; index++) push(); });
        expect(harness.requestsFor(path)).toHaveLength(initialReads);
        presented = true;
        await hook.rerender();
        await vi.waitFor(() => expect(hook.getCurrent().state.status).toBe('ready'));
        expect(harness.requestsFor(path)).toHaveLength(initialReads + 1);
        const settled = hook.getCurrent().state;
        presented = false;
        await hook.rerender();
        await act(async () => { for (let index = 0; index < 5; index++) push(); });
        expect(harness.requestsFor(path)).toHaveLength(initialReads + 1);
        expect(hook.getCurrent().state).toBe(settled);
        presented = true;
        await hook.rerender();
        await vi.waitFor(() => expect(harness.requestsFor(path)).toHaveLength(initialReads + 2));
    });
    it('projects the old value hidden on the first new-subject layout before passive cleanup', async () => {
        const { scope, entries } = await mount(false);
        const { useSharedSavedSecretReveal } = await import('@/components/secrets/useSharedSavedSecretReveal');
        harness.answer(scope.serverId, '/v1/account/saved-secrets/resources/activity', { body: { historyEntryId: 'disclosure-entry' } });
        const layouts: string[] = [];
        const hook = await renderHook(({ selected }) => {
            const controller = useSharedSavedSecretReveal({ scope, entry: selected });
            React.useLayoutEffect(() => { if (selected.ref === entries[1]!.ref) layouts.push(controller.state.status); });
            return controller;
        }, { initialProps: { selected: entries[0]! } });
        await act(async () => { await hook.getCurrent().reveal(); });
        expect(hook.getCurrent().state.status).toBe('revealed');
        await hook.rerender({ selected: entries[1]! });
        expect(layouts.length).toBeGreaterThan(0);
        expect(layouts.every(status => status === 'hidden')).toBe(true);
    });

    it('refuses a retired leaf after requested history before it reads the exact body', async () => {
        const { scope, entries } = await mount(false);
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { openSavedSecretDisclosureInContext } = await import('@/sync/ops/settings/savedSecretDisclosure');
        const response = createDeferred<void>();
        const activityPath = '/v1/account/saved-secrets/resources/activity';
        let exactBodyReads = 0;
        harness.answer(scope.serverId, activityPath, { body: { historyEntryId: 'disclosure-entry' }, respondAfter: response.promise });
        harness.answer(scope.serverId, '/v1/account/saved-secrets/resources/materials', { select: (_input, request) => {
            if (new URL(request.url).searchParams.get('requireManage') === 'true') exactBodyReads++;
            return { body: { resources: [materialFor(entries[0]!)] } };
        } });
        const account = await captureLazyActionAccountContext(scope.serverId);
        let current = true;
        try {
            const opened = openSavedSecretDisclosureInContext(account, { ref: entries[0]!.ref, expectedRevision: 3 },
                'host-device', undefined, () => current);
            await vi.waitFor(() => expect(harness.requestsFor(activityPath)).toHaveLength(1));
            current = false;
            response.resolve();
            expect(await opened).toMatchObject({ ok: false, reason: 'changed' });
            expect(exactBodyReads).toBe(0);
        } finally { account.dispose(); response.resolve(); }
    });

    it('reconciles two consumed history pages on an exact Copy push without dropping older siblings', async () => {
        const { scope } = await mount(false);
        const { useSharedSavedSecretActivity } = await import('@/components/secrets/useSharedSavedSecretActivity');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { savedSecretDisclosureActivityEntityIdV1 } = await import('@happier-dev/protocol/account/settings/savedSecretReferenceV1');
        const row = { id: 'history-a', ref: entry('secret-a').ref, resourceRevision: 3, actorDisplayName: 'Owner',
            deviceId: 'device-a', createdAt: '2026-10-27T00:00:00.000Z', outcome: 'displayed' as const,
            copyOutcome: null as 'succeeded' | null, copyRequestedAt: null as string | null };
        const sibling = { ...row, id: 'history-b', createdAt: '2026-10-27T00:00:01.000Z' };
        const older = { ...row, id: 'history-older', createdAt: '2026-10-26T00:00:00.000Z' };
        let rows = [row, sibling];
        let olderRows = [older];
        const path = '/v1/account/saved-secrets/resources/activity/read';
        harness.answer(scope.serverId, path, { select: input => ({ body: input !== null && typeof input === 'object'
            && 'cursor' in input && typeof input.cursor === 'string' && input.cursor
            ? { items: olderRows, nextCursor: 'older-window-cursor' }
            : { items: rows, nextCursor: 'first-page-cursor' } }) });
        let presented = true;
        function Wrapper({ children }: React.PropsWithChildren) {
            return <PluginSurfaceFocusEligibilityProvider active={false} presentationActive={presented}>{children}</PluginSurfaceFocusEligibilityProvider>;
        }
        const hook = await renderHook(() => useSharedSavedSecretActivity({ scope, resourceId: 'secret-a', enabled: true }), { wrapper: Wrapper });
        await vi.waitFor(() => expect(hook.getCurrent().state.status).toBe('ready'));
        await act(async () => { hook.getCurrent().loadMore(); });
        await vi.waitFor(() => {
            const state = hook.getCurrent().state;
            expect(state.status === 'ready' && state.entries.length).toBe(3);
        });
        const before = hook.getCurrent().state;
        if (before.status !== 'ready') throw new Error('Expected visible history');
        const observedReads = harness.requestsFor(path).length;
        await act(async () => { for (let index = 0; index < 20; index++) {
            publishHomeAccountChange(scope.serverId, [savedSecretDisclosureActivityEntityIdV1('secret-b')],
                { source: 'socket', changeKinds: ['account'] });
        } });
        expect(harness.requestsFor(path)).toHaveLength(observedReads);
        rows = [{ ...row, copyOutcome: 'succeeded', copyRequestedAt: '2026-10-27T00:00:02.000Z' }, sibling];
        await act(async () => { publishHomeAccountChange(scope.serverId, [savedSecretDisclosureActivityEntityIdV1('secret-a')],
            { source: 'socket', changeKinds: ['account'] }); });
        await vi.waitFor(() => {
            const after = hook.getCurrent().state;
            expect(after.status === 'ready' && after.entries[0]?.copyOutcome).toBe('succeeded');
        });
        const after = hook.getCurrent().state;
        if (after.status !== 'ready') throw new Error('Expected refreshed visible history');
        expect(after.entries[0]).not.toBe(before.entries[0]);
        expect(after.entries[1]).toBe(before.entries[1]);
        expect(after.entries[2]).toBe(before.entries[2]);
        expect(after.nextCursor).toBe('older-window-cursor');
        // A resource hint names no changed entry: reconcile each consumed page.
        expect(harness.requestsFor(path)).toHaveLength(observedReads + 2);
        presented = false;
        await hook.rerender();
        await act(async () => { publishHomeAccountChange(scope.serverId, [savedSecretDisclosureActivityEntityIdV1('secret-a')],
            { source: 'socket', changeKinds: ['account'] }); });
        expect(harness.requestsFor(path)).toHaveLength(observedReads + 2);
        presented = true;
        await hook.rerender();
        await vi.waitFor(() => expect(harness.requestsFor(path)).toHaveLength(observedReads + 4));
        expect(hook.getCurrent().state).toBe(after);
        expect(JSON.stringify(after)).not.toContain('test-secret');
        olderRows = [{ ...older, copyOutcome: 'succeeded', copyRequestedAt: '2026-10-28T00:00:01.000Z' }];
        await act(async () => { publishHomeAccountChange(scope.serverId, [savedSecretDisclosureActivityEntityIdV1('secret-a')],
            { source: 'socket', changeKinds: ['account'] }); });
        await vi.waitFor(() => {
            const state = hook.getCurrent().state;
            expect(state.status === 'ready' && state.entries.at(-1)?.copyOutcome).toBe('succeeded');
        });
        const copiedOlder = hook.getCurrent().state;
        if (copiedOlder.status !== 'ready') throw new Error('Expected reconciled older Copy');
        expect(copiedOlder.entries[0]).toBe(after.entries[0]);
        expect(copiedOlder.entries[1]).toBe(after.entries[1]);
        expect(copiedOlder.entries[2]).not.toBe(after.entries[2]);
        // New disclosures prepend without discarding the consumed tail, and
        // another page still starts from the oldest consumed cursor.
        rows = [{ ...row, id: 'history-new', createdAt: '2026-10-28T00:00:00.000Z' }, rows[0]!];
        olderRows = [sibling, olderRows[0]!];
        await act(async () => { publishHomeAccountChange(scope.serverId, [savedSecretDisclosureActivityEntityIdV1('secret-a')],
            { source: 'socket', changeKinds: ['account'] }); });
        await vi.waitFor(() => {
            const state = hook.getCurrent().state;
            expect(state.status === 'ready' && state.entries[0]?.id).toBe('history-new');
        });
        const advanced = hook.getCurrent().state;
        if (advanced.status !== 'ready') throw new Error('Expected advanced history');
        expect(advanced.entries.map(entry => entry.id)).toEqual(['history-new', 'history-a', 'history-b', 'history-older']);
        const oldest = { ...older, id: 'history-oldest', createdAt: '2026-10-25T00:00:00.000Z' };
        olderRows = [oldest];
        await act(async () => { hook.getCurrent().loadMore(); });
        await vi.waitFor(() => {
            const state = hook.getCurrent().state;
            expect(state.status === 'ready' && state.entries.at(-1)?.id).toBe('history-oldest');
        });
        expect(harness.requestsFor(path).at(-1)?.input).toMatchObject({ cursor: 'older-window-cursor' });
    });

    it('attributes disclosure history to the current person without relabeling other or unknown actors', async () => {
        const { scope } = await mount(false);
        const { SharedSavedSecretHistory } = await import('@/components/secrets/SharedSavedSecretHistory');
        const { Item } = await import('@/components/ui/lists/Item');
        const row = { ref: entry('secret-a').ref, resourceRevision: 3, actorDisplayName: null,
            deviceId: 'other-device', createdAt: '2026-10-27T00:00:00.000Z', outcome: 'displayed' as const,
            copyOutcome: null, copyRequestedAt: null };
        harness.answer(scope.serverId, '/v1/account/saved-secrets/resources/activity/read', { body: { items: [
            { ...row, id: 'own-unnamed-history', actorIsSelf: true },
            { ...row, id: 'named-history', actorDisplayName: 'History reviewer', actorIsSelf: false },
            { ...row, id: 'unnamed-history', actorIsSelf: false },
            // An older Home lacks the self fact. Missing identity is not evidence of self.
            { ...row, id: 'older-home-history' },
        ], nextCursor: null } });
        const screen = await renderScreen(<SharedSavedSecretHistory testID="disclosure-history-attribution"
            scope={scope} resourceId="secret-a" enabled />);
        const historyRows = () => screen.findAllByType(Item).filter(item =>
            /^disclosure-history-attribution:\d+$/.test(item.props.testID ?? ''));
        await vi.waitFor(() => expect(historyRows()).toHaveLength(4));
        expect(historyRows().map(item => item.props.subtitle)).toEqual([
            'message.accountActorYou · secretsSettings.historyOtherDevice',
            'History reviewer · secretsSettings.historyOtherDevice',
            'secretsSettings.historyUnknownActor · secretsSettings.historyOtherDevice',
            'secretsSettings.historyUnknownActor · secretsSettings.historyOtherDevice',
        ]);
        expect(screen.getTextContent()).not.toContain('test-secret');
        expect(writeClipboard).not.toHaveBeenCalled();
    });

    it.each(['scope', 'ref', 'revision', 'reveal', 'mode'] as const)('refuses a pending Copy when its current %s changes before cleanup', async change => {
        const { scope, entries } = await mount(false);
        const { useSharedSavedSecretReveal } = await import('@/components/secrets/useSharedSavedSecretReveal');
        const activityPath = '/v1/account/saved-secrets/resources/activity';
        const copyPath = `${activityPath}/copy`;
        const response = createDeferred<void>();
        harness.answer(scope.serverId, activityPath, { body: { historyEntryId: 'disclosure-entry' } });
        harness.answer(scope.serverId, copyPath, { body: { historyEntryId: 'disclosure-entry' }, respondAfter: response.promise });
        // Keep the live projection mutable to expose the pre-passive-cleanup window,
        // rather than allowing the effect's Hide to make this assertion pass.
        const selected = { ...entries[0]!, capabilities: { ...entries[0]!.capabilities } };
        const selectedScope = { ...scope };
        const hook = await renderHook(() => useSharedSavedSecretReveal({ scope: selectedScope, entry: selected }));
        await act(async () => { await hook.getCurrent().reveal(); });
        expect(hook.getCurrent().state.status).toBe('revealed');
        let copied!: ReturnType<ReturnType<typeof useSharedSavedSecretReveal>['copy']>;
        await act(async () => { copied = hook.getCurrent().copy(); });
        await vi.waitFor(() => expect(harness.requestsFor(copyPath)).toHaveLength(1));
        if (change === 'scope') selectedScope.accountId = 'another-account';
        if (change === 'ref') selected.ref = entries[1]!.ref;
        if (change === 'revision') selected.revision = 4;
        if (change === 'reveal') selected.capabilities.reveal = false;
        if (change === 'mode') selected.encryptionMode = 'e2ee';
        await act(async () => { response.resolve(); expect(await copied).toEqual({ outcome: 'refused' }); });
        expect(writeClipboard).not.toHaveBeenCalled();
        expect(harness.requestsFor(copyPath)).toHaveLength(1);
    });

    it('presents a value-free refusal when the admitted disclosure is refused', async () => {
        const { scope, entries } = await mount(false);
        const { useSharedSavedSecretReveal } = await import('@/components/secrets/useSharedSavedSecretReveal');
        harness.answer(scope.serverId, '/v1/account/saved-secrets/resources/activity', { status: 403, body: { error: 'forbidden' } });
        const hook = await renderHook(() => useSharedSavedSecretReveal({ scope, entry: entries[0]! }));
        await act(async () => { await hook.getCurrent().reveal(); });
        expect(hook.getCurrent().state).toMatchObject({ status: 'refused', reason: 'forbidden' });
        expect(JSON.stringify(hook.getCurrent().state)).not.toContain('test-secret');
        expect(writeClipboard).not.toHaveBeenCalled();
    });

    it.each(['requested', 'displayed'] as const)('returns a refused %s disclosure receipt to the approved Reveal caller', async refusedOutcome => {
        const { scope, entries } = await mount(false);
        const { SharedSavedSecretValueItem } = await import('@/components/secrets/SharedSavedSecretValueItem');
        const activityPath = '/v1/account/saved-secrets/resources/activity';
        harness.answer(scope.serverId, activityPath, { select: body =>
            typeof body === 'object' && body !== null && 'outcome' in body && body.outcome === refusedOutcome
                ? { status: 403, body: { error: 'forbidden' } }
                : { body: { historyEntryId: 'disclosure-entry' } },
        });
        const entry = entries[0]!;
        const onSettled = vi.fn();
        const leaf = await renderScreen(<SharedSavedSecretValueItem active scope={scope} entry={entry} testID="approved-reveal"
            approvedReveal={{ input: { ref: entry.ref, expectedRevision: 3 }, onSettled }} />);
        await vi.waitFor(() => expect(onSettled).toHaveBeenCalledWith({
            ok: false, errorCode: 'forbidden', error: 'forbidden', details: expect.objectContaining({ httpStatus: 403 }),
        }));
        expect(leaf.getTextContent()).not.toContain('test-secret');
        expect(leaf.findByTestId('approved-reveal-copy')).toBeNull();
        await leaf.unmount();
    });

    it('confirms the Copy record after clipboard focus loss hides the revealed value', async () => {
        const { scope, entries } = await mount(false);
        const { useSharedSavedSecretReveal } = await import('@/components/secrets/useSharedSavedSecretReveal');
        const { reactNativeWebAppState } = await import('@/dev/testkit/mocks/reactNative');
        const activityPath = '/v1/account/saved-secrets/resources/activity';
        const copyPath = `${activityPath}/copy`;
        harness.answer(scope.serverId, activityPath, { body: { historyEntryId: 'disclosure-entry' } });
        harness.answer(scope.serverId, copyPath, { body: { historyEntryId: 'disclosure-entry' } });
        const hook = await renderHook(() => useSharedSavedSecretReveal({ scope, entry: entries[0]! }));
        await act(async () => { await hook.getCurrent().reveal(); });
        installBrowserClipboardBoundary(async () => {
            // A browser permission prompt can hide the disclosure after the write starts.
            reactNativeWebAppState.emit('background');
        });
        try {
            await act(async () => { expect(await hook.getCurrent().copy()).toEqual({ outcome: 'succeeded' }); });
            expect(hook.getCurrent().state.status).toBe('hidden');
            expect(harness.requestsFor(copyPath).map(request => request.input)).toEqual([
                expect.objectContaining({ historyEntryId: 'disclosure-entry', outcome: 'requested' }),
                expect.objectContaining({ historyEntryId: 'disclosure-entry', outcome: 'succeeded' }),
            ]);
        } finally { reactNativeWebAppState.emit('active'); }
    });

    it('copies the value although its record outlasts the press, and nothing when the record is refused', async () => {
        const { scope, entries } = await mount(false);
        const { useSharedSavedSecretReveal } = await import('@/components/secrets/useSharedSavedSecretReveal');
        const activityPath = '/v1/account/saved-secrets/resources/activity';
        const copyPath = `${activityPath}/copy`;
        harness.answer(scope.serverId, activityPath, { body: { historyEntryId: 'disclosure-entry' } });
        harness.answer(scope.serverId, copyPath, { body: { historyEntryId: 'disclosure-entry' } });
        const hook = await renderHook(() => useSharedSavedSecretReveal({ scope, entry: entries[0]! }));
        await act(async () => { await hook.getCurrent().reveal(); });
        const clipboard = installPressBoundClipboardBoundary();
        await act(async () => { expect(await clipboard.press(() => hook.getCurrent().copy())).toEqual({ outcome: 'succeeded' }); });
        expect(clipboard.copied).toEqual(['test-secret']);
        harness.answer(scope.serverId, copyPath, { status: 403, body: { error: 'access_denied' } });
        await act(async () => {
            expect(await clipboard.press(() => hook.getCurrent().copy())).toEqual({
                outcome: 'refused',
                failure: { kind: 'forbidden', code: null, httpStatus: 403, retryable: false },
            });
        });
        expect(clipboard.copied).toEqual(['test-secret']);
    });

    it('keeps display transient and copies only by a fresh person gesture on the same history entry', async () => {
        const { scope, entries } = await mount(false);
        const { useSharedSavedSecretReveal } = await import('@/components/secrets/useSharedSavedSecretReveal');
        const activityPath = '/v1/account/saved-secrets/resources/activity';
        const copyPath = `${activityPath}/copy`;
        harness.answer(scope.serverId, activityPath, { body: { historyEntryId: 'disclosure-entry' } });
        harness.answer(scope.serverId, copyPath, { body: { historyEntryId: 'disclosure-entry' } });
        const hook = await renderHook(({ selected }) => useSharedSavedSecretReveal({ scope, entry: selected }), {
            initialProps: { selected: entries[0]! },
        });
        expect(hook.getCurrent().state.status).toBe('hidden');
        expect(writeClipboard).not.toHaveBeenCalled();
        await act(async () => { await hook.getCurrent().reveal(); });
        expect(hook.getCurrent().state).toMatchObject({ status: 'revealed', value: 'test-secret', historyEntryId: 'disclosure-entry' });
        expect(writeClipboard).not.toHaveBeenCalled();
        await act(async () => { expect(await hook.getCurrent().copy()).toEqual({ outcome: 'succeeded' }); });
        expect(writeClipboard.mock.calls).toEqual([['test-secret']]);
        expect(harness.requestsFor(copyPath).map(request => request.input)).toEqual([
            expect.objectContaining({ historyEntryId: 'disclosure-entry', outcome: 'requested' }),
            expect.objectContaining({ historyEntryId: 'disclosure-entry', outcome: 'succeeded' }),
        ]);
        expect(JSON.stringify(harness.requestsFor(activityPath).map(request => request.input))).not.toContain('test-secret');
        await hook.rerender({ selected: { ...entries[0]!, revision: 4 } });
        expect(hook.getCurrent().state.status).toBe('hidden');
        await act(async () => { expect(await hook.getCurrent().copy()).toEqual({ outcome: 'refused' }); });
        expect(writeClipboard).toHaveBeenCalledTimes(1);
    });
});

describe('Saved Secrets request budget (G1)', () => {
    // Every Saved Secret catalog transport the screen's owners can reach.
    const SAVED_SECRET_READ_PATHS = ['/v1/account/saved-secrets/resources/materials',
        '/v1/account/saved-secrets/resources/envelope-census/owed'] as const;
    const savedSecretReads = (start: number) => harness.requests.slice(start)
        .filter(request => request.method !== 'POST' && (SAVED_SECRET_READ_PATHS as readonly string[]).includes(request.path)).length;

    it('shares the owed census with overlapping Team repair and checks again on return for a late recipient', async () => {
        const { default: nacl } = await import('tweetnacl');
        const { decodeBase64, encodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
        const { createXWingDraft11Recipient, loadXWingDraft11 } = await import('@happier-dev/protocol/crypto/xWingDraft11');
        const { openEncryptedDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
        const { computeContentPublicKeyFingerprint } = await import('@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint');
        const { sealSavedSecretResourceStoredContentV1 } = await import('@happier-dev/protocol/account/settings/savedSecretResourceContentV1');
        const { sealAccountRecipientDataKey } = await import('@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1');
        const { makeSignedAccountResourceRecipient } = await import('@/dev/testkit/harness/accountResourceRecipient');
        const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
        const { repairTeamResourceEnvelopes } = await import('@/sync/ops/teams/resourceEnvelopeRepairs');
        const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { createAccountEncryptionCurrentnessFixtureForCredentials } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } = await import('@happier-dev/protocol/changes');
        const { createAccountKvHttpFixture } = await import('@/dev/testkit/fixtures/accountKvHttpFixture');
        const { recordItemShare } = await import('@/sync/ops/teams/shareRecordTransport');
        const { SecretsSettingsScreen } = await import('./SecretsSettingsScreen');
        const kv = createAccountKvHttpFixture();
        const accountId = 'account-owner';
        const ownerRecovery = new Uint8Array(32).fill(17);
        const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
            secret: encodeBase64(ownerRecovery, 'base64url') };
        const serverUrl = 'https://secret-repair.test';
        const serverIdentityId = 'srv_secret_repair';
        const owner = await makeSignedAccountResourceRecipient({ homeId: serverIdentityId, accountId, recoverySecret: ownerRecovery });
        const serverId = await harness.addHome({ name: 'Secrets Home', serverUrl, serverIdentityId, accountId,
            teamsEnabled: true, accountEncryptionMode: 'e2ee', currentAccount: true, credentials });
        const repairCandidates = { savedSecrets: false, tasks: false, artifacts: false, machinePresets: false, teamLabels: false };
        harness.answer(serverId, '/v1/account/profile', { body: { id: accountId, repairCandidates } });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: {
            ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials), ...owner.projection,
        } });
        await harness.selectHomes([serverId]);
        connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId, credentials,
            request: async (input, init) => await kv.handleFetch(input, init) ?? await harness.request(input, init) });
        const scope = getActiveServerAccountScope();
        const encryption = getSyncSingleton().encryption;
        if (!scope || !encryption) throw new Error('Expected the active custodian Account');
        applySavedSecretCatalogPage({ scope, entries: [], observedAt: 1 });

        const owedPath = SAVED_SECRET_READ_PATHS[1];
        const repairPath = '/v1/account/saved-secrets/resources/envelopes/repair';
        const firstCensus = createDeferred<void>();
        const repairFromTeam = () => repairTeamResourceEnvelopes({ scope, credentials, encryption, isCurrent: () => true,
            artifactDataKeys: new Map(), candidates: { ...repairCandidates, savedSecrets: true } });
        harness.answer(scope.serverId, owedPath, { body: { resources: [] }, respondAfter: firstCensus.promise });
        const teamRepair = repairFromTeam();
        await vi.waitFor(() => expect(harness.requestsFor(owedPath)).toHaveLength(1));
        const screen = await renderScreen(<SecretsSettingsScreen />);
        await act(async () => {
            firstCensus.resolve();
            await teamRepair;
        });
        expect(harness.requestsFor(owedPath).map(request => request.method)).toEqual(['GET']);
        expect(harness.requestsFor(repairPath)).toHaveLength(0);
        await screen.unmount();

        const secondCensus = createDeferred<void>();
        harness.answer(scope.serverId, owedPath, { body: { resources: [] }, respondAfter: secondCensus.promise });
        const returned = await renderScreen(<SecretsSettingsScreen />);
        await vi.waitFor(() => expect(harness.requestsFor(owedPath).map(request => request.method)).toEqual(['GET', 'GET']));

        const resourceId = 'secret-a';
        const resourceDataKey = new Uint8Array(32).fill(19);
        const recipientAccountId = 'recipient';
        const lateRecipient = await makeSignedAccountResourceRecipient({ homeId: serverIdentityId, accountId: recipientAccountId,
            recoverySecret: new Uint8Array(32).fill(23) });
        const predecessorRecipient = nacl.box.keyPair();
        const { encryptedDataKey, recipientContentPublicKeyFingerprint } = await sealAccountRecipientDataKey({
            recipient: { kind: 'other', recipient: owner.verified }, purpose: 'saved-secret', dataKey: resourceDataKey, randomBytes: nacl.randomBytes,
        });
        const secret = { ...entry(resourceId), encryptionMode: 'e2ee' as const };
        const storedContent = sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee', resourceDataKey,
            content: { v: 1, name: resourceId, kind: 'apiKey', value: 'synthetic-test-value' }, randomBytes: nacl.randomBytes });
        harness.answer(scope.serverId, SAVED_SECRET_READ_PATHS[0], { body: { resources: [{ resourceId, encryptionMode: 'e2ee',
            entry: secret, storedContent, recipientEnvelope: { encryptedDataKey, recipientContentPublicKeyFingerprint } }] } });
        harness.answer(scope.serverId, owedPath, { body: { resources: [{ resourceId, revision: 3, recipients: [{
            account: { kind: 'account', accountId: recipientAccountId, firstName: null, lastName: null, username: null, avatarUrl: null },
            readiness: { status: 'available', contentPublicKey: encodeBase64(predecessorRecipient.publicKey, 'base64'),
                contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(predecessorRecipient.publicKey) },
            ...lateRecipient.projection, envelopeStatus: 'missing',
        }] }] } });
        harness.answer(scope.serverId, repairPath, { body: { resourceId, revision: 3 } });
        await recordItemShare(scope, 'saved_secret', { id: resourceId,
            audience: { accountIds: [recipientAccountId], teamIds: [], groupIds: [] } });
        try {
            publishHomeAccountChange(scope.serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1], { changeKinds: ['account'] });
            const lateRepair = repairFromTeam();
            await vi.waitFor(() => expect(harness.requestsFor(owedPath).map(request => request.method)).toEqual(['GET', 'GET', 'GET']));
            await act(async () => { await lateRepair; });
            const repairs = harness.requestsFor(repairPath);
            expect(repairs).toHaveLength(1);
            const repair = SavedSecretResourceEnvelopeRepairInputV1Schema.parse(repairs[0]?.input);
            expect(repair).toMatchObject({ resourceId, expectedRevision: 3, keyEnvelopes: [{
                recipientAccountId, recipientContentPublicKeyFingerprint: lateRecipient.verified.bindingFingerprint,
            }] });
            expect(openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(repair.keyEnvelopes[0]!.encryptedDataKey, 'base64'),
                purpose: 'saved-secret', recipient: await createXWingDraft11Recipient(lateRecipient.xWingSeed),
                kem: await loadXWingDraft11(),
            })).toEqual(resourceDataKey);
        } finally {
            await returned.unmount();
            secondCensus.resolve();
        }
    });

    it('defers one exact Secrets catalog refresh until the retained page is presented again', async () => {
        const path = '/v1/account/saved-secrets/resources';
        const { screen: initial, scope, entries } = await mount(false, true, async scope => {
            harness.answer(scope.serverId, path, { body: { resources: [entry('secret-a'), entry('secret-b')] } });
        });
        await initial.unmount();
        const { SecretsSettingsScreen } = await import('./SecretsSettingsScreen');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const view = (presented: boolean) => (
            <PluginSurfaceFocusEligibilityProvider active={false} presentationActive={presented}>
                <SecretsSettingsScreen />
            </PluginSurfaceFocusEligibilityProvider>
        );
        const screen = await renderScreen(view(true));
        const countReads = () => harness.requestsFor(path).filter(request => request.method === 'GET').length;
        const publishRename = async (name: string, revision: number) => {
            harness.answer(scope.serverId, path, { body: { resources: [{ ...entries[0], name, revision }, entries[1]] } });
            await act(async () => publishHomeAccountChange(scope.serverId, ['secret-a'],
                { source: 'socket', changeKinds: ['savedSecretResource'] }));
        };
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('secret-a'));
            const initialReads = countReads();
            await publishRename('Visible rename', 4);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Visible rename'));
            const afterVisible = countReads();
            await screen.update(view(false));
            await publishRename('Hidden rename', 5);
            await act(async () => {});
            const afterHidden = countReads();

            await screen.update(view(true));
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Hidden rename'));
            expect(screen.getTextContent()).toContain('secret-b');
            expect({
                visible: afterVisible - initialReads,
                hidden: afterHidden - afterVisible,
                onReturn: countReads() - afterHidden,
            }).toEqual({ visible: 1, hidden: 0, onReturn: 1 });
        } finally {
            await screen.unmount();
        }
    });

    it('opens and returns to Saved Secrets on a current catalog with no catalog read', async () => {
        let start = 0;
        // Restore the plaintext Account before measuring after the E2EE repair case.
        const { screen } = await mount(false, true, async () => { start = harness.requests.length; });
        await act(async () => {});
        expect(savedSecretReads(start)).toBe(0);
        await screen.unmount();
        const returnStart = harness.requests.length;
        const { SecretsSettingsScreen } = await import('./SecretsSettingsScreen');
        const returned = await renderScreen(<SecretsSettingsScreen />);
        await act(async () => {});
        expect(savedSecretReads(returnStart)).toBe(0);
        await returned.unmount();
    });

    it('reads the catalog once for one shared create and its new secret page', async () => {
        const { screen, scope } = await mount(false, true, async scope => {
            const { storage } = await import('@/sync/domains/state/storage');
            const settings = { ...storage.getState().settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
                v: 1, approvalWaivedSurfaces: { 'secrets.shared.create': ['ui'] },
            }) };
            storage.setState({ settings });
            harness.answer(scope.serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 1 } });
        });
        let createdId: string | null = null;
        harness.answer(scope.serverId, '/v1/account/saved-secrets/resources', { select: input => {
            // The same path lists the Account's secrets and creates one.
            if (input === null) return { body: { resources: createdId === null ? [] : [{ ...entry(createdId), name: 'Deploy token' }] } };
            const creation = SharedSavedSecretCreateInputV1Schema.parse(input);
            createdId = creation.resourceId;
            return { body: { resourceId: creation.resourceId, revision: 1 } };
        } });
        const { router } = await import('expo-router');
        vi.mocked(router.push).mockClear();
        const start = harness.requests.length;
        await screen.pressByTestIdAsync('saved-secret-add');
        await act(async () => {
            screen.changeTextByTestId('saved-secret-create-name', 'Deploy token');
            screen.changeTextByTestId('saved-secret-create-value', 'synthetic-test-value');
        });
        await screen.pressByTestIdAsync('saved-secret-create-storage:shared');
        await screen.pressByTestIdAsync('saved-secret-create-submit');
        await vi.waitFor(() => expect(router.push).toHaveBeenCalled());
        // The acknowledgement's revalidation is the one post-write read, and it asks for no value.
        const listReads = () => harness.requests.slice(start)
            .filter(request => request.method !== 'POST' && request.path === '/v1/account/saved-secrets/resources').length;
        await vi.waitFor(() => expect(listReads()).toBe(1));
        // Opening the created secret's own page borrows that read.
        await openSecretPage(`happier:shared-secret:v1:${createdId}`);
        await act(async () => {});
        await new Promise(resolve => setTimeout(resolve, 100));
        expect(listReads()).toBe(1);
        expect(savedSecretReads(start)).toBe(0);
        await screen.unmount();
    });
});

describe('Saved Secrets editor continuity through the settings screen', () => {
    it('shows a colleague the opened name and uses the generic label for a shared secret without a key', async () => {
        const { default: nacl } = await import('tweetnacl');
        const { encodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
        const { sealSavedSecretResourceStoredContentV1 } = await import('@happier-dev/protocol/account/settings/savedSecretResourceContentV1');
        const { sealAccountRecipientDataKey } = await import('@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1');
        const { makeSignedAccountResourceRecipient } = await import('@/dev/testkit/harness/accountResourceRecipient');
        const { createAccountEncryptionCurrentnessFixtureForCredentials } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        const { SecretsSettingsScreen } = await import('./SecretsSettingsScreen');
        const accountId = 'account-colleague';
        const serverUrl = 'https://secret-colleague.test';
        const serverIdentityId = 'srv_secret_colleague';
        const recoverySecret = new Uint8Array(32).fill(17);
        const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
            secret: encodeBase64(recoverySecret, 'base64url') };
        const colleague = await makeSignedAccountResourceRecipient({ homeId: serverIdentityId, accountId, recoverySecret });
        const serverId = await harness.addHome({ name: 'Secrets Home', serverUrl, serverIdentityId, accountId,
            teamsEnabled: true, accountEncryptionMode: 'e2ee', currentAccount: true, credentials });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: {
            ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials), ...colleague.projection,
        } });
        const owner = { kind: 'account' as const, accountId: 'account-owner', name: 'Owner', firstName: 'Owner',
            lastName: null, username: null, avatarUrl: null };
        const readable: SavedSecretCatalogEntryV1 = { ...entry('secret-a'), name: null, owner, audience: null,
            relationship: 'recipient', encryptionMode: 'e2ee',
            capabilities: { use: true, reveal: false, rename: false, rotate: false, manageAccess: false, delete: false } };
        const waiting: SavedSecretCatalogEntryV1 = { ...readable, ref: entry('secret-b').ref,
            materialStatus: 'preparing_encrypted_access', capabilities: { ...readable.capabilities, use: false } };
        const resourceDataKey = new Uint8Array(32).fill(19);
        const storedContent = sealSavedSecretResourceStoredContentV1({ resourceId: 'secret-a', mode: 'e2ee', resourceDataKey,
            content: { v: 1, name: 'Colleague credential', kind: 'apiKey', value: 'synthetic-test-value' }, randomBytes: nacl.randomBytes });
        const { encryptedDataKey, recipientContentPublicKeyFingerprint } = await sealAccountRecipientDataKey({
            recipient: { kind: 'other', recipient: colleague.verified },
            purpose: 'saved-secret', dataKey: resourceDataKey, randomBytes: nacl.randomBytes });
        const path = '/v1/account/saved-secrets/resources';
        harness.answer(serverId, path, { body: { resources: [readable, waiting] } });
        harness.answer(serverId, `${path}/materials`, { body: { resources: [{
            resourceId: 'secret-a', encryptionMode: 'e2ee', entry: readable, storedContent,
            recipientEnvelope: { encryptedDataKey, recipientContentPublicKeyFingerprint },
        }] } });
        await harness.selectHomes([serverId]);
        connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId, credentials,
            request: (input, init) => harness.request(input, init) });
        const screen = await renderScreen(<SecretsSettingsScreen />);
        try {
            await vi.waitFor(() => {
                expect(screen.findByTestId(`saved-secret:${readable.ref}`)?.props.accessibilityLabel).toContain('Colleague credential');
                const waitingLabel = screen.findByTestId(`saved-secret:${waiting.ref}`)?.props.accessibilityLabel;
                expect(waitingLabel).toContain('Saved secret');
                expect(waitingLabel).toContain('Owner');
            });
        } finally {
            await screen.unmount();
        }
    });

    it('shows the qualified Team admin consent on the exact shared secret page', async () => {
        const { router } = await import('expo-router');
        const { Switch } = await import('@/components/ui/forms/Switch');
        const { screen, scope } = await mount(false, true);
        const shared: SavedSecretCatalogEntryV1 = {
            ...entry('secret-a'), relationship: 'recipient', ownerAccountId: 'other-owner', audience: null,
            capabilities: { use: true, reveal: false, rename: false, rotate: false, manageAccess: false, delete: false },
        };
        const teamId = 'team-operators';
        const grant = { kind: 'team' as const, teamId };
        const catalogPath = '/v1/account/saved-secrets/resources';
        harness.answer(scope.serverId, catalogPath, { select: (_input, request) => {
            const query = new URL(request.url).searchParams;
            const selected = query.get('sharedWithTeamId') === teamId && query.get('automationScopesResourceId') === 'secret-a';
            return { body: { resources: selected ? [{ ...shared, automationScopes: [{ grant, allowed: false }] }] : [shared] } };
        } });
        await act(async () => {
            applySavedSecretCatalogPage({ scope, entries: [shared], observedAt: 2 });
            router.setParams({ secret: shared.ref, sharedWithTeamId: teamId });
        });
        try {
            const toggle = () => screen.findAllByType(Switch)
                .find(node => node.props.testID === 'saved-secret-automation-scope-team:team-operators');
            await vi.waitFor(() => expect(toggle()?.props).toMatchObject({ value: false, disabled: false }));
        } finally {
            await screen.unmount();
            await act(async () => { router.setParams({ sharedWithTeamId: undefined, secret: undefined }); });
        }
    });

    it('ignores unrelated Settings revisions and keeps the sharing editor limited to current rows', async () => {
        const { screen, commits } = await mount(false);
        const { storage } = await import('@/sync/domains/state/storage');
        const { SecretsSettingsPage } = await import('./SecretsSettingsPage');
        commits.mockClear();
        for (let index = 0; index < 20; index += 1) {
            await act(async () => storage.setState(state => ({
                settings: { ...state.settings, showFlavorIcons: index % 2 === 0 }, settingsVersion: index + 2,
            })));
        }
        expect(commits).not.toHaveBeenCalled();
        await act(async () => storage.setState({ settingsVersion: null }));
        await act(async () => storage.setState({ settingsVersion: 30 }));
        expect(screen.findByType(SecretsSettingsPage).props.accessEditor).toBeNull();
    });

    it.each(['ready', 'unread', 'stale'] as const)('sends confirmed deletion using the Home census when local Settings are %s', async localSettings => {
        const { screen, scope, entries } = await mount(false, true, scope => initializeRemovalSettings(scope, true));
        const { storage } = await import('@/sync/domains/state/storage');
        const secret = entries[0]!;
        const path = '/v1/account/saved-secrets/resources/delete';
        const homeVersion = storage.getState().settingsVersion;
        expect(homeVersion).not.toBeNull();
        harness.answer(scope.serverId, path, { body: { resourceId: 'secret-a' } });
        await openSecretPage(secret.ref);
        if (localSettings !== 'ready') {
            await act(async () => storage.setState({ settingsVersion: localSettings === 'unread' ? null : homeVersion! + 1 }));
        }
        await screen.pressByTestIdAsync(`saved-secret:${secret.ref}:delete`);
        await vi.waitFor(() => expect(harness.requestsFor(path)).toHaveLength(1));
        expect(harness.requestsFor(path)[0]?.input).toMatchObject({ expectedSettingsVersion: homeVersion });
        expect(confirm).not.toHaveBeenCalled();
        // The deleted secret's page is gone, so the person lands on their secrets.
        await vi.waitFor(() => expect(screen.findByTestId('saved-secret-add')).not.toBeNull());
        expect(screen.findByTestId('saved-secret-unavailable')).toBeNull();
    });
    it('names the preset whose cloud runs use the secret on its page and before deleting it', async () => {
        const preset = ManagedMachinePresetV1Schema.parse({ id: 'nightly', homeId: 'srv_secret_editor', revision: 1,
            owner: { kind: 'account', accountId: 'account-owner' }, contentEncryptionMode: 'plain', recipients: [],
            content: { t: 'plain', v: ManagedMachinePresetContentV1Schema.parse({ v: 1, name: 'Nightly box', setup: {},
                hostedProviderSecretRef: { resourceId: 'secret-a', resourceRevision: 3 } }) } });
        const { screen, scope, entries } = await mount(false, true, async scope => {
            harness.answer(scope.serverId, machinePresetActionEndpointPathV1('machines.presets.list'), {
                body: MachinePresetActionOutputSchemasV1['machines.presets.list'].parse({ kind: 'listed', presets: [preset] }),
            });
            await initializeRemovalSettings(scope, false, false, true);
        });
        const secret = entries[0]!;
        const path = '/v1/account/saved-secrets/resources/delete';
        harness.answer(scope.serverId, path, { body: { resourceId: 'secret-a' } });
        await openSecretPage(secret.ref);
        // The two catalogs whose absent row this fixture's Home doesn't confirm hold nothing.
        const { applyConnectedAccountCatalogSnapshot } = await import('@/sync/store/settings/connectedAccountCatalogSnapshot');
        const { applyPromptLibraryCatalogSnapshot } = await import('@/sync/store/settings/promptLibraryCatalogSnapshot');
        await act(async () => {
            applyConnectedAccountCatalogSnapshot(scope, 'configurations', { status: 'ready', revision: 1,
                record: { key: 'configurations', value: { v: 1, entries: [] } } }, true);
            applyPromptLibraryCatalogSnapshot(scope, { catalog: { status: 'ready', rows: [{ revision: 1, record: {
                key: 'registry-sources', value: { v: 2, sources: [], disabledSourceIds: [] },
            } }], diagnostics: [], tombstones: [] }, rawSettings: {}, sourceSettingsVersion: 1 }, true);
        });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Nightly box'));
        confirm.mockResolvedValue(true);
        await screen.pressByTestIdAsync(`saved-secret:${secret.ref}:delete`);
        await vi.waitFor(() => expect(harness.requestsFor(path)).toHaveLength(1));
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(confirm.mock.calls[0]?.[1]).toContain('secretsSettings.deleteStopsCloudRuns:Nightly box');
        // Deleting stays the person's choice: the Home is told of no record that blocks it.
        expect(harness.requestsFor(path)[0]?.input).toMatchObject({
            referenceCensus: { opaquePresetReferences: { presets: [], snapshots: [] } } });
    });
    it.each([
        ['does not call a key allowed for deployments unused', true, 'secretsSettings.usedByUnknown', 'secretsSettings.usedByEmpty'],
        ['calls a key without that permission unused', false, 'secretsSettings.usedByEmpty', 'secretsSettings.usedByUnknown'],
    ] as const)('%s, and still deletes it', async (_label, allowed, shown, absent) => {
        const { screen, scope, entries } = await mount(false, true, async scope => {
            harness.answer(scope.serverId, '/v1/account/saved-secrets/resources/materials', { body: {
                resources: [entry('secret-a'), entry('secret-b')].map(item => ({ ...materialFor(item), storedContent: { t: 'plain', v: {
                    v: 1, name: item.name ?? '', kind: 'apiKey', value: 'test-secret',
                    ...(allowed ? { hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }] } : {}),
                } } })) } });
            await initializeRemovalSettings(scope, false, false, true);
        });
        const secret = entries[0]!;
        const path = '/v1/account/saved-secrets/resources/delete';
        harness.answer(scope.serverId, path, { body: { resourceId: 'secret-a' } });
        const { refreshSavedSecretCatalog } = await import('@/sync/engine/settings/savedSecretCatalogEngine');
        await openSecretPage(secret.ref);
        // The two catalogs whose absent row this fixture's Home doesn't confirm hold nothing.
        const { applyConnectedAccountCatalogSnapshot } = await import('@/sync/store/settings/connectedAccountCatalogSnapshot');
        const { applyPromptLibraryCatalogSnapshot } = await import('@/sync/store/settings/promptLibraryCatalogSnapshot');
        await act(async () => {
            applyConnectedAccountCatalogSnapshot(scope, 'configurations', { status: 'ready', revision: 1,
                record: { key: 'configurations', value: { v: 1, entries: [] } } }, true);
            applyPromptLibraryCatalogSnapshot(scope, { catalog: { status: 'ready', rows: [{ revision: 1, record: {
                key: 'registry-sources', value: { v: 2, sources: [], disabledSourceIds: [] },
            } }], diagnostics: [], tombstones: [] }, rawSettings: {}, sourceSettingsVersion: 1 }, true);
            // A value reader elsewhere in the App has the Home check the key's uses.
            await refreshSavedSecretCatalog(scope);
        });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(shown));
        expect(screen.getTextContent()).not.toContain(absent);
        confirm.mockResolvedValue(true);
        await screen.pressByTestIdAsync(`saved-secret:${secret.ref}:delete`);
        await vi.waitFor(() => expect(harness.requestsFor(path)).toHaveLength(1));
        expect(confirm).toHaveBeenCalledTimes(1);
        // Linked apps keep running, but nothing can deploy to them with a deleted key.
        expect(String(confirm.mock.calls[0]?.[1]).includes('secretsSettings.deleteStopsAppUpdates')).toBe(allowed);
    });
    it('defers a former Connected Account reference to the Home deletion authority', async () => {
        const { screen, scope, entries } = await mount(false, true, scope => initializeRemovalSettings(scope, true));
        const { storage } = await import('@/sync/domains/state/storage');
        await act(async () => storage.getState().applyProfile(AccountProfileSchema.parse({
            ...storage.getState().profile,
            connectedAccountsV4: [{
                ref: { service: { pluginId: 'happier.machine.vercel', localId: 'vercel' }, accountId: 'vercel-fixture' },
                authenticationModeId: 'token', status: 'connected', revisionSemantics: 'revisioned',
                credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationReady: true,
                configurationRevision: 'fixture-configuration', savedSecretResourceIds: ['secret-a'],
            }],
        })));
        const path = '/v1/account/saved-secrets/resources/delete';
        const response = createDeferred<void>();
        harness.answer(scope.serverId, path, { status: 400, body: { error: 'resource_in_use' }, respondAfter: response.promise });
        await openSecretPage(entries[0]!.ref);
        const deleteBusy = () => screen.findByTestId(`saved-secret:${entries[0]!.ref}:delete`)?.props.accessibilityState?.busy;
        await screen.pressByTestIdAsync(`saved-secret:${entries[0]!.ref}:delete`);
        await vi.waitFor(() => expect(harness.requestsFor(path)).toHaveLength(1));
        expect(deleteBusy()).toBe(true);
        await act(async () => { response.resolve(); });
        await vi.waitFor(() => expect(deleteBusy()).toBe(false));
        await vi.waitFor(() => expect(alert).toHaveBeenCalledWith('common.error', 'secrets.catalog.inUseTitle', expect.any(Array)));
        expect(harness.requestsFor(path)).toHaveLength(1);
        expect(screen.findByTestId(`saved-secret:${entries[0]!.ref}:delete`)).not.toBeNull();
    });
    it('keeps a grant draft open and presents a typed Home refusal', async () => {
        const { screen, scope } = await mount(true, true, scope => initializeRemovalSettings(scope, false, true));
        const path = '/v1/account/saved-secrets/resources/grants';
        harness.answer(scope.serverId, path, { status: 409, body: { error: 'resource_changed' } });
        await screen.pressByTestIdAsync('saved-secret-access-save');
        await vi.waitFor(() => expect(harness.requestsFor(path)).toHaveLength(1));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('approvals.conflictFailure'));
        expect(screen.findByTestId('saved-secret-access-editor-body')).not.toBeNull();
    });
    it('captures the current deletion version at the gesture and refuses a retired Account callback', async () => {
        const { screen, scope, entries } = await mount(false, true, scope => initializeRemovalSettings(scope, true));
        const { storage } = await import('@/sync/domains/state/storage');
        const { SecretsSettingsPage } = await import('./SecretsSettingsPage');
        const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
        const remove = screen.findByType(SecretsSettingsPage).props.onDeleteShared;
        const version = storage.getState().settingsVersion;
        expect(version).not.toBeNull();
        await act(async () => {
            expect(await getSyncSingleton().mutateAccountSettingsOnce({
                expectedSettingsScope: scope, expectedSettingsVersion: version!,
                mutate: raw => ({ settings: { ...raw, showFlavorIcons: raw.showFlavorIcons !== true }, value: undefined }),
            })).toMatchObject({ status: 'applied' });
        });
        const currentVersion = storage.getState().settingsVersion;
        expect(currentVersion).toBeGreaterThan(version!);
        const path = '/v1/account/saved-secrets/resources/delete';
        harness.answer(scope.serverId, path, { body: { resourceId: 'secret-a' } });
        await act(async () => remove(entries[0]!));
        await vi.waitFor(() => expect(harness.requestsFor(path)).toHaveLength(1));
        expect(harness.requestsFor(path)[0]?.input).toMatchObject({ expectedSettingsVersion: currentVersion });
        await act(async () => {
            await harness.switchAccount(scope.serverId, 'account-next');
            const nextScope = { ...scope, accountId: 'account-next' };
            storage.getState().activateProfileScope(nextScope);
            await storage.getState().activateSettingsScope(nextScope);
        });
        await act(async () => remove(entries[1]!));
        expect(harness.requestsFor(path)).toHaveLength(1);
    });
    it('honors native Account Ask for deletion, reviews retained resources, and asks again for the exact manual retry', async () => {
        const { screen, scope, entries } = await mount(false, true, scope => initializeRemovalSettings(scope, false, false, true));
        const { storage } = await import('@/sync/domains/state/storage');
        expect(storage.getState().settings.actionsSettingsV1.actions['secrets.shared.delete']).toMatchObject({ approvalRequiredSurfaces: ['ui'] });
        const resource = createManagedResourceDependencyFixture();
        const path = '/v1/account/saved-secrets/resources/delete';
        harness.answer(scope.serverId, path, { select: input => {
            if (input && typeof input === 'object' && 'managedResourceDispositions' in input) {
                harness.answer(scope.serverId, '/v1/account/saved-secrets/resources/materials', {
                    body: { resources: [materialFor(entries[1]!)] },
                });
                harness.answer(scope.serverId, '/v1/account/saved-secrets/resources', { body: { resources: [entries[1]!] } });
                return { body: { resourceId: 'secret-a' } };
            }
            return { status: 409, body: { error: 'managed_resources_review_required', resources: [resource] } };
        } });
        const writesAtReview: number[] = [];
        confirm.mockImplementation(async () => {
            writesAtReview.push(harness.requestsFor(path).length);
            return true;
        });
        const secret = entries[0]!;
        const dispositions = [{ managedId: resource.managedId, expectedIntentRevision: resource.intentRevision,
            expectedAllocation: resource.allocation, expectedResource: resource.resource,
            expectedNativeOperationRef: resource.nativeOperationRef, expectedRecovery: resource.recovery,
            responsibility: 'manual' as const }];
        await openSecretPage(secret.ref);
        await screen.pressByTestIdAsync(`saved-secret:${secret.ref}:delete`);
        const artifacts = harness.artifacts(scope.serverId);
        await vi.waitFor(() => expect(harness.requestsFor(path)).toHaveLength(2));
        // Each exact delete has one native Ask. The intervening retained-resource
        // decision does not waive the retry's ordinary Action admission.
        expect(confirm).toHaveBeenCalledTimes(3);
        expect(writesAtReview).toEqual([0, 1, 1]);
        expect(harness.requestsFor(path)[0]?.input).not.toHaveProperty('managedResourceDispositions');
        expect(harness.requestsFor(path)[1]?.input).toEqual({ ...harness.requestsFor(path)[0]!.input as object,
            managedResourceDispositions: dispositions });
        expect(artifacts.list()).toHaveLength(0);
        await vi.waitFor(() => expect(screen.findByTestId(`saved-secret:${secret.ref}:header`)).toBeNull());
        expect(alert).not.toHaveBeenCalled();
    });

    it.each(['cancel', 'manual', 'retired', 'corrupt'] as const)('reviews retained managed resources through the shared secret deletion owner (%s)', async (choice) => {
        const { screen, scope, entries } = await mount(false, true, async scope => {
            const { storage } = await import('@/sync/domains/state/storage');
            const settings = { ...storage.getState().settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
                v: 1, approvalWaivedSurfaces: { 'secrets.shared.delete': ['ui'] },
            }) };
            storage.setState({ settings });
            let serverContent: unknown = { t: 'plain', v: settings };
            let serverVersion = 1;
            harness.answer(scope.serverId, '/v2/account/settings', { select: input => {
                if (input !== null) {
                    const write = AccountSettingsV2UpdateRequestSchema.parse(input);
                    expect(write.expectedVersion).toBe(serverVersion);
                    serverContent = write.content;
                    return { body: { success: true, version: ++serverVersion } };
                }
                return { body: { content: serverContent, version: serverVersion } };
            } });
            harness.answer(scope.serverId, '/v1/account/encryption/currentness', { select: () => ({
                body: createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: serverVersion }),
            }) });
            harness.answer(scope.serverId, PROFILE_ROWS_ROUTE_V1, { body: ProfileRowsListResponseV1Schema.parse({
                status: 'listed', rows: [], nextCursor: null, complete: true, referenceGuardRevision: 'absent',
                transferControl: { status: 'absent' }, diagnostics: [],
            }) });
            harness.answer(scope.serverId, PROFILE_REFERENCE_GUARD_ROUTE_V1, { body: { status: 'ready', revision: 'absent' } });
            harness.answer(scope.serverId, PROFILE_TRANSFER_ROUTE_V1, { body: { status: 'absent' } });
            const { readProfileCatalog } = await import('@/sync/api/account/apiProfileCatalog');
            const profiles = await readProfileCatalog(scope);
            expect(profiles, JSON.stringify(profiles)).toMatchObject({ status: 'ready' });
            const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
            await act(async () => {
                const initialized = await getSyncSingleton().mutateAccountSettingsOnce({ expectedSettingsScope: scope, expectedSettingsVersion: serverVersion,
                    // Fixture initialization may first flush canonical Settings normalization.
                    // The later delete still captures the settled version and never rebases.
                    rebaseOnConflict: true,
                    mutate: raw => ({ settings: { ...raw }, value: undefined }),
                });
                expect(initialized, JSON.stringify({ initialized, serverVersion,
                    settingsVersion: storage.getState().settingsVersion, requests: harness.requestsFor('/v2/account/settings').map(request => {
                        const write = AccountSettingsV2UpdateRequestSchema.safeParse(request.input);
                        return write.success ? { expectedVersion: write.data.expectedVersion,
                            settingKeys: write.data.content?.t === 'plain' ? Object.keys(write.data.content.v) : [] } : { method: 'GET' };
                    }),
                })).toMatchObject({ status: 'applied' });
            });
        });
        const secret = entries[0]!;
        const { storage } = await import('@/sync/domains/state/storage');
        const { SecretsSettingsPage } = await import('./SecretsSettingsPage');
        const resource = createManagedResourceDependencyFixture();
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const originalLifetime = captureActiveServerAccountScopeLifetime();
        expect(originalLifetime?.isCurrent()).toBe(true);
        const path = '/v1/account/saved-secrets/resources/delete';
        harness.answer(scope.serverId, path, { select: input => input && typeof input === 'object' && 'managedResourceDispositions' in input
            ? { status: 500, body: { error: 'unknown' } }
            : { status: 409, body: { error: 'managed_resources_review_required', resources: [resource] } } });
        confirm.mockImplementationOnce(async () => {
            if (choice === 'retired') {
                await harness.switchAccount(scope.serverId, 'account-next');
                // Publish the new Account through the actual scope producers, as
                // Sync does after credential restoration. A settings-only fixture
                // cannot claim that the Profile-owned active lifetime retired.
                const nextScope = { ...scope, accountId: 'account-next' };
                storage.getState().activateProfileScope(nextScope);
                await storage.getState().activateSettingsScope(nextScope);
                expect(originalLifetime?.isCurrent()).toBe(false);
                expect(storage.getState().settingsScope).toEqual(nextScope);
            }
            return choice !== 'cancel';
        });
        const deleteTestId = choice === 'corrupt' ? 'saved-secret-corrupt:owner:0:delete' : `saved-secret:${secret.ref}:delete`;
        if (choice === 'corrupt') {
            const corruptEntry = {
                materialStatus: 'resource_corrupt', relationship: 'owner', repair: {
                    kind: 'delete_resource', resourceId: 'corrupt-secret', expectedRevision: secret.revision!,
                },
            } as const;
            harness.answer(scope.serverId, '/v1/account/saved-secrets/resources/materials', {
                body: { resources: [...entries.map(materialFor), { entry: corruptEntry }] },
            });
            act(() => applySavedSecretCatalogPage({ scope, entries, observedAt: 2, corruptEntries: [corruptEntry] }));
        } else await openSecretPage(secret.ref);
        await screen.pressByTestIdAsync(deleteTestId);
        await vi.waitFor(() => expect(harness.requestsFor(path)).not.toHaveLength(0));
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
        const accepted = choice === 'manual' || choice === 'corrupt';
        if (accepted) await vi.waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
        if (choice === 'retired') await vi.waitFor(() => {
            expect(screen.findByType(SecretsSettingsPage).props.scope).toEqual({ ...scope, accountId: 'account-next' });
        });
        await vi.waitFor(() => expect(screen.findByType(SecretsSettingsPage).props.sharedMutationsDisabled).toBe(false));
        const requests = harness.requestsFor(path);
        expect(requests).toHaveLength(accepted ? 2 : 1);
        if (accepted) {
            expect(requests[1]?.input).toEqual({ ...requests[0]?.input as object, managedResourceDispositions: [{
                managedId: resource.managedId, expectedIntentRevision: resource.intentRevision,
                expectedAllocation: resource.allocation, expectedResource: resource.resource,
                expectedNativeOperationRef: resource.nativeOperationRef, expectedRecovery: resource.recovery,
                responsibility: 'manual',
            }] });
        }
        if (choice !== 'retired') expect(screen.findByTestId(deleteTestId)).not.toBeNull();
        expect(alert).toHaveBeenCalledTimes(accepted ? 1 : 0);
    });

    it('commits inline names and exact replacement bytes through the canonical shared resource writer', async () => {
        const { screen, scope, entries } = await mount(false, true, scope => initializeRemovalSettings(scope, false, true));
        const secret = entries[0]!;
        const resourceId = 'secret-a';
        const path = '/v1/account/saved-secrets/resources/update';
        const materials = '/v1/account/saved-secrets/resources/materials';
        harness.answer(scope.serverId, materials, { body: { resources: [{
            resourceId, encryptionMode: 'plain', entry: secret,
            storedContent: { t: 'plain', v: { v: 1, name: 'secret-a', kind: 'apiKey', value: 'original-secret' } },
            recipientEnvelope: null,
        }] } });
        harness.answer(scope.serverId, path, { body: { resourceId, revision: 4 } });
        await openSecretPage(secret.ref);
        await screen.pressByTestIdAsync(`saved-secret:${secret.ref}:rename`);
        expect(harness.requestsFor(path)).toHaveLength(0);
        await act(async () => screen.changeTextByTestId(`saved-secret:${secret.ref}:edit-input`, '  Renamed key  '));
        await screen.pressByTestIdAsync(`saved-secret:${secret.ref}:edit-save`);
        await vi.waitFor(() => expect(harness.requestsFor(path)).toHaveLength(1));
        expect(harness.requestsFor(path)[0]?.input).toEqual(expect.objectContaining({
            resourceId, expectedRevision: 3, displayName: 'Renamed key',
            storedContent: { storage: { kind: 'value' }, t: 'plain', v: { v: 1, name: 'Renamed key', kind: 'apiKey', value: 'original-secret' } },
        }));
        await vi.waitFor(() => expect(screen.findByTestId(`saved-secret:${secret.ref}:edit-input`)).toBeNull());

        await screen.pressByTestIdAsync(`saved-secret:${secret.ref}:rotate`);
        const input = screen.findAllByTestId(`saved-secret:${secret.ref}:edit-input`).find((node) => typeof node.props.onChangeText === 'function');
        expect(input?.props.secureTextEntry).toBe(true);
        expect(input?.props.value).toBe('');
        await act(async () => screen.changeTextByTestId(`saved-secret:${secret.ref}:edit-input`, '  exact replacement\n'));
        await screen.pressByTestIdAsync(`saved-secret:${secret.ref}:edit-save`);
        await vi.waitFor(() => expect(harness.requestsFor(path)).toHaveLength(2));
        expect(harness.requestsFor(path)[1]?.input).toEqual(expect.objectContaining({
            resourceId, expectedRevision: 3,
            storedContent: { storage: { kind: 'value' }, t: 'plain', v: { v: 1, name: 'secret-a', kind: 'apiKey', value: '  exact replacement\n' } },
        }));
        await vi.waitFor(() => expect(screen.findByTestId(`saved-secret:${secret.ref}:edit-input`)).toBeNull());
    });

    it.each(['focused', 'addressed'] as const)('opens the re-key review at the %s Home and retries the exact Replace', async home => {
        const { Modal } = await import('@/modal');
        const target = home === 'focused' ? await mount(false, true, scope => initializeRemovalSettings(scope, false, true)) : await mountAddressedSecret();
        const { screen } = target;
        const serverId = 'scope' in target ? target.scope.serverId : target.serverId;
        const secret = 'entries' in target ? target.entries[0]! : target.secret;
        if ('open' in target) {
            await harness.setActionPolicy(serverId, 'secrets.shared.update', 'ui', 'allowed');
            harness.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 1 }) });
        }
        const path = '/v1/account/saved-secrets/resources/update';
        harness.answer(serverId, '/v1/account/saved-secrets/resources/materials', { body: { resources: [{
            resourceId: 'secret-a', encryptionMode: 'plain', entry: secret,
            storedContent: { t: 'plain', v: { v: 1, name: 'secret-a', kind: 'apiKey', value: 'original-secret' } },
            recipientEnvelope: null,
        }] } });
        const details = { error: 'backup_rekey_required', backups: [{ environmentId: 'environment-a', role: 'repositoryPassword' }],
            hasOtherBackups: false };
        harness.answer(serverId, path, { status: 409, body: details });
        const shown = vi.mocked(Modal.show);
        shown.mockClear();
        if ('open' in target) await target.open();
        else await openSecretPage(secret.ref);
        await screen.pressByTestIdAsync(`saved-secret:${secret.ref}:rotate`);
        await act(async () => screen.changeTextByTestId(`saved-secret:${secret.ref}:edit-input`, 'next-value'));
        await screen.pressByTestIdAsync(`saved-secret:${secret.ref}:edit-save`);
        await vi.waitFor(() => expect(harness.requestsFor(path).map(request => request.serverUrl)).toHaveLength(1));
        await vi.waitFor(() => expect(shown.mock.calls.some(([config]) =>
            (config.props as { input?: { details?: unknown } } | undefined)?.input?.details !== undefined)).toBe(true));
        expect(alert).not.toHaveBeenCalled();
        const review = shown.mock.calls.map(([config]) => config.props as { input?: { value: string; details: unknown;
            retryReplace: () => Promise<{ ok: boolean }> } } | undefined).find(props => props?.input)!.input!;
        expect(review).toEqual(expect.objectContaining({ value: 'next-value', details }));
        harness.answer(serverId, path, { body: { resourceId: 'secret-a', revision: 4 } });
        await act(async () => { expect(await review.retryReplace()).toMatchObject({ ok: true }); });
        const sent = harness.requestsFor(path);
        expect(sent).toHaveLength(2);
        expect(sent[1]?.input).toEqual(sent[0]?.input);
        if ('serverUrl' in target) expect(sent.map(request => request.serverUrl)).toEqual([target.serverUrl, target.serverUrl]);
    });

    it('settles an acknowledged rename while the Saved Secret material refresh is pending', async () => {
        const { screen, scope, entries } = await mount(false, true, scope => initializeRemovalSettings(scope, false, true));
        const secret = entries[0]!;
        const revalidation = createDeferred<void>();
        let acknowledged = false;
        harness.answer(scope.serverId, '/v1/account/saved-secrets/resources/materials', { select: async () => {
            if (acknowledged) await revalidation.promise;
            return { body: { resources: [materialFor(acknowledged ? { ...secret, name: 'Acknowledged name', revision: 4 } : secret)] } };
        } });
        harness.answer(scope.serverId, '/v1/account/saved-secrets/resources', { select: async () => {
            if (acknowledged) await revalidation.promise;
            return { body: { resources: [acknowledged ? { ...secret, name: 'Acknowledged name', revision: 4 } : secret, entries[1]!] } };
        } });
        harness.answer(scope.serverId, '/v1/account/saved-secrets/resources/update', { select: () => {
            acknowledged = true;
            return { body: { resourceId: 'secret-a', revision: 4 } };
        } });
        await openSecretPage(secret.ref);
        await screen.pressByTestIdAsync(`saved-secret:${secret.ref}:rename`);
        await act(async () => screen.changeTextByTestId(`saved-secret:${secret.ref}:edit-input`, 'Acknowledged name'));
        try {
            await act(async () => screen.pressByTestId(`saved-secret:${secret.ref}:edit-save`));
            await vi.waitFor(() => expect(acknowledged).toBe(true));
            await vi.waitFor(() => expect(screen.findByTestId(`saved-secret:${secret.ref}:edit-input`)).toBeNull());
            expect(screen.getTextContent()).toContain('Acknowledged name');
        } finally {
            await act(async () => { revalidation.resolve(); });
        }
    });

    it('preserves a new secret when collapse is declined and discards only after confirmation', async () => {
        const { screen } = await mount(false);
        await screen.pressByTestIdAsync('saved-secret-add');
        await act(async () => screen.changeTextByTestId('saved-secret-create-name', 'Draft key'));
        const draft = screen.findAllByTestId('saved-secret-draft').find((node) => typeof node.props.onExpandedChange === 'function');
        await act(async () => draft?.props.onExpandedChange(false));
        expect(alert).toHaveBeenCalledOnce();
        const buttons = alert.mock.calls[0]?.[2] as Array<{ style?: string; onPress?: () => void }>;
        await act(async () => buttons.find((button) => button.style === 'cancel')?.onPress?.());
        expect(screen.findByTestId('saved-secret-create-name')?.props.value).toBe('Draft key');
        await act(async () => draft?.props.onExpandedChange(false));
        const discardButtons = alert.mock.calls[1]?.[2] as Array<{ style?: string; onPress?: () => void }>;
        await act(async () => discardButtons.find((button) => button.style === 'destructive')?.onPress?.());
        expect(screen.findByTestId('saved-secret-create-name')).toBeNull();
    });

    it('opens an acknowledged new secret without asking to discard its saved draft', async () => {
        const { screen, scope } = await mount(false, true, async scope => {
            const { storage } = await import('@/sync/domains/state/storage');
            const settings = { ...storage.getState().settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
                v: 1, approvalWaivedSurfaces: { 'secrets.shared.create': ['ui'] },
            }) };
            storage.setState({ settings });
            harness.answer(scope.serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 1 } });
        });
        const { router } = await import('expo-router');
        vi.mocked(router.push).mockClear();
        let createdId: string | null = null;
        harness.answer(scope.serverId, '/v1/account/saved-secrets/resources', { select: input => {
            const creation = SharedSavedSecretCreateInputV1Schema.parse(input);
            createdId = creation.resourceId;
            return { body: { resourceId: creation.resourceId, revision: 1 } };
        } });
        await screen.pressByTestIdAsync('saved-secret-add');
        await act(async () => {
            screen.changeTextByTestId('saved-secret-create-name', 'Deploy token');
            screen.changeTextByTestId('saved-secret-create-value', 'synthetic-test-value');
        });
        await screen.pressByTestIdAsync('saved-secret-create-storage:shared');
        await screen.pressByTestIdAsync('saved-secret-create-submit');
        await vi.waitFor(() => expect(createdId).not.toBeNull());
        await vi.waitFor(() => expect(vi.mocked(router.push).mock.calls.length + alert.mock.calls.length).toBeGreaterThan(0));
        expect(alert).not.toHaveBeenCalled();
        expect(router.push).toHaveBeenCalledWith(expect.stringContaining(encodeURIComponent(`happier:shared-secret:v1:${createdId}`)));

        // Saving retires this draft; it must not exempt the next edit from the guard.
        await screen.pressByTestIdAsync('saved-secret-add');
        await act(async () => screen.changeTextByTestId('saved-secret-create-name', 'Unsaved next token'));
        const navigate = vi.fn();
        const leave = runGuardedNavigation(navigate);
        await vi.waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
        const buttons = alert.mock.calls[0]?.[2] as Array<{ style?: string; onPress?: () => void }>;
        await act(async () => buttons.find(button => button.style === 'cancel')?.onPress?.());
        await expect(leave).resolves.toBe(false);
        expect(navigate).not.toHaveBeenCalled();
        expect(screen.findByTestId('saved-secret-create-name')?.props.value).toBe('Unsaved next token');
    });

    it('shows the request ID for a refused Saved Secret Add and keeps the draft', async () => {
        const { screen, scope } = await mount(false, true, async scope => {
            const { storage } = await import('@/sync/domains/state/storage');
            const settings = { ...storage.getState().settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
                v: 1, approvalWaivedSurfaces: { 'secrets.shared.create': ['ui'] },
            }) };
            storage.setState({ settings });
            harness.answer(scope.serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 1 } });
        });
        const requestId = 'save-refusal';
        harness.answer(scope.serverId, '/v1/account/saved-secrets/resources', { select: input => {
            SharedSavedSecretCreateInputV1Schema.parse(input);
            return { status: 403, body: { error: 'credential_scope_denied', requestId } };
        } });
        await screen.pressByTestIdAsync('saved-secret-add');
        await act(async () => {
            screen.changeTextByTestId('saved-secret-create-name', 'Deploy token');
            screen.changeTextByTestId('saved-secret-create-value', 'synthetic-test-value');
        });
        await screen.pressByTestIdAsync('saved-secret-create-storage:shared');
        await screen.pressByTestIdAsync('saved-secret-create-submit');
        await vi.waitFor(() => expect(screen.findByTestId('saved-secret-create-failure')).not.toBeNull());
        expect(screen.findByTestId('saved-secret-create-name')?.props.value).toBe('Deploy token');
        expect(screen.findByTestId('saved-secret-create-value')?.props.value).toBe('synthetic-test-value');
        await screen.pressByTestIdAsync('saved-secret-create-failure:details');
        expect(readActionFailureDetails(alert.mock.calls.at(-1)?.[1])).toMatchObject({
            code: 'credential_scope_denied',
            requestId,
        });
        expect(alert.mock.calls.at(-1)?.[1]).not.toContain('synthetic-test-value');
    });

    it.each([false, true])('settles a save whose catalog revision changed and leaves reload and cancel usable (lost response: %s)', async (dispatchThenFail) => {
        const { screen, scope, entries } = await mount(true, true, scope => initializeRemovalSettings(scope, false, true));
        const response = createDeferred<void>();
        const path = '/v1/account/saved-secrets/resources/grants';
        harness.answer(scope.serverId, path, { body: { resourceId: 'secret-a', revision: 4 }, respondAfter: response.promise, dispatchThenFail });
        await screen.pressByTestIdAsync('saved-secret-access-save');
        await vi.waitFor(() => expect(harness.requestsFor(path)).toHaveLength(1));
        const revisedEntries = [{ ...entries[0]!, revision: 4 }, entries[1]!];
        harness.answer(scope.serverId, '/v1/account/saved-secrets/resources/materials', { body: { resources: revisedEntries.map(materialFor) } });
        harness.answer(scope.serverId, '/v1/account/saved-secrets/resources', { body: { resources: revisedEntries } });
        act(() => applySavedSecretCatalogPage({ scope, entries: revisedEntries, observedAt: 2 }));
        await act(async () => { response.resolve(); await response.promise; });
        if (!dispatchThenFail) {
            await vi.waitFor(() => expect(screen.findByTestId('saved-secret-access-editor-body')).toBeNull());
            expect(screen.getTextContent()).not.toContain('secrets.catalog.operationFailed');
            return;
        }
        await vi.waitFor(() => expect(screen.findByTestId('saved-secret-access-reload')?.props.disabled).not.toBe(true));
        expect(screen.findByTestId('saved-secret-access-reload')).not.toBeNull();
        expect(screen.findByTestId('saved-secret-access-cancel')?.props.disabled).not.toBe(true);
        await screen.pressByTestIdAsync('saved-secret-access-reload');
        // Reload adopts the current audience as both draft and baseline. A
        // clean no-op Save is disabled, while a fresh edit remains usable.
        expect(screen.findByTestId('saved-secret-access-save')?.props.disabled).toBe(true);
        await screen.pressByTestIdAsync('saved-secret-access-grant-account:recipient');
        await screen.pressByTestIdAsync('saved-secret-access-remove:account:recipient');
        expect(screen.findByTestId('saved-secret-access-save')?.props.disabled).not.toBe(true);
        await screen.pressByTestIdAsync('saved-secret-access-cancel');
        const navigate = vi.fn();
        await act(async () => { await runGuardedNavigation(navigate); });
        expect(navigate).toHaveBeenCalledOnce();
        expect(alert).not.toHaveBeenCalled();
    });

    it('keeps a dirty recipient draft until the person confirms switching to another secret', async () => {
        const { screen, entries } = await mount();
        await openSecretThroughList(screen, entries[1]!.ref);
        expect(alert).toHaveBeenCalledOnce();
        const buttons = alert.mock.calls[0]?.[2] as Array<{ style?: string; onPress?: () => void }>;
        await act(async () => buttons.find((button) => button.style === 'cancel')?.onPress?.());
        // A is still editing and opening B was declined.
        expect(screen.findByTestId(`saved-secret:${entries[1]!.ref}:manageAccess`)).toBeNull();
        expect(screen.findByTestId(`saved-secret:${entries[0]!.ref}:manageAccess`)).toBeNull();
        await openSecretThroughList(screen, entries[1]!.ref);
        const discardButtons = alert.mock.calls[1]?.[2] as Array<{ style?: string; onPress?: () => void }>;
        await act(async () => discardButtons.find((button) => button.style === 'destructive')?.onPress?.());
        await followPushedSecretRoute();
        expect(screen.findByTestId(`saved-secret:${entries[1]!.ref}:manageAccess`)).not.toBeNull();
        await screen.pressByTestIdAsync(`saved-secret:${entries[1]!.ref}:manageAccess`);
        expect(screen.findByTestId(`saved-secret:${entries[1]!.ref}:manageAccess`)).toBeNull();
        // The replacement starts clean; the same canonical guard also covers global navigation.
        const navigate = vi.fn();
        await act(async () => { await runGuardedNavigation(navigate); });
        expect(navigate).toHaveBeenCalledOnce();
    });

    it('keeps a typed name when switching editor is declined, then retires it before access opens', async () => {
        const { screen, entries } = await mount(false);
        const ref = entries[0]!.ref;
        await openSecretPage(ref);
        await screen.pressByTestIdAsync(`saved-secret:${ref}:rename`);
        await act(async () => screen.changeTextByTestId(`saved-secret:${ref}:edit-input`, 'Unsaved name'));
        await screen.pressByTestIdAsync(`saved-secret:${ref}:manageAccess`);
        expect(alert).toHaveBeenCalledOnce();
        const buttons = alert.mock.calls[0]?.[2] as Array<{ style?: string; onPress?: () => void }>;
        await act(async () => buttons.find((button) => button.style === 'cancel')?.onPress?.());
        expect(screen.findByTestId(`saved-secret:${ref}:edit-input`)?.props.value).toBe('Unsaved name');
        expect(screen.findByTestId('saved-secret-access-save')).toBeNull();
        await screen.pressByTestIdAsync(`saved-secret:${ref}:manageAccess`);
        const discard = alert.mock.calls[1]?.[2] as Array<{ style?: string; onPress?: () => void }>;
        await act(async () => discard.find((button) => button.style === 'destructive')?.onPress?.());
        expect(screen.findByTestId(`saved-secret:${ref}:edit-input`)).toBeNull();
        expect(screen.findByTestId('saved-secret-access-save')).not.toBeNull();
    });
});
// Native filesystem classes are an OS boundary, not part of this source-driven UI journey.
vi.mock('expo-file-system', async () =>
    (await import('@/dev/testkit/mocks/expoFileSystem')).createExpoFileSystemFileMock().module);

describe('Saved Secret reveal leaf on the Saved Secrets page', () => {
    const activityPath = '/v1/account/saved-secrets/resources/activity';
    const historyPath = `${activityPath}/read`;
    function answerDisclosure(serverId: string) {
        harness.answer(serverId, activityPath, { body: { historyEntryId: 'disclosure-entry' } });
        harness.answer(serverId, `${activityPath}/copy`, { body: { historyEntryId: 'disclosure-entry' } });
        harness.answer(serverId, historyPath, { body: { items: [{ id: 'history-a', ref: entry('secret-a').ref, resourceRevision: 3,
            actorDisplayName: 'Owner', deviceId: 'device-elsewhere', createdAt: '2026-10-27T00:00:00.000Z', outcome: 'displayed',
            copyOutcome: 'succeeded', copyRequestedAt: '2026-10-27T00:00:01.000Z' }], nextCursor: null } });
    }

    it('reveals at the press, copies only on the explicit gesture, shows history and forgets the value on hide', async () => {
        const { screen, scope, entries } = await mount(false);
        answerDisclosure(scope.serverId);
        const ref = entries[0]!.ref;
        await openSecretPage(ref);
        await vi.waitFor(() => expect(screen.findByTestId(`saved-secret:${ref}:history:0`)).not.toBeNull());
        expect(screen.getTextContent()).not.toContain('test-secret');

        await screen.pressByTestIdAsync(`saved-secret:${ref}:value-reveal`);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('test-secret'));
        expect(confirm).not.toHaveBeenCalled();
        // The press is recorded in the secret's history: asked for, then shown.
        expect(harness.requestsFor(activityPath).map(request => request.input)).toEqual([
            expect.objectContaining({ outcome: 'requested' }), expect.objectContaining({ outcome: 'displayed' }),
        ]);
        expect(writeClipboard).not.toHaveBeenCalled();

        await screen.pressByTestIdAsync(`saved-secret:${ref}:value-copy`);
        await vi.waitFor(() => expect(screen.findByTestId(`saved-secret:${ref}:value-copied`)).not.toBeNull());
        expect(writeClipboard.mock.calls).toEqual([['test-secret']]);
        expect(harness.requestsFor(`${activityPath}/copy`).map(request => request.input)).toEqual([
            expect.objectContaining({ historyEntryId: 'disclosure-entry', outcome: 'requested' }),
            expect.objectContaining({ historyEntryId: 'disclosure-entry', outcome: 'succeeded' }),
        ]);

        await screen.pressByTestIdAsync(`saved-secret:${ref}:value-reveal`);
        expect(screen.getTextContent()).not.toContain('test-secret');
        expect(screen.findByTestId(`saved-secret:${ref}:value-copy`)).toBeNull();
        expect(writeClipboard).toHaveBeenCalledTimes(1);
    });

    it('asks first when the person saved Ask for revealing', async () => {
        const { screen, scope, entries } = await mount(false);
        answerDisclosure(scope.serverId);
        await harness.requireUiApproval(scope.serverId, 'secrets.shared.reveal');
        const ref = entries[0]!.ref;
        await openSecretPage(ref);
        await screen.pressByTestIdAsync(`saved-secret:${ref}:value-reveal`);
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
        expect(harness.requestsFor(activityPath)).toHaveLength(0);
        expect(screen.getTextContent()).not.toContain('test-secret');

        confirm.mockResolvedValue(true);
        await screen.pressByTestIdAsync(`saved-secret:${ref}:value-reveal`);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('test-secret'));
    });

    it('offers a grantee Reveal without management and keeps unreadable material masked', async () => {
        const { screen, scope, entries } = await mount(false);
        answerDisclosure(scope.serverId);
        const [grantee, unreadable] = entries;
        const shared: SavedSecretCatalogEntryV1[] = [
            { ...grantee!, relationship: 'recipient', ownerAccountId: 'other-owner', audience: null,
                accessSources: [{ kind: 'account' }],
                capabilities: { use: true, reveal: true, rename: false, rotate: false, manageAccess: false, delete: false } },
            { ...unreadable!, encryptionMode: 'e2ee', materialStatus: 'recipient_mode_unsupported',
                capabilities: { ...unreadable!.capabilities, use: false, reveal: false } },
        ];
        harness.answer(scope.serverId, '/v1/account/saved-secrets/resources', { body: { resources: shared } });
        await act(async () => applySavedSecretCatalogPage({ scope, observedAt: 2, entries: shared }));
        await openSecretPage(grantee!.ref);
        expect(screen.findByTestId(`saved-secret:${grantee!.ref}:value-reveal`)).not.toBeNull();
        expect(screen.findByTestId(`saved-secret:${grantee!.ref}:history`)).toBeNull();
        await openSecretPage(unreadable!.ref);
        expect(screen.findByTestId(`saved-secret:${unreadable!.ref}:value-reveal`)).toBeNull();
        expect(screen.getTextContent()).toContain('secrets.catalog.status.recipient_mode_unsupported');
        expect(screen.getTextContent()).not.toContain('test-secret');
        expect(screen.findByTestId(`saved-secret:${unreadable!.ref}:value-copy`)).toBeNull();
        expect(confirm).not.toHaveBeenCalled();
        expect(harness.requestsFor(activityPath)).toHaveLength(0);
        // History remains owner-only even when a grantee can Reveal.
        expect(screen.findByTestId(`saved-secret:${unreadable!.ref}:history`)).not.toBeNull();
    });

    it('says a refused reveal showed nothing and keeps the value masked', async () => {
        const { screen, scope, entries } = await mount(false);
        harness.answer(scope.serverId, activityPath, { status: 403, body: { error: 'forbidden' } });
        harness.answer(scope.serverId, historyPath, { body: { items: [], nextCursor: null } });
        const ref = entries[0]!.ref;
        await openSecretPage(ref);
        await screen.pressByTestIdAsync(`saved-secret:${ref}:value-reveal`);
        await vi.waitFor(() => expect(screen.findByTestId(`saved-secret:${ref}:value-refused`)).not.toBeNull());
        expect(screen.getTextContent()).not.toContain('test-secret');
        expect(screen.findByTestId(`saved-secret:${ref}:value-copy`)).toBeNull();
        expect(writeClipboard).not.toHaveBeenCalled();
    });

    it.each(['Reveal', 'Copy', 'History'] as const)('shows the request ID for a refused Saved Secret %s', async (operation) => {
        const { screen, scope, entries } = await mount(false);
        answerDisclosure(scope.serverId);
        const ref = entries[0]!.ref;
        const requestId = 'saved-secret-request';
        const path = operation === 'Reveal' ? activityPath : operation === 'Copy' ? `${activityPath}/copy` : historyPath;
        harness.answer(scope.serverId, path, { status: 403, body: { error: 'credential_scope_denied', requestId } });
        await openSecretPage(ref);

        if (operation === 'History') {
            await vi.waitFor(() => expect(screen.findByTestId(`saved-secret:${ref}:history:details`)).not.toBeNull());
            await screen.pressByTestIdAsync(`saved-secret:${ref}:history:details`);
        } else {
            await screen.pressByTestIdAsync(`saved-secret:${ref}:value-reveal`);
            if (operation === 'Copy') {
                await vi.waitFor(() => expect(screen.findByTestId(`saved-secret:${ref}:value-copy`)).not.toBeNull());
                await screen.pressByTestIdAsync(`saved-secret:${ref}:value-copy`);
            }
            await vi.waitFor(() => expect(alert.mock.calls.at(-1)?.[2]).toEqual(expect.arrayContaining([
                expect.objectContaining({ text: 'approvals.technicalDetails' }),
            ])));
            const details = (alert.mock.calls.at(-1)?.[2] as Parameters<IModal['alert']>[2])?.find(
                button => button.text === 'approvals.technicalDetails',
            );
            await act(async () => details?.onPress?.());
        }

        expect(readActionFailureDetails(alert.mock.calls.at(-1)?.[1])).toMatchObject({
            code: 'credential_scope_denied',
            requestId,
        });
        expect(alert.mock.calls.at(-1)?.[1]).not.toContain('test-secret');
        expect(writeClipboard).not.toHaveBeenCalled();
    });

    // A withdrawn recipient and a deleted secret both answer 404 resource_not_found at the Home's
    // disclosure admission; 403 forbidden concerns only the caller's own credential or device.
    it.each([
        { status: 403, error: 'forbidden', sentence: 'errors.permissionDenied' },
        { status: 404, error: 'resource_not_found', sentence: 'secretsSettings.valueRefused' },
        { status: 500, error: 'replica_7_withdrew_member', sentence: 'secretsSettings.valueRefused' },
    ])('names a refused reveal by its closed class only ($error)', async ({ status, error, sentence }) => {
        const { screen, scope, entries } = await mount(false);
        harness.answer(scope.serverId, activityPath, { status, body: { error } });
        harness.answer(scope.serverId, historyPath, { body: { items: [], nextCursor: null } });
        const ref = entries[0]!.ref;
        await openSecretPage(ref);
        await screen.pressByTestIdAsync(`saved-secret:${ref}:value-reveal`);
        await vi.waitFor(() => expect(screen.findByTestId(`saved-secret:${ref}:value-refused`)).not.toBeNull());
        const text = screen.getTextContent();
        expect(text).toContain(sentence);
        expect(text).not.toContain(sentence === 'errors.permissionDenied' ? 'secretsSettings.valueRefused' : 'errors.permissionDenied');
        expect(text).not.toContain('test-secret');
        if (error !== 'forbidden') expect(text).not.toContain(error);
    });
});

async function mountAddressedSecret(name: string | null = 'Other Home credential') {
    const serverUrl = 'https://other-secrets.test';
    const { screen, scope: focusedHome } = await mount(false, true, undefined, [serverUrl]);
    const serverId = await harness.addHome({ name: 'Other Secrets Home', serverUrl,
        serverIdentityId: 'srv_other_secret_editor', accountId: 'account-other', teamsEnabled: true, currentAccount: true, active: false });
    const secret = { ...entry('secret-a'), name, ownerAccountId: 'account-other',
        ...(name === null ? { encryptionMode: 'e2ee' as const, materialStatus: 'preparing_encrypted_access' as const } : {}) };
    const catalogPath = '/v1/account/saved-secrets/resources';
    harness.answer(serverId, catalogPath, { body: { resources: [secret] } });
    harness.answer(serverId, `${catalogPath}/materials`, { body: { resources: name === null ? [] : [materialFor(secret)] } });
    const open = async () => {
        const { router } = await import('expo-router');
        await act(async () => router.setParams({ secret: secret.ref, serverId, sharedWithTeamId: 'team-a' }));
        await vi.waitFor(() => expect(screen.findByTestId(`saved-secret:${secret.ref}:delete`)).not.toBeNull());
    };
    return { open, screen, focusedHome, serverId, serverUrl, secret, catalogPath };
}

it('confirms and deletes the Saved Secret at its addressed Home while another Home has focus', async () => {
    const { open, screen, focusedHome, serverId, serverUrl, secret, catalogPath } = await mountAddressedSecret();
    await harness.setActionPolicy(serverId, 'secrets.shared.delete', 'ui', 'ask');
    answerDeletionCensus(serverId);
    const path = `${catalogPath}/delete`;
    harness.answer(serverId, path, { select: () => {
        harness.answer(serverId, catalogPath, { body: { resources: [] } });
        return { body: { resourceId: 'secret-a' } };
    } });
    const { getActiveServerSnapshot, resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    await open();
    confirm.mockResolvedValueOnce(true);
    await screen.pressByTestIdAsync(`saved-secret:${secret.ref}:delete`);
    await vi.waitFor(() => expect(harness.requestsFor(path).map(request => request.serverUrl)).toEqual([serverUrl]));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0]).toBe('secretsSettings.deleteConfirmTitle:Other Home credential');
    expect(resolveServerProfileScopeIdForIdentifier(getActiveServerSnapshot().serverId)).toBe(focusedHome.serverId);
});

it('uses the generic Saved Secret name in the delete question when the key is unavailable', async () => {
    const { open, screen, serverId, secret, catalogPath } = await mountAddressedSecret(null);
    await harness.setActionPolicy(serverId, 'secrets.shared.delete', 'ui', 'ask');
    answerDeletionCensus(serverId);
    await open();
    await screen.pressByTestIdAsync(`saved-secret:${secret.ref}:delete`);
    await vi.waitFor(() => expect(confirm.mock.calls.at(-1)?.[0]).toBe('secretsSettings.deleteConfirmTitle:Saved secret'));
    expect(harness.requestsFor(`${catalogPath}/delete`)).toHaveLength(0);
});

it('opens an empty Add Secret draft on the displayed Home and cancels with or without history', async () => {
    const otherHomeUrl = 'https://other-secrets.test';
    const { screen, scope: focusedHome } = await mount(false, true, undefined, [otherHomeUrl]);
    const { router } = await import('expo-router');
    const { buildCommandPaletteCommands } = await import('@/components/appShell/commandPalette/buildCommandPaletteCommands');
    const { getActiveServerSnapshot, resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const { SavedSecretCreateEditor } = await import('@/components/secrets/SavedSecretCreateEditor');
    const { buildCredentialsSecretRoute } = await import('@/components/settings/connectedServices/collection/connectedServicesCollectionRoutes');
    const otherHomeId = await harness.addHome({ name: 'Other Secrets Home', serverUrl: otherHomeUrl,
        serverIdentityId: 'srv_other_secret_editor', accountId: 'account-other', teamsEnabled: true, currentAccount: true, active: false });
    const displayedHome = { serverId: resolveServerProfileScopeIdForIdentifier(otherHomeId), accountId: 'account-other' };
    const secret = { ...entry('secret-a'), name: 'Other Home credential', ownerAccountId: displayedHome.accountId };
    harness.answer(otherHomeId, '/v1/account/saved-secrets/resources', { body: { resources: [secret] } });
    const detailHref = buildCredentialsSecretRoute({ ref: secret.ref, serverId: otherHomeId });

    // Expo is the boundary here. Apply its destination hrefs as route params.
    const followHref = (href: string) => {
        const params = new URLSearchParams(href.split('?')[1]);
        router.setParams({ secret: params.get('secret') ?? undefined, add: params.get('add') ?? undefined,
            serverId: params.get('serverId') ?? undefined });
    };
    vi.mocked(router.push).mockImplementationOnce(href => followHref(String(href)));
    vi.mocked(router.back).mockImplementationOnce(() => followHref(detailHref));
    await act(async () => followHref(detailHref));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(secret.name));
    const focusBefore = getActiveServerSnapshot().serverId;
    expect(resolveServerProfileScopeIdForIdentifier(focusBefore)).toBe(focusedHome.serverId);
    const commands = buildCommandPaletteCommands({
        sessionsById: {}, isDev: false, activeSessionId: null,
        features: { executionRunsEnabled: false, voiceEnabled: false },
        nav: { push: () => {}, openNewSession: () => {}, navigateToSession: () => {} },
        actions: { execute: async () => ({ ok: true }) }, alert: () => {},
    });
    const add = commands.find(command => command.id === 'new-session');
    expect(add?.title).toBe('secretsSettings.add');
    await act(async () => { await add?.action(); });

    await vi.waitFor(() => expect(screen.findByTestId('saved-secret-create-editor')).not.toBeNull());
    expect(screen.findAllByType(SavedSecretCreateEditor)[0]?.props.scope).toEqual(displayedHome);
    expect(screen.findByTestId('saved-secret-create-name')?.props.value).toBe('');
    expect(screen.findByTestId('saved-secret-create-value')?.props.value).toBe('');
    expect(getActiveServerSnapshot().serverId).toBe(focusBefore);
    vi.mocked(router.canGoBack).mockReturnValueOnce(true);
    await screen.pressByTestIdAsync('saved-secret-create-cancel');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(secret.name));
    expect(screen.findByTestId('saved-secret-create-editor')).toBeNull();

    // A direct open starts at the draft without a previous entry.
    await act(async () => followHref(buildCredentialsSecretRoute({ add: true, serverId: otherHomeId })));
    await vi.waitFor(() => expect(screen.findByTestId('saved-secret-create-editor')).not.toBeNull());
    vi.mocked(router.replace).mockImplementationOnce(href => followHref(String(href)));
    await screen.pressByTestIdAsync('saved-secret-create-cancel');
    await vi.waitFor(() => expect(screen.findByTestId('saved-secret-create-editor')).toBeNull());
    expect(router.replace).toHaveBeenLastCalledWith(`/(app)/settings/connected-services/secrets?serverId=${encodeURIComponent(otherHomeId)}`);
    expect(getActiveServerSnapshot().serverId).toBe(focusBefore);
});

/** Opens a secret's own page the way the Credentials rail and the Secrets list do: through the route. */
async function openSecretPage(ref: string) {
    const { router } = await import('expo-router');
    await act(async () => { router.setParams({ secret: ref }); });
}

/** Opens a secret the way the Credentials rail's row does: guarded navigation to the secret's route. */
async function openSecretThroughList(_screen: Awaited<ReturnType<typeof renderScreen>>, ref: string) {
    const [{ router }, { buildCredentialsSecretRoute }] = await Promise.all([
        import('expo-router'), import('@/components/settings/connectedServices/collection/connectedServicesCollectionRoutes')]);
    // Like the rail, the press does not wait for the person's answer to the unsaved-changes prompt.
    await act(async () => { void runGuardedNavigation(() => router.push(buildCredentialsSecretRoute({ ref }) as never)); });
}

/** The router boundary does not navigate; apply the secret route the screen last pushed. */
async function followPushedSecretRoute() {
    const { router } = await import('expo-router');
    const calls: ReadonlyArray<readonly unknown[]> = vi.mocked(router.push).mock.calls;
    const href = String(calls.at(-1)?.[0] ?? '');
    const secret = new URLSearchParams(href.split('?')[1] ?? '').get('secret');
    expect(secret).not.toBeNull();
    await openSecretPage(secret!);
}
