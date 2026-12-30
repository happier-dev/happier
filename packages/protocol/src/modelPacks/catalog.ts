import type {
  VoiceModelPackKokoroArtifactsV1,
  VoiceModelPackTransducerArtifactsV1,
  VoiceModelPackSupportArtifactV1,
} from './artifactRolesV1.js';
import { BUILTIN_BACKGROUND_REMOVAL_PACKS } from './backgroundRemovalPacks.js';
import { BUILTIN_MEMORY_EMBEDDING_PACKS } from './embeddingPacks.js';
import type { ModelPackLicenseV1 } from './contributionV1.js';
import type { ModelPackKind, ModelPackTask } from './manifest.js';
import type { createTransformersModelPackCatalogEntry } from './transformersCatalogEntry.js';

export { BIREFNET_LITE_MODEL_PACK_ID, BIREFNET_GENERAL_MODEL_PACK_ID } from './backgroundRemovalPacks.js';

/**
 * Declarative local model-pack catalog.
 *
 * Single source of truth for the canonical model packs the UI surfaces as
 * download options and the daemon resolves at runtime. Host surfaces
 * (`kokoroAssetSets`, `sherpaStreamingSttPacks`, daemon pack-id resolution)
 * resolve THROUGH this catalog instead of carrying their own id lists.
 *
 * Runtime-family identifiers and semantic artifact roles are immutable host
 * contract data. Download URLs and sizes remain nullable until a published,
 * integrity-verifiable manifest supplies them; execution hosts independently
 * decide whether they implement a declared runtime family.
 */
type ModelPackCatalogEntryBase = Readonly<{
  /** Canonical, filesystem-safe pack id used by the daemon runtime. */
  packId: string;
  kind: ModelPackKind;
  task: ModelPackTask;
  /** Underlying model identifier. */
  model: string;
  /** Human-readable pack identity shared by every speech picker. */
  displayName: string;
  /** When set, this entry is the default pack for the given kind. */
  defaultFor?: ModelPackKind;
  /** Default for recorded/batch recognition; streaming consumers retain defaultFor. */
  batchDefaultFor?: ModelPackKind;
  /** Archive download URL, or null until a published manifest supplies it. */
  archiveUrl: string | null;
  /** Whether the pack supports streaming inference. */
  streamingCapable: boolean;
  /** Download size in bytes, or null until sourced. */
  sizeBytes: number | null;
  /** Verified upstream terms for the artifacts this pack redistributes; omitted while unknown. */
  license?: ModelPackLicenseV1;
  /** Verified language coverage of this pack as delivered, when known. */
  languages?: readonly string[];
  /** Compressed upstream archive size, distinct from installed files, transfer bytes and RAM. */
  archiveSizeBytes?: number;
  /** SHA-256 of that exact upstream archive, not the normalized installer manifest. */
  archiveSha256?: string;
  /** Whether the canonical manifest and every integrity-declared asset are currently published. */
  publicationStatus: 'published' | 'unavailable';
  /** Exact non-runtime files admitted and installed with this pack. */
  supportArtifacts?: readonly VoiceModelPackSupportArtifactV1[];
}>;

export type ModelPackCatalogEntry = ModelPackCatalogEntryBase & (
  | Readonly<{
      runtimeFamily: 'sherpa_zipformer_streaming' | 'sherpa_parakeet_offline';
      runtimeArtifacts: VoiceModelPackTransducerArtifactsV1;
    }>
  | Readonly<{
      runtimeFamily: 'sherpa_kokoro_offline';
      runtimeArtifacts: VoiceModelPackKokoroArtifactsV1;
    }>
  | ReturnType<typeof createTransformersModelPackCatalogEntry>
);

/** Canonical daemon TTS identity; availability is decided separately below. */
export const KOKORO_DEFAULT_TTS_PACK_ID = 'kokoro-82m-v1.0-onnx-q8-wasm';

const APACHE_2_LICENSE = {
  id: 'Apache-2.0',
  title: 'Apache License 2.0',
  url: 'https://www.apache.org/licenses/LICENSE-2.0',
  requiresAcceptance: false,
} as const satisfies ModelPackLicenseV1;

