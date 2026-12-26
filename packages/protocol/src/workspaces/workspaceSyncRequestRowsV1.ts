import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { isActionOutcomeUnknownErrorCodeV1 } from '../actions/actionExecutionResult.js';
import { isWorkspaceSyncRelationshipControlActionId, isWorkspaceSyncRelationshipWriteActionId } from '../actions/actionIds.js';
import type { ActionExecuteResult } from '../actions/executor/types.js';
import { OpenProjectInputV1Schema, OpenProjectResultV1Schema } from '../projects/openProjectV1.js';
import { ProjectAccountSnapshotV1Schema, resolveProjectAccountWorkspaceRefRemovalV1, type ProjectAccountSnapshotV1 } from '../projects/projectAccountSnapshotV1.js';
import {
  areWorkspaceSyncRelationshipDefinitionsEqual, areWorkspaceSyncWorkerCopyProvenancesEqual, getWorkspaceSyncWorkerCopyV1,
  WorkspaceSyncRelationshipV1Schema, WorkspaceSyncRelationshipCreateActionInputV1Schema, WorkspaceSyncRelationshipWriteActionInputV1Schema,
  type WorkspaceSyncRelationshipV1, type WorkspaceSyncRelationshipWriteActionInputV1,
} from '../sessions/control/handoff/workspaceSyncSchemas.js';
import { materializeWorkspaceSyncEndpointsV1 } from './workspaceRefMaterializationV1.js';
import { resolveWorkspacePathBasenameV1, resolveWorkspaceRefV1, workspaceAddressFromRefV2 } from './workspaceRefResolutionV1.js';
import { isManagedWorkspaceRefV2, WorkspaceRefV1Schema, type WorkspaceRefV1 } from './workspaceRefV1.js';
import { deriveWorkspaceSyncRelationshipId } from './workspaceSyncRelationshipIdentity.js';
import { resolveWorkspaceSyncExecutionMachineIdV1 } from './workspaceSyncTopology.js';

/** An encrypted person's own device must bring this link's rows; the computer that runs it can't open them. */
export const WORKSPACE_SYNC_CLIENT_REQUIRED_CODE_V1 = 'workspace_sync_client_required';
export const WORKSPACE_SYNC_CLIENT_REQUIRED_MESSAGE_V1 = 'Start this Sync from the Happier app or your own computer.';

/**
 * The opened Account rows of one Sync link: its two folders and, when it already exists, the link.
 * They travel only inside the sealed request of an encrypted person whose link runs on another
 * person's computer. They prove no permission and no ownership.
 */
export const WorkspaceSyncRequestRowsV1Schema = lazyZodSchema(() => z.strictObject({
  workspaceRefs: z.array(WorkspaceRefV1Schema).check(z.length(2)),
  relationship: z.optional(WorkspaceSyncRelationshipV1Schema),
}).check(z.refine(rows => ProjectAccountSnapshotV1Schema.safeParse(projectWorkspaceSyncRequestSnapshotV1(rows)).success,
  { message: 'Sync rows must hold one link and its two folders' })));
export type WorkspaceSyncRequestRowsV1 = Readonly<z.infer<typeof WorkspaceSyncRequestRowsV1Schema>>;

export function projectWorkspaceSyncRequestSnapshotV1(rows: Readonly<{
  workspaceRefs: readonly WorkspaceRefV1[]; relationship?: WorkspaceSyncRelationshipV1;
}>): ProjectAccountSnapshotV1 {
  return { workspaceRefs: rows.workspaceRefs, relationships: rows.relationship ? [rows.relationship] : [] };
}

/** The same rows, read back from a one-link snapshot after the link changed. */
export function readWorkspaceSyncRequestRowsV1(snapshot: ProjectAccountSnapshotV1, relationshipId: string): WorkspaceSyncRequestRowsV1 | null {
  const relationship = snapshot.relationships.find(value => value.relationshipId === relationshipId);
  if (!relationship) return null;
  const parsed = WorkspaceSyncRequestRowsV1Schema.safeParse({ relationship,
    workspaceRefs: snapshot.workspaceRefs.filter(ref => ref.id === relationship.alphaWorkspaceRefId || ref.id === relationship.betaWorkspaceRefId) });
  return parsed.success ? parsed.data : null;
}

export function readsWorkspaceSyncRequestRowsV1(actionId: string): boolean {
  return isWorkspaceSyncRelationshipWriteActionId(actionId) || isWorkspaceSyncRelationshipControlActionId(actionId);
}

