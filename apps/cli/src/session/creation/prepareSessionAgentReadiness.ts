import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import type { ActionExecutorDeps, SessionSpawnNewResultV1 } from '@happier-dev/protocol';
import { type ActionApprovalRequestCreatedResult, type ActionExecuteFailure, readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { MachinesAgentsListOutputSchema, buildMachineAgentInventoryKey, resolveMachineAgentAcquireIntentV1, resolveMachineAgentExecutionStateV1, type AgentCloudSupportV1, type MachinesAgentsListOutput } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import type { SessionAgentUpdateNoticeV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { DaemonAgentInstallStartResponseSchema, DaemonAgentInstallReadResponseSchema, type AgentInstallJobConsent } from '@happier-dev/protocol/daemon/agent-install-jobs';
import { SESSION_AGENT_READINESS_CHILDREN_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { QualifiedConnectedAccountPurposeV1 } from '@happier-dev/protocol';
import { logger } from '@/ui/logger';
import { REQUESTER_DEFINITION_CATALOG_WITHHELD_REASON } from '@/session/actions/cliActionDeps/machineInventory';

type SpawnArgs = Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0];
type ReadinessResult = Extract<SessionSpawnNewResultV1, { type: 'error' }> | ActionApprovalRequestCreatedResult | ActionExecuteFailure;

/** One pre-birth decision; acquisition and its completion remain owned by ordinary Actions. */
export async function prepareSessionAgentReadiness(input: Readonly<{
  machineId: string;
  serverId: string;
  agentId: string;
  definitionId?: string;
  requestId?: string;
  consent?: AgentInstallJobConsent;
  sessionSource?: 'cloud';
  cloudCredentialPurpose?: QualifiedConnectedAccountPurposeV1;
  invoke: SpawnArgs['invokeAgentReadinessAction'];
  signal?: AbortSignal;
}>): Promise<Readonly<{ result: ReadinessResult }> | Readonly<{ agentUpdate: SessionAgentUpdateNoticeV1 }> | null> {
  const refusal = (errorCode?: string, reason?: string): Readonly<{ result: ReadinessResult }> => ({ result: { type: 'error',
    code: 'agent_cli_not_ready', agentId: input.agentId, retryable: false,
    ...(errorCode ? { failureCause: readActionFailureCauseV1({ phase: 'session.creation.agent_readiness',
      errorClass: 'Error', errorCode, ...(reason ? { nativeErrorReason: reason } : {}), httpStatus: null }) } : {}),
  } });
  const cancelled = (): Readonly<{ result: ReadinessResult }> => ({ result: { type: 'error', code: 'cancelled', retryable: true } });
  if (input.signal?.aborted) return cancelled();
  // The selected API runtime requires its admitted requester-bound purpose at open.
  if (input.cloudCredentialPurpose) return null;
  const invoke = input.invoke;
  if (!invoke) return refusal();
  const children = SESSION_AGENT_READINESS_CHILDREN_V1;
  const selection = { machineId: input.machineId, agentId: input.agentId,
    ...(input.definitionId === undefined ? {} : { definitionId: input.definitionId }) };
  const cloud = input.sessionSource === 'cloud';
  const selectionKey = buildMachineAgentInventoryKey(selection);
  const readSelectedAgent = (inventory: MachinesAgentsListOutput) =>
    inventory.items.find(item => buildMachineAgentInventoryKey(item) === selectionKey);
  const readCloudRefusal = (support: AgentCloudSupportV1 | undefined) => support === 'supported' ? null
    : refusal(support);
  const refreshInventory = () => invoke(children.inventory.action, {
    ...selection, serverId: input.serverId, refresh: true, ...(cloud ? { sessionSource: 'cloud' } : {}),
  });
  const inventory = await refreshInventory();
  if (input.signal?.aborted) return cancelled();
  // Failure to obtain facts is an Action failure, not evidence about the CLI.
  if (!inventory.ok) return { result: inventory };
  const facts = MachinesAgentsListOutputSchema.safeParse(inventory.result);
  if (!facts.success) return refusal();
  const agent = readSelectedAgent(facts.data);
  if (!agent) {
    if (cloud) return refusal();
    // An unregistered probe says nothing about the executable, nor does a foreign
    // requester's own definition, which the inventory withholds by contract. The
    // ordinary native launch resolver still decides whether a runnable CLI exists.
    const unavailable = facts.data.unavailable?.find(item => buildMachineAgentInventoryKey(item) === selectionKey);
    const requesterDefinitionWithheld = input.definitionId !== undefined
      && facts.data.definitionCatalog?.reason === REQUESTER_DEFINITION_CATALOG_WITHHELD_REASON;
    return requesterDefinitionWithheld
      || unavailable?.reason === 'probe_failed' && unavailable.errorCode === 'unknown-capability'
      ? null : refusal();
  }
  const intent = resolveMachineAgentAcquireIntentV1(agent);
  // Executable prerequisites are independent of the selected credential, which
  // remains owned by native launch. An optional update cannot revoke this executable.
  const runnable = resolveMachineAgentExecutionStateV1({ ...agent, authenticationRequired: false }) === 'ready';
  // Skip the optional update: even starting or reading its job can delay birth.
  if (runnable) {
    const cloudRefusal = cloud ? readCloudRefusal(agent.cloudSupport) : null;
    if (cloudRefusal) return cloudRefusal;
    return intent ? { agentUpdate: { agentId: input.agentId, status: 'pending',
      ...(input.requestId ? { requestId: input.requestId } : {}) } } : null;
  }
  if (!intent) return refusal();
  const acquired = await invoke(children.acquire.action, { ...selection, intent,
    ...(input.consent === undefined ? {} : { consent: input.consent }) });
  if (input.signal?.aborted) return cancelled();
  if (!acquired.ok) return { result: acquired };
  const deferred = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(acquired.result);
  if (deferred.success) return { result: deferred.data };
  const started = DaemonAgentInstallStartResponseSchema.safeParse(acquired.result);
  if (!started.success) return refusal();
  if (!started.data.ok) {
    const { errorCode } = started.data;
    const reason = 'reason' in started.data ? started.data.reason : undefined;
    logger.warn('[SESSION START] The computer started no install of the missing Agent',
      { machineId: input.machineId, agentId: input.agentId, errorCode, reason });
    return refusal(errorCode, reason);
  }
  const observed = await invoke(children.status.action, {
    machineId: input.machineId, jobId: started.data.jobId, waitForTerminal: true,
  });
  if (input.signal?.aborted) return cancelled();
  if (!observed.ok) return { result: observed };
  const terminal = DaemonAgentInstallReadResponseSchema.safeParse(observed.result);
  if (!terminal.success || !terminal.data.ok || !terminal.data.done) return refusal();
  const { outcome } = terminal.data;
  if (outcome?.kind !== 'succeeded') return refusal(outcome?.code);
  if (!cloud) return null;

  // The acquired executable is new. Qualify it through the same inventory owner before launch.
  const installed = await refreshInventory();
  if (input.signal?.aborted) return cancelled();
  if (!installed.ok) return { result: installed };
  const installedFacts = MachinesAgentsListOutputSchema.safeParse(installed.result);
  return readCloudRefusal(installedFacts.success ? readSelectedAgent(installedFacts.data)?.cloudSupport : undefined);
}
