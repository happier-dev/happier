import type { ArtifactRevisionProvenanceV1, ArtifactSavedByV1 } from './artifactBinaryV1.js';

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
