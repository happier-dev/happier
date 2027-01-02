import { sessionAllowedReceipt } from '../executor/sessionAllowedOutcome.js';
import { projectAccountErasureHistory } from '../accountErasureHistory.js';
import { HOME_ACCOUNTS_DELETE_ACTION_ID_V1 } from '../accountLifecycleActionIdsV1.js';
import { lazyActionSpecArray, type ActionSpecArrayConcat } from '../lazyActionSpecValue.js';
import {
  HomeAccountDeleteResultV1Schema,
  HomeAccountDetailV1Schema,
  HomeAccountListInputV1Schema,
  HomeAccountListResultV1Schema,
  HomeBillingPeopleListInputV1Schema,
  HomeBillingPeopleListResultV1Schema,
  HomeBillingQueueListInputV1Schema,
  HomeBillingQueueListResultV1Schema,
  HomeBillingPersonGetInputV1Schema,
  HomeBillingPersonGetResultV1Schema,
  HomeBillingPlanSetInputV1Schema,
  HomeBillingPlanSetResultV1Schema,
  HomeBillingPlanCancelInputV1Schema,
  HomeBillingPlanCancelResultV1Schema,
  HomeBillingCreditsAdjustInputV1Schema,
  HomeBillingCreditsAdjustResultV1Schema,
  HomeBillingResyncActionInputV1Schema,
  HomeBillingResyncActionResultV1Schema,
  HomeBillingResetGrantInputV1Schema,
  HomeBillingResetGrantResultV1Schema,
  HomeBillingResetTokenIssueInputV1Schema,
  HomeBillingResetTokenIssueResultV1Schema,
  HomeBillingBulkInputV1Schema,
  HomeBillingBulkApplyInputV1Schema,
  HomeBillingBulkPreviewResultV1Schema,
  HomeBillingBulkApplyResultV1Schema,
  HomeAccountRoleSetInputV1Schema,
  HomeAccountRowV1Schema,
  HomeAccountSearchInputV1Schema,
  HomeAccountSearchResultV1Schema,
  HomeAccountGetInputV1Schema,
  HomeAccountTargetInputV1Schema,
  HomeAccountDeleteInputV1Schema,
  HomePublicProfileHandleReclaimInputV1Schema,
  HomePublicProfileHandleReclaimResultV1Schema,
} from '../../home/governance/accounts.js';
import {
  HomeGovernanceEligibilityGetInputV1Schema,
  HomeGovernanceGetInputV1Schema,
  HomeEmptinessGetInputV1Schema,
} from '../../home/governance/actionsV1.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { HomeGovernancePolicySetInputV1Schema, MANAGED_IDENTITY_PROVIDER_KIND_LABELS } from '../../home/governance/policy.js';
import {
  HomeGovernanceClaimInputV1Schema,
  HomeGovernanceClaimResultV1Schema,
} from '../../home/governance/claim.js';
import {
  HomeGovernancePolicyProjectionV1Schema,
  HomeGovernanceEligibilityV1Schema,
  HomeGovernanceReadResultV1Schema,
  HomeEmptinessV1Schema,
} from '../../home/governance/projection.js';
import {
  HomeAuditListInputV1Schema,
  HomeAuditListResultV1Schema,
} from '../../home/governance/audit.js';
import {
  HomeMailDeliveryGetInputV1Schema,
  HomeMailDeliveryReadinessV1Schema,
  HomeMailDeliveryTestInputV1Schema,
  HomeMailDeliveryTestResultV1Schema,
  HomeMtlsTestInputV1Schema,
  HomeMtlsTestResultV1Schema,
  HomeSettingsGetInputV1Schema,
  HomeSettingsProjectionV1Schema,
  HomeSettingsSetInputV1Schema,
} from '../../home/governance/settings.js';
import {
  HomeRetentionDryRunInputV1Schema,
  HomeRetentionDryRunResultV1Schema,
} from '../../home/governance/retention.js';
import {
  HomeReachabilityGetInputV1Schema,
  HomeReachabilityIrohSetInputV1Schema,
  HomeReachabilityV1Schema,
} from '../../home/governance/reachability.js';
import type { PreNormalizedActionSpec } from '../actionSpecs.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { homeAccountApprovalReferenceForField, homeDomainActionRow, homeDomainApprovalField as approvalField } from './homeDomainRow.js';
import { HomePublicProfileModerationInputV1Schema, HomePublicProfileModerationResultV1Schema } from '../../home/governance/publicProfiles.js';
import { HOME_ECONOMICS_OVERVIEW_READ_ACTION_ID_V1, HOME_ECONOMICS_CSV_EXPORT_ACTION_ID_V1,
  HOME_ECONOMICS_ANALYSIS_READ_ACTION_ID_V1, HOME_ECONOMICS_PERIOD_READ_ACTION_ID_V1,
  HOME_ECONOMICS_RATES_READ_ACTION_ID_V1, HOME_ECONOMICS_RATES_APPLY_ACTION_ID_V1,
  HOME_ECONOMICS_FIXED_COSTS_READ_ACTION_ID_V1, HOME_ECONOMICS_FIXED_COSTS_APPLY_ACTION_ID_V1,
  HOME_BILLING_PLAN_CANCEL_ACTION_ID_V1, HOME_BILLING_QUEUE_LIST_ACTION_ID_V1, HOME_BILLING_RESYNC_ACTION_ID_V1 } from '../../home/governance/actionIdsV1.js';
import { HomeEconomicsCsvInputV1Schema, HomeEconomicsCsvV1Schema, HomeEconomicsOverviewInputV1Schema, HomeEconomicsOverviewV1Schema,
  HomeEconomicsAnalysisInputV1Schema, HomeEconomicsAnalysisV1Schema,
  HomeEconomicsPeriodInputV1Schema, HomeEconomicsPeriodV1Schema, HomeEconomicsRatesApplyInputV1Schema,
  HomeEconomicsRatesReadInputV1Schema, HomeEconomicsRatesV1Schema,
  HomeEconomicsFixedCostsReadInputV1Schema, HomeEconomicsFixedCostsV1Schema,
  HomeEconomicsFixedCostsApplyInputV1Schema, HomeEconomicsFixedCostsApplyResultV1Schema } from '../../home/economics.js';
import { HomePlansEditorReadInputV1Schema, HomePlansEditorReadV1Schema, HomePlansEditorPreviewInputV1Schema,
  HomePlansEditorPreviewV1Schema, HomePlansEditorApplyInputV1Schema } from '../../home/governance/plansEditor.js';
import { HomeComputeGetInputV1Schema, HomeComputeReadV1Schema, HomeComputeProvidersSetInputV1Schema, HomeComputeProviderConnectInputV1Schema,
  HomeComputeProviderKeyReplaceInputV1Schema, HomeComputeProviderRemoveInputV1Schema, HomeComputeAccessSetInputV1Schema,
  HomeComputeMachinesListInputV1Schema, HomeComputeMachinesListResultV1Schema, HomeComputeMachineStopInputV1Schema,
  HomeComputeMachineStopResultV1Schema } from '../../home/governance/compute.js';
import { SERVER_CONFIG_REGISTRY_BASE } from '../../serverConfig/registry.js';
import { redactObservationInputPaths } from './observationRedaction.js';
import { readDefaultsPlacementApprovalReference, readDefaultsProfileApprovalReference, readReplacedDefaultsApprovalReference } from './governanceDefaultsApproval.js';

