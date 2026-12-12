import { describe, expect, it } from 'vitest';

import {
  ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1,
  ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1,
  ACTION_ID_FAMILIES_V1,
  type ActionId,
} from './actionIds.js';
import { getActionSpec } from './actionSpecs.js';
import { resolveActionSurfaceAvailability } from './actionSurfaceAvailability.js';
import { isActionDiscoverableOnToolSurface } from './actionToolExposure.js';
import { resolveCredentialActionAdmissionV1 } from './decisionAuthority.js';

const operations = [
  ['account.security.get', 'GET', '/v1/account/security'],
  ['account.password.enroll', 'POST', '/v1/account/password/enroll'],
  ['account.password.change', 'POST', '/v1/account/password/change'],
  ['account.password.remove', 'POST', '/v1/account/password/remove'],
  ['account.email.change.request', 'POST', '/v1/account/email/change/request'],
] as const;

describe('Account Security Action admission', () => {
  it.each(ACTION_ID_FAMILIES_V1.account_sessions)('publishes %s to the person without exposing it through agent tools', (id) => {
    const spec = getActionSpec(id);
    expect(resolveActionSurfaceAvailability({ actionId: id, surface: 'ui' }).available).toBe(true);
    for (const surface of ['agent', 'mcp'] as const) {
      expect(isActionDiscoverableOnToolSurface(spec, surface)).toBe(false);
    }
  });

  it.each([ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1, ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1])(
    'keeps scoped credentials out of %s while a person can reach it from the CLI',
    (id) => {
      const spec = getActionSpec(id);
      expect(resolveCredentialActionAdmissionV1({
        spec, authority: 'account_automation', hasExternalCredential: true, grant: null, surface: 'mcp',
      })).toEqual({ ok: false, errorCode: 'present_user_required' });
      expect(resolveCredentialActionAdmissionV1({
        spec, authority: 'present_user', grant: null, surface: 'cli',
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
});
