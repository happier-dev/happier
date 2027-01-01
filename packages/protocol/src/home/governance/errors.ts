import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { ManagedResourceDependencyV1Schema } from '../../machines/managed/managedDependencyV1.js';
import { ARTIFACT_KEY_HANDOFF_REQUIRED_V1, ArtifactKeyHandoffItemsV1Schema } from '../../artifacts/artifactOwnerV1.js';

/** What an Agent, a token or the command line reads for `home_policy_widening_unconfirmed`. */
export const HOME_POLICY_WIDENING_UNCONFIRMED_MESSAGE = 'This lets anyone create an account, so a person has to confirm it. Nothing was changed. Confirm it in this Home\'s settings under Policies, "Who can create an account", or send confirmWidening: true, which asks a person first.';

/**
 * Typed Home-governance denials and conflicts.
 *
 * These are decided by the mutation's own transaction, not by a projected
 * capability, so a client that raced a role or lifecycle change receives an
 * actionable outcome instead of a generic failure.
 */
export const HomeGovernanceErrorCodeV1Schema = lazyZodSchema(() => z.enum([
  /** The actor's current role/status does not permit this operation. */
  'home_governance_forbidden',
  /** The Home has no active owner and requires deployment-local recovery. */
  'home_governance_setup_required',
  /** The Home would be left with no active owner. */
  'home_owner_transfer_required',
  /** A Team would be left with no active owner. Decided by the Team owner. */
  'team_owner_transfer_required',
  ARTIFACT_KEY_HANDOFF_REQUIRED_V1,
  /** The policy changed since the editor loaded it. */
  'home_policy_revision_conflict',
  'account_would_lose_all_login_routes',
  'home_policy_certificate_required_by_team',
  /** Home settings changed since the editor loaded them. */
  'home_settings_revision_conflict',
  'operator_cost_rate_version_conflict',
  /** A retention sweep holds the sweep lock; a dry run can start once it finishes. */
  'retention_sweep_in_progress',
  /** Direct (Iroh) connections are not composed on this Home, or the deployment fixes their mode. */
  'home_iroh_not_available',
  /** Turning direct connections off would leave devices no address to reach this Home. */
  'home_iroh_needs_public_address',
  /** The submitted policy is structurally or referentially unusable. */
  'home_policy_invalid',
  'managed_default_machine_not_member_usable',
  'setting_declaration_unavailable',
  'setting_target_mismatch',
  'invalid_setting_value',
  /**
   * The patch lets anyone create an account and did not carry
   * `confirmWidening: true`. Nothing was written; confirm and resend.
   */
  'home_policy_widening_unconfirmed',
  /**
   * A Home claim was refused. One answer for every cause (no code printed, a
   * wrong, expired or used code, an owner already present, an inactive
   * Account), so a failed attempt learns nothing.
   */
  'home_claim_refused',
  /** The submitted Home-governance request does not match its strict input schema. */
  'invalid_home_input',
  /** A page cursor is malformed or belongs to another query. */
  'invalid_home_cursor',
  /** The target Account does not exist on this Home. */
  'home_account_not_found',
  /** This Home does not offer hosted plans administration. */
  'home_plans_unavailable',
  'home_billing_provider_managed',
  /** The person's Polar subscription is not the one the request names; nothing was canceled. Read the person again. */
  'home_billing_plan_changed',
  'plan_change_unconfirmed',
  'home_billing_operation_unsupported',
  'home_billing_invalid_plan',
  'home_billing_invalid_meter',
  'home_billing_batch_conflict',
  'home_billing_quota_unavailable',
  'home_billing_provider_unavailable',
  'home_billing_credit_conflict',
  /** The Home's plan limits cannot be read as configured, so the Plans editor has nothing sound to edit. */
  'plans_config_invalid',
  /** The deployment sets the plan limit overrides itself, so the Home cannot change them. */
  'plans_overrides_deployment_locked',
  /** The deployment sets the compute providers itself, so the Home cannot change them. */
  'home_compute_deployment_locked',
  'home_compute_provider_options_invalid',
  'home_compute_provider_not_found',
  /** The provider did not accept the key. */
  'home_compute_key_refused',
  /** The key works, but none of the computers made with the old one is known to it. */
  'home_compute_key_other_account',
  /** The provider could not be asked, so nothing was saved. */
  'home_compute_provider_unavailable',
  /** The provider still has computers of this Home. */
  'home_compute_provider_has_machines',
  /** The computer is gone or changed in the meantime. */
  'home_compute_machine_changed',
  /** A Plans editor change the Home could not prepare; the three codes below name the cause when it knows it. */
  'invalid_plan_change',
  'invalid_plan_field',
  'invalid_plan_limit',
  /** A scheduled Plans change must start in the future. */
  'invalid_effective_at',
  /** A Cloud plan reduction must be scheduled at least 30 days ahead. */
  'plan_lowering_notice_required',
  /** The target Account is not active and cannot receive this authority. */
  'home_account_inactive',
  /** Replacement would collide with an existing membership of the same Team. */
  'team_membership_transfer_conflict',
  /** Access was revoked but cleanup did not finish; the request is retryable. */
  'account_erasure_incomplete',
  /** Private upload IO is still in progress; retry before Account retirement. */
  'account_erasure_upload_pending',
  /** Retirement failed and rolled back: nothing was deleted, and the request can be retried. */
  'account_erasure_not_started',
  /** Deployment retirement or private dependency closure must finish before erasure. */
  'account_erasure_deployment_cleanup_required',
  'account_erasure_managed_resources_review_required',
]));

