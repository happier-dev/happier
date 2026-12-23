import { describe, expect, it } from 'vitest';

import {
  ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1,
  ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1,
  ACTION_ID_FAMILIES_V1,
  type ActionId,
} from './actionIds.js';
import { getActionSpec } from './actionSpecs.js';
import { bindHomeDomainActionHttpRequestV1, readHomeDomainActionErrorV1 } from './homeDomainActionFamily.js';
import { resolveActionSurfaceAvailability } from './actionSurfaceAvailability.js';
import { isActionDiscoverableOnToolSurface } from './actionToolExposure.js';
import { normalizeActionsSettingsV1 } from './actionSettings.js';
import { resolveActionApprovalRouting } from './actionApprovalPolicy.js';
import { resolveCredentialActionAdmissionV1 } from './decisionAuthority.js';

const operations = [
  ['account.security.get', 'GET', '/v1/account/security'],
  ['account.password.enroll', 'POST', '/v1/account/password/enroll'],
  ['account.password.change', 'POST', '/v1/account/password/change'],
  ['account.password.remove', 'POST', '/v1/account/password/remove'],
  ['account.email.change.request', 'POST', '/v1/account/email/change/request'],
] as const;

describe('Account Security Action admission', () => {
  it.each(['connect', 'replace'] as const)('applies the selected approval policy to certificate %s', (intent) => {
    const actionId = 'account.identity.connect';
    expect(ACTION_ID_FAMILIES_V1.account_security).toContain(actionId);
    const spec = getActionSpec(actionId);
    for (const surface of ['agent', 'mcp'] as const) {
      expect(isActionDiscoverableOnToolSurface(spec, surface)).toBe(true);
      const invocation = { actionId, spec, input: { provider: 'mtls', intent },
        context: { surface, authority: 'account_automation' as const } };
      expect(resolveActionApprovalRouting({ ...invocation, settings: normalizeActionsSettingsV1({ v: 1 }) }).required).toBe(true);
      const allowed = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: [surface] } });
      expect(resolveActionApprovalRouting({ ...invocation, settings: allowed }).required).toBe(false);
    }
  });

  // PLAN 2026-11-27 §Actions opens list, single sign-out and Sign out everywhere to agents; the older-sign-ins group stays the person's.
  it.each(ACTION_ID_FAMILIES_V1.account_sessions)('lets a signed Session discover %s on its tool surfaces only as the plan names it', (id) => {
    const spec = getActionSpec(id);
    for (const surface of ['agent', 'mcp'] as const) {
      expect(isActionDiscoverableOnToolSurface(spec, surface)).toBe(id !== ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1);
    }
  });

  it('records a signed-out result when the approving device signs itself out', () => {
    expect(getActionSpec(ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1).accountAuthorityRetirementStatuses).toEqual(['signed_out']);
  });

  it.each([ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1, ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1])(
    'keeps scoped credentials out of %s while a person or Session approval can reach it',
    (id) => {
      const spec = getActionSpec(id);
      expect(resolveCredentialActionAdmissionV1({
        spec, authority: 'account_automation', hasExternalCredential: true, grant: null, surface: 'mcp',
      })).toEqual({ ok: false, errorCode: 'present_user_required' });
      expect(resolveCredentialActionAdmissionV1({
        spec, authority: 'present_user', grant: null, surface: 'cli',
      })).toEqual({ ok: true });
      if (id === ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1) expect(resolveCredentialActionAdmissionV1({
        spec, authority: 'account_automation', grant: null, surface: 'agent',
      })).toEqual({ ok: true });
    },
  );

  it('admits the present-user UI and trusted interactive CLI journeys through the declared Account transport', () => {
    for (const [id, method, path] of operations) {
      const spec = getActionSpec(id as ActionId);
      expect(spec).toBeDefined();
      expect(spec.requiredAuthority).toBe(id === 'account.security.get' ? 'account_automation' : 'present_user');
      expect(spec.executionPlacement).toBe('account');
      expect(spec.serverTransport).toEqual({ method, path });
      expect(resolveActionSurfaceAvailability({ actionId: id, surface: 'ui' }).available).toBe(true);
      expect(resolveActionSurfaceAvailability({ actionId: id, surface: 'cli' }).available).toBe(true);
      // Agent/MCP/plugin exposure admits an approval request, not present-user
      // execution authority. Human-secret mutations stay off API-token ingress.
      for (const surface of ['agent', 'mcp', 'voice', 'rpc'] as const) {
        expect(resolveActionSurfaceAvailability({ actionId: id, surface }).available, `${id} on ${surface}`)
          .toBe(surface === 'agent' || surface === 'mcp');
      }
      for (const surface of ['api', 'plugin'] as const) {
        expect(resolveActionSurfaceAvailability({ actionId: id, surface }).available, `${id} on ${surface}`)
          .toBe(surface === 'plugin' || id === 'account.security.get');
      }
    }
  });

  it('projects human-secret inputs out of Action observations', () => {
    const spec = getActionSpec('account.password.change');
    const input = {
      v: 1,
      kind: 'plain',
      expectedCredentialRevision: 7,
      currentPassword: 'current highly secret password',
      newPassword: 'replacement highly secret password',
    };
    const projected = spec.projectObservationInput?.(input);
    expect(projected).toEqual({ v: 1, kind: 'plain', expectedCredentialRevision: 7 });
    expect(JSON.stringify(projected)).not.toContain('secret');
  });

  it('uses ordinary Account approval preferences for certificate disconnect', () => {
    const actionId = 'account.identity.disconnect';
    expect(ACTION_ID_FAMILIES_V1.account_security).toContain(actionId);
    const input = { provider: 'mtls' } as const;
    const spec = getActionSpec(actionId);
    for (const surface of ['agent', 'mcp'] as const) {
      expect(isActionDiscoverableOnToolSurface(spec, surface)).toBe(true);
      const execution = { actionId, spec, input, context: { surface, authority: 'account_automation' as const } };
      expect(resolveActionApprovalRouting({ ...execution, settings: normalizeActionsSettingsV1({ v: 1 }) }).required).toBe(true);
      const allowed = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: [surface] } });
      expect(resolveActionApprovalRouting({ ...execution, settings: allowed }).required).toBe(false);
    }
  });

  it('carries a refused certificate disconnect back through the Home Action', () => {
    expect(bindHomeDomainActionHttpRequestV1('account.identity.disconnect', { provider: 'mtls' })).toEqual({
      method: 'DELETE', path: '/v1/connect/external/mtls', body: {},
    });
    const refusal = { error: 'identity-management-denied', reason: 'last_login_method' };
    expect(readHomeDomainActionErrorV1(refusal)).toEqual({ code: 'last_login_method', details: refusal });
  });
});
