import React from 'react';

import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMachineFixture, createPlainMachineRowFixture, renderScreen, standardCleanup, waitForTestEvent } from '@/dev/testkit';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { getLanguageDisplayNameForCode } from '@/constants/Languages';
import { t } from '@/text';
import { DaemonVoiceInferenceModelStatusSchema, DaemonVoiceInferenceModelsListResponseSchema,
    DaemonVoiceInferenceModelsStatusResponseSchema } from '@happier-dev/protocol/daemon/voiceInference';

vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
const account = createProviderSettingsAccountHarness();
const remoteStatus = DaemonVoiceInferenceModelStatusSchema.parse({
    packId: 'acme.voice/tts-pack', pluginIdentity: { pluginId: 'acme.voice', packId: 'tts-pack' },
    kind: 'tts_sherpa', model: 'kokoro', version: '1', executionSupport: ['daemon'],
    installState: 'installed', progress: null, lastError: null, updatedAtMs: 1,
    voices: [{ id: 'calm', title: 'Calm' }, { id: 'bright', title: 'Bright' }], defaultVoiceId: 'bright',
});
installSessionActionRpcBoundary(async request => {
    if (request.method.endsWith(':daemon.inference.models.list')) {
        return DaemonVoiceInferenceModelsListResponseSchema.parse({ ok: true, models: [remoteStatus] });
    }
    if (request.method.endsWith(':daemon.inference.models.status')) {
        return DaemonVoiceInferenceModelsStatusResponseSchema.parse({ ok: true, models: [remoteStatus] });
    }
    throw new Error(`Unexpected model catalog RPC: ${request.method}`);
});

vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

