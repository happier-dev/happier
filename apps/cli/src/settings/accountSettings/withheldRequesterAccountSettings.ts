import { listActionSpecs } from '@happier-dev/protocol/actions/actionSpecs';
import { memoizeActionSpecValue } from '@happier-dev/protocol/actions/lazyActionSpecValue';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { READ_ONLY_APPROVAL_PROFILE_ID, getBuiltInApprovalProfileV1,
  resolveApprovalProfileActionDefaultV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import type { StoredCredentials } from '@/persistence';
import { resolveAccountSettingsScopeKeyForToken } from './accountSettingsScopeKey';
import type { AccountSettingsContext } from './bootstrapAccountSettingsContext';

/** The person's own app and CLI calls carry their sealed decision; these surfaces have only these Settings. */
const AGENT_SURFACES = ['agent', 'mcp', 'plugin', 'voice'] as const;

/**
 * Policy for a requester whose Settings this installation never receives the key to read. Their Off
 * and Ask choices are unknown here, so an Agent keeps only the Actions of the built-in read-only
 * profile. These are ordinary rows because a Session process receives its policy through the Account
 * settings schema, which drops runtime-only profile overlays. That schema also clears Agent Off from
 * a few old Action ids; Ask stays on those.
 */
const withheldSettings = memoizeActionSpecValue(() => {
  const allowed = resolveApprovalProfileActionDefaultV1(getBuiltInApprovalProfileV1(READ_ONLY_APPROVAL_PROFILE_ID)!).readOnlyBuiltInActions;
  const actions = Object.fromEntries(listActionSpecs().filter(spec => !allowed?.has(spec.id))
    .map(spec => [spec.id, { disabledSurfaces: AGENT_SURFACES, approvalRequiredSurfaces: AGENT_SURFACES }]));
  return { ...accountSettingsParse({}), actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions }) };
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