/** Remote Project Open can use the requesting device's two Workspace rows. */
export function readWorkspaceSyncProjectOpenV1(input: unknown) {
  const parsed = OpenProjectInputV1Schema.safeParse(input);
  if (!parsed.success) return null;
  const { machineId, serverId, source, materialization } = parsed.data;
  if ((source.kind !== 'workspace' && source.kind !== 'source') || !source.checkout || materialization.kind !== 'sync') return null;
  const { checkout } = source;
  const selection = { sourceWorkspaceRefId: checkout.workspaceId, targetMachineId: machineId, targetPath: materialization.targetPath };
  if (materialization.workspaceAction.kind === 'copy_once') {
    if (resolveWorkspaceSyncExecutionMachineIdV1(checkout) === machineId) return null;
    return { kind: 'copy_once' as const, ...selection, serverId, checkout, targetManaged: materialization.targetManaged };
  }
  if (source.kind !== 'workspace' || checkout.kind === 'managed' || materialization.targetManaged
    || materialization.workspaceAction.kind !== 'create_relationship') return null;
  const { mode, contentPolicy } = materialization.workspaceAction;
  const action = WorkspaceSyncRelationshipCreateActionInputV1Schema.safeParse({
    v: 1, ...selection, mode, contentPolicy, destinationIntent: 'materialize_from_source_workspace',
  });
  return action.success ? { kind: 'create_relationship' as const, ...action.data } : null;
}

function rowsError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

function linksSameFolders(left: WorkspaceSyncRelationshipV1, right: WorkspaceSyncRelationshipV1): boolean {
  return left.alphaWorkspaceRefId === right.alphaWorkspaceRefId && left.betaWorkspaceRefId === right.betaWorkspaceRefId
    || left.alphaWorkspaceRefId === right.betaWorkspaceRefId && left.betaWorkspaceRefId === right.alphaWorkspaceRefId;
}

/** One folder pair has one link: returns this link when it exists, refuses any other link of the pair. */
export function resolveWorkspaceSyncEndpointPairV1(
  relationships: readonly WorkspaceSyncRelationshipV1[],
  requested: WorkspaceSyncRelationshipV1,
): WorkspaceSyncRelationshipV1 | null {
  if (relationships.some(relationship => linksSameFolders(relationship, requested)
    && !areWorkspaceSyncWorkerCopyProvenancesEqual(relationship, requested))) {
    throw rowsError('relationship_provenance_conflict', 'Workspace copy purpose differs from its creation provenance');
  }
  const identityMatches = relationships.filter(relationship => relationship.relationshipId === requested.relationshipId);
  if (identityMatches.length > 1) throw rowsError('relationship_definition_conflict', 'Workspace relationship identity is duplicated');
  const identityMatch = identityMatches[0];
  if (identityMatch) {
    if (!areWorkspaceSyncRelationshipDefinitionsEqual(identityMatch, requested)) {
      throw rowsError('relationship_definition_conflict', 'Workspace relationship identity has a different immutable definition');
    }
    return identityMatch;
  }
  const matches = relationships.filter(relationship => linksSameFolders(relationship, requested));
  if (matches.length > 1) throw rowsError('relationship_definition_conflict', 'Multiple relationships own this workspace pair');
  if (matches.length === 0) return null;
  throw rowsError('relationship_replacement_required', 'This workspace pair is owned by a different relationship');
}

export function buildWorkspaceSyncRelationshipV1(input: Readonly<{
  relationshipId: string; controllerMachineId: string; source: WorkspaceRefV1; target: WorkspaceRefV1;
  purpose?: string; mode: WorkspaceSyncRelationshipV1['mode']; contentPolicy: WorkspaceSyncRelationshipV1['contentPolicy'];
  enabled: boolean; nowMs: number;
}>): WorkspaceSyncRelationshipV1 {
  return WorkspaceSyncRelationshipV1Schema.parse({ v: 1, relationshipId: input.relationshipId,
    controllerMachineId: input.controllerMachineId, alphaWorkspaceRefId: input.source.id, betaWorkspaceRefId: input.target.id,
    ...(input.purpose === 'worker_clean_copy' ? { committedAtMs: null, provenance: { kind: 'worker_clean_copy',
      sourceWorkspaceRefId: input.source.id, targetWorkspaceRefId: input.target.id } } : {}),
    mode: input.mode, contentPolicy: input.contentPolicy, enabled: input.enabled, createdAtMs: input.nowMs, updatedAtMs: input.nowMs });
}

