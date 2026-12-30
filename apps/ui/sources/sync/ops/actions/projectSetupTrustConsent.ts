import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { projectWorkspaceRefV1, resolveWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { rememberAdmittedProjectSetupConsentV1, type RememberProjectSetupConsentResult } from '@happier-dev/protocol/workspaces/projectSetup/projectSetupConsent';
export { matchesRetainedCheckout, type RememberProjectSetupConsentResult } from '@happier-dev/protocol/workspaces/projectSetup/projectSetupConsent';

import {
  ProjectTrustOperationError,
  readProjectTrust,
  rememberReviewedProjectEffect,
} from '@/sync/api/account/apiProjectTrust';
import { storage } from '@/sync/domains/state/storage';
import { readCurrentProjectAccountRows } from '@/sync/store/domains/projectAccountRows';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { QualifiedActionOperation } from '@/sync/domains/actionOperations/qualifiedActionOperation';
import { publishActionOperationObservation } from '@/sync/domains/actionOperations/actionOperationRuntime';
import { readRpcErrorCode } from '@/sync/runtime/rpcErrors';
import { HappyError } from '@/utils/errors/errors';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

/** Read the saved basis to submit to the Machine's exact setup admission. */
export async function readRememberedProjectSetupDigest(
  scope: ServerAccountScope,
  workspace: WorkspaceAddressV1,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const project = resolveProjectSetupProject(scope, workspace);
  if (!project) return undefined;
  const row = await readProjectTrust(scope, project, signal);
  return row.status === 'present' ? row.value.reviewedEffectDigest : undefined;
}

/** The projects.prepare effect, reached only after present-user Action admission. */
export async function rememberAdmittedProjectSetupConsent(input: Readonly<{
  scope: ServerAccountScope;
  workspace: WorkspaceAddressV1;
  reviewedEffectDigest: string;
  operation: QualifiedActionOperation;
  refreshOperation: () => Promise<ActionOperationSnapshotV1 | null>;
  signal?: AbortSignal;
}>): Promise<RememberProjectSetupConsentResult> {
  const workspace = { ...input.workspace, serverId: resolveServerProfileScopeIdForIdentifier(input.workspace.serverId) };
  const retained = input.operation;
  const project = resolveProjectSetupProject(input.scope, workspace);
  if (!project) return { kind: 'unavailable', code: 'project_unavailable' };
  try {
    return await rememberAdmittedProjectSetupConsentV1({ scope: input.scope, workspace,
      reviewedEffectDigest: input.reviewedEffectDigest, operation: retained.snapshot, project,
      refreshOperation: input.refreshOperation,
      observeOperation: operation => publishActionOperationObservation({ serverId: retained.serverId, machineId: retained.snapshot.scope.machineId,
        observation: 'available', snapshots: [operation] }),
      readTrust: () => readProjectTrust(input.scope, project, input.signal),
      rememberEffect: value => rememberReviewedProjectEffect(input.scope, value, input.signal),
    });
  } catch (error) {
    if (error instanceof ProjectTrustOperationError) {
      return error.code === 'project_setup_effect_changed'
        ? { kind: 'changed' }
        : { kind: 'unavailable', code: error.code };
    }
    return { kind: 'unavailable', code: (error instanceof HappyError ? error.code : readRpcErrorCode(error)) ?? 'project_setup_requester_review_unavailable' };
  }
}

/** The accepted Project of a qualified checkout, including a self Project. */
export function resolveProjectSetupProject(
  scope: ServerAccountScope,
  workspace: Omit<WorkspaceAddressV1, 'workspaceId'>,
) {
  const rows = readCurrentProjectAccountRows({
    projectAccountRows: storage.getState().projectAccountRows,
    profileScope: scope,
  });
  const resolved = resolveWorkspaceRefV1(rows?.workspaceRefs ?? [], workspace, {
    normalizeServerId: resolveServerProfileScopeIdForIdentifier,
  });
  return resolved.kind === 'resolved' ? {
    serverId: resolveServerProfileScopeIdForIdentifier(workspace.serverId),
    projectId: projectWorkspaceRefV1(resolved.ref).projectKey,
  } : null;
}