export const MODEL_PACK_CATALOG = [
  {
    packId: KOKORO_DEFAULT_TTS_PACK_ID,
    kind: 'tts_sherpa',
    task: 'text-to-speech',
    model: 'kokoro-int8-multi-lang-v1_1',
    displayName: 'Kokoro',
    // The published bundle uses the English frontend. Speaker embeddings do not extend it.
    languages: ['en'],
    runtimeFamily: 'sherpa_kokoro_offline',
    defaultFor: 'tts_sherpa',
    runtimeArtifacts: {
      model: { type: 'file', path: 'model.onnx' },
      voices: { type: 'file', path: 'voices.bin' },
      tokens: { type: 'file', path: 'tokens.txt' },
      data: { type: 'directory_prefix', path: 'espeak-ng-data' },
    },
    supportArtifacts: [
      { type: 'file', kind: 'license', path: 'LICENSES/Apache-2.0.txt' },
      { type: 'file', kind: 'license', path: 'LICENSES/GPL-3.0.txt' },
      { type: 'file', kind: 'provenance', path: 'LICENSES/README.txt' },
      { type: 'file', kind: 'notice', path: 'THIRD_PARTY_NOTICES.txt' },
    ],
    archiveUrl: null,
    streamingCapable: false,
    // Published Happier manifest 2026-02-15T18:03:58.021Z: 362 unique files, including espeak data.
    sizeBytes: 186_129_644,
    license: {
      id: 'Apache-2.0 AND GPL-3.0-or-later',
      title: 'Apache License 2.0 and GNU GPL v3 or later',
      url: 'https://github.com/happier-dev/happier-assets/releases/download/model-packs/kokoro-82m-v1.0-onnx-q8-wasm__LICENSES__README.txt?v=2026-02-15T18%3A03%3A58.021Z',
      requiresAcceptance: false,
    },
    publicationStatus: 'published',
  },
  {
    packId: 'sherpa-onnx-streaming-zipformer-en-2023-06-26',
    kind: 'stt_sherpa',
    task: 'automatic-speech-recognition',
    model: 'sherpa-onnx-streaming-zipformer-en-2023-06-26',
    displayName: 'Zipformer English',
    languages: ['en'],
    runtimeFamily: 'sherpa_zipformer_streaming',
    defaultFor: 'stt_sherpa',
    runtimeArtifacts: {
      encoder: { type: 'file', path: 'encoder.onnx' },
      decoder: { type: 'file', path: 'decoder.onnx' },
      joiner: { type: 'file', path: 'joiner.onnx' },
      tokens: { type: 'file', path: 'tokens.txt' },
    },
    supportArtifacts: [
      { type: 'file', kind: 'license', path: 'LICENSES/Apache-2.0.txt' },
      { type: 'file', kind: 'license', path: 'LICENSES/GPL-3.0.txt' },
      { type: 'file', kind: 'provenance', path: 'LICENSES/README.txt' },
      { type: 'file', kind: 'notice', path: 'THIRD_PARTY_NOTICES.txt' },
    ],
    archiveUrl: null,
    streamingCapable: true,
    sizeBytes: 72_703_581,
    license: APACHE_2_LICENSE,
    publicationStatus: 'published',
  },
  {
    packId: 'sherpa-onnx-streaming-zipformer-en-20M-2023-02-17',
    kind: 'stt_sherpa',
    task: 'automatic-speech-recognition',
    model: 'sherpa-onnx-streaming-zipformer-en-20M-2023-02-17',
    displayName: 'Zipformer English Compact',
    languages: ['en'],
    runtimeFamily: 'sherpa_zipformer_streaming',
    runtimeArtifacts: {
      encoder: { type: 'file', path: 'encoder.onnx' },
      decoder: { type: 'file', path: 'decoder.onnx' },
      joiner: { type: 'file', path: 'joiner.onnx' },
      tokens: { type: 'file', path: 'tokens.txt' },
    },
    supportArtifacts: [
      { type: 'file', kind: 'license', path: 'LICENSES/Apache-2.0.txt' },
      { type: 'file', kind: 'license', path: 'LICENSES/GPL-3.0.txt' },
      { type: 'file', kind: 'provenance', path: 'LICENSES/README.txt' },
      { type: 'file', kind: 'notice', path: 'THIRD_PARTY_NOTICES.txt' },
    ],
    archiveUrl: null,
    streamingCapable: true,
    // Published Happier manifest 2026-02-15T18:03:58.021Z: eight unique files.
    sizeBytes: 43_696_431,
    license: APACHE_2_LICENSE,
    publicationStatus: 'published',
  },
  // ---------------------------------------------------------------------------
  // Upstream archives and language facts are descriptive metadata only. A pack
  // becomes installable only after its normalized per-file integrity manifest
  // and all declared runtime/support files are published for the shared installer.
  // These are ADDITIVE: streaming defaults above remain the `defaultFor` packs.
  // ---------------------------------------------------------------------------
  {
    // Source id "parakeet-tdt-0.6b-v2-int8" (extractedDir). NeMo offline transducer.
    packId: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8',
    kind: 'stt_sherpa',
    task: 'automatic-speech-recognition',
    model: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8',
    displayName: 'Parakeet v2',
    languages: ['en'],
    // k2-fsa/sherpa-onnx asr-models asset 283097678 (verified 2026-10-30).
    archiveSizeBytes: 482_468_385,
    archiveSha256: '157c157bc51155e03e37d2466522a3a737dd9c72bb25f36eb18912964161e1ad',
    runtimeFamily: 'sherpa_parakeet_offline',
    runtimeArtifacts: {
      encoder: { type: 'file', path: 'encoder.int8.onnx' },
      decoder: { type: 'file', path: 'decoder.int8.onnx' },
      joiner: { type: 'file', path: 'joiner.int8.onnx' },
      tokens: { type: 'file', path: 'tokens.txt' },
    },
    archiveUrl:
      'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2',
    streamingCapable: false,
    sizeBytes: null,
    publicationStatus: 'unavailable',
  },
  {
    // Source id "parakeet-tdt-0.6b-v3-int8" (extractedDir). 25 EU langs, auto-detected.
    packId: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8',
    kind: 'stt_sherpa',
    task: 'automatic-speech-recognition',
    model: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8',
    displayName: 'Parakeet v3',
    batchDefaultFor: 'stt_sherpa',
    // NVIDIA model card, revision 541d1f99c6b0c3cd0b11a95167540bb8edefd82b.
    languages: ['bg', 'hr', 'cs', 'da', 'nl', 'en', 'et', 'fi', 'fr', 'de', 'el', 'hu', 'it', 'lv', 'lt', 'mt', 'pl', 'pt', 'ro', 'sk', 'sl', 'es', 'sv', 'ru', 'uk'],
    // k2-fsa/sherpa-onnx asr-models asset 283097583 (verified 2026-10-30).
    archiveSizeBytes: 487_170_055,
    archiveSha256: '5793d0fd397c5778d2cf2126994d58e9d56b1be7c04d13c7a15bb1b4eafb16bf',
    runtimeFamily: 'sherpa_parakeet_offline',
    runtimeArtifacts: {
      encoder: { type: 'file', path: 'encoder.int8.onnx' },
      decoder: { type: 'file', path: 'decoder.int8.onnx' },
      joiner: { type: 'file', path: 'joiner.int8.onnx' },
      tokens: { type: 'file', path: 'tokens.txt' },
    },
    archiveUrl:
      'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2',
    streamingCapable: false,
    supportArtifacts: [
      { type: 'file', kind: 'license', path: 'LICENSES/CC-BY-4.0.txt' },
      { type: 'file', kind: 'notice', path: 'THIRD_PARTY_NOTICES.txt' },
    ],
    sizeBytes: 670_498_712,
    license: {
      id: 'CC-BY-4.0',
      title: 'Creative Commons Attribution 4.0 International',
      url: 'https://creativecommons.org/licenses/by/4.0/',
      requiresAcceptance: false,
    },
    publicationStatus: 'published',
  },
  {
    // Source id "kokoro-en-v0_19" (extractedDir). Higher-quality, larger Kokoro TTS.
    packId: 'kokoro-en-v0_19',
    kind: 'tts_sherpa',
    task: 'text-to-speech',
    model: 'kokoro-en-v0_19',
    displayName: 'Kokoro English v0.19',
    languages: ['en'],
    runtimeFamily: 'sherpa_kokoro_offline',
    runtimeArtifacts: {
      model: { type: 'file', path: 'model.onnx' },
      voices: { type: 'file', path: 'voices.bin' },
      tokens: { type: 'file', path: 'tokens.txt' },
      data: { type: 'directory_prefix', path: 'espeak-ng-data' },
    },
    archiveUrl:
      'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-en-v0_19.tar.bz2',
    streamingCapable: false,
    sizeBytes: null,
    publicationStatus: 'unavailable',
  },
  ...BUILTIN_BACKGROUND_REMOVAL_PACKS,
  ...Object.values(BUILTIN_MEMORY_EMBEDDING_PACKS),
] as const satisfies readonly ModelPackCatalogEntry[];

