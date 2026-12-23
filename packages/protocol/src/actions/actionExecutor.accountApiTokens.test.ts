import { ActionsSettingsV1Schema } from './actionSettings.js';
import { describe, expect, it, vi } from 'vitest';

import type { ActionId } from './actionIds.js';
import { createActionExecutor } from './actionExecutor.js';
import { getActionSpec } from './actionSpecs.js';
import type { ActionExecutorDeps } from './executor/types.js';
import type { AccountApiTokenSummaryV1 } from '../auth/accountApiTokens.js';
import { API_TOKEN_FULL_GRANT_V1 } from '../auth/apiTokenGrant.js';
import { sealPrivateLabelV1, projectPrivateLabelForRecipientV1 } from '../crypto/privateLabelV1.js';

function createDeps(overrides: Partial<ActionExecutorDeps> = {}): ActionExecutorDeps {
  return {
    executionRunStart: vi.fn(async () => ({})),
    executionRunList: vi.fn(async () => ({})),
    executionRunGet: vi.fn(async () => ({})),
    detachedExecutionRunSend: vi.fn(async () => ({})),
    executionRunStop: vi.fn(async () => ({})),
    executionRunAction: vi.fn(async () => ({})),
    executionRunWait: vi.fn(async () => ({})),
    sessionOpen: vi.fn(async () => ({})),
    sessionFork: vi.fn(async () => ({})),
    sessionRollback: vi.fn(async () => ({})),
    sessionSpawnNew: vi.fn(async () => ({})),
    pathsListRecent: vi.fn(async () => ({ items: [] })),
    machinesList: vi.fn(async () => ({ items: [] })),
    serversList: vi.fn(async () => ({ items: [] })),
    reviewEnginesList: vi.fn(async () => ({ items: [] })),
    agentsBackendsList: vi.fn(async () => ({ items: [] })),
    agentsModelsList: vi.fn(async () => ({ items: [] })),
    sessionSendMessage: vi.fn(async () => ({})),
    sessionPermissionRespond: vi.fn(async () => ({})),
    sessionUserActionAnswer: vi.fn(async () => ({})),
    sessionModeSet: vi.fn(async () => ({})),
    sessionModesList: vi.fn(async () => ({ items: [] })),
    sessionTargetPrimarySet: vi.fn(async () => ({})),
    sessionTargetTrackedSet: vi.fn(async () => ({})),
    sessionList: vi.fn(async () => ({})),
    sessionActivityGet: vi.fn(async () => ({})),
    sessionRecentMessagesGet: vi.fn(async () => ({})),
    resetGlobalVoiceAgent: vi.fn(),
    ...overrides,
  };
}

const CREATE_ACTION_ID = 'account.apiTokens.create' as ActionId;
const LIST_ACTION_ID = 'account.apiTokens.list' as ActionId;
const REVOKE_ACTION_ID = 'account.apiTokens.revoke' as ActionId;
const REVOKE_ALL_ACTION_ID = 'account.apiTokens.revokeAll' as ActionId;

const encryptionAccess = {
  v: 1,
  serverIdentityId: 'srv_home_alpha',
  contentPublicKey: 'A'.repeat(43) + '=',
  wrappedContentPrivateKey: 'B'.repeat(96),
} as const;

const storedLabel = sealPrivateLabelV1({ mode: 'plain',
  binding: { entity: 'account_api_token', field: 'label', id: 'dd03e74b-4aae-4a0a-81ee-1c23ddc4525d' }, value: 'CI deploy' });

const token = {
  tokenId: 'dd03e74b-4aae-4a0a-81ee-1c23ddc4525d',
  label: projectPrivateLabelForRecipientV1({ stored: storedLabel, recipientAccountId: 'account-1' }),
  displayPrefix: 'hap_v1_dd03e74b',
  createdAt: '2026-08-22T12:00:00.000Z',
  lastUsedAt: null,
  expiresAt: '2026-11-20T12:00:00.000Z',
  hasEncryptionAccess: false,
  hasUnattendedTeamAccess: false,
  grant: API_TOKEN_FULL_GRANT_V1,
  parentTokenId: null,
  activeChildCount: 0,
  embedConfig: null,
} satisfies AccountApiTokenSummaryV1;

