import * as React from 'react';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { healthResultCheckpointKey } from '@happier-dev/plugins-machine-services/health-results';
import { createActivePluginAccountKvClient } from '@/sync/api/plugins/data/activePluginAccountKvClient';
import { registerActivePluginCollectionChangeWatch } from '@/sync/api/plugins/data/pluginCollectionChangeWatch';
import { usePluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/projection';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { observeConfiguredHealthResults, type ConfiguredHealthResultsRead } from './configuredHealthResults';

type Result = Readonly<{ scope: ServerAccountScope; sources: ReadonlySet<string>; value: ConfiguredHealthResultsRead; retry?: () => void }>;
export function useConfiguredHealthResults(scope: ServerAccountScope | null, demanded: boolean, sourceIds: readonly string[] | undefined) {
    const reader = usePluginAccountAvailabilityReader(scope, HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, { enabled: demanded });
    const [result, setResult] = React.useState<Result | null>(null);
    const resultRef = React.useRef(result);
    resultRef.current = result;
    const sources = React.useMemo(() => sourceIds === undefined ? undefined : new Set(sourceIds), [sourceIds]);
    const sourcesRef = React.useRef(sources);
    if (sources) sourcesRef.current = sources;
    const observationRef = React.useRef<ReturnType<typeof observeConfiguredHealthResults> | null>(null);
    const sourcesReady = sources !== undefined;
    React.useEffect(() => {
        if (!demanded || !scope || !reader || !sourcesReady) return;
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime || !areServerAccountScopesEqual(lifetime.scope, scope)) {
            setResult({ scope, sources: sourcesRef.current!, value: { kind: 'unavailable', code: 'account_scope_unavailable' } });
            return;
        }
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        const kv = createActivePluginAccountKvClient({ pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1,
            accountLifetime: lifetime, readAvailability: () => reader, signal: controller.signal });
        const prior = resultRef.current;
        const initial = prior && areServerAccountScopesEqual(scope, prior.scope) && !('kind' in prior.value)
            ? prior.value : undefined;
        const observation = observeConfiguredHealthResults({ kv, signal: controller.signal, sourceIds: [...sourcesRef.current!], initial,
            subscribe: (id, listener) => registerActivePluginCollectionChangeWatch({ pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1,
                kvKey: healthResultCheckpointKey(id), lifetime, onInvalidated: listener }).dispose,
            publish: value => setResult({ scope, sources: sourcesRef.current!, value, retry: () => observation.retry() }) });
        observationRef.current = observation;
        return () => { controller.abort(); observation.dispose(); retirement.dispose(); observationRef.current = null; };
    }, [scope, demanded, reader, sourcesReady]);
    React.useEffect(() => {
        if (sources) observationRef.current?.setSourceIds([...sources]);
    }, [sources]);
    return React.useMemo(() => {
        if (!demanded || !scope || !result || !areServerAccountScopesEqual(scope, result.scope)) return null;
        const selected = result.sources === sources || sources && result.sources.size === sources.size && [...sources].every(id => result.sources.has(id));
        return selected || 'kind' in result.value ? result
            : { ...result, value: { ...result.value, pending: true as const } };
    }, [demanded, scope, result, sources]);
}
