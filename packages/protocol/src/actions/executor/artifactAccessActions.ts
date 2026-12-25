import {
  ArtifactAccessActionInputSchemasV1,
  ArtifactAccessActionOutputSchemasV1,
  ArtifactAccessErrorCodeV1Schema,
  type ArtifactAccessActionIdV1,
  type ArtifactAccessGrantsListInputV1,
  type ArtifactAccessGrantSetInputV1,
  type ArtifactAccessGrantRemoveInputV1,
  type ArtifactAccessGrantsListResponseV1,
  type ArtifactAccessGrantMutationResponseV1,
} from '../../artifacts/artifactAccessV1.js';
import { getArtifactUseTargetV1, type ArtifactSharingResourceV1 } from '../../artifacts/artifactSharingV1.js';
import type { ItemSharesV1 } from '../../teams/itemShareRecordV1.js';
import { createActionExecuteFailureError, parseActionExecuteFailure } from '../actionExecutionResult.js';

export type ArtifactAccessActionTransportV1 = Readonly<{
  list: (input: ArtifactAccessGrantsListInputV1, signal?: AbortSignal) => Promise<ArtifactAccessGrantsListResponseV1>;
  set: (input: ArtifactAccessGrantSetInputV1, signal?: AbortSignal, shares?: ItemSharesV1) => Promise<ArtifactAccessGrantMutationResponseV1>;
  remove: (input: ArtifactAccessGrantRemoveInputV1, signal?: AbortSignal, shares?: ItemSharesV1) => Promise<ArtifactAccessGrantMutationResponseV1>;
}>;

/** Mutations validate private content; the authenticated storage owner authorizes roster reads. */
export function createArtifactAccessActionsV1(params: Readonly<{
  read: (artifactId: string, options: Readonly<{ signal?: AbortSignal; prepareRecipients: false }>) => Promise<ArtifactSharingResourceV1 | null>;
  transport: ArtifactAccessActionTransportV1;
  prepareSharing?: (resource: ArtifactSharingResourceV1, signal?: AbortSignal) => Promise<void>;
}>) {
  return async (args: Readonly<{ actionId: ArtifactAccessActionIdV1; input: unknown; signal?: AbortSignal; shares?: ItemSharesV1 }>) => {
    try {
      args.signal?.throwIfAborted();
      const input = ArtifactAccessActionInputSchemasV1[args.actionId].parse(args.input);
      if (args.actionId === 'artifact.access.grants.list') {
        const result = await params.transport.list(input, args.signal);
        args.signal?.throwIfAborted();
        return ArtifactAccessActionOutputSchemasV1[args.actionId].parse(result);
      }
      const resource = await params.read(input.artifactId, { signal: args.signal, prepareRecipients: false });
      args.signal?.throwIfAborted();
      if (!resource) throw Object.assign(new Error('artifact_not_found'), { code: 'artifact_not_found' });
      // Kind admission prevents new grants, not inspection or revocation of retained access.
      if (args.actionId === 'artifact.access.grants.set' && !getArtifactUseTargetV1(resource).canShare) {
        throw Object.assign(new Error('artifact_kind_not_shareable'), { code: 'artifact_kind_not_shareable' });
      }
      if (!resource.access) throw Object.assign(new Error('artifact_access_unavailable'), { code: 'artifact_access_unavailable' });
      if (resource.access !== 'owner' && resource.access !== 'admin') {
        throw Object.assign(new Error('artifact_access_forbidden'), { code: 'artifact_access_forbidden' });
      }
      let result: ArtifactAccessGrantMutationResponseV1;
      switch (args.actionId) {
        case 'artifact.access.grants.set': {
          await params.prepareSharing?.(resource, args.signal);
          args.signal?.throwIfAborted();
          // The person's own record already settled whether the share may follow that Project.
          const { projectSourceId: _projectSourceId, ...grant } = ArtifactAccessActionInputSchemasV1[args.actionId].parse(input);
          result = await params.transport.set(grant, args.signal, args.shares); break;
        }
        case 'artifact.access.grants.remove': result = await params.transport.remove(ArtifactAccessActionInputSchemasV1[args.actionId].parse(input), args.signal, args.shares); break;
      }
      return ArtifactAccessActionOutputSchemasV1[args.actionId].parse(result);
    } catch (error) {
      args.signal?.throwIfAborted();
      // The grant is saved but its key was refused. Returned, not thrown, so callers still learn that the effect happened.
      const committed = parseActionExecuteFailure(error);
      if (committed?.effectAttempted) return committed;
      const code = ArtifactAccessErrorCodeV1Schema.safeParse(error instanceof Error && 'code' in error ? error.code : undefined);
      if (!code.success) throw error;
      throw Object.assign(createActionExecuteFailureError({ ok: false, errorCode: code.data, error: code.data }), { cause: error });
    }
  };
}
