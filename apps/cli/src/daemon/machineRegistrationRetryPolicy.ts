import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';

import { classifyTransportErrorToProbeResult } from '@/api/connection/classifyTransportErrorToProbeResult';
import { isMachineContentPublicKeyMismatchError, isMachineLimitReachedError, isMachineSignInRePairRequiredError } from '@/api/machine/machineRegistrationErrors';

export const machineRegistrationRejected = 'Machine registration rejected (non-retryable); giving up';

export function readMachineRegistrationTerminalFailure(error: unknown): Readonly<{ message: string; reason?: string }> | null {
  if (isMachineSignInRePairRequiredError(error) || isMachineLimitReachedError(error) || error instanceof PairingContentRelinkRequiredError) {
    return { message: error.message };
  }
  const message = machineRegistrationRejected;
  if (isMachineContentPublicKeyMismatchError(error)) return { message, reason: error.reason };
  if (classifyTransportErrorToProbeResult(error)?.status === 'auth_failed') return { message };
  return null;
}
