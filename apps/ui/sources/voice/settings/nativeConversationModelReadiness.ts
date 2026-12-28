import type { VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { resolveLocalNeuralSttCaptureSettings } from '@/voice/input/resolveLocalNeuralSttCaptureSettings';
import { resolveKokoroDaemonTtsPackId } from '@/voice/kokoro/assets/resolveKokoroDaemonTtsPackId';
import { parseLocalVoiceSttSettings, parseLocalVoiceTtsSettings, resolveLocalVoiceAdapterSettingsFromVoice } from '@/voice/local/localVoiceSettings';
import { getOptionalNativeModelPackInstaller } from '@/voice/modelPacks/installerHost';
import type { VoiceReadinessFact } from '@/voice/registry/readiness';
import { resolveLocalNeuralExecutionPolicy } from '@/voice/runtime/daemonInference/daemonVoiceInferencePolicy';
import { readNativeSherpaSttPackRefusal } from '@/voice/sherpa/stt/sherpaStreamingSttPacks';

export type NativeConversationModels = Readonly<{
    sttPackId: string | null;
    sttLanguage: string | null;
    ttsPackId: string | null;
}>;

export type NativeConversationModelReadiness = Readonly<Partial<Record<'stt' | 'tts', VoiceReadinessFact>>>;

export function resolveNativeConversationModels(voice: VoiceSettings, platform: string): NativeConversationModels | null {
    if (voice.providerId !== 'local_conversation' || (platform !== 'ios' && platform !== 'android')) return null;
    const { config } = resolveLocalVoiceAdapterSettingsFromVoice(voice);
    const stt = parseLocalVoiceSttSettings(config.stt);
    const tts = parseLocalVoiceTtsSettings(config.tts);
    const runsOnDevice = (execution: typeof stt.localNeural.execution) =>
        resolveLocalNeuralExecutionPolicy({ requestedExecution: execution, platformOs: platform }).preferredExecution === 'device';
    const nativeStt = stt.provider === 'local_neural' && runsOnDevice(stt.localNeural.execution)
        ? resolveLocalNeuralSttCaptureSettings({ voice }) : null;
    const ttsPackId = tts.provider === 'local_neural' && runsOnDevice(tts.localNeural.execution)
        ? resolveKokoroDaemonTtsPackId(tts.localNeural.assetId) : null;
    return nativeStt || ttsPackId
        ? { sttPackId: nativeStt?.packId || null, sttLanguage: nativeStt?.language ?? null, ttsPackId }
        : null;
}

export async function readNativeConversationModelReadiness(
    models: NativeConversationModels | null,
): Promise<NativeConversationModelReadiness | undefined> {
    const installer = models && getOptionalNativeModelPackInstaller();
    if (!installer || !models) return undefined;
    const readPack = async (packId: string): Promise<VoiceReadinessFact> => {
        try {
            return (await installer.getModelPackInstallSummary({ packId })).installed ? 'ready' : 'missing';
        } catch {
            return 'unknown';
        }
    };
    const [stt, tts] = await Promise.all([
        models.sttPackId
            ? readNativeSherpaSttPackRefusal(models.sttPackId, models.sttLanguage) ? 'incompatible' as const : readPack(models.sttPackId)
            : undefined,
        models.ttsPackId ? readPack(models.ttsPackId) : undefined,
    ]);
    return { stt, tts };
}

export function observeNativeConversationModelReadiness(
    models: NativeConversationModels,
    signal: AbortSignal,
    onReadiness: (readiness: NativeConversationModelReadiness | undefined) => void,
): void {
    const installer = getOptionalNativeModelPackInstaller();
    const packIds = [...new Set([models.sttPackId, models.ttsPackId].filter(id => id !== null))];
    if (!installer || packIds.length === 0) return;
    const refresh = () => {
        if (signal.aborted) return;
        void readNativeConversationModelReadiness(models).then(readiness => {
            if (!signal.aborted) onReadiness(readiness);
        });
    };
    void installer.observeModelPackInventory({
        packIds,
        signal,
        onSnapshot: refresh,
        onChange: row => { if (!row.install) refresh(); },
        onError: refresh,
    }).catch(refresh);
}
