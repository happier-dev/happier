import * as React from 'react';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areAccountSettingsScopesEqual } from '@/sync/domains/settings/scope/accountSettingsScope';
import type { Settings } from '@/sync/domains/settings/settings';
import { refreshScopedAccountSettings, subscribeScopedAccountSettings } from '@/sync/ops/account/scopedAccountSettings';
import { useAccountSettingsScope, useScopedAccountSetting, useSettingsReady } from '@/sync/store/settingsReadHooks';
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

type UsageAccountSettingRead<K extends keyof Settings> = Readonly<{
  /** What the page may show now: the read value, or this device's copy or the default until then. */
  shown: Settings[K];
  /** The value last read from the viewed Home's Account; null until it has been read. */
  value: Settings[K] | null;
  /** `ready` while `value` is current: only then may an editor save a whole document built from it. */
  status: 'ready' | 'loading' | 'failed';
  retry: () => void;
}>;

export function useUsageAccountSettingRead<K extends keyof Settings>(name: K): UsageAccountSettingRead<K> {
  const authority = React.useContext(UsageWidgetPageAuthorityContext);
  const focusedScope = useAccountSettingsScope(authority != null);
  const focusedReady = useSettingsReady();
  const background = authority && !areAccountSettingsScopesEqual(focusedScope, authority.scope) ? authority : null;
  const localValue = useScopedAccountSetting(background || authority === null ? null : authority?.scope, name);
  const [observed, setObserved] = React.useState<{
    lifetime: ServerAccountScopeLifetime; name: K; value: Settings[K] | null; failed: boolean;
  } | null>(null);
  React.useEffect(() => {
    if (!background) return;
    return subscribeScopedAccountSettings(background, [name], settings => {
      setObserved(current => {
        if (!background.isCurrent()) return null;
        if (settings) return { lifetime: background, name, value: settings[name], failed: false };
        return { lifetime: background, name, failed: true,
          value: current?.lifetime === background && current.name === name ? current.value : null };
      });
    });
  }, [background, name]);
  const retry = React.useCallback(() => { if (background) refreshScopedAccountSettings(background); }, [background]);
  const remote = background && observed?.lifetime === background && observed.name === name ? observed : null;
  const value = background ? remote?.value ?? null : authority !== null && focusedReady ? localValue : null;
  return { shown: remote?.value ?? localValue, value, retry,
    status: remote?.failed ? 'failed' : value === null ? 'loading' : 'ready' };
}

export function useUsageAccountSetting<K extends keyof Settings>(name: K): Settings[K] {
  return useUsageAccountSettingRead(name).shown;
}

export function useUsageWidgetPageHasCoverageDetail(): boolean {
  // Coverage belongs to the page from its first frame, including the time
  // before its inventory responds. Loading does not transfer it to a body.
  return React.useContext(UsageWidgetPageHeaderContext);
}
