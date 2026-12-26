import { readExactActiveParentTurn } from '@/components/automations/sessionLifecycle/exactTurnAutomationPrefill';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { getStorage } from '@/sync/domains/state/storage';

import type { ExactTurnWorkflowTrigger } from './exactTurnWorkflowTrigger';

/** Called by the recovery action. The existing trigger writer still admits the observed turn on Save. */
export function readCurrentExactTurnWorkflowTrigger(
  trigger: ExactTurnWorkflowTrigger,
  lifetime: ServerAccountScopeLifetime | null | undefined,
): ExactTurnWorkflowTrigger | null {
  if (!lifetime?.isCurrent()) return null;
  const session = selectHomeQualifiedSession(getStorage().getState(), trigger.subject.sessionId,
    lifetime.scope.serverId, getActiveServerSnapshot().serverId);
  const turn = readExactActiveParentTurn(session);
  if (!turn || turn.sourceTurnId === trigger.policy.sourceTurnId) return null;
  return { ...trigger, policy: { ...trigger.policy, sourceTurnId: turn.sourceTurnId } };
}
