import * as React from 'react';
import { act, type ReactTestRenderer } from 'react-test-renderer';
import { Dimensions } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import {
    BIREFNET_GENERAL_MODEL_PACK_ID,
    BIREFNET_LITE_MODEL_PACK_ID,
    getModelPackCatalogEntry,
} from '@happier-dev/protocol/modelPacks/catalog';
import {
    DaemonVoiceInferenceModelStatusSchema,
    DaemonVoiceInferenceModelsInstallResponseSchema,
    DaemonVoiceInferenceModelsStatusRequestSchema,
    type DaemonVoiceInferenceModelStatus,
} from '@happier-dev/protocol/daemon/voiceInference';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { formatHappierDataBytes } from '@happier-dev/plugin-ui/presentation';
import { createDeferred, flushHookEffects, renderScreen } from '@/dev/testkit';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { answerVoiceModelCatalogRpcRequest } from '@/dev/testkit/harness/voiceModelCatalogRpcBoundary';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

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

async function restore(machineB: Readonly<{ online: boolean }> = { online: true }) {
    const scope = await account.restore({
        serverIdentityId,
        settings: { experiments: true, featureToggles: { 'voice.daemonInference': true },
            voice: { executionMachine: { mode: 'fixed', machineId: 'machine-a' } } },
        machines: [
            createMachineFixture({ id: 'machine-a', activeAt: Date.now() }),
            createMachineFixture({ id: 'machine-b', active: machineB.online, activeAt: machineB.online ? Date.now() : 1 }),
        ],
        features: createRootLayoutFeaturesResponse({ features: { voice: { enabled: true } } }),
    });
    for (const machineId of ['machine-a', 'machine-b']) {
        const machine = createPlainMachineRowFixture({ id: machineId, accountId: scope.accountId });
        account.home.answer(scope.serverId, `/v1/machines/${machineId}`, { body: { machine } });
    }
    return scope;
}

const byTestId = (tree: ReactTestRenderer, testID: string) => tree.root.findAll(node => node.props.testID === testID);
async function mount() {
    const { tree } = await renderScreen(<LocalModelsSettingsView />);
    await settle();
    return tree;
}

describe('LocalModelsSettingsView', () => {
    beforeEach(() => { requests.length = 0; installSignals.length = 0; reply([]); });
    afterEach(async () => { clearMachineRequestReachabilityForTest(); await account.reset(); vi.restoreAllMocks(); });

    it('shows the Available catalog before a Machine is chosen, asks once through the target chip, and reads nothing', async () => {
        await restore();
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
        expect(byTestId(tree, `local-model-${BIREFNET_GENERAL_MODEL_PACK_ID}-download`).length).toBeGreaterThan(0);
        expect(storage.getState().settings.voice.executionMachine).toEqual({ mode: 'fixed', machineId: 'machine-a' });
    });

    it('shows zero model storage only after the selected Machine returns an empty inventory', async () => {
        const { serverId } = await restore();
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const tree = await mount();
        const storageTotal = t('localModels.installedUsed', { size: formatHappierDataBytes(0, { kind: 'storage' }) });
        expect(tree.root.findAll(node => typeof node.type === 'string' && node.props.children === storageTotal).length)
            .toBeGreaterThan(0);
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

    it('downloads on the chosen Machine, shows its progress, and cancels that download', async () => {
        const { serverId } = await restore();
        await account.selectMachine(serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
        const install = createDeferred<unknown>();
        reply([status(BIREFNET_GENERAL_MODEL_PACK_ID)], install.promise);
        const tree = await mount();

        const download = byTestId(tree, `local-model-${BIREFNET_GENERAL_MODEL_PACK_ID}-download`)[0]!;
        await act(async () => {
            download.props.onPress();
            await vi.waitFor(() => expect(installSignals).toHaveLength(1));
        });
        expect(requests.filter(request => request.method.endsWith('.install')).map(request => request.method))
            .toEqual(['machine-b:daemon.inference.models.install']);
        const cancel = byTestId(tree, `local-model-${BIREFNET_GENERAL_MODEL_PACK_ID}-cancel`)[0]!;
        await act(async () => { cancel.props.onPress(); });
        await settle();
        expect(installSignals[0]!.aborted).toBe(true);
        install.resolve(DaemonVoiceInferenceModelsInstallResponseSchema.parse({ ok: true,
            model: status(BIREFNET_GENERAL_MODEL_PACK_ID, { installState: 'installed' }) }));
        await settle();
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
