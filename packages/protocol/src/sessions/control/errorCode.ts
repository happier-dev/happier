import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

export const SessionControlErrorCodeSchema = lazyZodSchema(() => z.enum([
  'not_authenticated',
  'server_unreachable',
  'session_not_found',
  'not_found',
  'session_id_ambiguous',
  'session_active',
  'execution_run_not_found',
  'execution_run_action_not_supported',
  'execution_run_invalid_action_input',
  'execution_run_stream_not_found',
  'execution_run_not_allowed',
  'subagent_write_forbidden',
  'subagent_not_found',
  'subagent_parent_session_required',
  'subagent_capacity_exceeded',
  'subagent_watch_capacity_exceeded',
  'subagent_session_scope_forbidden',
  'conflict',
  'timeout',
  'invalid_arguments',
  'unsupported',
  'unknown_error',
  'already_exists',
]));
export type SessionControlErrorCode = z.infer<typeof SessionControlErrorCodeSchema>;
