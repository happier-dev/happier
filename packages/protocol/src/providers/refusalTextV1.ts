import type { ActionExecuteFailure } from '../actions/actionExecutionResult.js';
import { isRecord } from '../inputs/inputRecords.js';
import type { SessionRuntimeIssueV1 } from '../sessions/control/runtimeIssueV1.js';
import { ProviderErrorCodeV1Schema, ProviderErrorV1Schema, type ProviderErrorCodeV1, type ProviderErrorV1, type ProviderRecoveryActionV1 } from './errors.js';

/**
 * The one English text of a Provider refusal. The side that refuses writes it into the failure's message, so a stored
 * result, an Agent, the command line and --json all carry the same sentence. The App shows its own translation.
 */

const MODEL_SELECTION_GUIDANCE = 'Choose an available Provider model.';

/** What the Provider's resolver attaches to a refusal when the Provider's loaded model list lacks the chosen model. */
export const MODEL_NOT_IN_PROVIDER_LIST_CAUSE = Object.freeze({
  phase: 'providers.model_list', errorClass: 'Error', errorCode: 'provider_model_not_found', httpStatus: null,
} as const);

/** The full sentence; undefined when no loaded list proves it. Not every process knows the Provider's name. */
export function presentModelNotInProviderList(error: ProviderErrorV1, names: Readonly<{ modelId: string; providerName: string | undefined }>): string | undefined {
  if (error.failureCause?.phase !== MODEL_NOT_IN_PROVIDER_LIST_CAUSE.phase || !(names.providerName ?? error.connectionId)) return undefined;
  return `${names.providerName ? `The Provider ${JSON.stringify(names.providerName)}` : 'This Provider'} has no model ${JSON.stringify(names.modelId)} in its model list. `
    + (error.connectionId
      ? `See its models in Settings > Providers, with "happier providers models ${error.connectionId}", or with the Action providers.models.list.`
      : 'Choose one of its listed models.');
}

