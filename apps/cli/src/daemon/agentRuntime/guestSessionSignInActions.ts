import { ACTION_ID_FAMILIES_V1, AGENT_BACKENDS_LIST_ACTION_ID_V1, SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, SESSION_RUNTIME_REFRESH_ACTION_ID_V1,
  SESSION_STORED_CONVERSATION_READ_ACTION_IDS_V1, SESSION_TOOLS_ACTION_IDS_V1, SESSION_WAKE_ACTION_IDS_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec, type ActionExecutionPlacement } from '@happier-dev/protocol/actions/actionSpecs';
import { hasAgentMachineDriveActionV1 } from '@happier-dev/protocol/actions/agentStartActions';
import { isDeploymentReadActionIdV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { isLedSubtreeSessionLifecycleActionId } from '@happier-dev/protocol/actions/executor/sessionListAccess';
import { resolveMachineRpcRoutePolicy } from '@happier-dev/protocol/machines/peer/mediation/rpc/routePolicyV1';
import { readRetainedSessionActionRpcMethodV1, resolveSocketRpcSessionAuthorization } from '@happier-dev/protocol/rpc/socketSessionAuthorization';

// These keep the refusal Home gives them: grants belong to the computer, wakes and Session tools to the
// Session's own runner, and the last two change the computer's runner or accounts.
const KEEPS_HOME_REFUSAL: ReadonlySet<ActionId> = new Set<ActionId>([
  'session.permission.remote.grants.list', 'session.permission.remote.grants.revoke',
  ...SESSION_WAKE_ACTION_IDS_V1, ...SESSION_TOOLS_ACTION_IDS_V1,
  SESSION_RUNTIME_REFRESH_ACTION_ID_V1, SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1,
]);

// Placed on the reading computer, but they need no admission there: a Session of the guest's is read at Home like the
// other reads, and an Agent sees which Agents it can start in its own Session.
const READS_HERE: ReadonlySet<ActionId> = new Set<ActionId>([...SESSION_STORED_CONVERSATION_READ_ACTION_IDS_V1, AGENT_BACKENDS_LIST_ACTION_ID_V1]);

/**
 * Whether a guest Session's Action runs through Home with the guest's own sign-in. Home signs an Action for
 * another person's computer only when the Action needs that computer's admission. Reads of the guest's
 * Account, and Session Actions that address the guest's Sessions wherever they run, need none. The
 * declaration decides this before anything is sent, so a signature that Home refused never comes back here.
 */
export function runsWithGuestSessionSignIn(actionId: ActionId, executionPlacement: ActionExecutionPlacement): boolean {
  if (READS_HERE.has(actionId)) return true;
  const spec = getActionSpec(actionId);
  // The computer that manages others, or that hosts a deployment, answers for those itself.
  if (executionPlacement === 'account' && spec.sideEffectClass === 'read') {
    return !spec.originalExecution?.machineAdmission && !spec.originalExecution?.nativePurpose
      && !ACTION_ID_FAMILIES_V1.managed_machines.some(id => id === actionId) && !isDeploymentReadActionIdV1(actionId);
  }
  if (executionPlacement !== 'session' || KEEPS_HOME_REFUSAL.has(actionId) || spec.originalExecution?.machineAdmission
    || readRetainedSessionActionRpcMethodV1(actionId)) return false;
  // Starting or replacing work on the computer needs the computer's own admission.
  if (spec.sideEffectClass === 'external' || spec.sideEffectClass === 'danger' && hasAgentMachineDriveActionV1(actionId)) return false;
  if (isLedSubtreeSessionLifecycleActionId(actionId)) return true;
  const method = spec.bindings?.rpcMethod;
  return !method || resolveSocketRpcSessionAuthorization(method) !== null
    && resolveMachineRpcRoutePolicy(method).sharedMachineAccess === 'custodian_only';
}
