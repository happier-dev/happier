import * as React from 'react';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { StyleSheet } from 'react-native';
import {
    PET_DAEMON_RPC_METHODS,
    type DiscoveredPetPackageV1,
    type ImportedLocalPetPackageV1,
} from '@happier-dev/protocol/pets/daemonRpc';
import {
    PET_PACKAGE_FORMAT_CODEX_ATLAS_V1} from '@happier-dev/protocol/pets/constants';
import {
    type AccountPetLibraryEntryV1} from '@happier-dev/protocol/pets/accountLibrary';
import type { StoreApi, UseBoundStore } from 'zustand';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, type ReactTestInstance } from 'react-test-renderer';

import { createPassThroughModule } from '@/dev/testkit/mocks/components';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { resolveLocalPetCatalogKey } from '@/sync/domains/pets/normalizeLocalPetSources';
import type { LocalPetSourceMetadata } from '@/sync/domains/pets/localPetSourceTypes';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { StorageState } from '@/sync/store/types';
import {
    flushHookEffects,
    invokeTestInstanceHandler,
    renderScreen,
    standardCleanup,
    type RenderScreenResult,
} from '@/dev/testkit';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const featureState = vi.hoisted(() => ({
    companionEnabled: true,
    syncEnabled: false,
}));
const desktopHostState = vi.hoisted(() => ({
    kind: 'tauri' as 'tauri' | 'electron' | null,
}));
const localSettingsState = vi.hoisted(() => ({
    petsDetectCodexPets: true,
    petsCompanionSizeScale: 1,
    petsSelectedPetOverride: { kind: 'inherit' } as
        | { kind: 'inherit' }
        | { kind: 'detectedCodexHome'; sourceKey: string }
        | { kind: 'happierManagedLocal'; sourceKey: string },
}));

const applySettingsSpy = vi.hoisted(() => vi.fn());
const applyLocalSettingsSpy = vi.hoisted(() => vi.fn());
const machineRpcWithServerScopeMock = vi.hoisted(() => vi.fn());
const petPreviewCredentials = vi.hoisted(() => ({ accountId: '', token: '' }));
const accountPetsState = vi.hoisted(() => ({
    current: {} as Record<string, AccountPetLibraryEntryV1>,
}));
const accountPetListeners = vi.hoisted(() => new Set<() => void>());
function subscribeToAccountPets(listener: () => void): () => void {
    accountPetListeners.add(listener);
    return () => { accountPetListeners.delete(listener); };
}
const upsertAccountPetSpy = vi.hoisted(() => vi.fn((pet: AccountPetLibraryEntryV1) => {
    accountPetsState.current = {
        ...accountPetsState.current,
        [pet.accountPetId]: pet,
    };
    for (const listener of accountPetListeners) listener();
}));
const localPetSourcesState = vi.hoisted(() => ({
    current: {} as Record<string, LocalPetSourceMetadata>,
}));
const localPetSourceListeners = vi.hoisted(() => new Set<() => void>());
function subscribeToLocalPetSources(listener: () => void): () => void {
    localPetSourceListeners.add(listener);
    return () => { localPetSourceListeners.delete(listener); };
}
const upsertLocalPetSourcesSpy = vi.hoisted(() => vi.fn((sources: readonly LocalPetSourceMetadata[]) => {
    const next = { ...localPetSourcesState.current };
    const keys = sources.map((source) => {
        const key = resolveLocalPetCatalogKey(next, source);
        next[key] = source;
        return key;
    });
    localPetSourcesState.current = next;
    for (const listener of localPetSourceListeners) listener();
    return keys;
}));
const removeLocalPetSourceSpy = vi.hoisted(() => vi.fn((sourceKey: string) => {
    const next = { ...localPetSourcesState.current };
    delete next[sourceKey];
    localPetSourcesState.current = next;
    for (const listener of localPetSourceListeners) listener();
}));
const machinesState = vi.hoisted((): { current: Machine[] } => ({
    current: [
        {
            id: 'machine-pets',
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            active: true,
            activeAt: 1,
            metadata: {
                host: 'pets.local',
                platform: 'darwin',
                happyCliVersion: '0.0.0-test',
                happyHomeDir: '/Users/tester/.happy-dev',
                homeDir: '/Users/tester',
            },
            metadataVersion: 1,
            daemonState: null,
            daemonStateVersion: 1,
        },
    ],
}));
const activeServerSnapshotState = vi.hoisted(() => ({
    current: {
        serverId: 'server-pets',
        serverUrl: 'https://pets.example.test',
        generation: 1,
    },
}));
const administrationTargetState = vi.hoisted(() => {
    const state: {
        current: {
            target: { serverIdentityId: string; machineId: string };
            serverId: string;
            machine: { id: string };
        } | null;
    } = {
        current: {
            target: { serverIdentityId: 'server-pets', machineId: 'machine-pets' },
            serverId: 'server-pets',
            machine: { id: 'machine-pets' },
        },
    };
    return Object.assign(state, {
        resolveExecutionTarget: () => state.current,
    });
});
let translationPrefix = 'en';

const petManifest = {
    id: 'blink-e2e-fixture',
    displayName: 'Blink fixture',
    description: 'Test pet fixture',
    spritesheetPath: 'spritesheet.webp',
} as const;

const detectedPet = {
    sourceKey: 'detected:blink-e2e-fixture',
    kind: 'detectedCodexHome',
    petId: petManifest.id,
    displayName: petManifest.displayName,
    description: petManifest.description,
    originLabel: 'Codex home',
    packageFormat: PET_PACKAGE_FORMAT_CODEX_ATLAS_V1,
    manifest: petManifest,
    mediaType: 'image/webp',
    digest: 'sha256:detected',
    sizeBytes: 128,
} satisfies DiscoveredPetPackageV1;

const alternatePetManifest = {
    id: 'milo-e2e-fixture',
    displayName: 'Milo fixture',
    description: 'Alternate test pet fixture',
    spritesheetPath: 'spritesheet.webp',
} as const;

const alternateDetectedPet = {
    sourceKey: 'detected:milo-e2e-fixture',
    kind: 'detectedCodexHome',
    petId: alternatePetManifest.id,
    displayName: alternatePetManifest.displayName,
    description: alternatePetManifest.description,
    originLabel: 'Codex home',
    packageFormat: PET_PACKAGE_FORMAT_CODEX_ATLAS_V1,
    manifest: alternatePetManifest,
    mediaType: 'image/webp',
    digest: 'sha256:alternate-detected',
    sizeBytes: 256,
} satisfies DiscoveredPetPackageV1;

const importedLocalPet = {
    sourceKey: 'managed:blink-e2e-fixture',
    kind: 'happierManagedLocal',
    petId: petManifest.id,
    displayName: petManifest.displayName,
    description: petManifest.description,
    originLabel: 'This device',
    digest: 'sha256:managed',
    sizeBytes: 128,
    mediaType: 'image/webp',
    previewHandle: {
        kind: 'daemonSourceKey',
        sourceKey: 'managed:blink-e2e-fixture',
    },
    manifest: petManifest,
} satisfies ImportedLocalPetPackageV1;

const importedLocalPetMetadata = {
    sourceKey: importedLocalPet.sourceKey,
    kind: importedLocalPet.kind,
    displayName: importedLocalPet.displayName,
    petId: importedLocalPet.petId,
    mediaType: importedLocalPet.mediaType,
    digest: importedLocalPet.digest,
    sizeBytes: importedLocalPet.sizeBytes,
    daemonTarget: {
        serverId: 'server-pets',
        machineId: 'machine-pets',
    },
} satisfies LocalPetSourceMetadata;

const alternateImportedLocalPet = {
    sourceKey: 'managed:milo-e2e-fixture',
    kind: 'happierManagedLocal',
    petId: alternatePetManifest.id,
    displayName: alternatePetManifest.displayName,
    description: alternatePetManifest.description,
    originLabel: 'This device',
    digest: 'sha256:alternate-managed',
    sizeBytes: 256,
    mediaType: 'image/webp',
    previewHandle: {
        kind: 'daemonSourceKey',
        sourceKey: 'managed:milo-e2e-fixture',
    },
    manifest: alternatePetManifest,
} satisfies ImportedLocalPetPackageV1;

const accountPet = {
    accountPetId: 'account-pet-1',
    packageFormat: PET_PACKAGE_FORMAT_CODEX_ATLAS_V1,
    manifest: petManifest,
    spritesheetAssetRef: {
        assetId: 'asset-pet-1',
        mediaType: 'image/webp',
        digest: 'sha256:asset',
        sizeBytes: 128,
    },
    digest: 'sha256:account',
    sizeBytes: 128,
    createdAt: 1,
    updatedAt: 1,
    origin: { kind: 'detectedCodexHome', homeKind: 'user' },
} satisfies AccountPetLibraryEntryV1;

const expectedBuiltInPetIds = ['blink', 'fury', 'milo', 'oli', 'titi'] as const;

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: (featureId: string) => {
        if (featureId === 'pets.companion') return featureState.companionEnabled;
        if (featureId === 'pets.sync') return featureState.syncEnabled;
        return false;
    },
}));

vi.mock('@/hooks/server/useFeatureDecision', () => ({
    useFeatureDecision: (featureId: string) => {
        const enabled =
            featureId === 'pets.companion'
                ? featureState.companionEnabled
                : featureId === 'pets.sync'
                    ? featureState.syncEnabled
                    : false;
        return enabled
            ? { state: 'enabled' }
            : { state: 'disabled', blockedBy: 'server', blockerCode: 'feature_disabled' };
    },
}));

