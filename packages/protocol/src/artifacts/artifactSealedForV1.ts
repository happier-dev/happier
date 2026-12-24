import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

/**
 * Which item an encrypted Artifact header was sealed for, the Account that owns it, and the Team somebody created it
 * for (a Team's item names no Account). It is stored inside the sealed header, beside the document's own fields, so only a device that holds the item's key writes it.
 * Loose, because a later version may add a field that a save has to carry along.
 */
export const ArtifactSealedForV1Schema = lazyZodSchema(() => z.looseObject({
  artifactId: z.string().check(z.minLength(1)), ownerAccountId: z.optional(z.string().check(z.minLength(1))),
  teamId: z.optional(z.string().check(z.minLength(1))),
}));
export type ArtifactSealedForV1 = z.infer<typeof ArtifactSealedForV1Schema>;

export type ArtifactHeaderRecordV1 = Readonly<Record<string, unknown>>;

/** The header to encrypt. A `sealedFor` that arrives with the document is never kept. */
export const sealArtifactHeaderForV1 = (header: ArtifactHeaderRecordV1, sealedFor: ArtifactSealedForV1): ArtifactHeaderRecordV1 => ({ ...header, sealedFor });

/**
 * Splits a decrypted header into the document's own header and what it was sealed for; null when it belongs to
 * another item. A header without the field comes from an earlier version and opens as before.
 */
export function openArtifactSealedHeaderV1(raw: unknown, artifactId: string): Readonly<{ header: ArtifactHeaderRecordV1; sealedFor: ArtifactSealedForV1 | null }> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!Object.hasOwn(raw, 'sealedFor')) return { header: raw as ArtifactHeaderRecordV1, sealedFor: null };
  const { sealedFor, ...header } = raw as Record<string, unknown>;
  const parsed = ArtifactSealedForV1Schema.safeParse(sealedFor);
  return parsed.success && parsed.data.artifactId === artifactId ? { header, sealedFor: parsed.data } : null;
}
