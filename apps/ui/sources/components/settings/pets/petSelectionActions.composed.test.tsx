import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

import { createDeferred, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { decideApprovalAsInbox } from '@/dev/testkit/harness/approvalInbox';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { bindMachineAdministrationTargetPreferencesFixture } from '@/dev/testkit/fixtures/machineAdministrationFixture';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import * as machineRpc from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { settingsParse } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storage';
import { getCurrentAuth, setCurrentAuth } from '@/auth/context/currentAuth';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { PET_IMPORT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsPetsV1';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { AccountPetLibraryEntryV1Schema } from '@happier-dev/protocol/pets/accountLibrary';
import { PET_PACKAGE_FORMAT_CODEX_ATLAS_V1 } from '@happier-dev/protocol/pets/constants';
import { ImportedLocalPetPackageV1Schema, PET_DAEMON_RPC_METHODS } from '@happier-dev/protocol/pets/daemonRpc';
import { makeLocalPetCatalogKey, normalizeLocalPetSourceMetadata } from '@/sync/domains/pets/normalizeLocalPetSources';
import { createClientActionReverseDispatcher } from '../../../../../cli/src/session/actions/clientActionReverseDispatch';
import { createCliActionExecutor } from '../../../../../cli/src/session/actions/createCliActionExecutor';
import { createActionSettingsProvider } from '../../../../../cli/src/settings/actionsSettingsProvider';

const routerPush = vi.hoisted(() => vi.fn());
const confirmAction = vi.hoisted(() => vi.fn(async () => false));
const alertAction = vi.hoisted(() => vi.fn());
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { confirm: confirmAction, alert: alertAction } }).module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: routerPush } }).module);
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
const { StorePetListingController } = await import('@/components/store/StorePetListingController');
const { t } = await import('@/text');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const { createUiClientActionReverseHandler } = await import('@/sync/ops/actions/clientActionReverseDispatch');
const { useSelectedPetPackage } = await import('@/components/pets/source/useSelectedPetPackage');
const originalState = storage.getState();
const originalAuth = getCurrentAuth();
afterEach(() => { standardCleanup(); setCurrentAuth(originalAuth); storage.setState(originalState, true); routerPush.mockClear(); alertAction.mockClear(); confirmAction.mockReset(); confirmAction.mockResolvedValue(false); });

const manifest = { id: 'local-cat', displayName: 'Local cat', description: 'A local cat companion.', spritesheetPath: 'spritesheet.webp' };
const localPet = ImportedLocalPetPackageV1Schema.parse({ sourceKey: 'managed:local-cat', petId: manifest.id,
    displayName: manifest.displayName, manifest,
    kind: 'happierManagedLocal', description: manifest.description, originLabel: 'This device',
    previewHandle: { kind: 'daemonSourceKey', sourceKey: 'managed:local-cat' },
    mediaType: 'image/webp', digest: 'sha256:local', sizeBytes: 100 });
const accountPet = AccountPetLibraryEntryV1Schema.parse({ accountPetId: 'account-cat', packageFormat: PET_PACKAGE_FORMAT_CODEX_ATLAS_V1, manifest,
    spritesheetAssetRef: { assetId: 'asset-cat', mediaType: 'image/webp', digest: 'sha256:account', sizeBytes: 100 },
    digest: 'sha256:account', sizeBytes: 100, createdAt: 1, updatedAt: 1, origin: { kind: 'manualImport' } });

function localPetKey(serverId: string): string {
    return makeLocalPetCatalogKey({ daemonTarget: { serverId, machineId: 'pet-machine' }, sourceKey: localPet.sourceKey });
}

