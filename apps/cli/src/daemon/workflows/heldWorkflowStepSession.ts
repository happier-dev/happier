import { getAgentResumeConfig } from '@happier-dev/agents/manifest';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { deriveWorkflowStepSessionSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';

import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { listSessionMarkers, readKeptScopedSession, readKeptScopedSessionConnectedServices } from '@/daemon/sessionRegistry';
import { resolveConcreteCompatBackendTargetRefs } from '@/session/backendTargets/resolveConcreteBackendTargetRefs';
import type { StoredCredentials } from '@/persistence';
import type { WorkflowRunAcceptedContentV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { resolveWorkflowRunAdmittedLeafV1, type WorkflowInvocationBindingRowV1 } from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import { readOrCreateInstallationXWingSeed } from '@/daemon/identity/store';
import { listSelectedProviderSessionGrantsV1, type SelectedProviderConnectionV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import type { SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { openWorkflowStartEnvironmentsV1, readWorkflowStepAccountsV1, selectWorkflowStepProviderV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { readAuthoredSessionModelSelection } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { openHeldWorkflowStepSessionKey } from '@/api/client/openSessionDataEncryptionKey';
import { readSessionOwnerMetadataViewFromOpenedContent } from '@/session/transport/encryption/sessionEncryptionContext';

import type { refreshWorkflowPoolSignIns } from '../connectedServices/sessionGrants/lendConnectedAccounts';
import { WorkflowSessionCompositionError } from './workflowConversation';

/** Whose Run these credentials carry. On a Restricted computer the sign-in itself belongs to the computer's owner. */
export function readWorkflowRunRequesterAccountId(credentials: Pick<StoredCredentials, 'token' | 'heldWorkflowRun' | 'pressedWorkflowRun'>): string | null {
  return credentials.pressedWorkflowRun?.requesterAccountId ?? credentials.heldWorkflowRun?.requesterAccountId
    ?? readAccountIdFromToken(credentials.token);
}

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
export async function readAcceptedWorkflowStep(input: Readonly<{
  runId: string;
  creationKey: string;
  actionId?: string;
  accepted: Pick<WorkflowRunAcceptedContentV1, 'definition' | 'inputs' | 'frozenChildren' | 'materializedLeaves'>;
  revisions: Parameters<typeof resolveWorkflowRunAdmittedLeafV1>[0]['revisions'];
  rootSequenceCursor?: Parameters<typeof resolveWorkflowRunAdmittedLeafV1>[0]['rootSequenceCursor'];
  readRecordedStep: (recordId: string) => WorkflowInvocationBindingRowV1 | undefined;
  readInvocation: Parameters<typeof resolveWorkflowRunAdmittedLeafV1>[0]['readInvocation'];
}>) {
  const prefix = `workflow:${input.runId}:`;
  if (!input.creationKey.startsWith(prefix)) return undefined;
  const invocation = input.readRecordedStep(input.creationKey.slice(prefix.length));
  if (!invocation || (invocation.progress.blockKind !== 'step' && invocation.progress.blockKind !== 'action')) return undefined;
  const admitted = await resolveWorkflowRunAdmittedLeafV1({ ...input.accepted, invocation,
    readInvocation: input.readInvocation, revisions: input.revisions, rootSequenceCursor: input.rootSequenceCursor,
    keyOfInvocation: row => row.index.id });
  if (!admitted?.materializedLeaf || admitted.definitionRevision === undefined) return undefined;
  const { leaf } = admitted;
  const actionId = input.actionId ?? SESSION_SPAWN_NEW_ACTION_ID_V1;
  return (leaf.kind === 'step' && input.actionId === undefined
    || leaf.kind === 'action' && leaf.actionId === actionId && admitted.materializedLeaf.actionId === actionId)
    ? invocation.progress.invocationPath : undefined;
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
  return readWorkflowStepAccountsV1(selection, credentials?.heldWorkflowRun?.birth.signIns ?? credentials?.pressedWorkflowRun?.signIns);
}

/** Refresh one new step with the requester's verified sign-in; the admitted launch retains the resulting choice. */
export async function refreshHeldWorkflowStepPools(
  scope: Parameters<typeof refreshWorkflowPoolSignIns>[0] & Readonly<{ machineId: string; ownMachine: boolean }>,
  saved: Parameters<typeof refreshWorkflowPoolSignIns>[2] | undefined,
  selection: Parameters<typeof readWorkflowStepAccountsV1>[0],
  personalAccounts?: Parameters<typeof refreshWorkflowPoolSignIns>[1]['personalAccounts'],
): Promise<Parameters<typeof refreshWorkflowPoolSignIns>[2] | undefined> {
  const agentTarget = selection.agentTarget;
  const connectedServices = readWorkflowStepAccountsV1(selection, saved);
  if (!saved || !agentTarget || !connectedServices) return saved;
  const lending = await import('../connectedServices/sessionGrants/lendConnectedAccounts');
  return lending.refreshWorkflowPoolSignIns(scope, {
    choices: [connectedServices],
    poolModelChoices: [{ agentTarget, connectedServices, useAgentDefault: false, modelRef: readAuthoredSessionModelSelection(selection)?.ref }],
    ...(personalAccounts ? { personalAccounts } : {}),
  }, saved, scope.machineId, scope.ownMachine);
}

/** The Provider connection a step's model names, as the Run brought it. Only a computer made for the Run is the person's own. */
export function selectHeldWorkflowStepProvider(credentials: StoredCredentials, modelSelection: SessionModelSelection | null | undefined,
  machineId: string): ReturnType<typeof selectWorkflowStepProviderV1> {
  return selectWorkflowStepProviderV1(credentials.heldWorkflowRun?.birth.signIns ?? credentials.pressedWorkflowRun?.signIns
    ?? credentials.pressedWorkflowRun?.providerSignIns, modelSelection,
    { machineId, own: Boolean(readRestrictedMachineCredentialScope(credentials.token)?.managedEnrollment) });
}

/** The selected Run Provider with its lent keys attached for runtime provisioning. */
export function withRunProviderCredentials(named: Extract<ReturnType<typeof selectWorkflowStepProviderV1>, { ok: true }>): SelectedProviderConnectionV1 {
  return { ...named.provider, credentials: listSelectedProviderSessionGrantsV1(named.provider)
    .map(({ name, ref }) => ({ ref, value: named.keys[name]! })) };
}

/** Whether this Run's start named the Session itself. No step started it. */
export function isSessionNamedByHeldWorkflowStart(credentials: StoredCredentials | undefined, sessionId: string | undefined): boolean {
  return sessionId !== undefined && credentials?.heldWorkflowRun?.birth.namedSessions?.some(named => named.sessionId === sessionId) === true;
}

type HeldWorkflowStepSession = Readonly<{
  metadata: Record<string, unknown>;
  personStoppedAt?: number;
  keptForReopen?: true;
}>;

/** What this computer keeps of a stopped scoped Session. */
async function readStoppedHeldSession(sessionId: string, accountId: string | null): Promise<HeldWorkflowStepSession | null> {
  const kept = await readKeptScopedSession(sessionId);
  if (kept?.scopedSessionRequester.attribution.accountId !== accountId) return null;
  const { respawn, scopedSessionRequester } = kept;
  const { directory, permissionMode, permissionModeUpdatedAt, backendTarget, backendTargetV2,
    vendorResumeId, resume, transcriptStorage, modelSelection, teamCredentialBindings } = respawn;
  const target = backendTargetV2 ?? backendTarget;
  const agent = target && resolveConcreteCompatBackendTargetRefs(target)?.backendTargetV2;
  const metadata: Record<string, unknown> = {
    machineId: scopedSessionRequester.attribution.machineId,
    path: directory,
    ...(agent?.kind === 'backend' ? { flavor: agent.backendId } : {}),
    ...(respawn.agentTarget ? { agentTarget: respawn.agentTarget } : {}),
    ...(permissionMode === undefined ? {} : { permissionMode, permissionModeUpdatedAt }),
    ...(transcriptStorage ? { transcriptStorage } : {}),
    ...(modelSelection ? modelSelection.v === 2 ? { modelSelectionIntentV2: modelSelection } : { modelSelection } : {}),
    ...(teamCredentialBindings ? { teamCredentialBindings } : {}),
    connectedServices: kept.respawn.workflowConnectedServices ?? readKeptScopedSessionConnectedServices(kept),
  };
  const agentId = resolveAgentIdFromSessionMetadata(metadata);
  const resumeField = agentId ? getAgentResumeConfig(agentId)?.vendorResumeIdField : undefined;
  if (resumeField) metadata[resumeField] = vendorResumeId ?? resume;
  return {
    metadata,
    ...(kept.personStoppedAt === undefined ? { keptForReopen: true as const } : { personStoppedAt: kept.personStoppedAt }),
  };
}

/**
 * Where a step Session of an encrypted guest's Run works or last worked. Once the guest's App has taken over the Session's
 * private facts only the guest can open them, so this computer reads what it recorded itself when it started the Session.
 */
export async function readHeldWorkflowStepSession(input: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  /** The step that must have started the Session, when discovering a creation. */
  creationKey?: string;
  rawSession: Parameters<typeof openHeldWorkflowStepSessionKey>[1];
}>): Promise<HeldWorkflowStepSession | null> {
  const { credentials: { heldWorkflowRun }, sessionId, creationKey, rawSession } = input;
  if (!heldWorkflowRun) return null;
  if (creationKey !== undefined && !isHeldWorkflowStepSession(heldWorkflowRun, sessionId, creationKey)) return null;
  const accountId = readWorkflowRunRequesterAccountId(input.credentials);
  const marker = (await listSessionMarkers()).find(({ happySessionId, scopedSessionRequester }) => happySessionId === sessionId
    && scopedSessionRequester !== undefined && scopedSessionRequester.attribution.accountId === accountId);
  if (!marker) {
    // A later step can follow the same Session. Its input's id does not identify the step that created it.
    if (rawSession?.id !== sessionId) return null;
    const runSessionKey = openHeldWorkflowStepSessionKey(input.credentials, rawSession);
    if (!runSessionKey) return null;
    runSessionKey.fill(0);
    return await readStoppedHeldSession(sessionId, accountId);
  }
  const metadata: unknown = marker.metadata;
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  return {
    metadata: { ...(metadata as Record<string, unknown>),
      ...(marker.respawn?.workflowConnectedServices ? { connectedServices: marker.respawn.workflowConnectedServices } : {}),
    },
    ...(marker.personStoppedAt === undefined ? {} : { personStoppedAt: marker.personStoppedAt }),
  };
}

/** A Session's private facts for these credentials: this computer's own record for an encrypted guest's Run, the Session's otherwise. */
export async function readSessionOwnerMetadata(input: Parameters<typeof readSessionOwnerMetadataViewFromOpenedContent>[0] & Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  creationKey?: string;
}>): Promise<Record<string, unknown> | null> {
  return input.credentials.heldWorkflowRun
    ? (await readHeldWorkflowStepSession(input))?.metadata ?? null
    : await readSessionOwnerMetadataViewFromOpenedContent(input);
}