const ACCOUNT_ID_FIELD = approvalField('accountId', 'Account ID', { required: true });
const HOME_ACCOUNT_APPROVAL = { referenceForField: homeAccountApprovalReferenceForField(ACCOUNT_ID_FIELD.path) };
const TEAM_PROVIDER_KINDS_PATH = 'teamProviderPolicy.allowedTeamProviderKinds';
// The form fields are also the whole approval reading (see `homeDomainActionRow`), so they name what changes.
const PLANS_EDITOR_FIELDS = [
  approvalField('changes', 'Changed limits', { widget: 'json', required: true }),
  approvalField('effectiveAt', 'Starts on', { widget: 'text' }),
  approvalField('resetAll', 'Put every plan limit back to its default', { widget: 'boolean' }),
];
const HOME_POLICY_FIELDS = [
  approvalField('expectedRevision', 'Expected revision', { widget: 'integer', required: true }),
  approvalField('teamCreationPolicy', 'Team creation policy'),
  approvalField('teamsVisibleToMembers', 'Show Teams to members', { widget: 'boolean' }),
  approvalField('authenticationPolicy.enabledMethodIds', 'Enabled sign-in methods', { widget: 'text_list', listSeparator: 'comma' }),
  approvalField('authenticationPolicy.permittedAccountModes', 'Permitted Account modes', { widget: 'text_list', listSeparator: 'comma' }),
  approvalField('authenticationPolicy.recommendedProvisioningMode', 'Recommended Account mode'),
  approvalField('authenticationPolicy.admission', 'Account admission'),
  approvalField('authenticationPolicy.signInService.mode', 'Sign-in service', { widget: 'select', options: [{ value: 'disabled', label: 'Off' }] }),
  approvalField(TEAM_PROVIDER_KINDS_PATH, 'Allowed Team provider kinds', { widget: 'text_list', listSeparator: 'comma' }),
  approvalField('teamProviderPolicy.teamJitAllowed', 'Team JIT allowed', { widget: 'boolean' }),
  approvalField('teamProviderPolicy.approvedGitHubEnterpriseOrigins', 'Approved GitHub Enterprise origins', { widget: 'text_list', listSeparator: 'comma' }),
  approvalField('identityNetworkPolicy.mode', 'Identity network mode', { widget: 'select', options: [
    { value: 'public_only', label: 'Public only', labelKey: 'homeGovernance.signInProviders.privateEndpointsPublicOnlyShort' },
    { value: 'private_allowlist', label: 'Allowlist', labelKey: 'homeGovernance.signInProviders.privateEndpointsAllowlistShort' },
  ] }),
  approvalField('identityNetworkPolicy.hostnames', 'Allowed hostnames', { widget: 'text_list', listSeparator: 'comma' }),
  approvalField('identityNetworkPolicy.cidrs', 'Allowed CIDRs', { widget: 'text_list', listSeparator: 'comma' }),
  approvalField('identityNetworkPolicy.ports', 'Allowed ports', { widget: 'text_list', listSeparator: 'comma' }),
  approvalField('sessionDefaults', 'Home Session defaults', { widget: 'json' }),
  approvalField('authenticationPolicy.anonymousSignup', 'Anonymous sign-up', { widget: 'boolean' }),
  approvalField('authenticationPolicy.storagePolicy', 'Storage policy'),
  // Asked where a person opens sign-up, so a form does not offer it; a value already there stays in view.
  approvalField('confirmWidening', 'Widening confirmed', { widget: 'boolean', visibleWhen: { op: 'truthy', path: 'confirmWidening' } }),
];

/**
 * Home Administration rows.
 *
 * They are core Home behavior, not a gated capability: a Home that understands
 * these operations must serve them whether or not Teams is enabled, because
 * Account status and Home role enforcement are the Home's own authority.
 *
 * Role, Disable and Re-enable answer with the Account row the Home now holds, so
 * a same-state mutation reports the unchanged current Account rather than an
 * acknowledgement the caller would have to re-read to trust.
 */
