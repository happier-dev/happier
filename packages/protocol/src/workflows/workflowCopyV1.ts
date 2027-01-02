import { HAPPIER_CLOUD_TERMS_REQUIRED_MESSAGE } from '../auth/hostedTermsCopyV1.js';
import { reviewFixRequiresWorkspaceWritesMessageV1 } from '../reviews/reviewLaunchCopyV1.js';
import {
  COMPUTER_OWNER_ENCRYPTION_DISABLED_MESSAGE,
  installationKeyRefusedMessage,
  PQ_ACCOUNT_FOREIGN_MACHINE,
  PQ_ACCOUNT_FOREIGN_MACHINE_MESSAGE,
} from '../sessions/creation/sessionMachineEncryptionCopyV1.js';
import type { BuiltinWorkflowIdV1 } from './builtins/catalog.js';
import type { WorkflowOperationErrorCodeV1 } from './workflowOperationErrorCodeV1.js';

/** The public catalog origins a Run may disclose on the Home, including for encrypted Accounts. */
export const IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN = 'builtin:improve-through-experiments';

/** Portable names for built-ins started without host-authored display metadata. */
export const BUILTIN_WORKFLOW_TITLES_V1 = Object.freeze({
  'builtin:keep-going': 'Keep going until done',
  [IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN]: 'Improve through Experiments',
  'builtin:review-and-converge': 'Review changes',
  'builtin:plan-with-a-panel': 'Panel',
  'builtin:open-a-pull-request': 'Open a pull request',
  'builtin:fresh-opinions': 'Fresh opinions',
  'builtin:parallel-implementations': 'Parallel implementations',
  'builtin:answer-and-review': 'Answer + review',
  'builtin:debate': 'Debate',
  'builtin:repository-review': 'Repository review',
  'builtin:review-pull-request': 'Review a pull request',
} satisfies Readonly<Record<BuiltinWorkflowIdV1, string>>);

/**
 * Refines `profile_unavailable`: a Preset saved by 0.2 that the App hasn't converted yet, so nobody has to choose
 * another one. Content-free, so a Run refused for it can carry it as its own error code.
 */
export const PROFILE_UPGRADE_REQUIRED_V1 = 'profile_upgrade_required';

export const WORKFLOW_AUTOMATION_REMOVAL_WARNING: string = 'Past runs stay for 30 days or forever according to your history setting, unless your Home has a shorter limit.';
export const WORKFLOW_MAY_STILL_START_REMOVAL_WARNING = `This Home won’t start this workflow after you delete it. The service that would run it can’t be told, because this device can’t open the workflow any more. ${WORKFLOW_AUTOMATION_REMOVAL_WARNING}`;

/** The owner flag comes from the authenticated press recorded at automation Run admission. */
export function canCopyWorkflowProjectFilesForCauseV1(input: Readonly<{
  causeKind?: string | null;
  triggerKind?: string | null;
  invokedByOwner?: boolean | null;
  restricted: boolean;
}>): boolean {
  if (input.causeKind === 'trigger') {
    return input.triggerKind === 'schedule' || (!input.restricted && input.triggerKind === 'pluginEvent');
  }
  return !input.restricted && input.causeKind === 'manual' && input.invokedByOwner === true;
}

export const WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1 = 'project_files_copy_unavailable';
export const WORKFLOW_PROJECT_FILES_COPY_SOURCE_OFFLINE_V1 = 'project_files_copy_source_offline';
export const WORKFLOW_PROJECT_FILES_COPY_SOURCE_UNREADABLE_V1 = 'project_files_copy_source_unreadable';

export const WORKFLOW_PROJECT_FILES_COPY_REFUSALS_V1 = [
  WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1,
  WORKFLOW_PROJECT_FILES_COPY_SOURCE_OFFLINE_V1,
  WORKFLOW_PROJECT_FILES_COPY_SOURCE_UNREADABLE_V1,
  'machines_unreachable',
  'machines_unreachable_no_relay',
] as const;
export type WorkflowProjectFilesCopyRefusalV1 = typeof WORKFLOW_PROJECT_FILES_COPY_REFUSALS_V1[number];

export function isWorkflowProjectFilesCopyRefusalV1(code: string | undefined): code is WorkflowProjectFilesCopyRefusalV1 {
  return WORKFLOW_PROJECT_FILES_COPY_REFUSALS_V1.some(refusal => refusal === code);
}

