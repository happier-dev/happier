import * as React from 'react';
import { act, type ReactTestRenderer } from 'react-test-renderer';
import { Alert, Dimensions, Linking } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import {
    BIREFNET_GENERAL_MODEL_PACK_ID,
    BIREFNET_LITE_MODEL_PACK_ID,
    getModelPackCatalogEntry,
    listModelPackCatalogEntries,
} from '@happier-dev/protocol/modelPacks/catalog';
import {
    DAEMON_VOICE_INFERENCE_INSTALL_CANCELLED_ERROR,
    DaemonVoiceInferenceModelStatusSchema,
    DaemonVoiceInferenceModelLicenseAcceptRequestSchema,
    DaemonVoiceInferenceModelsInstallResponseSchema,
    DaemonVoiceInferenceModelsStatusRequestSchema,
    type DaemonVoiceInferenceModelStatus,
} from '@happier-dev/protocol/daemon/voiceInference';
import { BUILTIN_MEMORY_EMBEDDING_PACKS } from '@happier-dev/protocol/modelPacks/embeddingPacks';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { formatHappierDataBytes } from '@happier-dev/plugin-ui/presentation';
import { createDeferred, flushHookEffects, renderScreen, reportPopoverContentLayout } from '@/dev/testkit';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { answerVoiceModelCatalogRpcRequest } from '@/dev/testkit/harness/voiceModelCatalogRpcBoundary';
import { createMachineFixture, createMachineMetadataFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { ModalProvider } from '@/modal';
import { formatModelPackDisplayName } from '@/voice/modelPacks/formatDisplayName';
import { CurrentRouteLocationProvider } from '@/components/appShell/workspace/currentRouteLocation';

// The test renderer supplies no native viewport for the windowed Machine roster.
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true });
});

vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }));

const account = createProviderSettingsAccountHarness();
const withdrawnModelAccess = { ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN, error: 'Forbidden' } as const;
let respond: Parameters<typeof installSessionActionRpcBoundary>[0];
const installSignals: AbortSignal[] = [];
const requests = installSessionActionRpcBoundary((request, context) => {
    if (request.method.endsWith('.install')) installSignals.push(context.signal);
    return respond(request, context);
}, { transformAcknowledgement: ack => ack.result === withdrawnModelAccess ? withdrawnModelAccess : ack });
const { LocalModelsSettingsView } = await import('./LocalModelsSettingsView');
const { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } = await import('@/sync/domains/machines/administration/selectionPreferences');
const { storage } = await import('@/sync/domains/state/storage');
const { recordMachineRequestFailed, clearMachineRequestReachabilityForTest } = await import('@/sync/domains/machines/reachability/machineReachability');

const serverIdentityId = 'srv_local_models';
const catalogReads = () => requests.filter(request => /\.models\.(list|status)$/.test(request.method)
    && !readStatusWait(request.params));
const settle = () => flushHookEffects({ cycles: 20, turns: 5 });

function readStatusWait(params: unknown) {
    const parsed = DaemonVoiceInferenceModelsStatusRequestSchema.safeParse(params);
    return parsed.success ? parsed.data.waitForInstallChange : undefined;
}

function status(packId: string, overrides: Partial<DaemonVoiceInferenceModelStatus> = {}) {
    const entry = getModelPackCatalogEntry(packId)!;
    return DaemonVoiceInferenceModelStatusSchema.parse({
        packId, pluginIdentity: null, kind: entry.kind, task: entry.task, model: entry.model, version: null,
        executionSupport: ['daemon'], runtimeFamily: entry.runtimeFamily, runtimeSupported: true,
        installState: 'not_installed', progress: null, lastError: null, updatedAtMs: 0, ...overrides,
    });
}

function reply(models: readonly DaemonVoiceInferenceModelStatus[], install?: Promise<unknown>) {
    respond = async (request, context) => {
        if (request.method.endsWith('.models.status') && readStatusWait(request.params)) {
            return await new Promise((_resolve, reject) => {
                context.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
            });
        }
        const catalog = answerVoiceModelCatalogRpcRequest(request, models);
        if (catalog) return catalog;
        if (request.method.endsWith('.install') && install) return install;
        throw new Error(`Unexpected model RPC: ${request.method}`);
    };
}

async function restore(machineB: Readonly<{ online: boolean }> = { online: true }, voiceEnabled = true, duplicateNames = false) {
    const metadata = (machineId: string) => machineId === 'machine-b' || duplicateNames
        ? createMachineMetadataFixture({ displayName: 'Rendering Studio', host: machineId })
        : createMachineMetadataFixture();
    const scope = await account.restore({
        serverIdentityId,
        settings: { experiments: true, featureToggles: { 'voice.daemonInference': voiceEnabled },
            voice: { executionMachine: { mode: 'fixed', machineId: 'machine-a' } } },
        machines: [
            createMachineFixture({ id: 'machine-a', activeAt: Date.now(), metadata: metadata('machine-a') }),
            createMachineFixture({ id: 'machine-b', active: machineB.online, activeAt: machineB.online ? Date.now() : 1,
                metadata: metadata('machine-b') }),
        ],
        features: createRootLayoutFeaturesResponse({ features: { voice: { enabled: voiceEnabled } } }),
    });
    for (const machineId of ['machine-a', 'machine-b']) {
        const machine = createPlainMachineRowFixture({ id: machineId, accountId: scope.accountId,
            machine: createMachineFixture({ id: machineId, metadata: metadata(machineId) }),
        });
        account.home.answer(scope.serverId, `/v1/machines/${machineId}`, { body: { machine } });
    }
    return scope;
}

const byTestId = (tree: ReactTestRenderer, testID: string) => tree.root.findAll(node => node.props.testID === testID);
const dialogText = (tree: ReactTestRenderer) => {
    const dialog = tree.root.findAll(node => typeof node.type === 'string' && node.props.role === 'dialog').at(-1);
    return dialog?.findAll(node => typeof node.type === 'string' && typeof node.props.children === 'string')
        .map(node => node.props.children).join('\n') ?? '';
};
async function mount() {
    const { tree } = await renderScreen(<LocalModelsSettingsView />);
    await settle();
    return tree;
}

