import { SessionTeamCredentialBindingRejectionV1Schema } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { describe, expect, it } from 'vitest';

import { formatCliActionFailureText, normalizeActionExecuteResult } from './normalizeActionExecuteResult';
import { projectCliActionFailure, resolveActionFailureMessage } from './projectCliActionFailure';

it('names the reset time when a stopped Session cannot start because its pool is spent', () => {
  const failureCause = { code: 'usage_limit', phase: 'client_start', failureReason: 'usage_limit', resetAtMs: 1_794_056_400_000 };
  expect(projectCliActionFailure({ errorCode: 'usage_limit', details: { failureCause } })).toMatchObject({
    code: 'usage_limit',
    details: { failureCause },
    message: `The selected pool has reached its usage limits. Try again after ${new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium', timeStyle: 'short',
    }).format(failureCause.resetAtMs)}.`,
  });
});

it.each([
  { name: 'a known retry time', resetAtMs: 1_798_366_356_000 },
  { name: 'no known retry time', resetAtMs: undefined },
])('reports a spent pool at Session start with $name', ({ resetAtMs }) => {
  const poolMessage = 'The selected pool has reached its usage limits.';
  const failure = normalizeActionExecuteResult({
    ok: false,
    errorCode: 'spawn_failed',
    error: poolMessage,
    failureCause: { phase: 'session.launch.client_start', errorClass: 'Error', errorCode: 'usage_limit', httpStatus: null },
    details: {
      launchError: {
        kind: 'launch_error',
        code: 'usage_limit',
        message: poolMessage,
        failureCause: {
          code: 'usage_limit',
          phase: 'client_start',
          failureReason: 'usage_limit',
          ...(resetAtMs === undefined ? {} : { resetAtMs }),
        },
      },
    },
  });
  if (failure.ok) throw new Error('Expected Session start to fail');
  const retryTime = resetAtMs === undefined ? undefined
    : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(resetAtMs);
  expect(formatCliActionFailureText(undefined, failure).split('\n')[0]).toBe(
    retryTime === undefined ? poolMessage : `${poolMessage} Try again after ${retryTime}.`,
  );
});

const errorCode = 'session_team_credential_binding_rejected';

it('explains whose computer needs attention for a Direct shared sign-in refused at launch', () => {
  const waiting = 'This shared sign-in is waiting for the computer of the person who shared it. Try again once that computer is online, or choose another account.';
  const startupError = (code: string) => projectCliActionFailure({ errorCode: 'spawn_failed',
    details: { launchError: { kind: 'launch_error', code, message: code } },
  });
  for (const reason of ['source_changed', 'preparing', 'recipient_binding_changed']) {
    expect.soft(startupError(`plugin_connected_account_direct_material_${reason}`).message).toBe(waiting);
  }
  expect(startupError('re_link_required').message).toMatch(/^This computer must be signed in again\. Run: .+ auth login --force$/u);
});

describe('a start refused because of a shared model', () => {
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
      code: errorCode, details: { reason: 'access_removed' }, message: 'You no longer have access to this shared model. Choose another model.',
    });
    expect(resolveActionFailureMessage('Already explained.', undefined, errorCode, { reason: 'access_removed' })).toBe('Already explained.');
    expect(resolveActionFailureMessage(errorCode, undefined, errorCode, { reason: 'a_newer_reason' })).toBe(errorCode);
  });
});
