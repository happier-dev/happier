import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import { ConnectedServicesCapabilitiesSchema } from '@happier-dev/protocol/features/payload/capabilities/connectedServicesCapabilities';
import { standardCleanup } from '@/dev/testkit';
import { reportPopoverContentLayout, withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { clearActiveUnsavedChangesGuard, setActiveUnsavedChangesGuard } from '@/utils/navigation/runGuardedNavigation';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
// The opened Machine chooser gets its rows through a recycler that needs native layout.
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
// Unused native Markdown renderer is an external package boundary in this host test.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Unexpected Markdown in Connect'); },
}));

import { Modal } from '@/modal';
import { presentConnectSheet } from './ConnectedServiceSetupModal';
import type * as Testkit from '@/dev/testkit';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { machineAdministrationTargetPreferencesFixture } from '@/dev/testkit/fixtures/machineAdministrationFixture';

const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
const account = { service, accountId: 'work' };

afterEach(async () => { vi.clearAllMocks(); await standardCleanup(); });

describe('presentConnectSheet result lifecycle', () => {
    it.each(['connected', 'selected'] as const)('closes and returns the %s account without navigation', async kind => {
        const result = presentConnectSheet({ service, account, intent: 'link' });
        const modal = vi.mocked(Modal.show).mock.calls.at(-1)![0];
        modal.props?.onResult({ kind, account });
        await expect(result).resolves.toEqual({ kind, account });
        expect(Modal.hide).toHaveBeenCalledWith('modal-id');
        // A shared dismissal arriving after success must not overwrite the outcome.
        modal.onRequestClose?.();
        await expect(result).resolves.toEqual({ kind, account });
    });

    it.each(['onRequestClose', 'onHostUnmount'] as const)('settles dismissal through %s', async close => {
        const result = presentConnectSheet({ service, intent: 'link' });
        vi.mocked(Modal.show).mock.calls.at(-1)![0][close]?.();
        await expect(result).resolves.toEqual({ kind: 'dismissed' });
    });

    it.each([
        { matches: 1, preselected: true },
        { matches: 2, preselected: false },
    ])('opens a token link with $matches compatible saved secrets', async ({ matches, preselected }) => {
        const { createSecretSettingsTestHarness } = await import('@/components/settings/secrets/secretSettingsTestHarness');
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const { ConnectSheetContent } = await import('./ConnectSheetContent');
        const { renderScreen } = await import('@/dev/testkit');
        const home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [{
            id: 'database', name: 'Database password', kind: 'password',
            encryptedValue: { _isSecretValue: true, value: 'sample-password' }, createdAt: 1, updatedAt: 1,
        }] }) });
        try {
            const first = await home.addOwnerResource('plain', 'first-token');
            const second = matches === 2 ? await home.addOwnerResource('plain', 'second-token') : null;
            const result = presentConnectSheet({ scope: home.scope, service: { kind: 'key', keyKind: 'token' }, intent: 'link' });
            const modal = vi.mocked(Modal.show<typeof ConnectSheetContent>).mock.calls.at(-1)![0];
            const screen = await renderScreen(<ConnectSheetContent {...modal.props!} onClose={() => modal.onRequestClose?.()} />);
            try {
                await vi.waitFor(() => expect(screen.findByTestId(`connect-key-sheet:saved:${first.entry.ref}`)).not.toBeNull());
                const selection = `connect-key-sheet:selected:${first.entry.ref}`;
                expect(Boolean(screen.findHostByTestId(selection))).toBe(preselected);
                if (second) {
                    const primary = screen.findByTestId('connect-key-sheet:use');
                    expect(primary?.props.disabled).toBe(true);
                    await screen.pressByTestIdAsync(`connect-key-sheet:saved:${second.entry.ref}`);
                }
                await screen.pressByTestIdAsync('connect-key-sheet:use');
                await expect(result).resolves.toEqual({ kind: 'selected', secretRef: (second ?? first).entry.ref });
            } finally {
                await screen.unmount();
            }
        } finally {
            await home.dispose();
        }
    });

    it('opens every Connect flow as the centred dialog (a phone sheet), whatever control opened it', () => {
        const anchor = { kind: 'rect' as const, rect: { left: 100, top: 200, height: 30 } };
        // A caller holding its trigger's position (an untyped plugin bridge, a stale call) still gets the dialog.
        const accountRequest = { service, intent: 'link' as const, anchor };
        const keyRequest = { service: { kind: 'key' as const }, intent: 'add' as const, anchor };
        const npmRequest = { service: { kind: 'npm-registry-profile' as const }, anchor };
        const openers = [
            () => presentConnectSheet(accountRequest),
            () => presentConnectSheet(keyRequest),
            () => presentConnectSheet(npmRequest),
        ];
        for (const open of openers) {
            const result = open();
            const connect = vi.mocked(Modal.show).mock.calls.at(-1)![0];
            expect(connect.chrome).toMatchObject({ kind: 'card', phonePresentation: 'sheet' });
            expect(connect.chrome).not.toHaveProperty('anchor');
            connect.onRequestClose?.();
            void result;
        }
    });
});

