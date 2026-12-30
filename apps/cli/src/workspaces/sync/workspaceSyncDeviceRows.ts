import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { assertProjectAccountSnapshotTransition, parseProjectAccountSnapshotV1 } from '@happier-dev/protocol/projects/projectAccountSnapshotV1';
import type { WorkspaceSyncRelationshipWriteActionInputV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import type { OpenProjectInputV1 } from '@happier-dev/protocol/projects/openProjectV1';
import { deriveWorkspaceSyncRelationshipId } from '@happier-dev/protocol/workspaces/workspaceSyncRelationshipIdentity';
import { readWorkspaceSyncProjectOpenV1, projectWorkspaceSyncRequestSnapshotV1, readsWorkspaceSyncRequestRowsV1, readWorkspaceSyncRequestRowsV1,
  WORKSPACE_SYNC_CLIENT_REQUIRED_CODE_V1, WORKSPACE_SYNC_CLIENT_REQUIRED_MESSAGE_V1,
  type WorkspaceSyncRequestRowsV1 } from '@happier-dev/protocol/workspaces/workspaceSyncRequestRowsV1';
import { resolveWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { resolveWorkspaceSyncExecutionMachineIdV1 } from '@happier-dev/protocol/workspaces/workspaceSyncTopology';
import { isManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { readRequesterWorkspaceSyncRows, readRestrictedProjectCopySourceSeal } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { replaceWorkspaceSyncCustodyRows, retireRequesterSessionCredentialCustody,
  type RequesterSessionCredentialBinding } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import type { ActiveProjectAccountRowsSnapshot, ProjectAccountSnapshotMutation } from '@/workspaces/projectAccountRows';
import { resolveWorkspaceRefForMachineRoot } from '@/workspaces/workspaceRefsV1';
import type { WorkspaceSyncPrivateExecution } from './workspaceSyncHandoffAdapter';

/**
 * An encrypted person's Sync on another person's computer. That computer can't open the person's
 * Account rows, so their own device sends this link's rows with each request and writes the Account
 * itself. Here the rows live in the link's capture and in its private custody record, nowhere else.
 */
export type WorkspaceSyncDeviceRowsCustody = Readonly<{
  /** Keeps the record's rows at the link's current state; without the link there is nothing to keep. */
  save(snapshot: ActiveProjectAccountRowsSnapshot): Promise<void>;
  /** Stop, or a creation that ended without a link, erases the record with its rows. */
  retire(): Promise<boolean>;
}>;

function failure(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

export type WorkspaceSyncRequesterRows =
  /** This computer may read the requester's Account rows. */
  | Readonly<{ kind: 'account' }>
  /** A read by an encrypted guest: this computer answers from the links it holds for them. */
  | Readonly<{ kind: 'captured' }>
  | Readonly<{ kind: 'device'; rows: WorkspaceSyncRequestRowsV1 }>;

/** The one decision where a requester's Sync rows come from. A change without the rows it needs is refused here. */
export function selectWorkspaceSyncRequesterRows(authorization?: ExternalActionExecutionAuthorizationV1): WorkspaceSyncRequesterRows {
  const binding = authorization?.binding;
  if (!binding || binding.accountEncryptionMode !== 'e2ee' || binding.accountId === binding.custodianAccountId) return { kind: 'account' };
  if (!readsWorkspaceSyncRequestRowsV1(binding.actionId)) return { kind: 'captured' };
  const rows = readRequesterWorkspaceSyncRows(authorization);
  if (!rows) throw Object.assign(failure(WORKSPACE_SYNC_CLIENT_REQUIRED_CODE_V1, WORKSPACE_SYNC_CLIENT_REQUIRED_MESSAGE_V1), { effectAttempted: false });
  return { kind: 'device', rows };
}

export function projectWorkspaceSyncDeviceSnapshot(
  rows: Parameters<typeof projectWorkspaceSyncRequestSnapshotV1>[0], accountId: string,
  accountMode: ActiveProjectAccountRowsSnapshot['accountMode'] = 'e2ee',
): ActiveProjectAccountRowsSnapshot {
  return { ...projectWorkspaceSyncRequestSnapshotV1(rows), source: 'network', accountMode, organizations: [], rows: [],
    graphRevision: 0, loadedAtMs: Date.now(), scopeKey: `workspace-sync-device:${accountId}` };
}

/** Add Machine reads the same two scoped rows on the chosen computer and its SOURCE continuation. */
export function readWorkspaceSyncOpenDeviceSnapshot(
  input: OpenProjectInputV1, authorization: ExternalActionExecutionAuthorizationV1 | undefined, serverId: string,
): ActiveProjectAccountRowsSnapshot | undefined {
  const binding = authorization?.binding;
  const actionInput = readWorkspaceSyncProjectOpenV1(input);
  const source = binding?.workspaceSyncAdmission?.source;
  const restrictedCopy = readRestrictedProjectCopySourceSeal(authorization) !== undefined;
  if (restrictedCopy && (!actionInput || actionInput.kind !== 'copy_once' || actionInput.targetManaged
    || binding?.workspaceSyncAdmission?.child || binding?.workspaceSyncAdmission?.sourceWorkspaceRefId !== actionInput.sourceWorkspaceRefId)) {
    throw failure('workspace_ref_not_ready', 'The Sync folders do not match this request');
  }
  if (!binding || !actionInput || !source || (!restrictedCopy && binding.accountEncryptionMode !== 'e2ee')) return undefined;
  const rows = readRequesterWorkspaceSyncRows(authorization);
  if (!rows && binding.accountId === binding.custodianAccountId && binding.accountId === source.custodianAccountId) return undefined;
  if (!rows) throw Object.assign(failure(WORKSPACE_SYNC_CLIENT_REQUIRED_CODE_V1, WORKSPACE_SYNC_CLIENT_REQUIRED_MESSAGE_V1), { effectAttempted: false });
  if (binding.serverIdentityId !== serverId || rows.workspaceRefs.some(ref => ref.serverId !== serverId)) {
    throw failure('workspace_ref_not_ready', 'The Sync folders do not match this Home');
  }
  const snapshot = projectWorkspaceSyncDeviceSnapshot(rows, binding.accountId, binding.accountEncryptionMode);
  if (actionInput.kind === 'copy_once') {
    const sourceRef = snapshot.workspaceRefs.find(ref => ref.id === actionInput.sourceWorkspaceRefId);
    const target = actionInput.targetManaged
      ? resolveWorkspaceRefV1(snapshot.workspaceRefs, { v: 2, kind: 'managed', serverId, ...actionInput.targetManaged, rootPath: actionInput.targetPath })
      : resolveWorkspaceRefV1(snapshot.workspaceRefs, { serverId, machineId: actionInput.targetMachineId, rootPath: actionInput.targetPath });
    if (!sourceRef || resolveWorkspaceSyncExecutionMachineIdV1(sourceRef) !== source.machineId
      || restrictedCopy && (isManagedWorkspaceRefV2(sourceRef)
        || resolveWorkspaceRefV1(snapshot.workspaceRefs, actionInput.checkout).kind !== 'resolved')
      || target.kind !== 'resolved' || target.ref.id === sourceRef.id || rows.relationship) {
      throw failure('workspace_ref_not_ready', 'The Sync folders do not match this request');
    }
  } else {
    assertWorkspaceSyncDeviceCreationRows(snapshot, { actionInput, operationId: binding.requestId, serverId, localMachineId: source.machineId });
  }
  return snapshot;
}

/** The rows serve only a link that this computer runs and that has a folder here. */
export function admitWorkspaceSyncDeviceSnapshot(rows: Parameters<typeof projectWorkspaceSyncDeviceSnapshot>[0], input: Readonly<{
  accountId: string; serverId: string; localMachineId: string; accountMode?: ActiveProjectAccountRowsSnapshot['accountMode'];
}>): ActiveProjectAccountRowsSnapshot {
  if (rows.workspaceRefs.some(ref => ref.serverId !== input.serverId)
    || !rows.workspaceRefs.some(ref => resolveWorkspaceSyncExecutionMachineIdV1(ref) === input.localMachineId)
    || rows.relationship && rows.relationship.controllerMachineId !== input.localMachineId) {
    throw failure('workspace_ref_not_ready', 'The Sync folders do not belong to this computer');
  }
  return projectWorkspaceSyncDeviceSnapshot(rows, input.accountId, input.accountMode);
}

/** A creation's rows name exactly the folders the person chose, and only this link or the one it replaces. */
export function assertWorkspaceSyncDeviceCreationRows(snapshot: ActiveProjectAccountRowsSnapshot, input: Readonly<{
  actionInput: Pick<WorkspaceSyncRelationshipWriteActionInputV1, 'sourceWorkspaceRefId' | 'targetMachineId' | 'targetPath'>
    & Readonly<{ replaceRelationshipId?: string }>;
  operationId: string; serverId: string; localMachineId: string;
}>): void {
  const { actionInput } = input;
  const source = snapshot.workspaceRefs.find(ref => ref.id === actionInput.sourceWorkspaceRefId);
  const target = resolveWorkspaceRefForMachineRoot(snapshot.workspaceRefs, { serverId: input.serverId,
    machineId: actionInput.targetMachineId, rootPath: actionInput.targetPath });
  const linkIds = [deriveWorkspaceSyncRelationshipId(input.operationId), actionInput.replaceRelationshipId];
  if (!source || resolveWorkspaceSyncExecutionMachineIdV1(source) !== input.localMachineId || !target || target.id === source.id
    || snapshot.relationships.some(relationship => !linkIds.includes(relationship.relationshipId))) {
    throw failure('workspace_ref_not_ready', 'The Sync folders do not match this request');
  }
}

/** Everything this computer holds for one person: each link's rows come from its own capture. */
export function mergeWorkspaceSyncDeviceSnapshots(
  snapshots: readonly (ActiveProjectAccountRowsSnapshot | null | undefined)[],
): ActiveProjectAccountRowsSnapshot | null {
  const present = snapshots.filter(value => value != null);
  const [first] = present;
  if (!first) return null;
  return { ...first,
    workspaceRefs: [...new Map(present.flatMap(value => value.workspaceRefs).map(ref => [ref.id, ref])).values()],
    relationships: [...new Map(present.flatMap(value => value.relationships).map(value => [value.relationshipId, value])).values()] };
}

/** The same change contract as the Account graph, applied to the link's capture only. */
export function createWorkspaceSyncDeviceRowsMutation(
  readSnapshot: () => Promise<ActiveProjectAccountRowsSnapshot>,
): ProjectAccountSnapshotMutation<ActiveProjectAccountRowsSnapshot> {
  return async (mutate, signal) => {
    signal?.throwIfAborted();
    const current = await readSnapshot();
    const before = parseProjectAccountSnapshotV1({ workspaceRefs: current.workspaceRefs, relationships: current.relationships });
    const next = parseProjectAccountSnapshotV1(await mutate(before));
    assertProjectAccountSnapshotTransition(before, next);
    const version = (current.graphRevision === 'absent' ? 0 : current.graphRevision) + 1;
    return { status: 'applied', version, snapshot: { ...current, ...next, graphRevision: version } };
  };
}

export function createWorkspaceSyncDeviceRowsCustody(
  binding: RequesterSessionCredentialBinding & Readonly<{ scope: 'workspace_sync_relationship' }>,
): WorkspaceSyncDeviceRowsCustody {
  return {
    save: async snapshot => {
      const rows = readWorkspaceSyncRequestRowsV1(snapshot, binding.sessionId);
      if (rows) await replaceWorkspaceSyncCustodyRows({ ...binding, rows });
    },
    retire: () => retireRequesterSessionCredentialCustody(binding),
  };
}

export function hasEndedWorkspaceSyncDeviceLink(execution: WorkspaceSyncPrivateExecution, relationshipId: string | undefined): boolean {
  return execution.deviceRows !== undefined && relationshipId !== undefined
    && !execution.getSnapshot?.()?.relationships.some(value => value.relationshipId === relationshipId);
}