export type HomeGovernanceErrorCodeV1 = z.infer<typeof HomeGovernanceErrorCodeV1Schema>;

export const AccountErasureDeploymentBlockerV1Schema = lazyZodSchema(() => z.strictObject({
  reason: z.enum(['running_work', 'provider_resource', 'teardown_incomplete',
    'source_sharing', 'environment_dependencies', 'content_sharing', 'graph_dependencies', 'foreign_automation']),
  environmentId: z.optional(z.string().check(z.minLength(1))),
  targetLinkId: z.optional(z.string().check(z.minLength(1))),
  targetKind: z.optional(z.string().check(z.minLength(1))),
  deploymentId: z.optional(z.string().check(z.minLength(1))),
  projectSourceId: z.optional(z.string().check(z.minLength(1))),
  artifactId: z.optional(z.string().check(z.minLength(1))),
}));
export type AccountErasureDeploymentBlockerV1 = z.infer<typeof AccountErasureDeploymentBlockerV1Schema>;

const accountErasureDeploymentNextAction = {
  running_work: 'wait_for_deployment',
  // Only another author's app in an archived Team is refused for these; its Environment is already deleted, so Detach can't run.
  provider_resource: 'await_other_author_deletion',
  teardown_incomplete: 'await_other_author_deletion',
  source_sharing: 'resolve_source_sharing',
  environment_dependencies: 'identify_environment_dependency',
  content_sharing: 'withdraw_artifact_sharing',
  graph_dependencies: 'resolve_deployment_references',
  foreign_automation: 'ask_automation_owner_to_delete',
} as const satisfies Record<AccountErasureDeploymentBlockerV1['reason'], string>;

export const AccountErasureDeploymentActionDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  error: z.literal('account_erasure_deployment_cleanup_required'),
  blocker: AccountErasureDeploymentBlockerV1Schema,
  nextAction: z.optional(z.enum(Object.values(accountErasureDeploymentNextAction))),
}).check(z.refine(details => details.nextAction === undefined
  || details.nextAction === accountErasureDeploymentNextAction[details.blocker.reason])));

/** Recovery in a public Action result. The Home's HTTP refusal remains the source of the blocker. */
export function projectAccountErasureDeploymentActionDetailsV1(blocker: AccountErasureDeploymentBlockerV1) {
  return {
    error: 'account_erasure_deployment_cleanup_required' as const,
    blocker,
    nextAction: accountErasureDeploymentNextAction[blocker.reason],
  };
}