// The real Account lifecycle below owns sockets; replace only the external SDK factory.
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

type CountedLoginSheet = Readonly<{
    screen: Awaited<ReturnType<typeof Testkit.renderScreen>>;
    nativeCommands: readonly Readonly<{ machineId: string; method: string; operation: string }>[];
    chrome: readonly Readonly<{ title?: unknown; subtitle?: unknown; footer?: React.ReactNode }>[];
    modal: Parameters<typeof Modal.show>[0];
    result: ReturnType<typeof presentConnectSheet>;
    target: Readonly<{ serverIdentityId: string; machineId: string }>;
    service: Readonly<{ pluginId: string; localId: string }>;
}>;

/** The composed Connect sheet over a declared login whose declared default is its pasted token, behind its real controller. */
async function withCountedLoginSheet(
    request: (input: Readonly<{ scope: ServerAccountScope;
        service: Readonly<{ pluginId: string; localId: string }>; target: Readonly<{ serverIdentityId: string; machineId: string }> }>) =>
        Parameters<typeof presentConnectSheet>[0] & Readonly<{ intent: 'add' | 'link' | 'reconnect' }>,
    run: (sheet: CountedLoginSheet) => Promise<void>,
    options?: Readonly<{ nativeImportWithSoleMachine?: boolean }>,
) {
    const { indexedDB, IDBKeyRange } = await import('fake-indexeddb');
    vi.stubGlobal('indexedDB', indexedDB);
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);
    const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    const { createPlainAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
    const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { renderScreen, flushHookEffects } = await import('@/dev/testkit');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { profileDefaults } = await import('@/sync/domains/profiles/profile');
    const { settingsDefaults } = await import('@/sync/domains/settings/settings');
    const { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } = await import('@/sync/domains/machines/administration/selectionPreferences');
    const { installConnectedAccountDescriptorProjection, retireConnectedAccountDescriptorProjection } =
        await import('@/sync/domains/connectedServices/connectedServiceRegistry');
    const { apiSocket } = await import('@/sync/api/session/apiSocket');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { ConnectedAccountControlCommandRequestSchema } = await import('@happier-dev/protocol/connect/connectedAccountDaemonRpcV1');
    const scopedService = { pluginId: 'acme.connect-count', localId: 'login' };
    const authentication = options?.nativeImportWithSoleMachine ? {
        defaultModeId: 'native-import', modes: [{
            id: 'native-import', title: 'Import native login', kind: 'manual' as const,
            outcomeReconciliation: 'none' as const, credentialOrigin: 'native_import' as const,
            fields: [{ id: 'source', title: 'Source', secret: false,
                schema: { type: 'string' as const, enum: ['native'] }, default: 'native' }],
        }],
    } : { defaultModeId: 'manual', modes: [
        { id: 'manual', title: 'API token', kind: 'manual' as const, outcomeReconciliation: 'none' as const,
            fields: [{ id: 'token', title: 'Token', secret: true, schema: { type: 'string' as const, minLength: 1 } }] },
        { id: 'device', title: 'Device sign-in', kind: 'oauthDeviceCode' as const, outcomeReconciliation: 'none' as const },
    ] };
    const account = await restoreServerAccountForTest({ serverUrl: 'https://connect-count.test', accountId: 'connect-owner',
        serverIdentityId: 'srv_connect_count', request: async url => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({
                capabilities: { connectedServices: ConnectedServicesCapabilitiesSchema.parse({
                    qualifiedAccounts: { protocolVersion: 4 },
                }) },
            }));
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: 'connect-owner' });
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            return null;
        } });
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    let lifetime: ReturnType<typeof captureActiveServerAccountScopeLifetime> = null;
    const nativeCommands: Array<{ machineId: string; method: string; operation: string }> = [];
    const rpc = vi.spyOn(apiSocket, 'machineRPC').mockImplementation(async <R, A>(_machineId: string, method: string, payload: A): Promise<R> => {
        const request = ConnectedAccountControlCommandRequestSchema.parse(payload);
        nativeCommands.push({ machineId: _machineId, method, operation: request.command.operation });
        const response = request.command.operation === 'describeService' ? {
            status: 'described', service: scopedService,
            descriptor: { id: scopedService.localId, title: 'Counted login', authentication },
            occurrenceId: 'counted-login', sourceCustody: { kind: 'managed', immutableGenerationId: 'counted-artifact', installSource: 'npm' },
            accounts: [], operationTransport: { kind: 'v4' },
        } : { status: 'pendingAttempts', attempts: [] };
        // RPC bytes are unknown at the genuine transport boundary; the caller parses the schema.
        return response as R;
    });
    try {
        await (await import('@/sync/sync')).sync.awaitBootstrapForegroundAcquisition();
        lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the restored Account lifetime');
        const scope = lifetime.scope;
        storage.getState().activateProfileScope(scope);
        await storage.getState().activateSettingsScope(scope);
        storage.getState().applyProfile({ ...profileDefaults, id: scope.accountId });
        const machine = createMachineFixture({ id: 'connect-count-machine', activeAt: Date.now() });
        const target = { serverIdentityId: account.home.serverIdentityId!, machineId: machine.id };
        storage.setState({ settings: { ...settingsDefaults,
            ...(options?.nativeImportWithSoleMachine ? {} : { ...machineAdministrationTargetPreferencesFixture({
                [MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.connectedAccounts]: { ...target, machineId: 'remembered-machine' },
            })}) }, settingsVersion: 1, isDataReady: true });
        const machines = options?.nativeImportWithSoleMachine ? [machine] : [machine,
            createMachineFixture({ id: 'remembered-machine', activeAt: Date.now() })];
        await publishMachineInventoryForTest(scope, machines);
        installConnectedAccountDescriptorProjection({ scopeKey: scope.serverId, status: 'ready', conflicts: [], errorReason: null,
            descriptors: [{ id: scopedService.localId, serviceId: 'counted-login', pluginId: scopedService.pluginId, title: 'Counted login',
                provenance: 'external', sourceKind: 'installed', authentication, capabilities: [],
                availability: { state: 'available', reason: 'resolved' }, diagnostics: [] }] }, lifetime);
        const result = presentConnectSheet(request({ scope, service: scopedService, target }));
        const { ConnectSheetContent } = await import('./ConnectSheetContent');
        const modal = vi.mocked(Modal.show<typeof ConnectSheetContent>).mock.calls.at(-1)![0];
        const chrome: Readonly<{ title?: unknown; subtitle?: unknown; footer?: React.ReactNode }>[] = [];
        const props = modal.props;
        if (!props) throw new Error('Expected Connect sheet props');
        screen = await renderScreen(<InjectedAuthProvider credentials={null}>{React.createElement(ConnectSheetContent,
            { ...props, onClose: () => modal.onRequestClose?.(),
                setChrome: (next: Readonly<{ title?: unknown; subtitle?: unknown; footer?: React.ReactNode }> | null) => { if (next) chrome.push(next); } })}</InjectedAuthProvider>);
        await flushHookEffects({ cycles: 10 });
        await run({ screen, nativeCommands, chrome, modal, result, target, service: scopedService });
    } finally {
        await screen?.unmount();
        rpc.mockRestore();
        if (lifetime) retireConnectedAccountDescriptorProjection(lifetime);
        await account.dispose();
        vi.unstubAllGlobals();
    }
}

