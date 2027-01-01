import { readTeamCredentialLaunchReadinessRefusal } from '@happier-dev/protocol/teams/credentials/readTeamCredentialLaunchReadinessV1';
import type { TeamCredentialRouteV1 } from '@happier-dev/protocol/teams';

import { createTeamCredentialLaunchFailureCause } from './sessionTeamCredentialLaunchError';

export { readTeamCredentialLaunchReadinessRefusal };

export function projectTeamCredentialLaunchReadinessRefusal(
  resource: Parameters<typeof readTeamCredentialLaunchReadinessRefusal>[0],
  deliveryMode: TeamCredentialRouteV1,
  phase: 'readiness' | 'purpose_binding',
) {
  const code = readTeamCredentialLaunchReadinessRefusal(resource, deliveryMode);
  if (!code) return null;
  const reason = code === 'broker_unavailable' && resource.readiness.kind === 'broker_unavailable' ? resource.readiness.reason : undefined;
  return { code, ...(reason ? { failureCause: createTeamCredentialLaunchFailureCause(code, phase, reason) } : {}) };
}