vi.mock('@/hooks/server/useActiveServerSnapshot', () => ({
    useActiveServerSnapshot: () => activeServerSnapshotState.current,
}));

vi.mock('@/sync/domains/machines/administration/useTargetSelection', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/machines/administration/useTargetSelection')>();
    return {
        ...actual,
        useMachineAdministrationTargetSelection: () => {
            const target = administrationTargetState.current;
            return {
                selectedTarget: target?.target ?? null,
                selectedTargetServerMatchesActiveAccount: actual.doesMachineAdministrationTargetMatchActiveAccount({
                    target: target?.target ?? null,
                    activeAccountServerId: activeServerSnapshotState.current.serverId,
                }),
                canExecute: target !== null,
                resolveExecutionTarget: administrationTargetState.resolveExecutionTarget,
            };
        },
    };
});

vi.mock('@/components/settings/machines/MachineAdministrationTargetSelector', () => ({
    MachineAdministrationTargetSelector: (props: Record<string, unknown>) => (
        React.createElement('MachineAdministrationTargetSelector', props)
    ),
}));

vi.mock('@/utils/platform/desktopHost', async (importOriginal) => {
    const { createDesktopHostModuleMock } = await import('@/dev/testkit/mocks/desktopHost');
    return createDesktopHostModuleMock({
        importOriginal,
        overrides: {
            desktopHostKind: () => desktopHostState.kind,
            isDesktopHost: () => desktopHostState.kind !== null,
            getDesktopHostWindowLabel: () => null,
            listenDesktopHostEvent: async () => () => {},
        },
    });
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key: string, args?: { code?: string }) => (
            key === 'settingsPets.removeFromDeviceDaemonErrorSubtitle' && args?.code
                ? `${translationPrefix}:${key} (${args.code})`
                : `${translationPrefix}:${key}`
        ),
        translateLoose: (key: string) => `${translationPrefix}:${key}`,
        getPreferredLanguage: () => translationPrefix,
    });
});

vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const { createStorageModuleMock, createStorageStoreMock } = await import('@/dev/testkit/mocks/storage');
    const { settingsDefaults } = await import('@/sync/domains/settings/settings');
    const { localSettingsDefaults } = await import('@/sync/domains/settings/localSettings');

    const createPetsStorageStore = () =>
        createStorageStoreMock({
            accountPetsById: accountPetsState.current,
            upsertAccountPet: upsertAccountPetSpy,
            localPetSourcesBySourceKey: localPetSourcesState.current,
            upsertLocalPetSources: upsertLocalPetSourcesSpy,
            removeLocalPetSource: removeLocalPetSourceSpy,
        } as Partial<StorageState> & {
            upsertLocalPetSources: typeof upsertLocalPetSourcesSpy;
            removeLocalPetSource: typeof removeLocalPetSourceSpy;
        });
    function storageStub(): StorageState;
    function storageStub<U>(selector: (state: StorageState) => U): U;
    function storageStub<U>(selector?: (state: StorageState) => U): StorageState | U {
        const store = createPetsStorageStore();
        return selector ? store(selector) : store();
    }
    const storage = Object.assign(storageStub, {
        getState: () => createPetsStorageStore().getState(),
        getInitialState: () => createPetsStorageStore().getInitialState(),
        setState: () => undefined,
        subscribe: () => () => undefined,
        destroy: () => undefined,
    }) satisfies UseBoundStore<StoreApi<StorageState>>;

    function usePetsStorage(): StorageState;
    function usePetsStorage<U>(selector: (state: StorageState) => U): U;
    function usePetsStorage<U>(selector?: (state: StorageState) => U): StorageState | U {
        React.useSyncExternalStore(subscribeToAccountPets, () => accountPetsState.current);
        React.useSyncExternalStore(subscribeToLocalPetSources, () => localPetSourcesState.current);
        return selector ? storage(selector) : storage();
    }

    return createStorageModuleMock({
        importOriginal,
        overrides: {
            useSettingsSelector: (selector) => selector({
                ...settingsDefaults,
                petsEnabled: false,
                petsSelectedPetRef: { kind: 'builtIn', petId: 'blink' },
                petsDesktopOverlayDefaultEnabled: true,
            }),
            useLocalSetting: (name: keyof typeof localSettingsDefaults) => ({
                ...localSettingsDefaults,
                petsEnabledOverride: 'inherit',
                petsSelectedPetOverride: localSettingsState.petsSelectedPetOverride,
                petsCompanionSizeScale: localSettingsState.petsCompanionSizeScale,
                petsDetectCodexPets: localSettingsState.petsDetectCodexPets,
                desktopPetOverlayEnabledOverride: 'inherit',
                desktopPetOverlayAnchor: 'bottomRight',
                desktopPetOverlayLocked: false,
            })[name],
            useAllMachines: () => machinesState.current,
            storage,
            useStorage: usePetsStorage,
        },
    });
});

vi.mock('@/sync/store/settingsWriters', () => ({
    useApplySettings: () => applySettingsSpy,
    useApplyLocalSettings: () => applyLocalSettingsSpy,
    // Settings › Pets runs the import on its administration target's Home, never the Account settings scope.
    useAccountSettingsScope: () => null,
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: machineRpcWithServerScopeMock,
}));

vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
    return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => createPassThroughModule(['DropdownMenu']));

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

// Compile the full screen graph during collection; request-lifetime tests measure the running screen.
await import('./PetsSettingsScreen');
const realMachineRpc = await vi.importActual<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>(
    '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc',
);

function findAllSourceRows(screen: RenderScreenResult) {
    return screen.findAll((node) => {
        const testID = node.props?.testID;
        return typeof testID === 'string' && testID.startsWith('settings-pets-select-source');
    });
}

type TestRowAction = Readonly<{
    id: string;
    onPress: () => void | Promise<void>;
}>;

function findSettingsItemByTestId(screen: RenderScreenResult, testID: string): ReactTestInstance | null {
    return screen.findAll((node) => (
        node.props?.testID === testID
        && typeof node.props?.title !== 'undefined'
    ))[0] ?? null;
}

function findSegmentedChoice(screen: RenderScreenResult, testIDPrefix: string): ReactTestInstance | null {
    return screen.findAll((node) => (
        node.props?.testIDPrefix === testIDPrefix
        && typeof node.props?.onChange === 'function'
        && Array.isArray(node.props?.options)
    ))[0] ?? null;
}

function hasDescendantTestId(node: ReactTestInstance | null, testID: string): boolean {
    if (!node) return false;
    return node.findAll((candidate) => candidate.props?.testID === testID).length > 0;
}

function readNumericStyleValue(node: ReactTestInstance | null, key: 'width' | 'height'): number | null {
    const value = StyleSheet.flatten(node?.props?.style)?.[key];
    return typeof value === 'number' ? value : null;
}

function createDeferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((promiseResolve, promiseReject) => {
        resolve = promiseResolve;
        reject = promiseReject;
    });
    return { promise, resolve, reject };
}

function findRowAction(screen: RenderScreenResult, rowTestID: string, actionId: string): TestRowAction | null {
    const row = findSettingsItemByTestId(screen, rowTestID);
    expect(row).not.toBeNull();
    const rightElement: unknown = row?.props.rightElement;
    expect(React.isValidElement<{ actions?: readonly TestRowAction[] }>(rightElement)).toBe(true);
    if (!React.isValidElement<{ actions?: readonly TestRowAction[] }>(rightElement)) return null;
    const action = rightElement.props.actions?.find((candidate) => candidate.id === actionId) ?? null;
    expect(action).not.toBeNull();
    return action;
}

async function pressRowAction(screen: RenderScreenResult, rowTestID: string, actionId: string): Promise<void> {
    const action = findRowAction(screen, rowTestID, actionId);
    if (!action) return;
    await act(async () => {
        await action.onPress();
    });
}

const importHomes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(importHomes);

async function renderAccountPetImport() {
    const { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeBinding } =
        await import('@/sync/domains/scope/useServerCredentialAccountScopes');
    const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
    const serverId = 'server-pets';
    let binding: ReturnType<typeof useServerCredentialAccountScopeBinding>['binding'] = null;
    function Wrapper({ children }: React.PropsWithChildren) {
        const state = useServerCredentialAccountScopeBinding(serverId);
        binding = state.binding;
        return <ServerCredentialAccountScopeBindingProvider serverId={serverId} state={state}>
            {children}
        </ServerCredentialAccountScopeBindingProvider>;
    }
    const screen = await renderScreen(<PetsSettingsScreen />, { wrapper: Wrapper });
    await vi.waitFor(() => {
        expect(binding?.isCurrent()).toBe(true);
        expect(binding?.scope.accountId).toBe(petPreviewCredentials.accountId);
    });
    return { screen, PetsSettingsScreen };
}