it('checks the initial Device sign-in and opens the native token form on the invoking Machine', async () => {
    await withCountedLoginSheet(({ scope, service, target }) => ({ scope, service, initialMachineTarget: target, intent: 'link' }),
        async ({ screen, nativeCommands, target, modal, result }) => {
            const expectedCommand = (operation: string) => ({ machineId: target.machineId,
                method: CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD, operation });
            await vi.waitFor(() => expect(screen.findByTestId('connected-service-setup:method:manual')).not.toBeNull());
            await vi.waitFor(() => expect(nativeCommands).toEqual([expectedCommand('listPendingAttempts')]));
            await screen.pressByTestIdAsync('connected-service-setup:method:manual');
            await vi.waitFor(() => expect(screen.findByTestId('connected-account-manual:token')).not.toBeNull());
            expect(nativeCommands).toEqual([
                expectedCommand('listPendingAttempts'),
                expectedCommand('describeService'),
                expectedCommand('listPendingAttempts'),
            ]);
            modal.onRequestClose?.();
            await expect(result).resolves.toEqual({ kind: 'dismissed' });
        });
}, 180_000);

it('says the caller\'s reason and leads with the service\'s declared method for a non-agent use (R21-D6)', async () => {
    await withCountedLoginSheet(({ scope, service, target }) => ({ scope, service, initialMachineTarget: target, intent: 'add',
        reason: 'Previews read pull requests on this repository.', methodOrder: 'declaredDefault' }),
    async ({ screen, chrome, nativeCommands, modal, result }) => {
        // The declared token method opens directly, with the alternate code sign-in available.
        await vi.waitFor(() => expect(screen.findByTestId('connected-account-manual:token')).not.toBeNull());
        expect(nativeCommands).toEqual([]);
        expect(screen.findByTestId('connected-service-setup:method:device')).not.toBeNull();
        expect(screen.findByTestId('connected-account-device:start')).toBeNull();
        expect(chrome.at(-1)?.subtitle).toBe('Previews read pull requests on this repository.');
        modal.onRequestClose?.();
        await expect(result).resolves.toEqual({ kind: 'dismissed' });
    });
}, 180_000);

