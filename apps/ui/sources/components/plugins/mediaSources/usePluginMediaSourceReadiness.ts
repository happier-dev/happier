import * as React from 'react';

import { subscribeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { resolveScopedPluginSettingsTarget } from '@/sync/domains/plugins/settings/scopedPluginSettingsAdapter';
import { useScopedPluginSettingsProjection } from '@/sync/domains/plugins/settings/scopedPluginSettingsProjection';
import {
    resolveScopedPluginSettingsServerIdentity,
    scopedPluginAccountSecretSettingsAdapter,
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
const KLIPY_SETTINGS_FIELDS = [{ key: KLIPY_KEY, redacted: true }] as const;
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
    const subscribeHomeReadiness = React.useCallback((listener: () => void) =>
        subscribeServerFeaturesSnapshot(listener, serverId ? [serverId] : undefined), [serverId]);
    const homeReadiness = React.useSyncExternalStore(
        hasMediaSources ? subscribeHomeReadiness : noSubscription, readHomeReadiness, readHomeReadiness,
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
        adapter: scopedPluginAccountSecretSettingsAdapter,
    });
    const configured = settings.state.ready && settings.state.secretStates[KLIPY_KEY] === 'configured';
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