describe('PetsSettingsScreen', () => {
    beforeEach(async ({ task }) => {
        // Each test owns a separate credential scope, including completed preview assets.
        petPreviewCredentials.accountId = `pet-settings-${task.id}`;
        petPreviewCredentials.token = createAccountTokenForTests(petPreviewCredentials.accountId, { currentAccount: true });
        await importHomes.reset();
        await importHomes.addHome({ name: 'Pets', serverUrl: 'https://server-pets',
            accountId: petPreviewCredentials.accountId, credentials: { token: petPreviewCredentials.token }, active: false });
    });

    afterEach(async () => {
        standardCleanup();
        featureState.companionEnabled = true;
        featureState.syncEnabled = false;
        desktopHostState.kind = 'tauri';
        localSettingsState.petsDetectCodexPets = true;
        localSettingsState.petsCompanionSizeScale = 1;
        localSettingsState.petsSelectedPetOverride = { kind: 'inherit' };
        applySettingsSpy.mockClear();
        applyLocalSettingsSpy.mockClear();
        machineRpcWithServerScopeMock.mockReset();
        upsertAccountPetSpy.mockClear();
        vi.mocked((await import('@/modal')).Modal.alert).mockClear();
        upsertLocalPetSourcesSpy.mockClear();
        removeLocalPetSourceSpy.mockClear();
        accountPetsState.current = {};
        localPetSourcesState.current = {};
        machinesState.current = [createMachineFixture({ id: 'machine-pets' })];
        activeServerSnapshotState.current = {
            serverId: 'server-pets',
            serverUrl: 'https://pets.example.test',
            generation: 1,
        };
        administrationTargetState.current = {
            target: { serverIdentityId: 'server-pets', machineId: 'machine-pets' },
            serverId: 'server-pets',
            machine: { id: 'machine-pets' },
        };
        translationPrefix = 'en';
    });

    it('shows local-only pet controls when companion is enabled and sync is unavailable', async () => {
        featureState.companionEnabled = true;
        featureState.syncEnabled = false;

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        expect(screen.findByTestId('settings-pets-preview')).toBeNull();
        expect(screen.findByTestId('settings-pets-preview-sprite')).toBeNull();
        expect(screen.findByTestId('settings-pets-local-library-list')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-codex-library-list')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-codex-detect-group')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-detected-codex-pets-list')).toBeNull();
        expect(screen.findByTestId('settings-pets-detect-codex-pets')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-use-on-this-device')).toBeNull();
        expect(screen.findByTestId('settings-pets-built-in-source-blink')).not.toBeNull();
        expect(findAllSourceRows(screen)).toHaveLength(0);
        expect(screen.findByTestId('settings-pets-account-library-list')).toBeNull();
        expect(screen.findByTestId('settings-pets-import-to-account')).toBeNull();
    });

    it('renders bundled built-in pets as selectable account default sources', async () => {
        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        expect(screen.findByTestId('settings-pets-device-pet-grid')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-built-in-card-grid')).not.toBeNull();
        for (const petId of expectedBuiltInPetIds) {
            expect(screen.findByTestId(`settings-pets-built-in-tile-${petId}`)).not.toBeNull();
            expect(screen.findByTestId(`settings-pets-built-in-source-${petId}`)).not.toBeNull();
            expect(screen.findByTestId(`settings-pets-built-in-card-${petId}`)).not.toBeNull();
            expect(screen.findByTestId(`settings-pets-built-in-preview-${petId}`)).not.toBeNull();
            expect(readNumericStyleValue(
                screen.findByTestId(`settings-pets-built-in-preview-${petId}`),
                'width',
            )).toBeGreaterThanOrEqual(104);
            expect(readNumericStyleValue(
                screen.findByTestId(`settings-pets-built-in-preview-${petId}`),
                'height',
            )).toBeGreaterThanOrEqual(112);
        }
        expect(screen.findByTestId('settings-pets-built-in-source-holly')).toBeNull();
        // The tile is a radio, so its selected state is announced as checked, and only the chosen pet is.
        expect(screen.findByTestId('settings-pets-built-in-source-blink')?.props.accessibilityRole).toBe('radio');
        expect(screen.findByTestId('settings-pets-built-in-source-blink')?.props.accessibilityState).toEqual({ checked: true });
        expect(screen.findByTestId('settings-pets-built-in-source-fury')?.props.accessibilityState).toEqual({ checked: false });
        // React Native Web drops accessibilityState; the DOM radio reads `aria-checked`.
        expect(screen.findByTestId('settings-pets-built-in-source-blink')?.props['aria-checked']).toBe(true);
        expect(screen.findByTestId('settings-pets-built-in-source-fury')?.props['aria-checked']).toBe(false);
        // The box inside the radio only draws its state: a second control there would announce the choice twice.
        expect(screen.findByTestId('settings-pets-selection-control-blink')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-selection-control-blink')?.props.accessibilityRole).toBeUndefined();

    });

    it('lets this device choose one companion size for pet surfaces and previews', async () => {
        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        const slider = screen.findByTestId('settings-pets-companion-size-slider');
        const track = screen.findByTestId('settings-pets-companion-size-slider-track');

        expect(slider).not.toBeNull();
        expect(track).not.toBeNull();

        await act(async () => {
            invokeTestInstanceHandler(track, 'onLayout', {
                nativeEvent: {
                    layout: { width: 200, height: 40, x: 0, y: 0 },
                },
            });
        });
        await act(async () => {
            invokeTestInstanceHandler(track, 'onResponderGrant', {
                nativeEvent: {
                    locationX: 200,
                },
            });
        });

        expect(applyLocalSettingsSpy).not.toHaveBeenCalled();
        await act(async () => {
            invokeTestInstanceHandler(track, 'onResponderRelease');
        });
        expect(applyLocalSettingsSpy).toHaveBeenCalledTimes(1);
        expect(applyLocalSettingsSpy).toHaveBeenCalledWith({
            petsCompanionSizeScale: 1.5,
        });
    });

    it('applies the local companion size scale to settings pet previews', async () => {
        localSettingsState.petsCompanionSizeScale = 1.5;
        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        const preview = screen.findByTestId('settings-pets-built-in-preview-blink');
        const previewImage = preview?.findAllByType('Image')[0];
        const previewImageStyle = StyleSheet.flatten(previewImage?.props.style);

        expect(previewImageStyle?.width).toBeGreaterThan(430);
        expect(previewImageStyle?.height).toBeGreaterThan(600);
    });

    it('lays out device pets as responsive tiles instead of sparse full-width rows', async () => {
        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);
        const grid = screen.findByTestId('settings-pets-device-pet-grid');

        await act(async () => {
            grid?.props.onLayout?.({
                nativeEvent: {
                    layout: { width: 900, height: 320, x: 0, y: 0 },
                },
            });
        });

        for (const petId of expectedBuiltInPetIds) {
            expect(readNumericStyleValue(
                screen.findByTestId(`settings-pets-built-in-tile-${petId}`),
                'width',
            )).toBeLessThanOrEqual(180);
        }
    });

    it('hides desktop overlay controls in the browser', async () => {
        desktopHostState.kind = null;

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        expect(screen.findByTestId('settings-pets-desktop-overlay-enabled')).toBeNull();
        expect(screen.findByTestId('settings-pets-desktop-overlay-device-override')).toBeNull();
        expect(screen.findByTestId('settings-pets-desktop-overlay-reset-position')).toBeNull();
    });

    it('keeps desktop overlay controls but hides position reset on Electron', async () => {
        desktopHostState.kind = 'electron';
        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        expect(screen.findByTestId('settings-pets-desktop-overlay-enabled')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-desktop-overlay-device-override')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-desktop-overlay-reset-position')).toBeNull();
    });

    it('retires the independent desktop pet activity mode while keeping its enable and reset controls', async () => {
        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);
        expect(screen.findByTestId('settings-pets-desktop-overlay-visibility-mode')).toBeNull();
        expect(screen.findByTestId('settings-pets-desktop-overlay-enabled')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-desktop-overlay-device-override')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-desktop-overlay-reset-position')).not.toBeNull();
        expect(applySettingsSpy).not.toHaveBeenCalled();
        expect(applyLocalSettingsSpy).not.toHaveBeenCalled();
    });

    it('detects Codex pets when a command palette action requests a refresh', async () => {
        machineRpcWithServerScopeMock.mockResolvedValueOnce({
            ok: true,
            pets: [detectedPet],
        });

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const { requestCodexPetRefresh } = await import('./petSettingsCommandEvents');
        const screen = await renderScreen(<PetsSettingsScreen />);

        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();

        await act(async () => {
            requestCodexPetRefresh();
        });
        await flushHookEffects();

        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            method: PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES,
            payload: expect.objectContaining({
                includeDetectedCodexHomes: true,
            }),
        }));
        expect(screen.findByTestId('settings-pets-detected-codex-pets-list')).not.toBeNull();
    });

    it('detects Codex pets from the action row even when the old local detection toggle is disabled', async () => {
        localSettingsState.petsDetectCodexPets = false;
        machineRpcWithServerScopeMock.mockResolvedValueOnce({
            ok: true,
            pets: [detectedPet],
        });

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
        expect(screen.findByTestId('settings-pets-detect-codex-pets')?.props.rightElement).toBeUndefined();
        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');

        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            payload: expect.objectContaining({
                includeDetectedCodexHomes: true,
            }),
        }));
    });

    it('shows a progress state while Codex pet detection is running', async () => {
        const discovery = createDeferred<{ ok: true; pets: DiscoveredPetPackageV1[] }>();
        machineRpcWithServerScopeMock.mockReturnValueOnce(discovery.promise);

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        await act(async () => {
            screen.findByTestId('settings-pets-detect-codex-pets')?.props.onPress?.();
        });

        expect(findSettingsItemByTestId(screen, 'settings-pets-detect-codex-pets')?.props.loading).toBe(true);
        expect(screen.findByTestId('settings-pets-detected-codex-pets-list')).toBeNull();

        await act(async () => {
            discovery.resolve({ ok: true, pets: [detectedPet] });
            await discovery.promise;
        });

        expect(screen.findByTestId('settings-pets-detect-codex-pets')?.props.loading).toBeFalsy();
        expect(screen.findByTestId('settings-pets-detected-source-blink-e2e-fixture')).not.toBeNull();
    });

    it('cancels unanswered discovery when superseded and recovers after changing targets back', async () => {
        const signals: AbortSignal[] = [];
        machineRpcWithServerScopeMock.mockImplementation(({ signal }: { signal?: AbortSignal }) => {
            if (signal) signals.push(signal);
            return new Promise((_resolve, reject) => signal?.addEventListener('abort', () => {
                reject(Object.assign(new Error('Cancelled'), { name: 'AbortError' }));
            }, { once: true }));
        });
        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const { requestCodexPetRefresh } = await import('./petSettingsCommandEvents');
        const originalTarget = administrationTargetState.current;
        const screen = await renderScreen(<PetsSettingsScreen />);
        await act(async () => { requestCodexPetRefresh(); });
        await act(async () => { requestCodexPetRefresh(); });
        expect(signals).toHaveLength(2);
        expect(signals[0]?.aborted).toBe(true);
        expect(signals[1]?.aborted).toBe(false);
        administrationTargetState.current = null;
        await act(async () => { screen.update(<PetsSettingsScreen />); });
        expect(signals[1]?.aborted).toBe(true);
        administrationTargetState.current = originalTarget;
        await act(async () => { screen.update(<PetsSettingsScreen />); });
        expect(findSettingsItemByTestId(screen, 'settings-pets-detect-codex-pets')?.props.loading).toBeFalsy();

        machineRpcWithServerScopeMock.mockResolvedValueOnce({ ok: true, pets: [] });
        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');
        expect(screen.findByTestId('settings-pets-detected-codex-pets-empty')).not.toBeNull();
        await act(async () => { requestCodexPetRefresh(); });
        const lastSignal = signals.at(-1);
        await act(async () => { screen.unmount(); });
        expect(lastSignal?.aborted).toBe(true);
    });

    it('cancels unanswered discovery through real scoped transport and retries after target replacement', async () => {
        desktopHostState.kind = null;
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        const { upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
        const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
        const { resetScopedMachineTransportCacheForTests } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool');
        // Preserve the legacy screen harness, but keep the complete RPC owner real in this regression.
        const transportFailures: unknown[] = [];
        machineRpcWithServerScopeMock.mockImplementation(async (params: Parameters<typeof realMachineRpc.machineRpcWithServerScope>[0]) => {
            try { return await realMachineRpc.machineRpcWithServerScope(params); }
            catch (error) { transportFailures.push(error); throw error; }
        });
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'pet-discovery-account' })).toString('base64url')}.signature`;
        const credentialBoundary = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const httpPaths: string[] = [];
        const http = createServer(async (request, response) => {
            httpPaths.push(request.url ?? '');
            response.setHeader('content-type', 'application/json');
            if (request.url === '/health' || request.url === '/v1/auth/ping') response.end('{}');
            else if (request.url === '/v1/machines/read-batch' && request.method === 'POST') {
                const chunks: Buffer[] = [];
                for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
                response.end(await createMachineReadBatchResponseFixture(Buffer.concat(chunks).toString('utf8'),
                    id => id === 'machine-pets' ? createPlainMachineRowFixture({ id, accountId: 'pet-discovery-account' }) : null).text());
            }
            else if (request.url === '/v1/machines/machine-pets') response.end(JSON.stringify({ machine: {
                id: 'machine-pets', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
            } }));
            else if (request.url === '/v1/account/encryption') response.end(JSON.stringify({ mode: 'plain', updatedAt: 1 }));
            else { response.statusCode = 404; response.end('{}'); }
        });
        const relay = new Server(http, { path: '/v1/updates/' });
        const calls: SocketRpcRequestPayload[] = [];
        const cancelled: string[] = [];
        relay.on('connection', socket => {
            socket.on(SOCKET_RPC_EVENTS.CANCEL, (payload: { requestId: string }) => cancelled.push(payload.requestId));
            socket.on(SOCKET_RPC_EVENTS.CALL, async (packet: SocketRpcRequestPayload, ack: (value: unknown) => void) => {
                calls.push(packet);
                if (calls.length !== 3) return;
                const decoded = await socketRpcCodec.decodeRequestParams({ mode: 'plain' }, packet.params, packet.method);
                ack({ ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' }, { ok: true, pets: [] }, decoded.callId) });
            });
        });
        let screen: RenderScreenResult | null = null;
        try {
            await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
            const address = http.address();
            if (!address || typeof address === 'string') throw new Error('Missing discovery Home address');
            const serverUrl = `http://127.0.0.1:${address.port}`;
            // The surrounding Home harness has no socket server. Send this fixture's HTTP to the same listener as its relay.
            setRuntimeFetch((input, init) => {
                const url = new URL(input instanceof Request ? input.url : input);
                return url.origin === serverUrl ? globalThis.fetch(input, init) : importHomes.request(input, init);
            });
            const home = await upsertServerProfile({ serverUrl, name: 'Pet discovery cancellation' });
            const target = { target: { serverIdentityId: 'pet-discovery-home', machineId: 'machine-pets' },
                serverId: home.id, machine: { id: 'machine-pets' } };
            administrationTargetState.current = target;
            const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
            const { requestCodexPetRefresh } = await import('./petSettingsCommandEvents');
            screen = await renderScreen(<PetsSettingsScreen />);
            await act(async () => { void screen?.findByTestId('settings-pets-detect-codex-pets')?.props.onPress?.(); });
            expect(machineRpcWithServerScopeMock).toHaveBeenCalledTimes(1);
            await vi.waitFor(() => {
                expect(transportFailures).toEqual([]);
                expect({ calls: calls.length, httpPaths }).toMatchObject({ calls: 1 });
            });
            expect(calls[0]?.requestId).toEqual(expect.any(String));
            await act(async () => { requestCodexPetRefresh(); });
            await vi.waitFor(() => expect(calls).toHaveLength(2));
            await vi.waitFor(() => expect(cancelled).toContain(calls[0]?.requestId));
            administrationTargetState.current = null;
            await act(async () => { screen?.update(<PetsSettingsScreen />); });
            await vi.waitFor(() => expect(cancelled).toContain(calls[1]?.requestId));
            administrationTargetState.current = target;
            await act(async () => { screen?.update(<PetsSettingsScreen />); });
            await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');
            await vi.waitFor(() => expect(screen?.findByTestId('settings-pets-detected-codex-pets-empty')).not.toBeNull());
            expect(calls).toHaveLength(3);
        } finally {
            await act(async () => { screen?.unmount(); });
            await serverScopedRpcSocketPool.stopAll();
            serverScopedRpcSocketPool.resetForTests();
            resetScopedMachineTransportCacheForTests();
            http.closeAllConnections();
            await new Promise<void>(resolve => relay.close(() => resolve()));
            setRuntimeFetch(importHomes.request);
            credentialBoundary.mockRestore();
        }
    });

    it('does not apply discovery results after their Administration target stops being current', async () => {
        const discovery = createDeferred<{ ok: true; pets: DiscoveredPetPackageV1[] }>();
        machineRpcWithServerScopeMock.mockReturnValueOnce(discovery.promise);

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        await act(async () => {
            void screen.findByTestId('settings-pets-detect-codex-pets')?.props.onPress?.();
        });
        administrationTargetState.current = {
            target: { serverIdentityId: 'identity-next', machineId: 'machine-next' },
            serverId: 'server-next',
            machine: { id: 'machine-next' },
        };
        await act(async () => {
            await screen.update(<PetsSettingsScreen />);
        });

        await act(async () => {
            discovery.resolve({ ok: true, pets: [detectedPet] });
            await discovery.promise;
        });

        expect(upsertLocalPetSourcesSpy).not.toHaveBeenCalled();
        expect(screen.findByTestId('settings-pets-detected-source-blink-e2e-fixture')).toBeNull();
    });

    it('keeps previously detected pets visible while a refresh is in flight and replaces them when the refresh completes empty', async () => {
        const refresh = createDeferred<{ ok: true; pets: DiscoveredPetPackageV1[] }>();
        const refreshDetectedPet = alternateDetectedPet;
        let discoverCallCount = 0;
        machineRpcWithServerScopeMock.mockImplementation(({ method, payload }: { method: string; payload?: { sourceKey?: string } }) => {
            if (method === PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES) {
                discoverCallCount += 1;
                if (discoverCallCount === 1) {
                    return Promise.resolve({
                        ok: true,
                        pets: [refreshDetectedPet],
                    });
                }
                return refresh.promise;
            }
            if (method === PET_DAEMON_RPC_METHODS.READ_PREVIEW_ASSET) {
                return Promise.resolve({
                    sourceKey: payload?.sourceKey ?? refreshDetectedPet.sourceKey,
                    mediaType: refreshDetectedPet.mediaType,
                    digest: refreshDetectedPet.digest,
                    dataBase64: 'AQID',
                    sizeBytes: refreshDetectedPet.sizeBytes,
                });
            }
            return Promise.reject(new Error(`Unexpected RPC method ${method}`));
        });

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');
        expect(screen.findByTestId('settings-pets-detected-source-milo-e2e-fixture')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-detected-codex-pets-list')).not.toBeNull();

        await act(async () => {
            void screen.findByTestId('settings-pets-detect-codex-pets')?.props.onPress?.();
        });

        expect(screen.findByTestId('settings-pets-detected-source-milo-e2e-fixture')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-detected-codex-pets-list')).not.toBeNull();

        await act(async () => {
            refresh.resolve({ ok: true, pets: [] });
            await refresh.promise;
        });

        expect(screen.findByTestId('settings-pets-detected-codex-pets-empty')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-detected-codex-pets-list')).toBeNull();
    });

    it.each(['read', 'decode'] as const)('settles a preview that fails to %s while two other cold previews render', async (failure) => {
        const unreadablePet = {
            ...detectedPet,
            petId: 'unreadable-pet',
            sourceKey: 'detected:unreadable-pet',
            digest: 'sha256:unreadable',
            manifest: { ...petManifest, id: 'unreadable-pet' },
        };
        machineRpcWithServerScopeMock.mockImplementation(async ({ method, payload }: {
            method: string;
            payload?: { sourceKey: string };
        }) => {
            if (method === PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES) {
                return { ok: true, pets: [detectedPet, alternateDetectedPet, unreadablePet] };
            }
            if (method !== PET_DAEMON_RPC_METHODS.READ_PREVIEW_ASSET) throw new Error(`Unexpected RPC method ${method}`);
            const pet = [detectedPet, alternateDetectedPet, unreadablePet].find((candidate) => candidate.sourceKey === payload?.sourceKey);
            if (!pet) throw new Error('Unexpected preview source');
            if (pet === unreadablePet && failure === 'read') throw new Error('Unreadable preview');
            return {
                sourceKey: pet.sourceKey,
                mediaType: pet.mediaType,
                digest: pet.digest,
                dataBase64: 'AQID',
                sizeBytes: 3,
            };
        });
        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);
        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');
        await flushHookEffects();

        if (failure === 'decode') {
            const image = screen.findByTestId('settings-pets-detected-preview-unreadable-pet')?.findByType('Image');
            expect(image).toBeDefined();
            await act(async () => image?.props.onError?.({ error: 'Invalid atlas' }));
        }

        for (const pet of [detectedPet, alternateDetectedPet]) {
            const preview = screen.findByTestId(`settings-pets-detected-preview-${pet.petId}`);
            expect(preview?.findAllByType('Image')).toHaveLength(1);
        }
        expect(screen.findByTestId('settings-pets-detected-preview-unreadable-pet-skeleton')).toBeNull();
        expect(screen.findByTestId('settings-pets-detected-preview-unreadable-pet-unavailable')).not.toBeNull();
    });

    it('shows a skeleton while detected Codex pet previews are loading', async () => {
        const preview = createDeferred<{
            sourceKey: string;
            mediaType: 'image/webp';
            digest: string;
            dataBase64: string;
            sizeBytes: number;
        }>();
        machineRpcWithServerScopeMock.mockImplementation(({ method }: { method: string }) => {
            if (method === PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES) {
                return Promise.resolve({ ok: true, pets: [detectedPet] });
            }
            if (method === PET_DAEMON_RPC_METHODS.READ_PREVIEW_ASSET) {
                return preview.promise;
            }
            return Promise.reject(new Error(`Unexpected RPC method ${method}`));
        });

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');

        expect(screen.findByTestId('settings-pets-detected-preview-blink-e2e-fixture-skeleton')).not.toBeNull();

        await act(async () => {
            preview.resolve({
                sourceKey: detectedPet.sourceKey,
                mediaType: 'image/webp',
                digest: detectedPet.digest,
                dataBase64: 'AQID',
                sizeBytes: 3,
            });
            await preview.promise;
        });
        await flushHookEffects();

        expect(screen.findByTestId('settings-pets-detected-preview-blink-e2e-fixture-skeleton')).toBeNull();
        expect(screen.root.findAllByType('Image').some((node) => {
            const source = node.props.source;
            return source === 'data:image/webp;base64,AQID' || source?.uri === 'data:image/webp;base64,AQID';
        })).toBe(true);
    });

    it('shows an empty state after Codex pet detection finds no compatible pets', async () => {
        machineRpcWithServerScopeMock.mockResolvedValueOnce({
            ok: true,
            pets: [],
        });

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');

        expect(screen.findByTestId('settings-pets-detected-codex-pets-empty')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-detected-codex-pets-list')).toBeNull();
    });

    it.each([
        { pets: [], hasPet: false },
        { pets: [detectedPet], hasPet: true },
    ])('discloses a partial Codex scan with results present: $hasPet', async ({ pets, hasPet }) => {
        machineRpcWithServerScopeMock.mockImplementation(async ({ method }: { method: string }) =>
            method === PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES ? { ok: true, pets, partial: true } : null,
        );
        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');

        expect(screen.findByTestId('settings-pets-detected-codex-pets-partial')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-detected-codex-pets-empty')).toBeNull();
        expect(screen.findByTestId('settings-pets-detected-source-blink-e2e-fixture') !== null).toBe(hasPet);
    });

    it('shows an error state when Codex pet detection fails', async () => {
        machineRpcWithServerScopeMock.mockRejectedValueOnce(new Error('daemon unavailable'));

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');

        expect(screen.findByTestId('settings-pets-detected-codex-pets-error')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-detected-codex-pets-list')).toBeNull();
    });

    it('shows a daemon refresh state when the connected daemon lacks pet discovery', async () => {
        machineRpcWithServerScopeMock.mockRejectedValueOnce(Object.assign(
            new Error('RPC method not available'),
            { errorCode: 'RPC_METHOD_NOT_AVAILABLE' },
        ));

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');

        expect(screen.findByTestId('settings-pets-detected-codex-pets-daemon-mismatch')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-detected-codex-pets-error')).toBeNull();
        expect(screen.findByTestId('settings-pets-detected-codex-pets-list')).toBeNull();
    });

    it('shows a daemon refresh state when the unavailable RPC code is only in the error message', async () => {
        machineRpcWithServerScopeMock.mockRejectedValueOnce(new Error('RPC_METHOD_NOT_AVAILABLE'));

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');

        expect(screen.findByTestId('settings-pets-detected-codex-pets-daemon-mismatch')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-detected-codex-pets-error')).toBeNull();
    });

    it('replaces stale detected pets with the latest daemon refresh state', async () => {
        const discovery = vi.fn()
            .mockResolvedValueOnce({
                ok: true,
                pets: [detectedPet],
            })
            .mockRejectedValueOnce(Object.assign(
                new Error('RPC method not available'),
                { errorCode: 'RPC_METHOD_NOT_AVAILABLE' },
            ));
        machineRpcWithServerScopeMock.mockImplementation(({ method }: { method: string }) => {
            if (method === PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES) return discovery();
            if (method === PET_DAEMON_RPC_METHODS.READ_PREVIEW_ASSET) return Promise.resolve({
                sourceKey: detectedPet.sourceKey,
                mediaType: detectedPet.mediaType,
                digest: detectedPet.digest,
                dataBase64: 'AQID',
                sizeBytes: 3,
            });
            return Promise.reject(new Error(`Unexpected RPC method ${method}`));
        });

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');
        expect(screen.findByTestId('settings-pets-detected-codex-pets-list')).not.toBeNull();

        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');

        expect(screen.findByTestId('settings-pets-detected-codex-pets-daemon-mismatch')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-detected-codex-pets-list')).toBeNull();
    });

    it('detects Codex pets against the exact Administration target rather than an active or first machine', async () => {
        machinesState.current = [
            createMachineFixture({ id: 'machine-inactive', active: false }),
            createMachineFixture({ id: 'machine-active', active: true }),
        ];
        administrationTargetState.current = {
            target: { serverIdentityId: 'identity-admin', machineId: 'machine-admin' },
            serverId: 'server-admin',
            machine: { id: 'machine-admin' },
        };
        machineRpcWithServerScopeMock.mockResolvedValueOnce({
            ok: true,
            pets: [detectedPet],
        });

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');

        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-admin',
            serverId: 'server-admin',
        }));
    });

    it('shows a no-target state when Administration has no executable target for detection', async () => {
        machinesState.current = [];
        administrationTargetState.current = null;

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');

        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
        expect(screen.findByTestId('settings-pets-detected-codex-pets-no-target')).not.toBeNull();
    });

    it('shows account library and import controls only when companion and sync are both enabled', async () => {
        featureState.companionEnabled = true;
        featureState.syncEnabled = true;

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        expect(screen.findByTestId('settings-pets-account-library-list')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-import-to-account')).toBeNull();
    });

    it('renders synced account pets as selectable account default sources', async () => {
        featureState.companionEnabled = true;
        featureState.syncEnabled = true;
        accountPetsState.current = {
            [accountPet.accountPetId]: accountPet,
        };

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        expect(screen.findByTestId('settings-pets-account-pet-grid')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-account-pet-card-grid')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-account-tile-blink-e2e-fixture')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-account-preview-blink-e2e-fixture')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-account-preview-blink-e2e-fixture-unavailable')).not.toBeNull();
        expect(findSettingsItemByTestId(screen, 'settings-pets-select-source-account-blink-e2e-fixture')).toBeNull();
        expect(screen.findByTestId('settings-pets-select-source-account-blink-e2e-fixture')).not.toBeNull();
    });

    it('detects daemon pets from the selected Administration machine and server scope', async () => {
        machineRpcWithServerScopeMock.mockResolvedValueOnce({
            ok: true,
            pets: [detectedPet],
        });

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalled();
        expect(screen.findByTestId('settings-pets-detect-codex-pets')?.props.onPress).toBeTypeOf('function');
        expect(screen.findByTestId('settings-pets-detect-codex-pets')?.props.rightElement).toBeUndefined();
        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');

        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith({
            machineId: 'machine-pets',
            serverId: 'server-pets',
            method: PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES,
            signal: expect.any(AbortSignal),
            payload: expect.objectContaining({
                includeDetectedCodexHomes: true,
                includeUserCodexHome: true,
                includeConnectedServiceCodexHomes: true,
                includeManagedLocal: true,
            }),
        });
        expect(screen.findByTestId('settings-pets-codex-library-list')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-detected-codex-pets-list')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-detected-tile-blink-e2e-fixture')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-detected-source-blink-e2e-fixture')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-detected-preview-blink-e2e-fixture')).not.toBeNull();
        expect(hasDescendantTestId(
            screen.findByTestId('settings-pets-codex-detect-group'),
            'settings-pets-detected-tile-blink-e2e-fixture',
        )).toBe(false);
        expect(hasDescendantTestId(
            screen.findByTestId('settings-pets-detected-codex-pets-list'),
            'settings-pets-detected-tile-blink-e2e-fixture',
        )).toBe(true);
        expect(screen.findByTestId('settings-pets-use-on-this-device-blink-e2e-fixture')).not.toBeNull();
        expect(findSettingsItemByTestId(screen, 'settings-pets-use-on-this-device-blink-e2e-fixture')).toBeNull();
        expect(screen.findByTestId('settings-pets-detected-source-blink-e2e-fixture')?.props.onPress).toBeUndefined();
        expect(upsertLocalPetSourcesSpy).toHaveBeenCalledWith([
            expect.objectContaining({
                sourceKey: detectedPet.sourceKey,
                kind: detectedPet.kind,
                displayName: detectedPet.displayName,
                petId: detectedPet.petId,
                mediaType: detectedPet.mediaType,
                digest: detectedPet.digest,
                sizeBytes: detectedPet.sizeBytes,
                daemonTarget: {
                    serverId: 'server-pets',
                    machineId: 'machine-pets',
                },
            }),
        ]);
    });

    it('imports a discovered daemon pet for local managed selection', async () => {
        machineRpcWithServerScopeMock.mockImplementation(({ method, payload }: { method: string; payload?: { sourceKey?: string } }) => {
            if (method === PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES) {
                return Promise.resolve({ ok: true, pets: [detectedPet, alternateDetectedPet] });
            }
            if (method === PET_DAEMON_RPC_METHODS.READ_PREVIEW_ASSET) {
                return Promise.resolve({
                    sourceKey: payload?.sourceKey ?? detectedPet.sourceKey,
                    mediaType: 'image/webp',
                    digest: detectedPet.digest,
                    dataBase64: 'AQID',
                    sizeBytes: 3,
                });
            }
            if (method === PET_DAEMON_RPC_METHODS.IMPORT_LOCAL_PACKAGE) {
                return Promise.resolve({ importedPet: alternateImportedLocalPet });
            }
            return Promise.reject(new Error(`Unexpected RPC method ${method}`));
        });

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');
        await screen.pressByTestIdAsync('settings-pets-use-on-this-device-milo-e2e-fixture');

        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith({
            machineId: 'machine-pets',
            serverId: 'server-pets',
            method: PET_DAEMON_RPC_METHODS.IMPORT_LOCAL_PACKAGE,
            payload: { sourceKey: alternateDetectedPet.sourceKey },
            signal: expect.any(AbortSignal),
        });
        expect(upsertLocalPetSourcesSpy).toHaveBeenCalledWith([
            expect.objectContaining({
                sourceKey: alternateImportedLocalPet.sourceKey,
                kind: alternateImportedLocalPet.kind,
                displayName: alternateImportedLocalPet.displayName,
                petId: alternateImportedLocalPet.petId,
                mediaType: alternateImportedLocalPet.mediaType,
                digest: alternateImportedLocalPet.digest,
                sizeBytes: alternateImportedLocalPet.sizeBytes,
                daemonTarget: {
                    serverId: 'server-pets',
                    machineId: 'machine-pets',
                },
            }),
        ]);
        expect(screen.findByTestId('settings-pets-select-source-local-milo-e2e-fixture')).not.toBeNull();
    });

    it('does not persist a local import after its Administration target stops being current', async () => {
        const localImport = createDeferred<{ importedPet: ImportedLocalPetPackageV1 }>();
        machineRpcWithServerScopeMock.mockImplementation(({ method }: { method: string }) => {
            if (method === PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES) {
                return Promise.resolve({ ok: true, pets: [detectedPet] });
            }
            if (method === PET_DAEMON_RPC_METHODS.IMPORT_LOCAL_PACKAGE) {
                return localImport.promise;
            }
            return Promise.resolve(null);
        });

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);
        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');
        upsertLocalPetSourcesSpy.mockClear();
        applyLocalSettingsSpy.mockClear();

        await act(async () => {
            void screen.findByTestId('settings-pets-use-on-this-device-blink-e2e-fixture')?.props.onPress?.();
        });
        administrationTargetState.current = {
            target: { serverIdentityId: 'identity-next', machineId: 'machine-next' },
            serverId: 'server-next',
            machine: { id: 'machine-next' },
        };
        await act(async () => {
            await screen.update(<PetsSettingsScreen />);
        });

        await act(async () => {
            localImport.resolve({ importedPet: importedLocalPet });
            await localImport.promise;
        });

        expect(upsertLocalPetSourcesSpy).not.toHaveBeenCalled();
        expect(applyLocalSettingsSpy).not.toHaveBeenCalled();
        expect(screen.findByTestId('settings-pets-select-source-local-blink-e2e-fixture')).toBeNull();
    });

    it('cancels superseded imports and view-owned imports when the target changes', async () => {
        featureState.syncEnabled = true;
        const signals = new Map<string, AbortSignal[]>();
        machineRpcWithServerScopeMock.mockImplementation(({ method, signal }: { method: string; signal?: AbortSignal }) => {
            if (method === PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES) return Promise.resolve({ ok: true, pets: [detectedPet] });
            if (method === PET_DAEMON_RPC_METHODS.READ_PREVIEW_ASSET) return Promise.resolve(null);
            if (signal) signals.set(method, [...(signals.get(method) ?? []), signal]);
            return new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('Cancelled')), { once: true }));
        });
        const { screen, PetsSettingsScreen } = await renderAccountPetImport();
        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');
        await flushHookEffects();
        await act(async () => {
            void screen.findByTestId('settings-pets-use-on-this-device-blink-e2e-fixture')?.props.onPress?.();
            void screen.findByTestId('settings-pets-use-on-this-device-blink-e2e-fixture')?.props.onPress?.();
            void screen.findByTestId('settings-pets-import-to-account-blink-e2e-fixture')?.props.onPress?.();
        });
        const localSignals = signals.get(PET_DAEMON_RPC_METHODS.IMPORT_LOCAL_PACKAGE) ?? [];
        expect(localSignals).toHaveLength(2);
        expect(localSignals?.[0]?.aborted).toBe(true);
        expect(localSignals?.[1]?.aborted).toBe(false);
        await waitForHomeGovernance(() => expect(signals.get(PET_DAEMON_RPC_METHODS.IMPORT_ACCOUNT_PACKAGE)).toHaveLength(1));
        administrationTargetState.current = null;
        await act(async () => { screen.update(<PetsSettingsScreen />); });
        expect(localSignals?.[1]?.aborted).toBe(true);
        expect(signals.get(PET_DAEMON_RPC_METHODS.IMPORT_ACCOUNT_PACKAGE)?.[0]?.aborted).toBe(true);
        expect(applySettingsSpy).not.toHaveBeenCalled();
        expect(applyLocalSettingsSpy).not.toHaveBeenCalled();
        expect(screen.findByTestId('settings-pets-import-local-daemon-error')).toBeNull();
    });

    it('shows an error when a discovered daemon pet cannot be imported locally', async () => {
        machineRpcWithServerScopeMock.mockImplementation(({ method }: { method: string }) => {
            if (method === PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES) {
                return Promise.resolve({ ok: true, pets: [detectedPet] });
            }
            if (method === PET_DAEMON_RPC_METHODS.IMPORT_LOCAL_PACKAGE) {
                return Promise.resolve({
                    ok: false,
                    errorCode: 'not_found',
                    error: 'The detected pet is no longer available.',
                });
            }
            return Promise.reject(new Error(`Unexpected RPC method ${method}`));
        });

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');
        await screen.pressByTestIdAsync('settings-pets-use-on-this-device-blink-e2e-fixture');

        expect(screen.findByTestId('settings-pets-import-local-daemon-error')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-detected-source-blink-e2e-fixture')).not.toBeNull();
    });

    it('renders persisted imported Codex pets without running detection', async () => {
        localPetSourcesState.current = {
            [importedLocalPetMetadata.sourceKey]: importedLocalPetMetadata,
        };

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        expect(machineRpcWithServerScopeMock).not.toHaveBeenCalledWith(expect.objectContaining({
            method: PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES,
        }));
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith({
            machineId: 'machine-pets',
            serverId: 'server-pets',
            accountId: petPreviewCredentials.accountId,
            method: PET_DAEMON_RPC_METHODS.READ_PREVIEW_ASSET,
            payload: { sourceKey: importedLocalPetMetadata.sourceKey },
            signal: expect.any(AbortSignal),
        });
        expect(screen.findByTestId('settings-pets-select-source-local-blink-e2e-fixture')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-local-tile-blink-e2e-fixture')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-local-preview-blink-e2e-fixture')).not.toBeNull();
        expect(screen.findByTestId('settings-pets-remove-from-device-blink-e2e-fixture')).not.toBeNull();
    });

    it('removes an unselected imported pet through its stored daemon target, not the Administration target', async () => {
        localPetSourcesState.current = {
            [importedLocalPetMetadata.sourceKey]: importedLocalPetMetadata,
        };
        machinesState.current = [createMachineFixture({ id: 'machine-active', active: true })];
        activeServerSnapshotState.current = {
            serverId: 'server-active',
            serverUrl: 'https://active.example.test',
            generation: 1,
        };
        administrationTargetState.current = {
            target: { serverIdentityId: 'identity-admin', machineId: 'machine-admin' },
            serverId: 'server-admin',
            machine: { id: 'machine-admin' },
        };
        machineRpcWithServerScopeMock.mockImplementation(async (params: { method?: string }) => {
            if (params.method === PET_DAEMON_RPC_METHODS.READ_PREVIEW_ASSET) {
                return {
                    sourceKey: importedLocalPetMetadata.sourceKey,
                    mediaType: importedLocalPetMetadata.mediaType,
                    digest: importedLocalPetMetadata.digest,
                    dataBase64: 'cGV0LXByZXZpZXc=',
                    sizeBytes: importedLocalPetMetadata.sizeBytes,
                };
            }
            if (params.method === 'pets.forgetLocalPackage') {
                return {
                    ok: true,
                    sourceKey: importedLocalPetMetadata.sourceKey,
                };
            }
            return null;
        });

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        await screen.pressByTestIdAsync('settings-pets-remove-from-device-blink-e2e-fixture');

        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith({
            machineId: 'machine-pets',
            serverId: 'server-pets',
            method: 'pets.forgetLocalPackage',
            payload: { sourceKey: importedLocalPetMetadata.sourceKey },
            signal: expect.any(AbortSignal),
        });
        expect(removeLocalPetSourceSpy).toHaveBeenCalledWith(importedLocalPetMetadata.sourceKey);
    });

    it('honors local removal while daemon cleanup is unanswered and cancels cleanup on unmount', async () => {
        localPetSourcesState.current = { [importedLocalPetMetadata.sourceKey]: importedLocalPetMetadata };
        let cleanupSignal: AbortSignal | undefined;
        machineRpcWithServerScopeMock.mockImplementation(({ method, signal }: { method: string; signal?: AbortSignal }) => {
            if (method !== PET_DAEMON_RPC_METHODS.FORGET_LOCAL_PACKAGE) return Promise.resolve(null);
            cleanupSignal = signal;
            return new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('Cancelled')), { once: true }));
        });
        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);
        await act(async () => { screen.findByTestId('settings-pets-remove-from-device-blink-e2e-fixture')?.props.onPress?.(); });
        expect(removeLocalPetSourceSpy).toHaveBeenCalledWith(importedLocalPetMetadata.sourceKey);
        expect(cleanupSignal?.aborted).toBe(false);
        await act(async () => { screen.unmount(); });
        expect(cleanupSignal?.aborted).toBe(true);
    });

    it('removes a persisted imported Codex pet without clearing a different local selection', async () => {
        localPetSourcesState.current = {
            [importedLocalPetMetadata.sourceKey]: importedLocalPetMetadata,
        };
        localSettingsState.petsSelectedPetOverride = {
            kind: 'happierManagedLocal',
            sourceKey: 'managed:different-pet',
        };
        machineRpcWithServerScopeMock.mockImplementation(async (params: { method?: string }) => {
            if (params.method === PET_DAEMON_RPC_METHODS.READ_PREVIEW_ASSET) {
                return {
                    sourceKey: importedLocalPetMetadata.sourceKey,
                    mediaType: importedLocalPetMetadata.mediaType,
                    digest: importedLocalPetMetadata.digest,
                    dataBase64: 'cGV0LXByZXZpZXc=',
                    sizeBytes: importedLocalPetMetadata.sizeBytes,
                };
            }
            if (params.method === 'pets.forgetLocalPackage') {
                return {
                    ok: true,
                    sourceKey: importedLocalPetMetadata.sourceKey,
                };
            }
            return null;
        });

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        await screen.pressByTestIdAsync('settings-pets-remove-from-device-blink-e2e-fixture');

        expect(removeLocalPetSourceSpy).toHaveBeenCalledWith(importedLocalPetMetadata.sourceKey);
        expect(applyLocalSettingsSpy).not.toHaveBeenCalled();
    });

    it('removes a persisted imported Codex pet from the device list when daemon removal fails', async () => {
        localPetSourcesState.current = {
            [importedLocalPetMetadata.sourceKey]: importedLocalPetMetadata,
        };
        machineRpcWithServerScopeMock.mockImplementation(async (params: { method?: string }) => {
            if (params.method === PET_DAEMON_RPC_METHODS.READ_PREVIEW_ASSET) {
                return {
                    sourceKey: importedLocalPetMetadata.sourceKey,
                    mediaType: importedLocalPetMetadata.mediaType,
                    digest: importedLocalPetMetadata.digest,
                    dataBase64: 'cGV0LXByZXZpZXc=',
                    sizeBytes: importedLocalPetMetadata.sizeBytes,
                };
            }
            if (params.method === 'pets.forgetLocalPackage') {
                throw new Error('daemon unavailable');
            }
            return null;
        });

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        await screen.pressByTestIdAsync('settings-pets-remove-from-device-blink-e2e-fixture');
        await flushHookEffects();

        expect(removeLocalPetSourceSpy).toHaveBeenCalledWith(importedLocalPetMetadata.sourceKey);
        expect(applyLocalSettingsSpy).not.toHaveBeenCalled();
        expect(screen.findByTestId('settings-pets-select-source-local-blink-e2e-fixture')).toBeNull();
    });

    it('reports the daemon cleanup refusal and rediscovers the retained package after reopening', async () => {
        localPetSourcesState.current = { [importedLocalPetMetadata.sourceKey]: importedLocalPetMetadata };
        machineRpcWithServerScopeMock.mockImplementation(async ({ method }: { method: string }) => {
            if (method === PET_DAEMON_RPC_METHODS.FORGET_LOCAL_PACKAGE) {
                return { ok: false, errorCode: 'rate_limited', error: 'Pet removal is rate limited.' };
            }
            if (method === PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES) {
                return { ok: true, pets: [{ ...importedLocalPet, packageFormat: PET_PACKAGE_FORMAT_CODEX_ATLAS_V1 }] };
            }
            return null;
        });
        const { Modal } = await import('@/modal');
        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        await screen.pressByTestIdAsync('settings-pets-remove-from-device-blink-e2e-fixture');
        expect(screen.findByTestId('settings-pets-select-source-local-blink-e2e-fixture')).toBeNull();
        expect(Modal.alert).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('rate_limited'));

        await act(async () => { screen.unmount(); });
        const reopened = await renderScreen(<PetsSettingsScreen />);
        await reopened.pressByTestIdAsync('settings-pets-detect-codex-pets');
        expect(reopened.findByTestId('settings-pets-select-source-local-blink-e2e-fixture')).not.toBeNull();
    });

    it('deduplicates repeated remove presses while daemon removal is running', async () => {
        localPetSourcesState.current = {
            [importedLocalPetMetadata.sourceKey]: importedLocalPetMetadata,
        };
        const removal = createDeferred<{ ok: true; sourceKey: string }>();
        machineRpcWithServerScopeMock.mockImplementation((params: { method?: string }) => {
            if (params.method === PET_DAEMON_RPC_METHODS.READ_PREVIEW_ASSET) {
                return Promise.resolve({
                    sourceKey: importedLocalPetMetadata.sourceKey,
                    mediaType: importedLocalPetMetadata.mediaType,
                    digest: importedLocalPetMetadata.digest,
                    dataBase64: 'cGV0LXByZXZpZXc=',
                    sizeBytes: importedLocalPetMetadata.sizeBytes,
                });
            }
            if (params.method === 'pets.forgetLocalPackage') {
                return removal.promise;
            }
            return Promise.resolve(null);
        });

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        await act(async () => {
            screen.findByTestId('settings-pets-remove-from-device-blink-e2e-fixture')?.props.onPress?.({
                stopPropagation: vi.fn(),
            });
        });
        await act(async () => {
            screen.findByTestId('settings-pets-remove-from-device-blink-e2e-fixture')?.props.onPress?.({
                stopPropagation: vi.fn(),
            });
        });

        expect(machineRpcWithServerScopeMock.mock.calls.filter(([params]) => (
            (params as { method?: string }).method === 'pets.forgetLocalPackage'
        ))).toHaveLength(1);

        await act(async () => {
            removal.resolve({ ok: true, sourceKey: importedLocalPetMetadata.sourceKey });
            await removal.promise;
        });

        expect(removeLocalPetSourceSpy).toHaveBeenCalledWith(importedLocalPetMetadata.sourceKey);
    });

    it('does not re-add a removed managed local pet from a stale discovery rescan', async () => {
        localPetSourcesState.current = {
            [importedLocalPetMetadata.sourceKey]: importedLocalPetMetadata,
        };
        const staleManagedPet = {
            ...importedLocalPet,
            sourceKey: importedLocalPetMetadata.sourceKey,
            kind: importedLocalPetMetadata.kind,
        } satisfies ImportedLocalPetPackageV1;
        machineRpcWithServerScopeMock.mockImplementation(async (params: { method?: string }) => {
            if (params.method === PET_DAEMON_RPC_METHODS.READ_PREVIEW_ASSET) {
                return {
                    sourceKey: importedLocalPetMetadata.sourceKey,
                    mediaType: importedLocalPetMetadata.mediaType,
                    digest: importedLocalPetMetadata.digest,
                    dataBase64: 'cGV0LXByZXZpZXc=',
                    sizeBytes: importedLocalPetMetadata.sizeBytes,
                };
            }
            if (params.method === 'pets.forgetLocalPackage') {
                return {
                    ok: true,
                    sourceKey: importedLocalPetMetadata.sourceKey,
                };
            }
            if (params.method === PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES) {
                return {
                    ok: true,
                    pets: [staleManagedPet],
                };
            }
            return null;
        });

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        await screen.pressByTestIdAsync('settings-pets-remove-from-device-blink-e2e-fixture');
        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');

        expect(removeLocalPetSourceSpy).toHaveBeenCalledWith(importedLocalPetMetadata.sourceKey);
        expect(upsertLocalPetSourcesSpy).not.toHaveBeenCalledWith(expect.arrayContaining([
            expect.objectContaining({ sourceKey: importedLocalPetMetadata.sourceKey }),
        ]));
        expect(screen.findByTestId('settings-pets-select-source-local-blink-e2e-fixture')).toBeNull();
    });

    it('uses only the scoped local import action test id for one detected pet', async () => {
        machineRpcWithServerScopeMock
            .mockResolvedValueOnce({
                ok: true,
                pets: [detectedPet],
            })
            .mockResolvedValueOnce({
                importedPet: importedLocalPet,
            });

        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');
        expect(screen.findByTestId('settings-pets-use-on-this-device')).toBeNull();
        expect(screen.findByTestId('settings-pets-use-on-this-device-blink-e2e-fixture')).not.toBeNull();
        expect(findSettingsItemByTestId(screen, 'settings-pets-use-on-this-device-blink-e2e-fixture')).toBeNull();
        await screen.pressByTestIdAsync('settings-pets-use-on-this-device-blink-e2e-fixture');

        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith({
            machineId: 'machine-pets',
            serverId: 'server-pets',
            method: PET_DAEMON_RPC_METHODS.IMPORT_LOCAL_PACKAGE,
            payload: { sourceKey: detectedPet.sourceKey },
            signal: expect.any(AbortSignal),
        });
    });

    it('explains a full Account library when importing a detected pet', async () => {
        featureState.syncEnabled = true;
        machineRpcWithServerScopeMock.mockImplementation(async ({ method }: { method: string }) => {
            if (method === PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES) return { ok: true, pets: [detectedPet] };
            if (method === PET_DAEMON_RPC_METHODS.IMPORT_ACCOUNT_PACKAGE) return {
                ok: true, target: 'account',
                account: { ok: false, errorCode: 'quota_exceeded', error: 'quota_exceeded' },
            };
            return null;
        });
        const { Modal } = await import('@/modal');
        const { t } = await import('@/text');
        const { screen } = await renderAccountPetImport();
        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');
        await flushHookEffects();
        await screen.pressByTestIdAsync('settings-pets-import-to-account-blink-e2e-fixture');
        await waitForHomeGovernance(() => expect(Modal.alert).toHaveBeenCalledWith(t('settingsPets.importToAccountTitle'), t('petShare.offerLibraryFull')));
        expect(upsertAccountPetSpy).not.toHaveBeenCalled();
    });

    it('keeps discovery and local use on a foreign Home while blocking Account imports', async () => {
        featureState.syncEnabled = true;
        const sameHomeTarget = administrationTargetState.current!;
        const { screen, PetsSettingsScreen } = await renderAccountPetImport();
        machineRpcWithServerScopeMock.mockImplementation(async ({ method }: { method: string }) => {
            if (method === PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES) return { ok: true, pets: [detectedPet] };
            if (method === PET_DAEMON_RPC_METHODS.IMPORT_ACCOUNT_PACKAGE) {
                return { ok: true, target: 'account', account: { ok: true, pet: accountPet } };
            }
            if (method === PET_DAEMON_RPC_METHODS.IMPORT_LOCAL_PACKAGE) return { importedPet: importedLocalPet };
            return null;
        });
        const importId = 'settings-pets-import-to-account-blink-e2e-fixture';
        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');
        const importFromPreviousTarget = screen.findByTestId(importId)?.props.onPress;
        expect(importFromPreviousTarget).toBeTypeOf('function');

        administrationTargetState.current = {
            ...sameHomeTarget,
            target: { ...sameHomeTarget.target, serverIdentityId: 'identity-other' },
            serverId: 'server-other',
        };
        await act(async () => { await importFromPreviousTarget(); });
        await flushHookEffects();
        expect.soft(machineRpcWithServerScopeMock.mock.calls.some(([request]) =>
            request.method === PET_DAEMON_RPC_METHODS.IMPORT_ACCOUNT_PACKAGE)).toBe(false);

        await act(async () => { screen.update(<PetsSettingsScreen />); });
        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            serverId: 'server-other',
            method: PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES,
        }));
        await screen.pressByTestIdAsync('settings-pets-use-on-this-device-blink-e2e-fixture');
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            serverId: 'server-other',
            method: PET_DAEMON_RPC_METHODS.IMPORT_LOCAL_PACKAGE,
        }));
        expect.soft(screen.findByTestId(importId)).toBeNull();
        expect.soft(screen.findByTestId('settings-pets-select-source-account-blink-e2e-fixture')).toBeNull();

        administrationTargetState.current = sameHomeTarget;
        await act(async () => { screen.update(<PetsSettingsScreen />); });
        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');
        expect(screen.findByTestId(importId)).not.toBeNull();
    });

    it('uses only the scoped account import action test id for one detected pet', async () => {
        featureState.syncEnabled = true;
        machineRpcWithServerScopeMock.mockImplementation(async ({ method }: { method: string }) => {
            if (method === PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES) return { ok: true, pets: [detectedPet] };
            if (method === PET_DAEMON_RPC_METHODS.IMPORT_ACCOUNT_PACKAGE) return {
                ok: true,
                target: 'account',
                account: {
                    ok: true,
                    pet: accountPet,
                },
            };
            return null;
        });

        const { screen } = await renderAccountPetImport();

        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');
        expect(screen.findByTestId('settings-pets-import-to-account')).toBeNull();
        expect(screen.findByTestId('settings-pets-import-to-account-blink-e2e-fixture')).not.toBeNull();
        expect(findSettingsItemByTestId(screen, 'settings-pets-import-to-account-blink-e2e-fixture')).toBeNull();
        await flushHookEffects();
        await screen.pressByTestIdAsync('settings-pets-import-to-account-blink-e2e-fixture');

        await waitForHomeGovernance(() => expect(upsertAccountPetSpy).toHaveBeenCalledWith(accountPet));
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith({
            machineId: 'machine-pets',
            serverId: 'server-pets',
            method: PET_DAEMON_RPC_METHODS.IMPORT_ACCOUNT_PACKAGE,
            signal: expect.any(AbortSignal),
            payload: { sourceKey: detectedPet.sourceKey },
        });
        const { Modal } = await import('@/modal');
        expect(vi.mocked(Modal.alert).mock.lastCall).toBeUndefined();
        expect(upsertAccountPetSpy).toHaveBeenCalledTimes(1);
        expect(screen.findByTestId('settings-pets-select-source-account-blink-e2e-fixture')).not.toBeNull();

        accountPetsState.current = {};
        await screen.pressByTestIdAsync('settings-pets-detect-codex-pets');
        expect(screen.findByTestId('settings-pets-select-source-account-blink-e2e-fixture')).toBeNull();
    });

    it('persists explicit account enablement and local device override actions', async () => {
        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        expect(screen.findByTestId('settings-pets-enabled')?.props.value).toBe(false);

        invokeTestInstanceHandler(
            screen.findByTestId('settings-pets-enabled'),
            'onValueChange',
            true,
            'settings-pets-enabled',
        );
        const deviceOverrideChoice = findSegmentedChoice(screen, 'settings-pets-device-override');
        invokeTestInstanceHandler(
            deviceOverrideChoice,
            'onChange',
            'disabled',
            'settings-pets-device-override',
        );

        expect(applySettingsSpy).toHaveBeenCalledWith({ petsEnabled: true });
        expect(applyLocalSettingsSpy).toHaveBeenCalledWith({ petsEnabledOverride: 'disabled' });
    });

    it('refreshes the device override dropdown labels when the language changes and the screen rerenders', async () => {
        translationPrefix = 'en';
        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        const readOverrideTitles = () => {
            const deviceOverrideChoice = findSegmentedChoice(screen, 'settings-pets-device-override');
            return deviceOverrideChoice?.props?.options?.map((option: { label: string }) => option.label) ?? [];
        };

        expect(readOverrideTitles()).toEqual([
            'en:settingsPets.overrideInherit',
            'en:settingsPets.overrideEnabled',
            'en:settingsPets.overrideDisabled',
        ]);

        translationPrefix = 'fr';
        await act(async () => {
            await screen.update(<PetsSettingsScreen />);
        });

        expect(readOverrideTitles()).toEqual([
            'fr:settingsPets.overrideInherit',
            'fr:settingsPets.overrideEnabled',
            'fr:settingsPets.overrideDisabled',
        ]);
    });

    it('offers each device override as one segmented choice between account default, on and off', async () => {
        const { PetsSettingsScreen } = await import('./PetsSettingsScreen');
        const screen = await renderScreen(<PetsSettingsScreen />);

        for (const prefix of ['settings-pets-device-override', 'settings-pets-desktop-overlay-device-override']) {
            const choices = screen.findAll((node) => node.props?.testIDPrefix === prefix && Array.isArray(node.props?.options));
            expect(choices).toHaveLength(1);
            expect(choices[0]?.props.options.map((option: { id: string }) => option.id)).toEqual(['inherit', 'enabled', 'disabled']);
        }

        invokeTestInstanceHandler(
            findSegmentedChoice(screen, 'settings-pets-desktop-overlay-device-override'),
            'onChange',
            'enabled',
            'settings-pets-desktop-overlay-device-override',
        );
        expect(applyLocalSettingsSpy).toHaveBeenCalledWith({ desktopPetOverlayEnabledOverride: 'enabled' });
    });
});
