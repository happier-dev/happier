import * as React from 'react';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areAccountSettingsScopesEqual } from '@/sync/domains/settings/scope/accountSettingsScope';
import type { Settings } from '@/sync/domains/settings/settings';
import { subscribeScopedAccountSettings } from '@/sync/ops/account/scopedAccountSettings';
import { useAccountSettingsScope, useScopedAccountSetting } from '@/sync/store/settingsReadHooks';
import type { UsageWidgetBodyBatch } from './usageWidgetBatch';

/**
 * The Usage page's registration context, provided by `UsageWidgetBatchProvider`. Widget hosts can
 * register demand and detect the surrounding page independently of the current read.
 */
export const UsageWidgetBodyBatchContext =
  React.createContext<UsageWidgetBodyBatch | null>(null);

/**
 * Whether the batch is the Usage page's, whose header says the period's page-wide facts once (coverage, nothing
 * recorded). Home and a public profile batch their reads too; there each body says its own.
 */
export const UsageWidgetPageHeaderContext = React.createContext(false);

export const UsageWidgetPageAuthorityContext = React.createContext<ServerAccountScopeLifetime | null | undefined>(undefined);

export function useUsageAccountSetting<K extends keyof Settings>(name: K): Settings[K] {
  const authority = React.useContext(UsageWidgetPageAuthorityContext);
  const focusedScope = useAccountSettingsScope(authority != null);
  const background = authority && !areAccountSettingsScopesEqual(focusedScope, authority.scope) ? authority : null;
  const localValue = useScopedAccountSetting(background || authority === null ? null : authority?.scope, name);
  const [observed, setObserved] = React.useState<{
    lifetime: ServerAccountScopeLifetime; name: K; value: Settings[K];
  } | null>(null);
  React.useEffect(() => {
    if (!background) return;
    return subscribeScopedAccountSettings(background, [name], settings => {
      setObserved(settings && background.isCurrent() ? { lifetime: background, name, value: settings[name] } : null);
    });
  }, [background, name]);
  return observed?.lifetime === background && observed.name === name ? observed.value : localValue;
}

export function useUsageWidgetPageHasCoverageDetail(): boolean {
  // Coverage belongs to the page from its first frame, including the time
  // before its inventory responds. Loading does not transfer it to a body.
  return React.useContext(UsageWidgetPageHeaderContext);
}
