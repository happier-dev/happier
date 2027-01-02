import { admitAgentStartV1, type AgentStartContextV1 } from '../../account/settings/admitAgentStartV1.js';
import type { AccountSettings } from '../../account/settings/accountSettings.js';
import { resolveActionApprovalRouting } from '../../actions/actionApprovalPolicy.js';
import { EXECUTION_RUN_START_ACTION_ID_V1 } from '../../actions/actionIds.js';
import { isActionEnabledByActionsSettings } from '../../actions/actionSettings.js';
import { getActionSpec } from '../../actions/actionSpecs.js';
import { executionRunPermissionIntentV1 } from '../../actions/executionRunActionPermissionMode.js';
import { resolveProfiledActionsSettingsV1, type BoundApprovalProfileV1 } from '../../actions/approvalProfiles.js';
import { resolveUiFeatureToggleEnabled } from '../../actions/settings/featurePreferenceMutations.js';
import type { AgentExecutionTargetV1 } from '../../agents/executionTargetV1.js';
import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { SESSION_HELPER_RUN_CHOICE_V1, type SessionHelperAdmissionV1 } from './restrictedSessionStartValuesV1.js';

/** The requester evaluates one same-Session background helper choice before sealing a Restricted birth. */
export async function evaluateRestrictedSessionHelpersV1(input: Readonly<{
  settings: Pick<AccountSettings, 'actionsSettingsV1' | 'experiments' | 'featureToggles'
    | 'sessionAgentSpawnPolicyV1' | 'sessionAgentStartAllowListsV1' | 'workDepthLimit'>;
  machineId: string;
  sessionId: string;
  directory: string;
  leader: AgentExecutionTargetV1;
  permissionMode: AgentStartContextV1['callerPermissionCeiling'];
  starterDepth: number;
  approvalProfileId?: string | null;
  readApprovalProfile(id: string): Promise<BoundApprovalProfileV1>;
  readTargets(): Promise<readonly AgentExecutionTargetV1[]>;
}>): Promise<Readonly<{
  candidates: readonly { target: AgentExecutionTargetV1; backendTargetKey: string; workDepth: number }[];
  sessionHelperAdmissionV1: SessionHelperAdmissionV1;
}> | undefined> {
  const { settings, machineId, sessionId, directory, leader, permissionMode, starterDepth, approvalProfileId } = input;
  const actionId = EXECUTION_RUN_START_ACTION_ID_V1;
  const spec = getActionSpec(actionId);
  const surface = { surface: 'agent' as const };
  const actionsSettings = settings.actionsSettingsV1;
  if (!resolveUiFeatureToggleEnabled(settings, 'execution.runs')
    || !isActionEnabledByActionsSettings(actionId, actionsSettings, surface)) return undefined;
  const approvalProfile = approvalProfileId ? await input.readApprovalProfile(approvalProfileId) : undefined;
  if (approvalProfile?.profile === null) return undefined;
  const caller = { kind: 'session' as const, sessionId, starterDepth, turnDepth: starterDepth };
  const actionContext = { ...surface, authority: 'account_automation' as const, actionCaller: caller,
    approvalProfileId, approvalProfile };
  if (approvalProfile && !isActionEnabledByActionsSettings(actionId,
    resolveProfiledActionsSettingsV1(actionsSettings, approvalProfileId, {
      actionId, boundProfile: approvalProfile, context: actionContext,
    }).settings, { ...surface, actionDefinition: spec })) return undefined;
  if (resolveActionApprovalRouting({
    actionId, spec, settings: actionsSettings, context: actionContext,
    input: { sessionId, ...SESSION_HELPER_RUN_CHOICE_V1 },
    approvalScope: { kind: 'machine', machineId },
  }).required) return undefined;

  const entries = (await input.readTargets()).map(target => ({ target, backendTargetKey: buildBackendTargetKeyV2(target) }));
  const context: AgentStartContextV1 = {
    caller, baseline: { machineId, directory, configuration: { agentTarget: leader, permissionMode } },
    callerPermissionCeiling: permissionMode, ledSubtreeSessionIds: [], roles: {},
    workDepthLimit: settings.workDepthLimit, allowLists: settings.sessionAgentStartAllowListsV1,
    availableAgentTargetKeys: entries.map(entry => entry.backendTargetKey),
  };
  const candidates = entries.flatMap(entry => {
    const { target } = entry;
    const admission = admitAgentStartV1(settings.sessionAgentSpawnPolicyV1, {
      kind: 'execution_run', source: 'execution_run', intent: SESSION_HELPER_RUN_CHOICE_V1.intent, backendTargets: [target],
      facts: { agentTarget: target, permissionMode: executionRunPermissionIntentV1(SESSION_HELPER_RUN_CHOICE_V1.permissionMode) },
    }, context);
    return admission.ok ? [{ ...entry, workDepth: admission.stamped.workDepth }] : [];
  });
  const first = candidates[0];
  return first ? {
    candidates,
    sessionHelperAdmissionV1: { workDepth: first.workDepth, agentTargetKeys: candidates.map(({ backendTargetKey }) => backendTargetKey) },
  } : undefined;
}
