import { ExecutionRunSendDeliverySchema, type ExecutionRunSendDelivery } from '@happier-dev/protocol';

export function normalizeExecutionRunSendDelivery(input: unknown): ExecutionRunSendDelivery {
  const parsed = ExecutionRunSendDeliverySchema.safeParse(input);
  return parsed.success ? parsed.data : 'prompt';
}

export type InFlightDeliveryAction = 'busy' | 'steer' | 'steering_unavailable' | 'cancel_and_send';

export function resolveInFlightDeliveryAction(args: Readonly<{
  delivery: ExecutionRunSendDelivery;
  hasSteer: boolean;
}>): InFlightDeliveryAction {
  if (args.delivery === 'steer') return args.hasSteer ? 'steer' : 'steering_unavailable';
  if (args.delivery === 'steer_if_supported') return args.hasSteer ? 'steer' : 'cancel_and_send';
  if (args.delivery === 'interrupt') return 'cancel_and_send';
  return 'busy';
}

export function isAbortLikeError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === 'object' && !Array.isArray(error)) {
    const name = (error as any).name;
    if (typeof name === 'string' && name === 'AbortError') return true;
  }
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const lowered = String(message ?? '').toLowerCase();
  if (!lowered) return false;
  return lowered.includes('abort') || lowered.includes('cancel');
}

