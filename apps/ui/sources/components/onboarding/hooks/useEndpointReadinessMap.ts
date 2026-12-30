import * as React from 'react';

import {
    createEndpointReadinessProbe,
    type EndpointReadinessProbeResult,
} from '@/sync/runtime/connectivity/createEndpointReadinessProbe';

export type EndpointReadinessState = Readonly<{
    status: 'unknown' | 'checking' | 'ready' | 'unavailable' | 'blocked';
    probeResult?: EndpointReadinessProbeResult;
}>;

function isMixedContentBlockedProbeResult(result: EndpointReadinessProbeResult): boolean {
    return result.status === 'retry_later' && result.blockedBy === 'mixed_content';
}

export function useEndpointReadinessMap(params: Readonly<{
    endpoints: readonly string[];
    enabled: boolean;
}>): Readonly<{
    readinessByEndpoint: ReadonlyMap<string, EndpointReadinessState>;
    retryEndpoint: (endpoint: string) => void;
}> {
    const [readinessByEndpoint, setReadinessByEndpoint] = React.useState<ReadonlyMap<string, EndpointReadinessState>>(
        () => new Map(),
    );
    const [inFlightByEndpointRef] = React.useState(() => ({ current: new Map<string, AbortController>() }));
    const readinessByEndpointRef = React.useRef<ReadonlyMap<string, EndpointReadinessState>>(readinessByEndpoint);

    const stableEndpointsKey = React.useMemo(() => {
        const deduped = new Set<string>();
        for (const endpoint of params.endpoints) {
            const trimmed = String(endpoint ?? '').trim();
            if (!trimmed) continue;
            deduped.add(trimmed);
        }
        return Array.from(deduped.values()).join('\n');
    }, [params.endpoints]);

    const stableEndpoints = React.useMemo(() => {
        if (!stableEndpointsKey) return [];
        return stableEndpointsKey.split('\n').filter(Boolean);
    }, [stableEndpointsKey]);

    const updateEndpointState = React.useCallback((endpoint: string, next: EndpointReadinessState) => {
        setReadinessByEndpoint((prev) => {
            const map = new Map(prev);
            map.set(endpoint, next);
            return map;
        });
    }, []);

    React.useEffect(() => {
        readinessByEndpointRef.current = readinessByEndpoint;
    }, [readinessByEndpoint]);

    const runProbe = React.useCallback(async (endpoint: string) => {
        if (!params.enabled) return;

        const existing = inFlightByEndpointRef.current.get(endpoint);
        if (existing) {
            existing.abort();
            inFlightByEndpointRef.current.delete(endpoint);
        }

        const controller = new AbortController();
        inFlightByEndpointRef.current.set(endpoint, controller);
        updateEndpointState(endpoint, { status: 'checking' });

        try {
            const probe = createEndpointReadinessProbe({
                endpoint,
                token: null,
                signal: controller.signal,
            });
            const result = await probe();
            const normalized: EndpointReadinessState =
                result.status === 'ready'
                    ? { status: 'ready', probeResult: result }
                    : result.status === 'retry_later'
                        ? isMixedContentBlockedProbeResult(result)
                            ? { status: 'blocked', probeResult: result }
                            : { status: 'unknown', probeResult: result }
                        : { status: 'unavailable', probeResult: result };
            if (inFlightByEndpointRef.current.get(endpoint) === controller) {
                updateEndpointState(endpoint, normalized);
            }
        } catch (error) {
            if (inFlightByEndpointRef.current.get(endpoint) === controller) {
                updateEndpointState(endpoint, {
                    status: 'unavailable',
                    probeResult: {
                        status: 'server_unreachable',
                        errorMessage: error instanceof Error ? error.message : String(error),
                    },
                });
            }
        } finally {
            if (inFlightByEndpointRef.current.get(endpoint) === controller) {
                inFlightByEndpointRef.current.delete(endpoint);
            }
        }
    }, [params.enabled, updateEndpointState]);

    React.useEffect(() => {
        if (!params.enabled) return;
        stableEndpoints.forEach((endpoint) => {
            const existing = readinessByEndpointRef.current.get(endpoint);
            if (!existing || existing.status === 'checking') {
                void runProbe(endpoint);
            }
        });
        return () => {
            const interrupted = [...inFlightByEndpointRef.current.keys()];
            inFlightByEndpointRef.current.forEach((controller) => controller.abort());
            inFlightByEndpointRef.current.clear();
            if (interrupted.length === 0) return;
            setReadinessByEndpoint((prev) => {
                const next = new Map(prev);
                for (const endpoint of interrupted) {
                    if (next.get(endpoint)?.status === 'checking') next.delete(endpoint);
                }
                return next;
            });
        };
    }, [params.enabled, runProbe, stableEndpointsKey]);

    const retryEndpoint = React.useCallback((endpoint: string) => {
        void runProbe(String(endpoint ?? '').trim());
    }, [runProbe]);

    return {
        readinessByEndpoint,
        retryEndpoint,
    };
}
