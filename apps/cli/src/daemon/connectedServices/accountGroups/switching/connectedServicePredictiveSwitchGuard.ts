import type { ConnectedAccountServiceKey } from '@happier-dev/protocol';
import type { RuntimeAuthRecoveryScheduler } from '../../runtimeAuth/RuntimeAuthRecoveryScheduler';
import {
  evaluatePredictiveSoftSwitchPolicy,
  type PredictiveSoftSwitchCapability,
} from './predictiveSoftSwitchPolicy';

export type ConnectedServicePredictiveSwitchGuardInput = Readonly<{
  signal?: AbortSignal;
  sessionId: string;
  serviceId: ConnectedAccountServiceKey;
  groupId: string;
  activeProfileId: string;
  agentId?: string | null;
  reason: 'soft_threshold' | 'same_provider_account_exhausted' | 'usage_limit' | 'auth_expired';
}>;

export type ConnectedServicePredictiveSwitchGuardResult =
  | Readonly<{ status: 'allow' }>
  | Readonly<{ status: 'suppress'; reason: string }>;

type ConnectedServicePredictiveSwitchTurnState = Readonly<{
  inFlight: boolean;
}>;

export function createConnectedServicePredictiveSwitchGuard(deps: Readonly<{
  readTurnState?: (sessionId: string) => ConnectedServicePredictiveSwitchTurnState | null;
  runtimeAuthRecovery?: Pick<RuntimeAuthRecoveryScheduler, 'isHandlingRefusalFor'>;
  resolvePredictiveSoftSwitchMode?: (
    input: ConnectedServicePredictiveSwitchGuardInput,
  ) => PredictiveSoftSwitchCapability | Promise<PredictiveSoftSwitchCapability>;
}>): (input: ConnectedServicePredictiveSwitchGuardInput) => Promise<ConnectedServicePredictiveSwitchGuardResult> {
  return async (input) => {
    input.signal?.throwIfAborted();
    if (input.reason === 'soft_threshold' || input.reason === 'same_provider_account_exhausted') {
      const predictiveDecision = evaluatePredictiveSoftSwitchPolicy({
        reason: input.reason,
        predictiveSoftSwitchMode: deps.resolvePredictiveSoftSwitchMode
          ? await deps.resolvePredictiveSoftSwitchMode(input)
          : 'supported',
        turnState: deps.readTurnState?.(input.sessionId) ?? null,
      });
      input.signal?.throwIfAborted();
      if (predictiveDecision.status === 'suppress') {
        return predictiveDecision;
      }
      if (input.reason === 'soft_threshold' && deps.runtimeAuthRecovery?.isHandlingRefusalFor({ ...input, forPoolMove: true })) {
        return { status: 'suppress', reason: 'runtime_auth_recovery_in_flight' };
      }
    }
    return { status: 'allow' };
  };
}
