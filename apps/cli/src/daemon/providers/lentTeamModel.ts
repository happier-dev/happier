import type { SessionTeamCredentialBindingIntentV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol';
import { readRestrictedSpawnTeamSelectionV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';

import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { resolveConnectedServicesServerApiTimeoutMs } from '@/api/client/connectedServicesServerApiTimeout';
import type { ExecutionRunHostBridgeOptions } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import { readDirectCredentialWithdrawal } from '@/session/services/sessionTeamCredentialCatalog';
import { createDirectCredentialWithdrawalError, projectTeamCredentialLaunchFailure } from '@/session/services/sessionTeamCredentialLaunchError';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';

import { createScopedConnectedAccountGrantRefusal, readScopedSessionGrants } from '../spawn/readScopedSessionGrants';
import { createScopedSessionTeamModelReads, readScopedSessionHomeAuthority } from '../spawn/scopedSessionHomeCalls';
import type { TrackedSession } from '../types';

type Home = Parameters<typeof readScopedSessionGrants>[0];
type ScopedRequester = NonNullable<TrackedSession['scopedSessionRequester']>;
type AcceptedTeamModel = Extract<SessionTeamCredentialBindingIntentV1, { resourceId: string }>;
type LentTeamModel = NonNullable<TrackedSession['lentTeamModelMaterial']>['payload'];

/** Whether the Home withdrew one of these directly shared resources from the person whose sign-in asks. */
export async function readWithdrawnDirectResources(home: Home, input: Readonly<{
  resources: Iterable<Readonly<{ resourceId: string; teamId?: string | null }>>;
  machineId: string;
  signal?: AbortSignal;
}>): Promise<'team' | 'personal' | null> {
  const { homeDomainAction } = createAccountServerActionDeps({ ...home,
    credentialEntitlementReadTimeoutMs: resolveConnectedServicesServerApiTimeoutMs() });
  if (!homeDomainAction) return null;
  for (const resource of input.resources) {
    if (await readDirectCredentialWithdrawal({ ...resource, homeDomainAction, executionMachineId: input.machineId, signal: input.signal })) {
      return resource.teamId ? 'team' : 'personal';
    }
  }
  return null;
}

/** The same answer for a Run without a Session: its own requester asks, and this computer's Account only for its own Runs. */
export function createDetachedRunModelWithdrawalReader(
  readInstalledHome: () => Home,
  readMachineId: () => string,
): NonNullable<ExecutionRunHostBridgeOptions['readModelWithdrawal']> {
  return ({ model, requester, signal }) => {
    const installed = readInstalledHome();
    return readWithdrawnDirectResources(requester
      ? { ...installed, token: requester.credentials.token, serverHttpBaseUrl: requester.serverHttpBaseUrl } : installed,
    { resources: [model], machineId: readMachineId(), signal });
  };
}

/** With Restricted access the person's sign-in isn't here (`readSignedStartRequester`); the start their Home signed reads this Session's own Team model. */
export async function readRestrictedTeamModelAccess(home: Home, sessionId: string, signedStartRequester: ScopedRequester | undefined) {
  const signedStart = signedStartRequester ? await readScopedSessionHomeAuthority(home, signedStartRequester) : null;
  return signedStart && { signedStart, reads: createScopedSessionTeamModelReads({ authority: signedStart.authority, token: home.token, sessionId }) };
}

/**
 * The key of the direct Team model that a scoped Session's person lent it, as their Home keeps it for the Session now.
 * Null when it has to be lent again. A withdrawn sharing throws its reason.
 */
export async function readLentTeamModel(home: Home, input: Readonly<{
  sessionId: string;
  tracked: TrackedSession;
  scoped: ScopedRequester;
  accepted: AcceptedTeamModel;
  signedStart?: Parameters<typeof readScopedSessionGrants>[5];
  signal?: AbortSignal;
}>): Promise<LentTeamModel | null> {
  const { sessionId, tracked, scoped, accepted, signedStart, signal } = input;
  const teamSelection = readRestrictedSpawnTeamSelectionV1({
    connectedServices: undefined, modelSelection: undefined, teamCredentialBindings: [accepted],
  });
  const read = teamSelection && await readScopedSessionGrants(home, sessionId, scoped,
    { teamSelection, readRecordedTeamModel: async () => accepted }, signal, signedStart);
  if (read && ('refusal' in read || 'withheld' in read)) {
    const reason = 'withheld' in read ? read.withheld
      : 'reason' in read.refusal ? read.refusal.reason : undefined;
    if (reason === 'access_removed') {
      throw createDirectCredentialWithdrawalError(accepted.teamId ? 'team' : 'personal');
    }
    const error = createScopedConnectedAccountGrantRefusal(read);
    // A reason the Home gave, such as a share that is off, reaches the person as this share's refusal.
    if (error) throw reason ? projectTeamCredentialLaunchFailure(error, 'binding', 'team_credential_provider_selection_not_current') : error;
  }
  const material = read && 'grants' in read ? read.grants.teamModel?.material : undefined;
  if (material) tracked.lentTeamModelMaterial = material;
  const retained = tracked.lentTeamModelMaterial;
  return retained && retained.payload.teamId === accepted.teamId && retained.payload.resourceId === accepted.resourceId
    && retained.grantRevision === accepted.expectedResourceRevision ? retained.payload : null;
}

/**
 * A Run of a scoped Session opens a direct Team model with the key its Session runs on. Only that sharing was lent here:
 * for any other one the Run opens its own, as before. Another model of it still has to be on the person's current list.
 */
export async function readLentTeamModelForRun(home: Home, input: Readonly<{
  sessionId: string;
  tracked: TrackedSession;
  selection: Pick<TeamCredentialProviderModelSelectionV1,
    'teamId' | 'resourceId' | 'expectedResourceRevision' | 'deliveryMode' | 'agentTargetKey' | 'modelId'>;
  requesterToken?: string;
  signedStartRequester: ScopedRequester | undefined;
  signal?: AbortSignal;
}>) {
  const { sessionId, tracked, selection, signal } = input;
  const scoped = tracked.scopedSessionRequester;
  if (!scoped || selection.deliveryMode !== 'direct') return {};
  const restricted = await readRestrictedTeamModelAccess(home, sessionId, input.signedStartRequester);
  const recorded = restricted ? await restricted.reads.readRecorded(signal)
    : (await fetchSessionByIdCompat({ reason: 'session-control', sessionId, token: input.requesterToken ?? home.token, signal }))
      ?.acceptedTeamCredentialBinding;
  if (!recorded || recorded.resourceId === null || recorded.slot.kind !== 'provider_model' || recorded.deliveryMode !== 'direct' || recorded.resourceId !== selection.resourceId
    || recorded.expectedResourceRevision !== selection.expectedResourceRevision) return {};
  const teamId = recorded.teamId === undefined ? tracked.spawnOptions?.primaryTeamId : recorded.teamId;
  if (teamId !== selection.teamId) return {};
  const lentDirectMaterial = await readLentTeamModel(home, { sessionId, tracked, scoped, accepted: { ...recorded, teamId },
    signedStart: restricted?.signedStart, signal });
  const accepted = recorded.providerModelSelection;
  return { lentDirectMaterial,
    ...(accepted?.agentTargetKey === selection.agentTargetKey && accepted.modelId === selection.modelId
      ? { acceptedDirectSelection: accepted, ...(accepted.application ? { application: accepted.application } : {}) } : {}),
    ...(restricted ? { homeDomainAction: restricted.reads.homeDomainAction } : {}) };
}
