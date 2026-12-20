import { BackendTargetRefV2InputSchema, resolveBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { AgentStartContextV1 } from '@happier-dev/protocol/account/settings/admitAgentStartV1';
import { actionStartTargetUnavailableV1, resolveRunStartModelAndConfig } from '@happier-dev/protocol/actions/executor/agentStartAdmission';
import { resolveRoleSelectionV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { roleEngineModelFieldsV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { ProviderBoundModelRefSchema } from '@happier-dev/protocol/providers/selection/v1';
import { TeamCredentialProviderModelSelectionV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { parseAgentPermissionIntentV1Alias } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { ExecutionRunRpcHandlerContext } from '@/rpc/handlers/executionRuns/registerExecutionRunRpcHandlers';
import { readAccountStartRoleSources } from '@/session/roles/roleSources';

/** Detached host starts use their admitted requester, without inventing a Session or Workflow caller. */
export function createMachineExecutionRunAgentStartContextResolver(input: Readonly<{
  machineId?: string;
  cwd: string;
}>): NonNullable<ExecutionRunRpcHandlerContext['resolveAgentStartContext']> {
  return async (context, _options, startInput) => {
    const requester = readRequesterAccountActionContext(context.callerInputAuthorization ?? context.externalActionExecutionAuthorization);
    const operation = requester?.savedSecretOperationContext ?? context.requesterSessionBootstrap?.savedSecretOperationContext;
    const serverUrl = requester?.serverHttpBaseUrl ?? context.requesterSessionBootstrap?.serverHttpBaseUrl;
    const snapshot = operation?.readSnapshot();
    if (!operation || !serverUrl || !snapshot?.scopeKey || !startInput) return null;
    const scopeKey = snapshot.scopeKey;
    const refuse = (reason: Parameters<typeof actionStartTargetUnavailableV1>[2]) =>
      actionStartTargetUnavailableV1(context, 'agent_start_context', reason);
    if (!input.machineId) return refuse('caller_machine_unavailable');
    const target = BackendTargetRefV2InputSchema.safeParse(startInput.backendTarget);
    if (!target.success) return refuse('caller_agent_unavailable');
    const roleId = startInput.roleId;
    if (typeof roleId !== 'string') return null;
    const ceiling = parseAgentPermissionIntentV1Alias(context.authority === 'present_user' ? 'yolo' : context.callerPermissionMode ?? 'default');
    if (!ceiling) return refuse('caller_permission_unavailable');
    const machineId = input.machineId;
    const sources = await readAccountStartRoleSources({ roleId, credentials: operation.credentials, scopeKey,
      rawSettings: snapshot.rawSettings, operationContext: operation, serverUrl, signal: context.signal });
    if (!sources.ok) return refuse(sources.reason);
    const team = TeamCredentialProviderModelSelectionV1Schema.safeParse(startInput.teamCredentialModel);
    const model = ProviderBoundModelRefSchema.safeParse(startInput.modelSelection);
    const runOptions = resolveRunStartModelAndConfig(startInput);
    const selected = resolveRoleSelectionV1({ roleId, ...sources,
      defaultEngine: { agentTargetKey: resolveBackendTargetKeyV2(target.data),
        ...roleEngineModelFieldsV1(team.success ? { ...team.data, source: 'team_resource' } : model.success ? model.data : undefined),
        ...(!team.success && !model.success && runOptions.ok && runOptions.options.modelId ? { modelId: runOptions.options.modelId } : {}),
      } });
    return { caller: { kind: 'host' }, ...(context.authority === 'present_user' ? { initiator: 'user' } : {}),
      baseline: { machineId, directory: typeof startInput.cwd === 'string' ? startInput.cwd : input.cwd },
      roles: selected.ok ? { [roleId]: selected.selection } : {}, ledSubtreeSessionIds: [], callerPermissionCeiling: ceiling,
      workDepthLimit: snapshot.settings.workDepthLimit, allowLists: snapshot.settings.sessionAgentStartAllowListsV1 } satisfies AgentStartContextV1;
  };
}