const ERROR_SUMMARIES = {
  connected_service_credential_reconnect_required: 'The selected Connected Account needs reconnecting. Reconnect the profile, or ask its source owner to reconnect it.',
  model_not_granted: 'The selected model is not included in the access grant.',
  model_context_window_required: 'The selected model needs a context window. Set its token count in Provider settings or choose another model.',
  model_selection_required: MODEL_SELECTION_GUIDANCE,
  permission_mode_not_granted: 'The requested permission mode is not included in the access grant.',
  provider_feature_disabled: 'Provider features are unavailable.',
  provider_connection_not_found: 'The Provider connection was not found.',
  provider_connection_changed: 'The Provider connection changed during the request.',
  provider_contribution_unavailable: 'The Provider plugin is unavailable.',
  provider_connection_disabled: 'The Provider connection is disabled.',
  provider_account_grant_stale: 'The Provider account access grant changed.',
  provider_not_enabled_on_machine: 'The Provider is not enabled on this machine.',
  provider_own_machine_required: 'This Provider’s sign-in isn’t sent to a computer that has Restricted access or belongs to somebody else.',
  provider_machine_grant_stale: 'The Provider machine access grant changed.',
  provider_incompatible_with_agent: 'This Agent cannot use this Provider connection or model.',
  provider_compatibility_unverified: 'Happier on the selected machine is out of date and refuses models it has not checked with this Agent.',
  provider_secret_missing: 'The Provider credential is missing.',
  provider_secret_unavailable: 'The Provider credential is temporarily unavailable.',
  provider_credential_transport_unavailable: 'The Provider credential format is unsupported.',
  provider_run_credential_selection_required: 'This Run cannot inherit the Session’s direct credential.',
  provider_endpoint_unreachable: 'The Provider endpoint is unreachable.',
  provider_endpoint_unavailable: 'The Provider endpoint is unavailable.',
  // Host-side probe admission was full, so no endpoint request was attempted. Naming the
  // endpoint here would send users to check a healthy service (see ERROR_DEFAULTS in
  // packages/protocol/src/providers/errors.ts).
  provider_probe_capacity_exhausted: 'Happier could not start another Provider check on this machine yet.',
  provider_rpc_response_invalid: 'The Provider response could not be read.',
  provider_catalog_unavailable: 'The Account Provider catalog is unavailable. Try again.',
  provider_rpc_mutation_outcome_unknown: 'The selected machine may have applied the Provider change, but Happier could not confirm the result.',
  provider_endpoint_rate_limited: 'The Provider endpoint is rate limited.',
  provider_endpoint_auth_required: 'The Provider endpoint requires a credential.',
  provider_endpoint_unauthorized: 'The Provider rejected the credential.',
  provider_probe_response_invalid: 'The Provider returned an invalid catalog response.',
  provider_model_not_found: 'The Provider model was not found.',
  provider_model_config_option_unsupported: 'The selected Provider model or Agent does not support the requested reasoning effort.',
  provider_model_unloaded: 'The Provider model is not loaded.',
  provider_authorization_changed: 'Provider authorization changed during the request.',
  share_again_required: 'The person who shared this account has to share it again.',
  shared_connection_changed: 'This shared connection was changed. The person who shared it has to share it again.',
  shared_connection_off: 'This shared connection is turned off. The person who shared it has to turn it on.',
  share_record_unavailable: 'Whether this account is still shared could not be checked. Try again.',
  provider_binding_changed: 'The persisted Provider binding no longer matches.',
  provider_switch_unsupported: 'The running session cannot switch Provider bindings.',
  provider_agent_runtime_unsupported: 'The Agent runtime cannot use this Provider binding.',
  runner_entrypoint_unavailable: 'Happier could not verify the foreground runner executable.',
  provider_managed_requires_daemon: 'This managed Provider must be launched through the Happier daemon.',
  provider_machine_unavailable: 'The selected machine is unavailable.',
  provider_gateway_machine_offline: 'The computer this gateway runs on is offline.',
  machine_offline: 'This computer is offline.',
  agent_unavailable: 'The selected machine daemon does not support this Provider operation.',
  agent_timeout: 'The selected machine daemon timed out while handling the Provider operation.',
  agent_error: 'The selected machine daemon failed while handling the Provider operation.',
  provider_materialization_failed: 'The Provider runtime configuration could not be prepared.',
  provider_probe_authorization_invalid: 'The Provider test authorization expired.',
  provider_settings_limit_exceeded: 'The Provider settings limit was exceeded.',
  provider_settings_invalid: 'The Provider settings are invalid.',
  provider_connection_invalid: 'The Provider connection is invalid.',
  provider_account_scope_required: 'This Provider connection is turned on and off for all computers together, not for one alone. Nothing was changed.',
  provider_profile_migration_source_changed: 'The source profile changed during Provider migration.',
  provider_profile_migration_source_not_found: 'The source profile was not found for Provider migration.',
  provider_profile_migration_conflict: 'The Provider profile migration conflicts with current settings.',
} as const satisfies Record<ProviderErrorCodeV1, string>;

const GATEWAY_COMPUTER_OFFLINE = [
  ERROR_SUMMARIES.provider_gateway_machine_offline,
  'Start it, or choose another one for the gateway.',
] as const;

const PROVIDER_REQUEST_REFUSED = 'The provider refused this request';
export const PROVIDER_REQUEST_REFUSED_PREVIEW = `${PROVIDER_REQUEST_REFUSED}. Check what your plan and region allow there, or choose another model.`;

const RUNTIME_REFUSAL_TEXT = {
  capacity: 'The provider is at capacity. Try again shortly.',
  plan: 'Check whether your provider plan has ended or a payment is overdue.',
  billing: 'The provider refused this for billing. Add credit there, or choose another model.',
  rateLimited: 'Too many requests. Try again shortly.',
  forbidden: PROVIDER_REQUEST_REFUSED_PREVIEW,
  credentialRejected: ERROR_SUMMARIES.provider_endpoint_unauthorized,
  unavailable: `${ERROR_SUMMARIES.provider_endpoint_unavailable} Try again shortly.`,
} as const;

