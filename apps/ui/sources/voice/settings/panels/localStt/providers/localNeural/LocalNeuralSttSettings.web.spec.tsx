import React from 'react';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { act } from 'react-test-renderer';
import { t } from '@/text';
import { getDefaultModelPackId } from '@happier-dev/protocol/modelPacks/catalog';
import { DaemonVoiceInferenceExecutionChoice } from '@/voice/settings/panels/daemonInference/DaemonVoiceInferenceExecutionChoice';
import { SelectedDaemonModelPackRow } from '@/voice/settings/panels/modelCatalog/DaemonModelPackRow';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';

const route = vi.hoisted(() => ({ pathname: '/' }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router'))
    .createExpoRouterMock({ pathname: () => route.pathname }).module);

afterEach(standardCleanup);
beforeEach(() => { route.pathname = '/'; });

const { LocalNeuralSttSettings } = await import('./LocalNeuralSttSettings.web');

describe('LocalNeuralSttSettings (web)', () => {
    it('allows choosing the smaller June pack without changing execution or language', async () => {
        route.pathname = SETTINGS_ROUTES.voiceDictation;
        const cfg = { provider: 'local_neural' as const, localNeural: {
            assetId: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8', language: 'fr', execution: 'daemon' as const,
        } };
        const setCfg = vi.fn();
        const { tree } = await renderScreen(<LocalNeuralSttSettings cfg={cfg} setCfg={setCfg} />);
        const picker = tree.root.findAllByType(DropdownMenu).find(node => node.props.selectedId === cfg.localNeural.assetId);
        expect(picker).toBeDefined();
        expect(picker!.props.items.some((item: { id: string }) => item.id === cfg.localNeural.assetId)).toBe(true);
        const june = 'sherpa-onnx-streaming-zipformer-en-2023-06-26';
        expect(picker!.props.items.some((item: { id: string }) => item.id === june)).toBe(true);
        await act(async () => { picker!.props.onSelect(june); });
        expect(setCfg).toHaveBeenCalledTimes(1);
        expect(setCfg).toHaveBeenCalledWith({ ...cfg, localNeural: { ...cfg.localNeural, assetId: june } });
    });
    it('offers a whole-utterance model for conversations after the live ones, and runs it on the computer', async () => {
        const cfg = { provider: 'local_neural' as const, localNeural: {
            assetId: 'sherpa-onnx-streaming-zipformer-en-20M-2023-02-17', language: 'en', execution: 'auto' as const,
        } };
        const setCfg = vi.fn();
        const { tree } = await renderScreen(<LocalNeuralSttSettings cfg={cfg} setCfg={setCfg} />);
        const picker = tree.root.findAllByType(DropdownMenu).find(node => node.props.selectedId === cfg.localNeural.assetId)!;
        const items: { id: string; subtitle?: string }[] = picker.props.items;
        const batch = 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8';
        expect(items[0]?.id).toBe(getDefaultModelPackId('stt_sherpa'));
        expect(items.map(item => item.id)).toContain(batch);
        expect(items.find(item => item.id === batch)?.subtitle).toBe(t('settingsVoice.local.models.withoutHandsFree'));
        await act(async () => { picker.props.onSelect(batch); });
        // Automatic means "this phone" on a phone, where this model can't run.
        expect(setCfg).toHaveBeenCalledWith({ ...cfg, localNeural: { ...cfg.localNeural, assetId: batch, execution: 'daemon' } });
    });
    it('changes the daemon recognizer language while retaining its pack and execution target', async () => {
        const cfg = { provider: 'local_neural' as const, localNeural: {
            assetId: 'sherpa-onnx-streaming-zipformer-en-20M-2023-02-17', language: 'en', execution: 'daemon' as const,
        } };
        const setCfg = vi.fn();
        const { tree } = await renderScreen(<LocalNeuralSttSettings cfg={cfg} setCfg={setCfg} />);
        const language = tree.root.findAll((node) => node.props.itemTrigger?.title === t('settingsVoice.local.localNeuralStt.language.title')
            && typeof node.props.onSelect === 'function')[0];
        expect(language).toBeDefined();
        await act(async () => { language!.props.onSelect('fr'); });
        expect(setCfg).toHaveBeenCalledWith({ ...cfg, localNeural: { ...cfg.localNeural, language: 'fr' } });
    });
    it('shows daemon inference controls for the default web auto execution path', async () => {
        const { LocalNeuralSttSettings } = await import('./LocalNeuralSttSettings.web');

        const { tree } = await renderScreen(
            <LocalNeuralSttSettings
                cfg={{
                    provider: 'local_neural',
                    localNeural: {
                        assetId: 'sherpa-onnx-streaming-zipformer-en-20M-2023-02-17',
                        language: 'en',
                        execution: 'auto',
                    },
                }}
                setCfg={vi.fn()}
                popoverBoundaryRef={null}
            />,
        );

        // Two or three short places to run: a segmented choice, all visible (B3).
        const segmented = tree.root.findByType(DaemonVoiceInferenceExecutionChoice).findByType(SegmentedChoiceItem);
        expect(segmented.props.value).toBe('auto');
        expect(segmented.props.options.map((option: { id: string }) => option.id)).toEqual(['auto', 'daemon']);
        const daemonModelSection = tree.root.findAllByType(SelectedDaemonModelPackRow);
        expect(daemonModelSection).toHaveLength(1);
        expect(daemonModelSection[0]?.props.packId).toBe('sherpa-onnx-streaming-zipformer-en-20M-2023-02-17');
        expect(daemonModelSection[0]?.props.kind).toBe('stt_sherpa');
    });

    it('preserves stored web device authority while hiding device selection', async () => {
        const { LocalNeuralSttSettings } = await import('./LocalNeuralSttSettings.web');

        const { tree } = await renderScreen(
            <LocalNeuralSttSettings
                cfg={{
                    provider: 'local_neural',
                    localNeural: {
                        assetId: 'sherpa-onnx-streaming-zipformer-en-20M-2023-02-17',
                        language: 'en',
                        execution: 'device',
                    },
                }}
                setCfg={vi.fn()}
                popoverBoundaryRef={null}
            />,
        );

        const executionDropdown = tree.root.findByType(DaemonVoiceInferenceExecutionChoice);
        expect(executionDropdown.props.execution).toBe('device');
        expect(executionDropdown.props.allowDeviceSelection).toBe(false);
        expect(executionDropdown.findByType(SegmentedChoiceItem).props.value).toBe('daemon');
        expect(tree.root.findAllByType(SelectedDaemonModelPackRow)).toHaveLength(1);
    });
});