export function commitWorkspaceSyncRelationshipV1(relationship: WorkspaceSyncRelationshipV1, nowMs: number): WorkspaceSyncRelationshipV1 {
  return { ...relationship, enabled: true, updatedAtMs: nowMs,
    ...(getWorkspaceSyncWorkerCopyV1(relationship) ? { committedAtMs: relationship.committedAtMs ?? nowMs } : {}) };
}

/** A link whose creation never settled. A deliberate pause always moves `updatedAtMs`. */
function isUnsettledCreation(relationship: WorkspaceSyncRelationshipV1): boolean {
  return !relationship.enabled && relationship.createdAtMs === relationship.updatedAtMs && relationship.committedAtMs == null;
}

/** The person's own Account rows on the device that asks. `write` re-runs the change on a concurrent edit. */
export type WorkspaceSyncDeviceRowsV1 = Readonly<{
  read(): Promise<ProjectAccountSnapshotV1>;
  write(change: (snapshot: ProjectAccountSnapshotV1) => ProjectAccountSnapshotV1): Promise<void>;
  createId(): string;
  nowMs(): number;
}>;

export type PreparedWorkspaceSyncRequestV1 = Readonly<{
  rows: WorkspaceSyncRequestRowsV1;
  /** Brings the Account rows in line with what the computer answered. An unknown outcome leaves them; repeating the Action settles it. */
  settle(result: ActionExecuteResult): Promise<ActionExecuteResult>;
}>;

/** The device's half of a Sync Action on another person's computer: it opens and writes the rows, the computer runs the link. */
export async function prepareWorkspaceSyncRequestV1(input: Readonly<{
  actionId: string; actionInput: unknown; requestId: string; device: WorkspaceSyncDeviceRowsV1;
}>): Promise<PreparedWorkspaceSyncRequestV1> {
  if (isWorkspaceSyncRelationshipWriteActionId(input.actionId)) {
    return await prepareCreation(WorkspaceSyncRelationshipWriteActionInputV1Schema.parse(input.actionInput), input);
  }
  if (input.actionId === 'projects.open') {
    const action = readWorkspaceSyncProjectOpenV1(input.actionInput);
    if (!action) throw rowsError('invalid_action_input', 'Project Open does not request a remote Sync copy');
    if (action.kind === 'copy_once') {
      const current = await input.device.read();
      const pair = materializeWorkspaceSyncEndpointsV1(current.workspaceRefs, {
        serverId: action.serverId, sourceAddress: action.checkout,
        sourceMachineId: resolveWorkspaceSyncExecutionMachineIdV1(action.checkout),
        sourceWorkspaceRefId: action.sourceWorkspaceRefId, sourceRootPath: action.checkout.rootPath,
        targetRootPath: action.targetPath, purpose: 'project_files_copy_once',
        ...(action.targetManaged ? { targetManaged: action.targetManaged } : { targetMachineId: action.targetMachineId }),
      }, { nowMs: input.device.nowMs,
        createId: () => resolveWorkspacePathBasenameV1(action.targetPath) ?? input.device.createId() });
      return { rows: WorkspaceSyncRequestRowsV1Schema.parse({ workspaceRefs: [pair.source, pair.target] }), async settle(result) { return result; } };
    }
    return await prepareCreation(action, input, true);
  }
  return await prepareControl(input);
}

/** The computer did its part. When the Account write fails, the person's list is behind, and the same press brings it up to date. */
async function settleWrite(result: ActionExecuteResult, write: () => Promise<void>): Promise<ActionExecuteResult> {
  try { await write(); } catch {
    return { ok: false, errorCode: 'workspace_sync_settings_unavailable', effectAttempted: true,
      error: 'The computer finished, but your Sync list could not be saved. Try again.' };
  }
  return result;
}

function isDeferredReview(result: ActionExecuteResult): boolean {
  return result.ok && typeof result.result === 'object' && result.result !== null
    && 'kind' in result.result && result.result.kind === 'approval_request_created';
}

