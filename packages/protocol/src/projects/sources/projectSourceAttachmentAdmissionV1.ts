import type { z } from '../../zodRuntimePolicy.js';
import type { PromptArtifactRefV1 } from '../../prompts/library/promptArtifactRefsV1.js';
import { WIDGET_SURFACE_ARTIFACT_KIND_V1 } from '../../widgets/widgetSurfaceArtifactV1.js';
import { SourceAttachmentV1Schema, type SourceAttachmentV1, type ProjectSourcePublicationPatchV1,
  type ProjectSourcesUpdateInputV1, type ProjectSourceV1, type ProjectSourcesReadOutputV1, type ProjectSourcesFailureV1 } from './projectSourceV1.js';
import type { ItemSharesV1 } from '../../teams/itemShareRecordV1.js';
import { CREW_ARTIFACT_KIND_V1, DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '../../artifacts/artifactKindV1.js';
import { parseActionExecuteFailure, type ActionExecuteFailure } from '../../actions/actionExecutionResult.js';
import { PROJECT_SETUP_ARTIFACT_KIND_V1 } from '../projectSetupV1.js';
import { DeploymentVersionListResultV1Schema } from '../../deployments/deploymentVersionsV1.js';
import type { DeploymentArtifactContentReferenceV1 } from '../../deployments/deploymentArtifactContentReferenceV1.js';

export type ProjectSourceArtifactReadOptionsV1 = Readonly<{
  signal?: AbortSignal;
  projectSourceId?: string;
  projectSourcePatch?: ProjectSourcePublicationPatchV1;
  /** The person attaches this very Artifact to the Project now, so the Project's people may read it. */
  attaching?: true;
  /** Whom the change in progress names; without it the saved record decides. */
  shares?: ItemSharesV1;
  bodyVersion?: number;
}>;
export type SourceArtifactRefV1 = (PromptArtifactRefV1 | Exclude<SourceAttachmentV1, { purpose: 'context' }>['ref']) & Readonly<{ serverId: string }>;

/** A Source owner or audience edit is what changes who reads the Source's content. */
export function changesProjectSourceAudienceV1(input: Readonly<{ patch: Readonly<{ owner?: unknown; audience?: unknown }> }>): boolean {
  return input.patch.owner !== undefined || input.patch.audience !== undefined;
}

/** Content kind is read from the current Artifact, never from an attachment or Source grant. */
export function isProjectSourceAttachmentKindV1(
  purpose: SourceAttachmentV1['purpose'], refKind: SourceArtifactRefV1['kind'], header: unknown,
): boolean {
  if (!header || typeof header !== 'object') return false;
  const kind: unknown = Reflect.get(header, 'kind');
  if (purpose === 'design_system') return refKind === 'design_system' && kind === DESIGN_SYSTEM_ARTIFACT_KIND_V1;
  if (purpose === 'crew') return refKind === 'crew' && kind === CREW_ARTIFACT_KIND_V1;
  if (purpose === 'onboarding_task') return refKind === 'doc' && kind === 'prompt_doc.v2';
  if (purpose === 'setup') return refKind === 'doc' && kind === PROJECT_SETUP_ARTIFACT_KIND_V1;
  if (purpose === 'dashboard') return refKind === 'doc' && kind === WIDGET_SURFACE_ARTIFACT_KIND_V1;
  return refKind === 'bundle' ? kind === 'prompt_bundle.v2' : kind === 'prompt_doc.v2' || kind === 'memory_doc.v1';
}

/** The client’s existing Artifact reader owns authentication, current access, mode and decryption. */
export async function admitProjectSourceAttachmentV1(input: Readonly<{
  attachment: z.input<typeof SourceAttachmentV1Schema>;
  sourceServerId: string;
  signal?: AbortSignal;
  readArtifact(ref: SourceArtifactRefV1, options?: ProjectSourceArtifactReadOptionsV1): Promise<Readonly<{
    artifactId: string; header: unknown;
  }> | null>;
}>): Promise<Readonly<{ ok: true }> | Readonly<{ ok: false; error: 'artifact_unavailable' | 'artifact_wrong_kind' }> | ActionExecuteFailure> {
  input.signal?.throwIfAborted();
  const parsed = SourceAttachmentV1Schema.safeParse(input.attachment);
  if (!parsed.success) return { ok: false, error: 'artifact_wrong_kind' };
  const attachment = parsed.data;
  const ref = attachment.purpose === 'context' ? attachment.entry.ref : attachment.ref;
  const qualified = { ...ref, serverId: ref.serverId ?? input.sourceServerId };
  try {
    const options = input.signal ? { signal: input.signal } : undefined;
    const artifact = await input.readArtifact(qualified, attachment.purpose === 'design_system'
      ? { ...options, bodyVersion: attachment.revision.bodyVersion } : options);
    input.signal?.throwIfAborted();
    if (!artifact || artifact.artifactId !== ref.artifactId) return { ok: false, error: 'artifact_unavailable' };
    return isProjectSourceAttachmentKindV1(attachment.purpose, ref.kind, artifact.header)
      ? { ok: true } : { ok: false, error: 'artifact_wrong_kind' };
  } catch (error) {
    input.signal?.throwIfAborted();
    return parseActionExecuteFailure(error) ?? { ok: false, error: 'artifact_unavailable' };
  }
}

export type ProjectSourceVersionMovePortsV1 = Readonly<{
  list(input: Readonly<{ serverId: string; projectSourceId: string }>): Promise<unknown>;
  open(artifactId: string, options: ProjectSourceArtifactReadOptionsV1): Promise<Readonly<{
    revision: Readonly<{ headerVersion: number; bodyVersion: number }>;
  }> | null>;
}>;

/** Select publication inputs once; the existing Artifact reader owns recipient-key preparation. */
export async function prepareProjectSourceUpdateV1(input: Readonly<{
  input: ProjectSourcesUpdateInputV1;
  shares?: ItemSharesV1;
  signal?: AbortSignal;
  openedSource?: ProjectSourceV1;
  readSource(): Promise<ProjectSourcesReadOutputV1 | ActionExecuteFailure>;
  readArtifact: Parameters<typeof admitProjectSourceAttachmentV1>[0]['readArtifact'];
  versionMove?: ProjectSourceVersionMovePortsV1;
  prepareTelemetryCollectorGrant?(input: ProjectSourcesUpdateInputV1, shares?: ItemSharesV1): Promise<DeploymentArtifactContentReferenceV1 | null | undefined>;
}>): Promise<Readonly<{ ok: true; telemetryCollectorGrant?: DeploymentArtifactContentReferenceV1 | null }> | ProjectSourcesFailureV1 | ActionExecuteFailure> {
  const { patch, serverId, sourceId } = input.input;
  const intent = patch.attachment;
  const publicationPatch: ProjectSourcePublicationPatchV1 = {
    ...(patch.owner === undefined ? {} : { owner: patch.owner }),
    ...(patch.audience === undefined ? {} : { audience: patch.audience }),
  };
  const publicationRead: typeof input.readArtifact = (ref, options) => input.readArtifact(ref, { ...options,
    projectSourceId: sourceId, ...(input.shares ? { shares: input.shares } : {}), ...(changesProjectSourceAudienceV1(input.input) ? { projectSourcePatch: publicationPatch } : {}) });
  const attached = intent?.kind === 'attach' && intent.attachment.purpose === 'setup' ? intent.attachment : undefined;
  let setup: Extract<SourceAttachmentV1, { purpose: 'setup' }> | undefined;
  const move = input.versionMove;
  const movesTo = move && patch.owner?.kind === 'team' ? patch.owner : undefined;
  // A new setup is already selected; only a move into a Team still needs the Source itself.
  if (changesProjectSourceAudienceV1(input.input) && (!attached || movesTo)) {
    input.signal?.throwIfAborted();
    let source = input.openedSource;
    if (!source || source.id !== sourceId || source.revision !== input.input.expectedRevision) {
      const current = await input.readSource();
      input.signal?.throwIfAborted();
      if (!current.ok) return current;
      source = current.source;
    }
    if (move && movesTo && (source.owner?.kind !== 'team' || movesTo.teamId !== source.owner.teamId)) {
      try {
        const response = await move.list({ serverId, projectSourceId: sourceId });
        const versions = DeploymentVersionListResultV1Schema.safeParse(response);
        if (!versions.success) return parseActionExecuteFailure(response) ?? { ok: false, error: 'source_move_documents_unavailable' };
        const references = new Map(versions.data.items.flatMap(item => item.mayChange && item.content
          ? [[item.content.artifactId, item.content] as const] : []));
        for (const reference of references.values()) {
          input.signal?.throwIfAborted();
          const opened = await move.open(reference.artifactId, {
            signal: input.signal, projectSourceId: sourceId, projectSourcePatch: publicationPatch, attaching: true, shares: input.shares,
          });
          if (opened?.revision.headerVersion !== reference.headerVersion || opened.revision.bodyVersion !== reference.bodyVersion) {
            return { ok: false, error: 'source_move_documents_unavailable' };
          }
        }
      } catch (error) {
        input.signal?.throwIfAborted();
        return parseActionExecuteFailure(error) ?? { ok: false, error: 'source_move_documents_unavailable' };
      }
    }
    setup = source.attachments?.find(attachment => attachment.purpose === 'setup');
    if (setup && intent?.kind === 'detach' && intent.purpose === 'setup'
      && setup.ref.artifactId === intent.ref.artifactId && setup.ref.kind === intent.ref.kind
      && (setup.ref.serverId ?? serverId) === (intent.ref.serverId ?? serverId)) setup = undefined;
  }
  if (attached) setup = attached;
  if (setup) {
    const admission = await admitProjectSourceAttachmentV1({ attachment: setup, sourceServerId: serverId,
      signal: input.signal, readArtifact: (ref, options) => publicationRead(ref, setup === attached ? { ...options, attaching: true } : options) });
    if (!admission.ok) return admission;
  }
  if (intent?.kind === 'attach' && intent.attachment.purpose !== 'setup') {
    const admission = await admitProjectSourceAttachmentV1({ attachment: intent.attachment, sourceServerId: serverId,
      signal: input.signal, readArtifact: input.readArtifact });
    if (!admission.ok) return admission;
  }
  if (changesProjectSourceAudienceV1(input.input) && input.prepareTelemetryCollectorGrant) {
    try {
      const grant = await input.prepareTelemetryCollectorGrant(input.input, input.shares);
      if (grant !== undefined) return { ok: true, telemetryCollectorGrant: grant };
    } catch (error) {
      input.signal?.throwIfAborted();
      return parseActionExecuteFailure(error) ?? { ok: false, error: 'artifact_unavailable' };
    }
  }
  return { ok: true };
}
