import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { RestrictedSessionBirthV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';

const admittedBirths = new WeakMap<ExternalActionExecutionAuthorizationV1, RestrictedSessionBirthV1>();

/** The Session-only capsule belongs to this admitted in-process Action. */
export function retainRestrictedSessionBirthCarrier(
  authorization: ExternalActionExecutionAuthorizationV1,
  birth: RestrictedSessionBirthV1,
): void {
  admittedBirths.set(authorization, birth);
}

export function readRestrictedSessionBirthCarrier(authorization: ExternalActionExecutionAuthorizationV1) {
  return admittedBirths.get(authorization);
}