export const WORKFLOW_PR_HEAD_UNAVAILABLE_V1 = 'pull_request_head_unavailable';
export const PROJECT_FILES_CLONE_SOURCE_UNAVAILABLE = 'project_files_clone_source_unavailable';

export const WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_PROBLEM_COPY_V1 = {
  key: 'workflows.problem.projectFilesCopyUnavailable',
  text: 'This run couldn’t bring the folder with Copy once. If the folder uses Git, choose Git clone. Or choose No folder to run with no files.',
} as const;
export const WORKFLOW_PROJECT_FILES_COPY_SOURCE_OFFLINE_PROBLEM_COPY_V1 = {
  key: 'workflows.problem.projectFilesCopySourceOffline',
  text: 'Copy once couldn’t bring the folder because the source computer is offline. Switch it on before running again.',
} as const;
export const WORKFLOW_PROJECT_FILES_COPY_SOURCE_UNREADABLE_PROBLEM_COPY_V1 = {
  key: 'workflows.problem.projectFilesCopySourceUnreadable',
  text: 'Copy once couldn’t read the source folder. Check that the folder is still there and readable on the source computer before running again.',
} as const;

const workflowProjectFilesCopyProblemCopy = {
  [WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1]: WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_PROBLEM_COPY_V1,
  [WORKFLOW_PROJECT_FILES_COPY_SOURCE_OFFLINE_V1]: WORKFLOW_PROJECT_FILES_COPY_SOURCE_OFFLINE_PROBLEM_COPY_V1,
  [WORKFLOW_PROJECT_FILES_COPY_SOURCE_UNREADABLE_V1]: WORKFLOW_PROJECT_FILES_COPY_SOURCE_UNREADABLE_PROBLEM_COPY_V1,
  machines_unreachable: {
    key: 'workspaceSync.error.machinesUnreachable',
    text: 'These machines can’t reach each other, even through this Home’s relay. Check that no firewall or VPN blocks either one, then try again.',
  },
  machines_unreachable_no_relay: {
    key: 'workspaceSync.error.machinesUnreachableNoRelay',
    text: 'These machines can’t reach each other. Connect both to the same network, or ask the person who runs this Home to allow a relay. Then try again.',
  },
} as const;

export function readWorkflowProjectFilesCopyProblemCopyV1(code: string | undefined) {
  return isWorkflowProjectFilesCopyRefusalV1(code) ? workflowProjectFilesCopyProblemCopy[code] : undefined;
}

// The same closed meaning selects localized app copy and the Action's plain-text explanation.
export const AUTOMATION_ASSIGNMENT_REQUIRED = 'automation_assignment_required';
export const AUTOMATION_ONCE_TIME_IN_PAST = 'automation_once_time_in_past';
export const SESSION_TRIGGER_PROJECT_MISMATCH = 'session_trigger_project_mismatch';

export const WORKFLOW_RESULT_RECIPIENT_ENCRYPTION_REQUIRED_V1 = 'recipient_session_not_encrypted' as const;