async function setup(policy: 'off' | 'ask' | 'allowed') {
    const account = await createSecretSettingsTestHarness({
        serverIdentityId: 'srv_pet_selection',
        features: createRootLayoutFeaturesResponse({ features: { pets: { companion: { enabled: true }, sync: { enabled: true } } },
            capabilities: { serverIdentity: { serverIdentityId: 'srv_pet_selection' } } }),
        settings: settingsParse({ experiments: true, featureToggles: { 'pets.companion': true, 'pets.sync': true }, petsEnabled: true,
            petsSelectedPetRef: { kind: 'builtIn', petId: 'blink' },
            actionsSettingsV1: { v: 1, ...(policy === 'off'
                ? { actions: { 'ui.pet.choose': { disabledSurfaces: ['ui', 'agent', 'mcp'] } } }
                : policy === 'ask' ? { actions: { 'ui.pet.choose': { approvalRequiredSurfaces: ['ui', 'agent', 'mcp'] } } }
                    : { approvalWaivedSurfaces: { 'ui.pet.choose': ['ui', 'agent', 'mcp'] } }) },
        }),
    });
    const request = account.request.getMockImplementation()!;
    account.request.mockImplementation(async (input, init) => new URL(String(input)).pathname === '/v1/account/pets'
        ? Response.json({ ok: true, pets: [accountPet] }) : request(input, init));
    storage.getState().upsertAccountPet(accountPet);
    storage.getState().upsertLocalPetSources(normalizeLocalPetSourceMetadata([localPet], { serverId: account.scope.serverId, machineId: 'pet-machine' }));
    storage.getState().applyLocalSettings({ petsSelectedPetOverride: { kind: 'happierManagedLocal', sourceKey: localPetKey(account.scope.serverId) } });
    return account;
}

