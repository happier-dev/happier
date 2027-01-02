import { PublicPageHeaderV1Schema, readPublicPageV1 } from '../../artifacts/publicPageV1.js';
import { isWorkflowPublicationHeaderV1, PUBLIC_PAGE_ARTIFACT_KIND_V1, WORKFLOW_DEFINITION_ARTIFACT_KIND_V1, WORKFLOW_PUBLICATION_INDEXED_KIND_V1 } from '../../artifacts/artifactKindV1.js';
import { artifactAnonymousPublicCopyKindV1, projectArtifactPublicPageV1 } from '../../artifacts/artifactSharingV1.js';
import { deriveAccountPrivateArtifactCreateIdentityV1, type ArtifactIdScopeV1 } from '../../artifacts/idScope.js';
import type { ArtifactRevisionV1 } from '../../artifacts/artifactRevisionV1.js';
import { projectPortableWorkflowDefinitionV1 } from '../../registries/registryWorkflowPublicationV1.js';
import {
  WorkflowDefinitionArtifactBodyV1ReadSchema,
  WorkflowDefinitionArtifactHeaderV1ReadSchema,
} from '../../workflows/workflowDefinitionV1.js';
import { prepareEditableWorkflowDefinitionV1 } from '../../workflows/workflowDefinitionRunWhenV1.js';
import { omitWorkflowSavedFromV1 } from '../../workflows/workflowV1.js';
import { createActionExecuteFailureError } from '../actionExecutionResult.js';
import type { ArtifactPublicLinkKeyholdingResourceV1 } from './artifactPublicLinkActions.js';

export type ArtifactPublicCopyWriteV1 = Readonly<{
  artifactId: string;
  idScope: ArtifactIdScopeV1;
  header: Readonly<Record<string, unknown>>;
  body: string;
  expectedRevision?: ArtifactRevisionV1;
  signal?: AbortSignal;
}>;

export function artifactPublicCopyUnavailable(): never {
  throw Object.assign(new Error('artifact_content_unavailable'), { code: 'artifact_content_unavailable' });
}

export function readArtifactPublicCopyKindV1(resource: ArtifactPublicLinkKeyholdingResourceV1) {
  return isWorkflowPublicationHeaderV1(resource.header) ? undefined : artifactAnonymousPublicCopyKindV1(resource.header.kind);
}

type PublicCopyKind = NonNullable<ReturnType<typeof readArtifactPublicCopyKindV1>>;

export function isArtifactPublicCopyHeaderV1(kind: PublicCopyKind, header: Readonly<Record<string, unknown>>): boolean {
  return kind === WORKFLOW_PUBLICATION_INDEXED_KIND_V1
    ? isWorkflowPublicationHeaderV1(header) : PublicPageHeaderV1Schema.safeParse(header).success;
}

/** Home can address the copy for source retirement, including after the link is revoked. */
export function deriveArtifactPublicPageIdentityV1(accountId: string, sourceArtifactId: string) {
  return deriveAccountPrivateArtifactCreateIdentityV1(
    accountId, JSON.stringify([PUBLIC_PAGE_ARTIFACT_KIND_V1, sourceArtifactId]), null,
  );
}

export function artifactPublicCopyIdentityV1(source: ArtifactPublicLinkKeyholdingResourceV1, kind: PublicCopyKind) {
  if (!source.ownerAccountId || (source.encryptionMode === 'e2ee') !== (source.dataKey !== null)) artifactPublicCopyUnavailable();
  if (kind === PUBLIC_PAGE_ARTIFACT_KIND_V1) return deriveArtifactPublicPageIdentityV1(source.ownerAccountId, source.artifactId);
  return deriveAccountPrivateArtifactCreateIdentityV1(
    source.ownerAccountId, JSON.stringify([kind, source.artifactId]), source.dataKey,
  );
}

export function artifactPublicCopyWriterInputV1(
  source: ArtifactPublicLinkKeyholdingResourceV1,
  kind: PublicCopyKind,
  identity: ReturnType<typeof artifactPublicCopyIdentityV1>,
  expectedRevision: ArtifactRevisionV1 | undefined,
  signal?: AbortSignal,
): ArtifactPublicCopyWriteV1 {
  if (kind === PUBLIC_PAGE_ARTIFACT_KIND_V1) {
    const page = projectArtifactPublicPageV1(source, Date.now());
    if (!page) artifactPublicCopyUnavailable();
    const { v, title, description } = page;
    return {
      ...identity,
      header: { kind, v, title, ...(description === undefined ? {} : { description }) },
      body: JSON.stringify(page),
      expectedRevision, signal,
    };
  }
  const header = WorkflowDefinitionArtifactHeaderV1ReadSchema.safeParse(source.header);
  if (!header.success || header.data.definitionId !== source.artifactId || !source.revision || typeof source.body !== 'string') {
    artifactPublicCopyUnavailable();
  }
  if (header.data.revision.headerVersion !== source.revision.headerVersion || header.data.revision.bodyVersion !== source.revision.bodyVersion) {
    throw Object.assign(new Error('version_mismatch'), { code: 'version_mismatch' });
  }
  let raw: unknown;
  try { raw = JSON.parse(source.body); }
  catch { artifactPublicCopyUnavailable(); }
  const body = WorkflowDefinitionArtifactBodyV1ReadSchema.safeParse(raw);
  if (!body.success) artifactPublicCopyUnavailable();
  const definition = projectPortableWorkflowDefinitionV1(omitWorkflowSavedFromV1(body.data.definition));
  const { editability } = prepareEditableWorkflowDefinitionV1(definition);
  if (editability) {
    throw createActionExecuteFailureError({
      ok: false,
      errorCode: editability.issue.code,
      error: editability.issue.message,
      details: { issues: [editability.issue] },
      effectAttempted: false,
    });
  }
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
    body: JSON.stringify({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1, definition }),
    expectedRevision, signal,
  };
}

export function artifactPublicCopyRefreshInputV1(
  source: ArtifactPublicLinkKeyholdingResourceV1,
  kind: PublicCopyKind,
  identity: ReturnType<typeof artifactPublicCopyIdentityV1>,
  copy: ArtifactPublicLinkKeyholdingResourceV1,
  signal?: AbortSignal,
): ArtifactPublicCopyWriteV1 | undefined {
  const next = artifactPublicCopyWriterInputV1(source, kind, identity, copy.revision, signal);
  if (kind === PUBLIC_PAGE_ARTIFACT_KIND_V1) {
    const currentPage = readPublicPageV1(copy.header, copy.body);
    const nextPage = readPublicPageV1(next.header, next.body);
    if (currentPage && nextPage && JSON.stringify({ ...currentPage, sharedAtMs: nextPage.sharedAtMs }) === JSON.stringify(nextPage)) return;
    return next;
  }
  const currentHeader = WorkflowDefinitionArtifactHeaderV1ReadSchema.safeParse(copy.header);
  const nextHeader = WorkflowDefinitionArtifactHeaderV1ReadSchema.parse(next.header);
  if (currentHeader.success && currentHeader.data.metadata.title === nextHeader.metadata.title
    && currentHeader.data.metadata.description === nextHeader.metadata.description && copy.body === next.body) return;
  return next;
}
