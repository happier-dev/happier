import type { ExecutionRunSendDelivery } from '@/agent/executionRuns/controllers/types';
export function normalizeExecutionRunSendDelivery(input: unknown): ExecutionRunSendDelivery {
  if (input === 'prompt' || input === 'steer_if_supported' || input === 'interrupt') return input;
  return 'prompt';
}

export type InFlightDeliveryAction = 'busy' | 'steer' | 'cancel_and_send';

export function resolveInFlightDeliveryAction(args: Readonly<{
  delivery: ExecutionRunSendDelivery;
  hasSteer: boolean;
}>): InFlightDeliveryAction {
  if (args.delivery === 'prompt') return 'busy';
  if (args.delivery === 'steer_if_supported') return args.hasSteer ? 'steer' : 'cancel_and_send';
  return 'cancel_and_send';
}

export function readExactInFlightRunInputRefusal(input: Readonly<{ localInputId?: string; resultContract?: unknown }>) {
  return input.localInputId || input.resultContract ? {
    ok: false as const,
    errorCode: 'execution_run_not_allowed' as const,
    error: 'Exact per-turn results require a new ordinary prompt turn',
  } : null;
}

export { isAbortLikeError } from '@/agent/runtime/lifecycle/classifyAbortLikeError';
