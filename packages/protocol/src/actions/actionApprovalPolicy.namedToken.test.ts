import { describe, expect, it } from 'vitest';

import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '../auth/apiTokenGrant.js';
import { ExternalActionExecutionAuthorizationV1Schema } from './externalActionApi.js';
import { getActionSpec } from './actionSpecs.js';
import { normalizeActionsSettingsV1 } from './actionSettings.js';
import { resolveActionApprovalRouting } from './actionApprovalPolicy.js';
import type { ActionId } from './actionIds.js';
import { bindApprovalProfileV1 } from './approvalProfileArtifactV1.js';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, READ_ONLY_APPROVAL_PROFILE_ID } from './approvalProfileIdV1.js';
import { prepareHostReviewedChildPolicyV1 } from './executor/deploymentRoleApproval.js';
import type { ActionExecutorContext } from './executor/types.js';

const noSettings = normalizeActionsSettingsV1({ v: 1, actions: {} });
const naming = (...ids: string[]): ApiTokenGrantV1 => ({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids } });
const call = (grant: ApiTokenGrantV1, patch: Partial<ActionExecutorContext> = {}): ActionExecutorContext => ({
  surface: 'api', authority: 'account_automation', actionCaller: { kind: 'host' },
  externalActionCredential: { accountId: 'person', principalId: 'person', credentialId: 'token', grant }, ...patch,
});
const asks = (actionId: ActionId, context: ActionExecutorContext,
  options: Partial<Parameters<typeof resolveActionApprovalRouting>[0]> = {}) => resolveActionApprovalRouting({
  actionId, spec: getActionSpec(actionId), input: {}, settings: noSettings, context, ...options }).required;

