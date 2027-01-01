import { Platform } from 'react-native';
import { resolveVoiceSpeechSettingsCorrespondence } from '@happier-dev/protocol/plugins/contributions/voice';
import { resolveVoiceSpeechSynthesisInputLimits } from '@happier-dev/protocol/voice/speech';
import { batchSpeechTextForSynthesis } from '@happier-dev/protocol/voice/speechText';
import type { VoiceProviderSettingsJsonValueV1 } from '@happier-dev/protocol/voice/realtime/providerSettings';
import type { SessionVoicePreferenceV1 } from '@happier-dev/protocol/sessions/instructions/sessionVoicePreferenceV1';
import { readSessionVoiceSettingFieldV1 } from '@happier-dev/protocol/sessions/instructions/sessionVoicePreferenceV1';
import type { VoiceConversationInUseVoice } from '@happier-dev/protocol/actions/voiceConversationActionFamily';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { resolveSessionVoicePreference } from '@/voice/settings/resolveSessionVoicePreference';

import { storage } from '@/sync/domains/state/storage';
import { resolveLocalVoiceRecognitionLanguage } from '@/voice/local/localVoiceSettings';
import { runtimeFetch } from '@/utils/system/runtimeFetch';
import { guessAudioMimeType } from '@/voice/input/guessAudioMimeType';
import { playAudioBytesWithStopper } from '@/voice/output/playAudioBytesWithStopper';
import type { VoiceProviderRegistry } from '@/voice/registry/providerRegistry';
import { bundledSpeechDaemonClient } from '@/voice/credentials/bundledSpeechClient';
import { createVoicePlaybackController, registerNestedPlayback, type VoicePlaybackStopperRegistrar } from '@/voice/runtime/playback/VoicePlaybackController';

type BundledSpeechClient = Pick<typeof bundledSpeechDaemonClient, 'transcribe' | 'synthesize'>
  & Partial<Pick<typeof bundledSpeechDaemonClient, 'fetchCatalog' | 'bindOperation'>>;

export type BundledSpeechPreparation = Readonly<{
  targetSessionAddress: SessionAddress | null;
  preference: SessionVoicePreferenceV1 | null;
  isCurrent(): boolean;
  onVoiceApplied?(voice: VoiceConversationInUseVoice | null): void;
}>;

function createRuntimeError(code: 'provider_unavailable' | 'provider_settings_invalid' | 'unsupported_audio'): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

function normalizeMimeType(value: string): 'audio/wav' | 'audio/mpeg' | 'audio/mp4' | 'audio/webm' | 'audio/ogg' {
  const normalized = value.split(';', 1)[0]?.trim().toLowerCase();
  if (normalized === 'audio/wav' || normalized === 'audio/mpeg' || normalized === 'audio/mp4'
    || normalized === 'audio/webm' || normalized === 'audio/ogg') return normalized;
  throw createRuntimeError('unsupported_audio');
}

