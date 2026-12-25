import type { AgentStartupFailureCode } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

/** The Agent won't start until the person changes a setting or does something on the computer; their text says what. */
const PERSON_MUST_ACT_START_REFUSALS: readonly string[] = [
  'agent_tool_list_unsupported', 'acp_permission_intent_unsupported', 'role_policy_unenforceable',
  'cursor_workspace_trust_required', 'gemini_workspace_trust_required',
] satisfies readonly AgentStartupFailureCode[];

export function isPersonMustActStartRefusal(code: string): boolean {
  return PERSON_MUST_ACT_START_REFUSALS.includes(code);
}