describe('pet selection through the canonical Action', () => {
    it.each(['device row', 'Store listing'] as const)('shows the refusal from a %s and keeps the selected companion', async (surface) => {
        const account = await setup('off');
        try {
            if (surface === 'device row') storage.getState().applyLocalSettings({ petsSelectedPetOverride: { kind: 'inherit' } });
            const selected = await renderHook(useSelectedPetPackage);
            const current = selected.getCurrent().source;
            const screen = await renderScreen(surface === 'device row' ? <PetsSettingsScreen />
                : <StorePetListingController reference={{ kind: 'builtIn', petId: 'milo' }} size="details" />);
            await screen.pressByTestIdAsync(surface === 'device row'
                ? 'settings-pets-select-source-local-local-cat' : 'store.pet.listing:companion');
            expect(selected.getCurrent().source).toEqual(current);
            expect(account.settingsWrites).toEqual([]);
            expect(alertAction).toHaveBeenCalledWith(t('common.error'), t('actionConfirmations.turnedOffUnnamedMessage'));
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('says that a pet from a stale Account library row is unavailable', async () => {
        const account = await setup('allowed');
        try {
            const screen = await renderScreen(<PetsSettingsScreen />);
            const request = account.request.getMockImplementation()!;
            account.request.mockImplementation(async (input, init) => new URL(String(input)).pathname === '/v1/account/pets'
                ? Response.json({ ok: true, pets: [] }) : request(input, init));
            const selected = await renderHook(useSelectedPetPackage);
            await screen.pressByTestIdAsync('settings-pets-select-source-account-local-cat');
            expect(selected.getCurrent().source).toMatchObject({ kind: 'happierManagedLocal', sourceKey: localPet.sourceKey });
            expect(account.settingsWrites).toEqual([]);
            expect(alertAction).toHaveBeenCalledWith(t('common.error'), t('errors.actionTargetUnavailable'));
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('keeps selection feedback quiet while a confirmation is open and after cancellation', async () => {
        const account = await setup('ask');
        const decision = createDeferred<boolean>();
        confirmAction.mockReturnValue(decision.promise);
        try {
            const screen = await renderScreen(<PetsSettingsScreen />);
            await act(async () => { void screen.pressByTestIdAsync('settings-pets-built-in-source-milo'); });
            await vi.waitFor(() => expect(confirmAction).toHaveBeenCalledOnce());
            expect(alertAction).not.toHaveBeenCalled();
            await act(async () => { decision.resolve(false); });
            expect(alertAction).not.toHaveBeenCalled();
            expect(storage.getState().localSettings.petsSelectedPetOverride).toEqual({ kind: 'happierManagedLocal', sourceKey: localPetKey(account.scope.serverId) });
            expect(account.settingsWrites).toEqual([]);
        } finally { decision.resolve(false); standardCleanup(); await account.dispose(); }
    });

    it('keeps the selected package on its Machine when another Machine discovers the same package', async () => {
        const account = await setup('allowed');
        const preferences = bindMachineAdministrationTargetPreferencesFixture(account.scope);
        const remoteMachineId = 'other-pet-machine';
        const profileId = getServerProfileById(account.scope.serverId)!.id;
        const rpc = vi.spyOn(machineRpc, 'machineRpcWithServerScope').mockImplementation(async ({ method }) => {
            if (method === PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES) return { ok: true, pets: [{ ...localPet, packageFormat: PET_PACKAGE_FORMAT_CODEX_ATLAS_V1 }] };
            if (method === PET_DAEMON_RPC_METHODS.FORGET_LOCAL_PACKAGE) return { ok: true, sourceKey: localPet.sourceKey };
            return null;
        });
        try {
            storage.getState().applyMachines(
                ['pet-machine', remoteMachineId].map((id) => createMachineFixture({ id, activeAt: Date.now() })),
                true, { sourceServerId: account.scope.serverId },
            );
            preferences.replace({ [MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.pets]: {
                serverIdentityId: 'srv_pet_selection', machineId: remoteMachineId,
            } });
            const selected = await renderHook(useSelectedPetPackage);
            const screen = await renderScreen(<PetsSettingsScreen />);
            await screen.pressByTestIdAsync('settings-pets-select-source-local-local-cat');
            expect(selected.getCurrent().source).toMatchObject({ daemonTarget: { machineId: 'pet-machine' } });

            await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');
            expect(rpc).toHaveBeenCalledWith(expect.objectContaining({
                method: PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES, machineId: remoteMachineId, serverId: profileId,
            }));
            expect(Object.values(storage.getState().localPetSourcesBySourceKey).map((pet) => pet.daemonTarget.machineId))
                .toEqual(['pet-machine', remoteMachineId]);
            expect(selected.getCurrent().source).toMatchObject({ daemonTarget: { machineId: 'pet-machine' } });

            const removals = screen.findAllHostsByTestId('settings-pets-remove-from-device-local-cat');
            expect(removals).toHaveLength(2);
            await act(async () => { await removals[1]!.props.onPress(); });
            expect(rpc.mock.calls.filter(([call]) => call.method === PET_DAEMON_RPC_METHODS.FORGET_LOCAL_PACKAGE))
                .toEqual([[expect.objectContaining({
                    machineId: remoteMachineId, serverId: profileId, payload: { sourceKey: localPet.sourceKey },
                })]]);
            expect(Object.values(storage.getState().localPetSourcesBySourceKey).map((pet) => pet.daemonTarget.machineId))
                .toEqual(['pet-machine']);
            expect(selected.getCurrent().source).toMatchObject({ daemonTarget: { machineId: 'pet-machine' } });
        } finally { rpc.mockRestore(); standardCleanup(); await account.dispose(); }
    });

    it('publishes a same-Home import once and persists it as the selected Account pet', async () => {
        const account = await setup('allowed');
        const preferences = bindMachineAdministrationTargetPreferencesFixture(account.scope);
        const accountPetRef = { kind: 'accountPet', accountPetId: accountPet.accountPetId };
        const rpc = vi.spyOn(machineRpc, 'machineRpcWithServerScope').mockImplementation(async ({ method }) => {
            if (method === PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES) {
                return { ok: true, pets: [{ ...localPet, kind: 'detectedCodexHome', packageFormat: PET_PACKAGE_FORMAT_CODEX_ATLAS_V1 }] };
            }
            if (method === PET_DAEMON_RPC_METHODS.IMPORT_ACCOUNT_PACKAGE) {
                return { ok: true, target: 'account', account: { ok: true, pet: accountPet } };
            }
            return null;
        });
        storage.getState().removeAccountPet(accountPet.accountPetId);
        const publications: unknown[] = [];
        const unsubscribe = storage.subscribe((state, previous) => {
            if (state.accountPetsById !== previous.accountPetsById) publications.push(state.accountPetsById);
        });
        try {
            account.replaceSettings(settingsParse({ ...account.persistedSettings,
                actionsSettingsV1: { v: 1, approvalWaivedSurfaces: {
                    'ui.pet.choose': ['ui'],
                    [PET_IMPORT_ACTION_ID_V1]: ['ui'],
                } },
            }));
            storage.getState().applyMachines(
                [createMachineFixture({ id: 'pet-machine', activeAt: Date.now() })],
                true, { sourceServerId: account.scope.serverId },
            );
            preferences.replace({ [MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.pets]: {
                serverIdentityId: 'srv_pet_selection', machineId: 'pet-machine',
            } });
            const screen = await renderScreen(<PetsSettingsScreen />);
            await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');
            await screen.pressByTestIdAsync('settings-pets-import-to-account-local-cat');

            expect(rpc.mock.calls.filter(([call]) => call.method === PET_DAEMON_RPC_METHODS.IMPORT_ACCOUNT_PACKAGE))
                .toEqual([[expect.objectContaining({ machineId: 'pet-machine', payload: { sourceKey: localPet.sourceKey } })]]);
            expect(account.persistedSettings.petsSelectedPetRef).toEqual(accountPetRef);
            expect(account.settingsWrites).toHaveLength(1);
            expect(publications).toEqual([{ [accountPet.accountPetId]: accountPet }]);
            expect(screen.findByTestId('settings-pets-select-source-account-local-cat')).not.toBeNull();
        } finally { unsubscribe(); rpc.mockRestore(); standardCleanup(); await account.dispose(); }
    });

    it('admits mounted account selection under Off, rejected Ask, approved Ask and Allowed', async () => {
        const account = await setup('off');
        try {
            const screen = await renderScreen(<PetsSettingsScreen />);
            const selected = await renderHook(useSelectedPetPackage);
            const initialOverride = storage.getState().localSettings.petsSelectedPetOverride;
            const choose = () => screen.pressByTestIdAsync('settings-pets-built-in-source-milo');
            const agentChoose = () => createDefaultActionExecutor().execute('ui.pet.choose', { petRef: { kind: 'builtIn', petId: 'milo' } },
                { surface: 'agent', authority: 'account_automation', serverId: account.scope.serverId,
                    actionCaller: { kind: 'host' }, actionRequestId: 'pet-agent-selection' });
            await choose();
            expect(await agentChoose()).toMatchObject({ ok: false });
            expect(account.persistedSettings.petsSelectedPetRef).toEqual({ kind: 'builtIn', petId: 'blink' });
            expect(storage.getState().localSettings.petsSelectedPetOverride).toEqual(initialOverride);
            expect(account.settingsWrites).toEqual([]);
            await act(async () => { account.replaceSettings(settingsParse({ ...account.persistedSettings,
                actionsSettingsV1: { v: 1, actions: { 'ui.pet.choose': { approvalRequiredSurfaces: ['ui', 'agent'] } } },
            })); });
            const agentRequest = await agentChoose();
            expect({ ok: agentRequest.ok, ...(!agentRequest.ok ? { errorCode: agentRequest.errorCode } : {}) }).toEqual({ ok: true });
            if (!agentRequest.ok) throw new Error(agentRequest.errorCode);
            const agentApproval = ActionApprovalRequestCreatedResultSchema.parse(agentRequest.result);
            await decideApprovalAsInbox(account.scope.serverId, agentApproval.artifactId, 'reject');
            expect(account.settingsWrites).toEqual([]);
            await act(async () => { void choose(); });
            await vi.waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
            expect(storage.getState().localSettings.petsSelectedPetOverride).toEqual(initialOverride);
            expect(account.settingsWrites).toEqual([]);
            expect(storage.getState().localSettings.petsSelectedPetOverride).toEqual(initialOverride);
            confirmAction.mockResolvedValue(true);
            await act(async () => { void choose(); });
            await vi.waitFor(() => expect(account.persistedSettings.petsSelectedPetRef).toEqual({ kind: 'builtIn', petId: 'milo' }));
            expect(confirmAction).toHaveBeenCalledTimes(2);
            expect(storage.getState().localSettings.petsSelectedPetOverride).toEqual({ kind: 'inherit' });
            expect(selected.getCurrent().source).toMatchObject({ kind: 'builtIn', petId: 'milo' });
            await act(async () => { account.replaceSettings(settingsParse({ ...account.persistedSettings,
                actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'ui.pet.choose': ['ui'] } },
            })); });
            await screen.pressByTestIdAsync('settings-pets-built-in-source-fury');
            await vi.waitFor(() => expect(account.persistedSettings.petsSelectedPetRef).toEqual({ kind: 'builtIn', petId: 'fury' }));
            expect(account.persistedSettings.petsEnabled).toBe(true);
            expect(account.artifacts.list()).toHaveLength(1);
            expect(confirmAction).toHaveBeenCalledTimes(2);
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('projects admitted Agent selection to the UI, validates catalog refs, and keeps failed account writes from clearing the override', async () => {
        const account = await setup('allowed');
        try {
            const selected = await renderHook(useSelectedPetPackage);
            const screen = await renderScreen(<PetsSettingsScreen />);
            let connected = true;
            const receive = createUiClientActionReverseHandler({ ...account.scope, isCurrent: () => true });
            const executor = createCliActionExecutor({ token: account.credentials.token, sessionId: '',
                credentials: { token: account.credentials.token, encryption: null, credentialProvenance: 'stored_session' },
                serverId: account.scope.serverId, serverHttpBaseUrl: new URL(String(account.request.mock.calls[0]![0])).origin,
                pluginActionExecutionOwner: 'current_process',
                actionsSettingsProvider: createActionSettingsProvider({ getAccountSettings: () => account.persistedSettings }),
                clientActionExecute: createClientActionReverseDispatcher(() => ({
                    hasConnectedClientRpcHandler: () => connected,
                    // Only the Machine-to-App network hop is substituted; both real executors and the carrier stay live.
                    callConnectedClientRpc: async (_method, payload, options) => {
                        // The server selects the receiver; a withdrawn App is typed absence before any client executes.
                        if (!connected) return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
                        options.onIssued();
                        return { ok: true, result: await receive(JSON.parse(JSON.stringify(payload)), { signal: new AbortController().signal }) };
                    },
                })),
            });
            const context = { surface: 'agent' as const, serverId: account.scope.serverId, authority: 'account_automation' as const };
            expect(getActionSpec('ui.pet.choose').surfaces).toMatchObject({ agent: true, mcp: true });
            await act(async () => { expect(await executor.execute('ui.pet.choose', { petRef: { kind: 'accountPet', accountPetId: accountPet.accountPetId } }, { ...context, surface: 'mcp' })).toMatchObject({ ok: true }); });
            expect(selected.getCurrent().source).toMatchObject({ kind: 'accountPet', accountPetId: accountPet.accountPetId });
            await screen.pressByTestIdAsync('settings-pets-select-source-local-local-cat');
            await vi.waitFor(() => expect(selected.getCurrent().source).toMatchObject({ kind: 'happierManagedLocal', sourceKey: localPet.sourceKey }));
            await act(async () => { expect(await executor.execute('ui.pet.choose', { deviceOverride: { kind: 'happierManagedLocal', sourceKey: localPetKey(account.scope.serverId) } }, context)).toMatchObject({ ok: true }); });
            expect(selected.getCurrent().source).toMatchObject({ kind: 'happierManagedLocal', sourceKey: localPet.sourceKey });
            const override = storage.getState().localSettings.petsSelectedPetOverride;
            for (const input of [{ petRef: { kind: 'builtIn', petId: 'absent' } }, { petRef: { kind: 'accountPet', accountPetId: 'absent' } },
                { deviceOverride: { kind: 'happierManagedLocal', sourceKey: 'absent' } }]) {
                expect(await executor.execute('ui.pet.choose', input, context)).toMatchObject({ ok: false, errorCode: 'pet_not_found' });
            }
            account.setRejectSettingsWrites(true);
            expect(await executor.execute('ui.pet.choose', { petRef: { kind: 'builtIn', petId: 'oli' } }, context)).toMatchObject({ ok: false });
            expect(storage.getState().localSettings.petsSelectedPetOverride).toEqual(override);
            account.setRejectSettingsWrites(false);
            await act(async () => { expect(await executor.execute('ui.pet.choose', { deviceOverride: { kind: 'inherit' } }, context)).toMatchObject({ ok: true }); });
            expect(selected.getCurrent().source).toMatchObject({ kind: 'accountPet', accountPetId: accountPet.accountPetId });
            await screen.pressByTestIdAsync('settings-pets-select-source-account-local-cat');
            expect(storage.getState().localSettings.petsSelectedPetOverride).toEqual({ kind: 'inherit' });
            expect(await createDefaultActionExecutor().execute('ui.pet.choose', {}, { surface: 'ui', serverId: account.scope.serverId })).toMatchObject({ ok: true });
            expect(routerPush).toHaveBeenCalledWith('/settings/pets');
            connected = false;
            expect(await executor.execute('ui.pet.choose', { petRef: { kind: 'builtIn', petId: 'blink' } }, context))
                .toMatchObject({ ok: false, errorCode: 'unavailable', error: 'noClient' });
            expect(account.persistedSettings.petsSelectedPetRef).toEqual({ kind: 'accountPet', accountPetId: accountPet.accountPetId });
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('clears a selected local source through admission before its device removal', async () => {
        const account = await setup('off');
        try {
            const screen = await renderScreen(<PetsSettingsScreen />);
            await screen.pressByTestIdAsync('settings-pets-remove-from-device-local-cat');
            expect(storage.getState().localPetSourcesBySourceKey[localPetKey(account.scope.serverId)]).toBeDefined();
            expect(storage.getState().localSettings.petsSelectedPetOverride).toEqual({ kind: 'happierManagedLocal', sourceKey: localPetKey(account.scope.serverId) });
            await act(async () => { account.replaceSettings(settingsParse({ ...account.persistedSettings,
                actionsSettingsV1: { v: 1, actions: { 'ui.pet.choose': { approvalRequiredSurfaces: ['ui'] } } },
            })); });
            await screen.pressByTestIdAsync('settings-pets-remove-from-device-local-cat');
            await vi.waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
            expect(storage.getState().localPetSourcesBySourceKey[localPetKey(account.scope.serverId)]).toBeDefined();
            expect(account.artifacts.list()).toEqual([]);
            expect(storage.getState().localPetSourcesBySourceKey[localPetKey(account.scope.serverId)]).toBeDefined();
            expect(storage.getState().localSettings.petsSelectedPetOverride).toEqual({ kind: 'happierManagedLocal', sourceKey: localPetKey(account.scope.serverId) });
            await act(async () => { account.replaceSettings(settingsParse({ ...account.persistedSettings,
                actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'ui.pet.choose': ['ui'] } },
            })); });
            await screen.pressByTestIdAsync('settings-pets-remove-from-device-local-cat');
            await vi.waitFor(() => expect(storage.getState().localPetSourcesBySourceKey[localPetKey(account.scope.serverId)]).toBeUndefined());
            expect(storage.getState().localSettings.petsSelectedPetOverride).toEqual({ kind: 'inherit' });
        } finally { standardCleanup(); await account.dispose(); }
    });
});