describe('an Action that the person named on a token', () => {
  const actions = ['deployments.rollback', 'deployments.restart', 'deployments.backups.run'] as const satisfies readonly ActionId[];

  it.each(actions)('%s runs without a question, and asks under a full token as before', actionId => {
    expect(asks(actionId, call(API_TOKEN_FULL_GRANT_V1))).toBe(true);
    expect(asks(actionId, call(naming(actionId)))).toBe(false);
    expect(asks(actionId, call(naming(actionId), { surface: 'mcp' }))).toBe(false);
    expect(asks(actionId, call({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: ['deployments'], ids: [] } }))).toBe(false);
    expect(asks(actionId, call(naming('session.list')))).toBe(true);
  });

  it('beats the Account’s own Require, which keeps deciding for a full token', () => {
    const settings = normalizeActionsSettingsV1({ v: 1, actions: {
      'session.message.send': { approvalRequiredSurfaces: ['api'] } } });
    expect(asks('session.message.send', call(naming('session.message.send')), { settings })).toBe(false);
    expect(asks('session.message.send', call(API_TOKEN_FULL_GRANT_V1), { settings })).toBe(true);
  });

  it('keeps the token’s own Ask first and a chosen profile', () => {
    const [actionId] = actions;
    expect(asks(actionId, call({ ...naming(actionId),
      actionPolicy: { [actionId]: { approvalRequiredSurfaces: ['api'] } } }))).toBe(true);
    expect(asks(actionId, call({ ...naming(actionId), approvalProfile: { profileId: 'profile',
      profileRevision: { headerVersion: 1, bodyVersion: 1 } } }))).toBe(true);
    expect(asks(actionId, call({ ...API_TOKEN_FULL_GRANT_V1,
      approvalProfile: { profileId: READ_ONLY_APPROVAL_PROFILE_ID } }))).toBe(true);
  });

  it('keeps an Ask that a Team, another owner or the host requires', () => {
    const [actionId] = actions;
    const context = call(naming(actionId));
    expect(asks(actionId, { ...context, approvalProfileTeamOrGroupDerived: true })).toBe(true);
    expect(asks(actionId, { ...context, approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID })).toBe(true);
    expect(asks(actionId, context, { externalRequesterPolicy: { approvalRequired: true } })).toBe(true);
    expect(asks(actionId, context, { requiredByPolicy: true })).toBe(true);
  });

  it('leaves the question to the settings when the profile that the call names can’t be found', () => {
    const [actionId] = actions;
    const context = call(naming(actionId), { approvalProfileId: 'gone' });
    expect(asks(actionId, context)).toBe(true);
    expect(asks(actionId, { ...context, approvalProfile: bindApprovalProfileV1([], 'gone') })).toBe(true);
    const available = { id: 'mine', v: 1, name: 'Mine', actions: {} } as never;
    expect(asks(actionId, { ...context, approvalProfileId: 'mine', approvalProfile: { profile: available,
      resolution: { status: 'available', requestedId: 'mine' } } })).toBe(false);
  });

  it('keeps the Ask that a database’s owner chose for writes', () => {
    const write = 'plugin:happier.databases/write_rows';
    const asksToWrite = (databaseAgentLevel: 'readWriteAsk' | 'readWriteNoApproval') => asks('action.invoke',
      call(naming(write)), { profileActionId: write, defaultSafety: 'danger', targetApproval: { databaseAgentLevel } });
    expect(asksToWrite('readWriteAsk')).toBe(true);
    expect(asksToWrite('readWriteNoApproval')).toBe(false);
  });

  it('still asks before it approves a pull request or requests changes', () => {
    const submit = 'plugin:happier.scm.github/github/pull-request/pending-review-submit';
    const asksFor = (verdict: string) => asks('action.invoke', call(naming(submit)),
      { profileActionId: submit, defaultConfirmation: true, defaultUiConfirmation: true, input: { reviewId: '7', verdict } });
    expect(asksFor('comment')).toBe(false);
    expect(asksFor('approve')).toBe(true);
    expect(asksFor('requestChanges')).toBe(true);
  });

  it('follows the approval settings on a token whose Actions nobody picked', () => {
    expect(asks('deployments.rollback', call({ ...naming('deployments.rollback'), followsApprovalSettings: true }))).toBe(true);
  });

  it('answers only calls made with the token itself', () => {
    const context = call(naming('deployments.rollback'));
    expect(asks('deployments.rollback', { ...context, surface: 'agent' })).toBe(true);
    expect(asks('deployments.rollback', { ...context, actionCaller: { kind: 'plugin', pluginId: 'other' } as never })).toBe(true);
  });

  it('lets an MCP token change permissions only through the Action it names', () => {
    const actionId = 'session.approval_profile.set';
    const mcp = (grant: ApiTokenGrantV1) => resolveActionApprovalRouting({ actionId, spec: getActionSpec(actionId),
      input: { sessionId: 's', profileId: null }, settings: noSettings, context: call(grant, { surface: 'mcp' }) });
    expect(mcp(API_TOKEN_FULL_GRANT_V1).deciderRequirement).toBe('person');
    expect(mcp(naming(actionId))).toMatchObject({ required: false });
  });

  it('covers the steps the named Action itself runs, and keeps Ask first on such a step', () => {
    const child = { action: 'deployments.bindings.set', role: 'step', input: {} } as never;
    const required = (grant: ApiTokenGrantV1) => prepareHostReviewedChildPolicyV1(child,
      call(grant, { actionsSettings: noSettings }), undefined, false, 'deployments.rollback')?.requiredActionIds;
    expect(required(API_TOKEN_FULL_GRANT_V1)).toEqual(['deployments.bindings.set']);
    expect(required(naming('deployments.rollback'))).toEqual([]);
    expect(required({ ...naming('deployments.rollback'),
      actionPolicy: { 'deployments.bindings.set': { approvalRequiredSurfaces: ['api'] } } })).toEqual(['deployments.bindings.set']);
  });
});

