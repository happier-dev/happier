import { getDefaultModelPackId, getModelPackCatalogEntry, listModelPackCatalogEntries, modelPackSupportsRecognitionLanguage, normalizeModelPackRecognitionLanguage, type ModelPackCatalogEntry } from '@happier-dev/protocol/modelPacks/catalog';
import { formatModelPackDisplayName } from '@/voice/modelPacks/formatDisplayName';
import { t } from '@/text';
import { z } from 'zod/mini';

export type SherpaStreamingSttPackOption = {
  id: string;
  title: string;
  subtitle?: string;
};

const EXPO_PUBLIC_SHERPA_STREAMING_STT_PACKS = 'EXPO_PUBLIC_SHERPA_STREAMING_STT_PACKS';

const SherpaStreamingSttPackOptionSchema = z.object({
  id: z.string().check(z.minLength(1)),
  title: z.string().check(z.minLength(1)),
  subtitle: z.optional(z.string()),
});

export function supportsNativeSherpaStreamingStt(entry: ModelPackCatalogEntry): boolean {
  return entry.kind === 'stt_sherpa' && entry.streamingCapable && entry.runtimeFamily === 'sherpa_zipformer_streaming';
}

export function readNativeSherpaSttPackRefusal(packId: string, language: string | null): 'model_incompatible' | null {
  const entry = getModelPackCatalogEntry(packId);
  // Custom packs have no language or runtime facts in the built-in catalog.
  if (!entry) return null;
  if (!supportsNativeSherpaStreamingStt(entry)) return 'model_incompatible';
  const requestedLanguage = normalizeModelPackRecognitionLanguage(language);
  return requestedLanguage && !modelPackSupportsRecognitionLanguage(entry, requestedLanguage) ? 'model_incompatible' : null;
}

/** A model that hears a whole recorded utterance at once. Only the computer runs these. */
export function isWholeUtteranceSttPack(packId: string | null | undefined): boolean {
  const entry = packId ? getModelPackCatalogEntry(packId) : null;
  return entry?.kind === 'stt_sherpa' && !entry.streamingCapable;
}

function getBuiltInOptions(streamingOnly: boolean): SherpaStreamingSttPackOption[] {
  const defaultPackId = getDefaultModelPackId('stt_sherpa', streamingOnly ? 'streaming' : 'batch');
  return listModelPackCatalogEntries('stt_sherpa')
    .filter(entry => entry.publicationStatus === 'published'
      && (!streamingOnly || supportsNativeSherpaStreamingStt(entry)))
    .sort((a, b) => Number(b.packId === defaultPackId) - Number(a.packId === defaultPackId))
    .map(entry => ({
      id: entry.packId,
      title: formatModelPackDisplayName(entry),
      ...(entry.packId === defaultPackId && streamingOnly
        ? { subtitle: t('settingsVoice.local.models.nativeOptions.sherpaStreamingRecommendedSubtitle') }
        : {}),
    }));
}

function readOptionsFromEnv(env: Record<string, string | undefined>): SherpaStreamingSttPackOption[] | null {
  const raw = env[EXPO_PUBLIC_SHERPA_STREAMING_STT_PACKS];
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = z.array(SherpaStreamingSttPackOptionSchema).safeParse(JSON.parse(raw));
    if (!parsed.success) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

export function getSherpaStreamingSttPackOptions(env: Record<string, string | undefined> = process.env): SherpaStreamingSttPackOption[] {
  return getSherpaSttPackOptions({ streamingOnly: true }, env);
}

/** What a conversation can listen with: the live models first, then what only the computer runs. */
export function getConversationSttPackOptions(
  execution: 'device' | 'daemon',
  env: Record<string, string | undefined> = process.env,
  recordedHandsFree = false,
): SherpaStreamingSttPackOption[] {
  const live = getSherpaStreamingSttPackOptions(env);
  if (execution === 'device') return live;
  return [...live, ...getBuiltInOptions(false)
    .filter(option => isWholeUtteranceSttPack(option.id) && !live.some(candidate => candidate.id === option.id))
    .map(option => recordedHandsFree ? option : { ...option, subtitle: t('settingsVoice.local.models.withoutHandsFree') })];
}

export function getSherpaSttPackOptions(
  options: { streamingOnly: boolean },
  env: Record<string, string | undefined> = process.env,
): SherpaStreamingSttPackOption[] {
  const fromEnv = readOptionsFromEnv(env);
  return options.streamingOnly && fromEnv && fromEnv.length > 0 ? fromEnv : getBuiltInOptions(options.streamingOnly);
}
