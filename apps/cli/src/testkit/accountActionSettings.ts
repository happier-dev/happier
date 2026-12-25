import { accountSettingsParse } from '@happier-dev/protocol';

import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

/**
 * The Account's saved Action choices, as the settings read publishes them. A host with a signed-in Account
 * reads only these, not HAPPIER_ACTIONS_SETTINGS_V1. Call it after the server configuration is set: the
 * Account's scope belongs to that Home.
 */
export function publishAccountActionSettings(token: string, actionsSettings: Readonly<{ v: 1 }> & Record<string, unknown>): void {
  const rawSettings = { actionsSettingsV1: actionsSettings };
  setActiveAccountSettingsSnapshot({ scopeKey: resolveAccountSettingsScopeKeyForToken(token), source: 'network',
    settingsVersion: 1, settings: accountSettingsParse(rawSettings), rawSettings, settingsSecretsReadKeys: [], loadedAtMs: 1 });
}
