import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { LeveledSettingDecisionSourceV1Schema } from '../teams/leveledSettingChoicesV1.js';

/** Closed, content-free availability reasons shared by Action and Workflow starts. */
export const WorkflowTargetUnavailableReasonV1Schema = lazyZodSchema(() => z.enum([
  'machine_check_failed', 'session_unavailable', 'action_unavailable', 'selection_unavailable',
  'agent_probe_failed', 'agent_not_installed', 'platform_unsupported', 'dependency_not_installed',
  'session_creation_unavailable', 'detached_execution_unavailable', 'workspace_unavailable',
  'requester_projection_unavailable', 'agent_start_context_unavailable', 'caller_session_unavailable',
  'caller_run_unavailable', 'caller_witness_invalid', 'caller_depth_unavailable', 'caller_machine_unavailable',
  'caller_workspace_unavailable', 'caller_agent_unavailable', 'caller_permission_unavailable',
  'role_source_incomplete', 'role_overrides_unavailable', 'spawn_policy_invalid',
  'materialization_owner_unavailable', 'run_admission_unavailable', 'target_binding_mismatch',
  'publisher_machine_unavailable', 'requester_runtime_unavailable', 'credentialed_factory_failed',
  'profile_unavailable', 'engine_unavailable', 'team_key_own_start_only',
  'workspace_conflict', 'workflow_in_place_not_available',
]));
/**
 * Refines `profile_unavailable`: a Preset saved by 0.2 that the App hasn't converted yet, so nobody has to choose
 * another one. Content-free, so a Run refused for it can carry it as its own error code.
 */
export const PROFILE_UPGRADE_REQUIRED_V1 = 'profile_upgrade_required';
export const WorkflowTargetUnavailableDiagnosticV1Schema = lazyZodSchema(() => z.strictObject({
  reason: WorkflowTargetUnavailableReasonV1Schema,
  platformReason: z.optional(z.enum(['os', 'arch'])),
  /** The Agent the reason is about. Stored only inside the Run's sealed failure detail. */
  agentId: z.optional(z.string().check(z.minLength(1))),
  /** The setting that couldn't be read, and where it comes from. Stored only inside the Run's sealed failure detail. */
  settingSource: z.optional(LeveledSettingDecisionSourceV1Schema),
  settingId: z.optional(z.string().check(z.minLength(1))),
}));
export type WorkflowTargetUnavailableDiagnosticV1 = z.infer<typeof WorkflowTargetUnavailableDiagnosticV1Schema>;

export type WorkflowTargetUnavailableReasonV1 = z.infer<typeof WorkflowTargetUnavailableReasonV1Schema>;