function isVoiceProviderSettingsJsonObject(
  value: VoiceProviderSettingsJsonValueV1,
): value is Readonly<Record<string, VoiceProviderSettingsJsonValueV1>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function createBundledSpeechRuntime(input: Readonly<{
  registry: VoiceProviderRegistry;
  client?: BundledSpeechClient;
  platformOs?: string;
  fetchImpl?: typeof runtimeFetch;
  play?: typeof playAudioBytesWithStopper;
}>) {
  // A default transcription controller is constructed during sync bootstrap.
  // Resolve its speech client when used, after the dependency graph is ready.
  const getClient = () => input.client ?? bundledSpeechDaemonClient;
  const entries = input.registry.list().flatMap((entry) =>
    entry.kind === 'voice.speech-engine.v1' && entry.declaration?.kind === 'speech' ? [entry] : [],
  );
  const providerIdsForRole = (role: 'stt' | 'tts') => Object.freeze(entries
    .filter((entry) => entry.role === role || entry.role === 'both')
    .map((entry) => entry.providerId));
  const sttIds = providerIdsForRole('stt');
  const ttsIds = providerIdsForRole('tts');
  const readDescriptor = (providerId: string, role: 'stt' | 'tts') => {
    const contribution = input.registry.get(providerId);
    if (!contribution || contribution.kind !== 'voice.speech-engine.v1'
      || (contribution.role !== role && contribution.role !== 'both')
      || contribution.declaration?.kind !== 'speech'
      || !contribution.providerSettings) throw createRuntimeError('provider_unavailable');
    return Object.freeze({
      contribution,
      declaration: contribution.declaration,
      settings: contribution.providerSettings,
    });
  };

  return Object.freeze({
    sttProviderIds: () => sttIds,
    ttsProviderIds: () => ttsIds,
    async transcribeRecordedAudio(providerId: string, params: Readonly<{
      uri: string;
      webBlob?: Blob | null;
      providerConfig: unknown;
      capturePurpose?: 'conversation' | 'dictation';
      /** Daemon the originating capture attempt was admitted against. */
      originMachineId?: string | null;
      signal?: AbortSignal | null;
    }>): Promise<string | null> {
      const { contribution, declaration, settings } = readDescriptor(providerId, 'stt');
      const client = getClient();
      const placement = client.bindOperation?.(contribution, params.originMachineId);
      const config = placement?.kind === 'app' ? placement.config : settings.parseStoredConfig(params.providerConfig);
      if (!config || !isVoiceProviderSettingsJsonObject(config)) {
        throw createRuntimeError('provider_settings_invalid');
      }
      let correspondence: ReturnType<typeof resolveVoiceSpeechSettingsCorrespondence>;
      try {
        correspondence = resolveVoiceSpeechSettingsCorrespondence({
          contribution: declaration,
          settings: config,
          ...(placement?.kind === 'app' ? {
            recognitionLanguage: resolveLocalVoiceRecognitionLanguage(storage.getState().settings, params.capturePurpose),
          } : {}),
        });
      } catch {
        throw createRuntimeError('provider_settings_invalid');
      }
      if (!correspondence.transcribe) throw createRuntimeError('provider_settings_invalid');

      let source: { kind: 'native'; uri: string } | { kind: 'memory'; bytes: Uint8Array };
      let mimeType: ReturnType<typeof normalizeMimeType>;
      if (params.webBlob || ((input.platformOs ?? Platform.OS) === 'web' && params.uri.startsWith('blob:'))) {
        const blob = params.webBlob ?? await (await (input.fetchImpl ?? runtimeFetch)(params.uri)).blob();
        mimeType = normalizeMimeType(blob.type || 'audio/webm');
        source = { kind: 'memory', bytes: new Uint8Array(await blob.arrayBuffer()) };
      } else {
        mimeType = normalizeMimeType(guessAudioMimeType(params.uri));
        source = { kind: 'native', uri: params.uri };
      }
      const text = await client.transcribe({
        entry: contribution,
        source,
        mimeType,
        fileName: `recording.${mimeType === 'audio/wav' ? 'wav' : mimeType.split('/')[1]}`,
        correspondence,
        originMachineId: params.originMachineId ?? null,
        ...(params.capturePurpose ? { capturePurpose: params.capturePurpose } : {}),
        signal: params.signal,
      }, placement);
      return text.trim() || null;
    },
    async speak(providerId: string, params: Readonly<{
      text: string;
      readAloudChunkChars?: number;
      readAloud?: import('@/voice/backends/tts/voiceReadAloudAdmission').VoiceReadAloudAdmission;
      providerConfig: unknown;
      preparation?: BundledSpeechPreparation;
      /** The caller already prepares the next sentence while this one plays. */
      playbackQueued?: boolean;
      originMachineId?: string | null;
      registerPlaybackStopper: VoicePlaybackStopperRegistrar;
      onPlaybackStarted?: () => void;
      onPlaybackCancelled?: () => void;
      signal?: AbortSignal | null;
    }>): Promise<void> {
      const { contribution, declaration, settings } = readDescriptor(providerId, 'tts');
      const client = getClient();
      if (params.signal?.aborted || params.preparation?.isCurrent() === false) return;
      const placement = client.bindOperation?.(contribution, params.originMachineId, params.readAloud);
      let config = placement?.kind === 'app' ? placement.config : settings.parseStoredConfig(params.providerConfig);
      if (!config || !isVoiceProviderSettingsJsonObject(config)) {
        throw createRuntimeError('provider_settings_invalid');
      }
      const abortController = new AbortController();
      const playback = createVoicePlaybackController();
      const registerPlaybackOnly = playback.registerStopper.captureAttempt?.() ?? playback.registerStopper;
      const stop = () => {
        abortController.abort();
        playback.interrupt();
      };
      const abortFromSignal = () => stop();
      if (params.signal?.aborted) stop();
      else params.signal?.addEventListener('abort', abortFromSignal, { once: true });

      let clearStopper = () => {};
      try {
        clearStopper = registerNestedPlayback(params.registerPlaybackStopper, playback, stop);
        if (abortController.signal.aborted) return;
        const voiceField = params.preparation ? readSessionVoiceSettingFieldV1(declaration) : null;
        let catalog: readonly Readonly<{ id: string; name: string }>[] | null = null;
        if (params.preparation) {
          if (!params.preparation.isCurrent()) return;
          if (voiceField) {
            try { catalog = await client.fetchCatalog?.(contribution, 'voices', abortController.signal, params.originMachineId, placement) ?? null; }
            catch { if (abortController.signal.aborted) return; }
          }
          if (!params.preparation.isCurrent() || abortController.signal.aborted) return;
          const resolved = resolveSessionVoicePreference({ providerContributionId: providerId,
            declaration, providerConfig: config, preference: params.preparation.preference, catalog });
          if (resolved.kind === 'unavailable') throw createRuntimeError('provider_settings_invalid');
          config = resolved.providerConfig;
        }
        if (!isVoiceProviderSettingsJsonObject(config)) throw createRuntimeError('provider_settings_invalid');
        let correspondence: ReturnType<typeof resolveVoiceSpeechSettingsCorrespondence>;
        try {
          correspondence = resolveVoiceSpeechSettingsCorrespondence({ contribution: declaration, settings: config });
        } catch {
          throw createRuntimeError('provider_settings_invalid');
        }
        if (!correspondence.synthesize) throw createRuntimeError('provider_settings_invalid');
        const appliedVoice = voiceField ? {
          providerContributionId: providerId,
          settingFieldPath: voiceField.path,
          value: correspondence.synthesize.voiceName,
        } : null;
        const batches = batchSpeechTextForSynthesis(params.text, resolveVoiceSpeechSynthesisInputLimits({
          contribution: declaration, settings: config,
        }), { readAloudChunkChars: params.readAloudChunkChars });
        const synthesize = (text: string) => client.synthesize({
          entry: contribution,
          input: text,
          correspondence,
          appliedVoice,
          originMachineId: params.originMachineId,
          ...(params.preparation?.preference ? { voicePreference: params.preparation.preference } : {}),
          signal: abortController.signal,
        }, placement);
        let playbackStarted = false;
        let nextAudio: ReturnType<typeof synthesize> | undefined;
        for (const [index, text] of batches.entries()) {
          if (abortController.signal.aborted || params.preparation?.isCurrent() === false) return;
          const result = await (nextAudio ?? synthesize(text));
          nextAudio = undefined;
          if (abortController.signal.aborted || params.preparation?.isCurrent() === false) return;
          const nextText = batches[index + 1];
          if (!params.playbackQueued && nextText !== undefined) {
            nextAudio = synthesize(nextText);
            // Handle an early rejection here. The next iteration observes it in playback order.
            void nextAudio.catch(() => {});
          }
          await (input.play ?? playAudioBytesWithStopper)({
            bytes: result.bytes.buffer.slice(
              result.bytes.byteOffset,
              result.bytes.byteOffset + result.bytes.byteLength,
            ) as ArrayBuffer,
            format: result.mimeType === 'audio/wav' ? 'wav' : 'mp3',
            registerPlaybackStopper: registerPlaybackOnly,
            onPlaybackCancelled: () => {
              stop();
              params.onPlaybackCancelled?.();
            },
            onPlaybackStarted: () => {
              if (playbackStarted || abortController.signal.aborted || params.preparation?.isCurrent() === false) return;
              playbackStarted = true;
              const actual = result.appliedVoice;
              const applied = actual ? resolveSessionVoicePreference({ providerContributionId: providerId,
                declaration, providerConfig: config, preference: actual, catalog }) : null;
              const accepted = applied && applied.kind !== 'unavailable' && applied.inUseVoice
                ? Object.freeze(applied.inUseVoice) : null;
              params.preparation?.onVoiceApplied?.(accepted);
              params.onPlaybackStarted?.();
            },
          });
        }
      } finally {
        abortController.abort();
        params.signal?.removeEventListener('abort', abortFromSignal);
        clearStopper();
      }
    },
  });
}