/** A refusal that says the computer changed nothing; every other failure leaves the outcome open. */
function isDefiniteRefusal(result: ActionExecuteResult): boolean {
  return !result.ok && (result.effectAttempted === false
    || !isActionOutcomeUnknownErrorCodeV1(result.errorCode)
      // A proxy's own error page arrives after the request was sent, so it says nothing about the computer.
      && !['indeterminate', 'cancelled', 'invalid_action_output', 'project_transport_unavailable'].includes(result.errorCode));
}

async function prepareCreation(action: WorkspaceSyncRelationshipWriteActionInputV1,
  { requestId, device }: Readonly<{ requestId: string; device: WorkspaceSyncDeviceRowsV1 }>,
  projectOpen = false): Promise<PreparedWorkspaceSyncRequestV1> {
  const relationshipId = deriveWorkspaceSyncRelationshipId(requestId);
  const replaceRelationshipId = 'replaceRelationshipId' in action ? action.replaceRelationshipId : undefined;
  let rows!: WorkspaceSyncRequestRowsV1;
  let staged = false;
  let replaced: WorkspaceSyncRelationshipV1 | undefined;
  let createdTarget: WorkspaceRefV1 | undefined;
  await device.write(snapshot => {
    const source = resolveWorkspaceRefV1(snapshot.workspaceRefs, { id: action.sourceWorkspaceRefId });
    if (source.kind !== 'resolved' || isManagedWorkspaceRefV2(source.ref)) {
      throw rowsError('workspace_ref_not_ready', 'The selected workspace is not available in current settings');
    }
    const sourceRef = source.ref;
    const controllerMachineId = resolveWorkspaceSyncExecutionMachineIdV1(sourceRef).trim();
    const pair = materializeWorkspaceSyncEndpointsV1(snapshot.workspaceRefs, { serverId: sourceRef.serverId.trim(),
      sourceMachineId: controllerMachineId, sourceRootPath: sourceRef.rootPath, sourceWorkspaceRefId: sourceRef.id,
      targetMachineId: action.targetMachineId, targetRootPath: action.targetPath,
      ...(action.purpose ? { purpose: action.purpose } : {}) }, {
      nowMs: device.nowMs,
      createId: projectOpen ? () => resolveWorkspacePathBasenameV1(action.targetPath) ?? device.createId() : device.createId,
    });
    if (action.purpose === 'worker_clean_copy'
      && (pair.target.projectKey ?? pair.target.id) !== (pair.source.projectKey ?? pair.source.id)) {
      throw rowsError('project_workspace_changed', 'The chosen worker folder belongs to a different Project');
    }
    const candidate = buildWorkspaceSyncRelationshipV1({ relationshipId, controllerMachineId, source: pair.source, target: pair.target,
      purpose: action.purpose, mode: action.mode, contentPolicy: action.contentPolicy, enabled: false, nowMs: device.nowMs() });
    const workspaceRefs = [pair.source, pair.target];
    const own = snapshot.relationships.find(value => value.relationshipId === relationshipId);
    if (own) {
      resolveWorkspaceSyncEndpointPairV1(snapshot.relationships, candidate);
      // The same request again. A settled link is sent as it is; an unsettled one is created again.
      staged = isUnsettledCreation(own);
      replaced = undefined; createdTarget = undefined;
      rows = WorkspaceSyncRequestRowsV1Schema.parse({ workspaceRefs, ...(staged ? {} : { relationship: own }) });
      return snapshot;
    }
    const previous = replaceRelationshipId
      ? snapshot.relationships.find(value => value.relationshipId === replaceRelationshipId) : undefined;
    if (replaceRelationshipId && !previous) throw rowsError('relationship_not_ready', 'The link selected for replacement is unavailable');
    if (previous && (previous.controllerMachineId !== controllerMachineId
      || previous.alphaWorkspaceRefId !== candidate.alphaWorkspaceRefId || previous.betaWorkspaceRefId !== candidate.betaWorkspaceRefId
      || !areWorkspaceSyncWorkerCopyProvenancesEqual(previous, candidate))) {
      throw rowsError('relationship_definition_conflict', 'Replacement needs a new identity with the selected link endpoints and purpose');
    }
    // A device that went away before its create settled left this pair's link behind. This create takes its place;
    // when it is refused, the old one returns to the person's list, so they can still stop it.
    const abandoned = previous ? undefined
      : snapshot.relationships.find(value => linksSameFolders(value, candidate) && isUnsettledCreation(value));
    const remaining = snapshot.relationships.filter(value => value !== previous && value !== abandoned);
    resolveWorkspaceSyncEndpointPairV1(remaining, candidate);
    staged = true;
    replaced = previous ?? abandoned;
    createdTarget = pair.targetCreated ? pair.target : undefined;
    rows = WorkspaceSyncRequestRowsV1Schema.parse({ workspaceRefs, ...(previous ? { relationship: previous } : {}) });
    return { workspaceRefs: pair.workspaceRefs, relationships: [...remaining, candidate] };
  });

  const withdraw = () => device.write(snapshot => {
    const own = snapshot.relationships.find(value => value.relationshipId === relationshipId);
    if (!own || !isUnsettledCreation(own)) return snapshot;
    const remaining = snapshot.relationships.filter(value => value !== own);
    const relationships = replaced && !remaining.some(value => value.relationshipId === replaced!.relationshipId)
      ? [...remaining, replaced] : remaining;
    const next = { workspaceRefs: snapshot.workspaceRefs, relationships };
    if (!createdTarget || relationships.some(value => value.alphaWorkspaceRefId === createdTarget!.id || value.betaWorkspaceRefId === createdTarget!.id)) {
      return next;
    }
    return { ...next, workspaceRefs: resolveProjectAccountWorkspaceRefRemovalV1(next, {
      serverId: createdTarget.serverId, workspaceRefId: workspaceAddressFromRefV2(createdTarget).workspaceId }) };
  });
  return { rows, async settle(result) {
    const opened = projectOpen && result.ok ? OpenProjectResultV1Schema.safeParse(result.result) : null;
    const projectResult = opened?.success ? opened.data : undefined;
    if (result.ok && (projectOpen ? projectResult?.kind === 'opened' : !isDeferredReview(result))) {
      return await settleWrite(result, () => device.write(snapshot => {
        const own = snapshot.relationships.find(value => value.relationshipId === relationshipId);
        if (!own) throw rowsError('relationship_not_ready', 'Workspace relationship staging intent is unavailable');
        if (own.enabled) return snapshot;
        return { ...snapshot, relationships: snapshot.relationships.map(value => value === own
          ? commitWorkspaceSyncRelationshipV1(own, device.nowMs()) : value) };
      }));
    }
    // A refusal or a review the person still has to answer leaves no link behind. The answer itself stays the result.
    const refused = projectResult?.kind === 'refused' && projectResult.effectAttempted !== true || projectResult?.kind === 'ambiguous';
    if (staged && (refused || isDeferredReview(result) || isDefiniteRefusal(result))) await withdraw().catch(() => undefined);
    return result;
  } };
}

