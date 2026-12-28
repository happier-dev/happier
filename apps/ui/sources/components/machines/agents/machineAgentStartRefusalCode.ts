import { GEMINI_ACP_CREDENTIALS_UNAVAILABLE } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/spawnSession';

export type MachineAgentStartRefusalCode =
  | typeof SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING
  | typeof SPAWN_SESSION_ERROR_CODES.AGENT_CLI_NOT_READY
  | typeof SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT
  | typeof GEMINI_ACP_CREDENTIALS_UNAVAILABLE;

export function isMachineAgentStartRefusalCode(code: unknown): code is MachineAgentStartRefusalCode {
  return code === SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING
    || code === SPAWN_SESSION_ERROR_CODES.AGENT_CLI_NOT_READY
    || code === SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT
    || code === GEMINI_ACP_CREDENTIALS_UNAVAILABLE;
}
