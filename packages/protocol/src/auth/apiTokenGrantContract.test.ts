import { describe, expect, it } from 'vitest';
import { AccountApiTokensCreateActionInputV1Schema } from './accountApiTokens.js';
import { PrivateLabelStoredV1Schema } from '../crypto/privateLabelV1.js';
import { API_TOKEN_SOCKET_EVENT_ACTIONS, resolveSocketRpcSessionAuthorization, SESSION_RPC_METHODS } from '../rpc/index.js';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema, ApiTokenSessionSpawnAdmissionV1Schema, StoredApiTokenGrantV1Schema, evaluateApiTokenGrantV1, isApiTokenGrantWithinV1, materializeApiTokenApprovalProfileGrantV1, projectApiTokenSessionSpawnAdmissionV1, resolveApiTokenSessionCapabilityCeilingV1 } from './apiTokenGrant.js';
import { buildBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import { ExternalActionApiTokenServerPrincipalV1Schema, ExternalActionCredentialScopeDiagnosticV1Schema, ExternalActionExecutionAuthorizationBindingV1Schema } from '../actions/externalActionApi.js';
import { getActionSpec } from '../actions/actionSpecs.js';
import { actionSpecToActionDefinitionV1 } from '../actions/actionCatalog.js';

describe('a credential whose saved profile stopped it', () => {
  const bound = { ...API_TOKEN_FULL_GRANT_V1, approve: true,
    approvalProfile: { profileId: 'profile-1', profileRevision: { headerVersion: 1, bodyVersion: 1 } } };
  const applied = StoredApiTokenGrantV1Schema.parse(bound);
  const stopped = [
    [{ ...bound, actions: { families: [], ids: [] }, approvalProfileUpdating: true }, 'credential_grant_updating'],
    [{ ...bound, approvalProfileUnavailable: 'deleted' }, 'credential_grant_unavailable'],
    [{ ...bound, approvalProfileUnavailable: 'shared' }, 'credential_grant_unavailable'],
  ] as const;

  it('keeps the rules it still has while the changed ones are on the way', () => {
    const waiting = StoredApiTokenGrantV1Schema.parse({ ...bound, approvalProfileUpdating: true });
    expect(evaluateApiTokenGrantV1({ grant: waiting, actionId: 'session.list' })).toEqual({ ok: true });
    expect(resolveApiTokenSessionCapabilityCeilingV1(waiting)).toEqual(resolveApiTokenSessionCapabilityCeilingV1(applied));
  });

  it.each(stopped)('refuses every Action, Session right and child: %o', (value, reason) => {
    const grant = StoredApiTokenGrantV1Schema.parse(value);
    expect(evaluateApiTokenGrantV1({ grant: applied, actionId: 'session.list' })).toEqual({ ok: true });
    expect(evaluateApiTokenGrantV1({ grant, actionId: 'session.list' })).toEqual({ ok: false, reason });
    expect(resolveApiTokenSessionCapabilityCeilingV1(applied).has('submitAgentInput')).toBe(true);
    expect([...resolveApiTokenSessionCapabilityCeilingV1(grant)]).toEqual([]);
    expect(isApiTokenGrantWithinV1(applied, applied)).toBe(true);
    expect(isApiTokenGrantWithinV1(applied, grant)).toBe(false);
  });

  it('is stored only for a named profile, in one state at a time, and ends with a new binding', () => {
    const accepts = (value: unknown) => StoredApiTokenGrantV1Schema.safeParse(value).success;
    expect(accepts({ ...API_TOKEN_FULL_GRANT_V1, approvalProfileUnavailable: 'deleted' })).toBe(false);
    expect(accepts({ ...API_TOKEN_FULL_GRANT_V1, approvalProfile: { profileId: 'builtin:read_only' }, approvalProfileUnavailable: 'deleted' })).toBe(false);
    expect(accepts({ ...bound, approvalProfileUpdating: true, approvalProfileUnavailable: 'shared' })).toBe(false);
    expect(accepts(API_TOKEN_FULL_GRANT_V1)).toBe(true);
    const next = { id: 'profile-2', revision: { headerVersion: 3, bodyVersion: 4 }, profile: { id: 'profile-2', name: 'Next' } };
    for (const [value] of stopped) {
      expect(materializeApiTokenApprovalProfileGrantV1(StoredApiTokenGrantV1Schema.parse(value), next))
        .toEqual({ ...bound, approvalProfile: { profileId: 'profile-2', profileRevision: next.revision } });
    }
  });
});

describe('scoped credential public ingress', () => {
  it('retains authored Agent omission without widening an exact create grant', () => {
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'acme.agent', localId: 'allowed' } };
    const authored = { executionTarget: { serverId: 'home', machineId: 'machine' },
      directory: { kind: 'managed' as const }, organizationPlacement: { folderId: null, tagIds: [] } };
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const admission = projectApiTokenSessionSpawnAdmissionV1(authored);
    expect(admission).not.toHaveProperty('agentTarget');
    expect(evaluateApiTokenGrantV1({ grant: API_TOKEN_FULL_GRANT_V1, actionId: 'session.spawn_new', target,
      spawnInput: admission, sessionSpawnInputKind: 'canonical_admission' })).toEqual({ ok: true });
    const grant = ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, create: {
      machineId: 'machine', agentTargetKey: buildBackendTargetKeyV2(agentTarget), directory: 'managed', placement: authored.organizationPlacement,
    } });
    const check = (spawnInput: unknown) => evaluateApiTokenGrantV1({ grant, actionId: 'session.spawn_new', target,
      spawnInput, sessionSpawnInputKind: 'canonical_admission' });
    expect(check(admission)).toEqual({ ok: false, reason: 'create_not_granted' });
    expect(check(projectApiTokenSessionSpawnAdmissionV1({ ...authored, agentTarget }))).toEqual({ ok: true });
    expect(check(projectApiTokenSessionSpawnAdmissionV1({ ...authored,
      agentTarget: { ...agentTarget, identity: { ...agentTarget.identity, localId: 'outside-grant' } } })))
      .toEqual({ ok: false, reason: 'create_not_granted' });
  });

  it('keeps every other Session admission field strict when the Agent is omitted', () => {
    const authored = { executionTarget: { serverId: 'home', machineId: 'machine' }, directory: { kind: 'managed' as const } };
    expect(() => projectApiTokenSessionSpawnAdmissionV1({ ...authored, unexpected: true })).toThrow();
    expect(() => projectApiTokenSessionSpawnAdmissionV1({ directory: authored.directory })).toThrow();
    expect(ApiTokenSessionSpawnAdmissionV1Schema.safeParse({ ...authored, unexpected: true }).success).toBe(false);
    expect(ApiTokenSessionSpawnAdmissionV1Schema.safeParse({ directory: authored.directory }).success).toBe(false);
  });

  it('retains closed Environment authority through token creation, stored reads and relay discovery', () => {
    const grant = { ...API_TOKEN_FULL_GRANT_V1,
      actions: { families: [], ids: ['deployments.deploy', 'action.operations.get'] },
      targets: { sessions: [], machines: [], environments: ['staging'] },
    };
    const input = AccountApiTokensCreateActionInputV1Schema.parse({
      tokenId: '11111111-1111-4111-8111-111111111111', label: PrivateLabelStoredV1Schema.parse({ content: { t: 'plain', v: 'CI' }, recipients: [] }), grant,
    });
    const tokenAction = getActionSpec('account.apiTokens.create');
    expect(tokenAction.inputSchema.parse(input)).toEqual(input);
    expect(JSON.stringify(actionSpecToActionDefinitionV1(tokenAction).inputSchema)).toContain('"environments"');
    expect(StoredApiTokenGrantV1Schema.parse(JSON.parse(JSON.stringify(input.grant)))).toEqual(grant);
    const principal = { accountId: 'account', principalId: 'account', credentialId: input.tokenId,
      authority: 'account_automation', grant: input.grant };
    expect(ExternalActionApiTokenServerPrincipalV1Schema.parse(principal).grant).toEqual(grant);
    for (const schema of [ApiTokenGrantV1Schema, StoredApiTokenGrantV1Schema]) {
      for (const targets of [
        { ...grant.targets, environments: ['staging', 'staging'] },
        { ...grant.targets, environments: [''] },
        { ...grant.targets, environments: null },
        { ...grant.targets, environments: { ids: ['staging'] } },
        { ...grant.targets, otherEnvironments: ['production'] },
        { sessions: [], machines: [], environments: [] },
      ]) expect(schema.safeParse({ ...grant, targets }).success).toBe(false);
    }
    const historical = StoredApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
      targets: { sessions: [], machines: ['controller'] } });
    expect(evaluateApiTokenGrantV1({ grant: historical, actionId: 'deployments.deploy',
      environmentId: 'staging', target: { kind: 'machine', machineId: 'controller' } }).ok).toBe(false);
  });
  it('binds exact Environment routing metadata only to CI deploy and own-operation reads', () => {
    const binding = { accountId: 'account', principalId: 'account', credentialId: 'token',
      grant: API_TOKEN_FULL_GRANT_V1, serverIdentityId: 'srv_home', machineId: 'controller',
      custodianAccountId: 'account', installationId: 'installed', actionId: 'deployments.deploy',
      requestId: 'deploy', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'controller' }, environmentId: 'staging' };
    expect(ExternalActionExecutionAuthorizationBindingV1Schema.parse(binding)).toEqual(binding);
    expect(ExternalActionExecutionAuthorizationBindingV1Schema.parse({ ...binding, actionId: 'action.operations.get' }).environmentId)
      .toBe('staging');
    for (const environmentId of [null, '', { id: 'staging' }]) {
      expect(ExternalActionExecutionAuthorizationBindingV1Schema.safeParse({ ...binding, environmentId }).success).toBe(false);
    }
    expect(ExternalActionExecutionAuthorizationBindingV1Schema.safeParse({ ...binding, actionId: 'session.message.send' }).success).toBe(false);
    expect(ExternalActionExecutionAuthorizationBindingV1Schema.safeParse({ ...binding, target: { kind: 'session', sessionId: 's1' } }).success).toBe(false);
    expect(ExternalActionCredentialScopeDiagnosticV1Schema.parse({ admissionStage: 'execution_authorization',
      grantReason: 'environment_not_granted' }).grantReason).toBe('environment_not_granted');
  });
  it('preserves exact Automation authority through persisted reads and rejects unknown restrictions', () => {
    const input = AccountApiTokensCreateActionInputV1Schema.parse({
      tokenId: '11111111-1111-4111-8111-111111111111', label: PrivateLabelStoredV1Schema.parse({ content: { t: 'plain', v: 'Brief' }, recipients: [] }),
      grant: { ...API_TOKEN_FULL_GRANT_V1, automationIds: ['brief'] },
    });
    expect(StoredApiTokenGrantV1Schema.parse(JSON.parse(JSON.stringify(input.grant)))).toEqual(input.grant);
    for (const schema of [ApiTokenGrantV1Schema, StoredApiTokenGrantV1Schema]) {
      expect(schema.safeParse({ ...input.grant, otherAutomationRestriction: ['other'] }).success).toBe(false);
      expect(schema.safeParse({ ...input.grant, automationIds: { ids: ['brief'] } }).success).toBe(false);
    }
    expect(StoredApiTokenGrantV1Schema.parse(API_TOKEN_FULL_GRANT_V1)).toEqual(API_TOKEN_FULL_GRANT_V1);
  });
  it('accepts a strict creation grant while refusing unknown grant authority', () => {
    const input = {
      tokenId: '11111111-1111-4111-8111-111111111111', label: PrivateLabelStoredV1Schema.parse({ content: { t: 'plain', v: 'Leads' }, recipients: [] }),
      grant: { v: 1, actions: { families: ['messaging'], ids: [] }, targets: { sessions: ['s1'], machines: [] }, approve: false, origins: [], models: null, permissionModes: null, create: null },
    };
    expect(AccountApiTokensCreateActionInputV1Schema.safeParse(input).success).toBe(true);
    expect(AccountApiTokensCreateActionInputV1Schema.safeParse({ ...input, grant: { ...input.grant, presentUser: true } }).success).toBe(false);
  });
  it('requires submitAgentInput and the declared current-turn Action for abort', () => {
    expect(resolveSocketRpcSessionAuthorization('s1:abort')).toMatchObject({ authority: 'submitAgentInput', actionId: 'session.turn.cancel' });
  });
  it.each(['session.turn.cancel', 'session.compact'])('projects the %s capability without granting Send or stopping the process', actionId => {
    const grant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] } };
    expect(resolveApiTokenSessionCapabilityCeilingV1(grant).has('submitAgentInput')).toBe(true);
    expect(evaluateApiTokenGrantV1({ grant, actionId }).ok).toBe(true);
    expect(evaluateApiTokenGrantV1({ grant, actionId: 'session.message.send' }).ok).toBe(false);
    expect(evaluateApiTokenGrantV1({ grant, actionId: 'session.stop' }).ok).toBe(false);
  });
  it('declares token Actions on the same closed RPC and event authorization owners', () => {
    const rows = [
      [SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND, 'session.message.send'],
      [SESSION_RPC_METHODS.SESSION_MODEL_TRANSITION, 'session.model.set'],
      ['permission', 'session.permission.respond'],
      ['session.permission.respond', 'session.permission.respond'],
      ['session.user_action.answer', 'session.user_action.answer'],
      ['transcript.page', 'transcript.page'],
      ['transcript.readAfter', 'transcript.readAfter'],
      ['transcript.follow', 'session.transcript.get'],
      [SESSION_RPC_METHODS.SESSION_WORK_STATE_GET, 'session.work_state.get'],
    ];
    for (const [method, actionId] of rows) expect(resolveSocketRpcSessionAuthorization(`s1:${method}`)?.actionId).toBe(actionId);
    expect(resolveSocketRpcSessionAuthorization(`s1:${SESSION_RPC_METHODS.SESSION_GOAL_SET}`)?.actionId).toBeUndefined();
    expect(API_TOKEN_SOCKET_EVENT_ACTIONS).toEqual({ message: 'session.message.send' });
  });
  it('distinguishes a grant disabled for its API surface from the same Action over MCP', () => {
    const actionId = 'artifact.list';
    const grant = ApiTokenGrantV1Schema.parse({
      ...API_TOKEN_FULL_GRANT_V1,
      actions: { families: [], ids: [actionId] },
      actionPolicy: { [actionId]: { disabledSurfaces: ['api'] } },
    });

    expect(evaluateApiTokenGrantV1({ grant, actionId, surface: 'api' })).toMatchObject({
      ok: false, reason: 'action_not_granted',
    });
    expect(evaluateApiTokenGrantV1({ grant, actionId, surface: 'mcp' })).toEqual({ ok: true });
  });

});
