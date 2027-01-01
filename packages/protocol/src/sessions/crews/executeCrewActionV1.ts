import type { ActionExecuteResult } from '../../actions/actionExecutionResult.js';
import { readActionFailureEnvelope } from '../../actions/executor/actionFailureEnvelope.js';
import { invalidActionOutputFailure } from '../../actions/executor/resultProjection.js';
import { ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1 } from '../../artifacts/artifactActionIdsV1.js';
import { readArtifactDeleteHeaderV1 } from '../../artifacts/artifactCollaborationActionsV1.js';
import type { ActionExecutorContext, ActionExecutorDeps } from '../../actions/executor/types.js';
import { CREW_ARTIFACT_KIND_V1 } from '../../artifacts/artifactKindV1.js';
import type { z } from '../../zodRuntimePolicy.js';
import {
  ArtifactActionOutputSchemasV1,
  type ArtifactHeaderV1Schema,
  type ArtifactActionInputV1,
  type ArtifactActionIdV1,
} from '../../artifacts/artifactActionsV1.js';
import type { CrewActionRequestV1 } from './crewActionsV1.js';
import { buildCrewArtifactHeaderV1, CrewArtifactHeaderV1Schema, isCrewArtifactHeaderV1, readCrewArtifactV1 } from './crewArtifactV1.js';

function projectCrewOwnership({ access, owner, ownerDisplayName, canManageGrants, canDelete }: Pick<z.output<typeof ArtifactHeaderV1Schema>,
  'access' | 'owner' | 'ownerDisplayName' | 'canManageGrants' | 'canDelete'>) {
  return { access, ...(owner ? { owner } : {}),
    ...(owner?.kind === 'team' && ownerDisplayName ? { ownerDisplayName } : {}), ...(canManageGrants === undefined ? {} : { canManageGrants }),
    ...(canDelete === undefined ? {} : { canDelete }) };
}

