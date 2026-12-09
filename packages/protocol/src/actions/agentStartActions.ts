import type { ExternalActionRequestEnvelope } from './externalActionApi.js';
import { findActionSpec } from './actionSpecs.js';
import type { ActionExecutorContext, ActionMachineRuntimeDemandV1 } from './executor/types.js';

/** Native Starts have their own admission; other drives use the Action runtime declaration. */
const AGENT_START_ACTIONS_V1 = {
  'session.spawn_new': { kind: 'spawn_new' },
  'review.start': { kind: 'review' },
  'execution.run.start': { kind: 'execution_run', source: 'execution_run', intent: undefined },
  'subagents.plan.start': { kind: 'execution_run', source: 'subagents_plan', intent: 'plan' },
  'subagents.delegate.start': { kind: 'execution_run', source: 'subagents_delegate', intent: 'delegate' },
  'voice_agent.start': { kind: 'execution_run', source: 'voice_agent', intent: 'voice_agent' },
} as const;

type AgentStartActionV1 = typeof AGENT_START_ACTIONS_V1[keyof typeof AGENT_START_ACTIONS_V1];

export function readAgentStartActionV1(actionId: string): AgentStartActionV1 | undefined {
  return Object.hasOwn(AGENT_START_ACTIONS_V1, actionId)
    ? AGENT_START_ACTIONS_V1[actionId as keyof typeof AGENT_START_ACTIONS_V1] : undefined;
}

/** Hydrate Agent policy for Actions that can demand a Machine, before resolving their input. */
export function hasAgentMachineDriveActionV1(actionId: string): boolean {
  return !isAgentStartActionV1(actionId) && findActionSpec(actionId)?.machineRuntimeDemandForInput !== undefined;
}

export function readAgentMachineDriveActionV1(actionId: string, input: unknown,
  context: ActionExecutorContext): ActionMachineRuntimeDemandV1 | null {
  return isAgentStartActionV1(actionId) ? null
    : findActionSpec(actionId)?.machineRuntimeDemandForInput?.(input, context) ?? null;
}

export function isAgentStartActionV1(actionId: string): boolean {
  return readAgentStartActionV1(actionId) !== undefined;
}

/**
 * Every Action that declares a Machine drive is a drive for reach, whatever its envelope version or input:
 * an operand cannot opt out (a `session.open` without Resume intent still resumes an inactive Session).
 * A readable v1 operand only narrows the target to the exact Session or Machine it names.
 */
export function readExternalActionMachineReachTargetV1(
  actionId: string,
  envelope: ExternalActionRequestEnvelope,
  fallback?: { kind: 'machine'; machineId: string },
): Readonly<{ kind: 'machine'; machineId: string } | { kind: 'session'; sessionId: string } | { kind: 'unresolved' }> | null {
  const target = envelope.target ?? fallback;
  if (isAgentStartActionV1(actionId)) return target ?? { kind: 'unresolved' };
  if (!hasAgentMachineDriveActionV1(actionId)) return null;
  const demand = envelope.v === 2 ? null : readAgentMachineDriveActionV1(actionId, envelope.input, {
    ...(target ? { externalActionTarget: target } : {}),
    ...(target?.kind === 'session' ? { defaultSessionId: target.sessionId } : {}),
  });
  return demand?.target.kind === 'machine' || demand?.target.kind === 'session' ? demand.target : target ?? { kind: 'unresolved' };
}
