import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { RegistryItemPointerV1Schema } from '../../registries/registryContentRefV1.js';
import { RegistryCopyLineageV1Schema, StorePublishedAsV1Schema } from '../../registries/registryCopyLineageV1.js';
import { SessionBotFaceV1Schema } from '../../sessions/identity/sessionBotFaceV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { BotTemplateVersionV1Schema } from './templateVersionV1.js';

export const BOT_TEMPLATE_ARTIFACT_KIND_V1 = 'bot_template.v1' as const;
const text = () => z.string().check(z.minLength(1));
export const BotTemplateSourceSessionRefV1Schema = lazyZodSchema(() => z.strictObject({ serverId: text(), sessionId: text() }));
export type BotTemplateSourceSessionRefV1 = z.infer<typeof BotTemplateSourceSessionRefV1Schema>;
export const BotTemplateDraftRefV1Schema = lazyZodSchema(() => z.strictObject({ serverId: text(), artifactId: text() }));

const artifactHeaderFields = () => ({ v: z.literal(1), kind: z.literal(BOT_TEMPLATE_ARTIFACT_KIND_V1),
  title: text(), description: z.string(), face: z.optional(SessionBotFaceV1Schema),
  // The ordinary Artifact writer owns this body-derived projection.
  excerpt: z.optional(z.string()),
  /** Recipient-owned Store copy lineage; absent on locally authored templates. */
  storeCopy: z.optional(z.strictObject({ lineage: RegistryCopyLineageV1Schema })),
  /** Publisher-owned source listing identity so later edits publish v2 to the same listing. */
  publishedAs: z.optional(StorePublishedAsV1Schema) });
export const BotTemplateArtifactHeaderV1Schema = lazyZodSchema(() => z.discriminatedUnion('state', [
  z.strictObject({ ...artifactHeaderFields(), state: z.literal('draft') }),
  z.strictObject({ ...artifactHeaderFields(), state: z.literal('released'), version: BotTemplateVersionV1Schema, changelog: z.string() }),
]));
/** Every reader of a saved header: a field that a newer version added doesn't hide the template. */
export const BotTemplateArtifactHeaderV1StoredSchema = createStoredReadSchema(BotTemplateArtifactHeaderV1Schema);
export type BotTemplateArtifactHeaderV1 = z.infer<typeof BotTemplateArtifactHeaderV1Schema>;

export const BotTemplateArtifactReleaseSourceV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('artifact'), serverId: text(), artifactId: text(),
}));
export const BotTemplatePluginReleaseSourceV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('plugin'), registryItem: RegistryItemPointerV1Schema, contributionId: text(),
}));
/** Source forms persisted by V1 recipient instances. */
export const BotTemplateReleaseSourceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  BotTemplateArtifactReleaseSourceV1Schema,
  BotTemplatePluginReleaseSourceV1Schema,
]));
export type BotTemplateReleaseSourceV1 = z.infer<typeof BotTemplateReleaseSourceV1Schema>;
/** A direct Community source keeps the Store copy's immutable Registry lineage as the authority. */
export const BotTemplateRegistryReleaseSourceV2Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('registry'), registryItem: RegistryItemPointerV1Schema,
}));
export type BotTemplateRegistryReleaseSourceV2 = z.infer<typeof BotTemplateRegistryReleaseSourceV2Schema>;
export const BotTemplateReleaseSourceV2Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  BotTemplateArtifactReleaseSourceV1Schema,
  BotTemplatePluginReleaseSourceV1Schema,
  BotTemplateRegistryReleaseSourceV2Schema,
]));
export type BotTemplateReleaseSourceV2 = z.infer<typeof BotTemplateReleaseSourceV2Schema>;

/** The copied Artifact remains the UI entry point; the Store lineage names the update authority. */
export function resolveBotTemplateArtifactReleaseSourceV2(input: Readonly<{
  serverId: string; artifactId: string; header: unknown;
}>): BotTemplateReleaseSourceV2 {
  const header = BotTemplateArtifactHeaderV1StoredSchema.safeParse(input.header);
  const source = header.success ? header.data.storeCopy?.lineage.source : undefined;
  return source ? { kind: 'registry', registryItem: source } : {
    kind: 'artifact', serverId: input.serverId, artifactId: input.artifactId,
  };
}