async function prepareControl({ actionId, actionInput, device }: Readonly<{
  actionId: string; actionInput: unknown; device: WorkspaceSyncDeviceRowsV1;
}>): Promise<PreparedWorkspaceSyncRequestV1> {
  const relationshipId = readWorkspaceSyncControlRelationshipIdV1(actionInput);
  const rows = relationshipId ? readWorkspaceSyncRequestRowsV1(await device.read(), relationshipId) : null;
  if (!rows) throw rowsError('relationship_not_ready', 'Workspace relationship is unavailable');
  const change = (project: (relationship: WorkspaceSyncRelationshipV1) => readonly WorkspaceSyncRelationshipV1[]) =>
    device.write(snapshot => ({ ...snapshot, relationships: snapshot.relationships.flatMap(value =>
      value.relationshipId === relationshipId ? project(value) : [value]) }));
  return { rows, async settle(result) {
    if (!result.ok || isDeferredReview(result) || actionId === 'workspace.sync.relationship.flush') return result;
    const enabled = actionId === 'workspace.sync.relationship.enable' ? true
      : actionId === 'workspace.sync.relationship.disable' ? false : undefined;
    return await settleWrite(result, () => change(relationship =>
      enabled === undefined ? [] : [{ ...relationship, enabled, updatedAtMs: device.nowMs() }]));
  } };
}

/** Which link a control Action names; the copy retirement carries the reviewed link itself. */
export function readWorkspaceSyncControlRelationshipIdV1(actionInput: unknown): string | null {
  if (typeof actionInput !== 'object' || actionInput === null) return null;
  const named = 'expectedRelationship' in actionInput ? actionInput.expectedRelationship : actionInput;
  return typeof named === 'object' && named !== null && 'relationshipId' in named && typeof named.relationshipId === 'string'
    ? named.relationshipId : null;
}