/**
 * Catalog viewed through the declared entry interface. `as const` narrows each
 * entry to a literal type where optional fields (`defaultFor`) are absent on
 * entries that omit them, which is unsafe to read across the union; the helpers
 * iterate over this widened view so optional-field access stays type-safe.
 */
const CATALOG_ENTRIES: readonly ModelPackCatalogEntry[] = MODEL_PACK_CATALOG;

const CATALOG_BY_ID: ReadonlyMap<string, ModelPackCatalogEntry> = new Map(
  CATALOG_ENTRIES.map((entry) => [entry.packId, entry]),
);

export function getModelPackCatalogEntry(packId: string): ModelPackCatalogEntry | null {
  return CATALOG_BY_ID.get(packId) ?? null;
}

export function normalizeModelPackRecognitionLanguage(language: string | null): string {
  return language?.trim().toLowerCase().split(/[-_]/)[0] ?? '';
}

export function modelPackSupportsRecognitionLanguage(entry: ModelPackCatalogEntry, language: string): boolean {
  return entry.languages?.some(code => code.toLowerCase() === language) === true;
}

export function isPublishedModelPackCatalogEntry(
  entry: ModelPackCatalogEntry | null | undefined,
): entry is ModelPackCatalogEntry {
  return entry?.publicationStatus === 'published';
}

