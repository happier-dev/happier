import type { ModelPackManifest, ModelPackVoiceCatalogEntry } from './manifest.js';

export type KokoroModelConfig = Readonly<{ lang: string; lexicon: string }>;

/** Missing metadata retains the existing English sherpa frontend contract. */
export function resolveKokoroModelConfig(manifest: ModelPackManifest): KokoroModelConfig {
  return { lang: manifest.frontend?.lang ?? 'en', lexicon: manifest.frontend?.lexicon ?? '' };
}

// Predecessor v0.19 manifests omitted voices. Preserve only this verified
// 11-speaker family; never guess a named identity from an unknown model.
const LEGACY_V0_19_VOICES = [
  'af', 'af_bella', 'af_nicole', 'af_sarah', 'af_sky', 'am_adam',
  'am_michael', 'bf_emma', 'bf_isabella', 'bm_george', 'bm_lewis',
] as const;

export function getKokoroVoiceCatalog(
  manifest: Pick<ModelPackManifest, 'voices'>,
  speakerCount?: number | null,
): readonly ModelPackVoiceCatalogEntry[] {
  if (manifest.voices?.length) return manifest.voices;
  if (!Number.isInteger(speakerCount) || !speakerCount || speakerCount < 1) return [];
  return Array.from({ length: speakerCount }, (_, sid) => ({
    id: speakerCount === LEGACY_V0_19_VOICES.length ? LEGACY_V0_19_VOICES[sid]! : `sid:${sid}`,
    title: speakerCount === LEGACY_V0_19_VOICES.length ? LEGACY_V0_19_VOICES[sid]! : `Speaker ${sid}`,
    sid,
  }));
}

/** The voice a pack speaks with: the stored one while the pack has it, otherwise the pack's default. */
export function resolveKokoroVoice(
  manifest: Pick<ModelPackManifest, 'voices' | 'defaultVoiceId'>,
  voiceId: string | null | undefined,
  speakerCount?: number | null,
): ModelPackVoiceCatalogEntry | null {
  const catalog = getKokoroVoiceCatalog(manifest, speakerCount);
  const stored = voiceId?.trim();
  const defaultId = manifest.defaultVoiceId || catalog[0]?.id;
  return catalog.find((voice) => voice.id === stored)
    ?? catalog.find((voice) => `sid:${voice.sid}` === stored)
    ?? catalog.find((voice) => voice.id === defaultId)
    ?? null;
}

/** One speaker-identity decision for daemon and both native platforms. */
export function resolveKokoroVoiceSid(
  manifest: Pick<ModelPackManifest, 'voices' | 'defaultVoiceId'>,
  voiceId: string | null | undefined,
  speakerCount?: number | null,
): number {
  const sid = resolveKokoroVoice(manifest, voiceId, speakerCount)?.sid;
  if (
    sid === undefined || !Number.isSafeInteger(sid) || sid < 0
    || (speakerCount != null && (!Number.isInteger(speakerCount) || sid >= speakerCount))
  ) throw new Error('kokoro_voice_unavailable');
  return sid;
}
