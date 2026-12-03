/** One declaration identifies native Starts and existing-Session Machine drives for Agent policy. */
const AGENT_START_ACTIONS_V1 = {
  'session.spawn_new': { kind: 'spawn_new' },
  'review.start': { kind: 'review' },
  'execution.run.start': { kind: 'execution_run', source: 'execution_run', intent: undefined },
  'subagents.plan.start': { kind: 'execution_run', source: 'subagents_plan', intent: 'plan' },
  'subagents.delegate.start': { kind: 'execution_run', source: 'subagents_delegate', intent: 'delegate' },
  'voice_agent.start': { kind: 'execution_run', source: 'voice_agent', intent: 'voice_agent' },
  'session.message.send': { kind: 'machine_drive', target: 'session' },
  'session.handoff': { kind: 'machine_drive', target: 'machine' },
} as const;

type AgentWorkActionV1 = typeof AGENT_START_ACTIONS_V1[keyof typeof AGENT_START_ACTIONS_V1];
type AgentStartActionV1 = Exclude<AgentWorkActionV1, { kind: 'machine_drive' }>;

function readAgentWorkActionV1(actionId: string): AgentWorkActionV1 | undefined {
  return Object.hasOwn(AGENT_START_ACTIONS_V1, actionId)
    ? AGENT_START_ACTIONS_V1[actionId as keyof typeof AGENT_START_ACTIONS_V1] : undefined;
}

export function readAgentStartActionV1(actionId: string): AgentStartActionV1 | undefined {
  const action = readAgentWorkActionV1(actionId);
  return action?.kind === 'machine_drive' ? undefined : action;
}

export function readAgentMachineDriveActionV1(actionId: string): 'session' | 'machine' | undefined {
  const action = readAgentWorkActionV1(actionId);
  return action?.kind === 'machine_drive' ? action.target : undefined;
}

export function isAgentStartActionV1(actionId: string): boolean {
  return readAgentStartActionV1(actionId) !== undefined;
}
