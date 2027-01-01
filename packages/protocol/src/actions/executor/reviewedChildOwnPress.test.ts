import { describe, expect, it } from 'vitest';
import { ActionsSettingsV1Schema } from '../actionSettings.js';
import { ExternalActionExecutionAuthorizationV1Schema, type ExternalActionExecutionAuthorizationV1 } from '../externalActionApi.js';
import { ACTION_INVOKE_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '../actionIds.js';
import { API_TOKEN_FULL_GRANT_V1 } from '../../auth/apiTokenGrant.js';
import { formatQualifiedPluginActionId } from '../../plugins/actions/qualifiedActionId.js';
import { DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1,
  DEPLOYMENT_ROLLBACK_ACTION_ID_V1, DEPLOYMENT_ROLLOUT_RECOVERY_CHILD_ROLE_V1, DEPLOYMENT_TELEMETRY_BINDINGS_CHILD_ROLE_V1 } from '../../deployments/deploymentActionIdsV1.js';
import { prepareHostReviewedChildPolicyV1 } from './deploymentRoleApproval.js';
import type { ActionExecutorContext } from './types.js';

const root = DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1;
const bindings = { action: DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, role: DEPLOYMENT_TELEMETRY_BINDINGS_CHILD_ROLE_V1 };

/** The person's press in the App as their computer receives it: signed by Home for the Action they pressed. */
function delivered(input: Readonly<{ custodian?: string; pressed?: string; savedAsk?: string; surface?: 'ui' | 'mcp' }> = {}): ActionExecutorContext {
  return { surface: input.surface ?? 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home', runtimeAccountId: 'alice',
    actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: input.savedAsk
      ? { [input.savedAsk]: { approvalRequiredSurfaces: ['ui'] } } : {} }),
    externalActionExecutionAuthorization: { v: 1, token: 'home-verified', binding: {
      accountId: 'alice', custodianAccountId: input.custodian ?? 'alice', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'home', machineId: 'machine', installationId: 'installation', actionId: input.pressed ?? root, requestId: 'press',
      target: { kind: 'machine', machineId: 'machine' }, accountEncryptionMode: 'plain', admittedMachineRole: 'manage',
      requestEnvelopeDigest: 'A'.repeat(43),
    } } as ExternalActionExecutionAuthorizationV1 };
}

it.each([ACTION_INVOKE_ACTION_ID_V1, 'contributed'] as const)("keeps a Team profile's Agents Ask for %s in a token Workflow deployment step", row => {
    const action = { pluginId: 'happier.deploy-cloudflare', localId: 'domains/add' };
    const actionId = row === 'contributed' ? formatQualifiedPluginActionId(action) : row;
    const child = { action, role: 'domains.add' };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-start', binding: {
            serverIdentityId: 'home', accountId: 'owner', custodianAccountId: 'owner', principalId: 'owner',
            credentialId: 'credential', machineId: 'worker', installationId: 'install', actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
            requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'worker' },
            accountEncryptionMode: 'plain', grant: API_TOKEN_FULL_GRANT_V1,
        } });
    const context: ActionExecutorContext = {
        surface: 'agent', authority: 'account_automation',
        externalActionExecutionAuthorization: authorization,
        externalActionCredential: { accountId: 'owner', principalId: 'owner', credentialId: 'credential', grant: API_TOKEN_FULL_GRANT_V1 },
        actionCaller: { kind: 'workflowRun', runId: 'run', startApprovedByOwner: true, stepSavedByOwner: true,
            authorization: { principal: { kind: 'api', accountId: 'owner', principalId: 'owner', credentialId: 'credential' },
                admittedPermissionCeiling: 'default' } },
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }),
    };
    expect(prepareHostReviewedChildPolicyV1(child, context, undefined, false, DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1)?.requiredActionIds)
        .toEqual([]);
    const profiled: ActionExecutorContext = { ...context, approvalProfileId: 'team', approvalProfileTeamOrGroupDerived: true,
        approvalProfile: { profile: { id: 'team', name: 'Team', actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } },
            resolution: { status: 'available', requestedId: 'team' } },
    };
    expect(prepareHostReviewedChildPolicyV1(child, profiled, undefined, false, DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1)?.requiredActionIds)
        .toEqual([actionId]);
});

describe('the steps of an Action the person pressed in the App', () => {
  it('are answered by that press on their own computer', () => {
    expect(prepareHostReviewedChildPolicyV1(bindings, delivered(), undefined, false, root)?.requiredActionIds).toEqual([]);
  });

  it.each([
    ['the person saved "Ask first" for the step', bindings, delivered({ savedAsk: bindings.action }), root],
    ['the step has a confirmation of its own', { action: DEPLOYMENT_ROLLBACK_ACTION_ID_V1, role: DEPLOYMENT_ROLLOUT_RECOVERY_CHILD_ROLE_V1 },
      delivered({ pressed: DEPLOYMENT_DEPLOY_ACTION_ID_V1 }), DEPLOYMENT_DEPLOY_ACTION_ID_V1],
    ["it is another person's computer", bindings, delivered({ custodian: 'bob' }), root],
    ['the press was for another Action', bindings, delivered({ pressed: 'machines.roles.set' }), root],
    ['a connected assistant called it', bindings, delivered({ surface: 'mcp' }), root],
  ])('still ask when %s', (_reason, child, context, parent = root) => {
    expect(prepareHostReviewedChildPolicyV1(child, context, undefined, false, parent)?.requiredActionIds).toEqual([child.action]);
  });
});
