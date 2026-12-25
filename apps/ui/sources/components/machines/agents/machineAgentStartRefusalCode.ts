import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/spawnSession';

export type MachineAgentStartRefusalCode =
  | typeof SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING
  | typeof SPAWN_SESSION_ERROR_CODES.AGENT_CLI_NOT_READY
  | typeof SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT;

export function isMachineAgentStartRefusalCode(code: unknown): code is MachineAgentStartRefusalCode {
  return code === SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING
    || code === SPAWN_SESSION_ERROR_CODES.AGENT_CLI_NOT_READY
    || code === SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT;
}