function createHomeGovernanceActionSpecs() {
  return Object.freeze([
  homeDomainActionRow({
    id: 'home.public_profiles.restrict', mcp: true, approval: { result: 'required', flow: 'deferred' },
    approvalPresentation: HOME_ACCOUNT_APPROVAL,
    title: 'Restrict a public profile',
    description: 'Remove one Account’s public profile from this Home with an audited reason. The Home rechecks the operator’s authority.',
    safety: 'danger', sideEffectClass: 'danger', changesAccount: true,
    cliPath: ['home', 'public-profiles', 'restrict'],
    path: '/v1/home/public-profiles/:accountId/restrict',
    inputSchema: HomePublicProfileModerationInputV1Schema,
    outputSchema: HomePublicProfileModerationResultV1Schema,
    inputHints: { description: 'Remove a public profile from this Home and record the reason.', fields: [ACCOUNT_ID_FIELD, approvalField('reason', 'Reason', { required: true })] },
  }),
  homeDomainActionRow({
    id: 'home.public_profiles.restore', mcp: true, approval: { result: 'required', flow: 'deferred' },
    approvalPresentation: HOME_ACCOUNT_APPROVAL,
    title: 'Restore a public profile',
    description: 'Lift one Account’s public-profile restriction with an audited reason. Deleted disclosure is not republished; the Home rechecks the operator’s authority.',
    safety: 'danger', sideEffectClass: 'danger', changesAccount: true,
    cliPath: ['home', 'public-profiles', 'restore'],
    path: '/v1/home/public-profiles/:accountId/restore',
    inputSchema: HomePublicProfileModerationInputV1Schema,
    outputSchema: HomePublicProfileModerationResultV1Schema,
    inputHints: { description: 'Lift the selected profile restriction on this Home. Previously erased public information stays erased.', fields: [ACCOUNT_ID_FIELD, approvalField('reason', 'Reason', { required: true })] },
  }),
  homeDomainActionRow({
    id: 'home.public_profiles.handle_reclaim', mcp: true, approval: { result: 'required', flow: 'deferred' },
    approvalPresentation: HOME_ACCOUNT_APPROVAL,
    irreversible: true,
    title: 'Reclaim a public-profile handle',
    description: 'Reclaim the reviewed Account username with an audited reason and owner notice. Any publication restriction remains.',
    safety: 'danger', sideEffectClass: 'danger', changesAccount: true, cliPath: ['home', 'public-profiles', 'handle-reclaim'],
    path: '/v1/home/public-profiles/:accountId/handle-reclaim',
    inputSchema: HomePublicProfileHandleReclaimInputV1Schema,
    outputSchema: HomePublicProfileHandleReclaimResultV1Schema,
    inputHints: { description: 'Reclaim the selected Account’s username, record the reason and notify its owner.', fields: [ACCOUNT_ID_FIELD,
      approvalField('username', 'Current username', { required: true }),
      approvalField('reason', 'Reason', { required: true }),
      approvalField('notice', 'Notice to the Account owner', { required: true }),
    ] },
  }),
  {
    ...homeDomainActionRow({
      id: 'home.search.rebuild', approval: {result: 'required'}, title: 'Rebuild Home search index',
      approvalPolicy: { uiConfirmation: 'direct' },
      description: 'Rebuild this Personal Home’s derived search index from its canonical transcript rows.',
      safety: 'danger', sideEffectClass: 'danger', changesAccount: true, cliPath: ['home', 'search', 'rebuild'],
      path: '/v1/home/search/rebuild',
      inputSchema: lazyZodSchema(() => z.strictObject({ projection: z.optional(z.literal('session_defaults')) })),
      outputSchema: lazyZodSchema(() => z.strictObject({ ok: z.literal(true) })),
    }),
    // The existing server search owner requires present-user admission.
    requiredAuthority: 'present_user' as const,
  },
  homeDomainActionRow({
    id: 'home.governance.get', approval: {result: 'required'},
    title: 'Get Home administration',
    description: 'Read this Home\'s governance projection for the authenticated Account.',
    inputHints: { description: 'See this Home’s administration settings and your access to them.', fields: [], },
    safety: 'safe',
    sideEffectClass: 'read',
    cliPath: ['home', 'governance', 'get'],
    path: '/v1/home/governance/get',
    inputSchema: HomeGovernanceGetInputV1Schema,
    outputSchema: HomeGovernanceReadResultV1Schema,
    approvalPresentation: { inputHints: { fields: [{
      path: 'projection', title: 'Projection', widget: 'select',
      options: [{ value: 'session_defaults', label: 'Session defaults', labelKey: 'teams.settings.sessionDefaultsSection' }],
    }] } },
  }),
  homeDomainActionRow({
    id: 'home.governance.eligibility.get', approval: {result: 'required'},
    title: 'Get Home eligibility',
    description: 'Read only Teams availability and this Account\'s effective Team-creation eligibility.',
    inputHints: { description: 'See whether Teams are available on this Home and whether you can create one.', fields: [], },
    safety: 'safe',
    sideEffectClass: 'read',
    cliPath: ['home', 'governance', 'eligibility', 'get'],
    path: '/v1/home/governance/eligibility/get',
    inputSchema: HomeGovernanceEligibilityGetInputV1Schema,
    outputSchema: HomeGovernanceEligibilityV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.emptiness.get', approval: {result: 'required'},
    title: 'Check whether this Home is empty',
    description: 'Read whether this Home has any sessions, other people, Teams or invitations.',
    inputHints: { description: 'Read whether this Home has any sessions, other people, Teams or invitations.', fields: [], },
    safety: 'safe',
    sideEffectClass: 'read',
    cliPath: ['home', 'emptiness', 'get'],
    path: '/v1/home/emptiness/get',
    inputSchema: HomeEmptinessGetInputV1Schema,
    outputSchema: HomeEmptinessV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.governance.claim', approval: {result: 'required'},
    irreversible: true,
    title: 'Claim this Home',
    description: 'Become the first owner of an ownerless Home with the one-time code printed by `happier-server --print-home-claim-code`. Every refusal reads the same.',
    safety: 'danger',
    sideEffectClass: 'danger', changesAccount: true,
    cliPath: ['home', 'governance', 'claim'],
    path: '/v1/home/governance/claim',
    inputSchema: HomeGovernanceClaimInputV1Schema,
    outputSchema: HomeGovernanceClaimResultV1Schema,
    projectObservationInput: redactObservationInputPaths('code'),
    approvalPresentation: { inputHints: { fields: [] } },
    inputHints: { description: 'Become the first owner of this Home using its one-time claim code.', fields: [approvalField('code', 'Claim code', { required: true })] },
  }),
  homeDomainActionRow({
    id: 'home.accounts.list', approval: {result: 'required'},
    title: 'List Home Accounts',
    description: 'Page through the Home People list as a Home administrator.',
    inputHints: { description: 'See the Accounts on this Home as an administrator.', fields: [], },
    safety: 'safe',
    sideEffectClass: 'read',
    cliPath: ['home', 'accounts', 'list'],
    path: '/v1/home/accounts/list',
    inputSchema: HomeAccountListInputV1Schema,
    outputSchema: HomeAccountListResultV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.billing.people.list', approval: {result: 'required'},
    title: 'List Billing People',
    description: 'Page owner-visible people by their effective plan and source.',
    inputHints: { description: 'See Accounts grouped by their current plan and where that plan came from.', fields: [], },
    safety: 'safe', sideEffectClass: 'read',
    cliPath: ['home', 'billing', 'people', 'list'],
    path: '/v1/home/billing/people/list',
    inputSchema: HomeBillingPeopleListInputV1Schema,
    outputSchema: HomeBillingPeopleListResultV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.billing.people.get', approval: {result: 'required'},
    title: 'Get Billing Person', description: 'Read one person’s effective plan, verified payer facts and quota.',
    inputHints: { description: 'Read one person’s effective plan, verified payer facts and quota.', fields: [], },
    safety: 'safe', sideEffectClass: 'read',
    cliPath: ['home', 'billing', 'people', 'get'], path: '/v1/home/billing/people/get',
    inputSchema: HomeBillingPersonGetInputV1Schema, outputSchema: HomeBillingPersonGetResultV1Schema,
  }),
  homeDomainActionRow({
    id: HOME_ECONOMICS_OVERVIEW_READ_ACTION_ID_V1, approval: { result: 'required' },
    title: 'Read Home Economics overview',
    description: 'Read Home-wide revenue and cost totals for a selected period as a Home owner.',
    inputHints: { description: 'Read Home-wide revenue and cost totals for a selected period as a Home owner.', fields: [], },
    safety: 'safe', sideEffectClass: 'read',
    cliPath: ['home', 'economics', 'overview', 'read'], path: '/v1/home/economics/overview',
    inputSchema: HomeEconomicsOverviewInputV1Schema, outputSchema: HomeEconomicsOverviewV1Schema,
  }),
  homeDomainActionRow({
    id: HOME_ECONOMICS_CSV_EXPORT_ACTION_ID_V1, approval: { result: 'required' }, returnsContent: 'download',
    title: 'Export Home Economics CSV',
    description: 'Export the Home’s revenue and costs for a selected period as a Home owner.',
    inputHints: { description: 'Export the Home’s revenue and costs for a selected period as a Home owner.', fields: [], },
    safety: 'safe', sideEffectClass: 'read',
    cliPath: ['home', 'economics', 'csv', 'export'], path: '/v1/home/economics/csv',
    inputSchema: HomeEconomicsCsvInputV1Schema, outputSchema: HomeEconomicsCsvV1Schema,
  }),
  homeDomainActionRow({
    id: HOME_ECONOMICS_ANALYSIS_READ_ACTION_ID_V1, approval: { result: 'required' },
    title: 'Read Home Economics analysis',
    description: 'Read one period analysis as a Home owner: payer count, recorded plan with the subscriptions that started, ended and still pay each month, signup cohort, Account losses or alerts.',
    inputHints: { description: 'See the Home’s paying Accounts, started and ended subscriptions, signups, Account losses or alerts for the selected period.', fields: [], },
    safety: 'safe', sideEffectClass: 'read',
    cliPath: ['home', 'economics', 'analysis', 'read'], path: '/v1/home/economics/analysis',
    inputSchema: HomeEconomicsAnalysisInputV1Schema, outputSchema: HomeEconomicsAnalysisV1Schema,
  }),
  homeDomainActionRow({
    id: HOME_ECONOMICS_PERIOD_READ_ACTION_ID_V1, approval: { result: 'required' },
    title: 'Read Home Economics period',
    description: 'Read owner-only revenue and cost totals for a selected period and optional Account. The Home checks owner access.',
    safety: 'safe', sideEffectClass: 'read',
    cliPath: ['home', 'economics', 'period', 'read'], path: '/v1/home/economics/period',
    inputSchema: HomeEconomicsPeriodInputV1Schema, outputSchema: HomeEconomicsPeriodV1Schema,
    inputHints: { description: 'Read owner-only revenue and cost totals for a selected period and optional Account. The Home checks owner access.', fields: [
      { path: 'fromDay', title: 'From day', widget: 'text', required: true },
      { path: 'toDay', title: 'To day', widget: 'text', required: true },
      { path: 'accountId', title: 'Account ID', widget: 'text' },
      { path: 'voiceConversationId', title: 'Hosted Voice conversation ID', widget: 'text' },
    ] },
  }),
  homeDomainActionRow({
    id: HOME_ECONOMICS_RATES_READ_ACTION_ID_V1, approval: { result: 'required' },
    title: 'Read Home cost rates', description: 'Read the Home’s cost rate card and its previous versions.',
    inputHints: { description: 'Read the Home’s cost rate card and its previous versions.', fields: [], },
    safety: 'safe', sideEffectClass: 'read',
    cliPath: ['home', 'economics', 'rates', 'read'], path: '/v1/home/economics/rates/read',
    inputSchema: HomeEconomicsRatesReadInputV1Schema, outputSchema: HomeEconomicsRatesV1Schema,
  }),
  homeDomainActionRow({
    id: HOME_ECONOMICS_RATES_APPLY_ACTION_ID_V1, approval: { result: 'required' },
    title: 'Save Home cost rates', description: 'Append a new cost rate card after checking its previous version.',
    inputHints: { description: 'Append a new cost rate card after checking its previous version.', fields: [], },
    safety: 'danger', sideEffectClass: 'write', changesAccount: true,
    cliPath: ['home', 'economics', 'rates', 'apply'], path: '/v1/home/economics/rates/apply',
    inputSchema: HomeEconomicsRatesApplyInputV1Schema, outputSchema: HomeEconomicsRatesV1Schema,
  }),
  homeDomainActionRow({
    id: HOME_ECONOMICS_FIXED_COSTS_READ_ACTION_ID_V1, approval: { result: 'required' },
    title: 'Read Home fixed costs', description: 'Read editable fixed and acquisition costs for a selected month.',
    inputHints: { description: 'Read editable fixed and acquisition costs for a selected month.', fields: [], },
    safety: 'safe', sideEffectClass: 'read',
    cliPath: ['home', 'economics', 'fixed-costs', 'read'], path: '/v1/home/economics/fixed-costs/read',
    inputSchema: HomeEconomicsFixedCostsReadInputV1Schema, outputSchema: HomeEconomicsFixedCostsV1Schema,
  }),
  homeDomainActionRow({
    id: HOME_ECONOMICS_FIXED_COSTS_APPLY_ACTION_ID_V1, approval: { result: 'required' },
    title: 'Save Home fixed costs', description: 'Set or remove a fixed or acquisition cost by its entry ID.',
    inputHints: { description: 'Save or remove the selected fixed or acquisition cost.', fields: [], },
    safety: 'danger', sideEffectClass: 'write', changesAccount: true,
    cliPath: ['home', 'economics', 'fixed-costs', 'apply'], path: '/v1/home/economics/fixed-costs/apply',
    inputSchema: HomeEconomicsFixedCostsApplyInputV1Schema, outputSchema: HomeEconomicsFixedCostsApplyResultV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.plans.editor.read', approval: { result: 'required' },
    title: 'Read Home Plans editor', description: 'Read catalog defaults and live Home plan limits.',
    inputHints: { description: 'Read catalog defaults and live Home plan limits.', fields: [], },
    safety: 'safe', sideEffectClass: 'read',
    cliPath: ['home', 'plans', 'editor', 'read'], path: '/v1/home/plans/editor/read',
    inputSchema: HomePlansEditorReadInputV1Schema, outputSchema: HomePlansEditorReadV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.plans.editor.preview', approval: { result: 'required' },
    title: 'Preview Home Plans changes', description: 'Count affected Accounts and Always-On capacity before Apply.',
    inputHints: { description: 'Count affected Accounts and Always-On capacity before Apply.', fields: PLANS_EDITOR_FIELDS, },
    safety: 'safe', sideEffectClass: 'read',
    cliPath: ['home', 'plans', 'editor', 'preview'], path: '/v1/home/plans/editor/preview',
    inputSchema: HomePlansEditorPreviewInputV1Schema, outputSchema: HomePlansEditorPreviewV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.plans.editor.apply', approval: { result: 'required' },
    title: 'Apply Home Plans changes', description: 'Set live or scheduled Home plan limits with revision safety.',
    inputHints: { description: 'Save changes to current or scheduled Home plan limits.', fields: PLANS_EDITOR_FIELDS, },
    safety: 'danger', sideEffectClass: 'write', changesAccount: true,
    cliPath: ['home', 'plans', 'editor', 'apply'], path: '/v1/home/plans/editor/apply',
    inputSchema: HomePlansEditorApplyInputV1Schema, outputSchema: HomePlansEditorReadV1Schema,
  }),
]) satisfies readonly PreNormalizedActionSpec[];
}

