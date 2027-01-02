import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { CONNECTED_SERVICES_CATALOG_LIST_ACTION_ID_V1, CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1 } from '../../connect/configurationActionIdsV1.js';
import type { ActionInputFieldHint, PreNormalizedActionSpec } from '../actionSpecs.js';
import { redactObservationInputPaths } from './observationRedaction.js';
import { CONNECTED_SERVICE_CONFIGURATION_ACTION_INPUT_SCHEMAS_V1 as inputs, CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1 as outputs,
  isConnectedServiceConfigurationMachineRequiredV1 } from '../../connect/configurationActionsV1.js';
import { projectConnectedAccountAuthenticationObservation } from '../../connect/authenticationActionsV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { readBuiltInLegacyConnectedAccountServiceKeyIngress } from '../../connect/connectedServiceBindings.js';
import { CODEX_RESET_LIMIT_OPTION } from './usageResetReview.js';
import { HOST_CONNECTED_ACCOUNT_SERVICE_REF_V1 } from '../../connect/qualifiedConnectedAccountPersistence.js';
import { readRecord } from '../../inputs/inputRecords.js';
import {
  projectConnectedAccountCatalogAgentToolOutput,
  projectConnectedAccountPoolAgentToolOutput,
  projectConnectedAccountsListAgentToolOutput,
} from '../../connect/connectedAccountAgentToolOutput.js';

const common = {
  safety: 'danger', sideEffectClass: 'write', requiredAuthority: 'account_automation', executionPlacement: 'account',
  placements: [], surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
  // The canonical `happier actions invoke <id>` owner invokes this family;
  // no separate convenience-command dispatcher is introduced.
  cli: { commands: [], acceptsServerId: true },
} satisfies Pick<PreNormalizedActionSpec, 'safety' | 'sideEffectClass' | 'requiredAuthority' | 'executionPlacement' | 'placements' | 'surfaces' | 'cli'>;
const { cli: _cli, ...clientOnlyCommon } = common;
const authentication = { ...common, sideEffectClass: 'external',
  surfaces: { ...common.surfaces, voice: true },
  approvalPolicy: { uiConfirmation: 'direct' },
  approvalResultCustody: 'live_only', projectObservationOutput: projectConnectedAccountAuthenticationObservation,
} satisfies Partial<PreNormalizedActionSpec>;
const authenticationMachineField = { path: 'machineId', title: 'Native authentication machine', widget: 'text' } as const;
const authenticationAttemptFields = [{ path: 'attemptId', title: 'Exact authentication attempt', widget: 'text', required: true }] satisfies readonly ActionInputFieldHint[];
const poolServiceIdentityPaths = ['service.pluginId', 'service.localId'] as const;
const poolCreatePresentation = {
  technicalInputPaths: [...poolServiceIdentityPaths, 'group.groupId'],
} satisfies NonNullable<PreNormalizedActionSpec['approvalPresentation']>;
const poolRevisionPresentation = {
  technicalInputPaths: ['expectedGeneration', 'expectedIncarnation', 'expectedRuntimeStateRevision'],
} satisfies NonNullable<PreNormalizedActionSpec['approvalPresentation']>;
const poolPatchPresentation = {
  technicalInputPaths: [...poolRevisionPresentation.technicalInputPaths, ...poolServiceIdentityPaths, 'groupId'],
} satisfies NonNullable<PreNormalizedActionSpec['approvalPresentation']>;
const poolRevisionFields = [
  { path: 'group', title: 'Pool', widget: 'json', required: true },
  { path: 'expectedGeneration', title: 'Expected pool generation', widget: 'text', required: true },
  { path: 'expectedIncarnation', title: 'Expected pool incarnation', widget: 'text' },
  { path: 'expectedRuntimeStateRevision', title: 'Expected runtime revision', widget: 'text' },
] satisfies readonly ActionInputFieldHint[];
const ownedPoolMemberField = (alternative: 'teamCredential' | 'memberKey'): ActionInputFieldHint => ({
  path: 'connectedAccountId', title: 'Connected account id', widget: 'text',
  requiredWhen: { op: 'not', predicate: { op: 'truthy', path: alternative } },
  description: alternative === 'teamCredential' ? 'Use for an owned account, or select a Team credential share.'
    : 'Use for an owned account, or select a borrowed Pool member.',
});
const teamPoolMemberField: ActionInputFieldHint = {
  path: 'teamCredential', title: 'Team credential share', widget: 'json',
  requiredWhen: { op: 'not', predicate: { op: 'truthy', path: 'connectedAccountId' } },
  description: 'Use the Team and credential resource IDs for a shared account.',
};
const borrowedPoolMemberField: ActionInputFieldHint = {
  path: 'memberKey', title: 'Borrowed Pool member key', widget: 'text',
  requiredWhen: { op: 'not', predicate: { op: 'truthy', path: 'connectedAccountId' } },
};
const existingPoolMemberFields = [...poolRevisionFields, ownedPoolMemberField('memberKey'), borrowedPoolMemberField];
const quotaReset = inputs[CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1];
const quotaResetReviewSchema = lazyZodSchema(() => z.extend(quotaReset, { spends: z.literal('one'),
  limit: z.optional(z.enum(['codex_unstated', 'first_available', 'unstated'])), limitCreditId: z.optional(z.string()) }));
