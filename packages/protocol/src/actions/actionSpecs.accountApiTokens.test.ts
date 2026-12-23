import { describe, expect, it } from 'vitest';

import {
  ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
  ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
  ACCOUNT_API_TOKENS_REVOKE_ALL_HTTP_PATH_V1,
  ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1,
} from '../auth/accountApiTokens.js';
import type { ActionId } from './actionIds.js';
import { doesExternalActionConsumeRequesterAccountContentV1, findActionSpec, getActionSpec, PublicActionIdSchema, SignedRootActionIdSchema } from './actionSpecs.js';
import { describeApprovalActionFields } from './actionApprovalPresentation.js';
import { API_TOKEN_FULL_GRANT_V1 } from '../auth/apiTokenGrant.js';
import { resolveActionSurfaceAvailability } from './actionSurfaceAvailability.js';
import { isHomeClearInputActionSpecV1 } from './homeDomainActionFamily.js';

const operations = [
  ['account.apiTokens.create', 'present_user', ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1],
  ['account.apiTokens.list', 'account_automation', ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1],
  ['account.apiTokens.update', 'present_user', '/v1/auth/api-tokens/update'],
  ['account.apiTokens.revoke', 'present_user', ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1],
  ['account.apiTokens.revokeAll', 'present_user', ACCOUNT_API_TOKENS_REVOKE_ALL_HTTP_PATH_V1],
] as const;

describe('Account API-token Action admission', () => {
  it('routes root revoke by id to Home with its existing approval requirement', () => {
    const spec = getActionSpec('account.apiTokens.revoke');

    expect(isHomeClearInputActionSpecV1(spec)).toBe(true);
    expect(spec.approval).toMatchObject({ result: 'required' });
  });

  it('admits signed token lifecycle requests and keeps token listing off the public API', () => {
    for (const [id] of operations) {
      expect(SignedRootActionIdSchema.safeParse(id).success, id).toBe(true);
      expect(PublicActionIdSchema.safeParse(id).success, id).toBe(id !== 'account.apiTokens.list');
    }
    for (const id of ['account.password.enroll', 'account.password.change', 'account.password.remove',
      'account.email.change.request']) {
      expect(SignedRootActionIdSchema.safeParse(id).success, id).toBe(false);
    }
  });

  it.each([
    ['account.apiTokens.approvalProfile.bind', 'account_api_tokens_approval_profile_bind', 'bind', 'retry'],
    ['account.apiTokens.approvalProfile.retry', 'account_api_tokens_approval_profile_retry', 'retry', 'bind'],
  ] as const)('exposes %s for signed profile management with a default approval', (id, mcpToolName, kind, otherKind) => {
    const spec = findActionSpec(id);
    expect(spec).toBeDefined();
    if (!spec) return;
    const input = {
      tokenId: 'dd03e74b-4aae-4a0a-81ee-1c23ddc4525d',
      profileId: '69cdf3d6-9c8e-47a5-902a-211876f3638b',
    };
    expect(spec.inputSchema.parse(input)).toEqual(input);
    expect(doesExternalActionConsumeRequesterAccountContentV1({ actionId: id, input })).toBe(true);
    expect(spec.inputSchema.safeParse({ ...input, grant: API_TOKEN_FULL_GRANT_V1 }).success).toBe(false);
    const body = { tokenId: input.tokenId, profileUpdate: {
      kind, binding: { profileId: input.profileId, profileRevision: { headerVersion: 1, bodyVersion: 1 } }, actions: null,
    } };
    const wire = spec.serverTransport?.inputSchema;
    expect(wire?.safeParse(body).success).toBe(true);
    expect(wire?.safeParse({ ...body, profileUpdate: { ...body.profileUpdate, kind: otherKind } }).success).toBe(false);
    expect(wire?.safeParse({ ...body, grant: API_TOKEN_FULL_GRANT_V1 }).success).toBe(false);
    expect(getActionSpec('account.apiTokens.update').serverTransport?.inputSchema?.safeParse(body).success).toBe(false);
    expect(spec).toMatchObject({
      executionPlacement: 'account',
      requiredAuthority: 'present_user',
      permissionChanging: true,
      bindings: { mcpToolName },
      surfaces: { ui: true, cli: true, mcp: true, api: true, plugin: true },
      approval: { result: 'required' },
    });
  });

  it('discloses the exact grant, expiry, encryption and unattended access in the creation review', () => {
    const actionArgs = getActionSpec('account.apiTokens.create').inputSchema.parse({
      tokenId: 'dd03e74b-4aae-4a0a-81ee-1c23ddc4525d', label: { content: { t: 'plain', v: 'Wilson trigger' }, recipients: [] },
      expiresAt: '2026-11-20T12:00:00.000Z', authorizeUnattendedTeamAccess: false,
      grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { ids: ['workflow.trigger.run_now'], families: [] },
        automationIds: ['16cce218-b735-46cd-a68a-303c84743527'] },
    });
    const presentation = describeApprovalActionFields({ actionId: 'account.apiTokens.create', actionArgs });
    expect(presentation.unrepresentable).toBeNull();
    expect(presentation.rows).toContainEqual(expect.objectContaining({ path: 'grant', value: JSON.stringify(actionArgs.grant) }));
    expect(presentation.rows).toContainEqual(expect.objectContaining({ path: 'expiresAt', value: actionArgs.expiresAt }));
    expect(presentation.rows).toContainEqual(expect.objectContaining({ path: 'authorizeUnattendedTeamAccess' }));
  });
  it('keeps lifecycle requests on the Account transport with their declared surfaces', () => {
    for (const [id, authority, path] of operations) {
      const spec = getActionSpec(id as ActionId);
      expect(spec.requiredAuthority).toBe(authority);
      expect(spec.executionPlacement).toBe('account');
      expect(spec.serverTransport).toMatchObject({ method: 'POST', path });

      for (const surface of ['ui', 'cli'] as const) {
        expect(resolveActionSurfaceAvailability({ actionId: id, surface }).available).toBe(true);
      }
      for (const surface of ['agent', 'mcp', 'voice', 'rpc', 'api', 'plugin'] as const) {
        // The owner excludes creation from Agent/MCP: its new bearer stays in
        // the human UI. Other requests retain ordinary approval admission.
        expect(resolveActionSurfaceAvailability({ actionId: id, surface }).available, `${id} on ${surface}`)
          .toBe(surface === 'plugin' || (surface === 'api' && id !== 'account.apiTokens.list')
            || (id !== 'account.apiTokens.create' && (surface === 'agent' || surface === 'mcp')));
      }
    }
  });
});