export function listModelPackCatalogEntries(kind?: ModelPackKind): readonly ModelPackCatalogEntry[] {
  return kind ? CATALOG_ENTRIES.filter((entry) => entry.kind === kind) : CATALOG_ENTRIES;
}

/** Choose a catalog pack for a requested language, preserving independently contributed packs. */
export function resolveSttModelPackId(
  selectedPackId: string | null,
  language: string | null,
  streamingOnly: boolean,
): string | null {
  const requestedLanguage = normalizeModelPackRecognitionLanguage(language);
  const selected = selectedPackId ? getModelPackCatalogEntry(selectedPackId) : null;
  if (!requestedLanguage || !selected) return selectedPackId;

  const matches = (entry: ModelPackCatalogEntry) => entry.kind === 'stt_sherpa'
    && (!streamingOnly || entry.streamingCapable)
    && modelPackSupportsRecognitionLanguage(entry, requestedLanguage);
  if (matches(selected)) return selectedPackId;
  return CATALOG_ENTRIES.find(entry => isPublishedModelPackCatalogEntry(entry) && matches(entry))?.packId ?? null;
}

export function getDefaultModelPackId(kind: ModelPackKind, mode: 'streaming' | 'batch' = 'streaming'): string | null {
  if (mode === 'batch') {
    const batchDefault = CATALOG_ENTRIES.find(entry => entry.batchDefaultFor === kind);
    if (batchDefault) return batchDefault.packId;
  }
  return CATALOG_ENTRIES.find((entry) => entry.defaultFor === kind)?.packId ?? null;
}

/**
 * Resolve an optional asset id to an exact pack identity. Blank input selects
 * the active default; concrete ids pass through unchanged so q4/q8/fp32 packs
 * can never be silently merged across distinct persisted/install identities.
 */
export function resolveCanonicalModelPackId(assetId: string | null | undefined): string {
  const normalized = typeof assetId === 'string' ? assetId.trim() : '';
  if (!normalized) {
    return KOKORO_DEFAULT_TTS_PACK_ID;
  }
  return normalized;
}