it('offers a use that takes only a token the token form, not a sign-in or a saved sign-in', async () => {
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { QualifiedConnectedAccountProfileV4Schema } = await import('@happier-dev/protocol/connect/qualified-connected-account-projections');
    await withCountedLoginSheet(({ scope, service, target }) => {
        const saved = QualifiedConnectedAccountProfileV4Schema.parse({
            ref: { service, accountId: 'saved-login' }, status: 'connected', kind: 'oauth', authenticationModeId: 'device',
            revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
            configurationReady: false, configurationRevision: null, displayName: 'Saved login',
        });
        storage.getState().applyProfile({ ...storage.getState().profile, connectedAccountsV4: [saved] });
        return { scope, service, initialMachineTarget: target, intent: 'link', credentialKinds: ['token'] };
    }, async ({ screen, modal, result }) => {
        await vi.waitFor(() => expect(screen.findByTestId('connected-account-manual:token'), screen.getTextContent()).not.toBeNull());
        expect(screen.findByTestId('connected-service-setup:method:device')).toBeNull();
        expect(screen.getTextContent()).not.toContain('Saved login');
        modal.onRequestClose?.();
        await expect(result).resolves.toEqual({ kind: 'dismissed' });
    });
}, 180_000);

it.each(['reconnect', 'link'] as const)('opens the ways that still work instead of repeating a sign-in that no longer exists (%s)', async intent => {
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { QualifiedConnectedAccountProfileV4Schema } = await import('@happier-dev/protocol/connect/qualified-connected-account-projections');
    await withCountedLoginSheet(({ scope, service, target }) => {
        const kept = QualifiedConnectedAccountProfileV4Schema.parse({
            ref: { service, accountId: 'kept-login' }, status: 'needs_reauth', kind: 'oauth', authenticationModeId: null,
            revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
            configurationReady: false, configurationRevision: null, displayName: 'Kept login',
        });
        storage.getState().applyProfile({ ...storage.getState().profile, connectedAccountsV4: [kept] });
        return { scope, service, initialMachineTarget: target, intent, methodOrder: 'declaredDefault',
            ...(intent === 'reconnect' ? { account: kept.ref } : {}) };
    }, async ({ screen, chrome, modal, result }) => {
        if (intent === 'link') {
            await screen.pressByTestIdAsync('connect-sheet:mode:saved');
            await screen.pressByTestIdAsync('connect-sheet:saved:kept-login');
            expect(screen.getTextContent()).toContain('connectedServicesSettings.signInRetired');
            const { renderScreen } = await import('@/dev/testkit');
            const footer = await renderScreen(<>{chrome.at(-1)?.footer}</>);
            await footer.pressByTestIdAsync('connect-sheet:reconnect');
            await footer.unmount();
        }
        await vi.waitFor(() => expect(screen.findByTestId('connected-account-manual:token'), screen.getTextContent()).not.toBeNull());
        expect(chrome.at(-1)?.title).toBe('connectedServicesSettings.setupServiceTitle(service=Counted login)');
        if (intent === 'reconnect') {
            expect(chrome.at(-1)?.subtitle).toBe('connectedServicesSettings.signInRetiredNext');
            expect(screen.getTextContent()).not.toContain('Kept login');
        }
        modal.onRequestClose?.();
        await expect(result).resolves.toEqual({ kind: 'dismissed' });
    });
}, 180_000);

