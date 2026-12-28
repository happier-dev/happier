import type { SessionPermissionDecisionActorV1 } from '@happier-dev/protocol/sessions/permissions/v1';
import type { PermissionResult } from './BasePermissionHandler';

export function markPermissionRefusalByPerson(
    result: PermissionResult,
    actor: SessionPermissionDecisionActorV1 | undefined,
): PermissionResult {
    return (actor?.kind === 'accountUser' || actor?.kind === 'externalHuman')
        && (result.decision === 'denied' || result.decision === 'abort')
        ? { ...result, personRefused: true }
        : result;
}
