import { SESSION_NEEDS_YOU_RAISE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { listActionSpecs } from '@happier-dev/protocol/actions/actionSpecs';
import { memoizeActionSpecValue } from '@happier-dev/protocol/actions/lazyActionSpecValue';
import { ACTIONS_SETTINGS_DEFAULTS_MIGRATION_V1, normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { requiresPresentUserExecutionAuthorityForActionInputV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import type { StoredCredentials } from '@/persistence';
import { resolveAccountSettingsScopeKeyForToken } from './accountSettingsScopeKey';
import type { AccountSettingsContext } from './bootstrapAccountSettingsContext';

/** The person's own app and CLI calls carry their sealed decision; these surfaces have only these Settings. */
const AGENT_SURFACES = ['agent', 'mcp', 'plugin', 'voice'] as const;

/**
 * Policy for a requester whose Settings this installation never receives the key to read. Their Off
 * and Ask choices are unknown here, so an Agent keeps only the safe Actions that only read, and may ask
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

export function createWithheldRequesterAccountSettings(credentials: StoredCredentials, settingsVersion: number): AccountSettingsContext {
  return {
    source: 'network',
    settings: withheldSettings(),
    rawSettings: {},
    settingsVersion,
    loadedAtMs: Date.now(),
    scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token),
    settingsSecretsReadKeys: [],
    whenRefreshed: null,
  };
}
