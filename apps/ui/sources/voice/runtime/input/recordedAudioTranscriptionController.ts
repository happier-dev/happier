import { normalizeRecognizedTranscriptText } from '@/voice/transcript/normalizeRecognizedTranscriptText';
import { VoiceProviderOperationErrorCodeSchema } from '@happier-dev/protocol/voice/providerOperations';
import { readMachineRequestReachabilityFailureCodeV1 } from '@happier-dev/protocol/machines/machineReachabilityV1';
import { MACHINE_RPC_UNREACHABLE_ERROR_CODE, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { SERVER_UNREACHABLE_ERROR_CODE } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { readSafeVoiceRuntimeFailureCode } from '@/voice/runtime/voiceRuntimeFailureCode';
import { isVoiceHomeUnreachableFailure } from '@/voice/runtime/voiceHomeUnreachableFailure';
import { DAEMON_VOICE_INFERENCE_CLIENT_ERROR_CODES } from '@/voice/runtime/daemonInference/daemonVoiceInferenceErrors';
import { prepareDaemonVoiceInferenceSttSource } from '@/voice/input/prepareDaemonVoiceInferenceSttSource';
import {
  parseLocalVoiceSttSettings,
  resolveLocalVoiceAdapterSettings,
  resolveLocalVoiceRecognitionLanguage,
} from '@/voice/local/localVoiceSettings';
import { isRuntimeFeatureEnabled } from '@/sync/domains/features/featureDecisionInputs';
import type { FeatureLocalPolicySettings } from '@/sync/domains/features/featureLocalPolicy';
import { DaemonVoiceInferenceClient } from '@/voice/runtime/daemonInference/DaemonVoiceInferenceClient';
import { DaemonSttController } from '@/voice/runtime/daemonInference/DaemonSttController';
import { resolveDaemonVoiceInferenceExecution } from '@/voice/runtime/daemonInference/daemonVoiceInferencePolicy';
import { createBundledSpeechRuntime } from '@/voice/runtime/bundledSpeech/bundledSpeechRuntime';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { readBundledSpeechSettingsDescriptorFromEntry } from '@/voice/settings/panels/bundledSpeech/descriptor';
import { readVoiceProviderSettingsConfig, voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';

export class MissingBundledSpeechCredentialError extends Error {
  readonly providerId: string;

  constructor(providerId: string) {
    super('missing_bundled_speech_credential');
    this.name = 'MissingBundledSpeechCredentialError';
    this.providerId = providerId;
  }
}

const RECORDED_AUDIO_STT_FAILURE_CODES: ReadonlySet<string> = new Set([
  ...VoiceProviderOperationErrorCodeSchema.options,
  ...DAEMON_VOICE_INFERENCE_CLIENT_ERROR_CODES,
  'invalid_response',
  'transfer_failed',
  'speech_endpoint_unreachable',
  RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE,
  MACHINE_RPC_UNREACHABLE_ERROR_CODE,
]);

/**
 * Preserve only bounded, protocol/client-owned STT failure codes at the
 * provider-neutral recorded-audio boundary. Arbitrary provider messages stay
 * hidden behind `stt_failed`, while actionable machine/transfer/timeout causes
 * remain observable to the runtime, UI recovery projection, and QA.
 */
export function resolveRecordedAudioTranscriptionFailureReason(error: unknown): string {
  const machineCode = readMachineRequestReachabilityFailureCodeV1(error);
  if (machineCode) return `stt_${machineCode}`;
  const code = readSafeVoiceRuntimeFailureCode(error);
  if (code === 'stt_language_unavailable') return code;
  if (code && RECORDED_AUDIO_STT_FAILURE_CODES.has(code)) return `stt_${code.toLowerCase()}`;
  if (isVoiceHomeUnreachableFailure(error)) return SERVER_UNREACHABLE_ERROR_CODE;
  return 'stt_failed';
}

export type RecordedAudioTranscriptionRequest = Readonly<{
  sessionId?: string | null;
  uri: string;
  webBlob?: Blob | null;
  executionMachineId?: string | null;
  settings: any;
  featureSettings?: FeatureLocalPolicySettings;
  capturePurpose?: 'dictation' | 'conversation';
  signal?: AbortSignal | null;
}>;

export type RecordedAudioTranscriptionController = Readonly<{
  transcribe: (params: RecordedAudioTranscriptionRequest) => Promise<string | null>;
}>;

type RecordedAudioTranscriptionContext = RecordedAudioTranscriptionRequest & Readonly<{
  adapter: any;
  stt: ReturnType<typeof parseLocalVoiceSttSettings>;
}>;

type RecordedAudioSttProviderController = Readonly<{
  transcribe: (params: RecordedAudioTranscriptionContext) => Promise<string | null>;
}>;

async function transcribeWithLocalNeuralRecordedAudio(params: RecordedAudioTranscriptionContext): Promise<string | null> {
  const localNeural = params.stt.localNeural;
  const execution = await resolveDaemonVoiceInferenceExecution({
    requestedExecution: localNeural?.execution ?? 'auto',
    sessionId: params.sessionId ?? null,
    surface: 'stt',
    featureSettings: params.featureSettings,
  });
  if (execution !== 'daemon') {
    return null;
  }

  const packId = typeof localNeural?.assetId === 'string' && localNeural.assetId.trim() ? localNeural.assetId.trim() : null;
  const language = resolveLocalVoiceRecognitionLanguage(params.settings, params.capturePurpose);
  const preparedSource = await prepareDaemonVoiceInferenceSttSource({
    uri: params.uri,
    webBlob: params.webBlob,
  });
  if (params.signal?.aborted) return null;

  const client = params.featureSettings ? new DaemonVoiceInferenceClient({
    isRuntimeFeatureEnabled: input => isRuntimeFeatureEnabled({ ...input, settings: params.featureSettings }),
  }) : undefined;
  const transcription = await new DaemonSttController({ client }).transcribeRecordedAudio({
    sessionId: params.sessionId ?? null,
    machineTarget: params.executionMachineId
      ? { machineId: params.executionMachineId }
      : null,
    source: preparedSource.source,
    inputMimeType: preparedSource.inputMimeType,
    packId,
    language,
    normalization: preparedSource.normalization,
    signal: params.signal,
  });
  return transcription.text.trim() || null;
}

type RecordedAudioSttProvider = RecordedAudioTranscriptionContext['stt']['provider'];

function createDefaultRecordedAudioTranscriptionControllers(): ReadonlyMap<string, RecordedAudioSttProviderController> {
  return new Map<string, RecordedAudioSttProviderController>([
    ['device', { transcribe: async () => null }],
    ['local_neural', { transcribe: transcribeWithLocalNeuralRecordedAudio }],
  ]);
}

async function transcribeWithRegisteredSpeechProvider(input: Readonly<{
  params: RecordedAudioTranscriptionContext;
  providerId: string;
  registry: ReturnType<typeof createDefaultVoiceProviderRegistry>;
  runtime: ReturnType<typeof createBundledSpeechRuntime>;
}>): Promise<string | null> {
  const descriptor = readBundledSpeechSettingsDescriptorFromEntry(
    input.providerId,
    input.registry.get(input.providerId),
  );
  if (!descriptor) {
    throw Object.assign(new Error('voice_stt_provider_unavailable'), { code: 'provider_unavailable' });
  }
  const providerConfig = readVoiceProviderSettingsConfig(
    voiceSettingsParse(input.params.settings?.voice),
    input.providerId,
  );
  try {
    return await input.runtime.transcribeRecordedAudio(input.providerId, {
      uri: input.params.uri,
      webBlob: input.params.webBlob,
      providerConfig,
      ...(input.params.capturePurpose ? { capturePurpose: input.params.capturePurpose } : {}),
      // The attempt already captured its daemon; the registered speech upload
      // must land on that same machine, exactly like the local-neural path.
      originMachineId: input.params.executionMachineId ?? null,
      signal: input.params.signal,
    });
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'credential_unavailable') {
      throw new MissingBundledSpeechCredentialError(input.providerId);
    }
    throw error;
  }
}

export function createRecordedAudioTranscriptionController(options?: Readonly<{
  controllers?: Partial<Record<RecordedAudioSttProvider, RecordedAudioSttProviderController>>;
}>): RecordedAudioTranscriptionController {
  const controllers = new Map(createDefaultRecordedAudioTranscriptionControllers());
  const registry = createDefaultVoiceProviderRegistry();
  const speechRuntime = createBundledSpeechRuntime({ registry });
  for (const [providerId, controller] of Object.entries(options?.controllers ?? {})) {
    if (controller) controllers.set(providerId, controller);
  }

  return {
    transcribe: async (params) => {
      const { config: adapter } = resolveLocalVoiceAdapterSettings(params.settings);
      const stt = parseLocalVoiceSttSettings(adapter?.stt);
      const provider = stt.provider;
      const controller = controllers.get(provider);
      const context = {
        ...params,
        adapter,
        stt,
      };
      const text = controller ? await controller.transcribe(context) : await transcribeWithRegisteredSpeechProvider({
        params: context,
        providerId: provider,
        registry,
        runtime: speechRuntime,
      });
      return normalizeRecognizedTranscriptText(text);
    },
  };
}

export const recordedAudioTranscriptionController = createRecordedAudioTranscriptionController();