/** Typed Crew operations use the existing requester's key-holding Artifact port. */
export async function executeCrewActionV1(
  { actionId, input }: CrewActionRequestV1,
  context: ActionExecutorContext,
  runArtifactAction: NonNullable<ActionExecutorDeps['artifactAction']>,
  prepareAcknowledgement?: ActionExecutorDeps['prepareCrewUpdateAcknowledgement'],
): Promise<ActionExecuteResult> {
  const request = <T extends Exclude<ArtifactActionIdV1, typeof ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1>>(
    artifactActionId: T,
    artifactInput: ArtifactActionInputV1<T>,
    crewMutation?: true,
  ) => runArtifactAction({ actionId: artifactActionId, input: artifactInput, context, signal: context.signal,
    ...(crewMutation ? { crewMutation } : {}) });

  if (actionId === 'crews.list') {
    const result = await request('artifact.list', { ...input, kind: CREW_ARTIFACT_KIND_V1 });
    const refused = readActionFailureEnvelope(result);
    if (refused) return refused;
    const page = ArtifactActionOutputSchemasV1['artifact.list'].parse(result);
    const lockedArtifactIds = page.items.flatMap(item => item.availability?.kind === 'locked' ? [item.artifactId] : []);
    return { ok: true, result: {
      items: page.items.flatMap(item => {
        if (item.availability) return [];
        const { artifactId, header } = item;
        const parsed = CrewArtifactHeaderV1Schema.safeParse(header);
        if (!parsed.success) return [];
        const { title, description, icon, startable, marks, storeCopy } = parsed.data;
        return [{
          crewId: artifactId, name: title, startable, marks, ...projectCrewOwnership(item),
          ...(description !== undefined ? { description } : {}),
          ...(icon !== undefined ? { icon } : {}),
          ...(storeCopy ? { storeCopy } : {}),
        }];
      }),
      ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
      ...(lockedArtifactIds.length ? { lockedArtifactIds } : {}),
    } };
  }

  if (actionId === 'crews.create') {
    const { crew, crewId, owner, storeCopy } = input;
    const result = await request('artifact.create', {
      ...(crewId ? { artifactId: crewId } : {}), ...(owner ? { owner } : {}),
      header: { ...buildCrewArtifactHeaderV1(crew), ...(storeCopy ? { storeCopy } : {}) },
      body: JSON.stringify(crew),
    });
    const refused = readActionFailureEnvelope(result);
    if (refused) return refused;
    const { artifactId, revision } = ArtifactActionOutputSchemasV1['artifact.create'].parse(result);
    return { ok: true, result: { crewId: artifactId, revision } };
  }

  const { crewId } = input;
  if (actionId === 'crews.get') {
    const opened = await request('artifact.get', { artifactId: crewId });
    const refused = readActionFailureEnvelope(opened);
    if (refused) return refused;
    const { artifact } = ArtifactActionOutputSchemasV1['artifact.get'].parse(opened);
    if (!artifact || !isCrewArtifactHeaderV1(artifact.header)) {
      return { ok: false, errorCode: 'crew_not_found', error: 'crew_not_found' };
    }
    const storeCopy = CrewArtifactHeaderV1Schema.safeParse(artifact.header).data?.storeCopy;
    const crew = readCrewArtifactV1(artifact);
    if (!crew) return { ok: false, errorCode: 'crew_content_unavailable', error: 'crew_content_unavailable' };
    return { ok: true, result: { crewId, crew, revision: artifact.revision, ...projectCrewOwnership(artifact),
      ...(storeCopy ? { storeCopy } : {}),
    } };
  }

  // The key-holding Artifact transport checks write access and the exact revision.
  if (actionId === 'crews.update') {
    const { sessionId } = input;
    const acknowledgement = sessionId ? await prepareAcknowledgement?.({ sessionId, crewId }, context) : undefined;
    if (sessionId && !acknowledgement) {
      return { ok: false, errorCode: 'session_target_unavailable', error: 'session_target_unavailable', effectAttempted: false };
    }
    if (acknowledgement && !acknowledgement.ok) return acknowledgement;

    const result = await request('artifact.update', {
      artifactId: crewId, expectedRevision: input.expectedRevision,
      header: buildCrewArtifactHeaderV1(input.crew), body: JSON.stringify(input.crew),
    }, true);
    const refused = readActionFailureEnvelope(result);
    if (refused) return refused;
    const { revision } = ArtifactActionOutputSchemasV1['artifact.update'].parse(result);
    if (!acknowledgement || !sessionId || !input.editedRowIds) return { ok: true, result: { crewId, revision } };

    const members = new Map(input.crew.members.map(row => [row.rowId, row]));
    const reparentedFrom = new Map(Object.entries(input.reparentedFrom ?? {}));
    const saved = input.editedRowIds.map(rowId => {
      const row = members.get(rowId) ?? null;
      const originalParent = reparentedFrom.get(rowId);
      // Acknowledge the Session's reviewed edit before it was moved under the lead.
      return {
        rowId,
        row: row && row.parentRowId === undefined && originalParent !== undefined ? { ...row, parentRowId: originalParent } : row,
      };
    });
    try {
      await acknowledgement.acknowledge({ sessionId, crewId, revision, saved, savedCrewMembers: members });
      return { ok: true, result: { crewId, revision, sessionEditAcknowledged: true } };
    } catch {
      return { ok: true, result: { crewId, revision, sessionEditAcknowledged: false } };
    }
  }
  const selected = await request('artifact.list', { artifactIds: [crewId] });
  const refusal = readActionFailureEnvelope(selected);
  if (refusal) return refusal;
  const exact = readArtifactDeleteHeaderV1(crewId, selected);
  if (!exact.ok) return invalidActionOutputFailure(exact.error);
  const target = exact.header;
  if (target && (target.availability || target.bodyVersion === undefined)) {
    return { ok: false, errorCode: 'content_unavailable', error: 'content_unavailable' };
  }
  if (!target || target.bodyVersion === undefined || !isCrewArtifactHeaderV1(target.header)) {
    return { ok: false, errorCode: 'crew_not_found', error: 'crew_not_found' };
  }
  const result = await runArtifactAction({
    actionId: 'artifact.delete', input: { artifactId: crewId, expectedRevision: input.expectedRevision },
    context, signal: context.signal,
    admittedDeleteKind: CREW_ARTIFACT_KIND_V1,
  });
  const denied = readActionFailureEnvelope(result);
  if (denied) return denied;
  const { deleted } = ArtifactActionOutputSchemasV1['artifact.delete'].parse(result);
  return { ok: true, result: { deleted } };
}