/** Codex never says what a credit clears. Claude spends its first available credit when the request names none. */
function projectQuotaResetReview(raw: unknown) {
  const input = quotaReset.parse(raw);
  const service = readBuiltInLegacyConnectedAccountServiceKeyIngress(input.serviceId);
  const is = (id: 'openai-codex' | 'claude-subscription') => service === readBuiltInLegacyConnectedAccountServiceKeyIngress(id);
  return { ...input, spends: 'one' as const, ...(is('openai-codex') ? { limit: 'codex_unstated' as const }
    : input.providerCreditId ? { limitCreditId: input.providerCreditId }
    : { limit: is('claude-subscription') ? 'first_available' as const : 'unstated' as const }) };
}
const quotaResetReview = {
  technicalInputPaths: ['serviceId', 'providerCreditId', 'sourceSnapshotFetchedAtMs'],
  inputSchema: quotaResetReviewSchema, retainInputOnSettlement: true,
  projectInput: projectQuotaResetReview,
  referenceForField: (path, value, input) => {
    if (typeof value !== 'string' || path !== 'profileId' && path !== 'limitCreditId') return undefined;
    const { serviceId, profileId } = input as z.infer<typeof quotaResetReviewSchema>;
    const service = readBuiltInLegacyConnectedAccountServiceKeyIngress(serviceId) ?? serviceId;
    return path === 'profileId' ? { kind: 'connectedAccount', id: value, service }
      : { kind: 'usageResetLimits', id: value, service, accountId: profileId };
  },
  inputHints: { fields: [
    { path: 'profileId', title: 'Account', widget: 'text' },
    { path: 'spends', title: 'Uses', widget: 'select', options: [
      { value: 'one', label: 'One usage reset. It cannot be returned.', labelKey: 'approvals.usageReview.oneReset' }] },
    { path: 'limit', title: 'Limit', widget: 'select', options: [
      CODEX_RESET_LIMIT_OPTION,
      { value: 'first_available', label: 'Uses the first available reset; the limits it clears depend on that reset',
        labelKey: 'approvals.usageReview.firstAvailable' },
      { value: 'unstated', label: 'The provider doesn\'t say which limits this resets', labelKey: 'approvals.usageReview.unstated' }] },
    { path: 'limitCreditId', title: 'Limit', widget: 'text' },
    { path: 'machineId', title: 'Machine', widget: 'text' },
    { path: 'sessionId', title: 'Session', widget: 'text' },
    { path: 'serviceId', title: 'Service', widget: 'text' },
    { path: 'providerCreditId', title: 'Reset credit', widget: 'text' },
    { path: 'sourceSnapshotFetchedAtMs', title: 'Usage read at', widget: 'number' },
  ] },
} satisfies NonNullable<PreNormalizedActionSpec['approvalPresentation']>;
function createConnectedServiceConfigurationActionSpecs() {
  return [
  { ...common, id: 'connectedServices.accounts.credentials.save', changesAccount: true, approval: { result: 'required' }, approvalPolicy: { uiConfirmation: 'direct' },
    title: 'Save connected-account credentials', description: 'Create an Account credential from an explicitly declared direct manual mode without provider authentication or a Machine.',
    approvalInputCustody: 'live_only', projectObservationInput: redactObservationInputPaths('fields'),
    bindings: { mcpToolName: 'connected_services_accounts_credentials_save' }, inputSchema: inputs['connectedServices.accounts.credentials.save'],
    outputSchema: outputs['connectedServices.accounts.credentials.save'], inputHints: { description: 'Save a credential supplied by you for a supported connected service.', fields: [
      { path: 'account', title: 'Account creation target', widget: 'json', required: true },
      { path: 'modeId', title: 'Account-direct manual mode', widget: 'text', required: true },
      { path: 'fields', title: 'Live credential fields', widget: 'json', required: true },
      { path: 'displayName', title: 'Account name', widget: 'text' },
    ] } },
  { ...common, id: 'connectedServices.accounts.list', projectAgentToolOutput: projectConnectedAccountsListAgentToolOutput, approval: { result: 'none' }, safety: 'safe', sideEffectClass: 'read',
    title: 'List connected accounts and pools', description: 'Read saved qualified accounts, pools and credential health from this Account without contacting providers or requiring a Machine.',
    bindings: { mcpToolName: 'connected_services_accounts_list' }, inputSchema: inputs['connectedServices.accounts.list'], outputSchema: outputs['connectedServices.accounts.list'],
    inputHints: { description: 'See saved connected accounts, pools and credential status without contacting providers.', fields: [{ path: 'service', title: 'Service', widget: 'json' }] } },
  { ...common, id: 'connectedServices.accounts.testConnection', approval: { result: 'none' }, safety: 'safe', sideEffectClass: 'read',
    executionPlacementForInput: input => inputs['connectedServices.accounts.testConnection'].parse(input).machineId ? 'machine' : 'account',
    title: 'Test connection', description: 'Check the exact connected account with its service-provided no-usage probe. Services without a probe return a plain unsupported reason.',
    bindings: { mcpToolName: 'connected_services_accounts_test_connection' }, inputSchema: inputs['connectedServices.accounts.testConnection'], outputSchema: outputs['connectedServices.accounts.testConnection'],
    inputHints: { description: 'Check whether the selected account can connect without spending its usage.', fields: [{ path: 'account', title: 'Account', widget: 'json', required: true }, { path: 'machineId', title: 'Selected Machine when native execution is required', widget: 'text' }] } },
  { ...common, id: CONNECTED_SERVICES_CATALOG_LIST_ACTION_ID_V1, projectAgentToolOutput: projectConnectedAccountCatalogAgentToolOutput, approval: { result: 'none' }, safety: 'safe', sideEffectClass: 'read',
    title: 'List connected-service setup choices', description: 'List Account setup choices or describe one qualified service on an exact Machine. For Machine description, select the Machine from inventory and copy the service identity from the Account catalog. The description includes available native sign-in modes, saved account profiles or a typed refusal. Explicit Account refresh retries demanded projections.',
    bindings: { mcpToolName: 'connected_services_catalog_list' }, inputSchema: inputs[CONNECTED_SERVICES_CATALOG_LIST_ACTION_ID_V1], outputSchema: outputs[CONNECTED_SERVICES_CATALOG_LIST_ACTION_ID_V1], inputHints: { description: 'See available services or inspect the sign-in options and saved accounts for a service on a Machine.', fields: [
      { path: 'refresh', title: 'Retry demanded projection reads', widget: 'boolean' },
      { path: 'machineId', title: 'Machine for the selected service', widget: 'select', optionsSourceId: 'sessions.spawn.machines.available' },
      { path: 'service', title: 'Service from the Account catalog', widget: 'json' },
    ] } },
  { ...authentication, id: 'connectedServices.authentication.beginConnect', changesAccount: true, approval: {result: 'required'}, titleKey: "settings.connectAccount", title: 'Connect account', description: 'Begin the exact service authentication mode for this Account, with a Machine when the mode requires native execution. Human OAuth, device and credential steps stay on their live continuation.',
    executionPlacementForInput: input => inputs['connectedServices.authentication.beginConnect'].parse(input).machineId ? 'machine' : 'account',
    bindings: { mcpToolName: 'connected_services_authentication_begin_connect', voiceClientToolName: 'connected_services_authentication_begin_connect' }, inputSchema: inputs['connectedServices.authentication.beginConnect'], outputSchema: outputs['connectedServices.authentication.beginConnect'], inputHints: { description: 'Start connecting an account for the selected service.', fields: [authenticationMachineField,
      { path: 'service', title: 'Service', widget: 'json', required: true }, { path: 'modeId', title: 'Authentication mode', widget: 'text', required: true }, { path: 'expectedConfigurationRevision', title: 'Expected configuration revision', widget: 'text' }] } },
  { ...authentication, id: 'connectedServices.authentication.beginReconnect', changesAccount: true, approval: {result: 'required'}, title: 'Reconnect account', description: 'Begin reconnecting the exact qualified account through its authentication owner, with a Machine when the mode requires native execution.',
    executionPlacementForInput: input => inputs['connectedServices.authentication.beginReconnect'].parse(input).machineId ? 'machine' : 'account',
    bindings: { mcpToolName: 'connected_services_authentication_begin_reconnect', voiceClientToolName: 'connected_services_authentication_begin_reconnect' }, inputSchema: inputs['connectedServices.authentication.beginReconnect'], outputSchema: outputs['connectedServices.authentication.beginReconnect'], inputHints: { description: 'Start signing in again to the selected connected account.', fields: [authenticationMachineField,
      { path: 'account', title: 'Account', widget: 'json', required: true }, { path: 'expectedConfigurationRevision', title: 'Expected configuration revision', widget: 'text' }] } },
  // The yes that started a sign-in covers its following steps: continue, poll, resume, reconcile and cancel.
  { ...authentication, id: 'connectedServices.authentication.continueConnect', changesAccount: true, approval: {result: 'required'}, safety: 'safe', title: 'Continue account connection', description: 'Continue the exact existing attempt after its reviewed configuration changes.',
    bindings: { mcpToolName: 'connected_services_authentication_continue_connect', voiceClientToolName: 'connected_services_authentication_continue_connect' }, inputSchema: inputs['connectedServices.authentication.continueConnect'], outputSchema: outputs['connectedServices.authentication.continueConnect'], inputHints: { description: 'Continue the existing account connection after reviewing its settings.', fields: [...authenticationAttemptFields,
      { path: 'expectedConfigurationRevision', title: 'Expected configuration revision', widget: 'text' }] } },
  { ...authentication, id: 'connectedServices.authentication.submitManual', changesAccount: true, approval: {result: 'required'}, title: 'Submit account credentials', description: 'Submit live-only credentials to the exact manual authentication attempt. Durable approvals and observations retain only the target.',
    approvalInputCustody: 'live_only', projectObservationInput: redactObservationInputPaths('fields'),
    bindings: { mcpToolName: 'connected_services_authentication_submit_manual', voiceClientToolName: 'connected_services_authentication_submit_manual' }, inputSchema: inputs['connectedServices.authentication.submitManual'], outputSchema: outputs['connectedServices.authentication.submitManual'], inputHints: { description: 'Submit your credentials privately to the selected sign-in attempt.', fields: [...authenticationAttemptFields,
      { path: 'fields', title: 'Live credential fields', widget: 'json', required: true }] } },
  { ...authentication, id: 'connectedServices.authentication.completeOAuth', changesAccount: true, approval: {result: 'required'}, title: 'Complete account OAuth', description: 'Deliver the human OAuth callback to the exact attempt. Callback codes and state remain in live-only custody.',
    approvalInputCustody: 'live_only', projectObservationInput: redactObservationInputPaths('completion'),
    bindings: { mcpToolName: 'connected_services_authentication_complete_oauth', voiceClientToolName: 'connected_services_authentication_complete_oauth' }, inputSchema: inputs['connectedServices.authentication.completeOAuth'], outputSchema: outputs['connectedServices.authentication.completeOAuth'], inputHints: { description: 'Finish the selected sign-in after the provider returns to the app.', fields: [...authenticationAttemptFields,
      { path: 'completion', title: 'Live OAuth callback', widget: 'json', required: true }] } },
  { ...authentication, id: 'connectedServices.authentication.pollDevice', changesAccount: true, approval: {result: 'required'}, safety: 'safe', title: 'Check device authentication', description: 'Poll the exact device authentication attempt after its human step.',
    bindings: { mcpToolName: 'connected_services_authentication_poll_device', voiceClientToolName: 'connected_services_authentication_poll_device' }, inputSchema: inputs['connectedServices.authentication.pollDevice'], outputSchema: outputs['connectedServices.authentication.pollDevice'], inputHints: { description: 'Check whether you completed the selected device sign-in.', fields: authenticationAttemptFields } },
  { ...authentication, id: 'connectedServices.authentication.resumeDevice', changesAccount: true, approval: {result: 'required'}, safety: 'safe', title: 'Resume device authentication', description: 'Resume the exact persisted device attempt through its existing lifecycle.',
    bindings: { mcpToolName: 'connected_services_authentication_resume_device', voiceClientToolName: 'connected_services_authentication_resume_device' }, inputSchema: inputs['connectedServices.authentication.resumeDevice'], outputSchema: outputs['connectedServices.authentication.resumeDevice'], inputHints: { description: 'Resume the selected unfinished device sign-in.', fields: authenticationAttemptFields } },
  { ...authentication, id: 'connectedServices.authentication.reconcile', changesAccount: true, approval: {result: 'required'}, safety: 'safe', title: 'Reconcile account authentication', description: 'Verify the outcome of the exact uncertain attempt through its provider-native reconciliation owner.',
    bindings: { mcpToolName: 'connected_services_authentication_reconcile', voiceClientToolName: 'connected_services_authentication_reconcile' }, inputSchema: inputs['connectedServices.authentication.reconcile'], outputSchema: outputs['connectedServices.authentication.reconcile'], inputHints: { description: 'Check the provider to find out whether the selected sign-in succeeded.', fields: authenticationAttemptFields } },
  { ...authentication, id: 'connectedServices.authentication.cancel', changesAccount: true, approval: {result: 'required'}, safety: 'safe', title: 'Cancel account authentication', description: 'Cancel and clean up only the exact authentication attempt.',
    bindings: { mcpToolName: 'connected_services_authentication_cancel', voiceClientToolName: 'connected_services_authentication_cancel' }, inputSchema: inputs['connectedServices.authentication.cancel'], outputSchema: outputs['connectedServices.authentication.cancel'], inputHints: { description: 'Cancel the selected sign-in attempt and clear its temporary state.', fields: authenticationAttemptFields } },
  { ...authentication, id: 'connectedServices.authentication.read', returnsContent: 'none', approval: {result: 'required'}, safety: 'safe', sideEffectClass: 'read', title: 'Read account authentication', description: 'Read the exact attempt without starting another authentication flow. Human authorization details remain live-only.',
    bindings: { mcpToolName: 'connected_services_authentication_read', voiceClientToolName: 'connected_services_authentication_read' }, inputSchema: inputs['connectedServices.authentication.read'], outputSchema: outputs['connectedServices.authentication.read'], inputHints: { description: 'See the current state of the selected sign-in attempt.', fields: authenticationAttemptFields } },
  { ...common, id: 'connectedServices.authentication.pending.list', returnsContent: 'none', approval: {result: 'required'}, safety: 'safe', sideEffectClass: 'read', title: 'List pending account authentication', description: 'List resumable attempts for the exact qualified service in this Account, optionally filtered to a Machine, without beginning or resuming them.',
    executionPlacementForInput: input => inputs['connectedServices.authentication.pending.list'].parse(input).machineId ? 'machine' : 'account',
    surfaces: { ...common.surfaces, voice: true },
    bindings: { mcpToolName: 'connected_services_authentication_pending_list', voiceClientToolName: 'connected_services_authentication_pending_list' }, inputSchema: inputs['connectedServices.authentication.pending.list'], outputSchema: outputs['connectedServices.authentication.pending.list'], inputHints: { description: 'See unfinished sign-in attempts for the selected service.', fields: [authenticationMachineField,
      { path: 'service', title: 'Service', widget: 'json', required: true }] } },
  { ...common, id: 'connectedServices.subscription.price.set', changesAccount: true, approval: {result: 'required'}, approvalPolicy: { uiConfirmation: 'direct' }, title: 'Set entered subscription price',
    description: 'Set or clear your monthly amount and currency for this qualified connected account. This is labelled you entered, never a provider payment or list-price fact.',
    bindings: { mcpToolName: 'connected_services_subscription_price_set' }, inputSchema: inputs['connectedServices.subscription.price.set'],
    outputSchema: outputs['connectedServices.subscription.price.set'], inputHints: { description: 'Set or clear your monthly amount and currency for this qualified connected account. This is labelled you entered, never a provider payment or list-price fact.', fields: [
      { path: 'account', title: 'Account', widget: 'json', required: true },
      { path: 'price', title: 'Monthly amount and currency, or null to clear', widget: 'json', required: true },
    ] } },
  { ...common, id: 'connectedServices.configuration.get', approval: {result: 'required'}, safety: 'safe', sideEffectClass: 'read', title: 'Read connected-service configuration',
    executionPlacementForInput: input => isConnectedServiceConfigurationMachineRequiredV1('connectedServices.configuration.get', input) ? 'machine' : 'account',
    description: 'Read the exact service, account or attempt configuration without credential disclosure. Attempt routing follows its stored scope.',
    bindings: { mcpToolName: 'connected_services_configuration_get' }, inputSchema: inputs['connectedServices.configuration.get'],
    outputSchema: outputs['connectedServices.configuration.get'], inputHints: { description: 'Read settings for the selected service, account or sign-in attempt with credentials hidden.', fields: [
      { path: 'service', title: 'Service', widget: 'json' }, { path: 'modeId', title: 'Authentication mode', widget: 'text' },
      { path: 'machineId', title: 'Native account configuration machine', widget: 'text' }, { path: 'target', title: 'Account or attempt target', widget: 'json' },
    ] } },
  { ...common, id: 'connectedServices.configuration.replace', changesAccount: true, approval: {result: 'required'},
    approvalPolicy: { uiConfirmation: 'direct' }, title: 'Replace connected-service configuration',
    executionPlacementForInput: input => isConnectedServiceConfigurationMachineRequiredV1('connectedServices.configuration.replace', input) ? 'machine' : 'account',
    approvalInputCustody: 'live_only', projectObservationInput: redactObservationInputPaths('values', 'secretValues'),
    description: 'Replace the exact service, account or attempt configuration revision through its incumbent owner, committing new SavedSecrets and references atomically.',
    bindings: { mcpToolName: 'connected_services_configuration_replace' }, inputSchema: inputs['connectedServices.configuration.replace'],
    outputSchema: outputs['connectedServices.configuration.replace'], inputHints: { description: 'Replace the selected settings, including any reviewed Saved Secrets.', fields: [
      { path: 'service', title: 'Service', widget: 'json' }, { path: 'modeId', title: 'Authentication mode', widget: 'text' },
      { path: 'machineId', title: 'Native account configuration machine', widget: 'text' }, { path: 'target', title: 'Account or attempt target', widget: 'json' },
      { path: 'expectedRevision', title: 'Expected configuration revision', widget: 'text' }, { path: 'values', title: 'Configuration', widget: 'json', required: true },
      { path: 'secretValues', title: 'Secret replacements', widget: 'json', required: true },
    ] } },
  { ...common, id: 'connectedServices.billing.open', approval: {result: 'none'}, safety: 'safe', sideEffectClass: 'read', executionPlacement: 'client',
    titleKey: "usage.board.plans.billingOpen",
    title: 'Open provider billing',
    description: 'Open the admitted provider billing destination on this client. This never cancels, upgrades, pays or changes a subscription. Verify the account signed into the provider.',
    bindings: { mcpToolName: 'connected_services_billing_open' }, inputSchema: inputs['connectedServices.billing.open'], outputSchema: outputs['connectedServices.billing.open'], inputHints: { description: 'Open the provider’s billing page to review your subscription.', fields: [
      { path: 'account', title: 'Account', widget: 'json', required: true }, { path: 'machineId', title: 'Catalog machine', widget: 'text', required: true },
    ] } },
  { ...common, id: 'connectedServices.quota.get', returnsContent: 'none', originalExecution: { nativePurpose: 'quota_read' }, approval: {result: 'none'}, safety: 'safe', sideEffectClass: 'read', title: 'Read connected-service quota', description: 'Read accepted quota without refreshing the provider. A Team share returns remaining quota and reset times. An owned source can also return requested history, witnessed pace and advisory targets.', bindings: { mcpToolName: 'connected_services_quota_get' }, inputSchema: inputs['connectedServices.quota.get'], outputSchema: outputs['connectedServices.quota.get'], inputHints: { description: 'See the last available quota, reset times and usage details for the selected account or Team share.', fields: [
    { path: 'source', title: 'Owned usage source', widget: 'json' },
    { path: 'teamCredential.resourceId', title: 'Team share', widget: 'text' },
    { path: 'history', title: 'Requested history range and page', widget: 'json' },
  ] } },
  { ...common, id: 'connectedServices.pools.selection.get', approval: {result: 'none'}, safety: 'safe', sideEffectClass: 'read', executionPlacement: 'machine', title: 'Read connected-service pool selection', description: 'Read the daemon selector decision and comparator order, optionally evaluating retained facts at a hypothetical strategy or time, without switching accounts.', bindings: { mcpToolName: 'connected_services_pools_selection_get' }, inputSchema: inputs['connectedServices.pools.selection.get'], outputSchema: outputs['connectedServices.pools.selection.get'], inputHints: { description: 'See which account the pool would choose under the selected strategy without switching accounts.', fields: [
    { path: 'machineId', title: 'Machine id', widget: 'text', required: true },
    { path: 'group', title: 'Pool', widget: 'json', required: true },
    { path: 'modelId', title: 'Model id', widget: 'text' },
    { path: 'providerLimitId', title: 'Provider limit', widget: 'text' },
    { path: 'hypothetical', title: 'Hypothetical strategy or time', widget: 'json' },
  ] } },
  { ...common, id: 'connectedServices.accounts.revoke', approval: {result: 'required'}, approvalPolicy: { uiConfirmation: 'policy' }, executionPlacement: 'account', sideEffectClass: 'danger', changesAccount: true, surfaces: { ...common.surfaces, voice: true }, title: 'Revoke connected account', description: 'Remove the exact Account credential through its server owner, optionally asking a selected Machine to revoke it with the provider. Ordinary removal discloses retained resource dependencies; explicit emergency revocation keeps its existing semantics.', bindings: { mcpToolName: 'connected_services_accounts_revoke' }, inputSchema: inputs['connectedServices.accounts.revoke'], outputSchema: outputs['connectedServices.accounts.revoke'],
    confirmVerb: { key: 'files.reviewComments.durable.directWriteGrant.revoke', fallback: 'Revoke' }, irreversible: true,
    cli: { acceptsServerId: true, inputSchema: z.strictObject({ itemId: z.string().check(z.minLength(1)), machineId: z.string().check(z.minLength(1)) }),
      commands: [{ path: ['mcp', 'servers', 'sign-out'], positionals: ['itemId'], visibility: 'canonical' as const }],
      bindInput: value => {
        const { itemId, machineId } = readRecord(value);
        return { machineId, ...(itemId === undefined ? {} : {
          account: { service: HOST_CONNECTED_ACCOUNT_SERVICE_REF_V1, accountId: itemId }, cleanupGroupReferences: true,
        }) };
      } },
    inputHints: { description: 'Disconnect this account and review which resources depend on it. If offered, you can also revoke access at the provider.', fields: [
    { path: 'account', title: 'Account', widget: 'json', required: true },
    { path: 'expectedCredentialRevision', title: 'Presented credential revision', widget: 'text' },
    { path: 'machineId', title: 'Machine id', widget: 'text' },
    { path: 'cleanupGroupReferences', title: 'Remove pool references', widget: 'boolean', required: true },
    { path: 'emergencyRevoke', title: 'Emergency local revocation', widget: 'boolean' },
    { path: 'managedResourceDispositions', title: 'Reviewed manual resource responsibility', widget: 'json' },
  ] } },
  { ...common, id: 'connectedServices.accounts.default.set', changesAccount: true, approval: {result: 'required'}, approvalPolicy: { uiConfirmation: 'direct' }, title: 'Set connected-account default', description: 'Set or clear this account as an Agent default through its declared connected-account purposes.', bindings: { mcpToolName: 'connected_services_accounts_default_set' }, inputSchema: inputs['connectedServices.accounts.default.set'], outputSchema: outputs['connectedServices.accounts.default.set'], inputHints: { description: 'Use this account as the selected Agent’s default connection, or clear that default.', fields: [
    { path: 'account', title: 'Account', widget: 'json', required: true },
    { path: 'agentId', title: 'Agent id', widget: 'text', required: true },
    { path: 'makeDefault', title: 'Use this account', widget: 'boolean', required: true },
    { path: 'machineId', title: 'Catalog machine', widget: 'text' },
  ] } },
  { ...common, id: 'connectedServices.accounts.purposeDefault.set', changesAccount: true, approval: {result: 'required'}, approvalPolicy: { uiConfirmation: 'direct' }, title: 'Choose Agent sign-in default',
    description: 'Choose an exact connected account, pool, shared resource or the Agent own login for its declared purposes of one service.',
    bindings: { mcpToolName: 'connected_services_accounts_purpose_default_set' },
    inputSchema: inputs['connectedServices.accounts.purposeDefault.set'], outputSchema: outputs['connectedServices.accounts.purposeDefault.set'],
    inputHints: { description: 'Choose which sign-in an Agent uses for the selected service and purpose.', fields: [
      { path: 'agentId', title: 'Agent id', widget: 'text', required: true },
      { path: 'service', title: 'Service', widget: 'json', required: true },
      { path: 'purpose', title: 'Declared purpose (all service purposes when omitted)', widget: 'text' },
      { path: 'selection', title: 'Sign-in selection', widget: 'json', required: true },
      { path: 'teamId', title: 'Shared-resource Team', widget: 'text' },
      { path: 'machineId', title: 'Catalog machine', widget: 'text' },
      { path: 'onlyIfUnset', title: 'Keep an intervening default', widget: 'boolean' },
    ] } },
  { ...common, id: 'connectedServices.purposes.default.set', changesAccount: true, approval: {result: 'required'}, approvalPolicy: { uiConfirmation: 'direct' }, title: 'Choose default connected account',
    description: 'Choose the active personal account or pool for a Resource, Action, SCM hosting provider, or Account system tool purpose, or take the choice back with a null target. Supply a Machine for an exact Machine declaration.',
    bindings: { mcpToolName: 'connected_services_purposes_default_set' },
    inputSchema: inputs['connectedServices.purposes.default.set'], outputSchema: outputs['connectedServices.purposes.default.set'],
    inputHints: { description: 'Choose which connected account or pool to use for the selected purpose.', fields: [
      { path: 'machineId', title: 'Declaration machine (omit for Account)', widget: 'text' },
      { path: 'purpose', title: 'Consumer purpose', widget: 'json', required: true },
      { path: 'target', title: 'Account or pool, or null for none', widget: 'json', required: true },
    ] } },
  { ...common, id: 'connectedServices.pools.get', projectAgentToolOutput: projectConnectedAccountPoolAgentToolOutput, approval: { result: 'none' }, safety: 'safe', sideEffectClass: 'read',
    title: 'Read connected-service pool', description: 'Read one qualified pool, its policy and ordered members without refreshing providers or requiring a Machine.',
    bindings: { mcpToolName: 'connected_services_pools_get' }, inputSchema: inputs['connectedServices.pools.get'], outputSchema: outputs['connectedServices.pools.get'],
    inputHints: { description: 'See a saved pool’s options and ordered accounts without asking the providers for an update.', fields: [{ path: 'group', title: 'Pool', widget: 'json', required: true }] } },
  { ...common, id: 'connectedServices.pools.create', projectAgentToolOutput: projectConnectedAccountPoolAgentToolOutput, approvalPresentation: poolCreatePresentation, changesAccount: true, approval: {result: 'required'}, approvalPolicy: { uiConfirmation: 'direct' }, title: 'Create connected-service pool', description: 'Create a pool through the qualified Connected Account owner.', bindings: { mcpToolName: 'connected_services_pools_create' }, inputSchema: inputs['connectedServices.pools.create'], outputSchema: outputs['connectedServices.pools.create'], inputHints: { description: 'Create a pool of accounts for the selected service.', fields: [
    { path: 'service', title: 'Service', widget: 'json', required: true },
    { path: 'group', title: 'New pool', widget: 'json', required: true },
  ] } },
  { ...common, id: 'connectedServices.pools.patch', projectAgentToolOutput: projectConnectedAccountPoolAgentToolOutput, approvalPresentation: poolPatchPresentation, changesAccount: true, approval: {result: 'required'}, approvalPolicy: { uiConfirmation: 'direct' }, title: 'Edit connected-service pool', description: 'Update the pool name or policy under its current revision.', bindings: { mcpToolName: 'connected_services_pools_patch' }, inputSchema: inputs['connectedServices.pools.patch'], outputSchema: outputs['connectedServices.pools.patch'], inputHints: { description: 'Change the selected pool’s name or policy.', fields: [
    { path: 'service', title: 'Service', widget: 'json', required: true },
    { path: 'groupId', title: 'Pool id', widget: 'text', required: true },
    { path: 'expectedGeneration', title: 'Expected pool generation', widget: 'text', required: true },
    { path: 'expectedIncarnation', title: 'Expected pool incarnation', widget: 'text' },
    { path: 'displayName', title: 'Pool name', widget: 'text' },
    { path: 'policy', title: 'Pool policy', widget: 'json' },
    { path: 'expectedRuntimeStateRevision', title: 'Expected runtime revision', widget: 'text' },
  ] } },
  { ...common, id: 'connectedServices.pools.delete', approvalPresentation: poolRevisionPresentation, changesAccount: true, approval: {result: 'required'}, irreversible: true, title: 'Delete connected-service pool', description: 'Delete the exact pool incarnation and clear its Agent defaults.', bindings: { mcpToolName: 'connected_services_pools_delete' }, inputSchema: inputs['connectedServices.pools.delete'], outputSchema: outputs['connectedServices.pools.delete'], inputHints: { description: 'Delete the selected account pool and clear Agent defaults that use it.', fields: [
    { path: 'group', title: 'Pool', widget: 'json', required: true },
    { path: 'expectedGeneration', title: 'Expected pool generation', widget: 'text', required: true },
    { path: 'expectedIncarnation', title: 'Expected pool incarnation', widget: 'text', required: true },
    { path: 'expectedRuntimeStateRevision', title: 'Expected runtime revision', widget: 'text' },
  ] } },
  { ...common, id: 'connectedServices.pools.members.add', projectAgentToolOutput: projectConnectedAccountPoolAgentToolOutput, approvalPresentation: poolRevisionPresentation, changesAccount: true, approval: {result: 'required'}, approvalPolicy: { uiConfirmation: 'direct' }, title: 'Add connected-service pool member', description: 'Add an account using the pool revision owner.', bindings: { mcpToolName: 'connected_services_pools_members_add' }, inputSchema: inputs['connectedServices.pools.members.add'], outputSchema: outputs['connectedServices.pools.members.add'], inputHints: { description: 'Add a connected account to the selected pool.', fields: [...poolRevisionFields, ownedPoolMemberField('teamCredential'), teamPoolMemberField,
    { path: 'priority', title: 'Priority', widget: 'text' }, { path: 'enabled', title: 'Enabled', widget: 'boolean' },
  ] } },
  { ...common, id: 'connectedServices.pools.members.patch', projectAgentToolOutput: projectConnectedAccountPoolAgentToolOutput, approvalPresentation: poolRevisionPresentation, changesAccount: true, approval: {result: 'required'}, approvalPolicy: { uiConfirmation: 'direct' }, title: 'Edit connected-service pool member', description: 'Update member priority or enabled state using the pool revision owner.', bindings: { mcpToolName: 'connected_services_pools_members_patch' }, inputSchema: inputs['connectedServices.pools.members.patch'], outputSchema: outputs['connectedServices.pools.members.patch'], inputHints: { description: 'Change a pool member’s priority or whether it can be used.', fields: [...existingPoolMemberFields,
    { path: 'priority', title: 'Priority', widget: 'text' }, { path: 'enabled', title: 'Enabled', widget: 'boolean' },
  ] } },
  { ...common, id: 'connectedServices.pools.members.remove', projectAgentToolOutput: projectConnectedAccountPoolAgentToolOutput, approvalPresentation: poolRevisionPresentation, changesAccount: true, approval: {result: 'required'}, approvalPolicy: { uiConfirmation: 'direct' }, title: 'Remove connected-service pool member', description: 'Remove an account using the pool revision owner.', bindings: { mcpToolName: 'connected_services_pools_members_remove' }, inputSchema: inputs['connectedServices.pools.members.remove'], outputSchema: outputs['connectedServices.pools.members.remove'], inputHints: { description: 'Remove the selected account from the pool.', fields: existingPoolMemberFields } },
  { ...common, id: 'connectedServices.accounts.rename', changesAccount: true, approval: {result: 'required'}, safety: 'safe', title: 'Rename connected account', description: 'Set or clear the Account-owned display label of a connected account.', bindings: { mcpToolName: 'connected_services_accounts_rename' }, inputSchema: inputs['connectedServices.accounts.rename'], outputSchema: outputs['connectedServices.accounts.rename'], inputHints: { fields: [{ path: 'account', title: 'Account', widget: 'json', required: true }, { path: 'label', title: 'Label', widget: 'text' }] } },
  { ...common, id: 'connectedServices.pools.switchNow', approvalPresentation: poolRevisionPresentation, changesAccount: true, approval: {result: 'required'}, approvalPolicy: { uiConfirmation: 'direct' }, title: 'Switch connected-service pool account', description: 'Select an account through the pool revision and runtime cooldown owner. A cooldown override must be explicit.', bindings: { mcpToolName: 'connected_services_pools_switch_now' }, inputSchema: inputs['connectedServices.pools.switchNow'], outputSchema: outputs['connectedServices.pools.switchNow'], inputHints: { fields: [...existingPoolMemberFields, { path: 'overrideRuntimeCooldown', title: 'Override cooldown', widget: 'boolean' }] } },
  { ...common, id: 'connectedServices.pools.reorder', approvalPresentation: poolRevisionPresentation, changesAccount: true, approval: {result: 'required'}, approvalPolicy: { uiConfirmation: 'direct' }, title: 'Reorder connected-service pool', description: 'Move one member before or after a current anchor, or replace the complete member priority order. Preserve current membership and pool revision checks for every mutation.', bindings: { mcpToolName: 'connected_services_pools_reorder' }, inputSchema: inputs['connectedServices.pools.reorder'], outputSchema: outputs['connectedServices.pools.reorder'], inputHints: { fields: [{ path: 'group', title: 'Pool', widget: 'json', required: true }, { path: 'move', title: 'Member and anchored position', widget: 'json', required: false }, { path: 'accountIds', title: 'Complete ordered member ids (alternative to move)', widget: 'json', required: false }] } },
  { ...common, id: 'connectedServices.pools.default.set', changesAccount: true, approval: {result: 'required'}, approvalPolicy: { uiConfirmation: 'direct' }, title: 'Set connected-service pool default', description: 'Set or clear this pool as the default for one Agent using its declared connected-account purposes.', bindings: { mcpToolName: 'connected_services_pools_default_set' }, inputSchema: inputs['connectedServices.pools.default.set'], outputSchema: outputs['connectedServices.pools.default.set'], inputHints: { fields: [{ path: 'group', title: 'Pool', widget: 'json', required: true }, { path: 'agentId', title: 'Agent id', widget: 'text', required: true }, { path: 'makeDefault', title: 'Use this pool', widget: 'boolean', required: true }, { path: 'machineId', title: 'Catalog machine (app client)', widget: 'text' }] } },
  {
    ...common, id: CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1, changesAccount: true, approval: { result: 'required' },
    approvalPolicy: { uiConfirmation: 'policy', deciderRequirementForInput: () => 'person' },
    irreversible: true, executionPlacement: 'machine',
    originalExecution: { daemonIngressSurfaces: ['cli', 'ui'], machineAdmission: 'requester_own_work' },
    requesterAccountContentDemandForInput: () => true,
    title: 'Use connected-service quota reset',
    description: 'Spend one usage reset for the admitted Connected Account. A requester using a shared Machine must name their Session on that Machine and its exact credit. A timed-out provider reply leaves the result unknown until a fresh quota observation.',
    bindings: { mcpToolName: 'connected_services_quota_reset' },
    inputSchema: inputs[CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1], outputSchema: outputs[CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1],
    approvalPresentation: quotaResetReview,
    inputHints: { fields: [
      { path: 'machineId', title: 'Machine id', widget: 'text', required: true },
      { path: 'sessionId', title: 'Session id', widget: 'text' },
      { path: 'serviceId', title: 'Connected Account service key', widget: 'text', required: true },
      { path: 'profileId', title: 'Account id', widget: 'text', required: true },
      { path: 'providerCreditId', title: 'Reset credit id', widget: 'text' },
      { path: 'sourceSnapshotFetchedAtMs', title: 'Usage snapshot timestamp', widget: 'text' },
    ] },
  },
  { ...common, id: 'connectedServices.quota.refresh', sessionAllowedOutcome: false, changesAccount: false, approval: {result: 'required'}, safety: 'safe', title: 'Refresh connected-account quota', description: 'Refresh quota for one qualified connected account at its Account or Machine placement.', bindings: { mcpToolName: 'connected_services_quota_refresh' }, inputSchema: inputs['connectedServices.quota.refresh'], outputSchema: outputs['connectedServices.quota.refresh'], inputHints: { fields: [{ path: 'account', title: 'Account', widget: 'json', required: true }, { path: 'scope', title: 'Account scope', widget: 'text' }, { path: 'machineId', title: 'Admission Machine', widget: 'text' }] } },
  { ...clientOnlyCommon, id: 'connectedServices.identityPrivacy.set', approval: {result: 'required'}, title: 'Hide connected-account identities', description: 'Change identity masking on this app device. It never writes Account settings or changes another device.', safety: 'safe', requiredAuthority: 'account_automation', executionPlacement: 'client', surfaces: { ui: true, voice: false, agent: true, mcp: false, cli: false, rpc: false }, inputSchema: inputs['connectedServices.identityPrivacy.set'], outputSchema: outputs['connectedServices.identityPrivacy.set'], inputHints: { fields: [{ path: 'hidden', title: 'Hide emails and ids', widget: 'boolean', required: true }] } },
  { ...common, id: 'connectedServices.acknowledgements.set', changesAccount: true, approval: {result: 'required'}, safety: 'safe', title: 'Acknowledge Connected guidance', description: 'Set the exact Account or Machine warning, or qualified Agent pool adoption acknowledgement.', bindings: { mcpToolName: 'connected_services_acknowledgements_set' }, inputSchema: inputs['connectedServices.acknowledgements.set'], outputSchema: outputs['connectedServices.acknowledgements.set'], inputHints: { fields: [{ path: 'subject', title: 'Acknowledgement subject', widget: 'json', required: true }, { path: 'acknowledged', title: 'Acknowledged', widget: 'boolean', required: true }] } },
  { ...common, id: 'connectedServices.labels.set', changesAccount: true, approval: {result: 'required'}, safety: 'safe', title: 'Label Connected entity', description: 'Set the personal display label for one qualified connected account or pool without changing credentials or the pool definition.', bindings: { mcpToolName: 'connected_services_labels_set' }, inputSchema: inputs['connectedServices.labels.set'], outputSchema: outputs['connectedServices.labels.set'], inputHints: { fields: [{ path: 'subject', title: 'Connected entity', widget: 'json', required: true }, { path: 'label', title: 'Personal label', widget: 'text', required: true }] } },
  { ...common, id: 'connectedServices.labels.reset', changesAccount: true, approval: {result: 'required'}, safety: 'safe', title: 'Reset Connected label', description: 'Clear only one qualified account or pool personal label, retaining its credential and definition name.', bindings: { mcpToolName: 'connected_services_labels_reset' }, inputSchema: inputs['connectedServices.labels.reset'], outputSchema: outputs['connectedServices.labels.reset'], inputHints: { fields: [{ path: 'subject', title: 'Connected entity', widget: 'json', required: true }] } },
  { ...common, id: 'connectedServices.acknowledgements.reset', changesAccount: true, approval: {result: 'required'}, safety: 'safe', title: 'Reset Connected acknowledgement', description: 'Remove only the exact qualified acknowledgement, allowing its guidance to appear again.', bindings: { mcpToolName: 'connected_services_acknowledgements_reset' }, inputSchema: inputs['connectedServices.acknowledgements.reset'], outputSchema: outputs['connectedServices.acknowledgements.reset'], inputHints: { fields: [{ path: 'subject', title: 'Acknowledgement subject', widget: 'json', required: true }] } },
] as const satisfies readonly PreNormalizedActionSpec[];
}

export const CONNECTED_SERVICE_CONFIGURATION_ACTION_SPECS: ReturnType<typeof createConnectedServiceConfigurationActionSpecs> = lazyActionSpecArray(createConnectedServiceConfigurationActionSpecs);
