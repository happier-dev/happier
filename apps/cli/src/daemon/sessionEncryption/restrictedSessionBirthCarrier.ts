import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { RestrictedSessionStartValuesV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import type { ExternalActionRequesterInvocationV1, RestrictedSessionBirthV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';

/** What this Machine opened for one Session start. Later steps read it here instead of opening the packet again. */
type OpenedRestrictedSessionStart = Readonly<{
  birth: RestrictedSessionBirthV1;
  startValues?: RestrictedSessionStartValuesV1 | undefined;
  invocation?: ExternalActionRequesterInvocationV1 | undefined;
}>;

const admittedStarts = new WeakMap<ExternalActionExecutionAuthorizationV1, OpenedRestrictedSessionStart>();

/** The Session-only capsule belongs to this admitted in-process Action. */
export function retainRestrictedSessionBirthCarrier(
  authorization: ExternalActionExecutionAuthorizationV1,
  opened: OpenedRestrictedSessionStart,
): void {
  admittedStarts.set(authorization, opened);
}

export function readRestrictedSessionBirthCarrier(authorization: ExternalActionExecutionAuthorizationV1) {
  return admittedStarts.get(authorization);
}
