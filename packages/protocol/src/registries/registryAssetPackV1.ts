import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { buildMentionRefV1, MentionRefV1Schema, parseMentionRefV1, type MentionRefV1 } from '../runtime/input/mentionRefV1.js';
import { RegistryAssetItemTypeV1Schema } from './assetItemTypesV1.js';
import { decodeBase64 } from '../crypto/base64.js';
import { PackAssetExpressionRefV1Schema, type PackAssetExpressionRefV1 } from '../expressions/expressionRefV1.js';

export const RegistryAssetMediaTypeV1Schema = z.enum([
  'image/png', 'image/jpeg', 'image/webp', 'image/svg+xml',
]);

export const RegistryAssetPackMemberIdV1Schema = z.string().check(z.minLength(1));

export const RegistryAssetPackListingV1Schema = lazyZodSchema(() => z.strictObject({
  itemType: RegistryAssetItemTypeV1Schema,
  itemCount: z.number().check(z.int(), z.positive()),
}));
export type RegistryAssetPackListingV1 = z.infer<typeof RegistryAssetPackListingV1Schema>;

/** A selected pack carries its bytes once, and its type applies to every member. */
export const RegistryAssetPackPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('asset'),
  version: z.string().check(z.minLength(1)),
  itemType: RegistryAssetItemTypeV1Schema,
  /** The licence and author the pack states; a placed member keeps both. */
  rights: z.optional(z.strictObject({ label: z.string().check(z.minLength(1)), termsUrl: z.optional(z.url({ protocol: /^https$/u })) })),
  credit: z.optional(z.strictObject({ text: z.string().check(z.minLength(1)), url: z.optional(z.url({ protocol: /^https$/u })) })),
  items: z.array(z.strictObject({
    id: RegistryAssetPackMemberIdV1Schema,
    label: z.string().check(z.minLength(1)),
    mediaType: RegistryAssetMediaTypeV1Schema,
    contentBase64: z.string().check(z.minLength(1), z.base64()),
  })).check(z.minLength(1)),
}).check(z.refine(pack => new Set(pack.items.map(item => item.id)).size === pack.items.length,
  'Asset IDs must be unique within a pack version')));

export type RegistryAssetPackPayloadV1 = z.infer<typeof RegistryAssetPackPayloadV1Schema>;

const artifactBodyVersion = z.number().check(z.int(), z.minimum(1), z.maximum(0x7fffffff)); // Prisma Int

/** Private packs identify the exact retained Artifact body by its canonical decimal version. */
export function readRegistryAssetArtifactVersionV1(version: string): number | null {
  const parsed = artifactBodyVersion.safeParse(Number(version));
  return parsed.success && String(parsed.data) === version ? parsed.data : null;
}

/** Decode the body only after the Artifact owner has opened its binary envelope. */
export function decodeRegistryAssetPackBodyV1(bytes: Uint8Array): RegistryAssetPackPayloadV1 | null {
  let value: unknown;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { return null; }
  const parsed = RegistryAssetPackPayloadV1Schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export type RegistryAssetMemberBytesV1 = Readonly<{
  mediaType: z.infer<typeof RegistryAssetMediaTypeV1Schema>;
  bytes: Uint8Array;
}>;

export function readRegistryAssetMemberBytesV1(pack: RegistryAssetPackPayloadV1 | null,
  locator: Readonly<{ version: string; assetId: string }>): RegistryAssetMemberBytesV1 | null {
  if (pack?.version !== locator.version) return null;
  const member = pack.items.find(item => item.id === locator.assetId);
  return member ? { mediaType: member.mediaType, bytes: decodeBase64(member.contentBase64) } : null;
}

export function projectRegistryAssetPackListingV1(pack: RegistryAssetPackPayloadV1): RegistryAssetPackListingV1 {
  return { itemType: pack.itemType, itemCount: pack.items.length };
}

const packAssetKind = 'pack_asset';
const packAssetScheme = 'pack-asset';
const locatorSchema = lazyZodSchema(() => z.tuple([
  z.string().check(z.minLength(1)), RegistryAssetPackMemberIdV1Schema, z.string().check(z.minLength(1)),
]));

export type RegistryAssetMessageReferenceV1 = PackAssetExpressionRefV1;

/** Use inside the encrypted message body, where existing readers preserve unknown reference kinds. */
export function makeRegistryAssetMessageReferenceV1(input: Omit<RegistryAssetMessageReferenceV1, 'kind'>): MentionRefV1 {
  const { packId, assetId, version, label } = PackAssetExpressionRefV1Schema.parse({ ...input, kind: packAssetKind, label: input.label.trim() });
  return MentionRefV1Schema.parse({ kind: packAssetKind, ref: buildMentionRefV1(packAssetScheme, JSON.stringify([packId, assetId, version])),
    label, token: `:${label}:` });
}

export function readRegistryAssetMessageReferenceV1(reference: MentionRefV1): RegistryAssetMessageReferenceV1 | null {
  if (reference.kind !== packAssetKind || !reference.label) return null;
  const parsed = parseMentionRefV1(reference.ref);
  if (parsed?.scheme !== packAssetScheme) return null;
  try {
    const locator = locatorSchema.safeParse(JSON.parse(parsed.opaque));
    if (!locator.success) return null;
    const [packId, assetId, version] = locator.data;
    const ref = PackAssetExpressionRefV1Schema.safeParse({ kind: packAssetKind, packId, assetId, version, label: reference.label });
    return ref.success ? ref.data : null;
  } catch {
    return null;
  }
}
