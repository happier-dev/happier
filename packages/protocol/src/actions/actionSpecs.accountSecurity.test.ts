import { describe, expect, it } from 'vitest';

import {
  ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1,
  ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1,
  ACTION_ID_FAMILIES_V1,
  type ActionId,
} from './actionIds.js';
import { getActionSpec, requiresRequesterAppReview, resolveActionExecutionPlacementForInput } from './actionSpecs.js';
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
  // An Agent asks for these like for a token revoke: the ordinary question, which the person may waive for good.
  it.each([
    { actionId: 'account.identity.connect', input: { provider: 'mtls', intent: 'connect' }, placement: 'client' },
    { actionId: 'account.identity.connect', input: { provider: 'mtls', intent: 'replace' }, placement: 'client' },
    { actionId: 'account.identity.disconnect', input: { provider: 'mtls' }, placement: 'account' },
    { actionId: 'account.password.request', input: { v: 1, operation: 'change' }, placement: 'client' },
    { actionId: 'account.password.request', input: { v: 1, operation: 'remove' }, placement: 'client' },
  ] as const)('asks once for $actionId $input and lets the person allow it', ({ actionId, input, placement }) => {
    expect(ACTION_ID_FAMILIES_V1.account_security).toContain(actionId);
    const spec = getActionSpec(actionId);
    for (const surface of ['agent', 'mcp'] as const) {
      expect(isActionDiscoverableOnToolSurface(spec, surface)).toBe(true);
      // The certificate and the password form are on the person's device.
      expect(resolveActionExecutionPlacementForInput(spec, input, { kind: 'host' }, surface)).toBe(placement);
      expect(requiresRequesterAppReview(spec, input, { kind: 'host' }, surface)).toBe(false);
      const invocation = { actionId, spec, input, context: { surface, authority: 'account_automation' as const } };
      const asks = resolveActionApprovalRouting({ ...invocation, settings: normalizeActionsSettingsV1({ v: 1 }) });
      expect(asks.required).toBe(true);
      expect(asks.deciderRequirement).toBeUndefined();
      const allowed = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: [surface] } });
      expect(resolveActionApprovalRouting({ ...invocation, settings: allowed }).required).toBe(false);
    }
    expect(resolveActionExecutionPlacementForInput(spec, input, { kind: 'host' }, 'ui')).toBe('account');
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
      // Agent/MCP exposure admits an approval request, not present-user execution authority. The mutations that
      // carry the password stay the person's: an Agent asks with account.password.request.
      const carriesPassword = id.startsWith('account.password.');
      for (const surface of ['agent', 'mcp', 'voice', 'rpc'] as const) {
        expect(resolveActionSurfaceAvailability({ actionId: id, surface }).available, `${id} on ${surface}`)
          .toBe((surface === 'agent' || surface === 'mcp') && !carriesPassword);
      }
      for (const surface of ['api', 'plugin'] as const) {
        expect(resolveActionSurfaceAvailability({ actionId: id, surface }).available, `${id} on ${surface}`)
          .toBe(surface === 'plugin' || id === 'account.security.get');
      }
    }
  });

  it.each([
    ['account.password.enroll', 'account.password.request'],
    ['account.password.change', 'Settings > Account > Security'],
    ['account.password.remove', 'account.password.request'],
    ['identity.githubApps.create', 'GitHub App page'],
    ['identity.githubApps.update', 'GitHub App page'],
    ['plugin.webhook.endpoint.credential.configure', 'Settings > Plugins > Webhooks'],
    ['plugin.webhook.endpoint.credential.rotate', 'Settings > Plugins > Webhooks'],
  ] as const)('keeps %s with the person and tells an Agent where: %s', (actionId, where) => {
    for (const surface of ['agent', 'mcp'] as const) {
      const refused = resolveActionSurfaceAvailability({ actionId, surface });
      expect(refused).toMatchObject({ available: false, reason: 'unsupported_surface' });
      expect('remedy' in refused ? refused.remedy : '').toContain(where);
    }
    for (const surface of ['ui', 'cli'] as const) {
      expect(resolveActionSurfaceAvailability({ actionId, surface }).available, surface).toBe(true);
    }
  });

  it('asks no second question after the form that removes the password, and still asks for every other caller', () => {
    const actionId = 'account.password.remove';
    const spec = getActionSpec(actionId);
    const input = { v: 1, kind: 'plain', expectedCredentialRevision: 7, currentAuthKey: 'A'.repeat(43) };
    const settings = normalizeActionsSettingsV1({ v: 1 });
    const route = (context: Parameters<typeof resolveActionApprovalRouting>[0]['context']) =>
      resolveActionApprovalRouting({ actionId, spec, input, settings, context });
    const ownForm = route({ surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
    expect(ownForm.required || ownForm.uiConfirmationRequired === true).toBe(false);
    expect(spec.irreversible).toBe(true);
    for (const surface of ['agent', 'mcp', 'plugin'] as const) {
      expect(route({ surface, authority: 'account_automation' }).required, surface).toBe(true);
    }
  });

  it('projects human-secret inputs out of Action observations', () => {
    const spec = getActionSpec('account.password.change');
    const input = {
      v: 1,
      kind: 'plain',
      expectedCredentialRevision: 7,
      currentAuthKey: 'A'.repeat(43),
      newPasswordKey: { authKey: 'B'.repeat(42) + 'A' },
    };
    const projected = spec.projectObservationInput?.(input);
    expect(projected).toEqual({ v: 1, kind: 'plain', expectedCredentialRevision: 7 });
    expect(JSON.stringify(projected)).not.toContain('AuthKey');
  });

  it('carries a refused certificate disconnect back through the Home Action', () => {
    expect(bindHomeDomainActionHttpRequestV1('account.identity.disconnect', { provider: 'mtls' })).toEqual({
      method: 'DELETE', path: '/v1/connect/external/mtls', body: {},
    });
    const refusal = { error: 'identity-management-denied', reason: 'last_login_method' };
    expect(readHomeDomainActionErrorV1(refusal)).toEqual({ code: 'last_login_method', details: refusal });
  });
});
