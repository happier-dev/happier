import { SessionTeamCredentialBindingRejectionV1Schema } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { describe, expect, it } from 'vitest';

import { projectCliActionFailure, resolveActionFailureMessage } from './projectCliActionFailure';

it('names the reset time when a stopped Session cannot start because its pool is spent', () => {
  const failureCause = { code: 'usage_limit', phase: 'client_start', failureReason: 'usage_limit', resetAtMs: 1_794_056_400_000 };
  expect(projectCliActionFailure({ errorCode: 'usage_limit', details: { failureCause } })).toMatchObject({
    code: 'usage_limit',
    details: { failureCause },
    message: 'The selected pool has reached its usage limits. Try again after 2026-11-07 13:00 UTC.',
  });
});

const errorCode = 'session_team_credential_binding_rejected';

describe('a start refused because of a Team’s shared model', () => {
  it.each(SessionTeamCredentialBindingRejectionV1Schema.options)('says what to do for %s instead of printing the code', reason => {
    for (const message of [undefined, errorCode]) {
      const text = resolveActionFailureMessage(message, undefined, errorCode, { reason });
      expect(text).toMatch(/\.$/u);
      expect(text).not.toContain(errorCode);
      expect(text).not.toContain(reason);
    }
  });

  it('keeps the code and reason for programs and a sentence the refusing side already wrote', () => {
    expect(projectCliActionFailure({ errorCode, details: { reason: 'access_removed' } })).toMatchObject({
      code: errorCode, details: { reason: 'access_removed' }, message: expect.stringContaining('no longer have access'),
    });
    expect(resolveActionFailureMessage('Already explained.', undefined, errorCode, { reason: 'access_removed' })).toBe('Already explained.');
    expect(resolveActionFailureMessage(errorCode, undefined, errorCode, { reason: 'a_newer_reason' })).toBe(errorCode);
  });
});