type ProviderRuntimeRefusalFacts = Pick<SessionRuntimeIssueV1, 'source' | 'failureCause' | 'usageLimit' | 'inputRejected'>
  & Partial<Pick<SessionRuntimeIssueV1, 'code'>>;

export function isProviderRuntimeCapacityFailureV1(issue: Pick<ProviderRuntimeRefusalFacts, 'failureCause' | 'usageLimit'>): boolean {
  return issue.usageLimit?.limitCategory === 'capacity' || issue.failureCause?.failureReason === 'capacity';
}

/** Closed wording for a runtime refusal. A status alone cannot identify the missing resource or the credential's owner. */
export function readProviderRuntimeRefusalV1(issue: ProviderRuntimeRefusalFacts): Readonly<{
  kind: keyof typeof RUNTIME_REFUSAL_TEXT | 'httpStatus';
  text: string;
}> | undefined {
  const { code, source, failureCause: cause } = issue;
  const known = (kind: keyof typeof RUNTIME_REFUSAL_TEXT) => ({ kind, text: RUNTIME_REFUSAL_TEXT[kind] });
  if (isProviderRuntimeCapacityFailureV1(issue)) return known('capacity');
  // Daemon response status belongs to local runtime diagnostics.
  const status = cause?.actionCause?.phase === 'agent_runtime.daemon_response' ? undefined : cause?.httpStatus;
  if (source === 'auth_error' && status === 401 && cause?.phase === 'authentication'
      && cause.failureReason === 'authentication_required') {
    return known('credentialRejected');
  }
  if (source !== 'agent_session_error' && source !== 'agent_status_error') {
    return source === 'usage_limit' && status === 429 && cause?.failureReason === 'rate_limit'
      && issue.usageLimit?.limitCategory !== 'usage_limit' ? known('rateLimited') : undefined;
  }
  if (cause?.failureReason === 'plan') return known('plan');
  if (status === 402 || code === 'claude_billing_error') return known('billing');
  if (status === 403 && cause?.providerErrorCode !== 'CyberPolicy') return known('forbidden');
  if (status === 429) return known('rateLimited');
  if (issue.inputRejected || cause?.failureReason === 'model_selection_invalid' || cause?.providerErrorCode === 'CyberPolicy') return undefined;
  if (status === undefined || status < 400 || status > 599) return undefined;
  // Providers answer 529 when they are overloaded, not when they are down.
  if (status >= 500) return known(status === 529 ? 'capacity' : 'unavailable');
  return { kind: 'httpStatus', text: `${PROVIDER_REQUEST_REFUSED} (HTTP ${status}). Try another model, or check the provider’s settings.` };
}

const RECOVERY_GUIDANCE = {
  review_features: 'Review Provider availability and try again.',
  choose_connection: 'Choose a Provider connection that this Agent supports.',
  restore_plugin: 'Restore or re-enable the Provider plugin.',
  enable_connection: 'Enable the Provider connection and try again.',
  review_account_grant: 'Review the Provider account access grant.',
  enable_on_machine: 'Enable the Provider on the target machine.',
  review_machine_grant: 'Review the Provider machine access grant.',
  review_compatibility: 'Update Happier on that machine, or choose another model.',
  add_secret: 'Add a Saved Secret to the Provider connection.',
  review_credential_transport: 'Review the Provider credential format.',
  review_connection: 'Review the Provider connection and try again.',
  retry: 'Reload current Provider state and try again.',
  replace_secret: 'Replace the Saved Secret and try again.',
  choose_model: MODEL_SELECTION_GUIDANCE,
  load_model: 'Load the Provider model and try again.',
  review_and_restart: 'Review the Provider connection and restart the session.',
  restart_probe: 'Test the Provider connection again.',
  reduce_provider_settings: 'Remove unused Provider settings and try again.',
  review_profile_migration: 'Review the Provider profile migration before trying again.',
  review_current_state: 'Review current Provider state before making another change.',
} as const satisfies Record<ProviderRecoveryActionV1, string>;