export const HomeGovernanceErrorV1Schema = lazyZodSchema(() => z.union([z.strictObject({
  error: z.enum(HomeGovernanceErrorCodeV1Schema.options.filter((value): value is Exclude<(typeof HomeGovernanceErrorCodeV1Schema.options)[number], 'account_erasure_managed_resources_review_required'> =>
    value !== 'account_erasure_managed_resources_review_required')),
}), z.strictObject({
  error: z.literal('home_billing_provider_rejected'),
  providerStatus: z.number().check(z.int(), z.minimum(400), z.maximum(499)),
}), z.strictObject({
  error: z.literal('account_erasure_managed_resources_review_required'),
  resources: z.array(ManagedResourceDependencyV1Schema),
}), z.strictObject({
  error: z.literal('account_erasure_deployment_cleanup_required'),
  blocker: AccountErasureDeploymentBlockerV1Schema,
}), z.strictObject({
  error: z.literal(ARTIFACT_KEY_HANDOFF_REQUIRED_V1),
  items: ArtifactKeyHandoffItemsV1Schema,
})]));

export type HomeGovernanceErrorV1 = z.infer<typeof HomeGovernanceErrorV1Schema>;

/**
 * The single Home-governance code → HTTP status mapping.
 *
 * Routes and clients both consume this owner so a validation error, authority
 * refusal, missing Account, or state conflict cannot acquire a second category
 * while crossing the Action transport.
 */
const HOME_GOVERNANCE_ERROR_HTTP_STATUS = {
  invalid_home_input: 400,
  home_policy_invalid: 400,
  managed_default_machine_not_member_usable: 400,
  setting_declaration_unavailable: 400,
  setting_target_mismatch: 400,
  invalid_setting_value: 400,
  invalid_home_cursor: 400,
  home_billing_invalid_plan: 400,
  home_billing_invalid_meter: 400,
  invalid_plan_change: 400,
  invalid_plan_field: 400,
  invalid_plan_limit: 400,
  invalid_effective_at: 400,
  plan_lowering_notice_required: 400,
  home_governance_forbidden: 403,
  home_claim_refused: 403,
  home_account_not_found: 404,
  home_plans_unavailable: 404,
  home_billing_provider_unavailable: 503,
  home_compute_key_refused: 400,
  home_compute_provider_options_invalid: 400,
  home_compute_provider_not_found: 404,
  home_compute_provider_unavailable: 503,
  account_erasure_not_started: 503,
  home_account_inactive: 409,
  home_billing_provider_managed: 409,
  home_billing_plan_changed: 409,
  plan_change_unconfirmed: 409,
  home_billing_operation_unsupported: 409,
  home_billing_batch_conflict: 409,
  home_billing_credit_conflict: 409,
  home_billing_quota_unavailable: 409,
  plans_config_invalid: 409,
  plans_overrides_deployment_locked: 409,
  home_compute_deployment_locked: 409,
  home_compute_key_other_account: 409,
  home_compute_provider_has_machines: 409,
  home_compute_machine_changed: 409,
  home_governance_setup_required: 409,
  home_owner_transfer_required: 409,
  team_owner_transfer_required: 409,
  [ARTIFACT_KEY_HANDOFF_REQUIRED_V1]: 409,
  home_policy_revision_conflict: 409,
  account_would_lose_all_login_routes: 409,
  home_policy_certificate_required_by_team: 409,
  home_policy_widening_unconfirmed: 409,
  home_settings_revision_conflict: 409,
  operator_cost_rate_version_conflict: 409,
  retention_sweep_in_progress: 409,
  home_iroh_not_available: 409,
  home_iroh_needs_public_address: 409,
  team_membership_transfer_conflict: 409,
  account_erasure_incomplete: 409,
  account_erasure_deployment_cleanup_required: 409,
  account_erasure_upload_pending: 409,
  account_erasure_managed_resources_review_required: 409,
} as const satisfies Record<HomeGovernanceErrorCodeV1, 400 | 403 | 404 | 409 | 503>;

export function homeGovernanceErrorHttpStatusV1<Code extends HomeGovernanceErrorCodeV1>(
  code: Code,
): (typeof HOME_GOVERNANCE_ERROR_HTTP_STATUS)[Code] {
  return HOME_GOVERNANCE_ERROR_HTTP_STATUS[code];
}
