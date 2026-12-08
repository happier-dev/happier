import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { assertModelPackFilePathPortable } from './pathSafety.js';

const Sha256HexSchema = lazyZodSchema(() => z.string().check(z.regex(/^[0-9a-f]{64}$/i)));

export const ModelPackVoiceCatalogEntrySchema = lazyZodSchema(() => z.object({
  id: z.string().check(z.minLength(1)),
  title: z.string().check(z.minLength(1)),
  subtitle: z.optional(z.string().check(z.minLength(1))),
  sid: z.optional(z.number().check(z.int(), z.minimum(0))),
}));
export type ModelPackVoiceCatalogEntry = z.infer<typeof ModelPackVoiceCatalogEntrySchema>;

export const ModelPackKindSchema = lazyZodSchema(() => z.enum(['tts_sherpa', 'stt_sherpa', 'transformers_onnx']));
export type ModelPackKind = z.infer<typeof ModelPackKindSchema>;

export const TransformersModelPackTaskSchema = lazyZodSchema(() => z.enum([
  'background-removal',
  'feature-extraction',
]));
export type TransformersModelPackTask = z.infer<typeof TransformersModelPackTaskSchema>;

const VOICE_TASK_BY_KIND = {
  tts_sherpa: 'text-to-speech',
  stt_sherpa: 'automatic-speech-recognition',
} as const satisfies Record<Exclude<ModelPackKind, 'transformers_onnx'>, string>;

export const ModelPackTaskSchema = lazyZodSchema(() => z.union([
  TransformersModelPackTaskSchema,
  z.enum([VOICE_TASK_BY_KIND.tts_sherpa, VOICE_TASK_BY_KIND.stt_sherpa]),
]));
export type ModelPackTask = z.infer<typeof ModelPackTaskSchema>;

export function getVoiceModelPackTask(kind: keyof typeof VOICE_TASK_BY_KIND) {
  return VOICE_TASK_BY_KIND[kind];
}

export function modelPackTaskMatchesKind(kind: ModelPackKind, task: ModelPackTask | undefined): boolean {
  return kind === 'transformers_onnx'
    ? TransformersModelPackTaskSchema.safeParse(task).success
    : task === undefined || task === getVoiceModelPackTask(kind);
}

/**
 * Declarative runtime ABI required by a model pack. The protocol owns stable
 * identifiers only; each execution host independently reports which families
 * it can actually run.
 */
export const ModelPackRuntimeFamilySchema = lazyZodSchema(() => z.enum([
  'sherpa_kokoro_offline',
  'sherpa_zipformer_streaming',
  'sherpa_parakeet_offline',
  'sherpa_moonshine_offline',
  'transformers_onnx',
]));
export type ModelPackRuntimeFamily = z.infer<typeof ModelPackRuntimeFamilySchema>;

export const ModelPackManifestSchema = lazyZodSchema(() => z.object({
  packId: z.string().check(z.minLength(1)),
  kind: ModelPackKindSchema,
  task: z.optional(ModelPackTaskSchema),
  model: z.string().check(z.minLength(1)),
  version: z.string().check(z.minLength(1)),
  buildId: z.optional(z.string().check(z.minLength(1))),
  publishedAt: z.optional(z.string().check(z.minLength(1))),
  licenseNotices: z.optional(z.array(z.string().check(z.minLength(1)))),
  voices: z.optional(z.array(ModelPackVoiceCatalogEntrySchema)),
  /** Explicit catalog default. Omitted legacy manifests use the first declared voice. */
  defaultVoiceId: z.optional(z.string().check(z.minLength(1))),
  /** Model-owned phonemizer configuration, consumed by every sherpa host. */
  frontend: z.optional(z.strictObject({
    lang: z.string(),
    lexicon: z.optional(z.string().check(z.minLength(1))),
  }).check(z.refine((frontend) => Boolean(frontend.lang.trim() || frontend.lexicon), {
    message: 'Kokoro requires a language or lexicon.',
  }))),
  files: z
    .array(
      z.object({
        path: z.string().check(z.minLength(1)),
        url: z.string().check(z.url()),
        sha256: Sha256HexSchema,
        sizeBytes: z.number().check(z.int(), z.minimum(0)),
      }),
    ).check(z.minLength(1)),
}).check(z.superRefine((manifest, ctx) => {
  if (!modelPackTaskMatchesKind(manifest.kind, manifest.task)) {
    ctx.addIssue({ code: 'custom', path: ['task'], message: 'Model-pack task must match its kind.' });
  }
  if (manifest.frontend?.lexicon) {
    const lexicon = manifest.frontend.lexicon;
    try {
      assertModelPackFilePathPortable(lexicon);
      if (!manifest.files.some((file) => file.path === lexicon)) throw new Error('undeclared_lexicon');
    } catch {
      ctx.addIssue({ code: 'custom', path: ['frontend', 'lexicon'], message: 'The lexicon must be an integrity-declared pack file.' });
    }
  }
  if (
    manifest.defaultVoiceId
    && !(manifest.voices ?? []).some((voice) => voice.id === manifest.defaultVoiceId)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['defaultVoiceId'],
      message: 'The default voice must identify a declared voice.',
    });
  }
})));
export type ModelPackManifest = z.infer<typeof ModelPackManifestSchema>;

export function parseModelPackManifest(input: unknown): ModelPackManifest {
  return ModelPackManifestSchema.parse(input);
}