function createHomeComputeActionSpecs() {
  return Object.freeze([
  homeDomainActionRow({
    id: 'home.compute.get', approval: { result: 'required' },
    title: 'Get compute providers', description: 'Read the providers this Home makes computers with, their use this month and who may use them. Keys report presence only.',
    inputHints: { description: 'See the providers this Home makes computers with, their use this month and who may use them.', fields: [], },
    safety: 'safe', sideEffectClass: 'read',
    cliPath: ['home', 'compute', 'get'], path: '/v1/home/compute/get',
    inputSchema: HomeComputeGetInputV1Schema, outputSchema: HomeComputeReadV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.compute.providers.set', approval: { result: 'required' },
    title: 'Save compute providers', description: 'Save the start order, state and limits of the connected compute providers.',
    inputHints: { description: 'Save the start order, state and limits of the connected compute providers.', fields: [
      approvalField('expectedRevision', 'Expected revision', { widget: 'integer', required: true }),
      approvalField('providers', 'Providers', { widget: 'json', required: true }),
    ] },
    safety: 'danger', sideEffectClass: 'write', changesAccount: true,
    cliPath: ['home', 'compute', 'providers', 'set'], path: '/v1/home/compute/providers/set',
    inputSchema: HomeComputeProvidersSetInputV1Schema, outputSchema: HomeComputeReadV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.compute.providers.connect', approval: { result: 'required' },
    title: 'Connect a compute provider', description: 'Check a key at its provider and add the provider at the end of the start order.',
    approvalInputCustody: 'live_only', projectObservationInput: redactObservationInputPaths('key', 'configuration', 'brokerJob'),
    inputHints: { description: 'Check the key at the provider and let this Home make computers there.', fields: [
      approvalField('expectedRevision', 'Expected revision', { widget: 'integer', required: true }),
      approvalField('provider.pluginId', 'Provider plugin', { required: true }),
      approvalField('provider.localId', 'Provider', { required: true }),
      approvalField('key', 'Key', { widget: 'secret', required: true }),
      approvalField('configuration', 'Provider settings', { widget: 'json' }),
    ] },
    safety: 'danger', sideEffectClass: 'danger', changesAccount: true,
    cliPath: ['home', 'compute', 'providers', 'connect'], path: '/v1/home/compute/providers/connect',
    inputSchema: HomeComputeProviderConnectInputV1Schema, outputSchema: HomeComputeReadV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.compute.providers.key.replace', approval: { result: 'required' },
    title: 'Replace a compute provider key', description: 'Check a new key at the provider, make sure it knows the computers already there, and use it from now on.',
    approvalInputCustody: 'live_only', projectObservationInput: redactObservationInputPaths('key', 'configuration', 'brokerJob'),
    inputHints: { description: 'Use a new key for this provider. It must belong to the same provider account.', fields: [
      approvalField('expectedRevision', 'Expected revision', { widget: 'integer', required: true }),
      approvalField('providerId', 'Provider ID', { required: true }),
      approvalField('key', 'Key', { widget: 'secret', required: true }),
      approvalField('configuration', 'Provider settings', { widget: 'json' }),
    ] },
    safety: 'danger', sideEffectClass: 'danger', changesAccount: true,
    cliPath: ['home', 'compute', 'providers', 'key', 'replace'], path: '/v1/home/compute/providers/key/replace',
    inputSchema: HomeComputeProviderKeyReplaceInputV1Schema, outputSchema: HomeComputeReadV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.compute.providers.remove', approval: { result: 'required' }, irreversible: true,
    approvalInputCustody: 'live_only', projectObservationInput: redactObservationInputPaths('withdrawal', 'abandonment'),
    title: 'Remove a compute provider', description: 'Remove a provider that has no computers left and delete its stored key. Nothing changes at the provider.',
    inputHints: { description: 'Remove this provider and delete its stored key. Nothing changes at the provider.', fields: [
      approvalField('expectedRevision', 'Expected revision', { widget: 'integer', required: true }),
      approvalField('providerId', 'Provider ID', { required: true }),
    ] },
    safety: 'danger', sideEffectClass: 'danger', changesAccount: true,
    cliPath: ['home', 'compute', 'providers', 'remove'], path: '/v1/home/compute/providers/remove',
    inputSchema: HomeComputeProviderRemoveInputV1Schema, outputSchema: HomeComputeReadV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.compute.access.set', approval: { result: 'required' },
    title: 'Set who may use this Home’s computers', description: 'Choose who can start computers this Home pays for, and the limits for each person. On a Home with plans, plans decide.',
    inputHints: { description: 'Choose who can start computers this Home pays for, and the limits for each person.', fields: [
      approvalField('expectedRevision', 'Expected revision', { widget: 'integer', required: true }),
      approvalField('access.who', 'Who can use them', { required: true }),
      approvalField('access.machinesAtOncePerPerson', 'Computers at once per person', { widget: 'integer' }),
      approvalField('access.standardHoursPerPersonPerMonth', 'Hours per person each month', { widget: 'integer' }),
    ] },
    safety: 'danger', sideEffectClass: 'write', changesAccount: true,
    cliPath: ['home', 'compute', 'access', 'set'], path: '/v1/home/compute/access/set',
    inputSchema: HomeComputeAccessSetInputV1Schema, outputSchema: HomeComputeReadV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.compute.machines.list', approval: { result: 'required' },
    title: 'List running Home computers', description: 'Page the computers this Home pays for that are on, with their person, provider and size.',
    inputHints: { description: 'See the computers this Home pays for that are on.', fields: [], },
    safety: 'safe', sideEffectClass: 'read',
    cliPath: ['home', 'compute', 'machines', 'list'], path: '/v1/home/compute/machines/list',
    inputSchema: HomeComputeMachinesListInputV1Schema, outputSchema: HomeComputeMachinesListResultV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.compute.machines.stop', sessionAllowedOutcome: false, approval: { result: 'required' },
    title: 'Stop a Home computer', description: 'Stop one computer this Home pays for. Its files stay and its person can start it again.',
    inputHints: { description: 'Stop this computer now. Its files stay and its person can start it again.', fields: [
      approvalField('managedId', 'Computer ID', { required: true }),
    ] },
    safety: 'danger', sideEffectClass: 'write', changesAccount: true,
    cliPath: ['home', 'compute', 'machines', 'stop'], path: '/v1/home/compute/machines/stop',
    inputSchema: HomeComputeMachineStopInputV1Schema, outputSchema: HomeComputeMachineStopResultV1Schema,
  }),
]) satisfies readonly PreNormalizedActionSpec[];
}

