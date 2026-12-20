import { expect, it } from 'vitest';
import { createActionExecutor, invokeHostReviewedChildV1 } from './actionExecutor.js';
import { ACTION_INVOKE_ACTION_ID_V1 } from './actionIds.js';
import { TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1 } from './actionIdsDatabaseV1.js';
import { ExternalActionExecutionAuthorizationV1Schema } from './externalActionApi.js';
import type { ActionExecutorContext } from './executor/types.js';
import { createDeploymentApprovalScopeResolverV1 } from '../deployments/deploymentApprovalScopeV1.js';
import { projectDeploymentReadAdmissionV1 } from '../deployments/deploymentReadAdmissionV1.js';
import { DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1 } from '../deployments/deploymentActionIdsV1.js';
import { parseQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';

it('uses the admitted receipt scope when mounted Compare reads signed deployment history', async () => {
  const action = parseQualifiedPluginActionId(TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1)!;
  const address = { serverId: 'home', environmentId: 'measured-app' };
  const parent = { actionId: ACTION_INVOKE_ACTION_ID_V1, input: { action, input: address } };
  const target = { kind: 'machine', machineId: 'collector' } as const;
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-proof', binding: {
    serverIdentityId: 'home', requestId: 'compare', accountId: 'requester', custodianAccountId: 'installed-owner',
    authentication: { kind: 'account', tokenEpoch: 0 }, actionId: parent.actionId,
    machineId: target.machineId, installationId: 'installation', requestEnvelopeDigest: 'A'.repeat(43), target,
    deploymentReadAdmission: projectDeploymentReadAdmissionV1(parent.actionId, parent.input),
  } });
  const context: ActionExecutorContext = { surface: 'plugin', callerSurface: 'ui', authority: 'present_user', serverId: address.serverId,
    runtimeAccountId: 'requester', externalActionExecutionAuthorization: authorization, externalActionTarget: target,
    actionCaller: { kind: 'plugin', pluginId: action.pluginId, contributionLocalId: action.localId,
      sourceCustody: { kind: 'development', registeredRootId: 'telemetry-fixture' } },
  };
  const effects: string[] = [];
  const refusal = { ok: false as const, error: 'action_forbidden' };
  const executor = createActionExecutor({
    // These are the Home transport boundaries. The scope resolver and executor both stay real.
    resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(async effect => {
      effects.push(effect);
      return { ...refusal, errorCode: refusal.error };
    }),
    deploymentAction: async (effect, input) => {
      effects.push(effect);
      return 'environmentId' in input && input.environmentId === address.environmentId
        ? { ok: true, items: [], nextCursor: null } : { ...refusal, errorCode: refusal.error };
    },
  });
  const read = (environmentId: string, reviewed: boolean) => {
    const child = { action: DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1, role: 'actions.execute',
      input: { ...address, environmentId, state: 'succeeded', orderBy: 'settledAt' } } as const;
    return invokeHostReviewedChildV1({ parent, context, child, reviewAdmitted: reviewed,
      execute: (input, childContext, id) => executor.execute(id, input, childContext) });
  };
  const legit = await read(address.environmentId, true);
  expect(legit).toMatchObject({ ok: true, result: { ok: true, items: [], nextCursor: null } });
  expect(effects.splice(0)).toEqual([DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1]);
  expect(await read('other-environment', true)).toMatchObject({ ok: false, errorCode: refusal.error });
  expect(await read(address.environmentId, false)).toMatchObject({ ok: false, errorCode: refusal.error });
  expect(effects).toEqual([DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1, 'deployments.environments.get']);
});
