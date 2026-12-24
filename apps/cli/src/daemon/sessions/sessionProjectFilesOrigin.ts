import { randomUUID } from 'node:crypto';
import {
  SessionCreationCorrespondenceV1ReadSchema,
  type SessionCreationCorrespondenceV1,
  type SessionProjectFilesOriginV1,
  type SessionManagedCreationV1,
  type SessionManagedGitCheckoutV1,
} from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { workspaceAddressFromRefV1, workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { SessionAttachFilePayload } from '@/agent/runtime/sessionAttachPayload';
import { fetchAccountEncryptionCurrentness } from '@/api/client/connectedServiceCredentialApi';
import type { StoredCredentials } from '@/persistence';
import { readSessionMetadataTupleWriterSnapshot, updateSessionMetadataEnvelopeTupleWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { openSessionEncryptionContextFromCredentials, resolveSessionStoredContentEncryptionMode } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { createProjectAccountSnapshotMutation, type ProjectAccountSessionCustody } from '@/workspaces/projectAccountRows';
import { materializeWorkspaceRefForMachineRoot, materializeWorkspaceRefForManagedRoot } from '@/workspaces/workspaceRefsV1';

/** Record the endpoints of an already placed local folder through the Account's Workspace owner. */
export async function retainImplicitManagedProjectFilesOrigin(input: Readonly<{
  credentials: StoredCredentials;
  recipe: Pick<SessionCreationCorrespondenceV1['recipe'], 'managedCreation'> | undefined;
  workspace: Readonly<{ hostRoot: string; targetRoot: string }>;
  /** The chosen source folder; absent when it is the controller's own folder. */
  sourceWorkspace?: SessionProjectFilesOriginV1['sourceWorkspace'];
  sessionCustody?: ProjectAccountSessionCustody;
  signal?: AbortSignal;
}>): Promise<SessionProjectFilesOriginV1 | undefined> {
  const creation = input.recipe?.managedCreation;
  if (!creation?.controller) return undefined;
  const { homeId: serverId, managedId, controller } = creation;
  const mutate = createProjectAccountSnapshotMutation({ credentials: input.credentials, serverId,
    ...(input.sessionCustody ? { sessionCustody: input.sessionCustody } : {}) });
  let origin: SessionProjectFilesOriginV1 | undefined;
  const result = await mutate(snapshot => {
    const nowMs = Date.now();
    const source = input.sourceWorkspace ? undefined : materializeWorkspaceRefForMachineRoot(snapshot.workspaceRefs, { serverId,
      machineId: controller.machineId, rootPath: input.workspace.hostRoot, nowMs, createId: randomUUID });
    const sourceWorkspace = input.sourceWorkspace ?? workspaceAddressFromRefV1(source!.workspaceRef);
    const target = materializeWorkspaceRefForManagedRoot(source?.workspaceRefs ?? snapshot.workspaceRefs, { serverId, managedId, controller,
      rootPath: input.workspace.targetRoot, parentWorkspace: sourceWorkspace, nowMs, createId: randomUUID });
    origin = { sourceWorkspace, targetWorkspace: workspaceAddressFromRefV2(target.workspaceRef) };
    return { ...snapshot, workspaceRefs: target.workspaceRefs };
  }, input.signal);
  if (!origin || (result.status !== 'applied' && result.status !== 'unchanged')) {
    throw Object.assign(new Error('Project files origin could not be retained'), { code: 'project_files_origin_unavailable' });
  }
  return origin;
}

/** Register the actual guest checkout through the Account Workspace identity owner. */
export async function retainManagedGitCheckoutWorkspace(input: Readonly<{
  credentials: StoredCredentials;
  creation: SessionManagedCreationV1;
  checkoutPath: string;
  repository: SessionManagedGitCheckoutV1['repository'];
  sessionCustody?: ProjectAccountSessionCustody;
  signal?: AbortSignal;
}>) {
  const { homeId: serverId, managedId, controller } = input.creation;
  if (!controller) throw Object.assign(new Error('Managed Git checkout controller is unavailable'),
    { code: 'project_files_origin_unavailable' });
  const mutate = createProjectAccountSnapshotMutation({ credentials: input.credentials, serverId,
    ...(input.sessionCustody ? { sessionCustody: input.sessionCustody } : {}) });
  let workspace: SessionManagedGitCheckoutV1['targetWorkspace'] | undefined;
  const result = await mutate(snapshot => {
    const target = materializeWorkspaceRefForManagedRoot(snapshot.workspaceRefs, { serverId, managedId,
      controller, rootPath: input.checkoutPath, repositoryIdentity: input.repository,
      nowMs: Date.now(), createId: randomUUID });
    workspace = workspaceAddressFromRefV2(target.workspaceRef);
    return { ...snapshot, workspaceRefs: target.workspaceRefs };
  }, input.signal);
  if (!workspace || (result.status !== 'applied' && result.status !== 'unchanged')) {
    throw Object.assign(new Error('Managed Git checkout workspace could not be retained'),
      { code: 'project_files_origin_unavailable' });
  }
  return workspace;
}

export function withSessionProjectFilesOrigin(correspondence: SessionCreationCorrespondenceV1,
  origin: SessionProjectFilesOriginV1): SessionCreationCorrespondenceV1 {
  if (correspondence.recipe.projectFilesOrigin) return correspondence;
  const retained = origin.targetWorkspace.kind === 'managed'
    ? { sourceWorkspace: origin.sourceWorkspace, targetWorkspace: origin.targetWorkspace,
      ...(origin.contentPolicyDigest ? { contentPolicyDigest: origin.contentPolicyDigest } : {}) } : origin;
  return { ...correspondence, recipe: { ...correspondence.recipe, projectFilesOrigin: retained } };
}

/** The private birth recipe retains endpoints; managed placement owns the copied base. */
async function persistSessionRecipe(input: Readonly<{
  credentials: StoredCredentials; sessionId: string;
  update(correspondence: SessionCreationCorrespondenceV1): SessionCreationCorrespondenceV1;
}>) {
  const rawSession = await fetchSessionByIdCompat({ reason: 'session-control', token: input.credentials.token, sessionId: input.sessionId });
  if (!rawSession) throw Object.assign(new Error('Session origin is unavailable'), { code: 'project_files_origin_unavailable' });
  const accountEncryptionCurrentness = await fetchAccountEncryptionCurrentness({ token: input.credentials.token });
  const initialSnapshot = await readSessionMetadataTupleWriterSnapshot({ credentials: input.credentials, rawSession, accountEncryptionCurrentness });
  const mode = resolveSessionStoredContentEncryptionMode(rawSession);
  const ctx = mode === 'e2ee' ? await openSessionEncryptionContextFromCredentials(input.credentials, rawSession) : null;
  if (mode === 'e2ee' && !ctx) throw Object.assign(new Error('Session encryption is unavailable'), { code: 'metadata_privacy_upgrade_required' });
  const crypto = ctx ? { mode: 'e2ee' as const, ctx } : { mode: 'plain' as const, ctx: null };
  const snapshot = await updateSessionMetadataEnvelopeTupleWithRetry({ token: input.credentials.token, sessionId: input.sessionId,
    authority: { kind: 'owner', credentials: input.credentials, accountEncryptionCurrentness }, initialSnapshot, ...crypto,
    mutation: { kind: 'metadata', update: metadata => ({ ...metadata,
      sessionCreationCorrespondenceV1: input.update(
        SessionCreationCorrespondenceV1ReadSchema.parse(metadata.sessionCreationCorrespondenceV1)) }) } });
  if (snapshot.mode !== 'owner' || !snapshot.value.ownerMetadata) {
    throw Object.assign(new Error('Private Project files origin is unavailable'), { code: 'metadata_privacy_upgrade_required' });
  }
  const { sharedMetadata, ownerMetadata, agentState } = snapshot.value;
  const correspondence = SessionCreationCorrespondenceV1ReadSchema.parse(ownerMetadata.system?.sessionCreationCorrespondenceV1);
  return { correspondence,
    snapshot: {
      metadata: sharedMetadata,
      metadataVersion: snapshot.metadataVersion,
      agentState,
      agentStateVersion: snapshot.agentStateVersion,
      metadataLayoutVersion: snapshot.metadataLayoutVersion,
      ownerMetadata,
      ownerMetadataEnvelope: snapshot.ownerMetadataEnvelope,
    } satisfies NonNullable<SessionAttachFilePayload['snapshot']>,
  };
}

export async function persistSessionProjectFilesOrigin(input: Readonly<{
  credentials: StoredCredentials; sessionId: string; origin: SessionProjectFilesOriginV1;
}>) {
  const retained = await persistSessionRecipe({ credentials: input.credentials, sessionId: input.sessionId,
    update: correspondence => withSessionProjectFilesOrigin(correspondence, input.origin) });
  return { origin: retained.correspondence.recipe.projectFilesOrigin!, snapshot: retained.snapshot };
}

/** A target the start named itself: reopening goes on in the checkout this launch cloned there. */
export async function persistSessionPlacementCheckout(input: Readonly<{
  credentials: StoredCredentials; sessionId: string; checkoutPath: string;
}>) {
  return await persistSessionRecipe({ credentials: input.credentials, sessionId: input.sessionId,
    update: correspondence => correspondence.recipe.managedTargetPlacement ? { ...correspondence, recipe: { ...correspondence.recipe,
      managedTargetPlacement: { managedId: correspondence.recipe.managedTargetPlacement.managedId, workspaceRoot: input.checkoutPath,
        projectFiles: { kind: 'none' } } } } : correspondence });
}

/** The Session was handed off and runs outside its target now; reopening it doesn't go back there. */
export async function persistSessionPlacementEnded(input: Readonly<{ credentials: StoredCredentials; sessionId: string }>): Promise<void> {
  await persistSessionRecipe({ ...input,
    update: correspondence => ({ ...correspondence, recipe: { ...correspondence.recipe, managedPlacementEnded: true } }) });
}

export async function persistSessionManagedGitCheckout(input: Readonly<{
  credentials: StoredCredentials; sessionId: string; checkout: SessionManagedGitCheckoutV1;
}>) {
  const retained = await persistSessionRecipe({ credentials: input.credentials, sessionId: input.sessionId,
    update: correspondence => correspondence.recipe.managedGitCheckout ? correspondence
      : { ...correspondence, recipe: { ...correspondence.recipe, managedGitCheckout: input.checkout } } });
  return { checkout: retained.correspondence.recipe.managedGitCheckout!, snapshot: retained.snapshot };
}
