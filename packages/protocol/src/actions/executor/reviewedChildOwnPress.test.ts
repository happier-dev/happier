import { describe, expect, it } from 'vitest';
import { ActionsSettingsV1Schema } from '../actionSettings.js';
import type { ExternalActionExecutionAuthorizationV1 } from '../externalActionApi.js';
import { DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1,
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
