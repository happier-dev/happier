import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { isPublishedModelPackCatalogEntry, listModelPackCatalogEntries } from '@happier-dev/protocol/modelPacks/catalog';
import { flushHookEffects, renderScreen } from '@/dev/testkit';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';

vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }));

const installedPacks = vi.hoisted(() => new Set<string>());
const getSummaryMock = vi.hoisted(() => vi.fn(async ({ packId }: { packId: string }) => ({
    installed: installedPacks.has(packId),
    packDirUri: `file:///models/${packId}`,
    manifest: installedPacks.has(packId) ? { packId, version: '1.0.0' } : null,
    partialBytes: 0,
})));
const ensureInstalledMock = vi.hoisted(() => vi.fn(async ({ packId }: { packId: string }) => {
    installedPacks.add(packId);
    return { packDirUri: `file:///models/${packId}`, manifest: { packId, version: '1.0.0' } };
}));
const removePackMock = vi.hoisted(() => vi.fn(async ({ packId }: { packId: string }) => {
    installedPacks.delete(packId);
}));
const findRunningMock = vi.hoisted(() => vi.fn(async () => null));

vi.mock('@/voice/modelPacks/installer.native', () => ({
    getModelPackInstallSummary: getSummaryMock,
    ensureModelPackInstalled: ensureInstalledMock,
    removeModelPack: removePackMock,
    findRunningModelPackInstall: findRunningMock,
}));

vi.mock('@/voice/modelPacks/manifests', () => ({
    resolveModelPackManifestUrl: ({ packId }: { packId: string }) => `https://models.happier.test/${packId}/manifest.json`,
}));

vi.mock('@/modal', () => ({
    Modal: {
        confirm: vi.fn(async () => true),
        alert: vi.fn(),
        show: vi.fn(),
    },
}));

const account = createProviderSettingsAccountHarness();
const requests = installSessionActionRpcBoundary(async (request) => {
    throw new Error(`Unexpected daemon RPC when managing This device: ${request.method}`);
});

const { LocalModelsSettingsView } = await import('./LocalModelsSettingsView');
const { storage } = await import('@/sync/domains/state/storage');

const settle = () => flushHookEffects({ cycles: 16, turns: 4 });
const devicePacks = listModelPackCatalogEntries().filter(
    (entry) => (entry.kind === 'stt_sherpa' || entry.kind === 'tts_sherpa') && isPublishedModelPackCatalogEntry(entry),
);

describe('LocalModelsSettingsView (native This device & speech filter)', () => {
    beforeEach(() => {
        requests.length = 0;
        installedPacks.clear();
        getSummaryMock.mockClear();
        ensureInstalledMock.mockClear();
        removePackMock.mockClear();
        findRunningMock.mockClear();
    });

    afterEach(async () => {
        await account.reset();
    });

    it('manages native This device models even when no Machine is online, with zero daemon RPCs', async () => {
        const installedPack = devicePacks[0]!;
        const availablePack = devicePacks[1] ?? devicePacks[0]!;
        installedPacks.add(installedPack.packId);

        await account.restore({
            serverIdentityId: 'srv_device_local_models',
            settings: {
                experiments: true,
                featureToggles: { 'voice.daemonInference': true },
                voice: { executionMachine: { mode: 'fixed', machineId: 'offline-machine' } },
            },
            machines: [createMachineFixture({ id: 'offline-machine', active: false, activeAt: 1 })],
            features: createRootLayoutFeaturesResponse({ features: { voice: { enabled: true } } }),
        });

        const screen = await renderScreen(<LocalModelsSettingsView />);
        await settle();

        // Zero reads before switching to This device
        expect(getSummaryMock).not.toHaveBeenCalled();

        // Switch to This device
        const deviceButton = screen.findByTestId('local-models-target-device');
        expect(deviceButton).not.toBeNull();
        await act(async () => {
            deviceButton!.props.onPress();
        });
        await settle();

        expect(requests).toEqual([]);
        expect(screen.findByTestId(`local-model-${installedPack.packId}-more`)).not.toBeNull();
        if (availablePack.packId !== installedPack.packId) {
            const downloadBtn = screen.findByTestId(`local-model-${availablePack.packId}-download`);
            expect(downloadBtn).not.toBeNull();
            await act(async () => {
                downloadBtn!.props.onPress();
            });
            await settle();
            expect(ensureInstalledMock).toHaveBeenCalledWith(expect.objectContaining({ packId: availablePack.packId }));
        }
        // Voice execution Machine stays untouched
        expect(storage.getState().settings.voice.executionMachine).toEqual({ mode: 'fixed', machineId: 'offline-machine' });
    });
});
