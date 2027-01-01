import { DEFAULT_EXECUTION_RUN_SEND_DELIVERY, ExecutionRunSendDeliverySchema, isMadeExecutionRunMessageInputId } from '@happier-dev/protocol/execution/runs/runPrimitives';
import type { ExecutionRunSendDelivery } from '@/agent/executionRuns/controllers/types';
import { createExecutionRunCodedError } from './errors';

export function normalizeExecutionRunSendDelivery(input: unknown): ExecutionRunSendDelivery {
  const parsed = ExecutionRunSendDeliverySchema.safeParse(input);
  return parsed.success ? parsed.data : DEFAULT_EXECUTION_RUN_SEND_DELIVERY;
}

export type InFlightDeliveryAction = 'wait' | 'steer' | 'steer_unavailable' | 'cancel_and_send';

export function resolveInFlightDeliveryAction(args: Readonly<{
  delivery: ExecutionRunSendDelivery;
  hasSteer: boolean;
}>): InFlightDeliveryAction {
  if (args.delivery === 'interrupt') return 'cancel_and_send';
  if (args.delivery === 'steer' && !args.hasSteer) return 'steer_unavailable';
  return args.delivery !== 'prompt' && args.hasSteer ? 'steer' : 'wait';
}

export function createRunSteerUnavailable(): Error {
  return createExecutionRunCodedError('execution_run_steer_unsupported', 'This agent cannot steer the active turn');
}

export function readExactInFlightRunInputRefusal(input: Readonly<{ localInputId?: string; resultContract?: unknown }>) {
  return (input.localInputId && !isMadeExecutionRunMessageInputId(input.localInputId)) || input.resultContract ? {
    ok: false as const,
    errorCode: 'execution_run_not_allowed' as const,
    error: 'Exact per-turn results require a new ordinary prompt turn',
  } : null;
}

export { isAbortLikeError } from '@/agent/runtime/lifecycle/classifyAbortLikeError';
