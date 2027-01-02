import * as React from 'react';
import { act, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { listModelPackCatalogEntries } from '@happier-dev/protocol/modelPacks/catalog';
import {
    DaemonVoiceInferenceModelStatusSchema, DaemonVoiceInferenceModelsListResponseSchema,
    DaemonVoiceInferenceModelsStatusResponseSchema, DaemonVoiceInferenceModelsInstallResponseSchema,
    DaemonVoiceInferenceModelsRemoveResponseSchema, DaemonVoiceInferenceModelsInstallRequestSchema,
    DaemonVoiceInferenceModelsStatusRequestSchema,
    DaemonVoiceInferenceModelLicenseAcceptResponseSchema,
    DaemonVoiceInferenceModelLicenseAcceptRequestSchema, type DaemonVoiceInferenceModelStatus,
} from '@happier-dev/protocol/daemon/voiceInference';
import { createDeferred, flushHookEffects, renderScreen, waitForTestEvent } from '@/dev/testkit';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { answerVoiceModelCatalogRpcRequest, isVoiceModelCatalogDiscoveryRequest } from '@/dev/testkit/harness/voiceModelCatalogRpcBoundary';
import { createMachineFixture, createPlainMachineRowFixture, createReadyMachineAgentInventoryFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { CurrentUiContextSnapshotV1Schema } from '@happier-dev/protocol/plugins/ui';
import type { CapabilityDetectResult } from '@happier-dev/protocol/capabilities';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { VoiceSettingsPipeline } from '../../projectVoiceSettingsPipeline';

vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
const nativeAlert = vi.hoisted(() => vi.fn<(typeof import('react-native'))['Alert']['alert']>());
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock(
    { platformOS: 'ios' }, { Alert: { alert: nativeAlert } },
));
const account = createProviderSettingsAccountHarness();
let respond: Parameters<typeof installSessionActionRpcBoundary>[0];
const observedSignals: AbortSignal[] = [];
const requests = installSessionActionRpcBoundary((request, context) => {
    if (request.method.endsWith('.install')) observedSignals.push(context.signal);
    return respond(request, context);
});
const { useDaemonVoiceModelCatalogState } = await import('./useDaemonVoiceModelCatalogState');
const { useVoiceSettingsReadinessInputs } = await import('../../useVoiceSettingsReadinessInputs');
const { buildModelCatalogRows } = await import('./buildModelCatalogRows');
const { storage } = await import('@/sync/domains/state/storage');
const { settingsParse } = await import('@/sync/domains/settings/settings');
const { normalizeVoiceSettingsLocalDelta } = await import('@/sync/domains/settings/voiceSettingsPersistence');
const { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { publishMachineContributionRegistryProjectionInvalidation } = await import('@/sync/ops/machineContributionRegistryProjectionRevision');
const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const { AuthProvider } = await import('@/auth/context/AuthContext');
// Load the declaration's operation leaf before the timed confirmation flow.
await import('../../voiceSettingsOperationInvoker');
const STT_PACK = listModelPackCatalogEntries('stt_sherpa')[0]!.packId;
const EXTERNAL_PACK = 'acme.speech/english-small';

function chooseNativeConfirmation(accepted: boolean) {
    const buttons = nativeAlert.mock.calls.at(-1)?.[2];
    const button = buttons?.find(candidate => accepted ? candidate.style !== 'cancel' : candidate.style === 'cancel');
    if (!button?.onPress) throw new Error('Expected an actual native confirmation button');
    button.onPress();
}

function status(packId = STT_PACK, overrides: Partial<DaemonVoiceInferenceModelStatus> = {}) {
    const entry = listModelPackCatalogEntries().find(candidate => candidate.packId === packId);
    return DaemonVoiceInferenceModelStatusSchema.parse({
        packId, pluginIdentity: null, kind: entry?.kind ?? 'stt_sherpa', ...(entry ? { task: entry.task } : {}), model: entry?.model ?? packId,
        version: null, executionSupport: ['daemon'], runtimeFamily: entry?.runtimeFamily ?? null,
        runtimeSupported: true, installState: 'not_installed', progress: null, lastError: null, updatedAtMs: 0, ...overrides,
    });
}
const modelList = (models: readonly DaemonVoiceInferenceModelStatus[]) => DaemonVoiceInferenceModelsListResponseSchema.parse({ ok: true, models });
const modelStatus = (models: readonly DaemonVoiceInferenceModelStatus[]) => DaemonVoiceInferenceModelsStatusResponseSchema.parse({ ok: true, models });
const installed = () => DaemonVoiceInferenceModelsInstallResponseSchema.parse({ ok: true, model: status(STT_PACK, { installState: 'installed' }) });
const isCatalogDiscovery = isVoiceModelCatalogDiscoveryRequest;
const isPackStatus = (request: Readonly<{ method: string; params?: unknown }>) =>
    request.method.endsWith('.models.status') && !isCatalogDiscovery(request);
const listingRequests = () => requests.filter(request => isCatalogDiscovery(request));
const catalogReads = () => requests.filter(request => /\.models\.(list|status)$/.test(request.method));
const mutations = () => requests.filter(request => /\.(install|remove|license\.accept)$/.test(request.method));
const settle = () => flushHookEffects({ cycles: 20, turns: 5 });

function catalogReply(models: readonly DaemonVoiceInferenceModelStatus[] = [status()]) {
    respond = request => {
        const catalog = answerVoiceModelCatalogRpcRequest(request, models);
        if (catalog) return catalog;
        if (request.method.endsWith('.install')) {
            const { packId } = DaemonVoiceInferenceModelsInstallRequestSchema.parse(request.params);
            return DaemonVoiceInferenceModelsInstallResponseSchema.parse({ ok: true, model: status(packId, { installState: 'installed' }) });
        }
        if (request.method.endsWith('.remove')) return DaemonVoiceInferenceModelsRemoveResponseSchema.parse({ ok: true });
        if (request.method.endsWith('.license.accept')) return DaemonVoiceInferenceModelLicenseAcceptResponseSchema.parse({ ok: true, model: status(EXTERNAL_PACK) });
        throw new Error(`Unexpected model RPC: ${request.method}`);
    };
}
function setMachine(machineId: string) {
    const current = storage.getState().settings;
    storage.setState({ settings: settingsParse({ ...current,
        ...normalizeVoiceSettingsLocalDelta({ voice: { ...current.voice,
            executionMachine: { mode: 'fixed', machineId } } }, current) }) });
}
function externalStatus(materialization = false) {
    return status(EXTERNAL_PACK, { pluginIdentity: { pluginId: 'acme.speech', packId: 'english-small' },
        runtimeFamily: 'sherpa_zipformer_streaming', licenseReview: {
            pluginId: 'acme.speech', packId: 'english-small', pluginVersion: '1.2.3', packVersion: '2026.7.0',
            licenseId: 'acme-model-license-v1', licenseTitle: 'Acme model license', licenseText: 'Review these exact model terms.',
            licenseSourceUrl: 'https://example.test/licenses/acme-v1', licenseTextDigest: `sha256:${'a'.repeat(64)}`,
            artifactBinding: materialization
                ? { kind: 'materialization', sourceCustody: { kind: 'development', registeredRootId: 'voice-model-test-root' } }
                : { kind: 'sourceIntegrity', integrity: `sha256:${'b'.repeat(64)}` },
            accepted: false,
        } });
}
function TestHarness(props: Readonly<{
    enabled?: boolean; refreshKey?: string; suspendAfterHook?: Promise<never>;
    target?: NonNullable<Parameters<typeof useDaemonVoiceModelCatalogState>[0]>['target'];
}>) {
    const owner = useDaemonVoiceModelCatalogState({ enabled: props.enabled, refreshKey: props.refreshKey, target: props.target });
    if (props.suspendAfterHook) throw props.suspendAfterHook;
    const rows = buildModelCatalogRows({ statuses: owner.state.statuses, selectedSttPackId: null, selectedTtsPackId: null });
    const current = owner.state.statuses.find(candidate => candidate.packId === STT_PACK);
    return React.createElement('State', {
        ...owner.state, catalogState: owner.state, installState: current?.installState ?? null, count: owner.state.statuses.length,
        canonicalCanInstall: rows.stt.find(row => row.packId === STT_PACK)?.canInstall ?? false,
        externalVisible: rows.stt.some(row => row.packId === EXTERNAL_PACK),
        install: owner.install, remove: owner.remove, refresh: owner.refresh, cancel: owner.cancel,
    });
}
function ReadinessHarness(props: Readonly<{ purpose: 'conversation' | 'dictation'; probeMachine: boolean }>) {
    const voice = storage(state => state.settings.voice);
    const inputs = useVoiceSettingsReadinessInputs(voice, props);
    return React.createElement('Readiness', {
        purpose: props.purpose, ...inputs.localAvailability.daemon,
        catalogState: inputs.daemonModelCatalog.state,
    });
}
const state = (tree: ReactTestRenderer) => tree.root.findByType('State').props;
async function mount(props: React.ComponentProps<typeof TestHarness> = {}) {
    const { tree } = await renderScreen(<TestHarness {...props} />);
    await settle();
    return tree;
}
async function start(tree: ReactTestRenderer, operation: 'install' | 'remove' = 'install', packId = STT_PACK) {
    let action!: Promise<void>;
    await act(async () => { action = state(tree)[operation](packId); });
    await settle();
    return { action };
}

describe('useDaemonVoiceModelCatalogState', () => {
    async function restoreReadinessAccount(settingsOverride: Readonly<Record<string, unknown>> = {}) {
        const scope = await account.restore({
            settings: { experiments: true, featureToggles: { 'voice.agent': true, 'execution.runs': true, 'voice.daemonInference': true },
                actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.invoke': ['ui'] } },
                voice: { executionMachine: { mode: 'fixed', machineId: 'machine-a' } }, ...settingsOverride },
            machines: ['machine-a', 'machine-b'].map(id => createMachineFixture({ id, activeAt: Date.now() })),
            features: createRootLayoutFeaturesResponse({ features: {
                voice: { enabled: true },
                machines: { enabled: true, liveStream: { ...createRootLayoutFeaturesResponse().features.machines.liveStream, enabled: true, serverRouted: { enabled: true } } },
            }, capabilities: { machines: { ...createRootLayoutFeaturesResponse().capabilities.machines, liveStream: { serverRouted: { disabledReason: null, caps: {
                maxBitrateBps: 64_000, maxFramesPerSecond: 50, maxFrameBytes: 16_000, maxDurationMs: 60_000,
                maxTotalBytes: 1_000_000, maxConcurrentStreamsPerAccount: 2, maxConcurrentStreamsPerSocket: 1,
                maxConcurrentStreamsPerMachine: 1,
            } } } } } }),
        });
        for (const machineId of ['machine-a', 'machine-b']) {
            const machine = createPlainMachineRowFixture({ id: machineId, accountId: scope.accountId });
            account.home.answer(scope.serverId, `/v1/machines/${machineId}`, { body: { machine } });
            account.home.answer(scope.serverId, `/v1/machines/${machineId}/access`, { body: { machineId,
                custodian: machine.access!.custodian, access: machine.access, canManage: true,
                grants: [], ownDirectGrant: false, ownAccessSources: [] } });
        }
        return scope;
    }

    beforeEach(async () => {
        nativeAlert.mockReset();
        vi.useRealTimers();
        requests.length = 0;
        observedSignals.length = 0;
        catalogReply();
        await restoreReadinessAccount();
    });
    afterEach(async () => { vi.useRealTimers(); await account.reset(); vi.restoreAllMocks(); });

    it('opens the catalog with one batched status read that covers every local model task', async () => {
        const observedAt = Date.now();
        vi.spyOn(Date, 'now').mockReturnValue(observedAt);
        const visionPack = listModelPackCatalogEntries('transformers_onnx')[0]!.packId;
        catalogReply([status(STT_PACK), status(visionPack)]);
        const tree = await mount({ refreshKey: 'machine-a' });
        expect(catalogReads()).toHaveLength(1);
        expect(listingRequests()).toHaveLength(1);
        expect(state(tree).catalogState.statuses.map((model: DaemonVoiceInferenceModelStatus) => model.packId))
            .toEqual(expect.arrayContaining([STT_PACK, visionPack]));
        expect(state(tree).lastObservedAtMs).toBe(observedAt);
    });

    it('installs and removes on the shown Machine without moving the Voice execution Machine', async () => {
        const installedPack = listModelPackCatalogEntries('stt_sherpa')[1]!.packId;
        catalogReply([status(STT_PACK), status(installedPack, { installState: 'installed' })]);
        const reply = respond;
        respond = (request, context) => {
            const params = DaemonVoiceInferenceModelsStatusRequestSchema.safeParse(request.params);
            if (request.method.endsWith('.models.status') && params.success && params.data.waitForInstallChange?.length) {
                return new Promise((_, reject) => context.signal.addEventListener('abort', () => reject(context.signal.reason), { once: true }));
            }
            return reply(request, context);
        };
        const tree = await mount({ target: { machineId: 'machine-b', serverIdentityId: account.serverId! } });
        expect(listingRequests().map(request => request.method)).toEqual(['machine-b:daemon.inference.models.status']);
        await act(async () => { await state(tree).install(STT_PACK); });
        await settle();
        const { action } = await start(tree, 'remove', installedPack);
        chooseNativeConfirmation(true);
        await act(async () => { await action; });
        await settle();
        expect(state(tree).actionError).toBeNull();
        expect(mutations().map(request => request.method)).toEqual([
            'machine-b:daemon.inference.models.install', 'machine-b:daemon.inference.models.remove',
        ]);
        expect(storage.getState().settings.voice.executionMachine).toEqual({ mode: 'fixed', machineId: 'machine-a' });
    });

    it('follows inline Voice model use while presented and retires the stream when closed', async () => {
        const ready = status(STT_PACK, { installState: 'installed', inUse: false });
        let stream: {
            push: (update: unknown) => Promise<void>;
            signal: AbortSignal;
        } | undefined;
        respond = async (request, context) => {
            if (request.method.endsWith('.models.status') && context.continueRpc) {
                await context.continueRpc({ kind: 'snapshot', models: [ready] });
                stream = { push: context.continueRpc, signal: context.signal };
                await new Promise<void>(resolve => context.signal.addEventListener('abort', () => resolve(), { once: true }));
                return { ok: false, errorCode: 'cancelled' };
            }
            return answerVoiceModelCatalogRpcRequest(request, [ready]);
        };
        const screen = await renderScreen(<TestHarness refreshKey="machine-a" />);
        await settle();
        expect(stream).toBeDefined();
        const { push, signal } = stream!;
        const current = () => state(screen.tree).statuses.find((row: DaemonVoiceInferenceModelStatus) => row.packId === STT_PACK);
        expect(current()?.inUse).toBe(false);
        for (const inUse of [true, false]) {
            await act(async () => { await push({ kind: 'change', models: [{ ...ready, inUse }] }); });
            expect(current()?.inUse).toBe(inUse);
        }
        await screen.unmount();
        expect(signal.aborted).toBe(true);
    });

    it('keeps the root passive while closed, cancels its progress wait on close, and refreshes on reopen', async () => {
        const { RealtimeProvider } = await import('@/realtime/RealtimeProvider');
        const voice = settingsParse({ voice: { providerId: 'local_conversation',
            executionMachine: { mode: 'fixed', machineId: 'machine-a' },
            providers: { local_conversation: { schemaVersion: 1, config: {
                stt: { provider: 'local_neural', localNeural: { execution: 'daemon', assetId: STT_PACK } },
            } } },
        } }).voice;
        storage.setState({ settings: { ...storage.getState().settings, voice } });
        catalogReply([status(STT_PACK, { installState: 'installing' })]);
        const ordinaryResponse = respond;
        const wait = createDeferred<ReturnType<typeof modelStatus>>();
        const waitSignals: AbortSignal[] = [];
        respond = (request, context) => {
            if (request.method.endsWith(RPC_METHODS.DAEMON_INFERENCE_MODELS_STATUS)
                && request.params && typeof request.params === 'object' && 'waitForInstallChange' in request.params) {
                waitSignals.push(context.signal);
                return wait.promise;
            }
            return ordinaryResponse(request, context);
        };
        const content = (open: boolean) => <AuthProvider initialCredentials={{ token: 'token-1', secret: 'secret-1' }}>
            <RealtimeProvider>{open ? <TestHarness refreshKey="machine-a" /> : null}</RealtimeProvider>
        </AuthProvider>;
        const screen = await renderScreen(content(false));
        await settle();
        expect(requests).toHaveLength(0);
        vi.useFakeTimers();
        await screen.update(content(true));
        await settle();
        expect(state(screen.tree).installState).toBe('installing');
        const openedReads = requests.length;
        await act(async () => { await vi.advanceTimersByTimeAsync(300); });
        await settle();
        expect(requests).toHaveLength(openedReads);
        expect(waitSignals).toHaveLength(1);
        await screen.update(content(false));
        expect(waitSignals[0]?.aborted).toBe(true);
        wait.resolve(modelStatus([status(STT_PACK, { installState: 'installed' })]));
        const closedReads = requests.length;
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(requests).toHaveLength(closedReads);
        await act(async () => publishMachineContributionRegistryProjectionInvalidation({
            machineId: 'machine-a', serverId: storage.getState().settingsScope!.serverId,
        }, 'authority'));
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(requests).toHaveLength(closedReads);
        vi.useRealTimers();
        catalogReply([status(STT_PACK, { installState: 'installed', runtimeState: 'ready' })]);
        await screen.update(content(true));
        await settle();
        expect(state(screen.tree)).toMatchObject({ installState: 'installed', loading: false });
        expect(listingRequests().length).toBeGreaterThan(0);
        await screen.unmount();
    });

    it.each(['local_direct', 'local_conversation'])(
        'keeps Conversations, Dictation and Advanced on the same model-status input through %s failure and recovery', async (providerId) => {
        const ttsPack = listModelPackCatalogEntries('tts_sherpa')[0]!.packId;
        const selectedPacks = [STT_PACK, ttsPack];
        const voice = settingsParse({ voice: { providerId,
            executionMachine: { mode: 'fixed', machineId: 'machine-a' },
            dictation: { sttBinding: 'same_as_local' },
            providers: { [providerId]: { schemaVersion: 1, config: {
                stt: { provider: 'local_neural', localNeural: { execution: 'daemon', assetId: STT_PACK } },
                tts: { provider: 'local_neural', localNeural: { execution: 'daemon', assetId: ttsPack } },
            } } },
        } }).voice;
        storage.setState({ settings: { ...storage.getState().settings, voice } });
        catalogReply(selectedPacks.map(packId => status(packId, { installState: 'installed', runtimeState: 'cold' })));
        const screen = await renderScreen(<AuthProvider initialCredentials={{ token: 'token-1', secret: 'secret-1' }}>
            <ReadinessHarness purpose="conversation" probeMachine />
            <ReadinessHarness purpose="dictation" probeMachine />
            <TestHarness />
        </AuthProvider>);
        await settle();
        const catalogs = () => [
            ...screen.tree.root.findAllByType('Readiness').map(node => node.props.catalogState),
            state(screen.tree),
        ];
        const expectSharedStatus = (errorCode: string | null, runtimeState: string) => {
            const inputs = catalogs();
            for (const input of inputs) {
                expect(input.errorCode).toBe(errorCode);
                expect(input.statuses).toBe(inputs[0].statuses);
                for (const packId of selectedPacks) {
                    expect(input.statuses.find((model: DaemonVoiceInferenceModelStatus) => model.packId === packId))
                        .toMatchObject({ installState: 'installed', runtimeState });
                }
            }
        };
        expectSharedStatus(null, 'cold');
        expect(listingRequests()).toHaveLength(1);

        respond = request => isCatalogDiscovery(request)
            ? DaemonVoiceInferenceModelsListResponseSchema.parse({
                ok: false, error: 'Computer unavailable', errorCode: 'machine_unreachable',
            })
            : modelStatus([]);
        await act(async () => { await state(screen.tree).refresh(); });
        await settle();
        expectSharedStatus('machine_unreachable', 'cold');

        catalogReply(selectedPacks.map(packId => status(packId, { installState: 'installed', runtimeState: 'ready' })));
        await act(async () => { await state(screen.tree).refresh(); });
        await settle();
        expectSharedStatus(null, 'ready');
        expect(listingRequests()).toHaveLength(3);
        await screen.unmount();
    });

    it('keeps an explicit successful install when an unrelated Voice preference changes', async () => {
        const pending = createDeferred<ReturnType<typeof installed>>();
        const started = createDeferred<void>();
        const reply = respond;
        respond = (request, context) => {
            if (request.method.endsWith('.install')) { started.resolve(); return pending.promise; }
            return reply(request, context);
        };
        const action = createDefaultActionExecutor().execute('settings.invoke', {
            anchor: 'voiceAdvanced.installSpeechModel', input: { kind: 'model_pack', packId: STT_PACK, machineId: 'machine-a' },
        }, { surface: 'ui', authority: 'present_user', serverId: storage.getState().settingsScope!.serverId,
            presentUserConfirmation: { actionId: 'settings.invoke' } });
        await started.promise;
        const current = storage.getState().settings;
        storage.getState().applySettingsLocal(normalizeVoiceSettingsLocalDelta({ voice: {
            ...current.voice, audibleWaitingCue: !current.voice.audibleWaitingCue,
        } }, current));
        expect(storage.getState().settings.voice.audibleWaitingCue).toBe(!current.voice.audibleWaitingCue);
        pending.resolve(installed());
        expect(await action).toMatchObject({ ok: true, result: { status: 'completed', value: { packId: STT_PACK } } });
    });

    it('shares selected-role model facts between passive hubs and pages without probing from the hub', async () => {
        const voice = settingsParse({ voice: { providerId: 'local_conversation',
            executionMachine: { mode: 'fixed', machineId: 'machine-a' },
            dictation: { sttBinding: 'same_as_local' },
            providers: { local_conversation: { schemaVersion: 1, config: {
                stt: { provider: 'local_neural', localNeural: { execution: 'daemon', assetId: STT_PACK } },
                tts: { provider: 'local_neural', localNeural: { execution: 'daemon' } },
            } } },
        } }).voice;
        storage.setState({ settings: { ...storage.getState().settings, voice } });
        const screen = await renderScreen(<AuthProvider initialCredentials={{ token: 'token-1', secret: 'secret-1' }}>
            <ReadinessHarness purpose="conversation" probeMachine={false} />
            <ReadinessHarness purpose="dictation" probeMachine={false} />
        </AuthProvider>);
        await settle();
        expect(screen.tree.root.findAllByType('Readiness').map(node => node.props.modelState)).toEqual(['unknown', 'unknown']);
        expect(listingRequests()).toHaveLength(0);
        catalogReply([status(STT_PACK, { installState: 'installed' })]);
        const page = await renderScreen(<AuthProvider initialCredentials={{ token: 'token-1', secret: 'secret-1' }}>
            <ReadinessHarness purpose="dictation" probeMachine />
        </AuthProvider>);
        await settle();
        expect(page.tree.root.findByType('Readiness').props.modelState).toBe('ready');
        expect(screen.tree.root.findAllByType('Readiness').map(node => node.props.modelState)).toEqual(['unknown', 'ready']);
        expect(listingRequests()).toHaveLength(1);
        await page.unmount();
        await settle();
        expect(screen.tree.root.findAllByType('Readiness').map(node => node.props.modelState)).toEqual(['unknown', 'ready']);
        expect(listingRequests()).toHaveLength(1);
        await screen.unmount();
    });

    it('shows the same settled daemon Dictation readiness on the actual hub and page for web', async () => {
        const { Platform } = await import('react-native');
        const nativePlatform = { ...Platform };
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        Object.assign(Platform, (await createReactNativeWebMock()).Platform);
        try {
            const { VoiceSettingsIntentIndexScreen } = await import('../../VoiceSettingsIntentIndexScreen');
            const { VoiceDictationSettingsScreen } = await import('../../screens/VoiceDictationSettingsScreen');
            const { readLocalConversationVoiceSettings, writeLocalConversationVoiceSettings } = await import('@/sync/domains/settings/voiceSettings');
            const current = storage.getState().settings;
            const local = readLocalConversationVoiceSettings(current.voice);
            const voice = writeLocalConversationVoiceSettings({
                ...current.voice, providerId: 'local_conversation',
                dictation: { ...current.voice.dictation, sttBinding: 'same_as_local' },
            }, {
                ...local,
                stt: { ...local.stt, provider: 'local_neural',
                    localNeural: { ...local.stt.localNeural, execution: 'daemon', assetId: STT_PACK } },
            });
            // Restore the fixture after selecting web, so browser storage and the
            // mounted surfaces share the same Home and persisted Dictation settings.
            const delta = { featureToggles: { ...current.featureToggles, voice: true },
                ...normalizeVoiceSettingsLocalDelta({ voice }, current) };
            const scope = await restoreReadinessAccount(delta);
            const incoming = storage.getState();
            incoming.applySettingsForScope(scope, settingsParse({ ...incoming.settings, ...delta }), (incoming.settingsVersion ?? 0) + 1);
            expect(storage.getState().settings.voice.dictation.sttBinding).toBe('same_as_local');
            const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
            const hub = await renderScreen(<InjectedAuthProvider credentials={{ token: 'token-1', secret: 'secret-1' }}>
                <VoiceSettingsIntentIndexScreen />
            </InjectedAuthProvider>);
            const readiness = (tree: ReactTestRenderer, testID: string) => tree.root.findAll(node =>
                node.props.testID === testID && node.props.pipeline)[0]?.props.pipeline.readiness;
            await settle();
            expect(storage.getState().settings.voice.dictation.sttBinding).toBe('same_as_local');
            expect(readiness(hub.tree, 'settings.voice.intent.dictation'))
                .toMatchObject({ status: 'unavailable', code: 'runtime_unknown' });
            expect(listingRequests()).toHaveLength(0);
            catalogReply([status(STT_PACK, { installState: 'installed' })]);
            const page = await renderScreen(<InjectedAuthProvider credentials={{ token: 'token-1', secret: 'secret-1' }}>
                <VoiceDictationSettingsScreen />
            </InjectedAuthProvider>);
            await settle();
            // A ready chosen engine's row opens no readiness facts (lab v12); its row's end says Ready, as the hub's card does.
            const { t } = await import('@/text');
            const engines = page.tree.root.findAll(node => node.props.accessibilityLabel === t('settingsVoice.pages.dictation.engineTitle')
                && Array.isArray(node.props.options))[0]!;
            expect(engines.props.options.find((option: { id: string }) => option.id === engines.props.value)?.trailing)
                .toBe(t('settingsVoice.pages.pipeline.ready'));
            expect(readiness(page.tree, 'settings.voice.dictation.pipeline')).toBeUndefined();
            expect(readiness(hub.tree, 'settings.voice.intent.dictation')?.status).toBe('ready');
            expect(listingRequests()).toHaveLength(1);
            await page.unmount();
            await settle();
            expect(readiness(hub.tree, 'settings.voice.intent.dictation')?.status).toBe('ready');
            expect(listingRequests()).toHaveLength(1);
            await hub.unmount();
        } finally {
            Object.assign(Platform, nativePlatform);
        }
    });

    it('exposes the same sourced model facts through the existing model inspection Action without per-row reads', async () => {
        catalogReply([status(STT_PACK, { installState: 'installed', runtimeState: 'ready', inUse: true })]);
        const result = await createDefaultActionExecutor().execute('settings.invoke', {
            anchor: 'voiceAdvanced.speechModels',
        }, { surface: 'ui' });
        expect(result).toMatchObject({ ok: true, result: { status: 'completed', value: {
            machineId: 'machine-a', catalog: { stt: expect.arrayContaining([
                expect.objectContaining({ packId: STT_PACK, languages: ['en'], downloadBytes: 72_703_581, inUse: true }),
            ]) },
        } } });
        expect(listingRequests()).toHaveLength(1);
        expect(requests.filter(request => request.method.endsWith('.status'))).toHaveLength(1);
        expect(mutations()).toHaveLength(0);
    });

    it('checks the selected Codex runtime when Conversations readiness is invoked with cold Agent inventory', async () => {
        const { readLocalConversationVoiceSettings, writeLocalConversationVoiceSettings } = await import('@/sync/domains/settings/voiceSettings');
        const current = storage.getState().settings;
        const defaults = readLocalConversationVoiceSettings(current.voice);
        const voice = writeLocalConversationVoiceSettings({ ...current.voice, providerId: 'local_conversation' }, {
            ...defaults, conversationMode: 'agent',
            agent: { ...defaults.agent, agentSource: 'agent', agentId: 'codex', agentTargetKey: 'backend:codex',
                chatModelSource: 'custom', chatModelId: 'selected-model', chatModelSelection: {
                    agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'selected-model',
                } },
        });
        storage.setState({ settings: settingsParse({ ...current,
            ...normalizeVoiceSettingsLocalDelta({ voice }, current) }) });
        const inventory = createReadyMachineAgentInventoryFixture([
            { agentId: 'codex', title: 'Codex' }, { agentId: 'claude', title: 'Claude' },
        ]);
        const codex = inventory.capabilities.results['cli.codex'];
        if (!codex?.ok || !codex.data || typeof codex.data !== 'object') throw new Error('Missing Codex fixture');
        const signedOut = { ...codex, data: { ...codex.data, isLoggedIn: false,
            signIn: { status: 'signedOut', loginSupport: 'status_only' },
            authStatus: { state: 'logged_out', checkedAt: 1 } } };
        const probeStarted = createDeferred<void>();
        const failedProbe = createDeferred<void>();
        let codexResult: CapabilityDetectResult = { ok: false, checkedAt: 1,
            error: { code: 'detect-failed', message: 'Detect failed' } };
        const reply = respond;
        respond = (request, context) => {
            switch (request.method) {
                case `machine-a:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`:
                    return { protocolVersion: 1, projection: inventory.projection };
                case `machine-a:${RPC_METHODS.CAPABILITIES_DETECT}`:
                    probeStarted.resolve();
                    return failedProbe.promise.then(() => ({ ...inventory.capabilities, results: {
                        'cli.claude': inventory.capabilities.results['cli.claude'],
                        'cli.codex': codexResult,
                    } }));
                case `machine-a:${RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST}`:
                    return { ok: true, jobs: [] };
                default:
                    return reply(request, context);
            }
        };
        const inspect = () => createDefaultActionExecutor().execute('settings.invoke', {
            anchor: 'voiceConversations.readiness',
        }, { surface: 'ui', authority: 'present_user', serverId: storage.getState().settingsScope!.serverId,
            presentUserConfirmation: { actionId: 'settings.invoke' } });
        const think = (result: Awaited<ReturnType<typeof inspect>>, status: string, code: string) =>
            expect(result).toMatchObject({ ok: true, result: { status: 'completed', value: { roles: {
                think: { status, code },
            } } } });
        const { VoiceProviderSection } = await import('../VoiceProviderSection');
        const screen = await renderScreen(<AuthProvider initialCredentials={{ token: 'token-1', secret: 'secret-1' }}>
            <VoiceProviderSection voice={storage.getState().settings.voice} setVoice={() => {}}
                happierVoiceSupported platformOs="ios" executionMachineId="machine-a" executionMachineSelectionKind="resolved" />
        </AuthProvider>);
        const panelThink = () => {
            const pipeline: VoiceSettingsPipeline | undefined = screen.tree.root.findAll(node =>
                node.props.testID === 'settings.voice.conversations.pipeline' && node.props.pipeline)[0]?.props.pipeline;
            return pipeline?.steps.find(step => step.roles.includes('think'))?.readiness;
        };
        try {
            const inFlight = inspect();
            await act(async () => { await probeStarted.promise; });
            try {
                expect(panelThink()).toMatchObject({ code: 'runtime_unknown' });
            } finally {
                await act(async () => { failedProbe.resolve(); await inFlight; });
            }
            think(await inFlight, 'unavailable', 'runtime_unavailable');
            expect(panelThink()).toMatchObject({ status: 'unavailable', code: 'runtime_unavailable', recoveryAction: 'retry' });
        } finally {
            await screen.unmount();
        }
        expect(requests.filter(request => request.method.endsWith(`:${RPC_METHODS.CAPABILITIES_DETECT}`))
            .map(request => request.params)).toEqual([
            { bypassCache: true, requests: [{ id: 'cli.codex', params: { includeLoginStatus: true } }] },
        ]);

        codexResult = codex;
        const ready = await inspect();
        think(ready, 'ready', 'ready');
        expect(ready).toMatchObject({ result: { value: { roles: { think: {
            selectedAgent: { title: 'Codex', needsSignIn: false },
        } } } } });
        expect(requests.filter(request => request.method.endsWith(`:${RPC_METHODS.CAPABILITIES_DETECT}`))).toMatchObject([
            { method: `machine-a:${RPC_METHODS.CAPABILITIES_DETECT}`, params: { bypassCache: true, requests: [{ id: 'cli.codex' }] } },
            { method: `machine-a:${RPC_METHODS.CAPABILITIES_DETECT}`, params: { bypassCache: true, requests: [{ id: 'cli.codex' }] } },
        ]);

        codexResult = signedOut;
        think(await inspect(), 'needs_setup', 'agent_signed_out');
        codexResult = { ...signedOut, data: { ...signedOut.data, installed: false, version: null } };
        think(await inspect(), 'needs_setup', 'runtime_missing');
        codexResult = codex;
        think(await inspect(), 'ready', 'ready');

        setMachine('machine-offline');
        const probes = requests.filter(request => request.method.endsWith(`:${RPC_METHODS.CAPABILITIES_DETECT}`)).length;
        think(await inspect(), 'unavailable', 'execution_machine_incompatible');
        expect(requests.filter(request => request.method.endsWith(`:${RPC_METHODS.CAPABILITIES_DETECT}`))).toHaveLength(probes);
    });

    it('refuses an installed batch-only pack as the streaming conversation default through the existing Action', async () => {
        const packId = 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8';
        catalogReply([status(packId, { installState: 'installed' })]);
        const result = await createDefaultActionExecutor().execute('settings.invoke', {
            anchor: 'voiceAdvanced.defaultSpeechModel', input: { kind: 'model_pack', packId, machineId: 'machine-a' },
        }, { surface: 'ui' });
        expect(result).toMatchObject({ ok: true, result: { status: 'unavailable', reason: 'model_pack_unavailable' } });
        expect(mutations()).toHaveLength(0);
    });

    it('retains the selected Machine operation refusal on its row without invoking removal', async () => {
        const tree = await mount({ target: { machineId: 'machine-a', serverIdentityId: account.serverId! } });
        await act(async () => { await state(tree).remove(STT_PACK); });
        expect(state(tree).actionError).toMatchObject({
            packId: STT_PACK, operation: 'remove', errorCode: 'model_not_installed',
        });
        expect(mutations()).toHaveLength(0);
        expect(nativeAlert).not.toHaveBeenCalled();
    });

    it('refuses manual model mutations when settings.invoke is disabled while settings.set remains admitted', async () => {
        const scope = storage.getState().settingsScope!;
        const settings = settingsParse({ ...storage.getState().settings, actionsSettingsV1: { v: 1,
            actions: { 'settings.invoke': { disabledSurfaces: ['ui'] } },
            approvalWaivedSurfaces: { 'settings.set': ['ui'] } } });
        storage.setState({ settings });
        account.home.answer(scope.serverId, 'GET /v2/account/settings', { body: { version: 1, content: { t: 'plain', v: settings } } });
        const tree = await mount({ refreshKey: 'machine-a' });
        await act(async () => { await state(tree).install(STT_PACK); });
        expect(mutations()).toHaveLength(0);
        expect(nativeAlert).not.toHaveBeenCalled();
        expect(state(tree).actionError).toMatchObject({ packId: STT_PACK, operation: 'install', errorCode: 'action_disabled' });
        const adjacent = await createDefaultActionExecutor().execute('settings.set', {
            anchor: 'voicePrivacy.recentMessagesCount', value: 7,
        }, { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId });
        expect(adjacent, JSON.stringify(adjacent)).toMatchObject({ ok: true });
        expect(storage.getState().settings.voice.privacy.recentMessagesCount).toBe(7);
        await act(async () => { tree.unmount(); });
    });

    it('retires unanswered catalog reads on unmount and can load the same Machine again', async () => {
        const signals: AbortSignal[] = [];
        const requested = createDeferred<void>();
        respond = (_request, context) => {
            signals.push(context.signal);
            requested.resolve();
            return new Promise(() => {});
        };
        const first = await mount({ refreshKey: 'machine-a' });
        expect(state(first).loading).toBe(true);
        await requested.promise;
        expect(signals.length).toBeGreaterThan(0);
        await act(async () => { first.unmount(); });
        await Promise.all(signals.map(signal => waitForTestEvent(notify => {
            signal.addEventListener('abort', notify);
            return () => signal.removeEventListener('abort', notify);
        }, () => signal.aborted, aborted => aborted)));
        expect(signals.every(signal => signal.aborted)).toBe(true);
        catalogReply();
        const retry = await mount({ refreshKey: 'machine-a' });
        expect(state(retry)).toMatchObject({ loading: false, errorCode: null, count: 1 });
        await act(async () => { retry.unmount(); });
    });

    it('does not let another saved Home cancel the active Account model operation', async () => {
        const pending = createDeferred<unknown>();
        const defaultReply = respond;
        respond = (request, context) => request.method.endsWith('.install') ? pending.promise : defaultReply(request, context);
        const screen = await renderMountedCurrentUiContext(<TestHarness refreshKey="machine-a" />);
        await settle();
        const { action } = await start(screen.tree);
        try {
            const otherServerId = await account.addHome({ name: 'Other Voice Account',
                serverUrl: 'https://other-voice-account.test', serverIdentityId: 'other-voice-home',
                accountId: 'account-b', active: false,
                features: createRootLayoutFeaturesResponse({ features: { voice: { enabled: true } } }) });
            account.home.answer(otherServerId, '/v2/account/settings', { body: {
                version: 1, content: { t: 'plain', v: storage.getState().settings },
            } });
            const result = await createDefaultActionExecutor().execute('settings.invoke', {
                anchor: 'voiceAdvanced.cancelSpeechModel',
                input: { kind: 'model_pack', packId: STT_PACK, machineId: 'machine-a' },
            }, { surface: 'ui', authority: 'present_user', serverId: otherServerId, expectedAccountId: 'account-b',
                presentUserConfirmation: { actionId: 'settings.invoke' } });
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: {
                status: 'unavailable', reason: 'model_operation_changed',
            } });
            expect(observedSignals[0].aborted).toBe(false);
        } finally {
            pending.resolve(installed());
            await action;
            screen.unmount();
        }
    });

    it('cancels a UI-started install through the declared settings Action and refuses the retired command', async () => {
        const pending = createDeferred<unknown>();
        const defaultReply = respond;
        respond = (request, context) => request.method.endsWith('.install') ? pending.promise : defaultReply(request, context);
        const screen = await renderMountedCurrentUiContext(<TestHarness refreshKey="machine-a" />);
        await settle();
        const { action } = await start(screen.tree);
        const executor = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, serverId: storage.getState().settingsScope!.serverId };
        try {
            const read = await executor.execute('ui.current_context.read', {}, context);
            expect(read).toMatchObject({ ok: true });
            if (!read.ok) throw new Error(read.errorCode);
            const snapshot = CurrentUiContextSnapshotV1Schema.parse(read.result);
            expect(snapshot.commands).toHaveLength(1);
            expect(await executor.execute('settings.invoke', { anchor: 'voiceAdvanced.cancelSpeechModel',
                input: { kind: 'model_pack', packId: 'other-model', machineId: 'machine-a' } }, context))
                .toMatchObject({ ok: true, result: { status: 'unavailable' } });
            expect(await executor.execute('settings.invoke', { anchor: 'voiceAdvanced.cancelSpeechModel',
                input: { kind: 'model_pack', packId: STT_PACK, machineId: 'machine-b' } }, context))
                .toMatchObject({ ok: true, result: { status: 'unavailable', reason: 'execution_machine_changed' } });
            expect(observedSignals[0].aborted).toBe(false);
            const result = await executor.execute('settings.invoke', { anchor: 'voiceAdvanced.cancelSpeechModel',
                input: { kind: 'model_pack', packId: STT_PACK, machineId: 'machine-a' } }, context);
            expect(result).toMatchObject({ ok: true, result: { status: 'completed' } });
            await act(async () => { await action; });
            await settle();
            expect(observedSignals[0].aborted).toBe(true);
            expect(state(screen.tree)).toMatchObject({ actionPackId: null, actionError: null });
            expect(await executor.execute('settings.invoke', { anchor: 'voiceAdvanced.cancelSpeechModel',
                input: { kind: 'model_pack', packId: STT_PACK, machineId: 'machine-a' } }, context))
                .toMatchObject({ ok: true, result: { status: 'unavailable' } });
            const replacement = createDeferred<unknown>();
            respond = (request, rpcContext) => request.method.endsWith('.install') ? replacement.promise : defaultReply(request, rpcContext);
            const next = await start(screen.tree);
            try {
                expect(await executor.execute('ui.current_context.command.invoke', { commandId: snapshot.commands[0]!.id }, context))
                    .toMatchObject({ ok: false });
                expect(observedSignals[1].aborted).toBe(false);
                expect(await executor.execute('settings.invoke', { anchor: 'voiceAdvanced.cancelSpeechModel',
                    input: { kind: 'model_pack', packId: STT_PACK, machineId: 'machine-a' } }, context))
                    .toMatchObject({ ok: true, result: { status: 'completed' } });
                await act(async () => { await next.action; });
                expect(observedSignals[1].aborted).toBe(true);
            } finally { replacement.resolve(installed()); await next.action; }
        } finally {
            pending.resolve(installed());
            await action;
            await screen.unmount();
        }
    });

    it('refuses an ambiguous Cancel when two mounted controllers own the same pack', async () => {
        const pending = createDeferred<unknown>();
        const defaultReply = respond;
        respond = (request, context) => request.method.endsWith('.install') ? pending.promise : defaultReply(request, context);
        const screen = await renderMountedCurrentUiContext(<><TestHarness refreshKey="machine-a" /><TestHarness refreshKey="machine-a" /></>);
        await settle();
        const owners = () => screen.tree.root.findAllByType('State').map(node => node.props);
        const actions: Promise<void>[] = [];
        for (const [index, owner] of owners().entries()) {
            const entered = createDeferred<void>();
            respond = (request, context) => {
                if (request.method.endsWith('.install')) { entered.resolve(); return pending.promise; }
                return defaultReply(request, context);
            };
            await act(async () => { actions.push(owner.install(STT_PACK)); });
            await entered.promise;
            expect(observedSignals).toHaveLength(index + 1);
        }
        await settle();
        const executor = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, serverId: storage.getState().settingsScope!.serverId };
        try {
            const read = await executor.execute('ui.current_context.read', {}, context);
            if (!read.ok) throw new Error(read.errorCode);
            expect(CurrentUiContextSnapshotV1Schema.parse(read.result).commands).toHaveLength(2);
            expect(await executor.execute('settings.invoke', { anchor: 'voiceAdvanced.cancelSpeechModel',
                input: { kind: 'model_pack', packId: STT_PACK, machineId: 'machine-a' } }, context))
                .toMatchObject({ ok: true, result: { status: 'unavailable', reason: 'model_operation_changed' } });
            expect(observedSignals).toHaveLength(2);
            expect(observedSignals.every(signal => !signal.aborted)).toBe(true);
        } finally {
            await act(async () => { for (const owner of owners()) owner.cancel(); await Promise.all(actions); });
            pending.resolve(installed());
            await screen.unmount();
        }
    });

    it('cancels pending removal consent after Account retirement with the same execution machine', async () => {
        catalogReply([status(STT_PACK, { installState: 'installed' })]);
        const lifetime = captureActiveServerAccountScopeLifetime();
        expect(lifetime?.isCurrent()).toBe(true);
        const tree = await mount({ refreshKey: 'machine-a' });
        const { action } = await start(tree, 'remove');
        expect(nativeAlert).toHaveBeenCalledOnce();
        expect(state(tree).actionPackId).toBe(STT_PACK);
        await act(async () => retireActiveServerAccountScopeLifetime());
        expect(lifetime?.isCurrent()).toBe(false);
        await act(async () => { chooseNativeConfirmation(true); await action; });
        expect(mutations()).toHaveLength(0);
        expect(state(tree).actionPackId).toBeNull();
    });

    it('retains removal custody while consent is pending and cancels after machine replacement', async () => {
        catalogReply([status(STT_PACK, { installState: 'installed' })]);
        const tree = await mount({ refreshKey: 'machine-a' });
        const { action } = await start(tree, 'remove');
        expect(state(tree).actionPackId).toBe(STT_PACK);
        expect(nativeAlert).toHaveBeenCalledOnce();
        setMachine('machine-b');
        await act(async () => tree.update(<TestHarness refreshKey="machine-b" />));
        await settle();
        await act(async () => { chooseNativeConfirmation(true); await action; });
        expect(mutations()).toHaveLength(0);
        expect(state(tree).actionPackId).toBeNull();
    });

    it('keeps discovered external packs while making an uninstalled canonical pack actionable', async () => {
        catalogReply([externalStatus(), status()]);
        const tree = await mount();
        expect(state(tree)).toMatchObject({ installState: 'not_installed', canonicalCanInstall: true, externalVisible: true });
        expect(catalogReads().map(request => request.params)).toEqual([{}]);
    });

    it('echoes the exact tagged artifact binding from a license review to the daemon', async () => {
        const model = externalStatus(true);
        catalogReply([model]);
        const tree = await mount();
        const { action } = await start(tree, 'install', EXTERNAL_PACK);
        expect(nativeAlert).toHaveBeenCalledWith(model.licenseReview!.licenseTitle, model.licenseReview!.licenseText,
            expect.arrayContaining([expect.objectContaining({ style: 'cancel' }), expect.objectContaining({ style: 'default' })]),
            { cancelable: false });
        await act(async () => { chooseNativeConfirmation(true); await action; });
        const acceptance = requests.find(request => request.method.endsWith('.license.accept'))!;
        const { licenseTitle: _title, licenseText: _text, accepted: _accepted, ...binding } = model.licenseReview!;
        expect(DaemonVoiceInferenceModelLicenseAcceptRequestSchema.parse(acceptance.params)).toEqual({ qualifiedPackId: EXTERNAL_PACK, ...binding });
        expect(requests.find(request => request.method.endsWith('.install'))?.params).toEqual({ packId: EXTERNAL_PACK });
        expect(requests.indexOf(acceptance)).toBeLessThan(requests.findIndex(request => request.method.endsWith('.install')));
    });

    it('does not open a daemon model status request while disabled', async () => {
        const tree = await mount({ enabled: false });
        expect(requests).toHaveLength(0);
        expect(state(tree)).toMatchObject({ count: 0, loading: false });
    });

    it('shares actual catalog observations with passive readers without asking the machine again', async () => {
        catalogReply([status(STT_PACK, { installState: 'installed' })]);
        const active = await renderScreen(<TestHarness refreshKey="machine-a" />);
        await settle();
        const reads = listingRequests().length;
        const passive = await mount({ enabled: false, refreshKey: 'machine-a' });
        expect(state(passive)).toMatchObject({ installState: 'installed', loading: false });
        await active.unmount();
        const remounted = await mount({ enabled: false, refreshKey: 'machine-a' });
        expect(state(remounted)).toMatchObject({ installState: 'installed', loading: false });
        const otherMachine = await mount({ enabled: false, refreshKey: 'machine-b' });
        expect(state(otherMachine)).toMatchObject({ count: 0, loading: false });
        expect(listingRequests()).toHaveLength(reads);

        await act(async () => publishMachineContributionRegistryProjectionInvalidation({
            machineId: 'machine-a', serverId: storage.getState().settingsScope!.serverId,
        }, 'authority'));
        await settle();
        expect(state(passive)).toMatchObject({ count: 0, loading: false });
        expect(state(remounted)).toMatchObject({ count: 0, loading: false });
        expect(listingRequests()).toHaveLength(reads);
    });

    it.each(['refresh', 'warm'] as const)('publishes no equal %s observations and retains unaffected rows on change', async (operation) => {
        vi.spyOn(Date, 'now').mockReturnValue(Date.now());
        const models = [status(STT_PACK, { installState: 'installed' }), externalStatus()];
        catalogReply(models);
        const tree = await mount({ refreshKey: 'machine-a' });
        const { captureDaemonVoiceModelCatalogObservation } = await import('./daemonVoiceModelCatalogObservation');
        const observation = captureDaemonVoiceModelCatalogObservation('machine-a');
        const initial = observation.getSnapshot();
        const initialState = state(tree).catalogState;
        const listener = vi.fn();
        const unsubscribe = observation.subscribe(listener);
        try {
            for (let refresh = 0; refresh < 5; refresh += 1) {
                await act(async () => {
                    if (operation === 'refresh') await state(tree).refresh();
                    else observation.observeModels(models.map(model => ({ ...model })));
                });
            }
            expect(listener).toHaveBeenCalledTimes(0);
            expect(observation.getSnapshot()).toBe(initial);
            expect(state(tree).catalogState).toBe(initialState);
            const settledReads = requests.length;
            vi.useFakeTimers();
            await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
            expect(requests).toHaveLength(settledReads);
            expect(mutations()).toHaveLength(0);
            vi.useRealTimers();
            const changed = status(STT_PACK, { installState: 'installed', runtimeState: 'ready' });
            await act(async () => {
                if (operation === 'refresh') {
                    catalogReply([changed, externalStatus()]);
                    await state(tree).refresh();
                } else observation.observeModels([changed]);
            });
            expect(listener).toHaveBeenCalledTimes(1);
            expect(state(tree).statuses.find((model: DaemonVoiceInferenceModelStatus) => model.packId === STT_PACK))
                .toMatchObject({ runtimeState: 'ready' });
            expect(observation.getSnapshot().statuses.find(model => model.packId === EXTERNAL_PACK))
                .toBe(initial.statuses.find(model => model.packId === EXTERNAL_PACK));
        } finally { unsubscribe(); }
    });

    it('shares an in-flight catalog refresh across active readers of the same machine', async () => {
        const pending = createDeferred<unknown>();
        respond = request => isPackStatus(request) ? modelStatus([]) : pending.promise;
        const screen = await renderScreen(<><TestHarness refreshKey="machine-a" /><TestHarness refreshKey="machine-a" /></>);
        await settle();
        expect(listingRequests()).toHaveLength(1);
        await act(async () => pending.resolve(modelList([status(STT_PACK, { installState: 'installed' })])));
        await settle();
        expect(screen.tree.root.findAllByType('State').map(node => node.props.installState)).toEqual(['installed', 'installed']);
    });

    it.each([false, true])('withdraws a settings Action model removal from passive observations and rechecks only active readers (%s)', async (keepActive) => {
        let isInstalled = true;
        respond = request => {
            const models = [status(STT_PACK, { installState: isInstalled ? 'installed' : 'not_installed' })];
            if (isCatalogDiscovery(request)) return modelList(models);
            if (request.method.endsWith('.status')) return modelStatus(models);
            if (request.method.endsWith('.remove')) {
                isInstalled = false;
                return DaemonVoiceInferenceModelsRemoveResponseSchema.parse({ ok: true });
            }
            throw new Error(`Unexpected model RPC: ${request.method}`);
        };
        const active = await renderScreen(<TestHarness refreshKey="machine-a" />);
        await settle();
        const passive = await mount({ enabled: false, refreshKey: 'machine-a' });
        expect(state(passive).installState).toBe('installed');
        if (!keepActive) await active.unmount();
        const reads = listingRequests().length;
        let removal!: ReturnType<ReturnType<typeof createDefaultActionExecutor>['execute']>;
        let removalResult: unknown;
        await act(async () => {
            removal = createDefaultActionExecutor().execute('settings.invoke', {
                anchor: 'voiceAdvanced.removeSpeechModel', input: { kind: 'model_pack', packId: STT_PACK, machineId: 'machine-a' },
            }, { surface: 'ui', authority: 'present_user', serverId: storage.getState().settingsScope!.serverId,
                presentUserConfirmation: { actionId: 'settings.invoke' } });
            void removal.then(result => { removalResult = result; });
        });
        await settle();
        expect(nativeAlert, JSON.stringify(removalResult)).toHaveBeenCalled();
        await act(async () => { chooseNativeConfirmation(true); });
        expect(await removal).toMatchObject({ ok: true, result: { status: 'completed' } });
        await settle();
        expect(state(passive).installState).toBe(keepActive ? 'not_installed' : null);
        expect(listingRequests()).toHaveLength(reads + (keepActive ? 1 : 0));
    });

    it('shares actual Action inspection and partial pack checks without certifying unqueried models', async () => {
        const observedAt = Date.now();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(observedAt);
        catalogReply([status(STT_PACK, { installState: 'installed' }), externalStatus()]);
        const passive = await mount({ enabled: false, refreshKey: 'machine-a' });
        expect(state(passive).count).toBe(0);
        const inspection = await createDefaultActionExecutor().execute('settings.invoke', {
            anchor: 'voiceAdvanced.speechModels',
        }, { surface: 'ui', authority: 'present_user', serverId: storage.getState().settingsScope!.serverId });
        expect(inspection).toMatchObject({ ok: true, result: { status: 'completed' } });
        await settle();
        expect(state(passive)).toMatchObject({ installState: 'installed', externalVisible: true, lastObservedAtMs: observedAt });
        const { captureDaemonVoiceModelCatalogObservation } = await import('./daemonVoiceModelCatalogObservation');
        const { DaemonVoiceInferenceClient } = await import('@/voice/runtime/daemonInference/DaemonVoiceInferenceClient');
        const observation = captureDaemonVoiceModelCatalogObservation('machine-a');
        respond = () => modelStatus([status()]);
        clock.mockReturnValue(observedAt + 1);
        await act(async () => { await observation.read({ client: new DaemonVoiceInferenceClient(), packIds: [STT_PACK] }); });
        expect(state(passive)).toMatchObject({ installState: 'not_installed', externalVisible: true, lastObservedAtMs: observedAt });
        expect(observation.getSnapshot().stale).toBe(false);
        clock.mockReturnValue(observedAt + 2);
        await act(async () => { observation.observeModels([status(STT_PACK, { installState: 'installed', runtimeState: 'ready' })]); });
        expect(state(passive)).toMatchObject({ installState: 'installed', externalVisible: true, lastObservedAtMs: observedAt });
        expect(observation.getSnapshot().stale).toBe(false);
        await act(async () => {
            observation.invalidate();
            await observation.read({ client: new DaemonVoiceInferenceClient(), packIds: [STT_PACK] });
        });
        expect(state(passive)).toMatchObject({ installState: 'not_installed', externalVisible: false, count: 1 });
        expect(state(passive).lastObservedAtMs).toBeUndefined();
        expect(observation.getSnapshot().stale).toBe(true);
    });

    it('withdraws the current daemon revision observation when Action removal completes after consent', async () => {
        let isInstalled = true;
        respond = request => {
            const models = [status(STT_PACK, { installState: isInstalled ? 'installed' : 'not_installed' })];
            if (isCatalogDiscovery(request)) return modelList(models);
            if (request.method.endsWith('.status')) return modelStatus(models);
            if (request.method.endsWith('.remove')) {
                isInstalled = false;
                return DaemonVoiceInferenceModelsRemoveResponseSchema.parse({ ok: true });
            }
            throw new Error(`Unexpected model RPC: ${request.method}`);
        };
        const active = await renderScreen(<TestHarness refreshKey="machine-a" />);
        await settle();
        const passive = await mount({ enabled: false, refreshKey: 'machine-a' });
        let removal!: ReturnType<ReturnType<typeof createDefaultActionExecutor>['execute']>;
        await act(async () => {
            removal = createDefaultActionExecutor().execute('settings.invoke', {
                anchor: 'voiceAdvanced.removeSpeechModel', input: { kind: 'model_pack', packId: STT_PACK, machineId: 'machine-a' },
            }, { surface: 'ui', authority: 'present_user', serverId: storage.getState().settingsScope!.serverId,
                presentUserConfirmation: { actionId: 'settings.invoke' } });
        });
        await settle();
        expect(nativeAlert).toHaveBeenCalled();
        await act(async () => publishMachineContributionRegistryProjectionInvalidation({
            machineId: 'machine-a', serverId: storage.getState().settingsScope!.serverId,
        }, 'authority'));
        await settle();
        expect(state(passive).installState).toBe('installed');
        await active.unmount();
        const reads = listingRequests().length;
        await act(async () => { chooseNativeConfirmation(true); });
        expect(await removal).toMatchObject({ ok: true, result: { status: 'completed' } });
        await settle();
        expect(state(passive).installState).toBeNull();
        expect(listingRequests()).toHaveLength(reads);
    });

    it('refuses a retained non-React reader after the daemon projection is replaced', async () => {
        const { captureDaemonVoiceModelCatalogObservation } = await import('./daemonVoiceModelCatalogObservation');
        const { DaemonVoiceInferenceClient } = await import('@/voice/runtime/daemonInference/DaemonVoiceInferenceClient');
        const observation = captureDaemonVoiceModelCatalogObservation('machine-a');
        publishMachineContributionRegistryProjectionInvalidation({
            machineId: 'machine-a', serverId: storage.getState().settingsScope!.serverId,
        }, 'authority');
        const result = await observation.read({ client: new DaemonVoiceInferenceClient(), packIds: [STT_PACK] });
        expect(result).toBeNull();
        expect(requests).toHaveLength(0);
    });

    it('retains the demanded inventory while an Action makes a partial status check', async () => {
        const pending = createDeferred<unknown>();
        respond = request => isPackStatus(request) ? modelStatus([status()]) : pending.promise;
        const active = await renderScreen(<TestHarness refreshKey="machine-a" />);
        await settle();
        const { captureDaemonVoiceModelCatalogObservation } = await import('./daemonVoiceModelCatalogObservation');
        const { DaemonVoiceInferenceClient } = await import('@/voice/runtime/daemonInference/DaemonVoiceInferenceClient');
        try {
            await act(async () => {
                await captureDaemonVoiceModelCatalogObservation('machine-a').read({
                    client: new DaemonVoiceInferenceClient(), packIds: [STT_PACK], requireNewObservation: true,
                });
            });
            expect(listingRequests()).toHaveLength(1);
            await act(async () => pending.resolve(modelList([externalStatus()])));
            await settle();
            expect(state(active.tree).externalVisible).toBe(true);
        } finally {
            await act(async () => pending.resolve(modelList([])));
        }
    });

    it('does not reuse catalog observations from a retired Account lifetime', async () => {
        catalogReply([status(STT_PACK, { installState: 'installed' })]);
        const active = await renderScreen(<TestHarness refreshKey="machine-a" />);
        await settle();
        await active.unmount();
        await act(async () => retireActiveServerAccountScopeLifetime());
        const passive = await mount({ enabled: false, refreshKey: 'machine-a' });
        expect(state(passive)).toMatchObject({ count: 0, loading: false });
    });

    it('refreshes status when the selected execution-machine identity changes', async () => {
        respond = request => isPackStatus(request) ? modelStatus([])
            : modelList(request.method.startsWith('machine-b:') ? [status(STT_PACK, { installState: 'installed' })] : []);
        const tree = await mount({ refreshKey: 'machine-a' });
        setMachine('machine-b');
        await act(async () => tree.update(<TestHarness refreshKey="machine-b" />));
        await settle();
        expect(listingRequests().map(request => request.method)).toEqual([
            'machine-a:daemon.inference.models.status', 'machine-b:daemon.inference.models.status',
        ]);
        expect(state(tree).installState).toBe('installed');
    });

    it('does not expose the previous machine status while the replacement machine refresh is pending', async () => {
        const pending = createDeferred<unknown>();
        respond = request => isPackStatus(request) ? modelStatus([])
            : request.method.startsWith('machine-b:') ? pending.promise : modelList([status(STT_PACK, { installState: 'installed' })]);
        const tree = await mount({ refreshKey: 'machine-a' });
        expect(state(tree).installState).toBe('installed');
        setMachine('machine-b');
        await act(async () => tree.update(<TestHarness refreshKey="machine-b" />));
        await settle();
        expect(state(tree)).toMatchObject({ installState: null, loading: true });
        expect(listingRequests()).toHaveLength(2);
        await act(async () => pending.resolve(modelList([status()])));
        await settle();
        expect(state(tree).installState).toBe('not_installed');
    });

    it('observes only installing packs while visible and preserves unrelated inventory rows', async () => {
        const documentBoundary = Object.assign(new EventTarget(), { visibilityState: 'visible' });
        vi.stubGlobal('document', documentBoundary);
        const unrelated = Array.from({ length: 32 }, (_, index) => status(`external/model-${index}`));
        const installing = status(STT_PACK, { installState: 'installing' });
        const progress = status(STT_PACK, {
            installState: 'installing',
            progress: { phase: 'downloading', progress: 0.5, bytesDownloaded: 50, totalBytes: 100, message: null },
        });
        const terminal = status(STT_PACK, { installState: 'installed' });
        const waits: Array<{ signal: AbortSignal; result: ReturnType<typeof createDeferred<ReturnType<typeof modelStatus>>> }> = [];
        respond = (request, context) => {
            if (request.method.endsWith('.status') && request.params && typeof request.params === 'object'
                && 'waitForInstallChange' in request.params) {
                const expected = [installing, progress, progress][waits.length];
                expect(request.params.waitForInstallChange).toEqual([{
                    packId: STT_PACK, installState: expected?.installState, progress: expected?.progress,
                }]);
                const result = createDeferred<ReturnType<typeof modelStatus>>();
                waits.push({ signal: context.signal, result });
                return result.promise;
            }
            return answerVoiceModelCatalogRpcRequest(request, [installing, ...unrelated]);
        };
        const setVisibility = async (visibilityState: string) => {
            await act(async () => {
                documentBoundary.visibilityState = visibilityState;
                documentBoundary.dispatchEvent(new Event('visibilitychange'));
            });
            await settle();
        };
        try {
            const active = await renderScreen(<TestHarness refreshKey="machine-a" />);
            await settle();
            expect(state(active.tree).installState).toBe('installing');
            expect(waits).toHaveLength(1);
            await act(async () => waits[0]!.result.resolve(modelStatus([progress])));
            await settle();
            expect(waits).toHaveLength(2);
            expect(state(active.tree).statuses.find((row: DaemonVoiceInferenceModelStatus) => row.packId === STT_PACK)?.progress?.progress).toBe(0.5);
            await setVisibility('hidden');
            expect(waits[1]?.signal.aborted).toBe(true);
            expect(waits).toHaveLength(2);
            await setVisibility('visible');
            expect(waits).toHaveLength(3);
            await act(async () => waits[2]!.result.resolve(modelStatus([terminal])));
            await settle();
            expect(state(active.tree).installState).toBe('installed');
            expect(state(active.tree).statuses).toEqual(expect.arrayContaining(unrelated));
            expect(waits).toHaveLength(3);
            await active.unmount();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('withdraws a progress wait while its retained layout is hidden and observes again when shown', async () => {
        const installing = status(STT_PACK, { installState: 'installing' });
        const waits: AbortSignal[] = [];
        let installed = false;
        const waiting = createDeferred<unknown>();
        respond = (request, context) => {
            if (request.method.endsWith('.status') && request.params && typeof request.params === 'object'
                && 'waitForInstallChange' in request.params) {
                waits.push(context.signal);
                return installed ? modelStatus([status(STT_PACK, { installState: 'installed' })]) : waiting.promise;
            }
            return answerVoiceModelCatalogRpcRequest(request, [installing]);
        };
        const catalog = <TestHarness refreshKey="machine-a" />;
        const layout = (presented: boolean) => (
            <PluginSurfaceFocusEligibilityProvider active={presented}>
                {catalog}
            </PluginSurfaceFocusEligibilityProvider>
        );
        const screen = await renderScreen(layout(true));
        try {
            await settle();
            expect(state(screen.tree).installState).toBe('installing');
            expect(waits).toHaveLength(1);
            await act(async () => screen.tree.update(layout(false)));
            await settle();
            expect(waits[0]?.aborted).toBe(true);
            expect(waits).toHaveLength(1);
            installed = true;
            await act(async () => screen.tree.update(layout(true)));
            await settle();
            expect(waits).toHaveLength(2);
            expect(state(screen.tree).installState).toBe('installed');
        } finally {
            await screen.unmount();
        }
    });

    it('reconciles an admitted install whose reply fails while its retained layout is hidden', async () => {
        const admitted = createDeferred<AbortSignal>();
        const reply = createDeferred<unknown>();
        const progress = createDeferred<unknown>();
        let installedOnMachine = false;
        respond = (request, context) => {
            if (request.method.endsWith('.install')) {
                admitted.resolve(context.signal);
                return reply.promise;
            }
            if (request.method.endsWith('.status') && request.params && typeof request.params === 'object'
                && 'waitForInstallChange' in request.params) return progress.promise;
            const model = status(STT_PACK, { installState: installedOnMachine ? 'installed' : 'not_installed' });
            return answerVoiceModelCatalogRpcRequest(request, [model]);
        };
        const catalog = <TestHarness refreshKey="machine-a" />;
        const layout = (active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active}>
            {catalog}
        </PluginSurfaceFocusEligibilityProvider>;
        const screen = await renderScreen(layout(true));
        try {
            await settle();
            const { action } = await start(screen.tree);
            const installSignal = await Promise.race([admitted.promise, action.then(() => null)]);
            expect(installSignal).not.toBeNull();
            expect(state(screen.tree).actionPackId).toBe(STT_PACK);
            await screen.update(layout(false));
            expect(installSignal?.aborted).toBe(false);
            const readsBeforeReply = catalogReads().length;
            await act(async () => {
                installedOnMachine = true;
                reply.resolve(DaemonVoiceInferenceModelsInstallResponseSchema.parse({
                    ok: false, error: 'the install response was lost', errorCode: 'request_timeout',
                }));
                await action;
            });
            await settle();
            expect(catalogReads()).toHaveLength(readsBeforeReply + 1);
            expect(state(screen.tree)).toMatchObject({ installState: 'installed', actionPackId: null, actionError: null });
        } finally {
            await screen.unmount();
        }
    });

    it('reads a replacement catalog once when a retained hidden layout is shown', async () => {
        const catalog = <TestHarness refreshKey="machine-a" />;
        const layout = (active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active}>
            {catalog}
        </PluginSurfaceFocusEligibilityProvider>;
        const screen = await renderScreen(layout(true));
        try {
            await settle();
            expect(state(screen.tree).installState).toBe('not_installed');
            expect(catalogReads()).toHaveLength(1);
            await screen.update(layout(false));
            catalogReply([status(STT_PACK, { installState: 'installed' })]);
            await act(async () => publishMachineContributionRegistryProjectionInvalidation({
                machineId: 'machine-a', serverId: storage.getState().settingsScope!.serverId,
            }, 'authority'));
            await settle();
            expect(catalogReads()).toHaveLength(1);
            await screen.update(layout(true));
            await settle();
            expect(catalogReads()).toHaveLength(2);
            expect(state(screen.tree).installState).toBe('installed');
        } finally {
            await screen.unmount();
        }
    });

    it('loads the catalog when a retained layout opens with Voice disabled', async () => {
        const catalog = <TestHarness refreshKey="machine-a" />;
        const layout = (active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active}>
            {catalog}
        </PluginSurfaceFocusEligibilityProvider>;
        const screen = await renderScreen(layout(false));
        try {
            await act(async () => {
                const { settings } = storage.getState();
                storage.getState().applySettingsLocal({ featureToggles: { ...settings.featureToggles, 'voice.daemonInference': false } });
            });
            await settle();
            expect(catalogReads()).toHaveLength(0);
            await screen.update(layout(true));
            await settle();
            expect(catalogReads()).toHaveLength(1);
            expect(state(screen.tree)).toMatchObject({ errorCode: null, installState: 'not_installed' });
        } finally {
            await screen.unmount();
        }
    });

    it('surfaces an unchanged wait reply and issues no redundant follow-up read', async () => {
        const pending = createDeferred<unknown>();
        let reads = 0;
        const installing = status(STT_PACK, { installState: 'installing' });
        respond = request => {
            if (isCatalogDiscovery(request)) return modelList([installing]);
            reads += 1;
            return reads === 1 ? pending.promise : modelStatus([installing]);
        };
        const tree = await mount();
        expect(state(tree).installState).toBe('installing');
        expect(reads).toBe(1);
        await act(async () => pending.resolve(modelStatus([installing])));
        await settle();
        expect(state(tree)).toMatchObject({ installState: 'installing', errorCode: 'internal_error' });
        expect(reads).toBe(1);
    });

    it('surfaces the daemon error code when the status request fails', async () => {
        respond = request => isCatalogDiscovery(request)
            ? DaemonVoiceInferenceModelsListResponseSchema.parse({ ok: false, error: 'daemon model request failed', errorCode: 'machine_unreachable', failureCause: { phase: 'voice.runtime', errorClass: 'Error', errorCode: null, httpStatus: null, nativeErrorCode: 'loader_failed' } }) : modelStatus([]);
        const tree = await mount();
        expect(state(tree)).toMatchObject({ errorCode: 'machine_unreachable', message: 'daemon model request failed', failureCause: { nativeErrorCode: 'loader_failed' } });
    });

    it('collapses an unrecognized daemon failure code to internal_error', async () => {
        // Deliberately malformed external reply: the real client must refuse it before the hook can display ready.
        respond = request => isCatalogDiscovery(request) ? { ok: false, error: 'daemon model request failed', errorCode: 'quota_exceeded' } : modelStatus([]);
        const tree = await mount();
        expect(state(tree)).toMatchObject({ errorCode: 'internal_error', loading: false });
    });

    it('does not let a stale status response overwrite a newer refresh', async () => {
        const pending = createDeferred<unknown>();
        let lists = 0;
        respond = request => isPackStatus(request) ? modelStatus([])
            : ++lists === 1 ? pending.promise : modelList([status(STT_PACK, { installState: 'installed' })]);
        const tree = await mount();
        await act(async () => state(tree).refresh());
        expect(state(tree).installState).toBe('installed');
        await act(async () => pending.resolve(modelList([status()])));
        await settle();
        expect(state(tree).installState).toBe('installed');
    });

    it('keeps known catalog rows stable while a background refresh is pending', async () => {
        const pending = createDeferred<unknown>();
        let lists = 0;
        respond = request => isPackStatus(request) ? modelStatus([])
            : ++lists === 1 ? modelList([status(STT_PACK, { installState: 'installed' })]) : pending.promise;
        const tree = await mount();
        const known = state(tree).statuses;
        let refresh!: Promise<void>;
        await act(async () => { refresh = state(tree).refresh(); });
        await settle();
        expect(state(tree)).toMatchObject({ installState: 'installed', loading: false });
        expect(state(tree).statuses).toBe(known);
        await act(async () => { pending.resolve(modelList([status(STT_PACK, { installState: 'installed' })])); await refresh; });
    });

    it('rejects a second model mutation while the current action is still in flight', async () => {
        const pending = createDeferred<unknown>();
        const defaultReply = respond;
        respond = (request, context) => request.method.endsWith('.install') ? pending.promise : defaultReply(request, context);
        const tree = await mount();
        const { action } = await start(tree);
        await act(async () => state(tree).install(STT_PACK));
        expect(mutations()).toHaveLength(1);
        expect(state(tree).actionPackId).toBe(STT_PACK);
        await act(async () => { pending.resolve(installed()); await action; });
    });

    it('owns the catalog mutation while an install prerequisite is being reviewed', async () => {
        catalogReply([externalStatus(), status(STT_PACK, { installState: 'installed' })]);
        const tree = await mount();
        const { action } = await start(tree, 'install', EXTERNAL_PACK);
        expect(state(tree).actionPackId).toBe(EXTERNAL_PACK);
        await act(async () => state(tree).remove(STT_PACK));
        expect(nativeAlert).toHaveBeenCalledOnce();
        expect(mutations()).toHaveLength(0);
        await act(async () => { chooseNativeConfirmation(false); await action; });
        expect(state(tree).actionPackId).toBeNull();
        expect(mutations()).toHaveLength(0);
    });

    it('does not accept or install through a stale license review after machine replacement', async () => {
        const model = externalStatus(true);
        respond = request => {
            const catalog = answerVoiceModelCatalogRpcRequest(request,
                [request.method.startsWith('machine-b:') ? { ...model, installState: 'installed' } : model]);
            if (catalog) return catalog;
            throw new Error(`Unexpected model RPC: ${request.method}`);
        };
        const tree = await mount({ refreshKey: 'machine-a' });
        const { action } = await start(tree, 'install', EXTERNAL_PACK);
        expect(nativeAlert).toHaveBeenCalledOnce();
        setMachine('machine-b');
        await act(async () => tree.update(<TestHarness refreshKey="machine-b" />));
        await settle();
        expect(state(tree).statuses.find((row: DaemonVoiceInferenceModelStatus) => row.packId === EXTERNAL_PACK).installState).toBe('installed');
        await act(async () => { chooseNativeConfirmation(true); await action; });
        expect(mutations()).toHaveLength(0);
        expect(state(tree).statuses.find((row: DaemonVoiceInferenceModelStatus) => row.packId === EXTERNAL_PACK).installState).toBe('installed');
    });

    it('settles a completed mutation without waiting for a slow status refresh', async () => {
        const pending = createDeferred<unknown>();
        let lists = 0;
        let mutationFailed = false;
        respond = request => {
            if (request.method.endsWith('.status')) return mutationFailed
                ? pending.promise.then(value => DaemonVoiceInferenceModelsStatusResponseSchema.parse(value)) : modelStatus([status()]);
            if (request.method.endsWith('.install')) {
                mutationFailed = true;
                return DaemonVoiceInferenceModelsInstallResponseSchema.parse({ ok: false, error: 'daemon model request failed', errorCode: 'internal_error' });
            }
            return ++lists === 1 ? modelList([status()]) : pending.promise;
        };
        const tree = await mount();
        const { action } = await start(tree);
        let settled = false;
        void action.then(() => { settled = true; });
        await settle();
        expect(settled).toBe(true);
        expect(state(tree)).toMatchObject({ actionPackId: null, actionError: { packId: STT_PACK, operation: 'install', errorCode: 'internal_error', message: 'daemon model request failed' } });
        expect(listingRequests()).toHaveLength(2);
        await act(async () => pending.resolve(modelList([status()])));
        await settle();
        expect(state(tree).actionError.packId).toBe(STT_PACK);
    });

    it('cancels the exact active install through its caller signal without retaining an action error', async () => {
        const pending = createDeferred<unknown>();
        const defaultReply = respond;
        respond = (request, context) => request.method.endsWith('.install') ? pending.promise : defaultReply(request, context);
        const tree = await mount();
        const { action } = await start(tree);
        expect(observedSignals).toHaveLength(1);
        await act(async () => { state(tree).cancel(); await action; });
        expect(observedSignals[0].aborted).toBe(true);
        expect(state(tree)).toMatchObject({ actionPackId: null, actionError: null });
        pending.resolve(installed());
    });

    it('clears a retained install failure when authoritative status later reports installed', async () => {
        const pending = createDeferred<unknown>();
        let lists = 0;
        let mutationFailed = false;
        respond = request => {
            if (request.method.endsWith('.status')) return mutationFailed
                ? pending.promise.then(value => DaemonVoiceInferenceModelsStatusResponseSchema.parse(value)) : modelStatus([status()]);
            if (request.method.endsWith('.install')) {
                mutationFailed = true;
                return DaemonVoiceInferenceModelsInstallResponseSchema.parse({ ok: false, error: 'daemon model request failed', errorCode: 'request_timeout' });
            }
            return ++lists === 1 ? modelList([status()]) : pending.promise;
        };
        const tree = await mount();
        const { action } = await start(tree);
        await act(async () => action);
        expect(state(tree).actionError.packId).toBe(STT_PACK);
        await act(async () => pending.resolve(modelList([status(STT_PACK, { installState: 'installed' })])));
        await settle();
        expect(state(tree).actionError).toBeNull();
    });

    it('ignores a late mutation result from a previously selected execution machine', async () => {
        const pending = createDeferred<unknown>();
        const defaultReply = respond;
        respond = (request, context) => request.method.endsWith('.install') ? pending.promise : defaultReply(request, context);
        const screen = await renderScreen(<TestHarness refreshKey="machine-a" />);
        const { tree } = screen;
        await settle();
        const { action } = await start(tree);
        expect(state(tree).actionPackId).toBe(STT_PACK);
        setMachine('machine-b');
        await screen.update(<TestHarness refreshKey="machine-b" />);
        await settle();
        expect(state(tree).actionPackId).toBeNull();
        expect(observedSignals[0].aborted).toBe(true);
        await act(async () => { pending.resolve(DaemonVoiceInferenceModelsInstallResponseSchema.parse({ ok: false, error: 'daemon model request failed', errorCode: 'internal_error' })); await action; });
        expect(state(tree).actionError).toBeNull();
        expect(listingRequests()).toHaveLength(2);
    });

    it('keeps the admitted download when catalog reads are disabled', async () => {
        const pending = createDeferred<unknown>();
        const defaultReply = respond;
        respond = (request, context) => request.method.endsWith('.install') ? pending.promise : defaultReply(request, context);
        const screen = await renderScreen(<TestHarness enabled />);
        const { tree } = screen;
        await settle();
        const { action } = await start(tree);
        await screen.update(<TestHarness enabled={false} />);
        expect(observedSignals[0].aborted).toBe(false);
        await act(async () => { pending.resolve(installed()); await action; });
        expect(listingRequests()).toHaveLength(1);
        expect(state(tree).actionPackId).toBeNull();
    });

    it('finishes an admitted download after the catalog unmounts and shows it on return', async () => {
        const pending = createDeferred<unknown>();
        const admitted = createDeferred<AbortSignal>();
        const defaultReply = respond;
        let installedOnMachine = false;
        respond = (request, context) => {
            if (request.method.endsWith('.install')) {
                admitted.resolve(context.signal);
                return pending.promise.then(result => {
                    if (!context.signal.aborted) installedOnMachine = true;
                    return result;
                });
            }
            return installedOnMachine
                ? answerVoiceModelCatalogRpcRequest(request, [status(STT_PACK, { installState: 'installed' })])
                : defaultReply(request, context);
        };
        const tree = await mount({ refreshKey: 'machine-a' });
        const { action } = await start(tree);
        const signal = await Promise.race([admitted.promise, action.then(() => null)]);
        expect(signal, JSON.stringify(state(tree).actionError)).not.toBeNull();
        await act(async () => tree.unmount());
        expect(signal?.aborted).toBe(false);
        await act(async () => { pending.resolve(installed()); await action; });
        const reopened = await mount({ refreshKey: 'machine-a' });
        expect(state(reopened).installState).toBe('installed');
        expect(mutations()).toHaveLength(1);
    });

    it('does not invalidate a committed action from a suspended replacement render that never commits', async () => {
        vi.useFakeTimers();
        const pending = createDeferred<unknown>();
        const defaultReply = respond;
        respond = (request, context) => request.method.endsWith('.install') ? pending.promise : defaultReply(request, context);
        const neverCommits = createDeferred<never>();
        const screen = await renderScreen(<React.Suspense fallback={React.createElement('Fallback')}><TestHarness refreshKey="machine-a" /></React.Suspense>);
        const { tree } = screen;
        await settle();
        const { action } = await start(tree);
        let replacement!: Promise<void>;
        React.startTransition(() => { replacement = screen.update(<React.Suspense fallback={React.createElement('Fallback')}>
            <TestHarness refreshKey="machine-b" suspendAfterHook={neverCommits.promise} />
        </React.Suspense>); });
        await replacement;
        expect(tree.root.findAllByType('Fallback')).toHaveLength(0);
        expect(observedSignals[0].aborted).toBe(false);
        await act(async () => { pending.resolve(installed()); await action; });
        await settle();
        expect(state(tree).installState).toBe('installed');
        expect(listingRequests()).toHaveLength(1);
        expect(listingRequests().every(request => request.method.startsWith('machine-a:'))).toBe(true);
    });

    it('does not disable a committed action from a suspended disabled render that never commits', async () => {
        vi.useFakeTimers();
        const pending = createDeferred<unknown>();
        const defaultReply = respond;
        respond = (request, context) => request.method.endsWith('.install') ? pending.promise : defaultReply(request, context);
        const neverCommits = createDeferred<never>();
        const screen = await renderScreen(<React.Suspense fallback={React.createElement('Fallback')}><TestHarness refreshKey="machine-a" enabled /></React.Suspense>);
        const { tree } = screen;
        await settle();
        const { action } = await start(tree);
        let replacement!: Promise<void>;
        React.startTransition(() => { replacement = screen.update(<React.Suspense fallback={React.createElement('Fallback')}>
            <TestHarness refreshKey="machine-a" enabled={false} suspendAfterHook={neverCommits.promise} />
        </React.Suspense>); });
        await replacement;
        expect(tree.root.findAllByType('Fallback')).toHaveLength(0);
        expect(observedSignals[0].aborted).toBe(false);
        await act(async () => { pending.resolve(installed()); await action; });
        await settle();
        expect(state(tree).installState).toBe('installed');
        expect(listingRequests()).toHaveLength(1);
    });
});