describe('createActionExecutor (account.apiTokens)', () => {
  it.each(['agent', 'mcp'] as const)('refuses token creation on the excluded %s surface before approval or issuance', async surface => {
    const effect = vi.fn();
    const approvalsCreate = vi.fn();
    const executor = createActionExecutor(createDeps({ accountApiTokensCreateAction: effect, approvalsCreate }));
    for (const externalActionCredential of [undefined, {
      accountId: 'account-1', principalId: 'account-1', credentialId: token.tokenId, grant: API_TOKEN_FULL_GRANT_V1,
    }]) {
      expect(await executor.execute('account.apiTokens.create', { tokenId: token.tokenId, label: storedLabel }, {
        surface, authority: 'account_automation', actionCaller: { kind: 'host' }, externalActionCredential,
      })).toMatchObject(externalActionCredential
        ? { ok: false, errorCode: 'present_user_required' }
        : { ok: false, errorCode: 'action_disabled', details: { reason: 'unsupported_surface', surface } });
    }
    expect(effect).not.toHaveBeenCalled();
    expect(approvalsCreate).not.toHaveBeenCalled();
  });

  it('refuses encryption-bearing creation on an excluded agent surface before an approval or effect', async () => {
    const effect = vi.fn();
    const approvalsCreate = vi.fn();
    const executor = createActionExecutor(createDeps({ accountApiTokensCreateAction: effect, approvalsCreate }));
    expect(await executor.execute('account.apiTokens.create', {
      tokenId: token.tokenId, label: storedLabel, encryption: { access: encryptionAccess },
    }, { surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' } }))
      .toMatchObject({ ok: false, errorCode: 'action_disabled', details: { reason: 'unsupported_surface', surface: 'agent' } });
    expect(effect).not.toHaveBeenCalled();
    expect(approvalsCreate).not.toHaveBeenCalled();
  });
  it('dispatches API-token lifecycle work with no caller-selected Account and reveals a newly minted secret exactly in create output', async () => {
    const accountApiTokensCreateAction = vi.fn(async () => ({
      token: `hap_v1_${token.tokenId}_${'A'.repeat(43)}`,
      apiToken: token,
    }));
    const accountApiTokensListAction = vi.fn(async () => ({ tokens: [token] }));
    // Home revokes one of the Account's own tokens by its id.
    const homeDomainAction = vi.fn(async () => ({ revoked: true }));
    const accountApiTokensRevokeAllAction = vi.fn(async () => ({ revokedCount: 1 }));
    const observeActionExecution = vi.fn();
    const deps = Object.assign(createDeps({
      // The plugin hook transport is the boundary; canonical Action execution stays real.
      interceptActionExecution: async ({ input }) => ({ status: 'continue', input }),

      presentUserActionConfirmation: async () => true,
      observeActionExecution,
    }), {
      accountApiTokensCreateAction,
      accountApiTokensListAction,
      homeDomainAction,
      accountApiTokensRevokeAllAction,
    });
    const executor = createActionExecutor(deps);
    const context = {
      surface: 'ui' as const,
      authority: 'present_user' as const,
      actionCaller: { kind: 'host' as const },
    };

    await expect(executor.execute(
      CREATE_ACTION_ID,
      { tokenId: token.tokenId, label: storedLabel, expiresAt: token.expiresAt },
      context,
    )).resolves.toEqual({
      ok: true,
      result: {
        token: `hap_v1_${token.tokenId}_${'A'.repeat(43)}`,
        apiToken: token,
      },
    });
    expect(observeActionExecution).toHaveBeenLastCalledWith(expect.objectContaining({
      result: { ok: true, result: { apiToken: token } },
    }));
    expect(accountApiTokensCreateAction).toHaveBeenCalledWith({
      input: { tokenId: token.tokenId, label: storedLabel, expiresAt: token.expiresAt },
      context: expect.objectContaining(context),
    });

    await expect(executor.execute(LIST_ACTION_ID, {}, context)).resolves.toEqual({
      ok: true,
      result: { tokens: [token] },
    });
    await expect(executor.execute(REVOKE_ACTION_ID, { tokenId: token.tokenId }, context)).resolves.toEqual({
      ok: true,
      result: { revoked: true },
    });
    expect(homeDomainAction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      actionId: REVOKE_ACTION_ID, input: { tokenId: token.tokenId } }));
    await expect(executor.execute(REVOKE_ALL_ACTION_ID, {}, context)).resolves.toEqual({
      ok: true,
      result: { revokedCount: 1 },
    });

    await expect(executor.execute(
      CREATE_ACTION_ID,
      { tokenId: token.tokenId, label: storedLabel, accountId: 'caller-selected-account' },
      context,
    )).resolves.toMatchObject({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
      details: { issues: [{ code: 'unrecognized_keys', path: [] }] },
    });
    expect(accountApiTokensCreateAction).toHaveBeenCalledTimes(1);
  });

  it.each([
    { tokenId: token.tokenId, label: storedLabel },
    { tokenId: token.tokenId, label: storedLabel, encryption: { access: encryptionAccess } },
  ])('refuses a token that asks for another token before approval or issuance', async (actionInput) => {
    const observeActionExecution = vi.fn();
    const accountApiTokensCreateAction = vi.fn(async () => ({
      token: `hap_v1_${token.tokenId}_${'A'.repeat(43)}`,
      apiToken: token,
    }));
    const approvalsCreate = vi.fn();
    const executor = createActionExecutor(createDeps({
      accountApiTokensCreateAction,
      interceptActionExecution: async ({ input }) => ({ status: 'continue', input }),
      observeActionExecution,
      readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: { [CREATE_ACTION_ID]: { approvalRequiredSurfaces: [context.surface ?? 'ui'] } } }),
      approvalsCreate,
    }));
    await expect(executor.execute(CREATE_ACTION_ID, actionInput, {
      surface: 'api',
      authority: 'account_automation',
      actionCaller: { kind: 'host' },
      serverId: 'srv_home_alpha',
      actionRequestId: 'req_account_api_token_create',
      externalActionCredential: {
        accountId: 'account-1',
        principalId: 'account-1',
        credentialId: 'credential-1',
      },
    })).resolves.toMatchObject({
      ok: false,
      errorCode: 'present_user_required',
    });
    expect(accountApiTokensCreateAction).not.toHaveBeenCalled();
    expect(approvalsCreate).not.toHaveBeenCalled();
    expect(observeActionExecution).toHaveBeenCalledTimes(1);
    expect(observeActionExecution.mock.calls[0]?.[0]).toMatchObject({
      actionId: CREATE_ACTION_ID,
      result: {
        ok: false,
        errorCode: 'present_user_required',
      },
    });
  });

  it('keeps present-user token creation on its invocation and redacts the show-once bearer from observation', async () => {
    const bearer = `hap_v1_${token.tokenId}_${'A'.repeat(43)}`;
    const accountApiTokensCreateAction = vi.fn(async () => ({ token: bearer, apiToken: token }));
    const approvalsCreate = vi.fn();
    const observations: unknown[] = [];
    const executor = createActionExecutor(createDeps({
      accountApiTokensCreateAction,
      readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: { [CREATE_ACTION_ID]: { approvalRequiredSurfaces: [context.surface ?? 'ui'] } } }),
      presentUserActionConfirmation: async () => true,
      approvalsCreate,
      observeActionExecution: async event => { observations.push(event); },
    }));
    await expect(executor.execute(CREATE_ACTION_ID,
      { tokenId: token.tokenId, label: storedLabel, expiresAt: token.expiresAt },
      { surface: 'ui', authority: 'present_user', serverId: 'home-1', runtimeAccountId: 'account-1',
        actionRequestId: 'request-api-token', actionCaller: { kind: 'host' } },
    )).resolves.toEqual({ ok: true, result: { token: bearer, apiToken: token } });
    expect(accountApiTokensCreateAction).toHaveBeenCalledOnce();
    expect(approvalsCreate).not.toHaveBeenCalled();
    expect(observations).toEqual([expect.objectContaining({ result: { ok: true, result: { apiToken: token } } })]);
    expect(JSON.stringify(observations)).not.toContain(bearer);
  });

  it('lets account automation read token summaries but refuses every token-management mutation before its owner runs', async () => {
    const accountApiTokensCreateAction = vi.fn(async () => ({
      token: `hap_v1_${token.tokenId}_${'A'.repeat(43)}`,
      apiToken: token,
    }));
    const accountApiTokensListAction = vi.fn(async () => ({ tokens: [token] }));
    const homeDomainAction = vi.fn(async () => ({ revoked: true }));
    const accountApiTokensRevokeAllAction = vi.fn(async () => ({ revokedCount: 1 }));
    const deps = Object.assign(createDeps(), {
      accountApiTokensCreateAction,
      accountApiTokensListAction,
      homeDomainAction,
      accountApiTokensRevokeAllAction,
    });
    const executor = createActionExecutor(deps);
    const automationContext = {
      surface: 'ui' as const,
      authority: 'account_automation' as const,
      actionCaller: { kind: 'host' as const },
    };

    await expect(executor.execute(LIST_ACTION_ID, {}, automationContext)).resolves.toEqual({
      ok: true,
      result: { tokens: [token] },
    });

    // Token management by automation defaults to Ask; this host offers no approval owner.
    for (const [actionId, input] of [
      [CREATE_ACTION_ID, { tokenId: token.tokenId, label: storedLabel }],
      [REVOKE_ACTION_ID, { tokenId: token.tokenId }],
      [REVOKE_ALL_ACTION_ID, {}],
    ] as const) {
      await expect(executor.execute(actionId, input, automationContext)).resolves.toMatchObject({
        ok: false,
        errorCode: 'approvals_not_supported',
      });
    }

    expect(accountApiTokensCreateAction).not.toHaveBeenCalled();
    expect(accountApiTokensListAction).toHaveBeenCalledExactlyOnceWith({
      input: {},
      context: expect.objectContaining(automationContext),
    });
    expect(homeDomainAction).not.toHaveBeenCalled();
    expect(accountApiTokensRevokeAllAction).not.toHaveBeenCalled();
  });

  it('dispatches encryption-capable creation through the same owner with a client-captured token id and opaque wrapping record only', async () => {
    const accountApiTokensCreateAction = vi.fn(async () => ({
      token: `hap_v1_${token.tokenId}_${'A'.repeat(43)}`,
      apiToken: token,
    }));
    const observeActionExecution = vi.fn();
    const deps = Object.assign(createDeps({
      // The plugin hook transport is the boundary; canonical Action execution stays real.
      interceptActionExecution: async ({ input }) => ({ status: 'continue', input }),
      observeActionExecution,

    }), { accountApiTokensCreateAction });
    const executor = createActionExecutor(deps);
    const context = {
      surface: 'ui' as const,
      authority: 'present_user' as const,
      actionCaller: { kind: 'host' as const },
    };

    await expect(executor.execute(
      CREATE_ACTION_ID,
      { tokenId: token.tokenId, label: storedLabel, expiresAt: token.expiresAt, encryption: { access: encryptionAccess } },
      context,
    )).resolves.toEqual({
      ok: true,
      result: { token: `hap_v1_${token.tokenId}_${'A'.repeat(43)}`, apiToken: token },
    });
    expect(observeActionExecution).toHaveBeenLastCalledWith(expect.objectContaining({
      result: { ok: true, result: { apiToken: token } },
    }));
    expect(accountApiTokensCreateAction).toHaveBeenCalledWith({
      input: { tokenId: token.tokenId, label: storedLabel, expiresAt: token.expiresAt, encryption: { access: encryptionAccess } },
      context: expect.objectContaining(context),
    });

    // The wrapping record is the only material input; no raw key, wrapping
    // secret or caller-selected Account may reach the issuance owner.
    for (const { input, issues } of [
      {
        input: { tokenId: token.tokenId, label: storedLabel, encryption: {} },
        issues: [{ code: 'invalid_type', path: ['encryption', 'access'], expected: 'object' }],
      },
      {
        input: { label: storedLabel, encryption: { access: encryptionAccess } },
        issues: [{ code: 'invalid_type', path: ['tokenId'], expected: 'string' }],
      },
      {
        input: { tokenId: token.tokenId, label: storedLabel, encryption: { access: encryptionAccess }, accountId: 'caller-selected' },
        issues: [{ code: 'unrecognized_keys', path: [] }],
      },
      {
        input: { tokenId: token.tokenId, label: storedLabel, encryption: { access: encryptionAccess }, wrappingSecret: 'C'.repeat(43) },
        issues: [{ code: 'unrecognized_keys', path: [] }],
      },
      {
        input: { tokenId: 'not-a-uuid', label: storedLabel, encryption: { access: encryptionAccess } },
        issues: [{ code: 'invalid_format', path: ['tokenId'] }],
      },
      {
        input: {
          tokenId: token.tokenId,
          label: storedLabel,
          encryption: { access: { ...encryptionAccess, wrappedContentPrivateKey: 'B'.repeat(95) } },
        },
        issues: [
          { code: 'too_small', path: ['encryption', 'access', 'wrappedContentPrivateKey'] },
          { code: 'custom', path: ['encryption', 'access', 'wrappedContentPrivateKey'] },
        ],
      },
    ]) {
      await expect(executor.execute(CREATE_ACTION_ID, input, context)).resolves.toMatchObject({
        ok: false,
        errorCode: 'invalid_parameters',
        error: 'invalid_parameters',
        details: { issues },
      });
    }
    expect(accountApiTokensCreateAction).toHaveBeenCalledTimes(1);
  });

  it('refuses encryption-capable creation for account automation before its issuance owner runs', async () => {
    const accountApiTokensCreateAction = vi.fn(async () => ({
      token: `hap_v1_${token.tokenId}_${'A'.repeat(43)}`,
      apiToken: token,
    }));
    const deps = Object.assign(createDeps(), { accountApiTokensCreateAction });
    const executor = createActionExecutor(deps);

    await expect(executor.execute(
      CREATE_ACTION_ID,
      { tokenId: token.tokenId, label: storedLabel, encryption: { access: encryptionAccess } },
      { surface: 'ui' as const, authority: 'account_automation' as const, actionCaller: { kind: 'host' as const } },
    )).resolves.toMatchObject({ ok: false });
    expect(accountApiTokensCreateAction).not.toHaveBeenCalled();
  });

  it('publishes the token inventory without required approval and rejects bearer material in the list output', async () => {
    const listSpec = getActionSpec(LIST_ACTION_ID);
    expect(listSpec.approval.result).toBe('none');
    expect(listSpec.outputSchema?.safeParse({ tokens: [token] }).success).toBe(true);
    expect(listSpec.outputSchema?.safeParse({ tokens: [{ ...token, token: 'test-bearer-material' }] }).success).toBe(false);

    const accountApiTokensListAction = vi.fn(async () => ({ tokens: [token] }));
    const deps = Object.assign(createDeps(), { accountApiTokensListAction });
    const executor = createActionExecutor(deps);
    const context = {
      surface: 'ui' as const,
      authority: 'present_user' as const,
      actionCaller: { kind: 'host' as const },
    };

    await expect(executor.execute(LIST_ACTION_ID, {}, context)).resolves.toEqual({
      ok: true,
      result: { tokens: [token] },
    });
    expect(accountApiTokensListAction).toHaveBeenLastCalledWith({
      input: {},
      context: expect.objectContaining(context),
    });

    for (const invalid of [{ includeEncryptionAccess: true }, { projectionVersion: 2 }]) {
      await expect(executor.execute(LIST_ACTION_ID, invalid, context)).resolves.toMatchObject({
        ok: false,
        errorCode: 'invalid_parameters',
        error: 'invalid_parameters',
        details: { issues: [{ code: 'unrecognized_keys', path: [] }] },
      });
    }
    expect(accountApiTokensListAction).toHaveBeenCalledTimes(1);
  });
});
