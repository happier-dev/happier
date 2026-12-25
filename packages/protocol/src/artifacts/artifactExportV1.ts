import type { ArtifactBlobReferenceV1, ArtifactBodyV1 } from './artifactBinaryV1.js';
import { readPromptDocInLibrary } from '../prompts/library/promptLibraryActionOperations.js';

/** What a saved copy of an opened document contains, for a download and for a workspace file alike: text as UTF-8 Markdown, files as they are. */
export async function readArtifactExportContentV1(artifact: Readonly<{
  id: string;
  header: Readonly<Record<string, unknown>> | null;
  body: ArtifactBodyV1 | null;
  revision: Readonly<{ headerVersion: number; bodyVersion: number }>;
}>, signal?: AbortSignal): Promise<Readonly<{ ok: true; bytes: Uint8Array }> | Readonly<{ ok: true; reference: ArtifactBlobReferenceV1 }>
  | Readonly<{ ok: false; errorCode: string; error: string }>> {
  const { id, header, body, revision } = artifact;
  if (body === null) return { ok: false, errorCode: 'artifact_not_binary', error: 'This document has no content to save as a file.' };
  if (typeof body !== 'string') return { ok: true, reference: body };
  if (header?.kind !== 'prompt_doc.v2') return { ok: true, bytes: new TextEncoder().encode(body) };
  const document = await readPromptDocInLibrary({ artifactId: id, ...(signal ? { signal } : {}),
    store: { read: async () => ({ id, header, body, revision }) } });
  return document.ok ? { ok: true, bytes: new TextEncoder().encode(document.markdown) }
    : { ok: false, errorCode: document.errorCode, error: "This document's saved text can't be read, so it can't be saved as a file." };
}