it('keeps Connect open on the active token form when the first saved account is published', async () => {
    await withCountedLoginSheet(({ scope, service, target }) => ({ scope, service, initialMachineTarget: target,
        intent: 'link', methodOrder: 'declaredDefault' }),
        async ({ screen, service, modal, result, nativeCommands }) => {
            const { storage } = await import('@/sync/domains/state/storageStore');
            const { QualifiedConnectedAccountProfileV4Schema } = await import('@happier-dev/protocol/connect/qualified-connected-account-projections');
            const saved = QualifiedConnectedAccountProfileV4Schema.parse({
                ref: { service, accountId: 'new-token' },
                status: 'connected',
                authenticationModeId: 'manual',
                revisionSemantics: 'revisioned',
                credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
                configurationReady: false,
                configurationRevision: null,
                displayName: 'New token account',
            });
            await vi.waitFor(() => expect(screen.findByTestId('connected-account-manual:token'), JSON.stringify({ text: screen.getTextContent(), nativeCommands })).not.toBeNull());
            await act(async () => screen.changeTextByTestId('connected-account-manual:token', 'synthetic-token'));
            expect(screen.findHostByTestId('connected-account-manual:token')?.props.value).toBe('synthetic-token');
            // Saving can publish the Account profile before the setup controller delivers its result.
            await act(async () => {
                storage.getState().applyProfile({ ...storage.getState().profile, connectedAccountsV4: [saved] });
            });
            expect(screen.findHostByTestId('connected-account-manual:token')?.props.value).toBe('synthetic-token');
            modal.onRequestClose?.();
            await expect(result).resolves.toEqual({ kind: 'dismissed' });
        });
}, 180_000);


it('selects the only import Machine without requesting a draft departure', () => withPopoverWebGlobals(async () => {
    await withCountedLoginSheet(({ scope, service }) => ({ scope, service, intent: 'add', methodOrder: 'declaredDefault' }),
        async ({ screen, target, modal, result }) => {
            const decision = vi.fn(async () => 'keepEditing' as const);
            const dirty = { current: true };
            const trigger = 'connected-service-setup-target.chip';
            const choice = `connected-service-setup-target.picker-option:${target.machineId}`;
            await vi.waitFor(() => {
                const control = screen.findHostByTestId(trigger);
                expect(control).not.toBeNull();
                expect(control?.props.disabled ?? control?.props.accessibilityState?.disabled).not.toBe(true);
            });
            await screen.pressByTestIdAsync(trigger);
            await act(async () => { reportPopoverContentLayout(screen.tree, { width: 320, height: 400 }); });
            await vi.waitFor(() => expect(screen.findHostByTestId('connected-service-setup-target.picker-list')).not.toBeNull());
            await vi.waitFor(() => expect(screen.findHostByTestId(choice)).not.toBeNull());
            setActiveUnsavedChangesGuard({ tag: 'retained-editor', isDirtyRef: dirty, requestDecision: decision });
            try {
                await screen.pressByTestIdAsync(choice);
                expect(decision).not.toHaveBeenCalled();
                expect(dirty.current).toBe(true);
                await vi.waitFor(() => expect(screen.findHostByTestId(choice)).toBeNull());
                expect(screen.findHostByTestId(trigger)).not.toBeNull();
            } finally {
                clearActiveUnsavedChangesGuard();
                modal.onRequestClose?.();
            }
            await expect(result).resolves.toEqual({ kind: 'dismissed' });
        }, { nativeImportWithSoleMachine: true });
}), 180_000);
