import { PROJECT_ENVIRONMENT_BINDING_UNAVAILABLE } from '../actions/projectSetupConsentFailure.js';
import { INSTALLATION_KEY_REFUSAL_CODES_V1 } from '../sessions/creation/installationKeyRefusalCodesV1.js';
import { AGENT_START_REFUSAL_CODES_V1 } from '../account/settings/agentStartRefusalCodesV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const AUTOMATION_EVENT_WATCHER_NOT_CURRENT = 'event_watcher_not_current';
export const AUTOMATION_EVENT_WATCHER_NOT_OWNED = 'event_watcher_not_owned';
export const WORKFLOW_STEP_PREPARATION_FAILED = 'workflow_step_preparation_failed';
export const WORKFLOW_NOT_SET_UP = 'workflow_not_set_up';
export const WORKFLOW_TESTS_FAILED = 'workflow_tests_failed';
export const WORKFLOW_BROWSER_CHECK_NOT_MET = 'browser_check_not_met';

const SUITE_DATABASE_NOT_SET_UP_CODES_V1 = [
  'deployment_data_suite_database_unsupported', 'deployment_data_schema_only_unavailable',
] as const;

const TEST_INBOX_NOT_SET_UP_CODES_V1 = [
  'test_inbox_service_missing', 'test_inbox_service_unavailable', 'test_inbox_invalid_pattern',
] as const;

export function isWorkflowNotSetUpCodeV1(code: string | null | undefined): boolean {
  return code === WORKFLOW_NOT_SET_UP
    || code === 'browser_adapter_unavailable' || code === 'browser_runtime_provisioning_failed'
    || code === 'browser_request_unanswered' || code === 'browser_request_rules_unsupported'
    || code === PROJECT_ENVIRONMENT_BINDING_UNAVAILABLE || code === 'profile_policy_denied' || code === 'approval_requester_unavailable'
    || TEST_INBOX_NOT_SET_UP_CODES_V1.some(inboxCode => inboxCode === code)
    || SUITE_DATABASE_NOT_SET_UP_CODES_V1.some(databaseCode => databaseCode === code);
}
import { WORKFLOW_PR_HEAD_UNAVAILABLE_V1, PROJECT_FILES_CLONE_SOURCE_UNAVAILABLE } from './workflowCopyV1.js';
export { WORKFLOW_PR_HEAD_UNAVAILABLE_V1, PROJECT_FILES_CLONE_SOURCE_UNAVAILABLE } from './workflowCopyV1.js';
export const WORKFLOW_PRESET_MANAGED_BY_OTHER_MEMBER = 'placement_preset_managed_by_other_member';

export const WORKFLOW_OPERATION_ERROR_CODES_WITHOUT_DETAILS_V1 = [
  AUTOMATION_EVENT_WATCHER_NOT_CURRENT,
  AUTOMATION_EVENT_WATCHER_NOT_OWNED,
  WORKFLOW_STEP_PREPARATION_FAILED,
  WORKFLOW_NOT_SET_UP,
  'browser_request_unanswered', 'browser_request_rules_unsupported',
  ...TEST_INBOX_NOT_SET_UP_CODES_V1,
  PROJECT_ENVIRONMENT_BINDING_UNAVAILABLE,
  WORKFLOW_TESTS_FAILED,
  WORKFLOW_BROWSER_CHECK_NOT_MET,
  WORKFLOW_PR_HEAD_UNAVAILABLE_V1,
  'not_authenticated',
  'admission_unavailable', 'invalid_token', 'broker_operation_unavailable',
  'run_not_found', 'visible_team_not_granted',
  'approval_required', 'approval_stale', 'workflow_requester_confirmation_required', 'present_user_required',
  'missing_reference', 'invalid_reference_scope',
  'workflow_input_too_large', 'workflow_outcome_unresolved',
  'workflow_interaction_capacity_exceeded',
  'continuation_unavailable',
  'review_reviewer_retry_unavailable',
  'workflow_seed_cut_invalid',
  'workflow_workspace_restore_unavailable', 'workflow_workspace_restore_failed',
  // Home's arm refusals on an unattended trigger save: renew the arm, or bring its controller online.
  'automation_rearm_required', 'automation_controller_online_required', 'terms_acceptance_required',
  // The Broker has not confirmed that it stopped a Workflow, is not the one this Account allowed, or did not take what was asked.
  'automation_not_turned_off', 'automation_broker_changed', 'automation_broker_unavailable',
  // Only the App on a phone or tablet signs for the Broker; a browser can't.
  'automation_installed_app_required',
  // This Home has no Broker at all, so it can start no cloud computer for an encrypted Workflow.
  'automation_broker_not_set_up',
  // Another Team member's computer creates the Preset's computers, and it starts no Workflow for this Account by itself.
  WORKFLOW_PRESET_MANAGED_BY_OTHER_MEMBER,
  // The new computer could not reach the Home.
  'home_not_guest_reachable',
  // The Home has no fixed sign-in address for the new computer.
  'home_sign_in_address_missing',
  // The Account has not let its Home hold encrypted Workflows, or that setting could not be read.
  'automation_hosted_escrow_not_enabled', 'automation_hosted_escrow_unavailable',
  // This Home has no storage sealing keyring, so it cannot hold encrypted Workflows for anyone.
  'automation_hosted_escrow_not_supported',
  // The preset's setup names saved secrets, and a computer made for a held Workflow has no key to open them.
  'placement_cannot_open_setup_secrets',
  // Its setup installs an app, which is a deployment with records at the Home.
  'placement_cannot_install_setup_apps',
  // This Home has no capacity set for scheduled database queries.
  'hosted_sql_concurrency_unavailable',
  'custody_pending', 'requester_custody_unavailable', 'computer_owner_encryption_disabled',
  'access_denied',
  PROJECT_FILES_CLONE_SOURCE_UNAVAILABLE,
  'github_webhook_home_unreachable',
  'mcp_webhook_home_unreachable',
  'mcp_webhook_subscription_forbidden',
  'mcp_webhook_setup_failed',
  'history_not_readable', 'encryption_setup_required', 'waiting_for_keys', 'storage_unavailable',
  'native_goal_owner', 'session_already_started', 'pull_request_link_required',
] as const;

export const WORKFLOW_OPERATION_ERROR_CODES_V1 = [
  ...INSTALLATION_KEY_REFUSAL_CODES_V1,
  'recipient_key_unavailable',
  'recipient_changed',
  'source_unavailable',
  'requester_account_material_unavailable',
  ...WORKFLOW_OPERATION_ERROR_CODES_WITHOUT_DETAILS_V1,
  ...AGENT_START_REFUSAL_CODES_V1,
  'invalid_input', 'ineligible_state', 'currentness_conflict', 'workflow_http_error', 'feature_disabled',
  'workflow_conversation_unavailable', 'workflow_wait_self_dependency',
  'content_unavailable', 'legacy_conversion_unsupported', 'role_policy_unenforceable', 'review_fix_requires_workspace_writes',
  'placement_requires_session_machine',
  'placement_cannot_read_private_session_preset', 'placement_cannot_use_provider',
  'placement_cannot_create_deployment_environment', 'placement_requires_own_computer',
] as const;
export const WorkflowOperationErrorCodeV1Schema = lazyZodSchema(() => z.enum(WORKFLOW_OPERATION_ERROR_CODES_V1));
export type WorkflowOperationErrorCodeV1 = z.infer<typeof WorkflowOperationErrorCodeV1Schema>;