describe('LocalModelsSettingsView', () => {
    beforeEach(() => { requests.length = 0; installSignals.length = 0; reply([]); });
    afterEach(async () => { clearMachineRequestReachabilityForTest(); await account.reset(); vi.restoreAllMocks(); });

    it.each([true, false])('browses without a daemon read before an explicit choice (second Machine online: %s)', async online => {
        await restore({ online });
        const tree = await mount();
        // The header's target chip is the one way to choose; no second "Choose a machine" row repeats it.
        expect(byTestId(tree, 'local-models-choose-machine')).toHaveLength(0);
        expect(byTestId(tree, `local-model-${BIREFNET_GENERAL_MODEL_PACK_ID}`).length).toBeGreaterThan(0);
        // Browsing only: nothing can be downloaded until a target answers.
        expect(byTestId(tree, `local-model-${BIREFNET_GENERAL_MODEL_PACK_ID}-download`)).toHaveLength(0);
        expect(catalogReads()).toEqual([]);
    });

    it('opens the chosen Machine with one batched read: installed with its footprint, then what can be downloaded', async () => {
        const { serverId } = await restore();
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        reply([status(BIREFNET_LITE_MODEL_PACK_ID, { installState: 'installed' }), status(BIREFNET_GENERAL_MODEL_PACK_ID)]);
        const tree = await mount();

        expect(catalogReads().map(request => request.method)).toEqual(['machine-b:daemon.inference.models.status']);
        expect(byTestId(tree, `local-model-${BIREFNET_LITE_MODEL_PACK_ID}-more`).length).toBeGreaterThan(0);
        // The overflow trigger names its model once ("More actions for BiRefNet Lite"), not through the menu's own title.
        const overflowLabels = byTestId(tree, `local-model-${BIREFNET_LITE_MODEL_PACK_ID}-more`)
            .map(node => node.props.accessibilityLabel).filter((label): label is string => typeof label === 'string');
        expect(overflowLabels).toContain(t('common.moreActionsFor', { title: 'BiRefNet Lite' }));
        expect(byTestId(tree, `local-model-${BIREFNET_GENERAL_MODEL_PACK_ID}-download`).length).toBeGreaterThan(0);
        expect(storage.getState().settings.voice.executionMachine).toEqual({ mode: 'fixed', machineId: 'machine-a' });
    });

    it('manages shared models on the selected Machine with Voice disabled', async () => {
        const { serverId } = await restore({ online: true }, false);
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const memoryPackId = BUILTIN_MEMORY_EMBEDDING_PACKS.balanced.packId;
        const installedGeneral = status(BIREFNET_GENERAL_MODEL_PACK_ID, { installState: 'installed' });
        reply([status(memoryPackId, { installState: 'installed' }), status(BIREFNET_GENERAL_MODEL_PACK_ID)],
            Promise.resolve({ ok: true, model: installedGeneral }));
        const screen = await renderScreen(<LocalModelsSettingsView />, { wrapper: ModalProvider });
        await settle();
        expect(catalogReads().map(request => request.method)).toEqual(['machine-b:daemon.inference.models.status']);
        expect(screen.findHostByTestId(`local-model-${memoryPackId}-more`)).not.toBeNull();
        await screen.pressByTestIdAsync(`local-model-${BIREFNET_GENERAL_MODEL_PACK_ID}-download`);
        await vi.waitFor(() => expect(screen.findHostByTestId(`local-model-${BIREFNET_GENERAL_MODEL_PACK_ID}-more`)).not.toBeNull());
        expect(requests.filter(request => request.method.endsWith('.install')).map(request => request.method))
            .toEqual(['machine-b:daemon.inference.models.install']);
    });

    it('shows an incomplete Memory download and retries it on the selected Machine', async () => {
        const { serverId } = await restore({ online: true }, false);
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const packId = BUILTIN_MEMORY_EMBEDDING_PACKS.balanced.packId;
        reply([status(packId, { installState: 'error', lastError: 'model_pack_incomplete' })],
            Promise.resolve({ ok: true, model: status(packId, { installState: 'installed' }) }));
        const screen = await renderScreen(<LocalModelsSettingsView />, { wrapper: ModalProvider });
        await settle();
        const row = byTestId(screen.tree, `local-model-${packId}`)[0]!;
        expect(row.findAll(node => typeof node.type === 'string'
            && typeof node.props.children === 'string'
            && node.props.children.includes(t('settingsVoice.local.modelPackDownload.incompleteDetail'))).length).toBeGreaterThan(0);
        await screen.pressByTestIdAsync(`local-model-${packId}-download`);
        await vi.waitFor(() => expect(screen.findHostByTestId(`local-model-${packId}-more`)).not.toBeNull());
        expect(requests.filter(request => request.method.endsWith('.install')).map(({ method, params }) => ({ method, params })))
            .toEqual([{ method: 'machine-b:daemon.inference.models.install', params: expect.objectContaining({ packId }) }]);
    });

    it.each(['not_installed', 'installed'] as const)('reviews a licence-blocked %s pack on the selected Machine before accepting and downloading it', async installState => {
        const { serverId } = await restore();
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const pluginId = 'example.model-packs';
        const localPackId = 'studio-cutout';
        const packId = `${pluginId}/${localPackId}`;
        const review = {
            pluginId, packId: localPackId, pluginVersion: '1.2.3', packVersion: '2.0.1',
            licenseId: 'STUDIO-1', licenseTitle: 'Studio terms',
            licenseText: 'Exact terms for this version and artifact.',
            licenseTextDigest: 'a'.repeat(64), licenseSourceUrl: 'https://example.test/studio-license',
            artifactBinding: { kind: 'sourceIntegrity' as const, integrity: `sha256:${'b'.repeat(64)}` },
        };
        const blocked = status(BIREFNET_LITE_MODEL_PACK_ID, {
            packId, model: 'Studio Cutout', pluginIdentity: { pluginId, packId: localPackId },
            runtimeSupported: false, installState, licenseReview: { ...review, accepted: false },
        });
        const installed = DaemonVoiceInferenceModelStatusSchema.parse({
            ...blocked, runtimeSupported: true, installState: 'installed', licenseReview: { ...review, accepted: true },
        });
        const unsupported = status(BIREFNET_LITE_MODEL_PACK_ID, {
            packId: `${pluginId}/unsupported`, model: 'Unsupported Cutout',
            pluginIdentity: { pluginId, packId: 'unsupported' }, runtimeSupported: false,
        });
        reply([blocked, unsupported]);
        const answerInventory = respond;
        const writes: string[] = [];
        respond = async (request, context) => {
            if (request.method.endsWith('.models.license.accept')) {
                expect(request.method).toBe('machine-b:daemon.inference.models.license.accept');
                const { licenseTitle: _title, licenseText: _text, ...exactBinding } = review;
                expect(DaemonVoiceInferenceModelLicenseAcceptRequestSchema.parse(request.params))
                    .toEqual({ ...exactBinding, qualifiedPackId: packId });
                writes.push('accept');
                return { ok: true, model: { ...installed, installState: 'not_installed' } };
            }
            if (request.method.endsWith('.models.install')) {
                expect(request.method).toBe('machine-b:daemon.inference.models.install');
                expect(request.params).toMatchObject({ packId });
                writes.push('install');
                return { ok: true, model: installed };
            }
            return answerInventory(request, context);
        };
        const screen = await renderScreen(<LocalModelsSettingsView />, { wrapper: ModalProvider });
        await settle();
        const more = `local-model-${packId}-more`;
        const openReview = async () => {
            if (installState === 'installed') {
                await screen.pressByTestIdAsync(more);
                expect(screen.findHostByTestId('remove')).not.toBeNull();
                await screen.pressByTestIdAsync('review-license');
            } else {
                await screen.pressByTestIdAsync(`local-model-${packId}-download`);
            }
        };
        expect(screen.findHostByTestId(`local-model-${unsupported.packId}`)).toBeNull();
        expect(screen.findHostByTestId(`local-model-${unsupported.packId}-download`)).toBeNull();
        await openReview();
        await vi.waitFor(() => {
            expect(dialogText(screen.tree)).toContain('Rendering Studio');
            expect(dialogText(screen.tree)).toContain(review.licenseText);
            expect(dialogText(screen.tree)).toContain(t('settingsVoice.local.models.downloadSizeUnknown'));
            expect(screen.findHostByTestId('web-modal-cancel')).not.toBeNull();
        });
        expect(writes).toEqual([]);
        await screen.pressByTestIdAsync('web-modal-cancel');
        await settle();
        expect(writes).toEqual([]);

        if (installState === 'installed') expect(screen.findHostByTestId(more)).not.toBeNull();

        await openReview();
        await vi.waitFor(() => expect(screen.findHostByTestId('web-modal-confirm')).not.toBeNull());
        await screen.pressByTestIdAsync('web-modal-confirm');
        await vi.waitFor(() => expect(writes).toEqual(['accept', 'install']));
        await settle();
        await screen.pressByTestIdAsync(more);
        expect(screen.findHostByTestId('remove')).not.toBeNull();
        expect(screen.findHostByTestId('review-license')).toBeNull();
        expect(catalogReads().map(request => request.method)).toEqual(['machine-b:daemon.inference.models.status']);
    });

    it.each(['machine-a', 'machine-b'])('confirms the model footprint and disambiguates %s', async (machineId) => {
        const { serverId } = await restore({ online: true }, true, true);
        await account.selectMachine(serverId, machineId, MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const packId = BIREFNET_LITE_MODEL_PACK_ID;
        const pack = getModelPackCatalogEntry(packId)!;
        if (!('manifest' in pack)) throw new Error('Expected the pinned model manifest');
        const manifestBytes = pack.manifest.files.reduce((total, file) => total + file.sizeBytes, 0);
        reply([status(packId, { installState: 'installed', version: pack.manifest.version })]);
        const answerInventory = respond;
        const removals: string[] = [];
        respond = async (request, context) => {
            if (request.method.endsWith('.models.remove')) {
                expect(request.params).toMatchObject({ packId });
                removals.push(request.method);
                return { ok: true };
            }
            return answerInventory(request, context);
        };
        const picker = await renderScreen(<LocalModelsSettingsView />, { wrapper: ModalProvider });
        await settle();
        await picker.pressByTestIdAsync('local-models-target.chip');
        await act(async () => { reportPopoverContentLayout(picker.tree, { width: 320, height: 400 }); });
        const optionId = `local-models-target.picker-option:${machineId}`;
        await vi.waitFor(() => expect(picker.findHostByTestId(optionId)).not.toBeNull());
        const pickerLabel = `Rendering Studio · ${machineId}`;
        expect(picker.findHostByTestId(optionId)?.findAll(node => node.props.children === pickerLabel).length).toBeGreaterThan(0);
        await picker.unmount();
        const screen = await renderScreen(<LocalModelsSettingsView />, { wrapper: ModalProvider });
        await settle();
        const reviewRemoval = async () => {
            await screen.pressByTestIdAsync(`local-model-${packId}-more`);
            await vi.waitFor(() => expect(screen.findHostByTestId('remove')).not.toBeNull());
            await screen.pressByTestIdAsync('remove');
            await settle();
            await vi.waitFor(() => expect(screen.findHostByTestId('web-modal-cancel')).not.toBeNull());
            expect(dialogText(screen.tree)).toContain(pickerLabel);
            expect(dialogText(screen.tree)).toContain(formatHappierDataBytes(manifestBytes, { kind: 'storage' }));
        };
        await reviewRemoval();
        await screen.pressByTestIdAsync('web-modal-cancel');
        await settle();
        expect(removals).toEqual([]);
        await reviewRemoval();
        await screen.pressByTestIdAsync('web-modal-confirm');
        await vi.waitFor(() => expect(removals).toEqual([`${machineId}:daemon.inference.models.remove`]));
    });

    it.each(['transformers_onnx', null] as const)('removes a retained public pack with runtime kind %s from the chosen Machine', async kind => {
        const { serverId } = await restore({ online: true }, false);
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const pluginIdentity = { pluginId: 'dev.happier.example', packId: 'retained' };
        const packId = `${pluginIdentity.pluginId}/${pluginIdentity.packId}`;
        const retained = DaemonVoiceInferenceModelStatusSchema.parse({
            packId, pluginIdentity, kind, ...(kind ? { task: 'background-removal' } : {}), model: pluginIdentity.packId, version: null,
            executionSupport: ['daemon'], runtimeFamily: null, runtimeSupported: false,
            installState: 'installed', progress: null, lastError: null, updatedAtMs: 0,
        });
        let installed = true;
        let push: ((value: unknown) => Promise<void>) | undefined;
        respond = async (request, context) => {
            if (request.method.endsWith('.models.remove')) {
                expect(request.params).toMatchObject({ packId });
                installed = false;
                await push?.({ kind: 'snapshot', models: [] });
                return { ok: true };
            }
            if (!request.method.endsWith('.models.status') || !context.continueRpc) {
                throw new Error(`Unexpected model RPC: ${request.method}`);
            }
            push = context.continueRpc;
            await push({ kind: 'snapshot', models: installed ? [retained] : [] });
            await new Promise<void>(resolve => context.signal.addEventListener('abort', () => resolve(), { once: true }));
            return { ok: false, errorCode: 'cancelled' };
        };

        const screen = await renderScreen(<LocalModelsSettingsView />, { wrapper: ModalProvider });
        await settle();
        const reviewRemoval = async () => {
            await screen.pressByTestIdAsync(`local-model-${packId}-more`);
            await screen.pressByTestIdAsync('remove');
            await settle();
            await vi.waitFor(() => expect(screen.findHostByTestId('web-modal-cancel'), screen.findByTestId(`local-model-${packId}`)?.props.subtitle).not.toBeNull());
        };
        const removals = () => requests.filter(request => request.method.endsWith('.models.remove'));
        await reviewRemoval();
        await screen.pressByTestIdAsync('web-modal-cancel');
        expect(removals()).toEqual([]);
        await reviewRemoval();
        await screen.pressByTestIdAsync('web-modal-confirm');
        await settle();
        expect(removals().map(request => request.method)).toEqual(['machine-b:daemon.inference.models.remove']);
        expect(screen.findHostByTestId(`local-model-${packId}-more`)).toBeNull();
        expect(catalogReads()).toHaveLength(1);
        await screen.unmount();
        const reopened = await mount();
        expect(byTestId(reopened, `local-model-${packId}-more`)).toHaveLength(0);
    });

    it('does not estimate daemon removal when its installed version is not the pinned manifest', async () => {
        const { serverId } = await restore();
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const packId = BIREFNET_LITE_MODEL_PACK_ID;
        const pack = getModelPackCatalogEntry(packId)!;
        if (!('manifest' in pack)) throw new Error('Expected the pinned model manifest');
        const manifestBytes = pack.manifest.files.reduce((total, file) => total + file.sizeBytes, 0);
        reply([status(packId, { installState: 'installed', version: `${pack.manifest.version}-other` })]);
        const screen = await renderScreen(<LocalModelsSettingsView />, { wrapper: ModalProvider });
        await settle();

        await screen.pressByTestIdAsync(`local-model-${packId}-more`);
        await screen.pressByTestIdAsync('remove');
        await settle();
        expect(dialogText(screen.tree)).toContain('Rendering Studio');
        expect(dialogText(screen.tree)).toContain(t('localModels.sizeUnknown'));
        expect(dialogText(screen.tree)).not.toContain(formatHappierDataBytes(manifestBytes, { kind: 'storage' }));
        await screen.pressByTestIdAsync('web-modal-cancel');
    });

    it('opens the accepted contribution licence through the Account link preference', async () => {
        const { serverId } = await restore();
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const pluginIdentity = { pluginId: 'example.model-packs', packId: 'studio-cutout' };
        const packId = `${pluginIdentity.pluginId}/${pluginIdentity.packId}`;
        const url = 'https://example.test/studio-license';
        reply([status(BIREFNET_LITE_MODEL_PACK_ID, {
            packId, pluginIdentity, version: '2.0.1', installState: 'installed',
            licenseReview: {
                ...pluginIdentity, pluginVersion: '1.2.3', packVersion: '2.0.1',
                licenseId: 'STUDIO-1', licenseTitle: 'Studio terms', licenseText: 'Exact terms.',
                licenseTextDigest: `sha256:${'a'.repeat(64)}`, licenseSourceUrl: url,
                artifactBinding: { kind: 'sourceIntegrity', integrity: `sha256:${'b'.repeat(64)}` }, accepted: true,
            },
        })]);
        const open = vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
        const alert = vi.spyOn(Alert, 'alert').mockImplementation(() => {});
        const screen = await renderScreen(<LocalModelsSettingsView />);
        await settle();
        await screen.pressByTestIdAsync(`local-model-${packId}-more`);
        expect(screen.findHostByTestId('view-license')).not.toBeNull();
        await screen.pressByTestIdAsync('view-license');
        await vi.waitFor(() => expect(open).toHaveBeenCalledWith(url));
        await account.home.setActionPolicy(serverId, 'links.openExternal', 'ui', 'off');
        await screen.pressByTestIdAsync(`local-model-${packId}-more`);
        await screen.pressByTestIdAsync('view-license');
        await vi.waitFor(() => expect(alert).toHaveBeenCalled());
        expect(open).toHaveBeenCalledTimes(1);
    });

    it('opens the installed pack licence only when the Account allows external links', async () => {
        const { serverId } = await restore();
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const pack = getModelPackCatalogEntry(BIREFNET_LITE_MODEL_PACK_ID);
        if (!pack || !('manifest' in pack) || !pack.license?.url) throw new Error('Expected a pinned pack with licence URL');
        reply([status(pack.packId, { installState: 'installed', version: pack.manifest.version })]);
        const open = vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
        const alert = vi.spyOn(Alert, 'alert').mockImplementation(() => {});
        try {
            const screen = await renderScreen(<LocalModelsSettingsView />);
            await settle();
            await screen.pressByTestIdAsync(`local-model-${pack.packId}-more`);
            expect(byTestId(screen.tree, 'view-license')).not.toHaveLength(0);
            await screen.pressByTestIdAsync('view-license');
            await vi.waitFor(() => expect(open).toHaveBeenCalledWith(pack.license?.url));

            await account.home.setActionPolicy(serverId, 'links.openExternal', 'ui', 'off');
            await screen.pressByTestIdAsync(`local-model-${pack.packId}-more`);
            await screen.pressByTestIdAsync('view-license');
            await vi.waitFor(() => expect(alert).toHaveBeenCalledWith(
                expect.any(String), t('actionConfirmations.turnedOffMessage'), expect.any(Array),
            ));
            expect(open).toHaveBeenCalledTimes(1);
            expect(catalogReads().map(request => request.method)).toEqual(['machine-b:daemon.inference.models.status']);
        } finally {
            open.mockRestore();
            alert.mockRestore();
        }
    });

    it.each([false, true])('shows installed speech metadata and totals (older image installed: %s)', async olderImageInstalled => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 2, fontScale: 1 });
        const { serverId } = await restore();
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const kokoro = getModelPackCatalogEntry('kokoro-82m-v1.0-onnx-q8-wasm')!;
        const parakeet = getModelPackCatalogEntry('sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8')!;
        const image = getModelPackCatalogEntry(BIREFNET_LITE_MODEL_PACK_ID)!;
        reply([
            status(kokoro.packId, { installState: 'installed' }),
            status(parakeet.packId, { installState: 'installed' }),
            ...(olderImageInstalled ? [status(image.packId, { installState: 'installed', version: '0.5.0' })] : []),
        ]);
        const open = vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
        const screen = await renderScreen(
            <CurrentRouteLocationProvider value={{ pathname: '/settings/localModels', params: { filter: 'speech' } }}>
                <LocalModelsSettingsView />
            </CurrentRouteLocationProvider>,
            { wrapper: ModalProvider },
        );
        await settle();
        const format = (bytes: number) => formatHappierDataBytes(bytes, { kind: 'storage' });
        const total = t('localModels.installedUsed', { size: format(kokoro.sizeBytes! + parakeet.sizeBytes!) });
        const subtitle = (packId: string) => String(screen.findAllByTestId(`local-model-${packId}`)
            .find(node => 'subtitle' in node.props)?.props.subtitle);
        for (const pack of [kokoro, parakeet]) {
            expect.soft(subtitle(pack.packId)).toContain(format(pack.sizeBytes!));
            expect.soft(subtitle(pack.packId)).toContain(pack.license!.title);
        }
        expect.soft(screen.getTextContent()).toContain(total);

        await screen.pressByTestIdAsync('local-models-target.chip');
        await act(async () => { reportPopoverContentLayout(screen.tree, { width: 320, height: 400 }); });
        const choice = screen.findHostByTestId('local-models-target.picker-option:machine-b');
        expect(choice).not.toBeNull();
        if (olderImageInstalled) {
            expect(screen.getTextContent(choice!)).not.toContain(total);
        } else {
            expect.soft(screen.getTextContent(choice!)).toContain(total);
        }
        await screen.pressByTestIdAsync('local-models-target.picker-option:machine-b');
        await screen.pressByTestIdAsync('local-models-show-all');
        if (olderImageInstalled) {
            expect(screen.getTextContent()).not.toContain(total);
            expect(subtitle(image.packId)).not.toContain(format(image.sizeBytes!));
            expect(subtitle(image.packId)).not.toContain(image.license!.title);
            await screen.pressByTestIdAsync(`local-model-${image.packId}-more`);
            expect(screen.findHostByTestId('view-license')).toBeNull();
            await screen.pressByTestIdAsync('remove');
            await screen.pressByTestIdAsync('web-modal-cancel');
        } else {
            expect.soft(screen.getTextContent()).toContain(total);
        }

        for (const pack of [kokoro, parakeet]) {
            await screen.pressByTestIdAsync(`local-model-${pack.packId}-more`);
            await screen.pressByTestIdAsync('view-license');
            await vi.waitFor(() => expect(open).toHaveBeenLastCalledWith(pack.license!.url));
        }
        await screen.pressByTestIdAsync(`local-model-${kokoro.packId}-more`);
        await screen.pressByTestIdAsync('remove');
        await settle();
        expect(dialogText(screen.tree)).toContain(t('localModels.sizeUnknown'));
        expect(dialogText(screen.tree)).not.toContain(format(kokoro.sizeBytes!));
        await screen.pressByTestIdAsync('web-modal-cancel');
    });

    it('excludes installed image bytes when the Local Models shelf is filtered to speech', async () => {
        const { serverId } = await restore();
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const speech = listModelPackCatalogEntries('stt_sherpa')[0]!;
        const image = getModelPackCatalogEntry(BIREFNET_LITE_MODEL_PACK_ID)!;
        if (!('manifest' in image)) throw new Error('Expected the pinned image pack');
        reply([status(speech.packId), status(image.packId, { installState: 'installed', version: image.manifest.version })]);
        const screen = await renderScreen(
            <CurrentRouteLocationProvider value={{ pathname: '/settings/localModels', params: { filter: 'speech' } }}>
                <LocalModelsSettingsView />
            </CurrentRouteLocationProvider>,
        );
        await settle();
        const used = (bytes: number) => t('localModels.installedUsed', { size: formatHappierDataBytes(bytes, { kind: 'storage' }) });
        expect(screen.findHostByTestId(`local-model-${image.packId}-more`)).toBeNull();
        expect(screen.findHostByTestId(`local-model-${speech.packId}-download`)).not.toBeNull();
        expect(screen.getTextContent()).toContain(used(0));
        await screen.pressByTestIdAsync('local-models-show-all');
        expect(screen.findHostByTestId(`local-model-${image.packId}-more`)).not.toBeNull();
        expect(screen.getTextContent()).toContain(used(image.manifest.files.reduce((sum, file) => sum + file.sizeBytes, 0)));
    });

    it('shows the Installed shelf and zero model storage after the selected Machine returns an empty inventory', async () => {
        const { serverId } = await restore();
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const screen = await renderScreen(<LocalModelsSettingsView />);
        await settle();
        const storageTotal = t('localModels.installedUsed', { size: formatHappierDataBytes(0, { kind: 'storage' }) });
        expect(screen.findHostByTestId('local-models-installed-empty')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('localModels.installedEmptyTitle'));
        expect(screen.getTextContent()).toContain(t('localModels.installedTitle'));
        expect(screen.getTextContent()).toContain(storageTotal);
    });

    it.each([390, 1440])('shows the download size once at %i px after choosing a Machine', async width => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 844, scale: 2, fontScale: 1 });
        const { serverId } = await restore();
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        reply([status(BIREFNET_GENERAL_MODEL_PACK_ID)]);
        const screen = await renderScreen(<LocalModelsSettingsView />);
        await settle();

        const pack = getModelPackCatalogEntry(BIREFNET_GENERAL_MODEL_PACK_ID)!;
        const size = formatHappierDataBytes(pack.sizeBytes!, { kind: 'storage' });
        expect(screen.findHostByTestId(`local-model-${pack.packId}-download`)).not.toBeNull();
        expect(screen.getTextContent().split(size)).toHaveLength(2);
    });

    it('names a pack’s use and size before its licence on a phone', async () => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 2, fontScale: 1 });
        await restore();
        const screen = await renderScreen(<LocalModelsSettingsView />);
        await settle();

        const pack = getModelPackCatalogEntry(BIREFNET_GENERAL_MODEL_PACK_ID)!;
        const facts = String(screen.findAllByTestId(`local-model-${pack.packId}`)
            .find(node => 'subtitle' in node.props)?.props.subtitle).split(' · ');
        expect(facts.slice(1)).toEqual([formatHappierDataBytes(pack.sizeBytes!, { kind: 'storage' }), pack.license!.title]);
    });

    it('explains device and Machine ownership when the phone target picker opens', async () => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 2, fontScale: 1 });
        const { serverId } = await restore();
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const screen = await renderScreen(<LocalModelsSettingsView />);
        await settle();
        await screen.pressByTestIdAsync('local-models-target.chip');
        await vi.waitFor(() => {
            expect(screen.findHostByTestId('local-models-target.picker-list')).not.toBeNull();
            expect(screen.findHostByTestId('local-models-target-owner-note')).not.toBeNull();
        });
    });

    it('keeps the selected Home’s observed total when the Machine goes offline without reading another inventory', async () => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 2, fontScale: 1 });
        const scope = await restore();
        const peerUrl = 'https://local-models-chooser-peer.test';
        const peerAccountId = 'local-models-chooser-peer';
        const peerMachineName = 'Unobserved workstation';
        const peerMachine = createMachineFixture({ id: 'machine-b', activeAt: Date.now(),
            metadata: createMachineMetadataFixture({ displayName: peerMachineName }) });
        const peerServerId = await account.addHome({ name: 'Another Home', serverUrl: peerUrl, accountId: peerAccountId,
            serverIdentityId: 'srv_local_models_chooser_peer', active: false, machines: [peerMachine],
            features: createRootLayoutFeaturesResponse({ features: { voice: { enabled: true } } }),
        });
        account.home.answer(peerServerId, '/v1/machines/machine-b', { body: {
            machine: createPlainMachineRowFixture({ id: peerMachine.id, accountId: peerAccountId, machine: peerMachine }),
        } });
        await account.selectMachine(scope.serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const pack = getModelPackCatalogEntry(BIREFNET_LITE_MODEL_PACK_ID)!;
        if (!('manifest' in pack)) throw new Error('Expected the pinned model manifest');
        reply([status(pack.packId, { installState: 'installed', version: pack.manifest.version })]);
        const screen = await renderScreen(<LocalModelsSettingsView />);
        await settle();
        const bytes = pack.manifest.files.reduce((sum, file) => sum + file.sizeBytes, 0);
        const total = t('localModels.installedUsed', { size: formatHappierDataBytes(bytes, { kind: 'storage' }) });
        const rows = () => {
            const options = screen.tree.root.findAll(node => typeof node.type === 'string'
                && node.props.testID === 'local-models-target.picker-option:machine-b');
            expect(options).toHaveLength(2);
            const text = (option: typeof options[number], value: string) => option.findAll(node =>
                typeof node.props.children === 'string' && node.props.children.includes(value)).length > 0;
            const peer = options.find(option => text(option, peerMachineName));
            const selected = options.find(option => text(option, 'Rendering Studio'));
            expect(peer).toBeDefined();
            expect(selected).toBeDefined();
            expect(selected && text(selected, total)).toBe(true);
            expect(peer && text(peer, total)).toBe(false);
        };
        await screen.pressByTestIdAsync('local-models-target.chip');
        await act(async () => { reportPopoverContentLayout(screen.tree, { width: 320, height: 400 }); });
        await vi.waitFor(() => expect(screen.findHostByTestId('local-models-target.picker-list')).not.toBeNull());
        rows();

        await act(async () => recordMachineRequestFailed({ serverId: scope.serverId, accountId: scope.accountId, machineId: 'machine-b' }));
        await settle();
        expect(screen.findHostByTestId('local-models-offline')).not.toBeNull();
        rows();
        expect(catalogReads().map(request => request.method)).toEqual(['machine-b:daemon.inference.models.status']);
    });

    it('downloads on the chosen Machine, shows its progress, and cancels that download', async () => {
        const { serverId } = await restore();
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const install = createDeferred<unknown>();
        reply([status(BIREFNET_GENERAL_MODEL_PACK_ID)], install.promise);
        const tree = await mount();

        const download = byTestId(tree, `local-model-${BIREFNET_GENERAL_MODEL_PACK_ID}-download`)[0]!;
        const pack = getModelPackCatalogEntry(BIREFNET_GENERAL_MODEL_PACK_ID)!;
        const { Modal } = await import('@/modal');
        const confirm = vi.spyOn(Modal, 'confirm');
        try {
            expect(download.props.title).toBe(t('localModels.download'));
            expect(download.props.accessibilityLabel).toContain(formatHappierDataBytes(pack.sizeBytes!, { kind: 'storage' }));
            await act(async () => {
                download.props.onPress();
                await vi.waitFor(() => expect(installSignals).toHaveLength(1));
            });
            expect(confirm).not.toHaveBeenCalled();
            expect(requests.filter(request => request.method.endsWith('.install')).map(request => request.method))
                .toEqual(['machine-b:daemon.inference.models.install']);
            const cancel = byTestId(tree, `local-model-${BIREFNET_GENERAL_MODEL_PACK_ID}-cancel`)[0]!;
            await act(async () => { cancel.props.onPress(); });
            await settle();
            expect(installSignals[0]!.aborted).toBe(true);
            install.resolve(DaemonVoiceInferenceModelsInstallResponseSchema.parse({ ok: true,
                model: status(BIREFNET_GENERAL_MODEL_PACK_ID, { installState: 'installed' }) }));
            await settle();
        } finally {
            confirm.mockRestore();
        }
    });

    it('shows Downloading without install controls for a download started elsewhere', async () => {
        const { serverId } = await restore();
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const packId = BIREFNET_LITE_MODEL_PACK_ID;
        reply([status(packId, { installState: 'installing', progress: null })]);
        const tree = await mount();

        expect(byTestId(tree, `local-model-${packId}-cancel`)).toHaveLength(0);
        expect(byTestId(tree, `local-model-${packId}-download`)).toHaveLength(0);
        const row = byTestId(tree, `local-model-${packId}`)[0]!;
        expect(row.findAll(node => typeof node.type === 'string'
            && node.props.children === t('settingsVoice.local.models.state.downloading')).length).toBeGreaterThan(0);
    });

    it.each([
        { name: 'failed', installState: 'error', lastError: 'Download interrupted', action: 'common.discard' },
        { name: 'failed update', installState: 'installed', lastError: 'Download interrupted', action: 'common.remove' },
        { name: 'canceled', installState: 'error', lastError: DAEMON_VOICE_INFERENCE_INSTALL_CANCELLED_ERROR, action: 'common.discard' },
        { name: 'evicted', installState: 'installed', runtimeState: 'evicted', lastError: null, action: 'common.remove' },
    ] as const)('offers confirmed $action for a $name model on the chosen Machine', async ({
        name, action, ...modelStatus
    }) => {
        const { serverId } = await restore();
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const packId = BIREFNET_LITE_MODEL_PACK_ID;
        const model = status(packId, modelStatus);
        reply([model]);
        const read = respond;
        respond = async (request, context) => request.method.endsWith('.models.remove')
            ? { ok: true }
            : read(request, context);
        const screen = await renderScreen(<LocalModelsSettingsView />, { wrapper: ModalProvider });
        await settle();
        const rowName = formatModelPackDisplayName(getModelPackCatalogEntry(packId)!);

        const download = byTestId(screen.tree, `local-model-${packId}-download`);
        if (name === 'evicted') {
            expect(download).toHaveLength(0);
        } else {
            expect(download.some(node => node.props.accessibilityLabel?.includes(t('common.retry')))).toBe(true);
        }
        const removals = () => requests.filter(request => request.method.endsWith('.models.remove'));
        const openConfirmation = async () => {
            await screen.pressByTestIdAsync(`local-model-${packId}-more`);
            expect(screen.getTextContent()).toContain(t(action));
            await screen.pressByTestIdAsync('remove');
            await vi.waitFor(() => expect(screen.findHostByTestId('web-modal-confirm')).not.toBeNull());
            expect(dialogText(screen.tree)).toContain(t(action));
            expect(dialogText(screen.tree)).toContain(action === 'common.discard'
                ? t('settingsVoice.local.modelPackDownload.discardConfirmTitle')
                : t('localModels.removeConfirmTitle', { name: rowName }));
        };
        await openConfirmation();
        expect(removals()).toEqual([]);
        await screen.pressByTestIdAsync('web-modal-cancel');
        expect(removals()).toEqual([]);
        await openConfirmation();
        await screen.pressByTestIdAsync('web-modal-confirm');
        await vi.waitFor(() => expect(removals().map(({ method, params }) => ({ method, params }))).toEqual([
            { method: 'machine-b:daemon.inference.models.remove', params: expect.objectContaining({ packId }) },
        ]));
        await screen.unmount();
    });

    it('keeps Discard available on the same Machine after a failed discard', async () => {
        const { serverId } = await restore();
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const packId = BIREFNET_LITE_MODEL_PACK_ID;
        const unfinished = status(packId, { installState: 'error', lastError: 'Download interrupted' });
        reply([unfinished]);
        const read = respond;
        const refusal = 'Partial files could not be removed';
        let attempts = 0;
        respond = async (request, context) => {
            if (!request.method.endsWith('.models.remove')) return read(request, context);
            expect(request.method).toBe('machine-b:daemon.inference.models.remove');
            expect(request.params).toMatchObject({ packId });
            attempts++;
            return attempts === 1 ? { ok: false, errorCode: 'internal_error', error: refusal } : { ok: true };
        };
        const screen = await renderScreen(<LocalModelsSettingsView />, { wrapper: ModalProvider });
        await settle();
        const actions = `local-model-${packId}-more`;
        const discard = async () => {
            await screen.pressByTestIdAsync(actions);
            expect(screen.getTextContent()).toContain(t('common.discard'));
            await screen.pressByTestIdAsync('remove');
            await vi.waitFor(() => expect(screen.findHostByTestId('web-modal-confirm')).not.toBeNull());
            await screen.pressByTestIdAsync('web-modal-confirm');
        };
        await discard();
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(refusal));
        expect(screen.findHostByTestId(actions)).not.toBeNull();
        await discard();
        await vi.waitFor(() => expect(attempts).toBe(2));
        await screen.unmount();
    });

    it.each([
        { refusal: 'inference_install_failed', failed: 'localModels.downloadFailed', after: null },
        { refusal: 'voice_inference_internal_error', failed: 'localModels.downloadFailed', after: 'localModels.removeFailed' },
    ] as const)('says a failure in words where the Machine only reports $refusal', async ({ refusal, failed, after }) => {
        const { serverId } = await restore();
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const packId = BIREFNET_LITE_MODEL_PACK_ID;
        reply([status(packId, { installState: 'error', lastError: refusal })]);
        const read = respond;
        respond = async (request, context) => request.method.endsWith('.models.remove')
            ? { ok: false, errorCode: 'internal_error', error: refusal } : read(request, context);
        const screen = await renderScreen(<LocalModelsSettingsView />, { wrapper: ModalProvider });
        await settle();
        expect(screen.getTextContent()).toContain(t(failed));
        expect(screen.getTextContent()).not.toContain(refusal);
        if (after !== null) {
            await screen.pressByTestIdAsync(`local-model-${packId}-more`);
            await screen.pressByTestIdAsync('remove');
            await vi.waitFor(() => expect(screen.findHostByTestId('web-modal-confirm')).not.toBeNull());
            await screen.pressByTestIdAsync('web-modal-confirm');
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(t(after)));
            expect(screen.getTextContent()).not.toContain(refusal);
        }
        await screen.unmount();
    });

    it('retries a failed download on the same Machine from its accessible control', async () => {
        const { serverId } = await restore();
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const packId = BIREFNET_LITE_MODEL_PACK_ID;
        const failed = status(packId, { installState: 'error', lastError: 'Download interrupted' });
        let push: ((value: unknown) => Promise<void>) | undefined;
        respond = async (request, context) => {
            if (request.method.endsWith('.models.status') && context.continueRpc) {
                push = context.continueRpc;
                await push({ kind: 'snapshot', models: [failed] });
                await new Promise<void>(resolve => context.signal.addEventListener('abort', () => resolve(), { once: true }));
                return { ok: false, errorCode: 'cancelled' };
            }
            if (request.method.endsWith('.install')) {
                const model = status(packId, { installState: 'installed' });
                await push!({ kind: 'change', models: [model] });
                return DaemonVoiceInferenceModelsInstallResponseSchema.parse({ ok: true, model });
            }
            const result = answerVoiceModelCatalogRpcRequest(request, [failed]);
            if (result) return result;
            throw new Error(`Unexpected model RPC: ${request.method}`);
        };
        const tree = await mount();
        const retry = byTestId(tree, `local-model-${packId}-download`)[0]!;
        expect(retry.props.accessibilityLabel).toContain(t('common.retry'));

        const tasks = await import('@/utils/system/fireAndForget');
        const dispatch = vi.spyOn(tasks, 'fireAndForget');
        await act(async () => {
            retry.props.onPress();
            const install = dispatch.mock.calls.find(([, options]) => options?.tag === 'LocalModelItem.install')?.[0];
            if (!install) throw new Error('Expected the mounted shelf to retry the install');
            await install;
        });
        expect(requests.filter(request => request.method.endsWith('.install')).map(request => request.method))
            .toEqual(['machine-b:daemon.inference.models.install']);
        expect(byTestId(tree, `local-model-${packId}-more`).length).toBeGreaterThan(0);
        await act(async () => { tree.unmount(); });
    });

    it('shows pushed progress and the inverse controls after failed actions on the same Machine', async () => {
        const { serverId } = await restore();
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const packId = BIREFNET_LITE_MODEL_PACK_ID;
        const available = status(packId);
        const installed = status(packId, { installState: 'installed', updatedAtMs: 2 });
        const otherPack = status(BIREFNET_GENERAL_MODEL_PACK_ID);
        let push: ((value: unknown) => Promise<void>) | undefined;
        respond = async (request, context) => {
            if (request.method.endsWith('.models.status') && context.continueRpc) {
                push = context.continueRpc;
                await push({ kind: 'snapshot', models: [available, otherPack] });
                await new Promise<void>(resolve => context.signal.addEventListener('abort', () => resolve(), { once: true }));
                return { ok: false, errorCode: 'cancelled' };
            }
            if (/\.models\.(install|remove)$/.test(request.method)) throw new Error('Model action failed');
            throw new Error(`Unexpected model RPC: ${request.method}`);
        };
        const screen = await renderScreen(<LocalModelsSettingsView />, { wrapper: ModalProvider });
        await settle();
        const download = `local-model-${packId}-download`;
        const more = `local-model-${packId}-more`;
        const showInventory = async (...models: DaemonVoiceInferenceModelStatus[]) => {
            await act(async () => { await push!({ kind: 'change', models }); });
            await settle();
        };
        const retryIsVisible = () => byTestId(screen.tree, download)
            .some(node => node.props.accessibilityLabel?.includes(t('common.retry')));

        await screen.pressByTestIdAsync(download);
        await vi.waitFor(() => expect(retryIsVisible()).toBe(true));
        await showInventory({ ...otherPack, installState: 'installed', updatedAtMs: 1 });
        expect(retryIsVisible()).toBe(true);

        await showInventory(status(packId, { installState: 'installing', updatedAtMs: 1,
            progress: { phase: 'downloading', progress: 0.35, bytesDownloaded: 35, totalBytes: 100, message: null } }));
        expect(screen.findHostByTestId(`local-model-${packId}-progress`)).not.toBeNull();
        expect(screen.findHostByTestId(download)).toBeNull();
        await showInventory(installed);
        expect(screen.findHostByTestId(more)).not.toBeNull();

        await screen.pressByTestIdAsync(more);
        await screen.pressByTestIdAsync('remove');
        await vi.waitFor(() => expect(screen.findHostByTestId('web-modal-confirm')).not.toBeNull());
        await screen.pressByTestIdAsync('web-modal-confirm');
        await settle();
        await showInventory({ ...available, updatedAtMs: 3 });
        expect(screen.findHostByTestId(download)).not.toBeNull();
        expect(retryIsVisible()).toBe(false);
        expect(requests.filter(request => /\.models\.(install|remove)$/.test(request.method)).map(request => request.method))
            .toEqual(['machine-b:daemon.inference.models.install', 'machine-b:daemon.inference.models.remove']);
        expect(catalogReads()).toHaveLength(1);
        await screen.unmount();
    });

    it('shows a completed download from the Machine response without rereading the catalog', async () => {
        const { serverId } = await restore();
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const packId = BIREFNET_GENERAL_MODEL_PACK_ID;
        reply([status(packId)], Promise.resolve(DaemonVoiceInferenceModelsInstallResponseSchema.parse({
            ok: true, model: status(packId, { installState: 'installed' }),
        })));
        const tree = await mount();

        const tasks = await import('@/utils/system/fireAndForget');
        const dispatch = vi.spyOn(tasks, 'fireAndForget');
        await act(async () => {
            byTestId(tree, `local-model-${packId}-download`)[0]!.props.onPress();
            const install = dispatch.mock.calls.find(([, options]) => options?.tag === 'LocalModelItem.install')?.[0];
            if (!install) throw new Error('Expected the mounted shelf to start the install');
            await install;
        });

        expect(catalogReads().map(request => request.method)).toEqual(['machine-b:daemon.inference.models.status']);
        expect(byTestId(tree, `local-model-${packId}-more`).length).toBeGreaterThan(0);
        expect(byTestId(tree, `local-model-${packId}-download`)).toEqual([]);
    });

    it('admits a Local Models Settings Action for a Machine other than the Voice execution Machine', async () => {
        const { serverId, accountId } = await restore();
        const packId = BIREFNET_GENERAL_MODEL_PACK_ID;
        reply([status(packId)], Promise.resolve(DaemonVoiceInferenceModelsInstallResponseSchema.parse({
            ok: true, model: status(packId, { installState: 'installed' }),
        })));
        const { Modal } = await import('@/modal');
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const execute = createFrontDoorActionExecute();

        await expect(execute.confirmed('settings.invoke', {
            anchor: 'localModels.installModel',
            input: { kind: 'model_pack', packId, machineId: 'machine-b' },
        }, { surface: 'ui', serverId, expectedAccountId: accountId })).resolves.toMatchObject({
            ok: true, result: { status: 'completed', value: { packId } },
        });
        expect(requests.filter(request => request.method.endsWith('.install')).map(request => request.method))
            .toEqual(['machine-b:daemon.inference.models.install']);
        expect(confirm).not.toHaveBeenCalled();
        expect(storage.getState().settings.voice.executionMachine).toEqual({ mode: 'fixed', machineId: 'machine-a' });
    });

    it('says once when the Machine’s models cannot be read and retries the same batched read', async () => {
        const { serverId } = await restore();
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        respond = async () => { throw new Error('daemon did not answer'); };
        const tree = await mount();
        expect(byTestId(tree, 'local-models-read-failure').length).toBeGreaterThan(0);

        reply([status(BIREFNET_LITE_MODEL_PACK_ID, { installState: 'installed' })]);
        await act(async () => { byTestId(tree, 'local-models-retry')[0]!.props.onPress(); });
        await settle();
        expect(byTestId(tree, 'local-models-read-failure')).toEqual([]);
        expect(byTestId(tree, `local-model-${BIREFNET_LITE_MODEL_PACK_ID}-more`).length).toBeGreaterThan(0);
        expect(catalogReads().map(request => request.method)).toEqual([
            'machine-b:daemon.inference.models.status', 'machine-b:daemon.inference.models.status',
        ]);
    });

    it('reads the Machine inventory once per visible demand after access was denied', async () => {
        const { serverId } = await restore({ online: true }, false);
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const packId = BIREFNET_LITE_MODEL_PACK_ID;
        const access = createDeferred<typeof withdrawnModelAccess>();
        respond = async (_request, context) => {
            await context.continueRpc?.({ kind: 'snapshot', models: [status(packId)] });
            return await access.promise;
        };

        const first = await mount();
        expect(byTestId(first, `local-model-${packId}-download`).length).toBeGreaterThan(0);
        await act(async () => { access.resolve(withdrawnModelAccess); });
        await settle();
        const expectDenied = (tree: ReactTestRenderer) => {
            expect(byTestId(tree, 'local-models-read-failure')[0]?.props.title).toBe(t('errors.permissionDenied'));
            expect(byTestId(tree, 'local-models-retry')).toHaveLength(0);
            expect(byTestId(tree, `local-model-${packId}-download`)).toHaveLength(0);
        };
        expectDenied(first);
        expect(catalogReads()).toHaveLength(1);
        await act(async () => { first.unmount(); });
        respond = async () => withdrawnModelAccess;
        await settle();
        expect(catalogReads()).toHaveLength(1);

        const reopened = await mount();
        expectDenied(reopened);
        expect(catalogReads()).toHaveLength(2);
        const concurrent = await mount();
        expectDenied(concurrent);
        expect(catalogReads()).toHaveLength(2);
        await act(async () => { reopened.unmount(); concurrent.unmount(); });

        const recovered = createDeferred<void>();
        respond = async (_request, context) => {
            await recovered.promise;
            await context.continueRpc?.({ kind: 'snapshot', models: [status(packId)] });
            await new Promise<void>(resolve => context.signal.addEventListener('abort', () => resolve(), { once: true }));
            return { ok: false, errorCode: 'cancelled' };
        };
        const online = await mount();
        expectDenied(online);
        expect(catalogReads()).toHaveLength(3);
        await act(async () => { recovered.resolve(); });
        await settle();
        expect(byTestId(online, 'local-models-read-failure')).toHaveLength(0);
        expect(byTestId(online, `local-model-${packId}-download`).length).toBeGreaterThan(0);
        expect(catalogReads().map(request => request.method)).toEqual([
            'machine-b:daemon.inference.models.status',
            'machine-b:daemon.inference.models.status',
            'machine-b:daemon.inference.models.status',
        ]);
    });

    it('offers target recovery when a Machine is already offline on first open', async () => {
        const { serverId } = await restore({ online: false });
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const tree = await mount();

        expect(byTestId(tree, 'local-models-offline').length).toBeGreaterThan(0);
        expect(byTestId(tree, 'local-models-choose-another').length).toBeGreaterThan(0);
        expect(byTestId(tree, 'local-models-installed-empty')).toHaveLength(0);
        expect(byTestId(tree, 'local-models-offline')[0]?.props.subtitle).toBeUndefined();
        // Nothing was read before it went away: the published catalog still lists, with nothing to press.
        expect(byTestId(tree, `local-model-${BIREFNET_LITE_MODEL_PACK_ID}`).length).toBeGreaterThan(0);
        expect(byTestId(tree, `local-model-${BIREFNET_LITE_MODEL_PACK_ID}-more`)).toEqual([]);
        expect(catalogReads()).toEqual([]);
    });

    it('uses the selected Home and Account when two Homes list the same Machine id', async () => {
        await restore();
        const peerUrl = 'https://local-models-peer.test';
        const remoteAccountId = 'local-models-peer';
        const peerServerId = await account.addHome({ name: 'Local models peer', serverUrl: peerUrl,
            accountId: remoteAccountId, serverIdentityId: 'srv_local_models_peer', active: false,
            machines: [createMachineFixture({ id: 'machine-b', activeAt: Date.now() })],
            features: createRootLayoutFeaturesResponse({ features: { voice: { enabled: true } } }),
        });
        account.home.answer(peerServerId, '/v1/machines/machine-b', { body: {
            machine: createPlainMachineRowFixture({ id: 'machine-b', accountId: remoteAccountId }),
        } });
        account.home.answer(peerServerId, '/v2/account/settings', { body: {
            version: 1, content: { t: 'plain', v: storage.getState().settings },
        } });
        await account.selectMachine(peerServerId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const packId = BIREFNET_LITE_MODEL_PACK_ID;
        const downloadPackId = BIREFNET_GENERAL_MODEL_PACK_ID;
        const reads: (string | undefined)[] = [];
        const installs: (string | undefined)[] = [];
        respond = async (request, context) => {
            if (request.method.endsWith('.models.status')) {
                if (readStatusWait(request.params)) return await new Promise((_resolve, reject) => {
                    context.signal.addEventListener('abort', () => reject(context.signal.reason), { once: true });
                });
                reads.push(context.serverUrl);
            }
            if (request.method.endsWith('.install')) {
                installs.push(context.serverUrl);
                return DaemonVoiceInferenceModelsInstallResponseSchema.parse({ ok: true,
                    model: status(downloadPackId, { installState: 'installed' }) });
            }
            return answerVoiceModelCatalogRpcRequest(request, [status(downloadPackId), status(packId, {
                installState: context.serverUrl?.startsWith(peerUrl) ? 'installed' : 'not_installed',
            })]) ?? { ok: false };
        };
        const tree = await mount();

        await vi.waitFor(() => {
            expect(reads.map(url => url && new URL(url).origin)).toEqual([peerUrl]);
            expect(byTestId(tree, `local-model-${packId}-more`).length).toBeGreaterThan(0);
        });
        const tasks = await import('@/utils/system/fireAndForget');
        const dispatch = vi.spyOn(tasks, 'fireAndForget');
        await act(async () => {
            byTestId(tree, `local-model-${downloadPackId}-download`)[0]!.props.onPress();
            const install = dispatch.mock.calls.find(([, options]) => options?.tag === 'LocalModelItem.install')?.[0];
            if (!install) throw new Error('Expected the mounted shelf to start the install');
            await install;
        });
        expect(installs.map(url => url && new URL(url).origin)).toEqual([peerUrl]);
        expect(storage.getState().settings.voice.executionMachine).toEqual({ mode: 'fixed', machineId: 'machine-a' });
    });

    it('receives successive peer changes on the Machine inventory stream opened with the shelf', async () => {
        const { serverId } = await restore();
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const packId = BIREFNET_LITE_MODEL_PACK_ID;
        reply([status(packId)]);
        const initialRead = respond;
        let push: ((value: unknown) => Promise<void>) | undefined;
        let streamSignal: AbortSignal | undefined;
        respond = async (request, context) => {
            if (!request.method.endsWith('.models.status') || !context.continueRpc) return initialRead(request, context);
            push = context.continueRpc;
            streamSignal = context.signal;
            await push({ kind: 'snapshot', models: [status(packId)] });
            await new Promise<void>(resolve => context.signal.addEventListener('abort', () => resolve(), { once: true }));
            return { ok: false, errorCode: 'cancelled' };
        };
        const tree = await mount();
        expect(byTestId(tree, `local-model-${packId}-download`).length).toBeGreaterThan(0);
        expect(push).toBeDefined();

        await act(async () => { await push!({ kind: 'change', models: [status(packId, { installState: 'installed' })] }); });
        await settle();
        expect(byTestId(tree, `local-model-${packId}-more`).length).toBeGreaterThan(0);
        expect(byTestId(tree, `local-model-${packId}-download`)).toEqual([]);
        await act(async () => { await push!({ kind: 'change', models: [status(packId)] }); });
        await settle();
        expect(byTestId(tree, `local-model-${packId}-download`).length).toBeGreaterThan(0);
        expect(requests.filter(request => request.method.endsWith('.models.status'))).toHaveLength(1);
        await act(async () => { tree.unmount(); });
        expect(streamSignal?.aborted).toBe(true);
    });

    it('shows that the selected Machine denied access when Home withdraws the inventory stream', async () => {
        const { serverId } = await restore();
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const packId = BIREFNET_LITE_MODEL_PACK_ID;
        const access = createDeferred<typeof withdrawnModelAccess>();
        respond = async (_request, context) => {
            await context.continueRpc?.({ kind: 'snapshot', models: [status(packId)] });
            return await access.promise;
        };
        const tree = await mount();
        expect(byTestId(tree, `local-model-${packId}-download`).length).toBeGreaterThan(0);
        await act(async () => { access.resolve(withdrawnModelAccess); });
        await settle();

        expect(byTestId(tree, 'local-models-read-failure')[0]?.props.title).toBe(t('errors.permissionDenied'));
        expect(byTestId(tree, 'local-models-retry')).toHaveLength(0);
        expect(byTestId(tree, `local-model-${packId}-download`)).toHaveLength(0);
        expect(catalogReads()).toHaveLength(1);
    });

    it.each(['finite', 'stream'] as const)('keeps an away Machine’s last-known rows from %s inventory, withdraws every operation and offers another Machine', async (inventory) => {
        const scope = await restore();
        await account.selectMachine(scope.serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        reply([status(BIREFNET_LITE_MODEL_PACK_ID, { installState: 'installed' })]);
        const observedAt = Date.now();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(observedAt);
        let push: ((value: unknown) => Promise<void>) | undefined;
        if (inventory === 'stream') {
            const initialRead = respond;
            respond = async (request, context) => {
                if (!request.method.endsWith('.models.status') || !context.continueRpc) return initialRead(request, context);
                push = context.continueRpc;
                await push({ kind: 'snapshot', models: [status(BIREFNET_LITE_MODEL_PACK_ID, { installState: 'installed' })] });
                await new Promise<void>(resolve => context.signal.addEventListener('abort', () => resolve(), { once: true }));
                return { ok: false, errorCode: 'cancelled' };
            };
        }
        const tree = await mount();
        expect(byTestId(tree, `local-model-${BIREFNET_LITE_MODEL_PACK_ID}-more`).length).toBeGreaterThan(0);
        const reads = catalogReads().length;

        clock.mockReturnValue(observedAt + 5 * 60 * 1000);
        if (inventory === 'stream') {
            expect(push).toBeDefined();
            await act(async () => { await push!({ kind: 'change', models: [status(BIREFNET_LITE_MODEL_PACK_ID, { installState: 'installed', runtimeState: 'ready' })] }); });
            await settle();
        }
        // The reachability owner's own record of a request the Machine did not answer.
        await act(async () => recordMachineRequestFailed({ serverId: scope.serverId, accountId: scope.accountId, machineId: 'machine-b' }));
        await settle();

        expect(byTestId(tree, 'local-models-offline')[0]?.props.subtitle).toContain(formatAsOfTime(observedAt));
        expect(byTestId(tree, 'local-models-choose-another').length).toBeGreaterThan(0);
        expect(byTestId(tree, `local-model-${BIREFNET_LITE_MODEL_PACK_ID}`).length).toBeGreaterThan(0);
        expect(byTestId(tree, `local-model-${BIREFNET_LITE_MODEL_PACK_ID}-more`)).toEqual([]);
        expect(catalogReads()).toHaveLength(reads);
    });
});
