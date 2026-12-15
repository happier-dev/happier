import { describe, expect, it } from 'vitest';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { AccountEncryptionCurrentnessUnavailableError, parseAccountEncryptionCurrentnessResponse } from './accountEncryptionCurrentness';

function refusalOf(response: Readonly<{ status: number; data: unknown }>) {
  try {
    parseAccountEncryptionCurrentnessResponse(response);
  } catch (error) {
    expect(error).toBeInstanceOf(AccountEncryptionCurrentnessUnavailableError);
    return parseActionExecuteFailure(error);
  }
  throw new Error('expected the read to be refused');
}

describe('Account encryption currentness refusals', () => {
  it("carries Home's typed refusal to the caller instead of a generic failure", () => {
    // The shape Home answers when a root's admitted routes don't include this read.
    expect(refusalOf({ status: 403, data: { error: 'credential_scope_denied' } })).toMatchObject({
      ok: false, errorCode: 'credential_scope_denied', effectAttempted: false,
    });
  });

  it('leaves a failure without a typed refusal as unavailable', () => {
    expect(refusalOf({ status: 503, data: { error: 'unavailable' } })).toBeNull();
    expect(refusalOf({ status: 403, data: 'Forbidden' })).toBeNull();
  });
});
