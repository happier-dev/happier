import { describe, expect, it } from 'vitest';

import { MachineContentPublicKeyMismatchError, MachineLimitReachedError } from '@/api/machine/machineRegistrationErrors';

import { readMachineRegistrationTerminalFailure } from './machineRegistrationRetryPolicy';

describe('readMachineRegistrationTerminalFailure', () => {
  it('retains the Home reason for a terminal content-key mismatch', () => {
    const error = new MachineContentPublicKeyMismatchError('m1', 'content_public_key_mismatch');
    expect(readMachineRegistrationTerminalFailure(error)).toMatchObject({ reason: 'content_public_key_mismatch' });
  });

  it('gives up with the sentence that names the limit when no Machine place is left', () => {
    const error = new MachineLimitReachedError(15);
    expect(readMachineRegistrationTerminalFailure(error)).toEqual({ message: error.message });
  });

  it('leaves unknown errors eligible for retry', () => {
    expect(readMachineRegistrationTerminalFailure(new Error('network'))).toBeNull();
  });

  it('settles 401 authentication errors', () => {
    expect(
      readMachineRegistrationTerminalFailure({
        response: { status: 401 },
      }),
    ).not.toBeNull();
  });

  it('settles 403 authentication errors', () => {
    expect(
      readMachineRegistrationTerminalFailure({
        response: { status: 403 },
      }),
    ).not.toBeNull();
  });
});
