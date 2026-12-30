import * as React from 'react';
import { act } from 'react-test-renderer';
import { formatHappierDataBytes } from '@happier-dev/plugin-ui/presentation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { isPublishedModelPackCatalogEntry, listModelPackCatalogEntries } from '@happier-dev/protocol/modelPacks/catalog';
import { flushHookEffects, renderScreen, reportPopoverContentLayout } from '@/dev/testkit';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMemNativeDownload } from '@/dev/testkit/mocks/modelPackFileSystem';
import { resolveModelPackManifestUrl } from '@/voice/modelPacks/manifests';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import { t } from '@/text';
import { ModalProvider } from '@/modal';
import * as backgroundTasks from '@/utils/system/fireAndForget';

// The test renderer supplies no native viewport for the windowed Machine roster.
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true });
});

vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }));

const filesystem = await vi.hoisted(async () =>
    (await import('@/dev/testkit/mocks/modelPackFileSystem')).createMemFs());
vi.mock('expo-file-system', () => filesystem.fs);
vi.mock('@happier-dev/sherpa-native', () => ({ getOptionalHappierSherpaNativeModule: () => null }));
vi.mock('@/voice/settings/voiceDeviceModelPackOperation', () => import('@/voice/settings/voiceDeviceModelPackOperation.native'));
vi.mock('expo-file-system/legacy', () => ({
    FileSystemSessionType: { BACKGROUND: 0, FOREGROUND: 1 },
    createDownloadResumable: (url: string, fileUri: string) => {
        const controller = new AbortController();
        return {
            async downloadAsync() {
                const download = createMemNativeDownload(filesystem.fs, globalThis.fetch);
                const result = await download({ url, fileUri, signal: controller.signal, onProgress: () => {} });
                return { ...result, uri: fileUri, mimeType: 'application/octet-stream' };
            },
            async cancelAsync() { controller.abort(); },
        };
    },
}));

const account = createProviderSettingsAccountHarness();
const requests = installSessionActionRpcBoundary(async (request) => {
    if (request.method === 'offline-machine:machines.vitals.get') return { ok: false, errorCode: 'not_connected' };
    throw new Error(`Unexpected daemon RPC when managing This device: ${request.method}`);
});

const { LocalModelsSettingsView } = await import('./LocalModelsSettingsView');
const { useDeviceLocalModelCatalogState } = await import('./useDeviceLocalModelCatalogState');
const { storage } = await import('@/sync/domains/state/storage');

function DeviceCatalogHarness() {
    const catalog = useDeviceLocalModelCatalogState({ enabled: true });
    return React.createElement('DeviceCatalogState', { ...catalog.state, install: catalog.install });
}

const settle = () => flushHookEffects({ cycles: 16, turns: 4 });
const devicePacks = listModelPackCatalogEntries().filter(
    (entry) => (entry.kind === 'stt_sherpa' || entry.kind === 'tts_sherpa') && isPublishedModelPackCatalogEntry(entry),
);

