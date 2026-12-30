import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

export function buildTrackedSessionHandoffMachineCall<T extends Readonly<{ method: string }>>(
  input: T,
): T & Readonly<{ timeoutMs?: null }> {
  return input.method === RPC_METHODS.SPAWN_HAPPY_SESSION
    ? { ...input, timeoutMs: null } // The receiving daemon owns the startup deadline.
    : input;
}
