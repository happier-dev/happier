import { isWorkflowPublicationHeaderV1, WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '../../artifacts/artifactKindV1.js';
import { deriveAccountPrivateArtifactCreateIdentityV1, type ArtifactIdScopeV1 } from '../../artifacts/idScope.js';
import type { ArtifactRevisionV1 } from '../../artifacts/artifactRevisionV1.js';
import { projectPortableWorkflowDefinitionV1 } from '../../registries/registryWorkflowPublicationV1.js';
import {
  WorkflowDefinitionArtifactBodyV1ReadSchema,
  WorkflowDefinitionArtifactHeaderV1ReadSchema,
} from '../../workflows/workflowDefinitionV1.js';
import type { ArtifactPublicLinkKeyholdingResourceV1 } from './artifactPublicLinkActions.js';

export type WorkflowPublicLinkCopyWriteV1 = Readonly<{
  artifactId: string;
  idScope: ArtifactIdScopeV1;
  header: Readonly<Record<string, unknown> & { metadata: Readonly<{ title: string; description?: string }> }>;
  body: string;
  expectedRevision?: ArtifactRevisionV1;
  signal?: AbortSignal;
}>;

export function workflowPublicLinkCopyUnavailable(): never {
  throw Object.assign(new Error('artifact_content_unavailable'), { code: 'artifact_content_unavailable' });
}

export function isWorkflowPublicLinkSourceV1(resource: ArtifactPublicLinkKeyholdingResourceV1): boolean {
  return resource.header.kind === WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 && !isWorkflowPublicationHeaderV1(resource.header);
}

export function workflowPublicLinkCopyIdentityV1(source: ArtifactPublicLinkKeyholdingResourceV1) {
  if (!source.ownerAccountId || (source.encryptionMode === 'e2ee') !== (source.dataKey !== null)) workflowPublicLinkCopyUnavailable();
  return deriveAccountPrivateArtifactCreateIdentityV1(
    source.ownerAccountId, JSON.stringify(['workflow-publication.v1', source.artifactId]), source.dataKey,
  );
}

export function workflowPublicLinkCopyWriterInputV1(
  source: ArtifactPublicLinkKeyholdingResourceV1,
  identity: ReturnType<typeof workflowPublicLinkCopyIdentityV1>,
  expectedRevision: ArtifactRevisionV1 | undefined,
  signal?: AbortSignal,
): WorkflowPublicLinkCopyWriteV1 {
  const header = WorkflowDefinitionArtifactHeaderV1ReadSchema.safeParse(source.header);
  if (!header.success || header.data.definitionId !== source.artifactId || !source.revision || typeof source.body !== 'string') {
    workflowPublicLinkCopyUnavailable();
  }
  if (header.data.revision.headerVersion !== source.revision.headerVersion || header.data.revision.bodyVersion !== source.revision.bodyVersion) {
    throw Object.assign(new Error('version_mismatch'), { code: 'version_mismatch' });
  }
  let raw: unknown;
  try { raw = JSON.parse(source.body); }
  catch { workflowPublicLinkCopyUnavailable(); }
  const body = WorkflowDefinitionArtifactBodyV1ReadSchema.safeParse(raw);
  if (!body.success) workflowPublicLinkCopyUnavailable();
  const { title, description } = header.data.metadata;
  return {
    ...identity,
    header: {
      kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
      publication: true,
      definitionId: identity.artifactId,
      revision: {
        headerVersion: (expectedRevision?.headerVersion ?? 0) + 1,
        bodyVersion: (expectedRevision?.bodyVersion ?? 0) + 1,
      },
      metadata: { title, ...(description === undefined ? {} : { description }) },
    },
    body: JSON.stringify({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1, definition: projectPortableWorkflowDefinitionV1(body.data.definition) }),
    expectedRevision, signal,
  };
}

export function workflowPublicLinkCopyRefreshInputV1(
  source: ArtifactPublicLinkKeyholdingResourceV1,
  identity: ReturnType<typeof workflowPublicLinkCopyIdentityV1>,
  copy: ArtifactPublicLinkKeyholdingResourceV1,
  signal?: AbortSignal,
): WorkflowPublicLinkCopyWriteV1 | undefined {
  const next = workflowPublicLinkCopyWriterInputV1(source, identity, copy.revision, signal);
  const currentHeader = WorkflowDefinitionArtifactHeaderV1ReadSchema.safeParse(copy.header);
  const nextMetadata = next.header.metadata;
  if (currentHeader.success && currentHeader.data.metadata.title === nextMetadata.title
    && currentHeader.data.metadata.description === nextMetadata.description && copy.body === next.body) return;
  return next;
}