/** The computer itself failed while preparing the Agent, with no cause that has a code: nothing says the connection is at fault. */
export function isProviderPreparationFaultV1({ code, failureCause }: ProviderErrorV1): boolean {
  return code === 'provider_materialization_failed' && failureCause?.errorCode === null;
}

/** What happened and what to do next, without the names of the connection or the computer. */
export function summarizeProviderRefusalV1(error: ProviderErrorV1): readonly [summary: string, recovery: string] {
  if (error.code === 'provider_gateway_machine_offline') return GATEWAY_COMPUTER_OFFLINE;
  if (error.savedSecretReason === 'reference_forbidden') {
    return [
      `This Saved Secret is no longer shared with you. (${error.code})`,
      'Ask its owner to share it again, or choose another Saved Secret.',
    ];
  }
  const notListed = error.failureCause?.phase === MODEL_NOT_IN_PROVIDER_LIST_CAUSE.phase;
  return [
    `${notListed ? 'The Provider’s model list does not include this model.' : ERROR_SUMMARIES[error.code]} (${error.code})`,
    error.code === 'provider_run_credential_selection_required'
      ? 'Select a Team credential explicitly for this Run.'
      : error.code === 'provider_own_machine_required'
        ? 'Choose one of your own computers with Full access.'
      : error.code === 'runner_entrypoint_unavailable'
        ? 'Check the Happier installation on this machine, then reopen the Session.'
      : error.code === 'machine_offline'
        ? 'Try again once it’s back online.'
      : error.code === 'provider_endpoint_rate_limited'
        ? 'Try again shortly.'
      : error.code === 'provider_account_scope_required'
        ? `To switch it for all computers, use Settings > Providers, or run "happier providers enable ${error.connectionId ?? '<connection-id>'}" or "happier providers disable ${error.connectionId ?? '<connection-id>'}" without --machine.`
      : isProviderPreparationFaultV1(error)
        ? 'Try again. If it happens again, update or reinstall Happier on the Session’s computer.'
        : RECOVERY_GUIDANCE[error.action],
  ];
}

/** Names what has to be turned on where. Only for the caller's own answer: the short lines below also reach the Home. */
function presentProviderNotEnabled({ code, connectionId, machineId }: ProviderErrorV1, cliOwnComputer: boolean): string | undefined {
  // Only a connection that is switched for all computers together is refused with this code.
  if (code === 'provider_connection_disabled' && connectionId) {
    return `The Provider ${JSON.stringify(connectionId)} is turned off for all computers (${code}). `
      + `Enable it in Settings > Providers, or with "happier providers enable ${connectionId}".`;
  }
  if (code !== 'provider_not_enabled_on_machine' || !connectionId || !machineId) return undefined;
  const command = `"happier providers enable ${connectionId} --machine ${machineId}"`;
  return `The Provider ${JSON.stringify(connectionId)} is not enabled on the computer ${JSON.stringify(machineId)} (${code}). `
    + (cliOwnComputer
      ? `Enable it in Settings > Providers in the Happier app, or run ${command} on your own computer.`
      : `Enable it for that computer in Settings > Providers, or with ${command}.`);
}

/** The full sentence. `modelId` is what the caller asked for, when only the caller knows it. */
export function describeProviderRefusalV1(refusal: ProviderErrorV1, modelId?: string,
  options?: Readonly<{ cliOwnComputer: true }>,
): string {
  const notEnabled = presentProviderNotEnabled(refusal, options?.cliOwnComputer === true);
  if (notEnabled) return notEnabled;
  const [summary, recovery] = summarizeProviderRefusalV1(refusal);
  const asked = modelId && (refusal.action === 'review_compatibility' || refusal.action === 'choose_model')
    ? ` You asked for the model “${modelId}”.` : '';
  return `${summary}${asked} ${recovery}`;
}

const UNREADABLE_KEY = ['The key of ', ' can’t be read right now. Try again, or '] as const;

/**
 * A connection whose key could not be read at a start. Only the side that knows the connection's name can say this;
 * without one the general sentence above stands. `sharedBy` is absent for the person's own connection, and null when
 * the person who shares it is not known by name.
 */