const workflowProblemCopy = {
  installationKeyRefused: { key: 'deploymentRecovery.remedy.installation_key_unbound', text: installationKeyRefusedMessage('that computer') },
  approvalWantedBody: { key: 'workflows.run.approvalWantedBody', text: "This Action needs approval before it can continue." },
  authenticationFailed: { key: 'errors.authenticationFailed', text: "Authentication failed. Sign in to the Home again." },
  admission_unavailable: { key: 'session.startFailure.cause.admission_unavailable', text: "The requested work cannot be admitted right now." },
  workspaceUnavailable: { key: 'workflows.problem.workspaceUnavailable', text: 'The selected folder is missing or cannot be accessed on this machine. Choose an accessible folder.' },
  sessionWorkspaceRequired: { key: 'workflows.problem.preExecution.sessionWorkspaceRequired', text: 'This command can only run from a Session with a managed workspace.' },
  subtreeDenied: { key: 'workflows.problem.subtreeDenied', text: "An agent can only start work in its own session or in sessions it leads." },
  roleTargetUnavailable: { key: 'workflows.problem.roleTargetUnavailable', text: "The selected Role is unavailable. Choose an available Role." },
  rolePolicyUnenforceable: { key: 'errors.rolePolicyUnenforceable', text: "This Agent can’t be limited to reading files. Choose another Agent." },
  reviewFixRequiresWorkspaceWrites: { key: 'workflows.problem.reviewFixRequiresWorkspaceWrites', text: reviewFixRequiresWorkspaceWritesMessageV1 },
  roleRunsAsMismatch: { key: 'workflows.problem.roleRunsAsMismatch', text: "This role runs in a way this step cannot use. Choose another role or change how the step runs." },
  policyDeniedField: { key: 'workflows.problem.policyDeniedField', text: "Your agent settings do not allow the requested setting for work an agent starts." },
  permissionExceedsCeiling: { key: 'workflows.problem.permissionExceedsCeiling', text: "This needs more permission than the agent that started it has." },
  workDepthExceeded: { key: 'workflows.problem.workDepthExceeded', text: "This would go deeper than your delegation limit. Do it in this session, or raise the limit in Settings › Subagents › Work depth." },
  definitionExceedsAuthority: { key: 'workflows.problem.definitionExceedsAuthority', text: "An agent can’t save or start a workflow that may do more than the agent itself. Save or start it yourself, or give the agent a wider permission mode." },
  needsRepair: { key: 'workflows.problem.needsRepair', text: "This workflow has settings that need repairing before it can run." },
  targetUnavailable: { key: 'workflows.problem.targetUnavailable', text: "The machine or agent needed here isn’t available right now." },
  githubWebhookHomeUnreachable: { key: 'workflows.problem.githubWebhookHomeUnreachable', text: "GitHub can’t reach this Home. Make the Home reachable, deploy manually, or ask an agent to deploy." },
  mcpWebhookHomeUnreachable: { key: 'workflows.problem.mcpWebhookHomeUnreachable', text: 'This Home needs a public HTTPS address to receive webhooks. Choose polling to receive events while the Machine is online.' },
  mcpWebhookSubscriptionForbidden: { key: 'workflows.problem.mcpWebhookSubscriptionForbidden', text: 'The MCP server refused the webhook subscription. Retry or choose polling.' },
  mcpWebhookSetupFailed: { key: 'workflows.problem.mcpWebhookSetupFailed', text: 'The webhook subscription could not be set up. Retry or choose polling.' },
  notFound: { key: 'workflows.problem.notFound', text: "This run no longer exists." },
  accessDenied: { key: 'workflows.problem.accessDenied', text: "You don’t have access to this." },
  credentialNotCurrent: {
    key: 'workflows.problem.credentialNotCurrent',
    text: 'The API token that started this Run is no longer valid. Stop this Run and start a new one as yourself.',
  },
  chooseVisibleTeam: { key: 'workflows.problem.chooseVisibleTeam', text: "This workflow is shared with a Team. Choose under “Visible to” which Team can see its runs." },
  conflict: { key: 'workflows.problem.conflict', text: "This changed somewhere else. Refresh to see the current version; your local work is kept." },
  inputTooLarge: { key: 'workflows.problem.inputTooLarge', text: "That input is too large to send. Nothing was changed." },
  unresolvedOutcome: { key: 'workflows.problem.unresolvedOutcome', text: "Happier cannot confirm yet that the previous work stopped, so it cannot be replaced." },
  generic: { key: 'workflows.problem.generic', text: "Happier could not finish that workflow request. Your work is unaffected." },
  interactionCapacity: { key: 'workflows.problem.interactionCapacity', text: "This conversation has too much waiting on it to accept more right now." },
  conversationUnavailable: { key: 'workflows.problem.conversationUnavailable', text: "That conversation cannot be continued." },
  workspaceRestore: { key: 'workflows.problem.workspaceRestore', text: "The workspace could not be restored. Nothing was changed." },
  stepPreparation: { key: 'workflows.problem.stepPreparation', text: "Happier couldn’t prepare this step. No input was sent to the agent." },
  waitSelfDependency: { key: 'workflows.problem.waitSelfDependency', text: "This would leave the workflow waiting on the conversation that started it." },
  ineligible: { key: 'workflows.problem.ineligible', text: "This run has moved on, so that is no longer possible." },
  custodyPending: { key: 'workflows.problem.custodyPending', text: "Happier is still waiting for the machine to confirm." },
  requesterCustodyUnavailable: { key: 'workflows.problem.requesterCustodyUnavailable', text: "This computer didn’t have your sign-in, so nothing started. A schedule says what it needs. Work you started yourself, start again." },
  recipientKeyUnavailable: { key: 'workflows.problem.recipientKeyUnavailable', text: "Restore Account encryption on the Machine that runs this Automation, then start a new Run." },
  recipientChanged: { key: 'workflows.problem.recipientChanged', text: "Your recovery key changed after this Run started. Start a new Run from your own device." },
  contentUnavailable: { key: 'workflows.contentUnavailable', text: "The saved Workflow content is unavailable." },
  resultRecipientEncryptionRequired: { key: 'workflows.problem.resultRecipientEncryptionRequired',
    text: 'This result is end-to-end encrypted. Choose one of your own end-to-end encrypted Sessions.' },
  historyBody: { key: 'workflows.readState.historyBody', text: "This run was made by an earlier test version and can’t be opened any more." },
  encryptionBody: { key: 'workflows.readState.encryptionBody', text: "Set up Account encryption before reading this Workflow." },
  keysBody: { key: 'workflows.readState.keysBody', text: "This device is waiting for the keys to open this Workflow." },
  storageBody: { key: 'workflows.readState.storageBody', text: "Happier could not reach Workflow storage." },
  placementRequiresSessionMachine: { key: 'workflows.problem.placementRequiresSessionMachine', text: "Choose the Session’s Machine for steps that read its content." },
  pullRequestHeadUnavailable: { key: 'workflows.problem.pullRequestHeadUnavailable',
    text: 'This event has no recorded pull request head commit. Trigger the workflow again from a pull request lifecycle event.' },
  placementCannotReadPrivateSessionPreset: { key: 'workflows.problem.placementCannotReadPrivateSessionPreset',
    text: 'Choose a Machine that can open the private Session preset used in this Workflow.' },
  placementCannotCreateDeploymentEnvironment: { key: 'workflows.problem.placementCannotCreateDeploymentEnvironment',
    text: 'A new app can only be set up on your own computer. Deploying an existing one works here.' },
  placementRequiresOwnComputer: { key: 'workflows.problem.placementRequiresOwnComputer',
    text: 'This step needs your own computer. Start the Workflow from there.' },
  placementCannotUseProvider: { key: 'workflows.problem.placementCannotUseProvider',
    text: "This step uses a model from a provider that can't be used on this computer. In the provider's settings, turn it on for this computer or for all computers, or choose another model for the step. A gateway can't be used on a computer that is made only for the workflow, because its accounts don't go along." },
  placementCannotOpenSetupSecrets: { key: 'workflows.problem.placementCannotOpenSetupSecrets',
    text: "This preset's setup uses saved secrets. A Machine that starts without your Account's keys can't open them. Remove them from the setup, or choose another Machine." },
  placementCannotInstallSetupApps: { key: 'workflows.problem.placementCannotInstallSetupApps',
    text: "This preset's setup installs an app. A Machine that starts without your Account's keys can't do that yet. Remove the app from the setup, or choose another Machine." },
  sourceUnavailable: { key: 'workflows.problem.sourceUnavailable', text: 'The source for this operation is unavailable.' },
  projectFilesCloneSourceUnavailable: { key: 'workflows.problem.projectFilesCloneSourceUnavailable', text: 'This folder has no repository Happier can clone. Choose another folder, or another way to bring the project files.' },
  changeUnavailable: { key: 'workflows.triggers.legacy.changeUnavailable', text: "This saved Workflow must be converted before it can be changed." },
  nativeGoalOwner: { key: 'workflows.problem.nativeGoalOwner', text: "The agent already keeps going toward goals on its own in this session." },
  sessionAlreadyStarted: { key: 'workflows.problem.sessionAlreadyStarted', text: "This session has already started. Session-start triggers can only be added when a session is created." },
  botPaused: { key: 'workflows.problem.botPaused', text: 'This Bot is paused. Resume it in its session before starting new work.' },
  presentUserRequired: { key: 'askSomebody.needsPerson.action', text: "Review and approve this Action in the Happier app." },
  triggerStrangerChoiceRequired: { key: 'workflows.problem.triggerStrangerChoiceRequired',
    text: "Visitors' text can reach the Agent, so the person chooses how this trigger runs. Ask them. With defaultApprovalProfileId \"builtin:external_restricted\" it asks before it changes something; with null it runs by itself, which needs the person's approval." },
  eventDeclarationNotCurrent: {
    key: 'workflows.problem.eventDeclarationNotCurrent',
    text: 'The plugin declaration for this Event has changed. Update Happier and the plugin on the watcher Machine, then choose the Event again.',
  },
  triggerPlacementMismatch: {
    key: 'workflows.problem.triggerPlacementMismatch',
    text: 'This Workflow already has triggers with a different placement. Choose the same placement, or change the existing triggers first.',
  },
  automationAssignmentRequired: {
    key: 'workflows.problem.automationAssignmentRequired',
    text: 'This schedule has no computer assigned, so choose a computer for the schedule before turning it on.',
  },
  automationOnceTimeInPast: {
    key: 'sessionsList.reminders.futureTimeRequired',
    text: 'Choose a time in the future.',
  },
  armRenewalRequired: { key: 'workflows.triggers.custody.refusals.rearmRequired', text: "This workflow’s unattended access is out of date. Save the trigger again to renew it." },
  armControllerOnlineRequired: { key: 'workflows.triggers.custody.refusals.controllerOnlineRequired', text: "The computer that runs this workflow must be online to set up unattended runs. Open Happier on it, then save again." },
  notTurnedOff: { key: 'workflows.triggers.custody.refusals.notTurnedOff', text: "Your change wasn’t saved. This Home no longer starts this workflow, but the service that would run it hasn’t confirmed yet that it’s off. Try again." },
  installedAppRequired: { key: 'workflows.triggers.custody.refusals.installedAppRequired', text: "Only the Happier app on your phone or computer can renew this workflow’s unattended access. Open this trigger there and save it again." },
  brokerChanged: { key: 'workflows.triggers.custody.refusals.brokerChanged', text: "This Home now uses a different key to run encrypted workflows, so your permission was turned off and nothing was sent. If the person who runs this Home changed it, allow it again." },
  brokerNotSetUp: { key: 'workflows.triggers.custody.refusals.brokerNotSetUp', text: "This Home isn’t set up to start a cloud computer for this workflow, so nothing was saved. Choose one of your own computers, or ask the person who runs this Home." },
  brokerUnavailable: { key: 'workflows.triggers.custody.refusals.brokerUnavailable', text: "The service that starts this cloud computer didn’t confirm the workflow, so nothing was saved. Try again. If it happens again, the person who runs this Home may need to update that service." },
  presetManagedByOtherMember: { key: 'workflows.triggers.custody.refusals.presetManagedByOtherMember', text: "Another member’s computer creates the computers for this preset, so it can’t start workflows for you. Make your own in Where, or choose another computer." },
  homeSignInAddressMissing: { key: 'managedMachines.creation.homeSignInAddressAdministrator', text: "Ask this Home’s administrator to set a public address under Administration > Reach." },
  homeNotGuestReachable: { key: 'managedMachines.creation.homeNotGuestReachable', text: "The new machine can’t reach this Home. Check the Home address, DNS, network routes, and firewall access from the new machine, then try again." },
  hostedEscrowNotEnabled: { key: 'workflows.triggers.custody.refusals.hostedEscrowNotEnabled', text: "Your account doesn’t let this Home hold encrypted workflows, so this one can’t run while you’re away. Nothing was sent." },
  hostedEscrowUnavailable: { key: 'workflows.triggers.custody.refusals.hostedEscrowUnavailable', text: "Happier couldn’t check whether your account lets this Home hold encrypted workflows. Nothing was sent. Try again." },
  hostedEscrowNotSupported: { key: 'workflows.triggers.custody.refusals.hostedEscrowNotSupported', text: "This Home can’t hold encrypted workflows, so this one can’t run here while you’re away. Nothing was kept. Choose a preset that’s managed from one of your computers." },
  hostedSqlUnavailable: { key: 'workflows.bi.hostedSqlUnavailable', text: "This Home can’t run database schedules yet. Ask the person who runs it to set how many database queries may run at once, then save again." },
} as const;

