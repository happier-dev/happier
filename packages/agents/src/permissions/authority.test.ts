import { describe, expect, it } from 'vitest';

import { evaluatePermissionResponseAuthorityV1 } from './index.js';

describe('permission response durable grant authority', () => {
  it.each([
    { nativeScope: 'localPersistent' as const, response: {} },
    { response: { execPolicyAmendment: { command: ['echo', 'hi'] } } },
    { response: { updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits' }] } },
    { response: { allowedTools: ['Bash'] } },
    { response: { allowTools: ['Bash'] } },
    { response: { mode: 'acceptEdits' as const } },
  ])('admits every durable carrier only for the attributed owner: %j', request => {
    for (const relationship of ['sharedApprover', null, undefined] as const) {
      expect(evaluatePermissionResponseAuthorityV1({ ...request, relationship }))
        .toEqual({ allowed: false, reason: 'owner_required' });
    }
    expect(evaluatePermissionResponseAuthorityV1({ ...request, relationship: 'owner' }))
      .toEqual({ allowed: true });
  });

  it.each(['once', 'session'] as const)('preserves shared approver decisions with %s scope and no durable carrier', nativeScope => {
    expect(evaluatePermissionResponseAuthorityV1({ response: {}, nativeScope, relationship: 'sharedApprover' }))
      .toEqual({ allowed: true });
  });
});

describe('permission response mode ceiling', () => {
  const admitMode = (mode: string) => mode === 'bypassPermissions' || mode === 'yolo'
    ? { ok: false as const, reason: 'permission_exceeds_ceiling' as const } : { ok: true as const };

  it.each([
    { mode: 'bypassPermissions' as const },
    { updatedPermissions: [{ type: 'setMode', mode: 'bypassPermissions', destination: 'session' }] },
  ])('refuses a response whose mode change the host refuses, even for the owner: %j', response => {
    expect(evaluatePermissionResponseAuthorityV1({ response, relationship: 'owner', admitMode }))
      .toEqual({ allowed: false, reason: 'permission_exceeds_ceiling' });
  });

  it('admits a mode change the host admits, and leaves responses without one unchanged', () => {
    expect(evaluatePermissionResponseAuthorityV1({ response: { mode: 'acceptEdits',
      updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits' }] }, relationship: 'owner', admitMode }))
      .toEqual({ allowed: true });
    expect(evaluatePermissionResponseAuthorityV1({ response: {}, relationship: 'sharedApprover', admitMode }))
      .toEqual({ allowed: true });
  });
});
