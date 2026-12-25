import { isRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { ProviderErrorV1Schema } from '@happier-dev/protocol/providers/errors';
import {
  type CallerInputConstraintsV1,
  type ProviderErrorCodeV1,
  type ProviderErrorV1,
  type ProviderRecoveryActionV1,
} from '@happier-dev/protocol';
import type { SavedSecretOperationAdmissionFailureReasonV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';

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
  provider_machine_grant_stale: 'The Provider machine access grant changed.',
  provider_incompatible_with_agent: 'The Provider is incompatible with this Agent.',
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
  share_record_unavailable: 'Whether this account is still shared could not be checked. Try again.',
  provider_binding_changed: 'The persisted Provider binding no longer matches.',
  provider_switch_unsupported: 'The running session cannot switch Provider bindings.',
  provider_agent_runtime_unsupported: 'The Agent runtime cannot use this Provider binding.',
  runner_entrypoint_unavailable: 'Happier could not verify the foreground runner executable.',
  provider_managed_requires_daemon: 'This managed Provider must be launched through the Happier daemon.',
  provider_machine_unavailable: 'The selected machine is unavailable.',
  machine_offline: 'The selected machine is offline or unreachable.',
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

const RECOVERY_GUIDANCE = {
  review_features: 'Review Provider availability and try again.',
  choose_connection: 'Choose an available Provider connection.',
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

/** Names the Saved Secret owner's reason so a refusal is never read as an absent secret. */
const SAVED_SECRET_REASON_DETAILS = {
  reference_missing: 'The selected Saved Secret does not exist.',
  reference_unavailable: 'The Saved Secret could not be read right now.',
  reference_forbidden: 'This Account no longer has access to the shared Saved Secret.',
  reference_deleted: 'The shared Saved Secret was deleted.',
  reference_mode_incompatible: 'The shared Saved Secret uses an encryption mode this Account cannot open.',
  reference_repair_required: 'The shared Saved Secret needs an update before it can be used.',
  reference_corrupt: 'The Saved Secret is damaged and needs replacing.',
  reference_stale: 'The Saved Secret changed after this binding was saved.',
  reference_collision_migration_required: 'The Saved Secret reference needs migrating before it can be used.',
} as const satisfies Record<SavedSecretOperationAdmissionFailureReasonV1, string>;

const MAX_PRESENTATION_LINE_LENGTH = 512;
const TERMINAL_UNSAFE_CHARACTER = /[\u0000-\u001f\u007f-\u009f\p{Cf}\p{Zl}\p{Zp}]/u;

function presentTerminalUnsafeCharacter(character: string): string {
  const codePoint = character.codePointAt(0)!;
  const codePointHex = codePoint.toString(16);
  return codePoint <= 0xffff
    ? `\\u${codePointHex.padStart(4, '0')}`
    : `\\u{${codePointHex}}`;
}

function presentBoundedCliContext(label: string, value: string): string {
  const prefix = `${label}: `;
  const maxValueLength = MAX_PRESENTATION_LINE_LENGTH - prefix.length;
  let visibleValue = '';
  const characters = value[Symbol.iterator]();
  let currentCharacter = characters.next();

  while (!currentCharacter.done) {
    const nextCharacter = characters.next();
    const character = currentCharacter.value;
    const renderedCharacter = TERMINAL_UNSAFE_CHARACTER.test(character)
      ? presentTerminalUnsafeCharacter(character)
      : character;
    const availableValueLength = maxValueLength - (nextCharacter.done ? 0 : 1);
    if (visibleValue.length + renderedCharacter.length > availableValueLength) {
      return `${prefix}${visibleValue}…`;
    }
    visibleValue += renderedCharacter;
    currentCharacter = nextCharacter;
  }

  return `${prefix}${visibleValue}`;
}

/**
 * Materializes a bounded human refusal from the closed Provider error contract.
 * It never accepts transport prose or arbitrary payload fields.
 */
export function presentProviderCliRefusal(error: ProviderErrorV1): readonly string[] {
  const notListed = error.failureCause?.phase === MODEL_NOT_IN_PROVIDER_LIST_CAUSE.phase;
  return Object.freeze([
    `${notListed ? 'The Provider’s model list does not include this model.' : ERROR_SUMMARIES[error.code]} (${error.code})`,
    error.code === 'provider_run_credential_selection_required'
      ? 'Select a Team credential explicitly for this Run.'
      : error.code === 'runner_entrypoint_unavailable'
        ? 'Check the Happier installation on this machine, then reopen the Session.'
      : error.code === 'provider_account_scope_required'
        ? `To switch it for all computers, use Settings > Providers, or run "happier providers enable ${error.connectionId ?? '<connection-id>'}" or "happier providers disable ${error.connectionId ?? '<connection-id>'}" without --machine.`
        : RECOVERY_GUIDANCE[error.action],
    ...(error.savedSecretReason ? [`Saved Secret: ${SAVED_SECRET_REASON_DETAILS[error.savedSecretReason]}`] : []),
    ...(error.reason ? [presentBoundedCliContext('Reason', error.reason)] : []),
    ...(error.failureCause ? [presentBoundedCliContext('Cause',
      `${error.failureCause.phase}: ${error.failureCause.errorCode ?? error.failureCause.errorClass}`)] : []),
    ...(error.requestId ? [presentBoundedCliContext('Request ID', error.requestId)] : []),
    ...(error.connectionId ? [presentBoundedCliContext('Connection', error.connectionId)] : []),
    ...(error.machineId ? [presentBoundedCliContext('Machine', error.machineId)] : []),
    ...(error.sourceProfileId ? [presentBoundedCliContext('Source profile', error.sourceProfileId)] : []),
    ...(error.retryAfterMs !== undefined ? [`Retry after: ${error.retryAfterMs} ms`] : []),
  ]);
}

/** Names what the caller may choose when its own limits refuse a start. */
export function describeCallerLimitRefusal(code: ProviderErrorCodeV1, limits: CallerInputConstraintsV1 | undefined): string | undefined {
  if (code === 'permission_mode_not_granted' && limits?.permissionModes?.length) {
    return `This access allows only these permission modes: ${limits.permissionModes.join(', ')}. A start that names none uses "default". Name an allowed one.`;
  }
  if (code === 'model_not_granted' && limits?.models?.length) {
    return `This access allows only these models: ${limits.models.map(({ modelId }) => modelId).join(', ')}. Name one of them with the start.`;
  }
  return undefined;
}

/** Names what has to be turned on where. Only for the caller's own answer: the short lines above also reach the Home. */
function presentProviderNotEnabled({ code, connectionId, machineId }: ProviderErrorV1): string | undefined {
  // Only a connection that is switched for all computers together is refused with this code.
  if (code === 'provider_connection_disabled' && connectionId) {
    return `The Provider ${JSON.stringify(connectionId)} is turned off for all computers (${code}). `
      + `Enable it in Settings > Providers, or with "happier providers enable ${connectionId}".`;
  }
  if (code !== 'provider_not_enabled_on_machine' || !connectionId || !machineId) return undefined;
  return `The Provider ${JSON.stringify(connectionId)} is not enabled on the computer ${JSON.stringify(machineId)} (${code}). `
    + `Enable it for that computer in Settings > Providers, or with "happier providers enable ${connectionId} --machine ${machineId}".`;
}

/** The computer's own "no" to switching a connection or listing its models arrives as an Action's output; Agents and the command line report it as the refusal it is. */
export function readProviderOutputRefusal(output: unknown): Readonly<{ errorCode: ProviderErrorCodeV1; details: ProviderErrorV1 }> | null {
  const refusal = isRecord(output) && output.status === 'error' ? ProviderErrorV1Schema.safeParse(output.error).data : undefined;
  return refusal ? { errorCode: refusal.code, details: refusal } : null;
}

/** An Action's failure carries a Provider refusal as a code; say it in words, for the command line and for Agents alike. */
export function describeProviderActionRefusal(message: string | undefined, errorCode: string | undefined, details: unknown,
  modelId?: string): string | undefined {
  // A Provider Action's own refusal is the detail itself; a refused start carries it beside its launch error.
  const refusal = isRecord(details) ? ProviderErrorV1Schema.safeParse(details.providerError ?? details).data : undefined;
  if (!refusal || (message && message !== errorCode && message !== refusal.code)) return undefined;
  const notEnabled = presentProviderNotEnabled(refusal);
  if (notEnabled) return notEnabled;
  const [summary, recovery] = presentProviderCliRefusal(refusal);
  const asked = modelId && (refusal.action === 'review_compatibility' || refusal.action === 'choose_model')
    ? ` You asked for the model “${modelId}”.` : '';
  return `${summary}${asked} ${recovery}`;
}