export const WORKFLOW_OPERATION_PROBLEM_COPY_V1 = {
  feature_disabled: { key: 'automationPages.gate.serverTitle', text: 'Workflows are off on this Home' },
  approval_required: workflowProblemCopy.approvalWantedBody,
  approval_stale: workflowProblemCopy.approvalWantedBody,
  workflow_requester_confirmation_required: workflowProblemCopy.approvalWantedBody,
  not_authenticated: workflowProblemCopy.authenticationFailed,
  admission_unavailable: workflowProblemCopy.admission_unavailable,
  invalid_token: workflowProblemCopy.authenticationFailed,
  subtree_denied: workflowProblemCopy.subtreeDenied,
  role_target_unavailable: workflowProblemCopy.roleTargetUnavailable,
  role_policy_unenforceable: workflowProblemCopy.rolePolicyUnenforceable,
  review_fix_requires_workspace_writes: workflowProblemCopy.reviewFixRequiresWorkspaceWrites,
  role_runs_as_mismatch: workflowProblemCopy.roleRunsAsMismatch,
  policy_denied_field: workflowProblemCopy.policyDeniedField,
  machine_reach_denied: workflowProblemCopy.policyDeniedField,
  permission_exceeds_ceiling: workflowProblemCopy.permissionExceedsCeiling,
  work_depth_exceeded: workflowProblemCopy.workDepthExceeded,
  work_capacity_exhausted: { key: 'workflows.problem.workCapacityExhausted', text: 'All places for workers are taken. Try again when one is free.' },
  definition_exceeds_authority: workflowProblemCopy.definitionExceedsAuthority,
  invalid_input: workflowProblemCopy.needsRepair,
  missing_reference: workflowProblemCopy.needsRepair,
  invalid_reference_scope: workflowProblemCopy.needsRepair,
  target_unavailable: workflowProblemCopy.targetUnavailable,
  github_webhook_home_unreachable: workflowProblemCopy.githubWebhookHomeUnreachable,
  mcp_webhook_home_unreachable: workflowProblemCopy.mcpWebhookHomeUnreachable,
  mcp_webhook_subscription_forbidden: workflowProblemCopy.mcpWebhookSubscriptionForbidden,
  mcp_webhook_setup_failed: workflowProblemCopy.mcpWebhookSetupFailed,
  run_not_found: workflowProblemCopy.notFound,
  run_access_denied: workflowProblemCopy.accessDenied,
  access_denied: workflowProblemCopy.accessDenied,
  visible_team_not_granted: workflowProblemCopy.chooseVisibleTeam,
  currentness_conflict: workflowProblemCopy.conflict,
  event_watcher_not_current: workflowProblemCopy.targetUnavailable,
  event_watcher_not_owned: workflowProblemCopy.accessDenied,
  workflow_input_too_large: workflowProblemCopy.inputTooLarge,
  workflow_outcome_unresolved: workflowProblemCopy.unresolvedOutcome,
  workflow_http_error: workflowProblemCopy.generic,
  workflow_interaction_capacity_exceeded: workflowProblemCopy.interactionCapacity,
  workflow_conversation_unavailable: workflowProblemCopy.conversationUnavailable,
  continuation_unavailable: workflowProblemCopy.conversationUnavailable,
  [WORKFLOW_PR_HEAD_UNAVAILABLE_V1]: workflowProblemCopy.pullRequestHeadUnavailable,
  review_reviewer_retry_unavailable: workflowProblemCopy.ineligible,
  workflow_seed_cut_invalid: { key: 'workflows.problem.replayEarlierStepChanged',
    text: 'An earlier step has changed since that Run, so its result can’t be reused. Start from that step or an earlier one, or run the Workflow from the beginning.' },
  workflow_workspace_restore_unavailable: workflowProblemCopy.workspaceRestore,
  workflow_workspace_restore_failed: workflowProblemCopy.workspaceRestore,
  workflow_step_preparation_failed: workflowProblemCopy.stepPreparation,
  workflow_wait_self_dependency: workflowProblemCopy.waitSelfDependency,
  ineligible_state: workflowProblemCopy.ineligible,
  custody_pending: workflowProblemCopy.custodyPending,
  requester_custody_unavailable: workflowProblemCopy.requesterCustodyUnavailable,
  requester_account_material_unavailable: workflowProblemCopy.requesterCustodyUnavailable,
  computer_owner_encryption_disabled: { key: 'errors.computerOwnerEncryptionDisabled', text: COMPUTER_OWNER_ENCRYPTION_DISABLED_MESSAGE },
  installation_key_unbound: workflowProblemCopy.installationKeyRefused,
  installation_key_mismatch: workflowProblemCopy.installationKeyRefused,
  recipient_key_unavailable: workflowProblemCopy.recipientKeyUnavailable,
  recipient_changed: workflowProblemCopy.recipientChanged,
  content_unavailable: workflowProblemCopy.contentUnavailable,
  history_not_readable: workflowProblemCopy.historyBody,
  encryption_setup_required: workflowProblemCopy.encryptionBody,
  waiting_for_keys: workflowProblemCopy.keysBody,
  storage_unavailable: workflowProblemCopy.storageBody,
  broker_operation_unavailable: workflowProblemCopy.generic,
  source_unavailable: workflowProblemCopy.sourceUnavailable,
  [PROJECT_FILES_CLONE_SOURCE_UNAVAILABLE]: workflowProblemCopy.projectFilesCloneSourceUnavailable,
  placement_requires_session_machine: workflowProblemCopy.placementRequiresSessionMachine,
  placement_cannot_read_private_session_preset: workflowProblemCopy.placementCannotReadPrivateSessionPreset,
  placement_cannot_create_deployment_environment: workflowProblemCopy.placementCannotCreateDeploymentEnvironment,
  placement_requires_own_computer: workflowProblemCopy.placementRequiresOwnComputer,
  placement_cannot_use_provider: workflowProblemCopy.placementCannotUseProvider,
  placement_cannot_open_setup_secrets: workflowProblemCopy.placementCannotOpenSetupSecrets,
  placement_cannot_install_setup_apps: workflowProblemCopy.placementCannotInstallSetupApps,
  legacy_conversion_unsupported: workflowProblemCopy.changeUnavailable,
  native_goal_owner: workflowProblemCopy.nativeGoalOwner,
  session_already_started: workflowProblemCopy.sessionAlreadyStarted,
  bot_paused: workflowProblemCopy.botPaused,
  pull_request_link_required: workflowProblemCopy.needsRepair,
  present_user_required: workflowProblemCopy.presentUserRequired,
  automation_rearm_required: workflowProblemCopy.armRenewalRequired,
  terms_acceptance_required: { key: 'session.startFailure.cause.terms_acceptance_required', text: HAPPIER_CLOUD_TERMS_REQUIRED_MESSAGE },
  automation_controller_online_required: workflowProblemCopy.armControllerOnlineRequired,
  automation_not_turned_off: workflowProblemCopy.notTurnedOff,
  automation_installed_app_required: workflowProblemCopy.installedAppRequired,
  automation_broker_changed: workflowProblemCopy.brokerChanged,
  automation_broker_unavailable: workflowProblemCopy.brokerUnavailable,
  automation_broker_not_set_up: workflowProblemCopy.brokerNotSetUp,
  placement_preset_managed_by_other_member: workflowProblemCopy.presetManagedByOtherMember,
  home_not_guest_reachable: workflowProblemCopy.homeNotGuestReachable,
  home_sign_in_address_missing: workflowProblemCopy.homeSignInAddressMissing,
  automation_hosted_escrow_not_enabled: workflowProblemCopy.hostedEscrowNotEnabled,
  automation_hosted_escrow_unavailable: workflowProblemCopy.hostedEscrowUnavailable,
  automation_hosted_escrow_not_supported: workflowProblemCopy.hostedEscrowNotSupported,
  hosted_sql_concurrency_unavailable: workflowProblemCopy.hostedSqlUnavailable,
  workflow_not_set_up: { key: 'workflows.problem.testNotSetUp', text: 'The test setup failed.' },
  workflow_tests_failed: { key: 'workflows.problem.testsFailed', text: 'One or more tests failed.' },
  browser_check_not_met: { key: 'workflows.problem.browserCheckNotMet', text: 'The page did not match the browser check.' },
  browser_request_rules_unsupported: { key: 'workflows.problem.testNotSetUp', text: 'The test setup failed.' },
  browser_request_unanswered: { key: 'workflows.problem.testNotSetUp', text: 'The test setup failed.' },
  project_environment_binding_unavailable: { key: 'workflows.problem.testNotSetUp', text: 'The test setup failed.' },
  test_inbox_service_missing: { key: 'workflows.problem.testNotSetUp', text: 'The test setup failed.' },
  test_inbox_service_unavailable: { key: 'workflows.problem.testNotSetUp', text: 'The test setup failed.' },
  test_inbox_invalid_pattern: { key: 'workflows.problem.testNotSetUp', text: 'The test setup failed.' },
} as const satisfies Record<WorkflowOperationErrorCodeV1, { key: string; text: string }>;