vi.mock('@expo/vector-icons', async () =>
    (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { Slider } = await import('@/components/ui/forms/Slider');
const { SegmentedChoiceItem } = await import('@/components/ui/lists/SegmentedChoiceItem');
const { DaemonVoiceInferenceExecutionChoice } = await import('@/voice/settings/panels/daemonInference/DaemonVoiceInferenceExecutionChoice');
const { SelectedDaemonModelPackRow } = await import('@/voice/settings/panels/modelCatalog/DaemonModelPackRow');
const { DaemonVoiceModelCatalogProvider } = await import('@/voice/settings/panels/modelCatalog/DaemonVoiceModelCatalogContext');
const { useDaemonVoiceModelCatalogState } = await import('@/voice/settings/panels/modelCatalog/useDaemonVoiceModelCatalogState');
const { LocalNeuralTtsSettings } = await import('./LocalNeuralTtsSettings.web');
beforeEach(async () => {
    const scope = await account.restore({ settings: { experiments: true,
        featureToggles: { 'voice.agent': true, 'execution.runs': true, 'voice.daemonInference': true },
        voice: { providerId: 'local_conversation', executionMachine: { mode: 'fixed', machineId: 'tts-machine' } },
    }, machines: [createMachineFixture({ id: 'tts-machine', activeAt: Date.now() })],
    features: createRootLayoutFeaturesResponse({ features: {
        voice: { enabled: true },
        machines: { enabled: true, liveStream: { ...createRootLayoutFeaturesResponse().features.machines.liveStream, enabled: true, serverRouted: { enabled: true } } },
    }, capabilities: { machines: { ...createRootLayoutFeaturesResponse().capabilities.machines, liveStream: { serverRouted: { disabledReason: null, caps: {
        maxBitrateBps: 64_000, maxFramesPerSecond: 50, maxFrameBytes: 16_000, maxDurationMs: 60_000,
        maxTotalBytes: 1_000_000, maxConcurrentStreamsPerAccount: 2,
        maxConcurrentStreamsPerSocket: 1, maxConcurrentStreamsPerMachine: 1,
    } } } } } }), });
    const machine = createPlainMachineRowFixture({ id: 'tts-machine', accountId: scope.accountId });
    account.home.answer(scope.serverId, '/v1/machines/tts-machine', { body: { machine } });
    account.home.answer(scope.serverId, '/v1/machines/tts-machine/access', { body: {
        machineId: machine.id, custodian: machine.access!.custodian, access: machine.access,
        canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
    } });
});
afterEach(async () => { standardCleanup(); await account.reset(); });

describe('LocalNeuralTtsSettings (web)', () => {
    it.each([null, 1, Number.NaN])('shows effective default speed for %s and preserves the pack and voice when changed', async (storedSpeed) => {
        const { LocalNeuralTtsSettings } = await import('./LocalNeuralTtsSettings.web');
        const cfgKokoro = { model: 'kokoro' as const, assetId: 'acme.voice/tts-pack', voiceId: 'bright',
            speed: storedSpeed, execution: 'daemon' as const };
        const setKokoro = vi.fn();
        const { tree } = await renderScreen(<LocalNeuralTtsSettings
            cfgKokoro={cfgKokoro}
            setKokoro={setKokoro}
            networkTimeoutMs={15_000}
        />);
        // Speed is the shared slider; a drag previews and commits once, on release (B2).
        const speed = tree.root.findByType(Slider);
        expect(speed.props.value).toBe(1);
        expect(setKokoro).not.toHaveBeenCalled();
        await act(async () => { speed.props.onValuePreview?.(1.1); });
        expect(setKokoro).not.toHaveBeenCalled();
        await act(async () => { speed.props.onValueChange(1.2); });
        expect(setKokoro).toHaveBeenCalledTimes(1);
        expect(setKokoro).toHaveBeenCalledWith({ ...cfgKokoro, speed: 1.2 });
    });

    it('preserves the displayed device choice on speed edits and changes it on explicit selection', async () => {
        const { LocalNeuralTtsSettings } = await import('./LocalNeuralTtsSettings.web');

        const cfgKokoro = { model: 'kokoro' as const, assetId: 'kokoro-82m-v1.0-onnx-q8-wasm',
            voiceId: 'af_heart', speed: 1, execution: 'device' as const };
        const setKokoro = vi.fn();
        const screen = await renderScreen(React.createElement(LocalNeuralTtsSettings, {
            cfgKokoro,
            setKokoro,
            networkTimeoutMs: 15_000,
            popoverBoundaryRef: null,
        }));
        const { tree } = screen;

        const executionDropdown = tree.root.findByType(DaemonVoiceInferenceExecutionChoice);
        expect(executionDropdown.props.execution).toBe('device');
        expect(executionDropdown.props.allowDeviceSelection).toBe(false);
        const segments = executionDropdown.findByType(SegmentedChoiceItem);
        expect(segments.props.value).toBe('device');
        expect(tree.root.findAllByType(SelectedDaemonModelPackRow)).toHaveLength(0);
        expect(tree.root.findAllByType(DropdownMenu).some((node) =>
            node.props.itemTrigger?.title === t('settingsVoice.local.kokoro.voice.titleWeb'))).toBe(false);
        await act(async () => { tree.root.findByType(Slider).props.onValueChange(1.2); });
        expect(setKokoro).toHaveBeenLastCalledWith({ ...cfgKokoro, speed: 1.2 });
        await act(async () => { segments.props.onChange('daemon'); });
        expect(setKokoro).toHaveBeenLastCalledWith({ ...cfgKokoro, execution: 'daemon' });
        await screen.update(<LocalNeuralTtsSettings cfgKokoro={{ ...cfgKokoro, execution: 'daemon' }}
            setKokoro={setKokoro} networkTimeoutMs={15_000} popoverBoundaryRef={null} />);

        const daemonModelSections = tree.root.findAllByType(SelectedDaemonModelPackRow);
        expect(daemonModelSections).toHaveLength(1);
        expect(daemonModelSections[0]?.props.packId).toBe('kokoro-82m-v1.0-onnx-q8-wasm');
        expect(daemonModelSections[0]?.props.kind).toBe('tts_sherpa');
        const voiceMenu = tree.root.findAllByType(DropdownMenu).find(node =>
            node.props.itemTrigger?.title === t('settingsVoice.local.kokoro.voice.titleWeb'));
        expect(voiceMenu?.props.itemTrigger?.subtitle).toBe(getLanguageDisplayNameForCode('en'));
        expect(tree.root.findAll((node) => node.props?.title === t('settingsVoice.local.kokoro.model.title'))).toHaveLength(0);
        expect(tree.root.findAll((node) => node.props?.title === t('settingsVoice.local.kokoro.web.cache.title'))).toHaveLength(0);
        expect(tree.root.findAll((node) => node.props?.title === t('settingsVoice.local.kokoro.runtime.title'))).toHaveLength(0);
        expect(tree.root.findAll((node) => node.props?.title === t('settingsVoice.local.kokoro.assetPack.title'))).toHaveLength(0);
    });

    it('keeps daemon-relevant controls and changes the selected voice without replacing pack, speed or execution', async () => {
        const cfgKokoro = { model: 'kokoro' as const, assetId: 'acme.voice/tts-pack', voiceId: 'bright',
            speed: 1.2, execution: 'auto' as const };
        const setKokoro = vi.fn();
        function DaemonSettings() {
            const controller = useDaemonVoiceModelCatalogState({ refreshKey: 'tts-machine' });
            return <DaemonVoiceModelCatalogProvider value={controller}>
                <LocalNeuralTtsSettings cfgKokoro={cfgKokoro} setKokoro={setKokoro}
                    networkTimeoutMs={15_000} popoverBoundaryRef={null} />
            </DaemonVoiceModelCatalogProvider>;
        }
        const screen = await renderScreen(<DaemonSettings />);
        const { tree } = screen;
        const voiceMenu = () => tree.root.findAllByType(DropdownMenu).find(node =>
            node.props.itemTrigger?.title === t('settingsVoice.local.kokoro.voice.titleWeb'))!;
        await waitForTestEvent(screen.subscribe, () => voiceMenu().props.items.map((item: { id: string }) => item.id),
            ids => ids.length === 2 && ids[0] === 'calm' && ids[1] === 'bright');

        const dropdowns = tree.root.findAllByType(DropdownMenu).filter((node) =>
            node.props.itemTrigger?.title !== t('settingsVoice.local.daemonInference.execution.title'));
        expect(dropdowns).toHaveLength(1);
        expect(dropdowns[0]?.props.itemTrigger?.title).toBe(t('settingsVoice.local.kokoro.voice.titleWeb'));
        expect(dropdowns[0]?.props.itemTrigger?.subtitle).toBe(t('settingsVoice.local.kokoro.voice.subtitleWeb'));
        expect(tree.root.findAllByType(Slider)).toHaveLength(1);
        expect(voiceMenu().props.selectedId).toBe('bright');
        expect(setKokoro).not.toHaveBeenCalled();
        await act(async () => { voiceMenu().props.onSelect('calm'); });
        expect(setKokoro).toHaveBeenCalledWith({ ...cfgKokoro, voiceId: 'calm' });
    });

    it('renders the exact selected daemon pack catalog and shows its default as selected for a retired stored voice', async () => {
        function DaemonSettings({ voiceId }: { voiceId: string | null }) {
            const controller = useDaemonVoiceModelCatalogState({ refreshKey: 'tts-machine' });
            return <DaemonVoiceModelCatalogProvider value={controller}>
                <LocalNeuralTtsSettings
                    cfgKokoro={{ model: 'kokoro', assetId: 'acme.voice/tts-pack', voiceId, speed: 1, execution: 'daemon' }}
                    setKokoro={vi.fn()}
                    networkTimeoutMs={15_000}
                    popoverBoundaryRef={null}
                />
            </DaemonVoiceModelCatalogProvider>;
        }
        const render = async (voiceId: string | null) => {
            const screen = await renderScreen(<DaemonSettings voiceId={voiceId} />);
            const menu = () => screen.tree.root.findAllByType(DropdownMenu).find(node =>
                node.props.itemTrigger?.title === t('settingsVoice.local.kokoro.voice.titleWeb'))!;
            await waitForTestEvent(screen.subscribe, () => menu().props.items.map((item: { id: string }) => item.id),
                ids => ids.length === 2 && ids[0] === 'calm' && ids[1] === 'bright');
            expect(menu().props.items.map((item: { id: string }) => item.id)).toEqual(['calm', 'bright']);
            return menu();
        };

        const defaulted = await render(null);
        expect(defaulted.props.items.map((item: { id: string }) => item.id)).toEqual(['calm', 'bright']);
        expect(defaulted.props.selectedId).toBe('bright');

        const retired = await render('retired');
        expect(retired.props.items.map((item: { id: string }) => item.id)).toEqual(['calm', 'bright']);
        expect(retired.props.selectedId).toBe('bright');
        const firstItem = retired.props.items[0];
        const detailFormatter = retired.props.itemTrigger?.detailFormatter;
        if (!firstItem || !detailFormatter) throw new Error('Voice selection detail missing');
        expect(detailFormatter(firstItem)).toBe('Bright');
    });
});
