import * as zMini from '../zodRuntimePolicy.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { preservedBoundedNfcString } from '../strings/preservedBoundedNfcString.js';
import type { ArtifactRevisionProvenanceV1 } from './artifactBinaryV1.js';

const accountId = preservedBoundedNfcString(191, 'Account ids');

/** Full attribution stays in private revision metadata. */
export const ArtifactSavedByPersonV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('person'), accountId,
}));
export type ArtifactSavedByPersonV1 = z.infer<typeof ArtifactSavedByPersonV1Schema>;
export const ArtifactSavedByV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  ArtifactSavedByPersonV1Schema,
  z.strictObject({ kind: z.literal('agent'), accountId,
    sessionId: zMini.optional(preservedBoundedNfcString(191, 'Session ids')) }),
]));
export type ArtifactSavedByV1 = z.infer<typeof ArtifactSavedByV1Schema>;

/** A document editor's display claim, with no private revision details. */
export const ArtifactBodySavedByV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.enum(['person', 'agent']),
  accountId,
}));
export type ArtifactBodySavedByV1 = z.infer<typeof ArtifactBodySavedByV1Schema>;

export function readArtifactRevisionDisplayAuthorV1(revision: Readonly<{
  provenance?: ArtifactRevisionProvenanceV1;
  bodySavedBy?: ArtifactBodySavedByV1;
}>): ArtifactSavedByV1 | undefined {
  return revision.provenance?.savedBy ?? revision.bodySavedBy;
}

export const ArtifactHistoryWriterV1Schema = lazyZodSchema(() => z.strictObject({
  bodyVersion: z.int(),
  /** A null display name identifies the reader. An undisclosed actor has no entry. */
  displayName: z.nullable(z.string()),
}));
export type ArtifactHistoryWriterV1 = z.infer<typeof ArtifactHistoryWriterV1Schema>;
export const ArtifactHistoryWritersV1Schema = lazyZodSchema(() => z.array(ArtifactHistoryWriterV1Schema));

/** The private note can describe an agent session. Only the Home projection can identify the writer. */
export function readArtifactHistoryAuthorV1(
  writer: ArtifactHistoryWriterV1 | undefined,
  revision?: Parameters<typeof readArtifactRevisionDisplayAuthorV1>[0],
) {
  if (revision && readArtifactRevisionDisplayAuthorV1(revision)?.kind === 'agent') {
    return writer?.displayName ? { kind: 'agent', name: writer.displayName } as const : { kind: 'agent' } as const;
  }
  if (!writer) return { kind: 'user' } as const;
  return writer.displayName === null ? { kind: 'you' } as const : { kind: 'member', name: writer.displayName } as const;
}

/** What a reader knows about who wrote the content it opened, besides the note inside it. */
export type ArtifactAuthorFactsV1 = Readonly<{
  /** The reading Account's own mode, never the item's: anybody can hand an encrypted Account an unencrypted item. */
  readerAccountMode?: 'plain' | 'e2ee' | 'unknown';
  /** The content opened with the reading Account's own key copy, which nobody else can make. */
  authoredBy?: 'account';
  /** The reading Account, when the Home saw it write this body. */
  bodyWrittenBy?: string;
}>;

/**
 * Who saved this version. The note in it is only its writer's word, and an editor can write any name there.
 * So it names the reading Account only when the Home saw that Account write this body and, unless that Account
 * is a plain one, the content opened with its own key. An unknown mode counts as encrypted.
 * Another person's name gives the reader nothing and is kept.
 */
export function readArtifactSavedByV1(
  artifact: ArtifactAuthorFactsV1 & Readonly<{ provenance?: ArtifactRevisionProvenanceV1 }>,
  reader: Readonly<{ accountId: string | null | undefined; accountMode: ArtifactAuthorFactsV1['readerAccountMode'] }>,
): ArtifactSavedByV1 | undefined {
  const savedBy = artifact.provenance?.savedBy;
  if (!savedBy || reader.accountId && savedBy.accountId !== reader.accountId) return savedBy;
  return artifact.bodyWrittenBy === savedBy.accountId && (reader.accountMode === 'plain' || artifact.authoredBy === 'account')
    ? savedBy : undefined;
}
