import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { deriveWorkflowStepSessionSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';

import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { listSessionMarkers, readKeptScopedSession } from '@/daemon/sessionRegistry';
import { resolveConcreteCompatBackendTargetRefs } from '@/session/backendTargets/resolveConcreteBackendTargetRefs';
import type { StoredCredentials } from '@/persistence';
import type { WorkflowMaterializedLeafV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readOrCreateInstallationXWingSeed } from '@/daemon/identity/store';
import { listSelectedProviderSessionGrantsV1, type SelectedProviderConnectionV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import { createPersonalSessionModelSelection, type PersonalSessionModelRef, type SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { openWorkflowStartEnvironmentsV1, readWorkflowStepAccountsV1, selectWorkflowStepProviderV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';

import { WorkflowSessionCompositionError } from './workflowConversation';

/** Opens the start values a held Workflow brought for the exact installation that runs its step. */
export async function readHeldWorkflowStartEnvironments(input: Readonly<{
  sealedContent: string;
  homeId: string;
  accountId: string;
  runId: string;
  installation: Parameters<typeof readOrCreateInstallationXWingSeed>[0];
}>) {
  const { sealedContent, homeId, accountId, runId, installation } = input;
  const recipientXWingSeed = await readOrCreateInstallationXWingSeed(installation);
  try {
    const environments = await openWorkflowStartEnvironmentsV1({ sealedContent, recipientXWingSeed,
      scope: { homeId, accountId, runId, installationId: installation.installationId } });
    if (!environments) throw new WorkflowSessionCompositionError('credential_scope_denied');
    return environments;
  } finally { recipientXWingSeed.fill(0); }
}

/** The one Session a step of an encrypted guest's Run can have. Its id comes from the Run key, so the Home can't name another. */
export function deriveHeldWorkflowStepSessionId(runDataKey: Uint8Array, creationKey: string): string {
  const id = Buffer.from(deriveWorkflowStepSessionSeedV1(runDataKey, creationKey, 'session-id', 16)).toString('hex');
  return `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
}

/**
 * Whether a start's name is a step of the definition this computer opened for the Run. The step loop recorded that step
 * itself before it asked for a Session; a name it never recorded, or a block the definition doesn't have, starts nothing.
 * Agent steps start Sessions, and so does the Action step "Create Session". Any other Action names itself.
 */
export function isAcceptedWorkflowStep(input: Readonly<{
  runId: string;
  creationKey: string;
  actionId?: string;
  materializedLeaves: readonly Pick<WorkflowMaterializedLeafV1, 'kind' | 'blockId' | 'actionId'>[];
  readRecordedStep: (recordId: string) => Readonly<{ progress: Pick<WorkflowProgressEnvelopeV1, 'blockKind' | 'invocationPath'> }> | undefined;
}>): boolean {
  const prefix = `workflow:${input.runId}:`;
  const progress = input.creationKey.startsWith(prefix) ? input.readRecordedStep(input.creationKey.slice(prefix.length))?.progress : undefined;
  return progress !== undefined && input.materializedLeaves.some(leaf => leaf.kind === progress.blockKind
    && (leaf.kind === 'step' ? input.actionId === undefined : leaf.actionId === (input.actionId ?? SESSION_SPAWN_NEW_ACTION_ID_V1)) && leaf.blockId === progress.invocationPath.blockId);
}

/** Whether this is the Session that exactly this step of the held Run started on this computer. */
export function isHeldWorkflowStepSession(heldRun: NonNullable<StoredCredentials['heldWorkflowRun']>, sessionId: string, creationKey: string): boolean {
  const runDataKey = decodeBase64(heldRun.birth.runDataKey);
  const expected = deriveHeldWorkflowStepSessionId(runDataKey, creationKey);
  runDataKey.fill(0);
  return expected === sessionId;
}

/**
 * The accounts a step's Agent starts with. This computer cannot read an encrypted guest's Settings, so where the step
 * names none, the default the guest's device sent along with the Run stands in.
 */
export function readHeldWorkflowStepAccounts(credentials: StoredCredentials | undefined,
  selection: Parameters<typeof readWorkflowStepAccountsV1>[0]): ReturnType<typeof readWorkflowStepAccountsV1> {
  return readWorkflowStepAccountsV1(selection, credentials?.heldWorkflowRun?.birth.signIns);
}

/** The Provider connection a step's model names, as the Run brought it. Only a computer made for the Run is the person's own. */
export function selectHeldWorkflowStepProvider(credentials: StoredCredentials, modelSelection: SessionModelSelection | null | undefined,
  machineId: string): ReturnType<typeof selectWorkflowStepProviderV1> {
  return selectWorkflowStepProviderV1(credentials.heldWorkflowRun?.birth.signIns, modelSelection,
    { machineId, own: readRestrictedMachineCredentialScope(credentials.token) !== undefined });
}

/** The same for a background Run, with its key. The step before it already stopped for a connection that didn't come along. */
export function readHeldRunProvider(credentials: StoredCredentials, modelRef: PersonalSessionModelRef, machineId: string): SelectedProviderConnectionV1 | undefined {
  const named = selectHeldWorkflowStepProvider(credentials, createPersonalSessionModelSelection(modelRef, 0), machineId);
  return named?.ok ? { ...named.provider, credentials: listSelectedProviderSessionGrantsV1(named.provider)
    .map(({ name, ref }) => ({ ref, value: named.keys[name]! })) } : undefined;
}

/** Whether this Run's start named the Session itself. No step started it. */
export function isSessionNamedByHeldWorkflowStart(credentials: StoredCredentials | undefined, sessionId: string | undefined): boolean {
  return sessionId !== undefined && credentials?.heldWorkflowRun?.birth.namedSessions?.some(named => named.sessionId === sessionId) === true;
}

/** Where a Session works that the Run's start named and that has no process now: what this computer keeps to run it again. */
async function readStoppedNamedSessionMetadata(sessionId: string, accountId: string | null): Promise<Record<string, unknown> | null> {
  const kept = await readKeptScopedSession(sessionId);
  if (kept?.scopedSessionRequester.attribution.accountId !== accountId) return null;
  const { respawn: { directory, permissionMode, permissionModeUpdatedAt, backendTarget, backendTargetV2 }, scopedSessionRequester } = kept;
  const target = backendTargetV2 ?? backendTarget;
  const agent = target && resolveConcreteCompatBackendTargetRefs(target)?.backendTargetV2;
  return { machineId: scopedSessionRequester.attribution.machineId, path: directory,
    ...(agent?.kind === 'backend' ? { flavor: agent.backendId } : {}),
    ...(permissionMode === undefined ? {} : { permissionMode, permissionModeUpdatedAt }) };
}

/**
 * Where a running step Session of an encrypted guest's Run works. Once the guest's App has taken over the Session's
 * private facts only the guest can open them, so this computer reads what it recorded itself when it started the Session.
 */
async function readHeldWorkflowStepSessionMetadata(input: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  /** The step that must have started the Session. Without it, only a caller that opened the Session with a key derived from the Run key may ask. */
  creationKey?: string;
}>): Promise<Record<string, unknown> | null> {
  const { credentials: { heldWorkflowRun, token }, sessionId, creationKey } = input;
  if (!heldWorkflowRun) return null;
  if (creationKey !== undefined && !isHeldWorkflowStepSession(heldWorkflowRun, sessionId, creationKey)) return null;
  const accountId = readAccountIdFromToken(token);
  const marker = (await listSessionMarkers()).find(({ happySessionId, scopedSessionRequester }) => happySessionId === sessionId
    && scopedSessionRequester !== undefined && scopedSessionRequester.attribution.accountId === accountId);
  if (!marker && isSessionNamedByHeldWorkflowStart(input.credentials, sessionId)) return await readStoppedNamedSessionMetadata(sessionId, accountId);
  const metadata: unknown = marker?.metadata;
  return metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata as Record<string, unknown> : null;
}

/** A Session's private facts for these credentials: this computer's own record for an encrypted guest's Run, the Session's otherwise. */
export async function readSessionOwnerMetadata(input: Parameters<typeof tryDecryptSessionOwnerMetadataView>[0] & Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  creationKey?: string;
}>): Promise<Record<string, unknown> | null> {
  return input.credentials.heldWorkflowRun ? await readHeldWorkflowStepSessionMetadata(input) : tryDecryptSessionOwnerMetadataView(input);
}