describe('saved choices for plugin children of a token Workflow step', () => {
  it.each([
    { actionId: 'discussion.rename', named: false },
    { actionId: 'machines.metadata.update', named: false },
    { actionId: 'discussion.rename', named: true },
  ] as const)('runs $actionId with Plugins Allowed and the signed Account choice (named: $named)', ({ actionId, named }) => {
    const parentActionId = 'plugin:example.workflow-step/run';
    const grant = named ? naming('workflow.run.start', parentActionId, actionId) : API_TOKEN_FULL_GRANT_V1;
    const externalActionExecutionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1, token: 'signed-root', binding: {
        serverIdentityId: 'home', accountId: 'person', custodianAccountId: 'person', principalId: 'person',
        credentialId: 'token', machineId: 'worker', installationId: 'install', actionId: 'workflow.run.start',
        requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'worker' },
        grant, patSurface: 'api',
      },
    });
    const initiatingCaller = {
      kind: 'workflowRun', runId: 'run', startApprovedByOwner: true, stepSavedByOwner: true,
      authorization: { principal: { kind: 'api', accountId: 'person', principalId: 'person', credentialId: 'token' },
        admittedPermissionCeiling: 'default' },
    } as const;
    const context = call(grant, { surface: 'plugin', externalActionExecutionAuthorization,
      actionCaller: { kind: 'plugin', pluginId: 'example.workflow-step', contributionLocalId: 'run', initiatingCaller } });
    const settings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: ['plugin'] },
      actions: named ? { [actionId]: { approvalRequiredSurfaces: ['api'] } } : {} });
    if (named) expect(asks(actionId, { ...context, surface: 'agent', actionCaller: initiatingCaller }, { settings })).toBe(false);
    expect(asks(actionId, context, { settings })).toBe(false);

    const pluginAsk = normalizeActionsSettingsV1({ v: 1,
      actions: { [actionId]: { approvalRequiredSurfaces: named ? ['api', 'plugin'] : ['plugin'] } } });
    expect(asks(actionId, context, { settings: pluginAsk })).toBe(true);
    if (named) {
      expect(asks(actionId, { ...context, actionCaller: initiatingCaller }, { settings: pluginAsk })).toBe(true);
    }
  });
});

describe('named consent for plugin children of a token Workflow step', () => {
  it.each([
    { label: 'computer setup with apps', actionId: 'machines.setup.apply', input: { targets: [{ appChildren: [{ action: 'app' }] }] } },
    { label: 'pull request approval', actionId: 'action.invoke', profileActionId: 'plugin:happier.scm.github/github/pull-request/pending-review-submit',
      input: { reviewId: '7', verdict: 'approve' } },
    { label: 'pull request changes requested', actionId: 'action.invoke', profileActionId: 'plugin:happier.scm.github/github/pull-request/pending-review-submit',
      input: { reviewId: '7', verdict: 'requestChanges' } },
    { label: 'the Run’s missing profile', actionId: 'discussion.rename', approvalProfileId: 'gone', input: {} },
    { label: 'the inherited Plugins default', actionId: 'machines.metadata.update', inherited: true, input: {} },
  ] as const)('uses the existing named-token rule for $label', (scenario) => {
    const { actionId, input } = scenario;
    const profileActionId = 'profileActionId' in scenario ? scenario.profileActionId : actionId;
    const inherited = 'inherited' in scenario;
    const grant = naming('workflow.run.start', 'plugin:example.workflow-step/run', profileActionId);
    const externalActionExecutionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1, token: 'signed-root', binding: {
        serverIdentityId: 'home', accountId: 'person', custodianAccountId: 'person', principalId: 'person',
        credentialId: 'token', machineId: 'worker', installationId: 'install', actionId: 'workflow.run.start',
        requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'worker' },
        grant, patSurface: 'api',
      },
    });
    const initiatingCaller = {
      kind: 'workflowRun', runId: 'run', startApprovedByOwner: true, stepSavedByOwner: true,
      authorization: { principal: { kind: 'api', accountId: 'person', principalId: 'person', credentialId: 'token' },
        admittedPermissionCeiling: 'default' },
    } as const;
    const context = call(grant, { surface: 'plugin', externalActionExecutionAuthorization,
      actionCaller: inherited ? initiatingCaller : { kind: 'plugin', pluginId: 'example.workflow-step', contributionLocalId: 'run', initiatingCaller },
      ...('approvalProfileId' in scenario ? { approvalProfileId: scenario.approvalProfileId } : {}) });
    const settings = normalizeActionsSettingsV1({ v: 1,
      approvalWaivedSurfaces: inherited ? {} : { [profileActionId]: ['plugin'] },
      actions: { [profileActionId]: { approvalRequiredSurfaces: ['api'] } } });
    expect(asks(actionId, context, { settings, input, profileActionId })).toBe(!inherited);
    if (inherited) {
      expect(asks(actionId, { ...context, externalActionCredential: call(API_TOKEN_FULL_GRANT_V1).externalActionCredential })).toBe(true);
      const pluginAsk = normalizeActionsSettingsV1({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['plugin'] } } });
      expect(asks(actionId, context, { settings: pluginAsk, input })).toBe(true);
    }
  });
});