function createHomeOperationsActionSpecs() {
  return Object.freeze([
  homeDomainActionRow({
    id: HOME_BILLING_QUEUE_LIST_ACTION_ID_V1, approval: {result: 'required'},
    title: 'List Billing Queue', description: 'Review billing issues and provider recovery for Home Accounts.',
    inputHints: { description: 'Review billing issues and provider recovery for Home Accounts.', fields: [], },
    safety: 'safe', sideEffectClass: 'read',
    cliPath: ['home', 'billing', 'queue', 'list'], path: '/v1/home/billing/queue/list',
    inputSchema: HomeBillingQueueListInputV1Schema, outputSchema: HomeBillingQueueListResultV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.billing.plan.set', approval: {result: 'required'},
    title: 'Set Billing Plan', description: 'Set endsAt (null for no end) for a grant. For a paid change set effectiveAt and carry reviewedSource from home.billing.people.get: polarSubscriptionId as subscriptionId, and planId, interval (month if absent), endsAt and renews from the Polar payer in providerPlans.',
    inputHints: { description: 'Grant a plan or change a confirmed Polar plan.', fields: [], },
    safety: 'danger', sideEffectClass: 'write', changesAccount: true,
    cliPath: ['home', 'billing', 'plan', 'set'], path: '/v1/home/billing/plan/set',
    inputSchema: HomeBillingPlanSetInputV1Schema, outputSchema: HomeBillingPlanSetResultV1Schema,
  }),
  homeDomainActionRow({
    id: HOME_BILLING_PLAN_CANCEL_ACTION_ID_V1, approval: {result: 'required'},
    title: 'Cancel Billing Plan', description: 'Cancel one person’s Polar subscription or revoke a Home grant.',
    inputHints: { description: 'Cancel one person’s Polar subscription or revoke a Home grant. For a Polar subscription, pass subscriptionId: the polarSubscriptionId from home.billing.people.get.', fields: [], },
    safety: 'danger', sideEffectClass: 'write', changesAccount: true,
    cliPath: ['home', 'billing', 'plan', 'cancel'], path: '/v1/home/billing/plan/cancel',
    inputSchema: HomeBillingPlanCancelInputV1Schema, outputSchema: HomeBillingPlanCancelResultV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.billing.credits.adjust', approval: {result: 'required'},
    title: 'Adjust Purchased Credits', description: 'Correct one person’s purchased Voice or Sandbox balance.',
    inputHints: { description: 'Correct one person’s purchased Voice or Sandbox balance.', fields: [], },
    safety: 'danger', sideEffectClass: 'write', changesAccount: true,
    cliPath: ['home', 'billing', 'credits', 'adjust'], path: '/v1/home/billing/credits/adjust',
    inputSchema: HomeBillingCreditsAdjustInputV1Schema, outputSchema: HomeBillingCreditsAdjustResultV1Schema,
  }),
  homeDomainActionRow({
    id: HOME_BILLING_RESYNC_ACTION_ID_V1, approval: {result: 'required'},
    title: 'Resync Billing', description: 'Refresh billing from configured providers for one Account or the provider issues in the Billing Queue.',
    inputHints: { description: 'Refresh billing from configured providers for one Account or the provider issues in the Billing Queue.', fields: [], },
    safety: 'danger', sideEffectClass: 'write', changesAccount: true,
    cliPath: ['home', 'billing', 'resync'], path: '/v1/home/billing/resync',
    inputSchema: HomeBillingResyncActionInputV1Schema, outputSchema: HomeBillingResyncActionResultV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.billing.reset.grant', approval: {result: 'required'},
    title: 'Grant Usage Reset', description: 'Extend one person’s current period allowance.',
    inputHints: { description: 'Extend one person’s current period allowance.', fields: [], },
    safety: 'danger', sideEffectClass: 'write', changesAccount: true,
    cliPath: ['home', 'billing', 'reset', 'grant'], path: '/v1/home/billing/reset/grant',
    inputSchema: HomeBillingResetGrantInputV1Schema, outputSchema: HomeBillingResetGrantResultV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.billing.reset.token.issue', sessionAllowedOutcome: false, approval: {result: 'required'},
    title: 'Issue Usage Reset Token', description: 'Issue a reset token for one person to redeem.',
    inputHints: { description: 'Issue a reset token for one person to redeem.', fields: [], },
    safety: 'danger', sideEffectClass: 'write', changesAccount: true,
    cliPath: ['home', 'billing', 'reset', 'token', 'issue'], path: '/v1/home/billing/reset/token/issue',
    inputSchema: HomeBillingResetTokenIssueInputV1Schema, outputSchema: HomeBillingResetTokenIssueResultV1Schema,
    // Whoever holds the token can redeem it, so only the person who approved receives it.
    approvalResultCustody: 'live_only', projectObservationOutput: redactObservationInputPaths('token'),
  }),
  homeDomainActionRow({
    id: 'home.billing.bulk.preview', approval: {result: 'required'},
    title: 'Preview Billing Bulk Grant', description: 'Count everyone matching a billing filter.',
    inputHints: { description: 'Count everyone matching a billing filter.', fields: [], },
    safety: 'safe', sideEffectClass: 'read',
    cliPath: ['home', 'billing', 'bulk', 'preview'], path: '/v1/home/billing/bulk/preview',
    inputSchema: HomeBillingBulkInputV1Schema, outputSchema: HomeBillingBulkPreviewResultV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.billing.bulk.apply', approval: {result: 'required'},
    title: 'Apply Billing Bulk Grant', description: 'Grant allowance to the whole filtered selection.',
    inputHints: { description: 'Grant an allowance to every Account matching the selected billing filter.', fields: [], },
    safety: 'danger', sideEffectClass: 'write', changesAccount: true,
    cliPath: ['home', 'billing', 'bulk', 'apply'], path: '/v1/home/billing/bulk/apply',
    inputSchema: HomeBillingBulkApplyInputV1Schema, outputSchema: HomeBillingBulkApplyResultV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.accounts.search', approval: {result: 'required'},
    title: 'Search Home Accounts',
    description: 'Resolve people for an exact Home or Team scope without reading Home administration.',
    safety: 'safe',
    sideEffectClass: 'read',
    cliPath: ['home', 'accounts', 'search'],
    path: '/v1/home/accounts/search',
    inputSchema: HomeAccountSearchInputV1Schema,
    outputSchema: HomeAccountSearchResultV1Schema,
    inputHints: { description: 'Find people in the selected Home or Team.', fields: [
      approvalField('query', 'Search query', { required: true }),
      approvalField('scope.kind', 'Scope', { required: true }),
      approvalField('scope.teamId', 'Team ID'),
    ] },
  }),
  homeDomainActionRow({
    id: 'home.accounts.get', returnsContent: 'none', approval: {result: 'required'},
    approvalPresentation: HOME_ACCOUNT_APPROVAL,
    title: 'Get Home Account',
    description: 'Read one person as Home administration sees them: role, status, sign-in facts, Teams, counts and recent administration events.',
    safety: 'safe',
    sideEffectClass: 'read',
    cliPath: ['home', 'accounts', 'get'],
    path: '/v1/home/accounts/get',
    inputSchema: HomeAccountGetInputV1Schema,
    outputSchema: HomeAccountDetailV1Schema,
    inputHints: { description: 'Read one person as Home administration sees them: role, status, sign-in facts, Teams, counts and recent administration events.', fields: [ACCOUNT_ID_FIELD,
      approvalField('includeDisableImpact', 'Include encrypted Team items that disabling would lock', { widget: 'boolean' })] },
  }),
  homeDomainActionRow({
    id: 'home.accounts.role.set', approval: {result: 'required'},
    approvalPresentation: HOME_ACCOUNT_APPROVAL,
    approvalPolicy: { uiConfirmation: 'direct' },
    title: 'Set Home role',
    description: 'Change one Account\'s Home role. The Home enforces its last-owner invariant.',
    safety: 'danger',
    sideEffectClass: 'danger', changesAccount: true,
    cliPath: ['home', 'accounts', 'role', 'set'],
    path: '/v1/home/accounts/role/set',
    inputSchema: HomeAccountRoleSetInputV1Schema,
    outputSchema: HomeAccountRowV1Schema,
    inputHints: { description: 'Change an Account’s role on this Home while keeping at least one active owner.', fields: [
      ACCOUNT_ID_FIELD,
      approvalField('homeRole', 'Home role', { required: true }),
    ] },
  }),
  homeDomainActionRow({
    id: 'home.accounts.disable', approval: {result: 'required'},
    approvalPresentation: HOME_ACCOUNT_APPROVAL,
    approvalPolicy: { uiConfirmation: 'policy' },
    title: 'Disable Home Account',
    description: 'Place one Account on a reversible hold, ending its access to this Home.',
    safety: 'danger',
    sideEffectClass: 'danger', changesAccount: true,
    cliPath: ['home', 'accounts', 'disable'],
    path: '/v1/home/accounts/disable',
    inputSchema: HomeAccountTargetInputV1Schema,
    outputSchema: HomeAccountRowV1Schema,
    inputHints: { description: 'Place one Account on a reversible hold, ending its access to this Home.', fields: [ACCOUNT_ID_FIELD] },
  }),
  homeDomainActionRow({
    id: 'home.accounts.enable', approval: {result: 'required'},
    approvalPresentation: HOME_ACCOUNT_APPROVAL,
    approvalPolicy: { uiConfirmation: 'direct' },
    title: 'Re-enable Home Account',
    description: 'Lift a reversible hold and restore one Account\'s access to this Home.',
    safety: 'danger',
    sideEffectClass: 'danger', changesAccount: true,
    cliPath: ['home', 'accounts', 'enable'],
    path: '/v1/home/accounts/enable',
    inputSchema: HomeAccountTargetInputV1Schema,
    outputSchema: HomeAccountRowV1Schema,
    inputHints: { description: 'Lift a reversible hold and restore one Account\'s access to this Home.', fields: [ACCOUNT_ID_FIELD] },
  }),
  homeDomainActionRow({
    id: HOME_ACCOUNTS_DELETE_ACTION_ID_V1, approval: {result: 'required'},
    confirmVerb: { key: 'common.delete', fallback: 'Delete' }, irreversible: true,
    title: 'Delete Home Account',
    description: 'Erase one Account through the Home\'s single erasure owner. Incomplete cleanup is reported explicitly.',
    safety: 'danger',
    sideEffectClass: 'danger', changesAccount: true,
    cliPath: ['home', 'accounts', 'delete'],
    path: '/v1/home/accounts/delete',
    inputSchema: HomeAccountDeleteInputV1Schema,
    outputSchema: HomeAccountDeleteResultV1Schema,
    sessionAllowedOutcome: sessionAllowedReceipt(HomeAccountDeleteResultV1Schema, projectAccountErasureHistory),
    accountAuthorityRetirementStatuses: ['deleted', 'disabled_pending_completion'],
    inputHints: { description: 'Delete the selected Account from this Home.', fields: [ACCOUNT_ID_FIELD] },
    approvalPresentation: {
      summary: () => null,
      referenceForField: (path, value) => path === 'managedResourceDispositions.[].managedId' && typeof value === 'string'
        ? { kind: 'managedMachine', id: value, unavailableWithoutName: true }
        : HOME_ACCOUNT_APPROVAL.referenceForField(path, value, undefined),
      inputHints: { fields: [
        ACCOUNT_ID_FIELD,
        approvalField('managedResourceDispositions', 'Managed resource dispositions', { widget: 'json' }),
      ] },
    },
  }),
  homeDomainActionRow({
    id: 'home.accounts.signOutEverywhere', approval: {result: 'required'},
    approvalPresentation: HOME_ACCOUNT_APPROVAL,
    irreversible: true,
    title: 'Sign a Home Account out everywhere',
    description: 'End every signed-in session of one Account. API tokens stay valid until the Account is disabled.',
    safety: 'danger',
    sideEffectClass: 'danger', changesAccount: true,
    cliPath: ['home', 'accounts', 'sign-out-everywhere'],
    path: '/v1/home/accounts/sign-out-everywhere',
    inputSchema: HomeAccountTargetInputV1Schema,
    outputSchema: HomeAccountRowV1Schema,
    inputHints: { description: 'End every signed-in session of one Account. API tokens stay valid until the Account is disabled.', fields: [ACCOUNT_ID_FIELD] },
  }),
  homeDomainActionRow({
    id: 'home.policy.set', approval: {result: 'required'},
    mcp: true,
    voiceClientToolName: 'home_policy_set',
    approvalPolicy: {
      uiConfirmation: 'direct',
      // Governance edits are reversible; letting anyone create an account keeps its inline question.
      uiConfirmationForInput: (input) => !HomeGovernancePolicySetInputV1Schema.safeParse(input).success,
      // Letting anyone create an account is the person's decision, also when an Agent asks (TH owner 2026-11-20): a request that
      // carries the widening confirmation always asks a person, whatever standing consent says.
      // Whether the change does that stays with the Home policy owner, which refuses an unconfirmed one.
      deciderRequirementForInput: (input) => typeof input === 'object' && input !== null
        && 'confirmWidening' in input && input.confirmWidening === true ? 'person' as const : undefined,
    },
    // The default approval profile decides what later Sessions may do without asking. This save replaces
    // the stored defaults, so leaving the profile out removes it.
    permissionChangingForInput: input => readRecord(input).sessionDefaults !== undefined,
    title: 'Set Home policy',
    description: 'Update this Home\'s governance policy against the revision the caller last read.',
    safety: 'danger',
    sideEffectClass: 'danger', changesAccount: true,
    cliPath: ['home', 'policy', 'set'],
    path: '/v1/home/policy/set',
    inputSchema: HomeGovernancePolicySetInputV1Schema,
    outputSchema: HomeGovernancePolicyProjectionV1Schema,
    inputHints: { description: 'Save the reviewed changes to this Home’s policies.', fields: HOME_POLICY_FIELDS },
    approvalPresentation: {
      summary: () => null,
      clearInputPaths: ['sessionDefaults'],
      // The save replaces the stored defaults, so what it leaves out goes.
      absentInputPaths: ['sessionDefaults.approvalProfileId', 'sessionDefaults.[]'],
      inputHints: { fields: HOME_POLICY_FIELDS.map(field => {
        if (field.path === 'sessionDefaults') return { ...field, title: 'settingsAgents.detailPage.sessionDefaultsTitle' };
        if (field.path !== TEAM_PROVIDER_KINDS_PATH) return field;
        const { listSeparator: _listSeparator, ...reviewField } = field;
        return { ...reviewField, widget: 'multiselect', options: Object.entries(MANAGED_IDENTITY_PROVIDER_KIND_LABELS)
          .map(([value, label]) => ({ value, label })) };
      }) },
      referenceForField: (path, value, _input, parent) => {
        if (path === 'sessionDefaults.approvalProfileId') return readDefaultsProfileApprovalReference(value, 'notSetForHome');
        if (path === 'sessionDefaults.[]') return readReplacedDefaultsApprovalReference(value, parent);
        return readDefaultsPlacementApprovalReference(path, value, parent);
      },
    },
  }),
  homeDomainActionRow({
    id: 'home.settings.get', returnsContent: 'none', mcp: true, approval: {result: 'required'},
    title: 'Get Home settings',
    description: 'Read the effective server configuration of this Home with each value\'s source. Secrets report presence only.',
    inputHints: { description: 'Read the effective server configuration of this Home with each value\'s source. Secrets report presence only.', fields: [], },
    safety: 'safe',
    sideEffectClass: 'read',
    cliPath: ['home', 'settings', 'get'],
    path: '/v1/home/settings/get',
    inputSchema: HomeSettingsGetInputV1Schema,
    outputSchema: HomeSettingsProjectionV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.settings.set', approval: {result: 'required'},
    mcp: true,
    approvalPolicy: {
      uiConfirmation: 'direct',
      // Ordinary values are reversible. Write-only secrets and discarded
      // pending restart values cannot be recovered through the settings UI.
      uiConfirmationForInput: (input) => {
        const parsed = HomeSettingsSetInputV1Schema.safeParse(input);
        if (!parsed.success) return true;
        const { values, secrets, discardPendingRestart } = parsed.data;
        const name = values.HAPPIER_HOME_DISPLAY_NAME;
        return (secrets !== undefined && Object.keys(secrets).length > 0) || discardPendingRestart === true
          || Object.keys(values).length === 0
          || (Object.hasOwn(values, 'HAPPIER_HOME_DISPLAY_NAME') && !(typeof name === 'string' || name === null));
      },
    },
    title: 'Set Home settings',
    description: 'Store Home setting values against the revision the caller last read. A deployment env value still wins; restart settings apply at the next server start.',
    safety: 'danger',
    sideEffectClass: 'danger', changesAccount: true,
    cliPath: ['home', 'settings', 'set'],
    path: '/v1/home/settings/set',
    inputSchema: HomeSettingsSetInputV1Schema,
    outputSchema: HomeSettingsProjectionV1Schema,
    approvalInputCustody: 'live_only',
    projectObservationInput: redactObservationInputPaths('secrets'),
    approvalPresentation: { summary: () => null,
      homeSettingMapInputPaths: ['values'],
      inputSchema: lazyZodSchema(() => z.omit(HomeSettingsSetInputV1Schema, { secrets: true })),
      projectInput: redactObservationInputPaths('secrets'),
    },
    inputHints: { description: 'Save the selected Home settings. Settings that require a restart apply on the next server start.', fields: [
      approvalField('expectedRevision', 'Expected revision', { widget: 'integer', required: true }),
      approvalField('discardPendingRestart', 'Discard changes that wait for a restart', { widget: 'boolean' }),
      ...Object.values(SERVER_CONFIG_REGISTRY_BASE).filter(entry => entry.sensitivity === 'secret' && entry.editable === 'home')
        .map(entry => ({ path: `secrets.${entry.key}.replace`, title: entry.key, widget: 'secret' as const, required: true,
          visibleWhen: { op: 'and' as const, all: [
            { op: 'truthy' as const, path: `secrets.${entry.key}` },
            { op: 'not' as const, predicate: { op: 'truthy' as const, path: `secrets.${entry.key}.clear` } },
          ] },
        })),
    ] },
  }),
  homeDomainActionRow({
    id: 'home.mailDelivery.get', approval: {result: 'required'},
    title: 'Get Home mail readiness',
    description: 'Read whether this Home can send mail: a configured transport and a buildable link.',
    inputHints: { description: 'Check whether this Home has the mail configuration needed to send Account links.', fields: [], },
    safety: 'safe',
    sideEffectClass: 'read',
    cliPath: ['home', 'mail-delivery', 'get'],
    path: '/v1/home/mail-delivery/get',
    inputSchema: HomeMailDeliveryGetInputV1Schema,
    outputSchema: HomeMailDeliveryReadinessV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.mailDelivery.test', approval: {result: 'required'},
    confirmVerb: { key: 'common.send', fallback: 'Send' },
    approvalPolicy: { uiConfirmation: 'direct' },
    titleKey: "homeGovernance.email.test",
    title: 'Send a test email',
    description: 'Send a fixed test message through this Home\'s mail settings. A failure reports its class only.',
    safety: 'danger',
    sideEffectClass: 'external', changesAccount: true,
    cliPath: ['home', 'mail-delivery', 'test'],
    path: '/v1/home/mail-delivery/test',
    inputSchema: HomeMailDeliveryTestInputV1Schema,
    outputSchema: HomeMailDeliveryTestResultV1Schema,
    inputHints: { description: 'Send a fixed test message through this Home\'s mail settings. A failure reports its class only.', fields: [approvalField('to', 'Send to', { required: true })] },
  }),
  homeDomainActionRow({
    id: 'home.mtls.test',
    mcp: true,
    approval: { result: 'required' },
    approvalPolicy: { agentDefault: 'authority' },
    title: 'Test certificate sign-in',
    description: 'Check the certificate presented on this connection against the saved Home setup.',
    safety: 'safe',
    sideEffectClass: 'read',
    cliPath: ['home', 'mtls', 'test'],
    path: '/v1/home/mtls/test',
    inputSchema: HomeMtlsTestInputV1Schema,
    outputSchema: HomeMtlsTestResultV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.audit.list', returnsContent: 'none', approval: {result: 'required'},
    title: 'List Home administration activity',
    description: 'Page through this Home\'s administration events, newest first, optionally about one target.',
    inputHints: { description: 'Page through this Home\'s administration events, newest first, optionally about one target.', fields: [
      { path: 'targetId', title: 'Target id', widget: 'text' },
      { path: 'billingHistory', title: 'Billing history of one Account', widget: 'boolean' },
      { path: 'limit', title: 'Limit', widget: 'integer' },
      { path: 'cursor', title: 'Cursor', widget: 'text' },
    ] },
    safety: 'safe',
    sideEffectClass: 'read',
    cliPath: ['home', 'audit', 'list'],
    path: '/v1/home/audit/list',
    inputSchema: HomeAuditListInputV1Schema,
    outputSchema: HomeAuditListResultV1Schema,
    // Audit filters accept identifiers across target kinds without naming a kind.
    approvalPresentation: { technicalInputPaths: ['targetId', 'cursor'] },
  }),
  homeDomainActionRow({
    id: 'home.reachability.get', approval: {result: 'required'},
    title: 'Get how this Home is reached',
    description: 'Read the effective public and web-app addresses with their sources, the hosting computer\'s access method when known, and the direct-connection state.',
    inputHints: { description: 'Read the effective public and web-app addresses with their sources, the hosting computer\'s access method when known, and the direct-connection state.', fields: [], },
    safety: 'safe',
    sideEffectClass: 'read',
    cliPath: ['home', 'reachability', 'get'],
    path: '/v1/home/reachability/get',
    inputSchema: HomeReachabilityGetInputV1Schema,
    outputSchema: HomeReachabilityV1Schema,
  }),
  homeDomainActionRow({
    id: 'home.reachability.iroh.set', approval: {result: 'required'},
    approvalPolicy: {
      uiConfirmation: 'direct',
      // Enable is reversible; disable permanently retires the current identity.
      uiConfirmationForInput: (input) => {
        const parsed = HomeReachabilityIrohSetInputV1Schema.safeParse(input);
        return !parsed.success || parsed.data.mode === 'disabled';
      },
    },
    title: 'Turn direct connections on or off',
    description: 'Turning direct (Iroh) connections off retires the current direct-connection identity for good; turning them on creates a new one. Addresses and sign-ins stay the same.',
    safety: 'danger',
    sideEffectClass: 'danger', changesAccount: true,
    cliPath: ['home', 'reachability', 'iroh', 'set'],
    path: '/v1/home/reachability/iroh/set',
    inputSchema: HomeReachabilityIrohSetInputV1Schema,
    outputSchema: HomeReachabilityV1Schema,
    inputHints: { description: 'Turning direct (Iroh) connections off retires the current direct-connection identity for good; turning them on creates a new one. Addresses and sign-ins stay the same.', fields: [approvalField('mode', 'Direct connections', { required: true })] },
  }),
  homeDomainActionRow({
    id: 'home.retention.dryRun', approval: {result: 'required'},
    title: 'Run a retention dry run',
    description: 'Run one retention sweep of this Home\'s current rules without deleting anything, and report what each domain would delete.',
    inputHints: { description: 'Preview what the Home’s current retention rules would delete without applying them.', fields: [], },
    safety: 'safe',
    sideEffectClass: 'read',
    cliPath: ['home', 'retention', 'dry-run'],
    path: '/v1/home/retention/dry-run',
    inputSchema: HomeRetentionDryRunInputV1Schema,
    outputSchema: HomeRetentionDryRunResultV1Schema,
  }),
]) satisfies readonly PreNormalizedActionSpec[];
}

// Separate lists keep each one within the compiler's serialization limit (TS7056).
export const HOME_GOVERNANCE_ACTION_SPECS: ActionSpecArrayConcat<readonly [
  ReturnType<typeof createHomeGovernanceActionSpecs>,
  ReturnType<typeof createHomeComputeActionSpecs>,
  ReturnType<typeof createHomeOperationsActionSpecs>,
]> = lazyActionSpecArray(() => Object.freeze([
  ...createHomeGovernanceActionSpecs(),
  ...createHomeComputeActionSpecs(),
  ...createHomeOperationsActionSpecs(),
] as const));
