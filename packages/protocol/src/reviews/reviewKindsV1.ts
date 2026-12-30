import { z } from '../zodRuntimePolicy.js';
import type { ArtifactBodyV1 } from '../artifacts/artifactBinaryV1.js';
import { ArtifactRevisionV1Schema, type ArtifactRevisionV1 } from '../artifacts/artifactRevisionV1.js';
import { PromptDocArtifactRefV1Schema } from '../prompts/library/promptArtifactRefsV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { defineProtocolLiteral, defineProtocolUnion } from '../plugins/actions/protocolComposableSchema.js';

export const ReviewEngineIdSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
export type ReviewEngineId = z.infer<typeof ReviewEngineIdSchema>;

export const ReviewSubjectKindV1ProtocolSchema = defineProtocolUnion([
  defineProtocolLiteral('comparison'), defineProtocolLiteral('pull_request'), defineProtocolLiteral('repository'), defineProtocolLiteral('document'),
]);
export const ReviewSubjectKindV1Schema = asProtocolZod(ReviewSubjectKindV1ProtocolSchema);
export const ReviewDocumentSubjectV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('document'),
  artifactId: z.string().check(z.minLength(1)),
  bodyVersion: ArtifactRevisionV1Schema.shape.bodyVersion,
}));
export type ReviewDocumentSubjectV1 = z.infer<typeof ReviewDocumentSubjectV1Schema>;
export type ReviewDocumentEditionRequestV1 = Readonly<{
  artifactId: string;
  bodyVersion?: number;
}>;
/** The authorized edition carried to the execution host and retained for its findings. */
export const ReviewDocumentEditionV1Schema = lazyZodSchema(() => z.strictObject({
  ref: PromptDocArtifactRefV1Schema,
  revision: ArtifactRevisionV1Schema,
  title: z.string(),
  markdown: z.string(),
}));
export type ReviewDocumentEditionV1 = z.infer<typeof ReviewDocumentEditionV1Schema>;

export const REVIEW_DOCUMENT_SENTENCE_GUIDANCE_V1 = 'Review the exact saved Document below. Use evidence to quote the full relevant sentence verbatim. Omit evidence when no sentence supports the finding.';
export async function materializeReviewDocumentEditionV1(subject: ReviewDocumentEditionRequestV1, artifact: Readonly<{
  id: string;
  header: Readonly<Record<string, unknown>> | null;
  revision: ArtifactRevisionV1;
  body: ArtifactBodyV1 | null;
}> | null, options: Readonly<{ serverId?: string; signal?: AbortSignal }> = {}) {
  if (!artifact) return { ok: false, errorCode: 'not_found', error: 'not_found', effectAttempted: false } as const;
  if (artifact.id !== subject.artifactId
    || (subject.bodyVersion !== undefined && artifact.revision.bodyVersion !== subject.bodyVersion)) {
    return { ok: false, errorCode: 'artifact_revision_unavailable', error: 'artifact_revision_unavailable', effectAttempted: false } as const;
  }
  const { readPromptDocInLibrary } = await import('../prompts/library/promptLibraryActionOperations.js');
  const document = await readPromptDocInLibrary({ artifactId: subject.artifactId, signal: options.signal,
    store: { read: async () => ({ ...artifact, body: typeof artifact.body === 'string' ? artifact.body : null }) } });
  if (!document.ok) return document;
  const edition: ReviewDocumentEditionV1 = {
    ref: { kind: 'doc', artifactId: document.artifactId, ...(options.serverId ? { serverId: options.serverId } : {}) },
    revision: document.revision,
    title: document.title,
    markdown: document.markdown,
  };
  const selected: ReviewDocumentSubjectV1 = { kind: 'document', artifactId: document.artifactId, bodyVersion: document.revision.bodyVersion };
  return { ok: true, edition, subject: selected } as const;
}

export const ReviewSourceKindV1Schema = z.enum(['direct', 'workflow']);
export const ReviewRoundStateV1Schema = z.enum(['running', 'completed', 'partial', 'failed', 'cancelled']);
export type ReviewSubjectKindV1 = z.infer<typeof ReviewSubjectKindV1Schema>;
export type ReviewSourceKindV1 = z.infer<typeof ReviewSourceKindV1Schema>;
export type ReviewRoundStateV1 = z.infer<typeof ReviewRoundStateV1Schema>;
