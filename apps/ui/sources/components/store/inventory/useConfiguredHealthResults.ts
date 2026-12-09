import * as React from 'react';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { healthResultCheckpointKey } from '@happier-dev/plugins-machine-services/health-results';
import { createActivePluginAccountKvClient } from '@/sync/api/plugins/data/activePluginAccountKvClient';
import { registerActivePluginCollectionChangeWatch } from '@/sync/api/plugins/data/pluginCollectionChangeWatch';
import { usePluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/projection';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { observeConfiguredHealthResults, type ConfiguredHealthResultsRead } from './configuredHealthResults';

type Result = Readonly<{ scope: ServerAccountScope; sourceKey: string; value: ConfiguredHealthResultsRead; retry?: () => void }>;
export function useConfiguredHealthResults(scope: ServerAccountScope | null, demanded: boolean, sourceIds: readonly string[] | undefined) {
    const reader = usePluginAccountAvailabilityReader(scope, HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, { enabled: demanded });
    const [result, setResult] = React.useState<Result | null>(null);
    const resultRef = React.useRef(result);
    resultRef.current = result;
    const sourceIdsRef = React.useRef(sourceIds);
    sourceIdsRef.current = sourceIds;
    const sourceKey = sourceIds === undefined ? undefined : JSON.stringify(sourceIds);
    React.useEffect(() => {
        if (!demanded || !scope || !reader || sourceKey === undefined) return;
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime || !areServerAccountScopesEqual(lifetime.scope, scope)) {
            setResult({ scope, sourceKey, value: { kind: 'unavailable', code: 'account_scope_unavailable' } });
            return;
        }
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        const kv = createActivePluginAccountKvClient({ pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1,
            accountLifetime: lifetime, readAvailability: () => reader, signal: controller.signal });
        const prior = resultRef.current;
        const initial = prior && areServerAccountScopesEqual(scope, prior.scope) && !('kind' in prior.value)
            ? prior.sourceKey === sourceKey ? prior.value : { ...prior.value, pending: true as const } : undefined;
        const observation = observeConfiguredHealthResults({ kv, signal: controller.signal, sourceIds: sourceIdsRef.current!, initial,
            subscribe: listener => {
                const watches = [...new Set(sourceIdsRef.current)].map(id => registerActivePluginCollectionChangeWatch({
                    pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, kvKey: healthResultCheckpointKey(id), lifetime, onInvalidated: listener }));
                return () => { for (const watch of watches) watch.dispose(); };
            }, publish: value => setResult({ scope, sourceKey, value, retry: () => observation.retry() }) });
        return () => { controller.abort(); observation.dispose(); retirement.dispose(); };
    }, [scope, demanded, reader, sourceKey]);
    return React.useMemo(() => {
        if (!demanded || !scope || !result || !areServerAccountScopesEqual(scope, result.scope)) return null;
        return result.sourceKey === sourceKey || 'kind' in result.value ? result
            : { ...result, value: { ...result.value, pending: true as const } };
    }, [demanded, scope, result, sourceKey]);
}