export function describeUnreadableConnectionKeyV1(connection: Readonly<{ name: string; sharedBy?: string | null }>): string {
  const plain = (name: string) => name.replace(/\p{Cc}+/gu, ' ').trim();
  const way = connection.sharedBy === undefined ? 'save the key again in Settings'
    : `ask ${connection.sharedBy && plain(connection.sharedBy) || 'the person who shares it'}`;
  return `${UNREADABLE_KEY[0]}${plain(connection.name)}${UNREADABLE_KEY[1]}${way}.`;
}

/** The step at which the computer that runs the Agent could not pass a shared model on to it. The sharing computer did its part. */
export const SHARED_MODEL_OWN_ENDPOINT_PHASE_V1 = 'providers.team_credential.consumer_endpoint';

/**
 * A start on a model that runs through the computer of the person who shares it, refused there. The caller knows that
 * the model is such a shared one; the refusal itself carries that computer's cause, which stays out of the sentence.
 */
export function isSharedModelRefusedByItsComputerV1(code: unknown, failureCause?: Readonly<{ actionCause?: unknown }> | null): boolean {
  const cause = failureCause?.actionCause;
  return code === 'provider_endpoint_unavailable' && !(isRecord(cause) && cause.phase === SHARED_MODEL_OWN_ENDPOINT_PHASE_V1);
}

/** Its sentence where nobody can be named. The App, which knows who shares the model, says it with the name. */
export const SHARED_MODEL_REFUSED_BY_ITS_COMPUTER_TEXT_V1 =
  'The computer of the person who shares this model couldn’t open it right now. Try again, or ask them.';

/** A Provider refusal as the Action failure every caller reads. */
export function failProviderActionV1(refusal: ProviderErrorV1): ActionExecuteFailure & { details: ProviderErrorV1 } {
  return { ok: false, errorCode: refusal.code, error: describeProviderRefusalV1(refusal), details: refusal };
}

/** A computer answers a Provider Action with its refusal as the Action's output; its callers report it as the failure it is. */
export function readProviderOutputRefusalV1(output: unknown): ReturnType<typeof failProviderActionV1> | null {
  const refusal = isRecord(output) && output.status === 'error' ? ProviderErrorV1Schema.safeParse(output.error).data : undefined;
  return refusal ? failProviderActionV1(refusal) : null;
}

/** The Provider refusal behind a failure that says no more than it: a bare code, or the sentence above. */
export function readProviderRefusalV1(failure: Readonly<{ error?: unknown; errorCode?: unknown; details?: unknown }>): ProviderErrorV1 | undefined {
  // A Provider Action's own refusal is the detail itself; a refused start carries it beside its launch error.
  const { details, error, errorCode } = failure;
  const refusal = isRecord(details) ? ProviderErrorV1Schema.safeParse(details.providerError ?? details).data : undefined;
  return refusal && (!error || error === errorCode || error === refusal.code || error === describeProviderRefusalV1(refusal)) ? refusal : undefined;
}

/** For the App, which says the refusal in the person's language: also a stored start, which keeps the sentence and its cause but no details. */
export function readProviderRefusalCodeV1(failure: Readonly<{ error?: unknown; errorCode?: unknown; details?: unknown; failureCause?: unknown }>):
  ProviderErrorCodeV1 | undefined {
  const refusal = readProviderRefusalV1(failure);
  if (refusal) return refusal.code;
  const { error, errorCode, failureCause } = failure;
  const code = ProviderErrorCodeV1Schema.safeParse(isRecord(failureCause) && failureCause.errorCode || errorCode).data;
  if (!code || typeof error !== 'string') return undefined;
  if (code === 'provider_gateway_machine_offline' && error === GATEWAY_COMPUTER_OFFLINE.join(' ')) return code;
  return error.includes(`(${code})`) || code === 'provider_secret_unavailable' && error.startsWith(UNREADABLE_KEY[0])
    && error.includes(UNREADABLE_KEY[1]) ? code : undefined;
}
