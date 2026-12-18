import type { ThemeProfilesLocalStateV1 } from '@/theme/profiles/themeProfileTypes';
import { areAccountSettingsJsonValuesEqual } from '../domains/settings/accountSettingsStructuralEquality';
import { areThemeProfileScopesEqual, canUseLegacyThemeProfiles, createThemeProfileMigrationEdits, encodeThemeProfileSelection, rebaseThemeProfileUiChange, resolveAccountThemeProfileView, type ThemeProfileView } from '../domains/settings/themeProfiles';
import { areAccountSettingsScopesEqual } from '../domains/settings/scope/accountSettingsScope';
import { loadActiveAccountSettingsScope, loadPendingAccountSettingsState } from '../domains/state/accountSettingsPersistence';
import { isBrowserLocalSettingsRuntime, loadLocalSettings } from '../domains/state/persistence';
import React from 'react';

import type { LocalSettings } from '../domains/settings/localSettings';
import type { Settings } from '../domains/settings/settings';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import type { SettingsAnalyticsSource } from '@/track/settingsAnalytics/types';
import { getStorage } from '@/sync/domains/state/storageStore';

export function applyLocalSettingsFromUi(delta: Partial<LocalSettings>): void | Promise<void> {
  return getStorage().getState().applyLocalSettings(delta, { source: 'ui' satisfies SettingsAnalyticsSource });
}

export function useApplySettings(): (delta: Partial<Settings>) => void {
  return React.useCallback((delta: Partial<Settings>) => {
    getSyncSingleton().applySettings(delta, { source: 'ui' satisfies SettingsAnalyticsSource });
  }, []);
}

export function applySystemSettings(delta: Partial<Settings>): void {
  getSyncSingleton().applySettings(delta, { source: 'system' satisfies SettingsAnalyticsSource });
}

export function useApplyLocalSettings(): typeof applyLocalSettingsFromUi {
  return React.useCallback((delta: Partial<LocalSettings>) => {
    return applyLocalSettingsFromUi(delta);
  }, []);
}
function captureThemeProfileView(
  state = getStorage().getState(),
  local = state.localSettings,
  pending = state.settingsScope ? loadPendingAccountSettingsState(state.settingsScope) : null,
): ThemeProfileView {
  return resolveAccountThemeProfileView({ profiles: state.settings.themeProfiles,
    legacy: local.themeProfiles, selection: local.themeProfileSelection,
    legacyScope: local.themeProfileLegacyAccountScope, scope: state.settingsScope,
    pendingProfiles: pending?.settings.themeProfiles, pendingIntent: pending?.themeProfileMigration });
}

export function readThemeProfileAppearance() {
  const state = getStorage().getState();
  return { themePreference: state.localSettings.themePreference, themeProfileView: captureThemeProfileView(state) };
}

export type ThemeProfileWriter = (
  value: ThemeProfilesLocalStateV1,
  themePreference?: LocalSettings['themePreference'],
) => Promise<ThemeProfileView | null>;

export async function applyThemeProfilesFromUi(
  value: ThemeProfilesLocalStateV1,
  before: ThemeProfileView,
  themePreference?: LocalSettings['themePreference'],
): Promise<ThemeProfileView | null> {
  const state = getStorage().getState();
  const scope = state.settingsScope;
  if (!areThemeProfileScopesEqual(scope, before.scope)) {
    throw new Error('This theme edit belongs to an inactive account');
  }
  const canCommit = () => areThemeProfileScopesEqual(scope, getStorage().getState().settingsScope)
    // Another tab can clear Account persistence before this tab retires its own projection.
    && (!scope || !isBrowserLocalSettingsRuntime() || loadActiveAccountSettingsScope() !== null);
  const local = loadLocalSettings();
  if (scope && !local.themeProfileLegacyAccountScope && local.themeProfiles.profiles.length > 0) {
    rebaseThemeProfileUiChange(before, value, captureThemeProfileView(state, local));
    await state.applyLocalSettings(current => (
      current.themeProfileLegacyAccountScope === null && canCommit()
        ? { themeProfileLegacyAccountScope: scope } : null
    ), { source: 'ui' });
    if (!canCommit() || !areAccountSettingsScopesEqual(loadLocalSettings().themeProfileLegacyAccountScope, scope)) {
      return null;
    }
  }

  let accepted = false;
  await state.applyLocalSettings(current => {
    if (!canCommit()) return null;
    const active = getStorage().getState();
    const pending = scope ? loadPendingAccountSettingsState(scope) : null;
    const view = captureThemeProfileView(active, current, pending);
    const next = rebaseThemeProfileUiChange(before, value, view);
    const delta: Partial<LocalSettings> = {};
    if (themePreference !== undefined && themePreference !== current.themePreference) delta.themePreference = themePreference;
    const includesUnclaimedLibrary = !scope && !current.themeProfileLegacyAccountScope;
    if (includesUnclaimedLibrary) {
      // Before an Account is active, retain the existing device library as migration input.
      if (!areAccountSettingsJsonValuesEqual(current.themeProfiles, next)) delta.themeProfiles = next;
    } else if (!areAccountSettingsJsonValuesEqual(view.state.profiles, next.profiles)) {
      if (!scope) throw new Error('An active account is required to change this theme library');
      const hasLegacy = canUseLegacyThemeProfiles(current.themeProfileLegacyAccountScope, scope) && current.themeProfiles.profiles.length > 0;
      getSyncSingleton().applySettings({ themeProfiles: next.profiles }, { source: 'ui', durability: 'immediate',
        ...(hasLegacy || pending?.themeProfileMigration
          ? { themeProfileMigration: { edits: createThemeProfileMigrationEdits(view.state, next, view.legacyProfileIds),
              legacyProfileIds: Object.fromEntries(view.legacyProfileIds),
              representedLegacyProfileIds: Object.fromEntries(view.representedLegacyProfileIds) } } : {}),
      });
    }
    const selection = includesUnclaimedLibrary ? null : encodeThemeProfileSelection(next, view.legacyProfileIds);
    if (!areAccountSettingsJsonValuesEqual(current.themeProfileSelection, selection)) delta.themeProfileSelection = selection;
    accepted = true;
    return Object.keys(delta).length > 0 ? delta : null;
  }, { source: 'ui' });
  const current = getStorage().getState();
  return accepted && canCommit() ? captureThemeProfileView(current) : null;
}
