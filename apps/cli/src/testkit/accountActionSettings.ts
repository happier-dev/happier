import { accountSettingsParse } from '@happier-dev/protocol';

import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

/**
 * Publish the Account's saved Action choices after setting the server configuration.
 * The Account's settings scope belongs to that Home.
 */
export function publishAccountActionSettings(
  token: string,
  actionsSettings: Readonly<{ v: 1 }> & Record<string, unknown>,
  settingsVersion = 1,
): void {
  const rawSettings = { actionsSettingsV1: actionsSettings };
  setActiveAccountSettingsSnapshot({ scopeKey: resolveAccountSettingsScopeKey({ token: token }), source: 'network',
    settingsVersion, settings: accountSettingsParse(rawSettings), rawSettings, settingsSecretsReadKeys: [], loadedAtMs: 1 });
}
