import { VoiceLocalSttSchema } from '@/sync/domains/settings/voiceLocalSttSettings';
import { resolveLocalVoiceAdapterSettings, resolveLocalVoiceRecognitionLanguage, resolveLocalVoiceSttRequestedPackId } from '@/voice/local/localVoiceSettings';

export type LocalNeuralSttCaptureSettings = Readonly<{
  packId: string;
  language: string | null;
}>;

function resolveAdapterSettings(settings: any): unknown {
  return resolveLocalVoiceAdapterSettings(settings).config?.stt;
}

export function resolveLocalNeuralSttCaptureSettings(
  settings: unknown,
  capturePurpose: 'dictation' | 'conversation' = 'conversation',
): LocalNeuralSttCaptureSettings {
  let parsed: ReturnType<typeof VoiceLocalSttSchema.parse>;
  try {
    parsed = VoiceLocalSttSchema.parse(resolveAdapterSettings(settings) ?? {});
  } catch {
    parsed = VoiceLocalSttSchema.parse({});
  }

  const packId = resolveLocalVoiceSttRequestedPackId(parsed.localNeural.assetId) ?? '';
  const language = resolveLocalVoiceRecognitionLanguage(settings, capturePurpose);
  return { packId, language };
}
