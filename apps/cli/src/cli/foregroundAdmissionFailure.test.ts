import { describe, expect, it } from 'vitest';

import * as foregroundAdmissionFailure from './foregroundAdmissionFailure';

type PresentedRefusal = Error & { code?: string; details?: unknown };
const present = (failure: Readonly<{ errorCode: string; error: string; details?: unknown }>) => {
  const error = foregroundAdmissionFailure.createForegroundActionExecutionError?.(failure) as PresentedRefusal | undefined;
  return { message: error?.message, code: error?.code, details: error?.details };
};

describe('a CLI Session start refused by Home', () => {
  it('names the typed Machine refusal Home decided, unchanged', () => {
    const details = { reason: 'machine_serves_run_only', requiredFact: 'admitted_run', remedy: 'start_from_run' };
    expect(present({ errorCode: 'target_unavailable', error: 'target_unavailable', details }))
      .toEqual({ message: 'machine_serves_run_only', code: 'target_unavailable', details });
  });

  it('keeps any other refusal as its owner wrote it', () => {
    expect(present({ errorCode: 'access_denied', error: 'access_denied' }))
      .toEqual({ message: 'access_denied', code: 'access_denied', details: undefined });
  });
});

it('keeps the typed Account recipient refusal at the terminal', () => {
  const accountRecipientRefusal = { reason: 'encryption_setup_required' } as const;
  const refusal = {
    kind: 'launch_error' as const,
    code: 'recipient_key_unavailable',
    message: 'Finish setting up Account encryption before starting a Session.',
    accountRecipientRefusal,
  };
  expect(foregroundAdmissionFailure.createForegroundAdmissionError(refusal)).toMatchObject({
    code: refusal.code, details: accountRecipientRefusal, message: expect.stringContaining(refusal.message),
  });
});

it('presents the unavailable Account mode with the sentence admission supplied', () => {
  const refusal = {
    kind: 'launch_error' as const,
    code: 'account_encryption_mode_unavailable',
    message: 'A sentence supplied by Account admission.',
  };
  expect(foregroundAdmissionFailure.createForegroundAdmissionError(refusal)).toMatchObject({
    code: refusal.code,
    message: refusal.message,
  });
});
