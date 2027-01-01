import { throwIfAborted } from '../abortSignal.js';
import type { ArtifactBlobReferenceV1, ArtifactBodyV1 } from './artifactBinaryV1.js';
import { readPromptDocArtifactContentV1 } from '../prompts/library/promptLibraryActionOperations.js';
import { artifactKindIsTextDocumentV1, artifactSupportsProseCollaborationV1 } from './artifactSharingV1.js';

type SavedArtifactContent = Readonly<{
  header: Readonly<Record<string, unknown>> | null;
  body: ArtifactBodyV1 | null;
}>;

/** The text displayed and reviewed from an opened edition of a Document. */
export function readArtifactReviewTextV1({ header, body }: SavedArtifactContent) {
  if (header?.kind === 'prompt_doc.v2') {
    return readPromptDocArtifactContentV1({ header, body: typeof body === 'string' ? body : null });
  }
  if (typeof body !== 'string' || !artifactKindIsTextDocumentV1(header?.kind)
    || !artifactSupportsProseCollaborationV1({ header: header ?? {}, body })) {
    return { ok: false, errorCode: 'prompt_doc_wrong_kind', error: 'prompt_doc_wrong_kind' } as const;
  }
  return { ok: true, title: typeof header?.title === 'string' ? header.title : '', markdown: body } as const;
}

/** What a saved copy of an opened document contains, for a download and for a workspace file alike: text as UTF-8 Markdown, files as they are. */
export async function readArtifactExportContentV1(artifact: Readonly<{
  id: string;
  header: Readonly<Record<string, unknown>> | null;
  body: ArtifactBodyV1 | null;
  revision: Readonly<{ headerVersion: number; bodyVersion: number }>;
}>, signal?: AbortSignal): Promise<Readonly<{ ok: true; bytes: Uint8Array }> | Readonly<{ ok: true; reference: ArtifactBlobReferenceV1 }>
  | Readonly<{ ok: false; errorCode: string; error: string }>> {
  const { header, body } = artifact;
  if (body === null) return { ok: false, errorCode: 'artifact_not_binary', error: 'This document has no content to save as a file.' };
  if (typeof body !== 'string') return { ok: true, reference: body };
  if (header?.kind !== 'prompt_doc.v2') return { ok: true, bytes: new TextEncoder().encode(body) };
  throwIfAborted(signal);
  const document = readPromptDocArtifactContentV1({ header, body });
  return document.ok ? { ok: true, bytes: new TextEncoder().encode(document.markdown) }
    : { ok: false, errorCode: document.errorCode, error: "This document's saved text can't be read, so it can't be saved as a file." };
}