const workflowSelectionProblemCopy = {
  profile_unavailable: { key: 'workflows.problem.preExecution.profileUnavailable', text: "The Preset this step uses is no longer available. Open the Workflow and choose another Preset." },
  profileUpgradeRequired: { key: 'workflows.problem.preExecution.profileUpgradeRequired', text: "Happier’s upgrade wasn’t finished yet, so this didn’t start. Nothing to change: run it again or wait for the next run." },
  engine_unavailable: { key: 'workflows.problem.preExecution.engineUnavailable', text: "The Agent this step uses is unavailable. Open the Workflow and choose an available Agent." },
  selection_unavailable: { key: 'workflows.problem.preExecution.selectionUnavailable', text: "A selection this Workflow needs is unavailable. Open the Workflow and check its step settings." },
  savedSecretUnavailable: { key: 'workflows.problem.preExecution.savedSecretUnavailable', text: "A Saved Secret this step uses is unavailable. Update the Saved Secret in the Workflow or its Preset." },
} as const;

export function readWorkflowOperationProblemCopyV1(
  code: WorkflowOperationErrorCodeV1 | typeof PQ_ACCOUNT_FOREIGN_MACHINE | 'saved_secret_unavailable' | 'plugin_host_access_resource_not_selected',
  details?: unknown,
) {
  if (code === 'content_unavailable' && details !== null && typeof details === 'object' && !Array.isArray(details)
    && 'reason' in details && details.reason === WORKFLOW_RESULT_RECIPIENT_ENCRYPTION_REQUIRED_V1) {
    return workflowProblemCopy.resultRecipientEncryptionRequired;
  }
  if (code === 'saved_secret_unavailable') return workflowSelectionProblemCopy.savedSecretUnavailable;
  if (code === 'plugin_host_access_resource_not_selected') return workflowSelectionProblemCopy.selection_unavailable;
  if (code === 'target_unavailable' && details && typeof details === 'object' && 'reason' in details) {
    if ('errorCode' in details && details.errorCode === PROFILE_UPGRADE_REQUIRED_V1) return workflowSelectionProblemCopy.profileUpgradeRequired;
    switch (details.reason) {
      case 'profile_unavailable':
      case 'engine_unavailable':
      case 'selection_unavailable':
        return workflowSelectionProblemCopy[details.reason];
    }
  }
  if (code === 'target_unavailable' && details && typeof details === 'object' && 'errorCode' in details) {
    if (details.errorCode === 'workspace_target_unavailable') return workflowProblemCopy.sessionWorkspaceRequired;
    if (details.errorCode === 'workspace_unavailable') return workflowProblemCopy.workspaceUnavailable;
  }
  if (code === PQ_ACCOUNT_FOREIGN_MACHINE) {
    return { key: 'errors.pqAccountForeignMachine', text: PQ_ACCOUNT_FOREIGN_MACHINE_MESSAGE } as const;
  }
  if (code === 'invalid_input' && details && typeof details === 'object' && 'code' in details
    && details.code === AUTOMATION_ASSIGNMENT_REQUIRED) {
    return workflowProblemCopy.automationAssignmentRequired;
  }
  if (code === 'invalid_input' && details && typeof details === 'object' && 'code' in details
    && details.code === AUTOMATION_ONCE_TIME_IN_PAST) {
    return workflowProblemCopy.automationOnceTimeInPast;
  }
  if (code === 'invalid_input' && details && typeof details === 'object' && 'code' in details
    && details.code === 'workflow_trigger_placement_mismatch') {
    return workflowProblemCopy.triggerPlacementMismatch;
  }
  if (code === 'invalid_input' && details && typeof details === 'object' && 'code' in details
    && details.code === 'trigger_stranger_choice_required') {
    return workflowProblemCopy.triggerStrangerChoiceRequired;
  }
  if (code === 'currentness_conflict' && details && typeof details === 'object' && 'reason' in details
    && details.reason === 'event_contribution_not_current') {
    return workflowProblemCopy.eventDeclarationNotCurrent;
  }
  if (code === 'run_access_denied' && details && typeof details === 'object' && 'reason' in details
    && details.reason === 'credential_not_current') {
    return workflowProblemCopy.credentialNotCurrent;
  }
  if (code === 'target_unavailable' && details && typeof details === 'object'
    && 'reason' in details && details.reason === 'workspace_unavailable'
    && 'errorCode' in details && typeof details.errorCode === 'string') {
    const copy = readWorkflowProjectFilesCopyProblemCopyV1(details.errorCode);
    if (copy) return copy;
  }
  return WORKFLOW_OPERATION_PROBLEM_COPY_V1[code];
}
