import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { OpenedActionTriggerV1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import type { SessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { SessionCapabilityNoticeV1 } from '@happier-dev/protocol/sessions/messages/sessionCapabilityNoticeV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { digestScopedSessionKey } from '@happier-dev/protocol/crypto/scopedSessionKeyDigestV1';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { RequesterRolesV1 } from '@happier-dev/protocol/prompts/roles/requesterRolesV1';
import type { DiscussionSealedParticipantLaunchV1 } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import type { RestrictedSessionStartValuesV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import type { ExternalActionRequesterInvocationV1, RestrictedSessionBirthV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';

export type SessionStartApprovalProfile = Pick<NonNullable<SessionOwnerMetadataV1['runtime']>, 'approvalProfileId' | 'approvalProfileTeamOrGroupDerived'>;

type WorkflowStepOrigin = Readonly<{
  runId: string;
  workDepth: number;
  retainedConnectedServices?: ConnectedServiceBindingsV2;
  sessionStartRules?: readonly OpenedActionTriggerV1[];
  startContentNotice?: SessionCapabilityNoticeV1;
  publish?: (sessionId: string) => Promise<void>;
}>;

/** What this Machine opened for one Session start. Later steps read it here instead of opening the packet again. */
type OpenedRestrictedSessionStart = Readonly<{
  birth: RestrictedSessionBirthV1;
  guestWorkKey?: string;
  startValues?: RestrictedSessionStartValuesV1 | undefined;
  invocation?: ExternalActionRequesterInvocationV1 | undefined;
  /** The place in a Discussion the person's device reserved for this Session. */
  discussion?: Readonly<{ participant: unknown; launch: DiscussionSealedParticipantLaunchV1 }> | undefined;
  /** This computer started the Session itself, as a step of an encrypted guest's Run it holds the key of. */
  workflowStep?: Readonly<WorkflowStepOrigin & {
    recipientFingerprint: string;
    sealOwnerMetadata?(dataKey: Uint8Array, selected: SessionStartApprovalProfile
      & Pick<SessionOwnerMetadataV1, 'work' | 'workCapacityV1'> & Pick<NonNullable<SessionOwnerMetadataV1['runtime']>, 'sessionMessageCollect'>):
      RestrictedSessionBirthV1['ownerMetadata'];
    publish(sessionId: string): Promise<void>;
  }> | undefined;
}>;

type ReadableRestrictedSessionStart = Readonly<{ birth?: undefined; startValues: RestrictedSessionStartValuesV1;
  workflowStep?: WorkflowStepOrigin;
}>;
type AdmittedSessionStart = (OpenedRestrictedSessionStart & { birthRequest?: Readonly<Record<string, unknown>> }) | ReadableRestrictedSessionStart;

const admittedStarts = new WeakMap<ExternalActionExecutionAuthorizationV1, AdmittedSessionStart>();

/** The Session's start values belong to this admitted in-process Action. */
export function retainRestrictedSessionBirthCarrier(
  authorization: ExternalActionExecutionAuthorizationV1,
  start: OpenedRestrictedSessionStart | ReadableRestrictedSessionStart,
): void {
  admittedStarts.set(authorization, { ...start });
}

export function readRestrictedSessionBirthCarrier(authorization: ExternalActionExecutionAuthorizationV1) {
  const start = admittedStarts.get(authorization);
  return start?.birth === undefined ? undefined : start;
}

export function readRestrictedSessionWorkflowStep(authorization: ExternalActionExecutionAuthorizationV1): WorkflowStepOrigin | undefined {
  return admittedStarts.get(authorization)?.workflowStep;
}

export function readAdmittedSessionStartSettings(authorization: ExternalActionExecutionAuthorizationV1 | undefined) {
  const start = authorization && admittedStarts.get(authorization);
  return start?.startValues?.sessionStartSettings;
}

export function readAdmittedSessionStartValues(authorization: ExternalActionExecutionAuthorizationV1): RestrictedSessionStartValuesV1 | undefined {
  const { startProvider } = authorization.binding;
  const start = admittedStarts.get(authorization)?.startValues;
  return startProvider ? { ...start, provider: startProvider } : start;
}

/** The same admitted start, handed on under another authorization object. */
export function copyAdmittedStart(from: ExternalActionExecutionAuthorizationV1, to: ExternalActionExecutionAuthorizationV1): void {
  const start = admittedStarts.get(from);
  if (start) admittedStarts.set(to, { ...start });
}

/** The Roles this start brings, sealed or readable. */
export function readStartRoles(authorization: ExternalActionExecutionAuthorizationV1): RequesterRolesV1 | undefined {
  return readAdmittedSessionStartValues(authorization)?.roles;
}

/** The key the person's device sealed into this start. Only a Session under that key is theirs. */
export function readRestrictedSessionKeyDigest(authorization: ExternalActionExecutionAuthorizationV1): string | undefined {
  const birth = admittedStarts.get(authorization)?.birth;
  if (!birth?.sessionId) return undefined;
  const key = decodeBase64(birth.sessionDataKey);
  try {
    return digestScopedSessionKey(birth.sessionId, key);
  } finally { key.fill(0); }
}

/** The admitted frame retains ciphertext and wrap bytes until the Action is released. */
export function retainRestrictedSessionBirthRequest(
  authorization: ExternalActionExecutionAuthorizationV1,
  prepare: () => Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> | undefined {
  const start = readRestrictedSessionBirthCarrier(authorization);
  if (!start) return undefined;
  return start.birthRequest ??= prepare();
}
