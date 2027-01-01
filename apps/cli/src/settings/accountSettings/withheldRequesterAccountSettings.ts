import { SESSION_NEEDS_YOU_RAISE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { listActionSpecs } from '@happier-dev/protocol/actions/actionSpecs';
import { memoizeActionSpecValue } from '@happier-dev/protocol/actions/lazyActionSpecValue';
import type { ActionId } from '@happier-dev/protocol';
import { readExplicitActionApprovalPreferenceV1 } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { APPROVAL_NOT_SUPPORTED_REASONS_V1, createApprovalNotSupportedFailureV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ACTIONS_SETTINGS_DEFAULTS_MIGRATION_V1, isActionEnabledByActionsSettings, normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { refuseAgentActionWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { requiresPresentUserExecutionAuthorityForActionInputV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import type { RequesterActionChoicesV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import { resolveAccountSettingsScopeKey } from './accountSettingsScopeKey';
import type { AccountSettingsContext } from './bootstrapAccountSettingsContext';

/** The person's own app and CLI calls carry their sealed decision; these surfaces have only these Settings. */
const AGENT_SURFACES = ['agent', 'mcp', 'plugin', 'voice'] as const;

/** The newest saved Off and Ask choices each encrypted person's own App sent to this Machine. */
const sentActionChoices = new Map<string, RequesterActionChoicesV1>();
const choiceListeners = new Map<string, Set<() => void>>();

/** Newest wins: an answer that was under way never puts older choices back. */
export function rememberRequesterActionChoices(accountId: string, choices: RequesterActionChoicesV1): boolean {
  const known = sentActionChoices.get(accountId);
  if (known && known.settingsVersion >= choices.settingsVersion) return false;
  sentActionChoices.set(accountId, choices);
  for (const listener of [...choiceListeners.get(accountId) ?? []]) listener();
  return true;
}

/** Tells a running Session of this person each time newer choices arrived. */
export function subscribeRequesterActionChoices(accountId: string, listener: () => void): () => void {
  const listeners = choiceListeners.get(accountId) ?? new Set();
  choiceListeners.set(accountId, listeners.add(listener));
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && choiceListeners.get(accountId) === listeners) choiceListeners.delete(accountId);
  };
}

export function readRequesterActionChoices(accountId: string): RequesterActionChoicesV1 | undefined {
  return sentActionChoices.get(accountId);
}

/**
 * Policy for a requester whose Settings this installation never receives the key to read and whose App
 * sent no choices. Their Off and Ask choices are unknown here, so an Agent keeps only the safe Actions that only read, and may ask
 * its person a question. These are ordinary rows because a Session process receives its policy through
 * the Account settings schema, which drops runtime-only profile overlays.
 * The rows are built on the current defaults, so they carry the migration marker and that schema's
 * legacy default migration leaves their Agent Off as written.
 */
const withheldSettings = memoizeActionSpecValue(() => {
  // A safe Action that only reads, and that a present person need not authorize.
  const readsOnly = (spec: ReturnType<typeof listActionSpecs>[number]) => spec.safety === 'safe'
    && (spec.sideEffectClass === 'none' || spec.sideEffectClass === 'read')
    && !requiresPresentUserExecutionAuthorityForActionInputV1(spec);
  const actions = Object.fromEntries(listActionSpecs()
    .filter(spec => !readsOnly(spec) && spec.id !== SESSION_NEEDS_YOU_RAISE_ACTION_ID_V1)
    .map(spec => [spec.id, { disabledSurfaces: AGENT_SURFACES, approvalRequiredSurfaces: AGENT_SURFACES }]));
  return { ...accountSettingsParse({}), actionsSettingsV1: normalizeActionsSettingsV1({
    v: 1, actions, defaultsMigration: ACTIONS_SETTINGS_DEFAULTS_MIGRATION_V1,
  }) };
});

function resolveWithheldRequesterActionsSettings(choices: RequesterActionChoicesV1 | undefined) {
  return choices ? normalizeActionsSettingsV1(choices.settings) : withheldSettings().actionsSettingsV1;
}

export function readWithheldRequesterActionsSettings(accountId: string) {
  return resolveWithheldRequesterActionsSettings(readRequesterActionChoices(accountId));
}

/**
 * The Agent of a Session without its person's sign-in asked for something its own process may still do. The Off and Ask
 * choices known here hold there too, and nobody here can ask the person. Null when they say nothing against it.
 */
export function refuseByRequesterActionChoices(accountId: string, actionId: ActionId, surface: 'agent' | 'mcp'): ActionExecuteFailure | null {
  const settings = readRequesterActionChoices(accountId)?.settings;
  if (!settings) return null;
  if (!isActionEnabledByActionsSettings(actionId, settings, { surface })) return { ok: false, errorCode: 'action_disabled', error: 'action_disabled' };
  return readExplicitActionApprovalPreferenceV1(actionId, settings, { surface }) === true
    ? { ...createApprovalNotSupportedFailureV1(APPROVAL_NOT_SUPPORTED_REASONS_V1.requesterSignInRequired),
      error: refuseAgentActionWithoutRequesterSignInV1().error } : null;
}

export function createWithheldRequesterAccountSettings(credentials: StoredCredentials, settingsVersion: number): AccountSettingsContext {
  const accountId = readAccountIdFromToken(credentials.token);
  const choices = accountId === null ? undefined : readRequesterActionChoices(accountId);
  return {
    source: 'network',
    settings: choices ? { ...accountSettingsParse({}), actionsSettingsV1: resolveWithheldRequesterActionsSettings(choices) } : withheldSettings(),
    rawSettings: {},
    settingsVersion: Math.max(settingsVersion, choices?.settingsVersion ?? 0),
    loadedAtMs: Date.now(),
    scopeKey: resolveAccountSettingsScopeKey(credentials),
    settingsSecretsReadKeys: [],
    whenRefreshed: null,
  };
}
