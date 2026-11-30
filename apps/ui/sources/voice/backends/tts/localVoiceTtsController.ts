import {
  createDefaultLocalVoiceTtsProviderControllers,
  prepareLocalVoiceTtsRequest,
  reportTtsFailure,
  speakWithBundledSpeechTts,
  type LocalVoiceTtsController,
  type LocalVoiceTtsProviderController,
  type LocalVoiceTtsProviderId,
} from './localVoiceTtsProviderControllers';
import { projectVoiceReadAloudAdmissionReadiness } from '@/voice/settings/projectLocalConversationReadinessFacts';
import { resolveFeatureAvailabilityArm } from '@/hooks/server/resolveFeatureAvailabilityArm';
import { resolveRuntimeFeatureDecisionFromSnapshot } from '@/sync/domains/features/featureDecisionRuntime';
import { getCachedServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { getAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { readLocalConversationVoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { storage } from '@/sync/domains/state/storage';
import { parseLocalVoiceTtsSettings, resolveLocalVoiceAdapterSettingsFromVoice } from '@/voice/local/localVoiceSettings';
import { createVoicePlaybackController } from '@/voice/runtime/playback/VoicePlaybackController';
import { playAudioBytesWithStopper } from '@/voice/output/playAudioBytesWithStopper';

export function createLocalVoiceTtsController(options?: Readonly<{
  controllers?: Partial<Record<LocalVoiceTtsProviderId, LocalVoiceTtsProviderController>>;
}>): LocalVoiceTtsController {
  const controllers = new Map(createDefaultLocalVoiceTtsProviderControllers());
  for (const [providerId, controller] of Object.entries(options?.controllers ?? {})) {
    if (controller) controllers.set(providerId, controller);
  }

  const playback = createVoicePlaybackController();
  const readAdmission = (settings: ReturnType<typeof storage.getState>['settings']) =>
    projectVoiceReadAloudAdmissionReadiness({ voice: settings.voice,
      voiceAvailability: resolveFeatureAvailabilityArm(resolveRuntimeFeatureDecisionFromSnapshot({
        featureId: 'voice', settings,
        snapshot: getCachedServerFeaturesSnapshot({ serverId: getAppliedActiveServerSnapshot().serverId }) ?? { status: 'loading' },
      })),
    });
  let sayState: ReturnType<LocalVoiceTtsController['readSay']> = 'idle';
  let saySource: ReturnType<LocalVoiceTtsController['readSaySource']> = null;
  const listeners = new Set<() => void>();
  const publish = (next: ReturnType<LocalVoiceTtsController['readSay']>) => {
    if (sayState === next) return;
    sayState = next;
    if (next === 'idle') saySource = null;
    for (const listener of listeners) listener();
  };
  const dispatchSpeech: LocalVoiceTtsController['speak'] = async (ctx) => {
    const preparation = await prepareLocalVoiceTtsRequest(ctx);
    if (!preparation) return;
    const controller = controllers.get(ctx.tts.provider);
    if (controller) {
      if (!controller.supportsPrefetch && ctx.waitForPlayback && !await ctx.waitForPlayback()) return;
      // Selection-less engines cannot consume a declared preference by silently using a default.
      if (preparation.preference && !controller.sessionVoiceProviderId) {
        reportTtsFailure(ctx, new Error('voice_preference_unavailable'));
        return;
      }
      const onSpeaking = ctx.sessionId && !controller.sessionVoiceProviderId ? () => {
        if (!preparation.isCurrent()) return;
        preparation.onVoiceApplied?.(null);
        ctx.onSpeaking();
      } : ctx.onSpeaking;
      await controller.speak({ ...ctx, preparation, onSpeaking });
      return;
    }
    if (await speakWithBundledSpeechTts(ctx.tts.provider, ctx, preparation)) return;
    throw Object.assign(new Error('voice_tts_provider_unavailable'), { code: 'provider_unavailable' });
  };
  const controller: LocalVoiceTtsController = {
    prepare: (ctx) => {
      const preparedPlayback = createVoicePlaybackController();
      const register = preparedPlayback.registerStopper.captureAttempt!();
      let release!: () => void;
      let cancelled = false;
      const ready = new Promise<void>(resolve => { release = resolve; });
      const waitForPlayback = async () => { await ready; return !cancelled; };
      // Use the ordinary dispatch and its provider lifecycle. Only audio waits;
      // synthesis and bounded daemon segment residency proceed unchanged.
      const outcome = dispatchSpeech({ ...ctx, registerPlaybackStopper: register, waitForPlayback,
        playback: async params => {
          if (!await waitForPlayback()) return;
          await playAudioBytesWithStopper(params);
        },
      }).then(() => null, (error: unknown) => ({ error }));
      return {
        play: async () => {
          if (!cancelled) controller.stopSay();
          release();
          const failure = await outcome;
          if (failure && !cancelled) throw failure.error;
        },
        cancel: () => { cancelled = true; preparedPlayback.interrupt(); release(); },
        done: outcome.then(() => {}),
      };
    },
    speak: (ctx) => {
      controller.stopSay();
      return dispatchSpeech(ctx);
    },
    readSay: () => sayState,
    readSaySource: () => saySource,
    subscribeSay: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    stopSay: () => {
      if (sayState === 'idle') return false;
      playback.interrupt();
      publish('idle');
      return true;
    },
    say: async (ctx) => {
      if (ctx.signal?.aborted) return { status: 'cancelled' };
      const settings = storage.getState().settings;
      const admission = readAdmission(settings);
      if (admission) throw Object.assign(new Error(admission.code), { code: admission.code });
      controller.stopSay();
      const epoch = playback.captureEpoch();
      const current = () => playback.isEpochCurrent(epoch);
      const abort = () => { if (current()) controller.stopSay(); };
      saySource = ctx.source ?? null;
      publish('preparing');
      ctx.signal?.addEventListener('abort', abort, { once: true });
      try {
        if (!current()) return { status: 'cancelled' };
        const { localVoiceRuntimeController } = await import('@/voice/local/localVoiceRuntimeController');
        if (!current()) return { status: 'cancelled' };
        await localVoiceRuntimeController.prepareForReadAloud();
        if (!current()) return { status: 'cancelled' };
        const { config } = resolveLocalVoiceAdapterSettingsFromVoice(settings.voice);
        await dispatchSpeech({ ...ctx, settings, tts: parseLocalVoiceTtsSettings(config.tts),
          readAloudChunkChars: readLocalConversationVoiceSettings(settings.voice).streaming.ttsChunkChars,
          networkTimeoutMs: config.networkTimeoutMs,
          registerPlaybackStopper: playback.registerStopper.captureAttempt!(),
          onSpeaking: () => { if (current()) { publish('speaking'); ctx.onSpeaking(); } },
        });
        return { status: current() ? 'completed' : 'cancelled' };
      } catch (error) {
        if (!current()) return { status: 'cancelled' };
        throw error;
      } finally {
        ctx.signal?.removeEventListener('abort', abort);
        if (current()) publish('idle');
      }
    },
  };
  return controller;
}

let sharedController: LocalVoiceTtsController | null = null;

// Provider declarations are read on first use, after the storage/runtime import graph has loaded.
export const localVoiceTtsController: LocalVoiceTtsController = {
  prepare: (ctx) => {
    sharedController ??= createLocalVoiceTtsController();
    return sharedController.prepare(ctx);
  },
  speak: (ctx) => {
    sharedController ??= createLocalVoiceTtsController();
    return sharedController.speak(ctx);
  },
  say: (ctx) => {
    sharedController ??= createLocalVoiceTtsController();
    return sharedController.say(ctx);
  },
  stopSay: () => sharedController?.stopSay() ?? false,
  readSay: () => sharedController?.readSay() ?? 'idle',
  readSaySource: () => sharedController?.readSaySource() ?? null,
  subscribeSay: (listener) => {
    sharedController ??= createLocalVoiceTtsController();
    return sharedController.subscribeSay(listener);
  },
};
