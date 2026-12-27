import * as React from 'react';
import type { Settings } from '@/sync/domains/settings/settings';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { refreshScopedAccountSettings, subscribeScopedAccountSettings } from '@/sync/ops/account/scopedAccountSettings';

/** One consumed preference key; a non-focused Home still reads its own Account owner. */
export function useDeploymentAccountSetting<K extends keyof Settings>(lifetime: ServerAccountScopeLifetime | null, key: K) {
    const [held, setHeld] = React.useState<Readonly<{ lifetime: ServerAccountScopeLifetime; value: Settings[K] }> | null>(null);
    const [error, setError] = React.useState(false);
    React.useEffect(() => {
        setError(false);
        if (!lifetime) return;
        return subscribeScopedAccountSettings(lifetime, [key], settings => {
            if (!lifetime.isCurrent()) return;
            if (settings) setHeld({ lifetime, value: settings[key] });
            setError(settings === null);
        });
    }, [key, lifetime]);
    const accept = React.useCallback((value: Settings[K]) => {
        if (lifetime?.isCurrent()) setHeld({ lifetime, value });
    }, [lifetime]);
    const retry = React.useCallback(() => {
        if (lifetime) refreshScopedAccountSettings(lifetime);
    }, [lifetime]);
    return { value: held?.lifetime === lifetime ? held.value : null, error, accept, retry };
}

export function useDeploymentAccountDefaults(lifetime: ServerAccountScopeLifetime | null) {
    const { value: preferences, ...read } = useDeploymentAccountSetting(lifetime, 'deploymentDefaultsV1');
    return { preferences, ...read };
}
