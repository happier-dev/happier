import { describe, expect, it } from 'vitest';

import { isActionRefusedWithoutRequesterSignInV1, readRestrictedRequesterAccountRefusalV1 } from './restrictedMachineCredentialScope.js';

describe('a person\'s sign-in on a Machine that runs their work without it', () => {
  it('refuses with the reason the app and CLI explain', () => {
    const refusal = readRestrictedRequesterAccountRefusalV1({ restrictedTarget: true, actionId: 'action.operations.get',
      accountId: 'member', custodianAccountId: 'owner' }, 'account_credentials');
    expect(refusal).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable', effectAttempted: false });
    expect(refusal && isActionRefusedWithoutRequesterSignInV1(refusal)).toBe(true);
  });

  const read = { restrictedTarget: true, requesterOperationRead: true, actionId: 'action.operations.get',
    accountId: 'member', custodianAccountId: 'owner' } as const;

  it('lets a person read their own operations with the one-use read codec, which carries no sign-in', () => {
    expect(readRestrictedRequesterAccountRefusalV1(read, 'forwarded_context')).toBeNull();
  });

  it('still refuses the same read when it would carry the person\'s sign-in', () => {
    const refusal = readRestrictedRequesterAccountRefusalV1(read, 'account_credentials');
    expect(refusal && isActionRefusedWithoutRequesterSignInV1(refusal)).toBe(true);
  });

  it('lets a scoped start travel with its own codec', () => {
    expect(readRestrictedRequesterAccountRefusalV1({ restrictedSessionSpawnCodec: true, actionId: 'session.spawn_new' },
      'forwarded_context')).toBeNull();
  });
});
