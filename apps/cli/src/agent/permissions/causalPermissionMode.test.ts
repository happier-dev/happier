import { describe, expect, it } from 'vitest';

import { resolveCausalPermissionMode } from './causalPermissionMode';

describe('resolveCausalPermissionMode', () => {
  it('fails closed when a causal-authority field is supplied but is not a strict authority value', () => {
    expect(resolveCausalPermissionMode({
      currentPermissionMode: 'yolo',
      context: { causalPermissionAuthority: null } as never,
    })).toEqual({
      ok: false,
      reason: 'causal_permission_authority_invalid',
    });
  });

  it('preserves legacy behavior only when the causal-authority field is absent', () => {
    expect(resolveCausalPermissionMode({
      currentPermissionMode: 'yolo',
      context: {},
    })).toEqual({
      ok: true,
      authority: 'legacy',
      effectiveMode: 'yolo',
    });
  });

  it("applies the current Session mode to the owner's own turn and keeps every other ceiling", () => {
    const authority = { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } as const;
    const resolve = (context: Parameters<typeof resolveCausalPermissionMode>[0]['context'], mode: 'yolo' | 'read-only' = 'yolo') => {
      const result = resolveCausalPermissionMode({ currentPermissionMode: mode, context });
      return result.ok ? result.effectiveMode : result.reason;
    };
    expect(resolve({ causalPermissionAuthority: authority, followsSessionPolicy: true })).toBe('yolo');
    expect(resolve({ causalPermissionAuthority: authority, followsSessionPolicy: true }, 'read-only')).toBe('read-only');
    expect(resolve({ causalPermissionAuthority: authority })).toBe('default');
    expect(resolve({ causalPermissionAuthority: authority, followsSessionPolicy: true, callerPermissionMode: 'read-only' })).toBe('read-only');
    expect(resolve({ followsSessionPolicy: true, causalPermissionAuthority: { ...authority, sourceAuthority: {
      kind: 'mediatedExternal', mediatorPluginId: 'happier.channels', sourceRef: 'channels:binding', sourceRevisionOrEpoch: '1:1',
      admittedPermissionCeiling: 'default', remoteApprovalMaxScope: 'request',
    } } })).toBe('default');
    expect(resolve({ causalPermissionAuthority: null, followsSessionPolicy: true })).toBe('causal_permission_authority_invalid');
  });

  it('keeps the turn authority checks for provider-required approval', () => {
    expect(resolveCausalPermissionMode({
      currentPermissionMode: 'yolo',
      context: { causalPermissionAuthority: null, requireExplicitApproval: 'provider' },
    })).toEqual({
      ok: false,
      reason: 'causal_permission_authority_invalid',
    });
  });
});
