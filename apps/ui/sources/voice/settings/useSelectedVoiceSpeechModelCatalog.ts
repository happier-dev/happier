import type { VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { useVoiceExecutionMachineSelection } from '@/voice/credentials/useExecutionMachinePresentation';
import { projectVoiceDictationRuntimeSettings } from '@/voice/dictation/voiceDictationRuntimeSettings';
import { parseLocalVoiceSttSettings, parseLocalVoiceTtsSettings, resolveLocalVoiceAdapterSettingsFromVoice } from '@/voice/local/localVoiceSettings';
import { resolveLocalNeuralExecutionPolicy } from '@/voice/runtime/daemonInference/daemonVoiceInferencePolicy';
import { useDaemonVoiceModelCatalogState } from '@/voice/settings/panels/modelCatalog/useDaemonVoiceModelCatalogState';

/** Observe the speech roles admission selects, independently of the conversation service. */
export function useSelectedVoiceSpeechModelCatalog(voice: VoiceSettings, options: Readonly<{
    purpose: 'conversation' | 'dictation';
    probeMachine: boolean;
}>) {
    const executionMachine = useVoiceExecutionMachineSelection();
    const dictation = options.purpose === 'dictation' ? projectVoiceDictationRuntimeSettings({ voice }) : null;
    const speechVoice = dictation?.settings.voice ?? voice;
    const { config } = resolveLocalVoiceAdapterSettingsFromVoice(speechVoice);
    const activeLocalStt = parseLocalVoiceSttSettings(config.stt);
    const activeLocalTts = parseLocalVoiceTtsSettings(config.tts);
    const requiresDaemonSttModel = dictation?.source !== 'hosted' && activeLocalStt.provider === 'local_neural'
        && resolveLocalNeuralExecutionPolicy({ requestedExecution: activeLocalStt.localNeural.execution }).preferredExecution === 'daemon';
    const requiresDaemonTtsModel = options.purpose === 'conversation' && activeLocalTts.provider === 'local_neural'
        && resolveLocalNeuralExecutionPolicy({ requestedExecution: activeLocalTts.localNeural.execution }).preferredExecution === 'daemon';
    const daemonModelCatalog = useDaemonVoiceModelCatalogState({
        enabled: options.probeMachine && (requiresDaemonSttModel || requiresDaemonTtsModel),
        refreshKey: executionMachine.machineId,
    });
    return { executionMachine, activeLocalStt, activeLocalTts, requiresDaemonSttModel, requiresDaemonTtsModel, daemonModelCatalog };
}