describe('LocalModelsSettingsView (native This device & speech filter)', () => {
    beforeEach(() => {
        requests.length = 0;
        filesystem.files.clear();
    });

    afterEach(async () => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        await account.reset();
    });

    it('preserves unavailable operation reasons and Action refusals on the affected device row', async () => {
        await account.restore({ settings: {
            experiments: true,
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.invoke': ['ui'] } },
        } });
        const screen = await renderScreen(<DeviceCatalogHarness />);
        await settle();
        const current = () => screen.tree.root.findByType('DeviceCatalogState').props;
        await act(async () => { await current().install('missing-device-pack'); });
        expect(current().actionError).toMatchObject({
            packId: 'missing-device-pack', operation: 'install', errorCode: 'model_pack_unavailable',
        });

        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const settings = settingsParse({ ...storage.getState().settings,
            actionsSettingsV1: { v: 1, actions: { 'settings.invoke': { disabledSurfaces: ['ui'] } } },
        });
        storage.setState({ settings });
        account.home.answer(storage.getState().settingsScope!.serverId, 'GET /v2/account/settings', {
            body: { version: 1, content: { t: 'plain', v: settings } },
        });
        await act(async () => { await current().install(devicePacks[0]!.packId); });
        expect(current().actionError).toMatchObject({
            packId: devicePacks[0]!.packId, operation: 'install', errorCode: 'action_disabled',
        });
        expect(requests).toEqual([]);
    });

    it('recovers the This device shelf after a failed removal when the installer later removes that pack', async () => {
        const [pack, other] = devicePacks;
        if (!pack || !other) throw new Error('Expected two published device packs');
        for (const entry of [pack, other]) {
            filesystem.files.set(`${filesystem.root}/${entry.packId}/pack.json`, new TextEncoder().encode(JSON.stringify({
                packId: entry.packId, kind: entry.kind, model: entry.model, version: 'v1',
                files: [{ path: 'model.onnx', url: 'https://models.example.test/model.onnx', sizeBytes: 1,
                    sha256: '4bf5122f344554c53bde2ebb8cd2b7e3d1600ad631c385a5d7cce23c7785459a' }],
            })));
        }
        await account.restore({ settings: { experiments: true }, machines: [] });
        const screen = await renderScreen(<LocalModelsSettingsView />, { wrapper: ModalProvider });
        await settle();
        await screen.pressByTestIdAsync('local-models-target-device');
        await screen.pressByTestIdAsync('local-models-target.chip');
        await vi.waitFor(() => expect(screen.findHostByTestId('local-models-target.picker-device')?.props.accessibilityState?.selected).toBe(true));
        await screen.pressByTestIdAsync('local-models-target.picker-device');

        const row = `local-model-${pack.packId}`;
        const refusal = 'Device refused to remove files';
        const actionErrorIsVisible = () => screen.findAllByTestId(row)
            .some(node => typeof node.props.subtitle === 'string' && node.props.subtitle.includes(refusal));
        const deletion = vi.spyOn(filesystem.fs.Directory.prototype, 'delete').mockImplementationOnce(() => {
            throw new Error(refusal);
        });
        await screen.pressByTestIdAsync(`${row}-more`);
        await screen.pressByTestIdAsync('remove');
        await vi.waitFor(() => expect(screen.findHostByTestId('web-modal-confirm')).not.toBeNull());
        await screen.pressByTestIdAsync('web-modal-confirm');
        await vi.waitFor(() => expect(actionErrorIsVisible()).toBe(true));
        deletion.mockRestore();

        const { removeModelPack } = await import('@/voice/modelPacks/installer.native');
        await act(async () => { await removeModelPack({ packId: other.packId }); });
        expect(screen.findHostByTestId(`local-model-${other.packId}-download`)).not.toBeNull();
        expect(actionErrorIsVisible()).toBe(true);

        await act(async () => { await removeModelPack({ packId: pack.packId }); });
        expect(screen.findHostByTestId(`${row}-download`)).not.toBeNull();
        expect(actionErrorIsVisible()).toBe(false);
        expect(requests).toEqual([]);
        await screen.unmount();
    });

    it('manages native This device models even when no Machine is online, with zero model RPCs', async () => {
        const installedPack = devicePacks[0]!;
        const availablePack = devicePacks[1] ?? devicePacks[0]!;
        const manifest = (entry: typeof installedPack) => ({
            packId: entry.packId, kind: entry.kind, model: entry.model, version: 'v1',
            files: [{ path: 'model.onnx', url: 'https://models.example.test/model.onnx', sizeBytes: 1,
                sha256: '4bf5122f344554c53bde2ebb8cd2b7e3d1600ad631c385a5d7cce23c7785459a' }],
        });
        filesystem.files.set(`${filesystem.root}/${installedPack.packId}/pack.json`,
            new TextEncoder().encode(JSON.stringify(manifest(installedPack))));
        // Verify the fixture through the exact installer path before observing the shelf.
        const { getModelPackInstallSummary } = await import('@/voice/modelPacks/installer.native');
        await expect(getModelPackInstallSummary({ packId: installedPack.packId })).resolves.toMatchObject({ installed: true });

        const fetch = globalThis.fetch;
        const manifestUrl = resolveModelPackManifestUrl({ packId: availablePack.packId });
        if (!manifestUrl) throw new Error('Expected the published device pack to have a manifest URL');
        const manifestLocation = new URL(manifestUrl);
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
            const rawUrl = input instanceof Request ? input.url : String(input);
            const url = URL.canParse(rawUrl) ? new URL(rawUrl) : null;
            if (url?.origin === manifestLocation.origin && url.pathname === manifestLocation.pathname) {
                return Response.json(manifest(availablePack));
            }
            if (rawUrl === 'https://models.example.test/model.onnx') {
                return new Response(new Uint8Array([1]), { headers: { 'content-length': '1' } });
            }
            return fetch(input, init);
        });

        const { serverId } = await account.restore({
            serverIdentityId: 'srv_device_local_models',
            settings: {
                experiments: true,
                featureToggles: { 'voice.daemonInference': true },
                voice: { executionMachine: { mode: 'fixed', machineId: 'offline-machine' } },
            },
            machines: [createMachineFixture({ id: 'offline-machine', active: false, activeAt: 1 })],
            features: createRootLayoutFeaturesResponse({ features: { voice: { enabled: true } } }),
        });

        await account.selectMachine(serverId, 'offline-machine', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const read = vi.spyOn(filesystem.fs.File.prototype, 'text');
        const screen = await renderScreen(<LocalModelsSettingsView />);
        await settle();

        // Zero reads before switching to This device
        expect(read).not.toHaveBeenCalled();

        // The incumbent Machine shelf may request its resource summary once.
        const modelRequests = () => requests.filter(request => request.method !== 'offline-machine:machines.vitals.get');

        // Switch to This device
        const deviceButton = screen.findByTestId('local-models-target-device');
        expect(deviceButton).not.toBeNull();
        await act(async () => {
            deviceButton!.props.onPress();
        });
        await settle();

        expect(modelRequests()).toEqual([]);
        expect(read.mock.contexts.filter(file => file.uri.endsWith('/pack.json'))).toHaveLength(0);
        expect(screen.findByTestId(`local-model-${installedPack.packId}-more`)).not.toBeNull();
        const targetChip = screen.findHostByTestId('local-models-target.chip');
        expect(targetChip).not.toBeNull();
        expect(screen.getTextContent(targetChip!)).toContain(t('localModels.thisDevice'));
        // Opening the chooser keeps the device observation and shows its last reported inventory.
        await screen.pressByTestIdAsync('local-models-target.chip');
        const total = t('localModels.installedUsed', {
            size: formatHappierDataBytes(installedPack.sizeBytes!, { kind: 'storage' }),
        });
        await vi.waitFor(() => expect(screen.findHostByTestId('local-models-target.picker-list')).not.toBeNull());
        const deviceChoice = screen.findHostByTestId('local-models-target.picker-device');
        expect(deviceChoice?.props.accessibilityState?.selected).toBe(true);
        await act(async () => { reportPopoverContentLayout(screen.tree, { width: 320, height: 400 }); });
        const machineChoice = screen.findByTestId('local-models-target.picker-option:offline-machine');
        expect(machineChoice).not.toBeNull();
        expect(machineChoice?.props.accessibilityState?.selected).not.toBe(true);
        expect(deviceChoice?.findAll(node => typeof node.props.children === 'string' && node.props.children.includes(total)).length)
            .toBeGreaterThan(0);
        expect(screen.findHostByTestId(`local-model-${installedPack.packId}-more`)).not.toBeNull();
        expect(read.mock.contexts.filter(file => file.uri.endsWith('/pack.json'))).toHaveLength(0);
        await screen.pressByTestIdAsync('local-models-target.picker-device');
        await vi.waitFor(() => expect(screen.findHostByTestId('local-models-target.picker-list')).toBeNull());

        if (availablePack.packId !== installedPack.packId) {
            const downloadBtn = screen.findByTestId(`local-model-${availablePack.packId}-download`);
            expect(downloadBtn).not.toBeNull();
            const dispatch = vi.spyOn(backgroundTasks, 'fireAndForget');
            await act(async () => { downloadBtn!.props.onPress(); });
            const install = dispatch.mock.calls.find(([, options]) => options?.tag === 'LocalModelItem.install')?.[0];
            if (!install) throw new Error('Expected the mounted shelf to start the install');
            await act(async () => { await install; });
            expect(filesystem.files.has(`${filesystem.root}/${availablePack.packId}/model.onnx`)).toBe(true);
        }
        expect(modelRequests()).toEqual([]);
        await act(async () => { await account.home.setActionPolicy(serverId, 'settings.set', 'ui', 'off'); });
        await screen.pressByTestIdAsync('local-models-target.chip');
        await act(async () => { reportPopoverContentLayout(screen.tree, { width: 320, height: 400 }); });
        await vi.waitFor(() => expect(screen.findHostByTestId('local-models-target.picker-list')).not.toBeNull());
        expect(screen.findHostByTestId('local-models-target.picker-option:offline-machine')).not.toBeNull();
        await screen.pressByTestIdAsync('local-models-target.picker-option:offline-machine');
        await settle();
        expect(screen.findHostByTestId(`local-model-${installedPack.packId}-more`)).not.toBeNull();
        expect(modelRequests()).toEqual([]);

        await act(async () => { await account.home.setActionPolicy(serverId, 'settings.set', 'ui', 'allowed'); });
        await screen.pressByTestIdAsync('local-models-target-device');
        await vi.waitFor(() => expect(screen.findHostByTestId(`local-model-${installedPack.packId}-more`)).toBeNull());
        await screen.pressByTestIdAsync('local-models-target-device');
        await vi.waitFor(() => expect(screen.findHostByTestId(`local-model-${installedPack.packId}-more`)).not.toBeNull());

        await screen.pressByTestIdAsync('local-models-target.chip');
        await vi.waitFor(() => expect(screen.findHostByTestId('local-models-target.picker-list')).not.toBeNull());
        await act(async () => { reportPopoverContentLayout(screen.tree, { width: 320, height: 400 }); });
        await screen.pressByTestIdAsync('local-models-target.picker-option:offline-machine');
        await vi.waitFor(() => expect(screen.findHostByTestId(`local-model-${installedPack.packId}-more`)).toBeNull());

        expect(storage.getState().settings.voice.executionMachine).toEqual({ mode: 'fixed', machineId: 'offline-machine' });
    });
});
