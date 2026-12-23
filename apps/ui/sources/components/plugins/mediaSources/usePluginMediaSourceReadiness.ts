import * as React from 'react';

import { subscribeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { resolveScopedPluginSettingsTarget } from '@/sync/domains/plugins/settings/scopedPluginSettingsAdapter';
import { useScopedPluginSettingsProjection } from '@/sync/domains/plugins/settings/scopedPluginSettingsProjection';
import {
    resolveScopedPluginSettingsServerIdentity,
    scopedPluginSettingsAdapter,
} from '@/sync/domains/plugins/settings/scopedPluginSettingsRuntime';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import {
    KLIPY_PLUGIN_ID,
    readHomeBuiltInMediaServicesEnabled,
    readHomeKlipyConfigured,
    type PluginMediaSourceHostContext,
} from './resolvePluginMediaSources';

const KLIPY_SETTINGS_SCOPE = { kind: 'account' } as const;
const KLIPY_KEY = 'app-key';
const KLIPY_SETTINGS_FIELDS = [{ key: KLIPY_KEY, redacted: false }] as const;
const noSubscription = () => () => {};

/** Project only provider readiness into the picker and reader. */
export function usePluginMediaSourceReadiness(
    host: PluginMediaSourceHostContext,
    mediaSourcesById: PluginUiProjectionModel['mediaSourcesById'] | undefined,
): PluginMediaSourceHostContext {
    const lifetime = host.accountLifetime ?? null;
    const serverId = lifetime?.scope.serverId ?? host.scopedLaunchFacts?.serverId;
    const hasMediaSources = !!mediaSourcesById && Object.keys(mediaSourcesById).length > 0;
    const hasKlipy = !!mediaSourcesById && Object.values(mediaSourcesById).some(source => source.pluginId === KLIPY_PLUGIN_ID);
    const readHomeReadiness = () => {
        if (!hasMediaSources || !readHomeBuiltInMediaServicesEnabled(serverId)) return 'off';
        return hasKlipy && readHomeKlipyConfigured(serverId) ? 'klipy-configured' : 'on';
    };
    const homeReadiness = React.useSyncExternalStore(
        hasMediaSources ? subscribeServerFeaturesSnapshot : noSubscription, readHomeReadiness, readHomeReadiness,
    );
    const target = hasKlipy && lifetime ? resolveScopedPluginSettingsTarget({
        scope: KLIPY_SETTINGS_SCOPE,
        serverIdentityId: resolveScopedPluginSettingsServerIdentity(lifetime.scope.serverId),
    }) : null;
    const settings = useScopedPluginSettingsProjection({
        pluginId: KLIPY_PLUGIN_ID,
        scope: KLIPY_SETTINGS_SCOPE,
        target,
        accountLifetime: lifetime,
        fields: KLIPY_SETTINGS_FIELDS,
        observe: 'values',
        perActiveServerIdentityId: null,
        enabled: target !== null && homeReadiness !== 'off',
        adapter: scopedPluginSettingsAdapter,
    });
    const key = settings.state.values[KLIPY_KEY];
    const configured = settings.state.ready && typeof key === 'string' && key.trim().length > 0;
    const readiness = React.useRef({ lifetime, configured });
    readiness.current = { lifetime, configured };
    const readKlipyConfigured = React.useCallback(() =>
        lifetime !== null && lifetime.isCurrent() && readiness.current.lifetime === lifetime && readiness.current.configured,
    [lifetime]);

    // Both values affect the returned context identity so mounted readers re-resolve.
    // The callback reads the current value for a picker opened before a withdrawal.
    return React.useMemo(() => ({ ...host, readKlipyConfigured }),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [host, readKlipyConfigured, homeReadiness, configured]);
}
