import { resolveSttModelPackId } from '@happier-dev/protocol/modelPacks/catalog';

import { createVoiceInferenceError, normalizePackId } from './voiceInferenceWorker.shared';

/** Resolve once at STT admission; installation and loading remain lifecycle-owned. */
export function resolveSttPackId(packId: string | null, language: string | null, streaming: boolean): string {
  const selectedPackId = normalizePackId(packId);
  if (!selectedPackId) throw createVoiceInferenceError('model_not_installed');
  const resolvedPackId = resolveSttModelPackId(selectedPackId, language, streaming);
  if (!resolvedPackId) throw createVoiceInferenceError('runtime_unavailable', 'voice_inference_stt_language_unavailable');
  return resolvedPackId;
}
